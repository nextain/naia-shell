import fs from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
	normalizeAllowedHost,
	parseAllowedHostsEnv,
	validateHostHeader,
	validateOpenAiEndpoint,
	validateOriginHeader,
} from "../src/security.js";
import { type BridgeServerHandle, createBridgeServer } from "../src/server.js";
import { createUiAssetsHandler } from "../src/ui-assets.js";
import { authorizeControlRequest, ControlSessionManager } from "../src/control-auth.js";

function rawHttpRequest(opts: {
	port: number;
	method: string;
	path: string;
	headers?: Record<string, string>;
	body?: string;
}): Promise<{ status: number; headers: http.IncomingHttpHeaders; body: string }> {
	return new Promise((resolve, reject) => {
		const req = http.request(
			{
				host: "127.0.0.1",
				port: opts.port,
				method: opts.method,
				path: opts.path,
				headers: opts.headers,
			},
			(res) => {
				let data = "";
				res.setEncoding("utf8");
				res.on("data", (chunk) => {
					data += chunk;
				});
				res.on("end", () => {
					resolve({
						status: res.statusCode ?? 0,
						headers: res.headers,
						body: data,
					});
				});
			},
		);
		req.on("error", reject);
		if (opts.body) req.write(opts.body);
		req.end();
	});
}

describe("Network Security & SSRF Guards [H1, H2, H5]", () => {
	let stateDir: string;
	let handle: BridgeServerHandle | null = null;

	beforeEach(async () => {
		stateDir = await fs.mkdtemp(path.join(os.tmpdir(), "naia-bridge-sec-"));
	});

	afterEach(async () => {
		if (handle) {
			await handle.close();
			handle = null;
		}
		await fs.rm(stateDir, { recursive: true, force: true });
	});

	it("blocks DNS rebinding via strict Host header check (403) [H1]", async () => {
		handle = await createBridgeServer({ host: "127.0.0.1", port: 0, stateDir });
		const res = await rawHttpRequest({
			port: handle.port,
			method: "GET",
			path: "/health",
			headers: { Host: `evil.com:${handle.port}` },
		});
		expect(res.status).toBe(403);
		expect(validateHostHeader(`127.0.0.1:${handle.port}`, "127.0.0.1", handle.port)).toBe(true);
		expect(validateHostHeader(`localhost:${handle.port}`, "127.0.0.1", handle.port)).toBe(true);
		expect(validateHostHeader(`evil.com:${handle.port}`, "127.0.0.1", handle.port)).toBe(false);
	});

	it("blocks Origin prefix bypass (http://localhost.evil.com -> 403) [H1]", async () => {
		handle = await createBridgeServer({ host: "127.0.0.1", port: 0, stateDir });
		const res = await rawHttpRequest({
			port: handle.port,
			method: "GET",
			path: "/health",
			headers: {
				Host: `127.0.0.1:${handle.port}`,
				Origin: "http://localhost.evil.com",
			},
		});
		expect(res.status).toBe(403);
		expect(validateOriginHeader("http://localhost.evil.com").allowed).toBe(false);
		expect(validateOriginHeader("https://www.naia.land.evil.com").allowed).toBe(false);
		expect(validateOriginHeader("http://www.naia.land").allowed).toBe(false);
	});

	it("returns PNA, CORP, CORS, and Vary headers for allowed Origin [H2]", async () => {
		handle = await createBridgeServer({ host: "127.0.0.1", port: 0, stateDir });
		const res = await rawHttpRequest({
			port: handle.port,
			method: "OPTIONS",
			path: "/v1/chat/stream",
			headers: {
				Host: `127.0.0.1:${handle.port}`,
				Origin: "https://www.naia.land",
				"Access-Control-Request-Private-Network": "true",
			},
		});
		expect(res.status).toBe(204);
		expect(res.headers["access-control-allow-origin"]).toBe("https://www.naia.land");
		expect(res.headers["access-control-allow-private-network"]).toBe("true");
		expect(res.headers["cross-origin-resource-policy"]).toBe("cross-origin");
		expect(String(res.headers.vary)).toContain("Origin");
		expect(String(res.headers.vary)).toContain("Access-Control-Request-Private-Network");
	});

	it("permits PUT, PATCH, DELETE, If-Match, If-None-Match and exposes ETag in CORS preflight", async () => {
		handle = await createBridgeServer({ host: "127.0.0.1", port: 0, stateDir });
		for (const reqMethod of ["PUT", "PATCH", "DELETE"]) {
			const res = await rawHttpRequest({
				port: handle.port,
				method: "OPTIONS",
				path: "/v1/fs/write",
				headers: {
					Host: `127.0.0.1:${handle.port}`,
					Origin: "https://dev.naia.land",
					"Access-Control-Request-Method": reqMethod,
					"Access-Control-Request-Headers": "Content-Type, Authorization, If-Match, If-None-Match",
				},
			});
			expect(res.status).toBe(204);
			expect(res.headers["access-control-allow-origin"]).toBe("https://dev.naia.land");
			const allowMethods = String(res.headers["access-control-allow-methods"] ?? "");
			expect(allowMethods).toContain("PUT");
			expect(allowMethods).toContain("PATCH");
			expect(allowMethods).toContain("DELETE");
			const allowHeaders = String(res.headers["access-control-allow-headers"] ?? "");
			expect(allowHeaders).toContain("If-Match");
			expect(allowHeaders).toContain("If-None-Match");
			const exposeHeaders = String(res.headers["access-control-expose-headers"] ?? "");
			expect(exposeHeaders).toContain("ETag");
		}

		const denied = await rawHttpRequest({
			port: handle.port,
			method: "OPTIONS",
			path: "/v1/fs/write",
			headers: {
				Host: `127.0.0.1:${handle.port}`,
				Origin: "https://evil.example.com",
				"Access-Control-Request-Method": "PUT",
				"Access-Control-Request-Headers": "If-None-Match",
			},
		});
		expect(denied.status).toBe(403);
		expect(JSON.parse(denied.body)).toMatchObject({ error: "forbidden_origin" });
	});

	it("rejects ?token= query-string authentication [H2]", async () => {
		handle = await createBridgeServer({ host: "127.0.0.1", port: 0, stateDir });
		const pairRes = await rawHttpRequest({
			port: handle.port,
			method: "POST",
			path: "/v1/pair/exchange",
			headers: {
				Host: `127.0.0.1:${handle.port}`,
				"Content-Type": "application/json",
			},
			body: JSON.stringify({ code: handle.pairingCode }),
		});
		expect(pairRes.status).toBe(200);
		const { token } = JSON.parse(pairRes.body) as { token: string };

		const queryAuthRes = await rawHttpRequest({
			port: handle.port,
			method: "GET",
			path: `/v1/adapters?token=${encodeURIComponent(token)}`,
			headers: { Host: `127.0.0.1:${handle.port}` },
		});
		expect(queryAuthRes.status).toBe(401);

		const bearerAuthRes = await rawHttpRequest({
			port: handle.port,
			method: "GET",
			path: "/v1/adapters",
			headers: {
				Host: `127.0.0.1:${handle.port}`,
				Authorization: `Bearer ${token}`,
			},
		});
		expect(bearerAuthRes.status).toBe(200);
	});

	it("blocks SSRF targets: link-local metadata, 0.0.0.0, file://, LAN by default, and allows LAN only with allowLanOpenAi [H5]", async () => {
		const meta = await validateOpenAiEndpoint("http://169.254.169.254/latest/meta-data/", {
			allowLanOpenAi: true,
		});
		expect(meta.ok).toBe(false);

		const zero = await validateOpenAiEndpoint("http://0.0.0.0:8080/v1/chat/completions", {
			allowLanOpenAi: true,
		});
		expect(zero.ok).toBe(false);

		const fileScheme = await validateOpenAiEndpoint("file:///etc/passwd", {
			allowLanOpenAi: true,
		});
		expect(fileScheme.ok).toBe(false);

		const lanDefault = await validateOpenAiEndpoint("http://192.168.1.10:11434", {
			allowLanOpenAi: false,
		});
		expect(lanDefault.ok).toBe(false);

		const lanAllowed = await validateOpenAiEndpoint("http://192.168.1.10:11434", {
			allowLanOpenAi: true,
		});
		expect(lanAllowed.ok).toBe(true);

		const dnsRebindToMeta = await validateOpenAiEndpoint("http://ollama.local:11434", {
			allowLanOpenAi: true,
			dnsLookup: async () => [{ address: "169.254.169.254", family: 4 }],
		});
		expect(dnsRebindToMeta.ok).toBe(false);
	});

	it("blocks redirect bypass in local-openai adapter [H5]", async () => {
		const redirectServer = http.createServer((_req, res) => {
			res.writeHead(302, { Location: "http://169.254.169.254/latest/meta-data/" });
			res.end();
		});
		await new Promise<void>((resolve) => redirectServer.listen(0, "127.0.0.1", resolve));
		const addr = redirectServer.address();
		const redirectPort = typeof addr === "object" && addr ? addr.port : 0;

		try {
			handle = await createBridgeServer({ host: "127.0.0.1", port: 0, stateDir });
			const pairRes = await rawHttpRequest({
				port: handle.port,
				method: "POST",
				path: "/v1/pair/exchange",
				headers: {
					Host: `127.0.0.1:${handle.port}`,
					"Content-Type": "application/json",
				},
				body: JSON.stringify({ code: handle.pairingCode }),
			});
			const { token } = JSON.parse(pairRes.body) as { token: string };

			const streamRes = await rawHttpRequest({
				port: handle.port,
				method: "POST",
				path: "/v1/chat/stream",
				headers: {
					Host: `127.0.0.1:${handle.port}`,
					Authorization: `Bearer ${token}`,
					"Content-Type": "application/json",
				},
				body: JSON.stringify({
					requestId: "req-redirect",
					adapter: "local-openai",
					endpoint: `http://127.0.0.1:${redirectPort}`,
					model: "llama3",
					messages: [{ role: "user", content: "hi" }],
				}),
			});
			expect(streamRes.body).toContain("event: error");
			expect(streamRes.body).toContain("redirect_blocked");
		} finally {
			await new Promise<void>((resolve) => redirectServer.close(() => resolve()));
		}
	});

	it("validates explicit allowedHosts (IPv4, IPv6, hostname) and rejects wrong ports, wildcards, schemes, paths, and CRLF", () => {
		expect(validateHostHeader("100.91.187.24:3940", "0.0.0.0", 3940, ["100.91.187.24"])).toBe(true);
		expect(validateHostHeader("127.0.0.1:3940", "0.0.0.0", 3940, ["100.91.187.24"])).toBe(true);
		expect(validateHostHeader("localhost:3940", "0.0.0.0", 3940, ["100.91.187.24"])).toBe(true);
		expect(validateHostHeader("[::1]:3940", "0.0.0.0", 3940, ["100.91.187.24"])).toBe(true);

		// IPv6 (bare and bracketed) and valid hostnames (case-insensitive)
		expect(validateHostHeader("[fd7a:115c:a1e0::1]:3940", "0.0.0.0", 3940, ["fd7a:115c:a1e0::1"])).toBe(true);
		expect(validateHostHeader("[fd7a:115c:a1e0::1]:3940", "0.0.0.0", 3940, ["[FD7A:115C:A1E0::1]"])).toBe(true);
		expect(validateHostHeader("fd7a:115c:a1e0::1:3940", "0.0.0.0", 3940, ["fd7a:115c:a1e0::1"])).toBe(false);
		expect(validateHostHeader("pc-bazzite.tailnet.ts.net:3940", "0.0.0.0", 3940, ["pc-bazzite.tailnet.ts.net"])).toBe(true);
		expect(validateHostHeader("PC-BAZZITE.TAILNET.TS.NET:3940", "0.0.0.0", 3940, ["pc-bazzite.tailnet.ts.net"])).toBe(true);

		// Wrong or missing port rejected
		expect(validateHostHeader("100.91.187.24:3941", "0.0.0.0", 3940, ["100.91.187.24"])).toBe(false);
		expect(validateHostHeader("100.91.187.24", "0.0.0.0", 3940, ["100.91.187.24"])).toBe(false);

		// Wildcards, schemes, paths, whitespace, CRLF, and unspecified addresses rejected
		const invalidAllowed = [
			"*",
			"*.tailnet.ts.net",
			"http://100.91.187.24",
			"https://pc-bazzite.ts.net",
			"100.91.187.24/health",
			"100.91.187.24:3940",
			"100.91.187.24\r\nX-Injected: 1",
			"100.91.187.24\n",
			" 100.91.187.24 ",
			"0.0.0.0",
			"::",
			"[::]",
			"999.999.999.999",
		];
		for (const bad of invalidAllowed) {
			expect(normalizeAllowedHost(bad), `expected reject for ${JSON.stringify(bad)}`).toBeNull();
			expect(validateHostHeader(`${bad}:3940`, "0.0.0.0", 3940, [bad])).toBe(false);
		}
		expect(validateHostHeader("evil.example:3940", "0.0.0.0", 3940, ["*"])).toBe(false);
		expect(validateHostHeader("100.91.187.24:3940\r\n", "0.0.0.0", 3940, ["100.91.187.24"])).toBe(false);

		// Env CSV parsing
		expect(parseAllowedHostsEnv("100.91.187.24, pc-bazzite.ts.net, [fd7a:115c:a1e0::1]")).toEqual([
			"100.91.187.24",
			"pc-bazzite.ts.net",
			"[fd7a:115c:a1e0::1]",
		]);
		expect(() => parseAllowedHostsEnv("*")).toThrow();
		expect(() => parseAllowedHostsEnv("100.91.187.24\r\nX-Bad: 1")).toThrow();
	});

	it("serves dual-host 0.0.0.0 + allowedHosts for /health while keeping /ui and /v1/control strictly loopback-only", async () => {
		handle = await createBridgeServer({
			host: "0.0.0.0",
			port: 0,
			allowNonLoopbackBind: true,
			allowLanOpenAi: true,
			allowedHosts: ["100.91.187.24"],
			controlToken: "dual-host-ctrl-token",
			stateDir,
			env: {},
		});

		// Loopback Host: /health=200 and /ui=200
		const localHealth = await rawHttpRequest({
			port: handle.port,
			method: "GET",
			path: "/health",
			headers: { Host: `127.0.0.1:${handle.port}` },
		});
		expect(localHealth.status).toBe(200);

		const localUi = await rawHttpRequest({
			port: handle.port,
			method: "GET",
			path: "/ui",
			headers: { Host: `127.0.0.1:${handle.port}` },
		});
		expect(localUi.status).toBe(200);

		// Allowed Tailscale Host: /health=200, wrong port=403, evil Host=403
		const tailscaleHealth = await rawHttpRequest({
			port: handle.port,
			method: "GET",
			path: "/health",
			headers: { Host: `100.91.187.24:${handle.port}` },
		});
		expect(tailscaleHealth.status).toBe(200);

		const wrongPort = await rawHttpRequest({
			port: handle.port,
			method: "GET",
			path: "/health",
			headers: { Host: `100.91.187.24:${handle.port + 1}` },
		});
		expect(wrongPort.status).toBe(403);

		const evilHost = await rawHttpRequest({
			port: handle.port,
			method: "GET",
			path: "/health",
			headers: { Host: `evil.example:${handle.port}` },
		});
		expect(evilHost.status).toBe(403);

		// /ui and /v1/control reject non-loopback Host even from loopback
		const tailscaleUi = await rawHttpRequest({
			port: handle.port,
			method: "GET",
			path: "/ui",
			headers: { Host: `100.91.187.24:${handle.port}` },
		});
		expect(tailscaleUi.status).toBe(403);
		expect(JSON.parse(tailscaleUi.body)).toEqual({ error: "invalid_host" });

		const tailscaleControl = await rawHttpRequest({
			port: handle.port,
			method: "GET",
			path: "/v1/control/status",
			headers: {
				Host: `100.91.187.24:${handle.port}`,
				"x-naia-control-token": "dual-host-ctrl-token",
			},
		});
		expect(tailscaleControl.status).toBe(403);
		expect(JSON.parse(tailscaleControl.body)).toEqual({ error: "invalid_host" });

		// Non-loopback remoteAddress to /ui returns 403 loopback_only
		const uiHandler = createUiAssetsHandler({ getBoundPort: () => handle!.port });
		let uiStatus = 0;
		let uiBody = "";
		await uiHandler(
			{
				url: "/ui",
				method: "GET",
				headers: { host: `127.0.0.1:${handle.port}` },
				socket: { remoteAddress: "100.91.187.24" },
			} as unknown as http.IncomingMessage,
			{
				setHeader() {},
				writeHead(code: number) {
					uiStatus = code;
				},
				end(chunk?: string | Buffer) {
					uiBody = chunk ? String(chunk) : "";
				},
			} as unknown as http.ServerResponse,
		);
		expect(uiStatus).toBe(403);
		expect(JSON.parse(uiBody)).toEqual({ error: "loopback_only" });

		// Non-loopback remoteAddress to /v1/control returns 403 loopback_only
		const ctrlAuth = authorizeControlRequest(
			{
				url: "/v1/control/status",
				method: "GET",
				headers: {
					host: `127.0.0.1:${handle.port}`,
					"x-naia-control-token": "dual-host-ctrl-token",
				},
				socket: { remoteAddress: "100.91.187.24" },
			} as unknown as http.IncomingMessage,
			{
				port: handle.port,
				controlToken: "dual-host-ctrl-token",
				sessions: new ControlSessionManager(),
			},
		);
		expect(ctrlAuth).toEqual({ ok: false, status: 403, error: "loopback_only" });

		// Tailscale CGNAT (100.64.0.0/10) still requires --allow-lan-openai
		expect((await validateOpenAiEndpoint("http://100.91.187.24:11434", { allowLanOpenAi: false })).ok).toBe(false);
		expect((await validateOpenAiEndpoint("http://100.91.187.24:11434", { allowLanOpenAi: true })).ok).toBe(true);

		// Startup rejects invalid allowedHosts fail-closed
		await expect(
			createBridgeServer({
				host: "0.0.0.0",
				port: 0,
				allowNonLoopbackBind: true,
				allowedHosts: ["*"],
				stateDir,
				env: {},
			}),
		).rejects.toThrow(/Invalid allowedHosts/);
	});
});
