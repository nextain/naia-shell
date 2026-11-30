// @vitest-environment jsdom
import {
	type AgentResponseChunk,
	capturedOnChunk,
	capturedRequests,
	setupChatAreaTests,
} from "./chat-area-fixture";
import {
	act,
	fireEvent,
	render,
	screen,
	waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useChatStore } from "../../stores/chat";
import { ChatArea } from "../ChatArea";

setupChatAreaTests();

async function sendPrompt(text: string): Promise<string> {
	const prevCount = capturedRequests.length;
	const input = screen.getByRole("textbox");
	fireEvent.change(input, { target: { value: text } });
	fireEvent.keyDown(input, { key: "Enter", code: "Enter" });
	await waitFor(() => expect(capturedRequests.length).toBeGreaterThan(prevCount));
	const latest = capturedRequests.at(-1);
	if (!latest) throw new Error("expected captured sendChatMessage request");
	return latest.requestId;
}

describe("ChatArea stream settle and retry deduplication", () => {
	beforeEach(() => {
		localStorage.setItem(
			"naia-config",
			JSON.stringify({
				provider: "gemini",
				model: "gemini-2.5-flash",
				apiKey: "test-key",
				ttsEnabled: true,
				locale: "ko",
			}),
		);
		Element.prototype.scrollIntoView = vi.fn();
		useChatStore.setState({
			messages: [],
			isStreaming: false,
			streamingContent: "",
			streamingThinking: "",
			streamingToolCalls: [],
		});
	});

	afterEach(() => {
		vi.useRealTimers();
	});

	it("releases outputStage after max voice-tail bound even if voiceModelPreparing stays true", async () => {
		const { container } = render(<ChatArea />);

		const requestId = await sendPrompt("오늘 일정 알려줘");
		expect(container.querySelector("output.chat-output-stage")).not.toBeNull();

		vi.useFakeTimers();

		// Simulate local voice engine stuck in preparing state (never emits false)
		await act(async () => {
			window.dispatchEvent(
				new CustomEvent("naia:voice-model-preparing", { detail: true }),
			);
		});

		// Deliver assistant text + terminal finish
		await act(async () => {
			capturedOnChunk?.({
				type: "text",
				requestId,
				text: "일정을 확인했습니다.",
			});
			capturedOnChunk?.({
				type: "finish",
				requestId,
			});
		});

		// Advance past the bounded max voice-tail timeout (24s)
		await act(async () => {
			await vi.advanceTimersByTimeAsync(25_000);
		});

		// outputStage must not be stuck forever
		expect(container.querySelector("output.chat-output-stage")).toBeNull();
		expect(useChatStore.getState().isStreaming).toBe(false);
		expect(
			useChatStore
				.getState()
				.messages.some(
					(m) => m.role === "assistant" && m.content.includes("일정을 확인했습니다."),
				),
		).toBe(true);
	});

	it("commits stranded streamingContent and clears outputStage on finish even if isStreaming flipped early", async () => {
		localStorage.setItem(
			"naia-config",
			JSON.stringify({
				provider: "gemini",
				model: "gemini-2.5-flash",
				apiKey: "test-key",
				ttsEnabled: false,
				locale: "ko",
			}),
		);
		const { container } = render(<ChatArea />);

		const requestId = await sendPrompt("상태 점검해줘");

		// Simulate a race where streaming text arrived, then isStreaming flipped false
		// before terminal finish arrived (leaving streamingContent uncommitted).
		await act(async () => {
			capturedOnChunk?.({
				type: "text",
				requestId,
				text: "점검 완료되었습니다.",
			});
			useChatStore.setState({ isStreaming: false });
		});

		await act(async () => {
			capturedOnChunk?.({
				type: "finish",
				requestId,
			});
		});

		const state = useChatStore.getState();
		expect(state.isStreaming).toBe(false);
		expect(state.streamingContent).toBe("");
		expect(
			state.messages.some(
				(m) => m.role === "assistant" && m.content === "점검 완료되었습니다.",
			),
		).toBe(true);
		expect(container.querySelector("output.chat-output-stage")).toBeNull();
	});

	it("clears thinking outputStage immediately on finish when no TTS sentence is pending", async () => {
		const { container } = render(<ChatArea />);

		const requestId = await sendPrompt("빈 응답 확인");
		expect(
			container.querySelector("output.chat-output-stage")?.getAttribute("data-stage"),
		).toBe("thinking");

		await act(async () => {
			capturedOnChunk?.({
				type: "finish",
				requestId,
			});
		});

		expect(useChatStore.getState().isStreaming).toBe(false);
		expect(container.querySelector("output.chat-output-stage")).toBeNull();
	});

	it("replaces partial streamingContent when a retry text chunk carries reset: true", async () => {
		render(<ChatArea />);

		const requestId = await sendPrompt("인사해줘");

		await act(async () => {
			capturedOnChunk?.({
				type: "text",
				requestId,
				text: "안녕하세요, 첫 번째 시도",
			});
			capturedOnChunk?.({
				type: "text",
				requestId,
				text: "안녕하세요, 재시도 응답입니다.",
				reset: true,
			} as AgentResponseChunk);
			capturedOnChunk?.({
				type: "finish",
				requestId,
			});
		});

		const assistantMessages = useChatStore
			.getState()
			.messages.filter((m) => m.role === "assistant");
		expect(assistantMessages).toHaveLength(1);
		expect(assistantMessages[0]?.content).toBe("안녕하세요, 재시도 응답입니다.");
	});
});
