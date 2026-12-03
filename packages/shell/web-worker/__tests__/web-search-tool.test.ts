import { afterEach, describe, expect, it, vi } from "vitest";
import {
	WEB_SEARCH_TOOL_NAME,
	makeWebSearchExecutor,
	resolveWebSearchEndpoint,
	webSearchToolSpec,
} from "../web-search-tool";

const startBrowserAgentMock = vi.fn((_opts?: unknown) => ({ stop: vi.fn() }));
const makeAnchoredBrowserCompactionMock = vi.fn((_opts?: unknown) => ({
	compact: vi.fn(async () => ({ recap: "", droppedCount: 0 })),
}));

vi.mock("@naia-agent/composition/browser-agent.js", () => ({
	BROWSER_READ_TOOL_NAMES: ["read_file"],
	DEFAULT_CONVERSATION_MAX_TOKENS: 64_000,
	makeAnchoredBrowserCompaction: makeAnchoredBrowserCompactionMock,
	makeBrowserReadTools: vi.fn(() => ({
		specs: () => [],
		execute: vi.fn(async () => ({ output: "base-fallback", isError: true })),
	})),
	makePersonaSourceStore: vi.fn(() => ({
		load: () => ({ personaText: "" }),
	})),
	makeWebLLMProvider: vi.fn(),
	makeWorkspaceContextStore: vi.fn(() => ({})),
	startBrowserAgent: startBrowserAgentMock,
}));

vi.mock("@naia-agent/adapters/knowledge-skill.js", () => ({
	makeKnowledgeSkillsExecutor: vi.fn(() => ({
		specs: () => [],
		execute: vi.fn(async () => ({ output: "" })),
	})),
}));

vi.mock("../web-app-tools", () => ({
	WEB_APP_TOOL_NAMES: ["get_time"],
	WEB_TIME_TOOL_NAME: "get_time",
	makeWebTimeExecutor: vi.fn(() => ({
		specs: () => [],
		execute: vi.fn(async () => ({ output: "" })),
	})),
	withWebAppTools: vi.fn((base: unknown) => base),
}));

vi.mock("../web-memory-knowledge-tools", () => ({
	WEB_MEMORY_KNOWLEDGE_TOOL_NAMES: [
		"skill_memory_recall",
		"skill_memory_save",
		"skill_knowledge_search",
		"skill_knowledge_ask",
		"skill_knowledge_scope",
		"skill_knowledge_graph",
		"skill_knowledge_store",
	],
	withWebMemoryKnowledgeTools: vi.fn((base: unknown) => base),
}));

async function bootAgentWorker(kioskDemo: "0" | "1", fetchMock?: typeof fetch) {
	vi.resetModules();
	startBrowserAgentMock.mockClear();
	makeAnchoredBrowserCompactionMock.mockClear();

	const outer = new MessageChannel();
	const inner = new MessageChannel();
	const worker = Object.assign(new EventTarget(), { postMessage: vi.fn() });
	const notFound = async () => {
		throw new DOMException("missing", "NotFoundError");
	};

	vi.stubEnv("MODE", "web");
	vi.stubEnv("VITE_NAIA_KIOSK_DEMO", kioskDemo);
	vi.stubGlobal("self", worker);
	vi.stubGlobal("MessageChannel", function () {
		return inner;
	});
	vi.stubGlobal("navigator", {
		storage: {
			getDirectory: vi.fn(async () => ({
				getDirectoryHandle: notFound,
				getFileHandle: notFound,
			})),
		},
	});
	if (fetchMock) {
		vi.stubGlobal("fetch", fetchMock);
	}

	await import("../agent-worker");
	worker.dispatchEvent(
		new MessageEvent("message", {
			data: { kind: "naia-agent-connect", model: null },
			ports: [outer.port1],
		}),
	);

	return {
		outerPort2: outer.port2,
		cleanup() {
			outer.port1.close();
			outer.port2.close();
			inner.port1.close();
			inner.port2.close();
		},
	};
}

describe("web-search-tool unit", () => {
	describe("spec", () => {
		it("exposes web_search spec with query (required) and limit (1-10, default 5)", () => {
			expect(WEB_SEARCH_TOOL_NAME).toBe("web_search");
			expect(webSearchToolSpec.name).toBe("web_search");
			expect(webSearchToolSpec.description).toMatch(
				/날씨|뉴스|실시간|real-time|search/i,
			);
			const params = webSearchToolSpec.parameters as {
				type: string;
				required: string[];
				properties: {
					query: { type: string };
					limit: {
						type: string;
						minimum: number;
						maximum: number;
						default: number;
					};
				};
			};
			expect(params.type).toBe("object");
			expect(params.required).toContain("query");
			expect(params.properties.query.type).toBe("string");
			expect(params.properties.limit).toMatchObject({
				type: "integer",
				minimum: 1,
				maximum: 10,
				default: 5,
			});
		});
	});

	describe("resolveWebSearchEndpoint", () => {
		it.each([
			["https://gateway.test", "https://gateway.test/v1/web-search"],
			["https://gateway.test/", "https://gateway.test/v1/web-search"],
			["https://gateway.test///", "https://gateway.test/v1/web-search"],
			["https://gateway.test/v1", "https://gateway.test/v1/web-search"],
			["https://gateway.test/v1/", "https://gateway.test/v1/web-search"],
			[
				"https://gateway.test/v1/web-search",
				"https://gateway.test/v1/web-search",
			],
			[
				"https://gateway.test/v1/web-search/",
				"https://gateway.test/v1/web-search",
			],
			[
				"https://gateway.test/proxy/v1/",
				"https://gateway.test/proxy/v1/web-search",
			],
			["http://127.0.0.1:4310/v1", "http://127.0.0.1:4310/v1/web-search"],
			["/", "/v1/web-search"],
			["/v1", "/v1/web-search"],
			["/v1/", "/v1/web-search"],
			["/api/v1/", "/api/v1/web-search"],
		])("normalizes %s -> %s", (input, expected) => {
			expect(resolveWebSearchEndpoint(input)).toBe(expected);
		});

		it.each([
			"",
			"   ",
			"relative/path",
			"../v1",
			"//evil.test/v1",
			"javascript:alert(1)",
			"ftp://gateway.test/v1",
		])("defends against empty or invalid baseUrl (%j)", (input) => {
			expect(resolveWebSearchEndpoint(input)).toBeNull();
		});
	});

	describe("makeWebSearchExecutor", () => {
		it("normalizes baseUrl, passes q/limit and Bearer Authorization header, and formats answer + results", async () => {
			const calls: Array<{ url: string; init?: RequestInit }> = [];
			const fetchImpl = vi.fn<typeof fetch>(async (input, init) => {
				calls.push({ url: String(input), init });
				return new Response(
					JSON.stringify({
						answer: "Seoul is sunny, 12C today.",
						results: [
							{
								title: "Korea Meteorological Administration",
								url: "https://weather.example/seoul",
								snippet: "Clear skies, 12C.",
							},
						],
					}),
					{ status: 200, headers: { "Content-Type": "application/json" } },
				);
			});

			const executor = makeWebSearchExecutor({
				getConfig: () => ({
					baseUrl: "https://gateway.test/v1/",
					apiKey: "secret-key-123",
				}),
				fetchImpl,
			});

			const res = await executor.execute(
				{
					id: "tc-1",
					name: "web_search",
					args: { query: "서울 오늘 날씨", limit: 3 },
				},
				{},
			);

			expect(res.isError).toBe(false);
			expect(calls).toHaveLength(1);
			expect(calls[0]?.url).toBe(
				`https://gateway.test/v1/web-search?q=${encodeURIComponent("서울 오늘 날씨")}&limit=3`,
			);
			const headers = calls[0]?.init?.headers as Record<string, string>;
			expect(headers.Accept).toBe("application/json");
			expect(headers.Authorization).toBe("Bearer secret-key-123");

			const parsed = JSON.parse(res.output) as {
				query: string;
				answer: string;
				results: Array<{ title: string; url: string; snippet?: string }>;
			};
			expect(parsed.query).toBe("서울 오늘 날씨");
			expect(parsed.answer).toBe("Seoul is sunny, 12C today.");
			expect(parsed.results).toEqual([
				{
					title: "Korea Meteorological Administration",
					url: "https://weather.example/seoul",
					snippet: "Clear skies, 12C.",
				},
			]);
		});

		it("supports summary + items response shape, clamps limit (1..10, default 5), and omits Authorization when apiKey is empty", async () => {
			const calls: Array<{ url: string; init?: RequestInit }> = [];
			const fetchImpl = vi.fn<typeof fetch>(async (input, init) => {
				calls.push({ url: String(input), init });
				return new Response(
					JSON.stringify({
						summary: "Latest AI news summary.",
						items: [
							{
								title: "News 1",
								url: "https://news.example/1",
								description: "Item 1 description",
							},
						],
					}),
					{ status: 200, headers: { "Content-Type": "application/json" } },
				);
			});

			const executor = makeWebSearchExecutor({
				getConfig: () => ({ baseUrl: "https://gateway.test/" }),
				fetchImpl,
			});

			const resDefault = await executor.execute(
				{ id: "tc-2", name: "web_search", args: { query: "AI news" } },
				{},
			);
			expect(resDefault.isError).toBe(false);
			expect(calls[0]?.url).toBe(
				"https://gateway.test/v1/web-search?q=AI%20news&limit=5",
			);
			const headers = calls[0]?.init?.headers as Record<string, string>;
			expect(headers.Authorization).toBeUndefined();

			const parsed = JSON.parse(resDefault.output) as {
				answer: string;
				results: Array<{ title: string; url: string; snippet?: string }>;
			};
			expect(parsed.answer).toBe("Latest AI news summary.");
			expect(parsed.results).toEqual([
				{
					title: "News 1",
					url: "https://news.example/1",
					snippet: "Item 1 description",
				},
			]);

			await executor.execute(
				{ id: "tc-3", name: "web_search", args: { query: "AI", limit: 99 } },
				{},
			);
			expect(calls[1]?.url).toBe(
				"https://gateway.test/v1/web-search?q=AI&limit=10",
			);

			await executor.execute(
				{ id: "tc-4", name: "web_search", args: { query: "AI", limit: 0 } },
				{},
			);
			expect(calls[2]?.url).toBe(
				"https://gateway.test/v1/web-search?q=AI&limit=1",
			);
		});

		it("returns isError: true with 'query is required' when query is empty without calling fetch", async () => {
			const fetchImpl = vi.fn<typeof fetch>();
			const executor = makeWebSearchExecutor({
				getConfig: () => ({ baseUrl: "https://gateway.test/v1" }),
				fetchImpl,
			});

			const res = await executor.execute(
				{ id: "tc-empty", name: "web_search", args: { query: "   " } },
				{},
			);
			expect(res).toEqual({ output: "query is required", isError: true });
			expect(fetchImpl).not.toHaveBeenCalled();
		});

		it.each([401, 403, 429, 500, 503])(
			"returns isError: true without throwing on HTTP %d",
			async (status) => {
				const fetchImpl = vi.fn<typeof fetch>(
					async () => new Response("error body", { status }),
				);
				const executor = makeWebSearchExecutor({
					getConfig: () => ({
						baseUrl: "https://gateway.test/v1",
						apiKey: "k",
					}),
					fetchImpl,
				});

				const res = await executor.execute(
					{ id: `tc-${status}`, name: "web_search", args: { query: "test" } },
					{},
				);
				expect(res.isError).toBe(true);
				expect(res.output).toMatch(/^web_search failed \(/);
				expect(res.output).toContain(String(status));
			},
		);

		it("returns isError: true without throwing on network error", async () => {
			const fetchImpl = vi.fn<typeof fetch>(async () => {
				throw new TypeError("Failed to fetch");
			});
			const executor = makeWebSearchExecutor({
				getConfig: () => ({ baseUrl: "https://gateway.test/v1" }),
				fetchImpl,
			});

			const res = await executor.execute(
				{ id: "tc-net", name: "web_search", args: { query: "test" } },
				{},
			);
			expect(res.isError).toBe(true);
			expect(res.output).toContain("web_search failed (");
			expect(res.output).toContain("Failed to fetch");
		});

		it("aborts via AbortController and returns isError: true on timeout", async () => {
			const fetchImpl = vi.fn<typeof fetch>((_input, init) => {
				return new Promise<Response>((_resolve, reject) => {
					init?.signal?.addEventListener("abort", () => {
						reject(new DOMException("Aborted", "AbortError"));
					});
				});
			});
			const executor = makeWebSearchExecutor({
				getConfig: () => ({ baseUrl: "https://gateway.test/v1" }),
				fetchImpl,
				timeoutMs: 25,
			});

			const res = await executor.execute(
				{ id: "tc-timeout", name: "web_search", args: { query: "slow query" } },
				{},
			);
			expect(res.isError).toBe(true);
			expect(res.output).toMatch(/web_search failed \(.*timeout/i);
		});
	});
});

describe("agent-worker web_search wiring", () => {
	afterEach(() => {
		vi.unstubAllGlobals();
		vi.unstubAllEnvs();
	});

	it("registers web_search in non-kiosk mode and reads dynamically updated baseUrl/apiKey", async () => {
		const fetchCalls: Array<{ url: string; init?: RequestInit }> = [];
		const fetchMock = vi.fn<typeof fetch>(async (input, init) => {
			fetchCalls.push({ url: String(input), init });
			return new Response(
				JSON.stringify({
					answer: "Sunny 15C",
					results: [
						{ title: "Weather", url: "https://w.test", snippet: "15C" },
					],
				}),
				{ status: 200, headers: { "Content-Type": "application/json" } },
			);
		});
		const env = await bootAgentWorker("0", fetchMock);
		try {
			const agentOpts = startBrowserAgentMock.mock.calls[0]?.[0] as {
				toolExecutor: {
					specs: () => Array<{ name: string }>;
					execute: (
						call: { id: string; name: string; args: Record<string, unknown> },
						opts: { requestId?: string },
					) => Promise<{ output: string; isError?: boolean }>;
				};
			};
			expect(agentOpts.toolExecutor.specs().map((s) => s.name)).toContain(
				"web_search",
			);

			// Update config dynamically via port messages (creds_update + config)
			env.outerPort2.postMessage(
				JSON.stringify({
					type: "creds_update",
					provider: "nextain",
					naiaKey: "dynamic-key-1",
				}),
			);
			env.outerPort2.postMessage(
				JSON.stringify({
					type: "model_config",
					baseUrl: "https://gw-updated.test/v1/",
				}),
			);
			await vi.waitFor(async () => {
				const res = await agentOpts.toolExecutor.execute(
					{ id: "ws-1", name: "web_search", args: { query: "오늘 날씨" } },
					{ requestId: "req-1" },
				);
				expect(res.isError).toBe(false);
			});

			const lastCall = fetchCalls.at(-1);
			expect(lastCall?.url).toBe(
				`https://gw-updated.test/v1/web-search?q=${encodeURIComponent("오늘 날씨")}&limit=5`,
			);
			expect(
				(lastCall?.init?.headers as Record<string, string>)?.Authorization,
			).toBe("Bearer dynamic-key-1");
		} finally {
			env.cleanup();
		}
	});

	it("updates web_search config dynamically from provider.chat(config) across turns", async () => {
		const fetchCalls: Array<{ url: string; init?: RequestInit }> = [];
		const fetchMock = vi.fn<typeof fetch>(async (input, init) => {
			fetchCalls.push({ url: String(input), init });
			return new Response(
				JSON.stringify({
					answer: "Rainy 9C",
					results: [{ title: "KMA", url: "https://kma.test", snippet: "9C" }],
				}),
				{ status: 200, headers: { "Content-Type": "application/json" } },
			);
		});
		const env = await bootAgentWorker("0", fetchMock);
		try {
			const agentOpts = startBrowserAgentMock.mock.calls[0]?.[0] as {
				provider: {
					chat: (
						config: {
							provider: string;
							model: string;
							labGatewayUrl?: string;
							naiaKey?: string;
						},
						messages: unknown[],
						opts: unknown,
					) => unknown;
				};
				toolExecutor: {
					execute: (
						call: { id: string; name: string; args: Record<string, unknown> },
						opts: { requestId?: string },
					) => Promise<{ output: string; isError?: boolean }>;
				};
			};

			// Simulate a nextain turn passing labGatewayUrl + naiaKey
			agentOpts.provider.chat(
				{
					provider: "nextain",
					model: "gpt-6.1-terra",
					labGatewayUrl: "https://terra-gw.test",
					naiaKey: "terra-key-999",
				},
				[],
				{},
			);

			const res = await agentOpts.toolExecutor.execute(
				{
					id: "ws-terra",
					name: "web_search",
					args: { query: "부산 날씨", limit: 2 },
				},
				{ requestId: "req-terra" },
			);
			expect(res.isError).toBe(false);
			expect(fetchCalls.at(-1)?.url).toBe(
				`https://terra-gw.test/v1/web-search?q=${encodeURIComponent("부산 날씨")}&limit=2`,
			);
			expect(
				(fetchCalls.at(-1)?.init?.headers as Record<string, string>)
					?.Authorization,
			).toBe("Bearer terra-key-999");
		} finally {
			env.cleanup();
		}
	});

	it("does NOT expose or execute web_search in kiosk demo mode", async () => {
		const fetchMock = vi.fn<typeof fetch>();
		const env = await bootAgentWorker("1", fetchMock);
		try {
			const agentOpts = startBrowserAgentMock.mock.calls[0]?.[0] as {
				toolExecutor: {
					specs: () => Array<{ name: string }>;
				};
			};
			expect(agentOpts.toolExecutor.specs().map((s) => s.name)).not.toContain(
				"web_search",
			);
			expect(fetchMock).not.toHaveBeenCalled();
		} finally {
			env.cleanup();
		}
	});
});
