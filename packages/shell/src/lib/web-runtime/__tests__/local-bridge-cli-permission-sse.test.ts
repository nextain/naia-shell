// @vitest-environment jsdom
/**
 * alpha-bridge-cli-approval-1211 RED (2-마): mid-turn SSE approval_request
 * (claude permission hook -> bridge) must surface the shared web approval
 * card and report the user decision back to the bridge, reusing the same
 * handler contract as the 202 path (local-bridge-web-approval.test.ts).
 * Pre-fix, handleEvent ignores unknown SSE events, so the card never shows.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	createLocalBridgeAgent,
	LOCAL_BRIDGE_TOKEN_KEY,
	saveLocalBridgeConfig,
	type LocalBridgeApprovalHandler,
} from "../local-bridge-client";

function sseStream(frames: string[]): ReadableStream<Uint8Array> {
	const enc = new TextEncoder();
	return new ReadableStream<Uint8Array>({
		start(controller) {
			for (const f of frames) controller.enqueue(enc.encode(f));
			controller.close();
		},
	});
}

function approvalFrame(): string {
	return (
		`event: approval_request\n` +
		`data: ${JSON.stringify({
			requestId: "req-cli-1",
			approvalId: "appr-cli-1",
			challengeId: "ch-cli-1",
			approvalCode: "CODE-CLI-1",
			tool: "Write",
			summary: "my-ai-lab/self-intro.md 쓰기",
			riskTier: "standard",
			expiresAt: Date.now() + 60_000,
		})}\n\n`
	);
}

describe("mid-turn SSE approval_request -> web card chain (마)", () => {
	beforeEach(() => {
		localStorage.clear();
		sessionStorage.clear();
		vi.restoreAllMocks();
	});

	afterEach(() => {
		localStorage.clear();
		sessionStorage.clear();
		vi.restoreAllMocks();
	});

	it("routes approval_request to onApprovalRequired and keeps the turn alive", async () => {
		saveLocalBridgeConfig({
			baseUrl: "http://127.0.0.1:3940",
			adapter: "claude",
			persistToken: false,
		});
		sessionStorage.setItem(LOCAL_BRIDGE_TOKEN_KEY, "tok-cli-1");

		const seen: Array<Parameters<LocalBridgeApprovalHandler>[0]> = [];
		const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
			const url = String(input);
			if (url.endsWith("/v1/chat/stream")) {
				return new Response(
					sseStream([
						approvalFrame(),
						`event: delta\ndata: {"requestId":"req-cli-1","text":"진행 중"}\n\n`,
						`event: done\ndata: {"requestId":"req-cli-1"}\n\n`,
					]),
					{ status: 200, headers: { "Content-Type": "text/event-stream" } },
				);
			}
			return new Response("not found", { status: 404 });
		});

		const emitted: Array<Record<string, unknown>> = [];
		const agent = createLocalBridgeAgent({
			emit: (_event, payload) => {
				emitted.push(JSON.parse(payload) as Record<string, unknown>);
			},
			fetchImpl: fetchMock as typeof fetch,
			onApprovalRequired: (async (challenge) => {
				seen.push(challenge);
				return { approved: false };
			}) as LocalBridgeApprovalHandler,
		});

		agent.sendLine(
			JSON.stringify({
				type: "chat_request",
				requestId: "req-cli-1",
				messages: [{ role: "user", content: "파일 만들어 줘" }],
			}),
		);

		await vi.waitFor(
			() => {
				expect(
					emitted.some((e) => e.type === "finish" || e.type === "error"),
				).toBe(true);
			},
			{ timeout: 5_000, interval: 50 },
		);

		expect(seen.length).toBe(1);
		expect(seen[0]).toMatchObject({
			approvalId: "appr-cli-1",
			tool: "Write",
			summary: "my-ai-lab/self-intro.md 쓰기",
		});
	});

	it("ignores a malformed approval_request without breaking the turn", async () => {
		saveLocalBridgeConfig({
			baseUrl: "http://127.0.0.1:3940",
			adapter: "claude",
			persistToken: false,
		});
		sessionStorage.setItem(LOCAL_BRIDGE_TOKEN_KEY, "tok-cli-2");

		const onApprovalRequired = vi.fn(async () => ({ approved: false }));
		const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
			const url = String(input);
			if (url.endsWith("/v1/chat/stream")) {
				return new Response(
					sseStream([
						`event: approval_request\ndata: {"requestId":"req-cli-2","tool":"Write"}\n\n`,
						`event: done\ndata: {"requestId":"req-cli-2"}\n\n`,
					]),
					{ status: 200, headers: { "Content-Type": "text/event-stream" } },
				);
			}
			return new Response("not found", { status: 404 });
		});

		const emitted: Array<Record<string, unknown>> = [];
		const agent = createLocalBridgeAgent({
			emit: (_event, payload) => {
				emitted.push(JSON.parse(payload) as Record<string, unknown>);
			},
			fetchImpl: fetchMock as typeof fetch,
			onApprovalRequired: onApprovalRequired as LocalBridgeApprovalHandler,
		});

		agent.sendLine(
			JSON.stringify({
				type: "chat_request",
				requestId: "req-cli-2",
				messages: [{ role: "user", content: "파일 만들어 줘" }],
			}),
		);

		await vi.waitFor(
			() => {
				expect(
					emitted.some((e) => e.type === "finish" || e.type === "error"),
				).toBe(true);
			},
			{ timeout: 5_000, interval: 50 },
		);

		expect(onApprovalRequired).not.toHaveBeenCalled();
		expect(emitted.some((e) => e.type === "finish")).toBe(true);
	});
});
