// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { isHtmlGenerationActive } from "../ChatArea";

const CHATAREA_PATH = resolve(import.meta.dirname, "../ChatArea.tsx");

function tool(name: string, path: string, status: "running" | "success" | "error") {
	return { toolName: name, args: { path }, status };
}

describe("chat html generation status", () => {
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
});
