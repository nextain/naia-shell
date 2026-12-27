import { ResilientVideo } from "./ResilientVideo";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { openUrl } from "@tauri-apps/plugin-opener";
import { useEffect, useRef, useState } from "react";
import {
	buildNaiaConfigEnv,
	getAdkPath,
	listNaiaAssets,
	toAssetUrl,
	toLocalBlobUrl,
	writeAgentKeyStrictAtPath,
	writeNaiaConfig,
	writeNaiaConfigAtPath,
	writeSlotsManifest,
} from "../lib/adk-store";
import {
	DEFAULT_NVA_MODEL,
	isLegacyBundledVrmModel,
} from "../lib/avatar-presets";
import { selectOnboardingBackground } from "../lib/background-selection";
import { detectGpuVramGb } from "../lib/capabilities/gpu";
import {
	DEFAULT_PULIP_VOICE,
	isPulipVoiceSelector,
} from "../lib/tts/pulip-tts";
import {
	getDefaultDragonVoiceForLocale,
	getRecommendedDragonVoicesForLocale,
	getTtsProviderMeta,
} from "../lib/tts/registry";
import { synthesizeTts } from "../lib/tts/synthesize";
import {
	activateNaiaLlm,
	isNewCore,
	reloadAgentSettings,
	sendAuthUpdate,
	sendAuthUpdateStrict,
} from "../lib/chat-service";
import {
	type AppConfig,
	DEFAULT_LOCAL_VOICE_HOST,
	LAB_GATEWAY_URL,
	NAIA_WEB_BASE_URL,
	getNaiaKey,
	hasNaiaKeySecure,
	loadConfig,
	saveConfig,
	saveConfigSecure,
} from "../lib/config";
import {
	paymentLinksHiddenNow,
	usePaymentLinksHidden,
} from "../lib/distribution";
import { type Locale, type TranslationKey, getLocale, t } from "../lib/i18n";
import { isKioskDemo } from "../lib/kiosk-demo/flag";
import {
	buildDesktopOAuthLoginParams,
	isMasWebCore,
	usesWebAgentCore,
} from "../lib/web-runtime/mas-web-core";
import {
	fetchLabBalancePayload,
	parseLabCredits,
	primeLabCredits,
} from "../lib/lab-balance";
import {
	keepsProviderWhenLoggedOut,
	resolveLoggedOutLlm,
} from "../lib/llm/logged-out-default";
import { fetchGatewayModelCatalog } from "../lib/llm/registry";
import { writeConfiguredLlmRole } from "../lib/llm/roles";
import { fallbackNaiaMainModel, fetchNaiaChatModels } from "../lib/llm/small-model";
import { naiaWebUrl } from "../lib/naia-instance-urls";
import {
	defaultClipOf,
	parseNvaManifest,
	resolveNvaAssetPath,
	resolveNvaStackedClip,
} from "../lib/nva";
import { OAUTH_CALLBACK_URL } from "../lib/oauth-callback-url";
import {
	type OnboardingSession,
	type StepInput,
	makeOnboardingSession,
} from "../lib/onboarding-core";
import {
	deleteSecretKey,
	getSecureStorePath,
	saveSecretKeyAtPath,
} from "../lib/secure-store";
import {
	applyNaiaCloudModelDefaults,
	applyNaiaSlotDefaults,
	effectiveMainRole,
} from "../lib/slots/model";
import { beginUsageLogin, finishUsageLogin, usage } from "../lib/usage-runtime";
import { voiceHostProfile } from "../lib/voice/host-profile";
import {
	clearLocalVoiceAccessToken,
	localVoiceFacadeUrlFromReady,
} from "../lib/voice/local-runtime";
import {
	WEB_BACKGROUND_ASSETS,
	WEB_DEFAULT_BACKGROUND,
	getMediaFormatBadge,
	getWebNvaThumbnailUrl,
	isWebMode,
	resolveWebPublicAssetUrl,
} from "../lib/web-runtime/web-assets";
import { getWebAuthenticatedUserId, startWebLoginRedirect } from "../lib/web-runtime/web-auth";
import { clearWebResetPendingOnboarding } from "../lib/web-runtime/web-reset";
import {
	importWebSettingsAsset,
	isWebSettingsAssetImportSupported,
} from "../lib/web-runtime/web-settings-assets";
import { checkWebGpu, readNavigatorGpu } from "../lib/web-runtime/webgpu-check";
import { useAppStore } from "../stores/app";
import { useAvatarStore } from "../stores/avatar";
import { useCascadeAvatarStore } from "../stores/cascade-avatar";
import { useChatStore } from "../stores/chat";

type Step =
	| "welcome"
	| "agentName"
	| "userName"
	| "speechStyle"
	| "character"
	| "background"
	| "provider"
	| "voice"
	| "complete";

const STEPS_WITHOUT_NAIA: Step[] = [
	"welcome",
	"agentName",
	"userName",
	"speechStyle",
	"character",
	"background",
	"provider",
	"voice",
	"complete",
];

const VIDEO_EXTS = new Set(["mp4", "webm", "mov", "ogg", "avi"]);
function isVideo(url: string) {
	return VIDEO_EXTS.has(
		url.split("?")[0].split(".").pop()?.toLowerCase() ?? "",
	);
}

// Languages whose completion line opens with the name rather than embedding it
// mid-sentence. Keep in step with onboard.chat.complete.
const LEADS_WITH_NAME = new Set<Locale>(["ko", "ja", "zh"]);

function stepChat(step: Step, name: string, user: string): string {
	// These strings used to be Korean literals, so a person on an English system
	// met an English UI with Naia speaking Korean at them. The translations for
	// the rest of onboarding were already here and simply were not being used.
	const n = name || t("onboard.defaultAgentName");
	// Korean attaches an honorific to the name; other languages do not, so the
	// suffix belongs to the Korean string rather than to this interpolation.
	// 경어 접미사는 언어의 문법이므로 로케일이 정한다. 한국어만 "님" 이고
	// 나머지는 빈 문자열이다 — 코드가 언어를 보고 고르면 새 언어가 추가될
	// 때마다 이 자리를 고쳐야 하고, 대개 잊는다.
	const u = user.trim() ? `${user.trim()}${t("common.honorificSuffix")}` : "";
	const fill = (key: TranslationKey) =>
		t(key).replace("{agent}", n).replace("{user}", u);

	switch (step) {
		case "welcome":
			return t("onboard.chat.welcome");
		case "agentName":
			return t("onboard.chat.agentName");
		case "userName":
			return fill("onboard.chat.userName");
		case "speechStyle":
			return u
				? fill("onboard.chat.speechStyle")
				: t("onboard.chat.speechStyleNoName");
		case "character":
			return t("onboard.chat.character");
		case "background":
			return t("onboard.chat.background");
		case "provider":
			return t("onboard.chat.provider");
		case "voice":
			return t("onboard.chat.voice");
		case "complete":
			// The line leads with the user's name when there is one, so {user}
			// carries its own separator rather than being a bare name.
			// Where the name belongs differs by language, so each string places
			// {user} itself and this only supplies the separator its position
			// needs. Empty when there is no name, and the line still reads.
			return t("onboard.chat.complete")
				.replace(
					"{user}",
					u ? (LEADS_WITH_NAME.has(getLocale()) ? `${u}, ` : `, ${u}`) : "",
				)
				.replace("{agent}", n);
	}
}

interface BgOption {
	url: string;
	label: string;
	path: string;
	type: "image" | "video" | "";
	formatBadge?: string;
}

interface NaiaAuthPayload {
	naiaKey: string;
	naiaUserId?: string;
}

interface OnboardingSnapshot {
	agentName: string;
	userName: string;
	speechStyle: "casual" | "formal";
	honorific: string;
	extraPersona: string;
	selectedVrm: string;
	avatarProvider: "vrm" | "naia-video-avatar";
	selectedNva: string;
	backgrounds: BgOption[];
	selectedBg: string;
	naiaLoginDone: boolean;
	memoryEmbeddingProvider: "none" | "offline" | "vllm" | "ollama" | "naia";
	memoryLlmProvider: "none" | "naia" | "vllm" | "ollama";
	ttsEnabled: boolean;
	webVoiceURI: string;
	cloudVoice: string;
	localVoiceEnabled: boolean;
}

function BackgroundThumbnail({
	background,
	className = "onboarding-step__bg-img",
}: {
	background: BgOption;
	className?: string;
}) {
	const [capturedFrame, setCapturedFrame] = useState("");
	const capture = (video: HTMLVideoElement) => {
		if (!video.videoWidth || !video.videoHeight || capturedFrame) return;
		try {
			const canvas = document.createElement("canvas");
			canvas.width = video.videoWidth;
			canvas.height = video.videoHeight;
			canvas.getContext("2d")?.drawImage(video, 0, 0);
			setCapturedFrame(canvas.toDataURL("image/jpeg", 0.82));
			// Keep src and the element intact; load()/src reset can deadlock WebKitGTK.
			video.pause();
		} catch {
			/* Tainted canvas: retain the guarded video preview. */
		}
	};
	return (
		<>
			<ResilientVideo
				key={background.url}
				src={background.url}
				className={capturedFrame ? undefined : className}
				style={capturedFrame ? { display: "none" } : undefined}
				onLoadedData={(event) => capture(event.currentTarget)}
				muted
				loop
				autoPlay
				preload="metadata"
				playsInline
				aria-label={background.label}
			/>
			{capturedFrame && (
				<img src={capturedFrame} alt={background.label} className={className} />
			)}
		</>
	);
}

function NvaThumbnail({ path, label }: { path: string; label: string }) {
	const [preview, setPreview] = useState<BgOption | null>(null);
	const bundleName = path.split(/[/\\]/).filter(Boolean).pop()?.toLowerCase();
	const isLiveActionNaia =
		bundleName === "naia" || label.trim().toLowerCase() === "naia";
	const webThumbUrl = isWebMode()
		? getWebNvaThumbnailUrl(bundleName ?? "")
		: null;

	useEffect(() => {
		if (webThumbUrl) return;
		let disposed = false;
		const adkPath = getAdkPath();
		if (!adkPath) return;
		const sep = adkPath.includes("\\") ? "\\" : "/";
		const bundleDir =
			path.includes("/") || path.includes("\\")
				? path
				: `${adkPath}${sep}naia-settings${sep}nva-files${sep}${path}`;
		void invoke<string>("read_local_binary", {
			path: `${bundleDir}${sep}manifest.json`,
			allowedBase: adkPath,
		})
			.then(async (base64) => {
				const raw = atob(base64);
				const manifest = parseNvaManifest(
					new TextDecoder().decode(
						Uint8Array.from(raw, (char) => char.charCodeAt(0)),
					),
				);
				const defaultIdleClip = defaultClipOf(manifest).video;
				const stackedRel = resolveNvaStackedClip(manifest, defaultIdleClip);
				// On WebKit/WKWebView where VP9+Alpha .webm fails to decode, prefer static
				// poster image (`idle.webp` / `speech/neutral-head.png`) or stacked MP4.
				const isAppleWebKit =
					typeof navigator !== "undefined" &&
					/(Macintosh|Mac OS X|iPhone|iPad)/i.test(navigator.userAgent) &&
					/AppleWebKit\//i.test(navigator.userAgent) &&
					!/(Chrome\/|Chromium\/|Edg\/)/i.test(navigator.userAgent);
				if (isAppleWebKit) {
					for (const staticRel of [
						manifest.expression_states?.neutral?.preview_image,
						manifest.expression_states?.neutral?.image,
						"idle.webp",
						"speech/neutral-head.png",
					]) {
						if (!staticRel) continue;
						try {
							const staticPath = resolveNvaAssetPath(bundleDir, staticRel);
							await invoke<string>("read_local_binary", {
								path: staticPath,
								allowedBase: adkPath,
							});
							const staticUrl = await toLocalBlobUrl(staticPath);
							if (!disposed) {
								setPreview({
									url: staticUrl,
									label,
									path: staticPath,
									type: "image",
								});
							}
							return;
						} catch {
							// Try next candidate
						}
					}
				}
				const preferredRel =
					isAppleWebKit && stackedRel ? stackedRel : defaultIdleClip;
				const clipPath = resolveNvaAssetPath(bundleDir, preferredRel);
				const url = await toLocalBlobUrl(clipPath);
				if (!disposed)
					setPreview({ url, label, path: clipPath, type: "video" });
			})
			.catch(() => {});
		return () => {
			disposed = true;
		};
	}, [label, path, webThumbUrl]);

	if (webThumbUrl) {
		return (
			<img
				src={webThumbUrl}
				alt={label}
				className="onboarding-step__avatar-img"
			/>
		);
	}

	if (!preview) {
		return <span className="onboarding-step__avatar-img" aria-hidden="true" />;
	}
	if (preview.type === "image") {
		return (
			<img
				src={preview.url}
				alt={label}
				className="onboarding-step__avatar-img"
			/>
		);
	}
	// #447-2: NVA clips are tall full-body 720×1280 portraits. object-fit alone
	// only picks a vertical band (still shows the whole body). Zoom into the head
	// by oversizing the media inside a fixed, clipped, top-aligned frame.
	return (
		<span
			className={`onboarding-step__avatar-img onboarding-step__nva-crop${isLiveActionNaia ? " onboarding-step__nva-crop--live-naia" : ""}`}
		>
			<BackgroundThumbnail
				background={preview}
				className="onboarding-step__nva-crop-media"
			/>
		</span>
	);
}

function getBackgroundMediaType(path: string): "image" | "video" | "" {
	if (isVideo(path)) return "video";
	const ext = path.split("?")[0].split(".").pop()?.toLowerCase() ?? "";
	if (["jpg", "jpeg", "png", "webp", "gif", "avif"].includes(ext)) {
		return "image";
	}
	return "";
}

function getNaiaWebBaseUrl() {
	return NAIA_WEB_BASE_URL;
}

export function OnboardingWizard({ onComplete }: { onComplete: () => void }) {
	const paymentLinksHidden = usePaymentLinksHidden();
	const setAvatarModelPath = useAvatarStore((s) => s.setModelPath);
	const isAvatarLoaded = useAvatarStore((s) => s.isLoaded);
	const setBackgroundVideoUrl = useAvatarStore((s) => s.setBackgroundVideoUrl);
	const setBackgroundMediaType = useAvatarStore(
		(s) => s.setBackgroundMediaType,
	);
	const addMessage = useChatStore((s) => s.addMessage);

	// Always use full steps so user can see/confirm the provider connection during onboarding
	const STEPS = STEPS_WITHOUT_NAIA;

	const [step, setStep] = useState<Step>("welcome");
	useEffect(() => {
		usage.record("intro.screen.view", step);
	}, [step]);
	const [agentName, setAgentName] = useState("");
	const [userName, setUserName] = useState("");
	const [speechStyle, setSpeechStyle] = useState<"casual" | "formal">("casual");
	const [honorific, setHonorific] = useState("");
	const [extraPersona, setExtraPersona] = useState("");
	const [naiaVrms, setNaiaVrms] = useState<string[]>([]);
	const [selectedVrm, setSelectedVrm] = useState("");
	const [naiaNvas, setNaiaNvas] = useState<string[]>([]);
	// 기본 아바타 = NVA(비디오). GPU 없이도 동작하므로 가장 넓은 사용자 도달을 위해
	// 신규 온보딩 기본값으로 밀어준다. VRM 은 명시 선택 시에만.
	const [avatarProvider, setAvatarProvider] = useState<
		"vrm" | "naia-video-avatar"
	>("naia-video-avatar");
	const [selectedNva, setSelectedNva] = useState("");
	const [loadingAvatarId, setLoadingAvatarId] = useState<string | null>(null);
	const avatarLoadTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
	const [avatarUploading, setAvatarUploading] = useState(false);
	const [avatarUploadError, setAvatarUploadError] = useState("");
	const avatarFileInputRef = useRef<HTMLInputElement | null>(null);
	const [backgrounds, setBackgrounds] = useState<BgOption[]>([]);
	const [selectedBg, setSelectedBg] = useState("");
	const [bgUploading, setBgUploading] = useState(false);
	const [bgUploadError, setBgUploadError] = useState("");
	const bgFileInputRef = useRef<HTMLInputElement | null>(null);
	// Provider step state
	const [naiaLoginWaiting, setNaiaLoginWaiting] = useState(false);
	const [naiaLoginDone, setNaiaLoginDone] = useState(false);
	const [detectedVramGb, setDetectedVramGb] = useState<number | null>(null);
	const [webGpuSupported, setWebGpuSupported] = useState<boolean | null>(null);
	// Voice step state — default ON with the free Web TTS engine (FR-VOICE onboarding).
	const [ttsEnabled, setTtsEnabled] = useState(true);
	const [webVoiceURI, setWebVoiceURI] = useState("");
	// Naia Cloud(드래곤 HD) 목소리 — 로그인했을 때만 고를 수 있고, 고르면 브라우저 목소리 대신 쓴다.
	const [cloudVoice, setCloudVoice] = useState("");
	const [cloudVoiceError, setCloudVoiceError] = useState("");
	const [webVoices, setWebVoices] = useState<SpeechSynthesisVoice[]>([]);
	const [voicePreviewing, setVoicePreviewing] = useState(false);
	const [localVoiceEnabled, setLocalVoiceEnabled] = useState(false);
	const [localVoiceBusy, setLocalVoiceBusy] = useState(false);
	const [localVoiceMsg, setLocalVoiceMsg] = useState("");
	const [localVoiceInstallation, setLocalVoiceInstallation] = useState<{
		phase: string;
		canStart: boolean;
		ready: boolean;
		summary: string;
		steps: Array<{ actionAvailable: boolean }>;
	} | null>(null);
	const localVoiceInstallationRequestRef = useRef(0);
	// Auth payload from OAuth — held until wizard completes
	const [naiaAuthPayload, setNaiaAuthPayload] =
		useState<NaiaAuthPayload | null>(null);
	const completionRoute = useRef<"manual" | "start">("start");
	const [completing, setCompleting] = useState(false);
	const [completionError, setCompletionError] = useState("");
	// memoryAI step state. A selected ADK credential hydrates these defaults below;
	// localStorage is deliberately not used as a credential or login signal.
	const [memoryEmbeddingProvider, setMemoryEmbeddingProvider] = useState<
		"none" | "offline" | "vllm" | "ollama" | "naia"
	>("none");
	const [memoryLlmProvider, setMemoryLlmProvider] = useState<
		"none" | "naia" | "vllm" | "ollama"
	>("none");
	const naiaTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
	const loginAdkPathRef = useRef<string | null>(null);
	const latestRef = useRef<OnboardingSnapshot | null>(null);
	const webMode = isWebMode();
	const onboardingGpuSummary = webMode
		? webGpuSupported === true
			? t("onboard.connect.webGpuSupported")
			: webGpuSupported === false
				? t("onboard.connect.webGpuUnsupported")
				: t("onboard.connect.webGpuChecking")
		: detectedVramGb != null
			? t("onboard.connect.vramDetected").replace(
					"{vram}",
					String(detectedVramGb),
				)
			: t("onboard.connect.vramUnknown");
	const onboardingGpuRecommendation = webMode
		? ""
		: detectedVramGb != null
			? t("onboard.connect.localVoiceAvailable")
			: t("onboard.connect.vramCloud");

	useEffect(() => {
		if (isWebMode()) {
			let active = true;
			const gpu = readNavigatorGpu();
			if (!gpu) {
				setWebGpuSupported(false);
				return;
			}
			void checkWebGpu(gpu).then((result) => {
				if (active) setWebGpuSupported(result.ok);
			});
			return () => {
				active = false;
			};
		}
		detectGpuVramGb().then(setDetectedVramGb);
	}, []);

	useEffect(() => {
		if (loadingAvatarId && isAvatarLoaded) {
			if (avatarLoadTimerRef.current) {
				clearTimeout(avatarLoadTimerRef.current);
				avatarLoadTimerRef.current = null;
			}
			setLoadingAvatarId(null);
		}
	}, [loadingAvatarId, isAvatarLoaded]);

	useEffect(
		() => () => {
			if (avatarLoadTimerRef.current) {
				clearTimeout(avatarLoadTimerRef.current);
				avatarLoadTimerRef.current = null;
			}
		},
		[],
	);

	// Restore the onboarding gate from the selected ADK only. The secure store
	// lookup is intentionally one-way: it never repopulates the legacy webview
	// cache, so switching to an empty ADK cannot inherit another user's login.
	useEffect(() => {
		let active = true;
		let requestId = 0;

		const restoreForSelectedAdk = () => {
			const expectedPath = getSecureStorePath();
			const currentRequest = ++requestId;
			// A path switch invalidates the previous gate immediately. The secure
			// lookup below is async, so this prevents A's result from surviving
			// while the wizard is still mounted on an empty B.
			setNaiaLoginDone(false);
			setMemoryEmbeddingProvider("none");
			setMemoryLlmProvider("none");
			void hasNaiaKeySecure()
				.then((hasKey) => {
					if (
						active &&
						currentRequest === requestId &&
						getSecureStorePath() === expectedPath &&
						hasKey
					) {
						usage.record("login.credentials.restored", "intro");
						setNaiaLoginDone(true);
					}
				})
				.catch(() => {});
		};

		restoreForSelectedAdk();
		window.addEventListener("naia-adk-path-changed", restoreForSelectedAdk);
		return () => {
			active = false;
			window.removeEventListener(
				"naia-adk-path-changed",
				restoreForSelectedAdk,
			);
		};
	}, []);

	// Populate the Web TTS voice list. Some platforms (WebView2 included)
	// deliver the real list asynchronously via `onvoiceschanged` instead of
	// synchronously from getVoices() on first call.
	useEffect(() => {
		if (typeof window === "undefined" || !("speechSynthesis" in window)) return;
		const applyVoices = () => {
			const voices = window.speechSynthesis.getVoices();
			if (voices.length === 0) return;
			setWebVoices(voices);
		};
		applyVoices();
		window.speechSynthesis.onvoiceschanged = applyVoices;
		return () => {
			window.speechSynthesis.onvoiceschanged = null;
		};
	}, []);

	function previewWebVoice() {
		if (typeof window === "undefined" || !("speechSynthesis" in window)) return;
		window.speechSynthesis.cancel();
		const voice = webVoices.find((item) => item.voiceURI === webVoiceURI);
		const utter = new SpeechSynthesisUtterance(t("onboard.voice.previewText"));
		if (voice) utter.voice = voice;
		utter.lang = voice?.lang || getLocale();
		utter.onstart = () => setVoicePreviewing(true);
		utter.onend = () => setVoicePreviewing(false);
		utter.onerror = () => setVoicePreviewing(false);
		window.speechSynthesis.speak(utter);
	}

	const currentUiLocale = getLocale();
	const allCloudVoices = getTtsProviderMeta("nextain")?.voices ?? [];
	const recommendedCloudVoices =
		getRecommendedDragonVoicesForLocale(currentUiLocale);
	const cloudVoices =
		recommendedCloudVoices.length > 0 ? recommendedCloudVoices : allCloudVoices;

	// 로그인하면 기본 목소리를 현재 UI 언어의 드래곤 대표 목소리로 둔다(브라우저 목소리를 직접 고르면 그쪽이 이김).
	// 웹 모드에서는 무료 풀잎TTS(바람) 기본값을 유지하므로 유료 드래곤 음성을 자동 선택하지 않는다.
	useEffect(() => {
		if (!usesWebAgentCore() && naiaLoginDone && !cloudVoice && !webVoiceURI) {
			const localeDefault = getDefaultDragonVoiceForLocale(currentUiLocale);
			setCloudVoice(localeDefault || cloudVoices[0]?.id || "");
		}
	}, [naiaLoginDone, cloudVoice, webVoiceURI, currentUiLocale, cloudVoices]);

	async function previewCloudVoice(voice: string) {
		const naiaKey =
			loadConfig()?.naiaKey ?? localStorage.getItem("naia-remote-key") ?? "";
		setCloudVoiceError("");
		setVoicePreviewing(true);
		try {
			const { audioBase64 } = await synthesizeTts({
				text: t("onboard.voice.previewText"),
				voice,
				provider: "nextain",
				naiaKey,
				gatewayUrl: LAB_GATEWAY_URL,
			});
			const mime = audioBase64.startsWith("UklGR") ? "wav" : "mp3";
			const audio = new Audio(`data:audio/${mime};base64,${audioBase64}`);
			audio.onended = () => setVoicePreviewing(false);
			audio.onerror = () => setVoicePreviewing(false);
			await audio.play();
		} catch (err) {
			setVoicePreviewing(false);
			setCloudVoiceError(err instanceof Error ? err.message : String(err));
		}
	}

	async function refreshVoxCpm2InstallationForOnboarding(): Promise<{
		phase: string;
		canStart: boolean;
		ready: boolean;
		summary: string;
		steps: Array<{ actionAvailable: boolean }>;
	} | null> {
		const generation = ++localVoiceInstallationRequestRef.current;
		try {
			const status = await invoke<unknown>("voxcpm2_installation_status");
			if (generation !== localVoiceInstallationRequestRef.current) return null;
			if (
				!status ||
				typeof status !== "object" ||
				typeof (status as { phase?: unknown }).phase !== "string" ||
				typeof (status as { canStart?: unknown }).canStart !== "boolean" ||
				typeof (status as { ready?: unknown }).ready !== "boolean" ||
				typeof (status as { summary?: unknown }).summary !== "string" ||
				!Array.isArray((status as { steps?: unknown }).steps)
			) {
				return null;
			}
			const installation = status as {
				phase: string;
				canStart: boolean;
				ready: boolean;
				summary: string;
				steps: Array<{ actionAvailable: boolean }>;
			};
			setLocalVoiceInstallation(installation);
			return installation;
		} catch {
			if (generation !== localVoiceInstallationRequestRef.current) return null;
			setLocalVoiceInstallation(null);
			return null;
		}
	}

	useEffect(() => {
		if (detectedVramGb != null && detectedVramGb >= 6) {
			void refreshVoxCpm2InstallationForOnboarding();
		}
	}, [detectedVramGb]);

	/**
	 * Actually starts/stops the local VoxCPM2 runtime (same start_voxcpm2 /
	 * stop_voxcpm2 lifecycle SettingsTab's Voice toggle uses) instead of only
	 * saving a preference flag — a saved-but-never-started flag would be a
	 * false "ready" state (WNV-06).
	 */
	async function toggleLocalVoice() {
		if (localVoiceBusy) return;
		setLocalVoiceMsg("");
		if (localVoiceEnabled) {
			setLocalVoiceBusy(true);
			try {
				clearLocalVoiceAccessToken();
				await invoke("stop_voxcpm2");
			} catch {
				/* best-effort teardown — onboarding never blocks on this */
			} finally {
				useCascadeAvatarStore.getState().setLocalFacadeUrl(null);
				setLocalVoiceEnabled(false);
				setLocalVoiceBusy(false);
			}
			return;
		}
		if (detectedVramGb == null || detectedVramGb < 6) return;
		if (!naiaLoginDone) {
			setLocalVoiceMsg(t("settings.ttsNaiaRequired"));
			return;
		}
		setLocalVoiceBusy(true);
		try {
			let installation = await refreshVoxCpm2InstallationForOnboarding();
			if (!installation?.canStart) {
				setLocalVoiceMsg(t("voice.hostEngineInstalling"));
				await invoke("install_voxcpm2_runtime");
				installation = await refreshVoxCpm2InstallationForOnboarding();
				if (!installation?.canStart)
					throw new Error("voxcpm2_installation_verification_failed");
			}
			// Mirror SettingsTab's selection transaction (config → naia config →
			// slots manifest → start). Onboarding used to call start_voxcpm2 with
			// NO manifest, so Rust's profile gate failed with
			// voxcpm2_profile_manifest_not_ready, and the voice choice never
			// reached the persisted config (TTS stayed off after onboarding) —
			// #455. During onboarding the config file may not exist yet, so build
			// on a minimal base; the final completeWith snapshot merges over it.
			const naiaKeyForVoice =
				loadConfig()?.naiaKey ??
				localStorage.getItem("naia-remote-key") ??
				undefined;
			const voiceConfig = {
				...(loadConfig() ?? ({} as AppConfig)),
				localVoiceEnabled: true,
				ttsProvider: "naia-local-voice" as const,
				ttsEnabled: true,
				vllmTtsHost: DEFAULT_LOCAL_VOICE_HOST,
			} as AppConfig;
			saveConfig(voiceConfig);
			await writeNaiaConfig({
				...voiceConfig,
				...(naiaKeyForVoice ? { naiaKey: naiaKeyForVoice } : {}),
			} as unknown as Record<string, unknown>);
			await writeSlotsManifest(
				{
					...voiceConfig,
					...(naiaKeyForVoice ? { naiaKey: naiaKeyForVoice } : {}),
				},
				detectedVramGb ?? undefined,
			);
			// A resolved CASCADE_READY payload only proves ports were bound — Rust
			// checks the facade too, so re-confirm readiness the same way
			// SettingsTab's startCascadeAndConfirm does before trusting "ready".
			const host = await voiceHostProfile();
			const ready = await invoke<string>("start_voxcpm2", {
				expectedLoaderProfile: host.profile,
				// 온보딩 시점에는 고른 카드가 없다. 세 호출부의 인자를 같게 둬야
				// 나중에 한 곳만 다르게 동작하지 않는다 (#537).
				gpuIndex: null,
			});
			const afterStart = await refreshVoxCpm2InstallationForOnboarding();
			if (!afterStart?.ready) {
				setLocalVoiceMsg(t("settings.localVoiceInstallFailed"));
				return;
			}
			useCascadeAvatarStore
				.getState()
				.setLocalFacadeUrl(localVoiceFacadeUrlFromReady(ready));
			setLocalVoiceEnabled(true);
		} catch (error) {
			const errorCode =
				error instanceof Error ? error.message.trim() : String(error).trim();
			if (errorCode === "voxcpm2_naia_member_login_required") {
				await deleteSecretKey("naiaKey");
				localStorage.removeItem("naia-remote-key");
				setNaiaLoginDone(false);
				setLocalVoiceEnabled(false);
				setLocalVoiceMsg(t("settings.ttsNaiaRequired"));
			} else {
				setLocalVoiceMsg(t("settings.localVoiceInstallFailed"));
			}
		} finally {
			setLocalVoiceBusy(false);
		}
	}

	// UC12 step-flow graft(step2): isNewCore 일 때 assets/단계 전이/auth 를 core 컨트롤러 경유(mirror).
	// React=nav 권위(back/skip 견고), core=forward mirror(draft 누적·순서 불변식·provider-naia 게이트).
	// 영속은 completeWith(snapshot, step1) 유지. 미설정=old 경로 비파괴.
	const newCore = isNewCore();
	const sessionRef = useRef<OnboardingSession | null>(null);
	function core(): OnboardingSession | null {
		if (!newCore) return null;
		if (!sessionRef.current) sessionRef.current = makeOnboardingSession();
		return sessionRef.current;
	}
	// 현재 React state → core StepInput(전진 mirror용; core draft 는 persist 에 안 쓰임 = 값은 상태일관성/게이트용).
	// "voice"는 core-domain(@nextain/naia-os-core onboarding.ts)의 Step 에 없는 셸-전용 단계라 mirror 대상이
	// 아니다 — null 을 반환해 goNext 가 submit 을 건너뛴다(core 상태머신은 이 단계를 모르는 채 비파괴 유지).
	function buildStepInput(s: Step): StepInput | null {
		switch (s) {
			case "welcome":
				return { step: "welcome" };
			case "agentName":
				return {
					step: "agentName",
					agentName: agentName.trim() || t("onboard.defaultAgentName"),
				};
			case "userName":
				return {
					step: "userName",
					userName: userName.trim(),
					honorific: honorific.trim() || undefined,
				};
			case "speechStyle":
				return {
					step: "speechStyle",
					speechStyle,
					extraPersona: extraPersona.trim() || undefined,
				};
			case "character":
				return {
					step: "character",
					vrmModel:
						avatarProvider === "vrm" ? selectedVrm || undefined : undefined,
				};
			case "background": {
				const bgPath = backgrounds.find((b) => b.url === selectedBg)?.path;
				return { step: "background", background: bgPath };
			}
			case "provider":
				return {
					step: "provider",
					// naiaLoginDone → nextain(게이트는 onNaiaAuthCallback 가 해제); 아니면 저장 provider 또는 nextain 기본.
					provider: naiaLoginDone
						? "nextain"
						: (loadConfig()?.provider ?? "nextain"),
				};
			case "complete":
				return { step: "complete" };
			case "voice":
				return null;
		}
	}

	const stepIndex = STEPS.indexOf(step);
	const didMount = useRef(false);
	const transitioning = useRef(false);
	const emittedChatStepsRef = useRef<Set<Step>>(new Set());
	const stepChatTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

	useEffect(
		() => () => {
			if (stepChatTimerRef.current) {
				clearTimeout(stepChatTimerRef.current);
				stepChatTimerRef.current = null;
			}
		},
		[],
	);

	useEffect(() => {
		latestRef.current = {
			agentName,
			userName,
			speechStyle,
			honorific,
			extraPersona,
			selectedVrm,
			avatarProvider,
			selectedNva,
			backgrounds,
			selectedBg,
			naiaLoginDone,
			memoryEmbeddingProvider,
			memoryLlmProvider,
			ttsEnabled,
			webVoiceURI,
			cloudVoice,
			localVoiceEnabled,
		};
	});

	// Load VRM list from naia-settings (newCore: core 가 LISTING 소유 → path 만 사용; 웹판은 listNaiaAssets 카탈로그 사용)
	useEffect(() => {
		const c = isWebMode() ? null : core();
		const load = c
			? c.assets("vrm-files").then((refs) => refs.map((r) => r.path))
			: listNaiaAssets("vrm-files");
		load
			.then((paths) => {
				const vrms = paths.filter((p) => p.toLowerCase().endsWith(".vrm"));
				setNaiaVrms(vrms);
				if (vrms.length > 0) {
					setSelectedVrm((prev) => {
						const savedFilename = prev.split(/[/\\]/).pop() ?? "";
						const isInstalled = vrms.some(
							(path) => path.split(/[/\\]/).pop() === savedFilename,
						);
						return !prev || isLegacyBundledVrmModel(prev) || !isInstalled
							? vrms[0]
							: prev;
					});
				}
			})
			.catch(() => {});
	}, []);

	useEffect(() => {
		listNaiaAssets("nva-files")
			.then((paths) => {
				setNaiaNvas(paths);
				if (paths.length === 0) return;
				// 기본은 나이아 실사(naia) — 목록 순서상 첫 항목(alpha 등)이 아니라
				// DEFAULT_NVA_MODEL 을 우선한다. 없으면 첫 항목으로 폴백.
				const naia = paths.find(
					(p) => p.split(/[/\\]/).pop() === DEFAULT_NVA_MODEL,
				);
				const chosen = naia ?? paths[0];
				let seeded = false;
				setSelectedNva((prev) => {
					if (prev) return prev;
					seeded = true;
					return chosen;
				});
				// #447-2: default provider is NVA — surface the default pick on the
				// live canvas behind the wizard without waiting for a click.
				if (
					seeded &&
					(latestRef.current?.avatarProvider ?? avatarProvider) ===
						"naia-video-avatar"
				) {
					publishAvatarChoice(
						"naia-video-avatar",
						chosen.split(/[/\\]/).pop() ?? chosen,
					);
				}
			})
			.catch(() => {});
	}, []);

	// Asset discovery can finish before App's parent effect has installed the
	// preview listener. Re-publish the resolved selection when the user actually
	// enters the character step; no click on the already-selected default card is
	// required. Explicit selections update these same values and therefore cannot
	// be overwritten by a stale default.
	useEffect(() => {
		if (step !== "character") return;
		if (avatarProvider === "vrm") {
			if (!selectedVrm) return;
			publishAvatarChoice(
				"vrm",
				selectedVrm.split(/[/\\]/).pop() ?? selectedVrm,
				selectedVrm,
			);
			return;
		}
		if (!selectedNva) return;
		publishAvatarChoice(
			"naia-video-avatar",
			selectedNva.split(/[/\\]/).pop() ?? selectedNva,
		);
	}, [step, avatarProvider, selectedNva, selectedVrm]);

	// Reset background on mount
	useEffect(() => {
		if (!didMount.current) {
			didMount.current = true;
			setBackgroundVideoUrl("");
			setBackgroundMediaType("");
		}
	}, [setBackgroundMediaType, setBackgroundVideoUrl]);

	// Load backgrounds from naia-settings (newCore: core LISTING → path; 웹판은 listNaiaAssets 정적+OPFS 목록 사용)
	useEffect(() => {
		const web = isWebMode();
		const c = web ? null : core();
		const load = c
			? c.assets("background").then((refs) => refs.map((r) => r.path))
			: listNaiaAssets("background");
		load
			.then(async (paths) => {
				const bgs: BgOption[] = await Promise.all(
					paths.map(async (p) => {
						const type = getBackgroundMediaType(p);
						// Web: toLocalBlobUrl resolves Vite BASE_URL for bundled /backgrounds/* and reads OPFS blobs.
						// Desktop: videos use asset:// URL (blob URL crashes WebView2 for large files).
						const url = web
							? await toLocalBlobUrl(p)
							: type === "video"
								? toAssetUrl(p)
								: await toLocalBlobUrl(p);
						const bundledPreset = web
							? WEB_BACKGROUND_ASSETS.find(
									(asset) => asset.url === p || p.endsWith(`/${asset.filename}`),
								)
							: undefined;
						return {
							url,
							label:
								bundledPreset?.label ??
								(p
									.split(/[/\\]/)
									.pop()
									?.replace(/\.[^.]+$/, "") ?? p),
							path: p,
							type,
							formatBadge: getMediaFormatBadge(bundledPreset?.filename ?? p),
						};
					}),
				);
				setBackgrounds(bgs);
				if (bgs.length > 0) {
					const defaultPath = web
						? (paths.find(
								(p) =>
									p === WEB_DEFAULT_BACKGROUND ||
									p.endsWith(`/${WEB_DEFAULT_BACKGROUND}`),
							) ?? selectOnboardingBackground(paths))
						: selectOnboardingBackground(paths);
					const defaultBg = bgs.find((b) => b.path === defaultPath) ?? bgs[0];
					setSelectedBg(defaultBg.url);
				}
			})
			.catch(() => {});
	}, []);

	// Keep a ref to onComplete so the listener never needs to re-register when the
	// parent re-renders (which would create a new function reference each time).
	const onCompleteRef = useRef(onComplete);
	onCompleteRef.current = onComplete;

	// When Naia login completes: 게이트 해제. sub-LLM = naia(Gemini flash-lite 경로),
	// embedding = CPU offline(R2-1). 6슬롯 전체 기본값은 saveCompletedConfig 의 applyNaiaSlotDefaults 가 일괄 적용.
	useEffect(() => {
		if (naiaLoginDone) {
			setMemoryEmbeddingProvider("offline");
			setMemoryLlmProvider("naia");
		}
	}, [naiaLoginDone]);

	useEffect(() => () => finishUsageLogin("intro", "cancel"), []);

	// Listen for Naia OAuth callback in provider step.
	// [] dep — register once. onCompleteRef.current always points to latest prop.
	useEffect(() => {
		const unlisten = listen<NaiaAuthPayload>(
			"naia_auth_complete",
			async (event) => {
				if (naiaTimerRef.current) clearTimeout(naiaTimerRef.current);
				const currentAdkPath = getAdkPath();
				const sourceAdkPath = loginAdkPathRef.current ?? currentAdkPath;
				const capturedSecureStorePath = getSecureStorePath();
				if (
					sourceAdkPath !== currentAdkPath ||
					!sourceAdkPath ||
					!capturedSecureStorePath
				) {
					setNaiaLoginWaiting(false);
					finishUsageLogin("intro", "validation");
					setCompletionError("The login callback belongs to a different ADK.");
					return;
				}
				const assertCurrentAdk = () => {
					if (getAdkPath() !== sourceAdkPath)
						throw new Error("The login callback belongs to a different ADK.");
				};
				try {
					// Local voice activation reads the native secure store. Persist the
					// credential before exposing the voice step so an immediate click
					// cannot race the keychain write.
					await saveSecretKeyAtPath(
						"naiaKey",
						event.payload.naiaKey,
						capturedSecureStorePath,
					);
					assertCurrentAdk();
					// The agent checkout may not exist yet during first-run onboarding.
					// Native secure storage is the activation gate; the agent mirror is
					// best-effort and will be reconciled once a checkout is selected.
					await writeAgentKeyStrictAtPath(
						"nextain",
						"naiaKey",
						event.payload.naiaKey,
						sourceAdkPath,
					).catch(() => {});
					assertCurrentAdk();
					await invoke("store_startup_message", {
						adkPath: sourceAdkPath,
						message: JSON.stringify({
							type: "auth_update",
							naiaKey: event.payload.naiaKey,
						}),
					}).catch(() => {});
					assertCurrentAdk();
					await sendAuthUpdate(event.payload.naiaKey, sourceAdkPath).catch(
						() => {},
					);
					assertCurrentAdk();
					const onboarding = core();
					if (onboarding) {
						await onboarding
							.onNaiaAuthCallback(event.payload.naiaKey, sourceAdkPath)
							.catch(() => {});
						assertCurrentAdk();
					}
				} catch (error) {
					setNaiaLoginWaiting(false);
					finishUsageLogin("intro", "storage");
					setCompletionError(String(error));
					return;
				}
				finishUsageLogin("intro");
				loginAdkPathRef.current = null;
				localStorage.setItem("naia-remote-key", event.payload.naiaKey);
				if (event.payload.naiaUserId) {
					localStorage.setItem("naia-remote-user-id", event.payload.naiaUserId);
				}
				setNaiaLoginWaiting(false);
				setNaiaLoginDone(true);
				setNaiaAuthPayload(event.payload);
				// Voice choice is part of onboarding. Login must not skip it.
				setStep("voice");
			},
		);
		return () => {
			unlisten.then((fn) => fn());
			if (naiaTimerRef.current) clearTimeout(naiaTimerRef.current);
		};
	}, []);

	function goNext() {
		usage.record("intro.navigation.click", step, { choice: "next" });
		if (transitioning.current) return;
		if (step === "character" && avatarProvider === "vrm" && !selectedVrm) {
			return;
		}
		const next = STEPS[stepIndex + 1];
		if (!next) return;
		// core forward mirror(비차단): 떠나는 현재 step 의 input 을 컨트롤러에 제출(draft·순서·게이트 행사).
		// 게이트 차단/step-mismatch 시 no-op — UI nav 는 막지 않음(persist=snapshot 무영향).
		// buildStepInput 이 null(core-domain 에 없는 셸-전용 단계, 예: voice)이면 제출을 건너뛴다.
		const stepInput = buildStepInput(step);
		if (stepInput) {
			void core()
				?.submit(stepInput)
				.catch(() => {});
		}
		transitioning.current = true;
		setStep(next);
		if (stepChatTimerRef.current) clearTimeout(stepChatTimerRef.current);
		stepChatTimerRef.current = setTimeout(() => {
			stepChatTimerRef.current = null;
			// "complete" message is added by handleComplete after saving — skip here.
			// Guard with emittedChatStepsRef + store tail check so StrictMode or
			// back/forward navigation never emits the same step greeting twice.
			if (next !== "complete" && !emittedChatStepsRef.current.has(next)) {
				const content = stepChat(
					next,
					agentName.trim() || t("onboard.defaultAgentName"),
					userName.trim(),
				);
				const existingMessages = useChatStore.getState().messages;
				const alreadyEmitted = existingMessages.some(
					(m) => m.role === "assistant" && m.content === content,
				);
				emittedChatStepsRef.current.add(next);
				if (!alreadyEmitted) {
					addMessage({
						role: "assistant",
						content,
					});
				}
			}
			transitioning.current = false;
		}, 300);
	}

	function goBack() {
		usage.record("intro.navigation.click", step, { choice: "back" });
		const prev = STEPS[stepIndex - 1];
		if (!prev) return;
		setStep(prev);
	}

	// #447-2: reflect the avatar choice on the live canvas behind the wizard.
	// A fresh install has no saved config yet during onboarding, so writing to
	// config here would no-op (loadConfig() === null). Instead announce the pick
	// on a dedicated preview event that App applies to the live avatar canvas
	// directly (VRM via the avatar store, NVA via the video canvas). Completion
	// still persists avatarProvider/nvaModel through saveCompletedConfig.
	function publishAvatarChoice(
		provider: "vrm" | "naia-video-avatar",
		model: string,
		modelPath?: string,
	) {
		window.dispatchEvent(
			new CustomEvent("naia-avatar-preview", {
				detail: modelPath
					? { provider, model, modelPath }
					: { provider, model },
			}),
		);
	}

	function startAvatarLoading(id: string) {
		if (avatarLoadTimerRef.current) {
			clearTimeout(avatarLoadTimerRef.current);
		}
		useAvatarStore.getState().setLoaded(false);
		setLoadingAvatarId(id);
		// Safe fallback timeout so the loading indicator never gets stuck if a
		// canvas is unmounted or fails to emit a ready signal.
		avatarLoadTimerRef.current = setTimeout(() => {
			avatarLoadTimerRef.current = null;
			setLoadingAvatarId((current) => (current === id ? null : current));
		}, 8000);
	}

	function handleVrmSelect(path: string) {
		const alreadySelectedAndReady =
			avatarProvider === "vrm" && selectedVrm === path && isAvatarLoaded;
		if (!alreadySelectedAndReady) {
			startAvatarLoading(path);
		}
		setAvatarProvider("vrm");
		setSelectedVrm(path);
		setAvatarModelPath(path);
		publishAvatarChoice("vrm", path.split(/[/\\]/).pop() ?? path, path);
	}

	function handleNvaSelect(path: string) {
		const alreadySelectedAndReady =
			avatarProvider === "naia-video-avatar" &&
			selectedNva === path &&
			isAvatarLoaded;
		if (!alreadySelectedAndReady) {
			startAvatarLoading(path);
		}
		setAvatarProvider("naia-video-avatar");
		setSelectedNva(path);
		publishAvatarChoice("naia-video-avatar", path.split(/[/\\]/).pop() ?? path);
	}

	async function handleWebAvatarUpload(file: File | undefined) {
		if (!file || avatarUploading) return;
		const lower = file.name.toLowerCase();
		const kind = lower.endsWith(".vrm")
			? "vrm-files"
			: lower.endsWith(".nva")
				? "nva-files"
				: null;
		if (!kind) {
			setAvatarUploadError(t("onboard.character.uploadFailed"));
			return;
		}
		setAvatarUploadError("");
		setAvatarUploading(true);
		try {
			const storedPath = await importWebSettingsAsset(kind, file);
			if (kind === "vrm-files") {
				setNaiaVrms((prev) =>
					prev.includes(storedPath) ? prev : [...prev, storedPath],
				);
				handleVrmSelect(storedPath);
			} else {
				const entry =
					storedPath.split(/[/\\]/).filter(Boolean).pop() ?? storedPath;
				setNaiaNvas((prev) => (prev.includes(entry) ? prev : [...prev, entry]));
				handleNvaSelect(entry);
			}
		} catch {
			setAvatarUploadError(t("onboard.character.uploadFailed"));
		} finally {
			setAvatarUploading(false);
		}
	}

	function handleBgSelect(url: string, explicitType?: BgOption["type"]) {
		setSelectedBg(url);
		const bg = backgrounds.find((item) => item.url === url);
		setBackgroundMediaType(explicitType ?? bg?.type ?? "");
		setBackgroundVideoUrl(url);
	}

	async function handleWebBgUpload(file: File | undefined) {
		if (!file || bgUploading) return;
		setBgUploadError("");
		setBgUploading(true);
		try {
			const storedPath = await importWebSettingsAsset("background", file);
			const type = getBackgroundMediaType(storedPath);
			const url = await toLocalBlobUrl(storedPath);
			const label =
				storedPath
					.split(/[/\\]/)
					.pop()
					?.replace(/\.[^.]+$/, "") ?? file.name;
			const nextOption: BgOption = {
				url,
				label,
				path: storedPath,
				type,
				formatBadge: getMediaFormatBadge(storedPath),
			};
			setBackgrounds((prev) => [
				...prev.filter((item) => item.path !== storedPath),
				nextOption,
			]);
			handleBgSelect(url, type);
		} catch {
			setBgUploadError(t("onboard.background.uploadFailed"));
		} finally {
			setBgUploading(false);
		}
	}

	async function handleNaiaLogin() {
		beginUsageLogin("intro");
		loginAdkPathRef.current = getAdkPath();
		setNaiaLoginWaiting(true);
		naiaTimerRef.current = setTimeout(() => {
			finishUsageLogin("intro", "timeout");
			setNaiaLoginWaiting(false);
		}, 300_000);
		try {
			if (isWebMode()) {
				startWebLoginRedirect();
				return;
			}
			const lang = getLocale();
			// Onboarding runs before the browser app is mounted, so
			// browser_open_login would succeed but the app can't show.
			// Use the system browser directly instead.
			const state = await invoke<string>("generate_oauth_state").catch(
				() => "",
			);
			const params = buildDesktopOAuthLoginParams({
				state,
				callbackUrl: OAUTH_CALLBACK_URL,
			});
			await openUrl(
				`${getNaiaWebBaseUrl()}/${lang}/login?${params.toString()}`,
			);
		} catch {
			finishUsageLogin("intro", "browser_open");
			setNaiaLoginWaiting(false);
		}
	}

	async function saveCompletedConfig(
		auth?: NaiaAuthPayload,
		snapshot: OnboardingSnapshot = {
			agentName,
			userName,
			speechStyle,
			honorific,
			extraPersona,
			selectedVrm,
			avatarProvider,
			selectedNva,
			backgrounds,
			selectedBg,
			naiaLoginDone,
			memoryEmbeddingProvider,
			memoryLlmProvider,
			ttsEnabled,
			webVoiceURI,
			cloudVoice,
			localVoiceEnabled,
		},
	) {
		// Own-key setup is no longer collected in onboarding (#447-5) — the full
		// Settings screen owns provider + model + key. Returning users keep their
		// saved config. Typed as a partial so optional carry-over fields
		// (workspaceRoot, ttsProvider) read as `string | undefined` off the
		// fresh-install fallback.
		const base: Partial<AppConfig> = loadConfig() ?? {
			provider: "",
			model: "",
		};
		const web = isWebMode() && !isKioskDemo();
		const catalog = auth && !web ? await fetchGatewayModelCatalog(LAB_GATEWAY_URL) : null;
		const catalogModels = auth && web
			? (await fetchNaiaChatModels(LAB_GATEWAY_URL)) ?? []
			: (catalog ?? [])
					.filter((m) => ["azure", "vertexai", "upstage", "clova", "motif"].includes(m.provider.toLowerCase()))
					.map((m) => ({ id: m.id, label: m.id, capabilities: ["llm" as const] }));
		// FR-LLM-LOGOUT.1: 로그인을 건너뛰면 키 없는 나이아 계정도 gemini 도 저장하지
		// 않는다. 이미 고른 CLI·로컬 제공자는 두고, 아니면 "LLM 없음".
		const baseMainProvider =
			effectiveMainRole(base as AppConfig).provider ?? base.provider;
		const loggedOutLlm =
			auth || keepsProviderWhenLoggedOut(baseMainProvider)
				? null
				: await resolveLoggedOutLlm(base.ollamaHost);
		const vrmPath =
			snapshot.avatarProvider === "vrm"
				? snapshot.selectedVrm || naiaVrms[0] || undefined
				: undefined;
		const nvaPath =
			snapshot.avatarProvider === "naia-video-avatar"
				? snapshot.selectedNva || naiaNvas[0] || undefined
				: undefined;
		const selectedBgOption = snapshot.backgrounds.find(
			(bg) => bg.url === snapshot.selectedBg,
		);
		const bgFilename = selectedBgOption?.path.startsWith("opfs://")
			? selectedBgOption.path
			: (selectedBgOption?.path.split(/[/\\]/).pop() ?? undefined);

		const speechDesc =
			snapshot.speechStyle === "casual"
				? "casually and warmly"
				: snapshot.speechStyle === "formal"
					? "formally and professionally"
					: "respectfully using honorifics";
		const personaBase = `You are ${snapshot.agentName.trim() || "Naia"}, an AI companion. Speak ${speechDesc}.`;
		const persona = snapshot.extraPersona?.trim()
			? `${personaBase}\n\n${snapshot.extraPersona.trim()}`
			: personaBase;
		// 기존 선택은 보존하고, 나이아 계정의 빈 모델은 이용 가능 목록으로 정한다.
		const completedFlat: Record<string, unknown> = {
			...base,
			provider: auth ? (base.provider ?? "") : (loggedOutLlm?.provider ?? base.provider),
			model: auth ? (base.model ?? "") : (loggedOutLlm?.model ?? base.model),
			agentName: snapshot.agentName.trim() || "Naia",
			userName: snapshot.userName.trim() || undefined,
			speechStyle: snapshot.speechStyle,
			honorific: snapshot.honorific.trim() || undefined,
			vrmModel: vrmPath,
			avatarProvider: snapshot.avatarProvider,
			nvaModel: nvaPath,
			backgroundVideo: bgFilename,
			persona,
			...(auth ? { naiaKey: auth.naiaKey, naiaUserId: auth.naiaUserId } : {}),
			workspaceRoot: getAdkPath() || base.workspaceRoot || undefined,
			onboardingComplete: false,
			...(snapshot.localVoiceEnabled
				? {
						ttsEnabled: true,
						ttsProvider: "naia-local-voice" as const,
						localVoiceEnabled: true,
						vllmTtsHost: DEFAULT_LOCAL_VOICE_HOST,
					}
				: snapshot.ttsEnabled && snapshot.cloudVoice && snapshot.naiaLoginDone
					? {
							ttsEnabled: true,
							ttsProvider: "nextain" as const,
							ttsVoice: snapshot.cloudVoice,
						}
					: snapshot.ttsEnabled && snapshot.webVoiceURI
						? {
								ttsEnabled: true,
								ttsProvider: "browser" as const,
								ttsVoice: snapshot.webVoiceURI,
							}
						: snapshot.ttsEnabled && base.ttsProvider === "nextain"
							? {
									ttsEnabled: true,
									ttsProvider: "nextain" as const,
								}
							: snapshot.ttsEnabled && usesWebAgentCore()
								? {
										ttsEnabled: true,
										ttsProvider: "pulip" as const,
										ttsVoice: isPulipVoiceSelector(base.ttsVoice)
											? base.ttsVoice
											: DEFAULT_PULIP_VOICE,
									}
								: {
										ttsEnabled: snapshot.ttsEnabled,
										ttsProvider: snapshot.ttsEnabled
											? ("browser" as const)
											: base.ttsProvider,
									}),
			...(!auth && snapshot.memoryEmbeddingProvider !== "none"
				? { memoryEmbeddingProvider: snapshot.memoryEmbeddingProvider }
				: {}),
			...(!auth && snapshot.memoryLlmProvider !== "none"
				? { memoryLlmProvider: snapshot.memoryLlmProvider }
				: {}),
		};
		// FR-SM: 목록에 있는 모델만 빈 역할의 기본값으로 적용한다.
		// 로그인하지 않았으면 구조화된 main 역할도 로그인하지 않은 상태의 LLM 으로 맞춘다.
		const draft = completedFlat as unknown as AppConfig;
		const replaceAutoMain = auth && !isKioskDemo() &&
			base.webAutoDefaultModel === true && baseMainProvider === "nextain";
		let finalConfig: AppConfig = auth
			? applyNaiaSlotDefaults(
					replaceAutoMain ? applyNaiaCloudModelDefaults(draft, catalogModels) : draft,
					catalogModels,
				)
			: loggedOutLlm
				? writeConfiguredLlmRole(
						{ ...(completedFlat as unknown as AppConfig), ...loggedOutLlm },
						"main",
						loggedOutLlm,
					)
				: draft;
		if (auth && !effectiveMainRole(finalConfig).model) {
			finalConfig = writeConfiguredLlmRole(finalConfig, "main", fallbackNaiaMainModel());
		}
		await saveConfigSecure(finalConfig);

		if (vrmPath) setAvatarModelPath(vrmPath);
		return finalConfig as unknown as Record<string, unknown>;
	}

	async function handleComplete() {
		if (completing) return;
		setCompleting(true);
		setCompletionError("");
		try {
			// Capture the workspace before the first await. Completion performs several
			// persisted writes; a late ADK switch must never redirect them to the new
			// workspace.
			const sourceAdkPath = getAdkPath();
			const web = isWebMode();
			const webKey = web ? getNaiaKey() : undefined;
			const assertCurrentAdk = () => {
				if (sourceAdkPath && getAdkPath() !== sourceAdkPath)
					throw new Error("Onboarding completion belongs to a different ADK.");
			};
			const completedFlat = await saveCompletedConfig(
				webKey ? { naiaKey: webKey, naiaUserId: getWebAuthenticatedUserId() } : naiaAuthPayload ?? undefined,
			);
			assertCurrentAdk();
			// G-01: sync to naia-settings/config.json so the standalone agent picks
			// up the onboarding result. This MUST be the freshly completed config —
			// loadConfig() here returned the PRE-LOGIN snapshot (completedFlat is
			// only persisted below), so reloadAgentSettings() re-read a config
			// without naiaKey/provider and the FIRST session answered with empty
			// 0-token replies until an app restart (#449 재발, 2026-08-18 실기).
			await writeNaiaConfigAtPath(
				{
					...(completedFlat as Record<string, unknown>),
					...buildNaiaConfigEnv(completedFlat as unknown as AppConfig),
				},
				sourceAdkPath,
			);
			assertCurrentAdk();
			// Write naiaKey to OS keychain so standalone naia-agent can read it.
			if (!web && !isMasWebCore() && typeof completedFlat.naiaKey === "string")
				await writeAgentKeyStrictAtPath(
					String(completedFlat.provider || "nextain"),
					"naiaKey",
					completedFlat.naiaKey,
					sourceAdkPath,
				);
			assertCurrentAdk();
			if (typeof completedFlat.naiaKey === "string") {
				await sendAuthUpdateStrict(completedFlat.naiaKey, sourceAdkPath);
				assertCurrentAdk();
				if (!web && completedFlat.provider && completedFlat.model) {
					await activateNaiaLlm(
						completedFlat.naiaKey,
						String(completedFlat.provider),
						String(completedFlat.model),
					);
				}
				// Do not leave the renderer with the pre-login zero balance. Fetch with
				// the same credential before committing onboarding, then prime the shared
				// dashboard cache for the app that mounts after this wizard unmounts.
				const balancePayload = await fetchLabBalancePayload(
					LAB_GATEWAY_URL,
					completedFlat.naiaKey,
				);
				assertCurrentAdk();
				const credits = parseLabCredits(balancePayload);
				if (credits == null)
					throw new Error("authenticated balance response is invalid");
				primeLabCredits(credits);
			} else {
				await reloadAgentSettings();
				assertCurrentAdk();
			}
			const committedFlat = { ...completedFlat, onboardingComplete: true };
			// The browser already owns the OAuth session. The native completion
			// path writes an agent key through a desktop-only command.
			if (newCore && !web) {
				await core()?.completeWith(committedFlat);
				assertCurrentAdk();
			} else {
				await saveConfigSecure(committedFlat as unknown as AppConfig);
				assertCurrentAdk();
				const committed = loadConfig();
				if (committed)
					await writeNaiaConfigAtPath(
						{
							...(committed as unknown as Record<string, unknown>),
							...buildNaiaConfigEnv(committed),
							onboardingComplete: true,
						},
						sourceAdkPath,
					);
				assertCurrentAdk();
			}
			clearWebResetPendingOnboarding();
			usage.record("intro.finish.saved", completionRoute.current);
			addMessage({
				role: "assistant",
				content: stepChat(
					"complete",
					agentName.trim() || t("onboard.defaultAgentName"),
					userName.trim(),
				),
			});
			setTimeout(() => {
				onComplete();
				window.dispatchEvent(
					new CustomEvent("naia_auth_ready", {
						detail: { source: "auth-complete" },
					}),
				);
			}, 1200);
		} catch (error) {
			setCompletionError(`${t("onboard.applyFailed")} (${String(error)})`);
		} finally {
			setCompleting(false);
		}
	}

	// #447-5: "직접 설정" no longer collects a provider-less key inline. It finishes
	// onboarding with the Naia-account default and opens the full Settings screen,
	// which owns provider + model + key selection. setActiveApp persists in the app
	// store, so Settings is focused once the main app mounts after onboarding.
	function handleGoToSettings() {
		completionRoute.current = "manual";
		useAppStore.getState().setActiveApp("settings");
		void handleComplete();
	}

	const isFirst = stepIndex === 0;
	const isCompleteStep = step === "complete";
	const progressSteps = STEPS.slice(0, -1); // exclude "complete" from dot indicators

	return (
		// `data-testid` 를 두는 이유: 이 화면을 기다리는 스펙이 오래 죽은 클래스
		// (`.onboarding-overlay`)를 짚고 있었는데, check-dead-ui-specs 는 클래스
		// 선택자를 풀지 못해 그 드리프트를 보지 못했다. 표지로 두면 그 게이트가
		// 이름을 실제로 확인할 수 있다.
		<div className="onboarding-app" data-testid="onboarding">
			{/* Progress dots */}
			<div className="onboarding-progress">
				{progressSteps.map((s, i) => (
					<div
						key={s}
						className={`onboarding-progress__dot${
							s === step ? " onboarding-progress__dot--active" : ""
						}${i < stepIndex ? " onboarding-progress__dot--done" : ""}`}
					/>
				))}
			</div>

			{/* Step content */}
			<div
				className="onboarding-step"
				data-testid="onboarding-step"
				data-step={step}
			>
				{step === "welcome" && (
					<>
						<h2 className="onboarding-step__title">Naia Alpha</h2>
						<div className="onboarding-welcome">
							<p className="onboarding-welcome__text">
								{t("onboard.welcome.opensourceDesc")}
							</p>
							<div className="onboarding-welcome__badge">⚠ Alpha</div>
							<p className="onboarding-welcome__text">
								{t("onboard.welcome.alphaDesc")}
							</p>
							{webMode && (
								<div
									className="onboarding-welcome__shared-pc-notice"
									data-testid="onboarding-shared-pc-notice"
									role="note"
								>
									{t("web.sharedPcNotice")}
								</div>
							)}
							<button
								type="button"
								className="onboarding-welcome__github-btn"
								data-usage-event="onboarding-wizard.open-url-1.click"
								onClick={() =>
									import("@tauri-apps/plugin-opener").then(({ openUrl }) =>
										openUrl("https://github.com/nextain/naia-shell"),
									)
								}
							>
								{t("onboard.welcome.githubBtn")}
							</button>
							<button
								type="button"
								className="onboarding-welcome__github-btn"
								data-testid="onboarding-discord-connect-btn"
								data-usage-event="onboarding-wizard.open-url-2.click"
								onClick={() =>
									import("@tauri-apps/plugin-opener").then(({ openUrl }) =>
										openUrl("https://discord.com/invite/FGYJN7auty"),
									)
								}
							>
								{t("onboard.welcome.discordBtn")}
							</button>
							{!paymentLinksHidden && (
								<button
									type="button"
									className="onboarding-welcome__github-btn"
									data-usage-event="onboarding-wizard.open-url-3.click"
									onClick={() =>
										import("@tauri-apps/plugin-opener").then(({ openUrl }) =>
											paymentLinksHiddenNow()
												? undefined
												: openUrl(naiaWebUrl("donation", NAIA_WEB_BASE_URL)),
										)
									}
								>
									{t("onboard.welcome.donationBtn")}
								</button>
							)}
						</div>
					</>
				)}

				{step === "agentName" && (
					<>
						<h2 className="onboarding-step__title">
							{t("onboard.agentName.title")}
						</h2>
						<input
							className="onboarding-step__input"
							data-testid="onboarding-input"
							value={agentName}
							onChange={(e) => setAgentName(e.target.value)}
							placeholder="Naia"
							maxLength={20}
							autoFocus
							onKeyDown={(e) => e.key === "Enter" && goNext()}
						/>
						<p className="onboarding-step__hint">
							{t("onboard.agentName.description")}
						</p>
					</>
				)}

				{step === "userName" && (
					<>
						<h2 className="onboarding-step__title">
							{t("onboard.userName.title").replace(
								"{agent}",
								agentName.trim() || t("onboard.defaultAgentName"),
							)}
						</h2>
						<input
							className="onboarding-step__input"
							data-testid="onboarding-input"
							value={userName}
							onChange={(e) => setUserName(e.target.value)}
							placeholder={t("onboard.name.placeholder")}
							maxLength={20}
							autoFocus
							onKeyDown={(e) => e.key === "Enter" && goNext()}
						/>
						<p className="onboarding-step__hint">
							{t("onboard.userName.description")}
						</p>
					</>
				)}

				{step === "speechStyle" && (
					<>
						<h2 className="onboarding-step__title">
							{t("onboard.speechStyle.title").replace(
								"{agent}",
								agentName.trim() || t("onboard.defaultAgentName"),
							)}
						</h2>
						<div
							className="onboarding-step__options"
							data-testid="onboarding-speech-style"
						>
							{(["casual", "formal"] as const).map((style) => (
								<button
									key={style}
									type="button"
									className={`onboarding-step__option${speechStyle === style ? " onboarding-step__option--selected" : ""}`}
									data-usage-event="onboarding-wizard.set-speech-style-4.click"
									onClick={() => setSpeechStyle(style)}
								>
									<span className="onboarding-step__option-label">
										{style === "casual"
											? t("onboard.speechStyle.casual")
											: t("onboard.speechStyle.formal")}
									</span>
									<span className="onboarding-step__option-desc">
										{style === "casual"
											? t("onboard.speechStyle.casualDesc")
											: t("onboard.speechStyle.formalDesc")}
									</span>
								</button>
							))}
						</div>
						<input
							className="onboarding-step__input onboarding-step__input--sm"
							value={honorific}
							onChange={(e) => setHonorific(e.target.value)}
							placeholder={t("onboard.speechStyle.honorificPlaceholder")}
							maxLength={10}
						/>
						<textarea
							className="onboarding-step__input onboarding-step__input--persona"
							value={extraPersona}
							onChange={(e) => setExtraPersona(e.target.value)}
							placeholder={t("hardkoG1a.onboarding.personaPlaceholder")}
							rows={5}
						/>
					</>
				)}

				{step === "character" && (
					<>
						<h2 className="onboarding-step__title">
							{t("onboard.character.title")
								.replace("{user}", userName.trim() || "")
								.replace(
									"{agent}",
									agentName.trim() || t("onboard.defaultAgentName"),
								)}
						</h2>
						<div className="onboarding-step__avatar-grid">
							{naiaVrms.length === 0 && naiaNvas.length === 0 ? (
								<p className="onboarding-step__hint onboarding-step__hint--warn">
									{t("onboard.character.empty")}
								</p>
							) : (
								<>
									{naiaNvas.map((path) => {
										const filename = path.split(/[/\\]/).pop() ?? path;
										const label = filename.replace(/\.nva$/i, "");
										const isLoading = loadingAvatarId === path;
										return (
											<button
												key={path}
												type="button"
												aria-pressed={
													avatarProvider === "naia-video-avatar" &&
													selectedNva === path
												}
												aria-busy={isLoading || undefined}
												data-testid="onboarding-avatar-card"
												className={`onboarding-step__avatar-card${avatarProvider === "naia-video-avatar" && selectedNva === path ? " onboarding-step__avatar-card--selected" : ""}${isLoading ? " onboarding-step__avatar-card--loading" : ""}`}
												data-usage-event="onboarding-wizard.handle-nva-select-6.click"
												onClick={() => handleNvaSelect(path)}
											>
												<NvaThumbnail path={path} label={label} />
												<span className="onboarding-step__avatar-badge">
													NVA
												</span>
												<span className="onboarding-step__avatar-label">
													{label}
												</span>
												{isLoading && (
													<span
														className="onboarding-step__avatar-loading"
														role="status"
													>
														<span
															className="onboarding-step__avatar-spinner"
															aria-hidden="true"
														/>
														<span>{t("onboard.character.loading")}</span>
													</span>
												)}
											</button>
										);
									})}
									{naiaVrms.map((path) => {
										const filename = path.split(/[/\\]/).pop() ?? path;
										const label = filename.replace(/\.vrm$/i, "");
										const thumb = resolveWebPublicAssetUrl(
											`/avatars/${filename.replace(/\.vrm$/i, ".webp")}`,
										);
										const isLoading = loadingAvatarId === path;
										return (
											<button
												key={path}
												type="button"
												aria-pressed={
													avatarProvider === "vrm" && selectedVrm === path
												}
												aria-busy={isLoading || undefined}
												data-testid="onboarding-avatar-card"
												className={`onboarding-step__avatar-card${avatarProvider === "vrm" && selectedVrm === path ? " onboarding-step__avatar-card--selected" : ""}${isLoading ? " onboarding-step__avatar-card--loading" : ""}`}
												data-usage-event="onboarding-wizard.handle-vrm-select-5.click"
												onClick={() => handleVrmSelect(path)}
											>
												<img
													src={thumb}
													className="onboarding-step__avatar-img"
													alt={label}
													onError={(e) => {
														(
															e.currentTarget as HTMLImageElement
														).style.display = "none";
													}}
												/>
												<span className="onboarding-step__avatar-badge">
													VRM
												</span>
												<span className="onboarding-step__avatar-label">
													{label}
												</span>
												{isLoading && (
													<span
														className="onboarding-step__avatar-loading"
														role="status"
													>
														<span
															className="onboarding-step__avatar-spinner"
															aria-hidden="true"
														/>
														<span>{t("onboard.character.loading")}</span>
													</span>
												)}
											</button>
										);
									})}
								</>
							)}
						</div>
						{webMode && isWebSettingsAssetImportSupported() && (
							<div className="onboarding-step__bg-upload-row">
								<input
									ref={avatarFileInputRef}
									type="file"
									accept=".vrm,.nva"
									data-testid="onboarding-avatar-file-input"
									style={{ display: "none" }}
									onChange={(e) => {
										const file = e.target.files?.[0];
										e.currentTarget.value = "";
										void handleWebAvatarUpload(file);
									}}
								/>
								<button
									type="button"
									className="onboarding-step__bg-upload-btn"
									data-testid="onboarding-avatar-upload"
									disabled={avatarUploading}
									onClick={() => avatarFileInputRef.current?.click()}
								>
									{avatarUploading
										? t("onboard.character.loading")
										: t("onboard.character.upload")}
								</button>
							</div>
						)}
						{avatarUploadError && (
							<p className="onboarding-step__hint onboarding-step__hint--warn">
								{avatarUploadError}
							</p>
						)}
						<p className="onboarding-step__hint">
							{t("onboard.character.hint")}
						</p>
					</>
				)}

				{step === "background" && (
					<>
						<h2 className="onboarding-step__title">
							{t("onboard.background.title")}
						</h2>
						<div className="onboarding-step__bg-grid">
							{backgrounds.map((bg) => (
								<button
									key={bg.url}
									type="button"
									data-testid="onboarding-bg-card"
									className={`onboarding-step__bg-card${selectedBg === bg.url ? " onboarding-step__bg-card--selected" : ""}`}
									data-usage-event="onboarding-wizard.handle-bg-select-7.click"
									onClick={() => handleBgSelect(bg.url)}
								>
									{bg.type === "video" ? (
										<BackgroundThumbnail background={bg} />
									) : (
										<img
											src={bg.url}
											alt={bg.label}
											className="onboarding-step__bg-img"
										/>
									)}
									{bg.formatBadge && (
										<span className="onboarding-step__avatar-badge">
											{bg.formatBadge}
										</span>
									)}
									<span className="onboarding-step__bg-label">{bg.label}</span>
								</button>
							))}
						</div>
						{webMode && isWebSettingsAssetImportSupported() && (
							<div className="onboarding-step__bg-upload-row">
								<input
									ref={bgFileInputRef}
									type="file"
									accept="image/png,image/jpeg,image/webp,image/gif,image/bmp,video/mp4"
									data-testid="onboarding-bg-file-input"
									style={{ display: "none" }}
									onChange={(e) => {
										const file = e.target.files?.[0];
										e.currentTarget.value = "";
										void handleWebBgUpload(file);
									}}
								/>
								<button
									type="button"
									className="onboarding-step__bg-upload-btn"
									data-testid="onboarding-bg-upload"
									disabled={bgUploading}
									onClick={() => bgFileInputRef.current?.click()}
								>
									{bgUploading
										? t("onboard.character.loading")
										: t("onboard.background.upload")}
								</button>
							</div>
						)}
						{bgUploadError && (
							<p className="onboarding-step__hint onboarding-step__hint--warn">
								{bgUploadError}
							</p>
						)}
						<p className="onboarding-step__hint">
							{webMode
								? t("onboard.background.webHint")
								: t("onboard.background.hint")}
						</p>
					</>
				)}

				{step === "provider" && (
					<>
						<h2 className="onboarding-step__title">
							{t("onboard.connect.title")}
						</h2>
						<p className="onboarding-step__hint">
							{webMode
								? t("onboard.connect.webDescription")
								: t("onboard.connect.description")}
						</p>
						<div className="onboarding-step__provider-done">
							<span className="onboarding-step__provider-check">
								{webMode ? "WebGPU" : t("onboard.connect.gpuBadge")}
							</span>
							<p>
								{onboardingGpuSummary}
								{onboardingGpuRecommendation ? (
									<>
										<br />
										{onboardingGpuRecommendation}
									</>
								) : null}
								<br />
								{t("onboard.connect.runtimeBoundary")}
							</p>
						</div>
						{naiaLoginDone ? (
							<div className="onboarding-step__provider-done">
								<span className="onboarding-step__provider-check">
									{t("onboard.connect.okBadge")}
								</span>
								<p>{t("onboard.lab.connected")}</p>
							</div>
						) : (
							<>
								<button
									type="button"
									className="onboarding-step__naia-btn"
									data-usage-event="onboarding-wizard.handle-naia-login-9.click"
									onClick={handleNaiaLogin}
									disabled={naiaLoginWaiting}
									style={{ marginTop: 16, width: "100%" }}
								>
									{naiaLoginWaiting
										? t("onboard.lab.waiting")
										: t("onboard.connect.naiaPath")}
								</button>
								{/* #447-5: own-key/provider setup moved out of onboarding —
								    The manual setup option finishes onboarding and opens the full Settings
								    screen (provider + model + key) instead of a provider-less
								    inline key box. The set-up-later option keeps configuring later. */}
								<div
									style={{
										display: "flex",
										flexDirection: "column",
										gap: 8,
										marginTop: 12,
									}}
								>
									<button
										type="button"
										className="onboarding-step__link"
										data-usage-event="onboarding-wizard.handle-go-to-settings-10.click"
										onClick={handleGoToSettings}
									>
										{t("onboard.connect.byoPath")}
									</button>
									<button
										type="button"
										className="onboarding-step__link onboarding-step__link--muted"
										data-testid="onboarding-provider-later"
										data-usage-event="onboarding-wizard.go-next-11.click"
										onClick={goNext}
									>
										{t("onboard.connect.setupLater")}
									</button>
								</div>
							</>
						)}
					</>
				)}

				{step === "voice" && (
					<>
						<h2 className="onboarding-step__title">
							{t("onboard.voice.title")}
						</h2>
						<p className="onboarding-step__hint">
							{t("onboard.voice.description")}
						</p>
						<div className="onboarding-step__options">
							<button
								type="button"
								className={`onboarding-step__option${ttsEnabled ? " onboarding-step__option--selected" : ""}`}
								data-usage-event="onboarding-wizard.set-tts-enabled-12.click"
								onClick={() => setTtsEnabled(true)}
							>
								<span className="onboarding-step__option-label">
									{t("onboard.voice.on")}
								</span>
							</button>
							<button
								type="button"
								className={`onboarding-step__option${!ttsEnabled ? " onboarding-step__option--selected" : ""}`}
								data-usage-event="onboarding-wizard.set-tts-enabled-13.click"
								onClick={() => setTtsEnabled(false)}
							>
								<span className="onboarding-step__option-label">
									{t("onboard.voice.off")}
								</span>
							</button>
						</div>
						{ttsEnabled && naiaLoginDone && cloudVoices.length > 0 && (
							<div
								className="onboarding-step__provider-done"
								data-testid="onboarding-cloud-voice"
							>
								<span className="onboarding-step__provider-check">
									{t("onboard.voice.cloudTitle")}
								</span>
								<p>{t("onboard.voice.cloudHint")}</p>
								<div className="onboarding-step__options">
									{cloudVoices.map((voice) => (
										<button
											key={voice.id}
											type="button"
											className={`onboarding-step__option${cloudVoice === voice.id ? " onboarding-step__option--selected" : ""}`}
											onClick={() => {
												setCloudVoice(voice.id);
												setWebVoiceURI("");
												void previewCloudVoice(voice.id);
											}}
											disabled={voicePreviewing}
										>
											<span className="onboarding-step__option-label">
												{voicePreviewing && cloudVoice === voice.id
													? t("onboard.voice.previewing")
													: voice.label}
											</span>
										</button>
									))}
								</div>
								{allCloudVoices.length > cloudVoices.length && (
									<div style={{ marginTop: 8 }}>
										<select
											className="onboarding-step__input"
											aria-label={t("onboard.voice.cloudTitle")}
											value={cloudVoice}
											onChange={(e) => {
												const nextId = e.target.value;
												if (!nextId) return;
												setCloudVoice(nextId);
												setWebVoiceURI("");
												void previewCloudVoice(nextId);
											}}
										>
											{allCloudVoices.map((voice) => (
												<option key={voice.id} value={voice.id}>
													{voice.label}
												</option>
											))}
										</select>
									</div>
								)}
								{cloudVoiceError && (
									<p className="onboarding-step__hint onboarding-step__hint--warn">
										{cloudVoiceError}
									</p>
								)}
							</div>
						)}
						{ttsEnabled && webVoices.length > 0 && (
							<div className="onboarding-step__voice-picker">
								{naiaLoginDone && cloudVoices.length > 0 && (
									<span className="onboarding-step__hint">
										{t("onboard.voice.browserTitle")}
									</span>
								)}
								<select
									className="onboarding-step__input"
									value={webVoiceURI}
									data-usage-event="onboarding-wizard.set-web-voice-uri-14.select"
									onChange={(e) => setWebVoiceURI(e.target.value)}
								>
									<option value="">
										{t("settings.memoryEmbeddingDeviceAuto")}
									</option>
									{webVoices.map((voice) => (
										<option key={voice.voiceURI} value={voice.voiceURI}>
											{voice.name} ({voice.lang})
										</option>
									))}
								</select>
								<button
									type="button"
									className="onboarding-step__link"
									data-usage-event="onboarding-wizard.button-15.click"
									onClick={previewWebVoice}
									disabled={voicePreviewing}
								>
									{voicePreviewing
										? t("onboard.voice.previewing")
										: t("onboard.voice.preview")}
								</button>
							</div>
						)}
						{detectedVramGb != null && detectedVramGb >= 6 && (
							<div className="onboarding-step__provider-done">
								<span className="onboarding-step__provider-check">
									{t("onboard.voice.localBadge")}
								</span>
								<p>{t("onboard.voice.localHint")}</p>
								<button
									type="button"
									className={`onboarding-step__option${localVoiceEnabled ? " onboarding-step__option--selected" : ""}`}
									style={{ marginTop: 8 }}
									data-usage-event="onboarding-wizard.toggle-local-voice-16.click"
									onClick={toggleLocalVoice}
									disabled={localVoiceBusy || !naiaLoginDone}
								>
									<span className="onboarding-step__option-label">
										{localVoiceBusy
											? t("onboard.voice.localBusy")
											: localVoiceEnabled
												? t("onboard.voice.localOn")
												: t("onboard.voice.localOff")}
									</span>
								</button>
								{!naiaLoginDone && (
									<p className="onboarding-step__hint onboarding-step__hint--warn">
										{t("settings.ttsNaiaRequired")}
									</p>
								)}
								{localVoiceMsg && (
									<p className="onboarding-step__hint onboarding-step__hint--warn">
										{localVoiceMsg}
									</p>
								)}
							</div>
						)}
					</>
				)}

				{step === "complete" && (
					<>
						<h2 className="onboarding-step__title">
							{t("onboard.complete.greeting", {
								name: userName.trim() || t("hardkoG1a.onboarding.guest"),
							})}
							{localVoiceInstallation?.canStart === false && !localVoiceMsg && (
								<p className="onboarding-step__hint onboarding-step__hint--warn">
									{t("settings.localVoiceInstallRequired")}
								</p>
							)}
						</h2>
						<p className="onboarding-step__hint">
							{t("onboard.complete.ready").replace(
								"{agent}",
								agentName.trim() || t("onboard.defaultAgentName"),
							)}
						</p>
					</>
				)}
			</div>

			{/* Navigation */}
			<div className="onboarding-step__actions">
				{isCompleteStep && completionError && (
					<p
						role="alert"
						className="onboarding-step__hint onboarding-step__hint--warn onboarding-step__completion-error"
					>
						{completionError}
					</p>
				)}
				{!isFirst && !isCompleteStep && (
					<button
						type="button"
						className="onboarding-step__back-btn"
						data-testid="onboarding-back"
						data-usage-event="onboarding-wizard.go-back-17.click"
						onClick={goBack}
					>
						{t("onboard.back")}
					</button>
				)}
				{/* Provider step: skip handled internally; other steps show Next/Start */}
				{step !== "provider" && (
					<button
						type="button"
						className="onboarding-step__next-btn"
						data-testid="onboarding-next"
						data-usage-event="onboarding-wizard.handle-complete-18.click"
						onClick={isCompleteStep ? handleComplete : goNext}
						disabled={
							(isCompleteStep && completing) ||
							(step === "character" && avatarProvider === "vrm" && !selectedVrm)
						}
					>
						{isCompleteStep && completing
							? t("onboard.applyingSettings")
							: isCompleteStep
								? t("onboard.complete.start")
								: t("onboard.next")}
					</button>
				)}
				{step === "provider" && naiaLoginDone && (
					<button
						type="button"
						className="onboarding-step__next-btn"
						data-testid="onboarding-next"
						data-usage-event="onboarding-wizard.go-next-19.click"
						onClick={goNext}
					>
						{t("onboard.next")}
					</button>
				)}
			</div>
		</div>
	);
}
