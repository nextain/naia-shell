// @vitest-environment node
import fs from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
	createAccountRequestVerifier,
	createBridgeServer,
	createRelayBridgeClient,
	createRelayServer,
	hashPairingCode,
	loadOrCreateBridgeIdentity,
} from "../../../../../naia-bridge/dist/index.js";
import { AccountMasterDiscoveryClient } from "../account-master-discovery";
import {
	clearLocalBridgeToken,
	connectToAccountBridge,
	fetchLocalBridgeModels,
	getLocalBridgeToken,
	loadLocalBridgeConfig,
	resetLocalBridgeRelayTransport,
	resolveBridgeFetch,
} from "../local-bridge-client";

const cleanups: Array<() => Promise<unknown>> = [];

function createMemoryStorage(): Storage {
	const map = new Map<string, string>();
	return {
		get length() {
			return map.size;
		},
		clear() {
			map.clear();
		},
		getItem(key: string) {
			return map.has(key) ? (map.get(key) ?? null) : null;
		},
		key(index: number) {
			return [...map.keys()][index] ?? null;
		},
		removeItem(key: string) {
			map.delete(key);
		},
		setItem(key: string, value: string) {
			map.set(key, String(value));
		},
	};
}

beforeEach(() => {
	const ls = createMemoryStorage();
	const ss = createMemoryStorage();
	Object.defineProperty(globalThis, "localStorage", { value: ls, configurable: true, writable: true });
	Object.defineProperty(globalThis, "sessionStorage", { value: ss, configurable: true, writable: true });
	resetLocalBridgeRelayTransport();
	clearLocalBridgeToken();
});

afterEach(async () => {
	resetLocalBridgeRelayTransport();
	clearLocalBridgeToken();
	while (cleanups.length > 0) {
		await cleanups.pop()?.();
	}
});

async function startMockVerifier(tokenToAccount: Record<string, string>) {
	const srv = http.createServer((req, res) => {
		const m = /^Bearer\s+(.+)$/i.exec((req.headers.authorization ?? "").trim());
		const accountId = m ? tokenToAccount[m[1]] : undefined;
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

async function startMockLocalOpenAi(modelId: string) {
	const srv = http.createServer(async (req, res) => {
		if (req.method === "GET" && (req.url ?? "").endsWith("/v1/models")) {
			res.writeHead(200, { "Content-Type": "application/json" });
			res.end(JSON.stringify({ object: "list", data: [{ id: modelId, object: "model" }] }));
			return;
		}
		if (req.method === "POST" && (req.url ?? "").endsWith("/v1/chat/completions")) {
			res.writeHead(200, { "Content-Type": "text/event-stream; charset=utf-8" });
			res.write(
				`data: ${JSON.stringify({
					id: "chat-1",
					choices: [{ index: 0, delta: { content: `ACK:${modelId}` }, finish_reason: "stop" }],
				})}\n\n`,
			);
			res.write("data: [DONE]\n\n");
			res.end();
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

describe("Shell 1-Account Master Bridge Zero-Code Connect E2E", () => {
	it("discovers AI PC via AccountMasterDiscoveryClient, connects 1-click via connectToAccountBridge without pairing code, and fetches remote models + chat", async () => {
		const dir = await fs.mkdtemp(path.join(os.tmpdir(), "shell-one-account-e2e-"));
		cleanups.push(() => fs.rm(dir, { recursive: true, force: true }));

		const ACCOUNT_TOKEN = "shell-e2e-account-token-alice";
		const MODEL_ID = "alpha-glimmer-v5";

		const verifier = await startMockVerifier({ [ACCOUNT_TOKEN]: "acct-alice-shell" });
		cleanups.push(() => verifier.close());

		const mockLlm = await startMockLocalOpenAi(MODEL_ID);
		cleanups.push(() => mockLlm.close());

		const relay = await createRelayServer({
			host: "127.0.0.1",
			port: 0,
			verifyAccountRequest: createAccountRequestVerifier(verifier.url),
		});
		cleanups.push(() => relay.close());

		const stateDir = path.join(dir, "pc");
		const workspaceDir = path.join(dir, "ws");
		await fs.mkdir(workspaceDir, { recursive: true });
		const identity = await loadOrCreateBridgeIdentity(stateDir);

		const bridge = await createBridgeServer({
			host: "127.0.0.1",
			port: 0,
			stateDir,
			workspaceDir,
			workspaceAllow: [workspaceDir],
			identity,
		});
		cleanups.push(() => bridge.close());

		const relayClient = createRelayBridgeClient({
			relayUrl: relay.url,
			bridgeId: identity.bridgeId,
			identity,
			accountToken: ACCOUNT_TOKEN,
			role: "auto",
			deviceName: "Workstation-PC",
			platform: "pc",
			pairingStore: bridge.pairingStore,
			executionManager: bridge.executionManager,
			pairingCodeHash: hashPairingCode(bridge.pairingCode),
			localBaseUrl: `http://127.0.0.1:${bridge.port}`,
			heartbeatIntervalMs: 0,
		});
		cleanups.push(() => relayClient.close());
		await relayClient.ready;

		// Laptop shell discovers AI PC using AccountMasterDiscoveryClient
		const discovery = new AccountMasterDiscoveryClient({
			fetchImpl: fetch,
			defaultBaseUrl: `http://127.0.0.1:${relay.port}`,
		});
		const snap = await discovery.fetchAccountMaster({
			accountToken: ACCOUNT_TOKEN,
		});
		expect(snap.masterBridgeId).toBe(identity.bridgeId);
		expect(snap.bridges).toHaveLength(1);
		expect(snap.bridges[0]).toMatchObject({
			bridgeId: identity.bridgeId,
			deviceName: "Workstation-PC",
			role: "master",
			online: true,
		});

		// 1-click zero-code connect via connectToAccountBridge
		const connectRes = await connectToAccountBridge({
			relayUrl: snap.relayUrl,
			bridgeId: snap.masterBridgeId!,
			accountToken: ACCOUNT_TOKEN,
			deviceName: "Laptop-Web",
			platform: "web",
		});
		expect(connectRes.ok).toBe(true);
		expect(getLocalBridgeToken()).toBeTruthy();

		const savedCfg = loadLocalBridgeConfig();
		expect(savedCfg.transportMode).toBe("relay");
		expect(savedCfg.bridgeId).toBe(identity.bridgeId);
		expect(savedCfg.relayUrl).toBe(snap.relayUrl);

		// Fetch remote AI PC models over WSS relay
		const modelsResult = await fetchLocalBridgeModels(
			savedCfg.baseUrl,
			"local-openai",
			{
				endpoint: mockLlm.baseUrl,
			},
		);
		expect(modelsResult.ok).toBe(true);
		expect(modelsResult.models.map((m) => m.id)).toContain(MODEL_ID);

		// Execute a chat request over WSS relay using the auto-paired token
		const relayFetch = resolveBridgeFetch(fetch);
		const chatRes = await relayFetch(`${savedCfg.baseUrl}/v1/chat/stream`, {
			method: "POST",
			headers: {
				"Content-Type": "application/json",
				Authorization: `Bearer ${getLocalBridgeToken()}`,
			},
			body: JSON.stringify({
				adapter: "local-openai",
				model: MODEL_ID,
				endpoint: mockLlm.baseUrl,
				messages: [{ role: "user", content: "Ping" }],
			}),
		});
		expect(chatRes.status).toBe(200);
		const chatBody = await chatRes.text();
		expect(chatBody).toContain(`ACK:${MODEL_ID}`);
	}, 20_000);
});
