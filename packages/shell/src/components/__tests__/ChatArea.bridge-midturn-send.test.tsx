// @vitest-environment jsdom
/**
 * alpha-bridge-web-approval-1211 (4가): mid-turn follow-up must not vanish.
 * 3 sends -> 2 reached the bridge. A follow-up message was typed and the
 * send (^) button clicked while the previous turn was still streaming, but the
 * streaming UI swaps the ^ send button for the ■ cancel button, so the
 * click hit no target and the text was overwritten by the next fill.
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

async function startStreamingTurn(): Promise<string> {
	render(<ChatArea />);
	const input = screen.getByPlaceholderText(/메시지|message/i);
	fireEvent.change(input, { target: { value: "첫번째" } });
	fireEvent.keyDown(input, { key: "Enter" });
	await waitFor(() => expect(capturedOnChunk).not.toBeNull());
	await waitFor(() => expect(useChatStore.getState().isStreaming).toBe(true));
	return capturedRequestIds[capturedRequestIds.length - 1];
}

describe("ChatArea mid-turn follow-up send (bridge follow-up loss)", () => {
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

	afterEach(() => {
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

	it("keeps the send button mounted while streaming and queues a mid-turn follow-up", async () => {
		await startStreamingTurn();
		// Cancel stays available ...
		expect(screen.getByTitle("ESC")).toBeDefined();
		// ... but the send button must NOT disappear (else the click is lost).
		const send = screen.getByRole("button", { name: /Send message|메시지 보내기/ });
		const input = screen.getByPlaceholderText(/메시지|message/i);
		fireEvent.change(input, { target: { value: "두번째" } });
		fireEvent.click(send);
		expect(useChatStore.getState().messageQueue).toEqual(["두번째"]);
	});

	it("sends the queued follow-up to the bridge once the first turn finishes", async () => {
		const requestId = await startStreamingTurn();
		const send = screen.getByRole("button", { name: /Send message|메시지 보내기/ });
		const input = screen.getByPlaceholderText(/메시지|message/i);
		fireEvent.change(input, { target: { value: "두번째" } });
		fireEvent.click(send);
		act(() => {
			capturedOnChunk?.({ type: "text", requestId, text: "첫 응답" });
		});
		act(() => {
			capturedOnChunk?.({ type: "finish", requestId });
		});
		await waitFor(() =>
			expect(vi.mocked(sendChatMessage)).toHaveBeenCalledTimes(2),
		);
		expect(vi.mocked(sendChatMessage).mock.calls[1]?.[0]).toMatchObject({
			message: "두번째",
		});
	});
});
