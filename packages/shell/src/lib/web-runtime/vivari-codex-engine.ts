import type { AgentBridge } from "./agent-bridge";
import { VIVARI_GATEWAY_REQUEST_ID } from "./vivari-codex-responses";
import {
	VIVARI_WORKSPACE_WRITE_TOOL,
	type VivariWorkspaceWriteApproval,
} from "./vivari-workspace-rpc";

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
	revokeSession?(): void;
	setWorkspaceWriteApproval?(authorize: VivariWorkspaceWriteApproval): void;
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
	/**
	 * Public account id (`naiaUserId`). Change detection only: the engine
	 * never emits, logs, or stores it, and turn records never carry it.
	 */
	accountId?: string | null;
}

export type VivariCodexTurnOutcome =
	| "completed"
	| "failed"
	| "interrupted"
	| "busy-rejected"
	| "login-required"
	| "session-expired"
	| "logged-out"
	| "session-changed"
	| "empty-input"
	| "start-failed";

/**
 * Public-only turn attribution for usage comparison. Carries the request id,
 * the engine/origin labels, the outcome, and whether the document code path
 * ran — never the session token, the account id, or message text.
 */
export interface VivariCodexTurnRecord {
	requestId: string;
	engine: "vivari-codex";
	origin: VivariCodexOrigin;
	outcome: VivariCodexTurnOutcome;
	usedCodeExecutor: boolean;
	gatewayRequestIds?: readonly string[];
	startedAt: number;
	endedAt: number;
}

export interface VivariCodexEngine extends AgentBridge {
	handleAuthChanged(): void;
	activeRequestIds(): string[];
	dispose(): void;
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
	/** Receives one public-only record per request, exactly once. */
	onTurnRecord?: (record: VivariCodexTurnRecord) => void;
}

export const VIVARI_DEVELOPER_INSTRUCTIONS =
	"You run inside a sandboxed browser workspace. The only shared folders are /workspace/docs (documents) and /workspace/vibe (small web apps). Read and write files only under those two folders. Run code only through the provided code tool.";

interface ActiveTurn {
	requestId: string;
	threadId: string | null;
	turnId: string | null;
	cancelled: boolean;
	startedAt: number;
	usedCodeExecutor: boolean;
	gatewayRequestIds: Set<string>;
	workspace: AbortController;
	pendingWrite?: {
		toolCallId: string;
		resolve: (approval: boolean | AbortSignal) => void;
	};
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
	let sessionAccountId: string | null = null;
	let threadId: string | null = null;
	let expiryTimer: unknown = null;
	let active: ActiveTurn | null = null;
	let disposed = false;
	let expiredToken: string | null = null;

	function accountOf(session: VivariLoginSession): string | null {
		return typeof session.accountId === "string" && session.accountId
			? session.accountId
			: null;
	}
	let nextWriteId = 0;

	function emitChunk(chunk: Record<string, unknown>): void {
		deps.emit("agent_response", JSON.stringify(chunk));
	}

	function emitError(requestId: string, code: string, message: string): void {
		emitChunk({ type: "error", requestId, code, message });
	}

	function publishRecord(turn: ActiveTurn, outcome: VivariCodexTurnOutcome): void {
		deps.onTurnRecord?.({
			requestId: turn.requestId,
			engine: "vivari-codex",
			origin: deps.origin,
			outcome,
			usedCodeExecutor: turn.usedCodeExecutor,
			...(turn.gatewayRequestIds.size > 0
				? { gatewayRequestIds: [...turn.gatewayRequestIds] }
				: {}),
			startedAt: turn.startedAt,
			endedAt: now(),
		});
	}

	function recordDirect(
		requestId: string,
		outcome: VivariCodexTurnOutcome,
	): void {
		const stamp = now();
		deps.onTurnRecord?.({
			requestId,
			engine: "vivari-codex",
			origin: deps.origin,
			outcome,
			usedCodeExecutor: false,
			startedAt: stamp,
			endedAt: stamp,
		});
	}

	/**
	 * Settles the running turn with exactly one public record. Returns the
	 * settled turn so callers can still emit its final chunk.
	 */
	function settleActive(outcome: VivariCodexTurnOutcome): ActiveTurn | null {
		const turn = active;
		if (!turn) return null;
		active = null;
		turn.workspace.abort();
		turn.pendingWrite?.resolve(false);
		publishRecord(turn, outcome);
		return turn;
	}

	function workspaceWriteApproval(
		owner: CodexAppServerLike,
	): VivariWorkspaceWriteApproval {
		return async (change, payload) => {
			const turn = active;
			if (owner !== server || !turn?.threadId || turn.pendingWrite)
				return false;
			return new Promise((resolve, reject) => {
				const toolCallId = `vivari-write-${++nextWriteId}`;
				turn.pendingWrite = { toolCallId, resolve };
				try {
					emitChunk({
						type: "approval_request",
						requestId: turn.requestId,
						toolCallId,
						toolName: VIVARI_WORKSPACE_WRITE_TOOL,
						args: { path: change.path, ...payload },
						tier: 2,
						description: change.path,
					});
				} catch (error) {
					turn.pendingWrite = undefined;
					reject(error);
				}
			});
		};
	}

	function respondToWorkspaceWrite(
		requestId: string,
		toolCallId: unknown,
		decision: unknown,
	): void {
		reconcileSession(deps.getSession());
		const turn = active;
		const pending = turn?.pendingWrite;
		if (
			!turn ||
			!pending ||
			turn.requestId !== requestId ||
			pending.toolCallId !== toolCallId ||
			(decision !== "approve" && decision !== "reject")
		)
			return;
		turn.pendingWrite = undefined;
		pending.resolve(decision === "approve" ? turn.workspace.signal : false);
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

	const TEARDOWN_OUTCOMES: Record<string, VivariCodexTurnOutcome> = {
		vivari_codex_session_expired: "session-expired",
		vivari_codex_logged_out: "logged-out",
		vivari_codex_session_changed: "session-changed",
		vivari_codex_interrupted: "interrupted",
	};

	function teardown(code: string, message: string): void {
		const target = server;
		const turn = settleActive(TEARDOWN_OUTCOMES[code] ?? "failed");
		if (expiryTimer !== null) clearTimer(expiryTimer);
		expiryTimer = null;
		server = null;
		serverToken = null;
		sessionAccountId = null;
		threadId = null;
		target?.revokeSession?.();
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
		if (target.revokeSession) {
			dispose();
			return;
		}
		void interrupt(target, turn?.threadId ?? null, turn?.turnId ?? null).then(
			dispose,
		);
	}

	function handleEvent(owner: CodexAppServerLike, event: CodexEvent): void {
		if (owner === server && event.method === "guest/exited") {
			teardown("vivari_codex_guest_exited", "Vivari Codex guest exited");
			return;
		}
		const turn = active;
		if (owner !== server || !turn || turn.cancelled) return;
		const params = event.params ?? {};
		if (turn.threadId && params.threadId && params.threadId !== turn.threadId) {
			return;
		}
		if (event.method === "guest/gatewayUnauthorized") {
			expiredToken = serverToken;
			teardown("vivari_codex_session_expired", "Login session expired; Codex engine stopped");
			return;
		}
		if (event.method === "guest/gatewayRequest") {
			const { requestId } = params;
			if (typeof requestId === "string" && VIVARI_GATEWAY_REQUEST_ID.test(requestId)) {
				turn.gatewayRequestIds.add(requestId);
			}
			return;
		}
		if (event.method === "guest/workspaceUsed") {
			turn.usedCodeExecutor = true;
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
			const outcome: VivariCodexTurnOutcome =
				result?.status === "failed"
					? "failed"
					: result?.status === "interrupted"
						? "interrupted"
						: "completed";
			const settled = settleActive(outcome);
			if (!settled) return;
			if (outcome === "failed") {
				emitError(
					settled.requestId,
					"vivari_codex_turn_failed",
					`Codex turn failed: ${result?.error?.message ?? "unknown"}`,
				);
			} else if (outcome === "interrupted") {
				emitError(
					settled.requestId,
					"vivari_codex_interrupted",
					"Codex turn interrupted",
				);
			} else {
				emitChunk({
					type: "finish",
					requestId: settled.requestId,
					engine: "vivari-codex",
					origin: deps.origin,
				});
			}
			return;
		}
		if (event.method === "error") {
			if (params.willRetry === true) return;
			const error = params.error as { message?: string } | undefined;
			const settled = settleActive("failed");
			if (!settled) return;
			emitError(
				settled.requestId,
				"vivari_codex_server_error",
				`Codex app-server error: ${error?.message ?? "unknown"}`,
			);
		}
	}

	function ensureServer(session: VivariLoginSession): CodexAppServerLike {
		if (
			server &&
			serverToken === session.token &&
			sessionAccountId === accountOf(session)
		)
			return server;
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
		sessionAccountId = accountOf(session);
		created.setEventHandler((event) => handleEvent(created, event));
		created.setWorkspaceWriteApproval?.(workspaceWriteApproval(created));
		created.setSessionOptions({
			cwd: "/workspace",
			instructions: { developer: VIVARI_DEVELOPER_INSTRUCTIONS },
		});
		if (deps.codeExecutor) {
			const codeExecutor = deps.codeExecutor;
			created.set_code_executor(async (requestJson) => {
				if (created === server && active) active.usedCodeExecutor = true;
				return codeExecutor(requestJson);
			});
		}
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
		model?: string,
	): Promise<void> {
		try {
			if (!threadId) {
				const started = await target.request({
					method: "thread/start",
					params: model ? { model } : {},
				});
				if (target !== server || active !== turn) return;
				threadId = idFrom(started, "thread");
				if (!threadId) throw new Error("thread/start returned no thread id");
			}
			turn.threadId = threadId;
			const result = await target.request({
				method: "turn/start",
				params: { threadId, input: [{ type: "text", text }], ...(model ? { model } : {}) },
			});
			const turnId = idFrom(result, "turn");
			if (target !== server) return;
			if (!turnId) throw new Error("turn/start returned no turn id");
			turn.turnId = turnId;
			if (turn.cancelled) await interrupt(target, turn.threadId, turnId);
		} catch (error) {
			if (target !== server || active !== turn) return;
			const settled = settleActive("start-failed");
			if (!settled) return;
			emitError(
				settled.requestId,
				"vivari_codex_start_failed",
				error instanceof Error ? error.message : String(error),
			);
		}
	}

	function startChat(requestId: string, messages: unknown, model?: string): void {
		const session = deps.getSession();
		reconcileSession(session);
		if (active) {
			recordDirect(requestId, "busy-rejected");
			emitError(requestId, "vivari_codex_busy", "A Codex turn is running");
			return;
		}
		if (!session) {
			recordDirect(requestId, "login-required");
			emitError(
				requestId,
				"vivari_codex_login_required",
				"Login is required for the Vivari Codex engine",
			);
			return;
		}
		if (
			session.token === expiredToken ||
			(typeof session.expiresAt === "number" && session.expiresAt <= now())
		) {
			recordDirect(requestId, "session-expired");
			emitError(
				requestId,
				"vivari_codex_session_expired",
				"Login session expired",
			);
			return;
		}
		const text = lastUserText(messages);
		if (!text) {
			recordDirect(requestId, "empty-input");
			emitError(requestId, "vivari_codex_empty_input", "No user message");
			return;
		}
		let target: CodexAppServerLike;
		try {
			target = ensureServer(session);
		} catch (error) {
			recordDirect(requestId, "start-failed");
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
			startedAt: now(),
			usedCodeExecutor: false,
			gatewayRequestIds: new Set(),
			workspace: new AbortController(),
		};
		active = turn;
		void runTurn(turn, target, text, model);
	}

	function cancel(requestId: string): void {
		const turn = active;
		if (!turn || turn.requestId !== requestId) return;
		if (server?.revokeSession) {
			teardown("vivari_codex_interrupted", "Codex turn interrupted");
			return;
		}
		turn.cancelled = true;
		settleActive("interrupted");
		if (server) void interrupt(server, turn.threadId, turn.turnId);
	}

	function reconcileSession(session: VivariLoginSession | null): void {
		if (expiredToken !== null && session?.token !== expiredToken) expiredToken = null;
		if (!server) return;
		if (!session) {
			teardown("vivari_codex_logged_out", "Logged out; Codex engine stopped");
		} else if (session.token !== serverToken || accountOf(session) !== sessionAccountId) {
			teardown("vivari_codex_session_changed", "Login session changed; Codex engine stopped");
		} else if (typeof session.expiresAt === "number" && session.expiresAt <= now()) {
			teardown("vivari_codex_session_expired", "Login session expired; Codex engine stopped");
		}
	}

	return {
		sendLine(line: string): void {
			if (disposed) return;
			let parsed: {
				type?: unknown;
				requestId?: unknown;
				messages?: unknown;
				provider?: { provider?: unknown; model?: unknown };
				toolCallId?: unknown;
				decision?: unknown;
			};
			try {
				parsed = JSON.parse(line);
			} catch {
				return;
			}
			const requestId =
				typeof parsed?.requestId === "string" ? parsed.requestId : "";
			if (parsed?.type === "chat_request") {
				const provider = parsed.provider;
				const model = provider?.provider === "nextain" && typeof provider.model === "string"
					? provider.model.trim()
					: undefined;
				startChat(requestId, parsed.messages, model);
			} else if (parsed?.type === "cancel_stream") {
				cancel(requestId);
			} else if (parsed?.type === "approval_response") {
				respondToWorkspaceWrite(requestId, parsed.toolCallId, parsed.decision);
			}
		},
		handleAuthChanged(): void {
			reconcileSession(deps.getSession());
		},
		activeRequestIds(): string[] {
			return active ? [active.requestId] : [];
		},
		dispose(): void {
			disposed = true;
			expiredToken = null;
			teardown("vivari_codex_interrupted", "Codex engine removed");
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
	target.addEventListener("storage", listener);
	return () => {
		target.removeEventListener("naia-web-auth-changed", listener);
		target.removeEventListener("storage", listener);
	};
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
