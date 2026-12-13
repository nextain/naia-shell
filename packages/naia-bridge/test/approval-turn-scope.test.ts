import { describe, expect, it } from "vitest";
import { ExecutionManager } from "../src/adapters.js";
import { BridgeApprovalCoordinator } from "../src/approval.js";

/**
 * Item 2a (bridge side): when a turn ends, its undecided approvals are
 * cleaned up so nothing leaks into the next turn, and late decisions are
 * refused instead of executed.
 */
describe("bridge turn-scoped approval cleanup", () => {
	it("cancels a turn's pending approvals, refuses late decisions, spares other turns", () => {
		const coordinator = new BridgeApprovalCoordinator();
		const manager = new ExecutionManager({ approvalCoordinator: coordinator });

		const a1 = coordinator.createApproval({
			tool: "claude:WebFetch",
			summary: "WebFetch https://example.com/1",
			digest: "d1",
			tokenId: "claude-perm:turn-A",
		});
		const a2 = coordinator.createApproval({
			tool: "claude:WebFetch",
			summary: "WebFetch https://example.com/2",
			digest: "d2",
			tokenId: "claude-perm:turn-A",
		});
		const b1 = coordinator.createApproval({
			tool: "claude:WebFetch",
			summary: "WebFetch https://example.com/3",
			digest: "d3",
			tokenId: "claude-perm:turn-B",
		});
		manager.trackPermissionApproval("turn-A", a1.approvalId);
		manager.trackPermissionApproval("turn-A", a2.approvalId);
		manager.trackPermissionApproval("turn-B", b1.approvalId);

		manager.cancelPendingPermissionApprovals("turn-A");

		expect(coordinator.get(a1.approvalId)?.status).toBe("canceled");
		expect(coordinator.get(a2.approvalId)?.status).toBe("canceled");
		// The other turn is untouched and still decidable.
		expect(coordinator.get(b1.approvalId)?.status).toBe("pending");

		// Late decisions on cleaned-up approvals are refused, not executed.
		const late = coordinator.decide(a1.approvalId, {
			decision: "approve",
			approvalCode: a1.approvalCode,
		});
		expect(late.ok).toBe(false);
		expect(late.httpStatus).toBe(409);

		const ok = coordinator.decide(b1.approvalId, {
			decision: "approve",
			approvalCode: b1.approvalCode,
		});
		expect(ok.ok).toBe(true);
		expect(ok.approved).toBe(true);
	});
});
