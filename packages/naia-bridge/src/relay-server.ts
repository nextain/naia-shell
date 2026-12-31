import crypto from "node:crypto";
import http, { type IncomingMessage } from "node:http";
import net from "node:net";
import type { Duplex } from "node:stream";
import {
	DEFAULT_BRIDGE_SIGNATURE_ALG,
	deriveBridgeIdFromPublicKey,
	hashPairingCode,
	isP2pSignalingFrame,
	MAX_P2P_SIGNALING_BYTES,
	MAX_RELAY_FRAME_BYTES,
	type PairingCodeHashAlg,
	parseRelayFrame,
	type RelayFrame,
	validateBridgeId,
	verifyBridgeChallengeSignature,
} from "./relay-protocol.js";
import {
	applyCorsPnaHeaders,
	isLoopbackBindHost,
	validateOriginHeader,
} from "./security.js";
import { AccountMasterLeaseManager, type MasterEpochStore } from "./master-lease.js";
import { AccountMasterRegistry } from "./account-master-registry.js";

const WS_MAGIC_GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";

const OPCODE_CONTINUATION = 0x0;
const OPCODE_TEXT = 0x1;
const OPCODE_BINARY = 0x2;
const OPCODE_CLOSE = 0x8;
const OPCODE_PING = 0x9;
const OPCODE_PONG = 0xa;

const DEFAULT_CHALLENGE_TTL_MS = 30_000;
const DEFAULT_RATE_LIMIT_WINDOW_MS = 60_000;
const DEFAULT_RATE_LIMIT_MAX_PER_IP_BRIDGE = 5;
const DEFAULT_MAX_BRIDGE_PAIR_FAILURES = 5;
const DEFAULT_MAX_CLIENTS_PER_BRIDGE = 8;
const DEFAULT_TRUST_PROXY_CIDRS = ["127.0.0.1/32", "::1/128"];
const DEFAULT_PING_INTERVAL_MS = 30_000;
const DEFAULT_IDLE_TIMEOUT_MS = 300_000;
const DEFAULT_SIGNALING_RATE_LIMIT_WINDOW_MS = 10_000;
const DEFAULT_SIGNALING_RATE_LIMIT_MAX_FRAMES = 60;
const MAX_ACCOUNT_API_BODY_BYTES = 16 * 1024;
const SAFE_HOST_HEADER_RE = /^(?:\[[0-9a-fA-F:]+\]|[a-zA-Z0-9.-]+)(?::\d{1,5})?$/;

export interface VerifiedAccountRequest {
	accountId: string;
}

export interface RelayServerOptions {
	masterLeaseManager?: AccountMasterLeaseManager;
	masterLeaseTtlMs?: number;
	masterEpochStore?: MasterEpochStore;
	verifyTakeoverProof?: (request: { accountId: string; bridgeId: string; role: string; takeover?: boolean; takeoverProof?: string; lastEpoch?: number; heartbeatSeq?: number }) => boolean;
	nowMonoMs?: () => number;
	verifyAccountRequest?: (
		req: IncomingMessage,
	) => Promise<VerifiedAccountRequest | null> | VerifiedAccountRequest | null;
	publicRelayUrl?: string;
	accountRegistry?: AccountMasterRegistry;
	host?: string;
	port?: number;
	extraAllowedOrigins?: string[];
	maxFrameBytes?: number;
	challengeTtlMs?: number;
	rateLimitWindowMs?: number;
	rateLimitMaxPerIpBridge?: number;
	maxBridgePairFailures?: number;
	maxClientsPerBridge?: number;
	trustProxyCidrs?: string[];
	pingIntervalMs?: number;
	idleTimeoutMs?: number;
	signalingRateLimitWindowMs?: number;
	signalingRateLimitMaxFrames?: number;
	maxSignalingFrameBytes?: number;
	now?: () => number;
}

export interface RelayServerMetrics {
	signalingFramesForwarded: number;
	signalingFramesRejected: number;
	dataRelayBytes: number;
}

export interface RelayServerHandle {
	server: http.Server;
	host: string;
	port: number;
	url: string;
	accountRegistry: AccountMasterRegistry;
	activeBridgeCount: () => number;
	activeClientCount: () => number;
	getMetrics: () => RelayServerMetrics;
	close: () => Promise<void>;
}

function isLoopbackHostHeader(hostHeader: string): boolean {
	const lower = hostHeader.trim().toLowerCase();
	if (lower.startsWith("[::1]")) {
		return lower === "[::1]" || lower.startsWith("[::1]:");
	}
	const colonIdx = lower.lastIndexOf(":");
	const hostname = colonIdx >= 0 ? lower.slice(0, colonIdx) : lower;
	return hostname === "127.0.0.1" || hostname === "localhost" || hostname === "::1";
}

function readBoundedJsonBody(
	req: IncomingMessage,
	maxBytes = MAX_ACCOUNT_API_BODY_BYTES,
): Promise<
	| { ok: true; body: Record<string, unknown> }
	| { ok: false; status: 400 | 413; code: string; message: string }
> {
	return new Promise((resolve) => {
		const chunks: Buffer[] = [];
		let totalBytes = 0;
		let settled = false;
		const finish = (
			result:
				| { ok: true; body: Record<string, unknown> }
				| { ok: false; status: 400 | 413; code: string; message: string },
		) => {
			if (settled) return;
			settled = true;
			resolve(result);
		};
		req.on("data", (chunk: Buffer) => {
			if (settled) return;
			totalBytes += chunk.byteLength;
			if (totalBytes > maxBytes) {
				req.resume();
				finish({
					ok: false,
					status: 413,
					code: "payload_too_large",
					message: `Request body exceeds ${maxBytes} bytes`,
				});
				return;
			}
			chunks.push(chunk);
		});
		req.on("end", () => {
			if (settled) return;
			const raw = Buffer.concat(chunks, totalBytes).toString("utf8");
			let parsed: unknown;
			try {
				parsed = JSON.parse(raw);
			} catch {
				finish({
					ok: false,
					status: 400,
					code: "invalid_json",
					message: "Request body must be valid JSON",
				});
				return;
			}
			if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
				finish({
					ok: false,
					status: 400,
					code: "invalid_json",
					message: "Request body must be a JSON object",
				});
				return;
			}
			finish({ ok: true, body: parsed as Record<string, unknown> });
		});
		req.on("error", () => {
			finish({
				ok: false,
				status: 400,
				code: "invalid_request",
				message: "Failed to read request body",
			});
		});
	});
}

function normalizeIp(raw: string | undefined): string {
	if (!raw) return "unknown";
	const trimmed = raw.trim().toLowerCase().replace(/^\[|\]$/g, "");
	const v4Mapped = trimmed.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
	if (v4Mapped) return v4Mapped[1];
	return trimmed || "unknown";
}

function ipv4ToInt(ip: string): number | null {
	const parts = ip.split(".");
	if (parts.length !== 4) return null;
	let out = 0;
	for (const p of parts) {
		const n = Number(p);
		if (!Number.isInteger(n) || n < 0 || n > 255) return null;
		out = ((out << 8) | n) >>> 0;
	}
	return out;
}

function ipMatchesCidr(rawIp: string, cidr: string): boolean {
	const ip = normalizeIp(rawIp);
	const [rawNet, rawPrefix] = cidr.trim().split("/");
	const netIp = normalizeIp(rawNet);
	if (net.isIP(ip) === 4 && net.isIP(netIp) === 4) {
		const ipInt = ipv4ToInt(ip);
		const netInt = ipv4ToInt(netIp);
		if (ipInt === null || netInt === null) return false;
		const prefix = rawPrefix === undefined ? 32 : Number(rawPrefix);
		if (!Number.isInteger(prefix) || prefix < 0 || prefix > 32) return false;
		if (prefix === 0) return true;
		const mask = (0xffffffff << (32 - prefix)) >>> 0;
		return (ipInt & mask) === (netInt & mask);
	}
	if (net.isIP(ip) === 6 && net.isIP(netIp) === 6) {
		const prefix = rawPrefix === undefined ? 128 : Number(rawPrefix);
		if (prefix === 128) return ip === netIp;
		if (prefix === 0) return true;
	}
	return ip === netIp;
}

function isTrustedProxy(ip: string, trustedCidrs: string[]): boolean {
	return trustedCidrs.some((cidr) => ipMatchesCidr(ip, cidr));
}

function extractClientIp(req: IncomingMessage, trustedCidrs: string[]): string {
	const remoteIp = normalizeIp(req.socket.remoteAddress);
	if (!isTrustedProxy(remoteIp, trustedCidrs)) {
		return remoteIp;
	}
	const xRealIp = req.headers["x-real-ip"];
	if (typeof xRealIp === "string" && xRealIp.trim().length > 0) {
		const candidate = normalizeIp(xRealIp);
		if (net.isIP(candidate) !== 0) {
			return candidate;
		}
	}
	const xff = req.headers["x-forwarded-for"];
	if (typeof xff === "string" && xff.trim().length > 0) {
		const parts = xff
			.split(",")
			.map((s) => normalizeIp(s))
			.filter((s) => net.isIP(s) !== 0);
		for (let i = parts.length - 1; i >= 0; i--) {
			if (!isTrustedProxy(parts[i], trustedCidrs)) {
				return parts[i];
			}
		}
		if (parts.length > 0) {
			return parts[0];
		}
	}
	return remoteIp;
}

function constantTimeEqualHex(a: string, b: string): boolean {
	if (a.length !== b.length) return false;
	const bufA = Buffer.from(a, "hex");
	const bufB = Buffer.from(b, "hex");
	if (bufA.length !== bufB.length || bufA.length === 0) return false;
	return crypto.timingSafeEqual(bufA, bufB);
}

function encodeWsFrame(opcode: number, payload: Buffer): Buffer {
	const len = payload.length;
	let headerLen = 2;
	if (len >= 126 && len < 65536) {
		headerLen = 4;
	} else if (len >= 65536) {
		headerLen = 10;
	}

	const frame = Buffer.allocUnsafe(headerLen + len);
	frame[0] = 0x80 | (opcode & 0x0f);

	if (len < 126) {
		frame[1] = len;
	} else if (len < 65536) {
		frame[1] = 126;
		frame.writeUInt16BE(len, 2);
	} else {
		frame[1] = 127;
		frame.writeBigUInt64BE(BigInt(len), 2);
	}

	payload.copy(frame, headerLen);
	return frame;
}

class WsConnection {
	private buffer: Buffer<ArrayBufferLike> = Buffer.alloc(0);
	private fragments: Buffer[] = [];
	private fragmentBytes = 0;
	private closed = false;
	private lastActivityAt: number;

	constructor(
		private readonly socket: Duplex,
		private readonly maxFrameBytes: number,
		private readonly handlers: {
			onMessage: (text: string) => void;
			onClose: () => void;
		},
		initialHead?: Buffer,
		private readonly nowFn: () => number = () => Date.now(),
	) {
		this.lastActivityAt = this.nowFn();
		this.socket.on("data", (chunk: Buffer) => this.handleData(chunk));
		this.socket.on("close", () => this.markClosed());
		this.socket.on("error", () => this.markClosed());
		if (initialHead && initialHead.length > 0) {
			this.handleData(initialHead);
		}
	}

	getLastActivityAt(): number {
		return this.lastActivityAt;
	}

	touchActivity(): void {
		this.lastActivityAt = this.nowFn();
	}

	isOpen(): boolean {
		return !this.closed && !this.socket.destroyed && this.socket.writable;
	}

	sendJson(frame: RelayFrame): void {
		this.sendText(JSON.stringify(frame));
	}

	sendText(text: string): void {
		if (!this.isOpen()) return;
		const payload = Buffer.from(text, "utf8");
		this.socket.write(encodeWsFrame(OPCODE_TEXT, payload));
	}

	close(code = 1000, reason = ""): void {
		if (this.closed) return;
		this.closed = true;
		if (!this.socket.destroyed && this.socket.writable) {
			const reasonBuf = Buffer.from(reason, "utf8").subarray(0, 123);
			const payload = Buffer.allocUnsafe(2 + reasonBuf.length);
			payload.writeUInt16BE(code, 0);
			reasonBuf.copy(payload, 2);
			try {
				this.socket.write(encodeWsFrame(OPCODE_CLOSE, payload));
				this.socket.end();
			} catch {
				this.socket.destroy();
			}
		}
		this.handlers.onClose();
	}

	private markClosed(): void {
		if (this.closed) return;
		this.closed = true;
		this.handlers.onClose();
	}

	private handleData(chunk: Buffer): void {
		if (this.closed) return;
		this.buffer = this.buffer.length === 0 ? chunk : Buffer.concat([this.buffer, chunk]);

		while (!this.closed && this.buffer.length >= 2) {
			const b0 = this.buffer[0];
			const b1 = this.buffer[1];
			const fin = (b0 & 0x80) !== 0;
			const rsv = b0 & 0x70;
			const opcode = b0 & 0x0f;
			const masked = (b1 & 0x80) !== 0;
			let payloadLen = b1 & 0x7f;
			let offset = 2;

			if (rsv !== 0 || !masked) {
				this.close(1002, "Protocol error");
				return;
			}

			if (payloadLen === 126) {
				if (this.buffer.length < 4) return;
				payloadLen = this.buffer.readUInt16BE(2);
				offset = 4;
			} else if (payloadLen === 127) {
				if (this.buffer.length < 10) return;
				const bigLen = this.buffer.readBigUInt64BE(2);
				if (bigLen > BigInt(this.maxFrameBytes)) {
					this.close(1009, "Message too big");
					return;
				}
				payloadLen = Number(bigLen);
				offset = 10;
			}

			const isControl = (opcode & 0x08) !== 0;
			if (isControl && (!fin || payloadLen > 125)) {
				this.close(1002, "Invalid control frame");
				return;
			}

			if (!isControl && payloadLen + this.fragmentBytes > this.maxFrameBytes) {
				this.close(1009, "Message too big");
				return;
			}

			const frameTotalLen = offset + 4 + payloadLen;
			if (this.buffer.length < frameTotalLen) {
				return;
			}

			const maskKey = this.buffer.subarray(offset, offset + 4);
			const maskedPayload = this.buffer.subarray(offset + 4, frameTotalLen);
			this.buffer = this.buffer.subarray(frameTotalLen);

			const unmasked = Buffer.allocUnsafe(payloadLen);
			for (let i = 0; i < payloadLen; i++) {
				unmasked[i] = maskedPayload[i] ^ maskKey[i & 3];
			}

			if (opcode === OPCODE_PING) {
				this.touchActivity();
				if (this.isOpen()) {
					this.socket.write(encodeWsFrame(OPCODE_PONG, unmasked));
				}
				continue;
			}
			if (opcode === OPCODE_PONG) {
				this.touchActivity();
				continue;
			}
			if (opcode === OPCODE_CLOSE) {
				this.close(1000, "Normal closure");
				return;
			}
			if (opcode === OPCODE_BINARY) {
				this.close(1003, "Binary frames are unsupported");
				return;
			}
			if (opcode !== OPCODE_TEXT && opcode !== OPCODE_CONTINUATION) {
				this.close(1002, "Unsupported opcode");
				return;
			}

			if (opcode === OPCODE_TEXT && this.fragments.length > 0) {
				this.close(1002, "Unexpected text frame during fragmentation");
				return;
			}
			if (opcode === OPCODE_CONTINUATION && this.fragments.length === 0) {
				this.close(1002, "Unexpected continuation frame");
				return;
			}

			this.fragments.push(unmasked);
			this.fragmentBytes += unmasked.length;

			if (fin) {
				const fullPayload =
					this.fragments.length === 1
						? this.fragments[0]
						: Buffer.concat(this.fragments);
				this.fragments = [];
				this.fragmentBytes = 0;
				this.touchActivity();
				this.handlers.onMessage(fullPayload.toString("utf8"));
			}
		}
	}
}

interface BridgeEntry {
	accountId?: string;
	role?: string;
	masterEpoch?: number;
	bridgeId: string;
	sessionId: string;
	conn: WsConnection;
	registered: boolean;
	publicKey: string;
	pairingCodeHash: string;
	pairingCodeHashAlg: PairingCodeHashAlg;
}

interface BridgePairSecurityState {
	pairingCodeHash: string;
	consecutiveFailures: number;
	lockedOut: boolean;
}

interface ClientEntry {
	clientId: string;
	bridgeId: string;
	accountId?: string;
	clientIp: string;
	conn: WsConnection;
	requestIds: Set<string>;
	p2pSessionKeys: Set<string>;
}

interface PendingRequestRoute {
	clientId: string;
	kind: "chat" | "rpc";
}

function rejectHttpUpgrade(socket: Duplex, statusCode: number, reason: string): void {
	if (!socket.destroyed && socket.writable) {
		socket.write(
			`HTTP/1.1 ${statusCode} ${reason}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`,
		);
	}
	socket.destroy();
}

/**
 * Lightweight, zero-dependency RFC 6455 stateless WSS/WS relay server [§2.2, §2.3].
 * Enforces Ed25519 challenge-response ownership, pairingCodeHash verification,
 * sliding-window rate limiting, and <=64KB chunked RPC routing in memory only.
 */
export async function createRelayServer(
	options: RelayServerOptions = {},
): Promise<RelayServerHandle> {
	const bindHost = options.host ?? "127.0.0.1";
	const requestedPort = options.port ?? 0;
	const extraAllowedOrigins = options.extraAllowedOrigins ?? [];
	const maxFrameBytes = options.maxFrameBytes ?? MAX_RELAY_FRAME_BYTES;
	const challengeTtlMs = options.challengeTtlMs ?? DEFAULT_CHALLENGE_TTL_MS;
	const rateLimitWindowMs = options.rateLimitWindowMs ?? DEFAULT_RATE_LIMIT_WINDOW_MS;
	const rateLimitMaxPerIpBridge =
		options.rateLimitMaxPerIpBridge ?? DEFAULT_RATE_LIMIT_MAX_PER_IP_BRIDGE;
	const maxBridgePairFailures =
		options.maxBridgePairFailures ?? DEFAULT_MAX_BRIDGE_PAIR_FAILURES;
	const maxClientsPerBridge =
		options.maxClientsPerBridge ?? DEFAULT_MAX_CLIENTS_PER_BRIDGE;
	const trustProxyCidrs = options.trustProxyCidrs ?? DEFAULT_TRUST_PROXY_CIDRS;
	const pingIntervalMs = options.pingIntervalMs ?? DEFAULT_PING_INTERVAL_MS;
	const idleTimeoutMs = options.idleTimeoutMs ?? DEFAULT_IDLE_TIMEOUT_MS;
	const signalingRateLimitWindowMs =
		options.signalingRateLimitWindowMs ?? DEFAULT_SIGNALING_RATE_LIMIT_WINDOW_MS;
	const signalingRateLimitMaxFrames =
		options.signalingRateLimitMaxFrames ?? DEFAULT_SIGNALING_RATE_LIMIT_MAX_FRAMES;
	const maxSignalingFrameBytes = Math.min(
		options.maxSignalingFrameBytes ?? MAX_P2P_SIGNALING_BYTES,
		MAX_P2P_SIGNALING_BYTES,
	);
	const nowFn = options.now ?? (() => Date.now());
	const leaseManager = options.masterLeaseManager ?? new AccountMasterLeaseManager({ nowMonoMs: options.nowMonoMs, leaseTtlMs: options.masterLeaseTtlMs, epochStore: options.masterEpochStore, verifyTakeoverProof: options.verifyTakeoverProof });
	const accountRegistry = options.accountRegistry ?? new AccountMasterRegistry({ now: nowFn });
	const configuredPublicRelayUrl =
		typeof options.publicRelayUrl === "string" && options.publicRelayUrl.trim().length > 0
			? options.publicRelayUrl.trim().replace(/\/+$/, "")
			: undefined;
	let actualPort = requestedPort;
	const formattedHost = bindHost.includes(":") ? `[${bindHost}]` : bindHost;

	function resolvePublicRelayUrl(req: IncomingMessage): string {
		if (configuredPublicRelayUrl) {
			return configuredPublicRelayUrl;
		}
		const rawHost = typeof req.headers.host === "string" ? req.headers.host.trim() : "";
		if (rawHost && SAFE_HOST_HEADER_RE.test(rawHost)) {
			const scheme = isLoopbackHostHeader(rawHost) ? "ws" : "wss";
			return `${scheme}://${rawHost}`;
		}
		const fallbackScheme = isLoopbackBindHost(bindHost) ? "ws" : "wss";
		return `${fallbackScheme}://${formattedHost}:${actualPort}`;
	}

	function sendJsonResponse(
		res: http.ServerResponse,
		statusCode: number,
		payload: unknown,
	): void {
		res.writeHead(statusCode, {
			"Content-Type": "application/json; charset=utf-8",
			"Cache-Control": "no-store",
		});
		res.end(JSON.stringify(payload));
	}

	async function verifyAccountToken(token: string): Promise<string | null> {
		if (!options.verifyAccountRequest) return null;
		if (
			typeof token !== "string" ||
			token.length === 0 ||
			token.length > 4096 ||
			!/^[\x21-\x7e]+$/.test(token)
		) {
			return null;
		}
		try {
			const syntheticReq = {
				headers: {
					authorization: `Bearer ${token}`,
				},
			} as IncomingMessage;
			const verified = await options.verifyAccountRequest(syntheticReq);
			if (
				!verified ||
				typeof verified.accountId !== "string" ||
				verified.accountId.trim().length === 0 ||
				verified.accountId.length > 128
			) {
				return null;
			}
			return verified.accountId.trim();
		} catch {
			return null;
		}
	}

	async function authenticateAccountRequest(
		req: IncomingMessage,
		res: http.ServerResponse,
	): Promise<string | null> {
		if (!options.verifyAccountRequest) {
			sendJsonResponse(res, 401, {
				error: "unauthorized",
				message: "Account authentication is not configured",
			});
			return null;
		}
		try {
			const verified = await options.verifyAccountRequest(req);
			if (
				!verified ||
				typeof verified.accountId !== "string" ||
				verified.accountId.trim().length === 0 ||
				verified.accountId.length > 128
			) {
				sendJsonResponse(res, 401, {
					error: "unauthorized",
					message: "Unauthorized",
				});
				return null;
			}
			return verified.accountId;
		} catch {
			sendJsonResponse(res, 401, {
				error: "unauthorized",
				message: "Unauthorized",
			});
			return null;
		}
	}

	// Ephemeral in-memory routing and security tables only (zero disk persistence)
	const bridges = new Map<string, BridgeEntry>();
	const bridgeOwners = new Map<string, string>(); // bridgeId -> pinned raw32 base64url Ed25519 pubkey
	const bridgePairStates = new Map<string, BridgePairSecurityState>();
	const pairRateLimits = new Map<string, number[]>(); // `${clientIp}|${bridgeId}` -> timestamps
	const consumedNonces = new Map<string, number>(); // nonce -> expiresAt
	const clients = new Map<string, ClientEntry>();
	const requestToClient = new Map<string, PendingRequestRoute>();
	const p2pSessionToClient = new Map<string, string>(); // `${bridgeId}:${sessionId}` -> clientId
	const allConnections = new Set<WsConnection>();
	const metrics: RelayServerMetrics = {
		signalingFramesForwarded: 0,
		signalingFramesRejected: 0,
		dataRelayBytes: 0,
	};

	function checkSignalingRateLimit(
		timestamps: number[],
		now: number,
	): { allowed: true } | { allowed: false; retryAfterMs: number } {
		const cutoff = now - signalingRateLimitWindowMs;
		while (timestamps.length > 0 && timestamps[0] <= cutoff) {
			timestamps.shift();
		}
		if (timestamps.length >= signalingRateLimitMaxFrames) {
			const retryAfterMs = Math.max(1, timestamps[0] + signalingRateLimitWindowMs - now);
			return { allowed: false, retryAfterMs };
		}
		timestamps.push(now);
		return { allowed: true };
	}

	function pruneConsumedNonces(now: number): void {
		for (const [nonce, exp] of consumedNonces.entries()) {
			if (exp <= now) {
				consumedNonces.delete(nonce);
			}
		}
	}

	function checkAndRecordPairRateLimit(
		clientIp: string,
		bridgeId: string,
		now: number,
	): { allowed: true } | { allowed: false; retryAfterMs: number } {
		const key = `${clientIp}|${bridgeId}`;
		const cutoff = now - rateLimitWindowMs;
		const existing = pairRateLimits.get(key) ?? [];
		const recent = existing.filter((ts) => ts > cutoff);
		if (recent.length >= rateLimitMaxPerIpBridge) {
			pairRateLimits.set(key, recent);
			const retryAfterMs = Math.max(1, recent[0] + rateLimitWindowMs - now);
			return { allowed: false, retryAfterMs };
		}
		recent.push(now);
		pairRateLimits.set(key, recent);
		return { allowed: true };
	}

	function countClientsForBridge(bridgeId: string): number {
		let count = 0;
		for (const client of clients.values()) {
			if (client.bridgeId === bridgeId) count += 1;
		}
		return count;
	}

	const server = http.createServer((req, res) => {
		const rawUrl = req.url ?? "/";
		let pathname = "/";
		try {
			pathname = new URL(rawUrl, "http://localhost").pathname;
		} catch {
			sendJsonResponse(res, 400, { error: "bad_request" });
			return;
		}

		if (req.method === "GET" && (pathname === "/health" || pathname === "/relay/health")) {
			res.writeHead(200, { "Content-Type": "application/json; charset=utf-8" });
			res.end(
				JSON.stringify({
					ok: true,
					service: "naia-relay",
					accountAuthConfigured: Boolean(options.verifyAccountRequest),
					metrics: {
						signalingFramesForwarded: metrics.signalingFramesForwarded,
						dataRelayBytes: metrics.dataRelayBytes,
					},
				}),
			);
			return;
		}

		const isAccountEndpoint =
			pathname === "/v1/account/master-bridge" ||
			pathname === "/v1/account/bridges" ||
			pathname === "/v1/account/master-bridge/promote";

		if (isAccountEndpoint) {
			const originCheck = validateOriginHeader(req.headers.origin, extraAllowedOrigins);
			if (!originCheck.allowed) {
				sendJsonResponse(res, 403, { error: "forbidden_origin" });
				return;
			}
			applyCorsPnaHeaders(res, originCheck.origin);

			if (req.method === "OPTIONS") {
				res.writeHead(204);
				res.end();
				return;
			}

			void (async () => {
				try {
					if (pathname === "/v1/account/master-bridge") {
						if (req.method !== "GET") {
							sendJsonResponse(res, 405, { error: "method_not_allowed" });
							return;
						}
						const accountId = await authenticateAccountRequest(req, res);
						if (!accountId) return;
						const snapshot = accountRegistry.getAccountMasterSnapshot(
							accountId,
							leaseManager,
							resolvePublicRelayUrl(req),
						);
						sendJsonResponse(res, 200, snapshot);
						return;
					}

					if (pathname === "/v1/account/bridges") {
						if (req.method !== "GET") {
							sendJsonResponse(res, 405, { error: "method_not_allowed" });
							return;
						}
						const accountId = await authenticateAccountRequest(req, res);
						if (!accountId) return;
						const snapshot = accountRegistry.getAccountMasterSnapshot(
							accountId,
							leaseManager,
							resolvePublicRelayUrl(req),
						);
						sendJsonResponse(res, 200, {
							accountId: snapshot.accountId,
							bridges: snapshot.bridges,
						});
						return;
					}

					if (pathname === "/v1/account/master-bridge/promote") {
						if (req.method !== "POST") {
							sendJsonResponse(res, 405, { error: "method_not_allowed" });
							return;
						}
						const accountId = await authenticateAccountRequest(req, res);
						if (!accountId) return;

						const parsedBody = await readBoundedJsonBody(req);
						if (!parsedBody.ok) {
							sendJsonResponse(res, parsedBody.status, {
								error: parsedBody.code,
								message: parsedBody.message,
							});
							return;
						}

						const targetBridgeId = parsedBody.body.bridgeId;
						if (!validateBridgeId(targetBridgeId)) {
							sendJsonResponse(res, 400, {
								error: "invalid_bridge_id",
								message: "A valid bridgeId is required",
							});
							return;
						}

						const relayUrl = resolvePublicRelayUrl(req);
						const promoted = accountRegistry.promoteBridge({
							accountId,
							bridgeId: targetBridgeId,
							leaseManager,
							relayUrl,
						});
						if (!promoted.ok) {
							sendJsonResponse(res, promoted.status, {
								error: promoted.code,
								message: promoted.message,
							});
							return;
						}

						// 1. Immediately fence the previous master over live WS if connected.
						if (
							promoted.fencedFrame &&
							promoted.previousBridgeId &&
							promoted.previousBridgeId !== targetBridgeId
						) {
							const prevEntry = bridges.get(promoted.previousBridgeId);
							if (prevEntry && prevEntry.accountId === accountId) {
								prevEntry.role = "standby";
								prevEntry.masterEpoch = promoted.masterEpoch;
								if (prevEntry.conn.isOpen()) {
									prevEntry.conn.sendJson(promoted.fencedFrame);
								}
							}
						}

						// 2. Deliver master registration grant to the newly promoted bridge over live WS.
						const promotedEntry = bridges.get(targetBridgeId);
						if (promotedEntry && promotedEntry.accountId === accountId) {
							promotedEntry.role = "master";
							promotedEntry.masterEpoch = promoted.masterEpoch;
							if (promotedEntry.conn.isOpen()) {
								promotedEntry.conn.sendJson({
									...promoted.registeredFrame,
									bridgeId: targetBridgeId,
									sessionId: promotedEntry.sessionId,
									accountId,
									type: "bridge_registered",
								});
							}
						}

						// 3. Broadcast master_changed to all connected bridges and clients of this account.
						for (const bridgeEntry of bridges.values()) {
							if (bridgeEntry.accountId === accountId && bridgeEntry.conn.isOpen()) {
								bridgeEntry.conn.sendJson(promoted.changedFrame);
							}
						}
						for (const clientEntry of clients.values()) {
							const clientAccount =
								clientEntry.accountId ??
								bridges.get(clientEntry.bridgeId)?.accountId ??
								accountRegistry.getAccountIdForBridge(clientEntry.bridgeId);
							if (clientAccount === accountId && clientEntry.conn.isOpen()) {
								clientEntry.conn.sendJson(promoted.changedFrame);
							}
						}

						sendJsonResponse(res, 200, {
							ok: true,
							...promoted.snapshot,
						});
					}
				} catch {
					if (!res.headersSent) {
						sendJsonResponse(res, 500, { error: "internal_error" });
					}
				}
			})();
			return;
		}

		res.writeHead(426, { "Content-Type": "application/json; charset=utf-8" });
		res.end(JSON.stringify({ error: "upgrade_required" }));
	});

	server.on("upgrade", (req: IncomingMessage, socket: Duplex, head: Buffer) => {
		const rawUrl = req.url ?? "/";
		let parsedUrl: URL;
		try {
			parsedUrl = new URL(rawUrl, "http://localhost");
		} catch {
			rejectHttpUpgrade(socket, 400, "Bad Request");
			return;
		}

		const pathname = parsedUrl.pathname;
		if (pathname !== "/relay/bridge" && pathname !== "/relay/client") {
			rejectHttpUpgrade(socket, 404, "Not Found");
			return;
		}

		const bridgeId = parsedUrl.searchParams.get("bridgeId");
		if (!validateBridgeId(bridgeId)) {
			rejectHttpUpgrade(socket, 400, "Invalid bridgeId");
			return;
		}

		// [H1] Strict Origin whitelist check
		const originCheck = validateOriginHeader(req.headers.origin, extraAllowedOrigins);
		if (!originCheck.allowed) {
			rejectHttpUpgrade(socket, 403, "Forbidden Origin");
			return;
		}

		const upgradeHeader = String(req.headers.upgrade ?? "").toLowerCase();
		const wsKey = req.headers["sec-websocket-key"];
		const wsVersion = req.headers["sec-websocket-version"];
		if (
			upgradeHeader !== "websocket" ||
			typeof wsKey !== "string" ||
			wsKey.trim().length === 0 ||
			wsVersion !== "13"
		) {
			rejectHttpUpgrade(socket, 400, "Bad WebSocket Upgrade");
			return;
		}

		const acceptKey = crypto
			.createHash("sha1")
			.update(`${wsKey.trim()}${WS_MAGIC_GUID}`, "utf8")
			.digest("base64");

		socket.write(
			[
				"HTTP/1.1 101 Switching Protocols",
				"Upgrade: websocket",
				"Connection: Upgrade",
				`Sec-WebSocket-Accept: ${acceptKey}`,
				"",
				"",
			].join("\r\n"),
		);

		const clientIp = extractClientIp(req, trustProxyCidrs);
		if (pathname === "/relay/bridge") {
			handleBridgeConnection(bridgeId, socket, head);
		} else {
			handleClientConnection(bridgeId, clientIp, socket, head);
		}
	});

	function handleBridgeConnection(
		bridgeId: string,
		socket: Duplex,
		head: Buffer,
	): void {
		const sessionId = crypto.randomUUID();
		const challengeNonce = crypto.randomBytes(32).toString("hex");
		const challengeTs = nowFn();
		let challengeUsed = false;
		const signalingTimestamps: number[] = [];

		const entry: BridgeEntry = {
			bridgeId,
			sessionId,
			conn: null as unknown as WsConnection,
			registered: false,
			publicKey: "",
			pairingCodeHash: "",
			pairingCodeHashAlg: "sha512",
		};

		const conn = new WsConnection(
			socket,
			maxFrameBytes,
			{
				onMessage: (raw) => {
					const parsed = parseRelayFrame(raw, maxFrameBytes);
					if (!parsed.ok) {
						if (parsed.code === "frame_too_large") {
							conn.close(1009, "Message too big");
							return;
						}
						if (parsed.code === "signaling_frame_too_large") {
							metrics.signalingFramesRejected += 1;
						}
						conn.sendJson({
							type: "chat_error",
							requestId: parsed.requestId ?? "protocol",
							code: parsed.code,
							message: parsed.message,
						});
						return;
					}

					const frame = parsed.frame;
					if (frame.type === "ping") {
						conn.sendJson({ type: "pong", ts: frame.ts });
						return;
					}
					if (frame.type === "pong") {
						return;
					}

					if (frame.type === "bridge_register") {
						const now = nowFn();
						pruneConsumedNonces(now);

						if (frame.bridgeId !== bridgeId) {
							conn.sendJson({
								type: "chat_error",
								requestId: "register",
								code: "invalid_frame",
								message: "bridgeId mismatch",
							});
							conn.close(1008, "bridgeId mismatch");
							return;
						}

						// [BG-C1] Mandatory Ed25519 challenge-response verification (fail-closed)
						if (
							!frame.publicKey ||
							!frame.signature ||
							!frame.nonce ||
							frame.ts === undefined
						) {
							conn.sendJson({
								type: "chat_error",
								requestId: "register",
								code: "bridge_auth_required",
								message: "Ed25519 challenge-response signature is required",
							});
							conn.close(1008, "bridge_auth_required");
							return;
						}

						if (
							challengeUsed ||
							frame.nonce !== challengeNonce ||
							frame.ts !== challengeTs ||
							consumedNonces.has(frame.nonce)
						) {
							conn.sendJson({
								type: "chat_error",
								requestId: "register",
								code: "challenge_replay",
								message: "Invalid or replayed challenge nonce",
							});
							conn.close(1008, "challenge_replay");
							return;
						}

						if (now - challengeTs > challengeTtlMs || now - challengeTs < -5_000) {
							conn.sendJson({
								type: "chat_error",
								requestId: "register",
								code: "challenge_expired",
								message: "Bridge challenge expired",
							});
							conn.close(1008, "challenge_expired");
							return;
						}

						challengeUsed = true;
						consumedNonces.set(frame.nonce, now + challengeTtlMs);

						// Verify publicKey ownership of bridgeId
						if (bridgeId.startsWith("br_")) {
							let derivedId: string;
							try {
								derivedId = deriveBridgeIdFromPublicKey(frame.publicKey);
							} catch {
								conn.sendJson({
									type: "chat_error",
									requestId: "register",
									code: "invalid_public_key",
									message: "Invalid Ed25519 public key",
								});
								conn.close(1008, "invalid_public_key");
								return;
							}
							if (derivedId !== bridgeId) {
								conn.sendJson({
									type: "chat_error",
									requestId: "register",
									code: "public_key_mismatch",
									message: "publicKey does not derive requested bridgeId",
								});
								conn.close(1008, "public_key_mismatch");
								return;
							}
						} else {
							const pinnedOwner = bridgeOwners.get(bridgeId);
							if (pinnedOwner && pinnedOwner !== frame.publicKey) {
								conn.sendJson({
									type: "chat_error",
									requestId: "register",
									code: "unauthorized_bridge_owner",
									message: "bridgeId is owned by another Ed25519 identity",
								});
								conn.close(1008, "unauthorized_bridge_owner");
								return;
							}
						}

						const sigOk = verifyBridgeChallengeSignature(
							frame.publicKey,
							bridgeId,
							frame.nonce,
							frame.ts,
							frame.signature,
							frame.signatureAlg ?? DEFAULT_BRIDGE_SIGNATURE_ALG,
						);
						if (!sigOk) {
							conn.sendJson({
								type: "chat_error",
								requestId: "register",
								code: "invalid_signature",
								message: "Ed25519 challenge signature verification failed",
							});
							conn.close(1008, "invalid_signature");
							return;
						}

						void (async () => {
							let effectiveAccountId: string | undefined;
							if (options.verifyAccountRequest) {
								if (frame.accountToken !== undefined) {
									const verifiedAccountId = await verifyAccountToken(frame.accountToken);
									if (!verifiedAccountId) {
										conn.sendJson({
											type: "chat_error",
											requestId: "register",
											code: "account_auth_failed",
											message: "Account token verification failed",
										});
										conn.close(1008, "account_auth_failed");
										return;
									}
									effectiveAccountId = verifiedAccountId;
								} else if (frame.accountId !== undefined) {
									// Fail-closed: NEVER trust unverified self-claimed accountId when verifyAccountRequest is configured
									conn.sendJson({
										type: "chat_error",
										requestId: "register",
										code: "account_auth_failed",
										message: "Unverified accountId is rejected; supply accountToken",
									});
									conn.close(1008, "account_auth_failed");
									return;
								}
							} else {
								if (frame.accountToken !== undefined) {
									conn.sendJson({
										type: "chat_error",
										requestId: "register",
										code: "account_auth_failed",
										message: "Account verification is not configured on this relay",
									});
									conn.close(1008, "account_auth_failed");
									return;
								}
								effectiveAccountId = frame.accountId;
							}

							if (!conn.isOpen()) return;

							let reg: ReturnType<AccountMasterLeaseManager["register"]> | undefined;
							if (effectiveAccountId !== undefined) {
								const useAutoStandby =
									frame.role === "auto" ||
									frame.role === undefined ||
									frame.autoRole === true ||
									frame.autoStandbyOnConflict === true;
								if (frame.role === "standby") {
									const regOutcome = accountRegistry.registerBridge({
										accountId: effectiveAccountId,
										bridgeId,
										deviceName: frame.deviceName,
										platform: frame.platform,
										localUrls: frame.localUrls,
										requestedRole: "standby",
										heartbeatSeq: frame.heartbeatSeq,
										leaseManager,
									});
									reg = regOutcome.leaseResult;
								} else if (useAutoStandby) {
									const regOutcome = accountRegistry.registerBridge({
										accountId: effectiveAccountId,
										bridgeId,
										deviceName: frame.deviceName,
										platform: frame.platform,
										localUrls: frame.localUrls,
										requestedRole: "auto",
										takeover: frame.takeover,
										takeoverProof: frame.takeoverProof,
										lastEpoch: frame.lastEpoch,
										heartbeatSeq: frame.heartbeatSeq,
										leaseManager,
									});
									reg = regOutcome.leaseResult;
								} else {
									reg = leaseManager.register({
										accountId: effectiveAccountId,
										bridgeId,
										role: frame.role ?? "master",
										takeover: frame.takeover,
										takeoverProof: frame.takeoverProof,
										lastEpoch: frame.lastEpoch,
										heartbeatSeq: frame.heartbeatSeq,
									});
									if (reg.ok) {
										accountRegistry.recordRegisteredBridge({
											accountId: effectiveAccountId,
											bridgeId,
											deviceName: frame.deviceName,
											platform: frame.platform,
											localUrls: frame.localUrls,
											role: reg.registeredFrame.role,
										});
									}
								}
							}
							if (reg && !reg.ok) {
								if ("fenced" in reg && reg.fenced) conn.sendJson(reg.fenced);
								else conn.sendJson({ type: "chat_error", requestId: "register", code: reg.code, message: reg.code });
								conn.close(1008, reg.code);
								return;
							}
							if (reg && "fencedFrame" in reg && reg.fencedFrame && reg.previousBridgeId) {
								const previous = bridges.get(reg.previousBridgeId);
								if (previous && previous.conn !== conn) { previous.conn.sendJson(reg.fencedFrame); previous.conn.close(1008, "higher_epoch_active"); }
							}
							if (reg) { entry.accountId = effectiveAccountId; entry.role = reg.registeredFrame.role; entry.masterEpoch = reg.registeredFrame.masterEpoch; }
							// Authenticated owner verified: pin owner and register/replace safely
							bridgeOwners.set(bridgeId, frame.publicKey!);
							const hashAlg: PairingCodeHashAlg =
								frame.pairingCodeHashAlg ??
								(frame.pairingCodeHash.length === 128 ? "sha512" : "sha256");

							const prevPairState = bridgePairStates.get(bridgeId);
							if (!prevPairState || prevPairState.pairingCodeHash !== frame.pairingCodeHash) {
								bridgePairStates.set(bridgeId, {
									pairingCodeHash: frame.pairingCodeHash,
									consecutiveFailures: 0,
									lockedOut: false,
								});
							}

							const prev = bridges.get(bridgeId);
							if (prev && prev.conn !== conn) {
								prev.conn.close(1000, "Replaced by authenticated bridge connection");
							}
							entry.publicKey = frame.publicKey!;
							entry.pairingCodeHash = frame.pairingCodeHash;
							entry.pairingCodeHashAlg = hashAlg;
							entry.registered = true;
							bridges.set(bridgeId, entry);
							conn.sendJson({
								bridgeId,
								sessionId,
								...(reg ? { ...reg.registeredFrame, accountId: effectiveAccountId } : {}),
								type: "bridge_registered",
							});
							if (reg && "changedFrame" in reg && reg.changedFrame) {
								for (const other of bridges.values()) if (other !== entry && other.accountId === entry.accountId) other.conn.sendJson(reg.changedFrame);
							}
						})();
						return;
					}

					if (!entry.registered) {
						conn.sendJson({
							type: "chat_error",
							requestId: "register",
							code: "not_registered",
							message: "Bridge must complete Ed25519 bridge_register first",
						});
						return;
					}

					if (frame.type === "master_heartbeat" || frame.type === "master_release") {
						if (frame.bridgeId !== bridgeId || !entry.accountId || frame.accountId !== entry.accountId) { conn.close(1008, "lease_identity_mismatch"); return; }
						if (frame.type === "master_heartbeat") {
							const result = leaseManager.heartbeat(frame);
							if (result.ok) {
								accountRegistry.touchBridge(entry.accountId, bridgeId, "master");
								conn.sendJson(result.ack);
							} else {
								conn.sendJson(result.fenced);
								conn.close(1008, "stale_master_epoch");
							}
						} else {
							const result = leaseManager.release(frame);
							if (result.ok) {
								entry.role = "standby";
								entry.masterEpoch = undefined;
								accountRegistry.touchBridge(entry.accountId, bridgeId, "standby");
								conn.sendJson(result.ack);
							} else {
								conn.sendJson({ type: "chat_error", requestId: "release", code: "stale_master_epoch", message: "stale_master_epoch" });
							}
						}
						return;
					}
					if (frame.type === "bridge_pairing_update") {
						const hashAlg: PairingCodeHashAlg =
							frame.pairingCodeHashAlg ??
							(frame.pairingCodeHash.length === 128 ? "sha512" : "sha256");
						entry.pairingCodeHash = frame.pairingCodeHash;
						entry.pairingCodeHashAlg = hashAlg;
						bridgePairStates.set(bridgeId, {
							pairingCodeHash: frame.pairingCodeHash,
							consecutiveFailures: 0,
							lockedOut: false,
						});
						return;
					}

					if (frame.type === "client_pair_result") {
						if (!frame.clientId) return;
						const client = clients.get(frame.clientId);
						if (client && client.bridgeId === bridgeId && client.conn.isOpen()) {
							const { clientId: _omit, ...clientFrame } = frame;
							client.conn.sendJson(clientFrame);
						}
						return;
					}

					if (isP2pSignalingFrame(frame)) {
						const rawBytes = Buffer.byteLength(raw, "utf8");
						if (rawBytes > maxSignalingFrameBytes) {
							metrics.signalingFramesRejected += 1;
							conn.sendJson({
								type: "chat_error",
								requestId: frame.sessionId,
								code: "signaling_frame_too_large",
								message: `P2P signaling frame exceeds maximum size of ${maxSignalingFrameBytes} bytes`,
							});
							return;
						}

						const rl = checkSignalingRateLimit(signalingTimestamps, nowFn());
						if (!rl.allowed) {
							metrics.signalingFramesRejected += 1;
							conn.sendJson({
								type: "chat_error",
								requestId: frame.sessionId,
								code: "signaling_rate_limited",
								message: `Signaling rate limit exceeded (max ${signalingRateLimitMaxFrames} frames per ${signalingRateLimitWindowMs}ms)`,
								retryable: true,
							});
							return;
						}

						if (frame.bridgeId !== bridgeId) {
							metrics.signalingFramesRejected += 1;
							conn.sendJson({
								type: "chat_error",
								requestId: frame.sessionId,
								code: "cross_bridge_forbidden",
								message: "Signaling frame bridgeId does not match registered bridge",
							});
							return;
						}

						if (frame.type === "p2p_candidates" && frame.publicKey !== entry.publicKey) {
							metrics.signalingFramesRejected += 1;
							conn.sendJson({
								type: "chat_error",
								requestId: frame.sessionId,
								code: "public_key_mismatch",
								message: "p2p_candidates publicKey does not match authenticated bridge identity",
							});
							return;
						}

						const isClientEligible = (client: ClientEntry): boolean =>
							client.bridgeId === bridgeId &&
							client.conn.isOpen() &&
							(entry.accountId === undefined ||
								client.accountId === undefined ||
								client.accountId === entry.accountId);

						const sessionKey = `${bridgeId}:${frame.sessionId}`;
						const boundClientId = p2pSessionToClient.get(sessionKey);
						if (boundClientId) {
							const targetClient = clients.get(boundClientId);
							if (targetClient && isClientEligible(targetClient)) {
								targetClient.conn.sendJson(frame);
								metrics.signalingFramesForwarded += 1;
							}
							if (frame.type === "p2p_close") {
								p2pSessionToClient.delete(sessionKey);
								targetClient?.p2pSessionKeys.delete(sessionKey);
							}
							return;
						}

						if (frame.type === "p2p_candidates") {
							for (const client of clients.values()) {
								if (isClientEligible(client)) {
									client.conn.sendJson(frame);
									metrics.signalingFramesForwarded += 1;
								}
							}
						}
						return;
					}

					if (
						frame.type === "chat_delta" ||
						frame.type === "chat_done" ||
						frame.type === "chat_error"
					) {
						const route = requestToClient.get(frame.requestId);
						if (!route) return;
						const client = clients.get(route.clientId);
						if (client && client.bridgeId === bridgeId && client.conn.isOpen()) {
							client.conn.sendJson(frame);
							if (frame.type !== "chat_error") {
								metrics.dataRelayBytes += Buffer.byteLength(raw, "utf8");
							}
						}
						if (frame.type === "chat_done" || frame.type === "chat_error") {
							requestToClient.delete(frame.requestId);
							client?.requestIds.delete(frame.requestId);
						}
						return;
					}

					if (frame.type === "rpc_response") {
						const route = requestToClient.get(frame.requestId);
						if (!route) return;
						const client = clients.get(route.clientId);
						if (client && client.bridgeId === bridgeId && client.conn.isOpen()) {
							client.conn.sendJson(frame);
							metrics.dataRelayBytes += Buffer.byteLength(raw, "utf8");
						}
						if (frame.bodyEncoding !== "chunked") {
							requestToClient.delete(frame.requestId);
							client?.requestIds.delete(frame.requestId);
						}
						return;
					}

					if (frame.type === "rpc_response_chunk") {
						const route = requestToClient.get(frame.requestId);
						if (!route) return;
						const client = clients.get(route.clientId);
						if (client && client.bridgeId === bridgeId && client.conn.isOpen()) {
							client.conn.sendJson(frame);
							metrics.dataRelayBytes += Buffer.byteLength(raw, "utf8");
						}
						if (frame.eof === true || frame.chunk_index === frame.chunk_total - 1) {
							requestToClient.delete(frame.requestId);
							client?.requestIds.delete(frame.requestId);
						}
						return;
					}

					if (frame.type === "rpc_chunk") {
						const route = requestToClient.get(frame.requestId);
						if (!route) return;
						const client = clients.get(route.clientId);
						if (client && client.bridgeId === bridgeId && client.conn.isOpen()) {
							client.conn.sendJson(frame);
							metrics.dataRelayBytes += Buffer.byteLength(raw, "utf8");
						}
						if (frame.event === "done" || frame.event === "error") {
							requestToClient.delete(frame.requestId);
							client?.requestIds.delete(frame.requestId);
						}
					}
				},
				onClose: () => {
					allConnections.delete(conn);
					const current = bridges.get(bridgeId);
					if (current && current.conn === conn) {
						bridges.delete(bridgeId);
						if (current.accountId) {
							accountRegistry.markOffline(current.accountId, bridgeId);
						}
						// Notify clients with pending requests for this bridge
						for (const client of clients.values()) {
							if (client.bridgeId !== bridgeId) continue;
							for (const reqId of client.requestIds) {
								const route = requestToClient.get(reqId);
								requestToClient.delete(reqId);
								if (route?.kind === "rpc") {
									client.conn.sendJson({
										type: "rpc_response",
										requestId: reqId,
										status: 503,
										body: { error: "bridge_offline", message: "Bridge disconnected" },
										bodyEncoding: "json",
									});
								} else {
									client.conn.sendJson({
										type: "chat_error",
										requestId: reqId,
										code: "bridge_offline",
										message: "Bridge disconnected",
									});
								}
							}
							client.requestIds.clear();
							for (const sk of client.p2pSessionKeys) {
								p2pSessionToClient.delete(sk);
							}
							client.p2pSessionKeys.clear();
						}
						const prefix = `${bridgeId}:`;
						for (const key of p2pSessionToClient.keys()) {
							if (key.startsWith(prefix)) {
								p2pSessionToClient.delete(key);
							}
						}
					}
				},
			},
			head,
			nowFn,
		);

		entry.conn = conn;
		allConnections.add(conn);

		// Immediately issue one-time Ed25519 challenge upon upgrade
		conn.sendJson({
			type: "bridge_challenge",
			nonce: challengeNonce,
			ts: challengeTs,
		});
	}

	function handleClientConnection(
		bridgeId: string,
		clientIp: string,
		socket: Duplex,
		head: Buffer,
	): void {
		const clientId = crypto.randomUUID();
		const signalingTimestamps: number[] = [];
		const entry: ClientEntry = {
			clientId,
			bridgeId,
			clientIp,
			conn: null as unknown as WsConnection,
			requestIds: new Set<string>(),
			p2pSessionKeys: new Set<string>(),
		};

		const conn = new WsConnection(
			socket,
			maxFrameBytes,
			{
				onMessage: (raw) => {
					const parsed = parseRelayFrame(raw, maxFrameBytes);
					if (!parsed.ok) {
						if (parsed.code === "frame_too_large") {
							conn.close(1009, "Message too big");
							return;
						}
						if (parsed.code === "signaling_frame_too_large") {
							metrics.signalingFramesRejected += 1;
						}
						conn.sendJson({
							type: "chat_error",
							requestId: parsed.requestId ?? "protocol",
							code: parsed.code,
							message: parsed.message,
						});
						return;
					}

					const frame = parsed.frame;
					if (frame.type === "ping") {
						conn.sendJson({ type: "pong", ts: frame.ts });
						return;
					}
					if (frame.type === "pong") {
						return;
					}

					const bridge = bridges.get(bridgeId);
					if (!bridge || !bridge.registered || !bridge.conn.isOpen()) {
						if (frame.type === "client_pair") {
							conn.sendJson({
								type: "client_pair_result",
								ok: false,
								errorCode: "bridge_offline",
								status: 503,
							});
						} else if (
							frame.type === "rpc_request" ||
							frame.type === "rpc_request_chunk" ||
							frame.type === "rpc_abort"
						) {
							conn.sendJson({
								type: "rpc_response",
								requestId: frame.requestId,
								status: 503,
								body: { error: "bridge_offline", message: "Bridge is offline" },
								bodyEncoding: "json",
							});
						} else if (
							frame.type === "chat_stream_request" ||
							frame.type === "chat_abort"
						) {
							conn.sendJson({
								type: "chat_error",
								requestId: frame.requestId,
								code: "bridge_offline",
								message: "Bridge is offline",
							});
						} else if (isP2pSignalingFrame(frame)) {
							conn.sendJson({
								type: "chat_error",
								requestId: frame.sessionId,
								code: "bridge_offline",
								message: "Bridge is offline",
							});
						}
						return;
					}

					if (isP2pSignalingFrame(frame)) {
						const rawBytes = Buffer.byteLength(raw, "utf8");
						if (rawBytes > maxSignalingFrameBytes) {
							metrics.signalingFramesRejected += 1;
							conn.sendJson({
								type: "chat_error",
								requestId: frame.sessionId,
								code: "signaling_frame_too_large",
								message: `P2P signaling frame exceeds maximum size of ${maxSignalingFrameBytes} bytes`,
							});
							return;
						}

						const rl = checkSignalingRateLimit(signalingTimestamps, nowFn());
						if (!rl.allowed) {
							metrics.signalingFramesRejected += 1;
							conn.sendJson({
								type: "chat_error",
								requestId: frame.sessionId,
								code: "signaling_rate_limited",
								message: `Signaling rate limit exceeded (max ${signalingRateLimitMaxFrames} frames per ${signalingRateLimitWindowMs}ms)`,
								retryable: true,
							});
							return;
						}

						if (frame.bridgeId !== bridgeId) {
							metrics.signalingFramesRejected += 1;
							conn.sendJson({
								type: "chat_error",
								requestId: frame.sessionId,
								code: "cross_bridge_forbidden",
								message: "Signaling frame bridgeId does not match connected bridge",
							});
							return;
						}

						if (
							entry.accountId !== undefined &&
							bridge.accountId !== undefined &&
							entry.accountId !== bridge.accountId
						) {
							metrics.signalingFramesRejected += 1;
							conn.sendJson({
								type: "chat_error",
								requestId: frame.sessionId,
								code: "cross_account_forbidden",
								message: "Cross-account signaling is forbidden",
							});
							return;
						}

						if (frame.type === "p2p_candidates") {
							metrics.signalingFramesRejected += 1;
							conn.sendJson({
								type: "chat_error",
								requestId: frame.sessionId,
								code: "invalid_signaling_direction",
								message: "Clients cannot advertise p2p_candidates frames",
							});
							return;
						}

						const sessionKey = `${bridgeId}:${frame.sessionId}`;
						const existingOwner = p2pSessionToClient.get(sessionKey);
						if (existingOwner && existingOwner !== clientId) {
							metrics.signalingFramesRejected += 1;
							conn.sendJson({
								type: "chat_error",
								requestId: frame.sessionId,
								code: "signaling_session_conflict",
								message: "Signaling sessionId is owned by another client",
							});
							return;
						}
						if (!existingOwner && frame.type !== "p2p_close") {
							p2pSessionToClient.set(sessionKey, clientId);
							entry.p2pSessionKeys.add(sessionKey);
						}

						bridge.conn.sendJson(frame);
						metrics.signalingFramesForwarded += 1;

						if (frame.type === "p2p_close") {
							p2pSessionToClient.delete(sessionKey);
							entry.p2pSessionKeys.delete(sessionKey);
						}
						return;
					}

					if (frame.type === "client_pair") {
						// CRITICAL SECURITY: ALWAYS strip/ignore client-supplied authMode and verifiedAccountId!
						const {
							authMode: _strippedAuthMode,
							verifiedAccountId: _strippedVerifiedAccountId,
							accountToken: clientAccountToken,
							deviceName: clientDeviceName,
							platform: clientPlatform,
						} = frame;

						if (frame.bridgeId !== bridgeId) {
							conn.sendJson({
								type: "client_pair_result",
								ok: false,
								errorCode: "invalid_bridge_id",
								status: 400,
							});
							return;
						}

						const now = nowFn();
						const rl = checkAndRecordPairRateLimit(clientIp, bridgeId, now);
						if (!rl.allowed) {
							conn.sendJson({
								type: "client_pair_result",
								ok: false,
								errorCode: "rate_limited",
								status: 429,
								retryAfterMs: rl.retryAfterMs,
							});
							conn.close(4429, "rate_limited");
							return;
						}

						if (clientAccountToken !== undefined) {
							void (async () => {
								if (!options.verifyAccountRequest) {
									conn.sendJson({
										type: "client_pair_result",
										ok: false,
										errorCode: "account_auth_required",
										status: 401,
									});
									return;
								}
								const verifiedClientAccountId = await verifyAccountToken(clientAccountToken);
								if (!verifiedClientAccountId) {
									conn.sendJson({
										type: "client_pair_result",
										ok: false,
										errorCode: "invalid_account_token",
										status: 401,
									});
									return;
								}
								const currentBridge = bridges.get(bridgeId);
								if (!currentBridge || !currentBridge.registered || !currentBridge.conn.isOpen()) {
									conn.sendJson({
										type: "client_pair_result",
										ok: false,
										errorCode: "bridge_offline",
										status: 503,
									});
									return;
								}
								if (!currentBridge.accountId || currentBridge.accountId !== verifiedClientAccountId) {
									conn.sendJson({
										type: "client_pair_result",
										ok: false,
										errorCode: "cross_account_forbidden",
										status: 403,
									});
									return;
								}
								entry.accountId = verifiedClientAccountId;
								// Strip accountToken; forward relay-attested account_verified frame to the bridge
								currentBridge.conn.sendJson({
									type: "client_pair",
									bridgeId: currentBridge.bridgeId,
									code: "",
									authMode: "account_verified",
									verifiedAccountId: verifiedClientAccountId,
									...(clientDeviceName !== undefined ? { deviceName: clientDeviceName } : {}),
									...(clientPlatform !== undefined ? { platform: clientPlatform } : {}),
									clientId,
									clientIp,
								});
							})();
							return;
						}

						let pairState = bridgePairStates.get(bridgeId);
						if (!pairState) {
							pairState = {
								pairingCodeHash: bridge.pairingCodeHash,
								consecutiveFailures: 0,
								lockedOut: false,
							};
							bridgePairStates.set(bridgeId, pairState);
						}

						if (pairState.lockedOut) {
							conn.sendJson({
								type: "client_pair_result",
								ok: false,
								errorCode: "code_locked_out",
								status: 403,
							});
							return;
						}

						// Verify pairingCodeHash directly at the relay before forwarding to bridge
						const candidateHash = hashPairingCode(
							frame.code.trim(),
							bridge.pairingCodeHashAlg,
						);
						const hashMatches = constantTimeEqualHex(
							candidateHash,
							bridge.pairingCodeHash,
						);
						if (!hashMatches) {
							pairState.consecutiveFailures += 1;
							if (pairState.consecutiveFailures >= maxBridgePairFailures) {
								pairState.lockedOut = true;
								conn.sendJson({
									type: "client_pair_result",
									ok: false,
									errorCode: "code_locked_out",
									status: 403,
								});
							} else {
								conn.sendJson({
									type: "client_pair_result",
									ok: false,
									errorCode: "invalid_code",
									status: 401,
								});
							}
							return;
						}

						pairState.consecutiveFailures = 0;
						bridge.conn.sendJson({
							type: "client_pair",
							bridgeId: frame.bridgeId,
							code: frame.code,
							authMode: "code",
							...(clientDeviceName !== undefined ? { deviceName: clientDeviceName } : {}),
							...(clientPlatform !== undefined ? { platform: clientPlatform } : {}),
							clientId,
							clientIp,
						});
						return;
					}

					if (frame.type === "chat_stream_request") {
						requestToClient.set(frame.requestId, { clientId, kind: "chat" });
						entry.requestIds.add(frame.requestId);
						bridge.conn.sendJson(frame);
						metrics.dataRelayBytes += Buffer.byteLength(raw, "utf8");
						return;
					}

					if (frame.type === "chat_abort") {
						bridge.conn.sendJson(frame);
						return;
					}

					if (frame.type === "rpc_request") {
						requestToClient.set(frame.requestId, { clientId, kind: "rpc" });
						entry.requestIds.add(frame.requestId);
						bridge.conn.sendJson(frame);
						metrics.dataRelayBytes += Buffer.byteLength(raw, "utf8");
						return;
					}

					if (frame.type === "rpc_request_chunk") {
						const route = requestToClient.get(frame.requestId);
						if (!route || route.clientId !== clientId || route.kind !== "rpc") {
							conn.sendJson({
								type: "rpc_response",
								requestId: frame.requestId,
								status: 400,
								body: {
									error: "corrupt_chunk",
									message: "Chunk received without active rpc_request",
								},
								bodyEncoding: "json",
							});
							return;
						}
						bridge.conn.sendJson(frame);
						metrics.dataRelayBytes += Buffer.byteLength(raw, "utf8");
						return;
					}

					if (frame.type === "rpc_abort") {
						const route = requestToClient.get(frame.requestId);
						if (route && route.clientId === clientId && route.kind === "rpc") {
							bridge.conn.sendJson(frame);
						}
					}
				},
				onClose: () => {
					allConnections.delete(conn);
					clients.delete(clientId);
					for (const reqId of entry.requestIds) {
						requestToClient.delete(reqId);
					}
					entry.requestIds.clear();
					for (const sk of entry.p2pSessionKeys) {
						if (p2pSessionToClient.get(sk) === clientId) {
							p2pSessionToClient.delete(sk);
						}
					}
					entry.p2pSessionKeys.clear();
				},
			},
			head,
			nowFn,
		);

		entry.conn = conn;
		allConnections.add(conn);

		const bridge = bridges.get(bridgeId);
		if (!bridge || !bridge.registered || !bridge.conn.isOpen()) {
			conn.sendJson({
				type: "chat_error",
				requestId: "connection",
				code: "bridge_offline",
				message: `Bridge '${bridgeId}' is offline`,
			});
			conn.close(1000, "bridge_offline");
			return;
		}

		if (countClientsForBridge(bridgeId) >= maxClientsPerBridge) {
			conn.sendJson({
				type: "chat_error",
				requestId: "connection",
				code: "too_many_clients",
				message: `Bridge '${bridgeId}' reached max concurrent clients (${maxClientsPerBridge})`,
			});
			conn.close(1013, "too_many_clients");
			return;
		}

		entry.accountId = bridge.accountId;
		clients.set(clientId, entry);
	}

	await new Promise<void>((resolve, reject) => {
		const onError = (err: Error) => {
			server.off("listening", onListening);
			reject(err);
		};
		const onListening = () => {
			server.off("error", onError);
			resolve();
		};
		server.once("error", onError);
		server.once("listening", onListening);
		server.listen(requestedPort, bindHost);
	});

	const addr = server.address();
	if (!addr || typeof addr === "string") {
		throw new Error("Failed to resolve relay server address");
	}
	actualPort = addr.port;

	const heartbeatIntervalMs =
		pingIntervalMs > 0 ? pingIntervalMs : idleTimeoutMs > 0 ? idleTimeoutMs : 0;
	let heartbeatTimer: ReturnType<typeof setInterval> | null = null;
	if (heartbeatIntervalMs > 0) {
		heartbeatTimer = setInterval(() => {
			const now = nowFn();
			for (const conn of [...allConnections]) {
				if (!conn.isOpen()) {
					allConnections.delete(conn);
					continue;
				}
				if (idleTimeoutMs > 0 && now - conn.getLastActivityAt() >= idleTimeoutMs) {
					conn.close(1001, "Idle timeout");
					continue;
				}
				if (pingIntervalMs > 0) {
					conn.sendJson({ type: "ping", ts: now });
				}
			}
		}, heartbeatIntervalMs);
		heartbeatTimer.unref();
	}

	return {
		server,
		host: bindHost,
		port: actualPort,
		url: `ws://${formattedHost}:${actualPort}`,
		accountRegistry,
		activeBridgeCount: () => bridges.size,
		activeClientCount: () => clients.size,
		getMetrics: () => ({ ...metrics }),
		close: async () => {
			if (heartbeatTimer) {
				clearInterval(heartbeatTimer);
				heartbeatTimer = null;
			}
			for (const conn of [...allConnections]) {
				conn.close(1001, "Server shutting down");
			}
			allConnections.clear();
			bridges.clear();
			bridgeOwners.clear();
			bridgePairStates.clear();
			pairRateLimits.clear();
			consumedNonces.clear();
			clients.clear();
			requestToClient.clear();
			p2pSessionToClient.clear();
			await new Promise<void>((resolve) => {
				server.close(() => resolve());
			});
		},
	};
}
