import { randomBytes } from "node:crypto";
import * as fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { isLoopbackBindHost, normalizeAllowedHost, validateModelName, validateOpenAiEndpoint } from "./security.js";
import { validateRelayUrl } from "./relay-client.js";
import { validateHttpUrl } from "./open-browser.js";
import type { LocalLlmProviderId } from "./local-llm.js";
import type { LocalModelTierId } from "./model-defaults.js";

export interface BridgeConfigV1 {
 version: 1; host: string; port: number; allowNonLoopbackBind: boolean; allowedHosts?: string[];
 workspaceAllow: string[]; sshAllow: string[]; originAllow: string[];
 requireApproval: boolean; allowAutoApprove: boolean; allowExec: boolean; allowBrowser: boolean;
 allowBrowserLoopbackPorts: number[]; browserCdpUrl?: string;
 selectedModel?: { id: string; provider?: LocalLlmProviderId; tier?: LocalModelTierId; custom?: boolean; numCtx?: number };
 allowLanOpenAi: boolean; voiceEnabled: boolean; localVoiceBaseUrl?: string; allowLanVoice: boolean;
 relayEnabled: boolean; relayUrl?: string; adaptersConfig?: string; appUrl: string;
 autoOpenBrowser: boolean; updatedAt: string;
}

export function resolveBridgeConfigPath(options: { dev?: boolean; platform?: NodeJS.Platform; env?: NodeJS.ProcessEnv; homeDir?: string } = {}): string {
 const platform = options.platform ?? process.platform;
 const env = options.env ?? process.env;
 const home = options.homeDir ?? os.homedir();
 const p = platform === "win32" ? path.win32 : path.posix;
 const base = platform === "win32" ? (env.APPDATA || p.join(home, "AppData", "Roaming")) : platform === "darwin" ? p.join(home, "Library", "Application Support") : (env.XDG_CONFIG_HOME || p.join(home, ".config"));
 return p.join(base, options.dev ? "naia-bridge-dev" : "naia-bridge", "config.json");
}

const fields = new Set(["version", "host", "port", "allowNonLoopbackBind", "allowedHosts", "workspaceAllow", "sshAllow", "originAllow", "requireApproval", "allowAutoApprove", "allowExec", "allowBrowser", "allowBrowserLoopbackPorts", "browserCdpUrl", "selectedModel", "allowLanOpenAi", "voiceEnabled", "localVoiceBaseUrl", "allowLanVoice", "relayEnabled", "relayUrl", "adaptersConfig", "appUrl", "autoOpenBrowser", "updatedAt"]);
const modelFields = new Set(["id", "provider", "tier", "custom", "numCtx"]);
const boolFields = ["allowNonLoopbackBind", "requireApproval", "allowAutoApprove", "allowExec", "allowBrowser", "allowLanOpenAi", "voiceEnabled", "allowLanVoice", "relayEnabled", "autoOpenBrowser"] as const;
function object(value: unknown): value is Record<string, unknown> { return typeof value === "object" && value !== null && !Array.isArray(value); }
function checkKeys(value: Record<string, unknown>, allowed: Set<string>): void {
 for (const key of Object.keys(value)) if (!allowed.has(key)) throw new Error(`Unknown or forbidden config field: ${key}`);
}
function checkUrlSecrets(url: string, field: string): void {
 let parsed: URL;
 try { parsed = new URL(url); } catch { throw new Error(`Invalid ${field}`); }
 if (parsed.username || parsed.password || parsed.search || parsed.hash) throw new Error(`Credentials, query and fragment are forbidden in ${field}`);
}

/** Validate before using or writing; never include supplied values in diagnostics. */
export async function validateBridgeConfig(raw: unknown): Promise<BridgeConfigV1> {
 if (!object(raw)) throw new Error("Config must be an object");
 checkKeys(raw, fields);
 if (raw.version !== 1) throw new Error("Invalid version");
 for (const key of boolFields) if (typeof raw[key] !== "boolean") throw new Error(`Invalid ${key}`);
 if (typeof raw.host !== "string" || !raw.host.trim() || /[\s\x00-\x1f\x7f]/.test(raw.host) || (raw.allowNonLoopbackBind !== true && !isLoopbackBindHost(raw.host))) throw new Error("Invalid host");
 if (raw.allowedHosts !== undefined && (!Array.isArray(raw.allowedHosts) || !(raw.allowedHosts as unknown[]).every((v) => typeof v === "string" && normalizeAllowedHost(v) !== null))) throw new Error("Invalid allowedHosts");
 if (!Number.isInteger(raw.port) || (raw.port as number) < 0 || (raw.port as number) > 65535) throw new Error("Invalid port");
 for (const key of ["workspaceAllow", "sshAllow", "originAllow"] as const) if (!Array.isArray(raw[key]) || !(raw[key] as unknown[]).every((v) => typeof v === "string" && v.trim().length > 0)) throw new Error(`Invalid ${key}`);
 for (const item of raw.workspaceAllow as string[]) {
  if (!path.isAbsolute(item) || path.resolve(item) === path.parse(path.resolve(item)).root) throw new Error("Invalid workspaceAllow");
 }
 if (!Array.isArray(raw.allowBrowserLoopbackPorts) || !raw.allowBrowserLoopbackPorts.every((n: unknown) => Number.isInteger(n) && (n as number) >= 1 && (n as number) <= 65535)) throw new Error("Invalid allowBrowserLoopbackPorts");
 if (raw.selectedModel !== undefined) {
  if (!object(raw.selectedModel)) throw new Error("Invalid selectedModel");
  checkKeys(raw.selectedModel, modelFields);
  const m = raw.selectedModel;
  if (typeof m.id !== "string" || !validateModelName(m.id) || (m.provider !== undefined && !["ollama", "vllm", "llama.cpp", "lm-studio"].includes(m.provider as string)) || (m.tier !== undefined && !["8gb_fallback", "12_16gb", "24gb_plus"].includes(m.tier as string)) || (m.custom !== undefined && typeof m.custom !== "boolean") || (m.numCtx !== undefined && (!Number.isSafeInteger(m.numCtx) || (m.numCtx as number) <= 0))) throw new Error("Invalid selectedModel");
 }
 for (const key of ["browserCdpUrl", "localVoiceBaseUrl", "relayUrl", "adaptersConfig"] as const) if (raw[key] !== undefined && (typeof raw[key] !== "string" || !(raw[key] as string).trim())) throw new Error(`Invalid ${key}`);
 if (typeof raw.appUrl !== "string") throw new Error("Invalid appUrl");
 for (const key of ["appUrl", "browserCdpUrl", "localVoiceBaseUrl", "relayUrl"] as const) if (typeof raw[key] === "string") checkUrlSecrets(raw[key] as string, key);
 try { validateHttpUrl(raw.appUrl); } catch { throw new Error("Invalid appUrl"); }
 if (typeof raw.browserCdpUrl === "string") { try { validateHttpUrl(raw.browserCdpUrl); } catch { throw new Error("Invalid browserCdpUrl"); } }
 if (typeof raw.relayUrl === "string" && !validateRelayUrl(raw.relayUrl).ok) throw new Error("Invalid relayUrl");
 if (typeof raw.localVoiceBaseUrl === "string" && !(await validateOpenAiEndpoint(raw.localVoiceBaseUrl, { allowLanOpenAi: raw.allowLanVoice === true })).ok) throw new Error("Invalid localVoiceBaseUrl");
 if (typeof raw.updatedAt !== "string" || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)$/.test(raw.updatedAt) || Number.isNaN(Date.parse(raw.updatedAt))) throw new Error("Invalid updatedAt");
 return raw as unknown as BridgeConfigV1;
}

export async function saveBridgeConfig(filePath: string, config: unknown): Promise<void> {
 const valid = await validateBridgeConfig(config);
 const json = `${JSON.stringify(valid, null, 2)}\n`;
 const dir = path.dirname(filePath);
 await fs.mkdir(dir, { recursive: true, mode: 0o700 });
 const temp = path.join(dir, `.config-${process.pid}-${randomBytes(6).toString("hex")}.tmp`);
 let created = false;
 try {
  const handle = await fs.open(temp, "wx", 0o600);
  created = true;
  try { await handle.writeFile(json, "utf8"); await handle.sync(); } finally { await handle.close(); }
  await fs.chmod(temp, 0o600);
  await fs.rename(temp, filePath);
  created = false;
 } catch (error) { if (created) await fs.unlink(temp).catch(() => {}); throw error; }
 if (process.platform !== "win32") {
  try { const handle = await fs.open(dir, "r"); try { await handle.sync(); } finally { await handle.close(); } } catch { /* Not supported on all filesystems. */ }
 }
}

export async function loadBridgeConfig(filePath: string): Promise<{ exists: boolean; config: BridgeConfigV1 | null; error?: string; warning?: string }> {
 let handle: fs.FileHandle;
 try { handle = await fs.open(filePath, "r"); } catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return { exists: false, config: null }; throw error; }
 let warning: string | undefined;
 try {
  const stat = await handle.stat();
  if (process.platform !== "win32" && (stat.mode & 0o077) !== 0) {
   warning = "Config permissions were too permissive; tightened to 0600";
   await handle.chmod(0o600);
  }
  let raw: unknown;
  try { raw = JSON.parse(await handle.readFile("utf8")); } catch { return { exists: true, config: null, error: "Invalid JSON", ...(warning ? { warning } : {}) }; }
  try { return { exists: true, config: await validateBridgeConfig(raw), ...(warning ? { warning } : {}) }; }
  catch (error) { return { exists: true, config: null, error: error instanceof Error ? error.message : "Invalid config", ...(warning ? { warning } : {}) }; }
 } finally { await handle.close(); }
}

export function resolveEffectiveConfig<T extends object>(options: { mode: "non_interactive" | "wizard" | "console"; explicitConfigPath?: string; configPath?: string; cliOverrides: Partial<T>; envOverrides: Partial<T>; savedConfig?: Partial<T> | null; defaults: T }): T {
 const defined = (value: Partial<T> | null | undefined) => Object.fromEntries(Object.entries(value ?? {}).filter(([, v]) => v !== undefined));
 return { ...options.defaults, ...(options.mode !== "non_interactive" || options.explicitConfigPath ? defined(options.savedConfig) : {}), ...defined(options.envOverrides), ...defined(options.cliOverrides) } as T;
}
