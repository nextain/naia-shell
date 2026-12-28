import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { Suspense, lazy, useCallback, useEffect, useRef, useState } from "react";
import type { WorkspaceAppApi } from "./apps/workspace/types";
import { AppShellFrame } from "./components/AppShellFrame";
import { WebAppInstallLink } from "./components/WebAppInstallLink";
import { WebLoginPromptModal } from "./components/WebLoginPromptModal";
import { WebLoginScreen } from "./components/WebLoginScreen";

const LazyBugReportConsentHost = lazy(() =>
	import("./components/BugReportConsentModal").then((m) => ({
		default: m.BugReportConsentHost,
	})),
);
import { WebSlugOwnerGuard } from "./components/WebSlugOwnerGuard";
import { useAgentAuthSync } from "./hooks/useAgentAuthSync";
import {
	applyTheme,
	getBackgroundMediaType,
	useAppReady,
	useBackgroundFallback,
	useShowAppWindow,
} from "./hooks/useAppPresentation";
import {
	beginNaiaConfigHydration,
	buildNaiaConfigEnv,
	completeNaiaConfigHydration,
	getAdkPath,
	isAdkInitialized,
	listNaiaAssets,
	readNaiaConfig,
	readNaiaConfigUnlocked,
	readNaiaUiConfig,
	readNaiaUiConfigUnlocked,
	setAdkPath,
	toLocalBlobUrl,
	withWebConfigLock,
	writeNaiaConfig,
	writeNaiaConfigAtPath,
	writeNaiaConfigJsonOnlyUnlocked,
	writeNaiaConfigPreservingUiPreferences,
	writeNaiaUiConfig,
} from "./lib/adk-store";
import {
	buildFreshBridgeWorkspaceSeed,
	isFreshBridgeWorkspaceSwitchBoot,
} from "./lib/fresh-bridge-workspace-seed";
import { emitAiInterferenceEvent } from "./lib/ai-interference";
import {
	type Announcement,
	fetchUnreadAnnouncements,
} from "./lib/announcements";
import {
	areInstalledAppsSettled,
	invalidateInstalledApps,
	loadInstalledApps,
	refreshInstalledAppsIfChanged,
} from "./lib/app-loader";
import { appRegistry } from "./lib/app-registry";
import type { AppInstallRequest } from "./lib/app-store-client";

import { BGM_APP_ID, SKILL_YOUTUBE_BGM } from "./lib/bgm-skill-spec";
import { detectGpuVramGb } from "./lib/capabilities/gpu";
import {
	resolveInitialShellChatLayout,
	resolveShellAvatarSelection,
} from "./lib/config-seed";
import { isKioskDemo } from "./lib/kiosk-demo/flag";
import {
	isLocalBridgeWebFsActive,
	subscribeLocalBridgeWebFs,
} from "./lib/web-runtime/web-fs";
import {
	WEB_DEFAULT_BACKGROUND,
	WEB_DEFAULT_VRM,
	isDesktopWebCore,
	isMasWebCore,
	isWebMode,
	usesWebAgentCore,
} from "./lib/web-runtime/web-assets";
import { resolveWebBackgroundSelection } from "./lib/web-runtime/web-settings-assets";
import {
	readWebAppInstallId,
	WEB_APP_INSTALL_PARAM,
} from "./lib/web-runtime/web-app-install-link";
import {
	consumeWebAuthCallbackFromLocation,
	isWebAuthenticated,
	isWebLoginRequired,
	reconcileWebAuthWithPortalSession,
	syncWebAuthFromPortalSession,
} from "./lib/web-runtime/web-auth";
import { shouldShowOnboardingInWebMode } from "./lib/web-runtime/web-onboarding-guard";
export { shouldShowOnboardingInWebMode };
import { hasWebResetPendingOnboarding } from "./lib/web-runtime/web-reset";
import {
	type SlugOwnershipDecision,
	extractWebSlugFromLocation,
	verifyWebSlugOwnership,
} from "./lib/web-runtime/web-slug-guard";
import {
	STUDIO_PENDING_CHARACTER_STORAGE_KEY,
	consumePendingStudioCharacterCard,
	resolveStudioHandoffLiveState,
} from "./lib/web-runtime/web-studio-handoff";
import {
	getWebModelStatus,
	subscribeWebModelStatus,
} from "./lib/web-runtime/web-model-status";
import {
	readCharacterLibrary,
	readCharacterThemes,
} from "./lib/character-theme";
import { sendAppSkills, sendAppSkillsClear } from "./lib/chat-service";
import {
	addAllowedTool,
	type AppConfig,
	isOnboardingComplete,
	CONFIG_STORAGE_KEY,
	loadConfig,
	loadConfigWithSecrets,
	mergeBootConfig,
	migrateLabKeyToNaiaKey,
	migrateLegacyDna3OllamaModel,
	migrateLiveProviderToUnifiedModel,
	migrateSpeechStyleValues,
	reconcileExplicitLocalProfile,
	saveConfig,
} from "./lib/config";
import {
	ENVIRONMENT_APP_ID,
	noteEnvironmentClear,
	refreshEnvironment,
} from "./lib/environment-skill";
import {
	BROWSER_HOST_APP_ID,
	browserHostTools,
} from "./lib/browser-host-skill";
import { getLocale, setLocale, t } from "./lib/i18n";
import { startIframeBridge } from "./lib/iframe-bridge";
import { Logger } from "./lib/logger";
import { installUiClickTracker } from "./lib/telemetry/ui-click-tracker";
import { startSlidePresenterIframeBridge } from "./lib/slide-presenter-iframe-bridge";
import {
	type UpdateInfo,
	checkForUpdate,
	shouldShowStartupUpdatePrompt,
} from "./lib/updater";
import { useAvatarStore } from "./stores/avatar";
import { applyUiFontScale } from "./lib/ui-font-scale";
import {
	UI_PREFERENCE_KEYS,
	hydrateUiPreferences,
	patchUiPreferences,
	useUiPreference,
} from "./lib/ui-preferences";
import "./apps/browser/index"; // register browser app
import "./apps/ax-dashboard/index"; // register personal local AX dashboard app
import "./apps/workspace/index"; // register workspace app
import "./apps/terminal/index";
import "./apps/sessions/index";
import "./apps/local-bridge/index";
import "./apps/clock/index";
import "./apps/music/index";
import "./apps/discover/index";
import "./apps/settings/index"; // register settings app
import "./apps/slides/index"; // register slides app in kiosk demo mode
import "./apps/studio/index"; // register built-in Naia Studio app
import {
	refreshCloudDriveSyncEntitlement,
	syncCloudDriveSyncEntitlement,
} from "./apps/cloud-drive-sync/index";
import { CloudSyncModePrompt } from "./apps/cloud-drive-sync/CloudSyncModePrompt";
// sample-note app removed — will be replaced by a proper memo app later
import { resolveInitialAppFromLocation, useAppStore } from "./stores/app";
import { useCharcardChatStart } from "./lib/charcard-chat-start";

const NAIA_WIDTH_MIN = 120;
const NAIA_WIDTH_MAX = 1200;
const DEFAULT_BG_VIDEO = "naia-dawn-city-uhd.webp";
let startupBackgroundRestoreSeq = 0;

export interface StartupBackgroundFallback {
	requested: string;
	fallback: string;
	reason: string;
}

/**
 * 데스크톱 저장 배경 식별자를 현재 목록에서 정확히 푼다. 파일명 끝부분
 * 일치(`endsWith`)가 아니라 끝 이름 완전 일치로만 판정하므로
 * `xmy-photo.webp` 가 `my-photo.webp` 로 잘못 골라지지 않는다. 실제 상위
 * 구간(`..`)이 있으면 거부한다. 파일명 안의 점(`photo..png`)은 통과한다.
 */
export function resolveDesktopBackgroundSelection(
	saved: string | undefined,
	paths: readonly string[],
): string | null {
	const trimmed = typeof saved === "string" ? saved.trim() : "";
	if (
		!trimmed ||
		trimmed.split(/[/\\]/).some((part) => part === "..")
	) {
		return null;
	}
	const leaf = trimmed.split(/[/\\]/).filter(Boolean).pop() ?? trimmed;
	if (!leaf || leaf === "." || leaf === ".." || leaf.includes("\0")) return null;
	return (
		paths.find((path) => (path.split(/[/\\]/).filter(Boolean).pop() ?? path) === leaf) ??
		null
	);
}

export async function restoreStartupBackground(options: {
	isCancelled?: () => boolean;
	setBackgroundMediaType: (type: "iframe" | "image" | "video" | "") => void;
	setBackgroundVideoUrl: (url: string) => void;
	onFallback?: (info: StartupBackgroundFallback) => void;
}): Promise<void> {
	const seq = ++startupBackgroundRestoreSeq;
	const isStale = () =>
		(options.isCancelled?.() ?? false) || seq !== startupBackgroundRestoreSeq;
	// WO-03: 웹판·Desktop WebCore 저장값이 없으면 번들 배경 기본값을 쓴다.
	const useWebBg = usesWebAgentCore();
	const config = loadConfig();
	const saved =
		(config?.backgroundVideo as string | undefined) ??
		(useWebBg ? WEB_DEFAULT_BACKGROUND : DEFAULT_BG_VIDEO);
	let paths: string[];
	try {
		paths = await listNaiaAssets("background");
	} catch (error) {
		// 목록 조회 자체가 실패하면 기존 선택을 보존하고 원인을 알린다.
		// 빈 목록으로 접어 소실 복구로 위장하지 않는다.
		if (isStale()) return;
		const reason = error instanceof Error ? error.message : String(error);
		Logger.warn("App", "background list failed; keeping current selection", {
			requestedBackground: saved,
			reason,
		});
		options.onFallback?.({ requested: saved, fallback: "", reason });
		return;
	}
	if (isStale() || paths.length === 0) return;
	// 파일명 끝부분 일치(endsWith)로는 `xmy-photo.webp` 가 `my-photo.webp` 로
	// 잘못 골라진다. 양쪽 모두 정확한 식별자로만 푼다.
	let match: string | undefined;
	if (useWebBg) {
		match =
			resolveWebBackgroundSelection(saved, paths) ??
			resolveDesktopBackgroundSelection(saved, paths) ??
			undefined;
	} else {
		match = resolveDesktopBackgroundSelection(saved, paths) ?? undefined;
	}
	if (!match) {
		if (isStale() || !useWebBg) return;
		Logger.warn(
			"App",
			"saved background not found in web assets; falling back to default background",
			{
				requestedBackground: saved,
				fallbackBackground: WEB_DEFAULT_BACKGROUND,
			},
		);
		match =
			resolveWebBackgroundSelection(WEB_DEFAULT_BACKGROUND, paths) ??
			undefined;
		if (!match || isStale()) return;
		options.onFallback?.({
			requested: saved,
			fallback: match,
			reason: "not-found",
		});
	}
	if (isStale()) return;
	let blobUrl: string;
	try {
		blobUrl = await toLocalBlobUrl(match);
	} catch (error) {
		// 데스크톱은 기존 동작(호출자 책임)을 유지한다.
		if (!useWebBg) throw error;
		if (isStale()) return;
		const reason = error instanceof Error ? error.message : String(error);
		Logger.warn(
			"App",
			"saved background unreadable; falling back to default background",
			{
				requestedBackground: match,
				fallbackBackground: WEB_DEFAULT_BACKGROUND,
				reason,
			},
		);
		const fallbackMatch =
			resolveWebBackgroundSelection(WEB_DEFAULT_BACKGROUND, paths) ?? undefined;
		if (!fallbackMatch || isStale()) return;
		let fallbackUrl: string;
		try {
			fallbackUrl = await toLocalBlobUrl(fallbackMatch);
		} catch {
			return;
		}
		if (isStale()) return;
		options.setBackgroundMediaType(getBackgroundMediaType(fallbackMatch));
		options.setBackgroundVideoUrl(fallbackUrl);
		options.onFallback?.({ requested: match, fallback: fallbackMatch, reason });
		return;
	}
	if (isStale()) return;
	options.setBackgroundMediaType(getBackgroundMediaType(match));
	options.setBackgroundVideoUrl(blobUrl);
}

function applyPersistedPresentationConfig(
	config: ReturnType<typeof loadConfig>,
	setVisible: (visible: boolean) => void,
	setWidth: (width: number) => void,
): void {
	applyTheme(config?.theme ?? "midnight");
	applyUiFontScale(config?.uiFontScale);
	if (config?.deletedApps?.length) {
		for (const id of config.deletedApps) appRegistry.unregister(id);
	}
	if (typeof config?.appVisible === "boolean") setVisible(config.appVisible);
	if (typeof config?.appSize === "number" && Number.isFinite(config.appSize)) {
		// appSize is stored as a percentage (15–80) and rendered as fixed pixels.
		const px = Math.round((config.appSize / 100) * 1200);
		const maxWidth = isDesktopWebCore() ? 480 : NAIA_WIDTH_MAX;
		setWidth(Math.max(NAIA_WIDTH_MIN, Math.min(maxWidth, px)));
	}
}

/**
 * 자동 실행에서 **이번 부팅은 온보딩을 보여야 한다** 는 표식.
 *
 * 값이 `"1"` 이면 아래 e2e 씨앗을 건너뛴다. `e2e-tauri/helpers/settings.ts` 의
 * `resetOnboarding()` 이 세우고, 오버레이를 확인한 뒤 지운다.
 */
export const E2E_FORCE_ONBOARDING_KEY = "naia-e2e-force-onboarding";
export const E2E_FORCE_SETUP_KEY = "naia-e2e-force-setup";

export function App() {
	const configHydrationStartedRef = useRef(false);
	const e2eAdkBindingRef = useRef<{
		path: string;
		promise: Promise<void>;
	} | null>(null);
	if (!configHydrationStartedRef.current) {
		beginNaiaConfigHydration();
		configHydrationStartedRef.current = true;
	}
	// The native WebDriver binary starts with a fresh WebView2 profile. Seed
	// only the explicitly supplied E2E workspace before first render so the
	// real application follows its normal hydrated-config path.
	const e2eMode = import.meta.env.VITE_NAIA_E2E_MODE === "1";
	const e2eAdkPath = e2eMode
		? import.meta.env.VITE_NAIA_E2E_ADK_PATH?.trim()
		: undefined;
	const e2eProvider =
		import.meta.env.VITE_NAIA_E2E_PROVIDER?.trim() || "ollama";
	const e2eModel = import.meta.env.VITE_NAIA_E2E_MODEL?.trim() || "e2e";
	// ADK 설정 화면을 재는 스펙(24)은 위 자동 바인딩을 한 번 꺼야 한다. E2E 빌드에서만 읽는다.
	// 두 표식은 sessionStorage 에 둔다 — 새로 고침에는 남고 앱을 다시 띄우면 사라진다.
	// localStorage 에 두면 스펙이 지운 뒤 디스크에 쓰이기 전에 앱이 강제 종료될 때
	// 다음 스펙까지 살아남아, 그 스펙이 설정 화면에 갇혔다(2026-09-26 윈도 28).
	const e2eForceSetup =
		Boolean(e2eAdkPath) &&
		typeof sessionStorage !== "undefined" &&
		sessionStorage.getItem(E2E_FORCE_SETUP_KEY) === "1";
	const e2eAdkNeedsBinding = Boolean(
		!e2eForceSetup && e2eAdkPath && getAdkPath() !== e2eAdkPath,
	);
	// 온보딩을 재는 스펙은 이 자리를 한 번 꺼야 한다.
	//
	// 위 대목은 자동 실행이 매 부팅마다 마법사를 건너뛰게 하려고 `naia-config` 를
	// 통째로 다시 쓴다. 그래서 스펙이 `localStorage.removeItem("naia-config")` 로
	// 온보딩을 되살리려 해도, 새로 고침 직후 이 코드가 `onboardingComplete: true`
	// 를 되돌려 놓아 오버레이가 영영 뜨지 않았다(#564 — 09·13·67·54b 가 같은
	// 자리에서 죽었다). 하이드레이션은 선택한 ADK의 파일 값을 복원하므로, 실제로
	// 이 부트스트랩 씨앗이 필요한 경우는 명시적인 E2E 실행뿐이다.
	//
	// 표식은 자동 실행 안에서만 뜻이 있다(`e2eAdkPath` 가 있을 때만 본다).
	// 지우는 것은 헬퍼의 몫이다 — 여기서 지우면 이 블록이 렌더마다 돌므로
	// 마법사 중간에 표식이 사라져 다시 건너뛰게 된다.
	const e2eForceOnboarding =
		typeof sessionStorage !== "undefined" &&
		sessionStorage.getItem(E2E_FORCE_ONBOARDING_KEY) === "1";
	if (
		e2eAdkPath &&
		!e2eAdkNeedsBinding &&
		!e2eForceOnboarding &&
		!e2eForceSetup &&
		!isOnboardingComplete()
	) {
		localStorage.setItem(
			"naia-config",
			JSON.stringify({
				provider: e2eProvider,
				model: e2eModel,
				apiKey: "",
				locale: "ko",
				ttsEnabled: true,
				onboardingComplete: true,
				workspaceRoot: e2eAdkPath,
			}),
		);
	}
	const [showSplash, setShowSplash] = useState(true);
	// 부팅이 실제로 끝났는가. `appReady` 는 설정·로케일·아바타까지만 본다.
	// 앱 목록 읽기가 끝나야 앱바에 앱이 나타나므로 그 구간도 부팅이다.
	const [installedAppsReady, setInstalledAppsReady] = useState(
		areInstalledAppsSettled,
	);
	// #484 CLI + #543 드래그앤드롭 — 열 파일 경로 큐 (앞에서부터 하나씩 연다).
	const [pendingOpenFiles, setPendingOpenFiles] = useState<string[]>([]);
	const [globalToast, setGlobalToast] = useState<string | null>(null);
	const toastTimerRef = useRef<number | undefined>();
	const showGlobalToast = useCallback((msg: string) => {
		if (toastTimerRef.current !== undefined)
			window.clearTimeout(toastTimerRef.current);
		setGlobalToast(msg);
		toastTimerRef.current = window.setTimeout(() => setGlobalToast(null), 4000);
	}, []);
	const [showAdkSetup, setShowAdkSetup] = useState(
		() => e2eForceSetup || e2eAdkNeedsBinding || !isAdkInitialized(),
	);
	const [showAppInstall, setShowAppInstall] = useState(false);
	const [appInstallRequest, setAppInstallRequest] =
		useState<AppInstallRequest | null>(null);
	const [localeHydrated, setLocaleHydrated] = useState(showAdkSetup);
	const [showOnboarding, setShowOnboarding] = useState(false);
	const [configHydrated, setConfigHydrated] = useState(false);
	const [configSaveError, setConfigSaveError] = useState<string | null>(null);
	const [webAuthenticated, setWebAuthenticated] = useState(() =>
		isWebAuthenticated(),
	);
	const [webAuthError, setWebAuthError] = useState<string | null>(null);
	const [slugGuardDecision, setSlugGuardDecision] = useState<
		SlugOwnershipDecision | "checking"
	>(() =>
		isWebMode() && !isKioskDemo() && extractWebSlugFromLocation() !== null
			? "checking"
			: { status: "none" },
	);

	useEffect(() => installUiClickTracker(), []);

	useEffect(() => {
		if (!isWebMode() || isKioskDemo() || !webAuthenticated) return;
		void import("./lib/telemetry/funnel-telemetry")
			.then(({ trackFunnelEvent }) =>
				trackFunnelEvent(
					"funnel_first_login",
					{ method: "unknown", locale: getLocale() },
					{
						oncePerBrowserKey: "naia_funnel_first_login_v1",
						isAuthed: true,
					},
				),
			)
			.catch(() => {});
	}, [webAuthenticated]);

	useEffect(() => {
		if (!isWebMode()) return;
		let alive = true;
		const checkSlug = async () => {
			if (isKioskDemo()) {
				if (alive) setSlugGuardDecision({ status: "none" });
				return;
			}
			const decision = await verifyWebSlugOwnership();
			if (!alive) return;
			if (
				decision.status === "authorized" &&
				decision.redirectToSlug &&
				typeof window !== "undefined"
			) {
				const target = new URL(
					`/visual-agent/${encodeURIComponent(decision.redirectToSlug)}`,
					window.location.origin,
				);
				const appId = readWebAppInstallId(new URLSearchParams(window.location.search));
				if (appId) target.searchParams.set(WEB_APP_INSTALL_PARAM, appId);
				window.location.replace(target.pathname + target.search);
				return;
			}
			setSlugGuardDecision(decision);
		};
		const syncAuth = () => {
			const authed = isWebAuthenticated();
			setWebAuthenticated(authed);
			if (authed) {
				void refreshCloudDriveSyncEntitlement();
			} else {
				syncCloudDriveSyncEntitlement(false);
			}
			void checkSlug();
		};
		const applyPortalReconcileResult = (
			reconciled: Awaited<ReturnType<typeof reconcileWebAuthWithPortalSession>>,
		) => {
			if (!alive) return;
			if (reconciled === "logged_out") {
				setWebAuthenticated(false);
				syncCloudDriveSyncEntitlement(false);
				window.dispatchEvent(new CustomEvent("naia-config-changed"));
			} else if (reconciled === "switched") {
				setWebAuthError(null);
				setWebAuthenticated(true);
				void refreshCloudDriveSyncEntitlement();
				window.dispatchEvent(new CustomEvent("naia-config-changed"));
			}
		};
		const VISIBILITY_RECONCILE_THROTTLE_MS = 5_000;
		let lastVisibilityReconcileAt = 0;
		const onVisibilityChange = () => {
			if (document.visibilityState !== "visible") return;
			if (!isWebAuthenticated() || isKioskDemo()) return;
			const now = Date.now();
			if (now - lastVisibilityReconcileAt < VISIBILITY_RECONCILE_THROTTLE_MS) {
				return;
			}
			lastVisibilityReconcileAt = now;
			void reconcileWebAuthWithPortalSession({ force: true }).then(
				applyPortalReconcileResult,
			);
		};
		window.addEventListener("naia-web-auth-changed", syncAuth);
		document.addEventListener("visibilitychange", onVisibilityChange);
		void consumeWebAuthCallbackFromLocation()
			.then(async (res) => {
				if (!alive) return;
				if (res.handled) {
					if (res.ok) {
						setWebAuthError(null);
						setWebAuthenticated(true);
						void refreshCloudDriveSyncEntitlement();
						const postLoginCfg = loadConfig();
						if (postLoginCfg) {
							const shouldOnboard = shouldShowOnboardingInWebMode(
								postLoginCfg,
								true,
								true,
								hasWebResetPendingOnboarding(),
							);
							const normalizedPostLoginCfg =
								!shouldOnboard && postLoginCfg.onboardingComplete !== true
									? { ...postLoginCfg, onboardingComplete: true }
									: postLoginCfg;
							if (normalizedPostLoginCfg !== postLoginCfg) {
								saveConfig(normalizedPostLoginCfg);
							}
							setShowOnboarding(shouldOnboard);
							if (normalizedPostLoginCfg.ttsEnabled !== undefined) {
								useAppStore
									.getState()
									.setTtsEnabled(normalizedPostLoginCfg.ttsEnabled);
							}
							void writeNaiaConfig({
								...(normalizedPostLoginCfg as unknown as Record<
									string,
									unknown
								>),
								...buildNaiaConfigEnv(normalizedPostLoginCfg),
							}).catch(() => {});
						}
						window.dispatchEvent(new CustomEvent("naia-config-changed"));
					} else if (res.error === "state_mismatch") {
						setWebAuthError(t("webAuth.stateFailed"));
					} else if (res.error === "invalid_key") {
						setWebAuthError(t("webAuth.invalidKey"));
					}
				} else if (!isWebAuthenticated()) {
					const synced = await syncWebAuthFromPortalSession();
					if (!alive) return;
					if (synced.ok && synced.status === "synced") {
						setWebAuthError(null);
						setWebAuthenticated(true);
						void refreshCloudDriveSyncEntitlement();
						const postLoginCfg = loadConfig();
						if (postLoginCfg) {
							const shouldOnboard = shouldShowOnboardingInWebMode(
								postLoginCfg,
								true,
								true,
								hasWebResetPendingOnboarding(),
							);
							const normalizedPostLoginCfg =
								!shouldOnboard && postLoginCfg.onboardingComplete !== true
									? { ...postLoginCfg, onboardingComplete: true }
									: postLoginCfg;
							if (normalizedPostLoginCfg !== postLoginCfg) {
								saveConfig(normalizedPostLoginCfg);
							}
							setShowOnboarding(shouldOnboard);
							if (normalizedPostLoginCfg.ttsEnabled !== undefined) {
								useAppStore
									.getState()
									.setTtsEnabled(normalizedPostLoginCfg.ttsEnabled);
							}
							void writeNaiaConfig({
								...(normalizedPostLoginCfg as unknown as Record<
									string,
									unknown
								>),
								...buildNaiaConfigEnv(normalizedPostLoginCfg),
							}).catch(() => {});
						}
						window.dispatchEvent(new CustomEvent("naia-config-changed"));
					}
				} else if (!isKioskDemo()) {
					const reconciled = await reconcileWebAuthWithPortalSession();
					applyPortalReconcileResult(reconciled);
				}
			})
			.finally(() => {
				void checkSlug();
			});
		return () => {
			alive = false;
			window.removeEventListener("naia-web-auth-changed", syncAuth);
			document.removeEventListener("visibilitychange", onVisibilityChange);
		};
	}, []);
	// Start the E2E native bind after commit. Starting it during render lets
	// React StrictMode invoke the native command twice before the ref from the
	// first render is retained.
	useEffect(() => {
		if (!e2eAdkPath || !e2eAdkNeedsBinding || e2eAdkBindingRef.current) return;
		const promise = setAdkPath(e2eAdkPath).catch((error) => {
			Logger.error("App", "E2E workspace binding failed", {
				error: String(error),
			});
			throw error;
		});
		e2eAdkBindingRef.current = { path: e2eAdkPath, promise };
	}, [e2eAdkNeedsBinding, e2eAdkPath]);

	useEffect(() => {
		const binding = e2eAdkBindingRef.current;
		if (!e2eAdkPath || !binding) return;
		let active = true;
		void binding.promise.then(
			() => {
				if (active && getAdkPath() === e2eAdkPath) setShowAdkSetup(false);
			},
			() => {
				// Keep setup visible after a failed native bind; the failed promise is
				// retained so a render cannot retry against a still-restarting agent.
			},
		);
		return () => {
			active = false;
		};
	}, [e2eAdkPath]);
	useAgentAuthSync(showAdkSetup, showOnboarding, configHydrated);
	const [naiaVisible, setNaiaVisible] = useState(true);
	const [naiaWidth, setNaiaWidth] = useState(() => {
		const initial = resolveInitialShellChatLayout(
			window.innerHeight,
			window.innerWidth,
		).naiaWidth;
		return isDesktopWebCore() ? Math.min(480, initial) : initial;
	});
	const [appTitle, setAppTitle] = useState(
		() => loadConfig()?.agentName?.trim() || "Naia",
	);
	const [chatVisible, setChatVisible] = useState(true);
	const [chatHeight, setChatHeight] = useState(
		() =>
			resolveInitialShellChatLayout(window.innerHeight, window.innerWidth)
				.chatHeight,
	);
	useEffect(() => {
		if (typeof window === "undefined") return;
		const syncLayoutOnResize = () => {
			const next = resolveInitialShellChatLayout(
				window.innerHeight,
				window.innerWidth,
			);
			setChatHeight(next.chatHeight);
		};
		window.addEventListener("resize", syncLayoutOnResize);
		return () => window.removeEventListener("resize", syncLayoutOnResize);
	}, []);
	// 챗 레이아웃 2-way 수동 override. 이전 "home" 중앙 모드는 읽을 때
	// 좌측 소형(app)으로 마이그레이션한다.
	const persistedChatMode = useUiPreference<"workspace" | "app">(
		UI_PREFERENCE_KEYS.chatMode,
		"app",
	);
	const [chatModeOverride, setChatModeOverride] = useState<"workspace" | "app">(
		() => (usesWebAgentCore() ? "app" : persistedChatMode),
	);
	useEffect(() => {
		setChatModeOverride(usesWebAgentCore() ? "app" : persistedChatMode);
	}, [persistedChatMode]);
	const setChatMode = (m: "workspace" | "app") => {
		const normalized = usesWebAgentCore() ? "app" : m;
		setChatModeOverride((cur) => (cur === normalized ? cur : normalized));
		void patchUiPreferences({ [UI_PREFERENCE_KEYS.chatMode]: normalized });
	};
	// Workspace conversation-rail collapse (reclaims horizontal space for the
	// work area). Collapse hides the rail via CSS width:0 — ChatArea stays
	// MOUNTED so an in-flight voice/STT session survives. Persisted (FR-UI.6).
	const persistedRailCollapsed = useUiPreference<boolean>(
		UI_PREFERENCE_KEYS.workspaceRailCollapsed,
		false,
	);
	const [railCollapsed, setRailCollapsed] = useState(persistedRailCollapsed);
	useEffect(() => {
		setRailCollapsed(persistedRailCollapsed);
	}, [persistedRailCollapsed]);
	const toggleRailCollapsed = useCallback(() => {
		setRailCollapsed((v) => {
			const next = !v;
			void patchUiPreferences({
				[UI_PREFERENCE_KEYS.workspaceRailCollapsed]: next,
			});
			return next;
		});
	}, []);
	const chatDragRef = useRef<{
		startY: number;
		startH: number;
		moved: boolean;
	} | null>(null);
	// UC-CONFIG-SOT / FR-CONFIG-SOT.2 — gates the debounced config→file writeback
	// until localStorage has been hydrated FROM naia-settings files, so the stale
	// pre-hydration cache can never be written back into config.json.
	const configHydratedRef = useRef(false);
	// Monotonic filesystem-switch generation: every bridge connect/disconnect
	// re-runs config hydration against the newly active fs (single ADK root).
	const fsGenerationRef = useRef(0);
	const [fsGeneration, setFsGeneration] = useState(0);
	useEffect(
		() =>
			subscribeLocalBridgeWebFs(() => {
				fsGenerationRef.current += 1;
				configHydratedRef.current = false;
				beginNaiaConfigHydration();
				setFsGeneration(fsGenerationRef.current);
			}),
		[],
	);
	// Best-effort Master Bridge brain routing + persona convergence on boot
	// and whenever bridge pairing/filesystem activates (after hydration).
	useEffect(() => {
		if (!configHydrated) return;
		let cancelled = false;
		void import("./lib/web-runtime/master-bridge-sync")
			.then(async (sync) => {
				if (cancelled) return;
				await Promise.allSettled([
					sync.pullAndApplyMasterBrainRouting(),
					sync.pullAndApplyMasterPersonaSettings(),
				]);
			})
			.catch(() => {});
		return () => {
			cancelled = true;
		};
	}, [configHydrated, fsGeneration]);
	const startupUpdateCheckRef = useRef<ReturnType<
		typeof checkForUpdate
	> | null>(null);
	const [updateInfo, setUpdateInfo] = useState<UpdateInfo | null>(null);
	const [showUpdatePrompt, setShowUpdatePrompt] = useState(false);
	const [announcements, setAnnouncements] = useState<Announcement[]>([]);
	const backgroundVideoUrl = useAvatarStore((s) => s.backgroundVideoUrl);
	const backgroundMediaType = useAvatarStore((s) => s.backgroundMediaType);
	const bgmVideoUrl = useAvatarStore((s) => s.bgmVideoUrl);
	const backgroundFallback = useBackgroundFallback(
		backgroundVideoUrl,
		backgroundMediaType,
	);
	const setBackgroundVideoUrl = useAvatarStore((s) => s.setBackgroundVideoUrl);
	const setBackgroundMediaType = useAvatarStore(
		(s) => s.setBackgroundMediaType,
	);
	const setAvatarModelPath = useAvatarStore((s) => s.setModelPath);
	const [avatarProvider, setAvatarProvider] = useState<
		"vrm" | "naia-video-avatar"
	>(() => resolveShellAvatarSelection(loadConfig()).avatarProvider);
	const [nvaModel, setNvaModel] = useState(
		() => resolveShellAvatarSelection(loadConfig()).nvaModel,
	);
	const [detectedVramGb, setDetectedVramGb] = useState<number | null>(null);
	const showOnboardingRef = useRef(showOnboarding);
	showOnboardingRef.current = showOnboarding;
	const onboardingAvatarPreviewRef = useRef<{
		provider: "vrm" | "naia-video-avatar";
		model?: string;
		modelPath?: string;
	} | null>(null);

	useEffect(() => {
		void detectGpuVramGb().then(setDetectedVramGb);
	}, []);

	useEffect(() => {
		showOnboardingRef.current = showOnboarding;
		if (!showOnboarding) {
			onboardingAvatarPreviewRef.current = null;
		}
		let active = true;
		let revision = 0;
		async function syncAvatarConfig() {
			const currentRevision = ++revision;
			try {
				const cfg = await loadConfigWithSecrets();
				if (!active || currentRevision !== revision) return;
				const activePreview = showOnboardingRef.current
					? onboardingAvatarPreviewRef.current
					: null;
				if (activePreview) {
					setAvatarProvider(activePreview.provider);
					if (
						activePreview.provider === "naia-video-avatar" &&
						activePreview.model
					) {
						setNvaModel(activePreview.model);
					}
					if (activePreview.provider === "vrm") {
						const previewModelPath =
							activePreview.modelPath || activePreview.model || "";
						if (
							previewModelPath &&
							useAvatarStore.getState().modelPath !== previewModelPath
						) {
							setAvatarModelPath(previewModelPath);
						}
					}
					return;
				}
				const resolvedAvatar = resolveShellAvatarSelection(cfg, detectedVramGb);
				setAvatarProvider(resolvedAvatar.avatarProvider);
				setNvaModel(resolvedAvatar.nvaModel);
				// WO-03: 웹판은 dist 번들 VRM이 항상 있으므로, VRM 미선택 상태를
				// 기본 아바타로 채운다 (NVA 선택 provider는 건드리지 않는다).
				// 공개 config에만 영속한다 (cfg는 secret 복원본일 수 있음).
				let nextAvatarModelPath = cfg?.vrmModel ?? "";
				if (
					import.meta.env.MODE === "web" &&
					!isKioskDemo() &&
					!nextAvatarModelPath &&
					resolvedAvatar.avatarProvider === "vrm"
				) {
					nextAvatarModelPath = WEB_DEFAULT_VRM;
					const pub = loadConfig();
					if (pub && !pub.vrmModel) {
						saveConfig({ ...pub, vrmModel: WEB_DEFAULT_VRM });
					}
				}
				if (useAvatarStore.getState().modelPath !== nextAvatarModelPath) {
					setAvatarModelPath(nextAvatarModelPath);
				}
			} catch (error) {
				if (!active || currentRevision !== revision) return;
				Logger.warn("App", "Failed to sync avatar config", {
					error: String(error),
				});
			}
		}
		void syncAvatarConfig();
		window.addEventListener("naia-config-changed", syncAvatarConfig);
		return () => {
			active = false;
			window.removeEventListener("naia-config-changed", syncAvatarConfig);
		};
	}, [detectedVramGb, setAvatarModelPath, showOnboarding]);

	// #447-2: onboarding drives the live avatar canvas via a preview event. A
	// fresh install has no saved config during onboarding, so we apply the choice
	// straight to the avatar state instead of round-tripping through config.
	useEffect(() => {
		function onAvatarPreview(e: Event) {
			const detail = (e as CustomEvent).detail as {
				provider?: "vrm" | "naia-video-avatar";
				model?: string;
				modelPath?: string;
			} | null;
			if (!detail?.provider) return;
			if (showOnboardingRef.current) {
				onboardingAvatarPreviewRef.current = {
					provider: detail.provider,
					model: detail.model,
					modelPath: detail.modelPath,
				};
			}
			setAvatarProvider(detail.provider);
			if (detail.provider === "naia-video-avatar" && detail.model) {
				setNvaModel(detail.model);
			}
			if (detail.provider === "vrm") {
				const nextModelPath = detail.modelPath || detail.model || "";
				if (
					nextModelPath &&
					useAvatarStore.getState().modelPath !== nextModelPath
				) {
					setAvatarModelPath(nextModelPath);
				}
			}
		}
		window.addEventListener("naia-avatar-preview", onAvatarPreview);
		return () =>
			window.removeEventListener("naia-avatar-preview", onAvatarPreview);
	}, [setAvatarModelPath]);

	useShowAppWindow();

	// Readiness gate: splash stays until the active branch has something to show
	const appReady = useAppReady(showAdkSetup, showOnboarding, localeHydrated);
	const onSplashDone = useCallback(() => setShowSplash(false), []);

	const { activeApp, setActiveApp, toggleAiInterferenceEnabled, setTtsEnabled } =
		useAppStore();

	// Initialise ttsEnabled from persisted config on mount (fresh installs
	// default to ON; only an explicit stored `false` stays off).
	useEffect(() => {
		const cfg = loadConfig();
		setTtsEnabled(cfg?.ttsEnabled ?? true);
	}, [setTtsEnabled]);

	// Sync app tools with agent on app switch, and call lifecycle hooks
	const prevAppRef = useRef<string | null>(null);
	useEffect(() => {
		const prev = prevAppRef.current;
		prevAppRef.current = activeApp;

		if (prev && prev !== activeApp) {
			// keepAlive apps stay mounted — don't clear their skills on ordinary
			// switch so the LLM can still call them; clear when explicitly closed.
			const prevDescriptor = appRegistry.get(prev);
			const prevClosed =
				useAppStore.getState().closedApps?.includes(prev) === true;
			if (!prevDescriptor?.keepAlive || prevClosed) {
				sendAppSkillsClear(prev).catch(() => {});
			}
			prevDescriptor?.onDeactivate?.();
		}
		if (activeApp) {
			const descriptor = appRegistry.get(activeApp);
			descriptor?.onActivate?.();
			if (descriptor?.tools && descriptor.tools.length > 0) {
				sendAppSkills(activeApp, descriptor.tools).catch(() => {});
			}
		}
	}, [activeApp]);

	const routeInitAppliedRef = useRef(false);
	useEffect(() => {
		if (!usesWebAgentCore() || typeof window === "undefined") return;
		const syncFromLocation = () => {
			const routeApp = resolveInitialAppFromLocation(window.location.pathname);
			if (useAppStore.getState().activeApp !== routeApp) {
				setActiveApp(routeApp);
			}
		};
		if (!routeInitAppliedRef.current) {
			routeInitAppliedRef.current = true;
			const initialRouteApp = resolveInitialAppFromLocation(
				window.location.pathname,
			);
			if (initialRouteApp && useAppStore.getState().activeApp !== initialRouteApp) {
				setActiveApp(initialRouteApp);
			}
		}
		window.addEventListener("popstate", syncFromLocation);
		return () => {
			window.removeEventListener("popstate", syncFromLocation);
		};
	}, [setActiveApp]);

	useEffect(() => {
		if (!usesWebAgentCore() || typeof window === "undefined") return;
		if (typeof window.history?.replaceState !== "function") return;
		const currentPath = window.location.pathname;
		const managedPaths = new Set([
			"/app",
			"/app/",
			"/app/settings",
			"/app/settings/",
			"/app/local-bridge",
			"/app/local-bridge/",
		]);
		if (!managedPaths.has(currentPath)) return;
		// On initial mount before route restoration settles, do not clobber a deep-linked path.
		if (!routeInitAppliedRef.current && resolveInitialAppFromLocation(currentPath) !== activeApp) {
			return;
		}
		const nextPath =
			activeApp === "settings"
				? "/app/settings"
				: activeApp === "local-bridge"
					? "/app/local-bridge"
					: "/app";
		if (currentPath !== nextPath) {
			window.history.replaceState(
				null,
				"",
				`${nextPath}${window.location.search}${window.location.hash}`,
			);
		}
	}, [activeApp]);

	useEffect(() => {
		if (!activeApp) return;
		emitAiInterferenceEvent({
			source: "app",
			action: "activated",
			appId: activeApp,
			summary: `${activeApp} app activated`,
		});
	}, [activeApp]);

	useEffect(() => {
		const stopIframeBridge = startIframeBridge();
		const stopSlidePresenterBridge = startSlidePresenterIframeBridge();
		return () => {
			stopIframeBridge();
			stopSlidePresenterBridge();
		};
	}, []);

	// Register keepAlive app tools with the agent at startup so the LLM can
	// call them regardless of which app is currently active (e.g. asking Naia
	// to open a website while on the Chat app).
	useEffect(() => {
		// ADK files are the source of truth. Wait until the selected workspace has
		// been hydrated so an empty/stale render cache cannot enable a skill that
		// the restored config explicitly disabled.
		if (!configHydrated) return;
		// UC8 BGM (FR-BGM.1): BgmPlayer 는 위젯(앱 아님)이라 descriptor.tools 경로가
		// 없다 — 전용 등록. 실행은 ChatArea dispatchAppToolCall 의 BGM 분기.
		sendAppSkills(BGM_APP_ID, [SKILL_YOUTUBE_BGM])
			.then(() =>
				Logger.info("App", "startup bgm skill registered", {
					tool: SKILL_YOUTUBE_BGM.name,
				}),
			)
			.catch((err) =>
				Logger.warn("App", "startup bgm skill failed", {
					error: String(err),
				}),
			);
		// #611: skill_environment is not model-facing. Clear any stale registration
		// from older shells; observation still hydrates for `always` awareness.
		sendAppSkillsClear(ENVIRONMENT_APP_ID, { awaitAck: true })
			.then((ok) => {
				noteEnvironmentClear(ok);
				if (!ok) {
					Logger.warn("App", "startup environment skill clear not delivered", {
						appId: ENVIRONMENT_APP_ID,
					});
				}
			})
			.catch((err) =>
				Logger.warn("App", "startup environment skill clear failed", {
					error: String(err),
				}),
			);
		if ((loadConfig()?.environmentAwareness ?? "auto") !== "off") {
			// 첫 관측을 미리 받아 둔다 — 사용자의 첫 물음에 되묻지 않기 위해서다 (FR-ENV-LIVE.1).
			// Herdr 이 안 돌고 있으면 조용히 아무것도 모르는 상태로 남는다.
			refreshEnvironment().catch(() => {});
		}
		// #582 S6a (FR-ENV-TOOL.13): 에이전트 브라우저 호스트도 상시 표면이다. 목록이 비면
		// 기능 플래그가 꺼진 OS 라는 뜻이고, 그때는 **등록하지 않는다** — 뇌가 보지 못한다.
		// 판정·조립·실행은 전부 lib/browser-host-skill.ts 에 있다.
		const browserHost = browserHostTools();
		if (browserHost.length > 0) {
			sendAppSkills(BROWSER_HOST_APP_ID, [...browserHost]).catch((err) =>
				Logger.warn("App", "startup browser host skills failed", {
					error: String(err),
				}),
			);
		}
		const all = appRegistry.list();
		for (const descriptor of all) {
			if (usesWebAgentCore() && descriptor.id === "browser") continue;
			if (
				descriptor.keepAlive &&
				!descriptor.deferMountUntilActive &&
				descriptor.tools &&
				descriptor.tools.length > 0
			) {
				sendAppSkills(descriptor.id, descriptor.tools)
					.then(() => {
						Logger.info("App", "startup app skills registered", {
							app: descriptor.id,
							tools: descriptor.tools?.map((t) => t.name),
						});
					})
					.catch((err) => {
						Logger.warn("App", "startup app skills failed", {
							app: descriptor.id,
							error: String(err),
						});
					});
			}
		}
	}, [configHydrated]);

	// Load background from naia-settings/background/. May be a video (.mp4) or a
	// still image (.webp) — getBackgroundMediaType() below resolves which.
	// #342 / #447-3: default to the naia-dawn-city still when no saved preference
	// (this default had regressed back to morning-coffee).
	useEffect(() => {
		if (showAdkSetup || !configHydrated) return;
		let cancelled = false;
		void restoreStartupBackground({
			isCancelled: () => cancelled,
			setBackgroundMediaType,
			setBackgroundVideoUrl,
			onFallback: (info) =>
				showGlobalToast(
					info.reason && info.reason !== "not-found"
						? `${t("settings.webAssetMissing")} (${info.reason})`
						: t("settings.webAssetMissing"),
				),
		});
		return () => {
			cancelled = true;
		};
	}, [
		configHydrated,
		showAdkSetup,
		fsGeneration,
		setBackgroundMediaType,
		setBackgroundVideoUrl,
		showGlobalToast,
	]);

	// Hydrate localStorage FROM naia-settings files on startup — files are SoT,
	// localStorage is a render cache (UC-CONFIG-SOT / FR-CONFIG-SOT.1).
	// The native adk-path was restored before render; "naia-adk-path" is its cache; "naia-config"
	// is derived from the files here. `mergeBootConfig` drops the `...local` base
	// that previously let a stale persona (알파) overwrite config.json while
	// retaining file-owned onboarding and UI values.
	// `configHydratedRef` gates the debounced file writeback below so it cannot
	// push the stale pre-hydration cache back into config.json (FR-CONFIG-SOT.2).
	useEffect(() => {
		if (showAdkSetup) {
			// (하이드레이션은 부팅/이 effect 재실행 시에만 돈다 — 파일을 외부에서 고쳤으면 리로드 필요.)
			// AdkSetup 화면 동안은 게이트를 **닫아둔다**. 이전에 여기서 hydrated=true 로
			// 마킹해 mount-time syncConfigToFile(아래 boot-sync)이 800ms 뒤 스테일
			// localStorage persona 를 config.json 에 되썼다(2026-07-16 시연장 실측 —
			// persona 21,187자 → 5,953자 클로버). 설정 완료로 showAdkSetup 이 false 가
			// 되면 이 effect 가 재실행돼 파일→캐시 하이드레이션 후 게이트를 연다.
			return;
		}
		// The selected ADK owns the reference voice clip (naia-settings/voice/
		// ref-audio.wav). Hydrate the synchronous synthesis cache here at boot so
		// the restored voice applies even if the settings screen is never opened.
		// Fire-and-forget — restoring the voice must never block boot.
		void import("./lib/voice/ref-audio-api")
			.then(({ hydrateLocalRefAudioB64 }) => hydrateLocalRefAudioB64())
			.catch((error: unknown) => {
				Logger.warn("App", "reference audio hydration failed", {
					error: error instanceof Error ? error.message : String(error),
				});
			});
		let cancelled = false;
		const adkPathAtRead = getAdkPath();
		const genAtRead = fsGenerationRef.current;
		const hasPersistedUiPrefs = (
			cfg: Record<string, unknown> | null,
		): boolean => {
			const prefs = cfg?.uiPreferences;
			return Boolean(
				prefs && typeof prefs === "object" && !Array.isArray(prefs),
			);
		};
		const applyBootHydration = async (
			fileConfig: Record<string, unknown> | null,
			uiConfig: Record<string, unknown> | null,
			lockHeld: boolean,
		): Promise<
			| { kind: "done" }
			| {
					kind: "defer-clean";
					shouldOnboardCleanBoot: boolean;
					uiConfig?: Record<string, unknown> | null;
					freshBridgeSeed?: Record<string, unknown> | null;
			  }
			| { kind: "defer-normal"; uiConfig: Record<string, unknown> | null }
		> => {
			if (
				cancelled ||
				getAdkPath() !== adkPathAtRead ||
				fsGenerationRef.current !== genAtRead
			) {
				return { kind: "done" };
			}
			const adkPath = adkPathAtRead;
			// A selected ADK with no config files is a clean first run. Discard
			// the old render cache so it cannot silently become this ADK's
			// identity, then open the normal onboarding path after the gate is
			// complete. A real read error takes the catch path and leaves the
			// gate closed.
			if (!fileConfig && !uiConfig) {
				const isFreshBridgeWorkspaceSwitch = isFreshBridgeWorkspaceSwitchBoot({
					webMode: isWebMode(),
					fsGeneration: genAtRead,
					bridgeFsActive: isLocalBridgeWebFsActive(),
				});
				if (adkPath && isFreshBridgeWorkspaceSwitch) {
					const cachedBeforeSwitch = loadConfig() as unknown as Record<
						string,
						unknown
					> | null;
					const {
						preservedLocale,
						preservedTtsEnabled,
						preservedUiSeed,
						hasPreservedUiSeed,
						mergedConfigSeed,
						initialAgentConfig,
					} = buildFreshBridgeWorkspaceSeed(
						cachedBeforeSwitch,
						getLocale(),
						adkPath,
					);
					const seedUiConfig = hasPreservedUiSeed ? preservedUiSeed : null;
					setTtsEnabled(preservedTtsEnabled);
					await setLocale(preservedLocale);
					localStorage.removeItem("naia-config");
					if (hasPreservedUiSeed) {
						localStorage.setItem(
							"naia-config",
							JSON.stringify(preservedUiSeed),
						);
					}
					await hydrateUiPreferences(seedUiConfig, {
						adkPath,
						canPersist: false,
					});
					if (
						cancelled ||
						getAdkPath() !== adkPath ||
						fsGenerationRef.current !== genAtRead
					) {
						return { kind: "done" };
					}
					configHydratedRef.current = true;
					completeNaiaConfigHydration();
					saveConfig(mergedConfigSeed);
					try {
						if (lockHeld) {
							await writeNaiaConfigJsonOnlyUnlocked(
								initialAgentConfig,
								adkPath,
							);
						} else {
							await writeNaiaConfigAtPath(initialAgentConfig, adkPath);
						}
					} catch (error) {
						Logger.warn(
							"App",
							"Could not persist fresh bridge workspace config seed",
							{
								error: error instanceof Error ? error.message : String(error),
							},
						);
					}
					if (lockHeld) {
						return {
							kind: "defer-clean",
							shouldOnboardCleanBoot: false,
							uiConfig: seedUiConfig,
							freshBridgeSeed: seedUiConfig,
						};
					}
					await hydrateUiPreferences(seedUiConfig, {
						adkPath,
						canPersist: true,
					});
					if (hasPreservedUiSeed) {
						try {
							await writeNaiaUiConfig(preservedUiSeed, adkPath);
						} catch {
							// Best-effort seed write to empty PC workspace.
						}
					}
					if (
						cancelled ||
						getAdkPath() !== adkPath ||
						fsGenerationRef.current !== genAtRead
					) {
						return { kind: "done" };
					}
					setConfigHydrated(true);
					setShowOnboarding(false);
					setLocaleHydrated(true);
					return { kind: "done" };
				}
				setTtsEnabled(false);
				if (adkPath) {
					const preservedWebBackgroundVideo = isWebMode()
						? (() => {
								const cached = loadConfig() as unknown as Record<
									string,
									unknown
								> | null;
								return typeof cached?.backgroundVideo === "string"
									? cached.backgroundVideo
									: undefined;
							})()
						: undefined;
					localStorage.removeItem("naia-config");
					if (isWebMode() && preservedWebBackgroundVideo) {
						localStorage.setItem(
							"naia-config",
							JSON.stringify({
								backgroundVideo: preservedWebBackgroundVideo,
							}),
						);
					}
					await hydrateUiPreferences(null, {
						adkPath,
						canPersist: false,
					});
					if (
						cancelled ||
						getAdkPath() !== adkPath ||
						fsGenerationRef.current !== genAtRead
					) {
						return { kind: "done" };
					}
					configHydratedRef.current = true;
					completeNaiaConfigHydration();
					// Preserve the locale detected from the OS/browser as the new
					// onboarding seed. The wizard's eventual complete config write
					// persists it; never write a partial config snapshot here.
					const detectedLocale = getLocale();
					const webModeCleanBoot = isWebMode();
					const shouldOnboardCleanBoot = shouldShowOnboardingInWebMode(
						null,
						webModeCleanBoot,
						webModeCleanBoot && isWebAuthenticated(),
						webModeCleanBoot && hasWebResetPendingOnboarding(),
					);
					saveConfig({
						locale: detectedLocale,
						...(preservedWebBackgroundVideo
							? { backgroundVideo: preservedWebBackgroundVideo }
							: {}),
						...(webModeCleanBoot && !shouldOnboardCleanBoot
							? { onboardingComplete: true }
							: {}),
					} as AppConfig);
					if (lockHeld) {
						return { kind: "defer-clean", shouldOnboardCleanBoot };
					}
					await hydrateUiPreferences(null, {
						adkPath,
						canPersist: true,
					});
					if (
						cancelled ||
						getAdkPath() !== adkPath ||
						fsGenerationRef.current !== genAtRead
					) return { kind: "done" };
					setConfigHydrated(true);
					setShowOnboarding(shouldOnboardCleanBoot);
				}
				if (
					cancelled ||
					getAdkPath() !== adkPath ||
					fsGenerationRef.current !== genAtRead
				) {
					return { kind: "done" };
				}
				setLocaleHydrated(true);
				return { kind: "done" };
			}
			// Publish file UI values before the full config merge, but keep
			// persistence closed until that merge has replaced the render cache.
			await hydrateUiPreferences(uiConfig, {
				adkPath,
				canPersist: false,
			});
			if (
				cancelled ||
				getAdkPath() !== adkPath ||
				fsGenerationRef.current !== genAtRead
			) {
				return { kind: "done" };
			}
			const localBeforeMerge = loadConfig() as unknown as Record<
				string,
				unknown
			> | null;
			const merged = mergeBootConfig(
				localBeforeMerge,
				fileConfig ?? null,
				uiConfig ?? null,
			);
			let detectedLocaleConfig: Record<string, unknown> | null = null;
			if (merged) {
				const mergedForBoot =
					isWebMode() &&
					typeof localBeforeMerge?.backgroundVideo === "string" &&
					merged.backgroundVideo === undefined
						? {
								...merged,
								backgroundVideo: localBeforeMerge.backgroundVideo,
							}
						: merged;
				// `naia-adk-path` mirrors the native bootstrap pointer.
				// Never let a stale render-cache workspaceRoot redirect the next
				// file read/write cycle to another workspace.
				const reconciled = reconcileExplicitLocalProfile({
					...mergedForBoot,
					...(adkPath ? { workspaceRoot: adkPath } : {}),
				} as unknown as Parameters<typeof reconcileExplicitLocalProfile>[0]);
				if (!reconciled.locale) {
					reconciled.locale = getLocale();
					detectedLocaleConfig = reconciled as unknown as Record<
						string,
						unknown
					>;
				}
				const webModeHydration = isWebMode();
				const shouldOnboardAfterHydration = shouldShowOnboardingInWebMode(
					reconciled,
					webModeHydration,
					webModeHydration && isWebAuthenticated(),
					webModeHydration && hasWebResetPendingOnboarding(),
				);
				if (
					webModeHydration &&
					!shouldOnboardAfterHydration &&
					reconciled.onboardingComplete !== true
				) {
					reconciled.onboardingComplete = true;
					detectedLocaleConfig = reconciled as unknown as Record<
						string,
						unknown
					>;
				}
				if (reconciled.locale) await setLocale(reconciled.locale);
				if (
					cancelled ||
					getAdkPath() !== adkPath ||
					fsGenerationRef.current !== genAtRead
				) {
					return { kind: "done" };
				}
				saveConfig(reconciled);
				applyTheme(reconciled.theme ?? "midnight");
				applyUiFontScale(reconciled.uiFontScale);
				// Run legacy value migrations after the ADK file has been merged.
				// The mount-time migration can only see the pre-hydration render cache.
				migrateSpeechStyleValues();
				// The file snapshot is authoritative after async hydration. Keep the
				// quick TTS control aligned with it: an explicit false stays off,
				// an omitted value means the default (on).
				setTtsEnabled(reconciled.ttsEnabled ?? true);
				// The ADK file is authoritative after hydration. In particular, this
				// clears a stale onboarding overlay that was selected from an empty or
				// older render cache during the initial mount.
				setShowOnboarding(shouldOnboardAfterHydration);
			}
			configHydratedRef.current = true;
			completeNaiaConfigHydration();
			if (detectedLocaleConfig && adkPath) {
				try {
					if (lockHeld) {
						// Only persist agent-owned fields (locale / onboardingComplete)
						// so boot hydration never clobbers ui-config.json.
						await writeNaiaConfigJsonOnlyUnlocked(
							detectedLocaleConfig,
							adkPath,
						);
					} else {
						await writeNaiaConfigAtPath(detectedLocaleConfig, adkPath);
					}
				} catch (error) {
					Logger.warn("App", "Could not persist detected locale", {
						locale: detectedLocaleConfig.locale,
						error: error instanceof Error ? error.message : String(error),
					});
				}
			}
			// Run legacy migration only after the complete config snapshot is
			// safely cached and the ADK write gate is open, and strictly before
			// `setConfigHydrated(true)` so post-hydration consumers (such as
			// Studio handoff) never race against `hydrateUiPreferences`.
			if (lockHeld && !hasPersistedUiPrefs(uiConfig)) {
				return { kind: "defer-normal", uiConfig };
			}
			await hydrateUiPreferences(uiConfig, {
				adkPath,
				canPersist: true,
			});
			if (
				cancelled ||
				getAdkPath() !== adkPath ||
				fsGenerationRef.current !== genAtRead
			) return { kind: "done" };
			setConfigHydrated(true);
			setLocaleHydrated(true);
			// Re-run the gateway-mode sync now that the file value is in cache
			// (the immediate sync on mount was gated off until this point).
			window.dispatchEvent(new CustomEvent("naia-config-changed"));
			return { kind: "done" };
		};
		const bootHydrationPromise =
			isWebMode() && adkPathAtRead
				? withWebConfigLock(async () => {
						if (
							cancelled ||
							getAdkPath() !== adkPathAtRead ||
							fsGenerationRef.current !== genAtRead
						) {
							return { kind: "done" as const };
						}
						// Read, merge, persist agent-only locale fields, and hydrate
						// preferences inside one cross-tab lock so OPFS reads never
						// collide with another tab's createWritable() (NotReadableError)
						// and stale boot snapshots never clobber concurrent commits.
						const [freshFileConfig, freshUiConfig] = await Promise.all([
							readNaiaConfigUnlocked(adkPathAtRead),
							readNaiaUiConfigUnlocked(adkPathAtRead),
						]);
						return applyBootHydration(freshFileConfig, freshUiConfig, true);
					}).then(async (outcome) => {
						if (
							cancelled ||
							getAdkPath() !== adkPathAtRead ||
							fsGenerationRef.current !== genAtRead
						) return;
						const adkPath = adkPathAtRead;
						if (
							outcome.kind === "defer-clean" ||
							outcome.kind === "defer-normal"
						) {
							const deferredUi =
								outcome.kind === "defer-clean"
									? (outcome.uiConfig ?? null)
									: outcome.uiConfig;
							await hydrateUiPreferences(deferredUi, {
								adkPath,
								canPersist: true,
							});
							if (
								outcome.kind === "defer-clean" &&
								outcome.freshBridgeSeed &&
								Object.keys(outcome.freshBridgeSeed).length > 0
							) {
								try {
									await writeNaiaUiConfig(outcome.freshBridgeSeed, adkPath);
								} catch {
									// Best-effort seed write to empty PC workspace.
								}
							}
							if (
								cancelled ||
								getAdkPath() !== adkPath ||
								fsGenerationRef.current !== genAtRead
							) return;
							setConfigHydrated(true);
							if (outcome.kind === "defer-clean") {
								setShowOnboarding(outcome.shouldOnboardCleanBoot);
								setLocaleHydrated(true);
							} else {
								setLocaleHydrated(true);
								window.dispatchEvent(new CustomEvent("naia-config-changed"));
							}
						}
					})
				: Promise.all([
						readNaiaConfig(adkPathAtRead),
						readNaiaUiConfig(adkPathAtRead),
					]).then(async ([fileConfig, uiConfig]) => {
						await applyBootHydration(fileConfig, uiConfig, false);
					});
		bootHydrationPromise
			.catch((error: unknown) => {
				if (
					cancelled ||
					getAdkPath() !== adkPathAtRead ||
					fsGenerationRef.current !== genAtRead
				) return;
				// Keep the writeback gate closed when workspace hydration fails. The
				// provider/model are intentionally omitted from the log; this is a
				// seam diagnostic, not configuration telemetry.
				Logger.error("App", "workspace config hydration failed", {
					error: error instanceof Error ? error.message : String(error),
				});
				setLocaleHydrated(true);
				if (isWebMode() && !configHydratedRef.current) {
					void restoreStartupBackground({
						isCancelled: () =>
							cancelled ||
							configHydratedRef.current ||
							getAdkPath() !== adkPathAtRead,
						setBackgroundMediaType,
						setBackgroundVideoUrl,
						onFallback: (info) =>
							showGlobalToast(
								info.reason && info.reason !== "not-found"
									? `${t("settings.webAssetMissing")} (${info.reason})`
									: t("settings.webAssetMissing"),
							),
					});
				}
			});
		return () => {
			cancelled = true;
		};
	}, [showAdkSetup, fsGeneration, showGlobalToast]);

	// Auto-allow built-in skills that are always available (no per-session approval needed).
	// Same pattern as BrowserCenterArea auto-allowing browser tools on mount.
	useEffect(() => {
		addAllowedTool("skill_app");
		addAllowedTool("skill_youtube_bgm");
	}, []);

	// #605 — refresh CLI detection into config on app start (Skills tab also refreshes on enter).
	useEffect(() => {
		void import("./lib/cli-detection").then(({ refreshCliDetectionOnBoot }) =>
			refreshCliDetectionOnBoot(),
		);
	}, []);

	useEffect(() => {
		if (!isWebMode() || isKioskDemo()) return;
		const installList = (value: string | null): string => {
			try {
				const config = value ? JSON.parse(value) : null;
				return JSON.stringify([config?.installedWebApps, config?.deletedApps]);
			} catch {
				return "";
			}
		};
		const onStoreStorage = (event: StorageEvent) => {
			if (
				event.key === CONFIG_STORAGE_KEY &&
				event.storageArea === window.localStorage &&
				installList(event.oldValue) !== installList(event.newValue)
			) {
				void loadInstalledApps();
			}
		};
		window.addEventListener("storage", onStoreStorage);
		return () => window.removeEventListener("storage", onStoreStorage);
	}, []);

	useEffect(() => {
		let disposed = false;
		let refreshTimer: number | undefined;
		let unlistenStoreChanged: (() => void) | undefined;
		let unlistenStoreClosed: (() => void) | undefined;
		const refreshAfterStoreChange = () => {
			if (refreshTimer !== undefined) window.clearTimeout(refreshTimer);
			refreshTimer = window.setTimeout(() => {
				void refreshCloudDriveSyncEntitlement();
				void refreshInstalledAppsIfChanged().catch((error: unknown) => {
					Logger.warn(
						"App",
						"Failed to reload installed apps after App Store change",
						{
							error: error instanceof Error ? error.message : String(error),
						},
					);
				});
			}, 300);
		};
		void listen("installed-apps-changed", refreshAfterStoreChange).then(
			(unlisten) => {
				if (disposed) unlisten();
				else unlistenStoreChanged = unlisten;
			},
		);
		void listen("app-store-closed", refreshAfterStoreChange).then(
			(unlisten) => {
				if (disposed) unlisten();
				else unlistenStoreClosed = unlisten;
			},
		);
		return () => {
			disposed = true;
			if (refreshTimer !== undefined) window.clearTimeout(refreshTimer);
			unlistenStoreChanged?.();
			unlistenStoreClosed?.();
		};
	}, []);

	useEffect(() => {
		migrateLegacyDna3OllamaModel();
		migrateSpeechStyleValues();
		migrateLiveProviderToUnifiedModel();
		void refreshCloudDriveSyncEntitlement();
		loadInstalledApps()
			.catch(() => {})
			.finally(() => setInstalledAppsReady(true));
		const handleAdkPathChanged = () => {
			invalidateInstalledApps();
			void loadInstalledApps().catch((error: unknown) => {
				Logger.warn("App", "Failed to reload installed apps after ADK switch", {
					error: error instanceof Error ? error.message : String(error),
				});
			});
		};
		window.addEventListener("naia-adk-path-changed", handleAdkPathChanged);

		const config = loadConfig();
		const adkPath = getAdkPath();
		// main.tsx restored the native pointer before mounting App. Bind the
		// startup replay scope to that snapshot; never resurrect a WebView path.
		const e2eBinding = e2eAdkBindingRef.current;
		const bindAdk =
			e2eBinding &&
			e2eAdkPath &&
			(e2eAdkNeedsBinding || e2eBinding.path === adkPath)
				? e2eBinding.promise
				: adkPath
					? setAdkPath(adkPath).catch((error) => {
							Logger.error("App", "workspace binding failed", {
								error: String(error),
							});
							throw error;
						})
					: Promise.resolve();
		// Secure-store migration must observe the same native ADK binding as the
		// subsequent config reads. If binding fails, keep the legacy/local values
		// intact so a later startup can retry instead of clearing them.
		void bindAdk
			.then(() => migrateLabKeyToNaiaKey())
			.catch((error) => {
				Logger.error("App", "credential migration failed", {
					error: String(error),
				});
			});
		applyPersistedPresentationConfig(config, setNaiaVisible, setNaiaWidth);

		if (showAdkSetup || !configHydratedRef.current) {
			return () => {
				window.removeEventListener(
					"naia-adk-path-changed",
					handleAdkPathChanged,
				);
			};
		}

		const needsOnboarding = !isOnboardingComplete();

		if (needsOnboarding) setShowOnboarding(true);

		// ⚠️ 기동 시 마이크 권한 pre-warm 제거(2026-06-13): WebKitGTK 에서 getUserMedia({audio:true}) 가 특정
		// 오디오 장치(USB Audio IEC958)를 GStreamer 로 열 때 GstIntRange 버그로 web process 스레드를 ~90초
		// 동기 stall 시켜 *전체 기동을 90초 지연*시킨다(실측: unblock 시점에 "Audio devices enumerated" 동시 발생,
		// 모든 invoke 응답이 묶여 한꺼번에 풀림). `.then().catch()` 라도 getUserMedia 의 동기 device-open 이
		// web process 를 막는다. voice/STT(UC2)는 아직 이식 전이라 pre-warm 은 현재 가치 0. 마이크 권한은
		// 실제 voice 사용 시점(getUserMedia in mic-stream/api-stt)에 요청한다. UC2 이식 시 GstIntRange 장치
		// 회피(장치 선택/GStreamer 설정)와 함께 pre-warm 재도입 여부 재검토.
		return () => {
			window.removeEventListener("naia-adk-path-changed", handleAdkPathChanged);
		};
	}, [showAdkSetup]);

	useEffect(() => {
		// Debounced file sync: write naia-settings/config.json on every saveConfig call.
		// Covers all saveConfig callers without patching each one individually.
		let debounceTimer: ReturnType<typeof setTimeout> | null = null;
		let closeUnlisten: (() => void) | null = null;
		let disposed = false;
		const closeUnlistenPromise = getCurrentWindow()
			.onCloseRequested(async (event) => {
				if (debounceTimer) {
					clearTimeout(debounceTimer);
					debounceTimer = null;
				}
				if (!configHydratedRef.current) return;
				const cfg = loadConfig();
				if (!cfg) return;
				try {
					await writeNaiaConfig({
						...(cfg as unknown as Record<string, unknown>),
						...buildNaiaConfigEnv(cfg),
					});
					setConfigSaveError(null);
				} catch (error) {
					event.preventDefault();
					setConfigSaveError(t("settings.saveFailed"));
					Logger.error("App", "workspace config save failed during close", {
						error: error instanceof Error ? error.message : String(error),
					});
				}
			})
			.then((unlisten) => {
				if (disposed) unlisten();
				else closeUnlisten = unlisten;
			})
			.catch((error: unknown) => {
				Logger.warn("App", "close-save listener unavailable", {
					error: error instanceof Error ? error.message : String(error),
				});
			});
		const syncConfigToFile = () => {
			if (debounceTimer) clearTimeout(debounceTimer);
			debounceTimer = setTimeout(() => {
				// FR-CONFIG-SOT.2 — never write the cache back to config.json before
				// it has been hydrated from the files. Otherwise the stale pre-boot
				// localStorage (e.g. a leftover 알파 persona) overwrites the SoT.
				if (!configHydratedRef.current) return;
				if (isWebMode()) {
					void writeNaiaConfigPreservingUiPreferences(() => {
						if (!configHydratedRef.current) return null;
						const current = loadConfig();
						return current
							? {
									...(current as unknown as Record<string, unknown>),
									...buildNaiaConfigEnv(current),
								}
							: null;
					}).catch((error: unknown) => {
						setConfigSaveError(t("settings.saveFailed"));
						Logger.error("App", "workspace config save failed", {
							error: error instanceof Error ? error.message : String(error),
						});
					});
					return;
				}
				const cfg = loadConfig();
				if (cfg)
					void writeNaiaConfig({
						...(cfg as unknown as Record<string, unknown>),
						...buildNaiaConfigEnv(cfg),
					}).catch((error: unknown) => {
						setConfigSaveError(t("settings.saveFailed"));
						Logger.error("App", "workspace config save failed", {
							error: error instanceof Error ? error.message : String(error),
						});
					});
			}, 800);
		};

		// #333 follow-up — boot-time sync. When the user switches between
		// `pnpm run tauri:dev` / `tauri:prod`, the resolved LAB_GATEWAY_URL
		// (config.ts:561, derived from VITE_NAIA_USE_DEV_GATEWAY flag) changes,
		// but the persisted naia-settings/config.json carries the previous
		// mode's NAIA_ANYLLM_BASE_URL until something fires
		// `naia-config-changed`. That caused a stale dev URL to load into the
		// agent and 401 against the wrong gateway after a mode switch.
		// Force one sync on mount so the file always reflects the current
		// build-time gateway resolution.
		syncConfigToFile();

		const updateTitle = () => {
			setAppTitle(loadConfig()?.agentName?.trim() || "Naia");
		};
		const handleConfigChanged = () => {
			// Hydration dispatches this event after config.json has replaced the
			// pre-hydration render cache. Apply presentation values again so a cold
			// start reflects the selected ADK's theme, visibility, and width.
			applyPersistedPresentationConfig(
				loadConfig(),
				setNaiaVisible,
				setNaiaWidth,
			);
			updateTitle();
			syncConfigToFile();
		};
		window.addEventListener("naia-config-changed", handleConfigChanged);
		window.addEventListener("storage", updateTitle);
		return () => {
			disposed = true;
			window.removeEventListener("naia-config-changed", handleConfigChanged);
			window.removeEventListener("storage", updateTitle);
			closeUnlisten?.();
			void closeUnlistenPromise;
			// G-10: flush pending debounced write immediately on unmount / app close.
			// Still gated on hydration (FR-CONFIG-SOT.2) — a flush before hydration
			// would persist the stale cache to config.json.
			if (debounceTimer) {
				clearTimeout(debounceTimer);
				if (configHydratedRef.current) {
					if (isWebMode()) {
						void writeNaiaConfigPreservingUiPreferences(() => {
							const current = loadConfig();
							return current
								? {
										...(current as unknown as Record<string, unknown>),
										...buildNaiaConfigEnv(current),
									}
								: null;
						});
					} else {
						const cfg = loadConfig();
						if (cfg)
							void writeNaiaConfig({
								...(cfg as unknown as Record<string, unknown>),
								...buildNaiaConfigEnv(cfg),
							});
					}
				}
			}
		};
	}, []);

	useEffect(() => {
		if (showOnboarding || !configHydrated) return;
		let active = true;
		let stopDesktopBridgeBoot: (() => void) | null = null;
		void import("./lib/web-runtime/desktop-bridge-boot")
			.then(({ startDesktopBridgeAutoMasterLifecycle }) => {
				if (!active) return;
				stopDesktopBridgeBoot = startDesktopBridgeAutoMasterLifecycle();
			})
			.catch(() => {});
		if (isOnboardingComplete() && !isMasWebCore()) {
			startupUpdateCheckRef.current ??= invoke<boolean>(
				"naia_builtin_updater_allowed",
			)
				.catch(() => false)
				.then((allowed) => (allowed ? checkForUpdate() : null));
			startupUpdateCheckRef.current
				.then((info) => {
					if (!active || !info) return;
					if (!shouldShowStartupUpdatePrompt(info.version)) return;
					setUpdateInfo(info);
					setShowUpdatePrompt(true);
				})
				.catch(() => {});
		}
		if (import.meta.env.MODE !== "web") {
			fetchUnreadAnnouncements()
				.then((list) => {
					if (active && list.length > 0) setAnnouncements(list);
				})
				.catch(() => {});
		}
		return () => {
			active = false;
			stopDesktopBridgeBoot?.();
		};
	}, [configHydrated, showOnboarding]);

	// Follow OS color scheme changes — apply only when saved theme is "system"
	useEffect(() => {
		const mq = window.matchMedia("(prefers-color-scheme: dark)");
		const onChange = () => {
			const config = loadConfig();
			if ((config?.theme ?? "midnight") === "system") {
				applyTheme("system");
			}
		};
		mq.addEventListener("change", onChange);
		return () => mq.removeEventListener("change", onChange);
	}, []);

	// Ctrl+B — toggle Naia app
	const toggleNaia = useCallback(() => {
		setNaiaVisible((prev) => {
			const next = !prev;
			const config = loadConfig();
			if (config) saveConfig({ ...config, appVisible: next });
			return next;
		});
	}, []);

	// R12 (web): starting a character-card roleplay opens the chat with its greeting.
	const openChatForCharcard = useCallback(() => {
		setNaiaVisible(true);
		setChatVisible(true);
		setRailCollapsed(false);
	}, []);
	useCharcardChatStart(openChatForCharcard);

	useEffect(() => {
		const handler = (e: KeyboardEvent) => {
			if ((e.ctrlKey || e.metaKey) && e.key === "b") {
				e.preventDefault();
				toggleNaia();
			}
			if (
				(e.ctrlKey || e.metaKey) &&
				e.altKey &&
				(e.code === "KeyA" || e.key.toLowerCase() === "a")
			) {
				e.preventDefault();
				toggleAiInterferenceEnabled();
			}
			// Explicit full webview reload. Ctrl+R is captured by the workspace
			// (document reload) so it never refreshes the app; Ctrl+Shift+R always
			// reloads — useful to re-launch Herdr / recover a desynced webview.
			if (
				(e.ctrlKey || e.metaKey) &&
				e.shiftKey &&
				e.key.toLowerCase() === "r"
			) {
				e.preventDefault();
				window.location.reload();
			}
		};
		window.addEventListener("keydown", handler);
		return () => window.removeEventListener("keydown", handler);
	}, [toggleAiInterferenceEnabled, toggleNaia]);

	useEffect(() => {
		void naiaWidth;
		window.dispatchEvent(new CustomEvent("naia-width-changed"));
	}, [naiaWidth]);

	// #344: onboarding takes full screen — notify AvatarCanvas to recompute filmOffset
	// biome-ignore lint/correctness/useExhaustiveDependencies: the onboarding transition itself triggers the layout notification
	useEffect(() => {
		window.dispatchEvent(new CustomEvent("naia-width-changed"));
	}, [showOnboarding]);

	useEffect(() => {
		const unlisten = listen<AppInstallRequest>(
			"app_install_requested",
			(event) => {
				setShowAppInstall(false);
				setAppInstallRequest(event.payload);
			},
		);
		return () => {
			unlisten.then((fn) => fn());
		};
	}, []);

	// #484: accept both cold-start argv and subsequent single-instance argv.
	// Keep the path in memory until the keep-alive Workspace API has mounted;
	// never copy it into a URL, storage, or diagnostic log.
	useEffect(() => {
		const queueFile = (path: string | null | undefined) => {
			if (path) setPendingOpenFiles((queue) => [...queue, path]);
		};
		const unlisten = listen<string>("workspace-open-file-request", (event) => {
			queueFile(event.payload);
		});
		const notFoundUnlisten = listen<string>(
			"workspace-file-not-found",
			(event) => {
				if (useAppStore.getState().activeApp !== "workspace") {
					useAppStore.getState().setActiveApp("workspace");
				}
				showGlobalToast(
					t("workspace.fileNotFound", { path: String(event.payload) }),
				);
			},
		);
		void invoke<string | null>("get_startup_open_file")
			.then(queueFile)
			.catch(() => {});
		// #543: 드래그앤드롭도 CLI 와 같은 파이프라인 — OS 실경로를 open-grant 로
		// 등록(경계 밖 read/write 동의)한 canonical 경로만 연다. 크로스플랫폼 공통.
		let dragUnlisten: Promise<() => void> = Promise.resolve(() => {});
		try {
			dragUnlisten = getCurrentWebview().onDragDropEvent((event) => {
				if (event.payload.type !== "drop") return;
				Logger.info("App", "file drag-drop received (#543)", {
					count: event.payload.paths.length,
				});
				for (const dropped of event.payload.paths) {
					void invoke<string>("workspace_register_open_file", { path: dropped })
						.then((granted) => {
							Logger.info("App", "open-grant registered (#543)", { granted });
							queueFile(granted);
						})
						.catch((error) => {
							Logger.warn("App", "open-grant register failed (#543)", {
								error: String(error),
							});
							showGlobalToast(
								t("workspace.fileOpenFailed", { path: String(dropped) }),
							);
						});
				}
			});
		} catch (error) {
			Logger.warn("App", "drag-drop subscribe failed (#543)", {
				error: String(error),
			});
		}
		return () => {
			unlisten.then((fn) => fn());
			notFoundUnlisten.then((fn) => fn());
			dragUnlisten.then((fn) => fn());
		};
	}, [showGlobalToast]);

	useEffect(() => {
		const next = pendingOpenFiles[0];
		if (!next || showSplash || showAdkSetup || showOnboarding) return;
		let attempts = 0;
		let retryTimer: number | undefined;
		const openWhenReady = () => {
			if (useAppStore.getState().activeApp !== "workspace") {
				useAppStore.getState().setActiveApp("workspace");
			}
			const workspace = appRegistry.getApi<WorkspaceAppApi>("workspace");
			if (!workspace) {
				if (++attempts < 100) retryTimer = window.setTimeout(openWhenReady, 50);
				return;
			}
			Logger.info("App", "opening queued file in workspace (#543)", { next });
			workspace.openFile(next);
			setPendingOpenFiles((queue) =>
				queue[0] === next ? queue.slice(1) : queue,
			);
		};
		openWhenReady();
		return () => window.clearTimeout(retryTimer);
	}, [pendingOpenFiles, showAdkSetup, showOnboarding, showSplash]);

	// Studio -> Web Shell SillyTavern V2/V3 Character Card direct handoff
	useEffect(() => {
		if (!isWebMode() || isKioskDemo() || !configHydrated) return;
		let cancelled = false;
		const applyPending = async () => {
			let res: Awaited<ReturnType<typeof consumePendingStudioCharacterCard>>;
			try {
				res = await consumePendingStudioCharacterCard();
			} catch (err) {
				Logger.warn("App", "studio handoff aborted", {
					error: err instanceof Error ? err.message : String(err),
				});
				return;
			}
			if (cancelled || !res.handled) return;
			if (res.ok && res.characterName) {
				if (res.nvaCacheFailed) {
					Logger.warn("App", "studio handoff NVA cache failed", {
						characterName: res.characterName,
					});
					return;
				}
				setShowOnboarding(false);
				setAppTitle(res.characterName);
				// The handoff applied a new character: switch the live avatar
				// state immediately instead of leaving the previous character
				// (or the default) on screen until the next config sync tick.
				const live = resolveStudioHandoffLiveState(res, loadConfig());
				if (live.nvaModel) setNvaModel(live.nvaModel);
				if (live.avatarProvider) setAvatarProvider(live.avatarProvider);
				setTtsEnabled(live.ttsEnabled);
				if (res.nvaCacheFailed) {
					Logger.warn("App", "studio handoff NVA cache failed", {
						characterName: res.characterName,
					});
				}
				void restoreStartupBackground({
					isCancelled: () => cancelled,
					setBackgroundMediaType,
					setBackgroundVideoUrl,
					onFallback: (info) =>
						showGlobalToast(
							info.reason && info.reason !== "not-found"
								? `${t("settings.webAssetMissing")} (${info.reason})`
								: t("settings.webAssetMissing"),
						),
				});
				showGlobalToast(
					t("appShell.characterCardApplied", { name: res.characterName }),
				);
			}
		};
		void applyPending();
		const onStorage = (event: StorageEvent) => {
			if (
				event.key === STUDIO_PENDING_CHARACTER_STORAGE_KEY &&
				event.newValue
			) {
				void applyPending();
			}
		};
		window.addEventListener("storage", onStorage);
		return () => {
			cancelled = true;
			window.removeEventListener("storage", onStorage);
		};
	}, [
		configHydrated,
		setAvatarProvider,
		setBackgroundMediaType,
		setBackgroundVideoUrl,
		setNvaModel,
		setTtsEnabled,
		showGlobalToast,
	]);

	// Restore the active theme scene backgrounds on boot/refresh so the avatar
	// layer matches the saved theme even before any new handoff arrives.
	useEffect(() => {
		if (!configHydrated) return;
		try {
			const cfg = loadConfig();
			const themes = readCharacterThemes(cfg?.uiPreferences?.b2cNvaThemes);
			if (themes.length === 0) return;
			const cards = readCharacterLibrary(cfg?.uiPreferences?.b2cCardLibrary);
			const activeCard = cards.find(
				(c) => c.id === cfg?.uiPreferences?.b2cActiveCardId,
			);
			const activeTheme = activeCard
				? activeCard.themeId
					? themes.find((t) => t.id === activeCard.themeId)
					: undefined
				: themes.find((t) => t.nvaModel === cfg?.nvaModel);
			const scenes = activeTheme?.backgrounds ?? [];
			const store = useAvatarStore.getState();
			if (scenes.length === 0) {
				if (activeCard && store.sceneBackgrounds.length > 0) {
					store.setSceneBackgrounds([]);
					store.setActiveSceneId("");
				}
				return;
			}
			store.setSceneBackgrounds(scenes);
			if (!scenes.some((s) => s.id === store.activeSceneId)) {
				const def =
					scenes.find((s) => s.file === activeTheme?.backgroundVideo) ??
					scenes[0];
				if (def) store.setActiveSceneId(def.id);
			}
		} catch (error) {
			Logger.warn("App", "theme scene restore skipped", {
				error: String(error),
			});
		}
	}, [configHydrated]);

	// Logged-in web users hitting `no-webgpu` on the on-device provider switch
	// to the cloud provider automatically instead of stranding on the error wall.
	// Guests keep the manual login/cloud-recovery guidance.
	useEffect(() => {
		if (!isWebMode() || isKioskDemo() || !configHydrated) return;
		const autoCloudFallbackRef = { current: false };
		const tryAutoCloudFallback = () => {
			if (autoCloudFallbackRef.current) return;
			if (!isWebAuthenticated()) return;
			const cfg = loadConfig();
			if (!cfg) return;
			const status = getWebModelStatus();
			if (status.errorKind !== "no-webgpu") return;
			autoCloudFallbackRef.current = true;
			void import("./lib/web-runtime/web-cloud-fallback").then(
				({
					shouldAutoCloudFallbackAfterNoWebgpu,
					applyNoWebgpuCloudFallback,
				}) => {
					if (!shouldAutoCloudFallbackAfterNoWebgpu(cfg, status.errorKind)) {
						autoCloudFallbackRef.current = false;
						return;
					}
					return applyNoWebgpuCloudFallback(cfg, {
						restartAgentBridge: async () => {
							const { restartAgentBridgeSession } = await import(
								"./lib/web-runtime/agent-bridge"
							);
							restartAgentBridgeSession();
						},
					}).then(() => {
						window.dispatchEvent(new CustomEvent("naia-config-changed"));
						showGlobalToast(t("appShell.autoCloudFallback"));
						Logger.info("App", "auto cloud fallback after no-webgpu", {});
					});
				},
			).catch((error) => {
				autoCloudFallbackRef.current = false;
				Logger.warn("App", "auto cloud fallback after no-webgpu failed", {
					error: String(error),
				});
			});
		};
		tryAutoCloudFallback();
		const offStatus = subscribeWebModelStatus(tryAutoCloudFallback);
		window.addEventListener("naia-web-auth-changed", tryAutoCloudFallback);
		window.addEventListener("naia-config-changed", tryAutoCloudFallback);
		return () => {
			offStatus();
			window.removeEventListener(
				"naia-web-auth-changed",
				tryAutoCloudFallback,
			);
			window.removeEventListener("naia-config-changed", tryAutoCloudFallback);
		};
	}, [configHydrated, showGlobalToast]);

	// The persisted two-way preference controls chat placement across apps.
	const uiMode = showOnboarding
		? "onboarding"
		: showAdkSetup
			? "setup"
			: usesWebAgentCore()
				? "app"
				: chatModeOverride;
	if (slugGuardDecision === "checking") {
		return (
			<main
				data-testid="web-slug-checking"
				style={{ minHeight: "100dvh", background: "#060d14" }}
			/>
		);
	}
	if (
		slugGuardDecision.status !== "none" &&
		slugGuardDecision.status !== "authorized"
	) {
		return <WebSlugOwnerGuard decision={slugGuardDecision} />;
	}
	if (isWebLoginRequired() && !webAuthenticated) {
		return <WebLoginScreen authError={webAuthError} />;
	}
	return (
		<>
			<AppShellFrame
				showMacSafariNotice={true}
				appReady={appReady}
				bootComplete={appReady && installedAppsReady}
				backgroundFallback={backgroundFallback}
				backgroundMediaType={backgroundMediaType}
				backgroundVideoUrl={backgroundVideoUrl}
				bgmVideoUrl={bgmVideoUrl}
				onSplashDone={onSplashDone}
				setNaiaWidth={setNaiaWidth}
				mainContent={{
					activeApp,
					announcements,
					appInstallRequest,
					appTitle,
					avatarProvider,
					chatModeOverride,
					chatDragRef,
					chatHeight,
					chatVisible,
					configSaveError,
					naiaVisible,
					naiaWidth,
					nvaModel,
					onAdkSetupComplete: () => {
						setShowSplash(true);
						setLocaleHydrated(false);
						configHydratedRef.current = false;
						setConfigHydrated(false);
						setShowAdkSetup(false);
					},
					onOnboardingComplete: () => {
						onboardingAvatarPreviewRef.current = null;
						const completedConfig = loadConfig();
						if (completedConfig?.ttsEnabled !== undefined)
							setTtsEnabled(completedConfig.ttsEnabled);
						Logger.info("App", "Onboarding complete — mounting main app apps");
						setShowOnboarding(false);
					},
					railCollapsed,
					setAnnouncements,
					setAppInstallRequest,
					setChatHeight,
					setChatMode,
					setChatVisible,
					setShowAppInstall,
					setShowUpdatePrompt,
					setUpdateInfo,
					showAdkSetup,
					showAppInstall,
					showOnboarding,
					showSplash,
					showUpdatePrompt,
					toggleNaia,
					toggleRailCollapsed,
					uiMode,
					updateInfo,
				}}
			/>
			<WebLoginPromptModal />
			<Suspense fallback={null}>
				<LazyBugReportConsentHost />
			</Suspense>
			<WebAppInstallLink ready={configHydrated && !showAdkSetup && !showOnboarding} />
			<CloudSyncModePrompt
				ready={webAuthenticated && configHydrated && !showAdkSetup && !showOnboarding}
			/>
			{globalToast && (
				<div
					className="workspace-app__idle-toast"
					style={{
						position: "fixed",
						top: "24px",
						left: "50%",
						transform: "translateX(-50%)",
						zIndex: 99999,
					}}
					role="alert"
					data-usage-event="shell.set-global-toast-1.click" onClick={() => setGlobalToast(null)}
				>
					{globalToast}
				</div>
			)}
		</>
	);
}
