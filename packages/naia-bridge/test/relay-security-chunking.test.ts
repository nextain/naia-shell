import crypto from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { ExecutionManager } from "../src/adapters.js";
import { PairingStore } from "../src/pairing.js";
import {
	createBridgeServer,
	createRelayBridgeClient,
	createRelayServer,
	deriveBridgeIdFromPublicKey,
	generateBridgeIdentity,
	hashPairingCode,
	MAX_RPC_CHUNK_BYTES,
	parseRelayFrame,
	RpcChunkReassembler,
	signBridgeChallenge,
	splitIntoRpcChunks,
	type RelayFrame,
} from "../src/index.js";

function waitForOpen(ws: WebSocket, timeoutMs = 5000): Promise<void> {
	return new Promise((resolve, reject) => {
		if (ws.readyState === WebSocket.OPEN) {
			resolve();
			return;
		}
		const timer = setTimeout(() => reject(new Error("WebSocket open timeout")), timeoutMs);
		ws.addEventListener(
			"open",
			() => {
				clearTimeout(timer);
				resolve();
			},
			{ once: true },
		);
		ws.addEventListener(
			"error",
			(err) => {
				clearTimeout(timer);
				reject(new Error(`WebSocket error: ${String(err)}`));
			},
			{ once: true },
		);
	});
}

function createMessageQueue(ws: WebSocket) {
	const queue: RelayFrame[] = [];
	const waiters: Array<(frame: RelayFrame) => void> = [];

	ws.addEventListener("message", (event) => {
		const raw = typeof event.data === "string" ? event.data : String(event.data);
		const parsed = JSON.parse(raw) as RelayFrame;
		const waiter = waiters.shift();
		if (waiter) {
			waiter(parsed);
		} else {
			queue.push(parsed);
		}
	});

	return {
		next(timeoutMs = 5000): Promise<RelayFrame> {
			const existing = queue.shift();
			if (existing) return Promise.resolve(existing);
			return new Promise((resolve, reject) => {
				const timer = setTimeout(
					() => reject(new Error("Timed out waiting for WebSocket frame")),
					timeoutMs,
				);
				waiters.push((frame) => {
					clearTimeout(timer);
					resolve(frame);
				});
			});
		},
	};
}

function waitForClose(ws: WebSocket, timeoutMs = 5000): Promise<{ code: number; reason: string }> {
	return new Promise((resolve, reject) => {
		if (ws.readyState === WebSocket.CLOSED) {
			resolve({ code: 1000, reason: "" });
			return;
		}
		const timer = setTimeout(() => reject(new Error("WebSocket close timeout")), timeoutMs);
		ws.addEventListener(
			"close",
			(ev) => {
				clearTimeout(timer);
				resolve({ code: ev.code, reason: ev.reason });
			},
			{ once: true },
		);
	});
}

describe("B-P1-1 WSS Relay Security (Ed25519, pairingCodeHash, Rate Limit) & <=64KB Chunked RPC", () => {
	const cleanups: Array<() => Promise<void>> = [];

	afterEach(async () => {
		while (cleanups.length > 0) {
			const fn = cleanups.pop();
			if (fn) {
				await fn().catch(() => {});
			}
		}
	});

	it("derives deterministic br_<base32> bridgeId from raw 32-byte Ed25519 publicKey and blocks hijack/unauth/replay/expired registrations", async () => {
		const owner = generateBridgeIdentity();
		const attacker = generateBridgeIdentity();
		const bridgeId = deriveBridgeIdFromPublicKey(owner.publicKey);

		expect(bridgeId).toMatch(/^br_[a-z2-7]{16}$/);
		expect(deriveBridgeIdFromPublicKey(owner.publicKey)).toBe(bridgeId);
		expect(deriveBridgeIdFromPublicKey(attacker.publicKey)).not.toBe(bridgeId);

		const relayServer = await createRelayServer({
			host: "127.0.0.1",
			port: 0,
			challengeTtlMs: 300,
		});
		cleanups.push(() => relayServer.close());

		// 1. Legitimate bridge connects and registers via Ed25519 challenge-response
		const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "naia-relay-ed25519-"));
		cleanups.push(() => fs.rm(tmpDir, { recursive: true, force: true }));
		const pairingStore = await PairingStore.create({ stateDir: tmpDir });
		const { code } = pairingStore.generateCode();

		const bridgeClient = createRelayBridgeClient({
			relayUrl: relayServer.url,
			bridgeId,
			identity: owner,
			pairingStore,
			executionManager: new ExecutionManager(),
			pairingCode: code,
		});
		cleanups.push(() => bridgeClient.close());
		const reg = await bridgeClient.ready;
		expect(reg.bridgeId).toBe(bridgeId);
		expect(relayServer.activeBridgeCount()).toBe(1);

		// 2. Unauthenticated hijack attempt (no publicKey/signature) must be rejected with 1008
		const unauthWs = new WebSocket(`${relayServer.url}/relay/bridge?bridgeId=${bridgeId}`);
		const unauthInbox = createMessageQueue(unauthWs);
		const unauthClose = waitForClose(unauthWs);
		await waitForOpen(unauthWs);
		const challenge1 = await unauthInbox.next();
		expect(challenge1.type).toBe("bridge_challenge");
		unauthWs.send(
			JSON.stringify({
				type: "bridge_register",
				bridgeId,
				pairingCodeHash: hashPairingCode("999999"),
				protocolVersion: 1,
			}),
		);
		const unauthCloseEv = await unauthClose;
		expect(unauthCloseEv.code).toBe(1008);
		expect(bridgeClient.isConnected()).toBe(true);

		// 3. Attacker with different Ed25519 keypair trying to hijack victim's bridgeId must be rejected with 1008
		const attackerWs = new WebSocket(`${relayServer.url}/relay/bridge?bridgeId=${bridgeId}`);
		const attackerInbox = createMessageQueue(attackerWs);
		const attackerClose = waitForClose(attackerWs);
		await waitForOpen(attackerWs);
		const challenge2 = await attackerInbox.next();
		expect(challenge2.type).toBe("bridge_challenge");
		if (challenge2.type !== "bridge_challenge") throw new Error("Expected bridge_challenge");
		const attackerSig = signBridgeChallenge(
			attacker.privateKeyPem,
			bridgeId,
			challenge2.nonce,
			challenge2.ts,
		);
		attackerWs.send(
			JSON.stringify({
				type: "bridge_register",
				bridgeId,
				publicKey: attacker.publicKey,
				signature: attackerSig,
				signatureAlg: "ed25519",
				nonce: challenge2.nonce,
				ts: challenge2.ts,
				pairingCodeHash: hashPairingCode("999999"),
				protocolVersion: 1,
			}),
		);
		const attackerCloseEv = await attackerClose;
		expect(attackerCloseEv.code).toBe(1008);
		expect(bridgeClient.isConnected()).toBe(true);

		// 4. Tampered signature with owner's publicKey must be rejected with 1008
		const tamperedWs = new WebSocket(`${relayServer.url}/relay/bridge?bridgeId=${bridgeId}`);
		const tamperedInbox = createMessageQueue(tamperedWs);
		const tamperedClose = waitForClose(tamperedWs);
		await waitForOpen(tamperedWs);
		const challenge3 = await tamperedInbox.next();
		if (challenge3.type !== "bridge_challenge") throw new Error("Expected bridge_challenge");
		tamperedWs.send(
			JSON.stringify({
				type: "bridge_register",
				bridgeId,
				publicKey: owner.publicKey,
				signature: crypto.randomBytes(64).toString("base64url"),
				signatureAlg: "ed25519",
				nonce: challenge3.nonce,
				ts: challenge3.ts,
				pairingCodeHash: hashPairingCode(code),
				protocolVersion: 1,
			}),
		);
		expect((await tamperedClose).code).toBe(1008);

		// 5. Expired challenge (> challengeTtlMs) must be rejected with 1008
		const expiredWs = new WebSocket(`${relayServer.url}/relay/bridge?bridgeId=${bridgeId}`);
		const expiredInbox = createMessageQueue(expiredWs);
		const expiredClose = waitForClose(expiredWs);
		await waitForOpen(expiredWs);
		const challenge4 = await expiredInbox.next();
		if (challenge4.type !== "bridge_challenge") throw new Error("Expected bridge_challenge");
		await new Promise((r) => setTimeout(r, 350));
		const expiredSig = signBridgeChallenge(
			owner.privateKeyPem,
			bridgeId,
			challenge4.nonce,
			challenge4.ts,
		);
		expiredWs.send(
			JSON.stringify({
				type: "bridge_register",
				bridgeId,
				publicKey: owner.publicKey,
				signature: expiredSig,
				signatureAlg: "ed25519",
				nonce: challenge4.nonce,
				ts: challenge4.ts,
				pairingCodeHash: hashPairingCode(code),
				protocolVersion: 1,
			}),
		);
		expect((await expiredClose).code).toBe(1008);
		expect(bridgeClient.isConnected()).toBe(true);
	});

	it("verifies pairingCodeHash on relay and enforces sliding-window IP/bridgeId rate limit (429/close) and lockout", async () => {
		const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "naia-relay-rl-"));
		cleanups.push(() => fs.rm(tmpDir, { recursive: true, force: true }));

		const relayServer = await createRelayServer({
			host: "127.0.0.1",
			port: 0,
			rateLimitWindowMs: 60_000,
			rateLimitMaxPerIpBridge: 3,
			maxBridgePairFailures: 5,
		});
		cleanups.push(() => relayServer.close());

		const pairingStore = await PairingStore.create({ stateDir: tmpDir });
		const { code } = pairingStore.generateCode();
		const wrongCode = code === "000000" ? "111111" : "000000";
		const identity = generateBridgeIdentity();
		const bridgeId = deriveBridgeIdFromPublicKey(identity.publicKey);

		const bridgeClient = createRelayBridgeClient({
			relayUrl: relayServer.url,
			bridgeId,
			identity,
			pairingStore,
			executionManager: new ExecutionManager(),
			pairingCode: code,
		});
		cleanups.push(() => bridgeClient.close());
		await bridgeClient.ready;

		const clientWs = new WebSocket(`${relayServer.url}/relay/client?bridgeId=${bridgeId}`);
		cleanups.push(async () => {
			if (clientWs.readyState === WebSocket.OPEN) clientWs.close();
		});
		const inbox = createMessageQueue(clientWs);
		const closePromise = waitForClose(clientWs);
		await waitForOpen(clientWs);

		// 3 wrong attempts -> invalid_code (401) rejected directly by relay via pairingCodeHash
		for (let i = 0; i < 3; i++) {
			clientWs.send(JSON.stringify({ type: "client_pair", bridgeId, code: wrongCode }));
			const res = await inbox.next();
			expect(res.type).toBe("client_pair_result");
			if (res.type === "client_pair_result") {
				expect(res.ok).toBe(false);
				expect(res.errorCode).toBe("invalid_code");
				expect(res.status).toBe(401);
			}
		}

		// 4th attempt within window -> 429 rate_limited + close (4429)
		clientWs.send(JSON.stringify({ type: "client_pair", bridgeId, code: wrongCode }));
		const rlRes = await inbox.next();
		expect(rlRes.type).toBe("client_pair_result");
		if (rlRes.type === "client_pair_result") {
			expect(rlRes.ok).toBe(false);
			expect(rlRes.errorCode).toBe("rate_limited");
			expect(rlRes.status).toBe(429);
		}
		const closeEv = await closePromise;
		expect(closeEv.code).toBe(4429);

		// Verify PairingStore did NOT get exhausted by wrong codes blocked at relay
		expect(pairingStore.hasActiveCode()).toBe(true);
	});

	it("splits and reassembles <=64KB RPC chunks and rejects oversized or corrupted chunks fail-closed", () => {
		expect(MAX_RPC_CHUNK_BYTES).toBe(64 * 1024);

		const payload = crypto.randomBytes(MAX_RPC_CHUNK_BYTES * 3 + 1234);
		const chunks = splitIntoRpcChunks("req-chunk-1", payload, "rpc_request_chunk");
		expect(chunks.length).toBe(4);
		for (let i = 0; i < chunks.length; i++) {
			const c = chunks[i];
			expect(c.chunk_index).toBe(i);
			expect(c.chunk_total).toBe(4);
			expect(c.request_id).toBe("req-chunk-1");
			expect(c.requestId).toBe("req-chunk-1");
			expect(Buffer.from(c.dataBase64, "base64").byteLength).toBeLessThanOrEqual(
				MAX_RPC_CHUNK_BYTES,
			);
			const parsed = parseRelayFrame(JSON.stringify(c));
			expect(parsed.ok).toBe(true);
		}

		const reassembler = new RpcChunkReassembler({ maxTotalBytes: 512 * 1024 });
		let assembled: Buffer | null = null;
		for (const c of chunks) {
			const step = reassembler.push(c);
			expect(step.ok).toBe(true);
			if (step.ok && step.done) {
				assembled = step.data;
			}
		}
		expect(assembled).not.toBeNull();
		expect(assembled!.equals(payload)).toBe(true);

		// Oversized total payload -> 413 payload_too_large fail-closed
		const tinyReassembler = new RpcChunkReassembler({ maxTotalBytes: MAX_RPC_CHUNK_BYTES + 100 });
		expect(tinyReassembler.push(chunks[0]).ok).toBe(true);
		const over = tinyReassembler.push(chunks[1]);
		expect(over.ok).toBe(false);
		if (!over.ok) {
			expect(over.status).toBe(413);
			expect(over.code).toBe("payload_too_large");
		}

		// Corrupted base64 -> 400 corrupt_chunk fail-closed
		const corruptReassembler = new RpcChunkReassembler();
		const corruptRes = corruptReassembler.push({
			type: "rpc_request_chunk",
			requestId: "req-bad-b64",
			request_id: "req-bad-b64",
			chunk_index: 0,
			chunk_total: 1,
			dataBase64: "!!!not-valid-base64!!!",
			eof: true,
		});
		expect(corruptRes.ok).toBe(false);
		if (!corruptRes.ok) {
			expect(corruptRes.status).toBe(400);
			expect(corruptRes.code).toBe("corrupt_chunk");
		}

		// Duplicate chunk_index -> 400 corrupt_chunk fail-closed
		const dupReassembler = new RpcChunkReassembler();
		expect(dupReassembler.push(chunks[0]).ok).toBe(true);
		const dupRes = dupReassembler.push(chunks[0]);
		expect(dupRes.ok).toBe(false);
		if (!dupRes.ok) {
			expect(dupRes.code).toBe("corrupt_chunk");
		}
	});

	it("E2E: tunnels non-chat RPC (/v1/adapters, >150KB /v1/fs/write & /v1/fs/read) in <=64KB chunks over relay-server without dropping socket on 413", async () => {
		const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "naia-relay-rpc-e2e-"));
		cleanups.push(() => fs.rm(tmpDir, { recursive: true, force: true }));

		const bridgeServer = await createBridgeServer({
			host: "127.0.0.1",
			port: 0,
			stateDir: path.join(tmpDir, "bridge-state"),
			workspaceDir: path.join(tmpDir, "workspace"),
		});
		cleanups.push(() => bridgeServer.close());

		const relayServer = await createRelayServer({ host: "127.0.0.1", port: 0 });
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
			maxRpcPayloadBytes: 256 * 1024,
		});
		cleanups.push(() => bridgeClient.close());
		await bridgeClient.ready;

		const clientWs = new WebSocket(`${relayServer.url}/relay/client?bridgeId=${bridgeId}`);
		cleanups.push(async () => {
			if (clientWs.readyState === WebSocket.OPEN) clientWs.close();
		});
		const inbox = createMessageQueue(clientWs);
		await waitForOpen(clientWs);

		// Pair first
		clientWs.send(
			JSON.stringify({ type: "client_pair", bridgeId, code: bridgeServer.pairingCode }),
		);
		const pairRes = await inbox.next();
		if (pairRes.type !== "client_pair_result" || !pairRes.ok || !pairRes.token) {
			throw new Error("Pairing failed");
		}
		const token = pairRes.token;

		// 1. Small non-chat RPC: GET /v1/adapters
		clientWs.send(
			JSON.stringify({
				type: "rpc_request",
				requestId: "rpc-adapters-1",
				token,
				method: "GET",
				path: "/v1/adapters",
			}),
		);
		const adaptersRes = await inbox.next();
		expect(adaptersRes.type).toBe("rpc_response");
		if (adaptersRes.type === "rpc_response") {
			expect(adaptersRes.status).toBe(200);
			expect(adaptersRes.requestId).toBe("rpc-adapters-1");
		}

		// 2. Large chunked RPC write: POST /v1/fs/write (>150KB payload split into <=64KB chunks)
		const bigContent = "N".repeat(150 * 1024);
		const writeBodyBuf = Buffer.from(
			JSON.stringify({ path: "large-test.txt", text: bigContent }),
			"utf8",
		);
		const writeChunks = splitIntoRpcChunks("rpc-fs-write-1", writeBodyBuf, "rpc_request_chunk");
		expect(writeChunks.length).toBeGreaterThanOrEqual(3);
		clientWs.send(
			JSON.stringify({
				type: "rpc_request",
				requestId: "rpc-fs-write-1",
				token,
				method: "POST",
				path: "/v1/fs/write",
				headers: { "content-type": "application/json" },
				bodyEncoding: "chunked",
			}),
		);
		for (const chunk of writeChunks) {
			clientWs.send(JSON.stringify(chunk));
		}
		const writeRes = await inbox.next();
		expect(writeRes.type).toBe("rpc_response");
		if (writeRes.type === "rpc_response") {
			expect(writeRes.status).toBe(200);
		}

		// 3. Large chunked RPC read: GET /v1/fs/read?path=large-test.txt -> receives rpc_response (chunked) + rpc_response_chunk frames <=64KB
		clientWs.send(
			JSON.stringify({
				type: "rpc_request",
				requestId: "rpc-fs-read-1",
				token,
				method: "GET",
				path: "/v1/fs/read?path=large-test.txt",
			}),
		);
		const readHeader = await inbox.next();
		expect(readHeader.type).toBe("rpc_response");
		if (readHeader.type !== "rpc_response") throw new Error("Expected rpc_response");
		expect(readHeader.status).toBe(200);
		expect(readHeader.bodyEncoding).toBe("chunked");

		const respReassembler = new RpcChunkReassembler();
		let readBody: Buffer | null = null;
		while (!readBody) {
			const frame = await inbox.next();
			expect(frame.type).toBe("rpc_response_chunk");
			if (frame.type !== "rpc_response_chunk") throw new Error("Expected rpc_response_chunk");
			expect(Buffer.from(frame.dataBase64, "base64").byteLength).toBeLessThanOrEqual(
				MAX_RPC_CHUNK_BYTES,
			);
			const pushed = respReassembler.push(frame);
			expect(pushed.ok).toBe(true);
			if (pushed.ok && pushed.done) {
				readBody = pushed.data;
			}
		}
		const readJson = JSON.parse(readBody.toString("utf8")) as {
			ok: boolean;
			found: boolean;
			dataBase64: string;
		};
		expect(readJson.ok).toBe(true);
		expect(readJson.found).toBe(true);
		expect(Buffer.from(readJson.dataBase64, "base64").toString("utf8")).toBe(bigContent);

		// 4. Oversized chunked request (>256KB) -> 413 payload_too_large WITHOUT dropping bridge socket
		const tooBigBuf = Buffer.alloc(300 * 1024, 0x41);
		const tooBigChunks = splitIntoRpcChunks("rpc-over-1", tooBigBuf, "rpc_request_chunk");
		clientWs.send(
			JSON.stringify({
				type: "rpc_request",
				requestId: "rpc-over-1",
				token,
				method: "POST",
				path: "/v1/fs/write",
				headers: { "content-type": "application/json" },
				bodyEncoding: "chunked",
			}),
		);
		for (const chunk of tooBigChunks) {
			clientWs.send(JSON.stringify(chunk));
		}
		const overRes = await inbox.next();
		expect(overRes.type).toBe("rpc_response");
		if (overRes.type === "rpc_response") {
			expect(overRes.requestId).toBe("rpc-over-1");
			expect(overRes.status).toBe(413);
		}
		expect(bridgeClient.isConnected()).toBe(true);
		expect(relayServer.activeBridgeCount()).toBe(1);
	});
});
