import crypto from "node:crypto";
import path from "node:path";
import { type ExecutionManager, validateSessionId } from "./adapters.js";
import { type BridgeApprovalCoordinator, computeApprovalDigest } from "./approval.js";
import type { TurnMemoryHooks } from "./hooks.js";
import type { PairingStore } from "./pairing.js";
import { MasterLeaseClientTracker, MasterLeaseExpiredError, MASTER_LEASE_RENEW_INTERVAL_MS } from "./master-lease.js";
import { collectDirectUpgradeCandidates } from "./direct-upgrade-probe.js";
import {
	type BridgeIdentity,
	type DirectCandidate,
	generateBridgeIdentity,
	hashPairingCode,
	isSafeRpcPath,
	MAX_P2P_SIGNALING_BYTES,
	MAX_RELAY_FRAME_BYTES,
	MAX_RPC_CHUNK_BYTES,
	MAX_RPC_PAYLOAD_BYTES,
	type P2pCandidatesFrame,
	type P2pSignalingFrame,
	type PairingCodeHashAlg,
	parseP2pSignalingFrame,
	parseRelayFrame,
	type RelayFrame,
	RELAY_PROTOCOL_VERSION,
	RpcChunkReassembler,
	type RpcRequestFrame,
	type RpcStreamEventType,
	signBridgeChallenge,
	splitIntoRpcChunks,
	validateBridgeId,
	validateP2pSessionId,
	validateStunUrl,
} from "./relay-protocol.js";
import { rejectDisallowedRequestFields, validateWorkspaceCwd } from "./security.js";

export function validateRelayLocalRpcPath(rawPath: string, localBaseUrl: string): boolean {
	try {
		const pathname = rawPath.split(/[?#]/, 1)[0];
		if (/%25/i.test(pathname)) return false;
		const decoded = decodeURIComponent(pathname);
		const target = new URL(rawPath, localBaseUrl);
		if (target.origin !== new URL(localBaseUrl).origin) return false;
		const blocked = (p: string) => /^\/(?:v1\/(?:control|internal)|ui)(?:\/|$)/i.test(p);
		const normalize = (p: string) => path.posix.normalize(p.replace(/\/+/g, "/"));
		return !blocked(decoded) && !blocked(normalize(decoded)) && !blocked(normalize(decodeURIComponent(target.pathname)));
	} catch { return false; }
}

export async function executeLocalHttpRpc(
	req: RelayRpcInvocation,
	localBaseUrl: string | undefined,
	fetchImpl: typeof fetch = fetch,
): Promise<RelayRpcResult> {
	if (!localBaseUrl) {
		return {
			status: 501,
			body: {
				error: "rpc_not_configured",
				message: "Bridge relay client has no localBaseUrl or rpcHandler configured",
			},
		};
	}

	const relayPathAllowed = validateRelayLocalRpcPath(req.path, localBaseUrl);
	// Preserve malformed-path errors while treating protocol-relative protected routes as forbidden.
	if (!relayPathAllowed && (isSafeRpcPath(req.path) || /^\/{2,}(?:ui|v1\/{1,}(?:control|internal))(?:[/?#]|$)/i.test(req.path))) return { status: 403, body: { error: "control_api_relay_forbidden" } };
	if (!isSafeRpcPath(req.path)) {
		return {
			status: 400,
			body: {
				error: "invalid_rpc_path",
				message: "Invalid rpc_request path",
			},
		};
	}

	let baseOrigin: string;
	let targetUrl: URL;
	try {
		baseOrigin = new URL(localBaseUrl).origin;
		targetUrl = new URL(req.path, localBaseUrl);
	} catch {
		return {
			status: 400,
			body: {
				error: "invalid_rpc_path",
				message: "Invalid rpc_request path",
			},
		};
	}

	if (targetUrl.origin !== baseOrigin) {
		return {
			status: 400,
			body: {
				error: "invalid_rpc_path",
				message: "rpc_request path resolves outside local bridge origin",
			},
		};
	}

	const headers: Record<string, string> = {};
	for (const [k, v] of Object.entries(req.headers)) {
		const lower = k.toLowerCase();
		if (["host", "origin", "connection", "authorization", "cookie", "x-naia-control-token", "x-naia-csrf-token", "x-naia-turn-token", "sec-fetch-site"].includes(lower)) continue;
		headers[k] = v;
	}
	if (req.token) {
		headers.authorization = `Bearer ${req.token}`;
	}
	if (req.body && !headers["content-type"] && !headers["Content-Type"]) {
		headers["content-type"] = "application/json";
	}

	const init: RequestInit = {
		method: req.method,
		headers,
		signal: req.signal,
		redirect: "manual",
	};
	if (req.body && req.method !== "GET" && req.method !== "HEAD") {
		init.body = new Uint8Array(req.body);
	}

	const res = await fetchImpl(targetUrl.toString(), init);
	const respHeaders: Record<string, string> = {};
	res.headers.forEach((v, k) => {
		respHeaders[k] = v;
	});

	const contentType = (res.headers.get("content-type") ?? "").toLowerCase();
	if (req.stream && contentType.includes("text/event-stream") && res.body) {
		const reader = res.body.getReader();
		const decoder = new TextDecoder();
		let sseBuf = "";
		let currentEvent: RpcStreamEventType | null = "delta";
		let emittedTerminal = false;
		try {
			while (true) {
				const { done, value } = await reader.read();
				if (done) break;
				sseBuf += decoder.decode(value, { stream: true });
				const lines = sseBuf.split(/\r?\n/);
				sseBuf = lines.pop() ?? "";
				for (const line of lines) {
					if (line.startsWith("event:")) {
						const ev = line.slice(6).trim();
						if (
							ev === "status" ||
							ev === "stderr" ||
							ev === "delta" ||
							ev === "tool" ||
							ev === "tool_call" ||
							ev === "tool_cancel" ||
							ev === "approval_request" ||
							ev === "done" ||
							ev === "error"
						) {
							currentEvent = ev;
						} else {
							currentEvent = null;
						}
					} else if (line.startsWith("data:") && currentEvent !== null) {
						const rawData = line.slice(5).trim();
						let parsedData: unknown = rawData;
						try {
							parsedData = JSON.parse(rawData);
						} catch {
							// keep raw string
						}
						if (currentEvent === "done" || currentEvent === "error") {
							emittedTerminal = true;
						}
						req.emitStreamEvent(currentEvent, parsedData);
					}
				}
			}
			if (!emittedTerminal) {
				emittedTerminal = true;
				req.emitStreamEvent("done", "");
			}
		} catch (err) {
			if (!emittedTerminal) {
				emittedTerminal = true;
				const message =
					err instanceof Error ? err.message : String(err ?? "Upstream SSE stream error");
				req.emitStreamEvent(
					"error",
					JSON.stringify({ code: "upstream_stream_error", message }),
				);
			}
		} finally {
			reader.releaseLock();
		}
		return { status: res.status, headers: respHeaders, streamed: true };
	}

	const arrayBuf = await res.arrayBuffer();
	const bodyBuf = Buffer.from(arrayBuf);
	if (contentType.includes("application/json") && bodyBuf.byteLength <= MAX_RPC_CHUNK_BYTES) {
		try {
			return {
				status: res.status,
				headers: respHeaders,
				body: JSON.parse(bodyBuf.toString("utf8")),
				bodyEncoding: "json",
			};
		} catch {
			// fall back to raw buffer
		}
	}
	return {
		status: res.status,
		headers: respHeaders,
		body: bodyBuf,
		bodyEncoding: "base64",
	};
}

export type RelayClientState =
	| "connecting"
	| "connected"
	| "reconnecting"
	| "draining"
	| "closed";

export type EndpointValidatorFn = (
	endpoint: string,
) => Promise<{ ok: true } | { ok: false; reason: string }>;

export interface RelayRpcInvocation {
	requestId: string;
	method: string;
	path: string;
	headers: Record<string, string>;
	body?: Buffer;
	token: string;
	stream?: boolean;
	signal: AbortSignal;
	emitStreamEvent: (event: RpcStreamEventType, data: unknown) => void;
}

export interface RelayRpcResult {
	status: number;
	headers?: Record<string, string>;
	body?: Buffer | unknown;
	bodyEncoding?: "json" | "base64";
	streamed?: boolean;
}

export type RelayRpcHandler = (
	req: RelayRpcInvocation,
) => Promise<RelayRpcResult>;

export interface RelayBridgeClientOptions {
	accountId?: string;
	accountToken?: string;
	lastEpoch?: number;
	role?: "master" | "standby" | "auto";
	deviceName?: string;
	platform?: string;
	localUrls?: string[];
	autoStandbyOnConflict?: boolean;
	takeover?: boolean;
	takeoverProof?: string;
	heartbeatIntervalMs?: number;
	onFenced?: (reason: string) => void;
	nowMonoMs?: () => number;
	nowWallMs?: () => number;
	relayUrl: string;
	bridgeId?: string;
	identity?: BridgeIdentity;
	pairingStore: PairingStore;
	executionManager: ExecutionManager;
	turnHooks?: TurnMemoryHooks;
	workspaceAllow?: string[];
	requireApproval?: boolean;
	approvalCoordinator?: BridgeApprovalCoordinator;
	pairingCode?: string;
	pairingCodeHash?: string;
	localBaseUrl?: string;
	localPort?: number;
	directCandidatesProvider?: () => DirectCandidate[];
	onP2pSignal?: (frame: P2pSignalingFrame) => void | Promise<void>;
	rpcHandler?: RelayRpcHandler;
	maxRpcPayloadBytes?: number;
	validateEndpoint?: EndpointValidatorFn;
	reconnectDelayMs?: number;
	heartbeatMs?: number;
	webSocketFactory?: (url: string) => WebSocket;
	onStateChange?: (state: RelayClientState) => void;
}

export interface RelayBridgeClientHandle {
 assertActiveMasterLease: () => void;
	getMasterLeaseStatus: () => ReturnType<MasterLeaseClientTracker["getStatusSnapshot"]> | null;
	readonly bridgeId: string;
	readonly identity: BridgeIdentity;
	readonly ready: Promise<{ bridgeId: string; sessionId: string }>;
	isConnected: () => boolean;
	updatePairingCode: (pairingCode: string) => void;
	sendP2pSignal: (frame: P2pSignalingFrame) => boolean;
	publishDirectCandidates: (sessionId: string, stunUrls?: string[]) => boolean;
	getState: () => RelayClientState;
	setLocalBaseUrl: (url: string) => void;
	bindAccount: (binding: { accountToken: string; deviceName?: string; platform?: string }) => void;
	unbindAccount: () => void;
	isAccountBound: () => boolean;
	getVerifiedAccountId: () => string | null;
	reconnectNow: () => void;
	stopAccepting: () => void;
	beginDrain: () => void;
	inFlightCount: () => number;
	abortInFlight: () => void;
	close: (options?: { abortActive?: boolean }) => Promise<void>;
}

const DEFAULT_RECONNECT_DELAY_MS = 1_000;
const MAX_RECONNECT_DELAY_MS = 30_000;
const DEFAULT_HEARTBEAT_MS = 25_000;

function isLoopbackHostname(hostname: string): boolean {
	const normalized = hostname.trim().toLowerCase().replace(/^\[|\]$/g, "");
	return (
		normalized === "127.0.0.1" ||
		normalized === "localhost" ||
		normalized === "::1"
	);
}

/**
 * [§3.2, §9 Phase 3] Enforce `wss://` for all remote relay connections.
 * Plaintext `ws://` is strictly limited to loopback (`127.0.0.1`, `localhost`, `[::1]`) for local testing.
 */
export function validateRelayUrl(
	rawUrl: string,
): { ok: true; url: URL } | { ok: false; reason: string } {
	if (!rawUrl || typeof rawUrl !== "string") {
		return { ok: false, reason: "Missing relayUrl" };
	}
	let parsed: URL;
	try {
		parsed = new URL(rawUrl);
	} catch {
		return { ok: false, reason: `Invalid relayUrl: ${rawUrl}` };
	}

	if (parsed.username || parsed.password) {
		return { ok: false, reason: "Credentials in relayUrl are forbidden" };
	}

	if (parsed.protocol === "wss:") {
		return { ok: true, url: parsed };
	}

	if (parsed.protocol === "ws:") {
		if (isLoopbackHostname(parsed.hostname)) {
			return { ok: true, url: parsed };
		}
		return {
			ok: false,
			reason: `Remote relay URL must use wss:// (plaintext ws:// is forbidden for non-loopback host '${parsed.hostname}')`,
		};
	}

	return {
		ok: false,
		reason: `Unsupported relay URL scheme '${parsed.protocol}'; use wss://`,
	};
}

function buildBridgeWebSocketUrl(baseUrl: URL, bridgeId: string): string {
	const target = new URL(baseUrl.toString());
	if (!target.pathname.endsWith("/relay/bridge")) {
		const trimmed = target.pathname.replace(/\/+$/, "");
		target.pathname = `${trimmed}/relay/bridge`;
	}
	target.searchParams.set("bridgeId", bridgeId);
	return target.toString();
}

function isPublicRpcPath(reqPath: string): boolean {
	const pathname = reqPath.split("?")[0];
	return pathname === "/health" || pathname === "/v1/health";
}

function encodeInlineRpcBody(frame: RpcRequestFrame): Buffer | undefined {
	if (frame.body === undefined) return undefined;
	if (frame.bodyEncoding === "base64" && typeof frame.body === "string") {
		return Buffer.from(frame.body, "base64");
	}
	if (typeof frame.body === "string") {
		return Buffer.from(frame.body, "utf8");
	}
	return Buffer.from(JSON.stringify(frame.body), "utf8");
}

/**
 * Outbound WSS relay bridge client [§2.2, §2.3].
 * Connects outbound from user PC `naia-bridge` to the relay server,
 * authenticates via Ed25519 challenge-response, handles local PairingStore verification,
 * ExecutionManager streaming, and <=64KB chunked generic RPC tunneling.
 */
export function createRelayBridgeClient(
	options: RelayBridgeClientOptions,
): RelayBridgeClientHandle {
	let localBaseUrl = options.localBaseUrl;
	const urlCheck = validateRelayUrl(options.relayUrl);
	if (!urlCheck.ok) {
		throw new Error(urlCheck.reason);
	}

	const identity = options.identity ?? generateBridgeIdentity();
	const bridgeId = options.bridgeId ?? identity.bridgeId;
	if (!validateBridgeId(bridgeId)) {
		throw new Error(`Invalid bridgeId: ${bridgeId}`);
	}

	const wsUrl = buildBridgeWebSocketUrl(urlCheck.url, bridgeId);
	const baseReconnectDelayMs = options.reconnectDelayMs ?? DEFAULT_RECONNECT_DELAY_MS;
	const heartbeatMs = options.heartbeatMs ?? DEFAULT_HEARTBEAT_MS;
	const maxRpcPayloadBytes = options.maxRpcPayloadBytes ?? MAX_RPC_PAYLOAD_BYTES;
	const wsFactory = options.webSocketFactory ?? ((url: string) => new WebSocket(url));

	let pairingCodeHash =
		options.pairingCode !== undefined
			? hashPairingCode(options.pairingCode)
			: options.pairingCodeHash ??
				options.pairingStore.getActiveCodeHashHex() ??
				hashPairingCode(crypto.randomBytes(16).toString("hex"));
	let pairingCodeHashAlg: PairingCodeHashAlg | undefined =
		pairingCodeHash.length === 128
			? "sha512"
			: pairingCodeHash.length === 64
				? "sha256"
				: undefined;

	let ws: WebSocket | null = null;
	let closed = false;
	let draining = false;
	let forceAborted = false;
	let pendingBeforeTurnCount = 0;
	let state: RelayClientState = "connecting";
	let connected = false;
	let reconnectAttempt = 0;
	let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
	let heartbeatTimer: ReturnType<typeof setInterval> | null = null;
	let leaseTimer: ReturnType<typeof setInterval> | null = null;
	let lastKnownEpoch = options.lastEpoch ?? 0;
	let fencedFromMaster = false;
	let currentAccountToken: string | undefined = options.accountToken;
	let currentDeviceName: string | undefined = options.deviceName;
	let currentPlatform: string | undefined = options.platform;
	let currentRequestedRole: "master" | "standby" | "auto" | undefined =
		options.role ?? (options.accountToken ? "auto" : undefined);
	let verifiedAccountId: string | null = options.accountId ?? null;
	let currentRole: "master" | "standby" = options.role === "standby" ? "standby" : "master";
	let leaseSequence = 0;
	let registrationTime: { mono: number; wall: number; seq: number } | undefined;
	let trackerClockOverride: { mono: number; wall: number } | undefined;
	const mono = options.nowMonoMs ?? (() => performance.now());
	const wall = options.nowWallMs ?? Date.now;
	function createTracker(accountId: string, role: "master" | "standby"): MasterLeaseClientTracker {
		return new MasterLeaseClientTracker({
			role,
			accountId,
			onFenced: (reason) => {
				stopLeaseTimer();
				for (const ctrl of activeRpcAborts.values()) ctrl.abort();
				options.executionManager.abortAll();
				options.onFenced?.(reason);
			},
			nowMonoMs: () => trackerClockOverride?.mono ?? mono(),
			nowWallMs: () => trackerClockOverride?.wall ?? wall(),
		});
	}
	let tracker: MasterLeaseClientTracker | null =
		options.accountId === undefined ? null : createTracker(options.accountId, currentRole);
	function stopLeaseTimer(): void { if (leaseTimer !== null) clearInterval(leaseTimer); leaseTimer = null; }

	const pendingChunkedRpc = new Map<string, RpcRequestFrame>();
	const rpcReassembler = new RpcChunkReassembler({
		maxChunkBytes: MAX_RPC_CHUNK_BYTES,
		maxTotalBytes: maxRpcPayloadBytes,
	});
	const activeRpcAborts = new Map<string, AbortController>();

	let resolveReady!: (value: { bridgeId: string; sessionId: string }) => void;
	let rejectReady!: (reason?: unknown) => void;
	let readySettled = false;

	const ready = new Promise<{ bridgeId: string; sessionId: string }>(
		(resolve, reject) => {
			resolveReady = (v) => {
				if (readySettled) return;
				readySettled = true;
				resolve(v);
			};
			rejectReady = (err) => {
				if (readySettled) return;
				readySettled = true;
				reject(err);
			};
		},
	);

	function emitState(next: RelayClientState): void {
		state = next;
		options.onStateChange?.(next);
	}

	function sendFrame(frame: RelayFrame): void {
		if (!ws || ws.readyState !== WebSocket.OPEN) return;
		ws.send(JSON.stringify(frame));
	}

	function resolveDirectCandidates(): DirectCandidate[] {
		if (options.directCandidatesProvider) {
			return options.directCandidatesProvider();
		}
		if (options.localPort !== undefined) {
			return collectDirectUpgradeCandidates({ port: options.localPort });
		}
		if (localBaseUrl) {
			try {
				const parsed = new URL(localBaseUrl);
				const scheme = parsed.protocol === "https:" ? "https" : "http";
				const port = parsed.port
					? Number(parsed.port)
					: scheme === "https"
						? 443
						: 80;
				if (Number.isInteger(port) && port >= 1 && port <= 65535) {
					return collectDirectUpgradeCandidates({ port, scheme });
				}
			} catch {
				// ignore invalid localBaseUrl
			}
		}
		return [];
	}

	function sendP2pSignal(frame: P2pSignalingFrame): boolean {
		if (closed || !connected || !ws || ws.readyState !== WebSocket.OPEN) {
			return false;
		}
		if (!frame || typeof frame !== "object" || Array.isArray(frame)) {
			return false;
		}
		let serialized: string;
		try {
			serialized = JSON.stringify(frame);
		} catch {
			return false;
		}
		if (Buffer.byteLength(serialized, "utf8") > MAX_P2P_SIGNALING_BYTES) {
			return false;
		}
		const parsed = parseP2pSignalingFrame(serialized, MAX_P2P_SIGNALING_BYTES);
		if (!parsed.ok) {
			return false;
		}
		const normalizedJson = JSON.stringify(parsed.frame);
		if (Buffer.byteLength(normalizedJson, "utf8") > MAX_P2P_SIGNALING_BYTES) {
			return false;
		}
		try {
			ws.send(normalizedJson);
			return true;
		} catch {
			return false;
		}
	}

	function publishDirectCandidates(
		sessionId: string,
		stunUrls?: string[],
	): boolean {
		if (closed || !connected || !ws || ws.readyState !== WebSocket.OPEN) {
			return false;
		}
		if (!validateP2pSessionId(sessionId)) {
			return false;
		}
		if (
			stunUrls !== undefined &&
			(!Array.isArray(stunUrls) || !stunUrls.every((u) => validateStunUrl(u)))
		) {
			return false;
		}
		let candidates: DirectCandidate[];
		try {
			candidates = resolveDirectCandidates();
		} catch {
			return false;
		}
		const masterEpoch = Math.max(0, tracker?.masterEpoch ?? lastKnownEpoch);
		const frame: P2pCandidatesFrame = {
			type: "p2p_candidates",
			sessionId,
			bridgeId,
			publicKey: identity.publicKey,
			alg: identity.alg,
			masterEpoch,
			candidates,
			...(stunUrls !== undefined ? { stunUrls } : {}),
		};
		return sendP2pSignal(frame);
	}

	function stopHeartbeat(): void {
		if (heartbeatTimer !== null) {
			clearInterval(heartbeatTimer);
			heartbeatTimer = null;
		}
	}

	function startHeartbeat(): void {
		stopHeartbeat();
		if (heartbeatMs <= 0) return;
		heartbeatTimer = setInterval(() => {
			if (ws && ws.readyState === WebSocket.OPEN) {
				sendFrame({ type: "ping", ts: Date.now() });
			}
		}, heartbeatMs);
		heartbeatTimer.unref?.();
	}

	function scheduleReconnect(): void {
		if (fencedFromMaster) { emitState("closed"); return; }
		if (closed || draining) return;
		emitState("reconnecting");
		const delay = Math.min(
			baseReconnectDelayMs * 2 ** reconnectAttempt,
			MAX_RECONNECT_DELAY_MS,
		);
		reconnectAttempt += 1;
		reconnectTimer = setTimeout(() => {
			reconnectTimer = null;
			if (!closed && !draining) {
				connect();
			}
		}, delay);
		reconnectTimer.unref?.();
	}

	function sendRpcResponsePayload(
		requestId: string,
		status: number,
		headers: Record<string, string> | undefined,
		body: Buffer | unknown,
		preferredEncoding?: "json" | "base64",
	): void {
		if (body === undefined) {
			sendFrame({
				type: "rpc_response",
				requestId,
				status,
				...(headers ? { headers } : {}),
			});
			return;
		}

		const isBuf = Buffer.isBuffer(body);
		const rawBytes = isBuf
			? body
			: typeof body === "string"
				? Buffer.from(body, "utf8")
				: Buffer.from(JSON.stringify(body), "utf8");

		if (rawBytes.byteLength > maxRpcPayloadBytes) {
			sendFrame({
				type: "rpc_response",
				requestId,
				status: 413,
				body: {
					error: "payload_too_large",
					message: `RPC response exceeds maximum size of ${maxRpcPayloadBytes} bytes`,
				},
				bodyEncoding: "json",
			});
			return;
		}

		if (rawBytes.byteLength > MAX_RPC_CHUNK_BYTES) {
			const chunks = splitIntoRpcChunks(requestId, rawBytes, "rpc_response_chunk", {
				chunkSize: MAX_RPC_CHUNK_BYTES,
				maxTotalBytes: maxRpcPayloadBytes,
			});
			sendFrame({
				type: "rpc_response",
				requestId,
				status,
				...(headers ? { headers } : {}),
				bodyEncoding: "chunked",
			});
			for (const chunk of chunks) {
				sendFrame(chunk);
			}
			return;
		}

		if (isBuf || preferredEncoding === "base64") {
			sendFrame({
				type: "rpc_response",
				requestId,
				status,
				...(headers ? { headers } : {}),
				body: rawBytes.toString("base64"),
				bodyEncoding: "base64",
			});
			return;
		}

		sendFrame({
			type: "rpc_response",
			requestId,
			status,
			...(headers ? { headers } : {}),
			body,
			bodyEncoding: "json",
		});
	}

	async function executeLocalHttpRpcForClient(req: RelayRpcInvocation): Promise<RelayRpcResult> {
		return executeLocalHttpRpc(req, localBaseUrl);
	}

	async function dispatchRpcRequest(
		frame: RpcRequestFrame,
		bodyBuf?: Buffer,
	): Promise<void> {
		if (tracker && !isPublicRpcPath(frame.path)) {
			if (currentRole === "standby") { sendRpcResponsePayload(frame.requestId, 409, undefined, { error: "standby_bridge_read_only", message: "Standby bridge cannot execute mutating RPC" }, "json"); return; }
			try { tracker.assertActiveMasterLease(); } catch { sendRpcResponsePayload(frame.requestId, 503, undefined, { error: "master_lease_expired", retryable: true, message: "Master lease expired or fenced" }, "json"); return; }
		}
		const controller = new AbortController();
		activeRpcAborts.set(frame.requestId, controller);
		try {
			const invocation: RelayRpcInvocation = {
				requestId: frame.requestId,
				method: frame.method,
				path: frame.path,
				headers: frame.headers ?? {},
				...(bodyBuf !== undefined ? { body: bodyBuf } : {}),
				token: frame.token,
				stream: frame.stream,
				signal: controller.signal,
				emitStreamEvent: (event, data) => {
					sendFrame({
						type: "rpc_chunk",
						requestId: frame.requestId,
						event,
						data,
					});
				},
			};

			const result = options.rpcHandler
				? await options.rpcHandler(invocation)
				: await executeLocalHttpRpcForClient(invocation);
			if (tracker && !isPublicRpcPath(frame.path)) tracker.assertActiveMasterLease();

			if (!result.streamed) {
				sendRpcResponsePayload(
					frame.requestId,
					result.status,
					result.headers,
					result.body,
					result.bodyEncoding,
				);
			}
		} catch (err) {
			if (tracker && !isPublicRpcPath(frame.path) && tracker.state !== "active_master") {
				sendRpcResponsePayload(frame.requestId, 503, undefined, { error: "master_lease_expired", retryable: true, message: "Master lease expired or fenced" }, "json");
				return;
			}
			const aborted = controller.signal.aborted;
			sendRpcResponsePayload(
				frame.requestId,
				aborted ? 499 : 502,
				undefined,
				{
					error: aborted ? "aborted" : "rpc_error",
					message: err instanceof Error ? err.message : String(err),
				},
				"json",
			);
		} finally {
			activeRpcAborts.delete(frame.requestId);
		}
	}

	async function handleIncomingMessage(raw: string): Promise<void> {
		const parsed = parseRelayFrame(raw, MAX_RELAY_FRAME_BYTES);
		if (!parsed.ok) {
			sendFrame({
				type: "chat_error",
				requestId: parsed.requestId ?? "protocol",
				code: parsed.code,
				message: parsed.message,
			});
			return;
		}

		const frame = parsed.frame;
		switch (frame.type) {
			case "bridge_challenge": {
				const signature = signBridgeChallenge(
					identity.privateKeyPem,
					bridgeId,
					frame.nonce,
					frame.ts,
				);
				if (tracker || currentAccountToken) {
					registrationTime = { mono: mono(), wall: wall(), seq: leaseSequence++ };
				}
				const hasAccountBinding = Boolean(currentAccountToken || tracker);
				sendFrame({
					type: "bridge_register",
					bridgeId,
					publicKey: identity.publicKey,
					signature,
					signatureAlg: identity.alg,
					nonce: frame.nonce,
					ts: frame.ts,
					pairingCodeHash,
					...(pairingCodeHashAlg !== undefined ? { pairingCodeHashAlg } : {}),
					protocolVersion: RELAY_PROTOCOL_VERSION,
					...(hasAccountBinding
						? {
								...(currentAccountToken
									? { accountToken: currentAccountToken }
									: { accountId: options.accountId }),
								role: currentRequestedRole ?? (currentAccountToken ? "auto" : "master"),
								takeover: options.takeover,
								takeoverProof: options.takeoverProof,
								heartbeatSeq: registrationTime?.seq,
								...(lastKnownEpoch > 0 ? { lastEpoch: lastKnownEpoch } : {}),
								...(currentDeviceName !== undefined ? { deviceName: currentDeviceName } : {}),
								...(currentPlatform !== undefined ? { platform: currentPlatform } : {}),
								...(options.localUrls !== undefined ? { localUrls: options.localUrls } : {}),
								...(options.autoStandbyOnConflict !== undefined
									? { autoStandbyOnConflict: options.autoStandbyOnConflict }
									: {}),
							}
						: {}),
				});
				break;
			}

			case "bridge_registered": {
				if (frame.accountId !== undefined) {
					verifiedAccountId = frame.accountId;
					if (!tracker) {
						const initialRole = frame.role === "standby" ? "standby" : "master";
						currentRole = initialRole;
						tracker = createTracker(frame.accountId, initialRole);
					}
				}
				if (frame.masterEpoch !== undefined && !tracker) {
					lastKnownEpoch = frame.masterEpoch;
				}
				if (tracker) {
					const previousEpoch = lastKnownEpoch;
					if (frame.masterEpoch !== undefined) lastKnownEpoch = frame.masterEpoch;
					stopLeaseTimer();
					if (frame.role === "standby") {
						currentRole = "standby";
						tracker.setRole("standby");
						tracker.masterEpoch = frame.masterEpoch ?? 0;
						tracker.state = "standby";
					} else if (
						frame.role === "master" &&
						frame.masterEpoch !== undefined &&
						frame.leaseTtlMs !== undefined &&
						frame.serverRemainingMs !== undefined
					) {
						const matchesInitialReg =
							!connected &&
							Boolean(registrationTime && frame.heartbeatSeq === registrationTime.seq);
						const isMidSessionPromotion =
							connected &&
							(currentRole === "standby" || frame.masterEpoch > previousEpoch);
						if (matchesInitialReg || isMidSessionPromotion) {
							const initialRegTime = matchesInitialReg ? registrationTime : undefined;
							currentRole = "master";
							fencedFromMaster = false;
							tracker.setRole("master");
							const ackSeq = matchesInitialReg
								? initialRegTime!.seq
								: leaseSequence++;
							if (matchesInitialReg) {
								trackerClockOverride = initialRegTime;
							}
							try {
								tracker.beginHeartbeat(frame.masterEpoch, ackSeq);
							} finally {
								trackerClockOverride = undefined;
							}
							tracker.handleAck({
								heartbeatSeq: ackSeq,
								masterEpoch: frame.masterEpoch,
								leaseTtlMs: frame.leaseTtlMs,
								serverRemainingMs: frame.serverRemainingMs,
							});
							const activeAccountId = verifiedAccountId ?? options.accountId;
							const interval = options.heartbeatIntervalMs ?? MASTER_LEASE_RENEW_INTERVAL_MS;
							if (interval > 0 && tracker.state === "active_master" && activeAccountId) {
								leaseTimer = setInterval(() => {
									if (!tracker) {
										stopLeaseTimer();
										return;
									}
									try {
										tracker.assertActiveMasterLease();
									} catch {
										stopLeaseTimer();
										return;
									}
									const heartbeatSeq = tracker.beginHeartbeat(
										tracker.masterEpoch,
										leaseSequence++,
									);
									sendFrame({
										type: "master_heartbeat",
										accountId: activeAccountId,
										bridgeId,
										heartbeatSeq,
										masterEpoch: tracker.masterEpoch,
									});
								}, interval);
								leaseTimer.unref?.();
							}
						}
					}
					registrationTime = undefined;
				}
				connected = true;
				reconnectAttempt = 0;
				if (!draining) emitState("connected");
				resolveReady({ bridgeId: frame.bridgeId, sessionId: frame.sessionId });
				break;
			}
			case "heartbeat_ack": if (tracker?.state === "active_master") { try { tracker.assertActiveMasterLease(); tracker.handleAck(frame); } catch { stopLeaseTimer(); } } break;
			case "master_fenced":
				if (tracker && currentRole === "master") fencedFromMaster = true;
				stopLeaseTimer();
				lastKnownEpoch = Math.max(lastKnownEpoch, frame.currentEpoch);
				tracker?.handleServerFenced(frame.currentEpoch, frame.reason);
				for (const ctrl of activeRpcAborts.values()) ctrl.abort();
				break;
			case "master_changed":
				if (tracker && currentRole === "standby" && frame.accountId === (verifiedAccountId ?? options.accountId) && frame.masterEpoch > tracker.masterEpoch) { tracker.masterEpoch = frame.masterEpoch; lastKnownEpoch = Math.max(lastKnownEpoch, frame.masterEpoch); }
				break;
			case "master_release_ack": break;

			case "ping": {
				sendFrame({ type: "pong", ts: frame.ts });
				break;
			}

			case "pong": {
				break;
			}

			case "client_pair": {
				if (frame.authMode === "account_verified") {
					if (!verifiedAccountId || frame.verifiedAccountId !== verifiedAccountId) {
						sendFrame({
							type: "client_pair_result",
							ok: false,
							errorCode: "cross_account_forbidden",
							status: 403,
							...(frame.clientId !== undefined ? { clientId: frame.clientId } : {}),
						});
						break;
					}
					const issued = await options.pairingStore.issueAccountDeviceToken({
						deviceName: frame.deviceName,
						platform: frame.platform,
						accountId: verifiedAccountId,
					});
					sendFrame({
						type: "client_pair_result",
						ok: true,
						token: issued.token,
						expiresAt: issued.expiresAt,
						...(frame.clientId !== undefined ? { clientId: frame.clientId } : {}),
					});
					break;
				}

				const clientIpKey = frame.clientIp
					? `relay-ip:${frame.clientIp}`
					: `relay:${frame.clientId ?? "client"}`;
				const result = await options.pairingStore.exchangeCode(
					frame.code,
					clientIpKey,
					undefined,
					frame.deviceName || frame.platform
						? { deviceName: frame.deviceName, platform: frame.platform }
						: undefined,
				);
				if (result.ok) {
					sendFrame({
						type: "client_pair_result",
						ok: true,
						token: result.token,
						expiresAt: result.expiresAt,
						...(frame.clientId !== undefined ? { clientId: frame.clientId } : {}),
					});
				} else {
					sendFrame({
						type: "client_pair_result",
						ok: false,
						errorCode: result.code,
						status: result.status,
						...(frame.clientId !== undefined ? { clientId: frame.clientId } : {}),
					});
				}
				break;
			}

			case "rpc_request": {
				if (tracker && !isPublicRpcPath(frame.path)) {
					if (currentRole === "standby") { sendRpcResponsePayload(frame.requestId, 409, undefined, { error: "standby_bridge_read_only", message: "Standby bridge cannot execute mutating RPC" }, "json"); return; }
					try { tracker.assertActiveMasterLease(); } catch (err) {
						if (!(err instanceof MasterLeaseExpiredError)) throw err;
						sendRpcResponsePayload(frame.requestId, 503, undefined, { error: "master_lease_expired", retryable: true, message: "Master lease expired or fenced" }, "json"); return;
					}
				}
				if (draining) {
					sendRpcResponsePayload(frame.requestId, 503, undefined, { error: "bridge_draining", retryable: true, message: "Bridge is shutting down" }, "json");
					return;
				}
				if (!isPublicRpcPath(frame.path)) {
					const auth = options.pairingStore.verifyToken(frame.token);
					if (!auth.valid) {
						sendRpcResponsePayload(
							frame.requestId,
							401,
							undefined,
							{ error: "invalid_token", message: "Invalid or expired bearer token" },
							"json",
						);
						return;
					}
				}

				if (frame.bodyEncoding === "chunked") {
					pendingChunkedRpc.set(frame.requestId, frame);
					return;
				}

				const bodyBuf = encodeInlineRpcBody(frame);
				if (bodyBuf && bodyBuf.byteLength > maxRpcPayloadBytes) {
					sendRpcResponsePayload(
						frame.requestId,
						413,
						undefined,
						{ error: "payload_too_large", message: "RPC request payload too large" },
						"json",
					);
					return;
				}
				void dispatchRpcRequest(frame, bodyBuf);
				break;
			}

			case "rpc_request_chunk": {
				if (draining) {
					pendingChunkedRpc.delete(frame.requestId);
					rpcReassembler.abort(frame.requestId);
					sendRpcResponsePayload(frame.requestId, 503, undefined, { error: "bridge_draining", retryable: true, message: "Bridge is shutting down" }, "json");
					return;
				}
				const pending = pendingChunkedRpc.get(frame.requestId);
				if (!pending) {
					rpcReassembler.abort(frame.requestId);
					sendRpcResponsePayload(
						frame.requestId,
						400,
						undefined,
						{
							error: "corrupt_chunk",
							message: "Received rpc_request_chunk without active chunked rpc_request",
						},
						"json",
					);
					return;
				}

				const pushed = rpcReassembler.push(frame);
				if (!pushed.ok) {
					pendingChunkedRpc.delete(frame.requestId);
					sendRpcResponsePayload(
						frame.requestId,
						pushed.status,
						undefined,
						{ error: pushed.code, message: pushed.message },
						"json",
					);
					return;
				}

				if (pushed.done) {
					pendingChunkedRpc.delete(frame.requestId);
					void dispatchRpcRequest(pending, pushed.data);
				}
				break;
			}

			case "rpc_abort": {
				const auth = options.pairingStore.verifyToken(frame.token);
				if (!auth.valid) {
					return;
				}
				pendingChunkedRpc.delete(frame.requestId);
				rpcReassembler.abort(frame.requestId);
				const ctrl = activeRpcAborts.get(frame.requestId);
				if (ctrl) {
					ctrl.abort();
				}
				break;
			}

			case "chat_stream_request": {
				if (tracker) {
					if (currentRole === "standby") { sendFrame({ type: "chat_error", requestId: frame.requestId, code: "standby_bridge_read_only", message: "Standby bridge cannot execute chat turns" }); return; }
					try { tracker.assertActiveMasterLease(); } catch (err) { if (!(err instanceof MasterLeaseExpiredError)) throw err; sendFrame({ type: "chat_error", requestId: frame.requestId, code: "master_lease_expired", message: "Master lease expired or fenced" }); return; }
				}
				if (draining) {
					sendFrame({ type: "chat_error", requestId: frame.requestId, code: "bridge_draining", message: "Bridge is shutting down", retryable: true });
					return;
				}
				pendingBeforeTurnCount++;
				try {
					const auth = options.pairingStore.verifyToken(frame.bearerToken);
					if (!auth.valid) {
						sendFrame({
							type: "chat_error",
							requestId: frame.requestId,
							code: "invalid_token",
							message: "Invalid or expired bearer token",
						});
						return;
					}

					const rawObj = (() => {
						try {
							const parsedRaw = JSON.parse(raw);
							return parsedRaw && typeof parsedRaw === "object" && !Array.isArray(parsedRaw)
								? (parsedRaw as Record<string, unknown>)
								: null;
						} catch {
							return null;
						}
					})();
					const frameRecord = frame as unknown as Record<string, unknown>;
					const disallowed = rejectDisallowedRequestFields(rawObj ?? frameRecord);
					if (disallowed) {
						sendFrame({
							type: "chat_error",
							requestId: frame.requestId,
							code: "disallowed_field",
							message: disallowed,
						});
						return;
					}

					if (frame.endpoint && options.validateEndpoint) {
						const endpointCheck = await options.validateEndpoint(frame.endpoint);
						if (!endpointCheck.ok) {
							sendFrame({
								type: "chat_error",
								requestId: frame.requestId,
								code: "ssrf_blocked",
								message: endpointCheck.reason,
							});
							return;
						}
					}

					const rawSessionId =
						typeof frame.sessionId === "string" ? frame.sessionId.trim() : undefined;
					const sessionId = rawSessionId && rawSessionId.length > 0 ? rawSessionId : undefined;
					if (sessionId !== undefined && !validateSessionId(sessionId)) {
						sendFrame({
							type: "chat_error",
							requestId: frame.requestId,
							code: "invalid_session_id",
							message: "Invalid sessionId format",
						});
						return;
					}
					const autoApprove = frame.autoApprove === true;
					const memoryNamespace =
						typeof frame.memoryNamespace === "string" ? frame.memoryNamespace : undefined;

					const isCliAdapter = frame.adapter !== "local-openai" && frame.adapter !== "ssh";
					const workspaceAllow = options.workspaceAllow ?? [];
					if (isCliAdapter && workspaceAllow.length === 0) {
						sendFrame({
							type: "chat_error",
							requestId: frame.requestId,
							code: "workspace_not_configured",
							message: "No workspace directories are configured (--workspace-allow is required)",
						});
						return;
					}
					if (
						isCliAdapter &&
						!(await options.executionManager.isCliAdapterAvailable(String(frame.adapter)))
					) {
						sendFrame({
							type: "chat_error",
							requestId: frame.requestId,
							code: "adapter_unavailable",
							message: `CLI adapter '${String(frame.adapter)}' is not installed on this device`,
						});
						return;
					}
					const rawCwd =
						frame.cwd !== undefined
							? frame.cwd
							: isCliAdapter
								? workspaceAllow[0]
								: undefined;
					let resolvedCwd: string | undefined;
					if (rawCwd !== undefined) {
						const validatedCwd = validateWorkspaceCwd(rawCwd, workspaceAllow);
						if (!validatedCwd) {
							sendFrame({
								type: "chat_error",
								requestId: frame.requestId,
								code: "invalid_cwd",
								message: "Workspace cwd is not in --workspace-allow",
							});
							return;
						}
						resolvedCwd = validatedCwd;
					}

					if (options.requireApproval === true && autoApprove) {
						const tokenId = auth.tokenId ?? "relay";
						const normalizedMessages = Array.isArray(frame.messages)
							? frame.messages.map((m) => ({
									role: typeof m?.role === "string" ? m.role : "",
									content: typeof m?.content === "string" ? m.content : "",
								}))
							: [];
						const digest = computeApprovalDigest({
							tokenId,
							method: "POST",
							path: "/v1/chat/stream",
							body: {
								adapter: frame.adapter,
								prompt: frame.prompt ?? "",
								messages: normalizedMessages,
								model: frame.model ?? "",
								target: frame.target ?? "",
								endpoint: frame.endpoint ?? "",
								cwd: resolvedCwd ?? "",
								autoApprove: true,
							},
						});
						const approvalToken =
							typeof frame.approvalToken === "string" ? frame.approvalToken.trim() : "";
						const hasGrant = Boolean(
							options.approvalCoordinator &&
								approvalToken &&
								options.approvalCoordinator.consumeApprovalToken(approvalToken, digest),
						);
						if (!hasGrant) {
							sendFrame({
								type: "chat_error",
								requestId: frame.requestId,
								code: "approval_required",
								message:
									"autoApprove requires an approved token when --require-approval is enabled",
							});
							return;
						}
					}

					let prompt = frame.prompt;
					let messages = frame.messages;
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
							console.error("[naia-bridge] relay turnHook failed:", err);
						}
					}

					let extractedSessionId = sessionId;
					let assistantBuffer = "";

					if (forceAborted) {
						sendFrame({ type: "chat_error", requestId: frame.requestId, code: "bridge_draining", message: "Bridge is shutting down", retryable: true });
						return;
					}
					if (tracker) {
						try { tracker.assertActiveMasterLease(); } catch (err) {
							if (!(err instanceof MasterLeaseExpiredError)) throw err;
							sendFrame({ type: "chat_error", requestId: frame.requestId, code: "master_lease_expired", message: "Master lease expired or fenced" });
							return;
						}
					}
					// Message handlers run concurrently; await the turn to track its lifetime.
					await options.executionManager.runChatTurn(
						{
							requestId: frame.requestId,
							adapter: frame.adapter,
							model: frame.model,
							target: frame.target,
							endpoint: frame.endpoint,
							messages,
							prompt,
							cwd: resolvedCwd,
							sessionId,
							autoApprove,
						},
						{
							onStatus: (stage, summary, detail) => {
								sendFrame({
									type: "rpc_chunk",
									requestId: frame.requestId,
									event: "status",
									data: {
										requestId: frame.requestId,
										stage,
										summary,
										...(detail !== undefined ? { detail } : {}),
									},
								});
							},
							onStderr: (text) => {
								sendFrame({
									type: "rpc_chunk",
									requestId: frame.requestId,
									event: "stderr",
									data: {
										requestId: frame.requestId,
										text,
									},
								});
							},
							onSessionId: (sid) => {
								extractedSessionId = sid;
							},
							onDelta: (text) => {
								assistantBuffer += text;
								sendFrame({
									type: "chat_delta",
									requestId: frame.requestId,
									text,
								});
							},
							onDone: () => {
								sendFrame({
									type: "chat_done",
									requestId: frame.requestId,
									...(extractedSessionId ? { sessionId: extractedSessionId } : {}),
								});
								if (options.turnHooks) {
									void options.turnHooks
										.afterTurn({
											userText: originalUserText,
											assistantText: assistantBuffer,
											namespace: memoryNamespace,
											sourcePath: resolvedCwd,
										})
										.catch((err) => {
											console.error("[naia-bridge] relay turnHook failed:", err);
										});
								}
							},
							onError: (code, message) => {
								sendFrame({
									type: "chat_error",
									requestId: frame.requestId,
									code,
									message,
								});
							},
						},
					);
				} finally {
					pendingBeforeTurnCount--;
				}
				break;
			}

			case "chat_abort": {
				const auth = options.pairingStore.verifyToken(frame.bearerToken);
				if (!auth.valid) {
					sendFrame({
						type: "chat_error",
						requestId: frame.requestId,
						code: "invalid_token",
						message: "Invalid or expired bearer token",
					});
					return;
				}
				// [M7] Idempotent abort
				options.executionManager.abort(frame.requestId);
				break;
			}

			case "p2p_candidates":
			case "p2p_offer":
			case "p2p_answer":
			case "p2p_ice_candidate":
			case "p2p_close": {
				const sigParsed = parseP2pSignalingFrame(raw, MAX_P2P_SIGNALING_BYTES);
				if (!sigParsed.ok) {
					return;
				}
				if (options.onP2pSignal) {
					try {
						await options.onP2pSignal(sigParsed.frame);
					} catch {
						// Catch sync/async errors from signaling callback so WS loop never crashes
					}
				}
				break;
			}

			default:
				break;
		}
	}

	function connect(): void {
		if (closed || draining) return;
		emitState("connecting");
		const socket = wsFactory(wsUrl);
		ws = socket;

		socket.addEventListener("open", () => {
			if (closed || ws !== socket) {
				socket.close();
				return;
			}
			// Wait for `bridge_challenge` from relay server before sending signed `bridge_register`
			startHeartbeat();
		});

		socket.addEventListener("message", (event) => {
			if (ws !== socket) return;
			const raw = typeof event.data === "string" ? event.data : String(event.data);
			void handleIncomingMessage(raw);
		});

		socket.addEventListener("close", () => {
			if (ws !== socket) return;
			stopHeartbeat();
			stopLeaseTimer();
			if (tracker?.state === "active_master") tracker.handleServerFenced(tracker.masterEpoch, "relay_disconnected");
			connected = false;
			registrationTime = undefined;
			pendingChunkedRpc.clear();
			rpcReassembler.clear();
			for (const ctrl of activeRpcAborts.values()) {
				ctrl.abort();
			}
			activeRpcAborts.clear();
			if (ws === socket) {
				ws = null;
			}
			if (!closed && !draining) {
				scheduleReconnect();
			}
		});

		socket.addEventListener("error", () => {
			// Close event handles reconnect
		});
	}

	connect();

	const stopAccepting = () => {
		if (closed || draining) return;
		draining = true;
		if (reconnectTimer !== null) clearTimeout(reconnectTimer);
		reconnectTimer = null;
		emitState("draining");
	};
	const reconnectNow = () => {
		if (closed || draining) return;
		if (reconnectTimer !== null) clearTimeout(reconnectTimer);
		reconnectTimer = null;
		reconnectAttempt = 0;
		const previous = ws;
		if (previous) {
			ws = null;
			connected = false;
			registrationTime = undefined;
			stopHeartbeat();
			stopLeaseTimer();
			if (tracker?.state === "active_master") tracker.handleServerFenced(tracker.masterEpoch, "relay_disconnected");
			for (const ctrl of activeRpcAborts.values()) ctrl.abort();
			activeRpcAborts.clear();
			pendingChunkedRpc.clear();
			rpcReassembler.clear();
			previous.close();
		}
		connect();
	};
	return {
		assertActiveMasterLease: () => { if (!tracker) throw new MasterLeaseExpiredError(); tracker.assertActiveMasterLease(); },
		getMasterLeaseStatus: () => tracker?.getStatusSnapshot() ?? null,
		bridgeId,
		identity,
		ready,
		isConnected: () => connected,
		getState: () => state,
		setLocalBaseUrl: (url) => { localBaseUrl = url; },
		bindAccount: (binding) => {
			currentAccountToken = binding.accountToken;
			if (binding.deviceName !== undefined) currentDeviceName = binding.deviceName;
			if (binding.platform !== undefined) currentPlatform = binding.platform;
			verifiedAccountId = null;
			stopLeaseTimer();
			tracker = null;
			currentRole = "standby";
			currentRequestedRole = "auto";
			fencedFromMaster = false;
			reconnectNow();
		},
		unbindAccount: () => {
			currentAccountToken = undefined;
			verifiedAccountId = null;
			currentRequestedRole = undefined;
			stopLeaseTimer();
			tracker = null;
			currentRole = "master";
			fencedFromMaster = false;
			reconnectNow();
		},
		isAccountBound: () => Boolean(currentAccountToken || verifiedAccountId),
		getVerifiedAccountId: () => verifiedAccountId,
		stopAccepting,
		beginDrain: () => stopAccepting(),
		inFlightCount: () => activeRpcAborts.size + pendingBeforeTurnCount,
		abortInFlight: () => {
			forceAborted = true;
			for (const ctrl of activeRpcAborts.values()) ctrl.abort();
		},
		reconnectNow,
		updatePairingCode: (nextCode: string) => {
			pairingCodeHash = hashPairingCode(nextCode);
			pairingCodeHashAlg = "sha512";
			if (connected) {
				sendFrame({
					type: "bridge_pairing_update",
					pairingCodeHash,
					pairingCodeHashAlg,
				});
			}
		},
		sendP2pSignal,
		publishDirectCandidates,
		close: async (closeOptions) => {
			if (closed) return;
			stopLeaseTimer();
			const activeAccountId = verifiedAccountId ?? options.accountId;
			if (tracker?.state === "active_master" && activeAccountId) {
				try { tracker.assertActiveMasterLease(); sendFrame({ type: "master_release", accountId: activeAccountId, bridgeId, masterEpoch: tracker.masterEpoch }); } catch { /* An expired lease must not be released. */ }
			}
			closed = true;
			connected = false;
			emitState("closed");

			if (reconnectTimer !== null) {
				clearTimeout(reconnectTimer);
				reconnectTimer = null;
			}
			stopHeartbeat();
			if (closeOptions?.abortActive !== false) {
				forceAborted = true;
				options.executionManager.abortAll();
				for (const ctrl of activeRpcAborts.values()) ctrl.abort();
			}
			activeRpcAborts.clear();
			pendingChunkedRpc.clear();
			rpcReassembler.clear();

			const currentSocket = ws;
			ws = null;

			if (!readySettled) {
				rejectReady(new Error("Relay bridge client closed before registration"));
			}

			if (
				currentSocket &&
				(currentSocket.readyState === WebSocket.OPEN ||
					currentSocket.readyState === WebSocket.CONNECTING)
			) {
				await new Promise<void>((resolve) => {
					const fallback = setTimeout(resolve, 500);
					fallback.unref?.();
					currentSocket.addEventListener(
						"close",
						() => {
							clearTimeout(fallback);
							resolve();
						},
						{ once: true },
					);
					try {
						currentSocket.close(1000, "Bridge shutting down");
					} catch {
						clearTimeout(fallback);
						resolve();
					}
				});
			}
		},
	};
}
