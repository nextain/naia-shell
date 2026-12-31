import { AvatarConversationSettings } from "./AvatarConversationSettings";
import "./AvatarCompanionControls.css";
import { useEffect, useRef, useState } from "react";
import { writeNaiaUiConfig } from "../lib/adk-store";
import { getCameraActions } from "../lib/avatar/camera-actions";
import {
	type AppConfig,
	loadConfig,
	loadConfigWithSecrets,
	saveConfig,
} from "../lib/config";
import { t } from "../lib/i18n";
import {
	setStoredAvatarVisible,
	useAvatarVisible,
} from "../lib/ui-preferences";
import { useAppStore } from "../stores/app";

/**
 * AvatarCompanionControls — web companion Settings › Avatar section.
 *
 * Owns the avatar + voice controls that the minimized web chat header no
 * longer shows: visibility, zoom, pan, rotate, reset, TTS and proactive
 * speech. Every control calls the same backing hooks, persistence and
 * config paths as the chat header controls (`AiControlBar`), so state
 * stays shared and nothing is lost for mouse, touch or keyboard users.
 * Rendered only in web mode (see `SettingsTab`); desktop and kiosk keep
 * their existing header controls untouched.
 */
export function AvatarCompanionControls({ canRotate = true, section }: { canRotate?: boolean; section?: "position" | "conversation" }) {
	const avatarVisible = useAvatarVisible();
	const { ttsEnabled, toggleTtsEnabled } = useAppStore();
	const [rotateActive, setRotateActive] = useState(false);
	const rotateRef = useRef(false);
	const rotationMoved = useRef(false);
	const [panActive, setPanActive] = useState(false);
	const panRef = useRef({ active: false, moved: false });
	const [proactive, setProactive] = useState({
		profile: "disabled" as NonNullable<AppConfig["proactiveSpeechProfile"]>,
		permitted: false,
		activityActive: false,
	});

	useEffect(() => {
		let disposed = false;
		const refresh = () => {
			void loadConfigWithSecrets().then((config) => {
				if (!config || disposed) return;
				setProactive((current) => ({
					...current,
					profile: config.proactiveSpeechProfile ?? "disabled",
					permitted: config.proactiveSpeechPermitted === true,
				}));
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

	const proactiveBlocked = proactive.profile === "disabled";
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

	const toggleTts = () => {
		const enabled = !ttsEnabled;
		toggleTtsEnabled();
		const cfg = loadConfig();
		if (cfg) saveConfig({ ...cfg, ttsEnabled: enabled });
		window.dispatchEvent(
			new CustomEvent("naia:tts-enabled-change", { detail: { enabled } }),
		);
	};

	return (
		<section
			className="avatar-companion-controls"
			data-testid="avatar-companion-controls"
			aria-label={t("settings.avatarSection")}
		>
			{section === "conversation" && <AvatarConversationSettings />}
			<div className="avatar-companion-controls__row" role="group">
				{section !== "conversation" && <>
				<button
					type="button"
					className={`voice-preview-btn${avatarVisible ? " avatar-companion-controls__button--active" : ""}`}
					data-testid="companion-avatar-visibility"
					aria-pressed={avatarVisible}
					aria-label={
						avatarVisible ? t("ai.avatarHide") : t("ai.avatarShow")
					}
					title={avatarVisible ? t("ai.avatarHide") : t("ai.avatarShow")}
					onClick={() => setStoredAvatarVisible(!avatarVisible)}
				>
					{avatarVisible ? t("ai.avatarHide") : t("ai.avatarShow")}
				</button>
				<button
					type="button"
					className="voice-preview-btn"
					data-testid="companion-avatar-zoom-in"
					aria-label={t("ai.avatarZoomIn")}
					title={t("ai.avatarZoomIn")}
					onClick={() => {
						const camera = getCameraActions();
						camera.zoom(0.1);
						camera.save();
					}}
				>
					{t("ai.avatarZoomIn")}
				</button>
				<button
					type="button"
					className="voice-preview-btn"
					data-testid="companion-avatar-zoom-out"
					aria-label={t("ai.avatarZoomOut")}
					title={t("ai.avatarZoomOut")}
					onClick={() => {
						const camera = getCameraActions();
						camera.zoom(-0.1);
						camera.save();
					}}
				>
					{t("ai.avatarZoomOut")}
				</button>
				<button
					type="button"
					className={`voice-preview-btn${panActive ? " avatar-companion-controls__button--active" : ""}`}
					data-testid="companion-avatar-pan"
					aria-label={t("ai.avatarPan")}
					title={t("ai.avatarPan")}
					style={{
						cursor: panActive ? "grabbing" : "grab",
						touchAction: "none",
					}}
					onPointerDown={(e) => {
						e.currentTarget.setPointerCapture(e.pointerId);
						panRef.current = { active: true, moved: false };
						setPanActive(true);
					}}
					onPointerMove={(e) => {
						if (!panRef.current.active) return;
						if (Math.abs(e.movementX) > 0 || Math.abs(e.movementY) > 0) {
							panRef.current.moved = true;
						}
						getCameraActions().pan(e.movementX, e.movementY);
					}}
					onPointerUp={(e) => {
						e.currentTarget.releasePointerCapture(e.pointerId);
						panRef.current.active = false;
						setPanActive(false);
						getCameraActions().save();
					}}
					onPointerCancel={(e) => {
						e.currentTarget.releasePointerCapture(e.pointerId);
						panRef.current.active = false;
						setPanActive(false);
					}}
					onClick={() => {
						if (panRef.current.moved) {
							panRef.current.moved = false;
							return;
						}
						const camera = getCameraActions();
						camera.pan(0, -12);
						camera.save();
					}}
				>
					{t("ai.avatarPan")}
				</button>
				{/* Video avatars expose pan and zoom only. */}
				{canRotate && (
					<button
						type="button"
						className={`voice-preview-btn${rotateActive ? " avatar-companion-controls__button--active" : ""}`}
						data-testid="companion-avatar-rotate"
						aria-label={t("ai.avatarRotate")}
						title={t("ai.avatarRotate")}
						style={{
							cursor: rotateActive ? "grabbing" : "grab",
							touchAction: "none",
						}}
						onPointerDown={(e) => {
							e.currentTarget.setPointerCapture(e.pointerId);
							rotateRef.current = true;
							rotationMoved.current = false;
							setRotateActive(true);
						}}
						onPointerMove={(e) => {
							if (!rotateRef.current) return;
							if (e.movementX || e.movementY) rotationMoved.current = true;
							getCameraActions().rotate(e.movementX, e.movementY);
						}}
						onPointerUp={(e) => {
							e.currentTarget.releasePointerCapture(e.pointerId);
							rotateRef.current = false;
							setRotateActive(false);
							getCameraActions().save();
						}}
						onPointerCancel={(e) => {
							e.currentTarget.releasePointerCapture(e.pointerId);
							rotateRef.current = false;
							setRotateActive(false);
						}}
						onClick={(event) => {
							if (event.detail > 0 && rotationMoved.current) return;
							const camera = getCameraActions();
							camera.rotate(12, 0);
							camera.save();
						}}
					>
						{t("ai.avatarRotate")}
					</button>
				)}
				<button
					type="button"
					className="voice-preview-btn"
					data-testid="companion-avatar-reset"
					aria-label={t("ai.avatarReset")}
					title={t("ai.avatarReset")}
					onClick={() => getCameraActions().reset()}
				>
					{t("ai.avatarReset")}
				</button>
				</>}
				{section !== "position" && <>
				<button
					type="button"
					className={`voice-preview-btn${ttsEnabled ? " avatar-companion-controls__button--active" : ""}`}
					data-testid="companion-avatar-tts"
					data-control-state={ttsEnabled ? "on" : "off"}
					aria-pressed={ttsEnabled}
					aria-label={ttsEnabled ? t("ai.ttsOn") : t("ai.ttsOff")}
					title={ttsEnabled ? t("ai.ttsOn") : t("ai.ttsOff")}
					onClick={toggleTts}
				>
					{ttsEnabled ? t("ai.ttsOn") : t("ai.ttsOff")}
				</button>
				<button
					type="button"
					className={`voice-preview-btn${proactive.permitted ? " avatar-companion-controls__button--active" : ""}`}
					data-testid="companion-avatar-proactive"
					aria-pressed={proactive.permitted}
					aria-label={proactiveTitle}
					title={proactiveTitle}
					disabled={proactiveBlocked}
					data-proactive-state={proactiveBlocked ? "blocked" : proactive.permitted ? "ready" : "off"}
					onClick={toggleProactive}
				>
					{proactiveTitle}
				</button>
				</>}
			</div>
		</section>
	);
}
