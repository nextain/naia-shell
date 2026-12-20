import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { mkdtempSync, mkdirSync, symlinkSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { resolveLaunchMode, shouldLoadAmbientConfig, validateInteractiveWorkspacePath, resolveSafeOllamaPullArgs, runSafeOllamaPull, runSetupWizard, startLiveConsole } from "../src/interactive-cli.js";
import { LOCAL_MODEL_RECOMMENDATION_CATALOG } from "../src/model-defaults.js";

const base = { stdinIsTTY: true, stdoutIsTTY: true, ciEnv: false, printReadyJson: false, explicitInteractive: false, explicitNoInteractive: false, configExists: false, hasExplicitRuntimeFlags: false };
describe("interactive CLI", () => {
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
});
