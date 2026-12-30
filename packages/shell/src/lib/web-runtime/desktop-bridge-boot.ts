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
let pendingRecheckDeps: DesktopBridgeBootDeps | null = null;
let lastStartedBaseUrl: string | null = null;
let lastStartedBridgeId: string | null = null;
let lastStartedToken: string | null = null;
let lastBoundDedupeKey: string | null = null;
let desktopBootSeq = 0;
let desktopBootDisconnected = false;
let desktopBootListenersInstalled = false;

function ensureDesktopBootTokenListeners(): void {
	if (desktopBootListenersInstalled) return;
	desktopBootListenersInstalled = true;
	onDesktopSidecarStopped(() => {
		invalidateDesktopBridgeBootState();
	});
	onLocalBridgeTokenCleared(() => {
		desktopBootSeq += 1;
		lastStartedBaseUrl = null;
		lastStartedBridgeId = null;
		lastStartedToken = null;
		lastBoundDedupeKey = null;
		desktopBootDisconnected = true;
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
			liveToken === lastStartedToken;
		if (lastStartedBaseUrl !== null && !matchesLastStarted) {
			desktopBootSeq += 1;
			lastStartedBaseUrl = null;
			lastStartedBridgeId = null;
			lastStartedToken = null;
			lastBoundDedupeKey = null;
		}
		if (desktopBootDisconnected && cfg.transportMode === "http" && liveToken) {
			desktopBootDisconnected = false;
		}
	});
}

ensureDesktopBootTokenListeners();

export function invalidateDesktopBridgeBootState(): void {
	desktopBootSeq += 1;
	lastStartedBaseUrl = null;
	lastStartedBridgeId = null;
	lastStartedToken = null;
	lastBoundDedupeKey = null;
	desktopBootDisconnected = true;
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
	pendingRecheckDeps = null;
	lastStartedBaseUrl = null;
	lastStartedBridgeId = null;
	lastStartedToken = null;
	lastBoundDedupeKey = null;
	desktopBootSeq = 0;
	desktopBootDisconnected = false;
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
		pendingRecheckDeps = deps;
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
				if (initialCfg.transportMode === "http" && initialLiveToken) {
					desktopBootDisconnected = false;
				} else {
					return { status: "skipped" };
				}
			}

			let baseUrl = lastStartedBaseUrl;
			let bridgeId = lastStartedBridgeId;
			let bridgeToken = lastStartedToken;

			if (baseUrl && bridgeToken) {
				const cachedTargetKey = getLocalBridgeTargetKey({
					...initialCfg,
					transportMode: "http",
					baseUrl,
				});
				const liveCachedToken = getLocalBridgeToken(cachedTargetKey);
				if (
					(initialLiveToken !== null &&
						(initialTargetKey !== cachedTargetKey ||
							liveCachedToken !== bridgeToken)) ||
					(liveCachedToken !== null && liveCachedToken !== bridgeToken)
				) {
					lastStartedBaseUrl = null;
					lastStartedBridgeId = null;
					lastStartedToken = null;
					lastBoundDedupeKey = null;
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
				const startResult = await autoStart({
					persistToken: startCfg.persistToken,
					getPersistToken: () => loadLocalBridgeConfig().persistToken,
					shouldCommit: () =>
						myBootSeq === desktopBootSeq &&
						!desktopBootDisconnected &&
						getLocalBridgeTokenGeneration() === startTokenGen &&
						getLocalBridgeTargetKey(loadLocalBridgeConfig()) === startTargetKey,
				});
				if (!startResult.ok) {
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
		inFlightBoot = null;
		const recheck = pendingRecheckDeps;
		pendingRecheckDeps = null;
		if (recheck) {
			void ensureDesktopBridgeAutoMasterBoot(recheck);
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
