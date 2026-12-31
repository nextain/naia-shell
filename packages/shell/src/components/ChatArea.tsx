import { ActionArt } from "./ActionArt";
import {
	MULTIMODAL_ACCEPT_ATTR,
	MultimodalAttachmentBar,
	type PendingMultimodalAttachment,
	formatAttachmentSize,
} from "./MultimodalAttachmentBar";
import {
	extractClipboardImageFiles,
	preparePendingAttachmentsForTurn,
	safeRevokeObjectUrl,
	validateAndBuildPendingAttachments,
} from "../lib/multimodal-attachment-prep";
import { getMobileBridgeTransportPolicy } from "../lib/mobile/capacitor-runtime";
import { isKioskDemo } from "../lib/kiosk-demo/flag";
import { getAdkPath } from "../lib/adk-store";
import {
	KIOSK_IR_SLIDES_EVIDENCE_FILE,
	buildKioskSlideQuestionPrompt,
	buildKioskSlideReferencePrompt,
	getActiveKioskIrSlide,
	handleKioskSlidesChatTurn,
	isKioskSlideQuestionTurnActive,
	notifyKioskSlidesTurnSettled,
} from "../lib/kiosk-demo/slides";
import {
	consumeKioskGreeting,
	notifyKioskDemoUnavailable,
	recordKioskVisitActivity,
	requestKioskGreeting,
} from "../lib/kiosk-demo/entry";
import {
	KIOSK_DEMO_LLM_PROVIDER,
	KIOSK_DEMO_THINKING_LEVEL,
	applyKioskDemoMainModel,
	isKioskLocalAnswerEnabled,
	resolveShellAvatarSelection,
	setKioskLocalAnswerEnabled,
} from "../lib/config-seed";
import { KIOSK_DEMO_GREETING, KIOSK_DEMO_GREETING_EN } from "../lib/persona";
import { isWebAuthenticated, verifyKioskDemoWebAuth } from "../lib/web-runtime/web-auth";
import {
	clearTurnAttachments,
	getStartableAgentBridge,
	stageTurnAttachments,
} from "../lib/web-runtime/agent-bridge";
import { VIVARI_WORKSPACE_WRITE_TOOL } from "../lib/web-runtime/vivari-workspace-rpc";
import {
	APPROVAL_CODE_REGEX,
	LOCAL_BRIDGE_APPROVAL_SESSION_ID,
	getSharedChatCodeApprovalManager,
	isSessionAutoApprovalForbidden,
	shouldAutoApproveWebOpfsWrite,
} from "../lib/web-runtime/chat-code-approval";
import { classifyShellApprovalTier } from "../lib/web-runtime/approval-tier-policy";
import { getWebChatEngine } from "../lib/web-runtime/web-engine-select";
import { shouldAutoApproveWebAxWrite } from "../apps/ax-dashboard/ax-store";
import { ChatApprovalCard } from "./ChatApprovalCard";
import { ShellIcon, type ShellIconName } from "./ShellIcon";
import { startWebModel } from "../lib/web-runtime/model-start";
import { WEB_LLM_MODEL_ID, WEB_LLM_MODEL_PREF_KEY, getSafeLocalStorage, type WebLlmModelId } from "../lib/web-runtime/webllm-model";
import {
	checkWebGpu,
	readNavigatorGpu,
} from "../lib/web-runtime/webgpu-check";
import { openWebWorkspaceFile } from "../apps/workspace/WebWorkspace";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import {
	Suspense,
	lazy,
	memo,
	useCallback,
	useEffect,
	useMemo,
	useRef,
	useState,
	useSyncExternalStore,
} from "react";
import type { ReactNode } from "react";
import {
	type RecognitionResult,
	onError as sttOnError,
	onResult as sttOnResult,
	onStateChange as sttOnStateChange,
	startListening as sttStart,
	stopListening as sttStop,
} from "tauri-plugin-stt-api";
import {
	INSTALLED_APP_ASK_EVENT,
	INSTALLED_APP_ASK_ABORT_EVENT,
	INSTALLED_APP_RESPONSE_EVENT,
	INSTALLED_APP_SPEAK_EVENT,
	INSTALLED_APP_CANCEL_EVENT,
	INSTALLED_APP_SPEECH_RESULT_EVENT,
} from "../apps/generic-installed/installed-app-host-bridge";
import { AX_TOOL_NAMES } from "../apps/ax-dashboard/ax-tool-specs";
import { activeBridge, getBridgeForApp } from "../lib/active-bridge";
import { startWebChatEngineSync } from "../lib/web-runtime/web-chat-engine-choice";
import { WebModelStatusBar, useWebModelStatus } from "./WebModelStatusBar";
import { WebWorkspaceSetup, useWebAdkStatus } from "./WebWorkspaceSetup";
import {
	getWebModelStatus,
	isWebSendBlocked,
	setWebModelStatus,
} from "../lib/web-runtime/web-model-status";
import { getWebAdkStatus } from "../lib/web-runtime/web-adk-status";
import { installDefaultWebAdk } from "../lib/web-runtime/web-adk";
import { getWebFs, isLocalBridgeWebFsActive } from "../lib/web-runtime/web-fs";

import {
	formatAiInterferencePrompt,
	onAiInterferenceEvent,
} from "../lib/ai-interference";
import {
	DEFAULT_APP_BRIDGE_WAIT_MS,
	appRegistry,
	getActiveAppBridge,
	validateAppToolParameters,
	waitForActiveAppBridge,
} from "../lib/app-registry";
import {
	SKILL_OPEN_APP,
	executeOpenAppSkill,
} from "../lib/app-launcher-skill";
import { writeAppSandboxFile } from "../lib/app-sandbox";
import { type AudioPlayer, createAudioPlayer } from "../lib/audio-player";
import { getDefaultVoiceForAvatar } from "../lib/avatar-presets";
import { getCameraActions } from "../lib/avatar/camera-actions";
import {
	isNvaGestureTerminalTarget,
	nvaGestureActionIndexFromKeyboardEvent,
} from "../lib/avatar/nva-action-hotkeys";
import { NvaGestureRateLimiter } from "../lib/avatar/nva-gesture-rate-limiter";
import { GestureTriggerStream } from "../lib/avatar/nva-gesture-trigger";
import { ensureBgmSidecar } from "../lib/bgm-sidecar-url";
import {
	BGM_APP_ID,
	SKILL_YOUTUBE_BGM,
	classifyWebBgmIntent,
	executeBgmSkill,
	resolveBgmToolResultTrackTitle,
	shouldActivateRadioDj,
} from "../lib/bgm-skill";
import {
	executeBrowserHostSkill,
	isBrowserHostTool,
	liveBrowserHostDeps,
} from "../lib/browser-host-skill";
import {
	type SpeechActivityResume,
	cancelChat,
	configureSpeechProfile,
	controlSpeechActivity,
	directToolCall,
	fetchAgentSkills,
	isNewCore,
	sendAppSkills,
	sendAppSkillsClear,
	sendAppToolResult,
	sendApprovalResponse,
	sendChatMessage,
	setCurrentSpeechActivityId,
	yieldSpeechActivity,
} from "../lib/chat-service";
import {
	type StreamDeltaBatcher,
	createStreamDeltaBatcher,
} from "../lib/stream-delta-batcher";
import {
	extractCharcardGreeting,
	getWebCharcardContext,
} from "../lib/charcard-chat-start";
import { activeCharacterCard } from "../lib/character-greeting";
import {
	buildThemeScenePromptContext,
	resolveEffectivePersonaForConfig,
} from "../lib/character-theme";
import {
	type AppConfig,
	DEFAULT_NAIA_LOCAL_URL,
	DEFAULT_VLLM_HOST,
	DEFAULT_VOICE_REF_URL,
	LAB_GATEWAY_URL,
	addAllowedTool,
	getNaiaInstanceId,
	getNaiaKeySecure,
	isToolAllowed,
	loadConfig,
	loadConfigWithSecrets,
	localeToSttLanguage,
	resolveConfiguredGatewayUrl,
	resolveThinkingLevel,
	saveConfig,
} from "../lib/config";
import { getConversationHistory } from "../lib/conversation-store";
import {
	formatCreditsExact,
	isWebCloudCreditNoticeDismissed,
	markWebCloudCreditNoticeDismissed,
} from "../lib/credits";
import {
	formatApproxCredits,
	formatSavedVoiceCostSummary,
	formatUsageCost,
	formatUsageTotal,
} from "../lib/credits-usage";
import {
	paymentLinksHiddenNow,
	usePaymentLinksHidden,
} from "../lib/distribution";
import {
	ENVIRONMENT_APP_ID,
	environmentClearNeeded,
	environmentSession,
	noteEnvironmentClear,
	refreshEnvironment,
} from "../lib/environment-skill";
import { resetGatewaySession } from "../lib/gateway-sessions";
import { getLocale, t } from "../lib/i18n";
import { KOREAN_E2E_GREETING } from "../lib/locales/hardko-g1a-fixed-ko";
import {
	fetchLabBalancePayload,
	markNaiaKeyUnauthorized,
	onWebCreditRefresh,
	parseLabCredits,
	primeLabCredits,
	readCachedLabCredits,
	requestWebCreditRefresh,
} from "../lib/lab-balance";
import {
	getDefaultLlmModel,
	getLlmModel,
	getLlmProvider,
	isApiKeyOptional,
	isOmniModel,
} from "../lib/llm";
import { ThinkingStreamFilter } from "../lib/llm/thinking-stream-filter";
import { Logger } from "../lib/logger";
import { type MicStream, createMicStream } from "../lib/mic-stream";
import {
	LEGACY_APP_TOOL_KEEP_LIST,
	MODEL_FACING_TOOL_KEEP_LIST,
	filterModelFacingTools,
	isModelFacingToolAllowed,
	makeModelToolBoundary,
} from "../lib/model-facing-tools";
import {
	OllamaRuntimeAdmissionError,
	assertOllamaChatAdmitted,
	ollamaAdmissionMessageKey,
} from "../lib/ollama-chat-admission";
import {
	fetchOllamaModelCatalog,
	isManagedOllamaHost,
} from "../lib/ollama-runtime";
import {
	parseOllamaThinkingUnsupportedMessage,
	recordOllamaThinkingUnsupportedStatus,
} from "../lib/ollama-thinking-status";
import { buildSystemPrompt } from "../lib/persona";
import {
	RADIO_DJ_DEFAULT_SETTINGS,
	normalizeProactiveSpeechSettings,
	toSpeechProfileCommandInput,
} from "../lib/proactive-speech-settings";
import {
	isRadioDjLabObserverAttached,
	recordRadioDjLabEvent,
} from "../lib/radio-dj-lab-observer";
import {
	SLIDE_PRESENTER_CANCEL_EVENT,
	SLIDE_PRESENTER_SPEAK_EVENT,
	SLIDE_PRESENTER_SPEECH_RESULT_EVENT,
	type SlidePresenterSpeechRequest,
} from "../lib/slide-presenter-events";
import { effectiveMainRole } from "../lib/slots/model";
import {
	activateMicUnlessSpeechActivityOwnsVoice,
	canSpeakProactiveText,
	parseSpeechProfileCommand,
	resolveSpeechProfileSession,
	shouldAbortLiveConnectForSpeechActivity,
	shouldBlockDirectLiveForSpeechActivity,
	shouldQueueBeforeSpeechYield,
} from "../lib/speech-profile-commands";
import {
	createApiSttSession,
	createWebSpeechSttSession,
	webSpeechErrorMessageKey,
	webSpeechSttOptions,
	getSttProvider,
	isWebSpeechAvailable,
} from "../lib/stt";
import {
	isDesktopWebCore,
	isNarrowPortraitScreen,
	isWebMode,
	usesWebAgentCore,
} from "../lib/web-runtime/web-assets";
import { subscribeWebEvent } from "../lib/web-runtime/local-bridge-lifecycle";
import { openWebLoginPrompt } from "../lib/web-runtime/web-login-prompt";
import { estimateSttCost } from "../lib/tts/cost";
import { LocalVoiceScheduler } from "../lib/tts/local-voice-scheduler";
import {
	acceptPipelineOutputStage,
	decideVoiceTailRelease,
} from "../lib/tts/reveal-guard";
import {
	type PipelineVoiceConfig,
	type SentenceTtsOutcome,
	type SentenceTtsPipeline,
	type TtsSynthesisResult,
	createSentenceTtsPipeline,
} from "../lib/tts/sentence-pipeline";
import { ttsTextFilter } from "../lib/tts/text-filter";
import type {
	AgentResponseChunk,
	AuditEvent,
	AuditFilter,
	ChatMessage,
	CostEntry,
	ProviderId,
	ToolCall,
} from "../lib/types";
import { usage } from "../lib/usage-runtime";
import {
	extractInlineSceneTag,
	filterUserVisibleAssistantText,
} from "../lib/visible-chat-text";
import { makeCoreAudioPlayer } from "../lib/voice-core";
import { AudioQueue, unlockAudioContext } from "../lib/voice/audio-queue";
import {
	decideSttBargeIn,
	isLikelySelfEcho,
	isStopPhraseText,
	shouldPauseSttForTts,
	trackPartialBargeInCandidate,
	type PartialBargeInCandidate,
} from "../lib/voice/echo-gate";
import {
	type AppContextBridge,
	LIVE_PROVIDER_COST_HINTS,
	SPEECH_RMS_THRESHOLD,
	type VoiceCloseReason,
	type VoiceConnectionStatus,
	type VoiceSession,
	attachAppContextBridge,
	createVoiceSession,
	liveVoiceRequiresNaiaKey,
	resolveLiveProvider,
	rmsFromBase64Pcm,
} from "../lib/voice/index";
import { fetchLiveVoiceHourlyRate } from "../lib/voice/live-pricing";
import { getLocalRefAudioB64 } from "../lib/voice/ref-audio-api";
import { resolveEffectiveTtsProvider } from "../lib/tts/resolve-web-tts-provider";
import { SentenceChunker } from "../lib/voice/sentence-chunker";
import { extractExpression, mapServerEmotion } from "../lib/vrm/expression";
import { isNaiaAuthWireError, wireErrorMessage } from "../lib/wire-errors";
import { useAppStore } from "../stores/app";
import { useAvatarStore } from "../stores/avatar";
import { useCascadeAvatarStore } from "../stores/cascade-avatar";
import {
	getStoredLocalSessionId,
	toSendHistory,
	useChatStore,
} from "../stores/chat";
import { useLogsStore } from "../stores/logs";
import { useProgressStore } from "../stores/progress";
import { useSkillsStore } from "../stores/skills";
import type { AtMentionHandle, AtMentionResult } from "./AtMentionPopover";
import { NvaGestureActions } from "./NvaGestureActions";
import {
	formatStructuredAgentChunk,
	resolveKioskEvidenceFiles,
} from "./chat-presentation";
import {
	buildEnvironmentSegments,
	buildMemoryContext,
	nextVoiceSessionKey,
	playBase64Audio,
	shouldSuppressAxDashboardAutoSwitch,
} from "./chat-runtime-utils";
import {
	naiaLocalVoiceId,
	phaseToMode,
	resolveTtsVoiceId,
	voiceCloseMessage,
	voiceFailureMessage,
} from "./chat-voice-utils";

const AgentsTab = lazy(() =>
	import("./AgentsTab").then(({ AgentsTab }) => ({ default: AgentsTab })),
);
const AtMentionPopover = lazy(() =>
	import("./AtMentionPopover").then(({ AtMentionPopover }) => ({
		default: AtMentionPopover,
	})),
);
const CostDashboard = lazy(() =>
	import("./CostDashboard").then(({ CostDashboard }) => ({
		default: CostDashboard,
	})),
);
const DiagnosticsTab = lazy(() =>
	import("./DiagnosticsTab").then(({ DiagnosticsTab }) => ({
		default: DiagnosticsTab,
	})),
);
const HistoryTab = lazy(() =>
	import("./HistoryTab").then(({ HistoryTab }) => ({ default: HistoryTab })),
);
const SkillsTab = lazy(() =>
	import("./SkillsTab").then(({ SkillsTab }) => ({ default: SkillsTab })),
);
const WorkProgressArea = lazy(() =>
	import("./WorkProgressArea").then(({ WorkProgressArea }) => ({
		default: WorkProgressArea,
	})),
);

export interface WebSpeakingSttHooks {
	isSpeaking: boolean;
	pipelineActive: boolean;
	hasActiveSpeechActivity: boolean;
	bargeInEnabled?: boolean;
	clearCooldownTimer: () => void;
	pauseStt: () => void;
	scheduleResumeStt: (delayMs: number) => void;
}

/**
 * Default false (half-duplex echo-safe mode): pause STT while TTS is speaking
 * unless the user explicitly opted into full-duplex barge-in.
 */
export function resolveVoiceBargeInEnabled(
	config?: Partial<AppConfig> | null,
): boolean {
	return config?.voiceBargeInEnabled === true;
}

/**
 * 웹판·MAS 브라우저 TTS 발화 시작·종료 시에만 마이크(Web Speech STT)를 일시 정지·재개한다.
 * 일반 데스크톱(`!usesWebAgentCore()`)에서는 기준 동작(`4f06f040`)과 같게 아무 동작도 하지 않는다.
 */
export function syncWebSttOnSpeakingChange(hooks: WebSpeakingSttHooks): void {
	if (!usesWebAgentCore()) return;
	if (hooks.isSpeaking) {
		hooks.clearCooldownTimer();
		if (hooks.pipelineActive) {
			try {
				if (
					shouldPauseSttForTts(
						hooks.hasActiveSpeechActivity,
						hooks.bargeInEnabled,
					)
				) {
					hooks.pauseStt();
				}
			} catch {
				// 마이크 일시정지 실패는 2차 텍스트 필터가 방어
			}
		}
	} else if (hooks.pipelineActive) {
		hooks.scheduleResumeStt(800);
	}
}
const ChatMarkdown = lazy(() =>
	import("./ChatMarkdown").then(({ ChatMarkdown }) => ({
		default: ChatMarkdown,
	})),
);
const PermissionModal = lazy(() =>
	import("./PermissionModal").then(({ PermissionModal }) => ({
		default: PermissionModal,
	})),
);
const ToolActivity = lazy(() =>
	import("./ToolActivity").then(({ ToolActivity }) => ({
		default: ToolActivity,
	})),
);

const DeferredChatMarkdown = memo(function DeferredChatMarkdown({
	children,
	isStreaming = false,
}: {
	children: string;
	isStreaming?: boolean;
}) {
	return (
		<Suspense fallback={children as ReactNode}>
			<ChatMarkdown isStreaming={isStreaming}>{children}</ChatMarkdown>
		</Suspense>
	);
});

function safeUnlockAudioContext(): void {
	try {
		if (typeof unlockAudioContext === "function") {
			unlockAudioContext();
		}
	} catch {
		// Partial test mocks of audio-queue may omit unlockAudioContext.
	}
}

const NEAR_BOTTOM_THRESHOLD_PX = 80;

interface ChatMessageItemProps {
	msg: ChatMessage;
	isKiosk: boolean;
	showCostBadge: boolean;
	onRetry: (retryText: string) => void;
	onOpenKioskEvidence: (evidencePath: string) => void;
}

const ChatMessageItem = memo(function ChatMessageItem({
	msg,
	isKiosk,
	showCostBadge,
	onRetry,
	onOpenKioskEvidence,
}: ChatMessageItemProps) {
	const evidenceFiles =
		isKiosk && msg.role === "assistant" && !msg.failure
			? resolveKioskEvidenceFiles(msg)
			: [];
	const renderedAssistantText = useMemo(() => {
		if (msg.role !== "assistant" || msg.failure) return "";
		return extractExpression(
			msg.cost?.provider === "nextain" &&
				(msg.cost.model === "naia-omni" || msg.cost.model === "azure-realtime")
				? formatSavedVoiceCostSummary(msg.content, msg.cost.cost)
				: msg.content,
		).cleanText;
	}, [msg.content, msg.cost, msg.failure, msg.role]);

	return (
		<div className={`chat-message ${msg.role}`}>
			{msg.appName && <small>{msg.appName}</small>}
			{msg.thinking && (
				<details className="thinking-inline">
					<summary className="thinking-inline-summary">
						<span className="thinking-inline-label">
							<ShellIcon name="spark" size={14} /> {t("chat.thinking") || "Thinking..."}
						</span>
						<span className="thinking-inline-preview">
							{msg.thinking.trim()}
						</span>
					</summary>
					<div className="thinking-inline-content">{msg.thinking}</div>
				</details>
			)}
			<ToolCallsGroup toolCalls={msg.toolCalls} />
			{msg.failure ? (
				<ChatErrorNotice
					detail={msg.failure.detail}
					authRequired={msg.failure.authRequired}
					onLogin={() =>
						openWebLoginPrompt("cloud-llm", { reauthenticate: true })
					}
					onRetry={() => {
						const retryText = msg.failure?.retryText ?? "";
						if (retryText) onRetry(retryText);
					}}
				/>
			) : (
				<div className="message-content">
					{msg.role === "assistant" ? (
						// #571 — 음성 상태와 무관하게 본문을 그대로 그린다.
						<DeferredChatMarkdown>{renderedAssistantText}</DeferredChatMarkdown>
					) : (
						<>
							{msg.content}
							{msg.attachments && msg.attachments.length > 0 && (
								<div
									className="chat-message-attachments"
									data-testid="chat-message-attachments"
								>
									{msg.attachments.map((att) => (
										<span
											key={att.id}
											className="chat-message-attachment-badge"
											data-attachment-kind={att.kind}
											title={`${att.name} (${formatAttachmentSize(att.size)})`}
										>
											<span className="chat-message-attachment-badge__kind">
												{att.kind === "image"
													? t("multimodalAttachment.kindImage")
													: att.kind === "video"
														? t("multimodalAttachment.kindVideo")
														: att.kind === "audio"
															? t("multimodalAttachment.kindAudio")
															: t("multimodalAttachment.kindFile")}
											</span>
											<span className="chat-message-attachment-badge__name">
												{att.name}
											</span>
										</span>
									))}
								</div>
							)}
						</>
					)}
				</div>
			)}
			{msg.role === "assistant" &&
				(msg.localAnswer || msg.cost?.provider === "webllm") && (
					<span
						className="kiosk-local-answer-badge"
						data-testid="kiosk-local-answer-badge"
					>
						{t("hardkoG1a.chat.localReply")}
					</span>
				)}
			{evidenceFiles.length > 0 && (
				<div className="chat-kiosk-evidence" data-testid="chat-kiosk-evidence">
					<span className="chat-kiosk-evidence__label">
						{t("hardkoG1a.chat.evidence")}
					</span>
					{evidenceFiles.map((evidencePath) => (
						<button
							key={evidencePath}
							type="button"
							className="chat-kiosk-evidence__chip"
							data-evidence-path={evidencePath}
							onClick={() => onOpenKioskEvidence(evidencePath)}
						>
							{evidencePath}
						</button>
					))}
				</div>
			)}
			{msg.cost && showCostBadge && (
				<span className="cost-badge">
					{formatUsageCost(msg.cost.cost, msg.cost.provider)} ·{" "}
					{msg.cost.inputTokens + msg.cost.outputTokens} {t("chat.tokens")}
				</span>
			)}
		</div>
	);
});

export function isHtmlGenerationActive(
	toolCalls: Pick<ToolCall, "toolName" | "args" | "status">[] | undefined,
	streamingContent: string,
): boolean {
	if (toolCalls) {
		for (const tc of toolCalls) {
			if (tc.status !== "running") continue;
			const name = tc.toolName.trim().toLowerCase();
			const rawPath =
				typeof tc.args?.path === "string"
					? tc.args.path.toLowerCase()
					: typeof tc.args?.file === "string"
						? tc.args.file.toLowerCase()
						: "";
			const isWriteTool =
				name === "write" ||
				name === "vivari_workspace_write" ||
				name === "skill_ax_doc_write";
			if (
				isWriteTool &&
				(rawPath.endsWith(".html") ||
					rawPath.endsWith(".htm") ||
					rawPath.includes("/vibe/") ||
					rawPath.startsWith("vibe/"))
			) {
				return true;
			}
		}
	}
	const lower = streamingContent.toLowerCase();
	return lower.includes("<!doctype html") || lower.includes("<html");
}

export const StreamingAssistantMessage = memo(function StreamingAssistantMessage({
	onContentChange,
}: {
	onContentChange?: () => void;
}) {
	const isStreaming = useChatStore((s) => s.isStreaming);
	const streamingContent = useChatStore((s) => s.streamingContent);
	const streamingThinking = useChatStore((s) => s.streamingThinking);
	const streamingToolCalls = useChatStore((s) => s.streamingToolCalls);

	useEffect(() => {
		if (
			isStreaming &&
			(streamingContent || streamingThinking || streamingToolCalls.length > 0)
		) {
			onContentChange?.();
		}
	}, [
		isStreaming,
		streamingContent,
		streamingThinking,
		streamingToolCalls.length,
		onContentChange,
	]);

	if (
		!isStreaming ||
		(!streamingContent &&
			!streamingThinking &&
			streamingToolCalls.length === 0)
	) {
		return null;
	}

	return (
		<div className="chat-message assistant streaming">
			{streamingThinking && (
				<details className="thinking-inline">
					<summary className="thinking-inline-summary">
						<span className="thinking-inline-label">
							<ShellIcon name="spark" size={14} /> {t("chat.thinking") || "Thinking..."}
						</span>
						<span className="thinking-inline-preview thinking-inline-preview-live">
							<span>{streamingThinking.trim()}</span>
						</span>
					</summary>
					<div className="thinking-inline-content">{streamingThinking}</div>
				</details>
			)}
			<ToolCallsGroup toolCalls={streamingToolCalls} />
			{isHtmlGenerationActive(streamingToolCalls, streamingContent) && (
				<div
					className="chat-html-generation-status"
					data-testid="html-generation-status"
					role="status"
					aria-live="polite"
				>
					HTML 페이지를 만들고 있습니다 (보통 30초~1분 정도 걸립니다)...
				</div>
			)}
			{streamingContent ? (
				<div className="message-content">
					{/* #571 — 스트리밍 본문도 TTS 큐를 기다리지 않는다. */}
					<DeferredChatMarkdown isStreaming>
						{extractExpression(streamingContent).cleanText}
					</DeferredChatMarkdown>
					<span className="cursor-blink">▌</span>
				</div>
			) : null}
		</div>
	);
});

export function formatChatLiveProgressLabel(
	tool: Pick<ToolCall, "toolName" | "args"> | null,
	locale: string = getLocale(),
): string {
	const isEn = locale.toLowerCase().startsWith("en");
	if (!tool) {
		return isEn ? "Thinking…" : "생각 중…";
	}
	const name = tool.toolName.trim().toLowerCase();
	const pathArg =
		typeof tool.args?.path === "string"
			? tool.args.path.toLowerCase()
			: typeof tool.args?.file === "string"
				? tool.args.file.toLowerCase()
				: "";

	if (
		name === "read" ||
		name === "read_file" ||
		name === "list" ||
		name === "list_dir" ||
		name === "skill_read" ||
		name === "skill_list" ||
		name === "skill_ax_doc_read" ||
		name === "skill_ax_doc_list" ||
		name === "skill_ax_hwp_read" ||
		name === "skill_ax_xlsx_read" ||
		name === "skill_ax_pptx_read"
	) {
		return isEn ? "Reading files…" : "파일 읽는 중…";
	}
	if (
		(name === "write" || name === "vivari_workspace_write") &&
		(pathArg.endsWith(".html") ||
			pathArg.endsWith(".htm") ||
			pathArg.includes("/vibe/") ||
			pathArg.startsWith("vibe/"))
	) {
		return isEn ? "Building HTML web app…" : "HTML 웹앱 작성 중…";
	}
	if (name === "skill_ax_doc_rename") {
		return isEn ? "Renaming file…" : "파일 이름 변경 중…";
	}
	if (
		name === "write" ||
		name === "vivari_workspace_write" ||
		name === "skill_ax_doc_write" ||
		name === "skill_ax_doc_note_add" ||
		name === "skill_ax_hwpx_fill" ||
		name === "skill_ax_xlsx_write" ||
		name === "skill_ax_pptx_write"
	) {
		return isEn ? "Writing document…" : "문서 작성 중…";
	}
	if (name === "skill_ax_schedule_upsert") {
		return isEn ? "Scheduling event…" : "일정 등록 중…";
	}
	if (name.startsWith("skill_ax_schedule_")) {
		return isEn ? "Checking schedule…" : "일정 확인 중…";
	}
	if (name === "web_search") {
		return isEn ? "Searching web…" : "웹 검색 중…";
	}
	if (
		name === "code_exec" ||
		name === "exec" ||
		name === "skill_workspace_terminal_exec"
	) {
		return isEn ? "Running code…" : "코드 실행 중…";
	}
	if (
		name.startsWith("memory_") ||
		name.startsWith("kb_") ||
		name.startsWith("skill_memory_") ||
		name.startsWith("skill_knowledge_")
	) {
		return isEn ? "Searching memory…" : "기억 검색 중…";
	}
	if (
		name.startsWith("app_") ||
		name === "app_tool" ||
		name.startsWith("skill_appstore_") ||
		name.startsWith("skill_browser_") ||
		name.startsWith("skill_slides_") ||
		name === "skill_youtube_bgm" ||
		name.startsWith("skill_")
	) {
		return isEn ? "Running app…" : "앱 실행 중…";
	}
	return isEn ? `Running ${tool.toolName}…` : `도구 실행 중… (${tool.toolName})`;
}

function DeferredToolActivity({ tool }: { tool: ToolCall }) {
	return (
		<Suspense fallback={null}>
			<ToolActivity tool={tool} />
		</Suspense>
	);
}

function ToolCallsGroup({ toolCalls }: { toolCalls: ToolCall[] | undefined }) {
	if (!toolCalls || toolCalls.length === 0) return null;
	const running = toolCalls.filter((tc) => tc.status === "running");
	const errors = toolCalls.filter((tc) => tc.status === "error");
	const isEn = getLocale().toLowerCase().startsWith("en");

	let summaryText: string;
	if (running.length > 0) {
		const currentTool = running[running.length - 1].toolName;
		summaryText = isEn
			? `Running tools (${running.length}/${toolCalls.length}) · ${currentTool}`
			: `도구 실행 중 (${running.length}/${toolCalls.length}) · ${currentTool}`;
	} else if (errors.length > 0) {
		summaryText = isEn
			? `${toolCalls.length} tool call${toolCalls.length === 1 ? "" : "s"} (${errors.length} error${errors.length === 1 ? "" : "s"})`
			: `도구 ${toolCalls.length}개 사용 (오류 ${errors.length}건)`;
	} else {
		summaryText = isEn
			? `${toolCalls.length} tool call${toolCalls.length === 1 ? "" : "s"}`
			: `도구 ${toolCalls.length}개 사용`;
	}

	return (
		<details className="tool-calls-group" data-testid="chat-tool-calls-group">
			<summary className="tool-calls-group__summary">
				<span className="tool-calls-group__label">{summaryText}</span>
			</summary>
			<div className="tool-calls-group__list">
				{toolCalls.map((tc) => (
					<DeferredToolActivity key={tc.toolCallId} tool={tc} />
				))}
			</div>
		</details>
	);
}

type TabId =
	| "chat"
	| "progress"
	| "skills"
	| "agents"
	| "diagnostics"
	| "settings"
	| "history";

const TAB_ICONS: Record<"chat" | "history", ShellIconName> = {
	chat: "chat",
	history: "history",
};

// #428: the chunker's minimum-length split decision must measure what will be
// spoken, not the raw text — otherwise "[HAPPY] 아!" (11 chars) passes the
// minimum and a 2-char interjection reaches VoxCPM2 as its own first chunk.
const ttsChunkerOptions = {
	speakableLength: (sentence: string) => ttsTextFilter.filter(sentence).length,
};

// Built-in skills are always available in UI (non-toggle). The legacy Store
// blackjack tool stays here because old agent configs treat it as a built-in;
// its execution authorization still requires the active signed app owner.
/** Longest the first greeting's sound waits for the wave clip (3.9s) to end. */
const KIOSK_GREETING_WAVE_LIMIT_MS = 5000;

const BUILTIN_SKILLS = new Set<string>([
	...MODEL_FACING_TOOL_KEEP_LIST,
	...LEGACY_APP_TOOL_KEEP_LIST,
]);

function sanitizeDisabledSkills(disabled?: string[]): string[] | undefined {
	if (!disabled || disabled.length === 0) return undefined;
	const filtered = disabled.filter((name) => !BUILTIN_SKILLS.has(name));
	return filtered.length > 0 ? filtered : undefined;
}

function unavailableModelToolMessage(toolName: string): string {
	const inactiveSignedOwner = appRegistry
		.list()
		.some(
			(app) =>
				app.source === "installed" &&
				app.storeSignatureVerified === true &&
				app.id !== useAppStore.getState().activeApp &&
				app.tools?.some((tool) => tool.name === toolName),
		);
	return `Tool is not available: ${toolName}${inactiveSignedOwner ? ". Open the app first." : ""}`;
}

function generateRequestId(): string {
	return `req-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
}

export const modelToolBoundary = makeModelToolBoundary({
	fetchTools: () => fetchAgentSkills({ includeDisallowed: true }),
	warn: (m, c) => Logger.warn("ChatArea", m, c),
});

/** 로컬 음성(naia-local-voice) 음색 id — 사용자 음성 참조(voiceRefUrl, RefAudioSection
 *  프리셋)의 **파일명**이 façade `/ref/voices` 팔레트 id 와 일치하므로 basename 을 그대로
 *  전달한다. (2026-07-15 루크 실증: 하드코딩 "default" 가 프리셋 선택을 façade 에 전달하지
 *  않아 음색이 팔레트 기본으로 고정되던 버그 — 남성 음색을 골라도 여성으로 나옴.)
 *  비팔레트 형식(녹음/업로드 data·로컬경로)은 façade 가 400 fail-closed 라 기본 음색 폴백. */
/**
 * 답을 만들지 못한 턴 (#572).
 *
 * 현장 관측(win-rtx4060): 메모 저장을 시키면 답변 자리에 `[오류] provider error:
 * invalid tool_call index` 가 그대로 찍혔다. 사용자는 무슨 일이 났는지도, 무엇을
 * 할 수 있는지도 알 수 없었다. `provider returned reasoning without a final
 * answer` 도 같은 자리에 같은 방식으로 올라왔다.
 *
 * 그래서 이 자리는 세 가지를 함께 준다 — 사용자 말로 된 한 줄, **다시 시도**,
 * 그리고 접힌 원문. `role="alert"` 은 장식이 아니다: 복구 표지 게이트
 * (`scripts/check-recovery-affordance.mjs`)가 실패 알림을 그 역할로 찾고, 그
 * 알림의 하위 트리 안에서만 조작을 센다. 재시도 버튼을 지우면 그 게이트가 이
 * 자리를 "빠져나갈 길이 없는 화면" 으로 붉힌다 — 그것이 이 버튼의 보증이다.
 */
function ChatErrorNotice({
	detail,
	onRetry,
	authRequired,
	onLogin,
}: {
	/** 원문 오류. 접힌 영역에만 둔다. */
	detail: string;
	/** 같은 입력을 다시 보낸다. */
	onRetry: () => void;
	/** 로그인 만료·미인증 오류인 경우 원문 오류 대신 로그인 안내와 로그인 버튼을 보여준다. */
	authRequired?: boolean;
	/** 로그인 유도 동작. */
	onLogin?: () => void;
}) {
	if (authRequired) {
		return (
			<div
				className="chat-error-notice chat-error-notice--auth"
				role="alert"
				data-testid="chat-auth-error-notice"
			>
				<p className="chat-error-notice__lead">
					{t("loginPrompt.reasonCloudLlm")}
				</p>
				<button
					type="button"
					className="chat-error-notice__retry chat-error-notice__login"
					data-testid="chat-auth-error-login-cta"
					data-usage-event="chat-area.on-auth-login.click"
					onClick={
						onLogin ??
						(() => openWebLoginPrompt("cloud-llm", { reauthenticate: true }))
					}
				>
					{t("loginPrompt.loginCta")}
				</button>
			</div>
		);
	}
	return (
		<div className="chat-error-notice" role="alert">
			<p className="chat-error-notice__lead">{t("chat.answerFailed.lead")}</p>
			<button
				type="button"
				className="chat-error-notice__retry"
				data-usage-event="chat-area.on-retry-1.click"
				onClick={onRetry}
			>
				{t("chat.answerFailed.retry")}
			</button>
			<details className="chat-error-notice__details">
				<summary>{t("chat.answerFailed.detailsLabel")}</summary>
				<pre className="chat-error-notice__detail-text">{detail}</pre>
			</details>
		</div>
	);
}

/**
 * Visual variant of the chat surface. The component is a SINGLE instance so
 * mode changes preserve the live voice/STT/TTS session:
 *   - "floating": compact lower-left dock below the avatar (default)
 *   - "rail":     full-height left rail when the user selects that preference
 */
export type ChatVariant = "rail" | "floating";

/** 슬라이드 낭독문 분할 (VITE_NAIA_SLIDES_TTS_CHUNK: word | phrase | sentence). */
function splitSlideNarration(text: string): string[] {
	const mode =
		(import.meta.env.VITE_NAIA_SLIDES_TTS_CHUNK as string | undefined) ??
		"sentence";
	const clean = text.replace(/\s+/g, " ").trim();
	if (!clean) return [];
	let parts: string[];
	if (mode === "word") parts = clean.split(" ");
	else if (mode === "phrase") parts = clean.split(/(?<=[,.!?…])\s+/);
	else parts = clean.split(/(?<=[.!?…])\s+/);
	return parts.map((p) => p.trim()).filter(Boolean);
}

export async function loadOrCreateSession(): Promise<void> {
	const store = useChatStore.getState();
	store.setSessionId("agent:main:main");

	const storedKey = getStoredLocalSessionId() || store.localSessionId;
	if (!storedKey) return;
	store.setLocalSessionId(storedKey);

	try {
		const history = await getConversationHistory(storedKey);
		const currentStore = useChatStore.getState();
		if (currentStore.localSessionId !== storedKey) return;
		currentStore.setSessionId("agent:main:main");
		if (history.length > 0) {
			const onlyKioskGreeting =
				isKioskDemo() &&
				currentStore.messages.length === 1 &&
				currentStore.messages[0]?.role === "assistant" &&
				[KIOSK_DEMO_GREETING, KIOSK_DEMO_GREETING_EN].includes(currentStore.messages[0]?.content ?? "");
			if (currentStore.messages.length === 0 || onlyKioskGreeting) {
				const restored =
					onlyKioskGreeting &&
					![KIOSK_DEMO_GREETING, KIOSK_DEMO_GREETING_EN].includes(history[0]?.content ?? "") &&
					currentStore.messages[0]
						? [currentStore.messages[0], ...history]
						: history;
				currentStore.setMessages(restored);
				Logger.info("ChatArea", "Restored local conversation transcript", {
					sessionId: storedKey,
					messageCount: restored.length,
				});
			}
		} else {
			Logger.info("ChatArea", "No transcript found for local session", {
				sessionId: storedKey,
			});
		}
	} catch (err) {
		Logger.warn("ChatArea", "Failed to restore conversation transcript", {
			sessionId: storedKey,
			error: String(err),
		});
	}
}

function getWebVrmLipSyncSink() {
	if (
		!usesWebAgentCore() ||
		resolveShellAvatarSelection(loadConfig()).avatarProvider !== "vrm"
	) {
		return null;
	}
	return useAvatarStore.getState().setLipSyncSource;
}

function subscribeWebChatConfig(onChange: () => void) {
	if (isKioskDemo()) return () => {};
	window.addEventListener("naia-config-changed", onChange);
	window.addEventListener("naia-web-auth-changed", onChange);
	window.addEventListener("naia-web-chat-engine-changed", onChange);
	return () => {
		window.removeEventListener("naia-config-changed", onChange);
		window.removeEventListener("naia-web-auth-changed", onChange);
		window.removeEventListener("naia-web-chat-engine-changed", onChange);
	};
}

function getWebChatProvider() {
	if (!usesWebAgentCore()) return undefined;
	const config = loadConfig();
	return config ? effectiveMainRole(config).provider : undefined;
}

function getWebChatAuthenticated() {
	if (!usesWebAgentCore()) return false;
	return isWebAuthenticated();
}

function needsWebCloudRecovery(provider = getWebChatProvider()) {
	if (getWebChatEngine() === "local-bridge") return false;
	// Browsers without the GPU API start with the cloud provider already selected.
	return isWebMode() && provider === "nextain" && !isKioskDemo() && !readNavigatorGpu() &&
		(!isWebAuthenticated() || loadConfig()?.webAutoDefaultModel === true);
}

function isWebChatSendBlocked() {
	if (!usesWebAgentCore()) return false;
	if (!isKioskDemo() && getWebChatEngine() === "local-bridge") return false;
	const provider = getWebChatProvider();
	if (isDesktopWebCore()) {
		return provider === "webllm" && getWebModelStatus().phase !== "ready";
	}
	return needsWebCloudRecovery(provider) ||
		isWebSendBlocked(getWebModelStatus(), getWebAdkStatus(), provider);
}

export function ChatArea({
	variant = "floating",
	headerControls,
}: { variant?: ChatVariant; headerControls?: ReactNode } = {}) {
	const webModelStatus = useWebModelStatus();
	const webAdkStatus = useWebAdkStatus();
	const webChatEngine = useSyncExternalStore(
		subscribeWebChatConfig,
		getWebChatEngine,
		() => "direct",
	);
	const isLocalBridgeEngine = webChatEngine === "local-bridge" && !isKioskDemo();
	const webProvider = useSyncExternalStore(subscribeWebChatConfig, getWebChatProvider);
	const webAuthenticated = useSyncExternalStore(
		subscribeWebChatConfig,
		getWebChatAuthenticated,
		() => false,
	);
	const webCloudRecoveryRaw = useSyncExternalStore(subscribeWebChatConfig, needsWebCloudRecovery);
	const webCloudRecovery = !isLocalBridgeEngine && webCloudRecoveryRaw;
	const webWorkspacePending =
		!isLocalBridgeEngine && isWebMode() && webAdkStatus.phase !== "ready";
	const canStartLocalModel =
		!isKioskDemo() && webProvider === "webllm" && !webWorkspacePending;
	const webLocalModelError =
		!isLocalBridgeEngine &&
		usesWebAgentCore() &&
		!isKioskDemo() &&
		webProvider === "webllm" &&
		webModelStatus.phase === "error";
	const webChatBlocked = webLocalModelError || webCloudRecovery;
	const webSendBlocked =
		!isLocalBridgeEngine &&
		usesWebAgentCore() &&
		(webChatBlocked ||
			(isDesktopWebCore()
				? webProvider === "webllm" && webModelStatus.phase !== "ready"
				: isWebSendBlocked(webModelStatus, webAdkStatus, webProvider)));
	const [input, setInput] = useState("");
	const autoInstallWebAdkStartedRef = useRef(false);
	useEffect(() => {
		if (
			autoInstallWebAdkStartedRef.current ||
			!isWebMode() ||
			isKioskDemo() ||
			isLocalBridgeWebFsActive() ||
			!webAuthenticated ||
			webAdkStatus.phase !== "needs-setup"
		) {
			return;
		}
		autoInstallWebAdkStartedRef.current = true;
		void installDefaultWebAdk({ fs: getWebFs() });
	}, [webAuthenticated, webAdkStatus.phase]);
	const localRetryRevision = useRef(0);
	useEffect(() => {
		const invalidate = () => { localRetryRevision.current += 1; };
		window.addEventListener("naia-config-changed", invalidate);
		window.addEventListener("naia-web-auth-changed", invalidate);
		return () => {
			invalidate();
			window.removeEventListener("naia-config-changed", invalidate);
			window.removeEventListener("naia-web-auth-changed", invalidate);
		};
	}, []);

	useEffect(() => {
		if (
			isKioskDemo() ||
			(!usesWebAgentCore() && webChatEngine !== "local-bridge")
		) {
			return;
		}
		return startWebChatEngineSync();
	}, [webChatEngine]);

	function startLocalModel(selectedModel?: WebLlmModelId) {
		const revision = ++localRetryRevision.current;
		const path = getAdkPath();
		const session = useChatStore.getState().localSessionId;
		const previousStatus = getWebModelStatus();
		const model = selectedModel ?? previousStatus.model;
		const switchingReadyModel =
			selectedModel !== undefined && previousStatus.phase === "ready";
		const bridge = getStartableAgentBridge();
		if (selectedModel) {
			try {
				localStorage.setItem(WEB_LLM_MODEL_PREF_KEY, selectedModel);
			} catch {
				// The current selection still works when storage is unavailable.
			}
		}
		const isCurrent = () => revision === localRetryRevision.current &&
			getWebChatProvider() === "webllm" && getAdkPath() === path &&
			useChatStore.getState().localSessionId === session &&
			(!selectedModel || getWebModelStatus().model === model);
		const pending = startWebModel({
			gpu: readNavigatorGpu(),
			storage: getSafeLocalStorage(),
			engineKind: import.meta.env.VITE_NAIA_WEB_LLM,
			buildModel: import.meta.env.VITE_NAIA_WEB_LLM_MODEL,
			preferredModel: model,
			isCurrent,
			bridge: {
				start: ({ model: next, profile, contextWindow }) => {
					const opts = {
						...(profile !== undefined ? { profile } : {}),
						...(contextWindow !== undefined ? { contextWindow } : {}),
					};
					if (next && !switchingReadyModel)
						bridge.restart({ model: next, ...opts });
					else bridge.start({ model: next, ...opts });
				},
			},
		});
		const checkingStatus = getWebModelStatus();
		void pending.then(() => {
			if (!isCurrent() && checkingStatus.phase === "checking" && getWebModelStatus() === checkingStatus) {
				setWebModelStatus(previousStatus);
			}
		});
	}
	const [greetingPreparing, setGreetingPreparing] = useState(false);
	type OutputStage = "thinking" | "tts" | "render" | null;
	const [outputStage, setOutputStage] = useState<OutputStage>(null);
	// True while the local voice ENGINE is still booting (synthesize retries
	// with reason engine-starting). The output-stage chip then says
	// "음성 모델 준비 중…" instead of "생각 중…"/"음성 처리 중…" — the wait is the
	// voice model, not the LLM (user report 2026-08-18).
	const [voiceModelPreparing, setVoiceModelPreparing] = useState(false);
	// #520 — 정체 가드(#511)가 타이머 콜백에서 읽어야 하므로 ref 로도 들고 있는다.
	// state 는 렌더 시점 값이라 setTimeout 안에서는 낡은 값을 본다.
	const voiceModelPreparingRef = useRef(false);
	useEffect(() => {
		const onPreparing = (e: Event) => {
			const preparing = !!(e as CustomEvent<boolean>).detail;
			voiceModelPreparingRef.current = preparing;
			setVoiceModelPreparing(preparing);
		};
		window.addEventListener("naia:voice-model-preparing", onPreparing);
		return () =>
			window.removeEventListener("naia:voice-model-preparing", onPreparing);
	}, []);
	useEffect(() => {
		if (loadConfig()?.enableTools === true) {
			modelToolBoundary.prefetch();
		}
	}, []);
	// #571 — 답 텍스트는 음성과 무관하게 도착하는 대로 그린다.
	//
	// 예전에는 이 자리에 화면 마스크(ttsVisibleContent·ttsMaskedMessageId)와, 그
	// 마스크가 영영 안 풀리는 것을 막으려고 덧댄 타이머 둘(#511 정체 공개, #520
	// 마스크 해제)이 있었다. 그런데 워밍업 홀드가 열려 있는 동안 두 타이머는 모두
	// 스스로를 다시 걸었다(lib/tts/reveal-guard 의 wait/rearm). 음성이 느린 기계에서
	// 홀드는 쉽게 1분을 넘고, 그동안 본문은 인질이 됐다 — win-rtx4060 실기에서
	// 비용 배지는 즉시 찍히는데 답은 없고 스피너만 돌았다(#571).
	//
	// 이제 남는 것은 음성 진행 상태뿐이다: 아직 말해지지 않은 문장이 몇 개인가.
	// 텍스트는 store 의 값을 그대로 그린다.
	const ttsTextSyncRef = useRef({
		generation: 0,
		active: false,
		pending: 0,
		llmFinished: false,
		canonical: "",
	});
	const ttsVoiceTailTimerRef = useRef<ReturnType<typeof setTimeout> | null>(
		null,
	);
	const cascadeTtsJobsRef = useRef(0);
	// UC-compaction: agent 가 예산 압박으로 이전 대화를 요약했을 때 표시할 알림(흡수된 메시지 수). null=숨김.
	const [compactionNotice, setCompactionNotice] = useState<number | null>(null);
	const [activeTab, setActiveTab] = useState<TabId>("chat");
	const charcardContext = useAppStore(getWebCharcardContext);
	const [cloudCreditNoticeDismissed, setCloudCreditNoticeDismissed] = useState(
		() => isWebCloudCreditNoticeDismissed(),
	);
	const [webCreditBalance, setWebCreditBalance] = useState<number | null>(
		() => readCachedLabCredits(Number.MAX_SAFE_INTEGER)?.value ?? null,
	);
	const [, setWebConfigRevision] = useState(0);
	useEffect(() => {
		if (!isWebMode() || isKioskDemo()) return;
		let cancelled = false;
		const syncWebBillingState = async () => {
			if (cancelled) return;
			setWebConfigRevision((v) => v + 1);
			setCloudCreditNoticeDismissed(isWebCloudCreditNoticeDismissed());
			const cached = readCachedLabCredits(60_000);
			if (cached) {
				setWebCreditBalance(cached.value);
				return;
			}
			const cfg = loadConfig();
			const mainProvider =
				(cfg ? effectiveMainRole(cfg).provider : undefined) ?? cfg?.provider;
			if (mainProvider !== "nextain") return;
			let key: string | null | undefined;
			try {
				key = await getNaiaKeySecure();
			} catch {
				key = null;
			}
			if (cancelled || !key) return;
			try {
				const parsed = parseLabCredits(
					await fetchLabBalancePayload(LAB_GATEWAY_URL, key),
				);
				if (!cancelled && parsed !== null) {
					primeLabCredits(parsed);
					setWebCreditBalance(parsed);
				}
			} catch {
				// Keep fallback notice without balance when balance endpoint fails.
			}
		};
		void syncWebBillingState();
		const onConfigOrAuth = () => {
			void syncWebBillingState();
		};
		window.addEventListener("naia-config-changed", onConfigOrAuth);
		window.addEventListener("naia-web-auth-changed", onConfigOrAuth);
		const offRefresh = onWebCreditRefresh(() => {
			const latest = readCachedLabCredits(Number.MAX_SAFE_INTEGER);
			if (latest) {
				setWebCreditBalance(latest.value);
			} else {
				void syncWebBillingState();
			}
		});
		return () => {
			cancelled = true;
			window.removeEventListener("naia-config-changed", onConfigOrAuth);
			window.removeEventListener("naia-web-auth-changed", onConfigOrAuth);
			offRefresh();
		};
	}, []);
	// Discord configured = at least one Discord webhook / bot token is set
	const [showCostDashboard, setShowCostDashboard] = useState(false);
	const [showNoAuthModal, setShowNoAuthModal] = useState(false);
	// Single source of truth for voice UI state (naia-omni RunPod on-demand +
	// every other provider). Drives the status banner (cold-start / sold-out /
	// credit failures) and the voice button — `voiceMode` is derived, not stored,
	// so the two can never disagree. `lastVoiceStatusRef` mirrors it for the
	// connect() catch (state is stale inside that closure).
	const [voiceStatus, setVoiceStatus] = useState<VoiceConnectionStatus>({
		phase: "idle",
	});
	const voiceMode = phaseToMode(voiceStatus);
	const micPermissionBlocked =
		voiceStatus.phase === "error" &&
		voiceStatus.reason === "microphone-permission";
	const lastVoiceStatusRef = useRef<VoiceConnectionStatus>({ phase: "idle" });
	const voiceCancelledRef = useRef(false);
	const messagesContainerRef = useRef<HTMLDivElement>(null);
	const messagesEndRef = useRef<HTMLDivElement>(null);
	const prevMessageCountRef = useRef(0);
	const inputRef = useRef<HTMLTextAreaElement>(null);
	const sessionLoaded = useRef(false);
	const currentRequestId = useRef<string | null>(null);
	const installedAppRequestRef = useRef<{ appId: string; requestId: string } | null>(null);
	const installedAppTurnRef = useRef(false);
	const installedAppSendRef = useRef<((prompt: string) => Promise<void>) | null>(null);
	const installedAppVoiceBlockedRef = useRef(false);
	const installedAppConfig = loadConfig();
	const installedAppMainRole = installedAppConfig ? effectiveMainRole(installedAppConfig) : {};
	const installedAppProvider = installedAppMainRole.provider ?? installedAppConfig?.provider;
	const installedAppModel = installedAppMainRole.model ?? installedAppConfig?.model;
	installedAppVoiceBlockedRef.current = voiceMode !== "off" ||
		(installedAppProvider === "nextain" && !!installedAppModel && isOmniModel(installedAppProvider, installedAppModel));
	const gestureTriggerStreamRef = useRef(new GestureTriggerStream());
	const gestureActionPlayedRef = useRef(false);
	const pendingAiGestureActionRef = useRef<string | null>(null);
	const aiGestureRateLimiterRef = useRef(new NvaGestureRateLimiter());
	const liveResponseActiveRef = useRef(false);
	// Providers may emit one usage event for each tool round before the final
	// assistant text. Keep those entries with the live request so usage cannot
	// finalize an empty assistant message before the terminal finish chunk.
	const pendingCostRef = useRef<CostEntry | null>(null);
	/** #572 — 마지막으로 보낸 사용자 발화. 실패 알림의 재시도가 이것을 다시 보낸다. */
	const lastSentTextRef = useRef("");
	// 한 차례를 보내는 동안(첫 await ~ 응답 시작) 다시 보내기를 막는다. 응답이 시작되면
	// isChatRequestActive 가 이어받아 새 글은 줄로 간다.
	const sendingRef = useRef(false);
	const sendingTextRef = useRef("");
	const activeSpeechActivityRef = useRef<{
		activityId: string;
		profileGeneration: number;
	} | null>(null);
	const retiredSpeechActivityIdsRef = useRef(new Set<string>());
	const speechActivitySubscriptionEpochRef = useRef(0);
	const acceptSpeechActivitiesRef = useRef(true);
	const queuedSendTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
	const voiceSessionRef = useRef<VoiceSession | null>(null);
	// #313 L3 — mid-session app context bridge handle (detached in every
	// voice cleanup path).
	const appContextBridgeRef = useRef<AppContextBridge | null>(null);
	const micStreamRef = useRef<MicStream | null>(null);
	const audioPlayerRef = useRef<AudioPlayer | null>(null);
	const voiceStartRef = useRef<{
		time: number;
		provider: string;
		/** Naia Local (own GPU container) — no Naia-credit cost. */
		localContainer?: boolean;
	} | null>(null);

	// ── Input history (↑↓ arrow key recall) ──────────────────────────────
	const inputHistoryRef = useRef<string[]>([]);
	const historyIndexRef = useRef(-1);
	/** Snapshot of current input before the user starts browsing history */
	const historyDraftRef = useRef("");

	// ── @ mention popover ────────────────────────────────────────────────
	const [atMentionOpen, setAtMentionOpen] = useState(false);
	const [atMentionQuery, setAtMentionQuery] = useState("");
	const [chatDropActive, setChatDropActive] = useState(false);
	const [pendingAttachments, setPendingAttachments] = useState<
		PendingMultimodalAttachment[]
	>([]);
	const [attachmentError, setAttachmentError] = useState<string | null>(null);
	const pendingAttachmentsRef = useRef<PendingMultimodalAttachment[]>([]);
	pendingAttachmentsRef.current = pendingAttachments;
	const queuedAttachmentsRef = useRef<PendingMultimodalAttachment[][]>([]);
	const chatAttachInputRef = useRef<HTMLInputElement | null>(null);

	const revokeAttachments = useCallback(
		(items: readonly PendingMultimodalAttachment[]) => {
			for (const item of items) {
				safeRevokeObjectUrl(item.previewUrl);
			}
		},
		[],
	);

	const enqueueWithAttachments = useCallback(
		(text: string, attachments: readonly PendingMultimodalAttachment[]): boolean => {
			const store = useChatStore.getState();
			const prevLen = store.messageQueue.length;
			store.enqueueMessage(text, attachments.length > 0);
			if (useChatStore.getState().messageQueue.length > prevLen) {
				queuedAttachmentsRef.current.push([...attachments]);
				return true;
			}
			return false;
		},
		[],
	);

	useEffect(() => {
		return () => {
			revokeAttachments(pendingAttachmentsRef.current);
			for (const batch of queuedAttachmentsRef.current) {
				revokeAttachments(batch);
			}
			queuedAttachmentsRef.current = [];
		};
	}, [revokeAttachments]);

	const addComposerFiles = useCallback(
		async (files: readonly File[] | FileList) => {
			if (isKioskDemo() || voiceMode === "connecting" || webChatBlocked) return;
			const transportMode = getMobileBridgeTransportPolicy().requireRemoteRelay
				? "relay"
				: "http";
			const { accepted, errors } = await validateAndBuildPendingAttachments(
				files,
				{
					transportMode,
				},
			);
			if (errors.length > 0) {
				setAttachmentError(errors[0]);
			} else {
				setAttachmentError(null);
			}
			if (accepted.length > 0) {
				setPendingAttachments((prev) => [...prev, ...accepted]);
			}
		},
		[voiceMode, webChatBlocked],
	);

	const handleComposerPaste = useCallback(
		(e: React.ClipboardEvent<HTMLTextAreaElement>) => {
			if (isKioskDemo() || voiceMode === "connecting" || webChatBlocked) return;
			const imageFiles = extractClipboardImageFiles(e.clipboardData);
			if (imageFiles.length === 0) return;
			e.preventDefault();
			void addComposerFiles(imageFiles);
		},
		[addComposerFiles, voiceMode, webChatBlocked],
	);
	/** Character index where @ was typed (to replace @query on selection) */
	const atMentionStartRef = useRef(-1);
	const atMentionRef = useRef<AtMentionHandle>(null);

	// Pipeline voice state (Vosk STT → LLM → sentence TTS → audio queue)
	const pipelineActiveRef = useRef(false);
	const audioQueueRef = useRef<AudioQueue | null>(null);
	const sentenceChunkerRef = useRef<SentenceChunker | null>(null);
	const thinkingStreamFilterRef = useRef(new ThinkingStreamFilter());
	// FR-VOICE.16 Phase 2a (#420): the 6GB half-duplex admission + adaptive
	// prebuffer + generation fencing live in lib/tts/local-voice-scheduler so
	// unrelated ChatArea work cannot regress FR-VOICE.11/12 semantics.
	const localVoiceSchedulerRef = useRef<LocalVoiceScheduler | null>(null);
	if (!localVoiceSchedulerRef.current) {
		localVoiceSchedulerRef.current = new LocalVoiceScheduler({
			pausePlayback: () => audioQueueRef.current?.pauseBeforePlayback(),
			resumePlayback: () => audioQueueRef.current?.resumePlayback(),
			// FR-VOICE.19 (#519): warming hold reuses the existing "음성 모델
			// 준비 중…" indicator instead of falling back to another voice.
			setWarmingVisible: (visible) =>
				window.dispatchEvent(
					new CustomEvent("naia:voice-model-preparing", { detail: visible }),
				),
		});
	}
	const pipelineVoiceConfigRef = useRef<PipelineVoiceConfig | null>(null);
	const sttCleanupRef = useRef<(() => void)[]>([]);
	const sttDebounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);
	const sttBufferRef = useRef("");
	// Phase2 차량 블루투스 자가 에코 방어: TTS 턴 범위의 메모리 전용 partial 후보.
	// 동일·성장 prefix는 한 후보로 묶고 안정화 증거(450ms/2회)로만 끼어든다.
	// TTS 턴 종료·새 발화·수락된 final·언마운트 때 리셋한다(PCM 없음, 텍스트만).
	const sttBargeInCandidateRef = useRef<PartialBargeInCandidate | null>(null);
	function resetSttBargeInCandidate(): void {
		sttBargeInCandidateRef.current = null;
	}
	// Phase2 후보는 메모리 전용 — 언마운트 때 버린다.
	useEffect(() => () => resetSttBargeInCandidate(), []);
	const ttsPlayingRef = useRef(false);
	const ttsCooldownUntilRef = useRef(0);
	// 자기발화(에코) 방어 (2026-07-15 루크): ① 재생 중 마이크 정지(캡처 차단 — 1차)
	// ② 최근 TTS 문장과의 유사도 스킵(web-speech 지연 배달 누수 — 2차, echo-gate.ts).
	const sttPauseRef = useRef<(() => void) | null>(null);
	const sttResumeRef = useRef<(() => void) | null>(null);
	/** Timer for focus-after-tab-switch; cleared on unmount to prevent stale focus */
	const focusTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
	/** Timer for pipeline STT cooldown transition; cleared in cleanupPipeline */
	const sttCooldownTimerRef = useRef<ReturnType<typeof setTimeout> | null>(
		null,
	);
	const [ttsPlaying, setTtsPlaying] = useState(false);
	// FR-VOICE.16 Phase 2b (#420): the per-sentence TTS orchestration lives in
	// lib/tts/sentence-pipeline; ChatArea only wires environment callbacks and
	// calls the public interface. The pipeline owns the request lifecycle, the
	// one-time local-voice notice, and the recent-utterance ring (echo filter).
	const sentencePipelineRef = useRef<SentenceTtsPipeline | null>(null);
	const activeSlidePresenterSpeechRef = useRef<
		(SlidePresenterSpeechRequest & { appId?: string; started?: boolean }) | null
	>(null);
	const slideSpeechProgressRef = useRef<{
		requestId: string;
		total: number;
		settled: Set<number>;
	} | null>(null);
	const queuedSlidePrefetchRef = useRef<{
		sourceRequestId: string;
		id: string;
		page: number;
		text: string;
		started: boolean;
		cancelled: boolean;
	} | null>(null);
	const activeSlidePrefetchIdsRef = useRef(new Set<string>());
	const invalidSlideSpeechGenerationsRef = useRef(new Set<number>());
	const kioskAutoRetriedRef = useRef(false);
	if (!sentencePipelineRef.current) {
		sentencePipelineRef.current = createSentenceTtsPipeline({
			onPlaybackFailure: () => {
				if (!activeSlidePresenterSpeechRef.current?.appId) return;
				settleSlidePresenterSpeech("failed", "tts_failed");
				interruptTts();
			},
			generateRequestId,
			// #423: a reveal that fires while nothing is speaking anymore (failure
			// paths, playback-unavailable) must also settle the held expression —
			// settleAvatarEmotionIfIdle is internally guarded against live speech.
			reserveReveal: (sentence) => {
				const reveal = reserveTtsSentence(sentence);
				return () => {
					reveal();
					settleAvatarEmotionIfIdle();
				};
			},
			getRenderer: () => {
				const renderer = useCascadeAvatarStore.getState().renderer;
				const config = loadConfig();
				return renderer?.modelId && renderer.modelId !== config?.nvaModel
					? null
					: renderer;
			},
			getVrmLipSyncSink: getWebVrmLipSyncSink,
			beginCascadeJob: () => beginCascadeTtsJob(),
			setOutputStage: (stage) => {
				if (acceptPipelineOutputStage(ttsTextSyncRef.current))
					setOutputStage(stage);
			},
			getQueue: () => audioQueueRef.current,
			getVoiceConfig: () => pipelineVoiceConfigRef.current,
			getScheduler: () => localVoiceSchedulerRef.current,
			getBrowserTurnGeneration: () => ttsTextSyncRef.current.generation,
			getCurrentEmotion: () => useAvatarStore.getState().currentEmotion,
			setCurrentEmotion: (emotion) =>
				useAvatarStore.getState().setEmotion(emotion),
			setSpeaking: (on) => {
				ttsPlayingRef.current = on;
				setTtsPlaying(on);
				useAvatarStore.getState().setSpeaking(on);
				if (isRadioDjLabObserverAttached()) {
					const activeConfig = loadConfig();
					if (
						activeConfig?.proactiveSpeechProfile === "personal_radio_dj" &&
						activeConfig.proactiveSpeechPermitted === true
					) {
						recordRadioDjLabEvent("radio.voice", {
							phase: on ? "started" : "ended",
							source: "tts",
						});
					}
				}
				if (on && activeSlidePresenterSpeechRef.current?.appId)
					activeSlidePresenterSpeechRef.current.started = true;
				syncWebSttOnSpeakingChange({
					isSpeaking: on,
					pipelineActive: pipelineActiveRef.current,
					hasActiveSpeechActivity: activeSpeechActivityRef.current !== null,
					bargeInEnabled: resolveVoiceBargeInEnabled(loadConfig()),
					clearCooldownTimer: () => {
						if (sttCooldownTimerRef.current) {
							clearTimeout(sttCooldownTimerRef.current);
							sttCooldownTimerRef.current = null;
						}
					},
					pauseStt: () => {
						sttPauseRef.current?.();
					},
					scheduleResumeStt: (delayMs) => {
						ttsCooldownUntilRef.current = Date.now() + delayMs;
						setSttState("initializing");
						if (sttCooldownTimerRef.current)
							clearTimeout(sttCooldownTimerRef.current);
						sttCooldownTimerRef.current = setTimeout(() => {
							sttCooldownTimerRef.current = null;
							if (!pipelineActiveRef.current || ttsPlayingRef.current) return;
							setSttState("listening");
							try {
								sttResumeRef.current?.();
							} catch {
								// 재개 실패 시 다음 발화 토글로 복구
							}
						}, delayMs);
					},
				});
				// #423: browser speech end/error releases the held expression.
				if (!on) {
					// #423: browser speech end/error releases the held expression.
					settleAvatarEmotionIfIdle();
				}
			},
			onPlaybackStart: () => {
				const pending = queuedSlidePrefetchRef.current;
				const active = activeSlidePresenterSpeechRef.current;
				if (
					!pending ||
					pending.cancelled ||
					pending.started ||
					active?.requestId !== pending.sourceRequestId
				)
					return;
				pending.started = true;
				const pieces = splitSlideNarration(pending.text);
				for (let index = 0; index < pieces.length; index++) {
					if (pending.cancelled) return;
					void sentencePipelineRef.current?.prefetchSentence(pieces[index], {
						prefetchId: `${pending.id}/${index}`,
						prefetchGroupId: pending.id,
						prepareAvatar: false,
					});
				}
			},
			getLocalRefAudioB64: () => getLocalRefAudioB64(),
			addCostEntry: (entry) =>
				useChatStore.getState().addSessionCostEntry({
					...entry,
					provider: entry.provider as ProviderId,
				}),
			onSynthesisResult: (result) => {
				const slide = activeSlidePresenterSpeechRef.current;
				if (result.provider !== "naia-local-voice" || slide?.appId) return;
				return writeVoiceDiagnostic(
					slide ? "land.naia.slides" : "land.naia.shell",
					slide,
					result,
				);
			},
			notifyLocalVoiceUnavailable: async () => {
				const runtimeState = await invoke<string>(
					"voxcpm2_runtime_status",
				).catch(() => "unknown");
				useChatStore.getState().addMessage({
					role: "assistant",
					content: t(
						runtimeState === "starting"
							? "chat.localVoiceStarting"
							: "chat.localVoiceUnavailable",
					),
				});
			},
		});
	}
	const [sttPartial, setSttPartial] = useState("");
	const [sttState, setSttState] = useState<
		"idle" | "initializing" | "listening"
	>("idle");
	const [bgmSidecarError, setBgmSidecarError] = useState<string | null>(null);

	useEffect(() => {
		if (usesWebAgentCore()) return;
		let cancelled = false;
		void ensureBgmSidecar()
			.then(() => {
				if (!cancelled) setBgmSidecarError(null);
			})
			.catch((error: unknown) => {
				if (!cancelled) {
					setBgmSidecarError(
						error instanceof Error ? error.message : String(error),
					);
				}
			});
		return () => {
			cancelled = true;
		};
	}, []);

	const messages = useChatStore((s) => s.messages);
	const isStreaming = useChatStore((s) => s.isStreaming);
	const characterTransitionPending = useChatStore((s) => s.characterTransitionPending);
	const hasStreamingContent = useChatStore((s) => s.streamingContent.length > 0);
	const streamingToolCalls = useChatStore((s) => s.streamingToolCalls);
	const activeRunningTool =
		[...streamingToolCalls].reverse().find((tc) => tc.status === "running") ??
		null;
	const showLiveProgress =
		(isStreaming && (!hasStreamingContent || Boolean(activeRunningTool))) ||
		outputStage === "thinking";
	const [liveProgressElapsedSec, setLiveProgressElapsedSec] = useState(0);
	useEffect(() => {
		if (!showLiveProgress) {
			setLiveProgressElapsedSec(0);
			return;
		}
		setLiveProgressElapsedSec(0);
		const timer = setInterval(() => {
			setLiveProgressElapsedSec((prev) => prev + 1);
		}, 1000);
		return () => clearInterval(timer);
	}, [showLiveProgress]);
	const totalSessionCost = useChatStore((s) => s.totalSessionCost);
	const totalSessionCostNaia = useChatStore((s) => s.totalSessionCostNaia);
	// Loads the distribution channel at startup so it is known when a message is built.
	usePaymentLinksHidden();
	const sessionCostEntries = useChatStore((s) => s.sessionCostEntries);
	const provider = useChatStore((s) => s.provider);
	const pendingApproval = useChatStore((s) => s.pendingApproval);
	const messageQueue = useChatStore((s) => s.messageQueue);
	const chatApprovalManager = getSharedChatCodeApprovalManager();
	const pendingChatApproval = useSyncExternalStore(
		chatApprovalManager.subscribe,
		chatApprovalManager.getActivePending,
		() => null,
	);
	const [approvalNotice, setApprovalNotice] = useState<string | null>(null);
	useEffect(() => {
		if (!approvalNotice) return;
		const timer = setTimeout(() => setApprovalNotice(null), 4500);
		return () => clearTimeout(timer);
	}, [approvalNotice]);
	useEffect(() => {
		if (pendingChatApproval || approvalNotice) {
			messagesEndRef.current?.scrollIntoView({ behavior: "auto" });
		}
	}, [pendingChatApproval, approvalNotice]);

	// E2E 통짜 검증(VITE_NAIA_E2E_AUTOCHAT=1): wdio 없이 앱 내부서 채팅을 구동해 실 webview→Rust gRPC 클라→
	// agent→z.ai→UI 렌더 전 경로를 관통. 응답+토큰을 naia-debug.log 로 기록(헤드리스 통짜 검증, 환경 SIGUSR1=wdio 회피).
	useEffect(() => {
		if (import.meta.env.VITE_NAIA_E2E_AUTOCHAT !== "1") return;
		// Allow time for config loading and the agent gRPC connection.
		const t = setTimeout(() => {
			Logger.info("ChatArea", "[E2E-AUTOCHAT] Sending the Korean test greeting");
			void handleSend(KOREAN_E2E_GREETING);
		}, 5000);
		return () => clearTimeout(t);
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, []);
	useEffect(() => {
		if (import.meta.env.VITE_NAIA_E2E_AUTOCHAT !== "1") return;
		// 진단 robust: cost 유무 무관, assistant 메시지가 생기면 기록(응답 안 옴 vs 로거 놓침 구분). streaming/에러도.
		const last = messages[messages.length - 1];
		if (last && last.role === "assistant") {
			Logger.info("ChatArea", "[E2E-AUTOCHAT] response", {
				text: last.content.slice(0, 120),
				tokens: last.cost
					? (last.cost.inputTokens ?? 0) + (last.cost.outputTokens ?? 0)
					: "no-cost",
				hasError: /\[오류\]|provider error|grpc/.test(last.content),
			});
		}
	}, [messages]);
	useEffect(() => {
		if (import.meta.env.VITE_NAIA_E2E_AUTOCHAT !== "1") return;
		return useChatStore.subscribe((state, prev) => {
			if (
				state.streamingContent &&
				state.streamingContent !== prev.streamingContent
			) {
				Logger.info("ChatArea", "[E2E-AUTOCHAT] streaming", {
					len: state.streamingContent.length,
				});
			}
		});
	}, []);

	const setEmotion = useAvatarStore((s) => s.setEmotion);

	useEffect(() => {
		if (!charcardContext) return;
		setActiveTab("chat");
		const frame = requestAnimationFrame(() => inputRef.current?.focus({ preventScroll: true }));
		return () => cancelAnimationFrame(frame);
	}, [charcardContext]);

	// The agent owns the local transcript. On mount, restore the current conversation
	// from the local session transcript if one exists, or keep the fresh key.
	useEffect(() => {
		if (sessionLoaded.current) return;
		sessionLoaded.current = true;

		loadOrCreateSession().catch((err) => {
			Logger.warn("ChatArea", "Failed to load session", {
				error: String(err),
			});
		});

		// (startup gateway sync 제거됨 2026-06-12 — gateway.json 미사용 죽은 경로. config=naia-settings.)
	}, []);

	const isNearBottomRef = useRef(true);
	const scrollFrameRef = useRef<number | null>(null);
	const streamBatcherRef = useRef<StreamDeltaBatcher | null>(null);

	function getStreamBatcher(): StreamDeltaBatcher {
		if (!streamBatcherRef.current) {
			streamBatcherRef.current = createStreamDeltaBatcher({
				onFlush: ({ text, thinking }) => {
					if (text && thinking) {
						useChatStore.setState((s) => {
							const addRoundBoundary =
								s.streamingToolBoundaryPending &&
								s.streamingContent.length > 0 &&
								!s.streamingContent.endsWith("\n");
							return {
								streamingContent:
									s.streamingContent + (addRoundBoundary ? "\n\n" : "") + text,
								streamingThinking: s.streamingThinking + thinking,
								streamingToolBoundaryPending: false,
							};
						});
					} else if (text) {
						useChatStore.getState().appendStreamChunk(text);
					} else if (thinking) {
						useChatStore.getState().appendThinkingChunk(thinking);
					}
				},
			});
		}
		return streamBatcherRef.current;
	}

	const handleMessagesScroll = useCallback(() => {
		const el = messagesContainerRef.current;
		if (!el) return;
		isNearBottomRef.current =
			el.scrollHeight - el.scrollTop - el.clientHeight <=
			NEAR_BOTTOM_THRESHOLD_PX;
	}, []);

	const scheduleScrollToBottomIfNear = useCallback(() => {
		if (!isNearBottomRef.current) return;
		if (scrollFrameRef.current !== null) return;
		const runScroll = () => {
			scrollFrameRef.current = null;
			if (!isNearBottomRef.current) return;
			const el = messagesContainerRef.current;
			if (el) {
				el.scrollTop = el.scrollHeight;
			}
		};
		if (typeof requestAnimationFrame === "function") {
			scrollFrameRef.current = requestAnimationFrame(runScroll);
		} else {
			runScroll();
		}
	}, []);

	useEffect(() => {
		const messageAdded = messages.length > prevMessageCountRef.current;
		prevMessageCountRef.current = messages.length;
		if (messageAdded && messagesContainerRef.current) {
			isNearBottomRef.current = true;
			messagesContainerRef.current.scrollTop =
				messagesContainerRef.current.scrollHeight;
			return;
		}
		scheduleScrollToBottomIfNear();
	}, [messages, outputStage, scheduleScrollToBottomIfNear]);

	function isChatRequestActive(): boolean {
		return (
			currentRequestId.current !== null || useChatStore.getState().isStreaming
		);
	}

	function isAvatarSpeechIdle(): boolean {
		return !(
			currentRequestId.current !== null ||
			useChatStore.getState().isStreaming ||
			sentencePipelineRef.current?.hasActiveRequests() === true ||
			audioQueueRef.current?.isActive === true ||
			ttsPlayingRef.current ||
			cascadeTtsJobsRef.current > 0 ||
			audioPlayerRef.current?.isPlaying === true ||
			liveResponseActiveRef.current
		);
	}

	function settleAvatarEmotionIfIdle(): void {
		if (!isAvatarSpeechIdle()) return;
		setEmotion("neutral");
		flushPendingAiGestureAction();
		if (activeSlidePresenterSpeechRef.current?.appId) {
			settleSlidePresenterSpeech("finished");
		} else if (!activeSlidePresenterSpeechRef.current) {
			notifyKioskSlidesTurnSettled();
		}
	}

	function scheduleNextQueuedMessage() {
		if (
			queuedSendTimerRef.current ||
			sendingRef.current ||
			isChatRequestActive()
		)
			return;

		const next = useChatStore.getState().dequeueMessage();
		if (next === undefined) return;
		const nextAttachments = queuedAttachmentsRef.current.shift() ?? [];
		if (!next && nextAttachments.length === 0) return;

		queuedSendTimerRef.current = setTimeout(() => {
			queuedSendTimerRef.current = null;
			handleSend(next, false, false, true, nextAttachments);
		}, 0);
	}

	function completeCurrentRequest(requestId?: string | null) {
		if (
			requestId &&
			currentRequestId.current &&
			requestId !== currentRequestId.current
		) {
			return;
		}

		// r4-fx1 §6: a finished/aborted/timed-out turn must not leak its
		// undecided approval cards into the next turn. Scope the cleanup to
		// this turn so a newer turn's cards are never touched.
		if (requestId) {
			void chatApprovalManager.cancelTurn(requestId, "cancelled");
			useChatStore.getState().dismissTurnApprovals(requestId);
		}

		currentRequestId.current = null;
		if (
			!useChatStore.getState().isStreaming &&
			!ttsTextSyncRef.current.active &&
			!ttsPlayingRef.current
		) {
			clearVoiceTailTimer();
			setOutputStage(null);
		}
		if (isWebMode() && !isKioskDemo()) {
			requestWebCreditRefresh();
		}
		settleAvatarEmotionIfIdle();
		scheduleNextQueuedMessage();
	}

	function handleCancelStreaming() {
		pendingAiGestureActionRef.current = null;
		if (
			chatApprovalManager.getActivePending() !== null ||
			usesWebAgentCore() ||
			getWebChatEngine() === "local-bridge"
		) {
			void chatApprovalManager.cancelPending("cancelled");
		}
		const store = useChatStore.getState();
		const ttsActive =
			ttsTextSyncRef.current.active ||
			sentencePipelineRef.current?.hasActiveRequests() === true ||
			audioQueueRef.current?.isActive === true;
		// The cancellation button is also rendered while the visual TTS state is
		// pending. A request may have been lost after the UI entered that state;
		// keep the button meaningful so a stranded "processing voice" indicator
		// cannot block the next turn forever.
		const ttsVisualStateActive = outputStage !== null;
		if (!store.isStreaming && !ttsActive && !ttsVisualStateActive) return;
		settleInstalledAppReply("", t("apps.requestCancelled"));
		// A cancelled response may never deliver its terminal `finish` chunk.
		// Do not let an unfinished reasoning block hide the next request.
		thinkingStreamFilterRef.current.reset();
		// Cancelling the response is also a speech barge-in. Without clearing
		// the TTS generation here, a late avatar failure callback can replay
		// fallback audio from the response the user just stopped.
		interruptTts();
		const reqId = currentRequestId.current;
		let cancellation: Promise<void> | undefined;
		if (reqId) {
			clearTurnAttachments(reqId);
			cancellation = cancelChat(reqId).catch((err) => {
				Logger.warn("ChatArea", "Failed to cancel stream", {
					error: String(err),
				});
			});
		}
		streamBatcherRef.current?.flush();
		if (store.isStreaming) store.finishStreaming();
		// Cancellation has no terminal provider chunk, but usage already emitted
		// for completed tool rounds still belongs to the partial assistant.
		commitPendingCost();
		setEmotion("neutral");
		completeCurrentRequest(reqId);
		return cancellation;
	}

	// ESC key to cancel streaming
	useEffect(() => {
		function onKeyDown(e: KeyboardEvent) {
			if (e.defaultPrevented) return;
			if (
				e.key === "Escape" &&
				(useChatStore.getState().isStreaming ||
					ttsTextSyncRef.current.active ||
					ttsPlayingRef.current ||
					outputStage !== null)
			) {
				handleCancelStreaming();
			}
		}
		window.addEventListener("keydown", onKeyDown);
		return () => window.removeEventListener("keydown", onKeyDown);
	}, []);

	useEffect(() => {
		if (activeTab !== "chat") return;
		const onGestureHotkey = (event: KeyboardEvent) => {
			if (!useCascadeAvatarStore.getState().renderer) return;
			const actions = getCameraActions().getGestureActions();
			const index = nvaGestureActionIndexFromKeyboardEvent(
				event,
				actions.length,
				isNvaGestureTerminalTarget(event.target),
			);
			if (index === null) return;
			const action = actions[index];
			if (!action) return;

			event.preventDefault();
			void getCameraActions()
				.playAction(action.key)
				.then((started) => {
					if (started) recordManualNvaGestureAction(action.key);
				})
				.catch(() => {});
		};
		window.addEventListener("keydown", onGestureHotkey);
		return () => window.removeEventListener("keydown", onGestureHotkey);
	}, [activeTab]);

	useEffect(() => {
		let activeRenderer = useCascadeAvatarStore.getState().renderer;
		return useCascadeAvatarStore.subscribe((state) => {
			if (state.renderer === activeRenderer) return;
			activeRenderer = state.renderer;
			pendingAiGestureActionRef.current = null;
		});
	}, []);

	// Receive "Ask AI" requests from NaiaMetaArea (Skills, Channels tabs)
	useEffect(() => {
		const handler = (e: Event) => {
			const message = (e as CustomEvent<string>).detail;
			pendingAiGestureActionRef.current = null;
			setInput(message);
			setActiveTab("chat");
			if (focusTimerRef.current) clearTimeout(focusTimerRef.current);
			focusTimerRef.current = setTimeout(() => {
				inputRef.current?.focus();
				focusTimerRef.current = null;
			}, 50);
		};
		window.addEventListener("naia:ask-ai", handler);
		const onAxPromptRequest = (e: Event) => {
			const detail = (
				e as CustomEvent<{ prompt?: string; autoSend?: boolean }>
			).detail;
			const prompt =
				typeof detail?.prompt === "string" ? detail.prompt.trim() : "";
			if (!prompt) return;
			setActiveTab("chat");
			if (detail?.autoSend) {
				void handleSend(prompt);
				return;
			}
			pendingAiGestureActionRef.current = null;
			setInput(prompt);
			if (focusTimerRef.current) clearTimeout(focusTimerRef.current);
			focusTimerRef.current = setTimeout(() => {
				inputRef.current?.focus();
				focusTimerRef.current = null;
			}, 50);
		};
		window.addEventListener("naia-ax-prompt-request", onAxPromptRequest);
		return () => {
			window.removeEventListener("naia:ask-ai", handler);
			window.removeEventListener("naia-ax-prompt-request", onAxPromptRequest);
			if (focusTimerRef.current) {
				clearTimeout(focusTimerRef.current);
				focusTimerRef.current = null;
			}
		};
	}, []);

	// Mid-session reference-voice switch: when the user applies a preset in
	// Settings, RefAudioSection dispatches "naia:voice-ref-url". If a voice
	// session is live, switch the cloned voice now (no reconnect) — web-demo
	// parity. Otherwise it's a no-op; the next connect reads config.voiceRefUrl.
	useEffect(() => {
		const onUrl = (e: Event) => {
			const url = (e as CustomEvent<string | null>).detail ?? null;
			voiceSessionRef.current?.setRefAudioUrl?.(url);
			// The ordinary Shell TTS pipeline snapshots its provider settings when
			// the speech session starts. Keep that snapshot in sync too, otherwise a
			// preset picked while the session is active is persisted but the next
			// sentence is still synthesized with the previous voice until restart.
			const pipeline = pipelineVoiceConfigRef.current;
			if (pipeline?.ttsProvider === "naia-local-voice") {
				pipeline.voice = naiaLocalVoiceId(url ?? undefined);
				// The user's EXPLICIT Voice Host always wins — the local engine's
				// facade URL is only a fallback. The reverse order sent synthesis to
				// the local engine even when a remote host was configured
				// (2026-08-18 루크: "로컬 엔진 시작과 무관하게 voice host 우선").
				pipeline.vllmTtsHost =
					loadConfig()?.vllmTtsHost ??
					useCascadeAvatarStore.getState().localFacadeUrl ??
					pipeline.vllmTtsHost;
				Logger.info("ChatArea", "Local voice preset updated", {
					voice: pipeline.voice,
					host: pipeline.vllmTtsHost,
				});
			} else if (pipeline?.ttsProvider === "naia-local-bridge") {
				pipeline.voice = url ? naiaLocalVoiceId(url) : "default";
				Logger.info("ChatArea", "Local bridge voice preset updated", {
					voice: pipeline.voice,
				});
			}
		};
		const onB64 = (e: Event) => {
			const b64 = (e as CustomEvent<string | null>).detail ?? null;
			voiceSessionRef.current?.setRefAudio?.(b64);
			const pipeline = pipelineVoiceConfigRef.current;
			if (pipeline?.ttsProvider === "naia-local-voice") {
				if (b64) {
					pipeline.voice = "naia-current";
					Logger.info("ChatArea", "Local uploaded voice updated", {
						voice: pipeline.voice,
					});
				}
			} else if (pipeline?.ttsProvider === "naia-local-bridge") {
				pipeline.voice = b64
					? "naia-current"
					: loadConfig()?.voiceRefUrl
						? naiaLocalVoiceId(loadConfig()?.voiceRefUrl)
						: "default";
				Logger.info("ChatArea", "Local bridge uploaded voice updated", {
					voice: pipeline.voice,
					hasRefAudio: Boolean(b64),
				});
			}
		};
		// Mid-session language switch: Settings dispatches "naia:locale-change" when
		// the UI language changes. If a voice session is live, pin the new STT
		// recognition language now (no reconnect). Otherwise no-op; the next connect
		// reads the language from getLocale() in the session config.
		const onLocale = (e: Event) => {
			const loc = (e as CustomEvent<string | null>).detail ?? null;
			voiceSessionRef.current?.setLanguage?.(loc);
		};
		window.addEventListener("naia:voice-ref-url", onUrl);
		window.addEventListener("naia:voice-ref-audio", onB64);
		window.addEventListener("naia:locale-change", onLocale);
		return () => {
			window.removeEventListener("naia:voice-ref-url", onUrl);
			window.removeEventListener("naia:voice-ref-audio", onB64);
			window.removeEventListener("naia:locale-change", onLocale);
		};
	}, []);

	useEffect(() => {
		return onAiInterferenceEvent((event) => {
			const message = formatAiInterferencePrompt(event);
			setActiveTab("chat");
			handleSend(message);
		});
	}, []);

	// Auto-send queued messages when streaming ends
	useEffect(() => {
		if (messageQueue.length === 0 && queuedAttachmentsRef.current.length > 0) {
			for (const batch of queuedAttachmentsRef.current) {
				revokeAttachments(batch);
			}
			queuedAttachmentsRef.current = [];
		}
		if (!isChatRequestActive() && messageQueue.length > 0) {
			scheduleNextQueuedMessage();
		}
	}, [isStreaming, messageQueue.length, revokeAttachments]);

	/**
	 * Stop any in-flight TTS so a new turn does not keep reading the previous
	 * response. Covers both paths: the AudioQueue (server/edge MP3 chunks) AND
	 * the browser client-side `speechSynthesis` path, which AudioQueue.clear()
	 * does not control. Also clears the sentence chunker and pending request
	 * tracking, and resets the speaking/avatar state.
	 */
	function writeVoiceDiagnostic(
		appId: "land.naia.shell" | "land.naia.slides",
		slide: SlidePresenterSpeechRequest | null,
		result: TtsSynthesisResult,
	): Promise<void> {
		const capturedAt = new Date().toISOString();
		const safeTimestamp = capturedAt.replace(/[:.]/g, "-");
		const base = `diagnostics/voice/${slide ? `page-${slide.page}` : "chat"}-${safeTimestamp}`;
		const audioRelativePath = `${base}.wav`;
		const audioBytes = Uint8Array.from(atob(result.audioBase64), (char) =>
			char.charCodeAt(0),
		);
		const record = {
			schemaVersion: 1,
			captureKind: slide ? "slides-tts" : "chat-tts",
			capturedAt,
			slide: slide
				? {
						page: slide.page,
						generation: slide.generation,
						requestId: slide.requestId,
					}
				: null,
			text: result.text,
			provider: result.provider,
			voice: result.voice ?? null,
			localReferenceAudioPresent: result.localReferenceAudioPresent,
			localVoiceRuntimeStatus:
				result.provider === "naia-local-voice"
					? "captured-during-local-voice-request"
					: null,
			vllmTtsHost: result.vllmTtsHost ?? null,
			synthesisElapsedMs: result.elapsedMs,
			audioDurationSeconds: result.audioDurationSeconds,
			audioRelativePath,
		};
		return writeAppSandboxFile(appId, audioRelativePath, Array.from(audioBytes))
			.then(() =>
				writeAppSandboxFile(
					appId,
					`${base}.json`,
					Array.from(new TextEncoder().encode(JSON.stringify(record, null, 2))),
				),
			)
			.then(() =>
				Logger.info("ChatArea", "captured local voice diagnostic", {
					appId,
					provider: result.provider,
					audioRelativePath,
				}),
			)
			.catch((error) =>
				Logger.warn("ChatArea", "local voice diagnostic capture failed", {
					appId,
					error: String(error),
				}),
			);
	}

	function settleSlidePresenterSpeech(
		status: "finished" | "cancelled" | "failed",
		error?: string,
	): void {
		const active = activeSlidePresenterSpeechRef.current;
		if (!active || (status === "finished" && active.appId &&
			(!active.started || sentencePipelineRef.current?.hasActiveRequests() ||
				cascadeTtsJobsRef.current > 0 || audioQueueRef.current?.isActive))) return;
		activeSlidePresenterSpeechRef.current = null;
		slideSpeechProgressRef.current = null;
		window.dispatchEvent(
			new CustomEvent(active.appId ? INSTALLED_APP_SPEECH_RESULT_EVENT : SLIDE_PRESENTER_SPEECH_RESULT_EVENT, {
				detail: { ...active, status, error },
			}),
		);
		Logger.info("ChatArea", "slide narration settled", {
			page: active.page,
			generation: active.generation,
			status,
		});
	}

	function settleSlideNarrationSentence(
		requestId: string,
		index: number,
		_outcome: SentenceTtsOutcome,
	): void {
		const progress = slideSpeechProgressRef.current;
		if (
			!progress ||
			progress.requestId !== requestId ||
			activeSlidePresenterSpeechRef.current?.requestId !== requestId
		)
			return;
		progress.settled.add(index);
		if (progress.settled.size >= progress.total)
			settleSlidePresenterSpeech("finished");
	}

	function interruptTts(preservePrefetchId?: string): void {
		resetSttBargeInCandidate();
		pendingAiGestureActionRef.current = null;
		settleSlidePresenterSpeech("cancelled");
		const queuedPrefetch = queuedSlidePrefetchRef.current;
		if (queuedPrefetch && queuedPrefetch.id !== preservePrefetchId) {
			queuedPrefetch.cancelled = true;
			queuedSlidePrefetchRef.current = null;
		}
		if (preservePrefetchId) {
			for (const id of activeSlidePrefetchIdsRef.current) {
				if (id !== preservePrefetchId)
					sentencePipelineRef.current?.cancelPrefetch(id);
			}
			activeSlidePrefetchIdsRef.current.clear();
			activeSlidePrefetchIdsRef.current.add(preservePrefetchId);
		} else {
			if (queuedPrefetch) queuedPrefetch.cancelled = true;
			queuedSlidePrefetchRef.current = null;
			activeSlidePrefetchIdsRef.current.clear();
		}
		// Reveal the canonical response immediately on interruption and invalidate
		// late playback callbacks from the superseded turn.
		commitStrandedCanonical(); // #513
		ttsTextSyncRef.current.generation++;
		ttsTextSyncRef.current.active = false;
		ttsTextSyncRef.current.pending = 0;
		ttsTextSyncRef.current.llmFinished = false;
		clearVoiceTailTimer();
		cascadeTtsJobsRef.current = 0;
		setOutputStage(null);
		audioQueueRef.current?.clear();
		sentenceChunkerRef.current?.clear();
		// Do not reset the GPU admission fence here. Aborting the WebView fetch
		// does not prove that VoxCPM2 has released its execution context yet.
		// The new turn must remain behind the old local synthesis tail.
		localVoiceSchedulerRef.current?.interrupt();
		// Drop pending requests, cancel in-flight TTS fetch/WS, and stop any
		// live browser utterance — all pipeline-owned lifecycle (#363, Phase 3).
		sentencePipelineRef.current?.interrupt({ preservePrefetchId });
		// cascade 토킹 아바타 활성 시 발화 스트림도 중단(barge-in) — 오버레이 즉시 종료.
		useCascadeAvatarStore.getState().renderer?.interrupt();
		ttsPlayingRef.current = false;
		setTtsPlaying(false);
		useAvatarStore.getState().setSpeaking(false);
		setEmotion("neutral");
	}

	useEffect(() => {
		const onTtsEnabledChange = (event: Event) => {
			const enabled =
				(event as CustomEvent<{ enabled?: boolean }>).detail?.enabled === true;
			if (!enabled) interruptTts();
		};
		window.addEventListener("naia:tts-enabled-change", onTtsEnabledChange);
		return () =>
			window.removeEventListener("naia:tts-enabled-change", onTtsEnabledChange);
	}, []);

	// WebStarterCards 프롬프트 프리필 — 빈 우측 데스크톱 스타터가 채워 달라는
	// 실행 문구를 입력창에 넣고 포커스를 준다. 전송은 사용자가 누른다.
	const funnelStarterRef = useRef(false);

	useEffect(() => {
		const onStarterPrompt = (event: Event) => {
			const prompt = (event as CustomEvent<{ prompt?: unknown }>).detail?.prompt;
			if (typeof prompt !== "string" || !prompt.trim()) return;
			funnelStarterRef.current = true;
			setInput(prompt);
			inputRef.current?.focus();
		};
		window.addEventListener("naia:starter-prompt", onStarterPrompt);
		return () => window.removeEventListener("naia:starter-prompt", onStarterPrompt);
	}, []);

	useEffect(() => {
		if (!isWebMode() || isKioskDemo() || activeTab !== "chat") return;
		const activeWebProvider = installedAppProvider || "webllm";
		if (activeWebProvider !== "nextain") return;
		if (!webAuthenticated && webCreditBalance === null) return;
		if (cloudCreditNoticeDismissed) return;
		if (
			messages.some((m) => m.role === "assistant" && m.cost?.provider === "nextain")
		) {
			return;
		}
		const bucket =
			webCreditBalance === null
				? "normal"
				: webCreditBalance <= 0
					? "0"
					: webCreditBalance < 50
						? "low"
						: "normal";
		void import("../lib/telemetry/funnel-telemetry")
			.then(({ trackFunnelEvent }) =>
				trackFunnelEvent(
					"funnel_credit_notice_shown",
					{
						variant: "welcome_free_credit",
						credit_bucket: bucket,
						surface: "web_app",
						locale: getLocale(),
					},
					{
						oncePerSessionKey:
							"naia_funnel_credit_notice_v1:welcome_free_credit",
					},
				),
			)
			.catch(() => {});
	}, [
		activeTab,
		installedAppProvider,
		webAuthenticated,
		webCreditBalance,
		cloudCreditNoticeDismissed,
		messages,
	]);

	function finishLocalVoicePrebuffer(): void {
		localVoiceSchedulerRef.current?.finishStream();
	}

	function beginCascadeTtsJob(): () => void {
		const generation = ttsTextSyncRef.current.generation;
		if (activeSlidePresenterSpeechRef.current?.appId) activeSlidePresenterSpeechRef.current.started = true;
		let ended = false;
		cascadeTtsJobsRef.current++;
		ttsPlayingRef.current = true;
		setTtsPlaying(true);
		return () => {
			if (ended) return;
			ended = true;
			if (generation !== ttsTextSyncRef.current.generation) return;
			cascadeTtsJobsRef.current = Math.max(0, cascadeTtsJobsRef.current - 1);
			if (cascadeTtsJobsRef.current === 0) {
				ttsPlayingRef.current = false;
				setTtsPlaying(false);
				settleAvatarEmotionIfIdle();
			}
		};
	}

	// #520 — 로컬 엔진이 아직 데워지는 중이면 음성 표시를 성급히 내리지 않는다.
	//         판정은 lib/tts/reveal-guard 가 소유한다. 이제 이 판정이 정하는 것은
	//         본문 공개가 아니라 "음성 진행 표시를 언제 내리는가" 뿐이다(#571).
	const TTS_VOICE_TAIL_MS = 8_000;
	const TTS_VOICE_TAIL_MAX_MS = 24_000;
	function clearVoiceTailTimer(): void {
		if (ttsVoiceTailTimerRef.current)
			clearTimeout(ttsVoiceTailTimerRef.current);
		ttsVoiceTailTimerRef.current = null;
	}

	function beginTtsTextSync(): void {
		resetSttBargeInCandidate();
		clearVoiceTailTimer();
		const sync = ttsTextSyncRef.current;
		sync.generation++;
		sync.active = true;
		sync.pending = 0;
		sync.llmFinished = false;
		sync.canonical = "";
		setOutputStage("thinking");
	}

	/**
	 * Proactive speech arrives as an already-complete activity message rather
	 * than an ordinary streamed chat response. The transcript goes into the
	 * store immediately — the same rule as an ordinary answer (#571) — and only
	 * the voice progress indicator waits for playback.
	 */
	function beginProactiveTtsTextSync(
		text: string,
		recordTranscript = true,
	): number {
		beginTtsTextSync();
		const sync = ttsTextSyncRef.current;
		sync.canonical = text;
		sync.llmFinished = true;
		setOutputStage("tts");
		if (recordTranscript)
			useChatStore.getState().addMessage({ role: "assistant", content: text });
		return sync.generation;
	}

	/** Speech never started for this turn; drop the voice indicator. */
	function endFailedProactiveTts(generation: number): void {
		const sync = ttsTextSyncRef.current;
		if (!sync.active || sync.generation !== generation) return;
		clearVoiceTailTimer();
		sync.active = false;
		sync.pending = 0;
		setOutputStage(null);
	}

	/**
	 * One sentence has been handed to the voice pipeline. The returned callback
	 * runs when that sentence actually starts playing.
	 *
	 * #571 — this used to also decide when the matching text became visible.
	 * It no longer touches the transcript: text is already on screen. What is
	 * left is the count of sentences not yet spoken, which drives the voice
	 * progress chip and the cancel button.
	 */
	function reserveTtsSentence(_sentence: string): () => void {
		const sync = ttsTextSyncRef.current;
		if (!sync.active) return () => {};
		const generation = sync.generation;
		sync.pending++;
		setOutputStage("tts");
		let settled = false;
		return () => {
			if (settled) return;
			settled = true;
			const current = ttsTextSyncRef.current;
			if (!current.active || current.generation !== generation) return;
			current.pending = Math.max(0, current.pending - 1);
			if (current.pending === 0) setOutputStage(null);
			if (current.llmFinished && current.pending === 0) {
				clearVoiceTailTimer();
				commitStrandedCanonical(); // #513
				current.active = false;
				setOutputStage(null);
			}
		};
	}

	// #513 — 좌초 방어 벨트: 동기화가 끝날 때 store 의 마지막 assistant 메시지가 비어 있는데
	//        canonical 본문이 있으면 canonical 을 확정 기록한다(조기완결 잔재 회수 — 어떤 경로로
	//        좌초했든 사용자 화면에서 대화가 사라지지 않게 하는 최후 방어).
	function commitStrandedCanonical(): void {
		const canonical = ttsTextSyncRef.current.canonical;
		if (!canonical.trim()) return;
		const store = useChatStore.getState();
		const last = store.messages.at(-1);
		if (last && last.role === "assistant" && !last.content.trim()) {
			Logger.warn(
				"ChatArea",
				"Committing stranded reply text to store (#513)",
				{
					length: canonical.length,
				},
			);
			store.updateLastMessage("assistant", canonical);
		}
	}

	function deferCostEntry(entry: CostEntry): void {
		const previous = pendingCostRef.current;
		pendingCostRef.current = previous
			? {
					inputTokens: previous.inputTokens + entry.inputTokens,
					outputTokens: previous.outputTokens + entry.outputTokens,
					cost: previous.cost + entry.cost,
					provider: entry.provider,
					model: entry.model,
				}
			: entry;
	}

	function commitPendingCost(): void {
		const pending = pendingCostRef.current;
		if (!pending) return;
		pendingCostRef.current = null;
		useChatStore.getState().addCostEntry(pending);
	}

	function finishStreamingWithVoiceTail(terminal = true): void {
		const store = useChatStore.getState();
		const wasStreaming = store.isStreaming;
		if (wasStreaming) {
			store.finishStreaming();
		} else if (store.streamingContent.trim().length > 0) {
			const stranded = store.streamingContent;
			useChatStore.setState({
				streamingContent: "",
				streamingThinking: "",
				streamingToolCalls: [],
				streamingToolBoundaryPending: false,
			});
			useChatStore.getState().addMessage({
				role: "assistant",
				content: stranded,
			});
		}
		// Usage entries arrive before or alongside the terminal chunk. Commit only
		// after finishStreaming creates the assistant message so tool-round costs
		// attach to the final visible reply.
		commitPendingCost();
		const sync = ttsTextSyncRef.current;
		if (!sync.active) {
			if (
				terminal &&
				!useChatStore.getState().isStreaming &&
				!ttsPlayingRef.current
			) {
				clearVoiceTailTimer();
				commitStrandedCanonical();
				setOutputStage(null);
			}
			return;
		}
		if (terminal) sync.llmFinished = true;
		// #520 — 대기 중인 문장이 없어도 워밍업 홀드가 열려 있으면 음성은 오는
		// 중이다. 콜드 엔진에서는 합성이 아직 한 문장도 내놓지 못한 상태가
		// 정상이므로 여기서 표시를 즉시 내리면 곧 다시 켜진다. 본문은 이미
		// 화면에 있으므로(#571) 이 대기는 텍스트를 붙잡지 않는다.
		if (terminal && sync.pending === 0 && !voiceModelPreparingRef.current) {
			clearVoiceTailTimer();
			commitStrandedCanonical(); // #513
			sync.active = false;
			setOutputStage(null);
			return;
		}
		if (terminal) {
			armVoiceTailRelease(sync.generation);
		}
	}

	// #520/#571 — 음성이 영영 오지 않아도 진행 표시가 남아 있지 않게 한다.
	// 판정은 lib/tts/reveal-guard 가 소유한다. 이 타이머가 정하는 것은 표시뿐이며,
	// 본문은 이 경로와 무관하게 이미 그려져 있다.
	function armVoiceTailRelease(
		generation: number,
		deadlineMs = Date.now() + TTS_VOICE_TAIL_MAX_MS,
	): void {
		clearVoiceTailTimer();
		ttsVoiceTailTimerRef.current = setTimeout(() => {
			ttsVoiceTailTimerRef.current = null;
			const current = ttsTextSyncRef.current;
			const timedOut =
				voiceModelPreparingRef.current && Date.now() >= deadlineMs;
			const decision = decideVoiceTailRelease({
				active: current.active,
				armedGeneration: generation,
				currentGeneration: current.generation,
				llmFinished: current.llmFinished,
				warmingHold: timedOut ? false : voiceModelPreparingRef.current,
			});
			if (decision.action === "stop") {
				if (
					current.generation === generation &&
					!useChatStore.getState().isStreaming &&
					!ttsPlayingRef.current
				) {
					setOutputStage(null);
				}
				return;
			}
			if (decision.action === "rearm") {
				armVoiceTailRelease(generation, deadlineMs);
				return;
			}
			if (timedOut) {
				voiceModelPreparingRef.current = false;
				setVoiceModelPreparing(false);
			}
			commitStrandedCanonical(); // #513
			current.active = false;
			current.pending = 0;
			setOutputStage(null);
		}, TTS_VOICE_TAIL_MS);
	}

	function initializeSpeechTts(config: AppConfig): void {
		if (!audioQueueRef.current) {
			audioQueueRef.current = new AudioQueue({
				outputDeviceId: config.ttsOutputDeviceId || undefined,
				measureSpeech: () => Boolean(getWebVrmLipSyncSink()),
				onPlaybackStart: () => {
					if (activeSlidePresenterSpeechRef.current?.appId) activeSlidePresenterSpeechRef.current.started = true;
					useAvatarStore.getState().setSpeaking(true);
					ttsPlayingRef.current = true;
					setTtsPlaying(true);
					useCascadeAvatarStore.getState().renderer?.setSpeakingVisual(true);
					if (sttCooldownTimerRef.current) {
						clearTimeout(sttCooldownTimerRef.current);
						sttCooldownTimerRef.current = null;
					}
					if (pipelineActiveRef.current) {
						try {
							if (
								shouldPauseSttForTts(
									activeSpeechActivityRef.current !== null,
									resolveVoiceBargeInEnabled(loadConfig()),
								)
							) {
								sttPauseRef.current?.();
							}
						} catch {
							// 마이크 정지 실패 = 비치명 (2차 텍스트 필터가 방어)
						}
					}
				},
				onPlaybackEnd: () => {
					useAvatarStore.getState().setSpeaking(false);
					ttsPlayingRef.current = false;
					setTtsPlaying(false);
					// Phase2: TTS 턴 종료 — 꼬리 쿨다운은 새 후보로 판단한다.
					resetSttBargeInCandidate();
					useCascadeAvatarStore.getState().renderer?.setSpeakingVisual(false);
					settleAvatarEmotionIfIdle();
					if (pipelineActiveRef.current) {
						ttsCooldownUntilRef.current = Date.now() + 1000;
						setSttState("initializing");
						if (sttCooldownTimerRef.current)
							clearTimeout(sttCooldownTimerRef.current);
						sttCooldownTimerRef.current = setTimeout(() => {
							sttCooldownTimerRef.current = null;
							if (
								!pipelineActiveRef.current ||
								ttsPlayingRef.current ||
								audioQueueRef.current?.isActive
							)
								return;
							setSttState("listening");
							try {
								sttResumeRef.current?.();
							} catch {
								// 재개 실패 = 다음 발화 토글로 복구 가능
							}
						}, 1000);
					}
				},
			});
		}
		const resolvedNaiaKey =
			config.naiaKey ||
			(isWebMode() && typeof localStorage !== "undefined"
				? localStorage.getItem("naia-remote-key")?.trim() || undefined
				: undefined);
		sentenceChunkerRef.current = new SentenceChunker(ttsChunkerOptions);
		const effectiveTtsProvider = resolveEffectiveTtsProvider(
			config,
			resolvedNaiaKey,
		);
		pipelineVoiceConfigRef.current = {
			voice:
				effectiveTtsProvider === "naia-local-bridge"
					? getLocalRefAudioB64()
						? "naia-current"
						: config.voiceRefUrl
							? naiaLocalVoiceId(config.voiceRefUrl)
							: (config.ttsVoice || "default")
					: resolveTtsVoiceId({
							...config,
							ttsProvider: effectiveTtsProvider,
						}),
			ttsProvider: effectiveTtsProvider,
			// #512 관측
			localVoiceEnabled: config.localVoiceEnabled === true,
			ttsApiKey: undefined,
			naiaKey: resolvedNaiaKey,
			gatewayUrl: LAB_GATEWAY_URL,
			vllmHost: config.vllmHost ?? DEFAULT_VLLM_HOST,
			vllmTtsHost: config.vllmTtsHost,
		};
	}

	// Warm canonical speech assets (speech/atlas.bin, etc.) immediately when the avatar renderer is ready.
	useEffect(() => {
		if (isNarrowPortraitScreen()) return;
		let speechWarmed = false;
		const runWarmSpeechAssets = (
			renderer: ReturnType<typeof useCascadeAvatarStore.getState>["renderer"],
		): boolean => {
			if (speechWarmed || !renderer?.warmSpeechAssets) return false;
			speechWarmed = true;
			void renderer.warmSpeechAssets();
			return true;
		};
		if (runWarmSpeechAssets(useCascadeAvatarStore.getState().renderer)) {
			return;
		}
		const unsubWarmRenderer = useCascadeAvatarStore.subscribe((state) => {
			if (runWarmSpeechAssets(state.renderer)) {
				unsubWarmRenderer();
			}
		});
		return () => {
			unsubWarmRenderer();
		};
	}, []);

	// The entry gesture authorizes this greeting. Consume synchronously before
	// any await so StrictMode cannot speak twice; use the shared TTS/avatar lane.
	useEffect(() => {
		if (!isKioskDemo() || !consumeKioskGreeting()) return;
		recordKioskVisitActivity();
		const config = loadConfig();
		if (!config) return;
		Logger.debug("ChatArea", "kiosk greeting entered TTS pipeline");
		const greeting = t("kiosk.demoGreeting");
		const initialMessages = useChatStore.getState().messages;
		if (initialMessages.length === 1 && initialMessages[0].content === KIOSK_DEMO_GREETING && greeting !== KIOSK_DEMO_GREETING) {
			useChatStore.getState().setMessages([{ ...initialMessages[0], content: greeting }]);
		}
		if (
			!useChatStore
				.getState()
				.messages.some(
					(m) => m.role === "assistant" && m.content === greeting,
				)
		) {
			useChatStore
				.getState()
				.addMessage({ role: "assistant", content: greeting });
		}
		initializeSpeechTts(config);
		// The wave clip cannot move the mouth and a mouth plan cuts a running
		// gesture, so the wave starts once the voice is ready and the sound is
		// held until it ends (wave → speak). Without a mouth plan (plan 400,
		// late assets) or without a voice, the wave just plays alongside.
		let greetingWave: Promise<void> | null = null;
		let greetingWaveTimer: ReturnType<typeof setTimeout> | null = null;
		const playGreetingWave = (): Promise<void> => {
			greetingWave ??= new Promise<void>((resolve) => {
				const renderer = useCascadeAvatarStore.getState().renderer;
				const done = () => {
					if (greetingWaveTimer) clearTimeout(greetingWaveTimer);
					greetingWaveTimer = null;
					resolve();
				};
				greetingWaveTimer = setTimeout(done, KIOSK_GREETING_WAVE_LIMIT_MS);
				const withGreeting = renderer as
					| (typeof renderer & {
							playGreetingAction?: (options?: {
								onEnded?: () => void;
							}) => Promise<string | null>;
					  })
					| null;
				if (typeof withGreeting?.playGreetingAction === "function") {
					void withGreeting.playGreetingAction({ onEnded: done }).then(
						(key) => {
							if (!key) done();
						},
						done,
					);
				} else if (renderer) {
					void getCameraActions().playAction("greeting").then(done, done);
				} else {
					done();
				}
			});
			return greetingWave;
		};
		const greetingPieces = isNarrowPortraitScreen()
			? splitSlideNarration(greeting)
			: [greeting];
		for (let i = 0; i < greetingPieces.length; i++) {
			sentencePipelineRef.current?.sendSentence(
				greetingPieces[i]!,
				i === 0
					? {
							beforePlayback: async ({ speechPlanReady }) => {
								const waved = playGreetingWave();
								if (await speechPlanReady) await waved;
							},
							onPlaybackStarted: () => void playGreetingWave(),
							onSentenceSettled: (outcome) => {
								if (outcome !== "cancelled") void playGreetingWave();
							},
						}
					: undefined,
			);
		}
		finishLocalVoicePrebuffer();
		return () => {
			if (sentencePipelineRef.current?.hasActiveRequests()) {
				requestKioskGreeting();
			}
			if (greetingWaveTimer) clearTimeout(greetingWaveTimer);
		};
	}, []);

	// Slides requests narration but never synthesizes or plays audio itself.
	// This bridge is the only presentation entry into the Shell TTS pipeline.
	useEffect(() => {
		let disposed = false;
		const handleSpeak = (event: Event) => {
			const detail = (event as CustomEvent<SlidePresenterSpeechRequest & { appId?: string }>).detail;
			if (
				!detail?.requestId ||
				!Number.isSafeInteger(detail.generation) ||
				!Number.isSafeInteger(detail.page) ||
				!detail.text?.trim()
			) {
				return;
			}
			if (!detail.appId && invalidSlideSpeechGenerationsRef.current.has(detail.generation)) {
				Logger.debug("ChatArea", "ignored stale slide narration generation", {
					generation: detail.generation,
					page: detail.page,
				});
				return;
			}
			interruptTts(detail.prefetchId);
			activeSlidePresenterSpeechRef.current = detail;
			if (detail.prefetchId)
				activeSlidePrefetchIdsRef.current.add(detail.prefetchId);
			queuedSlidePrefetchRef.current = detail.nextPrefetch
				? {
						sourceRequestId: detail.requestId,
						...detail.nextPrefetch,
						started: false,
						cancelled: false,
					}
				: null;
			if (detail.nextPrefetch)
				activeSlidePrefetchIdsRef.current.add(detail.nextPrefetch.id);
			void (async () => {
				for (
					let attempt = 0;
					currentRequestId.current && attempt < 100;
					attempt++
				) {
					await new Promise((resolve) => setTimeout(resolve, 100));
					if (
						activeSlidePresenterSpeechRef.current?.requestId !==
						detail.requestId
					)
						return;
				}
				if (
					disposed ||
					activeSlidePresenterSpeechRef.current?.requestId !== detail.requestId
				)
					return;
				if (currentRequestId.current) {
					settleSlidePresenterSpeech("failed", "chat_busy");
					return;
				}
				const config = await loadConfigWithSecrets();
				if (activeSlidePresenterSpeechRef.current !== detail) return;
				const isSlidePresenter =
					!detail.appId || detail.appId === "land.naia.slides";
				if (!isSlidePresenter && (!config || config.ttsEnabled !== true)) {
					settleSlidePresenterSpeech("failed", "tts_disabled");
					return;
				}
				const effectiveConfig: AppConfig = isSlidePresenter
					? ({
							...(config ?? { apiKey: "" }),
							ttsEnabled: true,
						} as AppConfig)
					: (config as AppConfig);
				initializeSpeechTts(effectiveConfig);
				beginProactiveTtsTextSync(detail.text.trim());
				// 2026-09-11: 슬라이드 낭독문은 한 장 전체가 한 요청으로 들어와 첫 소리까지
				// 장 전체 합성 시간을 기다렸다(로컬 VoxCPM2 RTF 0.48 → 8~50초 무음). 채팅 경로처럼
				// 조각으로 나눠 순서대로 넣으면 첫 조각부터 재생된다. 조각 단위는
				// VITE_NAIA_SLIDES_TTS_CHUNK = word | phrase | sentence (기본 sentence).
				const pieces = splitSlideNarration(detail.text.trim());
				slideSpeechProgressRef.current = {
					requestId: detail.requestId,
					total: pieces.length,
					settled: new Set(),
				};
				if (pieces.length === 0) {
					settleSlidePresenterSpeech("finished");
					return;
				}
				const prepareNextPageSpeechStage = () => {
					const pending = queuedSlidePrefetchRef.current;
					if (
						!pending ||
						pending.cancelled ||
						!pending.started ||
						activeSlidePresenterSpeechRef.current?.requestId !==
							pending.sourceRequestId
					)
						return;
					void sentencePipelineRef.current?.preparePrefetchedSpeechTiming(
						`${pending.id}/0`,
					);
				};
				for (let index = 0; index < pieces.length; index++) {
					const lastSentencePlaybackStarted =
						index === pieces.length - 1
							? prepareNextPageSpeechStage
							: undefined;
					sendSentenceToTts(
						pieces[index],
						detail.prefetchId ? `${detail.prefetchId}/${index}` : undefined,
						{
							onSentenceSettled: (outcome) =>
								settleSlideNarrationSentence(detail.requestId, index, outcome),
							onPlaybackStarted: lastSentencePlaybackStarted,
						},
					);
				}
				finishLocalVoicePrebuffer();
				Logger.info("ChatArea", "slide narration entered TTS pipeline", {
					page: detail.page,
					generation: detail.generation,
					characters: detail.text.trim().length,
				});
			})().catch((error) => {
				if (
					activeSlidePresenterSpeechRef.current?.requestId === detail.requestId
				) {
					Logger.warn("ChatArea", "App narration failed", {
						error: String(error),
					});
					settleSlidePresenterSpeech("failed", t("apps.speechFailed"));
				}
			});
		};
		const handleCancel = (event: Event) => {
			const detail = (
				event as CustomEvent<{
					appId?: string;
					requestId?: string;
					generation?: number;
					prefetchId?: string;
					invalidateGeneration?: boolean;
				}>
			).detail;
			const installed = event.type === INSTALLED_APP_CANCEL_EVENT;
			if (installed && activeSlidePresenterSpeechRef.current?.appId !== detail?.appId) return;
			if (!installed && activeSlidePresenterSpeechRef.current?.appId) return;
			if (detail?.prefetchId) {
				sentencePipelineRef.current?.cancelPrefetch(detail.prefetchId);
				activeSlidePrefetchIdsRef.current.delete(detail.prefetchId);
				const pending = queuedSlidePrefetchRef.current;
				if (pending?.id === detail.prefetchId) {
					pending.cancelled = true;
					queuedSlidePrefetchRef.current = null;
				}
			}
			if (
				!installed && (detail?.invalidateGeneration === true ||
				detail?.requestId)
			) {
				const invalidGeneration = detail.generation;
				if (invalidGeneration != null) {
					invalidSlideSpeechGenerationsRef.current.add(invalidGeneration);
					while (invalidSlideSpeechGenerationsRef.current.size > 128) {
						const oldest = invalidSlideSpeechGenerationsRef.current.values().next()
							.value;
						if (oldest === undefined) break;
						invalidSlideSpeechGenerationsRef.current.delete(oldest);
					}
				}
			}
			const active = activeSlidePresenterSpeechRef.current;
			if (!active || active.appId !== detail?.appId) return;
			if (!installed && !detail?.requestId && detail?.invalidateGeneration !== true)
				return;
			if (detail?.requestId && detail.requestId !== active.requestId) return;
			if (detail?.generation != null && detail.generation !== active.generation)
				return;
			interruptTts();
		};
		window.addEventListener(SLIDE_PRESENTER_SPEAK_EVENT, handleSpeak);
		window.addEventListener(INSTALLED_APP_SPEAK_EVENT, handleSpeak);
		window.addEventListener(INSTALLED_APP_CANCEL_EVENT, handleCancel);
		window.addEventListener(SLIDE_PRESENTER_CANCEL_EVENT, handleCancel);
		return () => {
			disposed = true;
			window.removeEventListener(SLIDE_PRESENTER_SPEAK_EVENT, handleSpeak);
			window.removeEventListener(INSTALLED_APP_SPEAK_EVENT, handleSpeak);
			window.removeEventListener(INSTALLED_APP_CANCEL_EVENT, handleCancel);
			window.removeEventListener(SLIDE_PRESENTER_CANCEL_EVENT, handleCancel);
			if (
				activeSlidePresenterSpeechRef.current ||
				activeSlidePrefetchIdsRef.current.size > 0
			)
				interruptTts();
		};
	}, []);

	// Configure the explicitly persisted opt-in profile and consume its
	// request-independent activity stream. Ordinary chat listeners deliberately
	// ignore these events because their requestId is not the active turn.
	useEffect(() => {
		let disposed = false;
		let unlisten: (() => void) | undefined;
		const configurePersistedProfile = async (config: AppConfig) => {
			const profile = config.proactiveSpeechProfile ?? "disabled";
			const permitted = config.proactiveSpeechPermitted === true;
			const settings = normalizeProactiveSpeechSettings({
				profile: permitted ? profile : "disabled",
				idleMs: config.proactiveSpeechIdleMs,
				intervalMs: config.proactiveSpeechIntervalMs,
				timezone: config.proactiveSpeechTimezone ?? "UTC",
				bgmAutoPlay: config.proactiveSpeechBgmAutoPlay,
				weatherConsented: config.proactiveSpeechWeatherConsented,
				weatherLatitude: config.proactiveSpeechWeatherLatitude,
				weatherLongitude: config.proactiveSpeechWeatherLongitude,
				knowledgeScope: config.proactiveSpeechKnowledgeScope,
			});
			return configureSpeechProfile(toSpeechProfileCommandInput(settings));
		};
		void loadConfigWithSecrets().then((config) => {
			if (!config || disposed) return;
			void configurePersistedProfile(config);
		});
		const retireActiveSpeech = () => {
			acceptSpeechActivitiesRef.current = false;
			interruptTts();
			const active = activeSpeechActivityRef.current;
			if (active) retiredSpeechActivityIdsRef.current.add(active.activityId);
			activeSpeechActivityRef.current = null;
			setCurrentSpeechActivityId(undefined);
			window.dispatchEvent(
				new CustomEvent("naia-proactive-activity-state", {
					detail: { active: false },
				}),
			);
		};
		const handlePermissionChange = (event: Event) => {
			const permitted =
				(event as CustomEvent<{ permitted?: boolean }>).detail?.permitted ===
				true;
			void (async () => {
				const config = await loadConfigWithSecrets();
				if (!config || disposed) return;
				if (!permitted) {
					const active = activeSpeechActivityRef.current;
					retireActiveSpeech();
					if (active) await controlSpeechActivity("stop", active.activityId);
				}
				await configurePersistedProfile({
					...config,
					proactiveSpeechPermitted: permitted,
				});
			})();
		};
		window.addEventListener(
			"naia-proactive-profile-changing",
			retireActiveSpeech,
		);
		window.addEventListener(
			"naia-proactive-permission-change",
			handlePermissionChange,
		);
		const acceptConfiguredProfile = (event: Event) => {
			const detail = (
				event as CustomEvent<{
					ok?: boolean;
					subscriptionEpoch?: number;
				}>
			).detail;
			const epoch = Number(detail?.subscriptionEpoch);
			if (detail?.ok === true && Number.isSafeInteger(epoch) && epoch >= 0) {
				speechActivitySubscriptionEpochRef.current = epoch;
				acceptSpeechActivitiesRef.current = true;
			}
		};
		window.addEventListener(
			"naia-proactive-profile-configured",
			acceptConfiguredProfile,
		);
		const handleProactiveAgentResponse = (event: { payload: string }) => {
			let chunk: Record<string, unknown>;
			try {
				const raw =
					typeof event.payload === "string"
						? event.payload
						: JSON.stringify(event.payload);
				chunk = JSON.parse(raw) as Record<string, unknown>;
			} catch {
				return;
			}
			if (
				chunk.type === "log_entry" &&
				chunk.level === "ollama_thinking_unsupported"
			) {
				const status = parseOllamaThinkingUnsupportedMessage(chunk.message);
				if (status) recordOllamaThinkingUnsupportedStatus(status);
			}
			if (typeof chunk.activityId !== "string") return;
			if (
				!["app_tool_call", "text", "finish", "error"].includes(
					String(chunk.type),
				)
			) {
				return;
			}
			const activityId = chunk.activityId;
			const subscriptionEpoch = Number(chunk.subscriptionEpoch ?? 0);
			const profileGeneration = Number(chunk.profileGeneration ?? 0);
			const active = activeSpeechActivityRef.current;
			if (!acceptSpeechActivitiesRef.current) return;
			// A profile save retires the old stream before its final Configure ACK
			// reaches this WebView. A newer epoch is therefore authoritative and may
			// arrive first; accept it and advance the fence. Older activity remains
			// rejected, so a late pre-save stream can never reclaim the voice lane.
			if (subscriptionEpoch < speechActivitySubscriptionEpochRef.current)
				return;
			if (subscriptionEpoch > speechActivitySubscriptionEpochRef.current) {
				speechActivitySubscriptionEpochRef.current = subscriptionEpoch;
			}
			if (retiredSpeechActivityIdsRef.current.has(activityId)) return;
			if (active && profileGeneration < active.profileGeneration) return;
			if (active && active.activityId !== activityId) {
				retiredSpeechActivityIdsRef.current.add(active.activityId);
				if (retiredSpeechActivityIdsRef.current.size > 100) {
					const oldest = retiredSpeechActivityIdsRef.current
						.values()
						.next().value;
					if (oldest) retiredSpeechActivityIdsRef.current.delete(oldest);
				}
			}
			activeSpeechActivityRef.current = { activityId, profileGeneration };
			setCurrentSpeechActivityId(activityId);
			window.dispatchEvent(
				new CustomEvent("naia-proactive-activity-state", {
					detail: { active: true, activityId },
				}),
			);
			// A direct Live/omni model would answer visitor audio outside the
			// exhibition KB/privacy path. Proactive profiles therefore own the
			// voice lane; pipeline STT remains available for grounded questions.
			if (!pipelineActiveRef.current && voiceSessionRef.current) {
				voiceCancelledRef.current = true;
				audioPlayerRef.current?.clear();
				micStreamRef.current?.stop();
				voiceSessionRef.current.disconnect();
			}

			if (
				chunk.type === "app_tool_call" &&
				typeof chunk.requestId === "string" &&
				typeof chunk.toolCallId === "string" &&
				typeof chunk.toolName === "string"
			) {
				dispatchAppToolCall({
					requestId: chunk.requestId,
					toolCallId: chunk.toolCallId,
					toolName: chunk.toolName,
					args: (chunk.args as Record<string, unknown>) ?? {},
					activityId,
				});
				return;
			}
			if (
				chunk.type === "text" &&
				typeof chunk.text === "string" &&
				chunk.text.trim()
			) {
				// DJ keeps its activity alive when a normal chat cannot yield it.
				// Never let proactive text reset/share the ordinary chat TTS lane.
				if (currentRequestId.current) return;
				const text = chunk.text.trim();
				const cachedConfig = loadConfig();
				const shouldSpeak = canSpeakProactiveText({
					currentRequestId: currentRequestId.current,
					activeActivityId: activeSpeechActivityRef.current?.activityId,
					eventActivityId: activityId,
					ttsEnabled: cachedConfig?.ttsEnabled === true,
				});
				if (!shouldSpeak) {
					useChatStore
						.getState()
						.addMessage({ role: "assistant", content: text });
					return;
				}
				const ttsGeneration = beginProactiveTtsTextSync(text);
				// Capture eligibility before awaiting DPAPI/API-key hydration. A normal
				// activity finish closes the producer but must not cancel speech that was
				// already accepted. Barge-in/profile changes invalidate the generation.
				void loadConfigWithSecrets()
					.then((config) => {
						if (
							!config ||
							ttsTextSyncRef.current.generation !== ttsGeneration ||
							!ttsTextSyncRef.current.active
						) {
							if (!config) endFailedProactiveTts(ttsGeneration);
							return;
						}
						initializeSpeechTts(config);
						const chunker = sentenceChunkerRef.current;
						if (!chunker) {
							endFailedProactiveTts(ttsGeneration);
							return;
						}
						const sentences = chunker.feed(text);
						const remaining = chunker.flush();
						for (const sentence of sentences) sendSentenceToTts(sentence);
						if (remaining) sendSentenceToTts(remaining);
						finishLocalVoicePrebuffer();
						if (sentences.length === 0 && !remaining) {
							endFailedProactiveTts(ttsGeneration);
						}
					})
					.catch(() => endFailedProactiveTts(ttsGeneration));
				return;
			}
			// `finish` closes one streamed turn, not the owning long-lived speech
			// activity. Tool results can legitimately continue the same activity
			// (Radio DJ play -> observed status -> announcement), so retiring here
			// drops those follow-up calls. Explicit stop/profile changes, a newer
			// activity, or an error remain the authoritative retirement boundaries.
			if (chunk.type === "finish") return;
			if (chunk.type === "error") {
				if (activeSpeechActivityRef.current?.activityId === activityId) {
					retiredSpeechActivityIdsRef.current.add(activityId);
					activeSpeechActivityRef.current = null;
					setCurrentSpeechActivityId(undefined);
					window.dispatchEvent(
						new CustomEvent("naia-proactive-activity-state", {
							detail: { active: false },
						}),
					);
				}
			}
		};
		void listen<string>("agent_response", handleProactiveAgentResponse).then(
			(off) => {
				if (disposed) off();
				else unlisten = off;
			},
		);
		// [R6-H7] In MAS / desktop local-bridge mode, Tauri listen() does not receive
		// in-app emitWebEvent("agent_response", ...), so subscribe alongside Tauri listen().
		const unsubWebAgentResponse = !isWebMode()
			? subscribeWebEvent<string>(
					"agent_response",
					handleProactiveAgentResponse,
				)
			: null;
		return () => {
			disposed = true;
			unlisten?.();
			unsubWebAgentResponse?.();
			window.removeEventListener(
				"naia-proactive-profile-changing",
				retireActiveSpeech,
			);
			window.removeEventListener(
				"naia-proactive-profile-configured",
				acceptConfiguredProfile,
			);
			window.removeEventListener(
				"naia-proactive-permission-change",
				handlePermissionChange,
			);
		};
	}, []);

	const [kioskLocalAnswer, setKioskLocalAnswer] = useState(() =>
		isKioskLocalAnswerEnabled(),
	);
	const [kioskLocalNotice, setKioskLocalNotice] = useState<string | null>(null);
	const [kioskLocalConfirmOpen, setKioskLocalConfirmOpen] = useState(false);
	// null = not probed yet, true = this browser has a WebGPU adapter.
	const [kioskWebGpuReady, setKioskWebGpuReady] = useState<boolean | null>(
		null,
	);

	useEffect(() => {
		if (!isKioskDemo()) return;
		let cancelled = false;
		void checkWebGpu(readNavigatorGpu()).then((result) => {
			if (!cancelled) setKioskWebGpuReady(result.ok);
		});
		return () => {
			cancelled = true;
		};
	}, []);

	async function handleKioskLocalAnswerToggle() {
		if (!isKioskDemo()) return;
		if (kioskLocalAnswer) {
			setKioskLocalConfirmOpen(false);
			setKioskLocalAnswerEnabled(false);
			setKioskLocalAnswer(false);
			setKioskLocalNotice(null);
			useChatStore.getState().setProvider(KIOSK_DEMO_LLM_PROVIDER);
			const current = loadConfig();
			if (current) {
				saveConfig(applyKioskDemoMainModel(current));
			}
			getStartableAgentBridge().start({ model: null });
			return;
		}
		const gpu = readNavigatorGpu();
		const gpuResult = await checkWebGpu(gpu);
		setKioskWebGpuReady(gpuResult.ok);
		if (!gpuResult.ok) {
			setKioskLocalConfirmOpen(false);
			setKioskLocalAnswerEnabled(false);
			setKioskLocalAnswer(false);
			setKioskLocalNotice(t("hardkoG1a.chat.webGpuFallback"));
			return;
		}
		setKioskLocalNotice(null);
		setKioskLocalConfirmOpen(true);
	}

	async function handleConfirmKioskLocalAnswer() {
		if (!isKioskDemo()) return;
		setKioskLocalConfirmOpen(false);
		const gpu = readNavigatorGpu();
		const gpuResult = await checkWebGpu(gpu);
		setKioskWebGpuReady(gpuResult.ok);
		if (!gpuResult.ok) {
			setKioskLocalAnswerEnabled(false);
			setKioskLocalAnswer(false);
			setKioskLocalNotice(t("hardkoG1a.chat.webGpuFallback"));
			return;
		}
		setKioskLocalNotice(null);
		setKioskLocalAnswerEnabled(true);
		setKioskLocalAnswer(true);
		useChatStore.getState().setProvider("webllm");
		const current = loadConfig();
		if (current) {
			saveConfig(
				applyKioskDemoMainModel({
					...current,
					provider: "webllm",
					model: WEB_LLM_MODEL_ID,
					llmRoles: {
						...current.llmRoles,
						main: {
							...(current.llmRoles?.main ?? {}),
							provider: "webllm",
							model: WEB_LLM_MODEL_ID,
							thinkingLevel: KIOSK_DEMO_THINKING_LEVEL,
						},
					},
				}),
			);
		}
		await startWebModel({
			gpu,
			storage: getSafeLocalStorage(),
			engineKind: import.meta.env.VITE_NAIA_WEB_LLM,
			buildModel: import.meta.env.VITE_NAIA_WEB_LLM_MODEL,
			bridge: getStartableAgentBridge(),
		});
	}

	function handleCancelKioskLocalAnswer() {
		setKioskLocalConfirmOpen(false);
	}

	function handleOpenKioskEvidenceFile(filePath: string) {
		useAppStore.getState().setActiveApp("workspace");
		openWebWorkspaceFile(filePath);
	}

	useEffect(() => {
		const start = () => {
			void handleNewConversation();
		};
		window.addEventListener("naia-character-new-conversation", start);
		return () =>
			window.removeEventListener("naia-character-new-conversation", start);
	}, []);

	async function handleNewConversation() {
		usage.record("chat.session.new", "chat");
		const store = useChatStore.getState();
		// Stop any TTS still reading the previous conversation.
		interruptTts();
		// Re-arm the local-voice-unavailable notice per conversation (chat mode has
		// no pipeline-start reset) so it surfaces once per conversation, not once
		// per app session — parity with the pipeline path's reset.
		sentencePipelineRef.current?.rearmLocalVoiceNotice();
		store.newConversation();
		if (typeof window !== "undefined") {
			window.dispatchEvent(new Event("naia-web-new-conversation"));
		}
		const greetingSession = useChatStore.getState().localSessionId;
		setGreetingPreparing(true);
		const greeting = useChatStore.getState().messages[0]?.content;
		const generation = ttsTextSyncRef.current.generation;
		// Use fresh secrets/voice after a card's linked theme has been persisted.
		void loadConfigWithSecrets()
			.then(async (config) => {
				// A theme config update can precede the new renderer's React effect.
				// Wait for that bundle rather than playing an old theme's authored clip.
				if (
					config?.ttsEnabled &&
					config.avatarProvider === "naia-video-avatar" &&
					config.uiPreferences?.b2cGreetingAutoplay !== false &&
					greeting
				) {
					const until = Date.now() + 3000;
					while (
						useCascadeAvatarStore.getState().renderer?.modelId !==
							config.nvaModel &&
						Date.now() < until
					) {
						if (
							ttsTextSyncRef.current.generation !== generation ||
							useCascadeAvatarStore.getState().nvaLoadError
						)
							break;
						await new Promise((resolve) => setTimeout(resolve, 25));
					}
				}
				if (
					!config ||
					config.ttsEnabled !== true ||
					config.uiPreferences?.b2cGreetingAutoplay === false ||
					loadConfig()?.uiPreferences?.b2cGreetingAutoplay === false ||
					loadConfig()?.nvaModel !== config.nvaModel ||
					!greeting ||
					useChatStore.getState().localSessionId !== greetingSession ||
					ttsTextSyncRef.current.generation !== generation ||
					useChatStore.getState().messages.length !== 1
				)
					return;
				initializeSpeechTts(config);
				beginProactiveTtsTextSync(greeting, false);
				// Preserve an exact authored utterance as a single canonical A/V clip.
				const renderer = useCascadeAvatarStore.getState().renderer;
				const pieces =
					(!renderer?.modelId || renderer.modelId === config.nvaModel) &&
					renderer?.hasAuthoredClip?.(greeting)
						? [greeting]
						: splitSlideNarration(greeting);
				for (const piece of pieces) sendSentenceToTts(piece);
				finishLocalVoicePrebuffer();
			})
			.catch(() => Logger.warn("ChatArea", "card greeting voice unavailable"))
			.finally(() => {
				if (useChatStore.getState().localSessionId === greetingSession)
					setGreetingPreparing(false);
			});

		// Reset Gateway session and set local session ID
		try {
			await resetGatewaySession();
			useChatStore.getState().setSessionId("agent:main:main");
			Logger.info("ChatArea", "New conversation started via Gateway");
		} catch (err) {
			Logger.warn("ChatArea", "Failed to reset Gateway session", {
				error: String(err),
			});
		}
	}

	async function handleKioskTurnFailure(
		retryText: string,
		installedAppTurn: boolean,
	): Promise<void> {
		if (typeof verifyKioskDemoWebAuth === "function") {
			try {
				const v = await verifyKioskDemoWebAuth();
				if (!v.ok && v.reason === "unavailable") {
					notifyKioskDemoUnavailable();
					return;
				}
			} catch {
				// Balance lookup failed -> do not pause; proceed to 1x retry / chat error message
			}
		}
		if (!kioskAutoRetriedRef.current && retryText) {
			kioskAutoRetriedRef.current = true;
			await handleSend(retryText, installedAppTurn, true);
			return;
		}
		kioskAutoRetriedRef.current = false;
		useChatStore.getState().addMessage({
			role: "assistant",
			content: t("hardkoG1a.chat.replyRetry"),
		});
	}

	async function handleWebBgmChatTurn(rawText: string): Promise<boolean> {
		if (!usesWebAgentCore()) return false;
		const bgmArgs = classifyWebBgmIntent(rawText);
		if (!bgmArgs) return false;
		const store = useChatStore.getState();
		store.addMessage({ role: "user", content: rawText });
		const toolCallId = `bgm-${Date.now()}`;
		store.startStreaming();
		store.addStreamingToolUse(toolCallId, SKILL_YOUTUBE_BGM.name, bgmArgs);
		let output: string;
		let ok = true;
		try {
			output = await executeBgmSkill(bgmArgs);
			ok = !output.startsWith("Error:");
			if (ok) {
				try {
					if ((JSON.parse(output) as { ok?: unknown }).ok === false) ok = false;
				} catch {
					// Plain-text outputs are success messages.
				}
			}
		} catch (err) {
			output = `Error: ${String(err)}`;
			ok = false;
		}
		useChatStore.getState().updateStreamingToolResult(toolCallId, ok, output);
		const action = String(bgmArgs.action ?? "play");
		// 결과가 가리키는 곡 제목을 쓴다 — 지금 재생 중인 곡 제목은 낡았을 수 있다.
		const trackTitle =
			resolveBgmToolResultTrackTitle(output) || t("bgm.defaultYouTubeTrack");
		const replyText = !ok
			? t("hardkoG1a.chat.youtubeFailed")
			: action === "stop" || action === "pause"
				? t("hardkoG1a.chat.youtubeStopped")
				: action === "resume"
					? t("hardkoG1a.chat.youtubeResumed", { track: trackTitle })
					: action === "next" || action === "prev"
						? t("hardkoG1a.chat.youtubeChanged", { track: trackTitle })
						: t("hardkoG1a.chat.youtubeStarted", { track: trackTitle });
		useChatStore.getState().appendStreamChunk(replyText);
		useChatStore.getState().finishStreaming();
		return true;
	}

	/** 보내는 중이거나 응답·음성이 이어지는 동안 직전과 같은 글이면 중복 전송이다. */
	function isDuplicateSend(text: string): boolean {
		if (sendingRef.current && sendingTextRef.current === text) return true;
		const queue = useChatStore.getState().messageQueue;
		if (queue.length > 0 && queue[queue.length - 1] === text) return true;
		// 응답 글이 끝났어도 음성을 만드는 중이면(재생 전) 아직 같은 차례로 본다.
		return (
			lastSentTextRef.current === text && (!isAvatarSpeechIdle() || ttsPlaying)
		);
	}

	const usageUserTurn = useRef<string | null>(null);
	async function handleSend(
		overrideText?: string,
		installedAppTurn = false,
		isKioskAutoRetry = false,
		fromQueue = false,
		queuedAttachments?: readonly PendingMultimodalAttachment[],
	) {
		const fromInput = overrideText === undefined;
		const rawInput = fromInput ? (inputRef.current?.value ?? input) : overrideText;
		const text = rawInput.trim();
		const attachedSnapshot =
			fromQueue && queuedAttachments
				? [...queuedAttachments]
				: fromInput && !installedAppTurn && !isKioskAutoRetry && !fromQueue
					? [...pendingAttachmentsRef.current]
					: [];
		if (!text && attachedSnapshot.length === 0) return;
		if (
			isWebMode() &&
			!isKioskDemo() &&
			!isKioskAutoRetry &&
			!installedAppTurn &&
			!fromQueue &&
			text !== KOREAN_E2E_GREETING
		) {
			const viaStarter = funnelStarterRef.current;
			funnelStarterRef.current = false;
			const funnelInputMode = viaStarter
				? "starter_card"
				: voiceMode !== "off"
					? "voice"
					: "text";
			const funnelModelKind =
				webProvider === "nextain"
					? "cloud"
					: webProvider === "webllm"
						? "webllm"
						: "local";
			const funnelHasWorkspace = webAdkStatus.phase === "ready";
			const funnelLocale = getLocale();
			void import("../lib/telemetry/funnel-telemetry")
				.then(({ trackFunnelEvent }) =>
					trackFunnelEvent(
						"funnel_first_prompt_sent",
						{
							input_mode: funnelInputMode,
							model_kind: funnelModelKind,
							has_workspace: funnelHasWorkspace,
							locale: funnelLocale,
						},
						{ oncePerSessionKey: "naia_funnel_first_prompt_v1" },
					),
				)
				.catch(() => {});
		}
		if (!fromQueue && !isKioskAutoRetry) {
			safeUnlockAudioContext();
		}
		const clearInput = () => {
			if (!fromInput) return;
			setInput("");
			if (inputRef.current) inputRef.current.value = "";
		};
		const activePendingApproval = chatApprovalManager.getActivePending();
		const canSubmitChatApproval =
			usesWebAgentCore() ||
			activePendingApproval?.sessionId === LOCAL_BRIDGE_APPROVAL_SESSION_ID ||
			APPROVAL_CODE_REGEX.test(text);
		if (
			canSubmitChatApproval &&
			fromInput &&
			!installedAppTurn &&
			!isKioskAutoRetry &&
			!fromQueue &&
			(activePendingApproval !== null ||
				APPROVAL_CODE_REGEX.test(text))
		) {
			const res = await chatApprovalManager.submitChatTurn({
				role: "user",
				text,
			});
			if (res.handled || chatApprovalManager.getActivePending() !== null) {
				// A plain follow-up typed while an approval card is pending is
				// not an approval attempt: keep it in the queue (stepC R41)
				// instead of dropping it. It is sent after the turn settles.
				if (!res.handled) {
					enqueueWithAttachments(text, attachedSnapshot);
					clearInput();
					if (attachedSnapshot.length > 0) {
						setPendingAttachments([]);
						setAttachmentError(null);
					}
					return;
				}
				clearInput();
				useChatStore.getState().addMessage({ role: "user", content: text });
				if (res.approved) {
					setApprovalNotice(
						`승인 코드(${res.approval?.code ?? ""})가 확인되어 실행을 진행합니다.`,
					);
				} else if (res.reason === "rejected") {
					setApprovalNotice("실행 승인이 거부되었습니다.");
				} else if (res.reason === "expired") {
					setApprovalNotice("승인 코드가 만료되어 실행이 취소되었습니다.");
				} else if (res.reason === "already_consumed") {
					setApprovalNotice("이미 사용된 승인 코드입니다.");
				} else if (res.reason === "cancelled") {
					setApprovalNotice("승인이 취소되어 실행이 중단되었습니다.");
				} else {
					setApprovalNotice(
						"승인 코드가 일치하지 않습니다. 표시된 코드를 정확히 입력하세요.",
					);
				}
				return;
			}
		}
		if (approvalNotice) {
			setApprovalNotice(null);
		}
		if (isKioskAutoRetry) {
			await runSendTurn(text, installedAppTurn, true);
			return;
		}
		if (isWebChatSendBlocked()) {
			if (installedAppTurn) {
				installedAppTurnRef.current = true;
				settleInstalledAppReply("", t("apps.requestBusy"));
			}
			return;
		}
		if (!fromQueue && attachedSnapshot.length === 0 && isDuplicateSend(text)) {
			Logger.debug("ChatArea", "drop duplicate send", { len: text.length });
			if (installedAppTurn) {
				installedAppTurnRef.current = true;
				settleInstalledAppReply("", t("apps.requestBusy"));
			}
			clearInput();
			return;
		}
		if (sendingRef.current) {
			// 앞 차례가 아직 보내지는 중: 다른 글은 줄에 넣어 앞 차례가 끝난 뒤 보낸다.
			if (installedAppTurn) {
				installedAppTurnRef.current = true;
				settleInstalledAppReply("", t("apps.requestBusy"));
				return;
			}
			enqueueWithAttachments(text, attachedSnapshot);
			clearInput();
			if (attachedSnapshot.length > 0) {
				setPendingAttachments([]);
				setAttachmentError(null);
			}
			return;
		}
		if (useChatStore.getState().characterTransitionPending) {
			Logger.debug("ChatArea", "retain input while card commit is pending");
			if (installedAppTurn) {
				installedAppTurnRef.current = true;
				settleInstalledAppReply("", t("apps.requestBusy"));
			}
			return;
		}
		// Immediately cancel any previous turn's active TTS / voice tail at send
		// entry (before adding the next user message or awaiting pre-send hooks) so
		// pressing Enter during "음성 처리 중..." never leaves the next turn stuck.
		const ttsOrVoiceTailActive =
			ttsTextSyncRef.current.active ||
			ttsPlayingRef.current ||
			ttsVoiceTailTimerRef.current !== null ||
			sentencePipelineRef.current?.hasActiveRequests() === true ||
			audioQueueRef.current?.isActive === true ||
			cascadeTtsJobsRef.current > 0 ||
			outputStage === "tts";
		if (!isChatRequestActive() && ttsOrVoiceTailActive) {
			interruptTts();
		}
		sendingRef.current = true;
		sendingTextRef.current = text;
		// 첫 await 전에 입력칸과 첨부 목록을 비워, 기다리는 동안 중복 전송되지 않게 한다.
		// previewUrl 해제는 전송 성공 후로 미뤄, 대기열/실패 복구 시 썸네일이 유지되도록 한다.
		clearInput();
		if (fromInput && attachedSnapshot.length > 0) {
			setPendingAttachments([]);
			setAttachmentError(null);
		}
		const restoreInput = () => {
			if (fromInput) setInput((cur) => (cur.trim() ? cur : text));
			if (attachedSnapshot.length > 0) {
				setPendingAttachments((cur) => {
					const existingIds = new Set(cur.map((a) => a.id));
					const toRestore = attachedSnapshot.filter(
						(a) => !existingIds.has(a.id),
					);
					return toRestore.length > 0 ? [...toRestore, ...cur] : cur;
				});
			}
		};
		try {
			await runSendTurn(
				text,
				installedAppTurn,
				false,
				restoreInput,
				attachedSnapshot,
			);
		} catch (err) {
			restoreInput();
			const errMessage = err instanceof Error ? err.message : String(err);
			if (installedAppTurn) {
				installedAppTurnRef.current = true;
				settleInstalledAppReply("", errMessage);
			}
			Logger.warn("ChatArea", "send turn failed before reply", {
				error: errMessage,
			});
		} finally {
			sendingRef.current = false;
			sendingTextRef.current = "";
			if (useChatStore.getState().messageQueue.length > 0) {
				scheduleNextQueuedMessage();
			}
		}
	}

	async function runSendTurn(
		text: string,
		installedAppTurn: boolean,
		isKioskAutoRetry: boolean,
		restoreInput: () => void = () => {},
		attachedItems: readonly PendingMultimodalAttachment[] = [],
	) {
		let attachmentsOwnershipTransferred = false;
		let escapedWithError = false;
		try {
		if (useChatStore.getState().characterTransitionPending) {
			Logger.debug("ChatArea", "retain input while card commit is pending");
			if (installedAppTurn) {
				installedAppTurnRef.current = true;
				settleInstalledAppReply("", t("apps.requestBusy"));
			}
			return;
		}
		const sendSession = useChatStore.getState().localSessionId;
		if (installedAppTurn && installedAppVoiceBlockedRef.current) {
			installedAppTurnRef.current = true;
			settleInstalledAppReply("", t("apps.voiceModeBlocked"));
			return;
		}
		usage.record("chat.message.send", "text");
		usageUserTurn.current = usage.choice()?.enabled ? usage.choice()?.epoch ?? null : null;
		pendingAiGestureActionRef.current = null;
		if (
			!installedAppTurn &&
			parseSpeechProfileCommand(text) &&
			(await handleSpeechProfilePhrase(text))
		) {
			return;
		}
		if (
			!installedAppTurn &&
			isKioskDemo() &&
			(await handleKioskSlidesChatTurn(text))
		) {
			setInput("");
			return;
		}
		if (
			!installedAppTurn &&
			usesWebAgentCore() &&
			classifyWebBgmIntent(text) &&
			(await handleWebBgmChatTurn(text))
		) {
			setInput("");
			return;
		}
		// A card can commit while command classification yields to the event loop.
		if (
			useChatStore.getState().characterTransitionPending ||
			useChatStore.getState().localSessionId !== sendSession
		) {
			if (installedAppTurn) {
				installedAppTurnRef.current = true;
				settleInstalledAppReply("", t("apps.requestBusy"));
			}
			attachmentsOwnershipTransferred = true;
			restoreInput();
			return;
		}
		if (isRadioDjLabObserverAttached()) {
			const activeConfig = loadConfig();
			if (
				activeConfig?.proactiveSpeechProfile === "personal_radio_dj" &&
				activeConfig.proactiveSpeechPermitted === true
			) {
				recordRadioDjLabEvent("radio.turn", { phase: "user_started" });
			}
		}

		// Record in input history (deduplicate consecutive duplicates, FIFO max 50)
		const hist = inputHistoryRef.current;
		if (hist.length === 0 || hist[hist.length - 1] !== text) {
			if (hist.length >= 50) hist.shift();
			hist.push(text);
		}
		historyIndexRef.current = -1;
		historyDraftRef.current = "";

		// Preserve the user text, not a single-use yield token, while another
		// ordinary turn owns the stream. The queued retry will yield when it can
		// immediately send the profile-bound question.
		if (shouldQueueBeforeSpeechYield(isChatRequestActive())) {
			if (installedAppTurn) {
				installedAppTurnRef.current = true;
				settleInstalledAppReply("", "Naia is busy with another reply. Please retry.");
				return;
			}
			if (enqueueWithAttachments(text, attachedItems)) {
				attachmentsOwnershipTransferred = true;
			}
			return;
		}
		if (installedAppTurn) installedAppTurnRef.current = true;

		const appName =
			installedAppTurn && installedAppRequestRef.current
				? appRegistry.get(installedAppRequestRef.current.appId)?.name ||
					installedAppRequestRef.current.appId
				: undefined;
		const preparedAttachments =
			attachedItems.length > 0
				? await preparePendingAttachmentsForTurn(attachedItems)
				: null;
		const displayAttachments =
			preparedAttachments && preparedAttachments.badges.length > 0
				? [...preparedAttachments.badges]
				: undefined;
		const llmTurnMessage =
			preparedAttachments && preparedAttachments.contextText
				? text
					? `${text}\n\n${preparedAttachments.contextText}`
					: preparedAttachments.contextText
				: text || (preparedAttachments && preparedAttachments.inlineImages.length > 0 ? "[첨부 이미지]" : "");
		let userMessageAdded = false;
		if (!isKioskAutoRetry) {
			kioskAutoRetriedRef.current = false;
			setKioskLocalNotice(null);
			setInput("");
			setActiveTab("chat");
			useChatStore.getState().addMessage({
				role: "user",
				content: text,
				appName,
				...(displayAttachments ? { attachments: displayAttachments } : {}),
			});
			userMessageAdded = true;
		}

		let activityResume: SpeechActivityResume | undefined;
		const speechActivity = activeSpeechActivityRef.current;
		if (speechActivity) {
			// This runs before both Live text and ordinary chat routing. A
			// successful exhibition binding must never be handed to the Live LLM.
			// Keep activeSpeechActivityRef intact so Radio DJ remains controllable
			// ("다음 곡", "분위기 바꿔") after the user turn finishes, even if yield
			// returned ok:false while DJ was confirming playback or in music_only.
			interruptTts();
			activityResume = await yieldSpeechActivity(speechActivity.activityId);
		}

		// Omni voice mode: send text via the open Live session so a typed
		// message gets the SAME treatment as spoken input (Naia answers in
		// voice). Mirror it into the transcript too — otherwise the user's own
		// line never appears on screen.
		if (
			voiceMode === "active" &&
			!activityResume &&
			!pipelineActiveRef.current &&
			voiceSessionRef.current?.isConnected
		) {
			setInput("");
			if (!userMessageAdded) {
				useChatStore.getState().addMessage({ role: "user", content: text });
			}
			setEmotion("think");
			voiceSessionRef.current.sendText(text);
			return;
		}
		// Pipeline voice mode: send via normal chat path (TTS handled by handleChunk)
		// Falls through to the normal sendChatMessage flow below

		const requestId = generateRequestId();
		// Request state is isolated even when the previous transport terminated
		// without a final chunk (cancel, disconnect, provider error).
		thinkingStreamFilterRef.current.reset();
		gestureTriggerStreamRef.current = new GestureTriggerStream(
			getCameraActions().getGestureActions(),
		);
		gestureActionPlayedRef.current = false;
		currentRequestId.current = requestId;
		pendingCostRef.current = null;
		// #572 — 실패했을 때 "같은 입력을 다시" 를 제안하려면 그 입력을 알아야 한다.
		lastSentTextRef.current = text;

		if (!isKioskAutoRetry && !userMessageAdded) {
			kioskAutoRetriedRef.current = false;
			setKioskLocalNotice(null);
			setInput("");
			useChatStore
				.getState()
				.addMessage({ role: "user", content: text, appName });
		}

		useChatStore.getState().startStreaming(appName);
		// 응답이 시작됐으므로 이후 들어오는 글은 isChatRequestActive 로 줄에 쌓인다.
		if (!isKioskAutoRetry) {
			sendingRef.current = false;
			sendingTextRef.current = "";
		}
		// New turn supersedes any in-flight TTS: stop the previous response's
		// audio (queue + browser speechSynthesis) instead of letting it finish.
		// clear() also resets the ordering sequence for the new response.
		interruptTts();
		setEmotion("think");

		const store = useChatStore.getState();

		const rawConfig = await loadConfigWithSecrets();
		const config = rawConfig ? applyKioskDemoMainModel(rawConfig) : null;
		// Structured llmRoles.main is the source of truth. The flat provider/model
		// fields remain a compatibility mirror and may be stale or absent after an
		// ADK seed, so route the turn from the same effective role as Settings.
		const mainRole = config ? effectiveMainRole(config) : {};
		const configuredProvider = mainRole.provider ?? config?.provider;
		const configuredModel = mainRole.model ?? config?.model;
		const isLocalBridgeTurn =
			getWebChatEngine() === "local-bridge" && !isKioskDemo();
		// FR-LLM-LOGOUT.2: 제공자가 없으면 보내지 않고 세 갈래 안내를 답변 자리에 보인다.
		// 채팅 저장소의 기본 제공자로 대신 보내면 지원하지 않는 곳으로 나갈 수 있다.
		// [R17-H1] local-bridge 턴은 페어링된 로컬 브릿지 어댑터가 LLM을 담당하므로 우회한다.
		if (
			!isLocalBridgeTurn &&
			config &&
			(!configuredProvider || (installedAppTurn && !configuredModel))
		) {
			settleInstalledAppReply("", t("chat.noLlm"));
			useChatStore.getState().appendStreamChunk(t("chat.noLlm"));
			useChatStore.getState().finishStreaming();
			completeCurrentRequest(requestId);
			return;
		}
		// 새 core 는 에이전트가 GLM 키를 쥐므로 nextain 로그인 게이트 우회(naiaKey 없어도 전송).
		// Web/MAS web-core는 브라우저/워커에서 직접 Naia Gateway를 호출하므로 로그인 필수(단, local-bridge 엔진은 제외).
		if (
			(!isNewCore() || usesWebAgentCore()) &&
			!isKioskDemo() &&
			configuredProvider === "nextain" &&
			!config?.naiaKey &&
			getWebChatEngine() !== "local-bridge"
		) {
			if (isWebMode()) {
				openWebLoginPrompt("cloud-llm");
			} else if (isDesktopWebCore()) {
				setShowNoAuthModal(true);
			}
			settleInstalledAppReply("", t("apps.loginRequired"));
			useChatStore.getState().appendStreamChunk(t("apps.loginRequired"));
			useChatStore.getState().finishStreaming();
			completeCurrentRequest(requestId);
			return;
		}
		// naia-omni models (naia-*-omni-*) are realtime-only via the /v1/realtime
		// WebSocket — they have no text-completion path. If no voice session is
		// open yet, auto-start one (handleVoiceToggle connects the WS, then opens
		// the mic for voice transition) and route this text turn through it via
		// sendText. The user message was already added above; the realtime
		// session streams the reply (response.text.delta → onOutputTranscript).
		// omni-voice(naia-*-omni-*) 모델은 항상 /v1/realtime WS 로 직행(음성 = 후속 UC2 경로) — 새 core 여부와 무관.
		// 텍스트 채팅을 새 core(os core → stdio agent → GLM)로 보내려면 *텍스트 모델*을 선택해야 한다(= UC12
		// 모델셋팅 슬라이스). 여기에 !isNewCore() 가드를 걸면 omni 모델 텍스트가 새 core 로 잘못 흘러
		// uc1-new-core "omni → realtime 우회" 계약을 깬다(라이브 검증서 회귀로 적발, 2026-06-12).
		if (
			!isLocalBridgeTurn &&
			configuredProvider === "nextain" &&
			configuredModel &&
			isOmniModel(configuredProvider, configuredModel)
		) {
			if (installedAppTurnRef.current) {
				settleInstalledAppReply("", t("apps.voiceModeBlocked"));
				useChatStore.getState().finishStreaming();
				completeCurrentRequest(requestId);
				return;
			}
			useChatStore.getState().finishStreaming();
			completeCurrentRequest(requestId);
			if (isWebMode() && !isKioskDemo()) {
				markWebCloudCreditNoticeDismissed();
				setCloudCreditNoticeDismissed(true);
			}
			await handleVoiceToggle();
			setEmotion("think");
			voiceSessionRef.current?.sendText(text);
			return;
		}
		// 새 core 는 에이전트가 provider/key(GLM_KEY env) 를 쥐므로 UI 키 게이트 우회(없어도 전송).
		if (
			!isNewCore() &&
			!isApiKeyOptional(configuredProvider ?? "") &&
			!config?.apiKey &&
			!config?.naiaKey
		) {
			settleInstalledAppReply("", t("chat.noApiKey"));
			useChatStore.getState().appendStreamChunk(t("chat.noApiKey"));
			useChatStore.getState().finishStreaming();
			completeCurrentRequest(requestId);
			return;
		}
		// config 없음 = 설정/온보딩 전 신규 유저. 새 core 라도 다운스트림(provider/model/tts)이 config 필드를
		// 요구하므로 여기서 안전 종료(우회 시 null 참조). 신규 유저의 config 생성 = 온보딩/모델셋팅 슬라이스 범위.
		if (!config) {
			settleInstalledAppReply("", t("apps.settingsRequired"));
			useChatStore.getState().finishStreaming();
			completeCurrentRequest(requestId);
			return;
		}

		// Failure notices and blank assistant rows are UI state, not
		// conversation — toSendHistory drops them so a retry never hands the
		// model empty assistant turns (chat-stream-join 2026-10-27).
		const history = toSendHistory(store.messages);

		// TTS is handled by Shell via SentenceChunker (both chat and pipeline mode).
		// Agent auto-TTS disabled — Shell controls TTS directly via requestTts IPC.
		const chatTtsEnabled =
			!pipelineActiveRef.current && config.ttsEnabled === true;
		const activeProvider = configuredProvider || provider;

		// Initialize/update SentenceChunker + AudioQueue for chat TTS
		if (chatTtsEnabled) {
			initializeSpeechTts(config);
			beginTtsTextSync();
		}

		const memoryCtx = await buildMemoryContext();
		memoryCtx.avatarGestures = getCameraActions().getGestureActions();
		const kioskSlideTurnActive = isKioskSlideQuestionTurnActive();
		const activeKioskSlide = getActiveKioskIrSlide();
		if (activeKioskSlide) {
			const slidePrompt = kioskSlideTurnActive
				? buildKioskSlideQuestionPrompt(activeKioskSlide, text)
				: buildKioskSlideReferencePrompt(activeKioskSlide, text);
			memoryCtx.appContexts = [
				...(memoryCtx.appContexts ?? []),
				{
					type: "Active IR Slide Context",
					data: {
						page: activeKioskSlide.page,
						title: activeKioskSlide.title,
						source: KIOSK_IR_SLIDES_EVIDENCE_FILE,
						script: activeKioskSlide.script,
						restrictToSlide: kioskSlideTurnActive,
						instructions: slidePrompt,
					},
				},
			];
			if (kioskSlideTurnActive) {
				useChatStore
					.getState()
					.setStreamingEvidenceFiles([KIOSK_IR_SLIDES_EVIDENCE_FILE]);
			}
		}
		Logger.info("ChatArea", "handleSend → sendChatMessage", {
			pipelineActive: pipelineActiveRef.current,
			chatTtsEnabled,
			hasChunker: !!sentenceChunkerRef.current,
			requestId,
			textPreview: text.slice(0, 40),
		});
		// Guard against provider/model mismatch (e.g. provider=gemini, model=claude-sonnet-4-6).
		// When the saved model is not valid for the active provider, fall back to the default.
		// Skip validation for providers with dynamic models (e.g. Ollama — empty static model list).
		// The active local engine can differ from the workspace preference.
		const runningWebModel = getWebModelStatus();
		// No hardcoded last-resort model name: when nothing is saved and the
		// provider has no default, the turn ends with guidance below.
		const savedModel =
			(usesWebAgentCore() && activeProvider === "webllm" && runningWebModel.phase === "ready"
				? runningWebModel.model
				: configuredModel) ||
			getDefaultLlmModel(activeProvider);
		const providerMeta = getLlmProvider(activeProvider);
		const hasDynamicModels = providerMeta && providerMeta.models.length === 0;
		// The gateway catalog is populated asynchronously, so a model selected
		// from that catalog may not be present in the static registry yet. A
		// structured main role is the canonical persisted selection and must
		// survive that gap.
		const hasExplicitStructuredMainModel = Boolean(
			config?.llmRoles?.main &&
				!config.llmRoles.main.inherit &&
				config.llmRoles.main.provider === activeProvider &&
				config.llmRoles.main.model === savedModel,
		);
		const modelIsValid =
			hasExplicitStructuredMainModel ||
			!providerMeta ||
			hasDynamicModels ||
			providerMeta.models.some((m) => m.id === savedModel);
		const resolvedModel = modelIsValid
			? savedModel
			: getDefaultLlmModel(activeProvider);
		if (!resolvedModel) {
			// Neither a saved model nor a provider default exists: never send
			// with a hardcoded name. Show guidance in the reply slot and end
			// the turn. Like the login-required notice, this bypasses the
			// sentence chunker so it is never read aloud (bridge
			// auth-terminal TTS contract).
			sentenceChunkerRef.current?.clear();
			if (!pipelineActiveRef.current) sentenceChunkerRef.current = null;
			ttsTextSyncRef.current.canonical = "";
			const noModelNotice = t("chat.noModel");
			settleInstalledAppReply("", noModelNotice);
			useChatStore.getState().appendStreamChunk(noModelNotice);
			useChatStore.getState().finishStreaming();
			completeCurrentRequest(requestId);
			return;
		}
		if (!modelIsValid) {
			Logger.warn("ChatArea", "Model not valid for provider — using default", {
				provider: activeProvider,
				savedModel,
				resolvedModel,
			});
		}

		const gatewayUrl = resolveConfiguredGatewayUrl(config);

		try {
			// Startup registration can race the agent process. Refresh the
			// idempotent descriptor immediately before every turn so semantic
			// requests such as Radio DJ cannot degrade into text-only claims.
			const bgmSkillReady = await sendAppSkills(BGM_APP_ID, [
				SKILL_YOUTUBE_BGM,
			]);
			Logger.info("ChatArea", "turn bgm skill registration", {
				ready: bgmSkillReady,
				requestId,
			});
			if (!bgmSkillReady && !usesWebAgentCore() && !isLocalBridgeTurn) {
				throw new Error("skill_youtube_bgm_registration_failed");
			}
			// #502 (FR-ENV-ATTENTION.5): 싣기 직전에 관측을 갱신한다.
			//
			// 갱신 없이 부팅 스냅샷을 계속 실으면 "지금 뭐 돌고 있어"에 몇 시간 전 목록으로
			// 답하게 된다. 지켜보는 동안에는 그것이 더 나쁘다 — 계속 보고 있다고 말해 놓고
			// 옛것을 보여 주는 셈이다. 개수만 싣는 동안에도 개수가 틀리면 나이아가 부를
			// 이유를 잘못 판단한다.
			//
			// 관측 갱신 비용은 실측했다: herdr 스냅샷 한 번이 10ms 다(2026-08-27). 그 뒤에
			// 오는 LLM 호출 앞에서는 무시할 수준이고, Herdr 이 없으면 즉시 실패해 넘어간다.
			// 꺼 두었으면 부르지 않는다 — 껐다는 말은 값도 안 든다는 뜻이어야 한다.
			// 환경 도구도 턴마다 다시 등록한다. 부팅 등록은 agent 기동과 경쟁하고, agent 가
			// 재시작하면 조용히 사라진다 — BGM 이 같은 이유로 매 턴 재등록한다.
			// 다만 여기서는 실패해도 대화를 막지 않는다. 환경은 대화의 조건이 아니다.
			// #611: skill_environment is not model-facing. Clear stale registrations
			// and only inject surfaces for explicit `always` awareness (no tool).
			const environmentToolReady = false;
			if (
				(loadConfig()?.environmentAwareness ?? "auto") === "off"
					? environmentClearNeeded()
					: true
			) {
				void sendAppSkillsClear(ENVIRONMENT_APP_ID, { awaitAck: true })
					.then((ok) => noteEnvironmentClear(ok))
					.catch(() => noteEnvironmentClear(false));
			}
			if ((loadConfig()?.environmentAwareness ?? "auto") !== "off") {
				await refreshEnvironment().catch(() => null);
			}
			// 지켜보기 예산을 한 턴 쓴다 (FR-ENV-ATTENTION.7). 음성 경로와 같은 헬퍼를 쓴다 —
			// 여기만 따로 쓰다가 always 규칙이 이 경로에만 빠졌다(13차 적대리뷰 지적).
			noteEnvironmentTurn();
			const boundary =
				config.enableTools === true
					? await modelToolBoundary.resolve()
					: undefined;
			if (!isLocalBridgeTurn && activeProvider === "ollama") {
				await assertOllamaChatAdmitted(config.ollamaHost);
			}
			let ollamaNumCtx: number | undefined;
			if (
				!isLocalBridgeTurn &&
				activeProvider === "ollama" &&
				isManagedOllamaHost(config.ollamaHost)
			) {
				const looksLikeCatalogQwen = resolvedModel.startsWith(
					"huihui_ai/qwen3.5-abliterated:",
				);
				let policy: Awaited<ReturnType<typeof fetchOllamaModelCatalog>> | null =
					null;
				try {
					policy = await fetchOllamaModelCatalog();
				} catch {
					if (looksLikeCatalogQwen) {
						throw new Error("ollama_context_policy_unavailable");
					}
				}
				if (!policy || !Array.isArray(policy.candidates)) {
					if (looksLikeCatalogQwen) {
						throw new Error("ollama_context_policy_unavailable");
					}
				} else if (
					policy.candidates.some((candidate) => candidate.tag === resolvedModel)
				) {
					if (policy.contextDefaultTokens === null) {
						throw new Error("ollama_context_policy_unavailable");
					}
					ollamaNumCtx = policy.contextDefaultTokens;
				}
			}
			if (
				isWebMode() &&
				!isKioskDemo() &&
				activeProvider === "nextain" &&
				!cloudCreditNoticeDismissed
			) {
				Logger.debug(
					"ChatArea",
					"marking pre-send cloud credit notice shown on first cloud turn",
				);
				markWebCloudCreditNoticeDismissed();
				setCloudCreditNoticeDismissed(true);
			}
			if (preparedAttachments && preparedAttachments.inlineImages.length > 0) {
				stageTurnAttachments(
					requestId,
					preparedAttachments.inlineImages.map((img) => ({
						localRef: img.localRef,
						mimeType: img.mimeType,
						dataBase64: img.dataBase64,
						name: img.name,
					})),
				);
			}
			await sendChatMessage({
				...(appName !== undefined ? { appName } : {}),
				message: llmTurnMessage,
				...(preparedAttachments && preparedAttachments.attachmentRefs.length > 0
					? { attachments: [...preparedAttachments.attachmentRefs] }
					: {}),
				provider: {
					provider: activeProvider,
					model: resolvedModel,
					apiKey: config.apiKey,
					labGatewayUrl:
						activeProvider === "nextain" ? LAB_GATEWAY_URL : undefined,
					ollamaHost:
						activeProvider === "ollama" ? config.ollamaHost : undefined,
					ollamaNumGpu:
						activeProvider === "ollama" ? config.ollamaNumGpu : undefined,
					ollamaNumCtx,
					vllmHost: activeProvider === "vllm" ? config.vllmHost : undefined,
				},
				history: installedAppTurn ? [] : history.slice(0, -1),
				onChunk: (chunk) => handleChunk(chunk, activeProvider),
				requestId,
				// A validated exhibition resume is bound to the proactive profile
				// session, not the conversation's rotating local transcript ID.
				// Sending the latter would miss handleProfileChat and leak the
				// question into ordinary memory/transcript persistence.
				sessionId: resolveSpeechProfileSession(
					useChatStore.getState().localSessionId,
					activityResume,
				),
				// TTS handled by Shell — don't send TTS params to agent.
				// S4 (두벌 제거 + 음성 persona 회귀 닫기): the shell no longer bakes persona/
				// locale/honorific/speechStyle into a raw systemPrompt — the core assembles
				// those from config.json itself. The shell sends ONLY its environment-specific
				// context via `environmentSegments`. The voice-pipeline turn (STT→chat→TTS)
				// goes through the core too, so it must NOT send a raw systemPrompt override
				// (that would replace the whole core assembly and drop the Alpha persona from
				// spoken replies). Instead it adds a `responseStyle: "brief"` segment — the
				// core owns the brevity wording and appends it AFTER persona+workspace, so the
				// avatar speaks as Alpha *and* keeps voice answers short. The proactive
				// tool-narration capability is carried structurally by `enableTools`
				// (passed below); the voice path no longer needs a free-text directive.
				environmentSegments: buildEnvironmentSegments(
					memoryCtx,
					pipelineActiveRef.current ? "brief" : "normal",
					environmentToolReady,
				),
				enableTools:
					config.enableTools === true
						? boundary!.toolsAllowed || isKioskDemo()
						: config.enableTools,
				enableThinking: resolveThinkingLevel(config) !== "off",
				thinking: { level: resolveThinkingLevel(config) },
				gatewayUrl,
				disabledSkills:
					config.enableTools === true
						? [
								...new Set([
									...(sanitizeDisabledSkills(config.disabledSkills) ?? []),
									...boundary!.disabledSkills,
									...((config.disabledGestures ?? []).includes("youtube")
										? ["skill_youtube_bgm"]
										: []),
									...(kioskSlideTurnActive
										? [
												"skill_knowledge_search",
												"skill_knowledge_ask",
												"read_file",
												"list_dir",
												"search_files",
											]
										: []),
								]),
							]
						: undefined,
				enabledClis: [...(config.enabledClis ?? [])],
				routeViaGateway:
					!!gatewayUrl &&
					config.enableTools &&
					(config.chatRouting ?? "auto") !== "direct"
						? true
						: undefined,
				activityResume,
				// Webhook URLs + Discord defaults are pushed via sendNotifyConfig at
				// app startup / settings save (#260). Not transmitted per-chat.
			});
		} catch (err) {
			clearTurnAttachments(requestId);
			if (attachedItems.length > 0) {
				attachmentsOwnershipTransferred = true;
				restoreInput();
			}
			const errStr = String(err);
			settleInstalledAppReply("", errStr);
			const isWebNaiaAuthErr =
				isWebMode() &&
				!isKioskDemo() &&
				(errStr.includes("Naia provider requires") ||
					(activeProvider === "nextain" &&
						/\b(?:PROVIDER_LOGIN_REQUIRED|PROVIDER_AUTH_EXPIRED|401)\b|invalid api key|unauthorized/i.test(
							errStr,
						)));
			if (isWebNaiaAuthErr) {
				finishStreamingWithVoiceTail();
				finishLocalVoicePrebuffer();
				markNaiaKeyUnauthorized();
				openWebLoginPrompt("cloud-llm", { reauthenticate: true });
				useChatStore.getState().addMessage({
					role: "assistant",
					content: "",
					failure: {
						detail: errStr,
						retryText: lastSentTextRef.current,
						authRequired: true,
					},
				});
				completeCurrentRequest(requestId);
			} else if (errStr.includes("Naia provider requires")) {
				finishStreamingWithVoiceTail();
				finishLocalVoicePrebuffer();
				setShowNoAuthModal(true);
				completeCurrentRequest(requestId);
			} else {
				if (
					isWebMode() &&
					!isKioskDemo() &&
					/\b402\b|Insufficient credits/i.test(errStr)
				) {
					primeLabCredits(0);
					requestWebCreditRefresh();
				}
				const admissionKey =
					err instanceof OllamaRuntimeAdmissionError
						? ollamaAdmissionMessageKey(err.reasonCode)
						: null;
				const message = admissionKey
					? t(admissionKey)
					: errStr.includes("ollama_context_policy_unavailable")
						? t("settings.ollamaContextPolicyUnavailable")
						: installedAppTurn
							? t("apps.requestFailed")
							: errStr;
				useChatStore.getState().appendStreamChunk(`
[${t("chat.error")}] ${message}`);
				finishStreamingWithVoiceTail();
				finishLocalVoicePrebuffer();
				completeCurrentRequest(requestId);
			}
		}
		} catch (err) {
			escapedWithError = true;
			throw err;
		} finally {
			if (
				!escapedWithError &&
				!attachmentsOwnershipTransferred &&
				attachedItems.length > 0
			) {
				revokeAttachments(attachedItems);
			}
		}
	}

	function settleInstalledAppReply(text: string, error?: string) {
		const request = installedAppRequestRef.current;
		if (!request || !installedAppTurnRef.current) return;
		const { appId, requestId } = request;
		installedAppRequestRef.current = null;
		installedAppTurnRef.current = false;
		Logger.debug("ChatArea", "Installed app request settled", { requestId, error: !!error });
		window.dispatchEvent(new CustomEvent(INSTALLED_APP_RESPONSE_EVENT, {
			detail: { appId, requestId, text, ...(error ? { error } : {}) },
		}));
	}

	installedAppSendRef.current = (prompt) => handleSend(prompt, true);
	useEffect(() => {
		const onAbort = (event: Event) => {
			const detail = (event as CustomEvent<{ appId: string; requestId: string }>).detail;
			if (detail?.appId !== installedAppRequestRef.current?.appId || detail?.requestId !== installedAppRequestRef.current?.requestId) return;
			if (installedAppTurnRef.current && currentRequestId.current) handleCancelStreaming();
			installedAppRequestRef.current = null;
			installedAppTurnRef.current = false;
		};
		const onRequest = (event: Event) => {
			const detail = (event as CustomEvent<{ appId?: string; requestId?: string; prompt?: string }>).detail;
			if (!detail || typeof detail.appId !== "string" || typeof detail.requestId !== "string" ||
				typeof detail.prompt !== "string" || !detail.prompt.trim() || detail.prompt.length > 9_000) return;
			const respondError = (error: string) => window.dispatchEvent(new CustomEvent(INSTALLED_APP_RESPONSE_EVENT, {
				detail: { appId: detail.appId, requestId: detail.requestId, text: "", error },
			}));
			Logger.debug("ChatArea", "Installed app request received", { requestId: detail.requestId });
			if (installedAppVoiceBlockedRef.current) {
				respondError(t("apps.voiceModeBlocked"));
				return;
			}
			if (installedAppRequestRef.current) {
				respondError("Naia is busy with another reply. Please retry.");
				return;
			}
			installedAppRequestRef.current = { appId: detail.appId, requestId: detail.requestId };
			setActiveTab("chat");
			void (async () => {
				let ready = false;
				try {
					ready = await sendAppSkills(detail.appId!, appRegistry.get(detail.appId!)?.tools ?? [], { awaitAck: true });
				} catch (error) {
					Logger.warn("ChatArea", "Installed app tools registration failed", { error: String(error) });
				}
				if (installedAppRequestRef.current?.appId !== detail.appId || installedAppRequestRef.current?.requestId !== detail.requestId) return;
				if (!ready || !installedAppSendRef.current || installedAppVoiceBlockedRef.current) {
					installedAppTurnRef.current = true;
					settleInstalledAppReply("", installedAppVoiceBlockedRef.current
						? t("apps.voiceModeBlocked")
						: ready ? "Naia chat is unavailable." : "Naia could not register the app tools. Please retry.");
					return;
				}
				try {
					await installedAppSendRef.current(detail.prompt!);
				} catch (error) {
					installedAppTurnRef.current = true;
					settleInstalledAppReply("", String(error));
				}
			})();
		};
		window.addEventListener(INSTALLED_APP_ASK_EVENT, onRequest);
		window.addEventListener(INSTALLED_APP_ASK_ABORT_EVENT, onAbort);
		return () => {
			window.removeEventListener(INSTALLED_APP_ASK_EVENT, onRequest);
			window.removeEventListener(INSTALLED_APP_ASK_ABORT_EVENT, onAbort);
		};
	}, []);

	async function handleSpeechProfilePhrase(text: string): Promise<boolean> {
		const command = parseSpeechProfileCommand(text);
		if (!command) return false;
		if (command.kind === "configure") {
			const { profile } = command;
			const config = await loadConfig();
			interruptTts();
			window.dispatchEvent(new CustomEvent("naia-proactive-profile-changing"));
			if (activeSpeechActivityRef.current) {
				retiredSpeechActivityIdsRef.current.add(
					activeSpeechActivityRef.current.activityId,
				);
			}
			activeSpeechActivityRef.current = null;
			setCurrentSpeechActivityId(undefined);
			const disabled = await configureSpeechProfile({
				profile: "disabled",
				timezone: config?.proactiveSpeechTimezone ?? "UTC",
				weatherConsented: false,
			});
			const configured =
				disabled &&
				(profile === "disabled" ||
					(await configureSpeechProfile(
						toSpeechProfileCommandInput(
							normalizeProactiveSpeechSettings({
								profile,
								idleMs:
									config?.proactiveSpeechIdleMs ??
									(profile === "personal_radio_dj" ? 5_000 : 1_000),
								intervalMs: config?.proactiveSpeechIntervalMs,
								timezone: config?.proactiveSpeechTimezone ?? "UTC",
								bgmAutoPlay:
									profile === "personal_radio_dj"
										? true
										: config?.proactiveSpeechBgmAutoPlay,
								weatherConsented: config?.proactiveSpeechWeatherConsented,
								weatherLatitude: config?.proactiveSpeechWeatherLatitude,
								weatherLongitude: config?.proactiveSpeechWeatherLongitude,
								knowledgeScope: config?.proactiveSpeechKnowledgeScope,
							}),
						),
					)));
			if (!configured) {
				useChatStore.getState().addMessage({
					role: "assistant",
					content: t("settings.proactiveSaveError"),
				});
				setInput("");
				return true;
			}
			if (config) {
				saveConfig({
					...config,
					proactiveSpeechProfile: profile,
					// A spoken explicit start is direct user permission; settings changes are not.
					proactiveSpeechPermitted: profile !== "disabled",
					...(profile !== "disabled" && config.proactiveSpeechIdleMs == null
						? {
								proactiveSpeechIdleMs:
									profile === "personal_radio_dj" ? 5_000 : 1_000,
							}
						: {}),
					...(profile === "personal_radio_dj"
						? { proactiveSpeechBgmAutoPlay: true }
						: {}),
				});
				recordRadioDjLabEvent("radio.profile", { profile });
			}
			setInput("");
			useChatStore.getState().addMessage({ role: "user", content: text });
			return true;
		}

		const activity = activeSpeechActivityRef.current;
		const persistedConfig = loadConfig();
		const radioDjPermitted =
			persistedConfig?.proactiveSpeechProfile === "personal_radio_dj" &&
			persistedConfig.proactiveSpeechPermitted === true;
		if (!activity && !radioDjPermitted) return false;
		const { action } = command;
		interruptTts();
		await controlSpeechActivity(action, activity?.activityId);
		if (action === "stop" && activity) {
			retiredSpeechActivityIdsRef.current.add(activity.activityId);
			activeSpeechActivityRef.current = null;
			setCurrentSpeechActivityId(undefined);
			window.dispatchEvent(
				new CustomEvent("naia-proactive-activity-state", {
					detail: { active: false },
				}),
			);
		}
		setInput("");
		useChatStore.getState().addMessage({ role: "user", content: text });
		return true;
	}

	async function activateRadioDjFromSkill(): Promise<void> {
		const config = await loadConfigWithSecrets();
		if (!config) throw new Error("radio_dj_config_unavailable");
		if (
			config.proactiveSpeechProfile === "personal_radio_dj" &&
			config.proactiveSpeechPermitted === true
		)
			return;

		window.dispatchEvent(new CustomEvent("naia-proactive-profile-changing"));
		const settings = normalizeProactiveSpeechSettings({
			profile: "personal_radio_dj",
			idleMs: config.proactiveSpeechIdleMs ?? RADIO_DJ_DEFAULT_SETTINGS.idleMs,
			intervalMs:
				config.proactiveSpeechIntervalMs ??
				RADIO_DJ_DEFAULT_SETTINGS.intervalMs,
			timezone: config.proactiveSpeechTimezone ?? "UTC",
			bgmAutoPlay: true,
			weatherConsented: config.proactiveSpeechWeatherConsented,
			weatherLatitude: config.proactiveSpeechWeatherLatitude,
			weatherLongitude: config.proactiveSpeechWeatherLongitude,
			knowledgeScope: config.proactiveSpeechKnowledgeScope,
		});
		const configured = await configureSpeechProfile(
			toSpeechProfileCommandInput(settings),
		);
		if (!configured) throw new Error("radio_dj_profile_configure_failed");
		saveConfig({
			...config,
			proactiveSpeechProfile: "personal_radio_dj",
			proactiveSpeechPermitted: true,
			proactiveSpeechIdleMs: settings.idleMs,
			proactiveSpeechIntervalMs: settings.intervalMs,
			proactiveSpeechBgmAutoPlay: true,
		});
		recordRadioDjLabEvent("radio.profile", { profile: "personal_radio_dj" });
	}

	// Shared app-tool dispatch — used by both the streaming-chat handleChunk
	// path AND the voice directToolCall path (so voice can run app tools like
	// skill_browser_*). Auto-switches to the owning app first (tool-level), so
	// a tool targeting a non-active app brings that app forward.
	/**
	 * 대화 턴 하나가 지나갔다고 환경 세션에 알린다 (FR-ENV-ATTENTION.7).
	 * 정상 종료·중단 어느 쪽으로 끝나든 턴은 턴이다. 꺼져 있으면 아무것도 하지 않는다.
	 */
	function noteEnvironmentTurn() {
		const awareness = loadConfig()?.environmentAwareness ?? "auto";
		// 꺼져 있으면 셀 것이 없다.
		if (awareness === "off") return;
		// always 는 예산과 무관하다 (FR-ENV-ATTENTION.7). 출력만 그런 것이 아니라 상태도
		// 그래야 한다 — 여기서 예산을 깎으면 always 를 쓰는 동안 잠복한 지켜보기가 소진되고,
		// 사용자가 auto 로 되돌릴 때 나이아가 끈 적 없는데 목록이 사라진다
		// (2026-08-27 13차 적대리뷰 지적).
		if (awareness === "always") return;
		environmentSession.noteTurn();
	}

	async function dispatchAppToolCall(
		req: {
			requestId: string;
			toolCallId: string;
			toolName: string;
			args: Record<string, unknown>;
			activityId?: string;
		},
		/**
		 * 이 호출이 실시간 음성 세션에서 왔는가 (FR-ENV-ATTENTION.10).
		 * 음성은 연결 시점의 지시문 하나로 이야기하므로 요청마다 표면 세그먼트를 싣지 않는다.
		 * 그 사실을 나이아에게 그대로 알려야 "지켜본다"가 거짓말이 되지 않는다.
		 */
		_origin: {
			readonly assemblesChatRequests?: boolean;
			/** 이 호출이 켜는 지켜보기의 주인. 통화만 준다 — 자기가 켠 것만 끄기 위해서다. */
			readonly watchOwner?: string;
		} = {},
	) {
		// App tools use the same answer stream as model tool rounds. Preserve a
		// boundary even for tools that do not expose a streaming tool-call row.
		useChatStore.getState().markStreamingToolBoundary();
		if (
			usesWebAgentCore() &&
			(req.toolName.startsWith("skill_browser_") ||
				isBrowserHostTool(req.toolName))
		) {
			Logger.warn("ChatArea", "blocked browser tool in web mode", {
				tool: req.toolName,
			});
			void sendAppToolResult(
				req.requestId,
				req.toolCallId,
				`Tool is not available in web mode: ${req.toolName}`,
				false,
				req.activityId,
			);
			return;
		}
		if (!isModelFacingToolAllowed(req.toolName)) {
			const unavailableStoreApp = appRegistry
				.list()
				.find(
					(app) =>
						app.source === "installed" &&
						(app.tools?.some((tool) => tool.name === req.toolName) ||
							app.revokedStoreToolNames?.includes(req.toolName)),
				);
			Logger.warn("ChatArea", "blocked non-model-facing app tool", {
				tool: req.toolName,
			});
			void sendAppToolResult(
				req.requestId,
				req.toolCallId,
				unavailableStoreApp
					? "Store app entitlement could not be verified. Connect to the internet and try again."
					: unavailableModelToolMessage(req.toolName),
				false,
				req.activityId,
			);
			return;
		}
		const signedStoreOwner = appRegistry
			.list()
			.find(
				(app) =>
					app.source === "installed" &&
					app.storeSignatureVerified === true &&
					app.tools?.some((tool) => tool.name === req.toolName),
			);
		if (signedStoreOwner) {
			const { ensureStoreAppVerificationFresh } = await import(
				"../lib/app-loader"
			);
			if (!(await ensureStoreAppVerificationFresh(signedStoreOwner.id))) {
				Logger.warn(
					"ChatArea",
					"blocked Store app tool after Rust verification",
					{
						appId: signedStoreOwner.id,
						tool: req.toolName,
					},
				);
				void sendAppToolResult(
					req.requestId,
					req.toolCallId,
					`Tool is not available: ${req.toolName}. Entitlement verification failed or the entitlement expired. Connect to the internet and try again.`,
					false,
					req.activityId,
				);
				return;
			}
		}
		// UC8 BGM (FR-BGM.1): BgmPlayer 는 위젯(앱 아님)이라 appRegistry 소유자
		// 탐색으로 못 찾는다 — 전용 분기. executeBgmSkill 이 위젯이 이미 듣는
		// bgm_youtube_* 이벤트를 발사(위젯 무변경). 음성 경로도 이 dispatch 공유.
		// #502 실배선 (FR-ENV-LIVE.3~5): 작업 표면은 화면 앱이 아니라 상시 환경이라
		// appRegistry 소유자 탐색으로 못 찾는다 — 전용 분기.
		// 터미널 입력 권한은 사용자가 켠 경우에만 참이다(기본 꺼짐, FR-ENV-LIVE.4).
		// #582 S6a (FR-ENV-TOOL.13·14): 브라우저 호스트도 화면 앱이 아니라 상시 표면이라
		// appRegistry 소유자 탐색으로 못 찾는다 — 전용 분기. 판정·등급·승인은 전부
		// EnvironmentToolService 가 하고, 여기서는 결과와 거부 사유를 그대로 실어 나른다.
		if (isBrowserHostTool(req.toolName)) {
			useChatStore
				.getState()
				.addStreamingToolUse(req.toolCallId, req.toolName, req.args ?? {});
			executeBrowserHostSkill(
				req.toolName,
				req.args ?? {},
				liveBrowserHostDeps(req.toolCallId),
			)
				.then((result) => {
					useChatStore
						.getState()
						.updateStreamingToolResult(req.toolCallId, result.ok, result.text);
					// 거절·오류를 성공으로 바꾸지 않는다. 판정은 실행기가 낸다.
					return sendAppToolResult(
						req.requestId,
						req.toolCallId,
						result.text,
						result.ok,
						req.activityId,
					);
				})
				.catch((err) => {
					Logger.warn("ChatArea", "browser host skill error", {
						error: String(err),
					});
					useChatStore
						.getState()
						.updateStreamingToolResult(req.toolCallId, false, String(err));
					return sendAppToolResult(
						req.requestId,
						req.toolCallId,
						String(err),
						false,
						req.activityId,
					);
				});
			return;
		}
		if (req.toolName === "submit_bug_report") {
			if (!req.activityId) {
				useChatStore
					.getState()
					.addStreamingToolUse(req.toolCallId, req.toolName, req.args ?? {});
			}
			const summary =
				typeof req.args?.summary === "string" && req.args.summary.trim().length > 0
					? req.args.summary.trim()
					: "User requested bug report";
			import("../lib/diagnostics/bug-report-bus")
				.then(({ requestBugReportWithConsent }) =>
					requestBugReportWithConsent({ summary }),
				)
				.then((result) => {
					const serialized = JSON.stringify(result);
					if (!req.activityId) {
						useChatStore
							.getState()
							.updateStreamingToolResult(req.toolCallId, result.ok, serialized);
					}
					return sendAppToolResult(
						req.requestId,
						req.toolCallId,
						serialized,
						result.ok,
						req.activityId,
					);
				})
				.catch((err) => {
					Logger.warn("ChatArea", "submit_bug_report error", {
						error: String(err),
					});
					if (!req.activityId) {
						useChatStore
							.getState()
							.updateStreamingToolResult(req.toolCallId, false, String(err));
					}
					return sendAppToolResult(
						req.requestId,
						req.toolCallId,
						String(err),
						false,
						req.activityId,
					);
				});
			return;
		}
		if (req.toolName === SKILL_OPEN_APP.name) {
			if (!req.activityId) {
				useChatStore
					.getState()
					.addStreamingToolUse(req.toolCallId, req.toolName, req.args ?? {});
			}
			executeOpenAppSkill(req.args ?? {})
				.then((result) => {
					Logger.info("ChatArea", "app launcher skill result", { result });
					let ok = true;
					try {
						if ((JSON.parse(result) as { ok?: unknown }).ok === false) {
							ok = false;
						}
					} catch {
						// Plain-text results stay ok=true.
					}
					if (!req.activityId) {
						useChatStore
							.getState()
							.updateStreamingToolResult(req.toolCallId, ok, result);
					}
					return sendAppToolResult(
						req.requestId,
						req.toolCallId,
						result,
						ok,
						req.activityId,
					);
				})
				.catch((err) => {
					Logger.warn("ChatArea", "app launcher skill error", {
						error: String(err),
					});
					if (!req.activityId) {
						useChatStore
							.getState()
							.updateStreamingToolResult(req.toolCallId, false, String(err));
					}
					return sendAppToolResult(
						req.requestId,
						req.toolCallId,
						String(err),
						false,
						req.activityId,
					);
				});
			return;
		}
		if (req.toolName === SKILL_YOUTUBE_BGM.name) {
			// Activity-owned playback (for example Radio DJ change_vibe) replaces
			// the current track immediately unless preserveActive is set (autonomous
			// DJ startup while a user-chosen song is already playing).
			if (!req.activityId) {
				useChatStore
					.getState()
					.addStreamingToolUse(req.toolCallId, req.toolName, req.args ?? {});
			}
			const radioDjRequested = shouldActivateRadioDj(req.args);
			Promise.resolve()
				.then(() => (radioDjRequested ? activateRadioDjFromSkill() : undefined))
				.then(() =>
					executeBgmSkill(
						req.activityId && req.args.preserveActive !== true
							? { ...req.args, replace: true }
							: req.args,
					),
				)
				.then((result) => {
					Logger.info("ChatArea", "bgm skill result", { result });
					let ok = !result.startsWith("Error:");
					if (ok) {
						try {
							if ((JSON.parse(result) as { ok?: unknown }).ok === false) ok = false;
						} catch {
							// Plain-text results are successes already.
						}
					}
					if (!req.activityId) {
						useChatStore
							.getState()
							.updateStreamingToolResult(
								req.toolCallId,
								ok,
								result,
							);
					}
					return sendAppToolResult(
						req.requestId,
						req.toolCallId,
						result,
						true,
						req.activityId,
					);
				})
				.catch((err) => {
					Logger.warn("ChatArea", "bgm skill error", { error: String(err) });
					if (!req.activityId) {
						useChatStore
							.getState()
							.updateStreamingToolResult(req.toolCallId, false, String(err));
					}
					return sendAppToolResult(
						req.requestId,
						req.toolCallId,
						String(err),
						false,
						req.activityId,
					);
				});
			return;
		}
		const isLegacyAppTool = LEGACY_APP_TOOL_KEEP_LIST.some(
			(name) => name === req.toolName,
		);
		const isShellModelTool = MODEL_FACING_TOOL_KEEP_LIST.some(
			(name) => name === req.toolName,
		);
		const ownerApp = appRegistry
			.list()
			.find(
				(p) =>
					p.tools?.some((t) => t.name === req.toolName) &&
					(isLegacyAppTool
						? p.storeSignatureVerified === true
						: isShellModelTool
							? p.source !== "installed"
							: p.storeSignatureVerified === true),
			);
		// Tool-level auto app switch (user request): if the tool belongs to a
		// app that isn't currently active, bring it forward before running.
		// Wave 4.20e: do not auto-switch to ax-dashboard for document/office
		// tools or read-only schedule_list (documents moved to Explorer).
		const suppressAxDashboardAutoSwitch = shouldSuppressAxDashboardAutoSwitch(
			ownerApp,
			req.toolName,
		);
		const switchedApp = Boolean(
			ownerApp &&
				!suppressAxDashboardAutoSwitch &&
				useAppStore.getState().activeApp !== ownerApp.id,
		);
		if (ownerApp && switchedApp) {
			useAppStore.getState().setActiveApp(ownerApp.id);
			Logger.info("ChatArea", "app auto-switch for tool", {
				tool: req.toolName,
				app: ownerApp.id,
			});
		}
		const bridge = ownerApp ? getBridgeForApp(ownerApp.id) : activeBridge;
		const declaredTool = ownerApp?.tools?.find(
			(tool) => tool.name === req.toolName,
		);
		const parameterError = validateAppToolParameters(declaredTool, req.args);
		if (parameterError) {
			Logger.warn(
				"ChatArea",
				"blocked app tool with invalid declared parameters",
				{
					appId: ownerApp?.id,
					tool: req.toolName,
					error: parameterError,
				},
			);
			void sendAppToolResult(
				req.requestId,
				req.toolCallId,
				parameterError,
				false,
				req.activityId,
			);
			return;
		}
		Logger.info("ChatArea", "app_tool_call dispatch", {
			tool: req.toolName,
			owner: ownerApp?.id ?? "(none→activeBridge)",
		});
		const isAxTool = (AX_TOOL_NAMES as readonly string[]).includes(req.toolName);
		const runTool = () => {
			const execPromise =
				usesWebAgentCore() && isAxTool
					? Promise.all([
							import("../apps/ax-dashboard/ax-tools"),
							import("../apps/workspace/staticPagesApi"),
						]).then(
							async ([{ executeAxTool }, { deployStaticPage }]) => {
								const res = await executeAxTool(req.toolName, req.args, {
									deployStaticPageImpl: deployStaticPage,
								});
								if (res.isError) {
									throw new Error(res.output);
								}
								return res.output;
							},
						)
					: (async () => {
							let targetBridge = bridge;
							if (
								ownerApp &&
								!getActiveAppBridge(ownerApp.id, req.toolName) &&
								(switchedApp || ownerApp.source === "installed")
							) {
								targetBridge =
									(await waitForActiveAppBridge(
										ownerApp.id,
										DEFAULT_APP_BRIDGE_WAIT_MS,
										req.toolName,
									)) ?? bridge;
							}
							return targetBridge.callTool(req.toolName, req.args);
						})();
			return execPromise
				.then((result) => {
					Logger.info("ChatArea", "app_tool_call result", {
						tool: req.toolName,
						result: result.slice(0, 120),
					});
					return sendAppToolResult(
						req.requestId,
						req.toolCallId,
						result,
						true,
						req.activityId,
					);
				})
				.catch((err) => {
					Logger.warn("ChatArea", "app_tool_call error", {
						tool: req.toolName,
						error: String(err),
					});
					return sendAppToolResult(
						req.requestId,
						req.toolCallId,
						String(err),
						false,
						req.activityId,
					);
				});
		};

		if (
			usesWebAgentCore() &&
			(req.toolName === "skill_ax_doc_write" ||
				req.toolName === "skill_ax_hwpx_fill") &&
			!shouldAutoApproveWebAxWrite(req.toolName, req.args)
		) {
			const denyPrefix =
				req.toolName === "skill_ax_hwpx_fill"
					? "ax_hwpx_fill_denied"
					: "ax_doc_write_denied";
			const target =
				req.toolName === "skill_ax_hwpx_fill"
					? typeof req.args.outputPath === "string"
						? req.args.outputPath
						: req.toolName
					: typeof req.args.path === "string"
						? req.args.path
						: req.toolName;
			const summary =
				req.toolName === "skill_ax_hwpx_fill"
					? `한글 제출 문서(.hwpx) 생성 (Generate HWPX document): ${target}`
					: target.split("/").pop()?.toLowerCase() === "agents.md"
						? `에이전트 지침 파일 수정 (Modify agent instructions): ${target}`
						: `문서 파일 저장 (Write document): ${target}`;
			setApprovalNotice(null);
			const state = useChatStore.getState();
			const sessionId = state.sessionId ?? state.localSessionId;
			void chatApprovalManager
				.requestApproval({
					sessionId,
					requestId: req.requestId,
					toolCallId: req.toolCallId,
					toolName: req.toolName,
					target,
					summary,
					args: req.args,
				})
				.then(async ({ decision }) => {
					const outcome = await decision;
					if (!outcome.approved) {
						return sendAppToolResult(
							req.requestId,
							req.toolCallId,
							`${denyPrefix}:${outcome.reason}`,
							false,
							req.activityId,
						);
					}
					const verified = await chatApprovalManager.verifyBeforeExecute(
						outcome.approval,
						req.args,
					);
					if (!verified.valid) {
						return sendAppToolResult(
							req.requestId,
							req.toolCallId,
							`${denyPrefix}:${verified.reason}`,
							false,
							req.activityId,
						);
					}
					return runTool();
				})
				.catch(() =>
					sendAppToolResult(
						req.requestId,
						req.toolCallId,
						`${denyPrefix}:approval_error`,
						false,
						req.activityId,
					),
				);
			return;
		}
		void runTool();
	}

	function dispatchAppControl(req: { action: string; appId?: string }) {
		if (
			usesWebAgentCore() &&
			req.action === "switch" &&
			req.appId === "browser"
		) {
			return;
		}
		const { setActiveApp } = useAppStore.getState();
		if (req.action === "switch" && req.appId) {
			setActiveApp(req.appId);
		} else if (req.action === "reload") {
			import("../lib/app-loader").then(({ loadInstalledApps }) => {
				loadInstalledApps().catch(() => {});
			});
		}
	}

	function appendCleanVisibleResponseText(cleanText: string): void {
		const inlineSceneId = extractInlineSceneTag(cleanText);
		if (inlineSceneId) {
			const avatarState = useAvatarStore.getState();
			const matchedScene =
				avatarState.sceneBackgrounds.find(
					(bg) => bg.id.toLowerCase() === inlineSceneId.toLowerCase(),
				) ??
				avatarState.sceneBackgrounds.find(
					(bg) => bg.label.toLowerCase() === inlineSceneId.toLowerCase(),
				);
			if (matchedScene && matchedScene.id !== avatarState.activeSceneId) {
				avatarState.setActiveSceneId(matchedScene.id);
				void import("../lib/character-theme").then(
					({ loadWebThemeBackgroundUrl, toSceneBackgroundLoadRef }) => {
						const sceneRef = toSceneBackgroundLoadRef(matchedScene.file);
						return loadWebThemeBackgroundUrl(sceneRef, [sceneRef]);
					},
				).then((url) => {
					if (url) useAvatarStore.getState().setBackgroundVideoUrl(url);
				}).catch(() => {});
			}
		}
		const visible = filterUserVisibleAssistantText(cleanText);
		if (!visible) return;
		if (usageUserTurn.current && usageUserTurn.current === usage.choice()?.epoch && usage.choice()?.enabled) { usage.record("chat.reply.first", "text"); usageUserTurn.current = null; }
		getStreamBatcher().pushText(visible);
		if (ttsTextSyncRef.current.active) {
			ttsTextSyncRef.current.canonical += visible;
		}
		// Parse emotion from accumulated text (tag may span multiple chunks)
		const accumulated =
			useChatStore.getState().streamingContent + getStreamBatcher().peekText();
		if (accumulated.length <= 30 && accumulated.length >= 4) {
			const { emotion } = extractExpression(accumulated);
			if (emotion) setEmotion(emotion);
		}
		// Sentence-level TTS — same path for both pipeline and chat mode
		if (sentenceChunkerRef.current) {
			const sentences = sentenceChunkerRef.current.feed(visible);
			if (sentences.length > 0) {
				Logger.info("ChatArea", "SentenceChunker produced sentences", {
					count: sentences.length,
					sentences,
				});
			}
			for (const sentence of sentences) {
				sendSentenceToTts(sentence);
			}
		}
	}

	function recordManualNvaGestureAction(key: string): void {
		if (!useCascadeAvatarStore.getState().renderer) return;
		if (
			!getCameraActions()
				.getGestureActions()
				.some((action) => action.key === key)
		)
			return;
		aiGestureRateLimiterRef.current.recordManualAction(key, Date.now());
	}

	function playAiGestureAction(key: string): void {
		if (!useCascadeAvatarStore.getState().renderer) return;
		if (
			!getCameraActions()
				.getGestureActions()
				.some((action) => action.key === key)
		)
			return;
		if (!aiGestureRateLimiterRef.current.tryRecordAiAction(key, Date.now()))
			return;
		void getCameraActions()
			.playAction(key)
			.catch((error) => {
				Logger.warn("ChatArea", "NVA gesture playback failed", {
					key,
					error: String(error),
				});
			});
	}

	function flushPendingAiGestureAction(): void {
		const key = pendingAiGestureActionRef.current;
		if (!key || !isAvatarSpeechIdle()) return;
		pendingAiGestureActionRef.current = null;
		playAiGestureAction(key);
	}

	function shouldDeferAiGestureForSpeech(): boolean {
		return (
			voiceMode === "active" ||
			loadConfig()?.ttsEnabled === true ||
			sentencePipelineRef.current?.hasActiveRequests() === true ||
			audioQueueRef.current?.isActive === true ||
			ttsPlayingRef.current ||
			cascadeTtsJobsRef.current > 0 ||
			audioPlayerRef.current?.isPlaying === true
		);
	}

	function playFirstGestureAction(
		gestures: readonly { key: string }[],
		played: { current: boolean },
	): void {
		const gesture = gestures[0];
		if (!gesture || played.current) return;
		played.current = true;
		if (shouldDeferAiGestureForSpeech()) {
			pendingAiGestureActionRef.current = gesture.key;
			flushPendingAiGestureAction();
			return;
		}
		playAiGestureAction(gesture.key);
	}

	function appendVisibleResponseText(visibleText: string): void {
		const parsed = gestureTriggerStreamRef.current.push(visibleText);
		playFirstGestureAction(parsed.gestures, gestureActionPlayedRef);
		appendCleanVisibleResponseText(parsed.cleanText);
	}

	function flushGestureTriggerStream(): void {
		const parsed = gestureTriggerStreamRef.current.flush();
		playFirstGestureAction(parsed.gestures, gestureActionPlayedRef);
		appendCleanVisibleResponseText(parsed.cleanText);
	}

	function flushThinkingStream(): void {
		const tail = thinkingStreamFilterRef.current.flush();
		if (tail.thinking) {
			getStreamBatcher().pushThinking(tail.thinking);
		}
		appendVisibleResponseText(tail.visible);
	}

	function handleChunk(chunk: AgentResponseChunk, activeProvider: ProviderId) {
		const store = useChatStore.getState();

		if ("requestId" in chunk && chunk.requestId !== currentRequestId.current) {
			Logger.info("ChatArea", "Ignoring chunk for inactive request", {
				type: chunk.type,
				requestId: chunk.requestId,
				activeRequestId: currentRequestId.current,
			});
			return;
		}

		// text 청크는 스트리밍마다 와서 INFO 로 찍으면 응답 1회에 수십~수백 줄 홍수(루크 #2) → debug 로(평상시
		// 게이트). finish/usage 는 턴당 1회뿐(=예외)이라 info 유지. 턴 집계는 finish 시 별도(아래).
		if (chunk.type === "text") {
			Logger.debug("ChatArea", "handleChunk text", {
				textLen: chunk.text.length,
				pipelineActive: pipelineActiveRef.current,
				hasChunker: !!sentenceChunkerRef.current,
			});
		} else if (chunk.type === "finish" || chunk.type === "usage") {
			Logger.info("ChatArea", "handleChunk", {
				type: chunk.type,
				requestId: chunk.requestId,
				pipelineActive: pipelineActiveRef.current,
				hasChunker: !!sentenceChunkerRef.current,
			});
		}

		switch (chunk.type) {
			case "text": {
				if (chunk.reset === true) {
					streamBatcherRef.current?.reset();
					thinkingStreamFilterRef.current.reset();
					gestureTriggerStreamRef.current = new GestureTriggerStream(
						getCameraActions().getGestureActions(),
					);
					gestureActionPlayedRef.current = false;
					if (ttsTextSyncRef.current.active) {
						ttsTextSyncRef.current.canonical = "";
					}
					sentenceChunkerRef.current?.clear();
					useChatStore.setState({
						streamingContent: "",
						streamingThinking: "",
					});
				}
				const separated = thinkingStreamFilterRef.current.push(chunk.text);
				if (separated.thinking) {
					getStreamBatcher().pushThinking(separated.thinking);
				}
				appendVisibleResponseText(separated.visible);
				break;
			}
			case "thinking":
				getStreamBatcher().pushThinking(chunk.text);
				break;
			case "audio":
				// Agent auto-TTS disabled — Shell handles TTS via SentenceChunker.
				// This case handles legacy audio events if any.
				if (!sentenceChunkerRef.current) {
					playBase64Audio(chunk.data);
				}
				break;
			case "tool_use":
				streamBatcherRef.current?.flush();
				store.addStreamingToolUse(chunk.toolCallId, chunk.toolName, chunk.args);
				break;
			case "tool_result":
				streamBatcherRef.current?.flush();
				store.updateStreamingToolResult(
					chunk.toolCallId,
					chunk.success,
					chunk.output,
				);
				break;
			case "approval_request":
				streamBatcherRef.current?.flush();
				store.markStreamingToolBoundary();
				if (usesWebAgentCore()) {
					if (
						shouldAutoApproveWebOpfsWrite({
							toolName: chunk.toolName,
							args: chunk.args,
							description: chunk.description,
						})
					) {
						sendApprovalResponse(chunk.requestId, chunk.toolCallId, "once");
						break;
					}
					setApprovalNotice(null);
					const sessionId = store.sessionId ?? store.localSessionId;
					void chatApprovalManager
						.requestApproval({
							sessionId,
							requestId: chunk.requestId,
							turnRequestId: chunk.requestId,
							toolCallId: chunk.toolCallId,
							toolName: chunk.toolName,
							target:
								chunk.description ||
								(typeof chunk.args.path === "string"
									? chunk.args.path
									: chunk.toolName),
							args: chunk.args,
						})
						.then(async ({ decision }) => {
							const outcome = await decision;
							if (!outcome.approved) {
								sendApprovalResponse(
									chunk.requestId,
									chunk.toolCallId,
									"reject",
								);
								return;
							}
							const verified = await chatApprovalManager.verifyBeforeExecute(
								outcome.approval,
								chunk.args,
							);
							if (!verified.valid) {
								sendApprovalResponse(
									chunk.requestId,
									chunk.toolCallId,
									"reject",
								);
								return;
							}
							sendApprovalResponse(chunk.requestId, chunk.toolCallId, "once");
						})
						.catch(() => {
							sendApprovalResponse(
								chunk.requestId,
								chunk.toolCallId,
								"reject",
							);
						});
				} else if (
					chunk.toolName !== VIVARI_WORKSPACE_WRITE_TOOL &&
					isToolAllowed(chunk.toolName)
				) {
					sendApprovalResponse(chunk.requestId, chunk.toolCallId, "once");
				} else {
					store.setPendingApproval({
						requestId: chunk.requestId,
						turnRequestId: chunk.requestId,
						toolCallId: chunk.toolCallId,
						toolName: chunk.toolName,
						args: chunk.args,
						tier: chunk.tier,
						description: chunk.description,
					});
				}
				break;
			case "app_tool_call": {
				// 이 경로만 셸이 대화 요청을 조립한다(buildEnvironmentSegments 가 붙는 곳).
				// 능동 발화와 실시간 음성은 아니다 — 그쪽은 기본값 false 를 그대로 쓴다.
				dispatchAppToolCall(
					{
						requestId: chunk.requestId,
						toolCallId: chunk.toolCallId,
						toolName: chunk.toolName,
						args: chunk.args,
						activityId: chunk.activityId,
					},
					{ assemblesChatRequests: true },
				);
				break;
			}
			case "app_control": {
				dispatchAppControl({
					action: chunk.action,
					appId: chunk.appId,
				});
				break;
			}
			case "app_install_result": {
				// Handled by AppInstallDialog's direct listener — no-op here
				break;
			}
			case "usage": {
				streamBatcherRef.current?.flush();
				const latestStore = useChatStore.getState();
				const isEmptyZeroUsage =
					chunk.inputTokens === 0 &&
					chunk.outputTokens === 0 &&
					chunk.cost === 0 &&
					latestStore.streamingContent.length === 0 &&
					latestStore.streamingThinking.length === 0 &&
					latestStore.streamingToolCalls.length === 0;
				// Provider failures emit usage(0) before their terminal error. Finalizing
				// the empty stream here would commit a blank assistant message, so the
				// following actionable error could no longer be attached to the turn.
				if (isEmptyZeroUsage) {
					Logger.info("ChatArea", "Deferring empty zero-token usage");
					break;
				}
				// A provider may emit usage after a tool round and before the final
				// assistant text. Keep the request streaming until its terminal finish;
				// otherwise the later text would be stranded outside the message.
				deferCostEntry({
					inputTokens: chunk.inputTokens,
					outputTokens: chunk.outputTokens,
					cost: chunk.cost,
					provider: activeProvider,
					model: chunk.model,
				});
				break;
			}
			case "finish":
				kioskAutoRetriedRef.current = false;
				flushThinkingStream();
				flushGestureTriggerStream();
				streamBatcherRef.current?.flush();
				settleInstalledAppReply(useChatStore.getState().streamingContent);
				// Flush remaining text to TTS (both pipeline and chat mode)
				if (sentenceChunkerRef.current) {
					const remaining = sentenceChunkerRef.current.flush();
					if (remaining) {
						Logger.info("ChatArea", "SentenceChunker flush on finish", {
							remaining: remaining.slice(0, 60),
						});
						sendSentenceToTts(remaining);
					}
					// Chat mode: clean up chunker after message complete (pipeline keeps it)
					if (!pipelineActiveRef.current) {
						sentenceChunkerRef.current = null;
					}
				}
				finishStreamingWithVoiceTail();
				finishLocalVoicePrebuffer();
				completeCurrentRequest(chunk.requestId);
				break;
			case "config_update": {
				const cfg = loadConfig();
				if (cfg) {
					// Ignore built-in skill toggles from chat/tool output.
					if (BUILTIN_SKILLS.has(chunk.skillName)) {
						Logger.info(
							"ChatArea",
							"Ignored config_update for built-in skill",
							{
								skillName: chunk.skillName,
								action: chunk.action,
							},
						);
						break;
					}
					const disabled = cfg.disabledSkills ?? [];
					if (chunk.action === "enable_skill") {
						cfg.disabledSkills = disabled.filter((n) => n !== chunk.skillName);
					} else if (chunk.action === "disable_skill") {
						if (!disabled.includes(chunk.skillName)) {
							cfg.disabledSkills = [...disabled, chunk.skillName];
						}
					}
					saveConfig(cfg);
					useSkillsStore.getState().bumpConfigVersion();
				}
				break;
			}
			case "gateway_approval_request":
				if (usesWebAgentCore()) {
					const sessionId = store.sessionId ?? store.localSessionId;
					const target =
						typeof chunk.args?.path === "string" ? chunk.args.path : undefined;
					if (
						!isSessionAutoApprovalForbidden(sessionId) &&
						classifyShellApprovalTier({
							toolName: chunk.toolName,
							target,
							sessionId,
							args: chunk.args,
						}) === "auto" &&
						shouldAutoApproveWebOpfsWrite({
							toolName: chunk.toolName,
							args: chunk.args,
						})
					) {
						sendApprovalResponse(chunk.requestId, chunk.toolCallId, "once");
						break;
					}
					setApprovalNotice(null);
					void chatApprovalManager
						.requestApproval({
							sessionId,
							requestId: chunk.requestId,
							turnRequestId: chunk.requestId,
							toolCallId: chunk.toolCallId,
							toolName: chunk.toolName,
							target: `Gateway: ${chunk.toolName}`,
							args: chunk.args,
						})
						.then(async ({ decision }) => {
							const outcome = await decision;
							if (!outcome.approved) {
								sendApprovalResponse(
									chunk.requestId,
									chunk.toolCallId,
									"reject",
								);
								return;
							}
							const verified = await chatApprovalManager.verifyBeforeExecute(
								outcome.approval,
								chunk.args,
							);
							sendApprovalResponse(
								chunk.requestId,
								chunk.toolCallId,
								verified.valid ? "once" : "reject",
							);
						})
						.catch(() => {
							sendApprovalResponse(
								chunk.requestId,
								chunk.toolCallId,
								"reject",
							);
						});
				} else {
					// Gateway-originated approval — treat like local approval
					store.setPendingApproval({
						requestId: chunk.requestId,
						turnRequestId: chunk.requestId,
						toolCallId: chunk.toolCallId,
						toolName: chunk.toolName,
						args: chunk.args,
						tier: 2,
						description: `Gateway: ${chunk.toolName}`,
					});
				}
				break;
			case "log_entry":
				useLogsStore.getState().addEntry({
					level: chunk.level,
					message: chunk.message,
					timestamp: chunk.timestamp,
				});
				break;
			case "compacted":
				// UC-compaction: 예산 압박 요약 발생 → 사용자 알림.
				setCompactionNotice(chunk.droppedCount);
				break;
			case "grounding":
			case "artifact":
			case "provider_session":
			case "processing_disclosure":
				streamBatcherRef.current?.flush();
				store.appendStreamChunk(formatStructuredAgentChunk(chunk));
				break;
			case "error": {
				const failureDetail = installedAppTurnRef.current
					? t("apps.requestFailed")
					: wireErrorMessage(chunk.code, chunk.message);
				Logger.warn("ChatArea", "Agent error chunk", {
					message: chunk.message,
				});
				// #402: a stale/revoked Naia key surfaces here as a 401 on the chat
				// completion call, reported by the agent backend as one of these two
				// wire codes. Flip the account to a re-login state the same way a
				// balance-endpoint 401 does, instead of leaving it "connected" with
				// just a failed message bubble.
				const cfg = loadConfig();
				const errProvider = cfg
					? (effectiveMainRole(cfg).provider ?? cfg.provider)
					: activeProvider;
				const isNaiaAuthError =
					errProvider === "nextain" &&
					!isKioskDemo() &&
					(isNaiaAuthWireError(chunk.code) ||
						/\b401\b|invalid api key|unauthorized/i.test(chunk.message ?? ""));
				const webAuthFailure = isNaiaAuthError && isWebMode();
				if (webAuthFailure) {
					markNaiaKeyUnauthorized();
					openWebLoginPrompt("cloud-llm", { reauthenticate: true });
				} else if (isNaiaAuthError) {
					if (
						chunk.code === "PROVIDER_AUTH_EXPIRED" ||
						Boolean(cfg?.naiaKey)
					) {
						markNaiaKeyUnauthorized();
					} else {
						const authEpoch = localRetryRevision.current;
						void getNaiaKeySecure()
							.then((secureKey) => {
								if (localRetryRevision.current !== authEpoch) return;
								if (secureKey) {
									markNaiaKeyUnauthorized();
								} else if (isDesktopWebCore()) {
									setShowNoAuthModal(true);
								}
							})
							.catch(() => {
								if (localRetryRevision.current !== authEpoch) return;
								if (isDesktopWebCore()) {
									setShowNoAuthModal(true);
								}
							});
					}
				}
				flushThinkingStream();
				flushGestureTriggerStream();
				streamBatcherRef.current?.flush();
				settleInstalledAppReply("", failureDetail);
				// Local-bridge auth terminal errors (expired login, missing
				// binary) never had an answer: drop any streamed error prose
				// instead of committing it as the reply, and never hand it
				// to TTS — the mac missing-binary path behaves the same
				// (failure card only, 0 spoken). #572's preserve-partial
				// rule keeps applying to all other errors below.
				const isBridgeAuthTerminalError =
					chunk.code === "adapter_auth_required" ||
					chunk.code === "adapter_unavailable";
				if (isBridgeAuthTerminalError) {
					sentenceChunkerRef.current?.clear();
					if (!pipelineActiveRef.current) sentenceChunkerRef.current = null;
					ttsTextSyncRef.current.canonical = "";
					useChatStore.setState({
						isStreaming: false,
						streamingContent: "",
						streamingThinking: "",
						streamingToolCalls: [],
						streamingToolBoundaryPending: false,
					});
				} else if (sentenceChunkerRef.current) {
					// Flush any partial sentence before finishing. Chat TTS needs the same
					// terminal behavior as pipeline voice or its mask can remain pending.
					const remaining = sentenceChunkerRef.current.flush();
					if (remaining) {
						Logger.info("ChatArea", "Pipeline voice flush on error", {
							remainingLen: remaining.length,
						});
						sendSentenceToTts(remaining);
					}
					if (!pipelineActiveRef.current) sentenceChunkerRef.current = null;
				}
				// #572 — 원시 오류를 답변 자리에 흘리지 않는다. 지금까지 온 본문이
				// 있으면 그대로 보존하고, 실패는 재시도를 낀 별도 알림으로 세운다.
				// (브리지 인증 종료 오류는 위에서 비웠으므로 커밋할 본문이 없다.)
				finishStreamingWithVoiceTail();
				if (isKioskDemo()) {
					finishLocalVoicePrebuffer();
					completeCurrentRequest(chunk.requestId);
					void handleKioskTurnFailure(
						lastSentTextRef.current,
						installedAppTurnRef.current,
					);
					break;
				}
				useChatStore.getState().addMessage({
					role: "assistant",
					content: "",
					failure: {
						detail: failureDetail,
						retryText: lastSentTextRef.current,
						...(webAuthFailure ? { authRequired: true } : {}),
					},
				});
				finishLocalVoicePrebuffer();
				completeCurrentRequest(chunk.requestId);
				break;
			}
		}
	}

	function handleApprovalDecision(decision: "once" | "always" | "reject") {
		const approval = useChatStore.getState().pendingApproval;
		if (!approval) return;

		if (decision === "always") {
			if (approval.toolName === VIVARI_WORKSPACE_WRITE_TOOL) return;
			addAllowedTool(approval.toolName);
		}

		sendApprovalResponse(approval.requestId, approval.toolCallId, decision);
		useChatStore.getState().clearPendingApproval();
	}

	// Cleanup voice session on unmount
	useEffect(() => {
		return () => {
			streamBatcherRef.current?.reset();
			if (scrollFrameRef.current !== null && typeof cancelAnimationFrame === "function") {
				cancelAnimationFrame(scrollFrameRef.current);
				scrollFrameRef.current = null;
			}
			ttsTextSyncRef.current.generation++;
			sentencePipelineRef.current?.dispose();
			audioQueueRef.current?.destroy();
			if (queuedSendTimerRef.current) {
				clearTimeout(queuedSendTimerRef.current);
				queuedSendTimerRef.current = null;
			}
			appContextBridgeRef.current?.detach();
			appContextBridgeRef.current = null;
			voiceSessionRef.current?.disconnect();
			micStreamRef.current?.stop();
			audioPlayerRef.current?.destroy();
		};
	}, []);

	function showVoiceCostSummary() {
		const info = voiceStartRef.current;
		if (!info) return;
		voiceStartRef.current = null;
		const targetLocalSessionId = useChatStore.getState().localSessionId;
		const elapsed = (Date.now() - info.time) / 1000;
		if (elapsed < 3) return; // ignore very short sessions
		// Naia Local runs on the user's own GPU — no Naia-credit charge. Show a
		// free indicator (no $ amount, no cost entry) instead of an hourly estimate.
		if (info.localContainer) {
			const dur =
				elapsed < 60
					? `${Math.round(elapsed)}s`
					: `${Math.floor(elapsed / 60)}m ${Math.round(elapsed % 60)}s`;
			useChatStore.getState().recordVoiceCostSummary(targetLocalSessionId, {
				role: "assistant",
				content: t("hardkoG1a.chat.localRecording", { duration: dur }),
			});
			return;
		}
		const minutes = elapsed / 60;
		const hint =
			LIVE_PROVIDER_COST_HINTS[
				info.provider as keyof typeof LIVE_PROVIDER_COST_HINTS
			];
		if (!hint || hint.cost === "Free") return;
		// Only Naia-account sessions are billed by the gateway; anything else
		// (local GPU, own key) shows no amount here.
		const naiaBilled =
			info.provider === "naia-omni" || info.provider === "azure-voice-live";
		const durationStr =
			minutes < 1
				? `${Math.round(elapsed)}s`
				: `${Math.floor(minutes)}m ${Math.round(elapsed % 60)}s`;
		if (!naiaBilled) return;
		// The rate comes from the gateway /v1/pricing (hourly rows) x 1000 credits;
		// the shell holds no rate. Without one, the amount is omitted.
		void fetchLiveVoiceHourlyRate(LAB_GATEWAY_URL, info.provider).then(
			(rate) => {
				const totalCost = rate == null ? null : rate * (elapsed / 3600);
				const costText =
					totalCost == null ? "" : ` · ${formatApproxCredits(totalCost)}`;
				useChatStore.getState().recordVoiceCostSummary(targetLocalSessionId, {
					role: "assistant",
					content: `🎙️ ${durationStr}${costText} (${hint.note})`,
					...(totalCost == null
						? {}
						: {
								cost: {
									provider: "nextain" as const,
									model:
										info.provider === "azure-voice-live"
											? "azure-realtime"
											: "naia-omni",
									inputTokens: 0,
									outputTokens: 0,
									cost: totalCost,
								},
							}),
				});
			},
		);
	}

	/** Route one sentence to the configured voice output. */
	function sendSentenceToTts(
		sentence: string,
		prefetchId?: string,
		callbacks?: {
			onSentenceSettled?: (outcome: SentenceTtsOutcome) => void;
			onPlaybackStarted?: () => void;
		},
	): void {
		// FR-VOICE.16 (#420): all synthesized speech goes through the single
		// sentence TTS pipeline (lib/tts/sentence-pipeline). Do not add speech
		// side channels here — renderers and skills consume real playback only.
		sentencePipelineRef.current?.sendSentence(sentence, {
			prefetchId,
			...callbacks,
		});
	}

	/** Clean up pipeline voice resources. */
	function cleanupPipeline(): void {
		pipelineActiveRef.current = false;
		resetSttBargeInCandidate();
		// 자기발화 방어 훅/기록 해제 (세션 밖 재개 방지 + 다음 세션 오탐 방지).
		sttPauseRef.current = null;
		sttResumeRef.current = null;
		audioQueueRef.current?.destroy();
		audioQueueRef.current = null;
		sentenceChunkerRef.current?.clear();
		sentenceChunkerRef.current = null;
		pipelineVoiceConfigRef.current = null;
		// Pipeline-owned lifecycle: pending requests, in-flight aborts, and the
		// recent-utterance ring used by the STT self-echo filter.
		sentencePipelineRef.current?.dispose();
		settleAvatarEmotionIfIdle();
		// Stop Vosk STT
		for (const fn of sttCleanupRef.current) fn();
		sttCleanupRef.current = [];
		if (sttDebounceRef.current) {
			clearTimeout(sttDebounceRef.current);
			sttDebounceRef.current = null;
		}
		if (sttCooldownTimerRef.current) {
			clearTimeout(sttCooldownTimerRef.current);
			sttCooldownTimerRef.current = null;
		}
		sttBufferRef.current = "";
		setSttPartial("");
		setSttState("idle");
		// 웹판·MAS STT 는 브라우저 SpeechRecognition 뿐이라 Tauri STT 플러그인 정지는 부르지 않는다(R26).
		if (!usesWebAgentCore()) sttStop().catch(() => {});
	}

	function handleWebSpeechSttError(err: {
		code: string;
		message: string;
	}): void {
		if (!pipelineActiveRef.current) return;
		Logger.warn("ChatArea", "Web Speech STT error", {
			code: err.code,
			message: err.message,
		});
		// R26: 웹판·MAS는 마이크 권한·장치·연결 오류를 원래 코드 대신 고치는 방법으로 보인다.
		const hintKey = usesWebAgentCore()
			? webSpeechErrorMessageKey(err.code)
			: null;
		const detail = hintKey
			? t(hintKey)
			: [err.code, err.message?.trim()]
					.filter((part) => part.length > 0)
					.join(": ");
		const content = `${t("chat.voiceError")}${detail ? `: ${detail}` : ""}`;
		cleanupPipeline();
		const terminal: VoiceConnectionStatus = {
			phase: "error",
			reason: hintKey === "chat.webSpeechErrorNotAllowed"
				? "microphone-permission"
				: "unknown",
			message: content,
		};
		setVoiceStatus(terminal);
		lastVoiceStatusRef.current = terminal;
		if (terminal.reason !== "microphone-permission") {
			useChatStore.getState().addMessage({ role: "assistant", content });
		}
	}

	function handleContinueInText() {
		Logger.debug("ChatArea", "Continue in text after microphone permission error");
		const idle = { phase: "idle" } as const;
		lastVoiceStatusRef.current = idle;
		setVoiceStatus(idle);
		const composer = inputRef.current;
		composer?.focus();
		// The chat sheet can shrink after the permission notice closes.
		requestAnimationFrame(() => composer?.scrollIntoView?.({ block: "nearest" }));
	}

	async function handleVoiceToggle() {
		safeUnlockAudioContext();
		usage.record("chat.voice.toggle", "chat");
		if (voiceMode !== "off") pendingAiGestureActionRef.current = null;
		// Barge-in: if TTS is playing, stop TTS + cancel stream, stay in voice mode
		if (voiceMode === "active" && ttsPlayingRef.current) {
			Logger.info("ChatArea", "Barge-in via button: stopping TTS");
			interruptTts();
			audioQueueRef.current?.clear();
			ttsPlayingRef.current = false;
			setTtsPlaying(false);
			handleCancelStreaming();
			sentenceChunkerRef.current?.clear();
			ttsCooldownUntilRef.current = Date.now() + 300;
			if (pipelineActiveRef.current) {
				setSttState("initializing");
				if (sttCooldownTimerRef.current)
					clearTimeout(sttCooldownTimerRef.current);
				sttCooldownTimerRef.current = setTimeout(() => {
					sttCooldownTimerRef.current = null;
					if (!pipelineActiveRef.current || ttsPlayingRef.current) return;
					setSttState("listening");
					try {
						sttResumeRef.current?.();
					} catch {
						// 재개 실패 시 다음 발화 토글로 복구
					}
				}, 300);
			}
			return;
		}

		if (voiceMode !== "off") {
			// Stop voice session — show cost summary before cleanup
			if (pipelineActiveRef.current) {
				cleanupPipeline();
			} else {
				showVoiceCostSummary();
				appContextBridgeRef.current?.detach();
				appContextBridgeRef.current = null;
				voiceSessionRef.current?.disconnect();
				micStreamRef.current?.stop();
				audioPlayerRef.current?.destroy();
				voiceSessionRef.current = null;
				micStreamRef.current = null;
				audioPlayerRef.current = null;
				settleAvatarEmotionIfIdle();
			}
			setVoiceStatus({ phase: "idle" });
			lastVoiceStatusRef.current = { phase: "idle" };
			return;
		}

		voiceCancelledRef.current = false;
		lastVoiceStatusRef.current = { phase: "connecting" };
		setVoiceStatus({ phase: "connecting" });

		try {
			const config = await loadConfigWithSecrets();
			if (!config) {
				setVoiceStatus({ phase: "idle" });
				return;
			}
			const naiaKey = config?.naiaKey;
			const modelMeta = getLlmModel(config.provider, config.model);
			const isOmni = isOmniModel(config.provider, config.model ?? "");
			if (
				shouldBlockDirectLiveForSpeechActivity(
					activeSpeechActivityRef.current != null,
					isOmni,
				)
			) {
				// Direct Live audio cannot carry the single-use exhibition
				// activityResume binding. Do not allow an ungrounded parallel lane.
				setVoiceStatus({ phase: "idle" });
				lastVoiceStatusRef.current = { phase: "idle" };
				return;
			}
			// ASR mode: STT provider is vllm, or LLM model has "asr" capability,
			// or vllm non-omni model (naia-omni /v1/realtime WebSocket handles ASR)
			const isAsrModel =
				config.sttProvider === "vllm" ||
				(config.provider === "vllm" && !isOmni) ||
				(modelMeta?.capabilities.includes("asr") ?? false);

			// LLM models use pipeline voice (Vosk STT → LLM → sentence TTS)
			if (!isOmni) {
				// Guard: STT provider must be configured; model required only for offline engines
				// ASR models are self-contained — skip guard
				const sttProviderMeta = getSttProvider(config.sttProvider || "");
				const needsModel = sttProviderMeta?.engineType === "tauri";
				if (
					!usesWebAgentCore() &&
					!isAsrModel &&
					(!config.sttProvider || (needsModel && !config.sttModel))
				) {
					setVoiceStatus({ phase: "idle" });
					if (
						globalThis.confirm(
							`${t("voice.setupRequired")}\n\n${t("voice.goToSettings")}?`,
						)
					) {
						useAppStore.getState().setActiveApp("settings");
						window.dispatchEvent(
							new CustomEvent("naia-open-settings", {
								detail: { tab: "voice" },
							}),
						);
						window.setTimeout(() => {
							document
								.querySelector<HTMLButtonElement>('[data-settings-tab="voice"]')
								?.click();
						}, 0);
					}
					return;
				}

				const queue = new AudioQueue({
					outputDeviceId: config.ttsOutputDeviceId || undefined,
					measureSpeech: () => Boolean(getWebVrmLipSyncSink()),
					onPlaybackStart: () => {
						useAvatarStore.getState().setSpeaking(true);
						ttsPlayingRef.current = true;
						setTtsPlaying(true);
						useCascadeAvatarStore.getState().renderer?.setSpeakingVisual(true);
						// ★재개 타이머 취소(2026-07-15 리뷰): 문장별 합성 지연으로 큐가 잠깐 비면
						// onPlaybackEnd 가 800ms 재개 타이머를 건다. 다음 문장이 그 전에 도착해
						// 재생을 시작해도 타이머는 살아 있어 재생 중 마이크를 재개통 → 자기발화 누수.
						// 재생이 (다시) 시작되면 대기 중 재개를 반드시 취소한다.
						if (sttCooldownTimerRef.current) {
							clearTimeout(sttCooldownTimerRef.current);
							sttCooldownTimerRef.current = null;
						}
						// Barge-in 활성화 시 일반 대화에서도 STT를 열어 두고 자기 에코만
						// decideSttBargeIn + isLikelySelfEcho에서 거른다.
						try {
							if (
								shouldPauseSttForTts(
									activeSpeechActivityRef.current !== null,
									resolveVoiceBargeInEnabled(loadConfig()),
								)
							)
								sttPauseRef.current?.();
						} catch {
							/* 마이크 정지 실패 = 비치명 (2차 텍스트 필터가 방어) */
						}
					},
					onPlaybackEnd: () => {
						useAvatarStore.getState().setSpeaking(false);
						ttsPlayingRef.current = false;
						setTtsPlaying(false);
						useCascadeAvatarStore.getState().renderer?.setSpeakingVisual(false);
						// Phase2: TTS 턴 종료 — 꼬리 쿨다운은 새 후보로 판단한다.
						resetSttBargeInCandidate();
						// Cooldown: suppress STT for 1.0s after TTS ends
						// to prevent mic echo from final TTS audio
						ttsCooldownUntilRef.current = Date.now() + 1000;
						// Brief "waiting" state during cooldown, then back to listening
						setSttState("initializing");
						if (sttCooldownTimerRef.current)
							clearTimeout(sttCooldownTimerRef.current);
						sttCooldownTimerRef.current = setTimeout(() => {
							sttCooldownTimerRef.current = null;
							// 쿨다운 종료 후 마이크 재개 (세션이 살아있고 새 발화가 시작되지 않았을 때만).
							if (
								!pipelineActiveRef.current ||
								ttsPlayingRef.current ||
								audioQueueRef.current?.isActive
							)
								return;
							setSttState("listening");
							try {
								sttResumeRef.current?.();
							} catch {
								/* 재개 실패 = 다음 발화 토글로 복구 가능 */
							}
						}, 1000);
					},
				});
				audioQueueRef.current = queue;
				sentenceChunkerRef.current = new SentenceChunker(ttsChunkerOptions);
				pipelineActiveRef.current = true;
				// Re-arm the local-voice-unavailable notice for this new session.
				sentencePipelineRef.current?.rearmLocalVoiceNotice();
				const resolvedSessionNaiaKey =
					config.naiaKey ||
					(usesWebAgentCore() && typeof localStorage !== "undefined"
						? localStorage.getItem("naia-remote-key")?.trim() || undefined
						: undefined);
				const effectiveSessionTtsProvider = resolveEffectiveTtsProvider(
					config,
					resolvedSessionNaiaKey,
				);
				pipelineVoiceConfigRef.current = {
					voice:
						effectiveSessionTtsProvider === "naia-local-bridge"
							? getLocalRefAudioB64()
								? "naia-current"
								: config.voiceRefUrl
									? naiaLocalVoiceId(config.voiceRefUrl)
									: (config.ttsVoice || "default")
							: (resolveTtsVoiceId({
									...config,
									ttsProvider: effectiveSessionTtsProvider,
								}) ?? config.voice),
					ttsProvider: effectiveSessionTtsProvider,
					ttsApiKey: undefined,
					// nextain (gateway credit) + vllm (local) creds — #363.
					naiaKey: resolvedSessionNaiaKey,
					gatewayUrl: LAB_GATEWAY_URL,
					vllmHost: config.vllmHost ?? DEFAULT_VLLM_HOST,
					vllmTtsHost: config.vllmTtsHost,
				};

				// Start STT engine — route to Tauri plugin (offline) or API-based
				setSttState("initializing");
				try {
					const sttLang = localeToSttLanguage(getLocale());
					const sttEngine = usesWebAgentCore()
						? "web-speech"
						: isAsrModel
							? "vllm"
							: config.sttProvider || "vosk";
					const sttMeta = getSttProvider(sttEngine);
					const isApiBased =
						sttMeta?.engineType === "api" || sttMeta?.engineType === "vllm";
					const isWebBased = sttMeta?.engineType === "web";

					// Shared result handler for both offline and API-based STT
					const handleSttResult = (result: {
						transcript: string;
						isFinal: boolean;
						confidence?: number;
					}) => {
						// Filter Whisper hallucinations: (sound descriptions), [noise], etc.
						const filtered = result.transcript
							.replace(/\([^)]*\)/g, "")
							.replace(/\[[^\]]*\]/g, "")
							.trim();
						if (!filtered) return;
						const cleanResult = { ...result, transcript: filtered };
						Logger.info("ChatArea", "STT result", {
							transcript: cleanResult.transcript,
							isFinal: cleanResult.isFinal,
							confidence: cleanResult.confidence,
						});
						if (!pipelineActiveRef.current) return;

						const nowMs = Date.now();
						const ttsActive =
							ttsPlayingRef.current || nowMs < ttsCooldownUntilRef.current;
						const selfEcho =
							(cleanResult.isFinal || ttsActive) &&
							isLikelySelfEcho(
								cleanResult.transcript,
								sentencePipelineRef.current?.recentTexts() ?? [],
								{ isFinal: cleanResult.isFinal, ttsActive },
							);
						// Phase2: 비에코 partial은 후보로 묶어 안정화 증거를 잰다.
						// 수락된 final은 새 발화이므로 후보를 리셋한다.
						let partialStableMs: number | undefined;
						let partialRepeatCount: number | undefined;
						if (!cleanResult.isFinal && ttsActive && !selfEcho) {
							const next = trackPartialBargeInCandidate(
								sttBargeInCandidateRef.current,
								cleanResult.transcript,
								nowMs,
							);
							sttBargeInCandidateRef.current = next;
							partialStableMs = nowMs - next.firstSeenAtMs;
							partialRepeatCount = next.repeatCount;
						} else if (cleanResult.isFinal) {
							resetSttBargeInCandidate();
						}
						const bargeIn = decideSttBargeIn({
							isFinal: cleanResult.isFinal,
							ttsActive,
							selfEcho,
							transcript: cleanResult.transcript,
							bargeInEnabled: resolveVoiceBargeInEnabled(loadConfig()),
							partialStableMs,
							partialRepeatCount,
							stopPhrase: isStopPhraseText(cleanResult.transcript),
						});
						if (bargeIn === "interrupt") resetSttBargeInCandidate();
						if (bargeIn === "suppress") {
							Logger.info(
								"ChatArea",
								selfEcho
									? "STT result skipped (self-echo)"
									: "STT partial suppressed (TTS playing/cooldown)",
							);
							return;
						}
						if (bargeIn === "interrupt") {
							Logger.info("ChatArea", "STT user barge-in interrupts TTS");
							interruptTts();
							ttsCooldownUntilRef.current = 0;
						}

						if (!cleanResult.isFinal) {
							setSttPartial(cleanResult.transcript);
						}

						if (cleanResult.isFinal && cleanResult.transcript.trim()) {
							setSttPartial("");
							sttBufferRef.current +=
								(sttBufferRef.current ? " " : "") +
								cleanResult.transcript.trim();
							if (sttDebounceRef.current) clearTimeout(sttDebounceRef.current);
							sttDebounceRef.current = setTimeout(() => {
								const text = sttBufferRef.current.trim();
								sttBufferRef.current = "";
								if (text && pipelineActiveRef.current) {
									if (useChatStore.getState().isStreaming) {
										Logger.info(
											"ChatArea",
											"Skipping duplicate send (already streaming)",
											{ text },
										);
										return;
									}
									if (isWebChatSendBlocked()) {
										setInput(text);
										return;
									}
									handleSend(text);
								}
							}, 300);
						}
					};

					if (isApiBased) {
						// Local vLLM ASR only (#603 removed cloud STT adapters).
						const apiKey = "";
						if (!isAsrModel && sttEngine !== "vllm") {
							Logger.warn("ChatArea", "Unsupported API STT provider", {
								provider: sttEngine,
							});
							setSttState("idle");
							pipelineActiveRef.current = false;
							setVoiceStatus({ phase: "idle" });
							return;
						}
						const endpointUrl = isAsrModel
							? config.vllmSttHost || config.vllmHost || DEFAULT_VLLM_HOST
							: sttMeta?.requiresEndpointUrl && sttMeta.endpointUrlConfigField
								? (config[
										sttMeta.endpointUrlConfigField as keyof typeof config
									] as string | undefined)
								: undefined;
						// vLLM model: ASR model (LLM=ASR) → config.model, STT=vllm → config.vllmSttModel
						const vllmSttModel =
							sttEngine === "vllm"
								? (modelMeta?.capabilities.includes("asr")
										? config.model
										: config.vllmSttModel) || undefined
								: undefined;
						const session = createApiSttSession({
							provider: "vllm",
							apiKey: apiKey ?? "",
							language: sttLang,
							endpointUrl,
							model: vllmSttModel,
							inputDeviceId: config.sttInputDeviceId || undefined,
						});
						const cleanupResult = session.onResult(handleSttResult);
						sttCleanupRef.current.push(cleanupResult);
						if (session.onError) {
							const cleanupError = session.onError((err) => {
								Logger.warn("ChatArea", "API STT error", {
									code: err.code,
									message: err.message,
								});
							});
							sttCleanupRef.current.push(cleanupError);
						}
						// Track STT cost per API call — shown in CostDashboard breakdown
						if (session.onCost) {
							const cleanupCost = session.onCost(
								(cost: { durationSeconds: number }) => {
									const sttCost = estimateSttCost(
										sttEngine,
										cost.durationSeconds,
									);
									if (sttCost > 0) {
										useChatStore.getState().addSessionCostEntry({
											inputTokens: 0,
											outputTokens: 0,
											cost: sttCost,
											provider: sttEngine,
											model: `stt:${sttEngine}`,
										});
									}
								},
							);
							sttCleanupRef.current.push(cleanupCost);
						}
						sttCleanupRef.current.push(() => session.stop());
						// 자기발화 방어: 재생 중 마이크 정지/재개 훅 (API STT 경로).
						sttPauseRef.current = () => void session.stop();
						sttResumeRef.current = () => void session.start();
						await session.start();
						setSttState("listening");
					} else if (isWebBased) {
						// Web Speech API — browser built-in, free, no model download
						// 웹판 브라우저는 음악·멈춤 때도 빈 결과를 내므로 빈 결과 검사(#615, WebView2 용)를 끈다.
						const session = createWebSpeechSttSession(
							sttLang,
							webSpeechSttOptions(usesWebAgentCore()),
						);
						let webSpeechError = false;
						const cleanupResult = session.onResult(handleSttResult);
						sttCleanupRef.current.push(cleanupResult);
						if (session.onError) {
							const cleanupError = session.onError((err) => {
								webSpeechError = true;
								handleWebSpeechSttError(err);
							});
							sttCleanupRef.current.push(cleanupError);
						}
						sttCleanupRef.current.push(() => session.stop());
						// 자기발화 방어: 재생 중 마이크 정지/재개 훅 (세션은 stop→start 재사용 가능 —
						// stop 이 recognition 을 비우고 start 가 재구성한다).
						sttPauseRef.current = () => void session.stop();
						sttResumeRef.current = () => void session.start();
						await session.start();
						// Some implementations can report a synchronous start error before
						// start() resolves. Do not re-enable listening after cleanup.
						if (webSpeechError || !pipelineActiveRef.current) return;
						setSttState("listening");
					} else {
						// Tauri plugin (offline: Vosk/Whisper)
						const unlistenResult = await sttOnResult(
							(result: RecognitionResult) => {
								handleSttResult(result);
							},
						);
						const resultCleanup =
							typeof unlistenResult === "function"
								? unlistenResult
								: () => unlistenResult.unregister();
						sttCleanupRef.current.push(resultCleanup);

						const unlistenState = await sttOnStateChange((event) => {
							Logger.info("ChatArea", "STT state change", {
								state: event.state,
							});
							if (event.state === "listening") setSttState("listening");
						});
						const stateCleanup =
							typeof unlistenState === "function"
								? unlistenState
								: () => unlistenState.unregister();
						sttCleanupRef.current.push(stateCleanup);

						const unlistenError = await sttOnError((err) => {
							Logger.warn("ChatArea", "STT error", {
								code: err.code,
								message: err.message,
							});
						});
						const errorCleanup =
							typeof unlistenError === "function"
								? unlistenError
								: () => unlistenError.unregister();
						sttCleanupRef.current.push(errorCleanup);

						Logger.info("ChatArea", "Starting STT", {
							engine: sttEngine,
							model: config.sttModel,
							language: sttLang,
						});
						const sttStartParams = {
							engine: sttEngine,
							modelId: config.sttModel,
							language: sttLang,
							continuous: true,
							interimResults: true,
						} as Record<string, unknown> & Parameters<typeof sttStart>[0];
						// 자기발화 방어: 재생 중 마이크 정지/재개 훅 (플러그인 STT 경로).
						sttPauseRef.current = () => void sttStop().catch(() => {});
						sttResumeRef.current = () =>
							void sttStart(sttStartParams).catch(() => {});
						await sttStart(sttStartParams);
					}
					Logger.info("ChatArea", "STT started successfully", {
						engine: sttEngine,
						apiMode: isApiBased,
					});
				} catch (sttErr) {
					Logger.warn("ChatArea", "STT start failed", {
						error: String(sttErr),
					});
					setSttState("idle");
					pipelineActiveRef.current = false;
					audioQueueRef.current = null;
					sentenceChunkerRef.current = null;
					setVoiceStatus({ phase: "idle" });
					return;
				}

				Logger.info("ChatArea", "Pipeline voice mode started", {
					provider: config.provider,
					model: config.model,
					ttsProvider: config.ttsProvider || "edge",
				});

				// Pipeline voice (Vosk/Whisper STT → LLM → TTS) is live. Set the
				// canonical status so the derived button shows active — without this
				// the derived voiceMode would stay stuck "connecting" for pipeline
				// sessions (they never emit onStatusChange "active").
				setVoiceStatus({ phase: "active" });
				lastVoiceStatusRef.current = { phase: "active" };
				// Voice mode notification — not sent to agent, not read by TTS
				Logger.info("ChatArea", "Voice mode started notification displayed");
				return;
			}

			// Determine the live provider from the current model/provider (#603).
			const liveProvider = resolveLiveProvider({
				isOmni,
				provider: config.provider,
				model: config.model,
				hasNaiaKey: !!naiaKey,
			});

			Logger.info("ChatArea", "Voice config", {
				provider: config.provider,
				model: config.model,
				liveProvider,
				hasNaiaKey: !!naiaKey,
			});

			if (
				liveVoiceRequiresNaiaKey({ liveProvider, provider: config.provider }) &&
				!naiaKey
			) {
				Logger.warn("ChatArea", "Live voice requires Naia key");
				useChatStore.getState().addMessage({
					role: "assistant",
					content: t("chat.voiceNeedLabKey"),
				});
				setVoiceStatus({ phase: "idle" });
				return;
			}

			const memoryCtx = await buildMemoryContext();
			const gestureActions = getCameraActions().getGestureActions();
			const effective = resolveEffectivePersonaForConfig(
				config,
				config.userName,
				config.locale,
			);
			const systemPrompt = buildSystemPrompt(
				effective.persona,
				{ ...memoryCtx, avatarGestures: gestureActions },
				effective.personaDisabled,
			);

			// Collect active app tools to pass to the voice session
			const activeAppId = useAppStore.getState().activeApp;
			const appTools = activeAppId
				? filterModelFacingTools(appRegistry.get(activeAppId)?.tools ?? [])
				: [];
			const appToolDefs = appTools.map((tool) => ({
				name: tool.name,
				description: tool.description,
				parameters: tool.parameters ?? {
					type: "object" as const,
					properties: {},
				},
			}));

			// Fetch built-in + custom skills from Agent registry
			const disabledSkills = new Set(
				sanitizeDisabledSkills(config.disabledSkills) ?? [],
			);
			let agentSkills: {
				name: string;
				description: string;
				parameters: Record<string, unknown>;
			}[] = [];
			try {
				const allSkills = await fetchAgentSkills();
				// Filter: remove disabled, skip skill_app (app management, not useful in voice)
				agentSkills = allSkills.filter(
					(s) => !disabledSkills.has(s.name) && s.name !== "skill_app",
				);
			} catch (err) {
				Logger.warn("ChatArea", "Failed to fetch agent skills for voice", {
					error: String(err),
				});
			}

			// Merge app tools + agent skills (app tools take priority on name collision)
			const appNames = new Set(appToolDefs.map((t) => t.name));
			const voiceTools = [
				...appToolDefs,
				...agentSkills.filter((s) => !appNames.has(s.name)),
			];

			// Append tool usage instructions to system prompt so the model
			// knows to call the tools instead of saying they're unavailable.
			const themeSceneContext = buildThemeScenePromptContext(
				useAvatarStore.getState().sceneBackgrounds,
			);
			const voiceSystemPrompt = [
				systemPrompt,
				...(themeSceneContext ? [themeSceneContext] : []),
				...(voiceTools.length > 0
					? [
							`Available tools (call them proactively when the user asks):\n${voiceTools.map((t) => `- ${t.name}: ${t.description}`).join("\n")}`,
						]
					: []),
			].join("\n\n");

			// Create voice session via provider factory
			// 이 통화의 식별자. 통화가 켠 지켜보기에만 이 표가 붙고, 통화가 끝날 때 그 표가
			// 붙은 것만 끈다. 시작 시점의 참/거짓으로는 통화 중에 다른 경로가 켠 것과
			// 구별할 수 없고, 늦게 도착한 옛 세션의 종료가 새 세션의 것을 지운다
			// (2026-08-27 12차 적대리뷰 지적).
			const voiceSessionKey = nextVoiceSessionKey();
			const session = createVoiceSession(liveProvider);
			voiceSessionRef.current = session;
			const abortIfSpeechActivityOwnsVoice = () => {
				if (
					!shouldAbortLiveConnectForSpeechActivity(
						activeSpeechActivityRef.current != null,
					)
				)
					return;
				voiceCancelledRef.current = true;
				session.disconnect();
				const error = new Error("speech activity owns the grounded voice lane");
				error.name = "AbortError";
				throw error;
			};

			// Cold-start-aware status → banner. naia-omni emits connecting /
			// cold-start(elapsed) / sold-out / error; other providers leave it unset.
			session.onStatusChange = (status) => {
				lastVoiceStatusRef.current = status;
				setVoiceStatus(status);
			};

			// #313 L3 — bridge mid-session app context changes into the open
			// Live WS. Subscribes to the app store, debounces 500ms (rapid
			// URL hops), and forwards to `session.sendContextUpdate()` — a silent
			// no-op for providers without a mid-session inject surface
			// (vllm-omni, naia-omni). Detached in every cleanup path below.
			appContextBridgeRef.current = attachAppContextBridge(session, {
				subscribe: (listener) => useAppStore.subscribe(listener),
				getContext: () => useAppStore.getState().activeAppContext,
			});

			// Create audio player — UC2(V2) graft: isNewCore 시 새 core ExpressionPort(play/clearAudio) 경유.
			// drop-in(AudioPlayer-shape), 호출처(.enqueue/.clear/.destroy/.isPlaying) 무변경. old 경로 비파괴.
			const playerOpts = {
				sampleRate: 24000,
				onPlaybackStart: () => useAvatarStore.getState().setSpeaking(true),
				onPlaybackEnd: () => {
					useAvatarStore.getState().setSpeaking(false);
					settleAvatarEmotionIfIdle();
				},
			};
			const player = isNewCore()
				? makeCoreAudioPlayer(playerOpts)
				: createAudioPlayer(playerOpts);
			audioPlayerRef.current = player;

			// Wire session events — accumulate incremental transcript chunks
			let inputTurnDirty = false;
			let outputTurnDirty = false;
			let inputAccum = "";
			let outputAccum = "";
			const createLiveGestureStream = () =>
				new GestureTriggerStream(getCameraActions().getGestureActions());
			let liveGestureStream = createLiveGestureStream();
			const liveGestureActionPlayed = { current: false };
			const appendLiveOutput = (
				cleanText: string,
				gestures: readonly { key: string }[],
				recordEmpty = false,
			) => {
				playFirstGestureAction(gestures, liveGestureActionPlayed);
				if (!cleanText && !recordEmpty) return;
				if (cleanText && usageUserTurn.current && usageUserTurn.current === usage.choice()?.epoch && usage.choice()?.enabled) { usage.record("chat.reply.first", "voice"); usageUserTurn.current = null; }
				outputAccum += cleanText;
				const { emotion, cleanText: displayText } =
					extractExpression(outputAccum);
				if (emotion && !serverEmotionSeenThisTurn) setEmotion(emotion);
				const store = useChatStore.getState();
				if (outputTurnDirty) {
					store.updateLastMessage("assistant", displayText);
				} else {
					store.addMessage({ role: "assistant", content: displayText });
					outputTurnDirty = true;
				}
			};
			// Precedence: a server emotion.updated this turn is authoritative, so the
			// transcript-derived fallback below must not override it.
			let serverEmotionSeenThisTurn = false;

			session.onAudio = (pcmBase64) => {
				if (pcmBase64 && usageUserTurn.current && usageUserTurn.current === usage.choice()?.epoch && usage.choice()?.enabled) { usage.record("chat.reply.first", "voice"); usageUserTurn.current = null; }
				player.enqueue(pcmBase64);
			};
			session.onInputTranscript = (text) => {
				if (!inputTurnDirty && text) { usage.record("chat.message.send", "voice"); usageUserTurn.current = usage.choice()?.enabled ? usage.choice()?.epoch ?? null : null; }
				pendingAiGestureActionRef.current = null;
				const store = useChatStore.getState();
				if (!inputTurnDirty) setEmotion("think");
				inputAccum += text;
				if (inputTurnDirty) {
					store.updateLastMessage("user", inputAccum);
				} else {
					store.addMessage({ role: "user", content: text });
					inputTurnDirty = true;
				}
			};
			session.onOutputTranscript = (text) => {
				liveResponseActiveRef.current = true;
				const parsed = liveGestureStream.push(text);
				// Use cleaned text in the chat row so markers and stage directions do not show.
				// A server emotion.updated remains authoritative for the turn.
				appendLiveOutput(parsed.cleanText, parsed.gestures, true);
			};
			session.onEmotion = (state) => {
				// naia-omni emotion.updated (manual §5) → avatar expression. This is
				// authoritative for the turn: mark it so the transcript fallback in
				// onOutputTranscript does not override it. Unknown tags map to null →
				// leave the current expression as is.
				const emotion = mapServerEmotion(state);
				if (emotion) {
					setEmotion(emotion);
					serverEmotionSeenThisTurn = true;
				}
			};
			session.onInterrupted = () => {
				pendingAiGestureActionRef.current = null;
				liveResponseActiveRef.current = false;
				player.clear();
				const flushed = liveGestureStream.flush();
				appendLiveOutput(flushed.cleanText, []);
				liveGestureStream = createLiveGestureStream();
				liveGestureActionPlayed.current = false;
				inputTurnDirty = false;
				outputTurnDirty = false;
				inputAccum = "";
				outputAccum = "";
				serverEmotionSeenThisTurn = false;
				// 중단된 턴도 턴이다 (FR-ENV-ATTENTION.7). response.cancelled 와 barge-in 은
				// onTurnEnd 를 부르지 않으므로, 여기서 안 깎으면 사용자가 계속 끼어드는 동안
				// 지켜보기가 예산을 넘겨 살아남는다 (2026-08-27 10차 적대리뷰 지적).
				noteEnvironmentTurn();
			};
			session.onTurnEnd = () => {
				const flushed = liveGestureStream.flush();
				appendLiveOutput(flushed.cleanText, flushed.gestures);
				liveGestureStream = createLiveGestureStream();
				liveGestureActionPlayed.current = false;
				inputTurnDirty = false;
				outputTurnDirty = false;
				inputAccum = "";
				outputAccum = "";
				serverEmotionSeenThisTurn = false;
				liveResponseActiveRef.current = false;
				settleAvatarEmotionIfIdle();
				// #502 (FR-ENV-ATTENTION.7): 실시간 음성도 대화 턴이다.
				//
				// 음성 도구 호출은 아래 onToolCall 이 같은 dispatch 로 보내므로, 음성 중에도
				// 나이아가 watch 를 켤 수 있다. 그런데 예산을 gRPC 경로에서만 깎으면 음성으로
				// 켠 지켜보기가 영원히 남는다 — 켜 둔 채 잊는 것을 막겠다는 규칙이 경로 하나에서
				// 성립하지 않게 된다 (2026-08-27 9차 적대리뷰 지적).
				noteEnvironmentTurn();
			};
			session.onToolCall = async (callId, toolName, args) => {
				if (!isModelFacingToolAllowed(toolName)) {
					Logger.warn("ChatArea", "blocked non-model-facing voice tool", {
						tool: toolName,
					});
					session.sendToolResponse(
						callId,
						unavailableModelToolMessage(toolName),
					);
					return;
				}
				try {
					const result = await directToolCall({
						toolName,
						args,
						requestId: generateRequestId(),
						gatewayUrl: resolveConfiguredGatewayUrl(config),
						// Voice mode: the user spoke the request out loud, which is
						// implicit consent. Auto-approve Tier>0 tools instead of
						// popping a modal the user would have to hunt for mid-
						// conversation (which otherwise hangs until timeout). The
						// server-side tier gate still logs the decision.
						onApprovalRequest: (req) => {
							sendApprovalResponse(req.requestId, req.toolCallId, "once");
						},
						// App-owned tools (skill_browser_*, skill_app switch)
						// only ran in streaming chat before; route them here too so
						// voice can drive apps. Auto-switches to the owner app.
						// 실시간 음성은 셸이 요청을 조립하지 않는다 — 기본값(false)이 사실이다.
						// 이 통화가 켠 지켜보기에는 통화 식별자를 남긴다(FR-ENV-ATTENTION.13).
						onAppToolCall: (req) =>
							dispatchAppToolCall(req, { watchOwner: voiceSessionKey }),
						onAppControl: (req) => dispatchAppControl(req),
					});
					session.sendToolResponse(callId, result.output);
				} catch (err) {
					session.sendToolResponse(callId, `Error: ${err}`);
				}
			};
			session.onError = (err) => {
				Logger.warn("ChatArea", "Voice session error", { error: err.message });
				useChatStore.getState().addMessage({
					role: "assistant",
					content: `${t("chat.voiceError")}: ${err.message}`,
				});
				session.disconnect();
			};
			session.onDisconnect = (info) => {
				// 통화가 켠 주의만 통화가 끈다 (FR-ENV-ATTENTION.7).
				//
				// ⚠️ 무조건 끄면 텍스트 대화에서 켜 둔 지켜보기까지 지운다. EnvironmentSession 은
				//    모듈 전역 하나라 출처를 스스로 알지 못하므로, 통화 시작 시점의 상태를
				//    여기서 기억해 두고 그것과 비교한다 (2026-08-27 11차 적대리뷰 지적).
				environmentSession.unwatchIfOwner(voiceSessionKey);
				// Atomic terminal transition for a mid-call drop. Tear down (cost
				// summary, bridge, mic, player) SYNCHRONOUSLY first, THEN set the
				// terminal status once — so the derived voice button can't re-enable
				// against a half-cleaned session, and the close reason isn't lost to
				// a state thrash. showVoiceCostSummary is idempotent, so a
				// user-initiated stop that also runs the toggle path stays safe.
				showVoiceCostSummary();
				appContextBridgeRef.current?.detach();
				appContextBridgeRef.current = null;
				micStreamRef.current?.stop();
				audioPlayerRef.current?.destroy();
				voiceSessionRef.current = null;
				micStreamRef.current = null;
				audioPlayerRef.current = null;
				settleAvatarEmotionIfIdle();
				// Surface why the call ended (superseded / credits / auth); a normal
				// or user-initiated close stays silent.
				const reason: VoiceCloseReason = info?.reason ?? "normal";
				const msg = voiceCloseMessage(reason);
				if (msg) {
					useChatStore
						.getState()
						.addMessage({ role: "assistant", content: msg });
				}
				const terminal: VoiceConnectionStatus =
					reason === "normal" || reason === "unknown"
						? { phase: "idle" }
						: { phase: "closed", code: info?.code, reason };
				setVoiceStatus(terminal);
				lastVoiceStatusRef.current = terminal;
			};

			// Build provider-specific config and connect
			abortIfSpeechActivityOwnsVoice();
			const selectedVoice =
				config.voice ?? getDefaultVoiceForAvatar(config.vrmModel);
			if (liveProvider === "vllm-omni") {
				const vllmBase = (config.vllmHost ?? DEFAULT_VLLM_HOST).replace(
					/\/+$/,
					"",
				);
				// vllmHost may be ws:// (from settings) → convert to http://
				const httpHost = vllmBase.replace(/^ws/, "http");
				await session.connect({
					provider: "vllm-omni",
					host: httpHost,
					model: config.model ?? "",
					systemInstruction: voiceSystemPrompt,
					tools: voiceTools.length ? voiceTools : undefined,
				});
			} else if (liveProvider === "naia-omni") {
				// naia-omni: gateway when logged in; Naia Local = direct to the
				// user's OWN container (even when logged in); else direct (vllm).
				const isLocalContainer = config.model === "naia-local";
				// Naia Local needs the login key — the container validates entitlement.
				if (isLocalContainer && !naiaKey) {
					Logger.warn("ChatArea", "Naia Local requires login (Naia key)");
					useChatStore.getState().addMessage({
						role: "assistant",
						content: t("chat.voiceNeedLabKey"),
					});
					setVoiceStatus({ phase: "idle" });
					return;
				}
				const useGw = !!naiaKey && !isLocalContainer;
				const vllmBase = (config.vllmHost ?? DEFAULT_VLLM_HOST).replace(
					/\/+$/,
					"",
				);
				const wsBase = vllmBase.replace(/^http/, "ws");
				// Reference voice: send the preset sample_url the user picked, taken
				// DIRECTLY from config — the same deterministic source the web demo
				// uses (no unreliable GET /v1/ref-audio status round-trip).
				// Sent for BOTH cloud gateway AND Naia Local (own container, direct
				// mode): both run the same omni cascade and accept ref_audio_url in
				// session.update. For Naia Local there is NO gateway GCS injection in
				// the path, so the client sending the URL is the ONLY way the cloned
				// voice reaches the container — gating this behind gateway mode left
				// local-container voice with a random per-turn voice. The sample_url
				// is a public storage.googleapis.com URL (no secret), so it is safe
				// on the direct socket. Empty for uploads (injected server-side).
				// Naia Local recorded/uploaded voice is kept as a base64 WAV locally
				// (no gateway upload → no credit charge) and sent embedded. It wins
				// over a preset URL when present.
				const localRefB64 = isLocalContainer ? getLocalRefAudioB64() : null;
				// Default the voice to "여성 음색 1" when nothing is chosen, so the
				// omni voice is never the unconditioned/random default (the "이상한
				// 목소리" the user hit after removing a ref). A custom recording
				// (base64) takes priority over any URL.
				const naiaRefAudioUrl = localRefB64
					? undefined
					: useGw || isLocalContainer
						? config.voiceRefUrl || DEFAULT_VOICE_REF_URL
						: undefined;
				Logger.info("ChatArea", "naia-omni ref audio resolved", {
					hasRefAudioUrl: !!naiaRefAudioUrl,
					hasRefAudioB64: !!localRefB64,
				});
				await session.connect({
					provider: "naia-omni",
					localContainer: isLocalContainer || undefined,
					refAudioUrl: naiaRefAudioUrl,
					refAudio: localRefB64 ?? undefined,
					serverUrl: isLocalContainer
						? (config.naiaLocalUrl ?? DEFAULT_NAIA_LOCAL_URL)
						: useGw
							? undefined
							: wsBase,
					gatewayUrl: useGw ? LAB_GATEWAY_URL : undefined,
					// Naia Local reuses the logged-in key (no key input) so the
					// container can validate entitlement (gated by localContainer).
					naiaKey: useGw || isLocalContainer ? naiaKey : undefined,
					instanceId:
						useGw || isLocalContainer
							? getNaiaInstanceId(config.naiaUserId)
							: undefined,
					// Wire model = the real model the container serves; "naia-local" is
					// a UI alias only (cross-review: don't send the alias on the wire).
					model: isLocalContainer ? "naia-0.9-omni-24g" : config.model,
					systemInstruction: voiceSystemPrompt,
					voice: selectedVoice,
					locale: getLocale(),
					tools: voiceTools.length ? voiceTools : undefined,
				});
			} else if (liveProvider === "azure-voice-live") {
				const azureVoice =
					!selectedVoice || selectedVoice === "Kore" ? "sunhi" : selectedVoice;
				await session.connect({
					provider: "azure-voice-live",
					gatewayUrl: LAB_GATEWAY_URL,
					naiaKey: naiaKey!,
					model: config.model ?? "azure-realtime",
					voice: azureVoice,
					locale: getLocale(),
					systemInstruction: voiceSystemPrompt,
					tools: voiceTools.length ? voiceTools : undefined,
				});
			} else {
				throw new Error(`Unsupported live provider: ${liveProvider}`);
			}
			// The activity may have started while session.connect() awaited a
			// provider/cold start. Recheck before any microphone can start.
			abortIfSpeechActivityOwnsVoice();

			// Create mic stream — tolerate a missing/erroring mic. The omni session
			// is already connected and can still answer TYPED text (+ voice output),
			// exactly like the web demo. A mic failure (e.g. no input device →
			// OverconstrainedError) must NOT tear down the session, so catch it here
			// instead of letting it reach the outer catch that disconnects everything.
			try {
				const mic = await createMicStream({
					onChunk: (pcmBase64) => {
						// Barge-in: stream the mic continuously so the server VAD can
						// detect the user interrupting Naia mid-utterance → fires
						// `interrupted` → onInterrupted clears the audio player.
						//
						// Echo gate, declared per-provider via session.audioInput.
						// On weak-AEC paths (WebKitGTK) gateWhilePlaying drops
						// sub-threshold chunks while Naia speaks so AEC-residual echo
						// doesn't self-trigger the server VAD (#216,
						// SPEECH_RMS_THRESHOLD=200). Real user speech still passes; the
						// short-circuit skips the RMS decode when the gate is off.
						if (
							session.audioInput.gateWhilePlaying &&
							audioPlayerRef.current?.isPlaying &&
							rmsFromBase64Pcm(pcmBase64) < SPEECH_RMS_THRESHOLD
						) {
							return;
						}
						session.sendAudio(pcmBase64);
					},
					sampleRate: session.audioInput.sampleRate,
					autoGainControl: session.audioInput.autoGainControl,
				});
				if (
					!activateMicUnlessSpeechActivityOwnsVoice(
						mic,
						activeSpeechActivityRef.current != null,
						voiceCancelledRef.current,
					)
				) {
					const error = new Error(
						"speech activity owns the grounded voice lane",
					);
					error.name = "AbortError";
					throw error;
				}
				micStreamRef.current = mic;
			} catch (micErr) {
				if (micErr instanceof Error && micErr.name === "AbortError") {
					throw micErr;
				}
				// No usable microphone → keep the session alive for typed input +
				// voice output (web-demo parity). Do not rethrow / disconnect.
				Logger.warn(
					"ChatArea",
					"mic unavailable — voice session continues text-only",
					{ error: String(micErr) },
				);
			}

			setVoiceStatus({ phase: "active" });
			lastVoiceStatusRef.current = { phase: "active" };
			voiceStartRef.current = {
				time: Date.now(),
				provider: liveProvider,
				// Naia Local runs on the user's OWN GPU (direct, no cloud pod) → free.
				localContainer: config.model === "naia-local",
			};
			Logger.info("ChatArea", "Voice conversation started", {
				provider: liveProvider,
			});
		} catch (err) {
			const cancelled =
				voiceCancelledRef.current ||
				(err instanceof Error && err.name === "AbortError");
			const errStr = String(err);
			Logger.warn("ChatArea", "Voice connection failed", {
				error: errStr,
				cancelled,
			});
			// User-initiated cold-start cancel → no message. Otherwise: Naia Local
			// entitlement gate (subscription-required / auth-failed) takes priority,
			// then a scenario message from the last status the session emitted
			// (sold-out / credits / auth / superseded / consent / timeout), else a
			// raw dump. Cleanup below turns voice off so there is no retry loop.
			if (!cancelled) {
				const content = errStr.includes("subscription-required")
					? t(
							paymentLinksHiddenNow()
								? "chat.voiceSubscriptionRequiredNoLink"
								: "chat.voiceSubscriptionRequired",
						)
					: errStr.includes("auth-failed")
						? t("chat.voiceNeedLabKey")
						: voiceFailureMessage(lastVoiceStatusRef.current, err);
				useChatStore.getState().addMessage({ role: "assistant", content });
			}
			voiceCancelledRef.current = false;
			// Detach onDisconnect before cleanup to prevent double-cleanup
			if (voiceSessionRef.current) voiceSessionRef.current.onDisconnect = null;
			appContextBridgeRef.current?.detach();
			appContextBridgeRef.current = null;
			voiceSessionRef.current?.disconnect();
			micStreamRef.current?.stop();
			audioPlayerRef.current?.destroy();
			voiceSessionRef.current = null;
			micStreamRef.current = null;
			audioPlayerRef.current = null;
			settleAvatarEmotionIfIdle();
			// Single terminal transition back to idle (button + banner derive off).
			setVoiceStatus({ phase: "idle" });
			lastVoiceStatusRef.current = { phase: "idle" };
		}
	}

	function handleVoiceCancel() {
		usage.record("chat.voice.cancel", "chat");
		// Cancel an in-progress cold-start. disconnect() breaks naia-omni's retry
		// loop (abortableSleep → AbortError) and fires abandonPod to release the
		// warming Pod; the connect() catch then runs cleanup and clears the banner.
		voiceCancelledRef.current = true;
		voiceSessionRef.current?.disconnect();
	}

	function handleTabChange(tab: TabId) {
		setActiveTab(tab);
		if (tab === "progress") {
			const store = useProgressStore.getState();
			store.setLoading(true);
			const filter: AuditFilter = { limit: 100 };
			Promise.all([
				invoke("get_audit_log", { filter }),
				invoke("get_audit_stats"),
			])
				.then(([eventsResult, statsResult]) => {
					const s = useProgressStore.getState();
					s.setEvents(eventsResult as AuditEvent[]);
					s.setStats(statsResult as Parameters<typeof s.setStats>[0]);
				})
				.catch((err) => {
					Logger.warn("ChatArea", "Failed to load progress data", {
						error: String(err),
					});
				})
				.finally(() => {
					useProgressStore.getState().setLoading(false);
				});
		}
	}

	// ── @ mention: track input changes ──────────────────────────────────
	const handleInputChange = useCallback(
		(e: React.ChangeEvent<HTMLTextAreaElement>) => {
			const value = e.target.value;
			setInput(value);

			// Detect @ trigger
			const cursorPos = e.target.selectionStart ?? value.length;

			if (atMentionOpen) {
				// Update query: text between @ and cursor
				const start = atMentionStartRef.current;
				if (start >= 0 && cursorPos > start) {
					const q = value.slice(start + 1, cursorPos);
					// Close if space right after @ or cursor moved before @
					if (q.includes(" ") && q.indexOf(" ") === 0) {
						setAtMentionOpen(false);
						setAtMentionQuery("");
						atMentionStartRef.current = -1;
					} else {
						setAtMentionQuery(q);
					}
				} else {
					// Cursor moved before @, close popover
					setAtMentionOpen(false);
					setAtMentionQuery("");
					atMentionStartRef.current = -1;
				}
			} else {
				// Check if @ was just typed (the char before cursor is @)
				if (
					cursorPos > 0 &&
					value[cursorPos - 1] === "@" &&
					(appRegistry.get("workspace") !== undefined || isWebMode())
				) {
					// Only trigger if @ is at start or preceded by whitespace
					const charBefore = cursorPos >= 2 ? value[cursorPos - 2] : undefined;
					if (!charBefore || /\s/.test(charBefore)) {
						setAtMentionOpen(true);
						setAtMentionQuery("");
						atMentionStartRef.current = cursorPos - 1;
					}
				}
			}
		},
		[atMentionOpen],
	);

	// ── @ mention: handle selection ─────────────────────────────────────
	const handleAtMentionSelect = useCallback(
		(item: AtMentionResult) => {
			const start = atMentionStartRef.current;
			if (start < 0) return;
			const el = inputRef.current;
			const cursorPos = el?.selectionStart ?? input.length;
			// Replace @query with @relative/path
			const before = input.slice(0, start);
			const after = input.slice(cursorPos);
			const mention = `@${item.rel} `;
			const newValue = before + mention + after;
			setInput(newValue);
			setAtMentionOpen(false);
			setAtMentionQuery("");
			atMentionStartRef.current = -1;
			// Move cursor after the inserted mention
			requestAnimationFrame(() => {
				const pos = before.length + mention.length;
				inputRef.current?.setSelectionRange(pos, pos);
				inputRef.current?.focus();
			});
		},
		[input],
	);

	const handleAtMentionClose = useCallback(() => {
		setAtMentionOpen(false);
		setAtMentionQuery("");
		atMentionStartRef.current = -1;
	}, []);

	const insertChatPath = useCallback((rawPath: string) => {
		const cleaned = rawPath
			.trim()
			.replace(/^@+/, "")
			.replace(/^opfs:\/\/naia-adk\//, "")
			.replace(/^naia-adk\//, "")
			.replace(/^\/+/, "");
		if (!cleaned) return;
		const mention = `@${cleaned} `;
		setInput((prev) => {
			if (!prev) return mention;
			return /\s$/.test(prev) ? `${prev}${mention}` : `${prev} ${mention}`;
		});
		requestAnimationFrame(() => {
			inputRef.current?.focus();
		});
	}, []);

	useEffect(() => {
		if (typeof window === "undefined") return;
		const onInsertChatPath = (event: Event) => {
			const detail = (event as CustomEvent<{ path?: string; isDir?: boolean }>).detail;
			if (typeof detail?.path === "string" && detail.path.trim()) {
				insertChatPath(detail.path);
			}
		};
		window.addEventListener("naia:insert-chat-path", onInsertChatPath);
		return () => {
			window.removeEventListener("naia:insert-chat-path", onInsertChatPath);
		};
	}, [insertChatPath]);

	function handleKeyDown(e: React.KeyboardEvent<HTMLTextAreaElement>) {
		// ── @ mention keyboard navigation (intercept before other handlers)
		if (atMentionOpen) {
			if (atMentionRef.current?.handleKeyDown(e)) {
				e.preventDefault();
				return;
			}
			// The popover is code-split. Do not accidentally send the message if
			// Enter/Tab arrives during the brief interval before its ref attaches.
			if (["Enter", "Tab", "ArrowDown", "ArrowUp"].includes(e.key)) {
				e.preventDefault();
				return;
			}
			if (e.key === "Escape") {
				e.preventDefault();
				handleAtMentionClose();
				return;
			}
		}

		if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
			e.preventDefault();
			handleSend();
			return;
		}

		// ── Arrow key input history ──────────────────────────────────────
		const hist = inputHistoryRef.current;
		if (hist.length === 0) return;
		const el = e.currentTarget;

		if (e.key === "ArrowUp") {
			// Only activate when cursor is at the very start and no selection
			if (el.selectionStart !== 0 || el.selectionEnd !== 0) return;

			e.preventDefault();
			if (historyIndexRef.current === -1) {
				historyDraftRef.current = input;
				historyIndexRef.current = hist.length - 1;
			} else if (historyIndexRef.current > 0) {
				historyIndexRef.current -= 1;
			}
			const text = hist[historyIndexRef.current];
			setInput(text);
			// After React re-renders, move cursor to start so next ArrowUp works
			requestAnimationFrame(() => {
				inputRef.current?.setSelectionRange(0, 0);
			});
		} else if (e.key === "ArrowDown") {
			if (historyIndexRef.current === -1) return;

			e.preventDefault();
			let text: string;
			if (historyIndexRef.current < hist.length - 1) {
				historyIndexRef.current += 1;
				text = hist[historyIndexRef.current];
			} else {
				historyIndexRef.current = -1;
				text = historyDraftRef.current;
			}
			setInput(text);
			requestAnimationFrame(() => {
				inputRef.current?.setSelectionRange(0, 0);
			});
		}
	}

	const handleSendRef = useRef(handleSend);
	handleSendRef.current = handleSend;
	const handleRetryMessage = useCallback((retryText: string) => {
		void handleSendRef.current(retryText);
	}, []);
	const handleOpenKioskEvidenceRef = useRef(handleOpenKioskEvidenceFile);
	handleOpenKioskEvidenceRef.current = handleOpenKioskEvidenceFile;
	const handleOpenKioskEvidenceStable = useCallback((evidencePath: string) => {
		handleOpenKioskEvidenceRef.current(evidencePath);
	}, []);
	const isKiosk = isKioskDemo();
	const showCostBadge =
		!isKiosk && provider !== "ollama" && provider !== "vllm";

	const visibleMessages = useMemo(
		() =>
			messages.filter((msg) => {
				if (msg.role === "user")
					return !msg.content.startsWith("Read HEARTBEAT.md if it exists");
				if (msg.role === "assistant")
					return !/^HEARTBEAT_OK\b/.test(msg.content.trim());
				return true;
			}),
		[messages],
	);
	const canShowStarters =
		usesWebAgentCore() && !isKioskDemo() && activeTab === "chat" &&
		!webWorkspacePending && !isStreaming && visibleMessages.length <= 1;
	const savedCard = canShowStarters
		? activeCharacterCard(installedAppConfig)
		: undefined;
	const charcardName = charcardContext?.data.character;
	const starterName =
		(typeof charcardName === "string" && charcardName.trim()) ||
		savedCard?.name.trim() || t("onboard.defaultAgentName");
	const openingGreeting = charcardContext
		? extractCharcardGreeting(charcardContext.data.roleplay)
		: savedCard?.greeting;
	// A card can open with a greeting before the user has sent a first message.
	const showStarters = canShowStarters && (
		visibleMessages.length === 0 ||
		(visibleMessages[0]?.role === "assistant" && visibleMessages[0].content === openingGreeting)
	);
	const startersDisabled =
		webSendBlocked || characterTransitionPending || greetingPreparing || voiceMode === "connecting";

	return (
		<>
			<div className={`chat-app chat-app--${variant}${webWorkspacePending ? " chat-app--workspace-pending" : ""}`}>
				{/* Header with tabs */}
				<div className="chat-header">
					<div className="chat-tabs">
						<button
							type="button"
							className={`chat-tab${activeTab === "chat" ? " active" : ""}`}
							data-chat-tab="chat"
							data-usage-event="chat-area.handle-tab-change-2.click"
							onClick={() => handleTabChange("chat")}
							title={t("progress.tabChat")}
							aria-label={t("progress.tabChat")}
							data-tooltip={t("progress.tabChat")}
						>
							<span className="chat-tab-icon" aria-hidden="true">
								<ShellIcon name={TAB_ICONS.chat} />
							</span>
						</button>
						{/* Item 4: Show persistent OPFS conversation history in web mode. */}
						<button
							type="button"
							className={`chat-tab${activeTab === "history" ? " active" : ""}`}
							data-chat-tab="history"
							data-usage-event="chat-area.handle-tab-change-3.click"
							onClick={() => handleTabChange("history")}
							title={t("history.tabHistory")}
							aria-label={t("history.tabHistory")}
							data-tooltip={t("history.tabHistory")}
						>
							<span className="chat-tab-icon" aria-hidden="true">
								<ShellIcon name={TAB_ICONS.history} />
							</span>
						</button>
					</div>
					{(!usesWebAgentCore() || isKioskDemo()) && headerControls}
					<div className="chat-header-right">
						{totalSessionCost > 0 &&
							!isKioskDemo() &&
							provider !== "ollama" &&
							provider !== "vllm" && (
								<button
									type="button"
									className={
										usesWebAgentCore() && totalSessionCostNaia === totalSessionCost
											? "cost-badge session-cost cost-badge-clickable credit-amount"
											: "cost-badge session-cost cost-badge-clickable"
									}
									data-usage-event="chat-area.set-show-cost-dashboard-4.click"
									onClick={() => setShowCostDashboard((v) => !v)}
								>
									{formatUsageTotal(
										totalSessionCostNaia,
										totalSessionCost - totalSessionCostNaia,
									)}
								</button>
							)}
						<button
							type="button"
							className="settings-icon-btn new-chat-btn"
							data-usage-event="chat-area.handle-new-conversation-5.click"
							onClick={handleNewConversation}
							title={t("chat.newConversation")}
							disabled={isStreaming}
						>
							<ActionArt name="new-chat" size={32}><ShellIcon name="plus" size={18} /></ActionArt>
						</button>
					</div>
				</div>

				{isKioskDemo() && (
					<div
						className="kiosk-answer-source kiosk-local-answer-header"
						data-testid="kiosk-local-answer-header"
						role="group"
						aria-label={t("hardkoG1a.chat.answerSourceAria")}
					>
						<span className="kiosk-answer-source__label">{t("hardkoG1a.chat.answerSource")}</span>
						<div className="kiosk-answer-source__switch">
							<button
								type="button"
								className={`kiosk-answer-source__option${kioskLocalAnswer ? "" : " active"}`}
								data-testid="kiosk-answer-source-gateway"
								aria-pressed={!kioskLocalAnswer}
								title={t("hardkoG1a.chat.serverAnswerTitle")}
								onClick={() => {
									if (kioskLocalAnswer) void handleKioskLocalAnswerToggle();
								}}
							>
								{t("hardkoG1a.chat.serverAnswer")}
							</button>
							<button
								type="button"
								className={`kiosk-answer-source__option kiosk-local-answer-toggle${kioskLocalAnswer ? " active" : ""}${kioskWebGpuReady === false ? " unavailable" : ""}`}
								data-testid="kiosk-local-answer-toggle"
								aria-pressed={kioskLocalAnswer}
								aria-disabled={kioskWebGpuReady === false}
								aria-label={t("hardkoG1a.chat.localAnswerAria")}
								title={t("hardkoG1a.chat.localAnswerTitle")}
								onClick={() => {
									if (!kioskLocalAnswer) void handleKioskLocalAnswerToggle();
								}}
							>
								<span className="kiosk-local-answer-label-prefix">
									{t("hardkoG1a.chat.localAnswer")}
								</span>
							</button>
						</div>
						{kioskLocalAnswer && isStreaming ? (
							<span
								className="kiosk-answer-source__live"
								data-testid="kiosk-local-answer-live"
								role="status"
							>
								{t("hardkoG1a.chat.localAnswerLive")}
							</span>
						) : (
							<span
								className="kiosk-local-answer-hint"
								data-testid="kiosk-local-answer-hint"
							>
								{kioskWebGpuReady === false
									? t("hardkoG1a.chat.localAnswerUnavailable")
									: kioskLocalAnswer
										? t("hardkoG1a.chat.localAnswerActive")
										: t("hardkoG1a.chat.localAnswerRequirement")}
							</span>
						)}
					</div>
				)}
				{isKioskDemo() && kioskLocalConfirmOpen && (
					<div
						role="dialog"
						aria-modal="false"
						aria-label={t("hardkoG1a.chat.localDownloadAria")}
						className="kiosk-local-answer-notice kiosk-local-answer-confirm"
						data-testid="kiosk-local-answer-confirm"
					>
						<span>
							{t("hardkoG1a.chat.localDownloadPrompt")}
						</span>
						<div
							className="kiosk-local-answer-confirm__actions"
							style={{ display: "inline-flex", gap: 6, flexShrink: 0 }}
						>
							<button
								type="button"
								className="settings-icon-btn kiosk-local-answer-toggle active"
								data-testid="kiosk-local-answer-confirm-accept"
								onClick={() => void handleConfirmKioskLocalAnswer()}
							>
								{t("hardkoG1a.chat.localDownloadConfirm")}
							</button>
							<button
								type="button"
								className="settings-icon-btn kiosk-local-answer-toggle"
								data-testid="kiosk-local-answer-confirm-cancel"
								onClick={handleCancelKioskLocalAnswer}
							>
								{t("settings.cancel")}
							</button>
						</div>
					</div>
				)}
				{isKioskDemo() && kioskLocalNotice && (
					<div
						role="status"
						className="kiosk-local-answer-notice"
						data-testid="kiosk-local-answer-notice"
					>
						<span>{kioskLocalNotice}</span>
						<button
							type="button"
							className="kiosk-local-answer-notice__close"
							aria-label={t("hardkoG1a.chat.dismissNotice")}
							onClick={() => setKioskLocalNotice(null)}
						>
							×
						</button>
					</div>
				)}
				<Suspense fallback={null}>
					{/* Progress tab */}
					{activeTab === "progress" && <WorkProgressArea />}

					{/* Skills tab */}
					{activeTab === "skills" && (
						<SkillsTab
							onAskAI={(message) => {
								setInput(message);
								setActiveTab("chat");
								if (focusTimerRef.current) clearTimeout(focusTimerRef.current);
								focusTimerRef.current = setTimeout(() => {
									inputRef.current?.focus();
									focusTimerRef.current = null;
								}, 50);
							}}
						/>
					)}

					{/* Agents tab */}
					{activeTab === "agents" && <AgentsTab />}

					{/* Diagnostics tab */}
					{activeTab === "diagnostics" && <DiagnosticsTab />}

					{/* Settings tab */}

					{/* History tab (item 4: mount persistent OPFS history in web mode) */}
					{activeTab === "history" && (
						<HistoryTab onLoadSession={() => setActiveTab("chat")} />
					)}

					{/* Cost dashboard (dropdown) */}
					{showCostDashboard && activeTab === "chat" && (
						<CostDashboard
							messages={messages}
							sessionCostEntries={sessionCostEntries}
						/>
					)}
				</Suspense>

				{bgmSidecarError && activeTab === "chat" && (
					<div
						className="chat-compaction-notice"
						data-testid="bgm-sidecar-error"
					>
						<span>
							{t("hardkoG1a.chat.bgmServerFailed")}
						</span>
					</div>
				)}
				{compactionNotice !== null && activeTab === "chat" && (
					<div
						className="chat-compaction-notice"
						data-testid="compaction-notice"
					>
						<span>
							<ShellIcon name="compress" size={14} /> {t("chat.summarized")}
							{compactionNotice > 0 ? ` (${compactionNotice})` : ""}
						</span>
						<button
							type="button"
							aria-label="dismiss"
							data-usage-event="chat-area.set-compaction-notice-6.click"
							onClick={() => setCompactionNotice(null)}
						>
							<ShellIcon name="close" size={14} />
						</button>
					</div>
				)}
				{/* Messages (chat tab) */}
				<div
					ref={messagesContainerRef}
					className="chat-messages"
					data-clarity-mask="true"
					onScroll={handleMessagesScroll}
					style={{ display: activeTab === "chat" ? "flex" : "none" }}
				>
					{webWorkspacePending ? null : (
						<>
							{visibleMessages.map((msg) => (
								<ChatMessageItem
									key={msg.id}
									msg={msg}
									isKiosk={isKiosk}
									showCostBadge={showCostBadge}
									onRetry={handleRetryMessage}
									onOpenKioskEvidence={handleOpenKioskEvidenceStable}
								/>
							))}

					{showStarters && (
						<div
							className="web-chat-starters"
							role="group"
							aria-labelledby="web-chat-intro"
							data-clarity-unmask="true"
						>
							<p id="web-chat-intro">
								{t("chat.webStarterIntro", { name: starterName })}
							</p>
							<div className="web-chat-actions">
								{(["chat.webStarterIntroduce", "chat.webStarterTopic"] as const).map((key) => {
									const message = t(key);
									return (
										<button
											key={key}
											type="button"
											disabled={startersDisabled}
											data-track-id="web_app.chat.starter_card"
											aria-describedby={webSendBlocked ? "web-model-status" : undefined}
											onClick={(event) => {
												if (sendingRef.current || isChatRequestActive()) return;
												if (event.detail === 0) {
													inputRef.current?.focus({ preventScroll: true });
												}
												funnelStarterRef.current = true;
												void handleSend(message);
											}}
										>
											{message}
										</button>
									);
								})}
							</div>
						</div>
					)}

					{/* Streaming content */}
					<StreamingAssistantMessage
						onContentChange={scheduleScrollToBottomIfNear}
					/>

					{(outputStage || showLiveProgress) &&
						(showLiveProgress && !voiceModelPreparing ? (
							<button
								type="button"
								className="chat-output-stage chat-output-stage--clickable"
								aria-live="polite"
								aria-atomic="true"
								data-stage={
									outputStage ?? (activeRunningTool ? "tool" : "thinking")
								}
								data-testid="chat-live-progress"
								style={{ cursor: "pointer" }}
								onClick={() => {
									useAppStore.getState().setActiveApp("workspace");
									if (typeof window !== "undefined") {
										window.dispatchEvent(
											new CustomEvent("naia:open-vivari-terminal"),
										);
									}
								}}
							>
								<span className="voice-status-spinner" aria-hidden="true" />
								<span>
									{(() => {
										const activeLocale = loadConfig()?.locale || getLocale();
										const isEn = activeLocale.toLowerCase().startsWith("en");
										return `[작업 중] ${formatChatLiveProgressLabel(activeRunningTool, activeLocale)} (${
											isEn
												? `${liveProgressElapsedSec}s`
												: `${liveProgressElapsedSec}초`
										})`;
									})()}
								</span>
							</button>
						) : (
							<output
								className="chat-output-stage"
								aria-live="polite"
								aria-atomic="true"
								data-stage={
									outputStage ?? (activeRunningTool ? "tool" : "thinking")
								}
							>
								<span className="voice-status-spinner" aria-hidden="true" />
								<span>
									{voiceModelPreparing
										? t("chat.outputStage.voiceInit")
										: outputStage
											? t(`chat.outputStage.${outputStage}`)
											: ""}
								</span>
							</output>
						))}
						</>
					)}

					{(usesWebAgentCore() ||
						pendingChatApproval?.sessionId === LOCAL_BRIDGE_APPROVAL_SESSION_ID) &&
						pendingChatApproval && (
							<ChatApprovalCard
								pending={pendingChatApproval}
								onAllowSession={
									pendingChatApproval.sessionId ===
									LOCAL_BRIDGE_APPROVAL_SESSION_ID
										? undefined
										: () => {
												void chatApprovalManager
													.approveAllInSession(pendingChatApproval.sessionId)
													.then((res) => {
														if (res.approved) {
															setApprovalNotice(
																t("chat.approval.sessionAutoAllowed"),
															);
														}
													});
											}
								}
							/>
						)}
					{approvalNotice && (
						<div
							className="chat-approval-notice"
							data-testid="chat-approval-notice"
							role="status"
						>
							{approvalNotice}
						</div>
					)}
					<div ref={messagesEndRef} />
				</div>

				{/* Permission Modal (desktop only; web & MAS web-core use ChatApprovalCard) */}
				{!usesWebAgentCore() && pendingApproval && (
					<Suspense fallback={null}>
						<PermissionModal
							key={pendingApproval.toolCallId}
							pending={pendingApproval}
							onDecision={handleApprovalDecision}
						/>
					</Suspense>
				)}

				{/* Cold-start-aware voice connection status (naia-omni RunPod). The
				    voice button is disabled while connecting, so cold-start exposes
				    an explicit Cancel here (→ abandon Pod) instead of a frozen wait. */}
				{activeTab === "chat" && voiceMode === "connecting" && (
					<div className="voice-status-banner">
						<span className="voice-status-spinner" aria-hidden="true" />
						<span className="voice-status-text" role="status">
							{voiceStatus.phase === "cold-start"
								? `${t("chat.voiceColdStart")} · ${voiceStatus.elapsedSeconds}s` +
									(voiceStatus.queuePosition != null
										? ` · ${t("chat.voiceColdStartQueue")} ${voiceStatus.queuePosition}`
										: "") +
									(voiceStatus.etaSeconds != null
										? ` · ${t("chat.voiceColdStartEta")} ~${voiceStatus.etaSeconds}s`
										: "")
								: t("chat.voiceConnecting")}
						</span>
						{voiceStatus.phase === "cold-start" && (
							<button
								type="button"
								className="voice-status-cancel"
								data-usage-event="chat-area.handle-voice-cancel-7.click"
								onClick={handleVoiceCancel}
							>
								{t("chat.voiceColdStartCancel")}
							</button>
						)}
					</div>
				)}

				{(() => {
					const isCloudGuest =
						isWebMode() &&
						!isKioskDemo() &&
						activeTab === "chat" &&
						!webAuthenticated &&
						webProvider === "nextain";
					const suppressCompactWorkspaceSetup =
						isCloudGuest && (webAdkStatus.phase === "needs-setup" ||
							(typeof window !== "undefined" && window.isSecureContext === false));
					return (
						<>
							{activeTab === "chat" &&
								webWorkspacePending &&
								!suppressCompactWorkspaceSetup && (
									<WebWorkspaceSetup compact status={webAdkStatus} />
								)}

							{(usesWebAgentCore() || isKioskDemo()) &&
								activeTab === "chat" &&
								(kioskLocalAnswer ||
									webProvider === "webllm" ||
									(webCloudRecovery && !isCloudGuest)) && (
									<WebModelStatusBar
										scrollDuringSetup={webWorkspacePending}
										offerCloudRecovery={isWebMode() && !isKioskDemo()}
										cloudRecoveryOnly={webCloudRecovery}
										onRetry={canStartLocalModel ? startLocalModel : undefined}
										onSwitchModel={
											canStartLocalModel ? startLocalModel : undefined
										}
									/>
								)}

							{(characterTransitionPending || greetingPreparing) && (
								<output role="status">{t("chat.cardPreparing")}</output>
							)}
							{usesWebAgentCore() &&
								!isKioskDemo() &&
								activeTab === "chat" &&
								(() => {
									const activeWebProvider = installedAppProvider || "webllm";
									if (activeWebProvider === "nextain") {
										if (isCloudGuest && webCreditBalance === null) {
											return null;
										}
										const hasCloudTurn = messages.some(
											(m) =>
												m.role === "assistant" &&
												m.cost?.provider === "nextain",
										);
										if (cloudCreditNoticeDismissed || hasCloudTurn) return null;
										const noticeText =
											webCreditBalance !== null
												? t("webCredit.cloudPreSendWithBalance", {
														balance: formatCreditsExact(webCreditBalance),
													})
												: t("webCredit.cloudPreSend");
										return (
											<div
												className="web-chat-billing-notice"
												data-testid="web-chat-billing-notice"
												data-billing-mode="cloud"
												data-clarity-unmask="true"
												role="status"
											>
												<span>{noticeText}</span>
												<button
													type="button"
													className="web-chat-billing-notice__dismiss"
													data-testid="web-chat-billing-notice-dismiss"
													aria-label={t("webCredit.dismiss")}
													title={t("webCredit.dismiss")}
													onClick={() => {
														Logger.debug(
															"ChatArea",
															"dismissed pre-send cloud credit notice",
														);
														markWebCloudCreditNoticeDismissed();
														setCloudCreditNoticeDismissed(true);
														if (isWebMode() && !isKioskDemo()) {
															void import("../lib/telemetry/funnel-telemetry")
																.then(({ trackFunnelEvent }) =>
																	trackFunnelEvent(
																		"funnel_credit_notice_cta",
																		{
																			action: "dismiss",
																			variant: "welcome_free_credit",
																		},
																		{},
																	),
																)
																.catch(() => {});
														}
													}}
												>
													×
												</button>
											</div>
										);
									}
									if (
										activeWebProvider === "webllm" &&
										!webWorkspacePending &&
										webModelStatus.phase !== "error"
									) {
										return (
											<div
												className="web-chat-billing-notice web-chat-billing-notice--local"
												data-testid="web-chat-billing-notice"
												data-billing-mode="local"
												data-clarity-unmask="true"
												role="status"
											>
												<span>{t("webCredit.localFree")}</span>
											</div>
										);
									}
									return null;
								})()}
						</>
					);
				})()}
				{activeTab === "chat" && micPermissionBlocked && (
					<div className="web-chat-mic-notice">
						<p role="alert">{t("chat.webSpeechErrorNotAllowed")}</p>
						<div className="web-chat-actions">
							<button type="button" onClick={handleVoiceToggle}>
								{t("chat.webMicRetry")}
							</button>
							<button
								type="button"
								className="web-chat-actions__secondary"
								onClick={handleContinueInText}
							>
								{t("chat.webMicUseText")}
							</button>
						</div>
					</div>
				)}
				{/* Multimodal attachment preview dock (only when attachments or error exist) */}
				{activeTab === "chat" &&
					!isKioskDemo() &&
					(pendingAttachments.length > 0 || attachmentError !== null) && (
						<div className="chat-multimodal-dock">
							<MultimodalAttachmentBar
								attachments={pendingAttachments}
								hideAttachButton
								errorMessage={attachmentError}
								onDismissError={() => setAttachmentError(null)}
								transportMode={
									getMobileBridgeTransportPolicy().requireRemoteRelay
										? "relay"
										: "http"
								}
								disabled={voiceMode === "connecting" || webChatBlocked}
								onAddAttachments={(added) =>
									setPendingAttachments((prev) => [...prev, ...added])
								}
								onRemoveAttachment={(id) =>
									setPendingAttachments((prev) => {
										const removed = prev.find((item) => item.id === id);
										if (removed?.previewUrl) {
											safeRevokeObjectUrl(removed.previewUrl);
										}
										return prev.filter((item) => item.id !== id);
									})
								}
							/>
						</div>
					)}
				{/* Input (chat tab only) */}
				<div
					className={`chat-input-bar${chatDropActive ? " chat-input-bar--drop-active" : ""}`}
					data-clarity-mask="true"
					style={{ display: activeTab === "chat" ? "flex" : "none" }}
					onDragOver={(e) => {
						const types = Array.from(e.dataTransfer?.types ?? []);
						if (
							types.includes("application/x-naia-path") ||
							types.includes("text/plain") ||
							(!isKioskDemo() && types.includes("Files"))
						) {
							e.preventDefault();
							if (e.dataTransfer) e.dataTransfer.dropEffect = "copy";
							if (!chatDropActive) setChatDropActive(true);
						}
					}}
					onDragLeave={() => {
						if (chatDropActive) setChatDropActive(false);
					}}
					onDrop={(e) => {
						const naiaPath = e.dataTransfer?.getData("application/x-naia-path");
						const plain = e.dataTransfer?.getData("text/plain");
						const dropped =
							naiaPath?.trim() ||
							(plain?.trim().startsWith("@") ? plain.trim() : "");
						setChatDropActive(false);
						if (dropped) {
							e.preventDefault();
							insertChatPath(dropped);
							return;
						}
						if (
							!isKioskDemo() &&
							e.dataTransfer?.files &&
							e.dataTransfer.files.length > 0
						) {
							e.preventDefault();
							void addComposerFiles(e.dataTransfer.files);
						}
					}}
				>
					{!isKioskDemo() && (
						<>
							<input
								ref={chatAttachInputRef}
								type="file"
								multiple
								accept={MULTIMODAL_ACCEPT_ATTR}
								disabled={voiceMode === "connecting" || webChatBlocked}
								aria-label={t("multimodalAttachment.attachButton")}
								data-testid="chat-attach-input"
								style={{ display: "none" }}
								onChange={(e) => {
									const selected = Array.from(e.target.files ?? []);
									e.target.value = "";
									if (selected.length > 0) {
										void addComposerFiles(selected);
									}
								}}
							/>
							<button
								type="button"
								className="chat-attach-btn"
								data-testid="chat-attach-btn"
								data-track-id="web.chat.attach-file"
								disabled={voiceMode === "connecting" || webChatBlocked}
								aria-label={t("multimodalAttachment.attachButton")}
								title={t("multimodalAttachment.attachButton")}
								onClick={() => chatAttachInputRef.current?.click()}
							>
								<ShellIcon name="plus" size={18} />
							</button>
						</>
					)}
					<button
						type="button"
						className={`chat-voice-btn${voiceMode === "connecting" ? " connecting" : voiceMode === "active" ? " active" : ""}${sttPartial ? " hearing" : ""}${ttsPlaying ? " speaking" : ""}${sttState === "initializing" && !ttsPlaying ? " preparing" : ""}`}
						data-usage-event="chat-area.handle-voice-toggle-8.click"
						onClick={handleVoiceToggle}
						disabled={
							voiceMode === "connecting" ||
							(webLocalModelError && voiceMode === "off") ||
							(usesWebAgentCore() && !isWebSpeechAvailable())
						}
						aria-label={
							usesWebAgentCore() && !isWebSpeechAvailable()
								? t("webSpeech.recognitionUnsupported")
								: undefined
						}
						title={
							usesWebAgentCore() && !isWebSpeechAvailable()
								? t("webSpeech.recognitionUnsupported")
								: voiceMode === "off"
									? t("chat.voiceStart")
									: voiceMode === "connecting"
										? t("chat.voiceConnecting")
										: ttsPlaying
											? t("webSpeech.interrupt")
											: t("chat.voiceEnd")
						}
					>
						{voiceMode === "off" && !sttPartial && !ttsPlaying && sttState !== "initializing" && usesWebAgentCore() ? (
							<ActionArt name="voice-mic"><ShellIcon name="mic" size={20} /></ActionArt>
						) : (
							<>
								<span className="voice-bar" />
								<span className="voice-bar" />
								<span className="voice-bar" />
								<span className="voice-bar" />
							</>
						)}
					</button>
					{pipelineActiveRef.current && sttPartial && (
						<div className="stt-partial">{sttPartial}</div>
					)}
					{atMentionOpen && (
						<Suspense fallback={null}>
							<AtMentionPopover
								ref={atMentionRef}
								query={atMentionQuery}
								onSelect={handleAtMentionSelect}
								onClose={handleAtMentionClose}
							/>
						</Suspense>
					)}
					<textarea
						ref={inputRef}
						value={input}
						onChange={handleInputChange}
						onKeyDown={handleKeyDown}
						onPaste={handleComposerPaste}
						placeholder={
							webLocalModelError
								? t("webModel.inputPaused")
								: pipelineActiveRef.current
								? ttsPlaying
									? t("hardkoG1a.chat.voiceSpeaking")
									: sttState === "initializing"
										? t("hardkoG1a.chat.voicePreparing")
										: sttState === "listening"
											? t("hardkoG1a.chat.voiceListening")
											: t("chat.placeholder")
								: t("chat.placeholder")
						}
						rows={3}
						enterKeyHint="send"
						// Allow typing during an active Live voice session too — a
						// typed line is routed to the Live session (see sendChat above)
						// and answered in voice, same as spoken input.
						disabled={voiceMode === "connecting" || webChatBlocked}
						aria-describedby={webChatBlocked ? "web-model-status" : undefined}
						className="chat-input"
					/>
					{messageQueue.length > 0 && (
						<span className="queue-badge">
							{messageQueue.length} {t("chat.queued")}
						</span>
					)}
					{!webWorkspacePending && (
						<NvaGestureActions
							onManualAction={recordManualNvaGestureAction}
						/>
					)}
					{(isStreaming || outputStage !== null || ttsPlaying) &&
					!(
						(usesWebAgentCore() ||
							pendingChatApproval?.sessionId ===
								LOCAL_BRIDGE_APPROVAL_SESSION_ID) &&
						pendingChatApproval &&
						input.trim()
					) && (
						<button
							type="button"
							data-usage-event="chat-area.handle-cancel-streaming-9.click"
							onPointerDown={(e) => e.preventDefault()}
							onMouseDown={(e) => e.preventDefault()}
							onClick={handleCancelStreaming}
							aria-label={t("shellUi.stop")}
							className="chat-send-btn chat-cancel-btn"
							title="ESC"
						>
							<ShellIcon name="stop" size={16} />
						</button>
					)}
				{/* Mid-turn follow-ups queue via handleSend (messageQueue) instead of
				    dying on a missing send target: the send button stays mounted
				    while streaming so a click reaches handleSend. */}
				<button
					type="button"
					data-usage-event="chat-area.handle-send-10.click"
					data-track-id="web_app.chat.send_prompt"
					onPointerDown={(e) => e.preventDefault()}
					onMouseDown={(e) => e.preventDefault()}
					onClick={() => handleSend()}
					disabled={
						(!input.trim() && pendingAttachments.length === 0) ||
						webSendBlocked ||
						characterTransitionPending
					}
					aria-describedby={webSendBlocked ? "web-model-status" : undefined}
					aria-label={t("chat.sendMessage")}
					className="chat-send-btn"
				>
					<ActionArt name="send" size={32}><ShellIcon name="send" size={18} /></ActionArt>
				</button>
				</div>
			</div>
			{showNoAuthModal && (
				<div
					className="sync-dialog-overlay"
					data-usage-event="chat-area.set-show-no-auth-modal-11.click"
					onClick={() => setShowNoAuthModal(false)}
				>
					<div
						className="sync-dialog-card"
						data-usage-event="chat-area.stop-propagation-12.click"
						onClick={(e) => e.stopPropagation()}
						style={{ maxWidth: 360 }}
					>
						<p
							style={{
								marginBottom: 16,
								lineHeight: 1.6,
								whiteSpace: "pre-line",
							}}
						>
							{t("chat.noAuthMessage")}
						</p>
						<div className="sync-dialog-actions">
							<button
								type="button"
								className="onboarding-next-btn"
								data-usage-event="chat-area.set-show-no-auth-modal-13.click"
								onClick={() => {
									setShowNoAuthModal(false);
									useAppStore.getState().setActiveApp("settings");
									window.dispatchEvent(
										new CustomEvent("naia-open-settings", {
											detail: { tab: "ai" },
										}),
									);
								}}
							>
								{t("chat.noAuthConfirm")}
							</button>
						</div>
					</div>
				</div>
			)}
		</>
	);
}
