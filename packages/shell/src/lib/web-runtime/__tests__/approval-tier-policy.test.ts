import { describe, expect, it } from "vitest";
import {
	classifyShellApprovalTier,
	getShellApprovalTierLabel,
	redactApprovalCodeTokens,
	tokenizeApprovalToolName,
} from "../approval-tier-policy";
import { LOCAL_BRIDGE_APPROVAL_SESSION_ID } from "../chat-code-approval";

describe("approval-tier-policy", () => {
	it("tokenizes tool names across separators and camelCase boundaries", () => {
		expect(tokenizeApprovalToolName("file.readApiKey")).toEqual([
			"file",
			"read",
			"api",
			"key",
		]);
		expect(tokenizeApprovalToolName("file.readShareExternal")).toEqual([
			"file",
			"read",
			"share",
			"external",
		]);
		expect(tokenizeApprovalToolName("mcp:gmail_send-message")).toEqual([
			"mcp",
			"gmail",
			"send",
			"message",
		]);
	});

	it("redacts spoofed APPROVE tokens cleanly", () => {
		expect(redactApprovalCodeTokens("work/report.md (APPROVE-SPOOFED1)")).toBe(
			"work/report.md",
		);
		expect(
			redactApprovalCodeTokens("Update work/report.md APPROVE-SPOOFED1"),
		).toBe("Update work/report.md");
		expect(redactApprovalCodeTokens("APPROVE-SPOOFED1")).toBe("[REDACTED]");
		expect(redactApprovalCodeTokens("work/docs/memo.md")).toBe(
			"work/docs/memo.md",
		);
	});

	it("classifies highest-risk tools, secrets, external shares, and local-bridge as explicit_code", () => {
		expect(
			classifyShellApprovalTier({ toolName: "file.readApiKey" }),
		).toBe("explicit_code");
		expect(
			classifyShellApprovalTier({ toolName: "file.readShareExternal" }),
		).toBe("explicit_code");
		expect(
			classifyShellApprovalTier({ toolName: "gmail.send" }),
		).toBe("explicit_code");
		expect(
			classifyShellApprovalTier({ toolName: "execute_command" }),
		).toBe("explicit_code");
		expect(
			classifyShellApprovalTier({
				toolName: "file.read",
				sessionId: LOCAL_BRIDGE_APPROVAL_SESSION_ID,
			}),
		).toBe("explicit_code");
		expect(
			classifyShellApprovalTier({
				toolName: "skill_ax_doc_write",
				target: "AGENTS.md",
				args: { path: "AGENTS.md" },
			}),
		).toBe("explicit_code");
		expect(
			classifyShellApprovalTier({
				toolName: "vivari_workspace_write",
				target: "work/.env.local",
				args: { path: "work/.env.local" },
			}),
		).toBe("explicit_code");
	});

	it("classifies strict pure read-only and safe Web OPFS workspace writes as auto", () => {
		expect(
			classifyShellApprovalTier({
				toolName: "file.read",
				target: "work/docs/memo.md",
			}),
		).toBe("auto");
		expect(
			classifyShellApprovalTier({
				toolName: "vivari_workspace_write",
				target: "work/docs/memo.md",
				args: { path: "work/docs/memo.md", content: "hello" },
			}),
		).toBe("auto");
		expect(
			classifyShellApprovalTier({
				toolName: "skill_memory_save",
				args: { key: "pref.theme", value: "dark" },
			}),
		).toBe("auto");
		expect(
			classifyShellApprovalTier({
				toolName: "vivari_workspace_write",
				target: ".ax/schedule.json",
				args: { path: ".ax/schedule.json", content: "{}" },
			}),
		).toBe("auto");
		expect(
			classifyShellApprovalTier({
				toolName: "vivari_workspace_write",
				target: ".ax/work-ledger.json",
				args: { path: ".ax/work-ledger.json", content: "{}" },
			}),
		).toBe("auto");
	});

	it("keeps .ax/decisions.json, .ax/other.json, sensitive files, destructive ops, and local-bridge strictly gated", () => {
		expect(
			classifyShellApprovalTier({
				toolName: "vivari_workspace_write",
				target: ".ax/decisions.json",
				args: { path: ".ax/decisions.json", content: "{}" },
			}),
		).toBe("confirm");
		expect(
			classifyShellApprovalTier({
				toolName: "vivari_workspace_write",
				target: ".ax/other.json",
				args: { path: ".ax/other.json", content: "{}" },
			}),
		).toBe("confirm");
		expect(
			classifyShellApprovalTier({
				toolName: "skill_memory_save",
				sessionId: LOCAL_BRIDGE_APPROVAL_SESSION_ID,
				args: { key: "pref.theme", value: "dark" },
			}),
		).toBe("explicit_code");
		expect(
			classifyShellApprovalTier({
				toolName: "vivari_workspace_write",
				target: ".ax/schedule.json",
				sessionId: LOCAL_BRIDGE_APPROVAL_SESSION_ID,
				args: { path: ".ax/schedule.json", content: "{}" },
			}),
		).toBe("explicit_code");
		expect(
			classifyShellApprovalTier({
				toolName: "skill_ax_schedule_delete",
				args: { id: "sched-1" },
			}),
		).toBe("explicit_code");
		expect(
			classifyShellApprovalTier({
				toolName: "vivari_workspace_write",
				target: "MEMORY.md",
				args: { path: "MEMORY.md", content: "secret" },
			}),
		).toBe("explicit_code");
		expect(
			classifyShellApprovalTier({
				toolName: "vivari_workspace_write",
				target: "SOUL.md",
				args: { path: "SOUL.md", content: "secret" },
			}),
		).toBe("explicit_code");
		expect(
			classifyShellApprovalTier({
				toolName: "vivari_workspace_write",
				args: { scope: "app", path: "local-bridge/execute_command" },
			}),
		).toBe("explicit_code");
		expect(
			classifyShellApprovalTier({
				toolName: "vivari_workspace_write",
				args: { scope: "app", path: "local-bridge/status" },
			}),
		).toBe("explicit_code");
		expect(
			classifyShellApprovalTier({
				toolName: "vivari_workspace_write",
				args: { scope: "app", path: "mail-app/send_message" },
			}),
		).toBe("explicit_code");
		expect(
			classifyShellApprovalTier({
				toolName: "skill_ax_schedule_upsert",
				sessionId: LOCAL_BRIDGE_APPROVAL_SESSION_ID,
				args: { title: "회의" },
			}),
		).toBe("explicit_code");
	});

	it("classifies non-destructive mutations and unknown tools as confirm (fail-closed)", () => {
		expect(
			classifyShellApprovalTier({
				toolName: "custom.mutate",
				target: "work/report.md",
			}),
		).toBe("confirm");
		expect(
			classifyShellApprovalTier({
				toolName: "unknown.tool",
			}),
		).toBe("confirm");
	});

	it("provides human-readable tier badges", () => {
		expect(getShellApprovalTierLabel("explicit_code").badge).toContain(
			"Explicit Code",
		);
		expect(getShellApprovalTierLabel("confirm").badge).toContain("Confirm");
		expect(getShellApprovalTierLabel("auto").badge).toContain("Auto");
	});
});
