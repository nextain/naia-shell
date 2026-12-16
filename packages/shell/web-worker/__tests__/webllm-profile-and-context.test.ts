import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	WEB_LLM_MODEL_ID,
	WEB_LLM_PROFILE_PREF_KEY,
	WEB_LLM_PROFILE_SPECS,
	WEB_LLM_SAFE_6GB_CONTEXT_WINDOW,
	WEB_LLM_SAFE_6GB_MAX_BUFFER_BYTES,
	WEB_LLM_SAFE_6GB_MAX_STORAGE_BINDING_BYTES,
	WEB_LLM_STANDARD_8GB_CONTEXT_WINDOW,
	contextWindowForWebLlmProfile,
	detectWebLlmProfileFromAdapter,
	readWebLlmProfileChoice,
	writeWebLlmProfilePreference,
} from "../../src/lib/web-runtime/webllm-model";
import { startWebModel } from "../../src/lib/web-runtime/model-start";
import {
	getWebModelStatus,
	resetWebModelStatusForTests,
} from "../../src/lib/web-runtime/web-model-status";
import {
	createAgentBridge,
	type WorkerLike,
} from "../../src/lib/web-runtime/agent-bridge";
import {
	buildWebLlmToolsPromptText,
	compactToolsForWebLlmContext,
	computeWebLlmCompactionThreshold,
	estimateWebLlmMessagesTokens,
	estimateWebLlmMessageTokens,
	estimateWebLlmTextTokens,
	estimateWebLlmToolsPromptTokens,
	filterWebLlmToolsForPrompt,
	isWebLlmCacheNetworkError,
	resolveMaxWebLlmToolTokens,
	trimMessagesForWebLlmContext,
	WEB_LLM_NETWORK_CACHE_ERROR_NAME,
} from "../webllm-context-budget";
import { checkWebGpu } from "../../src/lib/web-runtime/webgpu-check";

const unloadOrder: string[] = [];
const createMLCEngineMock = vi.fn(
	async (
		modelId: string,
		_init?: unknown,
		chatOpts?: { context_window_size?: number },
	) => {
		const ctx = chatOpts?.context_window_size ?? 8192;
		unloadOrder.push(`create:${modelId}:${ctx}`);
		return {
			chat: { completions: { create: vi.fn() } },
			interruptGenerate: vi.fn(),
			unload: vi.fn(async () => {
				unloadOrder.push(`unload:${modelId}:${ctx}`);
			}),
		};
	},
);

vi.mock("@mlc-ai/web-llm", () => ({
	CreateMLCEngine: createMLCEngineMock,
	prebuiltAppConfig: {
		cacheBackend: "cache",
		model_list: [{ model: "mock-model-entry" }],
	},
}));

const startBrowserAgentMock = vi.fn((_opts?: unknown) => ({ stop: vi.fn() }));
const compactMock = vi.fn(async (opts?: { messages?: unknown[] }) => ({
	recap: "핵심 요약: 이전 대화 압축됨",
	droppedCount: Math.max(0, (opts?.messages?.length ?? 0) - 2),
}));
const makeWebLLMProviderMock = vi.fn((_opts?: unknown) => ({
	chat: vi.fn(async function* () {
		yield { type: "text", text: "ok" };
	}),
}));

vi.mock("@naia-agent/composition/browser-agent.js", () => ({
	BROWSER_READ_TOOL_NAMES: ["read_file"],
	DEFAULT_CONVERSATION_MAX_TOKENS: 64_000,
	makeAnchoredBrowserCompaction: vi.fn(() => ({
		compact: compactMock,
	})),
	makeBrowserReadTools: vi.fn(() => ({
		specs: () => [],
		execute: vi.fn(async () => ({ output: "" })),
	})),
	makePersonaSourceStore: vi.fn(() => ({
		load: () => ({ personaText: "" }),
	})),
	makeWebLLMProvider: makeWebLLMProviderMock,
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
	WEB_MEMORY_KNOWLEDGE_TOOL_NAMES: ["skill_memory_recall"],
	withWebMemoryKnowledgeTools: vi.fn((base: unknown) => base),
}));

class FakeWorker implements WorkerLike {
	posted: { message: unknown; transfer?: Transferable[] }[] = [];
	listeners: Record<string, ((ev: unknown) => void)[]> = {};
	terminate(): void {}
	postMessage(message: unknown, transfer?: Transferable[]): void {
		this.posted.push({ message, transfer });
	}
	addEventListener(type: string, listener: (ev: unknown) => void): void {
		(this.listeners[type] ??= []).push(listener);
	}
	dispatchMessage(data: unknown): void {
		for (const listener of this.listeners.message ?? []) {
			listener({ data });
		}
	}
}

describe("WebLLM 6GB safe profile vs 8GB standard profile", () => {
	beforeEach(() => {
		resetWebModelStatusForTests();
		unloadOrder.length = 0;
		createMLCEngineMock.mockClear();
		startBrowserAgentMock.mockClear();
		makeWebLLMProviderMock.mockClear();
		compactMock.mockClear();
	});

	afterEach(() => {
		vi.unstubAllGlobals();
		vi.unstubAllEnvs();
	});

	it("defines safe-6gb (4096 ctx) and standard-8gb (8192 ctx) specs on Qwen3.5-4B-q4f16_1-MLC", () => {
		expect(WEB_LLM_PROFILE_SPECS["safe-6gb"]).toMatchObject({
			id: "safe-6gb",
			model: WEB_LLM_MODEL_ID,
			contextWindow: 4096,
		});
		expect(WEB_LLM_PROFILE_SPECS["standard-8gb"]).toMatchObject({
			id: "standard-8gb",
			model: WEB_LLM_MODEL_ID,
			contextWindow: 8192,
		});
		expect(contextWindowForWebLlmProfile("safe-6gb")).toBe(
			WEB_LLM_SAFE_6GB_CONTEXT_WINDOW,
		);
		expect(contextWindowForWebLlmProfile("standard-8gb")).toBe(
			WEB_LLM_STANDARD_8GB_CONTEXT_WINDOW,
		);
	});

	it("auto-detects safe-6gb from constrained WebGPU adapter limits and standard-8gb on 8GB+ limits", () => {
		expect(
			detectWebLlmProfileFromAdapter({
				maxBufferSize: WEB_LLM_SAFE_6GB_MAX_BUFFER_BYTES,
			}),
		).toBe("safe-6gb");
		expect(
			detectWebLlmProfileFromAdapter({
				maxBufferSize: 2 * 1024 * 1024 * 1024,
				maxStorageBufferBindingSize:
					WEB_LLM_SAFE_6GB_MAX_STORAGE_BINDING_BYTES,
			}),
		).toBe("safe-6gb");
		expect(
			detectWebLlmProfileFromAdapter({
				maxBufferSize: 4 * 1024 * 1024 * 1024,
				maxStorageBufferBindingSize: 2 * 1024 * 1024 * 1024,
			}),
		).toBe("standard-8gb");
		expect(detectWebLlmProfileFromAdapter(undefined)).toBe("standard-8gb");
	});

	it("prefers saved user profile preference over adapter auto-detection and supports reset to auto", () => {
		const map = new Map<string, string>();
		const storage = {
			getItem: (k: string) => map.get(k) ?? null,
			setItem: (k: string, v: string) => {
				map.set(k, v);
			},
			removeItem: (k: string) => {
				map.delete(k);
			},
		};

		writeWebLlmProfilePreference(storage, "safe-6gb");
		expect(
			readWebLlmProfileChoice(storage, {
				maxBufferSize: 4 * 1024 * 1024 * 1024,
			}),
		).toEqual({ profile: "safe-6gb", explicit: true });

		writeWebLlmProfilePreference(storage, "standard-8gb");
		expect(
			readWebLlmProfileChoice(storage, {
				maxBufferSize: 512 * 1024 * 1024,
			}),
		).toEqual({ profile: "standard-8gb", explicit: true });

		writeWebLlmProfilePreference(storage, "auto");
		expect(map.has(WEB_LLM_PROFILE_PREF_KEY)).toBe(false);
		expect(
			readWebLlmProfileChoice(storage, {
				maxBufferSize: 512 * 1024 * 1024,
			}),
		).toEqual({ profile: "safe-6gb", explicit: false });
	});

	it("startWebModel auto-selects safe-6gb (contextWindow: 4096) on constrained adapter limits", async () => {
		const bridge = { start: vi.fn() };
		const gpu = {
			requestAdapter: vi.fn().mockResolvedValue({
				features: { has: (f: string) => f === "shader-f16" },
				info: { vendor: "nvidia", architecture: "turing", description: "RTX 2060 6GB" },
				limits: {
					maxBufferSize: 1_073_741_824,
					maxStorageBufferBindingSize: 536_870_912,
				},
			}),
		};

		await startWebModel({
			gpu,
			storage: null,
			engineKind: undefined,
			bridge,
		});

		expect(bridge.start).toHaveBeenCalledWith({
			model: WEB_LLM_MODEL_ID,
			profile: "safe-6gb",
			contextWindow: 4096,
		});
		expect(getWebModelStatus()).toMatchObject({
			phase: "loading",
			model: WEB_LLM_MODEL_ID,
			profile: "safe-6gb",
			contextWindow: 4096,
		});
	});

	it("createWebLLMEngine passes context_window_size 4096 for safe-6gb and 8192 by default", async () => {
		const { createWebLLMEngine } = await import("../webllm-engine");

		await createWebLLMEngine(WEB_LLM_MODEL_ID, () => {}, {
			contextWindow: 4096,
		});
		expect(createMLCEngineMock).toHaveBeenLastCalledWith(
			WEB_LLM_MODEL_ID,
			expect.objectContaining({ initProgressCallback: expect.any(Function) }),
			{ context_window_size: 4096 },
		);

		await createWebLLMEngine(WEB_LLM_MODEL_ID, () => {});
		expect(createMLCEngineMock).toHaveBeenLastCalledWith(
			WEB_LLM_MODEL_ID,
			expect.objectContaining({ initProgressCallback: expect.any(Function) }),
			{ context_window_size: 8192 },
		);
	});

	it("agent-bridge forwards profile/contextWindow on connect and reloads when switching profile on same model", () => {
		const worker = new FakeWorker();
		const bridge = createAgentBridge({
			createWorker: () => worker,
			emit: () => {},
		});

		bridge.start({
			model: WEB_LLM_MODEL_ID,
			profile: "safe-6gb",
			contextWindow: 4096,
		});
		expect(worker.posted[0]?.message).toEqual({
			kind: "naia-agent-connect",
			model: WEB_LLM_MODEL_ID,
			profile: "safe-6gb",
			contextWindow: 4096,
		});

		worker.dispatchMessage({
			kind: "engine-ready",
			model: WEB_LLM_MODEL_ID,
			profile: "safe-6gb",
			contextWindow: 4096,
		});
		expect(getWebModelStatus()).toMatchObject({
			phase: "ready",
			model: WEB_LLM_MODEL_ID,
			profile: "safe-6gb",
			contextWindow: 4096,
		});

		// Switching profile on the same model must send naia-agent-select-model
		bridge.start({
			model: WEB_LLM_MODEL_ID,
			profile: "standard-8gb",
			contextWindow: 8192,
		});
		expect(worker.posted[1]?.message).toEqual({
			kind: "naia-agent-select-model",
			model: WEB_LLM_MODEL_ID,
			profile: "standard-8gb",
			contextWindow: 8192,
		});
	});

	it("agent-worker passes contextWindow: 4096 to webllm-engine, unloads previous engine before reload, and keeps 44,800 for cloud while dynamically compacting WebLLM", async () => {
		vi.resetModules();
		unloadOrder.length = 0;
		createMLCEngineMock.mockClear();
		startBrowserAgentMock.mockClear();
		compactMock.mockClear();

		const outer = new MessageChannel();
		const inner = new MessageChannel();
		const worker = Object.assign(new EventTarget(), { postMessage: vi.fn() });
		const notFound = async () => {
			throw new DOMException("missing", "NotFoundError");
		};

		vi.stubEnv("MODE", "web");
		vi.stubEnv("VITE_NAIA_KIOSK_DEMO", "0");
		vi.stubEnv("VITE_NAIA_WEB_LLM", "webllm");
		vi.stubGlobal("self", worker);
		vi.stubGlobal(
			"MessageChannel",
			function () {
				return inner;
			},
		);
		vi.stubGlobal("navigator", {
			storage: {
				getDirectory: vi.fn(async () => ({
					getDirectoryHandle: notFound,
					getFileHandle: notFound,
				})),
			},
		});

		try {
			await import("../agent-worker");
			worker.dispatchEvent(
				new MessageEvent("message", {
					data: {
						kind: "naia-agent-connect",
						model: WEB_LLM_MODEL_ID,
						profile: "safe-6gb",
						contextWindow: 4096,
					},
					ports: [outer.port1],
				}),
			);

			await vi.waitFor(() => {
				expect(createMLCEngineMock).toHaveBeenCalledTimes(1);
			});
			expect(createMLCEngineMock).toHaveBeenCalledWith(
				WEB_LLM_MODEL_ID,
				expect.any(Object),
				{ context_window_size: 4096 },
			);

			// P1-3: startBrowserAgent keeps 44,800 so cloud (nextain) is never prematurely compacted
			const agentOpts = startBrowserAgentMock.mock.calls[0]?.[0] as
				| {
						compactThresholdTokens?: number;
						provider?: {
							chat: (
								cfg: { provider: string; model: string },
								msgs: Array<{ role: string; content: string }>,
								opts?: unknown,
							) => AsyncIterable<unknown>;
						};
				  }
				| undefined;
			expect(agentOpts?.compactThresholdTokens).toBe(44_800);

			// WebLLM turn exceeding 2867 tokens triggers dynamic compaction with safe-6gb threshold
			const longMessages = [
				{ role: "system", content: "시스템 지시사항" },
				...Array.from({ length: 10 }, (_, i) => ({
					role: i % 2 === 0 ? "user" : "assistant",
					content: `대화 ${i}: ${"내용 ".repeat(200)}`,
				})),
				{ role: "user", content: "마지막 질문" },
			];
			const stream = agentOpts!.provider!.chat(
				{ provider: "webllm", model: WEB_LLM_MODEL_ID },
				longMessages,
				{},
			);
			for await (const _chunk of stream) {
				// consume stream
			}
			expect(compactMock).toHaveBeenCalledWith(
				expect.objectContaining({
					targetTokens: computeWebLlmCompactionThreshold(4096),
				}),
			);

			// P1-2: Switching to standard-8gb MUST unload previous 4096 engine BEFORE creating 8192 engine
			worker.dispatchEvent(
				new MessageEvent("message", {
					data: {
						kind: "naia-agent-select-model",
						model: WEB_LLM_MODEL_ID,
						profile: "standard-8gb",
						contextWindow: 8192,
					},
				}),
			);
			await vi.waitFor(() => {
				expect(createMLCEngineMock).toHaveBeenCalledTimes(2);
			});
			expect(createMLCEngineMock).toHaveBeenLastCalledWith(
				WEB_LLM_MODEL_ID,
				expect.any(Object),
				{ context_window_size: 8192 },
			);
			expect(unloadOrder).toEqual([
				`create:${WEB_LLM_MODEL_ID}:4096`,
				`unload:${WEB_LLM_MODEL_ID}:4096`,
				`create:${WEB_LLM_MODEL_ID}:8192`,
			]);

			// P1-2: Switching to model: null unloads the active 8192 engine
			worker.dispatchEvent(
				new MessageEvent("message", {
					data: { kind: "naia-agent-select-model", model: null },
				}),
			);
			await vi.waitFor(() => {
				expect(unloadOrder).toEqual([
					`create:${WEB_LLM_MODEL_ID}:4096`,
					`unload:${WEB_LLM_MODEL_ID}:4096`,
					`create:${WEB_LLM_MODEL_ID}:8192`,
					`unload:${WEB_LLM_MODEL_ID}:8192`,
				]);
			});
		} finally {
			outer.port1.close();
			outer.port2.close();
			inner.port1.close();
			inner.port2.close();
		}
	});

	it("P1-1: accounts for large toolCalls payloads, drops assistant(toolCalls)+tool atomically with zero orphan tool messages, and preserves <tools> blocks", () => {
		const toolsDecl =
			"<tools>\n[{\"name\":\"write_file\"},{\"name\":\"edit_file\"}]\n</tools>";
		const bigCard = `${"캐릭터 배경 설명입니다. ".repeat(500)}\n${toolsDecl}`;
		const bigHtml = `<div>${"hello world ".repeat(1500)}</div>`;

		const messages = [
			{ role: "system", content: bigCard },
			{ role: "system", content: "보조 규칙: 한국어로 답변하세요." },
			{ role: "user", content: "HTML 파일 만들어줘" },
			{
				role: "assistant",
				content: "",
				toolCalls: [
					{
						id: "tc-1",
						name: "write_file",
						args: { path: "work/index.html", content: bigHtml },
					},
				],
			},
			{
				role: "tool",
				toolCallId: "tc-1",
				content: '{"ok":true,"path":"work/index.html"}',
			},
			{ role: "assistant", content: "work/index.html 생성 완료했습니다." },
			{ role: "user", content: "이제 배경색을 파란색으로 바꿔줘" },
		] as unknown as Parameters<typeof trimMessagesForWebLlmContext>[0];

		// Verify toolCalls payload is counted in token estimation
		const assistantToolCallTokens = estimateWebLlmMessageTokens(messages[3]);
		expect(assistantToolCallTokens).toBeGreaterThan(2000);

		const trimmed = trimMessagesForWebLlmContext(messages, 4096);
		const totalTokens = estimateWebLlmMessagesTokens(trimmed);
		expect(totalTokens).toBeLessThanOrEqual(4096 - 1024);

		// <tools> block must survive system prompt truncation
		const combinedSystem = trimmed
			.filter((m) => m.role === "system")
			.map((m) => String(m.content))
			.join("\n");
		expect(combinedSystem).toContain("<tools>");
		expect(combinedSystem).toContain("write_file");
		expect(combinedSystem).toContain("한국어로 답변하세요");

		// Zero orphan `tool` messages at head of non-system history
		const nonSystem = trimmed.filter((m) => m.role !== "system");
		expect(nonSystem.length).toBeGreaterThan(0);
		expect(nonSystem[0]?.role).not.toBe("tool");
		for (let i = 0; i < nonSystem.length; i++) {
			if ((nonSystem[i].role as string) === "tool") {
				const prev = nonSystem[i - 1] as unknown as {
					role?: string;
					toolCalls?: unknown[];
				};
				expect(prev?.role === "assistant" && Array.isArray(prev.toolCalls)).toBe(
					true,
				);
			}
		}
		expect(nonSystem[nonSystem.length - 1]?.content).toBe(
			"이제 배경색을 파란색으로 바꿔줘",
		);
	});

	it("P2-2: checkWebGpu succeeds even if adapter.limits getter throws", async () => {
		const throwingAdapter = {
			features: { has: (f: string) => f === "shader-f16" },
			info: { vendor: "test", architecture: "arch", description: "gpu" },
			get limits(): never {
				throw new Error("limits unavailable");
			},
		};
		const res = await checkWebGpu({
			requestAdapter: vi.fn().mockResolvedValue(throwingAdapter),
		});
		expect(res).toEqual({
			ok: true,
			adapter: { vendor: "test", architecture: "arch", description: "gpu" },
			shaderF16: true,
		});
	});

	it("trimMessagesForWebLlmContext keeps long chats and large character cards within 4096 ctx while preserving latest turn", () => {
		const bigCard = "캐릭터 카드 설정입니다. ".repeat(600);
		const messages = [
			{ role: "system", content: bigCard },
			...Array.from({ length: 20 }, (_, i) => ({
				role: i % 2 === 0 ? "user" : "assistant",
				content: `이전 대화 ${i}: ${"내용 ".repeat(120)}`,
			})),
			{ role: "user", content: "가장 최근 질문: 오늘 할 일 정리해줘" },
		] as Parameters<typeof trimMessagesForWebLlmContext>[0];

		const trimmed4k = trimMessagesForWebLlmContext(messages, 4096);
		const tokens4k = trimmed4k.reduce(
			(sum, m) => sum + estimateWebLlmMessageTokens(m),
			0,
		);
		expect(tokens4k).toBeLessThanOrEqual(4096 - 1024);
		expect(trimmed4k[0]?.role).toBe("system");
		expect(trimmed4k[trimmed4k.length - 1]?.content).toBe(
			"가장 최근 질문: 오늘 할 일 정리해줘",
		);
		expect(trimmed4k.length).toBeLessThan(messages.length);

		const trimmed8k = trimMessagesForWebLlmContext(messages, 8192);
		const tokens8k = trimmed8k.reduce(
			(sum, m) => sum + estimateWebLlmMessageTokens(m),
			0,
		);
		expect(tokens8k).toBeLessThanOrEqual(8192 - 1536);
		expect(trimmed8k.length).toBeGreaterThan(trimmed4k.length);
	});
});

const P0_ALLOWED_TOOL_NAMES = [
	"read_file",
	"write_file",
	"edit_file",
	"get_time",
	"skill_memory_recall",
	"skill_youtube_bgm",
	"web_search",
	"bridge_exec",
	"bridge_cli_run",
	"bridge_browser_tabs",
	"bridge_browser_navigate",
	"bridge_browser_click",
	"bridge_browser_type",
	"bridge_browser_read",
	"bridge_browser_screenshot",
];

function makeLargeToolSpec(name: string, seed: number) {
	return {
		name,
		description:
			`도구 ${seed}번 설명: 웹 환경에서 파일을 읽고 쓰는 작업을 수행합니다. ` +
			"이 도구는 웹 환경에서 파일을 읽고 쓰는 작업을 수행합니다. ".repeat(28) +
			`추가 안내 문장 ${seed}번. `.repeat(12),
		parameters: {
			type: "object",
			properties: {
				path: {
					type: "string",
					description: "파일 경로입니다. ".repeat(18),
				},
				content: {
					type: "string",
					description: "파일 내용입니다. ".repeat(18),
				},
				encoding: {
					type: "string",
					description: "인코딩 옵션입니다. ".repeat(10),
				},
				recursive: {
					type: "boolean",
					description: "하위 항목 포함 여부입니다. ".repeat(10),
				},
			},
			required: ["path"],
		},
	};
}

function makeP0Tools(count: number) {
	return Array.from({ length: count }, (_, i) =>
		makeLargeToolSpec(P0_ALLOWED_TOOL_NAMES[i % 6]!, i),
	);
}

function makeP0Messages() {
	return [
		{ role: "system", content: "시스템 프롬프트 기본 지시사항입니다. ".repeat(300) },
		{ role: "user", content: "안녕 나이아! 오늘 기분 어때?" },
	] as unknown as Parameters<typeof trimMessagesForWebLlmContext>[0];
}

describe("P0: enableTools <tools> block stays within 4096/8192 windows", () => {
	it("unbudgeted 22 large tool schemas + 2.3k system prompt overflow 8192 (the reported 8482 bug)", () => {
		const tools = makeP0Tools(22);
		const messages = makeP0Messages();
		const toolsTokens = estimateWebLlmToolsPromptTokens(
			tools,
			P0_ALLOWED_TOOL_NAMES,
		);
		expect(toolsTokens).toBeGreaterThan(4000);
		const total = estimateWebLlmMessagesTokens(messages) + toolsTokens;
		expect(total).toBeGreaterThan(8192 - 1536);
	});

	it("compact + reservedExtraTokens keeps messages + <tools> within 4096 and 8192", () => {
		const tools = makeP0Tools(22);
		const messages = makeP0Messages();
		for (const contextWindow of [4096, 8192]) {
			const reserveOutputTokens =
				contextWindow === 8192 ? 1536 : 1024;
			const maxToolTokens = resolveMaxWebLlmToolTokens(contextWindow);
			const budgeted = compactToolsForWebLlmContext(
				tools,
				P0_ALLOWED_TOOL_NAMES,
				maxToolTokens,
			);
			expect(budgeted.length).toBeGreaterThan(0);
			const toolsTokens = estimateWebLlmToolsPromptTokens(
				budgeted,
				P0_ALLOWED_TOOL_NAMES,
			);
			expect(toolsTokens).toBeLessThanOrEqual(maxToolTokens);
			const trimmed = trimMessagesForWebLlmContext(messages, contextWindow, {
				reservedExtraTokens: toolsTokens,
			});
			const total =
				estimateWebLlmMessagesTokens(trimmed) + toolsTokens;
			expect(total).toBeLessThanOrEqual(
				contextWindow - reserveOutputTokens,
			);
			expect(trimmed[trimmed.length - 1]?.role).toBe("user");
		}
	});

	it("resolveMaxWebLlmToolTokens caps the tool share per window", () => {
		expect(resolveMaxWebLlmToolTokens(8192)).toBe(1800);
		expect(resolveMaxWebLlmToolTokens(4096)).toBeLessThanOrEqual(800);
		expect(resolveMaxWebLlmToolTokens(4096)).toBeGreaterThan(0);
	});

	it("compact keeps order/priority, filters unknown tools, and preserves required params", () => {
		const tools = makeP0Tools(6);
		const maxFit = estimateWebLlmToolsPromptTokens(
			tools,
			P0_ALLOWED_TOOL_NAMES,
		);
		const kept = compactToolsForWebLlmContext(
			tools,
			P0_ALLOWED_TOOL_NAMES,
			maxFit,
		);
		expect(kept.map((t) => t.name)).toEqual(
			tools.map((t) => t.name),
		);

		const withUnknown = [
			...tools,
			{ name: "evil_tool", description: "x".repeat(500), parameters: {} },
		];
		const filtered = compactToolsForWebLlmContext(
			withUnknown,
			P0_ALLOWED_TOOL_NAMES,
			maxFit * 2,
		);
		expect(filtered.some((t) => t.name === "evil_tool")).toBe(false);
		expect(
			compactToolsForWebLlmContext(tools, [], maxFit * 2),
		).toEqual([]);
		expect(compactToolsForWebLlmContext(tools, P0_ALLOWED_TOOL_NAMES, 0)).toEqual(
			[],
		);

		const tiny = compactToolsForWebLlmContext(
			tools,
			P0_ALLOWED_TOOL_NAMES,
			600,
		);
		expect(tiny.length).toBeGreaterThan(0);
		expect(tiny.length).toBeLessThan(tools.length);
		const originalNames = tools.map((t) => t.name);
		expect(tiny.map((t) => t.name)).toEqual(
			originalNames.slice(0, tiny.length),
		);
		for (const tool of tiny) {
			const params = tool.parameters as {
				properties?: Record<string, unknown>;
				required?: unknown;
			} | null;
			if (params && typeof params === "object" && params.properties) {
				expect(
					(params.required as string[]).every((r) => r in params.properties!),
				).toBe(true);
			}
		}
	});

	it("estimate matches the exact provider <tools> text plus headroom", () => {
		const tools = makeP0Tools(3);
		const text = buildWebLlmToolsPromptText(tools, P0_ALLOWED_TOOL_NAMES);
		expect(text).toContain("<tools>");
		expect(text).toContain("</tools>");
		for (const tool of tools) {
			expect(text).toContain(`"name":"${tool.name}"`);
		}
		expect(estimateWebLlmToolsPromptTokens(tools, P0_ALLOWED_TOOL_NAMES)).toBe(
			estimateWebLlmTextTokens(text) + 64,
		);
		expect(
			estimateWebLlmToolsPromptTokens(
				[{ name: "nope_unknown_xyz", description: "d", parameters: {} }],
				P0_ALLOWED_TOOL_NAMES,
			),
		).toBe(0);
		expect(filterWebLlmToolsForPrompt(undefined, P0_ALLOWED_TOOL_NAMES)).toEqual(
			[],
		);
	});

	it("reservedExtraTokens shrinks the message budget", () => {
		const messages = makeP0Messages();
		const plain = trimMessagesForWebLlmContext(messages, 4096);
		const reserved = trimMessagesForWebLlmContext(messages, 4096, {
			reservedExtraTokens: 2000,
		});
		expect(estimateWebLlmMessagesTokens(reserved)).toBeLessThanOrEqual(
			estimateWebLlmMessagesTokens(plain),
		);
		expect(estimateWebLlmMessagesTokens(reserved)).toBeLessThanOrEqual(
			4096 - 1024 - 2000,
		);
	});
});

describe("P1: CreateMLCEngine Cache.add retry + IndexedDB fallback", () => {
	const cacheAddError = () =>
		new Error(
			"Failed to execute 'add' on 'Cache': Cache.add() encountered a network error",
		);

	it("classifies cache/network failures, never device failures", () => {
		expect(isWebLlmCacheNetworkError(cacheAddError())).toBe(true);
		expect(
			isWebLlmCacheNetworkError(
				"fetch failed for https://huggingface.co/.../params_shard_0.bin",
			),
		).toBe(true);
		expect(
			isWebLlmCacheNetworkError(
				Object.assign(new Error("WebGPU is not available"), {
					name: "WebGPUNotAvailableError",
				}),
			),
		).toBe(false);
		expect(
			isWebLlmCacheNetworkError("ShaderF16SupportError: no f16"),
		).toBe(false);
		expect(isWebLlmCacheNetworkError(undefined)).toBe(false);
		expect(
			isWebLlmCacheNetworkError(
				`Error: ${"a".repeat(10)} Cache.add() failed but WebGPU device lost`,
			),
		).toBe(false);
	});

	it("succeeds after one transient Cache.add failure without appConfig", async () => {
		const { createWebLLMEngine } = await import("../webllm-engine");
		createMLCEngineMock.mockClear();
		createMLCEngineMock
			.mockRejectedValueOnce(cacheAddError())
			.mockResolvedValueOnce({ fake: "engine-retry" });

		const engine = await createWebLLMEngine(
			"Qwen3.5-4B-q4f32_1-MLC",
			() => {},
			{ contextWindow: 8192 },
		);
		expect(engine).toEqual({ fake: "engine-retry" });
		expect(createMLCEngineMock).toHaveBeenCalledTimes(2);
		for (const call of createMLCEngineMock.mock.calls) {
			expect(call[1]).not.toHaveProperty("appConfig");
			expect(call[2]).toEqual({ context_window_size: 8192 });
		}
	});

	it("falls back to an IndexedDB appConfig when Cache.add keeps failing", async () => {
		const { createWebLLMEngine } = await import("../webllm-engine");
		createMLCEngineMock.mockClear();
		createMLCEngineMock
			.mockRejectedValueOnce(cacheAddError())
			.mockRejectedValueOnce(cacheAddError())
			.mockResolvedValueOnce({ fake: "engine-idb" });

		const engine = await createWebLLMEngine(
			"Qwen3.5-4B-q4f32_1-MLC",
			() => {},
			{ contextWindow: 8192 },
		);
		expect(engine).toEqual({ fake: "engine-idb" });
		expect(createMLCEngineMock).toHaveBeenCalledTimes(3);
		const fallbackConfig = createMLCEngineMock.mock.calls[2]?.[1] as {
			appConfig?: { cacheBackend?: string; model_list?: unknown };
		};
		expect(fallbackConfig?.appConfig?.cacheBackend).toBe("indexeddb");
		expect(fallbackConfig?.appConfig?.model_list).toEqual([
			{ model: "mock-model-entry" },
		]);
		expect(createMLCEngineMock.mock.calls[2]?.[2]).toEqual({
			context_window_size: 8192,
		});
	});

	it("never retries device-unsupported errors", async () => {
		const { createWebLLMEngine } = await import("../webllm-engine");
		createMLCEngineMock.mockClear();
		const gpuError = Object.assign(
			new Error("WebGPU is not available on this device"),
			{ name: "WebGPUNotAvailableError" },
		);
		createMLCEngineMock.mockRejectedValueOnce(gpuError);

		await expect(
			createWebLLMEngine("Qwen3.5-4B-q4f16_1-MLC", () => {}, {
				contextWindow: 4096,
			}),
		).rejects.toBe(gpuError);
		expect(createMLCEngineMock).toHaveBeenCalledTimes(1);
	});

	it("throws a NetworkCacheError when every attempt fails", async () => {
		const { createWebLLMEngine } = await import("../webllm-engine");
		createMLCEngineMock.mockClear();
		createMLCEngineMock
			.mockRejectedValueOnce(cacheAddError())
			.mockRejectedValueOnce(cacheAddError())
			.mockRejectedValueOnce(cacheAddError());

		const failure = await createWebLLMEngine(
			"Qwen3.5-4B-q4f32_1-MLC",
			() => {},
			{ contextWindow: 8192 },
		).catch((err: unknown) => err as Error);
		expect(failure).toBeInstanceOf(Error);
		expect(failure.name).toBe(WEB_LLM_NETWORK_CACHE_ERROR_NAME);
		expect(failure.message).toContain("Cache.add()");
		expect(createMLCEngineMock).toHaveBeenCalledTimes(3);
	});
});

describe("P0: agent-worker webllm branch budgets opts.tools before the provider call", () => {
	it("passes compacted tools and reserved trimming so messages + tools fit 8192", async () => {
		vi.resetModules();
		createMLCEngineMock.mockClear();
		startBrowserAgentMock.mockClear();
		makeWebLLMProviderMock.mockClear();
		compactMock.mockClear();

		const outer = new MessageChannel();
		const inner = new MessageChannel();
		const worker = Object.assign(new EventTarget(), { postMessage: vi.fn() });
		const notFound = async () => {
			throw new DOMException("missing", "NotFoundError");
		};

		vi.stubEnv("MODE", "web");
		vi.stubEnv("VITE_NAIA_KIOSK_DEMO", "0");
		vi.stubEnv("VITE_NAIA_WEB_LLM", "webllm");
		vi.stubGlobal("self", worker);
		vi.stubGlobal(
			"MessageChannel",
			function () {
				return inner;
			},
		);
		vi.stubGlobal("navigator", {
			storage: {
				getDirectory: vi.fn(async () => ({
					getDirectoryHandle: notFound,
					getFileHandle: notFound,
				})),
			},
		});

		try {
			await import("../agent-worker");
			worker.dispatchEvent(
				new MessageEvent("message", {
					data: {
						kind: "naia-agent-connect",
						model: WEB_LLM_MODEL_ID,
						profile: "standard-8gb",
						contextWindow: 8192,
					},
					ports: [outer.port1],
				}),
			);

			await vi.waitFor(() => {
				expect(createMLCEngineMock).toHaveBeenCalledTimes(1);
			});

			const agentOpts = startBrowserAgentMock.mock.calls[0]?.[0] as
				| {
						provider: {
							chat: (
								config: { provider: string; model: string },
								messages: unknown[],
								opts?: unknown,
							) => AsyncIterable<unknown>;
						};
				  }
				| undefined;
			expect(agentOpts?.provider).toBeDefined();

			const tools = makeP0Tools(22);
			const messages = makeP0Messages();
			const stream = agentOpts!.provider.chat(
				{ provider: "webllm", model: WEB_LLM_MODEL_ID },
				messages,
				{ tools },
			);
			for await (const _chunk of stream) {
				// consume stream
			}

			const providerInstance = makeWebLLMProviderMock.mock.results[0]
				?.value as
				| { chat: ReturnType<typeof vi.fn> }
				| undefined;
			expect(providerInstance?.chat).toBeDefined();
			const [passedConfig, passedMessages, passedOpts] =
				providerInstance!.chat.mock.calls[0] ?? [];
			expect(passedConfig).toMatchObject({ provider: "webllm" });
			const budgetedTools = (
				passedOpts as {
					tools?: Array<{ name: string }>;
				}
			)?.tools;
			expect(Array.isArray(budgetedTools)).toBe(true);
			expect(budgetedTools!.length).toBeGreaterThan(0);
			expect(budgetedTools!.length).toBeLessThan(tools.length);
			const toolsTokens = estimateWebLlmToolsPromptTokens(
				budgetedTools as Parameters<typeof compactToolsForWebLlmContext>[0],
				P0_ALLOWED_TOOL_NAMES,
			);
			const total =
				estimateWebLlmMessagesTokens(
					passedMessages as Parameters<typeof estimateWebLlmMessagesTokens>[0],
				) + toolsTokens;
			expect(total).toBeLessThanOrEqual(8192 - 1536);
		} finally {
			outer.port1.close();
			outer.port2.close();
			inner.port1.close();
			inner.port2.close();
		}
	});
});
