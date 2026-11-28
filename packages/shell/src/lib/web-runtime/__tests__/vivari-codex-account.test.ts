// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { CONFIG_STORAGE_KEY } from "../../config";
import {
	WEB_REMOTE_KEY_STORAGE_KEY,
	WEB_REMOTE_USER_ID_STORAGE_KEY,
} from "../web-auth";
import {
	type CodexAppServerLike,
	type VivariCodexTurnRecord,
	createVivariCodexEngine,
} from "../vivari-codex-engine";
import {
	clearVivariCodexTurnRecordsForTests,
	getWebLoginSession,
	installVivariCodexEngine,
	listVivariCodexTurnRecords,
} from "../vivari-codex-wiring";

type Event = { method: string; params: Record<string, unknown> };

function clearAuth(): void {
	localStorage.removeItem(WEB_REMOTE_KEY_STORAGE_KEY);
	localStorage.removeItem(WEB_REMOTE_USER_ID_STORAGE_KEY);
	localStorage.removeItem(CONFIG_STORAGE_KEY);
}

function makeAppServer() {
	const requests: { method: string; params?: Record<string, unknown> }[] = [];
	let handler: ((event: Event) => void) | null = null;
	let executor: ((json: string) => Promise<string>) | null = null;
	let sessionOptions: unknown = null;
	let disposed = false;
	const server: CodexAppServerLike = {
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
		get executor() {
			return executor;
		},
		get sessionOptions() {
			return sessionOptions;
		},
		get disposed() {
			return disposed;
		},
	};
}

function chatLine(requestId: string, text = "hello"): string {
	return JSON.stringify({
		type: "chat_request",
		requestId,
		messages: [{ role: "user", content: text }],
	});
}

async function flush(): Promise<void> {
	for (let i = 0; i < 8; i++) await Promise.resolve();
}

describe("shell-side account path for the guest codex turn", () => {
	it("binds the public account id to the login session", () => {
		clearAuth();
		try {
			localStorage.setItem(WEB_REMOTE_KEY_STORAGE_KEY, "login-key-1234567890");
			localStorage.setItem(WEB_REMOTE_USER_ID_STORAGE_KEY, "student-1");
			expect(getWebLoginSession()).toEqual({
				token: "login-key-1234567890",
				accountId: "student-1",
			});
		} finally {
			clearAuth();
		}
	});

	it("omits the account id when no user is stored", () => {
		clearAuth();
		try {
			localStorage.setItem(WEB_REMOTE_KEY_STORAGE_KEY, "login-key-1234567890");
			expect(getWebLoginSession()).toEqual({ token: "login-key-1234567890" });
		} finally {
			clearAuth();
		}
	});

	it("tears down the turn when the account switches even with the same token", async () => {
		const app = makeAppServer();
		const records: VivariCodexTurnRecord[] = [];
		let session: { token: string; accountId?: string } | null = {
			token: "tok-1",
			accountId: "u1",
		};
		const engine = createVivariCodexEngine({
			origin: "test-double",
			createAppServer: () => app.server,
			getSession: () => session,
			emit: () => {},
			onTurnRecord: (record) => void records.push(record),
		});
		engine.sendLine(chatLine("switch-1"));
		await flush();
		session = { token: "tok-1", accountId: "u2" };
		engine.handleAuthChanged();
		await flush();
		expect(app.disposed).toBe(true);
		expect(engine.activeRequestIds()).toEqual([]);
		expect(records).toContainEqual(
			expect.objectContaining({
				requestId: "switch-1",
				outcome: "session-changed",
			}),
		);
	});

	it("keeps the turn when the same account is re-announced", async () => {
		const app = makeAppServer();
		const records: VivariCodexTurnRecord[] = [];
		const session = { token: "tok-1", accountId: "u1" };
		const engine = createVivariCodexEngine({
			origin: "test-double",
			createAppServer: () => app.server,
			getSession: () => session,
			emit: () => {},
			onTurnRecord: (record) => void records.push(record),
		});
		engine.sendLine(chatLine("same-1"));
		await flush();
		engine.handleAuthChanged();
		await flush();
		expect(app.disposed).toBe(false);
		expect(engine.activeRequestIds()).toEqual(["same-1"]);
		expect(records).toEqual([]);
	});

	it("records a public-only turn record connected to the final response", async () => {
		clearAuth();
		clearVivariCodexTurnRecordsForTests();
		try {
			localStorage.setItem(WEB_REMOTE_KEY_STORAGE_KEY, "login-key-1234567890");
			localStorage.setItem(WEB_REMOTE_USER_ID_STORAGE_KEY, "student-1");
			const app = makeAppServer();
			const { engine, dispose } = installVivariCodexEngine(
				{
					createWasmAppServer: () => app.server,
					loadGuest: async () => ({
						async writeFile() {},
						async spawnNode() {
							return { exitCode: 0, stdout: "ok", stderr: "" };
						},
					}),
				},
				{
					addEventListener() {},
					removeEventListener() {},
				},
			);
			try {
				engine.sendLine(chatLine("turn-1", "write my doc"));
				await flush();
				app.emit({
					method: "turn/completed",
					params: { threadId: "th1", turn: { id: "tu1", status: "completed" } },
				});
				await flush();
				const records = listVivariCodexTurnRecords();
				const record = records.find((r) => r.requestId === "turn-1");
				expect(record).toMatchObject({
					requestId: "turn-1",
					engine: "vivari-codex",
					origin: "wasm",
					outcome: "completed",
					usedCodeExecutor: false,
				});
				expect(typeof record?.startedAt).toBe("number");
				expect(typeof record?.endedAt).toBe("number");
				expect(JSON.stringify(record)).not.toContain("login-key-1234567890");
				expect(JSON.stringify(record)).not.toContain("student-1");
			} finally {
				dispose();
			}
		} finally {
			clearAuth();
			clearVivariCodexTurnRecordsForTests();
		}
	});

	it("marks a document-tool turn and links it to the same request finish", async () => {
		const app = makeAppServer();
		const records: VivariCodexTurnRecord[] = [];
		const emitted: Record<string, unknown>[] = [];
		const engine = createVivariCodexEngine({
			origin: "test-double",
			createAppServer: () => app.server,
			getSession: () => ({ token: "tok-1", accountId: "u1" }),
			emit: (_event, payload) => void emitted.push(JSON.parse(payload)),
			onTurnRecord: (record) => void records.push(record),
			codeExecutor: async () => JSON.stringify({ output: "doc-ok" }),
		});
		engine.sendLine(chatLine("doc-1", "read my doc"));
		await flush();
		const run = app.executor;
		expect(run).toBeTypeOf("function");
		await run?.('{"source":"read doc","stored_values":{},"enabled_tools":[]}');
		app.emit({
			method: "turn/completed",
			params: { threadId: "th1", turn: { id: "tu1", status: "completed" } },
		});
		await flush();
		const finish = emitted.find((chunk) => chunk.type === "finish");
		expect(finish).toMatchObject({ requestId: "doc-1", engine: "vivari-codex" });
		expect(records).toContainEqual(
			expect.objectContaining({
				requestId: "doc-1",
				outcome: "completed",
				usedCodeExecutor: true,
			}),
		);
	});

	it("attributes a mid-turn logout to the running request", async () => {
		const app = makeAppServer();
		const records: VivariCodexTurnRecord[] = [];
		const emitted: Record<string, unknown>[] = [];
		let session: { token: string; accountId?: string } | null = {
			token: "tok-1",
			accountId: "u1",
		};
		const engine = createVivariCodexEngine({
			origin: "test-double",
			createAppServer: () => app.server,
			getSession: () => session,
			emit: (_event, payload) => void emitted.push(JSON.parse(payload)),
			onTurnRecord: (record) => void records.push(record),
		});
		engine.sendLine(chatLine("logout-1"));
		await flush();
		session = null;
		engine.handleAuthChanged();
		await flush();
		expect(emitted.at(-1)).toMatchObject({
			type: "error",
			requestId: "logout-1",
			code: "vivari_codex_logged_out",
		});
		expect(records).toContainEqual(
			expect.objectContaining({ requestId: "logout-1", outcome: "logged-out" }),
		);
	});

	it("attributes a session expiry to the running request", async () => {
		const app = makeAppServer();
		const records: VivariCodexTurnRecord[] = [];
		const timers: { fn: () => void; ms: number }[] = [];
		const engine = createVivariCodexEngine({
			origin: "test-double",
			createAppServer: () => app.server,
			getSession: () => ({ token: "tok-1", expiresAt: 5_000 }),
			emit: () => {},
			now: () => 1_000,
			setTimer: (fn, ms) => {
				const timer = { fn, ms };
				timers.push(timer);
				return timer;
			},
			clearTimer: () => {},
			onTurnRecord: (record) => void records.push(record),
		});
		engine.sendLine(chatLine("exp-1"));
		await flush();
		expect(timers).toHaveLength(1);
		timers[0]?.fn();
		await flush();
		expect(records).toContainEqual(
			expect.objectContaining({
				requestId: "exp-1",
				outcome: "session-expired",
			}),
		);
	});

	it("links only public gateway receipts and a guest document operation to the active request", async () => {
		const app = makeAppServer();
		const records: VivariCodexTurnRecord[] = [];
		const engine = createVivariCodexEngine({
			origin: "wasm",
			createAppServer: () => app.server,
			getSession: () => ({ token: "test-account-key" }),
			emit: () => {},
			onTurnRecord: (record) => records.push(record),
		});
		const gatewayId = "eae569fb-ca0f-471c-a819-3d115586c656";
		engine.sendLine(chatLine("actual-guest-doc"));
		await flush();
		for (const requestId of ["test-account-key", gatewayId, gatewayId]) {
			app.emit({ method: "guest/gatewayRequest", params: { requestId } });
		}
		app.emit({ method: "guest/workspaceUsed", params: {} });
		app.emit({
			method: "turn/completed",
			params: { threadId: "th1", turn: { id: "tu1", status: "completed" } },
		});
		expect(records).toEqual([
			expect.objectContaining({
				requestId: "actual-guest-doc",
				outcome: "completed",
				usedCodeExecutor: true,
				gatewayRequestIds: [gatewayId],
			}),
		]);
	});

	it("uses the selected Naia gateway model for the guest turn", async () => {
		const app = makeAppServer();
		const engine = createVivariCodexEngine({
			origin: "wasm",
			createAppServer: () => app.server,
			getSession: () => ({ token: "test-account-key" }),
			emit: () => {},
		});
		engine.sendLine(JSON.stringify({
			...JSON.parse(chatLine("gateway-model")),
			provider: { provider: "nextain", model: "some-codex-model" },
		}));
		await flush();
		expect(app.requests[0]?.params).toMatchObject({ model: "some-codex-model" });
		expect(app.requests[1]?.params).toMatchObject({ model: "some-codex-model" });
	});

	it("revokes the gateway session when Responses reports unauthorized", async () => {
		const app = makeAppServer();
		const records: VivariCodexTurnRecord[] = [];
		const emitted: Record<string, unknown>[] = [];
		const revoked: string[] = [];
		const server = { ...app.server, revokeSession: () => revoked.push("revoked") };
		const engine = createVivariCodexEngine({
			origin: "wasm",
			createAppServer: () => server,
			getSession: () => ({ token: "test-account-key" }),
			emit: (_event, payload) => emitted.push(JSON.parse(payload)),
			onTurnRecord: (record) => records.push(record),
		});
		engine.sendLine(chatLine("revoked-turn"));
		await flush();
		app.emit({ method: "guest/gatewayUnauthorized", params: { error: "test-account-key" } });
		await flush();
		expect(revoked).toEqual(["revoked"]);
		expect(app.disposed).toBe(true);
		expect(records).toEqual([
			expect.objectContaining({ requestId: "revoked-turn", outcome: "session-expired" }),
		]);
		expect(emitted).toEqual([
			expect.objectContaining({ requestId: "revoked-turn", code: "vivari_codex_session_expired" }),
		]);
		expect(JSON.stringify(emitted)).not.toContain("test-account-key");
		engine.sendLine(chatLine("still-expired"));
		await flush();
		expect(emitted.at(-1)).toMatchObject({
			requestId: "still-expired",
			code: "vivari_codex_session_expired",
		});
		expect(app.requests.filter((request) => request.method === "thread/start")).toHaveLength(1);
	});

	it("rechecks the session before starting a turn when another tab logged out", async () => {
		const app = makeAppServer();
		const records: VivariCodexTurnRecord[] = [];
		let token: string | null = "test-account-key";
		const engine = createVivariCodexEngine({
			origin: "wasm",
			createAppServer: () => app.server,
			getSession: () => (token ? { token } : null),
			emit: () => {},
			onTurnRecord: (record) => records.push(record),
		});
		engine.sendLine(chatLine("old-tab"));
		await flush();
		token = null;
		engine.sendLine(chatLine("after-logout"));
		await flush();
		expect(app.disposed).toBe(true);
		expect(records.map(({ requestId, outcome }) => [requestId, outcome])).toEqual([
			["old-tab", "logged-out"],
			["after-logout", "login-required"],
		]);
	});

	it("disposes a guest and its account relay when the installed engine is removed", async () => {
		clearAuth();
		localStorage.setItem(WEB_REMOTE_KEY_STORAGE_KEY, "test-account-key");
		const app = makeAppServer();
		const revoked: string[] = [];
		const { engine, dispose } = installVivariCodexEngine({
			createWasmAppServer: () => ({
				...app.server,
				revokeSession: () => revoked.push("revoked"),
			}),
			loadGuest: async () => ({
				async writeFile() {},
				async spawnNode() {
					return { exitCode: 0, stdout: "", stderr: "" };
				},
			}),
		});
		try {
			engine.sendLine(chatLine("closing-tab"));
			await flush();
			dispose();
			await flush();
			expect(revoked).toEqual(["revoked"]);
			expect(app.disposed).toBe(true);
		} finally {
			clearAuth();
		}
	});

	it("rejects a second concurrent turn with its own public record", async () => {
		const app = makeAppServer();
		const records: VivariCodexTurnRecord[] = [];
		const emitted: Record<string, unknown>[] = [];
		const engine = createVivariCodexEngine({
			origin: "test-double",
			createAppServer: () => app.server,
			getSession: () => ({ token: "tok-1" }),
			emit: (_event, payload) => void emitted.push(JSON.parse(payload)),
			onTurnRecord: (record) => void records.push(record),
		});
		engine.sendLine(chatLine("busy-1"));
		await flush();
		engine.sendLine(chatLine("busy-2"));
		await flush();
		expect(emitted.at(-1)).toMatchObject({
			type: "error",
			requestId: "busy-2",
			code: "vivari_codex_busy",
		});
		expect(records).toContainEqual(
			expect.objectContaining({
				requestId: "busy-2",
				outcome: "busy-rejected",
			}),
		);
	});

	it("never stores the session credential in the guest", async () => {
		const app = makeAppServer();
		const guestWrites: { path: string; data: string }[] = [];
		const spawned: string[] = [];
		const engine = createVivariCodexEngine({
			origin: "test-double",
			createAppServer: () => app.server,
			getSession: () => ({ token: "secret-login-key-1234567890" }),
			emit: () => {},
			codeExecutor: async (requestJson: string) => {
				const { createVivariGuestExecutor } = await import(
					"../vivari-codex-engine"
				);
				const run = createVivariGuestExecutor({
					guest: {
						async writeFile(path, data) {
							guestWrites.push({ path, data });
						},
						async spawnNode(file) {
							spawned.push(file);
							return { exitCode: 0, stdout: "ok", stderr: "" };
						},
					},
				});
				return run(requestJson);
			},
		});
		engine.sendLine(chatLine("guest-1", "run code"));
		await flush();
		await app.executor?.('{"source":"console.log(1)"}');
		expect(guestWrites).toHaveLength(1);
		expect(guestWrites[0]?.path.startsWith("/tmp/")).toBe(true);
		for (const write of guestWrites) {
			expect(write.data).not.toContain("secret-login-key-1234567890");
			expect(write.path).not.toContain("secret-login-key-1234567890");
		}
		for (const file of spawned) {
			expect(file).not.toContain("secret-login-key-1234567890");
		}
	});
});
