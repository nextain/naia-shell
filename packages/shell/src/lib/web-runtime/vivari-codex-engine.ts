import type { AgentBridge } from "./agent-bridge";

export type VivariCodexOrigin = "wasm" | "test-double";

export interface CodexEvent {
	method: string;
	params: Record<string, unknown>;
}

export interface CodexAppServerLike {
	request(req: {
		method: string;
		id?: number | string;
		params?: Record<string, unknown>;
	}): Promise<unknown>;
	setEventHandler(handler: (event: CodexEvent) => void): void;
	setSessionOptions(options: unknown): void;
	set_code_executor(executor: (requestJson: string) => Promise<string>): void;
	free(): void;
}

export interface VivariGuestLike {
	writeFile(path: string, data: string): Promise<void>;
	spawnNode(
		file: string,
	): Promise<{ exitCode: number; stdout: string; stderr: string }>;
}

export interface VivariLoginSession {
	token: string;
	expiresAt?: number;
}

export interface VivariCodexEngine extends AgentBridge {
	handleAuthChanged(): void;
	activeRequestIds(): string[];
}

export interface VivariCodexEngineDeps {
	origin: VivariCodexOrigin;
	createAppServer: (token: string) => CodexAppServerLike;
	getSession: () => VivariLoginSession | null;
	emit: (event: string, payload: string) => void;
	now?: () => number;
	setTimer?: (fn: () => void, ms: number) => unknown;
	clearTimer?: (handle: unknown) => void;
	codeExecutor?: (requestJson: string) => Promise<string>;
}

export const VIVARI_DEVELOPER_INSTRUCTIONS =
	"You run inside a sandboxed browser workspace. The only shared folders are /workspace/docs (documents) and /workspace/vibe (small web apps). Read and write files only under those two folders. Run code only through the provided code tool.";

interface ActiveTurn {
	requestId: string;
	threadId: string | null;
	turnId: string | null;
	cancelled: boolean;
}

function textOfContent(content: unknown): string {
	if (typeof content === "string") return content;
	if (Array.isArray(content)) {
		return content
			.map((part) =>
				part && typeof part === "object" && "text" in part
					? String((part as { text?: unknown }).text ?? "")
					: "",
			)
			.join("");
	}
	return "";
}

function lastUserText(messages: unknown): string {
	if (!Array.isArray(messages)) return "";
	for (let index = messages.length - 1; index >= 0; index--) {
		const message = messages[index] as { role?: unknown; content?: unknown };
		if (message?.role === "user") return textOfContent(message.content);
	}
	return "";
}

function idFrom(value: unknown, key: string): string | null {
	const inner = (value as Record<string, unknown> | null)?.[key] as
		| { id?: unknown }
		| undefined;
	return typeof inner?.id === "string" ? inner.id : null;
}

export function createVivariCodexEngine(
	deps: VivariCodexEngineDeps,
): VivariCodexEngine {
	const now = deps.now ?? (() => Date.now());
	const setTimer =
		deps.setTimer ?? ((fn: () => void, ms: number) => setTimeout(fn, ms));
	const clearTimer =
		deps.clearTimer ??
		((handle: unknown) =>
			clearTimeout(handle as ReturnType<typeof setTimeout>));

	let server: CodexAppServerLike | null = null;
	let serverToken: string | null = null;
	let threadId: string | null = null;
	let expiryTimer: unknown = null;
	let active: ActiveTurn | null = null;

	function emitChunk(chunk: Record<string, unknown>): void {
		deps.emit("agent_response", JSON.stringify(chunk));
	}

	function emitError(requestId: string, code: string, message: string): void {
		emitChunk({ type: "error", requestId, code, message });
	}

	function interrupt(
		target: CodexAppServerLike,
		thread: string | null,
		turn: string | null,
	): Promise<void> {
		if (!thread || !turn) return Promise.resolve();
		return target
			.request({
				method: "turn/interrupt",
				params: { threadId: thread, turnId: turn },
			})
			.then(
				() => undefined,
				() => undefined,
			);
	}

	function teardown(code: string, message: string): void {
		const target = server;
		const turn = active;
		if (expiryTimer !== null) clearTimer(expiryTimer);
		expiryTimer = null;
		server = null;
		serverToken = null;
		threadId = null;
		active = null;
		if (turn) {
			turn.cancelled = true;
			emitError(turn.requestId, code, message);
		}
		if (!target) return;
		const dispose = () => {
			try {
				target.free();
			} catch {
				// already freed
			}
		};
		void interrupt(target, turn?.threadId ?? null, turn?.turnId ?? null).then(
			dispose,
		);
	}

	function handleEvent(owner: CodexAppServerLike, event: CodexEvent): void {
		const turn = active;
		if (owner !== server || !turn || turn.cancelled) return;
		const params = event.params ?? {};
		if (turn.threadId && params.threadId && params.threadId !== turn.threadId) {
			return;
		}
		if (event.method === "item/agentMessage/delta") {
			if (turn.turnId && params.turnId && params.turnId !== turn.turnId) return;
			if (typeof params.delta === "string" && params.delta.length > 0) {
				emitChunk({
					type: "text",
					requestId: turn.requestId,
					text: params.delta,
				});
			}
			return;
		}
		if (event.method === "turn/completed") {
			const result = params.turn as
				| { id?: string; status?: string; error?: { message?: string } }
				| undefined;
			if (turn.turnId && result?.id && result.id !== turn.turnId) return;
			active = null;
			if (result?.status === "failed") {
				emitError(
					turn.requestId,
					"vivari_codex_turn_failed",
					`Codex turn failed: ${result.error?.message ?? "unknown"}`,
				);
			} else if (result?.status === "interrupted") {
				emitError(
					turn.requestId,
					"vivari_codex_interrupted",
					"Codex turn interrupted",
				);
			} else {
				emitChunk({
					type: "finish",
					requestId: turn.requestId,
					engine: "vivari-codex",
					origin: deps.origin,
				});
			}
			return;
		}
		if (event.method === "error") {
			if (params.willRetry === true) return;
			const error = params.error as { message?: string } | undefined;
			active = null;
			emitError(
				turn.requestId,
				"vivari_codex_server_error",
				`Codex app-server error: ${error?.message ?? "unknown"}`,
			);
		}
	}

	function ensureServer(session: VivariLoginSession): CodexAppServerLike {
		if (server && serverToken === session.token) return server;
		if (server) {
			const stale = server;
			server = null;
			threadId = null;
			if (expiryTimer !== null) clearTimer(expiryTimer);
			expiryTimer = null;
			try {
				stale.free();
			} catch {
				// already freed
			}
		}
		const created = deps.createAppServer(session.token);
		server = created;
		serverToken = session.token;
		created.setEventHandler((event) => handleEvent(created, event));
		created.setSessionOptions({
			cwd: "/workspace",
			instructions: { developer: VIVARI_DEVELOPER_INSTRUCTIONS },
		});
		if (deps.codeExecutor) created.set_code_executor(deps.codeExecutor);
		if (typeof session.expiresAt === "number") {
			expiryTimer = setTimer(
				() => {
					expiryTimer = null;
					teardown(
						"vivari_codex_session_expired",
						"Login session expired; Codex engine stopped",
					);
				},
				Math.max(0, session.expiresAt - now()),
			);
		}
		return created;
	}

	async function runTurn(
		turn: ActiveTurn,
		target: CodexAppServerLike,
		text: string,
	): Promise<void> {
		try {
			if (!threadId) {
				const started = await target.request({
					method: "thread/start",
					params: {},
				});
				if (target !== server || active !== turn) return;
				threadId = idFrom(started, "thread");
				if (!threadId) throw new Error("thread/start returned no thread id");
			}
			turn.threadId = threadId;
			const result = await target.request({
				method: "turn/start",
				params: { threadId, input: [{ type: "text", text }] },
			});
			const turnId = idFrom(result, "turn");
			if (target !== server) return;
			if (!turnId) throw new Error("turn/start returned no turn id");
			turn.turnId = turnId;
			if (turn.cancelled) await interrupt(target, turn.threadId, turnId);
		} catch (error) {
			if (target !== server || active !== turn) return;
			active = null;
			emitError(
				turn.requestId,
				"vivari_codex_start_failed",
				error instanceof Error ? error.message : String(error),
			);
		}
	}

	function startChat(requestId: string, messages: unknown): void {
		if (active) {
			emitError(requestId, "vivari_codex_busy", "A Codex turn is running");
			return;
		}
		const session = deps.getSession();
		if (!session) {
			emitError(
				requestId,
				"vivari_codex_login_required",
				"Login is required for the Vivari Codex engine",
			);
			return;
		}
		if (typeof session.expiresAt === "number" && session.expiresAt <= now()) {
			emitError(
				requestId,
				"vivari_codex_session_expired",
				"Login session expired",
			);
			return;
		}
		const text = lastUserText(messages);
		if (!text) {
			emitError(requestId, "vivari_codex_empty_input", "No user message");
			return;
		}
		let target: CodexAppServerLike;
		try {
			target = ensureServer(session);
		} catch (error) {
			emitError(
				requestId,
				"vivari_codex_start_failed",
				error instanceof Error ? error.message : String(error),
			);
			return;
		}
		const turn: ActiveTurn = {
			requestId,
			threadId: null,
			turnId: null,
			cancelled: false,
		};
		active = turn;
		void runTurn(turn, target, text);
	}

	function cancel(requestId: string): void {
		const turn = active;
		if (!turn || turn.requestId !== requestId) return;
		turn.cancelled = true;
		active = null;
		if (server) void interrupt(server, turn.threadId, turn.turnId);
	}

	return {
		sendLine(line: string): void {
			let parsed: { type?: unknown; requestId?: unknown; messages?: unknown };
			try {
				parsed = JSON.parse(line);
			} catch {
				return;
			}
			const requestId =
				typeof parsed?.requestId === "string" ? parsed.requestId : "";
			if (parsed?.type === "chat_request") {
				startChat(requestId, parsed.messages);
			} else if (parsed?.type === "cancel_stream") {
				cancel(requestId);
			}
		},
		handleAuthChanged(): void {
			if (!server) return;
			const session = deps.getSession();
			if (!session) {
				teardown(
					"vivari_codex_logged_out",
					"Logged out; Codex engine stopped",
				);
			} else if (session.token !== serverToken) {
				teardown(
					"vivari_codex_session_changed",
					"Login session changed; Codex engine stopped",
				);
			}
		},
		activeRequestIds(): string[] {
			return active ? [active.requestId] : [];
		},
	};
}

export function bindVivariCodexAuthLifecycle(
	engine: Pick<VivariCodexEngine, "handleAuthChanged">,
	target: {
		addEventListener(type: string, listener: () => void): void;
		removeEventListener(type: string, listener: () => void): void;
	},
): () => void {
	const listener = () => engine.handleAuthChanged();
	target.addEventListener("naia-web-auth-changed", listener);
	return () => target.removeEventListener("naia-web-auth-changed", listener);
}

let scratchCounter = 0;

export function createVivariGuestExecutor(deps: {
	guest: VivariGuestLike;
}): (requestJson: string) => Promise<string> {
	return async (requestJson) => {
		let request: {
			source?: unknown;
			stored_values?: unknown;
			enabled_tools?: unknown;
		};
		try {
			request = JSON.parse(requestJson);
		} catch {
			throw new Error("vivari_executor_invalid:not_json");
		}
		if (
			!request ||
			typeof request !== "object" ||
			typeof request.source !== "string" ||
			(request.stored_values !== undefined &&
				(typeof request.stored_values !== "object" ||
					request.stored_values === null)) ||
			(request.enabled_tools !== undefined &&
				!Array.isArray(request.enabled_tools))
		) {
			throw new Error("vivari_executor_invalid:shape");
		}
		scratchCounter += 1;
		const file = `/tmp/codex-run-${now36()}-${scratchCounter}.js`;
		await deps.guest.writeFile(file, request.source);
		const result = await deps.guest.spawnNode(file);
		if (result.exitCode !== 0) {
			return JSON.stringify({
				error_text: result.stderr || `exit ${result.exitCode}`,
			});
		}
		return JSON.stringify({
			output: result.stdout,
			stored_values: request.stored_values ?? {},
		});
	};
}

function now36(): string {
	return Date.now().toString(36);
}
