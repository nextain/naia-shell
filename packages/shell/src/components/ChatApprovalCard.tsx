import { useState } from "react";
import type { PendingChatApproval } from "../lib/web-runtime/chat-code-approval";

interface Props {
	pending: PendingChatApproval;
	onAllowSession?: () => void;
}

function formatExpiresAt(ms: number): string {
	try {
		return new Date(ms).toLocaleTimeString("ko-KR", {
			hour: "2-digit",
			minute: "2-digit",
			second: "2-digit",
			hour12: false,
		});
	} catch {
		return new Date(ms).toISOString();
	}
}

/**
 * System approval request card displayed directly in the chat timeline.
 * Fail-Closed: intentionally contains NO click-to-approve button. The user
 * must submit the one-time APPROVE-XXXXXXXX code via the chat input.
 */
export function ChatApprovalCard({ pending, onAllowSession }: Props) {
	const [copied, setCopied] = useState(false);

	const handleCopyCode = () => {
		if (typeof navigator === "undefined" || !navigator.clipboard?.writeText) {
			return;
		}
		void navigator.clipboard.writeText(pending.code).then(
			() => {
				setCopied(true);
				window.setTimeout(() => setCopied(false), 1500);
			},
			() => {
				// ignore clipboard errors
			},
		);
	};

	return (
		<div
			className="chat-message system chat-approval-card"
			data-testid="chat-approval-card"
			role="status"
			aria-live="polite"
		>
			<div className="chat-approval-card__header">
				<strong>실행 승인 코드 입력 필요</strong>
				<span className="chat-approval-card__expiry">
					만료: {formatExpiresAt(pending.expiresAt)}
				</span>
			</div>
			<dl className="chat-approval-card__meta">
				<div>
					<dt>도구</dt>
					<dd data-testid="chat-approval-tool">{pending.toolName}</dd>
				</div>
				<div>
					<dt>대상</dt>
					<dd data-testid="chat-approval-target">{pending.target}</dd>
				</div>
				<div>
					<dt>변경 크기</dt>
					<dd data-testid="chat-approval-bytes">
						{pending.byteLength} bytes
					</dd>
				</div>
			</dl>
			<div className="chat-approval-card__code-row">
				<span className="chat-approval-card__label">승인 코드 (채팅창에 입력):</span>
				<code
					className="chat-approval-card__code"
					data-testid="chat-approval-code"
				>
					{pending.code}
				</code>
				<button
					type="button"
					className="chat-approval-card__copy-btn"
					onClick={handleCopyCode}
					aria-label="승인 코드 복사"
				>
					{copied ? "복사됨" : "코드 복사"}
				</button>
				{onAllowSession && (
					<button
						type="button"
						className="chat-approval-card__allow-session-btn"
						data-testid="chat-approval-allow-session"
						onClick={onAllowSession}
						aria-label="이번 세션 모두 허용 (Allow all in this session)"
					>
						이번 세션 모두 허용
					</button>
				)}
			</div>
			<p className="chat-approval-card__reject-hint">
				거부하려면 <code>거부 {pending.code}</code> 또는 <code>취소</code>를
				채팅창에 입력하세요.
			</p>
		</div>
	);
}
