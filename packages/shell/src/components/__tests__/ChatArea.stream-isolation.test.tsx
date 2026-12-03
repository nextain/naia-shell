// @vitest-environment jsdom
import {
	capturedOnChunk,
	capturedRequests,
	setupChatAreaTests,
} from "./chat-area-fixture";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as kioskFlagMod from "../../lib/kiosk-demo/flag";
import * as audioQueueMod from "../../lib/voice/audio-queue";
import { useChatStore } from "../../stores/chat";
import { ChatArea } from "../ChatArea";
import * as chatMarkdownMod from "../ChatMarkdown";

setupChatAreaTests();

async function sendPrompt(text: string): Promise<string> {
	const prevCount = capturedRequests.length;
	const input = screen.getByRole("textbox");
	fireEvent.change(input, { target: { value: text } });
	fireEvent.keyDown(input, { key: "Enter", code: "Enter" });
	await waitFor(() =>
		expect(capturedRequests.length).toBeGreaterThan(prevCount),
	);
	const latest = capturedRequests.at(-1);
	if (!latest) throw new Error("expected captured sendChatMessage request");
	return latest.requestId;
}

describe("ChatArea P0-5 subscription isolation, memoization, scroll, and audio unlock", () => {
	beforeEach(() => {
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
		Element.prototype.scrollIntoView = vi.fn();
		useChatStore.setState({
			messages: [
				{
					id: "m1",
					role: "user",
					content: "이전 질문",
					timestamp: 1,
				},
				{
					id: "m2",
					role: "assistant",
					content: "이전 **마크다운** 답변",
					timestamp: 2,
				},
			],
			isStreaming: false,
			streamingContent: "",
			streamingThinking: "",
			streamingToolCalls: [],
		});
	});

	afterEach(() => {
		vi.restoreAllMocks();
	});

	it("does not re-render ChatArea root or past messages on streaming text/thinking deltas and does not call smooth scrollIntoView", async () => {
		const scrollIntoViewSpy = vi.fn();
		Element.prototype.scrollIntoView = scrollIntoViewSpy;
		const rootRenderProbe = vi.spyOn(kioskFlagMod, "isKioskDemo");
		const markdownSpy = vi.spyOn(chatMarkdownMod, "stripChatGestureTags");

		const { container } = render(<ChatArea />);

		const requestId = await sendPrompt("스트리밍 테스트");

		// First token transitions hasStreamingContent false -> true (at most 1 root render)
		await act(async () => {
			capturedOnChunk?.({ type: "text", requestId, text: "첫 " });
		});
		await waitFor(() =>
			expect(
				container.querySelector(".chat-message.assistant.streaming")?.textContent,
			).toContain("첫"),
		);
		const rootCallsAfterFirstToken = rootRenderProbe.mock.calls.length;
		const pastMsgMarkdownCallsBefore = markdownSpy.mock.calls.filter(
			([text]) => typeof text === "string" && text.includes("이전 **마크다운** 답변"),
		).length;
		scrollIntoViewSpy.mockClear();

		// Subsequent tokens must NOT re-render ChatArea root, past messages, or call smooth scrollIntoView
		for (let i = 0; i < 10; i++) {
			await act(async () => {
				capturedOnChunk?.({ type: "text", requestId, text: `토큰${i} ` });
				capturedOnChunk?.({ type: "thinking", requestId, text: `생각${i} ` });
				await new Promise((r) => setTimeout(r, 20));
			});
		}

		await waitFor(() =>
			expect(
				container.querySelector(".chat-message.assistant.streaming")?.textContent,
			).toContain("토큰9"),
		);

		expect(rootRenderProbe.mock.calls.length).toBe(rootCallsAfterFirstToken);
		const pastMsgMarkdownCallsAfter = markdownSpy.mock.calls.filter(
			([text]) => typeof text === "string" && text.includes("이전 **마크다운** 답변"),
		).length;
		expect(pastMsgMarkdownCallsAfter).toBe(pastMsgMarkdownCallsBefore);
		expect(scrollIntoViewSpy).not.toHaveBeenCalledWith(
			expect.objectContaining({ behavior: "smooth" }),
		);

		await act(async () => {
			capturedOnChunk?.({ type: "finish", requestId });
		});
	});

	it("auto-scrolls scrollTop to scrollHeight when isNearBottom=true, and respects user scroll-up (isNearBottom=false) during streaming", async () => {
		const { container } = render(<ChatArea />);
		const scroller = container.querySelector(".chat-messages") as HTMLDivElement;
		expect(scroller).not.toBeNull();

		// Simulate scrollable container at bottom
		let currentScrollHeight = 2000;
		Object.defineProperty(scroller, "scrollHeight", {
			configurable: true,
			get: () => currentScrollHeight,
		});
		Object.defineProperty(scroller, "clientHeight", {
			configurable: true,
			value: 500,
		});
		scroller.scrollTop = 1500;
		fireEvent.scroll(scroller);

		const requestId = await sendPrompt("스크롤 테스트");

		// Near bottom + height grows during streaming -> scrollTop follows scrollHeight
		currentScrollHeight = 2200;
		await act(async () => {
			capturedOnChunk?.({ type: "text", requestId, text: "하단 자동 스크롤 토큰" });
		});
		await waitFor(() => expect(scroller.scrollTop).toBe(2200));

		// User scrolls up to read earlier messages
		scroller.scrollTop = 200;
		fireEvent.scroll(scroller);

		currentScrollHeight = 2400;
		await act(async () => {
			capturedOnChunk?.({ type: "text", requestId, text: " 새 토큰 도착" });
			await new Promise((r) => setTimeout(r, 30));
		});

		// Must NOT yank user back to scrollHeight (2400)
		expect(scroller.scrollTop).toBe(200);

		await act(async () => {
			capturedOnChunk?.({ type: "finish", requestId });
		});
	});

	it("calls unlockAudioContext on user message send", async () => {
		const unlockSpy = vi
			.spyOn(audioQueueMod, "unlockAudioContext")
			.mockImplementation(() => {});

		render(<ChatArea />);
		await sendPrompt("오디오 언락 테스트");

		expect(unlockSpy).toHaveBeenCalled();
	});
});
