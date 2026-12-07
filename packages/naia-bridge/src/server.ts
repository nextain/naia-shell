import crypto from "node:crypto";
import http, { type IncomingMessage, type ServerResponse } from "node:http";
import {
	type AdapterId,
	detectAdapters,
	ExecutionManager,
	type ExecutionManagerOptions,
	listAdapterModels,
	validateSessionId,
} from "./adapters.js";
import {
	BrowserCdpError,
	browserClick,
	browserNavigate,
	browserScreenshot,
	browserSnapshot,
	browserType,
	getBrowserStatus,
	listBrowserTargets,
} from "./browser-cdp.js";
import {
	type ExecAuditEntry,
	ExecRunnerError,
	isExecEnabled,
	runLocalExec,
} from "./exec-runner.js";
import {
	discoverLocalLlmProviders,
	type LocalLlmProviderConfig,
	LocalLlmError,
	proxyLocalLlmChatCompletions,
} from "./local-llm.js";
import type { TurnMemoryHooks } from "./hooks.js";
import type { LeaseManager } from "./lease.js";
import {
	detectLocalGpus,
	type NvidiaSmiRunner,
	probeLocalVoiceEngine,
	relayLocalVoiceSpeech,
} from "./local-hardware.js";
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
import {
	localWebFetch,
	localWebSearch,
	type WebDnsLookupFn,
	WebToolError,
} from "./web-tools.js";
import {
	resolveDefaultWorkspaceDir,
	WorkspaceFsError,
	workspaceEnsureDir,
	workspaceExists,
	workspaceListEntries,
	workspaceReadBytes,
	workspaceRemoveDir,
	workspaceRemoveFile,
	workspaceWriteBytes,
} from "./workspace-fs.js";

export const BRIDGE_VERSION = "0.1.0";
export const BRIDGE_CAPABILITIES = [
	"web_search",
	"web_fetch",
	"workspace_fs",
	"local_hardware",
	"local_voice",
	"local_exec",
	"local_llm",
	"local_browser",
] as const;

const WEB_SEARCH_ALLOWED_FIELDS = new Set(["query", "limit"]);
const WEB_FETCH_ALLOWED_FIELDS = new Set(["url", "maxChars"]);

const VALID_ADAPTERS = new Set<AdapterId>([
	"agy",
	"claude",
	"codex",
	"gemini",
	"local-openai",
	"ssh",
]);

const MAX_JSON_BODY_BYTES = 1 * 1024 * 1024; // 1MB
const MAX_FS_WRITE_BODY_BYTES = 64 * 1024 * 1024; // 64MB for workspace file writes

export interface BridgeServerOptions extends ExecutionManagerOptions {
	host?: string;
	port?: number;
	stateDir: string;
	workspaceDir?: string;
	extraAllowedOrigins?: string[];
	now?: () => number;
	leaseManager?: LeaseManager;
	turnHooks?: TurnMemoryHooks;
	webFetchImpl?: typeof fetch;
	dnsLookupImpl?: WebDnsLookupFn;
	nvidiaSmiRunner?: NvidiaSmiRunner;
	localVoiceBaseUrl?: string;
	localVoiceFetchImpl?: typeof fetch;
	allowExec?: boolean;
	auditLogPath?: string;
	localLlmProviders?: LocalLlmProviderConfig[];
	allowBrowser?: boolean;
	browserCdpUrl?: string;
}

export interface BridgeServerHandle {
	server: http.Server;
	host: string;
	port: number;
	pairingStore: PairingStore;
	executionManager: ExecutionManager;
	leaseManager?: LeaseManager;
	pairingCode: string;
	execAuditLog: ExecAuditEntry[];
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

function readJsonBody(
	req: IncomingMessage,
	maxBytes = MAX_JSON_BODY_BYTES,
): Promise<Record<string, unknown>> {
	return new Promise((resolve, reject) => {
		const chunks: Buffer[] = [];
		let total = 0;
		req.on("data", (chunk: Buffer) => {
			total += chunk.length;
			if (total > maxBytes) {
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
		allowAutoApprove: options.allowAutoApprove,
		maxOutputBytes: options.maxOutputBytes,
		maxConcurrency: options.maxConcurrency,
		turnTimeoutMs: options.turnTimeoutMs,
		killGraceMs: options.killGraceMs,
		dnsLookup: options.dnsLookup,
		fetchImpl: options.fetchImpl,
		resolveCliBin: options.resolveCliBin,
		sshBin: options.sshBin,
	});
	const execAuditLog: ExecAuditEntry[] = [];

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

		// Public: GET /health and GET /v1/health (no sensitive paths, codes, or tokens)
		if (method === "GET" && (pathname === "/health" || pathname === "/v1/health")) {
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
				capabilities: [...BRIDGE_CAPABILITIES],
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

		// GET /v1/models?adapter=agy|claude|codex|local-openai&endpoint=...
		if (method === "GET" && pathname === "/v1/models") {
			const adapterParam = (url.searchParams.get("adapter") ?? "agy").trim();
			const validAdapters: readonly AdapterId[] = [
				"agy",
				"claude",
				"codex",
				"local-openai",
				"ssh",
			];
			if (!validAdapters.includes(adapterParam as AdapterId)) {
				sendJson(res, 400, {
					error: "invalid_adapter",
					message: `Unsupported adapter '${adapterParam}'`,
				});
				return;
			}
			const endpointParam = url.searchParams.get("endpoint") ?? undefined;
			const listed = await listAdapterModels({
				adapter: adapterParam as AdapterId,
				endpoint: endpointParam,
				allowLanOpenAi: options.allowLanOpenAi,
				resolveCliBin: options.resolveCliBin,
				fetchImpl: options.fetchImpl,
			});
			sendJson(res, 200, {
				adapter: adapterParam,
				source: listed.source,
				models: listed.models,
			});
			return;
		}

		// GET /v1/hardware — host GPU inventory + local voice engine (VoxCPM2) readiness
		if (method === "GET" && pathname === "/v1/hardware") {
			const [gpus, voiceEngine] = await Promise.all([
				detectLocalGpus(options.nvidiaSmiRunner),
				probeLocalVoiceEngine({
					voiceBaseUrl: options.localVoiceBaseUrl,
					fetchImpl: options.localVoiceFetchImpl ?? options.fetchImpl,
				}),
			]);
			sendJson(res, 200, {
				gpus,
				gpuCount: gpus.length,
				voiceEngine,
			});
			return;
		}

		// POST /v1/voice/speech — relay TTS synthesis to local VoxCPM2 voice engine
		if (method === "POST" && pathname === "/v1/voice/speech") {
			let body: Record<string, unknown>;
			try {
				body = await readJsonBody(req, 16 * 1024 * 1024);
			} catch {
				sendJson(res, 400, { error: "invalid_json", message: "Expected JSON body" });
				return;
			}
			const input = typeof body.input === "string" ? body.input : "";
			const relayed = await relayLocalVoiceSpeech(
				{
					input,
					voice: typeof body.voice === "string" ? body.voice : undefined,
					model: typeof body.model === "string" ? body.model : undefined,
					responseFormat:
						typeof body.response_format === "string"
							? body.response_format
							: undefined,
					refAudioBase64:
						typeof body.ref_audio_base64 === "string"
							? body.ref_audio_base64
							: undefined,
					refAudioUrl:
						typeof body.ref_audio_url === "string"
							? body.ref_audio_url
							: undefined,
					gpuIndex:
						typeof body.gpu_index === "number" ? body.gpu_index : undefined,
				},
				{
					voiceBaseUrl: options.localVoiceBaseUrl,
					fetchImpl: options.localVoiceFetchImpl ?? options.fetchImpl,
				},
			);
			if (!relayed.ok || !relayed.audioBytes) {
				sendJson(res, relayed.status, {
					error: "local_voice_relay_failed",
					message: relayed.error ?? "Local voice synthesis failed",
				});
				return;
			}
			if (!res.headersSent) {
				res.writeHead(200, {
					"Content-Type": relayed.contentType,
					"Content-Length": relayed.audioBytes.byteLength,
					"Cache-Control": "no-store",
				});
				res.end(relayed.audioBytes);
			}
			return;
		}

		// GET /v1/lease?ownerId=...
		if (method === "GET" && pathname === "/v1/lease") {
			if (!options.leaseManager) {
				sendJson(res, 503, { error: "lease_unavailable", message: "LeaseManager not configured" });
				return;
			}
			const ownerId = url.searchParams.get("ownerId")?.trim() ?? "";
			const status = options.leaseManager.getLeaseStatus({ selfOwnerId: ownerId });
			sendJson(res, 200, status);
			return;
		}

		// POST /v1/lease/acquire
		if (method === "POST" && pathname === "/v1/lease/acquire") {
			if (!options.leaseManager) {
				sendJson(res, 503, { error: "lease_unavailable", message: "LeaseManager not configured" });
				return;
			}
			let body: Record<string, unknown>;
			try {
				body = await readJsonBody(req);
			} catch {
				sendJson(res, 400, { error: "invalid_json", message: "Expected JSON body" });
				return;
			}
			const ownerId = typeof body.ownerId === "string" ? body.ownerId.trim() : "";
			if (!ownerId) {
				sendJson(res, 400, { error: "missing_owner_id", message: "ownerId is required" });
				return;
			}
			const role = typeof body.role === "string" ? body.role : undefined;
			const ttlMs = typeof body.ttlMs === "number" ? body.ttlMs : undefined;
			const result = await options.leaseManager.acquireLease({ ownerId, role, ttlMs });
			sendJson(res, result.acquired ? 200 : 409, result);
			return;
		}

		// POST /v1/lease/renew
		if (method === "POST" && pathname === "/v1/lease/renew") {
			if (!options.leaseManager) {
				sendJson(res, 503, { error: "lease_unavailable", message: "LeaseManager not configured" });
				return;
			}
			let body: Record<string, unknown>;
			try {
				body = await readJsonBody(req);
			} catch {
				sendJson(res, 400, { error: "invalid_json", message: "Expected JSON body" });
				return;
			}
			const ownerId = typeof body.ownerId === "string" ? body.ownerId.trim() : "";
			if (!ownerId) {
				sendJson(res, 400, { error: "missing_owner_id", message: "ownerId is required" });
				return;
			}
			const ttlMs = typeof body.ttlMs === "number" ? body.ttlMs : undefined;
			const result = await options.leaseManager.renewLease({ ownerId, ttlMs });
			sendJson(res, result.renewed ? 200 : 409, result);
			return;
		}

		// POST /v1/lease/release
		if (method === "POST" && pathname === "/v1/lease/release") {
			if (!options.leaseManager) {
				sendJson(res, 503, { error: "lease_unavailable", message: "LeaseManager not configured" });
				return;
			}
			let body: Record<string, unknown>;
			try {
				body = await readJsonBody(req);
			} catch {
				sendJson(res, 400, { error: "invalid_json", message: "Expected JSON body" });
				return;
			}
			const ownerId = typeof body.ownerId === "string" ? body.ownerId.trim() : "";
			if (!ownerId) {
				sendJson(res, 400, { error: "missing_owner_id", message: "ownerId is required" });
				return;
			}
			const result = await options.leaseManager.releaseLease({ ownerId });
			sendJson(res, result.released ? 200 : 409, result);
			return;
		}

		// POST /v1/web/search
		if (method === "POST" && pathname === "/v1/web/search") {
			let body: Record<string, unknown>;
			try {
				body = await readJsonBody(req);
			} catch {
				sendJson(res, 400, { error: "invalid_json", message: "Expected JSON body" });
				return;
			}
			const disallowed = rejectDisallowedRequestFields(body);
			if (disallowed) {
				sendJson(res, 400, { error: "disallowed_field", message: disallowed });
				return;
			}
			for (const key of Object.keys(body)) {
				if (!WEB_SEARCH_ALLOWED_FIELDS.has(key)) {
					sendJson(res, 400, { error: "unknown_field", message: `Unknown field: ${key}` });
					return;
				}
			}
			const query = typeof body.query === "string" ? body.query : "";
			if (!query.trim()) {
				sendJson(res, 400, { error: "empty_query", message: "query is required" });
				return;
			}
			if (
				body.limit !== undefined &&
				(typeof body.limit !== "number" || !Number.isFinite(body.limit))
			) {
				sendJson(res, 400, { error: "invalid_limit", message: "limit must be a finite number" });
				return;
			}
			try {
				const result = await localWebSearch(query, {
					limit: body.limit as number | undefined,
					fetchImpl: options.webFetchImpl,
				});
				sendJson(res, 200, result);
			} catch (err) {
				if (err instanceof WebToolError) {
					sendJson(res, err.status, { error: err.code, message: err.message });
				} else {
					sendJson(res, 502, { error: "web_search_failed", message: "Local web search failed" });
				}
			}
			return;
		}

		// POST /v1/web/fetch
		if (method === "POST" && pathname === "/v1/web/fetch") {
			let body: Record<string, unknown>;
			try {
				body = await readJsonBody(req);
			} catch {
				sendJson(res, 400, { error: "invalid_json", message: "Expected JSON body" });
				return;
			}
			const disallowed = rejectDisallowedRequestFields(body);
			if (disallowed) {
				sendJson(res, 400, { error: "disallowed_field", message: disallowed });
				return;
			}
			for (const key of Object.keys(body)) {
				if (!WEB_FETCH_ALLOWED_FIELDS.has(key)) {
					sendJson(res, 400, { error: "unknown_field", message: `Unknown field: ${key}` });
					return;
				}
			}
			const targetUrl = typeof body.url === "string" ? body.url : "";
			if (!targetUrl.trim()) {
				sendJson(res, 400, { error: "invalid_url", message: "url is required" });
				return;
			}
			if (
				body.maxChars !== undefined &&
				(typeof body.maxChars !== "number" || !Number.isFinite(body.maxChars))
			) {
				sendJson(res, 400, {
					error: "invalid_max_chars",
					message: "maxChars must be a finite number",
				});
				return;
			}
			try {
				const result = await localWebFetch(targetUrl, {
					maxChars: body.maxChars as number | undefined,
					fetchImpl: options.webFetchImpl,
					lookupImpl: options.dnsLookupImpl,
				});
				sendJson(res, 200, result);
			} catch (err) {
				if (err instanceof WebToolError) {
					sendJson(res, err.status, { error: err.code, message: err.message });
				} else {
					sendJson(res, 502, { error: "web_fetch_failed", message: "Local web fetch failed" });
				}
			}
			return;
		}

		// Local workspace filesystem endpoints (/v1/fs/*) — Bearer auth + root jail enforced
		if (pathname.startsWith("/v1/fs/")) {
			const workspaceRoot = options.workspaceDir ?? resolveDefaultWorkspaceDir();
			try {
				if (method === "GET" && pathname === "/v1/fs/read") {
					const rel = url.searchParams.get("path") ?? "";
					const buf = workspaceReadBytes(workspaceRoot, rel);
					if (buf === null) {
						sendJson(res, 200, { ok: true, found: false });
					} else {
						sendJson(res, 200, {
							ok: true,
							found: true,
							dataBase64: buf.toString("base64"),
						});
					}
					return;
				}
				if (method === "GET" && pathname === "/v1/fs/exists") {
					const rel = url.searchParams.get("path") ?? "";
					sendJson(res, 200, {
						ok: true,
						exists: workspaceExists(workspaceRoot, rel),
					});
					return;
				}
				if (method === "GET" && pathname === "/v1/fs/list") {
					const rel = url.searchParams.get("path") ?? "";
					sendJson(res, 200, {
						ok: true,
						entries: workspaceListEntries(workspaceRoot, rel),
					});
					return;
				}
				if (method === "POST" && pathname === "/v1/fs/write") {
					let body: Record<string, unknown>;
					try {
						body = await readJsonBody(req, MAX_FS_WRITE_BODY_BYTES);
					} catch {
						sendJson(res, 400, { error: "invalid_json", message: "Expected JSON body" });
						return;
					}
					const rel = typeof body.path === "string" ? body.path : "";
					let dataBuf: Buffer;
					if (typeof body.dataBase64 === "string") {
						dataBuf = Buffer.from(body.dataBase64, "base64");
					} else if (typeof body.text === "string") {
						dataBuf = Buffer.from(body.text, "utf8");
					} else {
						sendJson(res, 400, { error: "missing_data", message: "dataBase64 or text is required" });
						return;
					}
					workspaceWriteBytes(workspaceRoot, rel, dataBuf);
					sendJson(res, 200, { ok: true });
					return;
				}
				if (method === "POST" && pathname === "/v1/fs/mkdir") {
					let body: Record<string, unknown>;
					try {
						body = await readJsonBody(req);
					} catch {
						sendJson(res, 400, { error: "invalid_json", message: "Expected JSON body" });
						return;
					}
					const rel = typeof body.path === "string" ? body.path : "";
					workspaceEnsureDir(workspaceRoot, rel);
					sendJson(res, 200, { ok: true });
					return;
				}
				if (method === "POST" && pathname === "/v1/fs/remove-file") {
					let body: Record<string, unknown>;
					try {
						body = await readJsonBody(req);
					} catch {
						sendJson(res, 400, { error: "invalid_json", message: "Expected JSON body" });
						return;
					}
					const rel = typeof body.path === "string" ? body.path : "";
					workspaceRemoveFile(workspaceRoot, rel);
					sendJson(res, 200, { ok: true });
					return;
				}
				if (method === "POST" && pathname === "/v1/fs/remove-dir") {
					let body: Record<string, unknown>;
					try {
						body = await readJsonBody(req);
					} catch {
						sendJson(res, 400, { error: "invalid_json", message: "Expected JSON body" });
						return;
					}
					const rel = typeof body.path === "string" ? body.path : "";
					workspaceRemoveDir(workspaceRoot, rel);
					sendJson(res, 200, { ok: true });
					return;
				}
			} catch (err) {
				if (err instanceof WorkspaceFsError) {
					sendJson(res, err.status, { error: err.code, message: err.message });
				} else {
					sendJson(res, 500, { error: "workspace_fs_error", message: "Workspace filesystem operation failed" });
				}
				return;
			}
		}

		// Local browser CDP control endpoints (/v1/browser/*) — opt-in + loopback-only CDP
		if (pathname.startsWith("/v1/browser/")) {
			const browserOpts = {
				allowBrowser: options.allowBrowser,
				cdpUrl: options.browserCdpUrl,
				env: options.env,
				fetchImpl: options.fetchImpl,
			};
			try {
				if (method === "GET" && pathname === "/v1/browser/status") {
					const status = await getBrowserStatus(browserOpts);
					sendJson(res, 200, { ok: true, ...status });
					return;
				}
				if (
					method === "GET" &&
					(pathname === "/v1/browser/targets" || pathname === "/v1/browser/tabs")
				) {
					const targets = await listBrowserTargets(browserOpts);
					const items = targets.map((t) => ({ id: t.id, title: t.title, url: t.url }));
					sendJson(res, 200, {
						ok: true,
						targets: items,
						tabs: items,
					});
					return;
				}
				if (method === "POST" && pathname === "/v1/browser/navigate") {
					let body: Record<string, unknown>;
					try {
						body = await readJsonBody(req);
					} catch {
						sendJson(res, 400, { error: "invalid_json", message: "Expected JSON body" });
						return;
					}
					const targetUrl = typeof body.url === "string" ? body.url : "";
					const targetId =
						typeof body.targetId === "string"
							? body.targetId
							: typeof body.tabId === "string"
								? body.tabId
								: undefined;
					const result = await browserNavigate(targetUrl, { ...browserOpts, targetId });
					sendJson(res, 200, result);
					return;
				}
				if (method === "POST" && pathname === "/v1/browser/click") {
					let body: Record<string, unknown>;
					try {
						body = await readJsonBody(req);
					} catch {
						sendJson(res, 400, { error: "invalid_json", message: "Expected JSON body" });
						return;
					}
					const selector = typeof body.selector === "string" ? body.selector : "";
					const targetId =
						typeof body.targetId === "string"
							? body.targetId
							: typeof body.tabId === "string"
								? body.tabId
								: undefined;
					const result = await browserClick(selector, { ...browserOpts, targetId });
					sendJson(res, 200, result);
					return;
				}
				if (method === "POST" && pathname === "/v1/browser/type") {
					let body: Record<string, unknown>;
					try {
						body = await readJsonBody(req);
					} catch {
						sendJson(res, 400, { error: "invalid_json", message: "Expected JSON body" });
						return;
					}
					const selector = typeof body.selector === "string" ? body.selector : "";
					const text = typeof body.text === "string" ? body.text : "";
					const targetId =
						typeof body.targetId === "string"
							? body.targetId
							: typeof body.tabId === "string"
								? body.tabId
								: undefined;
					const result = await browserType(selector, text, { ...browserOpts, targetId });
					sendJson(res, 200, result);
					return;
				}
				if (
					method === "POST" &&
					(pathname === "/v1/browser/snapshot" || pathname === "/v1/browser/read")
				) {
					let body: Record<string, unknown> = {};
					try {
						body = await readJsonBody(req);
					} catch {
						// allow empty body
					}
					const targetId =
						typeof body.targetId === "string"
							? body.targetId
							: typeof body.tabId === "string"
								? body.tabId
								: undefined;
					const selector = typeof body.selector === "string" ? body.selector : undefined;
					const result = await browserSnapshot({ ...browserOpts, targetId, selector });
					sendJson(res, 200, result);
					return;
				}
				if (method === "POST" && pathname === "/v1/browser/screenshot") {
					let body: Record<string, unknown> = {};
					try {
						body = await readJsonBody(req);
					} catch {
						// allow empty body
					}
					const targetId =
						typeof body.targetId === "string"
							? body.targetId
							: typeof body.tabId === "string"
								? body.tabId
								: undefined;
					const fullPage = body.fullPage === true;
					const result = await browserScreenshot({ ...browserOpts, targetId, fullPage });
					sendJson(res, 200, result);
					return;
				}
			} catch (err) {
				if (err instanceof BrowserCdpError) {
					sendJson(res, err.status, { error: err.code, message: err.message });
				} else {
					sendJson(res, 502, { error: "browser_cdp_failed", message: "Local browser CDP request failed" });
				}
				return;
			}
		}

		// GET /v1/llm/providers — auto-discover Ollama / vLLM / llama.cpp / LM Studio + model lists
		if (method === "GET" && pathname === "/v1/llm/providers") {
			const providers = await discoverLocalLlmProviders({
				allowLanOpenAi: options.allowLanOpenAi,
				dnsLookup: options.dnsLookup,
				fetchImpl: options.fetchImpl,
				env: options.env,
				providers: options.localLlmProviders,
			});
			sendJson(res, 200, { ok: true, providers });
			return;
		}

		// POST /v1/llm/chat/completions — OpenAI-compatible local LLM proxy (tools + stream supported)
		if (method === "POST" && pathname === "/v1/llm/chat/completions") {
			let body: Record<string, unknown>;
			try {
				body = await readJsonBody(req);
			} catch {
				sendJson(res, 400, { error: "invalid_json", message: "Expected JSON body" });
				return;
			}
			const connAbort = new AbortController();
			const onClose = () => {
				if (!res.writableEnded && !connAbort.signal.aborted) {
					connAbort.abort("connection_closed");
				}
			};
			res.on("close", onClose);
			try {
				await proxyLocalLlmChatCompletions(body, res, {
					allowLanOpenAi: options.allowLanOpenAi,
					dnsLookup: options.dnsLookup,
					fetchImpl: options.fetchImpl,
					env: options.env,
					providers: options.localLlmProviders,
					signal: connAbort.signal,
				});
			} catch (err) {
				if (err instanceof LocalLlmError) {
					sendJson(res, err.status, { error: err.code, message: err.message });
				} else {
					sendJson(res, 502, { error: "local_llm_failed", message: "Local LLM proxy failed" });
				}
			} finally {
				res.off("close", onClose);
			}
			return;
		}

		// POST /v1/exec — opt-in local command runner (Bearer auth + workspace cwd jail + audit log)
		if (method === "POST" && pathname === "/v1/exec") {
			let body: Record<string, unknown>;
			try {
				body = await readJsonBody(req);
			} catch {
				sendJson(res, 400, { error: "invalid_json", message: "Expected JSON body" });
				return;
			}
			const connAbort = new AbortController();
			const onClose = () => {
				if (!res.writableEnded && !connAbort.signal.aborted) {
					connAbort.abort("connection_closed");
				}
			};
			res.on("close", onClose);
			try {
				const execResult = await runLocalExec(
					{
						command: typeof body.command === "string" ? body.command : "",
						args: body.args as string[] | undefined,
						cwd: typeof body.cwd === "string" ? body.cwd : undefined,
						timeoutMs: body.timeoutMs as number | undefined,
					},
					{
						allowExec: options.allowExec,
						workspaceAllow,
						workspaceDir: options.workspaceDir,
						auditLogPath: options.auditLogPath,
						env: options.env,
						spawnImpl: options.spawnImpl,
						signal: connAbort.signal,
						auditRing: execAuditLog,
					},
				);
				sendJson(res, 200, execResult);
			} catch (err) {
				if (err instanceof ExecRunnerError) {
					sendJson(res, err.status, { error: err.code, message: err.message });
				} else {
					sendJson(res, 500, { error: "exec_failed", message: "Local command execution failed" });
				}
			} finally {
				res.off("close", onClose);
			}
			return;
		}

		// GET /v1/exec/status — inspect opt-in exec flag and recent audit entries
		if (method === "GET" && pathname === "/v1/exec/status") {
			sendJson(res, 200, {
				ok: true,
				enabled: isExecEnabled({ allowExec: options.allowExec, env: options.env }),
				recentCount: execAuditLog.length,
				recent: execAuditLog.slice(-20),
			});
			return;
		}

		// POST /v1/cli/run — non-streaming JSON delegate to local CLI adapters (claude|codex|gemini|agy)
		if (method === "POST" && pathname === "/v1/cli/run") {
			let body: Record<string, unknown>;
			try {
				body = await readJsonBody(req);
			} catch {
				sendJson(res, 400, { error: "invalid_json", message: "Expected JSON body" });
				return;
			}
			const disallowed = rejectDisallowedRequestFields(body);
			if (disallowed) {
				sendJson(res, 400, { error: "disallowed_field", message: disallowed });
				return;
			}
			const cli = typeof body.cli === "string" ? body.cli.trim() : "";
			const allowedCliAdapters = new Set<AdapterId>(["claude", "codex", "gemini", "agy"]);
			if (!allowedCliAdapters.has(cli as AdapterId)) {
				sendJson(res, 400, {
					error: "invalid_cli",
					message: "cli must be one of claude, codex, gemini, agy",
				});
				return;
			}
			const prompt = typeof body.prompt === "string" ? body.prompt.trim() : "";
			if (!prompt) {
				sendJson(res, 400, { error: "missing_prompt", message: "prompt is required" });
				return;
			}
			const cwd = typeof body.cwd === "string" ? body.cwd : undefined;
			if (cwd !== undefined && !validateWorkspaceCwd(cwd, workspaceAllow)) {
				sendJson(res, 403, {
					error: "cwd_outside_workspace",
					message: "Requested cwd is outside allowed workspace directories",
				});
				return;
			}
			const sessionId = typeof body.sessionId === "string" ? body.sessionId.trim() : undefined;
			if (sessionId !== undefined && !validateSessionId(sessionId)) {
				sendJson(res, 400, { error: "invalid_session_id", message: "Invalid sessionId format" });
				return;
			}
			const requestId = crypto.randomUUID();
			const connAbort = new AbortController();
			const onClose = () => {
				if (!res.writableEnded && !connAbort.signal.aborted) {
					connAbort.abort("connection_closed");
				}
			};
			res.on("close", onClose);
			let output = "";
			let stderr = "";
			let errInfo: { code: string; message: string } | null = null;
			try {
				await executionManager.runChatTurn(
					{
						requestId,
						adapter: cli as AdapterId,
						prompt,
						cwd,
						sessionId,
						autoApprove: body.autoApprove === true,
					},
					{
						onStatus: () => {},
						onStderr: (text) => {
							stderr += text;
						},
						onDelta: (text) => {
							output += text;
						},
						onDone: () => {},
						onError: (code, message) => {
							errInfo = { code, message };
						},
					},
					connAbort.signal,
				);
			} finally {
				res.off("close", onClose);
			}
			if (errInfo) {
				const err = errInfo as { code: string; message: string };
				sendJson(res, 502, { ok: false, error: err.code, message: err.message, output, stderr });
				return;
			}
			sendJson(res, 200, { ok: true, cli, output, stderr, ...(sessionId ? { sessionId } : {}) });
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
			let prompt = typeof body.prompt === "string" ? body.prompt : undefined;
			let messages = Array.isArray(body.messages)
				? (body.messages as Array<{ role: string; content: string }>)
				: undefined;
			const endpoint = typeof body.endpoint === "string" ? body.endpoint : undefined;
			const sessionId = typeof body.sessionId === "string" ? body.sessionId.trim() : undefined;
			if (sessionId !== undefined && !validateSessionId(sessionId)) {
				sendJson(res, 400, { error: "invalid_session_id", message: "Invalid sessionId format" });
				return;
			}
			const autoApprove = body.autoApprove === true;
			const memoryNamespace =
				typeof body.memoryNamespace === "string" ? body.memoryNamespace : undefined;

			const originalUserText = (() => {
				if (Array.isArray(messages)) {
					for (let i = messages.length - 1; i >= 0; i--) {
						if (messages[i]?.role === "user" && typeof messages[i]?.content === "string") {
							return messages[i].content;
						}
					}
				}
				return prompt ?? "";
			})();

			if (options.turnHooks) {
				try {
					const before = await options.turnHooks.beforeTurn({
						messages,
						prompt,
						namespace: memoryNamespace,
					});
					if (messages !== undefined) {
						messages = before.messages;
					} else if (before.prompt !== undefined) {
						prompt = before.prompt;
					}
				} catch (err) {
					// Isolate hook failure so chat stream continues uninterrupted
					console.error("[naia-bridge] turnHook failed:", err);
				}
			}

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

			let assistantBuffer = "";
			writeSseEvent(res, "status", {
				requestId,
				stage: "accepted",
				summary: `요청 접수 (${adapter}${model ? ` · ${model}` : ""})`,
				detail: cwd || endpoint || target || undefined,
			});
			try {
				await executionManager.runChatTurn(
					{ requestId, adapter, prompt, messages, model, target, endpoint, cwd, sessionId, autoApprove },
					{
						onStatus: (stage, summary, detail) =>
							writeSseEvent(res, "status", { requestId, stage, summary, detail }),
						onStderr: (text) =>
							writeSseEvent(res, "stderr", { requestId, text }),
						onDelta: (text) => {
							assistantBuffer += text;
							writeSseEvent(res, "delta", { requestId, text });
						},
						onDone: () => {
							writeSseEvent(res, "done", { requestId });
							if (options.turnHooks) {
								void options.turnHooks
									.afterTurn({
										userText: originalUserText,
										assistantText: assistantBuffer,
										namespace: memoryNamespace,
										sourcePath: cwd,
									})
									.catch((err) => {
										// Isolate post-turn hook failure
										console.error("[naia-bridge] turnHook failed:", err);
									});
							}
						},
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
		leaseManager: options.leaseManager,
		pairingCode,
		execAuditLog,
		close: async () => {
			executionManager.abortAll();
			await new Promise<void>((resolve) => {
				server.close(() => resolve());
			});
		},
	};
}
