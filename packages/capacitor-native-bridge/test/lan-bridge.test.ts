import http from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
	createPrivateLanFetch,
	isPrivateLanHostname,
	validatePrivateLanBridgeUrl,
} from "../src/lan-bridge.js";
import type {
	CapacitorWindowLike,
	LanBridgeRequestOptions,
	NaiaLanBridgePlugin,
} from "../src/types.js";

describe("isPrivateLanHostname", () => {
	it("allows loopback, RFC1918 private LAN IPv4, and valid .local mDNS hostnames", () => {
		const allowed = [
			"localhost",
			"LOCALHOST",
			"::1",
			"[::1]",
			"127.0.0.1",
			"127.12.34.56",
			"10.0.0.1",
			"10.255.255.254",
			"172.16.0.1",
			"172.31.255.254",
			"192.168.0.1",
			"192.168.1.42",
			"macbook.local",
			"my-pc-01.home.local",
		];
		for (const host of allowed) {
			expect(isPrivateLanHostname(host), host).toBe(true);
		}
	});

	it("rejects public hosts, metadata/link-local, CGNAT, IPv4-mapped IPv6, and non-canonical IPv4", () => {
		const rejected = [
			"",
			"8.8.8.8",
			"1.1.1.1",
			"example.com",
			"www.naia.land",
			"169.254.169.254",
			"fe80::1",
			"[fe80::1]",
			"0.0.0.0",
			"100.64.0.1",
			"100.127.255.254",
			"172.15.255.255",
			"172.32.0.1",
			"224.0.0.1",
			"::ffff:127.0.0.1",
			"[::ffff:192.168.1.1]",
			"0177.0.0.1",
			"0x7f000001",
			"2130706433",
			"192.168.01.1",
			"256.168.1.1",
			".local",
			"-bad.local",
			"bad-.local",
			"localhost\n",
			"192.168.1.1 ",
		];
		for (const host of rejected) {
			expect(isPrivateLanHostname(host), host).toBe(false);
		}
	});
});

describe("validatePrivateLanBridgeUrl", () => {
	it("accepts valid http/https private LAN bridge URLs", () => {
		const valid = [
			"http://127.0.0.1:3940/health",
			"http://localhost:3940/v1/status",
			"http://[::1]:3940/health",
			"http://192.168.1.50:3940/v1/pair",
			"https://10.0.0.12:3940/v1/chat",
			"http://172.20.10.2:3940/health",
			"http://naia-desktop.local:3940/health",
		];
		for (const url of valid) {
			expect(validatePrivateLanBridgeUrl(url).toString()).toBe(url);
		}
	});

	it("rejects octal/hex/decimal integer IPv4 bypasses BEFORE URL canonicalization", () => {
		expect(() => validatePrivateLanBridgeUrl("http://0177.0.0.1:3940/")).toThrow();
		expect(() => validatePrivateLanBridgeUrl("http://0x7f000001:3940/")).toThrow();
		expect(() => validatePrivateLanBridgeUrl("http://2130706433:3940/")).toThrow();
		expect(() => validatePrivateLanBridgeUrl("http://0300.0250.0001.0001:3940/")).toThrow();
		expect(() => validatePrivateLanBridgeUrl("http://0xc0a80101:3940/")).toThrow();
	});

	it("rejects credentials, metadata IPs, public hosts, bad schemes, and control chars", () => {
		const bad = [
			"",
			"http://user:pass@192.168.1.10:3940/health",
			"http://user@127.0.0.1:3940/health",
			"http://169.254.169.254/latest/meta-data/",
			"http://[fe80::1]:3940/health",
			"http://0.0.0.0:3940/health",
			"http://100.64.0.1:3940/health",
			"http://[::ffff:127.0.0.1]:3940/health",
			"https://www.naia.land/app",
			"http://8.8.8.8:3940/health",
			"ftp://127.0.0.1:3940/file",
			"javascript:alert(1)",
			"http://127.0.0.1:3940/health\r\nX-Injected: 1",
		];
		for (const url of bad) {
			expect(() => validatePrivateLanBridgeUrl(url), url).toThrow();
		}
	});
});

describe("createPrivateLanFetch", () => {
	it("delegates to window.Capacitor.Plugins.NaiaLanBridge.request and reconstructs Response", async () => {
		const calls: LanBridgeRequestOptions[] = [];
		const plugin: NaiaLanBridgePlugin = {
			request: vi.fn(async (opts: LanBridgeRequestOptions) => {
				calls.push(opts);
				return {
					status: 200,
					headers: { "content-type": "application/json" },
					body: JSON.stringify({ ok: true }),
				};
			}),
		};
		const win: CapacitorWindowLike = {
			Capacitor: {
				Plugins: {
					NaiaLanBridge: plugin,
				},
			},
		};

		const lanFetch = createPrivateLanFetch({ win, timeoutMs: 5000 });
		const res = await lanFetch("http://192.168.1.42:3940/v1/chat", {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ ping: 1 }),
		});

		expect(calls).toEqual([
			{
				url: "http://192.168.1.42:3940/v1/chat",
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ ping: 1 }),
				timeoutMs: 5000,
			},
		]);
		expect(res.status).toBe(200);
		expect(res.headers.get("content-type")).toBe("application/json");
		expect(await res.json()).toEqual({ ok: true });
	});

	it("handles 204 No Content from native plugin cleanly", async () => {
		const plugin: NaiaLanBridgePlugin = {
			request: vi.fn(async () => ({
				status: 204,
				headers: {},
				body: "",
			})),
		};
		const lanFetch = createPrivateLanFetch({ plugin });
		const res = await lanFetch("http://10.0.0.5:3940/v1/ack", {
			method: "POST",
		});
		expect(res.status).toBe(204);
		expect(await res.text()).toBe("");
	});

	it("falls back to fetchImpl with redirect: 'error' when native plugin is absent", async () => {
		const fetchImpl = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) => {
			return new Response("ok", { status: 200 });
		}) as unknown as typeof fetch;

		const lanFetch = createPrivateLanFetch({
			fetchImpl,
			win: {},
		});

		const res = await lanFetch("http://192.168.1.20:3940/health", {
			method: "GET",
			redirect: "follow",
		});

		expect(res.status).toBe(200);
		expect(fetchImpl).toHaveBeenCalledWith(
			"http://192.168.1.20:3940/health",
			expect.objectContaining({
				method: "GET",
				redirect: "error",
			}),
		);
	});

	it("blocks disallowed URLs before invoking plugin or fallback fetch", async () => {
		const pluginRequest = vi.fn();
		const fetchImpl = vi.fn() as unknown as typeof fetch;
		const lanFetch = createPrivateLanFetch({
			plugin: { request: pluginRequest },
			fetchImpl,
		});

		await expect(
			lanFetch("http://169.254.169.254/latest/meta-data/"),
		).rejects.toThrow();
		await expect(lanFetch("http://0x7f000001:3940/health")).rejects.toThrow();
		await expect(lanFetch("https://www.naia.land/app")).rejects.toThrow();

		expect(pluginRequest).not.toHaveBeenCalled();
		expect(fetchImpl).not.toHaveBeenCalled();
	});

	it("preserves Request method, merged headers, and body in BOTH native plugin and fallback paths", async () => {
		const pluginCalls: LanBridgeRequestOptions[] = [];
		const plugin: NaiaLanBridgePlugin = {
			request: vi.fn(async (opts: LanBridgeRequestOptions) => {
				pluginCalls.push(opts);
				return { status: 200, headers: {}, body: "ok" };
			}),
		};

		const nativeLanFetch = createPrivateLanFetch({ plugin });

		// 1a. Native plugin path with Request and no init
		const req1 = new Request("http://192.168.1.50:3940/v1/chat", {
			method: "POST",
			headers: {
				"x-req": "from-request",
				"content-type": "application/json",
			},
			body: '{"hello":"lan"}',
		});
		await nativeLanFetch(req1);
		expect(pluginCalls[0]).toEqual({
			url: "http://192.168.1.50:3940/v1/chat",
			method: "POST",
			headers: {
				"x-req": "from-request",
				"content-type": "application/json",
			},
			body: '{"hello":"lan"}',
		});

		// 1b. Native plugin path with Request and overriding init.headers (preserving x-req from Request)
		const req2 = new Request("http://192.168.1.50:3940/v1/chat", {
			method: "POST",
			headers: {
				"x-req": "from-request",
				"content-type": "application/json",
			},
			body: '{"hello":"lan"}',
		});
		await nativeLanFetch(req2, {
			headers: {
				"x-override": "from-init",
				"content-type": "text/plain",
			},
		});
		expect(pluginCalls[1]).toEqual({
			url: "http://192.168.1.50:3940/v1/chat",
			method: "POST",
			headers: {
				"x-req": "from-request",
				"x-override": "from-init",
				"content-type": "text/plain",
			},
			body: '{"hello":"lan"}',
		});

		// 2a. Fallback fetch path with Request and no init
		const fallbackCalls: Array<{
			url: string;
			method?: string;
			headers: Record<string, string>;
			bodyText: string;
			redirect?: RequestRedirect;
		}> = [];
		const fetchImpl = vi.fn(
			async (input: RequestInfo | URL, init?: RequestInit) => {
				const h = new Headers(init?.headers);
				const headersRecord: Record<string, string> = {};
				h.forEach((v, k) => {
					headersRecord[k] = v;
				});
				const bodyText =
					init?.body instanceof ArrayBuffer
						? new TextDecoder().decode(init.body)
						: typeof init?.body === "string"
							? init.body
							: "";
				fallbackCalls.push({
					url: String(input),
					method: init?.method,
					headers: headersRecord,
					bodyText,
					redirect: init?.redirect,
				});
				return new Response("ok", { status: 200 });
			},
		) as unknown as typeof fetch;

		const fallbackLanFetch = createPrivateLanFetch({ fetchImpl, win: {} });
		const req3 = new Request("http://192.168.1.50:3940/v1/chat", {
			method: "POST",
			headers: {
				"x-req": "from-request",
				"content-type": "application/json",
			},
			body: '{"hello":"lan"}',
		});
		await fallbackLanFetch(req3);
		expect(fallbackCalls[0]).toEqual({
			url: "http://192.168.1.50:3940/v1/chat",
			method: "POST",
			headers: {
				"x-req": "from-request",
				"content-type": "application/json",
			},
			bodyText: '{"hello":"lan"}',
			redirect: "error",
		});

		// 2b. Fallback fetch path with Request and overriding init.headers
		const req4 = new Request("http://192.168.1.50:3940/v1/chat", {
			method: "POST",
			headers: {
				"x-req": "from-request",
				"content-type": "application/json",
			},
			body: '{"hello":"lan"}',
		});
		await fallbackLanFetch(req4, {
			headers: {
				"x-override": "from-init",
				"content-type": "text/plain",
			},
		});
		expect(fallbackCalls[1]).toEqual({
			url: "http://192.168.1.50:3940/v1/chat",
			method: "POST",
			headers: {
				"x-req": "from-request",
				"x-override": "from-init",
				"content-type": "text/plain",
			},
			bodyText: '{"hello":"lan"}',
			redirect: "error",
		});
	});
});

describe("createPrivateLanFetch real loopback HTTP behavior", () => {
	let server: http.Server;
	let port = 0;
	let baseUrl = "";
	const receivedEchoRequests: Array<{
		method?: string;
		headers: http.IncomingHttpHeaders;
		body: string;
	}> = [];
	let redirectSourceHits = 0;
	let redirectTargetHits = 0;

	beforeAll(async () => {
		server = http.createServer((req, res) => {
			if (req.url === "/v1/echo") {
				const chunks: Buffer[] = [];
				req.on("data", (chunk: Buffer) => {
					chunks.push(chunk);
				});
				req.on("end", () => {
					const body = Buffer.concat(chunks).toString("utf8");
					receivedEchoRequests.push({
						method: req.method,
						headers: req.headers,
						body,
					});
					res.writeHead(200, { "content-type": "application/json" });
					res.end(
						JSON.stringify({
							ok: true,
							method: req.method,
							header: req.headers["x-naia-test"],
							body,
						}),
					);
				});
				return;
			}
			if (req.url === "/redirect") {
				redirectSourceHits += 1;
				res.writeHead(302, {
					location: `http://127.0.0.1:${port}/redirect-target`,
				});
				res.end();
				return;
			}
			if (req.url === "/redirect-target") {
				redirectTargetHits += 1;
				res.writeHead(200, { "content-type": "application/json" });
				res.end(JSON.stringify({ reached: true }));
				return;
			}
			res.writeHead(404);
			res.end("not found");
		});

		await new Promise<void>((resolve, reject) => {
			server.once("error", reject);
			server.listen(0, "127.0.0.1", () => {
				const addr = server.address() as AddressInfo;
				port = addr.port;
				baseUrl = `http://127.0.0.1:${port}`;
				resolve();
			});
		});
	});

	afterAll(async () => {
		await new Promise<void>((resolve, reject) => {
			server.close((err) => (err ? reject(err) : resolve()));
		});
	});

	it("sends a real POST Request with headers and body to loopback server and parses JSON 200 response", async () => {
		const lanFetch = createPrivateLanFetch({ win: {} });
		const req = new Request(`${baseUrl}/v1/echo`, {
			method: "POST",
			headers: {
				"x-naia-test": "lan-ok",
				"content-type": "application/json",
			},
			body: '{"ping":1}',
		});

		const res = await lanFetch(req);
		expect(res.status).toBe(200);
		expect(await res.json()).toEqual({
			ok: true,
			method: "POST",
			header: "lan-ok",
			body: '{"ping":1}',
		});

		expect(receivedEchoRequests).toHaveLength(1);
		expect(receivedEchoRequests[0]?.method).toBe("POST");
		expect(receivedEchoRequests[0]?.headers["x-naia-test"]).toBe("lan-ok");
		expect(receivedEchoRequests[0]?.body).toBe('{"ping":1}');
	});

	it("rejects real HTTP 302 redirects fail-closed without following a reachable Location", async () => {
		const lanFetch = createPrivateLanFetch({ win: {} });
		redirectSourceHits = 0;
		redirectTargetHits = 0;

		await expect(
			lanFetch(`http://127.0.0.1:${port}/redirect`, { redirect: "follow" }),
		).rejects.toThrow();

		expect(redirectSourceHits).toBe(1);
		expect(redirectTargetHits).toBe(0);
	});

	it("blocks non-LAN targets before issuing any network request", async () => {
		const lanFetch = createPrivateLanFetch({ win: {} });

		await expect(lanFetch("https://example.com/v1/echo")).rejects.toThrow();
		await expect(
			lanFetch("http://169.254.169.254/latest/meta-data/"),
		).rejects.toThrow();
	});
});
