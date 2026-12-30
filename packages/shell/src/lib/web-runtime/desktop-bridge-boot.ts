import { loadConfig } from "../config";
import { Logger } from "../logger";
import {
	bindLocalBridgeAccount,
	type BindLocalBridgeAccountResult,
	loadLocalBridgeConfig,
} from "./local-bridge-client";
import {
	autoStartAndPairDesktopBridge,
	isDesktopBridgeIpcAvailable,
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
}

/**
 * Zero-setup Desktop WebCore Auto-Master Boot (#11):
 * - Runs strictly when `isDesktopWebCore() && !isMasWebCore() && isDesktopBridgeIpcAvailable()`.
 * - Auto-starts & pairs the embedded `naia-bridge` sidecar (`persistToken: true`).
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
			let baseUrl = lastStartedBaseUrl;
			let bridgeId = lastStartedBridgeId;
			let bridgeToken = lastStartedToken;

			if (!baseUrl || !bridgeToken) {
				const startResult = await autoStart({
					persistToken: loadLocalBridgeConfig().persistToken,
				});
				if (!startResult.ok) {
					Logger.warn(
						"DesktopBridgeBoot",
						"Embedded naia-bridge auto-start skipped or failed",
						{ message: startResult.message },
					);
					return { status: "failed", error: startResult.message };
				}
				baseUrl = startResult.baseUrl;
				bridgeId = startResult.snapshot.bridgeId ?? getStoredBridgeId();
				bridgeToken = startResult.token;
				lastStartedBaseUrl = baseUrl;
				lastStartedBridgeId = bridgeId;
				lastStartedToken = bridgeToken;
				activate({ baseUrl });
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
