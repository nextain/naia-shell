import "./SettingsRedesign1219.css";
import { t as trUi } from "../lib/i18n";
import {
	useCallback,
	useEffect,
	useMemo,
	useRef,
	useState,
	useSyncExternalStore,
} from "react";
import {
	isLocalBridgeWebFsActive,
	subscribeLocalBridgeWebFs,
} from "../lib/web-runtime/web-fs";
import { getAdkPath } from "../lib/adk-store";
import { getStoreGatewayUrl } from "../lib/app-store-client";
import { NAIA_WEB_BASE_URL } from "../lib/config";
import { t } from "../lib/i18n";
import { getMobileBridgeTransportPolicy } from "../lib/mobile/capacitor-runtime";
import { naiaWebUrl } from "../lib/naia-instance-urls";
import {
	AccountMasterDiscoveryClient,
	AccountMasterDiscoveryError,
	type AccountMasterSnapshot,
	validateLanFastPathUrl,
} from "../lib/web-runtime/account-master-discovery";
import {
	getWebAuthKey,
	isWebAuthenticated,
} from "../lib/web-runtime/web-auth";
import {
	type LocalBridgeAdapter,
	type LocalBridgeAdapterInfo,
	type LocalBridgeConfig,
	type LocalBridgeHardwareInfo,
	type LocalBridgeHealth,
	type LocalBridgeModelOption,
	type LocalBridgeReasoningEffort,
	type ManagedLocalLlmCatalogItem,
	type ManagedLocalLlmCatalogResponse,
	type ManagedLocalLlmStatus,
	type ManagedLocalLlmTier,
	bindLocalBridgeAccount,
	cancelManagedLocalLlmDownload,
	clearLocalBridgeToken,
	connectToAccountBridge,
	consumeLocalBridgeHashDiscovery,
	deleteManagedLocalLlmModel,
	fetchLocalBridgeAdapters,
	fetchLocalBridgeHardware,
	fetchLocalBridgeModels,
	fetchManagedLocalLlmCatalog,
	fetchManagedLocalLlmStatus,
	formatSafeBridgeDisplayName,
	getLastLocalBridgeHealth,
	getLocalBridgeTargetKey,
	getLocalBridgeToken,
	getLocalBridgeTokenGeneration,
	getLocalBridgeTokenTargetKey,
	hasSavedLocalBridgeConfig,
	isRelayModeConfig,
	isRemoteWssRelayUrl,
	loadLocalBridgeConfig,
	migrateLocalBridgeTokenStorage,
	normalizeBaseUrl,
	normalizeLocalBridgeReasoningEffort,
	normalizeLoopbackEndpointInput,
	pairLocalBridge,
	probeLocalBridge,
	resetLocalBridgeRelayTransport,
	resolveAvailableLocalBridgeAdapter,
	revokeLocalBridge,
	saveLocalBridgeConfig,
	setLastLocalBridgeHealth,
	startManagedLocalLlm,
	stopManagedLocalLlm,
	subscribeLocalBridgeHealth,
} from "../lib/web-runtime/local-bridge-client";
import {
	activateLocalBridgeEngine,
	deactivateLocalBridgeEngine,
} from "../lib/web-runtime/local-bridge-lifecycle";
import {
	type LocalBridgeCapabilitiesSnapshot,
	probeLocalBridgeCapabilities,
} from "../lib/web-runtime/local-bridge-capabilities";
import {
	type DesktopBridgeIpcDeps,
	type DesktopSidecarSnapshot,
	autoStartAndPairDesktopBridge,
	getDesktopLocalBridgeConfig,
	getDesktopSidecarStatus,
	isDesktopBridgeIpcAvailable,
	setDesktopLocalBridgeConfig,
	stopDesktopSidecar,
} from "../lib/web-runtime/local-bridge-desktop-ipc";
import { syncAgentWorkerBridgeConfig } from "../lib/web-runtime/agent-bridge";
import {
	localizeBridgeError,
	sanitizeBridgeErrorDetails,
} from "../lib/web-runtime/local-bridge-error-i18n";
import { getWebChatEngine } from "../lib/web-runtime/web-engine-select";
import { scaledFontSize } from "../lib/ui-font-scale";
import {
	pullAndApplyMasterBrainRouting,
	pushMasterBrainRouting,
} from "../lib/web-runtime/master-bridge-sync";
import { MasterBridgeSyncPanel } from "./MasterBridgeSyncPanel";

export type LocalBridgeViewMode = "full" | "connection-only" | "brain-only";

export interface LocalBridgeSettingsSectionProps {
	fetchImpl?: typeof fetch;
	desktopIpc?: DesktopBridgeIpcDeps;
	embeddedInBrain?: boolean;
	viewMode?: LocalBridgeViewMode;
	onOpenConnectionSettings?: () => void;
	onBridgeActivated?: () => void;
	onBridgeDeactivated?: () => void;
	/** Optional injected AccountMasterDiscoveryClient (for DI/tests). */
	accountDiscoveryClient?: AccountMasterDiscoveryClient;
	/** Optional account auth token override (for DI/tests; never rendered or logged). */
	accountTokenOverride?: string | null;
	/** Optional account API base URL override (defaults to getStoreGatewayUrl()). */
	accountApiBaseUrlOverride?: string;
}

type LocalBridgeExecutionMode = "local" | "remote-ssh";
type LocalAiEngineAdapter = LocalBridgeAdapter;

export const MANUAL_BRIDGE_RUN_CMD = "npx -y @nextain/naia-bridge --allow-exec";
const MANUAL_BRIDGE_RUN_CMD_DEV =
	"npx -y @nextain/naia-bridge@dev --allow-exec --dev";

/**
 * Manual run command for the page the user is on: dev hosts (dev.naia.land,
 * its subdomains, localhost) get the `@dev` build with `--dev`, so a dev
 * bridge pairs with the dev app and keeps its state apart from production.
 */
export function getManualBridgeRunCmd(hostname?: string): string {
	const host = (
		hostname ??
		(typeof window !== "undefined" ? window.location?.hostname : "") ??
		""
	).toLowerCase();
	const isDevHost =
		host === "dev.naia.land" ||
		host.endsWith(".dev.naia.land") ||
		host === "localhost" ||
		host === "127.0.0.1";
	return isDevHost ? MANUAL_BRIDGE_RUN_CMD_DEV : MANUAL_BRIDGE_RUN_CMD;
}

function getExecutionModeOptions(): Array<{
	id: LocalBridgeExecutionMode;
	label: string;
}> {
	return [
		{ id: "local", label: t("localBridge.executionModeLocal") },
		{ id: "remote-ssh", label: t("localBridge.executionModeRemote") },
	];
}

function getDefaultAiEngineOptions(): Array<{ id: string; label: string }> {
	return [
		{ id: "agy", label: "Antigravity (agy)" },
		{ id: "claude", label: "Claude Code (claude)" },
		{ id: "codex", label: "Codex (codex)" },
		{ id: "grok", label: "Grok (grok)" },
		{ id: "muse", label: "Muse (muse)" },
		{ id: "opencode", label: "OpenCode (opencode)" },
		{ id: "local-openai", label: t("localBridge.localLlmEngine") },
	];
}

function getBuiltinEngineLabel(id: string): string | undefined {
	switch (id) {
		case "agy":
			return "Antigravity (agy)";
		case "claude":
			return "Claude Code (claude)";
		case "codex":
			return "Codex (codex)";
		case "grok":
			return "Grok (grok)";
		case "muse":
			return "Muse (muse)";
		case "opencode":
			return "OpenCode (opencode)";
		case "local-openai":
			return t("localBridge.localLlmEngine");
		default:
			return undefined;
	}
}

import {
	ADAPTER_MODEL_PLACEHOLDERS as MODEL_PLACEHOLDERS,
	ADAPTER_MODEL_PRESETS as MODEL_PRESETS,
} from "../lib/llm/model-defaults";

const CUSTOM_MODEL_SENTINEL = "__custom__";

export function formatAccountBridgeLabel(
	bridge: { bridgeId: string; deviceName?: string | null },
	unnamedLabel: string,
): string {
	return formatSafeBridgeDisplayName(
		bridge.deviceName,
		bridge.bridgeId,
		unnamedLabel,
	);
}

function isEquivalentCommittedBridgeTarget(
	candidate: LocalBridgeConfig,
	active: LocalBridgeConfig,
): boolean {
	const activeMode = active.transportMode === "relay" ? "relay" : "http";
	const candidateMode =
		candidate.transportMode === "relay" ? "relay" : "http";
	if (candidateMode !== activeMode) return false;
	if (candidateMode === "relay") {
		return (
			isRelayModeConfig(candidate) &&
			isRelayModeConfig(active) &&
			getLocalBridgeTargetKey(candidate) === getLocalBridgeTargetKey(active)
		);
	}
	return (
		getLocalBridgeTargetKey(candidate) === getLocalBridgeTargetKey(active)
	);
}

export function LocalBridgeSettingsSection({
	fetchImpl,
	desktopIpc,
	embeddedInBrain = false,
	viewMode = "full",
	onOpenConnectionSettings,
	onBridgeActivated,
	onBridgeDeactivated,
	accountDiscoveryClient,
	accountTokenOverride,
	accountApiBaseUrlOverride,
}: LocalBridgeSettingsSectionProps) {
	const showBrainEngineSteps = viewMode !== "connection-only";
	const desktopAvailable = isDesktopBridgeIpcAvailable(desktopIpc);
	const requireRemoteRelay = getMobileBridgeTransportPolicy().requireRemoteRelay;
	const [config, setConfig] = useState<LocalBridgeConfig>(() =>
		loadLocalBridgeConfig(),
	);
	const [pendingDiscoveryDraft, setPendingDiscoveryDraft] =
		useState<LocalBridgeConfig | null>(null);
	const pendingDiscoveryDraftRef = useRef<LocalBridgeConfig | null>(null);
	const [draftProbeHealth, setDraftProbeHealth] =
		useState<LocalBridgeHealth | null>(null);
	const discoveryPairCodeRef = useRef<string | null>(null);
	const lastCommittedEndpointRef = useRef<string>(
		normalizeLoopbackEndpointInput(loadLocalBridgeConfig().endpoint) ?? "",
	);
	const [customModelMode, setCustomModelMode] = useState<boolean>(() => {
		const initial = loadLocalBridgeConfig();
		const adapterKey = (
			initial.adapter === "ssh" ? "agy" : initial.adapter
		) as LocalAiEngineAdapter;
		const presets = MODEL_PRESETS[adapterKey] ?? [];
		const currentModel = (initial.model ?? "").trim();
		return (
			currentModel.length > 0 &&
			!presets.some((item) => item.value === currentModel)
		);
	});
	const [liveModels, setLiveModels] = useState<LocalBridgeModelOption[]>([]);
	const [liveModelsSource, setLiveModelsSource] = useState<
		"live" | "empty" | "loading"
	>("empty");
	const [modelsFetchTick, setModelsFetchTick] = useState(0);
	const [managedSupported, setManagedSupported] = useState(false);
	const [managedCatalog, setManagedCatalog] =
		useState<ManagedLocalLlmCatalogResponse | null>(null);
	const [managedStatus, setManagedStatus] =
		useState<ManagedLocalLlmStatus | null>(null);
	const [managedBusy, setManagedBusy] = useState(false);
	const [managedStopping, setManagedStopping] = useState(false);
	const [managedDeletingModelId, setManagedDeletingModelId] = useState<
		string | null
	>(null);
	const [selectedTierFilter, setSelectedTierFilter] = useState<
		ManagedLocalLlmTier | "recommended"
	>("recommended");
	const [brainSubMode, setBrainSubMode] = useState<"managed" | "cli">(
		"managed",
	);
	const managedStartInitiatedRef = useRef(false);
	const prevManagedPhaseRef = useRef<string | null>(null);
	const isUnmountedRef = useRef(false);
	const refreshSeqRef = useRef(0);
	const probeSeqRef = useRef(0);
	const probeBusySeqRef = useRef<number | null>(null);
	const probeAbortRef = useRef<AbortController | null>(null);
	const stopRefreshTimerRef = useRef<ReturnType<typeof setTimeout> | null>(
		null,
	);
	const [dynamicAdapters, setDynamicAdapters] = useState<
		LocalBridgeAdapterInfo[]
	>([]);
	const [pairCode, setPairCode] = useState("");
	const bridgeActive = useSyncExternalStore(
		subscribeLocalBridgeWebFs,
		isLocalBridgeWebFsActive,
		isLocalBridgeWebFsActive,
	);
	const targetKey = getLocalBridgeTargetKey(config);
	const [paired, setPaired] = useState<boolean>(() =>
		Boolean(getLocalBridgeToken(getLocalBridgeTargetKey(config))),
	);
	const showConnectionSteps = viewMode !== "brain-only" || !paired;
	const [enabled, setEnabled] = useState<boolean>(
		() => getWebChatEngine() === "local-bridge",
	);
	const [health, setHealth] = useState<LocalBridgeHealth | null>(() =>
		getLastLocalBridgeHealth(targetKey),
	);
	const [authReadyTargetKey, setAuthReadyTargetKey] = useState<string | null>(
		null,
	);
	const justPairedTargetRef = useRef<string | null>(null);
	const [pairAuthCheckTick, setPairAuthCheckTick] = useState(0);
	const pairingGenRef = useRef<number>(0);
	const targetChangeSeqRef = useRef<number>(0);
	const manualTargetChangeSeqRef = useRef<number>(0);
	const managedOpSeqRef = useRef<number>(0);
	const pendingPairSuccessRef = useRef<{
		targetKey: string;
		pairingGen: number;
		message: string;
	} | null>(null);
	const [hardware, setHardware] = useState<LocalBridgeHardwareInfo | null>(null);
	const [capabilities, setCapabilities] =
		useState<LocalBridgeCapabilitiesSnapshot | null>(null);
	const [statusMessage, setStatusMessage] = useState<string | null>(null);
	const [busy, setBusy] = useState(false);
	const [desktopSnapshot, setDesktopSnapshot] =
		useState<DesktopSidecarSnapshot | null>(null);
	const [desktopWorkspaceAllow, setDesktopWorkspaceAllow] = useState("");
	const [desktopAllowExec, setDesktopAllowExec] = useState(false);
	const [desktopAllowBrowser, setDesktopAllowBrowser] = useState(false);
	const [externalLoopbackRequired, setExternalLoopbackRequired] =
		useState(false);
	const [lastLocalAdapter, setLastLocalAdapter] =
		useState<LocalAiEngineAdapter>(() =>
			config.adapter === "ssh" ? "agy" : config.adapter,
		);
	const [copiedManual, setCopiedManual] = useState(false);
	const [manualOpen, setManualOpen] = useState(false);
	const [advancedConnectionOpen, setAdvancedConnectionOpen] = useState(false);
	const [endpointAdvancedOpen, setEndpointAdvancedOpen] = useState(false);
	const [adapterAutoSwitchNotice, setAdapterAutoSwitchNotice] = useState<
		string | null
	>(null);
	// The market-share order may replace the adapter only while it still is the
	// built-in default: nothing was saved when this section mounted and the
	// user has not picked an adapter here. Captured during the first render,
	// before the mount effects below can write the config.
	const adapterIsUntouchedDefaultRef = useRef<boolean | null>(null);
	if (adapterIsUntouchedDefaultRef.current === null) {
		adapterIsUntouchedDefaultRef.current = !hasSavedLocalBridgeConfig();
	}
	const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
	const userPinnedDirectUrlRef = useRef(false);
	const resolvedAccountMasterRef = useRef<{
		bridgeId: string;
		relayUrl: string;
		masterEpoch: number;
		deviceName?: string;
	} | null>(null);
	const configRef = useRef(config);
	configRef.current = config;
	const pairedRef = useRef(paired);
	pairedRef.current = paired;
	const enabledRef = useRef(enabled);
	enabledRef.current = enabled;

	const [authTick, setAuthTick] = useState(0);
	useEffect(() => {
		if (accountTokenOverride !== undefined) return;
		const onAuthChanged = () => setAuthTick((n) => n + 1);
		window.addEventListener("naia-web-auth-changed", onAuthChanged);
		return () => {
			window.removeEventListener("naia-web-auth-changed", onAuthChanged);
		};
	}, [accountTokenOverride]);

	const effectiveAccountToken = useMemo<string | null>(() => {
		void authTick;
		if (accountTokenOverride !== undefined) {
			return accountTokenOverride?.trim() || null;
		}
		return isWebAuthenticated() ? (getWebAuthKey() ?? null) : null;
	}, [accountTokenOverride, authTick]);

	const effectiveAccountApiBaseUrl = useMemo<string>(() => {
		const override = accountApiBaseUrlOverride?.trim();
		return override || getStoreGatewayUrl();
	}, [accountApiBaseUrlOverride]);

	const discoveryClient = useMemo<AccountMasterDiscoveryClient | undefined>(() => {
		if (accountDiscoveryClient) return accountDiscoveryClient;
		if (!effectiveAccountToken) return undefined;
		const boundFetch: typeof fetch = fetchImpl
			? (input, init) => fetchImpl(input, init)
			: (input, init) => globalThis.fetch(input, init);
		return new AccountMasterDiscoveryClient({
			fetchImpl: boundFetch,
			defaultBaseUrl: effectiveAccountApiBaseUrl,
		});
	}, [
		accountDiscoveryClient,
		effectiveAccountToken,
		fetchImpl,
		effectiveAccountApiBaseUrl,
	]);

	const [accountSnapshot, setAccountSnapshot] =
		useState<AccountMasterSnapshot | null>(null);
	const [selectedAccountBridgeId, setSelectedAccountBridgeId] =
		useState<string>("");
	const [accountBridgeLoading, setAccountBridgeLoading] = useState(false);
	const [accountBridgeBusy, setAccountBridgeBusy] = useState(false);
	const [accountBridgeError, setAccountBridgeError] = useState<string | null>(
		null,
	);
	const [accountDiscoveryHint, setAccountDiscoveryHint] = useState<
		string | null
	>(null);
	const [accountDiscoveryHintKind, setAccountDiscoveryHintKind] = useState<
		"alert" | "status"
	>("status");
	const accountDiscoverySeqRef = useRef(0);
	const lastNotFoundClearSeqRef = useRef(0);
	const accountDiscoveryAbortRef = useRef<AbortController | null>(null);
	const activePromotionPromiseRef = useRef<Promise<void> | null>(null);
	const activePromotionAbortRef = useRef<AbortController | null>(null);
	const latestPromotionIntentRef = useRef<number>(0);
	const pendingQueuedPromotionRef = useRef<{
		intentId: number;
		bridgeId: string;
		source: "master-panel" | "quick-connect";
		startEpoch: number;
		signal?: AbortSignal;
		resolve: (value: AccountMasterSnapshot | null) => void;
		reject: (err: unknown) => void;
		cleanupSignalListener?: () => void;
	} | null>(null);
	const quickConnectAbortRef = useRef<AbortController | null>(null);
	const quickConnectInFlightBridgeIdRef = useRef<string | null>(null);
	const quickConnectTargetRef = useRef<{
		bridgeId: string;
		relayUrl: string;
		targetEpoch: number;
	} | null>(null);
	const manualPairAbortRef = useRef<AbortController | null>(null);
	const desktopPairAbortRef = useRef<AbortController | null>(null);
	const accountBindAbortRef = useRef<AbortController | null>(null);
	const accountSnapshotRef = useRef<AccountMasterSnapshot | null>(null);
	const highestAcceptedMasterEpochRef = useRef<number>(-1);
	const lastCommittedPromotionSnapRef = useRef<{
		snapshot: AccountMasterSnapshot;
		startClearSeq: number;
		accountEpoch: number;
	} | null>(null);
	const accountEpochRef = useRef(0);
	const effectiveAccountTokenRef = useRef(effectiveAccountToken);
	effectiveAccountTokenRef.current = effectiveAccountToken;
	const prevAccountTokenForInvalidationRef = useRef<string | null>(
		effectiveAccountToken,
	);
	const prevAccountContextRef = useRef({
		client: discoveryClient,
		token: effectiveAccountToken,
		baseUrl: effectiveAccountApiBaseUrl,
	});
	if (
		prevAccountContextRef.current.client !== discoveryClient ||
		prevAccountContextRef.current.token !== effectiveAccountToken ||
		prevAccountContextRef.current.baseUrl !== effectiveAccountApiBaseUrl
	) {
		prevAccountContextRef.current = {
			client: discoveryClient,
			token: effectiveAccountToken,
			baseUrl: effectiveAccountApiBaseUrl,
		};
		accountEpochRef.current += 1;
	}

	const abortPendingAccountBind = useCallback(() => {
		accountBindAbortRef.current?.abort();
	}, []);

	const abortPendingDiscovery = useCallback(() => {
		if (accountDiscoveryAbortRef.current) {
			accountDiscoveryAbortRef.current.abort();
			accountDiscoveryAbortRef.current = null;
			if (!isUnmountedRef.current) {
				setAccountBridgeLoading(false);
			}
		}
	}, []);

	const clearPendingQueuedPromotion = useCallback(() => {
		const pending = pendingQueuedPromotionRef.current;
		if (!pending) return;
		pendingQueuedPromotionRef.current = null;
		pending.cleanupSignalListener?.();
		pending.resolve(null);
	}, []);

	const cancelPendingProbe = useCallback(() => {
		probeAbortRef.current?.abort();
		probeAbortRef.current = null;
		probeSeqRef.current += 1;
		if (probeBusySeqRef.current !== null) {
			probeBusySeqRef.current = null;
			if (!isUnmountedRef.current) {
				setBusy(false);
			}
		}
	}, []);

	const clearPendingDiscoveryDraft = useCallback(
		(opts?: { clearDiscoveryPairCode?: boolean }) => {
			cancelPendingProbe();
			pendingDiscoveryDraftRef.current = null;
			setPendingDiscoveryDraft(null);
			setDraftProbeHealth(null);
			if (
				opts?.clearDiscoveryPairCode &&
				discoveryPairCodeRef.current !== null
			) {
				const discoveryCode = discoveryPairCodeRef.current;
				discoveryPairCodeRef.current = null;
				setPairCode((prev) => (prev === discoveryCode ? "" : prev));
			}
		},
		[cancelPendingProbe],
	);

	const invalidatePendingManagedOps = useCallback(() => {
		managedOpSeqRef.current += 1;
		managedStartInitiatedRef.current = false;
		if (stopRefreshTimerRef.current !== null) {
			clearTimeout(stopRefreshTimerRef.current);
			stopRefreshTimerRef.current = null;
		}
		prevManagedPhaseRef.current = null;
		if (!isUnmountedRef.current) {
			setManagedBusy(false);
			setManagedStopping(false);
			setManagedDeletingModelId(null);
			setManagedStatus(null);
		}
	}, []);

	const invalidateLocalBridgeSession = useCallback(
		(opts?: { errorHealth?: LocalBridgeHealth | null; targetKey?: string }) => {
			cancelPendingProbe();
			invalidatePendingManagedOps();
			clearPendingDiscoveryDraft({ clearDiscoveryPairCode: true });
			pairingGenRef.current += 1;
			pendingPairSuccessRef.current = null;
			clearLocalBridgeToken();
			resetLocalBridgeRelayTransport();
			if (opts?.errorHealth) {
				setLastLocalBridgeHealth(opts.errorHealth, opts.targetKey);
			} else {
				setLastLocalBridgeHealth(null);
			}
			setStatusMessage(null);
			setPaired(false);
			setEnabled(false);
			setAuthReadyTargetKey(null);
			setHealth(opts?.errorHealth ?? null);
			setHardware(null);
			setCapabilities(null);
			setDynamicAdapters([]);
			setLiveModels([]);
			setManagedCatalog(null);
			setManagedStatus(null);
			deactivateLocalBridgeEngine();
		},
		[cancelPendingProbe, invalidatePendingManagedOps, clearPendingDiscoveryDraft],
	);

	const abortPendingQuickConnect = useCallback(() => {
		quickConnectAbortRef.current?.abort();
		quickConnectAbortRef.current = null;
		quickConnectTargetRef.current = null;
		quickConnectInFlightBridgeIdRef.current = null;
		if (!isUnmountedRef.current) {
			setAccountBridgeBusy(false);
		}
	}, []);

	const handleAccountDiscoveryCleared = useCallback(() => {
		if (isUnmountedRef.current) return;
		abortPendingDiscovery();
		accountDiscoverySeqRef.current += 1;
		lastNotFoundClearSeqRef.current += 1;
		accountSnapshotRef.current = null;
		resolvedAccountMasterRef.current = null;
		abortPendingQuickConnect();
		setAccountSnapshot(null);
		setSelectedAccountBridgeId("");
		setAccountBridgeLoading(false);
		setAccountDiscoveryHintKind("status");
		setAccountDiscoveryHint(t("masterBridgeSync.accountBridgesEmpty"));
	}, [abortPendingDiscovery, abortPendingQuickConnect]);

	const acceptAccountSnapshot = useCallback(
		(
			snap: AccountMasterSnapshot,
			options: {
				expectedEpoch: number;
				requestSeq?: number;
				source?: "discovery" | "promotion";
				startDiscoverySeq?: number;
				startClearSeq?: number;
				minMasterEpoch?: number;
				preserveError?: boolean;
			},
		): boolean => {
			if (
				isUnmountedRef.current ||
				accountEpochRef.current !== options.expectedEpoch ||
				!effectiveAccountTokenRef.current
			) {
				return false;
			}
			const source = options.source ?? "discovery";
			if (source === "promotion") {
				if (
					options.startClearSeq !== undefined &&
					lastNotFoundClearSeqRef.current > options.startClearSeq
				) {
					return false;
				}
				if (snap.masterEpoch < highestAcceptedMasterEpochRef.current) {
					return false;
				}
				if (
					options.startDiscoverySeq !== undefined &&
					accountDiscoverySeqRef.current > options.startDiscoverySeq &&
					snap.masterEpoch <= highestAcceptedMasterEpochRef.current
				) {
					return false;
				}
			} else {
				if (
					options.requestSeq !== undefined &&
					options.requestSeq < accountDiscoverySeqRef.current
				) {
					return false;
				}
				if (snap.masterEpoch < highestAcceptedMasterEpochRef.current) {
					return false;
				}
			}
			const currentSnap = accountSnapshotRef.current;
			if (currentSnap !== null && snap.masterEpoch < currentSnap.masterEpoch) {
				return false;
			}
			if (
				options.minMasterEpoch !== undefined &&
				snap.masterEpoch < options.minMasterEpoch
			) {
				return false;
			}
			highestAcceptedMasterEpochRef.current = Math.max(
				highestAcceptedMasterEpochRef.current,
				snap.masterEpoch,
			);
			if (
				lastCommittedPromotionSnapRef.current &&
				snap.masterEpoch >=
					lastCommittedPromotionSnapRef.current.snapshot.masterEpoch
			) {
				lastCommittedPromotionSnapRef.current = null;
			}
			const masterBridgeId = snap.masterBridgeId?.trim() ?? "";
			const relayUrl = snap.relayUrl?.trim() ?? "";
			if (masterBridgeId && relayUrl) {
				const masterBridge = snap.bridges.find(
					(b) => b.bridgeId === masterBridgeId,
				);
				const deviceName = masterBridge
					? formatAccountBridgeLabel(
							masterBridge,
							t("localBridge.unnamedBridgeDevice"),
						)
					: undefined;
				resolvedAccountMasterRef.current = {
					bridgeId: masterBridgeId,
					relayUrl,
					masterEpoch: snap.masterEpoch,
					...(deviceName ? { deviceName } : {}),
				};
			} else {
				resolvedAccountMasterRef.current = null;
			}
			abortPendingDiscovery();
			accountDiscoverySeqRef.current += 1;
			accountSnapshotRef.current = snap;

			const pendingTarget = quickConnectTargetRef.current;
			if (
				pendingTarget !== null &&
				(masterBridgeId !== pendingTarget.bridgeId ||
					relayUrl !== pendingTarget.relayUrl ||
					snap.masterEpoch !== pendingTarget.targetEpoch ||
					!snap.bridges.some((b) => b.bridgeId === pendingTarget.bridgeId))
			) {
				abortPendingQuickConnect();
			}

			setAccountSnapshot(snap);
			setAccountBridgeLoading(false);
			if (!options.preserveError) {
				setAccountBridgeError(null);
			}
			setAccountDiscoveryHint(null);
			setSelectedAccountBridgeId((prev) => {
				if (prev && snap.bridges.some((b) => b.bridgeId === prev)) {
					return prev;
				}
				return (
					snap.masterBridgeId ??
					snap.bridges.find((b) => b.online)?.bridgeId ??
					snap.bridges[0]?.bridgeId ??
					""
				);
			});
			return true;
		},
		[abortPendingDiscovery, abortPendingQuickConnect],
	);

	const getAccountDiscoveryGeneration = useCallback(
		() => accountDiscoverySeqRef.current,
		[],
	);

	const handleAccountDiscoverySuccess = useCallback(
		(snap: AccountMasterSnapshot, requestSeq?: number): boolean =>
			acceptAccountSnapshot(snap, {
				expectedEpoch: accountEpochRef.current,
				source: "discovery",
				...(requestSeq !== undefined ? { requestSeq } : {}),
			}),
		[acceptAccountSnapshot],
	);

	const refreshAccountBridges = useCallback(async () => {
		if (!discoveryClient || !effectiveAccountToken) {
			abortPendingDiscovery();
			accountDiscoverySeqRef.current += 1;
			accountSnapshotRef.current = null;
			setAccountSnapshot(null);
			setSelectedAccountBridgeId("");
			setAccountBridgeError(null);
			setAccountDiscoveryHint(null);
			setAccountBridgeLoading(false);
			return;
		}
		const startEpoch = accountEpochRef.current;
		accountDiscoveryAbortRef.current?.abort();
		const controller = new AbortController();
		accountDiscoveryAbortRef.current = controller;
		const reqSeq = ++accountDiscoverySeqRef.current;

		setAccountBridgeLoading(true);
		setAccountBridgeError(null);
		setAccountDiscoveryHint(null);
		try {
			const snap = await discoveryClient.fetchAccountMaster({
				accountToken: effectiveAccountToken,
				baseUrl: effectiveAccountApiBaseUrl,
				signal: controller.signal,
			});
			if (
				isUnmountedRef.current ||
				controller.signal.aborted ||
				accountEpochRef.current !== startEpoch ||
				reqSeq !== accountDiscoverySeqRef.current
			) {
				return;
			}
			acceptAccountSnapshot(snap, {
				expectedEpoch: startEpoch,
				source: "discovery",
				requestSeq: reqSeq,
			});
		} catch (err) {
			if (
				isUnmountedRef.current ||
				controller.signal.aborted ||
				accountEpochRef.current !== startEpoch ||
				reqSeq !== accountDiscoverySeqRef.current
			) {
				return;
			}
			const isNotFound =
				err instanceof AccountMasterDiscoveryError &&
				err.code === "not_found";
			accountSnapshotRef.current = null;
			if (isNotFound) {
				lastNotFoundClearSeqRef.current += 1;
				resolvedAccountMasterRef.current = null;
			}
			abortPendingQuickConnect();
			setAccountSnapshot(null);
			setSelectedAccountBridgeId("");
			setAccountDiscoveryHintKind(isNotFound ? "status" : "alert");
			setAccountDiscoveryHint(
				isNotFound
					? t("masterBridgeSync.accountBridgesEmpty")
					: t("masterBridgeSync.syncFailed"),
			);
		} finally {
			if (accountDiscoveryAbortRef.current === controller) {
				accountDiscoveryAbortRef.current = null;
			}
			if (
				!isUnmountedRef.current &&
				!controller.signal.aborted &&
				accountEpochRef.current === startEpoch &&
				reqSeq === accountDiscoverySeqRef.current
			) {
				setAccountBridgeLoading(false);
			}
		}
	}, [
		discoveryClient,
		effectiveAccountToken,
		effectiveAccountApiBaseUrl,
		abortPendingDiscovery,
		acceptAccountSnapshot,
		abortPendingQuickConnect,
	]);

	const promoteAccountBridge = useCallback(
		(
			targetBridgeId: string,
			options: {
				signal?: AbortSignal;
				source: "master-panel" | "quick-connect";
			},
		): Promise<AccountMasterSnapshot | null> => {
			if (!discoveryClient || !effectiveAccountToken) {
				return Promise.resolve(null);
			}
			const trimmedId = targetBridgeId.trim();
			if (!trimmedId || options.signal?.aborted) {
				return Promise.resolve(null);
			}

			const startEpoch = accountEpochRef.current;
			const intentId = ++latestPromotionIntentRef.current;
			if (options.source === "master-panel") {
				abortPendingQuickConnect();
			}
			abortPendingDiscovery();

			return new Promise<AccountMasterSnapshot | null>((resolve, reject) => {
				const runOnWire = (entry: {
					intentId: number;
					bridgeId: string;
					source: "master-panel" | "quick-connect";
					startEpoch: number;
					signal?: AbortSignal;
					resolve: (value: AccountMasterSnapshot | null) => void;
					reject: (err: unknown) => void;
					cleanupSignalListener?: () => void;
				}) => {
					entry.cleanupSignalListener?.();
					entry.cleanupSignalListener = undefined;

					if (
						isUnmountedRef.current ||
						accountEpochRef.current !== entry.startEpoch ||
						latestPromotionIntentRef.current !== entry.intentId ||
						entry.signal?.aborted ||
						!effectiveAccountTokenRef.current
					) {
						entry.resolve(null);
						const nextQueued = pendingQueuedPromotionRef.current;
						if (nextQueued) {
							pendingQueuedPromotionRef.current = null;
							runOnWire(nextQueued);
						}
						return;
					}

					const promoteController = new AbortController();
					activePromotionAbortRef.current = promoteController;

					const onExternalAbort = () => {
						// Only abort the in-flight HTTP POST when this promotion is NOT
						// simply superseded by a newer same-account promotion (e.g. logout,
						// account switch, unmount, or explicit external cancellation).
						if (latestPromotionIntentRef.current === entry.intentId) {
							promoteController.abort();
						}
					};
					if (entry.signal) {
						if (entry.signal.aborted) {
							if (latestPromotionIntentRef.current === entry.intentId) {
								promoteController.abort();
							}
						} else {
							entry.signal.addEventListener("abort", onExternalAbort, {
								once: true,
							});
						}
					}

					const startClearSeq = lastNotFoundClearSeqRef.current;
					const startDiscoverySeq = accountDiscoverySeqRef.current;
					const tokenForCall = effectiveAccountTokenRef.current;

					let wireTask: Promise<void> | null = null;
					wireTask = (async () => {
						try {
							const updated = await discoveryClient.promotePcAsMaster({
								accountToken: tokenForCall,
								baseUrl: effectiveAccountApiBaseUrl,
								bridgeId: entry.bridgeId,
								signal: promoteController.signal,
							});
							if (
								isUnmountedRef.current ||
								accountEpochRef.current !== entry.startEpoch ||
								promoteController.signal.aborted
							) {
								entry.resolve(null);
								return;
							}
							if (latestPromotionIntentRef.current !== entry.intentId) {
								if (
									lastNotFoundClearSeqRef.current === startClearSeq &&
									(!lastCommittedPromotionSnapRef.current ||
										updated.masterEpoch >=
											lastCommittedPromotionSnapRef.current.snapshot
												.masterEpoch)
								) {
									lastCommittedPromotionSnapRef.current = {
										snapshot: updated,
										startClearSeq,
										accountEpoch: entry.startEpoch,
									};
								}
								entry.resolve(null);
								return;
							}
							const accepted = acceptAccountSnapshot(updated, {
								expectedEpoch: entry.startEpoch,
								source: "promotion",
								startDiscoverySeq,
								startClearSeq,
							});
							if (
								!accepted &&
								entry.source === "quick-connect" &&
								lastNotFoundClearSeqRef.current === startClearSeq
							) {
								const currentSnap = accountSnapshotRef.current;
								if (
									currentSnap !== null &&
									currentSnap.masterBridgeId?.trim() ===
										updated.masterBridgeId?.trim() &&
									currentSnap.relayUrl?.trim() ===
										updated.relayUrl?.trim() &&
									currentSnap.masterEpoch === updated.masterEpoch &&
									currentSnap.bridges.some(
										(b) => b.bridgeId === entry.bridgeId,
									)
								) {
									entry.resolve(currentSnap);
									return;
								}
							}
							entry.resolve(accepted ? updated : null);
						} catch (err) {
							if (
								isUnmountedRef.current ||
								accountEpochRef.current !== entry.startEpoch ||
								promoteController.signal.aborted ||
								latestPromotionIntentRef.current !== entry.intentId
							) {
								entry.resolve(null);
								return;
							}
							const committed = lastCommittedPromotionSnapRef.current;
							entry.reject(err);
							if (
								pendingQueuedPromotionRef.current === null &&
								committed &&
								committed.accountEpoch === entry.startEpoch &&
								lastNotFoundClearSeqRef.current === committed.startClearSeq
							) {
								lastCommittedPromotionSnapRef.current = null;
								queueMicrotask(() => {
									if (
										!isUnmountedRef.current &&
										accountEpochRef.current === entry.startEpoch &&
										lastNotFoundClearSeqRef.current === committed.startClearSeq
									) {
										acceptAccountSnapshot(committed.snapshot, {
											expectedEpoch: entry.startEpoch,
											source: "promotion",
											startClearSeq: committed.startClearSeq,
											preserveError: true,
										});
									}
								});
							}
						} finally {
							entry.signal?.removeEventListener("abort", onExternalAbort);
							if (activePromotionAbortRef.current === promoteController) {
								activePromotionAbortRef.current = null;
							}
							if (activePromotionPromiseRef.current === wireTask) {
								activePromotionPromiseRef.current = null;
							}
							const nextQueued = pendingQueuedPromotionRef.current;
							if (nextQueued) {
								pendingQueuedPromotionRef.current = null;
								runOnWire(nextQueued);
							} else {
								const committed = lastCommittedPromotionSnapRef.current;
								if (
									!isUnmountedRef.current &&
									committed &&
									committed.accountEpoch === entry.startEpoch &&
									accountEpochRef.current === entry.startEpoch &&
									lastNotFoundClearSeqRef.current === committed.startClearSeq
								) {
									lastCommittedPromotionSnapRef.current = null;
									acceptAccountSnapshot(committed.snapshot, {
										expectedEpoch: entry.startEpoch,
										source: "promotion",
										startClearSeq: committed.startClearSeq,
										preserveError: true,
									});
								}
							}
						}
					})();

					activePromotionPromiseRef.current = wireTask;
				};

				const entry: {
					intentId: number;
					bridgeId: string;
					source: "master-panel" | "quick-connect";
					startEpoch: number;
					signal?: AbortSignal;
					resolve: (value: AccountMasterSnapshot | null) => void;
					reject: (err: unknown) => void;
					cleanupSignalListener?: () => void;
				} = {
					intentId,
					bridgeId: trimmedId,
					source: options.source,
					startEpoch,
					signal: options.signal,
					resolve,
					reject,
				};

				if (activePromotionPromiseRef.current !== null) {
					clearPendingQueuedPromotion();
					if (options.signal) {
						const onQueuedAbort = () => {
							if (pendingQueuedPromotionRef.current === entry) {
								pendingQueuedPromotionRef.current = null;
								entry.cleanupSignalListener = undefined;
								entry.resolve(null);
							}
						};
						options.signal.addEventListener("abort", onQueuedAbort, {
							once: true,
						});
						entry.cleanupSignalListener = () => {
							options.signal?.removeEventListener("abort", onQueuedAbort);
						};
					}
					pendingQueuedPromotionRef.current = entry;
					return;
				}

				runOnWire(entry);
			});
		},
		[
			discoveryClient,
			effectiveAccountToken,
			effectiveAccountApiBaseUrl,
			abortPendingDiscovery,
			abortPendingQuickConnect,
			acceptAccountSnapshot,
			clearPendingQueuedPromotion,
		],
	);

	const handleMasterPanelPromote = useCallback(
		async (
			bridgeId: string,
			options?: { signal?: AbortSignal },
		): Promise<AccountMasterSnapshot | null> => {
			await promoteAccountBridge(bridgeId, {
				signal: options?.signal,
				source: "master-panel",
			});
			return null;
		},
		[promoteAccountBridge],
	);

	useEffect(() => {
		const prevToken = prevAccountTokenForInvalidationRef.current;
		prevAccountTokenForInvalidationRef.current = effectiveAccountToken;
		cancelPendingProbe();
		latestPromotionIntentRef.current += 1;
		clearPendingQueuedPromotion();
		activePromotionAbortRef.current?.abort();
		activePromotionAbortRef.current = null;
		abortPendingDiscovery();
		quickConnectAbortRef.current?.abort();
		quickConnectAbortRef.current = null;
		quickConnectTargetRef.current = null;
		quickConnectInFlightBridgeIdRef.current = null;
		manualPairAbortRef.current?.abort();
		manualPairAbortRef.current = null;
		desktopPairAbortRef.current?.abort();
		desktopPairAbortRef.current = null;
		abortPendingAccountBind();
		invalidatePendingManagedOps();
		accountDiscoverySeqRef.current += 1;
		lastNotFoundClearSeqRef.current += 1;
		targetChangeSeqRef.current += 1;
		pairingGenRef.current += 1;
		pendingPairSuccessRef.current = null;
		lastCommittedPromotionSnapRef.current = null;
		accountSnapshotRef.current = null;
		highestAcceptedMasterEpochRef.current = -1;
		resolvedAccountMasterRef.current = null;
		if (
			prevToken !== null &&
			prevToken !== effectiveAccountToken &&
			configRef.current.transportMode === "relay"
		) {
			invalidateLocalBridgeSession();
		} else if (
			prevToken !== null &&
			prevToken !== effectiveAccountToken &&
			configRef.current.transportMode !== "relay" &&
			pairedRef.current
		) {
			clearPendingDiscoveryDraft({ clearDiscoveryPairCode: true });
			setAuthReadyTargetKey(null);
			setPairAuthCheckTick((n) => n + 1);
		} else if (prevToken !== null && prevToken !== effectiveAccountToken) {
			clearPendingDiscoveryDraft({ clearDiscoveryPairCode: true });
		} else if (accountEpochRef.current > 0) {
			clearPendingDiscoveryDraft({ clearDiscoveryPairCode: true });
			if (pairedRef.current) {
				setPairAuthCheckTick((n) => n + 1);
			}
		}
		setAccountSnapshot(null);
		setSelectedAccountBridgeId("");
		setAccountBridgeError(null);
		setAccountBridgeBusy(false);
		setBusy(false);
		setAccountDiscoveryHint(null);
		setAccountDiscoveryHintKind("status");
		if (!discoveryClient || !effectiveAccountToken) {
			setAccountBridgeLoading(false);
			return;
		}
		void refreshAccountBridges();
		return () => {
			cancelPendingProbe();
			latestPromotionIntentRef.current += 1;
			clearPendingQueuedPromotion();
			activePromotionAbortRef.current?.abort();
			activePromotionAbortRef.current = null;
			abortPendingDiscovery();
			quickConnectAbortRef.current?.abort();
			quickConnectAbortRef.current = null;
			quickConnectTargetRef.current = null;
			quickConnectInFlightBridgeIdRef.current = null;
			manualPairAbortRef.current?.abort();
			manualPairAbortRef.current = null;
			desktopPairAbortRef.current?.abort();
			desktopPairAbortRef.current = null;
			probeAbortRef.current?.abort();
			probeAbortRef.current = null;
			abortPendingAccountBind();
		};
	}, [
		discoveryClient,
		effectiveAccountToken,
		effectiveAccountApiBaseUrl,
		refreshAccountBridges,
		abortPendingDiscovery,
		abortPendingAccountBind,
		clearPendingQueuedPromotion,
		cancelPendingProbe,
		clearPendingDiscoveryDraft,
		invalidateLocalBridgeSession,
		invalidatePendingManagedOps,
	]);

	const handleAccountQuickConnect = async () => {
		if (!accountSnapshot || !effectiveAccountToken) return;
		const targetBridge =
			accountSnapshot.bridges.find(
				(b) => b.bridgeId === selectedAccountBridgeId,
			) ??
			accountSnapshot.bridges.find(
				(b) => b.bridgeId === accountSnapshot.masterBridgeId,
			) ??
			accountSnapshot.bridges[0];
		if (!targetBridge) return;
		if (
			requireRemoteRelay &&
			(!isRemoteWssRelayUrl(accountSnapshot.relayUrl) ||
				!targetBridge.bridgeId?.trim())
		) {
			setStatusMessage(t("localBridge.mobileRemoteWssRequired"));
			return;
		}

		userPinnedDirectUrlRef.current = false;
		if (manualPairAbortRef.current || desktopPairAbortRef.current) {
			manualPairAbortRef.current?.abort();
			manualPairAbortRef.current = null;
			desktopPairAbortRef.current?.abort();
			desktopPairAbortRef.current = null;
			setBusy(false);
		}
		const startEpoch = accountEpochRef.current;
		const startManualTargetSeq = manualTargetChangeSeqRef.current;
		quickConnectAbortRef.current?.abort();
		const controller = new AbortController();
		quickConnectAbortRef.current = controller;
		quickConnectInFlightBridgeIdRef.current = targetBridge.bridgeId;
		quickConnectTargetRef.current = null;
		setAccountBridgeBusy(true);
		setAccountBridgeError(null);
		setStatusMessage(null);
		try {
			let activeSnapshot = accountSnapshot;
			if (
				discoveryClient &&
				activeSnapshot.masterBridgeId !== targetBridge.bridgeId
			) {
				try {
					const promoted = await promoteAccountBridge(
						targetBridge.bridgeId,
						{
							signal: controller.signal,
							source: "quick-connect",
						},
					);
					if (
						!promoted ||
						isUnmountedRef.current ||
						controller.signal.aborted ||
						accountEpochRef.current !== startEpoch ||
						manualTargetChangeSeqRef.current !== startManualTargetSeq ||
						userPinnedDirectUrlRef.current
					) {
						return;
					}
					activeSnapshot = promoted;
				} catch (promoteErr) {
					if (
						isUnmountedRef.current ||
						controller.signal.aborted ||
						accountEpochRef.current !== startEpoch ||
						manualTargetChangeSeqRef.current !== startManualTargetSeq ||
						userPinnedDirectUrlRef.current
					) {
						return;
					}
					setAccountBridgeError(
						promoteErr instanceof Error
							? sanitizeBridgeErrorDetails(promoteErr.message)
							: t("localBridge.accountQuickConnectFailed"),
					);
					return;
				}
			}

			if (
				isUnmountedRef.current ||
				controller.signal.aborted ||
				accountEpochRef.current !== startEpoch ||
				manualTargetChangeSeqRef.current !== startManualTargetSeq ||
				userPinnedDirectUrlRef.current
			) {
				return;
			}

			const targetRelayUrl = activeSnapshot.relayUrl.trim();
			if (
				requireRemoteRelay &&
				(!isRemoteWssRelayUrl(targetRelayUrl) ||
					!targetBridge.bridgeId?.trim())
			) {
				setStatusMessage(t("localBridge.mobileRemoteWssRequired"));
				return;
			}
			const startTargetChangeSeq = targetChangeSeqRef.current;
			const targetMasterEpoch = activeSnapshot.masterEpoch;
			quickConnectTargetRef.current = {
				bridgeId: targetBridge.bridgeId,
				relayUrl: targetRelayUrl,
				targetEpoch: targetMasterEpoch,
			};

			const isQuickConnectTargetStillValid = (): boolean => {
				if (
					isUnmountedRef.current ||
					controller.signal.aborted ||
					accountEpochRef.current !== startEpoch ||
					manualTargetChangeSeqRef.current !== startManualTargetSeq ||
					targetChangeSeqRef.current !== startTargetChangeSeq ||
					userPinnedDirectUrlRef.current ||
					quickConnectAbortRef.current !== controller
				) {
					return false;
				}
				const currentSnap = accountSnapshotRef.current;
				if (!currentSnap) {
					return false;
				}
				if (
					currentSnap.masterBridgeId?.trim() !== targetBridge.bridgeId ||
					currentSnap.relayUrl.trim() !== targetRelayUrl ||
					currentSnap.masterEpoch !== targetMasterEpoch ||
					!currentSnap.bridges.some(
						(b) => b.bridgeId === targetBridge.bridgeId,
					)
				) {
					return false;
				}
				return true;
			};

			if (!isQuickConnectTargetStillValid()) {
				return;
			}

			const deviceLabel =
				typeof navigator !== "undefined" && navigator.platform
					? navigator.platform
					: "Web Browser";
			const res = await connectToAccountBridge({
				relayUrl: targetRelayUrl,
				bridgeId: targetBridge.bridgeId,
				accountToken: effectiveAccountToken,
				deviceName: deviceLabel,
				platform: desktopAvailable ? "pc" : "web",
				persistToken: configRef.current.persistToken,
				getPersistToken: () => configRef.current.persistToken,
				signal: controller.signal,
				shouldCommit: isQuickConnectTargetStillValid,
				fetchImpl,
			});
			if (!isQuickConnectTargetStillValid()) {
				return;
			}
			if (res.ok && res.config) {
				const nextCfg = res.config;
				const nextTargetKey = getLocalBridgeTargetKey(nextCfg);
				const nextPairingGen = ++pairingGenRef.current;
				invalidatePendingManagedOps();
				justPairedTargetRef.current = nextTargetKey;
				pendingPairSuccessRef.current = {
					targetKey: nextTargetKey,
					pairingGen: nextPairingGen,
					message: t("localBridge.accountQuickConnectSuccess"),
				};
				setLastLocalBridgeHealth(null);
				clearPendingDiscoveryDraft();
				configRef.current = nextCfg;
				setConfig(nextCfg);
				setHealth(null);
				setAuthReadyTargetKey(null);
				setPaired(true);
				setPairAuthCheckTick((n) => n + 1);
				setEnabled(true);
				setModelsFetchTick((n) => n + 1);
				activateLocalBridgeEngine({
					baseUrl: nextCfg.baseUrl,
					fetchImpl,
					onStatus: setStatusMessage,
				});
				onBridgeActivated?.();
			} else {
				setAccountBridgeError(
					res.error
						? localizeBridgeError(
								res.error,
								t,
								"localBridge.accountQuickConnectFailed",
							)
						: t("localBridge.accountQuickConnectFailed"),
				);
			}
		} finally {
			if (quickConnectAbortRef.current === controller) {
				quickConnectAbortRef.current = null;
				quickConnectTargetRef.current = null;
				quickConnectInFlightBridgeIdRef.current = null;
				if (
					!isUnmountedRef.current &&
					!controller.signal.aborted &&
					accountEpochRef.current === startEpoch
				) {
					setAccountBridgeBusy(false);
				}
			}
		}
	};

	const executionMode: LocalBridgeExecutionMode =
		config.adapter === "ssh" ? "remote-ssh" : "local";

	useEffect(() => {
		const discovered = consumeLocalBridgeHashDiscovery();
		if (!discovered) return;
		if (
			requireRemoteRelay &&
			(Boolean(discovered.baseUrl) ||
				!isRemoteWssRelayUrl(discovered.relayUrl) ||
				!(discovered.bridgeId?.trim()))
		) {
			setStatusMessage(t("localBridge.mobileRemoteWssRequired"));
			return;
		}
		const existingCfg = loadLocalBridgeConfig();
		let candidateNext: LocalBridgeConfig | null = null;
		if (discovered.baseUrl) {
			const isSameHttpAddress =
				existingCfg.transportMode !== "relay" &&
				normalizeBaseUrl(discovered.baseUrl) ===
					normalizeBaseUrl(existingCfg.baseUrl);
			candidateNext = {
				...existingCfg,
				transportMode: "http",
				baseUrl: discovered.baseUrl,
				embeddedSidecar: isSameHttpAddress
					? existingCfg.embeddedSidecar
					: false,
				bridgeId: isSameHttpAddress ? existingCfg.bridgeId : undefined,
			};
		} else if (discovered.relayUrl || discovered.bridgeId) {
			candidateNext = {
				...existingCfg,
				transportMode: "relay",
				embeddedSidecar: undefined,
				relayUrl: discovered.relayUrl?.trim() || undefined,
				bridgeId: discovered.bridgeId?.trim() || undefined,
			};
		}
		if (candidateNext) {
			const existingTargetKey = getLocalBridgeTargetKey(existingCfg);
			const hasActivePairedSession =
				getLocalBridgeToken(existingTargetKey) !== null;
			if (
				!hasActivePairedSession ||
				isEquivalentCommittedBridgeTarget(candidateNext, existingCfg)
			) {
				clearPendingDiscoveryDraft();
				saveLocalBridgeConfig(candidateNext);
				configRef.current = candidateNext;
				setConfig(candidateNext);
			} else {
				pendingDiscoveryDraftRef.current = candidateNext;
				setPendingDiscoveryDraft(candidateNext);
				setDraftProbeHealth(null);
			}
		}
		if (discovered.pairingCode) {
			discoveryPairCodeRef.current = discovered.pairingCode;
			setPairCode(discovered.pairingCode);
		}
	}, []);

	useEffect(() => {
		return () => {
			if (copyTimerRef.current) {
				clearTimeout(copyTimerRef.current);
			}
		};
	}, []);

	useEffect(() => {
		if (!desktopAvailable) return;
		let cancelled = false;
		void getDesktopSidecarStatus(desktopIpc)
			.then((snapshot) => {
				if (cancelled) return;
				setDesktopSnapshot(snapshot);
				if (
					snapshot.mode === "external-loopback" ||
					Boolean(snapshot.error?.includes("external_loopback_required"))
				) {
					setExternalLoopbackRequired(true);
				}
			})
			.catch(() => {
				// Ignore initial status probe errors; user can retry via start button
			});
		const adkPath = getAdkPath()?.trim() ?? "";
		if (adkPath) {
			void getDesktopLocalBridgeConfig(adkPath, desktopIpc)
				.then((desktopCfg) => {
					if (cancelled) return;
					setDesktopWorkspaceAllow(desktopCfg.workspace_allow.join(", "));
					setDesktopAllowExec(desktopCfg.allow_exec);
					setDesktopAllowBrowser(desktopCfg.allow_browser);
					if (desktopCfg.relay_url || desktopCfg.transport_mode === "relay") {
						setConfig((prev) => {
							const hasActiveAuthenticatedTarget = Boolean(
								getLocalBridgeToken(getLocalBridgeTargetKey(prev)),
							);
							const next: LocalBridgeConfig = {
								...prev,
								...(!hasActiveAuthenticatedTarget &&
								(desktopCfg.transport_mode === "relay" ||
									desktopCfg.transport_mode === "http")
									? { transportMode: desktopCfg.transport_mode }
									: {}),
								...(desktopCfg.relay_url &&
								(!hasActiveAuthenticatedTarget || prev.transportMode !== "relay")
									? { relayUrl: desktopCfg.relay_url }
									: {}),
							};
							saveLocalBridgeConfig(next);
							return next;
						});
					}
				})
				.catch(() => {
					// Ignore initial config hydration errors
				});
		}
		return () => {
			cancelled = true;
		};
	}, [desktopAvailable, desktopIpc]);

	useEffect(() => {
		const syncPaired = () => {
			const currentKey = getLocalBridgeTargetKey(configRef.current);
			const hasToken = Boolean(getLocalBridgeToken(currentKey));
			setPaired((prev) => (prev !== hasToken ? hasToken : prev));
			setEnabled(getWebChatEngine() === "local-bridge");
		};
		syncPaired();
		window.addEventListener("naia-config-changed", syncPaired);
		return () => {
			window.removeEventListener("naia-config-changed", syncPaired);
		};
	}, [bridgeActive, targetKey]);

	useEffect(() => {
		setHealth(getLastLocalBridgeHealth(targetKey));
		return subscribeLocalBridgeHealth((snapshot) => {
			if (!snapshot) {
				setHealth(null);
				return;
			}
			if (snapshot.targetKey === targetKey) {
				setHealth(snapshot.health);
			}
		});
	}, [targetKey]);

	useEffect(() => {
		if (!paired) {
			setAuthReadyTargetKey(null);
			setHealth(null);
			setHardware(null);
			setCapabilities(null);
			setDynamicAdapters([]);
			return;
		}
		const activeToken = getLocalBridgeToken(targetKey);
		if (!activeToken) {
			invalidateLocalBridgeSession();
			return;
		}
		let cancelled = false;
		const effectController = new AbortController();
		const effectAccountEpoch = accountEpochRef.current;
		const effectPairingGen = pairingGenRef.current;
		const isEffectStillCurrent = (): boolean =>
			!cancelled &&
			!effectController.signal.aborted &&
			!isUnmountedRef.current &&
			accountEpochRef.current === effectAccountEpoch &&
			pairingGenRef.current === effectPairingGen &&
			getLocalBridgeTargetKey(configRef.current) === targetKey &&
			getLocalBridgeToken(targetKey) === activeToken;
		const flushPendingPairSuccess = () => {
			const pending = pendingPairSuccessRef.current;
			if (
				pending &&
				pending.targetKey === targetKey &&
				pending.pairingGen === effectPairingGen
			) {
				pendingPairSuccessRef.current = null;
				setStatusMessage(pending.message);
			}
		};
		const clearPendingPairSuccess = () => {
			const pending = pendingPairSuccessRef.current;
			if (
				pending &&
				pending.targetKey === targetKey &&
				pending.pairingGen === effectPairingGen
			) {
				pendingPairSuccessRef.current = null;
			}
		};
		const shouldProbe = justPairedTargetRef.current !== targetKey;
		if (justPairedTargetRef.current === targetKey) {
			justPairedTargetRef.current = null;
		}
		const adaptersPromise = fetchLocalBridgeAdapters(config.baseUrl, {
			fetchImpl,
			token: activeToken,
		});
		if (shouldProbe) {
			void Promise.all([
				probeLocalBridge(config.baseUrl, fetchImpl, {
					transportMode: config.transportMode,
					relayUrl: config.relayUrl,
					bridgeId: config.bridgeId,
				}),
				adaptersPromise,
			]).then(([res, adaptersRes]) => {
				if (!isEffectStillCurrent()) return;
				if (adaptersRes.unauthorized) {
					invalidateLocalBridgeSession({
						errorHealth: { ok: false, error: "unauthorized" },
						targetKey,
					});
					return;
				}
				if (!adaptersRes.ok) {
					clearPendingPairSuccess();
					setAuthReadyTargetKey(null);
					const failedHealth: LocalBridgeHealth =
						!res.ok && !adaptersRes.status && res.error
							? res
							: {
									ok: false,
									error: adaptersRes.status
										? `HTTP ${adaptersRes.status}`
										: "adapters_unavailable",
								};
					setLastLocalBridgeHealth(failedHealth, targetKey);
					setHealth(failedHealth);
					return;
				}
				setHealth(res);
				setAuthReadyTargetKey(res.ok ? targetKey : null);
				if (res.ok) {
					flushPendingPairSuccess();
				} else {
					clearPendingPairSuccess();
				}
				if (res.ok && Array.isArray(res.adapters) && res.adapters.length > 0) {
					setDynamicAdapters(res.adapters);
				}
				if (adaptersRes.adapters.length > 0) {
					setDynamicAdapters(adaptersRes.adapters);
					applyAdapterFallback(adaptersRes.adapters);
				}
			});
		} else {
			void adaptersPromise.then((adaptersRes) => {
				if (!isEffectStillCurrent()) return;
				if (adaptersRes.unauthorized) {
					invalidateLocalBridgeSession({
						errorHealth: { ok: false, error: "unauthorized" },
						targetKey,
					});
					return;
				}
				if (!adaptersRes.ok) {
					clearPendingPairSuccess();
					setAuthReadyTargetKey(null);
					const failedHealth: LocalBridgeHealth = {
						ok: false,
						error: adaptersRes.status
							? `HTTP ${adaptersRes.status}`
							: "adapters_unavailable",
					};
					setLastLocalBridgeHealth(failedHealth, targetKey);
					setHealth(failedHealth);
					return;
				}
				setLastLocalBridgeHealth({ ok: true }, targetKey);
				setHealth({ ok: true });
				setAuthReadyTargetKey(targetKey);
				flushPendingPairSuccess();
				if (adaptersRes.adapters.length > 0) {
					setDynamicAdapters(adaptersRes.adapters);
					applyAdapterFallback(adaptersRes.adapters);
				}
			});
		}
		void fetchLocalBridgeHardware(config.baseUrl, fetchImpl).then((hw) => {
			if (!isEffectStillCurrent()) return;
			setHardware(hw);
		});
		void probeLocalBridgeCapabilities({
			baseUrl: config.baseUrl,
			fetchImpl,
			token: activeToken,
		}).then((caps) => {
			if (!isEffectStillCurrent()) return;
			setCapabilities(caps);
		});
		void pullAndApplyMasterBrainRouting({
			config: configRef.current,
			fetchImpl,
			token: activeToken,
			signal: effectController.signal,
			shouldCommit: isEffectStillCurrent,
		}).then((synced) => {
			if (!isEffectStillCurrent() || !synced) return;
			adapterIsUntouchedDefaultRef.current = false;
			lastCommittedEndpointRef.current =
				normalizeLoopbackEndpointInput(synced.endpoint) ?? "";
			setConfig((prev) => {
				if (
					prev.adapter === synced.adapter &&
					prev.model === synced.model &&
					prev.reasoningEffort === synced.reasoningEffort &&
					prev.endpoint === synced.endpoint
				) {
					return prev;
				}
				return {
					...prev,
					adapter: synced.adapter,
					model: synced.model,
					reasoningEffort: synced.reasoningEffort,
					endpoint: synced.endpoint,
				};
			});
		});
		return () => {
			cancelled = true;
			effectController.abort();
		};
	}, [
		paired,
		pairAuthCheckTick,
		targetKey,
		config.baseUrl,
		config.transportMode,
		config.relayUrl,
		config.bridgeId,
		fetchImpl,
		invalidateLocalBridgeSession,
	]);

	useEffect(() => {
		if (!showBrainEngineSteps || !paired || config.adapter === "ssh") {
			setLiveModels([]);
			setLiveModelsSource("empty");
			return;
		}
		let cancelled = false;
		const effectTokenGen = getLocalBridgeTokenGeneration();
		const effectToken = getLocalBridgeToken(targetKey);
		const isModelsFetchStillCurrent = (): boolean =>
			!cancelled &&
			!isUnmountedRef.current &&
			pairedRef.current &&
			getLocalBridgeTargetKey(configRef.current) === targetKey &&
			getLocalBridgeTokenGeneration() === effectTokenGen &&
			Boolean(effectToken) &&
			getLocalBridgeToken(targetKey) === effectToken;
		setLiveModelsSource("loading");
		void fetchLocalBridgeModels(config.baseUrl, config.adapter, {
			endpoint: config.endpoint,
			fetchImpl,
		}).then((res) => {
			if (!isModelsFetchStillCurrent()) return;
			if (res.ok && res.models.length > 0) {
				setLiveModels(res.models);
				setLiveModelsSource("live");
			} else {
				setLiveModels([]);
				setLiveModelsSource("empty");
			}
		});
		return () => {
			cancelled = true;
		};
	}, [
		showBrainEngineSteps,
		paired,
		targetKey,
		pairAuthCheckTick,
		config.baseUrl,
		config.adapter,
		config.endpoint,
		fetchImpl,
		modelsFetchTick,
	]);

	useEffect(() => {
		if (!paired || !showBrainEngineSteps) {
			if (!paired) {
				invalidatePendingManagedOps();
			}
			setManagedSupported(false);
			setManagedCatalog(null);
			setManagedStatus(null);
			return;
		}
		let cancelled = false;
		const effectManagedOpSeq = managedOpSeqRef.current;
		const effectAccountEpoch = accountEpochRef.current;
		const effectPairingGen = pairingGenRef.current;
		const effectTokenGen = getLocalBridgeTokenGeneration();
		const effectToken = getLocalBridgeToken(targetKey);
		const isManagedStillCurrent = () =>
			!cancelled &&
			!isUnmountedRef.current &&
			pairedRef.current &&
			managedOpSeqRef.current === effectManagedOpSeq &&
			accountEpochRef.current === effectAccountEpoch &&
			pairingGenRef.current === effectPairingGen &&
			getLocalBridgeTokenGeneration() === effectTokenGen &&
			getLocalBridgeTargetKey(configRef.current) === targetKey &&
			Boolean(effectToken) &&
			getLocalBridgeToken(targetKey) === effectToken;
		void Promise.all([
			fetchManagedLocalLlmCatalog(config.baseUrl, { fetchImpl }),
			fetchManagedLocalLlmStatus(config.baseUrl, { fetchImpl }),
		]).then(([catRes, statusRes]) => {
			if (!isManagedStillCurrent()) return;
			if (!catRes.supported || !statusRes.supported) {
				setManagedSupported(false);
				setManagedCatalog(null);
				setManagedStatus(null);
				return;
			}
			if (catRes.ok) {
				setManagedSupported(true);
				setManagedCatalog(catRes.data);
			}
			if (statusRes.ok) {
				setManagedSupported(true);
				setManagedStatus(statusRes.status);
			}
		});
		return () => {
			cancelled = true;
		};
	}, [
		paired,
		pairAuthCheckTick,
		targetKey,
		showBrainEngineSteps,
		config.baseUrl,
		fetchImpl,
		invalidatePendingManagedOps,
	]);

	useEffect(() => {
		if (!paired || !showBrainEngineSteps || !managedSupported) return;
		const phase = managedStatus?.phase;
		if (
			phase !== "downloading" &&
			phase !== "starting" &&
			phase !== "stopping"
		) {
			return;
		}
		let cancelled = false;
		const startOpSeq = managedOpSeqRef.current;
		const startEpoch = accountEpochRef.current;
		const startPairingGen = pairingGenRef.current;
		const startTokenGen = getLocalBridgeTokenGeneration();
		const startTargetKey = getLocalBridgeTargetKey(configRef.current);
		const startToken = getLocalBridgeToken(startTargetKey);
		const isManagedOpStillValid = () =>
			!cancelled &&
			!isUnmountedRef.current &&
			pairedRef.current &&
			managedOpSeqRef.current === startOpSeq &&
			accountEpochRef.current === startEpoch &&
			pairingGenRef.current === startPairingGen &&
			getLocalBridgeTokenGeneration() === startTokenGen &&
			getLocalBridgeTargetKey(configRef.current) === startTargetKey &&
			Boolean(startToken) &&
			getLocalBridgeToken(startTargetKey) === startToken;
		const timer = setInterval(() => {
			if (!isManagedOpStillValid()) return;
			void fetchManagedLocalLlmStatus(config.baseUrl, { fetchImpl }).then(
				(res) => {
					if (!isManagedOpStillValid()) return;
					if (res.ok) {
						setManagedStatus(res.status);
					}
				},
			);
		}, 2000);
		return () => {
			cancelled = true;
			clearInterval(timer);
		};
	}, [
		paired,
		pairAuthCheckTick,
		targetKey,
		showBrainEngineSteps,
		managedSupported,
		managedStatus?.phase,
		config.baseUrl,
		fetchImpl,
	]);

	const refreshManagedHardwareAndCatalog = useCallback(async () => {
		if (!pairedRef.current) return;
		const startOpSeq = managedOpSeqRef.current;
		const startEpoch = accountEpochRef.current;
		const startPairingGen = pairingGenRef.current;
		const startTokenGen = getLocalBridgeTokenGeneration();
		const startTargetKey = getLocalBridgeTargetKey(configRef.current);
		const startToken = getLocalBridgeToken(startTargetKey);
		const seq = ++refreshSeqRef.current;
		const isManagedOpStillValid = () =>
			!isUnmountedRef.current &&
			pairedRef.current &&
			seq === refreshSeqRef.current &&
			managedOpSeqRef.current === startOpSeq &&
			accountEpochRef.current === startEpoch &&
			pairingGenRef.current === startPairingGen &&
			getLocalBridgeTokenGeneration() === startTokenGen &&
			getLocalBridgeTargetKey(configRef.current) === startTargetKey &&
			Boolean(startToken) &&
			getLocalBridgeToken(startTargetKey) === startToken;
		if (!startToken) return;
		const [hw, catRes] = await Promise.all([
			fetchLocalBridgeHardware(configRef.current.baseUrl, fetchImpl),
			fetchManagedLocalLlmCatalog(configRef.current.baseUrl, { fetchImpl }),
		]);
		if (!isManagedOpStillValid()) return;
		setHardware(hw);
		if (!catRes.supported) {
			setManagedSupported(false);
			setManagedCatalog(null);
			return;
		}
		if (catRes.ok) {
			setManagedSupported(true);
			setManagedCatalog(catRes.data);
		}
	}, [fetchImpl]);

	useEffect(() => {
		isUnmountedRef.current = false;
		return () => {
			isUnmountedRef.current = true;
			latestPromotionIntentRef.current += 1;
			clearPendingQueuedPromotion();
			activePromotionAbortRef.current?.abort();
			activePromotionAbortRef.current = null;
			accountDiscoveryAbortRef.current?.abort();
			accountDiscoveryAbortRef.current = null;
			quickConnectAbortRef.current?.abort();
			quickConnectAbortRef.current = null;
			quickConnectTargetRef.current = null;
			quickConnectInFlightBridgeIdRef.current = null;
			manualPairAbortRef.current?.abort();
			manualPairAbortRef.current = null;
			desktopPairAbortRef.current?.abort();
			desktopPairAbortRef.current = null;
			probeAbortRef.current?.abort();
			probeAbortRef.current = null;
			abortPendingAccountBind();
			if (stopRefreshTimerRef.current !== null) {
				clearTimeout(stopRefreshTimerRef.current);
				stopRefreshTimerRef.current = null;
			}
		};
	}, [abortPendingAccountBind, clearPendingQueuedPromotion]);

	useEffect(() => {
		const prevPhase = prevManagedPhaseRef.current;
		const nextPhase = managedStatus?.phase ?? null;
		prevManagedPhaseRef.current = nextPhase;
		const transitionedFromActivePhase =
			prevPhase === "downloading" ||
			prevPhase === "starting" ||
			prevPhase === "stopping";
		if (
			transitionedFromActivePhase &&
			(nextPhase === "ready" || nextPhase === "idle" || nextPhase === "error")
		) {
			void refreshManagedHardwareAndCatalog();
		}
		if (nextPhase === "ready" && prevPhase !== "ready" && managedStatus) {
			const readyTargetKey = getLocalBridgeTargetKey(configRef.current);
			const readyToken = getLocalBridgeToken(readyTargetKey);
			if (!pairedRef.current || !readyToken) {
				managedStartInitiatedRef.current = false;
				return;
			}
			const readyOpSeq = managedOpSeqRef.current;
			const readyEpoch = accountEpochRef.current;
			const readyPairingGen = pairingGenRef.current;
			const readyTokenGen = getLocalBridgeTokenGeneration();
			setModelsFetchTick((n) => n + 1);
			if (config.adapter === "local-openai" || managedStartInitiatedRef.current) {
				managedStartInitiatedRef.current = false;
				setCustomModelMode(false);
				const nextCfg = updateConfig({
					adapter: "local-openai",
					...(managedStatus.endpoint ? { endpoint: managedStatus.endpoint } : {}),
					...(managedStatus.activeAlias
						? { model: managedStatus.activeAlias }
						: {}),
				});
				lastCommittedEndpointRef.current =
					normalizeLoopbackEndpointInput(nextCfg.endpoint) ?? "";
				if (pairedRef.current) {
					void pushMasterBrainRouting(nextCfg, { fetchImpl });
				}
				if (getWebChatEngine() !== "local-bridge") {
					setEnabled(true);
					activateLocalBridgeEngine({
						baseUrl: nextCfg.baseUrl,
						fetchImpl,
						onStatus: setStatusMessage,
					});
					onBridgeActivated?.();
				}
			}
			if (!transitionedFromActivePhase) {
				void fetchManagedLocalLlmCatalog(config.baseUrl, { fetchImpl }).then(
					(res) => {
						if (
							isUnmountedRef.current ||
							!pairedRef.current ||
							managedOpSeqRef.current !== readyOpSeq ||
							accountEpochRef.current !== readyEpoch ||
							pairingGenRef.current !== readyPairingGen ||
							getLocalBridgeTokenGeneration() !== readyTokenGen ||
							getLocalBridgeTargetKey(configRef.current) !== readyTargetKey ||
							getLocalBridgeToken(readyTargetKey) !== readyToken
						) {
							return;
						}
						if (res.ok) setManagedCatalog(res.data);
					},
				);
			}
		}
	}, [
		managedStatus?.phase,
		managedStatus?.endpoint,
		managedStatus?.activeAlias,
		config.adapter,
		config.baseUrl,
		fetchImpl,
		refreshManagedHardwareAndCatalog,
	]);

	const updateConfig = useCallback(
		(patch: Partial<LocalBridgeConfig>): LocalBridgeConfig => {
			const next: LocalBridgeConfig = {
				...loadLocalBridgeConfig(),
				...patch,
			};
			saveLocalBridgeConfig(next);
			configRef.current = next;
			setConfig((prev) => ({ ...prev, ...patch }));
			return next;
		},
		[],
	);

	const updateBrainRoutingConfig = useCallback(
		(patch: Partial<LocalBridgeConfig>): LocalBridgeConfig => {
			const next = updateConfig(patch);
			if ("endpoint" in patch) {
				lastCommittedEndpointRef.current =
					normalizeLoopbackEndpointInput(next.endpoint) ?? "";
			}
			if (pairedRef.current) {
				void pushMasterBrainRouting(next, { fetchImpl });
			}
			return next;
		},
		[updateConfig, fetchImpl],
	);

	const applyManualTargetConfigPatch = useCallback(
		(patch: Partial<LocalBridgeConfig>): LocalBridgeConfig => {
			const draftBase = pendingDiscoveryDraftRef.current;
			if (
				draftBase !== null &&
				getLocalBridgeToken(getLocalBridgeTargetKey(configRef.current)) !== null
			) {
				const nextTransportMode =
					patch.transportMode ??
					draftBase.transportMode ??
					configRef.current.transportMode;
				const nextDraft: LocalBridgeConfig = {
					...draftBase,
					...patch,
					...(nextTransportMode === "relay"
						? { embeddedSidecar: undefined }
						: {
								embeddedSidecar: false,
								bridgeId: patch.bridgeId?.trim() || undefined,
							}),
				};
				const draftChanged =
					(nextDraft.transportMode ?? "http") !==
						(draftBase.transportMode ?? "http") ||
					(nextDraft.relayUrl?.trim() ?? "") !==
						(draftBase.relayUrl?.trim() ?? "") ||
					(nextDraft.bridgeId?.trim() ?? "") !==
						(draftBase.bridgeId?.trim() ?? "") ||
					normalizeBaseUrl(nextDraft.baseUrl) !==
						normalizeBaseUrl(draftBase.baseUrl);
				if (draftChanged) {
					cancelPendingProbe();
					setDraftProbeHealth(null);
					abortPendingQuickConnect();
					if (manualPairAbortRef.current) {
						manualPairAbortRef.current.abort();
						manualPairAbortRef.current = null;
						setBusy(false);
					}
				}
				if (isEquivalentCommittedBridgeTarget(nextDraft, configRef.current)) {
					clearPendingDiscoveryDraft();
					return configRef.current;
				}
				pendingDiscoveryDraftRef.current = nextDraft;
				setPendingDiscoveryDraft(nextDraft);
				return nextDraft;
			}
			if (draftBase) {
				clearPendingDiscoveryDraft();
			}
			const prevTargetKey = getLocalBridgeTargetKey(configRef.current);
			const storedTokenTarget = getLocalBridgeTokenTargetKey();
			const mergedBase = draftBase ?? loadLocalBridgeConfig();
			const nextTransportMode =
				patch.transportMode ??
				mergedBase.transportMode ??
				configRef.current.transportMode;
			const preserveEmbeddedHttp =
				nextTransportMode !== "relay" &&
				mergedBase.transportMode !== "relay" &&
				normalizeBaseUrl(patch.baseUrl ?? mergedBase.baseUrl) ===
					normalizeBaseUrl(mergedBase.baseUrl) &&
				patch.embeddedSidecar === undefined &&
				patch.bridgeId === undefined;
			const nextCfg = updateConfig({
				...(draftBase ? draftBase : {}),
				...patch,
				...(nextTransportMode === "relay"
					? { embeddedSidecar: undefined }
					: preserveEmbeddedHttp
						? {
								embeddedSidecar: mergedBase.embeddedSidecar,
								bridgeId: mergedBase.bridgeId,
							}
						: {
								embeddedSidecar: false,
								bridgeId:
									(patch.bridgeId ?? draftBase?.bridgeId)?.trim() || undefined,
							}),
			});
			const nextTargetKey = getLocalBridgeTargetKey(nextCfg);
			if (nextTargetKey !== prevTargetKey) {
				abortPendingQuickConnect();
				targetChangeSeqRef.current += 1;
				manualTargetChangeSeqRef.current += 1;
				invalidatePendingManagedOps();
				if (manualPairAbortRef.current || desktopPairAbortRef.current) {
					manualPairAbortRef.current?.abort();
					manualPairAbortRef.current = null;
					desktopPairAbortRef.current?.abort();
					desktopPairAbortRef.current = null;
				}
				setBusy(false);
				if (
					storedTokenTarget === null ||
					storedTokenTarget !== nextTargetKey ||
					!getLocalBridgeToken(nextTargetKey)
				) {
					invalidateLocalBridgeSession();
				}
			}
			return nextCfg;
		},
		[
			updateConfig,
			abortPendingQuickConnect,
			cancelPendingProbe,
			clearPendingDiscoveryDraft,
			invalidateLocalBridgeSession,
			invalidatePendingManagedOps,
		],
	);

	const handleApplyLanDirectUrl = useCallback(
		(directUrl: string | null) => {
			abortPendingQuickConnect();
			manualTargetChangeSeqRef.current += 1;
			targetChangeSeqRef.current += 1;
			if (directUrl && directUrl.trim().length > 0) {
				const trimmed = directUrl.trim();
				userPinnedDirectUrlRef.current = true;
				clearPendingDiscoveryDraft();
				const nextCfg = applyManualTargetConfigPatch({
					transportMode: "http",
					baseUrl: trimmed,
					embeddedSidecar: false,
				});
				const nextTargetKey = getLocalBridgeTargetKey(nextCfg);
				if (
					pairedRef.current &&
					enabledRef.current &&
					getLocalBridgeToken(nextTargetKey)
				) {
					activateLocalBridgeEngine({
						baseUrl: nextCfg.baseUrl,
						fetchImpl,
						onStatus: setStatusMessage,
					});
				}
				return;
			}
			userPinnedDirectUrlRef.current = false;
			const resolved = resolvedAccountMasterRef.current;
			const currentSnap = accountSnapshotRef.current;
			if (
				resolved &&
				currentSnap &&
				currentSnap.masterBridgeId?.trim() === resolved.bridgeId &&
				currentSnap.relayUrl?.trim() === resolved.relayUrl
			) {
				if (
					requireRemoteRelay &&
					(!isRemoteWssRelayUrl(resolved.relayUrl) ||
						!resolved.bridgeId?.trim())
				) {
					setStatusMessage(t("localBridge.mobileRemoteWssRequired"));
					return;
				}
				clearPendingDiscoveryDraft();
				const nextCfg = applyManualTargetConfigPatch({
					transportMode: "relay",
					relayUrl: resolved.relayUrl,
					bridgeId: resolved.bridgeId,
					embeddedSidecar: undefined,
				});
				const nextTargetKey = getLocalBridgeTargetKey(nextCfg);
				if (
					pairedRef.current &&
					enabledRef.current &&
					getLocalBridgeToken(nextTargetKey)
				) {
					activateLocalBridgeEngine({
						baseUrl: nextCfg.baseUrl,
						fetchImpl,
						onStatus: setStatusMessage,
					});
				}
			}
		},
		[
			abortPendingQuickConnect,
			applyManualTargetConfigPatch,
			clearPendingDiscoveryDraft,
			fetchImpl,
			requireRemoteRelay,
		],
	);

	const autoPairAccountMaster = useCallback(
		async (resolved: {
			bridgeId: string;
			relayUrl: string;
			masterEpoch: number;
			wasEnabled: boolean;
		}) => {
			const accountToken = effectiveAccountTokenRef.current;
			if (!accountToken || isUnmountedRef.current) return;
			if (
				requireRemoteRelay &&
				(!isRemoteWssRelayUrl(resolved.relayUrl) ||
					!resolved.bridgeId?.trim())
			) {
				setStatusMessage(t("localBridge.mobileRemoteWssRequired"));
				return;
			}
			if (manualPairAbortRef.current || desktopPairAbortRef.current) {
				manualPairAbortRef.current?.abort();
				manualPairAbortRef.current = null;
				desktopPairAbortRef.current?.abort();
				desktopPairAbortRef.current = null;
				setBusy(false);
			}
			const startEpoch = accountEpochRef.current;
			const startManualTargetSeq = manualTargetChangeSeqRef.current;
			const startTargetChangeSeq = targetChangeSeqRef.current;
			quickConnectAbortRef.current?.abort();
			const controller = new AbortController();
			quickConnectAbortRef.current = controller;
			quickConnectInFlightBridgeIdRef.current = resolved.bridgeId;
			quickConnectTargetRef.current = {
				bridgeId: resolved.bridgeId,
				relayUrl: resolved.relayUrl,
				targetEpoch: resolved.masterEpoch,
			};

			const isTargetStillValid = (): boolean => {
				if (
					isUnmountedRef.current ||
					controller.signal.aborted ||
					accountEpochRef.current !== startEpoch ||
					manualTargetChangeSeqRef.current !== startManualTargetSeq ||
					targetChangeSeqRef.current !== startTargetChangeSeq ||
					userPinnedDirectUrlRef.current ||
					quickConnectAbortRef.current !== controller ||
					effectiveAccountTokenRef.current !== accountToken
				) {
					return false;
				}
				const currentSnap = accountSnapshotRef.current;
				if (!currentSnap) return false;
				if (
					currentSnap.masterBridgeId?.trim() !== resolved.bridgeId ||
					currentSnap.relayUrl.trim() !== resolved.relayUrl ||
					currentSnap.masterEpoch !== resolved.masterEpoch ||
					!currentSnap.bridges.some((b) => b.bridgeId === resolved.bridgeId)
				) {
					return false;
				}
				return true;
			};

			if (!isTargetStillValid()) {
				if (quickConnectAbortRef.current === controller) {
					quickConnectAbortRef.current = null;
					quickConnectTargetRef.current = null;
					quickConnectInFlightBridgeIdRef.current = null;
				}
				return;
			}

			setAccountBridgeBusy(true);
			try {
				const deviceLabel =
					typeof navigator !== "undefined" && navigator.platform
						? navigator.platform
						: "Web Browser";
				const res = await connectToAccountBridge({
					relayUrl: resolved.relayUrl,
					bridgeId: resolved.bridgeId,
					accountToken,
					deviceName: deviceLabel,
					platform: desktopAvailable ? "pc" : "web",
					persistToken: configRef.current.persistToken,
					getPersistToken: () => configRef.current.persistToken,
					signal: controller.signal,
					shouldCommit: isTargetStillValid,
					fetchImpl,
				});
				if (!isTargetStillValid()) return;
				if (res.ok && res.config) {
					const nextCfg = res.config;
					invalidatePendingManagedOps();
					justPairedTargetRef.current = getLocalBridgeTargetKey(nextCfg);
					pairingGenRef.current += 1;
					setLastLocalBridgeHealth(null);
					clearPendingDiscoveryDraft();
					configRef.current = nextCfg;
					setConfig(nextCfg);
					setHealth(null);
					setAuthReadyTargetKey(null);
					setPaired(true);
					setPairAuthCheckTick((n) => n + 1);
					setEnabled(resolved.wasEnabled);
					setModelsFetchTick((n) => n + 1);
					if (resolved.wasEnabled) {
						activateLocalBridgeEngine({
							baseUrl: nextCfg.baseUrl,
							fetchImpl,
							onStatus: setStatusMessage,
						});
						onBridgeActivated?.();
					}
				}
			} finally {
				if (quickConnectAbortRef.current === controller) {
					quickConnectAbortRef.current = null;
					quickConnectTargetRef.current = null;
					quickConnectInFlightBridgeIdRef.current = null;
					if (
						!isUnmountedRef.current &&
						!controller.signal.aborted &&
						accountEpochRef.current === startEpoch
					) {
						setAccountBridgeBusy(false);
					}
				}
			}
		},
		[
			clearPendingDiscoveryDraft,
			desktopAvailable,
			fetchImpl,
			invalidatePendingManagedOps,
			onBridgeActivated,
			requireRemoteRelay,
		],
	);

	const handleAccountMasterResolved = useCallback(
		(resolved: {
			bridgeId: string;
			relayUrl: string;
			masterEpoch: number;
			deviceName?: string;
		}) => {
			if (resolved.masterEpoch < highestAcceptedMasterEpochRef.current) {
				return;
			}
			if (
				requireRemoteRelay &&
				(!isRemoteWssRelayUrl(resolved.relayUrl) ||
					!resolved.bridgeId?.trim())
			) {
				setStatusMessage(t("localBridge.mobileRemoteWssRequired"));
				return;
			}
			resolvedAccountMasterRef.current = resolved;
			if (userPinnedDirectUrlRef.current) return;
			const current = configRef.current;
			if (
				current.transportMode !== "relay" ||
				current.relayUrl !== resolved.relayUrl ||
				current.bridgeId !== resolved.bridgeId
			) {
				clearPendingDiscoveryDraft();
				targetChangeSeqRef.current += 1;
				invalidatePendingManagedOps();
				if (manualPairAbortRef.current || desktopPairAbortRef.current) {
					manualPairAbortRef.current?.abort();
					manualPairAbortRef.current = null;
					desktopPairAbortRef.current?.abort();
					desktopPairAbortRef.current = null;
					setBusy(false);
				}
				cancelPendingProbe();
				const wasPaired = pairedRef.current;
				const wasEnabled = enabledRef.current;
				const nextTargetKey = getLocalBridgeTargetKey({
					...current,
					transportMode: "relay",
					relayUrl: resolved.relayUrl,
					bridgeId: resolved.bridgeId,
				});
				const storedTokenTarget = getLocalBridgeTokenTargetKey();
				const isSwitchingTarget =
					storedTokenTarget === null || storedTokenTarget !== nextTargetKey;
				const alreadyQuickConnectingSameTarget =
					quickConnectInFlightBridgeIdRef.current === resolved.bridgeId &&
					quickConnectAbortRef.current !== null &&
					!quickConnectAbortRef.current.signal.aborted;
				if (!wasPaired || isSwitchingTarget) {
					invalidateLocalBridgeSession();
				}
				const nextCfg = updateConfig({
					transportMode: "relay",
					relayUrl: resolved.relayUrl,
					bridgeId: resolved.bridgeId,
					embeddedSidecar: undefined,
				});
				if (
					wasPaired &&
					isSwitchingTarget &&
					effectiveAccountTokenRef.current &&
					!alreadyQuickConnectingSameTarget
				) {
					void autoPairAccountMaster({
						bridgeId: resolved.bridgeId,
						relayUrl: resolved.relayUrl,
						masterEpoch: resolved.masterEpoch,
						wasEnabled,
					});
				} else if (wasPaired && !isSwitchingTarget && wasEnabled) {
					activateLocalBridgeEngine({
						baseUrl: nextCfg.baseUrl,
						fetchImpl,
						onStatus: setStatusMessage,
					});
				}
			}
		},
		[
			autoPairAccountMaster,
			cancelPendingProbe,
			clearPendingDiscoveryDraft,
			fetchImpl,
			invalidateLocalBridgeSession,
			invalidatePendingManagedOps,
			requireRemoteRelay,
			updateConfig,
		],
	);

	// Runs on every successful `/v1/adapters` answer (mount while paired, and
	// right after manual / desktop pairing flips `paired`): move off an
	// adapter that is not installed on this device.
	const applyAdapterFallback = (adapters: LocalBridgeAdapterInfo[]) => {
		const saved = loadLocalBridgeConfig();
		const resolved = resolveAvailableLocalBridgeAdapter(saved.adapter, adapters, {
			preferPriorityOrder: adapterIsUntouchedDefaultRef.current === true,
		});
		adapterIsUntouchedDefaultRef.current = false;
		if (!resolved?.changed) return;
		const nextAdapter = resolved.adapter as LocalAiEngineAdapter;
		setLastLocalAdapter(nextAdapter);
		setCustomModelMode(false);
		updateConfig({ adapter: nextAdapter, model: "" });
		const notice = t("localBridge.statusAdapterAutoSwitched", {
			from: resolved.from ?? saved.adapter,
			to: resolved.adapter,
		});
		setAdapterAutoSwitchNotice(notice);
		setStatusMessage(notice);
	};

	const parseWorkspaceAllowList = (raw: string): string[] =>
		raw
			.split(/[,\n]/)
			.map((s) => s.trim())
			.filter((s) => s.length > 0);

	const persistDesktopPermissions = (
		nextWorkspaceAllowText: string,
		nextAllowExec: boolean,
		nextAllowBrowser: boolean,
		configOverrides?: Partial<LocalBridgeConfig>,
	) => {
		if (!desktopAvailable) return;
		const adkPath = getAdkPath()?.trim() ?? "";
		if (!adkPath) return;
		const effectiveConfig: LocalBridgeConfig = {
			...configRef.current,
			...configOverrides,
		};
		void setDesktopLocalBridgeConfig(
			adkPath,
			{
				base_url: effectiveConfig.baseUrl || null,
				transport_mode: effectiveConfig.transportMode ?? "http",
				relay_url: effectiveConfig.relayUrl?.trim() || null,
				bridge_id: effectiveConfig.bridgeId?.trim() || null,
				workspace_allow: parseWorkspaceAllowList(nextWorkspaceAllowText),
				allow_exec: nextAllowExec,
				allow_browser: nextAllowBrowser,
			},
			desktopIpc,
		).catch(() => {
			// Best-effort persistence
		});
	};

	const handleDesktopStartAndPair = async () => {
		if (!desktopAvailable || externalLoopbackRequired) return;
		abortPendingQuickConnect();
		manualTargetChangeSeqRef.current += 1;
		targetChangeSeqRef.current += 1;
		const startEpoch = accountEpochRef.current;
		const startTargetChangeSeq = targetChangeSeqRef.current;
		const startAccountToken = effectiveAccountToken;
		desktopPairAbortRef.current?.abort();
		const controller = new AbortController();
		desktopPairAbortRef.current = controller;
		const isPairingStillValid = (): boolean =>
			!isUnmountedRef.current &&
			!controller.signal.aborted &&
			accountEpochRef.current === startEpoch &&
			targetChangeSeqRef.current === startTargetChangeSeq &&
			desktopPairAbortRef.current === controller;
		setBusy(true);
		setStatusMessage(null);
		try {
			const res = await autoStartAndPairDesktopBridge({
				...desktopIpc,
				fetchImpl,
				persistToken: configRef.current.persistToken,
				getPersistToken: () => configRef.current.persistToken,
				workspaceAllow: parseWorkspaceAllowList(desktopWorkspaceAllow),
				allowExec: desktopAllowExec,
				allowBrowser: desktopAllowBrowser,
				relayUrl:
					config.transportMode === "relay" && config.relayUrl?.trim()
						? config.relayUrl.trim()
						: "",
				signal: controller.signal,
				shouldCommit: isPairingStillValid,
			});
			if (!isPairingStillValid()) {
				return;
			}
			if (!res.ok) {
				if (res.externalLoopbackRequired) {
					setExternalLoopbackRequired(true);
				}
				setStatusMessage(res.message);
				return;
			}
			const nextConfig: LocalBridgeConfig = {
				...configRef.current,
				transportMode: "http",
				baseUrl: res.baseUrl,
				embeddedSidecar: true,
				bridgeId: res.snapshot.bridgeId?.trim() || undefined,
				persistToken: configRef.current.persistToken,
			};
			const nextTargetKey = getLocalBridgeTargetKey(nextConfig);
			const nextPairingGen = ++pairingGenRef.current;
			invalidatePendingManagedOps();
			justPairedTargetRef.current = nextTargetKey;
			pendingPairSuccessRef.current = {
				targetKey: nextTargetKey,
				pairingGen: nextPairingGen,
				message: t("localBridge.statusDesktopStartComplete"),
			};
			setLastLocalBridgeHealth(null);
			setHealth(null);
			setAuthReadyTargetKey(null);
			clearPendingDiscoveryDraft();
			configRef.current = nextConfig;
			setConfig(nextConfig);
			saveLocalBridgeConfig(nextConfig);
			persistDesktopPermissions(
				desktopWorkspaceAllow,
				desktopAllowExec,
				desktopAllowBrowser,
				nextConfig,
			);
			setDesktopSnapshot(res.snapshot);
			setPaired(true);
			setPairAuthCheckTick((n) => n + 1);
			setEnabled(true);
			activateLocalBridgeEngine({
				baseUrl: res.baseUrl,
				fetchImpl,
				onStatus: setStatusMessage,
			});
			if (startAccountToken) {
				abortPendingAccountBind();
				const bindController = new AbortController();
				accountBindAbortRef.current = bindController;
				void bindLocalBridgeAccount({
					baseUrl: nextConfig.baseUrl,
					transportMode: nextConfig.transportMode,
					relayUrl: nextConfig.relayUrl,
					bridgeId: nextConfig.bridgeId,
					accountToken: startAccountToken,
					platform: "pc",
					fetchImpl,
					signal: bindController.signal,
				})
					.then((bindRes) => {
						if (
							bindRes.ok &&
							!bindController.signal.aborted &&
							!isUnmountedRef.current &&
							accountEpochRef.current === startEpoch
						) {
							void refreshAccountBridges();
						}
					})
					.catch(() => {})
					.finally(() => {
						if (accountBindAbortRef.current === bindController) {
							accountBindAbortRef.current = null;
						}
					});
			}
			onBridgeActivated?.();
		} finally {
			if (desktopPairAbortRef.current === controller) {
				desktopPairAbortRef.current = null;
			}
			if (
				!isUnmountedRef.current &&
				!controller.signal.aborted &&
				accountEpochRef.current === startEpoch &&
				targetChangeSeqRef.current === startTargetChangeSeq
			) {
				setBusy(false);
			}
		}
	};

	const handleDesktopStop = async () => {
		if (!desktopAvailable) return;
		abortPendingAccountBind();
		abortPendingQuickConnect();
		manualPairAbortRef.current?.abort();
		manualPairAbortRef.current = null;
		desktopPairAbortRef.current?.abort();
		desktopPairAbortRef.current = null;
		targetChangeSeqRef.current += 1;
		manualTargetChangeSeqRef.current += 1;
		invalidatePendingManagedOps();
		const startEpoch = accountEpochRef.current;
		const startTargetChangeSeq = targetChangeSeqRef.current;
		const startPairingGen = pairingGenRef.current;
		const revokeCfg = configRef.current;
		const startTargetKey = getLocalBridgeTargetKey(revokeCfg);
		if (getLocalBridgeTargetKey(loadLocalBridgeConfig()) !== startTargetKey) {
			return;
		}
		const isRevokeStillCurrent = (): boolean =>
			!isUnmountedRef.current &&
			accountEpochRef.current === startEpoch &&
			targetChangeSeqRef.current === startTargetChangeSeq &&
			pairingGenRef.current === startPairingGen &&
			getLocalBridgeTargetKey(configRef.current) === startTargetKey &&
			getLocalBridgeTargetKey(loadLocalBridgeConfig()) === startTargetKey &&
			!getLocalBridgeToken(startTargetKey);
		setBusy(true);
		setStatusMessage(null);
		try {
			const revokedOrigin = await revokeLocalBridge(
				revokeCfg.baseUrl,
				undefined,
				fetchImpl,
				{
					transportMode: revokeCfg.transportMode,
					relayUrl: revokeCfg.relayUrl,
					bridgeId: revokeCfg.bridgeId,
				},
			);
			if (!revokedOrigin || !isRevokeStillCurrent()) return;
			await stopDesktopSidecar(desktopIpc);
			if (!isRevokeStillCurrent()) return;
			pairingGenRef.current += 1;
			pendingPairSuccessRef.current = null;
			clearPendingDiscoveryDraft({ clearDiscoveryPairCode: true });
			setAuthReadyTargetKey(null);
			setDesktopSnapshot((prev) =>
				prev
					? {
							...prev,
							running: false,
							mode: externalLoopbackRequired ? "external-loopback" : "stopped",
							host: null,
							port: null,
							pairingCode: null,
						}
					: null,
			);
			setPaired(false);
			setEnabled(false);
			deactivateLocalBridgeEngine();
			onBridgeDeactivated?.();
			setStatusMessage(t("localBridge.statusDesktopStopped"));
		} finally {
			if (
				!isUnmountedRef.current &&
				accountEpochRef.current === startEpoch &&
				targetChangeSeqRef.current === startTargetChangeSeq
			) {
				setBusy(false);
			}
		}
	};

	const handleProbe = async () => {
		const targetCfg = pendingDiscoveryDraftRef.current ?? configRef.current;
		if (
			requireRemoteRelay &&
			(!isRemoteWssRelayUrl(targetCfg.relayUrl) ||
				!targetCfg.bridgeId?.trim())
		) {
			setStatusMessage(t("localBridge.mobileRemoteWssRequired"));
			return;
		}
		if (
			targetCfg.transportMode === "relay" &&
			(!targetCfg.relayUrl?.trim() || !targetCfg.bridgeId?.trim())
		) {
			setStatusMessage(t("localBridge.relayConfigRequired"));
			return;
		}
		probeAbortRef.current?.abort();
		const controller = new AbortController();
		probeAbortRef.current = controller;
		const probeSeq = ++probeSeqRef.current;
		probeBusySeqRef.current = probeSeq;
		setBusy(true);
		const probeAccountEpoch = accountEpochRef.current;
		const currentCfg = targetCfg;
		const currentTargetKey = getLocalBridgeTargetKey(currentCfg);
		const isProbingActiveConfig = isEquivalentCommittedBridgeTarget(
			currentCfg,
			configRef.current,
		);
		const isProspectiveDraftProbe =
			(pendingDiscoveryDraftRef.current !== null || paired) &&
			!isProbingActiveConfig;
		const activeToken = getLocalBridgeToken(currentTargetKey);
		const isProbeStillCurrent = (): boolean => {
			const latestTarget =
				pendingDiscoveryDraftRef.current ?? configRef.current;
			return (
				!isUnmountedRef.current &&
				probeSeq === probeSeqRef.current &&
				accountEpochRef.current === probeAccountEpoch &&
				getLocalBridgeTargetKey(latestTarget) === currentTargetKey &&
				(latestTarget.transportMode ?? "http") ===
					(currentCfg.transportMode ?? "http") &&
				(!activeToken || getLocalBridgeToken(currentTargetKey) === activeToken)
			);
		};
		setStatusMessage(null);
		try {
			if (paired && isProbingActiveConfig && !activeToken) {
				invalidateLocalBridgeSession();
				return;
			}
			if (paired && isProbingActiveConfig && activeToken) {
				const [res, adaptersRes] = await Promise.all([
					probeLocalBridge(currentCfg.baseUrl, fetchImpl, {
						transportMode: currentCfg.transportMode,
						relayUrl: currentCfg.relayUrl,
						bridgeId: currentCfg.bridgeId,
						signal: controller.signal,
					}),
					fetchLocalBridgeAdapters(currentCfg.baseUrl, {
						fetchImpl,
						token: activeToken,
					}),
				]);
				if (!isProbeStillCurrent()) return;
				if (adaptersRes.unauthorized) {
					invalidateLocalBridgeSession({
						errorHealth: { ok: false, error: "unauthorized" },
						targetKey: currentTargetKey,
					});
					setStatusMessage(
						localizeBridgeError(
							"unauthorized",
							t,
							"localBridge.statusProbeFailedFallback",
						),
					);
					return;
				}
				if (!adaptersRes.ok) {
					setAuthReadyTargetKey(null);
					const failedHealth: LocalBridgeHealth =
						!res.ok && !adaptersRes.status && res.error
							? res
							: {
									ok: false,
									error: adaptersRes.status
										? `HTTP ${adaptersRes.status}`
										: "adapters_unavailable",
								};
					setLastLocalBridgeHealth(failedHealth, currentTargetKey);
					setHealth(failedHealth);
					setStatusMessage(
						failedHealth.error
							? localizeBridgeError(
									failedHealth.error,
									t,
									"localBridge.statusProbeFailedFallback",
								)
							: t("localBridge.statusProbeFailedFallback"),
					);
					return;
				}
				setHealth(res);
				setAuthReadyTargetKey(res.ok ? currentTargetKey : null);
				if (res.ok && Array.isArray(res.adapters) && res.adapters.length > 0) {
					setDynamicAdapters(res.adapters);
				}
				if (adaptersRes.adapters.length > 0) {
					setDynamicAdapters(adaptersRes.adapters);
					applyAdapterFallback(adaptersRes.adapters);
				}
				if (res.ok) {
					setModelsFetchTick((n) => n + 1);
					void Promise.all([
						fetchLocalBridgeHardware(currentCfg.baseUrl, fetchImpl),
						probeLocalBridgeCapabilities({
							baseUrl: currentCfg.baseUrl,
							fetchImpl,
							token: activeToken,
						}),
						fetchManagedLocalLlmCatalog(currentCfg.baseUrl, {
							fetchImpl,
							token: activeToken,
						}),
						fetchManagedLocalLlmStatus(currentCfg.baseUrl, {
							fetchImpl,
							token: activeToken,
						}),
					]).then(([hw, caps, catRes, statusRes]) => {
						if (!isProbeStillCurrent()) return;
						setHardware(hw);
						setCapabilities(caps);
						if (!catRes.supported || !statusRes.supported) {
							setManagedSupported(false);
						} else {
							if (catRes.ok) {
								setManagedSupported(true);
								setManagedCatalog(catRes.data);
							}
							if (statusRes.ok) {
								setManagedSupported(true);
								setManagedStatus(statusRes.status);
							}
						}
					});
				} else {
					setStatusMessage(
						res.error
							? localizeBridgeError(
									res.error,
									t,
									"localBridge.statusProbeFailedFallback",
								)
							: t("localBridge.statusProbeFailedFallback"),
					);
				}
				return;
			}
			const res = await probeLocalBridge(currentCfg.baseUrl, fetchImpl, {
				transportMode: currentCfg.transportMode,
				relayUrl: currentCfg.relayUrl,
				bridgeId: currentCfg.bridgeId,
				signal: controller.signal,
				...(isProspectiveDraftProbe ? { isolated: true } : {}),
			});
			if (!isProbeStillCurrent()) return;
			if (isProspectiveDraftProbe) {
				setDraftProbeHealth(res);
			} else {
				setHealth(res);
				if (res.ok && Array.isArray(res.adapters) && res.adapters.length > 0) {
					setDynamicAdapters(res.adapters);
				}
			}
			if (!res.ok) {
				setStatusMessage(
					res.error
						? localizeBridgeError(
								res.error,
								t,
								"localBridge.statusProbeFailedFallback",
							)
						: t("localBridge.statusProbeFailedFallback"),
				);
			}
		} finally {
			if (probeAbortRef.current === controller) {
				probeAbortRef.current = null;
			}
			if (probeBusySeqRef.current === probeSeq) {
				probeBusySeqRef.current = null;
				if (!isUnmountedRef.current) {
					setBusy(false);
				}
			}
		}
	};

	const handleRefreshManagedCatalog = async () => {
		if (!pairedRef.current) return;
		const startOpSeq = managedOpSeqRef.current;
		const startEpoch = accountEpochRef.current;
		const startPairingGen = pairingGenRef.current;
		const startTokenGen = getLocalBridgeTokenGeneration();
		const startCfg = configRef.current;
		const startTargetKey = getLocalBridgeTargetKey(startCfg);
		const startToken = getLocalBridgeToken(startTargetKey);
		if (!startToken) return;
		const isManagedOpStillValid = (): boolean =>
			!isUnmountedRef.current &&
			pairedRef.current &&
			managedOpSeqRef.current === startOpSeq &&
			accountEpochRef.current === startEpoch &&
			pairingGenRef.current === startPairingGen &&
			getLocalBridgeTokenGeneration() === startTokenGen &&
			getLocalBridgeTargetKey(configRef.current) === startTargetKey &&
			getLocalBridgeToken(startTargetKey) === startToken;
		setManagedBusy(true);
		try {
			const res = await fetchManagedLocalLlmCatalog(startCfg.baseUrl, {
				refresh: true,
				fetchImpl,
			});
			if (!isManagedOpStillValid()) return;
			if (res.ok) {
				setManagedSupported(true);
				setManagedCatalog(res.data);
			} else if (!res.supported) {
				setManagedSupported(false);
			} else if (res.error) {
				setStatusMessage(localizeBridgeError(res.error, t));
			}
		} finally {
			if (isManagedOpStillValid()) {
				setManagedBusy(false);
			}
		}
	};

	const handleLlmGpuIndexChange = (nextGpuIndex: number | undefined) => {
		const next = updateConfig({
			llmGpuIndex: nextGpuIndex,
		});
		if (paired) {
			const token = getLocalBridgeToken(getLocalBridgeTargetKey(next));
			if (token && next.baseUrl.trim()) {
				syncAgentWorkerBridgeConfig({
					baseUrl: next.baseUrl,
					token,
					...(next.transportMode === "relay"
						? {
								transportMode: next.transportMode,
								...(next.relayUrl ? { relayUrl: next.relayUrl } : {}),
								...(next.bridgeId ? { bridgeId: next.bridgeId } : {}),
							}
						: {}),
					llmGpuIndex: nextGpuIndex,
				});
			} else {
				syncAgentWorkerBridgeConfig();
			}
		}
	};

	const handleStartManagedModel = async (modelId: string) => {
		const startOpSeq = managedOpSeqRef.current;
		const startEpoch = accountEpochRef.current;
		const startPairingGen = pairingGenRef.current;
		const startTokenGen = getLocalBridgeTokenGeneration();
		const startCfg = configRef.current;
		const startTargetKey = getLocalBridgeTargetKey(startCfg);
		const startToken = getLocalBridgeToken(startTargetKey);
		if (!pairedRef.current || !startToken) return;
		const isManagedOpStillValid = (): boolean =>
			!isUnmountedRef.current &&
			pairedRef.current &&
			managedOpSeqRef.current === startOpSeq &&
			accountEpochRef.current === startEpoch &&
			pairingGenRef.current === startPairingGen &&
			getLocalBridgeTokenGeneration() === startTokenGen &&
			getLocalBridgeTargetKey(configRef.current) === startTargetKey &&
			getLocalBridgeToken(startTargetKey) === startToken;
		setManagedBusy(true);
		managedStartInitiatedRef.current = true;
		if (startCfg.adapter !== "local-openai") {
			updateConfig({ adapter: "local-openai" });
		}
		try {
			const res = await startManagedLocalLlm(modelId, {
				baseUrl: startCfg.baseUrl,
				gpuIndex: startCfg.llmGpuIndex,
				fetchImpl,
			});
			if (!isManagedOpStillValid()) return;
			if (res.status) {
				setManagedStatus(res.status);
			} else if (res.ok) {
				const st = await fetchManagedLocalLlmStatus(startCfg.baseUrl, {
					fetchImpl,
				});
				if (!isManagedOpStillValid()) return;
				if (st.ok) setManagedStatus(st.status);
			}
			if (!res.ok && res.error) {
				managedStartInitiatedRef.current = false;
				setStatusMessage(localizeBridgeError(res.error, t));
			}
		} finally {
			if (isManagedOpStillValid()) {
				setManagedBusy(false);
			}
		}
	};

	const handleStopManagedModel = async () => {
		const startOpSeq = managedOpSeqRef.current;
		const startEpoch = accountEpochRef.current;
		const startPairingGen = pairingGenRef.current;
		const startTokenGen = getLocalBridgeTokenGeneration();
		const startCfg = configRef.current;
		const startTargetKey = getLocalBridgeTargetKey(startCfg);
		const startToken = getLocalBridgeToken(startTargetKey);
		if (!pairedRef.current || !startToken) return;
		const isManagedOpStillValid = (): boolean =>
			!isUnmountedRef.current &&
			pairedRef.current &&
			managedOpSeqRef.current === startOpSeq &&
			accountEpochRef.current === startEpoch &&
			pairingGenRef.current === startPairingGen &&
			getLocalBridgeTokenGeneration() === startTokenGen &&
			getLocalBridgeTargetKey(configRef.current) === startTargetKey &&
			getLocalBridgeToken(startTargetKey) === startToken;
		setManagedStopping(true);
		setManagedBusy(true);
		if (stopRefreshTimerRef.current !== null) {
			clearTimeout(stopRefreshTimerRef.current);
			stopRefreshTimerRef.current = null;
		}
		try {
			const res = await stopManagedLocalLlm({
				baseUrl: startCfg.baseUrl,
				fetchImpl,
			});
			if (!isManagedOpStillValid()) return;
			if (res.status) {
				setManagedStatus(res.status);
			} else if (res.ok) {
				const st = await fetchManagedLocalLlmStatus(startCfg.baseUrl, {
					fetchImpl,
				});
				if (!isManagedOpStillValid()) return;
				if (st.ok) setManagedStatus(st.status);
			}
			if (!res.ok && res.error) {
				setStatusMessage(localizeBridgeError(res.error, t));
			}
		} finally {
			if (isManagedOpStillValid()) {
				setManagedStopping(false);
				setManagedBusy(false);
			}
		}
		if (!isManagedOpStillValid()) return;
		void refreshManagedHardwareAndCatalog();
		stopRefreshTimerRef.current = setTimeout(() => {
			stopRefreshTimerRef.current = null;
			if (!isManagedOpStillValid()) return;
			void refreshManagedHardwareAndCatalog();
		}, 1500);
	};

	const handleCancelManagedDownload = async () => {
		const startOpSeq = managedOpSeqRef.current;
		const startEpoch = accountEpochRef.current;
		const startPairingGen = pairingGenRef.current;
		const startTokenGen = getLocalBridgeTokenGeneration();
		const startCfg = configRef.current;
		const startTargetKey = getLocalBridgeTargetKey(startCfg);
		const startToken = getLocalBridgeToken(startTargetKey);
		if (!pairedRef.current || !startToken) return;
		const isManagedOpStillValid = (): boolean =>
			!isUnmountedRef.current &&
			pairedRef.current &&
			managedOpSeqRef.current === startOpSeq &&
			accountEpochRef.current === startEpoch &&
			pairingGenRef.current === startPairingGen &&
			getLocalBridgeTokenGeneration() === startTokenGen &&
			getLocalBridgeTargetKey(configRef.current) === startTargetKey &&
			getLocalBridgeToken(startTargetKey) === startToken;
		setManagedBusy(true);
		try {
			const res = await cancelManagedLocalLlmDownload({
				baseUrl: startCfg.baseUrl,
				fetchImpl,
			});
			if (!isManagedOpStillValid()) return;
			if (res.status) {
				setManagedStatus(res.status);
			} else if (res.ok) {
				const st = await fetchManagedLocalLlmStatus(startCfg.baseUrl, {
					fetchImpl,
				});
				if (!isManagedOpStillValid()) return;
				if (st.ok) setManagedStatus(st.status);
			}
		} finally {
			if (isManagedOpStillValid()) {
				setManagedBusy(false);
			}
		}
		if (!isManagedOpStillValid()) return;
		void refreshManagedHardwareAndCatalog();
	};

	const handleDeleteManagedModel = async (m: ManagedLocalLlmCatalogItem) => {
		const confirmed =
			typeof window !== "undefined" && typeof window.confirm === "function"
				? window.confirm(
						t("localBridge.managedDeleteConfirm", { label: m.label }),
					)
				: true;
		if (!confirmed) return;
		const startOpSeq = managedOpSeqRef.current;
		const startEpoch = accountEpochRef.current;
		const startPairingGen = pairingGenRef.current;
		const startTokenGen = getLocalBridgeTokenGeneration();
		const startCfg = configRef.current;
		const startTargetKey = getLocalBridgeTargetKey(startCfg);
		const startToken = getLocalBridgeToken(startTargetKey);
		if (!pairedRef.current || !startToken) return;
		const isManagedOpStillValid = (): boolean =>
			!isUnmountedRef.current &&
			pairedRef.current &&
			managedOpSeqRef.current === startOpSeq &&
			accountEpochRef.current === startEpoch &&
			pairingGenRef.current === startPairingGen &&
			getLocalBridgeTokenGeneration() === startTokenGen &&
			getLocalBridgeTargetKey(configRef.current) === startTargetKey &&
			getLocalBridgeToken(startTargetKey) === startToken;
		setManagedDeletingModelId(m.id);
		setManagedBusy(true);
		setStatusMessage(null);
		try {
			const res = await deleteManagedLocalLlmModel(m.id, {
				baseUrl: startCfg.baseUrl,
				fetchImpl,
			});
			if (!isManagedOpStillValid()) return;
			if (res.status) {
				setManagedStatus(res.status);
			}
			if (!res.supported) {
				setStatusMessage(t("localBridge.managedDeleteUnsupported"));
				return;
			}
			if (!res.ok) {
				setStatusMessage(
					localizeBridgeError(res.error ?? "delete_failed", t),
				);
				return;
			}
			await refreshManagedHardwareAndCatalog();
		} finally {
			if (isManagedOpStillValid()) {
				setManagedDeletingModelId(null);
				setManagedBusy(false);
			}
		}
	};

	const handlePair = async () => {
		const trimmed = pairCode.trim();
		if (!trimmed) return;
		const targetCfg = pendingDiscoveryDraftRef.current ?? configRef.current;
		if (
			requireRemoteRelay &&
			(!isRemoteWssRelayUrl(targetCfg.relayUrl) ||
				!targetCfg.bridgeId?.trim())
		) {
			setStatusMessage(t("localBridge.mobileRemoteWssRequired"));
			return;
		}
		if (
			targetCfg.transportMode === "relay" &&
			(!targetCfg.relayUrl?.trim() || !targetCfg.bridgeId?.trim())
		) {
			setStatusMessage(t("localBridge.relayConfigRequired"));
			return;
		}
		abortPendingQuickConnect();
		manualTargetChangeSeqRef.current += 1;
		targetChangeSeqRef.current += 1;
		const startEpoch = accountEpochRef.current;
		const startTargetChangeSeq = targetChangeSeqRef.current;
		const startAccountToken = effectiveAccountToken;
		const pairCfg = targetCfg;
		const pairTargetKey = getLocalBridgeTargetKey(pairCfg);
		const preserveEmbeddedHttp =
			pairCfg.transportMode !== "relay" &&
			configRef.current.transportMode !== "relay" &&
			configRef.current.embeddedSidecar === true &&
			normalizeBaseUrl(pairCfg.baseUrl) ===
				normalizeBaseUrl(configRef.current.baseUrl);
		const commitCfg: LocalBridgeConfig = {
			...pairCfg,
			...(pairCfg.transportMode === "relay"
				? { embeddedSidecar: undefined }
				: preserveEmbeddedHttp
					? {
							embeddedSidecar: true,
							bridgeId: configRef.current.bridgeId,
						}
					: { embeddedSidecar: false, bridgeId: undefined }),
			persistToken: configRef.current.persistToken,
		};
		manualPairAbortRef.current?.abort();
		const controller = new AbortController();
		manualPairAbortRef.current = controller;
		const isPairingStillValid = (): boolean =>
			!isUnmountedRef.current &&
			!controller.signal.aborted &&
			accountEpochRef.current === startEpoch &&
			targetChangeSeqRef.current === startTargetChangeSeq &&
			manualPairAbortRef.current === controller;
		setBusy(true);
		setStatusMessage(null);
		try {
			const res = await pairLocalBridge(pairCfg.baseUrl, trimmed, {
				persistToken: configRef.current.persistToken,
				getPersistToken: () => configRef.current.persistToken,
				fetchImpl,
				transportMode: pairCfg.transportMode,
				relayUrl: pairCfg.relayUrl,
				bridgeId: pairCfg.bridgeId,
				signal: controller.signal,
				shouldCommit: isPairingStillValid,
				commitConfig: commitCfg,
			});
			if (!isPairingStillValid()) {
				return;
			}
			if (res.ok) {
				const committedCfg: LocalBridgeConfig = {
					...commitCfg,
					persistToken: configRef.current.persistToken,
				};
				const nextPairingGen = ++pairingGenRef.current;
				invalidatePendingManagedOps();
				justPairedTargetRef.current = pairTargetKey;
				pendingPairSuccessRef.current = {
					targetKey: pairTargetKey,
					pairingGen: nextPairingGen,
					message: t("localBridge.statusPairComplete"),
				};
				setLastLocalBridgeHealth(null);
				setHealth(null);
				setAuthReadyTargetKey(null);
				clearPendingDiscoveryDraft();
				configRef.current = committedCfg;
				setConfig(committedCfg);
				setPaired(true);
				setPairAuthCheckTick((n) => n + 1);
				discoveryPairCodeRef.current = null;
				setPairCode("");
				setEnabled(true);
				persistDesktopPermissions(
					desktopWorkspaceAllow,
					desktopAllowExec,
					desktopAllowBrowser,
					committedCfg,
				);
				activateLocalBridgeEngine({
					baseUrl: committedCfg.baseUrl,
					fetchImpl,
					onStatus: setStatusMessage,
				});
				if (startAccountToken) {
					abortPendingAccountBind();
					const bindController = new AbortController();
					accountBindAbortRef.current = bindController;
					void bindLocalBridgeAccount({
						baseUrl: committedCfg.baseUrl,
						transportMode: committedCfg.transportMode,
						relayUrl: committedCfg.relayUrl,
						bridgeId: committedCfg.bridgeId,
						accountToken: startAccountToken,
						platform: desktopAvailable ? "pc" : "web",
						fetchImpl,
						signal: bindController.signal,
					})
						.then((bindRes) => {
							if (
								bindRes.ok &&
								!bindController.signal.aborted &&
								!isUnmountedRef.current &&
								accountEpochRef.current === startEpoch
							) {
								void refreshAccountBridges();
							}
						})
						.catch(() => {})
						.finally(() => {
							if (accountBindAbortRef.current === bindController) {
								accountBindAbortRef.current = null;
							}
						});
				}
				onBridgeActivated?.();
			} else {
				setStatusMessage(
					res.error
						? localizeBridgeError(
								res.error,
								t,
								"localBridge.statusPairFailedFallback",
							)
						: t("localBridge.statusPairFailedFallback"),
				);
			}
		} finally {
			if (manualPairAbortRef.current === controller) {
				manualPairAbortRef.current = null;
			}
			if (
				!isUnmountedRef.current &&
				!controller.signal.aborted &&
				accountEpochRef.current === startEpoch &&
				targetChangeSeqRef.current === startTargetChangeSeq
			) {
				setBusy(false);
			}
		}
	};

	const handleRevoke = async () => {
		abortPendingAccountBind();
		abortPendingQuickConnect();
		manualPairAbortRef.current?.abort();
		manualPairAbortRef.current = null;
		desktopPairAbortRef.current?.abort();
		desktopPairAbortRef.current = null;
		targetChangeSeqRef.current += 1;
		manualTargetChangeSeqRef.current += 1;
		invalidatePendingManagedOps();
		const startEpoch = accountEpochRef.current;
		const startTargetChangeSeq = targetChangeSeqRef.current;
		const startPairingGen = pairingGenRef.current;
		const revokeCfg = configRef.current;
		const startTargetKey = getLocalBridgeTargetKey(revokeCfg);
		if (getLocalBridgeTargetKey(loadLocalBridgeConfig()) !== startTargetKey) {
			return;
		}
		const isRevokeStillCurrent = (): boolean =>
			!isUnmountedRef.current &&
			accountEpochRef.current === startEpoch &&
			targetChangeSeqRef.current === startTargetChangeSeq &&
			pairingGenRef.current === startPairingGen &&
			getLocalBridgeTargetKey(configRef.current) === startTargetKey &&
			getLocalBridgeTargetKey(loadLocalBridgeConfig()) === startTargetKey &&
			!getLocalBridgeToken(startTargetKey);
		setBusy(true);
		setStatusMessage(null);
		try {
			const revokedOrigin = await revokeLocalBridge(
				revokeCfg.baseUrl,
				undefined,
				fetchImpl,
				{
					transportMode: revokeCfg.transportMode,
					relayUrl: revokeCfg.relayUrl,
					bridgeId: revokeCfg.bridgeId,
				},
			);
			if (!revokedOrigin || !isRevokeStillCurrent()) return;
			pairingGenRef.current += 1;
			pendingPairSuccessRef.current = null;
			clearPendingDiscoveryDraft({ clearDiscoveryPairCode: true });
			setAuthReadyTargetKey(null);
			setPaired(false);
			setEnabled(false);
			deactivateLocalBridgeEngine();
			onBridgeDeactivated?.();
			setStatusMessage(t("localBridge.statusUnpaired"));
		} finally {
			if (
				!isUnmountedRef.current &&
				accountEpochRef.current === startEpoch &&
				targetChangeSeqRef.current === startTargetChangeSeq
			) {
				setBusy(false);
			}
		}
	};

	const handleToggleEngine = (nextEnabled: boolean) => {
		setEnabled(nextEnabled);
		if (nextEnabled) {
			saveLocalBridgeConfig(config);
			activateLocalBridgeEngine({
				baseUrl: config.baseUrl,
				fetchImpl,
				onStatus: setStatusMessage,
			});
			onBridgeActivated?.();
		} else {
			deactivateLocalBridgeEngine();
			onBridgeDeactivated?.();
		}
	};

	const handleCopyManualCommand = async () => {
		try {
			const clipboard =
				typeof navigator !== "undefined" ? navigator.clipboard : undefined;
			if (!clipboard || typeof clipboard.writeText !== "function") {
				setStatusMessage(t("localBridge.clipboardUnsupported"));
				return;
			}
			await clipboard.writeText(getManualBridgeRunCmd());
			setCopiedManual(true);
			if (copyTimerRef.current) {
				clearTimeout(copyTimerRef.current);
			}
			copyTimerRef.current = setTimeout(() => {
				setCopiedManual(false);
			}, 2000);
		} catch {
			setStatusMessage(t("localBridge.clipboardFailed"));
		}
	};

	const handleExecutionModeChange = (nextMode: LocalBridgeExecutionMode) => {
		adapterIsUntouchedDefaultRef.current = false;
		setAdapterAutoSwitchNotice(null);
		if (nextMode === "remote-ssh") {
			if (config.adapter !== "ssh") {
				setLastLocalAdapter(config.adapter);
			}
			updateConfig({ adapter: "ssh" });
		} else {
			updateConfig({ adapter: lastLocalAdapter });
		}
	};

	const handleAiEngineChange = (nextAdapter: LocalAiEngineAdapter) => {
		adapterIsUntouchedDefaultRef.current = false;
		setAdapterAutoSwitchNotice(null);
		setLastLocalAdapter(nextAdapter);
		setCustomModelMode(false);
		const nextAdapterInfo =
			dynamicAdapters.find((a) => a.id === nextAdapter) ??
			health?.adapters?.find((a) => a.id === nextAdapter);
		const nextSupportedEfforts: LocalBridgeReasoningEffort[] =
			nextAdapterInfo?.supportedEfforts !== undefined
				? nextAdapterInfo.supportedEfforts
				: nextAdapter === "agy" || nextAdapter === "codex"
					? ["low", "medium", "high", "xhigh"]
					: nextAdapter === "claude" || nextAdapter === "local-openai"
						? ["low", "medium", "high"]
						: [];
		const nextReasoningEffort =
			config.reasoningEffort &&
			nextSupportedEfforts.includes(config.reasoningEffort)
				? config.reasoningEffort
				: undefined;
		const nextEndpoint =
			nextAdapter === "local-openai" ? config.endpoint : undefined;
		updateBrainRoutingConfig({
			adapter: nextAdapter,
			model: "",
			reasoningEffort: nextReasoningEffort,
			endpoint: nextEndpoint,
		});
	};

	const isAuthReady = authReadyTargetKey === targetKey;
	const isLiveConnected = paired && health?.ok === true && isAuthReady;
	const isLiveUnreachable = paired && health !== null && !health.ok;
	const isProbingLiveHealth = paired && !isLiveConnected && !isLiveUnreachable;
	const isShowingDraftTarget = pendingDiscoveryDraft !== null;
	const displayedHealth = isShowingDraftTarget ? draftProbeHealth : health;
	const activeFormTarget = pendingDiscoveryDraft ?? config;
	const isIncompleteRelayTarget =
		activeFormTarget.transportMode === "relay" &&
		(!activeFormTarget.relayUrl?.trim() ||
			!activeFormTarget.bridgeId?.trim());
	const disableIncompleteRelayControls =
		isIncompleteRelayTarget &&
		(!requireRemoteRelay || pendingDiscoveryDraft !== null);
	const displayedHealthIsPaired = !isShowingDraftTarget && paired;

	return (
		<section
			className="local-bridge-settings"
			data-testid="local-bridge-settings-section"
		>
			{!embeddedInBrain && (
				<div className="settings-section-divider">
					<span>{t("localBridge.sectionTitle")}</span>
				</div>
			)}

			{isLiveConnected ? (
				<div
					className="naia-bridge-status-row"
					data-testid={
						!showConnectionSteps ? "local-bridge-brain-status" : undefined
					}
				>
					<span
						className="naia-bridge-status-pill naia-bridge-status-pill--connected"
						data-testid="local-bridge-connected-pill"
					>
						<span className="naia-bridge-status-dot" aria-hidden="true" />
						{t("localBridge.connectedPill")}
					</span>
				</div>
			) : (
				<div
					className="naia-bridge-status-row"
					data-testid={
						!showConnectionSteps && paired
							? "local-bridge-brain-status"
							: undefined
					}
				>
					<span
						className="naia-bridge-status-pill naia-bridge-status-pill--disconnected"
						data-testid="local-bridge-disconnected-pill"
					>
						<span className="naia-bridge-status-dot" aria-hidden="true" />
						{isProbingLiveHealth
							? t("localBridge.checkingPill")
							: isLiveUnreachable
								? t("localBridge.unreachablePill")
								: t("localBridge.disconnectedPill")}
					</span>
					{!showConnectionSteps && isLiveUnreachable && (
						<button
							type="button"
							className="btn-secondary"
							data-testid="local-bridge-brain-recheck-btn"
							disabled={busy}
							onClick={() => void handleProbe()}
						>
							{t("localBridge.probeButton")}
						</button>
					)}
				</div>
			)}
			{!showConnectionSteps && isLiveUnreachable && health && (
				<div
					className="settings-hint"
					role="status"
					data-testid="local-bridge-brain-health-error"
				>
					{t("localBridge.healthDisconnected", {
						error: health.error
							? localizeBridgeError(
									health.error,
									t,
									"localBridge.healthNoResponse",
								)
							: t("localBridge.healthNoResponse"),
					})}
				</div>
			)}

			{showConnectionSteps && (
				<>
			{accountSnapshot && accountSnapshot.bridges.length > 0 && (
				<div
					className="local-bridge-desktop-card"
					data-testid="account-bridge-quick-connect"
					style={{ marginBottom: 16 }}
				>
					<div
						style={{
							display: "flex",
							alignItems: "center",
							justifyContent: "space-between",
							gap: 8,
							marginBottom: 6,
						}}
					>
						<strong>{t("localBridge.accountBridgeCardTitle")}</strong>
						<button
							type="button"
							className="btn-secondary"
							data-testid="account-bridge-refresh-btn"
							data-track-id="web.local-bridge.account-refresh"
							disabled={accountBridgeBusy}
							aria-busy={accountBridgeLoading}
							onClick={() => void refreshAccountBridges()}
						>
							{t("localBridge.accountBridgeRefresh")}
						</button>
					</div>
					<div className="settings-hint" style={{ marginBottom: 10 }}>
						{t("localBridge.accountBridgeCardSubtitle")}
					</div>
					<div
						role="radiogroup"
						aria-label={t("localBridge.accountBridgeCardTitle")}
						style={{ display: "flex", flexDirection: "column", gap: 6, marginBottom: 12 }}
					>
						{accountSnapshot.bridges.map((bridge, index) => {
							const activeBridgeId =
								selectedAccountBridgeId || accountSnapshot.masterBridgeId;
							const hasActiveMatch = accountSnapshot.bridges.some(
								(b) => b.bridgeId === activeBridgeId,
							);
							const isSelected = activeBridgeId === bridge.bridgeId;
							const isTabStop = isSelected || (!hasActiveMatch && index === 0);
							const isMaster =
								bridge.bridgeId === accountSnapshot.masterBridgeId ||
								bridge.role === "master";
							return (
								<button
									key={bridge.bridgeId}
									type="button"
									role="radio"
									aria-checked={isSelected}
									tabIndex={isTabStop ? 0 : -1}
									data-testid={`account-bridge-item-${bridge.bridgeId}`}
									data-track-id="web.local-bridge.account-select-device"
									data-pii-exclude="true"
									onClick={() => setSelectedAccountBridgeId(bridge.bridgeId)}
									onKeyDown={(event) => {
										const bridges = accountSnapshot.bridges;
										if (bridges.length <= 1) return;
										let nextIndex = -1;
										if (
											event.key === "ArrowDown" ||
											event.key === "ArrowRight"
										) {
											nextIndex = (index + 1) % bridges.length;
										} else if (
											event.key === "ArrowUp" ||
											event.key === "ArrowLeft"
										) {
											nextIndex =
												(index - 1 + bridges.length) % bridges.length;
										} else if (event.key === "Home") {
											nextIndex = 0;
										} else if (event.key === "End") {
											nextIndex = bridges.length - 1;
										} else {
											return;
										}
										event.preventDefault();
										const target = bridges[nextIndex];
										if (!target) return;
										setSelectedAccountBridgeId(target.bridgeId);
										const radioGroup = event.currentTarget.closest(
											'[role="radiogroup"]',
										);
										const radios = radioGroup?.querySelectorAll<HTMLElement>(
											'[role="radio"]',
										);
										radios?.[nextIndex]?.focus();
									}}
									style={{
										display: "flex",
										alignItems: "center",
										justifyContent: "space-between",
										flexWrap: "wrap",
										gap: 8,
										maxWidth: "100%",
										overflow: "hidden",
										padding: "8px 10px",
										borderRadius: 8,
										border: isSelected
											? "2px solid var(--accent-color, #6366f1)"
											: "1px solid var(--border-color, rgba(255,255,255,0.14))",
										background: isSelected
											? "rgba(99, 102, 241, 0.12)"
											: "transparent",
										color: "inherit",
										textAlign: "left",
										cursor: "pointer",
									}}
								>
									<span
										style={{
											fontWeight: 600,
											minWidth: 0,
											overflowWrap: "anywhere",
											wordBreak: "break-word",
										}}
									>
										{formatAccountBridgeLabel(
											bridge,
											t("localBridge.unnamedBridgeDevice"),
										)}
									</span>
									<span
										style={{
											display: "inline-flex",
											alignItems: "center",
											gap: 6,
											fontSize: scaledFontSize(12),
										}}
									>
										<span>
											{bridge.online
												? t("localBridge.accountBridgeOnline")
												: t("localBridge.accountBridgeOffline")}
										</span>
										<span>·</span>
										<span>
											{isMaster
												? t("localBridge.accountBridgeMasterBadge")
												: t("localBridge.accountBridgeStandbyBadge")}
										</span>
									</span>
								</button>
							);
						})}
					</div>
					<div className="settings-row">
						<button
							type="button"
							className="settings-btn-primary"
							data-testid="account-bridge-connect-btn"
							data-track-id="web.local-bridge.account-quick-connect"
							disabled={accountBridgeBusy || busy}
							onClick={() => void handleAccountQuickConnect()}
						>
							{accountBridgeBusy
								? t("localBridge.accountQuickConnecting")
								: t("localBridge.accountQuickConnectButton")}
						</button>
					</div>
					{accountBridgeError && (
						<div
							className="settings-hint"
							role="alert"
							data-testid="account-bridge-connect-error"
							style={{ marginTop: 8 }}
						>
							{accountBridgeError}
						</div>
					)}
				</div>
			)}

			<div
				className="settings-field local-bridge-install-guide"
				data-testid="local-bridge-install-guide"
			>
				<div
					className="local-bridge-step-title"
					data-testid="local-bridge-step-1"
				>
					{t("localBridge.step1Title")}
				</div>

				{desktopAvailable ? (
					<div
						className="settings-field"
						data-testid="local-bridge-desktop-section"
					>
						<div className="settings-row">
							<button
								type="button"
								className="settings-btn-primary"
								data-testid="local-bridge-desktop-start-btn"
								disabled={busy || externalLoopbackRequired}
								onClick={() => void handleDesktopStartAndPair()}
							>
								{t("localBridge.desktopStart")}
							</button>
							<button
								type="button"
								className="btn-secondary"
								data-testid="local-bridge-desktop-stop-btn"
								disabled={busy}
								onClick={() => void handleDesktopStop()}
							>
								{t("localBridge.desktopStop")}
							</button>
						</div>
						{!externalLoopbackRequired && (
							<div
								className="settings-field"
								data-testid="local-bridge-desktop-permissions"
							>
								<label htmlFor="local-bridge-desktop-workspace-allow">
									{t("localBridge.desktopWorkspaceAllow")}
								</label>
								<input
									id="local-bridge-desktop-workspace-allow"
									type="text"
									data-testid="local-bridge-desktop-workspace-allow"
									value={desktopWorkspaceAllow}
									placeholder={t("localBridge.desktopWorkspaceAllowPlaceholder")}
									onChange={(e) => {
										const next = e.target.value;
										setDesktopWorkspaceAllow(next);
										persistDesktopPermissions(
											next,
											desktopAllowExec,
											desktopAllowBrowser,
										);
									}}
								/>
								<label className="settings-checkbox-row">
									<input
										type="checkbox"
										data-ui-control="switch"
										data-testid="local-bridge-desktop-allow-exec"
										checked={desktopAllowExec}
										onChange={(e) => {
											const next = e.target.checked;
											setDesktopAllowExec(next);
											persistDesktopPermissions(
												desktopWorkspaceAllow,
												next,
												desktopAllowBrowser,
											);
										}}
									/>
									<span>{t("localBridge.desktopAllowExec")}</span>
								</label>
								<label className="settings-checkbox-row">
									<input
										type="checkbox"
										data-ui-control="switch"
										data-testid="local-bridge-desktop-allow-browser"
										checked={desktopAllowBrowser}
										onChange={(e) => {
											const next = e.target.checked;
											setDesktopAllowBrowser(next);
											persistDesktopPermissions(
												desktopWorkspaceAllow,
												desktopAllowExec,
												next,
											);
										}}
									/>
									<span>{t("localBridge.desktopAllowBrowser")}</span>
								</label>
							</div>
						)}
						{externalLoopbackRequired && (
							<div
								className="settings-hint"
								data-testid="local-bridge-mas-notice"
							>
								{t("localBridge.masSandboxNotice")}
							</div>
						)}
						{desktopSnapshot?.running && (
							<div
								className="settings-hint"
								data-testid="local-bridge-desktop-status"
							>
								{t("localBridge.desktopRunning")}
							</div>
						)}
					</div>
				) : (
					<div
						className="local-bridge-desktop-card"
						data-testid="local-bridge-desktop-download-note"
					>
						<strong>{t("localBridge.desktopRecommendTitle")}</strong>
						<div>
							{t("localBridge.desktopRecommendBody")}{" "}
							<a
								href={naiaWebUrl("download", NAIA_WEB_BASE_URL)}
								target="_blank"
								rel="noopener noreferrer"
							>
								{t("localBridge.desktopDownload")}
							</a>
						</div>
					</div>
				)}

				<div className="local-bridge-manual-collapsible">
					<button
						type="button"
						className="local-bridge-manual-toggle"
						data-testid="local-bridge-manual-toggle"
						aria-expanded={manualOpen}
						aria-controls="local-bridge-manual-panel"
						onClick={() => setManualOpen((prev) => !prev)}
					>
						<span>{t("localBridge.manualToggle")}</span>
						<span aria-hidden="true">{manualOpen ? "▾" : "▸"}</span>
					</button>
					{manualOpen && (
						<div
							id="local-bridge-manual-panel"
							className="local-bridge-manual-panel"
							data-testid="local-bridge-manual-panel"
						>
							<div className="settings-hint">
								{t("localBridge.manualHelpPrefix")}{" "}
								<strong>{trUi("shellUi.pair")}</strong>
								{t("localBridge.manualHelpSuffix")}
							</div>
							<div className="local-bridge-code-block">
								<div className="local-bridge-code-header">
									<span className="local-bridge-code-lang">
										Terminal (Node 22+)
									</span>
									<button
										type="button"
										className="local-bridge-copy-btn"
										data-testid="local-bridge-copy-manual-btn"
										onClick={() => void handleCopyManualCommand()}
									>
										{copiedManual
											? t("localBridge.copied")
											: t("localBridge.copy")}
									</button>
								</div>
								<pre className="local-bridge-code-pre">
									<code data-testid="local-bridge-manual-cmd">
										{getManualBridgeRunCmd()}
									</code>
								</pre>
							</div>
							<div
								className="settings-hint"
								data-testid="local-bridge-npm-permission-note"
							>
								{t("localBridge.manualGlobalLead")}{" "}
								<code>npm i -g @nextain/naia-bridge</code>{" "}
								{t("localBridge.manualGlobalMid")}{" "}
								<code>Documents/Naia</code>{" "}
								{t("localBridge.manualGlobalSuffix")}
							</div>
							<div
								className="settings-hint"
								data-testid="local-bridge-manual-approval-note"
							>
								{t("localBridge.manualApprovalNote")}
							</div>
						</div>
					)}
				</div>

				<div className="settings-hint" data-testid="local-bridge-browser-notice">
					{t("localBridge.browserNotice")}
				</div>
			</div>

			<div className="local-bridge-step-group">
				<div
					className="local-bridge-step-title"
					data-testid="local-bridge-step-2"
				>
					{t("localBridge.step2Title")}
				</div>

				<details
					className="local-bridge-advanced-details"
					data-testid="local-bridge-advanced-connection"
					open={advancedConnectionOpen}
				>
					<summary
						className="local-bridge-advanced-summary"
						data-testid="local-bridge-advanced-connection-summary"
						data-track-id="settings.local-bridge.toggle-advanced-connection"
						onClick={(e) => {
							e.preventDefault();
							setAdvancedConnectionOpen((prev) => !prev);
						}}
					>
						{t("localBridge.advancedConnectionSummary")}
					</summary>
					<div className="local-bridge-advanced-body">
						{(() => {
							const connectionFormConfig = pendingDiscoveryDraft ?? config;
							return (
								<>
									<div className="settings-field">
										<label htmlFor="local-bridge-transport-mode">
											{t("localBridge.transportMode")}
										</label>
										<select
											id="local-bridge-transport-mode"
											data-testid="local-bridge-transport-mode"
											value={
												requireRemoteRelay ||
												connectionFormConfig.transportMode === "relay"
													? "relay"
													: "http"
											}
											onChange={(e) => {
												const nextMode =
													requireRemoteRelay || e.target.value === "relay"
														? "relay"
														: "http";
												const prevCfg = configRef.current;
												const nextCfg = applyManualTargetConfigPatch({
													transportMode: nextMode,
												});
												if (
													pendingDiscoveryDraftRef.current === null &&
													configRef.current !== prevCfg
												) {
													persistDesktopPermissions(
														desktopWorkspaceAllow,
														desktopAllowExec,
														desktopAllowBrowser,
														nextCfg,
													);
												}
											}}
										>
											{!requireRemoteRelay && (
												<option value="http">
													{t("localBridge.transportHttp")}
												</option>
											)}
											<option value="relay">
												{t("localBridge.transportRelay")}
											</option>
										</select>
									</div>

									{(requireRemoteRelay ||
										connectionFormConfig.transportMode === "relay") && (
										<>
											<div className="settings-field">
												<label htmlFor="local-bridge-relay-url">
													{t("localBridge.relayUrl")}
												</label>
												<input
													id="local-bridge-relay-url"
													type="text"
													data-testid="local-bridge-relay-url"
													value={connectionFormConfig.relayUrl ?? ""}
													onChange={(e) => {
														const nextRelayUrl = e.target.value;
														const prevCfg = configRef.current;
														const nextCfg = applyManualTargetConfigPatch({
															relayUrl: nextRelayUrl,
														});
														if (
															pendingDiscoveryDraftRef.current === null &&
															configRef.current !== prevCfg
														) {
															persistDesktopPermissions(
																desktopWorkspaceAllow,
																desktopAllowExec,
																desktopAllowBrowser,
																nextCfg,
															);
														}
													}}
													placeholder={t("localBridge.relayUrlPlaceholder")}
												/>
											</div>
											<div className="settings-field">
												<label htmlFor="local-bridge-bridge-id">
													{t("localBridge.bridgeId")}
												</label>
												<input
													id="local-bridge-bridge-id"
													type="text"
													data-testid="local-bridge-bridge-id"
													value={connectionFormConfig.bridgeId ?? ""}
													onChange={(e) => {
														const nextBridgeId = e.target.value;
														const prevCfg = configRef.current;
														const nextCfg = applyManualTargetConfigPatch({
															bridgeId: nextBridgeId,
														});
														if (
															pendingDiscoveryDraftRef.current === null &&
															configRef.current !== prevCfg
														) {
															persistDesktopPermissions(
																desktopWorkspaceAllow,
																desktopAllowExec,
																desktopAllowBrowser,
																nextCfg,
															);
														}
													}}
													placeholder={t("localBridge.bridgeId")}
												/>
											</div>
										</>
									)}

									{!requireRemoteRelay &&
										connectionFormConfig.transportMode !== "relay" && (
											<div className="settings-field">
												<label htmlFor="local-bridge-url">
													{t("localBridge.bridgeUrlLabel")}
												</label>
												<input
													id="local-bridge-url"
													type="text"
													data-testid="local-bridge-url"
													value={connectionFormConfig.baseUrl}
													onChange={(e) =>
														applyManualTargetConfigPatch({
															baseUrl: e.target.value,
														})
													}
													placeholder={t("localBridge.bridgeUrlPlaceholder")}
												/>
											</div>
										)}
								</>
							);
						})()}
					</div>
				</details>

				<div className="settings-field">
					<div className="settings-row">
						<button
							type="button"
							className="btn-secondary"
							data-testid="local-bridge-probe-btn"
							data-track-id="settings.local-bridge.probe"
							disabled={busy || disableIncompleteRelayControls}
							onClick={() => void handleProbe()}
						>
							{t("localBridge.probeButton")}
						</button>
					</div>
					{disableIncompleteRelayControls && (
						<div
							className="settings-hint"
							data-testid="local-bridge-relay-incomplete-hint"
						>
							{t("localBridge.relayConfigRequired")}
						</div>
					)}
					{displayedHealth && (
						<div
							className="settings-hint"
							data-testid="local-bridge-health-status"
						>
							{displayedHealth.ok
								? displayedHealthIsPaired
									? displayedHealth.version
										? t("localBridge.healthConnectedVersion", {
												version: displayedHealth.version,
											})
										: t("localBridge.healthConnected")
									: displayedHealth.version
										? t("localBridge.healthReachableUnpairedVersion", {
												version: displayedHealth.version,
											})
										: t("localBridge.healthReachableUnpaired")
								: t("localBridge.healthDisconnected", {
										error: displayedHealth.error
											? localizeBridgeError(
													displayedHealth.error,
													t,
													"localBridge.healthNoResponse",
												)
											: t("localBridge.healthNoResponse"),
									})}
						</div>
					)}
					{displayedHealth?.ok &&
						displayedHealth.adapters &&
						displayedHealth.adapters.length > 0 && (
							<ul
								className="settings-summary-list"
								data-testid="local-bridge-adapters-list"
							>
								{displayedHealth.adapters.map((item) => (
									<li key={item.id}>
										{item.id}:{" "}
										{item.available
											? t("localBridge.adapterAvailable")
											: t("localBridge.adapterNotInstalled")}
									</li>
								))}
							</ul>
						)}
				</div>

				<div
					className="settings-field"
					data-highlight-pairing={
						displayedHealth?.ok && !displayedHealthIsPaired
							? "true"
							: undefined
					}
				>
					<label htmlFor="local-bridge-pair-code">
						{t("localBridge.pairCodeLabel")}
					</label>
					<div className="settings-row">
						<input
							id="local-bridge-pair-code"
							type="text"
							inputMode="numeric"
							maxLength={6}
							data-testid="local-bridge-pair-code"
							value={pairCode}
							onChange={(e) => {
								discoveryPairCodeRef.current = null;
								setPairCode(e.target.value);
							}}
							placeholder="123456"
							style={
								displayedHealth?.ok && !displayedHealthIsPaired
									? {
											outline: "2px solid var(--accent-primary, #6366f1)",
											outlineOffset: "1px",
										}
									: undefined
							}
						/>
						<button
							type="button"
							className={
								displayedHealth?.ok && !displayedHealthIsPaired
									? "settings-btn-primary"
									: "btn-secondary"
							}
							data-testid="local-bridge-pair-btn"
							data-track-id="settings.local-bridge.pair"
							disabled={
								busy ||
								pairCode.trim().length === 0 ||
								disableIncompleteRelayControls
							}
							onClick={() => void handlePair()}
						>
							{t("localBridge.pairButton")}
						</button>
						<button
							type="button"
							className="btn-secondary"
							data-testid="local-bridge-revoke-btn"
							disabled={busy}
							onClick={() => void handleRevoke()}
						>
							{t("localBridge.revokeButton")}
						</button>
					</div>
					<div className="settings-hint" data-testid="local-bridge-pair-help">
						{t("localBridge.pairHelp")}
					</div>
					<div
						className="settings-hint"
						data-testid="local-bridge-pair-status"
					>
						{paired
							? t("localBridge.pairStatusPaired")
							: t("localBridge.brainStatusUnconnected")}
						{statusMessage ? ` · ${statusMessage}` : ""}
					</div>
					{(viewMode === "full" || viewMode === "connection-only") &&
						paired &&
						bridgeActive && (
							<div className="settings-field">
								<button
									type="button"
									className="btn-secondary"
									data-testid="local-bridge-sync-coming-soon"
									data-track-id="settings.local-bridge.sync-coming-soon"
									disabled
									title={t("localBridge.syncComingSoonDesc")}
								>
									{t("localBridge.syncButton")} · {t("localBridge.syncComingSoon")}
								</button>
							</div>
						)}
					{paired &&
						capabilities &&
						(capabilities.exec ||
							capabilities.llmProviders.length > 0 ||
							capabilities.browser) && (
							<ul
								className="settings-summary-list"
								data-testid="local-bridge-capabilities-list"
							>
								{capabilities.exec && (
									<li>
										{t("localBridge.execLabel")}{" "}
										{capabilities.exec.enabled
											? capabilities.exec.workspaceRoot
												? t("localBridge.execActiveWithRoot", {
														root: capabilities.exec.workspaceRoot,
													})
												: t("localBridge.execActive")
											: t("localBridge.execInactive")}
									</li>
								)}
								{capabilities.llmProviders.length > 0 && (
									<li>
										{t("localBridge.llmLabel")}{" "}
										{capabilities.llmProviders
											.filter((p) => p.reachable)
											.map((p) => `${p.name}(${p.models.length})`)
											.join(", ") || t("localBridge.llmNone")}
									</li>
								)}
								{capabilities.browser && (
									<li>
										{t("localBridge.browserLabel")}{" "}
										{!capabilities.browser.enabled
											? t("localBridge.browserInactive")
											: capabilities.browser.reachable
												? capabilities.browser.browser
													? t("localBridge.browserConnectedWithName", {
															browser: capabilities.browser.browser,
														})
													: t("localBridge.browserConnected")
												: t("localBridge.browserNoResponse")}
									</li>
								)}
							</ul>
						)}
				</div>

				<div className="settings-field settings-toggle-row">
					<label htmlFor="local-bridge-persist-token">
						{t("localBridge.persistTokenLabel")}
					</label>
					<input
						id="local-bridge-persist-token"
						type="checkbox"
						data-ui-control="switch"
						data-testid="local-bridge-persist-token"
						checked={config.persistToken}
						onChange={(e) => {
							const nextPersist = e.target.checked;
							const currentTargetKey = getLocalBridgeTargetKey(config);
							const hadToken = Boolean(getLocalBridgeToken(currentTargetKey));
							updateConfig({ persistToken: nextPersist });
							if (hadToken) {
								const migrated = migrateLocalBridgeTokenStorage(nextPersist);
								if (!migrated) {
									if (!nextPersist) {
										invalidateLocalBridgeSession();
										onBridgeDeactivated?.();
										setStatusMessage(t("localBridge.persistOptOutFailed"));
									} else {
										updateConfig({ persistToken: false });
										setStatusMessage(t("localBridge.persistOptInFailed"));
									}
								} else {
									setStatusMessage(null);
								}
							}
						}}
					/>
				</div>

				<MasterBridgeSyncPanel
					bridgeConfig={config}
					paired={paired}
					pairingGeneration={pairAuthCheckTick}
					fetchImpl={fetchImpl}
					accountSnapshot={accountSnapshot}
					discoveryClient={discoveryClient}
					accountToken={effectiveAccountToken}
					accountApiBaseUrl={effectiveAccountApiBaseUrl}
					autoDiscoverMaster={false}
					onRequestRefresh={
						effectiveAccountToken ? refreshAccountBridges : undefined
					}
					discoveryBusy={accountBridgeLoading}
					discoveryHint={accountDiscoveryHint}
					discoveryHintKind={accountDiscoveryHintKind}
					localBridgeId={
						desktopSnapshot?.bridgeId ||
						(config.bridgeId &&
						resolvedAccountMasterRef.current?.bridgeId !== config.bridgeId &&
						config.transportMode !== "relay" &&
						config.embeddedSidecar !== false
							? config.bridgeId
							: null)
					}
					initialLanDirectUrl={
						config.transportMode === "http" &&
						validateLanFastPathUrl(config.baseUrl).ok
							? config.baseUrl
							: ""
					}
					onApplyLanDirectUrl={handleApplyLanDirectUrl}
					onMasterResolved={handleAccountMasterResolved}
					getDiscoveryGeneration={getAccountDiscoveryGeneration}
					onDiscoverySuccess={handleAccountDiscoverySuccess}
					onDiscoveryCleared={handleAccountDiscoveryCleared}
					onPromoteThisPc={
						discoveryClient && effectiveAccountToken
							? handleMasterPanelPromote
							: undefined
					}
					onDeviceRevoked={() => {
						invalidateLocalBridgeSession();
						onBridgeDeactivated?.();
					}}
				/>
			</div>
				</>
			)}

			{showBrainEngineSteps && (() => {
				const showManagedPrimary = Boolean(
					paired && managedSupported && managedCatalog,
				);
				const legacyBrainControls = (
					<>
						<div
							className="local-bridge-step-title"
							data-testid="local-bridge-step-3"
						>
							{viewMode === "brain-only"
								? t("localBridge.brainOnlyTitle")
								: t("localBridge.step3Title")}
						</div>
						{viewMode === "brain-only" && onOpenConnectionSettings && (
							<div style={{ marginBottom: 8 }}>
								<button
									type="button"
									className="btn-secondary"
									data-testid="local-bridge-open-connection-settings"
									data-track-id="local-bridge.open-connection-settings"
									onClick={() => onOpenConnectionSettings()}
								>
									{t("general.local")}
								</button>
							</div>
						)}

						<div className="settings-field">
							<label htmlFor="local-bridge-execution-mode">
								{t("localBridge.executionModeLabel")}
							</label>
							<select
								id="local-bridge-execution-mode"
								data-testid="local-bridge-execution-mode"
								value={executionMode}
								onChange={(e) =>
									handleExecutionModeChange(
										e.target.value as LocalBridgeExecutionMode,
									)
								}
							>
								{getExecutionModeOptions().map((opt) => (
									<option key={opt.id} value={opt.id}>
										{opt.label}
									</option>
								))}
							</select>
						</div>

						{executionMode === "local" && (
							<>
								<div className="settings-field">
									<label htmlFor="local-bridge-adapter">
										{t("localBridge.adapterLabel")}
									</label>
									<select
										id="local-bridge-adapter"
										data-testid="local-bridge-adapter"
										value={config.adapter}
										onChange={(e) =>
											handleAiEngineChange(
												e.target.value as LocalAiEngineAdapter,
											)
										}
									>
										{(() => {
											const baseOptions =
												dynamicAdapters.length > 0
													? dynamicAdapters
															.filter((a) => a.id !== "ssh")
															.map((a) => ({
																id: a.id,
																label:
																	getBuiltinEngineLabel(a.id) ??
																	(a.displayName
																		? `${a.displayName} (${a.id})`
																		: a.id),
															}))
													: getDefaultAiEngineOptions();
											const options =
												config.adapter !== "ssh" &&
												!baseOptions.some((o) => o.id === config.adapter)
													? [
															...baseOptions,
															{
																id: config.adapter,
																label:
																	getBuiltinEngineLabel(config.adapter) ??
																	config.adapter,
															},
														]
													: baseOptions;
											return options.map((opt) => (
												<option key={opt.id} value={opt.id}>
													{opt.label}
												</option>
											));
										})()}
									</select>
									{adapterAutoSwitchNotice && (
										<div
											className="settings-hint"
											role="status"
											data-testid="local-bridge-adapter-auto-switch"
										>
											{adapterAutoSwitchNotice}
										</div>
									)}
								</div>

								{config.adapter === "local-openai" && (
									<details
										className="local-bridge-advanced-details"
										data-testid="local-bridge-endpoint-advanced"
										open={endpointAdvancedOpen}
									>
										<summary
											className="local-bridge-advanced-summary"
											data-testid="local-bridge-endpoint-advanced-summary"
											data-track-id="settings.local-bridge.toggle-endpoint-advanced"
											onClick={(e) => {
												e.preventDefault();
												setEndpointAdvancedOpen((prev) => !prev);
											}}
										>
											{t("localBridge.endpointLabel")}
										</summary>
										<div className="local-bridge-advanced-body">
											<div className="settings-field">
												<label htmlFor="local-bridge-endpoint">
													{t("localBridge.endpointLabel")}
												</label>
												<input
													id="local-bridge-endpoint"
													type="text"
													data-testid="local-bridge-endpoint"
													value={config.endpoint ?? ""}
													onChange={(e) =>
														updateConfig({ endpoint: e.target.value })
													}
													onBlur={(e) => {
														const normalized =
															normalizeLoopbackEndpointInput(e.target.value) ??
															"";
														if (normalized !== lastCommittedEndpointRef.current) {
															lastCommittedEndpointRef.current = normalized;
															updateBrainRoutingConfig({
																endpoint: normalized || undefined,
															});
														}
													}}
													placeholder={t("localBridge.endpointPlaceholder")}
												/>
											</div>
										</div>
									</details>
								)}

								<div className="settings-field">
									<label htmlFor="local-bridge-model">
										{t("localBridge.modelLabel")}
									</label>
									{(() => {
										const adapterKey = (
											config.adapter === "ssh" ? "agy" : config.adapter
										) as LocalAiEngineAdapter;
										const activeAdapterInfo =
											dynamicAdapters.find((a) => a.id === adapterKey) ??
											health?.adapters?.find((a) => a.id === adapterKey);
										const fallbackPresets = MODEL_PRESETS[adapterKey] ?? [];
										const concreteDefaultModel =
											activeAdapterInfo?.defaultModel ||
											liveModels[0]?.id ||
											fallbackPresets.find((preset) => preset.value !== "")
												?.value ||
											undefined;
										const defaultOpt = {
											value: "",
											label: concreteDefaultModel
												? t("localBridge.modelDefaultWithModel", {
														model: concreteDefaultModel,
													})
												: fallbackPresets.find((preset) => preset.value === "")
														?.label ??
													(adapterKey === "opencode"
														? t("localBridge.modelDefaultOpencode")
														: t("localBridge.modelDefaultAuto")),
										};
										const adapterDescriptorModels =
											activeAdapterInfo?.models &&
											activeAdapterInfo.models.length > 0
												? activeAdapterInfo.models.map((id) => ({
														value: id,
														label:
															fallbackPresets.find((p) => p.value === id)
																?.label ?? id,
													}))
												: [];
										const presets =
											liveModels.length > 0
												? [
														defaultOpt,
														...liveModels.map((m) => ({
															value: m.id,
															label: m.label,
														})),
													]
												: adapterDescriptorModels.length > 0
													? [defaultOpt, ...adapterDescriptorModels]
													: adapterKey === "local-openai"
														? [defaultOpt]
														: [
																defaultOpt,
																...fallbackPresets.filter(
																	(preset) => preset.value !== "",
																),
															];
										const currentVal = (config.model ?? "").trim();
										const isPreset = presets.some(
											(p) => p.value === currentVal,
										);
										const selectVal =
											customModelMode || (currentVal.length > 0 && !isPreset)
												? CUSTOM_MODEL_SENTINEL
												: currentVal;
										const supportedEfforts: LocalBridgeReasoningEffort[] =
											activeAdapterInfo?.supportedEfforts !== undefined
												? activeAdapterInfo.supportedEfforts
												: adapterKey === "agy" || adapterKey === "codex"
													? ["low", "medium", "high", "xhigh"]
													: adapterKey === "claude" ||
															adapterKey === "local-openai"
														? ["low", "medium", "high"]
														: [];
										const effortLabel = (
											level: LocalBridgeReasoningEffort,
										): string => {
											switch (level) {
												case "low":
													return t("localBridge.reasoningEffortLow");
												case "medium":
													return t("localBridge.reasoningEffortMedium");
												case "high":
													return t("localBridge.reasoningEffortHigh");
												case "xhigh":
													return t("localBridge.reasoningEffortXhigh");
											}
										};
										return (
											<>
												<select
													id="local-bridge-model"
													data-testid="local-bridge-model"
													value={selectVal}
													onChange={(e) => {
														const next = e.target.value;
														if (next === CUSTOM_MODEL_SENTINEL) {
															setCustomModelMode(true);
														} else {
															setCustomModelMode(false);
															updateBrainRoutingConfig({ model: next });
														}
													}}
												>
													{presets.map((opt) => (
														<option
															key={opt.value || "default"}
															value={opt.value}
														>
															{opt.label}
														</option>
													))}
													<option value={CUSTOM_MODEL_SENTINEL}>
														{t("localBridge.customModelOption")}
													</option>
												</select>
												{selectVal === CUSTOM_MODEL_SENTINEL && (
													<input
														id="local-bridge-model-custom"
														type="text"
														data-testid="local-bridge-model-custom"
														value={config.model ?? ""}
														onChange={(e) =>
															updateBrainRoutingConfig({
																model: e.target.value,
															})
														}
														placeholder={
															MODEL_PLACEHOLDERS[adapterKey] ??
															t("localBridge.modelNamePlaceholder")
														}
													/>
												)}
												{supportedEfforts.length > 0 && (
													<div
														className="settings-field"
														style={{ marginTop: "8px" }}
													>
														<label htmlFor="local-bridge-reasoning-effort">
															{t("localBridge.reasoningEffortLabel")}
														</label>
														<select
															id="local-bridge-reasoning-effort"
															data-testid="local-bridge-reasoning-effort"
															value={config.reasoningEffort ?? ""}
															onChange={(e) => {
																const nextEffort =
																	normalizeLocalBridgeReasoningEffort(
																		e.target.value,
																	);
																updateBrainRoutingConfig({
																	reasoningEffort: nextEffort,
																});
															}}
														>
															<option value="">
																{t("localBridge.reasoningEffortAuto")}
															</option>
															{supportedEfforts.map((effort) => (
																<option key={effort} value={effort}>
																	{effortLabel(effort)}
																</option>
															))}
														</select>
													</div>
												)}
												{adapterKey === "local-openai" &&
													liveModels.length === 0 &&
													liveModelsSource !== "loading" && (
														<div
															className="settings-hint"
															role="status"
															data-testid="local-bridge-local-openai-empty-hint"
														>
															{t("localBridge.localOpenAiEmptyHint")}
														</div>
													)}
											</>
										);
									})()}
								</div>
							</>
						)}

						{executionMode === "remote-ssh" && (
							<div className="settings-field">
								<label htmlFor="local-bridge-ssh-target">
									{t("localBridge.sshTargetLabel")}
								</label>
								<input
									id="local-bridge-ssh-target"
									type="text"
									data-testid="local-bridge-ssh-target"
									value={config.target ?? ""}
									onChange={(e) => updateConfig({ target: e.target.value })}
									placeholder="user@host"
								/>
							</div>
						)}
					</>
				);

				const handleModeTabKeyDown = (e: {
					key: string;
					preventDefault: () => void;
				}) => {
					const tabs: ReadonlyArray<"managed" | "cli"> = ["managed", "cli"];
					const currentIdx = tabs.indexOf(brainSubMode);
					let nextIdx: number | null = null;
					if (e.key === "ArrowRight") {
						nextIdx = (currentIdx + 1) % tabs.length;
					} else if (e.key === "ArrowLeft") {
						nextIdx = (currentIdx - 1 + tabs.length) % tabs.length;
					} else if (e.key === "Home") {
						nextIdx = 0;
					} else if (e.key === "End") {
						nextIdx = tabs.length - 1;
					}
					if (nextIdx === null) return;
					e.preventDefault();
					const nextMode = tabs[nextIdx];
					setBrainSubMode(nextMode);
					document
						.getElementById(`local-bridge-mode-${nextMode}-tab`)
						?.focus();
				};

				return (
					<div className="local-bridge-step-group">
						{showManagedPrimary && (
							<div
								className="naia-bridge-mode-tabs"
								role="tablist"
								aria-label={t("localBridge.modeTabsLabel")}
								data-testid="local-bridge-mode-tabs"
							>
								<button
									type="button"
									role="tab"
									id="local-bridge-mode-managed-tab"
									aria-controls="local-bridge-mode-managed-panel"
									aria-selected={brainSubMode === "managed"}
									tabIndex={brainSubMode === "managed" ? 0 : -1}
									className="naia-bridge-mode-tab"
									data-testid="local-bridge-mode-managed-tab"
									data-track-id="settings.local-bridge.mode-managed-tab"
									onClick={() => setBrainSubMode("managed")}
									onKeyDown={handleModeTabKeyDown}
								>
									{t("localBridge.modeManagedTab")}
								</button>
								<button
									type="button"
									role="tab"
									id="local-bridge-mode-cli-tab"
									aria-controls="local-bridge-mode-cli-panel"
									aria-selected={brainSubMode === "cli"}
									tabIndex={brainSubMode === "cli" ? 0 : -1}
									className="naia-bridge-mode-tab"
									data-testid="local-bridge-mode-cli-tab"
									data-track-id="settings.local-bridge.mode-cli-tab"
									onClick={() => setBrainSubMode("cli")}
									onKeyDown={handleModeTabKeyDown}
								>
									{t("localBridge.modeCliTab")}
								</button>
							</div>
						)}

						{!showManagedPrimary && legacyBrainControls}
						{showManagedPrimary && (
							<div
								role="tabpanel"
								id="local-bridge-mode-cli-panel"
								aria-labelledby="local-bridge-mode-cli-tab"
								hidden={brainSubMode !== "cli"}
							>
								{brainSubMode === "cli" ? legacyBrainControls : null}
							</div>
						)}

						{showManagedPrimary && (
							<div
								role="tabpanel"
								id="local-bridge-mode-managed-panel"
								aria-labelledby="local-bridge-mode-managed-tab"
								className="naia-managed-panel"
								data-testid={
									brainSubMode === "managed" && managedCatalog
										? "local-bridge-managed-llm-panel"
										: undefined
								}
								hidden={brainSubMode !== "managed"}
							>
								{brainSubMode === "managed" && managedCatalog && (
									<>
									<div className="naia-managed-header">
										<div className="naia-managed-title">
											{t("localBridge.managedLlmTitle")}
										</div>
										{(() => {
											const managedGpus =
												managedCatalog.detectedGpus &&
												managedCatalog.detectedGpus.length > 0
													? managedCatalog.detectedGpus
													: (hardware?.gpus ?? []);
											if (managedGpus.length < 1) return null;
											return (
												<div className="naia-managed-gpu-controls">
													<select
														aria-label="GPU"
														className="naia-managed-select"
														data-testid="local-bridge-managed-gpu-select"
														value={
															config.llmGpuIndex !== undefined
																? String(config.llmGpuIndex)
																: ""
														}
														onChange={(e) => {
															const nextGpuIndex =
																e.target.value === ""
																	? undefined
																	: Number(e.target.value);
															handleLlmGpuIndexChange(nextGpuIndex);
														}}
													>
														<option value="">
															{`GPU · ${t("localBridge.autoOption")}`}
														</option>
														{managedGpus.map((g) => {
															const shortName = g.name.replace(
																/^NVIDIA\s+GeForce\s+/i,
																"",
															);
															const freeGb =
																typeof g.memoryFreeMb === "number"
																	? (g.memoryFreeMb / 1024).toFixed(1)
																	: null;
															const vramText = freeGb ? ` (${freeGb} GB)` : "";
															return (
																<option key={g.index} value={String(g.index)}>
																	{`GPU ${g.index} · ${shortName}${vramText}`}
																</option>
															);
														})}
													</select>
													<button
														type="button"
														className="settings-btn-secondary naia-managed-refresh-btn"
														data-testid="local-bridge-managed-refresh-gpu-btn"
														title={t("localBridge.managedRefreshGpu")}
														aria-label={t("localBridge.managedRefreshGpu")}
														disabled={managedBusy}
														onClick={() =>
															void refreshManagedHardwareAndCatalog()
														}
													>
														↻
													</button>
												</div>
											);
										})()}
									</div>

									{(managedStopping ||
										(managedStatus && managedStatus.phase !== "idle")) && (
										<div
											className="naia-bridge-notice"
											data-testid="local-bridge-managed-status"
											role={
												!managedStopping && managedStatus?.phase === "error"
													? "alert"
													: "status"
											}
										>
											{(managedStopping ||
												managedStatus?.phase === "stopping") && (
												<div>{t("localBridge.managedStopping")}</div>
											)}
											{!managedStopping &&
												managedStatus?.phase === "downloading" && (
												<>
													<div className="naia-bridge-notice-row">
														<span>
															{t("localBridge.managedDownloading", {
																artifact:
																	managedStatus.downloadProgress?.artifact ??
																	managedStatus.activeAlias ??
																	"",
															})}
															{managedStatus.downloadProgress?.percent !==
																null &&
															managedStatus.downloadProgress?.percent !==
																undefined
																? ` (${managedStatus.downloadProgress.percent}%)`
																: ""}
															{managedStatus.downloadProgress?.totalBytes
																? ` · ${(managedStatus.downloadProgress.bytesDownloaded / 1024 ** 3).toFixed(2)} / ${(managedStatus.downloadProgress.totalBytes / 1024 ** 3).toFixed(2)} GB`
																: ""}
															{typeof managedStatus.downloadProgress
																?.bytesPerSec === "number" &&
															managedStatus.downloadProgress.bytesPerSec > 0
																? ` · ${(managedStatus.downloadProgress.bytesPerSec / 1024 ** 2).toFixed(1)} MB/s`
																: ""}
															{typeof managedStatus.downloadProgress?.etaSec ===
																"number" &&
															managedStatus.downloadProgress.etaSec >= 0
																? ` · ETA ${managedStatus.downloadProgress.etaSec}s`
																: ""}
														</span>
														<button
															type="button"
															className="settings-btn-secondary"
															data-testid="local-bridge-managed-cancel-btn"
															disabled={managedBusy}
															onClick={() => void handleCancelManagedDownload()}
														>
															{t("localBridge.managedCancel")}
														</button>
													</div>
													<progress
														max={100}
														value={managedStatus.downloadProgress?.percent ?? 0}
														style={{ width: "100%" }}
													/>
												</>
											)}
											{!managedStopping &&
												managedStatus?.phase === "starting" && (
												<div className="naia-bridge-notice-row">
													<span>{t("localBridge.managedStarting")}</span>
													<button
														type="button"
														className="settings-btn-secondary"
														data-testid="local-bridge-managed-stop-btn"
														disabled={managedBusy || managedStopping}
														onClick={() => void handleStopManagedModel()}
													>
														{t("localBridge.managedStop")}
													</button>
												</div>
											)}
											{!managedStopping &&
												managedStatus?.phase === "ready" && (
												<div className="naia-bridge-notice-row">
													<span>
														{t("localBridge.managedReady", {
															alias:
																managedStatus.activeAlias ??
																managedStatus.activeModelId ??
																"",
														})}
													</span>
													<button
														type="button"
														className="settings-btn-secondary"
														data-testid="local-bridge-managed-stop-btn"
														disabled={managedBusy || managedStopping}
														onClick={() => void handleStopManagedModel()}
													>
														{t("localBridge.managedStop")}
													</button>
												</div>
											)}
											{!managedStopping &&
												managedStatus?.phase === "error" && (() => {
												const errText = managedStatus.lastError ?? "";
												const isOomError =
													/failed to load|out of memory|vram|insufficient|cuda|\boom\b|vram_oom/i.test(
														errText,
													);
												const safeDetails = errText
													? sanitizeBridgeErrorDetails(errText)
													: "";
												return (
													<>
														<div className="naia-bridge-notice-row">
															<span>
																{localizeBridgeError(
																	errText,
																	t,
																	"localBridge.managedErrorGeneric",
																)}
															</span>
															{isOomError && (
																<button
																	type="button"
																	className="settings-btn-secondary"
																	data-testid="local-bridge-managed-try-16gb-btn"
																	onClick={() =>
																		setSelectedTierFilter("12_16gb")
																	}
																>
																	{t("localBridge.managedErrorTry16Gb")}
																</button>
															)}
														</div>
														{safeDetails && (
															<details className="naia-bridge-error-details">
																<summary>
																	{t("localBridge.managedErrorDetails")}
																</summary>
																<code>{safeDetails}</code>
															</details>
														)}
													</>
												);
											})()}
										</div>
									)}

									{!showConnectionSteps && statusMessage && (
										<div
											className="naia-bridge-notice"
											data-testid="local-bridge-managed-notice"
											role="status"
										>
											{statusMessage}
										</div>
									)}

									{(() => {
										const managedGpus =
											managedCatalog.detectedGpus &&
											managedCatalog.detectedGpus.length > 0
												? managedCatalog.detectedGpus
												: (hardware?.gpus ?? []);
										const activeInFlightPhase =
											managedStatus?.phase === "ready" ||
											managedStatus?.phase === "starting" ||
											managedStatus?.phase === "downloading" ||
											managedStatus?.phase === "stopping";
										const activeManagedModel =
											activeInFlightPhase && managedStatus?.activeModelId
												? managedCatalog.models.find(
														(m) => m.id === managedStatus.activeModelId,
													)
												: undefined;
										const getCompensatedFreeVramMb = (
											g: (typeof managedGpus)[number],
										): number | null => {
											if (typeof g.memoryFreeMb !== "number") return null;
											let freeMb = g.memoryFreeMb;
											if (
												managedStatus?.phase === "ready" &&
												managedStatus.gpuIndex === g.index
											) {
												freeMb += activeManagedModel?.minFreeVramMb ?? 0;
												if (
													typeof g.memoryTotalMb === "number" &&
													g.memoryTotalMb > 0
												) {
													freeMb = Math.min(freeMb, g.memoryTotalMb);
												}
											}
											return freeMb;
										};
										const targetGpu =
											config.llmGpuIndex !== undefined
												? managedGpus.find(
														(g) => g.index === config.llmGpuIndex,
													)
												: managedGpus.reduce<
														(typeof managedGpus)[number] | undefined
													>((best, g) => {
														const gFree = getCompensatedFreeVramMb(g);
														if (gFree === null) return best;
														const bestFree = best
															? getCompensatedFreeVramMb(best)
															: null;
														return bestFree === null || gFree > bestFree
															? g
															: best;
													}, undefined);
										const effectiveFreeVramMb = targetGpu
											? getCompensatedFreeVramMb(targetGpu)
											: null;

										const modelFitsSelectedGpu = (
											m: ManagedLocalLlmCatalogItem,
										): boolean => {
											const isActive = m.id === activeManagedModel?.id;
											if (isActive) return true;
											if (
												effectiveFreeVramMb !== null &&
												typeof m.minFreeVramMb === "number" &&
												m.minFreeVramMb > 0
											) {
												return effectiveFreeVramMb >= m.minFreeVramMb;
											}
											return m.fitsGpu !== false;
										};

										const isTierDisabled = (
											tier: ManagedLocalLlmTier,
										): boolean => {
											const modelsForTier = managedCatalog.models.filter(
												(m) => m.tier === tier,
											);
											if (modelsForTier.length === 0) return true;
											return modelsForTier.every(
												(m) => !modelFitsSelectedGpu(m),
											);
										};

										const tierOrder: ManagedLocalLlmTier[] = [
											"24gb_plus",
											"12_16gb",
											"8gb_fallback",
										];
										const tierLabels: Record<ManagedLocalLlmTier, string> = {
											"24gb_plus": t("localBridge.managedTier24"),
											"12_16gb": t("localBridge.managedTier16"),
											"8gb_fallback": t("localBridge.managedTier8"),
										};
										const compensatedRecommendedTier: ManagedLocalLlmTier =
											effectiveFreeVramMb !== null
												? effectiveFreeVramMb >= 20_000
													? "24gb_plus"
													: effectiveFreeVramMb >= 11_000
														? "12_16gb"
														: "8gb_fallback"
												: (managedCatalog.recommendedTier ?? "8gb_fallback");
										const desiredTier: ManagedLocalLlmTier =
											selectedTierFilter === "recommended"
												? (activeManagedModel?.tier ??
													compensatedRecommendedTier)
												: selectedTierFilter;
										const activeTier: ManagedLocalLlmTier = isTierDisabled(
											desiredTier,
										)
											? (tierOrder.find((tier) => !isTierDisabled(tier)) ??
												desiredTier)
											: desiredTier;
										const tierModels = managedCatalog.models.filter(
											(m) => m.tier === activeTier,
										);
										const isBusyPhase =
											managedStopping ||
											managedDeletingModelId !== null ||
											managedStatus?.phase === "downloading" ||
											managedStatus?.phase === "starting" ||
											managedStatus?.phase === "stopping";

										const handleTierTabKeyDown = (
											e: { key: string; preventDefault: () => void },
											currentTier: ManagedLocalLlmTier,
										) => {
											const enabledTiers = tierOrder.filter(
												(tierItem) => !isTierDisabled(tierItem),
											);
											if (enabledTiers.length === 0) return;
											const currentIdx = Math.max(
												0,
												enabledTiers.indexOf(currentTier),
											);
											let nextIdx: number | null = null;
											if (e.key === "ArrowRight") {
												nextIdx = (currentIdx + 1) % enabledTiers.length;
											} else if (e.key === "ArrowLeft") {
												nextIdx =
													(currentIdx - 1 + enabledTiers.length) %
													enabledTiers.length;
											} else if (e.key === "Home") {
												nextIdx = 0;
											} else if (e.key === "End") {
												nextIdx = enabledTiers.length - 1;
											}
											if (nextIdx === null) return;
											e.preventDefault();
											const nextTier = enabledTiers[nextIdx];
											setSelectedTierFilter(nextTier);
											document
												.getElementById(
													`local-bridge-managed-tier-tab-${nextTier}`,
												)
												?.focus();
										};

										return (
											<>
												<div
													className="naia-managed-tiers"
													role="tablist"
													aria-label={t("localBridge.managedTierTabsLabel")}
												>
													{tierOrder.map((tier) => {
														const isSelected = activeTier === tier;
														const isRecommended =
															compensatedRecommendedTier === tier;
														const tierDisabled = isTierDisabled(tier);
														return (
															<button
																key={tier}
																type="button"
																role="tab"
																id={`local-bridge-managed-tier-tab-${tier}`}
																aria-controls="local-bridge-managed-tier-panel"
																aria-selected={isSelected}
																aria-disabled={tierDisabled}
																disabled={tierDisabled}
																tabIndex={isSelected ? 0 : -1}
																data-testid={`local-bridge-managed-tier-${tier}`}
																data-track-id={`settings.local-bridge.managed-tier-${tier}`}
																className="naia-managed-tier-btn"
																onClick={() => setSelectedTierFilter(tier)}
																onKeyDown={(e) =>
																	handleTierTabKeyDown(e, tier)
																}
															>
																{tierLabels[tier]}
																{isRecommended
																	? ` · ${t("localBridge.managedRecommended")}`
																	: ""}
															</button>
														);
													})}
												</div>

												<div
													className="naia-managed-list"
													role="tabpanel"
													id="local-bridge-managed-tier-panel"
													aria-labelledby={`local-bridge-managed-tier-tab-${activeTier}`}
												>
													{tierModels.map((m) => {
														const isActiveModel =
															managedStatus?.activeModelId === m.id &&
															managedStatus?.phase === "ready";
														const isDownloadingThisModel =
															managedStatus?.phase === "downloading" &&
															managedStatus?.activeModelId === m.id;
														const canDeleteModel =
															m.installed &&
															!isActiveModel &&
															!isDownloadingThisModel;
														const isDeletingThisModel =
															managedDeletingModelId === m.id;
														const fitsSelectedGpu = modelFitsSelectedGpu(m);
														const isRecommendedModel =
															m.id === managedCatalog.recommendedModelId ||
															Boolean(m.defaultForTier);
														const sizeGb =
															typeof m.totalBytes === "number" &&
															m.totalBytes > 0
																? `${(m.totalBytes / 1024 ** 3).toFixed(1)} GB`
																: null;
														return (
															<div
																key={m.id}
																data-testid={`local-bridge-managed-model-${m.id}`}
																title={m.summary || undefined}
																className={`naia-managed-card${isRecommendedModel ? " naia-managed-card--recommended" : ""}${isActiveModel ? " naia-managed-card--active" : ""}`}
															>
																<div className="naia-managed-card-info">
																	<span>{m.label}</span>
																	{sizeGb && (
																		<span className="naia-managed-card-size">
																			{sizeGb}
																		</span>
																	)}
																	{isActiveModel && (
																		<span className="naia-managed-pill naia-managed-pill--running">
																			{t("localBridge.managedRunning")}
																		</span>
																	)}
																	{isRecommendedModel && (
																		<span className="naia-managed-pill naia-managed-pill--recommended">
																			{t("localBridge.managedRecommended")}
																		</span>
																	)}
																	{m.installed && (
																		<span className="naia-managed-pill naia-managed-pill--installed">
																			{t("localBridge.managedInstalled")}
																		</span>
																	)}
																	{m.multimodal && (
																		<span className="naia-managed-pill naia-managed-pill--neutral">
																			{t("localBridge.managedVision")}
																		</span>
																	)}
																	{m.speculativeDflash && (
																		<span className="naia-managed-pill naia-managed-pill--neutral">
																			DFlash
																		</span>
																	)}
																	{!isActiveModel && !fitsSelectedGpu && (
																		<span
																			data-testid={`local-bridge-managed-warning-${m.id}`}
																			title={
																				m.gpuWarning ||
																				t("localBridge.managedLowVram")
																			}
																			className="naia-managed-pill naia-managed-pill--warn"
																		>
																			{t("localBridge.managedLowVram")}
																		</span>
																	)}
																</div>

																<div className="naia-managed-card-actions">
																	{isActiveModel ? (
																		<button
																			type="button"
																			className="settings-btn-secondary"
																			data-testid={`local-bridge-managed-stop-${m.id}`}
																			disabled={managedBusy || managedStopping}
																			onClick={() =>
																				void handleStopManagedModel()
																			}
																		>
																			{managedStopping ||
																			managedStatus?.phase === "stopping"
																				? t("localBridge.managedStopping")
																				: t("localBridge.managedStop")}
																		</button>
																	) : (
																		<>
																			<button
																				type="button"
																				className="settings-btn-primary"
																				data-testid={`local-bridge-managed-start-${m.id}`}
																				disabled={
																					managedBusy ||
																					isBusyPhase ||
																					!fitsSelectedGpu
																				}
																				onClick={() =>
																					void handleStartManagedModel(m.id)
																				}
																			>
																				{m.installed
																					? t("localBridge.managedStart")
																					: t("localBridge.managedDownloadStart")}
																			</button>
																			{canDeleteModel && (
																				<button
																					type="button"
																					className="settings-btn-secondary"
																					data-testid={`local-bridge-managed-delete-${m.id}`}
																					disabled={
																						managedBusy ||
																						managedStopping ||
																						managedDeletingModelId !== null
																					}
																					onClick={() =>
																						void handleDeleteManagedModel(m)
																					}
																				>
																					{isDeletingThisModel
																						? t("localBridge.managedDeleting")
																						: t("localBridge.managedDelete")}
																				</button>
																			)}
																		</>
																	)}
																</div>
															</div>
														);
													})}
												</div>
											</>
										);
									})()}
									</>
								)}
							</div>
						)}

						{(!paired || !hardware) && !showManagedPrimary && (
							<div
								className="settings-field"
								data-testid="local-bridge-tts-cost-note"
								style={{ fontSize: scaledFontSize(15), opacity: 0.85 }}
							>
								{t("localBridge.ttsCostNote")}
							</div>
						)}

						{((paired && hardware) || showManagedPrimary) && (
							<details
								className="naia-bridge-advanced"
								data-testid="local-bridge-hardware-panel"
								open={!managedSupported}
							>
								<summary>{t("localBridge.managedAdvancedSummary")}</summary>
								<div
									style={{
										marginTop: "10px",
										display: "flex",
										flexDirection: "column",
										gap: "10px",
									}}
								>
									{showManagedPrimary && brainSubMode === "managed" && (
										<>
											{legacyBrainControls}
											<div>
												<button
													type="button"
													className="settings-btn-secondary"
													data-testid="local-bridge-managed-refresh-btn"
													disabled={managedBusy}
													onClick={() => void handleRefreshManagedCatalog()}
												>
													{t("localBridge.managedCatalogRefresh")}
												</button>
											</div>
										</>
									)}

									{hardware && (
										<>
											<div
												style={{
													fontWeight: 600,
													fontSize: scaledFontSize(15),
												}}
											>
												{t("localBridge.gpuHeader", {
													count: hardware.gpuCount,
												})}
											</div>
											{hardware.gpus.length > 0 ? (
												<ul
													style={{
														margin: 0,
														paddingLeft: "18px",
														fontSize: scaledFontSize(15),
														lineHeight: 1.5,
													}}
													data-testid="local-bridge-gpu-list"
												>
													{hardware.gpus.map((gpu) => (
														<li key={gpu.index}>
															{t("localBridge.gpuItem", {
																index: gpu.index,
																name: gpu.name,
																freeGb: (gpu.memoryFreeMb / 1024).toFixed(1),
																totalGb: (gpu.memoryTotalMb / 1024).toFixed(1),
															})}
														</li>
													))}
												</ul>
											) : (
												<div
													style={{ fontSize: scaledFontSize(15), opacity: 0.75 }}
												>
													{t("localBridge.noGpu")}
												</div>
											)}

											{hardware.gpus.length >= 2 && (
												<div
													style={{
														display: "grid",
														gridTemplateColumns: "1fr",
														gap: "8px",
													}}
													data-testid="local-bridge-multi-gpu-selects"
												>
													<label style={{ fontSize: scaledFontSize(15) }}>
														{t("localBridge.llmGpuLabel")}
														<select
															data-testid="local-bridge-llm-gpu-select"
															value={
																config.llmGpuIndex !== undefined
																	? String(config.llmGpuIndex)
																	: ""
															}
															onChange={(e) => {
																const nextGpuIndex =
																	e.target.value === ""
																		? undefined
																		: Number(e.target.value);
																handleLlmGpuIndexChange(nextGpuIndex);
															}}
														>
															<option value="">
																{t("localBridge.autoOption")}
															</option>
															{hardware.gpus.map((g) => (
																<option key={g.index} value={String(g.index)}>
																	GPU {g.index} ({g.name})
																</option>
															))}
														</select>
													</label>
												</div>
											)}
										</>
									)}
									<div
										data-testid="local-bridge-tts-cost-note"
										style={{ fontSize: scaledFontSize(13), opacity: 0.75 }}
									>
										{t("localBridge.ttsCostNote")}
									</div>
									{paired && !showConnectionSteps && (
										<div>
											<button
												type="button"
												className="settings-btn-secondary"
												data-testid="local-bridge-brain-revoke-btn"
												disabled={busy}
												onClick={() => void handleRevoke()}
											>
												{t("localBridge.revokeButton")}
											</button>
										</div>
									)}
								</div>
							</details>
						)}

						{viewMode !== "brain-only" && (
							<div className="settings-field settings-toggle-row">
								<label htmlFor="local-bridge-enable-toggle">
									{t("localBridge.enableToggleLabel")}
								</label>
								<input
									id="local-bridge-enable-toggle"
									type="checkbox"
									data-ui-control="switch"
									data-testid="local-bridge-enable-toggle"
									checked={enabled}
									onChange={(e) => handleToggleEngine(e.target.checked)}
								/>
							</div>
						)}
					</div>
				);
			})()}
		</section>
	);
}
