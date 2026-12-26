import {
	creationRequested,
	onCreationRequest,
	setCreationRequested,
	openShellStudioCreator,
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
import { type PublicItem, readCatalog, publicLink } from "./catalog";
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
	const [selected, select] = useState<PublicItem>();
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
		fetch(store ? "/api/apps" : "/api/showcase?limit=50", {
			credentials: "omit",
			signal: controller.signal,
			redirect: "error",
		})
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
	if (blocked) return null;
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
	const filtered = available?.filter((item) =>
		item.title
			.toLocaleLowerCase(locale)
			.includes(query.trim().toLocaleLowerCase(locale)),
	);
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
		openShellStudioCreator();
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
		setStatus("");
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
					: t("characterTheme.applyFailed"),
			);
		} catch {
			setStatus(t("characterTheme.applyFailed"));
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
		setStatus("");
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
		setStatus("");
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
	const installed =
		selected?.kind === "app" &&
		appListVersion >= 0 &&
		!!appRegistry.get(selected.id);
	const isBuiltInApp =
		selected?.kind === "app" &&
		(appRegistry.get(selected.id)?.builtIn === true ||
			STAGE1_HOSTED_BY_ID.get(selected.id)?.nativeBuiltIn === true);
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
				{children && !create && (
					<button data-track-id="web.discover.create" type="button" onClick={openCreation}>
						<ShellIcon name="plus" />
						{t("discover.create")}
					</button>
				)}
			</header>
			<div className="discover-list" hidden={!!selected || create}>
				<input
					type="search"
					aria-label={t("discover.search")}
					placeholder={t("discover.search")}
					value={query}
					onChange={(e) => setQuery(e.target.value)}
				/>
				{error && !available?.length ? (
					<p role="alert">
						{t("discover.error")}{" "}
						<button data-track-id="web.discover.retry" type="button" onClick={() => retry((n) => n + 1)}>
							{t("common.retry")}
						</button>
					</p>
				) : !available ? (
					<p role="status">{t("webAppInstall.loading")}</p>
				) : (
					!filtered?.length && <p role="status">{t("discover.empty")}</p>
				)}
				<div className="discover-tiles">
					{filtered?.map((item) => (
						<button data-track-id="web.discover.view-detail"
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
					))}
				</div>
			</div>
			{!create && selected && (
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
									else if (!isWebAuthenticated() && (!ready || (selected.price ?? 0) > 0))
										openWebLoginPrompt("app-store");
									else if (!ready)
										setStatus(
											t(
												window.isSecureContext
													? "webWorkspace.configReadFailed"
													: "webWorkspace.secureStorageNeeded",
											),
										);
									else setConfirm(true);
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
								{t("discover.applyAvatar")}
							</button>
						)}
						{(!intent || intent.kind === "theme") &&
							selected.kind === "theme" && (
							<button data-track-id="web.discover.apply-theme"
								className="discover-primary-btn"
								type="button"
								data-testid="discover-apply-theme"
								disabled={busy}
								onClick={() => {
									void applyTheme(selected);
								}}
							>
								{t("discover.apply")}
							</button>
						)}
						{!intent && selected.kind === "backdrop" && (
							<button data-track-id="web.discover.apply-backdrop"
								className="discover-primary-btn"
								type="button"
								data-testid={
									selected.motion ? "motion-apply" : "discover-apply-backdrop"
								}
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
								{window.location.protocol === "http:" &&
								window.isSecureContext === false &&
								selected.localFile
									? t("design.tryWallpaper")
									: t("design.useWallpaper")}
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
					{status && <p role="status">{status}</p>}
					{confirm && (
						<InstallConfirmation
							appId={selected.id}
							onClose={() => setConfirm(false)}
						/>
					)}
				</article>
			)}
			{create && <div className="discover-creator">{children}</div>}
		</section>
	);
}
