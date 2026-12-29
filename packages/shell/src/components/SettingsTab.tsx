import { MusicHeartIcon } from "./MusicIcons";
import { GalleryButton } from "../apps/discover/GalleryButton";
import { WidgetSettings } from "./WidgetBar";
import { ShellIcon } from "./ShellIcon";
import { openShellStudioCreator } from "../apps/discover/creation";
import { resolveDisplayTheme } from "../lib/display-theme";
import { SettingsGlyph } from "./SettingsGlyph";
import { openWebHomeAppsDialog } from "./WebHome";
import { mergeCatalogModels } from "../lib/llm/small-model";
import { defaultSmallModel, defaultThinkingLevel, LOCAL_SMALL_MODEL, smallModelChoices } from "../lib/llm/small-model";
import { SMALL_MODEL_WEB_PREFERENCE, SOLAR_MINI_MODEL_ID } from "../lib/llm/model-defaults";
import { MarketingEmailSettings } from "./MarketingEmailSettings";
import { WebPushSettings } from "./WebPushSettings";
import "./SettingsRedesign1219.css";
import { LocalBridgeSettingsSection } from "./LocalBridgeSettingsSection";
import { VisionModelSettingsSlot } from "./VisionModelSettingsSlot";
import {
	getLocalBridgeToken,
	loadLocalBridgeConfig,
	onLocalBridgeTokenCleared,
	onLocalBridgeTokenSet,
	saveLocalBridgeConfig,
} from "../lib/web-runtime/local-bridge-client";
import {
	pullAndApplyMasterPersonaSettings,
	pushMasterPersonaSettings,
} from "../lib/web-runtime/master-bridge-sync";
import {
	activateLocalBridgeEngine,
	deactivateLocalBridgeEngine,
} from "../lib/web-runtime/local-bridge-lifecycle";
import { getWebChatEngine } from "../lib/web-runtime/web-engine-select";
import type { EnvironmentAwareness } from "@nextain/naia-os-core/composition";
import { BackgroundVariants } from "./BackgroundVariants";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { open } from "@tauri-apps/plugin-dialog";
import { openPath, openUrl } from "@tauri-apps/plugin-opener";
import {
	Suspense,
	lazy,
	useCallback,
	useEffect,
	useMemo,
	useRef,
	useState,
	useSyncExternalStore,
} from "react";
import { stopOpenCodeProjectAgentSessions } from "../apps/projects/project-agent-runtime";
import { resetAdkPathWithRelaunch } from "../lib/adk-path-reset";
import {
	AgentSettingsReloadError,
	agentKeyExists,
	applyModelSelectionToConfig,
	buildNaiaConfigEnv,
	getAdkPath,
	isNaiaConfigHydrationPending,
	listNaiaAssets,
	reloadAgentSettings as reloadPersistedAgentSettings,
	resetAdkPathBinding,
	resetNaiaPersistedSettings,
	subscribeNaiaConfigHydration,
	toLocalBlobUrl,
	writeAgentKeyStrictAtPath,
	writeAgentSecretAtPath,
	runConfigMutationUnderLock,
	writeNaiaConfig,
	writeNaiaConfigAtPath,
	writeNaiaUiConfig,
	writeSlotsManifest,
} from "../lib/adk-store";
import {
	DEFAULT_AVATAR_MODEL,
	DEFAULT_NVA_MODEL,
	getDefaultTtsVoiceForAvatar,
	getDefaultVoiceForAvatar,
} from "../lib/avatar-presets";
import { effectiveAvatarProviderFromConfig } from "../lib/avatar/nva-gate";
import { setBroadcastBridgeSnapshot } from "../lib/broadcast-audio-bridge";
import { detectGpuVramGb } from "../lib/capabilities/gpu";
import {
	buildDesktopOAuthLoginParams,
	isDesktopWebCore,
	usesWebAgentCore,
} from "../lib/web-runtime/mas-web-core";
import {
	getBundledVrmThumbnailUrl,
	getMediaFormatBadge,
	getWebNvaThumbnailCandidates,
	getWebNvaThumbnailUrl,
	isRetiredWebBackground,
	isWebMode,
	resolveWebPublicAssetUrl,
	WEB_BACKGROUND_ASSETS,
	WEB_DEFAULT_BACKGROUND,
	WEB_DEFAULT_VRM,
	WEB_NVA_ASSETS,
} from "../lib/web-runtime/web-assets";
import {
	extractAvatarThumbnailUrlFromFile,
	extractVrmThumbnailFromBytes,
	getCachedAvatarThumbnail,
	primeAvatarThumbnail,
	pruneAvatarThumbnails,
	readWebNvaThumbnailUrl,
	readWebVrmThumbnailUrl,
	revokeAvatarThumbnail,
} from "../lib/avatar-thumbnails";
import { AvatarThumb } from "./AvatarThumb";
import {
	clearWebAgentLogs,
	formatLogBytes,
	getWebAgentLogsStats,
	getWebLogRetention,
	openWebAgentLogsInExplorer,
	pruneWebAgentLogs,
	setWebLogRetention,
	type WebAgentLogsStats,
	type WebLogRetentionPolicy,
} from "../lib/web-runtime/web-agent-logs";
import {
	isWebAuthenticated,
	logoutWebSession,
} from "../lib/web-runtime/web-auth";
import { hasUserOpfsFiles } from "../lib/web-runtime/web-opfs-zip-backup";
import { WebLogoutBackupModal } from "./WebLogoutBackupModal";
import { WebWorkspaceZipBackupSection } from "./WebWorkspaceZipBackupSection";
import { redeemWebCoupon } from "../lib/web-runtime/web-coupon";
import { openWebLoginPrompt } from "../lib/web-runtime/web-login-prompt";
import {
	formatWebStorageSummaryLine,
	getWebStoragePersistState,
	requestWebPersistentStorage,
	subscribeWebStoragePersistState,
} from "../lib/web-runtime/web-storage-persist";
import {
	getWebModelStatus,
	setWebModelStatus,
} from "../lib/web-runtime/web-model-status";
import { readNavigatorGpu } from "../lib/web-runtime/webgpu-check";
import {
	KIOSK_DEMO_ENABLE_TOOLS,
	KIOSK_DEMO_ENVIRONMENT_AWARENESS,
	KIOSK_DEMO_ENVIRONMENT_TERMINAL_INPUT,
	KIOSK_DEMO_THINKING_LEVEL,
	KIOSK_DEMO_TTS_VOICE,
} from "../lib/config-seed";
import { NvaIdleGestureEditor } from "./NvaGestureActions";
import { isKioskDemo } from "../lib/kiosk-demo/flag";
import {
	WEB_LLM_MODEL_IDS,
	WEB_LLM_MODEL_PREF_KEY,
	evictWebLlmModelCache,
	formatWebLlmModelLabel,
	getSafeLocalStorage,
	isWebLlmModelId,
	isWebLlmProfile,
	readWebLlmProfilePreference,
	resolvePreviousWebLlmModel,
	writeCachedWebLlmModel,
	writeWebLlmProfilePreference,
	type WebLlmModelId,
	type WebLlmProfile,
} from "../lib/web-runtime/webllm-model";
import { isWebSpeechAvailable } from "../lib/stt";
import { resolveWebConversationsDir } from "../lib/web-runtime/web-workspace-commands";
import { deriveSettingsSlots } from "../lib/capabilities/slots";
import {
	isRecommendedLocalValue,
	slotRecommendation,
} from "../lib/capabilities/tier-slots";
import {
	resolveActiveTier,
	resolveLocalCapabilities,
} from "../lib/capabilities/vram-tiers";
import {
	activateNaiaLlm,
	configureSpeechProfile,
	reloadAgentSettings,
	sendAppSkillsClear,
	sendAuthUpdateStrict,
	sendCredsUpdate,
	sendNotifyConfig,
} from "../lib/chat-service";
import {
	type AppConfig,
	DEFAULT_GATEWAY_URL,
	DEFAULT_LOCAL_LLM_MODEL,
	DEFAULT_LOCAL_VOICE_HOST,
	DEFAULT_NAIA_LOCAL_URL,
	DEFAULT_OLLAMA_HOST,
	DEFAULT_VLLM_HOST,
	LAB_GATEWAY_URL,
	type LlmRoleConfig,
	NAIA_WEB_BASE_URL,
	type SttProviderId,
	type ThemeId,
	type ThinkingLevel,
	type TtsProviderId,
	clearAllowedTools,
	loadConfig,
	loadConfigWithSecrets,
	removeAllowedTool,
	resolveThinkingLevel,
	saveConfig,
	saveConfigSecure,
} from "../lib/config";
import {
	type AgentFact,
	deleteAgentFact,
	exportMemoryBackup,
	getAllAgentFacts,
	getMemoryPendingCount,
	importMemoryBackup,
} from "../lib/db";
import {
	paymentLinksHiddenNow,
	usePaymentLinksHidden,
} from "../lib/distribution";
import {
	ENVIRONMENT_APP_ID,
	environmentSession,
	noteEnvironmentClear,
} from "../lib/environment-skill";
import { resetGatewaySession } from "../lib/gateway-sessions";
import {
	type Locale,
	type TranslationKey,
	getLocale,
	setLocale,
	t,
} from "../lib/i18n";
import { formatCreditBalance } from "../lib/credits-usage";
import { formatModelPrice } from "../lib/llm/model-label";

import {
	fetchLabBalancePayload,
	isLabBalanceUnauthorized,
	markNaiaKeyUnauthorized,
	onNaiaKeyUnauthorized,
	parseLabCredits,
} from "../lib/lab-balance";
import { diffConfigs, fetchLabConfig, pushConfigToLab } from "../lib/lab-sync";
import {
	type LlmModelMeta,
	type ModelSortMode,
	fetchGatewayModelCatalog,
	fetchNaiaModelMetadata,
	fetchNaiaPricing,
	fetchOllamaModels,
	fetchVllmModels,
	formatModelLabel,
	getDefaultLlmModel,
	getLlmProvider,
	getStaticModelsRecord,
	isApiKeyOptional,
	isOmniModel,
	listLlmProviders,
	shouldHideModelPicker,
	sortModels,
} from "../lib/llm";
import {
	keepsProviderWhenLoggedOut,
	resolveLoggedOutLlm,
} from "../lib/llm/logged-out-default";
import {
	readConfiguredLlmRoles,
	writeConfiguredLlmRole,
} from "../lib/llm/roles";
import {
	type NaiaModelCatalogMetadata,
	WEB_SUPPORTED_LLM_PROVIDER_IDS,
	getNaiaModelDisplayLabel,
	reconcileNaiaModels,
} from "../lib/llm/registry";
import { Logger } from "../lib/logger";
import { naiaWebUrl } from "../lib/naia-instance-urls";
import { OAUTH_CALLBACK_URL } from "../lib/oauth-callback-url";
import {
	type ModelPullError,
	type ModelPullErrorCode,
	type ModelPullProgress,
	type ModelPullSnapshot,
	type ModelPullStartResponse,
	type OllamaRuntimeSnapshot,
	type QwenModelPolicy,
	cancelOllamaModelPull,
	fetchOllamaModelCatalog,
	fetchOllamaModelPullStatus,
	fetchOllamaRuntimeSnapshot,
	isManagedOllamaHost,
	ollamaAdmissionMessageKey,
	ollamaModelPullErrorMessageKey,
	ollamaModelPullStateMessageKey,
	ollamaServerStateMessageKey,
	retryOllamaModelPull,
	startOllamaModelPull,
} from "../lib/ollama-runtime";
import {
	getOllamaThinkingUnsupportedStatus,
	matchesOllamaThinkingUnsupportedStatus,
	subscribeOllamaThinkingUnsupportedStatus,
} from "../lib/ollama-thinking-status";
import { DEFAULT_PERSONA, FORMALITY_LOCALES } from "../lib/persona";
import {
	composePersona,
	readPersonaFields,
	withPersonaFields,
} from "../lib/persona-fields";
import {
	themePatch,
	loadWebThemeBackgroundUrl,
	probeThemeMedia,
	readCharacterLibrary,
	readCharacterThemes,
	resolveWebThemeBackground,
	resolveCardRole,
	type CharacterTheme,
} from "../lib/character-theme";
import {
	resolveNvaDisplayEntries,
	resolveNvaDisplayLabel,
	type NvaManifestDisplayMeta,
} from "../lib/nva-display";
import {
	CARD_VOICE_KEY,
	applyCardToConfig,
	backupPersonaForDisable,
	buildCardVoiceBinding,
	diffUiPreferencesDelta,
	markUserSelectedVoiceDelta,
	readUserPersona,
	releaseCardFromConfig,
	releaseCardUiPreferencesDelta,
	resolveReleaseCardVoiceClear,
	syncEffectivePersona,
	personaLooksCardDerived,
	restorePersonaAfterEnable,
	withoutPersonaOverwrite,
} from "../lib/effective-persona";
import { CharacterThemeSettings } from "./CharacterThemeSettings";
import {
	type IntentCommitOptions,
	buildSelectionTargetKeys,
	claimStudioHandoffSeq,
	commitUserSelectionIntent,
	recordUserSelectionIntentSync,
} from "../lib/web-runtime/studio-handoff-intent";
import {
	type ProactiveSpeechSettings,
	toSpeechProfileCommandInput,
} from "../lib/proactive-speech-settings";
import {
	deleteSecretKeyAtPath,
	getSecureStorePath,
	saveSecretKeyAtPath,
} from "../lib/secure-store";
import {
	type GateMode,
	SLOT_GROUPS,
	type SlotId,
	applyNaiaSlotDefaults,
	hasSmallModelSetting,
	deriveGate,
	effectiveMainRole,
	effectiveTtsProvider,
	readSlots,
} from "../lib/slots/model";
import { listSttProviders } from "../lib/stt/registry";
import {
	getTtsProviderMeta,
	browserVoicesToTtsVoiceMetas,
	groupTtsVoicesForLocale,
	listTtsProviderMetas,
} from "../lib/tts/registry";
import {
	DEFAULT_PULIP_VOICE,
	type PulipStatus,
	getPulipStatus,
	isPulipRuntimeSupported,
	isPulipVoiceSelector,
	probeCachedPulipBuiltinCapabilities,
	shouldUsePulipForBrowserTts,
	subscribePulipStatus,
} from "../lib/tts/pulip-tts";
import {
	cancelPulipPreviewLipSync,
	speakPulipPreviewWithLipSync,
} from "../lib/tts/pulip-preview-lipsync";
import {
	CUSTOM_BROWSER_VOICE_EMOTION_PRESETS,
	DEFAULT_CUSTOM_BROWSER_VOICE_EMOTIONS,
	type CustomBrowserVoiceEmotionPresetId,
	CustomBrowserVoiceError,
	type CustomBrowserVoiceMetadata,
	type CustomBrowserVoiceStorageKind,
	deleteCustomBrowserVoiceModel,
	formatCustomBrowserVoiceId,
	formatCustomVoiceSize,
	getCustomBrowserVoiceSpeakerName,
	getCustomBrowserVoiceStorageKind,
	isCustomBrowserVoiceStorageSupported,
	listCustomBrowserVoiceModels,
	parseCustomBrowserVoiceId,
	uploadCustomBrowserVoiceModel,
} from "../lib/tts/custom-browser-voice-store";
import { resolveEffectiveTtsProvider } from "../lib/tts/resolve-web-tts-provider";
import { synthesizeTts } from "../lib/tts/synthesize";
import type { TtsVoiceMeta } from "../lib/tts/types";
import type { ModelCapability, ProviderId } from "../lib/types";
import {
	UI_FONT_SCALE_IDS,
	type UiFontScaleId,
	applyUiFontScale,
	normalizeUiFontScale,
	scaledFontSize,
} from "../lib/ui-font-scale";
import { type UpdateInfo, checkForUpdate } from "../lib/updater";
import { beginUsageLogin, finishUsageLogin, usage } from "../lib/usage-runtime";
import { voiceHostProfile } from "../lib/voice/host-profile";
import {
	clearLocalVoiceAccessToken,
	localVoiceFacadeUrlFromReady,
} from "../lib/voice/local-runtime";
import { useAppStore } from "../stores/app";
import { appRegistry } from "../lib/app-registry";
import { loadInstalledApps } from "../lib/app-loader";
import {
	CHARCARD_APP_ID,
	getWebCharcardContext,
} from "../lib/charcard-chat-start";
import { useAvatarStore } from "../stores/avatar";
import { useCascadeAvatarStore } from "../stores/cascade-avatar";
import { useChatStore } from "../stores/chat";
import { clearSavedCamera } from "../lib/avatar/camera-actions";
import { AvatarCompanionControls } from "./AvatarCompanionControls";
import { DevicePairingSection } from "./DevicePairingSection";
import { KnowledgeSettingsTab } from "./KnowledgeSettingsTab";
import {
	ProactiveSpeechSettingsSection,
	RadioDjSettingsCard,
} from "./ProactiveSpeechSettingsSection";
import { RefAudioSection } from "./RefAudioSection";
import { WebGpuVoxCpm2SettingsSection } from "./WebGpuVoxCpm2SettingsSection";
import {
	checkWebGpuVoxCpm2Eligibility,
	enforceWebGpuVoiceVramGuard,
	isWebGpuVoxCpm2Enabled,
} from "../lib/tts/webgpu-voxcpm2";
import { useWebModelStatus } from "./WebModelStatusBar";
import {
	WEB_NVA_RETRY_EVENT,
	WEB_SETTINGS_ASSETS_CHANGED_EVENT,
	clearWebUploadedNvaManifestMetaCache,
	listWebUploadedNvaModels,
	readWebUploadedNvaManifestMeta,
} from "../lib/web-runtime/web-nva-archive";
import { subscribeLocalBridgeWebFs } from "../lib/web-runtime/web-fs";
import { WEB_ADK_PATH } from "../lib/web-runtime/web-adk-path";
import { isNotFoundError } from "../lib/web-runtime/web-adk-policy";
import {
	WebSettingsAssetImportError,
	canDeleteWebSettingsAsset,
	getWebBackgroundMediaType,
	importWebSettingsAsset,
	listWebVrmPaths,
	removeWebSettingsAsset,
	resolveWebBackgroundSelection,
	resolveWebNvaSelection,
	webNvaImportErrorInfo,
} from "../lib/web-runtime/web-settings-assets";

const WebVisualAgentSlugSettings = lazy(() => import("./WebVisualAgentSlugSettings"));
import { SmallLlmSection } from "./SmallLlmSection";
import { UsageSettings } from "./UsageConsentGate";

const SkillsTab = lazy(() =>
	import("./SkillsTab").then(({ SkillsTab }) => ({ default: SkillsTab })),
);


function normalizeOllamaModelPullError(
	value: unknown,
	fallbackStage: string,
): ModelPullError {
	const record =
		value && typeof value === "object"
			? (value as Record<string, unknown>)
			: {};
	const code =
		typeof record.code === "string"
			? (record.code as ModelPullErrorCode)
			: "pull_http_failed";
	return {
		code,
		stage: typeof record.stage === "string" ? record.stage : fallbackStage,
		retryable: record.retryable === true,
		...(typeof record.operationId === "string"
			? { operationId: record.operationId }
			: {}),
		...(typeof record.requiredBytes === "number"
			? { requiredBytes: record.requiredBytes }
			: {}),
		...(typeof record.availableBytes === "number"
			? { availableBytes: record.availableBytes }
			: {}),
	};
}

function formatModelBytes(bytes: number): string {
	if (!Number.isFinite(bytes) || bytes < 0) return "";
	const units = ["B", "KiB", "MiB", "GiB"];
	let size = bytes;
	let unit = 0;
	while (size >= 1024 && unit < units.length - 1) {
		size /= 1024;
		unit += 1;
	}
	return `${new Intl.NumberFormat(undefined, { maximumFractionDigits: 1 }).format(size)} ${units[unit]}`;
}

type CodexPreflightStatus =
	| "idle"
	| "checking"
	| "ready"
	| "not-installed"
	| "login-required"
	| "error";

// Browser WebGPU voice (1.5 GB download) stays hidden until its runtime is
// finished; `webgpu-voxcpm2.ts` is kept as is and only gated off here.
const ENABLE_WEBGPU_VOXCPM2_UI: boolean = false;

const CODEX_PREFLIGHT_LABELS: Record<CodexPreflightStatus, TranslationKey> = {
	idle: "settings.codexReadinessIdle",
	checking: "settings.codexReadinessChecking",
	ready: "settings.codexReadinessReady",
	"not-installed": "settings.codexReadinessNotInstalled",
	"login-required": "settings.codexReadinessLoginRequired",
	error: "settings.codexReadinessError",
};

const GROK_PREFLIGHT_LABELS: Record<CodexPreflightStatus, TranslationKey> = {
	idle: "settings.grokReadinessIdle",
	checking: "settings.grokReadinessChecking",
	ready: "settings.grokReadinessReady",
	"not-installed": "settings.grokReadinessNotInstalled",
	"login-required": "settings.grokReadinessLoginRequired",
	error: "settings.grokReadinessError",
};

const CLAUDE_PREFLIGHT_LABELS: Record<CodexPreflightStatus, TranslationKey> = {
	idle: "settings.claudeReadinessIdle",
	checking: "settings.claudeReadinessChecking",
	ready: "settings.claudeReadinessReady",
	"not-installed": "settings.claudeReadinessNotInstalled",
	"login-required": "settings.claudeReadinessLoginRequired",
	error: "settings.claudeReadinessError",
};

type VoxCpm2InstallationStatus = {
	phase: "ready" | "ready-to-start" | "requires-action" | "blocked";
	ready: boolean;
	canStart: boolean;
	summary: string;
	steps: Array<{
		id: string;
		label: string;
		state: "complete" | "waiting" | "blocked";
		action: "install" | "download" | "verify";
		actionAvailable: boolean;
		progressPercent: number;
		retryable: boolean;
		failure?: { code: string; message: string; retryable: boolean } | null;
	}>;
};

function isVoxCpm2InstallationStatus(
	value: unknown,
): value is VoxCpm2InstallationStatus {
	if (!value || typeof value !== "object") return false;
	const candidate = value as Partial<VoxCpm2InstallationStatus>;
	return (
		typeof candidate.canStart === "boolean" &&
		typeof candidate.ready === "boolean" &&
		typeof candidate.summary === "string" &&
		Array.isArray(candidate.steps)
	);
}

type ModelThinkingConfig = AppConfig & { mainModelThinkingLevels?: Record<string, ThinkingLevel> };
const modelThinkingKey = (provider: string, model: string) => JSON.stringify([provider, model]);

function writeMainModelSelection(config: AppConfig, role: LlmRoleConfig, previous: AppConfig = config): AppConfig {
	const levels = { ...(previous as ModelThinkingConfig).mainModelThinkingLevels };
	const prior = readConfiguredLlmRoles(previous).main;
	if (prior?.provider && prior.model) {
		const level = prior.thinkingLevel ?? previous.thinkingLevel;
		if (level) levels[modelThinkingKey(prior.provider, prior.model)] = level;
	}
	const key = role.provider && role.model ? modelThinkingKey(role.provider, role.model) : "";
	const storedOrPrior = (key && levels[key]) || (prior?.provider === role.provider && prior?.model === role.model ? prior?.thinkingLevel : undefined);
	// 웹 모드 nextain 선택: 저장된 개별 override가 없으면 모델별 기본 추론 강도 적용.
	const webDefault = role.provider === "nextain" && role.model && usesWebAgentCore() && !isKioskDemo() ? defaultThinkingLevel(role.model) : undefined;
	const level = storedOrPrior ?? webDefault;
	const selection = { ...role };
	delete selection.thinkingLevel;
	const updated = writeConfiguredLlmRole(config, "main", { ...selection, ...(level ? { thinkingLevel: level } : {}) });
	return { ...updated, mainModelThinkingLevels: levels, thinkingLevel: level || "off", enableThinking: Boolean(level && level !== "off") } as ModelThinkingConfig;
}

function buildNaiaLoginConfig(
	current: AppConfig | null,
	nextNaiaKey: string,
	nextNaiaUserId: string,
	models?: readonly LlmModelMeta[],
): AppConfig {
	const main = current ? effectiveMainRole(current) : undefined;
	const hasMain = Boolean(main?.provider && main.model);
	const base: AppConfig = current ?? {
		provider: "nextain",
		model: "",
		apiKey: "",
		locale: getLocale(),
	};
	const withNaiaKey: AppConfig = {
		...base,
		provider: hasMain ? main!.provider as ProviderId : "nextain",
		model: hasMain ? main!.model! : "",
		apiKey: base.apiKey ?? "",
		naiaKey: nextNaiaKey,
		naiaUserId: nextNaiaUserId || undefined,
		voice: base.voice ?? getDefaultVoiceForAvatar(base.vrmModel),
	};
	return applyNaiaSlotDefaults(withNaiaKey, models);
}
/** 배경 미디어 종류 판정은 단일 계약(getWebBackgroundMediaType)을 쓴다. */
const getBackgroundMediaType = getWebBackgroundMediaType;

// Fallback voice lists for Edge TTS
const ALL_EDGE_VOICES: string[] = [
	// 한국어
	"ko-KR-SunHiNeural",
	"ko-KR-InJoonNeural",
	"ko-KR-HyunsuMultilingualNeural",
	// English
	"en-US-AvaNeural",
	"en-US-AndrewNeural",
	"en-US-EmmaNeural",
	"en-US-BrianNeural",
	"en-US-AriaNeural",
	"en-US-AnaNeural",
	"en-US-ChristopherNeural",
	"en-US-EricNeural",
	"en-US-GuyNeural",
	"en-US-JennyNeural",
	"en-US-MichelleNeural",
	"en-US-RogerNeural",
	"en-US-SteffanNeural",
	"en-US-AndrewMultilingualNeural",
	"en-US-AvaMultilingualNeural",
	"en-US-BrianMultilingualNeural",
	"en-US-EmmaMultilingualNeural",
	"en-GB-LibbyNeural",
	"en-GB-SoniaNeural",
	"en-GB-RyanNeural",
	"en-GB-ThomasNeural",
	"en-GB-MaisieNeural",
	"en-AU-NatashaNeural",
	"en-AU-WilliamMultilingualNeural",
	// 日本語
	"ja-JP-NanamiNeural",
	"ja-JP-KeitaNeural",
	// 中文
	"zh-CN-XiaoxiaoNeural",
	"zh-CN-XiaoyiNeural",
	"zh-CN-YunjianNeural",
	"zh-CN-YunxiNeural",
	"zh-CN-YunxiaNeural",
	"zh-CN-YunyangNeural",
	"zh-TW-HsiaoChenNeural",
	"zh-TW-HsiaoYuNeural",
	"zh-TW-YunJheNeural",
	// Français
	"fr-FR-DeniseNeural",
	"fr-FR-HenriNeural",
	"fr-FR-EloiseNeural",
	"fr-FR-VivienneMultilingualNeural",
	"fr-FR-RemyMultilingualNeural",
	// Deutsch
	"de-DE-KatjaNeural",
	"de-DE-ConradNeural",
	"de-DE-AmalaNeural",
	"de-DE-KillianNeural",
	"de-DE-SeraphinaMultilingualNeural",
	"de-DE-FlorianMultilingualNeural",
	// Русский
	"ru-RU-SvetlanaNeural",
	"ru-RU-DmitryNeural",
	// Español
	"es-ES-ElviraNeural",
	"es-ES-AlvaroNeural",
	"es-ES-XimenaNeural",
	"es-MX-DaliaNeural",
	"es-MX-JorgeNeural",
	// العربية
	"ar-SA-ZariyahNeural",
	"ar-SA-HamedNeural",
	"ar-EG-SalmaNeural",
	"ar-EG-ShakirNeural",
	// हिन्दी
	"hi-IN-SwaraNeural",
	"hi-IN-MadhurNeural",
	// বাংলা
	"bn-BD-NabanitaNeural",
	"bn-BD-PradeepNeural",
	"bn-IN-TanishaaNeural",
	"bn-IN-BashkarNeural",
	// Português
	"pt-BR-FranciscaNeural",
	"pt-BR-AntonioNeural",
	"pt-BR-ThalitaMultilingualNeural",
	"pt-PT-RaquelNeural",
	"pt-PT-DuarteNeural",
	// Bahasa Indonesia
	"id-ID-GadisNeural",
	"id-ID-ArdiNeural",
	// Tiếng Việt
	"vi-VN-HoaiMyNeural",
	"vi-VN-NamMinhNeural",
];

/** Filter Edge voices by locale; multilingual voices always included */
function getEdgeVoicesForLocale(loc: string): string[] {
	const langPrefix = `${loc.slice(0, 2).toLowerCase()}-`;
	return ALL_EDGE_VOICES.filter(
		(v) => v.toLowerCase().startsWith(langPrefix) || v.includes("Multilingual"),
	);
}

const LOCALES: { id: Locale; label: string }[] = [
	{ id: "ko", label: "한국어" },
	{ id: "en", label: "English" },
	{ id: "ja", label: "日本語" },
	{ id: "zh", label: "中文" },
	{ id: "fr", label: "Français" },
	{ id: "de", label: "Deutsch" },
	{ id: "ru", label: "Русский" },
	{ id: "es", label: "Español" },
	{ id: "ar", label: "العربية" },
	{ id: "hi", label: "हिन्दी" },
	{ id: "bn", label: "বাংলা" },
	{ id: "pt", label: "Português" },
	{ id: "id", label: "Bahasa Indonesia" },
	{ id: "vi", label: "Tiếng Việt" },
];

function LocalePicker({
	value,
	onChange,
	disabled = false,
}: {
	value: Locale;
	onChange: (locale: Locale) => void;
	disabled?: boolean;
}) {
	const [open, setOpen] = useState(false);
	const selected = LOCALES.find((locale) => locale.id === value) ?? LOCALES[1];

	return (
		<div
			className="locale-select"
			onBlur={(event) => {
				if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
					setOpen(false);
				}
			}}
			onKeyDown={(event) => {
				if (event.key === "Escape") setOpen(false);
			}}
		>
			<button
				type="button"
				id="locale-select"
				className="locale-select__trigger"
				// 지금 고른 언어를 기계가 읽을 수 있게 남긴다. 네이티브 select 를
				// 커스텀 드롭다운으로 바꾸면서 값이 이름표 안에만 남아, 밖에서는
				// 무엇이 골라져 있는지 알 수 없게 됐다.
				data-value={value}
				disabled={disabled}
				aria-controls="locale-select-options"
				aria-expanded={open}
				data-usage-event="settings-tab.set-open-1.click"
				onClick={() => setOpen((current) => !current)}
			>
				<span>{selected.label}</span>
				<span aria-hidden="true">▾</span>
			</button>
			{open && (
				<div id="locale-select-options" className="locale-select__options">
					{LOCALES.map((locale) => (
						<button
							type="button"
							key={locale.id}
							aria-pressed={locale.id === value}
							disabled={disabled}
							data-usage-event="settings-tab.on-change-2.click"
							onClick={() => {
								onChange(locale.id);
								setOpen(false);
							}}
						>
							{locale.label}
						</button>
					))}
				</div>
			)}
		</div>
	);
}

function getNaiaWebBaseUrl() {
	return NAIA_WEB_BASE_URL;
}

function normalizeLocalPath(path: string): string {
	if (!path.startsWith("file://")) return path;
	try {
		return decodeURIComponent(new URL(path).pathname);
	} catch {
		return path.replace(/^file:\/\//, "");
	}
}

const UI_FONT_SCALE_LABEL_KEYS = {
	small: "settings.fontScaleSmall",
	normal: "settings.fontScaleNormal",
	large: "settings.fontScaleLarge",
	xlarge: "settings.fontScaleXLarge",
} as const satisfies Record<UiFontScaleId, string>;

interface SttModelInfo {
	engine: string;
	modelId: string;
	modelName: string;
	language: string;
	sizeMb: number;
	wer: string;
	downloadUrl: string;
	description: string;
	downloaded: boolean;
	ready: boolean;
}

/**
 * Sanitize USB/audio device label strings.
 * USB device names stored in EUC-KR (common for Korean audio hardware) are misread as UTF-8
 * by Linux/PipeWire, producing mojibake:
 *   - Some byte pairs form valid 2-byte UTF-8 → Latin-1 Supplement chars (ï, ë, é, ñ…)
 *   - Invalid byte pairs → U+FFFD replacement chars (■ boxes)
 * Fix: strip U+007F–U+00FF (Latin-1 Supplement) and U+FFFD entirely, then remove
 * short leftover tokens (≤2 non-CJK chars) that are stray ASCII bytes from Korean sequences.
 * The ASCII prefix ("USB Audio", "Realtek HD"…) survives intact.
 */
function sanitizeDeviceLabel(label: string): string {
	// 1. Strip C0/C1 controls, Latin-1 Supplement (0x7F–0xFF), U+FFFD
	const stripped = [...label]
		.filter((c) => {
			const cp = c.codePointAt(0) ?? 0;
			return !(cp <= 0x1f || (cp >= 0x7f && cp <= 0x00ff) || cp === 0xfffd);
		})
		.join("")
		// 2. Punctuation isolated by stripping → collapse to space
		.replace(/[,.\-_·•]+/g, " ")
		.replace(/\s+/g, " ")
		.trim();
	// 3. Remove short tokens (≤2 chars) that aren't Korean/CJK — EUC-KR byte remnants
	const result = stripped
		.split(" ")
		.filter(
			(tok) =>
				tok.length >= 3 ||
				/[\uAC00-\uD7A3\u4E00-\u9FFF\uFF00-\uFFEF]/.test(tok),
		)
		.join(" ")
		.trim();
	return result || label.trim();
}

/** Custom dropdown for audio device selection.
 * Replaces native <select> to avoid WebKitGTK native popup ignoring CSS font-family (Korean garbling). */
function DeviceSelect({
	value,
	options,
	onChange,
	placeholder = t("settings.defaultDevice"),
}: {
	value: string;
	options: { value: string; label: string }[];
	onChange: (value: string) => void;
	placeholder?: string;
}) {
	const [open, setOpen] = useState(false);
	const ref = useRef<HTMLDivElement>(null);

	useEffect(() => {
		if (!open) return;
		const handler = (e: MouseEvent) => {
			if (!ref.current?.contains(e.target as Node)) setOpen(false);
		};
		window.addEventListener("mousedown", handler);
		return () => window.removeEventListener("mousedown", handler);
	}, [open]);

	const selected = options.find((o) => o.value === value);
	const label = selected?.label ?? placeholder;

	return (
		<div ref={ref} className="device-select">
			<button data-track-id="web.settings-tab.open-picker" type="button" aria-expanded={open}
				className="device-select-trigger"
				data-usage-event="settings-tab.set-open-3.click"
				onClick={() => setOpen((v) => !v)}
			>
				<span>{label}</span>
				<svg width="12" height="12" viewBox="0 0 12 12" aria-hidden="true">
					<path fill="currentColor" d="M2 4l4 4 4-4" />
				</svg>
			</button>
			{open && (
				<div className="device-select-dropdown">
					<button data-track-id="web.settings-tab.select-option" type="button"
						className={`device-select-option${!value ? " selected" : ""}`}
						data-usage-event="settings-tab.on-change-4.click"
						onClick={() => {
							onChange("");
							setOpen(false);
						}}
					>
						{placeholder}
					</button>
					{options.map((o) => (
						<button data-track-id="web.settings-tab.reset-option" type="button"
							key={o.value}
							className={`device-select-option${o.value === value ? " selected" : ""}`}
							data-usage-event="settings-tab.on-change-5.click"
							onClick={() => {
								onChange(o.value);
								setOpen(false);
							}}
						>
							{o.label}
						</button>
					))}
				</div>
			)}
		</div>
	);
}

/** Localized provider price tag; the Naia credit tag follows the UI language. */
function ttsPricingLabel(p: { id: string; pricing?: string }): string {
	if (p.id !== "nextain") return p.pricing ?? "";
	return usesWebAgentCore() ? "Naia Cr" : t("tts.pricingNaiaCredits");
}

async function openNvaAvatarCreator(): Promise<void> {
	if (isWebMode() && !isKioskDemo() && !isWebAuthenticated()) {
		openWebLoginPrompt("studio");
		return;
	}
	if (usesWebAgentCore() && !isKioskDemo()) {
		openShellStudioCreator();
		return;
	}
	const url = naiaWebUrl(`${getLocale()}/studio/nva/create`, NAIA_WEB_BASE_URL);
	Logger.debug("SettingsTab", "Opening NVA avatar creator", { url });
	if (isWebMode()) {
		if (typeof window !== "undefined" && typeof window.open === "function") {
			window.open(url, "_blank", "noopener,noreferrer");
		}
		return;
	}
	try {
		await openUrl(url);
	} catch (error) {
		Logger.warn("SettingsTab", "Failed to open NVA avatar creator", {
			error: String(error),
		});
	}
}

export function getWebSettingsTtsProviderOptions(_params: {
	bridgePaired: boolean;
	currentProvider?: TtsProviderId;
}): TtsProviderId[] {
	return ["pulip", "browser", "nextain"];
}

export function resolveSettingsTabTtsProvider(params: {
	configured?: TtsProviderId;
	webAgentCore: boolean;
	kioskDemo: boolean;
	fallback?: TtsProviderId;
}): TtsProviderId {
	if (params.kioskDemo) {
		if (params.configured === "pulip" || params.configured === "browser") {
			return params.configured;
		}
		return "nextain";
	}
	if (
		params.configured === "naia-local-voice" ||
		params.configured === "naia-local-bridge"
	) {
		return "pulip";
	}
	if (params.webAgentCore) {
		if (
			params.configured === "pulip" ||
			params.configured === "browser" ||
			params.configured === "nextain"
		) {
			return params.configured;
		}
		return "pulip";
	}
	const normalizedFallback =
		params.fallback === "naia-local-voice" ||
		params.fallback === "naia-local-bridge"
			? "pulip"
			: params.fallback;
	return params.configured ?? normalizedFallback ?? "edge";
}

type PersonaSaveOverrides = {
	agentName?: string;
	userName?: string;
	honorific?: string;
	speechStyle?: string;
	persona?: string;
	personality?: string;
	tone?: string;
	rules?: string;
	greeting?: string;
	personaDisabled?: boolean;
};

function normalizePersonaFieldsForCompare(
	fields: Record<string, unknown> | undefined | null,
): string {
	if (!fields || typeof fields !== "object") return "";
	const sorted: Record<string, unknown> = {};
	for (const key of Object.keys(fields).sort()) {
		const val = fields[key];
		if (val !== undefined && val !== "") {
			sorted[key] = val;
		}
	}
	return JSON.stringify(sorted);
}

type PersonaSettingsComparable = {
	agentName?: string;
	userName?: string;
	honorific?: string;
	speechStyle?: string;
	persona?: string;
	personaDisabled?: boolean;
	uiPreferences?: {
		b2cUserPersona?: string;
		b2cPersonaFields?: unknown;
	};
};

export function hasPersonaSettingsChanged(
	prev: PersonaSettingsComparable | null | undefined,
	next: PersonaSettingsComparable,
): boolean {
	if ((prev?.agentName ?? "") !== (next.agentName ?? "")) return true;
	if ((prev?.userName ?? "") !== (next.userName ?? "")) return true;
	if ((prev?.honorific ?? "") !== (next.honorific ?? "")) return true;
	if ((prev?.speechStyle ?? "") !== (next.speechStyle ?? "")) return true;
	if ((prev?.persona ?? "") !== (next.persona ?? "")) return true;
	if (Boolean(prev?.personaDisabled) !== Boolean(next.personaDisabled)) return true;
	if (
		(prev?.uiPreferences?.b2cUserPersona ?? "") !==
		(next.uiPreferences?.b2cUserPersona ?? "")
	) {
		return true;
	}
	if (
		normalizePersonaFieldsForCompare(
			prev?.uiPreferences?.b2cPersonaFields as Record<string, unknown> | undefined,
		) !==
		normalizePersonaFieldsForCompare(
			next.uiPreferences?.b2cPersonaFields as Record<string, unknown> | undefined,
		)
	) {
		return true;
	}
	return false;
}

export function SettingsTab() {
	const localeHydrating = useSyncExternalStore(
		subscribeNaiaConfigHydration,
		isNaiaConfigHydrationPending,
		() => false,
	);
	const paymentLinksHidden = usePaymentLinksHidden();
	const requestedSettingsTab = useAppStore((s) => s.requestedSettingsTab);
	const setRequestedSettingsTab = useAppStore((s) => s.setRequestedSettingsTab);
	const webPreferences = usesWebAgentCore() && !isKioskDemo();
	type SettingsTabId =
		| "overview" | "display" | "storage" | "local" | "hearing" | "vision"
		| "profile"
		| "brain"
		| "voice"
		| "avatar"
		| "persona"
		| "memory"
		| "knowledge"
		| "skills"
		| "general";
	const [activeSettingsTab, setActiveSettingsTab] = useState<SettingsTabId>(
		() => (requestedSettingsTab as SettingsTabId | null) ?? (webPreferences ? "overview" : "profile"),
	);
	const [generalPage, setGeneralPage] = useState<string | null>(null);
	const [settingsList, setSettingsList] = useState(!requestedSettingsTab);
	const [avatarPage, setAvatarPage] = useState<"type" | "position" | "conversation" | "themes" | null>(
		() => requestedSettingsTab === "avatar" ? (useAppStore.getState().requestedSettingsFocus === "nva-manage" ? "type" : "themes") : null,
	);
	const panelRef = useRef<HTMLDivElement>(null);
	const focusPanel = () => requestAnimationFrame(() => {
		const panel = panelRef.current;
		if (!panel) return;
		panel.scrollTop = 0;
		if (panel.offsetWidth) panel.focus({ preventScroll: true });
	});
	function chooseCategory(id: SettingsTabId) {
		setSettingsList(false);
		setGeneralPage(null);
		setAvatarPage(null);
		setActiveSettingsTab(id);
		focusPanel();
	}
	useEffect(() => {
		if (!requestedSettingsTab) return;
		setSettingsList(false);
		setGeneralPage(null);
		setAvatarPage(requestedSettingsTab === "avatar" ? (useAppStore.getState().requestedSettingsFocus === "nva-manage" ? "type" : "themes") : null);
		setActiveSettingsTab(requestedSettingsTab as SettingsTabId);
		setRequestedSettingsTab(null);
	}, [requestedSettingsTab, setRequestedSettingsTab]);
	useEffect(() => {
		usage.record("settings.tab.open", activeSettingsTab);
	}, [activeSettingsTab]);
	// 통합 "AI 모델" 탭의 backend 축(main/small/embedding 공통): naia 계정 / 외부 API / 로컬(embedding=임베드).
	// 기존 provider·memoryLlm·memoryEmbedding state 에서 파생 표시 + 변경 시 해당 state 갱신(재사용, 중복 state 없음).
	const [agentHealthStatus, setAgentHealthStatus] = useState<
		"idle" | "checking" | "healthy" | "unhealthy"
	>("idle");
	const [agentHealthCheckedAt, setAgentHealthCheckedAt] = useState<Date | null>(
		null,
	);
	const [codexPreflightStatus, setCodexPreflightStatus] =
		useState<CodexPreflightStatus>("idle");
	const [grokPreflightStatus, setGrokPreflightStatus] =
		useState<CodexPreflightStatus>("idle");
	const [claudePreflightStatus, setClaudePreflightStatus] =
		useState<CodexPreflightStatus>("idle");
	const existing = loadConfig();
	const displaySmallRole = (config: AppConfig): LlmRoleConfig => {
		const roles = readConfiguredLlmRoles(config);
		const role = roles.sub?.inherit === "memory" ? roles.memory : roles.sub;
		if (
			usesWebAgentCore() &&
			role?.provider &&
			!WEB_SUPPORTED_LLM_PROVIDER_IDS.some((id) => id === role.provider)
		) {
			Logger.debug("SettingsTab", "Using main model in web picker", { provider: role.provider });
			return { inherit: "main" };
		}
		return role ?? { inherit: "main" };
	};
	const catalogModels = useRef<readonly LlmModelMeta[] | undefined>(undefined);
	const naiaMetadataRef = useRef<Map<string, NaiaModelCatalogMetadata> | null>(
		null,
	);
	const lastSyncedWorkspace = useRef(getAdkPath());
	const [smallRole, setSmallRole] = useState<LlmRoleConfig>(() => existing ? displaySmallRole(existing) : { inherit: "main" });
	const [smallSortMode, setSmallSortMode] = useState<ModelSortMode>("recommended");
	function applyCatalogSmallDefault(config: AppConfig): AppConfig {
		if (catalogModels.current === undefined) return config;
		let updated = config;
		if ((!config.provider || config.provider === "nextain") && config.llmRoles?.main?.provider !== "" && !config.model && !config.llmRoles?.main?.model) {
			const withDefaults = applyNaiaSlotDefaults(config, catalogModels.current);
			if (withDefaults.llmRoles?.main?.model) {
				updated = writeConfiguredLlmRole(updated, "main", withDefaults.llmRoles.main);
			}
		}
		if (!hasSmallModelSetting(updated)) {
			updated = writeConfiguredLlmRole(updated, "sub", defaultSmallModel(catalogModels.current));
		}
		if (updated === config) return config;
		saveConfig(updated);
		void writeNaiaConfig(updated as unknown as Record<string, unknown>);
		return updated;
	}
	const setAvatarModelPath = useAvatarStore((s) => s.setModelPath);
	const setAvatarBackgroundImage = useAvatarStore((s) => s.setBackgroundImage);
	const setBackgroundVideoUrl = useAvatarStore((s) => s.setBackgroundVideoUrl);
	const setBackgroundMediaType = useAvatarStore(
		(s) => s.setBackgroundMediaType,
	);
	const pushModal = useAppStore((s) => s.pushModal);
	const popModal = useAppStore((s) => s.popModal);
	// 설정 화면이 실제로 열렸는지 — {t("settings.audioDeviceSection")} enumerate(navigator.mediaDevices)를 *기동 시*(SettingsTab 은
	// keepAlive 로 항상 마운트)가 아니라 사용자가 설정을 열 때만 실행하기 위함. getUserMedia/enumerateDevices 는
	// WebKitGTK + 일부 {t("settings.audioDeviceSection")}(USB Audio IEC958)에서 GstIntRange 버그로 web process 를 ~90초 동기 stall
	// 시켜 *전체 기동을 90초 막는다*(2026-06-13 실측·격리 확정). 설정 미개방 시 미디어 미접촉 = 기동 즉시.
	const isSettingsActive = useAppStore((s) => s.activeApp === "settings");
	const storeTtsEnabled = useAppStore((s) => s.ttsEnabled);
	const setStoreTtsEnabled = useAppStore((s) => s.setTtsEnabled);
	const [savedVrmModel, setSavedVrmModel] = useState(
		normalizeLocalPath(existing?.vrmModel ?? DEFAULT_AVATAR_MODEL),
	);
	const initialMainRole = effectiveMainRole(existing ?? ({} as AppConfig));
	const initProvider = (initialMainRole.provider ?? "") as ProviderId;
	const savedModel = initialMainRole.model;
	const [provider, setProvider] = useState<ProviderId>(initProvider);
	const webModelStatus = useWebModelStatus();
	const modelValid =
		savedModel &&
		(initProvider === "ollama" ||
			initProvider === "vllm" ||
			(getLlmProvider(initProvider)?.models.some((m) => m.id === savedModel) ??
				false));
	const [model, setModel] = useState(
		usesWebAgentCore() && initProvider === "webllm" && webModelStatus.model
			? webModelStatus.model
			: modelValid
				? savedModel
				: getDefaultLlmModel(initProvider),
	);
	const [visionProvider, setVisionProvider] = useState<ProviderId | undefined>(
		existing?.visionProvider,
	);
	const [visionModel, setVisionModel] = useState<string>(
		existing?.visionModel ?? "",
	);
	const [webGpuVoxCpm2Enabled, setWebGpuVoxCpm2Enabled] = useState<boolean>(
		() => isWebGpuVoxCpm2Enabled(),
	);
	useEffect(() => {
		if (usesWebAgentCore() && provider === "webllm" && webGpuVoxCpm2Enabled) {
			void enforceWebGpuVoiceVramGuard("webllm").then((disabled) => {
				if (disabled) setWebGpuVoxCpm2Enabled(false);
			});
		}
	}, [provider, webGpuVoxCpm2Enabled]);
	useEffect(() => {
		if (usesWebAgentCore() && provider === "webllm" && webModelStatus.model) {
			setModel(webModelStatus.model);
		}
	}, [provider, webModelStatus.model]);
	// SettingsTab remains mounted while the Shell starts.  The workspace config
	// hydrates asynchronously, so its initial state can otherwise keep showing
	// the bootstrap provider even after the agent has loaded the workspace's
	// actual brain. Keep the editable main-brain controls synchronized with the
	// config SoT; user changes emit the same event and therefore converge on
	// their persisted selection rather than being reverted.
	useEffect(() => {
		const syncMainBrainFromConfig = () => {
			const loaded = loadConfig();
			if (!loaded) return;
			lastSyncedWorkspace.current = getAdkPath();
			const cfg = applyCatalogSmallDefault(loaded);
			setSmallRole(displaySmallRole(cfg));
			setVisionProvider(cfg.visionProvider);
			setVisionModel(cfg.visionModel ?? "");
			const mainRole = effectiveMainRole(cfg);
			if (!mainRole.provider) return;
			const nextProvider = mainRole.provider as ProviderId;
			setProvider(nextProvider);
			if (usesWebAgentCore() && nextProvider === "webllm") {
				const runtimeModel = getWebModelStatus().model;
				setModel(
					runtimeModel ||
						(typeof mainRole.model === "string" && mainRole.model.trim()
							? mainRole.model
							: getDefaultLlmModel(nextProvider)),
				);
				return;
			}
			setModel(
				typeof mainRole.model === "string" && mainRole.model.trim()
					? mainRole.model
					: getDefaultLlmModel(nextProvider),
			);
		};
		window.addEventListener("naia-config-changed", syncMainBrainFromConfig);
		return () =>
			window.removeEventListener(
				"naia-config-changed",
				syncMainBrainFromConfig,
			);
	}, []);
	const [apiKey, setApiKey] = useState(existing?.apiKey ?? "");
	// config.json 은 비밀을 strip(키는 키체인/credentials 매니페스트)하므로 existing.apiKey 는 항상 "".
	// provider 에 저장된 키가 있으면 입력란을 `*****`(저장됨)로 마스킹 표기(값은 안 읽음 — agentKeyExists 는
	// credentials 매니페스트의 존재여부만). 빈 입력으로 저장 시 기존 키 보존(아래 resolvedApiKey 로직).
	const [hasStoredApiKey, setHasStoredApiKey] = useState(false);
	const [locale, setLocaleState] = useState<Locale>(
		existing?.locale ?? getLocale(),
	);
	const [theme, setTheme] = useState<ThemeId>(() => resolveDisplayTheme(existing?.theme));
	const [uiFontScale, setUiFontScale] = useState<UiFontScaleId>(() =>
		normalizeUiFontScale(existing?.uiFontScale),
	);
	const [vrmModel, setVrmModel] = useState(savedVrmModel);
	const [naiaVrms, setNaiaVrms] = useState<string[]>([]);
	const [naiaBgs, setNaiaBgs] = useState<string[]>([]);
	const [naiaNvas, setNaiaNvas] = useState<string[]>([]);
	const [nvaManifestMetaByName, setNvaManifestMetaByName] = useState<
		Record<string, NvaManifestDisplayMeta | null>
	>({});
	const [nvaMetaEpoch, setNvaMetaEpoch] = useState(0);
	const nvaManifestMetaRef = useRef(nvaManifestMetaByName);
	nvaManifestMetaRef.current = nvaManifestMetaByName;
	const [avatarProvider, setAvatarProvider] = useState<
		"vrm" | "naia-video-avatar"
	>(
		existing?.avatarProvider ??
			(usesWebAgentCore() ? "vrm" : "naia-video-avatar"),
	);
	const [nvaModel, setNvaModel] = useState(existing?.nvaModel ?? "");
	const [pendingNvaApply, setPendingNvaApply] = useState(false);
	const [activeBgPath, setActiveBgPath] = useState<string>("");
	const [pendingBgPath, setPendingBgPath] = useState<string | null>(null);
	const [backgroundVideoFilename, setBackgroundVideoFilename] = useState<
		string | undefined
	>(existing?.backgroundVideo);
	const [customVrms] = useState<string[]>(
		(existing?.customVrms ?? []).map(normalizeLocalPath),
	);
	const [customBgs] = useState<string[]>(
		(existing?.customBgs ?? []).map(normalizeLocalPath),
	);
	const [backgroundImage] = useState(
		normalizeLocalPath(existing?.backgroundImage ?? ""),
	);
	const initialResolvedTtsProvider = resolveSettingsTabTtsProvider({
		configured: existing?.ttsProvider,
		webAgentCore: usesWebAgentCore(),
		kioskDemo: isKioskDemo(),
		fallback: effectiveTtsProvider((existing ?? {}) as AppConfig),
	});
	const defaultVoiceForProvider = getDefaultTtsVoiceForAvatar(
		existing?.ttsProvider ?? (usesWebAgentCore() ? "pulip" : "edge"),
		existing?.vrmModel,
	);
	const [ttsVoice, setTtsVoice] = useState(
		isKioskDemo()
			? existing?.ttsProvider === "pulip"
				? (existing?.ttsVoice || DEFAULT_PULIP_VOICE)
				: existing?.ttsProvider === "browser"
					? (existing?.ttsVoice ?? "")
					: KIOSK_DEMO_TTS_VOICE
			: existing?.ttsVoice ??
				(initialResolvedTtsProvider === "pulip"
					? DEFAULT_PULIP_VOICE
					: usesWebAgentCore()
						? ""
						: defaultVoiceForProvider),
	);
	// 웹판 Naia Cloud 기본 목소리: 키오스크는 지나, 일반 웹판은 드래곤 HD 첫 목소리(온보딩과 같음).
	const webCloudVoice = isKioskDemo()
		? KIOSK_DEMO_TTS_VOICE
		: (getTtsProviderMeta("nextain")?.voices?.[0]?.id ?? "");
	// 기본값은 `effectiveTtsProvider` 한 곳에서 정한다 — 프로파일 카드도 같은 함수를
	// 읽는다. 여기에만 두면 카드가 "미설정" 이라 적는 동안 이 드롭다운은 Edge 를
	// 보여 준다(#575). 웹판은 브라우저 내장 합성("browser")과 Naia Cloud TTS("nextain")
	// 둘 중 하나다. 키오스크 시연판은 nextain, 일반 웹판은 browser 가 기본이다.
	const [ttsProvider, setTtsProvider] = useState<TtsProviderId>(() =>
		resolveSettingsTabTtsProvider({
			configured: existing?.ttsProvider,
			webAgentCore: usesWebAgentCore(),
			kioskDemo: isKioskDemo(),
			fallback: effectiveTtsProvider((existing ?? {}) as AppConfig),
		}),
	);
	const [bridgePaired, setBridgePaired] = useState<boolean>(() =>
		Boolean(getLocalBridgeToken()),
	);
	useEffect(() => {
		const refreshBridgeState = () => {
			setBridgePaired(Boolean(getLocalBridgeToken()));
		};
		const unsubCleared = onLocalBridgeTokenCleared(refreshBridgeState);
		const unsubSet = onLocalBridgeTokenSet(refreshBridgeState);
		window.addEventListener("naia-config-changed", refreshBridgeState);
		window.addEventListener("storage", refreshBridgeState);
		return () => {
			unsubCleared();
			unsubSet();
			window.removeEventListener("naia-config-changed", refreshBridgeState);
			window.removeEventListener("storage", refreshBridgeState);
		};
	}, []);
	useEffect(() => {
		setBridgePaired(Boolean(getLocalBridgeToken()));
	}, [activeSettingsTab]);
	const [sttProvider, setSttProvider] = useState<SttProviderId>(
		existing?.sttProvider ?? (usesWebAgentCore() ? "web-speech" : ""),
	);
	const [browserSpeechVoices, setBrowserSpeechVoices] = useState<
		SpeechSynthesisVoice[]
	>([]);
	const [pulipStatus, setPulipStatus] = useState<PulipStatus>(() =>
		getPulipStatus(),
	);
	useEffect(() => {
		setPulipStatus(getPulipStatus());
		return subscribePulipStatus(setPulipStatus);
	}, []);
	useEffect(() => {
		if (
			!isSettingsActive ||
			activeSettingsTab !== "voice" ||
			ttsProvider !== "pulip" ||
			parseCustomBrowserVoiceId(ttsVoice)
		) {
			return;
		}
		void probeCachedPulipBuiltinCapabilities();
	}, [isSettingsActive, activeSettingsTab, ttsProvider, ttsVoice]);
	const [customBrowserVoices, setCustomBrowserVoices] = useState<
		CustomBrowserVoiceMetadata[]
	>([]);
	const [customVoiceStorageKind, setCustomVoiceStorageKind] =
		useState<CustomBrowserVoiceStorageKind>(() =>
			getCustomBrowserVoiceStorageKind(),
		);
	const [customVoiceBusy, setCustomVoiceBusy] = useState(false);
	const [customVoiceNotice, setCustomVoiceNotice] = useState("");
	const [customVoiceError, setCustomVoiceError] = useState("");
	const [customVoiceSpeakers, setCustomVoiceSpeakers] = useState<
		Record<string, number>
	>({});
	const [customVoiceEmotionPreset, setCustomVoiceEmotionPreset] =
		useState<CustomBrowserVoiceEmotionPresetId>("neutral");
	const [builtinPulipEmotionPreset, setBuiltinPulipEmotionPreset] =
		useState<CustomBrowserVoiceEmotionPresetId>("neutral");
	const [customVoicePreviewingId, setCustomVoicePreviewingId] = useState<
		string | null
	>(null);
	const customVoiceInputRef = useRef<HTMLInputElement | null>(null);

	function resolveSupportedCustomVoiceEmotionPreset(
		model: CustomBrowserVoiceMetadata | undefined,
		presetId: CustomBrowserVoiceEmotionPresetId,
	): CustomBrowserVoiceEmotionPresetId {
		const allIds: readonly CustomBrowserVoiceEmotionPresetId[] = [
			"neutral",
			"joy",
			"anger",
			"sadness",
			"fear",
		];
		const supported =
			model?.emotions && model.emotions.length > 0
				? allIds.filter((id) => model.emotions?.includes(id))
				: allIds;
		const allowed = supported.length > 0 ? supported : allIds;
		return allowed.includes(presetId) ? presetId : allowed[0];
	}

	const refreshCustomBrowserVoices = useCallback(async () => {
		setCustomVoiceStorageKind(getCustomBrowserVoiceStorageKind());
		try {
			const models = await listCustomBrowserVoiceModels();
			setCustomBrowserVoices(models);
		} catch (err) {
			Logger.warn("SettingsTab", "Failed to list custom browser voice models", {
				error: err instanceof Error ? err.message : String(err),
			});
		}
	}, []);

	useEffect(() => {
		void refreshCustomBrowserVoices();
		const onAssetsChanged = () => {
			void refreshCustomBrowserVoices();
		};
		window.addEventListener(WEB_SETTINGS_ASSETS_CHANGED_EVENT, onAssetsChanged);
		const unsubBridgeFs = subscribeLocalBridgeWebFs(() => {
			void refreshCustomBrowserVoices();
		});
		return () => {
			window.removeEventListener(
				WEB_SETTINGS_ASSETS_CHANGED_EVENT,
				onAssetsChanged,
			);
			unsubBridgeFs();
		};
	}, [refreshCustomBrowserVoices]);

	useEffect(() => {
		const parsedActive = parseCustomBrowserVoiceId(ttsVoice);
		const activeModel = parsedActive
			? customBrowserVoices.find((m) => m.id === parsedActive.modelId)
			: undefined;
		if (!activeModel?.supportsEmotion) return;
		const clamped = resolveSupportedCustomVoiceEmotionPreset(
			activeModel,
			customVoiceEmotionPreset,
		);
		if (clamped !== customVoiceEmotionPreset) {
			setCustomVoiceEmotionPreset(clamped);
		}
	}, [ttsVoice, customBrowserVoices, customVoiceEmotionPreset]);
	const [webStorageState, setWebStorageState] = useState(() =>
		getWebStoragePersistState(),
	);
	const [webLogRetention, setWebLogRetentionState] =
		useState<WebLogRetentionPolicy>(() => getWebLogRetention());
	const [webLogStats, setWebLogStats] = useState<WebAgentLogsStats>({
		fileCount: 0,
		totalBytes: 0,
		files: [],
		latestFile: null,
	});
	const [webLogBusy, setWebLogBusy] = useState(false);
	const [showWebLogoutBackupModal, setShowWebLogoutBackupModal] =
		useState(false);
	useEffect(() => {
		if (!usesWebAgentCore()) return;
		const unsubStorage = subscribeWebStoragePersistState(() => {
			setWebStorageState(getWebStoragePersistState());
		});
		void requestWebPersistentStorage();
		return () => {
			unsubStorage();
		};
	}, []);
	useEffect(() => {
		if (!usesWebAgentCore() || activeSettingsTab !== "general") return;
		let cancelled = false;
		void getWebAgentLogsStats()
			.then((stats) => {
				if (!cancelled) setWebLogStats(stats);
			})
			.catch(() => {});
		return () => {
			cancelled = true;
		};
	}, [activeSettingsTab]);
	useEffect(() => {
		if (
			!usesWebAgentCore() ||
			typeof window === "undefined" ||
			!("speechSynthesis" in window)
		)
			return;
		const synth = window.speechSynthesis;
		if (!synth || typeof synth.getVoices !== "function") return;
		const refreshVoices = () => {
			try {
				setBrowserSpeechVoices(synth.getVoices() ?? []);
			} catch {
				setBrowserSpeechVoices([]);
			}
		};
		refreshVoices();
		const prevHandler = synth.onvoiceschanged;
		synth.onvoiceschanged = (ev) => {
			refreshVoices();
			if (typeof prevHandler === "function") prevHandler.call(synth, ev);
		};
		return () => {
			if (synth.onvoiceschanged !== prevHandler) {
				synth.onvoiceschanged = prevHandler;
			}
		};
	}, []);
	const [sttModel, setSttModel] = useState(existing?.sttModel ?? "");
	const [sttModels, setSttModels] = useState<SttModelInfo[]>([]);
	const [sttDownloading, setSttDownloading] = useState<string | null>(null);
	const localGpuTier = "off" as const;
	const [detectedVramGb, setDetectedVramGb] = useState<number | null>(null);
	// Mirror App.tsx's syncAvatarConfig: without this, `naia-config-changed`
	// (login/remote hydration, other tabs) leaves this tab's own avatar state
	// stale — main switches to NVA while Settings' detail view stays on VRM.
	useEffect(() => {
		const syncAvatarFromConfig = () => {
			const cfg = loadConfig();
			setAvatarProvider(effectiveAvatarProviderFromConfig(cfg, detectedVramGb));
			setNvaModel(cfg?.nvaModel ?? "");
			if (cfg?.vrmModel !== undefined) {
				const nextVrm = normalizeLocalPath(cfg.vrmModel);
				setVrmModel(nextVrm);
				setSavedVrmModel(nextVrm);
			}
			if (cfg?.backgroundVideo !== undefined) {
				setBackgroundVideoFilename(cfg.backgroundVideo);
			}
			if (cfg && usesWebAgentCore() && !isKioskDemo()) {
				const nextProv = resolveSettingsTabTtsProvider({
					configured: cfg.ttsProvider,
					webAgentCore: true,
					kioskDemo: false,
				});
				setTtsProvider(nextProv);
				setTtsVoice(
					cfg.ttsVoice ??
						(nextProv === "pulip" ? DEFAULT_PULIP_VOICE : ""),
				);
			}
		};
		window.addEventListener("naia-config-changed", syncAvatarFromConfig);
		return () =>
			window.removeEventListener("naia-config-changed", syncAvatarFromConfig);
	}, [detectedVramGb]);
	// Detect GPU VRAM once on mount (#2 / FR-VRAM.1); null when unavailable.
	useEffect(() => {
		detectGpuVramGb().then(setDetectedVramGb);
	}, []);
	const [sttDownloadProgress, setSttDownloadProgress] = useState(0);

	const [ttsEnabled, setTtsEnabledState] = useState(
		existing?.ttsEnabled ?? true,
	);
	// One setter owns both surfaces. The previous pair of opposing effects could
	// leave Settings off while the persisted profile and voice runtime were on.
	const setTtsEnabled = useCallback(
		(enabled: boolean) => {
			setTtsEnabledState(enabled);
			setStoreTtsEnabled(enabled);
		},
		[setStoreTtsEnabled],
	);
	// Quick toggle remains an input into the Settings state.
	useEffect(() => {
		setTtsEnabledState(storeTtsEnabled);
	}, [storeTtsEnabled]);
	// provider 별 저장된 apiKey 존재여부 조회 → 입력란 마스킹(루크 #3: 키가 연결돼 있으면 ***** 표기).
	useEffect(() => {
		let cancelled = false;
		agentKeyExists(provider, "apiKey").then((exists) => {
			if (!cancelled) setHasStoredApiKey(exists);
		});
		return () => {
			cancelled = true;
		};
	}, [provider]);
	const initialFields = existing ? readPersonaFields(existing) : undefined;
	// "직접 쓰기(고급)" 칸. 항목을 한 번도 저장하지 않은 옛 사용자는 긴 글이 여기에 그대로 보인다.
	const [persona, setPersona] = useState(
		initialFields
			? initialFields.direct
			: ((existing ? readUserPersona(existing) : undefined) ?? DEFAULT_PERSONA),
	);
	const [personaPersonality, setPersonaPersonality] = useState(
		initialFields?.personality ?? "",
	);
	const [personaTone, setPersonaTone] = useState(initialFields?.tone ?? "");
	const [personaRules, setPersonaRules] = useState(initialFields?.rules ?? "");
	const [personaGreeting, setPersonaGreeting] = useState(
		initialFields?.greeting ?? "",
	);
	const [personaAdvancedOpen, setPersonaAdvancedOpen] = useState(
		!initialFields && persona.trim() !== DEFAULT_PERSONA.trim(),
	);
	// 저장이 화면에 반영됐는지 한 줄로 알린다.
	const [personaSavedAt, setPersonaSavedAt] = useState("");
	const [personaSaveError, setPersonaSaveError] = useState(false);
	const [personaDisabled, setPersonaDisabled] = useState(
		existing?.personaDisabled ?? false,
	);
	const [userName, setUserName] = useState(existing?.userName ?? "");
	const [agentName, setAgentName] = useState(existing?.agentName ?? "");
	const [honorific, setHonorific] = useState(existing?.honorific ?? "");
	const [speechStyle, setSpeechStyle] = useState(
		existing?.speechStyle ?? "casual",
	);
	// Pull authoritative Master Bridge persona on Settings mount / Persona tab open
	// when paired, refreshing React form state if Master has a newer update.
	useEffect(() => {
		if (!getLocalBridgeToken()) return;
		let cancelled = false;
		void pullAndApplyMasterPersonaSettings()
			.then(({ applied, config }) => {
				if (cancelled || !applied || !config) return;
				const syncedFields = readPersonaFields(config);
				setAgentName(config.agentName ?? "");
				setUserName(config.userName ?? "");
				setHonorific(config.honorific ?? "");
				if (config.speechStyle) setSpeechStyle(config.speechStyle);
				setPersonaDisabled(config.personaDisabled === true);
				if (syncedFields) {
					setPersonaPersonality(syncedFields.personality);
					setPersonaTone(syncedFields.tone);
					setPersonaRules(syncedFields.rules);
					setPersonaGreeting(syncedFields.greeting);
					setPersona(syncedFields.direct);
				} else {
					setPersona(readUserPersona(config) ?? config.persona ?? "");
				}
			})
			.catch(() => {});
		return () => {
			cancelled = true;
		};
	}, [activeSettingsTab, bridgePaired]);
	// SP-K: 설정에는 현재 역할 상태와 카드 앱 바로가기를 둔다. 카드 편집
	// 기능은 기존 저장 카드 보기와 카드 앱으로 유지한다(기능 손실 없음).
	// 저장 역할과 호스트 역할 중 하나만 세되, 화면에는 둘 중 켜진 쪽을 보여 준다.
	const requestedSettingsFocus = useAppStore((s) => s.requestedSettingsFocus);
	const setRequestedSettingsFocus = useAppStore(
		(s) => s.setRequestedSettingsFocus,
	);
	const requestedReturnApp = useAppStore((s) => s.requestedReturnApp);
	const setRequestedReturnApp = useAppStore((s) => s.setRequestedReturnApp);
	const hostedCharcard = useAppStore(getWebCharcardContext);
	const savedCardRole =
		activeSettingsTab === "persona"
			? resolveCardRole(loadConfig() ?? existing ?? null, userName, locale)
			: null;
	const hostedCardRole =
		activeSettingsTab === "persona" && hostedCharcard
			? {
					cardId: "hosted-charcard",
					cardName:
						typeof hostedCharcard.data.character === "string" &&
						hostedCharcard.data.character.trim()
							? hostedCharcard.data.character.trim()
							: t("settings.activeRoleNone"),
				}
			: null;
	const activeCardRole = savedCardRole ?? hostedCardRole;

	async function openCharCardApp() {
		if (appRegistry.get(CHARCARD_APP_ID)) {
			useAppStore.getState().setActiveApp(CHARCARD_APP_ID);
			return;
		}
		try {
			await loadInstalledApps();
		} catch (error) {
			Logger.warn("SettingsTab", "could not load installed apps", {
				error: String(error),
			});
		}
		if (appRegistry.get(CHARCARD_APP_ID)) {
			useAppStore.getState().setActiveApp(CHARCARD_APP_ID);
			return;
		}
		Logger.warn("SettingsTab", "character card app is not installed");
	}

	async function releaseActiveCard(intent?: IntentCommitOptions) {
  if (!usesWebAgentCore()) return releaseActiveCardLocked();
  const activeId = loadConfig()?.uiPreferences?.b2cActiveCardId;
  await commitUserSelectionIntent({
   claimedSeq: intent?.claimedSeq,
   targetKeys: intent?.targetKeys ?? buildSelectionTargetKeys({cardId: typeof activeId === "string" ? activeId : undefined}),
   updateActive: true,
  }, () => releaseActiveCardLocked());
 }
 async function releaseActiveCardLocked() {
		const path = getAdkPath() || (usesWebAgentCore() ? "opfs://naia-adk" : null);
		const localCfg = (loadConfig() ?? existing) as AppConfig | null;
		if (!path || !localCfg) {
			const fallbackReleased = releaseCardFromConfig({
				...(localCfg ?? {}),
			} as AppConfig);
			const clearVoice = resolveReleaseCardVoiceClear(localCfg ?? {});
			await persistCharacterSettings({
				persona: fallbackReleased.persona,
				agentName: fallbackReleased.agentName,
				...(clearVoice.clearTtsVoice ? { ttsVoice: undefined } : {}),
				...(clearVoice.clearVoiceRefUrl ? { voiceRefUrl: undefined } : {}),
				uiPreferences: releaseCardUiPreferencesDelta(),
			});
			if (clearVoice.clearTtsVoice) setTtsVoice("");
			setAgentName(fallbackReleased.agentName ?? "");
			setPersona(readUserPersona(fallbackReleased) ?? DEFAULT_PERSONA);
			return;
		}
		if (usesWebAgentCore()) {
			// Inspect fresh on-disk config inside `withWebConfigLock` so a stale
			// release never clears a voice that another tab just explicitly re-selected.
			const outcome = await runConfigMutationUnderLock(
				path,
				async ({ agentConfig, uiConfig }) => {
					const latestLocal = (loadConfig() ?? localCfg) as AppConfig;
					const diskPrefs =
						uiConfig?.uiPreferences &&
						typeof uiConfig.uiPreferences === "object" &&
						!Array.isArray(uiConfig.uiPreferences)
							? (uiConfig.uiPreferences as Record<string, unknown>)
							: undefined;
					const freshPrefs: Record<string, unknown> = {
						...(latestLocal.uiPreferences ?? {}),
						...(diskPrefs ?? {}),
					};
					const freshCfg: AppConfig = {
						...latestLocal,
						...(agentConfig ?? {}),
						...(uiConfig ?? {}),
						uiPreferences: freshPrefs,
					} as AppConfig;
					const voiceClear = resolveReleaseCardVoiceClear(freshCfg);
					const released = releaseCardFromConfig(freshCfg);
					const releaseDelta: Record<string, unknown> =
						releaseCardUiPreferencesDelta();
					const patch: Record<string, unknown> = {
						...released,
						persona: released.persona,
						agentName: released.agentName,
						uiPreferences: releaseDelta,
					};
					if (voiceClear.clearTtsVoice) patch.ttsVoice = undefined;
					else if (freshCfg.ttsVoice !== undefined) patch.ttsVoice = freshCfg.ttsVoice;
					if (voiceClear.clearVoiceRefUrl) patch.voiceRefUrl = undefined;
					else if (freshCfg.voiceRefUrl !== undefined) {
						patch.voiceRefUrl = freshCfg.voiceRefUrl;
					}
					return {
						result: { released, voiceClear, freshCfg },
						patch,
					};
				},
			);
			const currentLocal = (loadConfig() ?? localCfg) as AppConfig;
			const nextLocalPrefs: Record<string, unknown> = {
				...(currentLocal.uiPreferences ?? {}),
			};
			for (const key of Object.keys(releaseCardUiPreferencesDelta())) {
				delete nextLocalPrefs[key];
			}
			const nextLocal: AppConfig = {
				...currentLocal,
				persona: outcome.released.persona,
				agentName: outcome.released.agentName,
				uiPreferences: nextLocalPrefs,
			};
			if (outcome.voiceClear.clearTtsVoice) {
				delete nextLocal.ttsVoice;
			} else if (outcome.freshCfg.ttsVoice !== undefined) {
				nextLocal.ttsVoice = outcome.freshCfg.ttsVoice;
			}
			if (outcome.voiceClear.clearVoiceRefUrl) {
				delete nextLocal.voiceRefUrl;
			} else if (outcome.freshCfg.voiceRefUrl !== undefined) {
				nextLocal.voiceRefUrl = outcome.freshCfg.voiceRefUrl;
			}
			saveConfig(nextLocal);
			if (outcome.voiceClear.clearTtsVoice) setTtsVoice("");
			setAgentName(outcome.released.agentName ?? "");
			setPersona(readUserPersona(outcome.released) ?? DEFAULT_PERSONA);
			return;
		}
		const clearVoice = resolveReleaseCardVoiceClear(localCfg);
		const released = releaseCardFromConfig({ ...localCfg } as AppConfig);
		await persistCharacterSettings({
			persona: released.persona,
			agentName: released.agentName,
			...(clearVoice.clearTtsVoice ? { ttsVoice: undefined } : {}),
			...(clearVoice.clearVoiceRefUrl ? { voiceRefUrl: undefined } : {}),
			uiPreferences: releaseCardUiPreferencesDelta(),
		});
		if (clearVoice.clearTtsVoice) setTtsVoice("");
		setAgentName(released.agentName ?? "");
		setPersona(readUserPersona(released) ?? DEFAULT_PERSONA);
	}

	async function endActiveRoleplay() {
		// 호스트 역할과 저장 역할을 함께 푼다. 한쪽만 풀면 다른 쪽이 남아
		// 이중 역할·오래된 역할 표시가 된다.
		const store = useAppStore.getState();
		if (
			store.activeAppContextOwnerId === CHARCARD_APP_ID &&
			store.activeAppContext?.type === "charcard"
		) {
			store.setActiveAppContext(null);
		}
		await releaseActiveCard();
	}

	function returnToCharCardApp() {
		const target = requestedReturnApp ?? CHARCARD_APP_ID;
		setRequestedReturnApp(null);
		setRequestedSettingsFocus(null);
		useAppStore.getState().setActiveApp(target);
	}

	useEffect(() => {
		// 카드 앱의 '아바타 바꾸기'는 실제 .nva 관리 동작에 초점을 맞춘다.
		if (
			activeSettingsTab !== "avatar" ||
			requestedSettingsFocus !== "nva-manage"
		)
			return;
		const focusUpload = () => {
			const el =
				document.querySelector<HTMLElement>(
					'[data-testid="settings-nva-web-upload"]',
				) ??
				document.querySelector<HTMLElement>(
					'[data-testid="settings-avatar-manage-heading"]',
				) ??
				document.querySelector<HTMLElement>("#avatar-provider");
			el?.focus();
		};
		const timer = window.setTimeout(focusUpload, 60);
		queueMicrotask(focusUpload);
		setRequestedSettingsFocus(null);
		return () => window.clearTimeout(timer);
	}, [
		activeSettingsTab,
		requestedSettingsFocus,
		setRequestedSettingsFocus,
	]);
	const [enableTools, setEnableTools] = useState(
		isKioskDemo() ? KIOSK_DEMO_ENABLE_TOOLS : (existing?.enableTools ?? true),
	);
	// #502 (FR-ENV-ATTENTION.4): 작업 표면 인지는 사용자가 직접 고른다.
	// 설정 파일에만 있고 화면에 없으면 "사용자에게 옵셔널하게"가 아니다.
	const [environmentAwareness, setEnvironmentAwareness] =
		useState<EnvironmentAwareness>(
			isKioskDemo()
				? KIOSK_DEMO_ENVIRONMENT_AWARENESS
				: (existing?.environmentAwareness ?? "auto"),
		);
	const [environmentTerminalInput, setEnvironmentTerminalInput] = useState(
		isKioskDemo()
			? KIOSK_DEMO_ENVIRONMENT_TERMINAL_INPUT
			: existing?.environmentTerminalInput === true,
	);
	const [thinkingLevel, setThinkingLevel] = useState<ThinkingLevel>(() =>
		isKioskDemo() ? KIOSK_DEMO_THINKING_LEVEL : resolveThinkingLevel(existing),
	);
	const workspaceRoot = existing?.workspaceRoot || getAdkPath() || "";
	const [voice, setVoice] = useState(
		existing?.voice ?? getDefaultVoiceForAvatar(existing?.vrmModel),
	);
	const [dynamicModels, setDynamicModels] = useState<
		Record<string, LlmModelMeta[]>
	>(getStaticModelsRecord);

	const [modelSortMode, setModelSortMode] = useState<ModelSortMode>(
		existing?.modelSortMode ?? "recommended",
	);
	const [ollamaHost, setOllamaHost] = useState(
		existing?.ollamaHost ?? DEFAULT_OLLAMA_HOST,
	);
	const [ollamaConnected, setOllamaConnected] = useState(false);
	const [ollamaRuntime, setOllamaRuntime] =
		useState<OllamaRuntimeSnapshot | null>(null);
	const [ollamaModelPolicy, setOllamaModelPolicy] =
		useState<QwenModelPolicy | null>(null);
	const [ollamaModelPolicyError, setOllamaModelPolicyError] = useState(false);
	const [ollamaPullTag, setOllamaPullTag] = useState("");
	const [ollamaPullSnapshot, setOllamaPullSnapshot] =
		useState<ModelPullSnapshot | null>(null);
	const [ollamaPullProgress, setOllamaPullProgress] =
		useState<ModelPullProgress | null>(null);
	const [ollamaPullError, setOllamaPullError] = useState<ModelPullError | null>(
		null,
	);
	const [ollamaPullConfirming, setOllamaPullConfirming] = useState(false);
	const [ollamaPullBusy, setOllamaPullBusy] = useState(false);
	const [ollamaPullCancelBusy, setOllamaPullCancelBusy] = useState(false);
	const ollamaPullActiveRef = useRef<{
		operationId: string;
		tag: string;
	} | null>(null);
	const ollamaPullPendingTagRef = useRef<string | null>(null);
	const ollamaPullQueuedEventsRef = useRef<
		Array<
			| { kind: "state"; payload: ModelPullSnapshot }
			| { kind: "progress"; payload: ModelPullProgress }
		>
	>([]);
	const ollamaPullOriginRef = useRef<{
		operationId: string | null;
		tag: string;
		host: string;
		model: string;
		selectionRevision: number;
	} | null>(null);
	const ollamaPullSelectionRevisionRef = useRef(0);
	const ollamaSelectionRef = useRef({ provider, host: ollamaHost, model });
	ollamaSelectionRef.current = { provider, host: ollamaHost, model };
	const ollamaThinkingUnsupportedStatus = useSyncExternalStore(
		subscribeOllamaThinkingUnsupportedStatus,
		getOllamaThinkingUnsupportedStatus,
		() => null,
	);
	const [ollamaRuntimeBusy, setOllamaRuntimeBusy] = useState(false);
	const ollamaRuntimeRevisionRef = useRef(0);
	const ollamaRuntimeStartPending = [
		"checking_host",
		"installing",
		"reserving",
		"starting",
		"stopping",
	].includes(ollamaRuntime?.serverState ?? "");
	const priorOllamaProviderRef = useRef<ProviderId>(provider);
	const [bridgeBrainSelected, setBridgeBrainSelected] = useState<boolean>(
		() => getWebChatEngine() === "local-bridge",
	);
	const bridgeBrainSelectedRef = useRef(bridgeBrainSelected);
	useEffect(() => {
		bridgeBrainSelectedRef.current = bridgeBrainSelected;
	}, [bridgeBrainSelected]);
	useEffect(() => {
		const syncBridgeSelection = () => {
			if (
				bridgeBrainSelectedRef.current &&
				!getLocalBridgeToken() &&
				getWebChatEngine() !== "local-bridge"
			) {
				return;
			}
			setBridgeBrainSelected(getWebChatEngine() === "local-bridge");
		};
		window.addEventListener("naia-web-chat-engine-changed", syncBridgeSelection);
		window.addEventListener("naia-config-changed", syncBridgeSelection);
		return () => {
			window.removeEventListener(
				"naia-web-chat-engine-changed",
				syncBridgeSelection,
			);
			window.removeEventListener("naia-config-changed", syncBridgeSelection);
		};
	}, []);
	const priorOllamaHostRef = useRef(ollamaHost);
	const [vllmHost, setVllmHost] = useState(
		existing?.vllmHost ?? DEFAULT_VLLM_HOST,
	);
	// Naia Local: ws:// address of the user's own omni-24g container (shown when
	// the `naia-local` model is selected). Reuses the logged-in key — no key input.
	const [naiaLocalUrl, setNaiaLocalUrl] = useState(
		existing?.naiaLocalUrl ?? DEFAULT_NAIA_LOCAL_URL,
	);
	const [vllmConnected, setVllmConnected] = useState(false);
	const [vllmSttHost, setVllmSttHost] = useState(existing?.vllmSttHost ?? "");
	const [vllmTtsHost, setVllmTtsHost] = useState(existing?.vllmTtsHost ?? "");
	// R2.2b: 로컬 cascade(naia-local-voice) lifecycle 토글 상태.
	const [cascadeRunning, setCascadeRunning] = useState(false);
	const [cascadeBusy, setCascadeBusy] = useState(false);
	const [cascadeMsg, setCascadeMsg] = useState("");
	// #453 FR-VOICE.17: live download/install progress for the local voice
	// runtime. Rust emits `voxcpm2_install_progress` during the multi-GB archive
	// download and each install step, so the user sees the download is actually
	// happening (select -> download -> verify -> install -> engine build -> ready)
	// instead of a frozen "Installing..." message.
	const [, setVoxcpm2Progress] = useState<{
		phase: string;
		downloaded?: number;
		total?: number;
		percent?: number;
		label?: string;
		step?: string;
	} | null>(null);
	// #453: a failed local-voice install rolls the provider back to a cloud/edge
	// default, which unmounts the naia-local-voice section — and with it any
	// error shown inside that section. Keep the reason in a provider-independent
	// banner so the user can actually read why it failed (e.g. disk space) and
	// retry, instead of the dialog "just closing".
	const [, setVoxcpm2InstallError] = useState<string | null>(
		null,
	);
	useEffect(() => {
		const unlisten = listen<{
			phase: string;
			downloaded?: number;
			total?: number;
			percent?: number;
			label?: string;
			step?: string;
		}>("voxcpm2_install_progress", (event) => {
			if (event.payload.phase === "failed") {
				setVoxcpm2Progress(null);
				if (event.payload.label)
					setVoxcpm2InstallError(String(event.payload.label));
				return;
			}
			setVoxcpm2Progress(event.payload);
		});
		return () => {
			void unlisten.then((fn) => fn());
		};
	}, []);
	const [voxcpm2Installation, setVoxCpm2Installation] =
		useState<VoxCpm2InstallationStatus | null>(null);
	const voxcpm2InstallationRequestRef = useRef(0);
	const refreshVoxCpm2Installation = useCallback(async () => {
		const generation = ++voxcpm2InstallationRequestRef.current;
		try {
			const status = await invoke<unknown>("voxcpm2_installation_status");
			if (generation !== voxcpm2InstallationRequestRef.current) return null;
			if (!isVoxCpm2InstallationStatus(status)) {
				Logger.warn("Settings", "Malformed cascade installation status", {});
				setVoxCpm2Installation(null);
				return null;
			}
			setVoxCpm2Installation(status);
			return status;
		} catch (error) {
			if (generation !== voxcpm2InstallationRequestRef.current) return null;
			Logger.warn("Settings", "Cascade installation status unavailable", {
				error: String(error),
			});
			return null;
		}
	}, []);
	useEffect(() => {
		invoke<boolean>("voxcpm2_status")
			.then(setCascadeRunning)
			.catch(() => {});
	}, []);
	useEffect(() => {
		void refreshVoxCpm2Installation();
	}, [refreshVoxCpm2Installation]);
	// 슬롯 오버뷰 실시간 상태 — facade /health({ok,tts,avatar,tts_enabled,avatar_enabled})를
	// 폴링해 로컬 음성/아바타 슬롯이 실제로 도는지 표시. 좀비(facade 는 떴으나 tts_enabled=false 로
	// 붙은 상태)를 가시화한다. localFacadeUrl 없으면(로컬 cascade 미가동) 상태 = null.
	const [cascadeHealth, setCascadeHealth] = useState<{
		ok: boolean;
		tts: boolean;
		avatar: boolean;
		tts_enabled: boolean;
		avatar_enabled: boolean;
	} | null>(null);
	const localFacadeUrl = useCascadeAvatarStore((s) => s.localFacadeUrl);
	// NVA(prebaked web player)는 백엔드/façade가 없다 — 실제 상태는 VideoAvatarCanvas가
	// PrebakedAvatarRenderer를 등록했는지로만 판단한다(더는 cascade avatar 헬스체크 없음).
	const nvaRendererActive = useCascadeAvatarStore((s) => !!s.renderer);
	const nvaLoadError = useCascadeAvatarStore((s) => s.nvaLoadError);
	const cascadeProbeUrl =
		localFacadeUrl?.trim() ||
		(ttsProvider === "naia-local-voice" ? vllmTtsHost?.trim() : "") ||
		null;
	useEffect(() => {
		if (!cascadeProbeUrl) {
			setCascadeHealth(null);
			return;
		}
		let alive = true;
		const poll = async () => {
			try {
				const ctrl = new AbortController();
				const to = setTimeout(() => ctrl.abort(), 2500);
				const res = await fetch(
					`${cascadeProbeUrl.replace(/\/$/, "")}/health`,
					{ signal: ctrl.signal },
				);
				clearTimeout(to);
				const h = await res.json();
				// The direct VoxCPM2 runtime has no tts_enabled/avatar fields — its
				// contract is {service:"voxcpm2-tensorrt", ready, capabilities}.
				// Without this mapping the TTS slot read "◌ 대기 중" forever while
				// the engine was fully serving (2026-08-18 실측).
				const normalized =
					h?.service === "voxcpm2-tensorrt"
						? {
								ok: h.ready === true,
								tts: h.ready === true,
								avatar: false,
								tts_enabled: h.ready === true,
								avatar_enabled: false,
							}
						: h;
				if (alive) setCascadeHealth(normalized);
			} catch {
				if (alive) setCascadeHealth(null);
			}
		};
		void poll();
		const iv = setInterval(poll, 4000);
		return () => {
			alive = false;
			clearInterval(iv);
		};
	}, [cascadeProbeUrl]);
	// naia-local-voice 선택 상태에서 Local Voice Host 가 비어있으면 기본값(:8910 로컬 façade —
	// OpenAI 표면 /v1/audio/speech 서빙)으로 채운다. 구 :22600 은 raw /tts 라 이 표면이 없다.
	// biome-ignore lint/correctness/useExhaustiveDependencies: ttsProvider 전환 시에만 보정
	useEffect(() => {
		if (ttsProvider === "naia-local-voice" && !vllmTtsHost) {
			setVllmTtsHost(DEFAULT_LOCAL_VOICE_HOST);
			persistConfig({ vllmTtsHost: DEFAULT_LOCAL_VOICE_HOST });
		}
	}, [ttsProvider]);
	// A loader's CASCADE_READY payload only proves its ports were bound.  Rust
	// checks the facade too; repeat that public check here so an IPC stub or an
	// older loader cannot make the Shell show a false ready state.

	const startCascadeAndConfirm = async (
		expectedLoaderProfile?: string,
	): Promise<{
		ready: string | null;
		message?: string;
	}> => {
		try {
			let installation = await refreshVoxCpm2Installation();
			if (!installation?.canStart) {
				setCascadeMsg(t("voice.hostEngineInstalling"));
				const installed = await invoke<unknown>("install_voxcpm2_runtime", {
					gpuIndex: existing?.localVoiceGpuIndex ?? null,
				});
				if (isVoxCpm2InstallationStatus(installed))
					setVoxCpm2Installation(installed);
				installation = await refreshVoxCpm2Installation();
				if (!installation?.canStart)
					return {
						ready: null,
						message: installation?.summary ?? t("settings.cascadeError"),
					};
			}
			// Do not keep the last install percent (often 40% on Windows) while
			// the runtime is starting or after it has already exited.
			setVoxcpm2Progress(null);
			// CASCADE_READY now exposes only the local voice facade URL.
			// Pre-baked NVA playback remains independent from this voice runtime.
			const ready = await invoke<string>("start_voxcpm2", {
				expectedLoaderProfile,
				// 사람이 고른 카드가 있으면 그것으로 (#537).
				gpuIndex: existing?.localVoiceGpuIndex ?? null,
			});
			const afterStart = await refreshVoxCpm2Installation();
			return afterStart?.ready
				? { ready }
				: {
						ready: null,
						message: afterStart?.summary,
					};
		} catch (error) {
			setVoxcpm2Progress(null);
			throw error;
		}
	};
	const rollbackLocalVoiceSelection = async (
		cfg: AppConfig,
		restoreMigrationNotice: Partial<
			Pick<AppConfig, "localVoiceMigrationNotice">
		> = {},
		normalizeBlockedLocal = false,
	) => {
		const shouldNormalizeBlockedLocal =
			normalizeBlockedLocal && cfg.ttsProvider === "naia-local-voice";
		const fallbackConfig: AppConfig = {
			...cfg,
			localVoiceEnabled: shouldNormalizeBlockedLocal
				? false
				: cfg.localVoiceEnabled,
			ttsEnabled: shouldNormalizeBlockedLocal ? false : cfg.ttsEnabled,
			ttsProvider: shouldNormalizeBlockedLocal
				? usesWebAgentCore()
					? "pulip"
					: "edge"
				: cfg.ttsProvider,
			...restoreMigrationNotice,
		};
		saveConfig(fallbackConfig);
		setTtsProvider(
			fallbackConfig.ttsProvider ?? (usesWebAgentCore() ? "pulip" : "edge"),
		);
		setTtsEnabled(fallbackConfig.ttsEnabled === true);
		setVllmTtsHost(fallbackConfig.vllmTtsHost ?? DEFAULT_LOCAL_VOICE_HOST);
		setCascadeRunning(false);
		useCascadeAvatarStore.getState().setLocalFacadeUrl(null);
		await writeNaiaConfig({
			...fallbackConfig,
			...(naiaKey ? { naiaKey } : {}),
		} as unknown as Record<string, unknown>);
		await writeSlotsManifest(fallbackConfig, detectedVramGb ?? undefined);
	};
	// #507: a local-voice revert must never be silent. Publish the reason on
	// BOTH surfaces — voxcpm2InstallError renders in the voice tab even after
	// the provider rolled back, and the profile voice slot group shows the same
	// message right next to the selector that triggered the attempt.
	const surfaceLocalVoiceRevert = (message: string) => {
		setCascadeMsg(message);
		setVoxcpm2InstallError(message);
	};
	async function recoverRejectedVoxCpm2Credential(): Promise<void> {
		const sourceAdkPath = getAdkPath();
		const sourceSecureStorePath = getSecureStorePath();
		if (!sourceAdkPath) return;
		clearLocalVoiceAccessToken();
		try {
			await invoke("stop_voxcpm2");
		} catch {
			// The rejected child normally exited before readiness.
		}
		if (getAdkPath() !== sourceAdkPath) return;
		setCascadeRunning(false);
		useCascadeAvatarStore.getState().setLocalFacadeUrl(null);
		naiaCredentialEpochRef.current += 1;
		setNaiaKeyState("");
		setSecureNaiaCredentialReady(false);
		setLabBalance(null);
		if (sourceSecureStorePath)
			await deleteSecretKeyAtPath("naiaKey", sourceSecureStorePath);
		if (getAdkPath() !== sourceAdkPath) return;
		const current = loadConfig();
		if (current) {
			const loginRequiredConfig: AppConfig = {
				...current,
				naiaKey: undefined,
				naiaUserId: undefined,
				localVoiceEnabled: false,
				ttsEnabled: false,
			};
			saveConfig(loginRequiredConfig);
			await writeNaiaConfigAtPath(
				loginRequiredConfig as unknown as Record<string, unknown>,
				sourceAdkPath,
			);
			if (getAdkPath() !== sourceAdkPath) return;
			await writeSlotsManifest(loginRequiredConfig, undefined, sourceAdkPath);
			if (getAdkPath() !== sourceAdkPath) return;
		}
		await sendAuthUpdateStrict("", sourceAdkPath);
	}
	const localVoiceTransactionRef = useRef(false);
	useEffect(() => {
		if (localVoiceTransactionRef.current) return;
		if (voxcpm2Installation?.canStart !== false) return;
		const cfg = loadConfig();
		if (!cfg || cfg.ttsProvider !== "naia-local-voice") return;
		const blockedSummary = voxcpm2Installation?.summary?.trim() ?? "";
		void rollbackLocalVoiceSelection(cfg, {}, true)
			.then(() => {
				// #507: this normalization used to be silent — the saved host-voice
				// selection just disappeared into browser voice. Say what happened
				// and why, so the revert is observable instead of mysterious.
				surfaceLocalVoiceRevert(
					`${t("settings.localVoiceBlockedReverted")}${
						blockedSummary ? ` (${blockedSummary})` : ""
					}`,
				);
			})
			.catch((error) => {
				Logger.warn("Settings", "Blocked local voice normalization failed", {
					error: String(error),
				});
			});
	}, [voxcpm2Installation]);
	const ensureLocalVoiceReady = async (
		normalizeFailedLocal = false,
	): Promise<boolean> => {
		Logger.debug("Settings", "ensureLocalVoiceReady:entry", {
			cascadeRunning,
			hasFacade: !!useCascadeAvatarStore.getState().localFacadeUrl,
			transaction: localVoiceTransactionRef.current,
		});
		if (cascadeRunning) {
			const cfg = loadConfig();
			if (!cfg) return false;
			const isLocalHostUrl = /^(https?:\/\/)?(localhost|127\.0\.0\.1)([:/]|$)/i;
			const currentHost = cfg.vllmTtsHost?.trim();
			const ttsHost =
				!currentHost || isLocalHostUrl.test(currentHost)
					? DEFAULT_LOCAL_VOICE_HOST
					: currentHost;
			const voiceConfig = {
				...cfg,
				localVoiceEnabled: true,
				ttsProvider: "naia-local-voice" as const,
				ttsEnabled: true,
				vllmTtsHost: ttsHost,
			};
			saveConfig(voiceConfig);
			setTtsProvider("naia-local-voice");
			setTtsEnabled(true);
			setVllmTtsHost(ttsHost);
			try {
				await writeNaiaConfig({
					...voiceConfig,
					...(naiaKey ? { naiaKey } : {}),
				} as unknown as Record<string, unknown>);
				const manifest = await writeSlotsManifest(
					voiceConfig,
					detectedVramGb ?? undefined,
				);
				if (!manifest)
					throw new Error("Local voice slots manifest write failed");
			} catch (error) {
				Logger.warn(
					"Settings",
					"ensureLocalVoiceReady:running-config-save-failed",
					{
						error: String(error),
					},
				);
				// Restore the in-memory and persisted selection before reporting failure.
				saveConfig(cfg);
				setTtsProvider(
					cfg.ttsProvider ?? (usesWebAgentCore() ? "pulip" : "edge"),
				);
				setTtsEnabled(cfg.ttsEnabled === true);
				setVllmTtsHost(cfg.vllmTtsHost ?? DEFAULT_LOCAL_VOICE_HOST);
				try {
					await writeNaiaConfig({
						...cfg,
						...(naiaKey ? { naiaKey } : {}),
					} as unknown as Record<string, unknown>);
					await writeSlotsManifest(cfg, detectedVramGb ?? undefined);
				} catch (rollbackError) {
					Logger.warn(
						"Settings",
						"ensureLocalVoiceReady:running-config-rollback-failed",
						{ error: String(rollbackError) },
					);
				}
				surfaceLocalVoiceRevert(
					`${t("settings.cascadeError")}: ${String(error)} — ${t(
						"settings.localVoiceSelectionReverted",
					)}`,
				);
				return false;
			}
			// The engine is already running (auto-start / a prior selection), but the
			// webview may never have captured its facade URL + per-launch token — then
			// RefAudioSection, preview, upload and synthesis all 401 (empty palette,
			// no sound, upload error). Re-fetch the ready payload (start_voxcpm2
			// returns the cached ready of the app's own running engine, incl. the
			// token) so the webview is authenticated to the loopback runtime.
			const store = useCascadeAvatarStore.getState();
			if (!store.localFacadeUrl) {
				try {
					const start = await startCascadeAndConfirm(
						(await voiceHostProfile()).profile ?? undefined,
					);
					const url = start.ready
						? localVoiceFacadeUrlFromReady(start.ready)
						: null;
					if (url) store.setLocalFacadeUrl(url);
					Logger.debug("Settings", "ensureLocalVoiceReady:facade-recovered", {
						gotReady: !!start.ready,
						facade: url,
					});
				} catch (error) {
					Logger.warn(
						"Settings",
						"ensureLocalVoiceReady:facade-recovery-failed",
						{ error: String(error) },
					);
				}
			}
			return true;
		}
		if (localVoiceTransactionRef.current) return false;
		localVoiceTransactionRef.current = true;
		setCascadeBusy(true);
		setCascadeMsg("");
		setVoxcpm2InstallError(null);
		// FR-VOICE.13: enabling clears the migration notice via normalization,
		// but only a SUCCESSFUL start is a real recovery — a failed attempt
		// that turns voice back off must not erase the recorded reason.
		let restoreMigrationNotice: Partial<
			Pick<AppConfig, "localVoiceMigrationNotice">
		> = {};
		let originalConfig: AppConfig | null = null;
		try {
			const cfg = loadConfig();
			if (!cfg || detectedVramGb == null || detectedVramGb < 6) {
				setCascadeMsg(t("settings.localVoiceVramRequired"));
				return false;
			}
			if (!naiaKey) {
				setCascadeMsg(t("settings.ttsNaiaRequired"));
				return false;
			}
			originalConfig = cfg;
			// Missing runtime is an installable state. startCascadeAndConfirm owns
			// install -> verify -> start -> health as one selection transaction.
			if (cfg.localVoiceMigrationNotice) {
				restoreMigrationNotice = {
					localVoiceMigrationNotice: cfg.localVoiceMigrationNotice,
				};
			}
			const voiceConfig = {
				...cfg,
				localVoiceEnabled: true,
				ttsProvider: "naia-local-voice" as const,
				ttsEnabled: true,
				vllmTtsHost: DEFAULT_LOCAL_VOICE_HOST,
			};
			saveConfig(voiceConfig);
			setTtsProvider("naia-local-voice");
			setTtsEnabled(true);
			setVllmTtsHost(DEFAULT_LOCAL_VOICE_HOST);
			// Await the complete config -> manifest transaction before native start.
			// A fire-and-forget persistence call can race start_voxcpm2 and leave it
			// observing the prior dormant manifest on an upgraded profile.
			await writeNaiaConfig({
				...voiceConfig,
				...(naiaKey ? { naiaKey } : {}),
			} as unknown as Record<string, unknown>);
			await writeSlotsManifest(voiceConfig, detectedVramGb);
			const start = await startCascadeAndConfirm(
				(await voiceHostProfile()).profile ?? undefined,
			);
			if (!start.ready) {
				await rollbackLocalVoiceSelection(
					cfg,
					restoreMigrationNotice,
					normalizeFailedLocal,
				);
				surfaceLocalVoiceRevert(
					`${start.message ?? t("settings.cascadeError")} — ${t(
						"settings.localVoiceSelectionReverted",
					)}`,
				);
				return false;
			}
			const localUrl = localVoiceFacadeUrlFromReady(start.ready);
			useCascadeAvatarStore.getState().setLocalFacadeUrl(localUrl);
			setCascadeRunning(true);
			setCascadeMsg(t("settings.cascadeStarted"));
			setVoxcpm2InstallError(null);
			return true;
		} catch (e) {
			setVoxcpm2Progress(null);
			const errorCode =
				e instanceof Error ? e.message.trim() : String(e).trim();
			const loginRequired = errorCode === "voxcpm2_naia_member_login_required";
			const entitlementRejected = errorCode === "voxcpm2_entitlement_rejected";
			if (originalConfig) {
				try {
					await rollbackLocalVoiceSelection(
						originalConfig,
						restoreMigrationNotice,
						normalizeFailedLocal,
					);
				} catch (rollbackError) {
					Logger.warn("Settings", "Local voice rollback persistence failed", {
						error: String(rollbackError),
					});
				}
			}
			if (loginRequired) {
				await recoverRejectedVoxCpm2Credential();
				setCascadeMsg(t("settings.ttsNaiaRequired"));
				setVoxcpm2InstallError(t("settings.ttsNaiaRequired"));
			} else {
				surfaceLocalVoiceRevert(
					`${t("settings.cascadeError")}${entitlementRejected ? "" : `: ${String(e)}`} — ${t(
						"settings.localVoiceSelectionReverted",
					)}`,
				);
			}
			return false;
		} finally {
			localVoiceTransactionRef.current = false;
			setCascadeBusy(false);
			setVoxcpm2Progress(null);
		}
	};

	// R5: 티어 capability 로 로컬 슬롯을 스테이징(setState).
	// VoxCPM2 로컬/브릿지 음성은 서비스 퇴역 → 로컬 TTS 슬롯은 무료 PulipTTS("pulip")로 설정.
	const stageLocalSlots = (
		tier: typeof localGpuTier,
	): {
		avatar: "vrm" | "naia-video-avatar";
		nva: string;
		tts: TtsProviderId;
		ttsHost: string;
		mainProvider: ProviderId;
		mainModel: string;
	} => {
		const resolvedTier = resolveActiveTier(tier, detectedVramGb);
		const caps = resolveLocalCapabilities(resolvedTier, undefined);
		const nextAvatar = avatarProvider;
		const nextNva = nvaModel;
		let nextTts = ttsProvider;
		const nextTtsHost = vllmTtsHost;
		let nextMainProvider = provider;
		let nextMainModel = model;
		// 프로파일 = 자동 설정(2026-07-15 루크): llm capability 티어를 고르면 두뇌도 로컬로
		// 자동 전환. 이미 ollama 면 사용자가 고른 모델 보존, 아니면 compact 기본(DNA3.0-4B)으로.
		if (caps.includes("llm") && provider !== "ollama") {
			nextMainProvider = "ollama";
			nextMainModel = DEFAULT_LOCAL_LLM_MODEL;
			setProvider("ollama");
			setModel(DEFAULT_LOCAL_LLM_MODEL);
		}
		// GPU profiles configure compute services only; avatar selection is independent.
		if (caps.includes("tts")) {
			nextTts = "pulip";
			setTtsProvider("pulip");
			setTtsEnabled(true);
		}
		return {
			avatar: nextAvatar,
			nva: nextNva,
			tts: nextTts,
			ttsHost: nextTtsHost,
			mainProvider: nextMainProvider,
			mainModel: nextMainModel,
		};
	};

	const [vllmSttModels, setVllmSttModels] = useState<
		import("../lib/llm/types").LlmModelMeta[]
	>([]);
	const [audioInputDevices, setAudioInputDevices] = useState<MediaDeviceInfo[]>(
		[],
	);
	const [audioOutputDevices, setAudioOutputDevices] = useState<
		MediaDeviceInfo[]
	>([]);
	const [sttInputDeviceId, setSttInputDeviceId] = useState(
		existing?.sttInputDeviceId ?? "",
	);
	const [ttsOutputDeviceId, setTtsOutputDeviceId] = useState(
		existing?.ttsOutputDeviceId ?? "",
	);
	const [micTestActive, setMicTestActive] = useState(false);
	const [micTestLevel, setMicTestLevel] = useState(0);
	const micTestCleanupRef = useRef<(() => void) | null>(null);
	const [gatewayUrl] = useState(existing?.gatewayUrl ?? "");
	const [gatewayToken] = useState(existing?.gatewayToken ?? "");
	const [error, setError] = useState("");
	const webModelSelectionRevision = useRef(0);
	const [saved, setSaved] = useState(false);
	const [isPreviewing, setIsPreviewing] = useState(false);
	const previewAudioRef = useRef<HTMLAudioElement | null>(null);
	const previewRunIdRef = useRef(0);
	const previewActiveRef = useRef(false);
	const previewSpeechSynthesisActiveRef = useRef(false);
	useEffect(() => () => {
		if (previewActiveRef.current) {
			stopVoicePreview();
		}
	}, []);
	const [dynamicTtsVoices, setDynamicTtsVoices] = useState<
		{ id: string; label: string; gender?: string }[]
	>([]);
	const [facts, setFacts] = useState<AgentFact[]>([]);
	const [memoryPending, setMemoryPending] = useState(0);
	const [memoryReadError, setMemoryReadError] = useState(false);

	// Memory adapter settings
	const [memoryAdapter, setMemoryAdapter] = useState<"local" | "qdrant">(
		existing?.memoryAdapter ?? "local",
	);
	const [qdrantUrl, setQdrantUrl] = useState(existing?.qdrantUrl ?? "");
	const [qdrantApiKey, setQdrantApiKey] = useState(
		existing?.qdrantApiKey ?? "",
	);
	const [memoryEmbeddingProvider, setMemoryEmbeddingProvider] = useState<
		"none" | "offline" | "vllm" | "ollama" | "naia"
	>(existing?.memoryEmbeddingProvider ?? "none");
	const [memoryOfflineModel, setMemoryOfflineModel] = useState<
		| "all-MiniLM-L6-v2"
		| "all-mpnet-base-v2"
		| "multilingual-e5-large"
		| "paraphrase-multilingual-MiniLM-L12-v2"
		// 기본값 = 다국어(한국어) e5 — 한국어 우선 정책(2026-07-15 루크 승인 "e5 추가 + 기본값으로").
		// 영어 전용 MiniLM/mpnet 은 한국어 회상 품질이 낮아 기본이 될 수 없다(피커에 [영어 전용] 표기).
	>(existing?.memoryOfflineModel ?? "multilingual-e5-large");
	const [memoryEmbeddingDevice, setMemoryEmbeddingDevice] = useState<
		"cpu" | "gpu" | "auto"
	>(existing?.memoryEmbeddingDevice ?? "cpu");
	const [memoryEmbeddingBaseUrl, setMemoryEmbeddingBaseUrl] = useState(
		existing?.memoryEmbeddingBaseUrl ?? "",
	);
	const [memoryEmbeddingApiKey, setMemoryEmbeddingApiKey] = useState(
		existing?.memoryEmbeddingApiKey ?? "",
	);
	const [memoryEmbeddingModel, setMemoryEmbeddingModel] = useState(
		existing?.memoryEmbeddingModel ?? "",
	);
	const [memoryEmbeddingRevision, setMemoryEmbeddingRevision] = useState(
		existing?.memoryEmbeddingRevision ?? "",
	);
	const [memoryEmbeddingDimensions, setMemoryEmbeddingDimensions] = useState(
		existing?.memoryEmbeddingDimensions ?? 1536,
	);
	const [smallLlmRev, setSmallLlmRev] = useState(0);
	// 보조·전문가·기억 LLM 역할 편집기 제거 (에픽 #589 할 일 2·3, #598): 나이아 로그인은
	// 모델 하나만 알고, 두뇌 화면에는 역할 편집기를 그리지 않는다. main 역할만 정본으로 남는다.
	// 옛 config 의 sub/expert/memory 역할 필드는 roles.ts 가 무손실로 읽어 두므로(에이전트
	// 호환) 여기서 다시 쓰지 않는다 — 저장 시 main 만 갱신한다.
	const [backupPassword, setBackupPassword] = useState("");
	const [backupStatus, setBackupStatus] = useState<
		"idle" | "exporting" | "importing" | "done" | "error"
	>("idle");
	const [backupError, setBackupError] = useState("");
	const [transferStatus, setTransferStatus] = useState<"idle" | "exporting" | "error">("idle");

	const [allowedTools, setAllowedTools] = useState<string[]>(
		existing?.allowedTools ?? [],
	);
	const [adkRestartRequired, setAdkRestartRequired] = useState(false);
	const [naiaKey, setNaiaKeyState] = useState(
		existing?.naiaKey ||
			(usesWebAgentCore() && typeof localStorage !== "undefined"
				? localStorage.getItem("naia-remote-key")?.trim() ?? ""
				: ""),
	);
	const [secureNaiaCredentialReady, setSecureNaiaCredentialReady] =
		useState(false);
	const naiaCredentialEpochRef = useRef(0);
	const [naiaUserId, setNaiaUserIdState] = useState(existing?.naiaUserId ?? "");
	const [sttModelModalOpen, setSttModelModalOpen] = useState(false);
	const [syncDialogOpen, setSyncDialogOpen] = useState(false);
	const [syncDialogOnlineConfig, setSyncDialogOnlineConfig] = useState<Record<
		string,
		unknown
	> | null>(null);
	const labSyncTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
	const labBrowserVisibleRef = useRef(false);

	// 웹판 설정 자산 가져오기: 파일 선택→검사→브라우저 저장→목록 갱신→선택 적용.
	const bgFileInputRef = useRef<HTMLInputElement>(null);
	const nvaFileInputRef = useRef<HTMLInputElement>(null);
	const vrmFileInputRef = useRef<HTMLInputElement>(null);
	const [webAssetBusy, setWebAssetBusy] = useState<
		"background" | "nva-files" | "vrm-files" | null
	>(null);
	const [webUploadedNvas, setWebUploadedNvas] = useState<string[]>([]);
	const [webUploadedVrms, setWebUploadedVrms] = useState<string[]>([]);
	const [vrmThumbsByPath, setVrmThumbsByPath] = useState<
		Record<string, string | null>
	>({});
	const [nvaThumbsByKey, setNvaThumbsByKey] = useState<
		Record<string, string | null>
	>({});
	const [avatarImportPreview, setAvatarImportPreview] = useState<{
		kind: "vrm-files" | "nva-files";
		label: string;
		thumbUrl: string | null;
		status: "loading" | "ready";
	} | null>(null);

	// A profile can have been saved before its automatic slot wiring was
	// available (or while the app was being restarted). Reconcile it once after
	// login so an already-selected local profile does not silently keep an old
	// cloud main model and leave the cascade stopped until the user changes the
	// selector a second time.
	const restoredLocalProfileRef = useRef<string>("");
	useEffect(() => {
		// `auto` only describes detected hardware. It is not an explicit request
		// to replace the user's configured remote model on startup.
		if (
			!naiaKey ||
			!secureNaiaCredentialReady ||
			localGpuTier === "off" ||
			localGpuTier === "auto"
		)
			return;
		const key = localGpuTier;
		if (restoredLocalProfileRef.current === key) return;
		restoredLocalProfileRef.current = key;

		const staged = stageLocalSlots(localGpuTier);
		persistConfig({
			localGpuTier,
			avatarProvider: staged.avatar,
			nvaModel: staged.nva || undefined,
			ttsProvider: staged.tts,
			vllmTtsHost: staged.ttsHost || undefined,
			provider: staged.mainProvider,
			model: staged.mainModel,
			...(staged.tts === "pulip" ? { ttsEnabled: true } : {}),
		});
	}, [naiaKey, secureNaiaCredentialReady, localGpuTier]);

	// Hide Chrome X11 embed while STT model modal is open
	useEffect(() => {
		if (sttModelModalOpen) {
			pushModal();
			return () => popModal();
		}
	}, [sttModelModalOpen, pushModal, popModal]);

	// Hide Chrome X11 embed while sync dialog is open
	useEffect(() => {
		if (syncDialogOpen) {
			pushModal();
			return () => popModal();
		}
	}, [syncDialogOpen, pushModal, popModal]);

	// Load STT model catalog on mount
	useEffect(() => {
		invoke<SttModelInfo[]>("list_stt_models")
			.then(setSttModels)
			.catch((e) =>
				Logger.warn("Settings", "Failed to load STT models", {
					error: String(e),
				}),
			);
	}, []);

	// Listen for download progress events
	useEffect(() => {
		let unlisten: (() => void) | null = null;
		listen<{ status: string; model: string; progress: number }>(
			"stt://download-progress",
			(event) => {
				const { status, progress } = event.payload;
				setSttDownloadProgress(Math.min(progress, 100));
				if (status === "complete") {
					setSttDownloading(null);
					setSttDownloadProgress(0);
					// Refresh catalog
					invoke<SttModelInfo[]>("list_stt_models")
						.then(setSttModels)
						.catch(() => {});
				}
			},
		).then((fn) => {
			unlisten = fn;
		});
		return () => {
			unlisten?.();
		};
	}, []);

	useEffect(() => {
		// #602: 타사 직결 클라우드 LLM 공급자(gemini/openai/anthropic/xai/zai)는 제거했다.
		// 게이트웨이는 자기 경로를 azure/vertexai/upstage/clova prefix 로 내주며 이는 아래
		// NAIA_ROUTE_PREFIXES 에서 nextain 으로 묶인다. 남는 alias 는 나이아 계정·CLI·로컬뿐.
		const modelPrefixPattern =
			/^(nextain|claude-code-cli|claude-code|ollama)[:/](.+)$/i;
		const providerAlias: Record<string, ProviderId> = {
			nextain: "nextain",
			"claude-code-cli": "claude-code-cli",
			"claude-code": "claude-code-cli",
			ollama: "ollama",
		};

		const normalizeModelId = (raw: string): string => {
			const matched = modelPrefixPattern.exec(raw);
			if (matched?.[2]) return matched[2];
			return raw;
		};

		const resolveProvider = (raw: unknown): ProviderId | null => {
			if (typeof raw !== "string") return null;
			return providerAlias[raw.toLowerCase()] ?? null;
		};

		const resolveProviderFromId = (id: string): ProviderId | null => {
			const matched = modelPrefixPattern.exec(id);
			if (!matched?.[1]) return null;
			return resolveProvider(matched[1]);
		};

		const catalogWorkspace = getAdkPath();
		async function fetchModels() {
			try {
				// E1 셸-직결: 게이트웨이 `/v1/pricing` 전체 카탈로그(구 skill_config directToolCall 대체 — 신코어
				// tool_request 미지원. nextain(vertexai) 가격은 별도 fetchNaiaPricing 가 다룸 → 아래 dedup 로 중복 회피).
				const models = await fetchGatewayModelCatalog(LAB_GATEWAY_URL);
				const candidates: LlmModelMeta[] = (models ?? []).filter(m => ["azure", "vertexai", "upstage", "clova", "motif", "anthropic"].includes(m.provider.toLowerCase())).map(m => ({ id: normalizeModelId(m.id), label: m.id, capabilities: ["llm"] }));
				catalogModels.current = candidates;
				const current = loadConfig();
				if ((getAdkPath() === catalogWorkspace || getAdkPath() === lastSyncedWorkspace.current) && current) {
					const updated = applyCatalogSmallDefault(current);
					setSmallRole(displaySmallRole(updated));
				}
				if (models && models.length > 0) {
					const grouped = Object.fromEntries(
						Object.entries(getStaticModelsRecord()).map(([k, v]) => [
							k,
							[...v],
						]),
					) as Record<string, LlmModelMeta[]>;

					for (const m of models) {
						if (!m || typeof m.id !== "string") continue;
						const modelId = normalizeModelId(m.id);
						const label = m.name || modelId;

						const pushModel = (key: string) => {
							// #602: 제거된 공급자로 매핑되면 grouped[key] 가 없으므로 건너뛴다.
							if (!grouped[key]) return;
							const existingIdx = grouped[key].findIndex((x) => x.id === modelId);
							const nextPricing =
								m.price?.input != null && m.price?.output != null
									? { pricing: [m.price.input, m.price.output] as [number, number] }
									: {};
							if (existingIdx === -1) {
								grouped[key].push({
									id: modelId,
									label:
										key === "nextain" && !m.name
											? getNaiaModelDisplayLabel(modelId)
											: label,
									capabilities: ["llm"] as const,
									...nextPricing,
								});
							} else if (nextPricing.pricing) {
								grouped[key][existingIdx] = {
									...grouped[key][existingIdx],
									...nextPricing,
								};
							}
						};

						// Models the Naia gateway serves under its own route (Azure:
						// grok/deepseek/gpt/claude, Vertex: gemini, and the Korean
						// domestic providers Upstage: solar, CLOVA: HCX, Motif) all
						// group under the single "nextain" provider — mirrors the
						// Naia-route set in fetchNaiaPricing.
						const NAIA_ROUTE_PREFIXES = [
							"azure",
							"vertexai",
							"upstage",
							"clova",
							"motif",
							"anthropic",
						];
						const mappedProvider = NAIA_ROUTE_PREFIXES.includes(
							m.provider.toLowerCase(),
						)
							? "nextain"
							: resolveProvider(m.provider) || resolveProviderFromId(m.id);
						if (mappedProvider) pushModel(mappedProvider);
					}

					setDynamicModels((prev) => {
						const mergedNextain = mergeCatalogModels(
							grouped.nextain ?? [],
							prev.nextain ?? [],
						);
						return {
							...prev,
							...grouped,
							nextain:
								naiaMetadataRef.current !== null
									? reconcileNaiaModels(mergedNextain, naiaMetadataRef.current)
									: mergedNextain,
							// vLLM/Ollama lists come from their own hosts, not this catalog.
							// The catalog can land after that discovery; its static (empty)
							// lists must not wipe the discovered models and blank the model.
							...(prev.vllm?.length ? { vllm: prev.vllm } : {}),
							...(prev.ollama?.length ? { ollama: prev.ollama } : {}),
						};
					});
				}
			} catch {
				catalogModels.current = [];
				const current = loadConfig();
				if ((getAdkPath() === catalogWorkspace || getAdkPath() === lastSyncedWorkspace.current) && current) {
					const updated = applyCatalogSmallDefault(current);
					setSmallRole(displaySmallRole(updated));
				}
			}
		}
		fetchModels();
	}, []);

	useEffect(() => {
		const previousProvider = priorOllamaProviderRef.current;
		priorOllamaProviderRef.current = provider;
		if (previousProvider === "ollama" && provider !== "ollama") {
			void invoke("ollama_runtime_stop").catch(() => undefined);
		}
	}, [provider]);

	useEffect(() => {
		const previousHost = priorOllamaHostRef.current;
		priorOllamaHostRef.current = ollamaHost;
		if (provider === "ollama" && previousHost !== ollamaHost) {
			void invoke("ollama_runtime_stop").catch(() => undefined);
		}
	}, [provider, ollamaHost]);

	useEffect(() => {
		if (provider !== "ollama") return;
		fetchOllamaModels(ollamaHost).then(({ models, connected }) => {
			setOllamaConnected(connected);
			if (models.length > 0) {
				setDynamicModels((prev) => ({ ...prev, ollama: models }));
				if (!model) {
					setModel(models[0].id);
				}
			}
		});
	}, [provider, ollamaHost]);

	useEffect(() => {
		if (provider !== "ollama") {
			setOllamaRuntime(null);
			return;
		}
		let disposed = false;
		let unlisten: (() => void) | undefined;
		void listen<OllamaRuntimeSnapshot>(
			"ollama_runtime_state_changed",
			({ payload }) => {
				if (!disposed) {
					ollamaRuntimeRevisionRef.current += 1;
					setOllamaRuntime(payload);
				}
			},
		)
			.then((cleanup) => {
				if (disposed) cleanup();
				else unlisten = cleanup;
			})
			.catch(() => undefined);
		const revision = ollamaRuntimeRevisionRef.current;
		void fetchOllamaRuntimeSnapshot(ollamaHost)
			.then((snapshot) => {
				if (!disposed && ollamaRuntimeRevisionRef.current === revision)
					setOllamaRuntime(snapshot);
			})
			.catch(() => {
				if (!disposed && ollamaRuntimeRevisionRef.current === revision)
					setOllamaRuntime(null);
			});
		return () => {
			disposed = true;
			unlisten?.();
		};
	}, [provider, ollamaHost]);

	useEffect(() => {
		if (provider !== "ollama") return;
		let disposed = false;
		setOllamaModelPolicyError(false);
		void fetchOllamaModelCatalog()
			.then((policy) => {
				if (!disposed && Array.isArray(policy?.candidates)) {
					setOllamaModelPolicy(policy);
					setOllamaPullTag((current) =>
						current &&
						policy.candidates.some((candidate) => candidate.tag === current)
							? current
							: (policy.defaultModelTag ?? ""),
					);
					setOllamaModelPolicyError(false);
				} else if (!disposed) {
					setOllamaModelPolicy(null);
					setOllamaModelPolicyError(true);
				}
			})
			.catch(() => {
				if (!disposed) {
					setOllamaModelPolicy(null);
					setOllamaModelPolicyError(true);
				}
			});
		return () => {
			disposed = true;
		};
	}, [provider]);

	function applyOllamaPullSnapshot(snapshot: ModelPullSnapshot) {
		setOllamaPullSnapshot(snapshot);
		setOllamaPullError(snapshot.error);
		if (snapshot.state !== "ready") return;
		const origin = ollamaPullOriginRef.current;
		if (
			!origin ||
			!origin.operationId ||
			origin.operationId !== snapshot.operationId ||
			origin.tag !== snapshot.tag
		) {
			return;
		}
		void fetchOllamaModels(origin.host).then(({ models, connected }) => {
			if (!mountedRef.current) return;
			setOllamaConnected(connected);
			if (models.length > 0)
				setDynamicModels((previous) => ({ ...previous, ollama: models }));
			const current = ollamaSelectionRef.current;
			if (
				current.provider === "ollama" &&
				current.host.trim() === origin.host.trim() &&
				ollamaPullSelectionRevisionRef.current === origin.selectionRevision &&
				models.some((candidate) => candidate.id === snapshot.tag)
			) {
				setModel(snapshot.tag);
				const persistedConfig = loadConfig();
				const legacySelection = applyModelSelectionToConfig(
					persistedConfig as Record<string, unknown> | null,
					"ollama",
					snapshot.tag,
				);
				const persistedMainRole = persistedConfig
					? readConfiguredLlmRoles(persistedConfig).main
					: undefined;
				const mainRole: LlmRoleConfig = {
					provider: "ollama",
					model: snapshot.tag,
										...(persistedMainRole?.provider === "ollama" &&
					persistedMainRole.credentialRef !== undefined
						? { credentialRef: persistedMainRole.credentialRef }
						: {}),
					...(persistedMainRole?.provider === "ollama" &&
					persistedMainRole.baseUrl !== undefined
						? { baseUrl: persistedMainRole.baseUrl }
						: {}),
				};
				const nextSelection = writeMainModelSelection(
					legacySelection as unknown as AppConfig,
					mainRole,
					persistedConfig ?? undefined,
				);
				setThinkingLevel(resolveThinkingLevel(nextSelection));
				saveConfig(
					nextSelection as unknown as Parameters<typeof saveConfig>[0],
				);
				void writeNaiaConfig(
					nextSelection as unknown as Record<string, unknown>,
				);
			}
		});
	}

	useEffect(() => {
		if (provider !== "ollama") return;
		let disposed = false;
		let unlistenState: (() => void) | undefined;
		let unlistenProgress: (() => void) | undefined;
		const handleSnapshot = (payload: ModelPullSnapshot) => {
			const active = ollamaPullActiveRef.current;
			if (!active) {
				if (
					ollamaPullPendingTagRef.current === payload.tag &&
					ollamaPullQueuedEventsRef.current.length < 32
				) {
					ollamaPullQueuedEventsRef.current.push({ kind: "state", payload });
				}
				return;
			}
			if (
				payload.operationId === active.operationId &&
				payload.tag === active.tag
			) {
				applyOllamaPullSnapshot(payload);
			}
		};
		const handleProgress = (payload: ModelPullProgress) => {
			const active = ollamaPullActiveRef.current;
			if (!active) {
				if (
					ollamaPullPendingTagRef.current === payload.tag &&
					ollamaPullQueuedEventsRef.current.length < 32
				) {
					ollamaPullQueuedEventsRef.current.push({ kind: "progress", payload });
				}
				return;
			}
			if (
				payload.operationId === active.operationId &&
				payload.tag === active.tag
			) {
				setOllamaPullProgress(payload);
			}
		};
		void listen<ModelPullSnapshot>(
			"ollama_model_pull_state_changed",
			({ payload }) => {
				if (!disposed) handleSnapshot(payload);
			},
		)
			.then((cleanup) => {
				if (disposed) cleanup();
				else unlistenState = cleanup;
			})
			.catch(() => undefined);
		void listen<ModelPullProgress>(
			"ollama_model_pull_progress",
			({ payload }) => {
				if (!disposed) handleProgress(payload);
			},
		)
			.then((cleanup) => {
				if (disposed) cleanup();
				else unlistenProgress = cleanup;
			})
			.catch(() => undefined);
		return () => {
			disposed = true;
			unlistenState?.();
			unlistenProgress?.();
		};
	}, [provider]);

	useEffect(() => {
		if (
			provider !== "ollama" ||
			!ollamaPullTag ||
			!isManagedOllamaHost(ollamaHost) ||
			ollamaRuntime?.serverState !== "ready_managed"
		) {
			return;
		}
		let disposed = false;
		void fetchOllamaModelPullStatus(ollamaPullTag)
			.then((snapshot) => {
				if (disposed || snapshot.tag !== ollamaPullTag) return;
				const active = ollamaPullActiveRef.current;
				if (
					active &&
					active.tag === snapshot.tag &&
					active.operationId !== snapshot.operationId
				)
					return;
				setOllamaPullSnapshot(snapshot);
				setOllamaPullError(snapshot.error);
				if (snapshot.operationId) {
					ollamaPullActiveRef.current = {
						operationId: snapshot.operationId,
						tag: snapshot.tag,
					};
				}
			})
			.catch((error: unknown) => {
				if (!disposed) {
					setOllamaPullError(normalizeOllamaModelPullError(error, "status"));
				}
			});
		return () => {
			disposed = true;
		};
	}, [provider, ollamaHost, ollamaPullTag, ollamaRuntime?.serverState]);

	function beginOllamaModelPull(tag: string, retry: boolean) {
		const policy = ollamaModelPolicy;
		if (
			provider !== "ollama" ||
			!isManagedOllamaHost(ollamaHost) ||
			ollamaRuntime?.serverState !== "ready_managed" ||
			!policy ||
			policy.pullStartPolicy !== "user_confirmed_exact_tag" ||
			policy.diskSpaceMultiplier === null ||
			policy.modelStoreOverride === null ||
			policy.modelStoreAvailableBytes === null ||
			!policy.candidates.some(
				(candidate) =>
					candidate.tag === tag && candidate.minimumFreeBytes !== null,
			)
		) {
			return;
		}
		setOllamaPullBusy(true);
		setOllamaPullError(null);
		setOllamaPullProgress(null);
		ollamaPullActiveRef.current = null;
		ollamaPullQueuedEventsRef.current = [];
		ollamaPullPendingTagRef.current = tag;
		ollamaPullOriginRef.current = {
			operationId: null,
			tag,
			host: ollamaHost,
			model,
			selectionRevision: ollamaPullSelectionRevisionRef.current,
		};
		const request = retry
			? retryOllamaModelPull(tag)
			: startOllamaModelPull(tag, tag);
		void request
			.then((response: ModelPullStartResponse) => {
				const origin = ollamaPullOriginRef.current;
				if (!origin || origin.tag !== tag) return;
				ollamaPullOriginRef.current = {
					...origin,
					operationId: response.operationId,
				};
				ollamaPullActiveRef.current = {
					operationId: response.operationId,
					tag,
				};
				ollamaPullPendingTagRef.current = null;
				applyOllamaPullSnapshot(response.snapshot);
				const queued = ollamaPullQueuedEventsRef.current;
				ollamaPullQueuedEventsRef.current = [];
				for (const event of queued) {
					if (event.kind === "state") {
						if (
							event.payload.operationId === response.operationId &&
							event.payload.tag === tag
						) {
							applyOllamaPullSnapshot(event.payload);
						}
					} else if (
						event.payload.operationId === response.operationId &&
						event.payload.tag === tag
					) {
						setOllamaPullProgress(event.payload);
					}
				}
			})
			.catch((error: unknown) => {
				ollamaPullPendingTagRef.current = null;
				ollamaPullQueuedEventsRef.current = [];
				setOllamaPullError(
					normalizeOllamaModelPullError(error, retry ? "retry" : "start"),
				);
			})
			.finally(() => setOllamaPullBusy(false));
	}

	function cancelOllamaModelPullNow() {
		const active = ollamaPullActiveRef.current;
		if (!active) return;
		setOllamaPullCancelBusy(true);
		void cancelOllamaModelPull(active.operationId)
			.then((snapshot) => {
				if (
					snapshot.operationId === active.operationId &&
					snapshot.tag === active.tag
				) {
					applyOllamaPullSnapshot(snapshot);
				}
			})
			.catch((error: unknown) => {
				setOllamaPullError(normalizeOllamaModelPullError(error, "cancel"));
			})
			.finally(() => setOllamaPullCancelBusy(false));
	}

	useEffect(() => {
		if (provider !== "vllm") return;
		let active = true;
		fetchVllmModels(vllmHost).then(({ models, connected }) => {
			if (!active) return;
			setVllmConnected(connected);
			if (models.length > 0) {
				setDynamicModels((prev) => ({ ...prev, vllm: models }));
				// Auto-select: skip ASR-only models (they belong in STT, not LLM)
				const nonAsrModels = models.filter(
					(m) => !m.capabilities.includes("asr"),
				);
				const currentValid = nonAsrModels.some((m) => m.id === model);
				if (!currentValid) {
					setModel(nonAsrModels[0]?.id ?? "");
				}
			}
		});
		return () => {
			active = false;
		};
	}, [provider, vllmHost]);

	// Fetch live Naia pricing from gateway (DB = SoT).
	// Runs when provider switches to "nextain" so the displayed price always
	// matches what the gateway actually charges.
	useEffect(() => {
		if (provider !== "nextain") return;
		let active = true;
		// Pricing (DB SoT) + live model catalog (/v1/models = single SoT for nextain).
		// Decoupled so slow or failing /v1/pricing never blocks live /v1/models synthesis.
		fetchNaiaModelMetadata(LAB_GATEWAY_URL).then((metadata) => {
			if (!active) return;
			naiaMetadataRef.current = metadata;
			if (!metadata) return;
			setDynamicModels((prev) => ({
				...prev,
				nextain: reconcileNaiaModels(prev.nextain ?? [], metadata),
			}));
		});
		fetchNaiaPricing(LAB_GATEWAY_URL).then((liveModels) => {
			if (!active || !liveModels) return;
			setDynamicModels((prev) => {
				const merged = mergeCatalogModels(prev.nextain ?? [], liveModels);
				return {
					...prev,
					nextain: reconcileNaiaModels(merged, naiaMetadataRef.current),
				};
			});
		});
		return () => {
			active = false;
		};
	}, [provider]);

	// Fetch ASR models from vLLM STT host (separate from LLM vllmHost)
	useEffect(() => {
		if (sttProvider !== "vllm") return;
		const host = vllmSttHost || DEFAULT_VLLM_HOST;
		fetchVllmModels(host).then(({ models }) => {
			const asrModels = models.filter((m) => m.capabilities.includes("asr"));
			setVllmSttModels(asrModels);
		});
	}, [sttProvider, vllmSttHost]);

	// Enumerate audio input/output devices — ⚠️ 설정 화면이 열렸을 때만(기동 90초 stall 회피, 위 isSettingsActive 주석).
	useEffect(() => {
		if (!isSettingsActive) return;
		if (!navigator.mediaDevices?.enumerateDevices) return;

		// Output devices: WebKitGTK does not expose audiooutput via enumerateDevices().
		// Use pw-dump (Tauri) to list PipeWire sinks directly.
		const refreshOutputDevices = () => {
			invoke<{ id: string; label: string }[]>("list_audio_output_devices")
				.then((sinks) => {
					Logger.debug("SettingsTab", "pw-dump sinks", { count: sinks.length });
					setAudioOutputDevices(
						sinks.map(
							(s) =>
								({
									deviceId: s.id,
									label: s.label,
									kind: "audiooutput",
									groupId: "",
								}) as MediaDeviceInfo,
						),
					);
				})
				.catch((e) =>
					Logger.warn("SettingsTab", "list_audio_output_devices failed", { e }),
				);
		};
		refreshOutputDevices();

		const enumerate = () => {
			refreshOutputDevices();
			navigator.mediaDevices
				.enumerateDevices()
				.then((devices) => {
					const inputs = devices.filter((d) => d.kind === "audioinput");
					// Debug: check raw label encoding — if Korean appears garbled, chars will show wrong codepoints
					Logger.debug("SettingsTab", "Audio input devices enumerated", {
						inputs: inputs.map((d) => ({
							label: d.label,
							codes: [...d.label].map((c) => c.codePointAt(0)),
						})),
					});
					setAudioInputDevices(inputs);
				})
				.catch(() => {});
		};
		// Request mic permission briefly — WebKitGTK requires this before enumerating input labels.
		navigator.mediaDevices
			.getUserMedia({ audio: true })
			.then((stream) => {
				stream.getTracks().forEach((t) => t.stop());
				enumerate();
			})
			.catch(() => enumerate());

		navigator.mediaDevices.addEventListener("devicechange", enumerate);
		return () =>
			navigator.mediaDevices.removeEventListener("devicechange", enumerate);
	}, [isSettingsActive]);

	async function startMicTest() {
		if (micTestActive) return;
		setMicTestActive(true);
		setMicTestLevel(0);
		try {
			const stream = await navigator.mediaDevices.getUserMedia({
				audio: {
					echoCancellation: false,
					noiseSuppression: false,
					autoGainControl: false,
					...(sttInputDeviceId
						? { deviceId: { exact: sttInputDeviceId } }
						: {}),
				},
			});
			const ctx = new AudioContext();
			const source = ctx.createMediaStreamSource(stream);
			const processor = ctx.createScriptProcessor(4096, 1, 1);
			processor.onaudioprocess = (e) => {
				const raw = e.inputBuffer.getChannelData(0);
				let sumSq = 0;
				for (let i = 0; i < raw.length; i++) sumSq += raw[i] * raw[i];
				const rms = Math.sqrt(sumSq / raw.length);
				setMicTestLevel(Math.min(100, rms * 1000));
			};
			source.connect(processor);
			processor.connect(ctx.destination);
			const stopTimeout = setTimeout(() => stopMicTest(), 8000);
			micTestCleanupRef.current = () => {
				clearTimeout(stopTimeout);
				processor.disconnect();
				source.disconnect();
				ctx.close().catch(() => {});
				for (const track of stream.getTracks()) track.stop();
				setMicTestActive(false);
				setMicTestLevel(0);
			};
		} catch {
			setMicTestActive(false);
		}
	}

	function stopMicTest() {
		micTestCleanupRef.current?.();
		micTestCleanupRef.current = null;
	}

	function playTestBeep() {
		const sampleRate = 44100;
		// C major arpeggio: C4 → E4 → G4 → C5
		const notes = [
			{ freq: 261.63, dur: 0.15 },
			{ freq: 329.63, dur: 0.15 },
			{ freq: 392.0, dur: 0.15 },
			{ freq: 523.25, dur: 0.3 },
		];
		const allSamples: number[] = [];
		for (const { freq, dur } of notes) {
			const n = Math.floor(sampleRate * dur);
			for (let i = 0; i < n; i++) {
				const t = i / sampleRate;
				const attack = Math.min(1, t / 0.01);
				const release = Math.min(1, (dur - t) / 0.04);
				allSamples.push(
					Math.round(
						0.35 * 32767 * attack * release * Math.sin(2 * Math.PI * freq * t),
					),
				);
			}
		}
		const pcm = new Int16Array(allSamples);
		const wavBuffer = new ArrayBuffer(44 + pcm.byteLength);
		const view = new DataView(wavBuffer);
		const ws = (o: number, s: string) => {
			for (let i = 0; i < s.length; i++) view.setUint8(o + i, s.charCodeAt(i));
		};
		ws(0, "RIFF");
		view.setUint32(4, 36 + pcm.byteLength, true);
		ws(8, "WAVE");
		ws(12, "fmt ");
		view.setUint32(16, 16, true);
		view.setUint16(20, 1, true);
		view.setUint16(22, 1, true);
		view.setUint32(24, sampleRate, true);
		view.setUint32(28, sampleRate * 2, true);
		view.setUint16(32, 2, true);
		view.setUint16(34, 16, true);
		ws(36, "data");
		view.setUint32(40, pcm.byteLength, true);
		new Uint8Array(wavBuffer, 44).set(new Uint8Array(pcm.buffer));
		const url = URL.createObjectURL(
			new Blob([wavBuffer], { type: "audio/wav" }),
		);
		const audio = new Audio(url);
		const setSinkId = (
			audio as unknown as { setSinkId?: (id: string) => Promise<void> }
		).setSinkId;
		if (ttsOutputDeviceId && setSinkId) {
			setSinkId.call(audio, ttsOutputDeviceId).catch(() => {});
		}
		audio.play().catch(() => {});
		audio.onended = () => URL.revokeObjectURL(url);
	}

	useEffect(() => {
		let cancelled = false;
		const credentialEpoch = naiaCredentialEpochRef.current;
		loadConfigWithSecrets()
			.then((cfg) => {
				if (
					cancelled ||
					credentialEpoch !== naiaCredentialEpochRef.current ||
					!cfg
				)
					return;
				setApiKey(cfg.apiKey ?? "");
				setMemoryEmbeddingApiKey(cfg.memoryEmbeddingApiKey ?? "");
				setQdrantApiKey(cfg.qdrantApiKey ?? "");
				setGatewayTtsApiKey("");
				if (!cfg.naiaKey) return;
				setNaiaKeyState(cfg.naiaKey);
				setSecureNaiaCredentialReady(true);
				setNaiaUserIdState(cfg.naiaUserId ?? "");
				if (cfg.provider === "nextain") {
					setProvider("nextain");
					setModel(cfg.model || getDefaultLlmModel("nextain"));
				}
			})
			.catch(() => {});
		return () => {
			cancelled = true;
		};
	}, []);
	const [, setLabWaiting] = useState(false);
	const [labBalance, setLabBalance] = useState<number | null>(null);
	const [labBalanceLoading, setLabBalanceLoading] = useState(false);
	const [labBalanceError, setLabBalanceError] = useState(false);
	const [couponInput, setCouponInput] = useState("");
	const [couponSubmitting, setCouponSubmitting] = useState(false);
	const [couponFeedback, setCouponFeedback] = useState<{
		kind: "success" | "error";
		text: string;
	} | null>(null);
	// #402: a 401 means the stored key itself is invalid, not a transient
	// fetch failure — the account must flip to a re-login state instead of
	// staying "connected" with a retryable balance error.
	const [naiaKeyUnauthorized, setNaiaKeyUnauthorized] = useState(false);
	// #402: a chat completion 401 (surfaced via ChatArea's error handling)
	// must flip this same account state, not just a balance-fetch 401.
	useEffect(
		() => onNaiaKeyUnauthorized(() => setNaiaKeyUnauthorized(true)),
		[],
	);
	const mountedRef = useRef(true);
	const loginAdkPathRef = useRef<string | null>(null);
	useEffect(() => {
		// React StrictMode runs effect setup → cleanup → setup in development.
		// Re-arm the ref on every setup or the first synthetic cleanup leaves
		// balance loading permanently disabled for the lifetime of this mount.
		mountedRef.current = true;
		return () => {
			mountedRef.current = false;
		};
	}, []);

	const startLabLogin = async () => {
		if (isWebMode() && !isKioskDemo()) {
			openWebLoginPrompt("cloud-llm");
			return;
		}
		beginUsageLogin("settings");
		loginAdkPathRef.current = getAdkPath();
		setLabWaiting(true);
		const timeout = window.setTimeout(() => {
			finishUsageLogin("settings", "timeout");
			setLabWaiting(false);
		}, 300_000);
		try {
			const state = await invoke<string>("generate_oauth_state").catch(
				() => "",
			);
			const params = buildDesktopOAuthLoginParams({
				state,
				callbackUrl: OAUTH_CALLBACK_URL,
			});
			Logger.info("SettingsTab", "[lab-login] opening system browser");
			await openUrl(
				`${getNaiaWebBaseUrl()}/${locale}/login?${params.toString()}`,
			).catch((e: unknown) => {
				Logger.error("SettingsTab", "[lab-login] openUrl failed", {
					error: String(e),
				});
				finishUsageLogin("settings", "browser_open");
				window.clearTimeout(timeout);
				setLabWaiting(false);
			});
		} catch (e: unknown) {
			Logger.error("SettingsTab", "[lab-login] unexpected error", {
				error: String(e),
			});
			finishUsageLogin("settings", "browser_open");
			window.clearTimeout(timeout);
			setLabWaiting(false);
		}
	};

	const [, setGatewayTtsApiKey] = useState("");

	// Voice wake state removed (UI + handlers deleted)

	// In-app confirmation state (replaces window.confirm to avoid WebKitGTK double-dialog)
	const [showResetConfirm, setShowResetConfirm] = useState(false);
	const [resetClearHistory, setResetClearHistory] = useState(false);
	const [showLabDisconnect, setShowLabDisconnect] = useState(false);
	const [_showReOnboarding, _setShowReOnboarding] = useState(false);
	const [pendingWebModelSwitch, setPendingWebModelSwitch] = useState<{
		from: string;
		to: WebLlmModelId;
		nextSel: AppConfig;
	} | null>(null);
	const [evictingWebModel, setEvictingWebModel] = useState(false);
	const [webLlmProfilePref, setWebLlmProfilePref] = useState<
		WebLlmProfile | "auto"
	>(() => readWebLlmProfilePreference(getSafeLocalStorage()));

	useEffect(() => {
		if (!usesWebAgentCore()) return;
		if (webModelStatus.phase === "ready" && webModelStatus.model) {
			writeCachedWebLlmModel(
				typeof localStorage !== "undefined" ? localStorage : null,
				webModelStatus.model,
			);
		}
	}, [webModelStatus.phase, webModelStatus.model]);

	useEffect(() => {
		if (isKioskDemo()) return;
		let alive = true;
		const refresh = async () => {
			try {
				const [latest, pending] = await Promise.all([
					getAllAgentFacts(),
					getMemoryPendingCount(),
				]);
				if (alive) {
					setFacts(latest ?? []);
					setMemoryPending(pending ?? 0);
					setMemoryReadError(false);
				}
			} catch (err) {
				if (alive) setMemoryReadError(true);
				Logger.warn("SettingsTab", "Failed to load agent memory facts", {
					error: String(err),
				});
			}
		};
		void refresh();
		const timer = window.setInterval(() => {
			void refresh();
		}, 2000);
		return () => {
			alive = false;
			window.clearInterval(timer);
		};
	}, []);

	// Fetch Lab balance for a given key
	const handleRedeemWebCoupon = async () => {
		if (couponSubmitting) return;
		setCouponSubmitting(true);
		setCouponFeedback(null);
		try {
			const res = await redeemWebCoupon(couponInput, { language: locale });
			if (!mountedRef.current) return;
			if (res.ok) {
				setCouponInput("");
				const text =
					res.grantedCredits !== undefined
						? t("settings.couponSuccessWithCredits", {
								credits: formatCreditBalance(res.grantedCredits),
							})
						: t("settings.couponSuccess");
				setCouponFeedback({ kind: "success", text });
				if (naiaKey) {
					void fetchLabBalance(naiaKey);
				}
			} else if (res.code === "empty_input" || res.code === "invalid_input") {
				setCouponFeedback({ kind: "error", text: t("settings.couponEmpty") });
			} else if (res.code === "already_redeemed") {
				setCouponFeedback({
					kind: "error",
					text: t("settings.couponAlreadyRedeemed"),
				});
			} else if (res.code === "unauthorized") {
				setCouponFeedback({
					kind: "error",
					text: t("settings.couponUnauthorized"),
				});
			} else if (res.code === "invalid_or_expired") {
				setCouponFeedback({
					kind: "error",
					text: t("settings.couponInvalidOrExpired"),
				});
			} else {
				setCouponFeedback({
					kind: "error",
					text: res.message || t("settings.couponError"),
				});
			}
		} finally {
			if (mountedRef.current) {
				setCouponSubmitting(false);
			}
		}
	};

	const LAB_BALANCE_FETCH_TIMEOUT_MS = 8_000;

	async function fetchLabBalance(
		key: string,
		requireValid = false,
	): Promise<number | null> {
		if (!mountedRef.current) return null;
		Logger.debug("SettingsTab", "fetchLabBalance called", {
			keyPrefix: key.slice(0, 8),
			keyLength: key.length,
		});
		setLabBalanceLoading(true);
		setLabBalanceError(false);
		setNaiaKeyUnauthorized(false);
		const controller = new AbortController();
		const timeout = window.setTimeout(
			() => controller.abort(),
			LAB_BALANCE_FETCH_TIMEOUT_MS,
		);
		try {
			const data = await fetchLabBalancePayload(
				LAB_GATEWAY_URL,
				key,
				controller.signal,
			);
			const credits = parseLabCredits(data);
			if (credits == null)
				throw new Error("Authenticated balance response is invalid");
			if (!mountedRef.current) return null;
			setLabBalance(credits);
			setLabBalanceError(false);
			setNaiaKeyUnauthorized(false);
			return credits;
		} catch (err) {
			if (mountedRef.current) {
				Logger.warn("SettingsTab", "Lab balance fetch failed", {
					error: String(err),
				});
				if (isLabBalanceUnauthorized(err)) {
					setNaiaKeyUnauthorized(true);
					setLabBalanceError(false);
					markNaiaKeyUnauthorized();
				} else {
					setLabBalanceError(true);
				}
			}
			if (requireValid) throw err;
			return null;
		} finally {
			window.clearTimeout(timeout);
			// 마운트 여부를 묻지 않는다. 물으면 StrictMode 의 setup→cleanup→setup 이나
			// 언마운트와 겹친 실패에서 "잔액 조회 중…" 이 영원히 남는다 — 실패해도
			// 문구가 바뀌지 않는다는 관측이 그 자리였다(#575). 언마운트 뒤의 상태
			// 갱신은 React 18 에서 조용한 no-op 이다.
			setLabBalanceLoading(false);
		}
	}

	// Fetch Lab balance when naiaKey is available
	useEffect(() => {
		if (!naiaKey) return;
		fetchLabBalance(naiaKey);
	}, [naiaKey]);

	useEffect(() => () => finishUsageLogin("settings", "cancel"), []);

	// Listen for Lab auth deep-link callback
	useEffect(() => {
		const unlisten = listen<{ naiaKey: string; naiaUserId?: string }>(
			"naia_auth_complete",
			async (event) => {
				naiaCredentialEpochRef.current += 1;
				const nextNaiaKey = event.payload.naiaKey;
				const nextNaiaUserId = event.payload.naiaUserId ?? "";
				const currentAdkPath = getAdkPath();
				const sourceAdkPath = loginAdkPathRef.current ?? currentAdkPath;
				const capturedSecureStorePath = getSecureStorePath();
				if (
					sourceAdkPath !== currentAdkPath ||
					!sourceAdkPath ||
					!capturedSecureStorePath
				) {
					setLabWaiting(false);
					finishUsageLogin("settings", "validation");
					setError("The login callback belongs to a different ADK.");
					return;
				}
				const assertCurrentAdk = () => {
					if (getAdkPath() !== sourceAdkPath)
						throw new Error("The login callback belongs to a different ADK.");
				};
				setLabWaiting(true);
				setError("");
				try {
					try {
						await stopOpenCodeProjectAgentSessions();
					} catch (error) {
						Logger.warn(
							"Settings",
							"Failed to stop OpenCode sessions before Naia login",
							{
								reason: error instanceof Error ? error.message : "stop_failed",
							},
						);
					}
					const nextConfig = buildNaiaLoginConfig(
						loadConfig(),
						nextNaiaKey,
						nextNaiaUserId,
						catalogModels.current,
					);
					await saveSecretKeyAtPath(
						"naiaKey",
						nextNaiaKey,
						capturedSecureStorePath,
					);
					assertCurrentAdk();
					if (!isDesktopWebCore()) {
						await writeAgentKeyStrictAtPath(
							"nextain",
							"naiaKey",
							nextNaiaKey,
							sourceAdkPath,
						);
					}
					assertCurrentAdk();
					saveConfig(nextConfig);
					assertCurrentAdk();
					await writeNaiaConfigAtPath(
						{
							...(nextConfig as unknown as Record<string, unknown>),
							...buildNaiaConfigEnv(nextConfig),
						},
						sourceAdkPath,
					);
					assertCurrentAdk();
					await sendAuthUpdateStrict(nextNaiaKey, sourceAdkPath);
					assertCurrentAdk();
					loginAdkPathRef.current = null;
					await activateNaiaLlm(
						nextNaiaKey,
						String(nextConfig.provider || "nextain"),
						String(nextConfig.model || getDefaultLlmModel("nextain")),
					);
					assertCurrentAdk();
					await fetchLabBalance(nextNaiaKey, true);
					assertCurrentAdk();

					finishUsageLogin("settings");
					setNaiaKeyState(nextNaiaKey);
					setNaiaUserIdState(nextNaiaUserId);
					setProvider(nextConfig.provider);
					setModel(nextConfig.model);
					setApiKey("");
					setSecureNaiaCredentialReady(true);
					window.dispatchEvent(
						new CustomEvent("naia_auth_ready", {
							detail: { source: "auth-complete" },
						}),
					);

					if (labBrowserVisibleRef.current) {
						labBrowserVisibleRef.current = false;
						useAppStore.getState().setActiveApp(null);
					}

					// (gateway sync 제거됨 2026-06-12 — gateway.json 은 아무도 안 읽는 죽은 경로. config 영속=naia-settings, naiaKey=키체인.)

					if (nextNaiaUserId) {
						const onlineConfig = await fetchLabConfig(
							nextNaiaKey,
							nextNaiaUserId,
						);
						assertCurrentAdk();
						if (onlineConfig) {
							const diffs = diffConfigs(nextConfig, onlineConfig);
							if (diffs.length > 0) {
								setSyncDialogOnlineConfig(
									onlineConfig as Record<string, unknown>,
								);
								setSyncDialogOpen(true);
							}
						}
					}
				} catch (activationError) {
					finishUsageLogin("settings", "storage");
					Logger.error("SettingsTab", "Naia login activation failed", {
						error: String(activationError),
					});
					setSecureNaiaCredentialReady(false);
					setLabBalanceError(true);
					setError(
						String(activationError).includes("secret_tool_missing") ||
							String(activationError).includes(
								"secret-tool failed: No such file",
							)
							? t("settings.secretToolMissing")
							: String(activationError).includes("secret_store_failed")
								? t("settings.secretStoreFailed")
								: t("cost.labError"),
					);
				} finally {
					setLabWaiting(false);
				}
			},
		);
		return () => {
			unlisten.then((fn) => fn());
		};
	}, []);

	// Live-preview: apply VRM instantly on selection
	function handleVrmSelect(path: string) {
		const normalized = normalizeLocalPath(path);
		setVrmModel(normalized);
		setAvatarModelPath(normalized);
		setSavedVrmModel(normalized);
		const cfg = loadConfig();
		if (cfg) {
			saveConfig({ ...cfg, vrmModel: normalized || undefined });
			if (usesWebAgentCore()) {
				void writeNaiaUiConfig({ vrmModel: normalized || undefined });
			}
		}
	}

	// Only the newest read may enqueue a write. UI-config writes themselves are
	// serialized by adk-store, so the last successful write determines the UI.
	const bgSelectRevision = useRef(0);
	const nvaSelectRevision = useRef(0);
	const vrmSelectRevision = useRef(0);
	const temporaryBackground = isWebMode() && typeof window !== "undefined" &&
		window.location.protocol === "http:" && window.isSecureContext === false;

	async function persistAssetSelection(patch: Partial<AppConfig>) {
		const workspace = getAdkPath();
		if (
			workspace &&
			(!(await writeNaiaUiConfig(patch, workspace)) || getAdkPath() !== workspace)
		) {
			throw new Error("asset selection was not saved");
		}
		const current = loadConfig();
		const committed = current ? { ...current, ...patch } : null;
		if (committed) saveConfig(committed);
		return committed;
	}

	async function handleNaiaBgSelect(path: string, revision = ++bgSelectRevision.current) {
		const isLatest = () => revision === bgSelectRevision.current;
		if (!isLatest()) return;
		setError("");
		setPendingBgPath(path);
		let selectedPath = path;
		let url = "";
		let missing = false;
		try {
			if (path) {
				try {
					url = await toLocalBlobUrl(path);
				} catch (error) {
					if (!isLatest()) return;
					if (!usesWebAgentCore() || !isNotFoundError(error)) throw error;
					missing = true;
					const paths = await listNaiaAssets("background");
					if (!isLatest()) return;
					selectedPath = resolveWebBackgroundSelection(WEB_DEFAULT_BACKGROUND, paths) ?? "";
					url = selectedPath ? await toLocalBlobUrl(selectedPath) : "";
					if (!isLatest()) return;
					setNaiaBgs(paths);
				}
			}
			if (!isLatest()) return;
			// A remote HTTP preview has no workspace storage. Keep bundled media
			// in the renderer only, without changing the saved config or draft.
			if (temporaryBackground && !missing &&
				(!selectedPath || WEB_BACKGROUND_ASSETS.some(asset => asset.url === selectedPath))) {
				setActiveBgPath(selectedPath);
				setBackgroundMediaType(selectedPath ? getBackgroundMediaType(selectedPath) : "");
				setBackgroundVideoUrl(url);
				return true;
			}
			const filename = selectedPath.startsWith(`${WEB_ADK_PATH}/`)
				? selectedPath
				: selectedPath.split(/[/\\]/).pop() || undefined;
			try {
				await persistAssetSelection({ backgroundVideo: filename });
			} catch (error) {
				Logger.warn("SettingsTab", "[background] selection write failed", {
					error: String(error),
				});
				if (isLatest()) setError(t("settings.saveFailed"));
				return;
			}
			setActiveBgPath(selectedPath);
			setBackgroundVideoFilename(filename);
			setBackgroundMediaType(selectedPath ? getBackgroundMediaType(selectedPath) : "");
			setBackgroundVideoUrl(url);
			if (missing && isLatest()) setError(t("settings.webAssetMissing"));
			return !missing;
		} catch (error) {
			Logger.warn("SettingsTab", "[background] media or list read failed", {
				error: String(error),
			});
			if (isLatest()) setError(t("settings.webAssetFailed"));
		} finally {
			if (isLatest()) setPendingBgPath(null);
		}
	}

	function handleClearNaiaBg(revision?: number) {
		return handleNaiaBgSelect("", revision);
	}

	// #12: Import file (Downloads → naia-settings/{subdir}/)
	async function handleImportAsset(
		subdir: "vrm-files" | "background" | "nva-files",
	) {
		const adkPath = getAdkPath();
		if (!adkPath) return;
		const selected = await open({
			multiple: false,
			filters:
				subdir === "vrm-files"
					? [{ name: "VRM", extensions: ["vrm"] }]
					: subdir === "nva-files"
						? [{ name: "NVA", extensions: ["nva"] }]
						: [
								{
									name: "Image",
									extensions: ["png", "jpg", "jpeg", "webp", "gif", "bmp"],
								},
							],
		});
		if (!selected || typeof selected !== "string") return;
		try {
			await invoke("import_naia_asset", {
				adkPath,
				subdir,
				sourcePath: selected,
			});
			const paths = await listNaiaAssets(subdir);
			if (subdir === "vrm-files") {
				setNaiaVrms(paths.filter((p) => p.toLowerCase().endsWith(".vrm")));
			} else if (subdir === "nva-files") {
				setNaiaNvas(paths);
			} else {
				setNaiaBgs(paths);
			}
		} catch (e) {
			Logger.warn("SettingsTab", "[import-asset] failed", {
				error: String(e),
			});
		}
	}

	// #13: Delete file from naia-settings/{subdir}/
	async function handleDeleteAsset(
		subdir: "vrm-files" | "background" | "nva-files",
		filename: string,
	) {
		const adkPath = getAdkPath();
		if (!adkPath) return;
		// 레거시로 nvaModel 등이 절대경로면 delete_naia_asset 이 경로(\\,/) 를 거부해 삭제 실패 →
		// basename 만 취해 견고화. 신규 선택은 bare 이름이라 무영향.
		const bare = filename.split(/[/\\]/).filter(Boolean).pop() ?? filename;
		if (!globalThis.confirm(t("settings.deleteAssetConfirm"))) return;
		try {
			await invoke("delete_naia_asset", { adkPath, subdir, filename: bare });
			const paths = await listNaiaAssets(subdir);
			if (subdir === "vrm-files") {
				setNaiaVrms(paths.filter((p) => p.toLowerCase().endsWith(".vrm")));
				if (vrmModel && vrmModel.endsWith(filename)) handleVrmSelect("");
			} else if (subdir === "nva-files") {
				setNaiaNvas(paths);
				if (nvaModel && nvaModel.endsWith(filename)) {
					setNvaModel("");
					persistConfig({ nvaModel: "" });
				}
			} else {
				setNaiaBgs(paths);
				if (activeBgPath && activeBgPath.endsWith(filename))
					void handleClearNaiaBg();
			}
		} catch (e) {
			Logger.warn("SettingsTab", "[delete-asset] failed", {
				error: String(e),
			});
		}
	}

	function webAssetErrorKey(
		code: string,
	):
		| "settings.webAssetUnsupported"
		| "settings.webAssetTooLarge"
		| "settings.webAssetInvalidNva"
		| "settings.webAssetUnplayable"
		| "settings.webAssetQuota"
		| "settings.webAssetFailed" {
		switch (code) {
			case "unsupported":
			case "unsupported_browser":
				return "settings.webAssetUnsupported";
			case "too_large":
				return "settings.webAssetTooLarge";
			case "invalid_nva":
				return "settings.webAssetInvalidNva";
			case "unplayable":
				return "settings.webAssetUnplayable";
			case "quota":
				return "settings.webAssetQuota";
			default:
				return "settings.webAssetFailed";
		}
	}

	// 웹판 설정 자산 가져오기: 파일 선택→검사→브라우저 저장→목록 갱신→선택
	// 적용→다시 열기. 저장이 끝나기 전에는 적용 성공을 표시하지 않는다. 파일
	// 대화상자를 취소하면(file == null) 기존 선택을 그대로 둔다.
	async function handleWebImportAsset(
		kind: "background" | "nva-files" | "vrm-files",
		file: File | null,
	) {
		if (!file || webAssetBusy) return;
		const revision =
			kind === "background"
				? ++bgSelectRevision.current
				: kind === "vrm-files"
					? ++vrmSelectRevision.current
					: ++nvaSelectRevision.current;
		if (kind === "background") setPendingBgPath(null);
		setError("");
		setWebAssetBusy(kind);
		let previewThumbUrl: string | null = null;
		const importLabel =
			file.name.replace(/\.(vrm|nva)$/i, "").trim() || file.name;
		if (kind === "vrm-files" || kind === "nva-files") {
			previewThumbUrl = await extractAvatarThumbnailUrlFromFile(kind, file);
			setAvatarImportPreview({
				kind,
				label: importLabel,
				thumbUrl: previewThumbUrl,
				status: "loading",
			});
		}
		try {
			const storedPath = await importWebSettingsAsset(kind, file);
			if (kind === "background") {
				const paths = await listNaiaAssets("background");
				setNaiaBgs(paths);
				return await handleNaiaBgSelect(storedPath, revision);
			} else if (kind === "vrm-files") {
				if (previewThumbUrl) {
					primeAvatarThumbnail(storedPath, previewThumbUrl);
					setVrmThumbsByPath((prev) => ({
						...prev,
						[storedPath]: previewThumbUrl,
					}));
				}
				const [paths, uploaded] = await Promise.all([
					listNaiaAssets("vrm-files"),
					listWebVrmPaths(),
				]);
				setNaiaVrms(paths.filter((p) => p.toLowerCase().endsWith(".vrm")));
				setWebUploadedVrms(uploaded);
				if (revision === vrmSelectRevision.current) {
					handleVrmSelect(storedPath);
				}
				setAvatarImportPreview({
					kind: "vrm-files",
					label: importLabel,
					thumbUrl: previewThumbUrl,
					status: "ready",
				});
			} else {
				const [paths, uploaded] = await Promise.all([
					listNaiaAssets("nva-files"),
					listWebUploadedNvaModels(),
				]);
				const entry =
					resolveWebNvaSelection(storedPath, paths) ??
					storedPath.split(/[/\\]/).filter(Boolean).pop() ??
					storedPath;
				if (previewThumbUrl) {
					primeAvatarThumbnail(storedPath, previewThumbUrl);
					primeAvatarThumbnail(entry, previewThumbUrl);
					setNvaThumbsByKey((prev) => ({
						...prev,
						[entry]: previewThumbUrl,
					}));
				}
				setNaiaNvas(paths);
				setWebUploadedNvas(uploaded);
				await persistVideoAvatarSelection(entry, revision);
				setAvatarImportPreview({
					kind: "nva-files",
					label: importLabel,
					thumbUrl: previewThumbUrl,
					status: "ready",
				});
			}
		} catch (error) {
			if (kind === "vrm-files" || kind === "nva-files") {
				setAvatarImportPreview(null);
				if (previewThumbUrl?.startsWith("blob:")) {
					try {
						URL.revokeObjectURL(previewThumbUrl);
					} catch {
						// Ignore
					}
				}
			}
			const code =
				error instanceof WebSettingsAssetImportError ? error.code : "write_failed";
			Logger.warn("SettingsTab", "[web-import-asset] failed", {
				kind,
				name: file.name,
				code,
			});
			// `.nva`는 어디서 멈췄는지 원인별로 알린다. 목록에 안 생긴 이유를
			// 그대로 보여준다.
			if (kind === "nva-files" && code === "invalid_nva") {
				const info = webNvaImportErrorInfo(error);
				setError(info.params ? t(info.key, info.params) : t(info.key));
			} else {
				setError(t(webAssetErrorKey(code)));
			}
		} finally {
			setWebAssetBusy(null);
		}
	}

	// 웹판 사용자 자산 삭제. 번들은 목록에 남아 있으므로 지우지 않는다.
	async function handleWebDeleteAsset(
		kind: "background" | "nva-files" | "vrm-files",
		storedIdentifier: string,
	) {
		if (!storedIdentifier) return;
		if (!globalThis.confirm(t("settings.deleteAssetConfirm"))) return;
		// 번들은 지우지 않는다: 배경·VRM은 사용자 식별자만, NVA는 업로드 목록에만
		// 있는 항목만 대상으로 한다.
		const uploadedList =
			kind === "vrm-files" ? webUploadedVrms : webUploadedNvas;
		if (!canDeleteWebSettingsAsset(kind, storedIdentifier, uploadedList)) {
			setError(t("settings.webAssetFailed"));
			return;
		}
		const revision =
			kind === "background"
				? ++bgSelectRevision.current
				: kind === "vrm-files"
					? ++vrmSelectRevision.current
					: ++nvaSelectRevision.current;
		if (kind === "background") setPendingBgPath(null);
		try {
			const target =
				kind === "background" || kind === "vrm-files"
					? storedIdentifier
					: `${WEB_ADK_PATH}/naia-settings/nva-files/${
							resolveWebNvaSelection(storedIdentifier, naiaNvas) ??
							storedIdentifier.split(/[/\\]/).filter(Boolean).pop() ??
							storedIdentifier
						}`;
			await removeWebSettingsAsset(target);
			if (kind === "background") {
				const paths = await listNaiaAssets("background");
				setNaiaBgs(paths);
				if (activeBgPath === storedIdentifier) await handleClearNaiaBg(revision);
			} else if (kind === "vrm-files") {
				revokeAvatarThumbnail(storedIdentifier);
				setVrmThumbsByPath((prev) => {
					const next = { ...prev };
					delete next[storedIdentifier];
					return next;
				});
				setAvatarImportPreview((prev) =>
					prev?.kind === "vrm-files" ? null : prev,
				);
				const [paths, uploaded] = await Promise.all([
					listNaiaAssets("vrm-files"),
					listWebVrmPaths(),
				]);
				const vrms = paths.filter((p) => p.toLowerCase().endsWith(".vrm"));
				setNaiaVrms(vrms);
				setWebUploadedVrms(uploaded);
				if (revision === vrmSelectRevision.current && vrmModel === storedIdentifier) {
					handleVrmSelect(vrms[0] ?? WEB_DEFAULT_VRM);
				}
			} else {
				const leaf =
					resolveWebNvaSelection(storedIdentifier, naiaNvas) ??
					storedIdentifier.split(/[/\\]/).filter(Boolean).pop() ??
					storedIdentifier;
				revokeAvatarThumbnail(target);
				revokeAvatarThumbnail(leaf);
				revokeAvatarThumbnail(storedIdentifier);
				setNvaThumbsByKey((prev) => {
					const next = { ...prev };
					delete next[leaf];
					delete next[storedIdentifier];
					return next;
				});
				setAvatarImportPreview((prev) =>
					prev?.kind === "nva-files" ? null : prev,
				);
				const [paths, uploaded] = await Promise.all([
					listNaiaAssets("nva-files"),
					listWebUploadedNvaModels(),
				]);
				setNaiaNvas(paths);
				setWebUploadedNvas(uploaded);
				if (revision === nvaSelectRevision.current && !resolveWebNvaSelection(nvaModel, paths)) {
					await persistAssetSelection({ nvaModel: "" });
					setNvaModel("");
				}
			}
		} catch (error) {
			Logger.warn("SettingsTab", "[web-delete-asset] failed", {
				kind,
				error: String(error),
			});
			setError(t("settings.webAssetFailed"));
		}
	}

	// Revert-on-unmount 제거 (2026-06-29): handleVrmSelect / handleNaiaBgSelect 가
	// saveConfig 로 즉시 영속하므로 "미리보기 되돌림" 계약이 폐기됨. stale closure 로 인해
	// 아바타 전환 시 두 번 클릭해야 하는 버그의 원인이었음.

	/** #auto-apply: 즉시 config 영속 (localStorage + naia-settings/config.json).
	 *  Save 버튼 없이 onChange/onBlur 로 바로 적용 — 비밀키 필드는 제외. */
	function persistConfig(updates: Record<string, unknown>) {
		const cfg = loadConfig();
		if (!cfg) return;
		const { uiPreferences: rawUiDelta, ...restUpdates } = updates;
		const uiDelta =
			rawUiDelta &&
			typeof rawUiDelta === "object" &&
			!Array.isArray(rawUiDelta)
				? (rawUiDelta as Record<string, unknown>)
				: undefined;
		const next: AppConfig = { ...cfg, ...restUpdates };
		if (uiDelta) {
			const mergedPrefs: Record<string, unknown> = {
				...(cfg.uiPreferences ?? {}),
			};
			for (const [key, value] of Object.entries(uiDelta)) {
				if (key === "__proto__" || key === "constructor" || key === "prototype") {
					continue;
				}
				if (value === undefined) delete mergedPrefs[key];
				else mergedPrefs[key] = value;
			}
			next.uiPreferences = mergedPrefs;
		}
		saveConfig(next);
		// Public config deliberately omits secrets, but manifest generation needs
		// the restored credential to keep an active member profile startable.
		void writeNaiaConfig({
			...next,
			...(uiDelta ? { uiPreferences: uiDelta } : {}),
			...(naiaKey ? { naiaKey } : {}),
		} as unknown as Record<string, unknown>);
	}

	function mergeUiPreferencesForCommit(
		freshPrefs: Record<string, unknown> | undefined,
		patchPrefs: Record<string, unknown>,
		intentOptions?: IntentCommitOptions & {
			replaceLibrary?: boolean;
			replaceThemes?: boolean;
		},
	): Record<string, unknown> {
		const merged: Record<string, unknown> = { ...(freshPrefs ?? {}) };
		for (const [key, value] of Object.entries(patchPrefs)) {
			if (value === undefined) {
				delete merged[key];
				continue;
			}
			if (
				key === "b2cCardLibrary" &&
				!intentOptions?.replaceLibrary &&
				Array.isArray(freshPrefs?.b2cCardLibrary) &&
				Array.isArray(value)
			) {
				const byId = new Map<string, unknown>();
				for (const item of freshPrefs.b2cCardLibrary) {
					const id = (item as { id?: unknown })?.id;
					if (typeof id === "string") byId.set(id, item);
				}
				for (const item of value) {
					const id = (item as { id?: unknown })?.id;
					if (typeof id === "string") byId.set(id, item);
				}
				merged[key] = [...byId.values()];
				continue;
			}
			if (
				key === "b2cNvaThemes" &&
				!intentOptions?.replaceThemes &&
				Array.isArray(freshPrefs?.b2cNvaThemes) &&
				Array.isArray(value)
			) {
				const byId = new Map<string, unknown>();
				for (const item of freshPrefs.b2cNvaThemes) {
					const id = (item as { id?: unknown })?.id;
					if (typeof id === "string") byId.set(id, item);
				}
				for (const item of value) {
					const id = (item as { id?: unknown })?.id;
					if (typeof id === "string") byId.set(id, item);
				}
				merged[key] = [...byId.values()];
				continue;
			}
			merged[key] = value;
		}
		return merged;
	}

	async function persistCharacterSettings(
		patch: Partial<AppConfig>,
		intentOptions?: IntentCommitOptions & {
			replaceLibrary?: boolean;
			replaceThemes?: boolean;
		},
	): Promise<boolean> {
		const path = getAdkPath() || (usesWebAgentCore() ? "opfs://naia-adk" : null);
		const cfg = loadConfig() ?? existing;
		if (!path || !cfg) throw new Error("workspace required");
		if (usesWebAgentCore()) {
			const result = await commitUserSelectionIntent(
				{
					claimedSeq: intentOptions?.claimedSeq,
					targetKeys: intentOptions?.targetKeys,
					updateActive: intentOptions?.updateActive,
				},
				async () => {
     const freshCfg = loadConfig() ?? cfg;
					const nextUiPreferences = patch.uiPreferences
						? mergeUiPreferencesForCommit(
								freshCfg.uiPreferences as Record<string, unknown> | undefined,
								patch.uiPreferences as Record<string, unknown>,
								intentOptions,
							)
						: freshCfg.uiPreferences;
					const nextToWrite: AppConfig = {
      ...freshCfg,
						...patch,
						...(nextUiPreferences !== undefined
							? { uiPreferences: nextUiPreferences }
							: {}),
					};
					// Publish the committed selection synchronously inside
					// STUDIO_HANDOFF_LOCK right after bumping committedWriteSeq
					// so queued pre-intent config writes are skipped cleanly.
					// Keep the handoff lock until both persistence layers have committed.
     await writeNaiaConfigAtPath(nextToWrite as unknown as Record<string, unknown>, path);
     saveConfig(nextToWrite);
				},
			);
			if (!result.committed) {
				Logger.debug(
					"SettingsTab",
					"skipped stale character selection superseded by newer intent",
					{ claimedSeq: result.seq },
				);
				return false;
			}
			return true;
		}
		const priorFields = Object.fromEntries(
			Object.keys(patch).map((key) => [key, cfg[key as keyof AppConfig]]),
		);
		const applyLocalPatch = (base: AppConfig): AppConfig => {
			const next: Record<string, unknown> = { ...base };
			for (const [key, value] of Object.entries(patch)) {
				if (key === "uiPreferences") continue;
				if (value === undefined) delete next[key];
				else next[key] = value;
			}
			if (!patch.uiPreferences) return next as unknown as AppConfig;
			const mergedPrefs: Record<string, unknown> = {
				...(base.uiPreferences ?? {}),
			};
			for (const [key, value] of Object.entries(patch.uiPreferences)) {
				if (
					key === "__proto__" ||
					key === "constructor" ||
					key === "prototype"
				) {
					continue;
				}
				if (value === undefined) delete mergedPrefs[key];
				else mergedPrefs[key] = value;
			}
			next.uiPreferences = mergedPrefs;
			return next as unknown as AppConfig;
		};
		// Publish the pending selection before asynchronous persistence so another
		// UI preference writer cannot enqueue the previous card as a full config.
		saveConfig(applyLocalPatch(cfg));
		try {
			await writeNaiaConfigAtPath(
				applyLocalPatch(cfg) as unknown as Record<string, unknown>,
				path,
			);
			if (
				patch.uiPreferences &&
				!(await writeNaiaUiConfig({ uiPreferences: patch.uiPreferences }, path))
			) {
				throw new Error("card preferences write failed");
			}
		} catch (error) {
			if (getAdkPath() === path)
				saveConfig({ ...loadConfig()!, ...priorFields });
			// A partial config/UI write must not silently switch the active card.
			await writeNaiaConfigAtPath(
				cfg as unknown as Record<string, unknown>,
				path,
			).catch(() => {});
			throw error;
		}
		if (getAdkPath() !== path)
			throw new Error("workspace changed");
		// Merge only our fields after the async write, preserving unrelated UI edits.
		saveConfig(applyLocalPatch(loadConfig() ?? cfg));
		return true;
	}

	async function applyCharacterTheme(
		selected: CharacterTheme,
		extra: Partial<AppConfig> = {},
		intentOptions?: IntentCommitOptions & { fromCard?: boolean },
	): Promise<boolean> {
		const claimedSeq =
			intentOptions?.claimedSeq ??
			(usesWebAgentCore() ? await claimStudioHandoffSeq() : undefined);
		const targetKeys =
			intentOptions?.targetKeys ??
			buildSelectionTargetKeys({ themeId: selected.id, name: selected.name });
		const patch: Partial<AppConfig> = themePatch(selected);
		const selectedBgRef =
			selected.backgroundVideo || selected.backgrounds?.[0]?.file || undefined;
		const keepVoice = selected.keepVoice === true && !selected.voiceRef && !selected.ttsVoice;
		const keepWallpaper = selected.keepWallpaper === true && !selectedBgRef;
		if (keepVoice) {
			delete patch.ttsProvider;
			delete patch.ttsVoice;
		}
		if (keepWallpaper) delete patch.backgroundVideo;
		let mergedExtra: Partial<AppConfig> = extra;
		if (!intentOptions?.fromCard && !keepVoice) {
			const voiceMark = markUserSelectedVoiceDelta(
				loadConfig()?.uiPreferences ?? existing?.uiPreferences,
				selected.voiceRef ? "both" : "ttsVoice",
			);
			if (voiceMark) {
				mergedExtra = {
					...extra,
					uiPreferences: {
						...(extra.uiPreferences ?? {}),
						...voiceMark,
					},
				};
			}
		}
		const updateVoice = () => {
			if (keepVoice) return;
			setTtsProvider(selected.ttsProvider);
			setTtsVoice(selected.ttsVoice);
		};
		const bgRevision = ++bgSelectRevision.current;
		const nvaRevision = ++nvaSelectRevision.current;
		const isCurrent = () =>
			bgRevision === bgSelectRevision.current && nvaRevision === nvaSelectRevision.current;
		setPendingBgPath(null);
		if (usesWebAgentCore()) {
			// A ZIP import writes the model and scene in the same click. The
			// callback still sees the previous render's lists, even after the
			// change event. Resolve both against the just-written assets.
			const [availableNvas, availableBgs] = await Promise.all([
				listNaiaAssets("nva-files"),
				listNaiaAssets("background"),
			]);
			if (!isCurrent()) throw new Error("asset selection changed");
			const nvaInstalled =
				WEB_NVA_ASSETS.includes(selected.nvaModel) ||
				availableNvas.some(
					(path) => path.split(/[/\\]/).pop() === selected.nvaModel,
				);
			if (!nvaInstalled) throw new Error("NVA is not installed");
			const resolvedBg = keepWallpaper
				? { url: "", filename: "" }
				: resolveWebThemeBackground(selectedBgRef, availableBgs);
			// 사용자 배경은 전체 식별자로 저장해야 동명 번들과 겹치지 않는다.
			const storedThemeBg = resolvedBg.url.startsWith(`${WEB_ADK_PATH}/`)
				? resolvedBg.url
				: resolvedBg.filename;
			const bgUrl = keepWallpaper ? "" : await loadWebThemeBackgroundUrl(selectedBgRef, availableBgs);
			try {
				if (!isCurrent()) throw new Error("asset selection changed");
				const committed = await persistCharacterSettings(
					{
						...patch,
						...(!keepWallpaper ? { backgroundVideo: storedThemeBg } : {}),
						...mergedExtra,
					},
					{
						claimedSeq,
						targetKeys,
						updateActive: intentOptions?.updateActive ?? true,
					},
				);
				if (!committed) {
					if (bgUrl.startsWith("blob:")) URL.revokeObjectURL(bgUrl);
					return false;
				}
				if (!isCurrent()) throw new Error("asset selection changed");
			} catch (error) {
				if (bgUrl.startsWith("blob:")) URL.revokeObjectURL(bgUrl);
				throw error;
			}
			setAvatarProvider("naia-video-avatar");
			setNvaModel(selected.nvaModel);
			updateVoice();
			const avatarStore = useAvatarStore.getState();
			if (selected.backgrounds?.length) {
				avatarStore.setSceneBackgrounds(selected.backgrounds);
				const activeScene =
					selected.backgrounds.find((s) => s.file === selectedBgRef) ??
					selected.backgrounds[0];
				avatarStore.setActiveSceneId(activeScene?.id ?? "");
			} else {
				avatarStore.setSceneBackgrounds([]);
				avatarStore.setActiveSceneId("");
			}
			if (keepWallpaper) return true;
			setActiveBgPath(resolvedBg.url);
			setBackgroundVideoFilename(storedThemeBg);
			setBackgroundMediaType(getBackgroundMediaType(resolvedBg.url));
			// 영속 식별자와 렌더링 URL을 구분한다. 사용자 OPFS 식별자는
			// Blob URL로 변환해야 렌더러가 표시한다.
			setBackgroundVideoUrl(bgUrl);
			return true;
		}
		const sourceAdk = getAdkPath();
		if (
			!naiaNvas.some((path) => path.split(/[/\\]/).pop() === selected.nvaModel)
		)
			throw new Error("NVA is not installed");
		const bg = selectedBgRef
			? naiaBgs.find((p) => p.split(/[/\\]/).pop() === selectedBgRef)
			: undefined;
		if (selectedBgRef && !bg)
			throw new Error("background is not installed");
		// Keep the old renderer/voice/background active while validating candidates.
		const { parseNvaManifest, resolveNvaAssetPath } = await import(
			"../lib/nva"
		);
		const directory = `${sourceAdk}/naia-settings/nva-files/${selected.nvaModel}`;
		const encoded = await invoke<string>("read_local_binary", {
			path: `${directory}/manifest.json`,
			allowedBase: sourceAdk,
		});
		const manifest = parseNvaManifest(
			new TextDecoder().decode(
				Uint8Array.from(atob(encoded), (char) => char.charCodeAt(0)),
			),
		);
		const clips = new Set<string>();
		function collect(value: unknown): void {
			if (!value || typeof value !== "object") return;
			for (const [key, item] of Object.entries(value)) {
				if (key === "clip" && typeof item === "string") clips.add(item);
				else collect(item);
			}
		}
		collect(manifest);
		if (clips.size > 200) throw new Error("too many theme clips");
		for (const clip of clips) {
			if (getAdkPath() !== sourceAdk) throw new Error("workspace changed");
			const url = await toLocalBlobUrl(resolveNvaAssetPath(directory, clip));
			try {
				await probeThemeMedia(url, "video");
			} finally {
				if (url.startsWith("blob:")) URL.revokeObjectURL(url);
			}
		}
		const bgUrl = bg ? await toLocalBlobUrl(bg) : "";
		try {
			if (bg)
				await probeThemeMedia(
					bgUrl,
					getBackgroundMediaType(bg) === "video" ? "video" : "image",
				);
		} catch (error) {
			if (bgUrl.startsWith("blob:")) URL.revokeObjectURL(bgUrl);
			throw error;
		}
		try {
			if (getAdkPath() !== sourceAdk || !isCurrent()) throw new Error("asset selection changed");
			await persistCharacterSettings({ ...patch, ...mergedExtra });
			if (getAdkPath() !== sourceAdk || !isCurrent()) throw new Error("asset selection changed");
		} catch (error) {
			if (bgUrl.startsWith("blob:")) URL.revokeObjectURL(bgUrl);
			throw error;
		}
		setAvatarProvider("naia-video-avatar");
		setNvaModel(selected.nvaModel);
		updateVoice();
		const avatarStore = useAvatarStore.getState();
		if (selected.backgrounds?.length) {
			avatarStore.setSceneBackgrounds(selected.backgrounds);
			const activeScene =
				selected.backgrounds.find((s) => s.file === selectedBgRef) ??
				selected.backgrounds[0];
			avatarStore.setActiveSceneId(activeScene?.id ?? "");
		} else {
			avatarStore.setSceneBackgrounds([]);
			avatarStore.setActiveSceneId("");
		}
		if (keepWallpaper) return true;
		setActiveBgPath(bg ?? "");
		setBackgroundVideoFilename(selectedBgRef);
		setBackgroundMediaType(bg ? getBackgroundMediaType(bg) : "");
		setBackgroundVideoUrl(bgUrl);
		return true;
	}

	const THINKING_LEVELS: readonly ThinkingLevel[] = ["off", "low", "high", "xhigh", "max"];

	function handleThinkingChange(level: ThinkingLevel) {
		if (isKioskDemo()) {
			return;
		}
		setThinkingLevel(level);
		const cfg = loadConfig();
		const main = cfg ? readConfiguredLlmRoles(cfg).main : undefined;
		persistConfig({
			thinkingLevel: level,
			enableThinking: level !== "off",
			...(cfg && main ? { llmRoles: { ...cfg.llmRoles, main: { ...main, thinkingLevel: level } },
				...(main.provider && main.model ? { mainModelThinkingLevels: { ...(cfg as ModelThinkingConfig).mainModelThinkingLevels, [modelThinkingKey(main.provider, main.model)]: level } } : {}) } : {}),
		});
	}

	function handleThinkingKeyDown(
		e: React.KeyboardEvent<HTMLButtonElement>,
		currentLevel: ThinkingLevel,
	) {
		let targetLevel: ThinkingLevel | null = null;
		if (e.key === "ArrowRight" || e.key === "ArrowDown") {
			e.preventDefault();
			const idx = THINKING_LEVELS.indexOf(currentLevel);
			targetLevel = THINKING_LEVELS[(idx + 1) % THINKING_LEVELS.length];
		} else if (e.key === "ArrowLeft" || e.key === "ArrowUp") {
			e.preventDefault();
			const idx = THINKING_LEVELS.indexOf(currentLevel);
			targetLevel =
				THINKING_LEVELS[
					(idx - 1 + THINKING_LEVELS.length) % THINKING_LEVELS.length
				];
		}
		if (targetLevel) {
			handleThinkingChange(targetLevel);
			const parent = e.currentTarget.parentElement;
			const nextButton = parent?.querySelector<HTMLButtonElement>(
				`[data-testid="thinking-level-${targetLevel}"]`,
			);
			nextButton?.focus();
		}
	}

	async function persistVideoAvatarSelection(
		nextNva?: string,
		revision = ++nvaSelectRevision.current,
	) {
		if (revision !== nvaSelectRevision.current) return;
		const selectedNva = nextNva || nvaModel || DEFAULT_NVA_MODEL;
		const retryFailedModel =
			usesWebAgentCore() && selectedNva === nvaModel &&
			!!useCascadeAvatarStore.getState().nvaLoadError;
		if (usesWebAgentCore()) {
			recordUserSelectionIntentSync(
				buildSelectionTargetKeys({ name: selectedNva }),
				{ updateActive: true },
			);
		}
		setPendingNvaApply(true);
		try {
			const workspace = getAdkPath();
			const committed = await persistAssetSelection({
				avatarProvider: "naia-video-avatar",
				nvaModel: selectedNva,
			});
			if (revision !== nvaSelectRevision.current) return;
			setAvatarProvider("naia-video-avatar");
			setNvaModel(selectedNva);
			if (retryFailedModel) {
				window.dispatchEvent(new CustomEvent(WEB_NVA_RETRY_EVENT, { detail: selectedNva }));
			}
			if (workspace && committed) {
				if (!isWebMode()) {
					void writeSlotsManifest(
						{ ...committed, ...(naiaKey ? { naiaKey } : {}) },
						detectedVramGb ?? undefined,
						workspace,
					).catch((error: unknown) =>
						Logger.warn("SettingsTab", "[nva] slots manifest write failed", {
							error: String(error),
						}),
					);
				}
				void reloadPersistedAgentSettings().catch(() => {
					if (revision === nvaSelectRevision.current) setError(t("settings.saveFailed"));
				});
			}
		} catch (error) {
			Logger.warn("SettingsTab", "[nva] selection write failed", { error: String(error) });
			if (revision === nvaSelectRevision.current) setError(t("settings.saveFailed"));
		} finally {
			if (revision === nvaSelectRevision.current) setPendingNvaApply(false);
		}
	}

	async function applyWebMainModel(next: AppConfig, preference?: WebLlmModelId) {
		const revision = ++webModelSelectionRevision.current;
		const isLatest = () => revision === webModelSelectionRevision.current;
		const isCurrent = () =>
			isLatest() && loadConfig()?.provider === next.provider;
		const previous = loadConfig();
		const previousStatus = getWebModelStatus();
		Logger.debug("SettingsTab", "Applying browser model selection", {
			provider: next.provider,
			model: next.model,
		});
		setError("");
		if (next.provider === "webllm") {
			setWebModelStatus({ phase: "checking", progress: 0 });
		}
		try {
			saveConfig(next);
			await writeNaiaConfig(next as unknown as Record<string, unknown>);
		} catch (error) {
			if (!isLatest()) return;
			if (next.provider === "webllm") setWebModelStatus(previousStatus);
			const current = loadConfig();
			if (previous && current?.provider === next.provider && current?.model === next.model) {
				saveConfig({
					...current,
					provider: previous.provider,
					model: previous.model,
					llmRoles: { ...current.llmRoles, main: previous.llmRoles?.main },
					thinkingLevel: previous.thinkingLevel,
					enableThinking: previous.enableThinking,
					webAutoDefaultModel: previous.webAutoDefaultModel,
				});
			}
			const restored = loadConfig();
			if (restored) {
				setProvider(restored.provider as ProviderId);
				setModel(restored.model);
				setThinkingLevel(resolveThinkingLevel(restored));
			}
			Logger.warn("SettingsTab", "Browser model selection could not be saved", {
				error: String(error),
			});
			setError(t("settings.saveFailed"));
			return;
		}
		if (!isCurrent()) return;
		try {
			const [{ startWebModel }, { getStartableAgentBridge }] = await Promise.all([
				import("../lib/web-runtime/model-start"),
				import("../lib/web-runtime/agent-bridge"),
			]);
			if (!isCurrent()) return;
			const bridge = getStartableAgentBridge();
			if (next.provider !== "webllm") {
				bridge.start({ model: null });
				return;
			}
			if (preference) {
				try {
					localStorage.setItem(WEB_LLM_MODEL_PREF_KEY, preference);
				} catch {
					// The selected model is already recorded in the workspace.
				}
			}
			await startWebModel({
				gpu: readNavigatorGpu(),
				storage: typeof localStorage !== "undefined" ? localStorage : null,
				engineKind: import.meta.env.VITE_NAIA_WEB_LLM,
				buildModel: import.meta.env.VITE_NAIA_WEB_LLM_MODEL,
				preferredModel: preference,
				isCurrent,
				bridge,
			});
		} catch (error) {
			if (!isCurrent()) return;
			Logger.warn("SettingsTab", "Browser model could not be started", {
				error: String(error),
			});
			if (next.provider === "webllm") {
				setWebModelStatus({ phase: "error", errorKind: "load-failed" });
			}
			setError(t("settings.saveFailed"));
		}
	}

	async function handleConfirmWebModelSwitch() {
		const pending = pendingWebModelSwitch;
		if (!pending || evictingWebModel) return;
		setEvictingWebModel(true);
		const storage = typeof localStorage !== "undefined" ? localStorage : null;
		try {
			const evictResult = await evictWebLlmModelCache(pending.from);
			const evictIncomplete =
				!evictResult.deletedViaWebLlm && evictResult.deletedCacheEntries === 0;
			if (evictIncomplete) {
				Logger.warn("SettingsTab", "WebLLM cache eviction removed 0 entries", {
					from: pending.from,
					to: pending.to,
					errors: evictResult.errors,
				});
			}
			setPendingWebModelSwitch(null);
			await applyWebMainModel(pending.nextSel, pending.to);
			if (loadConfig()?.model === pending.to) {
				writeCachedWebLlmModel(storage, pending.to);
				setModel(pending.to);
				setThinkingLevel(resolveThinkingLevel(pending.nextSel));
			}
			if (evictIncomplete) {
				setError(t("settings.saveFailed"));
			}
		} catch (error) {
			Logger.warn("SettingsTab", "WebLLM model switch failed", {
				from: pending.from,
				to: pending.to,
				error: String(error),
			});
			writeCachedWebLlmModel(storage, pending.from);
			setPendingWebModelSwitch(null);
			setError(t("settings.saveFailed"));
		} finally {
			setEvictingWebModel(false);
		}
	}

	async function handleWebLlmProfileChange(nextValue: string) {
		const nextPref: WebLlmProfile | "auto" = isWebLlmProfile(nextValue)
			? nextValue
			: "auto";
		const storage = getSafeLocalStorage();
		writeWebLlmProfilePreference(storage, nextPref);
		setWebLlmProfilePref(nextPref);
		if (!usesWebAgentCore() || provider !== "webllm") return;
		const revision = ++webModelSelectionRevision.current;
		const isCurrent = () => revision === webModelSelectionRevision.current;
		try {
			const [{ startWebModel }, { getStartableAgentBridge }] = await Promise.all([
				import("../lib/web-runtime/model-start"),
				import("../lib/web-runtime/agent-bridge"),
			]);
			if (!isCurrent()) return;
			const activeModel = isWebLlmModelId(model) ? model : undefined;
			await startWebModel({
				gpu: readNavigatorGpu(),
				storage,
				engineKind: import.meta.env.VITE_NAIA_WEB_LLM,
				buildModel: import.meta.env.VITE_NAIA_WEB_LLM_MODEL,
				preferredModel: activeModel,
				preferredProfile: nextPref === "auto" ? undefined : nextPref,
				isCurrent,
				bridge: getStartableAgentBridge(),
			});
		} catch (error) {
			if (!isCurrent()) return;
			Logger.warn("SettingsTab", "WebLLM profile switch failed", {
				profile: nextPref,
				error: String(error),
			});
			setError(t("settings.saveFailed"));
		}
	}

	function handleProviderChange(id: ProviderId) {
		if (isKioskDemo()) {
			return;
		}
		if (usesWebAgentCore() && isNaiaConfigHydrationPending()) {
			setError(t("settings.saveFailed"));
			return;
		}
		ollamaPullSelectionRevisionRef.current += 1;
		setProvider(id);
		// Provider switch resets all CLI readiness state (#605 defect fix).
		setCodexPreflightStatus("idle");
		setGrokPreflightStatus("idle");
		setClaudePreflightStatus("idle");
		if (id !== "ollama") {
			setModel(getDefaultLlmModel(id));
		}
		setError("");
		if (id === "nextain" && !naiaKey) {
			setError(t("settings.naiaLoginRequiredFirst"));
			startLabLogin();
			return; // login first; naia_auth_complete persists once the key arrives
		}
		// UC-MODEL-SELECT contract: persist the provider/model switch so the gRPC
		// agent reloads with it (prev. only Save persisted → stale provider/model).
		let selectedModel =
			id !== "ollama"
				? getDefaultLlmModel(id)
				: ((loadConfig()?.model as string | undefined) ?? "");
		if (usesWebAgentCore() && id !== provider) {
			try {
				if (provider === "nextain" && model)
					localStorage.setItem("naia-web-nextain-model", model);
				if (id === "nextain")
					selectedModel =
						localStorage.getItem("naia-web-nextain-model") || selectedModel;
				if (id === "webllm") {
					const saved = localStorage.getItem(WEB_LLM_MODEL_PREF_KEY);
					if (isWebLlmModelId(saved)) selectedModel = saved;
				}
			} catch {
				/* Storage can be unavailable. */
			}
		}
		const legacySelection = applyModelSelectionToConfig(
			loadConfig() as Record<string, unknown> | null,
			id,
			selectedModel,
		);
		// No model yet (vLLM before discovery): keep the last valid selection on
		// disk; Apply persists the switch once a model is chosen.
		if (!selectedModel) return;
		const provSel = writeMainModelSelection(
			legacySelection as unknown as AppConfig,
			{ provider: id, model: selectedModel },
			loadConfig() ?? undefined,
		);
		if (usesWebAgentCore()) provSel.webAutoDefaultModel = false;
		setThinkingLevel(resolveThinkingLevel(provSel));
		if (
			usesWebAgentCore() &&
			id !== provider &&
			(id === "webllm" || provider === "webllm")
		) {
			void applyWebMainModel(provSel);
		} else {
			saveConfig(provSel);
			void writeNaiaConfig(provSel as unknown as Record<string, unknown>);
		}
	}

	async function checkCliReadiness(
		id: "codex" | "grok" | "claude",
		setStatus: (s: CodexPreflightStatus) => void,
	) {
		setStatus("checking");
		try {
			const result = await invoke<{ status: string }>("cli_detect_one", {
				id: id === "claude" ? "claude" : id,
			});
			const status = result.status;
			setStatus(
				status === "ready" ||
					status === "not-installed" ||
					status === "login-required" ||
					status === "waiting-input"
					? status === "waiting-input"
						? "error"
						: status
					: "error",
			);
		} catch {
			setStatus("error");
		}
	}

	async function checkCodexReadiness() {
		await checkCliReadiness("codex", setCodexPreflightStatus);
	}

	async function checkGrokReadiness() {
		await checkCliReadiness("grok", setGrokPreflightStatus);
	}

	async function checkClaudeReadiness() {
		await checkCliReadiness("claude", setClaudePreflightStatus);
	}

	const [localeSaving, setLocaleSaving] = useState(false);
	const localeSavingRef = useRef(false);
	const [localeReloadPending, setLocaleReloadPending] = useState(false);
	const [localeRetrying, setLocaleRetrying] = useState(false);

	async function handleLocaleChange(id: Locale) {
		if (localeSavingRef.current) return;
		localeSavingRef.current = true;
		setError("");
		setLocaleReloadPending(false);
		if (isNaiaConfigHydrationPending()) {
			setError(t("settings.saveFailed"));
			localeSavingRef.current = false;
			return;
		}
		const previousLocale = locale;
		const current = loadConfig();
		const adkPath = getAdkPath();
		if (!current || !adkPath) {
			setError(t("settings.saveFailed"));
			localeSavingRef.current = false;
			return;
		}
		const updated = { ...current, locale: id };
		setLocaleSaving(true);
		try {
			await setLocale(id);
			setLocaleState(id);
			saveConfig(updated);
			await writeNaiaConfigAtPath(
				updated as unknown as Record<string, unknown>,
				adkPath,
			);
			// Pin active speech recognition only after the persisted locale is
			// committed, so failed writes cannot split voice and screen languages.
			window.dispatchEvent(
				new CustomEvent("naia:locale-change", { detail: id }),
			);
		} catch (error) {
			if (error instanceof AgentSettingsReloadError) {
				// config.json is already committed. Keep UI/cache/voice aligned with it
				// and expose an explicit retry for the running Agent.
				window.dispatchEvent(
					new CustomEvent("naia:locale-change", { detail: id }),
				);
				setLocaleReloadPending(true);
				setError(t("settings.agentReloadFailed"));
				return;
			}
			await setLocale(previousLocale).catch((rollbackError: unknown) => {
				Logger.warn(
					"SettingsTab",
					"Failed to reload prior locale after save error",
					{
						locale: previousLocale,
						error:
							rollbackError instanceof Error
								? rollbackError.message
								: String(rollbackError),
					},
				);
			});
			setLocaleState(previousLocale);
			saveConfig(current);
			Logger.error("SettingsTab", "Failed to persist locale selection", {
				locale: id,
				error: error instanceof Error ? error.message : String(error),
			});
			setError(t("settings.saveFailed"));
		} finally {
			localeSavingRef.current = false;
			setLocaleSaving(false);
		}
	}

	async function retryLocaleAgentReload() {
		if (localeSavingRef.current) return;
		localeSavingRef.current = true;
		setLocaleRetrying(true);
		try {
			await reloadPersistedAgentSettings();
			setLocaleReloadPending(false);
			setError("");
		} catch {
			setError(t("settings.agentReloadFailed"));
		} finally {
			localeSavingRef.current = false;
			setLocaleRetrying(false);
		}
	}

	function handleThemeChange(id: ThemeId) {
		setTheme(id);
		const resolved = resolveDisplayTheme(id);
		document.documentElement.setAttribute("data-theme", resolved);
		// Auto-save theme immediately — no need to hit the save button
		const current = loadConfig();
		if (current) saveConfig({ ...current, theme: id });
		void writeNaiaUiConfig({ theme: id });
	}

	function handleUiFontScaleChange(id: UiFontScaleId) {
		setUiFontScale(id);
		// 테마와 같은 경로: 즉시 적용 + 저장 단추 없이 바로 저장(FR-UI-FONT-SCALE.1).
		applyUiFontScale(id);
		const current = loadConfig();
		if (current) saveConfig({ ...current, uiFontScale: id });
		void writeNaiaUiConfig({ uiFontScale: id });
	}

	function handleUiFontScaleKeyDown(
		e: React.KeyboardEvent<HTMLButtonElement>,
		currentId: UiFontScaleId,
	) {
		const idx = UI_FONT_SCALE_IDS.indexOf(currentId);
		let target: UiFontScaleId | null = null;
		if (e.key === "ArrowRight" || e.key === "ArrowDown") {
			target = UI_FONT_SCALE_IDS[(idx + 1) % UI_FONT_SCALE_IDS.length];
		} else if (e.key === "ArrowLeft" || e.key === "ArrowUp") {
			target =
				UI_FONT_SCALE_IDS[
					(idx - 1 + UI_FONT_SCALE_IDS.length) % UI_FONT_SCALE_IDS.length
				];
		} else if (e.key === "Home") {
			target = UI_FONT_SCALE_IDS[0];
		} else if (e.key === "End") {
			target = UI_FONT_SCALE_IDS[UI_FONT_SCALE_IDS.length - 1];
		}
		if (!target) return;
		e.preventDefault();
		handleUiFontScaleChange(target);
		const group = e.currentTarget.parentElement;
		const next = group?.querySelector<HTMLButtonElement>(
			`[data-ui-font-scale-option="${target}"]`,
		);
		next?.focus();
	}

	// Load VRM list from naia-settings (and refresh on asset/FS switches)
	useEffect(() => {
		const refreshVrfs = () => {
			void listNaiaAssets("vrm-files")
				.then((paths) => {
					const vrms = paths.filter((p) => p.toLowerCase().endsWith(".vrm"));
					setNaiaVrms(vrms);
				})
				.catch((listError: unknown) => {
					Logger.warn("SettingsTab", "[vrm] list failed", {
						error: String(listError),
					});
				});
			if (usesWebAgentCore()) {
				void listWebVrmPaths()
					.then((uploaded) => {
						setWebUploadedVrms(uploaded);
					})
					.catch(() => {});
			}
		};
		refreshVrfs();
		const unsubscribeFs = subscribeLocalBridgeWebFs(refreshVrfs);
		window.addEventListener(WEB_SETTINGS_ASSETS_CHANGED_EVENT, refreshVrfs);
		return () => {
			unsubscribeFs();
			window.removeEventListener(WEB_SETTINGS_ASSETS_CHANGED_EVENT, refreshVrfs);
		};
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, []);

	// Hydrate embedded GLB thumbnails for uploaded OPFS VRMs and desktop custom VRMs.
	useEffect(() => {
		let cancelled = false;
		const webTargets = usesWebAgentCore()
			? Array.from(
					new Set([
						...webUploadedVrms,
						...naiaVrms.filter((p) => !getBundledVrmThumbnailUrl(p)),
					]),
				)
			: [];
		const desktopTargets = !usesWebAgentCore()
			? Array.from(
					new Set(
						[...naiaVrms, ...customVrms].filter(
							(p) => !getBundledVrmThumbnailUrl(p),
						),
					),
				)
			: [];

		if (webTargets.length === 0 && desktopTargets.length === 0) return;

		void (async () => {
			const updates: Record<string, string | null> = {};
			for (const path of webTargets) {
				if (cancelled) return;
				const url = await readWebVrmThumbnailUrl(path);
				if (cancelled) return;
				updates[path] = url;
			}
			const adkPath = !usesWebAgentCore() ? getAdkPath() : "";
			for (const path of desktopTargets) {
				if (cancelled) return;
				const cached = getCachedAvatarThumbnail(path);
				if (cached !== undefined) {
					updates[path] = cached;
					continue;
				}
				if (!adkPath) continue;
				try {
					const base64 = await invoke<string>("read_local_binary", {
						path,
						allowedBase: adkPath,
					});
					if (cancelled) return;
					// Cap desktop VRM read at 80 MiB decoded (~107M base64 chars)
					if (!base64 || base64.length > 112 * 1024 * 1024) {
						primeAvatarThumbnail(path, null);
						updates[path] = null;
						continue;
					}
					const raw = atob(base64);
					if (raw.length > 80 * 1024 * 1024) {
						primeAvatarThumbnail(path, null);
						updates[path] = null;
						continue;
					}
					const bytes = new Uint8Array(raw.length);
					for (let i = 0; i < raw.length; i++) {
						bytes[i] = raw.charCodeAt(i);
					}
					const extracted = extractVrmThumbnailFromBytes(bytes);
					let url: string | null = null;
					if (extracted && typeof URL.createObjectURL === "function") {
						const copy = new Uint8Array(extracted.bytes.byteLength);
						copy.set(extracted.bytes);
						url = URL.createObjectURL(
							new Blob([copy], { type: extracted.mimeType }),
						);
					}
					primeAvatarThumbnail(path, url);
					updates[path] = url;
				} catch {
					primeAvatarThumbnail(path, null);
					updates[path] = null;
				}
			}
			if (!cancelled && Object.keys(updates).length > 0) {
				setVrmThumbsByPath((prev) => ({ ...prev, ...updates }));
			}
		})();

		return () => {
			cancelled = true;
		};
	}, [naiaVrms, customVrms, webUploadedVrms]);

	// Load background list from naia-settings (and refresh when web OPFS assets change)
	useEffect(() => {
		const rawSavedFilename = existing?.backgroundVideo as string | undefined;
		const savedFilename =
			usesWebAgentCore() && isRetiredWebBackground(rawSavedFilename)
				? WEB_DEFAULT_BACKGROUND
				: (rawSavedFilename ??
					(usesWebAgentCore() ? WEB_DEFAULT_BACKGROUND : undefined));
		const refreshBgs = () => {
			// 목록 조회가 실패하면 기존 목록·선택을 보존한다.
			void listNaiaAssets("background")
				.then((paths) => {
					setNaiaBgs(paths);
					if (savedFilename) {
						// 끝부분 일치(endsWith)로는 동명 파일을 잘못 고른다.
						const match =
							resolveWebBackgroundSelection(savedFilename, paths) ??
							(usesWebAgentCore()
								? resolveWebBackgroundSelection(WEB_DEFAULT_BACKGROUND, paths)
								: undefined);
						if (match) setActiveBgPath(match);
					}
				})
				.catch((listError: unknown) => {
					Logger.warn("SettingsTab", "[background] list failed", {
						error: String(listError),
					});
				});
		};
		refreshBgs();
		if (!usesWebAgentCore() || typeof window === "undefined") return;
		const unsubscribeFs = subscribeLocalBridgeWebFs(refreshBgs);
		window.addEventListener(WEB_SETTINGS_ASSETS_CHANGED_EVENT, refreshBgs);
		return () => {
			unsubscribeFs();
			window.removeEventListener(
				WEB_SETTINGS_ASSETS_CHANGED_EVENT,
				refreshBgs,
			);
		};
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, []);

	useEffect(() => {
		if (!backgroundVideoFilename || naiaBgs.length === 0) return;
		const match = resolveWebBackgroundSelection(backgroundVideoFilename, naiaBgs);
		if (match) setActiveBgPath(match);
	}, [backgroundVideoFilename, naiaBgs]);

	// Load .nva directory list from naia-settings (and refresh when web OPFS assets change)
	useEffect(() => {
		const refreshNvas = (clearMetaCache = false) => {
			if (clearMetaCache) {
				clearWebUploadedNvaManifestMetaCache();
				nvaManifestMetaRef.current = {};
				setNvaManifestMetaByName({});
				setNvaMetaEpoch((prev) => prev + 1);
			}
			void listNaiaAssets("nva-files")
				.then((paths) => {
					setNaiaNvas(paths);
				})
				.catch((listError: unknown) => {
					Logger.warn("SettingsTab", "[nva] list failed", {
						error: String(listError),
					});
				});
			if (usesWebAgentCore()) {
				void listWebUploadedNvaModels()
					.then((uploaded) => {
						setWebUploadedNvas(uploaded);
					})
					.catch(() => {});
			}
		};
		refreshNvas(false);
		if (!usesWebAgentCore() || typeof window === "undefined") return;
		const onAssetsChanged = () => refreshNvas(true);
		const unsubscribeFs = subscribeLocalBridgeWebFs(onAssetsChanged);
		window.addEventListener(WEB_SETTINGS_ASSETS_CHANGED_EVENT, onAssetsChanged);
		return () => {
			unsubscribeFs();
			window.removeEventListener(
				WEB_SETTINGS_ASSETS_CHANGED_EVENT,
				onAssetsChanged,
			);
		};
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, []);

	// Hydrate cached manifest display names and extracted thumbnails for OPFS-uploaded `.nva` archives in web mode.
	useEffect(() => {
		if (!usesWebAgentCore() || webUploadedNvas.length === 0) return;
		let cancelled = false;
		void (async () => {
			const updates: Record<string, NvaManifestDisplayMeta | null> = {};
			const thumbUpdates: Record<string, string | null> = {};
			const currentMeta = nvaManifestMetaRef.current;
			for (const name of webUploadedNvas) {
				if (cancelled) return;
				if (!Object.prototype.hasOwnProperty.call(currentMeta, name)) {
					const meta = await readWebUploadedNvaManifestMeta(name);
					if (cancelled) return;
					updates[name] = meta;
				}
				const thumbUrl = await readWebNvaThumbnailUrl(name);
				if (cancelled) return;
				thumbUpdates[name] = thumbUrl;
			}
			if (!cancelled && Object.keys(updates).length > 0) {
				setNvaManifestMetaByName((prev) => ({ ...prev, ...updates }));
			}
			if (!cancelled && Object.keys(thumbUpdates).length > 0) {
				setNvaThumbsByKey((prev) => ({ ...prev, ...thumbUpdates }));
			}
		})();
		return () => {
			cancelled = true;
		};
	}, [webUploadedNvas, nvaMetaEpoch]);

	// Prune stale avatar thumbnail object URLs when uploaded lists shrink.
	useEffect(() => {
		if (webAssetBusy !== null) return;
		const activeKeys: string[] = [
			...webUploadedVrms,
			...webUploadedNvas,
			...webUploadedNvas.map(
				(name) => `${WEB_ADK_PATH}/naia-settings/nva-files/${name}`,
			),
			...(!usesWebAgentCore() ? [...naiaVrms, ...customVrms] : []),
		];
		pruneAvatarThumbnails(activeKeys);
	}, [webUploadedVrms, webUploadedNvas, naiaVrms, customVrms, webAssetBusy]);

	function debouncedLabSync() {
		if (labSyncTimerRef.current) clearTimeout(labSyncTimerRef.current);
		labSyncTimerRef.current = setTimeout(() => {
			const cfg = loadConfig();
			if (!cfg) return;
			if (naiaKey && naiaUserId) pushConfigToLab(naiaKey, naiaUserId, cfg);
			// (gateway TTS sync 제거됨 2026-06-12 — 죽은 gateway.json 경로)
		}, 2000);
	}

	// Persist TTS voice/provider changes immediately (without full handleSave)
	function persistTtsVoice(voice: string) {
		const nextVoice =
			isKioskDemo() && ttsProvider === "nextain"
				? KIOSK_DEMO_TTS_VOICE
				: voice;
		if (usesWebAgentCore()) {
			recordUserSelectionIntentSync([], { updateActive: true });
		}
		setTtsVoice(nextVoice);
		const voiceMark = markUserSelectedVoiceDelta(
			loadConfig()?.uiPreferences ?? existing?.uiPreferences,
			"ttsVoice",
		);
		// Provider changes are persisted immediately before this callback runs.
		// Read the current config through the same path so a static or asynchronously
		// fetched voice cannot write the render-time `existing` snapshot back over it.
		persistConfig({
			ttsVoice: nextVoice,
			...(voiceMark ? { uiPreferences: voiceMark } : {}),
		});
		debouncedLabSync();
	}
	function disableBridgeVoiceForBrowserSelection(): void {
		const bridgeCfg = loadLocalBridgeConfig();
		if (bridgeCfg.useLocalBridgeVoice) {
			saveLocalBridgeConfig({ ...bridgeCfg, useLocalBridgeVoice: false });
		}
	}

	function mapCustomVoiceErrorMessage(err: unknown): string {
		if (err instanceof CustomBrowserVoiceError) {
			switch (err.code) {
				case "unsupported":
				case "invalid_filename":
					return t("settings.customVoiceErrorUnsupported");
				case "too_large":
					return t("settings.customVoiceErrorTooLarge");
				case "invalid_model":
					return t("settings.customVoiceErrorInvalidModel");
				case "quota":
					return t("settings.customVoiceErrorQuota");
				default:
					return t("settings.customVoiceErrorFailed");
			}
		}
		return t("settings.customVoiceErrorFailed");
	}

	async function handleCustomVoiceFileChange(
		event: React.ChangeEvent<HTMLInputElement>,
	): Promise<void> {
		const file = event.target.files?.[0];
		event.target.value = "";
		if (!file) return;
		setCustomVoiceError("");
		setCustomVoiceNotice("");
		setCustomVoiceBusy(true);
		try {
			const saved = await uploadCustomBrowserVoiceModel(file);
			const storageKind = getCustomBrowserVoiceStorageKind();
			setCustomVoiceStorageKind(storageKind);
			await refreshCustomBrowserVoices();
			setCustomVoiceSpeakers((prev) => ({
				...prev,
				[saved.id]: saved.defaultSpeakerIndex,
			}));
			const selector = formatCustomBrowserVoiceId(
				saved.id,
				saved.defaultSpeakerIndex,
			);
			disableBridgeVoiceForBrowserSelection();
			setTtsProvider("pulip");
			setTtsVoice(selector);
			const voiceMark = markUserSelectedVoiceDelta(
				loadConfig()?.uiPreferences ?? existing?.uiPreferences,
				"ttsVoice",
			);
			persistConfig({
				ttsProvider: "pulip",
				ttsVoice: selector,
				...(voiceMark ? { uiPreferences: voiceMark } : {}),
			});
			setCustomVoiceNotice(
				storageKind === "bridge"
					? t("settings.customVoiceSavedBridge")
					: t("settings.customVoiceSavedOpfs"),
			);
		} catch (err) {
			Logger.warn("SettingsTab", "Custom browser voice upload failed", {
				fileName: file.name,
				error: err instanceof Error ? err.message : String(err),
			});
			setCustomVoiceError(mapCustomVoiceErrorMessage(err));
		} finally {
			setCustomVoiceBusy(false);
		}
	}

	async function handleCustomVoiceDelete(modelId: string): Promise<void> {
		setCustomVoiceError("");
		setCustomVoiceNotice("");
		try {
			await deleteCustomBrowserVoiceModel(modelId);
			await refreshCustomBrowserVoices();
			const parsed = parseCustomBrowserVoiceId(ttsVoice);
			if (parsed?.modelId === modelId) {
				persistTtsVoice(DEFAULT_PULIP_VOICE);
			}
			setCustomVoiceNotice(t("settings.customVoiceDeleted"));
		} catch (err) {
			Logger.warn("SettingsTab", "Custom browser voice delete failed", {
				modelId,
				error: err instanceof Error ? err.message : String(err),
			});
			setCustomVoiceError(t("settings.customVoiceErrorFailed"));
		}
	}

	async function handleCustomVoicePreview(
		model: CustomBrowserVoiceMetadata,
		speakerIdx: number,
		emotionOverride?: CustomBrowserVoiceEmotionPresetId,
	): Promise<void> {
		if (
			isPreviewing ||
			previewActiveRef.current ||
			previewSpeechSynthesisActiveRef.current ||
			previewAudioRef.current
		) {
			stopVoicePreview();
		}
		const runId = ++previewRunIdRef.current;
		previewActiveRef.current = true;
		setCustomVoiceError("");
		setCustomVoicePreviewingId(model.id);
		const selector = formatCustomBrowserVoiceId(model.id, speakerIdx);
		const presetId = resolveSupportedCustomVoiceEmotionPreset(
			model,
			emotionOverride ?? customVoiceEmotionPreset,
		);
		const emotion = model.supportsEmotion
			? CUSTOM_BROWSER_VOICE_EMOTION_PRESETS[presetId]
			: undefined;
		try {
			await speakPulipPreviewWithLipSync({
				text: getPreviewText(selector),
				voice: selector,
				locale: getLocale(),
				...(model.supportsEmotion ? { emotionPreset: presetId } : {}),
				...(emotion ? { emotion } : {}),
			});
		} catch (err) {
			if (previewRunIdRef.current === runId) {
				Logger.warn("SettingsTab", "Custom browser voice preview failed", {
					modelId: model.id,
					error: err instanceof Error ? err.message : String(err),
				});
				setCustomVoiceError(t("settings.customVoiceErrorInvalidModel"));
			}
		} finally {
			if (previewRunIdRef.current === runId) {
				previewActiveRef.current = false;
			}
			setCustomVoicePreviewingId((prev) => (prev === model.id ? null : prev));
		}
	}

	async function selectProfileTtsProvider(next: TtsProviderId) {
		if (next === "naia-local-voice") {
			await ensureLocalVoiceReady();
			return;
		}
		if (next === "pulip" || next === "browser") {
			disableBridgeVoiceForBrowserSelection();
		}
		setTtsProvider(next);
		setDynamicTtsVoices([]);
		const voiceMark = markUserSelectedVoiceDelta(
			loadConfig()?.uiPreferences ?? existing?.uiPreferences,
			"ttsVoice",
		);
		const updates: Record<string, unknown> = {
			ttsProvider: next,
			...(voiceMark ? { uiPreferences: voiceMark } : {}),
		};
		if (next === "pulip") {
			const nextVoice = isPulipVoiceSelector(ttsVoice)
				? ttsVoice
				: DEFAULT_PULIP_VOICE;
			setTtsVoice(nextVoice);
			updates.ttsVoice = nextVoice;
		} else if (next === "browser" && isPulipVoiceSelector(ttsVoice)) {
			setTtsVoice("");
			updates.ttsVoice = "";
		}
		persistConfig(updates);
	}
	function getPreviewText(_voice?: string): string {
		// 미리듣기 문장은 로케일이 정한다. 예전에는 여기서 언어를 보고 골랐는데,
		// 그러면 새 언어를 더할 때마다 이 함수를 고쳐야 하고 대개 잊는다.
		return t("settings.voicePreviewText");
	}

	function stopVoicePreview(): void {
		const wasPreviewActive = previewActiveRef.current;
		const wasSpeechSynthesisActive = previewSpeechSynthesisActiveRef.current;
		previewActiveRef.current = false;
		previewSpeechSynthesisActiveRef.current = false;
		previewRunIdRef.current += 1;
		if (wasPreviewActive) {
			cancelPulipPreviewLipSync();
		}
		if (wasSpeechSynthesisActive) {
			try {
				if (typeof window !== "undefined" && "speechSynthesis" in window) {
					window.speechSynthesis.cancel();
				}
			} catch {
				// best-effort cancel
			}
		}
		const audio = previewAudioRef.current;
		if (audio) {
			previewAudioRef.current = null;
			try {
				audio.onended = null;
				audio.onerror = null;
				audio.pause();
				audio.src = "";
			} catch {
				// best-effort cleanup
			}
		}
		setIsPreviewing(false);
		setCustomVoicePreviewingId(null);
	}

	async function playPreviewAudioElement(
		audio: HTMLAudioElement,
		runId: number,
	): Promise<void> {
		if (previewRunIdRef.current !== runId) return;
		previewAudioRef.current = audio;
		const finished = new Promise<void>((resolve) => {
			const done = () => {
				audio.removeEventListener("ended", done);
				audio.removeEventListener("error", done);
				audio.removeEventListener("pause", onPause);
				if (previewAudioRef.current === audio) {
					previewAudioRef.current = null;
				}
				resolve();
			};
			const onPause = () => {
				if (previewRunIdRef.current !== runId || audio.ended) {
					done();
				}
			};
			audio.addEventListener("ended", done, { once: true });
			audio.addEventListener("error", done, { once: true });
			audio.addEventListener("pause", onPause);
		});
		try {
			await audio.play();
		} catch (err) {
			if (previewAudioRef.current === audio) {
				previewAudioRef.current = null;
			}
			throw err;
		}
		if (previewRunIdRef.current !== runId) {
			try {
				audio.pause();
			} catch {
				// ignore
			}
			return;
		}
		await finished;
	}

	function speakBrowserSpeechSynthesisPreview(
		previewText: string,
		voiceId?: string,
		runId?: number,
	): Promise<void> {
		if (
			typeof window === "undefined" ||
			!("speechSynthesis" in window) ||
			typeof SpeechSynthesisUtterance === "undefined"
		) {
			throw new Error(t("webSpeech.synthesisUnsupported"));
		}
		if (runId !== undefined && previewRunIdRef.current !== runId) {
			return Promise.resolve();
		}
		if (previewSpeechSynthesisActiveRef.current) {
			window.speechSynthesis.cancel();
			previewSpeechSynthesisActiveRef.current = false;
		}
		const utter = new SpeechSynthesisUtterance(previewText);
		if (voiceId && typeof window.speechSynthesis.getVoices === "function") {
			const matched = window.speechSynthesis
				.getVoices()
				.find((v) => v.voiceURI === voiceId || v.name === voiceId);
			if (matched) {
				utter.voice = matched;
				if (matched.lang) utter.lang = matched.lang;
			}
		}
		return new Promise<void>((resolve) => {
			let settled = false;
			const finish = () => {
				if (settled) return;
				settled = true;
				if (runId === undefined || previewRunIdRef.current === runId) {
					previewSpeechSynthesisActiveRef.current = false;
				}
				resolve();
			};
			utter.onend = finish;
			utter.onerror = finish;
			previewSpeechSynthesisActiveRef.current = true;
			try {
				window.speechSynthesis.speak(utter);
			} catch (err) {
				previewSpeechSynthesisActiveRef.current = false;
				throw err;
			}
		});
	}

	async function speakBrowserPreview(
		previewText: string,
		voiceId?: string,
		providerOverride?: TtsProviderId,
		runId?: number,
	): Promise<void> {
		const activeProvider = providerOverride ?? ttsProvider;
		if (
			shouldUsePulipForBrowserTts({
				provider: activeProvider,
				locale: getLocale(),
				text: previewText,
				voice: voiceId,
			}) &&
			isPulipRuntimeSupported()
		) {
			const parsedCustom = parseCustomBrowserVoiceId(voiceId);
			const matchedModel = parsedCustom
				? customBrowserVoices.find((m) => m.id === parsedCustom.modelId)
				: undefined;
			const useCustomEmotion = Boolean(matchedModel?.supportsEmotion);
			const useBuiltinEmotion =
				!parsedCustom &&
				activeProvider === "pulip" &&
				pulipStatus.builtinSupportsEmotion === true;
			const activeEmotionPreset = useCustomEmotion
				? resolveSupportedCustomVoiceEmotionPreset(
						matchedModel,
						customVoiceEmotionPreset,
					)
				: useBuiltinEmotion
					? builtinPulipEmotionPreset
					: undefined;
			const emotion = activeEmotionPreset
				? CUSTOM_BROWSER_VOICE_EMOTION_PRESETS[activeEmotionPreset]
				: undefined;
			try {
				await speakPulipPreviewWithLipSync({
					text: previewText,
					voice: voiceId,
					locale: getLocale(),
					...(activeEmotionPreset ? { emotionPreset: activeEmotionPreset } : {}),
					...(emotion ? { emotion } : {}),
				});
			} catch (err) {
				if (runId !== undefined && previewRunIdRef.current !== runId) {
					return;
				}
				Logger.warn(
					"SettingsTab",
					"PulipTTS preview unavailable; falling back to speechSynthesis",
					{ error: err instanceof Error ? err.message : String(err) },
				);
				try {
					await speakBrowserSpeechSynthesisPreview(previewText, voiceId, runId);
				} catch {
					// best-effort fallback
				}
			}
			return;
		}
		await speakBrowserSpeechSynthesisPreview(previewText, voiceId, runId);
	}

	async function handleVoicePreview() {
		if (isPreviewing) {
			stopVoicePreview();
			return;
		}
		if (
			previewActiveRef.current ||
			previewSpeechSynthesisActiveRef.current ||
			previewAudioRef.current
		) {
			stopVoicePreview();
		}
		const runId = ++previewRunIdRef.current;
		previewActiveRef.current = true;
		setError("");
		setIsPreviewing(true);
		try {
			const modelMeta = (dynamicModels[provider] ?? []).find(
				(m) => m.id === model,
			);
			const isOmni = modelMeta?.capabilities.includes("omni") ?? false;

			const effectiveNaiaKey =
				naiaKey ||
				(usesWebAgentCore() && typeof localStorage !== "undefined"
					? localStorage.getItem("naia-remote-key")?.trim() ?? ""
					: "");

			// Resolve the effective TTS provider / voice / credentials, then
			// synthesize shell-side (#363). The agent's skill_tts was never a real
			// synthesizer, so preview routes through the same path as live voice.
			const resolvedProvider = resolveEffectiveTtsProvider(
				{ ttsProvider },
				effectiveNaiaKey || undefined,
			);

			let synthProvider: TtsProviderId;
			let synthVoice: string | undefined;

			if (resolvedProvider === "naia-local-bridge") {
				synthProvider = "naia-local-bridge";
				synthVoice = ttsVoice;
			} else if (isOmni && provider === "nextain") {
				const voiceName = voice || getDefaultVoiceForAvatar(existing?.vrmModel);
				synthProvider = "nextain";
				synthVoice = isKioskDemo()
					? KIOSK_DEMO_TTS_VOICE
					: voiceName === "hyunsu"
						? "ko-KR-Hyunsu:DragonHDLatestNeural"
						: "ko-KR-SunHi:DragonHDLatestNeural";
			} else {
				synthProvider = resolvedProvider;
				synthVoice =
					isKioskDemo() && synthProvider === "nextain"
						? KIOSK_DEMO_TTS_VOICE
						: ttsVoice;
			}

			if (synthProvider === "pulip" || synthProvider === "browser") {
				await speakBrowserPreview(
					getPreviewText(synthVoice),
					synthVoice,
					synthProvider,
					runId,
				);
				return;
			}

			if (synthProvider === "nextain" && !effectiveNaiaKey) {
				setError(t("settings.ttsPreviewLoginRequired"));
				return;
			}

			try {
				const { audioBase64 } = await synthesizeTts({
					text: getPreviewText(synthVoice),
					voice: synthVoice,
					provider: synthProvider,
					naiaKey: effectiveNaiaKey || undefined,
					gatewayUrl: LAB_GATEWAY_URL,
					vllmHost: existing?.vllmHost,
				});
				if (previewRunIdRef.current !== runId) return;
				const audioMime = audioBase64.startsWith("UklGR") ? "wav" : "mp3";
				const audio = new Audio(`data:audio/${audioMime};base64,${audioBase64}`);
				await playPreviewAudioElement(audio, runId);
			} catch (synthErr) {
				if (previewRunIdRef.current !== runId) return;
				if (synthProvider === "naia-local-bridge") {
					const fallbackProvider = resolveEffectiveTtsProvider(
						{ ttsProvider },
						effectiveNaiaKey || undefined,
						{ ignoreBridge: true },
					);
					if (fallbackProvider === "pulip" || fallbackProvider === "browser") {
						await speakBrowserPreview(
							getPreviewText(synthVoice),
							synthVoice,
							fallbackProvider,
							runId,
						);
						return;
					}
					if (
						fallbackProvider !== "naia-local-bridge" &&
						(fallbackProvider !== "nextain" || Boolean(effectiveNaiaKey))
					) {
						const { audioBase64 } = await synthesizeTts({
							text: getPreviewText(synthVoice),
							voice: synthVoice,
							provider: fallbackProvider,
							naiaKey: effectiveNaiaKey || undefined,
							gatewayUrl: LAB_GATEWAY_URL,
							vllmHost: existing?.vllmHost,
							skipBridgeVoice: true,
						});
						if (previewRunIdRef.current !== runId) return;
						const audioMime = audioBase64.startsWith("UklGR") ? "wav" : "mp3";
						const audio = new Audio(
							`data:audio/${audioMime};base64,${audioBase64}`,
						);
						await playPreviewAudioElement(audio, runId);
						return;
					}
				}
				if (
					isKioskDemo() &&
					typeof window !== "undefined" &&
					"speechSynthesis" in window &&
					typeof SpeechSynthesisUtterance !== "undefined"
				) {
					await speakBrowserPreview(
						getPreviewText(synthVoice),
						synthVoice,
						"browser",
						runId,
					);
					return;
				}
				throw synthErr;
			}
		} catch (err) {
			if (previewRunIdRef.current === runId) {
				setError(
					`${t("settings.ttsPreviewFailed")}: ${err instanceof Error ? err.message : String(err)}`,
				);
			}
		} finally {
			if (previewRunIdRef.current === runId) {
				previewActiveRef.current = false;
				setIsPreviewing(false);
			}
		}
	}

	function handleReset() {
		setShowResetConfirm(true);
	}

	async function executeReset() {
		setError("");
		try {
			await resetNaiaPersistedSettings();
		} catch (resetError) {
			setError(
				`${t("settings.saveFailed")}: ${resetError instanceof Error ? resetError.message : String(resetError)}`,
			);
			setShowResetConfirm(false);
			return;
		}
		clearSavedCamera();
		await invoke("reset_window_state").catch(() => {});
		if (resetClearHistory || usesWebAgentCore()) {
			useChatStore.getState().newConversation();
			resetGatewaySession().catch(() => {}); // agent skill_sessions(실 도구) — gateway 아님, 유지
			// (reset_gateway_data 제거됨 2026-06-12 — 죽은 gateway 데이터)
		}
		await setLocale("ko");
		document.documentElement.setAttribute("data-theme", "midnight");
		window.location.reload();
	}

	async function handleSttModelDownload(modelId: string) {
		setSttDownloading(modelId);
		setSttDownloadProgress(0);
		try {
			await invoke("download_stt_model", { modelId });
		} catch (e) {
			Logger.warn("Settings", "STT model download failed", {
				error: String(e),
			});
			setSttDownloading(null);
			setSttDownloadProgress(0);
		}
	}

	async function handleSttModelDelete(modelId: string) {
		// 내려받은 모델 디렉터리를 디스크에서 지운다. 다시 쓰려면 또 받아야
		// 하고 그것은 시간이 걸린다(UC-QUALITY-DESTRUCTIVE-AFFORDANCE).
		if (!globalThis.confirm(t("settings.deleteSttModelConfirm"))) return;
		try {
			await invoke("delete_stt_model", { modelId });
			// Refresh catalog
			const models = await invoke<SttModelInfo[]>("list_stt_models");
			setSttModels(models);
			// Clear selection if deleted model was selected
			if (sttModel === modelId) {
				setSttModel("");
			}
		} catch (e) {
			Logger.warn("Settings", "STT model delete failed", { error: String(e) });
		}
	}

	function handleSyncDialogApply() {
		if (!syncDialogOnlineConfig) return;
		const current = loadConfig();
		if (!current) return;
		const merged = { ...current, ...syncDialogOnlineConfig };
		saveConfig(merged);
		// Update local state from merged config
		if (merged.userName) setUserName(merged.userName);
		if (merged.agentName) setAgentName(merged.agentName);
		if (merged.honorific !== undefined) setHonorific(merged.honorific ?? "");
		if (merged.speechStyle) setSpeechStyle(merged.speechStyle);
		if (merged.persona) {
			const mergedFields = readPersonaFields(merged);
			setPersona(
				mergedFields
					? mergedFields.direct
					: (readUserPersona(merged) ?? DEFAULT_PERSONA),
			);
			setPersonaPersonality(mergedFields?.personality ?? "");
			setPersonaTone(mergedFields?.tone ?? "");
			setPersonaRules(mergedFields?.rules ?? "");
			setPersonaGreeting(mergedFields?.greeting ?? "");
		}
		if (merged.locale) setLocaleState(merged.locale);
		if (merged.theme) setTheme(resolveDisplayTheme(merged.theme));
		if (merged.sttProvider) setSttProvider(merged.sttProvider);
		if (merged.sttModel) setSttModel(merged.sttModel);
		if (merged.ttsEnabled !== undefined) setTtsEnabled(merged.ttsEnabled);
		if (merged.ttsVoice) setTtsVoice(merged.ttsVoice);
		if (merged.ttsProvider) setTtsProvider(merged.ttsProvider);
		setSyncDialogOpen(false);
		setSyncDialogOnlineConfig(null);
	}

	function savePersonaFields(overrides?: PersonaSaveOverrides) {
		try {
			savePersonaFieldsUnsafe(overrides);
		} catch {
			setPersonaSavedAt("");
			setPersonaSaveError(true);
		}
	}

	function savePersonaFieldsUnsafe(overrides?: PersonaSaveOverrides) {
		setPersonaSaveError(false);
		const failAsync = () => {
			setPersonaSavedAt("");
			setPersonaSaveError(true);
		};
		const cfg = loadConfig();
		if (!cfg) return;
		const disabled = overrides?.personaDisabled ?? personaDisabled;
		const stamp = new Date().toLocaleTimeString([], {
			hour: "2-digit",
			minute: "2-digit",
		});
		const fieldValues = {
			personality: overrides?.personality ?? personaPersonality,
			tone: overrides?.tone ?? personaTone,
			rules: overrides?.rules ?? personaRules,
			greeting: overrides?.greeting ?? personaGreeting,
			direct: overrides?.persona ?? persona,
		};
		const nameValue = (overrides?.agentName ?? agentName).trim();
		const draft = {
			agentName: nameValue || undefined,
			userName: (overrides?.userName ?? userName).trim() || undefined,
			honorific: (overrides?.honorific ?? honorific).trim() || undefined,
			speechStyle: overrides?.speechStyle ?? speechStyle,
			persona:
				composePersona({ ...fieldValues, agentName: nameValue }).trim() ||
				undefined,
			uiPreferences: ((cfg.uiPreferences ?? {}) as Record<string, unknown>),
		};
		// 끄면 성격에 해당하는 것을 파일에서 비운다. 값을 남겨두면 코어가
		// config.json 에서 그대로 조립해 프롬프트에 넣는다 — 셸에서만 끄는 것으로는
		// 부족하다. 에이전트는 페르소나가 없으면 아무것도 붙이지 않는다.
		// 이전 값은 별도 값에 백업해 두었다가 다시 켤 때 되돌린다.
		if (disabled) {
			const backed = backupPersonaForDisable({ ...draft, personaDisabled: false });
			// 사용자 글은 보존 키에도 남긴다(config.json persona 는 비운다).
			const syncedDisabled = syncEffectivePersona(
				{ ...cfg, ...backed },
				{ userPersona: draft.persona ?? "" },
			);
			const updated = {
				...syncedDisabled,
				uiPreferences: {
					...(syncedDisabled.uiPreferences ?? {}),
					b2cPersonaUpdatedAt: Date.now(),
				},
			};
			saveConfig(updated);
			writeNaiaConfig({
				...updated,
				uiPreferences: diffUiPreferencesDelta(
					cfg.uiPreferences,
					updated.uiPreferences,
				),
			} as unknown as Record<string, unknown>).catch(failAsync);
			if (getLocalBridgeToken()) {
				void pushMasterPersonaSettings(updated);
			}
			// 화면 값도 비운다. 저장 버튼이 낡은 값으로 되살리지 않게 한다.
			setUserName("");
			setHonorific("");
			setSpeechStyle("casual");
			setPersona("");
			setPersonaSavedAt(stamp);
			return;
		}
		const restored = restorePersonaAfterEnable({ ...draft, personaDisabled: false });
		// 끄기 전 백업에서 되돌아온 값이면 보존해 둔 항목 값으로 다시 맞춘다.
		const fromBackup = (restored.persona ?? "") !== (draft.persona ?? "");
		if (fromBackup) {
			const kept = readPersonaFields(cfg);
			if (kept) Object.assign(fieldValues, kept);
			else {
				fieldValues.personality = "";
				fieldValues.tone = "";
				fieldValues.rules = "";
				fieldValues.direct = restored.persona ?? "";
			}
			restored.persona =
				composePersona({
					...fieldValues,
					agentName: restored.agentName ?? "",
				}).trim() || undefined;
		}
		// config.json persona 는 "지금 쓰는 값"(카드가 켜져 있으면 카드 역할),
		// 입력 칸 값(항목별 값 + 조립 글)은 보존 키에 둔다.
		const withFields = withPersonaFields(
			{ ...cfg, ...restored },
			{ ...fieldValues, agentName: restored.agentName ?? "" },
		);
		const updated = {
			...withFields,
			uiPreferences: {
				...(withFields.uiPreferences ?? {}),
				b2cPersonaUpdatedAt: Date.now(),
			},
		};
		saveConfig(updated);
		writeNaiaConfig({
			...updated,
			uiPreferences: diffUiPreferencesDelta(
				cfg.uiPreferences,
				updated.uiPreferences,
				["b2cPersonaBackup"],
			),
		} as unknown as Record<string, unknown>).catch(failAsync);
		if (getLocalBridgeToken()) {
			void pushMasterPersonaSettings(updated);
		}
		// 백업에서 돌아온 값이면 화면에도 반영한다.
		setAgentName(restored.agentName ?? "");
		setUserName(restored.userName ?? "");
		setHonorific(restored.honorific ?? "");
		if (restored.speechStyle) setSpeechStyle(restored.speechStyle);
		setPersona(fieldValues.direct);
		setPersonaPersonality(fieldValues.personality);
		setPersonaTone(fieldValues.tone);
		setPersonaRules(fieldValues.rules);
		setPersonaGreeting(fieldValues.greeting);
		setPersonaSavedAt(stamp);
	}

	/** 항목들을 조립한 글. 기본 페르소나 글 그대로면 비운다(저장하지 않는다). */
	function assembledPersonaForSave(): string | undefined {
		const composed = composePersona({
			agentName: agentName.trim(),
			personality: personaPersonality,
			tone: personaTone,
			rules: personaRules,
			greeting: personaGreeting,
			direct: persona,
		}).trim();
		return composed && composed !== DEFAULT_PERSONA.trim() ? composed : undefined;
	}

	async function handleSave() {
		// Capture the selected ADK before the first await. Every persisted secret
		// and live update below must belong to this Apply operation's workspace.
		const applyAdkPath = getAdkPath();
		// Keep previous key when input is empty (password field UX).
		const resolvedApiKey = apiKey.trim() || existing?.apiKey || "";
		const isNextainProvider = provider === "nextain";
		if (isNextainProvider && !naiaKey) {
			setError(t("settings.naiaLoginRequiredBeforeSave"));
			return;
		}
		if (
			!isNextainProvider &&
			!isApiKeyOptional(provider) &&
			!resolvedApiKey &&
			!naiaKey
		) {
			setError(t("settings.apiKeyRequired"));
			return;
		}
		// An empty main model is an incomplete llmRoles.main the agent rejects
		// (vLLM has no default; discovery may not have answered yet).
		if (!model.trim()) {
			setError(t("settings.modelRequired"));
			return;
		}
		const defaultVrm = DEFAULT_AVATAR_MODEL;
		const savedAvatarProvider: AppConfig["avatarProvider"] = avatarProvider;
		const savedModelId =
			usesWebAgentCore() && provider === "webllm" && webModelStatus.model
				? webModelStatus.model
				: model;
		let newConfig: AppConfig = {
			...existing,
			provider,
			model: savedModelId,
			visionProvider: visionProvider || undefined,
			visionModel: visionModel.trim() || undefined,
			webAutoDefaultModel: usesWebAgentCore() ? false : existing?.webAutoDefaultModel,
			modelSortMode,
			apiKey: isNextainProvider ? "" : resolvedApiKey,
			naiaKey: naiaKey || undefined,
			naiaUserId: naiaUserId || undefined,
			locale,
			theme,
			vrmModel: vrmModel !== defaultVrm ? vrmModel : undefined,
			avatarProvider: savedAvatarProvider,
			nvaModel:
				savedAvatarProvider === "naia-video-avatar"
					? nvaModel || DEFAULT_NVA_MODEL // R6: 미지정이면 기본 번들
					: undefined,
			customVrms: customVrms.length > 0 ? customVrms : undefined,
			customBgs: customBgs.length > 0 ? customBgs : undefined,
			backgroundImage: backgroundImage || undefined,
			backgroundVideo: backgroundVideoFilename || undefined,
			sttProvider: sttProvider || undefined,
			sttModel: sttModel || undefined,
			// Legacy focus is not persisted; the profile configures voice services only.
			ttsEnabled,
			ttsVoice:
				isKioskDemo() && ttsProvider === "nextain"
					? KIOSK_DEMO_TTS_VOICE
					: ttsVoice,
			ttsProvider,
			persona: assembledPersonaForSave() || undefined,
			userName: userName.trim() || undefined,
			agentName: agentName.trim() || undefined,
			honorific: honorific.trim() || undefined,
			speechStyle,
			enableTools: isKioskDemo() ? KIOSK_DEMO_ENABLE_TOOLS : enableTools,
			thinkingLevel: isKioskDemo() ? KIOSK_DEMO_THINKING_LEVEL : thinkingLevel,
			enableThinking:
				(isKioskDemo() ? KIOSK_DEMO_THINKING_LEVEL : thinkingLevel) !== "off",
			...(isKioskDemo()
				? {
						environmentAwareness: KIOSK_DEMO_ENVIRONMENT_AWARENESS,
						environmentTerminalInput: KIOSK_DEMO_ENVIRONMENT_TERMINAL_INPUT,
					}
				: {}),
			gatewayUrl:
				enableTools &&
				gatewayUrl.trim() &&
				gatewayUrl.trim() !== DEFAULT_GATEWAY_URL
					? gatewayUrl.trim()
					: undefined,
			gatewayToken: gatewayToken.trim() || undefined,
			ollamaHost:
				provider === "ollama"
					? ollamaHost.trim() || undefined
					: existing?.ollamaHost,
			vllmHost:
				provider === "vllm" ? vllmHost.trim() || undefined : existing?.vllmHost,
			naiaLocalUrl: naiaLocalUrl.trim() || undefined,
			voice: isOmniModel(provider, savedModelId) ? voice : existing?.voice,
			sttInputDeviceId: sttInputDeviceId || undefined,
			ttsOutputDeviceId: ttsOutputDeviceId || undefined,
			// Memory settings
			memoryEmbeddingRevision: memoryEmbeddingRevision.trim() || undefined,
			memoryEmbeddingDimensions,
			memoryAdapter,
			memoryEmbeddingProvider,
			memoryOfflineModel:
				memoryEmbeddingProvider === "offline" ? memoryOfflineModel : undefined,
			memoryEmbeddingDevice:
				memoryEmbeddingProvider === "offline"
					? memoryEmbeddingDevice
					: undefined,
			memoryEmbeddingBaseUrl:
				memoryEmbeddingProvider === "vllm" ||
				memoryEmbeddingProvider === "ollama"
					? memoryEmbeddingBaseUrl || undefined
					: undefined,
			memoryEmbeddingApiKey:
				memoryEmbeddingProvider === "vllm" ||
				memoryEmbeddingProvider === "ollama"
					? memoryEmbeddingApiKey || undefined
					: undefined,
			memoryEmbeddingModel:
				memoryEmbeddingProvider === "vllm" ||
				memoryEmbeddingProvider === "ollama"
					? memoryEmbeddingModel || undefined
					: undefined,
			qdrantUrl:
				memoryAdapter === "qdrant" ? qdrantUrl || undefined : undefined,
			qdrantApiKey:
				memoryAdapter === "qdrant" ? qdrantApiKey || undefined : undefined,
		};
		const persistedConfig = loadConfig() ?? existing;
		// 전체 저장도 카드 규칙을 지킨다: 입력 칸 값은 보존 키로, config.json
		// persona 는 카드가 켜져 있으면 카드 역할로 쓴다.
		const personaBase = {
			...newConfig,
			personaDisabled,
			uiPreferences: persistedConfig?.uiPreferences,
		};
		newConfig = personaDisabled
			? syncEffectivePersona(personaBase)
			: withPersonaFields(personaBase, {
					agentName: agentName.trim(),
					personality: personaPersonality,
					tone: personaTone,
					rules: personaRules,
					greeting: personaGreeting,
					direct: persona,
				});
		if (!personaDisabled) {
			// 기본 글만 있으면 보존 키도 비운다(예전 동작과 같다).
			const kept = (assembledPersonaForSave() ?? "").trim();
			newConfig.uiPreferences = {
				...newConfig.uiPreferences,
				b2cUserPersona: kept,
			};
		}
		const personaChanged = hasPersonaSettingsChanged(persistedConfig, newConfig);
		if (personaChanged) {
			newConfig.uiPreferences = {
				...(newConfig.uiPreferences ?? {}),
				b2cPersonaUpdatedAt: Date.now(),
			};
		}
		if (ttsVoice !== (existing?.ttsVoice ?? "")) {
			const voiceMark = markUserSelectedVoiceDelta(
				newConfig.uiPreferences,
				"ttsVoice",
			);
			if (voiceMark) {
				newConfig.uiPreferences = {
					...(newConfig.uiPreferences ?? {}),
					...voiceMark,
				};
			}
		}
		const persistedMainRole = persistedConfig
			? readConfiguredLlmRoles(persistedConfig).main
			: undefined;
		const mainProviderUnchanged = persistedMainRole?.provider === provider;
		const mainRole: LlmRoleConfig = {
			provider,
			model: savedModelId,
						...(mainProviderUnchanged &&
			persistedMainRole?.credentialRef !== undefined
				? { credentialRef: persistedMainRole.credentialRef }
				: {}),
			...(mainProviderUnchanged && persistedMainRole?.baseUrl !== undefined
				? { baseUrl: persistedMainRole.baseUrl }
				: {}),
		};
		// 저장은 main 역할만 정본으로 갱신한다. 보조·전문가·기억 역할 편집기는
		// 제거됐고(에픽 #589), 옛 config 의 해당 역할 필드는 roles.ts 가 무손실로 보존한다.
		newConfig = writeMainModelSelection(newConfig, mainRole, persistedConfig ?? newConfig);
		if (persistedConfig?.llmRoles?.sub || persistedConfig?.subLlmProvider) {
			newConfig = writeConfiguredLlmRole(newConfig, "sub", readConfiguredLlmRoles(persistedConfig).sub!);
		}
		try {
			await saveConfigSecure(newConfig);
			// Agent reload resolves credentials from its OS-backed store. Commit all
			// selected credentials before asking it to rebuild provider or memory
			// runtimes, otherwise a newly selected account can fail only on first save.
			const credentialWrites: Promise<void>[] = [];
			if (resolvedApiKey) {
				credentialWrites.push(
					writeAgentKeyStrictAtPath(
						newConfig.provider,
						"apiKey",
						resolvedApiKey,
						applyAdkPath,
					).catch(() => {}),
				);
			}
			if (naiaKey) {
				credentialWrites.push(
					writeAgentKeyStrictAtPath(
						newConfig.provider,
						"naiaKey",
						naiaKey,
						applyAdkPath,
					).catch(() => {}),
				);
			}
			if (newConfig.memoryEmbeddingApiKey) {
				credentialWrites.push(
					writeAgentSecretAtPath(
						"NAIA_MEMORY_EMBED_API_KEY",
						newConfig.memoryEmbeddingApiKey,
						applyAdkPath,
					),
				);
			}
			if (newConfig.qdrantApiKey) {
				credentialWrites.push(
					writeAgentSecretAtPath(
						"NAIA_MEMORY_QDRANT_API_KEY",
						newConfig.qdrantApiKey,
						applyAdkPath,
					),
				);
			}
			if (newConfig.memoryLlmApiKey) {
				credentialWrites.push(
					writeAgentSecretAtPath(
						"NAIA_MEMORY_LLM_API_KEY",
						newConfig.memoryLlmApiKey,
						applyAdkPath,
					),
				);
			}
			await Promise.all(credentialWrites);
			// Also persist to naia-settings/config.json so ADK reload restores the same settings.
			// The success badge below is only reachable after the native write and
			// agent reload request have completed.
			await writeNaiaConfigAtPath(
				newConfig as unknown as Record<string, unknown>,
				applyAdkPath,
			);
			if (personaChanged && getLocalBridgeToken()) {
				void pushMasterPersonaSettings(newConfig);
			}
		} catch (saveError) {
			setError(
				`${t("settings.saveFailed")}: ${saveError instanceof Error ? saveError.message : String(saveError)}`,
			);
			return;
		}
		// Push webhook URLs + Discord defaults to the agent (#260). Replaces
		// per-chat_request webhook field transmission with a one-shot config
		// update so credentials don't appear in every stdio frame.
		void sendNotifyConfig(
			{
				slackWebhookUrl: newConfig.slackWebhookUrl,
				googleChatWebhookUrl: newConfig.googleChatWebhookUrl,
			},
			applyAdkPath,
		);
		// Naia account credentials are synced separately via sendAuthUpdate.
		// Empty provider API keys clear the corresponding agent cache entry.
		void sendCredsUpdate(
			{
				keys:
					newConfig.provider && !isNextainProvider
						? { [newConfig.provider]: newConfig.apiKey ?? "" }
						: {},
				ttsKeys: {},
				gatewayToken: newConfig.gatewayToken ?? "",
			},
			applyAdkPath,
		);
		await setLocale(locale);
		setAvatarModelPath(vrmModel);
		setAvatarBackgroundImage(backgroundImage);
		setSavedVrmModel(vrmModel);
		setSaved(true);
		setTimeout(() => setSaved(false), 2000);

		// (gateway sync 제거됨 2026-06-12 — gateway.json 미사용 죽은 경로. config 영속=naia-settings, memory 설정=다른 세션 재설계.)

		// Auto-sync to Lab if connected
		if (naiaKey && naiaUserId) {
			pushConfigToLab(naiaKey, naiaUserId, newConfig);
		}
	}

	const activeBrainModel =
		usesWebAgentCore() && provider === "webllm" && webModelStatus.model
			? webModelStatus.model
			: model;
	const providerModels = useMemo<LlmModelMeta[]>(() => {
		const base = dynamicModels[provider] ?? [];
		if (base.length > 0) return base;
		if (usesWebAgentCore() && provider === "webllm") {
			return (
				getLlmProvider("webllm")?.models ??
				WEB_LLM_MODEL_IDS.map((id) => ({
					id,
					label: formatWebLlmModelLabel(id),
					capabilities: ["llm"],
				}))
			);
		}
		return base;
	}, [dynamicModels, provider]);
	const availableProviderModels = useMemo(
		() =>
			provider === "nextain"
				? providerModels.filter((candidate) => !candidate.comingSoon)
				: providerModels,
		[provider, providerModels],
	);
	const displayedProviderModels = useMemo(
		() =>
			provider === "nextain"
				? sortModels(availableProviderModels, modelSortMode)
				: availableProviderModels,
		[provider, availableProviderModels, modelSortMode],
	);
	// 선택기 숨김 규칙 (에픽 #589 할 일 2): 고를 수 있는 대화 모델이 하나뿐이면 모델
	// 선택기를 그리지 않는다. 판정은 등록부(표시용 모델 목록)로 한다. ollama 는 동적
	// datalist 라 별도 처리하므로 제외한다. 나이아가 게이트웨이에서 단일 모델로 줄면
	// 이 규칙이 자동으로 선택기를 숨기고 그 하나만 정적 텍스트로 보여 준다.
	const selectableProviderModels = displayedProviderModels.filter(
		(candidate) => !candidate.capabilities.includes("asr"),
	);
	const hideModelPicker =
		isKioskDemo() ||
		(provider !== "ollama" && shouldHideModelPicker(displayedProviderModels));
	const singleProviderModel = selectableProviderModels[0];
	// A config event can hydrate an empty legacy model after discovery finished.
	// Keep the hidden control's actual value aligned with its displayed choice.
	useEffect(() => {
		if (
			!isKioskDemo() &&
			hideModelPicker &&
			singleProviderModel &&
			model !== singleProviderModel.id
		) {
			setModel(singleProviderModel.id);
		}
	}, [hideModelPicker, singleProviderModel?.id, model]);

	const selectedModelMeta = availableProviderModels.find(
		(m) => m.id === activeBrainModel,
	);
	const renderModelPrice = (usd: number) => {
		const amount = formatModelPrice(usd, t);
		return usesWebAgentCore() ? <span className="credit-amount">{amount}</span> : amount;
	};
	const hasSelectedModel = Boolean(selectedModelMeta);
	const selectedOllamaPullCandidate = ollamaModelPolicy?.candidates.find(
		(candidate) => candidate.tag === ollamaPullTag,
	);
	const ollamaPullActive = ["preflight", "pulling", "verifying"].includes(
		ollamaPullSnapshot?.state ?? "",
	);
	const ollamaPullPolicyReady = Boolean(
		ollamaModelPolicy &&
			ollamaModelPolicy.pullStartPolicy === "user_confirmed_exact_tag" &&
			ollamaModelPolicy.diskSpaceMultiplier !== null &&
			ollamaModelPolicy.modelStoreOverride !== null &&
			ollamaModelPolicy.modelStoreAvailableBytes !== null &&
			selectedOllamaPullCandidate &&
			selectedOllamaPullCandidate.minimumFreeBytes !== null,
	);
	const canStartOllamaModelPull = Boolean(
		provider === "ollama" &&
			isManagedOllamaHost(ollamaHost) &&
			ollamaRuntime?.serverState === "ready_managed" &&
			selectedOllamaPullCandidate &&
			ollamaPullPolicyReady &&
			!ollamaPullActive &&
			!ollamaPullBusy,
	);
	const currentOllamaPullError =
		ollamaPullError ?? ollamaPullSnapshot?.error ?? null;
	const isSelectedOmni =
		selectedModelMeta?.capabilities.includes("omni") ?? false;
	const modelIdLower = activeBrainModel?.toLowerCase() ?? "";
	const isSelectedAsr =
		(selectedModelMeta?.capabilities.includes("asr") ?? false) ||
		(provider === "vllm" &&
			(modelIdLower.includes("asr") || modelIdLower.includes("whisper")));
	// #365 capability-driven slots: derive which external voice slots to show
	// from the model's declared capabilities (gateway SoT) instead of scattered
	// omni/asr booleans. Fold the vllm ASR runtime pattern into the capability
	// set so the manifest is the single source for slot gating (omni → voice
	// in+out covered, section hidden; ASR → STT covered, TTS external; text-only
	// → both external). Extensible to image/video/avatar supplements.
	const baseCapabilities: ModelCapability[] =
		isSelectedAsr && !(selectedModelMeta?.capabilities.includes("asr") ?? false)
			? [...(selectedModelMeta?.capabilities ?? []), "asr"]
			: (selectedModelMeta?.capabilities ?? []);
	// #2 / FR-VRAM.2: local GPU tier is a budget/candidate signal only. It must
	// not hide external STT/TTS slots until a runtime manager reports actual
	// readiness; otherwise the UI would imply local services are already running.
	// FR-3(2026-07-02): 로그인 안 되어 있으면 로컬 프로파일은 비활성으로 취급한다.
	// 위젯 disabled 만으로는 부족 — 로그아웃 후에도 config 의 localGpuTier 가 남아
	// activeLocalTier 가 truthy 가 되면 요약/추천 배지가 로컬을 반영해 게이트가 샌다.
	// 설정값(config)은 남겨 재로그인 시 복원되지만, 파생 활성상태는 로그인에 종속시킨다.
	const configuredLocalTier = resolveActiveTier(localGpuTier, detectedVramGb);
	const activeLocalTier = naiaKey ? configuredLocalTier : null;
	// 배타 티어(8G)면 focus 로 실제 로컬 capability 를 해소(llm | avatar | both). 비배타면 전부.
	const effectiveAvatarProvider = avatarProvider;
	// FR-VRAM.4: tier 가 VRAM 예산 내에서 로컬 추천할 슬롯(숨김 아님 — 추천만).
	const effectiveCapabilities: ModelCapability[] = baseCapabilities;
	const capabilitySlots = deriveSettingsSlots(effectiveCapabilities);
	const omniVoices = selectedModelMeta?.voices;
	// S-SLOT 게이트(FR-SLOT.1) — naiaKey 존재 = naia(크레딧 접근), 부재 = byo.
	// GPU·localGpuTier 무관(R1-3). "Naia"는 provider 아닌 접근 유형.
	const gateMode: GateMode = deriveGate(!!naiaKey);
	// 슬롯 오버뷰 = **적용(applied) 상태**(라이브). 피커/셀렉터는 스테이징(React state)이고
	// "적용"(handleSave)이 스테이징→적용으로 커밋한다. 그래서 요약은 loadConfig() 을 읽는다.
	const appliedCfg = loadConfig();
	const appliedEffectiveAvatarProvider = effectiveAvatarProviderFromConfig(
		appliedCfg,
		detectedVramGb,
	);
	const slotSnapshot = readSlots(appliedCfg ?? ({} as AppConfig));

	const SLOT_LABEL_KEYS: Record<SlotId, string> = {
		main: "settings.slot.slotMain",
		sub: "settings.slot.slotSub",
		embedding: "settings.slot.slotEmbedding",
		stt: "settings.slot.slotStt",
		tts: "settings.slot.slotTts",
		avatar: "settings.slot.slotAvatar",
	};
	// 로컬 서비스 슬롯(음성/아바타)의 실시간 상태 — facade health 로 판정.
	// null = 로컬 서비스 아님(cloud/미해당) → 배지 없음. "running" = 백엔드 응답,
	// "starting" = 로컬로 선택됐으나 facade 미가동/미응답(기동 중 또는 좀비로 안 붙음).
	function slotLiveStatus(
		id: SlotId,
	): "running" | "starting" | "blocked" | "error" | null {
		if (id === "tts") {
			if (isKioskDemo() || usesWebAgentCore()) return null;
			if (slotSnapshot.tts.provider !== "naia-local-voice") return null;
			if (voxcpm2Installation?.canStart === false) return "blocked";
			return cascadeHealth?.tts_enabled && cascadeHealth.tts
				? "running"
				: "starting";
		}
		if (id === "avatar") {
			if (appliedEffectiveAvatarProvider !== "naia-video-avatar") return null;
			if (nvaLoadError) return "error";
			return nvaRendererActive ? "running" : "starting";
		}
		return null;
	}

	function slotValueDisplay(id: SlotId): string {
		switch (id) {
			case "main": {
				const effectiveMainModel =
					usesWebAgentCore() &&
					(slotSnapshot.main.provider === "webllm" || provider === "webllm") &&
					webModelStatus.model
						? webModelStatus.model
						: slotSnapshot.main.model || activeBrainModel || "—";
				return `${slotSnapshot.main.provider || "—"} / ${effectiveMainModel}`;
			}
			case "sub":
				return slotSnapshot.sub.provider && slotSnapshot.sub.provider !== "none"
					? `${slotSnapshot.sub.provider}${slotSnapshot.sub.model ? ` / ${slotSnapshot.sub.model}` : ""}`
					: t("settings.slot.notSet");
			case "embedding":
				return slotSnapshot.embedding.provider &&
					slotSnapshot.embedding.provider !== "none"
					? `${slotSnapshot.embedding.provider}${slotSnapshot.embedding.model ? ` / ${slotSnapshot.embedding.model}` : ""}`
					: t("settings.slot.notSet");
			case "stt":
				return slotSnapshot.stt.provider
					? String(slotSnapshot.stt.provider)
					: t("settings.slot.notSet");
			case "tts":
				if (usesWebAgentCore()) {
					if (ttsProvider === "pulip") {
						return t("settings.pulipTtsProviderName");
					}
					if (ttsProvider === "browser") {
						return t("webSpeech.synthesisProvider");
					}
					if (ttsProvider === "naia-local-bridge") {
						return (
							getTtsProviderMeta("naia-local-bridge")?.name ??
							"NAIA Local Bridge TTS"
						);
					}
					return "Naia Cloud TTS";
				}
				return slotSnapshot.tts.provider
					? String(slotSnapshot.tts.provider)
					: t("settings.slot.notSet");
			case "avatar": {
				// 슬롯 = 적용된(라이브) 시각 아바타. readSlots 의 avatar 는 레거시 liveProvider
				// (마이그레이션이 비움)를 읽어 항상 "미설정"으로 뜨므로, 여기선 적용된 config
				// (appliedCfg.avatarProvider + nvaModel/vrmModel)를 직접 표시한다. 경로면 basename 만.
				const bare = (v: string) => v.split(/[/\\]/).filter(Boolean).pop() ?? v;
				const ap = appliedEffectiveAvatarProvider;
				if (ap === "naia-video-avatar") {
					const displayNva = appliedCfg?.nvaModel
						? resolveNvaDisplayLabel(appliedCfg.nvaModel, {
								entries: naiaNvas,
								locale,
								manifests: nvaManifestMetaByName,
								characterThemes: readCharacterThemes(
									(appliedCfg ?? existing)?.uiPreferences?.b2cNvaThemes,
								),
								characterCards: readCharacterLibrary(
									(appliedCfg ?? existing)?.uiPreferences?.b2cCardLibrary,
								),
							})
						: "";
					return `${t("settings.avatarProviderVideo")}${displayNva ? ` / ${displayNva}` : ""}`;
				}
				if (ap === "vrm") {
					return `${t("settings.avatarProviderVrm")}${appliedCfg?.vrmModel ? ` / ${bare(appliedCfg.vrmModel)}` : ""}`;
				}
				return t("settings.slot.notSet");
			}
		}
	}

	// FR-SLOT.3 / R2-1: naia 게이트에서 "Gemini 기본값 적용" — 미설정 슬롯에 비파괴 적용.
	function handleApplyNaiaDefaults() {
		if (!naiaKey) {
			setError(t("settings.naiaLoginRequiredFirst"));
			startLabLogin();
			return;
		}
		const current = loadConfig();
		if (!current) return;
		const rawNext = applyNaiaSlotDefaults(current, catalogModels.current);
		const resolvedWebTtsProvider =
			current.ttsProvider === "naia-local-bridge" ||
			current.ttsProvider === "pulip" ||
			current.ttsProvider === "browser" ||
			current.ttsProvider === "nextain"
				? current.ttsProvider
				: ("pulip" as const);
		const resolvedWebTtsVoice =
			resolvedWebTtsProvider === "pulip"
				? isPulipVoiceSelector(current.ttsVoice)
					? current.ttsVoice
					: DEFAULT_PULIP_VOICE
				: rawNext.ttsVoice;
		const next = isKioskDemo()
			? {
					...rawNext,
					ttsProvider: "nextain" as const,
					ttsVoice: KIOSK_DEMO_TTS_VOICE,
				}
			: usesWebAgentCore()
				? {
						...rawNext,
						ttsProvider: resolvedWebTtsProvider,
						...(resolvedWebTtsProvider === "pulip"
							? { ttsVoice: resolvedWebTtsVoice }
							: {}),
					}
				: rawNext;
		saveConfig(next);
		void writeNaiaConfig(next as unknown as Record<string, unknown>);
		setProvider(next.provider);
		setModel(next.model);
		if (isKioskDemo()) {
			setTtsProvider("nextain");
			setTtsVoice(KIOSK_DEMO_TTS_VOICE);
		} else if (usesWebAgentCore()) {
			setTtsProvider(resolvedWebTtsProvider);
			if (resolvedWebTtsProvider === "pulip" && resolvedWebTtsVoice) {
				setTtsVoice(resolvedWebTtsVoice);
			}
		}
		// 보조·기억 역할 편집기는 제거됨(에픽 #589) — main 슬롯만 스테이징에 반영한다.
		if (next.memoryEmbeddingProvider)
			setMemoryEmbeddingProvider(next.memoryEmbeddingProvider);
	}
	const capabilityStatus = [
		capabilitySlots.coversVoiceInput
			? t("settings.engineVoiceInputCovered")
			: t("settings.engineVoiceInputExternal"),
		capabilitySlots.coversVoiceOutput
			? t("settings.engineVoiceOutputCovered")
			: t("settings.engineVoiceOutputExternal"),
		capabilitySlots.coversVision
			? t("settings.engineVisionCovered")
			: t("settings.engineVisionExternal"),
	];
	// Ref-audio (voice clone) applies ONLY to naia-omni sessions (naia-* omni
	// models or a local vllm-omni server). VoxCPM2 local/bridge voice cloning is
	// retired from service UI. Gemini Live is omni too but has no voice-clone
	// surface, so mounting RefAudioSection there just 404s on GET /v1/ref-audio.
	const webGpuVoiceRefActive =
		ENABLE_WEBGPU_VOXCPM2_UI &&
		usesWebAgentCore() &&
		!isKioskDemo() &&
		webGpuVoxCpm2Enabled &&
		checkWebGpuVoxCpm2Eligibility({ activeLlmProvider: provider }).allowed;
	const isOmniWebVoice =
		isSelectedOmni || isOmniModel(provider, activeBrainModel ?? "");
	const webRefAudio =
		usesWebAgentCore() && !isKioskDemo() && (isOmniWebVoice || webGpuVoiceRefActive);
	const isWebSignedIn = Boolean(naiaKey) || isWebAuthenticated();
	const supportsRefAudio = usesWebAgentCore()
		? webGpuVoiceRefActive || (webRefAudio && isWebSignedIn)
		: isSelectedOmni &&
			(modelIdLower.startsWith("naia-") || provider === "vllm");
	const manualUrl = `${getNaiaWebBaseUrl()}/${locale}/manual`;

	const proactiveSpeechSettings: ProactiveSpeechSettings = {
		profile: existing?.proactiveSpeechProfile ?? "disabled",
		timezone:
			existing?.proactiveSpeechTimezone ??
			Intl.DateTimeFormat().resolvedOptions().timeZone ??
			"UTC",
		idleMs: existing?.proactiveSpeechIdleMs,
		intervalMs: existing?.proactiveSpeechIntervalMs,
		bgmAutoPlay: existing?.proactiveSpeechBgmAutoPlay,
		weatherConsented: existing?.proactiveSpeechWeatherConsented,
		weatherLatitude: existing?.proactiveSpeechWeatherLatitude,
		weatherLongitude: existing?.proactiveSpeechWeatherLongitude,
		knowledgeScope: existing?.proactiveSpeechKnowledgeScope,
	};
	const saveProactiveSpeechSettings = async (
		settings: ProactiveSpeechSettings,
	): Promise<boolean> => {
		const current = loadConfig();
		if (!current) return false;
		const next: AppConfig = {
			...current,
			proactiveSpeechProfile: settings.profile,
			proactiveSpeechPermitted:
				settings.profile === "disabled"
					? false
					: (current.proactiveSpeechPermitted ?? false),
			proactiveSpeechTimezone: settings.timezone,
			proactiveSpeechIdleMs: settings.idleMs,
			proactiveSpeechIntervalMs: settings.intervalMs,
			proactiveSpeechBgmAutoPlay: settings.bgmAutoPlay,
			proactiveSpeechWeatherConsented: settings.weatherConsented,
			proactiveSpeechWeatherLatitude: settings.weatherLatitude,
			proactiveSpeechWeatherLongitude: settings.weatherLongitude,
			proactiveSpeechKnowledgeScope: settings.knowledgeScope,
		};
		window.dispatchEvent(new CustomEvent("naia-proactive-profile-changing"));
		const persisted = await writeNaiaUiConfig(
			next as unknown as Record<string, unknown>,
		);
		if (!persisted) {
			await configureSpeechProfile({
				profile: "disabled",
				timezone: settings.timezone,
				weatherConsented: false,
			});
			return false;
		}
		saveConfig(next);
		const disabled = await configureSpeechProfile({
			profile: "disabled",
			timezone: settings.timezone,
			weatherConsented: false,
		});
		if (!disabled) return false;
		if (!next.proactiveSpeechPermitted || settings.profile === "disabled") {
			return true;
		}
		return configureSpeechProfile(toSpeechProfileCommandInput(settings));
	};
	const sttNeedsLocalModel =
		sttProvider === "vosk" || sttProvider === "whisper";

	// Both tabs edit the same saved preferences. Only the visible controls differ.
	const renderHearing = () => (
		<>
					{/* STT — 항상 노출(사용자 결정 2026-07-02): omni 내장 모델이어도 외부/로컬
							    STT를 옵션으로 열어둔다. 로컬 Whisper 등이 무료 STT 대비 정확도·프라이버시
							    이점(free 대비 우위). capability(needsExternalStt)는 이제 '숨김'이 아니라
							    omni일 때 '선택' 안내로만 반영. */}
					{
						<>
							{/* omni 등 음성 내장 모델일 때: STT는 '선택'임을 안내(숨기지 않음). */}
							{!capabilitySlots.needsExternalStt && (
								<div
									className="settings-field"
									data-testid="stt-omni-optional-hint"
								>
									<span className="settings-hint">
										{t("settings.sttOmniOptionalHint")}
									</span>
								</div>
							)}
							{/* Voice status summary — 외부 STT가 실제 필요한(텍스트 모델) 경우에만 설정
									    진행 사다리를 표시. omni는 STT가 '선택'이라(위 안내로 충분) sttProvider
									    기본값("nextain")과 무관하게 숨김 — "STT 설정 필요"가 '선택' 안내와 모순 방지. */}
							{capabilitySlots.needsExternalStt && (
								<div
									className="settings-field"
									data-testid="voice-status-summary"
									style={{
										fontSize: scaledFontSize(16),
										lineHeight: 1.6,
									}}
								>
									{!sttProvider && (
										<div>{t("settings.voiceStatusSttNeeded")}</div>
									)}
									{sttProvider && sttNeedsLocalModel && !sttModel && (
										<div>{t("settings.voiceStatusModelNeeded")}</div>
									)}
									{sttProvider &&
										(!sttNeedsLocalModel || sttModel) &&
										!ttsEnabled && <div>{t("settings.voiceStatusTtsOff")}</div>}
									{sttProvider &&
										(!sttNeedsLocalModel || sttModel) &&
										ttsEnabled && (
											<div style={{ color: "var(--sage)" }}>
												{t("settings.voiceStatusReady")}
											</div>
										)}
								</div>
							)}

							{/* STT Provider */}
							<div
								className="settings-field"
								data-testid="stt-provider-section"
							>
								<label>{t("settings.sttProvider")}</label>
								{usesWebAgentCore() ? (
									<>
										<select
											data-testid="web-stt-provider-select"
											value={sttProvider ? "web-speech" : ""}
											data-usage-event="settings-tab.set-stt-provider-72.select"
											disabled={!isWebSpeechAvailable()}
											onChange={(e) => {
												const next = e.target.value as SttProviderId;
												setSttProvider(next);
												setSttModel("");
												persistConfig({ sttProvider: next, sttModel: "" });
											}}

										>
											<option value="web-speech">
												{t("webSpeech.recognitionProvider")}
											</option>
											<option value="">{t("settings.sttNone")}</option>
										</select>
										{!isWebSpeechAvailable() && (
											<div
												className="settings-hint"
												data-testid="web-stt-unsupported-hint"
											>
												{t("webSpeech.recognitionUnsupported")}
											</div>
										)}
									</>
								) : (
									<select
										value={sttProvider}
										onChange={(e) => {
											const next = e.target.value as SttProviderId;
											setSttProvider(next);
											setSttModel("");
											persistConfig({ sttProvider: next, sttModel: "" });
										}}
									>
										<option value="">{t("settings.sttNone")}</option>
										{listSttProviders().map((p) => (
											<option
												key={p.id}
												value={p.id}
												disabled={p.requiresNaiaKey && !naiaKey}
											>
												{p.name}
												{p.pricing ? ` - ${ttsPricingLabel(p)}` : ""}
												{p.requiresNaiaKey && !naiaKey
													? ` (${t("settings.ttsNaiaRequired")})`
													: ""}
											</option>
										))}
									</select>
								)}
							</div>
							{/* STT Model — current selection + manage button (offline engines only) */}
							{/* vLLM ASR: endpoint URL + ASR model picker */}
							{sttProvider === "vllm" && (
								<>
									<div className="settings-field">
										<label>vLLM STT Host</label>
										<input
											type="text"
											value={vllmSttHost}
											onChange={(e) => {
												setVllmSttHost(e.target.value);
												if (existing)
													saveConfig({
														...existing,
														vllmSttHost: e.target.value,
													});
											}}
											placeholder={DEFAULT_VLLM_HOST}
										/>
									</div>
									{(() => {
										const asrModels = vllmSttModels;
										if (asrModels.length === 0)
											return (
												<div className="settings-field">
													<span className="settings-hint">
														{t("general.asrLoading")}
													</span>
												</div>
											);
										return (
											<div className="settings-field">
												<label>{t("general.asrName")}</label>
												<select
													value={existing?.vllmSttModel ?? ""}
													data-usage-event="settings-tab.save-config-73.select"
													onChange={(e) => {
														if (existing)
															saveConfig({
																...existing,
																vllmSttModel: e.target.value,
															});
													}}
												>
													{asrModels.map((m) => (
														<option key={m.id} value={m.id}>
															{m.label}
														</option>
													))}
												</select>
											</div>
										);
									})()}
								</>
							)}

							{(sttProvider === "vosk" || sttProvider === "whisper") && (
								<div className="settings-field">
									<label>{t("settings.sttCurrentModel")}</label>
									<div
										style={{
											display: "flex",
											alignItems: "center",
											gap: "8px",
										}}
									>
										<span style={{ fontSize: "0.9em" }}>
											{sttModel
												? (sttModels.find((m) => m.modelId === sttModel)
														?.modelName ?? sttModel)
												: "—"}
										</span>
										<button data-track-id="web.settings-tab.select-stt"
											type="button"
											className="onboarding-next-btn"

											data-usage-event="settings-tab.set-stt-model-modal-open-74.click"
											onClick={() => setSttModelModalOpen(true)}
										>
											{t("settings.sttManageModels")}
										</button>
									</div>
								</div>
							)}
						</>
					}

		</>
	);
	const renderSlots = () => (
		<>
					<div className="settings-field" data-testid="slot-groups">
						<label>{t("settings.slot.groups")}</label>
						<div className="settings-hint">{t("settings.slot.groupsHint")}</div>
						<div
							style={{
								display: "grid",
								gap: 12,
								marginTop: 8,
							}}
						>
							{SLOT_GROUPS.filter((group) => group.id !== "avatar").map(
								(group) => (
									<div
										key={group.id}
										data-testid={`slot-group-${group.id}`}
										className="settings-card"
									>
										<span className="settings-card-title">
											{t(group.labelKey as TranslationKey)}
										</span>
										<div className="settings-summary-grid">
											{group.slots.map((sid) => (
												<div
													key={sid}
													data-testid={`slot-${sid}`}
													className="settings-summary-row"
												>
													<span className="settings-summary-key">
														{t(SLOT_LABEL_KEYS[sid] as TranslationKey)}
													</span>
													{/* 슬롯 값 = 현재 상태만. 티어 추천은 아래 전용 '추천' 블록에서만
												    표시(사용자 요구: "슬롯은 현재 상태를 보여줘야해" — 상태/추천 분리). */}
													<span className="settings-summary-value">
														{slotValueDisplay(sid)}
														{(() => {
															const st = slotLiveStatus(sid);
															if (!st) return null;
															return (
																<span
																	data-testid={`slot-status-${sid}`}
																	style={{
																		marginLeft: 6,
																		fontSize: "0.85em",
																		color:
																			st === "running"
																				? "var(--success-color, #3fb950)"
																				: st === "error" || st === "blocked"
																					? "var(--error-color, #f85149)"
																					: "var(--warning-color, #d29922)",
																	}}
																>
																	{st === "running"
																		? `● ${t("settings.slotStatusRunning")}`
																		: st === "error"
																			? `✕ ${t("settings.slotStatusError")}`
																			: st === "blocked"
																				? `! ${t("settings.slotStatusInstallRequired")}`
																				: `◌ ${t("settings.slotStatusStarting")}`}
																</span>
															);
														})()}
													</span>
												</div>
											))}
										</div>
										<div
											style={{
												display: "flex",
												gap: 8,
												marginTop: 8,
												flexWrap: "wrap",
											}}
										>
											{group.id === "brain" && (
												<>
													<button data-track-id="web.settings-tab.open-brain"
														type="button"
														className="voice-preview-btn"
														data-testid={`slot-edit-main`}
														data-usage-event="settings-tab.set-active-settings-tab-43.click"
														onClick={() => chooseCategory("brain")}
													>
														{t("settings.slot.editMain")}
													</button>
													<button data-track-id="web.settings-tab.open-voice"
														type="button"
														className="voice-preview-btn"
														data-testid={`slot-edit-models`}
														data-usage-event="settings-tab.set-active-settings-tab-44.click"
														onClick={() => chooseCategory("memory")}
													>
														{t("settings.slot.editModels")}
													</button>
												</>
											)}
											{group.id === "voice" && (
												<>
													{usesWebAgentCore() ? (
														<select
															data-testid="profile-tts-provider"
															aria-label={t("settings.ttsProvider")}
															value={resolveSettingsTabTtsProvider({
																configured: ttsProvider,
																webAgentCore: true,
																kioskDemo: isKioskDemo(),
															})}
															onChange={(event) => {
																const rawVal = event.target.value;
																const next: TtsProviderId =
																	rawVal === "browser"
																		? "browser"
																		: rawVal === "nextain"
																			? "nextain"
																			: "pulip";
																if (next === "pulip" || next === "browser") {
																	disableBridgeVoiceForBrowserSelection();
																}
																setTtsProvider(next);
																const nextVoice =
																	next === "nextain"
																		? webCloudVoice
																		: next === "pulip"
																			? isPulipVoiceSelector(ttsVoice)
																				? ttsVoice
																				: DEFAULT_PULIP_VOICE
																			: isPulipVoiceSelector(ttsVoice)
																				? ""
																				: ttsVoice;
																setTtsVoice(nextVoice);
																const voiceMark = markUserSelectedVoiceDelta(
																	loadConfig()?.uiPreferences ?? existing?.uiPreferences,
																	"ttsVoice",
																);
																persistConfig({
																	ttsProvider: next,
																	ttsVoice: nextVoice,
																	...(voiceMark ? { uiPreferences: voiceMark } : {}),
																});
															}}
														>
															<option value="pulip">
																{t("settings.pulipTtsProviderName")}
															</option>
															<option value="browser">
																{t("webSpeech.synthesisProvider")}
															</option>
															<option value="nextain">Naia Cloud TTS</option>
														</select>
													) : (
														<select
															data-testid="profile-tts-provider"
															aria-label={t("settings.ttsProvider")}
															value={ttsProvider}
															data-usage-event="settings-tab.select-profile-tts-provider-45.select"
															onChange={(event) =>
																void selectProfileTtsProvider(
																	event.target.value as TtsProviderId,
																)
															}
														>
															{listTtsProviderMetas().map((providerMeta) => (
																<option
																	key={providerMeta.id}
																	value={providerMeta.id}
																	disabled={
																		providerMeta.requiresNaiaKey && !naiaKey
																	}
																>
																	{providerMeta.name}
																</option>
															))}
														</select>
													)}
													<button data-track-id="web.settings-tab.brain-details"
														type="button"
														className="voice-preview-btn"
														data-testid={`slot-edit-voice`}
														data-usage-event="settings-tab.set-active-settings-tab-47.click"
														onClick={() => chooseCategory("voice")}
													>
														{t("settings.slot.editVoice")}
													</button>
													{/* #507: 프로필 탭엔 실패/진행 표면이 없어 revert 가 무언이었다.
													    선택 트랜잭션의 진행·실패·되돌림 사유를 셀렉터 옆에서 보여준다. */}
													{(cascadeBusy || cascadeMsg) && (
														<div
															className="settings-hint"
															data-testid="profile-voice-status"
															style={{
																flexBasis: "100%",
																overflowWrap: "anywhere",
															}}
														>
															{cascadeBusy
																? t("settings.cascadeBusy")
																: cascadeMsg}
														</div>
													)}
												</>
											)}
											{group.id === "avatar" && (
												<button data-track-id="web.settings-tab.voice-details"
													type="button"
													className="voice-preview-btn"
													data-testid={`slot-edit-avatar`}
													data-usage-event="settings-tab.set-active-settings-tab-48.click"
													onClick={() => chooseCategory("avatar")}
												>
													{t("settings.slot.editAvatar")}
												</button>
											)}
										</div>
									</div>
								),
							)}
						</div>
					</div>

					{/* engine-core-summary 제거(2026-06-30): slot-groups 두뇌 그룹과 100% 중복
					    (동일 Main/Sub/Embedding + 동일 brain/memory 편집 네비). 중복 카드 정리. */}

					{/* 배타 티어(8G: 로컬 LLM · 아바타 · 둘다) 로컬 집중 택1. 음성=클라우드. FR-3: 로그인 필요. */}
					{/* 슬롯 커버리지 요약 — 개발자용 내부 정보 (2026-08-18 루크). DEV 전용. */}
					{import.meta.env.DEV && (
						<div
							className="settings-field"
							data-testid="engine-capability-summary"
						>
							<label>{t("settings.engineCapabilities")}</label>
							<div className="settings-hint">
								{t("settings.engineCapabilitiesHint")}
							</div>
							<ul className="settings-summary-list">
								{capabilityStatus.map((item) => (
									<li key={item}>{item}</li>
								))}
								<li>
									{t("settings.engineSupplements")}:{" "}
									{capabilitySlots.supplements.length > 0
										? capabilitySlots.supplements.join(", ")
										: t("settings.engineNone")}
								</li>
							</ul>
						</div>
					)}
		</>
	);
	const renderCharacterSettings = (mode: "cards" | "themes" | "all") => (
		<Suspense fallback={null}>
			<CharacterThemeSettings
				key={getAdkPath()}
				mode={mode}
				config={loadConfig() ?? existing!}
				currentTheme={{
					nvaModel:
						avatarProvider === "naia-video-avatar"
							? (nvaModel || DEFAULT_NVA_MODEL).split(/[/\\]/).pop()!
							: "",
					ttsProvider,
					ttsVoice,
					backgroundVideo: backgroundVideoFilename,
				}}
				onCard={async (patch, theme, cardRole, intent) => {
					// 카드 적용: config.json persona·agentName 은 카드 값(코어·웹 워커가
					// 읽는다), 사용자 글·이름은 보존 키에 둔다.
					const beforeCfg = loadConfig() ?? existing;
					const applied = applyCardToConfig(
						{ ...beforeCfg },
						patch,
						cardRole ?? null,
					);
					const cardVoiceBinding =
						theme &&
						cardRole &&
						!(theme.keepVoice === true && !theme.voiceRef && !theme.ttsVoice)
							? buildCardVoiceBinding(cardRole.id, {
									ttsVoice: theme.ttsVoice,
									voiceRefUrl: theme.voiceRef,
								})
							: undefined;
					const next = {
						...withoutPersonaOverwrite(patch),
						persona: applied.persona,
						personaDisabled: false,
						uiPreferences: {
							...diffUiPreferencesDelta(
								beforeCfg?.uiPreferences,
								applied.uiPreferences,
								patch.uiPreferences ? Object.keys(patch.uiPreferences) : undefined,
							),
							[CARD_VOICE_KEY]: cardVoiceBinding,
						},
					};
					const effectiveIntent: IntentCommitOptions = {
						claimedSeq: intent?.claimedSeq,
						targetKeys:
							intent?.targetKeys ??
							buildSelectionTargetKeys({
								cardId: cardRole?.id,
								themeId: theme?.id,
								name: patch.agentName,
							}),
						updateActive: intent?.updateActive ?? true,
					};
					const committed = theme
						? await applyCharacterTheme(theme, next, { ...effectiveIntent, fromCard: true })
						: await persistCharacterSettings(next, effectiveIntent);
					if (!committed) return;
					if (!theme) {
						if (patch.avatarProvider) setAvatarProvider(patch.avatarProvider);
						if (patch.nvaModel) setNvaModel(patch.nvaModel);
					}
					setAgentName(patch.agentName ?? "");
					setPersona(readUserPersona(applied) ?? DEFAULT_PERSONA);
					setPersonaDisabled(false);
				}}
				onRelease={releaseActiveCard}
				onCardEdit={(patch, _cardRole) => {
					// 카드 편집 중에도 사용자 페르소나 값은 그대로 둔다.
					void _cardRole;
					if (patch.agentName !== undefined)
						setAgentName(patch.agentName);
					setPersonaDisabled(false);
					// 고친 카드 역할이 config.json 에도 들어가게 저장한다.
					const saved = loadConfig();
					if (saved)
						void writeNaiaConfig({
							...saved,
							...(patch.uiPreferences
								? { uiPreferences: patch.uiPreferences }
								: {}),
						} as unknown as Record<string, unknown>);
				}}
				onOpenAvatarTab={mode === "all" ? () => chooseCategory("avatar") : undefined}
				onTheme={async (theme, extra, intent) => {
					await applyCharacterTheme(theme, extra, intent);
				}}
				onPreferences={async (patch, intent) => {
					await persistCharacterSettings(
						{ uiPreferences: patch },
						intent,
					);
				}}
				onSaveThemes={async (themes, intent) => {
					await persistCharacterSettings(
						{ uiPreferences: { b2cNvaThemes: themes } },
						intent,
					);
				}}
			/>
		</Suspense>
	);

	const labels: Record<SettingsTabId, string> = {
		overview: t("settings.overview"), profile: t(webPreferences ? "settings.account" : "settings.tabProfile"),
		brain: t("settings.tabBrain"), memory: t("settings.tabMemory"), knowledge: t("settings.tabKnowledge"),
		voice: t("settings.tabVoice"), hearing: t("settings.hearing"), vision: t("settings.vision"),
		avatar: t("settings.tabAvatar"), persona: t("settings.tabPersona"), skills: t("settings.tabSkills"),
		display: t("settings.display"), storage: t("settings.storage"), local: t("general.local"), general: t("settings.tabGeneral"),
	};
	const groups: [string, SettingsTabId[]][] = webPreferences ? [
		[t("settings.navGroupMe"), ["overview", "profile"]],
		[t("settings.cognition"), ["brain", "memory", "knowledge"]],
		[t("settings.senses"), ["voice", "hearing", "vision"]],
		[t("settings.navGroupAvatar"), ["avatar", "persona"]],
		[t("settings.navGroupGeneral"), ["display", "storage", "local", "general"]],
	] : [
		[t("settings.navGroupMe"), ["profile"]],
		[t("settings.navGroupBrain"), ["brain", "voice"]],
		[t("settings.navGroupAvatar"), ["avatar", "persona"]],
		[t("settings.navGroupLibrary"), ["memory", "knowledge", "skills"]],
		[t("settings.navGroupGeneral"), ["local", "general"]],
	];
	const accountConnected = Boolean(naiaKey && !naiaKeyUnauthorized);
	const summaryRows: [SettingsTabId, string, string][] = [
		["profile", labels.profile, t(accountConnected ? "settings.labConnected" : "settings.labDisconnected")],
		...(accountConnected ? [["profile", t("settings.labBalance"), labBalanceLoading
			? t("settings.labBalanceLoading") : labBalanceError ? t("cost.labError")
			: labBalance !== null ? formatCreditBalance(labBalance) : "—"] as [SettingsTabId, string, string]] : []),
		["brain", labels.brain, model || provider],
		["voice", labels.voice, ttsEnabled ? (ttsVoice || ttsProvider) : t("settings.voiceStatusTtsOff")],
		["avatar", labels.avatar, t(effectiveAvatarProvider === "vrm" ? "settings.avatarProviderVrm" : "settings.avatarProviderVideo")],
		["display", labels.display, t(theme === "espresso" ? "settings.light" : "settings.dark")],
	];
	const avatarLabels = {
		type: t("settings.avatarProvider"), position: t("settings.avatarPlacement"),
		conversation: t("settings.avatarChat"), themes: t("characterTheme.themesTitle"),
	};
	const child = webPreferences && activeSettingsTab === "avatar" ? avatarPage : null;
	const generalRows = [
		["notifications", t("widget.notifications")], ["language", t("settings.language")],
		["monitor", t("general.monitor")], ["tools", t("general.tools")],
		["logs", t("general.logs")], ["info", t("settings.tabInfo")], ["reset", t("general.reset")],
	] as const;
	const generalTitle = activeSettingsTab === "general" && webPreferences ? generalRows.find(row => row[0] === generalPage)?.[1] : undefined;
	const title = generalTitle ?? (child ? avatarLabels[child] : labels[activeSettingsTab]);
	const usageEvents: Partial<Record<SettingsTabId, string>> = {
		profile: "settings-tab.set-active-settings-tab-6.click",
		brain: "settings-tab.set-active-settings-tab-7.click",
		voice: "settings-tab.set-active-settings-tab-8.click",
		avatar: "settings-tab.set-active-settings-tab-9.click",
		persona: "settings-tab.set-active-settings-tab-10.click",
		memory: "settings-tab.set-active-settings-tab-11.click",
		knowledge: "settings-tab.set-active-settings-tab-12.click",
		skills: "settings-tab.set-active-settings-tab-13.click",
		general: "settings-tab.set-active-settings-tab-14.click",
	};
	return (
		<div className="settings-tab settings-redesign" data-clarity-mask="true"
			data-avatar-sheet={webPreferences && !settingsList && activeSettingsTab === "avatar" ? (avatarPage ?? "menu") : undefined}
			data-navigation={settingsList ? "list" : "detail"}>
			<header className="settings-redesign__header">
				<div className="settings-heading">
					<button data-track-id="web.settings-tab.categories" type="button" className="settings-category-back" data-testid="settings-categories"
						data-child={!!child || !!generalTitle} aria-label={t("settings.previous")} onClick={() => {
							if (generalTitle) {
								setGeneralPage(null);
								requestAnimationFrame(() => panelRef.current?.querySelector<HTMLButtonElement>(
									'[data-general-page="' + generalPage + '"]')?.focus());
							} else if (child) {
								setAvatarPage(null);
								requestAnimationFrame(() => panelRef.current?.querySelector<HTMLButtonElement>(
									'[data-avatar-page="' + child + '"]')?.focus());
							} else {
								setSettingsList(true);
								requestAnimationFrame(() => document.getElementById("settings-category-" + activeSettingsTab)?.focus());
							}
						}}><SettingsGlyph name="back" /></button>
					<h2 className="settings-redesign__title">
						<span className="settings-title-list">{t("settings.title")}</span>
						<span className="settings-title-detail">{title}</span>
					</h2>
				</div>
				<div className="settings-redesign__header-actions">
					{requestedReturnApp ? (
						<button
							type="button"
							className="settings-redesign__back-btn"
							data-testid={
								activeSettingsTab === "avatar"
									? "settings-avatar-back-to-charcard-btn"
									: "settings-back-to-charcard-btn"
							}
							data-track-id="settings.header.back_to_charcard"
							style={{ minHeight: 44 }}
							onClick={returnToCharCardApp}
						>
							{t("settings.backToCharCard")}
						</button>
					) : null}
					<button
						type="button"
						className="settings-redesign__close-btn"
						data-testid="settings-close-btn"
						data-track-id="settings.header.close"
						aria-label={t("appBar.closeSettings")}
						onClick={() => useAppStore.getState().setActiveApp(null)}
					>
						<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden="true"><path d="m6 6 12 12M6 18 18 6" /></svg>
					</button>
				</div>
			</header>
			<div className="settings-redesign__body">
				<nav
					className="settings-redesign__nav"
					aria-label={t("settings.title")}
					onKeyDown={(event) => {
						if (
							event.key !== "ArrowDown" &&
							event.key !== "ArrowUp" &&
							event.key !== "ArrowLeft" &&
							event.key !== "ArrowRight"
						)
							return;
						const buttons = Array.from(
							event.currentTarget.querySelectorAll<HTMLButtonElement>(
								".settings-tab-btn",
							),
						);
						const index = buttons.indexOf(
							document.activeElement as HTMLButtonElement,
						);
						if (index < 0) return;
						event.preventDefault();
						const delta =
							event.key === "ArrowDown" || event.key === "ArrowRight" ? 1 : -1;
						const next =
							buttons[(index + delta + buttons.length) % buttons.length];
						next?.focus();
					}}
				>
					<div className="settings-tab-bar">
						{groups.map(([heading, ids]) => (
							<div className="settings-redesign__nav-group" role="group" key={heading} aria-label={heading}>
								<p className="settings-redesign__nav-heading">{heading}</p>
								<div className="settings-redesign__nav-group-grid">
									{ids.map((id) => (
										<button data-track-id="web.settings-tab.choose-category" key={id} type="button" data-settings-tab={id} id={"settings-category-" + id}
											aria-controls="settings-redesign-panel" aria-current={activeSettingsTab === id ? "page" : undefined}
											className={"settings-tab-btn" + (activeSettingsTab === id ? " settings-tab-btn--active" : "")}
											data-usage-event={usageEvents[id]} onClick={() => chooseCategory(id)}>
											<span className="settings-redesign__tab-icon"><SettingsGlyph name={id} /></span>
											<span className="settings-redesign__tab-label">{labels[id]}</span>
											<span className="settings-category-next"><SettingsGlyph name="next" /></span>
										</button>
									))}
								</div>
							</div>
						))}
					</div>
				</nav>
				<div className="settings-redesign__content" ref={panelRef} tabIndex={-1} role="region" id="settings-redesign-panel" aria-labelledby={"settings-category-" + activeSettingsTab}>
					{activeSettingsTab === (webPreferences ? "profile" : "general") && <UsageSettings />}
					{activeSettingsTab === "overview" && (
						<div className="settings-overview" data-testid="settings-overview">
							{summaryRows.map(([id, label, value]) => (
								<button data-track-id="web.settings-tab.open-overview-item" type="button" key={label} onClick={() => chooseCategory(id)}>
									<SettingsGlyph name={id} /><span>{label}<strong>{value}</strong></span><SettingsGlyph name="next" />
								</button>
							))}
						</div>
					)}

			{error && (
				<div className="settings-error" role="alert">
					{error}
					{localeReloadPending && (
						<button data-track-id="web.settings-tab.choose-panel"
							type="button"
							data-usage-event="settings-tab.button-15.click"
							onClick={retryLocaleAgentReload}
							disabled={localeRetrying || localeSaving}
						>
							{localeRetrying ? t("settings.saving") : t("common.retry")}
						</button>
					)}
				</div>
			)}
			{activeSettingsTab === "general" && (
				<>
					{webPreferences && !generalPage && generalRows.map(([page, label]) =>
						<button data-track-id="web.settings-tab.open-general-item" type="button" className="settings-branch" key={page} data-general-page={page}
							onClick={() => { setGeneralPage(page); focusPanel(); }}>
							<span>{label}</span><ShellIcon name="chevronRight" />
						</button>)}
					{(!webPreferences || generalPage === "notifications") && <>
					{isWebMode() && <WebPushSettings />}
					{webPreferences && isWebAuthenticated() && <MarketingEmailSettings key={locale} locale={locale} />}
					{!isWebMode() && (
						<ProactiveSpeechSettingsSection
							mode="exhibition"
							value={proactiveSpeechSettings}
							onSave={saveProactiveSpeechSettings}
						/>
					)}
					</>}
					{(!webPreferences || generalPage === "language") && <>
					<div className="settings-field">
						<div style={{ display: "flex", alignItems: "center", gap: 8 }}>
							<label htmlFor="locale-select" style={{ margin: 0 }}>
								{t("settings.language")}
							</label>
							<LocalePicker
								value={locale}
								onChange={handleLocaleChange}
								disabled={localeSaving || localeRetrying || localeHydrating}
							/>
							<span
								className="settings-hint"
								role="status"
								aria-live="polite"
								aria-atomic="true"
							>
								{localeSaving ? t("settings.saving") : ""}
							</span>
							<button data-track-id="web.settings-tab.open-link"
								type="button"
								className="voice-preview-btn"
								data-usage-event="settings-tab.open-url-16.click"
								onClick={() => openUrl(manualUrl).catch(() => {})}
							>
								{t("settings.manual")}
							</button>
						</div>
					</div>
					</>}

				</>
			)}
			{activeSettingsTab === (webPreferences ? "display" : "general") && (
				<>
					{webPreferences && <details className="settings-widget-details">
						<summary data-testid="settings-widgets"><ShellIcon name="apps" /> {t("widget.title")} <ShellIcon name="chevronRight" /></summary>
						<WidgetSettings />
					</details>}
					<div className="settings-field">
						<label>{t("settings.theme")}</label>
						<div className="settings-appearances">
							{(["midnight", "espresso"] as const).map((id) => (
								<button data-track-id="web.settings-tab.set-theme" key={id} type="button" aria-pressed={theme === id}
									data-testid={"appearance-" + id} data-usage-event="settings-tab.handle-theme-change-17.click"
									onClick={() => handleThemeChange(id)}>
									<SettingsGlyph name={id === "midnight" ? "dark" : "light"} />
									{t(id === "midnight" ? "settings.dark" : "settings.light")}
								</button>
							))}
						</div>
					</div>

					{/* UC-UI-FONT-SCALE-20261105: app-wide font size, right below the theme */}
					<div className="settings-field" data-testid="ui-font-scale-section">
						{/* biome-ignore lint/a11y/noLabelWithoutControl: names the radiogroup via aria-labelledby, same as thinking-level */}
						<label id="ui-font-scale-label">{t("settings.fontScale")}</label>
						<div
							className="settings-segmented"
							role="radiogroup"
							aria-labelledby="ui-font-scale-label"
						>
							{UI_FONT_SCALE_IDS.map((id) => {
								const active = uiFontScale === id;
								return (
									<button data-track-id="web.settings-tab.set-font"
										key={id}
										type="button"
										// biome-ignore lint/a11y/useSemanticElements: segmented buttons with roving tabindex, same pattern as thinking-level
										role="radio"
										aria-checked={active}
										tabIndex={active ? 0 : -1}
										data-ui-font-scale-option={id}
										data-usage-event="settings-tab.handle-ui-font-scale-change-117.click"
										data-testid={`ui-font-scale-${id}`}
										className={`settings-segmented__option${active ? " settings-segmented__option--active" : ""}`}
										onClick={() => handleUiFontScaleChange(id)}
										onKeyDown={(e) => handleUiFontScaleKeyDown(e, id)}
									>
										{t(UI_FONT_SCALE_LABEL_KEYS[id])}
									</button>
								);
							})}
						</div>
						<div className="settings-hint">{t("settings.fontScaleHint")}</div>
					</div>

					{/* #10: 배경 이미지 — 테마 바로 아래, 드롭다운 방식 (avatar 탭에서 이동) */}
					<div className="settings-field">
						<div className="settings-wallpaper-heading">
							<label>{t("settings.background")}</label>
						{usesWebAgentCore() && (
							<BackgroundVariants active={activeBgPath} paths={naiaBgs}
								busy={pendingBgPath !== null || webAssetBusy !== null}
								onSelect={(path) => void handleNaiaBgSelect(path)} />
						)}
							{usesWebAgentCore() && !isKioskDemo() && <GalleryButton kind="backdrop"
								onBundled={async filename => {
									const match = WEB_BACKGROUND_ASSETS.find(entry => entry.filename === filename)?.url;
									if (!match) throw new Error("missing_background");
									if (!await handleNaiaBgSelect(match)) throw new Error("background_save_failed");
								}}
								onImport={async file => {
									if (!await handleWebImportAsset("background", file)) throw new Error("background_save_failed");
								}}
							/>}
						</div>
						{temporaryBackground && (
							<p className="settings-hint" id="temporary-background-hint">
								{t("design.temporaryBackground")}
							</p>
						)}
						<div style={{ display: "flex", gap: 8, alignItems: "center" }}>
							<select
								aria-describedby={temporaryBackground ? "temporary-background-hint" : undefined}
								aria-busy={pendingBgPath !== null || undefined}
								data-testid="settings-bg-select"
								value={pendingBgPath ?? activeBgPath ?? ""}
								data-usage-event="settings-tab.handle-clear-naia-bg-18.select"

								onChange={(e) => {
									const v = e.target.value;
									if (!v) void handleClearNaiaBg();
									else void handleNaiaBgSelect(v);
								}}
								style={{ flex: 1 }}
								disabled={pendingBgPath !== null || webAssetBusy !== null}
							>
								<option value="">{t("settings.bgNone")}</option>
								{naiaBgs.map((path) => {
									const filename = path.split(/[/\\]/).pop() ?? path;
									const isUserFile =
										usesWebAgentCore() && path.startsWith(`${WEB_ADK_PATH}/`);
									const webLabel =
										usesWebAgentCore() && !isUserFile
											? WEB_BACKGROUND_ASSETS.find(
													(asset) =>
														asset.url === path ||
														asset.filename === filename,
												)?.label
											: undefined;
									const formatBadge = getMediaFormatBadge(filename);
									const baseLabel = webLabel ?? filename.replace(/\.[^.]+$/, "");
									const taggedLabel = formatBadge
										? `${baseLabel} [${formatBadge}]`
										: baseLabel;
									// 사용자 파일과 내장 파일이 같은 이름이면 출처를 구분한다.
									const label = isUserFile
										? `${taggedLabel} (${t("settings.webAssetUserFile")})`
										: taggedLabel;
									return (
										<option key={path} value={path}>
											{label}
										</option>
									);
								})}
							</select>
							{pendingBgPath !== null && (
								<span
									role="status"
									className="settings-applying-badge"
									data-testid="settings-bg-applying"
								>
									<span className="discover-spinner" aria-hidden="true" />
									{t("studioNvaApply.applying")}
								</span>
							)}
							{/* WO-03: 데스크톱은 네이티브 대화상자+IPC, 웹은 파일 선택+브라우저 저장. */}
							{!isWebMode() ? (
								<>
									<button data-track-id="web.settings-tab.import-background"
										type="button"
										className="voice-preview-btn"
										data-usage-event="settings-tab.handle-import-asset-19.click"
										onClick={() => handleImportAsset("background")}
									>
										{t("settings.assetImport")}
									</button>
									{activeBgPath &&
										(() => {
											const fn = activeBgPath.split(/[/\\]/).pop();
											return fn ? (
												<button data-track-id="web.settings-tab.delete-background"
													type="button"
													className="voice-preview-btn"
													style={{ color: "var(--error-color, #f44)" }}
													data-usage-event="settings-tab.handle-delete-asset-20.click"
													onClick={() => handleDeleteAsset("background", fn)}
												>
													{t("settings.assetDelete")}
												</button>
											) : null;
										})()}
								</>
							) : (
								!isKioskDemo() && (
									<>
										<input
											ref={bgFileInputRef}
											type="file"
											accept="image/*,video/*,.png,.jpg,.jpeg,.webp,.gif,.bmp,.mp4"
											hidden
											data-testid="settings-bg-web-file-input"
											onChange={(event) => {
												const input = event.currentTarget;
												const picked = input.files?.[0] ?? null;
												input.value = "";
												void handleWebImportAsset("background", picked);
											}}
										/>
										<button data-track-id="web.settings-tab.upload-background"
											type="button"
											className="voice-preview-btn"
											data-testid="settings-bg-web-upload"
											disabled={webAssetBusy !== null}
											onClick={() => bgFileInputRef.current?.click()}

										>
											{t("settings.assetImport")}
										</button>
										{activeBgPath.startsWith(`${WEB_ADK_PATH}/`) && (
											<button data-track-id="web.settings-tab.remove-background"
												type="button"
												className="voice-preview-btn"
												data-testid="settings-bg-web-delete"
												style={{ color: "var(--error-color, #f44)" }}
												disabled={webAssetBusy !== null}
												onClick={() =>
													void handleWebDeleteAsset("background", activeBgPath)
												}
											>
												{t("settings.assetDelete")}
											</button>
										)}
									</>
								)
							)}
						</div>
					</div>

					{webPreferences && (
						<button data-track-id="web.settings-tab.manage-apps" type="button" className="settings-branch" data-testid="settings-manage-apps"
							onClick={(event) => openWebHomeAppsDialog(event.currentTarget)}>
							<SettingsGlyph name="overview" />{t("webHome.pinnedHeading")}<SettingsGlyph name="next" />
						</button>
					)}
				</>
			)}
			{activeSettingsTab === (webPreferences ? "storage" : "general") && (
				<>
					<div className="settings-field">
						<label>{t("settings.workspace")}</label>
						<div style={{ display: "flex", gap: 8, alignItems: "center" }}>
							<code style={{ flex: 1, overflowWrap: "anywhere" }}>
								{workspaceRoot}
							</code>
							{/* WO-03: Hide reset controls without an app restart path. */}
							{usesWebAgentCore() ? null : adkRestartRequired ? (
								<div
									className="settings-error"
									role="alertdialog"
									data-testid="adk-restart-required"
								>
									<strong>{t("settings.adkRestartRequired")}</strong>
									<div className="settings-hint">
										{t("settings.adkRestartRequiredHint")}
									</div>
								</div>
							) : (
								<button data-track-id="web.settings-tab.reset"
									type="button"
									className="voice-preview-btn"
									data-testid="adk-reset-btn"
									data-usage-event="settings-tab.set-error-21.click"
									onClick={async () => {
										setError("");
										try {
											const result = await resetAdkPathWithRelaunch({
												dev: import.meta.env.DEV,
												prepareAppRelaunch: () =>
													invoke("prepare_app_relaunch"),
												cancelAppRelaunch: () => invoke("cancel_app_relaunch"),
												resetAdkPathBinding,
												relaunch: async () => {
													const { relaunch } = await import(
														"@tauri-apps/plugin-process"
													);
													await relaunch();
												},
											});
											if (result.outcome === "restart-required") {
												setAdkRestartRequired(true);
											}
										} catch (error) {
											Logger.error("Settings", "Workspace reset failed", {
												error: String(error),
											});
											setError(
												`${t("settings.saveFailed")}: ${error instanceof Error ? error.message : String(error)}`,
											);
										}
									}}
								>
									{t("settings.adkResetBtn")}
								</button>
							)}
						</div>
						<div className="settings-hint">{t("settings.adkResetHint")}</div>
					</div>

					{usesWebAgentCore() && (
						<div
							data-testid="settings-data-backup-section"
							style={{ display: "contents" }}
						>
							<div className="settings-section-divider">
								<span>{t("settings.dataBackupSection")}</span>
							</div>
							<div
								className="settings-field"
								data-testid="web-storage-persist-section"
							>
								<label>{t("webStorage.title")}</label>
								<div
									className="settings-hint"
									data-testid="web-storage-persist-status"
								>
									{formatWebStorageSummaryLine(webStorageState)}
								</div>
							</div>
							{!isKioskDemo() && (
								<div className="settings-field" style={{ gridColumn: "1 / -1" }}>
									<label>{t("settings.memoryTransferLocalLabel")}</label>
									<div className="settings-hint" style={{ marginBottom: 8 }}>
										{t("settings.memoryTransferLocalHint")}
									</div>
									<button data-track-id="web.settings-tab.export-memory"
										type="button"
										className="voice-preview-btn"
										data-testid="memory-transfer-export"
										disabled={transferStatus === "exporting"}
										onClick={async () => {
											setTransferStatus("exporting");
											try {
												const { downloadWebTransfer, loadTransfer } =
													await import("../lib/transfer/entry");
												const transfer = await loadTransfer();
												await downloadWebTransfer(
													transfer,
													resolveWebConversationsDir(),
												);
												setTransferStatus("idle");
											} catch {
												setTransferStatus("error");
											}
										}}
									>
										{transferStatus === "exporting"
											? "…"
											: t("settings.memoryTransferExport")}
									</button>
									{transferStatus === "error" && (
										<span role="alert" className="settings-hint">
											{t("settings.memoryTransferError")}
										</span>
									)}
								</div>
							)}
							{!isKioskDemo() && <WebWorkspaceZipBackupSection />}
						</div>
					)}
				</>
			)}
			{activeSettingsTab === "local" && !isKioskDemo() && (
				<LocalBridgeSettingsSection
					viewMode="full"
					onBridgeActivated={() => {
						setBridgeBrainSelected(true);
						setBridgePaired(Boolean(getLocalBridgeToken()));
					}}
					onBridgeDeactivated={() => {
						setBridgeBrainSelected(false);
						setBridgePaired(Boolean(getLocalBridgeToken()));
					}}
				/>
			)}
			{activeSettingsTab === "general" && (
				<>
					{!webPreferences && !isWebMode() && <BroadcastSettingsSection />}
				</>
			)}
			{activeSettingsTab === "avatar" && (
				<>
					{webPreferences && !avatarPage && (["type", "position", "conversation", "themes"] as const).map((page) => (
						<button data-track-id="web.settings-tab.avatar-category" type="button" key={page} className="settings-branch" data-avatar-page={page}
							onClick={() => { setAvatarPage(page); focusPanel(); }}>
							<SettingsGlyph name={page === "position" ? "general" : page === "conversation" ? "voice" : page === "themes" ? "display" : "avatar"} />
							{avatarLabels[page]}<SettingsGlyph name="next" />
						</button>
					))}
					{(!webPreferences || !avatarPage) && effectiveAvatarProvider === "naia-video-avatar" && (
						<NvaIdleGestureEditor settings />
					)}
					{webPreferences && avatarPage === "themes" && (
						<div tabIndex={-1} data-testid="settings-avatar-manage-heading">{renderCharacterSettings("themes")}</div>
					)}
					{webPreferences && (avatarPage === "position" || avatarPage === "conversation") && (
						<AvatarCompanionControls section={avatarPage} canRotate={effectiveAvatarProvider === "vrm"} />
					)}
					{(!webPreferences || avatarPage === "type") && <>
					{/* #6: Pre-baked NVA selection is independent of the voice runtime and GPU. */}
					<div className="settings-field">
						<label htmlFor="avatar-provider">{t("settings.avatarProvider")}</label>
						<select
							id="avatar-provider"
							value={effectiveAvatarProvider}
							aria-busy={pendingNvaApply || undefined}
							disabled={pendingNvaApply}
							data-usage-event="settings-tab.set-avatar-provider-23.select"
							onChange={(e) => {
								const next = e.target.value as "vrm" | "naia-video-avatar";
								// cascade 기동 불가 시 비디오 아바타 선택 차단(정적 사진 폴백을 안 만들기 위함).
								// R6: 비디오 아바타인데 NVA 미지정이면 기본 번들로 채운다(빈 상태 방지).
								const nextNva =
									next === "naia-video-avatar"
										? nvaModel || DEFAULT_NVA_MODEL
										: nvaModel;
								// #auto-apply: 적용 버튼 없이 즉시 반영(saveConfig → naia-config-changed → App).
								if (next === "naia-video-avatar") {
									void persistVideoAvatarSelection(nextNva);
								} else {
									nvaSelectRevision.current++;
									setAvatarProvider(next);
									const nextVrm =
										vrmModel ||
										(usesWebAgentCore() ? WEB_DEFAULT_VRM : (naiaVrms[0] ?? ""));
									if (!vrmModel && nextVrm) {
										setVrmModel(nextVrm);
										setAvatarModelPath(nextVrm);
										setSavedVrmModel(nextVrm);
									}
									persistConfig({
										avatarProvider: next,
										nvaModel: undefined,
										...(nextVrm ? { vrmModel: nextVrm } : {}),
									});
								}
							}}
						>
							<option value="naia-video-avatar">
								{t("settings.avatarProviderVideo")}
							</option>
							<option value="vrm">{t("settings.avatarProviderVrm")}</option>
						</select>
						{pendingNvaApply && effectiveAvatarProvider !== "naia-video-avatar" && (
							<span
								role="status"
								className="settings-applying-badge"
								data-testid="settings-avatar-applying"
							>
								<span className="discover-spinner" aria-hidden="true" />
								{t("studioNvaApply.applying")}
							</span>
						)}
						{effectiveAvatarProvider === "vrm" ? (
							<a data-track-id="web.settings-tab.vroid-hub"
								className="voice-preview-btn settings-vroid-hub"
								href="https://hub.vroid.com/"
								target="_blank"
								rel="noopener noreferrer"
								onClick={(e) => {
									if (isWebMode()) return;
									e.preventDefault();
									void openUrl("https://hub.vroid.com/").catch(() => {
										window.open(
											"https://hub.vroid.com/",
											"_blank",
											"noopener,noreferrer",
										);
									});
								}}
							>
								VRoid Hub <ShellIcon name="arrowRight" size={16} />
							</a>
						) : (
							<div className="settings-nva-create">
								<p className="settings-nva-create__description">
									{t("settings.nvaCreateDesc")}
								</p>
								<button data-track-id="web.settings-tab.create-avatar"
									type="button"
									className="voice-preview-btn settings-nva-create__button"
									aria-label={t("settings.nvaCreate")}
									title={t("settings.nvaCreate")}
									onClick={() => void openNvaAvatarCreator()}
								>
									{t("settings.nvaCreate")}
								</button>
							</div>
						)}
					</div>

					{/* VRM picker — shown when avatarProvider === "vrm" */}
					{effectiveAvatarProvider === "vrm" && (
						<div className="settings-field">
							<label>{t("settings.vrmModel")}</label>
							<div className="vrm-list" data-testid="settings-vrm-list">
								{naiaVrms.length === 0 && (
									<span className="vrm-list-empty">
										{t("settings.vrmEmpty")}
									</span>
								)}
								{naiaVrms.map((path) => {
									const filename = path.split(/[/\\]/).pop() ?? path;
									const label = filename.replace(/\.vrm$/i, "");
									const bundledThumb = getBundledVrmThumbnailUrl(path);
									const extractedThumb = vrmThumbsByPath[path] ?? null;
									const thumbCandidates = [
										extractedThumb,
										bundledThumb,
									].filter((u): u is string => Boolean(u));
									return (
										<button data-track-id="web.settings-tab.select-avatar"
											key={path}
											type="button"
											className={`vrm-list-item${vrmModel === path ? " vrm-list-item--active" : ""}`}
											data-usage-event="settings-tab.handle-vrm-select-25.click"
											onClick={() => handleVrmSelect(path)}
										>
											<AvatarThumb
												candidates={thumbCandidates}
												alt={label}
												imgTestId="settings-vrm-thumb"
											/>
											<span>{label}</span>
										</button>
									);
								})}
								{customVrms.map((path) => {
									const label = (path.split(/[/\\]/).pop() ?? path).replace(
										/\.vrm$/i,
										"",
									);
									const extractedThumb = vrmThumbsByPath[path] ?? null;
									const thumbCandidates = extractedThumb ? [extractedThumb] : [];
									return (
										<button data-track-id="web.settings-tab.select-custom-avatar"
											key={path}
											type="button"
											className={`vrm-list-item${vrmModel === path ? " vrm-list-item--active" : ""}`}
											data-usage-event="settings-tab.handle-vrm-select-26.click"
											onClick={() => handleVrmSelect(path)}
										>
											<AvatarThumb
												candidates={thumbCandidates}
												alt={label}
												imgTestId="settings-vrm-thumb"
											/>
											<span>{label}</span>
										</button>
									);
								})}
							</div>
							{avatarImportPreview?.kind === "vrm-files" && (
								<div
									className="settings-avatar-import-preview"
									data-testid="settings-avatar-import-preview"
									role="status"
								>
									<AvatarThumb
										candidates={
											avatarImportPreview.thumbUrl
												? [avatarImportPreview.thumbUrl]
												: []
										}
										alt={avatarImportPreview.label}
										imgTestId="settings-avatar-import-preview-img"
									/>
									<span className="settings-avatar-import-preview__label">
										{avatarImportPreview.label}
									</span>
									{avatarImportPreview.status === "loading" && (
										<span className="settings-applying-badge">
											<span className="discover-spinner" aria-hidden="true" />
											{t("studioNvaApply.applying")}
										</span>
									)}
								</div>
							)}
							{/* #12/#13: File add/delete — desktop uses native dialog + IPC, web uses file picker + OPFS. */}
							{!isWebMode() ? (
								<div style={{ display: "flex", gap: 8, marginTop: 8 }}>
									<button data-track-id="web.settings-tab.import-model"
										type="button"
										className="voice-preview-btn"
										data-usage-event="settings-tab.handle-import-asset-27.click"
										onClick={() => handleImportAsset("vrm-files")}
									>
										{t("settings.assetImport")}
									</button>
									{vrmModel &&
										(() => {
											const fn = vrmModel.split(/[/\\]/).pop();
											return fn ? (
												<button data-track-id="web.settings-tab.delete-model"
													type="button"
													className="voice-preview-btn"
													style={{ color: "var(--error-color, #f44)" }}
													data-usage-event="settings-tab.handle-delete-asset-28.click"
													onClick={() => handleDeleteAsset("vrm-files", fn)}
												>
													{t("settings.assetDelete")}
												</button>
											) : null;
										})()}
								</div>
							) : (
								!isKioskDemo() && (
									<div style={{ display: "flex", gap: 8, marginTop: 8, flexWrap: "wrap" }}>
										<input
											ref={vrmFileInputRef}
											type="file"
											accept=".vrm"
											hidden
											data-testid="settings-vrm-web-file-input"
											onChange={(event) => {
												const input = event.currentTarget;
												const picked = input.files?.[0] ?? null;
												input.value = "";
												void handleWebImportAsset("vrm-files", picked);
											}}
										/>
										<button
											type="button"
											className="voice-preview-btn"
											data-testid="settings-vrm-web-upload"
											data-track-id="settings.avatar.choose_vrm"
											style={{ minHeight: 44 }}
											disabled={webAssetBusy !== null}
											onClick={() => vrmFileInputRef.current?.click()}
										>
											{t("settings.assetImport")}
										</button>
										{canDeleteWebSettingsAsset(
											"vrm-files",
											vrmModel,
											webUploadedVrms,
										) && (
											<button
												type="button"
												className="voice-preview-btn"
												data-testid="settings-vrm-web-delete"
												data-track-id="settings.avatar.delete_vrm"
												style={{
													minHeight: 44,
													color: "var(--error-color, #f44)",
												}}
												disabled={webAssetBusy !== null}
												onClick={() =>
													void handleWebDeleteAsset("vrm-files", vrmModel)
												}
											>
												{t("settings.assetDelete")}
											</button>
										)}
									</div>
								)
							)}

						</div>
					)}

					{/* .nva picker — shown when avatarProvider === "naia-video-avatar" */}
					{effectiveAvatarProvider === "naia-video-avatar" && (
						<div className="settings-field">
							<div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
								<label style={{ margin: 0 }}>{t("settings.avatarProviderVideo")}</label>
								{usesWebAgentCore() && nvaLoadError && !pendingNvaApply && (
									<span role="alert" data-testid="settings-nva-retry">
										{nvaLoadError.includes("nva_bridge_read_failed")
											? t("webExplorer.importFailed")
											: t("avatar.videoFailed")}{" "}
										<button
											type="button"
											data-track-id="web.settings-tab.nva-retry"
											onClick={() => void persistVideoAvatarSelection(nvaModel)}
										>
											{t("common.retry")}
										</button>
									</span>
								)}
								{pendingNvaApply && (
									<span
										role="status"
										className="settings-applying-badge"
										data-testid="settings-avatar-applying"
									>
										<span className="discover-spinner" aria-hidden="true" />
										{t("studioNvaApply.applying")}
									</span>
								)}
							</div>
							<div className="vrm-list" data-testid="settings-nva-list">
								{(() => {
									const cfgForNva = loadConfig() ?? existing;
									const characterThemes = readCharacterThemes(
										cfgForNva?.uiPreferences?.b2cNvaThemes,
									);
									const characterCards = readCharacterLibrary(
										cfgForNva?.uiPreferences?.b2cCardLibrary,
									);
									const nvaEntries = resolveNvaDisplayEntries(naiaNvas, {
										selectedNvaModel: nvaModel,
										locale,
										manifests: nvaManifestMetaByName,
										characterThemes,
										characterCards,
									});
									if (nvaEntries.length === 0) {
										return (
											<span className="vrm-list-empty">
												{t("settings.nvaEmpty")}
											</span>
										);
									}
									return nvaEntries.map((entry) => {
										const primaryBundledThumb = getWebNvaThumbnailUrl(
											entry.value,
										);
										const bundledCandidates = [
											...(primaryBundledThumb ? [primaryBundledThumb] : []),
											...getWebNvaThumbnailCandidates(entry.value).filter(
												(u) => u !== primaryBundledThumb,
											),
										];
										const leaf =
											entry.value.split(/[/\\]/).filter(Boolean).pop() ??
											entry.value;
										const extractedThumb =
											nvaThumbsByKey[entry.value] ??
											nvaThumbsByKey[leaf] ??
											null;
										const matchedTheme = characterThemes.find(
											(theme) =>
												theme.nvaModel === entry.value ||
												theme.nvaModel === entry.baseKey ||
												theme.nvaModel === leaf,
										);
										const matchedCard = characterCards.find(
											(card) =>
												card.nvaModel === entry.value ||
												card.nvaModel === entry.baseKey ||
												card.nvaModel === leaf ||
												(matchedTheme && card.themeId === matchedTheme.id),
										);
										const cardRawData =
											matchedCard?.rawJson &&
											typeof matchedCard.rawJson.data === "object" &&
											matchedCard.rawJson.data !== null
												? (matchedCard.rawJson.data as Record<string, unknown>)
												: null;
										const cardExt =
											cardRawData?.extensions &&
											typeof cardRawData.extensions === "object" &&
											cardRawData.extensions !== null
												? (cardRawData.extensions as Record<string, unknown>)
												: null;
										const themeRecord = matchedTheme as
											| (Record<string, unknown> & { nvaModel: string })
											| undefined;
										const cardRecord = matchedCard as
											| (Record<string, unknown> & { id: string })
											| undefined;
										const rawFallbackUrl =
											(typeof themeRecord?.thumbnailUrl === "string"
												? themeRecord.thumbnailUrl
												: "") ||
											(typeof cardRecord?.avatarUrl === "string"
												? cardRecord.avatarUrl
												: "") ||
											(typeof cardExt?.avatarImageUrl === "string"
												? cardExt.avatarImageUrl
												: "");
										const fallbackUrl = rawFallbackUrl
											? resolveWebPublicAssetUrl(rawFallbackUrl)
											: null;
										const thumbCandidates =
											bundledCandidates.length > 0
												? bundledCandidates
												: [extractedThumb, fallbackUrl].filter(
														(u): u is string => Boolean(u),
													);
										return (
											<button
												data-track-id="web.settings-tab.reset-model"
												data-nva-id={entry.value}
												key={entry.baseKey}
												type="button"
												title={entry.tooltip}
												disabled={pendingNvaApply}
												aria-busy={pendingNvaApply || undefined}
												className={`vrm-list-item${entry.isSelected ? " vrm-list-item--active" : ""}`}
												data-usage-event="settings-tab.button-29.click"
												onClick={() => {
													void persistVideoAvatarSelection(entry.value);
													// #auto-apply: 즉시 반영. bare 이름 저장(절대경로 금지 — 뷰어가 경로 결합).
												}}
											>
												<AvatarThumb
													candidates={thumbCandidates}
													alt=""
													imgTestId="settings-nva-thumb"
												/>
												<span>{entry.label}</span>
											</button>
										);
									});
								})()}
							</div>
							{avatarImportPreview?.kind === "nva-files" && (
								<div
									className="settings-avatar-import-preview"
									data-testid="settings-avatar-import-preview"
									role="status"
								>
									<AvatarThumb
										candidates={
											avatarImportPreview.thumbUrl
												? [avatarImportPreview.thumbUrl]
												: []
										}
										alt={avatarImportPreview.label}
										imgTestId="settings-avatar-import-preview-img"
									/>
									<span className="settings-avatar-import-preview__label">
										{avatarImportPreview.label}
									</span>
									{avatarImportPreview.status === "loading" && (
										<span className="settings-applying-badge">
											<span className="discover-spinner" aria-hidden="true" />
											{t("studioNvaApply.applying")}
										</span>
									)}
								</div>
							)}
							{/* WO-03: 데스크톱은 네이티브 대화상자+IPC, 웹은 파일 선택+브라우저 저장. */}
							{!isWebMode() ? (
								<div style={{ display: "flex", gap: 8, marginTop: 8 }}>
									<button data-track-id="web.settings-tab.import-nva"
										type="button"
										className="voice-preview-btn"
										data-usage-event="settings-tab.handle-import-asset-30.click"
										onClick={() => handleImportAsset("nva-files")}

									>
										{t("settings.folderImport")}
									</button>
									{nvaModel && (
										<button data-track-id="web.settings-tab.remove-nva"
											type="button"
											className="voice-preview-btn"
											style={{ color: "var(--error-color, #f44)" }}
											onClick={() => handleDeleteAsset("nva-files", nvaModel)}
										>
											{t("settings.assetDelete")}
										</button>
									)}
								</div>
							) : (
								!isKioskDemo() && (
									<div style={{ display: "flex", gap: 8, marginTop: 8 }}>
										<input
											ref={nvaFileInputRef}
											type="file"
											accept=".nva"
											hidden
											data-testid="settings-nva-web-file-input"
											onChange={(event) => {
												const input = event.currentTarget;
												const picked = input.files?.[0] ?? null;
												input.value = "";
												void handleWebImportAsset("nva-files", picked);
											}}
										/>
										<button
											type="button"
											className="voice-preview-btn"
											data-testid="settings-nva-web-upload"
											data-track-id="settings.avatar.choose_nva"
											style={{ minHeight: 44 }}
											disabled={webAssetBusy !== null}
											onClick={() => nvaFileInputRef.current?.click()}
										>
											{t("settings.folderImport")}
										</button>
										{(() => {
											const selected = nvaModel
												? resolveWebNvaSelection(nvaModel, webUploadedNvas)
												: null;
											return selected ? (
												<button
													type="button"
													className="voice-preview-btn"
													data-testid="settings-nva-web-delete"
													data-track-id="settings.avatar.delete_nva"
													style={{ minHeight: 44, color: "var(--error-color, #f44)" }}
													disabled={webAssetBusy !== null}
													onClick={() =>
														void handleWebDeleteAsset("nva-files", selected)
													}
												>
													{t("settings.assetDelete")}
												</button>
											) : null;
										})()}
									</div>
								)
							)}
						</div>
					)}
					</>}
				</>
			)}
			{activeSettingsTab === "persona" && (
				<>
					{/* Everyday settings and existing cards. The web avatar tab owns themes. */}
					<div className="settings-section-divider">
						<span>{t("settings.personaSection")}</span>
					</div>

					<div
						data-testid="persona-card-shortcut"
						style={{
							display: "flex",
							flexDirection: "column",
							gap: 8,
							marginBottom: 12,
							padding: "10px 12px",
							borderRadius: 10,
							border: "1px solid var(--border-color, rgba(255,255,255,0.14))",
							background: "var(--bg-secondary)",
						}}
					>
						<div style={{ fontWeight: 700 }}>
							{t("settings.cardShortcutTitle")}
						</div>
						<p className="settings-hint" style={{ margin: 0 }}>
							{t("settings.cardShortcutBody")}
						</p>
						<div
							style={{
								display: "flex",
								flexWrap: "wrap",
								alignItems: "center",
								gap: 8,
							}}
						>
							<span data-testid="persona-active-role">
								{activeCardRole
									? t("settings.activeRoleNow", {
											name: activeCardRole.cardName,
										})
									: t("settings.activeRoleNone")}
							</span>
							{!requestedReturnApp ? (
								<button
									type="button"
									className="settings-save-btn"
									data-testid="persona-open-charcard-btn"
									data-track-id="settings.persona.open_charcard"
									style={{ minHeight: 44 }}
									onClick={() => void openCharCardApp()}
								>
									{t("settings.openCharCard")}
								</button>
							) : null}
							{activeCardRole ? (
								<button
									type="button"
									className="voice-preview-btn"
									data-testid="persona-end-roleplay-btn"
									data-track-id="settings.persona.end_roleplay"
									style={{ minHeight: 44 }}
									onClick={() => void endActiveRoleplay()}
								>
									{t("settings.endRoleplay")}
								</button>
							) : null}
						</div>
					</div>

					{/* 파인튜닝된 모델은 성격이 가중치에 있다. 여기서 또 얹으면 두 정의가
					    부딪힌다. 앞으로 파인튜닝 관련 설정이 늘어나면 이 자리에 모은다. */}
					<div className="settings-field settings-toggle-row">
						<label htmlFor="persona-disabled-toggle">
							{t("settings.personaDisabled")}
						</label>
						<input
							id="persona-disabled-toggle"
							type="checkbox"
							data-ui-control="switch"
							checked={personaDisabled}
							data-usage-event="settings-tab.set-persona-disabled-32.select"
							onChange={(e) => {
								setPersonaDisabled(e.target.checked);
								savePersonaFields({ personaDisabled: e.target.checked });
							}}
						/>
					</div>
					<div className="settings-hint">
						{t("settings.personaDisabledHint")}
					</div>
					{activeCardRole ? (
						<div
							className="settings-hint"
							data-testid="persona-roleplay-notice"
						>
							{t("settings.personaEditDuringRoleplay")}
						</div>
					) : null}

					<div className="settings-persona-form" data-testid="persona-form">
						<div className="settings-field">
							<button data-track-id="web.settings-tab.try-persona"
								type="button"
								className="settings-save-btn"
								data-testid="persona-example-btn"
								disabled={personaDisabled}
								onClick={() => {
									const ex = {
										agentName: t("settings.personaExampleName"),
										personality: t("settings.personaExamplePersonality"),
										tone: t("settings.personaExampleTone"),
										rules: t("settings.personaExampleRules"),
										greeting: t("settings.personaExampleGreeting"),
									};
									setAgentName(ex.agentName);
									setPersonaPersonality(ex.personality);
									setPersonaTone(ex.tone);
									setPersonaRules(ex.rules);
									setPersonaGreeting(ex.greeting);
									savePersonaFields(ex);
								}}
							>
								{t("settings.personaExampleBtn")}
							</button>
							<div className="settings-hint">
								{t("settings.personaExampleHint")}
							</div>
						</div>
						<div className="settings-persona-group" data-testid="persona-group-ai">
							<div className="settings-persona-group-title">
								{t("settings.personaAiSection")}
							</div>
						<div className="settings-field">
							<label htmlFor="persona-field-name">{t("settings.agentName")}</label>
							<input
								id="persona-field-name"
								data-testid="persona-field-name"
								type="text"
								className="settings-input"
								value={agentName}
								disabled={personaDisabled}
								onChange={(e) => setAgentName(e.target.value)}
								onBlur={(e) => savePersonaFields({ agentName: e.target.value })}
								placeholder={t("settings.personaNamePlaceholder")}
							/>
							<div className="settings-hint">{t("settings.personaNameHint")}</div>
						</div>
						<div className="settings-field">
							<label htmlFor="persona-field-personality">{t("settings.personaPersonality")}</label>
							<textarea
								id="persona-field-personality"
								data-testid="persona-field-personality"
								className="settings-persona-textarea"
								value={personaPersonality}
								placeholder={t("settings.personaPersonalityPlaceholder")}
								rows={2}
								disabled={personaDisabled}
								onChange={(e) => setPersonaPersonality(e.target.value)}
								onBlur={(e) => savePersonaFields({ personality: e.target.value })}
							/>
							<div className="settings-hint">{t("settings.personaPersonalityHint")}</div>
						</div>
						{FORMALITY_LOCALES.has(locale) && (
						<div className="settings-field">
							<label>{t("settings.speechStyle")}</label>
							<select
								className="settings-select"
								data-testid="settings-speech-style"
								value={speechStyle}
								disabled={personaDisabled}
								data-usage-event="settings-tab.set-speech-style-33.select"
								onChange={(e) => {
									setSpeechStyle(e.target.value);
									savePersonaFields({ speechStyle: e.target.value });
								}}
							>
								<option value="casual">
									{t("onboard.speechStyle.casual")}
								</option>
								<option value="formal">
									{t("onboard.speechStyle.formal")}
								</option>
							</select>
						</div>
						)}

						<div className="settings-field">
							<label htmlFor="persona-field-tone">{t("settings.personaTone")}</label>
							<textarea
								id="persona-field-tone"
								data-testid="persona-field-tone"
								className="settings-persona-textarea"
								value={personaTone}
								placeholder={t("settings.personaTonePlaceholder")}
								rows={2}
								disabled={personaDisabled}
								onChange={(e) => setPersonaTone(e.target.value)}
								onBlur={(e) => savePersonaFields({ tone: e.target.value })}
							/>
							<div className="settings-hint">
								{t(
									FORMALITY_LOCALES.has(locale)
										? "settings.personaToneHint"
										: "settings.personaToneHintPlain",
								)}
							</div>
						</div>
						<div className="settings-field">
							<label htmlFor="persona-field-rules">{t("settings.personaRules")}</label>
							<textarea
								id="persona-field-rules"
								data-testid="persona-field-rules"
								className="settings-persona-textarea"
								value={personaRules}
								placeholder={t("settings.personaRulesPlaceholder")}
								rows={4}
								disabled={personaDisabled}
								onChange={(e) => setPersonaRules(e.target.value)}
								onBlur={(e) => savePersonaFields({ rules: e.target.value })}
							/>
							<div className="settings-hint">{t("settings.personaRulesHint")}</div>
						</div>
						<div className="settings-field">
							<label htmlFor="persona-field-greeting">{t("settings.personaGreeting")}</label>
							<textarea
								id="persona-field-greeting"
								data-testid="persona-field-greeting"
								className="settings-persona-textarea"
								value={personaGreeting}
								placeholder={t("settings.personaGreetingPlaceholder")}
								rows={3}
								disabled={personaDisabled}
								onChange={(e) => setPersonaGreeting(e.target.value)}
								onBlur={(e) => savePersonaFields({ greeting: e.target.value })}
							/>
							<div className="settings-hint">{t("settings.personaGreetingHint")}</div>
						</div>
						</div>
						<div className="settings-persona-group" data-testid="persona-group-user">
							<div className="settings-persona-group-title">
								{t("settings.personaUserSection")}
							</div>
						<div className="settings-field">
							<label htmlFor="persona-user-name">{t("settings.userName")}</label>
							<input
								id="persona-user-name"
								data-testid="persona-user-name"
								type="text"
								className="settings-input"
								value={userName}
								disabled={personaDisabled}
								onChange={(e) => setUserName(e.target.value)}
								onBlur={(e) => savePersonaFields({ userName: e.target.value })}
							/>
						</div>
						{FORMALITY_LOCALES.has(locale) && (
						<div className="settings-field">
							<label htmlFor="persona-honorific">{t("settings.honorific")}</label>
							<input
								id="persona-honorific"
								data-testid="persona-honorific"
								type="text"
								className="settings-input"
								value={honorific}
								disabled={personaDisabled}
								onChange={(e) => setHonorific(e.target.value)}
								onBlur={(e) =>
									savePersonaFields({ honorific: e.target.value })
								}
								placeholder={t("onboard.speechStyle.honorificPlaceholder")}
							/>
						</div>
						)}
						</div>
						<details
							className="settings-persona-advanced"
							data-testid="persona-advanced"
							open={personaAdvancedOpen}
							onToggle={(e) => setPersonaAdvancedOpen(e.currentTarget.open)}
						>
							<summary>{t("settings.personaAdvanced")}</summary>
								<div className="settings-field">
									<label htmlFor="persona-input">{t("settings.personaDirect")}</label>
									{personaLooksCardDerived(persona, [
										resolveCardRole(loadConfig() ?? existing ?? null, userName, locale)
											?.roleplay,
									]) && !personaDisabled && (
										<span
											className="settings-hint"
											data-testid="persona-card-derived-badge"
										>
											{t("settings.personaCardDerived")}
										</span>
									)}
									{personaLooksCardDerived(persona, [
										resolveCardRole(loadConfig() ?? existing ?? null, userName, locale)
											?.roleplay,
									]) && !personaDisabled && (
										<button data-track-id="web.settings-tab.reset-persona"
											type="button"
											className="settings-save-btn"
											data-testid="persona-reset-default-btn"
											onClick={() => {
												setPersona(DEFAULT_PERSONA);
												savePersonaFields({ persona: DEFAULT_PERSONA });
											}}
										>
											{t("settings.personaResetDefault")}
										</button>
									)}
									<textarea
										id="persona-input"
										className="settings-persona-textarea"
										value={persona}
										onChange={(e) => setPersona(e.target.value)}
										onBlur={(e) => savePersonaFields({ persona: e.target.value })}
										rows={6}
										disabled={personaDisabled}
									/>
									<div className="settings-hint">{t("settings.personaHint")}</div>
								</div>

						</details>
						{personaSaveError ? (
							<div
								className="settings-persona-save-notice settings-persona-save-notice--error"
								role="alert"
								data-testid="persona-save-error"
							>
								{t("settings.personaSaveError")}
							</div>
						) : (
							personaSavedAt && (
								<div
									className="settings-persona-save-notice"
									role="status"
									data-testid="persona-save-status"
								>
									{t("settings.personaSaved")}
								</div>
							)
						)}
					</div>

					{renderCharacterSettings(usesWebAgentCore() && !isKioskDemo() ? "cards" : "all")}
				</>
			)}
			{activeSettingsTab === "profile" && (
				<>
					{usesWebAgentCore() && !isKioskDemo() && isSettingsActive && (
						<Suspense fallback={null}>
							<WebVisualAgentSlugSettings />
						</Suspense>
					)}
					<div className="settings-section-divider">
						<span>{t(webPreferences ? "settings.account" : "settings.engineSection")}</span>
					</div>

					{/* 내부 슬롯/게이트 설명 카드 — 일반 사용자에게 불필요한 개발자 정보
					    (2026-08-18 루크). DEV 빌드에서만 노출; 로그인 진입은 프로바이더
					    선택 경로(nextain 선택 시 startLabLogin)가 담당하므로 기능 손실 없음. */}
					{import.meta.env.DEV && (
						<div className="settings-field" data-testid="slot-gate">
							<label>{t("settings.slot.gate")}</label>
							<div className="settings-hint">{t("settings.slot.gateHint")}</div>
							<div
								style={{
									display: "flex",
									gap: 8,
									marginTop: 8,
									flexWrap: "wrap",
									alignItems: "center",
								}}
							>
								<span data-testid="slot-gate-mode">
									{gateMode === "naia"
										? t("settings.slot.gateNaia")
										: t("settings.slot.gateByo")}
								</span>
								{gateMode === "naia" ? (
									<button data-track-id="web.settings-tab.apply-defaults"
										type="button"
										data-testid="slot-apply-defaults"
										className="voice-preview-btn"
										data-usage-event="settings-tab.handle-apply-naia-defaults-34.click"
										onClick={handleApplyNaiaDefaults}
									>
										{t("settings.slot.applyDefaults")}
									</button>
								) : (
									<button data-track-id="web.settings-tab.login-slot"
										type="button"
										data-testid="slot-login-naia"
										className="voice-preview-btn"
										data-usage-event="settings-tab.start-lab-login-35.click"
										onClick={startLabLogin}
									>
										{t("settings.slot.loginNaia")}
									</button>
								)}
							</div>
						</div>
					)}

					{/* #1 통합: NAIA 계정 관리(잔액/대시보드/연결끊기) = 게이트 바로 아래.
					    게이트가 로그인(byo 분기)을 담당; 여기는 connected 상태 UI. */}
					{(!naiaKey || naiaKeyUnauthorized) && (
						<div className="settings-field" data-testid="profile-naia-login">
							<label>{t("settings.labSection")}</label>
							<div className="settings-hint">
								{naiaKeyUnauthorized
									? t("settings.labKeyExpired")
									: t("settings.labDisconnected")}
							</div>
							<button data-track-id="web.settings-tab.login-profile"
								type="button"
								data-testid="profile-login-naia"
								className="voice-preview-btn"
								data-usage-event="settings-tab.start-lab-login-36.click"
								onClick={startLabLogin}
							>
								{t("settings.labConnect")}
							</button>
						</div>
					)}

					{naiaKey && !naiaKeyUnauthorized && (
						<div className="settings-field" data-testid="profile-naia-account">
							<label>{t("settings.labConnected")}</label>
							<div className="lab-info-block">
								{naiaUserId && (
									<span className="lab-user-id">{naiaUserId}</span>
								)}
								<div className="lab-balance-row">
									<span className="lab-balance-label">
										{t(usesWebAgentCore() ? "cost.labBalance" : "settings.labBalance")}
									</span>
									<span
										className="lab-balance-value"
										title={
											!usesWebAgentCore() && labBalance !== null && labBalance >= 1000
												? formatCreditBalance(labBalance, true)
												: undefined
										}
									>
										{labBalanceLoading
											? t("settings.labBalanceLoading")
											: labBalanceError
												? t("cost.labError")
												: labBalance !== null
															? formatCreditBalance(labBalance)
													: "-"}
									</span>
									{!labBalanceLoading && labBalanceError && (
										// 조회 실패는 알림이고, 알림에는 다음 행동이 있어야 한다.
										<button data-track-id="web.settings-tab.retry-balance"
											type="button"
											className="voice-preview-btn"
											data-testid="lab-balance-retry"
											data-usage-event="settings-tab.button-37.click"
											onClick={() => {
												if (naiaKey) void fetchLabBalance(naiaKey);
											}}
										>
											{t("common.retry")}
										</button>
									)}
								</div>
								<div className="lab-actions-row">
									{!paymentLinksHidden && (
										<>
											<button data-track-id="web.settings-tab.open-balance"
												type="button"
												className="voice-preview-btn"
												data-usage-event="settings-tab.open-url-38.click"
												onClick={() =>
													openUrl(
														`${getNaiaWebBaseUrl()}/${locale}/dashboard`,
													).catch(() => {})
												}
											>
												{t("settings.labDashboard")}
											</button>
											<button data-track-id="web.settings-tab.open-account"
												type="button"
												className="voice-preview-btn"
												data-usage-event="settings-tab.open-url-39.click"
												onClick={() =>
													openUrl(
														`${getNaiaWebBaseUrl()}/${locale}/billing`,
													).catch(() => {})
												}
											>
												{t("cost.labCharge")}
											</button>
										</>
									)}
									{showLabDisconnect ? (
										<div className="reset-confirm-app" style={{ marginTop: 8 }}>
											<p className="reset-confirm-msg">
												{t("settings.labDisconnectConfirm")}
											</p>
											<div className="reset-confirm-actions">
												<button data-track-id="web.settings-tab.stop-sessions"
													type="button"
													className="settings-reset-btn"
													data-usage-event="settings-tab.stop-open-code-project-agent-sessions-40.click"
													onClick={async () => {
														const sourceAdkPath = getAdkPath();
														const sourceSecureStorePath = getSecureStorePath();
														if (!sourceAdkPath) {
															if (usesWebAgentCore()) {
																logoutWebSession();
																setNaiaKeyState("");
																setNaiaUserIdState("");
																setLabBalance(null);
																setShowLabDisconnect(false);
															}
															return;
														}
														if (!usesWebAgentCore()) {
															try {
																await stopOpenCodeProjectAgentSessions();
															} catch (error) {
																Logger.warn(
																	"Settings",
																	"Naia logout stopped before changing credentials",
																	{
																		reason:
																			error instanceof Error
																				? error.message
																				: "stop_failed",
																	},
																);
																setError(t("settings.saveFailed"));
																return;
															}
														}
														try {
															clearLocalVoiceAccessToken();
															if (!usesWebAgentCore()) {
																await invoke("stop_voxcpm2");
															}
														} catch {
															/* already stopped */
														}
														if (getAdkPath() !== sourceAdkPath) return;
														setCascadeRunning(false);
														useCascadeAvatarStore
															.getState()
															.setLocalFacadeUrl(null);
														naiaCredentialEpochRef.current += 1;
														setNaiaKeyState("");
														setSecureNaiaCredentialReady(false);
														setNaiaUserIdState("");
														setLabBalance(null);
														setNaiaKeyUnauthorized(false);
														// FR-LLM-LOGOUT.1: 로그인하지 않은 상태의 LLM 은 로컬이거나
														// "LLM 없음"이다. 이미 고른 CLI·로컬 제공자는 그대로 둔다.
														const priorConfig = loadConfig();
														const priorMain = priorConfig
															? effectiveMainRole(priorConfig)
															: {};
														const loggedOutLlm = keepsProviderWhenLoggedOut(
															priorMain.provider,
														)
															? {
																	provider: priorMain.provider ?? "",
																	model: priorMain.model ?? "",
																}
															: await resolveLoggedOutLlm(
																	priorConfig?.ollamaHost,
																);
														if (getAdkPath() !== sourceAdkPath) return;
														setProvider(loggedOutLlm.provider);
														setModel(loggedOutLlm.model);
														setShowLabDisconnect(false);
														if (sourceSecureStorePath)
															await deleteSecretKeyAtPath(
																"naiaKey",
																sourceSecureStorePath,
															);
														if (getAdkPath() !== sourceAdkPath) return;
														const current = loadConfig();
														if (current) {
															const loggedOutBase = {
																...current,
																provider: loggedOutLlm.provider,
																model: loggedOutLlm.model,
																ttsProvider:
																	current.ttsProvider === "nextain"
																		? usesWebAgentCore()
																			? "browser"
																			: "edge"
																		: current.ttsProvider,
																sttProvider:
																	current.sttProvider === "nextain"
																		? ""
																		: current.sttProvider,
																naiaKey: undefined,
																naiaUserId: undefined,
															};
															const loggedOutConfig = writeConfiguredLlmRole(
																loggedOutBase,
																"main",
																{
																	provider: loggedOutBase.provider,
																	model: loggedOutBase.model,
																},
															);
															saveConfig(loggedOutConfig);
															await writeNaiaConfigAtPath(
																loggedOutConfig as unknown as Record<
																	string,
																	unknown
																>,
																sourceAdkPath,
															);
															if (getAdkPath() !== sourceAdkPath) return;
															await writeSlotsManifest(
																loggedOutConfig,
																undefined,
																sourceAdkPath,
															);
															if (getAdkPath() !== sourceAdkPath) return;
															await sendAuthUpdateStrict("", sourceAdkPath);
															await reloadAgentSettings();
														}
														if (usesWebAgentCore()) {
															logoutWebSession();
														}
													}}
												>
													{t("settings.labDisconnect")}
												</button>
												<button data-track-id="web.settings-tab.disconnect"
													type="button"
													className="settings-cancel-btn"
													data-usage-event="settings-tab.set-show-lab-disconnect-41.click"
													onClick={() => setShowLabDisconnect(false)}
												>
													{t("settings.cancel")}
												</button>
											</div>
										</div>
									) : !isKioskDemo() ? (
										<button data-track-id="web.settings-tab.cancel-disconnect"
											type="button"
											className="voice-preview-btn lab-disconnect-btn"
											data-usage-event="settings-tab.set-show-lab-disconnect-42.click"
											onClick={async () => {
												if (usesWebAgentCore()) {
													const hasFiles = await hasUserOpfsFiles().catch(
														() => false,
													);
													if (hasFiles) {
														setShowWebLogoutBackupModal(true);
														return;
													}
												}
												setShowLabDisconnect(true);
											}}
										>
											{t("settings.labDisconnect")}
										</button>
									) : null}
									{usesWebAgentCore() && !isKioskDemo() && (
										<WebLogoutBackupModal
											open={showWebLogoutBackupModal}
											onClose={() => setShowWebLogoutBackupModal(false)}
											onCompleteLogout={async () => {
												const sourceAdkPath = getAdkPath();
												const sourceSecureStorePath = getSecureStorePath();
												try {
													clearLocalVoiceAccessToken();
												} catch {
													/* ignore */
												}
												naiaCredentialEpochRef.current += 1;
												setNaiaKeyState("");
												setSecureNaiaCredentialReady(false);
												setNaiaUserIdState("");
												setLabBalance(null);
												setNaiaKeyUnauthorized(false);
												setShowLabDisconnect(false);
												if (sourceSecureStorePath) {
													await deleteSecretKeyAtPath(
														"naiaKey",
														sourceSecureStorePath,
													).catch(() => {});
												}
												const current = loadConfig();
												if (current && sourceAdkPath) {
													const loggedOutBase = {
														...current,
														ttsProvider:
															current.ttsProvider === "nextain"
																? usesWebAgentCore()
																	? "browser"
																	: "edge"
																: current.ttsProvider,
														sttProvider:
															current.sttProvider === "nextain"
																? ""
																: current.sttProvider,
														naiaKey: undefined,
														naiaUserId: undefined,
													};
													saveConfig(loggedOutBase);
													await writeNaiaConfigAtPath(
														loggedOutBase as unknown as Record<string, unknown>,
														sourceAdkPath,
													).catch(() => {});
													await sendAuthUpdateStrict("", sourceAdkPath).catch(
														() => {},
													);
												}
												logoutWebSession();
											}}
										/>
									)}
								</div>
							</div>
						</div>
					)}

					{usesWebAgentCore() && !isKioskDemo() && (
						<div className="settings-field" data-testid="web-coupon-section">
							<label htmlFor="web-coupon-input">
								{t("settings.couponTitle")}
							</label>
							<div className="settings-hint">{t("settings.couponHint")}</div>
							<div className="web-coupon-row">
								<input
									id="web-coupon-input"
									type="text"
									className="web-coupon-input"
									data-testid="web-coupon-input"
									value={couponInput}
									placeholder={t("settings.couponPlaceholder")}
									disabled={couponSubmitting}
									onChange={(e) => setCouponInput(e.target.value)}
									onKeyDown={(e) => {
										if (e.key === "Enter") {
											e.preventDefault();
											void handleRedeemWebCoupon();
										}
									}}
								/>
								<button data-track-id="web.settings-tab.redeem-coupon"
									type="button"
									className="voice-preview-btn web-coupon-submit"
									data-testid="web-coupon-submit"
									disabled={couponSubmitting}
									onClick={() => void handleRedeemWebCoupon()}
								>
									{couponSubmitting
										? t("settings.couponSubmitting")
										: t("settings.couponSubmit")}
								</button>
							</div>
							{couponFeedback && (
								<div
									className={`web-coupon-feedback web-coupon-feedback--${couponFeedback.kind}`}
									data-testid="web-coupon-feedback"
									role={couponFeedback.kind === "error" ? "alert" : "status"}
								>
									{couponFeedback.text}
								</div>
							)}
						</div>
					)}

					{!webPreferences && renderSlots()}
				</>
			)}
			{activeSettingsTab === "brain" && (
				<>
					<div className="settings-section-divider">
						<span>{t("settings.aiSection")}</span>
					</div>

					<div className="settings-field">
						<label htmlFor="provider-select">{t("settings.provider")}</label>
						{isKioskDemo() ? (
							<div id="provider-select" data-testid="provider-single">
								{getLlmProvider("nextain")?.name ?? "Naia"}
							</div>
						) : (
							<select
								id="provider-select"
								value={bridgeBrainSelected ? "local-bridge" : provider}
								data-usage-event="settings-tab.handle-provider-change-50.select"
								onChange={(e) => {
									const nextVal = e.target.value;
									if (nextVal === "local-bridge") {
										setBridgeBrainSelected(true);
										setBridgePaired(Boolean(getLocalBridgeToken()));
										if (getLocalBridgeToken()) {
											activateLocalBridgeEngine();
										}
										return;
									}
									setBridgeBrainSelected(false);
									if (getWebChatEngine() === "local-bridge") {
										deactivateLocalBridgeEngine();
									}
									handleProviderChange(nextVal as ProviderId);
								}}
							>
								{listLlmProviders().map((p) => (
									<option key={p.id} value={p.id} disabled={p.disabled}>
										{p.name}
										{isRecommendedLocalValue(activeLocalTier, "main", p.id)
											? ` · ${t("settings.tierRecommendBadge")}`
											: ""}
									</option>
								))}
								<option value="local-bridge">
									{t("general.localBridge")}
								</option>
							</select>
						)}

						{slotRecommendation(activeLocalTier, "main") && (
							<div className="settings-hint" data-testid="main-tier-hint">
								{t("settings.tierRecommendSummary")}: ollama (
								{t("settings.tierRecommendLocalTag")})
							</div>
						)}
					</div>

					{bridgeBrainSelected && !isKioskDemo() && (
						<LocalBridgeSettingsSection
							embeddedInBrain
							viewMode="brain-only"
							onOpenConnectionSettings={() => chooseCategory("local")}
							onBridgeActivated={() => {
								setBridgeBrainSelected(true);
								setBridgePaired(Boolean(getLocalBridgeToken()));
							}}
							onBridgeDeactivated={() => {
								setBridgeBrainSelected(false);
								setBridgePaired(Boolean(getLocalBridgeToken()));
							}}
						/>
					)}

					{!bridgeBrainSelected && (
						<>
					{/* API key — shown before model selector so user can enter key first */}
					{provider === "codex" && (
						<div className="settings-field" data-testid="codex-readiness">
							<span>{t("settings.codexReadiness")}</span>
							<div className="settings-hint">
								{t("settings.codexReadinessHint")}
							</div>
							<div className="settings-row codex-readiness-actions">
								<span aria-live="polite" data-testid="codex-readiness-status">
									{t(CODEX_PREFLIGHT_LABELS[codexPreflightStatus])}
								</span>
								<button
									type="button"
									className="btn-secondary"
									data-testid="codex-readiness-check"
									disabled={codexPreflightStatus === "checking"}
									data-usage-event="settings-tab.button-51.click"
									onClick={() => void checkCodexReadiness()}
								>
									{t("settings.codexReadinessCheck")}
								</button>
							</div>
						</div>
					)}

					{provider === "grok" && (
						<div className="settings-field" data-testid="grok-readiness">
							<span>{t("settings.grokReadiness")}</span>
							<div className="settings-hint">
								{t("settings.grokReadinessHint")}
							</div>
							<div className="settings-row grok-readiness-actions">
								<span aria-live="polite" data-testid="grok-readiness-status">
									{t(GROK_PREFLIGHT_LABELS[grokPreflightStatus])}
								</span>
								<button
									type="button"
									className="btn-secondary"
									data-testid="grok-readiness-check"
									disabled={grokPreflightStatus === "checking"}
									data-usage-event="settings-tab.button-52.click"
									onClick={() => void checkGrokReadiness()}
								>
									{t("settings.grokReadinessCheck")}
								</button>
							</div>
						</div>
					)}

					{provider === "claude-code-cli" && (
						<div className="settings-field" data-testid="claude-readiness">
							<span>{t("settings.claudeReadiness")}</span>
							<div className="settings-hint">
								{t("settings.claudeReadinessHint")}
							</div>
							<div className="settings-row claude-readiness-actions">
								<span aria-live="polite" data-testid="claude-readiness-status">
									{t(CLAUDE_PREFLIGHT_LABELS[claudePreflightStatus])}
								</span>
								<button
									type="button"
									className="btn-secondary"
									data-testid="claude-readiness-check"
									disabled={claudePreflightStatus === "checking"}
									data-usage-event="settings-tab.button-53.click"
									onClick={() => void checkClaudeReadiness()}
								>
									{t("settings.claudeReadinessCheck")}
								</button>
							</div>
						</div>
					)}

					{provider !== "nextain" &&
						(!isApiKeyOptional(provider) || provider === "ollama") && (
							<div className="settings-field">
								<label htmlFor="apikey-input">{t("settings.apiKey")}</label>
								<input
									id="apikey-input"
									type="password"
									value={apiKey}
									onChange={(e) => {
										setApiKey(e.target.value);
										setError("");
									}}
									onBlur={(e) => {
										if (usesWebAgentCore() && e.target.value.trim()) {
											persistConfig({ apiKey: e.target.value.trim() });
										}
									}}
									placeholder={
										hasStoredApiKey
											? t("general.keySaved")
											: "sk-..."
									}
								/>
							</div>
						)}

					{provider === "ollama" && (
						<div className="settings-field">
							<label htmlFor="ollama-host-input">Ollama Host</label>
							<input
								id="ollama-host-input"
								type="text"
								value={ollamaHost}
								onChange={(e) => {
									ollamaPullSelectionRevisionRef.current += 1;
									setOllamaHost(e.target.value);
								}}
								onBlur={(e) => persistConfig({ ollamaHost: e.target.value })}
								placeholder={DEFAULT_OLLAMA_HOST}
							/>
							<div
								className="settings-hint"
								role="status"
								aria-live="polite"
								data-testid="ollama-runtime-status"
							>
								{ollamaRuntime
									? `${t("settings.ollamaRuntimeLabel")}: ${t(ollamaServerStateMessageKey(ollamaRuntime.serverState))}`
									: ollamaConnected
										? t("settings.ollamaConnected", {
												n: (dynamicModels.ollama ?? []).length,
											})
										: t("settings.ollamaDisconnected")}
								{ollamaRuntime?.modelCount !== null &&
									ollamaRuntime?.modelCount !== undefined && (
										<span>
											{` · ${t("settings.ollamaConnected", { n: ollamaRuntime.modelCount })}`}
										</span>
									)}
								{ollamaRuntime &&
									(ollamaRuntime.reservation?.status === "denied" ||
										ollamaRuntime.error) && (
										<p>
											{t(
												ollamaAdmissionMessageKey(
													ollamaRuntime.reservation?.reasonCode ??
														ollamaRuntime.error?.reasonCode ??
														ollamaRuntime.error?.code ??
														"reservation_denied",
												),
											)}
										</p>
									)}
								{provider === "ollama" &&
									matchesOllamaThinkingUnsupportedStatus(
										ollamaThinkingUnsupportedStatus,
										ollamaHost,
										model,
									) && (
										<p role="status" data-testid="ollama-thinking-unsupported">
											{t("settings.ollamaThinkingUnsupported")}
										</p>
									)}
							</div>
							<div className="settings-field">
								{isManagedOllamaHost(ollamaHost) &&
									ollamaRuntime?.serverState !== "ready_managed" &&
									ollamaRuntime?.serverState !== "ready_external_local" && (
										<button
											className="voice-preview-btn"
											data-testid="ollama-runtime-start"
											disabled={ollamaRuntimeBusy || ollamaRuntimeStartPending}
											data-usage-event="settings-tab.set-ollama-runtime-busy-54.click"
											onClick={async () => {
												setOllamaRuntimeBusy(true);
												const revision = ollamaRuntimeRevisionRef.current;
												try {
													await invoke("ollama_runtime_start", {
														host: ollamaHost,
														deviceId: null,
													});
													if (ollamaRuntimeRevisionRef.current === revision) {
														const snapshot =
															await fetchOllamaRuntimeSnapshot(ollamaHost);
														if (ollamaRuntimeRevisionRef.current === revision)
															setOllamaRuntime(snapshot);
													}
												} catch {
													setOllamaRuntime(null);
												} finally {
													setOllamaRuntimeBusy(false);
												}
											}}
										>
											{t("settings.ollamaStart")}
										</button>
									)}
								{ollamaRuntime?.serverState === "ready_managed" && (
									<button
										className="voice-preview-btn"
										data-testid="ollama-runtime-stop"
										disabled={ollamaRuntimeBusy}
										data-usage-event="settings-tab.set-ollama-runtime-busy-55.click"
										onClick={async () => {
											setOllamaRuntimeBusy(true);
											try {
												await invoke("ollama_runtime_stop");
											} catch {
												setOllamaRuntime(null);
											} finally {
												setOllamaRuntimeBusy(false);
											}
										}}
									>
										{t("settings.ollamaStop")}
									</button>
								)}
							</div>
							<section
								className="settings-field"
								aria-labelledby="ollama-model-pull-title"
								data-testid="ollama-model-pull"
							>
								<h3 id="ollama-model-pull-title">
									{t("settings.ollamaPullTitle")}
								</h3>
								<p className="settings-hint">
									{t("settings.ollamaPullVramNotice")}
								</p>
								{ollamaModelPolicyError && (
									<p role="alert">{t("settings.ollamaPullCatalogFailed")}</p>
								)}
								{ollamaModelPolicy && (
									<>
										{ollamaModelPolicy.candidates.length === 0 && (
											<p role="status" data-testid="ollama-pull-no-candidates">
												{t("settings.ollamaPullNoCandidates")}
											</p>
										)}
										<label htmlFor="ollama-pull-model-select">
											{t("settings.ollamaPullCandidateLabel")}
										</label>
										<select
											id="ollama-pull-model-select"
											data-testid="ollama-pull-model-select"
											value={ollamaPullTag}
											disabled={ollamaPullActive || ollamaPullBusy}
											data-usage-event="settings-tab.set-ollama-pull-tag-56.select"
											onChange={(event) => {
												setOllamaPullTag(event.target.value);
												setOllamaPullConfirming(false);
												setOllamaPullSnapshot(null);
												setOllamaPullProgress(null);
												setOllamaPullError(null);
												ollamaPullActiveRef.current = null;
												ollamaPullOriginRef.current = null;
											}}
										>
											<option value="">
												{t("settings.ollamaPullChooseCandidate")}
											</option>
											{ollamaModelPolicy.candidates.map((candidate) => (
												<option key={candidate.id} value={candidate.tag}>
													{candidate.displayName} ({candidate.publishedSize})
												</option>
											))}
										</select>
										{selectedOllamaPullCandidate && (
											<dl data-testid="ollama-pull-candidate-details">
												<dt>{t("settings.ollamaPullTagLabel")}</dt>
												<dd data-testid="ollama-pull-exact-tag">
													{selectedOllamaPullCandidate.tag}
												</dd>
												<dt>{t("settings.ollamaPullSizeLabel")}</dt>
												<dd>{selectedOllamaPullCandidate.publishedSize}</dd>
												<dt>{t("settings.ollamaPullSourceLabel")}</dt>
												<dd>
													<a
														href={selectedOllamaPullCandidate.sourceUrl}
														target="_blank"
														rel="noreferrer"
													>
														{t("settings.ollamaPullSourceLink")}
													</a>
												</dd>
												<dt>{t("settings.ollamaPullQuantizationLabel")}</dt>
												<dd>{selectedOllamaPullCandidate.quantization}</dd>
												<dt>{t("settings.ollamaPullContextMaxLabel")}</dt>
												<dd>
													{new Intl.NumberFormat().format(
														selectedOllamaPullCandidate.publishedContextTokens,
													)}
												</dd>
												{ollamaModelPolicy.showLicense === true && (
													<>
														<dt>{t("settings.ollamaPullLicenseLabel")}</dt>
														<dd>
															<a
																href={selectedOllamaPullCandidate.licenseUrl}
																target="_blank"
																rel="noreferrer"
															>
																{selectedOllamaPullCandidate.license}
															</a>
														</dd>
													</>
												)}
											</dl>
										)}
										{selectedOllamaPullCandidate &&
											selectedOllamaPullCandidate.minimumFreeBytes !== null &&
											ollamaModelPolicy.diskSpaceMultiplier !== null &&
											ollamaModelPolicy.modelStoreAvailableBytes !== null && (
												<p
													role="status"
													data-testid="ollama-pull-disk-requirement"
												>
													{t("settings.ollamaPullDiskRequirement", {
														requiredBytes: new Intl.NumberFormat().format(
															selectedOllamaPullCandidate.minimumFreeBytes,
														),
														multiplier: ollamaModelPolicy.diskSpaceMultiplier,
														availableBytes: new Intl.NumberFormat().format(
															ollamaModelPolicy.modelStoreAvailableBytes,
														),
													})}
												</p>
											)}
										{ollamaModelPolicy.showLicense === null && (
											<p
												role="status"
												data-testid="ollama-pull-license-pending"
											>
												{t("settings.ollamaPullLicensePolicyPending")}
											</p>
										)}
										{ollamaModelPolicy.defaultModelTag === null && (
											<p
												role="status"
												data-testid="ollama-pull-default-pending"
											>
												{t("settings.ollamaPullDefaultPending")}
											</p>
										)}
										{(ollamaModelPolicy.measuredPeakVramBytes === null ||
											ollamaModelPolicy.selectionHeadroomBytes === null) && (
											<p role="status" data-testid="ollama-pull-vram-pending">
												{t("settings.ollamaPullVramSelectionPending")}
											</p>
										)}
										{ollamaModelPolicy.automaticSelectionPolicy ===
											"manual_only_until_measured" && (
											<p
												role="status"
												data-testid="ollama-pull-manual-selection-only"
											>
												{t("settings.ollamaPullManualSelectionOnly")}
											</p>
										)}
										{(ollamaModelPolicy.pullStartPolicy !==
											"user_confirmed_exact_tag" ||
											ollamaModelPolicy.automaticSelectionPolicy !==
												"manual_only_until_measured" ||
											ollamaModelPolicy.diskSpaceMultiplier === null ||
											ollamaModelPolicy.modelStoreOverride === null ||
											ollamaModelPolicy.modelStoreAvailableBytes === null ||
											!selectedOllamaPullCandidate ||
											selectedOllamaPullCandidate.minimumFreeBytes ===
												null) && (
											<p role="status" data-testid="ollama-pull-policy-pending">
												{t("settings.ollamaPullStartPolicyPending")}
											</p>
										)}
									</>
								)}
								{!isManagedOllamaHost(ollamaHost) && (
									<p role="status" data-testid="ollama-pull-managed-only">
										{t("settings.ollamaPullManagedOnly")}
									</p>
								)}
								{isManagedOllamaHost(ollamaHost) &&
									ollamaRuntime?.serverState !== "ready_managed" && (
										<p role="status" data-testid="ollama-pull-server-not-ready">
											{t("settings.ollamaPullManagedServerNotReady")}
										</p>
									)}
								{ollamaPullSnapshot && (
									<p
										role="status"
										aria-live="polite"
										data-testid="ollama-pull-state"
									>
										{t(
											ollamaModelPullStateMessageKey(ollamaPullSnapshot.state),
										)}
										{ollamaPullSnapshot.stage && (
											<span>
												{` · ${t("settings.ollamaPullStageDetail", { stage: ollamaPullSnapshot.stage })}`}
											</span>
										)}
									</p>
								)}
								{ollamaPullProgress && (
									<div
										data-testid="ollama-pull-progress"
										role="status"
										aria-live="polite"
									>
										{ollamaPullProgress.total !== null &&
										ollamaPullProgress.total > 0 &&
										ollamaPullProgress.completed !== null ? (
											<>
												<progress
													max={100}
													value={Math.min(
														100,
														Math.max(
															0,
															(ollamaPullProgress.completed /
																ollamaPullProgress.total) *
																100,
														),
													)}
													aria-label={t("settings.ollamaPullOverallProgress")}
												/>
												<p>
													{t("settings.ollamaPullProgressBytes", {
														completed: formatModelBytes(
															ollamaPullProgress.completed,
														),
														total: formatModelBytes(ollamaPullProgress.total),
														percent: Math.min(
															100,
															Math.max(
																0,
																Math.round(
																	(ollamaPullProgress.completed /
																		ollamaPullProgress.total) *
																		100,
																),
															),
														),
													})}
												</p>
											</>
										) : ollamaPullProgress.layerPercent !== null ? (
											<>
												<progress
													max={100}
													value={Math.min(
														100,
														Math.max(0, ollamaPullProgress.layerPercent),
													)}
													aria-label={t(
														"settings.ollamaPullLayerProgressLabel",
													)}
												/>
												<p>
													{t("settings.ollamaPullLayerProgress", {
														percent: Math.min(
															100,
															Math.max(
																0,
																Math.round(ollamaPullProgress.layerPercent),
															),
														),
													})}
												</p>
											</>
										) : (
											<p>{t("settings.ollamaPullProgressUnknown")}</p>
										)}
										{ollamaPullProgress.phase && (
											<p>
												{t("settings.ollamaPullPhaseDetail", {
													phase: ollamaPullProgress.phase,
												})}
											</p>
										)}
									</div>
								)}
								{currentOllamaPullError && (
									<p
										role="alert"
										aria-live="assertive"
										data-testid="ollama-pull-error"
									>
										{t(
											ollamaModelPullErrorMessageKey(
												currentOllamaPullError.code,
											),
										)}
										{currentOllamaPullError.code === "disk_space_low" &&
											currentOllamaPullError.requiredBytes !== undefined &&
											currentOllamaPullError.availableBytes !== undefined && (
												<span data-testid="ollama-pull-disk-error-details">
													{` · ${t("settings.ollamaPullDiskSpaceObserved", {
														requiredBytes: new Intl.NumberFormat().format(
															currentOllamaPullError.requiredBytes,
														),
														availableBytes: new Intl.NumberFormat().format(
															currentOllamaPullError.availableBytes,
														),
													})}`}
												</span>
											)}
										<span>
											{` · ${t("settings.ollamaPullErrorStage", { stage: currentOllamaPullError.stage })}`}
										</span>
									</p>
								)}
								{ollamaPullConfirming ? (
									<div
										role="group"
										aria-label={t("settings.ollamaPullConfirmGroup")}
									>
										<p>
											{t("settings.ollamaPullConfirmExactTag", {
												tag: ollamaPullTag,
											})}
										</p>
										<button
											className="voice-preview-btn"
											data-testid="ollama-pull-confirm"
											disabled={!canStartOllamaModelPull}
											data-usage-event="settings-tab.set-ollama-pull-confirming-57.click"
											onClick={() => {
												setOllamaPullConfirming(false);
												beginOllamaModelPull(ollamaPullTag, false);
											}}
										>
											{t("settings.ollamaPullConfirmButton")}
										</button>
										<button
											className="btn-secondary"
											data-testid="ollama-pull-confirm-dismiss"
											data-usage-event="settings-tab.set-ollama-pull-confirming-58.click"
											onClick={() => setOllamaPullConfirming(false)}
										>
											{t("settings.ollamaPullKeepUnchanged")}
										</button>
									</div>
								) : (
									<button
										className="voice-preview-btn"
										data-testid="ollama-pull-request-confirmation"
										disabled={!canStartOllamaModelPull}
										data-usage-event="settings-tab.set-ollama-pull-confirming-59.click"
										onClick={() => setOllamaPullConfirming(true)}
									>
										{t("settings.ollamaPullReviewButton")}
									</button>
								)}
								{ollamaPullActive && (
									<button
										className="btn-secondary"
										data-testid="ollama-pull-cancel"
										disabled={ollamaPullCancelBusy}
										data-usage-event="settings-tab.button-60.click"
										onClick={cancelOllamaModelPullNow}
									>
										{t("settings.ollamaPullCancelButton")}
									</button>
								)}
								{(ollamaPullSnapshot?.state === "paused" ||
									(ollamaPullSnapshot?.state === "failed" &&
										currentOllamaPullError?.retryable)) && (
									<button
										className="btn-secondary"
										data-testid="ollama-pull-retry"
										disabled={!canStartOllamaModelPull}
										data-usage-event="settings-tab.button-61.click"
										onClick={() => beginOllamaModelPull(ollamaPullTag, true)}
									>
										{t("settings.ollamaPullRetryButton")}
									</button>
								)}
							</section>
						</div>
					)}
					{provider === "vllm" && (
						<div className="settings-field">
							<label>vLLM Host</label>
							<input
								type="text"
								value={vllmHost}
								onChange={(e) => setVllmHost(e.target.value)}
								onBlur={(e) => persistConfig({ vllmHost: e.target.value })}
								placeholder={DEFAULT_VLLM_HOST}
							/>
							<div className="settings-hint">
								{vllmConnected
									? t("general.vllmConnected", { count: String((dynamicModels.vllm ?? []).length) })
									: t("general.vllmOffline")}
							</div>
						</div>
					)}
					<div className="settings-model-roles">
					<div className="settings-field">
						<label htmlFor="model-select">{t("settings.mainModel")}</label>
						{provider === "nextain" && !hideModelPicker ? (
							<>
								<label htmlFor="model-sort-mode">
									{t("settings.modelSort")}
								</label>
								<select
									id="model-sort-mode"
									data-testid="model-sort-mode"
									value={modelSortMode}
									data-usage-event="settings-tab.set-model-sort-mode-62.select"
									onChange={(event) => {
										const nextMode = event.target.value as ModelSortMode;
										setModelSortMode(nextMode);
										persistConfig({ modelSortMode: nextMode });
									}}
								>
									<option value="recommended">{t("settings.modelSortRecommended")}</option>
									<option value="price">{t("settings.modelSortPrice")}</option>
									<option value="performance">
										{t("settings.modelSortPerformance")}
									</option>
								</select>
								{modelSortMode === "price" ? (
									<div
										className="settings-hint"
										data-testid="model-price-sort-basis"
									>
										{t("settings.modelSortPriceBasis")}
									</div>
								) : modelSortMode === "performance" ? (
									<div
										className="settings-hint"
										data-testid="model-performance-sort-basis"
									>
										{t("settings.modelSortPerformanceBasis")}
									</div>
								) : null}
							</>
						) : null}
						{provider === "ollama" ? (
							<>
								<input
									id="model-select"
									list="ollama-model-options"
									value={model}
									onChange={(event) => {
										ollamaPullSelectionRevisionRef.current += 1;
										setModel(event.target.value);
									}}
								/>
								<datalist id="ollama-model-options">
									{displayedProviderModels
										.filter(
											(candidate) => !candidate.capabilities.includes("asr"),
										)
										.map((candidate) => (
											<option key={candidate.id} value={candidate.id} label={formatModelLabel(candidate, t)} />
										))}
								</datalist>
							</>
						) : hideModelPicker ? (
							// 모델이 하나뿐이거나 키오스크 고정 → 선택기 대신 그 모델을 정적 텍스트로만 보여 준다.
							<div id="model-select" data-testid="model-single">
								{isKioskDemo()
									? (selectedModelMeta?.label ?? activeBrainModel)
									: singleProviderModel
										? formatModelLabel(singleProviderModel, t)
										: (selectedModelMeta?.label ?? model)}
							</div>
						) : (
							<select
								key={`model-select-${modelSortMode}-${displayedProviderModels.map((candidate) => candidate.id).join(":")}`}
								id="model-select"
								value={hasSelectedModel ? activeBrainModel : "__custom__"}
								data-usage-event="settings-tab.set-model-63.select"

								onChange={(e) => {
									if (e.target.value === "__custom__") return;
									ollamaPullSelectionRevisionRef.current += 1;
									const nextModel = e.target.value;
									if (usesWebAgentCore() && isNaiaConfigHydrationPending()) {
										setError(t("settings.saveFailed"));
										return;
									}
									if (usesWebAgentCore() && provider === "webllm" && isWebLlmModelId(nextModel)) {
										const storage = typeof localStorage !== "undefined" ? localStorage : null;
										const previousWebModel = resolvePreviousWebLlmModel(
											storage,
											activeBrainModel,
										);
										if (previousWebModel && previousWebModel !== nextModel) {
											const persistedConfig = loadConfig();
											const legacySelection = applyModelSelectionToConfig(
												persistedConfig as Record<string, unknown> | null,
												provider,
												nextModel,
											);
											const persistedMainRole = persistedConfig
												? readConfiguredLlmRoles(persistedConfig).main
												: undefined;
											const mainRole: LlmRoleConfig = {
												provider,
												model: nextModel,
												...(persistedMainRole?.provider === provider &&
												persistedMainRole.credentialRef !== undefined
													? { credentialRef: persistedMainRole.credentialRef }
													: {}),
												...(persistedMainRole?.provider === provider &&
												persistedMainRole.baseUrl !== undefined
													? { baseUrl: persistedMainRole.baseUrl }
													: {}),
											};
											const nextSel = writeMainModelSelection(
												legacySelection as unknown as AppConfig,
												mainRole,
												persistedConfig ?? undefined,
											);
											nextSel.webAutoDefaultModel = false;
											setPendingWebModelSwitch({
												from: previousWebModel,
												to: nextModel,
												nextSel,
											});
											return;
										}
										setPendingWebModelSwitch(null);
										writeCachedWebLlmModel(storage, nextModel);
									}
									setModel(nextModel);
									// UC-MODEL-SELECT contract: persist the selection immediately so the gRPC
									// agent loads THIS model. Previously only Save persisted → a stale model
									// (e.g. an omni gemini-2.5-flash-live from a prior voice session) survived.
									// Skip while a nextain login is pending (naia_auth_complete persists then).
									if (!(provider === "nextain" && !naiaKey)) {
										const persistedConfig = loadConfig();
										const legacySelection = applyModelSelectionToConfig(
											persistedConfig as Record<string, unknown> | null,
											provider,
											nextModel,
										);
										const persistedMainRole = persistedConfig
											? readConfiguredLlmRoles(persistedConfig).main
											: undefined;
										const mainRole: LlmRoleConfig = {
											provider,
											model: nextModel,
														...(persistedMainRole?.provider === provider &&
											persistedMainRole.credentialRef !== undefined
												? { credentialRef: persistedMainRole.credentialRef }
												: {}),
											...(persistedMainRole?.provider === provider &&
											persistedMainRole.baseUrl !== undefined
												? { baseUrl: persistedMainRole.baseUrl }
												: {}),
										};
										const nextSel = writeMainModelSelection(
											legacySelection as unknown as AppConfig,
											mainRole,
											persistedConfig ?? undefined,
										);
										setThinkingLevel(resolveThinkingLevel(nextSel));
										if (usesWebAgentCore()) nextSel.webAutoDefaultModel = false;
										if (usesWebAgentCore() && provider === "webllm" && isWebLlmModelId(nextModel)) {
											void applyWebMainModel(nextSel, nextModel);
										} else {
											saveConfig(nextSel);
											void writeNaiaConfig(nextSel as unknown as Record<string, unknown>);
										}
									}
									// When switching to an omni model, set default voice if not already set
									const newMeta = providerModels.find(
										(m) => m.id === nextModel,
									);
									if (
										newMeta?.capabilities.includes("omni") &&
										newMeta.voices?.length
									) {
										const currentVoiceValid = newMeta.voices.some(
											(v) => v.id === voice,
										);
										if (!currentVoiceValid) {
											setVoice(newMeta.voices[0].id);
										}
									}
								}}
							>
								{!hasSelectedModel && activeBrainModel ? (
									<option value="__custom__">{t("settings.currentModel", { model: activeBrainModel, asr: isSelectedAsr ? " · " + t("general.asrName") : "" })}</option>
								) : null}
								{displayedProviderModels
									.filter((m) => !m.capabilities.includes("asr") && (modelSortMode !== "recommended" || (!/nano/i.test(m.id) && m.id !== SOLAR_MINI_MODEL_ID) || m.id === activeBrainModel))
									.map((m) => (
										<option key={m.id} value={m.id}>
											{m.label}
										</option>
									))}
							</select>
						)}
						<div className="settings-hint settings-model-selected-label">
							{provider === "nextain" && selectedModelMeta?.pricing ? (
								<span style={{ color: "var(--accent-color, #64a0ff)" }}>
									{t("settings.pricingPerMillionTokens")}:{" "}
									{t("settings.priceInput")}{" "}
									{renderModelPrice(selectedModelMeta.pricing[0])} · {t("settings.priceOutput")}{" "}
									{renderModelPrice(selectedModelMeta.pricing[1])}
									{selectedModelMeta.cachePricing ? (
										<>
											{" · "}
											{t("settings.priceCacheRead")}{" "}
											{selectedModelMeta.cachePricing.read === null
												? "—"
												: renderModelPrice(selectedModelMeta.cachePricing.read)}
											{" · "}
											{t("settings.priceCacheWrite")}{" "}
											{selectedModelMeta.cachePricing.write === null
												? "—"
												: renderModelPrice(selectedModelMeta.cachePricing.write)}
										</>
									) : null}
								</span>
							) : provider === "nextain" ? (
								t("settings.pricingUnavailable")
							) : usesWebAgentCore() && provider === "webllm" ? (
								formatWebLlmModelLabel(activeBrainModel)
							) : (
								(selectedModelMeta?.label ?? activeBrainModel)
							)}
						</div>
						{usesWebAgentCore() && provider === "webllm" && pendingWebModelSwitch && (
							<div
								className="settings-hint"
								data-testid="web-model-switch-confirm"
								role="alert"
								style={{
									marginTop: 8,
									padding: "10px 12px",
									borderRadius: 8,
									border: "1px solid var(--warning-border, rgba(245, 158, 11, 0.5))",
									background: "var(--warning-bg, rgba(245, 158, 11, 0.1))",
								}}
							>
								<p style={{ margin: "0 0 8px 0" }}>
									{t("webModel.cacheEvictConfirm", {
										prev: formatWebLlmModelLabel(pendingWebModelSwitch.from),
										next: formatWebLlmModelLabel(pendingWebModelSwitch.to),
									})}
								</p>
								<div style={{ display: "flex", gap: 8 }}>
									<button
										type="button"
										className="settings-btn-primary"
										data-testid="web-model-switch-confirm-btn"
										disabled={evictingWebModel}
										onClick={() => {
											void handleConfirmWebModelSwitch();
										}}
									>
										{t("webModel.cacheEvictConfirmBtn")}
									</button>
									<button
										type="button"
										className="settings-btn-secondary"
										data-testid="web-model-switch-cancel-btn"
										disabled={evictingWebModel}
										onClick={() => setPendingWebModelSwitch(null)}
									>
										{t("webModel.cacheEvictCancelBtn")}
									</button>
								</div>
							</div>
						)}
						{usesWebAgentCore() && provider === "webllm" && (
							<div
								style={{ marginTop: 10 }}
								data-testid="web-llm-profile-selector"
							>
								<label
									htmlFor="web-llm-profile-select"
									style={{ display: "block", marginBottom: 4 }}
								>
									{t("webModel.profileLabel")}
								</label>
								<select
									id="web-llm-profile-select"
									data-testid="web-llm-profile-select"
									value={webLlmProfilePref}
									onChange={(event) => {
										void handleWebLlmProfileChange(event.target.value);
									}}
								>
									<option value="auto">{t("webModel.profileAuto")}</option>
									<option value="safe-6gb">
										{t("webModel.profileSafe6gb")}
									</option>
									<option value="standard-8gb">
										{t("webModel.profileStandard8gb")}
									</option>
								</select>
								<div className="settings-hint" style={{ marginTop: 4 }}>
									{t("webModel.profileHint")}
								</div>
							</div>
						)}
						{usesWebAgentCore() && provider === "webllm" && (
							<div
								className="settings-hint"
								data-testid="web-model-multimodal-notice"
								style={{ marginTop: 6 }}
							>
								{t("webModel.multimodalUpcoming")}
							</div>
						)}
					</div>
					{!usesWebAgentCore() && (
						<div className="settings-field">
							<label htmlFor="small-model-select">{t("settings.smallModel")}</label>
							{isKioskDemo() ? (
								<div id="small-model-select" data-testid="small-model-single">
									{t("settings.smallModelInherit")}
								</div>
							) : (
								<>
									<label htmlFor="small-model-sort">{t("settings.modelSort")}</label>
									<select id="small-model-sort" value={smallSortMode} onChange={(event) => setSmallSortMode(event.target.value as ModelSortMode)}>
										<option value="recommended">{t("settings.modelSortRecommended")}</option>
										<option value="price">{t("settings.modelSortPrice")}</option>
										<option value="performance">{t("settings.modelSortPerformance")}</option>
									</select>
									<select id="small-model-select" data-testid="small-model-select"
										value={!smallRole.inherit && smallRole.provider && smallRole.model ? JSON.stringify([smallRole.provider, smallRole.model]) : "__inherit__"}
										onChange={(event) => {
											const selected = event.target.value;
											const [selectedProvider, selectedModel] = selected === "__inherit__" ? ["", ""] : JSON.parse(selected) as [ProviderId, string];
											const choice: LlmRoleConfig = selected === "__inherit__" ? { inherit: "main" } : {
												provider: selectedProvider, model: selectedModel,
												...(smallRole.provider === selectedProvider && smallRole.baseUrl ? { baseUrl: smallRole.baseUrl } : selectedProvider === "ollama" ? { baseUrl: ollamaHost } : selectedProvider === "vllm" ? { baseUrl: vllmHost } : {}),
												...(smallRole.provider === selectedProvider && smallRole.credentialRef ? { credentialRef: smallRole.credentialRef } : {}),
												...(selectedProvider === "nextain" && (usesWebAgentCore() || /luna/i.test(selectedModel)) ? { thinkingLevel: "low" as const } : {}),
											};
											setSmallRole(choice);
											const current = loadConfig();
											if (current) {
												const updated = writeConfiguredLlmRole(current, "sub", choice);
												saveConfig(updated);
												void writeNaiaConfig(updated as unknown as Record<string, unknown>);
											}
										}}>
										<option value="__inherit__">{t("settings.smallModelInherit")}</option>
										{!smallRole.inherit && smallRole.provider && smallRole.model && !smallModelChoices(dynamicModels[smallRole.provider] ?? []).filter(m => smallSortMode !== "recommended" || m.id !== SOLAR_MINI_MODEL_ID).some(m => m.id === smallRole.model) && !(smallRole.provider === "ollama" && smallRole.model === LOCAL_SMALL_MODEL && !usesWebAgentCore()) && <option value={JSON.stringify([smallRole.provider, smallRole.model])}>{smallRole.provider}: {smallRole.model}</option>}
										{Object.entries(dynamicModels).filter(([id]) => id === "nextain" || (!usesWebAgentCore() && ["ollama", "vllm", "codex", "grok", "claude-code-cli"].includes(id))).map(([id, models]) => <optgroup key={id} label={getLlmProvider(id)?.name ?? id}>
											{(id === "nextain" && usesWebAgentCore()
											? [...SMALL_MODEL_WEB_PREFERENCE]
												.map((wanted) => smallModelChoices(models).find((candidate) => candidate.id === wanted))
												.filter((candidate): candidate is LlmModelMeta => Boolean(candidate))
											: sortModels(smallModelChoices(models).filter(m => smallSortMode !== "recommended" || m.id !== SOLAR_MINI_MODEL_ID), smallSortMode)).map(m => <option key={m.id} value={JSON.stringify([id, m.id])}>{m.label}</option>)}
										</optgroup>)}
										{!usesWebAgentCore() && !(dynamicModels.ollama ?? []).some(m => m.id === LOCAL_SMALL_MODEL) && <option value={JSON.stringify(["ollama", LOCAL_SMALL_MODEL])}>Qwen 3.5 4B ({t("settings.smallModelLocal")})</option>}
									</select>
								</>
							)}
							<div className="settings-hint settings-model-selected-label" data-testid="small-model-selected-label">
								{smallRole.inherit ? t("settings.smallModelInherit") : (() => {
									const meta = (dynamicModels[smallRole.provider ?? ""] ?? []).find((item) => item.id === smallRole.model);
									return meta ? formatModelLabel(meta, t) : `${smallRole.provider ?? ""}: ${smallRole.model ?? ""}`;
								})()}
							</div>
							{!usesWebAgentCore() && <div className="settings-hint">{t("settings.smallModelLocalHint")}</div>}
						</div>
					)}
					</div>

					{!isKioskDemo() && (
						<VisionModelSettingsSlot
							config={{
								provider,
								model,
								visionProvider,
								visionModel: visionModel || undefined,
							}}
							locale={locale}
							onChangeVisionModel={(updates) => {
								setVisionProvider(updates.visionProvider);
								setVisionModel(updates.visionModel ?? "");
								persistConfig({
									visionProvider: updates.visionProvider,
									visionModel: updates.visionModel,
								});
							}}
						/>
					)}

					{/* Omni model voice selection */}
					{isSelectedOmni && omniVoices && omniVoices.length > 0 && (
						<div className="settings-field">
							<label htmlFor="omni-voice-select">
								{t("settings.naiaVoice")}
							</label>
							<div className="voice-picker">
								<select
									id="omni-voice-select"
									value={voice}
									data-usage-event="settings-tab.set-voice-64.select"
									onChange={(e) => {
										setVoice(e.target.value);
										if (existing)
											saveConfig({ ...existing, voice: e.target.value });
									}}
								>
									{omniVoices.map((v) => (
										<option key={v.id} value={v.id}>
											{v.label}
										</option>
									))}
								</select>
								<button
									type="button"
									className="voice-preview-btn"
									data-track-id="web.settings-tab.omni-voice-preview"
									data-preview-state={isPreviewing ? "playing" : "idle"}
									data-usage-event="settings-tab.handle-voice-preview-65.click"
									onClick={isPreviewing ? stopVoicePreview : handleVoicePreview}
								>
									{isPreviewing
										? t("settings.voicePreviewStop")
										: t("settings.voicePreview")}
								</button>
							</div>
						</div>
					)}

					{/* Naia Local: address of the user's own omni-24g container.
			    Reuses the logged-in key (no key input); voice starts on the voice
			    button (lazy connect). Loopback may be ws://; remote must be wss://. */}
					{provider === "nextain" && model === "naia-local" && (
						<div className="settings-field">
							<label>{t("settings.naiaLocalUrl")}</label>
							<input
								type="text"
								value={naiaLocalUrl}
								placeholder={DEFAULT_NAIA_LOCAL_URL}
								onChange={(e) => {
									setNaiaLocalUrl(e.target.value);
									if (existing)
										saveConfig({
											...existing,
											naiaLocalUrl: e.target.value.trim() || undefined,
										});
								}}
							/>
							<span className="settings-hint">
								{t("settings.naiaLocalUrlHint")}
							</span>
						</div>
					)}

					{/* vLLM provider: voice mode uses /ws endpoint on the same host */}
					{provider === "vllm" && (
						<div className="settings-field">
							<span className="settings-hint">
								{t("design.voiceHost", {url: "ws://[vLLM Host]/ws"})}
								(MiniCPM-o audio output)
							</span>
						</div>
					)}

					{/* LLM options: tools + thinking (moved from general tab) */}
					<div
						className={
							isKioskDemo()
								? "settings-field"
								: "settings-field settings-toggle-row"
						}
					>
						<label htmlFor="tools-toggle">{t("settings.enableTools")}</label>
						{isKioskDemo() ? (
							<div id="tools-toggle" data-testid="tools-single">
								{KIOSK_DEMO_ENABLE_TOOLS
									? t("settings.thinkingLevelOn")
									: t("settings.thinkingLevelOff")}
							</div>
						) : (
							<input
								id="tools-toggle"
								type="checkbox"
								data-ui-control="switch"
								checked={enableTools}
								data-usage-event="settings-tab.set-enable-tools-66.select"
								onChange={(e) => {
									setEnableTools(e.target.checked);
									persistConfig({ enableTools: e.target.checked });
								}}
							/>
						)}

					</div>
					{!usesWebAgentCore() && enableTools && <DevicePairingSection />}
					<div className="settings-field" data-testid="thinking-level-section">
						<label id="thinking-level-label">
							{t("settings.thinkingLevel")}
						</label>
						{isKioskDemo() ? (
							<div
								id="thinking-level-select"
								data-testid="thinking-level-single"
								aria-labelledby="thinking-level-label"
							>
								{t("settings.thinkingLevelLow")}
							</div>
						) : (
							<div
								role="radiogroup"
								aria-labelledby="thinking-level-label"
								style={{
									display: "flex",
									gap: "4px",
									width: "100%",
									marginTop: "4px",
								}}
							>
								{usesWebAgentCore() && provider === "webllm"
									? (["off", "on"] as const).map((webStage) => {
											const isOff = webStage === "off";
											const active = isOff
												? thinkingLevel === "off"
												: thinkingLevel !== "off";
											const label = isOff
												? t("settings.thinkingLevelOff")
												: t("settings.thinkingLevelOn");
											const targetLevel: ThinkingLevel = isOff ? "off" : "high";
											return (
												<button data-track-id="web.settings-tab.set-thinking"
													key={webStage}
													type="button"
													role="radio"
													aria-checked={active}
													tabIndex={active ? 0 : -1}
													data-testid={`thinking-level-${webStage}`}
													data-usage-event="settings-tab.handle-thinking-change-67.click"
													onClick={() => handleThinkingChange(targetLevel)}
													onKeyDown={(e) => {
														if (
															e.key === "ArrowRight" ||
															e.key === "ArrowDown" ||
															e.key === "ArrowLeft" ||
															e.key === "ArrowUp"
														) {
															e.preventDefault();
															const nextStage = isOff ? "on" : "off";
															handleThinkingChange(isOff ? "high" : "off");
															const parent = e.currentTarget.parentElement;
															parent
																?.querySelector<HTMLButtonElement>(
																	`[data-testid="thinking-level-${nextStage}"]`,
																)
																?.focus();
														}
													}}
													style={webPreferences ? undefined : {
														flex: "1 1 0",
														minWidth: 0,
														padding: "6px 8px",
														borderRadius: "4px",
														border: active
															? "1px solid var(--accent, #2563eb)"
															: "1px solid var(--border-color, #e2e8f0)",
														backgroundColor: active
															? "var(--accent-bg, rgba(37, 99, 235, 0.12))"
															: "var(--bg-surface, var(--espresso, #ffffff))",
														color: active
															? "var(--accent, #2563eb)"
															: "var(--text-primary, var(--cream, #0f172a))",
														fontWeight: active ? 600 : 400,
														fontSize: scaledFontSize(15),
														cursor: "pointer",
														textAlign: "center",
														whiteSpace: "nowrap",
														overflow: "hidden",
														textOverflow: "ellipsis",
														transition: "all 0.15s ease",
													}}
												>
													{label}
												</button>
											);
										})
									: THINKING_LEVELS.map((level) => {
											const active = thinkingLevel === level;
											const label =
												level === "off"
													? t("settings.thinkingLevelOff")
													: level === "low"
														? t("settings.thinkingLevelLow")
														: level === "xhigh"
															? t("settings.thinkingLevelXhigh")
																: level === "max"
																	? t("settings.thinkingLevelMax")
															: t("settings.thinkingLevelHigh");
											return (
												<button data-track-id="web.settings-tab.select-thinking"
													key={level}
													type="button"
													role="radio"
													aria-checked={active}
													tabIndex={active ? 0 : -1}
													data-testid={`thinking-level-${level}`}
													data-usage-event="settings-tab.handle-thinking-change-67.click"
													onClick={() => handleThinkingChange(level)}
													onKeyDown={(e) => handleThinkingKeyDown(e, level)}
													style={webPreferences ? undefined : {
														flex: "1 1 0",
														minWidth: 0,
														padding: "6px 8px",
														borderRadius: "4px",
														border: active
															? "1px solid var(--accent, #2563eb)"
															: "1px solid var(--border-color, #e2e8f0)",
														backgroundColor: active
															? "var(--accent-bg, rgba(37, 99, 235, 0.12))"
															: "var(--bg-surface, var(--espresso, #ffffff))",
														color: active
															? "var(--accent, #2563eb)"
															: "var(--text-primary, var(--cream, #0f172a))",
														fontWeight: active ? 600 : 400,
														fontSize: scaledFontSize(15),
														cursor: "pointer",
														textAlign: "center",
														whiteSpace: "nowrap",
														overflow: "hidden",
														textOverflow: "ellipsis",
														transition: "all 0.15s ease",
													}}
												>
													{label}
												</button>
											);
										})}
							</div>
						)}

						<div className="settings-hint" style={{ marginTop: "4px" }}>
							{t("settings.thinkingLevelHint")}
						</div>
					</div>

					{/* #502 (FR-ENV-ATTENTION.4): 표면 목록에는 사용자의 터미널 이름이 들어간다.
					    무엇이 나이아에게 가는지 사용자가 보고 고를 수 있어야 한다. */}
					<div className="settings-field">
						<label htmlFor="environment-awareness">
							{t("settings.environmentAwareness")}
						</label>
						{isKioskDemo() ? (
							<div
								id="environment-awareness"
								data-testid="environment-awareness-single"
							>
								{KIOSK_DEMO_ENVIRONMENT_AWARENESS === "off"
									? t("settings.environmentAwarenessOff")
									: KIOSK_DEMO_ENVIRONMENT_AWARENESS === "always"
										? t("settings.environmentAwarenessAlways")
										: t("settings.environmentAwarenessAuto")}
							</div>
						) : (
							<select
								id="environment-awareness"
								value={environmentAwareness}
								data-usage-event="settings-tab.set-environment-awareness-68.select"
								onChange={(e) => {
									const next = e.target.value as EnvironmentAwareness;
									setEnvironmentAwareness(next);
									persistConfig({ environmentAwareness: next });
									// 즉시 반영한다 — 다시 켤 때까지 기다리게 하지 않는다.
									// 전달 여부를 확인한다. 버리면 사용자가 껐는데 도구 선언이 뇌에
									// 남거나, 켰는데 나이아에게 도구가 없는 상태를 아무도 모른다
									// (2026-08-28 16차 적대리뷰 지적). 켜는 쪽은 대화 턴마다 다시
									// 등록하므로 실패해도 다음 턴에 복구된다.
									if (next === "off") {
										environmentSession.unwatch();
										sendAppSkillsClear(ENVIRONMENT_APP_ID, { awaitAck: true })
											.then((ok) => {
												// 확인값을 상태에 반영한다. 로그로만 쓰면 셸이 낡은 참을
												// 들고 있게 된다 (2026-08-28 18차 적대리뷰 지적).
												noteEnvironmentClear(ok);
												if (!ok)
													Logger.warn(
														"SettingsTab",
														"environment skill clear not delivered",
														{},
													);
											})
											.catch(() => noteEnvironmentClear(false));
									} else {
										// #611: keep observation for always/auto, but never advertise
										// skill_environment to the model.
										sendAppSkillsClear(ENVIRONMENT_APP_ID, { awaitAck: true })
											.then((ok) => {
												noteEnvironmentClear(ok);
												if (!ok)
													Logger.warn(
														"SettingsTab",
														"environment skill clear not delivered",
														{},
													);
											})
											.catch(() => noteEnvironmentClear(false));
									}
								}}
							>
								<option value="off">
									{t("settings.environmentAwarenessOff")}
								</option>
								<option value="auto">
									{t("settings.environmentAwarenessAuto")}
								</option>
								<option value="always">
									{t("settings.environmentAwarenessAlways")}
								</option>
							</select>
						)}

						<span className="settings-hint">
							{t("settings.environmentAwarenessHint")}
						</span>
					</div>
					{!isKioskDemo() && (
						<div className="settings-field settings-toggle-row">
							<label htmlFor="environment-terminal-input">
								{t("settings.environmentTerminalInput")}
							</label>
							<input
								id="environment-terminal-input"
								type="checkbox"
								data-ui-control="switch"
								checked={environmentTerminalInput}
								disabled={environmentAwareness === "off"}
								data-usage-event="settings-tab.set-environment-terminal-input-69.select"
								onChange={(e) => {
									setEnvironmentTerminalInput(e.target.checked);
									persistConfig({ environmentTerminalInput: e.target.checked });
								}}
							/>
						</div>
					)}
						</>
					)}

					{!isWebMode() && (
						<div className="settings-actions">
							<button
								type="button"
								className="settings-save-btn"
								data-usage-event="settings-tab.handle-save-70.click"
								onClick={handleSave}
							>
								{saved ? t("settings.saved") : t("settings.save")}
							</button>
						</div>
					)}
				</>
			)}

			{webPreferences && activeSettingsTab === "brain" && (
				<details className="settings-field"><summary>{t("settings.slot.groups")}</summary>{renderSlots()}</details>
			)}
			{webPreferences && activeSettingsTab === "hearing" && renderHearing()}
			{webPreferences && activeSettingsTab === "vision" && (
				<div className="settings-vision" data-testid="settings-vision"><SettingsGlyph name="vision" />{t("settings.visionSoon")}</div>
			)}
			{activeSettingsTab === "voice" && (
				<>
					<div className="settings-section-divider">
						<span>{t("settings.voiceSection")}</span>
					</div>

					{/* TTS enable — top of voice section for visibility */}
					<div className="settings-field settings-toggle-row">
						<label htmlFor="tts-toggle">{t("settings.ttsEnabled")}</label>
						<input
							id="tts-toggle"
							type="checkbox"
							data-ui-control="switch"
							checked={ttsEnabled}
							data-usage-event="settings-tab.set-tts-enabled-71.select"
							onChange={(e) => {
								setTtsEnabled(e.target.checked);
								persistConfig({ ttsEnabled: e.target.checked });
							}}
						/>
					</div>

					{!webPreferences && renderHearing()}
					{/* TTS Provider selector */}
					<div className="settings-field">
						<label htmlFor="tts-provider-select">
							{t("settings.ttsProvider")}
						</label>
						{usesWebAgentCore() ? (
							<>
								<select
									id="tts-provider-select"
									data-testid="gateway-tts-provider"
									value={resolveSettingsTabTtsProvider({
										configured: ttsProvider,
										webAgentCore: true,
										kioskDemo: isKioskDemo(),
									})}
									data-usage-event="settings-tab.select-profile-tts-provider-75.select"
									onChange={(e) => {
										const rawVal = e.target.value;
										const next: TtsProviderId =
											rawVal === "browser"
												? "browser"
												: rawVal === "nextain"
													? "nextain"
													: "pulip";
										if (next === "pulip" || next === "browser") {
											disableBridgeVoiceForBrowserSelection();
										}
										setTtsProvider(next);
										const nextVoice =
											next === "nextain"
												? webCloudVoice
												: next === "pulip"
													? isPulipVoiceSelector(ttsVoice)
														? ttsVoice
														: DEFAULT_PULIP_VOICE
													: isPulipVoiceSelector(ttsVoice)
														? ""
														: ttsVoice;
										setTtsVoice(nextVoice);
										persistConfig({ ttsProvider: next, ttsVoice: nextVoice });
									}}
								>
									<option value="pulip">
										{t("settings.pulipTtsProviderName")}
									</option>
									<option value="browser">
										{t("webSpeech.synthesisProvider")}
									</option>
									<option value="nextain">Naia Cloud TTS</option>
								</select>
								{ttsProvider === "browser" &&
									(typeof window === "undefined" ||
									!("speechSynthesis" in window)) && (
									<div
										className="settings-hint"
										data-testid="web-tts-unsupported-hint"
									>
										{t("webSpeech.synthesisUnsupported")}
									</div>
								)}
							</>
						) : (
							<select
								id="tts-provider-select"
								data-testid="gateway-tts-provider"
								value={ttsProvider}
								onChange={async (e) => {
									const next = e.target.value as TtsProviderId;
									if (next === "naia-local-voice") {
										await selectProfileTtsProvider(next);
										return;
									}
									if (next === "pulip" || next === "browser") {
										disableBridgeVoiceForBrowserSelection();
									}
									setTtsProvider(next);
									setDynamicTtsVoices([]);
									persistConfig({ ttsProvider: next });
									setGatewayTtsApiKey("");
									// naia-local-voice: 로컬 cascade façade(:8910, OpenAI 표면)로 기본값
									// 채움 → host 비어있으면 합성이 자동으로 로컬 façade 를 가리킴.
									// Reset voice to provider default
									const meta = listTtsProviderMetas().find(
										(p) => p.id === next,
									);
									if (next === "pulip") {
										persistTtsVoice(
											isPulipVoiceSelector(ttsVoice)
												? ttsVoice
												: DEFAULT_PULIP_VOICE,
										);
									} else if (next === "browser") {
										if (isPulipVoiceSelector(ttsVoice)) {
											persistTtsVoice("");
										}
									} else if (meta?.voices?.[0]) {
										persistTtsVoice(meta.voices[0].id);
									} else if (next === "edge") {
										// Edge voice will be selected from gateway/hardcoded list
										persistTtsVoice("");
									} else if (next === "vllm") {
										// 로컬 음성: 고정 voice 목록 없음(클로닝). stale 클라우드 voice id 방지로
										// "default" 고정 — 음색은 RefAudioSection(ref audio)이 담당.
										persistTtsVoice("default");
									}
								}}
							>
								{listTtsProviderMetas().map((p) => (
									<option
										key={p.id}
										value={p.id}
										disabled={
											(p.requiresNaiaKey && !naiaKey) ||
											(p.id === "naia-local-voice" &&
												(detectedVramGb == null || detectedVramGb < 6))
										}
									>
										{p.name}
										{p.pricing ? ` - ${ttsPricingLabel(p)}` : ""}
										{p.requiresNaiaKey && !naiaKey
											? ` (${t("settings.ttsNaiaRequired")})`
											: ""}
										{isRecommendedLocalValue(activeLocalTier, "tts", p.id)
											? ` · ${t("settings.tierRecommendBadge")}`
											: ""}
									</option>
								))}
							</select>
						)}
						{!isWebMode() && slotRecommendation(activeLocalTier, "tts") && (
							<div className="settings-hint" data-testid="tts-tier-hint">
								{t("settings.tierRecommendSummary")}:{" "}
								{t("settings.pulipTtsProviderName")} (
								{t("settings.tierRecommendLocalTag")})
							</div>
						)}
						{(() => {
							const activeTtsProvider = usesWebAgentCore()
								? resolveSettingsTabTtsProvider({
										configured: ttsProvider,
										webAgentCore: true,
										kioskDemo: isKioskDemo(),
									})
								: ttsProvider;
							if (activeTtsProvider !== "pulip") return null;
							const pulipPercent = Math.max(
								0,
								Math.min(100, Math.round(pulipStatus.progress * 100)),
							);
							const pulipStatusText =
								pulipStatus.phase === "downloading"
									? t("settings.pulipTtsStatusDownloading", {
											percent: pulipPercent,
										})
									: pulipStatus.phase === "ready"
										? t("settings.pulipTtsStatusReady")
										: pulipStatus.phase === "fallback"
											? t("settings.pulipTtsStatusFallback")
											: null;
							return (
								<div
									className="settings-hint pulip-tts-info"
									data-testid="pulip-tts-attribution"
								>
									<div className="pulip-tts-info__line">
										<span data-testid="pulip-tts-size-hint">
											{t("settings.pulipTtsAttributionPrefix")}
										</span>{" "}
										<a
											className="pulip-tts-info__link"
											href="https://github.com/heavyrain39/PulipTTS"
											target="_blank"
											rel="noopener noreferrer"
											data-track-id="web.settings-tab.pulip-tts-attribution"
										>
											PulipTTS (Apache-2.0)
										</a>{" "}
										<span className="pulip-tts-info__credits">
											· tiny-voca · Qwen3-TTS · ONNX Runtime Web (MIT)
										</span>
									</div>
									{pulipStatusText && (
										<div
											className={`pulip-tts-info__status pulip-tts-info__status--${pulipStatus.phase}`}
											data-testid="pulip-tts-status"
											data-phase={pulipStatus.phase}
											role="status"
											aria-live="polite"
										>
											{pulipStatusText}
										</div>
									)}
									{!isKioskDemo() && (
										<div
											className="custom-browser-voice-card"
											data-testid="custom-browser-voice-section"
										>
											<div className="custom-browser-voice-card__header">
												<div className="custom-browser-voice-card__title-group">
													<span className="custom-browser-voice-card__title">
														{t("settings.customVoiceTitle")}
													</span>
													<span
														className="custom-browser-voice-badge custom-browser-voice-badge--storage"
														data-testid="custom-browser-voice-storage"
													>
														{customVoiceStorageKind === "bridge"
															? t("settings.customVoiceStorageBridge")
															: t("settings.customVoiceStorageOpfs")}
													</span>
												</div>
												<div className="custom-browser-voice-card__upload">
													<input
														ref={customVoiceInputRef}
														type="file"
														accept=".onnx,.gz,.onnx.gz"
														data-testid="custom-browser-voice-input"
														className="custom-browser-voice-card__file-input"
														onChange={(ev) =>
															void handleCustomVoiceFileChange(ev)
														}
													/>
													<button
														type="button"
														className="voice-preview-btn custom-browser-voice-card__upload-btn"
														data-testid="custom-browser-voice-upload-btn"
														disabled={
															customVoiceBusy ||
															!isCustomBrowserVoiceStorageSupported()
														}
														onClick={() => customVoiceInputRef.current?.click()}
													>
														{customVoiceBusy
															? t("settings.customVoiceValidating")
															: t("settings.customVoiceUpload")}
													</button>
												</div>
											</div>
											{customVoiceBusy && (
												<div
													className="custom-browser-voice-card__status"
													data-testid="custom-browser-voice-status"
													role="status"
													aria-live="polite"
												>
													{t("settings.customVoiceValidating")}
												</div>
											)}
											{!customVoiceBusy && customVoiceError && (
												<div
													className="custom-browser-voice-card__error"
													data-testid="custom-browser-voice-error"
													role="alert"
												>
													{customVoiceError}
												</div>
											)}
											{!customVoiceBusy &&
												!customVoiceError &&
												customVoiceNotice && (
													<div
														className="custom-browser-voice-card__status"
														data-testid="custom-browser-voice-status"
														role="status"
														aria-live="polite"
													>
														{customVoiceNotice}
													</div>
												)}
											{customBrowserVoices.length > 0 && (() => {
												const parsedActive = parseCustomBrowserVoiceId(ttsVoice);
												const activeCustomModel = parsedActive
													? customBrowserVoices.find(
															(m) => m.id === parsedActive.modelId,
														)
													: undefined;
												const allEmotionPresets: ReadonlyArray<{
													id: CustomBrowserVoiceEmotionPresetId;
													label: string;
												}> = [
													{
														id: "neutral",
														label: t("settings.customVoiceEmotionNeutral"),
													},
													{
														id: "joy",
														label: t("settings.customVoiceEmotionJoy"),
													},
													{
														id: "anger",
														label: t("settings.customVoiceEmotionAnger"),
													},
													{
														id: "sadness",
														label: t("settings.customVoiceEmotionSadness"),
													},
													{
														id: "fear",
														label: t("settings.customVoiceEmotionFear"),
													},
												];
												const supportedEmotions =
													activeCustomModel?.emotions &&
													activeCustomModel.emotions.length > 0
														? new Set(activeCustomModel.emotions)
														: null;
												const filteredEmotionPresets = supportedEmotions
													? allEmotionPresets.filter((p) =>
															supportedEmotions.has(p.id),
														)
													: allEmotionPresets;
												const emotionPresets =
													filteredEmotionPresets.length > 0
														? filteredEmotionPresets
														: allEmotionPresets;
												const effectiveEmotionPreset = emotionPresets.some(
													(p) => p.id === customVoiceEmotionPreset,
												)
													? customVoiceEmotionPreset
													: emotionPresets[0].id;
												return (
													<>
														<div
															className="custom-browser-voice-list"
															data-testid="custom-browser-voice-list"
														>
															{customBrowserVoices.map((model) => {
																const isSelected =
																	parsedActive?.modelId === model.id;
																const speakerIdx =
																	isSelected &&
																	typeof parsedActive?.speakerIndex === "number"
																		? parsedActive.speakerIndex
																		: (customVoiceSpeakers[model.id] ??
																			model.defaultSpeakerIndex);
																const safeSpeakerIdx = Math.max(
																	0,
																	Math.min(
																		Math.max(0, model.voiceCount - 1),
																		speakerIdx,
																	),
																);
																return (
																	<div
																		key={model.id}
																		className={`custom-browser-voice-row${isSelected ? " custom-browser-voice-row--active" : ""}`}
																		data-testid={`custom-browser-voice-item-${model.id}`}
																		data-selected={isSelected ? "true" : "false"}
																	>
																		<div className="custom-browser-voice-row__meta">
																			<span className="custom-browser-voice-row__name">
																				{model.displayName}
																			</span>
																			<span className="custom-browser-voice-row__size">
																				{formatCustomVoiceSize(model.sizeBytes)}
																			</span>
																			{model.supportsEmotion && (
																				<span
																					className="custom-browser-voice-badge custom-browser-voice-badge--emotion"
																					data-testid={`custom-browser-voice-emotion-badge-${model.id}`}
																				>
																					{t("settings.customVoiceEmotionBadge")}
																				</span>
																			)}
																		</div>
																		<div className="custom-browser-voice-row__actions">
																			{model.voiceCount > 1 && (
																				<select
																					className="custom-browser-voice-row__speaker"
																					aria-label={t(
																						"settings.customVoiceSpeakerAria",
																					)}
																					data-testid={`custom-browser-voice-speaker-${model.id}`}
																					value={String(safeSpeakerIdx)}
																					onChange={(ev) => {
																						const nextIdx = Number.parseInt(
																							ev.target.value,
																							10,
																						);
																						if (Number.isNaN(nextIdx)) return;
																						setCustomVoiceSpeakers((prev) => ({
																							...prev,
																							[model.id]: nextIdx,
																						}));
																						if (isSelected) {
																							persistTtsVoice(
																								formatCustomBrowserVoiceId(
																									model.id,
																									nextIdx,
																								),
																							);
																						}
																					}}
																				>
																					{Array.from(
																						{ length: model.voiceCount },
																						(_, idx) => (
																							<option
																								key={idx}
																								value={String(idx)}
																							>
																								{getCustomBrowserVoiceSpeakerName(
																									model,
																									idx,
																								) ??
																									t(
																										"settings.customVoiceSpeakerLabel",
																										{ index: idx },
																									)}
																							</option>
																						),
																					)}
																				</select>
																			)}
																			<button
																				type="button"
																				className="voice-preview-btn custom-browser-voice-row__btn"
																				data-testid={`custom-browser-voice-select-${model.id}`}
																				aria-pressed={isSelected}
																				onClick={() => {
																					disableBridgeVoiceForBrowserSelection();
																					const nextVoiceId =
																						formatCustomBrowserVoiceId(
																							model.id,
																							safeSpeakerIdx,
																						);
																					setTtsProvider("pulip");
																					setTtsVoice(nextVoiceId);
																					const voiceMark =
																						markUserSelectedVoiceDelta(
																							loadConfig()?.uiPreferences ??
																								existing?.uiPreferences,
																							"ttsVoice",
																						);
																					persistConfig({
																						ttsProvider: "pulip",
																						ttsVoice: nextVoiceId,
																						...(voiceMark
																							? { uiPreferences: voiceMark }
																							: {}),
																					});
																				}}
																			>
																				{isSelected
																					? t("settings.customVoiceSelected")
																					: t("settings.customVoiceSelect")}
																			</button>
																			<button
																				type="button"
																				className="voice-preview-btn custom-browser-voice-row__btn"
																				data-testid={`custom-browser-voice-preview-${model.id}`}
																				disabled={
																					customVoicePreviewingId === model.id
																				}
																				onClick={() =>
																					void handleCustomVoicePreview(
																						model,
																						safeSpeakerIdx,
																					)
																				}
																			>
																				{customVoicePreviewingId === model.id
																					? t("settings.voicePreviewing")
																					: t("settings.customVoicePreview")}
																			</button>
																			<button
																				type="button"
																				className="voice-preview-btn custom-browser-voice-row__btn custom-browser-voice-row__btn--danger"
																				data-testid={`custom-browser-voice-delete-${model.id}`}
																				onClick={() =>
																					void handleCustomVoiceDelete(model.id)
																				}
																			>
																				{t("settings.customVoiceDelete")}
																			</button>
																		</div>
																	</div>
																);
															})}
														</div>
														{activeCustomModel?.supportsEmotion && (
															<div
																className="custom-browser-voice-emotions"
																data-testid="custom-browser-voice-emotion-presets"
															>
																<span className="custom-browser-voice-emotions__label">
																	{t("settings.customVoiceEmotionPresetLabel")}
																</span>
																<div className="custom-browser-voice-emotions__pills">
																	{emotionPresets.map((preset) => (
																		<button
																			key={preset.id}
																			type="button"
																			className={`custom-browser-voice-emotion-pill${effectiveEmotionPreset === preset.id ? " custom-browser-voice-emotion-pill--active" : ""}`}
																			data-testid={`custom-voice-emotion-preset-${preset.id}`}
																			aria-pressed={
																				effectiveEmotionPreset === preset.id
																			}
																			onClick={() =>
																				setCustomVoiceEmotionPreset(preset.id)
																			}
																		>
																			{preset.label}
																		</button>
																	))}
																</div>
															</div>
														)}
													</>
												);
											})()}
										</div>
									)}
								</div>
							);
						})()}
					</div>
					{/* vLLM TTS: host URL input */}
					{ttsProvider === "vllm" && (
						<div className="settings-field">
							<label>vLLM TTS Host</label>
							<input
								type="text"
								value={vllmTtsHost}
								onChange={(e) => {
									setVllmTtsHost(e.target.value);
									if (existing)
										saveConfig({
											...existing,
											vllmTtsHost: e.target.value,
										});
								}}
								placeholder={DEFAULT_VLLM_HOST}
							/>
							<div className="settings-hint">
								Free (local) — e.g. Kokoro
							</div>
						</div>
					)}

					{/* TTS Voice picker — dynamic based on provider */}
					{(() => {
						const activeBrowserTtsProvider = usesWebAgentCore()
							? resolveSettingsTabTtsProvider({
									configured: ttsProvider,
									webAgentCore: true,
									kioskDemo: isKioskDemo(),
								})
							: ttsProvider;
						if (activeBrowserTtsProvider === "pulip") {
							const synthSupported =
								typeof window !== "undefined" && "speechSynthesis" in window;
							const canSpeakPulip =
								isPulipRuntimeSupported() || synthSupported;
							const storageLabel =
								customVoiceStorageKind === "bridge"
									? t("settings.customVoiceStorageBridge")
									: t("settings.customVoiceStorageOpfs");
							const parsedCurrentCustom = parseCustomBrowserVoiceId(ttsVoice);
							const isKnownCustomVoice = Boolean(
								parsedCurrentCustom &&
									customBrowserVoices.some(
										(model) => model.id === parsedCurrentCustom.modelId,
									),
							);
							const selectedPulipVoice =
								isPulipVoiceSelector(ttsVoice) &&
								(!parsedCurrentCustom || isKnownCustomVoice)
									? ttsVoice
									: DEFAULT_PULIP_VOICE;
							return (
								<div className="settings-field">
									<label htmlFor="tts-voice-select">
										{t("settings.ttsVoice")}
									</label>
									<div className="voice-picker">
										<select
											id="tts-voice-select"
											data-testid="browser-tts-voice"
											value={selectedPulipVoice}
											disabled={!canSpeakPulip}
											onChange={(e) => {
												const nextVoice = e.target.value;
												disableBridgeVoiceForBrowserSelection();
												persistTtsVoice(nextVoice);
											}}
										>
											<optgroup label={t("settings.pulipVoiceGroupBuiltin")}>
												<option value="seori">
													{t("settings.pulipVoiceSeori")}
												</option>
												<option value="baram">
													{t("settings.pulipVoiceBaram")}
												</option>
												<option value="pulip">
													{t("settings.pulipVoicePulip")}
												</option>
											</optgroup>
											{customBrowserVoices.length > 0 && (
												<optgroup label={t("settings.pulipVoiceGroupCustom")}>
													{customBrowserVoices.map((model) => {
														const isCurrentModel =
															parsedCurrentCustom?.modelId === model.id;
														const activeSpeakerIdx =
															isCurrentModel &&
															typeof parsedCurrentCustom?.speakerIndex ===
																"number"
																? parsedCurrentCustom.speakerIndex
																: (customVoiceSpeakers[model.id] ??
																	model.defaultSpeakerIndex);
														const optionValue = isCurrentModel
															? ttsVoice
															: formatCustomBrowserVoiceId(
																	model.id,
																	activeSpeakerIdx,
																);
														const speakerName =
															model.voiceCount > 1
																? getCustomBrowserVoiceSpeakerName(
																		model,
																		activeSpeakerIdx,
																	)
																: null;
														const displayLabel = speakerName
															? `${model.displayName} · ${speakerName}`
															: model.displayName;
														const emotionTag = model.supportsEmotion
															? ` · ${t("settings.customVoiceEmotionBadge")}`
															: "";
														return (
															<option key={model.id} value={optionValue}>
																{`[${t("settings.pulipVoiceCustomTag")}] ${displayLabel}${emotionTag} (${storageLabel})`}
															</option>
														);
													})}
												</optgroup>
											)}
										</select>
										<button
											type="button"
											className="voice-preview-btn"
											data-testid="browser-tts-preview-btn"
											data-track-id="web.settings-tab.pulip-tts-preview"
											data-preview-state={isPreviewing ? "playing" : "idle"}
											onClick={
												isPreviewing ? stopVoicePreview : handleVoicePreview
											}
											disabled={!isPreviewing && !canSpeakPulip}
										>
											{isPreviewing
												? t("settings.voicePreviewStop")
												: t("settings.voicePreview")}
										</button>
									</div>
									{!parsedCurrentCustom &&
										pulipStatus.builtinSupportsEmotion !== true && (
											<p
												className="settings-hint"
												data-testid="builtin-pulip-emotion-hint"
											>
												{t("settings.pulipBuiltinEmotionHint")}
											</p>
										)}
									{!parsedCurrentCustom &&
										pulipStatus.builtinSupportsEmotion === true && (
											<div
												className="custom-browser-voice-emotions"
												data-testid="builtin-pulip-emotion-presets"
											>
												<span className="custom-browser-voice-emotions__label">
													{t("settings.customVoiceEmotionPresetLabel")}
												</span>
												<div className="custom-browser-voice-emotions__pills">
													{DEFAULT_CUSTOM_BROWSER_VOICE_EMOTIONS.map(
														(presetId) => {
															const labelKey =
																presetId === "joy"
																	? "settings.customVoiceEmotionJoy"
																	: presetId === "anger"
																		? "settings.customVoiceEmotionAnger"
																		: presetId === "sadness"
																			? "settings.customVoiceEmotionSadness"
																			: presetId === "fear"
																				? "settings.customVoiceEmotionFear"
																				: "settings.customVoiceEmotionNeutral";
															return (
																<button
																	key={presetId}
																	type="button"
																	className={`custom-browser-voice-emotion-pill${builtinPulipEmotionPreset === presetId ? " custom-browser-voice-emotion-pill--active" : ""}`}
																	data-testid={`builtin-voice-emotion-preset-${presetId}`}
																	data-track-id={`web.settings-tab.builtin-pulip-emotion-${presetId}`}
																	aria-pressed={
																		builtinPulipEmotionPreset === presetId
																	}
																	onClick={() =>
																		setBuiltinPulipEmotionPreset(presetId)
																	}
																>
																	{t(labelKey)}
																</button>
															);
														},
													)}
												</div>
											</div>
										)}
								</div>
							);
						}
						if (activeBrowserTtsProvider === "browser") {
							const synthSupported =
								typeof window !== "undefined" && "speechSynthesis" in window;
							// R25-v: 현재 언어 목소리를 맨 앞 묶음에, 나머지는 언어별 묶음에 둔다.
							const browserVoiceGroups = groupTtsVoicesForLocale(
								browserVoicesToTtsVoiceMetas(browserSpeechVoices),
								locale,
							);
							const selectedOsVoice = isPulipVoiceSelector(ttsVoice)
								? ""
								: ttsVoice;
							return (
								<div className="settings-field">
									<label htmlFor="tts-voice-select">
										{t("settings.ttsVoice")}
									</label>
									<div className="voice-picker">
										<select
											id="tts-voice-select"
											data-testid="browser-tts-voice"
											value={selectedOsVoice}
											disabled={!synthSupported}
											onChange={(e) => {
												persistTtsVoice(e.target.value);
											}}
										>
											<option value="">{t("webSpeech.defaultVoice")}</option>
											{browserVoiceGroups.map((group) => (
												<optgroup
													key={group.language || "other"}
													label={group.label}
													data-voice-language={group.language}
													data-voice-current={group.current ? "true" : undefined}
												>
													{group.voices.map((v) => (
														<option key={v.id} value={v.id}>
															{v.label}
														</option>
													))}
												</optgroup>
											))}
										</select>
										<button
											type="button"
											className="voice-preview-btn"
											data-testid="browser-tts-preview-btn"
											data-track-id="web.settings-tab.browser-tts-preview"
											data-preview-state={isPreviewing ? "playing" : "idle"}
											onClick={
												isPreviewing ? stopVoicePreview : handleVoicePreview
											}
											disabled={!isPreviewing && !synthSupported}
										>
											{isPreviewing
												? t("settings.voicePreviewStop")
												: t("settings.voicePreview")}
										</button>
									</div>
								</div>
							);
						}
						const providerMeta = listTtsProviderMetas().find(
							(p) => p.id === ttsProvider,
						);
						// Edge: use locale-based hardcoded voice list
						if (ttsProvider === "edge") {
							const voices = getEdgeVoicesForLocale(locale);
							return voices.length > 0 ? (
								<div className="settings-field">
									<label htmlFor="tts-voice-select">
										{t("settings.ttsVoice")}
									</label>
									<div className="voice-picker">
										<select
											id="tts-voice-select"
											data-testid="gateway-tts-voice"
											value={ttsVoice}
											data-usage-event="settings-tab.select-79.select"
											onChange={(e) => persistTtsVoice(e.target.value)}
										>
											{voices.map((v) => (
												<option key={v} value={v}>
													{v}
												</option>
											))}
										</select>
										<button
											type="button"
											className="voice-preview-btn"
											data-track-id="web.settings-tab.edge-tts-preview"
											data-preview-state={isPreviewing ? "playing" : "idle"}
											data-usage-event="settings-tab.handle-voice-preview-80.click"
											onClick={
												isPreviewing ? stopVoicePreview : handleVoicePreview
											}
										>
											{isPreviewing
												? t("settings.voicePreviewStop")
												: t("settings.voicePreview")}
										</button>
									</div>
								</div>
							) : null;
						}
						// Other providers: use dynamic voices (if fetched) or static registry voices
						const isKioskNextain = isKioskDemo() && ttsProvider === "nextain";
						const voiceList = isKioskNextain
							? [{ id: KIOSK_DEMO_TTS_VOICE, label: t("general.jinaVoice") }]
							: dynamicTtsVoices.length > 0
								? dynamicTtsVoices
								: (providerMeta?.voices ?? []);
						if (voiceList.length > 0) {
							const showSelectedVoice =
								usesWebAgentCore() &&
								!isKioskDemo() &&
								ttsProvider === "nextain" &&
								ttsVoice !== "" &&
								!voiceList.some((voice) => voice.id === ttsVoice);
							// R25-v: 언어 정보가 있으면 현재 언어 목소리를 맨 앞에 두고 언어별로 묶는다.
							const voiceGroups = voiceList.some((v) => "language" in v && v.language)
								? groupTtsVoicesForLocale(voiceList as readonly TtsVoiceMeta[], locale)
								: null;
							return (
								<div className="settings-field">
									<label htmlFor="tts-voice-select">
										{t("settings.ttsVoice")}
									</label>
									<div className="voice-picker">
										<select
											id="tts-voice-select"
											value={isKioskNextain ? KIOSK_DEMO_TTS_VOICE : ttsVoice}
											data-usage-event="settings-tab.select-81.select"
											disabled={isKioskNextain}
											onChange={(e) => {
												if (isKioskNextain) return;
												persistTtsVoice(e.target.value);
											}}

										>
										{showSelectedVoice && (
											<option value={ttsVoice}>
												{ttsVoice.replace(/^naia-voice:/, "")}
											</option>
										)}
											{voiceGroups
												? voiceGroups.map((group) => (
														<optgroup
															key={group.language || "other"}
															label={group.label}
															data-voice-language={group.language}
															data-voice-current={group.current ? "true" : undefined}
														>
															{group.voices.map((v) => (
																<option key={v.id} value={v.id}>
																	{v.label}
																</option>
															))}
														</optgroup>
													))
												: voiceList.map((v) => (
														<option key={v.id} value={v.id}>
															{v.label}
														</option>
													))}
										</select>
										<button
											type="button"
											className="voice-preview-btn"
											data-track-id="web.settings-tab.tts-voice-preview"
											data-preview-state={isPreviewing ? "playing" : "idle"}
											data-usage-event="settings-tab.handle-voice-preview-82.click"
											onClick={
												isPreviewing ? stopVoicePreview : handleVoicePreview
											}
										>
											{isPreviewing
												? t("settings.voicePreviewStop")
												: t("settings.voicePreview")}
										</button>
									</div>
								</div>
							);
						}
						return null;
					})()}

					{/* Browser-native VoxCPM2 WebGPU voice engine (mutual exclusion with WebLLM) */}
					{ENABLE_WEBGPU_VOXCPM2_UI && usesWebAgentCore() && !isKioskDemo() && (
						<WebGpuVoxCpm2SettingsSection
							activeLlmProvider={provider}
							enabled={webGpuVoxCpm2Enabled}
							onEnabledChange={setWebGpuVoxCpm2Enabled}
						/>
					)}

					{/* Voice Reference (naia-anyllm #31, plan §7) — naia-omni or WebGPU VoxCPM2 */}
					{webRefAudio && !supportsRefAudio && (
						<p className="settings-hint" style={{ gridColumn: "1 / -1" }} data-testid="web-ref-audio-login">
							{t("settings.webRefAudioLogin")}
						</p>
					)}
					{supportsRefAudio && (
						<RefAudioSection
							ensureLocalVoiceReady={ensureLocalVoiceReady}
							hideEngineStartControl
							bridgeVoiceRef={false}
						/>
					)}

					{/* {t("settings.audioDeviceSection")} */}
					<div className="settings-section-divider">
						<span>{t("settings.audioDeviceSection")}</span>
					</div>

					{/* 마이크 + 스피커 2-column layout */}
					<div className="audio-device-col">
						<label>{t("settings.micLabel")}</label>
						<DeviceSelect
							value={sttInputDeviceId}
							options={audioInputDevices.map((d) => ({
								value: d.deviceId,
								label:
									sanitizeDeviceLabel(d.label) ||
									`${t("settings.micDevicePrefix")} ${d.deviceId.slice(0, 8)}`,
							}))}
							onChange={(v) => {
								setSttInputDeviceId(v);
								if (existing)
									saveConfig({ ...existing, sttInputDeviceId: v || undefined });
							}}
						/>
						<div className="audio-device-test-row">
							<button data-track-id="web.settings-tab.mic-test"
								type="button"
								className="onboarding-next-btn"

								data-usage-event="settings-tab.stop-mic-test-83.click"
								onClick={micTestActive ? stopMicTest : startMicTest}
							>
								<ShellIcon name={micTestActive ? "stop" : "mic"} size={20} />
								{t(micTestActive ? "settings.micTestStop" : "settings.micTest")}
							</button>
							{micTestActive && (
								<div className="mic-level-bar-outer">
									<div
										className="mic-level-bar-inner"
										style={{ width: `${Math.min(100, micTestLevel)}%` }}
									/>
								</div>
							)}
						</div>
					</div>

					<div className="audio-device-col">
						<label>{t("settings.speakerLabel")}</label>
						<DeviceSelect
							value={ttsOutputDeviceId}
							options={audioOutputDevices.map((d) => ({
								value: d.deviceId,
								label:
									sanitizeDeviceLabel(d.label) ||
									`${t("settings.speakerDevicePrefix")} ${d.deviceId.slice(0, 8)}`,
							}))}
							onChange={(v) => {
								setTtsOutputDeviceId(v);
								if (existing)
									saveConfig({
										...existing,
										ttsOutputDeviceId: v || undefined,
									});
							}}
							placeholder={t("settings.defaultDevice")}
						/>
						<button data-track-id="web.settings-tab.voice-test"
							type="button"
							className="onboarding-next-btn"
							style={{

								marginTop: "6px",
							}}
							data-usage-event="settings-tab.button-84.click"
							onClick={playTestBeep}
						>
							{t("settings.speakerTest")}
						</button>
					</div>
					{!isWebMode() && (
						<div className="settings-actions">
							<button
								type="button"
								className="settings-save-btn"
								data-usage-event="settings-tab.handle-save-85.click"
								onClick={handleSave}
								disabled={selectedModelMeta?.comingSoon ?? false}
								title={
									selectedModelMeta?.comingSoon
										? t("settings.comingSoon")
										: undefined
								}
							>
								{saved ? t("settings.saved") : t("settings.save")}
							</button>
						</div>
					)}
				</>
			)}
			{activeSettingsTab === "memory" &&
				(isKioskDemo() ? (
					<div
						role="status"
						className="settings-coming-soon-banner"
						data-testid="memory-web-notice"
					>
						{t("general.memoryPlanned")}
					</div>
				) : isWebMode() ? null : (
				<>
					<div className="settings-section-divider">
						<span>{t("settings.modelsEmbedding")}</span>
					</div>

					{/* ── Embedding (의미검색) ── */}
					<div className="settings-field">
						<label>{t("settings.modelsEmbedding")}</label>
						<div className="settings-hint">
							{t("settings.modelsEmbeddingHint")}
						</div>
						<div
							style={{
								display: "flex",
								flexDirection: "column",
								gap: "8px",
								marginTop: "4px",
							}}
						>
							{(
								[
									["none", t("settings.memoryEmbeddingNone")],
									["offline", t("settings.memoryEmbeddingOffline")],
									["vllm", t("settings.memoryEmbeddingVllm")],
									["ollama", t("settings.memoryEmbeddingOllama")],
									["naia", t("settings.memoryEmbeddingNaia")],
								] as const
							).map(([val, label]) => (
								<label
									key={val}
									style={{ display: "flex", alignItems: "center", gap: "6px" }}
								>
									<input
										type="radio"
										name="memory-embedding"
										value={val}
										checked={memoryEmbeddingProvider === val}
										data-usage-event="settings-tab.set-memory-embedding-provider-86.select"
										onChange={() => {
											setMemoryEmbeddingProvider(val);
											persistConfig({ memoryEmbeddingProvider: val });
										}}
									/>
									{label}
								</label>
							))}
						</div>
						{memoryEmbeddingProvider === "offline" && (
							<div style={{ marginTop: "8px" }}>
								<label>{t("settings.memoryOfflineModelSelect")}</label>
								<div
									style={{
										display: "flex",
										flexDirection: "column",
										gap: "8px",
										marginTop: "4px",
										marginBottom: "8px",
									}}
								>
									{(
										[
											[
												"all-MiniLM-L6-v2",
												t("settings.memoryOfflineModelLight"),
											],
											[
												"all-mpnet-base-v2",
												t("settings.memoryOfflineModelAccurate"),
											],
											[
												"multilingual-e5-large",
												t("settings.memoryOfflineModelMultilingual"),
											],
											[
												"paraphrase-multilingual-MiniLM-L12-v2",
												t("settings.memoryOfflineModelMultilingualLite"),
											],
										] as const
									).map(([val, label]) => (
										<label
											key={val}
											style={{
												display: "flex",
												alignItems: "center",
												gap: "6px",
											}}
										>
											<input
												type="radio"
												name="memory-offline-model"
												value={val}
												checked={memoryOfflineModel === val}
												data-usage-event="settings-tab.set-memory-offline-model-87.select"
												onChange={() => {
													setMemoryOfflineModel(val);
													persistConfig({ memoryOfflineModel: val });
												}}
											/>
											{label}
										</label>
									))}
								</div>
								<label>{t("settings.memoryEmbeddingDevice")}</label>
								<div style={{ display: "flex", gap: "12px", marginTop: "4px" }}>
									{(
										[
											["cpu", t("settings.memoryEmbeddingDeviceCpu")],
											["gpu", t("settings.memoryEmbeddingDeviceGpu")],
											["auto", t("settings.memoryEmbeddingDeviceAuto")],
										] as const
									).map(([val, label]) => (
										<label
											key={val}
											style={{
												display: "flex",
												alignItems: "center",
												gap: "6px",
											}}
										>
											<input
												type="radio"
												name="memory-embedding-device"
												value={val}
												checked={memoryEmbeddingDevice === val}
												data-usage-event="settings-tab.set-memory-embedding-device-88.select"
												onChange={() => {
													setMemoryEmbeddingDevice(val);
													persistConfig({ memoryEmbeddingDevice: val });
												}}
											/>
											{label}
										</label>
									))}
								</div>
								<div className="settings-hint">
									{t("settings.memoryEmbeddingDeviceHint")}
								</div>
							</div>
						)}
						{(memoryEmbeddingProvider === "vllm" ||
							memoryEmbeddingProvider === "ollama") && (
							<div
								style={{
									marginTop: "8px",
									display: "flex",
									flexDirection: "column",
									gap: "6px",
								}}
							>
								<input
									type="text"
									aria-label={t("settings.memoryEmbeddingBaseUrl")}
									data-testid="memory-embedding-url"
									value={memoryEmbeddingBaseUrl}
									onChange={(e) => setMemoryEmbeddingBaseUrl(e.target.value)}
									onBlur={(e) =>
										persistConfig({ memoryEmbeddingBaseUrl: e.target.value })
									}
									placeholder="http://localhost:11434"
								/>
								<input
									type="password"
									value={memoryEmbeddingApiKey}
									onChange={(e) => setMemoryEmbeddingApiKey(e.target.value)}
									placeholder="sk-..."
								/>
								<input
									type="text"
									aria-label={t("settings.memoryEmbeddingModel")}
									data-testid="memory-embedding-model"
									value={memoryEmbeddingModel}
									onChange={(e) => setMemoryEmbeddingModel(e.target.value)}
									onBlur={(e) =>
										persistConfig({ memoryEmbeddingModel: e.target.value })
									}
									placeholder="text-embedding-ada-002"
								/>
							</div>
						)}
						{/* naia 임베딩: 계정 미연결 시 안내(parity) */}
						{(memoryEmbeddingProvider === "vllm" ||
							memoryEmbeddingProvider === "ollama" ||
							memoryEmbeddingProvider === "naia") && (
							<div className="settings-field">
								<label>
									{t("settings.embeddingRevision")}
									<input
										data-testid="memory-embedding-revision"
										value={memoryEmbeddingRevision}
										onChange={(e) => setMemoryEmbeddingRevision(e.target.value)}
										onBlur={(e) =>
											persistConfig({
												memoryEmbeddingRevision:
													e.target.value.trim() || undefined,
											})
										}
									/>
								</label>
								{memoryEmbeddingProvider !== "naia" && (
									<label>
										{t("settings.embeddingDimensions")}
										<input
											data-testid="memory-embedding-dimensions"
											type="number"
											min="1"
											max="65536"
											value={memoryEmbeddingDimensions}
											onChange={(e) =>
												setMemoryEmbeddingDimensions(Number(e.target.value))
											}
											onBlur={() =>
												persistConfig({ memoryEmbeddingDimensions })
											}
										/>
									</label>
								)}
								{!memoryEmbeddingRevision.trim() && (
									<div role="alert" className="settings-hint">
										{t("settings.embeddingIdentityMissing")}
									</div>
								)}
							</div>
						)}
						{memoryEmbeddingProvider === "naia" && !naiaKey && (
							<div className="settings-field">
								<span className="settings-hint">
									<ShellIcon name="warning" size={18} /> {t("settings.memoryNaiaRequired")}
								</span>
							</div>
						)}
					</div>

					<SmallLlmSection
						key={smallLlmRev}
						config={loadConfig()}
						naiaKeyPresent={!!naiaKey}
						gatewayHttpUrl={LAB_GATEWAY_URL}
						onPersist={(next) => {
							persistConfig({
								llmRoles: next.llmRoles,
								memoryLlmProvider: next.memoryLlmProvider,
								memoryLlmModel: next.memoryLlmModel,
								memoryLlmBaseUrl: next.memoryLlmBaseUrl,
								memoryLlmCredentialRef: next.memoryLlmCredentialRef,
								memorySurfacing: next.memorySurfacing,
								memorySurfacingLevel: next.memorySurfacingLevel,
								memorySurfacingJudge: next.memorySurfacingJudge,
							});
							setSmallLlmRev((n) => n + 1);
						}}
					/>

					{!isWebMode() && (
						<div className="settings-actions">
							<button
								type="button"
								className="settings-save-btn"
								data-usage-event="settings-tab.handle-save-89.click"
								onClick={handleSave}
							>
								{saved ? t("settings.saved") : t("settings.save")}
							</button>
						</div>
					)}
				</>
				))}
			{activeSettingsTab === "knowledge" && <KnowledgeSettingsTab />}
			{activeSettingsTab === "skills" && (
				<Suspense fallback={null}>
					<SkillsTab>
						<RadioDjSettingsCard
							value={proactiveSpeechSettings}
							onSave={saveProactiveSpeechSettings}
						/>
					</SkillsTab>
				</Suspense>
			)}
			{activeSettingsTab === "memory" && !isKioskDemo() && (
				<>
					<div>
						<div className="settings-section-divider">
							<span>{t("settings.memorySection")}</span>
						</div>

						{!isWebMode() && (
							<>
						{/* Memory adapter */}
						<div className="settings-field">
							<label>{t("settings.memoryAdapter")}</label>
							<div style={{ display: "flex", gap: "16px", flexWrap: "wrap" }}>
								{(
									[
										["local", t("settings.memoryAdapterLocal")],
										["qdrant", t("settings.memoryAdapterQdrant")],
									] as const
								).map(([val, label]) => (
									<label
										key={val}
										style={{
											display: "flex",
											alignItems: "center",
											gap: "6px",
										}}
									>
										<input
											type="radio"
											name="memory-adapter"
											value={val}
											checked={memoryAdapter === val}
											data-usage-event="settings-tab.set-memory-adapter-90.select"
											onChange={() => {
												setMemoryAdapter(val);
												persistConfig({ memoryAdapter: val });
											}}
										/>
										{label}
									</label>
								))}
							</div>
						</div>

						{/* Qdrant fields */}
						{memoryAdapter === "qdrant" && (
							<>
								<div className="settings-field">
									<label>{t("settings.qdrantUrl")}</label>
									<input
										type="text"
										value={qdrantUrl}
										onChange={(e) => setQdrantUrl(e.target.value)}
										onBlur={(e) => persistConfig({ qdrantUrl: e.target.value })}
										placeholder="http://localhost:6333"
									/>
								</div>
								<div className="settings-field">
									<label>{t("settings.qdrantApiKey")}</label>
									<input
										type="password"
										value={qdrantApiKey}
										onChange={(e) => setQdrantApiKey(e.target.value)}
										placeholder="..."
									/>
								</div>
							</>
						)}

						{/* Backup section — 구현 검증 전까지 비활성. */}
						<div className="settings-field">
							<label>{t("settings.memoryBackup")}</label>
							<span className="settings-hint">
								{t("settings.memoryBackupComingSoon")}
							</span>
							<input
								type="password"
								disabled
								data-testid="memory-backup-password"
								value={backupPassword}
								onChange={(e) => setBackupPassword(e.target.value)}
								placeholder={t("settings.memoryBackupPassword")}
							/>
							<div style={{ display: "flex", gap: "8px", marginTop: "8px" }}>
								<button
									type="button"
									disabled
									data-testid="memory-backup-export"
									data-usage-event="settings-tab.set-backup-status-91.click"
									onClick={async () => {
										setBackupStatus("exporting");
										setBackupError("");
										try {
											const blob = await exportMemoryBackup(backupPassword);
											const url = URL.createObjectURL(
												new Blob([blob as BlobPart], {
													type: "application/octet-stream",
												}),
											);
											const a = document.createElement("a");
											a.href = url;
											a.download = "naia-memory-backup.bin";
											a.click();
											URL.revokeObjectURL(url);
											setBackupStatus("done");
											setTimeout(() => setBackupStatus("idle"), 2000);
										} catch (err) {
											setBackupStatus("error");
											setBackupError(String(err));
										}
									}}
								>
									{backupStatus === "exporting"
										? "..."
										: t("settings.memoryBackupExport")}
								</button>
								<button
									type="button"
									disabled
									data-usage-event="settings-tab.set-backup-status-92.click"
									onClick={async () => {
										const pw = backupPassword;
										const fileInput = document.createElement("input");
										fileInput.type = "file";
										fileInput.accept = ".bin,.bak";
										fileInput.onchange = async () => {
											const file = fileInput.files?.[0];
											if (!file) return;
											setBackupStatus("importing");
											setBackupError("");
											try {
												const arrayBuffer = await file.arrayBuffer();
												await importMemoryBackup(
													new Uint8Array(arrayBuffer),
													pw,
												);
												setBackupStatus("done");
												setTimeout(() => setBackupStatus("idle"), 2000);
											} catch (err) {
												setBackupStatus("error");
												setBackupError(String(err));
											}
										};
										fileInput.click();
									}}
								>
									{backupStatus === "importing"
										? "..."
										: t("settings.memoryBackupImport")}
								</button>
							</div>
							{backupStatus === "done" && (
								<span
									className="settings-hint"
									style={{ color: "var(--sage)" }}
								>
									✓
								</span>
							)}
							{backupStatus === "error" && (
								<span
									className="settings-hint"
									style={{ color: "var(--error-color, #f44336)" }}
								>
									{backupError}
								</span>
							)}
						</div>
							</>
						)}

						{/* Memory stats */}
						<div role="status" data-testid="memory-pending">
							{t("settings.memoryPending", { count: String(memoryPending) })}
						</div>
						{memoryReadError && (
							<div className="settings-hint" role="alert">
								{t("settings.memoryReadFailed")}
							</div>
						)}
						{facts.length > 0 && (
							<div className="settings-field">
								<span className="settings-hint">
									{t("settings.memoryStats")}:{" "}
									{t("settings.memoryFactCount").replace(
										"{{count}}",
										String(facts.length),
									)}
								</span>
							</div>
						)}

						{facts.length === 0 ? (
							<div className="settings-field">
								<span className="settings-hint">
									{t("settings.factsEmpty")}
								</span>
							</div>
						) : (
							<div className="facts-list">
								{facts.map((f) => (
									<div key={f.id} className="fact-item">
										<div className="fact-content">
											<span className="fact-key">{f.content}</span>
											{f.entities.length > 0 && (
												<span className="fact-value">
													{f.entities.join(", ")}
												</span>
											)}
										</div>
										<button
											type="button"
											className="fact-delete-btn"
											data-usage-event="settings-tab.delete-fact-confirm-93.click"
											onClick={async () => {
												// 기억은 지우면 되돌릴 수 없다
												// (UC-QUALITY-DESTRUCTIVE-AFFORDANCE).
												if (!globalThis.confirm(t("memory.deleteFactConfirm")))
													return;
												try {
													await deleteAgentFact(f.id);
													setFacts((prev) => prev.filter((x) => x.id !== f.id));
												} catch (err) {
													Logger.warn(
														"SettingsTab",
														"Failed to delete memory",
														{
															error: String(err),
														},
													);
												}
											}}
										>
											{t("settings.factDelete")}
										</button>
									</div>
								))}
							</div>
						)}
					</div>
					{/* qdrantApiKey needs Save (keychain write) */}
					{!isWebMode() && (
						<div className="settings-actions">
							<button
								type="button"
								className="settings-save-btn"
								data-usage-event="settings-tab.handle-save-94.click"
								onClick={handleSave}
							>
								{saved ? t("settings.saved") : t("settings.save")}
							</button>
						</div>
					)}
				</>
			)}
			{activeSettingsTab === "general" && (
				<>
					{(!webPreferences || generalPage === "monitor") && <>
					{/* Agent health check (#296) */}
					<div className="settings-field" data-testid="agent-health-section">
						<label>{t("settings.agentHealth")}</label>
						<div style={{ display: "flex", alignItems: "center", gap: 8 }}>
							<span
								className={`agent-health-status agent-health-status--${agentHealthStatus}`}
								data-testid="agent-health-status"
							>
								{agentHealthStatus === "idle" && t("settings.agentHealthIdle")}
								{agentHealthStatus === "checking" &&
									t("settings.agentHealthChecking")}
								{agentHealthStatus === "healthy" &&
									t("settings.agentHealthHealthy")}
								{agentHealthStatus === "unhealthy" &&
									t("settings.agentHealthUnhealthy")}
							</span>
							{agentHealthCheckedAt && (
								<span
									className="agent-health-time"
									style={{
										fontSize: "0.75em",
										color: "var(--text-muted, #888)",
									}}
								>
									{agentHealthCheckedAt.toLocaleTimeString()}
								</span>
							)}
							<button
								type="button"
								className="voice-preview-btn"
								title="agent-health-check-btn"
								data-testid="agent-health-check-btn"
								data-usage-event="settings-tab.set-agent-health-status-95.click"
								onClick={async () => {
									setAgentHealthStatus("checking");
									try {
										const healthy = await invoke<boolean>("gateway_health");
										setAgentHealthStatus(healthy ? "healthy" : "unhealthy");
									} catch {
										setAgentHealthStatus("unhealthy");
									}
									setAgentHealthCheckedAt(new Date());
								}}
							>
								{t("settings.agentHealthCheck")}
							</button>
						</div>
					</div>
					</>}

					{(!webPreferences || generalPage === "tools") && <>
					{webPreferences && !isWebMode() && <BroadcastSettingsSection />}
					{allowedTools.length > 0 && (
						<div className="settings-field" data-testid="allowed-tools-section">
							<label>
								{t("settings.allowedTools")} ({allowedTools.length})
							</label>
							<ul
								data-testid="allowed-tools-list"
								style={{
									listStyle: "none",
									margin: "6px 0",
									padding: 0,
									display: "flex",
									flexDirection: "column",
									gap: 6,
								}}
							>
								{allowedTools.map((name) => (
									<li
										key={name}
										data-testid={`allowed-tool-${name}`}
										style={{
											display: "flex",
											gap: 8,
											alignItems: "center",
											justifyContent: "space-between",
										}}
									>
										<code style={{ overflowWrap: "anywhere" }}>{name}</code>
										<button
											type="button"
											className="voice-preview-btn"
											data-testid={`revoke-allowed-tool-${name}`}
											data-usage-event="settings-tab.remove-allowed-tool-96.click"
											onClick={() => {
												removeAllowedTool(name);
												setAllowedTools((prev) =>
													prev.filter((tool) => tool !== name),
												);
											}}
										>
											{t("settings.revokeAllowedTool")}
										</button>
									</li>
								))}
							</ul>
							<button
								type="button"
								className="voice-preview-btn"
								data-testid="clear-allowed-tools-btn"
								data-usage-event="settings-tab.set-allowed-tools-97.click"
								onClick={() => {
									clearAllowedTools();
									setAllowedTools([]);
								}}
							>
								{t("settings.clearAllowedTools")}
							</button>
						</div>
					)}
					{webPreferences && !allowedTools.length && <p className="settings-hint">{t("general.toolsEmpty")}</p>}
					</>}
				</>
			)}
			{activeSettingsTab === "general" && (
				<>
					{(!webPreferences || generalPage === "logs") && <>
					{/* Log viewer (#297) — NAIA 계정은 profile 탭으로 이동 (#1 통합) */}
					<div className="settings-field" data-testid="log-viewer-section">
						<label>{t("settings.logViewer")}</label>
						{usesWebAgentCore() ? (
							<>
								<div
									className="lab-actions-row"
									style={{ flexWrap: "wrap", gap: "8px", alignItems: "center" }}
								>
									<button
										type="button"
										className="voice-preview-btn"
										data-testid="log-viewer-open-explorer-btn"
										disabled={webLogBusy}
										onClick={async () => {
											setWebLogBusy(true);
											try {
												await openWebAgentLogsInExplorer();
												const stats = await getWebAgentLogsStats();
												setWebLogStats(stats);
											} catch (e) {
												Logger.warn("SettingsTab", "[log-viewer] open in explorer failed", {
													error: String(e),
												});
												setError(t("settings.logViewerOpenFailed"));
											} finally {
												setWebLogBusy(false);
											}
										}}
									>
										{t("settings.logViewerOpenExplorer")}
									</button>
									<select
										aria-label={t("settings.logRetention")}
										data-testid="web-log-retention-select"
										value={webLogRetention}
										disabled={webLogBusy}
										onChange={async (e) => {
											const next = e.target.value as WebLogRetentionPolicy;
											setWebLogRetentionState(next);
											setWebLogRetention(next);
											setWebLogBusy(true);
											try {
												const stats = await pruneWebAgentLogs(next);
												setWebLogStats(stats);
											} catch (err) {
												Logger.warn("SettingsTab", "[log-viewer] prune failed", {
													error: String(err),
												});
											} finally {
												setWebLogBusy(false);
											}
										}}
									>
										<option value="7d">{t("settings.logRetention7d")}</option>
										<option value="30d">{t("settings.logRetention30d")}</option>
										<option value="unlimited">
											{t("settings.logRetentionUnlimited")}
										</option>
									</select>
									<button
										type="button"
										className="voice-preview-btn"
										data-testid="web-log-clear-btn"
										disabled={webLogBusy}
										onClick={async () => {
											setWebLogBusy(true);
											try {
												const stats = await clearWebAgentLogs();
												setWebLogStats(stats);
											} catch (err) {
												Logger.warn("SettingsTab", "[log-viewer] clear failed", {
													error: String(err),
												});
											} finally {
												setWebLogBusy(false);
											}
										}}
									>
										{t("settings.logClear")}
									</button>
								</div>
								<div className="settings-hint" data-testid="web-log-stats">
									{t("settings.logStats", {
										count: String(webLogStats.fileCount),
										size: formatLogBytes(webLogStats.totalBytes),
									})}
								</div>
							</>
						) : (
							<div
								className="lab-actions-row"
								style={{ flexWrap: "wrap", gap: "6px" }}
							>
								{(["naia.log", "agent-stderr.log"] as const).map((file) => (
									<button
										key={file}
										type="button"
										className="voice-preview-btn"
										data-usage-event="settings-tab.button-98.click"
										onClick={async () => {
											try {
												const logDir = await invoke<string>("get_log_dir");
												await invoke("open_log_in_editor", {
													path: `${logDir}/${file}`,
												});
											} catch (e) {
												Logger.warn("SettingsTab", "[log-viewer] open failed", {
													error: String(e),
												});
											}
										}}
									>
										{file}
									</button>
								))}
								<button
									type="button"
									className="voice-preview-btn"
									data-testid="log-viewer-btn"
									data-usage-event="settings-tab.open-path-99.click"
									onClick={async () => {
										try {
											const logDir = await invoke<string>("get_log_dir");
											await openPath(logDir);
										} catch (e) {
											Logger.warn("SettingsTab", "[log-viewer] open failed", {
												error: String(e),
											});
											setError(t("settings.logViewerOpenFailed"));
										}
									}}
								>
									{t("settings.logViewerOpen")}
								</button>
							</div>
						)}
					</div>
					</>}

					{(!webPreferences || generalPage === "reset") && <>
					<div className="settings-danger-zone">
						{showResetConfirm ? (
							<div className="reset-confirm-app">
								<p className="reset-confirm-msg">
									{t("settings.resetConfirm")}
								</p>
								<label className="reset-confirm-checkbox">
									<input
										type="checkbox"
										checked={resetClearHistory}
										data-usage-event="settings-tab.set-reset-clear-history-100.select"
										onChange={(e) => setResetClearHistory(e.target.checked)}
									/>
									{t("settings.resetClearHistory")}
								</label>
								<div className="reset-confirm-actions">
									<button
										type="button"
										className="settings-reset-btn"
										data-usage-event="settings-tab.button-101.click"
										onClick={executeReset}
									>
										{t("settings.resetExecute")}
									</button>
									<button
										type="button"
										className="settings-cancel-btn"
										data-usage-event="settings-tab.set-show-reset-confirm-102.click"
										onClick={() => {
											setShowResetConfirm(false);
										}}
									>
										{t("settings.cancel")}
									</button>
								</div>
							</div>
						) : (
							<button
								type="button"
								className="settings-reset-btn"
								data-usage-event="settings-tab.handle-reset-103.click"
								onClick={handleReset}
							>
								{t("settings.reset")}
							</button>
						)}
					</div>
					</>}

					{(!webPreferences || generalPage === "info") && <>
					<VersionFooter />

					<AboutSection />
					</>}
				</>
			)}

							</div>
			</div>
			{/* STT Model Manager Modal — root-level (triggered from brain tab) */}
			{sttModelModalOpen && (
				<div
					className="app-modal-overlay"
					data-usage-event="settings-tab.set-stt-model-modal-open-104.click"
					onClick={() => setSttModelModalOpen(false)}
				>
					<div
						className="sync-dialog-card"
						style={{
							maxWidth: "520px",
							maxHeight: "calc(var(--naia-vh, 1vh) * 85)",
							overflow: "auto",
						}}
						data-usage-event="settings-tab.stop-propagation-105.click"
						onClick={(e) => e.stopPropagation()}
					>
						<h3>{t("settings.sttModelManagerTitle")}</h3>
						{sttModels
							.filter((m) => m.engine === sttProvider)
							.map((m) => (
								<div
									key={m.modelId}
									className="stt-model-row"
									style={{
										display: "flex",
										alignItems: "center",
										justifyContent: "space-between",
										gap: "8px",
										padding: "5px 0",
										borderBottom: "1px solid var(--border-color, #333)",
									}}
								>
									<div style={{ flex: 1, minWidth: 0 }}>
										<div
											style={{
												display: "flex",
												alignItems: "center",
												gap: "6px",
											}}
										>
											<input
												type="radio"
												name="stt-model-modal"
												value={m.modelId}
												checked={sttModel === m.modelId}
												disabled={!m.downloaded || !m.ready}
												data-usage-event="settings-tab.set-stt-model-106.select"
												onChange={() => setSttModel(m.modelId)}
											/>
											<strong style={{ fontSize: "0.9em" }}>
												{m.modelName}
											</strong>
											{m.downloaded && (
												<span
													style={{
														color: "var(--sage)",
														fontSize: "0.75em",
													}}
												>
													✓
												</span>
											)}
										</div>
										<div
											style={{
												fontSize: "0.75em",
												opacity: 0.7,
												marginLeft: "22px",
											}}
										>
											{m.language === "multilingual"
												? t("settings.sttLangMultilingual")
												: m.language}{" "}
											· {m.sizeMb}MB
											{m.wer && m.wer !== "—" ? ` · WER ${m.wer}` : ""}
											{m.description &&
												` · ${
													(
														{
															"Fast, low quality. Not recommended for Korean.":
																t("settings.sttDescWhisperTiny"),
															"Similar quality to Vosk small.": t(
																"settings.sttDescWhisperBase",
															),
															"Noticeable improvement over Vosk.": t(
																"settings.sttDescWhisperSmall",
															),
															"Recommended. Good accuracy for Korean.": t(
																"settings.sttDescWhisperMedium",
															),
															"Best quality. Large download.": t(
																"settings.sttDescWhisperLarge",
															),
														} as Record<string, string>
													)[m.description] || m.description
												}`}
										</div>
									</div>
									<div style={{ flexShrink: 0, display: "flex", gap: "4px" }}>
										{!m.downloaded &&
											m.ready &&
											sttDownloading !== m.modelId && (
												<button
													type="button"
													style={{
														fontSize: "0.8em",
														padding: "2px 8px",
														cursor: "pointer",
													}}
													data-usage-event="settings-tab.handle-stt-model-download-107.click"
													onClick={() => handleSttModelDownload(m.modelId)}
												>
													{t("settings.sttModelDownload")}
												</button>
											)}
										{!m.downloaded && !m.ready && (
											<span style={{ fontSize: "0.75em", opacity: 0.5 }}>
												{t("settings.sttModelNotReady")}
											</span>
										)}
										{sttDownloading === m.modelId && (
											<span style={{ fontSize: "0.8em" }}>
												{sttDownloadProgress}%
											</span>
										)}
										{m.downloaded && (
											<button
												type="button"
												style={{
													fontSize: "0.8em",
													padding: "2px 8px",
													cursor: "pointer",
													color: "var(--error-color, #f44)",
												}}
												data-usage-event="settings-tab.handle-stt-model-delete-108.click"
												onClick={() => handleSttModelDelete(m.modelId)}
											>
												{t("settings.sttModelDelete")}
											</button>
										)}
									</div>
								</div>
							))}
						<div className="sync-dialog-actions" style={{ marginTop: "12px" }}>
							<button
								type="button"
								className="onboarding-next-btn"
								data-usage-event="settings-tab.set-stt-model-modal-open-109.click"
								onClick={() => setSttModelModalOpen(false)}
							>
								OK
							</button>
						</div>
					</div>
				</div>
			)}

			{syncDialogOpen && (
				<div className="sync-dialog-overlay">
					<div className="sync-dialog-card">
						<h3>{t("settings.labSyncDialog.title")}</h3>
						<p>{t("settings.labSyncDialog.message")}</p>
						<div className="sync-dialog-actions">
							<button
								type="button"
								className="onboarding-next-btn"
								data-usage-event="settings-tab.handle-sync-dialog-apply-110.click"
								onClick={handleSyncDialogApply}
							>
								{t("settings.labSyncDialog.useOnline")}
							</button>
							<button
								type="button"
								className="onboarding-back-btn"
								data-usage-event="settings-tab.set-sync-dialog-open-111.click"
								onClick={() => {
									setSyncDialogOpen(false);
									setSyncDialogOnlineConfig(null);
								}}
							>
								{t("settings.labSyncDialog.keepLocal")}
							</button>
						</div>
					</div>
				</div>
			)}
		</div>
	);
}

const BROADCAST_DEFAULT_URLS: Record<
	NonNullable<AppConfig["broadcastPlatform"]>,
	string
> = {
	youtube: "rtmps://a.rtmp.youtube.com/live2",
	twitch: "rtmp://live.twitch.tv/app",
	chzzk: "rtmp://global-rtmp.lip2.navercorp.com:8080/relay",
	soop: "rtmp://stream.sooplive.co.kr/app",
};

function BroadcastSettingsSection() {
	const initial = loadConfig();
	const [platform, setPlatform] = useState<
		NonNullable<AppConfig["broadcastPlatform"]>
	>(initial?.broadcastPlatform ?? "youtube");
	const [serverUrl, setServerUrl] = useState<string>(
		initial?.broadcastServerUrl ??
			BROADCAST_DEFAULT_URLS[initial?.broadcastPlatform ?? "youtube"],
	);
	const [resolution, setResolution] = useState<
		NonNullable<AppConfig["broadcastResolution"]>
	>(initial?.broadcastResolution ?? "1080p30");
	const [streamKeyInput, setStreamKeyInput] = useState<string>("");
	const [hasStoredStreamKey, setHasStoredStreamKey] = useState<boolean>(false);

	useEffect(() => {
		let cancelled = false;
		void loadConfigWithSecrets()
			.then((cfg) => {
				if (!cfg || cancelled) return;
				const nextPlatform = cfg.broadcastPlatform ?? "youtube";
				setPlatform(nextPlatform);
				setServerUrl(
					cfg.broadcastServerUrl?.trim() ||
						BROADCAST_DEFAULT_URLS[nextPlatform],
				);
				setResolution(cfg.broadcastResolution ?? "1080p30");
				const hasKey = Boolean(cfg.broadcastStreamKey?.trim());
				setHasStoredStreamKey(hasKey);
				setBroadcastBridgeSnapshot({ hasStreamKey: hasKey });
			})
			.catch(() => {});
		return () => {
			cancelled = true;
		};
	}, []);

	const persistBroadcastSettings = async (override?: {
		platform?: NonNullable<AppConfig["broadcastPlatform"]>;
		serverUrl?: string;
		resolution?: NonNullable<AppConfig["broadcastResolution"]>;
		streamKey?: string;
	}) => {
		const current = (await loadConfigWithSecrets()) ?? loadConfig();
		if (!current) return;
		const nextPlatform = override?.platform ?? platform;
		const nextServerUrl = (override?.serverUrl ?? serverUrl).trim();
		const nextResolution = override?.resolution ?? resolution;
		const typedKey = (override?.streamKey ?? streamKeyInput).trim();
		const effectiveKey = typedKey || current.broadcastStreamKey?.trim() || "";
		const nextConfig: AppConfig = {
			...current,
			broadcastPlatform: nextPlatform,
			broadcastServerUrl:
				nextServerUrl || BROADCAST_DEFAULT_URLS[nextPlatform],
			broadcastResolution: nextResolution,
			...(effectiveKey ? { broadcastStreamKey: effectiveKey } : {}),
		};
		await saveConfigSecure(nextConfig);
		await writeNaiaUiConfig(nextConfig as unknown as Record<string, unknown>);
		const hasKey = Boolean(effectiveKey);
		setHasStoredStreamKey(hasKey);
		setStreamKeyInput("");
		setBroadcastBridgeSnapshot({ hasStreamKey: hasKey });
	};

	return (
		<div data-testid="broadcast-settings-section">
			<div className="settings-section-divider">
				<span>{t("settings.broadcastSection")}</span>
			</div>
			<div className="settings-field">
				<label htmlFor="broadcast-platform-select">
					{t("settings.broadcastPlatform")}
				</label>
				<select
					id="broadcast-platform-select"
					data-testid="broadcast-platform-select"
					value={platform}
					data-usage-event="settings-tab.main-merge-1.select" onChange={(e) => {
						const nextPlatform = e.target.value as NonNullable<
							AppConfig["broadcastPlatform"]
						>;
						const nextUrl = BROADCAST_DEFAULT_URLS[nextPlatform];
						setPlatform(nextPlatform);
						setServerUrl(nextUrl);
						void persistBroadcastSettings({
							platform: nextPlatform,
							serverUrl: nextUrl,
						});
					}}
				>
					<option value="youtube">YouTube</option>
					<option value="twitch">Twitch</option>
					<option value="chzzk">Chzzk</option>
					<option value="soop">SOOP</option>
				</select>
			</div>
			<div className="settings-field">
				<label htmlFor="broadcast-server-url-input">
					{t("settings.broadcastServerUrl")}
				</label>
				<input
					id="broadcast-server-url-input"
					data-testid="broadcast-server-url-input"
					type="text"
					className="settings-input"
					value={serverUrl}
					onChange={(e) => setServerUrl(e.target.value)}
					onBlur={(e) =>
						void persistBroadcastSettings({ serverUrl: e.target.value })
					}
				/>
			</div>
			<div className="settings-field">
				<label htmlFor="broadcast-resolution-select">
					{t("settings.broadcastResolution")}
				</label>
				<select
					id="broadcast-resolution-select"
					data-testid="broadcast-resolution-select"
					value={resolution}
					data-usage-event="settings-tab.main-merge-2.select" onChange={(e) => {
						const nextRes = e.target.value as NonNullable<
							AppConfig["broadcastResolution"]
						>;
						setResolution(nextRes);
						void persistBroadcastSettings({ resolution: nextRes });
					}}
				>
					<option value="1080p30">1080p30</option>
					<option value="720p30">720p30</option>
				</select>
			</div>
			<div className="settings-field">
				<label htmlFor="broadcast-stream-key-input">
					{t("settings.broadcastStreamKey")}
				</label>
				<div style={{ display: "flex", gap: 8, alignItems: "center" }}>
					<input
						id="broadcast-stream-key-input"
						data-testid="broadcast-stream-key-input"
						type="text"
						autoComplete="off"
						className="settings-input"
						style={
							{
								flex: 1,
								WebkitTextSecurity: "disc",
							} as React.CSSProperties
						}
						value={streamKeyInput}
						onChange={(e) => setStreamKeyInput(e.target.value)}
						placeholder={
							hasStoredStreamKey
								? "••••••••"
								: t("settings.broadcastStreamKeyPlaceholder")
						}
					/>
					<button
						type="button"
						className="voice-preview-btn"
						data-testid="broadcast-save-btn"
						data-usage-event="settings-tab.main-merge-3.click" onClick={() => void persistBroadcastSettings()}
					>
						{t("settings.broadcastSave")}
					</button>
				</div>
			</div>
		</div>
	);
}

function openAboutExternalLink(url: string) {
	if (isWebMode()) {
		window.open(url, "_blank", "noopener,noreferrer");
		return;
	}
	void import("@tauri-apps/plugin-opener")
		.then(({ openUrl }) => openUrl(url))
		.catch(() => {
			window.open(url, "_blank", "noopener,noreferrer");
		});
}

const NEXTAIN_OSS_REPOS = [
	{
		name: "naia-shell",
		href: "https://github.com/nextain/naia-shell",
		usageEvent: "settings-tab.open-url-112.click",
	},
	{
		name: "naia-memory",
		href: "https://github.com/nextain/naia-memory",
		usageEvent: "settings-tab.open-url-naia-memory.click",
	},
	{
		name: "naia-agent",
		href: "https://github.com/nextain/naia-agent",
		usageEvent: "settings-tab.open-url-naia-agent.click",
	},
] as const;

export function AboutSection() {
	const paymentLinksHidden = usePaymentLinksHidden();
	return (
		<div className="settings-about">
			<div className="settings-section-divider">
				<span>About</span>
			</div>
			<div className="settings-about__body">
				<p className="settings-about__desc">{t("about.desc1")}</p>
				<div className="settings-about__alpha-badge"><ShellIcon name="warning" size={16} /> {t("design.alpha")}</div>
				<p className="settings-about__desc">{t("about.desc2")}</p>
				<div className="settings-about__links">
					{NEXTAIN_OSS_REPOS.map((repo, index) => (
						<a
							key={repo.name}
							href={repo.href}
							target="_blank"
							rel="noopener noreferrer"
							className="settings-about__link"
							data-usage-event={repo.usageEvent}
							onClick={(e) => {
								e.preventDefault();
								openAboutExternalLink(repo.href);
							}}
						>
							{index === 0 ? `${t("about.linkGithub")} (${repo.name})` : repo.name}
						</a>
					))}
					<a
						href="https://discord.com/invite/FGYJN7auty"
						target="_blank"
						rel="noopener noreferrer"
						className="settings-about__link"
						data-usage-event="settings-tab.open-url-113.click"
						onClick={(e) => {
							e.preventDefault();
							openAboutExternalLink("https://discord.com/invite/FGYJN7auty");
						}}
					>
						{t("about.linkDiscord")}
					</a>
					{!paymentLinksHidden && (
						<a
							href="https://github.com/sponsors/nextain"
							target="_blank"
							rel="noopener noreferrer"
							className="settings-about__link settings-about__link--sponsor"
							data-usage-event="settings-tab.open-url-114.click"
							onClick={(e) => {
								e.preventDefault();
								if (!paymentLinksHiddenNow()) {
									openAboutExternalLink("https://github.com/sponsors/nextain");
								}
							}}
						>
							<MusicHeartIcon width={17} height={17} /> {t("about.linkSponsor")}
						</a>
					)}
				</div>
				<details
					className="settings-about__oss"
					data-testid="settings-about-oss-credits"
				>
					<summary>{t("about.ossTitle")}</summary>
					<p className="settings-about__oss-intro">{t("about.ossIntro")}</p>
					<ul className="settings-about__oss-list">
						<li>
							<strong>Vivari</strong> — Browser sandbox &amp; guest runtime (Apache-2.0)
						</li>
						<li>
							<strong>OpenAI Codex (openai/codex)</strong> — Agentic coding runtime &amp; in-browser guest CLI (Apache-2.0)
						</li>
						<li>
							<strong>React &amp; React DOM</strong> — UI component library (MIT)
						</li>
						<li>
							<strong>Vite</strong> — Frontend build toolchain (MIT)
						</li>
						<li>
							<strong>Zustand</strong> — State management (MIT)
						</li>
						<li>
							<strong>Three.js</strong> — 3D WebGL/WebGPU graphics engine (MIT)
						</li>
						<li>
							<strong>@pixiv/three-vrm</strong> — VRM 3D avatar loader &amp; animation (MIT)
						</li>
						<li>
							<strong>WebLLM (@mlc-ai/web-llm)</strong> — In-browser WebGPU LLM runtime (Apache-2.0)
						</li>
						<li>
							<strong>CodeMirror 6</strong> — Code &amp; Markdown editor (MIT)
						</li>
						<li>
							<strong>xterm.js</strong> — Browser terminal emulator (MIT)
						</li>
						<li>
							<strong>react-markdown &amp; remark-gfm</strong> — Markdown &amp; GFM rendering (MIT)
						</li>
						<li>
							<strong>highlight.js</strong> — Code syntax highlighting (BSD-3-Clause)
						</li>
						<li>
							<strong>Mermaid</strong> — Diagram &amp; flowchart rendering (MIT)
						</li>
						<li>
							<strong>DOMPurify</strong> — HTML sanitization (Apache-2.0 / MPL-2.0)
						</li>
						<li>
							<strong>fflate</strong> — ZIP &amp; compression for Office/NVA/backup files (MIT)
						</li>
						<li>
							<strong>PDF.js &amp; react-pdf</strong> — PDF document viewer (Apache-2.0 / MIT)
						</li>
						<li>
							<strong>PapaParse</strong> — CSV parser (MIT)
						</li>
						<li>
							<strong>ansi-to-html</strong> — ANSI terminal output rendering (MIT)
						</li>
						<li>
							<strong>Tauri</strong> — Desktop application runtime (Apache-2.0 / MIT)
						</li>
					</ul>
				</details>
			</div>
		</div>
	);
}

function VersionFooter() {
	const webAgentCore = usesWebAgentCore();
	const [updaterAllowed, setUpdaterAllowed] = useState(false);
	const [appVersion, setAppVersion] = useState("");
	const [updateStatus, setUpdateStatus] = useState<
		"idle" | "checking" | "upToDate" | "available" | "failed"
	>("idle");
	const [updateInfo, setUpdateInfo] = useState<UpdateInfo | null>(null);

	useEffect(() => {
		import("@tauri-apps/api/app")
			.then(({ getVersion }) => getVersion())
			.then(setAppVersion)
			.catch(() => {});
		if (!webAgentCore) {
			invoke<boolean>("naia_builtin_updater_allowed")
				.then((allowed) => setUpdaterAllowed(Boolean(allowed)))
				.catch(() => setUpdaterAllowed(false));
		}
	}, [webAgentCore]);

	const canUseBuiltinUpdater = !webAgentCore && updaterAllowed;

	const handleCheckUpdate = async () => {
		if (!canUseBuiltinUpdater) return;
		setUpdateStatus("checking");
		try {
			const info = await checkForUpdate();
			if (info) {
				setUpdateInfo(info);
				setUpdateStatus("available");
			} else {
				setUpdateStatus("upToDate");
			}
		} catch {
			setUpdateStatus("failed");
		}
	};

	const handleInstall = async () => {
		if (!canUseBuiltinUpdater || !updateInfo) return;
		try {
			await updateInfo.installFn();
		} catch {
			setUpdateStatus("failed");
		}
	};

	return (
		<div className="version-footer">
			<span className="version-footer-text">
				{t("update.version")} {appVersion || "—"}
			</span>
			{canUseBuiltinUpdater && updateStatus === "idle" && (
				<button
					type="button"
					className="version-footer-btn"
					data-usage-event="settings-tab.handle-check-update-115.click"
					onClick={handleCheckUpdate}
				>
					{t("update.checkNow")}
				</button>
			)}
			{canUseBuiltinUpdater && updateStatus === "checking" && (
				<span className="version-footer-status">{t("update.checking")}</span>
			)}
			{canUseBuiltinUpdater && updateStatus === "upToDate" && (
				<span className="version-footer-status">{t("update.upToDate")}</span>
			)}
			{canUseBuiltinUpdater && updateStatus === "available" && updateInfo && (
				<button
					type="button"
					className="version-footer-btn"
					data-usage-event="settings-tab.handle-install-116.click"
					onClick={handleInstall}
				>
					{t("update.now")} ({updateInfo.version})
				</button>
			)}
			{canUseBuiltinUpdater && updateStatus === "failed" && (
				<span className="version-footer-status">{t("update.failed")}</span>
			)}
		</div>
	);
}
