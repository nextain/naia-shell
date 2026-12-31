import { useChatStore } from "../../stores/chat";
import { getAdkPath, writeNaiaConfigAtPath } from "../adk-store";
import {
	type AppConfig,
	CONFIG_STORAGE_KEY,
	LAB_GATEWAY_URL,
	loadConfig,
	resolveRuntimeWebBaseUrl,
	saveConfig,
} from "../config";
import { NAIA_INSTANCE_URLS } from "../naia-instance-urls";
import { getLocale } from "../i18n";
import {
	isCapacitorNativeRuntime,
	MOBILE_OAUTH_REDIRECT_URL,
} from "../mobile/capacitor-runtime";
import { isBrowserOnline } from "../mobile/embedded-boot";
import { isKioskDemo } from "../kiosk-demo/flag";
import {
	clearCachedLabCredits,
	fetchLabBalancePayload,
	parseLabCredits,
	primeLabCredits,
} from "../lab-balance";
import { getDefaultLlmModel } from "../llm/registry";
import { fetchNaiaChatModels } from "../llm/small-model";
import { Logger } from "../logger";
import { makeOnboardingSession } from "../onboarding-core";
import { applyNaiaCloudModelDefaults, effectiveMainRole } from "../slots/model";
import { DEFAULT_PULIP_VOICE } from "../tts/pulip-voice-constants";
import { emitWebEvent } from "./event-bus";
import {
	dispatchOpfsAccountSessionLock,
	dispatchOpfsAccountSessionSync,
} from "./opfs-account-session-bus";
import { WEB_ADK_PATH, webAdkOpfsPath } from "./web-adk-path";
import { readWebAppInstallId, WEB_APP_INSTALL_PARAM } from "./web-app-install-link";
import { getWebBasePath, isDesktopWebCore, isWebMode } from "./web-assets";
import { getWebFs } from "./web-fs";
import { hasWebResetPendingOnboarding } from "./web-reset";
import { INITIAL_WEB_WORKSPACE_CONFIG } from "./web-workspace-commands";

export const WEB_OAUTH_STATE_STORAGE_KEY = "naia-web-oauth-state";
const WEB_OAUTH_INSTALL_STORAGE_KEY = "naia-web-oauth-install-app";
export const WEB_REMOTE_KEY_STORAGE_KEY = "naia-remote-key";
export const WEB_REMOTE_USER_ID_STORAGE_KEY = "naia-remote-user-id";
export const DEFAULT_WEB_LOGIN_BASE_URL = "https://naia.land";
export const PORTAL_WEB_KEY_ENDPOINT = "/api/gateway/web-key";
export const PORTAL_AUTH_SESSION_ENDPOINT = "/api/auth/session";
const KEEP_LOCAL_MODEL_STATE_PREFIX = "keep-local-model:";

export type PortalSessionSyncStatus =
	| "synced"
	| "already_authenticated"
	| "unauthenticated"
	| "rate_limited"
	| "error";

export interface PortalSessionSyncResult {
	ok: boolean;
	status: PortalSessionSyncStatus;
}

export type PortalSessionReconcileStatus =
	| "valid"
	| "logged_out"
	| "switched"
	| "skipped"
	| "error";

let portalSyncAttempted = false;
let lastPortalSyncResult: PortalSessionSyncResult | null = null;
let inFlightPortalSync: Promise<PortalSessionSyncResult> | null = null;
let portalReconcileAttempted = false;
let lastPortalReconcileResult: PortalSessionReconcileStatus | null = null;
let inFlightPortalReconcile: Promise<PortalSessionReconcileStatus> | null =
	null;
let recover401Attempted = false;
let inFlightRecover401: Promise<boolean> | null = null;

/** 단위 시험용 포털 세션 동기화·401 복구 가드 초기화. */
export function resetPortalSyncGuardForTests(): void {
	portalSyncAttempted = false;
	lastPortalSyncResult = null;
	inFlightPortalSync = null;
	portalReconcileAttempted = false;
	lastPortalReconcileResult = null;
	inFlightPortalReconcile = null;
	recover401Attempted = false;
	inFlightRecover401 = null;
}

let webLoginRequiredOverride: boolean | null = null;

/** 단위 시험용 로그인 게이트 오버라이드. null이면 빌드/환경 변수 기본 동작으로 복귀. */
export function setWebLoginRequiredForTests(value: boolean | null): void {
	webLoginRequiredOverride = value;
}

/**
 * 웹판 로그인 기준 주소.
 * 우선순위: `envOverride` → 런타임 `dev.naia.land` 호스트 → `VITE_NAIA_WEB_LOGIN_BASE` → `VITE_NAIA_WEB_BASE_URL` → 런타임 `*.naia.land` 호스트 → 정식 서비스 기본값(`https://naia.land`).
 */
export function getWebLoginBaseUrl(envOverride?: string): string {
	const explicitOverride = envOverride?.trim().replace(/\/+$/, "");
	if (explicitOverride && explicitOverride.length > 0) {
		return explicitOverride;
	}

	const runtimeHost =
		typeof window !== "undefined"
			? (window.location?.hostname ?? "").toLowerCase()
			: "";
	if (
		runtimeHost === "dev.naia.land" ||
		runtimeHost.endsWith(".dev.naia.land")
	) {
		return resolveRuntimeWebBaseUrl({
			fallback: NAIA_INSTANCE_URLS.dev.web,
		});
	}

	const candidates = [
		import.meta.env.VITE_NAIA_WEB_LOGIN_BASE as string | undefined,
		import.meta.env.VITE_NAIA_WEB_BASE_URL as string | undefined,
	];
	for (const candidate of candidates) {
		const trimmed = candidate?.trim().replace(/\/+$/, "");
		if (trimmed && trimmed.length > 0) {
			return trimmed;
		}
	}

	if (
		runtimeHost === "www.naia.land" ||
		runtimeHost.endsWith(".naia.land")
	) {
		return resolveRuntimeWebBaseUrl({
			fallback: DEFAULT_WEB_LOGIN_BASE_URL,
		});
	}

	return DEFAULT_WEB_LOGIN_BASE_URL;
}

/**
 * 웹판 포털/매뉴얼 기준 주소 별칭 (`getWebLoginBaseUrl` SSOT 위임).
 */
export function getWebBaseUrl(envOverride?: string): string {
	return getWebLoginBaseUrl(envOverride);
}

/**
 * 빌드/테스트 설정상 로그인 문이 명시적으로 꺼져(`VITE_NAIA_WEB_LOGIN_REQUIRED=0`) 있는가.
 */
export function isWebLoginGateDisabled(envOverride?: string): boolean {
	if (webLoginRequiredOverride !== null) return !webLoginRequiredOverride;
	const raw =
		envOverride ??
		(import.meta.env.VITE_NAIA_WEB_LOGIN_REQUIRED as string | undefined);
	const trimmed = raw?.trim();
	return trimmed === "0" || trimmed === "false";
}

/**
 * 웹판 로그인 첫 화면 강제 여부 (pl-04).
 * 정식 웹 1차에서는 비로그인 방문자가 브라우저 로컬 WebGPU 모델 + 무료 브라우저 음성으로
 * 즉시 체험할 수 있도록 기본값은 끔(`false`)이며, `VITE_NAIA_WEB_LOGIN_REQUIRED=1` 일 때만 강제한다.
 */
export function isWebLoginRequired(envOverride?: string): boolean {
	if (isDesktopWebCore()) return false;
	if (isCapacitorNativeRuntime()) return false;
	if (webLoginRequiredOverride !== null) return webLoginRequiredOverride;
	if (!isWebMode()) return false;
	const raw =
		envOverride ??
		(import.meta.env.VITE_NAIA_WEB_LOGIN_REQUIRED as string | undefined);
	const trimmed = raw?.trim().toLowerCase();
	return trimmed === "1" || trimmed === "true";
}

/** 데스크톱 Rust 콜백(`lib.rs:256-260`)과 동일한 키 형식 검증. */
export function isValidWebAuthKey(key: string): boolean {
	return (
		typeof key === "string" &&
		key.length >= 10 &&
		key.length <= 256 &&
		/^[a-zA-Z0-9._-]+$/.test(key)
	);
}

/** CSRF 방어용 무작위 OAuth state 생성 (소문자 16진수 64자리 `/^[0-9a-f]{64}$/`). */
export function generateWebOAuthState(): string {
	if (
		typeof crypto === "undefined" ||
		typeof crypto.getRandomValues !== "function"
	) {
		throw new Error("crypto.getRandomValues is required for OAuth state");
	}
	const bytes = new Uint8Array(32);
	crypto.getRandomValues(bytes);
	return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

/**
 * 데스크톱과 동일한 매개변수(`redirect=desktop&app=naia-os&source=web&redirect_uri=<웹판 주소>/auth/callback&state=<무작위>`)로
 * 같은 탭 이동용 로그인 주소를 조립한다.
 */
export function buildWebLoginRedirectUrl(opts?: {
	lang?: string;
	origin?: string;
	state?: string;
	baseUrl?: string;
	basePath?: string;
	pathname?: string;
}): { url: string; state: string; redirectUri: string } {
	const lang = (opts?.lang || getLocale() || "ko").trim();
	const origin = (
		opts?.origin ||
		(typeof window !== "undefined"
			? window.location.origin
			: "http://localhost:5173")
	).replace(/\/+$/, "");
	const state = (opts?.state || generateWebOAuthState()).trim();
	const baseUrl = getWebLoginBaseUrl(opts?.baseUrl);
	const currentPathname =
		opts?.pathname ??
		(typeof window !== "undefined" ? window.location.pathname : "/");
	const slugMatch = /^\/visual-agent\/([a-z0-9](?:[a-z0-9-]{1,28}[a-z0-9]))(?:\/|$)/i.exec(
		currentPathname,
	);
	const basePath = getWebBasePath(opts?.basePath);
	const useMobileDeepLink = !opts?.origin && isCapacitorNativeRuntime();
	const redirectUri = useMobileDeepLink
		? MOBILE_OAUTH_REDIRECT_URL
		: slugMatch && !opts?.basePath
			? `${origin}/visual-agent/${slugMatch[1].toLowerCase()}/auth/callback`
			: `${origin}${basePath}auth/callback`;
	const params = new URLSearchParams({
		redirect: "desktop",
		app: "naia-os",
		source: "web",
		redirect_uri: redirectUri,
		state,
	});
	return {
		url: `${baseUrl}/${lang}/login?${params.toString()}`,
		state,
		redirectUri,
	};
}

/** state를 브라우저 저장소에 기록하고 같은 탭에서 로그인 페이지로 이동한다. */
export function startWebLoginRedirect(opts?: {
	lang?: string;
	origin?: string;
	pathname?: string;
	search?: string;
	basePath?: string;
	state?: string;
	baseUrl?: string;
	keepLocalModel?: boolean;
	navigate?: (url: string) => void;
}): { url: string; state: string; redirectUri: string } {
	const built = buildWebLoginRedirectUrl(opts);
	const storedState = opts?.keepLocalModel
		? KEEP_LOCAL_MODEL_STATE_PREFIX + built.state
		: built.state;
	try {
		if (typeof sessionStorage !== "undefined") {
			sessionStorage.setItem(WEB_OAUTH_STATE_STORAGE_KEY, storedState);
			const search = opts?.search ?? (typeof window !== "undefined" ? window.location.search : "");
			const appId = readWebAppInstallId(new URLSearchParams(search));
			if (appId) {
				sessionStorage.setItem(WEB_OAUTH_INSTALL_STORAGE_KEY, new URLSearchParams({
					state: built.state,
					[WEB_APP_INSTALL_PARAM]: appId,
				}).toString());
			} else {
				sessionStorage.removeItem(WEB_OAUTH_INSTALL_STORAGE_KEY);
			}
		}
	} catch {
		// ignore sessionStorage failure
	}
	try {
		if (typeof localStorage !== "undefined") {
			localStorage.setItem(WEB_OAUTH_STATE_STORAGE_KEY, storedState);
		}
	} catch {
		// ignore localStorage failure
	}
	const navigate =
		opts?.navigate ??
		((targetUrl: string) => {
			if (typeof window !== "undefined") {
				if (isCapacitorNativeRuntime()) {
					const opened = window.open(targetUrl, "_system");
					if (!opened) {
						window.location.assign(targetUrl);
					}
					return;
				}
				window.location.assign(targetUrl);
			}
		});
	navigate(built.url);
	return built;
}

export interface CompleteWebNaiaLoginOptions {
	/**
	 * 서버 OAuth 콜백(`onboarding_complete` / `new_user`)이나 호출자가 명시한 온보딩 완료 여부.
	 * 생략되면 기존 사용자 설정 및 키오스크 모드를 바탕으로 판정한다.
	 */
	onboardingComplete?: boolean;
	/** Keep the selected model until the user checks credits and switches in chat. */
	keepLocalModel?: boolean;
}

function parseCallbackBooleanFlag(raw: string): boolean | undefined {
	const normalized = raw.trim().toLowerCase();
	if (normalized === "1" || normalized === "true") return true;
	if (normalized === "0" || normalized === "false") return false;
	return undefined;
}

/**
 * 정식 웹 로그인 완료 시 `onboardingComplete` 값을 결정한다.
 * - 키오스크 시연(`isKioskDemo()`)에서는 항상 `true`를 유지한다.
 * - 서버/호출자가 `onboardingComplete` 불리언을 명시하면 그 값을 따른다.
 * - 동일 사용자가 재로그인했고, 미로그인 초기 OPFS 자동 시드(`webAutoDefaultModel && !naiaUserId && !userName`)가 아닌
 *   실제 사용자 설정(`onboardingComplete: boolean`)이 이미 저장되어 있으면 그 값을 보존한다.
 * - 그 외 신규 가입자 첫 로그인 또는 다른 계정으로 전환된 경우에는 `false`를 반환해 정식 웹 온보딩 플로우로 진입시킨다.
 */
export function resolveWebLoginOnboardingComplete(input: {
	existing?: {
		onboardingComplete?: boolean;
		naiaUserId?: string;
		userName?: string;
		webAutoDefaultModel?: boolean;
	} | null;
	previousUserId?: string;
	nextUserId?: string;
	explicitOnboardingComplete?: boolean;
}): boolean {
	if (isKioskDemo()) {
		return true;
	}
	if (typeof input.explicitOnboardingComplete === "boolean") {
		return input.explicitOnboardingComplete;
	}
	const existing = input.existing;
	const effectivePrevUser =
		input.previousUserId?.trim() || existing?.naiaUserId?.trim() || undefined;
	const effectiveNextUser = input.nextUserId?.trim() || undefined;
	const switchedAccount = Boolean(
		effectivePrevUser &&
			effectiveNextUser &&
			effectivePrevUser !== effectiveNextUser,
	);
	if (switchedAccount) {
		return false;
	}
	if (typeof existing?.onboardingComplete === "boolean") {
		const isUnauthenticatedAutoSeed =
			existing.onboardingComplete === true &&
			existing.webAutoDefaultModel === true &&
			!existing.naiaUserId &&
			!existing.userName;
		if (!isUnauthenticatedAutoSeed) {
			return existing.onboardingComplete;
		}
	}
	return false;
}

/**
 * 데스크톱 `AdkSetupScreen.tsx` / `OnboardingWizard.tsx` 와 동일하게
 * `onboarding-core` 의 `onNaiaAuthCallback` 을 거쳐 키를 저장하고 로그인 상태를 확정한다.
 */
export async function completeWebNaiaLogin(
	naiaKey: string,
	naiaUserId?: string,
	opts?: CompleteWebNaiaLoginOptions,
): Promise<void> {
	if (!isValidWebAuthKey(naiaKey)) {
		throw new Error("invalid_naia_key");
	}
	const adkPath = getAdkPath();
	const kiosk = isKioskDemo();
	try {
		const session = makeOnboardingSession();
		await session.onNaiaAuthCallback(naiaKey, WEB_ADK_PATH);
	} catch {
		// 웹판에서는 write_agent_key가 desktop-only이므로 실패를 무시하고 브라우저 저장소에 보관한다.
	}

	const previousUserId = getWebAuthenticatedUserId();
	const nextUserId = naiaUserId?.trim() || undefined;
	let workspace: Partial<AppConfig> | null = null;
	let canWriteWorkspace = false;
	if (!kiosk && adkPath === WEB_ADK_PATH) {
		try {
			const raw = await getWebFs().readText(webAdkOpfsPath("naia-settings/config.json"));
			const parsed: unknown = raw === null ? null : JSON.parse(raw);
			if (raw === null || (parsed && typeof parsed === "object" && !Array.isArray(parsed))) {
				workspace = parsed as Partial<AppConfig> | null;
				canWriteWorkspace = true;
			}
		} catch {
			// Keep the render cache available if the workspace cannot be read.
		}
	}
	let existing = loadConfig();
	const cachedConfig = typeof localStorage === "undefined"
		? null
		: localStorage.getItem(CONFIG_STORAGE_KEY);
	// The initial cache is a placeholder until the workspace has been hydrated.
	if (!existing || existing.webAutoDefaultModel === true) {
		if (workspace) {
			existing = {
				...existing,
				...workspace,
				webAutoDefaultModel: workspace.webAutoDefaultModel,
			} as AppConfig;
		} else if (canWriteWorkspace) {
			existing = { ...INITIAL_WEB_WORKSPACE_CONFIG, ...existing } as AppConfig;
		}
	}
	const usesCloudDefault = (config: AppConfig | null) => {
		if (!config) return true;
		const main = effectiveMainRole(config);
		if (!main.provider || !main.model) return true;
		return !opts?.keepLocalModel &&
			config.webAutoDefaultModel === true &&
			(main.provider === "webllm" ||
				(main.provider === "nextain" && !previousUserId && !config.naiaUserId && !config.userName));
	};
	const models = !kiosk && usesCloudDefault(existing) && isBrowserOnline()
		? await fetchNaiaChatModels(LAB_GATEWAY_URL)
		: null;
	if (getAdkPath() !== adkPath) {
		throw new Error("The login callback belongs to a different ADK.");
	}
	if (typeof localStorage !== "undefined" && localStorage.getItem(CONFIG_STORAGE_KEY) !== cachedConfig) {
		const latest = loadConfig();
		if (latest && (latest.webAutoDefaultModel !== true || !workspace || workspace.webAutoDefaultModel === true)) {
			existing = latest;
		}
	}
	const hasActiveCardBeforeLogin =
		typeof existing?.uiPreferences?.b2cActiveCardId === "string" &&
		existing.uiPreferences.b2cActiveCardId.trim().length > 0;
	const onboardingComplete = hasActiveCardBeforeLogin
		? true
		: resolveWebLoginOnboardingComplete({
				existing,
				previousUserId,
				nextUserId,
				explicitOnboardingComplete: opts?.onboardingComplete,
			});
	const useCloudDefault = !kiosk && usesCloudDefault(existing);
	const existingMain = existing ? effectiveMainRole(existing) : undefined;
	const shouldSeedPulipVoice = !kiosk && !existing?.ttsProvider;
	let next: AppConfig = {
		...(existing ?? {}),
		provider: existingMain?.provider || existing?.provider || "nextain",
		model: existingMain?.model || existing?.model || getDefaultLlmModel("nextain"),
		apiKey: existing?.apiKey ?? "",
		...(shouldSeedPulipVoice
			? {
					ttsEnabled: existing?.ttsEnabled ?? true,
					ttsProvider: "pulip" as const,
					ttsVoice: existing?.ttsVoice || DEFAULT_PULIP_VOICE,
				}
			: {}),
		naiaUserId: nextUserId,
		onboardingComplete,
	};
	if (useCloudDefault) {
		next = applyNaiaCloudModelDefaults(next, models);
		if (canWriteWorkspace) {
			try {
				await writeNaiaConfigAtPath(next as unknown as Record<string, unknown>, adkPath);
			} catch {
				Logger.warn("WebAuth", "Could not persist the cloud model selection");
			}
			if (getAdkPath() !== adkPath) {
				throw new Error("The login callback belongs to a different ADK.");
			}
		}
	}
	if (typeof localStorage !== "undefined") {
		localStorage.setItem(WEB_REMOTE_KEY_STORAGE_KEY, naiaKey);
		if (nextUserId) {
			localStorage.setItem(WEB_REMOTE_USER_ID_STORAGE_KEY, nextUserId);
		} else {
			localStorage.removeItem(WEB_REMOTE_USER_ID_STORAGE_KEY);
		}
	}
	saveConfig(next);

	if (previousUserId !== nextUserId) {
		useChatStore.getState().newConversation();
	}

	if (!kiosk && nextUserId) {
		dispatchOpfsAccountSessionSync(nextUserId, naiaKey);
	} else if (!kiosk) {
		dispatchOpfsAccountSessionLock();
	}

	emitWebEvent("naia_auth_complete", {
		naiaKey,
		...(naiaUserId ? { naiaUserId } : {}),
	});
	if (typeof window !== "undefined") {
		window.dispatchEvent(new CustomEvent("naia-web-auth-changed"));
	}
}

export interface WebAuthCallbackResult {
	handled: boolean;
	ok: boolean;
	error?: "state_mismatch" | "invalid_key";
	naiaKey?: string;
	naiaUserId?: string;
}

/**
 * `/auth/callback` 으로 돌아왔을 때 `#`(hash) 우선·쿼리 폴백으로 `state` 확인 뒤
 * `key`(`code=gw-*` 폴백)·`user_id`를 받아 브라우저 저장소에 저장하고 주소창을 `/` 로 정리한다.
 */
export async function consumeWebAuthCallbackFromUrl(
	rawUrl: string,
): Promise<WebAuthCallbackResult> {
	let parsed: URL;
	try {
		parsed = new URL(rawUrl.trim());
	} catch {
		return { handled: false, ok: false };
	}
	const isMobileCallback =
		parsed.protocol === "land.naia.app:" &&
		parsed.hostname.toLowerCase() === "auth" &&
		parsed.pathname.replace(/\/+$/, "") === "/callback";
	const pathname = isMobileCallback ? "/auth/callback" : parsed.pathname;
	return consumeWebAuthCallbackFromLocation(
		{
			pathname,
			search: parsed.search,
			hash: parsed.hash,
		},
		() => {},
	);
}

export async function consumeWebAuthCallbackFromLocation(
	loc?: { pathname: string; search: string; hash?: string },
	replaceUrl?: (cleanUrl: string) => void,
): Promise<WebAuthCallbackResult> {
	const currentLoc =
		loc ??
		(typeof window !== "undefined"
			? {
					pathname: window.location.pathname,
					search: window.location.search,
					hash: window.location.hash,
				}
			: null);
	if (!currentLoc) return { handled: false, ok: false };

	const normalizedPath = currentLoc.pathname.replace(/\/+$/, "") || "/";
	const isAuthCallbackPath =
		normalizedPath === "/auth/callback" ||
		normalizedPath.endsWith("/auth/callback");

	const hashParams = new URLSearchParams(
		(currentLoc.hash ?? "").replace(/^#/, ""),
	);
	const queryParams = new URLSearchParams(currentLoc.search);
	const isDirectHashKeyHandoff =
		!isAuthCallbackPath &&
		(hashParams.has("key") ||
			(hashParams.get("code")?.trim().startsWith("gw-") ?? false));

	if (!isAuthCallbackPath && !isDirectHashKeyHandoff) {
		return { handled: false, ok: false };
	}

	const callbackParamNames = [
		"state",
		"key",
		"code",
		"user_id",
		"onboarding_complete",
		"new_user",
	] as const;
	const hasAnyHashParam = callbackParamNames.some((name) =>
		hashParams.has(name),
	);
	const sourceParams =
		isDirectHashKeyHandoff || hasAnyHashParam ? hashParams : queryParams;
	const getCallbackParam = (
		name: (typeof callbackParamNames)[number],
	): string => sourceParams.get(name)?.trim() ?? "";

	const returnedState = getCallbackParam("state");

	let expectedState = "";
	let pendingInstallApp: string | null = null;
	try {
		if (typeof sessionStorage !== "undefined") {
			expectedState =
				sessionStorage.getItem(WEB_OAUTH_STATE_STORAGE_KEY)?.trim() ?? "";
			sessionStorage.removeItem(WEB_OAUTH_STATE_STORAGE_KEY);
			const pending = new URLSearchParams(
				sessionStorage.getItem(WEB_OAUTH_INSTALL_STORAGE_KEY) ?? "",
			);
			sessionStorage.removeItem(WEB_OAUTH_INSTALL_STORAGE_KEY);
			if (pending.get("state") === returnedState) {
				pendingInstallApp = readWebAppInstallId(pending);
			}
		}
	} catch {
		// ignore
	}
	try {
		if (typeof localStorage !== "undefined") {
			if (!expectedState) {
				expectedState =
					localStorage.getItem(WEB_OAUTH_STATE_STORAGE_KEY)?.trim() ?? "";
			}
			localStorage.removeItem(WEB_OAUTH_STATE_STORAGE_KEY);
		}
	} catch {
		// ignore
	}

	const cleanAddress =
		replaceUrl ??
		((cleanUrl: string) => {
			if (
				typeof window !== "undefined" &&
				typeof window.history?.replaceState === "function"
			) {
				window.history.replaceState({}, "", cleanUrl);
			}
		});
	let cleanTargetPath = "/";
	if (isAuthCallbackPath) {
		const prefix = normalizedPath.slice(0, -"/auth/callback".length);
		cleanTargetPath = !prefix
			? "/"
			: prefix.startsWith("/visual-agent/")
				? prefix
				: `${prefix}/`;
	} else {
		cleanTargetPath = currentLoc.pathname || "/";
	}
	const preservedQuery = new URLSearchParams(currentLoc.search);
	for (const authKey of callbackParamNames) {
		preservedQuery.delete(authKey);
	}
	const cleanCallbackAddress = () => {
		const preservedSearch = preservedQuery.toString();
		cleanAddress(preservedSearch ? `${cleanTargetPath}?${preservedSearch}` : cleanTargetPath);
	};

	const keepLocalModel = expectedState.startsWith(KEEP_LOCAL_MODEL_STATE_PREFIX);
	if (keepLocalModel) {
		expectedState = expectedState.slice(KEEP_LOCAL_MODEL_STATE_PREFIX.length);
	}
	const requireStateValidation =
		isAuthCallbackPath || Boolean(expectedState) || Boolean(returnedState);
	if (
		requireStateValidation &&
		(!expectedState || returnedState !== expectedState)
	) {
		cleanCallbackAddress();
		Logger.warn("WebAuth", "OAuth callback state mismatch");
		return { handled: true, ok: false, error: "state_mismatch" };
	}

	const codeParam = getCallbackParam("code");
	const rawKey = (
		getCallbackParam("key") || (codeParam.startsWith("gw-") ? codeParam : "")
	).trim();
	if (!isValidWebAuthKey(rawKey)) {
		cleanCallbackAddress();
		Logger.warn("WebAuth", "OAuth callback invalid key format");
		return { handled: true, ok: false, error: "invalid_key" };
	}
	if (isAuthCallbackPath && pendingInstallApp) {
		preservedQuery.set(WEB_APP_INSTALL_PARAM, pendingInstallApp);
	}
	cleanCallbackAddress();

	const userId = getCallbackParam("user_id") || undefined;
	const explicitOnboardingFlag = parseCallbackBooleanFlag(
		getCallbackParam("onboarding_complete"),
	);
	const explicitNewUserFlag = parseCallbackBooleanFlag(
		getCallbackParam("new_user"),
	);
	const onboardingComplete =
		explicitOnboardingFlag !== undefined
			? explicitOnboardingFlag
			: explicitNewUserFlag !== undefined
				? !explicitNewUserFlag
				: undefined;
	await completeWebNaiaLogin(rawKey, userId, { onboardingComplete, keepLocalModel });
	return {
		handled: true,
		ok: true,
		naiaKey: rawKey,
		naiaUserId: userId,
	};
}

/** 브라우저 저장소 또는 설정에서 유효한 웹 인증 키를 읽는다. */
export function getWebAuthKey(): string | undefined {
	if (typeof localStorage !== "undefined") {
		const remoteKey = localStorage.getItem(WEB_REMOTE_KEY_STORAGE_KEY)?.trim();
		if (remoteKey && isValidWebAuthKey(remoteKey)) return remoteKey;
	}
	const cfgKey = loadConfig()?.naiaKey?.trim();
	if (cfgKey && isValidWebAuthKey(cfgKey)) return cfgKey;
	return undefined;
}

/** 브라우저 저장소에 유효한 나이아 로그인 키가 보관되어 있는가. */
export function isWebAuthenticated(): boolean {
	if (typeof localStorage === "undefined") return false;
	const remoteKey = localStorage.getItem(WEB_REMOTE_KEY_STORAGE_KEY)?.trim();
	if (remoteKey && isValidWebAuthKey(remoteKey)) return true;
	const cfgKey = loadConfig()?.naiaKey?.trim();
	if (cfgKey && isValidWebAuthKey(cfgKey)) return true;
	return false;
}

export function getWebAuthenticatedUserId(): string | undefined {
	if (typeof localStorage === "undefined") return undefined;
	const remoteUser = localStorage
		.getItem(WEB_REMOTE_USER_ID_STORAGE_KEY)
		?.trim();
	if (remoteUser) return remoteUser;
	return loadConfig()?.naiaUserId?.trim() || undefined;
}

/** 로그아웃 단추로만 브라우저 저장소의 로그인 키를 지우고 첫 로그인 화면으로 되돌린다. */
export function logoutWebSession(): void {
	dispatchOpfsAccountSessionLock();
	try {
		if (typeof localStorage !== "undefined") {
			localStorage.removeItem(WEB_REMOTE_KEY_STORAGE_KEY);
			localStorage.removeItem(WEB_REMOTE_USER_ID_STORAGE_KEY);
			localStorage.removeItem(WEB_OAUTH_STATE_STORAGE_KEY);
		}
	} catch {
		// ignore
	}
	try {
		if (typeof sessionStorage !== "undefined") {
			sessionStorage.removeItem(WEB_OAUTH_STATE_STORAGE_KEY);
			sessionStorage.removeItem(WEB_OAUTH_INSTALL_STORAGE_KEY);
		}
	} catch {
		// ignore
	}
	const existing = loadConfig();
	if (existing) {
		saveConfig({
			...existing,
			naiaKey: undefined,
			naiaUserId: undefined,
		});
	}
	useChatStore.getState().newConversation();
	if (typeof window !== "undefined") {
		window.dispatchEvent(new CustomEvent("naia-web-auth-changed"));
	}
}

/** No OAuth event or credential-bearing result/log: the demo key stays in auth storage. */
export function seedKioskDemoWebAuth(): boolean {
	if (!isKioskDemo()) return false;
	const key = (
		import.meta.env.VITE_NAIA_KIOSK_DEMO_KEY as string | undefined
	)?.trim();
	Logger.debug("WebAuth", "kiosk credential seed requested");
	if (!key || !isValidWebAuthKey(key)) return false;
	localStorage.setItem(WEB_REMOTE_KEY_STORAGE_KEY, key);
	localStorage.removeItem(WEB_REMOTE_USER_ID_STORAGE_KEY);
	return true;
}

export type KioskDemoAuthVerification =
	| { ok: true; credits: number }
	| { ok: false; reason: "missing-key" | "unavailable" | "lookup-failed" };

/**
 * 시연 전용 열쇠로 게이트웨이 잔액(`/v1/profile/balance`)을 확인해
 * 크레딧이 0 이하임이 확인될 때만 시연 불가(`unavailable`)를 반환한다.
 * 잔액 조회가 실패하면 1회 다시 시도하고, 그래도 실패하면 `lookup-failed`를 반환한다.
 */
export async function verifyKioskDemoWebAuth(opts?: {
	gatewayUrl?: string;
	fetchBalance?: (gatewayUrl: string, naiaKey: string) => Promise<unknown>;
}): Promise<KioskDemoAuthVerification> {
	const envKey = import.meta.env.VITE_NAIA_KIOSK_DEMO_KEY as string | undefined;
	if (envKey !== undefined && !seedKioskDemoWebAuth()) {
		return { ok: false, reason: "missing-key" };
	}
	if (envKey === undefined) {
		seedKioskDemoWebAuth();
	}
	const key =
		typeof localStorage !== "undefined"
			? (localStorage.getItem(WEB_REMOTE_KEY_STORAGE_KEY)?.trim() ?? "")
			: "";
	if (!key || !isValidWebAuthKey(key)) {
		return { ok: false, reason: "missing-key" };
	}
	const gatewayUrl = (opts?.gatewayUrl || LAB_GATEWAY_URL).trim();
	const fetchBalance = opts?.fetchBalance ?? fetchLabBalancePayload;
	for (let attempt = 0; attempt < 2; attempt += 1) {
		try {
			const payload = await fetchBalance(gatewayUrl, key);
			const credits = parseLabCredits(payload);
			if (credits !== null) {
				if (credits <= 0) {
					return { ok: false, reason: "unavailable" };
				}
				primeLabCredits(credits);
				return { ok: true, credits };
			}
		} catch {
			// retry once on transient balance lookup failure
		}
	}
	return { ok: false, reason: "lookup-failed" };
}

function isBareLoopbackHost(hostname?: string | null): boolean {
	const normalized = (hostname ?? "").trim().toLowerCase();
	return (
		normalized === "127.0.0.1" ||
		normalized === "::1" ||
		normalized === "[::1]"
	);
}

/**
 * 동일 출처 포털 세션 쿠키(`POST /api/gateway/web-key`)로 `/app` 로그인 키를 자동 동기화한다.
 * - 동시 호출은 단일 요청(`inFlightPortalSync`)으로 병합한다.
 * - `force !== true` 이면 이미 인증된 경우 네트워크 요청 없이 `already_authenticated` 를 반환하고,
 *   페이지 로드당 최대 1회만 시도한다.
 * - 401/429/오류는 조용히 실패하며 재시도 루프를 만들지 않는다.
 */
export async function syncWebAuthFromPortalSession(opts?: {
	fetchImpl?: typeof fetch;
	force?: boolean;
}): Promise<PortalSessionSyncResult> {
	if (inFlightPortalSync) {
		return inFlightPortalSync;
	}
	if (opts?.force !== true) {
		if (isWebAuthenticated()) {
			if (!isKioskDemo()) {
				const persistedKey = getWebAuthKey();
				const persistedUserId = getWebAuthenticatedUserId();
				if (persistedKey && persistedUserId) {
					dispatchOpfsAccountSessionSync(persistedUserId, persistedKey);
				}
			}
			return { ok: true, status: "already_authenticated" };
		}
		if (portalSyncAttempted) {
			return (
				lastPortalSyncResult ?? { ok: false, status: "unauthenticated" }
			);
		}
	}

	// Standalone local static web builds served on bare loopback IPs (127.0.0.1 / [::1])
	// have no co-hosted naia.land Next.js portal; skip the guaranteed-404 probe cleanly.
	if (
		!opts?.fetchImpl &&
		typeof window !== "undefined" &&
		isBareLoopbackHost(window.location?.hostname)
	) {
		portalSyncAttempted = true;
		lastPortalSyncResult = { ok: false, status: "unauthenticated" };
		return lastPortalSyncResult;
	}

	portalSyncAttempted = true;
	const run = (async (): Promise<PortalSessionSyncResult> => {
		const fetchFn =
			opts?.fetchImpl ?? (typeof fetch === "function" ? fetch : null);
		if (!fetchFn) {
			return { ok: false, status: "error" };
		}
		let response: Response;
		try {
			response = await fetchFn(PORTAL_WEB_KEY_ENDPOINT, {
				method: "POST",
				credentials: "same-origin",
			});
		} catch {
			return { ok: false, status: "error" };
		}
		if (response.status === 401) {
			return { ok: false, status: "unauthenticated" };
		}
		if (response.status === 429) {
			return { ok: false, status: "rate_limited" };
		}
		if (!response.ok) {
			return { ok: false, status: "error" };
		}
		let payload: { key?: unknown; userId?: unknown; slug?: unknown } | null =
			null;
		try {
			const parsed: unknown = await response.json();
			if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
				payload = parsed as { key?: unknown; userId?: unknown; slug?: unknown };
			}
		} catch {
			return { ok: false, status: "error" };
		}
		const rawKey = typeof payload?.key === "string" ? payload.key.trim() : "";
		if (!isValidWebAuthKey(rawKey)) {
			return { ok: false, status: "error" };
		}
		const userId =
			typeof payload?.userId === "string" && payload.userId.trim().length > 0
				? payload.userId.trim()
				: undefined;
		const existing = loadConfig();
		const onboardingComplete =
			hasWebResetPendingOnboarding() || existing?.onboardingComplete === false
				? false
				: true;
		try {
			await completeWebNaiaLogin(rawKey, userId, { onboardingComplete });
		} catch {
			return { ok: false, status: "error" };
		}
		clearCachedLabCredits();
		if (typeof window !== "undefined") {
			window.dispatchEvent(new CustomEvent("naia_auth_ready"));
		}
		return { ok: true, status: "synced" };
	})();

	inFlightPortalSync = run.finally(() => {
		inFlightPortalSync = null;
	});
	const result = await inFlightPortalSync;
	lastPortalSyncResult = result;
	return result;
}

/**
 * 게이트웨이 401 응답 시 페이지 세션당 엄격히 1회만 포털 세션에서 새 키를 재발급받는다.
 * 재발급 키가 다시 401 을 받아도 무한 루프에 빠지지 않는다.
 */
export async function recoverWebAuthOn401(opts?: {
	fetchImpl?: typeof fetch;
}): Promise<boolean> {
	if (inFlightRecover401) {
		return inFlightRecover401;
	}
	if (recover401Attempted) {
		return false;
	}
	recover401Attempted = true;
	const run = (async (): Promise<boolean> => {
		const res = await syncWebAuthFromPortalSession({
			fetchImpl: opts?.fetchImpl,
			force: true,
		});
		if (res.status === "synced") {
			clearCachedLabCredits();
			if (typeof window !== "undefined") {
				window.dispatchEvent(new CustomEvent("naia_auth_ready"));
			}
			return true;
		}
		return false;
	})();
	inFlightRecover401 = run.finally(() => {
		inFlightRecover401 = null;
	});
	return inFlightRecover401;
}

/**
 * 이미 로그인된 `/app` 세션과 동일 출처 포털 세션(`GET /api/auth/session`)을 대조한다.
 * - 키오스크 시연 모드이거나 미인증 상태면 `"skipped"`를 반환하고 키를 건드리지 않는다.
 * - 네트워크 오류, `404`/`429`/`5xx`, 비-JSON(HTML fallback 등) 응답 시 절대 로그아웃하지 않고 `"error"`를 반환한다.
 * - `401` 또는 `200` + `null`/`{}`(`user` 없음)으로 포털 로그아웃이 확인되면 `logoutWebSession()` + `clearCachedLabCredits()` 후 `"logged_out"`을 반환한다.
 * - 포털 세션 사용자가 현재 사용자와 다르면 `syncWebAuthFromPortalSession({ force: true })`로 전환하고 `"switched"`를 반환한다.
 */
export async function reconcileWebAuthWithPortalSession(opts?: {
	fetchImpl?: typeof fetch;
	force?: boolean;
}): Promise<PortalSessionReconcileStatus> {
	if (isKioskDemo() || !isWebAuthenticated()) {
		return "skipped";
	}
	if (inFlightPortalReconcile) {
		return inFlightPortalReconcile;
	}
	if (opts?.force !== true && portalReconcileAttempted) {
		return lastPortalReconcileResult ?? "valid";
	}

	portalReconcileAttempted = true;
	const run = (async (): Promise<PortalSessionReconcileStatus> => {
		const fetchFn =
			opts?.fetchImpl ?? (typeof fetch === "function" ? fetch : null);
		if (!fetchFn) {
			return "error";
		}
		let response: Response;
		try {
			response = await fetchFn(PORTAL_AUTH_SESSION_ENDPOINT, {
				method: "GET",
				credentials: "same-origin",
				cache: "no-store",
			});
		} catch {
			return "error";
		}

		if (response.status === 401) {
			logoutWebSession();
			clearCachedLabCredits();
			return "logged_out";
		}
		if (!response.ok) {
			return "error";
		}

		let parsed: unknown;
		try {
			parsed = await response.json();
		} catch {
			return "error";
		}

		if (
			parsed !== null &&
			(typeof parsed !== "object" || Array.isArray(parsed))
		) {
			return "error";
		}

		const sessionUser =
			parsed && typeof parsed === "object"
				? (parsed as { user?: unknown }).user
				: null;
		const hasUser = Boolean(
			sessionUser &&
				typeof sessionUser === "object" &&
				!Array.isArray(sessionUser),
		);
		if (!hasUser) {
			logoutWebSession();
			clearCachedLabCredits();
			return "logged_out";
		}

		const portalUserId =
			typeof (sessionUser as { id?: unknown }).id === "string"
				? (sessionUser as { id: string }).id.trim()
				: "";
		const currentUserId = getWebAuthenticatedUserId();
		if (portalUserId && currentUserId && portalUserId !== currentUserId) {
			const synced = await syncWebAuthFromPortalSession({
				fetchImpl: opts?.fetchImpl,
				force: true,
			});
			return synced.ok && synced.status === "synced" ? "switched" : "error";
		}

		return "valid";
	})();

	inFlightPortalReconcile = run.finally(() => {
		inFlightPortalReconcile = null;
	});
	const result = await inFlightPortalReconcile;
	lastPortalReconcileResult = result;
	return result;
}
