import { invoke } from "@tauri-apps/api/core";
import { create } from "zustand";
import { resolveKioskEvidenceFiles } from "../components/chat-presentation";
import { isKioskLocalAnswerEnabled } from "../lib/config-seed";
import { isNaiaAccountProvider } from "../lib/credits";
import { newConversationGreeting } from "../lib/persona-fields";
import { loadConfig } from "../lib/config";
import { isKioskDemo } from "../lib/kiosk-demo/flag";
import { Logger } from "../lib/logger";
import type {
	ChatMessage,
	CostEntry,
	ProviderId,
	ToolCall,
} from "../lib/types";
import { useAppStore } from "./app";

function naiaPortion(
	cost: { provider: string; cost: number } | undefined,
): number {
	return cost && isNaiaAccountProvider(cost.provider) ? cost.cost : 0;
}

function requestBrowserVisibilitySync() {
	window.dispatchEvent(new Event("naia-browser-visibility-sync"));
}

export interface PendingApproval {
	requestId: string;
	/** Owning turn (SSE requestId). Used to dismiss stale cards on turn end. */
	turnRequestId?: string;
	toolCallId: string;
	toolName: string;
	args: Record<string, unknown>;
	tier: number;
	description: string;
}

export interface SessionOverlay {
	messages: ChatMessage[];
	totalCost: number;
	totalCostNaia: number;
	deleted?: boolean;
}

interface ChatState {
	sessionId: string | null;
	/** Local session ID for offline history persistence (agent-side save). */
	localSessionId: string;
	sessionOverlays: Record<string, SessionOverlay>;
	messages: ChatMessage[];
	isStreaming: boolean;
	characterTransitionPending: boolean;
	streamingContent: string;
	streamingAppName?: string;
	streamingEvidenceFiles?: string[];
	/** A tool event occurred; separate the next visible text round once. */
	streamingToolBoundaryPending: boolean;
	streamingThinking: string;
	streamingToolCalls: ToolCall[];
	provider: ProviderId;
	totalSessionCost: number;
	/** Portion of `totalSessionCost` (USD estimate) incurred on the Naia account (#727). */
	totalSessionCostNaia: number;
	sessionCostEntries: CostEntry[];
	pendingApproval: PendingApproval | null;
	messageQueue: string[];

	setSessionId: (id: string) => void;
	setLocalSessionId: (id: string) => void;
	setMessages: (messages: ChatMessage[]) => void;
	addMessage: (
		msg: Pick<ChatMessage, "role" | "content"> &
			Partial<
				Pick<
					ChatMessage,
					| "cost"
					| "failure"
					| "appName"
					| "toolCalls"
					| "evidenceFiles"
					| "localAnswer"
					| "attachments"
				>
			>,
	) => void;
	recordVoiceCostSummary: (
		targetLocalSessionId: string,
		msg: Pick<ChatMessage, "role" | "content"> &
			Partial<Pick<ChatMessage, "cost" | "failure">>,
	) => void;
	deleteSessionOverlay: (key: string) => void;
	updateLastMessage: (role: ChatMessage["role"], content: string) => void;
	startStreaming: (appName?: string) => void;
	setStreamingEvidenceFiles: (files: string[] | undefined) => void;
	appendStreamChunk: (text: string) => void;
	markStreamingToolBoundary: () => void;
	appendThinkingChunk: (text: string) => void;
	addStreamingToolUse: (
		toolCallId: string,
		toolName: string,
		args: Record<string, unknown>,
	) => void;
	updateStreamingToolResult: (
		toolCallId: string,
		success: boolean,
		output: string,
	) => void;
	finishStreaming: () => void;
	addCostEntry: (entry: CostEntry) => void;
	/** Add a cost entry not attached to any message (e.g. STT). Shown in CostDashboard breakdown. */
	addSessionCostEntry: (entry: CostEntry) => void;
	setProvider: (provider: ProviderId) => void;
	/** Entries queued behind the head (`pendingApproval`, shown in PermissionModal). */
	pendingApprovalQueue: PendingApproval[];
	setPendingApproval: (approval: PendingApproval) => void;
	clearPendingApproval: () => void;
	dismissTurnApprovals: (turnRequestId: string) => void;
	newConversation: (greeting?: string | null) => void;
	enqueueMessage: (text: string, allowDuplicate?: boolean) => void;
	dequeueMessage: () => string | undefined;
}

// 새로고침에는 지금 대화를 되살리되, 앱을 새로 켜면 새 대화로 시작한다(sessionStorage).
export const CHAT_LOCAL_SESSION_KEY = "naia-chat-session-id";

export function getStoredLocalSessionId(): string | null {
	// Reading `sessionStorage` itself throws in opaque-origin (sandboxed) frames.
	try {
		if (typeof sessionStorage === "undefined") return null;
		const val = sessionStorage.getItem(CHAT_LOCAL_SESSION_KEY);
		return val && val.trim() ? val.trim() : null;
	} catch {
		return null;
	}
}

export function setStoredLocalSessionId(id: string): void {
	try {
		if (typeof sessionStorage === "undefined") return;
		sessionStorage.setItem(CHAT_LOCAL_SESSION_KEY, id);
	} catch {}
}

export function clearStoredLocalSessionId(): void {
	try {
		if (typeof sessionStorage === "undefined") return;
		sessionStorage.removeItem(CHAT_LOCAL_SESSION_KEY);
	} catch {}
}

function generateId(): string {
	return `${Date.now()}-${Math.random().toString(36).slice(2, 9)}`;
}

function generateLocalSessionId(): string {
	return `chat-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
}

function getInitialLocalSessionId(): string {
	const stored = getStoredLocalSessionId();
	if (stored) {
		return stored;
	}
	const fresh = generateLocalSessionId();
	setStoredLocalSessionId(fresh);
	return fresh;
}

/**
 * History rows the shell sends with a chat turn (chat-stream-join 2026-10-27).
 *
 * Failure notices (`#572` retry affordances) and blank assistant rows (error
 * path / voice `recordEmpty`) are UI state, not conversation: sending them as
 * empty assistant turns hands the model a truncated/broken context, which is
 * what makes it re-introduce itself or continue mid-sentence after a retry.
 *
 * The failed attempt's user row and any partial assistant rows before the
 * failure notice go with it. Replaying either the question or a mid-sentence
 * fragment can duplicate or continue the failed turn (2026-10-27). Displayed
 * messages are untouched.
 */
export function toSendHistory(
	messages: readonly ChatMessage[],
): { role: "user" | "assistant"; content: string }[] {
	const failedTurnRows = new Set<number>();
	for (let failureIndex = 0; failureIndex < messages.length; failureIndex++) {
		if (!messages[failureIndex].failure) continue;
		// A failed turn can have partial assistant rows (with tool-call metadata)
		// between its user row and failure notice. Walk back to that user and
		// exclude the whole failed turn while retaining earlier completed turns.
		for (let i = failureIndex - 1; i >= 0; i--) {
			if (messages[i].role === "user") {
				failedTurnRows.add(i);
				break;
			}
			if (messages[i].role === "assistant") failedTurnRows.add(i);
		}
	}
	return messages
		.filter((m, i) => {
			if (m.role !== "user" && m.role !== "assistant") return false;
			if (m.failure || m.appName || failedTurnRows.has(i)) return false;
			return m.content.trim() !== "" || (m.attachments?.length ?? 0) > 0;
		})
		.map((m) => {
			if (!m.attachments || m.attachments.length === 0) {
				return { role: m.role, content: m.content };
			}
			const summary = m.attachments
				.map((a) => `${a.name} (${a.kind}, ${a.mime || "unknown"})`)
				.join(", ");
			const note = `[첨부 파일: ${summary}]`;
			const content = m.content.trim() ? `${m.content}\n\n${note}` : note;
			return { role: m.role, content };
		});
}

export const useChatStore = create<ChatState>()((set, get) => ({
	sessionId: null,
	localSessionId: getInitialLocalSessionId(),
	sessionOverlays: {},
	messages: [],
	isStreaming: false,
	characterTransitionPending: false,
	streamingContent: "",
	streamingToolBoundaryPending: false,
	streamingThinking: "",
	streamingToolCalls: [],
	// FR-LLM-LOGOUT.2: 초기 제공자는 비어 있다. 설정이 제공자를 정한다.
	provider: "",
	totalSessionCost: 0,
	totalSessionCostNaia: 0,
	sessionCostEntries: [],
	pendingApproval: null,
	pendingApprovalQueue: [],
	messageQueue: [],

	setSessionId: (id) => set({ sessionId: id }),
	setLocalSessionId: (id) => {
		setStoredLocalSessionId(id);
		set({ localSessionId: id });
	},

	setMessages: (messages) =>
		set((s) => {
			const overlay = s.sessionOverlays[s.localSessionId];
			const baseCost = messages.reduce(
				(sum, m) => sum + (m.cost?.cost ?? 0),
				0,
			);
			const baseNaia = messages.reduce(
				(sum, m) => sum + naiaPortion(m.cost),
				0,
			);
			if (overlay && !overlay.deleted && overlay.messages.length > 0) {
				const existingIds = new Set(messages.map((m) => m.id));
				const extra = overlay.messages.filter((m) => !existingIds.has(m.id));
				return {
					messages: [...messages, ...extra],
					totalSessionCost: baseCost + overlay.totalCost,
					totalSessionCostNaia: baseNaia + overlay.totalCostNaia,
				};
			}
			return {
				messages,
				totalSessionCost: baseCost,
				totalSessionCostNaia: baseNaia,
			};
		}),

	addMessage: (msg) =>
		set((s) => ({
			messages: [
				...s.messages,
				{ ...msg, id: generateId(), timestamp: Date.now() },
			],
			totalSessionCost: s.totalSessionCost + (msg.cost?.cost ?? 0),
			totalSessionCostNaia: s.totalSessionCostNaia + naiaPortion(msg.cost),
		})),

	recordVoiceCostSummary: (targetLocalSessionId, msg) =>
		set((s) => {
			if (s.sessionOverlays[targetLocalSessionId]?.deleted) {
				return s;
			}
			const newMsg: ChatMessage = {
				...msg,
				id: generateId(),
				timestamp: Date.now(),
			};
			const costDelta = msg.cost?.cost ?? 0;
			const naiaDelta = naiaPortion(msg.cost);

			const prevOverlay = s.sessionOverlays[targetLocalSessionId] ?? {
				messages: [],
				totalCost: 0,
				totalCostNaia: 0,
			};
			const nextOverlay: SessionOverlay = {
				messages: [...prevOverlay.messages, newMsg],
				totalCost: prevOverlay.totalCost + costDelta,
				totalCostNaia: prevOverlay.totalCostNaia + naiaDelta,
			};

			const sessionOverlays = {
				...s.sessionOverlays,
				[targetLocalSessionId]: nextOverlay,
			};

			if (s.localSessionId === targetLocalSessionId) {
				return {
					sessionOverlays,
					messages: [...s.messages, newMsg],
					totalSessionCost: s.totalSessionCost + costDelta,
					totalSessionCostNaia: s.totalSessionCostNaia + naiaDelta,
				};
			}

			return { sessionOverlays };
		}),

	deleteSessionOverlay: (key) =>
		set((s) => {
			const overlays = { ...s.sessionOverlays };
			overlays[key] = {
				messages: [],
				totalCost: 0,
				totalCostNaia: 0,
				deleted: true,
			};
			return { sessionOverlays: overlays };
		}),

	updateLastMessage: (role, content) =>
		set((s) => {
			for (let i = s.messages.length - 1; i >= 0; i--) {
				if (s.messages[i].role === role) {
					const updated = [...s.messages];
					updated[i] = { ...updated[i], content };
					return { messages: updated };
				}
			}
			// No existing message ??add new one
			return {
				messages: [
					...s.messages,
					{ role, content, id: generateId(), timestamp: Date.now() },
				],
			};
		}),

	startStreaming: (appName) =>
		set({
			streamingAppName: appName,
			streamingEvidenceFiles: undefined,
			isStreaming: true,
			streamingContent: "",
			streamingToolBoundaryPending: false,
			streamingThinking: "",
			streamingToolCalls: [],
		}),

	setStreamingEvidenceFiles: (files) => set({ streamingEvidenceFiles: files }),

	appendStreamChunk: (text) => {
		if (!text) return;
		set((s) => {
			const addRoundBoundary =
				s.streamingToolBoundaryPending &&
				s.streamingContent.length > 0 &&
				!s.streamingContent.endsWith("\n");
			return {
				streamingContent:
					s.streamingContent + (addRoundBoundary ? "\n\n" : "") + text,
				streamingToolBoundaryPending: false,
			};
		});
	},

	markStreamingToolBoundary: () =>
		set((s) => (s.isStreaming ? { streamingToolBoundaryPending: true } : s)),

	appendThinkingChunk: (text) =>
		set((s) => ({ streamingThinking: s.streamingThinking + text })),

	addStreamingToolUse: (toolCallId, toolName, args) =>
		set((s) => {
			if (s.streamingToolCalls.some((tc) => tc.toolCallId === toolCallId)) {
				return s.streamingToolBoundaryPending
					? s
					: { ...s, streamingToolBoundaryPending: true };
			}
			return {
				streamingToolBoundaryPending: true,
				streamingToolCalls: [
					...s.streamingToolCalls,
					{ toolCallId, toolName, args, status: "running" as const },
				],
			};
		}),

	updateStreamingToolResult: (toolCallId, success, output) =>
		set((s) => {
			const found = s.streamingToolCalls.some(
				(tc) => tc.toolCallId === toolCallId,
			);
			if (!found) {
				Logger.warn("ChatStore", "tool_result for unknown toolCallId", {
					toolCallId,
				});
				return { ...s, streamingToolBoundaryPending: true };
			}
			return {
				streamingToolBoundaryPending: true,
				streamingToolCalls: s.streamingToolCalls.map((tc) =>
					tc.toolCallId === toolCallId
						? {
								...tc,
								status: (success ? "success" : "error") as "success" | "error",
								output,
							}
						: tc,
				),
			};
		}),

	finishStreaming: () => {
		const {
			isStreaming,
			streamingContent,
			streamingAppName,
			streamingEvidenceFiles,
			streamingThinking,
			streamingToolCalls,
			pendingApproval,
		} = get();
		if (!isStreaming) return;
		// If approval was pending and browser is active, re-show WebView2 (mirrors clearPendingApproval)
		if (pendingApproval && useAppStore.getState().activeApp === "browser") {
			requestBrowserVisibilitySync();
		}
		const toolCalls =
			streamingToolCalls.length > 0 ? streamingToolCalls : undefined;
		const resolvedEvidenceFiles =
			streamingEvidenceFiles && streamingEvidenceFiles.length > 0
				? streamingEvidenceFiles
				: isKioskDemo() && streamingContent.trim()
					? resolveKioskEvidenceFiles({
							id: "",
							role: "assistant",
							content: streamingContent,
							timestamp: 0,
							toolCalls,
						})
					: undefined;
		set((s) => ({
			isStreaming: false,
			streamingContent: "",
			streamingAppName: undefined,
			streamingEvidenceFiles: undefined,
			streamingToolBoundaryPending: false,
			streamingThinking: "",
			streamingToolCalls: [],
			pendingApproval: null,
			pendingApprovalQueue: [],
			messages: [
				...s.messages,
				{
					id: generateId(),
					role: "assistant" as const,
					content: streamingContent,
					appName: streamingAppName,
					evidenceFiles:
						resolvedEvidenceFiles && resolvedEvidenceFiles.length > 0
							? resolvedEvidenceFiles
							: undefined,
					thinking: streamingThinking || undefined,
					timestamp: Date.now(),
					toolCalls,
					localAnswer:
						s.provider === "webllm" || isKioskLocalAnswerEnabled()
							? true
							: undefined,
				},
			],
		}));
	},

	addCostEntry: (entry) =>
		set((s) => {
			const messages = [...s.messages];
			let attached = false;
			for (let i = messages.length - 1; i >= 0; i--) {
				if (messages[i].role === "assistant") {
					const prev = messages[i].cost;
					// Accumulate cost ??don't overwrite previous entries
					messages[i] = {
						...messages[i],
						cost: prev
							? {
									inputTokens: prev.inputTokens + entry.inputTokens,
									outputTokens: prev.outputTokens + entry.outputTokens,
									cost: prev.cost + entry.cost,
									provider: entry.provider,
									model: entry.model,
								}
							: entry,
					};
					attached = true;
					break;
				}
			}
			if (!attached) {
				Logger.warn("ChatStore", "No assistant message to attach cost entry");
			}
			return {
				messages,
				totalSessionCost: s.totalSessionCost + entry.cost,
				totalSessionCostNaia: s.totalSessionCostNaia + naiaPortion(entry),
			};
		}),

	addSessionCostEntry: (entry) =>
		set((s) => {
			const key = `${entry.provider}|${entry.model}`;
			const existing = s.sessionCostEntries.find(
				(e) => `${e.provider}|${e.model}` === key,
			);
			const sessionCostEntries = existing
				? s.sessionCostEntries.map((e) =>
						`${e.provider}|${e.model}` === key
							? { ...e, cost: e.cost + entry.cost }
							: e,
					)
				: [...s.sessionCostEntries, entry];
			return {
				sessionCostEntries,
				totalSessionCost: s.totalSessionCost + entry.cost,
				totalSessionCostNaia: s.totalSessionCostNaia + naiaPortion(entry),
			};
		}),

	setProvider: (provider) => set({ provider }),

	setPendingApproval: (approval) => {
		// browser app ?쒖꽦 以묒씠硫?WebView2瑜?React render ?댁쟾??hide ??紐⑤떖??WebView2??媛?ㅼ???寃?諛⑹?
		if (useAppStore.getState().activeApp === "browser") {
			invoke("browser_wv_hide").catch(() => {});
		}
		const { pendingApproval: head, pendingApprovalQueue: queue } = get();
		if (!head) {
			set({ pendingApproval: approval, pendingApprovalQueue: queue });
			return;
		}
		// Same tool call re-announced: refresh the entry in place instead of
		// duplicating it. Otherwise keep FIFO order behind the head (r4).
		const replaceInQueue = (list: PendingApproval[]): PendingApproval[] =>
			list.map((entry) =>
				entry.toolCallId === approval.toolCallId ? approval : entry,
			);
		if (head.toolCallId === approval.toolCallId) {
			set({ pendingApproval: approval, pendingApprovalQueue: queue });
			return;
		}
		if (queue.some((entry) => entry.toolCallId === approval.toolCallId)) {
			set({ pendingApproval: head, pendingApprovalQueue: replaceInQueue(queue) });
			return;
		}
		set({ pendingApproval: head, pendingApprovalQueue: [...queue, approval] });
	},

	clearPendingApproval: () => {
		// browser app ?쒖꽦 以묒씠怨??ㅼ젣 approval???덉뿀???뚮쭔 show ??setPendingApproval??hide? ?移?
		if (
			get().pendingApproval &&
			useAppStore.getState().activeApp === "browser"
		) {
			requestBrowserVisibilitySync();
		}
		const [next, ...rest] = get().pendingApprovalQueue;
		set({ pendingApproval: next ?? null, pendingApprovalQueue: rest });
	},

	dismissTurnApprovals: (turnRequestId) => {
		const { pendingApproval: head, pendingApprovalQueue: queue } = get();
		const kept = queue.filter(
			(entry) => entry.turnRequestId !== turnRequestId,
		);
		if (head && head.turnRequestId === turnRequestId) {
			set({ pendingApproval: kept[0] ?? null, pendingApprovalQueue: kept.slice(1) });
			return;
		}
		if (kept.length !== queue.length) {
			set({ pendingApproval: head, pendingApprovalQueue: kept });
		}
	},

	newConversation: (greeting = newConversationGreeting(loadConfig())) => {
		// If approval was pending and browser is active, re-show WebView2 before clearing
		if (
			get().pendingApproval &&
			useAppStore.getState().activeApp === "browser"
		) {
			requestBrowserVisibilitySync();
		}
		const nextSessionId = generateLocalSessionId();
		setStoredLocalSessionId(nextSessionId);
		set({
			sessionId: null,
			localSessionId: nextSessionId,
			messages: greeting
				? [
						{
							id: crypto.randomUUID(),
							role: "assistant",
							content: greeting,
							timestamp: Date.now(),
						},
					]
				: [],
			isStreaming: false,
			streamingContent: "",
			streamingToolBoundaryPending: false,
			streamingThinking: "",
			streamingToolCalls: [],
			totalSessionCost: 0,
			totalSessionCostNaia: 0,
			sessionCostEntries: [],
			pendingApproval: null,
			pendingApprovalQueue: [],
			messageQueue: [],
		});
	},

	enqueueMessage: (text, allowDuplicate = false) =>
		set((s) =>
			// 직전에 쌓인 글과 같으면 연타로 보고 버린다 (첨부 포함 메시지는 allowDuplicate=true).
			!allowDuplicate && s.messageQueue[s.messageQueue.length - 1] === text
				? s
				: { messageQueue: [...s.messageQueue, text] },
		),

	dequeueMessage: () => {
		const { messageQueue } = get();
		if (messageQueue.length === 0) return undefined;
		const [first, ...rest] = messageQueue;
		set({ messageQueue: rest });
		return first;
	},
}));

// Expose for Playwright screenshot capture & dev tools
if (typeof window !== "undefined") (window as any).useChatStore = useChatStore;
