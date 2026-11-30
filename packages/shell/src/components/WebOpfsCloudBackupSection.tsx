import { useCallback, useEffect, useState } from "react";
import {
	type OpfsBackupMeta,
	deleteOpfsBackup,
	downloadAndRestoreOpfsBackup,
	getOpfsBackupMeta,
	uploadEncryptedOpfsBackup,
} from "../lib/web-runtime/opfs-cloud-backup-api";
import { isWebAuthenticated } from "../lib/web-runtime/web-auth";
import { formatStorageBytes } from "../lib/web-runtime/web-storage-persist";

export interface WebOpfsCloudBackupSectionProps {
	authenticated?: boolean;
	loadMeta?: () => Promise<OpfsBackupMeta>;
	onBackup?: (passphrase: string) => Promise<OpfsBackupMeta | void>;
	onRestore?: (passphrase: string) => Promise<{ fileCount: number } | void>;
	onDelete?: () => Promise<void>;
}

function formatBackupTimestamp(iso: string | null): string {
	if (!iso) return "-";
	const d = new Date(iso);
	if (Number.isNaN(d.getTime())) return iso;
	return d.toISOString().replace("T", " ").slice(0, 16) + " UTC";
}

export function WebOpfsCloudBackupSection({
	authenticated,
	loadMeta,
	onBackup,
	onRestore,
	onDelete,
}: WebOpfsCloudBackupSectionProps) {
	const isAuthed = authenticated ?? isWebAuthenticated();
	const [meta, setMeta] = useState<OpfsBackupMeta | null>(null);
	const [passphrase, setPassphrase] = useState("");
	const [busy, setBusy] = useState<"idle" | "backup" | "restore" | "delete">("idle");
	const [errorMsg, setErrorMsg] = useState<string | null>(null);
	const [statusMsg, setStatusMsg] = useState<string | null>(null);

	const refreshMeta = useCallback(async () => {
		if (!isAuthed) return;
		try {
			const next = await (loadMeta ? loadMeta() : getOpfsBackupMeta());
			setMeta(next);
		} catch (err) {
			setErrorMsg(err instanceof Error ? err.message : String(err));
		}
	}, [isAuthed, loadMeta]);

	useEffect(() => {
		void refreshMeta();
	}, [refreshMeta]);

	const handleBackup = async () => {
		setErrorMsg(null);
		setStatusMsg(null);
		if (!passphrase.trim()) {
			setErrorMsg("복구 패스프레이즈를 입력해 주세요.");
			return;
		}
		setBusy("backup");
		try {
			if (onBackup) {
				const maybeMeta = await onBackup(passphrase);
				if (maybeMeta) setMeta(maybeMeta);
			} else {
				const res = await uploadEncryptedOpfsBackup(passphrase);
				setMeta(res.meta);
			}
			setStatusMsg("클라우드 백업이 완료되었습니다.");
		} catch (err) {
			setErrorMsg(err instanceof Error ? err.message : String(err));
		} finally {
			setBusy("idle");
		}
	};

	const handleRestore = async () => {
		setErrorMsg(null);
		setStatusMsg(null);
		if (!passphrase.trim()) {
			setErrorMsg("복구 패스프레이즈를 입력해 주세요.");
			return;
		}
		setBusy("restore");
		try {
			if (onRestore) {
				await onRestore(passphrase);
			} else {
				await downloadAndRestoreOpfsBackup(passphrase);
			}
			setStatusMsg("클라우드 백업에서 작업공간을 복원했습니다.");
		} catch (err) {
			setErrorMsg(err instanceof Error ? err.message : String(err));
		} finally {
			setBusy("idle");
		}
	};

	const handleDelete = async () => {
		setErrorMsg(null);
		setStatusMsg(null);
		setBusy("delete");
		try {
			if (onDelete) {
				await onDelete();
			} else {
				await deleteOpfsBackup();
			}
			setMeta((prev) =>
				prev
					? {
							...prev,
							exists: false,
							size_bytes: 0,
							sha256: null,
							updated_at: null,
							est_monthly_credits: 0,
							est_daily_credits: 0,
							est_restore_credits: 0,
							grace_expires_at: null,
						}
					: null,
			);
			setStatusMsg("클라우드 백업을 삭제했습니다. 저장 과금이 즉시 중단됩니다.");
		} catch (err) {
			setErrorMsg(err instanceof Error ? err.message : String(err));
		} finally {
			setBusy("idle");
		}
	};

	const isWorking = busy !== "idle";

	return (
		<div
			className="settings-field"
			data-testid="opfs-cloud-backup-section"
			style={{ gridColumn: "1 / -1" }}
		>
			<label htmlFor="opfs-cloud-backup-passphrase">
				클라우드 백업 (암호화 1슬롯)
			</label>

			<div
				className="settings-hint"
				data-testid="opfs-cloud-backup-status"
				style={{ marginBottom: 8 }}
			>
				{!isAuthed ? (
					"나이아 계정 로그인 후 암호화 클라우드 백업을 사용할 수 있습니다. (저장 30 C/GB·월 · 복원 180 C/GB · 업로드 무료)"
				) : meta?.exists ? (
					<>
						마지막 백업: {formatBackupTimestamp(meta.updated_at)} · 크기:{" "}
						{formatStorageBytes(meta.size_bytes)} · 예상 월 저장:{" "}
						{meta.est_monthly_credits} C (30 C/GB·월) · 예상 복원:{" "}
						{meta.est_restore_credits} C (180 C/GB)
					</>
				) : (
					"저장된 클라우드 백업이 없습니다. (저장 30 C/GB·월 · 복원 180 C/GB · 업로드 무료 · 최대 5 GiB)"
				)}
			</div>

			{meta?.grace_expires_at && (
				<div
					role="status"
					className="settings-hint"
					data-testid="opfs-cloud-backup-grace-warning"
					style={{ marginBottom: 8, color: "var(--color-warning, #f59e0b)" }}
				>
					크레딧 부족 유예 기간 중입니다. {meta.grace_expires_at} 이후 백업이
					자동 삭제될 수 있습니다.
				</div>
			)}

			<div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
				<input
					id="opfs-cloud-backup-passphrase"
					data-testid="opfs-cloud-backup-passphrase"
					type="password"
					autoComplete="new-password"
					placeholder="복구 패스프레이즈 입력"
					value={passphrase}
					onChange={(e) => setPassphrase(e.target.value)}
					disabled={!isAuthed || isWorking}
				/>
				<div className="settings-hint">
					Zero-Knowledge 암호화: 패스프레이즈는 브라우저에서만 사용되며 서버에
					저장되지 않습니다. 분실 시 복구할 수 없습니다.
				</div>

				<div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
					<button
						type="button"
						className="voice-preview-btn"
						data-testid="opfs-cloud-backup-btn"
						disabled={!isAuthed || isWorking}
						onClick={handleBackup}
					>
						{busy === "backup" ? "백업 중…" : "클라우드 백업"}
					</button>
					<button
						type="button"
						className="voice-preview-btn"
						data-testid="opfs-cloud-restore-btn"
						disabled={!isAuthed || isWorking}
						onClick={handleRestore}
					>
						{busy === "restore" ? "복원 중…" : "클라우드 복원"}
					</button>
					{meta?.exists && (
						<button
							type="button"
							className="voice-preview-btn"
							data-testid="opfs-cloud-delete-btn"
							disabled={!isAuthed || isWorking}
							onClick={handleDelete}
						>
							{busy === "delete" ? "삭제 중…" : "클라우드 백업 삭제"}
						</button>
					)}
				</div>

				{statusMsg && (
					<div role="status" className="settings-hint">
						{statusMsg}
					</div>
				)}
				{errorMsg && (
					<div role="alert" className="settings-hint">
						{errorMsg}
					</div>
				)}
			</div>
		</div>
	);
}
