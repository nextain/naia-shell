import { describe, expect, it } from "vitest";
import {
	buildApprovalCardViewModel,
	classifyApprovalTier,
	redactApprovalCodes,
	tokenizeToolName,
} from "../src/approval-policy.js";
import type { ChatApprovalRequest } from "../src/types.js";

describe("ui-chat-core approval-policy", () => {
	describe("tokenizeToolName", () => {
		it("splits across punctuation, whitespace, and camelCase boundaries", () => {
			expect(tokenizeToolName("gmail.send")).toEqual(["gmail", "send"]);
			expect(tokenizeToolName("file.read_write")).toEqual([
				"file",
				"read",
				"write",
			]);
			expect(tokenizeToolName("sendEmail")).toEqual(["send", "email"]);
			expect(tokenizeToolName("ns:api/v1-deleteItem")).toEqual([
				"ns",
				"api",
				"v1",
				"delete",
				"item",
			]);
		});
	});

	describe("classifyApprovalTier", () => {
		it("classifies read-only inspection tools as auto when no higher-risk token is present", () => {
			expect(classifyApprovalTier("file.read")).toBe("auto");
			expect(classifyApprovalTier("fs.read")).toBe("auto");
			expect(classifyApprovalTier("kb_search")).toBe("auto");
			expect(classifyApprovalTier("doc.outline")).toBe("auto");
			expect(classifyApprovalTier("custom_tool", { readOnly: true })).toBe(
				"auto",
			);
		});

		it("classifies compound read+write and standard mutating tools as confirm (highest-risk wins)", () => {
			expect(classifyApprovalTier("file.read_write")).toBe("confirm");
			expect(classifyApprovalTier("skill_ax_doc_write")).toBe("confirm");
			expect(classifyApprovalTier("fs.write")).toBe("confirm");
			expect(classifyApprovalTier("word.apply_patch")).toBe("confirm");
			expect(classifyApprovalTier("shell.run_build")).toBe("confirm");
			expect(classifyApprovalTier("unknown.custom_op")).toBe("confirm");
			expect(classifyApprovalTier("")).toBe("confirm");
		});

		it("classifies external sends, destructive deletes, and secret-adjacent actions as explicit_code", () => {
			expect(classifyApprovalTier("gmail.send")).toBe("explicit_code");
			expect(classifyApprovalTier("mail.send")).toBe("explicit_code");
			expect(classifyApprovalTier("sendEmail")).toBe("explicit_code");
			expect(classifyApprovalTier("skill_ax_doc_delete")).toBe("explicit_code");
			expect(classifyApprovalTier("fs.delete")).toBe("explicit_code");
			expect(classifyApprovalTier("mail.send_email")).toBe("explicit_code");
			expect(classifyApprovalTier("export_external")).toBe("explicit_code");
			expect(classifyApprovalTier("vault.secret_read")).toBe("explicit_code");
			// CamelCase secret & external-share patterns MUST never auto-approve
			expect(classifyApprovalTier("file.readApiKey")).toBe("explicit_code");
			expect(classifyApprovalTier("file.readShareExternal")).toBe(
				"explicit_code",
			);
			expect(classifyApprovalTier("readPrivateKey")).toBe("explicit_code");
			expect(classifyApprovalTier("exportExternalData")).toBe("explicit_code");
			expect(classifyApprovalTier("file.readEnv")).toBe("explicit_code");
			expect(
				classifyApprovalTier("custom_tool", { irreversible: true }),
			).toBe("explicit_code");
			expect(
				classifyApprovalTier("custom_tool", { externalSideEffect: true }),
			).toBe("explicit_code");
			expect(
				classifyApprovalTier("custom_tool", { secretAdjacent: true }),
			).toBe("explicit_code");
		});

		it("never auto-approves read-only tools targeting restricted/sensitive nouns", () => {
			expect(classifyApprovalTier("file.readConfig")).toBe("confirm");
			expect(classifyApprovalTier("file.readSystem")).toBe("confirm");
			expect(classifyApprovalTier("file.readExternal", { readOnly: true })).toBe(
				"confirm",
			);
		});
	});

	describe("redactApprovalCodes & buildApprovalCardViewModel", () => {
		it("redacts raw APPROVE-... tokens cleanly", () => {
			expect(
				redactApprovalCodes("Write file (APPROVE-9F2A1B3C) to disk"),
			).toBe("Write file to disk");
			expect(redactApprovalCodes("APPROVE-9F2A1B3C: proposal.hwpx")).toBe(
				"proposal.hwpx",
			);
		});

		it("hides and redacts raw APPROVE codes in target, summary, and code on confirm tier", () => {
			const approval: ChatApprovalRequest = {
				requestId: "req-confirm-1",
				toolName: "word.apply_patch",
				tier: "confirm",
				target: "proposal.hwpx (APPROVE-9F2A1B3C)",
				summary: "Update section 2 table using APPROVE-9F2A1B3C",
				byteLength: 4096,
				expiresAt: 2_000_000,
				code: "APPROVE-9F2A1B3C",
			};

			const vm = buildApprovalCardViewModel(approval);
			expect(vm.showRawCode).toBe(false);
			expect(vm.code).toBeUndefined();
			expect(vm.displayCode).toBeUndefined();
			expect(vm.target).not.toContain("APPROVE-9F2A1B3C");
			expect(vm.summary).not.toContain("APPROVE-9F2A1B3C");
			expect(vm.target).toBe("proposal.hwpx");
			expect(vm.summary).toBe("Update section 2 table using");
			expect(vm.allowOneClickConfirm).toBe(true);
			expect(vm.requiresExplicitCode).toBe(false);
			expect(vm.copyCodeAllowed).toBe(false);
			expect(vm.isExpired(1_999_999)).toBe(false);
			expect(vm.isExpired(2_000_000)).toBe(true);
		});

		it("shows raw code ONLY on explicit_code tier and respects DLP clipboard blocking", () => {
			const approval: ChatApprovalRequest = {
				requestId: "req-code-1",
				toolName: "mail.send_email",
				tier: "explicit_code",
				target: "external-partner",
				summary: "Send draft externally",
				expiresAt: 5_000_000,
				code: "APPROVE-987654",
			};

			const standardVm = buildApprovalCardViewModel(approval, { mode: "none" });
			expect(standardVm.showRawCode).toBe(true);
			expect(standardVm.displayCode).toBe("APPROVE-987654");
			expect(standardVm.allowOneClickConfirm).toBe(false);
			expect(standardVm.requiresExplicitCode).toBe(true);
			expect(standardVm.copyCodeAllowed).toBe(true);

			const modeAVm = buildApprovalCardViewModel(approval, {
				mode: "mode-a",
			});
			expect(modeAVm.showRawCode).toBe(true);
			expect(modeAVm.copyCodeAllowed).toBe(false);

			const modeBVm = buildApprovalCardViewModel(approval, {
				mode: "mode-b",
			});
			expect(modeBVm.showRawCode).toBe(true);
			expect(modeBVm.copyCodeAllowed).toBe(false);

			const modeCFlexibleVm = buildApprovalCardViewModel(approval, {
				mode: "mode-c",
			});
			expect(modeCFlexibleVm.showRawCode).toBe(true);
			expect(modeCFlexibleVm.copyCodeAllowed).toBe(true);

			const modeCTightenedVm = buildApprovalCardViewModel(approval, {
				mode: "mode-c",
				blockClipboardCopy: true,
			});
			expect(modeCTightenedVm.showRawCode).toBe(true);
			expect(modeCTightenedVm.copyCodeAllowed).toBe(false);
		});
	});
});
