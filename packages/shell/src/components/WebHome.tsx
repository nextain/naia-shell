import { ActionArt } from "./ActionArt";
import "./WebHomeDrawer.css";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { CHARCARD_APP_ID } from "../lib/charcard-chat-start";
import { toggleWebCharacterCard } from "./WebRuntimeHarnessBar";
import { NAIA_WEB_BASE_URL } from "../lib/config";
import {
	paymentLinksHiddenNow,
	usePaymentLinksHidden,
} from "../lib/distribution";
import { getLocale, t } from "../lib/i18n";
import { isKioskDemo } from "../lib/kiosk-demo/flag";
import { removeInstalledApp } from "../lib/app-loader";
import { STAGE1_HOSTED_BY_ID } from "../lib/app-catalog";
import { appRegistry } from "../lib/app-registry";
import { getPlatformAppStoreAdapter } from "../lib/app-store-adapter";
import { AppArt } from "./IconPack";
import { useAppStore } from "../stores/app";
import { AppStoreIcon } from "./AppStoreIcon";
import { ShellIcon } from "./ShellIcon";
import {
	WEB_HOME_ACTION_MUSIC,
	WEB_HOME_ACTION_STORE,
	WEB_HOME_PINS_STORAGE_KEY,
	isWebHomeSuggestedApp,
	moveWebHomePin,
	readStoredWebHomePins,
	reorderWebHomePins,
	resolveWebHomePins,
	toggleWebHomePin,
	writeWebHomePins,
} from "../lib/web-home-pins";

export interface WebHomeEntry {
	id: string;
	label: string;
	icon: React.ReactNode;
	kind: "app" | "action";
	action?: "store" | "music";
	active: boolean;
}

/** 홈의 모든 앱 서랍을 여는 요청. 단일 다이얼로그 호스트가 받는다. */
export const WEB_HOME_SHOW_CARD_LIBRARY = "naia:show-card-library";
export const WEB_HOME_OPEN_APPS_EVENT = "naia:open-all-apps";
/** 홈의 시작 안내(웰컴 가이드) 대화를 여는 요청. 단일 도움말 호스트가 받는다. */
export const WEB_HOME_OPEN_HELP_EVENT = "naia:open-web-home-help";

export interface WebHomeOpenDialogDetail {
	opener?: Element | null;
}

export function openWebHomeAppsDialog(opener?: Element | null): void {
	window.dispatchEvent(
		new CustomEvent<WebHomeOpenDialogDetail>(WEB_HOME_OPEN_APPS_EVENT, {
			detail: { opener: opener ?? document.activeElement },
		}),
	);
}

export function openWebHomeHelp(opener?: Element | null): void {
	window.dispatchEvent(
		new CustomEvent<WebHomeOpenDialogDetail>(WEB_HOME_OPEN_HELP_EVENT, {
			detail: { opener: opener ?? document.activeElement },
		}),
	);
}

function useNowTick(intervalMs = 10000): Date {
	const [now, setNow] = useState(() => new Date());
	useEffect(() => {
		const timer = window.setInterval(() => setNow(new Date()), intervalMs);
		return () => window.clearInterval(timer);
	}, [intervalMs]);
	return now;
}

export function openWebHomeStore(): void {
	if (paymentLinksHiddenNow() || isKioskDemo()) return;
	if (appRegistry.get("naia-discover")) {
		useAppStore.getState().setActiveApp("naia-discover");
		return;
	}
	const storeUrl = `${NAIA_WEB_BASE_URL.replace(/\/$/u, "")}/${getLocale()}/apps`;
	void getPlatformAppStoreAdapter().openStoreSurface(storeUrl);
}

export { getWebHomeTileArtUrl } from "./IconPack";

export function WebHomeTileIcon({ entry }: { entry: WebHomeEntry }) {
	return <AppArt id={entry.id}>{entry.icon}</AppArt>;
}

export function useWebHomeEntries(activeApp: string | null): WebHomeEntry[] {
	const paymentLinksHidden = usePaymentLinksHidden();
	// appListVersion drives rebuilds on runtime install/remove.
	const appListVersion = useAppStore((state) => state.appListVersion);
	return useMemo(() => {
		void appListVersion;
		const kiosk = isKioskDemo();
		const entries: WebHomeEntry[] = [
			{
				id: "workspace",
				label: t("webExplorer.title"),
				icon: <ShellIcon name="folder" />,
				kind: "app",
				active: activeApp === "workspace",
			},
			{
				id: CHARCARD_APP_ID,
				label: t("characterTheme.cardsTitle"),
				icon: <ShellIcon name="card" />,
				kind: "app",
				active: activeApp === CHARCARD_APP_ID,
			},
			{
				id: "settings",
				label: t("settings.title"),
				icon: <ShellIcon name="gear" />,
				kind: "app",
				active: activeApp === "settings",
			},
		];
		for (const app of appRegistry.list()) {
			// 캐릭터 카드는 위 고정 항목으로 두어 키·표시가 겹치지 않게 한다.
			if (
				["avatar", "settings", "browser", "workspace", "music", "naia-discover", CHARCARD_APP_ID].includes(
					app.id,
				)
			)
				continue;
			if (kiosk && (app.id === "projects" || app.id === "ax-dashboard" || app.id === "local-bridge")) continue;
			entries.push({
				id: app.id,
				label: app.names?.[getLocale()] ?? app.name,
				icon: app.id === "land.naia.studio" ? <ShellIcon name="spark" /> :
					app.id === "projects" ? <ShellIcon name="tasks" /> :
					app.id === "schedule" ? <ShellIcon name="calendar" /> :
					app.id === "clock" ? <span aria-hidden>◷</span> :
					app.iconSvg ? (
					<img
						aria-hidden="true"
						alt=""
						draggable={false}
						src={`data:image/svg+xml,${encodeURIComponent(app.iconSvg)}`}
					/>
				) : (
					<ShellIcon name="archive" />
				),
				kind: "app",
				active: activeApp === app.id,
			});
		}
		if (!paymentLinksHidden && !kiosk) {
			entries.push({
				id: WEB_HOME_ACTION_STORE,
				label: t("appbar.appStore"),
				icon: <AppStoreIcon />,
				kind: "action",
				action: "store",
				active: false,
			});
		}
		entries.push({
			id: WEB_HOME_ACTION_MUSIC,
			label: t("webHome.musicLabel"),
			icon: <ShellIcon name="music" />,
			kind: "action",
			action: "music",
			active: false,
		});
		return entries;
	}, [activeApp, appListVersion, paymentLinksHidden]);
}

export function openWebHomeEntry(entry: WebHomeEntry): void {
	if (entry.kind === "action") {
		if (entry.action === "store") openWebHomeStore();
		else if (appRegistry.get("music")) useAppStore.getState().setActiveApp("music");
		else window.dispatchEvent(new CustomEvent("naia:bgm-toggle"));
		return;
	}
	if (entry.id === CHARCARD_APP_ID) {
		const state = useAppStore.getState();
		if (state.activeAppContextOwnerId === CHARCARD_APP_ID &&
			state.activeAppContext?.type === "charcard") {
			state.setActiveApp(CHARCARD_APP_ID);
			window.dispatchEvent(new Event(WEB_HOME_SHOW_CARD_LIBRARY));
			return;
		}
		void toggleWebCharacterCard();
		return;
	}
	useAppStore.getState().setActiveApp(entry.id);
}

export interface WebHomeAppsDialogProps {
	open: boolean;
	onClose: () => void;
	onOpenInstall?: () => void;
	pins: string[];
	onTogglePin: (appId: string) => void;
	/** 닫을 때 초점을 되돌릴 자리. 없으면 열린 때의 활성 요소를 쓴다. */
	opener?: Element | null;
}

/** 내장 앱·특수 동작을 제외한 실제 설치 앱만 제거(uninstall)할 수 있다. */
export function canUninstallWebHomeApp(appId: string): boolean {
	if (
		appId === "workspace" ||
		appId === "settings" ||
		appId === CHARCARD_APP_ID ||
		appId.startsWith("web-home-action:")
	) {
		return false;
	}
	const app = appRegistry.get(appId);
	if (!app) return false;
	if (app.builtIn === true) return false;
	if (STAGE1_HOSTED_BY_ID.get(appId)?.nativeBuiltIn) return false;
	return app.source === "installed" || app.builtIn === false;
}

/** Cycle Tab within the active home dialog, including after filtering its list. */
export function cycleWebHomeFocus(event: KeyboardEvent, anchor: HTMLElement | null) {
	if (event.key !== "Tab") return;
	const dialog = anchor?.closest('[role="dialog"]');
	if (!dialog) return;
	const controls = Array.from(
		dialog.querySelectorAll<HTMLElement>("button, input, a[href], [tabindex]"),
	).filter((el) => el.tabIndex >= 0 && !el.matches(":disabled, [hidden], input[type=hidden]"));
	const first = controls[0];
	const last = controls[controls.length - 1];
	if (!first || !last) return;
	if (!dialog.contains(document.activeElement) ||
		document.activeElement === (event.shiftKey ? first : last)) {
		event.preventDefault();
		(event.shiftKey ? last : first).focus();
	}
}

/** 대화상자를 닫은 뒤 초점을 되돌릴 자리. 호출자가 사라졌을 때의 대비책. */
export function focusWebHomeOpenerFallback(opener: Element | null): void {
	if (opener instanceof HTMLElement && opener.isConnected) {
		opener.focus({ preventScroll: true });
		return;
	}
	document
		.querySelector<HTMLElement>(
			'[data-testid="web-home-all-apps-btn"], [data-testid="web-mobile-menu-trigger"], [data-testid="web-home-drawer-btn"]',
		)
		?.focus({ preventScroll: true });
}

/**
 * 모든 앱 보기: 등록된 프리로드 전체를 같은 목록에서 열고 고정한다.
 * 설치와 고정은 분리 — 고정은 바로가기일 뿐 설치·권리를 바꾸지 않는다.
 * 검색창과 닫기는 고정하고, 결과 안에서 고정 토글을 노출한다.
 */
export function WebHomeAppsDialog(props: WebHomeAppsDialogProps) {
	const { open, onClose, pins, onTogglePin, opener } = props;
	const activeApp = useAppStore((state) => state.activeApp);
	const entries = useWebHomeEntries(activeApp);
	const closeRef = useRef<HTMLButtonElement>(null);
	const openerRef = useRef<Element | null>(null);
	const [query, setQuery] = useState("");
	const [pinning, setPinning] = useState(false);
	const [deleting, setDeleting] = useState(false);
	const [uninstallingId, setUninstallingId] = useState<string | null>(null);
	const pinTarget = useRef<HTMLButtonElement | null>(null);
	const searchRef = useRef<HTMLInputElement>(null);

	const handleUninstall = async (appId: string) => {
		if (!canUninstallWebHomeApp(appId) || uninstallingId) return;
		if (
			typeof globalThis.confirm === "function" &&
			!globalThis.confirm(t("apps.removeConfirm"))
		) {
			return;
		}
		setUninstallingId(appId);
		try {
			await removeInstalledApp(appId);
			if (pins.includes(appId)) onTogglePin(appId);
		} catch (error) {
			console.error("[WebHome] failed to remove installed app:", appId, error);
		} finally {
			setUninstallingId(null);
		}
	};

	// Moving a focused row in the sorted list can blur it in Chromium.
	useLayoutEffect(() => {
		const button = pinTarget.current;
		pinTarget.current = null;
		if (!open || !button) return;
		(button.isConnected ? button : searchRef.current)?.focus();
	}, [open, pins]);

	useEffect(() => {
		if (!open) return;
		openerRef.current = opener ?? document.activeElement;
		setQuery("");
		setPinning(false);
		setDeleting(false);
		closeRef.current?.focus({ preventScroll: true });
		const onKey = (event: KeyboardEvent) => {
			cycleWebHomeFocus(event, closeRef.current);
			if (event.key === "Escape") {
				event.stopPropagation();
				onClose();
			}
		};
		window.addEventListener("keydown", onKey, true);
		return () => {
			window.removeEventListener("keydown", onKey, true);
			focusWebHomeOpenerFallback(openerRef.current);
		};
	}, [open, onClose, opener]);

	// 새 추천에 올리지 않는 앱(ax-dashboard·출시 예정)은 고정·활성된
	// 기존 경로일 때만 예외로 보여준다. `isWebHomeSuggestedApp` 규칙과 같다.
	const allowedEntries = useMemo(
		() =>
			entries.filter(
				(entry) =>
					isWebHomeSuggestedApp(entry.id) ||
					pins.includes(entry.id) ||
					entry.active,
			),
		[entries, pins],
	);
	// 고정을 먼저 같은 핀 순서대로 두고 나머지는 기존 순서를 유지한다.
	// 데스크톱·모바일이 같은 패널·같은 원시를 공유한다.
	const orderedEntries = useMemo(() => {
		const order = new Map(pins.map((id, index) => [id, index] as const));
		return [...allowedEntries].sort(
			(a, b) =>
				(order.get(a.id) ?? Number.POSITIVE_INFINITY) -
				(order.get(b.id) ?? Number.POSITIVE_INFINITY),
		);
	}, [allowedEntries, pins]);

	const visibleEntries = useMemo(() => {
		const needle = query.trim().toLocaleLowerCase(getLocale());
		if (!needle) return orderedEntries;
		return orderedEntries.filter((entry) =>
			entry.label.toLocaleLowerCase(getLocale()).includes(needle),
		);
	}, [orderedEntries, query]);

	if (!open) return null;
	return (
		<div
			className="web-home-dialog-overlay"
			data-testid="web-home-apps-dialog-overlay"
			onClick={onClose}
		>
			<div
				className="web-home-dialog"
				role="dialog"
				aria-modal="true"
				aria-labelledby="web-home-dialog-title"
				data-testid="web-home-apps-dialog"
				onClick={(event) => event.stopPropagation()}
			>
				<div className="web-home-dialog-head">
					<h2 id="web-home-dialog-title" tabIndex={-1}>
						{t("webHome.drawerTitle")}
					</h2>
					<button
						data-track-id="web.web-home.web-home-drawer-edit"
						type="button"
						className="web-home-drawer-edit"
						data-testid="web-home-drawer-edit"
						aria-pressed={pinning}
						onClick={() =>
							setPinning((v) => {
								const next = !v;
								if (next) setDeleting(false);
								return next;
							})
						}
					>
						<ShellIcon name={pinning ? "check" : "pin"} size={18} />
						{t(pinning ? "webHome.editDone" : "design.drawerPin")}
					</button>
					<button
						data-track-id="web.web-home.web-home-drawer-delete"
						type="button"
						className="web-home-drawer-edit web-home-drawer-delete"
						data-testid="web-home-drawer-delete"
						aria-pressed={deleting}
						onClick={() =>
							setDeleting((v) => {
								const next = !v;
								if (next) setPinning(false);
								return next;
							})
						}
					>
						<ShellIcon name={deleting ? "check" : "close"} size={18} />
						{t(deleting ? "webHome.editDone" : "webHome.deleteApps")}
					</button>
					<button
						ref={closeRef}
						type="button"
						className="web-home-dialog-close"
						data-testid="web-home-apps-dialog-close"
						data-track-id="web.home.dialog-close"
						aria-label={t("hardkoG1a.close")}
						onClick={onClose}
					>
						<ShellIcon name="close" size={18} />
					</button>
				</div>
				<div className="web-home-dialog-search">
					<ActionArt name="search" size={28}>
					<svg aria-hidden="true" width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round">
						<circle cx="10.5" cy="10.5" r="7" /><path d="m16 16 5 5" />
					</svg>
					</ActionArt>
					<label
						className="web-home-dialog-search-label"
						htmlFor="web-home-dialog-search-input"
					>
						{t("webHome.searchApps")}
					</label>
					<input
						ref={searchRef}
						id="web-home-dialog-search-input"
						type="search"
						className="web-home-dialog-search-input"
						data-testid="web-home-dialog-search"
						placeholder={t("webHome.searchAppsPlaceholder")}
						value={query}
						onChange={(event) => setQuery(event.target.value)}
					/>
				</div>
				{visibleEntries.length === 0 ? (
					<p
						className="web-home-dialog-empty"
						data-testid="web-home-dialog-empty"
					>
						{t("webHome.noSearchResults")}
					</p>
				) : (
					<ul className="web-home-dialog-list">
						{visibleEntries.map((entry) => {
							const pinned = pins.includes(entry.id);
							const uninstallable = canUninstallWebHomeApp(entry.id);
							return (
								<li key={entry.id} className="web-home-dialog-row">
									<button
										type="button"
										className="web-home-dialog-open"
										data-testid={`web-home-dialog-open-${entry.id}`}
										data-track-id={`web.home.dialog-open.${entry.id}`}
										aria-current={entry.active ? "true" : undefined}
										onClick={() => {
											openWebHomeEntry(entry);
											onClose();
										}}
									>
										<span className="web-home-tile-icon">
											<WebHomeTileIcon entry={entry} />
										</span>
										<span className="web-home-dialog-label">{entry.label}</span>
									</button>
									<button
										type="button"
										className="web-home-pin" hidden={!pinning}
										data-testid={`web-home-dialog-pin-${entry.id}`}
										data-track-id={`web.home.dialog-pin.${entry.id}`}
										aria-pressed={pinned}
										aria-label={`${t(pinned ? "webHome.unpin" : "webHome.pin")}: ${entry.label}`}
										title={t(pinned ? "webHome.unpin" : "webHome.pin")}
										onClick={(event) => {
											pinTarget.current = event.currentTarget;
											onTogglePin(entry.id);
										}}
									>
										<ShellIcon name="pin" size={16} filled={pinned} />
									</button>
									{deleting && uninstallable && (
										<button
											type="button"
											className="web-home-badge-close web-home-dialog-uninstall-badge"
											data-testid={`web-home-dialog-uninstall-${entry.id}`}
											data-track-id={`web.home.dialog-uninstall.${entry.id}`}
											aria-label={`${t("appbar.removeApp")}: ${entry.label}`}
											title={t("appbar.removeApp")}
											disabled={uninstallingId === entry.id}
											onClick={() => void handleUninstall(entry.id)}
										>
											×
										</button>
									)}
								</li>
							);
						})}
					</ul>
				)}
			</div>
		</div>
	);
}

/**
 * 모든 앱 대화상자의 단일 호스트. 웹 홈의 [모든 앱] 단추와 좁은 화면
 * 메뉴가 같은 `naia:open-all-apps` 사건으로 이 호스트 하나만 연다.
 * AppMainContent가 웹 모드에서 한 번만 마운트한다.
 */
export function WebHomeAppsDialogHost(props: { onOpenInstall?: () => void }) {
	const [open, setOpen] = useState(false);
	const [opener, setOpener] = useState<Element | null>(null);
	const { pins, togglePin } = useWebHomePinState();
	const closeDialog = useCallback(() => setOpen(false), []);

	useEffect(() => {
		const onOpenEvent = (event: Event) => {
			const detail = (event as CustomEvent<WebHomeOpenDialogDetail>).detail;
			setOpener(detail?.opener ?? document.activeElement);
			setOpen(true);
		};
		window.addEventListener(WEB_HOME_OPEN_APPS_EVENT, onOpenEvent);
		return () =>
			window.removeEventListener(WEB_HOME_OPEN_APPS_EVENT, onOpenEvent);
	}, []);

	return (
		<WebHomeAppsDialog
			open={open}
			onClose={closeDialog}
			onOpenInstall={props.onOpenInstall}
			pins={pins}
			onTogglePin={togglePin}
			opener={opener}
		/>
	);
}

export interface WebHomeProps {
	/** 홈으로 돌아왔을 때 제목으로 초점을 옮기기 위한 신호. */
	homeFocusSignal: number;
}

// The drawer is a portal and can outlive Home. Storage events cover other
// tabs only. Share local changes immediately, even when persistence fails.
const pinSubscribers = new Set<(value: string[] | null) => void>();
let sessionPins: string[] | null = null;

function publishPins(value: string[] | null) {
	sessionPins = value;
	for (const update of pinSubscribers) update(value);
}

function syncStoredPins(event: StorageEvent) {
	if (event.key === WEB_HOME_PINS_STORAGE_KEY || event.key === null) {
		publishPins(readStoredWebHomePins());
	}
}

function useWebHomePinsState(registeredIds: ReadonlySet<string>) {
	const [stored, setStored] = useState<string[] | null>(() =>
		pinSubscribers.size ? sessionPins : readStoredWebHomePins(),
	);
	useEffect(() => {
		if (pinSubscribers.size === 0) {
			sessionPins = readStoredWebHomePins();
			window.addEventListener("storage", syncStoredPins);
		}
		pinSubscribers.add(setStored);
		setStored(sessionPins);
		return () => {
			pinSubscribers.delete(setStored);
			if (pinSubscribers.size === 0) {
				window.removeEventListener("storage", syncStoredPins);
				sessionPins = null;
			}
		};
	}, []);
	const pins = useMemo(
		() => resolveWebHomePins(stored, registeredIds),
		[stored, registeredIds],
	);
	const save = (value: string[]) => {
		writeWebHomePins(value);
		publishPins(value);
	};
	const togglePin = (appId: string) => {
		const base = sessionPins ?? resolveWebHomePins(null, registeredIds);
		save(toggleWebHomePin(base, appId));
	};
	const replacePins = (next: string[]) => save(resolveWebHomePins(next, registeredIds));
	return { pins, togglePin, replacePins };
}

export function useWebHomePinState() {
	const activeApp = useAppStore((state) => state.activeApp);
	const entries = useWebHomeEntries(activeApp);
	const registeredIds = useMemo(
		() => new Set(entries.filter((entry) => entry.kind === "app").map((entry) => entry.id)),
		[entries],
	);
	return useWebHomePinsState(registeredIds);
}

/**
 * SP-H 웹 홈 (웹 전용). 오른쪽에 시계와 고정 앱 묶음을 둔다.
 * 타일은 열기 전용이며, 고정 관리는 편집 모드와 모든 앱 서랍에서만 한다.
 * 중앙은 여백으로 남긴다.
 */
export function WebHome(props: WebHomeProps) {
	const { homeFocusSignal } = props;
	const activeApp = useAppStore((state) => state.activeApp);
	const entries = useWebHomeEntries(activeApp);
	const byId = useMemo(() => new Map(entries.map((entry) => [entry.id, entry])), [entries]);
	const registeredIds = useMemo(
		() => new Set(entries.filter((entry) => entry.kind === "app").map((entry) => entry.id)),
		[entries],
	);
	const { pins, replacePins } = useWebHomePinsState(registeredIds);
	const [editDraft, setEditDraft] = useState<string[] | null>(null);
	const [draggedPinId, setDraggedPinId] = useState<string | null>(null);
	const headingRef = useRef<HTMLHeadingElement>(null);
	const editDoneRef = useRef<HTMLButtonElement>(null);
	const now = useNowTick();
	const locale = getLocale();

	useEffect(() => {
		if (homeFocusSignal > 0) {
			headingRef.current?.focus({ preventScroll: true });
		}
	}, [homeFocusSignal]);

	const editing = editDraft !== null;
	useEffect(() => {
		if (editing) {
			editDoneRef.current?.focus({ preventScroll: true });
		}
	}, [editing]);

	const timeText = useMemo(() => {
		try {
			return new Intl.DateTimeFormat(locale, { hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(now);
		} catch {
			return `${now.getHours()}:${String(now.getMinutes()).padStart(2, "0")}`;
		}
	}, [locale, now]);
	const dateText = useMemo(() => {
		try {
			return new Intl.DateTimeFormat(locale, {
				month: "long",
				day: "numeric",
				weekday: "short",
			}).format(now);
		} catch {
			return "";
		}
	}, [locale, now]);

	const visiblePins = editing ? (editDraft as string[]) : pins;
	const visibleEntries = visiblePins
		.map((id) => byId.get(id))
		.filter((entry): entry is WebHomeEntry => Boolean(entry));

	const startEdit = () => {
		setDraggedPinId(null);
		setEditDraft([...pins]);
	};
	const cancelEdit = () => {
		setDraggedPinId(null);
		setEditDraft(null);
	};
	const finishEdit = () => {
		if (editDraft !== null) replacePins(editDraft);
		setDraggedPinId(null);
		setEditDraft(null);
	};
	const removeFromDraft = (appId: string) => {
		setEditDraft((draft) => (draft ?? []).filter((id) => id !== appId));
	};
	const moveDraftPin = (appId: string, delta: -1 | 1) => {
		setEditDraft((draft) => (draft ? moveWebHomePin(draft, appId, delta) : draft));
	};
	const reorderDraftPin = (fromId: string, toId: string) => {
		setEditDraft((draft) => (draft ? reorderWebHomePins(draft, fromId, toId) : draft));
	};

	return (
		<section
			className="web-home"
			data-testid="web-home"
			aria-labelledby="web-home-title"
		>
			<div className="web-home-cluster">
				<button
					type="button"
					className="web-home-clock"
					data-track-id="web.home.clock"
					onClick={() => useAppStore.getState().setActiveApp("clock")}
					aria-label={t("widget.clock") + " · " + timeText}
					data-testid="web-home-clock"
				>
					<time dir="ltr" dateTime={now.toISOString()}>{timeText}</time>
					{dateText && <span className="web-home-date">{dateText}</span>}
				</button>
				<div className="web-home-actions">
					<button
						type="button"
						className="web-home-all-apps"
						data-testid="web-home-all-apps-btn"
						data-track-id="web.home.all-apps"
						disabled={editing}
						onClick={(event) => openWebHomeAppsDialog(event.currentTarget)}
					>
						<ActionArt name="app-drawer"><ShellIcon name="apps" /></ActionArt> {t("webHome.allApps")}
					</button>
					{editing ? (
						<>
							<button
								ref={editDoneRef}
								type="button"
								className="web-home-edit-done"
								data-testid="web-home-edit-done"
								data-track-id="web.home.edit-done"
								onClick={finishEdit}
							>
								{t("webHome.editDone")}
							</button>
							<button
								type="button"
								className="web-home-edit-cancel"
								data-testid="web-home-edit-cancel"
								data-track-id="web.home.edit-cancel"
								onClick={cancelEdit}
							>
								{t("webHome.editCancel")}
							</button>
						</>
					) : (
						<button
							type="button"
							className="web-home-edit"
							data-testid="web-home-edit-btn"
							data-track-id="web.home.edit"
							aria-pressed={false}
							onClick={startEdit}
						>
							{t("webHome.editHome")}
						</button>
					)}
				</div>
				<h2
					id="web-home-title"
					ref={headingRef}
					tabIndex={-1}
					className="web-home-title"
					data-testid="web-home-title"
				>
					{t("webHome.pinnedHeading")}
				</h2>
				{editing && (
					<p className="web-home-edit-hint" data-testid="web-home-edit-hint">
						{t("webHome.editingHint")}
					</p>
				)}
				{visibleEntries.length === 0 ? (
					<p className="web-home-empty" data-testid="web-home-empty">
						{t("webHome.emptyPinsHint")}
					</p>
				) : (
					<ul className="web-home-grid" aria-label={t("webHome.pinnedHeading")}>
						{visibleEntries.map((entry) => {
							return (
								<li key={entry.id} className="web-home-tile-wrap">
									{editing ? (
										<div
											className={`web-home-tile web-home-tile--editing${draggedPinId === entry.id ? " web-home-tile--dragging" : ""}`}
											data-testid={`web-home-tile-${entry.id}`}
											tabIndex={0}
											aria-label={entry.label}
											draggable
											onKeyDown={(event) => {
												if (event.key === "ArrowLeft") {
													event.preventDefault();
													moveDraftPin(entry.id, -1);
												} else if (event.key === "ArrowRight") {
													event.preventDefault();
													moveDraftPin(entry.id, 1);
												}
											}}
											onDragStart={(event) => {
												setDraggedPinId(entry.id);
												if (event.dataTransfer) {
													event.dataTransfer.effectAllowed = "move";
													event.dataTransfer.setData("text/plain", entry.id);
												}
											}}
											onDragOver={(event) => {
												event.preventDefault();
												if (event.dataTransfer) {
													event.dataTransfer.dropEffect = "move";
												}
											}}
											onDrop={(event) => {
												event.preventDefault();
												const fromId =
													draggedPinId ||
													event.dataTransfer?.getData("text/plain") ||
													"";
												if (fromId && fromId !== entry.id) {
													reorderDraftPin(fromId, entry.id);
												}
												setDraggedPinId(null);
											}}
											onDragEnd={() => setDraggedPinId(null)}
										>
											<button
												type="button"
												className="web-home-badge-close web-home-tile-unpin-badge"
												data-testid={`web-home-unpin-${entry.id}`}
												data-track-id={`web.home.unpin.${entry.id}`}
												aria-label={`${t("webHome.removeFromHome")}: ${entry.label}`}
												title={t("webHome.removeFromHome")}
												onClick={(event) => {
													event.stopPropagation();
													removeFromDraft(entry.id);
												}}
											>
												×
											</button>
											<span className="web-home-tile-icon">
												<WebHomeTileIcon entry={entry} />
											</span>
											<span className="web-home-tile-label">{entry.label}</span>
										</div>
									) : (
										<button
											type="button"
											className="web-home-tile"
											data-testid={`web-home-tile-${entry.id}`}
											data-track-id={`web.home.open.${entry.id}`}
											aria-current={entry.active ? "true" : undefined}
											title={entry.label}
											onClick={() => openWebHomeEntry(entry)}
										>
											<span className="web-home-tile-icon">
												<WebHomeTileIcon entry={entry} />
											</span>
											<span className="web-home-tile-label">{entry.label}</span>
										</button>
									)}
								</li>
							);
						})}
					</ul>
				)}
			</div>
		</section>
	);
}
