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

	switch (event.type) {
		case "thinking_delta":
			return {
				...state,
				status:
					state.status === "awaiting_approval"
						? "awaiting_approval"
						: "streaming",
				thinkingText: state.thinkingText + event.delta,
			};

		case "text_delta":
			return {
				...state,
				status:
					state.status === "awaiting_approval"
						? "awaiting_approval"
						: "streaming",
				assistantText: state.assistantText + event.delta,
			};

		case "tool_call": {
			const nextCall: ChatToolCallState = {
				callId: event.callId,
				name: event.name,
				...(event.summary !== undefined ? { summary: event.summary } : {}),
				status: "running",
			};
			const existingIdx = state.toolCalls.findIndex(
				(c) => c.callId === event.callId,
			);
			const nextToolCalls =
				existingIdx >= 0
					? state.toolCalls.map((c, idx) =>
							idx === existingIdx ? nextCall : c,
						)
					: [...state.toolCalls, nextCall];
			return {
				...state,
				status:
					state.status === "awaiting_approval"
						? "awaiting_approval"
						: "streaming",
				toolCalls: nextToolCalls,
			};
		}

		case "tool_result": {
			let matched = false;
			const nextToolCalls = state.toolCalls.map((c) => {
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
				...state,
				status:
					state.status === "awaiting_approval"
						? "awaiting_approval"
						: "streaming",
				toolCalls: nextToolCalls,
			};
		}

		case "approval_required": {
			if (!approvalCardsEnabled) {
				return state;
			}
			const alreadyTracked = state.pendingApprovals.some(
				(a) => a.requestId === event.approval.requestId,
			);
			const nextApprovals = alreadyTracked
				? state.pendingApprovals.map((a) =>
						a.requestId === event.approval.requestId ? event.approval : a,
					)
				: [...state.pendingApprovals, event.approval];
			return {
				...state,
				status: "awaiting_approval",
				pendingApprovals: nextApprovals,
			};
		}

		case "error":
			return {
				...state,
				status: "error",
				error: {
					code: event.code,
					message: event.message,
					retryable: event.retryable === true,
				},
			};

		case "finish":
			return {
				...state,
				status: state.status === "error" ? "error" : "completed",
				usage: event.usage ? { ...event.usage } : state.usage,
			};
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
			});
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
