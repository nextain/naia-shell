import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AppDescriptor } from "../../app-registry";
import type { PlatformAppStoreAdapter } from "../../app-store-adapter";
import { LAB_GATEWAY_URL } from "../../config";
import { buildVivariCodexDeveloperInstructions } from "../vivari-adk-skills";
import { createVivariWorkspaceHandler } from "../vivari-workspace-rpc";
import { createMemoryWebFs, setWebFsForTests } from "../web-fs";

const ALL_WORKSPACE_OPERATIONS = [
	"list",
	"read",
	"write",
	"skill_list",
	"skill_read",
	"ax_tool",
	"app_tool",
	"appstore_tool",
	"submit_bug_report",
	"memory_list",
	"memory_save",
	"memory_search",
	"memory_delete",
	"kb_sources",
	"kb_compile",
	"kb_search",
	"system_info",
	"web_search",
	"web_fetch",
	"terminal_exec",
] as const;

type WorkspaceOperationName = (typeof ALL_WORKSPACE_OPERATIONS)[number];

function createMemoryStorage(): Storage {
	const store = new Map<string, string>();
	return {
		get length() {
			return store.size;
		},
		clear() {
			store.clear();
		},
		getItem(key: string) {
			return store.has(key) ? (store.get(key) ?? null) : null;
		},
		key(index: number) {
			return [...store.keys()][index] ?? null;
		},
		removeItem(key: string) {
			store.delete(key);
		},
		setItem(key: string, value: string) {
			store.set(key, String(value));
		},
	};
}

describe("vivari-workspace-rpc full 19-tool regression matrix (1577523608430055538)", () => {
	let fs: ReturnType<typeof createMemoryWebFs>;

	beforeEach(async () => {
		vi.stubGlobal("BroadcastChannel", undefined);
		vi.stubGlobal("localStorage", createMemoryStorage());
		fs = createMemoryWebFs();
		setWebFsForTests(fs);

		await fs.writeBytes("naia-adk/AGENTS.md", "# Test AGENTS\n");
		await fs.writeBytes(
			"naia-adk/work/docs/seed.md",
			"# Seed Document\nRegression matrix seed content for KB and read tests.\n",
		);
		await fs.writeBytes(
			"naia-adk/.agents/skills/demo-skill/SKILL.md",
			"---\nname: demo-skill\ndescription: Demo regression skill\n---\n# Demo Skill\n",
		);
	});

	afterEach(() => {
		localStorage.clear();
		setWebFsForTests(null);
		vi.unstubAllGlobals();
	});

	it("executes all 17 workspace RPC operations and verifies every return contract", async () => {
		const mockFetch = vi.fn(async () => ({
			ok: true,
			status: 200,
			json: async () => ({
				results: [
					{
						title: "Solar Pro 4 Search",
						url: "https://example.test/solar-pro4",
						snippet: "Live gateway search result",
					},
				],
			}),
		})) as unknown as typeof fetch;

		const demoApp: AppDescriptor = {
			id: "regression-demo-app",
			name: "Regression Demo App",
			icon: "Wrench",
			source: "code",
			center: () => null,
			tools: [
				{
					name: "demo_ping",
					description: "Ping tool",
					tier: 1,
					parameters: {
						type: "object",
						properties: { message: { type: "string" } },
						required: ["message"],
					},
				},
			],
		};

		const mockStoreAdapter = {
			listCatalog: vi.fn(async () => [
				{
					appId: "demo-store-app",
					version: "1.0.0",
					priceCredits: 0,
					manifest: {
						id: "demo-store-app",
						name: "Demo Store App",
						description: "Store catalog fixture",
						version: "1.0.0",
					},
				},
			]),
		} as unknown as PlatformAppStoreAdapter;

		const handle = createVivariWorkspaceHandler({
			fs,
			authorizeWrite: async () => true,
			fetch: mockFetch,
			apiKey: "test-matrix-bearer-key",
			registry: {
				get: (id: string) => (id === demoApp.id ? demoApp : undefined),
				list: () => [demoApp],
			},
			dispatchAppTool: async (_app, _tool, args) =>
				JSON.stringify({ pong: args.message }),
			appStoreDeps: {
				adapter: mockStoreAdapter,
				locale: "ko",
				registry: { get: () => undefined, list: () => [] },
				getActiveApp: () => null,
				setActiveApp: () => {},
			},
		});

		let savedMemoryId = "";
		const executed = new Set<WorkspaceOperationName>();

		const matrix: Array<{
			op: WorkspaceOperationName;
			run: () => Promise<void>;
		}> = [
			{
				op: "list",
				run: async () => {
					const res = (await handle({
						operation: "list",
						path: "/workspace/docs",
					})) as { entries: string[] };
					expect(res.entries).toContain("seed.md");
				},
			},
			{
				op: "read",
				run: async () => {
					const res = (await handle({
						operation: "read",
						path: "/workspace/docs/seed.md",
						encoding: "utf8",
					})) as { text: string | null };
					expect(res.text).toContain("Regression matrix seed content");
				},
			},
			{
				op: "write",
				run: async () => {
					const res = (await handle({
						operation: "write",
						path: "/workspace/docs/created.md",
						text: "hello workspace write",
					})) as { bytes: number };
					expect(res.bytes).toBeGreaterThan(0);
					const verify = (await handle({
						operation: "read",
						path: "/workspace/docs/created.md",
						encoding: "utf8",
					})) as { text: string | null };
					expect(verify.text).toBe("hello workspace write");
				},
			},
			{
				op: "skill_list",
				run: async () => {
					const res = (await handle({ operation: "skill_list" })) as {
						skills: Array<{ name: string; description: string; path: string }>;
					};
					expect(res.skills.some((s) => s.name === "demo-skill")).toBe(true);
				},
			},
			{
				op: "skill_read",
				run: async () => {
					const res = (await handle({
						operation: "skill_read",
						name: "demo-skill",
					})) as { skill: { name: string; content: string } | null };
					expect(res.skill?.name).toBe("demo-skill");
					expect(res.skill?.content).toContain("# Demo Skill");
				},
			},
			{
				op: "ax_tool",
				run: async () => {
					const res = (await handle({
						operation: "ax_tool",
						tool: "skill_ax_doc_list",
						args: {},
					})) as { output: string; isError: boolean };
					expect(res.isError).toBe(false);
					expect(typeof res.output).toBe("string");
				},
			},
			{
				op: "app_tool",
				run: async () => {
					const res = (await handle({
						operation: "app_tool",
						tool: "demo_ping",
						args: { message: "ok" },
					})) as { output: string; isError: boolean };
					expect(res.isError).toBe(false);
					expect(JSON.parse(res.output)).toEqual({ pong: "ok" });
				},
			},
			{
				op: "appstore_tool",
				run: async () => {
					const res = (await handle({
						operation: "appstore_tool",
						tool: "skill_appstore_list",
						args: {},
					})) as { output: string; isError: boolean };
					expect(res.isError).toBe(false);
					expect(res.output).toContain("demo-store-app");
				},
			},
			{
				op: "memory_save",
				run: async () => {
					const res = (await handle({
						operation: "memory_save",
						content: "Regression matrix fact: prefers concise answers",
						category: "preference",
					})) as { fact: { id: string; content: string } };
					expect(typeof res.fact.id).toBe("string");
					expect(res.fact.id.length).toBeGreaterThan(0);
					savedMemoryId = res.fact.id;
				},
			},
			{
				op: "memory_list",
				run: async () => {
					const res = (await handle({ operation: "memory_list" })) as {
						facts: Array<{ id: string; content: string }>;
					};
					expect(res.facts.some((f) => f.id === savedMemoryId)).toBe(true);
				},
			},
			{
				op: "memory_search",
				run: async () => {
					const res = (await handle({
						operation: "memory_search",
						query: "concise",
						limit: 5,
					})) as { facts: Array<{ id: string; content: string }> };
					expect(res.facts.some((f) => f.id === savedMemoryId)).toBe(true);
				},
			},
			{
				op: "memory_delete",
				run: async () => {
					const res = (await handle({
						operation: "memory_delete",
						id: savedMemoryId,
					})) as { deleted: boolean };
					expect(res.deleted).toBe(true);
				},
			},
			{
				op: "kb_sources",
				run: async () => {
					const res = (await handle({ operation: "kb_sources" })) as {
						sources: Array<{ path: string }>;
					};
					expect(Array.isArray(res.sources)).toBe(true);
				},
			},
			{
				op: "kb_compile",
				run: async () => {
					const res = (await handle({
						operation: "kb_compile",
						scope: "workspace",
					})) as { scope: string; sources: number; cards: number };
					expect(res.scope).toBe("workspace");
					expect(typeof res.sources).toBe("number");
					expect(typeof res.cards).toBe("number");
				},
			},
			{
				op: "kb_search",
				run: async () => {
					const res = (await handle({
						operation: "kb_search",
						query: "Regression",
						scope: "workspace",
						limit: 5,
					})) as { scope: string; totalCards: number; hits: unknown[] };
					expect(res.scope).toBe("workspace");
					expect(Array.isArray(res.hits)).toBe(true);
				},
			},
			{
				op: "submit_bug_report",
				run: async () => {
					const res = (await handle({
						operation: "submit_bug_report",
						summary: "Matrix regression check",
					})) as { output: string; isError: boolean };
					expect(res.isError).toBe(false);
					expect(JSON.parse(res.output)).toMatchObject({
						ok: false,
						cancelled: true,
					});
				},
			},
			{
				op: "system_info",
				run: async () => {
					const res = (await handle({ operation: "system_info" })) as {
						platform: string;
						conversationsDir: string;
						storage: { usageBytes: number | null };
					};
					expect(typeof res.platform).toBe("string");
					expect(res.conversationsDir).toContain("conversations");
					expect(res.storage).toBeDefined();
				},
			},
			{
				op: "web_search",
				run: async () => {
					const res = (await handle({
						operation: "web_search",
						query: "Solar Pro 4",
						limit: 3,
					})) as {
						results: Array<{ title: string; url: string; snippet?: string }>;
						source: string;
					};
					expect(res.source).toBe(`${LAB_GATEWAY_URL}/v1/web-search`);
					expect(res.results).toHaveLength(1);
					expect(res.results[0].title).toBe("Solar Pro 4 Search");
					expect(mockFetch).toHaveBeenCalledWith(
						`${LAB_GATEWAY_URL}/v1/web-search?q=Solar%20Pro%204&limit=3`,
						expect.objectContaining({
							method: "GET",
							headers: expect.objectContaining({
								Accept: "application/json",
								Authorization: "Bearer test-matrix-bearer-key",
							}),
						}),
					);
				},
			},
			{
				op: "web_fetch",
				run: async () => {
					const res = (await handle({
						operation: "web_fetch",
						url: "https://example.test/matrix-page",
					})) as {
						ok: boolean;
						untrusted: boolean;
						source: string;
						error?: string;
					};
					expect(res.untrusted).toBe(true);
					expect(res.source).toBe("external_web");
					expect(mockFetch).toHaveBeenCalledWith(
						"/api/tools/web-fetch",
						expect.objectContaining({ method: "POST" }),
					);
				},
			},
			{
				op: "terminal_exec",
				run: async () => {
					const res = (await handle({
						operation: "terminal_exec",
						command: "pwd",
					})) as {
						output: string;
						isError: boolean;
						cwd: string;
						durationMs: number;
						truncated: boolean;
					};
					expect(res.isError).toBe(false);
					expect(res.output).toBe("/workspace");
					expect(res.cwd).toBe("/workspace");
					expect(typeof res.durationMs).toBe("number");
					expect(res.truncated).toBe(false);
				},
			},
		];

		for (const item of matrix) {
			await item.run();
			executed.add(item.op);
		}

		expect(executed.size).toBe(ALL_WORKSPACE_OPERATIONS.length);
		expect([...executed].sort()).toEqual([...ALL_WORKSPACE_OPERATIONS].sort());
	});

	it("sends Authorization Bearer header from deps.apiKey, localStorage naia-remote-key fallback, and preserves webSearchUrl override", async () => {
		const calls: Array<{ url: string; init?: RequestInit }> = [];
		const mockFetch = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
			calls.push({ url: String(url), init });
			return {
				ok: true,
				status: 200,
				json: async () => ({
					results: [{ title: "Hit", url: "https://example.test/hit" }],
				}),
			};
		}) as unknown as typeof fetch;

		// 1. Explicit deps.apiKey takes precedence over localStorage
		localStorage.setItem("naia-remote-key", "stored-fallback-key");
		const explicitHandle = createVivariWorkspaceHandler({
			fs,
			fetch: mockFetch,
			apiKey: "explicit-deps-key",
		});
		await explicitHandle({ operation: "web_search", query: "explicit", limit: 2 });
		expect(calls[0]?.url).toBe(`${LAB_GATEWAY_URL}/v1/web-search?q=explicit&limit=2`);
		expect(calls[0]?.init?.headers).toEqual({
			Accept: "application/json",
			Authorization: "Bearer explicit-deps-key",
		});

		// 2. Falls back to localStorage naia-remote-key when deps.apiKey is omitted
		const fallbackHandle = createVivariWorkspaceHandler({
			fs,
			fetch: mockFetch,
		});
		await fallbackHandle({ operation: "web_search", query: "fallback", limit: 4 });
		expect(calls[1]?.url).toBe(`${LAB_GATEWAY_URL}/v1/web-search?q=fallback&limit=4`);
		expect(calls[1]?.init?.headers).toEqual({
			Accept: "application/json",
			Authorization: "Bearer stored-fallback-key",
		});

		// 3. Preserves deps.webSearchUrl override and still sends Bearer header
		const overrideHandle = createVivariWorkspaceHandler({
			fs,
			fetch: mockFetch,
			webSearchUrl: "http://127.0.0.1:4310/v1/web-search",
		});
		const overrideRes = (await overrideHandle({
			operation: "web_search",
			query: "bridge",
			limit: 1,
		})) as { source: string };
		expect(overrideRes.source).toBe("http://127.0.0.1:4310/v1/web-search");
		expect(calls[2]?.url).toBe("http://127.0.0.1:4310/v1/web-search?q=bridge&limit=1");
		expect(calls[2]?.init?.headers).toEqual({
			Accept: "application/json",
			Authorization: "Bearer stored-fallback-key",
		});

		// 4. Omits Authorization header cleanly when no key is available
		localStorage.removeItem("naia-remote-key");
		const unauthHandle = createVivariWorkspaceHandler({
			fs,
			fetch: mockFetch,
		});
		await unauthHandle({ operation: "web_search", query: "anon", limit: 1 });
		expect(calls[3]?.init?.headers).toEqual({
			Accept: "application/json",
		});
	});

	it("static contract guard: every advertised operation in vivari-adk-skills exists in vivari-workspace-rpc and SettingsTab does not mount WebOpfsCloudBackupSection", async () => {
		const rpcSrc = readFileSync(
			resolve(__dirname, "../vivari-workspace-rpc.ts"),
			"utf8",
		);
		const skillsSrc = readFileSync(
			resolve(__dirname, "../vivari-adk-skills.ts"),
			"utf8",
		);
		const settingsSrc = readFileSync(
			resolve(__dirname, "../../../components/SettingsTab.tsx"),
			"utf8",
		);

		const rpcCases = new Set(
			Array.from(rpcSrc.matchAll(/case\s+"([a-z0-9_]+)"\s*:/g), (m) => m[1]),
		);

		// Every RPC case must be covered by the 19-operation matrix
		expect([...rpcCases].sort()).toEqual([...ALL_WORKSPACE_OPERATIONS].sort());

		// Every {"operation":"..."} declared in vivari-adk-skills.ts must exist in RPC
		const staticDeclaredOps = Array.from(
			skillsSrc.matchAll(/"operation"\s*:\s*"([a-z0-9_]+)"/g),
			(m) => m[1],
		);
		expect(staticDeclaredOps.length).toBeGreaterThan(0);
		for (const op of staticDeclaredOps) {
			expect(rpcCases.has(op), `undeclared RPC case for skill op "${op}"`).toBe(
				true,
			);
		}

		// Every {"operation":"..."} emitted at runtime by developer instructions must also exist in RPC
		const runtimeInstructions = await buildVivariCodexDeveloperInstructions(fs);
		const runtimeDeclaredOps = Array.from(
			runtimeInstructions.matchAll(/"operation"\s*:\s*"([a-z0-9_]+)"/g),
			(m) => m[1],
		);
		expect(runtimeDeclaredOps.length).toBeGreaterThan(0);
		for (const op of runtimeDeclaredOps) {
			expect(
				rpcCases.has(op),
				`undeclared RPC case for runtime instruction op "${op}"`,
			).toBe(true);
		}
		expect(runtimeInstructions).toContain('"operation":"web_search"');
		expect(runtimeInstructions).toContain("skill_ax_doc_write");
		expect(runtimeInstructions).toContain("\\${");

		// Dead 404 endpoint guard: SettingsTab must not import or mount WebOpfsCloudBackupSection
		expect(settingsSrc).not.toContain("WebOpfsCloudBackupSection");
		expect(settingsSrc).not.toContain("/v1/opfs-backup");
	});
});
