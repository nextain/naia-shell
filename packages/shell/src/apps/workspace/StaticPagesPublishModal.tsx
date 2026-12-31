import { t as trUi } from "../../lib/i18n";
import { createPortal } from "react-dom";
import { ShellIcon } from "../../components/ShellIcon";
import { useCallback, useEffect, useRef, useState } from "react";
import { isKioskDemo } from "../../lib/kiosk-demo/flag";
import { isWebMode } from "../../lib/web-runtime/web-assets";
import {
	StaticPagesApiError,
	type StaticPageItem,
	type StaticPagesApiOptions,
	type StaticPagesListResponse,
	type StaticPageVisibility,
	deleteStaticPage,
	deployStaticPage,
	encodeBytesToBase64,
	formatStaticPageBytes,
	formatStaticPageLimit,
	listStaticPages,
	resolveStaticPageQuotaBytes,
	suggestPageSlug,
	updateStaticPage,
} from "./staticPagesApi";
import { scaledFontSize } from "../../lib/ui-font-scale";

export interface StaticPagesDeploySourceFile {
	path: string;
	bytes: Uint8Array;
}

export interface StaticPagesPublishModalProps {
	open: boolean;
	onClose: () => void;
	initialSourcePath?: string;
	manageOnly?: boolean;
	/** When true, `initialSourcePath` names a folder to deploy (not a file). */
	initialSourceIsDir?: boolean;
	readDeployFiles: (
		sourcePath: string,
	) => Promise<StaticPagesDeploySourceFile[]>;
	gatewayUrl?: string;
	apiKey?: string;
	fetchImpl?: typeof fetch;
}

function getShareUrl(item: StaticPageItem): string {
	return item.visibility === "public" ? item.public_url : item.private_url;
}

function parsePositiveQuotaBytes(value: unknown): number | null {
	return typeof value === "number" && Number.isFinite(value) && value > 0
		? value
		: null;
}

function isAuthoritativeQuotaBytes(value: unknown): value is number {
	return typeof value === "number" && Number.isFinite(value) && value >= 0;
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
	manageOnly = false,
	readDeployFiles,
	gatewayUrl,
	apiKey,
	fetchImpl,
}: StaticPagesPublishModalProps) {
	const card = useRef<HTMLElement>(null);
	const sessionVersionRef = useRef(0);
	const listRequestSeqRef = useRef(0);
	const fetchIdMapRef = useRef(new WeakMap<object, number>());
	const nextFetchIdRef = useRef(1);
	let fetchId = 0;
	if (fetchImpl) {
		const existing = fetchIdMapRef.current.get(fetchImpl);
		if (existing !== undefined) {
			fetchId = existing;
		} else {
			fetchId = nextFetchIdRef.current++;
			fetchIdMapRef.current.set(fetchImpl, fetchId);
		}
	}
	const sessionKey = open
		? JSON.stringify([
				gatewayUrl ?? "",
				apiKey ?? "",
				fetchId,
				initialSourcePath ?? "",
				initialSourceIsDir,
				manageOnly,
			])
		: null;

	const [pageSlug, setPageSlug] = useState(() =>
		suggestPageSlug(initialSourcePath ?? ""),
	);
	const [title, setTitle] = useState("");
	const [visibility, setVisibility] =
		useState<StaticPageVisibility>("private");
	const [listState, setListState] = useState<{
		status: "idle" | "loading" | "ready" | "error";
		data: StaticPagesListResponse | null;
		sessionKey: string | null;
	}>({ status: "idle", data: null, sessionKey: null });
	const [serverQuotaState, setServerQuotaState] = useState<{
		sessionKey: string | null;
		quotaBytes: number | null;
	}>({ sessionKey: null, quotaBytes: null });
	const [loadingList, setLoadingList] = useState(false);
	const [deploying, setDeploying] = useState(false);
	const [busySlug, setBusySlug] = useState<string | null>(null);
	const [errorMessage, setErrorMessage] = useState<string | null>(null);
	const [deployedPage, setDeployedPage] = useState<StaticPageItem | null>(null);
	const [copiedTarget, setCopiedTarget] = useState<string | null>(null);

	const apiOptions = useCallback(
		(explicitQuotaBytes?: number): StaticPagesApiOptions => {
			return {
				gatewayUrl,
				apiKey,
				fetchImpl,
				...(explicitQuotaBytes !== undefined
					? { quotaBytes: explicitQuotaBytes }
					: {}),
			};
		},
		[gatewayUrl, apiKey, fetchImpl],
	);

	const refreshList = useCallback(
		async (targetSessionKey: string, targetSessionVersion: number) => {
			const reqSeq = ++listRequestSeqRef.current;
			setLoadingList(true);
			setListState((prev) => ({
				status: "loading",
				data: prev.sessionKey === targetSessionKey ? prev.data : null,
				sessionKey: targetSessionKey,
			}));
			try {
				const data = await listStaticPages(apiOptions());
				if (
					sessionVersionRef.current !== targetSessionVersion ||
					listRequestSeqRef.current !== reqSeq
				) {
					return;
				}
				if (isAuthoritativeQuotaBytes(data.quota_bytes)) {
					setServerQuotaState({
						sessionKey: targetSessionKey,
						quotaBytes: null,
					});
				}
				setListState({
					status: "ready",
					data,
					sessionKey: targetSessionKey,
				});
			} catch (err) {
				if (
					sessionVersionRef.current !== targetSessionVersion ||
					listRequestSeqRef.current !== reqSeq
				) {
					return;
				}
				setListState((prev) => ({
					status: "error",
					data: prev.sessionKey === targetSessionKey ? prev.data : null,
					sessionKey: targetSessionKey,
				}));
				setErrorMessage(
					err instanceof Error
						? err.message
						: trUi("shellUi.pagesError"),
				);
			} finally {
				if (
					sessionVersionRef.current === targetSessionVersion &&
					listRequestSeqRef.current === reqSeq
				) {
					setLoadingList(false);
				}
			}
		},
		[apiOptions],
	);

	useEffect(() => {
		const currentSessionVersion = ++sessionVersionRef.current;
		listRequestSeqRef.current += 1;
		if (!open || sessionKey === null) {
			setLoadingList(false);
			setDeploying(false);
			setBusySlug(null);
			setListState({ status: "idle", data: null, sessionKey: null });
			setServerQuotaState({ sessionKey: null, quotaBytes: null });
			return () => {
				sessionVersionRef.current += 1;
				listRequestSeqRef.current += 1;
			};
		}
		setPageSlug(suggestPageSlug(initialSourcePath ?? ""));
		setTitle("");
		setVisibility("private");
		setErrorMessage(null);
		setDeployedPage(null);
		setCopiedTarget(null);
		setDeploying(false);
		setBusySlug(null);
		setListState({ status: "loading", data: null, sessionKey });
		setServerQuotaState({ sessionKey, quotaBytes: null });
		void refreshList(sessionKey, currentSessionVersion);
		return () => {
			sessionVersionRef.current += 1;
			listRequestSeqRef.current += 1;
		};
	}, [open, sessionKey, initialSourcePath, refreshList]);

	const effectiveSourcePath = initialSourcePath?.trim().replace(/\/+$/, "") ?? "";
	useEffect(() => {
		if (!open) return;
		const previous = document.activeElement as HTMLElement | null;
		const node = card.current;
		node?.querySelector<HTMLElement>("button")?.focus();
		return () => previous?.focus();
	}, [open, manageOnly]);

	if (!open || sessionKey === null) return null;

	const isCurrentSessionData = listState.sessionKey === sessionKey;
	const currentListData = isCurrentSessionData ? listState.data : null;
	const isListAwaitingFirstLoad =
		!isCurrentSessionData || listState.status === "idle";
	const effectiveLoadingList = loadingList || isListAwaitingFirstLoad;

	const baseUrlDisplay = (currentListData?.base_url || "").replace(
		/^https?:\/\//,
		"",
	);
	const userSlugDisplay = currentListData?.user_slug || "";
	const previewUrl = baseUrlDisplay && userSlugDisplay ? `${baseUrlDisplay}/${userSlugDisplay}/${pageSlug.trim() || "page"}/` : "";

	const sessionServerQuotaBytes =
		serverQuotaState.sessionKey === sessionKey
			? serverQuotaState.quotaBytes
			: null;
	const usedBytes = currentListData ? currentListData.used_bytes : null;
	const knownQuotaBytes =
		sessionServerQuotaBytes ??
		(currentListData
			? resolveStaticPageQuotaBytes(currentListData.quota_bytes)
			: null);
	const quotaPercent =
		usedBytes !== null && knownQuotaBytes !== null && knownQuotaBytes > 0
			? Math.min(100, Math.round((usedBytes / knownQuotaBytes) * 100))
			: null;
	const publishDisabled =
		deploying ||
		effectiveLoadingList ||
		!effectiveSourcePath ||
		!pageSlug.trim();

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
		if (
			!effectiveSourcePath ||
			manageOnly ||
			deploying ||
			effectiveLoadingList ||
			!isCurrentSessionData ||
			listState.status === "idle"
		) {
			return;
		}
		const currentSessionKey = sessionKey;
		const currentSessionVersion = sessionVersionRef.current;
		setErrorMessage(null);
		setDeploying(true);
		try {
			const sourceFiles = await readDeployFiles(effectiveSourcePath);
			if (sessionVersionRef.current !== currentSessionVersion) return;
			if (!sourceFiles || sourceFiles.length === 0) {
				setErrorMessage(trUi("shellUi.pagesEmpty"));
				trackPublishFailed(new Error("no files to deploy"));
				return;
			}
			const bytes = sourceFiles.reduce((sum, source) => sum + source.bytes.byteLength, 0);
			if (knownQuotaBytes !== null && bytes > knownQuotaBytes) {
				setErrorMessage(
					trUi("shellUi.pageLimit", { size: formatStaticPageLimit(knownQuotaBytes) }),
				);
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
				apiOptions(sessionServerQuotaBytes ?? currentListData?.quota_bytes),
			);
			if (sessionVersionRef.current !== currentSessionVersion) return;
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
			await refreshList(currentSessionKey, currentSessionVersion);
		} catch (err) {
			if (sessionVersionRef.current !== currentSessionVersion) return;
			if (err instanceof StaticPagesApiError && err.status === 413) {
				const positiveServerQuota = parsePositiveQuotaBytes(err.quotaBytes);
				if (positiveServerQuota !== null) {
					setServerQuotaState({
						sessionKey: currentSessionKey,
						quotaBytes: positiveServerQuota,
					});
					setListState((prev) =>
						prev.sessionKey === currentSessionKey && prev.data
							? {
									...prev,
									data: { ...prev.data, quota_bytes: positiveServerQuota },
								}
							: prev,
					);
					setErrorMessage(
						trUi("shellUi.pageLimit", { size: formatStaticPageLimit(positiveServerQuota) }),
					);
				} else if (err.quotaBytes !== undefined) {
					setErrorMessage(
						trUi("shellUi.pageLimit", { size: formatStaticPageLimit(err.quotaBytes) }),
					);
				} else if (knownQuotaBytes !== null) {
					setErrorMessage(
						trUi("shellUi.pageLimit", { size: formatStaticPageLimit(knownQuotaBytes) }),
					);
				} else {
					setErrorMessage(trUi("shellUi.pageLimitUnknown"));
				}
			} else {
				setErrorMessage(
					err instanceof Error ? err.message : trUi("shellUi.pageFailed"),
				);
			}
			trackPublishFailed(err);
		} finally {
			if (sessionVersionRef.current === currentSessionVersion) {
				setDeploying(false);
			}
		}
	};

	const handleToggleVisibility = async (item: StaticPageItem) => {
		if (effectiveLoadingList) return;
		if (item.visibility === "private" && !window.confirm(trUi("shellUi.makePublic") + " · " + item.page_slug + "?")) return;
		const currentSessionKey = sessionKey;
		const currentSessionVersion = sessionVersionRef.current;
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
			if (sessionVersionRef.current !== currentSessionVersion) return;
			setListState((prev) =>
				prev.sessionKey === currentSessionKey && prev.data
					? {
							...prev,
							data: {
								...prev.data,
								pages: prev.data.pages.map((p) =>
									p.page_slug === updated.page_slug ? updated : p,
								),
							},
						}
					: prev,
			);
			setDeployedPage((prev) =>
				prev?.page_slug === updated.page_slug ? updated : prev,
			);
		} catch (err) {
			if (sessionVersionRef.current !== currentSessionVersion) return;
			setErrorMessage(
				err instanceof Error
					? err.message
					: trUi("shellUi.privacyFailed"),
			);
		} finally {
			if (sessionVersionRef.current === currentSessionVersion) {
				setBusySlug(null);
			}
		}
	};

	const handleDelete = async (item: StaticPageItem) => {
		if (effectiveLoadingList) return;
		if (!window.confirm(trUi("shellUi.deleteConfirm", { path: item.page_slug }))) return;
		const currentSessionKey = sessionKey;
		const currentSessionVersion = sessionVersionRef.current;
		setErrorMessage(null);
		setBusySlug(item.page_slug);
		try {
			await deleteStaticPage(item.page_slug, apiOptions());
			if (sessionVersionRef.current !== currentSessionVersion) return;
			setDeployedPage((prev) =>
				prev?.page_slug === item.page_slug ? null : prev,
			);
			await refreshList(currentSessionKey, currentSessionVersion);
		} catch (err) {
			if (sessionVersionRef.current !== currentSessionVersion) return;
			setErrorMessage(
				err instanceof Error ? err.message : trUi("shellUi.removeFailed"),
			);
		} finally {
			if (sessionVersionRef.current === currentSessionVersion) {
				setBusySlug(null);
			}
		}
	};

	return createPortal(
		<div
			className="sync-dialog-overlay pages-overlay"
			data-testid="static-pages-modal-overlay"
			onClick={() => { if (!deploying) onClose(); }}
			style={{
				position: "fixed",
				inset: 0,
				background: "rgba(0, 0, 0, 0.55)",
				display: "flex",
				alignItems: "center",
				justifyContent: "center",
				zIndex: 2147483600,
				padding: "16px",
			}}
		>
			<section
				className="sync-dialog-card pages-card"
				ref={card}
				data-clarity-mask="true"
				onKeyDown={(event) => {
					if (event.key === "Escape") {
						event.stopPropagation();
						if (!deploying) onClose();
					}
					if (event.key !== "Tab") return;
					const controls = Array.from(event.currentTarget.querySelectorAll<HTMLElement>(
						"button:enabled, input:enabled, a[href]",
					));
					const first = controls[0], last = controls.at(-1);
					if (event.shiftKey && document.activeElement === first) {
						event.preventDefault();
						last?.focus();
					} else if (!event.shiftKey && document.activeElement === last) {
						event.preventDefault();
						first?.focus();
					}
				}}
				role="dialog"
				aria-modal="true"
				aria-labelledby="static-pages-modal-title"
				data-testid="static-pages-modal-card"
				onClick={(e) => e.stopPropagation()}
				style={{
					width: manageOnly ? "min(640px, 100%)" : "min(472px, 100%)",
					maxHeight: "calc(100dvh - 48px)",
					overflowY: "auto",
					background: "var(--bg-secondary)",
					color: "var(--text-primary)",
					border: "1px solid var(--border-color)",
					borderRadius: "var(--ui-field-radius, 14px)",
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
					<h2 id="static-pages-modal-title" style={{ margin: 0, fontSize: scaledFontSize(18) }}>
						{manageOnly ? trUi("shellUi.myPages") : trUi("shellUi.publishTitle")}
					</h2>
					<button data-track-id="web.static-pages-publish-modal.static-pages-close-button"
						type="button"
						aria-label={trUi("shellUi.close")}
						disabled={deploying}
						data-testid="static-pages-close-button"
						onClick={onClose}
					>
						<ShellIcon name="close" />
					</button>
				</header>

				{!manageOnly && !deployedPage && (
				<div className="pages-fields">
					{initialSourceIsDir && (
						<strong data-testid="static-pages-scope-folder-only">
							{trUi("shellUi.folderOnly")} · {effectiveSourcePath.split("/").pop()}
						</strong>
					)}
				<div style={{ display: "flex", flexDirection: "column", gap: "10px" }}>
					<label style={{ display: "flex", flexDirection: "column", gap: "4px" }}>
						<span>{trUi("shellUi.slug")}</span>
						<input
							type="text"
							value={pageSlug}
							onChange={(e) => setPageSlug(e.target.value)}
							placeholder="my-page"
							data-testid="static-pages-slug-input"
						/>
						{previewUrl && <small data-testid="static-pages-url-preview" title={previewUrl}>{previewUrl}</small>}
					</label>

					<label style={{ display: "flex", flexDirection: "column", gap: "4px" }}>
						<span>{trUi("shellUi.title")}</span>
						<input
							type="text"
							value={title}
							onChange={(e) => setTitle(e.target.value)}
							placeholder={trUi("shellUi.example")}
							data-testid="static-pages-title-input"
						/>
					</label>

					<fieldset style={{ border: "none", padding: 0, margin: 0 }}>
						<legend style={{ marginBottom: "6px" }}>{trUi("shellUi.visibility")}</legend>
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
								{trUi("shellUi.unlisted")}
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
								{trUi("shellUi.public")}
							</label>
						</div>
					</fieldset>

					<div style={{ display: "flex", flexDirection: "column", gap: "6px" }}>
						<button
							type="button"
							disabled={publishDisabled}
							aria-busy={effectiveLoadingList || deploying || undefined}
							aria-describedby={effectiveLoadingList ? "static-pages-loading-status" : undefined}
							onClick={() => void handleDeploy()}
							data-testid="static-pages-deploy-button"
							data-track-id="web_app.publish.deploy"
						>
							{deploying ? trUi("shellUi.working") : trUi("shellUi.publish")}
						</button>
						{effectiveLoadingList && (
							<span
								id="static-pages-loading-status"
								role="status"
								aria-live="polite"
								data-testid="static-pages-loading-status"
								style={{ fontSize: scaledFontSize(14), opacity: 0.75 }}
							>
								{trUi("shellUi.loading")}
							</span>
						)}
					</div>
				</div>

				</div>
				)}
				{errorMessage && (
					<div
						role="alert"
						data-testid="static-pages-error"
						style={{
							padding: "10px 12px",
							borderRadius: "8px",
							background: "rgba(220, 38, 38, 0.16)",
							border: "1px solid rgba(220, 38, 38, 0.45)",
							color: "var(--error)",
							fontSize: scaledFontSize(15),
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
						<strong>{trUi("shellUi.success")}</strong>
						<div style={{ display: "flex", alignItems: "center", gap: "8px", flexWrap: "wrap" }}>
							<a
								href={getShareUrl(deployedPage)}
								target="_blank"
								rel="noreferrer"
								style={{ wordBreak: "break-all" }}
							>
								{trUi("webAppStore.open")}
							</a>
							<button
								type="button"
								data-testid="static-pages-copy-deployed-link"
								onClick={() =>
									void handleCopy("deployed", getShareUrl(deployedPage))
								}
							>
								{copiedTarget === "deployed" ? trUi("shellUi.copied") : trUi("shellUi.copy")}
							</button>
						</div>
					</div>
				)}

				{manageOnly && (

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
						<strong className="pages-folder">{trUi("shellUi.storage")}</strong>
						<span data-testid="static-pages-quota-text" style={{ fontSize: scaledFontSize(15), opacity: 0.85 }}>
							{usedBytes !== null && knownQuotaBytes !== null
								? `${formatStaticPageBytes(usedBytes)} / ${formatStaticPageBytes(knownQuotaBytes)}`
								: effectiveLoadingList
									? trUi("shellUi.loading")
									: "—"}
						</span>
					</div>

					{quotaPercent !== null && (
						<div
							role="progressbar"
							aria-valuenow={quotaPercent}
							aria-valuemin={0}
							aria-valuemax={100}
							aria-label={trUi("shellUi.storage")}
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
					)}

					{effectiveLoadingList && !currentListData ? (
						<p style={{ margin: 0, fontSize: scaledFontSize(15), opacity: 0.75 }}>{trUi("shellUi.loading")}</p>
					) : !currentListData ? null : currentListData.pages.length === 0 ? (
						<p style={{ margin: 0, fontSize: scaledFontSize(15), opacity: 0.75 }}>
							{trUi("shellUi.noPages")}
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
							{currentListData.pages.map((item) => {
								const shareUrl = getShareUrl(item);
								const isBusy = busySlug === item.page_slug;
								return (
									<li
										key={item.page_slug}
										data-testid={`static-pages-item-${item.page_slug}`}
										style={{
											padding: "10px 12px",
											borderRadius: "8px",
											border: "1px solid var(--border-color)",
											display: "flex",
											justifyContent: "space-between",
											alignItems: "center",
											gap: "12px",
											flexWrap: "wrap",
										}}
									>
										<div style={{ display: "flex", flexDirection: "column", gap: "2px" }}>
											<div style={{ display: "flex", alignItems: "center", gap: "8px" }}>
												<a href={shareUrl} target="_blank" rel="noreferrer"><strong>{item.title || item.page_slug}</strong></a>
												<span
													data-testid={`static-pages-visibility-badge-${item.page_slug}`}
													style={{ fontSize: scaledFontSize(15), opacity: 0.85 }}
												>
													{item.visibility === "public" ? trUi("shellUi.public") : trUi("shellUi.private")}
												</span>
											</div>
											<small style={{ opacity: 0.75 }}>
												/{item.page_slug} · {item.file_count}{trUi("shellUi.fileUnits")} {formatStaticPageBytes(item.total_bytes)}
											</small>
										</div>

										<div style={{ display: "flex", gap: "6px", flexWrap: "wrap" }}>
											<button
												type="button"
												disabled={isBusy || effectiveLoadingList}
												data-testid={`static-pages-toggle-${item.page_slug}`}
												onClick={() => void handleToggleVisibility(item)}
											>
												{item.visibility === "public" ? trUi("shellUi.makePrivate") : trUi("shellUi.makePublic")}
											</button>
											<button
												type="button"
												data-testid={`static-pages-copy-${item.page_slug}`}
												onClick={() => void handleCopy(item.page_slug, shareUrl)}
											>
												{copiedTarget === item.page_slug ? trUi("shellUi.copied") : trUi("shellUi.copy")}
											</button>
											<button
												type="button"
												disabled={isBusy || effectiveLoadingList}
												data-testid={`static-pages-delete-${item.page_slug}`}
												onClick={() => void handleDelete(item)}
											>
												{trUi("shellUi.remove")}
											</button>
										</div>
									</li>
								);
							})}
						</ul>
					)}
				</section>
				)}
			</section>
		</div>,
		document.body,
	);
}
