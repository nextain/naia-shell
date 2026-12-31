import { afterEach, describe, expect, it } from "vitest";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
	assertNoSecretsInMasterState,
	BRIDGE_STATE_PROTOCOL_VERSION,
	BRIDGE_STATE_SCHEMA_VERSION,
	createBridgeServer,
	createRelayBridgeClient,
	createRelayServer,
	MasterLeaseClientTracker,
	MasterStateError,
	MasterStateStore,
	type BridgeServerHandle,
	type RelayBridgeClientHandle,
	type RelayServerHandle,
} from "../src/index.js";

const cleanups: Array<() => Promise<unknown>> = [];

afterEach(async () => {
	while (cleanups.length > 0) {
		await cleanups.pop()?.();
	}
});

async function makeTempDir(prefix = "naia-master-state-"): Promise<string> {
	const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
	cleanups.push(() => fs.rm(dir, { recursive: true, force: true }));
	return dir;
}

async function startBridge(
	extra: Partial<Parameters<typeof createBridgeServer>[0]> = {},
) {
	const dir = await makeTempDir();
	const stateDir = extra.stateDir ?? path.join(dir, "state");
	const handle: BridgeServerHandle = await createBridgeServer({
		stateDir,
		port: 0,
		...extra,
	});
	cleanups.push(() => handle.close());
	const baseUrl = `http://127.0.0.1:${handle.port}`;

	async function pairDevice(
		metadata?: { deviceName?: string; platform?: "pc" | "mobile" | "web" },
	) {
		const { code } = handle.pairingStore.generateCode();
		const res = await fetch(`${baseUrl}/v1/pair/exchange`, {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ code, ...metadata }),
		});
		expect(res.status).toBe(200);
		return (await res.json()) as {
			token: string;
			tokenId: string;
			expiresAt: number;
		};
	}

	const primary = await pairDevice({ deviceName: "Primary PC", platform: "pc" });

	const authedFetch = (
		route: string,
		init: RequestInit = {},
		bearer = primary.token,
	) =>
		fetch(`${baseUrl}${route}`, {
			...init,
			headers: {
				authorization: `Bearer ${bearer}`,
				...init.headers,
			},
		});

	return { dir, stateDir, handle, baseUrl, primary, pairDevice, authedFetch };
}

describe("master-state contract & fail-closed secret guard", () => {
	it("rejects nested secret keys and credential-like values without leaking values", () => {
		const secretSamples: Array<{ name: string; payload: unknown; secret: string }> = [
			{
				name: "nested apiKey",
				payload: { provider: { openaiApiKey: "val-secret-1111" } },
				secret: "val-secret-1111",
			},
			{
				name: "snake_case refresh_token",
				payload: { auth: { refresh_token: "val-refresh-2222" } },
				secret: "val-refresh-2222",
			},
			{
				name: "camelCase refreshToken",
				payload: { nested: [{ refreshToken: "val-refresh-3333" }] },
				secret: "val-refresh-3333",
			},
			{
				name: "password field",
				payload: { profile: { password: "super-secret-password-4444" } },
				secret: "super-secret-password-4444",
			},
			{
				name: "oauthSecret field",
				payload: { oauth: { oauthSecret: "oauth-val-5555" } },
				secret: "oauth-val-5555",
			},
			{
				name: "OpenAI sk- value in benign key",
				payload: { note: ["sk", "proj", "abcdef1234567890ABCDEF"].join("-") },
				secret: ["sk", "proj", "abcdef1234567890ABCDEF"].join("-"),
			},
			{
				name: "Google AIza value",
				payload: { note: `${"AIza"}SyD1234567890abcdefghij12345` },
				secret: `${"AIza"}SyD1234567890abcdefghij12345`,
			},
			{
				name: "GitHub ghp_ value",
				payload: { note: `${"ghp"}_1234567890abcdefghij1234567890` },
				secret: `${"ghp"}_1234567890abcdefghij1234567890`,
			},
			{
				name: "PEM private key",
				payload: {
					pem: `${"-----BEGIN "}PRIVATE KEY-----\nMIIEvQIBADANBgkqhkiG9w0BAQEFAASCBKcwggSj\n${"-----END "}PRIVATE KEY-----`,
				},
				secret: "MIIEvQIBADANBgkqhkiG9w0BAQEFAASCBKcwggSj",
			},
			{
				name: "Bearer header value",
				payload: { header: `Bearer ${"eyJ"}hbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9` },
				secret: `${"eyJ"}hbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9`,
			},
		];

		for (const sample of secretSamples) {
			let caught: unknown;
			try {
				assertNoSecretsInMasterState(sample.payload);
			} catch (err) {
				caught = err;
			}
			expect(caught, sample.name).toBeInstanceOf(MasterStateError);
			const err = caught as MasterStateError;
			expect(err.status).toBe(400);
			expect(err.error).toBe("secret_field_forbidden");
			expect(err.message).not.toContain(sample.secret);
			expect(JSON.stringify(err.details ?? {})).not.toContain(sample.secret);
		}
	});

	it("rejects prototype-pollution keys and permits benign non-secret fields", () => {
		const protoPayload = JSON.parse('{"nested":{"__proto__":{"admin":true}}}');
		expect(() => assertNoSecretsInMasterState(protoPayload)).toThrow(MasterStateError);
		try {
			assertNoSecretsInMasterState(protoPayload);
		} catch (err) {
			expect((err as MasterStateError).status).toBe(400);
			expect((err as MasterStateError).error).toBe("invalid_payload");
		}

		const ctorPayload = JSON.parse('{"constructor":{"prototype":{"x":1}}}');
		expect(() => assertNoSecretsInMasterState(ctorPayload)).toThrow(MasterStateError);

		expect(() =>
			assertNoSecretsInMasterState({
				language: "ko",
				theme: "dark",
				maxTokens: 4096,
				voice: { preset: "puliptts", speed: 1.0 },
			}),
		).not.toThrow();
	});
});

describe("MasterStateStore persistence, concurrency, and conflicts", () => {
	it("persists atomically across restarts with 0o600 permissions and serializes concurrent writes", async () => {
		const dir = await makeTempDir();
		const store = new MasterStateStore({ stateDir: dir });

		const patch1 = await store.applyPatch({
			baseRev: 0,
			masterEpoch: 1,
			deviceId: "dev-pc-1",
			domain: "settings",
			payload: { language: "ko", theme: "dark" },
		});
		expect(patch1).toMatchObject({
			ok: true,
			stateRev: 1,
			domainRev: 1,
			masterEpoch: 1,
			domain: "settings",
		});

		const stat = await fs.stat(store.stateFilePath);
		expect(stat.mode & 0o777).toBe(0o600);

		// Concurrent patches: with conflict_copy, all serialize cleanly with monotonic stateRev
		const results = await Promise.all([
			store.applyPatch({
				baseRev: 1,
				masterEpoch: 1,
				deviceId: "dev-a",
				domain: "memory",
				payload: [{ id: "m1", content: "first" }],
				conflictPolicy: "conflict_copy",
			}),
			store.applyPatch({
				baseRev: 1,
				masterEpoch: 1,
				deviceId: "dev-b",
				domain: "apps",
				payload: [{ appId: "notes", enabled: true }],
				conflictPolicy: "conflict_copy",
			}),
			store.applyPatch({
				baseRev: 1,
				masterEpoch: 1,
				deviceId: "dev-c",
				domain: "conversations",
				payload: [{ sessionId: "s1", title: "Hello" }],
				conflictPolicy: "conflict_copy",
			}),
		]);
		expect(results.map((r) => r.stateRev)).toEqual([2, 3, 4]);

		// Restart: new store instance reads persisted state
		const restarted = new MasterStateStore({ stateDir: dir });
		const meta = await restarted.getMeta({
			bridgeId: "br_test",
			role: "master",
			masterEpoch: 1,
		});
		expect(meta.stateRev).toBe(4);
		expect(meta.domains.settings.rev).toBe(1);
		expect(meta.domains.memory.rev).toBe(1);
		expect(meta.domains.apps.rev).toBe(1);
		expect(meta.domains.conversations.rev).toBe(1);

		const snap = await restarted.getSnapshot({
			bridgeId: "br_test",
			masterEpoch: 1,
		});
		expect(snap.unchanged).toBe(false);
		expect(snap.data.settings).toEqual({ language: "ko", theme: "dark" });
		expect(snap.data.memory).toEqual([{ id: "m1", content: "first" }]);
	});
});

describe("HTTP /v1/health and /v1/master-state/* routes", () => {
	it("exposes stateProtocolVersion and stateSchemaVersion on /health and /v1/health", async () => {
		const ctx = await startBridge();
		for (const route of ["/health", "/v1/health"]) {
			const res = await fetch(`${ctx.baseUrl}${route}`);
			expect(res.status).toBe(200);
			const body = (await res.json()) as Record<string, unknown>;
			expect(body.stateProtocolVersion).toBe(BRIDGE_STATE_PROTOCOL_VERSION);
			expect(body.stateSchemaVersion).toBe(BRIDGE_STATE_SCHEMA_VERSION);
		}
	});

	it("serves meta, full/filtered snapshot, and sinceRev unchanged optimization", async () => {
		const ctx = await startBridge({ bridgeId: "br_master_1" });

		const meta0 = await (await ctx.authedFetch("/v1/master-state/meta")).json();
		expect(meta0).toMatchObject({
			protocolVersion: 1,
			schemaVersion: 1,
			bridgeId: "br_master_1",
			role: "master",
			masterEpoch: 0,
			stateRev: 0,
		});

		const patchRes = await ctx.authedFetch("/v1/master-state/patch", {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({
				baseRev: 0,
				masterEpoch: 0,
				deviceId: "dev-pc-1",
				domain: "settings",
				payload: { theme: "midnight", fontScale: 1.1 },
			}),
		});
		expect(patchRes.status).toBe(200);
		expect(await patchRes.json()).toMatchObject({
			ok: true,
			stateRev: 1,
			domainRev: 1,
			domain: "settings",
		});

		const filtered = await (
			await ctx.authedFetch("/v1/master-state/snapshot?domains=settings,memory")
		).json();
		expect(filtered).toMatchObject({
			protocolVersion: 1,
			schemaVersion: 1,
			bridgeId: "br_master_1",
			stateRev: 1,
			unchanged: false,
			data: {
				settings: { theme: "midnight", fontScale: 1.1 },
				memory: [],
			},
		});
		expect(filtered.data.apps).toBeUndefined();

		const unchanged = await (
			await ctx.authedFetch("/v1/master-state/snapshot?sinceRev=1")
		).json();
		expect(unchanged).toMatchObject({
			stateRev: 1,
			unchanged: true,
			data: {},
		});
	});

	it("handles optimistic concurrency reject (409) and conflict_copy backup creation", async () => {
		const ctx = await startBridge();

		// Patch rev 0 -> 1
		const p1 = await ctx.authedFetch("/v1/master-state/patch", {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({
				baseRev: 0,
				masterEpoch: 0,
				deviceId: "dev-pc-1",
				domain: "settings",
				payload: { theme: "light" },
			}),
		});
		expect(p1.status).toBe(200);

		// Stale baseRev=0 with default conflictPolicy=reject -> 409 state_conflict
		const conflict = await ctx.authedFetch("/v1/master-state/patch", {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({
				baseRev: 0,
				masterEpoch: 0,
				deviceId: "dev-mobile-1",
				domain: "settings",
				payload: { theme: "dark" },
				conflictPolicy: "reject",
			}),
		});
		expect(conflict.status).toBe(409);
		expect(await conflict.json()).toMatchObject({
			error: "state_conflict",
			currentRev: 1,
			currentMasterEpoch: 0,
			currentPayload: { theme: "light" },
		});

		// Stale baseRev=0 with conflict_copy -> 200 + relative .conflicts/ backup file
		const resolved = await ctx.authedFetch("/v1/master-state/patch", {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({
				baseRev: 0,
				masterEpoch: 0,
				deviceId: "dev-mobile-1",
				domain: "settings",
				payload: { theme: "dark" },
				conflictPolicy: "conflict_copy",
			}),
		});
		expect(resolved.status).toBe(200);
		const resolvedBody = (await resolved.json()) as {
			ok: boolean;
			stateRev: number;
			domainRev: number;
			conflictBackupPath?: string;
		};
		expect(resolvedBody.ok).toBe(true);
		expect(resolvedBody.stateRev).toBe(2);
		expect(resolvedBody.domainRev).toBe(2);
		expect(resolvedBody.conflictBackupPath).toMatch(
			/^\.conflicts\/.+-dev-mobile-1-settings\.json$/,
		);
		expect(path.isAbsolute(resolvedBody.conflictBackupPath!)).toBe(false);

		const backupAbs = path.join(
			ctx.handle.masterStateStore.masterStateDir,
			resolvedBody.conflictBackupPath!,
		);
		const backupJson = JSON.parse(await fs.readFile(backupAbs, "utf8")) as {
			domain: string;
			payload: unknown;
			serverRev: number;
		};
		expect(backupJson).toMatchObject({
			domain: "settings",
			serverRev: 1,
			payload: { theme: "light" },
		});
	});

	it("enforces secret guard over HTTP without leaking secret into response or audit log", async () => {
		const ctx = await startBridge();
		const leakedSecret = ["sk", "live", "secretValueShouldNeverLeak987654321"].join("-");

		const res = await ctx.authedFetch("/v1/master-state/patch", {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({
				baseRev: 0,
				masterEpoch: 0,
				deviceId: "dev-pc-1",
				domain: "settings",
				payload: { nested: { apiKey: leakedSecret } },
			}),
		});
		expect(res.status).toBe(400);
		const text = await res.text();
		expect(JSON.parse(text)).toMatchObject({ error: "secret_field_forbidden" });
		expect(text).not.toContain(leakedSecret);

		await ctx.handle.auditLogger.flush();
		const auditText = await fs.readFile(ctx.handle.auditLogger.filePath, "utf8");
		expect(auditText).not.toContain(leakedSecret);

		// Prototype pollution via raw JSON string
		const protoRes = await ctx.authedFetch("/v1/master-state/patch", {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: '{"baseRev":0,"masterEpoch":0,"deviceId":"dev-pc-1","domain":"settings","payload":{"__proto__":{"polluted":true}}}',
		});
		expect(protoRes.status).toBe(400);
		expect(await protoRes.json()).toMatchObject({ error: "invalid_payload" });
	});

	it("enforces master lease fencing (503 expired, 409 stale_master_epoch) and 403 device_revoked", async () => {
		let nowMs = 1_000;
		const tracker = new MasterLeaseClientTracker({
			nowMonoMs: () => nowMs,
			nowWallMs: () => nowMs,
			role: "master",
			accountId: "acct-1",
		});
		const seq = tracker.beginHeartbeat(3);
		tracker.handleAck({
			heartbeatSeq: seq,
			masterEpoch: 3,
			serverRemainingMs: 30_000,
			leaseTtlMs: 30_000,
		});

		const ctx = await startBridge({
			opfsAccountScoped: true,
			opfsMasterLease: () => ({
				masterEpoch: tracker.masterEpoch,
				role: "master",
				assertActiveMasterLease: () => tracker.assertActiveMasterLease(),
			}),
		});

		// Wrong masterEpoch -> 409 stale_master_epoch
		const staleEpochRes = await ctx.authedFetch("/v1/master-state/patch", {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({
				baseRev: 0,
				masterEpoch: 2,
				deviceId: "dev-pc-1",
				domain: "settings",
				payload: { theme: "dark" },
			}),
		});
		expect(staleEpochRes.status).toBe(409);
		expect(await staleEpochRes.json()).toMatchObject({
			error: "stale_master_epoch",
			currentMasterEpoch: 3,
		});

		// Matching masterEpoch -> 200
		const okRes = await ctx.authedFetch("/v1/master-state/patch", {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({
				baseRev: 0,
				masterEpoch: 3,
				deviceId: "dev-pc-1",
				domain: "settings",
				payload: { theme: "dark" },
			}),
		});
		expect(okRes.status).toBe(200);

		// Expire lease -> 503 master_lease_expired (retryable: true)
		nowMs += 35_000;
		const expiredRes = await ctx.authedFetch("/v1/master-state/patch", {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({
				baseRev: 1,
				masterEpoch: 3,
				deviceId: "dev-pc-1",
				domain: "settings",
				payload: { theme: "light" },
			}),
		});
		expect(expiredRes.status).toBe(503);
		expect(await expiredRes.json()).toMatchObject({
			error: "master_lease_expired",
			retryable: true,
		});

		// Revoke device -> 403 device_revoked
		const mobile = await ctx.pairDevice({
			deviceName: "Pixel 9",
			platform: "mobile",
		});
		const revokeRes = await ctx.authedFetch(
			`/v1/master-state/devices/${encodeURIComponent(mobile.tokenId)}/revoke`,
			{ method: "POST" },
		);
		expect(revokeRes.status).toBe(200);
		expect(await revokeRes.json()).toMatchObject({
			ok: true,
			tokenId: mobile.tokenId,
			revoked: true,
		});

		const afterRevoke = await ctx.authedFetch(
			"/v1/master-state/patch",
			{
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({
					baseRev: 1,
					masterEpoch: 3,
					deviceId: "dev-mobile-1",
					domain: "settings",
					payload: { theme: "light" },
				}),
			},
			mobile.token,
		);
		expect(afterRevoke.status).toBe(403);
		expect(await afterRevoke.json()).toMatchObject({ error: "device_revoked" });
	});

	it("lists multi-device metadata and revokes devices without exposing raw tokens or hashes", async () => {
		const ctx = await startBridge();
		const mobile = await ctx.pairDevice({
			deviceName: "Galaxy S25",
			platform: "mobile",
		});
		const web = await ctx.pairDevice({
			deviceName: "Chrome Web",
			platform: "web",
		});

		const listRes = await ctx.authedFetch("/v1/master-state/devices");
		expect(listRes.status).toBe(200);
		const rawList = await listRes.text();
		expect(rawList).not.toContain(ctx.primary.token);
		expect(rawList).not.toContain(mobile.token);
		expect(rawList).not.toContain(web.token);
		expect(rawList).not.toContain("tokenHashHex");

		const parsed = JSON.parse(rawList) as {
			devices: Array<{
				tokenId: string;
				deviceName?: string;
				platform?: string;
				lastSeenAt?: number;
			}>;
		};
		expect(parsed.devices).toHaveLength(3);
		expect(parsed.devices).toEqual(
			expect.arrayContaining([
				expect.objectContaining({
					tokenId: ctx.primary.tokenId,
					deviceName: "Primary PC",
					platform: "pc",
					lastSeenAt: expect.any(Number),
				}),
				expect.objectContaining({
					tokenId: mobile.tokenId,
					deviceName: "Galaxy S25",
					platform: "mobile",
				}),
				expect.objectContaining({
					tokenId: web.tokenId,
					deviceName: "Chrome Web",
					platform: "web",
				}),
			]),
		);

		const revokeMobile = await ctx.authedFetch(
			`/v1/master-state/devices/${encodeURIComponent(mobile.tokenId)}/revoke`,
			{ method: "POST" },
		);
		expect(revokeMobile.status).toBe(200);

		const listAfter = (await (
			await ctx.authedFetch("/v1/master-state/devices")
		).json()) as { devices: Array<{ tokenId: string }> };
		expect(listAfter.devices.map((d) => d.tokenId)).not.toContain(mobile.tokenId);
		expect(listAfter.devices).toHaveLength(2);
	});
});

describe("WSS relay end-to-end /v1/master-state/* roundtrip", () => {
	it("executes meta, patch, and snapshot over real relay-server + relay-client + bridge server", async () => {
		const dir = await makeTempDir("naia-master-relay-");
		const relay: RelayServerHandle = await createRelayServer({
			host: "127.0.0.1",
			port: 0,
		});
		cleanups.push(() => relay.close());

		let relayClient: RelayBridgeClientHandle | null = null;
		const bridge = await createBridgeServer({
			stateDir: path.join(dir, "state"),
			port: 0,
			opfsAccountScoped: true,
			controlApiOptions: {
				configPath: path.join(dir, "config.json"),
				getRelayClient: () => relayClient,
			},
		});
		cleanups.push(() => bridge.close());

		const { code } = bridge.pairingStore.generateCode();
		relayClient = createRelayBridgeClient({
			relayUrl: relay.url,
			pairingStore: bridge.pairingStore,
			executionManager: bridge.executionManager,
			pairingCode: code,
			accountId: "acct-relay-e2e",
			role: "master",
			localBaseUrl: `http://127.0.0.1:${bridge.port}`,
		});
		cleanups.push(() => relayClient!.close());
		await relayClient.ready;

		const ws = new WebSocket(
			`${relay.url}/relay/client?bridgeId=${encodeURIComponent(relayClient.bridgeId)}`,
		);
		cleanups.push(async () => {
			ws.close();
		});

		const frames: Array<Record<string, unknown>> = [];
		const waiters: Array<(frame: Record<string, unknown>) => void> = [];
		ws.addEventListener("message", (ev) => {
			const frame = JSON.parse(String(ev.data)) as Record<string, unknown>;
			const waiter = waiters.shift();
			if (waiter) waiter(frame);
			else frames.push(frame);
		});
		const nextFrame = (): Promise<Record<string, unknown>> => {
			const existing = frames.shift();
			if (existing) return Promise.resolve(existing);
			return new Promise((resolve, reject) => {
				const timer = setTimeout(
					() => reject(new Error("Timed out waiting for relay frame")),
					5_000,
				);
				waiters.push((frame) => {
					clearTimeout(timer);
					resolve(frame);
				});
			});
		};

		await new Promise<void>((resolve, reject) => {
			ws.addEventListener("open", () => resolve(), { once: true });
			ws.addEventListener("error", (err) => reject(err), { once: true });
		});

		// 1. Pair over WSS relay
		ws.send(
			JSON.stringify({
				type: "client_pair",
				bridgeId: relayClient.bridgeId,
				code,
			}),
		);
		const pairResult = await nextFrame();
		expect(pairResult.type).toBe("client_pair_result");
		expect(pairResult.ok).toBe(true);
		const token = pairResult.token as string;
		expect(typeof token).toBe("string");

		// 2. GET /v1/master-state/meta via relayed RPC
		ws.send(
			JSON.stringify({
				type: "rpc_request",
				requestId: "req-meta",
				method: "GET",
				path: "/v1/master-state/meta",
				token,
			}),
		);
		const metaRes = await nextFrame();
		expect(metaRes).toMatchObject({
			type: "rpc_response",
			requestId: "req-meta",
			status: 200,
			body: {
				protocolVersion: 1,
				schemaVersion: 1,
				bridgeId: relayClient.bridgeId,
				role: "master",
				masterEpoch: 1,
				stateRev: 0,
			},
		});

		// 3. POST /v1/master-state/patch via relayed RPC
		ws.send(
			JSON.stringify({
				type: "rpc_request",
				requestId: "req-patch",
				method: "POST",
				path: "/v1/master-state/patch",
				token,
				body: {
					baseRev: 0,
					masterEpoch: 1,
					deviceId: "mobile-relay-1",
					domain: "memory",
					payload: [{ id: "mem-1", content: "Synced over WSS relay" }],
				},
			}),
		);
		const patchRes = await nextFrame();
		expect(patchRes).toMatchObject({
			type: "rpc_response",
			requestId: "req-patch",
			status: 200,
			body: {
				ok: true,
				stateRev: 1,
				domainRev: 1,
				masterEpoch: 1,
				domain: "memory",
			},
		});

		// 4. GET /v1/master-state/snapshot via relayed RPC
		ws.send(
			JSON.stringify({
				type: "rpc_request",
				requestId: "req-snap",
				method: "GET",
				path: "/v1/master-state/snapshot?domains=memory",
				token,
			}),
		);
		const snapRes = await nextFrame();
		expect(snapRes).toMatchObject({
			type: "rpc_response",
			requestId: "req-snap",
			status: 200,
			body: {
				protocolVersion: 1,
				schemaVersion: 1,
				bridgeId: relayClient.bridgeId,
				masterEpoch: 1,
				stateRev: 1,
				unchanged: false,
				data: {
					memory: [{ id: "mem-1", content: "Synced over WSS relay" }],
				},
			},
		});
	});
});
