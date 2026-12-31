import { spawn } from "node:child_process";
import crypto from "node:crypto";
import http from "node:http";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { ExecutionManager } from "../src/adapters.js";
import { PairingStore } from "../src/pairing.js";
import {
	assertNoDisallowedCredentialFields,
	createRelayBridgeClient,
	createRelayServer,
	hashPairingCode,
	MAX_RELAY_FRAME_BYTES,
	parseRelayFrame,
	type RelayBridgeClientHandle,
	type RelayFrame,
	type RelayServerHandle,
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

async function createMockOpenAiServer(): Promise<{
	url: string;
	close: () => Promise<void>;
}> {
	const server = http.createServer((req, res) => {
		if (req.method !== "POST" || req.url !== "/v1/chat/completions") {
			res.writeHead(404);
			res.end();
			return;
		}
		const chunks: Buffer[] = [];
		req.on("data", (c: Buffer) => chunks.push(c));
		req.on("end", () => {
			const body = JSON.parse(Buffer.concat(chunks).toString("utf8")) as {
				messages?: Array<{ role?: string; content?: string }>;
			};
			const prompt =
				body.messages?.find((m) => m.role === "user")?.content ??
				body.messages?.[0]?.content ??
				"";
			res.writeHead(200, {
				"Content-Type": "text/event-stream",
				"Cache-Control": "no-cache",
				Connection: "keep-alive",
			});

			if (prompt.includes("SLOW_ABORT_TEST")) {
				res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: "chunk-1 " } }] })}\n\n`);
				const interval = setInterval(() => {
					if (res.writableEnded || res.destroyed) {
						clearInterval(interval);
						return;
					}
					res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: "tick " } }] })}\n\n`);
				}, 80);
				req.on("close", () => clearInterval(interval));
				return;
			}

			res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: "Hello " } }] })}\n\n`);
			res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: "via WSS relay!" } }] })}\n\n`);
			res.write("data: [DONE]\n\n");
			res.end();
		});
	});

	await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
	const addr = server.address();
	if (!addr || typeof addr === "string") {
		throw new Error("Failed to bind mock OpenAI server");
	}
	return {
		url: `http://127.0.0.1:${addr.port}`,
		close: () => new Promise<void>((resolve) => server.close(() => resolve())),
	};
}

describe("Phase 3 Outbound WSS Relay (Protocol, Server, Client, E2E)", () => {
	const cleanups: Array<() => Promise<void>> = [];

	afterEach(async () => {
		while (cleanups.length > 0) {
			const fn = cleanups.pop();
			if (fn) {
				await fn().catch(() => {});
			}
		}
	});

	it("validates relay frames, enforces 1 MiB limit, and rejects disallowed credential fields [§3.2]", () => {
		const validRegister = parseRelayFrame(
			JSON.stringify({
				type: "bridge_register",
				bridgeId: "pc-alpha-01",
				pairingCodeHash: hashPairingCode("123456"),
				protocolVersion: 1,
			}),
		);
		expect(validRegister.ok).toBe(true);

		// Reject disallowed credential fields
		for (const field of [
			"oauthToken",
			"refreshToken",
			"sshPrivateKey",
			"anthropicApiKey",
			"openaiApiKey",
			"googleOAuthToken",
		]) {
			expect(() =>
				assertNoDisallowedCredentialFields({
					type: "chat_stream_request",
					[field]: "secret-value",
				}),
			).toThrow(/disallowed_credential_field/);

			const parsed = parseRelayFrame(
				JSON.stringify({
					type: "chat_stream_request",
					requestId: "req-sec-1",
					bearerToken: "tok",
					adapter: "local-openai",
					nested: { [field]: "secret-value" },
				}),
			);
			expect(parsed.ok).toBe(false);
			if (!parsed.ok) {
				expect(parsed.code).toBe("disallowed_credential_field");
			}
		}

		// Reject frames larger than 1 MiB
		const oversized = JSON.stringify({
			type: "chat_delta",
			requestId: "req-big",
			text: "A".repeat(MAX_RELAY_FRAME_BYTES + 64),
		});
		const bigParsed = parseRelayFrame(oversized);
		expect(bigParsed.ok).toBe(false);
		if (!bigParsed.ok) {
			expect(bigParsed.code).toBe("frame_too_large");
		}
	});

	it("hashes pairing codes with sha512 (128 hex) by default, supports legacy sha256 (64 hex), and rejects weak/mismatched algorithms", () => {
		const code = "123456";
		const defaultHash = hashPairingCode(code);
		const expectedSha512 = crypto.createHash("sha512").update(code, "utf8").digest("hex");
		const expectedSha256 = crypto.createHash("sha256").update(code, "utf8").digest("hex");

		expect(defaultHash).toMatch(/^[0-9a-f]{128}$/);
		expect(defaultHash).toBe(expectedSha512);

		// Accepts sha512 (128 hex) with and without explicit pairingCodeHashAlg
		const sha512Explicit = parseRelayFrame(
			JSON.stringify({
				type: "bridge_register",
				bridgeId: "pc-sha512-01",
				pairingCodeHash: defaultHash,
				pairingCodeHashAlg: "sha512",
				protocolVersion: 1,
			}),
		);
		expect(sha512Explicit.ok).toBe(true);

		const sha512Implicit = parseRelayFrame(
			JSON.stringify({
				type: "bridge_register",
				bridgeId: "pc-sha512-02",
				pairingCodeHash: defaultHash,
				protocolVersion: 1,
			}),
		);
		expect(sha512Implicit.ok).toBe(true);

		// Accepts legacy sha256 (64 hex) for backward compatibility
		const sha256Legacy = parseRelayFrame(
			JSON.stringify({
				type: "bridge_register",
				bridgeId: "pc-sha256-01",
				pairingCodeHash: expectedSha256,
				protocolVersion: 1,
			}),
		);
		expect(sha256Legacy.ok).toBe(true);

		// Rejects disallowed algorithms and mismatched lengths fail-closed
		for (const badFrame of [
			{
				type: "bridge_register",
				bridgeId: "pc-bad-01",
				pairingCodeHash: crypto.createHash("md5").update(code, "utf8").digest("hex"),
				protocolVersion: 1,
			},
			{
				type: "bridge_register",
				bridgeId: "pc-bad-02",
				pairingCodeHash: crypto.createHash("sha1").update(code, "utf8").digest("hex"),
				protocolVersion: 1,
			},
			{
				type: "bridge_register",
				bridgeId: "pc-bad-03",
				pairingCodeHash: defaultHash,
				pairingCodeHashAlg: "md5",
				protocolVersion: 1,
			},
			{
				type: "bridge_register",
				bridgeId: "pc-bad-04",
				pairingCodeHash: expectedSha256,
				pairingCodeHashAlg: "sha512",
				protocolVersion: 1,
			},
		]) {
			const res = parseRelayFrame(JSON.stringify(badFrame));
			expect(res.ok).toBe(false);
			if (!res.ok) {
				expect(res.code).toBe("invalid_frame");
			}
		}
	});

	it("rejects remote plaintext ws:// URLs while allowing loopback ws://127.0.0.1 [§3.2, §9 Phase 3]", async () => {
		const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "naia-relay-url-"));
		cleanups.push(() => fs.rm(tmpDir, { recursive: true, force: true }));
		const pairingStore = await PairingStore.create({ stateDir: tmpDir });
		const { code } = pairingStore.generateCode();
		const executionManager = new ExecutionManager();

		expect(() =>
			createRelayBridgeClient({
				relayUrl: "ws://example.com/relay/bridge",
				bridgeId: "pc-remote-test",
				pairingStore,
				executionManager,
				pairingCode: code,
			}),
		).toThrow(/wss:\/\//i);

		expect(() =>
			createRelayBridgeClient({
				relayUrl: "ws://api.naia.land",
				bridgeId: "pc-remote-test",
				pairingStore,
				executionManager,
				pairingCode: code,
			}),
		).toThrow(/wss:\/\//i);
	});

	it("E2E: real WebSocket pair (single-use), local-openai stream (delta+done), abort, unauthorized rejection, and zero disk state on relay", async () => {
		const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "naia-relay-e2e-"));
		cleanups.push(() => fs.rm(tmpDir, { recursive: true, force: true }));

		const mockOpenAi = await createMockOpenAiServer();
		cleanups.push(() => mockOpenAi.close());

		const relayServer: RelayServerHandle = await createRelayServer({
			host: "127.0.0.1",
			port: 0,
		});
		cleanups.push(() => relayServer.close());

		const bridgeStateDir = path.join(tmpDir, "bridge-state");
		const pairingStore = await PairingStore.create({ stateDir: bridgeStateDir });
		const { code } = pairingStore.generateCode();
		const executionManager = new ExecutionManager();

		const bridgeId = "pc-e2e-bridge-01";
		const bridgeClient: RelayBridgeClientHandle = createRelayBridgeClient({
			relayUrl: relayServer.url,
			bridgeId,
			pairingStore,
			executionManager,
			pairingCode: code,
			heartbeatMs: 5000,
			reconnectDelayMs: 100,
		});
		cleanups.push(() => bridgeClient.close());

		const reg = await bridgeClient.ready;
		expect(reg.bridgeId).toBe(bridgeId);
		expect(reg.sessionId).toBeTruthy();
		expect(relayServer.activeBridgeCount()).toBe(1);

		// Connect external WebSocket client
		const clientWs = new WebSocket(`${relayServer.url}/relay/client?bridgeId=${bridgeId}`);
		cleanups.push(async () => {
			if (clientWs.readyState === WebSocket.OPEN || clientWs.readyState === WebSocket.CONNECTING) {
				clientWs.close();
			}
		});
		await waitForOpen(clientWs);
		const clientInbox = createMessageQueue(clientWs);

		// 1. Pair with 6-digit code
		clientWs.send(JSON.stringify({ type: "client_pair", bridgeId, code }));
		const pairRes = await clientInbox.next();
		expect(pairRes.type).toBe("client_pair_result");
		if (pairRes.type !== "client_pair_result") throw new Error("Expected client_pair_result");
		expect(pairRes.ok).toBe(true);
		expect(typeof pairRes.token).toBe("string");
		expect(pairRes.token!.length).toBeGreaterThan(20);
		const bearerToken = pairRes.token!;

		// 2. Single-use pairing code reuse must fail [H3]
		clientWs.send(JSON.stringify({ type: "client_pair", bridgeId, code }));
		const reuseRes = await clientInbox.next();
		expect(reuseRes.type).toBe("client_pair_result");
		if (reuseRes.type !== "client_pair_result") throw new Error("Expected client_pair_result");
		expect(reuseRes.ok).toBe(false);
		expect(reuseRes.errorCode).toBe("no_active_code");

		// 3. Unauthorized chat_stream_request must be rejected with invalid_token
		clientWs.send(
			JSON.stringify({
				type: "chat_stream_request",
				requestId: "req-unauth",
				bearerToken: "bad-token",
				adapter: "local-openai",
				endpoint: mockOpenAi.url,
				prompt: "hello",
			}),
		);
		const unauthErr = await clientInbox.next();
		expect(unauthErr.type).toBe("chat_error");
		if (unauthErr.type === "chat_error") {
			expect(unauthErr.requestId).toBe("req-unauth");
			expect(unauthErr.code).toBe("invalid_token");
		}

		// 4. Disallowed credential field in frame must be immediately rejected
		clientWs.send(
			JSON.stringify({
				type: "chat_stream_request",
				requestId: "req-cred-leak",
				bearerToken,
				adapter: "local-openai",
				endpoint: mockOpenAi.url,
				prompt: "hello",
				oauthToken: "should-never-pass",
			}),
		);
		const credErr = await clientInbox.next();
		expect(credErr.type).toBe("chat_error");
		if (credErr.type === "chat_error") {
			expect(credErr.code).toBe("disallowed_credential_field");
		}

		// 5. Authorized chat_stream_request -> chat_delta + chat_done
		clientWs.send(
			JSON.stringify({
				type: "chat_stream_request",
				requestId: "req-ok-1",
				bearerToken,
				adapter: "local-openai",
				endpoint: mockOpenAi.url,
				model: "mock-model",
				prompt: "Say hello",
			}),
		);
		const deltas: string[] = [];
		let gotDone = false;
		while (!gotDone) {
			const frame = await clientInbox.next();
			if (frame.type === "chat_delta" && frame.requestId === "req-ok-1") {
				deltas.push(frame.text);
			} else if (frame.type === "chat_done" && frame.requestId === "req-ok-1") {
				gotDone = true;
			} else if (frame.type === "chat_error") {
				throw new Error(`Unexpected chat_error: ${frame.code} ${frame.message}`);
			}
		}
		expect(deltas.join("")).toBe("Hello via WSS relay!");

		// 6. Streaming abort via chat_abort [M7]
		clientWs.send(
			JSON.stringify({
				type: "chat_stream_request",
				requestId: "req-abort-1",
				bearerToken,
				adapter: "local-openai",
				endpoint: mockOpenAi.url,
				model: "mock-model",
				prompt: "SLOW_ABORT_TEST",
			}),
		);
		let firstDelta = await clientInbox.next();
		while (firstDelta.type === "rpc_chunk" && firstDelta.event === "status") {
			firstDelta = await clientInbox.next();
		}
		expect(firstDelta.type).toBe("chat_delta");

		clientWs.send(
			JSON.stringify({
				type: "chat_abort",
				requestId: "req-abort-1",
				bearerToken,
			}),
		);

		let abortedErr = false;
		for (let i = 0; i < 10; i++) {
			const frame = await clientInbox.next();
			if (frame.type === "chat_error" && frame.requestId === "req-abort-1") {
				expect(frame.code).toBe("aborted");
				abortedErr = true;
				break;
			}
		}
		expect(abortedErr).toBe(true);

		// 7. Verify relay server wrote 0 state files to disk (only bridge-state exists in tmpDir)
		const topEntries = await fs.readdir(tmpDir);
		expect(topEntries).toEqual(["bridge-state"]);
	});

	it("rejects frames > 1 MiB with WebSocket close code 1009, handles bridge close cleanly, and returns bridge_offline for offline bridge", async () => {
		const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "naia-relay-edge-"));
		cleanups.push(() => fs.rm(tmpDir, { recursive: true, force: true }));

		const relayServer = await createRelayServer({ host: "127.0.0.1", port: 0 });
		cleanups.push(() => relayServer.close());

		// 1. Offline bridge request -> bridge_offline
		const offlineWs = new WebSocket(`${relayServer.url}/relay/client?bridgeId=offline-bridge-99`);
		const offlineInbox = createMessageQueue(offlineWs);
		const offlineClosePromise = waitForClose(offlineWs);
		await waitForOpen(offlineWs);
		const offlineFrame = await offlineInbox.next();
		expect(offlineFrame.type).toBe("chat_error");
		if (offlineFrame.type === "chat_error") {
			expect(offlineFrame.code).toBe("bridge_offline");
		}
		await offlineClosePromise;

		// 2. Register bridge, send > 1 MiB frame -> closed with 1009
		const pairingStore = await PairingStore.create({ stateDir: path.join(tmpDir, "st") });
		const { code } = pairingStore.generateCode();
		const bridgeClient = createRelayBridgeClient({
			relayUrl: relayServer.url,
			bridgeId: "pc-oversize-01",
			pairingStore,
			executionManager: new ExecutionManager(),
			pairingCode: code,
		});
		cleanups.push(() => bridgeClient.close());
		await bridgeClient.ready;

		const bigWs = new WebSocket(`${relayServer.url}/relay/client?bridgeId=pc-oversize-01`);
		const bigClosePromise = waitForClose(bigWs);
		await waitForOpen(bigWs);
		bigWs.send("X".repeat(MAX_RELAY_FRAME_BYTES + 1024));
		const closeEvent = await bigClosePromise;
		expect(closeEvent.code).toBe(1009);

		// 3. Bridge clean close removes active bridge and subsequent client gets bridge_offline
		await bridgeClient.close();
		expect(relayServer.activeBridgeCount()).toBe(0);

		const afterCloseWs = new WebSocket(`${relayServer.url}/relay/client?bridgeId=pc-oversize-01`);
		const afterInbox = createMessageQueue(afterCloseWs);
		const afterClosePromise = waitForClose(afterCloseWs);
		await waitForOpen(afterCloseWs);
		const afterFrame = await afterInbox.next();
		expect(afterFrame.type).toBe("chat_error");
		if (afterFrame.type === "chat_error") {
			expect(afterFrame.code).toBe("bridge_offline");
		}
		await afterClosePromise;
	});

	it("enforces Origin whitelist & bridgeId regex on upgrade and supports CLI --relay-url / --bridge-id flags", async () => {
		const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "naia-relay-cli-"));
		cleanups.push(() => fs.rm(tmpDir, { recursive: true, force: true }));

		const relayServer = await createRelayServer({ host: "127.0.0.1", port: 0 });
		cleanups.push(() => relayServer.close());

		// 1. Disallowed Origin must be rejected with HTTP 403 on WebSocket upgrade [H1]
		const badOriginStatus = await new Promise<number>((resolve, reject) => {
			const req = http.request({
				host: "127.0.0.1",
				port: relayServer.port,
				path: "/relay/client?bridgeId=valid-bridge-1",
				headers: {
					Upgrade: "websocket",
					Connection: "Upgrade",
					"Sec-WebSocket-Key": "dGhlIHNhbXBsZSBub25jZQ==",
					"Sec-WebSocket-Version": "13",
					Origin: "http://localhost.evil.com",
				},
			});
			req.on("response", (res) => {
				res.resume();
				resolve(res.statusCode ?? 0);
			});
			req.on("error", reject);
			req.end();
		});
		expect(badOriginStatus).toBe(403);

		// 2. Invalid bridgeId must be rejected with HTTP 400
		const badIdStatus = await new Promise<number>((resolve, reject) => {
			const req = http.request({
				host: "127.0.0.1",
				port: relayServer.port,
				path: "/relay/client?bridgeId=bad/id",
				headers: {
					Upgrade: "websocket",
					Connection: "Upgrade",
					"Sec-WebSocket-Key": "dGhlIHNhbXBsZSBub25jZQ==",
					"Sec-WebSocket-Version": "13",
				},
			});
			req.on("response", (res) => {
				res.resume();
				resolve(res.statusCode ?? 0);
			});
			req.on("error", reject);
			req.end();
		});
		expect(badIdStatus).toBe(400);

		// 3. CLI --relay-url + --bridge-id registers outbound and exits cleanly on stdin EOF
		const pkgRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
		const cliBin = path.join(pkgRoot, "bin", "naia-bridge.mjs");
		const child = spawn(
			process.execPath,
			[
				cliBin,
				"--port",
				"0",
				"--state-dir",
				path.join(tmpDir, "cli-state"),
				"--print-ready-json",
				"--relay-url",
				relayServer.url,
				"--bridge-id",
				"cli-relay-01",
			],
			{ stdio: ["pipe", "pipe", "pipe"] },
		);

		const readyLine = await new Promise<string>((resolve, reject) => {
			let buf = "";
			const timer = setTimeout(() => reject(new Error("CLI ready timeout")), 5000);
			child.stdout.on("data", (chunk: Buffer) => {
				buf += chunk.toString("utf8");
				const nl = buf.indexOf("\n");
				if (nl !== -1) {
					clearTimeout(timer);
					resolve(buf.slice(0, nl));
				}
			});
			child.on("exit", (code) => {
				clearTimeout(timer);
				reject(new Error(`CLI exited early with code ${String(code)}`));
			});
		});

		const readyJson = JSON.parse(readyLine) as {
			type: string;
			bridgeId?: string;
			pairingCode?: string;
		};
		expect(readyJson.type).toBe("ready");
		expect(readyJson.bridgeId).toBe("cli-relay-01");

		// Wait briefly for outbound registration to complete
		for (let i = 0; i < 40 && relayServer.activeBridgeCount() === 0; i++) {
			await new Promise((r) => setTimeout(r, 25));
		}
		expect(relayServer.activeBridgeCount()).toBe(1);

		const exitCode = await new Promise<number | null>((resolve) => {
			child.once("exit", (code) => resolve(code));
			child.stdin.end();
		});
		expect(exitCode).toBe(0);
	});
});
