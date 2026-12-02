// @vitest-environment jsdom
import {
	act,
	cleanup,
	fireEvent,
	render,
	screen,
	waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AX_DASHBOARD_TOOLS } from "../../../apps/ax-dashboard/ax-tool-specs";
import { consumePendingAxVibePath } from "../../../apps/ax-dashboard/ax-vibe-open";
import { WEB_WORKSPACE_OPEN_FILE_EVENT } from "../../../apps/workspace/WebWorkspace";
import { ChatArea } from "../../../components/ChatArea";
import { ChatMarkdown } from "../../../components/ChatMarkdown";
import { appRegistry } from "../../app-registry";
import { sendAppToolResult } from "../../chat-service";
import type { AgentResponseChunk } from "../../types";
import { useAppStore } from "../../../stores/app";
import { buildVivariCodexDeveloperInstructions } from "../vivari-adk-skills";
import {
	type CodexAppServerLike,
	createVivariCodexEngine,
} from "../vivari-codex-engine";
import { setWebAssetsModeForTests } from "../web-assets";
import { createMemoryWebFs } from "../web-fs";

let capturedOnChunk: ((chunk: AgentResponseChunk) => void) | null = null;
const capturedRequestIds: string[] = [];

vi.mock("../../chat-service", () => ({
	sendChatMessage: vi.fn().mockImplementation(
		(opts: {
			requestId: string;
			onChunk: (chunk: AgentResponseChunk) => void;
		}) => {
			capturedOnChunk = opts.onChunk;
			capturedRequestIds.push(opts.requestId);
			return Promise.resolve();
		},
	),
	cancelChat: vi.fn().mockResolvedValue(undefined),
	directToolCall: vi.fn().mockResolvedValue({ success: false }),
	fetchAgentSkills: vi.fn().mockResolvedValue([]),
	sendAppSkills: vi.fn().mockResolvedValue(true),
	sendAppSkillsClear: vi.fn().mockResolvedValue(true),
	sendApprovalResponse: vi.fn().mockResolvedValue(undefined),
	sendAppToolResult: vi.fn().mockResolvedValue(undefined),
	configureSpeechProfile: vi.fn().mockResolvedValue(undefined),
	yieldSpeechActivity: vi.fn().mockResolvedValue(undefined),
	controlSpeechActivity: vi.fn().mockResolvedValue(undefined),
	stopSpeechActivity: vi.fn().mockResolvedValue(undefined),
	isNewCore: vi.fn(() => false),
}));

vi.mock("@tauri-apps/plugin-store", () => {
	const store = {
		get: vi.fn().mockResolvedValue(null),
		set: vi.fn().mockResolvedValue(undefined),
		delete: vi.fn().mockResolvedValue(undefined),
	};
	return { load: vi.fn().mockResolvedValue(store) };
});

vi.mock("@tauri-apps/api/core", () => ({
	invoke: (command: string, args?: { name?: string }) => {
		if (command === "secure_store_get") {
			const fixture = JSON.parse(localStorage.getItem("naia-config") || "{}");
			return Promise.resolve(fixture[args?.name ?? ""] ?? null);
		}
		return Promise.resolve(undefined);
	},
}));

vi.mock("@tauri-apps/api/event", () => ({
	listen: vi.fn().mockResolvedValue(() => {}),
	emit: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("../../gateway-sessions", () => ({
	getGatewayHistory: vi.fn().mockResolvedValue([]),
	resetGatewaySession: vi.fn().mockResolvedValue(true),
	patchGatewaySession: vi.fn().mockResolvedValue(true),
}));

vi.mock("../../bgm-sidecar-url", () => ({
	ensureBgmSidecar: vi.fn().mockResolvedValue("http://localhost:18791"),
	bgmSidecarBaseUrl: () => "http://localhost:18791",
	BGM_SIDECAR_BASE_URL: "http://localhost:18791",
}));

vi.mock("../../tts/synthesize", () => ({
	synthesizeTts: vi.fn().mockResolvedValue({ audioBase64: "x", costUsd: 0 }),
	streamsAvatarPcm: vi.fn(() => false),
}));

vi.mock("../../app-loader", () => ({
	ensureStoreAppVerificationFresh: vi.fn().mockResolvedValue(true),
}));

vi.stubGlobal(
	"Audio",
	class {
		src = "";
		play() {
			return Promise.resolve();
		}
	},
);

Element.prototype.scrollIntoView = vi.fn();

async function flush(): Promise<void> {
	for (let i = 0; i < 12; i++) await Promise.resolve();
}

function makeFakeServer() {
	let threadSeq = 0;
	let turnSeq = 0;
	const requests: Array<{ method: string; params?: Record<string, unknown> }> =
		[];
	let handler:
		| ((event: { method: string; params: Record<string, unknown> }) => void)
		| null = null;
	const server: CodexAppServerLike = {
		async request(req) {
			requests.push(req);
			if (req.method === "thread/start") {
				threadSeq += 1;
				return { thread: { id: `th-${threadSeq}` } };
			}
			if (req.method === "turn/start") {
				turnSeq += 1;
				return { turn: { id: `tu-${turnSeq}` } };
			}
			return {};
		},
		setEventHandler(fn) {
			handler = fn;
		},
		setSessionOptions() {},
		set_code_executor() {},
		free() {},
	};
	return {
		server,
		requests,
		emit(method: string, params: Record<string, unknown>) {
			handler?.({ method, params });
		},
	};
}

function turnStartInputs(
	requests: Array<{ method: string; params?: Record<string, unknown> }>,
): string[] {
	return requests
		.filter((r) => r.method === "turn/start")
		.map((r) => {
			const input =
				(r.params?.input as Array<{ type?: string; text?: string }> | undefined) ??
				[];
			return input.map((item) => item.text ?? "").join("\n");
		});
}

describe("Wave 4.20e: Chat jump fix & Web Codex new-thread history seeding", () => {
	beforeEach(() => {
		localStorage.setItem(
			"naia-config",
			JSON.stringify({
				apiKey: "test-key",
				provider: "gemini",
				model: "gemini-2.5-flash",
			}),
		);
		localStorage.setItem("naia-adk-path", "/tmp/w420e-test-adk");
		consumePendingAxVibePath();
		setWebAssetsModeForTests(false);
		useAppStore.getState().setActiveApp("workspace");
	});

	afterEach(() => {
		cleanup();
		capturedOnChunk = null;
		capturedRequestIds.length = 0;
		vi.mocked(sendAppToolResult).mockClear();
		consumePendingAxVibePath();
		setWebAssetsModeForTests(null);
		localStorage.removeItem("naia-config");
		localStorage.removeItem("naia-adk-path");
		appRegistry.unregister("ax-dashboard");
		appRegistry.unregister("workspace");
	});

	it("1. ChatArea does not auto-switch to ax-dashboard for doc/office/schedule_list tools, but preserves schedule write & other app auto-switch", async () => {
		appRegistry.register({
			id: "ax-dashboard",
			name: "AX Dashboard",
			icon: "📊",
			center: () => null,
			source: "code",
			tools: AX_DASHBOARD_TOOLS.map((t) => ({
				name: t.name,
				description: t.description,
				parameters: t.parameters,
			})),
		});
		appRegistry.register({
			id: "workspace",
			name: "Workspace",
			icon: "📁",
			center: () => null,
			source: "code",
			tools: [
				{
					name: "skill_workspace_edit_open_file",
					description: "Open file in workspace",
					parameters: { type: "object", properties: {} },
				},
			],
		});

		render(<ChatArea />);
		const input = screen.getByPlaceholderText(/메시지|message/i);
		fireEvent.change(input, { target: { value: "문서 작업해줘" } });
		fireEvent.keyDown(input, { key: "Enter" });
		await waitFor(() => expect(capturedOnChunk).not.toBeNull());
		const requestId = capturedRequestIds[capturedRequestIds.length - 1];

		const nonSwitchingTools = [
			"skill_ax_doc_list",
			"skill_ax_doc_read",
			"skill_ax_doc_write",
			"skill_ax_doc_delete",
			"skill_ax_doc_note_add",
			"skill_ax_hwp_read",
			"skill_ax_hwpx_fill",
			"skill_ax_xlsx_read",
			"skill_ax_xlsx_write",
			"skill_ax_pptx_read",
			"skill_ax_pptx_write",
			"skill_ax_schedule_list",
			"skill_memory_save",
			"skill_memory_search",
			"skill_kb_compile",
			"skill_kb_search",
		];

		for (const toolName of nonSwitchingTools) {
			useAppStore.getState().setActiveApp("workspace");
			act(() => {
				capturedOnChunk?.({
					type: "app_tool_call",
					requestId,
					toolCallId: `tc-${toolName}`,
					toolName,
					args: {},
				} as AgentResponseChunk);
			});
			expect(
				useAppStore.getState().activeApp,
				`Expected ${toolName} NOT to auto-switch to ax-dashboard`,
			).toBe("workspace");
		}

		// Schedule write tools MUST still auto-switch to ax-dashboard
		for (const schedTool of [
			"skill_ax_schedule_upsert",
			"skill_ax_schedule_complete",
			"skill_ax_schedule_delete",
		]) {
			useAppStore.getState().setActiveApp("workspace");
			act(() => {
				capturedOnChunk?.({
					type: "app_tool_call",
					requestId,
					toolCallId: `tc-${schedTool}`,
					toolName: schedTool,
					args: { title: "회의" },
				} as AgentResponseChunk);
			});
			expect(
				useAppStore.getState().activeApp,
				`Expected ${schedTool} to auto-switch to ax-dashboard`,
			).toBe("ax-dashboard");
		}

		// Non-ax-dashboard app tool MUST still auto-switch
		useAppStore.getState().setActiveApp("ax-dashboard");
		act(() => {
			capturedOnChunk?.({
				type: "app_tool_call",
				requestId,
				toolCallId: "tc-ws-open",
				toolName: "skill_workspace_edit_open_file",
				args: {},
			} as AgentResponseChunk);
		});
		expect(useAppStore.getState().activeApp).toBe("workspace");
	});

	it("2. ChatMarkdown opens .html links (markdown, plain-text, inline code) directly in workspace Explorer without switching to ax-dashboard", () => {
		setWebAssetsModeForTests(true);
		const opened: string[] = [];
		const onOpenWs = (e: Event) => {
			const detail = (e as CustomEvent<{ path?: string }>).detail;
			if (detail?.path) opened.push(detail.path);
		};
		window.addEventListener(WEB_WORKSPACE_OPEN_FILE_EVENT, onOpenWs);
		try {
			// Markdown link
			useAppStore.getState().setActiveApp("chat");
			render(
				<ChatMarkdown>{"[미리보기](/work/vibe/seraphina.html)"}</ChatMarkdown>,
			);
			const link = screen.getByRole("link", { name: "미리보기" });
			const clickEvent = new MouseEvent("click", {
				bubbles: true,
				cancelable: true,
			});
			link.dispatchEvent(clickEvent);
			expect(clickEvent.defaultPrevented).toBe(true);
			expect(useAppStore.getState().activeApp).toBe("workspace");
			expect(opened).toContain("opfs://naia-adk/work/vibe/seraphina.html");
			expect(consumePendingAxVibePath()).toBeNull();

			// Inline code link
			cleanup();
			opened.length = 0;
			useAppStore.getState().setActiveApp("chat");
			render(
				<ChatMarkdown>{"대시보드: `work/vibe/dashboard.html`"}</ChatMarkdown>,
			);
			fireEvent.click(
				screen.getByRole("button", { name: "work/vibe/dashboard.html" }),
			);
			expect(useAppStore.getState().activeApp).toBe("workspace");
			expect(opened).toEqual(["opfs://naia-adk/work/vibe/dashboard.html"]);
			expect(consumePendingAxVibePath()).toBeNull();
		} finally {
			window.removeEventListener(WEB_WORKSPACE_OPEN_FILE_EVENT, onOpenWs);
		}
	});

	it("3. vivari-adk-skills developer instructions reference work/..., 탐색기, and 3 AX Dashboard tabs (일정, 작업, 결정)", async () => {
		const fs = createMemoryWebFs();
		const instructions = await buildVivariCodexDeveloperInstructions(fs);
		expect(instructions).not.toContain("ax/docs/");
		expect(instructions).not.toContain("AX 대시보드 → 문서 탭");
		expect(instructions).toContain("work/");
		expect(instructions).toContain("탐색기");
		expect(instructions).toContain("일정 (schedules)");
		expect(instructions).toContain("작업 (tasks)");
		expect(instructions).toContain("결정 (decisions)");
	});

	it("4. vivari-codex-engine injects [Recent Conversation History] on new thread (!threadId), skips on reused thread, and re-injects after thread reset", async () => {
		let devInstructionVersion = "v1";
		const { server, requests, emit } = makeFakeServer();
		const persisted: Array<{ role: string; content: string }> = [];
		const engine = createVivariCodexEngine({
			origin: "test-double",
			createAppServer: () => server,
			getSession: () => ({ token: "tok-1" }),
			emit: () => {},
			fs: createMemoryWebFs(),
			buildInstructions: async () => `instructions-${devInstructionVersion}`,
			appendConversationMessages: async (_sid, msgs) => {
				for (const m of msgs) {
					persisted.push({ role: m.role, content: m.content });
				}
			},
		});

		try {
			// Turn 1: fresh thread (!threadId) after reload with prior history + system/empty messages
			engine.sendLine(
				JSON.stringify({
					type: "chat_request",
					requestId: "req-1",
					sessionId: "sess-hist",
					messages: [
						{ role: "system", content: "system prompt should be ignored" },
						{ role: "user", content: "   " },
						{ role: "user", content: "예산안 검토해줘" },
						{ role: "assistant", content: "총 7건의 위반·오류를 찾았습니다." },
						{ role: "user", content: "방금 찾은 오류 중 상품권 항목만 정리해줘" },
					],
				}),
			);
			await flush();

			const inputsAfterTurn1 = turnStartInputs(requests);
			expect(inputsAfterTurn1).toHaveLength(1);
			expect(inputsAfterTurn1[0]).toContain("[Recent Conversation History]");
			expect(inputsAfterTurn1[0]).toContain("User: 예산안 검토해줘");
			expect(inputsAfterTurn1[0]).toContain(
				"Assistant: 총 7건의 위반·오류를 찾았습니다.",
			);
			expect(inputsAfterTurn1[0]).not.toContain("system prompt should be ignored");
			expect(inputsAfterTurn1[0]).toContain(
				"[User Message]\n방금 찾은 오류 중 상품권 항목만 정리해줘",
			);

			emit("item/agentMessage/delta", {
				threadId: "th-1",
				turnId: "tu-1",
				delta: "문화상품권 50,000원은 편성 불가 항목입니다.",
			});
			emit("turn/completed", {
				threadId: "th-1",
				turn: { id: "tu-1", status: "completed" },
			});
			await flush();

			// Persisted user message must remain clean (no history prefix)
			expect(persisted[0]?.content).toBe(
				"방금 찾은 오류 중 상품권 항목만 정리해줘",
			);

			// Turn 2: same threadId reused -> MUST NOT duplicate [Recent Conversation History]
			engine.sendLine(
				JSON.stringify({
					type: "chat_request",
					requestId: "req-2",
					sessionId: "sess-hist",
					messages: [
						{ role: "user", content: "예산안 검토해줘" },
						{ role: "assistant", content: "총 7건의 위반·오류를 찾았습니다." },
						{ role: "user", content: "방금 찾은 오류 중 상품권 항목만 정리해줘" },
						{
							role: "assistant",
							content: "문화상품권 50,000원은 편성 불가 항목입니다.",
						},
						{ role: "user", content: "다과비 단가도 알려줘" },
					],
				}),
			);
			await flush();

			const inputsAfterTurn2 = turnStartInputs(requests);
			expect(inputsAfterTurn2).toHaveLength(2);
			expect(inputsAfterTurn2[1]).not.toContain("[Recent Conversation History]");
			expect(inputsAfterTurn2[1]).toContain("[User Message]\n다과비 단가도 알려줘");

			emit("item/agentMessage/delta", {
				threadId: "th-1",
				turnId: "tu-2",
				delta: "1인 3,000원 이하입니다.",
			});
			emit("turn/completed", {
				threadId: "th-1",
				turn: { id: "tu-2", status: "completed" },
			});
			await flush();

			// Turn 3: instructions change (e.g., app install) resets threadId -> new thread MUST seed history
			devInstructionVersion = "v2";
			engine.sendLine(
				JSON.stringify({
					type: "chat_request",
					requestId: "req-3",
					sessionId: "sess-hist",
					messages: [
						{ role: "user", content: "예산안 검토해줘" },
						{ role: "assistant", content: "총 7건의 위반·오류를 찾았습니다." },
						{ role: "user", content: "다과비 단가도 알려줘" },
						{ role: "assistant", content: "1인 3,000원 이하입니다." },
						{ role: "user", content: "최종 요약표 만들어줘" },
					],
				}),
			);
			await flush();

			const inputsAfterTurn3 = turnStartInputs(requests);
			expect(inputsAfterTurn3).toHaveLength(3);
			expect(inputsAfterTurn3[2]).toContain("[Recent Conversation History]");
			expect(inputsAfterTurn3[2]).toContain("Assistant: 1인 3,000원 이하입니다.");
			expect(inputsAfterTurn3[2]).toContain("[User Message]\n최종 요약표 만들어줘");
		} finally {
			engine.dispose();
		}
	});

	it("4b. vivari-codex-engine caps injected prior history at 10 messages and 6000 chars", async () => {
		const { server, requests } = makeFakeServer();
		const engine = createVivariCodexEngine({
			origin: "test-double",
			createAppServer: () => server,
			getSession: () => ({ token: "tok-cap" }),
			emit: () => {},
			fs: createMemoryWebFs(),
		});

		try {
			const manyMessages: Array<{ role: "user" | "assistant"; content: string }> =
				[];
			for (let i = 1; i <= 14; i++) {
				manyMessages.push({
					role: i % 2 === 1 ? "user" : "assistant",
					content: `turn-${i}-${"X".repeat(900)}`,
				});
			}
			manyMessages.push({ role: "user", content: "마지막 질문" });

			engine.sendLine(
				JSON.stringify({
					type: "chat_request",
					requestId: "req-cap",
					sessionId: "sess-cap",
					messages: manyMessages,
				}),
			);
			await flush();

			const sent = turnStartInputs(requests)[0] ?? "";
			expect(sent).toContain("[Recent Conversation History]");
			// Oldest turns must be dropped due to 10-message & 6000-char caps
			expect(sent).not.toContain("turn-1-");
			expect(sent).not.toContain("turn-4-");
			// Most recent prior turn must be present
			expect(sent).toContain("turn-14-");
			// History block itself must stay within 6000 chars + header
			const histSection = sent.split("[Current Time]")[0] ?? "";
			expect(histSection.length).toBeLessThanOrEqual(6100);
		} finally {
			engine.dispose();
		}
	});
});
