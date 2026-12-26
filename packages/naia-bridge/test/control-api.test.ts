import { afterEach, describe, expect, it, vi } from "vitest";
import * as fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { EventEmitter } from "node:events";
import type { ChildProcess } from "node:child_process";
import http from "node:http";
import { createBridgeServer, type BridgeServerHandle } from "../src/server.js";
import { ExtensionRegistry } from "../src/extensions.js";
import { ControlSessionManager } from "../src/control-auth.js";
import type { BridgeConfigV1 } from "../src/config.js";
import * as hardware from "../src/local-hardware.js";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { createServiceManager } from "../src/service.js";

const config = (): BridgeConfigV1 => ({ version: 1, host: "127.0.0.1", port: 0, allowNonLoopbackBind: false, workspaceAllow: [path.join(os.tmpdir(), "workspace")], sshAllow: [], originAllow: [], requireApproval: true, allowAutoApprove: false, allowExec: false, allowBrowser: false, allowBrowserLoopbackPorts: [], allowLanOpenAi: false, voiceEnabled: true, allowLanVoice: false, relayEnabled: false, appUrl: "https://www.naia.land/app", autoOpenBrowser: false, updatedAt: "2026-12-20T00:00:00Z" });
const dirs: string[] = []; const handles: BridgeServerHandle[] = [];
afterEach(async () => { await Promise.all(handles.splice(0).map(h => h.close())); await Promise.all(dirs.splice(0).map(d => fs.rm(d, { recursive: true, force: true }))); });

describe("loopback control API", () => {
 it("wires a real service manager and validates action options", async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "control-service-")); dirs.push(dir);
  const execFile = vi.fn(async () => ({ stdout: "" }));
  const manager = createServiceManager({ platform: "linux", homeDir: dir, xdgConfigHome: path.join(dir, "xdg"), stateDir: path.join(dir, "state"), currentVersion: "1", execFile });
  const handle = await createBridgeServer({ stateDir: dir, port: 0, controlToken: "s", controlApiOptions: { config: config(), configPath: path.join(dir, "config.json"), serviceManager: manager } }); handles.push(handle);
  const base = `http://127.0.0.1:${handle.port}/v1/control`; const headers = { "x-naia-control-token": "s" };
  const get = async (route: string) => (await fetch(base + route, { headers })).json();
  const expected = { platform: "linux", backend: "systemd-user", serviceName: "naia-bridge.service", installed: false, autostartEnabled: false, running: false, daemonReachable: false, currentVersion: "1", versionMismatch: false, warnings: [] };
  expect((await get("/status")).service).toMatchObject(expected); expect(await get("/service")).toMatchObject(expected);
  execFile.mockClear();
  const post = (body: unknown) => fetch(base + "/service", { method: "POST", headers, body: JSON.stringify(body) });
  const response = await post({ action: "install", printOnly: true, enable: true, start: true }); expect(response.status).toBe(200); expect(await response.json()).toMatchObject({ printed: true, definitionContent: expect.stringContaining("--service-mode"), commands: expect.any(Array) });
  expect(execFile).not.toHaveBeenCalled(); await expect(fs.access(path.join(dir, "xdg"))).rejects.toThrow(); await expect(fs.access(path.join(dir, "state"))).rejects.toThrow();
  for (const body of [{ action: "bogus" }, ...["enable", "start", "printOnly", "purge"].map(k => ({ action: "install", [k]: "yes" }))]) { const r = await post(body); expect(r.status).toBe(400); expect(await r.json()).toEqual({ error: "invalid_action" }); }
 });
 it("enforces auth and exercises control routes over HTTP", async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "control-api-")); dirs.push(dir);
  const child = Object.assign(new EventEmitter(), { kill: vi.fn() }) as unknown as ChildProcess;
  const reconnect = vi.fn(); const shutdown = vi.fn(); const action = vi.fn(async () => ({ ok: true }));
  const extensions = new ExtensionRegistry(); extensions.register({ id: "test-ext", displayName: "Test", version: "1", async init() {}, async getStatus() { return { id: "test-ext", displayName: "Test", version: "1", state: "ok", summary: "ok" }; }, async handleControlRoute(_req, res, subPath) { if (subPath !== "/hello") return false; res.end("extension"); return true; } });
  const handle = await createBridgeServer({ stateDir: dir, port: 0, controlToken: "control-secret", controlApiOptions: { config: config(), configPath: path.join(dir, "config.json"), extensions, spawnPull: () => child, getRelayClient: () => ({ reconnectNow: reconnect }), shutdown, serviceManager: { status: () => ({ installed: true }), runAction: action } } }); handles.push(handle);
  const base = `http://127.0.0.1:${handle.port}`;
  const token = { "x-naia-control-token": "control-secret" };
  const request = (route: string, init: RequestInit = {}) => fetch(base + "/v1/control" + route, init);
  const post = (route: string, data: unknown = {}, headers: Record<string, string> = token) => request(route, { method: "POST", headers: { ...headers, "content-type": "application/json" }, body: JSON.stringify(data) });
  expect((await request("/status")).status).toBe(401);
  expect(await (await request("/status", { headers: { authorization: "Bearer paired" } })).json()).toMatchObject({ error: "wrong_auth_plane" });
  expect((await request("/status?token=bad", { headers: token })).status).toBe(401);
  const badHost = await new Promise<number | undefined>((resolve, reject) => { http.get(`${base}/v1/control/status`, { headers: { ...token, host: "evil.example" } }, res => { res.resume(); resolve(res.statusCode); }).on("error", reject); }); expect(badHost).toBe(403);
  const bootstrap = await (await post("/session/bootstrap")).json() as { bootstrapCode: string };
  const bootstrap2 = await (await post("/session/bootstrap")).json() as { bootstrapCode: string };
  expect((await post("/session", { bootstrapCode: bootstrap2.bootstrapCode }, {})).status).toBe(200);
  const exchange = await post("/session", { code: bootstrap.bootstrapCode }, {}); expect(exchange.status).toBe(200);
  const cookie = exchange.headers.get("set-cookie")!.split(";")[0]; const { csrfToken } = await exchange.json() as { csrfToken: string };
  expect((await post("/session", { code: bootstrap.bootstrapCode }, {})).status).toBe(401);
  expect((await post("/session/bootstrap", {}, { cookie, "x-naia-csrf-token": csrfToken })).status).toBe(403);
  expect((await post("/voice/toggle", { enabled: false }, { cookie })).status).toBe(403);
  expect((await post("/voice/toggle", { enabled: false }, { ...token, origin: "http://evil.example" })).status).toBe(403);
  expect((await request("/status", { headers: { cookie } })).status).toBe(200);
  const initial = await request("/config", { headers: token }); const etag = initial.headers.get("etag")!;
  for (const value of ["*", " * ", '"cfg-stale", *']) {
   expect((await request("/config", { method: "PATCH", headers: { ...token, "if-match": value }, body: JSON.stringify({ voiceEnabled: false }) })).status).toBe(412);
   expect((await request("/config", { headers: token })).headers.get("etag")).toBe(etag);
  }
  expect(await (await post("/session", [])).json()).toEqual({ error: "invalid_body" });
  const tooLarge = await post("/session", { data: "x".repeat(65537) }); expect(tooLarge.status).toBe(413); expect(await tooLarge.json()).toEqual({ error: "body_too_large" });
  expect((await request("/config", { method: "PATCH", headers: token, body: "{}" })).status).toBe(412);
  expect((await request("/config", { method: "PATCH", headers: { ...token, "if-match": etag }, body: JSON.stringify({ token: "private" }) })).status).toBe(400);
  const patched = await request("/config", { method: "PATCH", headers: { ...token, "if-match": etag }, body: JSON.stringify({ voiceEnabled: false }) }); expect(patched.status).toBe(200); expect(patched.headers.get("etag")).not.toBe(etag);
  expect((await request("/config", { method: "PATCH", headers: { ...token, "if-match": etag }, body: "{}" })).status).toBe(412);
  expect((await request("/models/recommended", { headers: token })).status).toBe(200);
  expect((await post("/models/pull", { model: "model", confirm: false })).status).toBe(400);
  expect((await post("/models/pull", { model: "--bad", confirm: true })).status).toBe(400);
  const job = await (await post("/models/pull", { model: "llama3", confirm: true })).json() as { jobId: string };
  expect((await request(`/models/pull/${job.jobId}`, { method: "DELETE", headers: token })).status).toBe(200); expect(child.kill).toHaveBeenCalled();
  expect((await post("/relay/reconnect")).status).toBe(200); expect(reconnect).toHaveBeenCalledOnce();
  expect((await post("/voice/toggle", { enabled: true, persist: true })).status).toBe(200);
  expect((await post("/voice/probe")).status).toBe(200);
  expect((await request("/service", { headers: token })).status).toBe(200);
  expect((await post("/service", { action: "invalid" })).status).toBe(400);
  expect((await post("/service", { action: "start" })).status).toBe(200); expect(action).toHaveBeenCalledOnce();
  const pairing = await (await post("/pairing/rotate")).json() as { code: string }; expect(pairing.code).toMatch(/^\d{6}$/);
  expect(await fs.readFile(path.join(dir, "config.json"), "utf8")).not.toContain(pairing.code);
  const exchanged = await handle.pairingStore.exchangeCode(pairing.code, "127.0.0.1"); expect(exchanged.ok).toBe(true);
  if (exchanged.ok) expect((await post("/pairing/rotate", { action: "revoke_device", tokenId: exchanged.tokenId })).status).toBe(200);
  expect(await (await request("/ext/test-ext/hello", { headers: token })).text()).toBe("extension");
  expect((await request("/ext/missing/hello", { headers: token })).status).toBe(404);
  await handle.auditLogger.record({ event: "tail", detail: { bootstrapCode: "raw-secret", text: "naia_ctrl=raw-cookie" } });
  const abort = new AbortController(); const stream = await request("/logs/stream", { headers: token, signal: abort.signal }); const reader = stream.body!.getReader(); const first = new TextDecoder().decode((await reader.read()).value); expect(first).toContain("tail"); expect(first).not.toContain("raw-secret"); expect(first).not.toContain("raw-cookie"); abort.abort();
  expect((await post("/shutdown")).status).toBe(202); await new Promise(resolve => setImmediate(resolve)); expect(shutdown).toHaveBeenCalledOnce();
  expect((await request("/session", { method: "DELETE", headers: { cookie, "x-naia-csrf-token": csrfToken } })).status).toBe(200);
  expect((await request("/status", { headers: { cookie } })).status).toBe(401);
 }, 20000);
 it("hot reloads the complete model and probes the current voice settings", async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "control-hot-")); dirs.push(dir);
  const probe = vi.spyOn(hardware, "probeLocalVoiceEngine").mockResolvedValue({ reachable: false, ttsReady: false, url: "http://127.0.0.1:9999" });
  try {
   const handle = await createBridgeServer({ stateDir: dir, port: 0, controlToken: "s", voiceEnabled: true, allowLanVoice: false, allowLanOpenAi: false, controlApiOptions: { config: config(), configPath: path.join(dir, "config.json") } }); handles.push(handle);
   const url = `http://127.0.0.1:${handle.port}/v1/control`; const headers = { "x-naia-control-token": "s" };
   const etag = (await fetch(url + "/config", { headers })).headers.get("etag")!;
   const model = { id: "test-model", provider: "ollama", tier: "12_16gb", custom: true, numCtx: 4096 };
   const response = await fetch(url + "/config", { method: "PATCH", headers: { ...headers, "if-match": etag }, body: JSON.stringify({ selectedModel: model, localVoiceBaseUrl: "http://127.0.0.1:9999", allowLanVoice: true }) });
   expect(response.status).toBe(200);
   const status = await (await fetch(url + "/status", { headers })).json();
   expect(status).toMatchObject({ runningConfig: { selectedModel: model }, configDrift: { hasDrift: false } });
   expect(probe).toHaveBeenCalledWith({ voiceBaseUrl: "http://127.0.0.1:9999", allowLanVoice: true });
   expect((await (await fetch(url + "/config", { headers })).json()).driftFields).toEqual([]);
  } finally { probe.mockRestore(); }
 }, 20000);
 it.each([["--service-mode", "service"], ["--daemon-worker", "background"], ["", "foreground"]])("reports daemon runtime mode for %s", async (flag, expected) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "control-mode-")); dirs.push(dir);
  const entry = fileURLToPath(new URL("../bin/naia-bridge.mjs", import.meta.url));
  const child = spawn(process.execPath, [entry, "start", ...(flag ? [flag] : []), "--state-dir", dir, "--port", "0", "--no-open", "--no-interactive"], { stdio: ["pipe", "ignore", "ignore"], env: { ...process.env, NAIA_BRIDGE_SERVICE_MODE: "0" } });
  const exited = new Promise(resolve => child.once("exit", resolve));
  try {
   let runtime: { controlBaseUrl: string; mode: string } | undefined;
   for (let i = 0; i < 100 && !runtime; i++) { try { runtime = JSON.parse(await fs.readFile(path.join(dir, "runtime.json"), "utf8")); } catch { await new Promise(resolve => setTimeout(resolve, 100)); } }
   expect(runtime?.mode).toBe(expected);
   const token = (await fs.readFile(path.join(dir, "control.token"), "utf8")).trim();
   const status = await (await fetch(runtime!.controlBaseUrl + "/v1/control/status", { headers: { "x-naia-control-token": token } })).json();
   expect(status.mode).toBe(expected);
  } finally { child.kill("SIGTERM"); child.stdin?.destroy(); await exited; }
 }, 20000);
 it("keeps the old listener after a bind collision and bounds log subscribers", async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "control-api-bind-")); dirs.push(dir);
  const blocker = http.createServer(); await new Promise<void>(resolve => blocker.listen(0, "127.0.0.1", resolve));
  const blockerPort = (blocker.address() as { port: number }).port;
  const handle = await createBridgeServer({ stateDir: dir, port: 0, controlToken: "s", controlApiOptions: { config: config(), configPath: path.join(dir, "config.json") } }); handles.push(handle);
  const url = `http://127.0.0.1:${handle.port}/v1/control`; const headers = { "x-naia-control-token": "s" };
  try {
   const etag = (await fetch(url + "/config", { headers })).headers.get("etag")!;
   const response = await fetch(url + "/config", { method: "PATCH", headers: { ...headers, "if-match": etag }, body: JSON.stringify({ port: blockerPort }) });
   expect(response.status).toBe(409); expect(await response.json()).toMatchObject({ error: "bind_failed" });
   expect((await fetch(url + "/status", { headers })).status).toBe(200);
   const controllers = Array.from({ length: 8 }, () => new AbortController());
   const streams = await Promise.all(controllers.map(controller => fetch(url + "/logs/stream", { headers, signal: controller.signal })));
   expect(streams.every(stream => stream.status === 200)).toBe(true);
   expect((await fetch(url + "/logs/stream", { headers })).status).toBe(429);
   await handle.auditLogger.record({ event: "live", detail: { bootstrapCode: "live-private" } });
   const data = new TextDecoder().decode((await streams[0].body!.getReader().read()).value); expect(data).toContain("live"); expect(data).not.toContain("live-private");
   controllers.forEach(controller => controller.abort());
  } finally { await new Promise<void>(resolve => blocker.close(() => resolve())); }
 }, 20000);
 it("reports runtime drift, the safe service stub and a successful listener change", async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "control-api-rebind-")); dirs.push(dir);
  const handle = await createBridgeServer({ stateDir: dir, port: 0, controlToken: "s", controlApiOptions: { config: config(), configPath: path.join(dir, "config.json") } }); handles.push(handle);
  const headers = { "x-naia-control-token": "s" }; const oldUrl = `http://127.0.0.1:${handle.port}/v1/control`;
  const stub = await fetch(oldUrl + "/service", { headers }); expect(await stub.json()).toMatchObject({ installed: false, backend: "none", running: false });
  expect((await fetch(oldUrl + "/service", { method: "POST", headers, body: JSON.stringify({ action: "start" }) })).status).toBe(501);
  await fetch(oldUrl + "/voice/toggle", { method: "POST", headers, body: JSON.stringify({ enabled: false }) });
  const snapshot = await (await fetch(oldUrl + "/status", { headers })).json() as { configDrift: { fields: Array<{ field: string; reason: string }> } };
  expect(snapshot.configDrift.fields).toContainEqual(expect.objectContaining({ field: "voiceEnabled", reason: "unsaved_runtime" }));
  const temp = http.createServer(); await new Promise<void>(resolve => temp.listen(0, "127.0.0.1", resolve)); const port = (temp.address() as { port: number }).port; await new Promise<void>(resolve => temp.close(() => resolve()));
  const etag = (await fetch(oldUrl + "/config", { headers })).headers.get("etag")!;
  const response = await fetch(oldUrl + "/config", { method: "PATCH", headers: { ...headers, "if-match": etag }, body: JSON.stringify({ port }) });
  expect(response.status).toBe(200); expect(await response.json()).toMatchObject({ rebound: ["port"] }); expect(handle.port).toBe(port);
  expect((await fetch(`http://127.0.0.1:${port}/v1/control/status`, { headers })).status).toBe(200);
 }, 20000);
 it("derives cookie lifetime from session TTL", () => { const sessions = new ControlSessionManager(() => 0, 12345); const session = sessions.exchangeBootstrapCode(sessions.mintBootstrapCode())!; expect(sessions.buildSetCookie(session)).toContain("Max-Age=12"); expect(session.expiresAt).toBe(12345); });
 it("uses runningConfig.appUrl for /v1/control/pairing/rotate even when savedConfig is absent or prod", async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "control-api-dev-appurl-")); dirs.push(dir);
  const devRunning: BridgeConfigV1 = { ...config(), appUrl: "https://dev.naia.land/app" };
  const h1 = await createBridgeServer({ stateDir: dir, port: 0, controlToken: "s", controlApiOptions: { runningConfig: devRunning } }); handles.push(h1);
  const headers = { "x-naia-control-token": "s", "content-type": "application/json" };
  const r1 = await fetch(`http://127.0.0.1:${h1.port}/v1/control/pairing/rotate`, { method: "POST", headers, body: JSON.stringify({ action: "rotate_code" }) });
  expect(r1.status).toBe(200);
  const b1 = (await r1.json()) as { connectUrl: string };
  expect(b1.connectUrl).toMatch(/^https:\/\/dev\.naia\.land\/app#naia-bridge\?/);

  const dir2 = await fs.mkdtemp(path.join(os.tmpdir(), "control-api-dev-appurl2-")); dirs.push(dir2);
  const h2 = await createBridgeServer({ stateDir: dir2, port: 0, controlToken: "s", controlApiOptions: { config: config(), runningConfig: devRunning } }); handles.push(h2);
  const r2 = await fetch(`http://127.0.0.1:${h2.port}/v1/control/pairing/rotate`, { method: "POST", headers, body: JSON.stringify({ action: "rotate_code" }) });
  expect(r2.status).toBe(200);
  const b2 = (await r2.json()) as { connectUrl: string };
  expect(b2.connectUrl).toMatch(/^https:\/\/dev\.naia\.land\/app#naia-bridge\?/);
 });
 it("hot-reloads allowedHosts via control API and rejects wildcard allowedHosts", async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "control-api-allowhost-")); dirs.push(dir);
  const handle = await createBridgeServer({ stateDir: dir, port: 0, controlToken: "s", controlApiOptions: { config: config(), configPath: path.join(dir, "config.json") } }); handles.push(handle);
  const url = `http://127.0.0.1:${handle.port}/v1/control`;
  const headers = { "x-naia-control-token": "s", "content-type": "application/json" };
  const etag = (await fetch(url + "/config", { headers })).headers.get("etag")!;

  const badRes = await fetch(url + "/config", { method: "PATCH", headers: { ...headers, "if-match": etag }, body: JSON.stringify({ allowedHosts: ["*"] }) });
  expect(badRes.status).toBe(400);

  const okRes = await fetch(url + "/config", { method: "PATCH", headers: { ...headers, "if-match": etag }, body: JSON.stringify({ allowedHosts: ["100.91.187.24"] }) });
  expect(okRes.status).toBe(200);
  expect(await okRes.json()).toMatchObject({ hotReloaded: ["allowedHosts"] });

  const healthStatus = await new Promise<number>((resolve, reject) => {
   http.get({ host: "127.0.0.1", port: handle.port, path: "/health", headers: { Host: `100.91.187.24:${handle.port}` } }, (res) => { res.resume(); resolve(res.statusCode ?? 0); }).on("error", reject);
  });
  expect(healthStatus).toBe(200);
 });
});
