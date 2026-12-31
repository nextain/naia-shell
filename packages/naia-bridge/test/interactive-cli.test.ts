import { EventEmitter } from "node:events";
import { spawnSync } from "node:child_process";
import { PassThrough } from "node:stream";
import { mkdtempSync, mkdirSync, symlinkSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { finalizeEffectiveBridgeConfig, parseArgs } from "../bin/naia-bridge.mjs";
import { resolveEffectiveConfig, validateBridgeConfig } from "../src/config.js";
import { resolveConsoleLeaseMode, resolveLaunchMode, shouldLoadAmbientConfig, validateInteractiveWorkspacePath, resolveSafeOllamaPullArgs, runSafeOllamaPull, runSetupWizard, startLiveConsole } from "../src/interactive-cli.js";
import { buildBridgeConnectUrl } from "../src/open-browser.js";
import { LOCAL_MODEL_RECOMMENDATION_CATALOG } from "../src/model-defaults.js";

const base = { stdinIsTTY: true, stdoutIsTTY: true, ciEnv: false, printReadyJson: false, explicitInteractive: false, explicitNoInteractive: false, configExists: false, hasExplicitRuntimeFlags: false };
async function consoleConfig() {
 const result = await runSetupWizard({ configPath: "unused", stdout: new PassThrough(), ask: vi.fn().mockResolvedValueOnce("").mockResolvedValueOnce(os.tmpdir()).mockResolvedValue(""), detectGpus: async () => [], detectAdapters: async () => [], discoverProviders: async () => [], probeVoice: async () => ({ reachable: false, ttsReady: false, url: "" }), saveConfig: async () => {} });
 return result.config!;
}
function tty() { const input = new PassThrough() as PassThrough & { isTTY: boolean; setRawMode: ReturnType<typeof vi.fn> }; input.isTTY = true; input.setRawMode = vi.fn(); return input; }
describe("interactive CLI", () => {
 it("discards partial stream input during pull with TERM=dumb", async () => {
  const input = tty(); const output = new PassThrough(); let text = ""; output.on("data", (v) => { text += v; });
  let finishPull!: () => void; const save = vi.fn(); const quit = vi.fn();
  const pull = vi.fn(() => new Promise<{ ok: boolean; exitCode: number | null; canceled: boolean }>((resolve) => { finishPull = () => resolve({ ok: true, exitCode: 0, canceled: false }); }));
  const handle = startLiveConsole({ stdin: input, stdout: output, env: { TERM: "dumb" }, config: await consoleConfig(), configPath: "x", stateDir: "x", baseUrl: "x", version: "1", updateRuntimeConfig: vi.fn(), pairingStore: { generateCode: () => ({ code: "new", expiresAt: 0 }) }, pairingCode: "old", connectUrl: "x", onQuit: quit, saveConfig: save, detectGpus: async () => [], discoverProviders: async () => [], pull });
  try {
   input.write("m\n"); await vi.waitFor(() => expect(text).toContain("Model number")); input.write("1\n");
   await vi.waitFor(() => expect(text).toContain("Download now?")); input.write("y\n"); await vi.waitFor(() => expect(pull).toHaveBeenCalled());
   input.write("y"); finishPull(); await vi.waitFor(() => expect(text).toContain("Save configuration?")); input.write("\n");
   await new Promise((resolve) => setTimeout(resolve, 50)); expect(save).not.toHaveBeenCalled(); input.write("q\n"); await handle.done; expect(quit).toHaveBeenCalledOnce();
  } finally { handle.dispose(); }
 });
 it("drains real Linux PTY input during pull and exits naturally", async () => {
  if (process.platform !== "linux" || spawnSync("python3", ["--version"]).error) { console.log("Skipping real PTY test: Linux or python3 unavailable"); return; }
  const config = await consoleConfig();
  const js = `import { startLiveConsole } from './dist/interactive-cli.js';
const h = startLiveConsole({ config: ${JSON.stringify(config)}, configPath:'x', stateDir:'x', baseUrl:'x', version:'1', updateRuntimeConfig:()=>{}, pairingStore:{generateCode:()=>({code:'CODE2',expiresAt:0})}, pairingCode:'CODE1', connectUrl:'x', onQuit:()=>console.log('[QUIT]'), saveConfig:async()=>console.log('[SAVE]'), detectGpus:async()=>[], discoverProviders:async()=>[], probeVoice:async()=>({reachable:false,ttsReady:false,url:''}), pull:async()=>{console.log('[PULL_STARTED]'); await new Promise(r=>setTimeout(r,500)); return {ok:true,exitCode:0,canceled:false};} });
await h.done;`;
  const python = `import os, pty, subprocess, select, time, sys
master, slave = pty.openpty()
env = dict(os.environ, TERM='xterm')
p = subprocess.Popen(['node', '--input-type=module', '-e', sys.argv[1]], stdin=slave, stdout=slave, stderr=slave, env=env)
os.close(slave)
buf = b''
def wait_for(s):
 global buf
 end = time.monotonic() + 8
 while s not in buf and time.monotonic() < end:
  if select.select([master], [], [], 0.1)[0]:
   try: buf += os.read(master, 65536)
   except OSError: break
 if s not in buf: raise AssertionError('missing '+repr(s)+' output='+repr(buf))
 buf = buf.split(s, 1)[1]
def send(s): os.write(master, s)
try:
 wait_for(b'[q] Quit'); send(b'p'); wait_for(b'New pairing code'); send(b'n\\n'); wait_for(b'CODE2')
 send(b'h'); wait_for(b'Keys: s status'); send(b's'); wait_for(b'host:')
 send(b'm'); wait_for(b'Model number'); send(b'1\\n'); wait_for(b'Download now?'); send(b'y\\n')
 wait_for(b'[PULL_STARTED]'); send(b'y\\n'); wait_for(b'Save configuration? [y/N] ')
 time.sleep(0.2)
 if select.select([master], [], [], 0)[0]: buf += os.read(master, 65536)
 assert b'[SAVE]' not in buf, repr(buf)
 send(b'n\\n'); time.sleep(0.2); send(b'q'); wait_for(b'[QUIT]')
 p.wait(timeout=4)
 assert p.returncode == 0 and b'[SAVE]' not in buf, repr(buf)
finally:
 if p.poll() is None: p.kill(); p.wait()
 os.close(master)`;
  const result = spawnSync("python3", ["-c", python, js], { cwd: path.resolve(process.cwd()), encoding: "utf8", timeout: 20000 });
  expect(result.error?.message ?? result.stderr).toBe(""); expect(result.status).toBe(0);
 }, 25000);
 it("discards partial and complete input and cancels a real child on Linux PTYs", async () => {
  if (process.platform !== "linux" || spawnSync("python3", ["--version"]).error?.code === "ENOENT") { console.log("Skipping real PTY test: Linux or python3 unavailable"); return; }
  const config = await consoleConfig();
  const js = `import { spawn } from 'node:child_process';
import { startLiveConsole, runSafeOllamaPull } from './dist/interactive-cli.js';
const pull = async (tag, opts) => {
 const result = await runSafeOllamaPull(tag, { ...opts, findExecutable: async () => process.execPath, spawnImpl: (exe, args, options) => spawn(exe, ['-e', "console.log('[PULL_STARTED]'); console.log('[PULL_LINE]'); setTimeout(() => {}, 500)"], options) });
 console.log('[ABORTED='+result.canceled+']'); return result;
};
const h = startLiveConsole({ config: ${JSON.stringify(config)}, configPath:'x', stateDir:'x', baseUrl:'x', version:'1', updateRuntimeConfig:()=>{}, pairingStore:{generateCode:()=>({code:'CODE2',expiresAt:0})}, pairingCode:'CODE1', connectUrl:'x', onQuit:()=>console.log('[QUIT]'), saveConfig:async()=>console.log('[SAVE]'), detectGpus:async()=>[], discoverProviders:async()=>[], pull });
await h.done;`;
  const python = `import os, pty, subprocess, select, time, sys
def run(term, data, canceled):
 master, slave = pty.openpty()
 p = subprocess.Popen(['node', '--input-type=module', '-e', sys.argv[1]], stdin=slave, stdout=slave, stderr=slave, env=dict(os.environ, TERM=term))
 os.close(slave)
 buf = b''
 transcript = b''
 def wait_for(s):
  nonlocal buf, transcript
  end = time.monotonic() + 8
  while s not in buf and time.monotonic() < end:
   if select.select([master], [], [], 0.1)[0]:
    try: chunk = os.read(master, 65536)
    except OSError: break
    buf += chunk; transcript += chunk
  if s not in buf: raise AssertionError(repr((term, data, s, transcript)))
  buf = buf.split(s, 1)[1]
 def send(s): os.write(master, s)
 try:
  wait_for(b'[q] Quit'); send(b'm' if term == 'xterm' else b'm\\n')
  wait_for(b'Model number'); send(b'1\\n'); wait_for(b'Download now?'); send(b'y\\n')
  wait_for(b'[PULL_STARTED]'); wait_for(b'[PULL_LINE]'); send(data)
  wait_for(b'[ABORTED=' + (b'true' if canceled else b'false') + b']')
  wait_for(b'Save configuration? [y/N] '); send(b'\\n')
  time.sleep(0.15); send(b'q' if term == 'xterm' else b'q\\n'); wait_for(b'[QUIT]')
  p.wait(timeout=4)
  assert p.returncode == 0 and b'[SAVE]' not in transcript, repr((term, data, p.returncode, transcript))
  assert b'[PULL_STARTED]\\r\\n[PULL_LINE]\\r\\n' in transcript, repr(transcript)
 finally:
  if p.poll() is None: p.kill(); p.wait()
  os.close(master)
for term in ('xterm', 'dumb'):
 for data in (b'y', b'y\\n', b'q'):
  run(term, data, False)
 run(term, b'\\x03', True)`;
  const result = spawnSync("python3", ["-c", python, js], { cwd: path.resolve(process.cwd()), encoding: "utf8", timeout: 30000 });
  expect(result.error?.message ?? result.stderr).toBe(""); expect(result.status).toBe(0);
 }, 35000);
 it("uses a safe voice default when the environment URL is non-loopback", async () => {
  const old = process.env.NAIA_LOCAL_VOICE_URL; process.env.NAIA_LOCAL_VOICE_URL = "http://192.168.1.50:8910";
  try {
   const output = new PassThrough(); let text = ""; output.on("data", (v) => { text += v; });
   const ask = vi.fn().mockResolvedValueOnce("").mockResolvedValueOnce(os.tmpdir()).mockResolvedValueOnce("y").mockResolvedValue("");
   const result = await runSetupWizard({ configPath: "unused", stdout: output, ask, detectGpus: async () => [], detectAdapters: async () => [], discoverProviders: async () => [], probeVoice: async () => { throw new Error("offline"); }, saveConfig: async () => {} });
   expect(result.saved).toBe(true); expect(result.config?.localVoiceBaseUrl).toBe("http://127.0.0.1:8910"); expect(ask).toHaveBeenCalledWith("Voice URL [http://127.0.0.1:8910]: ");
  } finally { if (old === undefined) delete process.env.NAIA_LOCAL_VOICE_URL; else process.env.NAIA_LOCAL_VOICE_URL = old; }
 });
 it("does not leak a raw hotkey into an unmocked question", async () => {
  const input = tty(); const output = new PassThrough(); let text = ""; output.on("data", (v) => { text += v; }); const rotate = vi.fn(); const quit = vi.fn();
  const handle = startLiveConsole({ stdin: input, stdout: output, env: { TERM: "xterm" }, config: await consoleConfig(), configPath: "x", stateDir: "x", baseUrl: "x", version: "1", updateRuntimeConfig: vi.fn(), pairingStore: { generateCode: () => ({ code: "new", expiresAt: 0 }) }, pairingCode: "old", connectUrl: "x", relayClient: { bridgeId: "x", getState: () => "off", reconnectNow: vi.fn(), updatePairingCode: rotate }, onQuit: quit, detectGpus: async () => [], probeVoice: async () => ({ reachable: false, ttsReady: false, url: "" }) });
  try { input.write("p"); await vi.waitFor(() => expect(text).toContain("New pairing code")); input.write("n\n"); await vi.waitFor(() => expect(rotate).toHaveBeenCalledWith("new")); expect(input.isPaused()).toBe(false); input.write("h"); input.write("s"); input.write("q"); await handle.done; expect(text).toContain("Keys: s status"); expect(text).toContain("host:"); expect(quit).toHaveBeenCalledOnce(); } finally { handle.dispose(); }
 });
 it("discards input typed during pull before the unmocked save prompt", async () => {
  const input = tty(); const output = new PassThrough(); let text = ""; output.on("data", (v) => { text += v; });
  const quit = vi.fn(); const save = vi.fn(); const child = new EventEmitter() as EventEmitter & { kill: () => void }; child.kill = vi.fn();
  const spawnImpl = vi.fn(() => { input.write("y\n"); return child; });
  const pull = (tag: string, opts?: Parameters<typeof runSafeOllamaPull>[1]) => runSafeOllamaPull(tag, { ...opts, findExecutable: async () => "/ollama", spawnImpl: spawnImpl as never });
  const handle = startLiveConsole({ stdin: input, stdout: output, env: { TERM: "xterm" }, config: await consoleConfig(), configPath: "x", stateDir: "x", baseUrl: "x", version: "1", updateRuntimeConfig: vi.fn(), pairingStore: { generateCode: () => ({ code: "new", expiresAt: 0 }) }, pairingCode: "old", connectUrl: "x", onQuit: quit, saveConfig: save, detectGpus: async () => [], discoverProviders: async () => [], pull });
  try {
   input.write("m"); await vi.waitFor(() => expect(text).toContain("Model number")); input.write("1\n");
   await vi.waitFor(() => expect(text).toContain("Download now?")); input.write("y\n"); await vi.waitFor(() => expect(spawnImpl).toHaveBeenCalled()); child.emit("close", 0);
   await vi.waitFor(() => expect(text).toContain("Save configuration?")); await new Promise((resolve) => setTimeout(resolve, 30)); expect(save).not.toHaveBeenCalled();
   input.write("n\n"); await vi.waitFor(() => expect(input.isPaused()).toBe(false)); input.write("q"); await handle.done; expect(quit).toHaveBeenCalledOnce(); expect(save).not.toHaveBeenCalled();
  } finally { handle.dispose(); }
 });
 it("pauses raw mode during pull and ignores keys until it completes", async () => {
  const input = tty(); const output = new PassThrough(); output.resume(); const quit = vi.fn(); const child = new EventEmitter() as EventEmitter & { kill: () => void }; child.kill = vi.fn();
  const spawnImpl = vi.fn(() => { expect(input.setRawMode).toHaveBeenLastCalledWith(true); input.write("q"); return child; });
  const pull = (tag: string, opts?: Parameters<typeof runSafeOllamaPull>[1]) => runSafeOllamaPull(tag, { ...opts, findExecutable: async () => "/ollama", spawnImpl: spawnImpl as never });
  const handle = startLiveConsole({ stdin: input, stdout: output, env: { TERM: "xterm" }, config: await consoleConfig(), configPath: "x", stateDir: "x", baseUrl: "x", version: "1", updateRuntimeConfig: vi.fn(), pairingStore: { generateCode: () => ({ code: "new", expiresAt: 0 }) }, pairingCode: "old", connectUrl: "x", onQuit: quit, ask: vi.fn().mockResolvedValueOnce("1").mockResolvedValueOnce("y").mockResolvedValue(""), detectGpus: async () => [], discoverProviders: async () => [], pull });
  try { input.write("m"); await vi.waitFor(() => expect(spawnImpl).toHaveBeenCalled()); child.emit("close", 0); await vi.waitFor(() => expect(input.setRawMode).toHaveBeenLastCalledWith(true)); expect(quit).not.toHaveBeenCalled(); } finally { handle.dispose(); }
 });
 it("keeps a blank port and supports TERM=dumb line input", async () => {
  const input = tty(); const output = new PassThrough(); let text = ""; output.on("data", (v) => { text += v; }); const update = vi.fn(); const quit = vi.fn();
  const handle = startLiveConsole({ stdin: input, stdout: output, env: { TERM: "dumb" }, config: await consoleConfig(), configPath: "x", stateDir: "x", baseUrl: "x", version: "1", updateRuntimeConfig: update, pairingStore: { generateCode: () => ({ code: "new", expiresAt: 0 }) }, pairingCode: "old", connectUrl: "x", onQuit: quit });
  try { input.write("c\n"); await vi.waitFor(() => expect(text).toContain("Field (Enter")); input.write("port\n"); await vi.waitFor(() => expect(text).toContain("New value:")); input.write("\n"); await vi.waitFor(() => expect(text).toContain("Save configuration?")); input.write("n\n"); await new Promise((resolve) => setTimeout(resolve, 30)); expect(update).toHaveBeenCalled(); input.write("s\n"); await vi.waitFor(() => expect(text).toContain("127.0.0.1:3940")); input.write("q\n"); await handle.done; expect(quit).toHaveBeenCalledOnce(); expect(input.setRawMode).toHaveBeenCalledOnce(); expect(input.setRawMode).toHaveBeenCalledWith(false); } finally { handle.dispose(); }
 });
 it("isolates legacy launches and checks TTY before overrides", () => {
  expect(resolveLaunchMode(base)).toBe("wizard");
  expect(resolveLaunchMode({ ...base, configExists: true })).toBe("console");
  for (const patch of [{ subcommand: "start" }, { printReadyJson: true }, { explicitNoInteractive: true }, { ciEnv: true }, { stdinIsTTY: false }, { stdoutIsTTY: false }, { hasExplicitRuntimeFlags: true }]) expect(resolveLaunchMode({ ...base, ...patch })).toBe("non_interactive");
  expect(resolveLaunchMode({ ...base, subcommand: "setup", configExists: true })).toBe("wizard");
  expect(resolveLaunchMode({ ...base, explicitInteractive: true, hasExplicitRuntimeFlags: true, configExists: true })).toBe("console");
  expect(() => resolveLaunchMode({ ...base, subcommand: "setup", stdinIsTTY: false })).toThrow("Interactive setup requires a TTY.");
  expect(() => resolveLaunchMode({ ...base, explicitInteractive: true, ciEnv: true })).toThrow("--interactive requires a TTY.");
  expect(shouldLoadAmbientConfig("non_interactive")).toBe(false);
  expect(shouldLoadAmbientConfig("non_interactive", "/explicit")).toBe(true);
  expect(shouldLoadAmbientConfig("wizard")).toBe(true);
 });
 it("checks and canonicalizes workspace directories", () => {
  const temp = mkdtempSync(path.join(os.tmpdir(), "bridge-cli-"));
  try {
   mkdirSync(path.join(temp, "workspace")); symlinkSync(path.join(temp, "workspace"), path.join(temp, "link"));
   expect(validateInteractiveWorkspacePath("~/link", { homeDir: temp })).toEqual({ ok: true, resolved: path.join(temp, "workspace") });
   expect(validateInteractiveWorkspacePath("  ~/link  ", { homeDir: temp }).ok).toBe(true);
   writeFileSync(path.join(temp, "file"), "x");
   expect(validateInteractiveWorkspacePath(path.join(temp, "file"))).toMatchObject({ ok: false, error: "Workspace is not a directory" });
   expect(validateInteractiveWorkspacePath("C:\\").ok).toBe(false);
   expect(validateInteractiveWorkspacePath("/").ok).toBe(false);
   expect(validateInteractiveWorkspacePath("").ok).toBe(false);
   expect(validateInteractiveWorkspacePath(path.join(temp, "new"))).toMatchObject({ ok: false, missing: true });
   expect(validateInteractiveWorkspacePath(path.join(temp, "new"), { allowCreate: true }).ok).toBe(true);
  } finally { rmSync(temp, { recursive: true, force: true }); }
 });
 it("rejects unsafe tags and executes validated argv without a shell", async () => {
  for (const tag of ["gemma3; rm -rf /", "--insecure", "model\nname", "model name"]) expect(() => resolveSafeOllamaPullArgs(tag)).toThrow();
  const child = new EventEmitter() as EventEmitter & { kill: () => void }; child.kill = vi.fn(() => { child.emit("close", null); });
  const spawn = vi.fn(() => child); const audit = vi.fn(); const controller = new AbortController();
  const result = runSafeOllamaPull("gemma3:4b", { findExecutable: vi.fn(async () => "/bin/ollama"), spawnImpl: spawn as never, signal: controller.signal, onAuditEvent: audit });
  await vi.waitFor(() => expect(spawn).toHaveBeenCalled()); controller.abort();
  expect(await result).toEqual({ ok: false, exitCode: null, canceled: true });
  expect(spawn).toHaveBeenCalledWith("/bin/ollama", ["pull", "gemma3:4b"], expect.objectContaining({ shell: false, windowsHide: true }));
  expect(audit).toHaveBeenCalledWith(expect.objectContaining({ event: "ollama_pull", canceled: true }));
  await runSafeOllamaPull("bad\nmodel", { onAuditEvent: audit });
  expect(audit).toHaveBeenLastCalledWith(expect.objectContaining({ model: "[invalid]" }));
 });
 it("shows tier caveats and declines pull by default before saving", async () => {
  const temp = mkdtempSync(path.join(os.tmpdir(), "bridge-wizard-"));
  try {
   const output = new PassThrough(); let text = ""; output.on("data", (data) => { text += data.toString(); });
   const answers = ["1", "", temp, "", "", ""]; const save = vi.fn(async () => {}); const pull = vi.fn(); const audit = vi.fn();
   const result = await runSetupWizard({ configPath: path.join(temp, "config.json"), stdout: output, ask: async () => answers.shift() ?? "", detectGpus: async () => [{ index: 0, name: "gpu", memoryTotalMb: 16384, memoryFreeMb: 16000, memoryUsedMb: 384, utilizationPct: 0 }], detectAdapters: async () => [], discoverProviders: async () => [], probeVoice: async () => ({ reachable: false, ttsReady: false, url: "http://127.0.0.1:8910" }), saveConfig: save, pull: pull as never, onAuditEvent: audit });
   const model = LOCAL_MODEL_RECOMMENDATION_CATALOG.find((x) => x.id === "qwen4-35b-a3b")!;
   for (const caveat of model.caveats) expect(text).toContain(caveat);
   expect(pull).not.toHaveBeenCalled(); expect(result.saved).toBe(true); expect(save).toHaveBeenCalledOnce(); expect(audit).toHaveBeenCalledWith({ event: "config_saved" }); expect(JSON.stringify(result.config)).not.toMatch(/pairingCode|token/);
  } finally { rmSync(temp, { recursive: true, force: true }); }
 });
 it("serializes console actions, rotates pairing without saving secrets and restores raw mode", async () => {
  const input = new PassThrough() as PassThrough & { isTTY: boolean; setRawMode: ReturnType<typeof vi.fn> }; input.isTTY = true; input.setRawMode = vi.fn();
  const output = new PassThrough(); let text = ""; output.on("data", (chunk) => { text += chunk.toString(); });
  const temp = mkdtempSync(path.join(os.tmpdir(), "bridge-console-"));
  try {
   const wizard = await runSetupWizard({ configPath: path.join(temp, "config.json"), ask: vi.fn().mockResolvedValueOnce("").mockResolvedValueOnce(temp).mockResolvedValue(""), detectGpus: async () => [], detectAdapters: async () => [], discoverProviders: async () => [], probeVoice: async () => ({ reachable: false, ttsReady: false, url: "http://127.0.0.1:8910" }), saveConfig: async () => {} });
   const rotate = vi.fn(); const quit = vi.fn(); const save = vi.fn(async () => {});
   const handle = startLiveConsole({ stdin: input, stdout: output, env: { NO_COLOR: "1", TERM: "xterm" }, config: wizard.config!, configPath: "config", stateDir: "state", baseUrl: "http://127.0.0.1:3940", version: "1", updateRuntimeConfig: vi.fn(), pairingStore: { generateCode: () => ({ code: "new-secret", expiresAt: 0 }) }, pairingCode: "old-secret", connectUrl: "https://example.com", relayClient: { bridgeId: "id", getState: () => "disconnected", reconnectNow: vi.fn(), updatePairingCode: rotate }, onQuit: quit, saveConfig: save, ask: vi.fn().mockResolvedValueOnce("n"), detectGpus: async () => [] });
   input.emit("keypress", "p", { name: "p" }); input.emit("keypress", "h", { name: "h" }); input.emit("keypress", "q", { name: "q" });
   await handle.done;
   expect(rotate).toHaveBeenCalledWith("new-secret"); expect(quit).toHaveBeenCalledOnce(); expect(save).not.toHaveBeenCalled(); expect(text).not.toContain("\x1b["); expect(input.setRawMode).toHaveBeenLastCalledWith(false);
  } finally { rmSync(temp, { recursive: true, force: true }); }
 });
 it("processes rapid status, model, config, relay, voice and quit in order", async () => {
  const temp = mkdtempSync(path.join(os.tmpdir(), "bridge-actions-"));
  try {
   const silent = new PassThrough(); silent.resume();
   const wizard = await runSetupWizard({ configPath: path.join(temp, "config.json"), stdout: silent, ask: vi.fn().mockResolvedValueOnce("").mockResolvedValueOnce(temp).mockResolvedValue(""), detectGpus: async () => [], detectAdapters: async () => [], discoverProviders: async () => [], probeVoice: async () => ({ reachable: false, ttsReady: false, url: "http://127.0.0.1:8910" }), saveConfig: async () => {} });
   const input = new PassThrough() as PassThrough & { isTTY: boolean; setRawMode: ReturnType<typeof vi.fn> }; input.isTTY = true; input.setRawMode = vi.fn();
   const output = new PassThrough(); let text = ""; output.on("data", (data) => { text += data.toString(); });
   const reconnect = vi.fn(); const update = vi.fn(); const quit = vi.fn();
   const handle = startLiveConsole({ stdin: input, stdout: output, env: { TERM: "xterm", NO_COLOR: "1" }, config: { ...wizard.config!, relayEnabled: true, relayUrl: "wss://example.com" }, configPath: "config", stateDir: "state", baseUrl: "http://127.0.0.1:3940", version: "1", updateRuntimeConfig: update, relayClient: { bridgeId: "id", getState: () => "disconnected", reconnectNow: reconnect, updatePairingCode: vi.fn() }, pairingStore: { generateCode: () => ({ code: "hidden", expiresAt: 0 }) }, pairingCode: "hidden", connectUrl: "https://example.com", onQuit: quit, ask: vi.fn().mockResolvedValueOnce("").mockResolvedValueOnce("").mockResolvedValueOnce(""), detectGpus: async () => [], discoverProviders: async () => [], probeVoice: async () => ({ reachable: true, ttsReady: true, url: "http://127.0.0.1:8910" }) });
   for (const key of ["s", "m", "c", "r", "v", "h", "q"]) input.emit("keypress", key, { name: key });
   await handle.done;
   expect(reconnect).toHaveBeenCalledOnce(); expect(update).toHaveBeenCalledWith(expect.objectContaining({ voiceEnabled: true })); expect(quit).toHaveBeenCalledOnce();
   expect(text.indexOf("host:")).toBeLessThan(text.indexOf("Fields:")); expect(text).toContain("Voice: ready"); expect(input.setRawMode).toHaveBeenLastCalledWith(false);
  } finally { rmSync(temp, { recursive: true, force: true }); }
 });
 it("allows toggling voiceEnabled and saving in startLiveConsole under NAIA_BRIDGE_NO_RELAY=1 and --no-relay --no-open over a saved relay config (B6)", async () => {
  const savedBase = {
   ...(await consoleConfig()),
   voiceEnabled: true,
   relayEnabled: true,
   relayUrl: "wss://api.naia.land",
  };
  for (const [label, opts] of [
   ["env", parseArgs([], { NAIA_BRIDGE_NO_RELAY: "1" })],
   ["cli", parseArgs(["--no-relay", "--no-open"], {})],
  ] as const) {
   const effective = finalizeEffectiveBridgeConfig(
    resolveEffectiveConfig({
     mode: "console",
     cliOverrides: opts.explicitFlags,
     envOverrides: opts.envOverrides,
     savedConfig: savedBase,
     defaults: {
      ...savedBase,
      relayEnabled: opts.relayEnabled,
      relayUrl: undefined,
     },
    }),
   );
   expect(effective.relayEnabled, label).toBe(false);
   expect(effective.relayUrl, label).toBeUndefined();
   const validated = await validateBridgeConfig(effective);
   expect(validated.relayEnabled, label).toBe(false);
   expect(validated.relayUrl, label).toBeUndefined();

   const input = tty();
   const output = new PassThrough();
   let text = "";
   output.on("data", (chunk) => { text += chunk.toString(); });
   const update = vi.fn();
   const quit = vi.fn();
   let savedSnapshot: typeof effective | undefined;
   const save = vi.fn(async (_path: string, nextCfg: typeof effective) => {
    await validateBridgeConfig(nextCfg);
    savedSnapshot = nextCfg;
   });
   const handle = startLiveConsole({
    stdin: input,
    stdout: output,
    env: { TERM: "dumb", NO_COLOR: "1" },
    config: effective,
    configPath: "config.json",
    stateDir: "state",
    baseUrl: "http://127.0.0.1:3940",
    version: "1",
    updateRuntimeConfig: update,
    pairingStore: { generateCode: () => ({ code: "new-code", expiresAt: 0 }) },
    pairingCode: "old-code",
    connectUrl: "https://www.naia.land/app",
    onQuit: quit,
    saveConfig: save,
    ask: vi.fn().mockResolvedValueOnce("y"),
    detectGpus: async () => [],
    discoverProviders: async () => [],
    probeVoice: async () => ({ reachable: false, ttsReady: false, url: "" }),
   });
   try {
    input.write("v\n");
    await vi.waitFor(() => expect(save).toHaveBeenCalledOnce());
    input.write("q\n");
    await handle.done;
    expect(text, label).not.toContain("Action failed");
    expect(text, label).not.toContain("Invalid relayUrl");
    expect(update, label).toHaveBeenCalledWith(expect.objectContaining({ voiceEnabled: false }));
    expect(savedSnapshot, label).toBeDefined();
    expect(savedSnapshot?.voiceEnabled, label).toBe(false);
    expect(savedSnapshot?.relayEnabled, label).toBe(false);
    expect(savedSnapshot?.relayUrl, label).toBeUndefined();
    expect(quit, label).toHaveBeenCalledOnce();
   } finally {
    handle.dispose();
   }
  }
 });
 it("directs users to restart with relay flags/env on [r] and [c] -> relayEnabled when onRelayConfigChange is omitted (Nit #5)", async () => {
  const input = tty();
  const output = new PassThrough();
  let text = "";
  output.on("data", (chunk) => { text += chunk.toString(); });
  const quit = vi.fn();
  const ask = vi.fn().mockResolvedValueOnce("relayEnabled");
  const handle = startLiveConsole({
   stdin: input,
   stdout: output,
   env: { TERM: "dumb", NO_COLOR: "1" },
   config: { ...(await consoleConfig()), relayEnabled: false, relayUrl: undefined },
   configPath: "config.json",
   stateDir: "state",
   baseUrl: "http://127.0.0.1:3940",
   version: "1",
   updateRuntimeConfig: vi.fn(),
   pairingStore: { generateCode: () => ({ code: "new-code", expiresAt: 0 }) },
   pairingCode: "old-code",
   connectUrl: "https://www.naia.land/app",
   onQuit: quit,
   ask,
   detectGpus: async () => [],
   discoverProviders: async () => [],
   probeVoice: async () => ({ reachable: false, ttsReady: false, url: "" }),
  });
  try {
   input.write("r\n");
   await vi.waitFor(() =>
    expect(text).toContain("Relay disabled; restart naia-bridge with relay enabled in your launch flags or environment to reconnect."),
   );
   expect(text).not.toContain("configure it with [c]");

   input.write("c\n");
   await vi.waitFor(() =>
    expect(text).toContain("Relay reconfiguration requires restarting naia-bridge with updated launch flags or environment settings."),
   );
   expect(text).not.toContain("Action failed");

   input.write("q\n");
   await handle.done;
   expect(quit).toHaveBeenCalledOnce();
  } finally {
   handle.dispose();
  }
 });

 it("R12 N3: updates Connect URL with rotated pairing code on [p] -> [n] and subsequent [p] in both loopback and relay modes", async () => {
  // 1. Loopback mode with buildConnectUrl callback
  {
   const input = tty();
   const output = new PassThrough();
   let text = "";
   output.on("data", (chunk) => { text += chunk.toString(); });
   const quit = vi.fn();
   const ask = vi.fn().mockResolvedValueOnce("n").mockResolvedValueOnce("");
   const buildConnectUrl = (code: string) =>
    buildBridgeConnectUrl({
     appUrl: "https://www.naia.land/app",
     baseUrl: "http://127.0.0.1:3940",
     pairingCode: code,
    });
   const handle = startLiveConsole({
    stdin: input,
    stdout: output,
    env: { TERM: "dumb", NO_COLOR: "1" },
    config: await consoleConfig(),
    configPath: "config.json",
    stateDir: "state",
    baseUrl: "http://127.0.0.1:3940",
    version: "1",
    updateRuntimeConfig: vi.fn(),
    pairingStore: { generateCode: () => ({ code: "654321", expiresAt: 0 }) },
    pairingCode: "111111",
    connectUrl: buildConnectUrl("111111"),
    buildConnectUrl,
    onQuit: quit,
    ask,
    detectGpus: async () => [],
    discoverProviders: async () => [],
    probeVoice: async () => ({ reachable: false, ttsReady: false, url: "" }),
   });
   try {
    input.write("p\n");
    await vi.waitFor(() => expect(text).toContain("Pairing code: 654321"));
    expect(text).toContain(`Connect: ${buildConnectUrl("654321")}`);
    const afterFirstRotate = text.length;
    input.write("p\n");
    await vi.waitFor(() => expect(text.slice(afterFirstRotate)).toContain("Pairing code: 654321"));
    expect(text.slice(afterFirstRotate)).toContain(`Connect: ${buildConnectUrl("654321")}`);
    expect(text.slice(afterFirstRotate)).not.toContain("111111");
    input.write("q\n");
    await handle.done;
    expect(quit).toHaveBeenCalledOnce();
   } finally {
    handle.dispose();
   }
  }

  // 2. Relay mode with fallback URL replacement (no buildConnectUrl provided)
  {
   const input = tty();
   const output = new PassThrough();
   let text = "";
   output.on("data", (chunk) => { text += chunk.toString(); });
   const quit = vi.fn();
   const rotate = vi.fn();
   const ask = vi.fn().mockResolvedValueOnce("n").mockResolvedValueOnce("");
   const initialRelayUrl = buildBridgeConnectUrl({
    appUrl: "https://www.naia.land/app",
    relayUrl: "wss://api.naia.land",
    bridgeId: "br_relay_1",
    pairingCode: "222222",
   });
   const rotatedRelayUrl = buildBridgeConnectUrl({
    appUrl: "https://www.naia.land/app",
    relayUrl: "wss://api.naia.land",
    bridgeId: "br_relay_1",
    pairingCode: "987654",
   });
   const handle = startLiveConsole({
    stdin: input,
    stdout: output,
    env: { TERM: "dumb", NO_COLOR: "1" },
    config: { ...(await consoleConfig()), relayEnabled: true, relayUrl: "wss://api.naia.land" },
    configPath: "config.json",
    stateDir: "state",
    baseUrl: "http://127.0.0.1:3940",
    version: "1",
    updateRuntimeConfig: vi.fn(),
    relayClient: { bridgeId: "br_relay_1", getState: () => "connected", reconnectNow: vi.fn(), updatePairingCode: rotate },
    pairingStore: { generateCode: () => ({ code: "987654", expiresAt: 0 }) },
    pairingCode: "222222",
    connectUrl: initialRelayUrl,
    onQuit: quit,
    ask,
    detectGpus: async () => [],
    discoverProviders: async () => [],
    probeVoice: async () => ({ reachable: false, ttsReady: false, url: "" }),
   });
   try {
    input.write("p\n");
    await vi.waitFor(() => expect(text).toContain("Pairing code: 987654"));
    expect(rotate).toHaveBeenCalledWith("987654");
    expect(text).toContain(`Connect: ${rotatedRelayUrl}`);
    const afterFirstRotate = text.length;
    input.write("p\n");
    await vi.waitFor(() => expect(text.slice(afterFirstRotate)).toContain("Pairing code: 987654"));
    expect(text.slice(afterFirstRotate)).toContain(`Connect: ${rotatedRelayUrl}`);
    expect(text.slice(afterFirstRotate)).not.toContain("222222");
    input.write("q\n");
    await handle.done;
    expect(quit).toHaveBeenCalledOnce();
   } finally {
    handle.dispose();
   }
  }
 });

 it("R20 Fable NB#4 & Nit #3: prints deps.bridgeId in [s] without relayClient and omits unsupported callbacks from [c] and [h]", async () => {
  const input = tty();
  const output = new PassThrough();
  let text = "";
  output.on("data", (chunk) => { text += chunk.toString(); });
  const quit = vi.fn();
  const ask = vi.fn().mockResolvedValueOnce("");
  const handle = startLiveConsole({
   stdin: input,
   stdout: output,
   env: { TERM: "dumb", NO_COLOR: "1" },
   config: await consoleConfig(),
   configPath: "config.json",
   stateDir: "state",
   baseUrl: "http://127.0.0.1:3940",
   version: "1",
   bridgeId: "br_persistent_local_99",
   updateRuntimeConfig: vi.fn(),
   pairingStore: { generateCode: () => ({ code: "new-code", expiresAt: 0 }) },
   pairingCode: "old-code",
   connectUrl: "https://www.naia.land/app",
   onQuit: quit,
   ask,
   detectGpus: async () => [],
   discoverProviders: async () => [],
   probeVoice: async () => ({ reachable: false, ttsReady: false, url: "" }),
  });
  try {
   input.write("s\n");
   await vi.waitFor(() => expect(text).toContain("bridgeId: br_persistent_local_99"));
   expect(text).toContain("relay: off");

   input.write("c\n");
   await vi.waitFor(() => expect(text).toContain("Fields:"));
   const fieldsLine = text.split("\n").find((line) => line.startsWith("Fields:")) ?? "";
   expect(fieldsLine).toContain("model");
   expect(fieldsLine).toContain("voiceEnabled");
   expect(fieldsLine).toContain("adaptersConfig");
   expect(fieldsLine).not.toContain("workspaceAllow");
   expect(fieldsLine).not.toContain("relayEnabled");
   expect(fieldsLine).not.toContain("allowNonLoopbackBind");
   expect(fieldsLine).not.toContain(", host,");
   expect(fieldsLine).not.toContain(", port,");

   input.write("h\n");
   await vi.waitFor(() => expect(text).toContain("Keys: s status"));
   expect(text).not.toContain("host/port rebind;");
   expect(text).toContain("host/port, stateDir, adaptersConfig and --dev require restart.");

   input.write("q\n");
   await handle.done;
   expect(quit).toHaveBeenCalledOnce();
  } finally {
   handle.dispose();
  }
 });

 it("R21 NB#6: [s] displays actual listenHost:listenPort (e.g. ephemeral 43210 instead of configured 0) and leaseMode() output", async () => {
  const input = tty();
  const output = new PassThrough();
  let text = "";
  output.on("data", (chunk) => { text += chunk.toString(); });
  const quit = vi.fn();
  const cfg = { ...(await consoleConfig()), host: "127.0.0.1", port: 0 };
  const handle = startLiveConsole({
   stdin: input,
   stdout: output,
   env: { TERM: "dumb", NO_COLOR: "1" },
   config: cfg,
   configPath: "config.json",
   stateDir: "state",
   baseUrl: "http://127.0.0.1:43210",
   version: "1",
   bridgeId: "br_ephemeral_1",
   listenHost: "127.0.0.1",
   listenPort: 43210,
   leaseMode: () => "local-master",
   updateRuntimeConfig: vi.fn(),
   pairingStore: { generateCode: () => ({ code: "new-code", expiresAt: 0 }) },
   pairingCode: "old-code",
   connectUrl: "https://www.naia.land/app",
   onQuit: quit,
   detectGpus: async () => [],
   discoverProviders: async () => [],
   probeVoice: async () => ({ reachable: false, ttsReady: false, url: "" }),
  });
  try {
   input.write("s\n");
   await vi.waitFor(() => expect(text).toContain("host: 127.0.0.1:43210"));
   expect(text).not.toContain("host: 127.0.0.1:0");
   expect(text).toContain("lease: local-master");
   input.write("q\n");
   await handle.done;
   expect(quit).toHaveBeenCalledOnce();
  } finally {
   handle.dispose();
  }
 });

 it("R22 Fix4 (Astra NB1): resolveConsoleLeaseMode reflects account Master lease status and local fallback", () => {
  const leaseManager = {
   getLeaseStatus: vi.fn(({ remoteAuthority }: { selfOwnerId: string; remoteAuthority: boolean }) => ({
    mode: remoteAuthority ? "standby" : "active",
   })),
  };

  expect(
   resolveConsoleLeaseMode({
    bridgeId: "br_1",
    relayClient: {
     getMasterLeaseStatus: () => ({
      state: "active_master",
      masterEpoch: 2,
      expiresAt: Date.now() + 30_000,
      lastRenewedAt: Date.now(),
     }),
    },
    leaseManager,
   }),
  ).toBe("active");

  expect(
   resolveConsoleLeaseMode({
    bridgeId: "br_1",
    relayClient: {
     getMasterLeaseStatus: () => ({
      state: "standby",
      masterEpoch: 2,
      expiresAt: null,
      lastRenewedAt: null,
     }),
    },
    leaseManager,
   }),
  ).toBe("standby");

  expect(
   resolveConsoleLeaseMode({
    bridgeId: "br_1",
    relayClient: {
     getMasterLeaseStatus: () => ({
      state: "lease_expired_fenced",
      masterEpoch: 2,
      expiresAt: Date.now() - 1000,
      lastRenewedAt: Date.now() - 10_000,
     }),
    },
    leaseManager,
   }),
  ).toBe("fenced");

  expect(
   resolveConsoleLeaseMode({
    bridgeId: "br_1",
    relayClient: {
     getMasterLeaseStatus: () => ({
      state: "active_master",
      masterEpoch: 2,
      expiresAt: Date.now() + 30_000,
      lastRenewedAt: Date.now(),
      leaseExpiresInMs: 12_000,
     }),
    },
    leaseManager,
   }),
  ).toBe("active");

  expect(
   resolveConsoleLeaseMode({
    bridgeId: "br_1",
    relayClient: {
     getMasterLeaseStatus: () => ({
      state: "active_master",
      masterEpoch: 2,
      expiresAt: Date.now() - 1000,
      lastRenewedAt: Date.now() - 10_000,
      leaseExpiresInMs: 0,
     }),
    },
    leaseManager,
   }),
  ).toBe("fenced");

  expect(
   resolveConsoleLeaseMode({
    bridgeId: "br_1",
    relayClient: null,
    leaseManager,
   }),
  ).toBe("active");
  expect(leaseManager.getLeaseStatus).toHaveBeenCalledWith({
   selfOwnerId: "br_1",
   remoteAuthority: false,
  });
 });

 it("R24 Fix4 (Astra NB4): [s] and [p] dynamically reflect updated listener host/port getters and connectUrl", async () => {
  const stdin = new PassThrough();
  const stdout = new PassThrough();
  let out = "";
  stdout.on("data", (chunk) => { out += chunk.toString("utf8"); });
  let currentHost = "127.0.0.1";
  let currentPort = 3940;
  const askAnswers = [""];
  const handle = startLiveConsole({
   stdin,
   stdout,
   ask: async () => askAnswers.shift() ?? "",
   config: {
    version: 1,
    host: "127.0.0.1",
    port: 3940,
    allowNonLoopbackBind: false,
    workspaceAllow: ["/tmp"],
    sshAllow: [],
    originAllow: [],
    requireApproval: true,
    allowAutoApprove: false,
    allowExec: false,
    allowBrowser: false,
    allowBrowserLoopbackPorts: [],
    allowLanOpenAi: false,
    voiceEnabled: false,
    allowLanVoice: false,
    relayEnabled: false,
    appUrl: "https://www.naia.land/app",
    autoOpenBrowser: false,
    updatedAt: "2026-12-30T00:00:00.000Z",
   },
   configPath: "/tmp/config.json",
   stateDir: "/tmp/state",
   baseUrl: "http://127.0.0.1:3940",
   version: "2.0.0",
   listenHost: currentHost,
   listenPort: currentPort,
   getListenHost: () => currentHost,
   getListenPort: () => currentPort,
   updateRuntimeConfig: () => {},
   pairingStore: { generateCode: () => ({ code: "654321", expiresAt: Date.now() + 60_000 }) },
   pairingCode: "123456",
   connectUrl: "https://www.naia.land/app#naia-bridge?url=http%3A%2F%2F127.0.0.1%3A3940&code=123456",
   buildConnectUrl: (code) => `https://www.naia.land/app#naia-bridge?url=${encodeURIComponent(`http://${currentHost}:${currentPort}`)}&code=${code}`,
   detectGpus: async () => [],
   probeVoice: async () => ({ reachable: false, ttsReady: false, url: "" }),
   onQuit: () => {},
  });

  try {
   currentHost = "127.0.0.1";
   currentPort = 4999;
   stdin.write("s\n");
   await new Promise((r) => setTimeout(r, 30));
   expect(out).toContain("host: 127.0.0.1:4999");

   stdin.write("p\n");
   await new Promise((r) => setTimeout(r, 30));
   expect(out).toContain(encodeURIComponent("http://127.0.0.1:4999"));
  } finally {
   handle.dispose();
  }
 });
});
