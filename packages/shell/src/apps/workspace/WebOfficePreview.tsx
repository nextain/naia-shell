import { useEffect, useState } from "react";
import { t } from "../../lib/i18n";
import { Logger } from "../../lib/logger";
import { WEB_ADK_PATH } from "../../lib/web-runtime/web-adk-path";
import { getWebWorkspaceFile } from "../../lib/web-runtime/web-workspace-files";
import { extractAxHwpDocument } from "../ax-dashboard/ax-hwp";
import {
	parseDocxToMarkdown,
	parsePptxToMarkdown,
	parseXlsxToMarkdown,
} from "../ax-dashboard/ax-office";
import { MarkdownPreview } from "./MarkdownPreview";

const OFFICE_EXT_RE = /\.(hwp|hwpx|xlsx|docx|pptx)$/i;

export function isWebOfficeDocument(filePath: string): boolean {
	return OFFICE_EXT_RE.test(filePath.trim());
}

async function readBlobBytes(blob: Blob): Promise<Uint8Array> {
	if (typeof blob.arrayBuffer === "function") {
		return new Uint8Array(await blob.arrayBuffer());
	}
	return new Promise<Uint8Array>((resolve, reject) => {
		const reader = new FileReader();
		reader.onload = () => {
			if (reader.result instanceof ArrayBuffer) {
				resolve(new Uint8Array(reader.result));
			} else {
				reject(new Error("office_file_read_failed"));
			}
		};
		reader.onerror = () =>
			reject(reader.error ?? new Error("office_file_read_failed"));
		reader.readAsArrayBuffer(blob);
	});
}

export function parseOfficeDocumentToMarkdown(
	filePath: string,
	bytes: Uint8Array,
): string {
	const ext = filePath.split(".").pop()?.toLowerCase() ?? "";
	switch (ext) {
		case "xlsx":
			return parseXlsxToMarkdown(bytes).markdown;
		case "pptx":
			return parsePptxToMarkdown(bytes).markdown;
		case "docx":
			return parseDocxToMarkdown(bytes).markdown;
		case "hwp":
		case "hwpx":
			return extractAxHwpDocument(bytes).markdown;
		default:
			throw new Error(`unsupported_office_extension:${ext}`);
	}
}

export function WorkspaceOfficePreview({ path }: { path: string }) {
	const [markdown, setMarkdown] = useState<string | null>(null);
	const [failed, setFailed] = useState(false);

	useEffect(() => {
		let active = true;
		setMarkdown(null);
		setFailed(false);

		void (async () => {
			try {
				const blob = await getWebWorkspaceFile(path);
				const bytes = await readBlobBytes(blob);
				const parsed = parseOfficeDocumentToMarkdown(path, bytes).trim();
				if (!active) return;
				if (!parsed) {
					setFailed(true);
					return;
				}
				setMarkdown(parsed);
			} catch (cause) {
				Logger.debug("WebWorkspace", "Could not preview binary office file", {
					path,
					error: cause instanceof Error ? cause.message : "UnknownError",
				});
				if (active) setFailed(true);
			}
		})();

		return () => {
			active = false;
		};
	}, [path]);

	return (
		<div
			className="web-workspace-office-preview"
			data-testid="web-workspace-office-preview"
		>
			<p
				className="web-workspace-edit-hint web-workspace-office-badge"
				data-testid="web-workspace-office-badge"
				role="status"
			>
				{t("webExplorer.officePreviewBadge")}
			</p>
			{failed ? (
				<p
					className="web-workspace-edit-hint"
					data-testid="web-workspace-office-error"
					role="alert"
				>
					{t("webExplorer.officePreviewFailed")}
				</p>
			) : markdown !== null ? (
				<MarkdownPreview
					content={markdown}
					filePath={path}
					workspaceRoot={WEB_ADK_PATH}
				/>
			) : (
				<p className="web-workspace-edit-hint" role="status">
					{t("webExplorer.officePreviewLoading")}
				</p>
			)}
		</div>
	);
}
