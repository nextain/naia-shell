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

export interface PendingRhwpFilePayload {
	path: string;
	name: string;
	mime: string;
	bytes: Uint8Array;
	targetAppId?: string;
}

declare global {
	interface Window {
		__NAIA_PENDING_SLIDES_PPTX__?: PendingSlidesPptxPayload;
		__NAIA_PENDING_RHWP_FILE__?: PendingRhwpFilePayload;
	}
}

export const SLIDES_OPEN_PPTX_EVENT = "naia:slides-open-pptx";
export const NAIA_WORD_APP_ID = "land.naia.word";
export const RHWP_APP_ID = "land.naia.office-rhwp";
export const RHWP_OPEN_FILE_EVENT = "naia:rhwp-open-file";
export const RHWP_MAX_FILE_BYTES = 26_214_400; // 25 MiB

const OFFICE_EXT_RE = /\.(hwp|hwpx|xlsx|docx|pptx)$/i;
const PPTX_EXT_RE = /\.pptx$/i;
const DOCX_EXT_RE = /\.docx$/i;
const HWP_EXT_RE = /\.(hwp|hwpx)$/i;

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
	const [rhwpError, setRhwpError] = useState<string | null>(null);
	const [openingRhwp, setOpeningRhwp] = useState(false);
	const isPptx = PPTX_EXT_RE.test(path.trim());
	const isDocx = DOCX_EXT_RE.test(path.trim());
	const isHwp = HWP_EXT_RE.test(path.trim());
	const installedApps = appRegistry.list();
	const hasNaiaWord = installedApps.some((app) => app.id === NAIA_WORD_APP_ID);
	const showWordButton = isDocx || (isHwp && hasNaiaWord);
	const showLegacyRhwpButton = isHwp && !hasNaiaWord;

	useEffect(() => {
		let active = true;
		setMarkdown(null);
		setFailed(false);
		setSlidesMissing(false);
		setRhwpError(null);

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

	async function handleOpenInRhwp(): Promise<void> {
		if (openingRhwp) return;
		setOpeningRhwp(true);
		setRhwpError(null);
		try {
			const apps = appRegistry.list();
			const wordApp = apps.find((app) => app.id === NAIA_WORD_APP_ID);
			const rhwpApp = isHwp
				? apps.find((app) => app.id === RHWP_APP_ID)
				: undefined;
			const targetApp = wordApp ?? rhwpApp;
			if (!targetApp) {
				Logger.debug("WebWorkspace", "word/rhwp app not installed", {
					path,
					isDocx,
				});
				setRhwpError(
					isDocx
						? trUi("shellUi.installNaiaWord")
						: trUi("shellUi.installRhwp"),
				);
				return;
			}
			const blob = await getWebWorkspaceFile(path);
			const bytes = await readBlobBytes(blob);
			if (bytes.byteLength === 0) {
				setRhwpError(trUi("shellUi.rhwpFileEmpty"));
				return;
			}
			if (bytes.byteLength > RHWP_MAX_FILE_BYTES) {
				setRhwpError(trUi("shellUi.rhwpFileTooLarge"));
				return;
			}
			const trimmed = path.trim();
			const defaultName = isDocx ? "document.docx" : "document.hwpx";
			const name = trimmed.split(/[/\\]/).pop() || defaultName;
			const fallbackMime = /\.docx$/i.test(name)
				? "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
				: /\.hwpx$/i.test(name)
					? "application/vnd.hancom.hwpx"
					: "application/x-hwp";
			const mime = blob.type || fallbackMime;
			const payload: PendingRhwpFilePayload = {
				path,
				name,
				mime,
				bytes,
				targetAppId: targetApp.id,
			};
			if (typeof window !== "undefined") {
				window.__NAIA_PENDING_RHWP_FILE__ = payload;
				window.dispatchEvent(
					new CustomEvent<PendingRhwpFilePayload>(RHWP_OPEN_FILE_EVENT, {
						detail: payload,
					}),
				);
			}
			Logger.debug("WebWorkspace", "Opening document in word/rhwp viewer", {
				path,
				name,
				targetAppId: targetApp.id,
				byteLength: bytes.byteLength,
			});
			useAppStore.getState().setActiveApp(targetApp.id);
		} catch (cause) {
			Logger.warn("WebWorkspace", "Could not open document in word/rhwp app", {
				path,
				error: cause instanceof Error ? cause.message : "UnknownError",
			});
			setRhwpError(trUi("shellUi.rhwpOpenFailed"));
		} finally {
			setOpeningRhwp(false);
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
				{showWordButton && (
					<button
						data-track-id="web.web-office-preview.web-office-open-in-word"
						type="button"
						data-testid="web-office-open-in-word"
						disabled={openingRhwp}
						onClick={() => void handleOpenInRhwp()}
						style={{
							padding: "4px 10px",
							borderRadius: 6,
							fontSize: controlFontSize(12),
							fontWeight: 600,
							cursor: openingRhwp ? "wait" : "pointer",
						}}
					>
						{trUi("shellUi.openInNaiaWord")}
					</button>
				)}
				{showLegacyRhwpButton && (
					<button
						data-track-id="web.web-office-preview.web-office-open-in-rhwp"
						type="button"
						data-testid="web-office-open-in-rhwp"
						disabled={openingRhwp}
						onClick={() => void handleOpenInRhwp()}
						style={{
							padding: "4px 10px",
							borderRadius: 6,
							fontSize: controlFontSize(12),
							fontWeight: 600,
							cursor: openingRhwp ? "wait" : "pointer",
						}}
					>
						{trUi("shellUi.openRhwp")}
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
			{rhwpError && (
				<p
					className="web-workspace-edit-hint"
					data-testid="web-office-rhwp-error"
					role="alert"
				>
					{rhwpError}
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
