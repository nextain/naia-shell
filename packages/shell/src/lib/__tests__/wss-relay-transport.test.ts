// @vitest-environment node
import crypto from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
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

	it("tombstones aborted pairing waiters in FIFO order so delayed failure/token frames never steal retry slots (Astra B4)", async () => {
		class FakeRelaySocket extends EventTarget {
			static readonly CONNECTING = 0;
			static readonly OPEN = 1;
			static readonly CLOSING = 2;
			static readonly CLOSED = 3;

			readonly url: string;
			readyState = FakeRelaySocket.CONNECTING;
			sentFrames: Array<Record<string, unknown>> = [];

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

			close(): void {
				this.readyState = FakeRelaySocket.CLOSED;
				this.dispatchEvent(new CloseEvent("close"));
			}
		}

		const origWebSocket = globalThis.WebSocket;
		(globalThis as unknown as { WebSocket: unknown }).WebSocket = FakeRelaySocket;

		try {
			// Case 1: Delayed failure from aborted attempt #1 must NOT be delivered to retry #2
			let sock1: FakeRelaySocket | null = null;
			const transport1 = new WssRelayTransport({
				relayUrl: "wss://api.naia.land/relay",
				bridgeId: "br_fifo_fail",
				autoReconnect: false,
				heartbeatIntervalMs: 0,
				webSocketFactory: (url) => {
					sock1 = new FakeRelaySocket(url);
					return sock1 as unknown as WebSocket;
				},
			});
			cleanups.push(() => transport1.close());

			const connectP1 = transport1.connect();
			sock1!.open();
			await connectP1;

			const abort1 = new AbortController();
			const pair1 = transport1.pairWithAccountToken({
				accountToken: "acct_tok_1",
				signal: abort1.signal,
			});
			abort1.abort();
			await expect(pair1).rejects.toMatchObject({ code: "aborted" });

			const pair2 = transport1.pairWithAccountToken({
				accountToken: "acct_tok_2",
			});

			// Inject delayed failure for aborted #1, then actual failure for retry #2
			sock1!.emitMessage({
				type: "client_pair_result",
				ok: false,
				errorCode: "old_failure",
			});
			sock1!.emitMessage({
				type: "client_pair_result",
				ok: false,
				errorCode: "retry_failure",
			});

			const res2 = await pair2;
			expect(res2).toMatchObject({ ok: false, errorCode: "retry_failure" });

			// Case 2: Delayed token from aborted attempt #1 must NOT be delivered to retry #2
			let sock2: FakeRelaySocket | null = null;
			const transport2 = new WssRelayTransport({
				relayUrl: "wss://api.naia.land/relay",
				bridgeId: "br_fifo_tok",
				autoReconnect: false,
				heartbeatIntervalMs: 0,
				webSocketFactory: (url) => {
					sock2 = new FakeRelaySocket(url);
					return sock2 as unknown as WebSocket;
				},
			});
			cleanups.push(() => transport2.close());

			const connectP2 = transport2.connect();
			sock2!.open();
			await connectP2;

			const abort2 = new AbortController();
			const pairTok1 = transport2.pairWithAccountToken({
				accountToken: "acct_tok_old",
				signal: abort2.signal,
			});
			abort2.abort();
			await expect(pairTok1).rejects.toMatchObject({ code: "aborted" });

			const pairTok2 = transport2.pairWithAccountToken({
				accountToken: "acct_tok_retry",
			});

			// Inject delayed old_token for aborted #1, then retry_token for #2
			sock2!.emitMessage({
				type: "client_pair_result",
				ok: true,
				token: "old_token",
			});
			expect(transport2.getBearerToken()).toBeNull();

			sock2!.emitMessage({
				type: "client_pair_result",
				ok: true,
				token: "retry_token",
			});

			const resTok2 = await pairTok2;
			expect(resTok2).toMatchObject({ ok: true, token: "retry_token" });
			expect(transport2.getBearerToken()).toBe("retry_token");
		} finally {
			(globalThis as unknown as { WebSocket: unknown }).WebSocket = origWebSocket;
		}
	});
});
