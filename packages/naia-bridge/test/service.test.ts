import { afterEach, describe, expect, it, vi } from 'vitest';
import { mkdtemp, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createServiceManager, escapeSystemdArg, escapeXml, escapeVbsString, renderLaunchdPlist, renderSystemdUnit, renderWindowsStartupVbs, renderWindowsTaskXml, type ServiceManagerOptions } from '../src/service.js';
const dirs: string[] = [];
afterEach(async () => { await Promise.all(dirs.splice(0).map(d => rm(d, { recursive: true, force: true }))); });
async function setup(platform: NodeJS.Platform = 'linux', extra: Partial<ServiceManagerOptions> = {}) {
 const home = await mkdtemp(path.join(os.tmpdir(), 'service-test-')); dirs.push(home);
 const execFile = vi.fn(async (_file: string, _args: string[], _opts: { shell: false }) => ({ stdout: '' }));
 const options: ServiceManagerOptions = { platform, homeDir: home, stateDir: path.join(home, 'state'), nodeExecPath: path.join(home,'missing-node'), bridgeEntryPath: path.join(home,'bridge.mjs'), currentVersion: '1.0', execFile, ...extra };
 return { home, options, execFile, manager: createServiceManager(options) };
}
describe('service definitions', () => {
 it('escapes platform syntax and rejects control characters', () => {
  expect(escapeSystemdArg('a%')).toBe('"a%%"'); expect(escapeXml(`&<>"'`)).toBe('&amp;&lt;&gt;&quot;&apos;'); expect(escapeVbsString('a"b')).toBe('a""b');
  for (const value of ['\n','\r','\0','\x7f']) for (const f of [escapeSystemdArg, escapeXml, escapeVbsString]) expect(() => f(value)).toThrow();
 });
 it('renders service flags, environment and metadata on all platforms', () => {
  const o = { nodeExecPath:'/a&b/node', bridgeEntryPath:'/entry', stateDir:'/state', currentVersion:'1', dev:true };
  for (const content of [renderSystemdUnit(o), renderLaunchdPlist(o), renderWindowsTaskXml(o), renderWindowsStartupVbs(o)]) { expect(content).toContain('--service-mode'); expect(content).toContain('--no-interactive'); expect(content).toContain('X-Naia-Bridge-Version'); }
  for (const content of [renderSystemdUnit(o), renderLaunchdPlist(o), renderWindowsStartupVbs(o)]) expect(content).toContain('NAIA_BRIDGE_SERVICE_MODE');
  expect(renderLaunchdPlist(o)).toContain('/a&amp;b/node'); expect(renderWindowsTaskXml(o)).toContain('<Hidden>true</Hidden>');
 });
 it('rejects unsafe manager paths', async () => { const { options } = await setup(); for (const key of ['nodeExecPath','bridgeEntryPath','stateDir','configPath'] as const) expect(() => createServiceManager({ ...options, [key]: 'bad\npath' })).toThrow(); });
});
describe('service actions', () => {
 it('prints unquoted systemd log paths with escaped specifiers', () => {
  const unit = renderSystemdUnit({ nodeExecPath:'/node', bridgeEntryPath:'/entry', stateDir:'/state%dir', currentVersion:'1' });
  expect(unit).toContain('StandardOutput=append:/state%%dir/daemon.log\n');
  expect(unit).toContain('StandardError=append:/state%%dir/daemon.log\n');
 });
 it('resolves missing paths using their existing ancestor', async () => {
  const { options, home } = await setup();
  const manager = createServiceManager({ ...options, resolveRealPath:true, configPath:path.join(home,'missing','config.json') });
  expect((await manager.runAction('install', { printOnly:true })).ok).toBe(true);
  expect((await manager.status()).installed).toBe(false);
 });
 it.each(['linux','darwin','win32'] as const)('uninstalls and purges %s after command failures', async platform => {
  const calls: string[] = [];
  const { manager, options } = await setup(platform, { execFile: async (_file, args) => { calls.push(args[0]); if (args.includes('disable') || args.includes('bootout') || args.includes('unload') || args.includes('/End') || args.includes('/Delete')) throw Error('not running'); return { stdout:'' }; } });
  const installed = await manager.runAction('install'); expect(installed.ok).toBe(true);
  await mkdir(options.stateDir,{recursive:true}); await writeFile(path.join(options.stateDir,'config.json'),'x');
  expect((await manager.runAction('uninstall',{purge:true})).ok).toBe(true);
  if (installed.definitionPath) expect(existsSync(installed.definitionPath)).toBe(false);
  expect(existsSync(path.join(options.stateDir,'config.json'))).toBe(false);
  if (platform === 'darwin') expect(calls).toContain('unload');
 });
 it.each(['true','disabled'])('bootstraps macOS before starting and detects %s', async disabled => {
  const calls: string[] = [];
  const { manager } = await setup('darwin', { execFile: async (_file,args) => { calls.push(args[0]); if (args[0] === 'print') throw Error('not loaded'); return { stdout: args[0] === 'print-disabled' ? `"land.naia.bridge" => ${disabled}` : '' }; } });
  await manager.runAction('install'); await manager.runAction('start');
  expect(calls.indexOf('bootstrap')).toBeGreaterThanOrEqual(0); expect(calls.indexOf('bootstrap')).toBeLessThan(calls.indexOf('kickstart'));
  expect((await manager.status()).autostartEnabled).toBe(false);
 });
 it('isolates Windows backends and reads only the CSV status column', async () => {
  let denied = true;
  const { manager, home } = await setup('win32', { execFile: async (_file,args) => { if (args[0] === '/Create' && denied) throw Error('access denied'); if (args.includes('/XML')) return {stdout:'<Enabled>true</Enabled>'}; if (args.includes('CSV')) return {stdout:'"Status","Scheduled Task State","Description"\r\n"Ready","Disabled","Running, elsewhere"\r\n'}; return {stdout:''}; } });
  const fallback = await manager.runAction('install',{enable:false}); expect(fallback.definitionPath).toMatch(/\.vbs\.disabled$/); expect(existsSync(fallback.definitionPath!)).toBe(true);
  denied = false; const installed = await manager.runAction('install'); expect(installed.definitionPath).toBeNull(); expect(existsSync(fallback.definitionPath!)).toBe(false);
  expect((await manager.runAction('install',{printOnly:true})).definitionPath).toBeNull();
  expect(await manager.status()).toMatchObject({ backend:'schtasks', definitionPath:null, running:false, autostartEnabled:false });
  expect(home).toBeTruthy();
 });
 it('defaults both Windows backends to disabled and reports renamed paths', async () => {
  let disabled = false;
  const task = await setup('win32', { execFile: async (_file,args) => { if (args.includes('/DISABLE')) disabled = true; if (args.includes('/XML') && args[0] === '/Query') return { stdout: `<Enabled>${!disabled}</Enabled>` }; return { stdout: '' }; } });
  await task.manager.runAction('install'); expect((await task.manager.status()).autostartEnabled).toBe(false);
  const fallback = await setup('win32', { execFile: async () => { throw Error('access denied'); } });
  const installed = await fallback.manager.runAction('install'); expect((await fallback.manager.status()).autostartEnabled).toBe(false);
  const enabled = await fallback.manager.runAction('enable'); expect(enabled.definitionPath).toBe(installed.definitionPath!.replace(/\.disabled$/, ''));
  const result = await fallback.manager.runAction('disable'); expect(result.definitionPath).toBe(installed.definitionPath);
 });
 it.each(['linux','darwin','win32'] as const)('prints %s without writes or calls', async platform => { const { manager, execFile, options } = await setup(platform); const result = await manager.runAction('install',{printOnly:true,enable:true,start:true}); expect(result.printed).toBe(true); expect(result.commands.length).toBeGreaterThan(0); expect(execFile).not.toHaveBeenCalled(); expect(existsSync(options.stateDir)).toBe(false); });
 it.each(['linux','darwin'] as const)('installs and reports %s using argv calls', async platform => { const { manager, execFile } = await setup(platform); const result = await manager.runAction('install'); expect(result.ok).toBe(true); expect(await readFile(result.definitionPath!, 'utf8')).toContain('--service-mode'); expect(execFile.mock.calls.every(c => c[2].shell === false)).toBe(true); const s = await manager.status(); expect(s.installed).toBe(true); expect(s.installedVersion).toBe('1.0'); expect(s.execPathMissing).toBe(true); });
 it.each(['yes','no'] as const)('reports Linux linger %s independently of daemon reachability', async linger => { const { manager } = await setup('linux', { probeDaemonReachable: async () => true, execFile: async (file) => ({ stdout: file === 'loginctl' ? `Linger=${linger}` : '' }) }); const status = await manager.status(); expect(status.lingerEnabled).toBe(linger === 'yes'); expect(status.warnings.length).toBe(linger === 'no' ? 1 : 0); expect(status.running).toBe(false); expect(status.daemonReachable).toBe(true); });
 it('reports version drift from the installed manifest', async () => { const { manager, options } = await setup(); await manager.runAction('install'); const updated = createServiceManager({ ...options, currentVersion:'2.0' }); const status = await updated.status(); expect(status.installedVersion).toBe('1.0'); expect(status.versionMismatch).toBe(true); });
 it.each(['success','failure','denied'] as const)('cleans Windows private task XML on %s', async mode => { let seen = ''; const { manager, options } = await setup('win32', { execFile: async (_file, argv, opts) => { expect(opts.shell).toBe(false); if (argv[0] === '/Create') { seen = argv[argv.indexOf('/XML') + 1]; expect(existsSync(seen)).toBe(true); if (mode === 'failure') throw new Error('unexpected'); if (mode === 'denied') throw new Error('Access denied by policy'); } return { stdout:'' }; } }); const r = await manager.runAction('install'); if (mode === 'failure') expect(r).toMatchObject({ ok: false, error: 'unexpected' }); else expect(r.backend).toBe(mode === 'denied' ? 'startup-vbs' : 'schtasks'); expect(path.dirname(seen)).toBe(path.join(options.stateDir,'tmp')); expect(existsSync(seen)).toBe(false); expect(await readdir(path.join(options.stateDir,'tmp'))).toEqual([]); });
 it('preserves state by default and only purges known files', async () => { const { manager, home, options } = await setup(); await mkdir(options.stateDir,{recursive:true}); const files = ['config.json','identity.json','pairings.json','audit.jsonl','other']; for (const f of files) await writeFile(path.join(options.stateDir,f),'data'); const outside = path.join(home,'outside'); await writeFile(outside,'safe'); await manager.runAction('install'); await manager.runAction('uninstall'); for (const f of files) expect(existsSync(path.join(options.stateDir,f))).toBe(true); await manager.runAction('uninstall',{purge:true}); for (const f of files.slice(0,4)) expect(existsSync(path.join(options.stateDir,f))).toBe(false); expect(existsSync(path.join(options.stateDir,'other'))).toBe(true); expect(await readFile(outside,'utf8')).toBe('safe'); });
});
