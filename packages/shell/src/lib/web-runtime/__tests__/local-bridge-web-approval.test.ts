// @vitest-environment jsdom
/**
 * alpha-bridge-web-approval-1211 (2·3): bridge 202 approval -> web card chain.
 * createDefaultBridgeApprovalHandler must surface the challenge on the
 * shared ChatCodeApprovalManager (LOCAL_BRIDGE session, rendered by
 * ChatApprovalCard) and report the user decision back to the bridge:
 * approve -> decision approve + approvalToken; deny/timeout -> deny.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	LOCAL_BRIDGE_APPROVAL_SESSION_ID,
	getSharedChatCodeApprovalManager,
	resetSharedChatCodeApprovalManagerForTest,
} from "../chat-code-approval";
import {
	createDefaultBridgeApprovalHandler,
	fetchWithLocalBridgeApproval,
} from "../local-bridge-client";

function jsonResponse(body: unknown, status = 200): Response {
	return new Response(JSON.stringify(body), {
		status,
		headers: { "Content-Type": "application/json" },
	});
}

function challenge(expiresAt: number) {
	return {
		approvalId: "appr-web-1",
		challengeId: "ch-web-1",
		approvalCode: "CODE-1",
		status: "pending" as const,
		tool: "local_bridge",
		summary: "my-ai-lab/self-intro.md 쓰기",
		riskTier: "standard" as const,
		expiresAt,
	};
}

describe("bridge 202 approval handler (web card chain)", () => {
	beforeEach(() => {
		resetSharedChatCodeApprovalManagerForTest();
		vi.restoreAllMocks();
	});

	afterEach(async () => {
		await getSharedChatCodeApprovalManager().cancelPending("cancelled");
		resetSharedChatCodeApprovalManagerForTest();
		vi.restoreAllMocks();
	});

	it("approve: posts decision approve and resolves with the bridge approvalToken", async () => {
		const calls: Array<{ url: string; init?: RequestInit }> = [];
		const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
			calls.push({ url, init });
			const headers = init?.headers as Record<string, string> | undefined;
			const sentToken =
				typeof headers?.["X-Naia-Approval-Token"] === "string"
					? headers["X-Naia-Approval-Token"]
					: "";
			if (url.endsWith("/v1/chat/stream") && !sentToken) {
				return jsonResponse({
					approvalId: "appr-web-1",
					challengeId: "ch-web-1",
					approvalCode: "CODE-1",
					status: "pending",
					tool: "local_bridge",
					summary: "my-ai-lab/self-intro.md 쓰기",
					riskTier: "standard",
					expiresAt: Date.now() + 60_000,
				}, 202);
			}
			if (url.includes("/v1/approvals/appr-web-1/decision")) {
				return jsonResponse({
					ok: true,
					approvalId: "appr-web-1",
					status: "approved",
					approved: true,
					approvalToken: "tok-bridge-1",
				});
			}
			return jsonResponse({ ok: true, reply: "done" });
		});

		const handlerOpts = {
			baseUrl: "http://127.0.0.1:3940",
			token: "tok-test",
			fetchImpl: fetchMock as unknown as typeof fetch,
		};
		const pending = fetchWithLocalBridgeApproval(
			"http://127.0.0.1:3940/v1/chat/stream",
			{ method: "POST", headers: {}, body: "{}" },
			{
				fetchImpl: fetchMock as unknown as typeof fetch,
				onApprovalRequired: createDefaultBridgeApprovalHandler(handlerOpts),
			},
		);
		const manager = getSharedChatCodeApprovalManager();
		await vi.waitFor(() =>
			expect(manager.getActivePending()).not.toBeNull(),
		);
		expect(manager.getActivePending()?.sessionId).toBe(
			LOCAL_BRIDGE_APPROVAL_SESSION_ID,
		);
		const code = manager.getActivePending()?.code ?? "";
		expect(code).toMatch(/^APPROVE-[0-9A-F]{8}$/);
		const submitted = await manager.submitChatTurn({ role: "user", text: code });
		expect(submitted.handled).toBe(true);
		expect(submitted.approved).toBe(true);
		const res = await pending;
		expect(res.ok).toBe(true);

		const decisionCall = calls.find((c) =>
			c.url.includes("/v1/approvals/appr-web-1/decision"),
		);
		expect(decisionCall).toBeDefined();
		expect(JSON.parse(String(decisionCall?.init?.body))).toMatchObject({
			decision: "approve",
			scope: "once",
		});
	}, 15_000);

	it("deny: posts decision deny when the user types 취소", async () => {
		const calls: Array<{ url: string; init?: RequestInit }> = [];
		const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
			calls.push({ url, init });
			return jsonResponse({
				ok: false,
				approvalId: "appr-web-1",
				status: "denied",
				approved: false,
			});
		});

		const handler = createDefaultBridgeApprovalHandler({
			baseUrl: "http://127.0.0.1:3940",
			token: "tok-test",
			fetchImpl: fetchMock as unknown as typeof fetch,
		});
		const decided = handler(challenge(Date.now() + 60_000));
		const manager = getSharedChatCodeApprovalManager();
		await vi.waitFor(() =>
			expect(manager.getActivePending()).not.toBeNull(),
		);
		const submitted = await manager.submitChatTurn({
			role: "user",
			text: "취소",
		});
		expect(submitted.handled).toBe(true);
		expect(submitted.approved).toBe(false);
		const resolution = await decided;
		expect(resolution).toMatchObject({ approved: false });

		const decisionCall = calls.find((c) =>
			c.url.includes("/v1/approvals/appr-web-1/decision"),
		);
		expect(decisionCall).toBeDefined();
		expect(JSON.parse(String(decisionCall?.init?.body))).toMatchObject({
			decision: "deny",
		});
	}, 15_000);

	it("timeout: an expired challenge resolves as denied", async () => {
		const calls: Array<{ url: string; init?: RequestInit }> = [];
		const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
			calls.push({ url, init });
			return jsonResponse({
				ok: false,
				approvalId: "appr-web-1",
				status: "expired",
				approved: false,
			});
		});

		const handler = createDefaultBridgeApprovalHandler({
			baseUrl: "http://127.0.0.1:3940",
			token: "tok-test",
			fetchImpl: fetchMock as unknown as typeof fetch,
		});
		const resolution = await handler(challenge(Date.now() + 40));
		expect(resolution).toMatchObject({ approved: false });
		const decisionCall = calls.find((c) =>
			c.url.includes("/v1/approvals/appr-web-1/decision"),
		);
		expect(decisionCall).toBeDefined();
		expect(JSON.parse(String(decisionCall?.init?.body))).toMatchObject({
			decision: "deny",
		});
	}, 15_000);
});
