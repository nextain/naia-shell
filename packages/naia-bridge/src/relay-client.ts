import crypto from "node:crypto";
import type { ExecutionManager } from "./adapters.js";
import type { PairingStore } from "./pairing.js";
import {
	hashPairingCode,
	MAX_RELAY_FRAME_BYTES,
	type PairingCodeHashAlg,
	parseRelayFrame,
	type RelayFrame,
	RELAY_PROTOCOL_VERSION,
	validateBridgeId,
} from "./relay-protocol.js";
import { rejectDisallowedRequestFields } from "./security.js";

export type RelayClientState =
	| "connecting"
	| "connected"
	| "reconnecting"
	| "closed";

export type EndpointValidatorFn = (
	endpoint: string,
) => Promise<{ ok: true } | { ok: false; reason: string }>;

export interface RelayBridgeClientOptions {
	relayUrl: string;
	bridgeId: string;
	pairingStore: PairingStore;
	executionManager: ExecutionManager;
	pairingCode?: string;
	pairingCodeHash?: string;
	validateEndpoint?: EndpointValidatorFn;
	reconnectDelayMs?: number;
	heartbeatMs?: number;
	webSocketFactory?: (url: string) => WebSocket;
	onStateChange?: (state: RelayClientState) => void;
}

export interface RelayBridgeClientHandle {
	readonly bridgeId: string;
	readonly ready: Promise<{ bridgeId: string; sessionId: string }>;
	isConnected: () => boolean;
	close: () => Promise<void>;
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

/**
 * Outbound WSS relay bridge client [§5.2 item 4, §9 Phase 3].
 * Connects outbound from user PC `naia-bridge` to the relay server,
 * handles local PairingStore verification and ExecutionManager streaming,
 * with heartbeat and exponential-backoff reconnection.
 */
export function createRelayBridgeClient(
	options: RelayBridgeClientOptions,
): RelayBridgeClientHandle {
	const urlCheck = validateRelayUrl(options.relayUrl);
	if (!urlCheck.ok) {
		throw new Error(urlCheck.reason);
	}
	if (!validateBridgeId(options.bridgeId)) {
		throw new Error(`Invalid bridgeId: ${options.bridgeId}`);
	}

	const bridgeId = options.bridgeId;
	const wsUrl = buildBridgeWebSocketUrl(urlCheck.url, bridgeId);
	const baseReconnectDelayMs = options.reconnectDelayMs ?? DEFAULT_RECONNECT_DELAY_MS;
	const heartbeatMs = options.heartbeatMs ?? DEFAULT_HEARTBEAT_MS;
	const wsFactory = options.webSocketFactory ?? ((url: string) => new WebSocket(url));

	const pairingCodeHash =
		options.pairingCode !== undefined
			? hashPairingCode(options.pairingCode)
			: options.pairingCodeHash ??
				options.pairingStore.getActiveCodeHashHex() ??
				hashPairingCode(crypto.randomBytes(16).toString("hex"));
	const pairingCodeHashAlg: PairingCodeHashAlg | undefined =
		pairingCodeHash.length === 128
			? "sha512"
			: pairingCodeHash.length === 64
				? "sha256"
				: undefined;

	let ws: WebSocket | null = null;
	let closed = false;
	let connected = false;
	let reconnectAttempt = 0;
	let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
	let heartbeatTimer: ReturnType<typeof setInterval> | null = null;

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

	function emitState(state: RelayClientState): void {
		options.onStateChange?.(state);
	}

	function sendFrame(frame: RelayFrame): void {
		if (!ws || ws.readyState !== WebSocket.OPEN) return;
		ws.send(JSON.stringify(frame));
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
		if (closed) return;
		emitState("reconnecting");
		const delay = Math.min(
			baseReconnectDelayMs * 2 ** reconnectAttempt,
			MAX_RECONNECT_DELAY_MS,
		);
		reconnectAttempt += 1;
		reconnectTimer = setTimeout(() => {
			reconnectTimer = null;
			if (!closed) {
				connect();
			}
		}, delay);
		reconnectTimer.unref?.();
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
			case "bridge_registered": {
				connected = true;
				reconnectAttempt = 0;
				emitState("connected");
				resolveReady({ bridgeId: frame.bridgeId, sessionId: frame.sessionId });
				break;
			}

			case "ping": {
				sendFrame({ type: "pong", ts: frame.ts });
				break;
			}

			case "pong": {
				break;
			}

			case "client_pair": {
				const clientIpKey = `relay:${frame.clientId ?? "client"}`;
				const result = await options.pairingStore.exchangeCode(
					frame.code,
					clientIpKey,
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
						...(frame.clientId !== undefined ? { clientId: frame.clientId } : {}),
					});
				}
				break;
			}

			case "chat_stream_request": {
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

				const disallowed = rejectDisallowedRequestFields(
					frame as unknown as Record<string, unknown>,
				);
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

				// Run turn concurrently so multiple requests can multiplex over the relay
				void options.executionManager.runChatTurn(
					{
						requestId: frame.requestId,
						adapter: frame.adapter,
						model: frame.model,
						target: frame.target,
						endpoint: frame.endpoint,
						messages: frame.messages,
						prompt: frame.prompt,
						cwd: frame.cwd,
					},
					{
						onDelta: (text) => {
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
							});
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

			default:
				break;
		}
	}

	function connect(): void {
		if (closed) return;
		emitState("connecting");
		const socket = wsFactory(wsUrl);
		ws = socket;

		socket.addEventListener("open", () => {
			if (closed) {
				socket.close();
				return;
			}
			sendFrame({
				type: "bridge_register",
				bridgeId,
				pairingCodeHash,
				...(pairingCodeHashAlg !== undefined ? { pairingCodeHashAlg } : {}),
				protocolVersion: RELAY_PROTOCOL_VERSION,
			});
			startHeartbeat();
		});

		socket.addEventListener("message", (event) => {
			const raw = typeof event.data === "string" ? event.data : String(event.data);
			void handleIncomingMessage(raw);
		});

		socket.addEventListener("close", () => {
			stopHeartbeat();
			connected = false;
			if (ws === socket) {
				ws = null;
			}
			if (!closed) {
				scheduleReconnect();
			}
		});

		socket.addEventListener("error", () => {
			// Close event handles reconnect
		});
	}

	connect();

	return {
		bridgeId,
		ready,
		isConnected: () => connected,
		close: async () => {
			if (closed) return;
			closed = true;
			connected = false;
			emitState("closed");

			if (reconnectTimer !== null) {
				clearTimeout(reconnectTimer);
				reconnectTimer = null;
			}
			stopHeartbeat();
			options.executionManager.abortAll();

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
