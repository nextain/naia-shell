import { t as trUi } from "../lib/i18n";
import { useEffect, useMemo, useRef, useState } from "react";
import { loadWebThemeBackgroundUrl } from "../lib/character-theme";
import { loadConfig, saveConfig } from "../lib/config";
import {
	STUDIO_EMBEDDED_APPLY_NVA_EVENT,
	STUDIO_EMBEDDED_EXPORT_NAIA_EVENT,
	STUDIO_EMBEDDED_EXPORT_NCT_EVENT,
	type StudioEmbeddedApplyDeps,
	type StudioEmbeddedApplyResult,
	type StudioEmbeddedExportNctMessage,
	dispatchStudioEmbeddedApply,
	dispatchStudioEmbeddedApplyNct,
	isAllowedStudioOrigin,
	parseStudioEmbeddedMessage,
	resolveStudioEmbedUrl,
	resolveStudioEnvironmentFromOrigin,
} from "../lib/studio-embedded-apply";
import { useAvatarStore } from "../stores/avatar";
import type { StudioNvaApplyEnvironment } from "../lib/studio-nva-apply-request";
import {
	type StudioVoiceRefDraft,
	setActiveStudioVoiceRefDraft,
} from "../lib/voice/zero-shot-clone-router";
import { StudioVoiceRefPanel } from "./StudioVoiceRefPanel";
import { controlFontSize } from "../lib/ui-font-scale";

export interface StudioAppProps {
	environment?: StudioNvaApplyEnvironment;
	locale?: string;
	studioOrigin?: string;
	applyDeps?: StudioEmbeddedApplyDeps;
	onApplied?: (result: StudioEmbeddedApplyResult) => void;
	onExportNctRequested?: (message: StudioEmbeddedExportNctMessage) => void;
	initialVoicePanelOpen?: boolean;
	fallbackVoice?: string;
	onVoiceRefDraftChange?: (draft: StudioVoiceRefDraft | null) => void;
}

type StudioBannerState =
	| { tone: "idle"; text: string }
	| { tone: "working"; text: string }
	| { tone: "success"; text: string }
	| { tone: "error"; text: string };

const STUDIO_SANDBOX_ATTR =
	"allow-scripts allow-same-origin allow-forms allow-popups allow-downloads";

/**
 * Persist an embedded `.naia`/`.nct` voice ref as the live voice config and
 * notify active voice sessions (`ChatArea` listens for `naia:voice-ref-url`).
 * `RefAudioSection` dispatches the same event; without it a live session
 * keeps the stale voice until reconnect.
 */
export function applyStudioEmbeddedVoiceRefUrl(voiceRef: string): void {
	const existing = loadConfig();
	if (existing) {
		saveConfig({ ...existing, voiceRefUrl: voiceRef });
	}
	window.dispatchEvent(new CustomEvent("naia:voice-ref-url", { detail: voiceRef }));
}

export function StudioApp({
	environment,
	locale = "ko",
	studioOrigin,
	applyDeps,
	onApplied,
	onExportNctRequested,
	initialVoicePanelOpen = false,
	fallbackVoice,
	onVoiceRefDraftChange,
}: StudioAppProps) {
	const iframeRef = useRef<HTMLIFrameElement | null>(null);
	const applyDepsRef = useRef(applyDeps);
	const onAppliedRef = useRef(onApplied);
	const onExportNctRequestedRef = useRef(onExportNctRequested);
	const onVoiceRefDraftChangeRef = useRef(onVoiceRefDraftChange);
	const activeRequestSeqRef = useRef(0);
	const [voicePanelOpen, setVoicePanelOpen] = useState(initialVoicePanelOpen);
	const [banner, setBanner] = useState<StudioBannerState>({
		tone: "idle",
		text: trUi("shellUi.studioReady"),
	});

	applyDepsRef.current = applyDeps;
	onAppliedRef.current = onApplied;
	onExportNctRequestedRef.current = onExportNctRequested;
	onVoiceRefDraftChangeRef.current = onVoiceRefDraftChange;

	const handleVoiceRefDraftChange = (draft: StudioVoiceRefDraft | null) => {
		setActiveStudioVoiceRefDraft(draft);
		if (draft) {
			setBanner({
				tone: "success",
				text: draft.includeVoiceRef
					? trUi("shellUi.voiceShare")
					: trUi("shellUi.voicePrivate"),
			});
		}
		onVoiceRefDraftChangeRef.current?.(draft);
	};

	const resolvedEnvironment =
		environment ??
		(typeof window !== "undefined" && window.location?.origin
			? resolveStudioEnvironmentFromOrigin(window.location.origin)
			: "production");

	const embedUrl = useMemo(
		() =>
			resolveStudioEmbedUrl({
				environment: resolvedEnvironment,
				locale,
				baseOrigin: studioOrigin,
			}),
		[resolvedEnvironment, locale, studioOrigin],
	);

	const embedOriginAllowed = useMemo(() => {
		try {
			return isAllowedStudioOrigin(new URL(embedUrl).origin);
		} catch {
			return false;
		}
	}, [embedUrl]);

	useEffect(() => {
		let unmounted = false;

		const handleMessage = (event: MessageEvent) => {
			const frameWindow = iframeRef.current?.contentWindow;
			if (
				event.source !== null &&
				frameWindow &&
				event.source !== frameWindow
			) {
				return;
			}
			const parsed = parseStudioEmbeddedMessage({
				origin: event.origin,
				data: event.data,
			});
			if (!parsed) return;

			if (parsed.type === STUDIO_EMBEDDED_APPLY_NVA_EVENT) {
				const requestSeq = ++activeRequestSeqRef.current;
				const label = parsed.displayName ?? parsed.avatarId;
				setBanner({
					tone: "working",
					text: trUi("shellUi.applying", {name: label}),
				});
				void dispatchStudioEmbeddedApply(parsed, applyDepsRef.current).then(
					(result) => {
						if (unmounted || requestSeq !== activeRequestSeqRef.current) return;
						if (result.ok) {
							setBanner({
								tone: "success",
								text: trUi("shellUi.avatarApplied", {name: label}),
							});
						} else {
							setBanner({
								tone: "error",
								text: `${label} 적용 실패: ${result.error}`,
							});
						}
						onAppliedRef.current?.(result);
					},
				);
				return;
			}

			if (
				parsed.type === STUDIO_EMBEDDED_EXPORT_NAIA_EVENT ||
				parsed.type === STUDIO_EMBEDDED_EXPORT_NCT_EVENT
			) {
				const label = parsed.displayName ?? parsed.bundleId;
				if (parsed.downloadUrl) {
					const requestSeq = ++activeRequestSeqRef.current;
					setBanner({
						tone: "working",
						text: trUi("shellUi.themeApplying", {name: label}),
					});
					void dispatchStudioEmbeddedApplyNct(parsed, {
						applyWebTheme: async ({
						backgroundVideo,
						backgrounds,
						voiceRef,
					}) => {
							const avatarStore = useAvatarStore.getState();
							if (backgrounds && backgrounds.length > 0) {
								avatarStore.setSceneBackgrounds(backgrounds);
								avatarStore.setActiveSceneId(backgrounds[0]?.id ?? "");
							}
							if (backgroundVideo) {
								const bgUrl = await loadWebThemeBackgroundUrl(
									`opfs://naia-adk/naia-settings/background/${backgroundVideo}`,
								);
								if (bgUrl) {
									avatarStore.setBackgroundVideoUrl(bgUrl);
								}
							}
							// Embedded `.naia`/`.nct` voice refs apply to live voice
							// config like `themePatch` (`voiceRef` -> `voiceRefUrl`).
							// `voiceRefDurationSec` stays on the saved `CharacterTheme`
							// record (settings import flow); there is no live slot.
							if (voiceRef) {
								applyStudioEmbeddedVoiceRefUrl(voiceRef);
							}
						},
					}).then((result) => {
						if (unmounted || requestSeq !== activeRequestSeqRef.current) return;
						if (result.ok) {
							setBanner({
								tone: "success",
								text: trUi("shellUi.themeApplied", {name: label}),
							});
						} else {
							setBanner({
								tone: "error",
								text: `${label} (.naia) 적용 실패: ${result.error}`,
							});
						}
					});
				} else {
					setBanner({
						tone: "success",
						text: trUi("shellUi.exportReceived", {name: label}),
					});
				}
				onExportNctRequestedRef.current?.(parsed);
			}
		};

		window.addEventListener("message", handleMessage);
		return () => {
			unmounted = true;
			window.removeEventListener("message", handleMessage);
		};
	}, []);

	return (
		<section
			className="flex h-full w-full flex-col bg-neutral-950 text-neutral-100"
			style={{
				display: "flex",
				flexDirection: "column",
				width: "100%",
				height: "100%",
				minHeight: 0,
				overflow: "hidden",
			}}
			data-testid="naia-studio-app"
		>
			<header
				className="flex items-center justify-between gap-3 border-b border-neutral-800 px-4 py-2"
				style={{
					flexShrink: 0,
					display: "flex",
					alignItems: "center",
					justifyContent: "space-between",
					gap: "12px",
					padding: "8px 16px",
				}}
			>
				<button data-track-id="web.studio-app.studio-voice-ref-toggle"
					type="button"
					data-testid="studio-voice-ref-toggle"
					aria-expanded={voicePanelOpen}
					onClick={() => setVoicePanelOpen((prev) => !prev)}
					style={{
						padding: "4px 10px",
						borderRadius: "6px",
						border: "1px solid rgba(148, 163, 184, 0.4)",
						backgroundColor: voicePanelOpen
							? "rgba(30, 58, 138, 0.65)"
							: "rgba(30, 41, 59, 0.8)",
						color: "#e2e8f0",
						fontSize: controlFontSize(15),
						cursor: "pointer",
					}}
				>
					{trUi("shellUi.voiceRef")}
				</button>
				<output
					data-testid="studio-app-status"
					data-tone={banner.tone}
					aria-live="polite"
					className="text-xs text-neutral-300"
				>
					{banner.text}
				</output>
			</header>
			{voicePanelOpen ? (
				<div
					data-testid="studio-voice-ref-drawer"
					style={{
						flexShrink: 0,
						padding: "10px 16px 20px",
						borderBottom: "1px solid rgba(148, 163, 184, 0.25)",
						backgroundColor: "#090d16",
						maxHeight: "60%",
						overflowY: "auto",
						boxSizing: "border-box",
					}}
				>
					<StudioVoiceRefPanel
						fallbackVoice={fallbackVoice}
						onDraftChange={handleVoiceRefDraftChange}
					/>
				</div>
			) : null}
			{embedOriginAllowed ? (
				<iframe
					ref={iframeRef}
					src={embedUrl}
					title="Avatars & Themes"
					sandbox={STUDIO_SANDBOX_ATTR}
					referrerPolicy="strict-origin-when-cross-origin"
					className="h-full w-full flex-1 border-0"
					style={{
						display: "block",
						width: "100%",
						height: "100%",
						flex: "1 1 auto",
						minHeight: 0,
						border: 0,
					}}
				/>
			) : (
				<div className="flex flex-1 items-center justify-center p-6 text-sm text-red-400">
					{trUi("shellUi.badOrigin")}
				</div>
			)}
		</section>
	);
}

export default StudioApp;
