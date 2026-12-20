import { expect, it } from "vitest";
import { mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import vm from "node:vm";
import { execFile, spawn } from "node:child_process";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";
import { createBridgeServer } from "../src/server.js";

it("serves only dashboard assets with control-plane security headers", async () => {
 const dir = await mkdtemp(path.join(os.tmpdir(), "bridge-ui-"));
 const server = await createBridgeServer({ port: 0, stateDir: dir, controlToken: "test-control-token" });
 try {
  const request = (url: string, method = "GET", headers: Record<string, string> = {}) => new Promise<{ status: number; headers: http.IncomingHttpHeaders; body: string }>((resolve, reject) => {
   const req = http.request({ host: "127.0.0.1", port: server.port, path: url, method, headers }, res => { let body = ""; res.setEncoding("utf8"); res.on("data", chunk => body += chunk); res.on("end", () => resolve({ status: res.statusCode!, headers: res.headers, body })); }); req.on("error", reject); req.end();
  });
  for (const [url, type] of Object.entries({ "/ui": "text/html; charset=utf-8", "/ui/": "text/html; charset=utf-8", "/ui/index.html": "text/html; charset=utf-8", "/ui/tokens.css": "text/css; charset=utf-8", "/ui/app.css": "text/css; charset=utf-8", "/ui/app.js": "text/javascript; charset=utf-8", "/ui/brand-logo.svg": "image/svg+xml" })) {
   const r = await request(url); expect(r.status).toBe(200); expect(r.headers["content-type"]).toBe(type); expect(r.headers["content-security-policy"]).toContain("default-src 'none'"); expect(r.headers["content-security-policy"]).toContain("script-src 'self'"); expect(r.headers["x-frame-options"]).toBe("DENY"); expect(r.headers["x-content-type-options"]).toBe("nosniff"); expect(r.headers["referrer-policy"]).toBe("no-referrer"); expect(r.headers["cache-control"]).toBe("no-cache");
  }
  expect(await request("/ui", "HEAD")).toMatchObject({ status: 200, body: "" });
  for (const method of ["GET", "HEAD"]) expect(await request("/favicon.ico", method, { host: `127.0.0.1:${server.port}` })).toMatchObject({ status: 204, headers: { "cache-control": "no-store", "x-content-type-options": "nosniff" }, body: "" });
  expect(await request("/favicon.ico", "GET", { host: `evil.example:${server.port}` })).toMatchObject({ status: 403, body: expect.stringContaining("invalid_host") });
  expect((await request("/ui")).body).toContain('<link rel="icon" href="/ui/brand-logo.svg" type="image/svg+xml">');
  for (const url of ["/ui/../package.json", "/ui/%2e%2e/package.json", "/ui/unknown.js"]) expect((await request(url)).status).toBe(404);
  expect((await request("/ui", "POST")).status).toBe(405);
  for (const url of ["/ui?token=redacted", "/ui?code=123"]) expect(await request(url)).toMatchObject({ status: 401, body: expect.stringContaining("query_token_forbidden") });
  expect(await request("/ui", "GET", { authorization: "Bearer redacted" })).toMatchObject({ status: 403, body: expect.stringContaining("wrong_auth_plane") });
  expect(await request("/ui", "GET", { host: "evil.example:3940" })).toMatchObject({ status: 403, body: expect.stringContaining("invalid_host") });
 } finally { await server.close(); await rm(dir, { recursive: true, force: true }); }
});

it("renders drift and per-model installation status as readable labels", async () => {
 const source = await readFile(path.resolve("ui/app.js"), "utf8");
 const overview = source.split("\n").find(line => line.startsWith("function overview()"))!;
 const models = source.split("\n").find(line => line.startsWith("async function models()"))!;
 const rendered: string[] = [];
 const node = { append: () => {} };
 const context = { status: { mode: "daemon", version: "1", configDrift: { hasDrift: true, fields: [{ field: "voiceEnabled", reason: "unsaved_runtime" }, { field: "port", reason: "restart_required" }, "legacy", {}] }, runningConfig: {} }, location: { port: "3940" }, card: (_title: string, text?: string) => { if (text) rendered.push(text); return node; }, el: (_tag: string, text: string) => { rendered.push(text); return node; }, button: () => {}, shutdown: () => {}, api: async () => ({ json: async () => ({ models: [{ id: "first" }, { id: "second" }, { id: "third" }], installStatus: [{ id: "second", installed: false }, { id: "first", installed: true }] }) }) };
 await vm.runInNewContext(`${overview}\n${models}\noverview(); models()`, context);
 const text = rendered.join("\n");
 expect(text).toContain("voiceEnabled (unsaved runtime), port (restart required), legacy");
 expect(text).not.toContain("[object Object]");
 expect(text).toContain("first · Installed"); expect(text).toContain("second · Not installed"); expect(text).toContain("third · Status unknown");
 expect(text).not.toContain('"installed"');
});

it("opens a live daemon dashboard with a single-use bootstrap session", async () => {
 const dir = await mkdtemp(path.join(os.tmpdir(), "bridge-ui-daemon-"));
 const emptyDir = await mkdtemp(path.join(os.tmpdir(), "bridge-ui-empty-"));
 const entry = fileURLToPath(new URL("../bin/naia-bridge.mjs", import.meta.url));
 const run = promisify(execFile);
 const child = spawn(process.execPath, [entry, "start", "--daemon-worker", "--state-dir", dir, "--port", "0", "--no-open", "--no-interactive"], { stdio: ["pipe", "ignore", "ignore"], env: { ...process.env, NAIA_BRIDGE_SERVICE_MODE: "0" } });
 const exited = new Promise(resolve => child.once("exit", resolve));
 try {
  let runtime: { controlBaseUrl: string } | undefined, token = "";
  for (let i = 0; i < 100 && (!runtime || !token); i++) { try { runtime = JSON.parse(await readFile(path.join(dir, "runtime.json"), "utf8")); token = (await readFile(path.join(dir, "control.token"), "utf8")).trim(); } catch { await new Promise(resolve => setTimeout(resolve, 100)); } }
  expect(runtime?.controlBaseUrl).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/); expect(token).not.toBe("");
  const { stdout } = await run(process.execPath, [entry, "open", "--print-url", "--state-dir", dir]);
  const match = stdout.trim().match(/^http:\/\/127\.0\.0\.1:\d+\/ui#bootstrap=([0-9a-f]{64})$/); expect(match).not.toBeNull();
  const bootstrapCode = match![1], base = runtime!.controlBaseUrl;
  const page = await fetch(base + "/ui"); expect(page.status).toBe(200); const html = await page.text(); expect(html).not.toContain(bootstrapCode); expect(html).not.toContain(token);
  const exchange = () => fetch(base + "/v1/control/session", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ bootstrapCode }) });
  const session = await exchange(); expect(session.status).toBe(200); const cookie = session.headers.get("set-cookie")!; for (const value of ["naia_ctrl=", "HttpOnly", "SameSite=Strict", "Path=/v1/control"]) expect(cookie).toContain(value); expect((await session.json()).csrfToken).toBeTruthy();
  expect((await fetch(base + "/v1/control/status", { headers: { cookie: cookie.split(";")[0] } })).status).toBe(200);
  const replay = await exchange(); expect(replay.status).toBe(401); expect(await replay.json()).toMatchObject({ error: "invalid_bootstrap_code" });
  await expect(run(process.execPath, [entry, "open", "--print-url", "--state-dir", emptyDir])).rejects.toThrow();
 } finally { child.kill("SIGTERM"); child.stdin?.destroy(); await exited; await rm(dir, { recursive: true, force: true }); await rm(emptyDir, { recursive: true, force: true }); }
}, 20000);

it("keeps dashboard assets local, small, and uses the portal tokens", async () => {
 const dir = path.resolve("ui"); const files = await readdir(dir); const contents = await Promise.all(files.map(f => readFile(path.join(dir, f), "utf8"))); const all = contents.join("\n");
 expect(Buffer.byteLength(all)).toBeLessThan(120 * 1024); expect(all).not.toMatch(/innerHTML|outerHTML|insertAdjacentHTML|document\.write|<style\b|<script\b[^>]*>\s*[^<\s]/i); expect(all.replaceAll("http://www.w3.org/2000/svg", "")).not.toMatch(/https?:\/\//);
 const tokens = await readFile(path.join(dir, "tokens.css"), "utf8"); for (const value of ["210 40% 98%", "221 83% 53%", "222 47% 11%", "188 94% 43%", "16px", "17px", "18px", "44px", "48px", "52px", "14px", "28px", "3px", "90px", "30px"]) expect(tokens).toContain(value);
 expect(await readFile(path.join(dir, "app.css"), "utf8")).not.toMatch(/#[\da-f]{3,8}\b|\b(?:rgb|hsl)\(/i);
 const html = await readFile(path.join(dir, "index.html"), "utf8"); for (const value of ["/ui/tokens.css", "/ui/app.css", "/ui/app.js", "/ui/brand-logo.svg", "개요", "모델·음성", "기기·동기화", "설정·로그", "naia-bridge open"]) expect(html).toContain(value);
 expect(await readFile(path.join(dir, "app.js"), "utf8")).toContain("history.replaceState");
});
