// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import {
	CHAT_LOCAL_SESSION_KEY,
	clearStoredLocalSessionId,
	getStoredLocalSessionId,
	setStoredLocalSessionId,
	useChatStore,
} from "../chat";

describe("useChatStore", () => {
	afterEach(() => {
		clearStoredLocalSessionId();
		useChatStore.setState(useChatStore.getInitialState());
	});

	it("has correct initial state", () => {
		const state = useChatStore.getState();
		expect(state.sessionId).toBeNull();
		expect(state.messages).toEqual([]);
		expect(state.isStreaming).toBe(false);
		expect(state.streamingContent).toBe("");
		expect(state.provider).toBe(""); // FR-LLM-LOGOUT.2
		expect(state.totalSessionCost).toBe(0);
	});

	// === Session management ===

	it("setSessionId sets the session id", () => {
		useChatStore.getState().setSessionId("s1");
		expect(useChatStore.getState().sessionId).toBe("s1");
	});

	it("setLocalSessionId sets the local session id and persists to sessionStorage", () => {
		useChatStore.getState().setLocalSessionId("chat-custom-1");
		expect(useChatStore.getState().localSessionId).toBe("chat-custom-1");
		expect(sessionStorage.getItem(CHAT_LOCAL_SESSION_KEY)).toBe(
			"chat-custom-1",
		);
		expect(getStoredLocalSessionId()).toBe("chat-custom-1");
	});

	it("getStoredLocalSessionId, setStoredLocalSessionId, clearStoredLocalSessionId manage key", () => {
		clearStoredLocalSessionId();
		expect(getStoredLocalSessionId()).toBeNull();
		setStoredLocalSessionId("chat-storage-key");
		expect(getStoredLocalSessionId()).toBe("chat-storage-key");
		expect(sessionStorage.getItem(CHAT_LOCAL_SESSION_KEY)).toBe(
			"chat-storage-key",
		);
		clearStoredLocalSessionId();
		expect(getStoredLocalSessionId()).toBeNull();
		expect(sessionStorage.getItem(CHAT_LOCAL_SESSION_KEY)).toBeNull();
	});

	it("setMessages replaces all messages", () => {
		const store = useChatStore.getState();
		store.setMessages([
			{
				id: "m1",
				role: "user",
				content: "restored",
				timestamp: 1000,
			},
		]);
		const { messages } = useChatStore.getState();
		expect(messages).toHaveLength(1);
		expect(messages[0].content).toBe("restored");
	});

	it("newConversation resets all state except provider and replaces localSessionId", () => {
		const store = useChatStore.getState();
		store.setSessionId("s1");
		store.setLocalSessionId("chat-old-key");
		store.addMessage({ role: "user", content: "hi" });
		store.setProvider("xai");

		store.newConversation();

		const state = useChatStore.getState();
		expect(state.sessionId).toBeNull();
		expect(state.messages).toEqual([]);
		expect(state.totalSessionCost).toBe(0);
		// provider is preserved (not reset by newConversation)
		expect(state.provider).toBe("xai");
		// localSessionId is replaced with a fresh key and persisted
		expect(state.localSessionId).not.toBe("chat-old-key");
		expect(state.localSessionId.startsWith("chat-")).toBe(true);
		expect(sessionStorage.getItem(CHAT_LOCAL_SESSION_KEY)).toBe(
			state.localSessionId,
		);
	});

	it("addMessage adds user message", () => {
		const { addMessage } = useChatStore.getState();
		addMessage({ role: "user", content: "Hello" });
		const { messages } = useChatStore.getState();
		expect(messages).toHaveLength(1);
		expect(messages[0].role).toBe("user");
		expect(messages[0].content).toBe("Hello");
		expect(messages[0].id).toBeDefined();
		expect(messages[0].timestamp).toBeDefined();
	});

	it("addMessage adds assistant message", () => {
		const { addMessage } = useChatStore.getState();
		addMessage({ role: "assistant", content: "Hi there!" });
		const { messages } = useChatStore.getState();
		expect(messages).toHaveLength(1);
		expect(messages[0].role).toBe("assistant");
		expect(messages[0].content).toBe("Hi there!");
	});

	it("startStreaming sets streaming state", () => {
		const { startStreaming } = useChatStore.getState();
		startStreaming();
		const state = useChatStore.getState();
		expect(state.isStreaming).toBe(true);
		expect(state.streamingContent).toBe("");
	});

	it("appendStreamChunk accumulates content", () => {
		const store = useChatStore.getState();
		store.startStreaming();
		store.appendStreamChunk("Hello ");
		expect(useChatStore.getState().streamingContent).toBe("Hello ");
		store.appendStreamChunk("world!");
		expect(useChatStore.getState().streamingContent).toBe("Hello world!");
	});

	it("finishStreaming creates assistant message and resets", () => {
		const store = useChatStore.getState();
		store.startStreaming();
		store.appendStreamChunk("Final answer");
		store.finishStreaming();

		const state = useChatStore.getState();
		expect(state.isStreaming).toBe(false);
		expect(state.streamingContent).toBe("");
		expect(state.messages).toHaveLength(1);
		expect(state.messages[0].role).toBe("assistant");
		expect(state.messages[0].content).toBe("Final answer");
	});

	it("commits tool-interleaved text once (chat-stream-join 2026-10-27)", () => {
		// 가짜 모델 순서: 글 → 도구 호출 → 결과 → 글 → 끝.
		// 도구 경계에는 빈 줄을 한 번 넣고 앞뒤 글을 한 메시지로 확정한다.
		const store = useChatStore.getState();
		store.startStreaming();
		store.appendStreamChunk("Summer Morning Jazz 틀어드릴게요");
		store.addStreamingToolUse("tc1", "skill_youtube_bgm", {});
		store.updateStreamingToolResult("tc1", true, "playing");
		store.appendStreamChunk("음악은 계속 흘러가고 있어요.");
		store.finishStreaming();

		const state = useChatStore.getState();
		expect(state.messages).toHaveLength(1);
		expect(state.messages[0].content).toBe(
			"Summer Morning Jazz 틀어드릴게요\n\n음악은 계속 흘러가고 있어요.",
		);
		expect(state.messages[0].toolCalls).toHaveLength(1);
		expect(state.streamingContent).toBe("");
	});

	it("separates a tool round before a Markdown divider when the prior text ends in emoji", () => {
		const store = useChatStore.getState();
		store.startStreaming();
		store.appendStreamChunk("느긋하게 즐겨주세요 ｡•ᴗ•｡☕🌿");
		store.addStreamingToolUse("tc2", "radio_dj", {});
		store.updateStreamingToolResult("tc2", true, "queued");
		store.appendStreamChunk("---\n\n만약 중간에 다른 장르가 듣고 싶다면");

		expect(useChatStore.getState().streamingContent).toBe(
			"느긋하게 즐겨주세요 ｡•ᴗ•｡☕🌿\n\n---\n\n만약 중간에 다른 장르가 듣고 싶다면",
		);
	});

	it("does not add separators between ordinary text chunks", () => {
		const store = useChatStore.getState();
		store.startStreaming();
		store.appendStreamChunk("토큰 중간 ");
		store.appendStreamChunk("조각");

		expect(useChatStore.getState().streamingContent).toBe("토큰 중간 조각");
	});

	it("finishStreaming does nothing when not streaming", () => {
		const store = useChatStore.getState();
		store.finishStreaming();
		expect(useChatStore.getState().messages).toHaveLength(0);
	});

	it("addCostEntry accumulates totalSessionCost", () => {
		const store = useChatStore.getState();
		store.addCostEntry({
			inputTokens: 100,
			outputTokens: 50,
			cost: 0.001,
			provider: "gemini",
			model: "gemini-2.5-flash",
		});
		expect(useChatStore.getState().totalSessionCost).toBe(0.001);

		store.addCostEntry({
			inputTokens: 200,
			outputTokens: 100,
			cost: 0.002,
			provider: "gemini",
			model: "gemini-2.5-flash",
		});
		expect(useChatStore.getState().totalSessionCost).toBe(0.003);
	});

	it("tracks the Naia-account share of the session cost separately (#727)", () => {
		const store = useChatStore.getState();
		store.addCostEntry({
			inputTokens: 1,
			outputTokens: 1,
			cost: 0.004,
			provider: "nextain",
			model: "gpt-5.6-luna",
		});
		store.addCostEntry({
			inputTokens: 1,
			outputTokens: 1,
			cost: 0.001,
			provider: "gemini",
			model: "gemini-2.5-flash",
		});
		const state = useChatStore.getState();
		expect(state.totalSessionCost).toBeCloseTo(0.005);
		expect(state.totalSessionCostNaia).toBeCloseTo(0.004);
	});

	it("addCostEntry attaches cost to last assistant message", () => {
		const store = useChatStore.getState();
		store.addMessage({ role: "assistant", content: "response" });
		store.addCostEntry({
			inputTokens: 100,
			outputTokens: 50,
			cost: 0.001,
			provider: "gemini",
			model: "gemini-2.5-flash",
		});
		const msg = useChatStore.getState().messages[0];
		expect(msg.cost).toEqual({
			inputTokens: 100,
			outputTokens: 50,
			cost: 0.001,
			provider: "gemini",
			model: "gemini-2.5-flash",
		});
	});

	it("setProvider changes active provider", () => {
		useChatStore.getState().setProvider("xai");
		expect(useChatStore.getState().provider).toBe("xai");
	});

	// === Tool call tracking ===

	it("has empty streamingToolCalls initially", () => {
		expect(useChatStore.getState().streamingToolCalls).toEqual([]);
	});

	it("startStreaming resets streamingToolCalls", () => {
		const store = useChatStore.getState();
		store.addStreamingToolUse("tc-1", "read_file", { path: "/a" });
		store.startStreaming();
		expect(useChatStore.getState().streamingToolCalls).toEqual([]);
	});

	it("addStreamingToolUse adds a running tool call", () => {
		const store = useChatStore.getState();
		store.addStreamingToolUse("tc-1", "execute_command", {
			command: "ls",
		});
		const calls = useChatStore.getState().streamingToolCalls;
		expect(calls).toHaveLength(1);
		expect(calls[0]).toEqual({
			toolCallId: "tc-1",
			toolName: "execute_command",
			args: { command: "ls" },
			status: "running",
		});
	});

	it("updateStreamingToolResult updates status and output", () => {
		const store = useChatStore.getState();
		store.addStreamingToolUse("tc-1", "read_file", { path: "/a" });
		store.updateStreamingToolResult("tc-1", true, "file contents");
		const calls = useChatStore.getState().streamingToolCalls;
		expect(calls[0].status).toBe("success");
		expect(calls[0].output).toBe("file contents");
	});

	it("updateStreamingToolResult sets error status on failure", () => {
		const store = useChatStore.getState();
		store.addStreamingToolUse("tc-1", "read_file", { path: "/b" });
		store.updateStreamingToolResult("tc-1", false, "permission denied");
		const calls = useChatStore.getState().streamingToolCalls;
		expect(calls[0].status).toBe("error");
		expect(calls[0].output).toBe("permission denied");
	});

	it("finishStreaming includes toolCalls in the message", () => {
		const store = useChatStore.getState();
		store.startStreaming();
		store.appendStreamChunk("result");
		store.addStreamingToolUse("tc-1", "web_search", { query: "test" });
		store.updateStreamingToolResult("tc-1", true, "results");
		store.finishStreaming();

		const msg = useChatStore.getState().messages[0];
		expect(msg.toolCalls).toHaveLength(1);
		expect(msg.toolCalls?.[0].toolCallId).toBe("tc-1");
		expect(msg.toolCalls?.[0].status).toBe("success");
	});

	it("finishStreaming omits toolCalls when empty", () => {
		const store = useChatStore.getState();
		store.startStreaming();
		store.appendStreamChunk("no tools");
		store.finishStreaming();

		const msg = useChatStore.getState().messages[0];
		expect(msg.toolCalls).toBeUndefined();
	});

	it("addStreamingToolUse deduplicates by toolCallId", () => {
		const store = useChatStore.getState();
		store.addStreamingToolUse("tc-1", "read_file", { path: "/a" });
		store.addStreamingToolUse("tc-1", "read_file", { path: "/a" });
		expect(useChatStore.getState().streamingToolCalls).toHaveLength(1);
	});

	it("updateStreamingToolResult ignores unknown toolCallId", () => {
		const store = useChatStore.getState();
		store.updateStreamingToolResult("unknown-id", true, "data");
		// No crash, no state change
		expect(useChatStore.getState().streamingToolCalls).toEqual([]);
	});

	// === Pending approval ===

	it("has null pendingApproval initially", () => {
		expect(useChatStore.getState().pendingApproval).toBeNull();
	});

	it("setPendingApproval sets the approval data", () => {
		const store = useChatStore.getState();
		store.setPendingApproval({
			requestId: "req-1",
			toolCallId: "tc-1",
			toolName: "execute_command",
			args: { command: "ls" },
			tier: 2,
			description: "명령 실행: ls",
		});
		const pa = useChatStore.getState().pendingApproval;
		expect(pa).not.toBeNull();
		expect(pa?.toolName).toBe("execute_command");
		expect(pa?.tier).toBe(2);
	});

	it("clearPendingApproval resets to null", () => {
		const store = useChatStore.getState();
		store.setPendingApproval({
			requestId: "req-1",
			toolCallId: "tc-1",
			toolName: "memo_save",
			args: { title: "x", content: "y" },
			tier: 1,
			description: "메모 저장",
		});
		store.clearPendingApproval();
		expect(useChatStore.getState().pendingApproval).toBeNull();
	});

	it("finishStreaming clears pendingApproval", () => {
		const store = useChatStore.getState();
		store.startStreaming();
		store.setPendingApproval({
			requestId: "req-1",
			toolCallId: "tc-1",
			toolName: "memo_save",
			args: {},
			tier: 1,
			description: "test",
		});
		store.appendStreamChunk("done");
		store.finishStreaming();
		expect(useChatStore.getState().pendingApproval).toBeNull();
	});
});

// Card selection must create a new transcript rather than mutating the old one.
describe("UC-B2C-026-R2 card conversations", () => {
	it("starts with one greeting, preserves previous messages and rotates session on each switch", () => {
		const raw = {
			spec: "chara_card_v2",
			spec_version: "2.0",
			data: { name: "Garden", first_mes: "Welcome" },
		};
		const saved = {
			version: 1,
			id: "card-1",
			name: "Garden",
			greeting: "Welcome",
			rawJson: raw,
			sourceName: "card.json",
			sourceBase64: btoa(JSON.stringify(raw)),
		};
		localStorage.setItem(
			"naia-config",
			JSON.stringify({
				provider: "ollama",
				model: "local",
				apiKey: "",
				uiPreferences: { b2cActiveCardId: "card-1", b2cCardLibrary: [saved] },
			}),
		);
		const store = useChatStore.getState();
		store.addMessage({ role: "user", content: "Previous conversation" });
		const previous = useChatStore.getState().messages;
		const id = useChatStore.getState().localSessionId;
		store.newConversation();
		expect(useChatStore.getState().localSessionId).not.toBe(id);
		expect(
			useChatStore.getState().messages.map((m) => [m.role, m.content]),
		).toEqual([["assistant", "Welcome"]]);
		expect(previous.at(-1)?.content).toBe("Previous conversation");
		localStorage.removeItem("naia-config");
		store.newConversation();
		expect(useChatStore.getState().messages).toEqual([]);
	});

	it("drops a queued message identical to the one queued right before it", () => {
		const store = useChatStore.getState();
		store.enqueueMessage("같은 글");
		store.enqueueMessage("같은 글");
		store.enqueueMessage("다른 글");
		store.enqueueMessage("같은 글");
		expect(useChatStore.getState().messageQueue).toEqual([
			"같은 글",
			"다른 글",
			"같은 글",
		]);
	});
});

describe("R27 chat session id in a sandboxed (opaque-origin) frame", () => {
	it("R27 storage helpers do not throw when reading sessionStorage is denied", () => {
		const original = Object.getOwnPropertyDescriptor(window, "sessionStorage");
		Object.defineProperty(window, "sessionStorage", {
			configurable: true,
			get() {
				throw new DOMException("sandboxed", "SecurityError");
			},
		});
		try {
			expect(getStoredLocalSessionId()).toBeNull();
			expect(() => setStoredLocalSessionId("x")).not.toThrow();
			expect(() => clearStoredLocalSessionId()).not.toThrow();
		} finally {
			if (original) Object.defineProperty(window, "sessionStorage", original);
		}
	});

	it("desktop approval queue: concurrent cards are kept, head decides first", () => {
		const store = useChatStore.getState();
		const card = (tc: string, turn: string) => ({
			requestId: turn,
			turnRequestId: turn,
			toolCallId: tc,
			toolName: "execute_command",
			args: { command: tc },
			tier: 2,
			description: tc,
		});
		store.setPendingApproval(card("tc-1", "turn-1"));
		store.setPendingApproval(card("tc-2", "turn-1"));
		store.setPendingApproval(card("tc-3", "turn-2"));
		// Same tool call re-announced: refreshed in place, not duplicated.
		store.setPendingApproval(card("tc-2", "turn-1"));
		expect(useChatStore.getState().pendingApproval?.toolCallId).toBe("tc-1");
		expect(
			useChatStore.getState().pendingApprovalQueue.map((c) => c.toolCallId),
		).toEqual(["tc-2", "tc-3"]);
		// Deciding the head promotes the next card instead of losing it.
		useChatStore.getState().clearPendingApproval();
		expect(useChatStore.getState().pendingApproval?.toolCallId).toBe("tc-2");
		// Turn-scoped dismissal removes only that turn's cards.
		useChatStore.getState().dismissTurnApprovals("turn-1");
		expect(useChatStore.getState().pendingApproval?.toolCallId).toBe("tc-3");
		expect(useChatStore.getState().pendingApprovalQueue).toEqual([]);
		useChatStore.getState().dismissTurnApprovals("turn-2");
		expect(useChatStore.getState().pendingApproval).toBeNull();
	});

	it("(ㄴ) newConversation opens with the saved user greeting verbatim (no card)", () => {
		localStorage.setItem(
			"naia-config",
			JSON.stringify({
				provider: "gemini",
				model: "m",
				apiKey: "",
				persona: "p",
				uiPreferences: {
					b2cPersonaFields: { greeting: "저장한 첫 인사말 그대로" },
				},
			}),
		);
		useChatStore.getState().newConversation();
		const msgs = useChatStore.getState().messages;
		expect(msgs).toHaveLength(1);
		expect(msgs[0].role).toBe("assistant");
		expect(msgs[0].content).toBe("저장한 첫 인사말 그대로");
		localStorage.removeItem("naia-config");
		useChatStore.getState().newConversation();
		expect(useChatStore.getState().messages).toEqual([]);
	});
});
