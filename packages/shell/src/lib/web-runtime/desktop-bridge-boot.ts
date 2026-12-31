import { loadConfig } from "../config";
import { Logger } from "../logger";
import {
	bindLocalBridgeAccount,
	type BindLocalBridgeAccountResult,
	getLocalBridgeTargetKey,
	getLocalBridgeToken,
	getLocalBridgeTokenGeneration,
	loadLocalBridgeConfig,
	onLocalBridgeTokenCleared,
	onLocalBridgeTokenSet,
} from "./local-bridge-client";
import {
	autoStartAndPairDesktopBridge,
	isDesktopBridgeIpcAvailable,
	onDesktopSidecarStopped,
	type AutoStartAndPairResult,
	type DesktopBridgeIpcDeps,
} from "./local-bridge-desktop-ipc";
import { activateLocalBridgeEngine } from "./local-bridge-lifecycle";
import { getWebAuthKey } from "./web-auth";
import { isDesktopWebCore, isMasWebCore } from "./web-assets";

export interface DesktopBridgeBootDeps {
	isDesktopWebCore?: () => boolean;
	isMasWebCore?: () => boolean;
	isDesktopBridgeIpcAvailable?: () => boolean;
	autoStartAndPair?: (
		deps?: DesktopBridgeIpcDeps,
	) => Promise<AutoStartAndPairResult>;
	activateEngine?: (opts: { baseUrl: string }) => void;
	bindAccount?: (options: {
		baseUrl: string;
		transportMode: "http";
		bridgeId?: string;
		accountToken: string;
		platform: "pc";
		token?: string;
	}) => Promise<BindLocalBridgeAccountResult>;
	getAccountToken?: () => string | null;
	getStoredBridgeId?: () => string | null;
}

export interface DesktopBridgeBootResult {
	status:
		| "skipped"
		| "started_unbound"
		| "bound"
		| "already_bound"
		| "failed";
	baseUrl?: string;
	bridgeId?: string | null;
	error?: string;
}

let inFlightBoot: Promise<DesktopBridgeBootResult> | null = null;
let pendingRecheck: {
	deps: DesktopBridgeBootDeps;
	queuedBootSeq: number;
	queuedTargetKey: string;
	queuedTokenGen: number;
} | null = null;
let inFlightStart: {
	bootSeq: number;
	targetKey: string;
	tokenGen: number;
} | null = null;
let lastStartedBaseUrl: string | null = null;
let lastStartedBridgeId: string | null = null;
let lastStartedToken: string | null = null;
let lastStartedTokenPersisted = false;
let lastStartedTokenGen: number | null = null;
let lastBoundDedupeKey: string | null = null;
let desktopBootSeq = 0;
let desktopBootDisconnected = false;
let disconnectedAtTokenGen: number | null = null;
let desktopBootListenersInstalled = false;

function clearCachedBootSession(): void {
	lastStartedBaseUrl = null;
	lastStartedBridgeId = null;
	lastStartedToken = null;
	lastStartedTokenPersisted = false;
	lastStartedTokenGen = null;
	lastBoundDedupeKey = null;
}

function isCachedSessionStillValid(
	candidateBaseUrl: string,
	candidateToken: string,
): boolean {
	const liveCfg = loadLocalBridgeConfig();
	const liveTargetKey = getLocalBridgeTargetKey(liveCfg);
	const liveCurrentToken = getLocalBridgeToken(liveTargetKey);
	const cachedTargetKey = getLocalBridgeTargetKey({
		...liveCfg,
		transportMode: "http",
		baseUrl: candidateBaseUrl,
	});
	const liveCachedToken = getLocalBridgeToken(cachedTargetKey);
	if (lastStartedTokenPersisted) {
		return (
			liveCfg.transportMode === "http" &&
			liveTargetKey === cachedTargetKey &&
			liveCachedToken === candidateToken &&
			getLocalBridgeTokenGeneration() === lastStartedTokenGen
		);
	}
	return !(
		(liveCurrentToken !== null &&
			(liveTargetKey !== cachedTargetKey ||
				liveCachedToken !== candidateToken)) ||
		(liveCachedToken !== null && liveCachedToken !== candidateToken)
	);
}

function ensureDesktopBootTokenListeners(): void {
	if (desktopBootListenersInstalled) return;
	desktopBootListenersInstalled = true;
	onDesktopSidecarStopped(() => {
		invalidateDesktopBridgeBootState();
	});
	onLocalBridgeTokenCleared(() => {
		desktopBootSeq += 1;
		clearCachedBootSession();
		desktopBootDisconnected = true;
		disconnectedAtTokenGen = getLocalBridgeTokenGeneration();
	});
	onLocalBridgeTokenSet(() => {
		const cfg = loadLocalBridgeConfig();
		const liveTargetKey = getLocalBridgeTargetKey(cfg);
		const liveToken = getLocalBridgeToken(liveTargetKey);
		const expectedTargetKey = lastStartedBaseUrl
			? getLocalBridgeTargetKey({
					...cfg,
					transportMode: "http",
					baseUrl: lastStartedBaseUrl,
				})
			: null;
		const matchesLastStarted =
			Boolean(lastStartedBaseUrl) &&
			Boolean(lastStartedToken) &&
			liveTargetKey === expectedTargetKey &&
			liveToken === lastStartedToken &&
			(!lastStartedTokenPersisted ||
				getLocalBridgeTokenGeneration() === lastStartedTokenGen);
		if (lastStartedBaseUrl !== null && !matchesLastStarted) {
			desktopBootSeq += 1;
			clearCachedBootSession();
		}
		if (
			desktopBootDisconnected &&
			cfg.transportMode === "http" &&
			Boolean(liveToken) &&
			getLocalBridgeTokenGeneration() !== disconnectedAtTokenGen
		) {
			desktopBootDisconnected = false;
			disconnectedAtTokenGen = null;
		}
	});
}

ensureDesktopBootTokenListeners();

export function invalidateDesktopBridgeBootState(): void {
	desktopBootSeq += 1;
	clearCachedBootSession();
	desktopBootDisconnected = true;
	disconnectedAtTokenGen = getLocalBridgeTokenGeneration();
}

function readDefaultAccountToken(): string | null {
	const webKey = getWebAuthKey()?.trim();
	if (webKey) return webKey;
	const cfgKey = loadConfig()?.naiaKey?.trim();
	if (cfgKey) return cfgKey;
	return null;
}

export function resetDesktopBridgeBootStateForTests(): void {
	inFlightBoot = null;
	pendingRecheck = null;
	inFlightStart = null;
	clearCachedBootSession();
	desktopBootSeq = 0;
	desktopBootDisconnected = false;
	disconnectedAtTokenGen = null;
}

/**
 * Zero-setup Desktop WebCore Auto-Master Boot (#11):
 * - Runs strictly when `isDesktopWebCore() && !isMasWebCore() && isDesktopBridgeIpcAvailable()`.
 * - Auto-starts & pairs the embedded `naia-bridge` sidecar (honoring the live saved `persistToken` preference).
 * - Activates `local-bridge` engine (`activateLocalBridgeEngine({ baseUrl })`).
 * - Whenever a Naia account token (`naiaKey` / `naia-remote-key`) is available,
 *   automatically binds the embedded bridge as the account's `"pc"` Master
 *   (deduped per `bridgeId + token`, idempotent, never throws or blocks UI).
 */
export async function ensureDesktopBridgeAutoMasterBoot(
	deps: DesktopBridgeBootDeps = {},
): Promise<DesktopBridgeBootResult> {
	const checkDesktopWebCore = deps.isDesktopWebCore ?? isDesktopWebCore;
	const checkMasWebCore = deps.isMasWebCore ?? isMasWebCore;
	const checkIpc =
		deps.isDesktopBridgeIpcAvailable ?? isDesktopBridgeIpcAvailable;

	if (!checkDesktopWebCore() || checkMasWebCore() || !checkIpc()) {
		return { status: "skipped" };
	}

	if (inFlightBoot) {
		pendingRecheck = {
			deps,
			queuedBootSeq: desktopBootSeq,
			queuedTargetKey: getLocalBridgeTargetKey(loadLocalBridgeConfig()),
			queuedTokenGen: getLocalBridgeTokenGeneration(),
		};
		return inFlightBoot;
	}

	const run = async (): Promise<DesktopBridgeBootResult> => {
		const autoStart = deps.autoStartAndPair ?? autoStartAndPairDesktopBridge;
		const activate = deps.activateEngine ?? activateLocalBridgeEngine;
		const bind = deps.bindAccount ?? bindLocalBridgeAccount;
		const getAccountToken = deps.getAccountToken ?? readDefaultAccountToken;
		const getStoredBridgeId =
			deps.getStoredBridgeId ?? (() => loadLocalBridgeConfig().bridgeId ?? null);

		try {
			ensureDesktopBootTokenListeners();
			const initialCfg = loadLocalBridgeConfig();
			const initialTargetKey = getLocalBridgeTargetKey(initialCfg);
			const initialLiveToken = getLocalBridgeToken(initialTargetKey);

			if (desktopBootDisconnected) {
				if (
					initialCfg.transportMode === "http" &&
					Boolean(initialLiveToken) &&
					getLocalBridgeTokenGeneration() !== disconnectedAtTokenGen
				) {
					desktopBootDisconnected = false;
					disconnectedAtTokenGen = null;
				} else if (!initialLiveToken && initialCfg.transportMode === undefined) {
					// Fresh offline-first boot: no bridge session was ever configured
					// (default config, no stored transport) and no credentials exist,
					// e.g. a setup-time clearLocalBridgeToken() with nothing stored.
					// There is no live session to protect, so a stale disconnect flag
					// must not wedge embedded auto-start.
					desktopBootDisconnected = false;
					disconnectedAtTokenGen = null;
				} else {
					return { status: "skipped" };
				}
			}

			let baseUrl = lastStartedBaseUrl;
			let bridgeId = lastStartedBridgeId;
			let bridgeToken = lastStartedToken;

			if (baseUrl && bridgeToken) {
				if (!isCachedSessionStillValid(baseUrl, bridgeToken)) {
					clearCachedBootSession();
					baseUrl = null;
					bridgeId = null;
					bridgeToken = null;
				}
			}

			const myBootSeq = desktopBootSeq;

			if (!baseUrl || !bridgeToken) {
				const startCfg = loadLocalBridgeConfig();
				const startTargetKey = getLocalBridgeTargetKey(startCfg);
				const startTokenGen = getLocalBridgeTokenGeneration();
				inFlightStart = {
					bootSeq: myBootSeq,
					targetKey: startTargetKey,
					tokenGen: startTokenGen,
				};
				const startResult = await autoStart({
					persistToken: startCfg.persistToken,
					getPersistToken: () => loadLocalBridgeConfig().persistToken,
					preserveDifferentLiveSession: true,
					shouldCommit: () =>
						myBootSeq === desktopBootSeq &&
						!desktopBootDisconnected &&
						getLocalBridgeTokenGeneration() === startTokenGen &&
						getLocalBridgeTargetKey(loadLocalBridgeConfig()) === startTargetKey,
				});
				if (!startResult.ok) {
					if (startResult.message === "external_session_active") {
						return { status: "skipped" };
					}
					Logger.warn(
						"DesktopBridgeBoot",
						"Embedded naia-bridge auto-start skipped or failed",
						{ message: startResult.message },
					);
					return { status: "failed", error: startResult.message };
				}
				const committedCfg = loadLocalBridgeConfig();
				const committedHttpTargetKey = getLocalBridgeTargetKey({
					...committedCfg,
					transportMode: "http",
					baseUrl: startResult.baseUrl,
				});
				const currentTargetKey = getLocalBridgeTargetKey(committedCfg);
				const liveCurrentToken = getLocalBridgeToken(currentTargetKey);
				const liveExpectedToken = getLocalBridgeToken(committedHttpTargetKey);
				const tokenMutatedExternally =
					getLocalBridgeTokenGeneration() !== startTokenGen &&
					liveExpectedToken !== startResult.token;
				const replacedByDifferentTarget =
					liveCurrentToken !== null &&
					(currentTargetKey !== committedHttpTargetKey ||
						liveExpectedToken !== startResult.token);
				if (
					myBootSeq !== desktopBootSeq ||
					desktopBootDisconnected ||
					tokenMutatedExternally ||
					replacedByDifferentTarget ||
					(liveExpectedToken !== null &&
						liveExpectedToken !== startResult.token)
				) {
					return { status: "skipped" };
				}
				baseUrl = startResult.baseUrl;
				bridgeId = startResult.snapshot.bridgeId ?? getStoredBridgeId();
				bridgeToken = startResult.token;
				lastStartedBaseUrl = baseUrl;
				lastStartedBridgeId = bridgeId;
				lastStartedToken = bridgeToken;
				lastStartedTokenPersisted = liveExpectedToken === startResult.token;
				lastStartedTokenGen = getLocalBridgeTokenGeneration();
				activate({ baseUrl });
			}

			if (myBootSeq !== desktopBootSeq || desktopBootDisconnected) {
				return { status: "skipped" };
			}

			const accountToken = getAccountToken()?.trim() ?? "";
			if (!accountToken) {
				return {
					status: "started_unbound",
					baseUrl,
					bridgeId,
				};
			}

			const effectiveBridgeId = bridgeId ?? getStoredBridgeId() ?? "";
			const dedupeKey = `${effectiveBridgeId}::${accountToken}`;
			if (lastBoundDedupeKey === dedupeKey) {
				return {
					status: "already_bound",
					baseUrl,
					bridgeId: effectiveBridgeId || null,
				};
			}

			if (!isCachedSessionStillValid(baseUrl, bridgeToken)) {
				clearCachedBootSession();
				return { status: "skipped" };
			}

			const bindResult = await bind({
				baseUrl,
				transportMode: "http",
				...(effectiveBridgeId ? { bridgeId: effectiveBridgeId } : {}),
				accountToken,
				platform: "pc",
				token: bridgeToken,
			});

			if (!bindResult.ok) {
				Logger.warn(
					"DesktopBridgeBoot",
					"Embedded naia-bridge auto-bind account failed",
					{ error: bindResult.error ?? "unknown" },
				);
				return {
					status: "failed",
					baseUrl,
					bridgeId: effectiveBridgeId || null,
					error: bindResult.error ?? "bind_failed",
				};
			}

			if (myBootSeq !== desktopBootSeq || desktopBootDisconnected) {
				return { status: "skipped" };
			}

			lastBoundDedupeKey = dedupeKey;
			return {
				status: "bound",
				baseUrl,
				bridgeId: effectiveBridgeId || null,
			};
		} catch (error) {
			const message = error instanceof Error ? error.message : String(error);
			Logger.warn("DesktopBridgeBoot", "Auto-master boot error", {
				error: message,
			});
			return { status: "failed", error: message };
		}
	};

	inFlightBoot = run().finally(() => {
		const recheck = pendingRecheck;
		const startSnap = inFlightStart;
		inFlightBoot = null;
		pendingRecheck = null;
		inFlightStart = null;
		if (!recheck || desktopBootDisconnected) return;
		const nowCfg = loadLocalBridgeConfig();
		const nowTargetKey = getLocalBridgeTargetKey(nowCfg);
		const nowTokenGen = getLocalBridgeTokenGeneration();
		const bootEstablishedCurrentSession =
			Boolean(lastStartedBaseUrl && lastStartedToken) &&
			nowCfg.transportMode === "http" &&
			nowTargetKey ===
				getLocalBridgeTargetKey({
					...nowCfg,
					transportMode: "http",
					baseUrl: lastStartedBaseUrl!,
				}) &&
			(!lastStartedTokenPersisted ||
				(getLocalBridgeToken(nowTargetKey) === lastStartedToken &&
					nowTokenGen === lastStartedTokenGen));
		const ownershipUnchanged =
			!desktopBootDisconnected &&
			recheck.queuedBootSeq === desktopBootSeq &&
			recheck.queuedTargetKey === nowTargetKey &&
			recheck.queuedTokenGen === nowTokenGen &&
			(!startSnap ||
				(startSnap.bootSeq === desktopBootSeq &&
					startSnap.targetKey === nowTargetKey &&
					startSnap.tokenGen === nowTokenGen));
		if (bootEstablishedCurrentSession || ownershipUnchanged) {
			void ensureDesktopBridgeAutoMasterBoot(recheck.deps);
		}
	});
	return inFlightBoot;
}

/**
 * Installs listeners for `naia-web-auth-changed` and `naia-config-changed`
 * and kicks off the initial desktop bridge auto-master boot.
 * Returns an unsubscribe function for React effect cleanup.
 */
export function startDesktopBridgeAutoMasterLifecycle(
	deps: DesktopBridgeBootDeps = {},
): () => void {
	const checkDesktopWebCore = deps.isDesktopWebCore ?? isDesktopWebCore;
	const checkMasWebCore = deps.isMasWebCore ?? isMasWebCore;
	const checkIpc =
		deps.isDesktopBridgeIpcAvailable ?? isDesktopBridgeIpcAvailable;

	if (!checkDesktopWebCore() || checkMasWebCore() || !checkIpc()) {
		return () => {};
	}

	const trigger = () => {
		void ensureDesktopBridgeAutoMasterBoot(deps);
	};

	trigger();

	if (typeof window === "undefined") {
		return () => {};
	}

	window.addEventListener("naia-web-auth-changed", trigger);
	window.addEventListener("naia-config-changed", trigger);
	return () => {
		window.removeEventListener("naia-web-auth-changed", trigger);
		window.removeEventListener("naia-config-changed", trigger);
	};
}
