import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { checkProcessAlive, BRIDGE_VERSION, redactSecrets, redactSecretString, openUrlInBrowser } from '../dist/index.js';

export function probeHostForUrl(host) {
 const value = typeof host === 'string' ? host.trim() : '';
 if (!value || value === '0.0.0.0') return '127.0.0.1';
 if (['::', '[::]', '::1', '[::1]'].includes(value)) return '[::1]';
 return value.includes(':') && !value.startsWith('[') ? `[${value}]` : value;
}
export async function drainAndRelease(handle, relayClient, release, graceMs = 5000) {
 const deadline = setTimeout(() => process.exit(1), graceMs + 4000);
 deadline.unref();
 try { await handle.drainAndClose({ graceMs, relayClient }); }
 finally { try { await release(); } finally { clearTimeout(deadline); } }
}
const read = async (file) => { try { return JSON.parse(await fs.promises.readFile(file, 'utf8')); } catch { return null; } };
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
export async function openDashboard(dir, { printUrl = false, appMode = false } = {}) {
 try {
  if (!(await status(dir)).running) throw new Error('Daemon is not running');
  const runtime = await read(path.join(dir, 'runtime.json'));
  const token = (await fs.promises.readFile(path.join(dir, 'control.token'), 'utf8')).trim();
  if (!runtime?.controlBaseUrl || !token) throw new Error('Missing daemon control state');
  const base = new URL(runtime.controlBaseUrl);
  if (base.protocol !== 'http:' || !['127.0.0.1', 'localhost', '[::1]'].includes(base.hostname)) throw new Error('Invalid control address');
  const response = await fetch(new URL('/v1/control/session/bootstrap', base), { method: 'POST', headers: { 'x-naia-control-token': token }, redirect: 'error', signal: AbortSignal.timeout(5000) });
  if (!response.ok) throw new Error(`Dashboard bootstrap failed (${response.status})`);
  const { dashboardUrl } = await response.json();
  if (printUrl) process.stdout.write(`${dashboardUrl}\n`); else openUrlInBrowser(dashboardUrl, { appMode });
 } catch (error) { process.stderr.write(`Cannot open dashboard: ${error.message}\n`); process.exitCode = 1; }
}
export async function status(dir) {
 const [runtime, lock] = await Promise.all([read(path.join(dir, 'runtime.json')), read(path.join(dir, 'daemon.lock'))]);
 let alive = 'dead';
 if (runtime && lock && runtime.pid === lock.pid && runtime.lockId === lock.lockId && runtime.processStartMarker === lock.startMarker && typeof lock.startMarker === 'string' && lock.startMarker) {
  try { alive = await checkProcessAlive(lock.pid, lock.startMarker); } catch { alive = 'unknown'; }
 }
 const running = alive === 'alive_match';
 return { running, stale: !running && Boolean(runtime || lock), pid: runtime?.pid ?? null, instanceId: runtime?.instanceId ?? null, version: runtime?.bridgeVersion ?? null, cliVersion: BRIDGE_VERSION, versionMismatch: Boolean(runtime?.bridgeVersion && runtime.bridgeVersion !== BRIDGE_VERSION), mode: runtime?.mode ?? null, host: runtime?.host ?? null, port: runtime?.port ?? null, uptimeMs: running && Number.isFinite(Date.parse(runtime.startedAt)) ? Math.max(0, Date.now() - Date.parse(runtime.startedAt)) : null, _alive: alive, _lock: lock };
}
export function publicStatus(s) { const { _alive, _lock, ...result } = s; return result; }
export async function stop(dir, force, timeout) {
 const s = await status(dir);
 if (!s.running) { if (s._alive === 'alive_eperm' || s._alive === 'unknown') throw new Error('Cannot verify daemon process; refusing to signal'); return; }
 const { pid, startMarker } = s._lock;
 const signal = async (sig) => { if (await checkProcessAlive(pid, startMarker) !== 'alive_match') return false; try { process.kill(pid, sig); return true; } catch (e) { if (e.code === 'ESRCH') return false; throw e; } };
 await signal('SIGTERM');
 const deadline = Date.now() + timeout;
 while (Date.now() < deadline) { if (await checkProcessAlive(pid, startMarker) !== 'alive_match') return; await delay(50); }
 if (!force) throw new Error('Daemon did not stop before timeout');
 await signal('SIGKILL');
 const end = Date.now() + 2000;
 while (Date.now() < end) { if (await checkProcessAlive(pid, startMarker) !== 'alive_match') return; await delay(50); }
 throw new Error('Daemon did not stop after SIGKILL');
}
export async function startBackground(dir, argv, entry) {
 let s = await status(dir);
 if (s.running) { console.log(`Already running: pid ${s.pid}, port ${s.port}, version ${s.version}${s.versionMismatch ? ' (version mismatch; restart recommended)' : ''}`); return; }
 if (s._alive === 'alive_eperm' || s._alive === 'unknown') throw new Error('Cannot verify existing daemon');
 await fs.promises.mkdir(dir, { recursive: true, mode: 0o700 });
 const fd = fs.openSync(path.join(dir, 'daemon.log'), 'a', 0o600);
 let child;
 const childArgs = argv.slice();
 if (childArgs[0] === 'start' || childArgs[0] === 'restart') childArgs.shift();
 for (let i = childArgs.length - 1; i >= 0; i--) {
  if (childArgs[i] === '--timeout-ms') childArgs.splice(i, 2);
  else if (childArgs[i] === '--background' || childArgs[i] === '--force' || childArgs[i].startsWith('--timeout-ms=')) childArgs.splice(i, 1);
 }
 try { child = spawn(process.execPath, [entry, 'start', ...childArgs, '--daemon-worker'], { detached: true, stdio: ['ignore', fd, fd] }); child.unref(); } finally { fs.closeSync(fd); }
 let spawnError; child.on('error', e => { spawnError = e; });
 const deadline = Date.now() + 10000;
 while (Date.now() < deadline) {
  if (spawnError) throw spawnError;
  s = await status(dir);
  if (s.running) {
   try { const response = await fetch(`http://${probeHostForUrl(s.host)}:${s.port}/health`, { signal: AbortSignal.timeout(500) }); if (response.ok) { console.log(`Running: pid ${s.pid}, port ${s.port}, version ${s.version}`); return; } } catch {}
  }
  if (child.exitCode !== null) break;
  await delay(100);
 }
 throw new Error('Daemon failed to become healthy; see daemon.log');
}
export async function logs(dir, lines, follow) {
 const files = ['daemon.log', 'audit.jsonl'].map(name => path.join(dir, name));
 const offsets = new Map();
 const pending = new Map();
 const redact = line => {
  try {
   return JSON.stringify(redactSecrets(JSON.parse(line)));
  } catch {}
  return redactSecretString(line);
 };
 for (const file of files) { try { const data = await fs.promises.readFile(file); offsets.set(file, data.length); const end = follow ? data.lastIndexOf(10) + 1 : data.length; pending.set(file, data.subarray(end)); for (const line of data.subarray(0, end).toString('utf8').split('\n').filter(Boolean).slice(-lines)) console.log(redact(line)); } catch (e) { if (e.code !== 'ENOENT') throw e; offsets.set(file, 0); pending.set(file, Buffer.alloc(0)); } }
 if (follow) { for (;;) { await delay(500); for (const file of files) { try { const data = await fs.promises.readFile(file); const truncated = data.length < offsets.get(file); const offset = truncated ? 0 : offsets.get(file); const chunk = Buffer.concat([truncated ? Buffer.alloc(0) : pending.get(file), data.subarray(offset)]); const end = chunk.lastIndexOf(10) + 1; for (const line of chunk.subarray(0, end).toString('utf8').split('\n').filter(Boolean)) console.log(redact(line)); pending.set(file, chunk.subarray(end)); offsets.set(file, data.length); } catch (e) { if (e.code !== 'ENOENT') throw e; offsets.set(file, 0); pending.set(file, Buffer.alloc(0)); } } } }
}
