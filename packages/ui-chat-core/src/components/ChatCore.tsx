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
	const abortControllerRef = useRef<AbortController | null>(null);
	const turnCounterRef = useRef(0);

	const dlpGuards = evaluateDlpGuards(dlpPolicy, features);
	const isStreaming = activeTurn?.status === "streaming";

	const handleRemoveAttachment = (attachmentId: string) => {
		setAttachments((prev) => prev.filter((att) => att.id !== attachmentId));
	};

	const handleSend = (text: string) => {
		turnCounterRef.current += 1;
		const turnSeq = turnCounterRef.current;
		const requestId = `${sessionId}-req-${turnSeq}`;
		const turnAttachments = features.attachmentsEnabled ? [...attachments] : [];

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
			onStateChange: (nextState) => {
				setActiveTurn(nextState);
			},
			onError,
		}).then((finalState) => {
			if (abortControllerRef.current === controller) {
				abortControllerRef.current = null;
			}
			const hasPendingApprovals =
				features.approvalCardsEnabled && finalState.pendingApprovals.length > 0;
			if (
				finalState.status === "completed" &&
				!hasPendingApprovals &&
				(finalState.assistantText.length > 0 ||
					finalState.toolCalls.length > 0 ||
					finalState.thinkingText.length > 0)
			) {
				const assistantMessage: ChatMessageItem = {
					id: `${requestId}-assistant`,
					role: "assistant",
					text: finalState.assistantText,
					...(finalState.thinkingText.length > 0
						? { thinking: finalState.thinkingText }
						: {}),
					...(finalState.toolCalls.length > 0
						? { toolCalls: finalState.toolCalls }
						: {}),
					createdAtIso: new Date().toISOString(),
				};
				setMessages((prev) => [...prev, assistantMessage]);
				setActiveTurn(null);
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
		await onResolveApproval?.(requestId, decision, code);
		setActiveTurn((prev) => {
			if (!prev) return prev;
			const remaining = prev.pendingApprovals.filter(
				(item) => item.requestId !== requestId,
			);
			return {
				...prev,
				pendingApprovals: remaining,
				status:
					prev.status === "awaiting_approval" && remaining.length === 0
						? "completed"
						: prev.status,
			};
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
				onSend={handleSend}
				onCancel={handleCancel}
				onVoiceToggle={onVoiceToggle}
			/>
		</div>
	);
}
