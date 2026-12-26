import { type CSSProperties, useEffect, useMemo, useState } from "react";
import {
	type BugReportPayload,
	buildBugReportPayload,
} from "../lib/diagnostics/bug-report";
import {
	type BugReportConsentRequest,
	onBugReportConsentRequest,
} from "../lib/diagnostics/bug-report-bus";
import { scaledFontSize } from "../lib/ui-font-scale";

export interface BugReportConsentModalProps {
	open: boolean;
	payload: BugReportPayload;
	onApprove: (approvedPayload: BugReportPayload) => void;
	onCancel: () => void;
	submitting?: boolean;
	error?: string | null;
}

const OVERLAY_STYLE: CSSProperties = {
	position: "fixed",
	inset: 0,
	backgroundColor: "rgba(15, 23, 42, 0.72)",
	display: "flex",
	alignItems: "center",
	justifyContent: "center",
	padding: "16px",
	zIndex: 100000,
};

const DIALOG_STYLE: CSSProperties = {
	width: "100%",
	maxWidth: "640px",
	maxHeight: "88vh",
	overflowY: "auto",
	backgroundColor: "#0f172a",
	color: "#f8fafc",
	border: "1px solid #334155",
	borderRadius: "12px",
	padding: "20px",
	boxShadow: "0 20px 50px rgba(0, 0, 0, 0.45)",
	fontFamily: "system-ui, -apple-system, sans-serif",
};

const HEADER_STYLE: CSSProperties = {
	margin: "0 0 8px 0",
	fontSize: scaledFontSize(18),
	fontWeight: 700,
	color: "#f8fafc",
};

const SUBTITLE_STYLE: CSSProperties = {
	margin: "0 0 14px 0",
	fontSize: scaledFontSize(13),
	lineHeight: 1.5,
	color: "#cbd5e1",
};

const SECTION_BOX_STYLE: CSSProperties = {
	display: "flex",
	flexDirection: "column",
	gap: "8px",
	padding: "12px",
	marginBottom: "14px",
	backgroundColor: "#1e293b",
	borderRadius: "8px",
	border: "1px solid #334155",
};

const CHECKBOX_ROW_STYLE: CSSProperties = {
	display: "flex",
	alignItems: "center",
	gap: "8px",
	fontSize: scaledFontSize(13),
	color: "#e2e8f0",
	cursor: "pointer",
};

const PREVIEW_LABEL_STYLE: CSSProperties = {
	fontSize: scaledFontSize(12),
	fontWeight: 600,
	color: "#94a3b8",
	marginBottom: "6px",
};

const PREVIEW_PRE_STYLE: CSSProperties = {
	margin: "0 0 16px 0",
	padding: "12px",
	maxHeight: "260px",
	overflow: "auto",
	backgroundColor: "#020617",
	color: "#e2e8f0",
	border: "1px solid #334155",
	borderRadius: "8px",
	fontSize: scaledFontSize(12),
	lineHeight: 1.45,
	whiteSpace: "pre-wrap",
	wordBreak: "break-word",
};

const ERROR_STYLE: CSSProperties = {
	marginBottom: "12px",
	padding: "8px 10px",
	borderRadius: "6px",
	backgroundColor: "rgba(239, 68, 68, 0.16)",
	border: "1px solid #ef4444",
	color: "#fecaca",
	fontSize: scaledFontSize(12),
};

const ACTIONS_STYLE: CSSProperties = {
	display: "flex",
	justifyContent: "flex-end",
	gap: "10px",
};

const CANCEL_BUTTON_STYLE: CSSProperties = {
	padding: "9px 16px",
	borderRadius: "8px",
	border: "1px solid #475569",
	backgroundColor: "#1e293b",
	color: "#e2e8f0",
	fontSize: scaledFontSize(13),
	fontWeight: 600,
	cursor: "pointer",
};

const APPROVE_BUTTON_STYLE: CSSProperties = {
	padding: "9px 16px",
	borderRadius: "8px",
	border: "none",
	backgroundColor: "#2563eb",
	color: "#ffffff",
	fontSize: scaledFontSize(13),
	fontWeight: 600,
	cursor: "pointer",
};

export function BugReportConsentModal({
	open,
	payload,
	onApprove,
	onCancel,
	submitting = false,
	error = null,
}: BugReportConsentModalProps) {
	const [includeConversation, setIncludeConversation] = useState(true);
	const [includeAgentLogs, setIncludeAgentLogs] = useState(true);
	const [includeAppLogs, setIncludeAppLogs] = useState(true);

	useEffect(() => {
		if (open) {
			setIncludeConversation(true);
			setIncludeAgentLogs(true);
			setIncludeAppLogs(true);
		}
	}, [open]);

	const filteredPayload = useMemo(() => {
		return buildBugReportPayload({
			summary: payload.summary,
			...(includeConversation && payload.conversation_excerpt
				? { conversation_excerpt: payload.conversation_excerpt }
				: {}),
			...(includeAgentLogs && payload.agent_logs
				? { agent_logs: payload.agent_logs }
				: {}),
			...(includeAppLogs && payload.app_logs
				? { app_logs: payload.app_logs }
				: {}),
			...(payload.client_meta ? { client_meta: payload.client_meta } : {}),
		});
	}, [payload, includeConversation, includeAgentLogs, includeAppLogs]);

	const previewJson = useMemo(
		() => JSON.stringify(filteredPayload, null, 2),
		[filteredPayload],
	);

	if (!open) return null;

	return (
		<div
			style={OVERLAY_STYLE}
			data-testid="bug-report-consent-overlay"
			onClick={() => {
				if (!submitting) onCancel();
			}}
			onKeyDown={(e) => {
				if (e.key === "Escape" && !submitting) onCancel();
			}}
		>
			<dialog
				open
				aria-modal="true"
				aria-labelledby="bug-report-consent-title"
				style={DIALOG_STYLE}
				data-testid="bug-report-consent-dialog"
				onClick={(e) => e.stopPropagation()}
				onKeyDown={(e) => e.stopPropagation()}
			>
				<h2 id="bug-report-consent-title" style={HEADER_STYLE}>
					버그 리포트 전송 승인
				</h2>
				<p style={SUBTITLE_STYLE}>
					에이전트가 아래 마스킹된 진단 데이터를 게이트웨이로 전송하려 합니다.
					포함할 항목을 확인한 뒤 승인해 주세요.
				</p>

				<div style={SECTION_BOX_STYLE}>
					<label style={CHECKBOX_ROW_STYLE}>
						<input
							type="checkbox"
							data-testid="bug-report-toggle-conversation"
							checked={includeConversation}
							disabled={submitting}
							onChange={(e) => setIncludeConversation(e.target.checked)}
						/>
						<span>
							대화 내역 포함 ({payload.conversation_excerpt?.length ?? 0}턴)
						</span>
					</label>
					<label style={CHECKBOX_ROW_STYLE}>
						<input
							type="checkbox"
							data-testid="bug-report-toggle-agent-logs"
							checked={includeAgentLogs}
							disabled={submitting}
							onChange={(e) => setIncludeAgentLogs(e.target.checked)}
						/>
						<span>
							에이전트 로그 포함 ({payload.agent_logs?.length ?? 0}줄)
						</span>
					</label>
					<label style={CHECKBOX_ROW_STYLE}>
						<input
							type="checkbox"
							data-testid="bug-report-toggle-app-logs"
							checked={includeAppLogs}
							disabled={submitting}
							onChange={(e) => setIncludeAppLogs(e.target.checked)}
						/>
						<span>앱 로그 포함 ({payload.app_logs?.length ?? 0}줄)</span>
					</label>
				</div>

				<div style={PREVIEW_LABEL_STYLE}>
					전송 페이로드 미리보기 (민감정보 1차 마스킹 적용됨)
				</div>
				<pre style={PREVIEW_PRE_STYLE} data-testid="bug-report-preview">
					{previewJson}
				</pre>

				{error && (
					<div role="alert" style={ERROR_STYLE}>
						{error}
					</div>
				)}

				<div style={ACTIONS_STYLE}>
					<button
						type="button"
						style={CANCEL_BUTTON_STYLE}
						data-testid="bug-report-cancel"
						disabled={submitting}
						onClick={onCancel}
					>
						취소
					</button>
					<button
						type="button"
						style={APPROVE_BUTTON_STYLE}
						data-testid="bug-report-approve"
						disabled={submitting}
						onClick={() => onApprove(filteredPayload)}
					>
						{submitting ? "전송 중..." : "승인 및 전송"}
					</button>
				</div>
			</dialog>
		</div>
	);
}

export function BugReportConsentHost() {
	const [pending, setPending] = useState<BugReportConsentRequest | null>(null);

	useEffect(() => {
		return onBugReportConsentRequest((req) => {
			setPending(req);
		});
	}, []);

	if (!pending) return null;

	return (
		<BugReportConsentModal
			open={true}
			payload={pending.payload}
			onApprove={(approvedPayload) => {
				const active = pending;
				setPending(null);
				active.approve(approvedPayload);
			}}
			onCancel={() => {
				const active = pending;
				setPending(null);
				active.cancel();
			}}
		/>
	);
}
