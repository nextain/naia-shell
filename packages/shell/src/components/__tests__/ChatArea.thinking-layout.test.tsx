// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { saveConfig } from "../../lib/config";
import { useChatStore } from "../../stores/chat";

vi.mock("@tauri-apps/api/core", () => ({
	invoke: vi.fn().mockResolvedValue(null),
}));
vi.mock("@tauri-apps/api/event", () => ({
	listen: vi.fn().mockResolvedValue(() => {}),
	emit: vi.fn().mockResolvedValue(undefined),
}));
vi.mock("../../lib/web-runtime/web-assets", async (importOriginal) => {
	const actual =
		await importOriginal<typeof import("../../lib/web-runtime/web-assets")>();
	return {
		...actual,
		isWebMode: () => true,
	};
});

import { ChatArea } from "../ChatArea";

describe("ChatArea thinking outputStage layout (no empty cursor bubble)", () => {
	beforeEach(() => {
		localStorage.clear();
		saveConfig({
			provider: "naia",
			model: "naia-default",
			apiKey: "",
			naiaKey: "test-key",
			ttsEnabled: true,
			locale: "ko",
		});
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
		cleanup();
		useChatStore.setState({
			messages: [],
			isStreaming: false,
			streamingContent: "",
			streamingThinking: "",
			streamingToolCalls: [],
		});
	});

	it("omits empty streaming bubble and blinking cursor while waiting for first token in thinking stage, and renders cursor once streamingContent arrives", async () => {
		const { container } = render(<ChatArea />);
		const input = screen.getByRole("textbox");

		fireEvent.change(input, { target: { value: "자기소개 줄래?" } });
		await act(async () => {
			fireEvent.keyDown(input, { key: "Enter", code: "Enter" });
			await Promise.resolve();
			await Promise.resolve();
		});

		// Ensure streaming is active with empty content/thinking/toolCalls while outputStage is thinking
		await act(async () => {
			useChatStore.setState({
				isStreaming: true,
				streamingContent: "",
				streamingThinking: "",
				streamingToolCalls: [],
			});
		});

		const outputStage = container.querySelector("output.chat-output-stage");
		expect(outputStage).not.toBeNull();
		expect(outputStage?.getAttribute("data-stage")).toBe("thinking");

		// No empty blinking cursor or empty streaming bubble above outputStage
		expect(container.querySelector(".cursor-blink")).toBeNull();
		expect(container.querySelector(".chat-message.assistant.streaming")).toBeNull();

		// Once first token arrives, streaming bubble and inline cursor-blink render
		await act(async () => {
			useChatStore.setState({
				isStreaming: true,
				streamingContent: "안녕하세요, 대표님!",
			});
		});

		const streamingBubble = container.querySelector(".chat-message.assistant.streaming");
		expect(streamingBubble).not.toBeNull();
		expect(streamingBubble?.querySelector(".message-content .cursor-blink")).not.toBeNull();
	});
});
