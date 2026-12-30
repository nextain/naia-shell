import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type {
	DirectTransportPath,
	DirectUpgradeTelemetry,
} from "../lib/direct-upgrade-transport";
import { t } from "../lib/i18n";
import { Logger } from "../lib/logger";
import {
	type MobileBridgeTransportPolicy,
	getMobileBridgeTransportPolicy,
	isCapacitorNativeRuntime,
} from "../lib/mobile/capacitor-runtime";
import {
	type AccountMasterDiscoveryClient,
	AccountMasterDiscoveryError,
	type AccountMasterSnapshot,
	type ZeroConfigBridgeTarget,
	resolveZeroConfigBridgeTarget,
	validateLanFastPathUrl,
} from "../lib/web-runtime/account-master-discovery";
import {
	type LocalBridgeConfig,
	formatSafeBridgeDisplayName,
	getLocalBridgeTokenGeneration,
	loadLocalBridgeConfig,
	onLocalBridgeTokenCleared,
	onLocalBridgeTokenSet,
} from "../lib/web-runtime/local-bridge-client";
import {
	MasterBridgeSyncClient,
	MasterSyncError,
	type MasterSyncStatus,
	type PairedDeviceInfo,
	createLocalBridgeMasterSyncTransport,
	isMasterSyncDeviceRevokedError,
} from "../lib/web-runtime/master-bridge-sync";
import "./MasterBridgeAndVisionUi.css";

export interface MasterBridgeSyncPanelProps {
	bridgeConfig?: LocalBridgeConfig;
	paired: boolean;
	/** Monotonic pairing generation from parent to fence same-target re-pair races. */
	pairingGeneration?: number;
	fetchImpl?: typeof fetch;
	/** Optional pre-configured sync client (for DI/tests or shared singleton). */
	syncClient?: MasterBridgeSyncClient;
	/** Optional mobile transport policy override (defaults to active runtime policy). */
	mobilePolicy?: MobileBridgeTransportPolicy;
	/** Optional explicit mobile native override (defaults to Capacitor runtime / policy). */
	isMobileNative?: boolean;
	/** Optional stable device ID for patch metadata. */
	deviceId?: string;
	/**
	 * Whether to automatically fetch the paired devices list on mount when paired.
	 * Defaults to `true` when `syncClient` is injected, `false` otherwise so
	 * embedded pairing panels remain strictly offline-first until the user clicks Sync/Refresh.
	 */
	autoLoadDevices?: boolean;
	/** Called when the Master Bridge responds with 403 `device_revoked`. */
	onDeviceRevoked?: () => void;

	/** Wave 3 R2: Account master registry snapshot from GET /v1/account/master-bridge. */
	accountSnapshot?: AccountMasterSnapshot | null;
	/** Current PC's local bridge ID (used to detect Master vs Standby status). */
	localBridgeId?: string | null;
	/** Optional account master discovery client for live 1-click promotion. */
	discoveryClient?: AccountMasterDiscoveryClient;
	/** Optional account auth token (never rendered or logged) for discoveryClient calls. */
	accountToken?: string | null;
	/** Optional account API base URL for discoveryClient calls. */
	accountApiBaseUrl?: string;
	/**
	 * Whether to automatically query `GET /v1/account/master-bridge` on mount when
	 * `discoveryClient`, `accountToken`, and `accountApiBaseUrl` are provided and
	 * no `accountSnapshot` prop was supplied.
	 */
	autoDiscoverMaster?: boolean;
	/**
	 * Called when an account Master Bridge is resolved via auto-discovery or 1-click promotion.
	 * Deduplicated per `bridgeId + relayUrl + masterEpoch`.
	 */
	onMasterResolved?: (resolved: {
		bridgeId: string;
		relayUrl: string;
		masterEpoch: number;
		deviceName?: string;
	}) => void;
	/**
	 * Optional getter returning the parent discovery owner's current generation counter
	 * so embedded promotions/discoveries can be fenced against newer parent refreshes (e.g. 404).
	 */
	getDiscoveryGeneration?: () => number;
	/**
	 * Called whenever a fresh `AccountMasterSnapshot` is fetched (discovery or promotion refresh).
	 * Returning `false` rejects stale snapshots before local state or master routing is updated.
	 */
	onDiscoverySuccess?: (
		snapshot: AccountMasterSnapshot,
		requestSeq?: number,
	) => boolean | void;
	/**
	 * Optional controlled discovery refresh handler. When supplied, clicking the panel's
	 * Refresh/Retry button delegates to the parent owner instead of issuing a second request.
	 */
	onRequestRefresh?: () => Promise<void> | void;
	/** Optional controlled discovery loading indicator from parent discovery owner. */
	discoveryBusy?: boolean;
	/** Optional controlled discovery hint message from parent discovery owner. */
	discoveryHint?: string | null;
	/** Optional controlled discovery hint ARIA role ("alert" | "status"). */
	discoveryHintKind?: "alert" | "status";
	/**
	 * Called in standalone mode when discovery returns 404 `not_found` and clears the snapshot.
	 */
	onDiscoveryCleared?: () => void;
	/**
	 * Optional 1-click promotion handler ("Set this PC as Master").
	 * If it returns an updated `AccountMasterSnapshot`, the panel reflects it immediately;
	 * if it resolves to `void`, the panel optimistically updates the Master badge and epoch.
	 */
	onPromoteThisPc?: (
		bridgeId: string,
		options?: { signal?: AbortSignal },
	) =>
		| Promise<AccountMasterSnapshot | null | void>
		| AccountMasterSnapshot
		| null
		| void;
	/** Optional initial value for the collapsed Advanced LAN/Tailscale direct URL input. */
	initialLanDirectUrl?: string;
	/** Optional callback invoked when the user applies or clears a LAN/Tailscale direct URL. */
	onApplyLanDirectUrl?: (directUrl: string | null) => void;
	/** Wave 5 D2: Live DirectUpgradeTransport telemetry for the Connection Path Badge. */
	directUpgradeTelemetry?: DirectUpgradeTelemetry | null;
}

const DEFAULT_DEVICE_ID_KEY = "naia-master-sync-device-id";

function resolveDeviceId(explicit?: string): string {
	const trimmed = explicit?.trim();
	if (trimmed) return trimmed;
	try {
		if (typeof localStorage !== "undefined") {
			const existing = localStorage.getItem(DEFAULT_DEVICE_ID_KEY)?.trim();
			if (existing) return existing;
			const generated = `dev-${Math.random().toString(36).slice(2, 10)}`;
			localStorage.setItem(DEFAULT_DEVICE_ID_KEY, generated);
			return generated;
		}
	} catch {
		// Ignore storage access errors.
	}
	return "dev-shell";
}

function formatLastSeen(raw?: string | number | null): string {
	if (raw === undefined || raw === null || raw === "") return "—";
	try {
		const date = typeof raw === "number" ? new Date(raw) : new Date(raw);
		if (Number.isNaN(date.getTime())) return String(raw);
		return date.toLocaleString();
	} catch {
		return String(raw);
	}
}

function getStatusBadgeMeta(status: MasterSyncStatus): {
	label: string;
	toneClass: string;
} {
	switch (status) {
		case "synced":
			return {
				label: t("masterBridgeSync.statusSynced"),
				toneClass: "naia-b3-badge--ok",
			};
		case "offline_cached":
			return {
				label: t("masterBridgeSync.statusOfflineCached"),
				toneClass: "naia-b3-badge--warn",
			};
		case "master_fenced":
			return {
				label: t("masterBridgeSync.statusMasterFenced"),
				toneClass: "naia-b3-badge--warn",
			};
		case "version_mismatch":
			return {
				label: t("masterBridgeSync.statusVersionMismatch"),
				toneClass: "naia-b3-badge--danger",
			};
		case "conflict":
			return {
				label: t("masterBridgeSync.statusConflict"),
				toneClass: "naia-b3-badge--danger",
			};
		default:
			return {
				label: t("masterBridgeSync.statusIdle"),
				toneClass: "naia-b3-badge--neutral",
			};
	}
}

function getRouteBadgeMeta(target: ZeroConfigBridgeTarget | null): {
	label: string;
	toneClass: string;
} | null {
	if (!target) return null;
	switch (target.mode) {
		case "http_local":
			return {
				label: t("masterBridgeSync.routePcLocal"),
				toneClass: "naia-b3-badge--ok",
			};
		case "relay":
			return {
				label: t("masterBridgeSync.routeAutoRelay"),
				toneClass: "naia-b3-badge--info",
			};
		case "http_lan_fastpath":
			return {
				label: t("masterBridgeSync.routeLanFastPath"),
				toneClass: "naia-b3-badge--warn",
			};
		case "no_master":
			return {
				label: t("masterBridgeSync.routeNoMaster"),
				toneClass: "naia-b3-badge--neutral",
			};
	}
}

function getDirectPathBadgeMeta(path: DirectTransportPath): {
	label: string;
	toneClass: string;
	isDirect: boolean;
} {
	switch (path) {
		case "lan_direct":
			return {
				label: t("masterBridgeSync.directPathLan"),
				toneClass: "naia-b3-badge--ok",
				isDirect: true,
			};
		case "webrtc_p2p":
			return {
				label: t("masterBridgeSync.directPathWebRtc"),
				toneClass: "naia-b3-badge--ok",
				isDirect: true,
			};
		case "tailscale_direct":
			return {
				label: t("masterBridgeSync.directPathTailscale"),
				toneClass: "naia-b3-badge--ok",
				isDirect: true,
			};
		case "wss_relay_fallback":
			return {
				label: t("masterBridgeSync.directPathWssFallback"),
				toneClass: "naia-b3-badge--warn",
				isDirect: false,
			};
	}
}

function formatRelaySavedBytes(bytes: number): string {
	if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
	if (bytes < 1024) return `${Math.round(bytes)} B`;
	if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
	return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

/**
 * Strips any accidental credential-like string before rendering device metadata.
 */
function sanitizeDeviceDisplayText(
	value: string | undefined,
	fallback: string,
): string {
	const text = (value ?? "").trim();
	if (!text) return fallback;
	if (
		/\bBearer\s+\S+/i.test(text) ||
		/\bsk-[A-Za-z0-9_-]{8,}/.test(text) ||
		/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/.test(text)
	) {
		return fallback;
	}
	return text;
}

function formatBridgeDisplayName(
	deviceName: string | undefined,
	bridgeId: string,
	unnamedLabel: string,
): string {
	return formatSafeBridgeDisplayName(deviceName, bridgeId, unnamedLabel);
}

function applyOptimisticPromotion(
	snapshot: AccountMasterSnapshot,
	targetBridgeId: string,
): AccountMasterSnapshot {
	return {
		...snapshot,
		masterBridgeId: targetBridgeId,
		masterEpoch: snapshot.masterEpoch + 1,
		bridges: snapshot.bridges.map((b) => ({
			...b,
			role: b.bridgeId === targetBridgeId ? "master" : "standby",
		})),
	};
}

export function MasterBridgeSyncPanel({
	bridgeConfig,
	paired,
	pairingGeneration,
	fetchImpl,
	syncClient,
	mobilePolicy,
	isMobileNative,
	deviceId,
	autoLoadDevices,
	onDeviceRevoked,
	accountSnapshot,
	localBridgeId,
	discoveryClient,
	accountToken,
	accountApiBaseUrl,
	autoDiscoverMaster,
	onMasterResolved,
	getDiscoveryGeneration,
	onDiscoverySuccess,
	onRequestRefresh,
	discoveryBusy: discoveryBusyProp,
	discoveryHint: discoveryHintProp,
	discoveryHintKind: discoveryHintKindProp,
	onDiscoveryCleared,
	onPromoteThisPc,
	initialLanDirectUrl = "",
	onApplyLanDirectUrl,
	directUpgradeTelemetry,
}: MasterBridgeSyncPanelProps) {
	const effectivePolicy = useMemo(
		() => mobilePolicy ?? getMobileBridgeTransportPolicy(),
		[mobilePolicy],
	);
	const effectiveBridgeConfig = useMemo(
		() => bridgeConfig ?? loadLocalBridgeConfig(),
		[bridgeConfig],
	);
	const effectiveIsMobileNative = useMemo(() => {
		if (typeof isMobileNative === "boolean") return isMobileNative;
		return (
			effectivePolicy.requireRemoteRelay ||
			!effectivePolicy.allowLocalLoopbackSidecar ||
			isCapacitorNativeRuntime()
		);
	}, [isMobileNative, effectivePolicy]);

	const isRemoteWssMode =
		effectiveIsMobileNative || effectiveBridgeConfig.transportMode === "relay";

	const effectiveLocalBridgeId = useMemo(() => {
		if (localBridgeId !== undefined) {
			const explicit = localBridgeId?.trim();
			return explicit || null;
		}
		if (
			effectiveBridgeConfig.transportMode === "relay" ||
			effectiveBridgeConfig.embeddedSidecar === false
		) {
			return null;
		}
		const fromConfig = effectiveBridgeConfig.bridgeId?.trim();
		return fromConfig || null;
	}, [
		localBridgeId,
		effectiveBridgeConfig.transportMode,
		effectiveBridgeConfig.embeddedSidecar,
		effectiveBridgeConfig.bridgeId,
	]);

	const client = useMemo(() => {
		if (syncClient) return syncClient;
		const activeTargetBridgeId =
			effectiveBridgeConfig.transportMode === "relay"
				? effectiveBridgeConfig.bridgeId?.trim() || "local-master-bridge"
				: effectiveBridgeConfig.embeddedSidecar === false
					? "local-master-bridge"
					: effectiveBridgeConfig.bridgeId?.trim() ||
						(effectiveBridgeConfig.embeddedSidecar === true
							? effectiveLocalBridgeId
							: null) ||
						"local-master-bridge";
		const transport = createLocalBridgeMasterSyncTransport({
			config: effectiveBridgeConfig,
			fetchImpl,
			mobilePolicy: effectivePolicy,
		});
		return new MasterBridgeSyncClient({
			transport,
			bridgeId: activeTargetBridgeId,
			deviceId: resolveDeviceId(deviceId),
		});
	}, [
		syncClient,
		effectiveLocalBridgeId,
		effectiveBridgeConfig,
		fetchImpl,
		effectivePolicy,
		deviceId,
	]);

	const initialCached = useMemo(() => client.getCachedState(), [client]);
	const [syncStatus, setSyncStatus] = useState<MasterSyncStatus>(() => {
		const clientStatus = client.getStatus();
		if (clientStatus !== "idle") return clientStatus;
		return initialCached ? "offline_cached" : "idle";
	});
	const [stateRev, setStateRev] = useState<number | null>(
		() => initialCached?.stateRev ?? null,
	);
	const [lastSyncedAt, setLastSyncedAt] = useState<string>(
		() => initialCached?.updatedAt || initialCached?.cachedAt || "",
	);
	const [devicesState, setDevicesState] = useState<{
		bridgeId: string;
		items: PairedDeviceInfo[];
		loaded: boolean;
	}>(() => ({
		bridgeId:
			typeof client.getCanonicalBridgeId === "function"
				? client.getCanonicalBridgeId()
				: "",
		items: [],
		loaded: false,
	}));
	const [syncBusy, setSyncBusy] = useState(false);
	const [devicesBusy, setDevicesBusy] = useState(false);
	const [revokingTokenId, setRevokingTokenId] = useState<string | null>(null);
	const [errorMessage, setErrorMessage] = useState<string | null>(null);

	// Wave 3 R2 state: Account master snapshot, 1-click promotion, collapsed LAN/Tailscale advanced option
	const [activeSnapshot, setActiveSnapshot] =
		useState<AccountMasterSnapshot | null>(() => accountSnapshot ?? null);
	const [discoveryBusy, setDiscoveryBusy] = useState(false);
	const [discoveryHint, setDiscoveryHint] = useState<string | null>(null);
	const [discoveryHintKind, setDiscoveryHintKind] = useState<"alert" | "status">(
		"status",
	);
	const [promotingBridgeId, setPromotingBridgeId] = useState<string | null>(
		null,
	);
	const [promoteError, setPromoteError] = useState<string | null>(null);
	const [advancedLanOpen, setAdvancedLanOpen] = useState(false);
	const [lanUrlDraft, setLanUrlDraft] = useState(initialLanDirectUrl);
	const [appliedLanUrl, setAppliedLanUrl] = useState<string | null>(() => {
		const check = validateLanFastPathUrl(initialLanDirectUrl);
		return check.ok ? check.url : null;
	});
	const [lanUrlError, setLanUrlError] = useState<string | null>(null);

	const lastResolvedMasterKeyRef = useRef<string | null>(null);
	const lastResolvedMasterEpochRef = useRef<number>(-1);
	const highestAcceptedMasterEpochRef = useRef<number>(-1);
	const activeSnapshotRef = useRef<AccountMasterSnapshot | null>(
		accountSnapshot ?? null,
	);
	const discoverySeqRef = useRef(0);
	const activeDiscoveryAbortRef = useRef<AbortController | null>(null);
	const promoteAbortRef = useRef<AbortController | null>(null);
	const syncTargetSeqRef = useRef<number>(0);
	const syncRunSeqRef = useRef<number>(0);
	const activeDevicesLoadSeqRef = useRef<number>(0);
	const activeSyncNowSeqRef = useRef<number>(0);
	const activeRevokeSeqRef = useRef<number>(0);
	const activeSyncNowTokenRef = useRef<symbol | null>(null);
	const readCanonicalBridgeId = useCallback(
		(): string =>
			typeof client.getCanonicalBridgeId === "function"
				? client.getCanonicalBridgeId()
				: "",
		[client],
	);
	const devicesBridgeIdRef = useRef<string>(readCanonicalBridgeId());
	const reconcileCanonicalBridgeId = useCallback(
		(opts?: {
			preserveSyncRunToken?: symbol;
			nextCanonicalBridgeId?: string;
		}): string => {
			const currentId =
				opts?.nextCanonicalBridgeId?.trim() || readCanonicalBridgeId();
			if (currentId !== devicesBridgeIdRef.current) {
				devicesBridgeIdRef.current = currentId;
				syncTargetSeqRef.current += 1;
				const shouldPreserveSyncRun =
					opts?.preserveSyncRunToken !== undefined &&
					opts.preserveSyncRunToken === activeSyncNowTokenRef.current;
				if (!shouldPreserveSyncRun) {
					syncRunSeqRef.current += 1;
					setSyncBusy(false);
				}
				const nextCached = client.getCachedState();
				const matchedCached =
					nextCached && nextCached.bridgeId === currentId ? nextCached : null;
				setStateRev(matchedCached?.stateRev ?? null);
				setLastSyncedAt(
					matchedCached?.updatedAt || matchedCached?.cachedAt || "",
				);
				setSyncStatus(matchedCached ? "offline_cached" : "idle");
				setDevicesState({ bridgeId: currentId, items: [], loaded: false });
				setDevicesBusy(false);
				setRevokingTokenId(null);
			}
			return currentId;
		},
		[client, readCanonicalBridgeId],
	);
	const accountEpochRef = useRef(0);
	const prevAccountContextRef = useRef<{
		client: AccountMasterDiscoveryClient | undefined;
		token: string | null | undefined;
		baseUrl: string | undefined;
	}>({
		client: discoveryClient,
		token: accountToken,
		baseUrl: accountApiBaseUrl,
	});
	if (
		prevAccountContextRef.current.client !== discoveryClient ||
		prevAccountContextRef.current.token !== accountToken ||
		prevAccountContextRef.current.baseUrl !== accountApiBaseUrl
	) {
		prevAccountContextRef.current = {
			client: discoveryClient,
			token: accountToken,
			baseUrl: accountApiBaseUrl,
		};
		accountEpochRef.current += 1;
	}
	const lastResetEpochRef = useRef(accountEpochRef.current);
	const onMasterResolvedRef = useRef(onMasterResolved);
	onMasterResolvedRef.current = onMasterResolved;
	const getDiscoveryGenerationRef = useRef(getDiscoveryGeneration);
	getDiscoveryGenerationRef.current = getDiscoveryGeneration;
	const onDiscoverySuccessRef = useRef(onDiscoverySuccess);
	onDiscoverySuccessRef.current = onDiscoverySuccess;
	const onDiscoveryClearedRef = useRef(onDiscoveryCleared);
	onDiscoveryClearedRef.current = onDiscoveryCleared;

	const notifyMasterResolved = useCallback((snapshot: AccountMasterSnapshot) => {
		const bridgeId = snapshot.masterBridgeId?.trim();
		const relayUrl = snapshot.relayUrl?.trim();
		if (!bridgeId || !relayUrl) return;
		if (snapshot.masterEpoch < lastResolvedMasterEpochRef.current) return;
		const key = `${bridgeId}|${relayUrl}|${snapshot.masterEpoch}`;
		if (lastResolvedMasterKeyRef.current === key) return;
		lastResolvedMasterKeyRef.current = key;
		lastResolvedMasterEpochRef.current = snapshot.masterEpoch;
		const masterBridge = snapshot.bridges.find((b) => b.bridgeId === bridgeId);
		const deviceName = masterBridge
			? formatBridgeDisplayName(
					masterBridge.deviceName,
					bridgeId,
					t("localBridge.unnamedBridgeDevice"),
				)
			: undefined;
		onMasterResolvedRef.current?.({
			bridgeId,
			relayUrl,
			masterEpoch: snapshot.masterEpoch,
			...(deviceName ? { deviceName } : {}),
		});
	}, []);

	const lastAutoDiscoverRef = useRef<{
		client: AccountMasterDiscoveryClient;
		token: string;
		baseUrl: string;
	} | null>(null);

	useEffect(() => {
		if (lastResetEpochRef.current === accountEpochRef.current) {
			return;
		}
		lastResetEpochRef.current = accountEpochRef.current;
		activeDiscoveryAbortRef.current?.abort();
		activeDiscoveryAbortRef.current = null;
		promoteAbortRef.current?.abort();
		promoteAbortRef.current = null;
		syncTargetSeqRef.current += 1;
		syncRunSeqRef.current += 1;
		discoverySeqRef.current += 1;
		lastAutoDiscoverRef.current = null;
		lastResolvedMasterKeyRef.current = null;
		lastResolvedMasterEpochRef.current = -1;
		highestAcceptedMasterEpochRef.current = -1;
		activeSnapshotRef.current = null;
		setDiscoveryHint(null);
		setDiscoveryHintKind("status");
		setPromoteError(null);
		setPromotingBridgeId(null);
		setDiscoveryBusy(false);
		setDevicesBusy(false);
		setSyncBusy(false);
		setRevokingTokenId(null);
		setActiveSnapshot(null);
	}, [accountToken, accountApiBaseUrl, discoveryClient]);

	useEffect(() => {
		if (accountSnapshot !== undefined) {
			activeDiscoveryAbortRef.current?.abort();
			activeDiscoveryAbortRef.current = null;
			discoverySeqRef.current += 1;
			activeSnapshotRef.current = accountSnapshot;
			setActiveSnapshot(accountSnapshot);
			if (accountSnapshot !== null) {
				highestAcceptedMasterEpochRef.current = Math.max(
					highestAcceptedMasterEpochRef.current,
					accountSnapshot.masterEpoch,
				);
				setDiscoveryHint(null);
				setDiscoveryBusy(false);
				notifyMasterResolved(accountSnapshot);
			} else {
				lastResolvedMasterKeyRef.current = null;
			}
		}
	}, [accountSnapshot, notifyMasterResolved]);

	const mountedRef = useRef(true);
	useEffect(() => {
		mountedRef.current = true;
		return () => {
			mountedRef.current = false;
			syncTargetSeqRef.current += 1;
			syncRunSeqRef.current += 1;
			activeDiscoveryAbortRef.current?.abort();
			activeDiscoveryAbortRef.current = null;
			promoteAbortRef.current?.abort();
			promoteAbortRef.current = null;
		};
	}, []);

	const canDiscoverAccount = Boolean(
		onRequestRefresh || (discoveryClient && accountToken && accountApiBaseUrl),
	);
	const shouldAutoDiscoverMaster =
		autoDiscoverMaster ??
		Boolean(!onRequestRefresh && canDiscoverAccount && !accountSnapshot);
	const effectiveDiscoveryBusy = discoveryBusyProp ?? discoveryBusy;
	const effectiveDiscoveryHint =
		discoveryHintProp !== undefined ? discoveryHintProp : discoveryHint;
	const effectiveDiscoveryHintKind =
		discoveryHintKindProp ?? discoveryHintKind;

	const discoverAccountMaster = useCallback(
		async (externalSignal?: AbortSignal) => {
			if (!discoveryClient || !accountToken || !accountApiBaseUrl) return;
			const startEpoch = accountEpochRef.current;
			const parentStartGen = getDiscoveryGenerationRef.current?.();
			activeDiscoveryAbortRef.current?.abort();
			const controller = new AbortController();
			activeDiscoveryAbortRef.current = controller;
			const reqSeq = ++discoverySeqRef.current;

			const onExternalAbort = () => controller.abort();
			if (externalSignal) {
				if (externalSignal.aborted) {
					controller.abort();
					return;
				}
				externalSignal.addEventListener("abort", onExternalAbort, {
					once: true,
				});
			}

			setDiscoveryBusy(true);
			setDiscoveryHint(null);
			Logger.debug("MasterBridgeSyncPanel", "fetchAccountMaster start");
			try {
				const snapshot = await discoveryClient.fetchAccountMaster({
					accountToken,
					baseUrl: accountApiBaseUrl,
					signal: controller.signal,
				});
				if (
					!mountedRef.current ||
					controller.signal.aborted ||
					accountEpochRef.current !== startEpoch ||
					reqSeq !== discoverySeqRef.current
				) {
					return;
				}
				if (onDiscoverySuccessRef.current) {
					const accepted = onDiscoverySuccessRef.current(
						snapshot,
						parentStartGen,
					);
					if (accepted === false) {
						return;
					}
				} else if (
					snapshot.masterEpoch < highestAcceptedMasterEpochRef.current ||
					(activeSnapshotRef.current !== null &&
						snapshot.masterEpoch < activeSnapshotRef.current.masterEpoch)
				) {
					return;
				}
				highestAcceptedMasterEpochRef.current = Math.max(
					highestAcceptedMasterEpochRef.current,
					snapshot.masterEpoch,
				);
				activeSnapshotRef.current = snapshot;
				setActiveSnapshot(snapshot);
				setDiscoveryHint(null);
				notifyMasterResolved(snapshot);
			} catch (err) {
				if (
					!mountedRef.current ||
					controller.signal.aborted ||
					accountEpochRef.current !== startEpoch ||
					reqSeq !== discoverySeqRef.current
				) {
					return;
				}
				const isNotFound =
					err instanceof AccountMasterDiscoveryError &&
					err.code === "not_found";
				Logger.debug("MasterBridgeSyncPanel", "fetchAccountMaster unavailable", {
					code:
						err instanceof AccountMasterDiscoveryError ? err.code : "unknown",
				});
				if (isNotFound) {
					activeSnapshotRef.current = null;
					setActiveSnapshot(null);
					onDiscoveryClearedRef.current?.();
				}
				setDiscoveryHintKind(isNotFound ? "status" : "alert");
				setDiscoveryHint(
					isNotFound
						? t("masterBridgeSync.accountBridgesEmpty")
						: t("masterBridgeSync.syncFailed"),
				);
			} finally {
				externalSignal?.removeEventListener("abort", onExternalAbort);
				if (activeDiscoveryAbortRef.current === controller) {
					activeDiscoveryAbortRef.current = null;
				}
				if (
					mountedRef.current &&
					!controller.signal.aborted &&
					accountEpochRef.current === startEpoch &&
					reqSeq === discoverySeqRef.current
				) {
					setDiscoveryBusy(false);
				}
			}
		},
		[discoveryClient, accountToken, accountApiBaseUrl, notifyMasterResolved],
	);

	const handleAccountRefresh = useCallback(() => {
		if (onRequestRefresh) {
			void onRequestRefresh();
			return;
		}
		void discoverAccountMaster();
	}, [onRequestRefresh, discoverAccountMaster]);

	useEffect(() => {
		if (
			!shouldAutoDiscoverMaster ||
			!discoveryClient ||
			!accountToken ||
			!accountApiBaseUrl
		) {
			return;
		}
		const prev = lastAutoDiscoverRef.current;
		if (
			prev &&
			prev.client === discoveryClient &&
			prev.token === accountToken &&
			prev.baseUrl === accountApiBaseUrl
		) {
			return;
		}
		lastAutoDiscoverRef.current = {
			client: discoveryClient,
			token: accountToken,
			baseUrl: accountApiBaseUrl,
		};
		const controller = new AbortController();
		let settled = false;
		void discoverAccountMaster(controller.signal).finally(() => {
			settled = true;
		});
		return () => {
			controller.abort();
			if (!settled) {
				lastAutoDiscoverRef.current = null;
			}
		};
	}, [
		shouldAutoDiscoverMaster,
		discoveryClient,
		accountToken,
		accountApiBaseUrl,
		discoverAccountMaster,
	]);

	// Re-hydrate cached metadata if client instance changes.
	const prevClientRef = useRef(client);
	useEffect(() => {
		const clientChanged = prevClientRef.current !== client;
		prevClientRef.current = client;
		if (clientChanged) {
			const nextCanonical = readCanonicalBridgeId();
			devicesBridgeIdRef.current = nextCanonical;
			syncTargetSeqRef.current += 1;
			syncRunSeqRef.current += 1;
			setDevicesState({ bridgeId: nextCanonical, items: [], loaded: false });
			setDevicesBusy(false);
			setSyncBusy(false);
			setRevokingTokenId(null);
		}
		reconcileCanonicalBridgeId();
		const cached = client.getCachedState();
		const statusFromClient = client.getStatus();
		setSyncStatus(
			statusFromClient !== "idle"
				? statusFromClient
				: cached
					? "offline_cached"
					: "idle",
		);
		setStateRev(cached?.stateRev ?? null);
		setLastSyncedAt(cached?.updatedAt || cached?.cachedAt || "");
	}, [client, reconcileCanonicalBridgeId]);

	// Immediately clear stale device list and bump target sequence whenever canonical bridge identity changes,
	// even while a forced forceFull snapshot retry is still pending/stalled.
	useEffect(() => {
		if (typeof client.subscribeCanonicalBridgeId !== "function") {
			return;
		}
		return client.subscribeCanonicalBridgeId((nextId, source) => {
			reconcileCanonicalBridgeId({
				nextCanonicalBridgeId: nextId,
				...(source ? { preserveSyncRunToken: source } : {}),
			});
		});
	}, [client, reconcileCanonicalBridgeId]);

	useEffect(() => {
		const handleTokenTransition = () => {
			syncTargetSeqRef.current += 1;
			syncRunSeqRef.current += 1;
			setDevicesBusy(false);
			setSyncBusy(false);
			setRevokingTokenId(null);
			setErrorMessage(null);
		};
		const unsubSet = onLocalBridgeTokenSet(handleTokenTransition);
		const unsubCleared = onLocalBridgeTokenCleared(handleTokenTransition);
		return () => {
			unsubSet();
			unsubCleared();
		};
	}, []);

	const prevSyncTargetRef = useRef<{
		paired: boolean;
		targetKey: string;
		pairingGeneration: number | undefined;
	}>({
		paired,
		targetKey: [
			bridgeConfig?.transportMode ?? "",
			bridgeConfig?.relayUrl ?? "",
			bridgeConfig?.bridgeId ?? "",
			bridgeConfig?.baseUrl ?? "",
		].join("|"),
		pairingGeneration,
	});
	useEffect(() => {
		const nextTargetKey = [
			bridgeConfig?.transportMode ?? "",
			bridgeConfig?.relayUrl ?? "",
			bridgeConfig?.bridgeId ?? "",
			bridgeConfig?.baseUrl ?? "",
		].join("|");
		const prev = prevSyncTargetRef.current;
		const targetChanged = prev.targetKey !== nextTargetKey;
		const becameUnpaired = prev.paired && !paired;
		const generationChanged = prev.pairingGeneration !== pairingGeneration;
		prevSyncTargetRef.current = {
			paired,
			targetKey: nextTargetKey,
			pairingGeneration,
		};
		if (targetChanged || becameUnpaired || generationChanged) {
			const nextCanonicalId = readCanonicalBridgeId();
			devicesBridgeIdRef.current = nextCanonicalId;
			syncTargetSeqRef.current += 1;
			syncRunSeqRef.current += 1;
			setDevicesState({ bridgeId: nextCanonicalId, items: [], loaded: false });
			setDevicesBusy(false);
			setSyncBusy(false);
			setRevokingTokenId(null);
			setErrorMessage(null);
			if (becameUnpaired || !paired) {
				setLastSyncedAt("");
				setStateRev(null);
				setSyncStatus("idle");
			} else {
				const cached = client.getCachedState();
				const statusFromClient = client.getStatus();
				setSyncStatus(
					statusFromClient !== "idle"
						? statusFromClient
						: cached
							? "offline_cached"
							: "idle",
				);
				setStateRev(cached?.stateRev ?? null);
				setLastSyncedAt(cached?.updatedAt || cached?.cachedAt || "");
			}
		}
	}, [
		paired,
		pairingGeneration,
		bridgeConfig?.transportMode,
		bridgeConfig?.relayUrl,
		bridgeConfig?.bridgeId,
		bridgeConfig?.baseUrl,
	]);

	const resolvedZeroConfigTarget = useMemo<ZeroConfigBridgeTarget | null>(() => {
		if (!activeSnapshot) return null;
		try {
			return resolveZeroConfigBridgeTarget({
				snapshot: activeSnapshot,
				localBridgeId: effectiveLocalBridgeId,
				isMobileNative: effectiveIsMobileNative,
				allowLanFastPath: !effectiveIsMobileNative && Boolean(appliedLanUrl),
				preferredLanUrl: appliedLanUrl,
			});
		} catch {
			return null;
		}
	}, [
		activeSnapshot,
		effectiveLocalBridgeId,
		effectiveIsMobileNative,
		appliedLanUrl,
	]);

	const canPromote = Boolean(
		!effectiveIsMobileNative &&
			(onPromoteThisPc || (discoveryClient && accountToken)),
	);

	const thisPcBridge = useMemo(() => {
		if (!activeSnapshot || !effectiveLocalBridgeId) return null;
		return (
			activeSnapshot.bridges.find(
				(b) => b.bridgeId === effectiveLocalBridgeId,
			) ?? null
		);
	}, [activeSnapshot, effectiveLocalBridgeId]);

	const isThisPcMaster = Boolean(
		!effectiveIsMobileNative &&
			activeSnapshot &&
			effectiveLocalBridgeId &&
			activeSnapshot.masterBridgeId === effectiveLocalBridgeId,
	);

	const showPromoteThisPcCta = Boolean(
		canPromote &&
			activeSnapshot &&
			effectiveLocalBridgeId &&
			!isThisPcMaster,
	);

	const handlePromoteBridge = useCallback(
		async (targetBridgeId: string) => {
			if (!canPromote || promotingBridgeId) return;
			const trimmedId = targetBridgeId.trim();
			if (!trimmedId) return;
			const startEpoch = accountEpochRef.current;
			const promoteStartSeq = discoverySeqRef.current;
			const parentStartGen = getDiscoveryGenerationRef.current?.();
			promoteAbortRef.current?.abort();
			const controller = new AbortController();
			promoteAbortRef.current = controller;
			setPromotingBridgeId(trimmedId);
			setPromoteError(null);
			Logger.debug("MasterBridgeSyncPanel", "promotePcAsMaster start", {
				bridgeId: trimmedId,
			});
			try {
				let updated: AccountMasterSnapshot | null | void = undefined;
				if (onPromoteThisPc) {
					updated = await onPromoteThisPc(trimmedId, {
						signal: controller.signal,
					});
				} else if (discoveryClient && accountToken) {
					updated = await discoveryClient.promotePcAsMaster({
						accountToken,
						baseUrl: accountApiBaseUrl,
						bridgeId: trimmedId,
						signal: controller.signal,
					});
				}
				if (
					!mountedRef.current ||
					controller.signal.aborted ||
					accountEpochRef.current !== startEpoch
				) {
					return;
				}
				if (updated === null) {
					return;
				}
				if (updated && typeof updated === "object") {
					if (onDiscoverySuccessRef.current) {
						const accepted = onDiscoverySuccessRef.current(
							updated,
							parentStartGen,
						);
						if (accepted === false) {
							return;
						}
					} else {
						const currentSnap = activeSnapshotRef.current;
						if (
							updated.masterEpoch < highestAcceptedMasterEpochRef.current ||
							(discoverySeqRef.current > promoteStartSeq &&
								(currentSnap === null ||
									updated.masterEpoch <= currentSnap.masterEpoch)) ||
							(currentSnap !== null &&
								updated.masterEpoch < currentSnap.masterEpoch)
						) {
							return;
						}
					}
					highestAcceptedMasterEpochRef.current = Math.max(
						highestAcceptedMasterEpochRef.current,
						updated.masterEpoch,
					);
					activeDiscoveryAbortRef.current?.abort();
					activeDiscoveryAbortRef.current = null;
					discoverySeqRef.current += 1;
					activeSnapshotRef.current = updated;
					setActiveSnapshot(updated);
					setDiscoveryHint(null);
					setDiscoveryBusy(false);
					notifyMasterResolved(updated);
				} else {
					setActiveSnapshot((prev) => {
						const next = prev ? applyOptimisticPromotion(prev, trimmedId) : prev;
						activeSnapshotRef.current = next;
						return next;
					});
				}
			} catch {
				if (
					!mountedRef.current ||
					controller.signal.aborted ||
					accountEpochRef.current !== startEpoch
				) {
					return;
				}
				Logger.warn("MasterBridgeSyncPanel", "promotePcAsMaster failed");
				setPromoteError(t("masterBridgeSync.promoteFailed"));
			} finally {
				if (promoteAbortRef.current === controller) {
					promoteAbortRef.current = null;
				}
				if (
					mountedRef.current &&
					!controller.signal.aborted &&
					accountEpochRef.current === startEpoch
				) {
					setPromotingBridgeId(null);
				}
			}
		},
		[
			canPromote,
			promotingBridgeId,
			onPromoteThisPc,
			discoveryClient,
			accountToken,
			accountApiBaseUrl,
			notifyMasterResolved,
		],
	);

	const handleApplyLanDirectUrl = useCallback(() => {
		if (effectiveIsMobileNative) return;
		const trimmed = lanUrlDraft.trim();
		if (!trimmed) {
			setAppliedLanUrl(null);
			setLanUrlError(null);
			onApplyLanDirectUrl?.(null);
			return;
		}
		const check = validateLanFastPathUrl(trimmed);
		if (!check.ok) {
			setLanUrlError(t("masterBridgeSync.advancedLanInvalidUrl"));
			return;
		}
		setLanUrlError(null);
		setAppliedLanUrl(check.url);
		onApplyLanDirectUrl?.(check.url);
	}, [effectiveIsMobileNative, lanUrlDraft, onApplyLanDirectUrl]);

	const handleClearLanDirectUrl = useCallback(() => {
		setLanUrlDraft("");
		setAppliedLanUrl(null);
		setLanUrlError(null);
		onApplyLanDirectUrl?.(null);
	}, [onApplyLanDirectUrl]);

	const handleSyncError = useCallback(
		(err: unknown) => {
			if (!mountedRef.current) return;
			reconcileCanonicalBridgeId();
			const latestCached = client.getCachedState();
			setStateRev(latestCached?.stateRev ?? null);
			setLastSyncedAt(latestCached?.updatedAt || latestCached?.cachedAt || "");
			if (isMasterSyncDeviceRevokedError(err)) {
				setSyncStatus(latestCached ? "offline_cached" : "idle");
				Logger.warn("MasterBridgeSyncPanel", "device revoked by master bridge");
				setErrorMessage(t("masterBridgeSync.deviceRevokedError"));
				onDeviceRevoked?.();
				return;
			}
			if (err instanceof MasterSyncError) {
				if (err.code === "master_lease_expired") {
					setSyncStatus("master_fenced");
				} else if (err.code === "version_mismatch") {
					setSyncStatus("version_mismatch");
				} else if (
					err.code === "state_conflict" ||
					err.code === "stale_master_epoch"
				) {
					setSyncStatus("conflict");
				} else {
					setSyncStatus(latestCached ? "offline_cached" : "idle");
				}
				Logger.warn("MasterBridgeSyncPanel", "master sync error", {
					code: err.code,
				});
				setErrorMessage(t("masterBridgeSync.syncFailed"));
				return;
			}
			setSyncStatus(latestCached ? "offline_cached" : "idle");
			Logger.warn("MasterBridgeSyncPanel", "unexpected sync error");
			setErrorMessage(t("masterBridgeSync.syncFailed"));
		},
		[client, onDeviceRevoked, reconcileCanonicalBridgeId],
	);

	const loadDevices = useCallback(async () => {
		if (!paired) return;
		const reqLoadSeq = ++activeDevicesLoadSeqRef.current;
		const reqSeq = syncTargetSeqRef.current;
		const reqAccountEpoch = accountEpochRef.current;
		const reqTokenGen = getLocalBridgeTokenGeneration();
		const reqCanonicalId = readCanonicalBridgeId();
		const isStale = () =>
			!mountedRef.current ||
			syncTargetSeqRef.current !== reqSeq ||
			accountEpochRef.current !== reqAccountEpoch ||
			getLocalBridgeTokenGeneration() !== reqTokenGen ||
			readCanonicalBridgeId() !== reqCanonicalId;
		setDevicesBusy(true);
		Logger.debug("MasterBridgeSyncPanel", "listPairedDevices start");
		try {
			const list = await client.listPairedDevices();
			if (isStale()) return;
			setDevicesState({ bridgeId: reqCanonicalId, items: list, loaded: true });
		} catch (err) {
			if (isStale()) return;
			handleSyncError(err);
		} finally {
			if (mountedRef.current && activeDevicesLoadSeqRef.current === reqLoadSeq) {
				setDevicesBusy(false);
				if (readCanonicalBridgeId() !== reqCanonicalId) {
					reconcileCanonicalBridgeId();
				}
			}
		}
	}, [
		client,
		paired,
		handleSyncError,
		readCanonicalBridgeId,
		reconcileCanonicalBridgeId,
	]);

	const shouldAutoLoad = autoLoadDevices ?? Boolean(syncClient);
	useEffect(() => {
		if (!paired || !shouldAutoLoad) return;
		void loadDevices();
	}, [paired, shouldAutoLoad, pairingGeneration, loadDevices]);

	const handleSyncNow = useCallback(async () => {
		if (!paired || syncBusy) return;
		const reqSyncSeq = ++activeSyncNowSeqRef.current;
		const reqRunSeq = syncRunSeqRef.current;
		const reqAccountEpoch = accountEpochRef.current;
		const reqTokenGen = getLocalBridgeTokenGeneration();
		const startCanonicalId = readCanonicalBridgeId();
		const isStale = () =>
			!mountedRef.current ||
			syncRunSeqRef.current !== reqRunSeq ||
			accountEpochRef.current !== reqAccountEpoch ||
			getLocalBridgeTokenGeneration() !== reqTokenGen;
		setSyncBusy(true);
		setErrorMessage(null);
		Logger.debug("MasterBridgeSyncPanel", "pullSnapshot start", {
			mode: isRemoteWssMode ? "remote_wss" : "local_http",
		});
		const runToken = Symbol("sync-now");
		try {
			let snapshot: Awaited<ReturnType<typeof client.pullSnapshot>>;
			activeSyncNowTokenRef.current = runToken;
			try {
				snapshot = await client.pullSnapshot(undefined, {
					shouldCommit: () => !isStale(),
					canonicalChangeSource: runToken,
				});
			} finally {
				if (activeSyncNowTokenRef.current === runToken) {
					activeSyncNowTokenRef.current = null;
				}
			}
			if (isStale()) return;
			reconcileCanonicalBridgeId();
			setSyncStatus(snapshot.status);
			setStateRev(snapshot.stateRev);
			setLastSyncedAt(snapshot.updatedAt || snapshot.cachedAt || "");
			if (snapshot.status === "synced") {
				const reqCanonicalId = readCanonicalBridgeId();
				const reqDevicesSeq = syncTargetSeqRef.current;
				try {
					const list = await client.listPairedDevices();
					if (
						isStale() ||
						syncTargetSeqRef.current !== reqDevicesSeq ||
						readCanonicalBridgeId() !== reqCanonicalId
					) {
						return;
					}
					setDevicesState({
						bridgeId: reqCanonicalId,
						items: list,
						loaded: true,
					});
				} catch (listErr) {
					if (
						isStale() ||
						syncTargetSeqRef.current !== reqDevicesSeq ||
						readCanonicalBridgeId() !== reqCanonicalId
					) {
						return;
					}
					handleSyncError(listErr);
				}
			}
		} catch (err) {
			if (isStale()) return;
			handleSyncError(err);
		} finally {
			if (mountedRef.current && activeSyncNowSeqRef.current === reqSyncSeq) {
				setSyncBusy(false);
				if (readCanonicalBridgeId() !== startCanonicalId) {
					reconcileCanonicalBridgeId();
				}
			}
		}
	}, [
		client,
		paired,
		syncBusy,
		isRemoteWssMode,
		handleSyncError,
		readCanonicalBridgeId,
		reconcileCanonicalBridgeId,
	]);

	const handleRevokeDevice = useCallback(
		async (tokenId: string) => {
			if (!paired || revokingTokenId) return;
			const reqCanonicalId = readCanonicalBridgeId();
			if (
				reqCanonicalId !== devicesBridgeIdRef.current ||
				devicesState.bridgeId !== reqCanonicalId
			) {
				reconcileCanonicalBridgeId();
				return;
			}
			const reqRevokeSeq = ++activeRevokeSeqRef.current;
			const reqSeq = syncTargetSeqRef.current;
			const reqAccountEpoch = accountEpochRef.current;
			const reqTokenGen = getLocalBridgeTokenGeneration();
			const isStale = () =>
				!mountedRef.current ||
				syncTargetSeqRef.current !== reqSeq ||
				accountEpochRef.current !== reqAccountEpoch ||
				getLocalBridgeTokenGeneration() !== reqTokenGen ||
				readCanonicalBridgeId() !== reqCanonicalId;
			setRevokingTokenId(tokenId);
			setErrorMessage(null);
			Logger.debug("MasterBridgeSyncPanel", "revokePairedDevice start", {
				tokenId,
			});
			try {
				const result = await client.revokePairedDevice(tokenId, {
					expectedCanonicalBridgeId: reqCanonicalId,
				});
				if (isStale()) return;
				if (result.revoked) {
					setDevicesState((prev) =>
						prev.bridgeId === reqCanonicalId
							? {
									...prev,
									items: prev.items.map((d) =>
										d.tokenId === tokenId ? { ...d, revoked: true } : d,
									),
								}
							: prev,
					);
				}
			} catch (err) {
				if (isStale()) return;
				handleSyncError(err);
			} finally {
				if (mountedRef.current && activeRevokeSeqRef.current === reqRevokeSeq) {
					setRevokingTokenId(null);
					if (readCanonicalBridgeId() !== reqCanonicalId) {
						reconcileCanonicalBridgeId();
					}
				}
			}
		},
		[
			client,
			paired,
			revokingTokenId,
			devicesState.bridgeId,
			handleSyncError,
			readCanonicalBridgeId,
			reconcileCanonicalBridgeId,
		],
	);

	const currentCanonicalId = readCanonicalBridgeId();
	const visibleDevices =
		devicesState.bridgeId === currentCanonicalId ? devicesState.items : [];
	const visibleDevicesLoaded =
		devicesState.bridgeId === currentCanonicalId && devicesState.loaded;

	const statusMeta = getStatusBadgeMeta(syncStatus);
	const routeMeta = getRouteBadgeMeta(resolvedZeroConfigTarget);
	const directPathMeta = directUpgradeTelemetry
		? getDirectPathBadgeMeta(directUpgradeTelemetry.activePath)
		: null;
	const safeFallbackReason =
		directUpgradeTelemetry?.activePath === "wss_relay_fallback" &&
		directUpgradeTelemetry.fallbackReason
			? sanitizeDeviceDisplayText(directUpgradeTelemetry.fallbackReason, "")
			: "";
	const fallbackReasonText = safeFallbackReason
		? t("masterBridgeSync.directPathFallbackReason", {
				reason: safeFallbackReason,
			})
		: undefined;

	return (
		<section
			className="naia-b3-card"
			data-testid="master-bridge-sync-panel"
			data-transport-mode={isRemoteWssMode ? "remote_wss" : "local_http"}
			data-mobile-native={effectiveIsMobileNative ? "true" : "false"}
			data-direct-path={directUpgradeTelemetry?.activePath}
			aria-label={t("masterBridgeSync.title")}
		>
			<div className="naia-b3-header">
				<h4 className="naia-b3-title">{t("masterBridgeSync.title")}</h4>
				<div className="naia-b3-badge-row">
					<span
						className={`naia-b3-badge ${isRemoteWssMode ? "naia-b3-badge--info" : "naia-b3-badge--neutral"}`}
						data-testid="master-sync-connection-mode"
					>
						{isRemoteWssMode
							? t("masterBridgeSync.modeRemoteWss")
							: t("masterBridgeSync.modeLocalHttp")}
					</span>
					<span
						className={`naia-b3-badge ${statusMeta.toneClass}`}
						data-testid="master-sync-status-badge"
						data-sync-status={syncStatus}
					>
						{statusMeta.label}
					</span>
				</div>
			</div>

			{/* Wave 5 D2: Zero-Config Live Connection Path Badge */}
			{directUpgradeTelemetry && directPathMeta && (
				<div
					className="naia-b3-direct-path-section"
					data-testid="master-sync-direct-path-section"
				>
					<div className="naia-b3-direct-path-row">
						<span className="naia-b3-direct-path-label">
							{t("masterBridgeSync.directPathLabel")}
						</span>
						<div className="naia-b3-badge-row">
							<span
								className={`naia-b3-badge ${directPathMeta.toneClass} naia-b3-direct-path-badge`}
								data-testid="master-sync-direct-path-badge"
								data-direct-path={directUpgradeTelemetry.activePath}
								data-direct-upgraded={
									directUpgradeTelemetry.directUpgraded ? "true" : "false"
								}
								title={fallbackReasonText}
							>
								<span
									className={`naia-b3-path-dot ${directPathMeta.isDirect ? "naia-b3-path-dot--direct" : "naia-b3-path-dot--fallback"}`}
									aria-hidden="true"
								/>
								{directPathMeta.label}
							</span>
							{directPathMeta.isDirect &&
								directUpgradeTelemetry.relayBytesSaved > 0 && (
									<span
										className="naia-b3-direct-path-meta"
										data-testid="master-sync-direct-relay-saved"
									>
										{t("masterBridgeSync.directPathRelaySaved", {
											size: formatRelaySavedBytes(
												directUpgradeTelemetry.relayBytesSaved,
											),
										})}
									</span>
								)}
						</div>
					</div>
					{fallbackReasonText && (
						<p
							className="naia-b3-direct-path-subtext"
							data-testid="master-sync-direct-fallback-reason"
						>
							{fallbackReasonText}
						</p>
					)}
				</div>
			)}

			{/* Wave 3 R2: Zero-Config Account Auto-Connect & Multi-PC Master Promotion */}
			{(effectiveIsMobileNative || activeSnapshot !== null || canDiscoverAccount) && (
				<div
					className="naia-b3-account-section"
					data-testid="master-account-autoconnect-section"
				>
					{effectiveIsMobileNative && (
						<div className="naia-b3-autoconnect-banner">
							<div className="naia-b3-badge-row">
								<span
									className="naia-b3-badge naia-b3-badge--info"
									data-testid="master-sync-mobile-autoconnect-badge"
								>
									{t("masterBridgeSync.mobileAutoConnectBadge")}
								</span>
							</div>
							<p
								className="naia-b3-helper"
								data-testid="master-sync-mobile-autoconnect-desc"
							>
								{t("masterBridgeSync.mobileAutoConnectDesc")}
							</p>
						</div>
					)}

					{!activeSnapshot && canDiscoverAccount && (
						<>
							<div className="naia-b3-account-header">
								<span className="naia-b3-subtitle">
									{t("masterBridgeSync.accountBridgesTitle")}
								</span>
								<div className="naia-b3-badge-row">
									<button
										type="button"
										className="naia-b3-btn"
										data-testid="master-account-refresh-btn"
										data-track-id="web.master-bridge-sync.refresh-account-master"
										aria-busy={effectiveDiscoveryBusy}
										onClick={handleAccountRefresh}
									>
										{effectiveDiscoveryBusy
											? t("masterBridgeSync.syncing")
											: t("masterBridgeSync.refreshDevices")}
									</button>
								</div>
							</div>
							{effectiveDiscoveryHint && (
								<p
									className="naia-b3-helper"
									data-testid="master-account-discovery-hint"
									role={effectiveDiscoveryHintKind}
								>
									{effectiveDiscoveryHint}
								</p>
							)}
						</>
					)}

					{activeSnapshot && (
						<>
							<div className="naia-b3-account-header">
								<span className="naia-b3-subtitle">
									{t("masterBridgeSync.accountBridgesTitle")}
								</span>
								<div className="naia-b3-badge-row">
									<span
										className="naia-b3-badge naia-b3-badge--neutral"
										data-testid="master-account-epoch"
										data-master-epoch={String(activeSnapshot.masterEpoch)}
									>
										{t("masterBridgeSync.masterEpochLabel", {
											epoch: activeSnapshot.masterEpoch,
										})}
									</span>
									{routeMeta && resolvedZeroConfigTarget && (
										<span
											className={`naia-b3-badge ${routeMeta.toneClass}`}
											data-testid="master-account-route-badge"
											data-route-mode={resolvedZeroConfigTarget.mode}
										>
											{routeMeta.label}
										</span>
									)}
									{isThisPcMaster && (
										<span
											className="naia-b3-badge naia-b3-badge--ok"
											data-testid="master-this-pc-active-badge"
										>
											{t("masterBridgeSync.thisPcIsMaster")}
										</span>
									)}
									{canDiscoverAccount && (
										<button
											type="button"
											className="naia-b3-btn"
											data-testid="master-account-refresh-btn"
											data-track-id="web.master-bridge-sync.refresh-account-master"
											aria-busy={effectiveDiscoveryBusy}
											onClick={handleAccountRefresh}
										>
											{effectiveDiscoveryBusy
												? t("masterBridgeSync.syncing")
												: t("masterBridgeSync.refreshDevices")}
										</button>
									)}
								</div>
							</div>

							{effectiveDiscoveryHint && (
								<p
									className="naia-b3-helper"
									data-testid="master-account-discovery-hint"
									role={effectiveDiscoveryHintKind}
								>
									{effectiveDiscoveryHint}
								</p>
							)}

							{showPromoteThisPcCta && effectiveLocalBridgeId && (
								<div className="naia-b3-actions">
									<button
										type="button"
										className="naia-b3-btn naia-b3-btn--primary"
										data-testid="master-promote-this-pc-btn"
										data-track-id="web.master-bridge-sync.promote-this-pc"
										disabled={promotingBridgeId !== null}
										onClick={() =>
											void handlePromoteBridge(effectiveLocalBridgeId)
										}
									>
										{promotingBridgeId === effectiveLocalBridgeId
											? t("masterBridgeSync.promotingThisPc")
											: t("masterBridgeSync.promoteThisPc")}
									</button>
								</div>
							)}

							{promoteError && (
								<div
									className="naia-b3-alert naia-b3-alert--error"
									role="alert"
									data-testid="master-promote-error"
								>
									<span>{promoteError}</span>
								</div>
							)}

							{activeSnapshot.bridges.length === 0 ? (
								<p
									className="naia-b3-helper"
									data-testid="master-account-bridges-empty"
								>
									{t("masterBridgeSync.accountBridgesEmpty")}
								</p>
							) : (
								<ul
									className="naia-b3-device-list"
									data-testid="master-account-bridges-list"
								>
									{activeSnapshot.bridges.map((bridge) => {
										const isMaster =
											bridge.bridgeId === activeSnapshot.masterBridgeId ||
											bridge.role === "master";
										const isCurrentPc =
											!effectiveIsMobileNative &&
											effectiveLocalBridgeId === bridge.bridgeId;
										const displayName = formatBridgeDisplayName(
											bridge.deviceName,
											bridge.bridgeId,
											t("localBridge.unnamedBridgeDevice"),
										);
										const platformLabel = sanitizeDeviceDisplayText(
											bridge.platform,
											"unknown",
										);
										const isPromotingThisRow =
											promotingBridgeId === bridge.bridgeId;
										const showInlinePromoteBtn =
											canPromote &&
											!isMaster &&
											(!showPromoteThisPcCta || !thisPcBridge);

										return (
											<li
												key={bridge.bridgeId}
												className={`naia-b3-device-item ${isMaster ? "naia-b3-device-item--master" : ""}`}
												data-testid={`master-account-bridge-${bridge.bridgeId}`}
												data-bridge-role={isMaster ? "master" : "standby"}
												data-bridge-online={bridge.online ? "true" : "false"}
												data-pii-exclude="true"
											>
												<div
													className="naia-b3-device-info"
													data-pii-exclude="true"
												>
													<div className="naia-b3-bridge-name-row">
														<span
															className={`naia-b3-status-dot ${bridge.online ? "naia-b3-status-dot--online" : "naia-b3-status-dot--offline"}`}
															data-testid={`master-account-bridge-status-dot-${bridge.bridgeId}`}
															aria-label={
																bridge.online
																	? t("masterBridgeSync.statusOnline")
																	: t("masterBridgeSync.statusOffline")
															}
															title={
																bridge.online
																	? t("masterBridgeSync.statusOnline")
																	: t("masterBridgeSync.statusOffline")
															}
														/>
														<span
															className="naia-b3-device-name"
															data-pii-exclude="true"
														>
															{displayName}
														</span>
														{isCurrentPc && (
															<span
																className="naia-b3-badge naia-b3-badge--info"
																data-testid={`master-account-bridge-this-pc-${bridge.bridgeId}`}
															>
																{t("masterBridgeSync.thisPcTag")}
															</span>
														)}
													</div>
													<span className="naia-b3-device-sub">
														{platformLabel} ·{" "}
														{bridge.online
															? t("masterBridgeSync.statusOnline")
															: t("masterBridgeSync.statusOffline")}
														{bridge.lastSeenAt
															? ` · ${t("masterBridgeSync.lastSeen", {
																	time: formatLastSeen(bridge.lastSeenAt),
																})}`
															: ""}
													</span>
												</div>
												<div className="naia-b3-badge-row">
													<span
														className={`naia-b3-badge ${isMaster ? "naia-b3-badge--ok" : "naia-b3-badge--neutral"}`}
														data-testid={`master-account-bridge-role-${bridge.bridgeId}`}
														data-role={isMaster ? "master" : "standby"}
													>
														{isMaster
															? t("masterBridgeSync.roleMaster")
															: t("masterBridgeSync.roleStandby")}
													</span>
													{showInlinePromoteBtn && (
														<button
															type="button"
															className="naia-b3-btn"
															data-testid={`master-promote-bridge-${bridge.bridgeId}`}
															data-track-id="web.master-bridge-sync.promote-bridge"
															disabled={promotingBridgeId !== null}
															onClick={() =>
																void handlePromoteBridge(bridge.bridgeId)
															}
														>
															{isPromotingThisRow
																? t("masterBridgeSync.promotingThisPc")
																: t("masterBridgeSync.promoteBridge")}
														</button>
													)}
												</div>
											</li>
										);
									})}
								</ul>
							)}
						</>
					)}
				</div>
			)}

			<div className="naia-b3-meta-row">
				<span data-testid="master-sync-state-rev">
					{t("masterBridgeSync.stateRev", {
						rev: stateRev !== null ? stateRev : 0,
					})}
				</span>
				{lastSyncedAt && (
					<span data-testid="master-sync-last-updated">
						{formatLastSeen(lastSyncedAt)}
					</span>
				)}
			</div>

			{!paired ? (
				<p
					className="naia-b3-helper"
					data-testid="master-sync-unpaired-notice"
				>
					{t("masterBridgeSync.unpairedNotice")}
				</p>
			) : (
				<>
					<div className="naia-b3-actions">
						<button
							type="button"
							className="naia-b3-btn naia-b3-btn--primary"
							data-testid="master-sync-now-btn"
							data-track-id="web.master-bridge-sync.sync-now"
							disabled={syncBusy}
							onClick={() => void handleSyncNow()}
						>
							{syncBusy
								? t("masterBridgeSync.syncing")
								: t("masterBridgeSync.syncNow")}
						</button>
						<button
							type="button"
							className="naia-b3-btn"
							data-testid="master-sync-refresh-devices-btn"
							data-track-id="web.master-bridge-sync.refresh-devices"
							disabled={devicesBusy}
							onClick={() => void loadDevices()}
						>
							{t("masterBridgeSync.refreshDevices")}
						</button>
					</div>

					{errorMessage && (
						<div
							className="naia-b3-alert naia-b3-alert--error"
							role="alert"
							data-testid="master-sync-error"
						>
							<span>{errorMessage}</span>
						</div>
					)}

					<div className="naia-b3-field">
						<div className="naia-b3-title">
							{t("masterBridgeSync.devicesTitle")}
						</div>
						{visibleDevices.length === 0 ? (
							<p
								className="naia-b3-helper"
								data-testid="master-sync-devices-empty"
							>
								{visibleDevicesLoaded
									? t("masterBridgeSync.devicesEmpty")
									: t("masterBridgeSync.devicesEmpty")}
							</p>
						) : (
							<ul
								className="naia-b3-device-list"
								data-testid="master-sync-devices-list"
							>
								{visibleDevices.map((device) => {
									const displayName = formatSafeBridgeDisplayName(
										device.deviceName,
										device.tokenId,
										t("localBridge.unnamedBridgeDevice"),
									);
									const platformLabel = sanitizeDeviceDisplayText(
										device.platform,
										"unknown",
									);
									const isRevoking = revokingTokenId === device.tokenId;
									return (
										<li
											key={device.tokenId}
											className="naia-b3-device-item"
											data-testid={`master-sync-device-${device.tokenId}`}
											data-pii-exclude="true"
										>
											<div
												className="naia-b3-device-info"
												data-pii-exclude="true"
											>
												<span
													className="naia-b3-device-name"
													data-pii-exclude="true"
												>
													{displayName}
												</span>
												<span className="naia-b3-device-sub">
													{platformLabel} ·{" "}
													{t("masterBridgeSync.lastSeen", {
														time: formatLastSeen(device.lastSeenAt),
													})}
												</span>
											</div>
											{device.revoked ? (
												<span
													className="naia-b3-badge naia-b3-badge--neutral"
													data-testid={`master-sync-revoked-${device.tokenId}`}
												>
													{t("masterBridgeSync.revokedBadge")}
												</span>
											) : (
												<button
													type="button"
													className="naia-b3-btn naia-b3-btn--danger"
													data-testid={`master-sync-revoke-${device.tokenId}`}
													data-track-id="web.master-bridge-sync.revoke-device"
													disabled={isRevoking}
													onClick={() =>
														void handleRevokeDevice(device.tokenId)
													}
												>
													{isRevoking
														? t("masterBridgeSync.revoking")
														: t("masterBridgeSync.revoke")}
												</button>
											)}
										</li>
									);
								})}
							</ul>
						)}
					</div>
				</>
			)}

			{/* Wave 3 R2: Collapsible Advanced LAN/Tailscale Direct Option (hidden by default) */}
			<details
				className="naia-b3-advanced"
				data-testid="master-advanced-lan-details"
				open={advancedLanOpen}
			>
				<summary
					className="naia-b3-advanced-summary"
					data-testid="master-advanced-lan-toggle"
					data-track-id="web.master-bridge-sync.toggle-advanced-lan"
					onClick={(e) => {
						e.preventDefault();
						setAdvancedLanOpen((prev) => !prev);
					}}
				>
					{t("masterBridgeSync.advancedLanToggle")}
				</summary>
				{advancedLanOpen && (
					<div
						className="naia-b3-advanced-body"
						data-testid="master-advanced-lan-body"
					>
						<p className="naia-b3-helper">
							{effectiveIsMobileNative
								? t("masterBridgeSync.advancedLanMobileNote")
								: t("masterBridgeSync.advancedLanHint")}
						</p>
						<div className="naia-b3-field">
							<label htmlFor="master-advanced-lan-url-input">
								{t("masterBridgeSync.advancedLanUrlLabel")}
							</label>
							<input
								id="master-advanced-lan-url-input"
								type="url"
								className="naia-b3-control"
								data-testid="master-advanced-lan-url-input"
								value={lanUrlDraft}
								disabled={effectiveIsMobileNative}
								placeholder="https://my-pc.tailnet.ts.net"
								onChange={(e) => {
									setLanUrlDraft(e.target.value);
									setLanUrlError(null);
								}}
							/>
						</div>
						{lanUrlError && (
							<div
								className="naia-b3-alert naia-b3-alert--error"
								role="alert"
								data-testid="master-advanced-lan-error"
							>
								<span>{lanUrlError}</span>
							</div>
						)}
						{!effectiveIsMobileNative && (
							<div className="naia-b3-actions">
								<button
									type="button"
									className="naia-b3-btn"
									data-testid="master-advanced-lan-apply-btn"
									data-track-id="web.master-bridge-sync.apply-lan-url"
									onClick={handleApplyLanDirectUrl}
								>
									{t("masterBridgeSync.advancedLanApply")}
								</button>
								{appliedLanUrl && (
									<button
										type="button"
										className="naia-b3-btn"
										data-testid="master-advanced-lan-clear-btn"
										data-track-id="web.master-bridge-sync.clear-lan-url"
										onClick={handleClearLanDirectUrl}
									>
										{t("masterBridgeSync.advancedLanClear")}
									</button>
								)}
							</div>
						)}
					</div>
				)}
			</details>
		</section>
	);
}
