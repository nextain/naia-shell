/**
 * Browser / Capacitor Android compatible WSS Relay Client Transport (`B-P1-1`).
 * Connects to `wss://<relay>/relay/client?bridgeId=<id>`, performs pairing handshake,
 * tunnels generic HTTP-equivalent RPCs with `<= 64 KiB` chunking/reassembly,
 * maintains ping/pong heartbeat with timeout, exponential-backoff reconnect, and AbortSignal cancellation.
 */

export const MAX_WSS_RPC_CHUNK_BYTES = 64 * 1024;
export const MAX_WSS_RPC_PAYLOAD_BYTES = 16 * 1024 * 1024;
export const MAX_WSS_P2P_SIGNALING_BYTES = 32 * 1024;

export type WssP2pSignalingType =
	| "p2p_candidates"
	| "p2p_offer"
	| "p2p_answer"
	| "p2p_ice_candidate"
	| "p2p_close";

const WSS_P2P_SIGNALING_TYPES = new Set<string>([
	"p2p_candidates",
	"p2p_offer",
	"p2p_answer",
	"p2p_ice_candidate",
	"p2p_close",
]);

export function isWssP2pSignalingType(
	value: unknown,
): value is WssP2pSignalingType {
	return typeof value === "string" && WSS_P2P_SIGNALING_TYPES.has(value);
}

const BRIDGE_ID_RE = /^[a-zA-Z0-9_-]{4,64}$/;
const BASE64_STRICT_RE = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;

const DEFAULT_HEARTBEAT_INTERVAL_MS = 25_000;
const DEFAULT_HEARTBEAT_TIMEOUT_MS = 10_000;
const DEFAULT_RECONNECT_BASE_DELAY_MS = 1_000;
const DEFAULT_RECONNECT_MAX_DELAY_MS = 30_000;
const DEFAULT_REQUEST_TIMEOUT_MS = 60_000;

export type WssRelayTransportState =
	| "disconnected"
	| "connecting"
	| "connected"
	| "reconnecting"
	| "closed";

export type WssRelayTransportErrorCode =
	| "invalid_config"
	| "not_connected"
	| "connection_closed"
	| "bridge_offline"
	| "timeout"
	| "aborted"
	| "payload_too_large"
	| "corrupt_chunk"
	| "protocol_error";

export class WssRelayTransportError extends Error {
	readonly code: WssRelayTransportErrorCode;
	readonly status?: number;

	constructor(code: WssRelayTransportErrorCode, message: string, status?: number) {
		super(message);
		this.name = "WssRelayTransportError";
		this.code = code;
		this.status = status;
	}
}

export interface WssRelayTransportOptions {
	relayUrl: string;
	bridgeId: string;
	bearerToken?: string;
	autoReconnect?: boolean;
	heartbeatIntervalMs?: number;
	heartbeatTimeoutMs?: number;
	reconnectBaseDelayMs?: number;
	reconnectMaxDelayMs?: number;
	maxPayloadBytes?: number;
	webSocketFactory?: (url: string) => WebSocket;
	onStateChange?: (state: WssRelayTransportState) => void;
}

export type WssRelayPairResult =
	| { ok: true; token: string; expiresAt?: number }
	| { ok: false; errorCode: string; status?: number; retryAfterMs?: number };

export interface WssRpcRequest {
	method: string;
	path: string;
	headers?: Record<string, string>;
	body?: Uint8Array | string | Record<string, unknown>;
	token?: string;
	stream?: boolean;
}

export interface WssRpcResponse {
	requestId: string;
	status: number;
	headers: Record<string, string>;
	bodyBytes: Uint8Array;
	bodyJson?: unknown;
}

export type WssRpcStreamEventType =
	| "status"
	| "stderr"
	| "delta"
	| "tool"
	| "tool_call"
	| "tool_cancel"
	| "approval_request"
	| "done"
	| "error";

export interface WssRpcRequestOptions {
	signal?: AbortSignal;
	timeoutMs?: number;
}

export interface WssRpcStreamCallbacks {
	onEvent: (event: WssRpcStreamEventType, data: unknown) => void;
}

function isLoopbackHostname(hostname: string): boolean {
	const normalized = hostname.trim().toLowerCase().replace(/^\[|\]$/g, "");
	return (
		normalized === "127.0.0.1" ||
		normalized === "localhost" ||
		normalized === "::1"
	);
}

/**
 * Validates relay URL: remote hosts MUST use `wss://`; `ws://` is allowed only on loopback.
 */
export function validateWssRelayUrl(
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
			reason: `Remote relay URL must use wss:// (got ws:// for '${parsed.hostname}')`,
		};
	}
	return {
		ok: false,
		reason: `Unsupported relay URL scheme '${parsed.protocol}'; use wss://`,
	};
}

function buildClientWebSocketUrl(baseUrl: URL, bridgeId: string): string {
	const target = new URL(baseUrl.toString());
	const trimmed = target.pathname.replace(/\/+$/, "");
	if (trimmed.endsWith("/relay/client")) {
		target.pathname = trimmed;
	} else if (trimmed.endsWith("/relay")) {
		target.pathname = `${trimmed}/client`;
	} else {
		target.pathname = `${trimmed}/relay/client`;
	}
	target.searchParams.set("bridgeId", bridgeId);
	return target.toString();
}

function generateRequestId(): string {
	if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
		return crypto.randomUUID();
	}
	return `req-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

function bytesToBase64(bytes: Uint8Array): string {
	let binary = "";
	const step = 0x8000;
	for (let i = 0; i < bytes.length; i += step) {
		const chunk = bytes.subarray(i, Math.min(i + step, bytes.length));
		let part = "";
		for (let j = 0; j < chunk.length; j++) {
			part += String.fromCharCode(chunk[j]);
		}
		binary += part;
	}
	return btoa(binary);
}

function base64ToBytes(b64: string): Uint8Array | null {
	if (typeof b64 !== "string") return null;
	if (b64.length === 0) return new Uint8Array(0);
	if (b64.length % 4 !== 0 || !BASE64_STRICT_RE.test(b64)) {
		return null;
	}
	try {
		const binary = atob(b64);
		const out = new Uint8Array(binary.length);
		for (let i = 0; i < binary.length; i++) {
			out[i] = binary.charCodeAt(i);
		}
		return out;
	} catch {
		return null;
	}
}

function concatUint8Arrays(parts: Uint8Array[], totalLength: number): Uint8Array {
	const out = new Uint8Array(totalLength);
	let offset = 0;
	for (const part of parts) {
		out.set(part, offset);
		offset += part.byteLength;
	}
	return out;
}

interface PendingPairWaiter {
	resolve: (result: WssRelayPairResult) => void;
	reject: (err: Error) => void;
	timer: ReturnType<typeof setTimeout>;
	cleanupAbort?: () => void;
	settled?: boolean;
}

interface PendingRpcResponse {
	requestId: string;
	token: string;
	resolve: (res: WssRpcResponse) => void;
	reject: (err: Error) => void;
	timer: ReturnType<typeof setTimeout>;
	resetTimer?: () => void;
	cleanupAbort?: () => void;
	streamCallbacks?: WssRpcStreamCallbacks;
	// Chunked response header state
	chunkedStatus?: number;
	chunkedHeaders?: Record<string, string>;
	chunkTotal?: number;
	receivedCount: number;
	totalBytes: number;
	chunks?: Array<Uint8Array | undefined>;
}

export class WssRelayTransport {
	readonly bridgeId: string;
	private readonly wsUrl: string;
	private readonly autoReconnect: boolean;
	private readonly heartbeatIntervalMs: number;
	private readonly heartbeatTimeoutMs: number;
	private readonly reconnectBaseDelayMs: number;
	private readonly reconnectMaxDelayMs: number;
	private readonly maxPayloadBytes: number;
	private readonly wsFactory: (url: string) => WebSocket;
	private readonly onStateChange?: (state: WssRelayTransportState) => void;

	private bearerToken: string | null;
	private state: WssRelayTransportState = "disconnected";
	private ws: WebSocket | null = null;
	private closed = false;
	private reconnectAttempt = 0;
	private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
	private heartbeatTimer: ReturnType<typeof setInterval> | null = null;
	private pongTimeoutTimer: ReturnType<typeof setTimeout> | null = null;
	private pendingPingTs: number | null = null;

	private connectPromise: Promise<void> | null = null;
	private readonly pairWaiters: PendingPairWaiter[] = [];
	private readonly pendingRpcs = new Map<string, PendingRpcResponse>();
	private readonly p2pSignalListeners = new Set<
		(frame: Record<string, unknown>) => void
	>();

	constructor(options: WssRelayTransportOptions) {
		const urlCheck = validateWssRelayUrl(options.relayUrl);
		if (!urlCheck.ok) {
			throw new WssRelayTransportError("invalid_config", urlCheck.reason);
		}
		if (!BRIDGE_ID_RE.test(options.bridgeId)) {
			throw new WssRelayTransportError(
				"invalid_config",
				`Invalid bridgeId: ${options.bridgeId}`,
			);
		}
		this.bridgeId = options.bridgeId;
		this.wsUrl = buildClientWebSocketUrl(urlCheck.url, options.bridgeId);
		this.bearerToken = options.bearerToken ?? null;
		this.autoReconnect = options.autoReconnect ?? true;
		this.heartbeatIntervalMs =
			options.heartbeatIntervalMs ?? DEFAULT_HEARTBEAT_INTERVAL_MS;
		this.heartbeatTimeoutMs =
			options.heartbeatTimeoutMs ?? DEFAULT_HEARTBEAT_TIMEOUT_MS;
		this.reconnectBaseDelayMs =
			options.reconnectBaseDelayMs ?? DEFAULT_RECONNECT_BASE_DELAY_MS;
		this.reconnectMaxDelayMs =
			options.reconnectMaxDelayMs ?? DEFAULT_RECONNECT_MAX_DELAY_MS;
		this.maxPayloadBytes =
			options.maxPayloadBytes ?? MAX_WSS_RPC_PAYLOAD_BYTES;
		this.wsFactory =
			options.webSocketFactory ?? ((url: string) => new WebSocket(url));
		this.onStateChange = options.onStateChange;
	}

	getState(): WssRelayTransportState {
		return this.state;
	}

	getBearerToken(): string | null {
		return this.bearerToken;
	}

	setBearerToken(token: string | null): void {
		this.bearerToken = token;
	}

	private setState(next: WssRelayTransportState): void {
		if (this.state === next) return;
		this.state = next;
		this.onStateChange?.(next);
	}

	async connect(timeoutMs = 10_000): Promise<void> {
		if (this.closed) {
			throw new WssRelayTransportError("connection_closed", "Transport is closed");
		}
		if (this.ws && this.ws.readyState === WebSocket.OPEN) {
			return;
		}
		if (this.connectPromise) {
			return this.connectPromise;
		}
		this.connectPromise = this.openSocket(timeoutMs).finally(() => {
			this.connectPromise = null;
		});
		return this.connectPromise;
	}

	private openSocket(timeoutMs: number): Promise<void> {
		this.clearReconnectTimer();
		this.setState(this.reconnectAttempt > 0 ? "reconnecting" : "connecting");

		return new Promise<void>((resolve, reject) => {
			const socket = this.wsFactory(this.wsUrl);
			this.ws = socket;
			let settled = false;

			const openTimer = setTimeout(() => {
				if (settled) return;
				settled = true;
				const isCurrent = this.ws === socket;
				if (isCurrent) {
					this.ws = null;
					this.stopHeartbeat();
				}
				try {
					socket.close(4000, "connect_timeout");
				} catch {
					// ignore
				}
				if (isCurrent && !this.closed) {
					if (this.autoReconnect) {
						this.scheduleReconnect();
					} else {
						this.setState("disconnected");
					}
				}
				reject(new WssRelayTransportError("timeout", "WebSocket connect timed out"));
			}, timeoutMs);

			socket.addEventListener("open", () => {
				clearTimeout(openTimer);
				if (this.closed || this.ws !== socket) {
					try {
						socket.close(1000, this.closed ? "Transport closed" : "Stale socket");
					} catch {
						// ignore
					}
					if (!settled) {
						settled = true;
						reject(
							new WssRelayTransportError(
								"connection_closed",
								this.closed ? "Transport is closed" : "WebSocket superseded",
							),
						);
					}
					return;
				}
				this.reconnectAttempt = 0;
				this.setState("connected");
				this.startHeartbeat();
				if (!settled) {
					settled = true;
					resolve();
				}
			});

			socket.addEventListener("message", (event) => {
				if (this.ws !== socket) return;
				const raw = typeof event.data === "string" ? event.data : String(event.data);
				this.handleIncomingMessage(raw);
			});

			socket.addEventListener("error", () => {
				if (this.ws !== socket) {
					if (!settled) {
						clearTimeout(openTimer);
						settled = true;
						reject(
							new WssRelayTransportError(
								"connection_closed",
								"WebSocket connection error",
							),
						);
					}
					return;
				}
				if (!settled) {
					clearTimeout(openTimer);
					settled = true;
					reject(
						new WssRelayTransportError(
							"connection_closed",
							"WebSocket connection error",
						),
					);
				}
			});

			socket.addEventListener("close", (ev) => {
				clearTimeout(openTimer);
				const closeErr = new WssRelayTransportError(
					ev.reason === "bridge_offline" ? "bridge_offline" : "connection_closed",
					`WebSocket closed (code=${ev.code}${ev.reason ? `, reason=${ev.reason}` : ""})`,
				);
				if (this.ws !== socket) {
					if (!settled) {
						settled = true;
						reject(closeErr);
					}
					return;
				}
				this.stopHeartbeat();
				this.ws = null;
				this.rejectAllPending(closeErr);

				if (!settled) {
					settled = true;
					reject(closeErr);
				}

				if (!this.closed) {
					if (this.autoReconnect && ev.code !== 4429) {
						this.scheduleReconnect();
					} else {
						this.setState("disconnected");
					}
				}
			});
		});
	}

	private clearReconnectTimer(): void {
		if (this.reconnectTimer !== null) {
			clearTimeout(this.reconnectTimer);
			this.reconnectTimer = null;
		}
	}

	private stopHeartbeat(): void {
		if (this.heartbeatTimer !== null) {
			clearInterval(this.heartbeatTimer);
			this.heartbeatTimer = null;
		}
		if (this.pongTimeoutTimer !== null) {
			clearTimeout(this.pongTimeoutTimer);
			this.pongTimeoutTimer = null;
		}
		this.pendingPingTs = null;
	}

	private startHeartbeat(): void {
		this.stopHeartbeat();
		if (this.heartbeatIntervalMs <= 0) return;

		this.heartbeatTimer = setInterval(() => {
			if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return;
			if (this.pendingPingTs !== null) return; // already waiting for pong

			const ts = Date.now();
			this.pendingPingTs = ts;
			this.sendRawJson({ type: "ping", ts });

			this.pongTimeoutTimer = setTimeout(() => {
				this.pongTimeoutTimer = null;
				if (this.pendingPingTs === ts && this.ws) {
					this.pendingPingTs = null;
					try {
						this.ws.close(4001, "heartbeat_timeout");
					} catch {
						// ignore
					}
				}
			}, this.heartbeatTimeoutMs);
		}, this.heartbeatIntervalMs);
	}

	private scheduleReconnect(): void {
		if (this.closed || this.reconnectTimer !== null) return;
		this.setState("reconnecting");
		const delay = Math.min(
			this.reconnectBaseDelayMs * 2 ** this.reconnectAttempt,
			this.reconnectMaxDelayMs,
		);
		this.reconnectAttempt += 1;
		this.reconnectTimer = setTimeout(() => {
			this.reconnectTimer = null;
			if (this.closed) return;
			void this.connect().catch(() => {
				// Close handler schedules next backoff attempt
			});
		}, delay);
	}

	private sendRawJson(payload: Record<string, unknown>): void {
		if (!this.ws || this.ws.readyState !== WebSocket.OPEN) {
			throw new WssRelayTransportError("not_connected", "WebSocket is not connected");
		}
		this.ws.send(JSON.stringify(payload));
	}

	private retireSocket(
		socket: WebSocket | null,
		err: Error,
		closeReason: string,
	): void {
		if (!socket || this.ws !== socket) return;
		this.ws = null;
		this.stopHeartbeat();
		this.clearReconnectTimer();
		this.rejectAllPending(err);
		if (!this.closed) {
			this.setState("disconnected");
		}
		try {
			socket.close(4002, closeReason);
		} catch {
			// ignore
		}
	}

	private rejectAllPending(err: Error): void {
		while (this.pairWaiters.length > 0) {
			const waiter = this.pairWaiters.shift();
			if (waiter) {
				clearTimeout(waiter.timer);
				waiter.cleanupAbort?.();
				if (!waiter.settled) {
					waiter.reject(err);
				}
			}
		}
		for (const [reqId, pending] of this.pendingRpcs.entries()) {
			clearTimeout(pending.timer);
			pending.cleanupAbort?.();
			pending.reject(err);
			this.pendingRpcs.delete(reqId);
		}
	}

	/**
	 * Performs 6-digit pairing handshake over WSS relay and stores the issued bearer token
	 * unless `options.autoSetBearerToken === false`.
	 */
	async pair(
		code: string,
		options?: WssRpcRequestOptions & { autoSetBearerToken?: boolean },
	): Promise<WssRelayPairResult> {
		if (options?.signal?.aborted) {
			throw new WssRelayTransportError("aborted", "Pairing aborted");
		}
		if (!this.ws || this.ws.readyState !== WebSocket.OPEN) {
			await this.connect();
		}
		if (options?.signal?.aborted) {
			throw new WssRelayTransportError("aborted", "Pairing aborted");
		}

		const timeoutMs = options?.timeoutMs ?? 15_000;
		return new Promise<WssRelayPairResult>((resolve, reject) => {
			const activeSocket = this.ws;
			const waiter: PendingPairWaiter = {
				resolve: (res) => {
					if (waiter.settled) return;
					waiter.settled = true;
					clearTimeout(waiter.timer);
					waiter.cleanupAbort?.();
					if (
						res.ok &&
						!options?.signal?.aborted &&
						options?.autoSetBearerToken !== false
					) {
						this.bearerToken = res.token;
					}
					resolve(res);
				},
				reject: (err) => {
					if (waiter.settled) return;
					waiter.settled = true;
					clearTimeout(waiter.timer);
					waiter.cleanupAbort?.();
					reject(err);
				},
				timer: setTimeout(() => {
					if (waiter.settled) return;
					waiter.settled = true;
					waiter.cleanupAbort?.();
					reject(new WssRelayTransportError("timeout", "Pairing timed out"));
					this.retireSocket(
						activeSocket,
						new WssRelayTransportError(
							"connection_closed",
							"WebSocket reset after canceled pairing",
						),
						"pairing_timeout",
					);
				}, timeoutMs),
			};

			if (options?.signal) {
				const onAbort = () => {
					if (waiter.settled) return;
					waiter.settled = true;
					clearTimeout(waiter.timer);
					waiter.cleanupAbort?.();
					reject(new WssRelayTransportError("aborted", "Pairing aborted"));
					this.retireSocket(
						activeSocket,
						new WssRelayTransportError(
							"connection_closed",
							"WebSocket reset after canceled pairing",
						),
						"pairing_aborted",
					);
				};
				options.signal.addEventListener("abort", onAbort, { once: true });
				waiter.cleanupAbort = () =>
					options.signal?.removeEventListener("abort", onAbort);
			}

			this.pairWaiters.push(waiter);
			try {
				this.sendRawJson({
					type: "client_pair",
					bridgeId: this.bridgeId,
					code: code.trim(),
				});
			} catch (err) {
				const idx = this.pairWaiters.indexOf(waiter);
				if (idx !== -1) this.pairWaiters.splice(idx, 1);
				waiter.reject(
					err instanceof Error ? err : new WssRelayTransportError("not_connected", String(err)),
				);
			}
		});
	}

	/**
	 * Performs zero-code same-account pairing handshake over WSS relay using a verified
	 * Naia account token, and stores the issued revocable bridge bearer token.
	 */
	async pairWithAccountToken(params: {
		accountToken: string;
		deviceName?: string;
		platform?: "pc" | "mobile" | "web";
		signal?: AbortSignal;
		timeoutMs?: number;
		autoSetBearerToken?: boolean;
	}): Promise<WssRelayPairResult> {
		if (params.signal?.aborted) {
			throw new WssRelayTransportError("aborted", "Account pairing aborted");
		}
		if (!this.ws || this.ws.readyState !== WebSocket.OPEN) {
			await this.connect();
		}
		if (params.signal?.aborted) {
			throw new WssRelayTransportError("aborted", "Account pairing aborted");
		}

		const timeoutMs = params.timeoutMs ?? 15_000;
		return new Promise<WssRelayPairResult>((resolve, reject) => {
			const activeSocket = this.ws;
			const waiter: PendingPairWaiter = {
				resolve: (res) => {
					if (waiter.settled) return;
					waiter.settled = true;
					clearTimeout(waiter.timer);
					waiter.cleanupAbort?.();
					if (
						res.ok &&
						params.autoSetBearerToken !== false &&
						!params.signal?.aborted
					) {
						this.bearerToken = res.token;
					}
					resolve(res);
				},
				reject: (err) => {
					if (waiter.settled) return;
					waiter.settled = true;
					clearTimeout(waiter.timer);
					waiter.cleanupAbort?.();
					reject(err);
				},
				timer: setTimeout(() => {
					if (waiter.settled) return;
					waiter.settled = true;
					waiter.cleanupAbort?.();
					reject(new WssRelayTransportError("timeout", "Account pairing timed out"));
					this.retireSocket(
						activeSocket,
						new WssRelayTransportError(
							"connection_closed",
							"WebSocket reset after canceled pairing",
						),
						"pairing_timeout",
					);
				}, timeoutMs),
			};

			if (params.signal) {
				const onAbort = () => {
					if (waiter.settled) return;
					waiter.settled = true;
					clearTimeout(waiter.timer);
					waiter.cleanupAbort?.();
					reject(new WssRelayTransportError("aborted", "Account pairing aborted"));
					this.retireSocket(
						activeSocket,
						new WssRelayTransportError(
							"connection_closed",
							"WebSocket reset after canceled pairing",
						),
						"pairing_aborted",
					);
				};
				params.signal.addEventListener("abort", onAbort, { once: true });
				waiter.cleanupAbort = () =>
					params.signal?.removeEventListener("abort", onAbort);
			}

			this.pairWaiters.push(waiter);
			try {
				this.sendRawJson({
					type: "client_pair",
					bridgeId: this.bridgeId,
					code: "",
					accountToken: params.accountToken.trim(),
					...(params.deviceName ? { deviceName: params.deviceName } : {}),
					...(params.platform ? { platform: params.platform } : {}),
				});
			} catch (err) {
				const idx = this.pairWaiters.indexOf(waiter);
				if (idx !== -1) this.pairWaiters.splice(idx, 1);
				waiter.reject(
					err instanceof Error ? err : new WssRelayTransportError("not_connected", String(err)),
				);
			}
		});
	}

	/**
	 * Sends a validated P2P signaling frame (`p2p_candidates | p2p_offer | p2p_answer |
	 * p2p_ice_candidate | p2p_close`) bounded by `MAX_WSS_P2P_SIGNALING_BYTES` (32 KiB)
	 * over the active WSS relay connection.
	 */
	sendP2pSignal(frame: Record<string, unknown>): void {
		if (!frame || typeof frame !== "object" || Array.isArray(frame)) {
			throw new WssRelayTransportError(
				"protocol_error",
				"P2P signaling frame must be a JSON object",
			);
		}
		if (!isWssP2pSignalingType(frame.type)) {
			throw new WssRelayTransportError(
				"protocol_error",
				`Unsupported P2P signaling frame type: ${String(frame.type)}`,
			);
		}
		let serialized: string;
		try {
			serialized = JSON.stringify(frame);
		} catch {
			throw new WssRelayTransportError(
				"protocol_error",
				"P2P signaling frame is not JSON-serializable",
			);
		}
		const byteLength = new TextEncoder().encode(serialized).byteLength;
		if (byteLength > MAX_WSS_P2P_SIGNALING_BYTES) {
			throw new WssRelayTransportError(
				"payload_too_large",
				`P2P signaling frame exceeds maximum size of ${MAX_WSS_P2P_SIGNALING_BYTES} bytes`,
				413,
			);
		}
		if (!this.ws || this.ws.readyState !== WebSocket.OPEN) {
			throw new WssRelayTransportError(
				"not_connected",
				"WebSocket is not connected",
			);
		}
		this.ws.send(serialized);
	}

	/**
	 * Subscribes to inbound `p2p_*` signaling frames arriving on the WSS relay socket
	 * without interfering with RPC response parsing. Returns an unsubscribe cleanup fn.
	 */
	onP2pSignal(
		listener: (frame: Record<string, unknown>) => void,
	): () => void {
		this.p2pSignalListeners.add(listener);
		return () => {
			this.p2pSignalListeners.delete(listener);
		};
	}

	/**
	 * Sends an HTTP-equivalent RPC request over the WSS relay, automatically splitting
	 * payloads > 64 KiB into `<= 64 KiB` chunks and reassembling chunked responses.
	 */
	async request(
		req: WssRpcRequest,
		options?: WssRpcRequestOptions,
	): Promise<WssRpcResponse> {
		return this.executeRpc(req, undefined, options);
	}

	/**
	 * Sends a streaming SSE RPC request over the WSS relay (`stream: true`),
	 * invoking `callbacks.onEvent` for each `rpc_chunk` frame until `done`/`error`.
	 */
	async requestStream(
		req: WssRpcRequest,
		callbacks: WssRpcStreamCallbacks,
		options?: WssRpcRequestOptions,
	): Promise<WssRpcResponse> {
		return this.executeRpc({ ...req, stream: true }, callbacks, options);
	}

	private async executeRpc(
		req: WssRpcRequest,
		streamCallbacks: WssRpcStreamCallbacks | undefined,
		options?: WssRpcRequestOptions,
	): Promise<WssRpcResponse> {
		if (options?.signal?.aborted) {
			throw new WssRelayTransportError("aborted", "RPC request aborted");
		}
		if (!this.ws || this.ws.readyState !== WebSocket.OPEN) {
			await this.connect();
		}

		const requestId = generateRequestId();
		const token = req.token ?? this.bearerToken ?? "";
		const timeoutMs = options?.timeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS;
		const encoder = new TextEncoder();

		let rawBytes: Uint8Array | undefined;
		let isBinary = false;
		if (req.body !== undefined) {
			if (req.body instanceof Uint8Array) {
				rawBytes = req.body;
				isBinary = true;
			} else if (typeof req.body === "string") {
				rawBytes = encoder.encode(req.body);
			} else {
				rawBytes = encoder.encode(JSON.stringify(req.body));
			}
			if (rawBytes.byteLength > this.maxPayloadBytes) {
				throw new WssRelayTransportError(
					"payload_too_large",
					`RPC request body exceeds maximum size of ${this.maxPayloadBytes} bytes`,
					413,
				);
			}
		}

		return new Promise<WssRpcResponse>((resolve, reject) => {
			const onTimeout = () => {
				this.pendingRpcs.delete(requestId);
				pending.cleanupAbort?.();
				try {
					if (this.ws && this.ws.readyState === WebSocket.OPEN) {
						this.sendRawJson({ type: "rpc_abort", requestId, token });
					}
				} catch {
					// ignore
				}
				reject(new WssRelayTransportError("timeout", `RPC request ${requestId} timed out`));
			};
			const pending: PendingRpcResponse = {
				requestId,
				token,
				resolve: (res) => {
					clearTimeout(pending.timer);
					pending.cleanupAbort?.();
					this.pendingRpcs.delete(requestId);
					resolve(res);
				},
				reject: (err) => {
					clearTimeout(pending.timer);
					pending.cleanupAbort?.();
					this.pendingRpcs.delete(requestId);
					reject(err);
				},
				timer: setTimeout(onTimeout, timeoutMs),
				resetTimer: () => {
					clearTimeout(pending.timer);
					pending.timer = setTimeout(onTimeout, timeoutMs);
				},
				streamCallbacks,
				receivedCount: 0,
				totalBytes: 0,
			};

			if (options?.signal) {
				const onAbort = () => {
					if (!this.pendingRpcs.has(requestId)) return;
					this.pendingRpcs.delete(requestId);
					clearTimeout(pending.timer);
					try {
						if (this.ws && this.ws.readyState === WebSocket.OPEN) {
							this.sendRawJson({ type: "rpc_abort", requestId, token });
						}
					} catch {
						// ignore
					}
					reject(new WssRelayTransportError("aborted", "RPC request aborted"));
				};
				options.signal.addEventListener("abort", onAbort, { once: true });
				pending.cleanupAbort = () =>
					options.signal?.removeEventListener("abort", onAbort);
			}

			this.pendingRpcs.set(requestId, pending);

			try {
				if (rawBytes && rawBytes.byteLength > MAX_WSS_RPC_CHUNK_BYTES) {
					const totalChunks = Math.ceil(rawBytes.byteLength / MAX_WSS_RPC_CHUNK_BYTES);
					this.sendRawJson({
						type: "rpc_request",
						requestId,
						token,
						method: req.method.toUpperCase(),
						path: req.path,
						...(req.headers ? { headers: req.headers } : {}),
						bodyEncoding: "chunked",
						...(req.stream ? { stream: true } : {}),
					});
					for (let i = 0; i < totalChunks; i++) {
						const slice = rawBytes.subarray(
							i * MAX_WSS_RPC_CHUNK_BYTES,
							Math.min((i + 1) * MAX_WSS_RPC_CHUNK_BYTES, rawBytes.byteLength),
						);
						this.sendRawJson({
							type: "rpc_request_chunk",
							requestId,
							request_id: requestId,
							chunk_index: i,
							chunk_total: totalChunks,
							dataBase64: bytesToBase64(slice),
							eof: i === totalChunks - 1,
						});
					}
				} else if (rawBytes && isBinary) {
					this.sendRawJson({
						type: "rpc_request",
						requestId,
						token,
						method: req.method.toUpperCase(),
						path: req.path,
						...(req.headers ? { headers: req.headers } : {}),
						body: bytesToBase64(rawBytes),
						bodyEncoding: "base64",
						...(req.stream ? { stream: true } : {}),
					});
				} else {
					this.sendRawJson({
						type: "rpc_request",
						requestId,
						token,
						method: req.method.toUpperCase(),
						path: req.path,
						...(req.headers ? { headers: req.headers } : {}),
						...(req.body !== undefined ? { body: req.body, bodyEncoding: "json" } : {}),
						...(req.stream ? { stream: true } : {}),
					});
				}
			} catch (err) {
				pending.reject(
					err instanceof Error
						? err
						: new WssRelayTransportError("not_connected", String(err)),
				);
			}
		});
	}

	private handleIncomingMessage(raw: string): void {
		let parsed: Record<string, unknown>;
		try {
			const value = JSON.parse(raw) as unknown;
			if (!value || typeof value !== "object" || Array.isArray(value)) return;
			parsed = value as Record<string, unknown>;
		} catch {
			return;
		}

		const type = parsed.type;
		switch (type) {
			case "ping": {
				if (typeof parsed.ts === "number") {
					try {
						this.sendRawJson({ type: "pong", ts: parsed.ts });
					} catch {
						// ignore
					}
				}
				return;
			}

			case "pong": {
				if (typeof parsed.ts === "number" && this.pendingPingTs === parsed.ts) {
					this.pendingPingTs = null;
					if (this.pongTimeoutTimer !== null) {
						clearTimeout(this.pongTimeoutTimer);
						this.pongTimeoutTimer = null;
					}
				}
				return;
			}

			case "client_pair_result": {
				const waiter = this.pairWaiters.shift();
				if (!waiter || waiter.settled) return;
				if (parsed.ok === true && typeof parsed.token === "string") {
					waiter.resolve({
						ok: true,
						token: parsed.token,
						...(typeof parsed.expiresAt === "number"
							? { expiresAt: parsed.expiresAt }
							: {}),
					});
				} else {
					waiter.resolve({
						ok: false,
						errorCode:
							typeof parsed.errorCode === "string"
								? parsed.errorCode
								: "pairing_failed",
						...(typeof parsed.status === "number" ? { status: parsed.status } : {}),
						...(typeof parsed.retryAfterMs === "number"
							? { retryAfterMs: parsed.retryAfterMs }
							: {}),
					});
				}
				return;
			}

			case "rpc_response": {
				const requestId = typeof parsed.requestId === "string" ? parsed.requestId : "";
				const pending = this.pendingRpcs.get(requestId);
				if (!pending) return;

				const status = typeof parsed.status === "number" ? parsed.status : 500;
				const headers =
					parsed.headers && typeof parsed.headers === "object"
						? (parsed.headers as Record<string, string>)
						: {};
				const bodyEncoding = parsed.bodyEncoding;

				if (bodyEncoding === "chunked") {
					pending.chunkedStatus = status;
					pending.chunkedHeaders = headers;
					pending.resetTimer?.();
					return;
				}

				const encoder = new TextEncoder();
				let bodyBytes: Uint8Array;
				let bodyJson: unknown;
				if (parsed.body === undefined) {
					bodyBytes = new Uint8Array(0);
				} else if (bodyEncoding === "base64" && typeof parsed.body === "string") {
					const decoded = base64ToBytes(parsed.body);
					if (!decoded) {
						pending.reject(
							new WssRelayTransportError(
								"corrupt_chunk",
								"Corrupted base64 in rpc_response",
								400,
							),
						);
						return;
					}
					bodyBytes = decoded;
				} else if (typeof parsed.body === "string") {
					bodyBytes = encoder.encode(parsed.body);
				} else {
					bodyJson = parsed.body;
					bodyBytes = encoder.encode(JSON.stringify(parsed.body));
				}

				pending.resolve({
					requestId,
					status,
					headers,
					bodyBytes,
					...(bodyJson !== undefined ? { bodyJson } : {}),
				});
				return;
			}

			case "rpc_response_chunk": {
				const requestId =
					typeof parsed.requestId === "string"
						? parsed.requestId
						: typeof parsed.request_id === "string"
							? parsed.request_id
							: "";
				const pending = this.pendingRpcs.get(requestId);
				if (!pending) return;

				const chunkIndex = parsed.chunk_index;
				const chunkTotal = parsed.chunk_total;
				const dataBase64 = parsed.dataBase64;
				const eof = parsed.eof === true;

				if (
					typeof chunkIndex !== "number" ||
					!Number.isInteger(chunkIndex) ||
					typeof chunkTotal !== "number" ||
					!Number.isInteger(chunkTotal) ||
					chunkTotal <= 0 ||
					chunkIndex < 0 ||
					chunkIndex >= chunkTotal ||
					typeof dataBase64 !== "string"
				) {
					pending.reject(
						new WssRelayTransportError(
							"corrupt_chunk",
							"Invalid rpc_response_chunk metadata",
							400,
						),
					);
					return;
				}

				const decoded = base64ToBytes(dataBase64);
				if (!decoded || decoded.byteLength > MAX_WSS_RPC_CHUNK_BYTES) {
					pending.reject(
						new WssRelayTransportError(
							"corrupt_chunk",
							"Corrupted or oversized rpc_response_chunk payload",
							400,
						),
					);
					return;
				}

				if (pending.chunkTotal === undefined) {
					pending.chunkTotal = chunkTotal;
					pending.chunks = new Array<Uint8Array | undefined>(chunkTotal);
				} else if (pending.chunkTotal !== chunkTotal) {
					pending.reject(
						new WssRelayTransportError(
							"corrupt_chunk",
							"Mismatched chunk_total in rpc_response_chunk",
							400,
						),
					);
					return;
				}

				if (!pending.chunks || pending.chunks[chunkIndex] !== undefined) {
					pending.reject(
						new WssRelayTransportError(
							"corrupt_chunk",
							`Duplicate chunk_index ${chunkIndex}`,
							400,
						),
					);
					return;
				}

				pending.totalBytes += decoded.byteLength;
				if (pending.totalBytes > this.maxPayloadBytes) {
					pending.reject(
						new WssRelayTransportError(
							"payload_too_large",
							`Reassembled RPC response exceeds maximum size of ${this.maxPayloadBytes} bytes`,
							413,
						),
					);
					return;
				}

				pending.chunks[chunkIndex] = decoded;
				pending.receivedCount += 1;

				if (eof && pending.receivedCount < pending.chunkTotal) {
					pending.reject(
						new WssRelayTransportError(
							"corrupt_chunk",
							`EOF received with missing response chunks (${pending.receivedCount}/${pending.chunkTotal})`,
							400,
						),
					);
					return;
				}

				if (pending.receivedCount < pending.chunkTotal) {
					pending.resetTimer?.();
					return;
				}

				if (pending.receivedCount === pending.chunkTotal) {
					const ordered: Uint8Array[] = [];
					for (let i = 0; i < pending.chunkTotal; i++) {
						const part = pending.chunks[i];
						if (!part) {
							pending.reject(
								new WssRelayTransportError(
									"corrupt_chunk",
									`Missing response chunk ${i}`,
									400,
								),
							);
							return;
						}
						ordered.push(part);
					}
					const bodyBytes = concatUint8Arrays(ordered, pending.totalBytes);
					pending.resolve({
						requestId,
						status: pending.chunkedStatus ?? 200,
						headers: pending.chunkedHeaders ?? {},
						bodyBytes,
					});
				}
				return;
			}

			case "rpc_chunk": {
				const requestId = typeof parsed.requestId === "string" ? parsed.requestId : "";
				const pending = this.pendingRpcs.get(requestId);
				if (!pending) return;
				const ev = parsed.event as WssRpcStreamEventType;
				if (ev !== "done" && ev !== "error") {
					pending.resetTimer?.();
				}
				pending.streamCallbacks?.onEvent(ev, parsed.data);
				if (ev === "done" || ev === "error") {
					pending.resolve({
						requestId,
						status: ev === "error" ? 500 : 200,
						headers: {},
						bodyBytes: new Uint8Array(0),
						bodyJson: parsed.data,
					});
				}
				return;
			}

			case "p2p_candidates":
			case "p2p_offer":
			case "p2p_answer":
			case "p2p_ice_candidate":
			case "p2p_close": {
				for (const listener of [...this.p2pSignalListeners]) {
					try {
						listener(parsed);
					} catch {
						// Isolate listener errors so WS loop and sibling listeners continue cleanly
					}
				}
				return;
			}

			case "chat_error": {
				if (parsed.requestId === "connection" && parsed.code === "bridge_offline") {
					this.rejectAllPending(
						new WssRelayTransportError(
							"bridge_offline",
							typeof parsed.message === "string"
								? parsed.message
								: "Bridge is offline",
							503,
						),
					);
				}
				return;
			}

			default:
				return;
		}
	}

	async close(): Promise<void> {
		if (this.closed) return;
		this.closed = true;
		this.clearReconnectTimer();
		this.stopHeartbeat();
		this.setState("closed");

		this.rejectAllPending(
			new WssRelayTransportError("connection_closed", "Transport closed"),
		);
		this.p2pSignalListeners.clear();

		const socket = this.ws;
		this.ws = null;
		if (
			socket &&
			(socket.readyState === WebSocket.OPEN ||
				socket.readyState === WebSocket.CONNECTING)
		) {
			await new Promise<void>((resolve) => {
				const fallback = setTimeout(resolve, 300);
				socket.addEventListener(
					"close",
					() => {
						clearTimeout(fallback);
						resolve();
					},
					{ once: true },
				);
				try {
					socket.close(1000, "Client closing");
				} catch {
					clearTimeout(fallback);
					resolve();
				}
			});
		}
	}
}
