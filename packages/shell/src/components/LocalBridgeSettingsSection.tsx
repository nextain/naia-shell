import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import {
	isLocalBridgeWebFsActive,
	subscribeLocalBridgeWebFs,
} from "../lib/web-runtime/web-fs";
import { getAdkPath } from "../lib/adk-store";
import { NAIA_WEB_BASE_URL } from "../lib/config";
import { t } from "../lib/i18n";
import { naiaWebUrl } from "../lib/naia-instance-urls";
import {
	type LocalBridgeAdapter,
	type LocalBridgeAdapterInfo,
	type LocalBridgeConfig,
	type LocalBridgeHardwareInfo,
	type LocalBridgeHealth,
	type LocalBridgeModelOption,
	consumeLocalBridgeHashDiscovery,
	fetchLocalBridgeAdapters,
	fetchLocalBridgeHardware,
	fetchLocalBridgeModels,
	getLocalBridgeToken,
	hasSavedLocalBridgeConfig,
	loadLocalBridgeConfig,
	migrateLocalBridgeTokenStorage,
	pairLocalBridge,
	probeLocalBridge,
	resolveAvailableLocalBridgeAdapter,
	revokeLocalBridge,
	saveLocalBridgeConfig,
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
import { getWebChatEngine } from "../lib/web-runtime/web-engine-select";

export type LocalBridgeViewMode = "full" | "connection-only" | "brain-only";

export interface LocalBridgeSettingsSectionProps {
	fetchImpl?: typeof fetch;
	desktopIpc?: DesktopBridgeIpcDeps;
	embeddedInBrain?: boolean;
	viewMode?: LocalBridgeViewMode;
	onOpenConnectionSettings?: () => void;
	onBridgeActivated?: () => void;
	onBridgeDeactivated?: () => void;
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

export function LocalBridgeSettingsSection({
	fetchImpl,
	desktopIpc,
	embeddedInBrain = false,
	viewMode = "full",
	onOpenConnectionSettings,
	onBridgeActivated,
	onBridgeDeactivated,
}: LocalBridgeSettingsSectionProps) {
	const showBrainEngineSteps = viewMode !== "connection-only";
	const desktopAvailable = isDesktopBridgeIpcAvailable(desktopIpc);
	const [config, setConfig] = useState<LocalBridgeConfig>(() =>
		loadLocalBridgeConfig(),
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
	const [dynamicAdapters, setDynamicAdapters] = useState<
		LocalBridgeAdapterInfo[]
	>([]);
	const [pairCode, setPairCode] = useState("");
	const bridgeActive = useSyncExternalStore(
		subscribeLocalBridgeWebFs,
		isLocalBridgeWebFsActive,
		isLocalBridgeWebFsActive,
	);
	const [paired, setPaired] = useState<boolean>(() =>
		Boolean(getLocalBridgeToken()),
	);
	const showConnectionSteps = viewMode !== "brain-only" || !paired;
	const [enabled, setEnabled] = useState<boolean>(
		() => getWebChatEngine() === "local-bridge",
	);
	const [health, setHealth] = useState<LocalBridgeHealth | null>(null);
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

	const executionMode: LocalBridgeExecutionMode =
		config.adapter === "ssh" ? "remote-ssh" : "local";

	useEffect(() => {
		const discovered = consumeLocalBridgeHashDiscovery();
		if (!discovered) return;
		if (discovered.baseUrl) {
			setConfig((prev) => {
				const next: LocalBridgeConfig = {
					...prev,
					transportMode: "http",
					baseUrl: discovered.baseUrl as string,
				};
				saveLocalBridgeConfig(next);
				return next;
			});
		} else if (discovered.relayUrl || discovered.bridgeId) {
			setConfig((prev) => {
				const next: LocalBridgeConfig = {
					...prev,
					transportMode: "relay",
					...(discovered.relayUrl ? { relayUrl: discovered.relayUrl } : {}),
					...(discovered.bridgeId ? { bridgeId: discovered.bridgeId } : {}),
				};
				saveLocalBridgeConfig(next);
				return next;
			});
		}
		if (discovered.pairingCode) {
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
							const next: LocalBridgeConfig = {
								...prev,
								...(desktopCfg.transport_mode === "relay" ||
								desktopCfg.transport_mode === "http"
									? { transportMode: desktopCfg.transport_mode }
									: {}),
								...(desktopCfg.relay_url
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
		if (!paired) {
			setHardware(null);
			setCapabilities(null);
			setDynamicAdapters([]);
			return;
		}
		let cancelled = false;
		void fetchLocalBridgeHardware(config.baseUrl, fetchImpl).then((hw) => {
			if (cancelled) return;
			setHardware(hw);
		});
		void probeLocalBridgeCapabilities({
			baseUrl: config.baseUrl,
			fetchImpl,
		}).then((caps) => {
			if (cancelled) return;
			setCapabilities(caps);
		});
		void fetchLocalBridgeAdapters(config.baseUrl, { fetchImpl }).then((res) => {
			if (cancelled) return;
			if (res.ok && res.adapters.length > 0) {
				setDynamicAdapters(res.adapters);
				applyAdapterFallback(res.adapters);
			}
		});
		return () => {
			cancelled = true;
		};
	}, [paired, config.baseUrl, fetchImpl]);

	useEffect(() => {
		if (!showBrainEngineSteps || !paired || config.adapter === "ssh") {
			setLiveModels([]);
			return;
		}
		let cancelled = false;
		void fetchLocalBridgeModels(config.baseUrl, config.adapter, {
			endpoint: config.endpoint,
			fetchImpl,
		}).then((res) => {
			if (cancelled) return;
			if (res.ok && res.models.length > 0) {
				setLiveModels(res.models);
			} else {
				setLiveModels([]);
			}
		});
		return () => {
			cancelled = true;
		};
	}, [
		showBrainEngineSteps,
		paired,
		config.baseUrl,
		config.adapter,
		config.endpoint,
		fetchImpl,
	]);

	const updateConfig = (patch: Partial<LocalBridgeConfig>): LocalBridgeConfig => {
		const next: LocalBridgeConfig = {
			...loadLocalBridgeConfig(),
			...patch,
		};
		saveLocalBridgeConfig(next);
		setConfig((prev) => ({ ...prev, ...patch }));
		return next;
	};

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
			...config,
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
		setBusy(true);
		setStatusMessage(null);
		try {
			const res = await autoStartAndPairDesktopBridge({
				...desktopIpc,
				fetchImpl,
				persistToken: config.persistToken,
				workspaceAllow: parseWorkspaceAllowList(desktopWorkspaceAllow),
				allowExec: desktopAllowExec,
				allowBrowser: desktopAllowBrowser,
				relayUrl:
					config.transportMode === "relay" && config.relayUrl?.trim()
						? config.relayUrl.trim()
						: "",
			});
			if (!res.ok) {
				if (res.externalLoopbackRequired) {
					setExternalLoopbackRequired(true);
				}
				setStatusMessage(res.message);
				return;
			}
			const nextConfig: LocalBridgeConfig = {
				...config,
				baseUrl: res.baseUrl,
				...(res.snapshot.bridgeId ? { bridgeId: res.snapshot.bridgeId } : {}),
			};
			setConfig(nextConfig);
			saveLocalBridgeConfig(nextConfig);
			setDesktopSnapshot(res.snapshot);
			setPaired(true);
			setEnabled(true);
			activateLocalBridgeEngine({
				baseUrl: res.baseUrl,
				fetchImpl,
				onStatus: setStatusMessage,
			});
			onBridgeActivated?.();
			setStatusMessage(t("localBridge.statusDesktopStartComplete"));
		} finally {
			setBusy(false);
		}
	};

	const handleDesktopStop = async () => {
		if (!desktopAvailable) return;
		setBusy(true);
		setStatusMessage(null);
		try {
			await revokeLocalBridge(config.baseUrl, undefined, fetchImpl, {
				transportMode: config.transportMode,
				relayUrl: config.relayUrl,
				bridgeId: config.bridgeId,
			});
			await stopDesktopSidecar(desktopIpc);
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
			setBusy(false);
		}
	};

	const handleProbe = async () => {
		setBusy(true);
		setStatusMessage(null);
		try {
			const res = await probeLocalBridge(config.baseUrl, fetchImpl, {
				transportMode: config.transportMode,
				relayUrl: config.relayUrl,
				bridgeId: config.bridgeId,
			});
			setHealth(res);
			if (res.ok && Array.isArray(res.adapters) && res.adapters.length > 0) {
				setDynamicAdapters(res.adapters);
			}
			if (!res.ok) {
				setStatusMessage(res.error ?? t("localBridge.statusProbeFailedFallback"));
			}
		} finally {
			setBusy(false);
		}
	};

	const handlePair = async () => {
		const trimmed = pairCode.trim();
		if (!trimmed) return;
		setBusy(true);
		setStatusMessage(null);
		try {
			const res = await pairLocalBridge(config.baseUrl, trimmed, {
				persistToken: config.persistToken,
				fetchImpl,
				transportMode: config.transportMode,
				relayUrl: config.relayUrl,
				bridgeId: config.bridgeId,
			});
			if (res.ok) {
				setPaired(true);
				setPairCode("");
				setEnabled(true);
				saveLocalBridgeConfig(config);
				activateLocalBridgeEngine({
					baseUrl: config.baseUrl,
					fetchImpl,
					onStatus: setStatusMessage,
				});
				onBridgeActivated?.();
				setStatusMessage(t("localBridge.statusPairComplete"));
			} else {
				setStatusMessage(res.error ?? t("localBridge.statusPairFailedFallback"));
			}
		} finally {
			setBusy(false);
		}
	};

	const handleRevoke = async () => {
		setBusy(true);
		setStatusMessage(null);
		try {
			await revokeLocalBridge(config.baseUrl, undefined, fetchImpl, {
				transportMode: config.transportMode,
				relayUrl: config.relayUrl,
				bridgeId: config.bridgeId,
			});
			setPaired(false);
			setEnabled(false);
			deactivateLocalBridgeEngine();
			onBridgeDeactivated?.();
			setStatusMessage(t("localBridge.statusUnpaired"));
		} finally {
			setBusy(false);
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
		updateConfig({ adapter: nextAdapter, model: "" });
	};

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

			{!showConnectionSteps && (
				<div className="settings-field" data-testid="local-bridge-brain-status">
					<div className="settings-row">
						<span className="settings-hint">
							{t("localBridge.brainStatusLabel")}{" "}
							{paired
								? t("localBridge.brainStatusConnected")
								: t("localBridge.brainStatusUnconnected")}
							{config.baseUrl ? ` · ${config.baseUrl}` : ""}
						</span>
						{onOpenConnectionSettings && (
							<button
								type="button"
								className="btn-secondary"
								data-testid="local-bridge-open-general-btn"
								onClick={onOpenConnectionSettings}
							>
								{t("localBridge.openGeneralTab")}
							</button>
						)}
					</div>
				</div>
			)}

			{showConnectionSteps && (
				<>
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
								className="btn-primary"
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
						{desktopSnapshot?.running && desktopSnapshot.port && (
							<div
								className="settings-hint"
								data-testid="local-bridge-desktop-status"
							>
								{t("localBridge.desktopRunning", {
									host: desktopSnapshot.host ?? "127.0.0.1",
									port: String(desktopSnapshot.port),
								})}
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
								<strong>Pairing code</strong>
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

				<div className="settings-field">
					<label htmlFor="local-bridge-transport-mode">
						{t("localBridge.transportMode")}
					</label>
					<select
						id="local-bridge-transport-mode"
						data-testid="local-bridge-transport-mode"
						value={config.transportMode === "relay" ? "relay" : "http"}
						onChange={(e) => {
							const nextMode = e.target.value === "relay" ? "relay" : "http";
							updateConfig({
								transportMode: nextMode,
							});
							persistDesktopPermissions(
								desktopWorkspaceAllow,
								desktopAllowExec,
								desktopAllowBrowser,
								{ transportMode: nextMode },
							);
						}}
					>
						<option value="http">{t("localBridge.transportHttp")}</option>
						<option value="relay">{t("localBridge.transportRelay")}</option>
					</select>
				</div>

				{config.transportMode === "relay" && (
					<>
						<div className="settings-field">
							<label htmlFor="local-bridge-relay-url">
								{t("localBridge.relayUrl")}
							</label>
							<input
								id="local-bridge-relay-url"
								type="text"
								data-testid="local-bridge-relay-url"
								value={config.relayUrl ?? ""}
								onChange={(e) => {
									const nextRelayUrl = e.target.value;
									updateConfig({ relayUrl: nextRelayUrl });
									persistDesktopPermissions(
										desktopWorkspaceAllow,
										desktopAllowExec,
										desktopAllowBrowser,
										{ relayUrl: nextRelayUrl },
									);
								}}
								placeholder="wss://api.naia.land/relay"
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
								value={config.bridgeId ?? ""}
								onChange={(e) => {
									const nextBridgeId = e.target.value;
									updateConfig({ bridgeId: nextBridgeId });
									persistDesktopPermissions(
										desktopWorkspaceAllow,
										desktopAllowExec,
										desktopAllowBrowser,
										{ bridgeId: nextBridgeId },
									);
								}}
								placeholder="br_..."
							/>
						</div>
					</>
				)}

				<div className="settings-field">
					<label htmlFor="local-bridge-url">{t("localBridge.bridgeUrlLabel")}</label>
					<div className="settings-row">
						<input
							id="local-bridge-url"
							type="text"
							data-testid="local-bridge-url"
							value={config.baseUrl}
							onChange={(e) => updateConfig({ baseUrl: e.target.value })}
							placeholder="http://127.0.0.1:3940"
						/>
						<button
							type="button"
							className="btn-secondary"
							data-testid="local-bridge-probe-btn"
							disabled={busy}
							onClick={() => void handleProbe()}
						>
							{t("localBridge.probeButton")}
						</button>
					</div>
					{health && (
						<div
							className="settings-hint"
							data-testid="local-bridge-health-status"
						>
							{health.ok
								? health.version
									? t("localBridge.healthConnectedVersion", {
											version: health.version,
										})
									: t("localBridge.healthConnected")
								: t("localBridge.healthDisconnected", {
										error:
											health.error ?? t("localBridge.healthNoResponse"),
									})}
						</div>
					)}
					{health?.ok && health.adapters && health.adapters.length > 0 && (
						<ul
							className="settings-summary-list"
							data-testid="local-bridge-adapters-list"
						>
							{health.adapters.map((item) => (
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

				<div className="settings-field">
					<label htmlFor="local-bridge-pair-code">{t("localBridge.pairCodeLabel")}</label>
					<div className="settings-row">
						<input
							id="local-bridge-pair-code"
							type="text"
							inputMode="numeric"
							maxLength={6}
							data-testid="local-bridge-pair-code"
							value={pairCode}
							onChange={(e) => setPairCode(e.target.value)}
							placeholder="123456"
						/>
						<button
							type="button"
							className="btn-secondary"
							data-testid="local-bridge-pair-btn"
							disabled={busy || pairCode.trim().length === 0}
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
					<div className="settings-hint" data-testid="local-bridge-pair-status">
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
						data-testid="local-bridge-persist-token"
						checked={config.persistToken}
						onChange={(e) => {
							updateConfig({ persistToken: e.target.checked });
							migrateLocalBridgeTokenStorage(e.target.checked);
						}}
					/>
				</div>
			</div>
				</>
			)}

			{showBrainEngineSteps && (
			<div className="local-bridge-step-group">
				<div
					className="local-bridge-step-title"
					data-testid="local-bridge-step-3"
				>
					{viewMode === "brain-only"
						? t("localBridge.brainOnlyTitle")
						: t("localBridge.step3Title")}
				</div>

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
									handleAiEngineChange(e.target.value as LocalAiEngineAdapter)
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
							<div className="settings-field">
								<label htmlFor="local-bridge-endpoint">
									{t("localBridge.endpointLabel")}
								</label>
								<input
									id="local-bridge-endpoint"
									type="text"
									data-testid="local-bridge-endpoint"
									value={config.endpoint ?? ""}
									onChange={(e) => updateConfig({ endpoint: e.target.value })}
									placeholder="http://127.0.0.1:11434/v1"
								/>
							</div>
						)}

						<div className="settings-field">
							<label htmlFor="local-bridge-model">{t("localBridge.modelLabel")}</label>
							{(() => {
								const adapterKey = (
									config.adapter === "ssh" ? "agy" : config.adapter
								) as LocalAiEngineAdapter;
					const fallbackPresets = MODEL_PRESETS[adapterKey] ?? [];
					const defaultOpt = fallbackPresets.find((preset) => preset.value === "") ?? {
									value: "",
						label:
							adapterKey === "opencode"
								? t("localBridge.modelDefaultOpencode")
								: t("localBridge.modelDefaultAuto"),
								};
								const presets =
									liveModels.length > 0
										? [
												defaultOpt,
												...liveModels.map((m) => ({
													value: m.id,
													label: m.label,
												})),
											]
						: [
							defaultOpt,
							...fallbackPresets.filter((preset) => preset.value !== ""),
						];
								const currentVal = (config.model ?? "").trim();
								const isPreset = presets.some((p) => p.value === currentVal);
								const selectVal =
									customModelMode || (currentVal.length > 0 && !isPreset)
										? CUSTOM_MODEL_SENTINEL
										: currentVal;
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
													updateConfig({ model: next });
												}
											}}
										>
											{presets.map((opt) => (
												<option key={opt.value || "default"} value={opt.value}>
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
												onChange={(e) => updateConfig({ model: e.target.value })}
												placeholder={
													MODEL_PLACEHOLDERS[adapterKey] ??
													t("localBridge.modelNamePlaceholder")
												}
											/>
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

				<div
					className="settings-field"
					data-testid="local-bridge-tts-cost-note"
					style={{ fontSize: "12px", opacity: 0.85 }}
				>
					{t("localBridge.ttsCostNote")}
				</div>

				{paired && hardware && (
					<div
						className="settings-field"
						data-testid="local-bridge-hardware-panel"
						style={{
							marginTop: "8px",
							padding: "10px 12px",
							borderRadius: "8px",
							background: "rgba(15, 23, 42, 0.35)",
							border: "1px solid rgba(148, 163, 184, 0.2)",
							display: "flex",
							flexDirection: "column",
							gap: "8px",
						}}
					>
						<div style={{ fontWeight: 600, fontSize: "12px" }}>
							{t("localBridge.gpuHeader", { count: hardware.gpuCount })}
						</div>
						{hardware.gpus.length > 0 ? (
							<ul
								style={{
									margin: 0,
									paddingLeft: "18px",
									fontSize: "12px",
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
							<div style={{ fontSize: "12px", opacity: 0.75 }}>
								{t("localBridge.noGpu")}
							</div>
						)}

						{hardware.gpus.length >= 2 && (
							<div
								style={{
									display: "grid",
									gridTemplateColumns: "1fr 1fr",
									gap: "8px",
								}}
								data-testid="local-bridge-multi-gpu-selects"
							>
								<label style={{ fontSize: "12px" }}>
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
											const next = updateConfig({
												llmGpuIndex: nextGpuIndex,
											});
											if (paired) {
												const token = getLocalBridgeToken();
												if (token && next.baseUrl.trim()) {
													syncAgentWorkerBridgeConfig({
														baseUrl: next.baseUrl,
														token,
														...(next.transportMode === "relay"
															? {
																	transportMode: next.transportMode,
																	...(next.relayUrl
																		? { relayUrl: next.relayUrl }
																		: {}),
																	...(next.bridgeId
																		? { bridgeId: next.bridgeId }
																		: {}),
																}
															: {}),
														llmGpuIndex: nextGpuIndex,
													});
												} else {
													syncAgentWorkerBridgeConfig();
												}
											}
										}}
									>
										<option value="">{t("localBridge.autoOption")}</option>
										{hardware.gpus.map((g) => (
											<option key={g.index} value={String(g.index)}>
												GPU {g.index} ({g.name})
											</option>
										))}
									</select>
								</label>
								<label style={{ fontSize: "12px" }}>
									{t("localBridge.voiceGpuLabel")}
									<select
										data-testid="local-bridge-voice-gpu-select"
										value={
											config.voiceGpuIndex !== undefined
												? String(config.voiceGpuIndex)
												: ""
										}
										onChange={(e) =>
											updateConfig({
												voiceGpuIndex:
													e.target.value === ""
														? undefined
														: Number(e.target.value),
											})
										}
									>
										<option value="">{t("localBridge.autoOption")}</option>
										{hardware.gpus.map((g) => (
											<option key={g.index} value={String(g.index)}>
												GPU {g.index} ({g.name})
											</option>
										))}
									</select>
								</label>
							</div>
						)}

						<div className="settings-toggle-row" style={{ fontSize: "12px" }}>
							<label htmlFor="local-bridge-voice-toggle">
								{t("localBridge.voiceToggleLabel")}{" "}
								<span style={{ opacity: 0.75 }}>
									(
									{hardware.voiceEngine.ttsReady
										? t("localBridge.voiceRunning")
										: t("localBridge.voiceStopped")}
									)
								</span>
							</label>
							<input
								id="local-bridge-voice-toggle"
								type="checkbox"
								data-testid="local-bridge-voice-toggle"
								checked={config.useLocalBridgeVoice === true}
								onChange={(e) =>
									updateConfig({ useLocalBridgeVoice: e.target.checked })
								}
							/>
						</div>
					</div>
				)}

				{viewMode !== "brain-only" && (
					<div className="settings-field settings-toggle-row">
						<label htmlFor="local-bridge-enable-toggle">
							{t("localBridge.enableToggleLabel")}
						</label>
						<input
							id="local-bridge-enable-toggle"
							type="checkbox"
							data-testid="local-bridge-enable-toggle"
							checked={enabled}
							onChange={(e) => handleToggleEngine(e.target.checked)}
						/>
					</div>
				)}
			</div>
			)}
		</section>
	);
}
