import { randomUUID } from "node:crypto";
import { spawn, type ChildProcess } from "node:child_process";
import type { IncomingMessage, ServerResponse } from "node:http";
import { AuditLogger, redactSecrets } from "./audit-log.js";
import { type BridgeConfigV1, saveBridgeConfig, validateBridgeConfig } from "./config.js";
import { applyControlSecurityHeaders, authorizeControlRequest, computeConfigEtag, ControlSessionManager } from "./control-auth.js";
import { ExtensionRegistry } from "./extensions.js";
import { detectLocalGpus, probeLocalVoiceEngine, recommendLocalModelsForGpus } from "./local-hardware.js";
import { discoverLocalLlmProviders, matchRecommendedModelsAgainstProviders } from "./local-llm.js";
import { validateModelName } from "./security.js";
import { buildBridgeConnectUrl } from "./open-browser.js";
import { ManagedLlamaError, type ManagedLlamaManager } from "./managed-llama-manager.js";
import type { PairingStore } from "./pairing.js";
import type { OpfsSyncStore } from "./opfs-sync-store.js";

type ServiceAction = "install" | "uninstall" | "enable" | "disable" | "start" | "stop";
export interface ControlApiOptions {
 controlToken?: string;
 sessions?: ControlSessionManager;
 config?: BridgeConfigV1;
 runningConfig?: BridgeConfigV1;
 configPath?: string;
 runningOverrides?: { cli?: Partial<BridgeConfigV1>; env?: Partial<BridgeConfigV1> };
 instanceId?: string;
 mode?: string;
 version?: string;
 extensions?: ExtensionRegistry;
 serviceManager?: { status(): unknown | Promise<unknown>; runAction(action: ServiceAction, options: { printOnly?: boolean; purge?: boolean; enable?: boolean; start?: boolean }): unknown | Promise<unknown> };
 spawnPull?: (model: string) => ChildProcess;
 getRelayClient?: () => { bridgeId?: string; reconnectNow(): void; getState?(): unknown; updatePairingCode?(code: string): void; getMasterLeaseStatus?(): { masterEpoch: number; role?: string } | null; assertActiveMasterLease?(): void; isAccountBound?(): boolean; bindAccount?(binding: { accountToken: string; deviceName?: string; platform?: string }): void; unbindAccount?(): void } | null | undefined;
 shutdown?: (options: { graceMs: number; restart: boolean }) => void | Promise<void>;
 onRebind?: (host: string, port: number) => void | Promise<void>;
 managedLlama?: ManagedLlamaManager;
}
export interface ControlApiDependencies extends ControlApiOptions {
 getOpfsSyncSnapshot?: () => ReturnType<OpfsSyncStore["getSyncStatusSnapshot"]> | null;
 getBoundPort(): number;
 audit: AuditLogger;
 pairingStore: PairingStore;
 getRuntimeConfig(): { selectedModel?: string; voiceEnabled: boolean; localVoiceBaseUrl?: string; allowLanVoice?: boolean; allowLanOpenAi?: boolean; allowedHosts?: readonly string[] };
 updateRuntimeConfig(patch: { selectedModel?: string; voiceEnabled?: boolean; localVoiceBaseUrl?: string; allowLanVoice?: boolean; allowLanOpenAi?: boolean; allowedHosts?: string[] }): unknown;
 activeTurns(): number;
 pendingApprovals(): number;
 prepareRebind?(host: string, port: number): Promise<{ commit(): void; rollback(): void }>;
}

export function computeConfigDrift(running: Partial<BridgeConfigV1>, saved: Partial<BridgeConfigV1>, overrides: ControlApiOptions["runningOverrides"] = {}) {
 const fields = [...new Set([...Object.keys(running), ...Object.keys(saved)])].filter(field => field !== "updatedAt" && JSON.stringify(running[field as keyof BridgeConfigV1]) !== JSON.stringify(saved[field as keyof BridgeConfigV1])).map(field => ({ field, reason: Object.hasOwn(overrides?.cli ?? {}, field) ? "cli_override" : Object.hasOwn(overrides?.env ?? {}, field) ? "env_override" : ["selectedModel", "voiceEnabled", "localVoiceBaseUrl", "allowLanVoice", "allowLanOpenAi", "allowedHosts"].includes(field) || !Object.hasOwn(saved, field) ? "unsaved_runtime" : "pending_restart", runningSummary: redactSecrets(running[field as keyof BridgeConfigV1]), savedSummary: redactSecrets(saved[field as keyof BridgeConfigV1]) }));
 return { hasDrift: fields.length > 0, fields };
}

function json(res: ServerResponse, status: number, value: unknown) { res.writeHead(status, { "Content-Type": "application/json; charset=utf-8" }); res.end(JSON.stringify(value)); }
async function body(req: IncomingMessage): Promise<Record<string, unknown>> {
 let data = "";
 for await (const chunk of req) { data += chunk; if (Buffer.byteLength(data) > 65536) throw new Error("body_too_large"); }
 const parsed: unknown = data ? JSON.parse(data) : {};
 if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("invalid_body");
 return parsed as Record<string, unknown>;
}

export function createControlApiHandler(deps: ControlApiDependencies) {
 const sessions = deps.sessions ?? new ControlSessionManager();
 const extensions = deps.extensions ?? new ExtensionRegistry();
 const started = Date.now();
 const instanceId = deps.instanceId ?? randomUUID();
 const service = deps.serviceManager ?? { status: () => ({ installed: false, backend: "none", running: false, warnings: ["service_manager_not_configured"] }) };
 const jobs = new Map<string, ChildProcess>();
 let saved = deps.config;
 let running = deps.runningConfig ? { ...deps.runningConfig } : saved ? { ...saved } : undefined;
 let cache: { at: number; result: unknown } | undefined;
 let writeQueue = Promise.resolve();
 const serialize = async <T>(fn: () => Promise<T>): Promise<T> => { const result = writeQueue.then(fn); writeQueue = result.then(() => {}, () => {}); return result; };
 const etag = () => computeConfigEtag(JSON.stringify(saved ?? null));
 const currentRunning = () => {
  if (!running) return {};
  const runtime = deps.getRuntimeConfig();
  return { ...running, voiceEnabled: runtime.voiceEnabled, localVoiceBaseUrl: runtime.localVoiceBaseUrl, allowLanVoice: runtime.allowLanVoice, allowLanOpenAi: runtime.allowLanOpenAi, ...(runtime.allowedHosts !== undefined ? { allowedHosts: [...runtime.allowedHosts] } : {}), selectedModel: runtime.selectedModel ? { ...(running.selectedModel ?? {}), id: runtime.selectedModel } : undefined };
 };
 const configView = () => ({ config: redactSecrets(saved ?? null), runningOverrides: redactSecrets(deps.runningOverrides ?? {}), driftFields: computeConfigDrift(currentRunning(), saved ?? {}, deps.runningOverrides).fields, fieldPolicy: { hotReload: ["selectedModel", "voiceEnabled", "localVoiceBaseUrl", "allowLanVoice", "allowLanOpenAi", "allowedHosts"], restart: ["host", "port"] }, configPath: deps.configPath ?? null });
 return async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
  applyControlSecurityHeaders(res, { isUi: false });
  const auth = authorizeControlRequest(req, { port: deps.getBoundPort(), controlToken: deps.controlToken ?? "", sessions, allowUnauthenticatedBootstrapExchange: true });
  if (!auth.ok) return json(res, auth.status, { error: auth.error });
  const url = new URL(req.url ?? "/", "http://127.0.0.1");
  const route = url.pathname, method = req.method;
  try {
   if (route === "/v1/control/session/bootstrap" && method === "POST") {
    if (auth.authMode !== "control_token") return json(res, 403, { error: "control_token_required" });
    const code = sessions.mintBootstrapCode(); return json(res, 200, { bootstrapCode: code, expiresAt: Date.now() + 30000, dashboardUrl: `http://127.0.0.1:${deps.getBoundPort()}/ui#bootstrap=${code}` });
   }
   if (route === "/v1/control/session" && method === "POST") {
    const input = await body(req); const code = input.code ?? input.bootstrapCode; const session = typeof code === "string" ? sessions.exchangeBootstrapCode(code) : null;
    if (!session) return json(res, 401, { error: "invalid_bootstrap_code" });
    res.setHeader("Set-Cookie", sessions.buildSetCookie(session)); return json(res, 200, { csrfToken: session.csrfToken, expiresAt: session.expiresAt });
   }
   if (route === "/v1/control/session" && method === "DELETE") {
    if (auth.authMode !== "cookie" || !auth.sessionId) return json(res, 403, { error: "cookie_required" });
    sessions.revokeSession(auth.sessionId); res.setHeader("Set-Cookie", "naia_ctrl=; HttpOnly; SameSite=Strict; Path=/v1/control; Max-Age=0"); return json(res, 200, { ok: true });
   }
   if (route === "/v1/control/status" && method === "GET") {
    const runtime = deps.getRuntimeConfig();
    const [gpus, voice, serviceStatus, extensionStatuses] = await Promise.all([detectLocalGpus(), probeLocalVoiceEngine({ voiceBaseUrl: runtime.localVoiceBaseUrl, allowLanVoice: runtime.allowLanVoice }), service.status(), extensions.getAllStatuses()]);
    const relayClient = deps.getRelayClient?.();
    const snapshot = redactSecrets({ instanceId, bridgeId: relayClient?.bridgeId ?? null, accountBound: Boolean(relayClient?.isAccountBound?.()), pid: process.pid, version: deps.version ?? "2.0.0", uptimeMs: Date.now() - started, mode: deps.mode ?? "foreground", runningConfig: currentRunning(), savedConfig: saved ?? null, configDrift: computeConfigDrift(currentRunning(), saved ?? {}, deps.runningOverrides), relay: relayClient?.getState?.() ?? null, hardware: { gpus, voice }, managedLlm: deps.managedLlama?.getStatus() ?? null, activeTurns: deps.activeTurns(), pendingApprovals: deps.pendingApprovals(), skillRelay: null, opfsSync: await deps.getOpfsSyncSnapshot?.() ?? null, service: serviceStatus, extensions: extensionStatuses }) as Record<string, unknown>;
    snapshot.connectedDevices = deps.pairingStore.listDevices();
    return json(res, 200, snapshot);
   }
   if (route === "/v1/control/config" && method === "GET") { res.setHeader("ETag", etag()); return json(res, 200, configView()); }
   if (route === "/v1/control/config" && method === "PATCH") {
    const patch = await body(req);
    return await serialize(async () => {
     const matchTokens = (req.headers["if-match"] ?? "").split(",").map(token => token.trim());
     if (matchTokens.includes("*") || !matchTokens.includes(etag())) return json(res, 412, { error: "precondition_failed" });
     if (!saved || !deps.configPath) return json(res, 503, { error: "config_not_configured" });
     let next: BridgeConfigV1; try { next = await validateBridgeConfig({ ...saved, ...patch, updatedAt: new Date().toISOString() }); } catch { return json(res, 400, { error: "invalid_config" }); }
     const keys = Object.keys(patch); const overridden = (k: string) => Object.hasOwn(deps.runningOverrides?.cli ?? {}, k) || Object.hasOwn(deps.runningOverrides?.env ?? {}, k);
     const hot = keys.filter(k => ["selectedModel", "voiceEnabled", "localVoiceBaseUrl", "allowLanVoice", "allowLanOpenAi", "allowedHosts"].includes(k) && !overridden(k));
     const listenerFields = keys.filter(k => (k === "host" || k === "port") && !overridden(k) && next[k] !== saved![k]);
     let binding: Awaited<ReturnType<NonNullable<ControlApiDependencies["prepareRebind"]>>> | undefined;
     if (listenerFields.length && deps.prepareRebind) { try { binding = await deps.prepareRebind(next.host, next.port); } catch (error) { if ((error as NodeJS.ErrnoException).code === "EADDRINUSE") return json(res, 409, { error: "bind_failed" }); throw error; } }
     try { await saveBridgeConfig(deps.configPath, next); } catch (error) { binding?.rollback(); throw error; }
     binding?.commit(); saved = next;
     if (binding) await deps.onRebind?.(next.host, deps.getBoundPort());
     if (binding && running) running = { ...running, host: next.host, port: next.port };
     const runtimePatch: Parameters<typeof deps.updateRuntimeConfig>[0] = {};
     if (hot.includes("selectedModel")) { runtimePatch.selectedModel = next.selectedModel?.id; if (running) running.selectedModel = next.selectedModel; }
     if (hot.includes("voiceEnabled")) runtimePatch.voiceEnabled = next.voiceEnabled;
     if (hot.includes("localVoiceBaseUrl")) runtimePatch.localVoiceBaseUrl = next.localVoiceBaseUrl;
     if (hot.includes("allowLanVoice")) runtimePatch.allowLanVoice = next.allowLanVoice;
     if (hot.includes("allowLanOpenAi")) runtimePatch.allowLanOpenAi = next.allowLanOpenAi;
     if (hot.includes("allowedHosts")) { runtimePatch.allowedHosts = next.allowedHosts ?? []; if (running) running.allowedHosts = next.allowedHosts; }
     deps.updateRuntimeConfig(runtimePatch); await extensions.notifyConfigChanged(next);
     const rebound = binding ? listenerFields : [];
     const newEtag = etag(); res.setHeader("ETag", newEtag); return json(res, 200, { hotReloaded: hot, reconnected: [], rebound, restartRequired: keys.filter(k => !hot.includes(k) && !rebound.includes(k)), config: redactSecrets(next), etag: newEtag });
    });
   }
   if (route === "/v1/control/managed-llm/status" && method === "GET") {
    if (!deps.managedLlama) return json(res, 503, { error: "managed_llm_not_configured" });
    return json(res, 200, deps.managedLlama.getStatus());
   }
   if (route === "/v1/control/managed-llm/catalog" && method === "GET") {
    if (!deps.managedLlama) return json(res, 503, { error: "managed_llm_not_configured" });
    if (url.searchParams.get("refresh") === "1") await deps.managedLlama.refreshCatalog();
    return json(res, 200, await deps.managedLlama.getCatalogWithInstallStatus());
   }
   if (route === "/v1/control/managed-llm/start" && method === "POST") {
    if (!deps.managedLlama) return json(res, 503, { error: "managed_llm_not_configured" });
    const input = await body(req);
    const modelId = typeof input.modelId === "string" ? input.modelId.trim() : "";
    if (!modelId || !deps.managedLlama.getModelSpec(modelId)) return json(res, 400, { error: "unknown_model" });
    const gpuIndex = input.gpuIndex;
    if (gpuIndex !== undefined && (typeof gpuIndex !== "number" || !Number.isInteger(gpuIndex) || gpuIndex < 0)) return json(res, 400, { error: "invalid_gpu_index" });
    const ctxOverride = input.ctxOverride;
    if (ctxOverride !== undefined && (typeof ctxOverride !== "number" || !Number.isInteger(ctxOverride) || ctxOverride < 512)) return json(res, 400, { error: "invalid_ctx_override" });
    const current = deps.managedLlama.getStatus();
    if (current.phase === "ready" && current.activeModelId === modelId && (gpuIndex === undefined || current.gpuIndex === gpuIndex)) {
     return json(res, 200, { ok: true, status: current });
    }
    void deps.managedLlama.startModel(modelId, { gpuIndex, ctxOverride }).catch(() => {});
    return json(res, 202, { ok: true, status: deps.managedLlama.getStatus() });
   }
   if (route === "/v1/control/managed-llm/stop" && method === "POST") {
    if (!deps.managedLlama) return json(res, 503, { error: "managed_llm_not_configured" });
    const status = await deps.managedLlama.stopModel();
    return json(res, 200, { ok: true, status });
   }
   if (route === "/v1/control/managed-llm/cancel" && method === "POST") {
    if (!deps.managedLlama) return json(res, 503, { error: "managed_llm_not_configured" });
    deps.managedLlama.cancelDownload();
    return json(res, 200, { ok: true, status: deps.managedLlama.getStatus() });
   }
   if (route === "/v1/control/managed-llm/delete" && method === "POST") {
    if (!deps.managedLlama) return json(res, 503, { ok: false, error: "managed_llm_not_configured" });
    const input = await body(req);
    const modelId = typeof input.modelId === "string" ? input.modelId.trim() : "";
    if (!modelId) return json(res, 400, { ok: false, error: "invalid_model_id", message: "modelId must be a non-empty string" });
    try {
     const result = await deps.managedLlama.deleteModel(modelId);
     return json(res, 200, { ok: true, ...result });
    } catch (err) {
     if (err instanceof ManagedLlamaError) {
      const statusCode = err.status ?? (err.code === "unknown_model" ? 404 : err.code === "model_in_use" ? 409 : 400);
      return json(res, statusCode, { ok: false, error: err.code, message: err.message });
     }
     throw err;
    }
   }
   if (route === "/v1/control/models/recommended" && method === "GET") {
    if (!cache || url.searchParams.get("refresh") === "1" || Date.now() - cache.at >= 15000) { const [gpus, providers] = await Promise.all([detectLocalGpus(), discoverLocalLlmProviders()]); const recommendation = recommendLocalModelsForGpus(gpus); cache = { at: Date.now(), result: { ...recommendation, installStatus: matchRecommendedModelsAgainstProviders(recommendation.models, providers) } }; }
    return json(res, 200, cache.result);
   }
   if (route === "/v1/control/models/pull" && method === "POST") {
    const input = await body(req); if (input.confirm !== true || typeof input.model !== "string" || !validateModelName(input.model)) return json(res, 400, { error: "invalid_model_or_confirmation" });
    if (jobs.size >= 2) return json(res, 429, { error: "max_pull_jobs" });
    const child = deps.spawnPull ? deps.spawnPull(input.model) : spawn("ollama", ["pull", input.model], { shell: false, stdio: "ignore" }); const jobId = randomUUID(); jobs.set(jobId, child); child.once("error", () => jobs.delete(jobId)); child.once("exit", () => jobs.delete(jobId)); return json(res, 202, { jobId, model: input.model, status: "running" });
   }
   const pull = /^\/v1\/control\/models\/pull\/([^/]+)$/.exec(route);
   if (pull && method === "DELETE") { const job = jobs.get(pull[1]); if (!job) return json(res, 404, { error: "job_not_found" }); job.kill(); jobs.delete(pull[1]); return json(res, 200, { jobId: pull[1], status: "cancelled" }); }
   if (route === "/v1/control/relay/reconnect" && method === "POST") { const relay = deps.getRelayClient?.(); if (!relay) return json(res, 503, { error: "relay_not_configured" }); relay.reconnectNow(); return json(res, 200, { ok: true }); }
   if (route === "/v1/control/voice/toggle" && method === "POST") {
    const input = await body(req); if (typeof input.enabled !== "boolean" || (input.persist !== undefined && typeof input.persist !== "boolean")) return json(res, 400, { error: "invalid_body" });
    return await serialize(async () => { if (input.persist) { if (!saved || !deps.configPath) return json(res, 503, { error: "config_not_configured" }); const next = { ...saved, voiceEnabled: input.enabled as boolean, updatedAt: new Date().toISOString() }; await saveBridgeConfig(deps.configPath, next); saved = next; } deps.updateRuntimeConfig({ voiceEnabled: input.enabled as boolean }); return json(res, 200, { enabled: input.enabled }); });
   }
   if (route === "/v1/control/voice/probe" && method === "POST") { const runtime = deps.getRuntimeConfig(); return json(res, 200, await probeLocalVoiceEngine({ voiceBaseUrl: runtime.localVoiceBaseUrl, allowLanVoice: runtime.allowLanVoice })); }
   if (route === "/v1/control/service" && method === "GET") return json(res, 200, await service.status());
   if (route === "/v1/control/service" && method === "POST") { const input = await body(req); if (typeof input.action !== "string" || !["install", "uninstall", "enable", "disable", "start", "stop"].includes(input.action) || ["printOnly", "purge", "enable", "start"].some(key => input[key] !== undefined && typeof input[key] !== "boolean")) return json(res, 400, { error: "invalid_action" }); if (!deps.serviceManager) return json(res, 501, { error: "service_manager_not_configured" }); return json(res, 200, await deps.serviceManager.runAction(input.action as ServiceAction, { printOnly: input.printOnly as boolean | undefined, purge: input.purge as boolean | undefined, enable: input.enable as boolean | undefined, start: input.start as boolean | undefined })); }
   if (route === "/v1/control/pairing/rotate" && method === "POST") { const input = await body(req); if (input.action === "revoke_device") { if (typeof input.tokenId !== "string") return json(res, 400, { error: "invalid_token_id" }); const ok = await deps.pairingStore.revokeTokenId(input.tokenId); return json(res, ok ? 200 : 404, ok ? { ok } : { error: "device_not_found" }); } if (input.action !== undefined && input.action !== "rotate_code") return json(res, 400, { error: "invalid_action" }); const result = deps.pairingStore.generateCode(); const relayClient = deps.getRelayClient?.(); relayClient?.updatePairingCode?.(result.code); const appUrl = running?.appUrl ?? saved?.appUrl ?? "https://www.naia.land/app"; const activeRelayUrl = running?.relayEnabled !== false ? (running?.relayUrl ?? saved?.relayUrl) : undefined; const connectUrl = relayClient?.bridgeId && activeRelayUrl ? buildBridgeConnectUrl({ appUrl, relayUrl: activeRelayUrl, bridgeId: relayClient.bridgeId, pairingCode: result.code }) : buildBridgeConnectUrl({ appUrl, baseUrl: `http://127.0.0.1:${deps.getBoundPort()}`, pairingCode: result.code }); return json(res, 200, { ...result, connectUrl }); }
   if (route === "/v1/control/logs/stream" && method === "GET") { const unsubscribe = deps.audit.subscribe(entry => { if (!res.destroyed) res.write(`event: log\ndata: ${JSON.stringify(redactSecrets(entry))}\n\n`); }); if (!unsubscribe) return json(res, 429, { error: "max_log_subscribers" }); res.writeHead(200, { "Content-Type": "text/event-stream; charset=utf-8", "Cache-Control": "no-store", Connection: "keep-alive" }); for (const entry of deps.audit.getRecentRedacted(Number(url.searchParams.get("tail") ?? 50))) res.write(`event: log\ndata: ${JSON.stringify(redactSecrets(entry))}\n\n`); res.flushHeaders(); const timer = setInterval(() => { if (!res.destroyed && !res.writableEnded) res.write(": heartbeat\n\n"); }, 15000); timer.unref(); res.once("close", () => { clearInterval(timer); unsubscribe(); }); return; }
   if (route === "/v1/control/shutdown" && method === "POST") { const input = await body(req); if (input.restart !== undefined && typeof input.restart !== "boolean") return json(res, 400, { error: "invalid_body" }); const opts = { graceMs: 5000, restart: input.restart === true }; json(res, 202, { status: "draining", ...opts }); setImmediate(() => { void deps.shutdown?.(opts); }); return; }
   const extension = /^\/v1\/control\/ext\/([a-z][a-z0-9-]{1,47})(\/.*)?$/.exec(route);
   if (extension && await extensions.dispatchControlRoute(extension[1], req, res, extension[2] ?? "/")) return;
   return json(res, 404, { error: "not_found" });
  } catch (error) { if (res.headersSent) return; const status = (error as { status?: number }).status; const message = error instanceof Error ? error.message : ""; const bodyError = error instanceof SyntaxError ? "invalid_body" : ["invalid_body", "body_too_large"].includes(message) ? message : undefined; return json(res, status === 429 ? 429 : bodyError === "body_too_large" ? 413 : bodyError ? 400 : 500, { error: status === 429 ? "bootstrap_limit" : bodyError ?? "internal_error" }); }
 };
}
