import { useEffect, useRef, useState } from "react";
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
	loadLocalBridgeConfig,
	pairLocalBridge,
	probeLocalBridge,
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

export const MANUAL_BRIDGE_RUN_CMD = "npx @nextain/naia-bridge";

const MAS_SANDBOX_NOTICE =
	"macOS App Store 샌드박스 환경에서는 터미널에서 naia-bridge를 직접 실행한 뒤 아래 6자리 코드로 연결하세요.";

const EXECUTION_MODE_OPTIONS: Array<{
	id: LocalBridgeExecutionMode;
	label: string;
}> = [
	{ id: "local", label: "로컬 PC (이 컴퓨터)" },
	{ id: "remote-ssh", label: "원격 서버 (SSH)" },
];

function getDefaultAiEngineOptions(): Array<{ id: string; label: string }> {
	return [
		{ id: "agy", label: "Antigravity (agy)" },
		{ id: "claude", label: "Claude Code (claude)" },
		{ id: "codex", label: "Codex (codex)" },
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
		case "gemini":
			return "Gemini CLI (gemini)";
		case "local-openai":
			return t("localBridge.localLlmEngine");
		default:
			return undefined;
	}
}

const MODEL_PLACEHOLDERS: Record<string, string> = {
	agy: "직접 입력 (예: gemini-4-neon-high)",
	claude: "직접 입력 (예: claude-opus-5-5 / claude-fable-5-2)",
	codex: "직접 입력 (예: gpt-6.2-sol / gpt-6.2-astra)",
	"local-openai": "직접 입력 (예: Qwen4-35B-A3B-Heretic-Q4_K_M)",
};

const CUSTOM_MODEL_SENTINEL = "__custom__";

const MODEL_PRESETS: Record<
	string,
	Array<{ value: string; label: string }>
> = {
	agy: [
		{ value: "", label: "기본 모델 (자동)" },
		{ value: "gemini-4-neon-high", label: "Gemini 4 Neon (High)" },
		{ value: "gemini-4-neon-xhigh", label: "Gemini 4 Neon (XHigh)" },
		{ value: "gemini-4-neon-medium", label: "Gemini 4 Neon (Medium)" },
		{ value: "gemini-4-carbon-high", label: "Gemini 4 Carbon (High)" },
		{ value: "gemini-4-carbon-medium", label: "Gemini 4 Carbon (Medium)" },
		{ value: "gemini-4-hydrogen-high", label: "Gemini 4 Hydrogen (High)" },
		{ value: "gemini-4-hydrogen-medium", label: "Gemini 4 Hydrogen (Medium)" },
		{ value: "claude-opus-5-5-high", label: "Claude Opus 5.5 (High)" },
		{ value: "claude-opus-5-5-medium", label: "Claude Opus 5.5 (Medium)" },
		{ value: "claude-sonnet-5-5-high", label: "Claude Sonnet 5.5 (High)" },
		{ value: "claude-sonnet-5-5-medium", label: "Claude Sonnet 5.5 (Medium)" },
	],
	claude: [
		{ value: "", label: "기본 모델 (자동)" },
		{ value: "claude-opus-5-5", label: "Claude Opus 5.5" },
		{ value: "claude-fable-5-2", label: "Claude Fable 5.2" },
		{ value: "claude-sonnet-5-5", label: "Claude Sonnet 5.5" },
		{ value: "claude-haiku-5-5", label: "Claude Haiku 5.5" },
	],
	codex: [
		{ value: "", label: "기본 모델 (자동)" },
		{ value: "gpt-6.2-sol", label: "GPT-6.2-Sol" },
		{ value: "gpt-6.2-astra", label: "GPT-6.2-Astra" },
		{ value: "gpt-6.1-terra", label: "GPT-6.1 Terra" },
		{ value: "gpt-6.1-sol", label: "GPT-6.1-Sol" },
		{ value: "gpt-6-astra", label: "GPT-6-Astra" },
		{ value: "gpt-6-sol", label: "GPT-6-Sol" },
		{ value: "gpt-6-luna", label: "GPT-6-Luna" },
	],
	"local-openai": [
		{ value: "", label: "서버 기본 모델 (자동)" },
		{ value: "Qwen4-35B-A3B-Heretic-Q4_K_M", label: "Qwen4 35B A3B" },
		{ value: "Inkling-2-Mini-Uncensored", label: "Inkling 2 Mini" },
		{ value: "llama3.3", label: "Llama 3.3" },
		{ value: "gemma3", label: "Gemma 3" },
	],
};

export function LocalBridgeSettingsSection({
	fetchImpl,
	desktopIpc,
	embeddedInBrain = false,
	viewMode = "full",
	onOpenConnectionSettings,
	onBridgeActivated,
	onBridgeDeactivated,
}: LocalBridgeSettingsSectionProps) {
	const showConnectionSteps = viewMode !== "brain-only";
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
	const [paired, setPaired] = useState<boolean>(() =>
		Boolean(getLocalBridgeToken()),
	);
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
	const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

	const executionMode: LocalBridgeExecutionMode =
		config.adapter === "ssh" ? "remote-ssh" : "local";

	useEffect(() => {
		const discovered = consumeLocalBridgeHashDiscovery();
		if (!discovered) return;
		if (discovered.relayUrl || discovered.bridgeId) {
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
			setStatusMessage("내장 브리지 시작 및 페어링 완료");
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
			setStatusMessage("내장 브리지 중지됨");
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
				setStatusMessage(res.error ?? "연결 실패");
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
				setStatusMessage("페어링 완료 · 로컬 브릿지 두뇌 활성화됨");
			} else {
				setStatusMessage(res.error ?? "페어링 실패");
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
			setStatusMessage("연결 해제됨");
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
				setStatusMessage(
					"클립보드 복사를 지원하지 않는 환경입니다. 명령어를 직접 복사해 주세요.",
				);
				return;
			}
			await clipboard.writeText(MANUAL_BRIDGE_RUN_CMD);
			setCopiedManual(true);
			if (copyTimerRef.current) {
				clearTimeout(copyTimerRef.current);
			}
			copyTimerRef.current = setTimeout(() => {
				setCopiedManual(false);
			}, 2000);
		} catch {
			setStatusMessage(
				"클립보드 복사에 실패했습니다. 명령어를 직접 복사해 주세요.",
			);
		}
	};

	const handleExecutionModeChange = (nextMode: LocalBridgeExecutionMode) => {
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
					<span>로컬 브릿지 (NAIA Bridge)</span>
				</div>
			)}

			{!showConnectionSteps && (
				<div className="settings-field" data-testid="local-bridge-brain-status">
					<div className="settings-row">
						<span className="settings-hint">
							브릿지 상태: {paired ? "연결됨 (페어링 완료)" : "미연결"}
							{config.baseUrl ? ` · ${config.baseUrl}` : ""}
						</span>
						{onOpenConnectionSettings && (
							<button
								type="button"
								className="btn-secondary"
								data-testid="local-bridge-open-general-btn"
								onClick={onOpenConnectionSettings}
							>
								일반 탭에서 브릿지 연결·관리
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
					1단계 · 브리지 실행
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
								내장 브리지 시작 및 자동 페어링
							</button>
							<button
								type="button"
								className="btn-secondary"
								data-testid="local-bridge-desktop-stop-btn"
								disabled={busy}
								onClick={() => void handleDesktopStop()}
							>
								내장 브리지 중지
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
								{MAS_SANDBOX_NOTICE}
							</div>
						)}
						{desktopSnapshot?.running && desktopSnapshot.port && (
							<div
								className="settings-hint"
								data-testid="local-bridge-desktop-status"
							>
								내장 브리지 실행 중 ({desktopSnapshot.host ?? "127.0.0.1"}:
								{desktopSnapshot.port})
							</div>
						)}
					</div>
				) : (
					<div
						className="local-bridge-desktop-card"
						data-testid="local-bridge-desktop-download-note"
					>
						<strong>권장: 데스크톱 Naia 앱 내장 브리지 (자동 페어링)</strong>
						<div>
							데스크톱 Naia 앱에는 자동 페어링 내장 브리지가 포함되어 있어 별도
							터미널 실행 없이 바로 연결할 수 있습니다.{" "}
							<a
								href={naiaWebUrl("download", NAIA_WEB_BASE_URL)}
								target="_blank"
								rel="noopener noreferrer"
							>
								데스크톱 앱 다운로드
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
						<span>터미널에서 직접 실행하기 (수동 실행 · Node 22+)</span>
						<span aria-hidden="true">{manualOpen ? "▾" : "▸"}</span>
					</button>
					{manualOpen && (
						<div
							id="local-bridge-manual-panel"
							className="local-bridge-manual-panel"
							data-testid="local-bridge-manual-panel"
						>
							<div className="settings-hint">
								아래 명령을 터미널에서 실행한 뒤 출력되는 6자리{" "}
								<strong>Pairing code</strong>를 아래 2단계 입력란에 넣으세요.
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
										{copiedManual ? "복사됨" : "복사"}
									</button>
								</div>
								<pre className="local-bridge-code-pre">
									<code data-testid="local-bridge-manual-cmd">
										{MANUAL_BRIDGE_RUN_CMD}
									</code>
								</pre>
							</div>
							<div
								className="settings-hint"
								data-testid="local-bridge-npm-permission-note"
							>
								macOS·Linux에서 전역 설치(npm i -g) 시 권한 오류(EACCES)가
								나면 sudo 없이 이렇게 설치하세요:{" "}
								<code>npm i -g --prefix ~/.local naia-bridge.tgz</code> 뒤{" "}
								<code>export PATH=&quot;$HOME/.local/bin:$PATH&quot;</code>{" "}
								(zsh는 ~/.zshrc에 추가). Windows는 기존 안내 그대로
								사용하세요.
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
					웹 브라우저에서는 Chromium(Chrome/Edge) 또는 Firefox 환경의 로컬
					연결(127.0.0.1)을 권장합니다.
				</div>
			</div>

			<div className="local-bridge-step-group">
				<div
					className="local-bridge-step-title"
					data-testid="local-bridge-step-2"
				>
					2단계 · 연결 및 페어링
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
					<label htmlFor="local-bridge-url">브리지 주소</label>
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
							연결 확인
						</button>
					</div>
					{health && (
						<div
							className="settings-hint"
							data-testid="local-bridge-health-status"
						>
							{health.ok
								? `연결됨${health.version ? ` (v${health.version})` : ""}`
								: `연결되지 않음: ${health.error ?? "응답 없음"}`}
						</div>
					)}
					{health?.ok && health.adapters && health.adapters.length > 0 && (
						<ul
							className="settings-summary-list"
							data-testid="local-bridge-adapters-list"
						>
							{health.adapters.map((item) => (
								<li key={item.id}>
									{item.id}: {item.available ? "사용 가능" : "미설치"}
								</li>
							))}
						</ul>
					)}
				</div>

				<div className="settings-field">
					<label htmlFor="local-bridge-pair-code">6자리 페어링 코드</label>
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
							연결
						</button>
						<button
							type="button"
							className="btn-secondary"
							data-testid="local-bridge-revoke-btn"
							disabled={busy}
							onClick={() => void handleRevoke()}
						>
							연결 해제
						</button>
					</div>
					<div className="settings-hint" data-testid="local-bridge-pair-help">
						{t("localBridge.pairHelp")}
					</div>
					<div className="settings-hint" data-testid="local-bridge-pair-status">
						{paired ? "페어링됨" : "미연결"}
						{statusMessage ? ` · ${statusMessage}` : ""}
					</div>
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
										로컬 명령 실행(exec):{" "}
										{capabilities.exec.enabled
											? `활성${capabilities.exec.workspaceRoot ? ` (${capabilities.exec.workspaceRoot})` : ""}`
											: "비활성 (--allow-exec 필요)"}
									</li>
								)}
								{capabilities.llmProviders.length > 0 && (
									<li>
										로컬 LLM:{" "}
										{capabilities.llmProviders
											.filter((p) => p.reachable)
											.map((p) => `${p.name}(${p.models.length})`)
											.join(", ") || "감지된 로컬 서버 없음"}
									</li>
								)}
								{capabilities.browser && (
									<li>
										브라우저 제어(CDP):{" "}
										{!capabilities.browser.enabled
											? "비활성 (--allow-browser 필요)"
											: capabilities.browser.reachable
												? `연결됨${capabilities.browser.browser ? ` (${capabilities.browser.browser})` : ""}`
												: "활성 (브라우저 디버그 포트 미응답)"}
									</li>
								)}
							</ul>
						)}
				</div>

				<div className="settings-field settings-toggle-row">
					<label htmlFor="local-bridge-persist-token">
						브라우저를 닫아도 연결 유지
					</label>
					<input
						id="local-bridge-persist-token"
						type="checkbox"
						data-testid="local-bridge-persist-token"
						checked={config.persistToken}
						onChange={(e) => updateConfig({ persistToken: e.target.checked })}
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
						? "실행 위치 및 AI 엔진 선택"
						: "3단계 · 실행 위치 및 AI 엔진 선택"}
				</div>

				<div className="settings-field">
					<label htmlFor="local-bridge-execution-mode">
						실행 위치 / 연결 방식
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
						{EXECUTION_MODE_OPTIONS.map((opt) => (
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
								AI 에이전트 / 두뇌 엔진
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
						</div>

						{config.adapter === "local-openai" && (
							<div className="settings-field">
								<label htmlFor="local-bridge-endpoint">
									로컬 OpenAI 엔드포인트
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
							<label htmlFor="local-bridge-model">모델 설정</label>
							{(() => {
								const adapterKey = (
									config.adapter === "ssh" ? "agy" : config.adapter
								) as LocalAiEngineAdapter;
								const fallbackPresets = MODEL_PRESETS[adapterKey] ?? [];
								const defaultOpt = fallbackPresets[0] ?? {
									value: "",
									label: "기본 모델 (자동)",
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
										: fallbackPresets;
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
											<option value={CUSTOM_MODEL_SENTINEL}>직접 입력...</option>
										</select>
										{selectVal === CUSTOM_MODEL_SENTINEL && (
											<input
												id="local-bridge-model-custom"
												type="text"
												data-testid="local-bridge-model-custom"
												value={config.model ?? ""}
												onChange={(e) => updateConfig({ model: e.target.value })}
												placeholder={
													MODEL_PLACEHOLDERS[adapterKey] ?? "모델 이름"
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
							SSH 대상 (user@host)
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
					브리지 대화의 음성 읽기는 게이트웨이 TTS로 처리되어 크레딧이 차감될 수 있습니다.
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
							호스트 GPU ({hardware.gpuCount}개 감지) · 로컬 음성 (VoxCPM2)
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
										GPU {gpu.index}: {gpu.name} (여유{" "}
										{(gpu.memoryFreeMb / 1024).toFixed(1)} /{" "}
										{(gpu.memoryTotalMb / 1024).toFixed(1)} GB)
									</li>
								))}
							</ul>
						) : (
							<div style={{ fontSize: "12px", opacity: 0.75 }}>
								NVIDIA GPU 미감지 (CPU / Apple Silicon 모드)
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
									로컬 LLM GPU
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
										<option value="">자동</option>
										{hardware.gpus.map((g) => (
											<option key={g.index} value={String(g.index)}>
												GPU {g.index} ({g.name})
											</option>
										))}
									</select>
								</label>
								<label style={{ fontSize: "12px" }}>
									로컬 음성(VoxCPM2) GPU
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
										<option value="">자동</option>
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
								브리지 경유 로컬 음성(VoxCPM2) 사용{" "}
								<span style={{ opacity: 0.75 }}>
									({hardware.voiceEngine.ttsReady ? "실행 중" : "미실행"})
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
							로컬 브릿지 엔진 사용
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
