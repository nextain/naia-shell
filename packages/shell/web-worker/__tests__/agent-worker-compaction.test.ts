import { afterEach, describe, expect, it, vi } from "vitest";

const startBrowserAgentMock = vi.fn((_opts?: unknown) => ({ stop: vi.fn() }));
const makeAnchoredBrowserCompactionMock = vi.fn((opts?: unknown) => ({
	__mockCompaction: true,
	opts,
	compact: vi.fn(async () => ({ recap: "", droppedCount: 0 })),
}));

vi.mock("@naia-agent/composition/browser-agent.js", () => ({
	BROWSER_READ_TOOL_NAMES: ["read_file"],
	DEFAULT_CONVERSATION_MAX_TOKENS: 64_000,
	makeAnchoredBrowserCompaction: makeAnchoredBrowserCompactionMock,
	makeBrowserReadTools: vi.fn(() => ({
		specs: () => [],
		execute: vi.fn(async () => ({ output: "" })),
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

const withWebAppToolsMock = vi.fn((base: unknown) => base);
const withWebMemoryKnowledgeToolsMock = vi.fn((base: unknown) => base);

vi.mock("../web-app-tools", () => ({
	WEB_APP_TOOL_NAMES: ["get_time"],
	WEB_TIME_TOOL_NAME: "get_time",
	makeWebTimeExecutor: vi.fn(() => ({
		specs: () => [],
		execute: vi.fn(async () => ({ output: "" })),
	})),
	withWebAppTools: withWebAppToolsMock,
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
	withWebMemoryKnowledgeTools: withWebMemoryKnowledgeToolsMock,
}));

async function bootAgentWorker(kioskDemo: "0" | "1") {
	vi.resetModules();
	startBrowserAgentMock.mockClear();
	makeAnchoredBrowserCompactionMock.mockClear();
	withWebAppToolsMock.mockClear();
	withWebMemoryKnowledgeToolsMock.mockClear();

	const outer = new MessageChannel();
	const inner = new MessageChannel();
	const worker = Object.assign(new EventTarget(), { postMessage: vi.fn() });
	const notFound = async () => {
		throw new DOMException("missing", "NotFoundError");
	};

	vi.stubEnv("MODE", "web");
	vi.stubEnv("VITE_NAIA_KIOSK_DEMO", kioskDemo);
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

describe("agent-worker compaction wiring", () => {
	afterEach(() => {
		vi.unstubAllGlobals();
		vi.unstubAllEnvs();
	});

	it("passes OPFS-backed compaction and 70% threshold (44,800) to startBrowserAgent in normal mode", async () => {
		const env = await bootAgentWorker("0");
		try {
			expect(makeAnchoredBrowserCompactionMock).toHaveBeenCalledTimes(1);
			const compactionOpts = makeAnchoredBrowserCompactionMock.mock
				.calls[0]?.[0] as
				| { loadState?: unknown; saveState?: unknown }
				| undefined;
			expect(compactionOpts).toBeDefined();
			expect(typeof compactionOpts?.loadState).toBe("function");
			expect(typeof compactionOpts?.saveState).toBe("function");

			expect(startBrowserAgentMock).toHaveBeenCalledTimes(1);
			const agentOpts = startBrowserAgentMock.mock.calls[0]?.[0] as
				| { compaction?: unknown; compactThresholdTokens?: number }
				| undefined;
			expect(agentOpts?.compaction).toBe(
				makeAnchoredBrowserCompactionMock.mock.results[0]?.value,
			);
			expect(agentOpts?.compactThresholdTokens).toBe(44_800);
			expect(withWebAppToolsMock).toHaveBeenCalledTimes(1);
			expect(withWebMemoryKnowledgeToolsMock).toHaveBeenCalledTimes(1);
		} finally {
			env.cleanup();
		}
	});

	it("preserves shell-delegated AX approval tools alongside OPFS compaction in normal mode", async () => {
		const env = await bootAgentWorker("0");
		try {
			const agentOpts = startBrowserAgentMock.mock.calls[0]?.[0] as
				| {
						compaction?: unknown;
						compactThresholdTokens?: number;
						toolExecutor?: {
							execute: (
								call: { id: string; name: string; args: Record<string, unknown> },
								opts: { requestId?: string },
							) => Promise<{ output: string; isError?: boolean }>;
						};
				  }
				| undefined;
			expect(agentOpts?.compactThresholdTokens).toBe(44_800);
			expect(withWebAppToolsMock).toHaveBeenCalledTimes(1);
			expect(withWebMemoryKnowledgeToolsMock).toHaveBeenCalledTimes(1);
			expect(agentOpts?.compaction).toBeDefined();
			expect(agentOpts?.toolExecutor).toBeDefined();

			const received: Array<Record<string, unknown>> = [];
			env.outerPort2.onmessage = (ev) => {
				const msg = JSON.parse(String(ev.data)) as Record<string, unknown>;
				received.push(msg);
				if (msg.type === "app_tool_call" && msg.toolCallId === "ax-merge-1") {
					env.outerPort2.postMessage(
						JSON.stringify({
							type: "app_tool_result",
							toolCallId: "ax-merge-1",
							result: "approved",
							success: true,
						}),
					);
				}
			};

			const result = await agentOpts!.toolExecutor!.execute(
				{ id: "ax-merge-1", name: "skill_ax_doc_write", args: { path: "doc.md" } },
				{ requestId: "req-merge-1" },
			);
			expect(result).toEqual({ output: "approved", isError: false });
			expect(received).toContainEqual({
				type: "app_tool_call",
				requestId: "req-merge-1",
				toolCallId: "ax-merge-1",
				toolName: "skill_ax_doc_write",
				args: { path: "doc.md" },
			});
		} finally {
			env.cleanup();
		}
	});

	it("passes in-memory-only compaction (no OPFS persistence) in kiosk demo mode", async () => {
		const env = await bootAgentWorker("1");
		try {
			expect(makeAnchoredBrowserCompactionMock).toHaveBeenCalledTimes(1);
			const compactionOpts = makeAnchoredBrowserCompactionMock.mock
				.calls[0]?.[0] as
				| { loadState?: unknown; saveState?: unknown }
				| undefined;
			expect(compactionOpts?.loadState).toBeUndefined();
			expect(compactionOpts?.saveState).toBeUndefined();
			expect(withWebAppToolsMock).not.toHaveBeenCalled();
			expect(withWebMemoryKnowledgeToolsMock).not.toHaveBeenCalled();

			expect(startBrowserAgentMock).toHaveBeenCalledTimes(1);
			const agentOpts = startBrowserAgentMock.mock.calls[0]?.[0] as
				| { compaction?: unknown; compactThresholdTokens?: number }
				| undefined;
			expect(agentOpts?.compaction).toBe(
				makeAnchoredBrowserCompactionMock.mock.results[0]?.value,
			);
			expect(agentOpts?.compactThresholdTokens).toBe(44_800);
		} finally {
			env.cleanup();
		}
	});
});
