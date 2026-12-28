import fs from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
	createAccountRequestVerifier,
	createBridgeServer,
	createRelayBridgeClient,
	createRelayServer,
	ExecutionManager,
	hashPairingCode,
	loadOrCreateBridgeIdentity,
	PairingStore,
	type RelayBridgeClientHandle,
} from "../src/index.js";

const cleanups: Array<() => Promise<unknown>> = [];

afterEach(async () => {
	while (cleanups.length > 0) {
		await cleanups.pop()?.();
	}
});

async function until(fn: () => boolean, timeoutMs = 5_000): Promise<void> {
	const deadline = Date.now() + timeoutMs;
	while (Date.now() < deadline && !fn()) {
		await new Promise((r) => setTimeout(r, 20));
	}
	expect(fn()).toBe(true);
}

async function startMockAccountVerifier(
	tokenMap: Record<string, string>,
): Promise<{ url: string; close: () => Promise<void> }> {
	const srv = http.createServer((req, res) => {
		const auth = req.headers.authorization ?? "";
		const match = /^Bearer\s+(.+)$/i.exec(auth.trim());
		const accountId = match ? tokenMap[match[1]] : undefined;
		if (!accountId) {
			res.writeHead(401, { "Content-Type": "application/json" });
			res.end(JSON.stringify({ error: "unauthorized" }));
			return;
		}
		res.writeHead(200, { "Content-Type": "application/json" });
		res.end(JSON.stringify({ id: accountId, accountId }));
	});
	await new Promise<void>((resolve) => srv.listen(0, "127.0.0.1", resolve));
	const addr = srv.address();
	if (!addr || typeof addr === "string") throw new Error("Failed to bind mock verifier");
	return {
		url: `http://127.0.0.1:${addr.port}/v1/auth/me`,
		close: () => new Promise<void>((resolve) => srv.close(() => resolve())),
	};
}

async function startMockLocalOpenAi(modelId: string): Promise<{
	baseUrl: string;
	close: () => Promise<void>;
}> {
	const srv = http.createServer(async (req, res) => {
		const url = req.url ?? "/";
		if (req.method === "GET" && url.endsWith("/v1/models")) {
			res.writeHead(200, { "Content-Type": "application/json" });
			res.end(JSON.stringify({ object: "list", data: [{ id: modelId, object: "model" }] }));
			return;
		}
		if (req.method === "POST" && url.endsWith("/v1/chat/completions")) {
			let body = "";
			for await (const chunk of req) body += chunk;
			const parsed = JSON.parse(body || "{}") as { stream?: boolean };
			if (parsed.stream) {
				res.writeHead(200, {
					"Content-Type": "text/event-stream; charset=utf-8",
					"Cache-Control": "no-cache",
				});
				res.write(
					`data: ${JSON.stringify({
						id: "cmpl-1",
						object: "chat.completion.chunk",
						choices: [{ index: 0, delta: { content: "Hello from " }, finish_reason: null }],
					})}\n\n`,
				);
				res.write(
					`data: ${JSON.stringify({
						id: "cmpl-1",
						object: "chat.completion.chunk",
						choices: [{ index: 0, delta: { content: modelId }, finish_reason: "stop" }],
					})}\n\n`,
				);
				res.write("data: [DONE]\n\n");
				res.end();
				return;
			}
			res.writeHead(200, { "Content-Type": "application/json" });
			res.end(
				JSON.stringify({
					id: "cmpl-1",
					choices: [{ message: { role: "assistant", content: `Hello from ${modelId}` } }],
				}),
			);
			return;
		}
		res.writeHead(404);
		res.end();
	});
	await new Promise<void>((resolve) => srv.listen(0, "127.0.0.1", resolve));
	const addr = srv.address();
	if (!addr || typeof addr === "string") throw new Error("Failed to bind mock OpenAI");
	return {
		baseUrl: `http://127.0.0.1:${addr.port}`,
		close: () => new Promise<void>((resolve) => srv.close(() => resolve())),
	};
}

describe("1-Account 1-Bridge Auto-Relay & Zero-Code Same-Account Pairing E2E", () => {
	it("binds AI PC via /v1/account/bind, enforces cross-account & forged-frame security, pairs laptop zero-code, streams chat, promotes standby, and fixes dashboard/QR", async () => {
		const dir = await fs.mkdtemp(path.join(os.tmpdir(), "naia-auto-master-e2e-"));
		cleanups.push(() => fs.rm(dir, { recursive: true, force: true }));

		const TOKEN_A = "naia-acct-token-alice-secret-12345";
		const TOKEN_B = "naia-acct-token-bob-secret-67890";
		const MODEL_ID = "alpha-glimmer-v5";

		const verifier = await startMockAccountVerifier({
			[TOKEN_A]: "acct-alice",
			[TOKEN_B]: "acct-bob",
		});
		cleanups.push(() => verifier.close());

		const mockLlm = await startMockLocalOpenAi(MODEL_ID);
		cleanups.push(() => mockLlm.close());

		const relay = await createRelayServer({
			host: "127.0.0.1",
			port: 0,
			verifyAccountRequest: createAccountRequestVerifier(verifier.url),
		});
		cleanups.push(() => relay.close());

		// Start AI PC bridge server + outbound relay client (initially unbound, then bound via POST /v1/account/bind)
		const stateDir1 = path.join(dir, "pc1");
		const workspace1 = path.join(dir, "ws1");
		await fs.mkdir(workspace1, { recursive: true });
		const identity1 = await loadOrCreateBridgeIdentity(stateDir1);
		const controlToken = "ctrl-secret-e2e-token";
		let relayClient1: RelayBridgeClientHandle | null = null;

		const bridge1 = await createBridgeServer({
			host: "127.0.0.1",
			port: 0,
			stateDir: stateDir1,
			workspaceDir: workspace1,
			workspaceAllow: [workspace1],
			identity: identity1,
			controlToken,
			localLlmProviders: [{ id: "llama.cpp", baseUrl: mockLlm.baseUrl }],
			getRelayClient: () => relayClient1,
			controlApiOptions: {
				runningConfig: {
					version: 1,
					host: "127.0.0.1",
					port: 3940,
					allowNonLoopbackBind: false,
					workspaceAllow: [workspace1],
					sshAllow: [],
					originAllow: [],
					requireApproval: true,
					allowAutoApprove: false,
					allowExec: false,
					allowBrowser: false,
					allowBrowserLoopbackPorts: [],
					allowLanOpenAi: false,
					voiceEnabled: true,
					allowLanVoice: false,
					relayEnabled: true,
					relayUrl: relay.url,
					appUrl: "https://dev.naia.land/app",
					autoOpenBrowser: false,
					updatedAt: new Date().toISOString(),
				},
				getRelayClient: () => relayClient1,
			},
		});
		cleanups.push(() => bridge1.close());

		relayClient1 = createRelayBridgeClient({
			relayUrl: relay.url,
			bridgeId: identity1.bridgeId,
			identity: identity1,
			deviceName: "Workstation-PC",
			platform: "pc",
			pairingStore: bridge1.pairingStore,
			executionManager: bridge1.executionManager,
			pairingCodeHash: hashPairingCode(bridge1.pairingCode),
			localBaseUrl: `http://127.0.0.1:${bridge1.port}`,
			heartbeatIntervalMs: 0,
		});
		cleanups.push(() => relayClient1!.close());
		await relayClient1.ready;

		// 1. Pair locally on AI PC and bind Account A via POST /v1/account/bind
		const pairRes = await fetch(`http://127.0.0.1:${bridge1.port}/v1/pair/exchange`, {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ code: bridge1.pairingCode, deviceName: "AI-PC-Local", platform: "pc" }),
		});
		expect(pairRes.status).toBe(200);
		const { token: localPcToken } = (await pairRes.json()) as { token: string };

		const bindRes = await fetch(`http://127.0.0.1:${bridge1.port}/v1/account/bind`, {
			method: "POST",
			headers: {
				Authorization: `Bearer ${localPcToken}`,
				"Content-Type": "application/json",
			},
			body: JSON.stringify({
				accountToken: TOKEN_A,
				deviceName: "Workstation-PC",
				platform: "pc",
			}),
		});
		expect(bindRes.status).toBe(200);
		expect(await bindRes.json()).toMatchObject({
			ok: true,
			bound: true,
			bridgeId: identity1.bridgeId,
			deviceName: "Workstation-PC",
			relayActive: true,
		});

		// Verify account-binding.json is persisted with 0600 permissions and audit log never leaks TOKEN_A
		const bindingStat = await fs.stat(path.join(stateDir1, "account-binding.json"));
		expect(bindingStat.mode & 0o777).toBe(0o600);
		await bridge1.auditLogger.flush();
		const auditRaw = await fs.readFile(bridge1.auditLogger.filePath, "utf8");
		expect(auditRaw).not.toContain(TOKEN_A);

		// Wait for live relay re-registration as Account A Master (epoch 1)
		await until(
			() =>
				relayClient1?.getMasterLeaseStatus()?.state === "active_master" &&
				relayClient1?.getMasterLeaseStatus()?.masterEpoch === 1,
		);

		// 2. Verify /v1/control/status returns real br_... bridgeId & accountBound: true, and /v1/control/pairing/rotate returns relay connectUrl
		const ctrlStatusRes = await fetch(`http://127.0.0.1:${bridge1.port}/v1/control/status`, {
			headers: { "x-naia-control-token": controlToken },
		});
		expect(ctrlStatusRes.status).toBe(200);
		const ctrlStatus = (await ctrlStatusRes.json()) as { bridgeId: string; accountBound: boolean };
		expect(ctrlStatus.bridgeId).toBe(identity1.bridgeId);
		expect(ctrlStatus.bridgeId).toMatch(/^br_/);
		expect(ctrlStatus.accountBound).toBe(true);

		const rotateRes = await fetch(`http://127.0.0.1:${bridge1.port}/v1/control/pairing/rotate`, {
			method: "POST",
			headers: {
				"x-naia-control-token": controlToken,
				"Content-Type": "application/json",
			},
			body: JSON.stringify({ action: "rotate_code" }),
		});
		expect(rotateRes.status).toBe(200);
		const rotated = (await rotateRes.json()) as { code: string; connectUrl: string };
		expect(rotated.connectUrl).toContain("#naia-bridge?relay=");
		expect(rotated.connectUrl).toContain(`bridge=${identity1.bridgeId}`);
		expect(rotated.connectUrl).not.toContain("127.0.0.1%3A" + String(bridge1.port));

		// 3. Cross-account security: Account B sees 0 bridges & gets 403 cross_account_forbidden on client_pair; forged authMode rejected
		const relayHttp = `http://127.0.0.1:${relay.port}`;
		const bobDiscover = await fetch(`${relayHttp}/v1/account/master-bridge`, {
			headers: { Authorization: `Bearer ${TOKEN_B}` },
		});
		expect(bobDiscover.status).toBe(200);
		expect(await bobDiscover.json()).toMatchObject({
			accountId: "acct-bob",
			masterBridgeId: null,
			bridges: [],
		});

		const attackerWs = new WebSocket(`${relay.url}/relay/client?bridgeId=${identity1.bridgeId}`);
		cleanups.push(async () => attackerWs.close());
		const attackerFrames: Array<Record<string, unknown>> = [];
		attackerWs.addEventListener("message", (ev) => {
			attackerFrames.push(JSON.parse(String(ev.data)) as Record<string, unknown>);
		});
		await new Promise<void>((resolve) => attackerWs.addEventListener("open", () => resolve(), { once: true }));

		// Attempt 3a: Account B token against Account A's bridge -> 403 cross_account_forbidden
		attackerWs.send(
			JSON.stringify({
				type: "client_pair",
				bridgeId: identity1.bridgeId,
				code: "",
				accountToken: TOKEN_B,
			}),
		);
		await until(() => attackerFrames.length >= 1);
		expect(attackerFrames.shift()).toMatchObject({
			type: "client_pair_result",
			ok: false,
			errorCode: "cross_account_forbidden",
			status: 403,
		});

		// Attempt 3b: Forged authMode="account_verified" + verifiedAccountId="acct-alice" without valid code/accountToken -> stripped and rejected as invalid_code!
		attackerWs.send(
			JSON.stringify({
				type: "client_pair",
				bridgeId: identity1.bridgeId,
				code: "000000",
				authMode: "account_verified",
				verifiedAccountId: "acct-alice",
			}),
		);
		await until(() => attackerFrames.length >= 1);
		expect(attackerFrames.shift()).toMatchObject({
			type: "client_pair_result",
			ok: false,
			errorCode: "invalid_code",
			status: 401,
		});

		// 4. Laptop (Account A, ZERO pairing code, ZERO manual bridgeId): discovers Master -> zero-code client_pair -> fetches models -> streams chat turn!
		const aliceDiscover = await fetch(`${relayHttp}/v1/account/master-bridge`, {
			headers: { Authorization: `Bearer ${TOKEN_A}` },
		});
		expect(aliceDiscover.status).toBe(200);
		const aliceSnap = (await aliceDiscover.json()) as {
			accountId: string;
			masterBridgeId: string;
			masterEpoch: number;
			relayUrl: string;
			bridges: Array<{ bridgeId: string; deviceName: string; role: string; online: boolean }>;
		};
		expect(aliceSnap.masterBridgeId).toBe(identity1.bridgeId);
		expect(aliceSnap.masterEpoch).toBe(1);
		expect(aliceSnap.bridges[0]).toMatchObject({
			bridgeId: identity1.bridgeId,
			deviceName: "Workstation-PC",
			role: "master",
			online: true,
		});

		const laptopWs = new WebSocket(`${aliceSnap.relayUrl}/relay/client?bridgeId=${aliceSnap.masterBridgeId}`);
		cleanups.push(async () => laptopWs.close());
		const laptopFrames: Array<Record<string, unknown>> = [];
		laptopWs.addEventListener("message", (ev) => {
			laptopFrames.push(JSON.parse(String(ev.data)) as Record<string, unknown>);
		});
		await new Promise<void>((resolve) => laptopWs.addEventListener("open", () => resolve(), { once: true }));

		laptopWs.send(
			JSON.stringify({
				type: "client_pair",
				bridgeId: aliceSnap.masterBridgeId,
				code: "",
				accountToken: TOKEN_A,
				deviceName: "Alice-Laptop",
				platform: "web",
			}),
		);
		await until(() => laptopFrames.some((f) => f.type === "client_pair_result"));
		const pairResult = laptopFrames.shift() as { ok: boolean; token?: string; expiresAt?: number };
		expect(pairResult.ok).toBe(true);
		expect(typeof pairResult.token).toBe("string");
		const laptopToken = pairResult.token!;

		// Verify laptop device is visible in Connected Devices (revocable)
		expect(bridge1.pairingStore.listDevices().some((d) => d.deviceName === "Alice-Laptop")).toBe(true);

		// Fetch models over WSS RPC
		laptopWs.send(
			JSON.stringify({
				type: "rpc_request",
				requestId: "req-models-1",
				token: laptopToken,
				method: "GET",
				path: `/v1/models?adapter=local-openai&endpoint=${encodeURIComponent(mockLlm.baseUrl)}`,
			}),
		);
		await until(() => laptopFrames.some((f) => f.type === "rpc_response" && f.requestId === "req-models-1"));
		const modelsResp = laptopFrames.find((f) => f.type === "rpc_response" && f.requestId === "req-models-1") as {
			status: number;
			body: { models: Array<{ id: string }> };
		};
		expect(modelsResp.status).toBe(200);
		expect(modelsResp.body.models.map((m) => m.id)).toContain(MODEL_ID);

		// Stream chat turn over WSS relay
		laptopWs.send(
			JSON.stringify({
				type: "chat_stream_request",
				requestId: "req-chat-1",
				bearerToken: laptopToken,
				adapter: "local-openai",
				model: MODEL_ID,
				endpoint: mockLlm.baseUrl,
				messages: [{ role: "user", content: "Say hi" }],
			}),
		);
		await until(() => laptopFrames.some((f) => f.type === "chat_done" && f.requestId === "req-chat-1"));
		const chatText = laptopFrames
			.filter((f) => f.type === "chat_delta" && f.requestId === "req-chat-1")
			.map((f) => String(f.text ?? ""))
			.join("");
		expect(chatText).toBe(`Hello from ${MODEL_ID}`);

		// 5. Second PC registers as standby; promote switches Master (epoch 2) and fences PC #1
		const stateDir2 = path.join(dir, "pc2");
		const store2 = await PairingStore.create({ stateDir: stateDir2 });
		const code2 = store2.generateCode().code;
		const pc2 = createRelayBridgeClient({
			relayUrl: relay.url,
			accountToken: TOKEN_A,
			role: "auto",
			deviceName: "AI-PC-Office",
			platform: "pc",
			pairingStore: store2,
			executionManager: new ExecutionManager(),
			pairingCode: code2,
			heartbeatIntervalMs: 0,
		});
		cleanups.push(() => pc2.close());
		await pc2.ready;
		expect(pc2.getMasterLeaseStatus()).toMatchObject({
			state: "standby",
			role: "standby",
			masterEpoch: 1,
		});

		const promoRes = await fetch(`${relayHttp}/v1/account/master-bridge/promote`, {
			method: "POST",
			headers: {
				Authorization: `Bearer ${TOKEN_A}`,
				"Content-Type": "application/json",
			},
			body: JSON.stringify({ bridgeId: pc2.bridgeId }),
		});
		expect(promoRes.status).toBe(200);
		expect(await promoRes.json()).toMatchObject({
			ok: true,
			masterBridgeId: pc2.bridgeId,
			masterEpoch: 2,
		});

		await until(() => pc2.getMasterLeaseStatus()?.state === "active_master");
		await until(() => relayClient1?.getMasterLeaseStatus()?.state === "lease_expired_fenced");
		expect(pc2.getMasterLeaseStatus()?.masterEpoch).toBe(2);
	}, 20_000);
});
