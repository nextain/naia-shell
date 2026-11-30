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

describe("ChatArea explorer-to-chat path insertion & drag-and-drop", () => {
	beforeEach(() => {
		localStorage.clear();
		saveConfig({
			provider: "naia",
			model: "naia-default",
			apiKey: "",
			naiaKey: "test-key",
			ttsEnabled: false,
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
	});

	it("inserts @<relPath> into textarea when naia:insert-chat-path custom event is dispatched", async () => {
		render(<ChatArea />);
		const textarea = screen.getByRole("textbox") as HTMLTextAreaElement;

		await act(async () => {
			window.dispatchEvent(
				new CustomEvent("naia:insert-chat-path", {
					detail: { path: "work/docs/plan.md", isDir: false },
				}),
			);
		});

		expect(textarea.value).toBe("@work/docs/plan.md ");
	});

	it("inserts @<relPath> into textarea when application/x-naia-path is dropped onto chat input bar", async () => {
		const { container } = render(<ChatArea />);
		const textarea = screen.getByRole("textbox") as HTMLTextAreaElement;
		const inputBar = container.querySelector(".chat-input-bar") as HTMLElement;
		expect(inputBar).not.toBeNull();

		const dataTransfer = {
			types: ["application/x-naia-path", "text/plain"],
			getData: (type: string) =>
				type === "application/x-naia-path"
					? "work/docs/plan.md"
					: "@work/docs/plan.md",
			dropEffect: "none",
		};

		await act(async () => {
			fireEvent.dragOver(inputBar, { dataTransfer });
			fireEvent.drop(inputBar, { dataTransfer });
		});

		expect(textarea.value).toBe("@work/docs/plan.md ");
	});
});
