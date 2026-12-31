import { spawn } from "node:child_process";
import { mkdirSync, realpathSync, statSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { emitKeypressEvents } from "node:readline";
import { createInterface } from "node:readline/promises";
import type { Readable, Writable } from "node:stream";
import { detectAdapters, findExecutableInPath } from "./adapters.js";
import { type BridgeConfigV1, saveBridgeConfig, validateBridgeConfig } from "./config.js";
import { resolveDefaultWorkspaceRoot } from "./default-workspace.js";
import { detectLocalGpus, probeLocalVoiceEngine, recommendLocalModelsForGpus, resolveLocalVoiceBaseUrl } from "./local-hardware.js";
import { discoverLocalLlmProviders, matchRecommendedModelsAgainstProviders } from "./local-llm.js";
import { LOCAL_MODEL_RECOMMENDATION_CATALOG, type RecommendedLocalModelEntry } from "./model-defaults.js";
import { validateModelName } from "./security.js";
import type { RelayBridgeClientHandle } from "./relay-client.js";
import type { RuntimeConfigSnapshot } from "./server.js";

export type CliLaunchMode = "non_interactive" | "wizard" | "console";
export interface CliLaunchModeInput {
 subcommand?: string; stdinIsTTY: boolean; stdoutIsTTY: boolean; ciEnv: boolean;
 printReadyJson: boolean; explicitInteractive: boolean; explicitNoInteractive: boolean;
 configExists: boolean; hasExplicitRuntimeFlags: boolean;
}
export function resolveLaunchMode(i: CliLaunchModeInput): CliLaunchMode {
 const noTty = !i.stdinIsTTY || !i.stdoutIsTTY || i.ciEnv;
 if (i.subcommand === "setup" && noTty) throw new Error("Interactive setup requires a TTY.");
 if (i.explicitInteractive && noTty) throw new Error("--interactive requires a TTY.");
 if (i.printReadyJson || i.explicitNoInteractive || noTty) return "non_interactive";
 if (i.subcommand === "setup") return "wizard";
 if (i.explicitInteractive) return i.configExists ? "console" : "wizard";
 if (i.subcommand || i.hasExplicitRuntimeFlags) return "non_interactive";
 return i.configExists ? "console" : "wizard";
}
export function shouldLoadAmbientConfig(mode: CliLaunchMode, explicitConfigPath?: string): boolean {
 return mode !== "non_interactive" || Boolean(explicitConfigPath);
}
export interface ResolveConsoleLeaseModeInput {
 bridgeId: string;
 relayClient?: {
  getMasterLeaseStatus?: () =>
   | (ReturnType<RelayBridgeClientHandle["getMasterLeaseStatus"]> & {
      leaseExpiresInMs?: number;
     })
   | null
   | undefined;
 } | null;
 leaseManager: { getLeaseStatus: (opts: { selfOwnerId: string; remoteAuthority: boolean }) => { mode: string } };
}
export function resolveConsoleLeaseMode(input: ResolveConsoleLeaseModeInput): string {
 const snap = input.relayClient?.getMasterLeaseStatus?.();
 if (snap) {
  if (snap.state === "active_master") {
   return typeof snap.leaseExpiresInMs === "number" && snap.leaseExpiresInMs <= 0
    ? "fenced"
    : "active";
  }
  if (snap.state === "lease_expired_fenced") return "fenced";
  return snap.state ?? "standby";
 }
 return input.leaseManager.getLeaseStatus({ selfOwnerId: input.bridgeId, remoteAuthority: Boolean(input.relayClient) }).mode;
}
export type WorkspacePathResult = { ok: true; resolved: string } | { ok: false; resolved: string; error: string; missing?: boolean };
export function validateInteractiveWorkspacePath(rawPath: string, options: { homeDir?: string; allowCreate?: boolean } = {}): WorkspacePathResult {
 rawPath = rawPath.trim();
 if (!rawPath) return { ok: false, resolved: "", error: "Workspace path is empty" };
 const expanded = /^~(?:[\\/]|$)/.test(rawPath) ? path.join(options.homeDir ?? os.homedir(), rawPath.slice(1).replace(/^[\\/]/, "")) : rawPath;
 const resolved = path.resolve(expanded);
 if (resolved === path.parse(resolved).root || /^[a-zA-Z]:[\\/]*$/.test(rawPath)) return { ok: false, resolved, error: "Filesystem root is not allowed" };
 try {
  try { if (!statSync(resolved).isDirectory()) return { ok: false, resolved, error: "Workspace is not a directory" }; }
  catch (err) {
   if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err;
   if (!options.allowCreate) return { ok: false, missing: true, resolved, error: "Workspace does not exist" };
   mkdirSync(resolved, { recursive: true, mode: 0o700 });
  }
  const real = realpathSync(resolved);
  if (real === path.parse(real).root) return { ok: false, resolved: real, error: "Filesystem root is not allowed" };
  return { ok: true, resolved: real };
 } catch (error) { return { ok: false, resolved, error: error instanceof Error ? error.message : "Workspace error" }; }
}
export function resolveSafeOllamaPullArgs(tag: string, _catalog: readonly RecommendedLocalModelEntry[] = LOCAL_MODEL_RECOMMENDATION_CATALOG): string[] {
 if (!validateModelName(tag) || !/^[A-Za-z0-9][A-Za-z0-9._:/-]*$/.test(tag)) throw new Error("Invalid model tag");
 return ["pull", tag];
}
export interface PullAuditEvent { event: "ollama_pull"; model: string; ok: boolean; exitCode: number | null; canceled: boolean }
export interface PullOptions { findExecutable?: typeof findExecutableInPath; spawnImpl?: typeof spawn; signal?: AbortSignal; onAuditEvent?: (event: PullAuditEvent) => void }
export async function runSafeOllamaPull(tag: string, options: PullOptions = {}): Promise<Omit<PullAuditEvent, "event" | "model">> {
 let result = { ok: false, exitCode: null as number | null, canceled: false };
 let auditModel = "[invalid]";
 try {
  const args = resolveSafeOllamaPullArgs(tag);
  auditModel = tag;
  if (options.signal?.aborted) result.canceled = true;
  else {
   const executable = await (options.findExecutable ?? findExecutableInPath)("ollama");
   if (options.signal?.aborted) result.canceled = true;
   else if (executable) result = await new Promise((resolve) => {
    let done = false; let canceled = false;
    const child = (options.spawnImpl ?? spawn)(executable, args, { shell: false, windowsHide: true, stdio: ["ignore", "inherit", "inherit"] });
    const finish = (exitCode: number | null) => { if (done) return; done = true; options.signal?.removeEventListener("abort", abort); resolve({ ok: !canceled && exitCode === 0, exitCode, canceled }); };
    const abort = () => { canceled = true; child.kill(); };
    child.once("error", () => finish(null)); child.once("close", (code) => finish(code));
    options.signal?.addEventListener("abort", abort, { once: true });
    if (options.signal?.aborted) abort();
   });
  }
 } catch { /* Invalid input and spawn failures are reported as failure. */ }
 try { options.onAuditEvent?.({ event: "ollama_pull", model: auditModel, ...result }); } catch { /* audit must not crash the bridge */ }
 return result;
}

type Input = Readable & { isTTY?: boolean; setRawMode?: (mode: boolean) => unknown };
type Output = Writable & { isTTY?: boolean };
export interface InteractiveIo { stdin?: Input; stdout?: Output; ask?: (question: string) => Promise<string> }
export interface WizardDeps extends InteractiveIo {
 configPath: string; config?: BridgeConfigV1 | null;
 detectGpus?: typeof detectLocalGpus; detectAdapters?: typeof detectAdapters;
 discoverProviders?: typeof discoverLocalLlmProviders; probeVoice?: typeof probeLocalVoiceEngine;
 totalmem?: () => number; platform?: NodeJS.Platform; arch?: string;
 saveConfig?: typeof saveBridgeConfig; onAuditEvent?: (event: { event: "config_saved" } | PullAuditEvent) => void;
 pull?: typeof runSafeOllamaPull;
}
function defaultConfig(): BridgeConfigV1 { return { version: 1, host: "127.0.0.1", port: 3940, allowNonLoopbackBind: false, workspaceAllow: [], sshAllow: [], originAllow: [], requireApproval: true, allowAutoApprove: false, allowExec: false, allowBrowser: false, allowBrowserLoopbackPorts: [], allowLanOpenAi: false, voiceEnabled: false, allowLanVoice: false, relayEnabled: false, appUrl: "https://www.naia.land/app", autoOpenBrowser: false, updatedAt: new Date().toISOString() }; }
function bounded<T>(fn: () => Promise<T>, fallback: T): Promise<T> {
 return new Promise((resolve) => { const timer = setTimeout(() => resolve(fallback), 2500); timer.unref?.(); Promise.resolve().then(fn).then((value) => { clearTimeout(timer); resolve(value); }, () => { clearTimeout(timer); resolve(fallback); }); });
}
function safeVoiceBaseUrl(preferred?: string, allowLanVoice = false): string {
 if (preferred && allowLanVoice) {
  try { const url = new URL(preferred); if ((url.protocol === "http:" || url.protocol === "https:") && !url.username && !url.password) return url.origin; } catch { /* use fallback */ }
 }
 try { return resolveLocalVoiceBaseUrl(preferred); } catch { return "http://127.0.0.1:8910"; }
}
function yes(answer: string, defaultValue = false): boolean { const a = answer.trim().toLowerCase(); return a ? a === "y" || a === "yes" : defaultValue; }
async function pullWithCancellation(tag: string, pull: typeof runSafeOllamaPull, onController?: (controller: AbortController | null) => void, onAuditEvent?: (event: PullAuditEvent) => void): ReturnType<typeof runSafeOllamaPull> {
 const controller = new AbortController();
 const cancel = () => controller.abort();
 onController?.(controller);
 process.on("SIGINT", cancel);
 try { return await pull(tag, { signal: controller.signal, onAuditEvent }); }
 finally { process.removeListener("SIGINT", cancel); onController?.(null); }
}
function io(deps: InteractiveIo) {
 const output = deps.stdout ?? process.stdout;
 const rl = deps.ask ? null : createInterface({ input: deps.stdin ?? process.stdin, output });
 return { output, ask: deps.ask ?? ((q: string) => rl!.question(q)), close: () => rl?.close() };
}
async function chooseModel(ask: (q: string) => Promise<string>, output: Output, gpus: Awaited<ReturnType<typeof detectLocalGpus>>, providers: Awaited<ReturnType<typeof discoverLocalLlmProviders>>, options: { systemRamGb: number; platform: NodeJS.Platform; arch: string }, pull: typeof runSafeOllamaPull): Promise<BridgeConfigV1["selectedModel"]> {
 const rec = recommendLocalModelsForGpus(gpus, options);
 let models = [...rec.models];
 for (const warning of rec.warnings) output.write(`${warning}\n`);
 for (;;) {
  const statuses = matchRecommendedModelsAgainstProviders(models, providers);
  models.forEach((model, n) => { output.write(`${n + 1}. ${model.label} [${statuses[n].installed ? "installed" : "not installed"}] num_ctx=${model.recommendedNumCtx}\n`); for (const c of model.caveats) output.write(`  ${c}\n`); });
  const answer = (await ask("Model number, [o]ther tiers, [c]ustom, [Enter] skip: ")).trim().toLowerCase();
  if (!answer) return undefined;
  if (answer === "o") { models = [...rec.models, ...LOCAL_MODEL_RECOMMENDATION_CATALOG.filter((m) => !rec.models.includes(m))]; continue; }
  if (answer === "c") { const id = (await ask("Model ID: ")).trim(); if (validateModelName(id)) return { id, custom: true }; output.write("Invalid model ID.\n"); continue; }
  const index = Number(answer) - 1; const model = models[index]; if (!Number.isInteger(index) || !model) { output.write("Invalid selection.\n"); continue; }
  const artifact = model.artifacts.find((a) => a.source === "ollama");
  if (!statuses[index].installed && artifact) { output.write(`ollama pull ${artifact.id}\n`); if (yes(await ask("Download now? [y/N] "))) await pull(artifact.id); }
  return { id: model.id, tier: model.tier, numCtx: model.recommendedNumCtx, ...(statuses[index].matchedRuntime ? { provider: statuses[index].matchedRuntime } : {}) };
 }
}
export async function runSetupWizard(deps: WizardDeps): Promise<{ saved: boolean; config: BridgeConfigV1 | null }> {
 const { output, ask, close } = io(deps);
 try {
  const [gpus, adapters, providers, voice] = await Promise.all([
   bounded(() => (deps.detectGpus ?? detectLocalGpus)(), []), bounded(() => (deps.detectAdapters ?? detectAdapters)(), []),
   bounded(() => (deps.discoverProviders ?? discoverLocalLlmProviders)({ probeTimeoutMs: 1200 }), []),
   bounded(() => (deps.probeVoice ?? probeLocalVoiceEngine)(), { reachable: false, ttsReady: false, url: safeVoiceBaseUrl(deps.config?.localVoiceBaseUrl, deps.config?.allowLanVoice) }),
  ]);
  const ram = (deps.totalmem ?? os.totalmem)() / 1024 ** 3;
  output.write(`GPUs: ${gpus.map((g) => `${g.name} ${g.memoryTotalMb}/${g.memoryFreeMb} MiB`).join(", ") || "none"}; RAM: ${ram.toFixed(1)} GiB; adapters: ${adapters.length}; providers: ${providers.filter((p) => p.available).length}; voice: ${voice.ttsReady ? "ready" : "down"}\n`);
  const config = { ...defaultConfig(), ...deps.config, updatedAt: new Date().toISOString() };
  const selected = await chooseModel(ask, output, gpus, providers, { systemRamGb: ram, platform: deps.platform ?? process.platform, arch: deps.arch ?? process.arch }, (tag) => pullWithCancellation(tag, deps.pull ?? runSafeOllamaPull, undefined, deps.onAuditEvent));
  if (selected) config.selectedModel = selected;
  for (;;) {
   const fallback = config.workspaceAllow.join(", ") || resolveDefaultWorkspaceRoot();
   const answer = (await ask(`Workspace paths (comma separated) [${fallback}]: `)).trim();
   const raw = answer || fallback;
   const entries: string[] = []; let valid = true;
   for (const value of raw.split(",")) {
    let result = validateInteractiveWorkspacePath(value.trim(), { allowCreate: !answer && !config.workspaceAllow.length });
    if (!result.ok && result.missing && yes(await ask(`Create ${result.resolved}? [y/N] `))) result = validateInteractiveWorkspacePath(value.trim(), { allowCreate: true });
    if (!result.ok) { output.write(`${result.error}\n`); valid = false; break; } entries.push(result.resolved);
   }
   if (valid) { config.workspaceAllow = entries; break; }
  }
  output.write(`Security: requireApproval=${config.requireApproval}, allowAutoApprove=${config.allowAutoApprove}, allowExec=${config.allowExec}, allowBrowser=${config.allowBrowser}, host=${config.host}, port=${config.port}\n`);
  if (config.allowNonLoopbackBind || config.allowLanVoice || config.allowLanOpenAi) output.write("LAN access can widen exposure.\n");
  config.voiceEnabled = yes(await ask(`Enable voice? [${voice.ttsReady ? "Y/n" : "y/N"}] `), voice.ttsReady);
  if (config.voiceEnabled) { const voiceDefault = safeVoiceBaseUrl(config.localVoiceBaseUrl, config.allowLanVoice); config.localVoiceBaseUrl = (await ask(`Voice URL [${voiceDefault}]: `)).trim() || voiceDefault; }
  config.relayEnabled = yes(await ask(`Enable relay? [${config.relayEnabled ? "Y/n" : "y/N"}] `), config.relayEnabled);
  if (config.relayEnabled) config.relayUrl = (await ask(`Relay URL [${config.relayUrl ?? ""}]: `)).trim() || config.relayUrl;
  await validateBridgeConfig(config);
  output.write(`Config path: ${deps.configPath}\n${JSON.stringify(config, null, 2)}\n`);
  if (!yes(await ask("Save configuration? [Y/n] "), true)) return { saved: false, config: null };
  await (deps.saveConfig ?? saveBridgeConfig)(deps.configPath, config);
  deps.onAuditEvent?.({ event: "config_saved" });
  return { saved: true, config };
 } finally { close(); }
}

export interface ConsoleDeps extends InteractiveIo {
 config: BridgeConfigV1; configPath: string; stateDir: string; baseUrl: string; version: string;
 bridgeId?: string;
 listenHost?: string; listenPort?: number;
 getListenHost?: () => string; getListenPort?: () => number;
 updateRuntimeConfig: (patch: Partial<RuntimeConfigSnapshot>) => unknown;
 onConfigChange?: (config: BridgeConfigV1) => Promise<void> | void;
 onRelayConfigChange?: (config: BridgeConfigV1) => Promise<void> | void;
 onRebindListener?: (config: BridgeConfigV1) => Promise<void> | void;
 relayClient?: Pick<RelayBridgeClientHandle, "reconnectNow" | "getState" | "bridgeId" | "updatePairingCode">;
 pairingStore: { generateCode: () => { code: string; expiresAt: number } }; pairingCode: string; connectUrl: string; buildConnectUrl?: (pairingCode: string) => string;
 activeTurns?: () => number; leaseMode?: () => string; uptime?: () => number;
 onQuit: () => Promise<void> | void; saveConfig?: typeof saveBridgeConfig;
 probeVoice?: typeof probeLocalVoiceEngine; detectGpus?: typeof detectLocalGpus; discoverProviders?: typeof discoverLocalLlmProviders;
 pull?: typeof runSafeOllamaPull; env?: NodeJS.ProcessEnv;
 onAuditEvent?: (event: PullAuditEvent) => void;
}
export interface LiveConsoleHandle { done: Promise<void>; dispose: () => void }
export function startLiveConsole(deps: ConsoleDeps): LiveConsoleHandle {
 const stdin = deps.stdin ?? process.stdin; const output = deps.stdout ?? process.stdout; const env = deps.env ?? process.env;
 const raw = Boolean(stdin.isTTY && typeof stdin.setRawMode === "function" && env.TERM !== "dumb");
 let rl = raw ? null : createInterface({ input: stdin, output, terminal: false });
 let config = { ...deps.config }; let listenHost = deps.listenHost ?? config.host; let listenPort = deps.listenPort ?? config.port; let pairingCode = deps.pairingCode; let connectUrl = deps.connectUrl; let disposed = false; let asking = false; let queue = Promise.resolve(); let activePull: AbortController | null = null;
 let finish!: () => void; const done = new Promise<void>((resolve) => { finish = resolve; });
 const dispose = () => { if (disposed) return; disposed = true; activePull?.abort(); stdin.removeListener("keypress", keypress); rl?.removeListener("line", line); if (stdin.isTTY && typeof stdin.setRawMode === "function") stdin.setRawMode(false); stdin.pause?.(); rl?.close(); rl = null; finish(); };
 const withPausedRawMode = async <T>(fn: () => Promise<T>): Promise<T> => {
  const prevAsking = asking; asking = true;
  if (raw) { stdin.removeListener("keypress", keypress); stdin.setRawMode?.(false); }
  else rl?.removeListener("line", line);
  try { return await fn(); } finally {
   if (!disposed) {
    if (raw) { stdin.setRawMode?.(true); if (!stdin.listeners("keypress").includes(keypress)) stdin.on("keypress", keypress); stdin.resume?.(); }
    else { if (rl && !rl.listeners("line").includes(line)) rl.on("line", line); stdin.resume?.(); }
   }
   asking = prevAsking;
  }
 };
 const ask = async (question: string) => {
  if (deps.ask) return deps.ask(question);
  return withPausedRawMode(async () => {
   if (!raw) return rl!.question(question);
   const tmpRl = createInterface({ input: stdin, output, terminal: false }); rl = tmpRl;
   try { return await tmpRl.question(question); } finally { tmpRl.close(); if (rl === tmpRl) rl = null; }
  });
 };
 const save = async () => { if (yes(await ask("Save configuration? [y/N] "))) await (deps.saveConfig ?? saveBridgeConfig)(deps.configPath, config); };
 const apply = async (next: BridgeConfigV1) => {
  await validateBridgeConfig(next);
  const externalFields: (keyof BridgeConfigV1)[] = ["workspaceAllow", "sshAllow", "originAllow", "requireApproval", "allowAutoApprove", "allowExec", "allowBrowser", "allowBrowserLoopbackPorts", "browserCdpUrl", "appUrl", "autoOpenBrowser"];
  if (!deps.onConfigChange && externalFields.some((key) => JSON.stringify(next[key]) !== JSON.stringify(config[key]))) throw new Error("Runtime configuration update is unavailable");
  if (next.host !== config.host || next.port !== config.port || next.allowNonLoopbackBind !== config.allowNonLoopbackBind) {
   if (!deps.onRebindListener) throw new Error("Listener rebind is unavailable");
   await deps.onRebindListener(next);
   config.host = next.host; config.port = next.port; config.allowNonLoopbackBind = next.allowNonLoopbackBind;
   listenHost = next.host; listenPort = next.port;
  }
  if (next.relayEnabled !== config.relayEnabled || next.relayUrl !== config.relayUrl) {
   if (!deps.onRelayConfigChange) throw new Error("Relay reconfiguration is unavailable");
   await deps.onRelayConfigChange(next);
  }
  await deps.onConfigChange?.(next);
  deps.updateRuntimeConfig({ selectedModel: next.selectedModel?.id, voiceEnabled: next.voiceEnabled, localVoiceBaseUrl: next.localVoiceBaseUrl, allowLanVoice: next.allowLanVoice, allowLanOpenAi: next.allowLanOpenAi });
  config = next;
 };
 const status = () => output.write(`host: ${deps.getListenHost?.() ?? listenHost}:${deps.getListenPort?.() ?? listenPort} | uptime: ${deps.uptime?.() ?? process.uptime()}s | turns: ${deps.activeTurns?.() ?? 0} | relay: ${deps.relayClient?.getState() ?? "off"} | bridgeId: ${deps.relayClient?.bridgeId ?? deps.bridgeId ?? "none"} | model: ${config.selectedModel?.id ?? "none"} | voice: ${config.voiceEnabled ? "on" : "off"} | workspaces: ${config.workspaceAllow.join(", ")} | lease: ${deps.leaseMode?.() ?? "none"}\n`);
 const action = async (key: string) => {
  switch (key) {
   case "s": { status(); const [gpu, voice] = await Promise.all([bounded(() => (deps.detectGpus ?? detectLocalGpus)(), []), bounded(() => (deps.probeVoice ?? probeLocalVoiceEngine)({ voiceBaseUrl: config.localVoiceBaseUrl, allowLanVoice: config.allowLanVoice }), { reachable: false, ttsReady: false, url: "" })]); output.write(`GPUs: ${gpu.map((g) => `${g.name} ${g.memoryTotalMb}/${g.memoryFreeMb} MiB`).join(", ") || "none"} | voice: ${config.voiceEnabled ? (voice.ttsReady ? "ready" : "down") : "off"}\n`); break; }
   case "m": {
    const [gpus, providers] = await Promise.all([bounded(() => (deps.detectGpus ?? detectLocalGpus)(), []), bounded(() => (deps.discoverProviders ?? discoverLocalLlmProviders)({ probeTimeoutMs: 1200 }), [])]);
    const selectedModel = await chooseModel(ask, output, gpus, providers, { systemRamGb: os.totalmem() / 1024 ** 3, platform: process.platform, arch: process.arch }, (tag) => withPausedRawMode(async () => {
     if (rl) { rl.removeListener("close", dispose); rl.removeListener("line", line); rl.close(); rl = null; }
     const discard = (chunk: Buffer | string) => { if ((typeof chunk === "string" ? chunk : chunk.toString("utf8")).includes("\x03")) activePull?.abort(); };
     stdin.on("data", discard);
     const canRawDiscard = Boolean(stdin.isTTY && typeof stdin.setRawMode === "function");
     if (canRawDiscard) stdin.setRawMode!(true);
     stdin.resume?.();
     try { return await pullWithCancellation(tag, deps.pull ?? runSafeOllamaPull, (controller) => { activePull = controller; }, deps.onAuditEvent); }
     finally {
      await new Promise<void>((resolve) => { const t = setTimeout(resolve, 25); t.unref?.(); });
      if (!stdin.destroyed && !stdin.readableEnded) { try { while (typeof stdin.read === "function" && stdin.read() !== null) {} } catch { /* Input may have closed during pull. */ } }
      stdin.removeListener("data", discard);
      if (canRawDiscard && !raw && !disposed) stdin.setRawMode!(false);
      if (!raw && !disposed) { rl = createInterface({ input: stdin, output, terminal: false }); rl.on("close", dispose); }
     }
    }));
    if (selectedModel && !disposed) { await apply({ ...config, selectedModel, updatedAt: new Date().toISOString() }); if (!disposed) await save(); } break;
   }
   case "c": {
    const supportedFields = [
     "model",
     "voiceEnabled",
     "localVoiceBaseUrl",
     "allowLanOpenAi",
     "allowLanVoice",
     ...(deps.onRelayConfigChange ? ["relayEnabled", "relayUrl"] : []),
     ...(deps.onConfigChange ? ["workspaceAllow", "requireApproval", "allowExec", "allowBrowser", "allowAutoApprove"] : []),
     ...(deps.onRebindListener ? ["allowNonLoopbackBind", "host", "port"] : []),
     "adaptersConfig",
    ];
    output.write(`Fields: ${supportedFields.join(", ")}. Unlisted settings, stateDir, and --dev require restart.\n`);
    const field = (await ask("Field (Enter to cancel): ")).trim(); if (!field) break;
    if (field === "model") { output.write("Use [m] to change the model.\n"); break; }
    if ((field === "relayEnabled" || field === "relayUrl") && !deps.onRelayConfigChange) {
     output.write("Relay reconfiguration requires restarting naia-bridge with updated launch flags or environment settings.\n");
     break;
    }
    const bools = ["voiceEnabled", "relayEnabled", "requireApproval", "allowExec", "allowBrowser", "allowAutoApprove", "allowLanOpenAi", "allowLanVoice", "allowNonLoopbackBind"];
    const strings = ["localVoiceBaseUrl", "relayUrl", "host", "adaptersConfig"];
    if (![...bools, ...strings, "workspaceAllow", "port"].includes(field)) { output.write("Unknown field.\n"); break; }
    const value = (await ask("New value: ")).trim(); let parsed: unknown = value;
    if (bools.includes(field)) { if (!["true", "false"].includes(value)) throw new Error("Expected true or false"); parsed = value === "true"; }
    if (field === "port") { if (value && !/^\d+$/.test(value)) throw new Error("Expected numeric port"); parsed = value ? Number(value) : config.port; }
    if (field === "workspaceAllow") { parsed = value.split(",").map((item) => { const result = validateInteractiveWorkspacePath(item.trim()); if (!result.ok) throw new Error(result.error); return result.resolved; }); }
    const next = { ...config, [field]: parsed, updatedAt: new Date().toISOString() };
    await validateBridgeConfig(next);
    if (parsed === true && ["allowNonLoopbackBind", "allowLanVoice", "allowLanOpenAi"].includes(field)) output.write("LAN access can widen exposure.\n");
    await apply(next); await save(); if (field === "adaptersConfig") output.write("Restart naia-bridge for this change to take effect.\n"); break;
   }
   case "r": if (config.relayEnabled && deps.relayClient) deps.relayClient.reconnectNow(); else if (!deps.onRelayConfigChange) output.write("Relay disabled; restart naia-bridge with relay enabled in your launch flags or environment to reconnect.\n"); else output.write("Relay disabled; configure it with [c].\n"); break;
   case "v": {
    const next = { ...config, voiceEnabled: !config.voiceEnabled, updatedAt: new Date().toISOString() }; await apply(next);
    const voice = await (deps.probeVoice ?? probeLocalVoiceEngine)({ voiceBaseUrl: next.localVoiceBaseUrl, allowLanVoice: next.allowLanVoice }); output.write(`Voice: ${next.voiceEnabled ? (voice.ttsReady ? "ready" : "down") : "off"}\n`); await save(); break;
   }
   case "p": { if (deps.buildConnectUrl) connectUrl = deps.buildConnectUrl(pairingCode); output.write(`Connect: ${connectUrl}\nPairing code: ${pairingCode}\n`); if ((await ask("[n] New pairing code, Enter to return: ")).trim().toLowerCase() === "n") { pairingCode = deps.pairingStore.generateCode().code; deps.relayClient?.updatePairingCode(pairingCode); connectUrl = deps.buildConnectUrl ? deps.buildConnectUrl(pairingCode) : connectUrl.replace(/([?&#]code=)[^&#]*/i, `$1${encodeURIComponent(pairingCode)}`); output.write(`Connect: ${connectUrl}\nPairing code: ${pairingCode}\n`); } break; }
   case "h": output.write(`Keys: s status, m model, c config, r relay, v voice, p pairing, h help, q quit. Config: ${deps.configPath}; state: ${deps.stateDir}. Model and voice hot reload; ${deps.onRebindListener ? "host/port rebind; stateDir, adaptersConfig and --dev" : "host/port, stateDir, adaptersConfig and --dev"} require restart.\n`); break;
   case "q": try { await deps.onQuit(); } finally { dispose(); } break;
  }
 };
 const enqueue = (key: string) => { queue = queue.then(async () => { if (!disposed) await action(key.toLowerCase()); }).catch((error: unknown) => { output.write(`Action failed: ${error instanceof Error ? error.message : "unknown error"}\n`); }); };
 const keypress = (_str: string, key: { name?: string; ctrl?: boolean }) => { if (asking) return; if (key.ctrl && key.name === "c") { if (activePull) activePull.abort(); else enqueue("q"); } else if (key.name) enqueue(key.name); };
 const line = (value: string) => { if (!asking) enqueue(value.trim().slice(0, 1)); };
 rl?.on("close", dispose);
 if (raw) { emitKeypressEvents(stdin); stdin.on("keypress", keypress); stdin.setRawMode?.(true); } else rl!.on("line", line);
 output.write(`naia-bridge v${deps.version} | ${deps.baseUrl} | relay: ${deps.relayClient?.getState() ?? "off"} | model: ${config.selectedModel?.id ?? "none"} | voice: ${config.voiceEnabled ? "on" : "off"} | turns: ${deps.activeTurns?.() ?? 0}\n[s] Status  [m] Model  [c] Config  [r] Relay  [v] Voice  [p] Pairing  [h] Help  [q] Quit\n`);
 return { done, dispose };
}
