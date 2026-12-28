import { ActionArt } from "./ActionArt";
import type { Announcement } from "../lib/announcements";
import { WidgetBar, useWidgetOptions } from "./WidgetBar";
import { invoke } from "@tauri-apps/api/core";
import {
	type MouseEvent,
	Suspense,
	lazy,
	useCallback,
	useEffect,
	useMemo,
	useRef,
	useState,
	useSyncExternalStore,
} from "react";
import { createPortal } from "react-dom";
import { closeRunningApp, isMiniAppRunning } from "../lib/app-lifecycle";
import {
	applyAppBarOrder,
	readAppBarOrder,
	reorderAppBarIds,
	writeAppBarOrder,
} from "../lib/app-bar-order";
import {
	type BrowserLink,
	addBrowserShortcut,
	loadBrowserShortcuts,
	onBrowserPrefsChanged,
	removeBrowserShortcut,
	reorderBrowserShortcuts,
	updateBrowserShortcutIcon,
} from "../lib/browser-prefs";
import { NAIA_WEB_BASE_URL, loadConfig, saveConfig } from "../lib/config";
import {
	paymentLinksHiddenNow,
	usePaymentLinksHidden,
} from "../lib/distribution";
import { getLocale, t } from "../lib/i18n";
import { isKioskDemo } from "../lib/kiosk-demo/flag";
import { Logger } from "../lib/logger";
import { getBridgeForApp } from "../lib/active-bridge";
import { removeInstalledApp } from "../lib/app-loader";
import { appRegistry } from "../lib/app-registry";
import { getPlatformAppStoreAdapter } from "../lib/app-store-adapter";
import { usesWebAgentCore } from "../lib/web-runtime/web-assets";
import { useAppStore } from "../stores/app";
import { AppStoreIcon } from "./AppStoreIcon";
import { ShellIcon } from "./ShellIcon";
import { WebCreditChip } from "./WebCreditChip";
import { WebRuntimeHarnessBar } from "./WebRuntimeHarnessBar";
import { openWebHomeAppsDialog } from "./WebHome";

const BgmPlayer = lazy(() =>
	import("./BgmPlayer").then((module) => ({
		default: module.BgmPlayer,
	})),
);

// BGM player lives in the always-on app-bar (not a switchable app), so it
// needs its own persistent bridge to push BGM context (favorites, current
// track) into Naia's system prompt. Without a bridge the push is dead code
// (`if (!naia) return` in BgmPlayer) and the AI never sees favoritesList.
const bgmBridge = getBridgeForApp("bgm");
let appStoreOpening: Promise<void> | null = null;

function extractInitial(shortcut: BrowserLink): string {
	const source = shortcut.title || shortcut.url;
	const m = source.match(/([a-zA-Z0-9\uAC00-\uD7AF])/);
	return m ? m[1].toUpperCase() : "?";
}

interface AppBarProps {
	onAddApp?: () => void;
	announcements?: Announcement[];
	homeCompact?: boolean;
}

function subscribeToLocale(onChange: () => void) {
	window.addEventListener("naia:locale-change", onChange);
	return () => window.removeEventListener("naia:locale-change", onChange);
}

export function AppBar({ onAddApp, homeCompact, announcements }: AppBarProps) {
	const widgets = useWidgetOptions();
	const paymentLinksHidden = usePaymentLinksHidden();
	const locale = useSyncExternalStore(subscribeToLocale, getLocale, getLocale);
	const {
		activeApp,
		setActiveApp,
		activatedApps = [],
		closedApps = [],
		appListVersion,
		bumpAppListVersion,
		pushModal,
		popModal,
	} = useAppStore();

	const [browserShortcuts, setBrowserShortcuts] = useState<BrowserLink[]>([]);
	const [kioskStoreNotice, setKioskStoreNotice] = useState(false);
	const [ctxMenu, setCtxMenu] = useState<{
		x: number;
		y: number;
		shortcutUrl?: string;
		appId?: string;
		builtIn?: boolean;
	} | null>(null);
	const ctxMenuRef = useRef<HTMLDivElement>(null);
	const [addUrlDialog, setAddUrlDialog] = useState(false);
	const [urlInputDialog, setUrlInputDialog] = useState(false);
	const [addUrlInput, setAddUrlInput] = useState("");
	// Edit mode — shows delete overlays and enables drag-to-reorder + icon editor
	const [editMode, setEditMode] = useState(false);
	const [dragOverUrl, setDragOverUrl] = useState<string | null>(null);
	const dragSrcUrlRef = useRef<string | null>(null);
	const [appOrder, setAppOrder] = useState<string[]>(() => readAppBarOrder());
	const [dragOverAppId, setDragOverAppId] = useState<string | null>(null);
	const dragSrcAppIdRef = useRef<string | null>(null);
	// Icon editor dialog
	const [iconEditing, setIconEditing] = useState<BrowserLink | null>(null);
	// 웹 홈 캡슐 메뉴(탭 행을 접는다). 앱 화면에서는 쓰지 않는다.
	const [iconInput, setIconInput] = useState("");
	const [removeError, setRemoveError] = useState("");
	// WO-03 / 지시서 #3: 통합 웹 코어는 브라우저 탭·바로가기·설치 앱이 꺼져 있어 해당 메뉴와 진입점을 완전히 막는다.
	const isWeb = usesWebAgentCore();
	const musicPlayer = (
		<Suspense key="shell-music-player" fallback={null}>
			<BgmPlayer naia={bgmBridge} />
		</Suspense>
	);

	// Hide browser native webview while any dialog is open (webview renders above HTML z-index).
	// Use a single boolean so transitioning between dialogs (addUrlDialog→urlInputDialog)
	// does NOT trigger cleanup+re-run, which would fire browser_wv_show then browser_wv_hide
	// in rapid succession causing a white-screen flash.
	const isAnyDialogOpen = addUrlDialog || urlInputDialog || !!iconEditing;
	useEffect(() => {
		if (!isAnyDialogOpen) return;
		pushModal();
		return () => popModal();
	}, [isAnyDialogOpen, pushModal, popModal]);

	// Rebuild app list whenever appListVersion changes (runtime install/remove)
	// Exclude avatar app (shown as a fixed desktop tab separately)
	const rawModes = useMemo(
		() =>
			appRegistry
				.list()
				.filter(
					(p) =>
						!["avatar", "settings", "browser", "workspace", "music", "terminal", "sessions", "naia-discover"].includes(p.id) &&
						!(isKioskDemo() && (p.id === "projects" || p.id === "ax-dashboard" || p.id === "local-bridge")),
				),
		// appListVersion is the reactive dependency — registry is not observable directly
		[appListVersion],
	);
	const modes = useMemo(
		() => applyAppBarOrder(rawModes, appOrder),
		[rawModes, appOrder],
	);
	const leadingAxMode = modes[0]?.id === "ax-dashboard" ? modes[0] : null;
	const trailingModes = leadingAxMode ? modes.slice(1) : modes;
	const browserName = appRegistry.get("browser")?.name ?? t("appbar.browser");
	const workspaceName = appRegistry.get("workspace")?.name ?? t("appbar.workspace");
	const settingsName =
		activeApp === "settings"
			? t("appBar.closeSettings")
			: appRegistry.get("settings")?.name ?? t("settings.title");

	useEffect(() => {
		if (isWeb) {
			setBrowserShortcuts([]);
			return;
		}
		let alive = true;
		const load = () => {
			loadBrowserShortcuts()
				.then((items) => {
					if (alive) setBrowserShortcuts(items);
				})
				.catch((err) => {
					Logger.warn("AppBar", "Failed to load browser shortcuts", {
						error: String(err),
					});
				});
		};
		load();
		const off = onBrowserPrefsChanged(load);
		return () => {
			alive = false;
			off();
		};
	}, [isWeb]);

	async function handleRemoveApp(
		e: MouseEvent<HTMLButtonElement>,
		appId: string,
	) {
		e.stopPropagation();
		const descriptor = appRegistry.get(appId);
		Logger.info("AppBar", `Removing app: ${appId}`, {
			source: descriptor?.source,
		});

		if (descriptor?.source === "installed") {
			// 설치된 앱 제거는 디스크에서 지우는 것이라 되돌릴 수 없다.
			// 빌드 내장 앱 제거는 설정에 기록만 하므로 되돌릴 수 있어 묻지 않는다.
			if (!globalThis.confirm(t("apps.removeConfirm"))) return;
			try {
				await removeInstalledApp(appId);
				setRemoveError("");
			} catch (error) {
				setRemoveError(t("hardkoG1a.appBar.removeFailed", { error: String(error) }));
				return;
			}
		} else {
			// Build-time app: unregister in memory + persist deletion in config
			appRegistry.unregister(appId);
			const cfg = loadConfig();
			if (cfg) {
				const prev = cfg.deletedApps ?? [];
				if (!prev.includes(appId)) {
					saveConfig({ ...cfg, deletedApps: [...prev, appId] });
				}
			}
			bumpAppListVersion();
		}

		closeRunningApp(appId);

		Logger.debug("AppBar", `App removed: ${appId}`);
	}

	function openBrowserShortcut(url: string) {
		if (usesWebAgentCore()) return;
		setActiveApp("browser");
		const navigate = () => {
			appRegistry
				.getApi<{ navigate: (url: string) => void }>("browser")
				?.navigate(url);
		};
		navigate();
		window.setTimeout(navigate, 50);
	}

	const storeUrl = `${NAIA_WEB_BASE_URL.replace(/\/$/u, "")}/${locale}/apps`;

	async function openAppStore() {
		// The web app store sells apps for credits: not reachable from the Steam build.
		if (paymentLinksHiddenNow()) return;
		if (usesWebAgentCore() && !isKioskDemo() && appRegistry.get("naia-discover")) {
			useAppStore.getState().setActiveApp("naia-discover");
			return;
		}
		try {
			if (!appStoreOpening) {
				appStoreOpening =
					usesWebAgentCore() && !isKioskDemo()
						? getPlatformAppStoreAdapter().openStoreSurface(storeUrl)
						: invoke("focus_or_create_app_store_window", { url: storeUrl });
			}
			await appStoreOpening;
		} catch (error) {
			Logger.warn("AppBar", "Failed to open app store window", {
				error: String(error),
			});
		} finally {
			appStoreOpening = null;
		}
	}

	function handleCtxRemoveShortcut() {
		if (!ctxMenu?.shortcutUrl) return;
		removeBrowserShortcut(ctxMenu.shortcutUrl)
			.then(setBrowserShortcuts)
			.catch((err) => {
				Logger.warn("AppBar", "Failed to remove browser shortcut", {
					url: ctxMenu.shortcutUrl,
					error: String(err),
				});
			});
		setCtxMenu(null);
	}

	function handleCtxCloseApp() {
		if (!ctxMenu?.appId) return;
		closeRunningApp(ctxMenu.appId);
		setCtxMenu(null);
	}

	async function handleCtxRemoveApp() {
		if (!ctxMenu?.appId) return;
		const appId = ctxMenu.appId;
		const descriptor = appRegistry.get(appId);
		if (descriptor?.source === "installed") {
			if (!globalThis.confirm(t("apps.removeConfirm"))) {
				setCtxMenu(null);
				return;
			}
			try {
				await removeInstalledApp(appId);
				setRemoveError("");
			} catch (error) {
				setRemoveError(t("hardkoG1a.appBar.removeFailed", { error: String(error) }));
				setCtxMenu(null);
				return;
			}
		} else {
			appRegistry.unregister(appId);
			const cfg = loadConfig();
			if (cfg) {
				const prev = cfg.deletedApps ?? [];
				if (!prev.includes(appId)) {
					saveConfig({ ...cfg, deletedApps: [...prev, appId] });
				}
			}
			bumpAppListVersion();
		}
		closeRunningApp(appId);
		setCtxMenu(null);
	}

	const handleTabBarContextMenu = useCallback(
		(e: React.MouseEvent) => {
			e.preventDefault();
			e.stopPropagation();
			const target = e.target as HTMLElement;
			if (!isWeb) {
				const shortcutEl = target.closest("[data-browser-shortcut]");
				if (shortcutEl) {
					const url = shortcutEl.getAttribute("data-browser-shortcut") ?? "";
					setCtxMenu({ x: e.clientX, y: e.clientY, shortcutUrl: url });
					return;
				}
			}
			const appEl = target.closest("[data-app-id]");
			if (appEl) {
				const id = appEl.getAttribute("data-app-id") ?? "";
				const descriptor = appRegistry.get(id);
				if (descriptor) {
					setCtxMenu({
						x: e.clientX,
						y: e.clientY,
						appId: id,
						builtIn: Boolean(descriptor.builtIn),
					});
					return;
				}
			}
			if (isWeb) return;
			setCtxMenu({ x: e.clientX, y: e.clientY });
		},
		[activeApp, isWeb],
	);



	useEffect(() => {
		if (!ctxMenu) return;
		const close = () => setCtxMenu(null);
		window.addEventListener("click", close);
		window.addEventListener("contextmenu", close);
		const timer = setTimeout(close, 5000);
		return () => {
			window.removeEventListener("click", close);
			window.removeEventListener("contextmenu", close);
			clearTimeout(timer);
		};
	}, [ctxMenu]);

	// Drag-to-reorder handlers
	function handleDragStart(url: string) {
		dragSrcUrlRef.current = url;
	}
	function handleDragOver(e: React.DragEvent, url: string) {
		e.preventDefault();
		setDragOverUrl(url);
	}
	function handleDrop(targetUrl: string) {
		const srcUrl = dragSrcUrlRef.current;
		if (!srcUrl || srcUrl === targetUrl) {
			setDragOverUrl(null);
			return;
		}
		const list = [...browserShortcuts];
		const srcIdx = list.findIndex((s) => s.url === srcUrl);
		const tgtIdx = list.findIndex((s) => s.url === targetUrl);
		if (srcIdx === -1 || tgtIdx === -1) {
			setDragOverUrl(null);
			return;
		}
		const [moved] = list.splice(srcIdx, 1);
		list.splice(tgtIdx, 0, moved);
		setBrowserShortcuts(list);
		reorderBrowserShortcuts(list).catch(() => {});
		setDragOverUrl(null);
		dragSrcUrlRef.current = null;
	}
	function handleDragEnd() {
		setDragOverUrl(null);
		dragSrcUrlRef.current = null;
	}

	// Drag-to-reorder handlers for mini-app tabs
	function handleAppDragStart(e: React.DragEvent, appId: string) {
		dragSrcAppIdRef.current = appId;
		if (e.dataTransfer) {
			e.dataTransfer.effectAllowed = "move";
			try {
				e.dataTransfer.setData("text/plain", appId);
			} catch {
				// Ignore restricted dataTransfer environments
			}
		}
	}
	function handleAppDragOver(e: React.DragEvent, targetAppId: string) {
		if (!dragSrcAppIdRef.current && dragSrcUrlRef.current) return;
		e.preventDefault();
		if (e.dataTransfer) {
			e.dataTransfer.dropEffect = "move";
		}
		if (dragOverAppId !== targetAppId) {
			setDragOverAppId(targetAppId);
		}
	}
	function handleAppDrop(e: React.DragEvent, targetAppId: string) {
		e.preventDefault();
		let srcId = dragSrcAppIdRef.current;
		if (!srcId) {
			try {
				srcId = e.dataTransfer?.getData("text/plain") || null;
			} catch {
				srcId = null;
			}
		}
		setDragOverAppId(null);
		dragSrcAppIdRef.current = null;
		if (!srcId || srcId === targetAppId) return;
		const currentIds = modes.map((m) => m.id);
		if (!currentIds.includes(srcId) || !currentIds.includes(targetAppId)) return;
		const nextOrder = reorderAppBarIds(currentIds, srcId, targetAppId);
		setAppOrder(nextOrder);
		writeAppBarOrder(nextOrder);
	}
	function handleAppDragEnd() {
		setDragOverAppId(null);
		dragSrcAppIdRef.current = null;
	}
	function handleAppKeyDown(e: React.KeyboardEvent, appId: string) {
		if (!e.altKey || (e.key !== "ArrowLeft" && e.key !== "ArrowRight")) return;
		const currentIds = modes.map((m) => m.id);
		const idx = currentIds.indexOf(appId);
		if (idx === -1) return;
		const targetIdx = e.key === "ArrowLeft" ? idx - 1 : idx + 1;
		if (targetIdx < 0 || targetIdx >= currentIds.length) return;
		e.preventDefault();
		const nextOrder = reorderAppBarIds(currentIds, appId, currentIds[targetIdx]);
		setAppOrder(nextOrder);
		writeAppBarOrder(nextOrder);
	}

	// Icon editor
	function openIconEditor(shortcut: BrowserLink) {
		setIconEditing(shortcut);
		setIconInput(shortcut.iconUrl ?? "");
	}
	async function handleIconSave() {
		if (!iconEditing) return;
		const updated = await updateBrowserShortcutIcon(
			iconEditing.url,
			iconInput.trim() || undefined,
		);
		setBrowserShortcuts(updated);
		setIconEditing(null);
	}

	async function handleAddUrlSubmit() {
		let url = addUrlInput.trim();
		if (!url) return;
		if (!url.includes("://")) url = `https://${url}`;
		try {
			const u = new URL(url);
			const iconUrl = `${u.origin}/favicon.ico`;
			const title = u.hostname;
			const result = await addBrowserShortcut(title, url, iconUrl);
			setBrowserShortcuts(result);
		} catch {
			try {
				const result = await addBrowserShortcut(url, url);
				setBrowserShortcuts(result);
			} catch (err) {
				Logger.warn("AppBar", "Failed to add shortcut", {
					error: String(err),
				});
			}
		}
		setAddUrlInput("");
		setUrlInputDialog(false);
	}

	const renderModeTab = (mode: (typeof modes)[number]) => {
		const isRunning = isMiniAppRunning(
			mode.id,
			activeApp,
			activatedApps,
			closedApps,
		);
		return (
			<div
				key={mode.id}
				className={`app-bar-tab-wrapper${dragOverAppId === mode.id ? " app-bar-tab-wrapper--drag-over" : ""}`}
				data-app-id={mode.id}
				draggable={true}
				onDragStart={(e) => handleAppDragStart(e, mode.id)}
				onDragOver={(e) => handleAppDragOver(e, mode.id)}
				onDrop={(e) => handleAppDrop(e, mode.id)}
				onDragEnd={handleAppDragEnd}
			>
				<button
					type="button"
					className={`app-bar-tab${activeApp === mode.id ? " app-bar-tab--active" : ""}${isRunning ? " app-bar-tab--running" : ""}`}
					data-app-id={mode.id}
					title={mode.names?.[locale] ?? mode.name}
					data-usage-event="app-bar.set-active-app-6.click"
					onClick={() =>
						setActiveApp(activeApp === mode.id ? null : mode.id)
					}
					onKeyDown={(e) => handleAppKeyDown(e, mode.id)}
				>
					{mode.iconSvg ? (
						<img
							className="app-bar-tab-icon app-bar-tab-icon--svg"
							alt=""
							draggable={false}
							src={`data:image/svg+xml,${encodeURIComponent(mode.iconSvg)}`}
						/>
					) : mode.icon ? (
						<span className="app-bar-tab-icon">{mode.icon}</span>
					) : null}
					{isRunning && (
						<span
							className="app-bar-tab__running-dot"
							aria-hidden="true"
						/>
					)}
				</button>
				{editMode && !mode.builtIn && (
					<button
						type="button"
						className="app-bar-tab-remove app-bar-tab-remove--shortcut"
						title={t("hardkoG1a.appBar.deleteMode", {
							name: mode.names?.[locale] ?? mode.name,
						})}
						onClick={(e) => handleRemoveApp(e, mode.id)}
					>
						<ShellIcon name="close" size={14} />
					</button>
				)}
			</div>
		);
	};

	// 앱 탭 묶음. 기본 막대와 홈 캡슐 메뉴가 같은 진입점을 공유한다.
	const tabItems = (
		<>
			<button
				type="button"
				className={`app-bar-tab${activeApp === null ? " app-bar-tab--active" : ""}`}
				data-app-id="desktop"
				data-usage-event="app-bar.set-active-app-2.click"
				onClick={() => setActiveApp(null)}
				aria-label={t("appbar.desktop")}
			>
				<span className="app-bar-tab-icon"><ShellIcon name="desktop" /></span>
			</button>
			{!isWeb && (
				<button
					type="button"
					className={`app-bar-tab${activeApp === "browser" ? " app-bar-tab--active" : ""}`}
					data-app-id="browser"
					title={browserName}
					aria-label={browserName}
					data-usage-event="app-bar.set-active-app-3.click"
					onClick={() => setActiveApp("browser")}
				>
					<span className="app-bar-tab-icon"><ShellIcon name="globe" /></span>
				</button>
			)}
			{[
				...(leadingAxMode ? [renderModeTab(leadingAxMode)] : []),
				<button
					key="__workspace__"
					type="button"
					className={`app-bar-tab${activeApp === "workspace" ? " app-bar-tab--active" : ""}`}
					data-app-id="workspace"
					title={workspaceName}
					aria-label={workspaceName}
					data-usage-event="app-bar.set-active-app-4.click"
					onClick={() =>
						setActiveApp(
							isWeb && activeApp === "workspace" ? null : "workspace",
						)
					}
				>
					<span className="app-bar-tab-icon"><ShellIcon name="folder" /></span>
				</button>,
				/* External utility, not a switchable/removable app-registry entry. */
				...(!paymentLinksHidden || isKioskDemo()
					? [
							<button
								key="__app-store__"
								type="button"
								className="app-bar-tab app-bar-tab--utility"
								aria-label={t("appbar.appStore")}
								title={t("appbar.appStore")}
								data-usage-event="app-bar.open-app-store-5.click"
								onClick={() => {
									if (isKioskDemo()) {
										setKioskStoreNotice(true);
										return;
									}
									void openAppStore();
								}}
							>
								<span className="app-bar-tab-icon app-bar-tab-icon--svg">
									<AppStoreIcon />
								</span>
							</button>,
						]
					: []),
				...trailingModes.map(renderModeTab),
			]}
		</>
	);

	const settingsButton = (
		<button
			type="button"
			className={`app-bar-settings${activeApp === "settings" ? " app-bar-settings--active" : ""}`}
			data-usage-event="app-bar.set-active-app-26.click"
			onClick={() =>
				setActiveApp(activeApp === "settings" ? null : "settings")
			}
			title={settingsName}
			aria-label={settingsName}
		>
			{activeApp === "settings" && <span className="web-mobile-settings-close"><ShellIcon name="close" size={16} /></span>}
			<svg
				viewBox="0 0 20 20"
				fill="currentColor"
				width="16"
				height="16"
				aria-hidden="true"
			>
				<path
					fillRule="evenodd"
					d="M11.49 3.17c-.38-1.56-2.6-1.56-2.98 0a1.532 1.532 0 01-2.286.948c-1.372-.836-2.942.734-2.106 2.106.54.886.061 2.042-.947 2.287-1.561.379-1.561 2.6 0 2.978a1.532 1.532 0 01.947 2.287c-.836 1.372.734 2.942 2.106 2.106a1.532 1.532 0 012.287.947c.379 1.561 2.6 1.561 2.978 0a1.533 1.533 0 012.287-.947c1.372.836 2.942-.734 2.106-2.106a1.533 1.533 0 01.947-2.287c1.561-.379 1.561-2.6 0-2.978a1.532 1.532 0 01-.947-2.287c.836-1.372-.734-2.942-2.106-2.106a1.532 1.532 0 01-2.287-.947zM10 13a3 3 0 100-6 3 3 0 000 6z"
					clipRule="evenodd"
				/>
			</svg>
		</button>
	);

	if (homeCompact) {
		return (
			<div className="app-bar app-bar--home" data-music={widgets.music} data-music-side={widgets.side}>
				{activeApp && <button data-track-id="web.app-bar.app-return-home" type="button" className="app-bar-return" data-testid="app-return-home"
					aria-label={t("widget.home")} onClick={() => setActiveApp(null)}>
					<ShellIcon name="chevronLeft" />{t("widget.home")}
				</button>}
				{removeError && (
					<div role="alert" className="app-bar__remove-error">
						{removeError}
					</div>
				)}
				{musicPlayer}
				<div className="app-bar-home__capsule">
					<WidgetBar announcements={announcements} />
					<button
						type="button"
						className="app-bar-home__menu-btn"
						data-testid="web-home-drawer-btn"
						data-track-id="web.home.drawer"
						aria-haspopup="dialog"
						onClick={(event) => openWebHomeAppsDialog(event.currentTarget)}
					>
						<ActionArt name="app-drawer" size={32}><ShellIcon name="apps" size={22} /></ActionArt> {t("webHome.drawerTitle")}
					</button>
				</div>
			</div>
		);
	}

	return (
		<div className="app-bar">
			{removeError && (
				<div role="alert" className="app-bar__remove-error">
					{removeError}
				</div>
			)}
			<div className="app-bar-tabs" data-usage-event="app-bar.handle-tab-bar-context-menu-1.context" onContextMenu={handleTabBarContextMenu}>
				{tabItems}
				{(!paymentLinksHidden || isKioskDemo()) &&
					isKioskDemo() &&
					kioskStoreNotice &&
					createPortal(
						<div
							className="app-bar-url-dialog-overlay"
							role="dialog"
							aria-modal="true"
							aria-label={t("appbar.appStore")}
							onClick={() => setKioskStoreNotice(false)}
						>
							<div
								className="app-bar-url-dialog"
								role="document"
								onClick={(e) => e.stopPropagation()}
							>
								<p>{t("hardkoG1a.appBar.webStoreNotice")}</p>
								<button type="button" onClick={() => setKioskStoreNotice(false)}>
									{t("hardkoG1a.close")}
								</button>
							</div>
						</div>,
						document.body,
					)}
				{/* WO-03: Hide browser shortcuts, which are disabled in web mode. */}
				{!isWeb &&
					browserShortcuts.map((shortcut) => (
					<div
						key={shortcut.url}
						className={`app-bar-tab-wrapper${dragOverUrl === shortcut.url ? " app-bar-tab-wrapper--drag-over" : ""}`}
						data-browser-shortcut={shortcut.url}
						draggable={editMode}
						onDragStart={
							editMode ? () => handleDragStart(shortcut.url) : undefined
						}
						onDragOver={
							editMode ? (e) => handleDragOver(e, shortcut.url) : undefined
						}
						onDrop={editMode ? () => handleDrop(shortcut.url) : undefined}
						onDragEnd={editMode ? handleDragEnd : undefined}
					>
						<button
							type="button"
							className={`app-bar-tab app-bar-tab--shortcut${editMode ? " app-bar-tab--edit" : ""}`}
							title={
								editMode
									? t("hardkoG1a.appBar.changeIcon", { name: shortcut.title || shortcut.url })
									: shortcut.title || shortcut.url
							}
							data-usage-event="app-bar.open-icon-editor-8.click"
							onClick={() => {
								if (editMode) {
									openIconEditor(shortcut);
								} else {
									openBrowserShortcut(shortcut.url);
								}
							}}
						>
							{shortcut.iconUrl ? (
								<img
									className="app-bar-tab-favicon"
									src={shortcut.iconUrl}
									alt=""
									onError={(e) => {
										const img = e.currentTarget;
										const fallback = extractInitial(shortcut);
										img.replaceWith(
											Object.assign(document.createElement("span"), {
												className: "app-bar-tab-icon app-bar-tab-icon--initial",
												textContent: fallback,
											}),
										);
									}}
								/>
							) : (
								<span className="app-bar-tab-icon app-bar-tab-icon--initial">
									{extractInitial(shortcut)}
								</span>
							)}
						</button>
						{editMode && (
							<button
								type="button"
								className="app-bar-tab-remove app-bar-tab-remove--shortcut"
								title={t("hardkoG1a.appBar.deleteShortcut")}
								data-usage-event="app-bar.stop-propagation-9.click"
								onClick={(e) => {
									e.stopPropagation();
									removeBrowserShortcut(shortcut.url)
										.then(setBrowserShortcuts)
										.catch(() => {});
								}}
							>
								<ShellIcon name="close" size={14} />
							</button>
						)}
					</div>
				))}
			</div>
			{ctxMenu &&
				createPortal(
					<div
						ref={ctxMenuRef}
						className="app-bar-ctx-menu"
						style={{
							left: Math.max(
								0,
								Math.min(
									ctxMenu.x,
									Math.max(
										0,
										(typeof window !== "undefined" ? window.innerWidth : 1024) -
											180,
									),
								),
							),
							top: Math.max(
								0,
								Math.min(
									ctxMenu.y,
									Math.max(
										0,
										(typeof window !== "undefined" ? window.innerHeight : 768) -
											100,
									),
								),
							),
						}}
					>
						{ctxMenu.shortcutUrl && (
							<button
								type="button"
								className="app-bar-ctx-menu__item app-bar-ctx-menu__item--danger"
								data-usage-event="app-bar.handle-ctx-remove-shortcut-10.click"
								onClick={handleCtxRemoveShortcut}
							>
								{t("appbar.removeShortcut")}
							</button>
						)}
						{ctxMenu.appId && (
							<>
								{isMiniAppRunning(
									ctxMenu.appId,
									activeApp,
									activatedApps,
									closedApps,
								) && (
									<>
										<button
											type="button"
											className="app-bar-ctx-menu__item"
											onClick={handleCtxCloseApp}
										>
											{t("appbar.closeApp")}
										</button>
										<div
											className="app-bar-ctx-menu__divider"
											role="separator"
										/>
									</>
								)}
								{ctxMenu.builtIn ? (
									<button
										type="button"
										className="app-bar-ctx-menu__item app-bar-ctx-menu__item--disabled"
										disabled
										data-testid="app-bar-ctx-builtin-notice"
									>
										{t("appbar.builtInCannotRemove")}
									</button>
								) : (
									<button
										type="button"
										className="app-bar-ctx-menu__item app-bar-ctx-menu__item--danger"
										data-usage-event="app-bar.handle-ctx-remove-app-11.click"
										onClick={handleCtxRemoveApp}
									>
										{t("appbar.removeApp")}
									</button>
								)}
							</>
						)}
					</div>,
					document.body,
				)}
			{addUrlDialog &&
				createPortal(
					<div
						className="app-bar-url-dialog-overlay"
						data-usage-event="app-bar.set-add-url-dialog-12.click"
						onClick={() => setAddUrlDialog(false)}
					>
						<div
							className="app-bar-url-dialog"
							data-usage-event="app-bar.stop-propagation-13.click"
							onClick={(e) => e.stopPropagation()}
						>
							<button
								type="button"
								className="app-bar-url-dialog__section"
								data-usage-event="app-bar.set-add-url-dialog-14.click"
								onClick={() => {
									setAddUrlDialog(false);
									setUrlInputDialog(true);
								}}
							>
								<span className="app-bar-url-dialog__section-icon"><ShellIcon name="globe" /></span>
								<div className="app-bar-url-dialog__section-text">
									<strong>{t("appbar.addShortcut")}</strong>
									<span>{t("appbar.addShortcutDesc")}</span>
								</div>
							</button>
							<button
								type="button"
								className="app-bar-url-dialog__section"
								data-usage-event="app-bar.set-add-url-dialog-15.click"
								onClick={() => {
									setAddUrlDialog(false);
									onAddApp?.();
								}}
							>
								<span className="app-bar-url-dialog__section-icon"><ShellIcon name="phone" /></span>
								<div className="app-bar-url-dialog__section-text">
									<strong>{t("appbar.addApp")}</strong>
									<span>{t("appbar.addAppDesc")}</span>
								</div>
							</button>
							<button
								type="button"
								className="app-bar-url-dialog__section"
								data-usage-event="app-bar.set-add-url-dialog-16.click"
								onClick={() => {
									setAddUrlDialog(false);
									setEditMode(true);
								}}
							>
								<span className="app-bar-url-dialog__section-icon"><ShellIcon name="archive" /></span>
								<div className="app-bar-url-dialog__section-text">
									<strong>{t("appbar.manageApps")}</strong>
									<span>{t("appbar.manageAppsDesc")}</span>
								</div>
							</button>
							{!paymentLinksHidden && (
								<button
									type="button"
									className="app-bar-url-dialog__section"
									data-usage-event="app-bar.set-add-url-dialog-17.click"
									onClick={() => {
										setAddUrlDialog(false);
										void openAppStore();
									}}
								>
									<span
										className="app-bar-url-dialog__section-icon"
										aria-hidden="true"
									>
										<AppStoreIcon />
									</span>
									<div className="app-bar-url-dialog__section-text">
										<strong>{t("appbar.appStore")}</strong>
										<span>{t("appbar.appStoreDesc")}</span>
									</div>
								</button>
							)}
						</div>
					</div>,
					document.body,
				)}
			{urlInputDialog &&
				createPortal(
					<div
						className="app-bar-url-dialog-overlay"
						data-usage-event="app-bar.set-url-input-dialog-18.click"
						onClick={() => setUrlInputDialog(false)}
					>
						<form
							className="app-bar-url-dialog"
							data-usage-event="app-bar.stop-propagation-19.click"
							onClick={(e) => e.stopPropagation()}
							onSubmit={(e) => {
								e.preventDefault();
								handleAddUrlSubmit();
							}}
						>
							<input
								type="text"
								className="app-bar-url-dialog__input"
								value={addUrlInput}
								onChange={(e) => setAddUrlInput(e.target.value)}
								placeholder={t("appbar.enterUrl")}
								autoFocus
							/>
							<div className="app-bar-url-dialog__btns">
								<button
									type="button"
									className="app-bar-url-dialog__btn"
									data-usage-event="app-bar.set-url-input-dialog-20.click"
									onClick={() => setUrlInputDialog(false)}
								>
									{t("settings.cancel")}
								</button>
								<button
									type="submit"
									className="app-bar-url-dialog__btn app-bar-url-dialog__btn--primary"
								>
									{t("settings.save")}
								</button>
							</div>
						</form>
					</div>,
					document.body,
				)}
			{/* WO-03: Hide app installation and shortcut controls in web mode. */}
			{!isWeb && (
				<button
					type="button"
					className="app-bar-add"
					data-usage-event="app-bar.set-add-url-dialog-21.click"
					onClick={() => setAddUrlDialog(true)}
					title={t("appbar.addItem")}
				>
					<ShellIcon name="plus" size={18} />
				</button>
			)}
			{!isWeb && (editMode || browserShortcuts.length > 0) && (
				<button
					type="button"
					className={`app-bar-edit${editMode ? " app-bar-edit--active" : ""}`}
					data-usage-event="app-bar.set-edit-mode-22.click"
					onClick={() => {
						setEditMode((v) => !v);
						setIconEditing(null);
					}}
					title={editMode ? t("hardkoG1a.appBar.editDone") : t("hardkoG1a.appBar.edit")}
				>
					{editMode ? <ShellIcon name="check" size={16} /> : <ShellIcon name="edit" size={16} />}
				</button>
			)}
			{iconEditing &&
				createPortal(
					<div
						className="app-bar-url-dialog-overlay"
						data-usage-event="app-bar.set-icon-editing-23.click"
						onClick={() => setIconEditing(null)}
					>
						<form
							className="app-bar-url-dialog"
							data-usage-event="app-bar.stop-propagation-24.click"
							onClick={(e) => e.stopPropagation()}
							onSubmit={(e) => {
								e.preventDefault();
								void handleIconSave();
							}}
						>
							<div
								className="app-bar-url-dialog__section-text"
								style={{ padding: "0 0 8px" }}
							>
								<strong>{iconEditing.title || iconEditing.url}</strong>
							</div>
							<input
								type="text"
								className="app-bar-url-dialog__input"
								value={iconInput}
								onChange={(e) => setIconInput(e.target.value)}
								placeholder={t("hardkoG1a.appBar.shortcutIconPlaceholder")}
								autoFocus
							/>
							<div className="app-bar-url-dialog__btns">
								<button
									type="button"
									className="app-bar-url-dialog__btn"
									data-usage-event="app-bar.set-icon-editing-25.click"
									onClick={() => setIconEditing(null)}
								>
									{t("settings.cancel")}
								</button>
								<button
									type="submit"
									className="app-bar-url-dialog__btn app-bar-url-dialog__btn--primary"
								>
									{t("settings.save")}
								</button>
							</div>
						</form>
					</div>,
					document.body,
				)}
			{(!isWeb || isKioskDemo()) && <WebRuntimeHarnessBar />}
			{(!isWeb || isKioskDemo()) && <WebCreditChip />}
			{musicPlayer}
			{settingsButton}
		</div>
	);
}
