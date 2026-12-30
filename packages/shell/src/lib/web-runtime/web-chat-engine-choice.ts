import { getMobileBridgeTransportPolicy } from "../mobile/capacitor-runtime";
import { isDesktopBridgeIpcAvailable } from "./local-bridge-desktop-ipc";
import { installVivariCodexEngineFromBuild } from "./vivari-codex-assets";
import { isMasWebCore, isWebMode } from "./web-assets";
import {
	type WebChatEngine,
	getLocalBridgeAgent,
	getVivariCodexBridge,
	getWebChatEngine,
	isMobileBrowserRuntime,
	resolveAutoWebChatEngine,
	setWebChatEngine,
} from "./web-engine-select";

const LOCAL_BRIDGE_CONFIG_KEY = "naia-local-bridge-config";
const LOCAL_BRIDGE_TOKEN_KEY = "naia-local-bridge-token";
const LOCAL_BRIDGE_TOKEN_TARGET_KEY = "naia-local-bridge-token-target";
const DEFAULT_LOCAL_BRIDGE_BASE_URL = "http://127.0.0.1:3940";

function readExpectedLocalBridgeTargetKeyFast(): string {
	const policy = getMobileBridgeTransportPolicy();
	try {
		if (typeof localStorage !== "undefined") {
			const raw = localStorage.getItem(LOCAL_BRIDGE_CONFIG_KEY);
			if (raw) {
				const parsed = JSON.parse(raw) as {
					transportMode?: unknown;
					baseUrl?: unknown;
					relayUrl?: unknown;
					bridgeId?: unknown;
				} | null;
				if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
					const relayUrl =
						typeof parsed.relayUrl === "string"
							? parsed.relayUrl.trim()
							: "";
					const bridgeId =
						typeof parsed.bridgeId === "string"
							? parsed.bridgeId.trim()
							: "";
					if (
						(policy.requireRemoteRelay || parsed.transportMode === "relay") &&
						relayUrl.length > 0 &&
						bridgeId.length > 0
					) {
						return `relay|${relayUrl}|${bridgeId}`;
					}
					const baseUrl =
						typeof parsed.baseUrl === "string" && parsed.baseUrl.trim()
							? parsed.baseUrl.trim().replace(/\/+$/, "")
							: DEFAULT_LOCAL_BRIDGE_BASE_URL;
					return `http|${baseUrl}`;
				}
			}
		}
	} catch {
		// ignore
	}
	return `http|${DEFAULT_LOCAL_BRIDGE_BASE_URL}`;
}

function isLocalBridgeTokenPersistenceAllowedFast(): boolean {
	try {
		if (typeof localStorage !== "undefined") {
			const raw = localStorage.getItem(LOCAL_BRIDGE_CONFIG_KEY);
			if (raw) {
				const parsed = JSON.parse(raw) as { persistToken?: unknown } | null;
				if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
					return parsed.persistToken !== false;
				}
			}
		}
	} catch {
		// ignore
	}
	return true;
}

function isRemoteWssRelayTargetKeyFast(
	targetKey: string | null | undefined,
): boolean {
	if (typeof targetKey !== "string" || !targetKey.startsWith("relay|")) {
		return false;
	}
	const parts = targetKey.split("|");
	if (parts.length !== 3) return false;
	const relayUrl = parts[1]?.trim() ?? "";
	const bridgeId = parts[2]?.trim() ?? "";
	if (!relayUrl || !bridgeId) return false;
	try {
		const parsed = new URL(relayUrl);
		if (parsed.protocol !== "wss:") return false;
		if (parsed.username || parsed.password) return false;
		const normalized = parsed.hostname
			.toLowerCase()
			.replace(/^\[|\]$/g, "")
			.replace(/\.+$/, "");
		if (!normalized) return false;
		if (
			normalized === "localhost" ||
			normalized.endsWith(".localhost") ||
			normalized === "::1" ||
			normalized === "0.0.0.0" ||
			normalized === "::" ||
			normalized.startsWith("0.") ||
			normalized.startsWith("127.") ||
			normalized.startsWith("::ffff:127.") ||
			normalized.startsWith("::ffff:7f") ||
			normalized.startsWith("::ffff:0.") ||
			normalized.startsWith("::ffff:0:") ||
			/^::ffff:(?:0|[0-9a-f]{1,2}):[0-9a-f]{1,4}$/.test(normalized)
		) {
			return false;
		}
		return true;
	} catch {
		return false;
	}
}

function readLocalBridgeTokenFast(): string | null {
	const expectedTargetKey = readExpectedLocalBridgeTargetKeyFast();
	if (
		getMobileBridgeTransportPolicy().requireRemoteRelay &&
		!isRemoteWssRelayTargetKeyFast(expectedTargetKey)
	) {
		return null;
	}
	try {
		if (typeof sessionStorage !== "undefined") {
			const s = sessionStorage.getItem(LOCAL_BRIDGE_TOKEN_KEY);
			if (s && s.trim().length > 0) {
				const storedTarget =
					sessionStorage.getItem(LOCAL_BRIDGE_TOKEN_TARGET_KEY)?.trim() || null;
				if (storedTarget !== null && storedTarget !== expectedTargetKey) {
					return null;
				}
				return s.trim();
			}
		}
	} catch {
		// ignore
	}
	if (!isLocalBridgeTokenPersistenceAllowedFast()) {
		return null;
	}
	try {
		if (typeof localStorage !== "undefined") {
			const l = localStorage.getItem(LOCAL_BRIDGE_TOKEN_KEY);
			if (l && l.trim().length > 0) {
				const storedTarget =
					localStorage.getItem(LOCAL_BRIDGE_TOKEN_TARGET_KEY)?.trim() || null;
				if (storedTarget !== null && storedTarget !== expectedTargetKey) {
					return null;
				}
				return l.trim();
			}
		}
	} catch {
		// ignore
	}
	return null;
}

async function restoreLocalBridgeRuntime(baseUrl?: string): Promise<void> {
	const { activateLocalBridgeEngine } = await import(
		"./local-bridge-lifecycle"
	);
	activateLocalBridgeEngine(baseUrl ? { baseUrl } : undefined);
}

export type WebChatEngineSelectStatus = "ready" | "unavailable";

export interface InstalledChatEngine {
	dispose: () => void;
}

export type InstallChatEngine = () => Promise<InstalledChatEngine>;

export type WebChatEngineSyncStatus = "direct" | "ready" | "unavailable";

let installedDispose: (() => void) | null = null;
let installEpoch = 0;
let inFlightInstall: {
	epoch: number;
	promise: Promise<WebChatEngineSyncStatus>;
} | null = null;
let inFlightDesktopBridgeHydrate: {
	epoch: number;
	promise: Promise<"ready" | "preserved" | "fallback">;
} | null = null;

/** 단위 시험이 설치 손잡이와 in-flight 잠금을 버릴 때만 쓴다. */
export function forgetInstalledChatEngineForTests(): void {
	installedDispose = null;
	inFlightInstall = null;
	inFlightDesktopBridgeHydrate = null;
	installEpoch = 0;
}

function invalidateAndDispose(): void {
	installEpoch += 1;
	inFlightInstall = null;
	inFlightDesktopBridgeHydrate = null;
	const previous = installedDispose;
	installedDispose = null;
	previous?.();
}

/** Invalidates a pending automatic Vivari install when local pairing takes over. */
export function invalidatePendingVivariInstall(): void {
	invalidateAndDispose();
}

export interface LocalBridgeHydrateDeps {
	hasLocalBridgeToken?: () => boolean;
	restoreLocalBridge?: () => Promise<boolean>;
	canAutoStartDesktopBridge?: () => boolean;
	probeLocalBridgeHealth?: () => Promise<{ ok: boolean; baseUrl?: string }>;
	autoStartDesktopBridge?: () => Promise<{
		ok: boolean;
		baseUrl?: string;
		message?: string;
	}>;
	activateLocalBridge?: (opts?: { baseUrl?: string }) => void | Promise<void>;
}

async function activateHydratedLocalBridge(
	deps: LocalBridgeHydrateDeps | undefined,
	baseUrl?: string,
): Promise<void> {
	if (deps?.activateLocalBridge) {
		await deps.activateLocalBridge(baseUrl ? { baseUrl } : undefined);
	} else if (deps?.restoreLocalBridge) {
		await deps.restoreLocalBridge();
	} else {
		await restoreLocalBridgeRuntime(baseUrl);
	}
}

/**
 * 저장된 `local-bridge` 선택을 복원한다 [R7-H3][R8-H3].
 * - 웹/MAS 환경에서는 세션/로컬 스토리지에 토큰이 있으면 즉시 브릿지 에이전트·WebFS·워커 설정을 복원한다.
 * - 비-MAS 데스크톱(Tauri IPC 가용)에서는 `persistToken: true`로 토큰이 남아 있더라도
 *   이전 세션의 `--port 0` 사이드카가 종료되었을 수 있으므로 곧바로 `"ready"`를 단정하지 않고
 *   `/health` 프로브로 도달 가능성을 확인한다.
 *   - 도달 가능하면 `activateLocalBridgeEngine({ baseUrl })`로 에이전트·WebFS·워커 설정을 동기화한다.
 *   - 도달 불가하거나 토큰이 없으면 `autoStartAndPairDesktopBridge()` + `activateLocalBridgeEngine({ baseUrl })`로
 *     내장 사이드카를 재기동·재페어링하고, 실제 실패한 경우에만 `"fallback"`을 반환해 호출부가 `direct`로 폴백한다.
 */
async function hydrateStoredLocalBridge(
	readStored: () => WebChatEngine,
	deps?: LocalBridgeHydrateDeps,
): Promise<"ready" | "preserved" | "fallback"> {
	const hasTok = (
		deps?.hasLocalBridgeToken ?? (() => Boolean(readLocalBridgeTokenFast()))
	)();
	// A live paired agent is authoritative only when its credential still exists.
	if (hasTok && getLocalBridgeAgent() && readStored() === "local-bridge") {
		return "ready";
	}
	const canAutoStart = (
		deps?.canAutoStartDesktopBridge ??
		(() => !isWebMode() && !isMasWebCore() && isDesktopBridgeIpcAvailable())
	)();
	if (!canAutoStart) {
		// Web/MAS: never activate without an offline-safe probe. The injected
		// (or default) restore only resolves "ready" after /health + Bearer
		// auth verification; offline bridges fall back without touching WebFS.
		if (!hasTok) {
			return "fallback";
		}
		const restoreLocalBridge =
			deps?.restoreLocalBridge ??
			(() =>
				import("./local-bridge-reconnect").then((mod) =>
					mod.reconnectPersistedLocalBridgeOnBoot(),
				));
		let restored = false;
		try {
			restored = (await restoreLocalBridge()) === true;
		} catch {
			restored = false;
		}
		if (readStored() === "local-bridge" && (restored || getLocalBridgeAgent())) {
			if (getLocalBridgeAgent()) {
				return "ready";
			}
			await activateHydratedLocalBridge(deps);
			return "ready";
		}
		return "fallback";
	}
	if (
		inFlightDesktopBridgeHydrate &&
		inFlightDesktopBridgeHydrate.epoch === installEpoch
	) {
		return inFlightDesktopBridgeHydrate.promise;
	}
	const myEpoch = installEpoch;
	const promise = (async (): Promise<"ready" | "preserved" | "fallback"> => {
		try {
			if (hasTok) {
				const probeHealth =
					deps?.probeLocalBridgeHealth ??
					(async () => {
						const { loadLocalBridgeConfig, probeLocalBridge } = await import(
							"./local-bridge-client"
						);
						const baseUrl = loadLocalBridgeConfig().baseUrl;
						const health = await probeLocalBridge(baseUrl);
						return { ok: Boolean(health?.ok), baseUrl };
					});
				let probeRes: { ok: boolean; baseUrl?: string } = { ok: false };
				try {
					probeRes = await probeHealth();
				} catch {
					probeRes = { ok: false };
				}
				if (
					myEpoch !== installEpoch ||
					(readStored() !== "local-bridge" && !getLocalBridgeAgent())
				) {
					return "fallback";
				}
				if (probeRes.ok) {
					await activateHydratedLocalBridge(deps, probeRes.baseUrl);
					return "ready";
				}
			}
			const autoStart =
				deps?.autoStartDesktopBridge ??
				(async (): Promise<{
					ok: boolean;
					baseUrl?: string;
					message?: string;
				}> => {
					const [
						{
							getLocalBridgeTargetKey,
							getLocalBridgeToken,
							getLocalBridgeTokenGeneration,
							loadLocalBridgeConfig,
						},
						{ autoStartAndPairDesktopBridge },
					] = await Promise.all([
						import("./local-bridge-client"),
						import("./local-bridge-desktop-ipc"),
					]);
					const startCfg = loadLocalBridgeConfig();
					const startTargetKey = getLocalBridgeTargetKey(startCfg);
					const startTokenGen = getLocalBridgeTokenGeneration();
					const result = await autoStartAndPairDesktopBridge({
						persistToken: startCfg.persistToken,
						getPersistToken: () => loadLocalBridgeConfig().persistToken,
						shouldCommit: () =>
							myEpoch === installEpoch &&
							getLocalBridgeTokenGeneration() === startTokenGen &&
							getLocalBridgeTargetKey(loadLocalBridgeConfig()) ===
								startTargetKey,
						preserveDifferentLiveSession: true,
					});
					if (result.ok) {
						const committedTargetKey = getLocalBridgeTargetKey({
							...loadLocalBridgeConfig(),
							transportMode: "http",
							baseUrl: result.baseUrl,
						});
						const liveToken = getLocalBridgeToken(committedTargetKey);
						if (myEpoch !== installEpoch || liveToken !== result.token) {
							return { ok: false };
						}
					}
					return result;
				});
			const res = await autoStart();
			if (
				myEpoch !== installEpoch ||
				(readStored() !== "local-bridge" && !getLocalBridgeAgent())
			) {
				return "fallback";
			}
			if (res.ok) {
				await activateHydratedLocalBridge(deps, res.baseUrl);
				return "ready";
			}
			if (res.message === "external_session_active") {
				return "preserved";
			}
			return "fallback";
		} catch {
			return "fallback";
		} finally {
			if (inFlightDesktopBridgeHydrate?.epoch === myEpoch) {
				inFlightDesktopBridgeHydrate = null;
			}
		}
	})();
	inFlightDesktopBridgeHydrate = { epoch: myEpoch, promise };
	return promise;
}

function runDedupedInstall(opts: {
	install: InstallChatEngine;
	onInstalled?: () => void;
	onUnavailable: () => void;
}): Promise<WebChatEngineSyncStatus> {
	if (inFlightInstall && inFlightInstall.epoch === installEpoch) {
		return inFlightInstall.promise;
	}
	const myEpoch = ++installEpoch;
	const previous = installedDispose;
	installedDispose = null;
	previous?.();

	const promise = (async (): Promise<WebChatEngineSyncStatus> => {
		try {
			const installed = await opts.install();
			if (myEpoch !== installEpoch) {
				installed.dispose();
				return getWebChatEngine() === "local-bridge" && getLocalBridgeAgent()
					? "ready"
					: "direct";
			}
			installedDispose = installed.dispose;
			opts.onInstalled?.();
			return "ready";
		} catch {
			if (myEpoch !== installEpoch) {
				return getWebChatEngine() === "local-bridge" && getLocalBridgeAgent()
					? "ready"
					: "direct";
			}
			// Network, WASM, worker, and timeout failures must all leave a usable
			// selection; the known error codes are not an exhaustive failure set.
			opts.onUnavailable();
			return "unavailable";
		} finally {
			if (inFlightInstall?.epoch === myEpoch) {
				inFlightInstall = null;
			}
		}
	})();

	inFlightInstall = { epoch: myEpoch, promise };
	return promise;
}

/**
 * 학생 대화 진입점의 엔진 선택을 반영한다.
 * vivari-codex 를 고르면 빌드 번들로 설치를 시도하고, 모바일이거나 자산이 없으면
 * 대역으로 잇지 않고 직접 대화로 되돌린 뒤 `unavailable` 을 알린다.
 * 직접 대화를 고르면 설치된 엔진을 내려놓는다.
 */
export async function selectWebChatEngine(
	engine: WebChatEngine,
	deps?: {
		install?: InstallChatEngine;
		readStored?: () => WebChatEngine;
		store?: (next: WebChatEngine) => void;
		isMobile?: () => boolean;
	},
): Promise<WebChatEngineSelectStatus> {
	const store = deps?.store ?? setWebChatEngine;
	const isMobile = deps?.isMobile ?? isMobileBrowserRuntime;
	if (engine === "local-bridge") {
		invalidateAndDispose();
		store("local-bridge");
		return "ready";
	}
	if (engine !== "vivari-codex") {
		invalidateAndDispose();
		store("direct");
		return "ready";
	}
	if (isMobile()) {
		invalidateAndDispose();
		store("direct");
		return "unavailable";
	}
	const myEpoch = ++installEpoch;
	inFlightInstall = null;
	const previous = installedDispose;
	installedDispose = null;
	previous?.();
	try {
		const installed = await (
			deps?.install ?? installVivariCodexEngineFromBuild
		)();
		if (myEpoch !== installEpoch) {
			installed.dispose();
			return "ready";
		}
		installedDispose = installed.dispose;
		store("vivari-codex");
		return "ready";
	} catch {
		if (myEpoch === installEpoch) store("direct");
		return "unavailable";
	}
}

/**
 * 저장된 선택을 실제 브리지와 맞춘다. vivari-codex 가 저장돼 있는데
 * 브리지가 없으면(부팅·로그인·재시작 직후) 설치를 시도한다.
 * 모바일 런타임에서는 저장값이 vivari-codex여도 설치하지 않고 direct로 정리한다.
 */
export async function syncWebChatEngineWithStoredChoice(
	deps?: {
		install?: InstallChatEngine;
		readStored?: () => WebChatEngine;
		store?: (next: WebChatEngine) => void;
		readBridge?: () => unknown;
		isMobile?: () => boolean;
	} & LocalBridgeHydrateDeps,
): Promise<WebChatEngineSyncStatus> {
	const readStored = deps?.readStored ?? getWebChatEngine;
	const store = deps?.store ?? setWebChatEngine;
	const readBridge = deps?.readBridge ?? getVivariCodexBridge;
	const isMobile = deps?.isMobile ?? isMobileBrowserRuntime;
	if (readStored() === "local-bridge") {
		const hydrated = await hydrateStoredLocalBridge(readStored, deps);
		if (hydrated === "ready") {
			return "ready";
		}
		if (hydrated === "preserved") {
			return "unavailable";
		}
		if (readStored() === "local-bridge" && !getLocalBridgeAgent()) {
			store("direct");
		}
		return "direct";
	}
	if (isMobile()) {
		invalidateAndDispose();
		if (readStored() === "vivari-codex") store("direct");
		return "direct";
	}
	if (readStored() !== "vivari-codex") return "direct";
	if (readBridge()) return "ready";
	return runDedupedInstall({
		install: deps?.install ?? installVivariCodexEngineFromBuild,
		onInstalled: () => {
			if (readStored() === "vivari-codex") return;
			if (readStored() !== "local-bridge" || !getLocalBridgeAgent()) {
				store("vivari-codex");
			}
		},
		onUnavailable: () => {
			if (readStored() === "vivari-codex") store("direct");
		},
	});
}

/**
 * 인증·프로바이더·격리 상태에 따라 Vivari Codex 브리지를 자동으로 설치·해제한다.
 * - 모바일에서는 항상 `direct`로 유지한다.
 * - 로그인 + 클라우드(`nextain`) + 교차 출처 격리 시 수동 선택 없이 `vivari-codex` 브리지를 설치한다.
 * - 자산 누락·비격리 환경에서는 오류 알림 없이 조용히 `direct` 로 폴백한다.
 * - 로그아웃 또는 로컬/비클라우드 전환 시 설치된 Vivari 브리지를 정리하고 `direct` 로 되돌린다.
 */
export async function syncWebChatEngineWithAuth(
	deps?: {
		install?: InstallChatEngine;
		resolveEngine?: () => WebChatEngine;
		readStored?: () => WebChatEngine;
		store?: (next: WebChatEngine) => void;
		readBridge?: () => unknown;
		isMobile?: () => boolean;
	} & LocalBridgeHydrateDeps,
): Promise<WebChatEngineSyncStatus> {
	const isMobile = deps?.isMobile ?? isMobileBrowserRuntime;
	const store = deps?.store ?? setWebChatEngine;
	const readBridge = deps?.readBridge ?? getVivariCodexBridge;
	const readStored = deps?.readStored ?? getWebChatEngine;
	// Preserve user's explicit local-bridge pairing across page navigations & auth/config syncs (desktop & mobile).
	if (readStored() === "local-bridge") {
		const hasToken = () => Boolean(readLocalBridgeTokenFast());
		if (getLocalBridgeAgent() && hasToken()) {
			return "ready";
		}
		const hydrated = await hydrateStoredLocalBridge(readStored, deps);
		if (
			hydrated === "ready" &&
			(getLocalBridgeAgent() || Boolean(deps?.restoreLocalBridge))
		) {
			return "ready";
		}
		// Pairing may complete while a boot probe is in flight. Keep the live
		// bridge authoritative even if that stale probe reports failure.
		if (
			getLocalBridgeAgent() &&
			(Boolean(deps?.hasLocalBridgeToken?.() ?? hasToken()) ||
				readStored() !== "local-bridge")
		) {
			return "ready";
		}
		if (hydrated === "preserved") {
			return "unavailable";
		}
		if (readStored() === "local-bridge") {
			store("direct");
		}
	}
	const desired = isMobile()
		? "direct"
		: (deps?.resolveEngine ?? (() => resolveAutoWebChatEngine({ isMobile })))();
	if (desired !== "vivari-codex") {
		invalidateAndDispose();
		store("direct");
		return "direct";
	}
	if (readBridge()) {
		store("vivari-codex");
		return "ready";
	}
	if (inFlightInstall && inFlightInstall.epoch === installEpoch) {
		return inFlightInstall.promise;
	}
	return runDedupedInstall({
		install: deps?.install ?? installVivariCodexEngineFromBuild,
		onInstalled: () => {
			if (readStored() !== "local-bridge" || !getLocalBridgeAgent()) {
				store("vivari-codex");
			}
		},
		onUnavailable: () => {
			if (readStored() !== "local-bridge" || !getLocalBridgeAgent()) {
				store("direct");
			}
		},
	});
}

export interface ChatEngineSyncTarget {
	addEventListener(type: string, listener: () => void): void;
	removeEventListener(type: string, listener: () => void): void;
}

/**
 * 대화 진입점에서 한 번 걸어 두는 수명주기 동기화: 처음 한 번 맞추고,
 * 로그인·설정 변경 때마다 다시 맞춘다. 그만둘 때 구독을 끊는다.
 */
export function startWebChatEngineSync(deps?: {
	target?: ChatEngineSyncTarget | undefined;
	sync?: () => unknown;
}): () => void {
	const run = deps?.sync ?? (() => void syncWebChatEngineWithAuth());
	run();
	const target =
		deps?.target ?? (typeof window !== "undefined" ? window : undefined);
	if (!target) return () => {};
	const listener = () => run();
	target.addEventListener("naia-web-auth-changed", listener);
	target.addEventListener("naia-config-changed", listener);
	return () => {
		target.removeEventListener("naia-web-auth-changed", listener);
		target.removeEventListener("naia-config-changed", listener);
	};
}
