import { useState } from "react";
import {
	classifyShellApprovalTier,
	getShellApprovalTierLabel,
	redactApprovalCodeTokens,
} from "../lib/web-runtime/approval-tier-policy";
import {
	type PendingChatApproval,
	isSessionAutoApprovalForbidden,
} from "../lib/web-runtime/chat-code-approval";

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

function describeApprovalAction(pending: PendingChatApproval): string {
	const target =
		redactApprovalCodeTokens(pending.target?.trim() || "") || pending.toolName;
	const safeSummary = redactApprovalCodeTokens(pending.summary?.trim() || "");
	const leaf = target.split("/").pop()?.toLowerCase() ?? "";
	switch (pending.toolName) {
		case "skill_ax_doc_write":
			if (leaf === "agents.md") {
				return `에이전트 지침 파일 수정 (Modify agent instructions): ${target}`;
			}
			return `문서 파일 저장 (Write document): ${target}`;
		case "skill_ax_hwpx_fill":
			return `한글 제출 문서(.hwpx) 생성 (Generate HWPX document): ${target}`;
		case "skill_ax_doc_delete":
			return `문서 파일 삭제 (Delete document): ${target}`;
		case "vivari_workspace_write":
			return `워크스페이스 파일 저장 (Write workspace file): ${target}`;
		case "execute_command":
			return `명령 실행 (Run command): ${target}`;
		default:
			if (safeSummary && safeSummary !== pending.toolName) {
				return `작업 실행 요청 (Action request): ${safeSummary}`;
			}
			return `도구 실행 요청 (Tool execution: ${pending.toolName}): ${target}`;
	}
}

/**
 * System approval request card displayed directly in the chat timeline.
 * - Fail-Closed #5: intentionally contains zero per-request click-to-approve
 *   buttons (`Allow Once` / `Always Allow`); single-request approval requires
 *   submitting the one-time `APPROVE-XXXXXXXX` code via the chat input.
 * - Spec §2.4 defense-in-depth: `onAllowSession` ("이번 세션 모두 허용") is
 *   strictly suppressed whenever `isSessionAutoApprovalForbidden(pending.sessionId)`
 *   is true (`LOCAL_BRIDGE_APPROVAL_SESSION_ID`), even if a caller passes
 *   `onAllowSession`, while non-local-bridge web OPFS sessions preserve
 *   Spec §2.4 opt-in behavior when `onAllowSession` is provided.
 */
export function ChatApprovalCard({ pending, onAllowSession }: Props) {
	const [copied, setCopied] = useState(false);
	const canAllowSession =
		Boolean(onAllowSession) &&
		!isSessionAutoApprovalForbidden(pending.sessionId);
	const actionDescription = describeApprovalAction(pending);
	const safeTarget = redactApprovalCodeTokens(pending.target);
	const rawTier = classifyShellApprovalTier({
		toolName: pending.toolName,
		target: pending.target,
		sessionId: pending.sessionId,
		args: pending.args,
		description: pending.summary,
	});
	const tier = rawTier === "auto" ? "confirm" : rawTier;
	const tierLabel = getShellApprovalTierLabel(tier);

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
			data-approval-tier={tier}
			role="status"
			aria-live="polite"
		>
			<div className="chat-approval-card__header">
				<strong>실행 승인 코드 입력 필요</strong>
				<span
					className="chat-approval-card__tier"
					data-testid="chat-approval-tier"
				>
					{tierLabel.badge}
				</span>
				<span className="chat-approval-card__expiry">
					만료: {formatExpiresAt(pending.expiresAt)}
				</span>
			</div>
			<p
				className="chat-approval-card__description"
				data-testid="chat-approval-description"
			>
				{actionDescription}
			</p>
			<dl className="chat-approval-card__meta">
				<div>
					<dt>도구</dt>
					<dd data-testid="chat-approval-tool">{pending.toolName}</dd>
				</div>
				<div>
					<dt>요청</dt>
					<dd data-testid="chat-approval-request">{pending.requestId}</dd>
				</div>
				<div>
					<dt>턴</dt>
					<dd data-testid="chat-approval-turn">
						{pending.turnRequestId ?? pending.sessionId}
					</dd>
				</div>
				<div>
					<dt>대상</dt>
					<dd data-testid="chat-approval-target">{safeTarget}</dd>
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
				{canAllowSession && (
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
