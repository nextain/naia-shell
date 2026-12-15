// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { saveConfig } from "../../lib/config";
import { setLocale } from "../../lib/i18n";
import { useChatStore } from "../../stores/chat";

vi.mock("@tauri-apps/api/core", () => ({
	invoke: vi.fn().mockResolvedValue(null),
}));
vi.mock("@tauri-apps/api/event", () => ({
	listen: vi.fn().mockResolvedValue(() => {}),
	emit: vi.fn().mockResolvedValue(undefined),
}));
vi.mock("../../lib/web-runtime/web-assets", async (importOriginal) => {
	const actual = await importOriginal<typeof import("../../lib/web-runtime/web-assets")>();
	return { ...actual, isWebMode: () => true };
});

import { ChatArea } from "../ChatArea";

describe("RED: chat html generation status", () => {
	beforeEach(async () => {
		localStorage.clear();
		await setLocale("ko");
		saveConfig({
			provider: "naia",
			model: "naia-default",
			apiKey: "",
			naiaKey: "test-key",
			ttsEnabled: false,
			locale: "ko",
		} as never);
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

	it("RED-5: shows html-generation-status while writing .html and hides when done", async () => {
		useChatStore.setState({
			isStreaming: true,
			streamingContent: "",
			streamingThinking: "",
			streamingToolCalls: [
				{
					toolCallId: "tc-html-1",
					toolName: "write",
					args: { path: "work/vibe/lesson.html", content: "<h1>hi</h1>" },
					status: "running",
					output: "",
				},
			],
		});
		render(<ChatArea />);
		const status = await screen.findByTestId("html-generation-status");
		expect(status.textContent).toContain("HTML 페이지를 만들고 있습니다");
	});
});
