import crypto from "node:crypto";
import http, { type IncomingMessage, type ServerResponse } from "node:http";
import {
	type AdapterId,
	detectAdapters,
	ExecutionManager,
	type ExecutionManagerOptions,
} from "./adapters.js";
import { PairingStore } from "./pairing.js";
import {
	applyCorsPnaHeaders,
	rejectDisallowedRequestFields,
	validateHostHeader,
	validateModelName,
	validateOriginHeader,
	validateSshTarget,
	validateWorkspaceCwd,
} from "./security.js";

export const BRIDGE_VERSION = "0.1.0";

const VALID_ADAPTERS = new Set<AdapterId>([
	"agy",
	"claude",
	"codex",
	"local-openai",
	"ssh",
]);

const MAX_JSON_BODY_BYTES = 1 * 1024 * 1024; // 1MB

export interface BridgeServerOptions extends ExecutionManagerOptions {
	host?: string;
	port?: number;
	stateDir: string;
	extraAllowedOrigins?: string[];
	now?: () => number;
}

export interface BridgeServerHandle {
	server: http.Server;
	host: string;
	port: number;
	pairingStore: PairingStore;
	executionManager: ExecutionManager;
	pairingCode: string;
	close: () => Promise<void>;
}

function sendJson(res: ServerResponse, status: number, payload: unknown): void {
	if (res.headersSent) return;
	const body = JSON.stringify(payload);
	res.writeHead(status, {
		"Content-Type": "application/json; charset=utf-8",
		"Content-Length": Buffer.byteLength(body, "utf8"),
	});
	res.end(body);
}

function writeSseEvent(res: ServerResponse, event: string, data: unknown): void {
	if (res.writableEnded || res.destroyed) return;
	res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
}

function readJsonBody(req: IncomingMessage): Promise<Record<string, unknown>> {
	return new Promise((resolve, reject) => {
		const chunks: Buffer[] = [];
		let total = 0;
		req.on("data", (chunk: Buffer) => {
			total += chunk.length;
			if (total > MAX_JSON_BODY_BYTES) {
				reject(new Error("payload_too_large"));
				req.destroy();
				return;
			}
			chunks.push(chunk);
		});
		req.on("end", () => {
			const raw = Buffer.concat(chunks).toString("utf8").trim();
			if (!raw) {
				resolve({});
				return;
			}
			try {
				const parsed: unknown = JSON.parse(raw);
				if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
					resolve(parsed as Record<string, unknown>);
				} else {
					reject(new Error("invalid_json"));
				}
			} catch {
				reject(new Error("invalid_json"));
			}
		});
		req.on("error", reject);
	});
}

function extractBearerToken(req: IncomingMessage): string | null {
	const auth = req.headers.authorization;
	if (!auth || typeof auth !== "string") return null;
	const match = auth.match(/^Bearer\s+(.+)$/i);
	if (!match) return null;
	const token = match[1].trim();
	return token.length > 0 ? token : null;
}

export async function createBridgeServer(
	options: BridgeServerOptions,
): Promise<BridgeServerHandle> {
	const bindHost = options.host ?? "127.0.0.1";
	const requestedPort = options.port ?? 3940;
	const sshAllow = options.sshAllow ?? [];
	const workspaceAllow = options.workspaceAllow ?? [];
	const extraAllowedOrigins = options.extraAllowedOrigins ?? [];

	const pairingStore = await PairingStore.create({
		stateDir: options.stateDir,
		now: options.now,
	});
	const { code: pairingCode } = pairingStore.generateCode();

	const executionManager = new ExecutionManager({
		workspaceAllow,
		sshAllow,
		allowLanOpenAi: options.allowLanOpenAi,
		maxOutputBytes: options.maxOutputBytes,
		maxConcurrency: options.maxConcurrency,
		turnTimeoutMs: options.turnTimeoutMs,
		killGraceMs: options.killGraceMs,
		dnsLookup: options.dnsLookup,
		fetchImpl: options.fetchImpl,
		resolveCliBin: options.resolveCliBin,
		sshBin: options.sshBin,
	});

	let actualPort = requestedPort;

	const server = http.createServer((req, res) => {
		void handleRequest(req, res);
	});

	async function handleRequest(req: IncomingMessage, res: ServerResponse): Promise<void> {
		// [H1] Strict Host header check (DNS rebinding defense)
		if (!validateHostHeader(req.headers.host, bindHost, actualPort)) {
			sendJson(res, 403, { error: "forbidden_host", message: "Invalid Host header" });
			return;
		}

		// [H1] Strict Origin check
		const originCheck = validateOriginHeader(req.headers.origin, extraAllowedOrigins);
		if (!originCheck.allowed) {
			sendJson(res, 403, { error: "forbidden_origin", message: "Origin not allowed" });
			return;
		}

		// [H2] PNA + CORP + CORS headers
		applyCorsPnaHeaders(res, originCheck.origin);

		const method = (req.method ?? "GET").toUpperCase();
		if (method === "OPTIONS") {
			res.writeHead(204);
			res.end();
			return;
		}

		let url: URL;
		try {
			url = new URL(req.url ?? "/", `http://${bindHost}:${actualPort}`);
		} catch {
			sendJson(res, 400, { error: "invalid_url", message: "Malformed request URL" });
			return;
		}

		// [H2] Forbid query-string ?token= authentication everywhere
		if (url.searchParams.has("token")) {
			sendJson(res, 401, {
				error: "query_token_forbidden",
				message: "Query-string token authentication is forbidden; use Authorization: Bearer",
			});
			return;
		}

		const pathname = url.pathname;

		// Public: GET /health (no sensitive paths, codes, or tokens)
		if (method === "GET" && pathname === "/health") {
			const adapters = await detectAdapters({
				resolveCliBin: options.resolveCliBin,
				sshAllow,
			});
			sendJson(res, 200, {
				ok: true,
				version: BRIDGE_VERSION,
				adapters: adapters.map((a) => ({ id: a.id, available: a.available })),
				pairedCount: pairingStore.pairedCount(),
				requiresPairing: pairingStore.pairedCount() === 0,
			});
			return;
		}

		// Public: POST /v1/pair/exchange
		if (method === "POST" && pathname === "/v1/pair/exchange") {
			let body: Record<string, unknown>;
			try {
				body = await readJsonBody(req);
			} catch {
				sendJson(res, 400, { error: "invalid_json", message: "Expected JSON body" });
				return;
			}
			const code = typeof body.code === "string" ? body.code : "";
			const clientIp = req.socket.remoteAddress ?? "unknown";
			const result = await pairingStore.exchangeCode(code, clientIp);
			if (!result.ok) {
				sendJson(res, result.status, { error: result.code, message: result.message });
				return;
			}
			sendJson(res, 200, {
				token: result.token,
				tokenId: result.tokenId,
				expiresAt: result.expiresAt,
			});
			return;
		}

		// All remaining endpoints require Authorization: Bearer [H1, H2, H3]
		const bearer = extractBearerToken(req);
		if (!bearer || !pairingStore.verifyToken(bearer).valid) {
			sendJson(res, 401, { error: "unauthorized", message: "Valid Bearer token required" });
			return;
		}

		// POST /v1/pair/revoke
		if (method === "POST" && pathname === "/v1/pair/revoke") {
			await pairingStore.revokeToken(bearer);
			sendJson(res, 200, { ok: true });
			return;
		}

		// GET /v1/adapters
		if (method === "GET" && pathname === "/v1/adapters") {
			const adapters = await detectAdapters({
				resolveCliBin: options.resolveCliBin,
				sshAllow,
			});
			sendJson(res, 200, {
				adapters,
				sshTargets: [...sshAllow],
			});
			return;
		}

		// POST /v1/chat/abort
		if (method === "POST" && pathname === "/v1/chat/abort") {
			let body: Record<string, unknown>;
			try {
				body = await readJsonBody(req);
			} catch {
				sendJson(res, 400, { error: "invalid_json", message: "Expected JSON body" });
				return;
			}
			const requestId = typeof body.requestId === "string" ? body.requestId.trim() : "";
			if (!requestId) {
				sendJson(res, 400, { error: "missing_request_id", message: "requestId is required" });
				return;
			}
			const aborted = executionManager.abort(requestId);
			sendJson(res, 200, { ok: true, aborted });
			return;
		}

		// POST /v1/chat/stream
		if (method === "POST" && pathname === "/v1/chat/stream") {
			let body: Record<string, unknown>;
			try {
				body = await readJsonBody(req);
			} catch {
				sendJson(res, 400, { error: "invalid_json", message: "Expected JSON body" });
				return;
			}

			// [H4] Reject client-supplied bin or env
			const disallowed = rejectDisallowedRequestFields(body);
			if (disallowed) {
				sendJson(res, 400, { error: "disallowed_field", message: disallowed });
				return;
			}

			const adapter = typeof body.adapter === "string" ? (body.adapter as AdapterId) : null;
			if (!adapter || !VALID_ADAPTERS.has(adapter)) {
				sendJson(res, 400, { error: "invalid_adapter", message: "Unsupported adapter" });
				return;
			}

			const model = typeof body.model === "string" ? body.model : undefined;
			if (model !== undefined && !validateModelName(model)) {
				sendJson(res, 400, { error: "invalid_model", message: "Invalid model name" });
				return;
			}

			const cwd = typeof body.cwd === "string" ? body.cwd : undefined;
			if (cwd !== undefined && !validateWorkspaceCwd(cwd, workspaceAllow)) {
				sendJson(res, 400, {
					error: "invalid_cwd",
					message: "Workspace cwd is not in --workspace-allow",
				});
				return;
			}

			const target = typeof body.target === "string" ? body.target : undefined;
			if (adapter === "ssh" && (!target || !validateSshTarget(target, sshAllow))) {
				sendJson(res, 400, {
					error: "invalid_ssh_target",
					message: "SSH target is not in --ssh-allow or has invalid format",
				});
				return;
			}

			const requestId =
				typeof body.requestId === "string" && body.requestId.trim().length > 0
					? body.requestId.trim()
					: crypto.randomUUID();
			const prompt = typeof body.prompt === "string" ? body.prompt : undefined;
			const messages = Array.isArray(body.messages)
				? (body.messages as Array<{ role: string; content: string }>)
				: undefined;
			const endpoint = typeof body.endpoint === "string" ? body.endpoint : undefined;

			// Start SSE stream
			res.writeHead(200, {
				"Content-Type": "text/event-stream; charset=utf-8",
				"Cache-Control": "no-cache, no-transform",
				Connection: "keep-alive",
			});

			const connAbort = new AbortController();
			const onClose = () => {
				if (!res.writableEnded && !connAbort.signal.aborted) {
					connAbort.abort("connection_closed");
				}
			};
			res.on("close", onClose);

			try {
				await executionManager.runChatTurn(
					{ requestId, adapter, prompt, messages, model, target, endpoint, cwd },
					{
						onDelta: (text) => writeSseEvent(res, "delta", { requestId, text }),
						onDone: () => writeSseEvent(res, "done", { requestId }),
						onError: (code, message) =>
							writeSseEvent(res, "error", { requestId, code, message }),
					},
					connAbort.signal,
				);
			} finally {
				res.off("close", onClose);
				if (!res.writableEnded) {
					res.end();
				}
			}
			return;
		}

		sendJson(res, 404, { error: "not_found", message: "Endpoint not found" });
	}

	await new Promise<void>((resolve, reject) => {
		server.once("error", reject);
		server.listen(requestedPort, bindHost, () => {
			server.off("error", reject);
			const addr = server.address();
			if (addr && typeof addr === "object") {
				actualPort = addr.port;
			}
			resolve();
		});
	});

	return {
		server,
		host: bindHost,
		port: actualPort,
		pairingStore,
		executionManager,
		pairingCode,
		close: async () => {
			executionManager.abortAll();
			await new Promise<void>((resolve) => {
				server.close(() => resolve());
			});
		},
	};
}
