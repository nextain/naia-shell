/// <reference lib="webworker" />
import {
	type KnowledgeAskResult,
	type KnowledgeBackend,
	type KnowledgeGraphData,
	type KnowledgeGraphEdge,
	type KnowledgeGraphNode,
	type KnowledgeScopeInfo,
	type KnowledgeSearchHit,
	type KnowledgeStoreResult,
	makeKnowledgeSkillsExecutor,
} from "@naia-agent/adapters/knowledge-skill.js";
import type {
	ChatMessage,
	ToolCall,
	ToolExecutionResult,
} from "@naia-agent/domain/chat.js";
import {
	type AnchoredCompactionState,
	BROWSER_READ_TOOL_NAMES,
	type BrowserReadEntry,
	type BrowserReadFs,
	type BrowserReadStat,
	DEFAULT_CONVERSATION_MAX_TOKENS,
	type WebLLMEngineLike,
	makeAnchoredBrowserCompaction,
	makeBrowserReadTools,
	makePersonaSourceStore,
	makeWebLLMProvider,
	makeWorkspaceContextStore,
	startBrowserAgent,
} from "@naia-agent/composition/browser-agent.js";
import type {
	DiagnosticLog,
	ProviderChatOpts,
	ProviderPort,
} from "@naia-agent/ports/uc1.js";
import { isKioskDemo } from "../src/lib/kiosk-demo/flag";
import { SKILL_YOUTUBE_BGM } from "../src/lib/bgm-skill-spec";
import { WEB_ADK_PATH } from "../src/lib/web-runtime/web-adk-path";
import {
	WEB_LLM_DEFAULT_PROFILE,
	WEB_LLM_MODEL_ID,
	type WebLlmModelId,
	type WebLlmProfile,
	contextWindowForWebLlmProfile,
	isWebLlmModelId,
	isWebLlmProfile,
} from "../src/lib/web-runtime/webllm-model";
import {
	type ActiveSlideRequestContext,
	type AdkSnapshot,
	type DirLike,
	EMPTY_ADK_SNAPSHOT,
	buildKioskSystemPromptFromSnapshot,
	buildWebSystemPromptFromSnapshot,
	createAdkSkillsCache,
	extractActiveSlideFromChatRequest,
	makeSnapshotFs,
	readAdkSnapshot,
} from "./adk-snapshot-fs";
import {
	relayAgentPort,
	resolveWebChatTurnEnableThinking,
	wrapEngineWithEnableThinking,
} from "./agent-port-relay";
import { webGatewayBaseUrl } from "./gateway-url";
import {
	WEB_APP_TOOL_NAMES,
	WEB_NOT_YET_TOOL_NAMES,
	WEB_TIME_TOOL_NAME,
	makeWebTimeExecutor,
	withWebAppTools,
} from "./web-app-tools";
import {
	WEB_MEMORY_KNOWLEDGE_TOOL_NAMES,
	withWebMemoryKnowledgeTools,
} from "./web-memory-knowledge-tools";
import {
	WEB_BRIDGE_TOOL_NAMES,
	WEB_BRIDGE_TOOL_NAME_SET,
	type WebBridgeConfig,
	createMessagePortBridgeApprovalHandler,
	makeWebBridgeExecutor,
} from "./web-bridge-tools";
import {
	WEB_SEARCH_TOOL_NAME,
	type WebSearchConfig,
	makeWebSearchExecutor,
	webSearchToolSpec,
} from "./web-search-tool";
import type { EncryptedAccountOpfsStore } from "../src/lib/web-runtime/opfs-encrypted-store";
import { makeAccountOpfsSessionManager } from "../src/lib/web-runtime/opfs-session-key";
import { WssRelayTransport } from "../src/lib/wss-relay-transport";
import { makeOpenAICompatProvider } from "./openai-compat-provider";
import {
	type StagedTurnAttachmentItem,
	createStagedTurnAttachmentStore,
} from "./staged-turn-attachments";
import {
	COMPACTION_STATE_DIR,
	COMPACTION_STATE_FILE,
	type OpfsCompactionStateStore,
	makeOpfsCompactionStateStore,
} from "./opfs-compaction-state";
import { makeOpfsReadFs } from "./opfs-read-fs";
import {
	OPFS_WORK_WRITE_TOOL_NAMES,
	withOpfsWorkWriteTools,
} from "./opfs-work-write-tools";
import {
	compactToolsForWebLlmContext,
	computeWebLlmCompactionThreshold,
	estimateWebLlmMessagesTokens,
	estimateWebLlmToolsPromptTokens,
	resolveMaxWebLlmToolTokens,
	trimMessagesForWebLlmContext,
	type WebLlmToolSpecLike,
} from "./webllm-context-budget";

// YouTube search + iframe load can take a while on a cold kiosk.
const WEB_APP_TOOL_TIMEOUT_MS = 60_000;
// AX write/HWPX fill tools require interactive user approval code entry in ChatArea.
const WEB_AX_APPROVAL_TOOL_TIMEOUT_MS = 300_000;
const WEB_SHELL_DELEGATED_AX_TOOLS = new Set([
	"skill_ax_doc_write",
	"skill_ax_hwpx_fill",
]);
// Soft compaction trigger at 70% of the 64K conversation token budget (44,800 tokens).
const WEB_COMPACT_THRESHOLD_TOKENS = Math.floor(
	DEFAULT_CONVERSATION_MAX_TOKENS * 0.7,
);

const diag: DiagnosticLog = {
	log(message: string, ctx?: unknown) {
		const payload: {
			kind: "diag";
			level: "log";
			message: string;
			ctx?: string;
		} = {
			kind: "diag",
			level: "log",
			message,
		};
		if (ctx !== undefined) {
			payload.ctx = typeof ctx === "string" ? ctx : JSON.stringify(ctx);
		}
		self.postMessage(payload);
	},
	debug(message: string, ctx?: unknown) {
		const payload: {
			kind: "diag";
			level: "debug";
			message: string;
			ctx?: string;
		} = {
			kind: "diag",
			level: "debug",
			message,
		};
		if (ctx !== undefined) {
			payload.ctx = typeof ctx === "string" ? ctx : JSON.stringify(ctx);
		}
		self.postMessage(payload);
	},
};

type UnloadableWebLLMEngine = WebLLMEngineLike & {
	unload?: () => Promise<void> | void;
};

let engineRevision = 0;
let engineLifecycleChain: Promise<void> = Promise.resolve();

async function unloadEngineSafe(
	prevPromise: Promise<WebLLMEngineLike> | null,
): Promise<void> {
	if (!prevPromise) return;
	try {
		const prev = (await prevPromise) as UnloadableWebLLMEngine;
		if (typeof prev?.unload === "function") {
			await prev.unload();
		}
	} catch {
		// Best-effort cleanup: ignore load or unload errors from previous engine.
	}
}

function loadEngine(
	model: WebLlmModelId,
	contextWindow: number,
	profile: WebLlmProfile,
	prevPromise: Promise<WebLLMEngineLike> | null,
): Promise<WebLLMEngineLike> {
	const revision = ++engineRevision;
	const startTime = performance.now();
	let lastReportedProgress = -1;
	const reportReady = () => {
		if (revision === engineRevision) {
			self.postMessage({
				kind: "engine-ready",
				model,
				profile,
				contextWindow,
				elapsedMs: Math.round(performance.now() - startTime),
			});
		}
	};

	const run = async (): Promise<WebLLMEngineLike> => {
		await unloadEngineSafe(prevPromise);
		if (revision !== engineRevision) {
			throw new Error("webllm-superseded");
		}
		diag.debug?.("Loading browser model", { model, profile, contextWindow });
		try {
			let engine: WebLLMEngineLike;
			if (import.meta.env.VITE_NAIA_WEB_LLM === "fake") {
				const { makeFakeWebLLMEngine } = await import("./fake-engine");
				engine = makeFakeWebLLMEngine();
			} else if (
				!import.meta.env.VITE_NAIA_WEB_LLM ||
				import.meta.env.VITE_NAIA_WEB_LLM === "webllm"
			) {
				const { createWebLLMEngine } = await import("./webllm-engine");
				engine = await createWebLLMEngine(
					model,
					(p) => {
						if (revision !== engineRevision) return;
						if (p.progress - lastReportedProgress >= 0.05 || p.progress === 1) {
							lastReportedProgress = p.progress;
							self.postMessage({
								kind: "engine-progress",
								progress: p.progress,
								text: p.text,
							});
						}
					},
					{ contextWindow },
				);
			} else {
				throw new Error(
					`알 수 없는 VITE_NAIA_WEB_LLM: ${import.meta.env.VITE_NAIA_WEB_LLM}`,
				);
			}
			if (revision !== engineRevision) {
				const unloadable = engine as UnloadableWebLLMEngine;
				if (typeof unloadable.unload === "function") {
					await Promise.resolve(unloadable.unload()).catch(() => {});
				}
				throw new Error("webllm-superseded");
			}
			reportReady();
			return engine;
		} catch (err: unknown) {
			const message = err instanceof Error ? err.message : String(err);
			const name = err instanceof Error ? err.name : "Error";
			if (revision === engineRevision) {
				self.postMessage({ kind: "engine-error", name, message });
			}
			throw err;
		}
	};

	const next = engineLifecycleChain.then(run, run);
	engineLifecycleChain = next.then(
		() => undefined,
		() => undefined,
	);
	return next;
}

let selectedModel: WebLlmModelId | null = null;
let selectedProfile: WebLlmProfile = WEB_LLM_DEFAULT_PROFILE;
let selectedContextWindow: number = contextWindowForWebLlmProfile(
	WEB_LLM_DEFAULT_PROFILE,
);
let enginePromise: Promise<WebLLMEngineLike> | null = null;
let pendingUnloadPromise: Promise<WebLLMEngineLike> | null = null;

function resolveWorkerProfileAndContext(data: {
	profile?: unknown;
	contextWindow?: unknown;
}): { profile: WebLlmProfile; contextWindow: number } {
	const profile: WebLlmProfile = isWebLlmProfile(data.profile)
		? data.profile
		: data.contextWindow === 4096
			? "safe-6gb"
			: WEB_LLM_DEFAULT_PROFILE;
	const contextWindow =
		typeof data.contextWindow === "number" &&
		Number.isFinite(data.contextWindow) &&
		data.contextWindow >= 1024
			? Math.floor(data.contextWindow)
			: contextWindowForWebLlmProfile(profile);
	return { profile, contextWindow };
}

function getEngine(): Promise<WebLLMEngineLike> {
	if (!selectedModel) {
		return Promise.reject(new Error("webllm-not-started"));
	}
	if (!enginePromise) {
		const prev = pendingUnloadPromise;
		pendingUnloadPromise = null;
		enginePromise = loadEngine(
			selectedModel,
			selectedContextWindow,
			selectedProfile,
			prev,
		);
	}
	return enginePromise;
}

let connected = false;
let localBridgeConfig: WebBridgeConfig | null = null;
let pushedSnapshot: AdkSnapshot | null = null;
let masNativeAdk = false;
let onPushedSnapshotChanged: ((next: AdkSnapshot | null) => void) | null = null;
const stagedTurnAttachments = createStagedTurnAttachmentStore();
let activeChatRequestId: string | null = null;

type MasAdkRpcMethod =
	| "memory_save_fact"
	| "memory_search_facts"
	| "knowledge_store_markdown"
	| "knowledge_read_sources"
	| "write_naia_knowledge_kb"
	| "adk_read_file"
	| "adk_write_file"
	| "adk_read_file_base64"
	| "adk_write_file_base64"
	| "adk_remove_file"
	| "adk_remove_dir"
	| "adk_list_dir";

function masBytesToBase64(bytes: Uint8Array): string {
	let binary = "";
	const chunkSize = 0x8000;
	for (let i = 0; i < bytes.length; i += chunkSize) {
		binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
	}
	return btoa(binary);
}

function masBase64ToBytes(b64: string): Uint8Array {
	const binary = atob(b64);
	const out = new Uint8Array(binary.length);
	for (let i = 0; i < binary.length; i++) {
		out[i] = binary.charCodeAt(i);
	}
	return out;
}

const MAS_EXTRA_MEMORY_KNOWLEDGE_TOOL_NAMES = [
	"skill_memory_search",
	"skill_kb_compile",
	"skill_kb_search",
] as const;

const MAS_MEMORY_KNOWLEDGE_TOOL_NAME_SET: ReadonlySet<string> = new Set([
	...WEB_MEMORY_KNOWLEDGE_TOOL_NAMES,
	...MAS_EXTRA_MEMORY_KNOWLEDGE_TOOL_NAMES,
]);
const MAS_ADK_RPC_TIMEOUT_MS = 30_000;

function patchAuthErrorWireCode(rawLine: string): string {
	if (
		!rawLine.includes("PROVIDER_LOGIN_REQUIRED") &&
		!rawLine.includes("PROVIDER_AUTH_EXPIRED")
	) {
		return rawLine;
	}
	try {
		const parsed = JSON.parse(rawLine) as Record<string, unknown>;
		if (parsed && typeof parsed === "object" && parsed.type === "error") {
			if (
				parsed.code === undefined ||
				parsed.code === null ||
				parsed.code === ""
			) {
				const combined = [parsed.message, parsed.error, parsed.text]
					.filter((v): v is string => typeof v === "string")
					.join(" ");
				if (combined.includes("PROVIDER_LOGIN_REQUIRED")) {
					parsed.code = "PROVIDER_LOGIN_REQUIRED";
					return JSON.stringify(parsed);
				}
				if (combined.includes("PROVIDER_AUTH_EXPIRED")) {
					parsed.code = "PROVIDER_AUTH_EXPIRED";
					return JSON.stringify(parsed);
				}
			}
		}
	} catch {
		// non-JSON line
	}
	return rawLine;
}

function tokenizeMasText(text: string): string[] {
	const matches = text.toLowerCase().trim().match(/[\p{L}\p{N}]+/gu);
	if (!matches) return [];
	return Array.from(new Set(matches));
}

function scoreMasMatch(query: string, haystack: string): number {
	const normQuery = query.toLowerCase().trim();
	const normHay = haystack.toLowerCase().trim();
	if (!normQuery || !normHay) return 0;
	let score = normHay.includes(normQuery) ? 10 : 0;
	const qTokens = tokenizeMasText(normQuery);
	if (qTokens.length === 0) return score;
	const hTokens = tokenizeMasText(normHay);
	const hSet = new Set(hTokens);
	let matched = 0;
	for (const tok of qTokens) {
		if (hSet.has(tok)) {
			score += 4;
			matched += 1;
		} else if (normHay.includes(tok)) {
			score += 2.5;
			matched += 1;
		} else if (
			tok.length >= 2 &&
			hTokens.some((h) => h.length >= 2 && tok.includes(h))
		) {
			score += 1.5;
			matched += 1;
		}
	}
	if (matched === 0 && score === 0) return 0;
	return Math.round((score + matched / qTokens.length) * 100) / 100;
}

function extractMasSnippet(content: string, query: string, maxLen = 300): string {
	const lines = content
		.split(/\r?\n|(?<=[.!?。])\s+/)
		.map((l) => l.trim())
		.filter((l) => l.length > 0 && !/^#{1,6}\s/.test(l));
	if (lines.length === 0) return content.trim().slice(0, maxLen);
	let best = lines[0];
	let bestScore = -1;
	for (const line of lines) {
		const s = scoreMasMatch(query, line);
		if (s > bestScore) {
			bestScore = s;
			best = line;
		}
	}
	return best.slice(0, maxLen);
}

function sanitizeMasKnowledgeRelPath(rawPath: string | undefined, fallbackId: string): string {
	const trimmed = typeof rawPath === "string" ? rawPath.trim().replace(/\\/g, "/") : "";
	const cleaned = trimmed.replace(/^\/+/, "");
	if (
		cleaned &&
		!cleaned.includes("..") &&
		/\.md$/i.test(cleaned)
	) {
		return cleaned.startsWith("knowledge/") ? cleaned : `knowledge/${cleaned}`;
	}
	const safeSlug = fallbackId.replace(/[^a-zA-Z0-9._-]+/g, "-").replace(/^-+|-+$/g, "") || `note-${Date.now()}`;
	return `knowledge/${safeSlug}.md`;
}

let cachedRelayTransport: {
	key: string;
	transport: WssRelayTransport;
} | null = null;

function closeCachedRelayTransport(): void {
	if (cachedRelayTransport) {
		void cachedRelayTransport.transport.close().catch(() => {});
		cachedRelayTransport = null;
	}
}

function getOrCreateRelayTransport(
	relayUrl: string,
	bridgeId: string,
	bearerToken: string,
): WssRelayTransport {
	const key = `${relayUrl}\0${bridgeId}\0${bearerToken}`;
	if (
		cachedRelayTransport &&
		cachedRelayTransport.key === key &&
		cachedRelayTransport.transport.getState() !== "closed"
	) {
		return cachedRelayTransport.transport;
	}
	closeCachedRelayTransport();
	const transport = new WssRelayTransport({
		relayUrl,
		bridgeId,
		bearerToken,
	});
	cachedRelayTransport = { key, transport };
	return transport;
}

function normalizePushedAdkSnapshot(raw: unknown): AdkSnapshot | null {
	if (!raw || typeof raw !== "object") return null;
	const rec = raw as Record<string, unknown>;
	const rawRootFiles = rec.rootFiles;
	const rootFilesList = Array.isArray(rawRootFiles)
		? rawRootFiles.filter((item): item is string => typeof item === "string")
		: rawRootFiles instanceof Set
			? Array.from(rawRootFiles).filter(
					(item): item is string => typeof item === "string",
				)
			: [];
	const projects = Array.isArray(rec.projects)
		? rec.projects
				.filter(
					(item): item is { name: string; isDir: boolean } =>
						!!item &&
						typeof item === "object" &&
						typeof (item as { name?: unknown }).name === "string" &&
						typeof (item as { isDir?: unknown }).isDir === "boolean",
				)
				.map((item) => ({ name: item.name, isDir: item.isDir }))
		: null;
	const skills = Array.isArray(rec.skills)
		? rec.skills
				.filter(
					(item): item is { path: string; content: string } =>
						!!item &&
						typeof item === "object" &&
						typeof (item as { path?: unknown }).path === "string" &&
						typeof (item as { content?: unknown }).content === "string",
				)
				.map((item) => ({ path: item.path, content: item.content }))
		: [];
	return {
		configText: typeof rec.configText === "string" ? rec.configText : null,
		rootFiles: new Set(rootFilesList),
		projects,
		agentsText: typeof rec.agentsText === "string" ? rec.agentsText : null,
		personaText: typeof rec.personaText === "string" ? rec.personaText : null,
		rulesText: typeof rec.rulesText === "string" ? rec.rulesText : null,
		memoryText: typeof rec.memoryText === "string" ? rec.memoryText : null,
		skills,
	};
}

const accountSessionManager = isKioskDemo()
	? null
	: makeAccountOpfsSessionManager({
			getRoot: () => navigator.storage.getDirectory() as never,
			autoMigratePlaintext: true,
		});
let activeEncryptedStorePromise: Promise<EncryptedAccountOpfsStore | null> =
	Promise.resolve(null);
let accountSessionSeq = 0;
const getEncryptedStore = (): Promise<EncryptedAccountOpfsStore | null> =>
	activeEncryptedStorePromise;

function postAccountSessionReady(payload: {
	action: string;
	requestId?: string;
	ok: boolean;
	wiped?: boolean;
}): void {
	const msg: {
		kind: "account-session-ready";
		action: string;
		requestId?: string;
		ok: boolean;
		wiped?: boolean;
	} = {
		kind: "account-session-ready",
		action: payload.action,
		ok: payload.ok,
	};
	if (payload.requestId !== undefined) {
		msg.requestId = payload.requestId;
	}
	if (payload.wiped !== undefined) {
		msg.wiped = payload.wiped;
	}
	self.postMessage(msg);
}

self.addEventListener("message", (event: MessageEvent) => {
	const data = event.data;
	if (
		data &&
		typeof data === "object" &&
		data.kind === "naia-agent-account-session"
	) {
		const action = typeof data.action === "string" ? data.action : "unknown";
		const requestId =
			typeof data.requestId === "string" ? data.requestId : undefined;
		if (isKioskDemo() || !accountSessionManager) {
			postAccountSessionReady({ action, requestId, ok: false });
			return;
		}
		if (action === "open") {
			const accountId =
				typeof data.accountId === "string" ? data.accountId : null;
			const secret = typeof data.secret === "string" ? data.secret : "";
			if (accountId === null || secret.length === 0) {
				postAccountSessionReady({ action: "open", requestId, ok: false });
				return;
			}
			const seq = ++accountSessionSeq;
			const openPromise = accountSessionManager.openAccountStore(
				accountId,
				secret,
			);
			const trackedPromise = openPromise.then(
				(store) => (accountSessionSeq === seq ? store : null),
				() => null,
			);
			activeEncryptedStorePromise = trackedPromise;
			void openPromise.then(
				() => {
					postAccountSessionReady({ action: "open", requestId, ok: true });
				},
				(err: unknown) => {
					if (accountSessionSeq === seq) {
						activeEncryptedStorePromise = Promise.resolve(null);
					}
					const errName = err instanceof Error ? err.name : "Error";
					diag.log("OPFS 계정 세션 열기 실패", { errName });
					postAccountSessionReady({ action: "open", requestId, ok: false });
				},
			);
			return;
		}
		if (action === "lock") {
			accountSessionSeq += 1;
			activeEncryptedStorePromise = Promise.resolve(null);
			const accountId =
				typeof data.accountId === "string" && data.accountId.length > 0
					? data.accountId
					: undefined;
			void Promise.resolve()
				.then(() =>
					accountId !== undefined
						? accountSessionManager.lockAccount(accountId)
						: accountSessionManager.lockAll(),
				)
				.then(
					() => {
						postAccountSessionReady({ action: "lock", requestId, ok: true });
					},
					(err: unknown) => {
						const errName = err instanceof Error ? err.name : "Error";
						diag.log("OPFS 계정 세션 잠금 실패", { errName });
						postAccountSessionReady({ action: "lock", requestId, ok: false });
					},
				);
			return;
		}
		if (action === "wipe") {
			accountSessionSeq += 1;
			activeEncryptedStorePromise = Promise.resolve(null);
			const accountId =
				typeof data.accountId === "string" ? data.accountId : null;
			if (accountId === null) {
				postAccountSessionReady({
					action: "wipe",
					requestId,
					ok: false,
					wiped: false,
				});
				return;
			}
			void accountSessionManager.wipeAccount(accountId).then(
				(wiped) => {
					postAccountSessionReady({
						action: "wipe",
						requestId,
						ok: true,
						wiped,
					});
				},
				(err: unknown) => {
					const errName = err instanceof Error ? err.name : "Error";
					diag.log("OPFS 계정 세션 초기화 실패", { errName });
					postAccountSessionReady({
						action: "wipe",
						requestId,
						ok: false,
						wiped: false,
					});
				},
			);
			return;
		}
		postAccountSessionReady({ action, requestId, ok: false });
		return;
	}
	if (
		data &&
		typeof data === "object" &&
		data.kind === "stage_turn_attachments"
	) {
		if (typeof data.requestId === "string" && Array.isArray(data.items)) {
			stagedTurnAttachments.stage(
				data.requestId,
				data.items as readonly StagedTurnAttachmentItem[],
			);
		}
		return;
	}
	if (
		data &&
		typeof data === "object" &&
		data.kind === "clear_turn_attachments"
	) {
		if (typeof data.requestId === "string") {
			stagedTurnAttachments.clear(data.requestId);
			if (activeChatRequestId === data.requestId) {
				activeChatRequestId = null;
			}
		}
		return;
	}
	if (
		data &&
		typeof data === "object" &&
		data.kind === "naia-agent-adk-snapshot"
	) {
		if (typeof data.masNativeAdk === "boolean") {
			masNativeAdk = data.masNativeAdk;
		}
		pushedSnapshot = normalizePushedAdkSnapshot(data.snapshot);
		onPushedSnapshotChanged?.(pushedSnapshot);
		return;
	}
	if (
		data &&
		typeof data === "object" &&
		data.kind === "naia-agent-bridge-config"
	) {
		const baseUrl =
			typeof data.baseUrl === "string" && data.baseUrl.trim()
				? data.baseUrl.trim()
				: null;
		const token =
			typeof data.token === "string" && data.token.trim()
				? data.token.trim()
				: null;
		const transportMode =
			data.transportMode === "relay" ? ("relay" as const) : ("http" as const);
		const relayUrl =
			typeof data.relayUrl === "string" && data.relayUrl.trim()
				? data.relayUrl.trim()
				: undefined;
		const bridgeId =
			typeof data.bridgeId === "string" && data.bridgeId.trim()
				? data.bridgeId.trim()
				: undefined;
		const llmGpuIndex =
			typeof data.llmGpuIndex === "number" &&
			Number.isInteger(data.llmGpuIndex) &&
			data.llmGpuIndex >= 0
				? data.llmGpuIndex
				: undefined;
		localBridgeConfig =
			baseUrl && token
				? { baseUrl, token, transportMode, relayUrl, bridgeId, llmGpuIndex }
				: null;
		const nextRelayKey =
			localBridgeConfig?.transportMode === "relay" &&
			localBridgeConfig.relayUrl &&
			localBridgeConfig.bridgeId
				? `${localBridgeConfig.relayUrl}\0${localBridgeConfig.bridgeId}\0${localBridgeConfig.token}`
				: null;
		if (!nextRelayKey || cachedRelayTransport?.key !== nextRelayKey) {
			closeCachedRelayTransport();
		}
		return;
	}
	if (
		data &&
		typeof data === "object" &&
		data.kind === "naia-agent-select-model"
	) {
		if (data.model === null) {
			engineRevision += 1;
			selectedModel = null;
			const prev = enginePromise ?? pendingUnloadPromise;
			enginePromise = null;
			pendingUnloadPromise = null;
			if (prev) {
				engineLifecycleChain = engineLifecycleChain.then(
					() => unloadEngineSafe(prev),
					() => unloadEngineSafe(prev),
				);
			}
		} else if (typeof data.model === "string" && isWebLlmModelId(data.model)) {
			const resolved = resolveWorkerProfileAndContext(data);
			if (
				selectedModel !== data.model ||
				selectedContextWindow !== resolved.contextWindow ||
				selectedProfile !== resolved.profile
			) {
				if (enginePromise) {
					pendingUnloadPromise = enginePromise;
				}
				selectedModel = data.model;
				selectedProfile = resolved.profile;
				selectedContextWindow = resolved.contextWindow;
				enginePromise = null;
			}
			getEngine().catch(() => {});
		} else {
			self.postMessage({
				kind: "engine-error",
				name: "InvalidModel",
				message: `허용되지 않은 모델: ${String(data.model)}`,
			});
		}
		return;
	}
	if (data && typeof data === "object" && data.kind === "naia-agent-connect") {
		if (connected) {
			diag.log("이미 연결된 Worker에 중복 naia-agent-connect 수신");
			return;
		}
		connected = true;
		const port = event.ports[0];
		if (!port) {
			diag.log("naia-agent-connect에 MessagePort 누락");
			return;
		}

		if (typeof data.masNativeAdk === "boolean") {
			masNativeAdk = data.masNativeAdk;
		}

		if (data.model === undefined) {
			selectedModel = isKioskDemo() ? null : WEB_LLM_MODEL_ID;
		} else if (data.model === null) {
			selectedModel = null;
		} else if (typeof data.model === "string") {
			if (isWebLlmModelId(data.model)) {
				selectedModel = data.model;
			} else {
				self.postMessage({
					kind: "engine-error",
					name: "InvalidModel",
					message: `허용되지 않은 모델: ${data.model}`,
				});
				selectedModel = null;
			}
		} else {
			selectedModel = null;
		}

		const resolvedConnect = resolveWorkerProfileAndContext(data);
		selectedProfile = resolvedConnect.profile;
		selectedContextWindow = resolvedConnect.contextWindow;

		if (selectedModel) {
			// Warm-up only: a failure is already reported to the UI as engine-error.
			getEngine().catch(() => {});
		}

		const kioskSpecs = isKioskDemo()
			? makeKnowledgeSkillsExecutor().specs()
			: [];
		const kiosk = isKioskDemo() ? awaitKioskTools() : null;
		let snapshot: AdkSnapshot = pushedSnapshot ?? EMPTY_ADK_SNAPSHOT;
		onPushedSnapshotChanged = (next) => {
			if (next) {
				snapshot = next;
			}
		};
		let activeEnableThinking = false;
		let activeSlideContext: ActiveSlideRequestContext | null = null;
		const webSearchConfig: WebSearchConfig = {};
		const updateWebSearchConfig = (patch: {
			baseUrl?: unknown;
			labGatewayUrl?: unknown;
			apiKey?: unknown;
			naiaKey?: unknown;
		}) => {
			const nextBaseUrl =
				typeof patch.baseUrl === "string" && patch.baseUrl.trim()
					? patch.baseUrl.trim()
					: typeof patch.labGatewayUrl === "string" && patch.labGatewayUrl.trim()
						? patch.labGatewayUrl.trim()
						: undefined;
			if (nextBaseUrl) webSearchConfig.baseUrl = nextBaseUrl;
			const nextApiKey =
				typeof patch.naiaKey === "string" && patch.naiaKey.trim()
					? patch.naiaKey.trim()
					: typeof patch.apiKey === "string" && patch.apiKey.trim()
						? patch.apiKey.trim()
						: undefined;
			if (nextApiKey) webSearchConfig.apiKey = nextApiKey;
		};
		const getAdkRoot = async (): Promise<DirLike> =>
			masNativeAdk
				? (makeMasAdkDirectoryHandle() as unknown as DirLike)
				: navigator.storage.getDirectory();
		const skillsCache = createAdkSkillsCache();
		const refresh = async (rawLine: string) => {
			try {
				const parsed = JSON.parse(rawLine) as {
					requestId?: unknown;
					provider?: {
						baseUrl?: unknown;
						labGatewayUrl?: unknown;
						apiKey?: unknown;
						naiaKey?: unknown;
					};
				};
				if (typeof parsed?.requestId === "string" && parsed.requestId.trim()) {
					activeChatRequestId = parsed.requestId.trim();
				}
				if (parsed?.provider && typeof parsed.provider === "object") {
					updateWebSearchConfig(parsed.provider);
				}
			} catch {
				// ignore
			}
			activeSlideContext = extractActiveSlideFromChatRequest(rawLine);
			if (kiosk) await (await kiosk).refresh(activeSlideContext);
			snapshot = pushedSnapshot
				? pushedSnapshot
				: await readAdkSnapshot(getAdkRoot, { skillsCache });
			activeEnableThinking = resolveWebChatTurnEnableThinking(
				rawLine,
				snapshot.configText,
			);
		};

		const localToolNames = isKioskDemo()
			? [
					...BROWSER_READ_TOOL_NAMES,
					...kioskSpecs.map((s) => s.name),
					SKILL_YOUTUBE_BGM.name,
					WEB_TIME_TOOL_NAME,
				]
			: [
					...BROWSER_READ_TOOL_NAMES,
					...OPFS_WORK_WRITE_TOOL_NAMES,
					...WEB_APP_TOOL_NAMES,
					...WEB_MEMORY_KNOWLEDGE_TOOL_NAMES,
					SKILL_YOUTUBE_BGM.name,
					WEB_SEARCH_TOOL_NAME,
					...WEB_BRIDGE_TOOL_NAMES,
				];

		// Each engine shares one provider and one generation lock across its turns.
		const localProviders = new WeakMap<Promise<WebLLMEngineLike>, ProviderPort>();
		let activeCompaction: ReturnType<typeof makeAnchoredBrowserCompaction> | null =
			null;
		const sessionPromptCacheSeed =
			typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
				? crypto.randomUUID()
				: `session-${Date.now()}-${Math.random().toString(36).slice(2)}`;
		let cachedNextainProvider: { cacheKey: string; provider: ProviderPort } | null = null;

		const provider: ProviderPort = {
			chat(config, messages, opts) {
				updateWebSearchConfig({
					labGatewayUrl: config.labGatewayUrl,
					naiaKey: config.naiaKey,
					apiKey: config.apiKey,
				});
				if (config.provider === "webllm") {
					if (!selectedModel) throw new Error("webllm-not-started");
					const engine = getEngine();
					let localProvider = localProviders.get(engine);
					if (!localProvider) {
						localProvider = makeWebLLMProvider({
							getEngine: async () => wrapEngineWithEnableThinking(
								await engine,
								() => activeEnableThinking,
							),
							model: selectedModel,
							toolNames: localToolNames,
						});
						localProviders.set(engine, localProvider);
					}
					const activeWindow = selectedContextWindow;
					const webllmThreshold = computeWebLlmCompactionThreshold(activeWindow);
					const resolvedLocalProvider = localProvider;
					return (async function* () {
						let candidateMessages: readonly ChatMessage[] = messages;
						if (
							activeCompaction &&
							estimateWebLlmMessagesTokens(messages) > webllmThreshold
						) {
							const systemMsgs = messages.filter((m) => m.role === "system");
							const nonSystemMsgs = messages.filter((m) => m.role !== "system");
							if (nonSystemMsgs.length > 2) {
								try {
									const compacted = await activeCompaction.compact({
										sessionId: sessionPromptCacheSeed,
										keepTail: 2,
										targetTokens: webllmThreshold,
										messages: nonSystemMsgs,
									});
									if (
										compacted &&
										typeof compacted.recap === "string" &&
										compacted.recap.trim().length > 0 &&
										compacted.droppedCount > 0
									) {
										const keptTail = nonSystemMsgs.slice(compacted.droppedCount);
										candidateMessages = [
											...systemMsgs,
											{
												role: "system",
												content: `[이전 대화 요약]\n${compacted.recap.trim()}`,
											} as ChatMessage,
											...keptTail,
										];
									}
								} catch {
									// Fall through to deterministic context-budget trimming.
								}
							}
						}
						// The provider appends opts.tools as a `<tools>` block AFTER
						// trimming, so budget that block first: compress the tool
						// schemas to the window's tool budget, reserve their exact
						// token cost, then trim messages into the remainder. Keeps
						// messages + <tools> within the window on turn 1, where
						// the old code overflowed (8482 > 8192) 100% of the time.
						const rawTools = (
							opts as { tools?: unknown } | undefined
						)?.tools;
						let budgetedOpts = opts;
						let reservedExtraTokens = 0;
						if (Array.isArray(rawTools) && rawTools.length > 0) {
							const maxToolTokens =
								resolveMaxWebLlmToolTokens(activeWindow);
							const budgetedTools = compactToolsForWebLlmContext(
								rawTools as WebLlmToolSpecLike[],
								localToolNames,
								maxToolTokens,
							);
							reservedExtraTokens =
								estimateWebLlmToolsPromptTokens(
									budgetedTools,
									localToolNames,
								);
							budgetedOpts = {
								...(opts as ProviderChatOpts),
								tools: budgetedTools as unknown as ProviderChatOpts["tools"],
							};
						}
						const trimmedMessages = trimMessagesForWebLlmContext(
							candidateMessages,
							activeWindow,
							{ reservedExtraTokens },
						);
						yield* resolvedLocalProvider.chat(
							config,
							trimmedMessages,
							budgetedOpts,
						);
					})();
				}
				if (config.provider === "local-openai") {
					const bridgeCfg = isKioskDemo() ? null : localBridgeConfig;
					const localBase =
						bridgeCfg?.baseUrl
							? `${bridgeCfg.baseUrl.replace(/\/+$/, "")}/v1/llm`
							: null;
					if (!localBase || !bridgeCfg?.token) {
						throw new Error("Local bridge must be paired to use local-openai provider");
					}
					const bridgeToken = bridgeCfg.token;
					const relayUrl =
						bridgeCfg.transportMode === "relay" ? bridgeCfg.relayUrl : undefined;
					const bridgeId =
						bridgeCfg.transportMode === "relay" ? bridgeCfg.bridgeId : undefined;
					const relayFetch =
						relayUrl && bridgeId
							? async (
									url: string,
									init: {
										method: string;
										headers: Record<string, string>;
										body: string;
										signal?: AbortSignal;
									},
								) => {
									const parsed = new URL(url, "http://127.0.0.1");
									const relay = getOrCreateRelayTransport(
										relayUrl,
										bridgeId,
										bridgeToken,
									);
									let parsedBody: string | Record<string, unknown> = init.body;
									try {
										parsedBody = JSON.parse(init.body) as Record<string, unknown>;
									} catch {
										// keep raw string body
									}
									const acceptHeader =
										Object.entries(init.headers).find(
											([k]) => k.toLowerCase() === "accept",
										)?.[1] ?? "";
									const wantsStream =
										(typeof parsedBody === "object" &&
											parsedBody !== null &&
											(parsedBody as Record<string, unknown>).stream === true) ||
										acceptHeader.toLowerCase().includes("text/event-stream");
									const rpcReq = {
										method: init.method,
										path: `${parsed.pathname}${parsed.search}`,
										headers: init.headers,
										body: parsedBody,
										token: bridgeToken,
									};
									const encoder = new TextEncoder();
									if (!wantsStream) {
										const rpcRes = await relay.request(rpcReq, {
											signal: init.signal,
											timeoutMs: 300_000,
										});
										const bytes =
											rpcRes.bodyBytes.byteLength > 0
												? new Uint8Array(rpcRes.bodyBytes)
												: rpcRes.bodyJson !== undefined
													? encoder.encode(JSON.stringify(rpcRes.bodyJson))
													: new Uint8Array(0);
										const stream = new ReadableStream<Uint8Array>({
											start(controller) {
												if (bytes.byteLength > 0) {
													controller.enqueue(bytes);
												}
												controller.close();
											},
										});
										return {
											ok: rpcRes.status >= 200 && rpcRes.status < 300,
											status: rpcRes.status,
											statusText:
												rpcRes.status >= 200 && rpcRes.status < 300
													? "OK"
													: `HTTP ${rpcRes.status}`,
											body: stream,
										};
									}

									let streamController: ReadableStreamDefaultController<Uint8Array> | null =
										null;
									let streamClosed = false;
									let settledResponse = false;

									const closeStreamSafe = () => {
										if (streamClosed) return;
										streamClosed = true;
										try {
											streamController?.close();
										} catch {
											// already closed or errored
										}
									};
									const errorStreamSafe = (err: unknown) => {
										if (streamClosed) return;
										streamClosed = true;
										try {
											streamController?.error(err);
										} catch {
											// already closed or errored
										}
									};
									const enqueueSsePayload = (payload: string) => {
										if (streamClosed || !streamController) return;
										streamController.enqueue(
											encoder.encode(`data: ${payload}\n\n`),
										);
									};

									const stream = new ReadableStream<Uint8Array>({
										start(controller) {
											streamController = controller;
										},
										cancel() {
											streamClosed = true;
										},
									});

									return await new Promise<{
										ok: boolean;
										status: number;
										statusText: string;
										body: ReadableStream<Uint8Array>;
									}>((resolve, reject) => {
										const resolveStreamingOnce = () => {
											if (settledResponse) return;
											settledResponse = true;
											resolve({
												ok: true,
												status: 200,
												statusText: "OK",
												body: stream,
											});
										};

										void relay
											.requestStream(
												rpcReq,
												{
													onEvent(event, data) {
														resolveStreamingOnce();
														if (event === "error") {
															const errPayload =
																data && typeof data === "object"
																	? { error: data }
																	: {
																			error: {
																				message: String(
																					data ?? "Relay stream error",
																				),
																			},
																		};
															enqueueSsePayload(JSON.stringify(errPayload));
															closeStreamSafe();
															return;
														}
														if (event === "done") {
															if (
																data &&
																typeof data === "object" &&
																("choices" in
																	(data as Record<string, unknown>) ||
																	"usage" in
																		(data as Record<string, unknown>))
															) {
																enqueueSsePayload(JSON.stringify(data));
															}
															enqueueSsePayload("[DONE]");
															closeStreamSafe();
															return;
														}
														const payload =
															typeof data === "string"
																? data
																: JSON.stringify(data);
														enqueueSsePayload(payload);
														if (payload.trim() === "[DONE]") {
															closeStreamSafe();
														}
													},
												},
												{ signal: init.signal, timeoutMs: 300_000 },
											)
											.then((rpcRes) => {
												if (!settledResponse) {
													settledResponse = true;
													const bytes =
														rpcRes.bodyBytes.byteLength > 0
															? new Uint8Array(rpcRes.bodyBytes)
															: rpcRes.bodyJson !== undefined
																? encoder.encode(
																		JSON.stringify(rpcRes.bodyJson),
																	)
																: new Uint8Array(0);
													if (bytes.byteLength > 0) {
														streamController?.enqueue(bytes);
													}
													closeStreamSafe();
													resolve({
														ok: rpcRes.status >= 200 && rpcRes.status < 300,
														status: rpcRes.status,
														statusText:
															rpcRes.status >= 200 && rpcRes.status < 300
																? "OK"
																: `HTTP ${rpcRes.status}`,
														body: stream,
													});
												} else {
													closeStreamSafe();
												}
											})
											.catch((err) => {
												if (!settledResponse) {
													settledResponse = true;
													reject(err);
												} else {
													errorStreamSafe(err);
												}
											});
									});
								}
							: undefined;
					const llmGpuIndex =
						typeof bridgeCfg.llmGpuIndex === "number" &&
						Number.isInteger(bridgeCfg.llmGpuIndex) &&
						bridgeCfg.llmGpuIndex >= 0
							? bridgeCfg.llmGpuIndex
							: undefined;
					const baseFetch =
						relayFetch ??
						(globalThis.fetch as unknown as NonNullable<typeof relayFetch>);
					const localFetch =
						llmGpuIndex !== undefined
							? async (
									url: string,
									init: {
										method: string;
										headers: Record<string, string>;
										body: string;
										signal?: AbortSignal;
									},
								) => {
									let nextBody = init.body;
									try {
										const parsed = JSON.parse(init.body) as Record<
											string,
											unknown
										>;
										if (
											parsed &&
											typeof parsed === "object" &&
											!Array.isArray(parsed)
										) {
											parsed.gpuIndex = llmGpuIndex;
											nextBody = JSON.stringify(parsed);
										}
									} catch {
										// keep original body
									}
									return baseFetch(url, { ...init, body: nextBody });
								}
							: relayFetch;
					const localOpenAi = makeOpenAICompatProvider({
						baseUrl: localBase,
						apiKey: bridgeCfg.token,
						auth: "bearer",
						supportsTools: true,
						...(localFetch ? { fetch: localFetch } : {}),
					});
					const hydratedMessages = stagedTurnAttachments.hydrateMessages(
						messages,
						activeChatRequestId,
					);
					return localOpenAi.chat(config, hydratedMessages, opts);
				}
				if (config.provider !== "nextain")
					throw new Error(`Unsupported web provider: ${config.provider}`);
				if (!config.naiaKey) {
					const err = new Error(
						"PROVIDER_LOGIN_REQUIRED: Naia account authentication required",
					) as Error & { code?: string };
					err.code = "PROVIDER_LOGIN_REQUIRED";
					throw err;
				}
				const baseUrl = webGatewayBaseUrl(config.labGatewayUrl);
				const cacheKey = `${baseUrl}\0${config.naiaKey}`;
				if (!cachedNextainProvider || cachedNextainProvider.cacheKey !== cacheKey) {
					cachedNextainProvider = {
						cacheKey,
						provider: makeOpenAICompatProvider({
							baseUrl,
							apiKey: config.naiaKey,
							auth: "x-anyllm",
							supportsTools: true,
							supportsThinkingLevel: true,
							echoReasoningContent: true,
							promptCacheShard: true,
							promptCacheSeed: sessionPromptCacheSeed,
						}),
					};
				}
				const hydratedMessages = stagedTurnAttachments.hydrateMessages(
					messages,
					activeChatRequestId,
				);
				return cachedNextainProvider.provider.chat(config, hydratedMessages, opts);
			},
		};

		let masRpcSeq = 0;
		const callMasAdkRpc = <T = unknown>(
			method: MasAdkRpcMethod,
			params: Record<string, unknown>,
			signal?: AbortSignal,
		): Promise<T> =>
			new Promise<T>((resolve, reject) => {
				if (signal?.aborted) {
					reject(new Error("cancelled"));
					return;
				}
				const requestId = `mas-adk-rpc-${Date.now()}-${++masRpcSeq}`;
				let settled = false;
				const cleanup = () => {
					clearTimeout(timer);
					port.removeEventListener("message", onMessage);
					signal?.removeEventListener("abort", onAbort);
				};
				const finishOk = (value: T) => {
					if (settled) return;
					settled = true;
					cleanup();
					resolve(value);
				};
				const finishErr = (err: Error) => {
					if (settled) return;
					settled = true;
					cleanup();
					reject(err);
				};
				const onAbort = () => finishErr(new Error("cancelled"));
				const onMessage = (ev: MessageEvent) => {
					const msg = ev.data as {
						kind?: unknown;
						requestId?: unknown;
						ok?: unknown;
						result?: unknown;
						error?: unknown;
					} | null;
					if (
						!msg ||
						typeof msg !== "object" ||
						msg.kind !== "mas_adk_rpc_res" ||
						msg.requestId !== requestId
					) {
						return;
					}
					if (msg.ok === true) {
						finishOk(msg.result as T);
					} else {
						finishErr(
							new Error(
								typeof msg.error === "string" && msg.error.trim()
									? msg.error
									: `${method} failed`,
							),
						);
					}
				};
				const timer = setTimeout(
					() => finishErr(new Error(`MAS ADK RPC timeout: ${method}`)),
					MAS_ADK_RPC_TIMEOUT_MS,
				);
				port.addEventListener("message", onMessage);
				signal?.addEventListener("abort", onAbort, { once: true });
				port.postMessage({
					kind: "mas_adk_rpc_req",
					requestId,
					method,
					params,
				});
			});

		const makeNotFoundError = (path: string) =>
			Object.assign(new Error(`Not found: ${path}`), { name: "NotFoundError" });

		const masReadFs: BrowserReadFs = {
			async stat(segments: readonly string[]): Promise<BrowserReadStat> {
				if (segments.length === 0) {
					return { kind: "directory" };
				}
				const relPath = segments.join("/");
				try {
					const content = await callMasAdkRpc<string | null>("adk_read_file", {
						relPath,
					});
					if (typeof content === "string") {
						return {
							kind: "file",
							size: new TextEncoder().encode(content).byteLength,
						};
					}
				} catch {
					// Directory or unreadable file — check parent directory listing below.
				}
				const leaf = segments[segments.length - 1];
				const parentRel = segments.slice(0, -1).join("/");
				try {
					const entries = await callMasAdkRpc<string[]>(
						"adk_list_dir",
						parentRel ? { relPath: parentRel } : {},
					);
					if (Array.isArray(entries) && entries.includes(leaf)) {
						return { kind: "directory" };
					}
				} catch {
					// parent missing
				}
				return null;
			},
			async list(segments: readonly string[]): Promise<readonly BrowserReadEntry[]> {
				const relPath = segments.join("/");
				const entries = await callMasAdkRpc<string[]>(
					"adk_list_dir",
					relPath ? { relPath } : {},
				);
				if (!Array.isArray(entries)) return [];
				const results: BrowserReadEntry[] = await Promise.all(
					entries.map(async (name) => {
						const childRel = relPath ? `${relPath}/${name}` : name;
						try {
							const content = await callMasAdkRpc<string | null>(
								"adk_read_file",
								{ relPath: childRel },
							);
							if (typeof content === "string") {
								return { name, kind: "file" as const };
							}
						} catch {
							// treat as directory
						}
						return { name, kind: "directory" as const };
					}),
				);
				return results;
			},
			async readText(segments: readonly string[]): Promise<string> {
				if (segments.length === 0) {
					throw new Error("readText called with empty segments");
				}
				const relPath = segments.join("/");
				const content = await callMasAdkRpc<string | null>("adk_read_file", {
					relPath,
				});
				if (typeof content !== "string") {
					throw makeNotFoundError(relPath);
				}
				return content;
			},
		};

		const opfsReadFs = makeOpfsReadFs(() => navigator.storage.getDirectory());
		const browserReadFs: BrowserReadFs = {
			stat: (segments) =>
				masNativeAdk ? masReadFs.stat(segments) : opfsReadFs.stat(segments),
			list: (segments) =>
				masNativeAdk ? masReadFs.list(segments) : opfsReadFs.list(segments),
			readText: (segments) =>
				masNativeAdk
					? masReadFs.readText(segments)
					: opfsReadFs.readText(segments),
		};

		const makeMasAdkDirectoryHandle = (prefix: readonly string[] = []) => {
			const makeFileHandle = (fileRelPath: string, initialBase64?: string) => ({
				kind: "file" as const,
				name: fileRelPath.split("/").pop() ?? fileRelPath,
				async getFile() {
					const b64 =
						initialBase64 !== undefined
							? initialBase64
							: await callMasAdkRpc<string | null>("adk_read_file_base64", {
									relPath: fileRelPath,
								});
					if (typeof b64 !== "string") {
						throw makeNotFoundError(fileRelPath);
					}
					const bytes = masBase64ToBytes(b64);
					return {
						size: bytes.byteLength,
						text: async () => new TextDecoder().decode(bytes),
						arrayBuffer: async () =>
							bytes.buffer.slice(
								bytes.byteOffset,
								bytes.byteOffset + bytes.byteLength,
							),
					};
				},
				async createWritable() {
					const chunks: Uint8Array[] = [];
					const textChunks: string[] = [];
					let hasBinary = false;
					return {
						async write(data: string | Blob | Uint8Array | ArrayBuffer) {
							if (typeof data === "string") {
								textChunks.push(data);
								chunks.push(new TextEncoder().encode(data));
							} else if (data instanceof Uint8Array) {
								hasBinary = true;
								chunks.push(data);
							} else if (data instanceof ArrayBuffer) {
								hasBinary = true;
								chunks.push(new Uint8Array(data));
							} else {
								hasBinary = true;
								chunks.push(new Uint8Array(await data.arrayBuffer()));
							}
						},
						async close() {
							if (!hasBinary) {
								await callMasAdkRpc("adk_write_file", {
									relPath: fileRelPath,
									content: textChunks.join(""),
								});
								return;
							}
							const total = chunks.reduce((sum, c) => sum + c.byteLength, 0);
							const merged = new Uint8Array(total);
							let offset = 0;
							for (const c of chunks) {
								merged.set(c, offset);
								offset += c.byteLength;
							}
							await callMasAdkRpc("adk_write_file_base64", {
								relPath: fileRelPath,
								dataBase64: masBytesToBase64(merged),
							});
						},
					};
				},
			});

			const dirHandle = {
				kind: "directory" as const,
				name: prefix[prefix.length - 1] ?? "",
				async getDirectoryHandle(
					name: string,
					opts?: { create?: boolean },
				): Promise<unknown> {
					// Map OPFS-prefixed `naia-adk/...` onto the native `{adkPath}` root.
					if (prefix.length === 0 && name === "naia-adk") {
						return makeMasAdkDirectoryHandle([]);
					}
					const parentRel = prefix.join("/");
					if (!opts?.create) {
						const entries = await callMasAdkRpc<string[]>(
							"adk_list_dir",
							parentRel ? { relPath: parentRel } : {},
						).catch(() => [] as string[]);
						if (!Array.isArray(entries) || !entries.includes(name)) {
							throw makeNotFoundError(
								parentRel ? `${parentRel}/${name}` : name,
							);
						}
					}
					return makeMasAdkDirectoryHandle([...prefix, name]);
				},
				async getFileHandle(name: string, opts?: { create?: boolean }) {
					const fileRelPath = [...prefix, name].join("/");
					if (!opts?.create) {
						const b64 = await callMasAdkRpc<string | null>(
							"adk_read_file_base64",
							{ relPath: fileRelPath },
						).catch(() => null);
						if (typeof b64 !== "string") {
							throw makeNotFoundError(fileRelPath);
						}
						return makeFileHandle(fileRelPath, b64);
					}
					return makeFileHandle(fileRelPath);
				},
				async removeEntry(name: string, opts?: { recursive?: boolean }) {
					const targetRelPath = [...prefix, name].join("/");
					if (!targetRelPath) {
						throw new Error("cannot remove ADK root");
					}
					if (opts?.recursive) {
						try {
							await callMasAdkRpc("adk_remove_dir", {
								relPath: targetRelPath,
							});
							return;
						} catch (err) {
							const msg = err instanceof Error ? err.message : String(err);
							if (!msg.includes("not a directory")) {
								throw err;
							}
						}
						await callMasAdkRpc("adk_remove_file", {
							relPath: targetRelPath,
						});
						return;
					}
					try {
						await callMasAdkRpc("adk_remove_file", {
							relPath: targetRelPath,
						});
					} catch (err) {
						const msg = err instanceof Error ? err.message : String(err);
						if (msg.includes("is a directory")) {
							await callMasAdkRpc("adk_remove_dir", {
								relPath: targetRelPath,
							});
							return;
						}
						throw err;
					}
				},
				async *keys(): AsyncIterable<string> {
					const relPath = prefix.join("/");
					const entries = await callMasAdkRpc<string[]>(
						"adk_list_dir",
						relPath ? { relPath } : {},
					).catch(() => [] as string[]);
					for (const entry of Array.isArray(entries) ? entries : []) {
						yield entry;
					}
				},
				async *values(): AsyncIterable<{ kind: "file" | "directory"; name: string }> {
					const listed = await masReadFs.list(prefix);
					for (const entry of listed) {
						yield entry;
					}
				},
			};
			return dirHandle;
		};

		const browserReadTools = makeBrowserReadTools({
			fs: browserReadFs,
		});
		// get_time / memo_* + OPFS (or native MAS ADK) memory & knowledge skills. Kiosk stays read-only.
		const baseToolExecutor = isKioskDemo()
			? browserReadTools
			: withOpfsWorkWriteTools(
					withWebMemoryKnowledgeTools(
						withWebAppTools(browserReadTools, {
							getRoot: async () =>
								masNativeAdk
									? (makeMasAdkDirectoryHandle() as never)
									: (navigator.storage.getDirectory() as never),
						}),
						{
							getRoot: () => navigator.storage.getDirectory() as never,
							getEncryptedStore,
						},
					),
					{
						getRoot: async () =>
							masNativeAdk
								? (makeMasAdkDirectoryHandle() as never)
								: (navigator.storage.getDirectory() as never),
					},
				);

		async function awaitKioskTools() {
			const mod = await import("./kiosk-knowledge");
			return mod.makeKioskKnowledgeTools(baseToolExecutor);
		}
		const webBgmToolSpec = {
			name: SKILL_YOUTUBE_BGM.name,
			description: SKILL_YOUTUBE_BGM.description,
			parameters: SKILL_YOUTUBE_BGM.parameters,
		};
		// skill_youtube_bgm is owned by the shell (BgmPlayer). Delegate it the same
		// way the native agent does: emit app_tool_call on the chat stream and wait
		// for the shell's app_tool_result.
		const pendingAppTools = new Map<
			string,
			(r: { output: string; isError?: boolean }) => void
		>();
		const executeShellDelegatedTool = (
			call: Parameters<typeof baseToolExecutor.execute>[0],
			opts: Parameters<typeof baseToolExecutor.execute>[1],
			timeoutMs: number,
		): ReturnType<typeof baseToolExecutor.execute> =>
			new Promise((resolve) => {
				if (!opts.requestId) {
					resolve({ output: "Error: missing requestId", isError: true });
					return;
				}
				const settle = (r: { output: string; isError?: boolean }) => {
					if (!pendingAppTools.delete(call.id)) return;
					clearTimeout(timer);
					resolve(r);
				};
				const timer = setTimeout(
					() => settle({ output: "Error: app tool timeout", isError: true }),
					timeoutMs,
				);
				pendingAppTools.set(call.id, settle);
				opts.signal?.addEventListener("abort", () =>
					settle({ output: "Error: cancelled", isError: true }),
				);
				port.postMessage(
					JSON.stringify({
						type: "app_tool_call",
						requestId: opts.requestId,
						toolCallId: call.id,
						toolName: call.name,
						args:
							call.args && typeof call.args === "object" ? call.args : {},
					}),
				);
			});
		function consumeAppToolResult(rawLine: string): boolean {
			let parsed: {
				type?: unknown;
				toolCallId?: unknown;
				result?: unknown;
				success?: unknown;
			};
			try {
				parsed = JSON.parse(rawLine);
			} catch {
				return false;
			}
			if (
				!parsed ||
				parsed.type !== "app_tool_result" ||
				typeof parsed.toolCallId !== "string"
			)
				return false;
			const settle = pendingAppTools.get(parsed.toolCallId);
			if (!settle) return false;
			settle({
				output: typeof parsed.result === "string" ? parsed.result : "",
				isError: parsed.success === false,
			});
			return true;
		}
		const kioskTime = makeWebTimeExecutor();
		const webSearchExecutor = makeWebSearchExecutor({
			getConfig: () => webSearchConfig,
		});
		const webBridgeExecutor = makeWebBridgeExecutor({
			getConfig: () => (isKioskDemo() ? null : localBridgeConfig),
			onApprovalRequired: createMessagePortBridgeApprovalHandler(port),
		});

		interface NativeMasKnowledgeDoc {
			id: string;
			title: string;
			content: string;
			sourcePath: string;
			sourceUri: string;
			updatedAt: number;
		}

		const collectNativeMasKnowledgeDocs = async (
			signal?: AbortSignal,
		): Promise<NativeMasKnowledgeDoc[]> => {
			let relFiles = await callMasAdkRpc<string[]>(
				"knowledge_read_sources",
				{},
				signal,
			).catch(() => [] as string[]);
			if (!Array.isArray(relFiles) || relFiles.length === 0) {
				const dirEntries = await callMasAdkRpc<string[]>(
					"adk_list_dir",
					{ relPath: "knowledge" },
					signal,
				).catch(() => [] as string[]);
				relFiles = Array.isArray(dirEntries)
					? dirEntries.filter((n) => typeof n === "string" && /\.md$/i.test(n))
					: [];
			}
			const docs: NativeMasKnowledgeDoc[] = [];
			const seen = new Set<string>();
			for (const rawFile of relFiles) {
				if (typeof rawFile !== "string") continue;
				const trimmedRaw = rawFile.trim().replace(/\\/g, "/");
				const isAbs = trimmedRaw.startsWith("/");
				const normalized = isAbs
					? trimmedRaw
					: trimmedRaw.replace(/^\.\/+/, "").replace(/^\/+/, "");
				if (!normalized || seen.has(normalized)) continue;
				let relPath = normalized;
				let content: string | null = null;
				if (isAbs || normalized.startsWith("knowledge/")) {
					content = await callMasAdkRpc<string | null>(
						"adk_read_file",
						{ relPath: normalized },
						signal,
					).catch(() => null);
				} else if (normalized.includes("/")) {
					content = await callMasAdkRpc<string | null>(
						"adk_read_file",
						{ relPath: normalized },
						signal,
					).catch(() => null);
					if (content === null) {
						relPath = `knowledge/${normalized}`;
						content = await callMasAdkRpc<string | null>(
							"adk_read_file",
							{ relPath },
							signal,
						).catch(() => null);
					}
				} else {
					relPath = `knowledge/${normalized}`;
					content = await callMasAdkRpc<string | null>(
						"adk_read_file",
						{ relPath },
						signal,
					).catch(() => null);
					if (content === null) {
						relPath = normalized;
						content = await callMasAdkRpc<string | null>(
							"adk_read_file",
							{ relPath },
							signal,
						).catch(() => null);
					}
				}
				if (typeof content !== "string" || !content.trim()) continue;
				seen.add(normalized);
				const trimmed = content.trim();
				const heading = trimmed.match(/^#\s+(.+)/m)?.[1]?.trim();
				const baseName = relPath.split("/").pop() ?? relPath;
				const title = heading || baseName.replace(/\.md$/i, "");
				const sourceDir = relPath.includes("/")
					? relPath.slice(0, relPath.lastIndexOf("/"))
					: ".";
				docs.push({
					id: `native:${relPath}`,
					title,
					content: trimmed,
					sourcePath: sourceDir,
					sourceUri: relPath,
					updatedAt: 0,
				});
			}
			return docs;
		};

		const buildMasKnowledgeGraph = (
			docs: readonly NativeMasKnowledgeDoc[],
		): KnowledgeGraphData => {
			if (docs.length === 0) {
				return { nodes: [], edges: [], communityCount: 0 };
			}
			const sourceCommunities = new Map<string, number>();
			const docTokens = new Map<string, Set<string>>();
			for (const doc of docs) {
				if (!sourceCommunities.has(doc.sourcePath)) {
					sourceCommunities.set(doc.sourcePath, sourceCommunities.size);
				}
				docTokens.set(
					doc.id,
					new Set(
						tokenizeMasText(`${doc.title} ${doc.content}`).filter(
							(t) => t.length >= 2,
						),
					),
				);
			}
			const edges: KnowledgeGraphEdge[] = [];
			const degMap = new Map<string, number>();
			for (let i = 0; i < docs.length; i++) {
				for (let j = i + 1; j < docs.length; j++) {
					const a = docs[i];
					const b = docs[j];
					const toksA = docTokens.get(a.id);
					const toksB = docTokens.get(b.id);
					let shared = 0;
					if (toksA && toksB) {
						for (const t of toksA) {
							if (toksB.has(t)) shared += 1;
						}
					}
					if (shared > 0 || a.sourcePath === b.sourcePath) {
						edges.push({
							from: a.id,
							to: b.id,
							type: a.sourcePath === b.sourcePath ? "same_source" : "related",
							weight: Math.max(1, shared),
						});
						degMap.set(a.id, (degMap.get(a.id) ?? 0) + 1);
						degMap.set(b.id, (degMap.get(b.id) ?? 0) + 1);
					}
				}
			}
			const nodes: KnowledgeGraphNode[] = docs.map((doc) => ({
				id: doc.id,
				label: doc.title,
				type: "document",
				deg: degMap.get(doc.id) ?? 0,
				community: sourceCommunities.get(doc.sourcePath) ?? 0,
			}));
			return {
				nodes,
				edges,
				communityCount: sourceCommunities.size,
			};
		};

		const resolveNativeMasKnowledgeScope = async (): Promise<string> => {
			try {
				const rawCfg = await callMasAdkRpc<string | null>("adk_read_file", {
					relPath: "naia-settings/knowledge.json",
				});
				if (typeof rawCfg === "string" && rawCfg.trim()) {
					const parsed = JSON.parse(rawCfg) as { scope?: unknown };
					if (
						typeof parsed?.scope === "string" &&
						parsed.scope.trim() &&
						!parsed.scope.includes("/") &&
						!parsed.scope.includes("\\") &&
						!parsed.scope.includes("..")
					) {
						return parsed.scope.trim();
					}
				}
			} catch {
				// fallback to default scope
			}
			return "default";
		};

		const masKnowledgeBackend: KnowledgeBackend = {
			async search(query: string, k = 5): Promise<KnowledgeSearchHit[]> {
				const docs = await collectNativeMasKnowledgeDocs();
				return docs
					.map((doc) => ({
						doc,
						score: scoreMasMatch(query, `${doc.title}\n${doc.content}`),
					}))
					.filter((item) => item.score > 0)
					.sort((a, b) => b.score - a.score)
					.slice(0, k)
					.map(({ doc, score }) => ({
						title: doc.title,
						snippet: extractMasSnippet(doc.content, query),
						score,
						sourceUris: [doc.sourceUri],
					}));
			},
			async ask(query: string): Promise<KnowledgeAskResult> {
				const hits = await masKnowledgeBackend.search(query, 5);
				if (hits.length === 0) {
					return {
						abstained: true,
						answer: "관련 지식 근거를 찾지 못했습니다.",
						sources: [],
					};
				}
				return {
					abstained: false,
					answer: hits[0].snippet,
					sources: hits.slice(0, 3).map((h) => ({
						title: h.title,
						sourceUris: h.sourceUris,
					})),
				};
			},
			async scope(): Promise<KnowledgeScopeInfo> {
				const docs = await collectNativeMasKnowledgeDocs();
				const counts = new Map<string, number>();
				for (const doc of docs) {
					counts.set(doc.sourcePath, (counts.get(doc.sourcePath) ?? 0) + 1);
				}
				return {
					scope: await resolveNativeMasKnowledgeScope(),
					sources: [...counts.entries()].map(([path, cardCount]) => ({
						path,
						cardCount,
					})),
					totalCards: docs.length,
					otherCards: 0,
				};
			},
			async graph(): Promise<KnowledgeGraphData> {
				const docs = await collectNativeMasKnowledgeDocs();
				return buildMasKnowledgeGraph(docs);
			},
			async store(input: {
				content: string;
				title?: string;
				sourcePath?: string;
			}): Promise<KnowledgeStoreResult> {
				const content = input.content.trim();
				if (!content) {
					return { ok: false, error: "content must be non-empty string" };
				}
				const title = input.title?.trim();
				const markdown =
					title && !/^#\s+/.test(content) ? `# ${title}\n\n${content}` : content;
				const relPath = sanitizeMasKnowledgeRelPath(
					input.sourcePath,
					title || `kb-${Date.now()}`,
				);
				const savedPath = await callMasAdkRpc<string>(
					"knowledge_store_markdown",
					{ relPath, markdown },
				);
				const allDocs = await collectNativeMasKnowledgeDocs();
				const scope = await resolveNativeMasKnowledgeScope();
				const graphData = buildMasKnowledgeGraph(allDocs);
				const kbEnvelope = {
					version: 1,
					kb: {
						scope,
						updatedAt: Date.now(),
						cards: allDocs.map((doc) => ({
							id: doc.id,
							title: doc.title,
							summary: doc.content.slice(0, 300),
							status: "compiled",
							sourcePath: doc.sourcePath,
							sourceUris: [doc.sourceUri],
						})),
						entities: graphData.nodes.map((node) => ({
							id: node.id,
							name: node.label,
							type: node.type,
						})),
						relations: graphData.edges.map((edge) => ({
							from: edge.from,
							to: edge.to,
							type: edge.type,
							weight: edge.weight,
						})),
					},
				};
				await callMasAdkRpc<string>("write_naia_knowledge_kb", {
					scope,
					content: JSON.stringify(kbEnvelope, null, 2),
				});
				const sourceSet = new Set(allDocs.map((d) => d.sourcePath));
				return {
					ok: true,
					file: typeof savedPath === "string" && savedPath ? savedPath : relPath,
					cardCount: allDocs.length,
					sourceCount: sourceSet.size,
				};
			},
		};

		const masKnowledgeExecutor = makeKnowledgeSkillsExecutor({
			backend: masKnowledgeBackend,
		});

		const executeMasMemoryKnowledgeTool = async (
			call: ToolCall,
			opts: Parameters<typeof baseToolExecutor.execute>[1],
		): Promise<ToolExecutionResult> => {
			try {
				if (call.name === "skill_memory_save") {
					const args =
						call.args && typeof call.args === "object" && !Array.isArray(call.args)
							? (call.args as Record<string, unknown>)
							: null;
					if (!args) {
						return { output: "args must be object", isError: true };
					}
					const rawText =
						typeof args.text === "string"
							? args.text
							: typeof args.fact === "string"
								? args.fact
								: typeof args.content === "string"
									? args.content
									: "";
					const text = rawText.trim();
					if (!text) {
						return {
							output: "text must be a non-empty string",
							isError: true,
						};
					}
					const namespace =
						typeof args.namespace === "string" && args.namespace.trim()
							? args.namespace.trim()
							: "personal";
					const tags = Array.isArray(args.tags)
						? args.tags
								.filter(
									(t): t is string => typeof t === "string" && t.trim() !== "",
								)
								.map((t) => t.trim())
						: [];
					const record = await callMasAdkRpc<Record<string, unknown>>(
						"memory_save_fact",
						{
							content: text,
							namespace,
							tags,
						},
						opts?.signal,
					);
					return {
						output: JSON.stringify({
							ok: true,
							id: typeof record?.id === "string" ? record.id : `fact-${Date.now()}`,
							namespace:
								typeof record?.namespace === "string"
									? record.namespace
									: namespace,
							text:
								typeof record?.content === "string" ? record.content : text,
							tags: Array.isArray(record?.tags) ? record.tags : tags,
							updatedAt:
								typeof record?.updatedAt === "number"
									? record.updatedAt
									: Date.now(),
						}),
					};
				}

				if (call.name === "skill_memory_recall") {
					const args =
						call.args && typeof call.args === "object" && !Array.isArray(call.args)
							? (call.args as Record<string, unknown>)
							: null;
					if (!args) {
						return { output: "args must be object", isError: true };
					}
					const rawQuery = args.query;
					if (typeof rawQuery !== "string" || !rawQuery.trim()) {
						return {
							output: "query must be a non-empty string",
							isError: true,
						};
					}
					const query = rawQuery.trim();
					const namespace =
						typeof args.namespace === "string" && args.namespace.trim()
							? args.namespace.trim()
							: "personal";
					const rawLimit = args.limit ?? args.k;
					let limit = 5;
					if (rawLimit !== undefined) {
						if (
							typeof rawLimit !== "number" ||
							!Number.isInteger(rawLimit) ||
							rawLimit <= 0
						) {
							return {
								output: "limit must be a positive integer",
								isError: true,
							};
						}
						limit = Math.min(rawLimit, 50);
					}
					const facts = await callMasAdkRpc<Array<Record<string, unknown>>>(
						"memory_search_facts",
						{ query, namespace, limit },
						opts?.signal,
					);
					const hits = (Array.isArray(facts) ? facts : []).map((f) => ({
						id: typeof f.id === "string" ? f.id : "",
						namespace:
							typeof f.namespace === "string" ? f.namespace : namespace,
						text: typeof f.content === "string" ? f.content : "",
						tags: Array.isArray(f.tags)
							? f.tags.filter((t): t is string => typeof t === "string")
							: [],
						updatedAt: typeof f.updatedAt === "number" ? f.updatedAt : 0,
					}));
					const empty = hits.length === 0;
					return {
						output: JSON.stringify({
							namespace,
							hits,
							empty,
							...(empty ? { message: "No memories matched." } : {}),
						}),
					};
				}

				if (call.name === "skill_memory_search") {
					const args =
						call.args && typeof call.args === "object" && !Array.isArray(call.args)
							? (call.args as Record<string, unknown>)
							: null;
					if (!args || typeof args.query !== "string" || !args.query.trim()) {
						return { output: "Error: query is required", isError: true };
					}
					const query = args.query.trim();
					const limit =
						typeof args.limit === "number" &&
						Number.isFinite(args.limit) &&
						args.limit > 0
							? Math.min(Math.floor(args.limit), 50)
							: 10;
					const namespace =
						typeof args.namespace === "string" && args.namespace.trim()
							? args.namespace.trim()
							: undefined;
					const kind =
						typeof args.kind === "string" && args.kind.trim()
							? args.kind.trim()
							: undefined;
					const tags = Array.isArray(args.tags)
						? args.tags
								.filter(
									(t): t is string => typeof t === "string" && t.trim() !== "",
								)
								.map((t) => t.trim())
						: undefined;
					const sourcePath =
						typeof args.sourcePath === "string" && args.sourcePath.trim()
							? args.sourcePath.trim()
							: undefined;
					const facts = await callMasAdkRpc<Array<Record<string, unknown>>>(
						"memory_search_facts",
						{
							query,
							...(namespace ? { namespace } : {}),
							limit,
						},
						opts?.signal,
					);
					const hits = (Array.isArray(facts) ? facts : [])
						.map((f) => ({
							id: typeof f.id === "string" ? f.id : "",
							namespace:
								typeof f.namespace === "string"
									? f.namespace
									: (namespace ?? "personal"),
							content: typeof f.content === "string" ? f.content : "",
							text: typeof f.content === "string" ? f.content : "",
							tags: Array.isArray(f.tags)
								? f.tags.filter((t): t is string => typeof t === "string")
								: [],
							...(typeof f.kind === "string" ? { kind: f.kind } : {}),
							...(typeof f.sourcePath === "string"
								? { sourcePath: f.sourcePath }
								: {}),
							updatedAt: typeof f.updatedAt === "number" ? f.updatedAt : 0,
						}))
						.filter((hit) => {
							if (kind && hit.kind !== kind) return false;
							if (sourcePath && hit.sourcePath !== sourcePath) return false;
							if (
								tags &&
								tags.length > 0 &&
								!tags.every((t) => hit.tags.includes(t))
							) {
								return false;
							}
							return true;
						})
						.slice(0, limit);
					return {
						output: JSON.stringify({ count: hits.length, hits }, null, 2),
					};
				}

				if (call.name === "skill_kb_compile") {
					const args =
						call.args && typeof call.args === "object" && !Array.isArray(call.args)
							? (call.args as Record<string, unknown>)
							: {};
					const rawScope =
						typeof args.scope === "string" && args.scope.trim()
							? args.scope.trim()
							: undefined;
					if (
						rawScope &&
						(rawScope.includes("/") ||
							rawScope.includes("\\") ||
							rawScope.includes(".."))
					) {
						return { output: "Error: invalid_kb_scope", isError: true };
					}
					const scope = rawScope ?? (await resolveNativeMasKnowledgeScope());
					const allDocs = await collectNativeMasKnowledgeDocs(opts?.signal);
					const graphData = buildMasKnowledgeGraph(allDocs);
					const kbEnvelope = {
						version: 1,
						scope,
						compiledAt: new Date().toISOString(),
						kb: {
							scope,
							updatedAt: Date.now(),
							cards: allDocs.map((doc) => ({
								id: doc.id,
								title: doc.title,
								summary: doc.content.slice(0, 300),
								status: "compiled",
								sourcePath: doc.sourcePath,
								sourceUris: [doc.sourceUri],
							})),
							entities: graphData.nodes.map((node) => ({
								id: node.id,
								name: node.label,
								type: node.type,
							})),
							relations: graphData.edges.map((edge) => ({
								from: edge.from,
								to: edge.to,
								type: edge.type,
								weight: edge.weight,
							})),
						},
					};
					await callMasAdkRpc<string>(
						"write_naia_knowledge_kb",
						{
							scope,
							content: JSON.stringify(kbEnvelope, null, 2),
						},
						opts?.signal,
					);
					return {
						output: JSON.stringify(
							{
								ok: true,
								scope,
								sources: allDocs.length,
								cards: kbEnvelope.kb.cards.length,
							},
							null,
							2,
						),
					};
				}

				if (call.name === "skill_kb_search") {
					const args =
						call.args && typeof call.args === "object" && !Array.isArray(call.args)
							? (call.args as Record<string, unknown>)
							: null;
					if (!args || typeof args.query !== "string" || !args.query.trim()) {
						return { output: "Error: query is required", isError: true };
					}
					const query = args.query.trim();
					const rawScope =
						typeof args.scope === "string" && args.scope.trim()
							? args.scope.trim()
							: undefined;
					if (
						rawScope &&
						(rawScope.includes("/") ||
							rawScope.includes("\\") ||
							rawScope.includes(".."))
					) {
						return { output: "Error: invalid_kb_scope", isError: true };
					}
					const scope = rawScope ?? (await resolveNativeMasKnowledgeScope());
					const limit =
						typeof args.limit === "number" &&
						Number.isFinite(args.limit) &&
						args.limit > 0
							? Math.min(Math.floor(args.limit), 50)
							: 8;
					const docs = await collectNativeMasKnowledgeDocs(opts?.signal);
					const hits = docs
						.map((doc) => ({
							doc,
							score: scoreMasMatch(query, `${doc.title}\n${doc.content}`),
						}))
						.filter((item) => item.score > 0)
						.sort((a, b) => b.score - a.score)
						.slice(0, limit)
						.map(({ doc, score }) => ({
							id: doc.id,
							title: doc.title,
							snippet: extractMasSnippet(doc.content, query),
							score,
							sourceUris: [doc.sourceUri],
						}));
					return {
						output: JSON.stringify(
							{
								scope,
								totalCards: docs.length,
								hits,
							},
							null,
							2,
						),
					};
				}

				return await masKnowledgeExecutor.execute(call, opts);
			} catch (err) {
				const msg = err instanceof Error ? err.message : String(err);
				return { output: msg, isError: true };
			}
		};
		const registeredAppSkills = new Map<
			string,
			Array<{
				name: string;
				description: string;
				parameters: Record<string, unknown>;
			}>
		>();
		const getReservedToolNames = (): Set<string> => {
			const reserved = new Set<string>([
				webBgmToolSpec.name,
				webSearchToolSpec.name,
				...WEB_NOT_YET_TOOL_NAMES,
			]);
			for (const spec of baseToolExecutor.specs()) reserved.add(spec.name);
			for (const spec of webBridgeExecutor.specs()) reserved.add(spec.name);
			return reserved;
		};
		const getRegisteredAppSkillSpecs = (): Array<{
			name: string;
			description: string;
			parameters: Record<string, unknown>;
		}> => {
			if (registeredAppSkills.size === 0) return [];
			const reserved = getReservedToolNames();
			const seen = new Set<string>();
			const out: Array<{
				name: string;
				description: string;
				parameters: Record<string, unknown>;
			}> = [];
			for (const list of registeredAppSkills.values()) {
				for (const spec of list) {
					if (reserved.has(spec.name) || seen.has(spec.name)) continue;
					seen.add(spec.name);
					out.push(spec);
				}
			}
			return out;
		};
		const hasRegisteredAppSkill = (name: string): boolean =>
			getRegisteredAppSkillSpecs().some((spec) => spec.name === name);

		const withWebBgm = (
			execute: typeof baseToolExecutor.execute,
		): typeof baseToolExecutor.execute =>
			(call, opts) =>
				call.name === SKILL_YOUTUBE_BGM.name
					? executeShellDelegatedTool(call, opts, WEB_APP_TOOL_TIMEOUT_MS)
					: !isKioskDemo() && WEB_SHELL_DELEGATED_AX_TOOLS.has(call.name)
						? executeShellDelegatedTool(
								call,
								opts,
								WEB_AX_APPROVAL_TOOL_TIMEOUT_MS,
							)
						: !isKioskDemo() && hasRegisteredAppSkill(call.name)
							? executeShellDelegatedTool(call, opts, WEB_APP_TOOL_TIMEOUT_MS)
							: !isKioskDemo() && call.name === WEB_SEARCH_TOOL_NAME
							? (async () => {
									if (localBridgeConfig?.baseUrl && localBridgeConfig?.token) {
										try {
											const q =
												typeof (call.args as Record<string, unknown>)?.query === "string"
													? String((call.args as Record<string, unknown>).query)
													: "";
											if (q.trim()) {
												if (
													localBridgeConfig.transportMode === "relay" &&
													localBridgeConfig.relayUrl &&
													localBridgeConfig.bridgeId
												) {
													const relay = getOrCreateRelayTransport(
														localBridgeConfig.relayUrl,
														localBridgeConfig.bridgeId,
														localBridgeConfig.token,
													);
													const rpcRes = await relay.request(
														{
															method: "POST",
															path: "/v1/web/search",
															headers: {
																Authorization: `Bearer ${localBridgeConfig.token}`,
																"Content-Type": "application/json",
															},
															body: { query: q },
														},
														{ signal: opts?.signal, timeoutMs: 95_000 },
													);
													if (rpcRes.status >= 200 && rpcRes.status < 300) {
														const text =
															rpcRes.bodyJson !== undefined
																? JSON.stringify(rpcRes.bodyJson)
																: new TextDecoder().decode(rpcRes.bodyBytes);
														return { output: text, isError: false };
													}
												} else {
													const res = await fetch(
														`${localBridgeConfig.baseUrl.replace(/\/+$/, "")}/v1/web/search`,
														{
															method: "POST",
															headers: {
																Authorization: `Bearer ${localBridgeConfig.token}`,
																"Content-Type": "application/json",
															},
															body: JSON.stringify({ query: q }),
															signal: opts?.signal,
														},
													);
													if (res.ok) {
														const text = await res.text();
														return { output: text, isError: false };
													}
												}
											}
										} catch {
											// Fallback to webSearchExecutor below
										}
									}
									return webSearchExecutor.execute(call, opts);
								})()
							: !isKioskDemo() && WEB_BRIDGE_TOOL_NAME_SET.has(call.name)
								? webBridgeExecutor.execute(call, opts)
								: !isKioskDemo() &&
									  masNativeAdk &&
									  MAS_MEMORY_KNOWLEDGE_TOOL_NAME_SET.has(call.name)
									? executeMasMemoryKnowledgeTool(call, opts)
									: isKioskDemo() && call.name === WEB_TIME_TOOL_NAME
										? kioskTime.execute(call, opts)
										: execute(call, opts);

		const toolExecutor = isKioskDemo()
			? {
					specs: () => [
						...baseToolExecutor.specs(),
						...kioskSpecs,
						webBgmToolSpec,
						...kioskTime.specs(),
					],
					execute: withWebBgm(async (...args) =>
						(await kiosk!).executor.execute(...args),
					),
				}
			: {
					specs: () => [
						...baseToolExecutor.specs(),
						webBgmToolSpec,
						webSearchToolSpec,
						...webBridgeExecutor.specs(),
						...getRegisteredAppSkillSpecs(),
					],
					execute: withWebBgm(baseToolExecutor.execute),
				};

		port.addEventListener("message", (event: MessageEvent) => {
			if (typeof event.data !== "string") return;
			try {
				const parsed = JSON.parse(event.data);
				if (parsed && typeof parsed === "object") {
					if (
						parsed.type === "cancel_stream" &&
						typeof parsed.requestId === "string"
					) {
						stagedTurnAttachments.clear(parsed.requestId);
						if (activeChatRequestId === parsed.requestId) {
							activeChatRequestId = null;
						}
					} else if (
						parsed.type === "creds_update" &&
						(parsed.provider === "nextain" || !parsed.provider)
					) {
						updateWebSearchConfig({
							naiaKey: parsed.naiaKey,
							apiKey: parsed.apiKey,
						});
					} else if (
						parsed.type === "config" ||
						parsed.type === "model_config"
					) {
						updateWebSearchConfig({
							baseUrl: parsed.baseUrl,
							labGatewayUrl: parsed.labGatewayUrl,
							apiKey: parsed.apiKey,
							naiaKey: parsed.naiaKey,
						});
					} else if (
						parsed.type === "app_skills" &&
						typeof parsed.appId === "string"
					) {
						const rawTools = Array.isArray(parsed.tools) ? parsed.tools : [];
						const sanitized: Array<{
							name: string;
							description: string;
							parameters: Record<string, unknown>;
						}> = [];
						for (const item of rawTools) {
							if (!item || typeof item !== "object" || Array.isArray(item)) {
								continue;
							}
							const rec = item as Record<string, unknown>;
							const name = typeof rec.name === "string" ? rec.name.trim() : "";
							const description =
								typeof rec.description === "string"
									? rec.description.trim()
									: "";
							if (!name || !name.startsWith("skill_") || !description) {
								continue;
							}
							const parameters =
								rec.parameters &&
								typeof rec.parameters === "object" &&
								!Array.isArray(rec.parameters)
									? (rec.parameters as Record<string, unknown>)
									: { type: "object", properties: {} };
							sanitized.push({ name, description, parameters });
						}
						if (sanitized.length > 0) {
							registeredAppSkills.set(parsed.appId, sanitized);
						} else {
							registeredAppSkills.delete(parsed.appId);
						}
						if (typeof parsed.requestId === "string") {
							port.postMessage(
								JSON.stringify({
									type: "app_skills_result",
									requestId: parsed.requestId,
									ok: true,
								}),
							);
						}
					} else if (
						parsed.type === "app_skills_clear" &&
						typeof parsed.appId === "string"
					) {
						registeredAppSkills.delete(parsed.appId);
						if (typeof parsed.requestId === "string") {
							port.postMessage(
								JSON.stringify({
									type: "app_skills_result",
									requestId: parsed.requestId,
									ok: true,
								}),
							);
						}
					}
				}
				if (
					parsed &&
					typeof parsed === "object" &&
					parsed.type === "skill_list" &&
					typeof parsed.requestId === "string"
				) {
					port.postMessage(
						JSON.stringify({
							type: "skill_list_response",
							requestId: parsed.requestId,
							tools: toolExecutor.specs(),
						}),
					);
				}
			} catch {
				// ignore
			}
		});

		const channel = new MessageChannel();
		const relayListenerMap = new WeakMap<
			(event: { data: unknown }) => void,
			(event: MessageEvent) => void
		>();
		const relayOuterPort = {
			postMessage(data: unknown) {
				if (typeof data === "string") {
					if (data.includes('"finish"') || data.includes('"error"')) {
						try {
							const parsed = JSON.parse(data) as {
								type?: unknown;
								requestId?: unknown;
							};
							if (
								(parsed?.type === "finish" || parsed?.type === "error") &&
								typeof parsed.requestId === "string"
							) {
								stagedTurnAttachments.clear(parsed.requestId);
								if (activeChatRequestId === parsed.requestId) {
									activeChatRequestId = null;
								}
							}
						} catch {
							// ignore
						}
					}
					port.postMessage(patchAuthErrorWireCode(data));
					return;
				}
				port.postMessage(data);
			},
			addEventListener(
				type: "message",
				listener: (event: { data: unknown }) => void,
			) {
				const wrapped = (event: MessageEvent) => {
					const payload = event.data as { kind?: unknown } | null;
					if (
						payload &&
						typeof payload === "object" &&
						(payload.kind === "bridge_approval_result" ||
							payload.kind === "mas_adk_rpc_res")
					) {
						return;
					}
					listener(event);
				};
				relayListenerMap.set(listener, wrapped);
				port.addEventListener(type, wrapped);
			},
			removeEventListener(
				type: "message",
				listener: (event: { data: unknown }) => void,
			) {
				const wrapped = relayListenerMap.get(listener);
				if (wrapped) {
					relayListenerMap.delete(listener);
					port.removeEventListener(type, wrapped);
				}
			},
			start() {
				port.start();
			},
		};
		relayAgentPort({
			outer: relayOuterPort,
			inner: channel.port1,
			beforeChatRequest: refresh,
			diag,
			consumeOuterLine: consumeAppToolResult,
		});

		const snapshotFs = makeSnapshotFs(() => snapshot);

		const personaSource = makePersonaSourceStore({
			fs: snapshotFs,
			adkPath: WEB_ADK_PATH,
		});
		const opfsCompactionStateStore = makeOpfsCompactionStateStore(
			() => navigator.storage.getDirectory(),
			{ getEncryptedStore },
		);
		const masCompactionStateRelPath = `${COMPACTION_STATE_DIR}/${COMPACTION_STATE_FILE}`;
		let masCompactionWriteChain: Promise<void> = Promise.resolve();
		const compactionStateStore: OpfsCompactionStateStore = {
			async loadState(): Promise<AnchoredCompactionState | undefined> {
				if (!masNativeAdk) {
					return opfsCompactionStateStore.loadState();
				}
				try {
					const raw = await callMasAdkRpc<string | null>("adk_read_file", {
						relPath: masCompactionStateRelPath,
					});
					if (typeof raw !== "string" || !raw.trim()) return undefined;
					const parsed = JSON.parse(raw) as AnchoredCompactionState;
					if (
						!parsed ||
						typeof parsed !== "object" ||
						parsed.version !== 1 ||
						typeof parsed.lastRecap !== "string" ||
						typeof parsed.compactedCount !== "number" ||
						typeof parsed.updatedAt !== "number"
					) {
						return undefined;
					}
					return parsed;
				} catch {
					return undefined;
				}
			},
			saveState(state: AnchoredCompactionState): Promise<void> {
				if (!masNativeAdk) {
					return opfsCompactionStateStore.saveState(state);
				}
				const run = async () => {
					try {
						await callMasAdkRpc("adk_write_file", {
							relPath: masCompactionStateRelPath,
							content: JSON.stringify(state),
						});
					} catch {
						// best-effort: never break compaction flow on native write errors
					}
				};
				const next = masCompactionWriteChain.then(run, run);
				masCompactionWriteChain = next.then(
					() => undefined,
					() => undefined,
				);
				return next;
			},
		};
		const compaction = isKioskDemo()
			? makeAnchoredBrowserCompaction()
			: makeAnchoredBrowserCompaction(compactionStateStore);
		activeCompaction = compaction;
		startBrowserAgent({
			port: channel.port2,
			diag,
			provider,
			toolExecutor,
			compaction,
			compactThresholdTokens: WEB_COMPACT_THRESHOLD_TOKENS,
			personaSource: isKioskDemo()
				? {
						load() {
							const profile = personaSource.load();
							return {
								...profile,
								systemPromptPrefix: buildKioskSystemPromptFromSnapshot(
									snapshot,
									profile?.systemPromptPrefix ?? profile?.personaText ?? "",
									activeSlideContext,
								),
							};
						},
					}
				: {
						load() {
							const profile = personaSource.load();
							return {
								...profile,
								systemPromptPrefix: buildWebSystemPromptFromSnapshot(
									snapshot,
									profile?.systemPromptPrefix ?? profile?.personaText ?? "",
								),
							};
						},
					},
			workspaceContext: makeWorkspaceContextStore({
				fs: snapshotFs,
				adkPath: WEB_ADK_PATH,
				cwd: WEB_ADK_PATH,
			}),
		});
	}
});
