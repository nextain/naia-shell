import { type ClipboardEvent, useRef, useState } from "react";
import { evaluateDlpGuards } from "../dlp-policy.js";
import { runChatTurnWithTransport } from "../stream-state.js";
import type {
	ChatApprovalDecision,
	ChatCoreProps,
	ChatMessageItem,
	ChatTurnAttachment,
	ChatTurnState,
} from "../types.js";
import { ChatAttachmentBar } from "./ChatAttachmentBar.js";
import { ChatComposer } from "./ChatComposer.js";
import { ChatTimeline } from "./ChatTimeline.js";

export function ChatCore({
	appId,
	sessionId,
	locale,
	transport,
	features,
	dlpPolicy,
	initialMessages = [],
	initialAttachments = [],
	onVoiceToggle,
	onResolveApproval,
	onError,
}: ChatCoreProps) {
	const [messages, setMessages] = useState<readonly ChatMessageItem[]>(
		() => [...initialMessages],
	);
	const [attachments, setAttachments] = useState<readonly ChatTurnAttachment[]>(
		() => [...initialAttachments],
	);
	const [activeTurn, setActiveTurn] = useState<ChatTurnState | null>(null);
	const activeTurnRef = useRef<ChatTurnState | null>(null);
	const abortControllerRef = useRef<AbortController | null>(null);
	const turnCounterRef = useRef(0);
	const streamFinishedRef = useRef<boolean>(false);
	const resolvedApprovalIdsRef = useRef<Set<string>>(new Set());

	const updateActiveTurn = (next: ChatTurnState | null) => {
		activeTurnRef.current = next;
		setActiveTurn(next);
	};

	const commitTurnToMessages = (turn: ChatTurnState) => {
		const hasContent =
			turn.assistantText.length > 0 ||
			turn.toolCalls.length > 0 ||
			turn.thinkingText.length > 0;
		updateActiveTurn(null);
		if (hasContent) {
			const assistantMessage: ChatMessageItem = {
				id: `${turn.requestId}-assistant`,
				role: "assistant",
				text: turn.assistantText,
				...(turn.thinkingText.length > 0
					? { thinking: turn.thinkingText }
					: {}),
				...(turn.toolCalls.length > 0 ? { toolCalls: turn.toolCalls } : {}),
				createdAtIso: new Date().toISOString(),
			};
			setMessages((prev) => [...prev, assistantMessage]);
		}
	};

	const dlpGuards = evaluateDlpGuards(dlpPolicy, features);
	const isStreaming = activeTurn?.status === "streaming";
	const isAwaitingApproval =
		activeTurn?.status === "awaiting_approval" ||
		(features.approvalCardsEnabled &&
			(activeTurn?.pendingApprovals.length ?? 0) > 0);

	const handleRemoveAttachment = (attachmentId: string) => {
		setAttachments((prev) => prev.filter((att) => att.id !== attachmentId));
	};

	const handleSend = (text: string) => {
		const currentTurn = activeTurnRef.current;
		const currentlyStreaming = currentTurn?.status === "streaming";
		const currentlyAwaitingApproval =
			currentTurn?.status === "awaiting_approval" ||
			(features.approvalCardsEnabled &&
				(currentTurn?.pendingApprovals.length ?? 0) > 0);
		if (
			currentlyStreaming ||
			currentlyAwaitingApproval ||
			abortControllerRef.current !== null
		) {
			return;
		}

		turnCounterRef.current += 1;
		const turnSeq = turnCounterRef.current;
		const requestId = `${sessionId}-req-${turnSeq}`;
		const turnAttachments = features.attachmentsEnabled ? [...attachments] : [];
		streamFinishedRef.current = false;
		resolvedApprovalIdsRef.current.clear();

		const userMessage: ChatMessageItem = {
			id: `${requestId}-user`,
			role: "user",
			text,
			...(turnAttachments.length > 0 ? { attachments: turnAttachments } : {}),
			createdAtIso: new Date().toISOString(),
		};
		setMessages((prev) => [...prev, userMessage]);

		const controller = new AbortController();
		abortControllerRef.current = controller;

		void runChatTurnWithTransport({
			requestId,
			sessionId,
			text,
			...(turnAttachments.length > 0 ? { attachments: turnAttachments } : {}),
			transport,
			features: { approvalCardsEnabled: features.approvalCardsEnabled },
			signal: controller.signal,
			isApprovalResolved: (id) => resolvedApprovalIdsRef.current.has(id),
			onStateChange: (nextState) => {
				if (turnCounterRef.current !== turnSeq) return;
				updateActiveTurn(nextState);
			},
			onError,
		}).then((finalState) => {
			if (abortControllerRef.current === controller) {
				abortControllerRef.current = null;
			}
			if (turnCounterRef.current !== turnSeq) {
				return;
			}
			streamFinishedRef.current = true;

			const unresolvedApprovals = features.approvalCardsEnabled
				? finalState.pendingApprovals.filter(
						(item) => !resolvedApprovalIdsRef.current.has(item.requestId),
					)
				: [];

			if (
				unresolvedApprovals.length === 0 &&
				finalState.status !== "error" &&
				finalState.status !== "cancelled"
			) {
				commitTurnToMessages(finalState);
				return;
			}

			if (unresolvedApprovals.length > 0) {
				updateActiveTurn({
					...finalState,
					status:
						finalState.status === "error" || finalState.status === "cancelled"
							? finalState.status
							: "awaiting_approval",
					pendingApprovals: unresolvedApprovals,
				});
			}
		});
	};

	const handleCancel = () => {
		abortControllerRef.current?.abort();
	};

	const handleResolveApproval = async (
		requestId: string,
		decision: ChatApprovalDecision,
		code?: string,
	) => {
		const turnSeqAtCall = turnCounterRef.current;
		try {
			await onResolveApproval?.(requestId, decision, code);
		} catch (err) {
			const message = err instanceof Error ? err.message : String(err);
			onError?.("approval_resolve_failed", message);
			return;
		}
		if (turnCounterRef.current !== turnSeqAtCall) {
			return;
		}
		resolvedApprovalIdsRef.current.add(requestId);
		const prev = activeTurnRef.current;
		if (!prev) return;
		const remaining = prev.pendingApprovals.filter(
			(item) => !resolvedApprovalIdsRef.current.has(item.requestId),
		);
		if (remaining.length === 0) {
			if (streamFinishedRef.current) {
				if (prev.status !== "error" && prev.status !== "cancelled") {
					commitTurnToMessages(prev);
				} else {
					updateActiveTurn({
						...prev,
						pendingApprovals: [],
					});
				}
			} else {
				updateActiveTurn({
					...prev,
					pendingApprovals: [],
					status: "streaming",
				});
			}
			return;
		}
		updateActiveTurn({
			...prev,
			pendingApprovals: remaining,
		});
	};

	const handleCopy = (event: ClipboardEvent<HTMLDivElement>) => {
		if (dlpGuards.blockClipboardCopy) {
			event.preventDefault();
		}
	};

	return (
		<div
			data-testid="chat-core"
			data-app-id={appId}
			data-session-id={sessionId}
			data-locale={locale}
			data-dlp-mode={dlpGuards.mode}
			onCopy={handleCopy}
		>
			{dlpGuards.watermarkText ? (
				<div data-testid="chat-dlp-watermark" aria-hidden="true">
					{dlpGuards.watermarkText}
				</div>
			) : null}

			<ChatTimeline
				messages={messages}
				activeTurn={activeTurn}
				features={{
					approvalCardsEnabled: features.approvalCardsEnabled,
					markdownLinksEnabled: features.markdownLinksEnabled,
				}}
				dlpPolicy={dlpPolicy}
				onResolveApproval={handleResolveApproval}
			/>

			<ChatAttachmentBar
				attachments={attachments}
				features={{ attachmentsEnabled: features.attachmentsEnabled }}
				onRemoveAttachment={handleRemoveAttachment}
			/>

			<ChatComposer
				features={{ voiceEnabled: features.voiceEnabled }}
				dlpPolicy={dlpPolicy}
				isStreaming={isStreaming}
				disabled={isAwaitingApproval}
				onSend={handleSend}
				onCancel={handleCancel}
				onVoiceToggle={onVoiceToggle}
			/>
		</div>
	);
}
