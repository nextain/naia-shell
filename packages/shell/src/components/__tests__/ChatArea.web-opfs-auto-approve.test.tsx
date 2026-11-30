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
import { sendApprovalResponse } from "../../lib/chat-service";
import type { AgentResponseChunk } from "../../lib/types";
import {
	getSharedChatCodeApprovalManager,
	resetSharedChatCodeApprovalManagerForTest,
} from "../../lib/web-runtime/chat-code-approval";
import { VIVARI_WORKSPACE_WRITE_TOOL } from "../../lib/web-runtime/vivari-workspace-rpc";
import { setWebAssetsModeForTests } from "../../lib/web-runtime/web-assets";
import { useChatStore } from "../../stores/chat";
import { ChatArea } from "../ChatArea";

let capturedOnChunk: ((chunk: AgentResponseChunk) => void) | null = null;
const capturedRequestIds: string[] = [];

vi.mock("../../lib/chat-service", () => ({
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
vi.mock("../../lib/gateway-sessions", () => ({
	getGatewayHistory: vi.fn().mockResolvedValue([]),
	resetGatewaySession: vi.fn().mockResolvedValue(true),
	patchGatewaySession: vi.fn().mockResolvedValue(true),
}));
vi.mock("../../lib/bgm-sidecar-url", () => ({
	ensureBgmSidecar: vi.fn().mockResolvedValue("http://localhost:18791"),
	bgmSidecarBaseUrl: () => "http://localhost:18791",
	BGM_SIDECAR_BASE_URL: "http://localhost:18791",
}));
vi.mock("../../lib/tts/synthesize", () => ({
	synthesizeTts: vi.fn().mockResolvedValue({ audioBase64: "x", costUsd: 0 }),
	streamsAvatarPcm: vi.fn(() => false),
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

async function startWebTurn(): Promise<string> {
	render(<ChatArea />);
	const input = screen.getByPlaceholderText(/메시지|message/i);
	fireEvent.change(input, { target: { value: "파일 작성해줘" } });
	fireEvent.keyDown(input, { key: "Enter" });
	await waitFor(() => expect(capturedOnChunk).not.toBeNull());
	setWebAssetsModeForTests(true);
	return capturedRequestIds[capturedRequestIds.length - 1];
}

describe("Web OPFS sandbox auto-approve and session-allow policy", () => {
	beforeEach(() => {
		resetSharedChatCodeApprovalManagerForTest();
		localStorage.setItem(
			"naia-config",
			JSON.stringify({
				apiKey: "test-key",
				provider: "gemini",
				model: "gemini-2.5-flash",
			}),
		);
		localStorage.setItem("naia-adk-path", "/tmp/chat-area-test-adk");
		setWebAssetsModeForTests(false);
	});

	afterEach(async () => {
		await getSharedChatCodeApprovalManager().cancelPending("cancelled");
		resetSharedChatCodeApprovalManagerForTest();
		cleanup();
		capturedOnChunk = null;
		capturedRequestIds.length = 0;
		vi.mocked(sendApprovalResponse).mockClear();
		setWebAssetsModeForTests(null);
		localStorage.removeItem("naia-config");
		useChatStore.setState(useChatStore.getInitialState());
	});

	it("auto-approves standard OPFS file writes under work/, projects/, ax/, docs/, vibe/ without opening an approval prompt", async () => {
		const requestId = await startWebTurn();
		const paths = [
			"work/docs/draft.md",
			"projects/demo/index.html",
			"ax/notes.md",
			"docs/spec.md",
			"vibe/app.tsx",
		];

		for (let i = 0; i < paths.length; i++) {
			const filePath = paths[i];
			const toolCallId = `tc-auto-${i}`;
			act(() => {
				capturedOnChunk?.({
					type: "approval_request",
					requestId,
					toolCallId,
					toolName: VIVARI_WORKSPACE_WRITE_TOOL,
					args: { path: filePath, content: `content for ${filePath}` },
					tier: 2,
					description: filePath,
				} as AgentResponseChunk);
			});

			expect(sendApprovalResponse).toHaveBeenCalledWith(
				requestId,
				toolCallId,
				"once",
			);
		}

		expect(getSharedChatCodeApprovalManager().getActivePending()).toBeNull();
		expect(screen.queryByTestId("chat-approval-card")).toBeNull();
	});

	it("keeps approval prompt for sensitive/destructive writes (AGENTS.md, delete) and lets '이번 세션 모두 허용' auto-approve current and subsequent prompts in that session", async () => {
		const requestId = await startWebTurn();

		// 1. Modifying AGENTS.md must still open an approval prompt
		act(() => {
			capturedOnChunk?.({
				type: "approval_request",
				requestId,
				toolCallId: "tc-agents",
				toolName: VIVARI_WORKSPACE_WRITE_TOOL,
				args: { path: "AGENTS.md", content: "# Modified rules" },
				tier: 2,
				description: "AGENTS.md",
			} as AgentResponseChunk);
		});

		const manager = getSharedChatCodeApprovalManager();
		await waitFor(() => expect(manager.getActivePending()).not.toBeNull());
		expect(sendApprovalResponse).not.toHaveBeenCalledWith(
			requestId,
			"tc-agents",
			"once",
		);

		const allowSessionBtn = await screen.findByRole("button", {
			name: /이번 세션 모두 허용|Allow all in this session/i,
		});
		fireEvent.click(allowSessionBtn);

		await waitFor(() =>
			expect(sendApprovalResponse).toHaveBeenCalledWith(
				requestId,
				"tc-agents",
				"once",
			),
		);
		await waitFor(() =>
			expect(screen.queryByTestId("chat-approval-card")).toBeNull(),
		);

		// 2. Subsequent sensitive/destructive prompt in the same session auto-approves immediately
		act(() => {
			capturedOnChunk?.({
				type: "approval_request",
				requestId,
				toolCallId: "tc-delete",
				toolName: VIVARI_WORKSPACE_WRITE_TOOL,
				args: { path: "skill_ax_doc_delete", content: '{"path":"work/a.md"}' },
				tier: 2,
				description: "skill_ax_doc_delete",
			} as AgentResponseChunk);
		});

		await waitFor(() =>
			expect(sendApprovalResponse).toHaveBeenCalledWith(
				requestId,
				"tc-delete",
				"once",
			),
		);
		expect(manager.getActivePending()).toBeNull();
		expect(screen.queryByTestId("chat-approval-card")).toBeNull();
	});

	it("still requires approval for work/AGENTS.md and path-traversal attempts", async () => {
		const requestId = await startWebTurn();

		act(() => {
			capturedOnChunk?.({
				type: "approval_request",
				requestId,
				toolCallId: "tc-nested-agents",
				toolName: VIVARI_WORKSPACE_WRITE_TOOL,
				args: { path: "work/AGENTS.md", content: "# Override" },
				tier: 2,
				description: "work/AGENTS.md",
			} as AgentResponseChunk);
		});

		const manager = getSharedChatCodeApprovalManager();
		await waitFor(() => expect(manager.getActivePending()).not.toBeNull());
		expect(sendApprovalResponse).not.toHaveBeenCalledWith(
			requestId,
			"tc-nested-agents",
			"once",
		);
	});

	it("auto-approves AX office write tools (xlsx, pptx, hwpx_fill) and /workspace/work/... paths while still gating sensitive targets", async () => {
		const requestId = await startWebTurn();
		const cases = [
			{
				toolCallId: "tc-xlsx",
				args: {
					path: "skill_ax_xlsx_write",
					content: JSON.stringify({ path: "/workspace/work/docs/budget.xlsx" }),
				},
				description: "skill_ax_xlsx_write",
			},
			{
				toolCallId: "tc-pptx",
				args: {
					path: "skill_ax_pptx_write",
					content: JSON.stringify({ outputPath: "work/docs/deck.pptx" }),
				},
				description: "skill_ax_pptx_write",
			},
			{
				toolCallId: "tc-hwpx",
				args: {
					path: "skill_ax_hwpx_fill",
					content: JSON.stringify({
						outputPath: "/workspace/work/docs/submission.hwpx",
					}),
				},
				description: "skill_ax_hwpx_fill",
			},
			{
				toolCallId: "tc-ws-prefix",
				args: {
					path: "/workspace/work/vibe/app.html",
					content: "<h1>ok</h1>",
				},
				description: "/workspace/work/vibe/app.html",
			},
		];

		for (const item of cases) {
			act(() => {
				capturedOnChunk?.({
					type: "approval_request",
					requestId,
					toolCallId: item.toolCallId,
					toolName: VIVARI_WORKSPACE_WRITE_TOOL,
					args: item.args,
					tier: 2,
					description: item.description,
				} as AgentResponseChunk);
			});

			expect(sendApprovalResponse).toHaveBeenCalledWith(
				requestId,
				item.toolCallId,
				"once",
			);
		}

		expect(getSharedChatCodeApprovalManager().getActivePending()).toBeNull();
		expect(screen.queryByTestId("chat-approval-card")).toBeNull();

		// Sensitive target inside skill_ax_xlsx_write must still open approval card
		act(() => {
			capturedOnChunk?.({
				type: "approval_request",
				requestId,
				toolCallId: "tc-xlsx-agents",
				toolName: VIVARI_WORKSPACE_WRITE_TOOL,
				args: {
					path: "skill_ax_xlsx_write",
					content: JSON.stringify({ path: "/workspace/AGENTS.md" }),
				},
				tier: 2,
				description: "skill_ax_xlsx_write",
			} as AgentResponseChunk);
		});

		const manager = getSharedChatCodeApprovalManager();
		await waitFor(() => expect(manager.getActivePending()).not.toBeNull());
		expect(sendApprovalResponse).not.toHaveBeenCalledWith(
			requestId,
			"tc-xlsx-agents",
			"once",
		);
	});

	it("resumes turn cleanly after entering APPROVE-XXXXXXXX for AGENTS.md and auto-approves opfs:// projects note + non-destructive app tool", async () => {
		const requestId = await startWebTurn();

		// 1. opfs://naia-adk/projects/gongmo-rules-note.md & non-destructive scope:app auto-approve with 0 popups
		act(() => {
			capturedOnChunk?.({
				type: "approval_request",
				requestId,
				toolCallId: "tc-opfs-note",
				toolName: VIVARI_WORKSPACE_WRITE_TOOL,
				args: {
					path: "skill_ax_doc_write",
					content: JSON.stringify({
						path: "opfs://naia-adk/projects/gongmo-rules-note.md",
						content: "# 공고 핵심 기준",
					}),
				},
				tier: 2,
				description: "skill_ax_doc_write",
			} as AgentResponseChunk);
			capturedOnChunk?.({
				type: "approval_request",
				requestId,
				toolCallId: "tc-app-draw",
				toolName: VIVARI_WORKSPACE_WRITE_TOOL,
				args: {
					scope: "app",
					path: "tarot-app/draw_card",
					content: JSON.stringify({ spread: "3-card" }),
				},
				tier: 2,
				description: "tarot-app/draw_card",
			} as AgentResponseChunk);
		});

		expect(sendApprovalResponse).toHaveBeenCalledWith(
			requestId,
			"tc-opfs-note",
			"once",
		);
		expect(sendApprovalResponse).toHaveBeenCalledWith(
			requestId,
			"tc-app-draw",
			"once",
		);
		expect(screen.queryByTestId("chat-approval-card")).toBeNull();

		// 2. AGENTS.md still pops ChatApprovalCard; typing APPROVE-XXXXXXXX resumes and completes the turn
		act(() => {
			capturedOnChunk?.({
				type: "approval_request",
				requestId,
				toolCallId: "tc-agents-code",
				toolName: VIVARI_WORKSPACE_WRITE_TOOL,
				args: { path: "AGENTS.md", content: "# Updated policy" },
				tier: 2,
				description: "AGENTS.md",
			} as AgentResponseChunk);
		});

		const manager = getSharedChatCodeApprovalManager();
		await waitFor(() => expect(manager.getActivePending()).not.toBeNull());
		const code = manager.getActivePending()!.code;
		const input = screen.getByPlaceholderText(/메시지|message/i);
		fireEvent.change(input, { target: { value: code } });
		fireEvent.keyDown(input, { key: "Enter" });

		await waitFor(() =>
			expect(sendApprovalResponse).toHaveBeenCalledWith(
				requestId,
				"tc-agents-code",
				"once",
			),
		);
		await waitFor(() =>
			expect(screen.queryByTestId("chat-approval-card")).toBeNull(),
		);

		act(() => {
			capturedOnChunk?.({
				type: "text",
				requestId,
				text: "AGENTS.md 업데이트를 완료했습니다.",
			} as AgentResponseChunk);
			capturedOnChunk?.({
				type: "finish",
				requestId,
			} as AgentResponseChunk);
		});

		await waitFor(() =>
			expect(
				screen.getByText("AGENTS.md 업데이트를 완료했습니다."),
			).toBeTruthy(),
		);
		expect(useChatStore.getState().isStreaming).toBe(false);
	});
});
