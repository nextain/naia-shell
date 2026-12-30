import { isKioskDemo } from "../kiosk-demo/flag";
import { getMobileBridgeTransportPolicy } from "../mobile/capacitor-runtime";
import { getWebAuthKey, isWebAuthenticated } from "./web-auth";
import {
	activateLocalBridgeEngine,
	type ActivateLocalBridgeOptions,
} from "./local-bridge-lifecycle";
import {
	bindLocalBridgeAccount,
	ensureAvailableLocalBridgeAdapter,
	hasSavedLocalBridgeConfig,
	isRemoteWssRelayUrl,
	loadLocalBridgeConfig,
	normalizeBaseUrl,
	pairLocalBridge,
} from "./local-bridge-client";
import {
	consumeLocalBridgeHashDiscovery,
	isTrustedAutoPairRelayUrl,
	peekPendingLocalBridgeHashDiscovery,
} from "./local-bridge-hash";

export interface PendingLocalBridgeAutoPairOptions {
	fetchImpl?: typeof fetch;
	activateOptions?: Omit<ActivateLocalBridgeOptions, "baseUrl">;
	/** Optional account token override for tests (never logged). */
	accountTokenOverride?: string | null;
}

let autoPairPromise: Promise<boolean> | null = null;

/**
 * Boot-time deep-link auto pairing for loopback-HTTP (`#naia-bridge?url=...&code=...`)
 * AND trusted official Naia relay deep-links (`#naia-bridge?relay=wss://api.naia.land...&bridge=...&code=...`).
 * Module-level single-flight: React 18 `<StrictMode>` double-invocation consumes
 * the one-shot pairing code exactly once. Untrusted third-party relay deep-links
 * are NEVER consumed here (settings-screen prefill only) to block remote-bridge hijacking.
 */
export function runPendingLocalBridgeAutoPair(
	opts: PendingLocalBridgeAutoPairOptions = {},
): Promise<boolean> {
	if (autoPairPromise) return autoPairPromise;
	autoPairPromise = (async (): Promise<boolean> => {
		try {
			return await runPendingLocalBridgeAutoPairOnce(opts);
		} finally {
			autoPairPromise = null;
		}
	})();
	return autoPairPromise;
}

async function runPendingLocalBridgeAutoPairOnce(
	opts: PendingLocalBridgeAutoPairOptions,
): Promise<boolean> {
	if (isKioskDemo()) return false;
	const peeked = peekPendingLocalBridgeHashDiscovery();
	if (!peeked?.pairingCode || !/^\d{6}$/.test(peeked.pairingCode)) {
		return false;
	}

	const isTrustedRelayCandidate = Boolean(
		peeked.relayUrl &&
			isTrustedAutoPairRelayUrl(peeked.relayUrl) &&
			peeked.bridgeId &&
			peeked.bridgeId.trim().length > 0,
	);
	const isLoopbackHttpCandidate = Boolean(peeked.baseUrl && !peeked.relayUrl);

	if (!isTrustedRelayCandidate && !isLoopbackHttpCandidate) {
		return false;
	}
	if (
		getMobileBridgeTransportPolicy().requireRemoteRelay &&
		(!isTrustedRelayCandidate || !isRemoteWssRelayUrl(peeked.relayUrl))
	) {
		return false;
	}

	const discovered = consumeLocalBridgeHashDiscovery();
	if (!discovered?.pairingCode || !/^\d{6}$/.test(discovered.pairingCode)) {
		return false;
	}

	const pairingCode = discovered.pairingCode;
	const existingCfg = loadLocalBridgeConfig();
	const hadSavedConfig = hasSavedLocalBridgeConfig();
	const resolvePersist = (): boolean => loadLocalBridgeConfig().persistToken;

	if (isTrustedRelayCandidate) {
		const relayUrl = discovered.relayUrl?.trim();
		const bridgeId = discovered.bridgeId?.trim();
		if (!relayUrl || !isTrustedAutoPairRelayUrl(relayUrl) || !bridgeId) {
			return false;
		}
		const baseUrl = existingCfg.baseUrl;
		const relayCommitConfig = {
			...loadLocalBridgeConfig(),
			transportMode: "relay" as const,
			relayUrl,
			bridgeId,
			embeddedSidecar: undefined,
			persistToken: resolvePersist(),
		};
		let res: Awaited<ReturnType<typeof pairLocalBridge>>;
		try {
			res = await pairLocalBridge(baseUrl, pairingCode, {
				persistToken: resolvePersist(),
				getPersistToken: resolvePersist,
				transportMode: "relay",
				relayUrl,
				bridgeId,
				commitConfig: relayCommitConfig,
				...(opts.fetchImpl ? { fetchImpl: opts.fetchImpl } : {}),
			});
		} catch {
			return false;
		}
		if (res.ok !== true) return false;
		await bestEffortBindAuthenticatedAccount({
			baseUrl,
			transportMode: "relay",
			relayUrl,
			bridgeId,
			opts,
		});
		try {
			await ensureAvailableLocalBridgeAdapter({
				baseUrl,
				...(opts.fetchImpl ? { fetchImpl: opts.fetchImpl } : {}),
				preferPriorityOrder: !hadSavedConfig,
			});
		} catch {
			// keep the paired config as is
		}
		activateLocalBridgeEngine({ ...opts.activateOptions, baseUrl });
		return true;
	}

	if (!discovered.baseUrl || discovered.relayUrl) {
		return false;
	}
	const baseUrl = discovered.baseUrl;
	const prevCfg = loadLocalBridgeConfig();
	const preserveEmbeddedHttp =
		prevCfg.transportMode !== "relay" &&
		prevCfg.embeddedSidecar === true &&
		normalizeBaseUrl(baseUrl) === normalizeBaseUrl(prevCfg.baseUrl);
	const httpCommitConfig = {
		...prevCfg,
		transportMode: "http" as const,
		baseUrl,
		embeddedSidecar: preserveEmbeddedHttp ? true : false,
		bridgeId: preserveEmbeddedHttp ? prevCfg.bridgeId : undefined,
		persistToken: resolvePersist(),
	};
	let res: Awaited<ReturnType<typeof pairLocalBridge>>;
	try {
		res = await pairLocalBridge(baseUrl, pairingCode, {
			persistToken: resolvePersist(),
			getPersistToken: resolvePersist,
			transportMode: "http",
			commitConfig: httpCommitConfig,
			...(opts.fetchImpl ? { fetchImpl: opts.fetchImpl } : {}),
		});
	} catch {
		return false;
	}
	// Never clobber a working config with an expired/forged link.
	if (res.ok !== true) return false;
	await bestEffortBindAuthenticatedAccount({
		baseUrl,
		transportMode: "http",
		opts,
	});
	try {
		// Saves the fallback adapter itself; a failed probe never breaks pairing.
		await ensureAvailableLocalBridgeAdapter({
			baseUrl,
			...(opts.fetchImpl ? { fetchImpl: opts.fetchImpl } : {}),
			preferPriorityOrder: !hadSavedConfig,
		});
	} catch {
		// keep the paired config as is
	}
	activateLocalBridgeEngine({ ...opts.activateOptions, baseUrl });
	return true;
}

async function bestEffortBindAuthenticatedAccount(params: {
	baseUrl: string;
	transportMode: "http" | "relay";
	relayUrl?: string;
	bridgeId?: string;
	opts: PendingLocalBridgeAutoPairOptions;
}): Promise<void> {
	const accountToken =
		params.opts.accountTokenOverride !== undefined
			? params.opts.accountTokenOverride?.trim() || null
			: isWebAuthenticated()
				? (getWebAuthKey()?.trim() ?? null)
				: null;
	if (!accountToken) return;
	const deviceName =
		typeof navigator !== "undefined" && navigator.platform
			? navigator.platform
			: "Web Browser";
	try {
		await bindLocalBridgeAccount({
			baseUrl: params.baseUrl,
			transportMode: params.transportMode,
			...(params.relayUrl ? { relayUrl: params.relayUrl } : {}),
			...(params.bridgeId ? { bridgeId: params.bridgeId } : {}),
			accountToken,
			deviceName,
			platform: "web",
			...(params.opts.fetchImpl ? { fetchImpl: params.opts.fetchImpl } : {}),
		});
	} catch {
		// Best-effort account binding must never break pairing.
	}
}

/** 단위 시험이 single-flight 잠금을 버릴 때만 쓴다. */
export function resetLocalBridgeAutoPairForTests(): void {
	autoPairPromise = null;
}
