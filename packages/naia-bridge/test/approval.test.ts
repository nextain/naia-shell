import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { BridgeApprovalCoordinator } from "../src/approval.js";
import { type BridgeServerHandle, createBridgeServer } from "../src/server.js";

async function pairAndGetToken(port: number, pairingCode: string): Promise<string> {
	const res = await fetch(`http://127.0.0.1:${port}/v1/pair/exchange`, {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify({ code: pairingCode }),
	});
	expect(res.status).toBe(200);
	const data = (await res.json()) as { token: string };
	return data.token;
}

describe("B-P0-1 BridgeApprovalCoordinator & 202 Approval State Machine", () => {
	let stateDir: string;
	let workspaceDir: string;
	let handle: BridgeServerHandle | null = null;

	beforeEach(async () => {
		stateDir = await fs.mkdtemp(path.join(os.tmpdir(), "naia-bridge-appr-state-"));
		workspaceDir = await fs.mkdtemp(path.join(os.tmpdir(), "naia-bridge-appr-ws-"));
	});

	afterEach(async () => {
		if (handle) {
			await handle.close();
			handle = null;
		}
		await fs.rm(stateDir, { recursive: true, force: true });
		await fs.rm(workspaceDir, { recursive: true, force: true });
	});

	it("enforces monotonic state transitions, TTL expiration, idempotency, and cancel", () => {
		let nowMs = 1_700_000_000_000;
		const coordinator = new BridgeApprovalCoordinator({
			now: () => nowMs,
			defaultTtlMs: 5_000,
		});

		// 1. pending -> approved (idempotent re-approve, conflicting deny/cancel rejected)
		const req1 = coordinator.createApproval({
			tool: "local_exec",
			summary: "Run rm -rf build",
			digest: "digest-1",
		});
		expect(req1.status).toBe("pending");
		expect(req1.expiresAt).toBe(nowMs + 5_000);

		// Approving without approvalCode or with wrong approvalCode is rejected
		const missingCode = coordinator.decide(req1.approvalId, { decision: "approve" });
		expect(missingCode.ok).toBe(false);
		expect(missingCode.httpStatus).toBe(400);
		expect(missingCode.error).toBe("approval_code_required");

		const wrongCode = coordinator.decide(req1.approvalId, {
			decision: "approve",
			approvalCode: "APPROVE-00000000",
		});
		expect(wrongCode.ok).toBe(false);
		expect(wrongCode.httpStatus).toBe(400);
		expect(wrongCode.error).toBe("invalid_approval_code");

		const dec1 = coordinator.decide(req1.approvalId, {
			decision: "approve",
			approvalCode: req1.approvalCode,
		});
		expect(dec1.ok).toBe(true);
		expect(dec1.status).toBe("approved");
		expect(typeof dec1.approvalToken).toBe("string");

		// Idempotent re-approve returns same approved status & token
		const dec1Again = coordinator.decide(req1.approvalId, {
			decision: "approve",
			approvalCode: req1.approvalCode,
		});
		expect(dec1Again.ok).toBe(true);
		expect(dec1Again.status).toBe("approved");
		expect(dec1Again.approvalToken).toBe(dec1.approvalToken);

		// Conflicting deny/cancel after approve is rejected (monotonic)
		const conflictDeny = coordinator.decide(req1.approvalId, { decision: "deny" });
		expect(conflictDeny.ok).toBe(false);
		expect(conflictDeny.status).toBe("approved");

		const conflictCancel = coordinator.cancel(req1.approvalId);
		expect(conflictCancel.ok).toBe(false);
		expect(conflictCancel.status).toBe("approved");

		// Single-use approval token consumption bound to digest
		expect(coordinator.consumeApprovalToken(dec1.approvalToken!, "wrong-digest")).toBe(false);
		expect(coordinator.consumeApprovalToken(dec1.approvalToken!, "digest-1")).toBe(true);
		// Second use of single-use token fails
		expect(coordinator.consumeApprovalToken(dec1.approvalToken!, "digest-1")).toBe(false);

		// 2. pending -> denied
		const req2 = coordinator.createApproval({
			tool: "local_exec",
			summary: "Run curl",
			digest: "digest-2",
		});
		const dec2 = coordinator.decide(req2.approvalId, { decision: "deny" });
		expect(dec2.ok).toBe(true);
		expect(dec2.status).toBe("denied");
		expect(
			coordinator.decide(req2.approvalId, {
				decision: "approve",
				approvalCode: req2.approvalCode,
			}).ok,
		).toBe(false);

		// 3. pending -> expired via TTL
		const req3 = coordinator.createApproval({
			tool: "local_exec",
			summary: "Run bash",
			digest: "digest-3",
		});
		nowMs += 6_000;
		expect(coordinator.get(req3.approvalId)?.status).toBe("expired");
		const decExpired = coordinator.decide(req3.approvalId, {
			decision: "approve",
			approvalCode: req3.approvalCode,
		});
		expect(decExpired.ok).toBe(false);
		expect(decExpired.status).toBe("expired");

		// 4. pending -> canceled (idempotent re-cancel)
		const req4 = coordinator.createApproval({
			tool: "local_exec",
			summary: "Run python",
			digest: "digest-4",
		});
		const cancel1 = coordinator.cancel(req4.approvalId);
		expect(cancel1.ok).toBe(true);
		expect(cancel1.status).toBe("canceled");
		const cancel2 = coordinator.cancel(req4.approvalId);
		expect(cancel2.ok).toBe(true);
		expect(cancel2.status).toBe("canceled");
		expect(
			coordinator.decide(req4.approvalId, {
				decision: "approve",
				approvalCode: req4.approvalCode,
			}).ok,
		).toBe(false);
	});

	it("gates high-risk /v1/exec with 202 Accepted and supports GET/decision/cancel HTTP endpoints", async () => {
		handle = await createBridgeServer({
			host: "127.0.0.1",
			port: 0,
			stateDir,
			workspaceAllow: [workspaceDir],
			allowExec: true,
			requireApproval: true,
		});
		const token = await pairAndGetToken(handle.port, handle.pairingCode);

		const execPayload = {
			command: process.execPath,
			args: ["-e", "console.log('approved-run')"],
			cwd: workspaceDir,
		};

		// 1. Initial call returns 202 Accepted with pending approval payload
		const res202 = await fetch(`http://127.0.0.1:${handle.port}/v1/exec`, {
			method: "POST",
			headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
			body: JSON.stringify(execPayload),
		});
		expect(res202.status).toBe(202);
		const pending = (await res202.json()) as {
			approvalId: string;
			approvalCode: string;
			status: string;
			expiresAt: number;
			summary: string;
		};
		expect(pending.approvalId).toBeTruthy();
		expect(pending.approvalCode).toMatch(/^APPROVE-/);
		expect(pending.status).toBe("pending");
		expect(pending.expiresAt).toBeGreaterThan(Date.now());
		expect(pending.summary).toBeTruthy();

		// 2. GET /v1/approvals/:id returns pending state
		const getRes = await fetch(
			`http://127.0.0.1:${handle.port}/v1/approvals/${pending.approvalId}`,
			{ headers: { Authorization: `Bearer ${token}` } },
		);
		expect(getRes.status).toBe(200);
		const getJson = (await getRes.json()) as { approvalId: string; status: string };
		expect(getJson.approvalId).toBe(pending.approvalId);
		expect(getJson.status).toBe("pending");

		// 3. POST /v1/approvals/:id/decision approves (with mandatory approvalCode) and issues approvalToken
		const approveRes = await fetch(
			`http://127.0.0.1:${handle.port}/v1/approvals/${pending.approvalId}/decision`,
			{
				method: "POST",
				headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
				body: JSON.stringify({ decision: "approve", approvalCode: pending.approvalCode }),
			},
		);
		expect(approveRes.status).toBe(200);
		const approveJson = (await approveRes.json()) as {
			ok: boolean;
			status: string;
			approvalToken: string;
		};
		expect(approveJson.ok).toBe(true);
		expect(approveJson.status).toBe("approved");
		expect(approveJson.approvalToken).toBeTruthy();

		// 4. Retry original request with X-Naia-Approval-Token succeeds with 200
		const retryRes = await fetch(`http://127.0.0.1:${handle.port}/v1/exec`, {
			method: "POST",
			headers: {
				Authorization: `Bearer ${token}`,
				"Content-Type": "application/json",
				"X-Naia-Approval-Token": approveJson.approvalToken,
			},
			body: JSON.stringify(execPayload),
		});
		expect(retryRes.status).toBe(200);
		const execJson = (await retryRes.json()) as { ok: boolean; stdout: string };
		expect(execJson.ok).toBe(true);
		expect(execJson.stdout.trim()).toBe("approved-run");

		// 5. Reusing single-use token returns 202 again
		const replayRes = await fetch(`http://127.0.0.1:${handle.port}/v1/exec`, {
			method: "POST",
			headers: {
				Authorization: `Bearer ${token}`,
				"Content-Type": "application/json",
				"X-Naia-Approval-Token": approveJson.approvalToken,
			},
			body: JSON.stringify(execPayload),
		});
		expect(replayRes.status).toBe(202);
		const replayPending = (await replayRes.json()) as { approvalId: string };

		// 6. POST /v1/approvals/:id/cancel transitions pending -> canceled
		const cancelRes = await fetch(
			`http://127.0.0.1:${handle.port}/v1/approvals/${replayPending.approvalId}/cancel`,
			{
				method: "POST",
				headers: { Authorization: `Bearer ${token}` },
			},
		);
		expect(cancelRes.status).toBe(200);
		const cancelJson = (await cancelRes.json()) as { ok: boolean; status: string };
		expect(cancelJson.ok).toBe(true);
		expect(cancelJson.status).toBe("canceled");
	});
});
