// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { WebVivariTerminalPanel } from "../../../apps/workspace/WebVivariTerminalPanel";
import { useAppStore } from "../../../stores/app";
import { useChatStore } from "../../../stores/chat";
import { getBridgeForApp } from "../../active-bridge";
import { appRegistry } from "../../app-registry";
import { saveConfig } from "../../config";
import {
	type CodexAppServerLike,
	createVivariCodexEngine,
} from "../vivari-codex-engine";
import {
	getVivariSessionSnapshot,
	resetVivariSessionMonitorForTests,
} from "../vivari-session-monitor";
import { createVivariWorkspaceHandler } from "../vivari-workspace-rpc";
import { createMemoryWebFs } from "../web-fs";

vi.mock("@tauri-apps/api/core", () => ({
	invoke: vi.fn().mockResolvedValue(null),
}));
vi.mock("@tauri-apps/api/event", () => ({
	listen: vi.fn().mockResolvedValue(() => {}),
	emit: vi.fn().mockResolvedValue(undefined),
}));
vi.mock("../web-assets", async (importOriginal) => {
	const actual = await importOriginal<typeof import("../web-assets")>();
	return {
		...actual,
		isWebMode: () => true,
	};
});

import { ChatArea } from "../../../components/ChatArea";

function makeServer() {
	const requests: { method: string; params?: Record<string, unknown> }[] = [];
	let handler:
		| ((event: { method: string; params: Record<string, unknown> }) => void)
		| null = null;
	let turnSeq = 0;
	const server: CodexAppServerLike = {
		async request(req) {
			requests.push(req);
			if (req.method === "thread/start") return { thread: { id: "th-w418" } };
			if (req.method === "turn/start") {
				turnSeq += 1;
				return { turn: { id: `tu-w418-${turnSeq}` } };
			}
			return {};
		},
		setEventHandler(fn) {
			handler = fn;
		},
		setSessionOptions() {},
		set_code_executor() {},
		free() {},
	};
	return {
		server,
		requests,
		emit: (method: string, params: Record<string, unknown>) =>
			handler?.({ method, params }),
	};
}

async function flush(): Promise<void> {
	for (let i = 0; i < 8; i++) await Promise.resolve();
}

describe("Wave 4.18: auto-open installed app bridge, per-turn live clock, live progress & terminal tool logs", () => {
	const cleanups: Array<() => void> = [];

	beforeEach(() => {
		localStorage.clear();
		resetVivariSessionMonitorForTests();
		useAppStore.setState({ activeApp: null });
		useChatStore.setState({
			messages: [],
			isStreaming: false,
			streamingContent: "",
			streamingThinking: "",
			streamingToolCalls: [],
		});
		Element.prototype.scrollIntoView = vi.fn();
		saveConfig({
			provider: "naia",
			model: "naia-default",
			apiKey: "",
			naiaKey: "test-key",
			ttsEnabled: false,
			locale: "ko",
		});
	});

	afterEach(() => {
		cleanup();
		vi.useRealTimers();
		while (cleanups.length > 0) {
			cleanups.pop()?.();
		}
		appRegistry.unregister("tarot");
		resetVivariSessionMonitorForTests();
		useAppStore.setState({ activeApp: null });
	});

	it("auto-opens unmounted tarot app via setActiveApp('tarot') and waits for delayed bridge registration before callTool succeeds", async () => {
		appRegistry.register({
			id: "tarot",
			name: "Tarot",
			source: "installed",
			storeSignatureVerified: true,
			center: () => null,
			tools: [
				{
					name: "app_tarot_draw",
					description: "Draw tarot cards",
					parameters: {
						type: "object",
						properties: { count: { type: "integer" } },
					},
				},
			],
		});

		const openedApps: Array<string | null> = [];
		const handler = createVivariWorkspaceHandler({
			fs: createMemoryWebFs(),
			registry: appRegistry,
			getActiveApp: () => useAppStore.getState().activeApp,
			setActiveApp: (appId) => {
				openedApps.push(appId);
				useAppStore.getState().setActiveApp(appId);
				// Simulate async React mount + iframe bridge registration after 60ms
				if (appId === "tarot") {
					setTimeout(() => {
						const unsub = getBridgeForApp("tarot").onToolCall(
							"app_tarot_draw",
							async (args) => `drawn:${String(args.count ?? 1)}`,
						);
						cleanups.push(unsub);
					}, 60);
				}
			},
		});

		const result = (await handler({
			operation: "app_tool",
			tool: "app_tarot_draw",
			args: { count: 3 },
		})) as { output: string; isError: boolean };

		expect(openedApps).toContain("tarot");
		expect(useAppStore.getState().activeApp).toBe("tarot");
		expect(result.isError).toBe(false);
		expect(result.output).toBe("drawn:3");
	});

	it("injects fresh local date/time/offset on every turn so consecutive turns reflect updated time", async () => {
		let currentMs = new Date(2026, 11, 1, 10, 58, 0).getTime();
		const { server, requests, emit } = makeServer();
		const engine = createVivariCodexEngine({
			origin: "test-double",
			createAppServer: () => server,
			getSession: () => ({ token: "tok-w418-clock" }),
			emit: () => {},
			now: () => currentMs,
			fs: createMemoryWebFs(),
		});

		try {
			// Turn 1 at 10:58:00
			engine.sendLine(
				JSON.stringify({
					type: "chat_request",
					requestId: "req-clock-1",
					messages: [{ role: "user", content: "지금 몇 시야?" }],
				}),
			);
			await flush();

			emit("turn/completed", {
				threadId: "th-w418",
				turn: { id: "tu-w418-1", status: "completed" },
			});
			await flush();

			// Advance clock by 3 minutes 15 seconds for Turn 2 -> 11:01:15
			currentMs = new Date(2026, 11, 1, 11, 1, 15).getTime();
			engine.sendLine(
				JSON.stringify({
					type: "chat_request",
					requestId: "req-clock-2",
					messages: [{ role: "user", content: "1분 후에 알림 줘" }],
				}),
			);
			await flush();

			const turnStarts = requests.filter((r) => r.method === "turn/start");
			expect(turnStarts).toHaveLength(2);
			const text1 = (
				turnStarts[0]?.params?.input as Array<{ text?: string }> | undefined
			)?.[0]?.text ?? "";
			const text2 = (
				turnStarts[1]?.params?.input as Array<{ text?: string }> | undefined
			)?.[0]?.text ?? "";

			expect(text1).toContain("2026-12-01 10:58:00");
			expect(text1).toMatch(/[+-]\d{2}:\d{2}/);
			expect(text2).toContain("2026-12-01 11:01:15");
			expect(text2).not.toContain("2026-12-01 10:58:00");
		} finally {
			engine.dispose();
		}
	});

	it("renders chat-live-progress with 생각 중… + ticking seconds and switches to friendly tool labels during tool execution", async () => {
		vi.useFakeTimers();
		render(<ChatArea />);

		await act(async () => {
			useChatStore.setState({
				isStreaming: true,
				streamingContent: "",
				streamingThinking: "",
				streamingToolCalls: [],
			});
		});

		const badge = screen.getByTestId("chat-live-progress");
		expect(badge.textContent).toContain("생각 중…");

		await act(async () => {
			vi.advanceTimersByTime(3000);
		});
		expect(screen.getByTestId("chat-live-progress").textContent).toContain("3초");

		// Switch to running schedule tool
		await act(async () => {
			useChatStore.setState({
				isStreaming: true,
				streamingToolCalls: [
					{
						toolCallId: "tc-sched-1",
						toolName: "skill_ax_schedule_upsert",
						args: { title: "1분 후 알림" },
						status: "running",
					},
				],
			});
		});
		expect(screen.getByTestId("chat-live-progress").textContent).toContain(
			"일정 등록 중…",
		);

		// Switch to running HTML web app write tool
		await act(async () => {
			useChatStore.setState({
				isStreaming: true,
				streamingToolCalls: [
					{
						toolCallId: "tc-vibe-1",
						toolName: "write",
						args: { path: "/workspace/vibe/timer.html" },
						status: "running",
					},
				],
			});
		});
		expect(screen.getByTestId("chat-live-progress").textContent).toContain(
			"HTML 웹앱 작성 중…",
		);
	});

	it("records [HH:MM:SS] ▶ <tool> and ✓ <tool> (<sec>s) terminal log events on naia-agent session and displays them in WebVivariTerminalPanel", async () => {
		let currentMs = new Date(2026, 11, 1, 10, 58, 10).getTime();
		const { server, emit } = makeServer();
		const engine = createVivariCodexEngine({
			origin: "test-double",
			createAppServer: () => server,
			getSession: () => ({ token: "tok-w418-log" }),
			emit: () => {},
			now: () => currentMs,
			fs: createMemoryWebFs(),
		});

		try {
			engine.sendLine(
				JSON.stringify({
					type: "chat_request",
					requestId: "req-log-1",
					messages: [{ role: "user", content: "타로 뽑아줘" }],
				}),
			);
			await flush();

			emit("guest/toolStart", {
				threadId: "th-w418",
				turnId: "tu-w418-1",
				toolCallId: "ws-1",
				toolName: "app_tarot_draw",
			});

			currentMs += 1400;
			emit("guest/toolEnd", {
				threadId: "th-w418",
				turnId: "tu-w418-1",
				toolCallId: "ws-1",
				toolName: "app_tarot_draw",
				success: true,
			});

			const snap = getVivariSessionSnapshot();
			const summaries = snap.events.map((e) => e.summary);
			expect(
				summaries.some((s) => /\[\d{2}:\d{2}:\d{2}\] ▶ app_tarot_draw/.test(s)),
			).toBe(true);
			expect(
				summaries.some((s) =>
					/\[\d{2}:\d{2}:\d{2}\] ✓ app_tarot_draw \(1\.4s\)/.test(s),
				),
			).toBe(true);

			render(<WebVivariTerminalPanel defaultExpanded />);
			fireEvent.click(screen.getByTestId("web-vivari-agent-tab"));
			const eventsEl = screen.getByTestId("web-vivari-agent-events");
			expect(eventsEl.textContent).toContain("▶ app_tarot_draw");
			expect(eventsEl.textContent).toContain("✓ app_tarot_draw (1.4s)");
		} finally {
			engine.dispose();
		}
	});
});
