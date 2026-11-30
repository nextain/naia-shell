import { createAgentWorker } from "virtual:naia-agent-worker";
import { useAvatarStore } from "../../stores/avatar";
import { getStoredLocalSessionId, useChatStore } from "../../stores/chat";
import { bgmPlayback } from "../bgm-playback";
import { Logger } from "../logger";
import { emitWebEvent } from "./event-bus";
import { isNarrowPortraitScreen } from "./web-assets";
import { type WebFs, getWebFs } from "./web-fs";
import {
	errorKindFromEngineErrorName,
	getWebModelStatus,
	setWebModelStatus,
} from "./web-model-status";
import {
	appendWebConversationMessages,
	resolveWebConversationsDir,
} from "./web-workspace-commands";
import {
	type WebRadioDj,
	createWebRadioDj,
	generateDjLineViaChat,
} from "./web-radio-dj";
import { isWebLlmModelId, type WebLlmModelId } from "./webllm-model";
import { isKioskDemo } from "../kiosk-demo/flag";
import { loadConfig } from "../config";
import { getWebAuthKey, recoverWebAuthOn401 } from "./web-auth";
import {
	createWebChatEngineRouter,
	getVivariCodexBridge,
	getWebChatEngine,
} from "./web-engine-select";
import {
	getVivariSessionSnapshot,
	recordVivariSessionEvent,
	setVivariSessionState,
} from "./vivari-session-monitor";

const UNAUTHORIZED_ERROR_RE = /\b401\b|unauthorized/i;
const FINISH_PERSIST_TIMEOUT_MS = 1_500;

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

export interface WorkerLike {
	postMessage(message: unknown, transfer?: Transferable[]): void;
	terminate?(): void;
	addEventListener(
		type: string,
		listener: (ev: MessageEvent | ErrorEvent | unknown) => void,
	): void;
}

export interface AgentBridge {
	sendLine(line: string): void;
}

export interface StartableAgentBridge extends AgentBridge {
	start(opts: { model: string | null }): void;
	restart(opts: { model: WebLlmModelId }): void;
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
	let readyModel: WebLlmModelId | null = null;
	const pendingLines: string[] = [];
	const activeTurns = new Map<
		string,
		{
			sessionId: string;
			conversationsDir: string;
			userContent: string;
			userTimestamp: number;
			assistantReply: string;
			outgoingLine: string;
			retried401: boolean;
		}
	>();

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
		let parsed: { type?: unknown; requestId?: unknown; profile?: unknown };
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
			radioDj.start({ subscriptionEpoch });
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
				requestId?: unknown;
				sessionId?: unknown;
				messages?: unknown;
				message?: unknown;
				prompt?: unknown;
			};
			if (!parsed || typeof parsed !== "object") return;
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
				if (activeTurns.delete(parsed.requestId)) {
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

	function start(opts: { model: string | null }): void {
		if (started) {
			if (readyModel && readyModel === opts.model) {
				setWebModelStatus({ phase: "ready", model: readyModel, progress: 1 });
				return;
			}
			if (
				worker &&
				startedModel !== opts.model &&
				(opts.model === null || isWebLlmModelId(opts.model))
			) {
				startedModel = opts.model;
				readyModel = null;
				worker.postMessage({
					kind: "naia-agent-select-model",
					model: opts.model,
				});
				return;
			}
			Logger.warn("WebAgent", "duplicate start call ignored");
			return;
		}
		started = true;
		startedModel = opts.model;

		worker = deps.createWorker();
		const channel = new MessageChannel();
		channelPort = channel.port1;

		channel.port1.onmessage = (event: MessageEvent) => {
			if (typeof event.data !== "string") return;
			const rawLine = event.data;
			try {
				const chunk = JSON.parse(rawLine) as {
					type?: unknown;
					requestId?: unknown;
					text?: unknown;
					content?: unknown;
					error?: unknown;
					message?: unknown;
					code?: unknown;
					status?: unknown;
					toolName?: unknown;
					name?: unknown;
				};
				if (
					chunk &&
					typeof chunk === "object" &&
					typeof chunk.requestId === "string"
				) {
					const turn = activeTurns.get(chunk.requestId);
					if (turn) {
						if (chunk.type === "text") {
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
							const toolName =
								typeof chunk.toolName === "string" && chunk.toolName.trim()
									? chunk.toolName.trim()
									: typeof chunk.name === "string" && chunk.name.trim()
										? chunk.name.trim()
										: "tool";
							recordVivariSessionEvent({
								kind: "tool_call",
								summary: `Tool call: ${toolName}`,
							});
						} else if (chunk.type === "tool_result") {
							const toolName =
								typeof chunk.toolName === "string" && chunk.toolName.trim()
									? chunk.toolName.trim()
									: typeof chunk.name === "string" && chunk.name.trim()
										? chunk.name.trim()
										: "tool";
							recordVivariSessionEvent({
								kind: "tool_result",
								summary: `Tool result: ${toolName}`,
							});
						} else if (chunk.type === "error") {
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
												channelPort.postMessage(
													JSON.stringify({
														type: "auth_update",
														naiaKey: freshKey,
													}),
												);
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
									.then(() =>
										appendWebConversationMessages(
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
										),
									)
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
					readyModel = data.model;
					setWebModelStatus({
						phase: "ready",
						progress: 1,
						model: data.model,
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
					errorKind: errorKindFromEngineErrorName(data.name),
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

		worker.postMessage({ kind: "naia-agent-connect", model: opts.model }, [
			channel.port2,
		]);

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
			worker?.terminate?.();
			worker = null;
			channelPort?.close();
			channelPort = null;
			started = false;
			startedModel = null;
			readyModel = null;
			start(opts);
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

export function getAgentBridge(): AgentBridge {
	if (customBridge) {
		return customBridge;
	}
	if (!engineRouter) {
		engineRouter = createWebChatEngineRouter({
			direct: {
				sendLine: (line) => getStartableAgentBridge().sendLine(line),
			},
			getVivari: getVivariCodexBridge,
			getEngine: getWebChatEngine,
			emit: emitWebEvent,
		});
	}
	return engineRouter;
}

export function setAgentBridgeForTests(bridge: AgentBridge | null): void {
	customBridge = bridge;
}
