import { invoke } from "@tauri-apps/api/core";
import { create } from "zustand";
import type { AppContext } from "../lib/app-registry";
import { isKioskDemo } from "../lib/kiosk-demo/flag";
import { isWebMode, usesWebAgentCore } from "../lib/web-runtime/web-assets";
import { usage, usageAppScreen } from "../lib/usage-runtime";

/**
 * Resolve an initial built-in app id from a unified web/desktop-core SPA pathname.
 * Maps `/app/settings`, `/settings` -> `"settings"`, and `/app/local-bridge`,
 * `/local-bridge` -> `"local-bridge"`. Returns `null` for `/`, `/app`, or any other path.
 */
export function resolveInitialAppFromLocation(pathname?: string): string | null {
	const raw =
		typeof pathname === "string"
			? pathname
			: typeof window !== "undefined"
				? window.location.pathname
				: "";
	const normalized = raw.trim().replace(/\/+$/, "") || "/";
	if (normalized === "/app/settings" || normalized === "/settings") {
		return "settings";
	}
	if (normalized === "/app/local-bridge" || normalized === "/local-bridge") {
		return "local-bridge";
	}
	return null;
}

function requestBrowserVisibilitySync() {
	window.dispatchEvent(new Event("naia-browser-visibility-sync"));
}

/**
 * Context types that persist across app switches. These belong to always-on
 * UI (the app-bar BGM player) rather than a switchable app, so they must NOT
 * be cleared when the active app changes, and they live in a separate keyed
 * bucket so a transient app push can never overwrite them. See
 * `selectPromptAppContexts` for how they are merged into the system prompt.
 */
export const PERSISTENT_CONTEXT_TYPES: ReadonlySet<string> = new Set<string>([
	"bgm",
]);

interface AppState {
	/** Currently active app id. null = default avatar view. */
	activeApp: string | null;
	setActiveApp: (id: string | null) => void;
	/** Non-closed apps that have been activated in this session. */
	activatedApps: string[];
	/** Apps explicitly terminated via closeApp until opened again. */
	closedApps: string[];
	/** Per-app mount generation incremented on closeApp so reopening starts fresh. */
	appInstanceEpoch: Record<string, number>;
	/** Terminate an app instance (unmount keepAlive slot, clear owned context, return to desktop if active). */
	closeApp: (id: string) => void;
	/** Latest context pushed by the active (switchable) app. Cleared on switch. */
	activeAppContext: AppContext | null;
	/** App id that owns the current activeAppContext. Cleared on switch or null push. */
	activeAppContextOwnerId: string | null;
	/**
	 * Persistent contexts keyed by type (e.g. "bgm"). Survive app switches and
	 * are never overwritten by transient app pushes.
	 */
	persistentAppContexts: Record<string, AppContext>;
	/**
	 * Route a pushed context: persistent types (bgm) go to the keyed bucket,
	 * everything else replaces the single active-app slot. Passing null clears
	 * only the active slot (persistent contexts are unaffected).
	 */
	setActiveAppContext: (
		ctx: AppContext | null,
		ownerAppId?: string | null,
	) => void;
	/**
	 * Incremented whenever apps are installed or removed at runtime.
	 * AppBar and other consumers subscribe to rebuild their app list.
	 */
	appListVersion: number;
	bumpAppListVersion: () => void;
	/**
	 * Number of currently open HTML modals.
	 * When > 0, the browser webview is hidden to prevent it from overlapping.
	 */
	modalCount: number;
	pushModal: () => void;
	popModal: () => void;
	/** AI interference toggle: if true, AI can react to OS events. */
	aiInterferenceEnabled: boolean;
	setAiInterferenceEnabled: (enabled: boolean) => void;
	toggleAiInterferenceEnabled: () => void;
	/** Optional Settings sub-tab requested when opening the Settings view (e.g. "brain"). */
	requestedSettingsTab: string | null;
	setRequestedSettingsTab: (tab: string | null) => void;
	/** Narrow charcard deep-link focus: only "nva-manage" (avatar) or "theme-import" (persona). */
	requestedSettingsFocus: string | null;
	setRequestedSettingsFocus: (focus: string | null) => void;
	/** Trusted return target for a charcard deep-link (allowlisted app id). */
	requestedReturnApp: string | null;
	setRequestedReturnApp: (appId: string | null) => void;
	openSettingsTab: (
		tab: string,
		opts?: { focus?: string | null; returnApp?: string | null },
	) => void;
	/** TTS (text-to-speech) enabled toggle — persisted to config on change. */
	ttsEnabled: boolean;
	setTtsEnabled: (enabled: boolean) => void;
	toggleTtsEnabled: () => void;
}

const INITIAL_ACTIVE_APP = usesWebAgentCore()
	? resolveInitialAppFromLocation()
	: null;

export const useAppStore = create<AppState>((set, get) => ({
	activeApp: INITIAL_ACTIVE_APP,
	activatedApps: INITIAL_ACTIVE_APP ? [INITIAL_ACTIVE_APP] : [],
	closedApps: [],
	appInstanceEpoch: {},
	requestedSettingsTab: null,
	setRequestedSettingsTab: (tab) => set({ requestedSettingsTab: tab }),
	requestedSettingsFocus: null,
	setRequestedSettingsFocus: (focus) => set({ requestedSettingsFocus: focus }),
	requestedReturnApp: null,
	setRequestedReturnApp: (appId) => set({ requestedReturnApp: appId }),
	openSettingsTab: (tab, opts) => {
		// Preserve a single authorized charcard role across the charcard deep-link.
		// Navigation to settings from the card app must not silently drop the
		// hosted role: keep the charcard-owned context, restore it after the
		// switch, and remember where to return.
		const before = get();
		const preserved =
			before.activeAppContextOwnerId === "land.naia.charcard" &&
			before.activeAppContext?.type === "charcard"
				? {
						ctx: before.activeAppContext,
						owner: before.activeAppContextOwnerId,
					}
				: null;
		set({
			requestedSettingsTab: tab,
			requestedSettingsFocus: opts?.focus ?? null,
			requestedReturnApp: opts?.returnApp ?? null,
		});
		get().setActiveApp("settings");
		if (preserved?.ctx) {
			set({
				activeAppContext: preserved.ctx,
				activeAppContextOwnerId: preserved.owner,
			});
		}
	},
	setActiveApp: (id) => {
		if (
			(isWebMode() && id === "browser") ||
			(isKioskDemo() && id === "projects")
		) {
			return;
		}
		const state = get();
		const current = state.activeApp;
		if (current !== id) usage.record("app.screen.view", usageAppScreen(id));
		if (!isWebMode() && current === "browser" && id !== "browser") {
			invoke("browser_wv_hide").catch(() => {});
		}
		const nextActivated =
			id && !state.activatedApps.includes(id)
				? [...state.activatedApps, id]
				: state.activatedApps;
		const nextClosed =
			id && state.closedApps.includes(id)
				? state.closedApps.filter((item) => item !== id)
				: state.closedApps;
		// Clear only the transient active-app slot; persistent contexts (bgm)
		// must survive the switch so background music favorites stay available.
		// A single authorized charcard role survives charcard<->settings/home
		// navigation so opening avatar/theme or going home does not silently
		// drop it. Switching to any other app still clears it, and an explicit
		// end/delete/close clears it. Other transient contexts always clear.
		const charcardOwned =
			state.activeAppContextOwnerId === "land.naia.charcard" &&
			state.activeAppContext?.type === "charcard";
		const keepCharcard =
			charcardOwned &&
			(id === "settings" || id === "land.naia.charcard" || id === null);
		set({
			activeApp: id,
			activatedApps: nextActivated,
			closedApps: nextClosed,
			...(keepCharcard
				? {}
				: { activeAppContext: null, activeAppContextOwnerId: null }),
		});
		if (!isWebMode() && id === "browser" && current !== "browser") {
			requestBrowserVisibilitySync();
		}
	},
	closeApp: (id) => {
		const state = get();
		const wasActive = state.activeApp === id;
		if (wasActive && !isWebMode() && id === "browser") {
			invoke("browser_wv_hide").catch(() => {});
		}
		const ownsTransientContext =
			wasActive ||
			state.activeAppContextOwnerId === id ||
			state.activeAppContext?.type === id;
		set({
			activeApp: wasActive ? null : state.activeApp,
			activatedApps: state.activatedApps.filter((item) => item !== id),
			closedApps: state.closedApps.includes(id)
				? state.closedApps
				: [...state.closedApps, id],
			appInstanceEpoch: {
				...state.appInstanceEpoch,
				[id]: (state.appInstanceEpoch[id] ?? 0) + 1,
			},
			...(ownsTransientContext
				? { activeAppContext: null, activeAppContextOwnerId: null }
				: {}),
		});
	},
	activeAppContext: null,
	activeAppContextOwnerId: null,
	persistentAppContexts: {},
	setActiveAppContext: (ctx, ownerAppId) => {
		if (ctx && PERSISTENT_CONTEXT_TYPES.has(ctx.type)) {
			set((s) => ({
				persistentAppContexts: {
					...s.persistentAppContexts,
					[ctx.type]: ctx,
				},
			}));
			return;
		}
		if (ctx === null) {
			set({ activeAppContext: null, activeAppContextOwnerId: null });
			return;
		}
		set({
			activeAppContext: ctx,
			activeAppContextOwnerId:
				ownerAppId !== undefined ? ownerAppId : get().activeApp,
		});
	},
	appListVersion: 0,
	bumpAppListVersion: () =>
		set((s) => ({ appListVersion: s.appListVersion + 1 })),
	modalCount: 0,
	pushModal: () => {
		const { modalCount } = get();
		if (modalCount === 0 && !isWebMode()) {
			invoke("browser_wv_hide").catch(() => {});
		}
		set((s) => ({ modalCount: s.modalCount + 1 }));
	},
	popModal: () => {
		const next = Math.max(0, get().modalCount - 1);
		set({ modalCount: next });
		if (!isWebMode() && next === 0 && get().activeApp === "browser") {
			requestBrowserVisibilitySync();
		}
	},
	aiInterferenceEnabled: false,
	setAiInterferenceEnabled: (enabled) =>
		set({ aiInterferenceEnabled: enabled }),
	toggleAiInterferenceEnabled: () =>
		set((s) => ({ aiInterferenceEnabled: !s.aiInterferenceEnabled })),
	ttsEnabled: true,
	setTtsEnabled: (enabled) => set({ ttsEnabled: enabled }),
	toggleTtsEnabled: () => set((s) => ({ ttsEnabled: !s.ttsEnabled })),
}));

/**
 * Contexts to inject into Naia's system prompt: the active (switchable) app
 * plus all persistent contexts (bgm). The active context wins if a persistent
 * type collides, and we skip large/all-app injection — only active +
 * persistent, never every app that has ever pushed.
 */
export function selectPromptAppContexts(state: AppState, nativeCardActive = false): AppContext[] {
	const out: AppContext[] = [];
	if (state.activeAppContext && !(nativeCardActive &&
		(state.activeAppContext.type === "charcard" || state.activeAppContextOwnerId === "land.naia.charcard"))) out.push(state.activeAppContext);
	for (const ctx of Object.values(state.persistentAppContexts)) {
		if (ctx && ctx.type !== state.activeAppContext?.type) out.push(ctx);
	}
	return out;
}
