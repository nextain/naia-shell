// @vitest-environment node
import crypto from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
	createBridgeServer,
	createRelayBridgeClient,
	createRelayServer,
	deriveBridgeIdFromPublicKey,
	generateBridgeIdentity,
} from "../../../../naia-bridge/dist/index.js";
import {
	MAX_WSS_P2P_SIGNALING_BYTES,
	MAX_WSS_RPC_CHUNK_BYTES,
	validateWssRelayUrl,
	WssRelayTransport,
	WssRelayTransportError,
} from "../wss-relay-transport";

describe("WssRelayTransport (B-P1-1 real relay-server integration & unit tests)", () => {
	const cleanups: Array<() => Promise<void>> = [];

	afterEach(async () => {
		while (cleanups.length > 0) {
			const fn = cleanups.pop();
			if (fn) {
				await fn().catch(() => {});
			}
		}
	});

	it("enforces wss:// for remote hosts while allowing loopback ws:// and rejecting credentials", () => {
		expect(validateWssRelayUrl("wss://api.naia.land/relay").ok).toBe(true);
		expect(validateWssRelayUrl("ws://127.0.0.1:3941").ok).toBe(true);
		expect(validateWssRelayUrl("ws://localhost:3941").ok).toBe(true);
		expect(validateWssRelayUrl("ws://api.naia.land/relay").ok).toBe(false);
		expect(validateWssRelayUrl("wss://user:pass@api.naia.land/relay").ok).toBe(false);
		expect(validateWssRelayUrl("https://api.naia.land/relay").ok).toBe(false);
	});

	it("pairs with real local relay-server, round-trips >150KB chunked RPC (<=64KB chunks), rejects auth failures, and supports AbortSignal", async () => {
		const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "naia-shell-wss-e2e-"));
		cleanups.push(() => fs.rm(tmpDir, { recursive: true, force: true }));

		const bridgeServer = await createBridgeServer({
			host: "127.0.0.1",
			port: 0,
			stateDir: path.join(tmpDir, "bridge-state"),
			workspaceDir: path.join(tmpDir, "workspace"),
		});
		cleanups.push(() => bridgeServer.close());

		const relayServer = await createRelayServer({
			host: "127.0.0.1",
			port: 0,
			rateLimitMaxPerIpBridge: 10,
		});
		cleanups.push(() => relayServer.close());

		const identity = generateBridgeIdentity();
		const bridgeId = deriveBridgeIdFromPublicKey(identity.publicKey);
		const bridgeClient = createRelayBridgeClient({
			relayUrl: relayServer.url,
			bridgeId,
			identity,
			pairingStore: bridgeServer.pairingStore,
			executionManager: bridgeServer.executionManager,
			pairingCode: bridgeServer.pairingCode,
			localBaseUrl: `http://${bridgeServer.host}:${bridgeServer.port}`,
		});
		cleanups.push(() => bridgeClient.close());
		await bridgeClient.ready;

		const transport = new WssRelayTransport({
			relayUrl: relayServer.url,
			bridgeId,
			heartbeatIntervalMs: 5_000,
			heartbeatTimeoutMs: 2_000,
			reconnectBaseDelayMs: 50,
		});
		cleanups.push(() => transport.close());

		await transport.connect();
		expect(transport.getState()).toBe("connected");

		// 1. Wrong pairing code must be rejected cleanly by relay pairingCodeHash check
		const wrongCode = bridgeServer.pairingCode === "000000" ? "111111" : "000000";
		const badPair = await transport.pair(wrongCode);
		expect(badPair.ok).toBe(false);
		if (!badPair.ok) {
			expect(badPair.errorCode).toBe("invalid_code");
			expect(badPair.status).toBe(401);
		}

		// 2. Unauthenticated RPC must return 401 invalid_token
		const unauthRes = await transport.request({
			method: "GET",
			path: "/v1/adapters",
			token: "forged-token",
		});
		expect(unauthRes.status).toBe(401);

		// 3. Valid pairing handshake succeeds and stores bearer token
		const pairRes = await transport.pair(bridgeServer.pairingCode);
		expect(pairRes.ok).toBe(true);
		if (!pairRes.ok) throw new Error("Expected pairing to succeed");
		expect(pairRes.token.length).toBeGreaterThan(20);
		expect(transport.getBearerToken()).toBe(pairRes.token);

		// 4. Small RPC: GET /v1/adapters
		const adaptersRes = await transport.request({
			method: "GET",
			path: "/v1/adapters",
		});
		expect(adaptersRes.status).toBe(200);

		// 5. Large >150KB chunked write & read round-trip (each chunk <= 64KB)
		expect(MAX_WSS_RPC_CHUNK_BYTES).toBe(64 * 1024);
		const largeText = crypto.randomBytes(110 * 1024).toString("base64"); // ~147 KiB text
		const writeRes = await transport.request({
			method: "POST",
			path: "/v1/fs/write",
			headers: { "content-type": "application/json" },
			body: { path: "shell-chunked.txt", text: largeText },
		});
		expect(writeRes.status).toBe(200);

		const readRes = await transport.request({
			method: "GET",
			path: "/v1/fs/read?path=shell-chunked.txt",
		});
		expect(readRes.status).toBe(200);
		const readPayload = JSON.parse(new TextDecoder().decode(readRes.bodyBytes)) as {
			ok: boolean;
			found: boolean;
			dataBase64: string;
		};
		expect(readPayload.ok).toBe(true);
		expect(readPayload.found).toBe(true);
		expect(Buffer.from(readPayload.dataBase64, "base64").toString("utf8")).toBe(largeText);

		// 6. AbortSignal cancellation before send rejects immediately with code "aborted"
		const preAborted = new AbortController();
		preAborted.abort();
		await expect(
			transport.request({ method: "GET", path: "/v1/adapters" }, { signal: preAborted.signal }),
		).rejects.toMatchObject({
			name: "WssRelayTransportError",
			code: "aborted",
		});
	});

	it("handles heartbeat pong timeout by reconnecting with exponential backoff against real relay-server", async () => {
		const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "naia-shell-wss-hb-"));
		cleanups.push(() => fs.rm(tmpDir, { recursive: true, force: true }));

		const relayServer = await createRelayServer({ host: "127.0.0.1", port: 0 });
		cleanups.push(() => relayServer.close());

		const bridgeServer = await createBridgeServer({
			host: "127.0.0.1",
			port: 0,
			stateDir: path.join(tmpDir, "bridge-state"),
		});
		cleanups.push(() => bridgeServer.close());

		const identity = generateBridgeIdentity();
		const bridgeId = deriveBridgeIdFromPublicKey(identity.publicKey);
		const bridgeClient = createRelayBridgeClient({
			relayUrl: relayServer.url,
			bridgeId,
			identity,
			pairingStore: bridgeServer.pairingStore,
			executionManager: bridgeServer.executionManager,
			pairingCode: bridgeServer.pairingCode,
			localBaseUrl: `http://${bridgeServer.host}:${bridgeServer.port}`,
		});
		cleanups.push(() => bridgeClient.close());
		await bridgeClient.ready;

		// Wrap WebSocket to drop the first pong so we deterministically verify heartbeat timeout -> reconnect
		let createdSockets = 0;
		let dropNextPong = true;
		const states: string[] = [];

		const transport = new WssRelayTransport({
			relayUrl: relayServer.url,
			bridgeId,
			heartbeatIntervalMs: 80,
			heartbeatTimeoutMs: 120,
			reconnectBaseDelayMs: 60,
			reconnectMaxDelayMs: 250,
			onStateChange: (s) => states.push(s),
			webSocketFactory: (url) => {
				createdSockets += 1;
				const realWs = new WebSocket(url);
				const origAdd = realWs.addEventListener.bind(realWs);
				realWs.addEventListener = ((
					type: string,
					listener: EventListenerOrEventListenerObject,
					options?: boolean | AddEventListenerOptions,
				) => {
					if (type === "message" && typeof listener === "function") {
						return origAdd(
							type,
							(ev: Event) => {
								const msgEv = ev as MessageEvent;
								if (
									dropNextPong &&
									typeof msgEv.data === "string" &&
									msgEv.data.includes('"type":"pong"')
								) {
									dropNextPong = false;
									return; // simulate missed pong -> heartbeat timeout
								}
								listener(ev);
							},
							options,
						);
					}
					return origAdd(type, listener, options);
				}) as typeof realWs.addEventListener;
				return realWs;
			},
		});
		cleanups.push(() => transport.close());

		await transport.connect();
		expect(createdSockets).toBe(1);

		// Wait for heartbeat timeout -> reconnecting -> connected (socket #2)
		for (let i = 0; i < 40 && (createdSockets < 2 || transport.getState() !== "connected"); i++) {
			await new Promise((r) => setTimeout(r, 40));
		}
		expect(createdSockets).toBeGreaterThanOrEqual(2);
		expect(states).toContain("reconnecting");
		expect(transport.getState()).toBe("connected");

		// Verify transport still works after reconnect
		const pairRes = await transport.pair(bridgeServer.pairingCode);
		expect(pairRes.ok).toBe(true);
		const healthRes = await transport.request({ method: "GET", path: "/health" });
		expect(healthRes.status).toBe(200);
	});

	it("aborts in-flight RPC via AbortSignal and sends rpc_abort to bridge", async () => {
		const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "naia-shell-wss-abort-"));
		cleanups.push(() => fs.rm(tmpDir, { recursive: true, force: true }));

		const relayServer = await createRelayServer({ host: "127.0.0.1", port: 0 });
		cleanups.push(() => relayServer.close());

		const bridgeServer = await createBridgeServer({
			host: "127.0.0.1",
			port: 0,
			stateDir: path.join(tmpDir, "bridge-state"),
		});
		cleanups.push(() => bridgeServer.close());

		let bridgeObservedAbort = false;
		const identity = generateBridgeIdentity();
		const bridgeId = deriveBridgeIdFromPublicKey(identity.publicKey);
		const bridgeClient = createRelayBridgeClient({
			relayUrl: relayServer.url,
			bridgeId,
			identity,
			pairingStore: bridgeServer.pairingStore,
			executionManager: bridgeServer.executionManager,
			pairingCode: bridgeServer.pairingCode,
			rpcHandler: async (inv) => {
				return await new Promise((resolve, reject) => {
					const timer = setTimeout(() => resolve({ status: 200, body: { ok: true } }), 5_000);
					inv.signal.addEventListener(
						"abort",
						() => {
							clearTimeout(timer);
							bridgeObservedAbort = true;
							reject(new Error("aborted"));
						},
						{ once: true },
					);
				});
			},
		});
		cleanups.push(() => bridgeClient.close());
		await bridgeClient.ready;

		const transport = new WssRelayTransport({
			relayUrl: relayServer.url,
			bridgeId,
			heartbeatIntervalMs: 10_000,
		});
		cleanups.push(() => transport.close());
		await transport.connect();
		const pairRes = await transport.pair(bridgeServer.pairingCode);
		expect(pairRes.ok).toBe(true);

		const ac = new AbortController();
		const reqPromise = transport.request(
			{ method: "POST", path: "/v1/exec", body: { command: "sleep" } },
			{ signal: ac.signal },
		);
		setTimeout(() => ac.abort(), 60);

		await expect(reqPromise).rejects.toBeInstanceOf(WssRelayTransportError);
		await expect(reqPromise).rejects.toMatchObject({ code: "aborted" });

		for (let i = 0; i < 30 && !bridgeObservedAbort; i++) {
			await new Promise((r) => setTimeout(r, 25));
		}
		expect(bridgeObservedAbort).toBe(true);
	});

	it("[R10-H1] slides inactivity timeout on incoming rpc_chunk frames so active streams outlive timeoutMs", async () => {
		const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "naia-wss-slide-"));
		cleanups.push(() => fs.rm(tmpDir, { recursive: true, force: true }));

		const relayServer = await createRelayServer({ host: "127.0.0.1", port: 0 });
		cleanups.push(() => relayServer.close());

		const bridgeServer = await createBridgeServer({
			host: "127.0.0.1",
			port: 0,
			stateDir: path.join(tmpDir, "bridge-state"),
		});
		cleanups.push(() => bridgeServer.close());

		const identity = generateBridgeIdentity();
		const bridgeId = deriveBridgeIdFromPublicKey(identity.publicKey);
		const bridgeClient = createRelayBridgeClient({
			relayUrl: relayServer.url,
			bridgeId,
			identity,
			pairingStore: bridgeServer.pairingStore,
			executionManager: bridgeServer.executionManager,
			pairingCode: bridgeServer.pairingCode,
			rpcHandler: async (req) => {
				if (req.path === "/v1/slow-stream") {
					// Emit 5 delta chunks spaced 45ms apart (~225ms total > 110ms timeoutMs)
					for (let i = 0; i < 5; i++) {
						await new Promise((r) => setTimeout(r, 45));
						req.emitStreamEvent("delta", { index: i });
					}
					await new Promise((r) => setTimeout(r, 45));
					req.emitStreamEvent("done", { completed: true });
					return { status: 200, streamed: true };
				}
				if (req.path === "/v1/stalled-stream") {
					// Emit 1 chunk then stall forever so inactivity timeout triggers
					req.emitStreamEvent("delta", { index: 0 });
					return await new Promise((resolve) => {
						req.signal.addEventListener(
							"abort",
							() => resolve({ status: 499, body: { error: "aborted" }, bodyEncoding: "json" }),
							{ once: true },
						);
					});
				}
				return { status: 404, body: { error: "not_found" }, bodyEncoding: "json" };
			},
		});
		cleanups.push(() => bridgeClient.close());
		await bridgeClient.ready;

		const transport = new WssRelayTransport({
			relayUrl: relayServer.url,
			bridgeId,
			heartbeatIntervalMs: 10_000,
		});
		cleanups.push(() => transport.close());
		await transport.connect();
		const pairRes = await transport.pair(bridgeServer.pairingCode);
		expect(pairRes.ok).toBe(true);

		const receivedEvents: Array<{ event: string; data: unknown }> = [];
		const streamRes = await transport.requestStream(
			{ method: "POST", path: "/v1/slow-stream", body: { stream: true } },
			{
				onEvent(event, data) {
					receivedEvents.push({ event, data });
				},
			},
			{ timeoutMs: 110 },
		);
		expect(streamRes.status).toBe(200);
		expect(receivedEvents).toEqual([
			{ event: "delta", data: { index: 0 } },
			{ event: "delta", data: { index: 1 } },
			{ event: "delta", data: { index: 2 } },
			{ event: "delta", data: { index: 3 } },
			{ event: "delta", data: { index: 4 } },
			{ event: "done", data: { completed: true } },
		]);

		// Verify a genuinely stalled stream still times out after inactivity
		const stalledEvents: Array<{ event: string; data: unknown }> = [];
		await expect(
			transport.requestStream(
				{ method: "POST", path: "/v1/stalled-stream", body: { stream: true } },
				{
					onEvent(event, data) {
						stalledEvents.push({ event, data });
					},
				},
				{ timeoutMs: 100 },
			),
		).rejects.toMatchObject({ code: "timeout" });
		expect(stalledEvents).toHaveLength(1);
	});

	it("validates and dispatches P2P signaling via sendP2pSignal/onP2pSignal without interfering with RPC", async () => {
		const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "naia-wss-p2p-sig-"));
		cleanups.push(() => fs.rm(tmpDir, { recursive: true, force: true }));

		const relayServer = await createRelayServer({ host: "127.0.0.1", port: 0 });
		cleanups.push(() => relayServer.close());

		const bridgeServer = await createBridgeServer({
			host: "127.0.0.1",
			port: 0,
			stateDir: path.join(tmpDir, "bridge-state"),
		});
		cleanups.push(() => bridgeServer.close());

		const identity = generateBridgeIdentity();
		const bridgeId = deriveBridgeIdFromPublicKey(identity.publicKey);
		const bridgeSignals: Array<Record<string, unknown>> = [];
		let bridgeClientRef: ReturnType<typeof createRelayBridgeClient> | null = null;
		const bridgeClient = createRelayBridgeClient({
			relayUrl: relayServer.url,
			bridgeId,
			identity,
			pairingStore: bridgeServer.pairingStore,
			executionManager: bridgeServer.executionManager,
			pairingCode: bridgeServer.pairingCode,
			localBaseUrl: `http://${bridgeServer.host}:${bridgeServer.port}`,
			directCandidatesProvider: () => [
				{ kind: "lan", url: `http://192.168.1.90:${bridgeServer.port}`, priority: 100 },
			],
			onP2pSignal: (frame) => {
				bridgeSignals.push(frame as unknown as Record<string, unknown>);
				if (frame.type === "p2p_offer") {
					bridgeClientRef?.sendP2pSignal({
						type: "p2p_answer",
						sessionId: frame.sessionId,
						bridgeId,
						sdp: "v=0\r\ns=ok-answer\r\n",
					});
				}
			},
		});
		bridgeClientRef = bridgeClient;
		cleanups.push(() => bridgeClient.close());
		await bridgeClient.ready;

		const transport = new WssRelayTransport({
			relayUrl: relayServer.url,
			bridgeId,
			autoReconnect: false,
			heartbeatIntervalMs: 10_000,
		});
		cleanups.push(() => transport.close());

		// Validation errors before connect
		expect(() => transport.sendP2pSignal({ type: "rpc_request" })).toThrowError(
			WssRelayTransportError,
		);
		try {
			transport.sendP2pSignal({ type: "not_p2p" });
		} catch (err) {
			expect(err).toMatchObject({ code: "protocol_error" });
		}
		try {
			transport.sendP2pSignal({
				type: "p2p_offer",
				sessionId: "sess-huge",
				bridgeId,
				sdp: "a".repeat(MAX_WSS_P2P_SIGNALING_BYTES + 64),
			});
		} catch (err) {
			expect(err).toMatchObject({ code: "payload_too_large" });
		}
		try {
			transport.sendP2pSignal({
				type: "p2p_close",
				sessionId: "sess-disconnected",
				bridgeId,
			});
		} catch (err) {
			expect(err).toMatchObject({ code: "not_connected" });
		}

		await transport.connect();
		const received: Array<Record<string, unknown>> = [];
		const unsubThrow = transport.onP2pSignal(() => {
			throw new Error("isolated listener failure");
		});
		const unsub = transport.onP2pSignal((frame) => {
			received.push(frame);
		});

		expect(bridgeClient.publishDirectCandidates("sess-wss-cand-1")).toBe(true);
		transport.sendP2pSignal({
			type: "p2p_offer",
			sessionId: "sess-wss-offer-1",
			bridgeId,
			sdp: "v=0\r\ns=client-offer\r\n",
		});

		// Concurrent RPC must still succeed cleanly while P2P signaling flows
		const healthRes = await transport.request({ method: "GET", path: "/health" });
		expect(healthRes.status).toBe(200);

		for (let i = 0; i < 40 && received.length < 2; i++) {
			await new Promise((r) => setTimeout(r, 20));
		}
		expect(received.some((f) => f.type === "p2p_candidates")).toBe(true);
		expect(received.some((f) => f.type === "p2p_answer")).toBe(true);
		expect(bridgeSignals.some((f) => f.type === "p2p_offer")).toBe(true);

		// Unsubscribe stops further delivery
		unsubThrow();
		unsub();
		const countAfterUnsub = received.length;
		expect(bridgeClient.publishDirectCandidates("sess-wss-cand-2")).toBe(true);
		await new Promise((r) => setTimeout(r, 60));
		expect(received.length).toBe(countAfterUnsub);
	});

	it("retires WebSocket on pairing abort/timeout with socket-identity guards against out-of-order, delayed-first, and late frames (Astra B4 / r1 Fix1 #1)", async () => {
		class FakeRelaySocket extends EventTarget {
			static readonly CONNECTING = 0;
			static readonly OPEN = 1;
			static readonly CLOSING = 2;
			static readonly CLOSED = 3;

			readonly url: string;
			readyState = FakeRelaySocket.CONNECTING;
			sentFrames: Array<Record<string, unknown>> = [];
			closeCalls: Array<{ code?: number; reason?: string }> = [];

			constructor(url: string) {
				super();
				this.url = url;
			}

			send(data: string): void {
				this.sentFrames.push(JSON.parse(data) as Record<string, unknown>);
			}

			open(): void {
				this.readyState = FakeRelaySocket.OPEN;
				this.dispatchEvent(new Event("open"));
			}

			emitMessage(payload: Record<string, unknown>): void {
				this.dispatchEvent(
					new MessageEvent("message", { data: JSON.stringify(payload) }),
				);
			}

			emitClose(code = 1000, reason = ""): void {
				this.readyState = FakeRelaySocket.CLOSED;
				this.dispatchEvent(
					Object.assign(new Event("close"), { code, reason }),
				);
			}

			close(code?: number, reason?: string): void {
				this.closeCalls.push({ code, reason });
				this.readyState = FakeRelaySocket.CLOSED;
				this.dispatchEvent(
					Object.assign(new Event("close"), {
						code: code ?? 1000,
						reason: reason ?? "",
					}),
				);
			}
		}

		const origWebSocket = globalThis.WebSocket;
		(globalThis as unknown as { WebSocket: unknown }).WebSocket = FakeRelaySocket;

		try {
			// Case 1 (Out-of-order): Abort #1 -> retires socket1 -> retry #2 opens socket2
			// -> #2 replies FIRST on socket2 -> #1's delayed stale token + failure + close arrive on retired socket1
			// -> #2 stays healthy with retry_token_fresh, state === "connected", and follow-up RPC succeeds!
			const sockets1: FakeRelaySocket[] = [];
			const transport1 = new WssRelayTransport({
				relayUrl: "wss://api.naia.land/relay",
				bridgeId: "br_ooo_retire",
				autoReconnect: false,
				heartbeatIntervalMs: 0,
				webSocketFactory: (url) => {
					const s = new FakeRelaySocket(url);
					sockets1.push(s);
					return s as unknown as WebSocket;
				},
			});
			cleanups.push(() => transport1.close());

			const connectP1 = transport1.connect();
			expect(sockets1).toHaveLength(1);
			const sock1 = sockets1[0];
			sock1.open();
			await connectP1;

			const abort1 = new AbortController();
			const pair1 = transport1.pairWithAccountToken({
				accountToken: "acct_tok_1",
				signal: abort1.signal,
			});
			abort1.abort();
			await expect(pair1).rejects.toMatchObject({ code: "aborted" });
			expect(sock1.closeCalls).toHaveLength(1);
			expect(sock1.closeCalls[0]).toMatchObject({
				code: 4002,
				reason: "pairing_aborted",
			});
			expect(transport1.getState()).toBe("disconnected");

			// Retry #2 immediately on the same transport -> opens fresh socket2
			const pair2 = transport1.pairWithAccountToken({
				accountToken: "acct_tok_2",
			});
			expect(sockets1).toHaveLength(2);
			const sock2 = sockets1[1];
			sock2.open();
			// Wait for pair2 to send client_pair on sock2
			await new Promise((r) => setTimeout(r, 0));
			expect(
				sock2.sentFrames.some(
					(f) => f.type === "client_pair" && f.accountToken === "acct_tok_2",
				),
			).toBe(true);

			// Deliver #2's response FIRST on socket2
			sock2.emitMessage({
				type: "client_pair_result",
				ok: true,
				token: "retry_token_fresh",
			});

			const res2 = await pair2;
			expect(res2).toMatchObject({ ok: true, token: "retry_token_fresh" });
			expect(transport1.getBearerToken()).toBe("retry_token_fresh");
			expect(transport1.getState()).toBe("connected");

			// Inject #1's delayed stale token, delayed failure, and late close event on retired socket1
			sock1.emitMessage({
				type: "client_pair_result",
				ok: true,
				token: "old_token_stale",
			});
			sock1.emitMessage({
				type: "client_pair_result",
				ok: false,
				errorCode: "old_failure",
			});
			sock1.emitClose(4002, "pairing_aborted");

			// State and bearerToken MUST remain intact on socket2
			expect(transport1.getBearerToken()).toBe("retry_token_fresh");
			expect(transport1.getState()).toBe("connected");

			// Follow-up RPC on socket2 succeeds cleanly
			const rpcPromise = transport1.request({ method: "GET", path: "/health" });
			const rpcFrame = sock2.sentFrames.find((f) => f.type === "rpc_request");
			expect(rpcFrame).toBeDefined();
			expect(rpcFrame?.token).toBe("retry_token_fresh");
			sock2.emitMessage({
				type: "rpc_response",
				requestId: rpcFrame!.requestId,
				status: 200,
				headers: {},
				body: { ok: true },
			});
			const rpcRes = await rpcPromise;
			expect(rpcRes.status).toBe(200);
			expect(rpcRes.bodyJson).toEqual({ ok: true });

			// Case 2 (Delayed-first): Abort #1 -> retry #2 (socket2) -> inject #1's delayed frames on socket1
			// BEFORE socket2 replies -> then deliver #2's response on socket2 -> #2 gets ONLY its own response
			const sockets2: FakeRelaySocket[] = [];
			const transport2 = new WssRelayTransport({
				relayUrl: "wss://api.naia.land/relay",
				bridgeId: "br_delayed_first",
				autoReconnect: false,
				heartbeatIntervalMs: 0,
				webSocketFactory: (url) => {
					const s = new FakeRelaySocket(url);
					sockets2.push(s);
					return s as unknown as WebSocket;
				},
			});
			cleanups.push(() => transport2.close());

			const connectP2 = transport2.connect();
			sockets2[0].open();
			await connectP2;

			const abort2 = new AbortController();
			const pairDelayed1 = transport2.pairWithAccountToken({
				accountToken: "acct_tok_old",
				signal: abort2.signal,
			});
			abort2.abort();
			await expect(pairDelayed1).rejects.toMatchObject({ code: "aborted" });
			expect(sockets2[0].closeCalls[0]).toMatchObject({
				code: 4002,
				reason: "pairing_aborted",
			});

			const pairDelayed2 = transport2.pairWithAccountToken({
				accountToken: "acct_tok_retry",
			});
			expect(sockets2).toHaveLength(2);
			sockets2[1].open();
			await new Promise((r) => setTimeout(r, 0));

			// Inject #1's delayed failure & token on retired socket1 BEFORE socket2 replies
			sockets2[0].emitMessage({
				type: "client_pair_result",
				ok: false,
				errorCode: "old_failure",
			});
			sockets2[0].emitMessage({
				type: "client_pair_result",
				ok: true,
				token: "old_token_should_be_ignored",
			});
			expect(transport2.getBearerToken()).toBeNull();

			// Now deliver #2's response on socket2
			sockets2[1].emitMessage({
				type: "client_pair_result",
				ok: true,
				token: "retry_token_clean",
			});

			const resDelayed2 = await pairDelayed2;
			expect(resDelayed2).toMatchObject({ ok: true, token: "retry_token_clean" });
			expect(transport2.getBearerToken()).toBe("retry_token_clean");
			expect(transport2.getState()).toBe("connected");

			// Case 3 (Timeout retirement): pair() times out -> retires socket1 -> retry opens socket2
			// and succeeds cleanly despite late frames on socket1
			const sockets3: FakeRelaySocket[] = [];
			const transport3 = new WssRelayTransport({
				relayUrl: "wss://api.naia.land/relay",
				bridgeId: "br_timeout_retire",
				autoReconnect: false,
				heartbeatIntervalMs: 0,
				webSocketFactory: (url) => {
					const s = new FakeRelaySocket(url);
					sockets3.push(s);
					return s as unknown as WebSocket;
				},
			});
			cleanups.push(() => transport3.close());

			const connectP3 = transport3.connect();
			sockets3[0].open();
			await connectP3;

			const timedOutPair = transport3.pair("111111", { timeoutMs: 25 });
			await expect(timedOutPair).rejects.toMatchObject({ code: "timeout" });
			expect(sockets3[0].closeCalls[0]).toMatchObject({
				code: 4002,
				reason: "pairing_timeout",
			});
			expect(transport3.getState()).toBe("disconnected");

			const retryPair = transport3.pair("222222", { timeoutMs: 5_000 });
			expect(sockets3).toHaveLength(2);
			sockets3[1].open();
			await new Promise((r) => setTimeout(r, 0));

			// Late frame on retired socket1 must be ignored
			sockets3[0].emitMessage({
				type: "client_pair_result",
				ok: true,
				token: "late_timeout_token",
			});
			expect(transport3.getBearerToken()).toBeNull();

			sockets3[1].emitMessage({
				type: "client_pair_result",
				ok: true,
				token: "fresh_after_timeout_token",
			});
			const resRetry = await retryPair;
			expect(resRetry).toMatchObject({
				ok: true,
				token: "fresh_after_timeout_token",
			});
			expect(transport3.getBearerToken()).toBe("fresh_after_timeout_token");
			expect(transport3.getState()).toBe("connected");
		} finally {
			(globalThis as unknown as { WebSocket: unknown }).WebSocket = origWebSocket;
		}
	});

	it("recovers from connect timeout and consecutive outage timeouts when autoReconnect is true", async () => {
		class DelayedCloseFakeSocket extends EventTarget {
			static readonly CONNECTING = 0;
			static readonly OPEN = 1;
			static readonly CLOSING = 2;
			static readonly CLOSED = 3;

			readonly url: string;
			readyState = DelayedCloseFakeSocket.CONNECTING;
			closeCalls: Array<{ code?: number; reason?: string }> = [];

			constructor(url: string) {
				super();
				this.url = url;
			}

			open(): void {
				this.readyState = DelayedCloseFakeSocket.OPEN;
				this.dispatchEvent(new Event("open"));
			}

			close(code?: number, reason?: string): void {
				this.closeCalls.push({ code, reason });
				this.readyState = DelayedCloseFakeSocket.CLOSING;
			}

			emitClose(code = 1000, reason = ""): void {
				this.readyState = DelayedCloseFakeSocket.CLOSED;
				this.dispatchEvent(Object.assign(new Event("close"), { code, reason }));
			}
		}

		const origWebSocket = globalThis.WebSocket;
		(globalThis as unknown as { WebSocket: unknown }).WebSocket = DelayedCloseFakeSocket;
		vi.useFakeTimers();

		try {
			const sockets: DelayedCloseFakeSocket[] = [];
			const states: string[] = [];
			const transport = new WssRelayTransport({
				relayUrl: "wss://api.naia.land/relay",
				bridgeId: "br_timeout_autoreconnect",
				autoReconnect: true,
				heartbeatIntervalMs: 0,
				reconnectBaseDelayMs: 50,
				reconnectMaxDelayMs: 500,
				onStateChange: (s) => states.push(s),
				webSocketFactory: (url) => {
					const s = new DelayedCloseFakeSocket(url);
					sockets.push(s);
					return s as unknown as WebSocket;
				},
			});
			cleanups.push(() => transport.close());

			const connectPromise = transport.connect(50);
			const settledExpectation = expect(connectPromise).rejects.toMatchObject({
				name: "WssRelayTransportError",
				code: "timeout",
			});
			expect(sockets).toHaveLength(1);
			expect(transport.getState()).toBe("connecting");

			// 1st socket times out -> rejects with timeout, transitions to reconnecting
			await vi.advanceTimersByTimeAsync(50);
			await settledExpectation;
			expect(sockets[0].closeCalls).toEqual([{ code: 4000, reason: "connect_timeout" }]);
			expect(transport.getState()).toBe("reconnecting");
			expect(states).toEqual(["connecting", "reconnecting"]);

			// After reconnectBaseDelayMs (50ms), 2nd socket is automatically created
			await vi.advanceTimersByTimeAsync(50);
			expect(sockets).toHaveLength(2);
			expect(transport.getState()).toBe("reconnecting");

			// 2nd socket also times out (default connect timeout 10_000ms) -> schedules 3rd socket
			await vi.advanceTimersByTimeAsync(10_000);
			expect(sockets[1].closeCalls).toEqual([{ code: 4000, reason: "connect_timeout" }]);
			expect(transport.getState()).toBe("reconnecting");

			// Exponential backoff delay = 50 * 2^1 = 100ms -> 3rd socket created
			await vi.advanceTimersByTimeAsync(100);
			expect(sockets).toHaveLength(3);

			// 3rd socket opens -> transitions to connected
			sockets[2].open();
			expect(transport.getState()).toBe("connected");

			// Late close events from timed-out sockets #1 and #2 must NOT disconnect active socket #3
			sockets[0].emitClose(4000, "connect_timeout");
			sockets[1].emitClose(4000, "connect_timeout");
			expect(transport.getState()).toBe("connected");
			await vi.advanceTimersByTimeAsync(500);
			expect(sockets).toHaveLength(3);
			expect(transport.getState()).toBe("connected");
		} finally {
			vi.useRealTimers();
			(globalThis as unknown as { WebSocket: unknown }).WebSocket = origWebSocket;
		}
	});

	it("transitions immediately to disconnected on connect timeout when autoReconnect is false and allows clean manual retry", async () => {
		class DelayedCloseFakeSocket extends EventTarget {
			static readonly CONNECTING = 0;
			static readonly OPEN = 1;
			static readonly CLOSING = 2;
			static readonly CLOSED = 3;

			readonly url: string;
			readyState = DelayedCloseFakeSocket.CONNECTING;
			closeCalls: Array<{ code?: number; reason?: string }> = [];

			constructor(url: string) {
				super();
				this.url = url;
			}

			open(): void {
				this.readyState = DelayedCloseFakeSocket.OPEN;
				this.dispatchEvent(new Event("open"));
			}

			close(code?: number, reason?: string): void {
				this.closeCalls.push({ code, reason });
				this.readyState = DelayedCloseFakeSocket.CLOSING;
			}

			emitClose(code = 1000, reason = ""): void {
				this.readyState = DelayedCloseFakeSocket.CLOSED;
				this.dispatchEvent(Object.assign(new Event("close"), { code, reason }));
			}
		}

		const origWebSocket = globalThis.WebSocket;
		(globalThis as unknown as { WebSocket: unknown }).WebSocket = DelayedCloseFakeSocket;
		vi.useFakeTimers();

		try {
			const sockets: DelayedCloseFakeSocket[] = [];
			const states: string[] = [];
			const transport = new WssRelayTransport({
				relayUrl: "wss://api.naia.land/relay",
				bridgeId: "br_timeout_no_autoreconnect",
				autoReconnect: false,
				heartbeatIntervalMs: 0,
				reconnectBaseDelayMs: 50,
				onStateChange: (s) => states.push(s),
				webSocketFactory: (url) => {
					const s = new DelayedCloseFakeSocket(url);
					sockets.push(s);
					return s as unknown as WebSocket;
				},
			});
			cleanups.push(() => transport.close());

			const connectPromise = transport.connect(50);
			const settledExpectation = expect(connectPromise).rejects.toMatchObject({
				name: "WssRelayTransportError",
				code: "timeout",
			});
			expect(sockets).toHaveLength(1);
			expect(transport.getState()).toBe("connecting");

			// Timeout fires -> rejects with timeout and transitions immediately to disconnected
			await vi.advanceTimersByTimeAsync(50);
			await settledExpectation;
			expect(sockets[0].closeCalls).toEqual([{ code: 4000, reason: "connect_timeout" }]);
			expect(transport.getState()).toBe("disconnected");
			expect(states).toEqual(["connecting", "disconnected"]);

			// No automatic retry socket is scheduled
			await vi.advanceTimersByTimeAsync(10_000);
			expect(sockets).toHaveLength(1);
			expect(transport.getState()).toBe("disconnected");

			// Subsequent manual connect() opens a fresh socket cleanly
			const manualConnect = transport.connect(50);
			expect(sockets).toHaveLength(2);
			expect(transport.getState()).toBe("connecting");
			sockets[1].open();
			await manualConnect;
			expect(transport.getState()).toBe("connected");

			// Late close from timed-out socket #1 must NOT affect active socket #2
			sockets[0].emitClose(4000, "connect_timeout");
			expect(transport.getState()).toBe("connected");
		} finally {
			vi.useRealTimers();
			(globalThis as unknown as { WebSocket: unknown }).WebSocket = origWebSocket;
		}
	});
});
