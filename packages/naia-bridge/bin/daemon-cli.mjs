import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { checkProcessAlive, BRIDGE_VERSION, redactSecrets, redactSecretString } from '../dist/index.js';

const read = async (file) => { try { return JSON.parse(await fs.promises.readFile(file, 'utf8')); } catch { return null; } };
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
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
 const backgroundIndex = childArgs.indexOf('--background');
 if (backgroundIndex >= 0) childArgs.splice(backgroundIndex, 1);
 try { child = spawn(process.execPath, [entry, 'start', ...childArgs, '--daemon-worker'], { detached: true, stdio: ['ignore', fd, fd] }); child.unref(); } finally { fs.closeSync(fd); }
 let spawnError; child.on('error', e => { spawnError = e; });
 const deadline = Date.now() + 10000;
 while (Date.now() < deadline) {
  if (spawnError) throw spawnError;
  s = await status(dir);
  if (s.running) {
   try { const response = await fetch(`http://127.0.0.1:${s.port}/health`, { signal: AbortSignal.timeout(500) }); if (response.ok) { console.log(`Running: pid ${s.pid}, port ${s.port}, version ${s.version}`); return; } } catch {}
  }
  if (child.exitCode !== null) break;
  await delay(100);
 }
 throw new Error('Daemon failed to become healthy; see daemon.log');
}
export async function logs(dir, lines, follow) {
 const files = ['daemon.log', 'audit.jsonl'].map(name => path.join(dir, name));
 const offsets = new Map();
 const redact = line => {
  try {
   const maskStrings = value => typeof value === 'string' ? '[REDACTED]' : Array.isArray(value) ? value.map(maskStrings) : value && typeof value === 'object' ? Object.fromEntries(Object.entries(value).map(([key, item]) => [key, maskStrings(item)])) : value;
   return JSON.stringify(maskStrings(redactSecrets(JSON.parse(line))));
  } catch {}
  // Unknown free-form output may contain arbitrary credentials: only expose known safe lifecycle lines.
  if (/^naia-bridge v[^\s]+ listening on http:\/\/(?:127\.0\.0\.1|localhost|\[::1\]):\d+$/.test(line)) return redactSecretString(line);
  return '[REDACTED]';
 };
 for (const file of files) { try { const content = await fs.promises.readFile(file, 'utf8'); offsets.set(file, Buffer.byteLength(content)); for (const line of content.split('\n').filter(Boolean).slice(-lines)) console.log(redact(line)); } catch (e) { if (e.code !== 'ENOENT') throw e; offsets.set(file, 0); } }
 if (follow) { for (;;) { await delay(500); for (const file of files) { try { const data = await fs.promises.readFile(file); const offset = Math.min(offsets.get(file), data.length); for (const line of data.subarray(offset).toString('utf8').split('\n').filter(Boolean)) console.log(redact(line)); offsets.set(file, data.length); } catch (e) { if (e.code !== 'ENOENT') throw e; } } } }
}
