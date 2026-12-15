// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { saveConfig } from "../../lib/config";
import { setLocale } from "../../lib/i18n";
import { useChatStore } from "../../stores/chat";
import { isHtmlGenerationActive } from "../ChatArea";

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

const CHATAREA_PATH = resolve(import.meta.dirname, "../ChatArea.tsx");

function tool(name: string, path: string, status: "running" | "success" | "error") {
	return { toolName: name, args: { path }, status };
}

describe("chat html generation status", () => {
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

	it("shows html-generation-status while writing .html and hides when done", () => {
		expect(isHtmlGenerationActive([tool("write", "work/vibe/lesson.html", "running")], "")).toBe(true);
		expect(isHtmlGenerationActive([tool("write", "work/vibe/lesson.html", "success")], "")).toBe(false);
		expect(isHtmlGenerationActive([tool("read", "work/vibe/lesson.html", "running")], "")).toBe(false);
		expect(isHtmlGenerationActive([], "<!DOCTYPE html><html><body>hi</body></html>")).toBe(true);
		expect(isHtmlGenerationActive([], "<html><body>hi</body></html>")).toBe(true);
		expect(isHtmlGenerationActive([], "plain text reply")).toBe(false);
		expect(isHtmlGenerationActive(undefined, "")).toBe(false);
	});

	it("renders the exact progress notice with html-generation-status testid", () => {
		const src = readFileSync(CHATAREA_PATH, "utf8");
		expect(src).toContain('data-testid="html-generation-status"');
		expect(src).toContain("HTML 페이지를 만들고 있습니다 (보통 30초~1분 정도 걸립니다)...");
		expect(src).toContain("isHtmlGenerationActive(streamingToolCalls, streamingContent)");
	});

	it("mounts the real status notice with the exact wording while an html write is running", () => {
		useChatStore.setState({
			isStreaming: true,
			streamingContent: "",
			streamingThinking: "",
			streamingToolCalls: [
				{
					toolCallId: "tc-html-1",
					toolName: "write",
					args: { path: "work/vibe/lesson.html" },
					status: "running",
				},
			],
		});
		render(<ChatArea />);
		const status = screen.getByTestId("html-generation-status");
		expect(status).toBeInTheDocument();
		expect(status).toHaveTextContent(
			"HTML 페이지를 만들고 있습니다 (보통 30초~1분 정도 걸립니다)...",
		);
	});

	it("unmounts the real status notice when the html write completes or no html is streaming", () => {
		useChatStore.setState({
			isStreaming: true,
			streamingContent: "",
			streamingThinking: "",
			streamingToolCalls: [
				{
					toolCallId: "tc-html-2",
					toolName: "write",
					args: { path: "work/vibe/lesson.html" },
					status: "success",
					output: "ok",
				},
			],
		});
		render(<ChatArea />);
		expect(screen.queryByTestId("html-generation-status")).toBeNull();
		cleanup();
		useChatStore.setState({
			isStreaming: true,
			streamingContent: "plain text reply",
			streamingThinking: "",
			streamingToolCalls: [],
		});
		render(<ChatArea />);
		expect(screen.queryByTestId("html-generation-status")).toBeNull();
	});
});
