import type { ClipboardEvent, ReactNode } from "react";
import { evaluateDlpGuards } from "../dlp-policy.js";
import type {
	ChatApprovalDecision,
	ChatCoreFeatures,
	ChatDlpPolicy,
	ChatMessageItem,
	ChatTurnState,
} from "../types.js";
import { ChatApprovalCard } from "./ChatApprovalCard.js";
import { ChatToolCallGroup } from "./ChatToolCallGroup.js";

export interface ChatTimelineProps {
	messages: readonly ChatMessageItem[];
	activeTurn?: ChatTurnState | null;
	features: Pick<
		ChatCoreFeatures,
		"approvalCardsEnabled" | "markdownLinksEnabled"
	>;
	dlpPolicy?: ChatDlpPolicy;
	onResolveApproval?: (
		requestId: string,
		decision: ChatApprovalDecision,
		code?: string,
	) => Promise<void> | void;
}

const LINK_TOKEN_RE = /\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)|(https?:\/\/[^\s]+)/g;

function renderTextWithLinks(text: string, allowLinks: boolean): ReactNode[] {
	const nodes: ReactNode[] = [];
	let lastIndex = 0;
	let match: RegExpExecArray | null;
	let keyIdx = 0;

	LINK_TOKEN_RE.lastIndex = 0;
	while ((match = LINK_TOKEN_RE.exec(text)) !== null) {
		if (match.index > lastIndex) {
			nodes.push(text.slice(lastIndex, match.index));
		}
		const label = match[1] ?? match[3] ?? match[0];
		const url = match[2] ?? match[3] ?? "";
		if (allowLinks && url.length > 0) {
			nodes.push(
				<a
					key={`link-${keyIdx++}`}
					href={url}
					target="_blank"
					rel="noopener noreferrer"
					data-testid="chat-external-link"
				>
					{label}
				</a>,
			);
		} else {
			nodes.push(
				<span key={`blocked-${keyIdx++}`} data-testid="dlp-blocked-link">
					{label}
				</span>,
			);
		}
		lastIndex = match.index + match[0].length;
	}

	if (lastIndex < text.length) {
		nodes.push(text.slice(lastIndex));
	}

	return nodes;
}

export function ChatTimeline({
	messages,
	activeTurn,
	features,
	dlpPolicy,
	onResolveApproval,
}: ChatTimelineProps) {
	const dlpGuards = evaluateDlpGuards(dlpPolicy, {
		voiceEnabled: false,
		attachmentsEnabled: false,
		approvalCardsEnabled: features.approvalCardsEnabled,
		markdownLinksEnabled: features.markdownLinksEnabled,
	});

	const allowExternalLinks =
		!dlpGuards.blockExternalLinks && dlpGuards.markdownLinksEnabled;

	const handleCopy = (event: ClipboardEvent<HTMLDivElement>) => {
		if (dlpGuards.blockClipboardCopy) {
			event.preventDefault();
		}
	};

	const showActiveTurn = activeTurn != null && activeTurn.status !== "idle";

	return (
		<div
			data-testid="chat-timeline"
			data-clipboard-blocked={dlpGuards.blockClipboardCopy ? "true" : "false"}
			data-links-enabled={allowExternalLinks ? "true" : "false"}
			onCopy={handleCopy}
		>
			{messages.map((msg) => (
				<article
					key={msg.id}
					data-testid="chat-message-item"
					data-role={msg.role}
				>
					{msg.thinking ? (
						<details data-testid="chat-message-thinking">
							<summary>Thinking</summary>
							<div>{msg.thinking}</div>
						</details>
					) : null}
					<div data-testid="chat-message-text">
						{renderTextWithLinks(msg.text, allowExternalLinks)}
					</div>
					{msg.toolCalls && msg.toolCalls.length > 0 ? (
						<ChatToolCallGroup toolCalls={msg.toolCalls} />
					) : null}
				</article>
			))}

			{showActiveTurn ? (
				<article
					data-testid="chat-active-turn"
					data-status={activeTurn.status}
				>
					{activeTurn.thinkingText.length > 0 ? (
						<details data-testid="chat-thinking-delta">
							<summary>Thinking</summary>
							<div>{activeTurn.thinkingText}</div>
						</details>
					) : null}

					{activeTurn.assistantText.length > 0 ? (
						<div data-testid="chat-streaming-text">
							{renderTextWithLinks(activeTurn.assistantText, allowExternalLinks)}
						</div>
					) : null}

					{activeTurn.toolCalls.length > 0 ? (
						<ChatToolCallGroup toolCalls={activeTurn.toolCalls} />
					) : null}

					{features.approvalCardsEnabled
						? activeTurn.pendingApprovals.map((approval) => (
								<ChatApprovalCard
									key={approval.requestId}
									approval={approval}
									dlpPolicy={dlpPolicy}
									onResolveApproval={onResolveApproval}
								/>
							))
						: null}

					{activeTurn.error ? (
						<div role="alert" data-testid="chat-turn-error">
							{activeTurn.error.code}: {activeTurn.error.message}
						</div>
					) : null}
				</article>
			) : null}
		</div>
	);
}
