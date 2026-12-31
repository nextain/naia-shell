import { useState } from "react";
import { t } from "../lib/i18n";
import {
	clearOpfsWorkspaceAfterLogout,
	exportOpfsWorkspaceZip,
	triggerZipDownload,
} from "../lib/web-runtime/web-opfs-zip-backup";
import { scaledFontSize } from "../lib/ui-font-scale";

export interface WebLogoutBackupModalProps {
	open: boolean;
	onClose: () => void;
	onCompleteLogout: () => Promise<void> | void;
	exportZip?: typeof exportOpfsWorkspaceZip;
	downloadZip?: typeof triggerZipDownload;
	clearWorkspace?: typeof clearOpfsWorkspaceAfterLogout;
}

export function WebLogoutBackupModal({
	open,
	onClose,
	onCompleteLogout,
	exportZip = exportOpfsWorkspaceZip,
	downloadZip = triggerZipDownload,
	clearWorkspace = clearOpfsWorkspaceAfterLogout,
}: WebLogoutBackupModalProps) {
	const [busy, setBusy] = useState<"idle" | "backup" | "clear">("idle");
	const [errorMsg, setErrorMsg] = useState<string | null>(null);

	if (!open) return null;

	const handleBackupAndLogout = async () => {
		setBusy("backup");
		setErrorMsg(null);
		try {
			const exported = await exportZip();
			downloadZip(exported.blob, exported.filename);
		} catch (err) {
			// Fail-closed: never delete OPFS or log out if ZIP backup failed.
			setErrorMsg(
				err instanceof Error
					? err.message
					: t("webLogoutBackup.backupFailed"),
			);
			setBusy("idle");
			return;
		}

		try {
			await clearWorkspace();
			await onCompleteLogout();
			onClose();
		} catch (err) {
			setErrorMsg(
				err instanceof Error
					? err.message
					: t("webLogoutBackup.backupFailed"),
			);
		} finally {
			setBusy("idle");
		}
	};

	const handleClearOnlyLogout = async () => {
		setBusy("clear");
		setErrorMsg(null);
		try {
			await clearWorkspace();
			await onCompleteLogout();
			onClose();
		} catch (err) {
			setErrorMsg(
				err instanceof Error
					? err.message
					: t("webLogoutBackup.backupFailed"),
			);
		} finally {
			setBusy("idle");
		}
	};

	return (
		<div
			role="dialog"
			aria-modal="true"
			aria-labelledby="web-logout-backup-modal-title"
			data-testid="web-logout-backup-modal"
			style={{
				position: "fixed",
				inset: 0,
				zIndex: 9999,
				display: "flex",
				alignItems: "center",
				justifyContent: "center",
				background: "rgba(0, 0, 0, 0.55)",
				padding: 16,
			}}
		>
			<div
				style={{
					background: "var(--bg-surface, #1e1f24)",
					color: "var(--text-primary, #f4f4f6)",
					border: "1px solid var(--border-color, rgba(255,255,255,0.12))",
					borderRadius: 12,
					maxWidth: 440,
					width: "100%",
					padding: 20,
					boxShadow: "0 16px 40px rgba(0,0,0,0.4)",
				}}
			>
				<h3
					id="web-logout-backup-modal-title"
					style={{ margin: "0 0 10px", fontSize: scaledFontSize(16), fontWeight: 600 }}
				>
					{t("webLogoutBackup.title")}
				</h3>
				<p
					style={{
						margin: "0 0 16px",
						fontSize: scaledFontSize(13),
						lineHeight: 1.5,
						opacity: 0.9,
					}}
				>
					{t("webLogoutBackup.warning")}
				</p>
				{errorMsg && (
					<div
						role="alert"
						data-testid="web-logout-backup-error"
						style={{
							marginBottom: 14,
							padding: "8px 10px",
							borderRadius: 6,
							background: "rgba(229, 83, 75, 0.14)",
							color: "var(--danger, #ff6b6b)",
							fontSize: scaledFontSize(12),
						}}
					>
						{errorMsg}
					</div>
				)}
				<div
					style={{
						display: "flex",
						flexDirection: "column",
						gap: 8,
					}}
				>
					<button
						type="button"
						className="voice-preview-btn"
						data-testid="web-logout-backup-and-clear"
						disabled={busy !== "idle"}
						onClick={() => void handleBackupAndLogout()}
					>
						{busy === "backup" ? "…" : t("webLogoutBackup.backupAndLogout")}
					</button>
					<button
						type="button"
						className="settings-reset-btn"
						data-testid="web-logout-clear-only"
						disabled={busy !== "idle"}
						onClick={() => void handleClearOnlyLogout()}
					>
						{busy === "clear" ? "…" : t("webLogoutBackup.clearAndLogout")}
					</button>
					<button
						type="button"
						className="settings-cancel-btn"
						data-testid="web-logout-cancel"
						disabled={busy !== "idle"}
						onClick={onClose}
					>
						{t("webLogoutBackup.cancel")}
					</button>
				</div>
			</div>
		</div>
	);
}
