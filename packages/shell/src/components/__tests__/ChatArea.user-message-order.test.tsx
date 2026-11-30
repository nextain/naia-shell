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

describe("ChatArea immediate user message visibility and ordering", () => {
	const scrollSpy = vi.fn();

	beforeEach(() => {
		scrollSpy.mockReset();
		localStorage.clear();
		saveConfig({
			provider: "naia",
			model: "naia-default",
			apiKey: "",
			naiaKey: "test-key",
			ttsEnabled: true,
			locale: "ko",
		});
		Element.prototype.scrollIntoView = scrollSpy;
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

	it.each(["floating", "rail"] as const)(
		"adds and renders the user message synchronously on submit above AI thinking/streaming in %s variant",
		async (variant) => {
			const { container } = render(<ChatArea variant={variant} />);
			const input = screen.getByRole("textbox");

			fireEvent.change(input, { target: { value: "내가 보낸 메시지가 먼저 보여야 해" } });
			// Submit WITHOUT awaiting async microtasks — user message must enter store immediately!
			fireEvent.keyDown(input, { key: "Enter", code: "Enter" });

			const storeMessagesImmediate = useChatStore.getState().messages;
			expect(storeMessagesImmediate.some((m) => m.role === "user" && m.content === "내가 보낸 메시지가 먼저 보여야 해")).toBe(true);

			const userBubble = container.querySelector(".chat-message.user");
			expect(userBubble).not.toBeNull();
			expect(userBubble?.textContent).toContain("내가 보낸 메시지가 먼저 보여야 해");

			// Flush async turn setup so outputStage("thinking") renders
			await act(async () => {
				await Promise.resolve();
				await Promise.resolve();
				await Promise.resolve();
			});

			const outputStage = container.querySelector("output.chat-output-stage");
			expect(outputStage).not.toBeNull();
			expect(outputStage?.getAttribute("data-stage")).toBe("thinking");

			// User message must appear ABOVE the thinking indicator in DOM order
			const orderToThinking = userBubble!.compareDocumentPosition(outputStage!);
			expect(orderToThinking & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

			// Once streaming starts, user message must remain ABOVE the assistant streaming bubble
			await act(async () => {
				useChatStore.setState({
					isStreaming: true,
					streamingContent: "네, 바로 보이도록 처리했어요!",
				});
			});

			const assistantStreaming = container.querySelector(".chat-message.assistant.streaming");
			expect(assistantStreaming).not.toBeNull();
			const orderToStreaming = userBubble!.compareDocumentPosition(assistantStreaming!);
			expect(orderToStreaming & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

			expect(scrollSpy).toHaveBeenCalled();
		},
	);
});
