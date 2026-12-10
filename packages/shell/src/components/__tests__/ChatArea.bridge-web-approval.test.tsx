// @vitest-environment jsdom
/**
 * alpha-bridge-web-approval-1211 (2·3): web bridge-approval card wiring guards.
 * - web (usesWebAgentCore true): a bridge/local approval request must render
 *   ChatApprovalCard (never the desktop-only PermissionModal); typing the
 *   shown code approves once, typing 거부+code (or 취소) rejects.
 * - desktop (usesWebAgentCore false): the same chunk must render
 *   PermissionModal, not the card.
 * - a LOCAL_BRIDGE session approval must NOT offer session-wide allow.
 */
import {
	act,
	cleanup,
	fireEvent,
	render,
	screen,
	waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	sendApprovalResponse,
	sendAppSkills,
	sendAppSkillsClear,
	cancelChat,
} from "../../lib/chat-service";
import { sendChatMessage } from "../../lib/chat-service";
import type { AgentResponseChunk } from "../../lib/types";
import {
	LOCAL_BRIDGE_APPROVAL_SESSION_ID,
	getSharedChatCodeApprovalManager,
} from "../../lib/web-runtime/chat-code-approval";
import { setWebAssetsModeForTests } from "../../lib/web-runtime/web-assets";
import { useChatStore } from "../../stores/chat";
import { ChatArea } from "../ChatArea";

let capturedOnChunk: ((chunk: AgentResponseChunk) => void) | null = null;
const capturedRequestIds: string[] = [];

vi.mock("../../lib/chat-service", () => ({
	sendChatMessage: vi.fn().mockImplementation((opts: {
		requestId: string;
		onChunk: (chunk: AgentResponseChunk) => void;
	}) => {
		capturedOnChunk = opts.onChunk;
		capturedRequestIds.push(opts.requestId);
		return Promise.resolve();
	}),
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

function startTurnDesktop(): Promise<string> {
	render(<ChatArea />);
	const input = screen.getByPlaceholderText(/메시지|message/i);
	fireEvent.change(input, { target: { value: "파일 만들어줘" } });
	fireEvent.keyDown(input, { key: "Enter" });
	return (async () => {
		await waitFor(() => expect(capturedOnChunk).not.toBeNull());
		// Flip to web only after the turn flows (model status gates web sends).
		setWebAssetsModeForTests(true);
		return capturedRequestIds[capturedRequestIds.length - 1];
	})();
}

function approvalChunk(
	requestId: string,
	toolCallId: string,
): AgentResponseChunk {
	return {
		type: "approval_request",
		requestId,
		toolCallId,
		toolName: "execute_command",
		args: { command: "npm test" },
		tier: 2,
		description: "명령 실행: npm test",
	} as AgentResponseChunk;
}

describe("ChatArea web bridge approval card", () => {
	beforeEach(() => {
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
		cleanup();
		capturedOnChunk = null;
		capturedRequestIds.length = 0;
		vi.mocked(sendChatMessage).mockClear();
		vi.mocked(sendApprovalResponse).mockClear();
		vi.mocked(sendAppSkills).mockClear();
		vi.mocked(sendAppSkillsClear).mockClear();
		vi.mocked(cancelChat).mockClear();
		setWebAssetsModeForTests(null);
		localStorage.removeItem("naia-config");
		localStorage.removeItem("naia-adk-path");
		useChatStore.setState(useChatStore.getInitialState());
	});

	it("web: a local approval request renders ChatApprovalCard, not PermissionModal", async () => {
		const requestId = await startTurnDesktop();
		act(() => {
			capturedOnChunk?.(approvalChunk(requestId, "tc-web-1"));
		});
		const card = await screen.findByTestId("chat-approval-card");
		expect(card).toBeDefined();
		expect(screen.getByTestId("chat-approval-tool").textContent).toBe(
			"execute_command",
		);
		expect(screen.getByTestId("chat-approval-code").textContent).toMatch(
			/^APPROVE-[0-9A-F]{8}$/,
		);
		expect(document.body.querySelector(".permission-modal")).toBeNull();
	});

	it("web: typing the shown code approves the bridge tool call once", async () => {
		const requestId = await startTurnDesktop();
		act(() => {
			capturedOnChunk?.(approvalChunk(requestId, "tc-web-2"));
		});
		const code =
			(await screen.findByTestId("chat-approval-code")).textContent ?? "";
		expect(code).toMatch(/^APPROVE-[0-9A-F]{8}$/);
		const input = screen.getByPlaceholderText(/메시지|message/i);
		fireEvent.change(input, { target: { value: code } });
		fireEvent.keyDown(input, { key: "Enter" });
		await waitFor(() =>
			expect(vi.mocked(sendApprovalResponse)).toHaveBeenCalledWith(
				requestId,
				"tc-web-2",
				"once",
			),
		);
	});

	it("web: typing 거부+code rejects the bridge tool call", async () => {
		const requestId = await startTurnDesktop();
		act(() => {
			capturedOnChunk?.(approvalChunk(requestId, "tc-web-3"));
		});
		const code =
			(await screen.findByTestId("chat-approval-code")).textContent ?? "";
		const input = screen.getByPlaceholderText(/메시지|message/i);
		fireEvent.change(input, { target: { value: `거부 ${code}` } });
		fireEvent.keyDown(input, { key: "Enter" });
		await waitFor(() =>
			expect(vi.mocked(sendApprovalResponse)).toHaveBeenCalledWith(
				requestId,
				"tc-web-3",
				"reject",
			),
		);
	});

	it("desktop: the same chunk renders PermissionModal, not the card", async () => {
		render(<ChatArea />);
		const input = screen.getByPlaceholderText(/메시지|message/i);
		fireEvent.change(input, { target: { value: "파일 만들어줘" } });
		fireEvent.keyDown(input, { key: "Enter" });
		await waitFor(() => expect(capturedOnChunk).not.toBeNull());
		const requestId = capturedRequestIds[capturedRequestIds.length - 1];
		act(() => {
			capturedOnChunk?.(approvalChunk(requestId, "tc-desk-1"));
		});
		await waitFor(() =>
			expect(document.body.querySelector(".permission-modal")).not.toBeNull(),
		);
		expect(
			document.body.querySelector(".permission-modal")?.textContent,
		).toContain("명령 실행: npm test");
		expect(screen.queryByTestId("chat-approval-card")).toBeNull();
		expect(useChatStore.getState().pendingApproval?.toolCallId).toBe(
			"tc-desk-1",
		);
	});

	it("hides session-wide allow for a LOCAL_BRIDGE session approval", async () => {
		setWebAssetsModeForTests(true);
		render(<ChatArea />);
		const manager = getSharedChatCodeApprovalManager();
		await manager.requestApproval({
			sessionId: LOCAL_BRIDGE_APPROVAL_SESSION_ID,
			requestId: "req-local-bridge-1",
			toolCallId: "tc-local-bridge-1",
			toolName: "local_bridge",
			target: "my-ai-lab/self-intro.md 쓰기",
			args: { approvalId: "appr-1", tool: "local_bridge" },
		});
		await screen.findByTestId("chat-approval-card");
		expect(
			screen.queryByTestId("chat-approval-allow-session"),
		).toBeNull();
		await manager.cancelPending("cancelled");
	});
});
