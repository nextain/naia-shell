import { describe, expect, it, vi } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { IncomingMessage, ServerResponse } from "node:http";
import { executeLocalHttpRpc, validateRelayLocalRpcPath } from "../src/relay-client.js";
import { AuditLogger, redactSecretString, redactSecrets } from "../src/audit-log.js";
import { applyControlSecurityHeaders, authorizeControlRequest, ControlSessionManager, computeConfigEtag, matchesIfMatch } from "../src/control-auth.js";
import { ExtensionRegistry, type ExtensionModule, type ExtensionDashboardCard, type ExtensionContext } from "../src/extensions.js";
import type { BridgeConfigV1 } from "../src/config.js";

describe("P2a security primitives", () => {
	it("blocks normalized relay control paths", () => {
		for (const p of ["/v1/control/status", "/%761/control/status", "/%25761/control/status", "//v1/control//config", "/v1/./control/status", "/v1/health/../control/status", "/UI", "/v1/internal/shell-tools", "/%ZZ"]) expect(validateRelayLocalRpcPath(p, "http://127.0.0.1:3940")).toBe(false);
		expect(validateRelayLocalRpcPath("/health", "http://127.0.0.1:3940")).toBe(true);
	});
	it("limits and exchanges bootstrap codes, checks sessions and request gates", () => {
		const sessions = new ControlSessionManager(); const code = sessions.mintBootstrapCode();
		const session = sessions.exchangeBootstrapCode(code)!; expect(sessions.exchangeBootstrapCode(code)).toBeNull();
		for (let i = 0; i < 16; i++) sessions.mintBootstrapCode(); expect(() => sessions.mintBootstrapCode()).toThrow();
		const req = { socket: { remoteAddress: "127.0.0.1" }, headers: { host: "localhost:3940", cookie: sessions.buildSetCookie(session), "x-naia-csrf-token": session.csrfToken }, method: "POST", url: "/v1/control/config" } as unknown as IncomingMessage;
		const opts = { port: 3940, sessions, controlToken: "secret" }; expect(authorizeControlRequest(req, opts).ok).toBe(true);
		req.headers["x-naia-csrf-token"] = "bad"; expect(authorizeControlRequest(req, opts)).toMatchObject({ status: 403, error: "csrf_blocked" });
		req.headers.host = "evil.com:3940"; expect(authorizeControlRequest(req, opts)).toMatchObject({ error: "invalid_host" });
		const etag = computeConfigEtag("{}"); expect(matchesIfMatch(etag, etag)).toBe(true);
	});
	it("redacts and streams audit entries", async () => {
		const dir = await mkdtemp(path.join(os.tmpdir(), "bridge-audit-"));
		try { const audit = new AuditLogger({ stateDir: dir }); const seen: unknown[] = [];
			for (let i = 0; i < 8; i++) expect(audit.subscribe(e => seen.push(e))).toBeTypeOf("function");
			expect(audit.subscribe(() => {})).toBeNull();
			await audit.record({ event: "test", detail: { bootstrapCode: "secret", naia_ctrl: "abc", message: "Authorization: Basic dXNlcjpwYXNz" } });
			expect(JSON.stringify(seen)).not.toContain("dXNlcjpwYXNz"); expect(JSON.stringify(audit.getRecentRedacted(1))).not.toContain("secret");
			expect(redactSecretString("naia_ctrl=abc123")).not.toContain("abc123"); expect(redactSecrets({ bootstrapCode: "x" })).toEqual({ bootstrapCode: "[REDACTED]" });
		} finally { await rm(dir, { recursive: true, force: true }); }
	});
	it("isolates failed extension statuses and validates registration", async () => {
		const registry = new ExtensionRegistry(); const ext: ExtensionModule = { id: "test-ext", displayName: "Test", version: "1", async init() {}, async getStatus() { throw new Error("failed"); } };
		registry.register(ext); expect(() => registry.register(ext)).toThrow(); expect((await registry.getAllStatuses())[0].state).toBe("error");
	});
	it("bounds the redacted audit tail and releases subscriber slots", async () => {
		const dir = await mkdtemp(path.join(os.tmpdir(), "bridge-audit-tail-"));
		try {
			const audit = new AuditLogger({ stateDir: dir });
			const unsubscribe = audit.subscribe(() => { throw new Error("subscriber failure"); })!;
			for (let i = 0; i < 200; i++) await audit.record({ event: `event-${i}`, detail: { naia_ctrl: "private", bootstrapCode: "private" } });
			await audit.record({ event: "event-200", detail: "Authorization: Basic dXNlcjpwYXNz naia_ctrl=abc123" });
			const recent = audit.getRecentRedacted(1000);
			expect(recent).toHaveLength(200);
			expect(recent[0].event).toBe("event-1");
			expect(recent[199].event).toBe("event-200");
			expect(JSON.stringify(recent)).not.toMatch(/private|dXNlcjpwYXNz|abc123/);
			unsubscribe();
			for (let i = 0; i < 8; i++) expect(audit.subscribe(() => {})).toBeTypeOf("function");
			expect(audit.subscribe(() => {})).toBeNull();
		} finally { await rm(dir, { recursive: true, force: true }); }
	});
});

describe("P2a relay boundary", () => {
	const base = "http://127.0.0.1:3940";
	const blocked = ["/v1/control/status", "/%761/control/status", "/%25761/control/status", "//v1/control//config", "/v1/./control/status", "/v1/health/../control/status", "/UI", "//ui", "/v1/internal/shell-tools", "//v1/internal/x", "/%ZZ"];
	const invocation = (path: string) => ({ requestId: "1", method: "GET", path, headers: { Cookie: "s", "X-Naia-Control-Token": "s", "x-naia-csrf-token": "s", "X-Naia-Turn-Token": "s", "Sec-Fetch-Site": "same-origin", accept: "application/json" }, token: "", signal: new AbortController().signal, emitStreamEvent: vi.fn() });
	it.each(blocked)("rejects %s before fetching", async (path) => {
		const fetcher = vi.fn<typeof fetch>();
		expect(await executeLocalHttpRpc(invocation(path), base, fetcher)).toEqual({ status: 403, body: { error: "control_api_relay_forbidden" } });
		expect(fetcher).not.toHaveBeenCalled();
	});
	it.each(["/health", "/v1/search?q=100%25"])("allows %s while stripping sensitive headers", async (path) => {
		const fetcher = vi.fn<typeof fetch>().mockResolvedValue(new Response("{}", { headers: { "content-type": "application/json" } }));
		expect((await executeLocalHttpRpc(invocation(path), base, fetcher)).status).toBe(200);
		expect(fetcher).toHaveBeenCalledOnce();
		expect(fetcher.mock.calls[0][0]).toBe(base + path);
		expect(fetcher.mock.calls[0][1]?.headers).toEqual({ accept: "application/json" });
	});
});

describe("P2a control authorization", () => {
	const sessions = new ControlSessionManager();
	const opts = { port: 3940, sessions, controlToken: "secret" };
	const request = (headers: Record<string, string> = {}, method = "GET", url = "/v1/control/status", remoteAddress = "127.0.0.1") => ({ socket: { remoteAddress }, headers: { host: "127.0.0.1:3940", "x-naia-control-token": "secret", ...headers }, method, url }) as unknown as IncomingMessage;
	it("enforces loopback and the actual bound port", () => {
		expect(authorizeControlRequest(request({}, "GET", "/", "192.168.1.5"), opts)).toMatchObject({ status: 403, error: "loopback_only" });
		for (const host of ["127.0.0.1:9999", "evil.com:3940", "127.0.0.1:0", ""]) expect(authorizeControlRequest(request({ host }), opts)).toMatchObject({ status: 403, error: "invalid_host" });
		const missing = request(); delete missing.headers.host;
		expect(authorizeControlRequest(missing, opts)).toMatchObject({ error: "invalid_host" });
		for (const port of [0, 65536, 1.5, NaN]) expect(authorizeControlRequest(request(), { ...opts, port })).toMatchObject({ error: "invalid_host" });
		for (const host of ["localhost:3940", "[::1]:3940", "127.0.0.1:3940"]) expect(authorizeControlRequest(request({ host }), opts)).toEqual({ ok: true, authMode: "control_token" });
	});
	it("rejects query credentials and the other authorization plane", () => {
		for (const url of ["/?token=", "/?code=abc", "/?TOKEN=x"]) expect(authorizeControlRequest(request({}, "GET", url), opts)).toMatchObject({ status: 401, error: "query_token_forbidden" });
		for (const authorization of ["[REDACTED]", "Bearer paired-token"]) expect(authorizeControlRequest(request({ authorization }), opts)).toMatchObject({ status: 403, error: "wrong_auth_plane" });
	});
	it("checks origins and fetch metadata even when empty, for all mutating methods", () => {
		for (const method of ["POST", "PUT", "PATCH", "DELETE", "put"]) {
			for (const headers of [{ origin: "" }, { origin: " " }, { origin: "http://evil.com:3940" }, { "sec-fetch-site": "" }, { "sec-fetch-site": "cross-site" }]) expect(authorizeControlRequest(request(headers, method), opts)).toMatchObject({ status: 403, error: "csrf_blocked" });
		}
		for (const origin of ["HTTP://LOCALHOST:3940", "http://127.0.0.1:3940", "http://[::1]:3940"]) expect(authorizeControlRequest(request({ origin, "sec-fetch-site": "same-origin" }, "POST"), opts).ok).toBe(true);
	});
	it("distinguishes control token, cookie and bootstrap authorization", () => {
		expect(authorizeControlRequest(request({ "x-naia-control-token": "bad" }), opts)).toMatchObject({ status: 401, error: "unauthorized" });
		const bootstrap = request({ "x-naia-control-token": "" }, "post", "/v1/control/session");
		expect(authorizeControlRequest(bootstrap, opts)).toMatchObject({ status: 401 });
		expect(authorizeControlRequest(bootstrap, { ...opts, allowUnauthenticatedBootstrapExchange: true })).toEqual({ ok: true, authMode: "bootstrap" });
		const session = sessions.exchangeBootstrapCode(sessions.mintBootstrapCode())!;
		const headers = { "x-naia-control-token": "", cookie: sessions.buildSetCookie(session), "x-naia-csrf-token": session.csrfToken };
		expect(authorizeControlRequest(request(headers, "put"), opts)).toEqual({ ok: true, authMode: "cookie", sessionId: session.sessionId });
		expect(authorizeControlRequest(request({ ...headers, "x-naia-csrf-token": "bad" }, "put"), opts)).toMatchObject({ status: 403, error: "csrf_blocked" });
	});
	it("expires and evicts bootstrap codes, caps them at 16, and revokes expired sessions", () => {
		let now = 0; const manager = new ControlSessionManager(() => now, 100);
		const expired = manager.mintBootstrapCode(); now = 30_000;
		expect(manager.exchangeBootstrapCode(expired)).toBeNull();
		for (let i = 0; i < 16; i++) manager.mintBootstrapCode();
		expect(() => manager.mintBootstrapCode()).toThrow("bootstrap_limit");
		now += 30_000; const code = manager.mintBootstrapCode();
		const session = manager.exchangeBootstrapCode(code)!; expect(manager.exchangeBootstrapCode(code)).toBeNull();
		const cookie = manager.buildSetCookie(session); expect(cookie).toContain("Max-Age=43200");
		expect(manager.validateSessionCookie(cookie)?.sessionId).toBe(session.sessionId);
		now += 100; expect(manager.validateSessionCookie(cookie)).toBeNull();
		const other = manager.exchangeBootstrapCode(manager.mintBootstrapCode())!;
		manager.revokeSession(other.sessionId); expect(manager.validateSessionCookie(manager.buildSetCookie(other))).toBeNull();
	});
	it("sets control security headers and only disables caching for API responses", () => {
		for (const isUi of [false, true]) {
			const headers: Record<string, string> = {};
			const res = { setHeader: (name: string, value: string) => { headers[name] = value; } } as unknown as ServerResponse;
			applyControlSecurityHeaders(res, { isUi });
			expect(headers["Content-Security-Policy"]).toContain("default-src 'none'");
			expect(headers).toMatchObject({ "X-Content-Type-Options": "nosniff", "X-Frame-Options": "DENY", "Referrer-Policy": "no-referrer" });
			expect(headers["Cache-Control"]).toBe(isUi ? undefined : "no-store");
		}
	});
});

describe("P2a extension registry", () => {
	const card: ExtensionDashboardCard = { id: "card", view: "overview", title: "Card", kind: "kv", dataPath: "status", actions: [{ id: "go", label: "Go", method: "POST", path: "actions/go" }] };
	const module = (id: string, overrides: Partial<ExtensionModule> = {}): ExtensionModule => ({ id, displayName: id, version: "1", init: vi.fn(async () => {}), getStatus: vi.fn(async () => ({ id, displayName: id, version: "1", state: "ok", summary: "ok" })), ...overrides });
	it("rejects invalid and duplicate IDs and accepts all four views", () => {
		for (const id of ["a", "UPPER", "-bad", "a/b", "a".repeat(49)]) expect(() => new ExtensionRegistry().register(module(id))).toThrow();
		const registry = new ExtensionRegistry(); registry.register(module("valid-id")); expect(() => registry.register(module("valid-id"))).toThrow();
		for (const view of ["overview", "models_voice", "devices_sync", "settings_logs"] as const) new ExtensionRegistry().register(module("valid-id", { getDashboardCards: () => [{ ...card, view }] }));
	});
	it("validates card views, kinds, methods and strictly relative decoded paths", () => {
		const badPaths = ["  javascript:alert(1)", " //evil.example", "//evil.example", "path ", " path", "/v1/control/shutdown", "", "   ", "../x", "./x", "x/../y", "x/./y", "\\\\evil", "javascript:alert(1)", "a+z:x", "%6aavascript:foo", "%2fsecret", "x%2f..%2fy", "x?y", "x#y", "x%3fy", "x\"y", "x%00", "%ZZ", "%252e%252e/x"];
		const invalid: unknown[] = [{ ...card, view: "other" }, { ...card, kind: "other" }, { ...card, actions: [{ ...card.actions![0], method: "GET" }] }, ...badPaths.flatMap(p => [{ ...card, dataPath: p }, { ...card, actions: [{ ...card.actions![0], path: p }] }])];
		for (const candidate of invalid) expect(() => new ExtensionRegistry().register(module("valid-id", { getDashboardCards: () => [candidate as ExtensionDashboardCard] }))).toThrow("invalid_extension_card");
	});
	it("initializes, collects cards and isolated statuses, routes, and isolates lifecycle failures", async () => {
		const registry = new ExtensionRegistry();
		const failing = module("failing", { getStatus: async () => { throw new Error("status"); }, onConfigChanged: async () => { throw new Error("config"); }, dispose: async () => { throw new Error("dispose"); } });
		const notify = vi.fn(async () => {}), dispose = vi.fn(async () => {}), route = vi.fn(async () => true);
		const good = module("healthy", { getDashboardCards: () => [card], onConfigChanged: notify, dispose, handleControlRoute: route });
		registry.register(failing); registry.register(good);
		const ctx = {} as ExtensionContext; await registry.initAll(ctx);
		expect(failing.init).toHaveBeenCalledWith(ctx); expect(good.init).toHaveBeenCalledWith(ctx);
		expect(registry.getAllDashboardCards()).toEqual([card]);
		expect(await registry.getAllStatuses()).toMatchObject([{ id: "failing", state: "error" }, { id: "healthy", state: "ok" }]);
		const req = {} as IncomingMessage, res = {} as ServerResponse;
		expect(await registry.dispatchControlRoute("healthy", req, res, "status")).toBe(true); expect(route).toHaveBeenCalledWith(req, res, "status");
		expect(await registry.dispatchControlRoute("missing", req, res, "status")).toBe(false);
		const config = {} as BridgeConfigV1; await registry.notifyConfigChanged(config); await registry.disposeAll();
		expect(notify).toHaveBeenCalledWith(config); expect(dispose).toHaveBeenCalledOnce();
	});
});
