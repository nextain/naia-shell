import { useCallback, useEffect, useRef } from "react";
import { createPortal } from "react-dom";
import { t } from "../lib/i18n";
import {
	type PermissionDecision,
	permissionDecisionFromKeyboardEvent,
	permissionShortcutLabel,
} from "../lib/permission-shortcuts";
import { VIVARI_WORKSPACE_WRITE_TOOL } from "../lib/web-runtime/vivari-workspace-rpc";
import { useAppStore } from "../stores/app";
import type { PendingApproval } from "../stores/chat";

interface Props {
	pending: PendingApproval;
	onDecision: (decision: "once" | "always" | "reject") => void;
}

export function PermissionModal({ pending, onDecision }: Props) {
	const allowAlways = pending.toolName !== VIVARI_WORKSPACE_WRITE_TOOL;
	const tierLabel =
		pending.tier >= 2 ? t("permission.tier2") : t("permission.tier1");
	const tierClass = pending.tier >= 2 ? "tier-2" : "tier-1";
	const pushModal = useAppStore((s) => s.pushModal);
	const popModal = useAppStore((s) => s.popModal);
	const settledRef = useRef(false);
	const decide = useCallback(
		(decision: PermissionDecision) => {
			if (settledRef.current) return;
			settledRef.current = true;
			onDecision(decision);
		},
		[onDecision],
	);

	// Hide Chrome X11 embed while permission modal is visible
	useEffect(() => {
		pushModal();
		return () => popModal();
	}, [pushModal, popModal]);

	useEffect(() => {
		const handleKeyDown = (event: KeyboardEvent) => {
			const decision = permissionDecisionFromKeyboardEvent(event);
			if (!decision || (decision === "always" && !allowAlways)) return;
			event.preventDefault();
			event.stopPropagation();
			decide(decision);
		};
		window.addEventListener("keydown", handleKeyDown, true);
		return () => window.removeEventListener("keydown", handleKeyDown, true);
	}, [allowAlways, decide]);

	return createPortal(
		<div className="permission-overlay">
			<div className="permission-modal">
				<h3>{t("permission.title")}</h3>

				<div className="permission-info">
					<span className={`permission-tier-badge ${tierClass}`}>
						{tierLabel}
					</span>
					<span className="permission-tool-name">{pending.description}</span>
				</div>

				<div className="permission-args">
					<pre>{JSON.stringify(pending.args, null, 2)}</pre>
				</div>

				<div className="permission-actions">
					<button
						type="button"
						className="permission-btn-once"
						data-usage-event="permission-modal.button-1.click"
						onClick={() => decide("once")}
					>
						{t("permission.allowOnce")} ({permissionShortcutLabel("once")})
					</button>
					{allowAlways && (
						<button
							type="button"
							className="permission-btn-always"
							data-usage-event="permission-modal.button-2.click"
							onClick={() => decide("always")}
						>
							{t("permission.allowAlways")} ({permissionShortcutLabel("always")}
							)
						</button>
					)}
					<button
						type="button"
						className="permission-btn-reject"
						data-usage-event="permission-modal.button-3.click"
						onClick={() => decide("reject")}
					>
						{t("permission.reject")} ({permissionShortcutLabel("reject")})
					</button>
				</div>
			</div>
		</div>,
		document.body,
	);
}
