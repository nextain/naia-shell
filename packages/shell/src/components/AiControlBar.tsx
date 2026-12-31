import { useEffect, useRef, useState } from "react";
import { ShellIcon } from "./ShellIcon";
import { writeNaiaUiConfig } from "../lib/adk-store";
import { getCameraActions } from "../lib/avatar/camera-actions";
import {
	isBroadcastActive,
	setBroadcastBridgeSnapshot,
	useBroadcastBridge,
} from "../lib/broadcast-audio-bridge";
import {
	type AppConfig,
	loadConfig,
	loadConfigWithSecrets,
	saveConfig,
} from "../lib/config";
import { t } from "../lib/i18n";
import { isKioskDemo } from "../lib/kiosk-demo/flag";
import { isWebMode } from "../lib/web-runtime/web-assets";
import {
	getStoredLayoutOrientation,
	setStoredAvatarVisible,
	toggleLayoutOrientation,
	useAvatarVisible,
	useEffectiveLayoutOrientation,
} from "../lib/ui-preferences";
import { formatShortcutTextForPlatform } from "../lib/platform-shortcuts";
import {
	UI_PREFERENCE_KEYS,
	patchUiPreferences,
	useUiPreference,
} from "../lib/ui-preferences";
import { useAppStore } from "../stores/app";

function formatElapsedShort(seconds: number): string {
	const safe = Math.max(0, Math.floor(seconds));
	const mm = String(Math.floor(safe / 60)).padStart(2, "0");
	const ss = String(safe % 60).padStart(2, "0");
	return `${mm}:${ss}`;
}

/**
 * AiControlBar — fixed overlay on the avatar area (top-left of naia column).
 * Rendered inside `.naia-overlay` so it stays within the avatar column.
 * Contains: AI interference toggle, TTS toggle, avatar joystick / pan / reset.
 */
export function AiControlBar({
	isNva = false,
	showCameraControls = true,
}: {
	isNva?: boolean;
	showCameraControls?: boolean;
}) {
	const controlsExpanded =
		useUiPreference<boolean>(
			UI_PREFERENCE_KEYS.avatarControlsExpanded,
			false,
		) === true;
	const layoutOrientation = useEffectiveLayoutOrientation();
	const manualOrientation = getStoredLayoutOrientation();
	const kioskDemo = isKioskDemo();
	const {
		aiInterferenceEnabled,
		toggleAiInterferenceEnabled,
		ttsEnabled,
		toggleTtsEnabled,
	} = useAppStore();
	const [joystickActive, setJoystickActive] = useState(false);
	const joystickActiveRef = useRef(false);
	const [panActive, setPanActive] = useState(false);
	const panActiveRef = useRef(false);
	const [proactive, setProactive] = useState({
		profile: "disabled" as NonNullable<AppConfig["proactiveSpeechProfile"]>,
		permitted: false,
		activityActive: false,
	});
	const broadcastBridge = useBroadcastBridge();
	const broadcastActive = isBroadcastActive(broadcastBridge.state);
	const avatarVisible = useAvatarVisible();
	const avatarToggleLabel = avatarVisible
		? t("ai.avatarHide")
		: t("ai.avatarShow");

	useEffect(() => {
		let disposed = false;
		const refresh = () => {
			void loadConfigWithSecrets().then((config) => {
				if (!config || disposed) return;
				const profile = config.proactiveSpeechProfile ?? "disabled";
				setProactive((current) => ({
					...current,
					profile,
					permitted: config.proactiveSpeechPermitted === true,
				}));
				setBroadcastBridgeSnapshot({
					hasStreamKey: Boolean(config.broadcastStreamKey?.trim()),
				});
			});
		};
		const onActivity = (event: Event) => {
			const active =
				(event as CustomEvent<{ active?: boolean }>).detail?.active === true;
			setProactive((current) => ({ ...current, activityActive: active }));
		};
		refresh();
		window.addEventListener("naia-config-changed", refresh);
		window.addEventListener("naia-proactive-activity-state", onActivity);
		return () => {
			disposed = true;
			window.removeEventListener("naia-config-changed", refresh);
			window.removeEventListener("naia-proactive-activity-state", onActivity);
		};
	}, []);

	// #510 — 능동발화는 TTS와 독립: TTS 꺼짐이면 발화만 생략되고 텍스트로 도착한다
	//        (canSpeakProactiveText가 발화 여부를 판정). 버튼은 프로필 유무만 본다.
	const proactiveBlocked = proactive.profile === "disabled";
	const proactiveActive = proactive.permitted && proactive.activityActive;
	const proactiveTitle = proactiveBlocked
		? t("ai.proactiveBlocked")
		: proactive.permitted
			? t("ai.proactiveStop")
			: t("ai.proactiveStart");

	const toggleProactive = () => {
		if (proactiveBlocked) return;
		void (async () => {
			const config = await loadConfigWithSecrets();
			if (!config) return;
			const permitted = !proactive.permitted;
			const next = { ...config, proactiveSpeechPermitted: permitted };
			const persisted = await writeNaiaUiConfig(
				next as unknown as Record<string, unknown>,
			);
			if (!persisted) return;
			saveConfig(next);
			window.dispatchEvent(
				new CustomEvent("naia-proactive-permission-change", {
					detail: { permitted },
				}),
			);
		})();
	};

	const zoomControls = (
		<>
			<button
				type="button"
				className="bgm-ai-toggle ai-control-bar__zoom"
				aria-label={t("ai.avatarZoomIn")}
				data-usage-event="ai-control-bar.button-4.click"
				title={t("ai.avatarZoomIn")}
				onClick={() => {
					const camera = getCameraActions();
					camera.zoom(0.1);
					camera.save();
				}}
			>
				<span className="bgm-ai-toggle__dot" /><ShellIcon name="plus" size={16} />
			</button>

			<button
				type="button"
				className="bgm-ai-toggle ai-control-bar__zoom"
				aria-label={t("ai.avatarZoomOut")}
				data-usage-event="ai-control-bar.button-5.click"
				title={t("ai.avatarZoomOut")}
				onClick={() => {
					const camera = getCameraActions();
					camera.zoom(-0.1);
					camera.save();
				}}
			>
				<span className="bgm-ai-toggle__dot" /><ShellIcon name="minus" size={16} />
			</button>
		</>
	);

	const interferenceLabel = formatShortcutTextForPlatform(
		aiInterferenceEnabled ? t("ai.interferenceOn") : t("ai.interferenceOff"),
	);

	return (
		<div className="ai-control-bar">
			<button
				type="button"
				data-testid="ai-bar-interference-btn"
				className={`bgm-ai-toggle bgm-ai-toggle--icon${aiInterferenceEnabled ? " bgm-ai-toggle--active" : ""}`}
				data-usage-event="ai-control-bar.toggle-ai-interference-enabled-1.click"
				onClick={toggleAiInterferenceEnabled}
				aria-label={interferenceLabel}
				aria-pressed={aiInterferenceEnabled}
				title={interferenceLabel}
			>
				<svg
					className="bgm-ai-toggle__icon"
					viewBox="0 0 24 24"
					aria-hidden="true"
				>
					<rect x="5" y="7" width="14" height="12" rx="3" />
					<path d="M12 3v4M8 12h.01M16 12h.01M9 16h6" />
					{!aiInterferenceEnabled && (
						<path data-off-slash="true" d="M3 3l18 18" />
					)}
				</svg>
			</button>

			<button
				type="button"
				data-testid="ai-bar-tts-btn"
				data-control-state={ttsEnabled ? "on" : "off"}
				className={`bgm-ai-toggle bgm-ai-toggle--icon${ttsEnabled ? " bgm-ai-toggle--active" : ""}`}
				data-usage-event="ai-control-bar.toggle-tts-enabled-2.click"
				onClick={() => {
					const enabled = !ttsEnabled;
					toggleTtsEnabled();
					const cfg = loadConfig();
					if (cfg) saveConfig({ ...cfg, ttsEnabled: enabled });
					window.dispatchEvent(
						new CustomEvent("naia:tts-enabled-change", {
							detail: { enabled },
						}),
					);
				}}
				aria-label={ttsEnabled ? t("ai.ttsOn") : t("ai.ttsOff")}
				aria-pressed={ttsEnabled}
				title={ttsEnabled ? t("ai.ttsOn") : t("ai.ttsOff")}
			>
				<svg
					className="bgm-ai-toggle__icon"
					viewBox="0 0 24 24"
					aria-hidden="true"
				>
					<path d="M4 9v6h4l5 4V5L8 9H4zm12-1c2 2 2 6 0 8m2-11c4 4 4 10 0 14" />
					{!ttsEnabled && <path data-off-slash="true" d="M3 3l18 18" />}
				</svg>
			</button>
			<button
				type="button"
				data-testid="layout-orientation-toggle"
				data-layout-orientation={layoutOrientation}
				className={`bgm-ai-toggle bgm-ai-toggle--icon${manualOrientation !== null ? " bgm-ai-toggle--active" : ""}`}
				aria-pressed={manualOrientation !== null}
				aria-label={
					layoutOrientation === "portrait"
						? t("hardkoG1a.layout.switchLandscape")
						: t("hardkoG1a.layout.switchPortrait")
				}
				title={
					layoutOrientation === "portrait"
						? t("hardkoG1a.layout.switchLandscape")
						: t("hardkoG1a.layout.switchPortrait")
				}
				onClick={() => {
					const next = toggleLayoutOrientation(layoutOrientation);
					if (isKioskDemo()) {
						const store = useAppStore.getState();
						if (next === "landscape" && store.activeApp === null) {
							store.setActiveApp("workspace");
						} else if (next === "portrait" && store.activeApp === "workspace") {
							store.setActiveApp(null);
						}
					}
				}}
			>
				<span className="bgm-ai-toggle__dot" />
				{layoutOrientation === "portrait" ? (
					<svg
						className="bgm-ai-toggle__icon"
						viewBox="0 0 24 24"
						aria-hidden="true"
					>
						<rect x="3" y="6" width="18" height="12" rx="2" />
						<path d="M10 6v12" />
					</svg>
				) : (
					<svg
						className="bgm-ai-toggle__icon"
						viewBox="0 0 24 24"
						aria-hidden="true"
					>
						<rect x="6" y="3" width="12" height="18" rx="2" />
						<path d="M6 14h12" />
					</svg>
				)}
			</button>

			<button
				type="button"
				data-testid="ai-bar-proactive-btn"
				className={`bgm-ai-toggle bgm-ai-toggle--icon${proactive.permitted ? " bgm-ai-toggle--active" : ""}${proactiveBlocked ? " bgm-ai-toggle--blocked" : ""}`}
				data-usage-event="ai-control-bar.toggle-proactive-3.click"
				onClick={toggleProactive}
				aria-pressed={proactive.permitted}
				aria-label={proactiveTitle}
				aria-describedby="proactive-control-tooltip"
				title={proactiveTitle}
				data-proactive-state={
					proactiveBlocked
						? "blocked"
						: proactiveActive
							? "active"
							: proactive.permitted
								? "ready"
								: "off"
				}
			>
				<span className="bgm-ai-toggle__dot" />
				<svg
					className="bgm-ai-toggle__icon"
					viewBox="0 0 24 24"
					aria-hidden="true"
				>
					<path d="M12 3v3m0 12v3M3 12h3m12 0h3M5.64 5.64l2.12 2.12m8.48 8.48 2.12 2.12m0-12.72-2.12 2.12M7.76 16.24l-2.12 2.12" />
					<circle cx="12" cy="12" r="3.25" />
				</svg>
				<span
					id="proactive-control-tooltip"
					className="ai-control-tooltip"
					role="tooltip"
				>
					{proactiveTitle}
				</span>
			</button>

			<button
				type="button"
				data-testid="toggle-avatar-visibility"
				className={`bgm-ai-toggle bgm-ai-toggle--icon${avatarVisible ? " bgm-ai-toggle--active" : ""}`}
				data-usage-event="ai-control-bar.toggle-avatar-visibility.click"
				data-track-id="shell.avatar.toggle-visibility"
				onClick={() => setStoredAvatarVisible(!avatarVisible)}
				aria-pressed={avatarVisible}
				aria-label={avatarToggleLabel}
				title={avatarToggleLabel}
			>
				<svg
					className="bgm-ai-toggle__icon"
					viewBox="0 0 24 24"
					aria-hidden="true"
				>
					<circle cx="12" cy="8" r="4" />
					<path d="M5 20c0-3.87 3.13-7 7-7s7 3.13 7 7" />
					{!avatarVisible && <path data-off-slash="true" d="M3 3l18 18" />}
				</svg>
			</button>

			{!kioskDemo && !isWebMode() && (
				<button
					type="button"
					data-testid="ai-bar-broadcast-btn"
				data-broadcast-state={broadcastBridge.state}
				className={`bgm-ai-toggle bgm-ai-toggle--icon${broadcastActive ? " bgm-ai-toggle--active" : ""}${!broadcastBridge.hasStreamKey && !broadcastActive ? " bgm-ai-toggle--blocked" : ""}`}
				disabled={!broadcastBridge.hasStreamKey && !broadcastActive}
				aria-pressed={broadcastActive}
				aria-describedby="broadcast-control-tooltip"
				aria-label={
					!broadcastBridge.hasStreamKey && !broadcastActive
						? t("broadcast.keyRequiredHint")
						: broadcastBridge.state === "live"
							? `${t("broadcast.btnLabel")} ${formatElapsedShort(broadcastBridge.elapsedSeconds)}`
							: broadcastBridge.state === "disconnected"
								? `${t("broadcast.btnLabel")} · ${t("broadcast.disconnectedLabel")}`
								: t("broadcast.btnLabel")
				}
				title={
					!broadcastBridge.hasStreamKey && !broadcastActive
						? t("broadcast.keyRequiredHint")
						: t("broadcast.btnLabel")
				}
				data-usage-event="ai-control-bar.main-merge-1.click"
				onClick={() => {
					void import("../lib/broadcast-client").then(({ toggleBroadcast }) =>
						toggleBroadcast().catch(() => {}),
					);
				}}
			>
				<span
					className="bgm-ai-toggle__dot"
					style={
						broadcastBridge.state === "live"
							? { background: "#ef4444" }
							: broadcastBridge.state === "disconnected"
								? { background: "#f59e0b" }
								: undefined
					}
				/>
				<svg
					className="bgm-ai-toggle__icon"
					viewBox="0 0 24 24"
					aria-hidden="true"
				>
					<circle cx="12" cy="12" r="2" />
					<path d="M16.2 7.8a6 6 0 0 1 0 8.4M7.8 16.2a6 6 0 0 1 0-8.4M19.1 4.9a10 10 0 0 1 0 14.2M4.9 19.1a10 10 0 0 1 0-14.2" />
				</svg>
				{broadcastBridge.state === "live" && (
					<span className="bgm-ai-toggle__elapsed">
						{formatElapsedShort(broadcastBridge.elapsedSeconds)}
					</span>
				)}
				<span
					id="broadcast-control-tooltip"
					className="ai-control-tooltip"
					role="tooltip"
				>
					{!broadcastBridge.hasStreamKey && !broadcastActive
						? t("broadcast.keyRequiredHint")
						: t("broadcast.btnLabel")}
				</span>
				</button>
			)}

			{showCameraControls && (
				<>
					<div className="ai-control-bar__sep" />

			<button
				type="button"
				className="bgm-ai-toggle"
				aria-label={t("ai.avatarControls")}
				title={t("ai.avatarControls")}
				aria-expanded={controlsExpanded}
				aria-controls="avatar-camera-controls"
				data-usage-event="ai-control-bar.main-merge-2.click"
				onClick={() =>
					void patchUiPreferences({
						[UI_PREFERENCE_KEYS.avatarControlsExpanded]: !controlsExpanded,
					})
				}
			>
				<ShellIcon name="gear" size={18} />
			</button>
			{controlsExpanded && (
				<div
					id="avatar-camera-controls"
					className={`ai-control-bar__camera${isNva ? " ai-control-bar__camera--nva" : ""}`}
				>
					{isNva && zoomControls}

					{!isNva && (
						<button
							type="button"
							className={`bgm-ai-toggle${joystickActive ? " bgm-ai-toggle--active" : ""}`}
							aria-label={t("ai.avatarRotate")}
							title={t("ai.avatarRotate")}
							style={{
								cursor: joystickActive ? "grabbing" : "grab",
								touchAction: "none",
							}}
							onPointerDown={(e) => {
								e.currentTarget.setPointerCapture(e.pointerId);
								joystickActiveRef.current = true;
								setJoystickActive(true);
							}}
							onPointerMove={(e) => {
								if (!joystickActiveRef.current) return;
								getCameraActions().rotate(e.movementX, e.movementY);
							}}
							onPointerUp={(e) => {
								e.currentTarget.releasePointerCapture(e.pointerId);
								joystickActiveRef.current = false;
								setJoystickActive(false);
								getCameraActions().save();
							}}
							onPointerCancel={(e) => {
								e.currentTarget.releasePointerCapture(e.pointerId);
								joystickActiveRef.current = false;
								setJoystickActive(false);
							}}
						>
							<span className="bgm-ai-toggle__dot" /><ShellIcon name="rotate" size={16} />
						</button>
					)}
					<button
						type="button"
						className={`bgm-ai-toggle${panActive ? " bgm-ai-toggle--active" : ""}`}
						aria-label={t("ai.avatarPan")}
						title={t("ai.avatarPan")}
						style={{
							cursor: panActive ? "grabbing" : "grab",
							touchAction: "none",
						}}
						onPointerDown={(e) => {
							e.currentTarget.setPointerCapture(e.pointerId);
							panActiveRef.current = true;
							setPanActive(true);
						}}
						onPointerMove={(e) => {
							if (!panActiveRef.current) return;
							getCameraActions().pan(e.movementX, e.movementY);
						}}
						onPointerUp={(e) => {
							e.currentTarget.releasePointerCapture(e.pointerId);
							panActiveRef.current = false;
							setPanActive(false);
							getCameraActions().save();
						}}
						onPointerCancel={(e) => {
							e.currentTarget.releasePointerCapture(e.pointerId);
							panActiveRef.current = false;
							setPanActive(false);
						}}
					>
						<span className="bgm-ai-toggle__dot" /><ShellIcon name="move" size={16} />
					</button>

					{!isNva && zoomControls}
					<button
						type="button"
						className="bgm-ai-toggle"
						aria-label={t("ai.avatarReset")}
						data-usage-event="ai-control-bar.button-6.click"
						title={t("ai.avatarReset")}
						onClick={() => getCameraActions().reset()}
					>
						<span className="bgm-ai-toggle__dot" /><ShellIcon name="reset" size={16} />
					</button>
					</div>
					)}
				</>
			)}
		</div>
	);
}
