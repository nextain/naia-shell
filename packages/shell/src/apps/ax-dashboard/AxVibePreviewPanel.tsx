import { type ChangeEvent, useEffect, useMemo, useRef, useState } from "react";
import { AX_VIBE_DIR, type AxDocEntry } from "./ax-store";
import { injectPreviewCsp } from "./preview-csp";
import {
	buildPreviewUrl,
	deletePreviewDoc,
	isTauriPreviewHost,
	onPreviewWorkerChange,
	putPreviewDocResult,
	shouldUseServiceWorkerPreview,
	type PreviewHandoffReason,
} from "./preview-sw";

interface AxVibePreviewPanelProps {
	files: AxDocEntry[];
	selectedPath: string | null;
	contentOwnerPath?: string | null;
	contentStatus?: "idle" | "loading" | "ready" | "missing" | "error";
	contentError?: string | null;
	content: string;
	dirty: boolean;
	onSelectFile: (path: string) => void;
	onContentChange: (value: string) => void;
	onSave: () => Promise<void>;
	onCreateHtml: (fileName: string) => Promise<void>;
	onUploadFile: (file: File) => Promise<void>;
	onDownloadFile: (path: string) => Promise<void>;
	onDeleteFile: (path: string) => Promise<void>;
	onRequestEditWithNaia: (path: string, content: string) => void;
}

function PreviewFrame({
	title,
	src,
	fallbackDoc,
	frameKey,
	sandbox,
	onLoad,
}: {
	title: string;
	src: string | null;
	fallbackDoc: string;
	frameKey?: string;
	sandbox: string;
	onLoad?: (event: React.SyntheticEvent<HTMLIFrameElement>) => void;
}) {
	if (src) {
		return (
			<iframe
				key={frameKey ?? src}
				title={title}
				src={src}
				sandbox={sandbox}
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
			sandbox="allow-scripts"
			className="ax-vibe-iframe"
			data-testid="ax-vibe-iframe"
		/>
	);
}

function handoffErrorMessage(reason: PreviewHandoffReason | null): string {
	switch (reason) {
		case "register-timeout":
			return "서비스 워커 등록을 확인하지 못했습니다";
		case "ack-timeout":
		case "ack-rejected":
		case "no-controller":
			return "서비스 워커에 문서를 전달하지 못했습니다";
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
	onSelectFile,
	onContentChange,
	onSave,
	onCreateHtml,
	onUploadFile,
	onDownloadFile,
	onDeleteFile,
	onRequestEditWithNaia,
}: AxVibePreviewPanelProps) {
	const [mode, setMode] = useState<"preview" | "code" | "split">("preview");
	const [creating, setCreating] = useState(false);
	const [newFileName, setNewFileName] = useState("");
	const fileInputRef = useRef<HTMLInputElement | null>(null);

	const isOwnerReady =
		selectedPath !== null &&
		(contentOwnerPath === undefined || contentOwnerPath === selectedPath) &&
		contentStatus === "ready";
	const canSave = dirty && isOwnerReady;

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
	const isHtml = selectedName.toLowerCase().endsWith(".html") ||
		selectedName.toLowerCase().endsWith(".htm") ||
		content.trimStart().startsWith("<");

	// Isolated preview document. A srcdoc/blob frame inherits the shell WEB_CSP,
	// so lesson inline scripts would stay blocked in the production web build.
	// In the web build the document is handed to the service worker, which serves
	// it as a normal same-origin subframe with its own isolating CSP response
	// header; sandbox="allow-scripts" without allow-same-origin keeps the frame
	// opaque so it cannot touch the parent frame. Dev/test builds (no shell CSP)
	// keep the blob URL path.
	const previewDoc = useMemo(
		() =>
			isHtml
				? content
				: `<pre style="font-family:monospace;padding:16px">${content.replaceAll("<", "&lt;")}</pre>`,
		[isHtml, content],
	);
	const fallbackDoc = useMemo(() => injectPreviewCsp(previewDoc), [previewDoc]);
	const useSwPreview =
		shouldUseServiceWorkerPreview() &&
		typeof crypto !== "undefined" &&
		typeof crypto.randomUUID === "function";
	// Desktop (Tauri) frame policy never allowed `blob:`, so it stays on the
	// `srcdoc` path with the injected document-local policy.
	const useBlobPreview =
		!isTauriPreviewHost() &&
		typeof URL !== "undefined" &&
		typeof URL.createObjectURL === "function";
	const previewToken = useMemo(
		() => (useSwPreview ? crypto.randomUUID() : "blob-fallback"),
		// eslint-disable-next-line react-hooks/exhaustive-deps
		[selectedPath],
	);
	const [swPreview, setSwPreview] = useState<{
		token: string;
		path: string;
		url: string;
		seq: number;
	} | null>(null);
	const swPreviewUrl =
		swPreview &&
		swPreview.token === previewToken &&
		swPreview.path === selectedPath
			? swPreview.url
			: null;
	const swPreviewSeq =
		swPreview &&
		swPreview.token === previewToken &&
		swPreview.path === selectedPath
			? swPreview.seq
			: 0;
	const [swState, setSwState] = useState<"idle" | "preparing" | "ready" | "failed">(
		"idle",
	);
	const [swFailure, setSwFailure] = useState<PreviewHandoffReason | null>(null);
	const [swAttempt, setSwAttempt] = useState(0);
	const swStateRef = useRef(swState);
	swStateRef.current = swState;
	const showSwError = useSwPreview && swState === "failed";
	const reopenPreview = () => {
		setSwFailure(null);
		setSwState("preparing");
		setSwAttempt((n) => n + 1);
	};
	useEffect(() => {
		if (
			!useSwPreview ||
			previewToken === "blob-fallback" ||
			!selectedPath ||
			!isOwnerReady
		) {
			setSwPreview(null);
			setSwState("idle");
			return;
		}
		let cancelled = false;
		setSwPreview((prev) =>
			prev && prev.token === previewToken && prev.path === selectedPath
				? prev
				: null,
		);
		setSwState("preparing");
		void (async () => {
			const result = await putPreviewDocResult(
				previewToken,
				injectPreviewCsp(previewDoc),
			);
			if (cancelled) return;
			if (result.ok) {
				setSwPreview((prev) => ({
					token: previewToken,
					path: selectedPath,
					url: buildPreviewUrl(import.meta.env.BASE_URL, previewToken),
					seq: (prev?.seq ?? 0) + 1,
				}));
				setSwState("ready");
			} else {
				setSwPreview(null);
				setSwFailure(result.reason);
				setSwState("failed");
			}
		})();
		return () => {
			cancelled = true;
		};
	}, [
		useSwPreview,
		previewToken,
		previewDoc,
		selectedPath,
		isOwnerReady,
		swAttempt,
	]);
	useEffect(() => {
		if (!useSwPreview) return;
		// The worker keeps documents in memory only: when it is replaced, the
		// new instance no longer serves the token, so hand the current document
		// over again instead of leaving the frame on a 404.
		return onPreviewWorkerChange(() => {
			setSwAttempt((n) => n + 1);
		});
	}, [useSwPreview]);
	const lastModeRef = useRef(mode);
	useEffect(() => {
		const returning = lastModeRef.current === "code" && mode !== "code";
		lastModeRef.current = mode;
		// Returning from the code editor mounts the frame URL again. The worker
		// may have been replaced while editing, so hand the current document
		// over again instead of navigating the possibly orphaned token URL.
		if (returning && useSwPreview && swStateRef.current !== "idle") {
			setSwAttempt((n) => n + 1);
		}
	}, [mode, useSwPreview]);
	useEffect(() => {
		if (previewToken === "blob-fallback") return;
		return () => {
			void deletePreviewDoc(previewToken);
		};
	}, [previewToken]);
	const swLoadRetriesRef = useRef(0);
	useEffect(() => {
		swLoadRetriesRef.current = 0;
	}, [previewToken, selectedPath]);
	const handleSwFrameLoad = (
		event: React.SyntheticEvent<HTMLIFrameElement>,
	) => {
		if (!useSwPreview || swStateRef.current !== "ready") return;
		try {
			const frameDoc = event.currentTarget.contentDocument;
			// A replaced worker answers the orphaned token with 404, which has
			// no lesson frame. Re-hand the document a bounded number of times.
			if (frameDoc && !frameDoc.getElementById("lesson")) {
				if (swLoadRetriesRef.current < 2) {
					swLoadRetriesRef.current += 1;
					setSwAttempt((n) => n + 1);
				} else {
					setSwFailure("ack-timeout");
					setSwState("failed");
				}
			}
		} catch {
			// Cross-origin load: nothing observable, keep the frame.
		}
	};
	const previewUrl = useMemo(() => {
		if (!useBlobPreview || !isOwnerReady) {
			return null;
		}
		const blob = new Blob([injectPreviewCsp(previewDoc)], {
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

	return (
		<div className="ax-split" data-testid="ax-vibe-panel">
			<aside className="ax-sidebar">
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
							<strong>웹페이지로 만들기</strong>를 누르거나 새 HTML을 만들어보세요.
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

			<section className="ax-main">
				{selectedPath ? (
					<>
						<div className="ax-main__toolbar">
							<div>
								<strong>{selectedName}</strong>{" "}
								<span className="ax-pill">{selectedPath}</span>
							</div>

							<div className="ax-dashboard__actions">
								<button
									type="button"
									className={`ax-btn${mode === "preview" ? " ax-btn--primary" : ""}`}
									onClick={() => setMode("preview")}
								>
									미리보기
								</button>
								<button
									type="button"
									className={`ax-btn${mode === "code" ? " ax-btn--primary" : ""}`}
									onClick={() => setMode("code")}
								>
									코드 편집
								</button>
								<button
									type="button"
									className={`ax-btn${mode === "split" ? " ax-btn--primary" : ""}`}
									onClick={() => setMode("split")}
								>
									분할
								</button>
								<button
									type="button"
									className="ax-btn ax-btn--primary"
									disabled={!canSave}
									onClick={() => void onSave()}
								>
									{canSave ? "저장 *" : "저장됨"}
								</button>
								<button
									type="button"
									className="ax-btn"
									onClick={() => onRequestEditWithNaia(selectedPath, content)}
								>
									이 파일 수정 요청
								</button>
								<button
									type="button"
									className="ax-btn"
									data-testid="ax-vibe-download-btn"
									onClick={() => void onDownloadFile(selectedPath)}
								>
									⬇ 다운로드
								</button>
								<button
									type="button"
									className="ax-btn ax-btn--danger"
									onClick={() => void onDeleteFile(selectedPath)}
								>
									삭제
								</button>
							</div>
						</div>

						<div className="ax-main__content">
							{contentStatus === "missing" || contentStatus === "error" ? (
								<div className="ax-empty" data-testid="ax-vibe-load-error">
									{contentError || "파일을 불러올 수 없습니다."}
								</div>
							) : mode === "code" ? (
								<textarea
									className="ax-editor-textarea"
									aria-label="웹 미리보기 코드 편집기"
									placeholder={
										!isOwnerReady ? "파일을 불러오는 중..." : undefined
									}
									value={isOwnerReady ? content : ""}
									onChange={(e) => onContentChange(e.target.value)}
								/>
							) : showSwError ? (
								<div className="ax-empty" data-testid="ax-preview-error">
									미리보기를 열 수 없습니다: {handoffErrorMessage(swFailure)}.
									<button
										type="button"
										className="ax-btn ax-btn--primary"
										onClick={reopenPreview}
									>
										다시 열기
									</button>
								</div>
							) : mode === "split" ? (
								<div className="ax-vibe-split">
									<textarea
										className="ax-editor-textarea"
										aria-label="웹 미리보기 코드 편집기"
										placeholder={
											!isOwnerReady ? "파일을 불러오는 중..." : undefined
										}
										value={isOwnerReady ? content : ""}
										onChange={(e) => onContentChange(e.target.value)}
									/>
									{!isOwnerReady || (useSwPreview && !swPreviewUrl) ? (
										<div className="ax-empty" data-testid="ax-vibe-loading">
											미리보기를 불러오는 중...
										</div>
									) : (
										<PreviewFrame
											title={`미리보기: ${selectedName}`}
											src={swPreviewUrl ?? previewUrl}
											fallbackDoc={fallbackDoc}
											frameKey={
												swPreviewUrl
													? `${previewToken}-${swPreviewSeq}`
													: undefined
											}
											sandbox={
												swPreviewUrl
													? "allow-scripts allow-same-origin"
													: "allow-scripts"
											}
											onLoad={
												swPreviewUrl ? handleSwFrameLoad : undefined
											}
										/>
									)}
								</div>
							) : !isOwnerReady || (useSwPreview && !swPreviewUrl) ? (
								<div className="ax-empty" data-testid="ax-vibe-loading">
									미리보기를 불러오는 중...
								</div>
							) : (
								<PreviewFrame
									title={`미리보기: ${selectedName}`}
									src={swPreviewUrl ?? previewUrl}
									fallbackDoc={fallbackDoc}
									frameKey={
										swPreviewUrl ? `${previewToken}-${swPreviewSeq}` : undefined
									}
									sandbox={
										swPreviewUrl
											? "allow-scripts allow-same-origin"
											: "allow-scripts"
									}
									onLoad={swPreviewUrl ? handleSwFrameLoad : undefined}
								/>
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
