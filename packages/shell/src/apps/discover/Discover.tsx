import {
	creationRequested,
	onCreationRequest,
	setCreationRequested,
	openStudioCreatorInNewWindow,
} from "./creation";
import {
	type ReactNode,
	useEffect,
	useRef,
	useState,
	useSyncExternalStore,
} from "react";
import { ShellIcon } from "../../components/ShellIcon";
import { SocialShare } from "../../components/SocialShare";
import { InstallConfirmation } from "../../components/WebAppInstallLink";
import { getBackgroundMediaType } from "../../hooks/useAppPresentation";
import {
	getAdkPath,
	toLocalBlobUrl,
	writeNaiaUiConfig,
} from "../../lib/adk-store";
import { appRegistry } from "../../lib/app-registry";
import {
	STAGE1_HOSTED_BY_ID,
	formatStoreProductPrice,
} from "../../lib/app-catalog";
import { removeInstalledApp } from "../../lib/app-loader";
import { loadConfig, saveConfig } from "../../lib/config";
import { getLocale, t } from "../../lib/i18n";
import { paymentLinksHiddenNow } from "../../lib/distribution";
import {
	getWebAdkStatus,
	subscribeWebAdkStatus,
} from "../../lib/web-runtime/web-adk-status";
import {
	resolveWebPublicAssetUrl,
	WEB_BACKGROUND_ASSETS,
} from "../../lib/web-runtime/web-assets";
import { isWebAuthenticated } from "../../lib/web-runtime/web-auth";
import { openWebLoginPrompt } from "../../lib/web-runtime/web-login-prompt";
import { WEB_SETTINGS_ASSETS_CHANGED_EVENT } from "../../lib/web-runtime/web-nva-archive";
import { importWebSettingsAsset } from "../../lib/web-runtime/web-settings-assets";
import { applyNormalizedCharacterCardToWebShell } from "../../lib/web-runtime/web-studio-handoff";
import {
	applyOfficialShowcaseAvatar,
	dispatchStudioEmbeddedApply,
	resolveStudioEnvironmentFromOrigin,
	STUDIO_EMBEDDED_APPLY_NVA_EVENT,
} from "../../lib/studio-embedded-apply";
import { useAppStore } from "../../stores/app";
import { useAvatarStore } from "../../stores/avatar";
import {
	type NormalizedCharacterCard,
	parseCharacterCardJsonText,
} from "../charcard/card-parser";
import {
	type AppStoreCategory,
	type PublicItem,
	compareSemver,
	publicLink,
	readCatalog,
} from "./catalog";
import { type AppStoreHelpData, fetchAppStoreHelp } from "./app-store-help";
import { AppStoreGallery } from "./AppStoreGallery";
import { galleryTitle, type GalleryIntent } from "./GalleryButton";
import {
	fetchPublicBackdropFile,
	localMotions,
	MotionPreview,
	type MotionPreviewState,
} from "./MotionPreview";
import "./discover.css";

function normalizePublicThemeCard(
	card: NormalizedCharacterCard,
	showcaseItemId: string,
): NormalizedCharacterCard {
	const rawJson = card.rawJson as Record<string, unknown> | undefined;
	const data =
		rawJson && typeof rawJson.data === "object" && rawJson.data !== null
			? (rawJson.data as Record<string, unknown>)
			: undefined;
	const extensions =
		data && typeof data.extensions === "object" && data.extensions !== null
			? (data.extensions as Record<string, unknown>)
			: undefined;
	const studio =
		extensions &&
		typeof extensions.naia_studio === "object" &&
		extensions.naia_studio !== null
			? (extensions.naia_studio as Record<string, unknown>)
			: undefined;
	const backgrounds = Array.isArray(studio?.backgrounds)
		? studio.backgrounds
		: undefined;
	if (!backgrounds || !data || !extensions || !studio) return card;

	const publicBackdropUrl = `/api/showcase/${encodeURIComponent(showcaseItemId)}/backdrop/media`;
	let changed = false;
	const normalizedBackgrounds = backgrounds.map((entry) => {
		if (!entry || typeof entry !== "object") return entry;
		const rec = entry as Record<string, unknown>;
		if (rec.bundled === true) return entry;
		const url = typeof rec.url === "string" ? rec.url.trim() : "";
		const isPrivateStudioUrl =
			url.startsWith("/api/studio/backdrops/") ||
			/^https?:\/\/[^/]+\/api\/studio\/backdrops\//i.test(url);
		if (!url || isPrivateStudioUrl) {
			changed = true;
			return { ...rec, url: publicBackdropUrl };
		}
		return entry;
	});

	if (!changed) return card;
	return {
		...card,
		rawJson: {
			...rawJson,
			data: {
				...data,
				extensions: {
					...extensions,
					naia_studio: {
						...studio,
						backgrounds: normalizedBackgrounds,
					},
				},
			},
		},
	};
}

function Picture({ item }: { item: PublicItem }) {
	const [failed, setFailed] = useState(false);
	return item.thumbnail && !failed ? (
		<img
			src={item.thumbnail}
			referrerPolicy="no-referrer"
			alt=""
			loading="lazy"
			onError={() => setFailed(true)}
		/>
	) : (
		<ShellIcon name={item.kind === "app" ? "apps" : "card"} size={48} />
	);
}

export default function Discover({
	store = false,
	children,
	intent,
	onReturn,
}: {
	store?: boolean;
	children?: ReactNode;
	intent?: GalleryIntent;
	onReturn?: () => void;
}) {
	const [items, setItems] = useState<PublicItem[]>();
	const [attempt, retry] = useState(0);
	const [error, setError] = useState(false);
	const [query, setQuery] = useState("");
	const [selectedCategory, setSelectedCategory] =
		useState<AppStoreCategory | null>(null);
	const [selected, select] = useState<PublicItem>();
	const [help, setHelp] = useState<AppStoreHelpData | null>(null);
	const [confirm, setConfirm] = useState(false);
	const [status, setStatus] = useState("");
	const [busy, setBusy] = useState(false);
	const [motionState, setMotionState] = useState<MotionPreviewState>("loading");
	const requested = useSyncExternalStore(onCreationRequest, creationRequested);
	const create = !intent && !store && requested && isWebAuthenticated();

	const detailRef = useRef<HTMLElement>(null);
	const opener = useRef<HTMLButtonElement | null>(null);
	const workspace = useSyncExternalStore(
		subscribeWebAdkStatus,
		getWebAdkStatus,
	);
	const setActiveApp = useAppStore((s) => s.setActiveApp);
	const appListVersion = useAppStore((s) => s.appListVersion);
	const locale = getLocale();
	const blocked = store && paymentLinksHiddenNow();
	const title = intent
		? galleryTitle(intent.kind)
		: t(store ? "appbar.appStore" : "webAppStore.studio");
	const caption = (item: PublicItem) =>
		item.kind === "app"
			? formatStoreProductPrice(item.price ?? 0, t("webAppStore.free"))
			: t(
					item.kind === "avatar"
						? "settings.tabAvatar"
						: item.kind === "theme"
							? "discover.kindTheme"
							: "discover.kindBackdrop",
				);
	useEffect(() => {
		if (blocked) return;
		const controller = new AbortController();
		const timer = window.setTimeout(() => controller.abort(), 12000);
		let active = true;
		setError(false);
		setItems(undefined);
		fetch(
			store
				? `/api/apps?lang=${encodeURIComponent(locale)}`
				: "/api/showcase?limit=50",
			{
				credentials: "omit",
				signal: controller.signal,
				redirect: "error",
			},
		)
			.then(async (response) => {
				if (!response.ok) throw new Error("catalog_unavailable");
				const rows = readCatalog(await response.json(), store, locale);
				if (active) setItems(rows);
			})
			.catch(() => {
				if (active) setError(true);
			})
			.finally(() => window.clearTimeout(timer));
		return () => {
			active = false;
			window.clearTimeout(timer);
			controller.abort();
		};
	}, [store, locale, attempt, blocked]);
	useEffect(() => {
		if (selected) {
			setMotionState("loading");
			detailRef.current?.focus();
		}
	}, [selected]);
	useEffect(() => {
		if (!store || !selected || selected.kind !== "app") {
			setHelp(null);
			return;
		}
		const controller = new AbortController();
		let active = true;
		setHelp(null);
		void fetchAppStoreHelp(selected.id, locale, controller.signal).then(
			(data) => {
				if (active) setHelp(data);
			},
		);
		return () => {
			active = false;
			controller.abort();
		};
	}, [store, selected?.id, locale]);
	if (blocked) return null;
	const categoryLabel = (cat: AppStoreCategory) =>
		t(
			cat === "edu"
				? "discover.storeCategoryEdu"
				: cat === "tool"
					? "discover.storeCategoryTool"
					: "discover.storeCategoryEnt",
		);
	const available =
		intent?.kind === "backdrop"
			? [
					...localMotions(),
					...(items ?? []).filter(
						(item) =>
							item.kind === "backdrop" &&
							item.motion &&
							!item.id.startsWith("official-"),
					),
				]
			: items?.filter((item) => !intent || item.kind === intent.kind);
	const trimmedQuery = query.trim();
	const lowerQuery = trimmedQuery.toLocaleLowerCase(locale);
	const searchMatched = available?.filter((item) => {
		if (!trimmedQuery) return true;
		if (store) {
			if (trimmedQuery.startsWith("#")) {
				const tagQuery = trimmedQuery.slice(1).trim().toLocaleLowerCase(locale);
				if (!tagQuery) return Boolean(item.tags?.length);
				return (
					item.tags?.some((tag) =>
						tag.toLocaleLowerCase(locale).includes(tagQuery),
					) ?? false
				);
			}
			return (
				item.title.toLocaleLowerCase(locale).includes(lowerQuery) ||
				item.description.toLocaleLowerCase(locale).includes(lowerQuery) ||
				(item.naiaDoes?.toLocaleLowerCase(locale).includes(lowerQuery) ??
					false) ||
				(item.tags?.some((tag) =>
					tag.toLocaleLowerCase(locale).includes(lowerQuery),
				) ??
					false)
			);
		}
		return item.title.toLocaleLowerCase(locale).includes(lowerQuery);
	});
	const presentCategories: AppStoreCategory[] = store
		? (["edu", "tool", "ent"] as const).filter((cat) =>
				available?.some((item) => item.category === cat),
			)
		: [];
	const filtered =
		store && selectedCategory
			? searchMatched?.filter((item) => item.category === selectedCategory)
			: searchMatched;
	const ready = workspace.phase === "ready";
	const back = () => {
		if (create) {
			setCreationRequested(false);
			return;
		}
		if (!selected) {
			if (onReturn) onReturn();
			else setActiveApp(null);
			return;
		}
		select(undefined);
		setStatus("");
		setConfirm(false);
		requestAnimationFrame(() => opener.current?.focus({ preventScroll: true }));
	};
	const openCreation = () => {
		if (!isWebAuthenticated()) {
			openWebLoginPrompt("studio");
			return;
		}
		openStudioCreatorInNewWindow(locale, window.location.origin);
	};
	async function applyAvatar(item: PublicItem) {
		if (
			busy ||
			!ready ||
			!(item.download || item.bundle) ||
			item.kind !== "avatar"
		)
			return;
		if (!isWebAuthenticated()) {
			openWebLoginPrompt("studio");
			return;
		}
		setBusy(true);
		setStatus(t("studioNvaApply.applying"));
		try {
			if (item.bundle) {
				await applyOfficialShowcaseAvatar(item.bundle);
				setStatus(t("discover.themeApplied", { name: item.title }));
				return;
			}
			const result = await dispatchStudioEmbeddedApply({
				type: STUDIO_EMBEDDED_APPLY_NVA_EVENT,
				avatarId: "showcase-" + item.id,
				requestId: crypto.randomUUID(),
				environment: resolveStudioEnvironmentFromOrigin(location.origin),
				downloadUrl:
					location.origin + "/api/showcase/" + item.id + "/avatar/download",
			});
			setStatus(
				result.ok
					? t("studioNvaApply.applied", { name: item.title })
					: t("studioNvaApply.applyFailed", { reason: result.error }),
			);
		} catch (err) {
			setStatus(
				t("studioNvaApply.applyFailed", {
					reason: err instanceof Error ? err.message : String(err),
				}),
			);
		} finally {
			setBusy(false);
		}
	}
	async function applyTheme(item: PublicItem) {
		if (busy || item.kind !== "theme") return;
		if (!isWebAuthenticated()) {
			openWebLoginPrompt("studio");
			return;
		}
		if (!ready) {
			setStatus(
				t(
					window.isSecureContext
						? "webWorkspace.configReadFailed"
						: "webWorkspace.secureStorageNeeded",
				),
			);
			return;
		}
		setBusy(true);
		setStatus(t("studioNvaApply.applying"));
		try {
			const res = await fetch(
				`${location.origin}/api/showcase/${encodeURIComponent(item.id)}/handoff`,
				{
					credentials: "omit",
					redirect: "error",
					signal: AbortSignal.timeout(20000),
				},
			);
			if (!res.ok) {
				setStatus(t("characterTheme.applyFailed"));
				return;
			}
			const rawText = await res.text();
			const parsed = parseCharacterCardJsonText(rawText);
			if (!parsed.ok) {
				setStatus(t("characterTheme.applyFailed"));
				return;
			}
			const normalizedCard = normalizePublicThemeCard(parsed.card, item.id);
			const result = await applyNormalizedCharacterCardToWebShell(
				normalizedCard,
				undefined,
				`${item.id}.json`,
				{ fetchImpl: fetch, shellOrigin: location.origin },
			);
			if (
				!result ||
				result.invalidAssetUrl ||
				result.nvaCacheFailed ||
				!result.cardId
			) {
				setStatus(t("characterTheme.applyFailed"));
				return;
			}
			setStatus(t("discover.themeApplied", { name: item.title }));
		} catch {
			setStatus(t("characterTheme.applyFailed"));
		} finally {
			setBusy(false);
		}
	}
	async function applyBackdrop(item: PublicItem) {
		if (busy || item.kind !== "backdrop") return;
		if (!item.localFile && window.isSecureContext === false) {
			setStatus(t("design.motionSecureOrigin"));
			return;
		}
		if (!item.localFile && !ready) {
			setStatus(t("webWorkspace.configReadFailed"));
			return;
		}
		setBusy(true);
		setStatus(t("studioNvaApply.applying"));
		try {
			if (item.localFile) {
				await applyBundledBackdrop(item.localFile);
			} else {
				const mediaUrl =
					item.motion ??
					item.backdropMediaUrl ??
					`/api/showcase/${encodeURIComponent(item.id)}/backdrop/media`;
				const file = await fetchPublicBackdropFile(item.id, mediaUrl);
				await applyImportedBackdrop(file);
			}
		} catch {
			setStatus(t("settings.saveFailed"));
		} finally {
			setBusy(false);
		}
	}
	async function applyBundledBackdrop(filename: string) {
		const entry = WEB_BACKGROUND_ASSETS.find(
			(asset) => asset.filename === filename,
		);
		if (!entry) throw new Error("missing_background");
		const resolvedUrl = resolveWebPublicAssetUrl(entry.url);
		const temporaryBackground =
			window.location.protocol === "http:" && window.isSecureContext === false;
		if (temporaryBackground) {
			const avatarStore = useAvatarStore.getState();
			avatarStore.setBackgroundMediaType(getBackgroundMediaType(entry.url));
			avatarStore.setBackgroundVideoUrl(resolvedUrl);
			setStatus(
				t("discover.backdropApplied", { name: selected?.title ?? entry.label }),
			);
			return;
		}
		const workspacePath = getAdkPath();
		if (workspacePath) {
			const saved = await writeNaiaUiConfig(
				{ backgroundVideo: filename },
				workspacePath,
			);
			if (!saved || getAdkPath() !== workspacePath) {
				throw new Error("background_save_failed");
			}
		}
		const existing = loadConfig();
		saveConfig({
			provider: existing?.provider ?? "webllm",
			model: existing?.model ?? "",
			apiKey: existing?.apiKey ?? "",
			...(existing ?? {}),
			backgroundVideo: filename,
		});
		const avatarStore = useAvatarStore.getState();
		avatarStore.setBackgroundMediaType(getBackgroundMediaType(entry.url));
		avatarStore.setBackgroundVideoUrl(resolvedUrl);
		window.dispatchEvent(new CustomEvent("naia-config-changed"));
		setStatus(
			t("studioNvaApply.applied", { name: selected?.title ?? entry.label }),
		);
	}
	async function applyImportedBackdrop(file: File) {
		const storedPath = await importWebSettingsAsset("background", file);
		const workspacePath = getAdkPath();
		if (workspacePath) {
			const saved = await writeNaiaUiConfig(
				{ backgroundVideo: storedPath },
				workspacePath,
			);
			if (!saved || getAdkPath() !== workspacePath) {
				throw new Error("background_save_failed");
			}
		}
		const existing = loadConfig();
		saveConfig({
			provider: existing?.provider ?? "webllm",
			model: existing?.model ?? "",
			apiKey: existing?.apiKey ?? "",
			...(existing ?? {}),
			backgroundVideo: storedPath,
		});
		const blobUrl = await toLocalBlobUrl(storedPath);
		const avatarStore = useAvatarStore.getState();
		avatarStore.setBackgroundMediaType(getBackgroundMediaType(storedPath));
		avatarStore.setBackgroundVideoUrl(blobUrl);
		window.dispatchEvent(new Event(WEB_SETTINGS_ASSETS_CHANGED_EVENT));
		window.dispatchEvent(new CustomEvent("naia-config-changed"));
		setStatus(
			t("discover.backdropApplied", { name: selected?.title ?? file.name }),
		);
	}
	const closeGallery = !store && !selected && !create && !onReturn;
	const link = selected && publicLink(selected, locale, window.location.origin);
	const installedDescriptor =
		selected?.kind === "app" && appListVersion >= 0
			? appRegistry.get(selected.id)
			: undefined;
	const installed = !!installedDescriptor;
	const installedVersion = installedDescriptor?.version;
	const hasUpdate =
		selected?.kind === "app" &&
		installed &&
		compareSemver(installedVersion, selected.version) > 0;
	const isBuiltInApp =
		selected?.kind === "app" &&
		(installedDescriptor?.builtIn === true ||
			STAGE1_HOSTED_BY_ID.get(selected.id)?.nativeBuiltIn === true);
	const triggerInstallOrUpdate = (item: PublicItem) => {
		if (!isWebAuthenticated()) {
			if (
				!ready ||
				(item.price ?? 0) > 0 ||
				!STAGE1_HOSTED_BY_ID.get(item.id)?.freeWithoutLogin
			) {
				openWebLoginPrompt("app-store");
				return;
			}
		}
		if (window.isSecureContext === false) {
			setStatus(t("webWorkspace.secureStorageNeeded"));
			return;
		}
		if (workspace.phase === "error") {
			setStatus(t("webWorkspace.configReadFailed"));
			return;
		}
		setConfirm(true);
	};
	const effectiveTrailer =
		selected?.kind === "app"
			? selected.trailerUrl || help?.trailerUrl
			: undefined;
	const effectiveCategory =
		selected?.kind === "app" ? (help?.category ?? selected.category) : undefined;
	const effectiveDescription =
		selected?.kind === "app"
			? help?.description || selected.description
			: (selected?.description ?? "");
	const effectiveNaiaDoes =
		selected?.kind === "app"
			? help?.naiaDoes || selected.naiaDoes
			: undefined;
	const effectiveTags =
		selected?.kind === "app"
			? help?.tags.length
				? help.tags
				: (selected.tags ?? [])
			: [];
	const effectiveScreenshots =
		selected?.kind === "app"
			? help?.screenshots.length
				? help.screenshots
				: (selected.screenshots ?? [])
			: [];
	const effectiveManualUrl =
		selected?.kind === "app"
			? help?.manualUrl || selected.manualUrl
			: undefined;
	async function handleRemoveApp(item: PublicItem) {
		if (busy) return;
		setBusy(true);
		setStatus("");
		try {
			await removeInstalledApp(item.id);
			setStatus(`${item.title} — ${t("appbar.removeApp")}`);
		} catch (err) {
			setStatus(
				t("hardkoG1a.appBar.removeFailed", {
					error: err instanceof Error ? err.message : String(err),
				}),
			);
		} finally {
			setBusy(false);
		}
	}
	return (
		<section
			className="discover"
			data-testid={store ? "app-store" : "public-gallery"}
			aria-label={title}
		>
			<header>
				<button data-track-id="web.discover.back"
					type="button"
					aria-label={t(closeGallery ? "hardkoG1a.close" : "settings.previous")}
					data-testid="discover-back"
					onClick={back}
					disabled={busy}
				>
					<ShellIcon name={closeGallery ? "close" : "chevronLeft"} />
				</button>
				<h2>{title}</h2>
				{!store && !intent && !create && (
					<button data-track-id="web.discover.create" type="button" onClick={openCreation}>
						<ShellIcon name="plus" />
						{t("discover.create")}
					</button>
				)}
			</header>
			<div className="discover-list" hidden={!!selected || create}>
				<input
					type="search"
					aria-label={t(
						store ? "discover.storeSearchPlaceholder" : "discover.search",
					)}
					placeholder={t(
						store ? "discover.storeSearchPlaceholder" : "discover.search",
					)}
					value={query}
					onChange={(e) => setQuery(e.target.value)}
				/>
				{store && available && available.length > 0 && (
					<div
						className="discover-store-filters"
						role="group"
						aria-label={title}
						data-testid="app-store-filters"
					>
						<button
							type="button"
							data-track-id="web.discover.filter-category"
							aria-pressed={selectedCategory === null}
							onClick={() => setSelectedCategory(null)}
						>
							{t("discover.storeCategoryAll")} ({searchMatched?.length ?? 0})
						</button>
						{presentCategories.map((cat) => {
							const count =
								searchMatched?.filter((item) => item.category === cat).length ??
								0;
							return (
								<button
									key={cat}
									type="button"
									data-track-id="web.discover.filter-category"
									aria-pressed={selectedCategory === cat}
									onClick={() => setSelectedCategory(cat)}
								>
									{categoryLabel(cat)} ({count})
								</button>
							);
						})}
					</div>
				)}
				{error && !available?.length ? (
					<p role="alert">
						{t("discover.error")}{" "}
						<button
							data-track-id="web.discover.retry"
							type="button"
							onClick={() => retry((n) => n + 1)}
						>
							{t("common.retry")}
						</button>
					</p>
				) : !available ? (
					<p role="status">{t("webAppInstall.loading")}</p>
				) : (
					!filtered?.length && (
						<div className="discover-empty-state">
							<p role="status">{t("discover.empty")}</p>
							{store && (query.trim() || selectedCategory) && (
								<button
									type="button"
									data-testid="app-store-reset"
									data-track-id="web.discover.reset-filters"
									onClick={() => {
										setQuery("");
										setSelectedCategory(null);
									}}
								>
									{t("discover.storeShowAll")}
								</button>
							)}
						</div>
					)
				)}
				<div
					className={
						store ? "discover-tiles discover-tiles--store" : "discover-tiles"
					}
				>
					{filtered?.map((item) => {
						if (!store) {
							return (
								<button
									data-track-id="web.discover.view-detail"
									key={item.kind + item.id}
									type="button"
									data-item={item.id}
									onClick={(event) => {
										opener.current = event.currentTarget;
										select(item);
									}}
								>
									<span className="discover-picture">
										<Picture item={item} />
									</span>
									<strong>{item.title}</strong>
									<span>{caption(item)}</span>
								</button>
							);
						}
						const cardInstalledDesc =
							appListVersion >= 0 ? appRegistry.get(item.id) : undefined;
						const cardInstalled = !!cardInstalledDesc;
						const cardHasUpdate =
							cardInstalled &&
							compareSemver(cardInstalledDesc?.version, item.version) > 0;
						const summary = item.naiaDoes || item.description;
						return (
							<button
								data-track-id="web.discover.view-detail"
								key={item.kind + item.id}
								type="button"
								data-item={item.id}
								onClick={(event) => {
									opener.current = event.currentTarget;
									select(item);
								}}
							>
								<span className="discover-picture discover-picture--store">
									<Picture item={item} />
									{item.trailerUrl && (
										<span className="discover-trailer-badge">
											<svg
												viewBox="0 0 24 24"
												width={12}
												height={12}
												fill="currentColor"
												aria-hidden="true"
											>
												<path d="M8 5v14l11-7z" />
											</svg>
											{t("discover.storeTrailer")}
										</span>
									)}
								</span>
								<span className="discover-store-card-meta">
									{item.category && (
										<span className="discover-store-pill">
											{categoryLabel(item.category)}
										</span>
									)}
									{item.version && (
										<span className="discover-store-ver">v{item.version}</span>
									)}
									{cardHasUpdate ? (
										<span className="discover-store-pill discover-store-pill--update">
											{t("discover.storeUpdateAvailable")}
										</span>
									) : cardInstalled ? (
										<span className="discover-store-pill discover-store-pill--installed">
											{t("discover.storeInstalled")}
										</span>
									) : null}
								</span>
								<strong>{item.title}</strong>
								{summary && (
									<span className="discover-store-card-summary">{summary}</span>
								)}
								<span className="discover-store-card-footer">
									<span className="discover-store-card-price">
										{caption(item)}
									</span>
									<span className="discover-store-card-cta">
										{t("discover.storeViewDetails")}
										<ShellIcon name="chevronRight" size={14} />
									</span>
								</span>
							</button>
						);
					})}
				</div>
			</div>
			{!create && selected && store && selected.kind === "app" && (
				<article
					tabIndex={-1}
					ref={detailRef}
					data-testid="discover-detail"
					className="discover-store-detail"
				>
					<div className="discover-store-detail-grid">
						<div className="discover-store-main">
							<div className="discover-store-detail-meta">
								{effectiveCategory && (
									<span className="discover-store-pill">
										{categoryLabel(effectiveCategory)}
									</span>
								)}
								{selected.version && (
									<span className="discover-store-ver">
										v{selected.version}
									</span>
								)}
								{hasUpdate ? (
									<span
										className="discover-store-pill discover-store-pill--update"
										data-testid="discover-update-badge"
									>
										{t("discover.storeUpdateAvailable")}
										{installedVersion && selected.version
											? ` · v${installedVersion} → v${selected.version}`
											: ""}
									</span>
								) : installed ? (
									<span className="discover-store-pill discover-store-pill--installed">
										{t("discover.storeInstalled")}
									</span>
								) : null}
							</div>
							<h3>{selected.title}</h3>
							<AppStoreGallery
								appId={selected.id}
								title={selected.title}
								trailerUrl={effectiveTrailer}
								poster={selected.thumbnail}
								screenshots={effectiveScreenshots}
							/>
							{effectiveNaiaDoes && (
								<div className="discover-store-naia-note">
									<ShellIcon name="spark" size={18} />
									<p>
										<strong>{t("discover.storeNaiaDoes")}</strong> ·{" "}
										{effectiveNaiaDoes}
									</p>
								</div>
							)}
							{effectiveTags.length > 0 && (
								<div className="discover-store-tags">
									{effectiveTags.map((tag) => (
										<button
											key={tag}
											type="button"
											className="discover-store-tag"
											data-track-id="web.discover.filter-tag"
											onClick={() => {
												select(undefined);
												setStatus("");
												setConfirm(false);
												setSelectedCategory(null);
												setQuery(`#${tag}`);
											}}
										>
											#{tag}
										</button>
									))}
								</div>
							)}
							{effectiveDescription && (
								<p className="discover-store-desc">{effectiveDescription}</p>
							)}
							{help && help.features.length > 0 && (
								<ul className="discover-store-features">
									{help.features.map((feat, idx) => (
										<li key={`${idx}-${feat.slice(0, 16)}`}>
											<ShellIcon name="check" size={16} />
											<span>{feat}</span>
										</li>
									))}
								</ul>
							)}
							{help && help.usageSteps.length > 0 && (
								<section className="discover-store-section">
									<h4>{t("discover.storeHowToUse")}</h4>
									<ol className="discover-store-steps">
										{help.usageSteps.map((step, idx) => (
											<li key={`${idx}-${step.slice(0, 16)}`}>{step}</li>
										))}
									</ol>
								</section>
							)}
							{help && help.tips.length > 0 && (
								<section className="discover-store-tips">
									<div className="discover-store-tips-head">
										<ShellIcon name="info" size={16} />
										<h4>{t("discover.storeTips")}</h4>
									</div>
									<ul>
										{help.tips.map((tip, idx) => (
											<li key={`${idx}-${tip.slice(0, 16)}`}>{tip}</li>
										))}
									</ul>
								</section>
							)}
						</div>

						<aside className="discover-store-sidebar">
							<div className="discover-store-price-block">
								<span className="discover-store-label">
									{t("discover.storePrice")}
								</span>
								<strong className="discover-store-price-val">
									{caption(selected)}
								</strong>
							</div>
							<dl className="discover-store-meta-list">
								<div>
									<dt>{t("discover.storeVersion")}</dt>
									<dd>{selected.version ? `v${selected.version}` : "—"}</dd>
								</div>
								<div>
									<dt>{t("discover.storeInstalled")}</dt>
									<dd>
										{hasUpdate
											? `${t("discover.storeUpdateAvailable")}${
													installedVersion && selected.version
														? ` (v${installedVersion} → v${selected.version})`
														: ""
												}`
											: installed
												? `${t("discover.storeInstalled")}${
														installedVersion ? ` v${installedVersion}` : ""
													}`
												: "—"}
									</dd>
								</div>
							</dl>
							<div className="discover-actions discover-store-sidebar-actions">
								<button
									data-track-id="web.discover.install-or-open"
									className="discover-primary-btn"
									type="button"
									disabled={busy}
									onClick={() => {
										if (installed) setActiveApp(selected.id);
										else triggerInstallOrUpdate(selected);
									}}
								>
									{t(installed ? "webAppStore.open" : "webAppInstall.accept")}
								</button>
								{hasUpdate && (
									<button
										data-track-id="web.discover.update-app"
										data-testid="discover-update-app"
										className="discover-secondary-btn"
										type="button"
										disabled={busy}
										onClick={() => triggerInstallOrUpdate(selected)}
									>
										{t("discover.storeUpdateAction")}
									</button>
								)}
								{installed && !isBuiltInApp && (
									<button
										data-track-id="web.discover.remove-app"
										data-testid="discover-remove-app"
										className="discover-secondary-btn discover-danger-btn"
										type="button"
										disabled={busy}
										onClick={() => {
											void handleRemoveApp(selected);
										}}
									>
										{t("appbar.removeApp")}
									</button>
								)}
								{link && (
									<SocialShare
										url={link}
										title={selected.title}
										description={effectiveDescription}
										thumbnail={selected.thumbnail}
										categoryLabel={caption(selected)}
										fallbackIcon="apps"
										onCopy={() => setStatus(t("webVisualAgent.copied"))}
									/>
								)}
							</div>
							{effectiveManualUrl && (
								<a
									className="discover-manual-link"
									data-testid="discover-manual-link"
									data-track-id="web.discover.read-manual"
									href={effectiveManualUrl}
									target="_blank"
									rel="noopener noreferrer"
								>
									<ShellIcon name="externalLink" size={16} />
									<span>{t("discover.storeReadManual")}</span>
								</a>
							)}
							{status && <p role="status">{status}</p>}
						</aside>
					</div>
					{confirm && (
						<InstallConfirmation
							appId={selected.id}
							allowFreeClaim
							onClose={() => setConfirm(false)}
						/>
					)}
				</article>
			)}
			{!create && selected && !(store && selected.kind === "app") && (
				<article tabIndex={-1} ref={detailRef} data-testid="discover-detail">
					{(intent?.kind === "backdrop" ||
						(!intent && selected.kind === "backdrop")) &&
					selected.motion ? (
						<MotionPreview
							key={selected.id}
							item={selected}
							hideAction={!intent}
							onStateChange={!intent ? setMotionState : undefined}
							intent={
								intent ?? {
									kind: "backdrop",
									onBundled: applyBundledBackdrop,
									onImport: applyImportedBackdrop,
								}
							}
							onReturn={intent ? onReturn : undefined}
						/>
					) : (
						<div className="discover-picture">
							<Picture key={selected.id} item={selected} />
						</div>
					)}
					<span>{caption(selected)}</span>
					<h3>{selected.title}</h3>
					<p>{selected.description}</p>
					<div className="discover-actions">
						{selected.kind === "app" && (
							<button data-track-id="web.discover.install-or-open"
								className="discover-primary-btn"
								type="button"
								disabled={busy}
								onClick={() => {
									if (installed) setActiveApp(selected.id);
									else triggerInstallOrUpdate(selected);
								}}
							>
								{t(installed ? "webAppStore.open" : "webAppInstall.accept")}
							</button>
						)}
						{selected.kind === "app" && installed && !isBuiltInApp && (
							<button
								data-track-id="web.discover.remove-app"
								data-testid="discover-remove-app"
								className="discover-secondary-btn discover-danger-btn"
								type="button"
								disabled={busy}
								onClick={() => {
									void handleRemoveApp(selected);
								}}
							>
								{t("appbar.removeApp")}
							</button>
						)}
						{(!intent || intent.kind === "avatar") &&
							(selected.download || selected.bundle) && (
							<button data-track-id="web.discover.apply-avatar"
								className="discover-primary-btn"
								type="button"
								data-testid="discover-apply-avatar"
								aria-busy={busy || undefined}
								disabled={busy}
								onClick={() => {
									if (!isWebAuthenticated()) openWebLoginPrompt("studio");
									else if (ready) void applyAvatar(selected);
									else
										setStatus(
											t(
												window.isSecureContext
													? "webWorkspace.configReadFailed"
													: "webWorkspace.secureStorageNeeded",
											),
										);
								}}
							>
								{busy ? (
									<>
										<span className="discover-spinner" aria-hidden="true" />
										{t("studioNvaApply.applying")}
									</>
								) : (
									t("discover.applyAvatar")
								)}
							</button>
						)}
						{(!intent || intent.kind === "theme") &&
							selected.kind === "theme" && (
							<button data-track-id="web.discover.apply-theme"
								className="discover-primary-btn"
								type="button"
								data-testid="discover-apply-theme"
								aria-busy={busy || undefined}
								disabled={busy}
								onClick={() => {
									void applyTheme(selected);
								}}
							>
								{busy ? (
									<>
										<span className="discover-spinner" aria-hidden="true" />
										{t("studioNvaApply.applying")}
									</>
								) : (
									t("discover.apply")
								)}
							</button>
						)}
						{!intent && selected.kind === "backdrop" && (
							<button data-track-id="web.discover.apply-backdrop"
								className="discover-primary-btn"
								type="button"
								data-testid={
									selected.motion ? "motion-apply" : "discover-apply-backdrop"
								}
								aria-busy={busy || undefined}
								disabled={
									busy ||
									(!!selected.motion &&
										motionState !== "ready" &&
										motionState !== "saveError") ||
									(!selected.localFile && window.isSecureContext === false)
								}
								onClick={() => {
									void applyBackdrop(selected);
								}}
							>
								{busy ? (
									<>
										<span className="discover-spinner" aria-hidden="true" />
										{t("studioNvaApply.applying")}
									</>
								) : window.location.protocol === "http:" &&
								window.isSecureContext === false &&
								selected.localFile ? (
									t("design.tryWallpaper")
								) : (
									t("design.useWallpaper")
								)}
							</button>
						)}
						{link && (
							<SocialShare
								url={link}
								title={selected.title}
								description={selected.description}
								thumbnail={selected.thumbnail}
								categoryLabel={caption(selected)}
								fallbackIcon={selected.kind === "app" ? "apps" : "card"}
								onCopy={() => setStatus(t("webVisualAgent.copied"))}
							/>
						)}
					</div>
					{status && (
						<p
							role="status"
							className={busy ? "discover-status-applying" : undefined}
							data-testid={busy ? "discover-applying-status" : undefined}
						>
							{busy && <span className="discover-spinner" aria-hidden="true" />}
							{status}
						</p>
					)}
					{confirm && (
						<InstallConfirmation
							appId={selected.id}
							allowFreeClaim
							onClose={() => setConfirm(false)}
						/>
					)}
				</article>
			)}
			{create && <div className="discover-creator">{children}</div>}
		</section>
	);
}
