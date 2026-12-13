// @vitest-environment jsdom
/**
 * Regression tests for the r4 burst-approval incident (audit appr_aa728058 /
 * appr_f244dd0c): three approval requests arriving within ~2s must NOT
 * auto-deny each other. The manager must queue them and let the user decide
 * each one independently. Also covers per-turn isolation (r4-fx1 §6).
 */
import { describe, expect, it } from "vitest";
import {
	createChatCodeApprovalManager,
	getSharedChatCodeApprovalManager,
} from "../chat-code-approval";
import { createMemoryWebFs } from "../web-fs";

function makeManager(clock?: () => number) {
	const fs = createMemoryWebFs();
	const withLock = async <T,>(_name: string, fn: () => Promise<T>): Promise<T> => fn();
	return createChatCodeApprovalManager({ fs, clock, withLock });
}

async function request(
	mgr: ReturnType<typeof createChatCodeApprovalManager>,
	n: number,
	turn = "turn-A",
	extra: Record<string, unknown> = {},
) {
	return mgr.requestApproval({
		sessionId: "local-bridge",
		requestId: `req-${n}`,
		toolCallId: `tc-${n}`,
		toolName: "claude:WebFetch",
		target: `https://example.com/page-${n}`,
		args: { url: `https://example.com/page-${n}` },
		turnRequestId: turn,
		...extra,
	});
}

describe("chat-code-approval queue (r4 burst: 3 approvals in 2s)", () => {
	it("queues 3 concurrent requests: 0 auto-deny, head shown first", async () => {
		const mgr = makeManager();
		const r1 = await request(mgr, 1);
		const r2 = await request(mgr, 2);
		const r3 = await request(mgr, 3);

		// No decision must have been forced yet.
		const settled: string[] = [];
		for (const [i, r] of [r1, r2, r3].entries()) {
			void r.decision.then((o) => {
				settled.push(`r${i + 1}:${o.approved ? "approved" : o.reason}`);
			});
		}
		await Promise.resolve();
		await new Promise((resolve) => setTimeout(resolve, 0));
		expect(settled).toEqual([]);

		const queued = mgr.getPendingApprovals();
		expect(queued).toHaveLength(3);
		expect(queued.map((p) => p.toolCallId)).toEqual(["tc-1", "tc-2", "tc-3"]);
		expect(mgr.getActivePending()?.toolCallId).toBe("tc-1");
	});

	it("each queued approval is decided independently (approve/deny mix)", async () => {
		const mgr = makeManager();
		const r1 = await request(mgr, 1);
		const r2 = await request(mgr, 2);
		const r3 = await request(mgr, 3);

		// Approve head (r1) with its own code.
		let res = await mgr.submitChatTurn({ role: "user", text: r1.pending.code });
		expect(res).toMatchObject({ handled: true, approved: true });
		expect(await r1.decision).toMatchObject({ approved: true });
		expect(mgr.getActivePending()?.toolCallId).toBe("tc-2");

		// Deny the new head (r2) with 거부 + its own code.
		res = await mgr.submitChatTurn({
			role: "user",
			text: `거부 ${r2.pending.code}`,
		});
		expect(res).toMatchObject({ handled: true, approved: false, reason: "rejected" });
		expect(await r2.decision).toMatchObject({ approved: false, reason: "rejected" });
		expect(mgr.getActivePending()?.toolCallId).toBe("tc-3");

		// A wrong code must not settle the head.
		res = await mgr.submitChatTurn({
			role: "user",
			text: "APPROVE-DEADBEEF",
		});
		expect(res).toMatchObject({ handled: true, approved: false });
		expect(mgr.getActivePending()?.toolCallId).toBe("tc-3");

		// Approve the last one.
		res = await mgr.submitChatTurn({ role: "user", text: r3.pending.code });
		expect(res).toMatchObject({ handled: true, approved: true });
		expect(await r3.decision).toMatchObject({ approved: true });
		expect(mgr.getActivePending()).toBeNull();
		expect(mgr.getPendingApprovals()).toHaveLength(0);
	});

	it("a code from another queued entry does not approve the head", async () => {
		const mgr = makeManager();
		const r1 = await request(mgr, 1);
		const r2 = await request(mgr, 2);
		// r2's code while r1 is head: must match r2, not disturb r1.
		const res = await mgr.submitChatTurn({ role: "user", text: r2.pending.code });
		expect(res).toMatchObject({ handled: true, approved: true });
		expect(res.approval?.toolCallId).toBe("tc-2");
		expect(await r2.decision).toMatchObject({ approved: true });
		// r1 is still pending and becomes head again.
		expect(mgr.getActivePending()?.toolCallId).toBe("tc-1");
		const res1 = await mgr.submitChatTurn({ role: "user", text: r1.pending.code });
		expect(res1).toMatchObject({ handled: true, approved: true });
	});

	it("per-entry TTL: a later entry can expire while the head stays decidable", async () => {
		let now = 1_700_000_000_000;
		const mgr = makeManager(() => now);
		const r1 = await request(mgr, 1);
		const r2 = await request(mgr, 2, "turn-A", { ttlMs: 1_000 });
		expect(mgr.getPendingApprovals()).toHaveLength(2);
		now += 5_000;
		const res = await mgr.submitChatTurn({ role: "user", text: r2.pending.code });
		expect(res).toMatchObject({ handled: true, approved: false, reason: "expired" });
		expect(await r2.decision).toMatchObject({ approved: false, reason: "expired" });
		// Head (default 5-minute TTL) is untouched.
		expect(mgr.getActivePending()?.toolCallId).toBe("tc-1");
		const res1 = await mgr.submitChatTurn({ role: "user", text: r1.pending.code });
		expect(res1).toMatchObject({ handled: true, approved: true });
	});

	it("cancelTurn settles only that turn; late codes are rejected, other turns survive", async () => {
		const mgr = makeManager();
		const a1 = await request(mgr, 1, "turn-A");
		const a2 = await request(mgr, 2, "turn-A");
		const b1 = await request(mgr, 3, "turn-B");

		await mgr.cancelTurn("turn-A", "cancelled");
		expect(await a1.decision).toMatchObject({ approved: false, reason: "cancelled" });
		expect(await a2.decision).toMatchObject({ approved: false, reason: "cancelled" });

		// Late approval attempt for a cleaned-up turn entry is refused, and
		// reports the true settle reason.
		const late = await mgr.submitChatTurn({ role: "user", text: a1.pending.code });
		expect(late.handled).toBe(true);
		expect(late.approved).toBe(false);
		expect(["cancelled", "already_consumed", "code_mismatch"]).toContain(late.reason);

		// The other turn is unaffected and still decidable.
		expect(mgr.getActivePending()?.toolCallId).toBe("tc-3");
		const res = await mgr.submitChatTurn({ role: "user", text: b1.pending.code });
		expect(res).toMatchObject({ handled: true, approved: true });
	});

	it("cancelSession clears only that session", async () => {
		const mgr = makeManager();
		const s1 = await request(mgr, 1, "turn-A");
		const before = mgr.getPendingApprovals();
		expect(before).toHaveLength(1);
		await mgr.cancelSession("other-session", "cancelled");
		expect(mgr.getPendingApprovals()).toHaveLength(1);
		await mgr.cancelSession("local-bridge", "cancelled");
		expect(mgr.getPendingApprovals()).toHaveLength(0);
		expect(await s1.decision).toMatchObject({ approved: false });
	});

	it("shared manager starts empty (test isolation)", async () => {
		const mgr = getSharedChatCodeApprovalManager();
		await mgr.cancelPending("cancelled");
		expect(mgr.getPendingApprovals()).toHaveLength(0);
	});
});
