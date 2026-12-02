// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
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
	const actual =
		await importOriginal<typeof import("../../lib/web-runtime/web-assets")>();
	return {
		...actual,
		isWebMode: () => true,
	};
});

import { ChatArea } from "../ChatArea";

describe("ChatArea collapsible tool-calls-group", () => {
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

	it("groups completed msg.toolCalls into a collapsed-by-default single-line <details> with count & error summary and expands on click", async () => {
		useChatStore.setState({
			messages: [
				{
					id: "msg-tools-1",
					role: "assistant",
					content: "작업 완료했습니다.",
					timestamp: Date.now(),
					toolCalls: [
						{
							toolCallId: "tc-1",
							toolName: "read_file",
							args: { path: "/a.txt" },
							status: "success",
							output: "ok",
						},
						{
							toolCallId: "tc-2",
							toolName: "execute_command",
							args: { command: "ls" },
							status: "error",
							output: "failed",
						},
					],
				},
			],
		});

		render(<ChatArea />);

		const group = screen.getByTestId("chat-tool-calls-group") as HTMLDetailsElement;
		expect(group.tagName.toLowerCase()).toBe("details");
		expect(group.classList.contains("tool-calls-group")).toBe(true);
		expect(group.open).toBe(false);
		expect(group.hasAttribute("open")).toBe(false);

		const summary = group.querySelector("summary.tool-calls-group__summary");
		expect(summary).not.toBeNull();
		expect(summary?.textContent).toContain("2");
		expect(summary?.textContent).toContain("오류 1");

		// Clicking summary opens the details element and reveals DeferredToolActivity items
		fireEvent.click(summary as HTMLElement);
		expect(group.open).toBe(true);
		expect(
			await screen.findByText(/파일 읽기|Read File/, {}, { timeout: 5_000 }),
		).toBeDefined();
	});

	it("groups streamingToolCalls into a collapsed-by-default <details> showing running count and active tool name", () => {
		useChatStore.setState({
			isStreaming: true,
			streamingContent: "",
			streamingThinking: "",
			streamingToolCalls: [
				{
					toolCallId: "tc-done",
					toolName: "list_dir",
					args: { path: "/workspace" },
					status: "success",
					output: "files",
				},
				{
					toolCallId: "tc-run",
					toolName: "read_file",
					args: { path: "/workspace/README.md" },
					status: "running",
				},
			],
		});

		render(<ChatArea />);

		const group = screen.getByTestId("chat-tool-calls-group") as HTMLDetailsElement;
		expect(group.tagName.toLowerCase()).toBe("details");
		expect(group.open).toBe(false);

		const summary = group.querySelector("summary.tool-calls-group__summary");
		expect(summary).not.toBeNull();
		expect(summary?.textContent).toContain("1/2");
		expect(summary?.textContent).toContain("read_file");
	});

	it("does not render chat-tool-calls-group when toolCalls is empty", () => {
		useChatStore.setState({
			messages: [
				{
					id: "msg-empty-tools",
					role: "assistant",
					content: "도구 없이 답변했습니다.",
					timestamp: Date.now(),
					toolCalls: [],
				},
			],
			isStreaming: true,
			streamingContent: "스트리밍 중",
			streamingToolCalls: [],
		});

		render(<ChatArea />);
		expect(screen.queryByTestId("chat-tool-calls-group")).toBeNull();
	});
});
