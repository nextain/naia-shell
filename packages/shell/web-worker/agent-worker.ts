/// <reference lib="webworker" />
import { makeKnowledgeSkillsExecutor } from "@naia-agent/adapters/knowledge-skill.js";
import {
	BROWSER_READ_TOOL_NAMES,
	DEFAULT_CONVERSATION_MAX_TOKENS,
	type WebLLMEngineLike,
	makeAnchoredBrowserCompaction,
	makeBrowserReadTools,
	makePersonaSourceStore,
	makeWebLLMProvider,
	makeWorkspaceContextStore,
	startBrowserAgent,
} from "@naia-agent/composition/browser-agent.js";
import type { DiagnosticLog, ProviderPort } from "@naia-agent/ports/uc1.js";
import { isKioskDemo } from "../src/lib/kiosk-demo/flag";
import { SKILL_YOUTUBE_BGM } from "../src/lib/bgm-skill-spec";
import { WEB_ADK_PATH } from "../src/lib/web-runtime/web-adk-path";
import {
	WEB_LLM_MODEL_ID,
	type WebLlmModelId,
	isWebLlmModelId,
} from "../src/lib/web-runtime/webllm-model";
import {
	type ActiveSlideRequestContext,
	type AdkSnapshot,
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
import { makeOpfsCompactionStateStore } from "./opfs-compaction-state";
import { makeOpfsReadFs } from "./opfs-read-fs";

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

let engineRevision = 0;
async function loadEngine(model: WebLlmModelId): Promise<WebLLMEngineLike> {
	const revision = ++engineRevision;
	const startTime = performance.now();
	let lastReportedProgress = -1;
	const reportReady = () => {
		if (revision === engineRevision) {
			self.postMessage({
				kind: "engine-ready",
				model,
				elapsedMs: Math.round(performance.now() - startTime),
			});
		}
	};
	diag.debug?.("Loading browser model", { model });
	try {
		if (import.meta.env.VITE_NAIA_WEB_LLM === "fake") {
			const { makeFakeWebLLMEngine } = await import("./fake-engine");
			const engine = makeFakeWebLLMEngine();
			reportReady();
			return engine;
		}
		if (
			!import.meta.env.VITE_NAIA_WEB_LLM ||
			import.meta.env.VITE_NAIA_WEB_LLM === "webllm"
		) {
			const { createWebLLMEngine } = await import("./webllm-engine");
			const engine = await createWebLLMEngine(model, (p) => {
				if (revision !== engineRevision) return;
				if (p.progress - lastReportedProgress >= 0.05 || p.progress === 1) {
					lastReportedProgress = p.progress;
					self.postMessage({ kind: "engine-progress", progress: p.progress, text: p.text });
				}
			});
			reportReady();
			return engine;
		}
		throw new Error(
			`알 수 없는 VITE_NAIA_WEB_LLM: ${import.meta.env.VITE_NAIA_WEB_LLM}`,
		);
	} catch (err: unknown) {
		const message = err instanceof Error ? err.message : String(err);
		const name = err instanceof Error ? err.name : "Error";
		if (revision === engineRevision) {
			self.postMessage({ kind: "engine-error", name, message });
		}
		throw err;
	}
}

let selectedModel: WebLlmModelId | null = null;
let enginePromise: Promise<WebLLMEngineLike> | null = null;
function getEngine(): Promise<WebLLMEngineLike> {
	if (!selectedModel) {
		return Promise.reject(new Error("webllm-not-started"));
	}
	if (!enginePromise) {
		enginePromise = loadEngine(selectedModel);
	}
	return enginePromise;
}

let connected = false;
let localBridgeConfig: WebBridgeConfig | null = null;
let pushedSnapshot: AdkSnapshot | null = null;
let onPushedSnapshotChanged: ((next: AdkSnapshot | null) => void) | null = null;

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
		data.kind === "naia-agent-adk-snapshot"
	) {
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
		localBridgeConfig =
			baseUrl && token
				? { baseUrl, token, transportMode, relayUrl, bridgeId }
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
			enginePromise = null;
		} else if (typeof data.model === "string" && isWebLlmModelId(data.model)) {
			if (selectedModel !== data.model) {
				selectedModel = data.model;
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
		const getOpfsRoot = () => navigator.storage.getDirectory();
		const skillsCache = createAdkSkillsCache();
		const refresh = async (rawLine: string) => {
			try {
				const parsed = JSON.parse(rawLine) as {
					provider?: {
						baseUrl?: unknown;
						labGatewayUrl?: unknown;
						apiKey?: unknown;
						naiaKey?: unknown;
					};
				};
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
				: await readAdkSnapshot(getOpfsRoot, { skillsCache });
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
					...WEB_APP_TOOL_NAMES,
					...WEB_MEMORY_KNOWLEDGE_TOOL_NAMES,
					SKILL_YOUTUBE_BGM.name,
					WEB_SEARCH_TOOL_NAME,
					...WEB_BRIDGE_TOOL_NAMES,
				];

		// Each engine shares one provider and one generation lock across its turns.
		const localProviders = new WeakMap<Promise<WebLLMEngineLike>, ProviderPort>();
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
					return localProvider.chat(config, messages, opts);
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
												{ signal: init.signal },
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
					const localOpenAi = makeOpenAICompatProvider({
						baseUrl: localBase,
						apiKey: bridgeCfg.token,
						auth: "bearer",
						supportsTools: true,
						...(relayFetch ? { fetch: relayFetch } : {}),
					});
					return localOpenAi.chat(config, messages, opts);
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
				return cachedNextainProvider.provider.chat(config, messages, opts);
			},
		};

		const browserReadTools = makeBrowserReadTools({
			fs: makeOpfsReadFs(() => navigator.storage.getDirectory()),
		});
		// get_time / memo_* + OPFS memory & knowledge skills. Kiosk stays read-only.
		const baseToolExecutor = isKioskDemo()
			? browserReadTools
			: withWebMemoryKnowledgeTools(
					withWebAppTools(browserReadTools, {
						getRoot: () => navigator.storage.getDirectory() as never,
					}),
					{
						getRoot: () => navigator.storage.getDirectory() as never,
						getEncryptedStore,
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
		});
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
														{ signal: opts?.signal },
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
					],
					execute: withWebBgm(baseToolExecutor.execute),
				};

		port.addEventListener("message", (event: MessageEvent) => {
			if (typeof event.data !== "string") return;
			try {
				const parsed = JSON.parse(event.data);
				if (parsed && typeof parsed === "object") {
					if (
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
		relayAgentPort({
			outer: port,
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
		const compaction = isKioskDemo()
			? makeAnchoredBrowserCompaction()
			: makeAnchoredBrowserCompaction(
					makeOpfsCompactionStateStore(() => navigator.storage.getDirectory(), {
						getEncryptedStore,
					}),
				);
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
