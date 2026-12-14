// @vitest-environment jsdom
import {
	cleanup,
	fireEvent,
	render,
	screen,
	waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@tauri-apps/api/core", () => ({
	invoke: async (cmd: string, args?: Record<string, unknown>) => {
		const { routeCommand } = await import("../router");
		return routeCommand(cmd, args);
	},
}));

import { HistoryTab } from "../../../components/HistoryTab";
import { setAdkPath } from "../../adk-store";
import { Logger } from "../../logger";
import { useChatStore } from "../../../stores/chat";
import {
	createLocalBridgeAgent,
	LOCAL_BRIDGE_CONFIG_KEY,
	LOCAL_BRIDGE_TOKEN_KEY,
	saveLocalBridgeConfig,
} from "../local-bridge-client";
import { WEB_ADK_PATH, webAdkOpfsPath } from "../web-adk-path";
import { setWebAssetsModeForTests } from "../web-assets";
import {
	createMemoryWebFs,
	setLocalBridgeWebFs,
	setWebFsForTests,
	type WebFs,
} from "../web-fs";
import {
	appendWebConversationMessages,
	safeSessionBase,
} from "../web-workspace-commands";

function makeSseResponse(chunks: string[]): Response {
	const enc = new TextEncoder();
	return new Response(
		new ReadableStream<Uint8Array>({
			start(controller) {
				for (const c of chunks) controller.enqueue(enc.encode(c));
				controller.close();
			},
		}),
		{ status: 200, headers: { "Content-Type": "text/event-stream" } },
	);
}

describe("local-bridge-client OPFS history persistence & HistoryTab restoration", () => {
	let opfsFs: ReturnType<typeof createMemoryWebFs>;

	beforeEach(async () => {
		localStorage.clear();
		sessionStorage.clear();
		useChatStore.setState(useChatStore.getInitialState());
		setWebAssetsModeForTests(true);
		opfsFs = createMemoryWebFs();
		setWebFsForTests(opfsFs);
		await setAdkPath(WEB_ADK_PATH);
		saveLocalBridgeConfig({
			baseUrl: "http://127.0.0.1:3940",
			adapter: "claude",
			persistToken: false,
		});
		sessionStorage.setItem(LOCAL_BRIDGE_TOKEN_KEY, "tok-hist-1");
	});

	afterEach(() => {
		cleanup();
		setLocalBridgeWebFs(null);
		setWebFsForTests(null);
		setWebAssetsModeForTests(null);
		localStorage.removeItem(LOCAL_BRIDGE_CONFIG_KEY);
		localStorage.clear();
		sessionStorage.clear();
		vi.restoreAllMocks();
	});

	it("persists completed local-bridge turns to OPFS once, restores via HistoryTab, and preserves bridgeSessionId across reload", async () => {
		// Even when localBridgeFs is active (pointing to remote host workspace),
		// conversation history must persist to OPFS and HistoryTab must read OPFS.
		const failingBridgeFs: WebFs = {
			readText: vi.fn().mockRejectedValue(new Error("bridge_fs_should_not_be_used")),
			writeBytes: vi.fn().mockRejectedValue(new Error("bridge_fs_should_not_be_used")),
			exists: vi.fn().mockResolvedValue(false),
			ensureDir: vi.fn().mockResolvedValue(undefined),
			listEntries: vi.fn().mockRejectedValue(new Error("bridge_fs_should_not_be_used")),
		};
		setLocalBridgeWebFs(failingBridgeFs);

		const seenRequestBodies: Array<Record<string, unknown>> = [];
		const fetchMock = vi.fn(async (_url: RequestInfo | URL, init?: RequestInit) => {
			if (init?.body) {
				seenRequestBodies.push(JSON.parse(String(init.body)) as Record<string, unknown>);
			}
			// Send done AND close stream to verify duplicate-save prevention
			return makeSseResponse([
				'event: delta\ndata: {"text":"안녕"}\n\n',
				'event: delta\ndata: {"text":"하세요"}\n\n',
				'event: done\ndata: {"sessionId":"bridge-sess-42"}\n\n',
				'event: done\ndata: {"sessionId":"bridge-sess-42"}\n\n',
			]);
		});

		const emitted: Array<Record<string, unknown>> = [];
		const agent1 = createLocalBridgeAgent({
			emit: (_ev, payload) => emitted.push(JSON.parse(payload) as Record<string, unknown>),
			fetchImpl: fetchMock as unknown as typeof fetch,
		});

		const localSessionId = "chat-1797200000000-hist1";
		agent1.sendLine(
			JSON.stringify({
				type: "chat_request",
				requestId: "req-hist-1",
				sessionId: localSessionId,
				messages: [{ role: "user", content: "로컬 브리지 테스트" }],
			}),
		);

		await vi.waitFor(() => {
			expect(emitted.some((p) => p.type === "finish")).toBe(true);
		});

		// Verify only 2 JSONL lines were written (no duplicate save) and bridgeSessionId preserved
		const jsonlPath = `${webAdkOpfsPath("conversations")}/${safeSessionBase(localSessionId)}.jsonl`;
		const rawJsonl = await opfsFs.readText(jsonlPath);
		expect(rawJsonl).not.toBeNull();
		const lines = rawJsonl!.trim().split("\n");
		expect(lines).toHaveLength(2);
		expect(JSON.parse(lines[0])).toMatchObject({
			role: "user",
			content: "로컬 브리지 테스트",
		});
		expect(JSON.parse(lines[1])).toMatchObject({
			role: "assistant",
			content: "안녕하세요",
			bridgeSessionId: "bridge-sess-42",
		});

		// HistoryTab immediately lists and restores the saved local-bridge session
		const onLoadSession = vi.fn();
		render(<HistoryTab onLoadSession={onLoadSession} />);
		await waitFor(() => {
			expect(screen.getByText("로컬 브리지 테스트")).toBeDefined();
		});

		fireEvent.click(screen.getByText("로컬 브리지 테스트"));
		await waitFor(() => {
			expect(onLoadSession).toHaveBeenCalledTimes(1);
			const state = useChatStore.getState();
			expect(state.localSessionId).toBe(localSessionId);
			expect(state.messages.map((m) => m.content)).toEqual([
				"로컬 브리지 테스트",
				"안녕하세요",
			]);
		});

		// Simulate page reload: fresh agent instance with empty in-memory sessionIdsByAdapter
		const emitted2: Array<Record<string, unknown>> = [];
		const agent2 = createLocalBridgeAgent({
			emit: (_ev, payload) => emitted2.push(JSON.parse(payload) as Record<string, unknown>),
			fetchImpl: fetchMock as unknown as typeof fetch,
		});
		agent2.sendLine(
			JSON.stringify({
				type: "chat_request",
				requestId: "req-hist-2",
				sessionId: localSessionId,
				messages: [{ role: "user", content: "이어서 질문" }],
			}),
		);
		await vi.waitFor(() => {
			expect(emitted2.some((p) => p.type === "finish")).toBe(true);
		});

		expect(seenRequestBodies[1]?.sessionId).toBe("bridge-sess-42");
		expect(failingBridgeFs.writeBytes).not.toHaveBeenCalled();
	});

	it("isolates OPFS persistence failures with Logger.warn without breaking chat finish response", async () => {
		const warnSpy = vi.spyOn(Logger, "warn").mockImplementation(() => {});
		const failingAppend = vi.fn().mockRejectedValue(new Error("opfs_quota_exceeded"));
		const fetchMock = vi.fn(async () =>
			makeSseResponse([
				'event: delta\ndata: {"text":"응답 성공"}\n\n',
				'event: done\ndata: {"sessionId":"s-err"}\n\n',
			]),
		);

		const emitted: Array<Record<string, unknown>> = [];
		const agent = createLocalBridgeAgent({
			emit: (_ev, payload) => emitted.push(JSON.parse(payload) as Record<string, unknown>),
			fetchImpl: fetchMock as unknown as typeof fetch,
			appendConversationMessages:
				failingAppend as unknown as typeof appendWebConversationMessages,
		});

		agent.sendLine(
			JSON.stringify({
				type: "chat_request",
				requestId: "req-opfs-fail",
				sessionId: "chat-fail-1",
				messages: [{ role: "user", content: "저장 실패 테스트" }],
			}),
		);

		await vi.waitFor(() => {
			expect(emitted.some((p) => p.type === "finish")).toBe(true);
		});

		expect(failingAppend).toHaveBeenCalledTimes(1);
		expect(emitted.some((p) => p.type === "error")).toBe(false);
		expect(emitted.filter((p) => p.type === "text").map((p) => p.text)).toEqual([
			"응답 성공",
		]);
		expect(warnSpy).toHaveBeenCalled();
	});

	it("does not persist turns that end in error", async () => {
		const appendSpy = vi.fn().mockResolvedValue(undefined);
		const fetchMock = vi.fn(async () =>
			makeSseResponse([
				'event: delta\ndata: {"text":"partial"}\n\n',
				'event: error\ndata: {"code":"cli_failed","message":"boom"}\n\n',
			]),
		);
		const emitted: Array<Record<string, unknown>> = [];
		const agent = createLocalBridgeAgent({
			emit: (_ev, payload) => emitted.push(JSON.parse(payload) as Record<string, unknown>),
			fetchImpl: fetchMock as unknown as typeof fetch,
			appendConversationMessages:
				appendSpy as unknown as typeof appendWebConversationMessages,
		});

		agent.sendLine(
			JSON.stringify({
				type: "chat_request",
				requestId: "req-err-1",
				sessionId: "chat-err-1",
				messages: [{ role: "user", content: "실패 턴" }],
			}),
		);

		await vi.waitFor(() => {
			expect(emitted.some((p) => p.type === "error")).toBe(true);
		});
		expect(appendSpy).not.toHaveBeenCalled();
	});
});
