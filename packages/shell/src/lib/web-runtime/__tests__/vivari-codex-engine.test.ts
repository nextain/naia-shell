// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import { useChatStore } from "../../../stores/chat";
import {
	type CodexAppServerLike,
	type VivariGuestLike,
	bindVivariCodexAuthLifecycle,
	createVivariCodexEngine,
	createVivariGuestExecutor,
} from "../vivari-codex-engine";
import { installVivariCodexEngine } from "../vivari-codex-wiring";
import {
	getVivariSessionSnapshot,
	resetVivariSessionMonitorForTests,
} from "../vivari-session-monitor";
import { WEB_REMOTE_KEY_STORAGE_KEY } from "../web-auth";
import {
	type VivariWorkspaceWriteApproval,
	createVivariWorkspaceHandler,
} from "../vivari-workspace-rpc";
import { createMemoryWebFs } from "../web-fs";
import { createVivariMountHost } from "../vivari-mount";

type Event = { method: string; params: Record<string, unknown> };

function makeAppServer() {
	const requests: { method: string; params?: Record<string, unknown> }[] = [];
	let handler: ((event: Event) => void) | null = null;
	let disposed = false;
	let sessionOptions: unknown = null;
	let executor: ((json: string) => Promise<string>) | null = null;
	let approval: VivariWorkspaceWriteApproval | undefined;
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
		setSessionOptions(options) {
			sessionOptions = options;
		},
		set_code_executor(fn) {
			executor = fn;
		},
		free() {
			disposed = true;
		},
	};
	return {
		server,
		requests,
		emit: (event: Event) => handler?.(event),
		authorizeWrite: (...args: Parameters<VivariWorkspaceWriteApproval>) =>
			approval?.(...args) ?? Promise.resolve(false),
		get disposed() {
			return disposed;
		},
		get sessionOptions() {
			return sessionOptions;
		},
		get executor() {
			return executor;
		},
	};
}

function chatLine(requestId: string, text = "hello"): string {
	return JSON.stringify({
		type: "chat_request",
		requestId,
		messages: [
			{ role: "assistant", content: "old" },
			{ role: "user", content: text },
		],
	});
}

function setup(
	opts: { session?: { token: string; expiresAt?: number } | null } = {},
) {
	const app = makeAppServer();
	const emitted: Record<string, unknown>[] = [];
	const tokens: string[] = [];
	let session: { token: string; expiresAt?: number } | null =
		opts.session === undefined
			? { token: "tok-1", expiresAt: 10_000 }
			: opts.session;
	const timers: { fn: () => void; ms: number; cleared: boolean }[] = [];
	let nowMs = 1_000;
	const engine = createVivariCodexEngine({
		origin: "test-double",
		createAppServer: (token) => {
			tokens.push(token);
			return app.server;
		},
		getSession: () => session,
		emit: (_event, payload) => void emitted.push(JSON.parse(payload)),
		now: () => nowMs,
		setTimer: (fn, ms) => {
			const timer = { fn, ms, cleared: false };
			timers.push(timer);
			return timer;
		},
		clearTimer: (handle) => {
			(handle as { cleared: boolean }).cleared = true;
		},
	});
	return {
		app,
		emitted,
		tokens,
		timers,
		engine,
		setSession: (next: typeof session) => {
			session = next;
		},
		setNow: (ms: number) => {
			nowMs = ms;
		},
	};
}

async function flush(): Promise<void> {
	for (let i = 0; i < 6; i++) await Promise.resolve();
}

describe("vivari codex engine adapter", () => {
	it("runs thread/start + turn/start and maps core events to shell chunks", async () => {
		const ctx = setup();
		ctx.engine.sendLine(chatLine("r1", "what is 1+1"));
		await flush();
		expect(ctx.app.requests.map((r) => r.method)).toEqual([
			"thread/start",
			"turn/start",
		]);
		expect(ctx.app.requests[1]?.params).toMatchObject({
			threadId: "th1",
			input: [
				{
					type: "text",
					text: expect.stringContaining("what is 1+1"),
				},
			],
		});
		ctx.app.emit({
			method: "item/agentMessage/delta",
			params: { threadId: "th1", turnId: "tu1", delta: "two" },
		});
		ctx.app.emit({
			method: "turn/completed",
			params: { threadId: "th1", turn: { id: "tu1", status: "completed" } },
		});
		expect(ctx.emitted).toEqual([
			{ type: "text", requestId: "r1", text: "two" },
			{
				type: "finish",
				requestId: "r1",
				engine: "vivari-codex",
				origin: "test-double",
			},
		]);
	});

	const request = {
		operation: "write",
		path: "/workspace/docs/approval.md",
		text: "한글 본문",
	};
	const hostPath = "naia-adk/work/docs/approval.md";
	const decision = (
		requestId: string,
		toolCallId: unknown,
		value = "approve",
	) =>
		JSON.stringify({
			type: "approval_response",
			requestId,
			toolCallId,
			decision: value,
		});

	it("binds each workspace write to an explicit decision on the owning turn", async () => {
		const ctx = setup();
		const fs = createMemoryWebFs();
		const write = createVivariWorkspaceHandler({
			fs,
			authorizeWrite: ctx.app.authorizeWrite,
		});
		ctx.engine.sendLine(chatLine("student-turn"));
		await flush();

		const approved = write(request);
		void approved.catch(() => undefined);
		await flush();
		const first = ctx.emitted.find(
			(event) => event.type === "approval_request",
		);
		expect(first).toMatchObject({
			requestId: "student-turn",
			toolCallId: expect.any(String),
			toolName: "vivari_workspace_write",
			args: { path: "work/docs/approval.md", content: request.text },
		});
		ctx.engine.sendLine(decision("outside-turn", first?.toolCallId));
		ctx.engine.sendLine(decision("student-turn", "outside-tool"));
		await flush();
		expect(await fs.readText(hostPath)).toBeNull();
		ctx.engine.sendLine(decision("student-turn", first?.toolCallId));
		await expect(approved).resolves.toEqual({ bytes: 13 });
		expect(await fs.readText(hostPath)).toBe(request.text);

		const rejected = write({ ...request, text: "never saved" });
		void rejected.catch(() => undefined);
		await flush();
		const second = ctx.emitted
			.filter((event) => event.type === "approval_request")
			.at(-1);
		expect(second?.toolCallId).not.toBe(first?.toolCallId);
		ctx.engine.sendLine(decision("student-turn", first?.toolCallId));
		expect(await fs.readText(hostPath)).toBe(request.text);
		ctx.engine.sendLine(decision("student-turn", second?.toolCallId, "reject"));
		await expect(rejected).rejects.toThrow("vivari_workspace_write_denied");
		expect(await fs.readText(hostPath)).toBe(request.text);
	});

	it("rejects pending workspace approval on logout and a late decision cannot write", async () => {
		const ctx = setup();
		const fs = createMemoryWebFs();
		const write = createVivariWorkspaceHandler({
			fs,
			authorizeWrite: ctx.app.authorizeWrite,
		});
		ctx.engine.sendLine(chatLine("student-turn"));
		await flush();
		const pending = expect(write(request)).rejects.toThrow(
			"vivari_workspace_write_denied",
		);
		await flush();
		const approval = ctx.emitted.find(
			(event) => event.type === "approval_request",
		);
		expect(approval).toBeDefined();
		ctx.setSession(null);
		ctx.engine.handleAuthChanged();
		ctx.engine.sendLine(decision("student-turn", approval?.toolCallId));
		await pending;
		expect(await fs.readText(hostPath)).toBeNull();
	});

	it("blocks an approved workspace write when its turn ends before the lock is acquired", async () => {
		const ctx = setup();
		const fs = createMemoryWebFs();
		const write = createVivariWorkspaceHandler({
			fs,
			authorizeWrite: ctx.app.authorizeWrite,
			withLock: async (_name, job) => {
				ctx.engine.sendLine(
					JSON.stringify({ type: "cancel_stream", requestId: "student-turn" }),
				);
				return job();
			},
		});
		ctx.engine.sendLine(chatLine("student-turn"));
		await flush();
		const pending = expect(write(request)).rejects.toThrow(
			"vivari_workspace_write_denied",
		);
		await flush();
		const approval = ctx.emitted.find(
			(event) => event.type === "approval_request",
		);
		expect(approval).toBeDefined();
		ctx.engine.sendLine(decision("student-turn", approval?.toolCallId));
		await pending;
		expect(await fs.readText(hostPath)).toBeNull();
	});

	it("labels the evidence origin so a mock turn is never reported as real", async () => {
		const ctx = setup();
		ctx.engine.sendLine(chatLine("r1"));
		await flush();
		ctx.app.emit({
			method: "turn/completed",
			params: { threadId: "th1", turn: { id: "tu1", status: "completed" } },
		});
		const finish = ctx.emitted.find((chunk) => chunk.type === "finish");
		expect(finish?.origin).toBe("test-double");
		expect(finish?.origin).not.toBe("wasm");
	});

	it("requires a login session and never starts the engine without one", async () => {
		const ctx = setup({ session: null });
		ctx.engine.sendLine(chatLine("r2"));
		await flush();
		expect(ctx.tokens).toEqual([]);
		expect(ctx.emitted).toEqual([
			expect.objectContaining({
				type: "error",
				requestId: "r2",
				code: "vivari_codex_login_required",
			}),
		]);
	});

	it("hands the login session token to the engine and never echoes it", async () => {
		const ctx = setup();
		ctx.engine.sendLine(chatLine("r3"));
		await flush();
		ctx.app.emit({
			method: "item/agentMessage/delta",
			params: { threadId: "th1", turnId: "tu1", delta: "ok" },
		});
		expect(ctx.tokens).toEqual(["tok-1"]);
		expect(JSON.stringify(ctx.emitted)).not.toContain("tok-1");
		expect(JSON.stringify(ctx.app.sessionOptions)).not.toContain("tok-1");
	});

	it("scopes the session to the mounted workspace instructions", async () => {
		const ctx = setup();
		ctx.engine.sendLine(chatLine("r4"));
		await flush();
		const options = ctx.app.sessionOptions as {
			cwd: string;
			instructions: { developer: string };
		};
		expect(options.cwd).toBe("/workspace");
		expect(options.instructions.developer).toContain("/workspace/docs");
		expect(options.instructions.developer).toContain("/workspace/vibe");
	});

	it("cancel_stream interrupts the turn and drops later events", async () => {
		const ctx = setup();
		ctx.engine.sendLine(chatLine("r5"));
		await flush();
		ctx.engine.sendLine(
			JSON.stringify({ type: "cancel_stream", requestId: "r5" }),
		);
		await flush();
		expect(ctx.app.requests.at(-1)).toMatchObject({
			method: "turn/interrupt",
			params: { threadId: "th1", turnId: "tu1" },
		});
		ctx.app.emit({
			method: "item/agentMessage/delta",
			params: { threadId: "th1", turnId: "tu1", delta: "late" },
		});
		ctx.app.emit({
			method: "turn/completed",
			params: { threadId: "th1", turn: { id: "tu1", status: "interrupted" } },
		});
		expect(ctx.emitted.filter((chunk) => chunk.type === "text")).toEqual([]);
		expect(ctx.emitted.filter((chunk) => chunk.type === "finish")).toEqual([]);
		expect(ctx.engine.activeRequestIds()).toEqual([]);
	});

	it("stops the turn when the login session expires", async () => {
		const ctx = setup({ session: { token: "tok-1", expiresAt: 5_000 } });
		ctx.engine.sendLine(chatLine("r6"));
		await flush();
		const timer = ctx.timers.find((t) => !t.cleared);
		expect(timer?.ms).toBe(4_000);
		timer?.fn();
		await flush();
		expect(ctx.app.requests.at(-1)?.method).toBe("turn/interrupt");
		expect(ctx.emitted.at(-1)).toMatchObject({
			type: "error",
			requestId: "r6",
			code: "vivari_codex_session_expired",
		});
		expect(ctx.app.disposed).toBe(true);
		expect(ctx.engine.activeRequestIds()).toEqual([]);
	});

	it("refuses a turn whose session already expired", async () => {
		const ctx = setup({ session: { token: "tok-1", expiresAt: 900 } });
		ctx.engine.sendLine(chatLine("r7"));
		await flush();
		expect(ctx.tokens).toEqual([]);
		expect(ctx.emitted[0]).toMatchObject({
			type: "error",
			code: "vivari_codex_session_expired",
		});
	});

	it("logout stops the running turn and disposes the engine", async () => {
		const ctx = setup();
		ctx.engine.sendLine(chatLine("r8"));
		await flush();
		ctx.setSession(null);
		ctx.engine.handleAuthChanged();
		await flush();
		expect(ctx.app.requests.at(-1)?.method).toBe("turn/interrupt");
		expect(ctx.emitted.at(-1)).toMatchObject({
			type: "error",
			requestId: "r8",
			code: "vivari_codex_logged_out",
		});
		expect(ctx.app.disposed).toBe(true);
		ctx.app.emit({
			method: "item/agentMessage/delta",
			params: { threadId: "th1", turnId: "tu1", delta: "after logout" },
		});
		expect(JSON.stringify(ctx.emitted)).not.toContain("after logout");
	});

	it("keeps the turn running when the auth event shows the same session", async () => {
		const ctx = setup();
		ctx.engine.sendLine(chatLine("r9"));
		await flush();
		ctx.engine.handleAuthChanged();
		await flush();
		expect(ctx.app.disposed).toBe(false);
		expect(ctx.engine.activeRequestIds()).toEqual(["r9"]);
	});

	it("binds to the web auth-changed event so logout reaches the engine", async () => {
		const ctx = setup();
		const unbind = bindVivariCodexAuthLifecycle(ctx.engine, window);
		ctx.engine.sendLine(chatLine("r10"));
		await flush();
		ctx.setSession(null);
		window.dispatchEvent(new CustomEvent("naia-web-auth-changed"));
		await flush();
		expect(ctx.emitted.at(-1)).toMatchObject({
			code: "vivari_codex_logged_out",
		});
		unbind();
	});

	it("surfaces a failed turn as an error chunk, not as direct chat", async () => {
		const ctx = setup();
		ctx.engine.sendLine(chatLine("r11"));
		await flush();
		ctx.app.emit({
			method: "turn/completed",
			params: {
				threadId: "th1",
				turn: { id: "tu1", status: "failed", error: { message: "boom" } },
			},
		});
		expect(ctx.emitted.at(-1)).toMatchObject({
			type: "error",
			requestId: "r11",
			message: expect.stringContaining("boom"),
		});
	});

	it("rejects a second concurrent turn", async () => {
		const ctx = setup();
		ctx.engine.sendLine(chatLine("r12"));
		await flush();
		ctx.engine.sendLine(chatLine("r13"));
		await flush();
		expect(ctx.emitted.at(-1)).toMatchObject({
			type: "error",
			requestId: "r13",
			code: "vivari_codex_busy",
		});
	});
});

function makeGuest() {
	const files = new Map<string, string>();
	const spawned: { file: string; source: string | undefined }[] = [];
	const guest: VivariGuestLike = {
		async writeFile(path, data) {
			files.set(path, data);
		},
		async spawnNode(file) {
			spawned.push({ file, source: files.get(file) });
			return { exitCode: 0, stdout: "42\n", stderr: "" };
		},
	};
	return { guest, files, spawned };
}

describe("vivari guest code executor", () => {
	it("writes the code-mode source to a guest scratch file and spawns node on it", async () => {
		const { guest, spawned } = makeGuest();
		const executor = createVivariGuestExecutor({ guest });
		const out = JSON.parse(
			await executor(
				JSON.stringify({
					source: "console.log(42)",
					stored_values: {},
					enabled_tools: [],
				}),
			),
		);
		expect(out.output).toBe("42\n");
		expect(spawned).toHaveLength(1);
		expect(spawned[0]?.file).toMatch(/^\/tmp\/codex-run-[\w-]+\.js$/);
		expect(spawned[0]?.source).toContain("console.log(42)");
	});

	it("reports a non-zero exit as error_text", async () => {
		const { guest } = makeGuest();
		guest.spawnNode = async () => ({ exitCode: 1, stdout: "", stderr: "bad" });
		const executor = createVivariGuestExecutor({ guest });
		const out = JSON.parse(
			await executor(
				JSON.stringify({ source: "x", stored_values: {}, enabled_tools: [] }),
			),
		);
		expect(out.error_text).toContain("bad");
	});

	it("rejects malformed executor input instead of running it", async () => {
		const { guest, spawned } = makeGuest();
		const executor = createVivariGuestExecutor({ guest });
		await expect(executor("not json")).rejects.toThrow(
			/vivari_executor_invalid/,
		);
		await expect(executor(JSON.stringify({ source: 5 }))).rejects.toThrow(
			/vivari_executor_invalid/,
		);
		expect(spawned).toEqual([]);
	});

	it("is not offered as a shell command channel to the chat caller", async () => {
		const { guest, spawned } = makeGuest();
		const ctx = setup();
		ctx.engine.sendLine(
			JSON.stringify({ type: "exec_command", requestId: "x1", command: "ls" }),
		);
		await flush();
		expect(spawned).toEqual([]);
		expect(ctx.app.requests).toEqual([]);
		void guest;
	});

	it("exposes the mount host to the guest only through the contract", async () => {
		const fs = createMemoryWebFs();
		const host = createVivariMountHost({ fs });
		await host.write("/workspace/docs/n.md", "shared");
		expect(await fs.readText("naia-adk/work/docs/n.md")).toBe("shared");
		await expect(host.read("/workspace/../ax/x")).rejects.toThrow(
			/vivari_mount_denied/,
		);
	});

	it("supports sessions/attach terminal commands and reuses/cleans /tmp scratch file in node -e", async () => {
		const { runVivariTerminalCommand } = await import("../vivari-codex-engine");
		const {
			resetVivariSessionMonitorForTests,
			upsertVivariSession,
			getVivariSessionSnapshot,
		} = await import("../vivari-session-monitor");

		resetVivariSessionMonitorForTests();
		upsertVivariSession({
			id: "exec-1",
			name: "exec-1",
			kind: "vivari-shell",
			status: "running",
		});

		const fs = createMemoryWebFs();
		const lsSessions = await runVivariTerminalCommand("sessions", { fs });
		expect(lsSessions.isError).toBeFalsy();
		expect(lsSessions.output).toContain("naia-agent-main");
		expect(lsSessions.output).toContain("naia-agent");
		expect(lsSessions.output).not.toContain(["codex", "agent"].join("-"));
		expect(lsSessions.output).not.toContain(["naia-agent", "(codex)"].join(""));
		expect(lsSessions.output).toContain("exec-1");

		const attachRes = await runVivariTerminalCommand("attach exec-1", { fs });
		expect(attachRes.isError).toBeFalsy();
		expect(getVivariSessionSnapshot().selectedSessionId).toBe("exec-1");

		const writtenPaths: string[] = [];
		const removedPaths: string[] = [];
		const guestWithCleanup = {
			async writeFile(path: string, _data: string) {
				writtenPaths.push(path);
			},
			async spawnNode(_file: string) {
				return { exitCode: 0, stdout: "ok\n", stderr: "" };
			},
			async removeFile(path: string) {
				removedPaths.push(path);
			},
		};

		await runVivariTerminalCommand('node -e "console.log(1)"', {
			fs,
			guest: guestWithCleanup,
		});
		await runVivariTerminalCommand('node -e "console.log(2)"', {
			fs,
			guest: guestWithCleanup,
		});

		// Reuses fixed /tmp/vivari-term-eval.js path and cleans it up in finally
		expect(writtenPaths).toEqual([
			"/tmp/vivari-term-eval.js",
			"/tmp/vivari-term-eval.js",
		]);
		expect(removedPaths).toEqual([
			"/tmp/vivari-term-eval.js",
			"/tmp/vivari-term-eval.js",
		]);
		resetVivariSessionMonitorForTests();
	});

	it("supports doctor health check without mutating files and doctor --fix restoring core ADK entries while preserving projects/", async () => {
		const { runVivariTerminalCommand } = await import("../vivari-codex-engine");
		const fs = createMemoryWebFs();
		await fs.writeBytes("naia-adk/projects/keep.txt", "user-data");

		const helpRes = await runVivariTerminalCommand("help", { fs });
		expect(helpRes.output).toContain("doctor");

		const checkRes = await runVivariTerminalCommand("doctor", { fs });
		expect(checkRes.isError).toBeFalsy();
		expect(checkRes.output).toContain("[MISSING] AGENTS.md");
		expect(checkRes.output).toContain("[MISSING] adk.json");
		expect(checkRes.output).toContain("[OK] projects/");
		expect(await fs.exists("naia-adk/AGENTS.md")).toBe(false);

		const fixRes = await runVivariTerminalCommand("doctor --fix", {
			fs,
			provisionAdk: async ({ fs: targetFs }) => {
				await targetFs.writeBytes("naia-adk/AGENTS.md", "# AGENTS");
				await targetFs.writeBytes("naia-adk/adk.json", "{}");
				return { ok: true, written: ["AGENTS.md", "adk.json"] };
			},
		});
		expect(fixRes.isError).toBeFalsy();
		expect(fixRes.output).toContain("[OK] AGENTS.md");
		expect(fixRes.output).toContain("[OK] adk.json");
		expect(fixRes.output).toContain("[OK] projects/");
		expect(await fs.readText("naia-adk/projects/keep.txt")).toBe("user-data");
	});

	it("persists completed vivari-codex turn user and assistant messages to conversations/ JSONL", async () => {
		const fs = createMemoryWebFs();
		const app = makeAppServer();
		const emitted: Record<string, unknown>[] = [];
		const engine = createVivariCodexEngine({
			origin: "test-double",
			createAppServer: () => app.server,
			getSession: () => ({ token: "tok-persist" }),
			emit: (_event, payload) => void emitted.push(JSON.parse(payload)),
			now: () => 5000,
			...({
				fs,
				resolveConversationsDir: () => "naia-adk/conversations/u-ceo",
			} as Record<string, unknown>),
		});

		engine.sendLine(
			JSON.stringify({
				type: "chat_request",
				requestId: "req-persist",
				sessionId: "sess-42",
				messages: [{ role: "user", content: "회의 메모 정리해줘" }],
			}),
		);
		await new Promise((r) => setTimeout(r, 20));
		app.emit({
			method: "item/agentMessage/delta",
			params: { threadId: "th1", turnId: "tu1", delta: "네, " },
		});
		app.emit({
			method: "item/agentMessage/delta",
			params: { threadId: "th1", turnId: "tu1", delta: "정리했습니다!" },
		});
		app.emit({
			method: "turn/completed",
			params: { threadId: "th1", turn: { id: "tu1", status: "completed" } },
		});
		await new Promise((r) => setTimeout(r, 25));

		expect(emitted.some((c) => c.type === "finish" && c.requestId === "req-persist")).toBe(true);
		const raw = await fs.readText("naia-adk/conversations/u-ceo/sess-42.jsonl");
		expect(raw).not.toBeNull();
		const lines = (raw ?? "").trim().split("\n").map((l) => JSON.parse(l));
		expect(lines).toEqual([
			{ role: "user", content: "회의 메모 정리해줘", timestamp: 5000 },
			{ role: "assistant", content: "네, 정리했습니다!", timestamp: 5000 },
		]);
		engine.dispose();
	});

	it("logs a warning when buildBaseInstructions throws and falls back to previous instructions", async () => {
		const { vi } = await import("vitest");
		const { Logger } = await import("../../logger");
		const warnSpy = vi.spyOn(Logger, "warn").mockImplementation(() => {});
		const app = makeAppServer();
		const engine = createVivariCodexEngine({
			origin: "test-double",
			createAppServer: () => app.server,
			getSession: () => ({ token: "tok-warn" }),
			emit: () => {},
			buildBaseInstructions: () => {
				throw new Error("persona_broken");
			},
		});
		engine.sendLine(chatLine("req-warn", "안녕"));
		await new Promise((r) => setTimeout(r, 25));
		expect(warnSpy).toHaveBeenCalled();
		warnSpy.mockRestore();
		engine.dispose();
	});

	it("resets assistantReply on error(willRetry: true) and prevents duplicate concatenation in stream and OPFS", async () => {
		const app = makeAppServer();
		const emitted: Record<string, unknown>[] = [];
		const fs = createMemoryWebFs();
		const engine = createVivariCodexEngine({
			origin: "test-double",
			createAppServer: () => app.server,
			getSession: () => ({ token: "tok-retry" }),
			emit: (_event, payload) => void emitted.push(JSON.parse(payload)),
			now: () => 6000,
			fs,
			resolveConversationsDir: () => "naia-adk/conversations/u-retry",
		});

		engine.sendLine(
			JSON.stringify({
				type: "chat_request",
				requestId: "req-retry-1",
				sessionId: "sess-retry",
				messages: [{ role: "user", content: "인사해줘" }],
			}),
		);
		await new Promise((r) => setTimeout(r, 20));

		// First attempt emits partial text, then transient error with willRetry: true
		app.emit({
			method: "item/agentMessage/delta",
			params: { threadId: "th1", turnId: "tu1", itemId: "msg-1", delta: "안녕하세요, 대표님. " },
		});
		app.emit({
			method: "error",
			params: { willRetry: true, error: { message: "transient stream reset" } },
		});

		// Second attempt emits full clean reply
		app.emit({
			method: "item/agentMessage/delta",
			params: { threadId: "th1", turnId: "tu1", itemId: "msg-2", delta: "안녕하세요, 대표님. 무엇을 도와드릴까요?" },
		});
		app.emit({
			method: "turn/completed",
			params: { threadId: "th1", turn: { id: "tu1", status: "completed" } },
		});
		await new Promise((r) => setTimeout(r, 25));

		const textChunks = emitted.filter((c) => c.type === "text");
		expect(textChunks).toHaveLength(2);
		expect(textChunks[1]).toMatchObject({
			type: "text",
			requestId: "req-retry-1",
			text: "안녕하세요, 대표님. 무엇을 도와드릴까요?",
			reset: true,
		});
		expect(emitted.some((c) => c.type === "finish" && c.requestId === "req-retry-1")).toBe(true);

		const raw = await fs.readText("naia-adk/conversations/u-retry/sess-retry.jsonl");
		expect(raw).not.toBeNull();
		const lines = (raw ?? "").trim().split("\n").map((l) => JSON.parse(l));
		expect(lines).toEqual([
			{ role: "user", content: "인사해줘", timestamp: 6000 },
			{ role: "assistant", content: "안녕하세요, 대표님. 무엇을 도와드릴까요?", timestamp: 6000 },
		]);
		engine.dispose();
	});

	it("separates distinct itemId deltas with newlines and drops exact duplicate itemId re-emissions", async () => {
		const app = makeAppServer();
		const emitted: Record<string, unknown>[] = [];
		const fs = createMemoryWebFs();
		const engine = createVivariCodexEngine({
			origin: "test-double",
			createAppServer: () => app.server,
			getSession: () => ({ token: "tok-items" }),
			emit: (_event, payload) => void emitted.push(JSON.parse(payload)),
			now: () => 7000,
			fs,
			resolveConversationsDir: () => "naia-adk/conversations/u-items",
		});

		engine.sendLine(
			JSON.stringify({
				type: "chat_request",
				requestId: "req-items-1",
				sessionId: "sess-items",
				messages: [{ role: "user", content: "두 가지 알려줘" }],
			}),
		);
		await new Promise((r) => setTimeout(r, 20));

		app.emit({
			method: "item/agentMessage/delta",
			params: { threadId: "th1", turnId: "tu1", itemId: "item-a", delta: "첫 번째 문장입니다." },
		});
		// Exact duplicate emitted under a different itemId must be dropped
		app.emit({
			method: "item/agentMessage/delta",
			params: { threadId: "th1", turnId: "tu1", itemId: "item-dup", delta: "첫 번째 문장입니다." },
		});
		// Distinct second itemId must not glue without whitespace
		app.emit({
			method: "item/agentMessage/delta",
			params: { threadId: "th1", turnId: "tu1", itemId: "item-b", delta: "두 번째 문장입니다." },
		});
		app.emit({
			method: "turn/completed",
			params: { threadId: "th1", turn: { id: "tu1", status: "completed" } },
		});
		await new Promise((r) => setTimeout(r, 25));

		const raw = await fs.readText("naia-adk/conversations/u-items/sess-items.jsonl");
		const lines = (raw ?? "").trim().split("\n").map((l) => JSON.parse(l));
		expect(lines[1]?.content).toBe("첫 번째 문장입니다.\n\n두 번째 문장입니다.");
		engine.dispose();
	});

	it("emits finish on turn/completed even if appendConversationMessages hangs or rejects", async () => {
		const app = makeAppServer();
		const emitted: Record<string, unknown>[] = [];
		const engine = createVivariCodexEngine({
			origin: "test-double",
			createAppServer: () => app.server,
			getSession: () => ({ token: "tok-hang" }),
			emit: (_event, payload) => void emitted.push(JSON.parse(payload)),
			now: () => 8000,
			appendConversationMessages: () => new Promise(() => {}),
		});

		engine.sendLine(chatLine("req-hang-1", "확인"));
		await new Promise((r) => setTimeout(r, 20));

		app.emit({
			method: "item/agentMessage/delta",
			params: { threadId: "th1", turnId: "tu1", delta: "완료" },
		});
		app.emit({
			method: "turn/completed",
			params: { threadId: "th1", turn: { id: "tu1", status: "completed" } },
		});

		expect(emitted.some((c) => c.type === "finish" && c.requestId === "req-hang-1")).toBe(true);
		engine.dispose();
	});

	it("dispatches naia-web-credit-refresh on cloud turn/completed regardless of TTS", async () => {
		const app = makeAppServer();
		const emitted: Record<string, unknown>[] = [];
		const dispatched: string[] = [];
		const origWindow = (globalThis as { window?: unknown }).window;
		(globalThis as { window?: unknown }).window = {
			dispatchEvent: (ev: { type?: string }) => {
				if (ev?.type) dispatched.push(ev.type);
				return true;
			},
		};
		try {
			const engine = createVivariCodexEngine({
				origin: "test-double",
				createAppServer: () => app.server,
				getSession: () => ({ token: "tok-credit" }),
				emit: (_event, payload) => void emitted.push(JSON.parse(payload)),
				now: () => 9000,
			});

			engine.sendLine(chatLine("req-credit-1", "안녕"));
			await new Promise((r) => setTimeout(r, 20));

			app.emit({
				method: "item/agentMessage/delta",
				params: { threadId: "th1", turnId: "tu1", delta: "반가워요" },
			});
			app.emit({
				method: "turn/completed",
				params: { threadId: "th1", turn: { id: "tu1", status: "completed" } },
			});

			expect(dispatched).toContain("naia-web-credit-refresh");
			engine.dispose();
		} finally {
			if (origWindow === undefined) {
				delete (globalThis as { window?: unknown }).window;
			} else {
				(globalThis as { window?: unknown }).window = origWindow;
			}
		}
	});
});

describe("conversation-scoped thread reset (new conversation)", () => {
	function makeSequentialAppServer() {
		const requests: { method: string; params?: Record<string, unknown> }[] = [];
		let handler: ((event: Event) => void) | null = null;
		let threadSeq = 0;
		let turnSeq = 0;
		const server: CodexAppServerLike = {
			async request(req) {
				requests.push(req);
				if (req.method === "thread/start") {
					return { thread: { id: `th-${++threadSeq}` } };
				}
				if (req.method === "turn/start") {
					return { turn: { id: `tu-${++turnSeq}` } };
				}
				return {};
			},
			setEventHandler(fn) {
				handler = fn as (event: Event) => void;
			},
			setSessionOptions() {},
			set_code_executor() {},
			free() {},
		};
		return {
			server,
			requests,
			emit: (event: Event) => handler?.(event),
		};
	}

	it("reuses existing threadId across turns within the same conversationId", async () => {
		resetVivariSessionMonitorForTests();
		const app = makeSequentialAppServer();
		const currentConversationId = "conv-1";
		const engine = createVivariCodexEngine({
			origin: "test-double",
			createAppServer: () => app.server,
			getSession: () => ({ token: "tok-conv" }),
			getConversationId: () => currentConversationId,
			emit: () => {},
		});

		engine.sendLine(chatLine("r-same-1", "first turn"));
		await flush();
		app.emit({
			method: "turn/completed",
			params: { threadId: "th-1", turn: { id: "tu-1", status: "completed" } },
		});

		engine.sendLine(chatLine("r-same-2", "second turn"));
		await flush();
		app.emit({
			method: "turn/completed",
			params: { threadId: "th-1", turn: { id: "tu-2", status: "completed" } },
		});

		const threadStarts = app.requests.filter((r) => r.method === "thread/start");
		const turnStarts = app.requests.filter((r) => r.method === "turn/start");
		expect(threadStarts).toHaveLength(1);
		expect(turnStarts).toHaveLength(2);
		expect(turnStarts[0]?.params?.threadId).toBe("th-1");
		expect(turnStarts[1]?.params?.threadId).toBe("th-1");
		expect(getVivariSessionSnapshot().turnCount).toBe(2);
		engine.dispose();
	});

	it("starts a fresh threadId and resets monitor turnCount when conversationId changes and when switching back", async () => {
		resetVivariSessionMonitorForTests();
		const app = makeSequentialAppServer();
		let currentConversationId = "conv-1";
		const engine = createVivariCodexEngine({
			origin: "test-double",
			createAppServer: () => app.server,
			getSession: () => ({ token: "tok-conv" }),
			getConversationId: () => currentConversationId,
			emit: () => {},
		});

		// Turn 1 in conv-1
		engine.sendLine(chatLine("r-c1-1", "conv 1 turn 1"));
		await flush();
		app.emit({
			method: "turn/completed",
			params: { threadId: "th-1", turn: { id: "tu-1", status: "completed" } },
		});
		expect(getVivariSessionSnapshot().turnCount).toBe(1);

		// Simulate clicking '+' (새 대화) -> new localSessionId
		currentConversationId = "conv-2";
		engine.sendLine(chatLine("r-c2-1", "conv 2 turn 1"));
		await flush();
		app.emit({
			method: "turn/completed",
			params: { threadId: "th-2", turn: { id: "tu-2", status: "completed" } },
		});
		expect(getVivariSessionSnapshot().turnCount).toBe(1);

		// Switch back to conv-1 -> must also start a fresh thread
		currentConversationId = "conv-1";
		engine.sendLine(chatLine("r-c1-2", "back to conv 1"));
		await flush();
		app.emit({
			method: "turn/completed",
			params: { threadId: "th-3", turn: { id: "tu-3", status: "completed" } },
		});
		expect(getVivariSessionSnapshot().turnCount).toBe(1);

		const threadStarts = app.requests.filter((r) => r.method === "thread/start");
		const turnStarts = app.requests.filter((r) => r.method === "turn/start");
		expect(threadStarts).toHaveLength(3);
		expect(turnStarts.map((r) => r.params?.threadId)).toEqual([
			"th-1",
			"th-2",
			"th-3",
		]);
		engine.dispose();
	});

	it("resets thread on explicit clear_session and naia-web-new-conversation without corrupting an active turn", async () => {
		resetVivariSessionMonitorForTests();
		const app = makeSequentialAppServer();
		const listeners = new Map<string, Set<() => void>>();
		const target = {
			addEventListener(type: string, fn: () => void) {
				let set = listeners.get(type);
				if (!set) {
					set = new Set();
					listeners.set(type, set);
				}
				set.add(fn);
			},
			removeEventListener(type: string, fn: () => void) {
				listeners.get(type)?.delete(fn);
			},
		};
		const engine = createVivariCodexEngine({
			origin: "test-double",
			createAppServer: () => app.server,
			getSession: () => ({ token: "tok-clear" }),
			emit: () => {},
		});
		const unbind = bindVivariCodexAuthLifecycle(engine, target);

		// Turn 1
		engine.sendLine(chatLine("r-ev-1", "turn 1"));
		await flush();
		// Fire naia-web-new-conversation WHILE turn 1 is still active: must not cancel/corrupt active turn
		for (const fn of listeners.get("naia-web-new-conversation") ?? []) fn();
		expect(engine.activeRequestIds()).toEqual(["r-ev-1"]);
		app.emit({
			method: "turn/completed",
			params: { threadId: "th-1", turn: { id: "tu-1", status: "completed" } },
		});

		// Turn 2 must start a fresh thread because reset was queued during turn 1
		engine.sendLine(chatLine("r-ev-2", "turn 2"));
		await flush();
		app.emit({
			method: "turn/completed",
			params: { threadId: "th-2", turn: { id: "tu-2", status: "completed" } },
		});

		// Idle clear_session command resets thread immediately
		engine.sendLine(JSON.stringify({ type: "clear_session" }));
		expect(getVivariSessionSnapshot().turnCount).toBe(0);

		// Turn 3 must start a 3rd fresh thread
		engine.sendLine(chatLine("r-ev-3", "turn 3"));
		await flush();
		app.emit({
			method: "turn/completed",
			params: { threadId: "th-3", turn: { id: "tu-3", status: "completed" } },
		});

		const threadStarts = app.requests.filter((r) => r.method === "thread/start");
		const turnStarts = app.requests.filter((r) => r.method === "turn/start");
		expect(threadStarts).toHaveLength(3);
		expect(turnStarts.map((r) => r.params?.threadId)).toEqual([
			"th-1",
			"th-2",
			"th-3",
		]);
		unbind();
		engine.dispose();
	});

	it("installVivariCodexEngine wires getConversationId to useChatStore.getState().localSessionId", async () => {
		resetVivariSessionMonitorForTests();
		const app = makeSequentialAppServer();
		localStorage.setItem(WEB_REMOTE_KEY_STORAGE_KEY, "tok-wiring-conv");
		const installed = installVivariCodexEngine({
			createWasmAppServer: () => app.server,
			loadGuest: async () => ({
				writeFile: async () => {},
				spawnNode: async () => ({ exitCode: 0, stdout: "", stderr: "" }),
			}),
		});
		try {
			useChatStore.getState().newConversation(null);
			installed.engine.sendLine(chatLine("r-wire-1", "first conversation"));
			await vi.waitFor(() => {
				expect(
					app.requests.filter((r) => r.method === "turn/start"),
				).toHaveLength(1);
			});
			app.emit({
				method: "turn/completed",
				params: { threadId: "th-1", turn: { id: "tu-1", status: "completed" } },
			});

			// Click '+' (새 대화) -> useChatStore.newConversation() generates a new localSessionId
			useChatStore.getState().newConversation(null);
			installed.engine.sendLine(chatLine("r-wire-2", "second conversation"));
			await vi.waitFor(() => {
				expect(
					app.requests.filter((r) => r.method === "turn/start"),
				).toHaveLength(2);
			});
			app.emit({
				method: "turn/completed",
				params: { threadId: "th-2", turn: { id: "tu-2", status: "completed" } },
			});

			const threadStarts = app.requests.filter((r) => r.method === "thread/start");
			const turnStarts = app.requests.filter((r) => r.method === "turn/start");
			expect(threadStarts).toHaveLength(2);
			expect(turnStarts.map((r) => r.params?.threadId)).toEqual([
				"th-1",
				"th-2",
			]);
		} finally {
			installed.dispose();
			localStorage.removeItem(WEB_REMOTE_KEY_STORAGE_KEY);
		}
	});
});
