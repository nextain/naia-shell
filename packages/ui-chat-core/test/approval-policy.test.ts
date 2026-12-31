import { describe, expect, it } from "vitest";
import {
	buildApprovalCardViewModel,
	classifyApprovalTier,
} from "../src/approval-policy.js";
import type { ChatApprovalRequest } from "../src/types.js";

describe("ui-chat-core approval-policy", () => {
	describe("classifyApprovalTier", () => {
		it("classifies read-only inspection tools as auto", () => {
			expect(classifyApprovalTier("fs.read")).toBe("auto");
			expect(classifyApprovalTier("kb_search")).toBe("auto");
			expect(classifyApprovalTier("doc.outline")).toBe("auto");
			expect(classifyApprovalTier("custom_tool", { readOnly: true })).toBe(
				"auto",
			);
		});

		it("classifies standard local writes and edits as confirm", () => {
			expect(classifyApprovalTier("fs.write")).toBe("confirm");
			expect(classifyApprovalTier("word.apply_patch")).toBe("confirm");
			expect(classifyApprovalTier("shell.run_build")).toBe("confirm");
		});

		it("classifies irreversible deletes, external sends, and secret-adjacent actions as explicit_code", () => {
			expect(classifyApprovalTier("fs.delete")).toBe("explicit_code");
			expect(classifyApprovalTier("mail.send_email")).toBe("explicit_code");
			expect(classifyApprovalTier("export_external")).toBe("explicit_code");
			expect(classifyApprovalTier("vault.secret_read")).toBe("explicit_code");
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
	});

	describe("buildApprovalCardViewModel", () => {
		it("hides raw APPROVE codes on confirm tier and enables 1-click confirmation", () => {
			const approval: ChatApprovalRequest = {
				requestId: "req-confirm-1",
				toolName: "word.apply_patch",
				tier: "confirm",
				target: "proposal.hwpx",
				summary: "Update section 2 table",
				byteLength: 4096,
				expiresAt: 2_000_000,
				code: "APPROVE-123456",
			};

			const vm = buildApprovalCardViewModel(approval);
			expect(vm.showRawCode).toBe(false);
			expect(vm.displayCode).toBeUndefined();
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

			const dlpBlockedVm = buildApprovalCardViewModel(approval, {
				mode: "mode-a",
				blockClipboardCopy: true,
			});
			expect(dlpBlockedVm.showRawCode).toBe(true);
			expect(dlpBlockedVm.copyCodeAllowed).toBe(false);

			const modeCVm = buildApprovalCardViewModel(approval, {
				mode: "mode-c",
			});
			expect(modeCVm.copyCodeAllowed).toBe(false);
		});
	});
});
