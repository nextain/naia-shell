import { useEffect, useState } from "react";
import { emitWebEvent } from "../lib/web-runtime/event-bus";
import {
	type LocalBridgeAdapter,
	type LocalBridgeConfig,
	type LocalBridgeHealth,
	createLocalBridgeAgent,
	getLocalBridgeToken,
	loadLocalBridgeConfig,
	pairLocalBridge,
	probeLocalBridge,
	revokeLocalBridge,
	saveLocalBridgeConfig,
} from "../lib/web-runtime/local-bridge-client";
import {
	type DesktopBridgeIpcDeps,
	type DesktopSidecarSnapshot,
	autoStartAndPairDesktopBridge,
	getDesktopSidecarStatus,
	isDesktopBridgeIpcAvailable,
	stopDesktopSidecar,
} from "../lib/web-runtime/local-bridge-desktop-ipc";
import {
	getWebChatEngine,
	setLocalBridgeAgent,
	setWebChatEngine,
} from "../lib/web-runtime/web-engine-select";

export interface LocalBridgeSettingsSectionProps {
	fetchImpl?: typeof fetch;
	desktopIpc?: DesktopBridgeIpcDeps;
}

const MAS_SANDBOX_NOTICE =
	"macOS App Store 샌드박스 환경에서는 터미널에서 naia-bridge를 직접 실행한 뒤 아래 6자리 코드로 연결하세요.";

const ADAPTER_OPTIONS: Array<{ id: LocalBridgeAdapter; label: string }> = [
	{ id: "agy", label: "Antigravity (agy)" },
	{ id: "claude", label: "Claude Code (claude)" },
	{ id: "codex", label: "Codex (codex)" },
	{ id: "local-openai", label: "Local OpenAI (Ollama / vLLM / LM Studio)" },
	{ id: "ssh", label: "SSH Remote Target (ssh)" },
];

export function LocalBridgeSettingsSection({
	fetchImpl,
	desktopIpc,
}: LocalBridgeSettingsSectionProps) {
	const desktopAvailable = isDesktopBridgeIpcAvailable(desktopIpc);
	const [config, setConfig] = useState<LocalBridgeConfig>(() =>
		loadLocalBridgeConfig(),
	);
	const [pairCode, setPairCode] = useState("");
	const [paired, setPaired] = useState<boolean>(() =>
		Boolean(getLocalBridgeToken()),
	);
	const [enabled, setEnabled] = useState<boolean>(
		() => getWebChatEngine() === "local-bridge",
	);
	const [health, setHealth] = useState<LocalBridgeHealth | null>(null);
	const [statusMessage, setStatusMessage] = useState<string | null>(null);
	const [busy, setBusy] = useState(false);
	const [desktopSnapshot, setDesktopSnapshot] =
		useState<DesktopSidecarSnapshot | null>(null);
	const [externalLoopbackRequired, setExternalLoopbackRequired] =
		useState(false);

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
		return () => {
			cancelled = true;
		};
	}, [desktopAvailable, desktopIpc]);

	const updateConfig = (patch: Partial<LocalBridgeConfig>) => {
		setConfig((prev) => {
			const next: LocalBridgeConfig = { ...prev, ...patch };
			saveLocalBridgeConfig(next);
			return next;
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
			};
			setConfig(nextConfig);
			saveLocalBridgeConfig(nextConfig);
			setDesktopSnapshot(res.snapshot);
			setPaired(true);
			setEnabled(true);
			setLocalBridgeAgent(
				createLocalBridgeAgent({
					emit: emitWebEvent,
					fetchImpl,
				}),
			);
			setWebChatEngine("local-bridge");
			setStatusMessage("Embedded bridge started and paired");
		} finally {
			setBusy(false);
		}
	};

	const handleDesktopStop = async () => {
		if (!desktopAvailable) return;
		setBusy(true);
		setStatusMessage(null);
		try {
			await revokeLocalBridge(config.baseUrl, undefined, fetchImpl);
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
			setLocalBridgeAgent(null);
			setWebChatEngine("direct");
			setStatusMessage("Embedded bridge stopped");
		} finally {
			setBusy(false);
		}
	};

	const handleProbe = async () => {
		setBusy(true);
		setStatusMessage(null);
		try {
			const res = await probeLocalBridge(config.baseUrl, fetchImpl);
			setHealth(res);
			if (!res.ok) {
				setStatusMessage(res.error ?? "Connection failed");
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
			});
			if (res.ok) {
				setPaired(true);
				setPairCode("");
				setStatusMessage("Paired");
			} else {
				setStatusMessage(res.error ?? "Pairing failed");
			}
		} finally {
			setBusy(false);
		}
	};

	const handleRevoke = async () => {
		setBusy(true);
		setStatusMessage(null);
		try {
			await revokeLocalBridge(config.baseUrl, undefined, fetchImpl);
			setPaired(false);
			setEnabled(false);
			setLocalBridgeAgent(null);
			setWebChatEngine("direct");
			setStatusMessage("Disconnected");
		} finally {
			setBusy(false);
		}
	};

	const handleToggleEngine = (nextEnabled: boolean) => {
		setEnabled(nextEnabled);
		if (nextEnabled) {
			saveLocalBridgeConfig(config);
			setLocalBridgeAgent(
				createLocalBridgeAgent({
					emit: emitWebEvent,
					fetchImpl,
				}),
			);
			setWebChatEngine("local-bridge");
		} else {
			setLocalBridgeAgent(null);
			setWebChatEngine("direct");
		}
	};

	return (
		<section
			className="local-bridge-settings"
			data-testid="local-bridge-settings-section"
		>
			<div className="settings-section-divider">
				<span>Local Bridge (Web + Bridge = App)</span>
			</div>

			{desktopAvailable && (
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
							Embedded sidecar running on{" "}
							{desktopSnapshot.host ?? "127.0.0.1"}:{desktopSnapshot.port}
						</div>
					)}
				</div>
			)}

			<div className="settings-hint" data-testid="local-bridge-browser-notice">
				Phase 1 HTTP loopback (127.0.0.1) is recommended on Chromium/Firefox.
				Safari Mixed Content &amp; external WSS relay are scheduled for Phase 3.
			</div>

			<div className="settings-field">
				<label htmlFor="local-bridge-url">Bridge URL</label>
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
						Check Connection
					</button>
				</div>
				{health && (
					<div
						className="settings-hint"
						data-testid="local-bridge-health-status"
					>
						{health.ok
							? `Connected${health.version ? ` (v${health.version})` : ""}`
							: `Disconnected: ${health.error ?? "unreachable"}`}
					</div>
				)}
				{health?.ok && health.adapters && health.adapters.length > 0 && (
					<ul
						className="settings-summary-list"
						data-testid="local-bridge-adapters-list"
					>
						{health.adapters.map((item) => (
							<li key={item.id}>
								{item.id}: {item.available ? "ready" : "unavailable"}
							</li>
						))}
					</ul>
				)}
			</div>

			<div className="settings-field">
				<label htmlFor="local-bridge-pair-code">6-Digit Pairing Code</label>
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
						Pair
					</button>
					<button
						type="button"
						className="btn-secondary"
						data-testid="local-bridge-revoke-btn"
						disabled={busy}
						onClick={() => void handleRevoke()}
					>
						Disconnect / Revoke
					</button>
				</div>
				<div className="settings-hint" data-testid="local-bridge-pair-status">
					{paired ? "Paired" : "Not paired"}
					{statusMessage ? ` · ${statusMessage}` : ""}
				</div>
			</div>

			<div className="settings-field settings-toggle-row">
				<label htmlFor="local-bridge-persist-token">
					Persist token in localStorage (default: sessionStorage only)
				</label>
				<input
					id="local-bridge-persist-token"
					type="checkbox"
					data-testid="local-bridge-persist-token"
					checked={config.persistToken}
					onChange={(e) => updateConfig({ persistToken: e.target.checked })}
				/>
			</div>

			<div className="settings-field">
				<label htmlFor="local-bridge-adapter">Adapter</label>
				<select
					id="local-bridge-adapter"
					data-testid="local-bridge-adapter"
					value={config.adapter}
					onChange={(e) =>
						updateConfig({ adapter: e.target.value as LocalBridgeAdapter })
					}
				>
					{ADAPTER_OPTIONS.map((opt) => (
						<option key={opt.id} value={opt.id}>
							{opt.label}
						</option>
					))}
				</select>
			</div>

			{config.adapter === "local-openai" && (
				<>
					<div className="settings-field">
						<label htmlFor="local-bridge-endpoint">Local OpenAI Endpoint</label>
						<input
							id="local-bridge-endpoint"
							type="text"
							data-testid="local-bridge-endpoint"
							value={config.endpoint ?? ""}
							onChange={(e) => updateConfig({ endpoint: e.target.value })}
							placeholder="http://127.0.0.1:11434/v1"
						/>
					</div>
					<div className="settings-field">
						<label htmlFor="local-bridge-model">Model Name</label>
						<input
							id="local-bridge-model"
							type="text"
							data-testid="local-bridge-model"
							value={config.model ?? ""}
							onChange={(e) => updateConfig({ model: e.target.value })}
							placeholder="llama3.2"
						/>
					</div>
				</>
			)}

			{config.adapter === "ssh" && (
				<div className="settings-field">
					<label htmlFor="local-bridge-ssh-target">SSH Target (user@host)</label>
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

			<div className="settings-field settings-toggle-row">
				<label htmlFor="local-bridge-enable-toggle">
					Use Local Bridge Engine
				</label>
				<input
					id="local-bridge-enable-toggle"
					type="checkbox"
					data-testid="local-bridge-enable-toggle"
					checked={enabled}
					onChange={(e) => handleToggleEngine(e.target.checked)}
				/>
			</div>
		</section>
	);
}
