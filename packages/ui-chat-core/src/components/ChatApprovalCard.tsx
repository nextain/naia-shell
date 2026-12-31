import { useState } from "react";
import { buildApprovalCardViewModel } from "../approval-policy.js";
import type {
	ChatApprovalDecision,
	ChatApprovalRequest,
	ChatDlpPolicy,
} from "../types.js";

export interface ChatApprovalCardProps {
	approval: ChatApprovalRequest;
	dlpPolicy?: ChatDlpPolicy;
	onResolveApproval?: (
		requestId: string,
		decision: ChatApprovalDecision,
		code?: string,
	) => Promise<void> | void;
}

export function ChatApprovalCard({
	approval,
	dlpPolicy,
	onResolveApproval,
}: ChatApprovalCardProps) {
	const [codeInput, setCodeInput] = useState("");
	const [submitting, setSubmitting] = useState(false);

	const vm = buildApprovalCardViewModel(approval, dlpPolicy);

	if (vm.tier === "auto") {
		return null;
	}

	const handleDecision = async (
		decision: ChatApprovalDecision,
		code?: string,
	) => {
		if (submitting) return;
		setSubmitting(true);
		try {
			await onResolveApproval?.(vm.requestId, decision, code);
		} catch {
			// Keep card mounted so user can retry cleanly without unhandled rejection.
		} finally {
			setSubmitting(false);
		}
	};

	const handleCopyCode = () => {
		if (!vm.copyCodeAllowed || !vm.displayCode) return;
		const clipboard = globalThis.navigator?.clipboard;
		if (clipboard && typeof clipboard.writeText === "function") {
			void clipboard.writeText(vm.displayCode).catch(() => {});
		}
	};

	return (
		<section
			data-testid="chat-approval-card"
			data-approval-tier={vm.tier}
			data-request-id={vm.requestId}
			role="region"
			aria-label={`Approval required for ${vm.toolName}`}
		>
			<header>
				<strong data-testid="approval-tool-name">{vm.toolName}</strong>
				<span data-testid="approval-tier-badge"> ({vm.tier})</span>
			</header>
			<div data-testid="approval-target">{vm.target}</div>
			<p data-testid="approval-summary">{vm.summary}</p>

			{vm.allowOneClickConfirm ? (
				<div data-testid="approval-confirm-actions">
					<button
						type="button"
						disabled={submitting}
						data-testid="approval-allow-once"
						data-track-id="chat_core.approval.allow_once"
						onClick={() => void handleDecision("allow_once")}
					>
						Allow Once
					</button>
					<button
						type="button"
						disabled={submitting}
						data-testid="approval-allow-session"
						data-track-id="chat_core.approval.allow_session"
						onClick={() => void handleDecision("allow_session")}
					>
						Allow Session
					</button>
					<button
						type="button"
						disabled={submitting}
						data-testid="approval-deny"
						data-track-id="chat_core.approval.deny"
						onClick={() => void handleDecision("deny")}
					>
						Deny
					</button>
				</div>
			) : null}

			{vm.requiresExplicitCode ? (
				<div data-testid="approval-explicit-actions">
					{vm.showRawCode && vm.displayCode ? (
						<div>
							<code data-testid="approval-explicit-code">{vm.displayCode}</code>
							{vm.copyCodeAllowed ? (
								<button
									type="button"
									data-testid="approval-copy-code"
									data-track-id="chat_core.approval.copy_code"
									onClick={handleCopyCode}
								>
									Copy Code
								</button>
							) : null}
						</div>
					) : null}
					<input
						type="text"
						aria-label="Approval code"
						data-testid="approval-code-input"
						value={codeInput}
						placeholder="Enter approval code"
						onChange={(e) => setCodeInput(e.target.value)}
					/>
					<button
						type="button"
						disabled={submitting || codeInput.trim().length === 0}
						data-testid="approval-submit-code"
						data-track-id="chat_core.approval.submit_code"
						onClick={() => void handleDecision("allow_once", codeInput.trim())}
					>
						Submit
					</button>
					<button
						type="button"
						disabled={submitting}
						data-testid="approval-deny"
						data-track-id="chat_core.approval.deny"
						onClick={() => void handleDecision("deny")}
					>
						Deny
					</button>
				</div>
			) : null}
		</section>
	);
}
