import type {
	ChatCoreFeatures,
	ChatStreamEvent,
	ChatStreamTransport,
	ChatToolCallState,
	ChatTurnAttachment,
	ChatTurnState,
} from "./types.js";

export interface ApplyChatStreamEventOptions {
	approvalCardsEnabled?: boolean;
	isApprovalResolved?: (requestId: string) => boolean;
}

export function reconcileResolvedApprovals(
	state: ChatTurnState,
	isApprovalResolved?: (requestId: string) => boolean,
): ChatTurnState {
	if (!isApprovalResolved || state.pendingApprovals.length === 0) {
		return state;
	}
	const nextApprovals = state.pendingApprovals.filter(
		(approval) => !isApprovalResolved(approval.requestId),
	);
	if (nextApprovals.length === state.pendingApprovals.length) {
		return state;
	}
	return {
		...state,
		pendingApprovals: nextApprovals,
		status:
			nextApprovals.length === 0 && state.status === "awaiting_approval"
				? "streaming"
				: state.status,
	};
}

export function createInitialChatTurnState(
	requestId: string,
	sessionId: string,
): ChatTurnState {
	return {
		requestId,
		sessionId,
		status: "idle",
		thinkingText: "",
		assistantText: "",
		toolCalls: [],
		pendingApprovals: [],
		error: null,
		usage: null,
	};
}

/**
 * Pure reducer applying a single `ChatStreamEvent` to `ChatTurnState`.
 * Never mutates the input state or arrays.
 */
export function applyChatStreamEvent(
	state: ChatTurnState,
	event: ChatStreamEvent,
	options: ApplyChatStreamEventOptions = {},
): ChatTurnState {
	if (state.status === "cancelled") {
		return state;
	}

	const approvalCardsEnabled = options.approvalCardsEnabled ?? true;
	const reconciled = reconcileResolvedApprovals(
		state,
		options.isApprovalResolved,
	);

	switch (event.type) {
		case "thinking_delta":
			return {
				...reconciled,
				status:
					reconciled.status === "awaiting_approval"
						? "awaiting_approval"
						: "streaming",
				thinkingText: reconciled.thinkingText + event.delta,
			};

		case "text_delta":
			return {
				...reconciled,
				status:
					reconciled.status === "awaiting_approval"
						? "awaiting_approval"
						: "streaming",
				assistantText: reconciled.assistantText + event.delta,
			};

		case "tool_call": {
			const nextCall: ChatToolCallState = {
				callId: event.callId,
				name: event.name,
				...(event.summary !== undefined ? { summary: event.summary } : {}),
				status: "running",
			};
			const existingIdx = reconciled.toolCalls.findIndex(
				(c) => c.callId === event.callId,
			);
			const nextToolCalls =
				existingIdx >= 0
					? reconciled.toolCalls.map((c, idx) =>
							idx === existingIdx ? nextCall : c,
						)
					: [...reconciled.toolCalls, nextCall];
			return {
				...reconciled,
				status:
					reconciled.status === "awaiting_approval"
						? "awaiting_approval"
						: "streaming",
				toolCalls: nextToolCalls,
			};
		}

		case "tool_result": {
			let matched = false;
			const nextToolCalls = reconciled.toolCalls.map((c) => {
				if (c.callId !== event.callId) return c;
				matched = true;
				return {
					...c,
					status: event.ok ? ("succeeded" as const) : ("failed" as const),
					...(event.summary !== undefined
						? { resultSummary: event.summary }
						: {}),
				};
			});
			if (!matched) {
				nextToolCalls.push({
					callId: event.callId,
					name: event.callId,
					status: event.ok ? "succeeded" : "failed",
					...(event.summary !== undefined
						? { resultSummary: event.summary }
						: {}),
				});
			}
			return {
				...reconciled,
				status:
					reconciled.status === "awaiting_approval"
						? "awaiting_approval"
						: "streaming",
				toolCalls: nextToolCalls,
			};
		}

		case "approval_required": {
			if (!approvalCardsEnabled) {
				return reconciled;
			}
			if (options.isApprovalResolved?.(event.approval.requestId)) {
				return reconciled;
			}
			const alreadyTracked = reconciled.pendingApprovals.some(
				(a) => a.requestId === event.approval.requestId,
			);
			const nextApprovals = alreadyTracked
				? reconciled.pendingApprovals.map((a) =>
						a.requestId === event.approval.requestId ? event.approval : a,
					)
				: [...reconciled.pendingApprovals, event.approval];
			return {
				...reconciled,
				status: "awaiting_approval",
				pendingApprovals: nextApprovals,
			};
		}

		case "error":
			return {
				...reconciled,
				status: "error",
				error: {
					code: event.code,
					message: event.message,
					retryable: event.retryable === true,
				},
			};

		case "finish": {
			const hasPendingApprovals =
				approvalCardsEnabled && reconciled.pendingApprovals.length > 0;
			return {
				...reconciled,
				status:
					reconciled.status === "error"
						? "error"
						: hasPendingApprovals
							? "awaiting_approval"
							: "completed",
				usage: event.usage ? { ...event.usage } : reconciled.usage,
			};
		}
	}
}

export interface RunChatTurnParams {
	requestId: string;
	sessionId: string;
	text: string;
	attachments?: readonly ChatTurnAttachment[];
	transport: ChatStreamTransport;
	features: Pick<ChatCoreFeatures, "approvalCardsEnabled">;
	signal?: AbortSignal;
	isApprovalResolved?: (requestId: string) => boolean;
	onStateChange?: (state: ChatTurnState) => void;
	onError?: (code: string, message: string) => void;
}

/**
 * Executes a single chat turn over `ChatStreamTransport`, applying events through
 * `applyChatStreamEvent` and handling `AbortSignal` + `transport.cancelTurn(requestId)`
 * cleanly without mutating state after abort.
 */
export async function runChatTurnWithTransport(
	params: RunChatTurnParams,
): Promise<ChatTurnState> {
	const controller = new AbortController();
	let cancelRequested = false;

	const triggerCancel = () => {
		if (cancelRequested) return;
		cancelRequested = true;
		if (!controller.signal.aborted) {
			controller.abort();
		}
		void params.transport.cancelTurn(params.requestId).catch(() => {});
	};

	const onExternalAbort = () => {
		triggerCancel();
	};

	if (params.signal) {
		if (params.signal.aborted) {
			triggerCancel();
			const abortedState: ChatTurnState = {
				...createInitialChatTurnState(params.requestId, params.sessionId),
				status: "cancelled",
			};
			params.onStateChange?.(abortedState);
			return abortedState;
		}
		params.signal.addEventListener("abort", onExternalAbort, { once: true });
	}

	let state: ChatTurnState = {
		...createInitialChatTurnState(params.requestId, params.sessionId),
		status: "streaming",
	};
	params.onStateChange?.(state);

	try {
		const stream = params.transport.sendTurn({
			requestId: params.requestId,
			sessionId: params.sessionId,
			text: params.text,
			...(params.attachments !== undefined
				? { attachments: params.attachments }
				: {}),
			signal: controller.signal,
		});

		for await (const event of stream) {
			if (controller.signal.aborted || cancelRequested) {
				state = {
					...state,
					status: "cancelled",
				};
				params.onStateChange?.(state);
				return state;
			}
			state = applyChatStreamEvent(state, event, {
				approvalCardsEnabled: params.features.approvalCardsEnabled,
				...(params.isApprovalResolved !== undefined
					? { isApprovalResolved: params.isApprovalResolved }
					: {}),
			});
			state = reconcileResolvedApprovals(state, params.isApprovalResolved);
			if (event.type === "error") {
				params.onError?.(event.code, event.message);
			}
			params.onStateChange?.(state);
		}

		if (controller.signal.aborted || cancelRequested) {
			state = {
				...state,
				status: "cancelled",
			};
			params.onStateChange?.(state);
			return state;
		}

		state = reconcileResolvedApprovals(state, params.isApprovalResolved);
		if (state.status === "streaming") {
			state = {
				...state,
				status: "completed",
			};
			params.onStateChange?.(state);
		}
		return state;
	} catch (err) {
		if (controller.signal.aborted || cancelRequested) {
			state = {
				...state,
				status: "cancelled",
			};
			params.onStateChange?.(state);
			return state;
		}
		const message = err instanceof Error ? err.message : String(err);
		state = {
			...state,
			status: "error",
			error: {
				code: "stream_transport_error",
				message,
				retryable: true,
			},
		};
		params.onError?.("stream_transport_error", message);
		params.onStateChange?.(state);
		return state;
	} finally {
		if (params.signal) {
			params.signal.removeEventListener("abort", onExternalAbort);
		}
	}
}
