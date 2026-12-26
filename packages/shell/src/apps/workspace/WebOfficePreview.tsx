import { t as trUi } from "../../lib/i18n";
import { useEffect, useState } from "react";
import { appRegistry } from "../../lib/app-registry";
import { t } from "../../lib/i18n";
import { Logger } from "../../lib/logger";
import { WEB_ADK_PATH } from "../../lib/web-runtime/web-adk-path";
import { isWebMode } from "../../lib/web-runtime/web-assets";
import { getWebWorkspaceFile } from "../../lib/web-runtime/web-workspace-files";
import { useAppStore } from "../../stores/app";
import { ensureBuiltinSlidesAppRegistered } from "../slides";
import { extractAxHwpDocument } from "../ax-dashboard/ax-hwp";
import {
	parseDocxToMarkdown,
	parsePptxToMarkdown,
	parseXlsxToMarkdown,
} from "../ax-dashboard/ax-office";
import { MarkdownPreview } from "./MarkdownPreview";
import { controlFontSize } from "../../lib/ui-font-scale";

export interface PendingSlidesPptxPayload {
	path: string;
	bytes: Uint8Array;
}

declare global {
	interface Window {
		__NAIA_PENDING_SLIDES_PPTX__?: PendingSlidesPptxPayload;
	}
}

export const SLIDES_OPEN_PPTX_EVENT = "naia:slides-open-pptx";

const OFFICE_EXT_RE = /\.(hwp|hwpx|xlsx|docx|pptx)$/i;
const PPTX_EXT_RE = /\.pptx$/i;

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
	const [slidesMissing, setSlidesMissing] = useState(false);
	const [openingSlides, setOpeningSlides] = useState(false);
	const isPptx = PPTX_EXT_RE.test(path.trim());

	useEffect(() => {
		let active = true;
		setMarkdown(null);
		setFailed(false);
		setSlidesMissing(false);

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

	async function handleOpenInSlides(): Promise<void> {
		if (openingSlides) return;
		setOpeningSlides(true);
		setSlidesMissing(false);
		try {
			let slidesApp = appRegistry
				.list()
				.find(
					(app) =>
						app.id === "land.naia.slides" ||
						app.id.toLowerCase().includes("slides"),
				);
			if (
				isWebMode() &&
				(!slidesApp ||
					Boolean(slidesApp.htmlEntry) ||
					typeof slidesApp.center !== "function")
			) {
				slidesApp = ensureBuiltinSlidesAppRegistered();
			}
			if (!slidesApp) {
				setSlidesMissing(true);
				return;
			}
			const blob = await getWebWorkspaceFile(path);
			const bytes = await readBlobBytes(blob);
			const payload: PendingSlidesPptxPayload = { path, bytes };
			if (typeof window !== "undefined") {
				window.__NAIA_PENDING_SLIDES_PPTX__ = payload;
				window.dispatchEvent(
					new CustomEvent<PendingSlidesPptxPayload>(SLIDES_OPEN_PPTX_EVENT, {
						detail: payload,
					}),
				);
			}
			useAppStore.getState().setActiveApp(slidesApp.id);
		} catch (cause) {
			Logger.warn("WebWorkspace", "Could not open PPTX in slides app", {
				path,
				error: cause instanceof Error ? cause.message : "UnknownError",
			});
		} finally {
			setOpeningSlides(false);
		}
	}

	return (
		<div
			className="web-workspace-office-preview"
			data-testid="web-workspace-office-preview"
		>
			<div
				style={{
					display: "flex",
					alignItems: "center",
					justifyContent: "space-between",
					gap: 8,
					flexWrap: "wrap",
				}}
			>
				<p
					className="web-workspace-edit-hint web-workspace-office-badge"
					data-testid="web-workspace-office-badge"
					role="status"
				>
					{t("webExplorer.officePreviewBadge")}
				</p>
				{isPptx && (
					<button data-track-id="web.web-office-preview.web-office-open-in-slides"
						type="button"
						data-testid="web-office-open-in-slides"
						disabled={openingSlides}
						onClick={() => void handleOpenInSlides()}
						style={{
							padding: "4px 10px",
							borderRadius: 6,
							fontSize: controlFontSize(12),
							fontWeight: 600,
							cursor: openingSlides ? "wait" : "pointer",
						}}
					>
						{trUi("shellUi.openSlides")}
					</button>
				)}
			</div>
			{slidesMissing && (
				<p
					className="web-workspace-edit-hint"
					data-testid="web-office-slides-missing"
					role="alert"
				>
					{trUi("shellUi.installSlides")}
				</p>
			)}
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
