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
import { sendChatMessage } from "../../lib/chat-service";
import type { AgentResponseChunk } from "../../lib/types";
import { setWebAssetsModeForTests } from "../../lib/web-runtime/web-assets";
import { useChatStore } from "../../stores/chat";
import { ChatArea } from "../ChatArea";

const capturedCalls: Array<{
	requestId: string;
	message: string;
	onChunk: (chunk: AgentResponseChunk) => void;
}> = [];
const interruptMock = vi.fn();

vi.mock("../../lib/chat-service", () => ({
	sendChatMessage: vi.fn().mockImplementation(
		(opts: {
			requestId: string;
			message: string;
			onChunk: (chunk: AgentResponseChunk) => void;
		}) => {
			capturedCalls.push({
				requestId: opts.requestId,
				message: opts.message,
				onChunk: opts.onChunk,
			});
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
	synthesizeTts: vi.fn().mockImplementation(
		() =>
			new Promise(() => {
				// Intentionally pending to hold the previous turn in TTS processing ("음성 처리 중...").
			}),
	),
	streamsAvatarPcm: vi.fn(() => false),
}));
vi.mock("../../lib/tts/sentence-pipeline", async (importOriginal) => {
	const actual =
		await importOriginal<typeof import("../../lib/tts/sentence-pipeline")>();
	return {
		...actual,
		createSentenceTtsPipeline: (...args: Parameters<typeof actual.createSentenceTtsPipeline>) => {
			const real = actual.createSentenceTtsPipeline(...args);
			const origInterrupt = real.interrupt.bind(real);
			return {
				...real,
				interrupt: (opts?: Parameters<typeof real.interrupt>[0]) => {
					interruptMock();
					return origInterrupt(opts);
				},
			};
		},
	};
});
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

describe("ChatArea TTS active send interruption", () => {
	beforeEach(() => {
		capturedCalls.length = 0;
		interruptMock.mockClear();
		vi.mocked(sendChatMessage).mockClear();
		localStorage.setItem(
			"naia-config",
			JSON.stringify({
				apiKey: "test-key",
				provider: "gemini",
				model: "gemini-2.5-flash",
				ttsEnabled: true,
			}),
		);
		localStorage.setItem("naia-adk-path", "/tmp/chat-area-tts-test-adk");
		setWebAssetsModeForTests(false);
	});

	afterEach(() => {
		cleanup();
		setWebAssetsModeForTests(null);
		localStorage.removeItem("naia-config");
		useChatStore.setState(useChatStore.getInitialState());
	});

	it("interrupts active TTS voice tail immediately at handleSend entry before adding next user message and dispatches the new turn", async () => {
		render(<ChatArea />);
		const input = screen.getByPlaceholderText(/메시지|message/i);

		// Turn 1
		fireEvent.change(input, { target: { value: "첫 번째 질문" } });
		fireEvent.keyDown(input, { key: "Enter" });
		await waitFor(() => expect(capturedCalls.length).toBe(1));

		act(() => {
			capturedCalls[0].onChunk({
				type: "text",
				requestId: capturedCalls[0].requestId,
				text: "첫 번째 답변입니다.",
			} as AgentResponseChunk);
			capturedCalls[0].onChunk({
				type: "finish",
				requestId: capturedCalls[0].requestId,
			} as AgentResponseChunk);
		});

		// Turn 1 finished LLM stream, but TTS voice tail is still active ("tts" stage)
		await waitFor(() => {
			const stage = document.querySelector(".chat-output-stage");
			expect(stage?.getAttribute("data-stage")).toBe("tts");
		});
		const interruptsBeforeTurn2 = interruptMock.mock.calls.length;

		// Simulate an assistant message with stranded empty content while canonical is still in TTS sync
		// and immediately press Enter to send Turn 2 during active TTS processing.
		let interruptCalledBeforeUserMessageAdded = false;
		const origAddMessage = useChatStore.getState().addMessage;
		const addMessageSpy = vi.fn((msg: Parameters<typeof origAddMessage>[0]) => {
			if (msg.role === "user" && msg.content === "두 번째 질문") {
				interruptCalledBeforeUserMessageAdded =
					interruptMock.mock.calls.length > interruptsBeforeTurn2;
			}
			return origAddMessage(msg);
		});
		useChatStore.setState({ addMessage: addMessageSpy as typeof origAddMessage });

		fireEvent.change(input, { target: { value: "두 번째 질문" } });
		fireEvent.keyDown(input, { key: "Enter" });

		// Turn 2 must dispatch sendChatMessage without getting stuck in "생각 중..."
		await waitFor(() => expect(capturedCalls.length).toBe(2));
		expect(capturedCalls[1].message).toBe("두 번째 질문");
		expect(interruptCalledBeforeUserMessageAdded).toBe(true);

		act(() => {
			capturedCalls[1].onChunk({
				type: "text",
				requestId: capturedCalls[1].requestId,
				text: "두 번째 답변 완료",
			} as AgentResponseChunk);
			capturedCalls[1].onChunk({
				type: "finish",
				requestId: capturedCalls[1].requestId,
			} as AgentResponseChunk);
		});

		await waitFor(() =>
			expect(screen.getByText("두 번째 답변 완료")).toBeTruthy(),
		);
	});
});
