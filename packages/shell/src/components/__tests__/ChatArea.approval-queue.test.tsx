// @vitest-environment jsdom
/**
 * r4 burst (3 WebFetch in 2s) + r4 stepC R41 follow-up regression tests at the
 * ChatArea level.
 * - 3 rapid approval_request chunks must queue: no auto-reject is posted for
 *   the queued ones, approving the head advances the card.
 * - A follow-up typed while an approval is pending must be queued
 *   (messageQueue), not swallowed.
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
import { sendApprovalResponse } from "../../lib/chat-service";
import { sendChatMessage } from "../../lib/chat-service";
import type { AgentResponseChunk } from "../../lib/types";
import { getSharedChatCodeApprovalManager } from "../../lib/web-runtime/chat-code-approval";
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

async function startWebTurn(): Promise<string> {
	render(<ChatArea />);
	const input = screen.getByPlaceholderText(/메시지|message/i);
	fireEvent.change(input, { target: { value: "파일 만들어줘" } });
	fireEvent.keyDown(input, { key: "Enter" });
	await waitFor(() => expect(capturedOnChunk).not.toBeNull());
	// Flip to web only after the turn flows (model status gates web sends).
	setWebAssetsModeForTests(true);
	return capturedRequestIds[capturedRequestIds.length - 1];
}

function approvalChunk(
	requestId: string,
	toolCallId: string,
	command: string,
): AgentResponseChunk {
	return {
		type: "approval_request",
		requestId,
		toolCallId,
		toolName: "execute_command",
		args: { command },
		tier: 2,
		description: `명령 실행: ${command}`,
	} as AgentResponseChunk;
}

describe("ChatArea approval queue (r4 burst + R41 follow-up)", () => {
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
		setWebAssetsModeForTests(null);
		localStorage.removeItem("naia-config");
		localStorage.removeItem("naia-adk-path");
		useChatStore.setState(useChatStore.getInitialState());
	});

	it("3 rapid approvals queue: no auto-reject, head approve advances the card", async () => {
		const requestId = await startWebTurn();
		act(() => {
			capturedOnChunk?.(approvalChunk(requestId, "tc-b1", "npm test"));
			capturedOnChunk?.(approvalChunk(requestId, "tc-b2", "npm run lint"));
			capturedOnChunk?.(approvalChunk(requestId, "tc-b3", "npm run build"));
		});
		// Head card shows the first request.
		await screen.findByTestId("chat-approval-card");
		expect(screen.getByTestId("chat-approval-target").textContent).toContain(
			"npm test",
		);
		// Nothing was auto-rejected while queueing.
		expect(vi.mocked(sendApprovalResponse)).not.toHaveBeenCalled();

		const manager = getSharedChatCodeApprovalManager();
		expect(manager.getPendingApprovals()).toHaveLength(3);

		// Approve the head: exactly one "once", then the next card appears.
		const code = screen.getByTestId("chat-approval-code").textContent ?? "";
		const input = screen.getByPlaceholderText(/메시지|message/i);
		fireEvent.change(input, { target: { value: code } });
		fireEvent.keyDown(input, { key: "Enter" });
		await waitFor(() =>
			expect(vi.mocked(sendApprovalResponse)).toHaveBeenCalledWith(
				requestId,
				"tc-b1",
				"once",
			),
		);
		expect(
			vi.mocked(sendApprovalResponse).mock.calls.filter((c) => c[2] === "reject"),
		).toHaveLength(0);
		await waitFor(() =>
			expect(screen.getByTestId("chat-approval-target").textContent).toContain(
				"npm run lint",
			),
		);
		expect(manager.getPendingApprovals()).toHaveLength(2);
	});

	it("turn finish discards leftover approvals (no leak into the next turn)", async () => {
		const requestId = await startWebTurn();
		const manager = getSharedChatCodeApprovalManager();
		act(() => {
			capturedOnChunk?.(approvalChunk(requestId, "tc-e1", "npm test"));
		});
		await screen.findByTestId("chat-approval-card");
		expect(manager.getPendingApprovals()).toHaveLength(1);
		act(() => {
			capturedOnChunk?.({ type: "finish", requestId } as AgentResponseChunk);
		});
		await waitFor(() => expect(manager.getPendingApprovals()).toHaveLength(0));
		expect(screen.queryByTestId("chat-approval-card")).toBeNull();
		// Turn-end cleanup is fail-closed: the dead card resolves as rejected
		// (never approved), and a late code executes nothing.
		await waitFor(() =>
			expect(vi.mocked(sendApprovalResponse)).toHaveBeenCalledWith(
				requestId,
				"tc-e1",
				"reject",
			),
		);
		expect(
			vi.mocked(sendApprovalResponse).mock.calls.filter((c) => c[2] === "once"),
		).toHaveLength(0);
		const input = screen.getByPlaceholderText(/메시지|message/i);
		fireEvent.change(input, { target: { value: "APPROVE-DEADBEEF" } });
		fireEvent.keyDown(input, { key: "Enter" });
		await new Promise((resolve) => setTimeout(resolve, 100));
		expect(
			vi.mocked(sendApprovalResponse).mock.calls.filter((c) => c[2] === "once"),
		).toHaveLength(0);
		expect(manager.getPendingApprovals()).toHaveLength(0);
		expect(screen.queryByTestId("chat-approval-card")).toBeNull();
	});

	it("a follow-up typed while approval is pending is queued, not lost", async () => {
		const requestId = await startWebTurn();
		act(() => {
			capturedOnChunk?.(approvalChunk(requestId, "tc-f1", "npm test"));
		});
		await screen.findByTestId("chat-approval-card");
		const sendsBefore = vi.mocked(sendChatMessage).mock.calls.length;

		const input = screen.getByPlaceholderText(/메시지|message/i);
		fireEvent.change(input, { target: { value: "그리고 린트도 돌려줘" } });
		fireEvent.keyDown(input, { key: "Enter" });

		await waitFor(() =>
			expect(useChatStore.getState().messageQueue).toEqual([
				"그리고 린트도 돌려줘",
			]),
		);
		// The follow-up must not be sent as a new turn while approval is pending.
		expect(vi.mocked(sendChatMessage).mock.calls.length).toBe(sendsBefore);
	});
});
