import { useRef, useState } from "react";
import { t } from "../lib/i18n";
import {
	type OpfsZipBackupExportResult,
	type OpfsZipBackupImportResult,
	exportOpfsWorkspaceZip,
	importOpfsWorkspaceZip,
	triggerZipDownload,
} from "../lib/web-runtime/web-opfs-zip-backup";

export interface WebWorkspaceZipBackupSectionProps {
	onExport?: () => Promise<OpfsZipBackupExportResult>;
	onImport?: (zipBytes: Uint8Array) => Promise<OpfsZipBackupImportResult>;
	onDownload?: (blob: Blob, filename: string) => void;
}

async function readFileAsUint8Array(file: File): Promise<Uint8Array> {
	if (typeof file.arrayBuffer === "function") {
		return new Uint8Array(await file.arrayBuffer());
	}
	return new Promise((resolve, reject) => {
		const reader = new FileReader();
		reader.onload = () => resolve(new Uint8Array(reader.result as ArrayBuffer));
		reader.onerror = () => reject(reader.error ?? new Error("file_read_failed"));
		reader.readAsArrayBuffer(file);
	});
}

export function WebWorkspaceZipBackupSection({
	onExport,
	onImport,
	onDownload,
}: WebWorkspaceZipBackupSectionProps) {
	const fileInputRef = useRef<HTMLInputElement | null>(null);
	const [busy, setBusy] = useState<"idle" | "export" | "import">("idle");
	const [statusMsg, setStatusMsg] = useState<string | null>(null);
	const [errorMsg, setErrorMsg] = useState<string | null>(null);

	const handleExport = async () => {
		setBusy("export");
		setStatusMsg(null);
		setErrorMsg(null);
		try {
			const result = await (onExport ? onExport() : exportOpfsWorkspaceZip());
			if (result.fileCount === 0) {
				setStatusMsg(t("webZipBackup.emptyNotice"));
				return;
			}
			const download = onDownload ?? triggerZipDownload;
			download(result.blob, result.filename);
			setStatusMsg(
				t("webZipBackup.exportDone", { count: result.fileCount }),
			);
		} catch (err) {
			setErrorMsg(
				err instanceof Error ? err.message : t("webZipBackup.exportFailed"),
			);
		} finally {
			setBusy("idle");
		}
	};

	const handleImportFileChange = async (
		e: React.ChangeEvent<HTMLInputElement>,
	) => {
		const file = e.target.files?.[0];
		e.target.value = "";
		if (!file) return;
		setBusy("import");
		setStatusMsg(null);
		setErrorMsg(null);
		try {
			const bytes = await readFileAsUint8Array(file);
			const result = await (onImport
				? onImport(bytes)
				: importOpfsWorkspaceZip(bytes));
			setStatusMsg(
				t("webZipBackup.importDone", { count: result.restoredCount }),
			);
		} catch (err) {
			setErrorMsg(
				err instanceof Error ? err.message : t("webZipBackup.importFailed"),
			);
		} finally {
			setBusy("idle");
		}
	};

	return (
		<div
			className="settings-field"
			style={{ gridColumn: "1 / -1" }}
			data-testid="web-zip-backup-section"
		>
			<label>{t("webZipBackup.title")}</label>
			<div className="settings-hint" style={{ marginBottom: 8 }}>
				{t("webZipBackup.hint")}
			</div>
			<div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
				<button
					type="button"
					className="voice-preview-btn"
					data-testid="web-zip-backup-export"
					disabled={busy !== "idle"}
					onClick={() => void handleExport()}
				>
					{busy === "export" ? "…" : t("webZipBackup.exportBtn")}
				</button>
				<button
					type="button"
					className="voice-preview-btn"
					data-testid="web-zip-backup-import-btn"
					disabled={busy !== "idle"}
					onClick={() => fileInputRef.current?.click()}
				>
					{busy === "import" ? "…" : t("webZipBackup.importBtn")}
				</button>
				<input
					ref={fileInputRef}
					type="file"
					accept=".zip"
					data-testid="web-zip-backup-import-input"
					style={{ display: "none" }}
					onChange={(e) => void handleImportFileChange(e)}
				/>
			</div>
			{statusMsg && (
				<div
					className="settings-hint"
					data-testid="web-zip-backup-status"
					style={{ marginTop: 6 }}
				>
					{statusMsg}
				</div>
			)}
			{errorMsg && (
				<div
					role="alert"
					className="settings-hint"
					data-testid="web-zip-backup-error"
					style={{ marginTop: 6, color: "var(--danger, #e5534b)" }}
				>
					{errorMsg}
				</div>
			)}
		</div>
	);
}
