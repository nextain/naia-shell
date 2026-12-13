import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { AxStore } from "../src/ax-store.js";
import { KbStore } from "../src/kb-store.js";
import { MemoryStore } from "../src/memory-store.js";
import { McpProtocolServer } from "../src/protocol.js";

/**
 * Item 3 regression: the visible-browser tool (`browser_open`) must be
 * registered only when the bridge runs with --allow-browser, must go through
 * the bridge approval card before driving the browser, must refuse when the
 * flag is off, and must return an honest error (not a silent bypass) when no
 * visible browser is reachable (headless servers).
 */

const tempDirs: string[] = [];
async function makeTempDir(): Promise<string> {
	const dir = await fs.mkdtemp(path.join(os.tmpdir(), "naia-mcp-browser-"));
	tempDirs.push(dir);
	return dir;
}
afterEach(async () => {
	while (tempDirs.length > 0) {
		const dir = tempDirs.pop();
		if (dir) await fs.rm(dir, { recursive: true, force: true });
	}
});

async function makeServer(deps?: {
	allowBrowser?: boolean;
	fetchImpl?: typeof fetch;
	env?: NodeJS.ProcessEnv;
	lookupImpl?: (hostname: string) => Promise<Array<{ address: string }>>;
}) {
	const root = await makeTempDir();
	const memoryStore = await MemoryStore.create({ stateDir: root });
	const kbStore = new KbStore({ workspaceAllow: [] });
	const axStore = await AxStore.create({ stateDir: root });
	return new McpProtocolServer({
		memoryStore,
		kbStore,
		axStore,
		browser: {
			allowBrowser: deps?.allowBrowser ?? false,
			fetchImpl: deps?.fetchImpl,
			env: deps?.env,
			lookupImpl: deps?.lookupImpl,
		},
	});
}

async function listToolNames(server: McpProtocolServer): Promise<string[]> {
	const res = await server.handleMessage({
		jsonrpc: "2.0",
		id: 1,
		method: "tools/list",
		params: {},
	});
	const tools = (res?.result as { tools?: Array<{ name: string }> })?.tools ?? [];
	return tools.map((t) => t.name).sort();
}

/** Deterministic public-IP DNS stub: keeps hostname tests hermetic/offline. */
const publicLookup = async () => [{ address: "93.184.215.14" }];

async function callTool(
	server: McpProtocolServer,
	name: string,
	args: Record<string, unknown>,
) {
	const res = await server.handleMessage({
		jsonrpc: "2.0",
		id: 2,
		method: "tools/call",
		params: { name, arguments: args },
	});
	return res?.result as {
		content: Array<{ type: string; text: string }>;
		isError: boolean;
	};
}

describe("naia-mcp browser_open gate (item 3)", () => {
	it("tools/list omits browser_open when --allow-browser is off (default)", async () => {
		const server = await makeServer();
		expect(await listToolNames(server)).not.toContain("browser_open");
	});

	it("tools/list registers browser_open when --allow-browser is on", async () => {
		const server = await makeServer({ allowBrowser: true });
		const names = await listToolNames(server);
		expect(names).toContain("browser_open");
	});

	it("tools/call browser_open is refused when the flag is off (negative case)", async () => {
		const server = await makeServer();
		const result = await callTool(server, "browser_open", {
			url: "https://example.com",
		});
		expect(result.isError).toBe(true);
		expect(result.content[0]?.text ?? "").toContain("--allow-browser");
	});

	it("rejects non-http(s) URLs without touching the network", async () => {
		let fetched = 0;
		const server = await makeServer({
			allowBrowser: true,
			fetchImpl: (async () => {
				fetched += 1;
				throw new Error("must not fetch");
			}) as unknown as typeof fetch,
			env: { NAIA_BRIDGE_URL: "http://127.0.0.1:9", NAIA_PERMISSION_TOKEN: "t" },
		});
		const result = await callTool(server, "browser_open", {
			url: "file:///etc/passwd",
		});
		expect(result.isError).toBe(true);
		expect(fetched).toBe(0);
	});

	it("approval granted -> opens the URL in the visible browser via CDP", async () => {
		const calls: string[] = [];
		const fetchImpl = (async (url: unknown, init?: { method?: string }) => {
			calls.push(`${init?.method ?? "GET"} ${String(url)}`);
			const u = String(url);
			if (u.endsWith("/v1/internal/claude-permission/request")) {
				return {
					ok: true,
					status: 200,
					json: async () => ({ approvalId: "appr_test1", approvalCode: "APPROVE-AAAAAAAA" }),
				};
			}
			if (u.includes("/v1/internal/claude-permission/status")) {
				return { ok: true, status: 200, json: async () => ({ status: "approved" }) };
			}
			if (u.includes("/json/new")) {
				return { ok: true, status: 200, json: async () => ({ id: "target-1" }) };
			}
			throw new Error(`unexpected fetch ${u}`);
		}) as unknown as typeof fetch;
		const server = await makeServer({
			allowBrowser: true,
			fetchImpl,
			env: {
				NAIA_BRIDGE_URL: "http://127.0.0.1:3963",
				NAIA_PERMISSION_TOKEN: "perm-test",
				NAIA_BRIDGE_CDP_URL: "http://127.0.0.1:9222",
			},
			lookupImpl: publicLookup,
		});
		const result = await callTool(server, "browser_open", {
			url: "https://example.com",
		});
		expect(result.isError).toBe(false);
		expect(result.content[0]?.text ?? "").toContain("https://example.com");
		expect(calls.some((c) => c.includes("/json/new"))).toBe(true);
	});

	it("approval denied -> honest denial, browser is not driven", async () => {
		const calls: string[] = [];
		const fetchImpl = (async (url: unknown, init?: { method?: string }) => {
			calls.push(`${init?.method ?? "GET"} ${String(url)}`);
			const u = String(url);
			if (u.endsWith("/v1/internal/claude-permission/request")) {
				return {
					status: 200,
					json: async () => ({ approvalId: "appr_test2", approvalCode: "APPROVE-BBBBBBBB" }),
				};
			}
			if (u.includes("/v1/internal/claude-permission/status")) {
				return { status: 200, json: async () => ({ status: "denied" }) };
			}
			throw new Error(`browser must not be driven: ${u}`);
		}) as unknown as typeof fetch;
		const server = await makeServer({
			allowBrowser: true,
			fetchImpl,
			env: { NAIA_BRIDGE_URL: "http://127.0.0.1:3963", NAIA_PERMISSION_TOKEN: "perm-test" },
			lookupImpl: publicLookup,
		});
		const result = await callTool(server, "browser_open", {
			url: "https://example.com",
		});
		expect(result.isError).toBe(true);
		expect(calls.some((c) => c.includes("/json/new"))).toBe(false);
	});

	it("unreachable visible browser -> honest error, no silent headless fallback", async () => {
		const fetchImpl = (async (url: unknown) => {
			const u = String(url);
			if (u.endsWith("/v1/internal/claude-permission/request")) {
				return {
					status: 200,
					json: async () => ({ approvalId: "appr_test3", approvalCode: "APPROVE-CCCCCCCC" }),
				};
			}
			if (u.includes("/v1/internal/claude-permission/status")) {
				return { status: 200, json: async () => ({ status: "approved" }) };
			}
			throw new Error("connect ECONNREFUSED 127.0.0.1:9222");
		}) as unknown as typeof fetch;
		const server = await makeServer({
			allowBrowser: true,
			fetchImpl,
			env: {
				NAIA_BRIDGE_URL: "http://127.0.0.1:3963",
				NAIA_PERMISSION_TOKEN: "perm-test",
				NAIA_BRIDGE_CDP_URL: "http://127.0.0.1:9222",
			},
			lookupImpl: publicLookup,
		});
		const result = await callTool(server, "browser_open", {
			url: "https://example.com",
		});
		expect(result.isError).toBe(true);
		const text = result.content[0]?.text ?? "";
		expect(text).toMatch(/연결|connect|브라우저/i);
	});

	it("missing bridge approval channel fails closed (no blind CDP drive)", async () => {
		let fetched = 0;
		const server = await makeServer({
			allowBrowser: true,
			fetchImpl: (async () => {
				fetched += 1;
				return { status: 200, json: async () => ({}) };
			}) as unknown as typeof fetch,
			env: {},
			lookupImpl: publicLookup,
		});
		const result = await callTool(server, "browser_open", {
			url: "https://example.com",
		});
		expect(result.isError).toBe(true);
		expect(fetched).toBe(0);
	});
});

describe("browser_open SSRF + CDP format hardening (review #1 [구조])", () => {

	it("blocks cloud metadata IP before any approval request or CDP drive", async () => {
		let fetched = 0;
		const server = await makeServer({
			allowBrowser: true,
			fetchImpl: (async () => {
				fetched += 1;
				throw new Error("must not fetch");
			}) as unknown as typeof fetch,
			env: { NAIA_BRIDGE_URL: "http://127.0.0.1:9", NAIA_PERMISSION_TOKEN: "t" },
			lookupImpl: publicLookup,
		});
		const result = await callTool(server, "browser_open", {
			url: "http://169.254.169.254/latest/meta-data",
		});
		expect(result.isError).toBe(true);
		expect(fetched).toBe(0);
	});

	it("blocks loopback navigation URL by default", async () => {
		let fetched = 0;
		const server = await makeServer({
			allowBrowser: true,
			fetchImpl: (async () => {
				fetched += 1;
				throw new Error("must not fetch");
			}) as unknown as typeof fetch,
			env: { NAIA_BRIDGE_URL: "http://127.0.0.1:9", NAIA_PERMISSION_TOKEN: "t" },
			lookupImpl: publicLookup,
		});
		const result = await callTool(server, "browser_open", {
			url: "http://127.0.0.1:9999/secret",
		});
		expect(result.isError).toBe(true);
		expect(fetched).toBe(0);
	});

	it("blocks hex-form IPv4-mapped metadata IP before any approval request", async () => {
		let fetched = 0;
		const server = await makeServer({
			allowBrowser: true,
			fetchImpl: (async () => {
				fetched += 1;
				throw new Error("must not fetch");
			}) as unknown as typeof fetch,
			env: { NAIA_BRIDGE_URL: "http://127.0.0.1:9", NAIA_PERMISSION_TOKEN: "t" },
			lookupImpl: publicLookup,
		});
		const result = await callTool(server, "browser_open", {
			url: "http://[::ffff:169.254.169.254]/",
		});
		expect(result.isError).toBe(true);
		expect(fetched).toBe(0);
	});

	it("blocks hex-form IPv4-mapped loopback IP before any approval request", async () => {
		let fetched = 0;
		const server = await makeServer({
			allowBrowser: true,
			fetchImpl: (async () => {
				fetched += 1;
				throw new Error("must not fetch");
			}) as unknown as typeof fetch,
			env: { NAIA_BRIDGE_URL: "http://127.0.0.1:9", NAIA_PERMISSION_TOKEN: "t" },
			lookupImpl: publicLookup,
		});
		const result = await callTool(server, "browser_open", {
			url: "http://[::ffff:127.0.0.1]/",
		});
		expect(result.isError).toBe(true);
		expect(fetched).toBe(0);
	});

	it("blocks expanded non-canonical IPv6 loopback from DNS before any approval request", async () => {
		let fetched = 0;
		const server = await makeServer({
			allowBrowser: true,
			fetchImpl: (async () => {
				fetched += 1;
				throw new Error("must not fetch");
			}) as unknown as typeof fetch,
			env: { NAIA_BRIDGE_URL: "http://127.0.0.1:9", NAIA_PERMISSION_TOKEN: "t" },
			lookupImpl: async () => [{ address: "0:0:0:0:0:0:0:1" }],
		});
		const result = await callTool(server, "browser_open", {
			url: "https://example.com",
		});
		expect(result.isError).toBe(true);
		expect(fetched).toBe(0);
	});

	it("drives CDP with the raw-URL query format (no url= parameter)", async () => {
		const calls: string[] = [];
		const fetchImpl = (async (url: unknown, init?: { method?: string }) => {
			calls.push(`${init?.method ?? "GET"} ${String(url)}`);
			const u = String(url);
			if (u.endsWith("/v1/internal/claude-permission/request")) {
				return {
					ok: true,
					status: 200,
					json: async () => ({ approvalId: "appr_ssrf1", approvalCode: "APPROVE-SSSSSSSS" }),
				};
			}
			if (u.includes("/v1/internal/claude-permission/status")) {
				return { ok: true, status: 200, json: async () => ({ status: "approved" }) };
			}
			if (u.includes("/json/new")) {
				return { ok: true, status: 200, json: async () => ({ id: "target-1" }) };
			}
			throw new Error(`unexpected fetch ${u}`);
		}) as unknown as typeof fetch;
		const server = await makeServer({
			allowBrowser: true,
			fetchImpl,
			env: {
				NAIA_BRIDGE_URL: "http://127.0.0.1:3963",
				NAIA_PERMISSION_TOKEN: "perm-test",
				NAIA_BRIDGE_CDP_URL: "http://127.0.0.1:9222",
			},
			lookupImpl: publicLookup,
		});
		const result = await callTool(server, "browser_open", {
			url: "https://example.com",
		});
		expect(result.isError).toBe(false);
		const cdpCall = calls.find((c) => c.includes("/json/new"));
		expect(cdpCall).toBeDefined();
		expect(cdpCall ?? "").not.toContain("url=");
		expect(cdpCall ?? "").toContain("/json/new?https://example.com/");
	});
});
