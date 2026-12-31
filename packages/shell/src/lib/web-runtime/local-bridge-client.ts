import { invoke } from "@tauri-apps/api/core";
import type { AgentBridge } from "./agent-bridge";
import { getAdkPath } from "../adk-store";
import { t } from "../i18n";
import { Logger } from "../logger";
import { getStoredLocalSessionId, useChatStore } from "../../stores/chat";
import { localBridgeErrorGuidance } from "./local-bridge-error-guidance";
import {
	WssRelayTransport,
	WssRelayTransportError,
	type WssRpcResponse,
} from "../wss-relay-transport";
import {
	getMobileBridgeTransportPolicy,
	type MobileBridgeTransportPolicy,
} from "../mobile/capacitor-runtime";
import {
	type ChatCodeApprovalManager,
	getSharedChatCodeApprovalManager,
} from "./chat-code-approval";
import {
	getVivariSessionSnapshot,
	recordVivariSessionEvent,
	registerVivariCancelHandler,
	setVivariSessionState,
} from "./vivari-session-monitor";
import { isDesktopWebCore, isWebMode } from "./web-assets";
import { type WebFs, getWebFs } from "./web-fs";
import {
	appendWebConversationMessages,
	resolveWebConversationsDir,
	safeSessionBase,
} from "./web-workspace-commands";
import type {
	ShellToolCallSseEvent,
	ShellToolCatalogSnapshot,
	ShellToolResultEnvelope,
} from "./local-bridge-shell-tools";
import { VOXCPM2_TTS_MODEL_ID } from "../llm/model-defaults";

export interface LocalBridgeShellToolsProvider {
	buildCatalog: (options: {
		clientSessionId: string;
		revision?: number;
		allowBrowser?: boolean;
	}) => ShellToolCatalogSnapshot;
	executeCall: (
		call: ShellToolCallSseEvent,
		deps?: { fs?: WebFs; signal?: AbortSignal },
	) => Promise<ShellToolResultEnvelope>;
}

let registeredShellToolsProvider: LocalBridgeShellToolsProvider | null = null;

export function registerLocalBridgeShellToolsProvider(
	provider: LocalBridgeShellToolsProvider,
): void {
	registeredShellToolsProvider = provider;
}
import { type AppConfig, loadConfig, saveConfig } from "../config";
import { resolveEffectivePersonaForConfig } from "../character-theme";
import { buildSystemPrompt } from "../persona";

export function buildLocalBridgeSystemPrompt(
	config?: Partial<AppConfig> | null,
	extraSystemPrompt?: string,
	options?: { includeToolGuidance?: boolean },
): string | null {
	const cfg = config === undefined ? loadConfig() : config;
	const extra =
		typeof extraSystemPrompt === "string" && extraSystemPrompt.trim()
			? extraSystemPrompt.trim()
			: null;
	if (cfg?.personaDisabled === true) return extra;
	const effectiveCfg: Partial<AppConfig> = cfg ?? {};
	const agentName = effectiveCfg.agentName?.trim() || "나이아";
	const effective = resolveEffectivePersonaForConfig(
		effectiveCfg,
		effectiveCfg.userName,
		effectiveCfg.locale,
	);
	if (effective.personaDisabled) return extra;
	const basePrompt = buildSystemPrompt(
		effective.persona,
		{
			agentName,
			userName: effectiveCfg.userName?.trim() || undefined,
			honorific: effectiveCfg.honorific?.trim() || undefined,
			speechStyle: effectiveCfg.speechStyle?.trim() || undefined,
			locale: effectiveCfg.locale?.trim() || undefined,
		},
		effective.personaDisabled,
	);
	const identityGuard = [
		`You are ${agentName}, the user's personal AI assistant.`,
		`Always respond in character as ${agentName}.`,
		"Never introduce or identify yourself as the underlying base model (such as Qwen, Gemma, Llama, Muse, DeepSeek, or any generic LLM).",
		"However, if the user explicitly asks what model or engine you are running on, answer factually using the model name in [Runtime Info].",
	].join(" ");
	const toolGuidance =
		options?.includeToolGuidance !== false
			? "Built-in Naia apps (일정/캘린더, 작업, 문서/메모, 기억, BGM, 앱스토어) are connected via the provided function tools. Always invoke them to look up or modify app data rather than saying you cannot access them."
			: null;
	const parts = [identityGuard, toolGuidance, basePrompt, extra].filter(
		(part): part is string => typeof part === "string" && part.trim().length > 0,
	);
	return parts.length > 0 ? parts.join("\n\n") : null;
}

export function injectLocalOpenAiSystemPrompt(
	messages: unknown[] | undefined,
	prompt: string | undefined,
	systemPrompt: string | null,
	options?: { replaceExistingSystem?: boolean },
): unknown[] | undefined {
	if (!systemPrompt) return messages;
	if (Array.isArray(messages) && messages.length > 0) {
		const first = messages[0];
		if (
			first !== null &&
			typeof first === "object" &&
			(first as { role?: unknown }).role === "system"
		) {
			if (options?.replaceExistingSystem) {
				return [{ role: "system", content: systemPrompt }, ...messages.slice(1)];
			}
			return messages;
		}
		return [{ role: "system", content: systemPrompt }, ...messages];
	}
	if (typeof prompt === "string" && prompt.trim().length > 0) {
		return [
			{ role: "system", content: systemPrompt },
			{ role: "user", content: prompt },
		];
	}
	return messages;
}

const FINISH_PERSIST_TIMEOUT_MS = 1_500;

function extractLocalBridgeUserContent(parsed: Record<string, unknown>): string {
	if (Array.isArray(parsed.messages)) {
		for (let i = parsed.messages.length - 1; i >= 0; i--) {
			const msg = parsed.messages[i] as {
				role?: unknown;
				content?: unknown;
			} | null;
			if (msg && msg.role === "user" && typeof msg.content === "string") {
				return msg.content;
			}
		}
	}
	if (typeof parsed.message === "string") return parsed.message;
	if (typeof parsed.prompt === "string") return parsed.prompt;
	return "";
}

async function readPersistedBridgeSessionId(
	shellSessionId: string,
	adapter: string,
	fs: WebFs,
	conversationsDir: string,
): Promise<string | undefined> {
	try {
		const filePath = `${conversationsDir}/${safeSessionBase(shellSessionId)}.jsonl`;
		const raw = await fs.readText(filePath);
		if (!raw) return undefined;
		const lines = raw.split(/\r?\n/);
		for (let i = lines.length - 1; i >= 0; i--) {
			const trimmed = lines[i]?.trim();
			if (!trimmed) continue;
			try {
				const entry = JSON.parse(trimmed) as {
					bridgeSessionId?: unknown;
					bridgeAdapter?: unknown;
				};
				if (
					typeof entry.bridgeSessionId === "string" &&
					entry.bridgeSessionId.trim().length > 0 &&
					(typeof entry.bridgeAdapter !== "string" ||
						entry.bridgeAdapter.trim().length === 0 ||
						entry.bridgeAdapter === adapter)
				) {
					return entry.bridgeSessionId.trim();
				}
			} catch {
				// Ignore malformed JSONL line
			}
		}
	} catch {
		// Never block or fail a bridge request if OPFS lookup is unavailable
	}
	return undefined;
}

async function persistLocalBridgeTurn(opts: {
	shellSessionId: string;
	conversationsDir: string;
	userContent: string;
	userTimestamp: number;
	assistantReply: string;
	replyTimestamp: number;
	bridgeSessionId?: string;
	bridgeAdapter: string;
	fs: WebFs;
	appendConversationMessages?: typeof appendWebConversationMessages;
	hasCustomPersistence: boolean;
}): Promise<void> {
	const bridgeSessionId =
		typeof opts.bridgeSessionId === "string" &&
		opts.bridgeSessionId.trim().length > 0
			? opts.bridgeSessionId.trim()
			: undefined;
	const masAdkPath =
		!opts.hasCustomPersistence && isDesktopWebCore()
			? getAdkPath()?.trim() ?? ""
			: "";
	if (masAdkPath) {
		const lines = [
			JSON.stringify({
				role: "user",
				content: opts.userContent,
				timestamp: opts.userTimestamp,
			}),
			JSON.stringify({
				role: "assistant",
				content: opts.assistantReply,
				timestamp: opts.replyTimestamp,
				...(bridgeSessionId
					? { bridgeSessionId, bridgeAdapter: opts.bridgeAdapter }
					: {}),
			}),
		];
		await invoke("append_conversation_messages", {
			adkPath: masAdkPath,
			sessionId: opts.shellSessionId,
			lines,
		});
		return;
	}
	const persist =
		opts.appendConversationMessages ?? appendWebConversationMessages;
	await persist(
		opts.shellSessionId,
		[
			{
				role: "user",
				content: opts.userContent,
				timestamp: opts.userTimestamp,
			},
			{
				role: "assistant",
				content: opts.assistantReply,
				timestamp: opts.replyTimestamp,
				...(bridgeSessionId
					? { bridgeSessionId, bridgeAdapter: opts.bridgeAdapter }
					: {}),
			},
		],
		opts.fs,
		opts.conversationsDir,
	);
}

export type LocalBridgeAdapter = string;

export const BUILTIN_ADAPTER_IDS = [
	"agy",
	"claude",
	"codex",
	"grok",
	"muse",
	"opencode",
	"local-openai",
	"ssh",
] as const;

export const ADAPTER_ID_PATTERN = /^[a-z0-9][a-z0-9_-]{0,63}$/;

export function isValidLocalBridgeAdapterId(id: unknown): id is string {
	return typeof id === "string" && ADAPTER_ID_PATTERN.test(id.trim());
}

export type LocalBridgeReasoningEffort = "low" | "medium" | "high" | "xhigh";

export const VALID_LOCAL_BRIDGE_REASONING_EFFORTS: readonly LocalBridgeReasoningEffort[] =
	["low", "medium", "high", "xhigh"] as const;

export function normalizeLocalBridgeReasoningEffort(
	raw: unknown,
): LocalBridgeReasoningEffort | undefined {
	if (typeof raw !== "string") return undefined;
	const trimmed = raw.trim().toLowerCase();
	return (VALID_LOCAL_BRIDGE_REASONING_EFFORTS as readonly string[]).includes(
		trimmed,
	)
		? (trimmed as LocalBridgeReasoningEffort)
		: undefined;
}

export interface MasterBrainRouting {
	bridgeAdapter?: string;
	bridgeModel?: string;
	bridgeReasoningEffort?: LocalBridgeReasoningEffort;
	bridgeLocalOpenAiModel?: string;
	bridgeEndpoint?: string;
	bridgeRoutingUpdatedAt?: number;
}

export function extractMasterBrainRouting(
	settingsPayload: unknown,
): MasterBrainRouting | null {
	if (
		!settingsPayload ||
		typeof settingsPayload !== "object" ||
		Array.isArray(settingsPayload)
	) {
		return null;
	}
	const rec = settingsPayload as Record<string, unknown>;
	const bridgeAdapter =
		typeof rec.bridgeAdapter === "string" &&
		isValidLocalBridgeAdapterId(rec.bridgeAdapter)
			? rec.bridgeAdapter.trim()
			: undefined;
	const bridgeModel =
		typeof rec.bridgeModel === "string" && rec.bridgeModel.trim().length > 0
			? rec.bridgeModel.trim()
			: undefined;
	const bridgeReasoningEffort = normalizeLocalBridgeReasoningEffort(
		rec.bridgeReasoningEffort,
	);
	const bridgeLocalOpenAiModel =
		typeof rec.bridgeLocalOpenAiModel === "string" &&
		rec.bridgeLocalOpenAiModel.trim().length > 0
			? rec.bridgeLocalOpenAiModel.trim()
			: undefined;
	const bridgeEndpoint =
		typeof rec.bridgeEndpoint === "string" &&
		rec.bridgeEndpoint.trim().length > 0
			? rec.bridgeEndpoint.trim()
			: undefined;
	const bridgeRoutingUpdatedAt =
		typeof rec.bridgeRoutingUpdatedAt === "number" &&
		Number.isFinite(rec.bridgeRoutingUpdatedAt) &&
		rec.bridgeRoutingUpdatedAt > 0
			? rec.bridgeRoutingUpdatedAt
			: undefined;
	if (
		!bridgeAdapter &&
		!bridgeModel &&
		!bridgeReasoningEffort &&
		!bridgeLocalOpenAiModel &&
		!bridgeEndpoint &&
		bridgeRoutingUpdatedAt === undefined
	) {
		return null;
	}
	return {
		...(bridgeAdapter ? { bridgeAdapter } : {}),
		...(bridgeModel ? { bridgeModel } : {}),
		...(bridgeReasoningEffort ? { bridgeReasoningEffort } : {}),
		...(bridgeLocalOpenAiModel ? { bridgeLocalOpenAiModel } : {}),
		...(bridgeEndpoint ? { bridgeEndpoint } : {}),
		...(bridgeRoutingUpdatedAt !== undefined
			? { bridgeRoutingUpdatedAt }
			: {}),
	};
}

export function applyMasterBrainRoutingToBridgeConfig(
	cfg: LocalBridgeConfig,
	routing: MasterBrainRouting,
): LocalBridgeConfig {
	if (!routing.bridgeAdapter) return cfg;
	const nextModel =
		routing.bridgeAdapter === "local-openai"
			? (routing.bridgeLocalOpenAiModel ?? routing.bridgeModel)
			: routing.bridgeModel;
	return {
		...cfg,
		adapter: routing.bridgeAdapter,
		model: nextModel,
		reasoningEffort: routing.bridgeReasoningEffort,
		endpoint: routing.bridgeEndpoint,
	};
}

export interface MasterPersonaFields {
	personality: string;
	tone: string;
	rules: string;
	greeting: string;
	direct: string;
}

export interface MasterPersonaSettings {
	agentName?: string;
	userName?: string;
	honorific?: string;
	speechStyle?: string;
	persona?: string;
	personaDisabled?: boolean;
	personaFields?: MasterPersonaFields;
	userPersona?: string;
	activeCardId?: string | null;
	personaUpdatedAt: number;
}

export function extractMasterPersonaSettings(
	settingsPayload: unknown,
): MasterPersonaSettings | null {
	if (
		!settingsPayload ||
		typeof settingsPayload !== "object" ||
		Array.isArray(settingsPayload)
	) {
		return null;
	}
	const root = settingsPayload as Record<string, unknown>;
	const raw =
		root.personaSync &&
		typeof root.personaSync === "object" &&
		!Array.isArray(root.personaSync)
			? (root.personaSync as Record<string, unknown>)
			: root;

	const personaUpdatedAt =
		typeof raw.personaUpdatedAt === "number" &&
		Number.isFinite(raw.personaUpdatedAt) &&
		raw.personaUpdatedAt > 0
			? raw.personaUpdatedAt
			: undefined;
	if (personaUpdatedAt === undefined) {
		return null;
	}

	const out: MasterPersonaSettings = { personaUpdatedAt };
	if (typeof raw.agentName === "string") {
		out.agentName = raw.agentName.trim();
	}
	if (typeof raw.userName === "string") {
		out.userName = raw.userName.trim();
	}
	if (typeof raw.honorific === "string") {
		out.honorific = raw.honorific.trim();
	}
	if (typeof raw.speechStyle === "string" && raw.speechStyle.trim().length > 0) {
		out.speechStyle = raw.speechStyle.trim();
	}
	if (typeof raw.persona === "string") {
		out.persona = raw.persona;
	}
	if (typeof raw.personaDisabled === "boolean") {
		out.personaDisabled = raw.personaDisabled;
	}
	if (
		raw.personaFields &&
		typeof raw.personaFields === "object" &&
		!Array.isArray(raw.personaFields)
	) {
		const f = raw.personaFields as Record<string, unknown>;
		out.personaFields = {
			personality: typeof f.personality === "string" ? f.personality : "",
			tone: typeof f.tone === "string" ? f.tone : "",
			rules: typeof f.rules === "string" ? f.rules : "",
			greeting: typeof f.greeting === "string" ? f.greeting : "",
			direct: typeof f.direct === "string" ? f.direct : "",
		};
	}
	if (typeof raw.userPersona === "string") {
		out.userPersona = raw.userPersona;
	}
	if (raw.activeCardId === null) {
		out.activeCardId = null;
	} else if (
		typeof raw.activeCardId === "string" &&
		raw.activeCardId.trim().length > 0
	) {
		out.activeCardId = raw.activeCardId.trim();
	}
	return out;
}

export function applyMasterPersonaToConfig(
	current: AppConfig,
	synced: MasterPersonaSettings,
	opts?: { force?: boolean },
): { next: AppConfig; changed: boolean } {
	const currentPrefs =
		current.uiPreferences &&
		typeof current.uiPreferences === "object" &&
		!Array.isArray(current.uiPreferences)
			? (current.uiPreferences as Record<string, unknown>)
			: {};
	const localUpdatedAt =
		typeof currentPrefs.b2cPersonaUpdatedAt === "number" &&
		Number.isFinite(currentPrefs.b2cPersonaUpdatedAt)
			? currentPrefs.b2cPersonaUpdatedAt
			: 0;
	if (!opts?.force && synced.personaUpdatedAt <= localUpdatedAt) {
		return { next: current, changed: false };
	}

	const nextPrefs: Record<string, unknown> = {
		...currentPrefs,
		b2cPersonaUpdatedAt: synced.personaUpdatedAt,
	};
	if (synced.personaFields !== undefined) {
		nextPrefs.b2cPersonaFields = {
			personality: synced.personaFields.personality,
			tone: synced.personaFields.tone,
			rules: synced.personaFields.rules,
			greeting: synced.personaFields.greeting,
			direct: synced.personaFields.direct,
		};
	}
	if (synced.userPersona !== undefined) {
		nextPrefs.b2cUserPersona = synced.userPersona;
	}
	if (synced.activeCardId === null) {
		delete nextPrefs.b2cActiveCardId;
	} else if (synced.activeCardId !== undefined) {
		nextPrefs.b2cActiveCardId = synced.activeCardId;
	}

	const next: AppConfig = {
		...current,
		...("agentName" in synced
			? { agentName: synced.agentName?.trim() || undefined }
			: {}),
		...("userName" in synced
			? { userName: synced.userName?.trim() || undefined }
			: {}),
		...("honorific" in synced
			? { honorific: synced.honorific?.trim() || undefined }
			: {}),
		...("speechStyle" in synced && synced.speechStyle
			? { speechStyle: synced.speechStyle }
			: {}),
		...("persona" in synced
			? { persona: synced.persona?.trim() || undefined }
			: {}),
		...("personaDisabled" in synced
			? { personaDisabled: synced.personaDisabled }
			: {}),
		uiPreferences: nextPrefs,
	};
	return { next, changed: true };
}

export function applyMasterPersonaToLocalConfig(
	synced: MasterPersonaSettings,
	opts?: { force?: boolean },
): { applied: boolean; config: AppConfig | null } {
	const current = loadConfig();
	if (!current) return { applied: false, config: null };
	const { next, changed } = applyMasterPersonaToConfig(current, synced, opts);
	if (!changed) return { applied: false, config: current };
	saveConfig(next);
	return { applied: true, config: next };
}

export interface LocalBridgeAdapterInfo {
	id: string;
	available: boolean;
	displayName?: string;
	source?: string;
	kind?: string;
	binary?: string;
	defaultModel?: string;
	models?: string[];
	supportedEfforts?: LocalBridgeReasoningEffort[];
}

export type LocalBridgeApprovalStatus =
	| "pending"
	| "approved"
	| "denied"
	| "cancelled"
	| "expired";

export interface LocalBridgeApprovalChallenge {
	approvalId: string;
	challengeId?: string;
	approvalCode?: string;
	status: LocalBridgeApprovalStatus | string;
	tool?: string;
	summary: string;
	riskTier?: "standard" | "destructive";
	digest?: string;
	expiresAt: number;
	/** Owning bridge turn (SSE requestId). Used for per-turn isolation. */
	turnRequestId?: string;
}

export interface LocalBridgeApprovalRecord {
	approvalId: string;
	challengeId?: string;
	status: LocalBridgeApprovalStatus;
	tool?: string;
	summary?: string;
	riskTier?: "standard" | "destructive";
	createdAt?: number;
	expiresAt: number;
	resolvedAt?: number;
	decision?: "approve" | "deny";
}

export interface LocalBridgeApprovalDecisionRequest {
	decision: "approve" | "deny";
	approvalCode?: string;
	scope?: "once" | "session_exact";
}

export interface LocalBridgeApprovalDecisionResult {
	ok: boolean;
	approvalId: string;
	status: LocalBridgeApprovalStatus | string;
	approved: boolean;
	approvalToken?: string;
	error?: string;
}

export interface LocalBridgeApprovalCancelResult {
	ok: boolean;
	approvalId: string;
	status: LocalBridgeApprovalStatus | string;
	error?: string;
}

export interface LocalBridgeApprovalResolution {
	approved: boolean;
	approvalToken?: string;
	scope?: "once" | "session_exact";
	approvalCode?: string;
}

export type LocalBridgeApprovalHandler = (
	challenge: LocalBridgeApprovalChallenge,
) => Promise<LocalBridgeApprovalResolution | null>;

export class LocalBridgeApprovalRequiredError extends Error {
	readonly challenge: LocalBridgeApprovalChallenge;
	readonly code = "approval_required";

	constructor(challenge: LocalBridgeApprovalChallenge, message?: string) {
		super(
			message ??
				`Local bridge approval required (${challenge.approvalId}): ${challenge.summary}`,
		);
		this.name = "LocalBridgeApprovalRequiredError";
		this.challenge = challenge;
	}
}

export interface LocalBridgeConfig {
	baseUrl: string;
	adapter: LocalBridgeAdapter;
	model?: string;
	reasoningEffort?: LocalBridgeReasoningEffort;
	target?: string;
	endpoint?: string;
	persistToken: boolean;
	llmGpuIndex?: number;
	voiceGpuIndex?: number;
	useLocalBridgeVoice?: boolean;
	transportMode?: "http" | "relay";
	relayUrl?: string;
	bridgeId?: string;
	embeddedSidecar?: boolean;
}

export interface LocalBridgeGpuInfo {
	index: number;
	name: string;
	memoryTotalMb: number;
	memoryFreeMb: number;
	memoryUsedMb: number;
	utilizationPct: number;
}

export interface LocalBridgeVoiceEngineStatus {
	reachable: boolean;
	ttsReady: boolean;
	url: string;
	error?: string;
}

export interface LocalBridgeHardwareInfo {
	gpus: LocalBridgeGpuInfo[];
	gpuCount: number;
	voiceEngine: LocalBridgeVoiceEngineStatus;
}

export interface LocalBridgeHealth {
	ok: boolean;
	version?: string;
	adapters?: LocalBridgeAdapterInfo[];
	pairedCount?: number;
	requiresPairing?: boolean;
	workspaceSource?: "explicit" | "default";
	adkAutoSeedEligible?: boolean;
	error?: string;
}

export interface PairResult {
	ok: boolean;
	tokenId?: string;
	expiresAt?: number;
	error?: string;
}

export const LOCAL_BRIDGE_CONFIG_KEY = "naia-local-bridge-config";
export const LOCAL_BRIDGE_TOKEN_KEY = "naia-local-bridge-token";
export const LOCAL_BRIDGE_TOKEN_TARGET_KEY = "naia-local-bridge-token-target";

let localBridgeTokenGeneration = 0;

export function getLocalBridgeTokenGeneration(): number {
	return localBridgeTokenGeneration;
}

const tokenClearedListeners = new Set<() => void>();
const tokenSetListeners = new Set<() => void>();

export function onLocalBridgeTokenCleared(listener: () => void): () => void {
	tokenClearedListeners.add(listener);
	return () => {
		tokenClearedListeners.delete(listener);
	};
}

export function onLocalBridgeTokenSet(listener: () => void): () => void {
	tokenSetListeners.add(listener);
	return () => {
		tokenSetListeners.delete(listener);
	};
}

const DEFAULT_CONFIG: LocalBridgeConfig = {
	baseUrl: "http://127.0.0.1:3940",
	adapter: "agy",
	persistToken: true,
};

export function normalizeBaseUrl(raw: string): string {
	return raw.trim().replace(/\/+$/, "") || DEFAULT_CONFIG.baseUrl;
}

/**
 * Prepends `http://` when a user enters a bare loopback host/port such as
 * `127.0.0.1:11434/v1`, `localhost:8080/v1`, or `[::1]:11434/v1`.
 */
export function normalizeLoopbackEndpointInput(
	raw?: string,
): string | undefined {
	if (typeof raw !== "string") return undefined;
	const trimmed = raw.trim();
	if (!trimmed) return undefined;
	if (
		!trimmed.includes("://") &&
		/^(?:127\.\d+\.\d+\.\d+|localhost|\[::1\])(?::\d+)?(?:\/.*)?$/i.test(
			trimmed,
		)
	) {
		return `http://${trimmed}`;
	}
	return trimmed;
}

function resolveDefaultLocalBridgeConfig(): LocalBridgeConfig {
	const policy = getMobileBridgeTransportPolicy();
	if (policy.requireRemoteRelay) {
		return { ...DEFAULT_CONFIG, transportMode: "relay" };
	}
	return { ...DEFAULT_CONFIG };
}

function parseLocalBridgeConfigRaw(raw: string | null): LocalBridgeConfig {
	const policy = getMobileBridgeTransportPolicy();
	const defaultCfg = resolveDefaultLocalBridgeConfig();
	try {
		if (!raw) return defaultCfg;
		const parsed = JSON.parse(raw) as Partial<LocalBridgeConfig> | null;
		if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
			return defaultCfg;
		}
		const baseUrl =
			typeof parsed.baseUrl === "string" && parsed.baseUrl.trim().length > 0
				? normalizeBaseUrl(parsed.baseUrl)
				: DEFAULT_CONFIG.baseUrl;
		const adapter: LocalBridgeAdapter = isValidLocalBridgeAdapterId(
			parsed.adapter,
		)
			? parsed.adapter.trim()
			: DEFAULT_CONFIG.adapter;
		const persistToken = parsed.persistToken !== false;
		const transportMode: "http" | "relay" = policy.requireRemoteRelay
			? "relay"
			: parsed.transportMode === "relay"
				? "relay"
				: "http";
		return {
			baseUrl,
			adapter,
			model:
				typeof parsed.model === "string" && parsed.model.trim()
					? parsed.model.trim()
					: undefined,
			reasoningEffort: normalizeLocalBridgeReasoningEffort(
				parsed.reasoningEffort,
			),
			target:
				typeof parsed.target === "string" && parsed.target.trim()
					? parsed.target.trim()
					: undefined,
			endpoint:
				typeof parsed.endpoint === "string" && parsed.endpoint.trim()
					? parsed.endpoint.trim()
					: undefined,
			persistToken,
			llmGpuIndex:
				typeof parsed.llmGpuIndex === "number" &&
				Number.isInteger(parsed.llmGpuIndex) &&
				parsed.llmGpuIndex >= 0
					? parsed.llmGpuIndex
					: undefined,
			voiceGpuIndex:
				typeof parsed.voiceGpuIndex === "number" &&
				Number.isInteger(parsed.voiceGpuIndex) &&
				parsed.voiceGpuIndex >= 0
					? parsed.voiceGpuIndex
					: undefined,
			// VoxCPM2 local bridge voice is retired from service routing:
			// normalize any legacy persisted `useLocalBridgeVoice: true` to `false`.
			useLocalBridgeVoice: false,
			transportMode,
			relayUrl:
				typeof parsed.relayUrl === "string" && parsed.relayUrl.trim()
					? parsed.relayUrl.trim()
					: undefined,
			bridgeId:
				typeof parsed.bridgeId === "string" && parsed.bridgeId.trim()
					? parsed.bridgeId.trim()
					: undefined,
			embeddedSidecar:
				transportMode !== "relay" && typeof parsed.embeddedSidecar === "boolean"
					? parsed.embeddedSidecar
					: undefined,
		};
	} catch {
		return defaultCfg;
	}
}

/**
 * [L10] Safe JSON parsing + schema validation with default recovery.
 */
export function loadLocalBridgeConfig(): LocalBridgeConfig {
	const defaultCfg = resolveDefaultLocalBridgeConfig();
	try {
		if (typeof localStorage === "undefined") {
			return defaultCfg;
		}
		const raw = localStorage.getItem(LOCAL_BRIDGE_CONFIG_KEY);
		return parseLocalBridgeConfigRaw(raw);
	} catch {
		return defaultCfg;
	}
}

function sanitizeLocalBridgeConfig(
	config: LocalBridgeConfig,
): LocalBridgeConfig {
	const policy = getMobileBridgeTransportPolicy();
	const effectiveTransportMode: "http" | "relay" = policy.requireRemoteRelay
		? "relay"
		: config.transportMode === "relay"
			? "relay"
			: "http";
	return {
		baseUrl: normalizeBaseUrl(config.baseUrl),
		adapter: isValidLocalBridgeAdapterId(config.adapter)
			? config.adapter.trim()
			: DEFAULT_CONFIG.adapter,
		model: config.model?.trim() || undefined,
		reasoningEffort: normalizeLocalBridgeReasoningEffort(
			config.reasoningEffort,
		),
		target: config.target?.trim() || undefined,
		endpoint: config.endpoint?.trim() || undefined,
		persistToken: config.persistToken === true,
		llmGpuIndex:
			typeof config.llmGpuIndex === "number" &&
			Number.isInteger(config.llmGpuIndex) &&
			config.llmGpuIndex >= 0
				? config.llmGpuIndex
				: undefined,
		voiceGpuIndex:
			typeof config.voiceGpuIndex === "number" &&
			Number.isInteger(config.voiceGpuIndex) &&
			config.voiceGpuIndex >= 0
				? config.voiceGpuIndex
				: undefined,
		// VoxCPM2 local bridge voice is retired from service routing.
		useLocalBridgeVoice: false,
		transportMode: effectiveTransportMode,
		relayUrl: config.relayUrl?.trim() || undefined,
		bridgeId: config.bridgeId?.trim() || undefined,
		...(effectiveTransportMode !== "relay" &&
		typeof config.embeddedSidecar === "boolean"
			? { embeddedSidecar: config.embeddedSidecar }
			: {}),
	};
}

export function saveLocalBridgeConfig(config: LocalBridgeConfig): boolean {
	const sanitized = sanitizeLocalBridgeConfig(config);
	const local = getStorageSafe("local");
	if (local.error || !local.storage) {
		return false;
	}
	const prevConfigRead = tryReadRawStorageKey(
		local.storage,
		LOCAL_BRIDGE_CONFIG_KEY,
	);
	if (!prevConfigRead.ok) {
		return false;
	}
	const session = getStorageSafe("session");
	if (session.error) {
		return false;
	}
	const prevLocalTokRead = tryReadRawStorageKey(
		local.storage,
		LOCAL_BRIDGE_TOKEN_KEY,
	);
	const prevLocalTgtRead = tryReadRawStorageKey(
		local.storage,
		LOCAL_BRIDGE_TOKEN_TARGET_KEY,
	);
	const prevSessionTokRead = tryReadRawStorageKey(
		session.storage,
		LOCAL_BRIDGE_TOKEN_KEY,
	);
	const prevSessionTgtRead = tryReadRawStorageKey(
		session.storage,
		LOCAL_BRIDGE_TOKEN_TARGET_KEY,
	);
	if (
		!prevLocalTokRead.ok ||
		!prevLocalTgtRead.ok ||
		!prevSessionTokRead.ok ||
		!prevSessionTgtRead.ok
	) {
		return false;
	}
	const prevRawConfig = prevConfigRead.value;
	const prevTargetKey = getLocalBridgeTargetKey(
		parseLocalBridgeConfigRaw(prevRawConfig),
	);
	const nextTargetKey = getLocalBridgeTargetKey(sanitized);

	let legacyStorage: Storage | null = null;
	if (prevTargetKey !== nextTargetKey) {
		let prevPersistTokenAllowed = true;
		if (prevRawConfig) {
			try {
				const parsed = JSON.parse(prevRawConfig) as {
					persistToken?: unknown;
				} | null;
				if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
					prevPersistTokenAllowed = parsed.persistToken !== false;
				}
			} catch {
				// malformed config defaults to allowing persistence
			}
		}
		const sessionHasToken =
			prevSessionTokRead.value !== null &&
			prevSessionTokRead.value.trim().length > 0;
		const sessionHasTarget =
			prevSessionTgtRead.value !== null &&
			prevSessionTgtRead.value.trim().length > 0;
		const localHasToken =
			prevLocalTokRead.value !== null &&
			prevLocalTokRead.value.trim().length > 0;
		const localHasTarget =
			prevLocalTgtRead.value !== null &&
			prevLocalTgtRead.value.trim().length > 0;
		if (sessionHasToken) {
			if (!sessionHasTarget) {
				legacyStorage = session.storage;
			}
		} else if (prevPersistTokenAllowed && localHasToken && !localHasTarget) {
			legacyStorage = local.storage;
		}
	}

	const restorePrevConfig = () => {
		try {
			if (prevRawConfig !== null) {
				local.storage!.setItem(LOCAL_BRIDGE_CONFIG_KEY, prevRawConfig);
			} else {
				local.storage!.removeItem(LOCAL_BRIDGE_CONFIG_KEY);
			}
		} catch {
			// best-effort rollback
		}
	};

	const serialized = JSON.stringify(sanitized);
	try {
		local.storage.setItem(LOCAL_BRIDGE_CONFIG_KEY, serialized);
		const verifyRead = tryReadRawStorageKey(
			local.storage,
			LOCAL_BRIDGE_CONFIG_KEY,
		);
		if (!verifyRead.ok || verifyRead.value !== serialized) {
			restorePrevConfig();
			return false;
		}
	} catch {
		restorePrevConfig();
		return false;
	}

	if (prevTargetKey !== nextTargetKey && legacyStorage) {
		let associated = false;
		try {
			legacyStorage.setItem(LOCAL_BRIDGE_TOKEN_TARGET_KEY, prevTargetKey);
			const verifyTarget = tryReadRawStorageKey(
				legacyStorage,
				LOCAL_BRIDGE_TOKEN_TARGET_KEY,
			);
			associated =
				verifyTarget.ok && verifyTarget.value?.trim() === prevTargetKey;
		} catch {
			associated = false;
		}
		if (!associated) {
			clearLocalBridgeToken();
		}
	}
	return true;
}

function getStorageSafe(kind: "local" | "session"): {
	storage: Storage | null;
	error: boolean;
} {
	try {
		if (kind === "local") {
			return {
				storage: typeof localStorage !== "undefined" ? localStorage : null,
				error: false,
			};
		}
		return {
			storage: typeof sessionStorage !== "undefined" ? sessionStorage : null,
			error: false,
		};
	} catch {
		return { storage: null, error: true };
	}
}

function readTokenEntryFromStorage(
	storage: Storage | null,
): { token: string; targetKey: string | null } | null {
	if (!storage) return null;
	try {
		const tok = storage.getItem(LOCAL_BRIDGE_TOKEN_KEY);
		if (tok && tok.trim().length > 0) {
			const target =
				storage.getItem(LOCAL_BRIDGE_TOKEN_TARGET_KEY)?.trim() || null;
			return {
				token: tok.trim(),
				targetKey: target,
			};
		}
	} catch {
		// ignore
	}
	return null;
}

function isLocalBridgeTokenPersistenceAllowed(): boolean {
	const local = getStorageSafe("local");
	if (!local.storage) return true;
	try {
		const raw = local.storage.getItem(LOCAL_BRIDGE_CONFIG_KEY);
		if (!raw) return true;
		const parsed = JSON.parse(raw) as { persistToken?: unknown } | null;
		if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
			return parsed.persistToken !== false;
		}
	} catch {
		// ignore malformed config; default to allowing persistence
	}
	return true;
}

function readStoredLocalBridgeTokenEntry(): {
	token: string;
	targetKey: string | null;
	storage: "session" | "local";
} | null {
	const session = getStorageSafe("session");
	const sessionEntry = readTokenEntryFromStorage(session.storage);
	if (sessionEntry) {
		return { ...sessionEntry, storage: "session" };
	}
	if (!isLocalBridgeTokenPersistenceAllowed()) {
		return null;
	}
	const local = getStorageSafe("local");
	const localEntry = readTokenEntryFromStorage(local.storage);
	if (localEntry) {
		return { ...localEntry, storage: "local" };
	}
	return null;
}

/**
 * Moves the active Bearer token between sessionStorage and localStorage when
 * the user toggles "keep connected". Reconciles BOTH storages on every call
 * (never short-circuits if destination already has a token), verifies unwanted
 * storage removal by read-back, rolls back newly written destination keys on
 * failure, and returns `false` whenever the persistence invariant cannot be
 * guaranteed. `tokenClearedListeners` are never fired here.
 */
export function migrateLocalBridgeTokenStorage(persistToken: boolean): boolean {
	const session = getStorageSafe("session");
	const local = getStorageSafe("local");
	const sessionEntry = readTokenEntryFromStorage(session.storage);
	const localEntry = readTokenEntryFromStorage(local.storage);
	if (!sessionEntry && !localEntry) return false;

	const dest = persistToken ? local : session;
	const other = persistToken ? session : local;
	if (dest.error || !dest.storage) return false;

	const destEntry = persistToken ? localEntry : sessionEntry;
	const canonical = sessionEntry ?? localEntry;
	if (!canonical) return false;

	const prevDestEntry = destEntry;
	const needsDestWrite =
		!destEntry ||
		destEntry.token !== canonical.token ||
		destEntry.targetKey !== canonical.targetKey;

	let wroteDest = false;
	const rollbackDestIfWritten = () => {
		if (!wroteDest || !dest.storage) return;
		try {
			if (prevDestEntry) {
				dest.storage.setItem(LOCAL_BRIDGE_TOKEN_KEY, prevDestEntry.token);
				if (prevDestEntry.targetKey) {
					dest.storage.setItem(
						LOCAL_BRIDGE_TOKEN_TARGET_KEY,
						prevDestEntry.targetKey,
					);
				} else {
					dest.storage.removeItem(LOCAL_BRIDGE_TOKEN_TARGET_KEY);
				}
			} else {
				dest.storage.removeItem(LOCAL_BRIDGE_TOKEN_KEY);
				dest.storage.removeItem(LOCAL_BRIDGE_TOKEN_TARGET_KEY);
			}
		} catch {
			// ignore rollback error
		}
	};

	if (needsDestWrite) {
		try {
			dest.storage.setItem(LOCAL_BRIDGE_TOKEN_KEY, canonical.token);
			if (canonical.targetKey) {
				dest.storage.setItem(
					LOCAL_BRIDGE_TOKEN_TARGET_KEY,
					canonical.targetKey,
				);
			} else {
				dest.storage.removeItem(LOCAL_BRIDGE_TOKEN_TARGET_KEY);
			}
			const verifiedToken =
				dest.storage.getItem(LOCAL_BRIDGE_TOKEN_KEY)?.trim() ?? "";
			const verifiedTarget =
				dest.storage.getItem(LOCAL_BRIDGE_TOKEN_TARGET_KEY)?.trim() ?? "";
			if (
				verifiedToken !== canonical.token ||
				(canonical.targetKey !== null
					? verifiedTarget !== canonical.targetKey
					: verifiedTarget.length > 0)
			) {
				wroteDest = true;
				rollbackDestIfWritten();
				return false;
			}
			wroteDest = true;
		} catch {
			wroteDest = true;
			rollbackDestIfWritten();
			return false;
		}
	}

	if (other.error) {
		rollbackDestIfWritten();
		return false;
	}
	if (other.storage) {
		try {
			other.storage.removeItem(LOCAL_BRIDGE_TOKEN_KEY);
			other.storage.removeItem(LOCAL_BRIDGE_TOKEN_TARGET_KEY);
			const leftoverTok = other.storage.getItem(LOCAL_BRIDGE_TOKEN_KEY);
			const leftoverTarget = other.storage.getItem(
				LOCAL_BRIDGE_TOKEN_TARGET_KEY,
			);
			if (
				(leftoverTok !== null && leftoverTok.trim().length > 0) ||
				(leftoverTarget !== null && leftoverTarget.trim().length > 0)
			) {
				rollbackDestIfWritten();
				return false;
			}
		} catch {
			rollbackDestIfWritten();
			return false;
		}
	}
	return true;
}

export function getLocalBridgeTokenTargetKey(): string | null {
	return readStoredLocalBridgeTokenEntry()?.targetKey ?? null;
}

export function getLocalBridgeTokenStorageKind(
	expectedTargetKey?: string,
): "local" | "session" | null {
	const entry = readStoredLocalBridgeTokenEntry();
	if (!entry) return null;
	if (getMobileBridgeTransportPolicy().requireRemoteRelay) {
		const effectiveTargetKey = expectedTargetKey ?? entry.targetKey;
		if (!isRemoteWssRelayTargetKey(effectiveTargetKey)) {
			return null;
		}
	}
	if (
		expectedTargetKey !== undefined &&
		entry.targetKey !== null &&
		entry.targetKey !== expectedTargetKey
	) {
		return null;
	}
	return entry.storage;
}

export function isRemoteWssRelayUrl(rawUrl: string | undefined): boolean {
	if (typeof rawUrl !== "string") return false;
	const trimmed = rawUrl.trim();
	if (!trimmed) return false;
	try {
		const parsed = new URL(trimmed);
		if (parsed.protocol !== "wss:") return false;
		if (parsed.username || parsed.password) return false;
		const normalized = parsed.hostname
			.toLowerCase()
			.replace(/^\[|\]$/g, "")
			.replace(/\.+$/, "");
		if (!normalized) return false;
		if (
			normalized === "localhost" ||
			normalized.endsWith(".localhost") ||
			normalized === "::1" ||
			normalized === "0.0.0.0" ||
			normalized === "::" ||
			normalized.startsWith("0.") ||
			normalized.startsWith("127.") ||
			normalized.startsWith("::ffff:127.") ||
			normalized.startsWith("::ffff:7f") ||
			normalized.startsWith("::ffff:0.") ||
			normalized.startsWith("::ffff:0:") ||
			/^::ffff:(?:0|[0-9a-f]{1,2}):[0-9a-f]{1,4}$/.test(normalized)
		) {
			return false;
		}
		return true;
	} catch {
		return false;
	}
}

export function isRemoteWssRelayTargetKey(
	targetKey: string | null | undefined,
): boolean {
	if (typeof targetKey !== "string" || !targetKey.startsWith("relay|")) {
		return false;
	}
	const parts = targetKey.split("|");
	if (parts.length !== 3) return false;
	const relayUrl = parts[1]?.trim() ?? "";
	const bridgeId = parts[2]?.trim() ?? "";
	if (!relayUrl || !bridgeId) return false;
	return isRemoteWssRelayUrl(relayUrl);
}

/**
 * Bearer token storage: localStorage by default, sessionStorage only on
 * explicit opt-out (`persistToken: false`).
 * When `expectedTargetKey` is passed and a stored target key exists and differs,
 * returns `null` so a credential for Bridge A is never reused against Bridge B.
 */
export function getLocalBridgeToken(expectedTargetKey?: string): string | null {
	const entry = readStoredLocalBridgeTokenEntry();
	if (!entry) return null;
	if (getMobileBridgeTransportPolicy().requireRemoteRelay) {
		const effectiveTargetKey = expectedTargetKey ?? entry.targetKey;
		if (!isRemoteWssRelayTargetKey(effectiveTargetKey)) {
			return null;
		}
	}
	if (
		expectedTargetKey !== undefined &&
		entry.targetKey !== null &&
		entry.targetKey !== expectedTargetKey
	) {
		return null;
	}
	return entry.token;
}

function tryReadRawStorageKey(
	storage: Storage | null,
	key: string,
): { ok: true; value: string | null } | { ok: false } {
	if (!storage) return { ok: true, value: null };
	try {
		return { ok: true, value: storage.getItem(key) };
	} catch {
		return { ok: false };
	}
}

function restoreRawStorageKey(
	storage: Storage | null,
	key: string,
	prevValue: string | null,
): void {
	if (!storage) return;
	try {
		const current = storage.getItem(key);
		if (current === prevValue) return;
		if (prevValue !== null) {
			storage.setItem(key, prevValue);
		} else {
			storage.removeItem(key);
		}
	} catch {
		// best-effort rollback
	}
}

function commitLocalBridgeStorageTransaction(opts: {
	token: string;
	persistToken: boolean;
	targetKey?: string;
	config?: LocalBridgeConfig;
}): boolean {
	const trimmedToken = opts.token.trim();
	const session = getStorageSafe("session");
	const local = getStorageSafe("local");
	const dest = opts.persistToken ? local : session;
	const other = opts.persistToken ? session : local;

	if (!trimmedToken || dest.error || !dest.storage || other.error) {
		return false;
	}
	if (opts.config && (local.error || !local.storage)) {
		return false;
	}

	const prevSessionTokenRead = tryReadRawStorageKey(
		session.storage,
		LOCAL_BRIDGE_TOKEN_KEY,
	);
	const prevSessionTargetRead = tryReadRawStorageKey(
		session.storage,
		LOCAL_BRIDGE_TOKEN_TARGET_KEY,
	);
	const prevLocalTokenRead = tryReadRawStorageKey(
		local.storage,
		LOCAL_BRIDGE_TOKEN_KEY,
	);
	const prevLocalTargetRead = tryReadRawStorageKey(
		local.storage,
		LOCAL_BRIDGE_TOKEN_TARGET_KEY,
	);
	const prevRawConfigRead = opts.config
		? tryReadRawStorageKey(local.storage, LOCAL_BRIDGE_CONFIG_KEY)
		: ({ ok: true, value: null } as const);

	if (
		!prevSessionTokenRead.ok ||
		!prevSessionTargetRead.ok ||
		!prevLocalTokenRead.ok ||
		!prevLocalTargetRead.ok ||
		!prevRawConfigRead.ok
	) {
		return false;
	}

	const prevSessionToken = prevSessionTokenRead.value;
	const prevSessionTarget = prevSessionTargetRead.value;
	const prevLocalToken = prevLocalTokenRead.value;
	const prevLocalTarget = prevLocalTargetRead.value;
	const prevRawConfig = prevRawConfigRead.value;
	const hadPreviousToken =
		(prevSessionToken !== null && prevSessionToken.trim().length > 0) ||
		(prevLocalToken !== null && prevLocalToken.trim().length > 0);

	const prevDestToken = opts.persistToken ? prevLocalToken : prevSessionToken;
	const prevDestTarget = opts.persistToken
		? prevLocalTarget
		: prevSessionTarget;

	let wroteDestToken = false;
	let wroteDestTarget = false;
	let wroteConfig = false;
	let scrubbedOther = false;

	const rollback = (): boolean => {
		// Phase 1: Reclaim ALL changed keys first so quota-tight storages have space
		// before restoring any previous values.
		if (wroteConfig && local.storage) {
			try {
				local.storage.removeItem(LOCAL_BRIDGE_CONFIG_KEY);
			} catch {
				// best-effort space reclaim
			}
		}
		if (wroteDestToken || wroteDestTarget) {
			try {
				dest.storage!.removeItem(LOCAL_BRIDGE_TOKEN_KEY);
			} catch {
				// best-effort space reclaim
			}
			try {
				dest.storage!.removeItem(LOCAL_BRIDGE_TOKEN_TARGET_KEY);
			} catch {
				// best-effort space reclaim
			}
		}

		// Phase 2: Restore ALL previous values and verify every key.
		if (wroteConfig && local.storage) {
			if (prevRawConfig !== null) {
				try {
					local.storage.setItem(LOCAL_BRIDGE_CONFIG_KEY, prevRawConfig);
				} catch {
					restoreRawStorageKey(
						local.storage,
						LOCAL_BRIDGE_CONFIG_KEY,
						prevRawConfig,
					);
				}
			}
			const restoredCfg = tryReadRawStorageKey(
				local.storage,
				LOCAL_BRIDGE_CONFIG_KEY,
			);
			if (!restoredCfg.ok || restoredCfg.value !== prevRawConfig) {
				restoreRawStorageKey(
					local.storage,
					LOCAL_BRIDGE_CONFIG_KEY,
					prevRawConfig,
				);
			}
		}
		if (wroteDestToken || wroteDestTarget) {
			if (prevDestToken !== null) {
				try {
					dest.storage!.setItem(LOCAL_BRIDGE_TOKEN_KEY, prevDestToken);
				} catch {
					restoreRawStorageKey(
						dest.storage,
						LOCAL_BRIDGE_TOKEN_KEY,
						prevDestToken,
					);
				}
			}
			if (prevDestTarget !== null) {
				try {
					dest.storage!.setItem(
						LOCAL_BRIDGE_TOKEN_TARGET_KEY,
						prevDestTarget,
					);
				} catch {
					restoreRawStorageKey(
						dest.storage,
						LOCAL_BRIDGE_TOKEN_TARGET_KEY,
						prevDestTarget,
					);
				}
			}
			const restoredTok = tryReadRawStorageKey(
				dest.storage,
				LOCAL_BRIDGE_TOKEN_KEY,
			);
			const restoredTgt = tryReadRawStorageKey(
				dest.storage,
				LOCAL_BRIDGE_TOKEN_TARGET_KEY,
			);
			if (
				!restoredTok.ok ||
				!restoredTgt.ok ||
				restoredTok.value !== prevDestToken ||
				restoredTgt.value !== prevDestTarget
			) {
				scrubTokenKeysFromStorage(dest.storage);
			}
		}
		if (scrubbedOther && other.storage) {
			const prevOtherToken = opts.persistToken
				? prevSessionToken
				: prevLocalToken;
			const prevOtherTarget = opts.persistToken
				? prevSessionTarget
				: prevLocalTarget;
			restoreRawStorageKey(
				other.storage,
				LOCAL_BRIDGE_TOKEN_KEY,
				prevOtherToken,
			);
			restoreRawStorageKey(
				other.storage,
				LOCAL_BRIDGE_TOKEN_TARGET_KEY,
				prevOtherTarget,
			);
			const restoredOtherTok = tryReadRawStorageKey(
				other.storage,
				LOCAL_BRIDGE_TOKEN_KEY,
			);
			const restoredOtherTgt = tryReadRawStorageKey(
				other.storage,
				LOCAL_BRIDGE_TOKEN_TARGET_KEY,
			);
			if (
				!restoredOtherTok.ok ||
				!restoredOtherTgt.ok ||
				restoredOtherTok.value !== prevOtherToken ||
				restoredOtherTgt.value !== prevOtherTarget
			) {
				scrubTokenKeysFromStorage(other.storage);
			}
		}
		const stillHasToken =
			readTokenEntryFromStorage(session.storage) !== null ||
			readTokenEntryFromStorage(local.storage) !== null;
		if (hadPreviousToken && !stillHasToken) {
			localBridgeTokenGeneration += 1;
			for (const listener of tokenClearedListeners) {
				try {
					listener();
				} catch {
					// ignore listener error
				}
			}
		}
		return false;
	};

	const normalizedTarget = opts.targetKey?.trim() || undefined;
	try {
		dest.storage.setItem(LOCAL_BRIDGE_TOKEN_KEY, opts.token);
		wroteDestToken = true;
		if (normalizedTarget) {
			dest.storage.setItem(LOCAL_BRIDGE_TOKEN_TARGET_KEY, normalizedTarget);
			wroteDestTarget = true;
		} else {
			dest.storage.removeItem(LOCAL_BRIDGE_TOKEN_TARGET_KEY);
			wroteDestTarget = true;
		}
		const verifiedToken =
			dest.storage.getItem(LOCAL_BRIDGE_TOKEN_KEY)?.trim() ?? "";
		const verifiedTarget =
			dest.storage.getItem(LOCAL_BRIDGE_TOKEN_TARGET_KEY)?.trim() ?? "";
		if (
			verifiedToken !== trimmedToken ||
			(normalizedTarget !== undefined
				? verifiedTarget !== normalizedTarget
				: verifiedTarget.length > 0)
		) {
			return rollback();
		}
	} catch {
		return rollback();
	}

	if (opts.config && local.storage) {
		try {
			const sanitized = sanitizeLocalBridgeConfig(opts.config);
			const serialized = JSON.stringify(sanitized);
			local.storage.setItem(LOCAL_BRIDGE_CONFIG_KEY, serialized);
			wroteConfig = true;
			if (local.storage.getItem(LOCAL_BRIDGE_CONFIG_KEY) !== serialized) {
				return rollback();
			}
		} catch {
			return rollback();
		}
	}

	if (other.storage) {
		try {
			scrubbedOther = true;
			scrubTokenKeysFromStorage(other.storage);
			const leftoverTok = other.storage.getItem(LOCAL_BRIDGE_TOKEN_KEY);
			const leftoverTarget = other.storage.getItem(
				LOCAL_BRIDGE_TOKEN_TARGET_KEY,
			);
			if (
				(leftoverTok !== null && leftoverTok.trim().length > 0) ||
				(leftoverTarget !== null && leftoverTarget.trim().length > 0)
			) {
				return rollback();
			}
		} catch {
			return rollback();
		}
	}

	localBridgeTokenGeneration += 1;
	for (const listener of tokenSetListeners) {
		try {
			listener();
		} catch {
			// ignore listener error
		}
	}
	return true;
}

export function setLocalBridgeToken(
	token: string,
	persistToken = true,
	targetKey?: string,
): boolean {
	return commitLocalBridgeStorageTransaction({
		token,
		persistToken,
		targetKey,
	});
}

export function commitPairedLocalBridgeSession(opts: {
	token: string;
	persistToken: boolean;
	targetKey: string;
	config?: LocalBridgeConfig;
}): boolean {
	return commitLocalBridgeStorageTransaction(opts);
}

export function setLocalBridgePersistTokenPreference(nextPersist: boolean): {
	ok: boolean;
	migrated: boolean;
	configSaved: boolean;
	sessionInvalidated: boolean;
} {
	const latestCfg = loadLocalBridgeConfig();
	const currentTargetKey = getLocalBridgeTargetKey(latestCfg);
	const existingToken = getLocalBridgeToken(currentTargetKey);
	const prevStorageKind = getLocalBridgeTokenStorageKind(currentTargetKey);
	if (!nextPersist) {
		if (existingToken !== null) {
			const migrated = migrateLocalBridgeTokenStorage(false);
			if (!migrated) {
				clearLocalBridgeToken();
				const configSaved = saveLocalBridgeConfig({
					...latestCfg,
					persistToken: false,
				});
				return {
					ok: false,
					migrated: false,
					configSaved,
					sessionInvalidated: true,
				};
			}
			const configSaved = saveLocalBridgeConfig({
				...latestCfg,
				persistToken: false,
			});
			if (configSaved) {
				return {
					ok: true,
					migrated: true,
					configSaved: true,
					sessionInvalidated: false,
				};
			}
			if (prevStorageKind === "local") {
				const restored = migrateLocalBridgeTokenStorage(true);
				if (restored) {
					return {
						ok: false,
						migrated: false,
						configSaved: false,
						sessionInvalidated: false,
					};
				}
				clearLocalBridgeToken();
				return {
					ok: false,
					migrated: false,
					configSaved: false,
					sessionInvalidated: true,
				};
			}
			return {
				ok: false,
				migrated: false,
				configSaved: false,
				sessionInvalidated: false,
			};
		}
		const configSaved = saveLocalBridgeConfig({
			...latestCfg,
			persistToken: false,
		});
		return {
			ok: configSaved,
			migrated: false,
			configSaved,
			sessionInvalidated: false,
		};
	}

	if (existingToken !== null) {
		const committed = commitPairedLocalBridgeSession({
			token: existingToken,
			persistToken: true,
			targetKey: currentTargetKey,
			config: { ...latestCfg, persistToken: true },
		});
		return {
			ok: committed,
			migrated: committed,
			configSaved: committed,
			sessionInvalidated: false,
		};
	}
	const configSaved = saveLocalBridgeConfig({
		...latestCfg,
		persistToken: true,
	});
	return {
		ok: configSaved,
		migrated: false,
		configSaved,
		sessionInvalidated: false,
	};
}

let cachedRelayTransport: WssRelayTransport | null = null;
let cachedRelayKey: string | null = null;

export function getCachedRelayTransportBearerToken(): string | null {
	return cachedRelayTransport?.getBearerToken() ?? null;
}

export function resetLocalBridgeRelayTransport(): void {
	if (cachedRelayTransport) {
		try {
			cachedRelayTransport.close();
		} catch {
			// ignore close error
		}
		cachedRelayTransport = null;
		cachedRelayKey = null;
	}
}

export function isRelayModeConfig(
	cfg: Pick<LocalBridgeConfig, "transportMode" | "relayUrl" | "bridgeId">,
): cfg is { transportMode: "relay"; relayUrl: string; bridgeId: string } {
	return (
		cfg.transportMode === "relay" &&
		typeof cfg.relayUrl === "string" &&
		cfg.relayUrl.trim().length > 0 &&
		typeof cfg.bridgeId === "string" &&
		cfg.bridgeId.trim().length > 0
	);
}

function buildRelayTransportKey(
	relayUrl: string,
	bridgeId: string,
	hasCustomFactory: boolean,
): string {
	return `${relayUrl.trim()}|${bridgeId.trim()}|${hasCustomFactory ? "custom" : "default"}`;
}

function adoptCachedRelayTransport(
	key: string,
	transport: WssRelayTransport,
): void {
	const prev = cachedRelayTransport;
	cachedRelayTransport = transport;
	cachedRelayKey = key;
	if (prev && prev !== transport) {
		try {
			void Promise.resolve(prev.close()).catch(() => {});
		} catch {
			// ignore close error
		}
	}
}

function createIsolatedRelayTransport(
	relayUrl: string,
	bridgeId: string,
	opts?: {
		token?: string | null;
		autoReconnect?: boolean;
		webSocketFactory?: (url: string) => WebSocket;
	},
): WssRelayTransport {
	const trimmedUrl = relayUrl.trim();
	if (
		getMobileBridgeTransportPolicy().requireRemoteRelay &&
		!isRemoteWssRelayUrl(trimmedUrl)
	) {
		throw new MobileLoopbackBlockedError(trimmedUrl);
	}
	return new WssRelayTransport({
		relayUrl: trimmedUrl,
		bridgeId: bridgeId.trim(),
		bearerToken: opts?.token ?? undefined,
		autoReconnect: opts?.autoReconnect ?? false,
		webSocketFactory: opts?.webSocketFactory,
	});
}

async function getConnectedRelayTransport(
	relayUrl: string,
	bridgeId: string,
	opts?: {
		token?: string | null;
		webSocketFactory?: (url: string) => WebSocket;
	},
): Promise<WssRelayTransport> {
	const trimmedUrl = relayUrl.trim();
	if (
		getMobileBridgeTransportPolicy().requireRemoteRelay &&
		!isRemoteWssRelayUrl(trimmedUrl)
	) {
		throw new MobileLoopbackBlockedError(trimmedUrl);
	}
	const trimmedId = bridgeId.trim();
	const key = buildRelayTransportKey(
		trimmedUrl,
		trimmedId,
		Boolean(opts?.webSocketFactory),
	);
	if (
		!cachedRelayTransport ||
		cachedRelayKey !== key ||
		cachedRelayTransport.getState() === "closed"
	) {
		resetLocalBridgeRelayTransport();
		cachedRelayTransport = new WssRelayTransport({
			relayUrl: trimmedUrl,
			bridgeId: trimmedId,
			bearerToken: opts?.token ?? undefined,
			autoReconnect: !opts?.webSocketFactory,
			webSocketFactory: opts?.webSocketFactory,
		});
		cachedRelayKey = key;
	}
	if (opts?.token) {
		cachedRelayTransport.setBearerToken(opts.token);
	}
	await cachedRelayTransport.connect();
	return cachedRelayTransport;
}

function relayResponseToFetchResponse(rpcRes: WssRpcResponse): Response {
	const headers = new Headers(rpcRes.headers);
	const body =
		rpcRes.bodyBytes.byteLength > 0
			? new Uint8Array(rpcRes.bodyBytes)
			: rpcRes.bodyJson !== undefined
				? JSON.stringify(rpcRes.bodyJson)
				: null;
	if (body !== null && !headers.has("content-type") && rpcRes.bodyJson !== undefined) {
		headers.set("content-type", "application/json");
	}
	return new Response(body, {
		status: rpcRes.status,
		headers,
	});
}

function createRelayFetchAdapter(
	relayUrl: string,
	bridgeId: string,
	opts?: {
		token?: string | null;
		timeoutMs?: number;
		webSocketFactory?: (url: string) => WebSocket;
		isolatedTransport?: boolean;
	},
): typeof fetch {
	return (async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
		const rawUrl = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
		const parsed = new URL(rawUrl, "http://127.0.0.1");
		const pathWithQuery = `${parsed.pathname}${parsed.search}`;
		const method = (init?.method ?? "GET").toUpperCase();
		const headersObj: Record<string, string> = {};
		const relayTargetKey = getLocalBridgeTargetKey({
			baseUrl: DEFAULT_CONFIG.baseUrl,
			transportMode: "relay",
			relayUrl,
			bridgeId,
		});
		let authToken = opts?.token ?? getLocalBridgeToken(relayTargetKey) ?? undefined;
		if (init?.headers) {
			const h = new Headers(init.headers);
			h.forEach((value, key) => {
				if (key.toLowerCase() === "authorization" && value.startsWith("Bearer ")) {
					authToken = value.slice(7).trim();
				} else {
					headersObj[key] = value;
				}
			});
		}
		let body: Uint8Array | string | Record<string, unknown> | undefined;
		if (typeof init?.body === "string") {
			try {
				body = JSON.parse(init.body) as Record<string, unknown>;
			} catch {
				body = init.body;
			}
		} else if (init?.body instanceof Uint8Array) {
			body = init.body;
		}
		if (opts?.isolatedTransport) {
			const transport = createIsolatedRelayTransport(relayUrl, bridgeId, {
				token: authToken,
				autoReconnect: false,
				webSocketFactory: opts.webSocketFactory,
			});
			const signal = init?.signal ?? undefined;
			const onAbort = () => {
				try {
					void Promise.resolve(transport.close()).catch(() => {});
				} catch {
					// ignore close error
				}
			};
			if (signal) {
				if (signal.aborted) {
					onAbort();
					throw new DOMException("Aborted", "AbortError");
				}
				signal.addEventListener("abort", onAbort, { once: true });
			}
			try {
				await transport.connect();
				if (signal?.aborted) {
					throw new DOMException("Aborted", "AbortError");
				}
				const rpcRes = await transport.request(
					{
						method,
						path: pathWithQuery,
						headers: headersObj,
						body,
						token: authToken,
					},
					{ signal, timeoutMs: opts.timeoutMs ?? 95_000 },
				);
				return relayResponseToFetchResponse(rpcRes);
			} finally {
				signal?.removeEventListener("abort", onAbort);
				try {
					await Promise.resolve(transport.close()).catch(() => {});
				} catch {
					// ignore close error
				}
			}
		}
		const transport = await getConnectedRelayTransport(relayUrl, bridgeId, {
			token: authToken,
			webSocketFactory: opts?.webSocketFactory,
		});
		const rpcRes = await transport.request(
			{
				method,
				path: pathWithQuery,
				headers: headersObj,
				body,
				token: authToken,
			},
			{ signal: init?.signal ?? undefined, timeoutMs: opts?.timeoutMs ?? 95_000 },
		);
		return relayResponseToFetchResponse(rpcRes);
	}) as typeof fetch;
}

export const MOBILE_LOOPBACK_BLOCKED_CODE = "mobile_loopback_blocked" as const;

export const MOBILE_LOOPBACK_BLOCKED_GUIDANCE =
	"Direct loopback bridge HTTP (127.0.0.1/localhost/::1) is blocked on Capacitor mobile runtimes. Connect via remote Master Bridge WSS relay pairing instead.";

export class MobileLoopbackBlockedError extends Error {
	readonly code = MOBILE_LOOPBACK_BLOCKED_CODE;
	readonly targetUrl: string;
	readonly guidance: string;

	constructor(targetUrl: string, guidance = MOBILE_LOOPBACK_BLOCKED_GUIDANCE) {
		super(`${MOBILE_LOOPBACK_BLOCKED_CODE}: ${guidance} (target: ${targetUrl})`);
		this.name = "MobileLoopbackBlockedError";
		this.targetUrl = targetUrl;
		this.guidance = guidance;
	}
}

export function assertMobileBridgeHttpAllowed(
	targetUrl: string,
	opts?: { mobilePolicy?: MobileBridgeTransportPolicy },
): void {
	const policy = opts?.mobilePolicy ?? getMobileBridgeTransportPolicy();
	if (
		policy.requireRemoteRelay ||
		(!policy.allowLocalLoopbackSidecar && isLoopbackTargetUrl(targetUrl))
	) {
		throw new MobileLoopbackBlockedError(targetUrl);
	}
}

export function resolveBridgeFetch(
	fetchImpl: typeof fetch,
	opts?: {
		config?: LocalBridgeConfig;
		token?: string | null;
		timeoutMs?: number;
		webSocketFactory?: (url: string) => WebSocket;
		mobilePolicy?: MobileBridgeTransportPolicy;
		isolatedTransport?: boolean;
	},
): typeof fetch {
	const cfg = opts?.config ?? loadLocalBridgeConfig();
	const policy = opts?.mobilePolicy ?? getMobileBridgeTransportPolicy();
	if (isRelayModeConfig(cfg)) {
		if (policy.requireRemoteRelay && !isRemoteWssRelayUrl(cfg.relayUrl)) {
			throw new MobileLoopbackBlockedError(cfg.relayUrl);
		}
		return createRelayFetchAdapter(cfg.relayUrl, cfg.bridgeId, {
			token: opts?.token,
			timeoutMs: opts?.timeoutMs,
			webSocketFactory: opts?.webSocketFactory,
			isolatedTransport: opts?.isolatedTransport,
		});
	}
	if (cfg.transportMode === "relay") {
		return (async (input: RequestInfo | URL): Promise<Response> => {
			const rawUrl =
				typeof input === "string"
					? input
					: input instanceof URL
						? input.toString()
						: input.url;
			if (policy.requireRemoteRelay) {
				throw new MobileLoopbackBlockedError(rawUrl);
			}
			throw new Error("Relay URL and bridge ID are required");
		}) as typeof fetch;
	}
	if (policy.requireRemoteRelay) {
		return (async (input: RequestInfo | URL): Promise<Response> => {
			const rawUrl =
				typeof input === "string"
					? input
					: input instanceof URL
						? input.toString()
						: input.url;
			throw new MobileLoopbackBlockedError(rawUrl);
		}) as typeof fetch;
	}
	if (!policy.allowLocalLoopbackSidecar) {
		return (async (
			input: RequestInfo | URL,
			init?: RequestInit,
		): Promise<Response> => {
			const rawUrl =
				typeof input === "string"
					? input
					: input instanceof URL
						? input.toString()
						: input.url;
			if (isLoopbackTargetUrl(rawUrl)) {
				throw new MobileLoopbackBlockedError(rawUrl);
			}
			return fetchImpl(input, init);
		}) as typeof fetch;
	}
	return fetchImpl;
}

export interface LocalBridgeLiveHealthSnapshot {
	targetKey: string;
	health: LocalBridgeHealth;
	checkedAt: number;
}

let lastLocalBridgeHealth: LocalBridgeLiveHealthSnapshot | null = null;
const localBridgeHealthListeners = new Set<
	(snapshot: LocalBridgeLiveHealthSnapshot | null) => void
>();

export function getLocalBridgeTargetKey(cfg: {
	baseUrl: string;
	transportMode?: "http" | "relay";
	relayUrl?: string;
	bridgeId?: string;
	embeddedSidecar?: boolean;
}): string {
	if (isRelayModeConfig(cfg)) {
		return `relay|${cfg.relayUrl.trim()}|${cfg.bridgeId.trim()}`;
	}
	return `http|${normalizeBaseUrl(cfg.baseUrl)}`;
}

export function getLastLocalBridgeHealth(
	targetKey?: string,
): LocalBridgeHealth | null {
	if (!lastLocalBridgeHealth) return null;
	if (targetKey !== undefined && lastLocalBridgeHealth.targetKey !== targetKey) {
		return null;
	}
	return lastLocalBridgeHealth.health;
}

export function setLastLocalBridgeHealth(
	health: LocalBridgeHealth | null,
	targetKey?: string,
): void {
	if (health === null) {
		lastLocalBridgeHealth = null;
	} else {
		const effectiveKey =
			targetKey ?? getLocalBridgeTargetKey(loadLocalBridgeConfig());
		lastLocalBridgeHealth = {
			targetKey: effectiveKey,
			health,
			checkedAt: Date.now(),
		};
	}
	for (const listener of localBridgeHealthListeners) {
		try {
			listener(lastLocalBridgeHealth);
		} catch {
			// ignore listener errors
		}
	}
}

export function subscribeLocalBridgeHealth(
	listener: (snapshot: LocalBridgeLiveHealthSnapshot | null) => void,
): () => void {
	localBridgeHealthListeners.add(listener);
	return () => {
		localBridgeHealthListeners.delete(listener);
	};
}

function scrubTokenKeysFromStorage(storage: Storage | null): void {
	if (!storage) return;
	for (const key of [LOCAL_BRIDGE_TOKEN_KEY, LOCAL_BRIDGE_TOKEN_TARGET_KEY]) {
		let removeFailed = false;
		try {
			storage.removeItem(key);
		} catch {
			removeFailed = true;
		}
		let remaining: string | null = null;
		if (!removeFailed) {
			try {
				remaining = storage.getItem(key);
			} catch {
				remaining = null;
			}
		}
		if (removeFailed || (remaining !== null && remaining.length > 0)) {
			try {
				storage.setItem(key, "");
			} catch {
				// ignore fallback scrub failure
			}
		}
	}
}

export function clearLocalBridgeToken(): void {
	localBridgeTokenGeneration += 1;
	resetLocalBridgeRelayTransport();
	setLastLocalBridgeHealth(null);
	scrubTokenKeysFromStorage(getStorageSafe("session").storage);
	scrubTokenKeysFromStorage(getStorageSafe("local").storage);
	for (const listener of tokenClearedListeners) {
		try {
			listener();
		} catch {
			// ignore listener errors
		}
	}
}

export function clearLocalBridgeTokenIfCurrent(expected: {
	targetKey?: string;
	generation?: number;
	token?: string | null;
}): boolean {
	if (
		expected.generation !== undefined &&
		localBridgeTokenGeneration !== expected.generation
	) {
		return false;
	}
	const entry = readStoredLocalBridgeTokenEntry();
	if (
		expected.token !== undefined &&
		(entry?.token ?? null) !== expected.token
	) {
		return false;
	}
	if (expected.targetKey !== undefined) {
		if (
			getLocalBridgeTargetKey(loadLocalBridgeConfig()) !== expected.targetKey
		) {
			return false;
		}
		if (entry?.targetKey && entry.targetKey !== expected.targetKey) {
			return false;
		}
	}
	clearLocalBridgeToken();
	return true;
}

export function isLoopbackTargetUrl(targetUrl: string): boolean {
	try {
		const parsed = new URL(targetUrl);
		const host = parsed.hostname
			.toLowerCase()
			.replace(/^\[|\]$/g, "")
			.replace(/\.+$/, "");
		return (
			host === "localhost" ||
			host.endsWith(".localhost") ||
			host === "::1" ||
			host.startsWith("127.") ||
			host.startsWith("::ffff:127.") ||
			host.startsWith("::ffff:7f")
		);
	} catch {
		return false;
	}
}

export function isWebLocalNetworkAccessError(
	err: unknown,
	targetUrl: string,
): boolean {
	if (err instanceof MobileLoopbackBlockedError) return false;
	const isBrowserWeb =
		isWebMode() ||
		(typeof window !== "undefined" &&
			window.location?.protocol === "https:" &&
			!("__TAURI_INTERNALS__" in window));
	if (!isBrowserWeb) return false;
	if (!isLoopbackTargetUrl(targetUrl)) return false;
	if (err instanceof TypeError) return true;
	const msg = err instanceof Error ? err.message : String(err);
	return /failed to fetch|load failed|networkerror|network request failed/i.test(
		msg,
	);
}

export function formatLocalBridgeFetchError(
	err: unknown,
	targetUrl: string,
): string {
	if (err instanceof MobileLoopbackBlockedError) {
		return t("localBridge.mobileRemoteWssRequired");
	}
	if (isWebLocalNetworkAccessError(err, targetUrl)) {
		return t("localBridge.lnaErrorGuidance");
	}
	return err instanceof Error ? err.message : String(err);
}

export async function probeLocalBridge(
	baseUrl: string,
	fetchImpl: typeof fetch = fetch,
	options?: {
		transportMode?: "http" | "relay";
		relayUrl?: string;
		bridgeId?: string;
		webSocketFactory?: (url: string) => WebSocket;
		signal?: AbortSignal;
		timeoutMs?: number;
		isolated?: boolean;
	},
): Promise<LocalBridgeHealth> {
	const root = normalizeBaseUrl(baseUrl);
	const cfg = loadLocalBridgeConfig();
	const hasExplicitTarget =
		options !== undefined &&
		("transportMode" in options ||
			"relayUrl" in options ||
			"bridgeId" in options);
	const effectiveTransportMode = options?.transportMode ?? cfg.transportMode;
	const effectiveRelayUrl =
		hasExplicitTarget &&
		("relayUrl" in options! || effectiveTransportMode === "relay")
			? options?.relayUrl
			: cfg.relayUrl;
	const effectiveBridgeId =
		hasExplicitTarget &&
		("bridgeId" in options! || effectiveTransportMode === "relay")
			? options?.bridgeId
			: cfg.bridgeId;
	const effectiveCfg: LocalBridgeConfig = {
		...cfg,
		baseUrl: root,
		transportMode: effectiveTransportMode,
		relayUrl: effectiveRelayUrl,
		bridgeId: effectiveBridgeId,
	};
	const requireRemoteRelay = getMobileBridgeTransportPolicy().requireRemoteRelay;
	if (
		requireRemoteRelay &&
		(!isRelayModeConfig(effectiveCfg) ||
			!isRemoteWssRelayUrl(effectiveCfg.relayUrl))
	) {
		return {
			ok: false,
			error:
				!isRelayModeConfig(effectiveCfg) && isLoopbackTargetUrl(root)
					? new MobileLoopbackBlockedError(root).message
					: "Remote wss:// relay URL and bridge ID are required on mobile",
		};
	}
	if (
		effectiveCfg.transportMode === "relay" &&
		!isRelayModeConfig(effectiveCfg)
	) {
		return {
			ok: false,
			error: "Relay URL and bridge ID are required",
		};
	}
	const targetKey = getLocalBridgeTargetKey(effectiveCfg);
	const activeTokenTargetKey = getLocalBridgeTokenTargetKey();
	const useIsolated =
		Boolean(options?.isolated) ||
		(activeTokenTargetKey !== null && activeTokenTargetKey !== targetKey);
	let timeoutController: AbortController | null = null;
	let timer: ReturnType<typeof setTimeout> | null = null;
	let signal = options?.signal;
	if (!signal && typeof options?.timeoutMs === "number" && options.timeoutMs > 0) {
		timeoutController = new AbortController();
		signal = timeoutController.signal;
		const timeoutMs = options.timeoutMs;
		timer = setTimeout(() => timeoutController?.abort(), timeoutMs);
	}
	try {
		const effectiveFetch = resolveBridgeFetch(fetchImpl, {
			config: effectiveCfg,
			webSocketFactory: options?.webSocketFactory,
			isolatedTransport: useIsolated,
		});
		const res = await effectiveFetch(`${root}/health`, { method: "GET", signal });
		if (!res.ok) {
			const failed: LocalBridgeHealth = { ok: false, error: `HTTP ${res.status}` };
			if (!useIsolated) {
				setLastLocalBridgeHealth(failed, targetKey);
			}
			return failed;
		}
		const data = (await res.json()) as LocalBridgeHealth;
		const result: LocalBridgeHealth = { ...data, ok: Boolean(data?.ok) };
		if (!useIsolated) {
			setLastLocalBridgeHealth(result, targetKey);
		}
		return result;
	} catch (err) {
		const failed: LocalBridgeHealth = {
			ok: false,
			error: formatLocalBridgeFetchError(err, root),
		};
		if (!useIsolated) {
			setLastLocalBridgeHealth(failed, targetKey);
		}
		return failed;
	} finally {
		if (timer !== null) clearTimeout(timer);
	}
}

export async function pairLocalBridge(
	baseUrl: string,
	code: string,
	options?: {
		persistToken?: boolean;
		getPersistToken?: () => boolean;
		fetchImpl?: typeof fetch;
		transportMode?: "http" | "relay";
		relayUrl?: string;
		bridgeId?: string;
		webSocketFactory?: (url: string) => WebSocket;
		signal?: AbortSignal;
		shouldCommit?: () => boolean;
		commitConfig?: LocalBridgeConfig;
	},
): Promise<PairResult> {
	if (options?.signal?.aborted || (options?.shouldCommit && !options.shouldCommit())) {
		return { ok: false, error: "aborted" };
	}
	const root = normalizeBaseUrl(baseUrl);
	const fetchImpl = options?.fetchImpl ?? fetch;
	const cfg = loadLocalBridgeConfig();
	const resolvePersistToken = (): boolean =>
		options?.getPersistToken
			? options.getPersistToken()
			: (options?.persistToken ?? loadLocalBridgeConfig().persistToken);
	const hasExplicitTarget =
		options !== undefined &&
		("transportMode" in options ||
			"relayUrl" in options ||
			"bridgeId" in options);
	const effectiveTransportMode = options?.transportMode ?? cfg.transportMode;
	const effectiveRelayUrl =
		hasExplicitTarget &&
		("relayUrl" in options! || effectiveTransportMode === "relay")
			? options?.relayUrl
			: cfg.relayUrl;
	const effectiveBridgeId =
		hasExplicitTarget &&
		("bridgeId" in options! || effectiveTransportMode === "relay")
			? options?.bridgeId
			: cfg.bridgeId;
	const effectiveCfg: LocalBridgeConfig = {
		...cfg,
		transportMode: effectiveTransportMode,
		relayUrl: effectiveRelayUrl,
		bridgeId: effectiveBridgeId,
	};
	const requireRemoteRelay = getMobileBridgeTransportPolicy().requireRemoteRelay;
	if (
		requireRemoteRelay &&
		(!isRelayModeConfig(effectiveCfg) ||
			!isRemoteWssRelayUrl(effectiveCfg.relayUrl))
	) {
		return {
			ok: false,
			error:
				!isRelayModeConfig(effectiveCfg) && isLoopbackTargetUrl(root)
					? new MobileLoopbackBlockedError(root).message
					: "Remote wss:// relay URL and bridge ID are required on mobile",
		};
	}
	if (
		effectiveCfg.transportMode === "relay" &&
		!isRelayModeConfig(effectiveCfg)
	) {
		return {
			ok: false,
			error: "Relay URL and bridge ID are required",
		};
	}

	if (isRelayModeConfig(effectiveCfg)) {
		const key = buildRelayTransportKey(
			effectiveCfg.relayUrl,
			effectiveCfg.bridgeId,
			Boolean(options?.webSocketFactory),
		);
		let transport: WssRelayTransport | null = null;
		let adopted = false;
		const onAbort = () => {
			if (transport) {
				try {
					void Promise.resolve(transport.close()).catch(() => {});
				} catch {
					// ignore close error
				}
			}
		};
		try {
			transport = createIsolatedRelayTransport(
				effectiveCfg.relayUrl,
				effectiveCfg.bridgeId,
				{
					autoReconnect: !options?.webSocketFactory,
					webSocketFactory: options?.webSocketFactory,
				},
			);
			if (options?.signal) {
				if (options.signal.aborted) {
					return { ok: false, error: "aborted" };
				}
				options.signal.addEventListener("abort", onAbort, { once: true });
			}
			await transport.connect();
			if (options?.signal?.aborted) {
				return { ok: false, error: "aborted" };
			}
			const pairRes = await transport.pair(code.trim(), {
				signal: options?.signal,
				autoSetBearerToken: false,
			});
			if (options?.signal?.aborted) {
				return { ok: false, error: "aborted" };
			}
			if (!pairRes.ok || !pairRes.token) {
				return {
					ok: false,
					error: pairRes.ok ? "empty_token" : pairRes.errorCode,
				};
			}
			const pairedTargetKey = getLocalBridgeTargetKey({
				...effectiveCfg,
				baseUrl: root,
			});
			if (
				options?.signal?.aborted ||
				(options?.shouldCommit && !options.shouldCommit())
			) {
				return { ok: false, error: "aborted" };
			}
			const effectivePersistToken = resolvePersistToken();
			const commitConfig = options?.commitConfig
				? { ...options.commitConfig, persistToken: effectivePersistToken }
				: undefined;
			const stored = commitPairedLocalBridgeSession({
				token: pairRes.token,
				persistToken: effectivePersistToken,
				targetKey: pairedTargetKey,
				config: commitConfig,
			});
			if (!stored) {
				return {
					ok: false,
					error: "Failed to store bridge credential in browser storage",
				};
			}
			setLastLocalBridgeHealth({ ok: true }, pairedTargetKey);
			if (
				cachedRelayTransport !== null &&
				cachedRelayKey === key &&
				cachedRelayTransport.getState() !== "closed"
			) {
				cachedRelayTransport.setBearerToken(pairRes.token);
			} else {
				transport.setBearerToken(pairRes.token);
				adoptCachedRelayTransport(key, transport);
				adopted = true;
			}
			return {
				ok: true,
				expiresAt: pairRes.expiresAt,
			};
		} catch (err) {
			if (
				options?.signal?.aborted ||
				(err instanceof WssRelayTransportError && err.code === "aborted")
			) {
				return { ok: false, error: "aborted" };
			}
			return {
				ok: false,
				error: err instanceof Error ? err.message : String(err),
			};
		} finally {
			options?.signal?.removeEventListener("abort", onAbort);
			if (!adopted && transport) {
				try {
					void Promise.resolve(transport.close()).catch(() => {});
				} catch {
					// ignore close error
				}
			}
		}
	}

	try {
		const effectiveFetch = resolveBridgeFetch(fetchImpl, {
			config: effectiveCfg,
			webSocketFactory: options?.webSocketFactory,
		});
		const res = await effectiveFetch(`${root}/v1/pair/exchange`, {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ code: code.trim() }),
			...(options?.signal ? { signal: options.signal } : {}),
		});
		if (options?.signal?.aborted) {
			return { ok: false, error: "aborted" };
		}
		const data = (await res.json().catch(() => ({}))) as {
			token?: string;
			tokenId?: string;
			expiresAt?: number;
			message?: string;
			error?: string;
		};
		if (options?.signal?.aborted) {
			return { ok: false, error: "aborted" };
		}
		if (!res.ok || typeof data.token !== "string" || !data.token) {
			return {
				ok: false,
				error: data.message ?? data.error ?? `HTTP ${res.status}`,
			};
		}
		const pairedTargetKey = getLocalBridgeTargetKey({
			...effectiveCfg,
			baseUrl: root,
		});
		if (
			options?.signal?.aborted ||
			(options?.shouldCommit && !options.shouldCommit())
		) {
			return { ok: false, error: "aborted" };
		}
		const effectivePersistToken = resolvePersistToken();
		const commitConfig = options?.commitConfig
			? { ...options.commitConfig, persistToken: effectivePersistToken }
			: undefined;
		const stored = commitPairedLocalBridgeSession({
			token: data.token,
			persistToken: effectivePersistToken,
			targetKey: pairedTargetKey,
			config: commitConfig,
		});
		if (!stored) {
			return {
				ok: false,
				error: "Failed to store bridge credential in browser storage",
			};
		}
		resetLocalBridgeRelayTransport();
		setLastLocalBridgeHealth({ ok: true }, pairedTargetKey);
		return {
			ok: true,
			tokenId: data.tokenId,
			expiresAt: data.expiresAt,
		};
	} catch (err) {
		if (
			options?.signal?.aborted ||
			(err instanceof Error && err.name === "AbortError")
		) {
			return { ok: false, error: "aborted" };
		}
		return {
			ok: false,
			error: formatLocalBridgeFetchError(err, root),
		};
	}
}

export interface BindLocalBridgeAccountResult {
	ok: boolean;
	bound?: boolean;
	bridgeId?: string;
	deviceName?: string;
	relayActive?: boolean;
	error?: string;
}

/**
 * Binds an already-paired local bridge to the logged-in Naia account so it
 * persists `account-binding.json` and auto-registers as the account's Master Bridge.
 */
export async function bindLocalBridgeAccount(options: {
	baseUrl?: string;
	transportMode?: "http" | "relay";
	relayUrl?: string;
	bridgeId?: string;
	accountToken: string;
	deviceName?: string;
	platform?: "pc" | "mobile" | "web";
	token?: string;
	fetchImpl?: typeof fetch;
	webSocketFactory?: (url: string) => WebSocket;
	signal?: AbortSignal;
}): Promise<BindLocalBridgeAccountResult> {
	if (options.signal?.aborted) {
		return { ok: false, error: "aborted" };
	}
	const accountToken = options.accountToken.trim();
	if (!accountToken) {
		return { ok: false, error: "missing_account_token" };
	}
	const cfg = loadLocalBridgeConfig();
	const effectiveCfg: LocalBridgeConfig = {
		...cfg,
		...(options.baseUrl ? { baseUrl: options.baseUrl } : {}),
		...(options.transportMode ? { transportMode: options.transportMode } : {}),
		...(options.relayUrl !== undefined ? { relayUrl: options.relayUrl } : {}),
		...(options.bridgeId !== undefined ? { bridgeId: options.bridgeId } : {}),
	};
	const root = normalizeBaseUrl(effectiveCfg.baseUrl);
	const targetKey = getLocalBridgeTargetKey({ ...effectiveCfg, baseUrl: root });
	const activeToken = options.token ?? getLocalBridgeToken(targetKey);
	if (!activeToken) {
		return { ok: false, error: "not_paired" };
	}
	const fetchImpl = options.fetchImpl ?? fetch;
	try {
		const effectiveFetch = resolveBridgeFetch(fetchImpl, {
			token: activeToken,
			config: effectiveCfg,
			webSocketFactory: options.webSocketFactory,
		});
		const res = await effectiveFetch(`${root}/v1/account/bind`, {
			method: "POST",
			headers: {
				"Content-Type": "application/json",
				Authorization: `Bearer ${activeToken}`,
			},
			body: JSON.stringify({
				accountToken,
				...(options.deviceName ? { deviceName: options.deviceName } : {}),
				...(options.platform ? { platform: options.platform } : {}),
			}),
			...(options.signal ? { signal: options.signal } : {}),
		});
		if (options.signal?.aborted) {
			return { ok: false, error: "aborted" };
		}
		const data = (await res.json().catch(() => ({}))) as {
			ok?: boolean;
			bound?: boolean;
			bridgeId?: string;
			deviceName?: string;
			relayActive?: boolean;
			error?: string;
			message?: string;
		};
		if (options.signal?.aborted) {
			return { ok: false, error: "aborted" };
		}
		if (!res.ok || data.ok !== true) {
			return {
				ok: false,
				error: data.error ?? data.message ?? `HTTP ${res.status}`,
			};
		}
		return {
			ok: true,
			bound: data.bound === true,
			bridgeId: data.bridgeId,
			deviceName: data.deviceName,
			relayActive: data.relayActive,
		};
	} catch (err) {
		if (
			options.signal?.aborted ||
			(err instanceof Error && err.name === "AbortError")
		) {
			return { ok: false, error: "aborted" };
		}
		return {
			ok: false,
			error: err instanceof Error ? err.message : String(err),
		};
	}
}

export interface ConnectToAccountBridgeResult extends PairResult {
	config?: LocalBridgeConfig;
}

/**
 * Zero-code same-account 1-click connection to a registered Account Master Bridge
 * over WSS relay. Exchanges the verified Naia account token for a revocable bridge
 * device token, saves relay config + token, and marks the bridge healthy.
 */
export async function connectToAccountBridge(options: {
	relayUrl: string;
	bridgeId: string;
	accountToken: string;
	deviceName?: string;
	platform?: "pc" | "mobile" | "web";
	persistToken?: boolean;
	getPersistToken?: () => boolean;
	signal?: AbortSignal;
	shouldCommit?: () => boolean;
	fetchImpl?: typeof fetch;
	webSocketFactory?: (url: string) => WebSocket;
}): Promise<ConnectToAccountBridgeResult> {
	if (options.signal?.aborted) {
		return { ok: false, error: "aborted" };
	}
	const relayUrl = options.relayUrl.trim();
	const bridgeId = options.bridgeId.trim();
	const accountToken = options.accountToken.trim();
	if (!relayUrl || !bridgeId || !accountToken) {
		return { ok: false, error: "invalid_account_bridge_params" };
	}
	if (
		getMobileBridgeTransportPolicy().requireRemoteRelay &&
		!isRemoteWssRelayUrl(relayUrl)
	) {
		return {
			ok: false,
			error: "Remote wss:// relay URL and bridge ID are required on mobile",
		};
	}
	const key = buildRelayTransportKey(
		relayUrl,
		bridgeId,
		Boolean(options.webSocketFactory),
	);
	let transport: WssRelayTransport | null = null;
	let adopted = false;
	const onAbort = () => {
		if (transport) {
			try {
				void Promise.resolve(transport.close()).catch(() => {});
			} catch {
				// ignore close error
			}
		}
	};
	try {
		transport = createIsolatedRelayTransport(relayUrl, bridgeId, {
			autoReconnect: !options.webSocketFactory,
			webSocketFactory: options.webSocketFactory,
		});
		if (options.signal) {
			if (options.signal.aborted) {
				return { ok: false, error: "aborted" };
			}
			options.signal.addEventListener("abort", onAbort, { once: true });
		}
		await transport.connect();
		if (options.signal?.aborted) {
			return { ok: false, error: "aborted" };
		}
		const pairRes = await transport.pairWithAccountToken({
			accountToken,
			deviceName: options.deviceName,
			platform: options.platform ?? "web",
			signal: options.signal,
			autoSetBearerToken: false,
		});
		if (options.signal?.aborted) {
			return { ok: false, error: "aborted" };
		}
		if (!pairRes.ok || !pairRes.token) {
			return {
				ok: false,
				error: pairRes.ok ? "empty_token" : pairRes.errorCode,
			};
		}
		if (
			options.signal?.aborted ||
			(options.shouldCommit && !options.shouldCommit())
		) {
			return { ok: false, error: "aborted" };
		}
		const latestCfg = loadLocalBridgeConfig();
		const effectivePersistToken = options.getPersistToken
			? options.getPersistToken()
			: (options.persistToken ?? latestCfg.persistToken);
		const nextCfg: LocalBridgeConfig = {
			...latestCfg,
			transportMode: "relay",
			relayUrl,
			bridgeId,
			embeddedSidecar: undefined,
			persistToken: effectivePersistToken,
		};
		const pairedTargetKey = getLocalBridgeTargetKey(nextCfg);
		const stored = commitPairedLocalBridgeSession({
			token: pairRes.token,
			persistToken: effectivePersistToken,
			targetKey: pairedTargetKey,
			config: nextCfg,
		});
		if (!stored) {
			return {
				ok: false,
				error: "Failed to persist bridge session in browser storage",
			};
		}
		if (
			cachedRelayTransport !== null &&
			cachedRelayKey === key &&
			cachedRelayTransport.getState() !== "closed"
		) {
			cachedRelayTransport.setBearerToken(pairRes.token);
		} else {
			transport.setBearerToken(pairRes.token);
			adoptCachedRelayTransport(key, transport);
			adopted = true;
		}
		setLastLocalBridgeHealth({ ok: true }, pairedTargetKey);
		return {
			ok: true,
			expiresAt: pairRes.expiresAt,
			config: nextCfg,
		};
	} catch (err) {
		if (
			options.signal?.aborted ||
			(err instanceof WssRelayTransportError && err.code === "aborted")
		) {
			return { ok: false, error: "aborted" };
		}
		return {
			ok: false,
			error: err instanceof Error ? err.message : String(err),
		};
	} finally {
		options.signal?.removeEventListener("abort", onAbort);
		if (!adopted && transport) {
			try {
				void Promise.resolve(transport.close()).catch(() => {});
			} catch {
				// ignore close error
			}
		}
	}
}

export async function revokeLocalBridge(
	baseUrl: string,
	token?: string,
	fetchImpl: typeof fetch = fetch,
	relayOpts?: {
		transportMode?: "http" | "relay";
		relayUrl?: string;
		bridgeId?: string;
	},
): Promise<boolean> {
	const root = normalizeBaseUrl(baseUrl);
	const savedCfg = loadLocalBridgeConfig();
	const effectiveCfg: LocalBridgeConfig = relayOpts
		? {
				...savedCfg,
				baseUrl: root,
				...(relayOpts.transportMode
					? { transportMode: relayOpts.transportMode }
					: {}),
				...(relayOpts.relayUrl !== undefined
					? { relayUrl: relayOpts.relayUrl }
					: {}),
				...(relayOpts.bridgeId !== undefined
					? { bridgeId: relayOpts.bridgeId }
					: {}),
			}
		: { ...savedCfg, baseUrl: root };
	const requestedTargetKey = getLocalBridgeTargetKey(effectiveCfg);
	const authoritativeTargetKey = getLocalBridgeTargetKey(savedCfg);
	if (requestedTargetKey !== authoritativeTargetKey) {
		return false;
	}
	const startTokenGen = getLocalBridgeTokenGeneration();
	const startStoredToken = readStoredLocalBridgeTokenEntry()?.token ?? null;
	const activeToken = token ?? getLocalBridgeToken(requestedTargetKey);
	try {
		if (activeToken) {
			const effectiveFetch = resolveBridgeFetch(fetchImpl, {
				token: activeToken,
				config: relayOpts ? effectiveCfg : undefined,
			});
			await effectiveFetch(`${root}/v1/pair/revoke`, {
				method: "POST",
				headers: {
					Authorization: `Bearer ${activeToken}`,
				},
			});
		}
	} catch {
		// Always clear local token if still current even if bridge is unreachable
	}
	if (startStoredToken !== null) {
		return clearLocalBridgeTokenIfCurrent({
			targetKey: requestedTargetKey,
			generation: startTokenGen,
			token: startStoredToken,
		});
	}
	return (
		getLocalBridgeTargetKey(loadLocalBridgeConfig()) === requestedTargetKey &&
		getLocalBridgeTokenGeneration() === startTokenGen &&
		readStoredLocalBridgeTokenEntry() === null
	);
}

export interface LocalBridgeModelOption {
	id: string;
	label: string;
}

export async function fetchLocalBridgeAdapters(
	baseUrl?: string,
	options?: {
		token?: string | null;
		fetchImpl?: typeof fetch;
		signal?: AbortSignal;
		webSocketFactory?: (url: string) => WebSocket;
	},
): Promise<{
	ok: boolean;
	adapters: LocalBridgeAdapterInfo[];
	sshTargets?: string[];
	status?: number;
	unauthorized?: boolean;
}> {
	const cfg = loadLocalBridgeConfig();
	const root = normalizeBaseUrl(baseUrl ?? cfg.baseUrl);
	const targetKey = getLocalBridgeTargetKey({ ...cfg, baseUrl: root });
	const activeToken =
		options?.token !== undefined ? options.token : getLocalBridgeToken(targetKey);
	if (!activeToken) return { ok: false, adapters: [] };
	try {
		const fetchFn = resolveBridgeFetch(options?.fetchImpl ?? fetch, {
			config: cfg,
			token: activeToken,
			webSocketFactory: options?.webSocketFactory,
		});
		const res = await fetchFn(`${root}/v1/adapters`, {
			method: "GET",
			headers: {
				Authorization: `Bearer ${activeToken}`,
				Accept: "application/json",
			},
			signal: options?.signal,
		});
		if (!res.ok) {
			return {
				ok: false,
				adapters: [],
				status: res.status,
				unauthorized: res.status === 401 || res.status === 403,
			};
		}
		const data = (await res.json()) as {
			adapters?: Array<Partial<LocalBridgeAdapterInfo>>;
			sshTargets?: unknown;
		};
		const adapters: LocalBridgeAdapterInfo[] = (
			Array.isArray(data.adapters) ? data.adapters : []
		)
			.filter(
				(item): item is Partial<LocalBridgeAdapterInfo> & { id: string } =>
					isValidLocalBridgeAdapterId(item?.id),
			)
			.map((item) => ({
				id: item.id.trim(),
				available: Boolean(item.available),
				displayName:
					typeof item.displayName === "string" && item.displayName.trim()
						? item.displayName.trim()
						: undefined,
				source:
					typeof item.source === "string" && item.source.trim()
						? item.source.trim()
						: undefined,
				kind:
					typeof item.kind === "string" && item.kind.trim()
						? item.kind.trim()
						: undefined,
				binary:
					typeof item.binary === "string" && item.binary.trim()
						? item.binary.trim()
						: undefined,
				defaultModel:
					typeof item.defaultModel === "string" && item.defaultModel.trim()
						? item.defaultModel.trim()
						: undefined,
				models: Array.isArray(item.models)
					? item.models
							.filter((m): m is string => typeof m === "string" && m.trim().length > 0)
							.map((m) => m.trim())
					: undefined,
				supportedEfforts: Array.isArray(item.supportedEfforts)
					? item.supportedEfforts
							.map((e) => normalizeLocalBridgeReasoningEffort(e))
							.filter((e): e is LocalBridgeReasoningEffort => Boolean(e))
					: undefined,
			}));
		const sshTargets = Array.isArray(data.sshTargets)
			? data.sshTargets.filter((t): t is string => typeof t === "string")
			: undefined;
		return { ok: true, adapters, sshTargets };
	} catch {
		return { ok: false, adapters: [] };
	}
}

/**
 * Fallback order used when the configured adapter is missing on the paired
 * device: subscription CLIs by market share first, then any other available
 * CLI the bridge reports. `local-openai` stays last in the list for display
 * order only: the bridge reports it `available: true` without probing an
 * endpoint, so it is never picked as an automatic fallback target.
 */
export const LOCAL_BRIDGE_ADAPTER_FALLBACK_ORDER = [
	"claude",
	"codex",
	"agy",
	"grok",
	"muse",
	"gemini",
	"opencode",
	"local-openai",
] as const;

export interface LocalBridgeAdapterResolution {
	adapter: string;
	changed: boolean;
	from?: string;
}

/** True when the user (or an earlier pairing) already persisted a bridge config. */
export function hasSavedLocalBridgeConfig(): boolean {
	try {
		return (
			typeof localStorage !== "undefined" &&
			localStorage.getItem(LOCAL_BRIDGE_CONFIG_KEY) !== null
		);
	} catch {
		return false;
	}
}

/**
 * Pure adapter fallback decision against a `GET /v1/adapters` result.
 *
 * - Empty list -> `null` (a transient probe failure must never clobber config).
 * - `ssh` -> `null` (explicit remote execution mode is never overridden).
 * - `preferPriorityOrder` (fresh pairing without a saved config) -> top
 *   candidate of the fallback order, even when the current one is available.
 * - Otherwise the current adapter is kept while available, and replaced by
 *   the top candidate only when it is missing/unavailable.
 * - No available CLI adapter -> `null` (never auto-switch to the unprobed
 *   `local-openai`; the saved config and the 424 install guidance stay).
 */
export function resolveAvailableLocalBridgeAdapter(
	currentAdapter: string,
	adapters: LocalBridgeAdapterInfo[],
	opts?: { preferPriorityOrder?: boolean },
): LocalBridgeAdapterResolution | null {
	if (adapters.length === 0) return null;
	if (currentAdapter === "ssh") return null;
	const availableIds: string[] = [];
	for (const item of adapters) {
		if (item.available && !availableIds.includes(item.id)) {
			availableIds.push(item.id);
		}
	}
	const cliOrder: readonly string[] = LOCAL_BRIDGE_ADAPTER_FALLBACK_ORDER.filter(
		(id) => id !== "local-openai",
	);
	const candidates = [
		...cliOrder.filter((id) => availableIds.includes(id)),
		...availableIds.filter(
			(id) => id !== "ssh" && id !== "local-openai" && !cliOrder.includes(id),
		),
	];
	const top = candidates[0];
	if (opts?.preferPriorityOrder !== true && availableIds.includes(currentAdapter)) {
		return { adapter: currentAdapter, changed: false };
	}
	if (top === undefined) return null;
	if (top === currentAdapter) return { adapter: currentAdapter, changed: false };
	return { adapter: top, changed: true, from: currentAdapter };
}

/**
 * Probes `GET /v1/adapters` and, when the saved adapter is not usable on the
 * paired device, persists the fallback adapter (clearing the stale model,
 * which belongs to the previous adapter). A failed probe or an empty list
 * leaves the saved config untouched and resolves to `null`.
 */
export async function ensureAvailableLocalBridgeAdapter(opts?: {
	baseUrl?: string;
	token?: string | null;
	fetchImpl?: typeof fetch;
	signal?: AbortSignal;
	preferPriorityOrder?: boolean;
	webSocketFactory?: (url: string) => WebSocket;
	/** Adapter ids that just failed at run time despite being listed available. */
	treatAsUnavailable?: readonly string[];
	/** Optional gate checked before committing any config mutation. */
	shouldCommit?: () => boolean;
}): Promise<LocalBridgeAdapterResolution | null> {
	const startCfg = loadLocalBridgeConfig();
	if (startCfg.adapter === "ssh") return null;
	const startTargetKey = getLocalBridgeTargetKey(
		opts?.baseUrl ? { ...startCfg, baseUrl: opts.baseUrl } : startCfg,
	);
	const startTokenGen = getLocalBridgeTokenGeneration();
	const startStoredToken = getLocalBridgeToken(startTargetKey);
	const res = await fetchLocalBridgeAdapters(opts?.baseUrl ?? startCfg.baseUrl, {
		token: opts?.token,
		fetchImpl: opts?.fetchImpl,
		signal: opts?.signal,
		webSocketFactory: opts?.webSocketFactory,
	});
	if (!res.ok || res.adapters.length === 0) return null;
	const blocked = opts?.treatAsUnavailable ?? [];
	const adapters =
		blocked.length > 0
			? res.adapters.map((item) =>
					blocked.includes(item.id) ? { ...item, available: false } : item,
				)
			: res.adapters;
	// Re-read: the user may have picked another adapter or switched bridge while the probe ran.
	const latest = loadLocalBridgeConfig();
	if (
		opts?.signal?.aborted ||
		(opts?.shouldCommit && !opts.shouldCommit()) ||
		getLocalBridgeTargetKey(latest) !== startTargetKey ||
		getLocalBridgeTokenGeneration() !== startTokenGen ||
		getLocalBridgeToken(startTargetKey) !== startStoredToken
	) {
		return null;
	}
	const result = resolveAvailableLocalBridgeAdapter(latest.adapter, adapters, {
		preferPriorityOrder: opts?.preferPriorityOrder,
	});
	if (!result) return null;
	if (result.changed) {
		saveLocalBridgeConfig({
			...latest,
			adapter: result.adapter,
			model: undefined,
		});
	}
	return result;
}

/**
 * Error codes that mean "this adapter cannot run on the paired device", as
 * opposed to a failure inside a running turn. A raw `spawn ... ENOENT` message
 * counts only with `spawn_failed` (the bridge could not start the process);
 * the same text inside `cli_error` / `process_exited_nonzero` comes from a
 * CLI that did start.
 */
export function isLocalBridgeAdapterMissingError(
	code: string,
	message?: string,
): boolean {
	if (code === "adapter_unavailable" || code === "invalid_adapter") return true;
	return (
		code === "spawn_failed" &&
		typeof message === "string" &&
		/\bspawn\b.*\bENOENT\b/.test(message)
	);
}

export interface LocalBridgeApprovalClientOptions {
	baseUrl?: string;
	token?: string | null;
	fetchImpl?: typeof fetch;
	signal?: AbortSignal;
}

function resolveApprovalAuth(opts?: LocalBridgeApprovalClientOptions): {
	root: string;
	token: string;
	fetchFn: typeof fetch;
} {
	const cfg = loadLocalBridgeConfig();
	const effectiveCfg = opts?.baseUrl ? { ...cfg, baseUrl: opts.baseUrl } : cfg;
	const token =
		opts?.token !== undefined
			? opts.token
			: getLocalBridgeToken(getLocalBridgeTargetKey(effectiveCfg));
	if (!token) {
		throw new Error("local_bridge_unpaired");
	}
	return {
		root: normalizeBaseUrl(opts?.baseUrl ?? cfg.baseUrl),
		token,
		fetchFn: resolveBridgeFetch(opts?.fetchImpl ?? fetch, { config: cfg, token }),
	};
}

export async function getLocalBridgeApproval(
	approvalId: string,
	opts?: LocalBridgeApprovalClientOptions,
): Promise<LocalBridgeApprovalRecord> {
	const { root, token, fetchFn } = resolveApprovalAuth(opts);
	const res = await fetchFn(
		`${root}/v1/approvals/${encodeURIComponent(approvalId)}`,
		{
			method: "GET",
			headers: {
				Authorization: `Bearer ${token}`,
				Accept: "application/json",
			},
			signal: opts?.signal,
		},
	);
	const data = (await res.json().catch(() => ({}))) as Partial<
		LocalBridgeApprovalRecord & { error?: string; message?: string }
	>;
	if (!res.ok) {
		throw new Error(
			data.error ?? data.message ?? `local_bridge_approval_http_${res.status}`,
		);
	}
	return {
		approvalId:
			typeof data.approvalId === "string" ? data.approvalId : approvalId,
		challengeId:
			typeof data.challengeId === "string" ? data.challengeId : undefined,
		status: (data.status as LocalBridgeApprovalStatus) ?? "pending",
		tool: typeof data.tool === "string" ? data.tool : undefined,
		summary: typeof data.summary === "string" ? data.summary : undefined,
		riskTier:
			data.riskTier === "standard" || data.riskTier === "destructive"
				? data.riskTier
				: undefined,
		createdAt: typeof data.createdAt === "number" ? data.createdAt : undefined,
		expiresAt: typeof data.expiresAt === "number" ? data.expiresAt : 0,
		resolvedAt:
			typeof data.resolvedAt === "number" ? data.resolvedAt : undefined,
		decision:
			data.decision === "approve" || data.decision === "deny"
				? data.decision
				: undefined,
	};
}

export async function decideLocalBridgeApproval(
	approvalId: string,
	req: LocalBridgeApprovalDecisionRequest,
	opts?: LocalBridgeApprovalClientOptions,
): Promise<LocalBridgeApprovalDecisionResult> {
	const { root, token, fetchFn } = resolveApprovalAuth(opts);
	const res = await fetchFn(
		`${root}/v1/approvals/${encodeURIComponent(approvalId)}/decision`,
		{
			method: "POST",
			headers: {
				Authorization: `Bearer ${token}`,
				"Content-Type": "application/json",
				Accept: "application/json",
			},
			body: JSON.stringify(req),
			signal: opts?.signal,
		},
	);
	const data = (await res.json().catch(() => ({}))) as Partial<
		LocalBridgeApprovalDecisionResult
	>;
	return {
		ok: res.ok && Boolean(data.ok),
		approvalId:
			typeof data.approvalId === "string" ? data.approvalId : approvalId,
		status: typeof data.status === "string" ? data.status : "pending",
		approved: Boolean(data.approved),
		approvalToken:
			typeof data.approvalToken === "string" ? data.approvalToken : undefined,
		error: typeof data.error === "string" ? data.error : undefined,
	};
}

export async function cancelLocalBridgeApproval(
	approvalId: string,
	opts?: LocalBridgeApprovalClientOptions,
): Promise<LocalBridgeApprovalCancelResult> {
	const { root, token, fetchFn } = resolveApprovalAuth(opts);
	const res = await fetchFn(
		`${root}/v1/approvals/${encodeURIComponent(approvalId)}/cancel`,
		{
			method: "POST",
			headers: {
				Authorization: `Bearer ${token}`,
				Accept: "application/json",
			},
			signal: opts?.signal,
		},
	);
	const data = (await res.json().catch(() => ({}))) as Partial<
		LocalBridgeApprovalCancelResult
	>;
	return {
		ok: res.ok && Boolean(data.ok),
		approvalId:
			typeof data.approvalId === "string" ? data.approvalId : approvalId,
		status: typeof data.status === "string" ? data.status : "cancelled",
		error: typeof data.error === "string" ? data.error : undefined,
	};
}

export async function pollLocalBridgeApproval(
	approvalId: string,
	opts?: LocalBridgeApprovalClientOptions & {
		intervalMs?: number;
		timeoutMs?: number;
	},
): Promise<LocalBridgeApprovalRecord> {
	const intervalMs = Math.max(1, opts?.intervalMs ?? 500);
	const timeoutMs = Math.max(1, opts?.timeoutMs ?? 120_000);
	const deadline = Date.now() + timeoutMs;

	while (true) {
		if (opts?.signal?.aborted) {
			throw new Error("local_bridge_approval_aborted");
		}
		const record = await getLocalBridgeApproval(approvalId, opts);
		if (record.status !== "pending") {
			return record;
		}
		if (Date.now() >= deadline) {
			return { ...record, status: "expired" };
		}
		await new Promise<void>((resolve, reject) => {
			const onAbort = () => {
				clearTimeout(timer);
				reject(new Error("local_bridge_approval_aborted"));
			};
			const timer = setTimeout(() => {
				opts?.signal?.removeEventListener("abort", onAbort);
				resolve();
			}, Math.min(intervalMs, Math.max(1, deadline - Date.now())));
			opts?.signal?.addEventListener("abort", onAbort, { once: true });
		});
	}
}

function parseApprovalChallenge(raw: unknown): LocalBridgeApprovalChallenge {
	const obj =
		raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
	return {
		approvalId:
			typeof obj.approvalId === "string"
				? obj.approvalId
				: typeof obj.challengeId === "string"
					? obj.challengeId
					: "",
		challengeId:
			typeof obj.challengeId === "string" ? obj.challengeId : undefined,
		approvalCode:
			typeof obj.approvalCode === "string" ? obj.approvalCode : undefined,
		status: typeof obj.status === "string" ? obj.status : "pending",
		tool: typeof obj.tool === "string" ? obj.tool : undefined,
		summary:
			typeof obj.summary === "string" ? obj.summary : "Bridge approval required",
		riskTier:
			obj.riskTier === "standard" || obj.riskTier === "destructive"
				? obj.riskTier
				: undefined,
		digest: typeof obj.digest === "string" ? obj.digest : undefined,
		expiresAt: typeof obj.expiresAt === "number" ? obj.expiresAt : 0,
	};
}

function mergeApprovalHeader(
	baseHeaders: HeadersInit | undefined,
	approvalToken?: string,
): HeadersInit | undefined {
	const trimmed = approvalToken?.trim();
	if (!trimmed) return baseHeaders;
	if (baseHeaders instanceof Headers) {
		const next = new Headers(baseHeaders);
		next.set("X-Naia-Approval-Token", trimmed);
		return next;
	}
	if (Array.isArray(baseHeaders)) {
		return [...baseHeaders, ["X-Naia-Approval-Token", trimmed]];
	}
	return {
		...(baseHeaders ?? {}),
		"X-Naia-Approval-Token": trimmed,
	};
}

/**
 * Executes a local-bridge HTTP request and handles `202 Accepted` approval
 * challenges BEFORE callers inspect `res.ok`, optionally invoking
 * `onApprovalRequired` and retrying once with `X-Naia-Approval-Token`.
 */
export async function fetchWithLocalBridgeApproval(
	url: string,
	init: RequestInit,
	opts?: {
		fetchImpl?: typeof fetch;
		approvalToken?: string;
		onApprovalRequired?: LocalBridgeApprovalHandler;
	},
): Promise<Response> {
	const fetchFn = opts?.fetchImpl ?? fetch;
	const firstRes = await fetchFn(url, {
		...init,
		headers: mergeApprovalHeader(init.headers, opts?.approvalToken),
	});
	if (firstRes.status !== 202) {
		return firstRes;
	}

	const rawChallenge = await firstRes.json().catch(() => ({}));
	const challenge = parseApprovalChallenge(rawChallenge);
	if (!opts?.onApprovalRequired) {
		throw new LocalBridgeApprovalRequiredError(challenge);
	}

	const resolution = await opts.onApprovalRequired(challenge);
	if (!resolution || !resolution.approved) {
		throw new LocalBridgeApprovalRequiredError(
			challenge,
			`Local bridge approval denied (${challenge.approvalId})`,
		);
	}

	const retryRes = await fetchFn(url, {
		...init,
		headers: mergeApprovalHeader(init.headers, resolution.approvalToken),
	});
	if (retryRes.status === 202) {
		const retryChallenge = parseApprovalChallenge(
			await retryRes.json().catch(() => ({})),
		);
		throw new LocalBridgeApprovalRequiredError(retryChallenge);
	}
	return retryRes;
}

export interface DefaultBridgeApprovalHandlerOptions {
	baseUrl?: string;
	token?: string | null;
	fetchImpl?: typeof fetch;
	onStatus?: (message: string) => void;
	approvalManager?: ChatCodeApprovalManager;
	signal?: AbortSignal;
}

/**
 * Default HITL approval handler for `202 Accepted` bridge approval challenges.
 * Coordinates with the shared ChatCodeApprovalManager UI so the user explicitly
 * approves or denies the challenge, then submits the decision to
 * `POST /v1/approvals/:id/decision` and returns the issued `approvalToken`.
 */
export function createDefaultBridgeApprovalHandler(
	opts?: DefaultBridgeApprovalHandlerOptions,
): LocalBridgeApprovalHandler {
	return async (challenge) => {
		if (!challenge.approvalId) {
			return { approved: false };
		}
		opts?.onStatus?.(
			t("localBridge.approvalRequired", { summary: challenge.summary }),
		);
		const manager = opts?.approvalManager ?? getSharedChatCodeApprovalManager();
		const now = Date.now();
		const ttlMs =
			challenge.expiresAt > now
				? Math.max(1_000, challenge.expiresAt - now)
				: undefined;
		const { decision } = await manager.requestApproval({
			sessionId: "local-bridge",
			requestId: challenge.approvalId,
			...(challenge.turnRequestId ? { turnRequestId: challenge.turnRequestId } : {}),
			toolCallId: challenge.challengeId ?? challenge.approvalId,
			toolName: challenge.tool ?? "local_bridge",
			target: challenge.summary,
			args: {
				approvalId: challenge.approvalId,
				tool: challenge.tool ?? "local_bridge",
				riskTier: challenge.riskTier ?? "standard",
				summary: challenge.summary,
			},
			summary: challenge.summary,
			ttlMs,
		});
		const outcome = await decision;
		try {
			const decisionRes = await decideLocalBridgeApproval(
				challenge.approvalId,
				{
					decision: outcome.approved ? "approve" : "deny",
					...(outcome.approved && challenge.approvalCode
						? { approvalCode: challenge.approvalCode }
						: {}),
					scope: "once",
				},
				{
					baseUrl: opts?.baseUrl,
					token: opts?.token,
					fetchImpl: opts?.fetchImpl,
					signal: opts?.signal,
				},
			);
			if (outcome.approved && decisionRes.ok && decisionRes.approved) {
				opts?.onStatus?.(
					t("localBridge.approvalApproved", { summary: challenge.summary }),
				);
				return {
					approved: true,
					approvalToken: decisionRes.approvalToken,
					scope: "once",
					approvalCode: challenge.approvalCode,
				};
			}
		} catch {
			// Fall through to fail-closed denial below
		}
		opts?.onStatus?.(
			t("localBridge.approvalDenied", { summary: challenge.summary }),
		);
		return { approved: false };
	};
}

export async function fetchLocalBridgeModels(
	baseUrl: string,
	adapter: LocalBridgeAdapter,
	options?: {
		endpoint?: string;
		token?: string | null;
		fetchImpl?: typeof fetch;
	},
): Promise<{
	ok: boolean;
	source?: "live" | "fallback";
	models: LocalBridgeModelOption[];
}> {
	const root = normalizeBaseUrl(baseUrl);
	const effectiveCfg = { ...loadLocalBridgeConfig(), baseUrl: root };
	const activeToken =
		options?.token ?? getLocalBridgeToken(getLocalBridgeTargetKey(effectiveCfg));
	if (!activeToken) return { ok: false, models: [] };
	const params = new URLSearchParams({ adapter });
	const normalizedEndpoint = normalizeLoopbackEndpointInput(options?.endpoint);
	if (normalizedEndpoint) {
		params.set("endpoint", normalizedEndpoint);
	}
	try {
		const fetchFn = resolveBridgeFetch(options?.fetchImpl ?? fetch, {
			config: effectiveCfg,
			token: activeToken,
		});
		const res = await fetchFn(`${root}/v1/models?${params.toString()}`, {
			method: "GET",
			headers: {
				Authorization: `Bearer ${activeToken}`,
				Accept: "application/json",
			},
		});
		if (!res.ok) return { ok: false, models: [] };
		const data = (await res.json()) as {
			source?: "live" | "fallback";
			models?: Array<{ id?: unknown; label?: unknown }>;
		};
		const models: LocalBridgeModelOption[] = (data.models ?? [])
			.filter(
				(item): item is { id: string; label?: string } =>
					typeof item?.id === "string" && item.id.trim().length > 0,
			)
			.map((item) => ({
				id: item.id.trim(),
				label:
					typeof item.label === "string" && item.label.trim().length > 0
						? item.label.trim()
						: item.id.trim(),
			}));
		return { ok: true, source: data.source, models };
	} catch {
		return { ok: false, models: [] };
	}
}

export interface CreateLocalBridgeAgentDeps {
	emit: (event: string, payload: string) => void;
	getConfig?: () => LocalBridgeConfig;
	getToken?: () => string | null;
	fetchImpl?: typeof fetch;
	webSocketFactory?: (url: string) => WebSocket;
	onApprovalRequired?: LocalBridgeApprovalHandler;
	/** Upper bound for one direct-HTTP SSE turn (default 300_000). Fires a turn_timeout error. */
	streamTimeoutMs?: number;
	/** Optional WebFs override for persisting completed turns to conversations/. */
	getFs?: () => WebFs;
	/** Optional conversation persistence override for deterministic unit tests. */
	appendConversationMessages?: typeof appendWebConversationMessages;
	/** Optional conversations directory resolver override. */
	resolveConversationsDir?: () => string;
}

/** Upper bound for the `/v1/adapters` probe that precedes a fallback retry. */
const ADAPTER_FALLBACK_PROBE_TIMEOUT_MS = 5_000;

interface StreamAttemptOutcome {
	/** Set when the attempt failed only because its adapter is missing. */
	adapterFallback?: {
		adapter: string;
		emitOriginalError: () => void;
	};
	/** Set when the single fallback retry also failed as adapter-missing. */
	retryAdapterMissing?: boolean;
}

/**
 * [H2] AgentBridge implementation using fetch() + Authorization: Bearer SSE streaming
 * (never EventSource ?token=).
 */
export function createLocalBridgeAgent(
	deps: CreateLocalBridgeAgentDeps,
): AgentBridge {
	const getConfig = deps.getConfig ?? loadLocalBridgeConfig;
	const getToken = (cfg?: LocalBridgeConfig) =>
		deps.getToken
			? deps.getToken()
			: getLocalBridgeToken(getLocalBridgeTargetKey(cfg ?? getConfig()));
	const fetchImpl = deps.fetchImpl ?? fetch;
	const resolveConversationFs = () =>
		deps.getFs ? deps.getFs() : getWebFs();
	const resolveConversationsDirFn =
		deps.resolveConversationsDir ?? resolveWebConversationsDir;
	const activeControllers = new Map<string, AbortController>();
	const sessionIdsByAdapter = new Map<string, string>();
	let lastTokenForSessions: string | null = null;

	const emitResponse = (payload: Record<string, unknown>) => {
		deps.emit("agent_response", JSON.stringify(payload));
	};

	/**
	 * One `/v1/chat/stream` attempt. When the adapter itself is missing on the
	 * device (and nothing was streamed yet) the terminal error is not emitted
	 * but handed back through `outcome.adapterFallback`, so `runStream` can
	 * probe `/v1/adapters` and retry the turn once on another adapter.
	 */
	async function runStreamAttempt(
		requestId: string,
		parsed: Record<string, unknown>,
		outcome: StreamAttemptOutcome,
		retryAdapter?: string,
	): Promise<void> {
		let cfg = getConfig();
		if (!isRelayModeConfig(cfg)) {
			const root = normalizeBaseUrl(cfg.baseUrl);
			try {
				assertMobileBridgeHttpAllowed(root);
			} catch (err) {
				if (err instanceof MobileLoopbackBlockedError) {
					const errMsg = formatLocalBridgeFetchError(err, root);
					recordVivariSessionEvent({
						kind: "error",
						summary: t("localBridge.networkErrorSummary", { error: errMsg }),
						detail: errMsg,
					});
					setVivariSessionState({
						status: "error",
						activeRequestId: null,
						lastEventAt: Date.now(),
					});
					emitResponse({
						type: "error",
						requestId,
						code: MOBILE_LOOPBACK_BLOCKED_CODE,
						message: errMsg,
					});
					return;
				}
				throw err;
			}
		} else if (
			getMobileBridgeTransportPolicy().requireRemoteRelay &&
			!isRemoteWssRelayUrl(cfg.relayUrl)
		) {
			const err = new MobileLoopbackBlockedError(cfg.relayUrl ?? "");
			const errMsg = formatLocalBridgeFetchError(err, cfg.relayUrl ?? "");
			recordVivariSessionEvent({
				kind: "error",
				summary: t("localBridge.networkErrorSummary", { error: errMsg }),
				detail: errMsg,
			});
			setVivariSessionState({
				status: "error",
				activeRequestId: null,
				lastEventAt: Date.now(),
			});
			emitResponse({
				type: "error",
				requestId,
				code: MOBILE_LOOPBACK_BLOCKED_CODE,
				message: errMsg,
			});
			return;
		}
		const token = getToken(cfg);
		const startedAt = Date.now();
		if (!token) {
			sessionIdsByAdapter.clear();
			lastTokenForSessions = null;
			recordVivariSessionEvent({
				kind: "error",
				summary: t("localBridge.unpairedSummary"),
				detail: t("localBridge.unpairedDetail"),
			});
			setVivariSessionState({
				status: "error",
				activeRequestId: null,
				lastEventAt: Date.now(),
			});
			emitResponse({
				type: "error",
				requestId,
				code: "local_bridge_unpaired",
				message: "Local bridge is not paired; please enter a 6-digit pairing code",
			});
			return;
		}

		// Multi-device Master Brain Routing + Persona sync: before dispatching a turn,
		// best-effort pull the Master Bridge's authoritative settings so remote
		// devices never stay stuck on stale browser localStorage.
		const startTargetKey = getLocalBridgeTargetKey(cfg);
		const startTokenGen = getLocalBridgeTokenGeneration();
		const startStoredToken = getLocalBridgeToken(startTargetKey);
		const isSessionStillCurrent = (): boolean => {
			const currentCfg = getConfig();
			return (
				getLocalBridgeTargetKey(currentCfg) === startTargetKey &&
				getLocalBridgeTokenGeneration() === startTokenGen &&
				getToken(currentCfg) === token &&
				(startStoredToken === null ||
					getLocalBridgeToken(startTargetKey) === startStoredToken)
			);
		};
		let masterPersonaUpdated = false;
		if (!retryAdapter && !isValidLocalBridgeAdapterId(parsed.adapter)) {
			try {
				const syncRoot = normalizeBaseUrl(cfg.baseUrl);
				const syncFetch = resolveBridgeFetch(fetchImpl, {
					config: cfg,
					token,
					timeoutMs: 2500,
					webSocketFactory: deps.webSocketFactory,
				});
				const snapRes = await syncFetch(
					`${syncRoot}/v1/master-state/snapshot?domains=settings&sinceRev=0`,
					{
						method: "GET",
						headers: {
							Accept: "application/json",
							Authorization: `Bearer ${token}`,
						},
					},
				);
				if (!isSessionStillCurrent()) {
					emitResponse({
						type: "error",
						requestId,
						code: "local_bridge_unpaired",
						message: "Local bridge session changed; please retry",
					});
					return;
				}
				const snapContentType = snapRes.headers.get("content-type") ?? "";
				if (snapRes.ok && snapContentType.includes("application/json")) {
					const snapJson = (await snapRes.json().catch(() => null)) as {
						data?: { settings?: unknown };
					} | null;
					if (!isSessionStillCurrent()) {
						emitResponse({
							type: "error",
							requestId,
							code: "local_bridge_unpaired",
							message: "Local bridge session changed; please retry",
						});
						return;
					}
					const routing = extractMasterBrainRouting(snapJson?.data?.settings);
					if (routing?.bridgeAdapter) {
						const latestCfg = getConfig();
						const mergedCfg = applyMasterBrainRoutingToBridgeConfig(
							latestCfg,
							routing,
						);
						cfg = mergedCfg;
						saveLocalBridgeConfig(mergedCfg);
					}
					const masterPersona = extractMasterPersonaSettings(
						snapJson?.data?.settings,
					);
					if (masterPersona) {
						const personaApplied = applyMasterPersonaToLocalConfig(masterPersona);
						if (personaApplied.applied) {
							masterPersonaUpdated = true;
						}
					}
				}
			} catch {
				// Best-effort sync: offline/legacy bridges fall back to local cfg.
			}
			if (!isSessionStillCurrent()) {
				emitResponse({
					type: "error",
					requestId,
					code: "local_bridge_unpaired",
					message: "Local bridge session changed; please retry",
				});
				return;
			}
		}

		const controller = new AbortController();
		activeControllers.set(requestId, controller);

		const adapter =
			retryAdapter ??
			(isValidLocalBridgeAdapterId(parsed.adapter)
				? parsed.adapter.trim()
				: cfg.adapter);
		// A fallback retry never reuses the model of the adapter that failed.
		const model =
			retryAdapter !== undefined
				? retryAdapter === cfg.adapter
					? cfg.model
					: undefined
				: typeof parsed.model === "string" && parsed.model.trim()
					? parsed.model.trim()
					: cfg.model;
		const reasoningEffort =
			retryAdapter !== undefined
				? retryAdapter === cfg.adapter
					? cfg.reasoningEffort
					: undefined
				: normalizeLocalBridgeReasoningEffort(
						parsed.reasoning_effort ??
							parsed.reasoningEffort ??
							cfg.reasoningEffort,
					);
		const target =
			typeof parsed.target === "string" && parsed.target.trim()
				? parsed.target.trim()
				: cfg.target;
		const endpoint = normalizeLoopbackEndpointInput(
			typeof parsed.endpoint === "string" && parsed.endpoint.trim()
				? parsed.endpoint.trim()
				: cfg.endpoint,
		);

		if (token !== lastTokenForSessions) {
			sessionIdsByAdapter.clear();
			lastTokenForSessions = token;
		}
		const explicitShellSessionId =
			typeof parsed.sessionId === "string" && parsed.sessionId.trim().length > 0
				? parsed.sessionId.trim()
				: "";
		const shellSessionId =
			explicitShellSessionId.length > 0
				? explicitShellSessionId
				: getStoredLocalSessionId() ||
					useChatStore.getState().localSessionId ||
					"default";
		const isEphemeral =
			parsed.ephemeral === true ||
			shellSessionId === "__radio_dj_ephemeral__" ||
			requestId.startsWith("web-dj-llm-");
		const sessionScopeKey = `${adapter}::${shellSessionId}`;
		const resettingSession =
			parsed.newConversation === true || parsed.resetSession === true;
		if (resettingSession) {
			sessionIdsByAdapter.delete(sessionScopeKey);
		}
		const explicitBridgeSessionId =
			typeof parsed.bridgeSessionId === "string" && parsed.bridgeSessionId.trim().length > 0
				? parsed.bridgeSessionId.trim()
				: undefined;
		let sessionId =
			explicitBridgeSessionId ?? sessionIdsByAdapter.get(sessionScopeKey);
		const conversationsDir = resolveConversationsDirFn();
		const userContent = extractLocalBridgeUserContent(parsed);
		const userTimestamp = startedAt;
		if (!isEphemeral && !sessionId && !resettingSession && shellSessionId !== "default") {
			const restoredSessionId = await readPersistedBridgeSessionId(
				shellSessionId,
				adapter,
				resolveConversationFs(),
				conversationsDir,
			);
			if (restoredSessionId) {
				sessionId = restoredSessionId;
				sessionIdsByAdapter.set(sessionScopeKey, restoredSessionId);
			}
		}

		const shouldAttachShellTools = parsed.enableTools !== false && !isEphemeral;
		const shellToolsCatalog =
			shouldAttachShellTools && registeredShellToolsProvider
				? registeredShellToolsProvider.buildCatalog({
						clientSessionId: shellSessionId,
						revision: 1,
					})
				: undefined;

		const prompt =
			typeof parsed.prompt === "string"
				? parsed.prompt
				: typeof parsed.message === "string"
					? parsed.message
					: undefined;
		const messages = Array.isArray(parsed.messages) ? parsed.messages : undefined;
		const explicitSystemPrompt =
			typeof parsed.systemPrompt === "string" ? parsed.systemPrompt : undefined;
		const effectiveMessages =
			adapter === "local-openai"
				? injectLocalOpenAiSystemPrompt(
						messages,
						prompt,
						buildLocalBridgeSystemPrompt(undefined, explicitSystemPrompt, {
							includeToolGuidance: shouldAttachShellTools,
						}),
						{ replaceExistingSystem: masterPersonaUpdated },
					)
				: messages;

		const root = normalizeBaseUrl(cfg.baseUrl);
		const prevTurnCount = getVivariSessionSnapshot().turnCount;
		setVivariSessionState({
			status: "running",
			activeRequestId: requestId,
			turnCount: retryAdapter !== undefined ? prevTurnCount : prevTurnCount + 1,
			startedAt,
			lastEventAt: startedAt,
		});
		registerVivariCancelHandler(() => cancelStream(requestId));
		recordVivariSessionEvent({
			kind: "turn_start",
			summary: t("localBridge.requestStarted", {
				target: `${adapter}${model ? ` · ${model}` : ""}`,
			}),
			detail: `${root}/v1/chat/stream`,
		});

		let firstDeltaAt: number | null = null;
		let totalChars = 0;
		let assistantReply = "";
		let streamTimer: ReturnType<typeof setTimeout> | null = null;
		let streamTimedOut = false;
		let emittedTerminal = false;
		let persistedTurn = false;
		let sseReader: ReadableStreamDefaultReader<Uint8Array> | null = null;

		const finishTurnAndEmit = () => {
			if (emittedTerminal) return;
			emittedTerminal = true;
			const shouldPersist =
				!isEphemeral &&
				!persistedTurn &&
				userContent.trim().length > 0 &&
				assistantReply.trim().length > 0;
			if (!shouldPersist) {
				emitResponse({ type: "finish", requestId });
				return;
			}
			persistedTurn = true;
			const replyTimestamp = Math.max(Date.now(), userTimestamp);
			const activeBridgeSessionId =
				sessionIdsByAdapter.get(sessionScopeKey) ?? sessionId;
			let finishEmitted = false;
			let persistTimer: ReturnType<typeof setTimeout> | null = null;
			const emitFinishOnce = () => {
				if (finishEmitted) return;
				finishEmitted = true;
				if (persistTimer !== null) {
					clearTimeout(persistTimer);
					persistTimer = null;
				}
				emitResponse({ type: "finish", requestId });
			};
			persistTimer = setTimeout(() => {
				Logger.warn(
					"LocalBridge",
					"conversation persistence timed out; emitting finish without blocking",
					{ requestId, timeoutMs: FINISH_PERSIST_TIMEOUT_MS },
				);
				emitFinishOnce();
			}, FINISH_PERSIST_TIMEOUT_MS);
			(persistTimer as unknown as { unref?: () => void }).unref?.();

			void persistLocalBridgeTurn({
				shellSessionId,
				conversationsDir,
				userContent,
				userTimestamp,
				assistantReply,
				replyTimestamp,
				bridgeSessionId: activeBridgeSessionId,
				bridgeAdapter: adapter,
				fs: resolveConversationFs(),
				appendConversationMessages: deps.appendConversationMessages,
				hasCustomPersistence: Boolean(
					deps.appendConversationMessages || deps.getFs,
				),
			})
				.catch((err) => {
					Logger.warn("LocalBridge", "failed to persist conversation turn", {
						error: String(err),
					});
				})
				.finally(() => {
					emitFinishOnce();
				});
		};

		const emitTurnTimeout = () => {
			if (emittedTerminal) return;
			emittedTerminal = true;
			recordVivariSessionEvent({
				kind: "error",
				summary: t("localBridge.turnTimeout"),
			});
			setVivariSessionState({
				status: "error",
				activeRequestId: null,
				lastEventAt: Date.now(),
			});
			const timeoutGuidance = localBridgeErrorGuidance("turn_timeout", { adapter });
			emitResponse({
				type: "error",
				requestId,
				code: "turn_timeout",
				message: timeoutGuidance ?? t("localBridge.turnTimeout"),
			});
		};

		// Adapter-missing failures are deferred to `runStream` (one fallback
		// retry per turn), unless this already is the retry, the user chose
		// remote SSH execution, or part of a reply was streamed.
		const deferToAdapterFallback = (
			code: string,
			rawMessage: string,
			emitOriginalError: () => void,
		): boolean => {
			if (
				adapter === "ssh" ||
				totalChars > 0 ||
				!isLocalBridgeAdapterMissingError(code, rawMessage)
			) {
				return false;
			}
			if (retryAdapter !== undefined) {
				outcome.retryAdapterMissing = true;
				return false;
			}
			outcome.adapterFallback = { adapter, emitOriginalError };
			return true;
		};

		const activeToolCalls = new Map<string, AbortController>();
		const abortAllToolCalls = () => {
			for (const ac of activeToolCalls.values()) {
				try {
					ac.abort();
				} catch {
					// ignore
				}
			}
			activeToolCalls.clear();
		};
		controller.signal.addEventListener("abort", abortAllToolCalls, { once: true });

		let postShellToolResult:
			| ((callId: string, envelope: ShellToolResultEnvelope) => Promise<void>)
			| null = null;

		try {
			emittedTerminal = false;

			const handleEvent = (eventName: string, dataStr: string) => {
				if (outcome.adapterFallback) return;
				let data: Record<string, unknown> = {};
				try {
					data = JSON.parse(dataStr) as Record<string, unknown>;
				} catch {
					data = { text: dataStr };
				}
				if (eventName === "tool_call") {
					const callId = typeof data.callId === "string" ? data.callId.trim() : "";
					const callNonce =
						typeof data.callNonce === "string" ? data.callNonce : "";
					const tool = typeof data.tool === "string" ? data.tool.trim() : "";
					if (!callId || !tool) return;
					const callEvent: ShellToolCallSseEvent = {
						protocolVersion: "shell-tools/v1",
						requestId:
							typeof data.requestId === "string" ? data.requestId : requestId,
						callId,
						callNonce,
						tool,
						appId: typeof data.appId === "string" ? data.appId : "",
						args:
							data.args &&
							typeof data.args === "object" &&
							!Array.isArray(data.args)
								? (data.args as Record<string, unknown>)
								: {},
						deadlineMs:
							typeof data.deadlineMs === "number"
								? data.deadlineMs
								: Date.now() + 20_000,
						stream: data.stream === true,
						...(typeof data.idempotencyKey === "string"
							? { idempotencyKey: data.idempotencyKey }
							: {}),
					};
					const toolAbort = new AbortController();
					activeToolCalls.set(callId, toolAbort);
					recordVivariSessionEvent({
						kind: "command",
						summary: `도구 실행: ${tool}`,
						detail: callEvent.appId || undefined,
					});
					void (async () => {
						try {
							const result: ShellToolResultEnvelope =
								registeredShellToolsProvider
									? await registeredShellToolsProvider.executeCall(callEvent, {
											fs: resolveConversationFs(),
											signal: toolAbort.signal,
										})
									: {
											protocolVersion: "shell-tools/v1",
											callId,
											callNonce,
											tool,
											ok: false,
											isError: true,
											output: "Shell tool executor is not registered.",
											durationMs: 0,
											error: {
												code: "shell_unavailable",
												message: "Shell tool executor is not registered.",
												retryable: false,
											},
										};
							recordVivariSessionEvent({
								kind: result.isError ? "error" : "command",
								summary: `도구 완료: ${tool}`,
								detail: result.isError
									? result.error?.message || "error"
									: "ok",
							});
							if (postShellToolResult) {
								await postShellToolResult(callId, result);
							}
						} catch (err) {
							Logger.warn("LocalBridge", "shell tool execution/callback failed", {
								callId,
								tool,
								error: String(err),
							});
						} finally {
							activeToolCalls.delete(callId);
						}
					})();
				} else if (eventName === "tool_cancel") {
					const callId = typeof data.callId === "string" ? data.callId.trim() : "";
					if (callId) {
						const ac = activeToolCalls.get(callId);
						if (ac) {
							try {
								ac.abort();
							} catch {
								// ignore
							}
							activeToolCalls.delete(callId);
						}
					}
				} else if (eventName === "status") {
					const summary =
						typeof data.summary === "string" && data.summary.trim()
							? data.summary.trim()
							: typeof data.stage === "string"
								? data.stage
								: t("localBridge.statusUpdate");
					const detail =
						typeof data.detail === "string" && data.detail.trim()
							? data.detail.trim()
							: undefined;
					recordVivariSessionEvent({
						kind: "command",
						summary,
						detail,
					});
				} else if (eventName === "stderr") {
					const text = typeof data.text === "string" ? data.text.trim() : "";
					if (text.length > 0) {
						recordVivariSessionEvent({
							kind: "stderr",
							summary: text,
						});
					}
				} else if (eventName === "approval_request") {
					// Claude permission-prompt bridge (alpha-bridge-cli-approval-1211):
					// mid-turn hook approval -> shared web card via the same
					// onApprovalRequired chain as the 202 path. Fire-and-forget:
					// the bridge helper observes the posted decision. Fail-closed
					// on handler errors (the helper denies on timeout anyway).
					const approvalId =
						typeof data.approvalId === "string" ? data.approvalId.trim() : "";
					if (approvalId && deps.onApprovalRequired) {
						const challenge = {
							approvalId,
							turnRequestId: requestId,
							challengeId:
								typeof data.challengeId === "string" && data.challengeId.trim()
									? data.challengeId.trim()
									: approvalId,
							approvalCode:
								typeof data.approvalCode === "string" ? data.approvalCode : "",
							status: "pending" as const,
							tool:
								typeof data.tool === "string" && data.tool.trim()
									? data.tool.trim()
									: "local_bridge",
							summary:
								typeof data.summary === "string" && data.summary.trim()
									? data.summary.trim()
									: "Approval required for local bridge request",
							riskTier: (data.riskTier === "destructive"
								? "destructive"
								: "standard") as "destructive" | "standard",
							digest: "",
							expiresAt:
								typeof data.expiresAt === "number" ? data.expiresAt : 0,
						};
						recordVivariSessionEvent({
							kind: "command",
							summary: t("localBridge.approvalRequired", {
								summary: challenge.summary,
							}),
						});
						void (async () => {
							try {
								await deps.onApprovalRequired!(challenge);
							} catch {
								// fail-closed on the bridge side; nothing to emit here
							}
						})();
					}
				} else if (eventName === "delta") {
					const isReset = data.reset === true;
					if (isReset) {
						assistantReply = "";
					}
					const text = typeof data.text === "string" ? data.text : "";
					if (text.length > 0) {
						const isTerminal = data.final === true || data.isFinal === true;
						const isDuplicateFullReply =
							isTerminal &&
							!isReset &&
							text.trim().length > 0 &&
							text.trim() === assistantReply.trim();
						if (!isDuplicateFullReply) {
							if (firstDeltaAt === null) {
								firstDeltaAt = Date.now();
								recordVivariSessionEvent({
									kind: "reasoning",
									summary: t("localBridge.firstTokenReceived", {
										ms: firstDeltaAt - startedAt,
									}),
								});
							}
							totalChars += text.length;
							assistantReply += text;
							emitResponse({
								type: "text",
								requestId,
								text,
								...(isReset ? { reset: true } : {}),
							});
						}
					}
				} else if (eventName === "done") {
					if (emittedTerminal) return;
					if (
						typeof data.sessionId === "string" &&
						data.sessionId.trim().length > 0
					) {
						sessionIdsByAdapter.set(sessionScopeKey, data.sessionId.trim());
					}
					const elapsedSec = ((Date.now() - startedAt) / 1000).toFixed(1);
					recordVivariSessionEvent({
						kind: "turn_complete",
						summary: t("localBridge.responseComplete", {
							chars: totalChars,
							sec: elapsedSec,
						}),
					});
					setVivariSessionState({
						status: "idle",
						activeRequestId: null,
						lastEventAt: Date.now(),
					});
					finishTurnAndEmit();
				} else if (eventName === "error") {
					emittedTerminal = true;
					const errCode =
						typeof data.code === "string" ? data.code : "local_bridge_error";
					const rawErrMessage =
						typeof data.message === "string"
							? data.message
							: "Local bridge error";
					// R9: localized guidance first; the raw bridge text stays as detail.
					const guidance = localBridgeErrorGuidance(errCode, { adapter });
					const errMessage = guidance ? `${guidance}\n(${rawErrMessage})` : rawErrMessage;
					const emitStreamError = () => {
						recordVivariSessionEvent({
							kind: "error",
							summary: `[${errCode}] ${errMessage}`,
							detail: model
								? t("localBridge.errorDetailAdapterModel", { adapter, model })
								: t("localBridge.errorDetailAdapter", { adapter }),
						});
						setVivariSessionState({
							status: "error",
							activeRequestId: null,
							lastEventAt: Date.now(),
						});
						emitResponse({
							type: "error",
							requestId,
							code: errCode,
							message: errMessage,
						});
					};
					if (deferToAdapterFallback(errCode, rawErrMessage, emitStreamError)) {
						// Stop reading the failed turn's stream; the retry opens its own.
						try {
							void sseReader?.cancel("adapter_fallback");
						} catch {
							// ignore; the stream ends on its own after an error event
						}
						return;
					}
					emitStreamError();
				}
			};

			if (isRelayModeConfig(cfg)) {
				const transport = await getConnectedRelayTransport(
					cfg.relayUrl,
					cfg.bridgeId,
					{ token, webSocketFactory: deps.webSocketFactory },
				);
				postShellToolResult = async (callId, envelope) => {
					await transport.request(
						{
							method: "POST",
							path: `/v1/shell-tools/${encodeURIComponent(callId)}/result`,
							headers: { "Content-Type": "application/json" },
							body: envelope as unknown as Record<string, unknown>,
							token,
						},
						{ signal: controller.signal, timeoutMs: 15_000 },
					);
				};
				recordVivariSessionEvent({
					kind: "gateway_request",
					summary: t("localBridge.relayStreamConnected", {
						ms: Date.now() - startedAt,
					}),
					detail: `${adapter}${model ? ` / ${model}` : ""}`,
				});
				const runRelayStream = (
					approvalToken?: string,
					includeTools = Boolean(shellToolsCatalog && shellToolsCatalog.tools.length > 0),
				) =>
					transport.requestStream(
						{
							method: "POST",
							path: "/v1/chat/stream",
							headers: {
								"Content-Type": "application/json",
								...(approvalToken ? { "X-Naia-Approval-Token": approvalToken } : {}),
							},
							body: {
								requestId,
								adapter,
								model,
								...(reasoningEffort
									? { reasoning_effort: reasoningEffort }
									: {}),
								target,
								endpoint,
								prompt,
								messages: effectiveMessages,
								...(sessionId ? { sessionId } : {}),
								...(includeTools && shellToolsCatalog
									? { shellTools: shellToolsCatalog }
									: {}),
							},
							token,
							stream: true,
						},
						{
							onEvent: (eventName, eventData) => {
								const dataStr =
									typeof eventData === "string"
										? eventData
										: JSON.stringify(eventData ?? {});
								handleEvent(eventName, dataStr);
							},
						},
						{ signal: controller.signal, timeoutMs: 300_000 },
					);
				let rpcRes = await runRelayStream();
				if (
					rpcRes.status === 400 &&
					shellToolsCatalog &&
					shellToolsCatalog.tools.length > 0 &&
					!emittedTerminal
				) {
					const errBody =
						rpcRes.bodyJson && typeof rpcRes.bodyJson === "object"
							? JSON.stringify(rpcRes.bodyJson)
							: "";
					if (/shellTools|invalid_catalog|invalid_tool/i.test(errBody)) {
						rpcRes = await runRelayStream(undefined, false);
					}
				}
				if (rpcRes.status === 202 && !emittedTerminal) {
					const rawApproval =
						rpcRes.bodyJson && typeof rpcRes.bodyJson === "object"
							? (rpcRes.bodyJson as Record<string, unknown>)
							: {};
					const approvalId =
						typeof rawApproval.approvalId === "string" &&
						rawApproval.approvalId.trim()
							? rawApproval.approvalId.trim()
							: typeof rawApproval.challengeId === "string"
								? rawApproval.challengeId.trim()
								: "";
					const summary =
						typeof rawApproval.summary === "string" && rawApproval.summary.trim()
							? rawApproval.summary.trim()
							: "Approval required for local bridge request";
					let retried = false;
					if (approvalId && deps.onApprovalRequired) {
						try {
							const resolution = await deps.onApprovalRequired({
								approvalId,
								challengeId:
									typeof rawApproval.challengeId === "string"
										? rawApproval.challengeId
										: approvalId,
								approvalCode:
									typeof rawApproval.approvalCode === "string"
										? rawApproval.approvalCode
										: "",
								status: "pending",
								tool:
									typeof rawApproval.tool === "string"
										? rawApproval.tool
										: "local_bridge",
								summary,
								riskTier:
									rawApproval.riskTier === "destructive"
										? "destructive"
										: "standard",
								digest:
									typeof rawApproval.digest === "string"
										? rawApproval.digest
										: "",
								expiresAt:
									typeof rawApproval.expiresAt === "number"
										? rawApproval.expiresAt
										: 0,
							});
							const retryToken = resolution?.approvalToken?.trim();
							if (resolution?.approved && retryToken) {
								retried = true;
								rpcRes = await runRelayStream(retryToken);
							}
						} catch {
							// Surface approval_required error cleanly below
						}
					}
					if ((!retried || rpcRes.status === 202) && !emittedTerminal) {
						emittedTerminal = true;
						setVivariSessionState({
							status: "error",
							activeRequestId: null,
							lastEventAt: Date.now(),
						});
						emitResponse({
							type: "error",
							requestId,
							code: "approval_required",
							message: approvalId ? `${summary} (${approvalId})` : summary,
						});
						return;
					}
				}
				if (rpcRes.status >= 400 && !emittedTerminal) {
					const errJson =
						rpcRes.bodyJson && typeof rpcRes.bodyJson === "object"
							? (rpcRes.bodyJson as { error?: unknown; message?: unknown })
							: {};
					const serverCode =
						typeof errJson.error === "string" && errJson.error.trim()
							? errJson.error.trim()
							: rpcRes.status === 401
								? "local_bridge_unauthorized"
								: "local_bridge_http_error";
					const serverMessage =
						typeof errJson.message === "string" && errJson.message.trim()
							? errJson.message.trim()
							: `Local bridge returned HTTP ${rpcRes.status}`;
					emittedTerminal = true;
					const emitRelayError = () => {
						setVivariSessionState({
							status: "error",
							activeRequestId: null,
							lastEventAt: Date.now(),
						});
						emitResponse({
							type: "error",
							requestId,
							code: serverCode,
							message: serverMessage,
						});
					};
					if (!deferToAdapterFallback(serverCode, serverMessage, emitRelayError)) {
						emitRelayError();
					}
					return;
				}
				if (!emittedTerminal) {
					const elapsedSec = ((Date.now() - startedAt) / 1000).toFixed(1);
					recordVivariSessionEvent({
						kind: "turn_complete",
						summary: t("localBridge.relayStreamClosed", {
							chars: totalChars,
							sec: elapsedSec,
						}),
					});
					setVivariSessionState({
						status: "idle",
						activeRequestId: null,
						lastEventAt: Date.now(),
					});
					finishTurnAndEmit();
				}
				return;
			}

			// Hard upper bound for the direct-HTTP SSE turn (relay already has
			// requestStream timeoutMs): a bridge that never ends its response
			// must still release streaming state so the next request proceeds.
			const streamTimeoutMs = Math.max(1, deps.streamTimeoutMs ?? 300_000);
			streamTimedOut = false;
			streamTimer = setTimeout(() => {
				if (emittedTerminal) return;
				streamTimedOut = true;
				// Aborting the fetch alone does not release an already
				// acquired SSE reader, so cancel it directly; the loop exit
				// (or the catch below) converts the timeout into error.
				try {
					void sseReader?.cancel("turn_timeout");
				} catch {
					// ignore; abort below still releases the fetch
				}
				// Best-effort server-side abort so the bridge can reap the CLI
				// child now; the catch below turns our own abort into error.
				cancelStream(requestId);
			}, streamTimeoutMs);
			(streamTimer as unknown as { unref?: () => void }).unref?.();

			const effectiveFetch = resolveBridgeFetch(fetchImpl, {
				config: cfg,
				token,
				webSocketFactory: deps.webSocketFactory,
			});
			postShellToolResult = async (callId, envelope) => {
				await effectiveFetch(
					`${root}/v1/shell-tools/${encodeURIComponent(callId)}/result`,
					{
						method: "POST",
						headers: {
							Authorization: `Bearer ${token}`,
							"Content-Type": "application/json",
						},
						body: JSON.stringify(envelope),
						signal: controller.signal,
					},
				);
			};
			const makeDirectStreamBody = (includeTools: boolean) =>
				JSON.stringify({
					requestId,
					adapter,
					model,
					...(reasoningEffort
						? { reasoning_effort: reasoningEffort }
						: {}),
					target,
					endpoint,
					prompt,
					messages: effectiveMessages,
					...(sessionId ? { sessionId } : {}),
					...(includeTools && shellToolsCatalog
						? { shellTools: shellToolsCatalog }
						: {}),
				});
			const hasCatalog = Boolean(
				shellToolsCatalog && shellToolsCatalog.tools.length > 0,
			);
			let res = await fetchWithLocalBridgeApproval(
				`${root}/v1/chat/stream`,
				{
					method: "POST",
					headers: {
						Authorization: `Bearer ${token}`,
						"Content-Type": "application/json",
					},
					body: makeDirectStreamBody(hasCatalog),
					signal: controller.signal,
				},
				{
					fetchImpl: effectiveFetch,
					onApprovalRequired: deps.onApprovalRequired,
				},
			);
			if (res.status === 400 && hasCatalog) {
				let errText = "";
				try {
					errText = await res.clone().text();
				} catch {
					errText = "";
				}
				if (/shellTools|invalid_catalog|invalid_tool/i.test(errText)) {
					res = await fetchWithLocalBridgeApproval(
						`${root}/v1/chat/stream`,
						{
							method: "POST",
							headers: {
								Authorization: `Bearer ${token}`,
								"Content-Type": "application/json",
							},
							body: makeDirectStreamBody(false),
							signal: controller.signal,
						},
						{
							fetchImpl: effectiveFetch,
							onApprovalRequired: deps.onApprovalRequired,
						},
					);
				}
			}

			if (!res.ok) {
				let serverMessage = `Local bridge returned HTTP ${res.status}`;
				let serverCode =
					res.status === 401
						? "local_bridge_unauthorized"
						: "local_bridge_http_error";
				try {
					const errJson = (await res.json()) as {
						error?: unknown;
						message?: unknown;
					};
					if (typeof errJson.message === "string" && errJson.message.trim()) {
						serverMessage = errJson.message.trim();
					}
					if (typeof errJson.error === "string" && errJson.error.trim()) {
						serverCode = errJson.error.trim();
					}
				} catch {
					// keep default HTTP status message
				}
				const httpStatus = res.status;
				const emitHttpError = () => {
					recordVivariSessionEvent({
						kind: "error",
						summary: t("localBridge.httpErrorSummary", {
							status: httpStatus,
							code: serverCode,
						}),
						detail: serverMessage,
					});
					setVivariSessionState({
						status: "error",
						activeRequestId: null,
						lastEventAt: Date.now(),
					});
					// R9: localized guidance first; the raw bridge text stays as detail.
					const guidance = localBridgeErrorGuidance(serverCode, { adapter });
					const message = guidance ? `${guidance}\n(${serverMessage})` : serverMessage;
					emitResponse({
						type: "error",
						requestId,
						code: serverCode,
						message,
					});
				};
				if (!deferToAdapterFallback(serverCode, serverMessage, emitHttpError)) {
					emitHttpError();
				}
				return;
			}

			recordVivariSessionEvent({
				kind: "gateway_request",
				summary: t("localBridge.streamConnected", {
					ms: Date.now() - startedAt,
				}),
				detail: `${adapter}${model ? ` / ${model}` : ""}`,
			});

			if (!res.body) {
				recordVivariSessionEvent({
					kind: "turn_complete",
					summary: t("localBridge.emptyStreamComplete"),
				});
				setVivariSessionState({
					status: "idle",
					activeRequestId: null,
					lastEventAt: Date.now(),
				});
				finishTurnAndEmit();
				return;
			}

			sseReader = res.body.getReader();
			const reader = sseReader;
			const decoder = new TextDecoder();
			let buffer = "";
			let currentEvent = "message";

			while (true) {
				const { done, value } = await reader.read();
				if (done) break;
				buffer += decoder.decode(value, { stream: true });
				const lines = buffer.split(/\r?\n/);
				buffer = lines.pop() ?? "";
				for (const line of lines) {
					if (line === "") {
						currentEvent = "message";
						continue;
					}
					if (line.startsWith("event:")) {
						currentEvent = line.slice(6).trim();
					} else if (line.startsWith("data:")) {
						handleEvent(currentEvent, line.slice(5).trim());
					}
				}
			}

			if (!emittedTerminal) {
				if (streamTimedOut) {
					emitTurnTimeout();
				} else {
					const elapsedSec = ((Date.now() - startedAt) / 1000).toFixed(1);
					recordVivariSessionEvent({
						kind: "turn_complete",
						summary: t("localBridge.streamClosed", {
							chars: totalChars,
							sec: elapsedSec,
						}),
					});
					setVivariSessionState({
						status: "idle",
						activeRequestId: null,
						lastEventAt: Date.now(),
					});
					finishTurnAndEmit();
				}
			}
		} catch (err) {
			// Already handed to the fallback retry; tearing down the failed
			// stream must not surface a second error.
			if (outcome.adapterFallback) return;
			if (controller.signal.aborted) {
				if (streamTimedOut) {
					emitTurnTimeout();
					return;
				}
				recordVivariSessionEvent({
					kind: "stderr",
					summary: t("localBridge.requestCancelled"),
				});
				setVivariSessionState({
					status: "idle",
					activeRequestId: null,
					lastEventAt: Date.now(),
				});
				return;
			}
			const isMobileLoopbackBlocked = err instanceof MobileLoopbackBlockedError;
			const isLnaError =
				!isMobileLoopbackBlocked && isWebLocalNetworkAccessError(err, root);
			const errMsg = formatLocalBridgeFetchError(err, root);
			recordVivariSessionEvent({
				kind: "error",
				summary: t("localBridge.networkErrorSummary", { error: errMsg }),
				detail: isLnaError || isMobileLoopbackBlocked
					? errMsg
					: t("localBridge.networkErrorDetail"),
			});
			setVivariSessionState({
				status: "error",
				activeRequestId: null,
				lastEventAt: Date.now(),
			});
			emitResponse({
				type: "error",
				requestId,
				code: isMobileLoopbackBlocked
					? MOBILE_LOOPBACK_BLOCKED_CODE
					: "local_bridge_network_error",
				message: errMsg,
			});
		} finally {
			abortAllToolCalls();
			if (streamTimer) {
				clearTimeout(streamTimer);
				streamTimer = null;
			}
			activeControllers.delete(requestId);
			registerVivariCancelHandler(null);
		}
	}

	/**
	 * Runs a chat turn. Normal turns cost exactly one `/v1/chat/stream` request;
	 * `/v1/adapters` is probed only after the adapter turned out to be missing,
	 * and the turn is then retried at most once on the fallback adapter.
	 */
	async function runStream(
		requestId: string,
		parsed: Record<string, unknown>,
	): Promise<void> {
		const initialCfg = getConfig();
		const initialTargetKey = getLocalBridgeTargetKey(initialCfg);
		const initialTokenGen = getLocalBridgeTokenGeneration();
		const initialToken = getToken(initialCfg);
		const initialStoredToken = getLocalBridgeToken(initialTargetKey);
		const isOriginSessionCurrent = (): boolean => {
			const currentCfg = getConfig();
			const currentTargetKey = getLocalBridgeTargetKey(currentCfg);
			return (
				currentTargetKey === initialTargetKey &&
				getLocalBridgeTokenGeneration() === initialTokenGen &&
				getToken(currentCfg) === initialToken &&
				(initialStoredToken === null ||
					getLocalBridgeToken(initialTargetKey) === initialStoredToken)
			);
		};

		const outcome: StreamAttemptOutcome = {};
		await runStreamAttempt(requestId, parsed, outcome);
		const failed = outcome.adapterFallback;
		if (!failed) return;

		if (!isOriginSessionCurrent()) {
			emitResponse({
				type: "error",
				requestId,
				code: "local_bridge_unpaired",
				message: "Local bridge session changed; please retry",
			});
			return;
		}

		const probeController = new AbortController();
		let probeTimedOut = false;
		activeControllers.set(requestId, probeController);
		registerVivariCancelHandler(() => cancelStream(requestId));
		const probeTimer = setTimeout(() => {
			probeTimedOut = true;
			probeController.abort();
		}, ADAPTER_FALLBACK_PROBE_TIMEOUT_MS);
		(probeTimer as unknown as { unref?: () => void }).unref?.();
		let resolved: LocalBridgeAdapterResolution | null = null;
		const preSwitch = loadLocalBridgeConfig();
		try {
			resolved = await ensureAvailableLocalBridgeAdapter({
				baseUrl: initialCfg.baseUrl,
				token: initialToken,
				fetchImpl,
				signal: probeController.signal,
				webSocketFactory: deps.webSocketFactory,
				treatAsUnavailable: [failed.adapter],
				shouldCommit: isOriginSessionCurrent,
			});
		} catch {
			resolved = null;
		} finally {
			clearTimeout(probeTimer);
			if (activeControllers.get(requestId) === probeController) {
				activeControllers.delete(requestId);
			}
			registerVivariCancelHandler(null);
		}

		if (probeController.signal.aborted && !probeTimedOut) {
			// Cancelled by the user while probing: same terminal state as a
			// cancelled stream (no error bubble).
			recordVivariSessionEvent({
				kind: "stderr",
				summary: t("localBridge.requestCancelled"),
			});
			setVivariSessionState({
				status: "idle",
				activeRequestId: null,
				lastEventAt: Date.now(),
			});
			return;
		}
		if (!isOriginSessionCurrent()) {
			emitResponse({
				type: "error",
				requestId,
				code: "local_bridge_unpaired",
				message: "Local bridge session changed; please retry",
			});
			return;
		}
		if (!resolved || resolved.adapter === failed.adapter) {
			failed.emitOriginalError();
			return;
		}
		recordVivariSessionEvent({
			kind: "command",
			summary: t("localBridge.statusAdapterAutoSwitched", {
				from: failed.adapter,
				to: resolved.adapter,
			}),
		});
		const retryOutcome: StreamAttemptOutcome = {};
		await runStreamAttempt(requestId, parsed, retryOutcome, resolved.adapter);
		if (
			retryOutcome.retryAdapterMissing &&
			resolved.changed &&
			isOriginSessionCurrent()
		) {
			// The fallback is "missing" too (e.g. a spawn ENOENT from a missing
			// workspace cwd): undo the switch so adapters do not flip-flop on
			// every turn. Skipped when the user picked another adapter meanwhile.
			const latest = loadLocalBridgeConfig();
			if (latest.adapter === resolved.adapter) {
				saveLocalBridgeConfig({
					...latest,
					adapter: preSwitch.adapter,
					model: preSwitch.model,
				});
			}
		}
	}

	function cancelStream(requestId: string): void {
		const controller = activeControllers.get(requestId);
		if (controller) {
			controller.abort();
			activeControllers.delete(requestId);
		}
		let cfg: LocalBridgeConfig;
		let token: string | null;
		let root: string;
		let abortFetch: typeof fetch;
		try {
			cfg = getConfig();
			token = getToken(cfg);
			if (!token) return;
			root = normalizeBaseUrl(cfg.baseUrl);
			abortFetch = resolveBridgeFetch(fetchImpl, {
				config: cfg,
				token,
				webSocketFactory: deps.webSocketFactory,
			});
		} catch {
			return;
		}
		void abortFetch(`${root}/v1/chat/abort`, {
			method: "POST",
			headers: {
				Authorization: `Bearer ${token}`,
				"Content-Type": "application/json",
			},
			body: JSON.stringify({ requestId }),
		}).catch(() => {
			// best-effort server-side abort
		});
	}

	return {
		sendLine(line: string): void {
			let parsed: Record<string, unknown> | null = null;
			try {
				const raw: unknown = JSON.parse(line);
				if (raw && typeof raw === "object" && !Array.isArray(raw)) {
					parsed = raw as Record<string, unknown>;
				}
			} catch {
				return;
			}
			if (!parsed) return;

			const type = parsed.type;
			const requestId =
				typeof parsed.requestId === "string" && parsed.requestId.trim().length > 0
					? parsed.requestId.trim()
					: "";

			if (type === "chat_request" && requestId) {
				void runStream(requestId, parsed);
			} else if (type === "cancel_stream" && requestId) {
				cancelStream(requestId);
			} else if (type === "reset_session" || type === "clear_history") {
				sessionIdsByAdapter.clear();
			}
		},
	};
}

export async function fetchLocalBridgeHardware(
	baseUrl?: string,
	fetchImpl: typeof fetch = fetch,
): Promise<LocalBridgeHardwareInfo | null> {
	const cfg = loadLocalBridgeConfig();
	const root = normalizeBaseUrl(baseUrl ?? cfg.baseUrl);
	const targetKey = getLocalBridgeTargetKey({ ...cfg, baseUrl: root });
	const token = getLocalBridgeToken(targetKey);
	if (!token) return null;
	try {
		const effectiveFetch = resolveBridgeFetch(fetchImpl, { config: cfg, token });
		const res = await effectiveFetch(`${root}/v1/hardware`, {
			method: "GET",
			headers: {
				Authorization: `Bearer ${token}`,
				Accept: "application/json",
			},
		});
		if (!res.ok) return null;
		const data = (await res.json()) as Partial<LocalBridgeHardwareInfo>;
		const gpus = Array.isArray(data.gpus) ? data.gpus : [];
		return {
			gpus,
			gpuCount: typeof data.gpuCount === "number" ? data.gpuCount : gpus.length,
			voiceEngine: data.voiceEngine ?? {
				reachable: false,
				ttsReady: false,
				url: "http://127.0.0.1:8910",
			},
		};
	} catch {
		return null;
	}
}

export async function synthesizeViaLocalBridgeVoice(
	params: {
		input: string;
		voice?: string;
		model?: string;
		refAudioBase64?: string;
		refAudioUrl?: string;
		gpuIndex?: number;
		signal?: AbortSignal;
	},
	opts?: { baseUrl?: string; fetchImpl?: typeof fetch },
): Promise<Blob> {
	const cfg = loadLocalBridgeConfig();
	const effectiveCfg = opts?.baseUrl ? { ...cfg, baseUrl: opts.baseUrl } : cfg;
	const token = getLocalBridgeToken(getLocalBridgeTargetKey(effectiveCfg));
	if (!token) {
		throw new Error("local_bridge_unpaired");
	}
	const root = normalizeBaseUrl(opts?.baseUrl ?? cfg.baseUrl);
	const fetchFn = resolveBridgeFetch(opts?.fetchImpl ?? fetch, { config: cfg, token });
	const res = await fetchFn(`${root}/v1/voice/speech`, {
		method: "POST",
		headers: {
			Authorization: `Bearer ${token}`,
			"Content-Type": "application/json",
		},
		body: JSON.stringify({
			input: params.input,
			voice: params.voice ?? "default",
			model: params.model ?? VOXCPM2_TTS_MODEL_ID,
			response_format: "wav",
			ref_audio_base64: params.refAudioBase64,
			ref_audio_url: params.refAudioUrl,
			gpu_index: params.gpuIndex ?? cfg.voiceGpuIndex,
		}),
		signal: params.signal,
	});
	if (!res.ok) {
		throw new Error(`local_bridge_voice_http_${res.status}`);
	}
	return await res.blob();
}

export type ManagedLocalLlmTier = "8gb_fallback" | "12_16gb" | "24gb_plus";

export type ManagedLocalLlmPhase =
	| "idle"
	| "downloading"
	| "starting"
	| "ready"
	| "stopping"
	| "error";

export interface ManagedLocalLlmDownloadProgress {
	artifact: string;
	bytesDownloaded: number;
	totalBytes: number | null;
	percent: number | null;
	bytesPerSec?: number;
	etaSec?: number | null;
}

export interface ManagedLocalLlmStatus {
	phase: ManagedLocalLlmPhase;
	activeModelId: string | null;
	activeAlias: string | null;
	endpoint: string | null;
	port: number | null;
	gpuIndex: number | null;
	pid: number | null;
	downloadProgress: ManagedLocalLlmDownloadProgress | null;
	lastError: string | null;
}

export interface ManagedLocalLlmCatalogItem {
	id: string;
	alias: string;
	label: string;
	tier: ManagedLocalLlmTier;
	defaultForTier?: boolean;
	minFreeVramMb: number;
	minTotalVramMb: number;
	minSystemRamGb: number;
	multimodal?: boolean;
	speculativeDflash?: boolean;
	numCtx: number;
	summary: string;
	installed: boolean;
	totalBytes?: number;
	fitsGpu?: boolean;
	gpuWarning?: string | null;
}

export interface ManagedLocalLlmDetectedGpu {
	index: number;
	name: string;
	memoryTotalMb?: number;
	memoryFreeMb?: number;
	memoryUsedMb?: number;
}

export interface ManagedLocalLlmCatalogResponse {
	catalogVersion: string;
	catalogSource?: string;
	updatedAt?: string;
	catalogUrl?: string | null;
	recommendedTier?: ManagedLocalLlmTier | null;
	recommendedModelId?: string | null;
	detectedGpus?: ManagedLocalLlmDetectedGpu[];
	models: ManagedLocalLlmCatalogItem[];
}

export function normalizeManagedCatalogItem(
	raw: unknown,
): ManagedLocalLlmCatalogItem {
	const obj = (raw && typeof raw === "object" ? raw : {}) as Record<
		string,
		unknown
	>;
	const spec =
		obj.spec && typeof obj.spec === "object"
			? (obj.spec as Record<string, unknown>)
			: obj;

	let totalBytes: number | undefined;
	if (typeof obj.totalBytes === "number" && Number.isFinite(obj.totalBytes)) {
		totalBytes = obj.totalBytes;
	} else {
		const artifacts = Array.isArray(spec.artifacts) ? spec.artifacts : [];
		const expectedSum = artifacts.reduce<number>((sum, art) => {
			if (art && typeof art === "object") {
				const eb = (art as Record<string, unknown>).expectedBytes;
				if (typeof eb === "number" && Number.isFinite(eb) && eb > 0) {
					return sum + eb;
				}
			}
			return sum;
		}, 0);
		if (expectedSum > 0) {
			totalBytes = expectedSum;
		} else if (
			typeof obj.totalBytesOnDisk === "number" &&
			Number.isFinite(obj.totalBytesOnDisk) &&
			obj.totalBytesOnDisk > 0
		) {
			totalBytes = obj.totalBytesOnDisk;
		}
	}

	const fitsGpu =
		typeof obj.fitsGpu === "boolean" ? obj.fitsGpu : undefined;
	const gpuWarning =
		typeof obj.gpuWarning === "string" || obj.gpuWarning === null
			? obj.gpuWarning
			: undefined;

	return {
		id: typeof spec.id === "string" ? spec.id : "",
		alias: typeof spec.alias === "string" ? spec.alias : "",
		label: typeof spec.label === "string" ? spec.label : "",
		tier: (typeof spec.tier === "string"
			? spec.tier
			: "8gb_fallback") as ManagedLocalLlmTier,
		...(typeof spec.defaultForTier === "boolean"
			? { defaultForTier: spec.defaultForTier }
			: {}),
		minFreeVramMb:
			typeof spec.minFreeVramMb === "number"
				? spec.minFreeVramMb
				: typeof obj.minFreeVramMb === "number"
					? obj.minFreeVramMb
					: 0,
		minTotalVramMb:
			typeof spec.minTotalVramMb === "number" ? spec.minTotalVramMb : 0,
		minSystemRamGb:
			typeof spec.minSystemRamGb === "number" ? spec.minSystemRamGb : 0,
		...(typeof spec.multimodal === "boolean"
			? { multimodal: spec.multimodal }
			: {}),
		...(typeof spec.speculativeDflash === "boolean"
			? { speculativeDflash: spec.speculativeDflash }
			: {}),
		numCtx: typeof spec.numCtx === "number" ? spec.numCtx : 8192,
		summary: typeof spec.summary === "string" ? spec.summary : "",
		installed: Boolean(obj.installed),
		...(totalBytes !== undefined ? { totalBytes } : {}),
		...(fitsGpu !== undefined ? { fitsGpu } : {}),
		...(gpuWarning !== undefined ? { gpuWarning } : {}),
	};
}

function normalizeManagedErrorString(rawErr: unknown): string | null {
	if (typeof rawErr === "string") {
		return rawErr || null;
	}
	if (rawErr && typeof rawErr === "object") {
		const errObj = rawErr as Record<string, unknown>;
		if (typeof errObj.message === "string" && errObj.message.length > 0) {
			return errObj.message;
		}
		if (typeof errObj.code === "string" && errObj.code.length > 0) {
			return errObj.code;
		}
	}
	return null;
}

export function normalizeManagedStatus(raw: unknown): ManagedLocalLlmStatus {
	const outer = (raw && typeof raw === "object" ? raw : {}) as Record<
		string,
		unknown
	>;
	const s = (
		outer.status && typeof outer.status === "object" ? outer.status : outer
	) as Record<string, unknown>;

	let downloadProgress: ManagedLocalLlmDownloadProgress | null = null;
	if (s.downloadProgress && typeof s.downloadProgress === "object") {
		const dp = s.downloadProgress as Record<string, unknown>;
		const artifact =
			typeof dp.artifact === "string"
				? dp.artifact
				: typeof dp.filename === "string"
					? dp.filename
					: "";
		const bytesDownloaded =
			typeof dp.bytesDownloaded === "number"
				? dp.bytesDownloaded
				: typeof dp.downloadedBytes === "number"
					? dp.downloadedBytes
					: 0;
		const totalBytes = typeof dp.totalBytes === "number" ? dp.totalBytes : null;
		const percent = typeof dp.percent === "number" ? dp.percent : null;
		const bytesPerSec =
			typeof dp.bytesPerSec === "number" ? dp.bytesPerSec : undefined;
		const etaSec =
			typeof dp.etaSec === "number" || dp.etaSec === null
				? dp.etaSec
				: undefined;
		downloadProgress = {
			artifact,
			bytesDownloaded,
			totalBytes,
			percent,
			...(bytesPerSec !== undefined ? { bytesPerSec } : {}),
			...(etaSec !== undefined ? { etaSec } : {}),
		};
	}

	return {
		phase: (typeof s.phase === "string"
			? s.phase
			: "idle") as ManagedLocalLlmPhase,
		activeModelId: typeof s.activeModelId === "string" ? s.activeModelId : null,
		activeAlias: typeof s.activeAlias === "string" ? s.activeAlias : null,
		endpoint: typeof s.endpoint === "string" ? s.endpoint : null,
		port: typeof s.port === "number" ? s.port : null,
		gpuIndex: typeof s.gpuIndex === "number" ? s.gpuIndex : null,
		pid: typeof s.pid === "number" ? s.pid : null,
		downloadProgress,
		lastError: normalizeManagedErrorString(s.lastError),
	};
}

export async function fetchManagedLocalLlmCatalog(
	baseUrl?: string,
	opts?: {
		refresh?: boolean;
		token?: string | null;
		fetchImpl?: typeof fetch;
		signal?: AbortSignal;
	},
): Promise<
	| { ok: true; supported: true; data: ManagedLocalLlmCatalogResponse }
	| { ok: false; supported: boolean; error?: string }
> {
	const cfg = loadLocalBridgeConfig();
	const effectiveCfg = baseUrl ? { ...cfg, baseUrl } : cfg;
	const token =
		opts?.token ?? getLocalBridgeToken(getLocalBridgeTargetKey(effectiveCfg));
	if (!token) {
		return { ok: false, supported: true, error: "local_bridge_unpaired" };
	}
	const root = normalizeBaseUrl(baseUrl ?? cfg.baseUrl);
	const suffix = opts?.refresh ? "?refresh=1" : "";
	try {
		const fetchFn = resolveBridgeFetch(opts?.fetchImpl ?? fetch, {
			config: cfg,
			token,
		});
		const res = await fetchFn(
			`${root}/v1/local-llm/managed/catalog${suffix}`,
			{
				method: "GET",
				headers: {
					Authorization: `Bearer ${token}`,
					Accept: "application/json",
				},
				signal: opts?.signal,
			},
		);
		if (res.status === 404 || res.status === 501) {
			return { ok: false, supported: false };
		}
		if (!res.ok) {
			return {
				ok: false,
				supported: true,
				error: `managed_catalog_http_${res.status}`,
			};
		}
		const data = (await res.json()) as ManagedLocalLlmCatalogResponse;
		return {
			ok: true,
			supported: true,
			data: {
				...data,
				models: Array.isArray(data.models)
					? data.models.map(normalizeManagedCatalogItem)
					: [],
			},
		};
	} catch (err) {
		return {
			ok: false,
			supported: true,
			error: err instanceof Error ? err.message : "managed_catalog_error",
		};
	}
}

export async function fetchManagedLocalLlmStatus(
	baseUrl?: string,
	opts?: {
		token?: string | null;
		fetchImpl?: typeof fetch;
		signal?: AbortSignal;
	},
): Promise<
	| { ok: true; supported: true; status: ManagedLocalLlmStatus }
	| { ok: false; supported: boolean; error?: string }
> {
	const cfg = loadLocalBridgeConfig();
	const effectiveCfg = baseUrl ? { ...cfg, baseUrl } : cfg;
	const token =
		opts?.token ?? getLocalBridgeToken(getLocalBridgeTargetKey(effectiveCfg));
	if (!token) {
		return { ok: false, supported: true, error: "local_bridge_unpaired" };
	}
	const root = normalizeBaseUrl(baseUrl ?? cfg.baseUrl);
	try {
		const fetchFn = resolveBridgeFetch(opts?.fetchImpl ?? fetch, {
			config: cfg,
			token,
		});
		const res = await fetchFn(`${root}/v1/local-llm/managed/status`, {
			method: "GET",
			headers: {
				Authorization: `Bearer ${token}`,
				Accept: "application/json",
			},
			signal: opts?.signal,
		});
		if (res.status === 404 || res.status === 501) {
			return { ok: false, supported: false };
		}
		if (!res.ok) {
			return {
				ok: false,
				supported: true,
				error: `managed_status_http_${res.status}`,
			};
		}
		const raw = (await res.json()) as unknown;
		return { ok: true, supported: true, status: normalizeManagedStatus(raw) };
	} catch (err) {
		return {
			ok: false,
			supported: true,
			error: err instanceof Error ? err.message : "managed_status_error",
		};
	}
}

async function postManagedLocalLlmAction(
	path: string,
	body: Record<string, unknown> | undefined,
	opts?: {
		baseUrl?: string;
		token?: string | null;
		fetchImpl?: typeof fetch;
	},
): Promise<{ ok: boolean; status?: ManagedLocalLlmStatus; error?: string }> {
	const cfg = loadLocalBridgeConfig();
	const effectiveCfg = opts?.baseUrl ? { ...cfg, baseUrl: opts.baseUrl } : cfg;
	const token =
		opts?.token ?? getLocalBridgeToken(getLocalBridgeTargetKey(effectiveCfg));
	if (!token) {
		return { ok: false, error: "local_bridge_unpaired" };
	}
	const root = normalizeBaseUrl(opts?.baseUrl ?? cfg.baseUrl);
	try {
		const fetchFn = resolveBridgeFetch(opts?.fetchImpl ?? fetch, {
			config: cfg,
			token,
		});
		const res = await fetchFn(`${root}${path}`, {
			method: "POST",
			headers: {
				Authorization: `Bearer ${token}`,
				"Content-Type": "application/json",
				Accept: "application/json",
			},
			body: body ? JSON.stringify(body) : undefined,
		});
		const payload = (await res.json().catch(() => ({}))) as {
			status?: unknown;
			error?: unknown;
			phase?: unknown;
		};
		const hasStatus =
			(payload.status && typeof payload.status === "object") ||
			typeof payload.phase === "string";
		const status = hasStatus ? normalizeManagedStatus(payload) : undefined;
		if (!res.ok) {
			const errStr =
				normalizeManagedErrorString(payload.error) ??
				`managed_action_http_${res.status}`;
			return {
				ok: false,
				status,
				error: errStr,
			};
		}
		return { ok: true, status };
	} catch (err) {
		return {
			ok: false,
			error: err instanceof Error ? err.message : "managed_action_error",
		};
	}
}

export async function startManagedLocalLlm(
	modelId: string,
	opts?: {
		baseUrl?: string;
		gpuIndex?: number;
		ctxOverride?: number;
		token?: string | null;
		fetchImpl?: typeof fetch;
	},
): Promise<{ ok: boolean; status?: ManagedLocalLlmStatus; error?: string }> {
	return postManagedLocalLlmAction(
		"/v1/local-llm/managed/start",
		{
			modelId,
			...(opts?.gpuIndex !== undefined ? { gpuIndex: opts.gpuIndex } : {}),
			...(opts?.ctxOverride !== undefined
				? { ctxOverride: opts.ctxOverride }
				: {}),
		},
		opts,
	);
}

export async function stopManagedLocalLlm(opts?: {
	baseUrl?: string;
	token?: string | null;
	fetchImpl?: typeof fetch;
}): Promise<{ ok: boolean; status?: ManagedLocalLlmStatus; error?: string }> {
	return postManagedLocalLlmAction(
		"/v1/local-llm/managed/stop",
		undefined,
		opts,
	);
}

export async function cancelManagedLocalLlmDownload(opts?: {
	baseUrl?: string;
	token?: string | null;
	fetchImpl?: typeof fetch;
}): Promise<{ ok: boolean; status?: ManagedLocalLlmStatus; error?: string }> {
	return postManagedLocalLlmAction(
		"/v1/local-llm/managed/cancel",
		undefined,
		opts,
	);
}

export async function deleteManagedLocalLlmModel(
	modelId: string,
	opts?: {
		baseUrl?: string;
		token?: string | null;
		fetchImpl?: typeof fetch;
	},
): Promise<{
	ok: boolean;
	supported: boolean;
	deletedFiles?: string[];
	freedBytes?: number;
	status?: ManagedLocalLlmStatus;
	error?: string;
}> {
	const cfg = loadLocalBridgeConfig();
	const effectiveCfg = opts?.baseUrl ? { ...cfg, baseUrl: opts.baseUrl } : cfg;
	const token =
		opts?.token ?? getLocalBridgeToken(getLocalBridgeTargetKey(effectiveCfg));
	if (!token) {
		return { ok: false, supported: true, error: "local_bridge_unpaired" };
	}
	const root = normalizeBaseUrl(opts?.baseUrl ?? cfg.baseUrl);
	try {
		const fetchFn = resolveBridgeFetch(opts?.fetchImpl ?? fetch, {
			config: cfg,
			token,
		});
		const res = await fetchFn(`${root}/v1/local-llm/managed/delete`, {
			method: "POST",
			headers: {
				Authorization: `Bearer ${token}`,
				"Content-Type": "application/json",
				Accept: "application/json",
			},
			body: JSON.stringify({ modelId }),
		});
		const rawText = await res.text().catch(() => "");
		let payload: {
			status?: unknown;
			error?: unknown;
			phase?: unknown;
			deletedFiles?: unknown;
			freedBytes?: unknown;
		} = {};
		let parsedJson = false;
		if (rawText.trim()) {
			try {
				const parsed = JSON.parse(rawText) as unknown;
				if (parsed && typeof parsed === "object") {
					payload = parsed as typeof payload;
					parsedJson = true;
				}
			} catch {
				parsedJson = false;
			}
		}
		const errStr = normalizeManagedErrorString(payload.error);
		if (
			res.status === 501 ||
			(res.status === 404 &&
				(!parsedJson || !errStr || errStr === "not_found"))
		) {
			return { ok: false, supported: false, error: "delete_unsupported" };
		}
		const hasStatus =
			(payload.status && typeof payload.status === "object") ||
			typeof payload.phase === "string";
		const status = hasStatus ? normalizeManagedStatus(payload) : undefined;
		if (!res.ok) {
			return {
				ok: false,
				supported: true,
				status,
				error: errStr ?? `managed_action_http_${res.status}`,
			};
		}
		return {
			ok: true,
			supported: true,
			status,
			deletedFiles: Array.isArray(payload.deletedFiles)
				? payload.deletedFiles.filter((f): f is string => typeof f === "string")
				: undefined,
			freedBytes:
				typeof payload.freedBytes === "number" ? payload.freedBytes : undefined,
		};
	} catch (err) {
		return {
			ok: false,
			supported: true,
			error: err instanceof Error ? err.message : "managed_action_error",
		};
	}
}

function escapeDisplayRegExp(value: string): string {
	return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

const MAX_SAFE_BRIDGE_DISPLAY_NAME_LEN = 128;

const DISPLAY_SECRET_COMPOUND_KEY =
	"[A-Za-z0-9_-]*(?:api[_-]?key|secret|token|password|passwd|private[_-]?key|access[_-]?key|auth[_-]?(?:key|header)|authorization|set-cookie|cookie|credential|pairing[_-]?code|approval[_-]?code|bootstrap[_-]?code|session[_-]?id|jwt|naia_ctrl|x-naia-[\\w-]+)[A-Za-z0-9_-]*";

const QUOTED_SENSITIVE_OS_PATH_RE =
	/"(?:[a-zA-Z]:[\\/]|\/(?:home|Users|root|etc|var|tmp|private|opt|srv|mnt)\/)(?:\\.|[^"\\\r\n])*(?:"|$)|'(?:[a-zA-Z]:[\\/]|\/(?:home|Users|root|etc|var|tmp|private|opt|srv|mnt)\/)(?:\\.|[^'\\\r\n])*(?:'|$)/gi;
const WRAPPED_SENSITIVE_OS_PATH_RE =
	/\(\s*(?:[a-zA-Z]:[\\/]|\/(?:home|Users|root|etc|var|tmp|private|opt|srv|mnt)\/)(?:[^()\r\n]|\([^()\r\n]*\))*\s*\)|\[\s*(?:[a-zA-Z]:[\\/]|\/(?:home|Users|root|etc|var|tmp|private|opt|srv|mnt)\/)(?:[^[\]\r\n]|\[[^[\]\r\n]*\])*\s*\]/gi;
const UNQUOTED_SENSITIVE_OS_PATH_RE = new RegExp(
	`(?:^|(?<=[\\s([{"'=,:]))(?:[a-zA-Z]:[\\\\/]|\\/(?:home|Users|root|etc|var|tmp|private|opt|srv|mnt)\\/)(?:\\{[^}\\r\\n]*\\}|"[^"\\r\\n]*"|'(?:[^'\\r\\n]*)'|(?!["}\\r\\n]|[,;]\\s*["']?${DISPLAY_SECRET_COMPOUND_KEY}["']?\\s*[=:])[^\\r\\n]|\\}(?=[\\\\/]))*`,
	"gi",
);

const DISPLAY_SECRET_STRING_PATTERNS: ReadonlyArray<readonly [RegExp, string]> = [
	[
		new RegExp(
			`(["']?)\\b(${DISPLAY_SECRET_COMPOUND_KEY})\\1(\\s*[=:]\\s*)(?:"(?:\\\\.|[^"\\\\])*"|'(?:\\\\.|[^'\\\\])*'|"(?:\\\\.|[^"\\\\])*$|'(?:\\\\.|[^'\\\\])*$)`,
			"gi",
		),
		"$1$2$1$3[REDACTED]",
	],
	[
		/(["']?)\b([A-Za-z0-9_-]*(?:set-cookie|cookie)[A-Za-z0-9_-]*)\1(\s*[=:]\s*)(?!\s*\[REDACTED\])(?:"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|"(?:\\.|[^"\\])*$|'(?:\\.|[^'\\])*$|[^\r\n,}])+/gi,
		"$1$2$1$3[REDACTED]",
	],
	[
		new RegExp(
			`(["']?)\\b([A-Za-z0-9_-]*(?:authorization|auth[_-]?header)[A-Za-z0-9_-]*)\\1(\\s*[=:]\\s*)(?!\\s*["']?Bearer\\s)(?!\\s*\\[REDACTED\\])(?:"(?:\\\\.|[^"\\\\])*"|'(?:\\\\.|[^'\\\\])*'|"(?:\\\\.|[^"\\\\])*$|'(?:\\\\.|[^'\\\\])*$|(?!,\\s*["']?${DISPLAY_SECRET_COMPOUND_KEY}["']?\\s*[=:])[^\\r\\n;}\\])])+`,
			"gi",
		),
		"$1$2$1$3[REDACTED]",
	],
	[
		new RegExp(
			`(["']?)\\b(${DISPLAY_SECRET_COMPOUND_KEY})\\1(\\s*[=:]\\s*)(?!\\s*\\[REDACTED\\])(?:\\[REDACTED\\]|[^\\s&,;)\\]}"'])+`,
			"gi",
		),
		"$1$2$1$3[REDACTED]",
	],
	[/\bBearer\s+[A-Za-z0-9._~+/=-]+/gi, "Bearer [REDACTED]"],
	[/\b(?:sk|pk|rk)-(?:live|test|ant|proj)?[-_A-Za-z0-9]{10,}/g, "[REDACTED_KEY]"],
	[
		/\b(?:AIza[0-9A-Za-z_-]{20,}|gh[pousr]_[A-Za-z0-9]{20,}|AKIA[0-9A-Z]{16}|xox[baprs]-[A-Za-z0-9-]{10,}|naia_[A-Za-z0-9_-]{12,}|nat_[A-Za-z0-9_-]{12,})\b/g,
		"[REDACTED_KEY]",
	],
];

function redactDisplaySecretString(input: string): string {
	let result = input;
	for (const [pattern, replacement] of DISPLAY_SECRET_STRING_PATTERNS) {
		result = result.replace(pattern, replacement);
	}
	return result;
}

/**
 * Centralized display-name sanitizer for Bridge device labels across UI lists.
 * Mirrors packages/naia-bridge/src/display-name-sanitizer.ts identically:
 * strips credential-like tokens, raw endpoint URLs (including bracketed IPv6
 * and ssh://), IPv6/IPv4/loopback/host:port literals, standalone or attached
 * ports, mid-string OS paths, embedded/concatenated `br_...` tokens, and exact
 * bridge/token identifiers, and redacts secret assignments & token prefixes.
 */
export function formatSafeBridgeDisplayName(
	deviceName: string | null | undefined,
	identifier: string | null | undefined,
	unnamedLabel: string,
): string {
	if (typeof deviceName !== "string") return unnamedLabel;
	const normalizedWhitespace = deviceName.replace(/[\t\r\n]+/g, " ");
	// biome-ignore lint/suspicious/noControlCharactersInRegex: strip remaining non-printable ASCII control characters
	const stripped = normalizedWhitespace
		.replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, "")
		.trim();
	const trimmedId = (identifier ?? "").trim();
	if (!stripped) return unnamedLabel;
	if (
		/-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/i.test(deviceName) ||
		/-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/i.test(stripped) ||
		/\bBearer\s+\S+/i.test(deviceName) ||
		/\bBearer\s+\S+/i.test(stripped) ||
		/\bsk-[A-Za-z0-9_-]{8,}/.test(deviceName) ||
		/\bsk-[A-Za-z0-9_-]{8,}/.test(stripped) ||
		/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/.test(deviceName) ||
		/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/.test(stripped) ||
		/^[a-zA-Z]:[\\/]/.test(stripped) ||
		/^\/(?:home|Users|root|etc|var|tmp|private|opt|srv|mnt)\//i.test(stripped)
	) {
		return unnamedLabel;
	}
	if (trimmedId && stripped.toLowerCase() === trimmedId.toLowerCase()) {
		return unnamedLabel;
	}
	const escapedId = trimmedId ? escapeDisplayRegExp(trimmedId) : "";
	let cleaned = stripped
		.replace(
			/\b[a-z][a-z0-9+.-]{1,15}:\/\/(?:\[[^\s\]"'{}<>,]+\]|[^\s)\]"'{}<>,])+/gi,
			" ",
		)
		.replace(/\[[0-9a-fA-F]*:[0-9a-fA-F:]+\](?::\d{1,5})?/g, " ")
		.replace(/\b(?:\d{1,3}\.){3}\d{1,3}(?::\d{1,5})?\b/g, " ")
		.replace(/\blocalhost(?::\d{1,5})?\b/gi, " ")
		.replace(
			/\b[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+:\d{1,5}\b/gi,
			" ",
		)
		.replace(/(?<!:):\d{1,5}\b/g, "")
		.replace(QUOTED_SENSITIVE_OS_PATH_RE, " ")
		.replace(WRAPPED_SENSITIVE_OS_PATH_RE, " ")
		.replace(UNQUOTED_SENSITIVE_OS_PATH_RE, " ");
	cleaned = redactDisplaySecretString(cleaned);
	cleaned = cleaned
		.replace(/\(\s*br_[A-Za-z0-9_-]+\s*\)/gi, " ")
		.replace(/\[\s*br_[A-Za-z0-9_-]+\s*\]/gi, " ");
	if (escapedId) {
		cleaned = cleaned
			.replace(new RegExp(`\\(\\s*${escapedId}\\s*\\)`, "gi"), " ")
			.replace(new RegExp(`\\[\\s*${escapedId}\\s*\\]`, "gi"), " ");
		cleaned =
			trimmedId.length >= 4
				? cleaned.replace(new RegExp(escapedId, "gi"), " ")
				: cleaned.replace(
						new RegExp(`(?<![A-Za-z0-9])${escapedId}(?![A-Za-z0-9])`, "gi"),
						" ",
					);
	}
	cleaned = cleaned
		.replace(/br_[A-Za-z0-9_-]{6,}/gi, " ")
		.replace(/(?<![A-Za-z0-9])br_[A-Za-z0-9_-]+(?![A-Za-z0-9_-])/gi, " ");
	cleaned = cleaned
		.replace(/\(\s*[\s\-–—:|/·,_.;!?]*\)/g, " ")
		.replace(/\[\s*[\s\-–—:|/·,_.;!?]*\]/g, " ")
		.replace(/\s{2,}/g, " ")
		.replace(/^[\s\-–—:|/·,_.;!?]+|[\s\-–—:|/·,_.;!?[(]+$/g, "")
		.trim();
	if (
		!cleaned ||
		(trimmedId && cleaned.toLowerCase() === trimmedId.toLowerCase())
	) {
		return unnamedLabel;
	}
	return cleaned.slice(0, MAX_SAFE_BRIDGE_DISPLAY_NAME_LEN);
}

export type { LocalBridgeHashDiscovery } from "./local-bridge-hash";
export {
	bootstrapLocalBridgeHashDiscovery,
	consumeLocalBridgeHashDiscovery,
	hasPendingLocalBridgeHashDiscovery,
	parseLoopbackBridgeBaseUrl,
	peekPendingLocalBridgeHashDiscovery,
	resetPendingLocalBridgeHashDiscoveryForTests,
	takePendingLocalBridgeHashDiscovery,
} from "./local-bridge-hash";
