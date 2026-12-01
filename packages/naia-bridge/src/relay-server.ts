import crypto from "node:crypto";
import http, { type IncomingMessage } from "node:http";
import type { Duplex } from "node:stream";
import {
	MAX_RELAY_FRAME_BYTES,
	parseRelayFrame,
	type RelayFrame,
	validateBridgeId,
} from "./relay-protocol.js";
import { validateOriginHeader } from "./security.js";

const WS_MAGIC_GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";

const OPCODE_CONTINUATION = 0x0;
const OPCODE_TEXT = 0x1;
const OPCODE_BINARY = 0x2;
const OPCODE_CLOSE = 0x8;
const OPCODE_PING = 0x9;
const OPCODE_PONG = 0xa;

export interface RelayServerOptions {
	host?: string;
	port?: number;
	extraAllowedOrigins?: string[];
	maxFrameBytes?: number;
}

export interface RelayServerHandle {
	server: http.Server;
	host: string;
	port: number;
	url: string;
	activeBridgeCount: () => number;
	activeClientCount: () => number;
	close: () => Promise<void>;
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

	constructor(
		private readonly socket: Duplex,
		private readonly maxFrameBytes: number,
		private readonly handlers: {
			onMessage: (text: string) => void;
			onClose: () => void;
		},
		initialHead?: Buffer,
	) {
		this.socket.on("data", (chunk: Buffer) => this.handleData(chunk));
		this.socket.on("close", () => this.markClosed());
		this.socket.on("error", () => this.markClosed());
		if (initialHead && initialHead.length > 0) {
			this.handleData(initialHead);
		}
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
				if (this.isOpen()) {
					this.socket.write(encodeWsFrame(OPCODE_PONG, unmasked));
				}
				continue;
			}
			if (opcode === OPCODE_PONG) {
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
				this.handlers.onMessage(fullPayload.toString("utf8"));
			}
		}
	}
}

interface BridgeEntry {
	bridgeId: string;
	sessionId: string;
	conn: WsConnection;
	registered: boolean;
}

interface ClientEntry {
	clientId: string;
	bridgeId: string;
	conn: WsConnection;
	requestIds: Set<string>;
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
 * Lightweight, zero-dependency RFC 6455 stateless WSS/WS relay server [§3.2, §9 Phase 3].
 * Keeps only ephemeral in-memory socket mappings; writes zero tokens, transcripts, or credentials to disk.
 */
export async function createRelayServer(
	options: RelayServerOptions = {},
): Promise<RelayServerHandle> {
	const bindHost = options.host ?? "127.0.0.1";
	const requestedPort = options.port ?? 0;
	const extraAllowedOrigins = options.extraAllowedOrigins ?? [];
	const maxFrameBytes = options.maxFrameBytes ?? MAX_RELAY_FRAME_BYTES;

	// Ephemeral in-memory routing tables only (deleted immediately on disconnect)
	const bridges = new Map<string, BridgeEntry>();
	const clients = new Map<string, ClientEntry>();
	const requestToClient = new Map<string, string>();
	const allConnections = new Set<WsConnection>();

	const server = http.createServer((_req, res) => {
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

		if (pathname === "/relay/bridge") {
			handleBridgeConnection(bridgeId, socket, head);
		} else {
			handleClientConnection(bridgeId, socket, head);
		}
	});

	function handleBridgeConnection(
		bridgeId: string,
		socket: Duplex,
		head: Buffer,
	): void {
		const sessionId = crypto.randomUUID();
		const entry: BridgeEntry = {
			bridgeId,
			sessionId,
			conn: null as unknown as WsConnection,
			registered: false,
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
						const prev = bridges.get(bridgeId);
						if (prev && prev.conn !== conn) {
							prev.conn.close(1000, "Replaced by new bridge connection");
						}
						entry.registered = true;
						bridges.set(bridgeId, entry);
						conn.sendJson({
							type: "bridge_registered",
							bridgeId,
							sessionId,
						});
						return;
					}

					if (!entry.registered) {
						conn.sendJson({
							type: "chat_error",
							requestId: "register",
							code: "not_registered",
							message: "Bridge must send bridge_register first",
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

					if (
						frame.type === "chat_delta" ||
						frame.type === "chat_done" ||
						frame.type === "chat_error"
					) {
						const clientId = requestToClient.get(frame.requestId);
						if (!clientId) return;
						const client = clients.get(clientId);
						if (client && client.bridgeId === bridgeId && client.conn.isOpen()) {
							client.conn.sendJson(frame);
						}
						if (frame.type === "chat_done" || frame.type === "chat_error") {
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
						// Notify clients with pending requests for this bridge
						for (const client of clients.values()) {
							if (client.bridgeId !== bridgeId) continue;
							for (const reqId of client.requestIds) {
								requestToClient.delete(reqId);
								client.conn.sendJson({
									type: "chat_error",
									requestId: reqId,
									code: "bridge_offline",
									message: "Bridge disconnected",
								});
							}
							client.requestIds.clear();
						}
					}
				},
			},
			head,
		);

		entry.conn = conn;
		allConnections.add(conn);
	}

	function handleClientConnection(
		bridgeId: string,
		socket: Duplex,
		head: Buffer,
	): void {
		const clientId = crypto.randomUUID();
		const entry: ClientEntry = {
			clientId,
			bridgeId,
			conn: null as unknown as WsConnection,
			requestIds: new Set<string>(),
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
						}
						return;
					}

					if (frame.type === "client_pair") {
						if (frame.bridgeId !== bridgeId) {
							conn.sendJson({
								type: "client_pair_result",
								ok: false,
								errorCode: "invalid_bridge_id",
							});
							return;
						}
						bridge.conn.sendJson({
							...frame,
							clientId,
						});
						return;
					}

					if (frame.type === "chat_stream_request") {
						requestToClient.set(frame.requestId, clientId);
						entry.requestIds.add(frame.requestId);
						bridge.conn.sendJson(frame);
						return;
					}

					if (frame.type === "chat_abort") {
						bridge.conn.sendJson(frame);
					}
				},
				onClose: () => {
					allConnections.delete(conn);
					clients.delete(clientId);
					for (const reqId of entry.requestIds) {
						requestToClient.delete(reqId);
					}
					entry.requestIds.clear();
				},
			},
			head,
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
	const actualPort = addr.port;
	const formattedHost = bindHost.includes(":") ? `[${bindHost}]` : bindHost;

	return {
		server,
		host: bindHost,
		port: actualPort,
		url: `ws://${formattedHost}:${actualPort}`,
		activeBridgeCount: () => bridges.size,
		activeClientCount: () => clients.size,
		close: async () => {
			for (const conn of [...allConnections]) {
				conn.close(1001, "Server shutting down");
			}
			allConnections.clear();
			bridges.clear();
			clients.clear();
			requestToClient.clear();
			await new Promise<void>((resolve) => {
				server.close(() => resolve());
			});
		},
	};
}
