import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { type BridgeServerHandle, createBridgeServer } from "../src/server.js";
import { localWebFetch, localWebSearch } from "../src/web-tools.js";

const SAMPLE_DDG_HTML = `<!DOCTYPE html>
<html>
<head><title>DuckDuckGo</title></head>
<body>
  <div class="results">
    <div class="result results_links results_links_deep web-result">
      <div class="links_main links_deep result__body">
        <h2 class="result__title">
          <a rel="nofollow" class="result__a" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fexample.com%2Fdocs%3Fa%3D1%26b%3D2&amp;rut=abc">Example &amp; <b>Docs</b></a>
        </h2>
        <a class="result__snippet" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fexample.com%2Fdocs">Official <b>example</b> documentation &amp; guides.</a>
      </div>
    </div>
    <div class="result results_links results_links_deep web-result">
      <div class="links_main links_deep result__body">
        <h2 class="result__title">
          <a rel="nofollow" class="result__a" href="https://developer.mozilla.org/en-US/docs/Web">MDN Web Docs</a>
        </h2>
        <div class="result__snippet">Resources for developers, by developers.</div>
      </div>
    </div>
    <div class="result results_links results_links_deep web-result">
      <div class="links_main links_deep result__body">
        <h2 class="result__title">
          <a rel="nofollow" class="result__a" href="https://nodejs.org/api/">Node.js API</a>
        </h2>
        <a class="result__snippet" href="https://nodejs.org/api/">Node.js reference documentation.</a>
      </div>
    </div>
  </div>
</body>
</html>`;

async function pairAndGetToken(port: number, pairingCode: string): Promise<string> {
	const res = await fetch(`http://127.0.0.1:${port}/v1/pair/exchange`, {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify({ code: pairingCode }),
	});
	expect(res.status).toBe(200);
	const data = (await res.json()) as { token: string };
	return data.token;
}

describe("localWebSearch", () => {
	it("parses DuckDuckGo HTML results, decodes uddg redirect URLs, and clamps limit", async () => {
		const requestedUrls: string[] = [];
		const mockFetch: typeof fetch = async (input) => {
			requestedUrls.push(String(input));
			return new Response(SAMPLE_DDG_HTML, {
				status: 200,
				headers: { "Content-Type": "text/html; charset=utf-8" },
			});
		};

		const res = await localWebSearch("naia local bridge", {
			limit: 2,
			fetchImpl: mockFetch,
		});

		expect(requestedUrls).toEqual([
			"https://html.duckduckgo.com/html/?q=naia%20local%20bridge",
		]);
		expect(res.source).toBe("local-bridge:ddg");
		expect(res.results).toHaveLength(2);
		expect(res.results[0]).toEqual({
			title: "Example & Docs",
			url: "https://example.com/docs?a=1&b=2",
			snippet: "Official example documentation & guides.",
		});
		expect(res.results[1]).toEqual({
			title: "MDN Web Docs",
			url: "https://developer.mozilla.org/en-US/docs/Web",
			snippet: "Resources for developers, by developers.",
		});
	});

	it("rejects empty queries and enforces timeout", async () => {
		await expect(localWebSearch("   ")).rejects.toThrow();

		const hangingFetch: typeof fetch = (_input, init) =>
			new Promise((_resolve, reject) => {
				init?.signal?.addEventListener("abort", () => {
					reject(new DOMException("Aborted", "AbortError"));
				});
			});

		await expect(
			localWebSearch("timeout test", { fetchImpl: hangingFetch, timeoutMs: 30 }),
		).rejects.toThrow(/timeout/i);
	});
});

describe("localWebFetch", () => {
	const publicLookup = async () => ["93.184.216.34"];

	it("extracts title and normalized plain text while stripping script/style/noscript and enforcing maxChars", async () => {
		const html = `<!doctype html>
<html>
<head>
  <title>Hello &amp; World</title>
  <style>body { color: red; }</style>
  <script>window.secret = "do-not-leak";</script>
</head>
<body>
  <noscript>Enable JS</noscript>
  <h1>Welcome</h1>
  <p>This is <b>plain</b> text content for testing truncation.</p>
</body>
</html>`;

		const mockFetch: typeof fetch = async () =>
			new Response(html, {
				status: 200,
				headers: { "Content-Type": "text/html; charset=utf-8" },
			});

		const full = await localWebFetch("https://example.com/page", {
			fetchImpl: mockFetch,
			lookupImpl: publicLookup,
		});
		expect(full.title).toBe("Hello & World");
		expect(full.text).toContain("Welcome");
		expect(full.text).toContain("This is plain text content for testing truncation.");
		expect(full.text).not.toContain("do-not-leak");
		expect(full.text).not.toContain("color: red");
		expect(full.text).not.toContain("Enable JS");
		expect(full.truncated).toBe(false);

		const truncated = await localWebFetch("https://example.com/page", {
			maxChars: 15,
			fetchImpl: mockFetch,
			lookupImpl: publicLookup,
		});
		expect(truncated.text.length).toBeLessThanOrEqual(15);
		expect(truncated.truncated).toBe(true);
	});

	it("blocks non-http(s) schemes and SSRF targets (literal IPs, localhost, DNS-resolved private/metadata IPs, and redirect to loopback)", async () => {
		let fetchCalled = 0;
		const neverFetch: typeof fetch = async () => {
			fetchCalled++;
			return new Response("should not happen", { status: 200 });
		};

		// Non-http(s) schemes
		await expect(
			localWebFetch("file:///etc/passwd", { fetchImpl: neverFetch, lookupImpl: publicLookup }),
		).rejects.toThrow();
		await expect(
			localWebFetch("javascript:alert(1)", { fetchImpl: neverFetch, lookupImpl: publicLookup }),
		).rejects.toThrow();
		await expect(
			localWebFetch("data:text/html,hi", { fetchImpl: neverFetch, lookupImpl: publicLookup }),
		).rejects.toThrow();

		// Literal blocked hosts & IPs
		for (const blockedUrl of [
			"http://localhost/admin",
			"http://127.0.0.1/secret",
			"http://[::1]/secret",
			"http://0.0.0.0/",
			"http://169.254.169.254/latest/meta-data/",
			"http://10.0.0.1/internal",
			"http://172.16.0.5/internal",
			"http://192.168.1.1/router",
			"http://[fc00::1]/ula",
			"http://[fe80::1]/link-local",
		]) {
			await expect(
				localWebFetch(blockedUrl, { fetchImpl: neverFetch, lookupImpl: publicLookup }),
			).rejects.toThrow();
		}

		// DNS rebinding / hostname resolving to metadata or private IP
		await expect(
			localWebFetch("https://rebind.example.com/", {
				fetchImpl: neverFetch,
				lookupImpl: async () => ["169.254.169.254"],
			}),
		).rejects.toThrow();
		await expect(
			localWebFetch("https://private.example.com/", {
				fetchImpl: neverFetch,
				lookupImpl: async () => ["10.0.0.42"],
			}),
		).rejects.toThrow();

		expect(fetchCalled).toBe(0);

		// Redirect from public URL to loopback must be blocked before following
		const redirectTargets: string[] = [];
		const redirectFetch: typeof fetch = async (input) => {
			redirectTargets.push(String(input));
			return new Response(null, {
				status: 302,
				headers: { Location: "http://127.0.0.1:3940/v1/health" },
			});
		};

		await expect(
			localWebFetch("https://example.com/start", {
				fetchImpl: redirectFetch,
				lookupImpl: publicLookup,
			}),
		).rejects.toThrow();
		expect(redirectTargets).toEqual(["https://example.com/start"]);
	});

	it("follows up to 3 safe redirects and rejects a 4th hop", async () => {
		let hops = 0;
		const hopFetch: typeof fetch = async (input) => {
			hops++;
			const url = String(input);
			if (url.endsWith("/hop0")) {
				return new Response(null, { status: 302, headers: { Location: "https://example.com/hop1" } });
			}
			if (url.endsWith("/hop1")) {
				return new Response(null, { status: 302, headers: { Location: "https://example.com/hop2" } });
			}
			if (url.endsWith("/hop2")) {
				return new Response(null, { status: 302, headers: { Location: "https://example.com/hop3" } });
			}
			if (url.endsWith("/hop3")) {
				return new Response("<title>Done</title><p>Reached</p>", {
					status: 200,
					headers: { "Content-Type": "text/html" },
				});
			}
			return new Response(null, { status: 302, headers: { Location: "https://example.com/loop" } });
		};

		const ok = await localWebFetch("https://example.com/hop0", {
			fetchImpl: hopFetch,
			lookupImpl: publicLookup,
		});
		expect(hops).toBe(4);
		expect(ok.finalUrl).toBe("https://example.com/hop3");
		expect(ok.title).toBe("Done");

		await expect(
			localWebFetch("https://example.com/loop", {
				fetchImpl: hopFetch,
				lookupImpl: publicLookup,
			}),
		).rejects.toThrow(/redirect/i);
	});
});

describe("Bridge HTTP server web endpoints & /v1/health capabilities", () => {
	let stateDir: string;
	let handle: BridgeServerHandle | null = null;

	beforeEach(async () => {
		stateDir = await fs.mkdtemp(path.join(os.tmpdir(), "naia-bridge-web-"));
	});

	afterEach(async () => {
		if (handle) {
			await handle.close();
			handle = null;
		}
		await fs.rm(stateDir, { recursive: true, force: true });
	});

	it("exposes capabilities on GET /v1/health and enforces Bearer auth, validation, and unknown-field rejection on /v1/web/search & /v1/web/fetch", async () => {
		const mockWebFetch: typeof fetch = async (input) => {
			const url = String(input);
			if (url.startsWith("https://html.duckduckgo.com/html/")) {
				return new Response(SAMPLE_DDG_HTML, {
					status: 200,
					headers: { "Content-Type": "text/html; charset=utf-8" },
				});
			}
			return new Response("<title>Fetched Page</title><p>Hello from local PC</p>", {
				status: 200,
				headers: { "Content-Type": "text/html; charset=utf-8" },
			});
		};

		handle = await createBridgeServer({
			host: "127.0.0.1",
			port: 0,
			stateDir,
			workspaceAllow: [stateDir],
			webFetchImpl: mockWebFetch,
			dnsLookupImpl: async () => ["93.184.216.34"],
		});

		// GET /v1/health exposes capabilities while keeping existing health fields intact
		const healthRes = await fetch(`http://127.0.0.1:${handle.port}/v1/health`);
		expect(healthRes.status).toBe(200);
		const healthJson = (await healthRes.json()) as {
			ok: boolean;
			version: string;
			adapters: unknown[];
			capabilities: string[];
		};
		expect(healthJson.ok).toBe(true);
		expect(typeof healthJson.version).toBe("string");
		expect(Array.isArray(healthJson.adapters)).toBe(true);
		expect(healthJson.capabilities).toEqual(
			expect.arrayContaining(["web_search", "web_fetch", "workspace_fs"]),
		);

		// Unauthenticated POST /v1/web/search & /v1/web/fetch -> 401
		const unauthSearch = await fetch(`http://127.0.0.1:${handle.port}/v1/web/search`, {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ query: "test" }),
		});
		expect(unauthSearch.status).toBe(401);

		const unauthFetch = await fetch(`http://127.0.0.1:${handle.port}/v1/web/fetch`, {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ url: "https://example.com" }),
		});
		expect(unauthFetch.status).toBe(401);

		const token = await pairAndGetToken(handle.port, handle.pairingCode);

		// Authenticated POST /v1/web/search -> 200
		const searchRes = await fetch(`http://127.0.0.1:${handle.port}/v1/web/search`, {
			method: "POST",
			headers: {
				Authorization: `Bearer ${token}`,
				"Content-Type": "application/json",
			},
			body: JSON.stringify({ query: "test query", limit: 2 }),
		});
		expect(searchRes.status).toBe(200);
		const searchJson = (await searchRes.json()) as {
			source: string;
			results: Array<{ title: string; url: string; snippet: string }>;
		};
		expect(searchJson.source).toBe("local-bridge:ddg");
		expect(searchJson.results).toHaveLength(2);
		expect(searchJson.results[0].url).toBe("https://example.com/docs?a=1&b=2");

		// Authenticated POST /v1/web/search empty query -> 400
		const emptySearch = await fetch(`http://127.0.0.1:${handle.port}/v1/web/search`, {
			method: "POST",
			headers: {
				Authorization: `Bearer ${token}`,
				"Content-Type": "application/json",
			},
			body: JSON.stringify({ query: "   " }),
		});
		expect(emptySearch.status).toBe(400);

		// Unknown field and disallowed field (bin/env) -> 400
		const unknownSearch = await fetch(`http://127.0.0.1:${handle.port}/v1/web/search`, {
			method: "POST",
			headers: {
				Authorization: `Bearer ${token}`,
				"Content-Type": "application/json",
			},
			body: JSON.stringify({ query: "ok", extraField: true }),
		});
		expect(unknownSearch.status).toBe(400);

		const disallowedSearch = await fetch(`http://127.0.0.1:${handle.port}/v1/web/search`, {
			method: "POST",
			headers: {
				Authorization: `Bearer ${token}`,
				"Content-Type": "application/json",
			},
			body: JSON.stringify({ query: "ok", env: { PATH: "/tmp" } }),
		});
		expect(disallowedSearch.status).toBe(400);

		// Authenticated POST /v1/web/fetch -> 200
		const fetchRes = await fetch(`http://127.0.0.1:${handle.port}/v1/web/fetch`, {
			method: "POST",
			headers: {
				Authorization: `Bearer ${token}`,
				"Content-Type": "application/json",
			},
			body: JSON.stringify({ url: "https://example.com/article", maxChars: 1000 }),
		});
		expect(fetchRes.status).toBe(200);
		const fetchJson = (await fetchRes.json()) as {
			title: string;
			text: string;
			status: number;
		};
		expect(fetchJson.status).toBe(200);
		expect(fetchJson.title).toBe("Fetched Page");
		expect(fetchJson.text).toContain("Hello from local PC");

		// Authenticated POST /v1/web/fetch SSRF blocked -> 400
		const ssrfFetch = await fetch(`http://127.0.0.1:${handle.port}/v1/web/fetch`, {
			method: "POST",
			headers: {
				Authorization: `Bearer ${token}`,
				"Content-Type": "application/json",
			},
			body: JSON.stringify({ url: "http://169.254.169.254/latest/meta-data/" }),
		});
		expect(ssrfFetch.status).toBe(400);

		// Unknown field on /v1/web/fetch -> 400
		const unknownFetch = await fetch(`http://127.0.0.1:${handle.port}/v1/web/fetch`, {
			method: "POST",
			headers: {
				Authorization: `Bearer ${token}`,
				"Content-Type": "application/json",
			},
			body: JSON.stringify({ url: "https://example.com", unknownOpt: 123 }),
		});
		expect(unknownFetch.status).toBe(400);
	});
});
