import { describe, expect, it } from "vitest";
import {
	classifyClaudeHookTool,
	decideClaudeHookAction,
} from "../src/claude-permission.js";

/**
 * Item 3 regression: the visible-browser tool (`browser_open`, exposed to the
 * model through the bundled MCP server when the bridge runs with
 * --allow-browser) must classify as the `browser` tool class and go through
 * the approval card (verdict `ask`) — never silently allowed or denied.
 * When --allow-browser is off it must deny with re-run guidance.
 */
describe("claude permission browser-control tool gate (item 3)", () => {
	it("classifies browser_open (and mcp-prefixed form) as browser class", () => {
		expect(classifyClaudeHookTool("browser_open")).toBe("browser");
		expect(classifyClaudeHookTool("browser_navigate")).toBe("browser");
		expect(classifyClaudeHookTool("browser_snapshot")).toBe("browser");
		expect(classifyClaudeHookTool("browser_screenshot")).toBe("browser");
		expect(classifyClaudeHookTool("mcp__naia-mcp__browser_open")).toBe("browser");
		// Existing classes are unchanged.
		expect(classifyClaudeHookTool("WebFetch")).toBe("browser");
		expect(classifyClaudeHookTool("Bash")).toBe("exec");
		expect(classifyClaudeHookTool("Write")).toBe("exec");
	});

	it("asks via the approval card when --allow-browser is on", () => {
		const action = decideClaudeHookAction(
			{ toolName: "browser_open", toolInput: { url: "https://example.com" } },
			{ allowExec: false, allowBrowser: true, workspaceAllow: [] },
		);
		expect(action.verdict).toBe("ask");
		expect(action.toolClass).toBe("browser");
		expect(action.summary).toContain("https://example.com");
	});

	it("denies with --allow-browser guidance when the flag is off", () => {
		const action = decideClaudeHookAction(
			{ toolName: "browser_open", toolInput: { url: "https://example.com" } },
			{ allowExec: false, allowBrowser: false, workspaceAllow: [] },
		);
		expect(action.verdict).toBe("deny");
		expect(action.reason ?? "").toContain("--allow-browser");
	});
});
