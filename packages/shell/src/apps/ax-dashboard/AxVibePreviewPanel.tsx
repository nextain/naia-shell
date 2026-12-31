import { ShellIcon } from "../../components/ShellIcon";
import { type ChangeEvent, useEffect, useMemo, useRef, useState } from "react";
import { t } from "../../lib/i18n";
import { getWebBasePath, isWebMode } from "../../lib/web-runtime/web-assets";
import { isKioskDemo } from "../../lib/kiosk-demo/flag";
import { AxVibeCodeEditor } from "./AxVibeCodeEditor";
import { AX_VIBE_DIR, type AxDocEntry, isBinaryAxFileName } from "./ax-store";
import { formatCode, isFormattableFile } from "./code-formatter";
import { preparePreviewHtml } from "./preview-csp";
import {
	buildPreviewUrl,
	deletePreviewDoc,
	isTauriPreviewHost,
	isWebPreviewMode,
	onPreviewWorkerChange,
	putPreviewDocResult,
	shouldUseServiceWorkerPreview,
	type PreviewHandoffReason,
} from "./preview-sw";

const MAX_SW_LOAD_RETRIES = 2;
const SW_FRAME_LOAD_TIMEOUT_MS = 10_000;

type PreviewFailureReason =
	| PreviewHandoffReason
	| "no-service-worker"
	| "no-uuid"
	| "frame-load-timeout"
	| "frame-unreadable"
	| "frame-missing-lesson";

type SwPreviewState = "idle" | "preparing" | "loading-frame" | "ready" | "failed";

interface AxVibePreviewPanelProps {
	files: AxDocEntry[];
	selectedPath: string | null;
	contentOwnerPath?: string | null;
	contentStatus?: "idle" | "loading" | "ready" | "missing" | "error";
	contentError?: string | null;
	content: string;
	dirty: boolean;
	hideSidebar?: boolean;
	onReload?: () => void | Promise<void>;
	onSelectFile: (path: string) => void;
	onContentChange: (value: string) => void;
	onSave: () => Promise<void>;
	onCreateHtml: (fileName: string) => Promise<void>;
	onUploadFile: (file: File) => Promise<void>;
	onDownloadFile: (path: string) => Promise<void>;
	onDeleteFile: (path: string) => Promise<void>;
	onRequestEditWithNaia: (path: string, content: string) => void;
	onPublishPage?: (path: string) => void;
}

function PreviewFrame({
	title,
	src,
	fallbackDoc,
	frameKey,
	sandbox,
	previewState,
	hidden,
	onLoad,
}: {
	title: string;
	src: string | null;
	fallbackDoc: string;
	frameKey?: string;
	sandbox: string;
	previewState?: SwPreviewState;
	hidden?: boolean;
	onLoad?: (event: React.SyntheticEvent<HTMLIFrameElement>) => void;
}) {
	if (src) {
		return (
			<iframe
				key={frameKey ?? src}
				title={title}
				src={src}
				sandbox={sandbox}
				referrerPolicy="origin"
				hidden={hidden}
				data-preview-state={previewState}
				onLoad={onLoad}
				className="ax-vibe-iframe"
				data-testid="ax-vibe-iframe"
			/>
		);
	}
	return (
		<iframe
			title={title}
			srcDoc={fallbackDoc}
			sandbox="allow-scripts allow-forms allow-popups"
			referrerPolicy="origin"
			className="ax-vibe-iframe"
			data-testid="ax-vibe-iframe"
		/>
	);
}

function handoffErrorMessage(reason: PreviewFailureReason | null): string {
	switch (reason) {
		case "no-service-worker":
			return "이 브라우저 환경에서는 서비스 워커를 사용할 수 없습니다";
		case "no-uuid":
			return "이 브라우저 환경에서는 미리보기 토큰을 생성할 수 없습니다";
		case "register-timeout":
			return "서비스 워커 등록을 확인하지 못했습니다";
		case "ack-timeout":
		case "ack-rejected":
		case "no-controller":
			return "서비스 워커에 문서를 전달하지 못했습니다";
		case "frame-load-timeout":
			return "미리보기 프레임 로드가 시간 내에 완료되지 않았습니다";
		case "frame-unreadable":
			return "미리보기 문서를 판독할 수 없습니다";
		case "frame-missing-lesson":
			return "미리보기 문서를 불러오지 못했습니다";
		case "bad-token":
			return "미리보기 주소를 만들지 못했습니다";
		default:
			return "미리보기를 준비하지 못했습니다";
	}
}

export function AxVibePreviewPanel({
	files,
	selectedPath,
	contentOwnerPath,
	contentStatus = "ready",
	contentError = null,
	content,
	dirty,
	hideSidebar = false,
	onReload,
	onSelectFile,
	onContentChange,
	onSave,
	onCreateHtml,
	onUploadFile,
	onDownloadFile,
	onDeleteFile,
	onRequestEditWithNaia,
	onPublishPage,
}: AxVibePreviewPanelProps) {
	const [mode, setMode] = useState<"preview" | "code" | "split">("preview");
	const [creating, setCreating] = useState(false);
	const [newFileName, setNewFileName] = useState("");
	const [isFullscreen, setIsFullscreen] = useState(false);
	const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
	const [viewportMode, setViewportMode] = useState<"pc" | "mobile">("pc");
	const fileInputRef = useRef<HTMLInputElement | null>(null);

	useEffect(() => {
		if (!isFullscreen) return;
		const onKeyDown = (e: KeyboardEvent) => {
			if (e.key === "Escape") setIsFullscreen(false);
		};
		window.addEventListener("keydown", onKeyDown);
		return () => window.removeEventListener("keydown", onKeyDown);
	}, [isFullscreen]);

	const isOwnerReady =
		selectedPath !== null &&
		(contentOwnerPath === undefined || contentOwnerPath === selectedPath) &&
		contentStatus === "ready";
	const canSave = dirty && isOwnerReady;
	const firedPreviewForRef = useRef<string | null>(null);

	useEffect(() => {
		if (!isOwnerReady || selectedPath === null) return;
		if (!isWebMode() || isKioskDemo()) return;
		if (firedPreviewForRef.current === selectedPath) return;
		firedPreviewForRef.current = selectedPath;
		void import("../../lib/telemetry/funnel-telemetry")
			.then(({ markFirstInSession, trackFunnelEvent }) =>
				trackFunnelEvent(
					"funnel_preview_opened",
					{
						artifact_kind: "html",
						is_first_in_session: markFirstInSession(
							"naia_funnel_preview_opened_v1",
						),
					},
					{},
				),
			)
			.catch(() => {});
	}, [isOwnerReady, selectedPath]);

	async function handleCreateSubmit(e: React.FormEvent) {
		e.preventDefault();
		const trimmed = newFileName.trim();
		if (!trimmed) return;
		const finalName = trimmed.includes(".") ? trimmed : `${trimmed}.html`;
		await onCreateHtml(finalName);
		setNewFileName("");
		setCreating(false);
	}

	async function handleUploadChange(e: ChangeEvent<HTMLInputElement>) {
		const list = e.target.files;
		if (!list || list.length === 0) return;
		for (const file of Array.from(list)) {
			await onUploadFile(file);
		}
		e.target.value = "";
	}

	const selectedName = selectedPath?.split("/").pop() ?? "";
	const readOnly = isBinaryAxFileName(selectedName);
	const canFormat =
		!readOnly &&
		isOwnerReady &&
		(mode === "code" || mode === "split") &&
		isFormattableFile(selectedName);

	function handleFormatCode() {
		if (!selectedPath || !canFormat) return;
		const { formatted, changed } = formatCode(content, selectedPath);
		if (changed) {
			onContentChange(formatted);
		}
	}

	const isHtml =
		selectedName.toLowerCase().endsWith(".html") ||
		selectedName.toLowerCase().endsWith(".htm") ||
		content.trimStart().startsWith("<");

	// Isolated preview document. A srcdoc/blob frame inherits the shell WEB_CSP,
	// so lesson inline scripts would stay blocked in the production web build.
	// In the web build the document is handed to the service worker, which serves
	// it as a normal same-origin subframe with its own isolating CSP response
	// header; sandbox="allow-scripts allow-forms allow-popups" without
	// allow-same-origin keeps the frame opaque so it cannot touch the parent
	// frame. Dev/test builds (no shell CSP)
	// keep the blob URL path.
	const previewDoc = useMemo(
		() =>
			isHtml
				? content
				: `<pre style="font-family:monospace;padding:16px">${content.replaceAll("<", "&lt;")}</pre>`,
		[isHtml, content],
	);
	const fallbackDoc = useMemo(() => preparePreviewHtml(previewDoc), [previewDoc]);
	const hasSwApi = shouldUseServiceWorkerPreview();
	const isWebPreview = isWebPreviewMode() || hasSwApi;
	const hasUuidApi =
		typeof crypto !== "undefined" && typeof crypto.randomUUID === "function";
	const swUnsupportedReason: PreviewFailureReason | null = !isWebPreview
		? null
		: !hasSwApi
			? "no-service-worker"
			: !hasUuidApi
				? "no-uuid"
				: null;
	const useSwPreview = isWebPreview && swUnsupportedReason === null;
	// Desktop (Tauri) frame policy never allowed `blob:`, and web builds never
	// fall back to `blob:`/`srcdoc` (shell WEB_CSP blocks lesson inline scripts).
	const useBlobPreview =
		!isWebPreview &&
		!isTauriPreviewHost() &&
		typeof URL !== "undefined" &&
		typeof URL.createObjectURL === "function";
	const previewToken = useMemo(
		() => (useSwPreview ? crypto.randomUUID() : "blob-fallback"),
		// eslint-disable-next-line react-hooks/exhaustive-deps
		[selectedPath, useSwPreview],
	);
	const [swPreview, setSwPreview] = useState<{
		token: string;
		path: string;
		url: string;
		seq: number;
		requestId: number;
	} | null>(null);
	const swPreviewMatches =
		swPreview !== null &&
		swPreview.token === previewToken &&
		swPreview.path === selectedPath;
	const swPreviewUrl = swPreviewMatches ? swPreview.url : null;
	const swPreviewSeq = swPreviewMatches ? swPreview.seq : 0;
	const swFrameRequestId = swPreviewMatches ? swPreview.requestId : 0;
	const [swState, setSwState] = useState<SwPreviewState>("idle");
	const [swFailure, setSwFailure] = useState<PreviewFailureReason | null>(null);
	const [swAttempt, setSwAttempt] = useState(0);
	const swStateRef = useRef<SwPreviewState>(swState);
	swStateRef.current = swState;
	const swActiveRequestIdRef = useRef(0);
	const swLoadRetriesRef = useRef(0);
	const swLoadTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
	const clearSwLoadTimer = () => {
		if (swLoadTimerRef.current !== null) {
			clearTimeout(swLoadTimerRef.current);
			swLoadTimerRef.current = null;
		}
	};
	const triggerSwFrameFailure = (reason: PreviewFailureReason) => {
		clearSwLoadTimer();
		if (swLoadRetriesRef.current < MAX_SW_LOAD_RETRIES) {
			swLoadRetriesRef.current += 1;
			setSwPreview(null);
			setSwAttempt((n) => n + 1);
		} else {
			setSwPreview(null);
			setSwFailure(reason);
			setSwState("failed");
		}
	};
	const reopenPreview = () => {
		clearSwLoadTimer();
		swLoadRetriesRef.current = 0;
		setSwFailure(null);
		setSwPreview(null);
		setSwState("preparing");
		setSwAttempt((n) => n + 1);
	};
	const isPreviewVisible = mode !== "code";
	useEffect(() => {
		swLoadRetriesRef.current = 0;
	}, [previewToken, selectedPath, previewDoc, isOwnerReady, isPreviewVisible]);
	useEffect(() => {
		const reqId = ++swActiveRequestIdRef.current;
		clearSwLoadTimer();
		setSwPreview(null);
		if (
			!useSwPreview ||
			previewToken === "blob-fallback" ||
			!selectedPath ||
			!isOwnerReady ||
			!isPreviewVisible
		) {
			setSwState("idle");
			return () => {
				clearSwLoadTimer();
			};
		}
		let cancelled = false;
		setSwFailure(null);
		setSwState("preparing");
		void (async () => {
			const result = await putPreviewDocResult(
				previewToken,
				preparePreviewHtml(previewDoc),
			);
			if (cancelled || reqId !== swActiveRequestIdRef.current) return;
			if (result.ok) {
				setSwPreview((prev) => ({
					token: previewToken,
					path: selectedPath,
					url: buildPreviewUrl(getWebBasePath(), previewToken),
					seq: (prev?.seq ?? 0) + 1,
					requestId: reqId,
				}));
				setSwState("loading-frame");
				swLoadTimerRef.current = setTimeout(() => {
					if (
						reqId !== swActiveRequestIdRef.current ||
						swStateRef.current !== "loading-frame"
					) {
						return;
					}
					triggerSwFrameFailure("frame-load-timeout");
				}, SW_FRAME_LOAD_TIMEOUT_MS);
			} else {
				setSwPreview(null);
				setSwFailure(result.reason);
				setSwState("failed");
			}
		})();
		return () => {
			cancelled = true;
			clearSwLoadTimer();
		};
	}, [
		useSwPreview,
		previewToken,
		previewDoc,
		selectedPath,
		isOwnerReady,
		swAttempt,
		isPreviewVisible,
	]);
	useEffect(() => {
		if (!useSwPreview) return;
		// The worker keeps documents in memory only: when it is replaced, the
		// new instance no longer serves the token, so hand the current document
		// over again instead of leaving the frame on a 404.
		return onPreviewWorkerChange(() => {
			swLoadRetriesRef.current = 0;
			setSwAttempt((n) => n + 1);
		});
	}, [useSwPreview]);
	useEffect(() => {
		if (previewToken === "blob-fallback") return;
		return () => {
			void deletePreviewDoc(previewToken);
		};
	}, [previewToken]);
	const handleSwFrameLoad = (
		frameRequestId: number,
		event: React.SyntheticEvent<HTMLIFrameElement>,
	) => {
		if (!useSwPreview || frameRequestId !== swActiveRequestIdRef.current) {
			return;
		}
		if (
			swStateRef.current !== "loading-frame" &&
			swStateRef.current !== "ready"
		) {
			return;
		}
		clearSwLoadTimer();
		let frameDoc: Document | null = null;
		let unreadable = false;
		try {
			frameDoc = event.currentTarget.contentDocument;
			if (!frameDoc) unreadable = true;
		} catch {
			unreadable = true;
		}
		if (unreadable || !frameDoc) {
			triggerSwFrameFailure("frame-unreadable");
			return;
		}
		// A replaced worker answers the orphaned token with 404, which has
		// no lesson frame. Re-hand the document a bounded number of times.
		if (!frameDoc.getElementById("lesson")) {
			triggerSwFrameFailure("frame-missing-lesson");
			return;
		}
		swLoadRetriesRef.current = 0;
		setSwFailure(null);
		setSwState("ready");
	};
	const previewUrl = useMemo(() => {
		if (!useBlobPreview || !isOwnerReady) {
			return null;
		}
		const blob = new Blob([preparePreviewHtml(previewDoc)], {
			type: "text/html",
		});
		return URL.createObjectURL(blob);
	}, [previewDoc, useBlobPreview, isOwnerReady]);
	useEffect(
		() => () => {
			if (previewUrl && typeof URL.revokeObjectURL === "function") {
				URL.revokeObjectURL(previewUrl);
			}
		},
		[previewUrl],
	);

	const renderPreviewPane = () => {
		if (!isOwnerReady) {
			return (
				<div className="ax-empty" data-testid="ax-vibe-loading">
					미리보기를 불러오는 중...
				</div>
			);
		}
		if (isWebPreview) {
			if (swUnsupportedReason !== null) {
				return (
					<div
						className="ax-empty"
						data-testid="ax-preview-error"
						data-preview-state="unsupported"
					>
						미리보기를 열 수 없습니다: {handoffErrorMessage(swUnsupportedReason)}.
					</div>
				);
			}
			if (swState === "failed") {
				return (
					<div
						className="ax-empty"
						data-testid="ax-preview-error"
						data-preview-state="failed"
					>
						미리보기를 열 수 없습니다: {handoffErrorMessage(swFailure)}.
						<button
							type="button"
							className="ax-btn ax-btn--primary"
							onClick={reopenPreview}
						>
							다시 열기
						</button>
					</div>
				);
			}
			if (
				(swState === "loading-frame" || swState === "ready") &&
				swPreviewUrl
			) {
				return (
					<div style={{ height: "100%", minHeight: 0 }}>
						{swState === "loading-frame" && (
							<div className="ax-empty" data-testid="ax-preview-loading">
								미리보기를 불러오는 중입니다…
							</div>
						)}
						<PreviewFrame
							title={`미리보기: ${selectedName}`}
							src={swPreviewUrl}
							fallbackDoc={fallbackDoc}
							frameKey={`${previewToken}-${swPreviewSeq}`}
							sandbox="allow-scripts allow-same-origin allow-forms allow-popups"
							previewState={swState}
							hidden={swState !== "ready"}
							onLoad={(event) => handleSwFrameLoad(swFrameRequestId, event)}
						/>
					</div>
				);
			}
			return (
				<div className="ax-empty" data-testid="ax-preview-loading">
					미리보기를 준비하는 중입니다…
				</div>
			);
		}
		return (
			<PreviewFrame
				title={`미리보기: ${selectedName}`}
				src={previewUrl}
				fallbackDoc={fallbackDoc}
				sandbox="allow-scripts allow-forms allow-popups"
			/>
		);
	};

	return (
		<div
			className={`ax-split${isFullscreen ? " ax-vibe-fullscreen" : ""}`}
			data-testid="ax-vibe-panel"
			data-fullscreen={isFullscreen ? "true" : "false"}
			style={
				isFullscreen
					? { position: "fixed", inset: 0, zIndex: 90, background: "var(--bg-primary, #11131a)" }
					: undefined
			}
		>
			{!hideSidebar && (
			<aside
				className={`ax-sidebar${sidebarCollapsed ? " ax-sidebar--collapsed" : ""}`}
				data-collapsed={sidebarCollapsed ? "true" : "false"}
				style={sidebarCollapsed ? { display: "none" } : undefined}
			>
				<div className="ax-sidebar__controls">
					<div className="ax-sidebar__row">
						<button
							type="button"
							className="ax-btn ax-btn--primary"
							style={{ flex: 1 }}
							onClick={() => fileInputRef.current?.click()}
						>
							⬆ 파일 업로드
						</button>
						<button
							type="button"
							className="ax-btn"
							onClick={() => setCreating((v) => !v)}
						>
							+ 새 HTML
						</button>
					</div>
					<input
						ref={fileInputRef}
						type="file"
						className="ax-hidden-input"
						multiple
						onChange={(e) => void handleUploadChange(e)}
					/>
					{creating && (
						<form onSubmit={handleCreateSubmit} className="ax-sidebar__row">
							<input
								className="ax-input"
								placeholder="파일명 (예: todo.html)"
								value={newFileName}
								onChange={(e) => setNewFileName(e.target.value)}
							/>
							<button type="submit" className="ax-btn ax-btn--primary">
								생성
							</button>
						</form>
					)}
				</div>

				<div className="ax-sidebar__list">
					{files.length === 0 ? (
						<div className="ax-empty">
							<code>{AX_VIBE_DIR}/</code>에 파일이 없습니다. 문서 탭에서{" "}
							<strong>웹페이지로 만들기</strong>를 누르거나 새 HTML을
							만들어보세요.
						</div>
					) : (
						files.map((file) => (
							<button
								key={file.path}
								type="button"
								className={`ax-file-item${selectedPath === file.path ? " ax-file-item--active" : ""}`}
								data-testid={`ax-vibe-item-${file.name}`}
								onClick={() => onSelectFile(file.path)}
							>
								<span className="ax-file-item__name">{file.name}</span>
								<span className="ax-file-item__meta">{file.size} bytes</span>
							</button>
						))
					)}
				</div>
			</aside>
			)}

			<section className="ax-main">
				{selectedPath ? (
					<>
						<div className="ax-main__toolbar">
							<div>
								<strong>{selectedName}</strong>{" "}
								<span className="ax-pill">{selectedPath}</span>
								{readOnly && <span className="ax-pill">읽기 전용</span>}
							</div>

							<div className="ax-dashboard__actions ax-vibe-tools">
								{!hideSidebar && (
								<button
									type="button"
									className="ax-btn"
									data-testid="ax-vibe-sidebar-toggle"
									aria-expanded={!sidebarCollapsed}
									onClick={() => setSidebarCollapsed((v) => !v)}
									aria-label={t(sidebarCollapsed ? "shellUi.expandSide" : "shellUi.collapseSide")}
									title={t(sidebarCollapsed ? "shellUi.expandSide" : "shellUi.collapseSide")}
								>
									<ShellIcon name="panelLeft" />
								</button>
								)}
								{!readOnly && (
									<>
									<button
										type="button"
										className={`ax-btn${mode === "preview" ? " ax-btn--primary" : ""}`}
										onClick={() => setMode("preview")}
										aria-label={t("g1b.editorPreview")}
										title={t("g1b.editorPreview")}
										aria-pressed={mode === "preview"}
									>
										<ShellIcon name="preview" />
									</button>
									<button
										type="button"
										className={`ax-btn${mode === "code" ? " ax-btn--primary" : ""}`}
										onClick={() => setMode("code")}
										aria-label={t("shellUi.codeEdit")}
										title={t("shellUi.codeEdit")}
										aria-pressed={mode === "code"}
									>
										<ShellIcon name="code" />
									</button>
									<button
										type="button"
										className={`ax-btn${mode === "split" ? " ax-btn--primary" : ""}`}
										onClick={() => setMode("split")}
										aria-label={t("shellUi.splitView")}
										title={t("shellUi.splitView")}
										aria-pressed={mode === "split"}
									>
										<ShellIcon name="split" />
									</button>
									<button
										type="button"
										className="ax-btn"
										data-testid="ax-vibe-format-btn"
										title={t("shellUi.formatCode") + " (Shift+Alt+F)"}
										disabled={!canFormat}
										onClick={handleFormatCode}
										aria-label={t("shellUi.formatCode")}
									>
										<ShellIcon name="format" />
									</button>
									<button
										type="button"
										className="ax-btn ax-btn--primary"
										disabled={!canSave}
										onClick={() => void onSave()}
										aria-label={canSave ? t("clock.save") + " *" : t("shellUi.savedFile")}
										title={canSave ? t("clock.save") + " *" : t("shellUi.savedFile")}
									>
										<ShellIcon name={canSave ? "save" : "check"} />
									</button>
									<button
										type="button"
										className="ax-btn"
										onClick={() => onRequestEditWithNaia(selectedPath, content)}
										aria-label={t("shellUi.editRequest")}
										title={t("shellUi.editRequest")}
									>
										<ShellIcon name="chat" />
									</button>
									{onPublishPage && (
										<button
											type="button"
											className="ax-btn"
											data-testid="ax-vibe-publish-page"
											onClick={() => onPublishPage(selectedPath)}
											aria-label={t("shellUi.publishPage")}
											title={t("shellUi.publishPage")}
										>
											<ShellIcon name="globe" />
										</button>
									)}
									</>
								)}
								<button
									type="button"
									className="ax-btn"
									data-testid="ax-vibe-download-btn"
									onClick={() => void onDownloadFile(selectedPath)}
									aria-label={t("webExplorer.download")}
									title={t("webExplorer.download")}
								>
									<ShellIcon name="download" />
								</button>
								<button
									type="button"
									className="ax-btn ax-btn--danger"
									onClick={() => void onDeleteFile(selectedPath)}
									aria-label={t("shellUi.remove")}
									title={t("shellUi.remove")}
								>
									<ShellIcon name="trash" />
								</button>
								{onReload && (
								<button
									type="button"
									className="ax-btn"
									data-testid="ax-vibe-reload-btn"
									onClick={() => void onReload()}
									aria-label={t("progress.refresh")}
									title={t("progress.refresh")}
								>
									<ShellIcon name="rotate" />
								</button>
								)}
								<button
									type="button"
									className={`ax-btn${viewportMode === "mobile" ? " ax-btn--primary" : ""}`}
									data-testid="ax-vibe-viewport-toggle"
									aria-pressed={viewportMode === "mobile"}
									onClick={() =>
										setViewportMode((v) => (v === "mobile" ? "pc" : "mobile"))
									}
									aria-label={viewportMode === "mobile" ? t("shellUi.pcView") : t("shellUi.mobileView") + " (390px)"}
									title={viewportMode === "mobile" ? t("shellUi.pcView") : t("shellUi.mobileView") + " (390px)"}
								>
									<ShellIcon name={viewportMode === "mobile" ? "desktop" : "phone"} />
								</button>
								<button
									type="button"
									className={`ax-btn${isFullscreen ? " ax-btn--primary ax-vibe-fullscreen-toggle--active" : ""}`}
									data-testid="ax-vibe-fullscreen-toggle"
									aria-pressed={isFullscreen}
									onClick={() => setIsFullscreen((v) => !v)}
									aria-label={isFullscreen ? t("shellUi.exitScreen") + " (Esc)" : t("slides.fullscreen")}
									title={isFullscreen ? t("shellUi.exitScreen") + " (Esc)" : t("slides.fullscreen")}
								>
									<ShellIcon name={isFullscreen ? "compress" : "expand"} />
								</button>
							</div>
						</div>

						<div className="ax-main__content">
							{readOnly ? (
								<p>다운로드로 바이너리 원본을 받을 수 있습니다.</p>
							) : contentStatus === "missing" || contentStatus === "error" ? (
								<div className="ax-empty" data-testid="ax-vibe-load-error">
									{contentError || "파일을 불러올 수 없습니다."}
								</div>
							) : mode === "code" ? (
								<AxVibeCodeEditor
									filePath={selectedPath}
									value={isOwnerReady ? content : ""}
									placeholder={
										!isOwnerReady ? "파일을 불러오는 중..." : undefined
									}
									readOnly={!isOwnerReady}
									onChange={onContentChange}
									onFormat={handleFormatCode}
									onSave={() => {
										if (canSave) void onSave();
									}}
								/>
							) : mode === "split" ? (
								<div className="ax-vibe-split">
									<AxVibeCodeEditor
										filePath={selectedPath}
										value={isOwnerReady ? content : ""}
										placeholder={
											!isOwnerReady ? "파일을 불러오는 중..." : undefined
										}
										readOnly={!isOwnerReady}
										onChange={onContentChange}
										onFormat={handleFormatCode}
										onSave={() => {
											if (canSave) void onSave();
										}}
									/>
									<div
										className={`ax-vibe-preview-viewport${viewportMode === "mobile" ? " ax-vibe-preview-viewport--mobile" : ""}`}
										data-testid="ax-vibe-preview-viewport"
										data-viewport={viewportMode}
									>
										{renderPreviewPane()}
									</div>
								</div>
							) : (
								<div
									className={`ax-vibe-preview-viewport${viewportMode === "mobile" ? " ax-vibe-preview-viewport--mobile" : ""}`}
									data-testid="ax-vibe-preview-viewport"
									data-viewport={viewportMode}
								>
									{renderPreviewPane()}
								</div>
							)}
						</div>
					</>
				) : (
					<div className="ax-empty">
						좌측에서 HTML/웹 파일을 선택하거나 새 HTML 페이지를 만드세요.
					</div>
				)}
			</section>
		</div>
	);
}
