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
	computeWebLlmCompactionThreshold,
	estimateWebLlmMessageTokens,
	estimateWebLlmMessagesTokens,
	trimMessagesForWebLlmContext,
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
