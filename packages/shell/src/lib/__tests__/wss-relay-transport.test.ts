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
});
