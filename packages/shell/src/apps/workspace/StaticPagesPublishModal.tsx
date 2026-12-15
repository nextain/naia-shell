import { useCallback, useEffect, useState } from "react";
import { isKioskDemo } from "../../lib/kiosk-demo/flag";
import { isWebMode } from "../../lib/web-runtime/web-assets";
import {
	type StaticPageItem,
	type StaticPagesApiOptions,
	type StaticPagesListResponse,
	type StaticPageVisibility,
	deleteStaticPage,
	deployStaticPage,
	encodeBytesToBase64,
	listStaticPages,
	suggestPageSlug,
	updateStaticPage,
} from "./staticPagesApi";

export interface StaticPagesDeploySourceFile {
	path: string;
	bytes: Uint8Array;
}

export interface StaticPagesPublishModalProps {
	open: boolean;
	onClose: () => void;
	initialSourcePath?: string;
	/** When true, `initialSourcePath` names a folder to deploy (not a file). */
	initialSourceIsDir?: boolean;
	readDeployFiles: (
		sourcePath: string,
	) => Promise<StaticPagesDeploySourceFile[]>;
	gatewayUrl?: string;
	apiKey?: string;
	fetchImpl?: typeof fetch;
}

function formatBytes(bytes: number): string {
	if (bytes < 1024) return `${bytes} B`;
	if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
	return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function getShareUrl(item: StaticPageItem): string {
	return item.visibility === "public" ? item.public_url : item.private_url;
}

async function copyTextToClipboard(text: string): Promise<boolean> {
	try {
		if (
			typeof navigator !== "undefined" &&
			navigator.clipboard &&
			typeof navigator.clipboard.writeText === "function"
		) {
			await navigator.clipboard.writeText(text);
			return true;
		}
	} catch {
		// ignore clipboard error
	}
	return false;
}

export function StaticPagesPublishModal({
	open,
	onClose,
	initialSourcePath,
	initialSourceIsDir = false,
	readDeployFiles,
	gatewayUrl,
	apiKey,
	fetchImpl,
}: StaticPagesPublishModalProps) {
	const rawInitialSource = (initialSourcePath ?? "").trim();
	const normalizedInitialSource = rawInitialSource.replace(/\/+$/, "");
	const hasParentFolder = normalizedInitialSource.includes("/");
	const parentFolderPath = hasParentFolder
		? normalizedInitialSource.slice(0, normalizedInitialSource.lastIndexOf("/"))
		: normalizedInitialSource;
	// A folder source deploys the folder itself, not its parent folder.
	const folderTargetPath = initialSourceIsDir
		? normalizedInitialSource
		: parentFolderPath;
	const [pageSlug, setPageSlug] = useState(() =>
		suggestPageSlug(initialSourcePath ?? ""),
	);
	const [title, setTitle] = useState("");
	const [deployScope, setDeployScope] = useState<"file" | "folder">(
		initialSourceIsDir ? "folder" : "file",
	);
	const [visibility, setVisibility] =
		useState<StaticPageVisibility>("private");
	const [listData, setListData] = useState<StaticPagesListResponse | null>(
		null,
	);
	const [loadingList, setLoadingList] = useState(false);
	const [deploying, setDeploying] = useState(false);
	const [busySlug, setBusySlug] = useState<string | null>(null);
	const [errorMessage, setErrorMessage] = useState<string | null>(null);
	const [deployedPage, setDeployedPage] = useState<StaticPageItem | null>(null);
	const [copiedTarget, setCopiedTarget] = useState<string | null>(null);

	const apiOptions = useCallback((): StaticPagesApiOptions => {
		return { gatewayUrl, apiKey, fetchImpl };
	}, [gatewayUrl, apiKey, fetchImpl]);

	const refreshList = useCallback(async () => {
		setLoadingList(true);
		try {
			const data = await listStaticPages(apiOptions());
			setListData(data);
		} catch (err) {
			setErrorMessage(
				err instanceof Error
					? err.message
					: "배포된 페이지 목록을 불러오지 못했습니다.",
			);
		} finally {
			setLoadingList(false);
		}
	}, [apiOptions]);

	useEffect(() => {
		if (!open) return;
		setPageSlug(suggestPageSlug(initialSourcePath ?? ""));
		setDeployScope(initialSourceIsDir ? "folder" : "file");
		setVisibility("private");
		setErrorMessage(null);
		setDeployedPage(null);
		setCopiedTarget(null);
		void refreshList();
	}, [open, initialSourcePath, initialSourceIsDir, refreshList]);

	const effectiveSourcePath =
		deployScope === "folder" && folderTargetPath
			? folderTargetPath
			: (initialSourcePath ?? "");

	if (!open) return null;

	const baseUrlDisplay = (listData?.base_url || "https://p.naia.land").replace(
		/^https?:\/\//,
		"",
	);
	const userSlugDisplay = listData?.user_slug || "me";
	const previewUrl = `${baseUrlDisplay}/${userSlugDisplay}/${pageSlug.trim() || "page"}`;

	const usedBytes = listData?.used_bytes ?? 0;
	const quotaBytes = listData?.quota_bytes ?? 5 * 1024 * 1024;
	const pageCount = listData?.page_count ?? listData?.pages.length ?? 0;
	const maxPages = listData?.max_pages ?? 20;
	const quotaPercent =
		quotaBytes > 0
			? Math.min(100, Math.round((usedBytes / quotaBytes) * 100))
			: 0;

	const handleCopy = async (targetKey: string, url: string) => {
		const ok = await copyTextToClipboard(url);
		if (ok) {
			setCopiedTarget(targetKey);
		}
	};

	const trackPublishFailed = (err: unknown) => {
		if (!isWebMode() || isKioskDemo()) return;
		void import("../../lib/telemetry/funnel-telemetry")
			.then(({ classifyPublishErrorCode, trackFunnelEvent }) =>
				trackFunnelEvent(
					"funnel_publish_failed",
					{
						artifact_kind: "site",
						error_code: classifyPublishErrorCode(err),
					},
					{ isAuthed: true },
				),
			)
			.catch(() => {});
	};

	const handleDeploy = async () => {
		setErrorMessage(null);
		setDeploying(true);
		try {
			const sourceFiles = await readDeployFiles(effectiveSourcePath);
			if (!sourceFiles || sourceFiles.length === 0) {
				setErrorMessage("배포할 파일이 없습니다.");
				trackPublishFailed(new Error("no files to deploy"));
				return;
			}
			const files = sourceFiles.map((file) => ({
				path: file.path,
				content_base64: encodeBytesToBase64(file.bytes),
			}));
			const result = await deployStaticPage(
				{
					page_slug: pageSlug.trim() || "page",
					...(title.trim() ? { title: title.trim() } : {}),
					visibility,
					files,
				},
				apiOptions(),
			);
			setDeployedPage(result);
			if (isWebMode() && !isKioskDemo()) {
				void import("../../lib/telemetry/funnel-telemetry")
					.then(({ markFirstInSession, trackFunnelEvent }) =>
						trackFunnelEvent(
							"funnel_publish_completed",
							{
								artifact_kind: "site",
								visibility,
								is_first_in_session: markFirstInSession(
									"naia_funnel_publish_completed_v1",
								),
							},
							{ isAuthed: true },
						),
					)
					.catch(() => {});
			}
			await refreshList();
		} catch (err) {
			setErrorMessage(
				err instanceof Error ? err.message : "배포 중 오류가 발생했습니다.",
			);
			trackPublishFailed(err);
		} finally {
			setDeploying(false);
		}
	};

	const handleToggleVisibility = async (item: StaticPageItem) => {
		const nextVisibility: StaticPageVisibility =
			item.visibility === "public" ? "private" : "public";
		setErrorMessage(null);
		setBusySlug(item.page_slug);
		try {
			const updated = await updateStaticPage(
				item.page_slug,
				{ visibility: nextVisibility },
				apiOptions(),
			);
			setListData((prev) =>
				prev
					? {
							...prev,
							pages: prev.pages.map((p) =>
								p.page_slug === updated.page_slug ? updated : p,
							),
						}
					: prev,
			);
			if (deployedPage?.page_slug === updated.page_slug) {
				setDeployedPage(updated);
			}
		} catch (err) {
			setErrorMessage(
				err instanceof Error
					? err.message
					: "공개 범위 변경 중 오류가 발생했습니다.",
			);
		} finally {
			setBusySlug(null);
		}
	};

	const handleDelete = async (item: StaticPageItem) => {
		setErrorMessage(null);
		setBusySlug(item.page_slug);
		try {
			await deleteStaticPage(item.page_slug, apiOptions());
			if (deployedPage?.page_slug === item.page_slug) {
				setDeployedPage(null);
			}
			await refreshList();
		} catch (err) {
			setErrorMessage(
				err instanceof Error ? err.message : "삭제 중 오류가 발생했습니다.",
			);
		} finally {
			setBusySlug(null);
		}
	};

	return (
		<div
			className="sync-dialog-overlay"
			data-testid="static-pages-modal-overlay"
			onClick={onClose}
			style={{
				position: "fixed",
				inset: 0,
				background: "rgba(0, 0, 0, 0.55)",
				display: "flex",
				alignItems: "center",
				justifyContent: "center",
				zIndex: 1000,
				padding: "16px",
			}}
		>
			<section
				className="sync-dialog-card"
				role="dialog"
				aria-modal="true"
				aria-labelledby="static-pages-modal-title"
				data-testid="static-pages-modal-card"
				onClick={(e) => e.stopPropagation()}
				style={{
					width: "min(640px, 100%)",
					maxHeight: "90vh",
					overflowY: "auto",
					background: "var(--surface-1, #1e1e24)",
					color: "var(--text-1, #f3f4f6)",
					border: "1px solid var(--border-1, #333542)",
					borderRadius: "12px",
					padding: "20px",
					display: "flex",
					flexDirection: "column",
					gap: "16px",
				}}
			>
				<header
					style={{
						display: "flex",
						justifyContent: "space-between",
						alignItems: "center",
					}}
				>
					<h2 id="static-pages-modal-title" style={{ margin: 0, fontSize: "18px" }}>
						정적 페이지 배포
					</h2>
					<button
						type="button"
						aria-label="닫기"
						data-testid="static-pages-close-button"
						onClick={onClose}
					>
						닫기
					</button>
				</header>

				{initialSourcePath && (
					<div data-testid="static-pages-source-path" style={{ fontSize: "13px", opacity: 0.85 }}>
						대상 경로: <code>{initialSourcePath}</code>
					</div>
				)}

				{(initialSourceIsDir || hasParentFolder) && (
					<fieldset style={{ border: "none", padding: 0, margin: 0 }}>
						<legend style={{ marginBottom: "6px" }}>배포 범위</legend>
						{initialSourceIsDir ? (
							<div
								data-testid="static-pages-scope-folder-only"
								style={{ fontSize: "13px" }}
							>
								폴더 전체 배포: <code>{folderTargetPath}</code>
							</div>
						) : (
							<div style={{ display: "flex", gap: "12px" }}>
								<label style={{ display: "flex", alignItems: "center", gap: "6px" }}>
									<input
										type="radio"
										name="static-pages-deploy-scope"
										value="file"
										checked={deployScope === "file"}
										onChange={() => setDeployScope("file")}
										data-testid="static-pages-scope-file"
									/>
									현재 파일만
								</label>
								<label style={{ display: "flex", alignItems: "center", gap: "6px" }}>
									<input
										type="radio"
										name="static-pages-deploy-scope"
										value="folder"
										checked={deployScope === "folder"}
										onChange={() => setDeployScope("folder")}
										data-testid="static-pages-scope-folder"
									/>
									이 폴더 전체
								</label>
							</div>
						)}
						{!initialSourceIsDir && (
							<small style={{ opacity: 0.75 }}>
								{deployScope === "folder"
									? `폴더 배포: ${folderTargetPath}`
									: `파일 배포: ${initialSourcePath}`}
							</small>
						)}
					</fieldset>
				)}

				<div style={{ display: "flex", flexDirection: "column", gap: "10px" }}>
					<label style={{ display: "flex", flexDirection: "column", gap: "4px" }}>
						<span>페이지 주소 (슬러그)</span>
						<input
							type="text"
							value={pageSlug}
							onChange={(e) => setPageSlug(e.target.value)}
							placeholder="my-page"
							data-testid="static-pages-slug-input"
						/>
						<small data-testid="static-pages-url-preview" style={{ opacity: 0.75 }}>
							미리보기: {previewUrl}
						</small>
					</label>

					<label style={{ display: "flex", flexDirection: "column", gap: "4px" }}>
						<span>제목 (선택)</span>
						<input
							type="text"
							value={title}
							onChange={(e) => setTitle(e.target.value)}
							placeholder="예: 1학기 수업 게시판"
							data-testid="static-pages-title-input"
						/>
					</label>

					<fieldset style={{ border: "none", padding: 0, margin: 0 }}>
						<legend style={{ marginBottom: "6px" }}>초기 공개 범위</legend>
						<div style={{ display: "flex", gap: "12px" }}>
							<label style={{ display: "flex", alignItems: "center", gap: "6px" }}>
								<input
									type="radio"
									name="static-page-visibility"
									value="private"
									checked={visibility === "private"}
									onChange={() => setVisibility("private")}
									data-testid="static-pages-visibility-private"
								/>
								비공개(토큰 링크)
							</label>
							<label style={{ display: "flex", alignItems: "center", gap: "6px" }}>
								<input
									type="radio"
									name="static-page-visibility"
									value="public"
									checked={visibility === "public"}
									onChange={() => setVisibility("public")}
									data-testid="static-pages-visibility-public"
								/>
								전체 공개
							</label>
						</div>
					</fieldset>

					<div>
						<button
							type="button"
							disabled={deploying}
							onClick={() => void handleDeploy()}
							data-testid="static-pages-deploy-button"
							data-track-id="web_app.publish.deploy"
						>
							{deploying ? "배포 중..." : "배포"}
						</button>
					</div>
				</div>

				{errorMessage && (
					<div
						role="alert"
						data-testid="static-pages-error"
						style={{
							padding: "10px 12px",
							borderRadius: "8px",
							background: "rgba(220, 38, 38, 0.16)",
							border: "1px solid rgba(220, 38, 38, 0.45)",
							color: "#fecaca",
							fontSize: "13px",
						}}
					>
						{errorMessage}
					</div>
				)}

				{deployedPage && (
					<div
						data-testid="static-pages-deployed-result"
						style={{
							padding: "12px",
							borderRadius: "8px",
							background: "rgba(16, 185, 129, 0.14)",
							border: "1px solid rgba(16, 185, 129, 0.4)",
							display: "flex",
							flexDirection: "column",
							gap: "8px",
						}}
					>
						<strong>배포가 완료되었습니다</strong>
						<div style={{ display: "flex", alignItems: "center", gap: "8px", flexWrap: "wrap" }}>
							<a
								href={getShareUrl(deployedPage)}
								target="_blank"
								rel="noreferrer"
								style={{ wordBreak: "break-all" }}
							>
								{getShareUrl(deployedPage)}
							</a>
							<button
								type="button"
								data-testid="static-pages-copy-deployed-link"
								onClick={() =>
									void handleCopy("deployed", getShareUrl(deployedPage))
								}
							>
								{copiedTarget === "deployed" ? "복사됨" : "링크 복사"}
							</button>
						</div>
					</div>
				)}

				<hr style={{ border: "none", borderTop: "1px solid var(--border-1, #333542)", margin: 0 }} />

				<section style={{ display: "flex", flexDirection: "column", gap: "10px" }}>
					<div
						style={{
							display: "flex",
							justifyContent: "space-between",
							alignItems: "center",
							gap: "8px",
							flexWrap: "wrap",
						}}
					>
						<h3 style={{ margin: 0, fontSize: "15px" }}>배포된 내 페이지 목록</h3>
						<span data-testid="static-pages-quota-text" style={{ fontSize: "12px", opacity: 0.85 }}>
							{formatBytes(usedBytes)} / {formatBytes(quotaBytes)} · {pageCount} / {maxPages}개
						</span>
					</div>

					<div
						role="progressbar"
						aria-valuenow={quotaPercent}
						aria-valuemin={0}
						aria-valuemax={100}
						aria-label="정적 페이지 저장소 사용량"
						style={{
							height: "8px",
							borderRadius: "999px",
							background: "rgba(255,255,255,0.1)",
							overflow: "hidden",
						}}
					>
						<div
							style={{
								width: `${quotaPercent}%`,
								height: "100%",
								background: quotaPercent >= 90 ? "#ef4444" : "#3b82f6",
							}}
						/>
					</div>

					{loadingList && !listData ? (
						<p style={{ margin: 0, fontSize: "13px", opacity: 0.75 }}>목록을 불러오는 중...</p>
					) : !listData || listData.pages.length === 0 ? (
						<p style={{ margin: 0, fontSize: "13px", opacity: 0.75 }}>
							아직 배포된 정적 페이지가 없습니다.
						</p>
					) : (
						<ul
							style={{
								listStyle: "none",
								padding: 0,
								margin: 0,
								display: "flex",
								flexDirection: "column",
								gap: "8px",
							}}
						>
							{listData.pages.map((item) => {
								const shareUrl = getShareUrl(item);
								const isBusy = busySlug === item.page_slug;
								return (
									<li
										key={item.page_slug}
										data-testid={`static-pages-item-${item.page_slug}`}
										style={{
											padding: "10px 12px",
											borderRadius: "8px",
											border: "1px solid var(--border-1, #333542)",
											display: "flex",
											justifyContent: "space-between",
											alignItems: "center",
											gap: "12px",
											flexWrap: "wrap",
										}}
									>
										<div style={{ display: "flex", flexDirection: "column", gap: "2px" }}>
											<div style={{ display: "flex", alignItems: "center", gap: "8px" }}>
												<strong>{item.title || item.page_slug}</strong>
												<span
													data-testid={`static-pages-visibility-badge-${item.page_slug}`}
													style={{ fontSize: "12px", opacity: 0.85 }}
												>
													{item.visibility === "public" ? "전체 공개" : "비공개"}
												</span>
											</div>
											<small style={{ opacity: 0.75 }}>
												/{item.page_slug} · {item.file_count}개 파일 · {formatBytes(item.total_bytes)}
											</small>
										</div>

										<div style={{ display: "flex", gap: "6px", flexWrap: "wrap" }}>
											<button
												type="button"
												disabled={isBusy}
												data-testid={`static-pages-toggle-${item.page_slug}`}
												onClick={() => void handleToggleVisibility(item)}
											>
												{item.visibility === "public" ? "비공개로 전환" : "전체 공개로 전환"}
											</button>
											<button
												type="button"
												data-testid={`static-pages-copy-${item.page_slug}`}
												onClick={() => void handleCopy(item.page_slug, shareUrl)}
											>
												{copiedTarget === item.page_slug ? "복사됨" : "링크 복사"}
											</button>
											<button
												type="button"
												disabled={isBusy}
												data-testid={`static-pages-delete-${item.page_slug}`}
												onClick={() => void handleDelete(item)}
											>
												삭제
											</button>
										</div>
									</li>
								);
							})}
						</ul>
					)}
				</section>
			</section>
		</div>
	);
}
