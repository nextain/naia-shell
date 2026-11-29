// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	type CodexAppServerLike,
	type VivariGuestLike,
	createVivariCodexEngine,
	runVivariTerminalCommand,
} from "../vivari-codex-engine";
import {
	AGENT_RUNTIME_DEFAULT_SESSION_ID,
	AGENT_RUNTIME_KIND,
	AGENT_RUNTIME_NAME,
} from "../agent-runtime-brand";
import {
	cancelActiveVivariTurn,
	getVivariSessionSnapshot,
	recordVivariSessionEvent,
	registerVivariCancelHandler,
	resetVivariSessionMonitorForTests,
	selectVivariSession,
	setVivariSessionState,
	subscribeVivariSession,
	upsertVivariSession,
} from "../vivari-session-monitor";
import type { VivariWorkspaceWriteApproval } from "../vivari-workspace-rpc";
import { createMemoryWebFs } from "../web-fs";

type Event = { method: string; params: Record<string, unknown> };

function makeAppServer() {
	let handler: ((event: Event) => void) | null = null;
	let executor: ((json: string) => Promise<string>) | null = null;
	let approval: VivariWorkspaceWriteApproval | undefined;
	const requests: { method: string; params?: Record<string, unknown> }[] = [];

	const server: CodexAppServerLike & {
		setWorkspaceWriteApproval(next: VivariWorkspaceWriteApproval): void;
	} = {
		setWorkspaceWriteApproval(next) {
			approval = next;
		},
		async request(req) {
			requests.push(req);
			if (req.method === "thread/start") return { thread: { id: "th1" } };
			if (req.method === "turn/start") return { turn: { id: "tu1" } };
			return {};
		},
		setEventHandler(fn) {
			handler = fn as (event: Event) => void;
		},
		setSessionOptions() {},
		set_code_executor(fn) {
			executor = fn;
		},
		free() {},
	};

	return {
		server,
		requests,
		emit: (event: Event) => handler?.(event),
		authorizeWrite: (...args: Parameters<VivariWorkspaceWriteApproval>) =>
			approval?.(...args) ?? Promise.resolve(false),
		get executor() {
			return executor;
		},
	};
}

describe("vivari-session-monitor store", () => {
	beforeEach(() => {
		resetVivariSessionMonitorForTests();
	});

	afterEach(() => {
		resetVivariSessionMonitorForTests();
	});

	it("tracks state transitions, subscribers, cancel handler, and caps events at 200", () => {
		const listener = vi.fn();
		const unsub = subscribeVivariSession(listener);

		expect(getVivariSessionSnapshot()).toMatchObject({
			status: "idle",
			activeRequestId: null,
			turnCount: 0,
			canCancel: false,
			events: [],
		});

		setVivariSessionState({
			status: "running",
			activeRequestId: "req-1",
			turnCount: 1,
			startedAt: 1000,
		});
		const cancelFn = vi.fn();
		registerVivariCancelHandler(cancelFn);

		expect(getVivariSessionSnapshot().status).toBe("running");
		expect(getVivariSessionSnapshot().canCancel).toBe(true);
		expect(cancelActiveVivariTurn()).toBe(true);
		expect(cancelFn).toHaveBeenCalledTimes(1);

		for (let i = 0; i < 215; i += 1) {
			recordVivariSessionEvent({
				kind: "workspace_rpc",
				summary: `event-${i}`,
				timestamp: 2000 + i,
			});
		}

		const snap = getVivariSessionSnapshot();
		expect(snap.events.length).toBe(200);
		expect(snap.events[0]?.summary).toBe("event-15");
		expect(snap.events[199]?.summary).toBe("event-214");
		expect(listener).toHaveBeenCalled();

		unsub();
	});

	it("manages multi-session herdr-compatible registry and selectVivariSession", () => {
		const initial = getVivariSessionSnapshot();
		expect(AGENT_RUNTIME_NAME).toBe("naia-agent");
		expect(AGENT_RUNTIME_KIND).toBe("naia-agent");
		expect(AGENT_RUNTIME_DEFAULT_SESSION_ID).toBe("naia-agent-main");
		expect(initial.selectedSessionId).toBe("naia-agent-main");
		expect(initial.sessions).toHaveLength(1);
		expect(initial.sessions[0]).toMatchObject({
			id: "naia-agent-main",
			name: "naia-agent",
			kind: "naia-agent",
			status: "idle",
		});

		upsertVivariSession({
			id: "exec-1",
			name: "exec-1",
			kind: "vivari-shell",
			status: "running",
			startedAt: 3000,
		});
		recordVivariSessionEvent({
			sessionId: "exec-1",
			kind: "code_exec",
			summary: "node script started",
			timestamp: 3001,
		});

		expect(selectVivariSession("exec-1")).toBe(true);
		expect(selectVivariSession("does-not-exist")).toBe(false);

		const snap = getVivariSessionSnapshot();
		expect(snap.selectedSessionId).toBe("exec-1");
		expect(snap.sessions).toHaveLength(2);
		const execSession = snap.sessions.find((s) => s.id === "exec-1");
		expect(execSession).toMatchObject({
			id: "exec-1",
			kind: "vivari-shell",
			status: "running",
		});
		expect(execSession?.events).toHaveLength(1);
		expect(execSession?.events[0]?.summary).toContain("node script started");
		// Backward-compatible primary snapshot events remain isolated to codex-main
		expect(snap.events).toHaveLength(0);
	});
});

describe("vivari-codex-engine -> vivari-session-monitor wiring", () => {
	beforeEach(() => {
		resetVivariSessionMonitorForTests();
	});

	afterEach(() => {
		resetVivariSessionMonitorForTests();
	});

	it("emits turn_start, gateway_request, workspace_rpc, code_exec, approval_request, and turn_complete", async () => {
		const app = makeAppServer();
		const engine = createVivariCodexEngine({
			origin: "test-double",
			createAppServer: () => app.server,
			getSession: () => ({ token: "naia_secret_token_xyz" }),
			emit: () => {},
			now: () => 5000,
			codeExecutor: async () =>
				JSON.stringify({
					output: "hello from node Bearer secret_should_redact",
				}),
		});

		engine.sendLine(
			JSON.stringify({
				type: "chat_request",
				requestId: "req-42",
				messages: [{ role: "user", content: "hi" }],
			}),
		);

		await vi.waitFor(() => {
			expect(getVivariSessionSnapshot().status).toBe("running");
		});
		expect(getVivariSessionSnapshot().activeRequestId).toBe("req-42");
		expect(getVivariSessionSnapshot().turnCount).toBe(1);
		expect(getVivariSessionSnapshot().canCancel).toBe(true);

		app.emit({
			method: "guest/gatewayRequest",
			params: { requestId: "gw_12345" },
		});
		app.emit({ method: "guest/workspaceUsed", params: {} });

		// Run code executor
		expect(app.executor).toBeTruthy();
		await app.executor?.(JSON.stringify({ source: "console.log(1)" }));

		// Request write approval
		const approvalPromise = app.authorizeWrite(
			{ scope: "docs", path: "/workspace/docs/a.md" },
			{ content: "hi" },
		);
		expect(getVivariSessionSnapshot().status).toBe("waiting_approval");

		const approvalEvent = getVivariSessionSnapshot().events.find(
			(e) => e.kind === "approval_request",
		);
		expect(approvalEvent?.summary).toContain("/workspace/docs/a.md");

		// Resolve approval
		engine.sendLine(
			JSON.stringify({
				type: "approval_response",
				requestId: "req-42",
				toolCallId: "vivari-write-1",
				decision: "approve",
			}),
		);
		await approvalPromise;
		expect(getVivariSessionSnapshot().status).toBe("running");

		// Complete turn
		app.emit({
			method: "turn/completed",
			params: { turn: { id: "tu1", status: "completed" } },
		});

		const snap = getVivariSessionSnapshot();
		expect(snap.status).toBe("idle");
		expect(snap.activeRequestId).toBeNull();
		expect(snap.canCancel).toBe(false);
		const kinds = snap.events.map((e) => e.kind);
		expect(kinds).toContain("turn_start");
		expect(kinds).toContain("gateway_request");
		expect(kinds).toContain("workspace_rpc");
		expect(kinds).toContain("code_exec");
		expect(kinds).toContain("approval_request");
		expect(kinds).toContain("turn_complete");

		// Ensure no secret leaked into monitor events
		const serialized = JSON.stringify(snap.events);
		expect(serialized).not.toContain("secret_should_redact");
		expect(serialized).not.toContain("naia_secret_token_xyz");
	});

	it("cancels active turn via cancelActiveVivariTurn and handles guest/exited", async () => {
		const app = makeAppServer();
		const engine = createVivariCodexEngine({
			origin: "test-double",
			createAppServer: () => app.server,
			getSession: () => ({ token: "tok-1" }),
			emit: () => {},
		});

		engine.sendLine(
			JSON.stringify({
				type: "chat_request",
				requestId: "req-cancel",
				messages: [{ role: "user", content: "run" }],
			}),
		);

		await vi.waitFor(() => {
			expect(getVivariSessionSnapshot().canCancel).toBe(true);
		});

		expect(cancelActiveVivariTurn()).toBe(true);
		expect(getVivariSessionSnapshot().status).toBe("idle");
		expect(getVivariSessionSnapshot().canCancel).toBe(false);

		app.emit({ method: "guest/exited", params: {} });
		expect(getVivariSessionSnapshot().status).toBe("exited");
		expect(
			getVivariSessionSnapshot().events.some((e) => e.kind === "guest_exited"),
		).toBe(true);
	});
});

describe("runVivariTerminalCommand", () => {
	beforeEach(() => {
		resetVivariSessionMonitorForTests();
	});

	it("supports help, clear, pwd, ls, write, cat, status/ps, and node", async () => {
		const fs = createMemoryWebFs();

		expect((await runVivariTerminalCommand("help", { fs })).output).toContain(
			"ls",
		);
		expect((await runVivariTerminalCommand("clear", { fs })).clear).toBe(true);
		expect((await runVivariTerminalCommand("pwd", { fs })).output).toBe(
			"/workspace",
		);
		expect((await runVivariTerminalCommand("ls", { fs })).output).toContain(
			"/workspace/docs",
		);

		const writeRes = await runVivariTerminalCommand(
			"write /workspace/docs/note.txt hello vivari world",
			{ fs },
		);
		expect(writeRes.isError).toBeFalsy();

		const lsDocs = await runVivariTerminalCommand("ls /workspace/docs", { fs });
		expect(lsDocs.output).toContain("note.txt");

		const catRes = await runVivariTerminalCommand(
			"cat /workspace/docs/note.txt",
			{ fs },
		);
		expect(catRes.output).toBe("hello vivari world");

		const statusRes = await runVivariTerminalCommand("status", { fs });
		expect(statusRes.output).toContain("idle");

		const noGuestRes = await runVivariTerminalCommand(
			'node -e "console.log(1)"',
			{ fs },
		);
		expect(noGuestRes.output.toLowerCase()).toContain("guest");

		const mockGuest: VivariGuestLike = {
			writeFile: vi.fn(async () => {}),
			spawnNode: vi.fn(async () => ({
				exitCode: 0,
				stdout: "42\n",
				stderr: "",
			})),
		};
		const nodeRes = await runVivariTerminalCommand("node /workspace/vibe/a.js", {
			fs,
			guest: mockGuest,
		});
		expect(mockGuest.spawnNode).toHaveBeenCalledWith("/workspace/vibe/a.js");
		expect(nodeRes.output).toContain("42");
	});
});
