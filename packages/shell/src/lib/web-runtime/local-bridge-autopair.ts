import { isKioskDemo } from "../kiosk-demo/flag";
import { getMobileBridgeTransportPolicy } from "../mobile/capacitor-runtime";
import { getWebAuthKey, isWebAuthenticated } from "./web-auth";
import {
	activateLocalBridgeEngine,
	type ActivateLocalBridgeOptions,
} from "./local-bridge-lifecycle";
import {
	LOCAL_BRIDGE_CONFIG_KEY,
	LOCAL_BRIDGE_TOKEN_KEY,
	LOCAL_BRIDGE_TOKEN_TARGET_KEY,
	bindLocalBridgeAccount,
	ensureAvailableLocalBridgeAdapter,
	getLocalBridgeTargetKey,
	getLocalBridgeToken,
	getLocalBridgeTokenGeneration,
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

type RawStorageRead = { ok: true; value: string | null } | { ok: false };

function tryReadStorageKey(
	kind: "local" | "session",
	key: string,
): RawStorageRead {
	try {
		const storage =
			kind === "local"
				? typeof localStorage !== "undefined"
					? localStorage
					: null
				: typeof sessionStorage !== "undefined"
					? sessionStorage
					: null;
		if (!storage) return { ok: true, value: null };
		return { ok: true, value: storage.getItem(key) };
	} catch {
		return { ok: false };
	}
}

interface RawBridgeStorageSnapshot {
	config: string | null;
	localToken: string | null;
	localTarget: string | null;
	sessionToken: string | null;
	sessionTarget: string | null;
}

function tryCaptureRawBridgeStorageSnapshot():
	| { ok: true; snapshot: RawBridgeStorageSnapshot }
	| { ok: false } {
	const config = tryReadStorageKey("local", LOCAL_BRIDGE_CONFIG_KEY);
	const localToken = tryReadStorageKey("local", LOCAL_BRIDGE_TOKEN_KEY);
	const localTarget = tryReadStorageKey("local", LOCAL_BRIDGE_TOKEN_TARGET_KEY);
	const sessionToken = tryReadStorageKey("session", LOCAL_BRIDGE_TOKEN_KEY);
	const sessionTarget = tryReadStorageKey(
		"session",
		LOCAL_BRIDGE_TOKEN_TARGET_KEY,
	);
	if (
		!config.ok ||
		!localToken.ok ||
		!localTarget.ok ||
		!sessionToken.ok ||
		!sessionTarget.ok
	) {
		return { ok: false };
	}
	return {
		ok: true,
		snapshot: {
			config: config.value,
			localToken: localToken.value,
			localTarget: localTarget.value,
			sessionToken: sessionToken.value,
			sessionTarget: sessionTarget.value,
		},
	};
}

function areRawTokensUnchanged(
	current: RawBridgeStorageSnapshot,
	expected: RawBridgeStorageSnapshot,
): boolean {
	return (
		current.localToken === expected.localToken &&
		current.localTarget === expected.localTarget &&
		current.sessionToken === expected.sessionToken &&
		current.sessionTarget === expected.sessionTarget
	);
}

function isRawBridgeStorageSnapshotUnchanged(
	expected: RawBridgeStorageSnapshot,
): boolean {
	const current = tryCaptureRawBridgeStorageSnapshot();
	if (!current.ok) return false;
	return (
		current.snapshot.config === expected.config &&
		areRawTokensUnchanged(current.snapshot, expected)
	);
}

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
		const startTokenGen = getLocalBridgeTokenGeneration();
		const startSnapshot = tryCaptureRawBridgeStorageSnapshot();
		if (!startSnapshot.ok) return false;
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
				shouldCommit: () =>
					getLocalBridgeTokenGeneration() === startTokenGen &&
					isRawBridgeStorageSnapshotUnchanged(startSnapshot.snapshot),
				...(opts.fetchImpl ? { fetchImpl: opts.fetchImpl } : {}),
			});
		} catch {
			return false;
		}
		if (res.ok !== true) return false;
		const committedTokenGen = getLocalBridgeTokenGeneration();
		const committedSnapshot = tryCaptureRawBridgeStorageSnapshot();
		if (!committedSnapshot.ok) return false;
		const committedTargetKey = getLocalBridgeTargetKey(relayCommitConfig);
		const isCommittedStillCurrent = (): boolean =>
			getLocalBridgeTokenGeneration() === committedTokenGen &&
			isRawBridgeStorageSnapshotUnchanged(committedSnapshot.snapshot) &&
			getLocalBridgeToken(committedTargetKey) !== null;
		const isCommittedTokenAndTargetStillCurrent = (): boolean => {
			if (getLocalBridgeTokenGeneration() !== committedTokenGen) return false;
			const current = tryCaptureRawBridgeStorageSnapshot();
			if (
				!current.ok ||
				!areRawTokensUnchanged(current.snapshot, committedSnapshot.snapshot)
			) {
				return false;
			}
			return (
				getLocalBridgeTargetKey(loadLocalBridgeConfig()) ===
					committedTargetKey &&
				getLocalBridgeToken(committedTargetKey) !== null
			);
		};
		if (!isCommittedStillCurrent()) return false;
		await bestEffortBindAuthenticatedAccount({
			baseUrl,
			transportMode: "relay",
			relayUrl,
			bridgeId,
			opts,
		});
		if (!isCommittedStillCurrent()) return false;
		let adapterSwitched = false;
		try {
			const adapterRes = await ensureAvailableLocalBridgeAdapter({
				baseUrl,
				...(opts.fetchImpl ? { fetchImpl: opts.fetchImpl } : {}),
				preferPriorityOrder: !hadSavedConfig,
				shouldCommit: isCommittedStillCurrent,
			});
			adapterSwitched = Boolean(adapterRes?.changed);
		} catch {
			// keep the paired config as is
		}
		if (
			!(adapterSwitched
				? isCommittedTokenAndTargetStillCurrent()
				: isCommittedStillCurrent())
		) {
			return false;
		}
		activateLocalBridgeEngine({ ...opts.activateOptions, baseUrl });
		return true;
	}

	if (!discovered.baseUrl || discovered.relayUrl) {
		return false;
	}
	const baseUrl = discovered.baseUrl;
	const startTokenGen = getLocalBridgeTokenGeneration();
	const startSnapshot = tryCaptureRawBridgeStorageSnapshot();
	if (!startSnapshot.ok) return false;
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
			shouldCommit: () =>
				getLocalBridgeTokenGeneration() === startTokenGen &&
				isRawBridgeStorageSnapshotUnchanged(startSnapshot.snapshot),
			...(opts.fetchImpl ? { fetchImpl: opts.fetchImpl } : {}),
		});
	} catch {
		return false;
	}
	// Never clobber a working config with an expired/forged link.
	if (res.ok !== true) return false;
	const committedTokenGen = getLocalBridgeTokenGeneration();
	const committedSnapshot = tryCaptureRawBridgeStorageSnapshot();
	if (!committedSnapshot.ok) return false;
	const committedTargetKey = getLocalBridgeTargetKey(httpCommitConfig);
	const isCommittedStillCurrent = (): boolean =>
		getLocalBridgeTokenGeneration() === committedTokenGen &&
		isRawBridgeStorageSnapshotUnchanged(committedSnapshot.snapshot) &&
		getLocalBridgeToken(committedTargetKey) !== null;
	const isCommittedTokenAndTargetStillCurrent = (): boolean => {
		if (getLocalBridgeTokenGeneration() !== committedTokenGen) return false;
		const current = tryCaptureRawBridgeStorageSnapshot();
		if (
			!current.ok ||
			!areRawTokensUnchanged(current.snapshot, committedSnapshot.snapshot)
		) {
			return false;
		}
		return (
			getLocalBridgeTargetKey(loadLocalBridgeConfig()) === committedTargetKey &&
			getLocalBridgeToken(committedTargetKey) !== null
		);
	};
	if (!isCommittedStillCurrent()) return false;
	await bestEffortBindAuthenticatedAccount({
		baseUrl,
		transportMode: "http",
		opts,
	});
	if (!isCommittedStillCurrent()) return false;
	let adapterSwitched = false;
	try {
		// Saves the fallback adapter itself; a failed probe never breaks pairing.
		const adapterRes = await ensureAvailableLocalBridgeAdapter({
			baseUrl,
			...(opts.fetchImpl ? { fetchImpl: opts.fetchImpl } : {}),
			preferPriorityOrder: !hadSavedConfig,
			shouldCommit: isCommittedStillCurrent,
		});
		adapterSwitched = Boolean(adapterRes?.changed);
	} catch {
		// keep the paired config as is
	}
	if (
		!(adapterSwitched
			? isCommittedTokenAndTargetStillCurrent()
			: isCommittedStillCurrent())
	) {
		return false;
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
