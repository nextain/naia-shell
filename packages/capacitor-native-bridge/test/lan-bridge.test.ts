import fs from "node:fs";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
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

describe("NaiaLanBridgePlugin.swift native streaming & CAPBridgedPlugin contract", () => {
	it("implements CAPBridgedPlugin and enforces incremental 8 MiB streaming cap via URLSessionDataDelegate", () => {
		const swiftPath = path.resolve(
			import.meta.dirname,
			"../native/ios/NaiaLanBridgePlugin.swift",
		);
		const src = fs.readFileSync(swiftPath, "utf8");

		// CAPBridgedPlugin conformance
		expect(src).toContain("CAPBridgedPlugin");
		expect(src).toContain('public let identifier = "NaiaLanBridgePlugin"');
		expect(src).toContain('public let jsName = "NaiaLanBridge"');
		expect(src).toContain('CAPPluginMethod(name: "request"');

		// Incremental streaming 8 MiB cap via URLSessionDataDelegate
		expect(src).toContain("URLSessionDataDelegate");
		expect(src).toContain("willPerformHTTPRedirection");
		expect(src).toContain("expectedContentLength");
		expect(src).toContain("didReceive data: Data");
		expect(src).toContain("dataTask.cancel()");
		expect(src).toContain("didCompleteWithError");
		// Must not use buffered completion-handler dataTask
		expect(src).not.toMatch(/session\.dataTask\(with:\s*req\)\s*\{/);
	});
});

describe("NaiaLanBridgePlugin.java pure-Java Android contract", () => {
	it("implements pure-Java Capacitor plugin with private-LAN allowlist, no redirects, executor cleanup, and 8 MiB streaming cap", () => {
		const javaPath = path.resolve(
			import.meta.dirname,
			"../native/android/NaiaLanBridgePlugin.java",
		);
		const src = fs.readFileSync(javaPath, "utf8");

		expect(src).toContain("package land.naia.capacitor.lan;");
		expect(src).toContain('@CapacitorPlugin(name = "NaiaLanBridge")');
		expect(src).toContain("public class NaiaLanBridgePlugin extends Plugin");
		expect(src).toContain("@PluginMethod");
		expect(src).toContain("public void request(PluginCall call)");
		expect(src).toContain("setInstanceFollowRedirects(false)");
		expect(src).toContain("ExecutorService");
		expect(src).toContain("handleOnDestroy()");
		expect(src).toContain("executor.shutdownNow()");
		expect(src).toContain("8 * 1024 * 1024");
		expect(src).toContain("getContentLengthLong()");
		expect(src).toContain("total > MAX_RESPONSE_BYTES");
		expect(src).toContain("extractRawAuthorityHost");
		expect(src).toContain("isPrivateLanHostname");
		expect(src).toContain("validatePrivateLanUrl");
	});
});
