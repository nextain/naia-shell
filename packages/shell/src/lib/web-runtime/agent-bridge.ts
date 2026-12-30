import { createAgentWorker } from "virtual:naia-agent-worker";
import { invoke } from "@tauri-apps/api/core";
import { useAvatarStore } from "../../stores/avatar";
import { getStoredLocalSessionId, useChatStore } from "../../stores/chat";
import { bgmPlayback } from "../bgm-playback";
import { Logger } from "../logger";
import { emitModelDownloadEvent } from "../telemetry/ui-click-tracker";
import { emitWebEvent } from "./event-bus";
import { registerOpfsAccountSessionHandler } from "./opfs-account-session-bus";
import { isDesktopWebCore, isNarrowPortraitScreen } from "./web-assets";
import { type WebFs, getWebFs, registerMasAdkWebFsRuntime } from "./web-fs";
import {
	errorKindFromEngineErrorName,
	getWebModelStatus,
	setWebModelStatus,
} from "./web-model-status";
import {
	appendWebConversationMessages,
	resolveWebConversationsDir,
} from "./web-workspace-commands";
import "./local-bridge-shell-tools";
import {
	type WebRadioDj,
	createWebRadioDj,
	generateDjLineViaChat,
} from "./web-radio-dj";
import {
	WEB_LLM_DEFAULT_PROFILE,
	contextWindowForWebLlmProfile,
	isWebLlmModelId,
	isWebLlmProfile,
	type WebLlmModelId,
	type WebLlmProfile,
} from "./webllm-model";
import { isKioskDemo } from "../kiosk-demo/flag";
import { getAdkPath, registerMasAdkSnapshotSync } from "../adk-store";
import { loadConfig } from "../config";
import {
	getWebAuthKey,
	getWebAuthenticatedUserId,
	recoverWebAuthOn401,
} from "./web-auth";
import {
	createDefaultBridgeApprovalHandler,
	createLocalBridgeAgent,
	decideLocalBridgeApproval,
	getLocalBridgeTargetKey,
	getLocalBridgeToken,
	loadLocalBridgeConfig,
	onLocalBridgeTokenCleared,
	onLocalBridgeTokenSet,
} from "./local-bridge-client";
import {
	LOCAL_BRIDGE_APPROVAL_SESSION_ID,
	getSharedChatCodeApprovalManager,
} from "./chat-code-approval";
import { createLocalBridgeWebFs } from "./local-bridge-fs";
import {
	createWebChatEngineRouter,
	getLocalBridgeAgent,
	getVivariCodexBridge,
	getWebChatEngine,
	setLocalBridgeAgent,
} from "./web-engine-select";
import { setLocalBridgeWebFs } from "./web-fs";
import { refreshAdkSpaceOnFsSwitch } from "./local-bridge-fs-refresh";
import {
	getVivariSessionSnapshot,
	recordVivariSessionEvent,
	sanitizeVivariMonitorText,
	setVivariSessionState,
} from "./vivari-session-monitor";

const UNAUTHORIZED_ERROR_RE = /\b401\b|unauthorized|PROVIDER_AUTH_EXPIRED/i;
const FINISH_PERSIST_TIMEOUT_MS = 1_500;
const TRACE_PREVIEW_MAX_LEN = 140;
const TRACE_THINKING_FLUSH_MIN_SENTENCE_LEN = 24;
const TRACE_THINKING_FLUSH_MAX_LEN = 160;
const TRACE_SECRET_KV_RE =
	/\b(api[_-]?key|token|secret|password|authorization)\s*[:=]\s*([^\s,;"']+)/gi;

function sanitizeTracePreview(raw: string, maxLen = TRACE_PREVIEW_MAX_LEN): string {
	const kvMasked = raw.replace(TRACE_SECRET_KV_RE, "$1=[REDACTED]");
	return sanitizeVivariMonitorText(kvMasked, maxLen);
}

function parseToolArgsObject(raw: unknown): Record<string, unknown> | null {
	if (raw && typeof raw === "object" && !Array.isArray(raw)) {
		return raw as Record<string, unknown>;
	}
	if (typeof raw === "string" && raw.trim().startsWith("{")) {
		try {
			const parsed = JSON.parse(raw);
			if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
				return parsed as Record<string, unknown>;
			}
		} catch {
			return null;
		}
	}
	return null;
}

function formatToolCallSummary(
	toolName: string,
	chunk: { args?: unknown; arguments?: unknown; input?: unknown },
): string {
	const argsObj = parseToolArgsObject(
		chunk.args ?? chunk.arguments ?? chunk.input,
	);
	if (!argsObj) return `Tool call: ${toolName}`;

	const parts: string[] = [];
	const fromPath =
		typeof argsObj.fromPath === "string" ? argsObj.fromPath.trim() : "";
	const toPath = typeof argsObj.toPath === "string" ? argsObj.toPath.trim() : "";
	if (fromPath || toPath) {
		parts.push(
			`${sanitizeTracePreview(fromPath || "?", 60)} → ${sanitizeTracePreview(toPath || "?", 60)}`,
		);
	}
	for (const key of [
		"path",
		"filePath",
		"docPath",
		"outputPath",
		"query",
		"title",
		"url",
		"action",
	] as const) {
		const val = argsObj[key];
		if (typeof val === "string" && val.trim().length > 0) {
			parts.push(`${key}=${sanitizeTracePreview(val, 60)}`);
		}
	}
	if (typeof argsObj.content === "string") {
		parts.push(`content=${argsObj.content.length}B`);
	}
	if (parts.length === 0) return `Tool call: ${toolName}`;
	return `Tool call: ${toolName} (${sanitizeTracePreview(parts.join(", "), TRACE_PREVIEW_MAX_LEN)})`;
}

function extractToolResultText(raw: unknown): string {
	if (typeof raw === "string") return raw;
	if (raw === null || raw === undefined) return "";
	try {
		return JSON.stringify(raw);
	} catch {
		return String(raw);
	}
}

function formatToolResultSummary(
	toolName: string,
	chunk: {
		result?: unknown;
		output?: unknown;
		content?: unknown;
		error?: unknown;
		message?: unknown;
		isError?: unknown;
		success?: unknown;
	},
): string {
	const isErr =
		chunk.isError === true ||
		chunk.success === false ||
		(typeof chunk.error === "string" && chunk.error.trim().length > 0);
	const rawPreview = isErr
		? extractToolResultText(
				chunk.error ?? chunk.message ?? chunk.result ?? chunk.output ?? chunk.content,
			)
		: extractToolResultText(chunk.result ?? chunk.output ?? chunk.content);
	const preview = rawPreview ? sanitizeTracePreview(rawPreview, TRACE_PREVIEW_MAX_LEN) : "";
	const prefix = isErr ? `Tool result (error): ${toolName}` : `Tool result: ${toolName}`;
	return preview ? `${prefix} — ${preview}` : prefix;
}

function isUnauthorizedErrorChunk(chunk: {
	error?: unknown;
	message?: unknown;
	text?: unknown;
	code?: unknown;
	status?: unknown;
}): boolean {
	if (chunk.status === 401 || chunk.code === 401) return true;
	for (const field of [chunk.error, chunk.message, chunk.text, chunk.code]) {
		if (typeof field === "string" && UNAUTHORIZED_ERROR_RE.test(field)) {
			return true;
		}
	}
	return false;
}

export interface WorkerStagedTurnAttachmentItem {
	readonly localRef: string;
	readonly mimeType: "image/png" | "image/jpeg" | "image/webp";
	readonly dataBase64: string;
	readonly name?: string;
}

export interface WorkerLike {
	postMessage(message: unknown, transfer?: Transferable[]): void;
	terminate?(): void;
	addEventListener(
		type: string,
		listener: (ev: MessageEvent | ErrorEvent | unknown) => void,
	): void;
	openAccountSession?(
		accountId: string,
		secret: string,
	): Promise<{ ok: boolean } | unknown>;
	lockAccountSession?(accountId?: string): Promise<{ ok: boolean } | unknown>;
	wipeAccountSession?(
		accountId: string,
	): Promise<{ ok: boolean; wiped?: boolean } | unknown>;
	setLocalBridgeConfig?(
		config: WorkerLocalBridgeConfig | null,
	): void;
	stageTurnAttachments?(
		requestId: string,
		items: readonly WorkerStagedTurnAttachmentItem[],
	): void;
	clearTurnAttachments?(requestId: string): void;
}

export interface WorkerLocalBridgeConfig {
	baseUrl: string;
	token: string;
	transportMode?: "http" | "relay";
	relayUrl?: string;
	bridgeId?: string;
	llmGpuIndex?: number | null;
}

export interface SerializedAdkSnapshot {
	configText: string | null;
	rootFiles: string[];
	projects: { name: string; isDir: boolean }[] | null;
	agentsText?: string | null;
	personaText?: string | null;
	rulesText?: string | null;
	memoryText?: string | null;
	skills?: readonly { path: string; content: string }[];
}

const activeAccountSessionWorkers = new Set<WorkerLike>();
let pendingAccountSession: { accountId: string; secret: string } | null = null;
let pendingBridgeConfig: WorkerLocalBridgeConfig | null | undefined =
	undefined;
let pendingAdkSnapshot: SerializedAdkSnapshot | null | undefined = undefined;
const pendingStagedTurnAttachments = new Map<
	string,
	readonly WorkerStagedTurnAttachmentItem[]
>();
const MAX_PENDING_STAGED_TURNS = 8;

function pushStagedTurnAttachmentsToWorker(
	targetWorker: WorkerLike,
	requestId: string,
	items: readonly WorkerStagedTurnAttachmentItem[],
): void {
	try {
		if (typeof targetWorker.stageTurnAttachments === "function") {
			targetWorker.stageTurnAttachments(requestId, items);
		} else {
			targetWorker.postMessage({
				kind: "stage_turn_attachments",
				requestId,
				items,
			});
		}
	} catch {
		// best-effort
	}
}

function clearStagedTurnAttachmentsOnWorker(
	targetWorker: WorkerLike,
	requestId: string,
): void {
	try {
		if (typeof targetWorker.clearTurnAttachments === "function") {
			targetWorker.clearTurnAttachments(requestId);
		} else {
			targetWorker.postMessage({
				kind: "clear_turn_attachments",
				requestId,
			});
		}
	} catch {
		// best-effort
	}
}

/**
 * Stage prepared inline images out-of-band on the active agent worker so
 * `chat_request` JSON remains free of raw base64 while vision models still
 * receive full `image_url` data parts.
 */
export function stageTurnAttachments(
	requestId: string,
	items: readonly WorkerStagedTurnAttachmentItem[],
): void {
	const normalizedId = typeof requestId === "string" ? requestId.trim() : "";
	if (!normalizedId || !Array.isArray(items) || items.length === 0) return;
	if (activeAccountSessionWorkers.size === 0) {
		pendingStagedTurnAttachments.delete(normalizedId);
		pendingStagedTurnAttachments.set(normalizedId, items);
		while (pendingStagedTurnAttachments.size > MAX_PENDING_STAGED_TURNS) {
			const oldest = pendingStagedTurnAttachments.keys().next().value;
			if (oldest === undefined) break;
			pendingStagedTurnAttachments.delete(oldest);
		}
		return;
	}
	for (const targetWorker of activeAccountSessionWorkers) {
		pushStagedTurnAttachmentsToWorker(targetWorker, normalizedId, items);
	}
}

/** Clear staged inline images for a cancelled or failed turn. */
export function clearTurnAttachments(requestId: string): void {
	const normalizedId = typeof requestId === "string" ? requestId.trim() : "";
	if (!normalizedId) return;
	pendingStagedTurnAttachments.delete(normalizedId);
	for (const targetWorker of activeAccountSessionWorkers) {
		clearStagedTurnAttachmentsOnWorker(targetWorker, normalizedId);
	}
}

const MAS_ADK_RPC_ALLOWED_METHODS = new Set([
	"memory_save_fact",
	"memory_search_facts",
	"knowledge_store_markdown",
	"knowledge_read_sources",
	"write_naia_knowledge_kb",
	"adk_read_file",
	"adk_write_file",
	"adk_read_file_base64",
	"adk_write_file_base64",
	"adk_remove_file",
	"adk_remove_dir",
	"adk_list_dir",
]);

registerMasAdkWebFsRuntime({
	isMasWebCore: isDesktopWebCore,
	getAdkPath,
});

function pushAdkSnapshotToWorker(
	targetWorker: WorkerLike,
	snapshot: SerializedAdkSnapshot | null,
): void {
	try {
		targetWorker.postMessage({
			kind: "naia-agent-adk-snapshot",
			snapshot,
			masNativeAdk: isDesktopWebCore(),
		});
	} catch {
		// best-effort
	}
}

export async function readNativeMasAdkSnapshot(
	adkPath: string,
): Promise<SerializedAdkSnapshot> {
	const readFileSafe = (relPath: string): Promise<string | null> =>
		invoke<string | null>("adk_read_file", { adkPath, relPath }).catch(
			() => null,
		);
	const listDirSafe = (relPath?: string): Promise<string[]> =>
		invoke<string[]>("adk_list_dir", {
			adkPath,
			...(relPath !== undefined ? { relPath } : {}),
		}).catch(() => []);

	const [configText, agentsText, claudeText, rulesText, projectNames, skillNames] =
		await Promise.all([
			readFileSafe("naia-settings/config.json"),
			readFileSafe("AGENTS.md"),
			readFileSafe("CLAUDE.md"),
			readFileSafe("rules/response-rules.md"),
			listDirSafe("projects"),
			listDirSafe(".agents/skills"),
		]);

	const rootFiles: string[] = [];
	if (agentsText !== null) rootFiles.push("AGENTS.md");
	if (claudeText !== null) rootFiles.push("CLAUDE.md");

	const projects =
		projectNames.length > 0
			? projectNames
					.filter((name) => !name.startsWith("."))
					.map((name) => ({ name, isDir: true }))
			: null;

	const skills: { path: string; content: string }[] = [];
	const filteredSkillDirs = skillNames
		.filter((name) => !name.startsWith("."))
		.sort();
	for (const dirName of filteredSkillDirs) {
		const content = await readFileSafe(`.agents/skills/${dirName}/SKILL.md`);
		if (content !== null) {
			skills.push({
				path: `.agents/skills/${dirName}/SKILL.md`,
				content,
			});
		}
	}

	return {
		configText,
		rootFiles,
		projects,
		agentsText,
		personaText: null,
		rulesText,
		memoryText: null,
		skills,
	};
}

/**
 * MAS App Sandbox (`isMasWebCore()`)에서 네이티브 `{adkPath}`의 ADK 스냅샷을 읽어
 * 활성 웹 에이전트 워커에 `naia-agent-adk-snapshot` 메시지로 동기화한다.
 */
export async function syncMasAdkSnapshotToWorker(
	adkPathOverride?: string | null,
): Promise<SerializedAdkSnapshot | null> {
	if (!isDesktopWebCore()) return null;
	const adkPath = (adkPathOverride ?? getAdkPath())?.trim() ?? "";
	if (!adkPath) return null;
	const snapshot = await readNativeMasAdkSnapshot(adkPath);
	pendingAdkSnapshot = snapshot;
	for (const targetWorker of activeAccountSessionWorkers) {
		pushAdkSnapshotToWorker(targetWorker, snapshot);
	}
	return snapshot;
}

registerMasAdkSnapshotSync(syncMasAdkSnapshotToWorker);

export function getPendingAdkSnapshotForTests(): SerializedAdkSnapshot | null {
	return pendingAdkSnapshot ? { ...pendingAdkSnapshot } : null;
}

export function resetPendingAdkSnapshotForTests(): void {
	pendingAdkSnapshot = undefined;
}

function pushLocalBridgeConfigToWorker(
	targetWorker: WorkerLike,
	config: WorkerLocalBridgeConfig | null,
): void {
	try {
		if (typeof targetWorker.setLocalBridgeConfig === "function") {
			targetWorker.setLocalBridgeConfig(config);
		} else {
			const llmGpuIndex =
				typeof config?.llmGpuIndex === "number" &&
				Number.isInteger(config.llmGpuIndex) &&
				config.llmGpuIndex >= 0
					? config.llmGpuIndex
					: null;
			targetWorker.postMessage({
				kind: "naia-agent-bridge-config",
				baseUrl: config?.baseUrl ?? null,
				token: config?.token ?? null,
				transportMode: config?.transportMode ?? "http",
				relayUrl: config?.relayUrl ?? null,
				bridgeId: config?.bridgeId ?? null,
				llmGpuIndex,
			});
		}
	} catch {
		// best-effort; never log token
	}
}

function readStoredLocalBridgeWorkerConfig(): WorkerLocalBridgeConfig | null {
	if (isKioskDemo()) return null;
	const cfg = loadLocalBridgeConfig();
	const token = getLocalBridgeToken(getLocalBridgeTargetKey(cfg));
	if (!token) return null;
	const baseUrl = cfg.baseUrl?.trim();
	if (!baseUrl) return null;
	const llmGpuIndex =
		typeof cfg.llmGpuIndex === "number" &&
		Number.isInteger(cfg.llmGpuIndex) &&
		cfg.llmGpuIndex >= 0
			? cfg.llmGpuIndex
			: undefined;
	return cfg.transportMode === "relay"
		? {
				baseUrl,
				token,
				transportMode: cfg.transportMode,
				...(cfg.relayUrl ? { relayUrl: cfg.relayUrl } : {}),
				...(cfg.bridgeId ? { bridgeId: cfg.bridgeId } : {}),
				...(llmGpuIndex !== undefined ? { llmGpuIndex } : {}),
			}
		: {
				baseUrl,
				token,
				...(llmGpuIndex !== undefined ? { llmGpuIndex } : {}),
			};
}

let localBridgeExplicitlyDeactivated = false;

export function setLocalBridgeExplicitlyDeactivated(deactivated: boolean): void {
	localBridgeExplicitlyDeactivated = deactivated;
}

export function isLocalBridgeExplicitlyDeactivated(): boolean {
	return localBridgeExplicitlyDeactivated;
}

/**
 * 페어링된 로컬 브릿지 `{ baseUrl, token, transportMode?, relayUrl?, bridgeId? }` 설정을 활성 웹 에이전트 워커로 안전하게 전달한다.
 * 토큰 평문은 로그에 기록하지 않으며, 미페어링(`null`) 전달 시 워커의 브릿지 도구를 즉시 비활성화한다.
 */
export function syncAgentWorkerBridgeConfig(
	config?: WorkerLocalBridgeConfig | null,
): void {
	const resolved =
		config === undefined
			? readStoredLocalBridgeWorkerConfig()
			: config && config.baseUrl.trim() && config.token.trim()
				? {
						baseUrl: config.baseUrl.trim(),
						token: config.token.trim(),
						...(config.transportMode ? { transportMode: config.transportMode } : {}),
						...(config.relayUrl ? { relayUrl: config.relayUrl } : {}),
						...(config.bridgeId ? { bridgeId: config.bridgeId } : {}),
						...(typeof config.llmGpuIndex === "number" &&
						Number.isInteger(config.llmGpuIndex) &&
						config.llmGpuIndex >= 0
							? { llmGpuIndex: config.llmGpuIndex }
							: {}),
					}
				: null;
	if (resolved) {
		localBridgeExplicitlyDeactivated = false;
	}
	pendingBridgeConfig = resolved;
	for (const targetWorker of activeAccountSessionWorkers) {
		pushLocalBridgeConfigToWorker(targetWorker, resolved);
	}
}

export function getPendingWorkerBridgeConfigForTests(): WorkerLocalBridgeConfig | null {
	return pendingBridgeConfig ? { ...pendingBridgeConfig } : null;
}

onLocalBridgeTokenCleared(() => {
	syncAgentWorkerBridgeConfig(null);
	setLocalBridgeWebFs(null);
	void refreshAdkSpaceOnFsSwitch("opfs").catch(() => {});
});

onLocalBridgeTokenSet(() => {
	localBridgeExplicitlyDeactivated = false;
});

function invokeWorkerOpenAccountSessionBestEffort(
	targetWorker: WorkerLike,
	accountId: string,
	secret: string,
): Promise<void> {
	if (typeof targetWorker.openAccountSession !== "function") {
		return Promise.resolve();
	}
	try {
		return Promise.resolve(
			targetWorker.openAccountSession(accountId, secret),
		).then(
			() => undefined,
			() => undefined,
		);
	} catch {
		return Promise.resolve();
	}
}

function invokeWorkerLockAccountSessionBestEffort(
	targetWorker: WorkerLike,
	accountId?: string,
): Promise<void> {
	if (typeof targetWorker.lockAccountSession !== "function") {
		return Promise.resolve();
	}
	try {
		return Promise.resolve(
			accountId !== undefined
				? targetWorker.lockAccountSession(accountId)
				: targetWorker.lockAccountSession(),
		).then(
			() => undefined,
			() => undefined,
		);
	} catch {
		return Promise.resolve();
	}
}

/**
 * 웹 로그인으로 확보한 계정 식별자·시크릿을 활성 에이전트 워커의 암호화 OPFS 세션에 동기화한다.
 * - 워커 미기동 시 인메모리 pending 클로저에만 보관하고, 워커 기동 직후 자동 재실행한다.
 * - 기존 pending 계정과 다른 계정으로 전환되는 경우 이전 계정 세션을 먼저 잠근다.
 * - 시크릿 원문은 절대 스토리지/로그에 기록하지 않으며, 실패해도 예외를 전파하지 않는다(best-effort).
 */
export async function syncAgentWorkerAccountSession(
	accountId: string,
	secret: string,
): Promise<void> {
	const normalizedAccountId = typeof accountId === "string" ? accountId.trim() : "";
	if (!normalizedAccountId || typeof secret !== "string" || secret.length === 0) {
		return;
	}
	const prevAccountId = pendingAccountSession?.accountId;
	const accountChanged =
		typeof prevAccountId === "string" &&
		prevAccountId.length > 0 &&
		prevAccountId.toLowerCase() !== normalizedAccountId.toLowerCase();
	pendingAccountSession = { accountId: normalizedAccountId, secret };
	if (activeAccountSessionWorkers.size === 0) {
		return;
	}
	const targets = Array.from(activeAccountSessionWorkers);
	await Promise.all(
		targets.map(async (targetWorker) => {
			if (accountChanged && prevAccountId) {
				await invokeWorkerLockAccountSessionBestEffort(
					targetWorker,
					prevAccountId,
				);
			}
			await invokeWorkerOpenAccountSessionBestEffort(
				targetWorker,
				normalizedAccountId,
				secret,
			);
		}),
	);
}

/**
 * 로그아웃 시 pending 계정 세션을 즉시 폐기하고 활성 워커의 인메모리 AES 키를 잠근다(best-effort).
 */
export async function lockAgentWorkerAccountSession(
	accountId?: string,
): Promise<void> {
	pendingAccountSession = null;
	if (activeAccountSessionWorkers.size === 0) {
		return;
	}
	const targets = Array.from(activeAccountSessionWorkers);
	await Promise.all(
		targets.map((targetWorker) =>
			invokeWorkerLockAccountSessionBestEffort(targetWorker, accountId),
		),
	);
}

/**
 * 지정 계정의 pending 세션을 정리하고 활성 워커에 해당 계정 OPFS 완전 삭제를 요청한다.
 * 워커 미기동 또는 오류 시 `false`를 반환한다(best-effort).
 */
export async function wipeAgentWorkerAccountSession(
	accountId: string,
): Promise<boolean> {
	const normalizedAccountId = typeof accountId === "string" ? accountId.trim() : "";
	if (!normalizedAccountId) {
		return false;
	}
	if (
		pendingAccountSession &&
		pendingAccountSession.accountId.toLowerCase() ===
			normalizedAccountId.toLowerCase()
	) {
		pendingAccountSession = null;
	}
	if (activeAccountSessionWorkers.size === 0) {
		return false;
	}
	const targets = Array.from(activeAccountSessionWorkers);
	const results = await Promise.all(
		targets.map(async (targetWorker) => {
			if (typeof targetWorker.wipeAccountSession !== "function") {
				return false;
			}
			try {
				const res = await Promise.resolve(
					targetWorker.wipeAccountSession(normalizedAccountId),
				);
				if (typeof res === "boolean") {
					return res;
				}
				if (res && typeof res === "object") {
					if (typeof (res as { wiped?: unknown }).wiped === "boolean") {
						return (res as { wiped: boolean }).wiped;
					}
					return (res as { ok?: unknown }).ok === true;
				}
				return false;
			} catch {
				return false;
			}
		}),
	);
	return results.some(Boolean);
}

/** 단위 시험용 계정 세션 워커 핸들·pending 상태 초기화. */
export function resetAgentWorkerAccountSessionForTests(): void {
	activeAccountSessionWorkers.clear();
	pendingAccountSession = null;
	pendingBridgeConfig = undefined;
	pendingStagedTurnAttachments.clear();
}

registerOpfsAccountSessionHandler({
	sync: syncAgentWorkerAccountSession,
	lock: lockAgentWorkerAccountSession,
});

export interface AgentBridge {
	sendLine(line: string): void;
}

export interface StartableAgentBridge extends AgentBridge {
	start(opts: {
		model: string | null;
		profile?: WebLlmProfile;
		contextWindow?: number;
	}): void;
	restart(opts: {
		model: WebLlmModelId;
		profile?: WebLlmProfile;
		contextWindow?: number;
	}): void;
}

export function createAgentBridge(deps: {
	createWorker: () => WorkerLike;
	emit: (event: string, payload: unknown) => void;
	getFs?: () => WebFs;
	createRadioDj?: () => WebRadioDj;
	persistTimeoutMs?: number;
}): StartableAgentBridge {
	const resolveFs = deps.getFs ?? getWebFs;
	const persistTimeoutMs = deps.persistTimeoutMs ?? FINISH_PERSIST_TIMEOUT_MS;
	let worker: WorkerLike | null = null;
	let channelPort: MessagePort | null = null;
	let started = false;
	let startedModel: string | null = null;
	let startedProfile: WebLlmProfile = WEB_LLM_DEFAULT_PROFILE;
	let startedContextWindow: number = contextWindowForWebLlmProfile(
		WEB_LLM_DEFAULT_PROFILE,
	);
	let readyModel: WebLlmModelId | null = null;
	let readyContextWindow: number | null = null;
	const pendingLines: string[] = [];
	const pendingCredsByProvider = new Map<string, string>();
	const activeTurns = new Map<
		string,
		{
			sessionId: string;
			conversationsDir: string;
			userContent: string;
			userTimestamp: number;
			assistantReply: string;
			thinkingBuffer: string;
			outgoingLine: string;
			retried401: boolean;
		}
	>();

	function flushThinkingBuffer(
		turn: { thinkingBuffer: string },
		force: boolean,
	): void {
		if (!turn.thinkingBuffer) return;
		if (force) {
			const trimmed = turn.thinkingBuffer.trim();
			turn.thinkingBuffer = "";
			if (trimmed.length > 0) {
				recordVivariSessionEvent({
					kind: "reasoning",
					summary: sanitizeTracePreview(trimmed, TRACE_PREVIEW_MAX_LEN),
				});
			}
			return;
		}
		if (turn.thinkingBuffer.includes("\n")) {
			const lines = turn.thinkingBuffer.split(/\r?\n/);
			const trailing = lines.pop() ?? "";
			turn.thinkingBuffer = trailing;
			for (const line of lines) {
				const trimmed = line.trim();
				if (trimmed.length > 0) {
					recordVivariSessionEvent({
						kind: "reasoning",
						summary: sanitizeTracePreview(trimmed, TRACE_PREVIEW_MAX_LEN),
					});
				}
			}
			return;
		}
		const trimmed = turn.thinkingBuffer.trim();
		if (
			trimmed.length >= TRACE_THINKING_FLUSH_MAX_LEN ||
			(trimmed.length >= TRACE_THINKING_FLUSH_MIN_SENTENCE_LEN &&
				/[.!?。！？]\s*$/.test(turn.thinkingBuffer))
		) {
			turn.thinkingBuffer = "";
			recordVivariSessionEvent({
				kind: "reasoning",
				summary: sanitizeTracePreview(trimmed, TRACE_PREVIEW_MAX_LEN),
			});
		}
	}

	// The browser worker has no proactive speech engine (it lives in the native
	// naia-agent). Without an ACK the shell waits 5s for `speech_profile_configured`
	// and reports failure, which blocks Radio DJ activation entirely. Acknowledge
	// the profile so the DJ activation path (BGM playback) can proceed on the web.
	let speechProfileEpoch = 0;
	let radioDj: WebRadioDj | null = null;
	const makeRadioDj =
		deps.createRadioDj ??
		(() =>
			createWebRadioDj({
				emit: deps.emit,
				getPlayback: () => bgmPlayback.current(),
				getNextTitle: () => bgmPlayback.queue()[0]?.selected.title,
				generate: generateDjLineViaChat,
				isChatBusy: () =>
					useChatStore.getState().isStreaming ||
					(isNarrowPortraitScreen() && useAvatarStore.getState().isSpeaking),
			}));
	function ackSpeechProfileLine(line: string): boolean {
		let parsed: {
			type?: unknown;
			requestId?: unknown;
			profile?: unknown;
			idleMs?: unknown;
			djIntervalMs?: unknown;
			intervalMs?: unknown;
		};
		try {
			parsed = JSON.parse(line);
		} catch {
			return false;
		}
		if (
			!parsed ||
			parsed.type !== "configure_speech_profile" ||
			typeof parsed.requestId !== "string"
		)
			return false;
		const requestId = parsed.requestId;
		const profile = parsed.profile;
		speechProfileEpoch += 1;
		const subscriptionEpoch = speechProfileEpoch;
		const profileName = (profile as { profile?: unknown } | null)?.profile;
		const profileKind =
			typeof profileName === "string"
				? profileName
				: typeof profile === "string"
					? profile
					: undefined;
		if (profileKind === "personal_radio_dj") {
			radioDj ??= makeRadioDj();
			const profileObj =
				profile && typeof profile === "object"
					? (profile as {
							idleMs?: unknown;
							djIntervalMs?: unknown;
							intervalMs?: unknown;
						})
					: null;
			const rawIdleMs = profileObj?.idleMs ?? parsed.idleMs;
			const rawIntervalMs =
				profileObj?.djIntervalMs ??
				profileObj?.intervalMs ??
				parsed.djIntervalMs ??
				parsed.intervalMs;
			const idleMs =
				typeof rawIdleMs === "number" && Number.isFinite(rawIdleMs)
					? rawIdleMs
					: undefined;
			const intervalMs =
				typeof rawIntervalMs === "number" && Number.isFinite(rawIntervalMs)
					? rawIntervalMs
					: undefined;
			radioDj.start({ subscriptionEpoch, idleMs, intervalMs });
		} else {
			radioDj?.stop();
		}
		queueMicrotask(() =>
			deps.emit(
				"agent_response",
				JSON.stringify({
					type: "speech_profile_configured",
					requestId,
					ok: true,
					profile,
					subscriptionEpoch,
				}),
			),
		);
		return true;
	}

	function trackOutgoingLine(line: string): void {
		try {
			const parsed = JSON.parse(line) as {
				type?: unknown;
				provider?: unknown;
				requestId?: unknown;
				sessionId?: unknown;
				messages?: unknown;
				message?: unknown;
				prompt?: unknown;
			};
			if (!parsed || typeof parsed !== "object") return;
			if (parsed.type === "creds_update") {
				const providerKey =
					typeof parsed.provider === "string" && parsed.provider.trim().length > 0
						? parsed.provider.trim()
						: "__default__";
				pendingCredsByProvider.set(providerKey, line);
				return;
			}
			// Radio DJ filler lines must not be persisted as conversation turns.
			if (
				typeof parsed.requestId === "string" &&
				parsed.requestId.startsWith("web-dj-llm-")
			)
				return;
			if (
				parsed.type === "chat_request" &&
				typeof parsed.requestId === "string" &&
				parsed.requestId.length > 0
			) {
				const explicitSessionId =
					typeof parsed.sessionId === "string" ? parsed.sessionId.trim() : "";
				const sessionId =
					explicitSessionId.length > 0
						? explicitSessionId
						: getStoredLocalSessionId() ||
							useChatStore.getState().localSessionId ||
							"default";
				let userContent = "";
				if (Array.isArray(parsed.messages)) {
					for (let i = parsed.messages.length - 1; i >= 0; i--) {
						const msg = parsed.messages[i] as {
							role?: unknown;
							content?: unknown;
						} | null;
						if (msg && msg.role === "user" && typeof msg.content === "string") {
							userContent = msg.content;
							break;
						}
					}
				} else if (typeof parsed.message === "string") {
					userContent = parsed.message;
				} else if (typeof parsed.prompt === "string") {
					userContent = parsed.prompt;
				}
				const now = Date.now();
				activeTurns.set(parsed.requestId, {
					sessionId,
					conversationsDir: resolveWebConversationsDir(),
					userContent,
					userTimestamp: now,
					assistantReply: "",
					thinkingBuffer: "",
					outgoingLine: line,
					retried401: false,
				});
				const snap = getVivariSessionSnapshot();
				setVivariSessionState({
					status: "running",
					activeRequestId: parsed.requestId,
					startedAt: snap.startedAt ?? now,
					lastEventAt: now,
				});
				recordVivariSessionEvent({
					kind: "turn_started",
					summary: userContent
						? `Turn started: ${userContent.slice(0, 80)}`
						: "Turn started",
					timestamp: now,
				});
			} else if (
				parsed.type === "cancel_stream" &&
				typeof parsed.requestId === "string"
			) {
				const cancelledTurn = activeTurns.get(parsed.requestId);
				if (cancelledTurn && activeTurns.delete(parsed.requestId)) {
					flushThinkingBuffer(cancelledTurn, true);
					const now = Date.now();
					const remainingId = activeTurns.keys().next().value ?? null;
					setVivariSessionState({
						status: activeTurns.size === 0 ? "idle" : "running",
						activeRequestId: remainingId,
						lastEventAt: now,
					});
					recordVivariSessionEvent({
						kind: "turn_complete",
						summary: "Turn cancelled",
						timestamp: now,
					});
				}
			}
		} catch {
			// 비 JSON 제어 라인은 무시
		}
	}

	function resolveRequestedContextWindow(opts: {
		profile?: WebLlmProfile;
		contextWindow?: number;
	}): { profile: WebLlmProfile; contextWindow: number } {
		const profile = isWebLlmProfile(opts.profile)
			? opts.profile
			: WEB_LLM_DEFAULT_PROFILE;
		const contextWindow =
			typeof opts.contextWindow === "number" &&
			Number.isFinite(opts.contextWindow) &&
			opts.contextWindow >= 1024
				? Math.floor(opts.contextWindow)
				: contextWindowForWebLlmProfile(profile);
		return { profile, contextWindow };
	}

	function start(
		opts: {
			model: string | null;
			profile?: WebLlmProfile;
			contextWindow?: number;
		},
		replayCachedCreds = false,
	): void {
		const resolved = resolveRequestedContextWindow(opts);
		if (started) {
			if (
				readyModel &&
				readyModel === opts.model &&
				(readyContextWindow === null ||
					readyContextWindow === resolved.contextWindow)
			) {
				setWebModelStatus({
					phase: "ready",
					model: readyModel,
					profile: startedProfile,
					contextWindow: startedContextWindow,
					progress: 1,
				});
				return;
			}
			if (
				worker &&
				(startedModel !== opts.model ||
					startedContextWindow !== resolved.contextWindow) &&
				(opts.model === null || isWebLlmModelId(opts.model))
			) {
				startedModel = opts.model;
				startedProfile = resolved.profile;
				startedContextWindow = resolved.contextWindow;
				readyModel = null;
				readyContextWindow = null;
				worker.postMessage({
					kind: "naia-agent-select-model",
					model: opts.model,
					...(opts.profile !== undefined ? { profile: opts.profile } : {}),
					...(opts.contextWindow !== undefined
						? { contextWindow: opts.contextWindow }
						: {}),
				});
				return;
			}
			Logger.warn("WebAgent", "duplicate start call ignored");
			return;
		}
		started = true;
		startedModel = opts.model;
		startedProfile = resolved.profile;
		startedContextWindow = resolved.contextWindow;

		worker = deps.createWorker();
		activeAccountSessionWorkers.add(worker);
		const channel = new MessageChannel();
		channelPort = channel.port1;

		channel.port1.onmessage = (event: MessageEvent) => {
			if (event.data && typeof event.data === "object") {
				const rpcMsg = event.data as Record<string, unknown>;
				const activePort = channel.port1;
				if (
					rpcMsg.kind === "mas_adk_rpc_req" &&
					typeof rpcMsg.requestId === "string"
				) {
					const requestId = rpcMsg.requestId;
					const method =
						typeof rpcMsg.method === "string" ? rpcMsg.method : "";
					const rawParams =
						rpcMsg.params &&
						typeof rpcMsg.params === "object" &&
						!Array.isArray(rpcMsg.params)
							? (rpcMsg.params as Record<string, unknown>)
							: {};
					void (async () => {
						const reply = (payload: Record<string, unknown>) => {
							if (channelPort !== activePort) return;
							try {
								activePort.postMessage(payload);
							} catch {
								// port closed
							}
						};
						if (!MAS_ADK_RPC_ALLOWED_METHODS.has(method)) {
							reply({
								kind: "mas_adk_rpc_res",
								requestId,
								ok: false,
								error: `unsupported MAS ADK RPC method: ${method}`,
							});
							return;
						}
						const adkPath = getAdkPath()?.trim() ?? "";
						if (!adkPath) {
							reply({
								kind: "mas_adk_rpc_res",
								requestId,
								ok: false,
								error: "adkPath is not configured",
							});
							return;
						}
						if (
							method === "adk_write_file" ||
							method === "adk_write_file_base64" ||
							method === "adk_remove_file" ||
							method === "adk_remove_dir"
						) {
							const rawRel =
								typeof rawParams.relPath === "string"
									? rawParams.relPath
									: typeof rawParams.rel_path === "string"
										? rawParams.rel_path
										: "";
							const normalizedRel = rawRel
								.trim()
								.replace(/\\/g, "/")
								.split("/")
								.filter((seg) => seg.length > 0 && seg !== ".")
								.join("/")
								.toLowerCase();
							const targetsKnowledgeConfig =
								normalizedRel === "naia-settings/knowledge.json" ||
								normalizedRel.endsWith("/naia-settings/knowledge.json") ||
								(method === "adk_remove_dir" &&
									(normalizedRel === "naia-settings" ||
										normalizedRel.endsWith("/naia-settings")));
							if (targetsKnowledgeConfig) {
								reply({
									kind: "mas_adk_rpc_res",
									requestId,
									ok: false,
									error:
										"mutation of naia-settings/knowledge.json is forbidden via worker RPC",
								});
								return;
							}
						}
						try {
							const invokeArgs = {
								...rawParams,
								adkPath,
							};
							let result: unknown;
							switch (method) {
								case "memory_save_fact":
									result = await invoke("memory_save_fact", invokeArgs);
									break;
								case "memory_search_facts":
									result = await invoke("memory_search_facts", invokeArgs);
									break;
								case "knowledge_store_markdown":
									result = await invoke("knowledge_store_markdown", invokeArgs);
									break;
								case "knowledge_read_sources":
									result = await invoke("knowledge_read_sources", invokeArgs);
									break;
								case "write_naia_knowledge_kb":
									result = await invoke("write_naia_knowledge_kb", invokeArgs);
									break;
								case "adk_read_file":
									result = await invoke("adk_read_file", invokeArgs);
									break;
								case "adk_write_file":
									result = await invoke("adk_write_file", invokeArgs);
									break;
								case "adk_read_file_base64":
									result = await invoke("adk_read_file_base64", invokeArgs);
									break;
								case "adk_write_file_base64":
									result = await invoke("adk_write_file_base64", invokeArgs);
									break;
								case "adk_remove_file":
									result = await invoke("adk_remove_file", invokeArgs);
									break;
								case "adk_remove_dir":
									result = await invoke("adk_remove_dir", invokeArgs);
									break;
								case "adk_list_dir":
									result = await invoke("adk_list_dir", invokeArgs);
									break;
								default:
									throw new Error(`unsupported MAS ADK RPC method: ${method}`);
							}
							reply({
								kind: "mas_adk_rpc_res",
								requestId,
								ok: true,
								result,
							});
						} catch (err) {
							reply({
								kind: "mas_adk_rpc_res",
								requestId,
								ok: false,
								error: err instanceof Error ? err.message : String(err),
							});
						}
					})();
					return;
				}
				if (
					rpcMsg.kind === "bridge_approval_prompt" &&
					typeof rpcMsg.requestId === "string"
				) {
					const requestId = rpcMsg.requestId;
					const rawChallenge =
						rpcMsg.challenge &&
						typeof rpcMsg.challenge === "object" &&
						!Array.isArray(rpcMsg.challenge)
							? (rpcMsg.challenge as Record<string, unknown>)
							: null;
					void (async () => {
						const reply = (payload: {
							kind: "bridge_approval_result";
							requestId: string;
							approved: boolean;
							approvalToken?: string;
							reason?: string;
						}) => {
							if (channelPort !== activePort) return;
							try {
								activePort.postMessage(payload);
							} catch {
								// port closed
							}
						};
						const approvalId =
							typeof rawChallenge?.approvalId === "string" &&
							rawChallenge.approvalId.trim().length > 0
								? rawChallenge.approvalId.trim()
								: "";
						if (!approvalId) {
							reply({
								kind: "bridge_approval_result",
								requestId,
								approved: false,
								reason: "invalid_challenge",
							});
							return;
						}
						const challengeId =
							typeof rawChallenge?.challengeId === "string" &&
							rawChallenge.challengeId.trim().length > 0
								? rawChallenge.challengeId.trim()
								: approvalId;
						const approvalCode =
							typeof rawChallenge?.approvalCode === "string" &&
							rawChallenge.approvalCode.trim().length > 0
								? rawChallenge.approvalCode.trim()
								: undefined;
						const tool =
							typeof rawChallenge?.tool === "string" &&
							rawChallenge.tool.trim().length > 0
								? rawChallenge.tool.trim()
								: "local_bridge";
						const summary =
							typeof rawChallenge?.summary === "string" &&
							rawChallenge.summary.trim().length > 0
								? rawChallenge.summary.trim()
								: `${tool} requires user approval`;
						const riskTier =
							rawChallenge?.riskTier === "destructive"
								? "destructive"
								: "standard";
						const expiresAt =
							typeof rawChallenge?.expiresAt === "number"
								? rawChallenge.expiresAt
								: 0;
						try {
							const chatApprovalManager = getSharedChatCodeApprovalManager();
							const now = Date.now();
							const ttlMs =
								expiresAt > now ? Math.max(1_000, expiresAt - now) : undefined;
							const { decision } = await chatApprovalManager.requestApproval({
								sessionId: LOCAL_BRIDGE_APPROVAL_SESSION_ID,
								requestId: approvalId,
								toolCallId: challengeId,
								toolName: tool,
								target: summary,
								args: {
									approvalId,
									tool,
									riskTier,
									summary,
								},
								summary,
								ttlMs,
							});
							const outcome = await decision;
							const decisionRes = await decideLocalBridgeApproval(approvalId, {
								decision: outcome.approved ? "approve" : "deny",
								...(outcome.approved && approvalCode ? { approvalCode } : {}),
								scope: "once",
							});
							if (outcome.approved && decisionRes.ok && decisionRes.approved) {
								reply({
									kind: "bridge_approval_result",
									requestId,
									approved: true,
									approvalToken: decisionRes.approvalToken,
								});
								return;
							}
							reply({
								kind: "bridge_approval_result",
								requestId,
								approved: false,
								reason: outcome.approved
									? "decision_rejected"
									: (outcome.reason ?? "denied"),
							});
						} catch {
							reply({
								kind: "bridge_approval_result",
								requestId,
								approved: false,
								reason: "approval_error",
							});
						}
					})();
					return;
				}
				return;
			}
			if (typeof event.data !== "string") return;
			const rawLine = event.data;
			try {
				const chunk = JSON.parse(rawLine) as {
					type?: unknown;
					requestId?: unknown;
					text?: unknown;
					content?: unknown;
					delta?: unknown;
					error?: unknown;
					message?: unknown;
					code?: unknown;
					status?: unknown;
					toolName?: unknown;
					name?: unknown;
					args?: unknown;
					arguments?: unknown;
					input?: unknown;
					result?: unknown;
					output?: unknown;
					isError?: unknown;
					success?: unknown;
				};
				if (
					chunk &&
					typeof chunk === "object" &&
					typeof chunk.requestId === "string"
				) {
					const turn = activeTurns.get(chunk.requestId);
					if (turn) {
						if (chunk.type === "thinking" || chunk.type === "reasoning") {
							const delta =
								typeof chunk.text === "string"
									? chunk.text
									: typeof chunk.content === "string"
										? chunk.content
										: typeof chunk.delta === "string"
											? chunk.delta
											: "";
							if (delta.length > 0) {
								turn.thinkingBuffer += delta;
								flushThinkingBuffer(turn, false);
							}
						} else if (chunk.type === "text") {
							flushThinkingBuffer(turn, true);
							if ((chunk as { reset?: unknown }).reset === true) {
								turn.assistantReply = "";
							}
							const delta =
								typeof chunk.text === "string"
									? chunk.text
									: typeof chunk.content === "string"
										? chunk.content
										: "";
							if (delta.length > 0) {
								turn.assistantReply += delta;
							}
						} else if (chunk.type === "tool_call") {
							flushThinkingBuffer(turn, true);
							const toolName =
								typeof chunk.toolName === "string" && chunk.toolName.trim()
									? chunk.toolName.trim()
									: typeof chunk.name === "string" && chunk.name.trim()
										? chunk.name.trim()
										: "tool";
							recordVivariSessionEvent({
								kind: "tool_call",
								summary: formatToolCallSummary(toolName, chunk),
							});
						} else if (chunk.type === "tool_result") {
							flushThinkingBuffer(turn, true);
							const toolName =
								typeof chunk.toolName === "string" && chunk.toolName.trim()
									? chunk.toolName.trim()
									: typeof chunk.name === "string" && chunk.name.trim()
										? chunk.name.trim()
										: "tool";
							recordVivariSessionEvent({
								kind: "tool_result",
								summary: formatToolResultSummary(toolName, chunk),
							});
						} else if (chunk.type === "error") {
							flushThinkingBuffer(turn, true);
							if (
								isUnauthorizedErrorChunk(chunk) &&
								!turn.retried401 &&
								!isKioskDemo()
							) {
								const requestId = chunk.requestId;
								const activePort = channelPort;
								turn.retried401 = true;
								turn.assistantReply = "";
								void (async () => {
									let recovered = false;
									try {
										recovered = await recoverWebAuthOn401();
									} catch {
										recovered = false;
									}
									if (activeTurns.get(requestId) !== turn) {
										return;
									}
									if (recovered && channelPort && channelPort === activePort) {
										const freshKey =
											getWebAuthKey() ?? loadConfig()?.naiaKey?.trim();
										try {
											if (freshKey) {
												const refreshedCredsLine = JSON.stringify({
													type: "creds_update",
													provider: "nextain",
													naiaKey: freshKey,
												});
												pendingCredsByProvider.set(
													"nextain",
													refreshedCredsLine,
												);
												channelPort.postMessage(refreshedCredsLine);
											}
											channelPort.postMessage(turn.outgoingLine);
											return;
										} catch (err) {
											Logger.warn("WebAgent", "401 chat replay failed", {
												error: String(err),
											});
										}
									}
									activeTurns.delete(requestId);
									const errNow = Date.now();
									const remainingErrId = activeTurns.keys().next().value ?? null;
									setVivariSessionState({
										status: activeTurns.size === 0 ? "error" : "running",
										activeRequestId: remainingErrId,
										lastEventAt: errNow,
									});
									recordVivariSessionEvent({
										kind: "error",
										summary:
											typeof chunk.message === "string"
												? chunk.message
												: typeof chunk.error === "string"
													? chunk.error
													: "Turn error",
										timestamp: errNow,
									});
									deps.emit("agent_response", rawLine);
								})();
								return;
							}
							activeTurns.delete(chunk.requestId);
							const errNow = Date.now();
							const remainingErrId = activeTurns.keys().next().value ?? null;
							setVivariSessionState({
								status: activeTurns.size === 0 ? "error" : "running",
								activeRequestId: remainingErrId,
								lastEventAt: errNow,
							});
							recordVivariSessionEvent({
								kind: "error",
								summary:
									typeof chunk.message === "string"
										? chunk.message
										: typeof chunk.error === "string"
											? chunk.error
											: "Turn error",
								timestamp: errNow,
							});
						} else if (chunk.type === "finish") {
							flushThinkingBuffer(turn, true);
							activeTurns.delete(chunk.requestId);
							const doneNow = Date.now();
							const prevSnap = getVivariSessionSnapshot();
							const remainingId = activeTurns.keys().next().value ?? null;
							setVivariSessionState({
								status: activeTurns.size === 0 ? "idle" : "running",
								activeRequestId: remainingId,
								turnCount: prevSnap.turnCount + 1,
								lastEventAt: doneNow,
							});
							recordVivariSessionEvent({
								kind: "turn_complete",
								summary: "Turn completed",
								timestamp: doneNow,
							});
							if (turn.userContent.length > 0 && turn.assistantReply.length > 0) {
								const now = Math.max(Date.now(), turn.userTimestamp);
								let finishEmitted = false;
								let persistTimer: ReturnType<typeof setTimeout> | null = null;
								const emitFinishOnce = () => {
									if (finishEmitted) return;
									finishEmitted = true;
									if (persistTimer !== null) {
										clearTimeout(persistTimer);
										persistTimer = null;
									}
									deps.emit("agent_response", rawLine);
								};
								persistTimer = setTimeout(() => {
									Logger.warn(
										"WebAgent",
										"conversation persistence timed out; emitting finish without blocking",
										{ requestId: chunk.requestId, timeoutMs: persistTimeoutMs },
									);
									emitFinishOnce();
								}, persistTimeoutMs);
								void Promise.resolve()
									.then(async () => {
										const masAdkPath = isDesktopWebCore()
											? getAdkPath()?.trim() ?? ""
											: "";
										if (masAdkPath) {
											const lines = [
												JSON.stringify({
													role: "user",
													content: turn.userContent,
													timestamp: turn.userTimestamp,
												}),
												JSON.stringify({
													role: "assistant",
													content: turn.assistantReply,
													timestamp: now,
												}),
											];
											await invoke("append_conversation_messages", {
												adkPath: masAdkPath,
												sessionId: turn.sessionId,
												lines,
											});
											return;
										}
										await appendWebConversationMessages(
											turn.sessionId,
											[
												{
													role: "user",
													content: turn.userContent,
													timestamp: turn.userTimestamp,
												},
												{
													role: "assistant",
													content: turn.assistantReply,
													timestamp: now,
												},
											],
											resolveFs(),
											turn.conversationsDir,
										);
									})
									.catch((err) => {
										Logger.warn(
											"WebAgent",
											"failed to persist conversation turn",
											{ error: String(err) },
										);
									})
									.finally(() => {
										emitFinishOnce();
									});
								return;
							}
						}
					}
				}
			} catch {
				// 비 JSON 응답은 그대로 전달
			}
			deps.emit("agent_response", rawLine);
		};
		channel.port1.start?.();

		const currentWorker = worker;
		worker.addEventListener("message", (event: unknown) => {
			if (worker !== currentWorker) return;
			const data = (event as MessageEvent)?.data;
			if (!data || typeof data !== "object") return;

			if (data.kind === "diag") {
				const ctx = data.ctx ? { ctx: data.ctx } : undefined;
				if (data.level === "log") {
					Logger.warn("WebAgent", data.message, ctx);
				} else if (data.level === "debug") {
					Logger.debug("WebAgent", data.message, ctx);
				}
			} else if (data.kind === "engine-progress") {
				Logger.info("WebAgent", "webllm-progress", {
					progress: data.progress,
					text: data.text,
				});
				if (getWebModelStatus().phase !== "error") {
					setWebModelStatus({
						phase: "loading",
						progress: typeof data.progress === "number" ? data.progress : 0,
					});
				}
			} else if (data.kind === "engine-ready") {
				Logger.info("WebAgent", "webllm-ready", {
					model: data.model,
					elapsedMs: data.elapsedMs,
				});
				if (data.model === startedModel && isWebLlmModelId(data.model)) {
					const readyCtx =
						typeof data.contextWindow === "number" &&
						Number.isFinite(data.contextWindow)
							? data.contextWindow
							: startedContextWindow;
					if (readyCtx !== startedContextWindow) {
						return;
					}
					readyModel = data.model;
					readyContextWindow = readyCtx;
					setWebModelStatus({
						phase: "ready",
						progress: 1,
						model: data.model,
						profile: isWebLlmProfile(data.profile)
							? data.profile
							: startedProfile,
						contextWindow: readyCtx,
					});
					emitModelDownloadEvent({
						category: "webllm",
						model_id: data.model,
					});
				} else if (!isWebLlmModelId(data.model)) {
					Logger.error("WebAgent", "unknown model in engine-ready", {
						model: data.model,
					});
				}
			} else if (data.kind === "engine-error") {
				readyModel = null;
				Logger.error("WebAgent", "webllm-error", {
					message: data.message,
				});
				setWebModelStatus({
					phase: "error",
					errorKind: errorKindFromEngineErrorName(data.name, data.message),
					errorMessage:
						typeof data.message === "string"
							? data.message
							: String(data.message),
				});
			}
		});

		worker.addEventListener("error", (event: unknown) => {
			if (worker !== currentWorker) return;
			readyModel = null;
			const err = event as ErrorEvent;
			const message = err?.message || String(err);
			Logger.error("WebAgent", "worker-error", {
				message,
			});
			setWebModelStatus({
				phase: "error",
				errorKind: "load-failed",
				errorMessage: message,
			});
		});

		worker.postMessage(
			{
				kind: "naia-agent-connect",
				model: opts.model,
				...(opts.profile !== undefined ? { profile: opts.profile } : {}),
				...(opts.contextWindow !== undefined
					? { contextWindow: opts.contextWindow }
					: {}),
				...(isDesktopWebCore() ? { masNativeAdk: true } : {}),
			},
			[channel.port2],
		);

		if (!pendingAccountSession && !isKioskDemo()) {
			const persistedUserId = getWebAuthenticatedUserId();
			const persistedKey = getWebAuthKey();
			if (persistedUserId && persistedKey) {
				pendingAccountSession = {
					accountId: persistedUserId,
					secret: persistedKey,
				};
			}
		}

		if (pendingAccountSession) {
			const { accountId, secret } = pendingAccountSession;
			void invokeWorkerOpenAccountSessionBestEffort(
				currentWorker,
				accountId,
				secret,
			);
		}

		if (!isKioskDemo()) {
			const bridgeConfig =
				pendingBridgeConfig !== undefined
					? pendingBridgeConfig
					: readStoredLocalBridgeWorkerConfig();
			if (bridgeConfig) {
				pushLocalBridgeConfigToWorker(currentWorker, bridgeConfig);
			}
		}

		if (isDesktopWebCore()) {
			if (pendingAdkSnapshot !== undefined) {
				pushAdkSnapshotToWorker(currentWorker, pendingAdkSnapshot);
			}
			void syncMasAdkSnapshotToWorker().catch(() => {});
		}

		if (replayCachedCreds && pendingCredsByProvider.size > 0) {
			for (const credsLine of pendingCredsByProvider.values()) {
				channelPort.postMessage(credsLine);
			}
		}

		if (pendingStagedTurnAttachments.size > 0) {
			for (const [reqId, items] of pendingStagedTurnAttachments.entries()) {
				pushStagedTurnAttachmentsToWorker(currentWorker, reqId, items);
			}
			pendingStagedTurnAttachments.clear();
		}

		while (pendingLines.length > 0) {
			const line = pendingLines.shift();
			if (line !== undefined) {
				channelPort.postMessage(line);
			}
		}
	}

	return {
		start,
		restart(opts): void {
			Logger.debug("WebAgent", "restarting local model", { model: opts.model });
			if (worker) {
				activeAccountSessionWorkers.delete(worker);
			}
			worker?.terminate?.();
			worker = null;
			channelPort?.close();
			channelPort = null;
			started = false;
			startedModel = null;
			startedProfile = WEB_LLM_DEFAULT_PROFILE;
			startedContextWindow = contextWindowForWebLlmProfile(
				WEB_LLM_DEFAULT_PROFILE,
			);
			readyModel = null;
			readyContextWindow = null;
			start(opts, true);
		},
		sendLine(line: string): void {
			if (ackSpeechProfileLine(line)) return;
			if (radioDj?.running && line.includes("control_speech_activity")) {
				try {
					const c = JSON.parse(line) as { type?: unknown; action?: unknown };
					if (c.type === "control_speech_activity" && c.action === "stop")
						radioDj.stop();
				} catch {
					// not JSON
				}
			}
			trackOutgoingLine(line);
			if (!channelPort) {
				pendingLines.push(line);
				return;
			}
			channelPort.postMessage(line);
		},
	};
}

let defaultBridge: StartableAgentBridge | null = null;
let customBridge: AgentBridge | null = null;
let engineRouter: AgentBridge | null = null;

export function getStartableAgentBridge(): StartableAgentBridge {
	if (!defaultBridge) {
		defaultBridge = createAgentBridge({
			createWorker: createAgentWorker,
			emit: emitWebEvent,
		});
	}
	return defaultBridge;
}

/**
 * Restart the errored web agent session without a pinned model so the next
 * turn re-resolves it (logged-in `no-webgpu` auto cloud fallback recovery).
 * The bridge is injectable so tests can pass a fake without a worker.
 */
export function restartAgentBridgeSession(
	bridge: StartableAgentBridge = getStartableAgentBridge(),
): void {
	Logger.debug("WebAgent", "restarting agent session without pinned model", {});
	bridge.start({ model: null });
}

export function hydrateLocalBridgeRuntime(
	emit: (event: string, payload: string) => void = emitWebEvent,
): boolean {
	const cfg = loadLocalBridgeConfig();
	const token = getLocalBridgeToken(getLocalBridgeTargetKey(cfg));
	if (!token) {
		syncAgentWorkerBridgeConfig(null);
		return false;
	}
	if (!getLocalBridgeAgent()) {
		setLocalBridgeAgent(
			createLocalBridgeAgent({
				getConfig: loadLocalBridgeConfig,
				emit,
				onApprovalRequired: createDefaultBridgeApprovalHandler(),
			}),
		);
		setLocalBridgeWebFs(
			createLocalBridgeWebFs({
				baseUrl: () => loadLocalBridgeConfig().baseUrl,
			}),
		);
		void refreshAdkSpaceOnFsSwitch("bridge").catch(() => {});
	}
	const llmGpuIndex =
		typeof cfg.llmGpuIndex === "number" &&
		Number.isInteger(cfg.llmGpuIndex) &&
		cfg.llmGpuIndex >= 0
			? cfg.llmGpuIndex
			: undefined;
	syncAgentWorkerBridgeConfig(
		cfg.transportMode === "relay"
			? {
					baseUrl: cfg.baseUrl,
					token,
					transportMode: cfg.transportMode,
					...(cfg.relayUrl ? { relayUrl: cfg.relayUrl } : {}),
					...(cfg.bridgeId ? { bridgeId: cfg.bridgeId } : {}),
					...(llmGpuIndex !== undefined ? { llmGpuIndex } : {}),
				}
			: {
					baseUrl: cfg.baseUrl,
					token,
					...(llmGpuIndex !== undefined ? { llmGpuIndex } : {}),
				},
	);
	return true;
}

export function getAgentBridge(): AgentBridge {
	if (customBridge) {
		return customBridge;
	}
	if (getWebChatEngine() === "local-bridge") {
		localBridgeExplicitlyDeactivated = false;
		hydrateLocalBridgeRuntime(emitWebEvent);
	} else if (!localBridgeExplicitlyDeactivated) {
		// BG-C5: Sync stored local-bridge config to worker unless explicitly deactivated [R14-M2].
		syncAgentWorkerBridgeConfig();
	}
	if (!engineRouter) {
		engineRouter = createWebChatEngineRouter({
			direct: {
				sendLine: (line) => getStartableAgentBridge().sendLine(line),
			},
			getVivari: getVivariCodexBridge,
			getLocalBridge: () => {
				if (!getLocalBridgeAgent()) {
					hydrateLocalBridgeRuntime(emitWebEvent);
				}
				return getLocalBridgeAgent();
			},
			getEngine: getWebChatEngine,
			emit: emitWebEvent,
		});
	}
	return engineRouter;
}

export function setAgentBridgeForTests(bridge: AgentBridge | null): void {
	customBridge = bridge;
}
