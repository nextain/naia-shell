import { describe, expect, it, vi } from "vitest";
import {
	applyChatStreamEvent,
	createInitialChatTurnState,
	runChatTurnWithTransport,
} from "../src/stream-state.js";
import type { ChatStreamEvent, ChatStreamTransport } from "../src/types.js";

describe("ui-chat-core stream-state", () => {
	it("reduces thinking, text, tool_call, tool_result, approval_required, and finish immutably", () => {
		let state = createInitialChatTurnState("req-1", "sess-1");
		const initialSnapshot = structuredClone(state);

		state = applyChatStreamEvent(state, {
			type: "thinking_delta",
			delta: "Analyzing...",
		});
		state = applyChatStreamEvent(state, {
			type: "tool_call",
			callId: "call-1",
			name: "word.apply_patch",
			summary: "Edit paragraph 3",
		});
		state = applyChatStreamEvent(state, {
			type: "approval_required",
			approval: {
				requestId: "apr-1",
				toolName: "word.apply_patch",
				tier: "confirm",
				target: "doc.hwpx",
				summary: "Edit paragraph 3",
				expiresAt: 9_999_999,
			},
		});
		expect(state.status).toBe("awaiting_approval");
		expect(state.pendingApprovals).toHaveLength(1);

		state = applyChatStreamEvent(state, {
			type: "tool_result",
			callId: "call-1",
			ok: true,
			summary: "Patched",
		});
		state = applyChatStreamEvent(state, {
			type: "text_delta",
			delta: "Done.",
		});
		state = applyChatStreamEvent(state, {
			type: "finish",
			usage: { inputTokens: 100, outputTokens: 25 },
		});

		// Unresolved approval keeps awaiting_approval on finish until resolved
		expect(state.status).toBe("awaiting_approval");
		expect(state.pendingApprovals).toHaveLength(1);
		expect(state.thinkingText).toBe("Analyzing...");
		expect(state.assistantText).toBe("Done.");
		expect(state.toolCalls).toEqual([
			{
				callId: "call-1",
				name: "word.apply_patch",
				summary: "Edit paragraph 3",
				status: "succeeded",
				resultSummary: "Patched",
			},
		]);
		expect(state.usage).toEqual({ inputTokens: 100, outputTokens: 25 });
		// Original state was never mutated
		expect(initialSnapshot.thinkingText).toBe("");

		// Once apr-1 is resolved, applying finish transitions cleanly to completed
		const completedState = applyChatStreamEvent(
			state,
			{ type: "finish" },
			{ isApprovalResolved: (id) => id === "apr-1" },
		);
		expect(completedState.status).toBe("completed");
		expect(completedState.pendingApprovals).toEqual([]);
	});

	it("ignores approval_required when features.approvalCardsEnabled is false", async () => {
		const events: ChatStreamEvent[] = [
			{
				type: "approval_required",
				approval: {
					requestId: "apr-ignored",
					toolName: "fs.write",
					tier: "confirm",
					target: "notes.md",
					summary: "Write notes",
					expiresAt: 9_999_999,
				},
			},
			{ type: "text_delta", delta: "Proceeded" },
			{ type: "finish" },
		];
		const transport: ChatStreamTransport = {
			async *sendTurn() {
				for (const ev of events) {
					yield ev;
				}
			},
			async cancelTurn() {},
		};

		const finalState = await runChatTurnWithTransport({
			requestId: "req-no-approval",
			sessionId: "sess-1",
			text: "Hello",
			transport,
			features: { approvalCardsEnabled: false },
		});

		expect(finalState.pendingApprovals).toEqual([]);
		expect(finalState.assistantText).toBe("Proceeded");
		expect(finalState.status).toBe("completed");
	});

	it("invokes onError when transport emits an error event", async () => {
		const onError = vi.fn();
		const transport: ChatStreamTransport = {
			async *sendTurn() {
				yield {
					type: "error",
					code: "rate_limited",
					message: "Try again soon",
					retryable: true,
				};
			},
			async cancelTurn() {},
		};

		const finalState = await runChatTurnWithTransport({
			requestId: "req-err",
			sessionId: "sess-1",
			text: "Hello",
			transport,
			features: { approvalCardsEnabled: true },
			onError,
		});

		expect(finalState.status).toBe("error");
		expect(finalState.error).toEqual({
			code: "rate_limited",
			message: "Try again soon",
			retryable: true,
		});
		expect(onError).toHaveBeenCalledWith("rate_limited", "Try again soon");
	});

	it("cancels cleanly via AbortSignal, calls cancelTurn, and stops mutating after abort", async () => {
		const abortController = new AbortController();
		const cancelTurn = vi.fn(async () => {});
		const transport: ChatStreamTransport = {
			async *sendTurn({ signal }) {
				yield { type: "text_delta", delta: "Part 1 " };
				abortController.abort();
				// Even if transport yields another event after abort, state must not mutate
				if (signal.aborted) {
					yield { type: "text_delta", delta: "SHOULD_NOT_APPEND" };
				}
			},
			cancelTurn,
		};

		const finalState = await runChatTurnWithTransport({
			requestId: "req-cancel",
			sessionId: "sess-1",
			text: "Long request",
			transport,
			features: { approvalCardsEnabled: true },
			signal: abortController.signal,
		});

		expect(finalState.status).toBe("cancelled");
		expect(finalState.assistantText).toBe("Part 1 ");
		expect(cancelTurn).toHaveBeenCalledWith("req-cancel");
	});

	it("preserves awaiting_approval on finish when unresolved approvals remain", async () => {
		const transport: ChatStreamTransport = {
			async *sendTurn() {
				yield {
					type: "approval_required",
					approval: {
						requestId: "apr-finish",
						toolName: "word.apply_patch",
						tier: "confirm",
						target: "spec.docx",
						summary: "Apply patch",
						expiresAt: 9_999_999,
					},
				};
				yield { type: "text_delta", delta: "Waiting for approval." };
				yield {
					type: "finish",
					usage: { inputTokens: 42, outputTokens: 12 },
				};
			},
			async cancelTurn() {},
		};

		const finalState = await runChatTurnWithTransport({
			requestId: "req-approval-finish",
			sessionId: "sess-1",
			text: "Patch doc",
			transport,
			features: { approvalCardsEnabled: true },
		});

		expect(finalState.status).toBe("awaiting_approval");
		expect(finalState.pendingApprovals).toHaveLength(1);
		expect(finalState.pendingApprovals[0]?.requestId).toBe("apr-finish");
		expect(finalState.assistantText).toBe("Waiting for approval.");
		expect(finalState.usage).toEqual({ inputTokens: 42, outputTokens: 12 });
	});

	it("strips resolved approvals mid-stream via isApprovalResolved and never resurrects them on subsequent deltas", async () => {
		const resolvedIds = new Set<string>();
		let releaseStream!: () => void;
		const streamGate = new Promise<void>((resolve) => {
			releaseStream = resolve;
		});
		const observedStates: Array<{ status: string; pendingCount: number }> = [];

		const transport: ChatStreamTransport = {
			async *sendTurn() {
				yield {
					type: "approval_required",
					approval: {
						requestId: "apr-mid",
						toolName: "word.apply_patch",
						tier: "confirm",
						target: "spec.docx",
						summary: "Patch paragraph",
						expiresAt: 9_999_999,
					},
				};
				await streamGate;
				// Even if a duplicate approval_required or follow-up text_delta arrives after resolution,
				// the resolved card must NOT reappear
				yield {
					type: "approval_required",
					approval: {
						requestId: "apr-mid",
						toolName: "word.apply_patch",
						tier: "confirm",
						target: "spec.docx",
						summary: "Patch paragraph",
						expiresAt: 9_999_999,
					},
				};
				yield { type: "text_delta", delta: "Resumed and completed." };
				yield { type: "finish" };
			},
			async cancelTurn() {},
		};

		const turnPromise = runChatTurnWithTransport({
			requestId: "req-mid-stream",
			sessionId: "sess-1",
			text: "Apply patch",
			transport,
			features: { approvalCardsEnabled: true },
			isApprovalResolved: (id) => resolvedIds.has(id),
			onStateChange: (s) => {
				observedStates.push({
					status: s.status,
					pendingCount: s.pendingApprovals.length,
				});
				if (s.status === "awaiting_approval" && resolvedIds.size === 0) {
					resolvedIds.add("apr-mid");
					releaseStream();
				}
			},
		});

		const finalState = await turnPromise;
		expect(finalState.status).toBe("completed");
		expect(finalState.pendingApprovals).toEqual([]);
		expect(finalState.assistantText).toBe("Resumed and completed.");

		// After the awaiting_approval snapshot, subsequent states must have 0 pendingApprovals
		const awaitingIdx = observedStates.findIndex(
			(s) => s.status === "awaiting_approval",
		);
		expect(awaitingIdx).toBeGreaterThan(-1);
		const afterAwaiting = observedStates.slice(awaitingIdx + 1);
		expect(afterAwaiting.length).toBeGreaterThan(0);
		expect(afterAwaiting.every((s) => s.pendingCount === 0)).toBe(true);
		expect(afterAwaiting.some((s) => s.status === "streaming")).toBe(true);
		expect(afterAwaiting.at(-1)?.status).toBe("completed");
	});
});
