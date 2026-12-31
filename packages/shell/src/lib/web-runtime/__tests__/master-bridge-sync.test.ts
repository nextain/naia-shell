// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AppConfig } from "../../config";
import { SECRET_KEYS } from "../../secure-store";
import {
	assertMobileBridgeHttpAllowed,
	createLocalBridgeAgent,
	getLocalBridgeTargetKey,
	loadLocalBridgeConfig,
	LOCAL_BRIDGE_TOKEN_KEY,
	MOBILE_LOOPBACK_BLOCKED_CODE,
	MobileLoopbackBlockedError,
	pairLocalBridge,
	probeLocalBridge,
	resetLocalBridgeRelayTransport,
	resolveBridgeFetch,
	saveLocalBridgeConfig,
	setLocalBridgeToken,
} from "../local-bridge-client";
import {
	createLocalBridgeMasterSyncTransport,
	isMasterSyncDeviceRevokedError,
	MASTER_STATE_CACHE_KEY_PREFIX,
	MasterBridgeSyncClient,
	type MasterBridgeRpcRequest,
	type MasterBridgeRpcResponse,
	type MasterBridgeRpcTransport,
	MasterStateLocalCache,
	MasterSyncError,
	pullAndApplyMasterBrainRouting,
	pushMasterBrainRouting,
	pushMasterPersonaSettings,
	stripSecretsForMasterSync,
	SUPPORTED_STATE_PROTOCOL_VERSION,
	SUPPORTED_STATE_SCHEMA_VERSION,
} from "../master-bridge-sync";

interface MockCapacitorWindow {
	Capacitor?: {
		isNativePlatform?: () => boolean;
	};
}

function setCapacitorNative(enabled: boolean): void {
	const win = window as unknown as MockCapacitorWindow;
	if (enabled) {
		win.Capacitor = { isNativePlatform: () => true };
	} else {
		delete win.Capacitor;
	}
}

/**
 * Minimal in-memory WebSocket mock for exercising `WssRelayTransport` RPC
 * routing on Capacitor mobile runtimes without opening real sockets.
 */
function createMockRelayWebSocketFactory(
	onRpcRequest: (frame: Record<string, unknown>) => {
		status: number;
		bodyJson?: unknown;
		headers?: Record<string, string>;
	},
) {
	const sentFrames: Array<Record<string, unknown>> = [];
	const factory = vi.fn((url: string) => {
		const listeners = new Map<string, Set<(ev: unknown) => void>>();
		const ws = {
			url,
			readyState: 0, // CONNECTING
			addEventListener(type: string, cb: (ev: unknown) => void) {
				let set = listeners.get(type);
				if (!set) {
					set = new Set();
					listeners.set(type, set);
				}
				set.add(cb);
			},
			removeEventListener(type: string, cb: (ev: unknown) => void) {
				listeners.get(type)?.delete(cb);
			},
			send(raw: string) {
				const frame = JSON.parse(raw) as Record<string, unknown>;
				sentFrames.push(frame);
				if (frame.type === "rpc_request") {
					const reply = onRpcRequest(frame);
					queueMicrotask(() => {
						const payload = JSON.stringify({
							type: "rpc_response",
							requestId: frame.requestId,
							status: reply.status,
							headers: reply.headers ?? { "content-type": "application/json" },
							body: reply.bodyJson ?? {},
							bodyEncoding: "json",
						});
						for (const cb of listeners.get("message") ?? []) {
							cb({ data: payload });
						}
					});
				}
			},
			close() {
				ws.readyState = 3;
				for (const cb of listeners.get("close") ?? []) {
					cb({ code: 1000, reason: "" });
				}
			},
		};
		queueMicrotask(() => {
			ws.readyState = 1; // OPEN
			for (const cb of listeners.get("open") ?? []) {
				cb({});
			}
		});
		return ws as unknown as WebSocket;
	});
	return { factory, sentFrames };
}

function createMemoryStorage() {
	const map = new Map<string, string>();
	return {
		map,
		getItem: (key: string) => map.get(key) ?? null,
		setItem: (key: string, value: string) => {
			map.set(key, value);
		},
		removeItem: (key: string) => {
			map.delete(key);
		},
	};
}

function createMockTransport(
	handler: (req: MasterBridgeRpcRequest) => Promise<MasterBridgeRpcResponse> | MasterBridgeRpcResponse,
): {
	transport: MasterBridgeRpcTransport;
	requests: MasterBridgeRpcRequest[];
} {
	const requests: MasterBridgeRpcRequest[] = [];
	const transport: MasterBridgeRpcTransport = {
		async request(req) {
			requests.push(req);
			return await handler(req);
		},
	};
	return { transport, requests };
}

describe("Mobile remote-relay-only loopback guard in local-bridge-client", () => {
	beforeEach(() => {
		localStorage.clear();
		sessionStorage.clear();
		setCapacitorNative(false);
		resetLocalBridgeRelayTransport();
	});

	afterEach(() => {
		setCapacitorNative(false);
		resetLocalBridgeRelayTransport();
		localStorage.clear();
		sessionStorage.clear();
		vi.restoreAllMocks();
	});

	it.each([
		"http://127.0.0.1:3940/health",
		"http://localhost:3940/v1/master-state/meta",
		"http://[::1]:3940/v1/pair/exchange",
	])(
		"blocks direct loopback HTTP (%s) fail-closed with mobile_loopback_blocked on Capacitor native runtime",
		async (url) => {
			setCapacitorNative(true);
			const rawFetch = vi.fn();
			const guardedFetch = resolveBridgeFetch(rawFetch as typeof fetch, {
				config: {
					baseUrl: "http://127.0.0.1:3940",
					adapter: "agy",
					persistToken: true,
					transportMode: "http",
				},
			});

			let caught: unknown;
			try {
				await guardedFetch(url, { method: "GET" });
			} catch (err) {
				caught = err;
			}
			expect(caught).toBeInstanceOf(MobileLoopbackBlockedError);
			expect((caught as MobileLoopbackBlockedError).code).toBe(
				MOBILE_LOOPBACK_BLOCKED_CODE,
			);
			expect((caught as MobileLoopbackBlockedError).guidance).toMatch(
				/WSS relay/i,
			);
			expect(rawFetch).not.toHaveBeenCalled();
		},
	);

	it("blocks probeLocalBridge, pairLocalBridge, and createLocalBridgeAgent loopback calls on Capacitor native runtime", async () => {
		setCapacitorNative(true);
		const rawFetch = vi.fn();

		const probe = await probeLocalBridge(
			"http://127.0.0.1:3940",
			rawFetch as typeof fetch,
		);
		expect(probe.ok).toBe(false);
		expect(probe.error).toContain(MOBILE_LOOPBACK_BLOCKED_CODE);

		const pair = await pairLocalBridge("http://localhost:3940", "123456", {
			fetchImpl: rawFetch as typeof fetch,
		});
		expect(pair.ok).toBe(false);
		expect(pair.error).toContain(MOBILE_LOOPBACK_BLOCKED_CODE);

		setLocalBridgeToken("tok-mobile", true);
		const emitted: Array<Record<string, unknown>> = [];
		const agent = createLocalBridgeAgent({
			emit: (_ev, payload) => {
				emitted.push(JSON.parse(payload) as Record<string, unknown>);
			},
			fetchImpl: rawFetch as typeof fetch,
		});
		agent.sendLine(
			JSON.stringify({
				type: "chat_request",
				requestId: "req-mobile-1",
				messages: [{ role: "user", content: "hello" }],
			}),
		);
		await vi.waitFor(() => {
			expect(emitted.length).toBeGreaterThan(0);
		});
		expect(emitted[0]).toMatchObject({
			type: "error",
			requestId: "req-mobile-1",
			code: MOBILE_LOOPBACK_BLOCKED_CODE,
		});
		expect(rawFetch).not.toHaveBeenCalled();
	});

	it("normalizes loadLocalBridgeConfig and saveLocalBridgeConfig to relay mode on Capacitor native runtime", () => {
		setCapacitorNative(true);
		expect(loadLocalBridgeConfig().transportMode).toBe("relay");

		saveLocalBridgeConfig({
			baseUrl: "http://127.0.0.1:3940",
			adapter: "agy",
			persistToken: true,
			transportMode: "http",
			relayUrl: "wss://relay.naia.land",
			bridgeId: "br_master_01",
		});
		const loaded = loadLocalBridgeConfig();
		expect(loaded.transportMode).toBe("relay");
		expect(loaded.relayUrl).toBe("wss://relay.naia.land");
		expect(loaded.bridgeId).toBe("br_master_01");
	});

	it("routes requests through WssRelayTransport on Capacitor native runtime when transportMode === 'relay'", async () => {
		setCapacitorNative(true);
		const rawFetch = vi.fn();
		const { factory, sentFrames } = createMockRelayWebSocketFactory((frame) => {
			expect(frame.path).toBe("/v1/master-state/meta");
			return {
				status: 200,
				bodyJson: {
					protocolVersion: SUPPORTED_STATE_PROTOCOL_VERSION,
					schemaVersion: SUPPORTED_STATE_SCHEMA_VERSION,
					bridgeId: "br_master_01",
					role: "master",
					masterEpoch: 4,
					stateRev: 9,
					domains: {},
					updatedAt: "2026-12-25T07:00:00.000Z",
				},
			};
		});

		const transport = createLocalBridgeMasterSyncTransport({
			config: {
				baseUrl: "http://127.0.0.1:3940",
				adapter: "agy",
				persistToken: true,
				transportMode: "relay",
				relayUrl: "wss://relay.naia.land",
				bridgeId: "br_master_01",
			},
			token: "relay-bearer-tok",
			fetchImpl: rawFetch as typeof fetch,
			webSocketFactory: factory,
		});

		const client = new MasterBridgeSyncClient({
			transport,
			bridgeId: "br_master_01",
			deviceId: "dev-android-1",
			storage: createMemoryStorage(),
		});
		const compat = await client.checkCompatibility();
		expect(compat.compatible).toBe(true);
		expect(compat.meta.masterEpoch).toBe(4);
		expect(rawFetch).not.toHaveBeenCalled();
		expect(factory).toHaveBeenCalledTimes(1);
		expect(sentFrames.some((f) => f.type === "rpc_request")).toBe(true);
	});

	it("preserves desktop/web HTTP transport without regressions", async () => {
		setCapacitorNative(false);
		localStorage.setItem(LOCAL_BRIDGE_TOKEN_KEY, "desktop-tok");
		const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
			expect(String(input)).toBe("http://127.0.0.1:3940/v1/master-state/meta");
			expect((init?.headers as Record<string, string>).Authorization).toBe(
				"Bearer desktop-tok",
			);
			return new Response(
				JSON.stringify({
					protocolVersion: 1,
					schemaVersion: 1,
					bridgeId: "br_desktop",
					role: "master",
					masterEpoch: 1,
					stateRev: 2,
					domains: {},
					updatedAt: "2026-12-25T07:00:00.000Z",
				}),
				{ status: 200, headers: { "Content-Type": "application/json" } },
			);
		});

		const transport = createLocalBridgeMasterSyncTransport({
			config: {
				baseUrl: "http://127.0.0.1:3940",
				adapter: "agy",
				persistToken: true,
				transportMode: "http",
			},
			fetchImpl: fetchMock as typeof fetch,
		});
		const client = new MasterBridgeSyncClient({
			transport,
			bridgeId: "br_desktop",
			deviceId: "dev-pc-1",
			storage: createMemoryStorage(),
		});

		const compat = await client.checkCompatibility();
		expect(compat.compatible).toBe(true);
		expect(fetchMock).toHaveBeenCalledTimes(1);
	});
});

describe("stripSecretsForMasterSync", () => {
	it("strips top-level SECRET_KEYS, nested secret keys, and credential-shaped values while preserving non-secret AppConfig fields", () => {
		const original = {
			locale: "ko",
			agentName: "나이아",
			userName: "대표님",
			theme: "dark",
			uiFontScale: 1.05,
			maxTokens: 4096,
			visionProvider: "vllm",
			visionModel: "muse-glimmer-1.5-30b",
			// Top-level SECRET_KEYS
			apiKey: "plain-api-key",
			naiaKey: "naia-secret-key",
			gatewayToken: "gw-tok",
			subLlmApiKey: "sub-key",
			memoryLlmApiKey: "mem-key",
			memoryEmbeddingApiKey: "emb-key",
			qdrantApiKey: "qd-key",
			broadcastStreamKey: "stream-key",
			// Nested secret keys
			nested: {
				keepMe: "ok",
				api_key: "snake-api-key",
				refreshToken: "rt-123",
				accessToken: "at-456",
				privateKey: "priv-789",
				clientSecret: "cs-000",
				oauthSecret: "os-111",
				password: "my-password",
				authorization: "Basic abc",
				cookie: "sid=xyz",
				credential: "cred-1",
			},
			// Benign key names holding credential-shaped values
			notes: "sk-proj-1234567890abcdef",
			googleNote: "AIzaSyD1234567890abcdef1234567890",
			githubNote: "ghp_1234567890abcdef1234567890",
			pemBlob: "-----BEGIN RSA PRIVATE KEY-----\nMIIE...\n-----END RSA PRIVATE KEY-----",
			authHeader: "Bearer eyJhbGciOiJIUzI1NiJ9.payload.sig",
			list: [
				"safe-entry",
				"sk-ant-1234567890abcdef",
				{ label: "safe-obj", token: "strip-me", value: "keep" },
			],
		};

		const cleaned = stripSecretsForMasterSync(original) as Record<string, unknown>;

		// Original input is never mutated
		expect(original.apiKey).toBe("plain-api-key");

		// Non-secret AppConfig fields preserved
		expect(cleaned.locale).toBe("ko");
		expect(cleaned.agentName).toBe("나이아");
		expect(cleaned.userName).toBe("대표님");
		expect(cleaned.theme).toBe("dark");
		expect(cleaned.uiFontScale).toBe(1.05);
		expect(cleaned.maxTokens).toBe(4096);
		expect(cleaned.visionProvider).toBe("vllm");
		expect(cleaned.visionModel).toBe("muse-glimmer-1.5-30b");

		// All SECRET_KEYS stripped
		for (const secretKey of SECRET_KEYS) {
			expect(secretKey in cleaned).toBe(false);
		}

		// Nested secret keys stripped
		expect(cleaned.nested).toEqual({ keepMe: "ok" });

		// Credential-shaped values stripped
		expect("notes" in cleaned).toBe(false);
		expect("googleNote" in cleaned).toBe(false);
		expect("githubNote" in cleaned).toBe(false);
		expect("pemBlob" in cleaned).toBe(false);
		expect("authHeader" in cleaned).toBe(false);
		expect(cleaned.list).toEqual([
			"safe-entry",
			{ label: "safe-obj", value: "keep" },
		]);
	});
});

describe("MasterBridgeSyncClient", () => {
	it("handles full pullSnapshot, sinceRev unchanged:true, and offline fallback to offline_cached without throwing", async () => {
		const storage = createMemoryStorage();
		let mode: "full" | "unchanged" | "offline" = "full";
		const { transport, requests } = createMockTransport((req) => {
			if (mode === "offline") {
				throw new Error("network unreachable");
			}
			if (mode === "unchanged") {
				expect(req.path).toContain("sinceRev=5");
				return {
					status: 200,
					body: {
						protocolVersion: 1,
						schemaVersion: 1,
						bridgeId: "br_1",
						masterEpoch: 2,
						stateRev: 5,
						unchanged: true,
						data: {},
						updatedAt: "2026-12-25T07:10:00.000Z",
					},
				};
			}
			expect(req.path).toContain("sinceRev=0");
			return {
				status: 200,
				body: {
					protocolVersion: 1,
					schemaVersion: 1,
					bridgeId: "br_1",
					masterEpoch: 2,
					stateRev: 5,
					unchanged: false,
					data: {
						settings: { locale: "ko", theme: "dark" },
						apps: [{ appId: "notes", pinnedOrder: 1 }],
					},
					updatedAt: "2026-12-25T07:10:00.000Z",
				},
			};
		});

		const client = new MasterBridgeSyncClient({
			transport,
			bridgeId: "br_1",
			deviceId: "dev-1",
			cache: new MasterStateLocalCache(storage),
		});

		// 1. Full pull populates cache
		const full = await client.pullSnapshot(["settings", "apps"]);
		expect(full.status).toBe("synced");
		expect(full.unchanged).toBe(false);
		expect(full.fromCache).toBe(false);
		expect(full.stateRev).toBe(5);
		expect(full.masterEpoch).toBe(2);
		expect(full.domains.settings).toEqual({ locale: "ko", theme: "dark" });
		expect(storage.map.has(`${MASTER_STATE_CACHE_KEY_PREFIX}br_1`)).toBe(true);

		// 2. Unchanged pull keeps cached domains and marks synced
		mode = "unchanged";
		const unchanged = await client.pullSnapshot(["settings", "apps"]);
		expect(unchanged.status).toBe("synced");
		expect(unchanged.unchanged).toBe(true);
		expect(unchanged.fromCache).toBe(true);
		expect(unchanged.domains.settings).toEqual({ locale: "ko", theme: "dark" });

		// 3. Offline fallback returns cached snapshot with status offline_cached without throwing
		mode = "offline";
		const offline = await client.pullSnapshot(["settings", "apps"]);
		expect(offline.status).toBe("offline_cached");
		expect(offline.fromCache).toBe(true);
		expect(client.getStatus()).toBe("offline_cached");
		expect(offline.domains.apps).toEqual([{ appId: "notes", pinnedOrder: 1 }]);
		expect(requests).toHaveLength(3);
	});

	it("checkCompatibility blocks pushDomainPatch fail-closed on protocolVersion or schemaVersion mismatch", async () => {
		const { transport, requests } = createMockTransport((req) => {
			if (req.path === "/v1/master-state/meta") {
				return {
					status: 200,
					body: {
						protocolVersion: SUPPORTED_STATE_PROTOCOL_VERSION + 1,
						schemaVersion: SUPPORTED_STATE_SCHEMA_VERSION,
						bridgeId: "br_future",
						role: "master",
						masterEpoch: 1,
						stateRev: 1,
						domains: {},
						updatedAt: "2026-12-25T07:00:00.000Z",
					},
				};
			}
			throw new Error("should not send patch when version_mismatch");
		});

		const client = new MasterBridgeSyncClient({
			transport,
			bridgeId: "br_future",
			deviceId: "dev-1",
			storage: createMemoryStorage(),
		});

		const compat = await client.checkCompatibility();
		expect(compat.compatible).toBe(false);
		expect(compat.reason).toContain("protocolVersion");
		expect(client.getStatus()).toBe("version_mismatch");

		await expect(
			client.pushDomainPatch("settings", { locale: "en" }),
		).rejects.toMatchObject({
			code: "version_mismatch",
		});
		// Only the meta request was sent; patch was blocked client-side fail-closed
		expect(requests).toHaveLength(1);
	});

	it("pushDomainPatch handles 200, 409 state_conflict, 409 stale_master_epoch, 503 master_lease_expired, and 403 device_revoked", async () => {
		const storage = createMemoryStorage();
		let nextResponse: MasterBridgeRpcResponse = {
			status: 200,
			body: {
				bridgeId: "br_1",
				stateRev: 1,
				masterEpoch: 3,
				updatedAt: "2026-12-25T07:20:00.000Z",
			},
		};
		const { transport, requests } = createMockTransport((req) => {
			if (req.path.startsWith("/v1/master-state/snapshot")) {
				return {
					status: 200,
					body: {
						protocolVersion: 1,
						schemaVersion: 1,
						bridgeId: "br_1",
						masterEpoch: 4,
						stateRev: 7,
						unchanged: false,
						data: { settings: { locale: "ja" } },
						updatedAt: "2026-12-25T07:25:00.000Z",
					},
				};
			}
			return nextResponse;
		});

		const client = new MasterBridgeSyncClient({
			transport,
			bridgeId: "br_1",
			deviceId: "dev-mobile-1",
			storage,
		});

		// 1. 200 OK — strips secrets before sending and updates cache
		const okRes = await client.pushDomainPatch("settings", {
			locale: "ko",
			apiKey: "must-be-stripped",
		});
		expect(okRes).toMatchObject({
			ok: true,
			status: "synced",
			domain: "settings",
			stateRev: 1,
			masterEpoch: 3,
		});
		expect(requests[0].body).toMatchObject({
			baseRev: 0,
			masterEpoch: 0,
			deviceId: "dev-mobile-1",
			domain: "settings",
			payload: { locale: "ko" },
			conflictPolicy: "reject",
		});
		expect(client.getCachedState()?.domains.settings).toEqual({ locale: "ko" });

		// 2. 503 master_lease_expired -> master_fenced (retryable, cache preserved)
		nextResponse = {
			status: 503,
			body: { error: "master_lease_expired", retryable: true },
		};
		const fencedRes = await client.pushDomainPatch("settings", {
			locale: "en",
		});
		expect(fencedRes).toMatchObject({
			ok: false,
			status: "master_fenced",
			errorCode: "master_lease_expired",
			retryable: true,
		});
		expect(client.getStatus()).toBe("master_fenced");
		expect(client.getCachedState()?.domains.settings).toEqual({ locale: "ko" });

		// 3. 409 state_conflict -> conflict + resolveConflictByRepull with localBackup
		nextResponse = {
			status: 409,
			body: {
				error: "state_conflict",
				currentRev: 7,
				currentMasterEpoch: 4,
				currentPayload: { locale: "ja" },
			},
		};
		const conflictRes = await client.pushDomainPatch("settings", {
			locale: "fr",
		});
		expect(conflictRes).toMatchObject({
			ok: false,
			status: "conflict",
			errorCode: "state_conflict",
			currentRev: 7,
			currentMasterEpoch: 4,
			currentPayload: { locale: "ja" },
		});
		expect(client.getStatus()).toBe("conflict");

		const resolved = await client.resolveConflictByRepull({
			domains: ["settings"],
			preserveLocalBackup: true,
		});
		expect(resolved.snapshot.stateRev).toBe(7);
		expect(resolved.snapshot.domains.settings).toEqual({ locale: "ja" });
		expect(resolved.localBackup?.domain).toBe("settings");
		expect(resolved.localBackup?.payload).toEqual({ locale: "fr" });
		expect(client.getStatus()).toBe("synced");

		// 4. 409 stale_master_epoch -> conflict
		nextResponse = {
			status: 409,
			body: {
				error: "stale_master_epoch",
				currentRev: 7,
				currentMasterEpoch: 5,
			},
		};
		const staleRes = await client.pushDomainPatch("settings", {
			locale: "de",
		});
		expect(staleRes).toMatchObject({
			ok: false,
			status: "conflict",
			errorCode: "stale_master_epoch",
			currentMasterEpoch: 5,
		});

		// 5. 403 device_revoked -> throws typed MasterSyncError
		nextResponse = {
			status: 403,
			body: { error: "device_revoked", message: "Device was revoked by master" },
		};
		let revokedErr: unknown;
		try {
			await client.pushDomainPatch("settings", { locale: "ko" });
		} catch (err) {
			revokedErr = err;
		}
		expect(isMasterSyncDeviceRevokedError(revokedErr)).toBe(true);
		expect((revokedErr as MasterSyncError).status).toBe(403);
	});

	it("listPairedDevices and revokePairedDevice roundtrip cleanly", async () => {
		const { transport, requests } = createMockTransport((req) => {
			if (req.method === "GET" && req.path === "/v1/master-state/devices") {
				return {
					status: 200,
					body: {
						devices: [
							{
								tokenId: "tok-pc-1",
								deviceName: "Workstation",
								platform: "linux",
								scopes: ["master:state", "workspace:sync"],
								createdAt: "2026-12-25T06:00:00.000Z",
								lastSeenAt: "2026-12-25T07:00:00.000Z",
								revoked: false,
							},
							{
								tokenId: "tok-mob-2",
								deviceName: "Pixel 9",
								platform: "android",
								scopes: ["master:state"],
								revoked: false,
							},
						],
					},
				};
			}
			if (
				req.method === "POST" &&
				req.path === "/v1/master-state/devices/tok-mob-2/revoke"
			) {
				return {
					status: 200,
					body: { ok: true, tokenId: "tok-mob-2", revoked: true },
				};
			}
			return { status: 404, body: { error: "not_found" } };
		});

		const client = new MasterBridgeSyncClient({
			transport,
			bridgeId: "br_1",
			deviceId: "dev-pc-1",
			storage: createMemoryStorage(),
		});

		const devices = await client.listPairedDevices();
		expect(devices).toHaveLength(2);
		expect(devices[0]).toMatchObject({
			tokenId: "tok-pc-1",
			deviceName: "Workstation",
			platform: "linux",
		});
		expect(devices[1].tokenId).toBe("tok-mob-2");

		const revokeRes = await client.revokePairedDevice("tok-mob-2");
		expect(revokeRes).toEqual({
			ok: true,
			tokenId: "tok-mob-2",
			revoked: true,
		});
		expect(requests.map((r) => `${r.method} ${r.path}`)).toEqual([
			"GET /v1/master-state/devices",
			"POST /v1/master-state/devices/tok-mob-2/revoke",
		]);
	});

	it("R13 B4: stale pullSnapshot (shouldCommit=false) and delayed brain-routing pull after same-target re-pair do not overwrite config or persistent cache", async () => {
		// 1. Stale pullSnapshot must not roll back persistent cache revision
		const storage = createMemoryStorage();
		const cache = new MasterStateLocalCache(storage);
		cache.write({
			bridgeId: "br_sync_b4",
			masterEpoch: 2,
			stateRev: 20,
			domains: { settings: { bridgeAdapter: "claude" } },
			updatedAt: "2026-12-30T00:00:00Z",
			cachedAt: "2026-12-30T00:00:00Z",
		});

		let resolveStalePull!: (res: MasterBridgeRpcResponse) => void;
		const client = new MasterBridgeSyncClient({
			transport: {
				request: () =>
					new Promise<MasterBridgeRpcResponse>((resolve) => {
						resolveStalePull = resolve;
					}),
			},
			bridgeId: "br_sync_b4",
			deviceId: "dev-b4",
			cache,
		});

		let current = true;
		const stalePromise = client.pullSnapshot(["settings"], {
			forceFull: true,
			shouldCommit: () => current,
		});
		current = false;
		resolveStalePull({
			status: 200,
			body: {
				protocolVersion: SUPPORTED_STATE_PROTOCOL_VERSION,
				schemaVersion: SUPPORTED_STATE_SCHEMA_VERSION,
				bridgeId: "br_sync_b4",
				masterEpoch: 1,
				stateRev: 5,
				unchanged: false,
				data: { settings: { bridgeAdapter: "codex" } },
				updatedAt: "2026-12-29T00:00:00Z",
			},
		});
		const staleResult = await stalePromise;
		expect(staleResult.status).toBe("idle");
		expect(cache.read("br_sync_b4")?.stateRev).toBe(20);
		expect(cache.read("br_sync_b4")?.domains.settings).toEqual({
			bridgeAdapter: "claude",
		});

		// 2. Delayed brain-routing pull after same-target re-pair (tokenGen bump) must not overwrite config or cache
		localStorage.clear();
		sessionStorage.clear();
		const cfg = {
			baseUrl: "http://127.0.0.1:41940",
			adapter: "agy" as const,
			model: "fresh-model",
			persistToken: true,
			transportMode: "http" as const,
			bridgeId: "br_same_target_b4",
		};
		saveLocalBridgeConfig(cfg);
		setLocalBridgeToken("tok_gen_1", true, getLocalBridgeTargetKey(cfg));
		new MasterStateLocalCache().write({
			bridgeId: "br_same_target_b4",
			masterEpoch: 3,
			stateRev: 30,
			domains: { settings: { bridgeAdapter: "agy", bridgeModel: "fresh-model" } },
			updatedAt: "2026-12-30T01:00:00Z",
			cachedAt: "2026-12-30T01:00:00Z",
		});

		let resolveFetch!: (res: Response) => void;
		const fetchImpl = vi.fn(
			() =>
				new Promise<Response>((resolve) => {
					resolveFetch = resolve;
				}),
		);

		const routingPromise = pullAndApplyMasterBrainRouting({
			fetchImpl: fetchImpl as unknown as typeof fetch,
		});
		await vi.waitFor(() => expect(fetchImpl).toHaveBeenCalledTimes(1));

		// Same-target re-pair issues a new token generation
		setLocalBridgeToken("tok_gen_2", true, getLocalBridgeTargetKey(cfg));

		resolveFetch(
			new Response(
				JSON.stringify({
					protocolVersion: SUPPORTED_STATE_PROTOCOL_VERSION,
					schemaVersion: SUPPORTED_STATE_SCHEMA_VERSION,
					bridgeId: "br_same_target_b4",
					masterEpoch: 1,
					stateRev: 4,
					unchanged: false,
					data: {
						settings: {
							bridgeAdapter: "codex",
							bridgeModel: "stale-model",
						},
					},
					updatedAt: "2026-12-28T00:00:00Z",
				}),
				{ status: 200, headers: { "Content-Type": "application/json" } },
			),
		);

		expect(await routingPromise).toBeNull();
		expect(loadLocalBridgeConfig().adapter).toBe("agy");
		expect(loadLocalBridgeConfig().model).toBe("fresh-model");
		expect(new MasterStateLocalCache().read("br_same_target_b4")?.stateRev).toBe(
			30,
		);
	});

	it("R14 B4: queued persona push for Bridge A is discarded after switching to Bridge B", async () => {
		localStorage.clear();
		sessionStorage.clear();
		const cfgA = {
			baseUrl: "http://127.0.0.1:41961",
			adapter: "agy" as const,
			model: "model-a",
			persistToken: true,
			transportMode: "http" as const,
			bridgeId: "br_r14_b4_a",
		};
		const cfgB = {
			baseUrl: "http://127.0.0.1:41962",
			adapter: "codex" as const,
			model: "model-b",
			persistToken: true,
			transportMode: "http" as const,
			bridgeId: "br_r14_b4_b",
		};
		saveLocalBridgeConfig(cfgA);
		setLocalBridgeToken("tok_a_b4", true, getLocalBridgeTargetKey(cfgA));

		let releaseRoutingPull!: (res: Response) => void;
		const routingFetch = vi.fn(
			() =>
				new Promise<Response>((resolve) => {
					releaseRoutingPull = resolve;
				}),
		);
		const personaPatchUrls: string[] = [];
		const personaFetch = vi.fn(async (input: RequestInfo | URL) => {
			personaPatchUrls.push(String(input));
			return new Response(
				JSON.stringify({
					protocolVersion: SUPPORTED_STATE_PROTOCOL_VERSION,
					schemaVersion: SUPPORTED_STATE_SCHEMA_VERSION,
					bridgeId: "br_r14_b4_b",
					masterEpoch: 1,
					stateRev: 2,
					unchanged: false,
					data: { settings: {} },
					updatedAt: "2026-12-30T00:00:00Z",
				}),
				{ status: 200, headers: { "Content-Type": "application/json" } },
			);
		});

		// Hold the shared settingsPushQueue with a routing push for A
		const routingPush = pushMasterBrainRouting(cfgA, {
			fetchImpl: routingFetch as unknown as typeof fetch,
		});
		// Enqueue persona push for A while A is still active
		const personaCfgA = {
			agentName: "PersonaFromA",
			userName: "User",
			honorific: "",
			persona: "A secret persona",
			personaDisabled: false,
			uiPreferences: { b2cPersonaUpdatedAt: 5000 },
		} as unknown as AppConfig;
		const personaPush = pushMasterPersonaSettings(personaCfgA, {
			fetchImpl: personaFetch as unknown as typeof fetch,
		});

		await vi.waitFor(() => expect(routingFetch).toHaveBeenCalledTimes(1));

		// Switch active bridge & token to Bridge B before queue drains
		saveLocalBridgeConfig(cfgB);
		setLocalBridgeToken("tok_b_b4", true, getLocalBridgeTargetKey(cfgB));

		// Release the held routing push
		releaseRoutingPull(
			new Response(
				JSON.stringify({
					protocolVersion: SUPPORTED_STATE_PROTOCOL_VERSION,
					schemaVersion: SUPPORTED_STATE_SCHEMA_VERSION,
					bridgeId: "br_r14_b4_a",
					masterEpoch: 1,
					stateRev: 1,
					unchanged: false,
					data: { settings: {} },
					updatedAt: "2026-12-30T00:00:00Z",
				}),
				{ status: 200, headers: { "Content-Type": "application/json" } },
			),
		);

		expect(await routingPush).toBe(false);
		expect(await personaPush).toBe(false);
		expect(personaPatchUrls).toEqual([]);
	});

	it("R14 B6: overlapping same-session rev 20 then delayed rev 5 does not roll back cache or routing, while rev 21 and higher epoch commit", async () => {
		localStorage.clear();
		sessionStorage.clear();
		const cfg = {
			baseUrl: "http://127.0.0.1:41963",
			adapter: "agy" as const,
			model: "initial-model",
			persistToken: true,
			transportMode: "http" as const,
			bridgeId: "br_r14_b6",
		};
		saveLocalBridgeConfig(cfg);
		setLocalBridgeToken("tok_r14_b6", true, getLocalBridgeTargetKey(cfg));

		let resolveSlowRev5!: (res: Response) => void;
		const slowFetch = vi.fn(
			() =>
				new Promise<Response>((resolve) => {
					resolveSlowRev5 = resolve;
				}),
		);
		const fastRev20Fetch = vi.fn(async () =>
			new Response(
				JSON.stringify({
					protocolVersion: SUPPORTED_STATE_PROTOCOL_VERSION,
					schemaVersion: SUPPORTED_STATE_SCHEMA_VERSION,
					bridgeId: "br_r14_b6",
					masterEpoch: 1,
					stateRev: 20,
					unchanged: false,
					data: {
						settings: {
							bridgeAdapter: "claude",
							bridgeModel: "new-model",
						},
					},
					updatedAt: "2026-12-30T02:00:00Z",
				}),
				{ status: 200, headers: { "Content-Type": "application/json" } },
			),
		);

		// Start slow pull (will return rev 5) and fast pull (returns rev 20 first)
		const slowPull = pullAndApplyMasterBrainRouting({
			fetchImpl: slowFetch as unknown as typeof fetch,
		});
		const fastPull = pullAndApplyMasterBrainRouting({
			fetchImpl: fastRev20Fetch as unknown as typeof fetch,
		});

		const fastResult = await fastPull;
		expect(fastResult?.model).toBe("new-model");
		expect(new MasterStateLocalCache().read("br_r14_b6")?.stateRev).toBe(20);

		// Now delayed rev 5 arrives for the same masterEpoch (1)
		resolveSlowRev5(
			new Response(
				JSON.stringify({
					protocolVersion: SUPPORTED_STATE_PROTOCOL_VERSION,
					schemaVersion: SUPPORTED_STATE_SCHEMA_VERSION,
					bridgeId: "br_r14_b6",
					masterEpoch: 1,
					stateRev: 5,
					unchanged: false,
					data: {
						settings: {
							bridgeAdapter: "codex",
							bridgeModel: "stale-rev5-model",
						},
					},
					updatedAt: "2026-12-30T01:00:00Z",
				}),
				{ status: 200, headers: { "Content-Type": "application/json" } },
			),
		);
		expect(await slowPull).toBeNull();
		expect(loadLocalBridgeConfig().model).toBe("new-model");
		expect(loadLocalBridgeConfig().adapter).toBe("claude");
		expect(new MasterStateLocalCache().read("br_r14_b6")?.stateRev).toBe(20);

		// Ordered rev 20 -> 21 commits cleanly
		const rev21Fetch = vi.fn(async () =>
			new Response(
				JSON.stringify({
					protocolVersion: SUPPORTED_STATE_PROTOCOL_VERSION,
					schemaVersion: SUPPORTED_STATE_SCHEMA_VERSION,
					bridgeId: "br_r14_b6",
					masterEpoch: 1,
					stateRev: 21,
					unchanged: false,
					data: {
						settings: {
							bridgeAdapter: "claude",
							bridgeModel: "rev21-model",
						},
					},
					updatedAt: "2026-12-30T02:01:00Z",
				}),
				{ status: 200, headers: { "Content-Type": "application/json" } },
			),
		);
		const rev21Result = await pullAndApplyMasterBrainRouting({
			fetchImpl: rev21Fetch as unknown as typeof fetch,
		});
		expect(rev21Result?.model).toBe("rev21-model");
		expect(new MasterStateLocalCache().read("br_r14_b6")?.stateRev).toBe(21);

		// Higher masterEpoch (2, rev 1) commits cleanly
		const epoch2Fetch = vi.fn(async () =>
			new Response(
				JSON.stringify({
					protocolVersion: SUPPORTED_STATE_PROTOCOL_VERSION,
					schemaVersion: SUPPORTED_STATE_SCHEMA_VERSION,
					bridgeId: "br_r14_b6",
					masterEpoch: 2,
					stateRev: 1,
					unchanged: false,
					data: {
						settings: {
							bridgeAdapter: "codex",
							bridgeModel: "epoch2-model",
						},
					},
					updatedAt: "2026-12-30T02:02:00Z",
				}),
				{ status: 200, headers: { "Content-Type": "application/json" } },
			),
		);
		const epoch2Result = await pullAndApplyMasterBrainRouting({
			fetchImpl: epoch2Fetch as unknown as typeof fetch,
		});
		expect(epoch2Result?.model).toBe("epoch2-model");
		expect(new MasterStateLocalCache().read("br_r14_b6")?.masterEpoch).toBe(2);
		expect(new MasterStateLocalCache().read("br_r14_b6")?.stateRev).toBe(1);
	});

	it("R15 B6: forceFull omits sinceRev and cross-epoch transition never inherits stale epoch-1 domains", async () => {
		localStorage.clear();
		sessionStorage.clear();
		const bridgeId = "br_r15_b6_epoch";
		const cfg = {
			baseUrl: "http://127.0.0.1:41971",
			adapter: "claude" as const,
			model: "claude-sonnet-4",
			persistToken: true,
			transportMode: "http" as const,
			bridgeId,
		};
		saveLocalBridgeConfig(cfg);
		setLocalBridgeToken("tok_r15_b6", true, getLocalBridgeTargetKey(cfg));

		// Seed local cache with old epoch 1 / rev 20 containing stale personaSync
		const cache = new MasterStateLocalCache();
		cache.write({
			bridgeId,
			masterEpoch: 1,
			stateRev: 20,
			domains: {
				settings: {
					personaSync: {
						agentName: "Stale-Epoch1-Persona",
						personaUpdatedAt: 1000,
					},
				},
			},
			updatedAt: "2026-12-30T00:00:00Z",
			cachedAt: "2026-12-30T00:00:00Z",
		});

		// Simulate real MasterStateStore at fresh empty epoch 2, stateRev 0 (sinceRev >= stateRev -> unchanged: true)
		let storeEpoch = 2;
		let storeRev = 0;
		let storeSettings: Record<string, unknown> | undefined;
		const snapshotUrls: string[] = [];
		const patchedPayloads: unknown[] = [];

		const fetchImpl = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
			const urlStr = String(input);
			const url = new URL(urlStr);
			if (url.pathname === "/v1/master-state/snapshot") {
				snapshotUrls.push(urlStr);
				const sinceRevParam = url.searchParams.get("sinceRev");
				const sinceRev = sinceRevParam !== null ? Number(sinceRevParam) : null;
				const unchanged = sinceRev !== null && sinceRev >= storeRev;
				return new Response(
					JSON.stringify({
						protocolVersion: SUPPORTED_STATE_PROTOCOL_VERSION,
						schemaVersion: SUPPORTED_STATE_SCHEMA_VERSION,
						bridgeId,
						masterEpoch: storeEpoch,
						stateRev: storeRev,
						unchanged,
						data: unchanged
							? {}
							: storeSettings !== undefined
								? { settings: storeSettings }
								: {},
						updatedAt: "2026-12-30T01:00:00Z",
					}),
					{ status: 200, headers: { "Content-Type": "application/json" } },
				);
			}
			if (url.pathname === "/v1/master-state/patch") {
				const body = JSON.parse(String(init?.body ?? "{}")) as {
					payload?: Record<string, unknown>;
				};
				patchedPayloads.push(body.payload);
				storeRev += 1;
				storeSettings = body.payload;
				return new Response(
					JSON.stringify({
						ok: true,
						bridgeId,
						masterEpoch: storeEpoch,
						stateRev: storeRev,
						updatedAt: "2026-12-30T01:00:01Z",
					}),
					{ status: 200, headers: { "Content-Type": "application/json" } },
				);
			}
			return new Response(JSON.stringify({ ok: true }), { status: 200 });
		});

		const pushed = await pushMasterBrainRouting(cfg, {
			fetchImpl: fetchImpl as unknown as typeof fetch,
		});
		expect(pushed).toBe(true);
		expect(snapshotUrls).toHaveLength(1);
		expect(new URL(snapshotUrls[0]).searchParams.has("sinceRev")).toBe(false);
		expect(patchedPayloads).toHaveLength(1);
		expect(patchedPayloads[0]).toMatchObject({
			bridgeAdapter: "claude",
			bridgeModel: "claude-sonnet-4",
		});
		expect(patchedPayloads[0]).not.toHaveProperty("personaSync");

		// Now test incremental pullSnapshot(["settings"]) crossing epoch 1/rev 20 -> empty epoch 2/rev 0
		storeRev = 0;
		storeSettings = undefined;
		snapshotUrls.length = 0;
		cache.write({
			bridgeId,
			masterEpoch: 1,
			stateRev: 20,
			domains: {
				settings: {
					personaSync: {
						agentName: "Stale-Epoch1-Again",
						personaUpdatedAt: 1000,
					},
				},
			},
			updatedAt: "2026-12-30T00:00:00Z",
			cachedAt: "2026-12-30T00:00:00Z",
		});

		const client = new MasterBridgeSyncClient({
			transport: createLocalBridgeMasterSyncTransport({
				config: cfg,
				token: "tok_r15_b6",
				fetchImpl: fetchImpl as unknown as typeof fetch,
			}),
			bridgeId,
			deviceId: "dev-r15-b6",
			cache,
		});

		const snap = await client.pullSnapshot(["settings"]);
		// First request sent sinceRev=20 -> got unchanged:true across epoch 1->2 -> auto-refetched without sinceRev
		expect(snapshotUrls).toHaveLength(2);
		expect(new URL(snapshotUrls[0]).searchParams.get("sinceRev")).toBe("20");
		expect(new URL(snapshotUrls[1]).searchParams.has("sinceRev")).toBe(false);
		expect(snap.status).toBe("synced");
		expect(snap.masterEpoch).toBe(2);
		expect(snap.stateRev).toBe(0);
		expect(snap.domains.settings).toBeUndefined();
		expect(cache.read(bridgeId)?.domains.settings).toBeUndefined();
	});

	it("R15 NB#1: delayed failed pull returns latest cached rev 5 (not stale rev 2 from request start)", async () => {
		const bridgeId = "br_r15_nb1_offline";
		const cache = new MasterStateLocalCache();
		cache.clear(bridgeId);
		cache.write({
			bridgeId,
			masterEpoch: 1,
			stateRev: 2,
			domains: { settings: { version: "rev-2" } },
			updatedAt: "2026-12-30T00:02:00Z",
			cachedAt: "2026-12-30T00:02:00Z",
		});

		let rejectSlowPull!: (err: Error) => void;
		let callCount = 0;
		const transport: MasterBridgeRpcTransport = {
			request: vi.fn(async (): Promise<MasterBridgeRpcResponse> => {
				callCount += 1;
				if (callCount === 1) {
					return new Promise<MasterBridgeRpcResponse>((_res, rej) => {
						rejectSlowPull = rej;
					});
				}
				return {
					status: 200,
					body: {
						protocolVersion: SUPPORTED_STATE_PROTOCOL_VERSION,
						schemaVersion: SUPPORTED_STATE_SCHEMA_VERSION,
						bridgeId,
						masterEpoch: 1,
						stateRev: 5,
						unchanged: false,
						data: { settings: { version: "rev-5" } },
						updatedAt: "2026-12-30T00:05:00Z",
					},
				};
			}),
		};

		const client = new MasterBridgeSyncClient({
			transport,
			bridgeId,
			deviceId: "dev-nb1",
			cache,
		});

		const slowPull = client.pullSnapshot(["settings"]);
		const fastPull = await client.pullSnapshot(["settings"]);
		expect(fastPull.status).toBe("synced");
		expect(fastPull.stateRev).toBe(5);

		rejectSlowPull(new Error("network offline"));
		const offlineResult = await slowPull;
		expect(offlineResult.status).toBe("offline_cached");
		expect(offlineResult.stateRev).toBe(5);
		expect(offlineResult.domains.settings).toEqual({ version: "rev-5" });
	});

	it("R16 Astra #3: partial-domain pulls never starve uncached domains or tag older domains with newer revisions", async () => {
		const bridgeId = "br_r16_astra3";
		const cache = new MasterStateLocalCache();
		cache.clear(bridgeId);

		// Seed client cache with epoch 1, rev 20, stale apps
		cache.write({
			bridgeId,
			masterEpoch: 1,
			stateRev: 20,
			domains: { apps: [{ appId: "old" }] },
			updatedAt: "2026-12-30T00:00:00Z",
			cachedAt: "2026-12-30T00:00:00Z",
		});

		let storeEpoch = 2;
		let storeRev = 1;
		const storeDomains: Record<string, unknown> = {
			settings: {},
			memory: {},
			conversations: [],
			apps: [{ appId: "notes" }],
		};
		const requestPaths: string[] = [];

		const transport: MasterBridgeRpcTransport = {
			request: vi.fn(
				async (req: MasterBridgeRpcRequest): Promise<MasterBridgeRpcResponse> => {
					requestPaths.push(req.path);
					const url = new URL(`http://127.0.0.1${req.path}`);
					const requested = (url.searchParams.get("domains") ?? "")
						.split(",")
						.filter(Boolean);
					const sinceRevParam = url.searchParams.get("sinceRev");
					const sinceRev =
						sinceRevParam !== null ? Number(sinceRevParam) : null;
					const unchanged = sinceRev !== null && sinceRev >= storeRev;
					const data: Record<string, unknown> = {};
					if (!unchanged) {
						for (const d of requested) {
							if (d in storeDomains) {
								data[d] = structuredClone(storeDomains[d]);
							}
						}
					}
					return {
						status: 200,
						body: {
							protocolVersion: SUPPORTED_STATE_PROTOCOL_VERSION,
							schemaVersion: SUPPORTED_STATE_SCHEMA_VERSION,
							bridgeId,
							masterEpoch: storeEpoch,
							stateRev: storeRev,
							unchanged,
							data,
							updatedAt: `2026-12-30T01:00:0${storeRev}Z`,
						},
					};
				},
			),
		};

		const client = new MasterBridgeSyncClient({
			transport,
			bridgeId,
			deviceId: "dev-astra3",
			cache,
		});

		// (a) Partial pull of ["settings"] crossing epoch 1 -> 2, rev 1
		const a = await client.pullSnapshot(["settings"]);
		expect(a.masterEpoch).toBe(2);
		expect(a.stateRev).toBe(1);
		expect(a.fromCache).toBe(false);
		expect(a.domains.apps).toBeUndefined();

		// Wider pull of all 4 domains must omit sinceRev and fetch apps
		const b = await client.pullSnapshot();
		expect(
			new URL(`http://127.0.0.1${requestPaths[1]}`).searchParams.has("sinceRev"),
		).toBe(false);
		expect(b.masterEpoch).toBe(2);
		expect(b.stateRev).toBe(1);
		expect(b.fromCache).toBe(false);
		expect(b.domains.apps).toEqual([{ appId: "notes" }]);

		// Subsequent full pull now has all 4 domains cached -> sends sinceRev=1 -> fromCache: true
		const c = await client.pullSnapshot();
		expect(
			new URL(`http://127.0.0.1${requestPaths[2]}`).searchParams.get("sinceRev"),
		).toBe("1");
		expect(c.fromCache).toBe(true);
		expect(c.domains.apps).toEqual([{ appId: "notes" }]);

		// (b) Advance bridge to epoch 2, rev 2 updating apps -> partial pull ["settings"] must not poison apps with rev 2
		storeRev = 2;
		storeDomains.apps = [{ appId: "notes-v2" }];

		const d = await client.pullSnapshot(["settings"]);
		expect(d.masterEpoch).toBe(2);
		expect(d.stateRev).toBe(2);
		expect(d.fromCache).toBe(false);
		expect(d.domains.apps).toBeUndefined();

		// Now pull ["apps"] -> must omit sinceRev and receive fresh rev-2 apps
		const e = await client.pullSnapshot(["apps"]);
		expect(
			new URL(`http://127.0.0.1${requestPaths[4]}`).searchParams.has("sinceRev"),
		).toBe(false);
		expect(e.masterEpoch).toBe(2);
		expect(e.stateRev).toBe(2);
		expect(e.fromCache).toBe(false);
		expect(e.domains.apps).toEqual([{ appId: "notes-v2" }]);
	});

	it("R18 Fable B1: recovers from bridge epoch drop (epoch 3 rev 5 -> epoch 0 rev 5) with unchanged:true by re-pulling full snapshot and dropping stale epoch-3 domains", async () => {
		const bridgeId = "br_r18_epoch_drop_unchanged";
		const storage = createMemoryStorage();
		const cache = new MasterStateLocalCache(storage);
		cache.write({
			bridgeId,
			masterEpoch: 3,
			stateRev: 5,
			domains: {
				settings: { theme: "stale-epoch-3" },
				apps: [{ appId: "stale-epoch-3-app" }],
			},
			updatedAt: "2026-12-30T00:05:00Z",
			cachedAt: "2026-12-30T00:05:00Z",
		});

		const requestPaths: string[] = [];
		const transport: MasterBridgeRpcTransport = {
			request: vi.fn(async (req): Promise<MasterBridgeRpcResponse> => {
				requestPaths.push(req.path);
				const url = new URL(`http://127.0.0.1${req.path}`);
				const sinceRev = url.searchParams.get("sinceRev");
				const unchanged = sinceRev !== null && Number(sinceRev) >= 5;
				return {
					status: 200,
					body: {
						protocolVersion: SUPPORTED_STATE_PROTOCOL_VERSION,
						schemaVersion: SUPPORTED_STATE_SCHEMA_VERSION,
						bridgeId,
						masterEpoch: 0,
						stateRev: 5,
						unchanged,
						data: unchanged ? {} : { settings: { theme: "fresh-epoch-0" } },
						updatedAt: "2026-12-30T01:05:00Z",
					},
				};
			}),
		};

		const client = new MasterBridgeSyncClient({
			transport,
			bridgeId,
			deviceId: "dev-r18-1",
			cache,
		});

		const res = await client.pullSnapshot(["settings"]);
		expect(requestPaths).toHaveLength(2);
		expect(
			new URL(`http://127.0.0.1${requestPaths[0]}`).searchParams.get("sinceRev"),
		).toBe("5");
		expect(
			new URL(`http://127.0.0.1${requestPaths[1]}`).searchParams.has("sinceRev"),
		).toBe(false);
		expect(res.status).toBe("synced");
		expect(res.fromCache).toBe(false);
		expect(res.masterEpoch).toBe(0);
		expect(res.stateRev).toBe(5);
		expect(res.domains).toEqual({ settings: { theme: "fresh-epoch-0" } });
		expect(cache.read(bridgeId)?.domains).toEqual({
			settings: { theme: "fresh-epoch-0" },
		});
		expect(cache.read(bridgeId)?.domains.apps).toBeUndefined();
	});

	it("R18 Fable B1: commits lower epoch with unchanged:false and forceFull:true cleanly", async () => {
		const bridgeId = "br_r18_epoch_drop_full";
		const storage = createMemoryStorage();
		const cache = new MasterStateLocalCache(storage);
		cache.write({
			bridgeId,
			masterEpoch: 3,
			stateRev: 5,
			domains: {
				settings: { theme: "stale-epoch-3" },
				apps: [{ appId: "stale-app" }],
			},
			updatedAt: "2026-12-30T00:05:00Z",
			cachedAt: "2026-12-30T00:05:00Z",
		});

		const { transport } = createMockTransport(() => ({
			status: 200,
			body: {
				protocolVersion: SUPPORTED_STATE_PROTOCOL_VERSION,
				schemaVersion: SUPPORTED_STATE_SCHEMA_VERSION,
				bridgeId,
				masterEpoch: 0,
				stateRev: 6,
				unchanged: false,
				data: { settings: { theme: "epoch-0-rev-6" } },
				updatedAt: "2026-12-30T01:06:00Z",
			},
		}));

		const client = new MasterBridgeSyncClient({
			transport,
			bridgeId,
			deviceId: "dev-r18-2",
			cache,
		});

		const incremental = await client.pullSnapshot(["settings"]);
		expect(incremental.status).toBe("synced");
		expect(incremental.masterEpoch).toBe(0);
		expect(incremental.stateRev).toBe(6);
		expect(incremental.domains).toEqual({
			settings: { theme: "epoch-0-rev-6" },
		});
		expect(cache.read(bridgeId)?.domains.apps).toBeUndefined();

		// Re-seed epoch 3 rev 5 and verify forceFull: true also commits epoch 0 rev 6
		cache.write({
			bridgeId,
			masterEpoch: 3,
			stateRev: 5,
			domains: { settings: { theme: "stale-epoch-3" } },
			updatedAt: "2026-12-30T00:05:00Z",
			cachedAt: "2026-12-30T00:05:00Z",
		});
		const forced = await client.pullSnapshot(["settings"], { forceFull: true });
		expect(forced.status).toBe("synced");
		expect(forced.masterEpoch).toBe(0);
		expect(forced.stateRev).toBe(6);
		expect(forced.domains).toEqual({ settings: { theme: "epoch-0-rev-6" } });
	});

	it("R18 Fable B1: recovers from state-dir wipe (epoch 0 rev 5 -> epoch 0 rev 2) with unchanged:true by re-pulling full snapshot", async () => {
		const bridgeId = "br_r18_state_wipe";
		const storage = createMemoryStorage();
		const cache = new MasterStateLocalCache(storage);
		cache.write({
			bridgeId,
			masterEpoch: 0,
			stateRev: 5,
			domains: {
				settings: { theme: "pre-wipe-rev-5" },
				memory: { notes: ["stale"] },
			},
			updatedAt: "2026-12-30T00:05:00Z",
			cachedAt: "2026-12-30T00:05:00Z",
		});

		const requestPaths: string[] = [];
		const transport: MasterBridgeRpcTransport = {
			request: vi.fn(async (req): Promise<MasterBridgeRpcResponse> => {
				requestPaths.push(req.path);
				const url = new URL(`http://127.0.0.1${req.path}`);
				const sinceRev = url.searchParams.get("sinceRev");
				const unchanged = sinceRev !== null && Number(sinceRev) >= 2;
				return {
					status: 200,
					body: {
						protocolVersion: SUPPORTED_STATE_PROTOCOL_VERSION,
						schemaVersion: SUPPORTED_STATE_SCHEMA_VERSION,
						bridgeId,
						masterEpoch: 0,
						stateRev: 2,
						unchanged,
						data: unchanged ? {} : { settings: { theme: "post-wipe-rev-2" } },
						updatedAt: "2026-12-30T02:02:00Z",
					},
				};
			}),
		};

		const client = new MasterBridgeSyncClient({
			transport,
			bridgeId,
			deviceId: "dev-r18-3",
			cache,
		});

		const res = await client.pullSnapshot(["settings"]);
		expect(requestPaths).toHaveLength(2);
		expect(
			new URL(`http://127.0.0.1${requestPaths[0]}`).searchParams.get("sinceRev"),
		).toBe("5");
		expect(
			new URL(`http://127.0.0.1${requestPaths[1]}`).searchParams.has("sinceRev"),
		).toBe(false);
		expect(res.status).toBe("synced");
		expect(res.fromCache).toBe(false);
		expect(res.masterEpoch).toBe(0);
		expect(res.stateRev).toBe(2);
		expect(res.domains).toEqual({ settings: { theme: "post-wipe-rev-2" } });
		expect(cache.read(bridgeId)?.domains).toEqual({
			settings: { theme: "post-wipe-rev-2" },
		});
		expect(cache.read(bridgeId)?.domains.memory).toBeUndefined();
	});

	it("R18 Fable B1: pushDomainPatch commits reset epoch/rev when no concurrent write occurred, and skips overwrite when cache advanced concurrently", async () => {
		const bridgeId = "br_r18_patch_reset";
		const storage = createMemoryStorage();
		const cache = new MasterStateLocalCache(storage);
		cache.write({
			bridgeId,
			masterEpoch: 3,
			stateRev: 5,
			domains: {
				settings: { theme: "old-epoch-3" },
				apps: [{ appId: "stale-epoch-3-app" }],
			},
			updatedAt: "2026-12-30T00:05:00Z",
			cachedAt: "2026-12-30T00:05:00Z",
		});

		// (a) No concurrent write -> reset epoch 0 rev 1 commits cleanly without merging stale epoch-3 domains
		const { transport: resetTransport } = createMockTransport(() => ({
			status: 200,
			body: {
				ok: true,
				bridgeId,
				masterEpoch: 0,
				stateRev: 1,
				updatedAt: "2026-12-30T01:01:00Z",
			},
		}));
		const clientA = new MasterBridgeSyncClient({
			transport: resetTransport,
			bridgeId,
			deviceId: "dev-r18-patch-a",
			cache,
		});
		const patchRes = await clientA.pushDomainPatch(
			"settings",
			{ theme: "new-epoch-0" },
			{ baseRev: 0, masterEpoch: 0 },
		);
		expect(patchRes.ok).toBe(true);
		expect(patchRes.masterEpoch).toBe(0);
		expect(patchRes.stateRev).toBe(1);
		expect(cache.read(bridgeId)).toMatchObject({
			bridgeId,
			masterEpoch: 0,
			stateRev: 1,
			domains: { settings: { theme: "new-epoch-0" } },
		});
		expect(cache.read(bridgeId)?.domains.apps).toBeUndefined();

		// (b) Concurrent in-flight write advances cache to (epoch 0, rev 10) while patch (rev 2) is in flight -> skip overwrite
		let resolveSlowPatch!: (res: MasterBridgeRpcResponse) => void;
		const slowPatchTransport: MasterBridgeRpcTransport = {
			request: vi.fn(
				() =>
					new Promise<MasterBridgeRpcResponse>((resolve) => {
						resolveSlowPatch = resolve;
					}),
			),
		};
		const clientB = new MasterBridgeSyncClient({
			transport: slowPatchTransport,
			bridgeId,
			deviceId: "dev-r18-patch-b",
			cache,
		});
		const slowPatchPromise = clientB.pushDomainPatch(
			"settings",
			{ theme: "slow-rev-2" },
			{ baseRev: 1, masterEpoch: 0 },
		);
		// Concurrent writer advances cache to rev 10 while patch is in flight
		cache.write({
			bridgeId,
			masterEpoch: 0,
			stateRev: 10,
			domains: { settings: { theme: "concurrent-rev-10" } },
			updatedAt: "2026-12-30T01:10:00Z",
			cachedAt: "2026-12-30T01:10:00Z",
		});
		resolveSlowPatch({
			status: 200,
			body: {
				ok: true,
				bridgeId,
				masterEpoch: 0,
				stateRev: 2,
				updatedAt: "2026-12-30T01:02:00Z",
			},
		});
		const slowRes = await slowPatchPromise;
		expect(slowRes.ok).toBe(true);
		// Cache must remain at rev 10, not regressed to rev 2
		expect(cache.read(bridgeId)).toMatchObject({
			masterEpoch: 0,
			stateRev: 10,
			domains: { settings: { theme: "concurrent-rev-10" } },
		});
	});

	it("R18 Fable B1: concurrent raw localStorage advance during an in-flight pull still discards stale out-of-order response", async () => {
		const bridgeId = "br_r18_raw_ls_race";
		const cache = new MasterStateLocalCache();
		cache.clear(bridgeId);
		cache.write({
			bridgeId,
			masterEpoch: 1,
			stateRev: 3,
			domains: { settings: { v: 3 } },
			updatedAt: "2026-12-30T00:03:00Z",
			cachedAt: "2026-12-30T00:03:00Z",
		});

		let resolveSlowPull!: (res: MasterBridgeRpcResponse) => void;
		const transport: MasterBridgeRpcTransport = {
			request: vi.fn(
				() =>
					new Promise<MasterBridgeRpcResponse>((resolve) => {
						resolveSlowPull = resolve;
					}),
			),
		};

		const client = new MasterBridgeSyncClient({
			transport,
			bridgeId,
			deviceId: "dev-r18-raw-ls",
			cache,
		});

		const pullPromise = client.pullSnapshot(["settings"]);
		// Simulate another tab advancing raw localStorage directly (bypassing MasterStateLocalCache.write)
		localStorage.setItem(
			`${MASTER_STATE_CACHE_KEY_PREFIX}${bridgeId}`,
			JSON.stringify({
				bridgeId,
				masterEpoch: 2,
				stateRev: 8,
				domains: { settings: { v: 8 } },
				updatedAt: "2026-12-30T00:08:00Z",
				cachedAt: "2026-12-30T00:08:00Z",
			}),
		);

		resolveSlowPull({
			status: 200,
			body: {
				protocolVersion: SUPPORTED_STATE_PROTOCOL_VERSION,
				schemaVersion: SUPPORTED_STATE_SCHEMA_VERSION,
				bridgeId,
				masterEpoch: 1,
				stateRev: 4,
				unchanged: false,
				data: { settings: { v: 4 } },
				updatedAt: "2026-12-30T00:04:00Z",
			},
		});

		const result = await pullPromise;
		expect(result.status).toBe("idle");
		expect(result.unchanged).toBe(true);
		expect(result.masterEpoch).toBe(2);
		expect(result.stateRev).toBe(8);
		expect(cache.read(bridgeId)).toMatchObject({
			masterEpoch: 2,
			stateRev: 8,
			domains: { settings: { v: 8 } },
		});
	});

	it("R20 Neon #2 + Fable NB#3 & Nit #5: reconciles placeholder bridgeId to canonical cacheBridgeId across pull/offline/patch and never adopts cross-bridgeId cache on unchanged:true", async () => {
		const canonicalBridgeId = "br_persistent_42";
		const storage = createMemoryStorage();
		const cache = new MasterStateLocalCache(storage);

		let serverRev = 3;
		const serverEpoch = 1;
		let offline = false;
		const snapshotPaths: string[] = [];
		const patchBodies: Array<Record<string, unknown>> = [];

		const transport: MasterBridgeRpcTransport = {
			request: vi.fn(
				async (req: MasterBridgeRpcRequest): Promise<MasterBridgeRpcResponse> => {
					if (offline) {
						throw new Error("bridge offline");
					}
					if (req.method === "GET" && req.path.startsWith("/v1/master-state/snapshot")) {
						snapshotPaths.push(req.path);
						const url = new URL(`http://127.0.0.1${req.path}`);
						const sinceRev = url.searchParams.get("sinceRev");
						const unchanged = sinceRev !== null && Number(sinceRev) >= serverRev;
						return {
							status: 200,
							body: {
								protocolVersion: SUPPORTED_STATE_PROTOCOL_VERSION,
								schemaVersion: SUPPORTED_STATE_SCHEMA_VERSION,
								bridgeId: canonicalBridgeId,
								masterEpoch: serverEpoch,
								stateRev: serverRev,
								unchanged,
								data: unchanged
									? {}
									: { settings: { theme: "canonical-v3" } },
								updatedAt: "2026-12-30T10:00:00Z",
							},
						};
					}
					if (req.method === "POST" && req.path === "/v1/master-state/patch") {
						const body = req.body as Record<string, unknown>;
						patchBodies.push(body);
						serverRev += 1;
						return {
							status: 200,
							body: {
								ok: true,
								bridgeId: canonicalBridgeId,
								masterEpoch: serverEpoch,
								stateRev: serverRev,
								updatedAt: "2026-12-30T10:01:00Z",
							},
						};
					}
					return { status: 404, body: { error: "not_found" } };
				},
			),
		};

		const client = new MasterBridgeSyncClient({
			transport,
			bridgeId: "local-master-bridge",
			deviceId: "dev-r20-canonical",
			cache,
		});

		// 1. Initial pullSnapshot reconciles canonical cacheBridgeId -> getCachedState() returns it
		const first = await client.pullSnapshot(["settings"]);
		expect(first.status).toBe("synced");
		expect(first.bridgeId).toBe(canonicalBridgeId);
		expect(first.stateRev).toBe(3);
		expect(client.getCachedState()).toMatchObject({
			bridgeId: canonicalBridgeId,
			masterEpoch: 1,
			stateRev: 3,
			domains: { settings: { theme: "canonical-v3" } },
		});

		// 2. Subsequent pullSnapshot sends sinceRev=3 and returns fromCache: true on unchanged: true
		const second = await client.pullSnapshot(["settings"]);
		expect(
			new URL(`http://127.0.0.1${snapshotPaths[1]}`).searchParams.get("sinceRev"),
		).toBe("3");
		expect(second.status).toBe("synced");
		expect(second.unchanged).toBe(true);
		expect(second.fromCache).toBe(true);
		expect(second.bridgeId).toBe(canonicalBridgeId);
		expect(second.domains.settings).toEqual({ theme: "canonical-v3" });

		// 3. Subsequent offline pullSnapshot returns status: "offline_cached" (does NOT throw)
		offline = true;
		const offlineSnap = await client.pullSnapshot(["settings"]);
		expect(offlineSnap.status).toBe("offline_cached");
		expect(offlineSnap.fromCache).toBe(true);
		expect(offlineSnap.bridgeId).toBe(canonicalBridgeId);
		expect(offlineSnap.stateRev).toBe(3);
		expect(offlineSnap.domains.settings).toEqual({ theme: "canonical-v3" });

		// 4. Subsequent pushDomainPatch without explicit baseRev sends cached baseRev (3, not 0)
		offline = false;
		const patchRes = await client.pushDomainPatch("settings", {
			theme: "patched-v4",
		});
		expect(patchRes.ok).toBe(true);
		expect(patchBodies).toHaveLength(1);
		expect(patchBodies[0]?.baseRev).toBe(3);
		expect(patchBodies[0]?.masterEpoch).toBe(1);
		expect(client.getCachedState()).toMatchObject({
			bridgeId: canonicalBridgeId,
			stateRev: 4,
			domains: { settings: { theme: "patched-v4" } },
		});

		// 5. Fable Nit #5: cached record under a DIFFERENT bridgeId with matching epoch/rev is NEVER adopted on unchanged:true
		const crossStorage = createMemoryStorage();
		const crossCache = new MasterStateLocalCache(crossStorage);
		crossCache.write({
			bridgeId: "br_old_other",
			masterEpoch: 1,
			stateRev: 7,
			domains: { settings: { theme: "stale-other-bridge" } },
			updatedAt: "2026-12-30T09:00:00Z",
			cachedAt: "2026-12-30T09:00:00Z",
		});
		const crossPaths: string[] = [];
		const crossTransport: MasterBridgeRpcTransport = {
			request: vi.fn(
				async (req: MasterBridgeRpcRequest): Promise<MasterBridgeRpcResponse> => {
					crossPaths.push(req.path);
					const url = new URL(`http://127.0.0.1${req.path}`);
					const sinceRev = url.searchParams.get("sinceRev");
					const unchanged = sinceRev !== null && Number(sinceRev) >= 7;
					return {
						status: 200,
						body: {
							protocolVersion: SUPPORTED_STATE_PROTOCOL_VERSION,
							schemaVersion: SUPPORTED_STATE_SCHEMA_VERSION,
							bridgeId: "br_new_distinct",
							masterEpoch: 1,
							stateRev: 7,
							unchanged,
							data: unchanged
								? {}
								: { settings: { theme: "fresh-new-bridge" } },
							updatedAt: "2026-12-30T10:07:00Z",
						},
					};
				},
			),
		};
		const crossClient = new MasterBridgeSyncClient({
			transport: crossTransport,
			bridgeId: "br_old_other",
			deviceId: "dev-r20-cross",
			cache: crossCache,
		});
		const crossSnap = await crossClient.pullSnapshot(["settings"]);
		// First call sent sinceRev=7 -> server returned unchanged:true for br_new_distinct -> must NOT adopt br_old_other's cache; triggers forceFull re-pull
		expect(crossPaths).toHaveLength(2);
		expect(
			new URL(`http://127.0.0.1${crossPaths[0]}`).searchParams.get("sinceRev"),
		).toBe("7");
		expect(
			new URL(`http://127.0.0.1${crossPaths[1]}`).searchParams.has("sinceRev"),
		).toBe(false);
		expect(crossSnap.fromCache).toBe(false);
		expect(crossSnap.bridgeId).toBe("br_new_distinct");
		expect(crossSnap.domains.settings).toEqual({ theme: "fresh-new-bridge" });
		expect(crossClient.getCachedState()).toMatchObject({
			bridgeId: "br_new_distinct",
			stateRev: 7,
			domains: { settings: { theme: "fresh-new-bridge" } },
		});
	});

	it("R20 Fix3: persists canonical bridgeId alias across client remounts (with and without targetKey), prevents cross-target bleed, and shares target-scoped alias across placeholders", async () => {
		const canonicalBridgeId = "br_persistent_42";

		// --- Case A: Without targetKey (mock transport) ---
		const storageNoTarget = createMemoryStorage();
		const { transport: onlineTransportNoTarget } = createMockTransport(() => ({
			status: 200,
			body: {
				protocolVersion: SUPPORTED_STATE_PROTOCOL_VERSION,
				schemaVersion: SUPPORTED_STATE_SCHEMA_VERSION,
				bridgeId: canonicalBridgeId,
				masterEpoch: 2,
				stateRev: 9,
				unchanged: false,
				data: { settings: { theme: "no-target-v9" } },
				updatedAt: "2026-12-30T11:00:00Z",
			},
		}));
		const initialNoTarget = new MasterBridgeSyncClient({
			transport: onlineTransportNoTarget,
			bridgeId: "local-master-bridge",
			deviceId: "dev-remount-1",
			storage: storageNoTarget,
		});
		const initialSnap = await initialNoTarget.pullSnapshot(["settings"]);
		expect(initialSnap.status).toBe("synced");
		expect(initialSnap.bridgeId).toBe(canonicalBridgeId);

		// Recreated client with same placeholder + same storage while bridge is offline
		const { transport: offlineTransportNoTarget } = createMockTransport(() => {
			throw new Error("bridge offline");
		});
		const recreatedNoTarget = new MasterBridgeSyncClient({
			transport: offlineTransportNoTarget,
			bridgeId: "local-master-bridge",
			deviceId: "dev-remount-1",
			storage: storageNoTarget,
		});
		expect(recreatedNoTarget.getCachedState()).toMatchObject({
			bridgeId: canonicalBridgeId,
			masterEpoch: 2,
			stateRev: 9,
			domains: { settings: { theme: "no-target-v9" } },
		});
		const offlineSnapNoTarget = await recreatedNoTarget.pullSnapshot(["settings"]);
		expect(offlineSnapNoTarget).toMatchObject({
			status: "offline_cached",
			fromCache: true,
			bridgeId: canonicalBridgeId,
			masterEpoch: 2,
			stateRev: 9,
			domains: { settings: { theme: "no-target-v9" } },
		});

		// --- Case B: With createLocalBridgeMasterSyncTransport (targetKey-scoped) ---
		const storageWithTarget = createMemoryStorage();
		const bridgeAConfig = {
			baseUrl: "http://127.0.0.1:3940",
			adapter: "agy" as const,
			persistToken: true,
			transportMode: "http" as const,
		};
		const bridgeBConfig = {
			baseUrl: "http://127.0.0.1:3955",
			adapter: "agy" as const,
			persistToken: true,
			transportMode: "http" as const,
		};

		const onlineFetchA = vi.fn(async () => {
			return new Response(
				JSON.stringify({
					protocolVersion: SUPPORTED_STATE_PROTOCOL_VERSION,
					schemaVersion: SUPPORTED_STATE_SCHEMA_VERSION,
					bridgeId: canonicalBridgeId,
					masterEpoch: 3,
					stateRev: 12,
					unchanged: false,
					data: { settings: { theme: "bridge-a-v12" } },
					updatedAt: "2026-12-30T11:10:00Z",
				}),
				{ status: 200, headers: { "Content-Type": "application/json" } },
			);
		});
		const transportAOnline = createLocalBridgeMasterSyncTransport({
			config: bridgeAConfig,
			token: "tok-a",
			fetchImpl: onlineFetchA as typeof fetch,
		});
		expect(transportAOnline.targetKey).toBe(getLocalBridgeTargetKey(bridgeAConfig));

		const clientAInitial = new MasterBridgeSyncClient({
			transport: transportAOnline,
			bridgeId: "local-master-bridge",
			deviceId: "dev-remount-2",
			storage: storageWithTarget,
		});
		const snapA = await clientAInitial.pullSnapshot(["settings"]);
		expect(snapA.status).toBe("synced");
		expect(snapA.bridgeId).toBe(canonicalBridgeId);

		// 1 & 2. Remounted client for Bridge A while offline finds canonical cache & returns offline_cached
		const failingFetch = vi.fn(async () => {
			throw new Error("ECONNREFUSED");
		});
		const transportAOffline = createLocalBridgeMasterSyncTransport({
			config: bridgeAConfig,
			token: "tok-a",
			fetchImpl: failingFetch as typeof fetch,
		});
		const clientARecreated = new MasterBridgeSyncClient({
			transport: transportAOffline,
			bridgeId: "local-master-bridge",
			deviceId: "dev-remount-2",
			storage: storageWithTarget,
		});
		expect(clientARecreated.getCachedState()).toMatchObject({
			bridgeId: canonicalBridgeId,
			masterEpoch: 3,
			stateRev: 12,
			domains: { settings: { theme: "bridge-a-v12" } },
		});
		const offlineSnapA = await clientARecreated.pullSnapshot(["settings"]);
		expect(offlineSnapA).toMatchObject({
			status: "offline_cached",
			fromCache: true,
			bridgeId: canonicalBridgeId,
			masterEpoch: 3,
			stateRev: 12,
			domains: { settings: { theme: "bridge-a-v12" } },
		});

		// 3. Switching baseUrl (Bridge B, different targetKey) does NOT bleed Bridge A's cache when offline
		const transportBOffline = createLocalBridgeMasterSyncTransport({
			config: bridgeBConfig,
			token: "tok-b",
			fetchImpl: failingFetch as typeof fetch,
		});
		expect(transportBOffline.targetKey).toBe(getLocalBridgeTargetKey(bridgeBConfig));
		expect(transportBOffline.targetKey).not.toBe(transportAOffline.targetKey);

		const clientBOffline = new MasterBridgeSyncClient({
			transport: transportBOffline,
			bridgeId: "local-master-bridge",
			deviceId: "dev-remount-2",
			storage: storageWithTarget,
		});
		expect(clientBOffline.getCachedState()).toBeNull();
		await expect(clientBOffline.pullSnapshot(["settings"])).rejects.toThrow(
			/ECONNREFUSED/,
		);

		// 4. Placeholder "default" (pushMasterBrainRouting pattern) shares the same target:<targetKey>
		// canonical alias with "local-master-bridge" (MasterBridgeSyncPanel pattern) for the same baseUrl
		const clientADefaultPlaceholder = new MasterBridgeSyncClient({
			transport: transportAOffline,
			bridgeId: "default",
			deviceId: "dev-remount-2",
			storage: storageWithTarget,
		});
		expect(clientADefaultPlaceholder.getCachedState()).toMatchObject({
			bridgeId: canonicalBridgeId,
			masterEpoch: 3,
			stateRev: 12,
			domains: { settings: { theme: "bridge-a-v12" } },
		});
		const offlineSnapDefault = await clientADefaultPlaceholder.pullSnapshot([
			"settings",
		]);
		expect(offlineSnapDefault).toMatchObject({
			status: "offline_cached",
			fromCache: true,
			bridgeId: canonicalBridgeId,
			masterEpoch: 3,
			stateRev: 12,
			domains: { settings: { theme: "bridge-a-v12" } },
		});

		// 5. Commit guard: when shouldCommitCache() is false, canonical alias is NOT persisted
		const storageGuarded = createMemoryStorage();
		const guardedClient = new MasterBridgeSyncClient({
			transport: transportAOnline,
			bridgeId: "local-master-bridge",
			deviceId: "dev-remount-guarded",
			storage: storageGuarded,
			shouldCommitCache: () => false,
		});
		const guardedSnap = await guardedClient.pullSnapshot(["settings"]);
		expect(guardedSnap.status).toBe("idle");
		expect(
			new MasterStateLocalCache(storageGuarded).readCanonicalBridgeId(
				`target:${getLocalBridgeTargetKey(bridgeAConfig)}`,
			),
		).toBeNull();
	});

	it("R20 Fix4: isolates target-scoped clients from legacy placeholder-keyed snapshots and keeps legacy placeholder server bridgeIds target-isolated", async () => {
		// 1. Seed legacy placeholder-keyed cache records under "local-master-bridge", "default", and "local"
		const storage = createMemoryStorage();
		const seededCache = new MasterStateLocalCache(storage);
		for (const legacyId of ["local-master-bridge", "default", "local"] as const) {
			seededCache.write({
				bridgeId: legacyId,
				masterEpoch: 1,
				stateRev: 5,
				domains: { settings: { theme: `legacy-${legacyId}` } },
				updatedAt: "2026-12-30T11:30:00Z",
				cachedAt: "2026-12-30T11:30:00Z",
			});
		}

		// New target-scoped MasterBridgeSyncClient for Bridge B with no alias
		const bridgeBConfig = {
			baseUrl: "http://127.0.0.1:4940",
			adapter: "agy" as const,
			persistToken: true,
			transportMode: "http" as const,
		};
		const offlineFetch = vi.fn(async () => {
			throw new Error("ECONNREFUSED bridge B");
		});
		const transportBOffline = createLocalBridgeMasterSyncTransport({
			config: bridgeBConfig,
			token: "tok-bridge-b",
			fetchImpl: offlineFetch as typeof fetch,
		});
		const clientB = new MasterBridgeSyncClient({
			transport: transportBOffline,
			bridgeId: "local-master-bridge",
			deviceId: "dev-r20-fix4",
			storage,
		});

		expect(clientB.getCachedState()).toBeNull();
		await expect(clientB.pullSnapshot(["settings"])).rejects.toThrow(
			/ECONNREFUSED bridge B/,
		);

		// 2. Two target-scoped clients on different baseUrls whose servers both return legacy placeholder bridgeId: "local"
		const isolatedStorage = createMemoryStorage();
		const serverAConfig = {
			baseUrl: "http://127.0.0.1:4941",
			adapter: "agy" as const,
			persistToken: true,
			transportMode: "http" as const,
		};
		const serverBConfig = {
			baseUrl: "http://127.0.0.1:4942",
			adapter: "agy" as const,
			persistToken: true,
			transportMode: "http" as const,
		};

		const fetchServerA = vi.fn(async () => {
			return new Response(
				JSON.stringify({
					protocolVersion: SUPPORTED_STATE_PROTOCOL_VERSION,
					schemaVersion: SUPPORTED_STATE_SCHEMA_VERSION,
					bridgeId: "local",
					masterEpoch: 1,
					stateRev: 2,
					unchanged: false,
					data: { settings: { theme: "server-a-local" } },
					updatedAt: "2026-12-30T12:00:00Z",
				}),
				{ status: 200, headers: { "Content-Type": "application/json" } },
			);
		});
		const fetchServerB = vi.fn(async () => {
			return new Response(
				JSON.stringify({
					protocolVersion: SUPPORTED_STATE_PROTOCOL_VERSION,
					schemaVersion: SUPPORTED_STATE_SCHEMA_VERSION,
					bridgeId: "local",
					masterEpoch: 1,
					stateRev: 4,
					unchanged: false,
					data: { settings: { theme: "server-b-local" } },
					updatedAt: "2026-12-30T12:01:00Z",
				}),
				{ status: 200, headers: { "Content-Type": "application/json" } },
			);
		});

		const clientServerA = new MasterBridgeSyncClient({
			transport: createLocalBridgeMasterSyncTransport({
				config: serverAConfig,
				token: "tok-a",
				fetchImpl: fetchServerA as typeof fetch,
			}),
			bridgeId: "local-master-bridge",
			deviceId: "dev-r20-fix4",
			storage: isolatedStorage,
		});
		const clientServerB = new MasterBridgeSyncClient({
			transport: createLocalBridgeMasterSyncTransport({
				config: serverBConfig,
				token: "tok-b",
				fetchImpl: fetchServerB as typeof fetch,
			}),
			bridgeId: "local-master-bridge",
			deviceId: "dev-r20-fix4",
			storage: isolatedStorage,
		});

		const snapA = await clientServerA.pullSnapshot(["settings"]);
		const snapB = await clientServerB.pullSnapshot(["settings"]);
		expect(snapA.status).toBe("synced");
		expect(snapB.status).toBe("synced");
		expect(snapA.bridgeId).toBe(`target:${getLocalBridgeTargetKey(serverAConfig)}`);
		expect(snapB.bridgeId).toBe(`target:${getLocalBridgeTargetKey(serverBConfig)}`);
		expect(snapA.bridgeId).not.toBe(snapB.bridgeId);

		// Neither client should have written to the un-scoped "local" key
		const isolatedCache = new MasterStateLocalCache(isolatedStorage);
		expect(isolatedCache.read("local")).toBeNull();

		// Both clients retain their own isolated cached snapshots
		expect(clientServerA.getCachedState()).toMatchObject({
			bridgeId: `target:${getLocalBridgeTargetKey(serverAConfig)}`,
			stateRev: 2,
			domains: { settings: { theme: "server-a-local" } },
		});
		expect(clientServerB.getCachedState()).toMatchObject({
			bridgeId: `target:${getLocalBridgeTargetKey(serverBConfig)}`,
			stateRev: 4,
			domains: { settings: { theme: "server-b-local" } },
		});

		// Remounting both offline returns each target's own cached snapshot without cross-target bleed
		const clientServerAOffline = new MasterBridgeSyncClient({
			transport: createLocalBridgeMasterSyncTransport({
				config: serverAConfig,
				token: "tok-a",
				fetchImpl: offlineFetch as typeof fetch,
			}),
			bridgeId: "local-master-bridge",
			deviceId: "dev-r20-fix4",
			storage: isolatedStorage,
		});
		const clientServerBOffline = new MasterBridgeSyncClient({
			transport: createLocalBridgeMasterSyncTransport({
				config: serverBConfig,
				token: "tok-b",
				fetchImpl: offlineFetch as typeof fetch,
			}),
			bridgeId: "local-master-bridge",
			deviceId: "dev-r20-fix4",
			storage: isolatedStorage,
		});
		expect(await clientServerAOffline.pullSnapshot(["settings"])).toMatchObject({
			status: "offline_cached",
			fromCache: true,
			stateRev: 2,
			domains: { settings: { theme: "server-a-local" } },
		});
		expect(await clientServerBOffline.pullSnapshot(["settings"])).toMatchObject({
			status: "offline_cached",
			fromCache: true,
			stateRev: 4,
			domains: { settings: { theme: "server-b-local" } },
		});
	});

	it("R20 Fix5: ignores persisted placeholder aliases on target-scoped construction and clears stale canonical alias on legacy fallback", async () => {
		// Case 1: Pre-seed storage with a legacy snapshot under "local" AND a persisted target alias target:<targetKey> -> "local"
		const storage1 = createMemoryStorage();
		const cache1 = new MasterStateLocalCache(storage1);
		const targetConfig1 = {
			baseUrl: "http://127.0.0.1:4951",
			adapter: "agy" as const,
			persistToken: true,
			transportMode: "http" as const,
		};
		const targetKey1 = getLocalBridgeTargetKey(targetConfig1);
		cache1.write({
			bridgeId: "local",
			masterEpoch: 1,
			stateRev: 9,
			domains: { settings: { theme: "shared-legacy-local" } },
			updatedAt: "2026-12-30T12:10:00Z",
			cachedAt: "2026-12-30T12:10:00Z",
		});
		cache1.writeCanonicalBridgeId(`target:${targetKey1}`, "local");

		const offlineFetch = vi.fn(async () => {
			throw new Error("ECONNREFUSED target offline");
		});
		const client1 = new MasterBridgeSyncClient({
			transport: createLocalBridgeMasterSyncTransport({
				config: targetConfig1,
				token: "tok-1",
				fetchImpl: offlineFetch as typeof fetch,
			}),
			bridgeId: "local-master-bridge",
			deviceId: "dev-r20-fix5",
			storage: storage1,
		});
		expect(client1.getCachedState()).toBeNull();
		await expect(client1.pullSnapshot(["settings"])).rejects.toThrow(
			/ECONNREFUSED target offline/,
		);

		// Case 2: Sync target-scoped client online against canonical "br_old_canonical",
		// then sync same target online against a legacy server returning "local",
		// then remount while offline -> must return the newly synced legacy server's state (NOT "br_old_canonical").
		const storage2 = createMemoryStorage();
		const cache2 = new MasterStateLocalCache(storage2);
		const targetConfig2 = {
			baseUrl: "http://127.0.0.1:4952",
			adapter: "agy" as const,
			persistToken: true,
			transportMode: "http" as const,
		};
		const targetAlias2 = `target:${getLocalBridgeTargetKey(targetConfig2)}`;

		let serverMode: "canonical" | "legacy" = "canonical";
		const switchingFetch = vi.fn(async () => {
			if (serverMode === "canonical") {
				return new Response(
					JSON.stringify({
						protocolVersion: SUPPORTED_STATE_PROTOCOL_VERSION,
						schemaVersion: SUPPORTED_STATE_SCHEMA_VERSION,
						bridgeId: "br_old_canonical",
						masterEpoch: 2,
						stateRev: 10,
						unchanged: false,
						data: { settings: { theme: "old-canonical-theme" } },
						updatedAt: "2026-12-30T12:15:00Z",
					}),
					{ status: 200, headers: { "Content-Type": "application/json" } },
				);
			}
			return new Response(
				JSON.stringify({
					protocolVersion: SUPPORTED_STATE_PROTOCOL_VERSION,
					schemaVersion: SUPPORTED_STATE_SCHEMA_VERSION,
					bridgeId: "local",
					masterEpoch: 1,
					stateRev: 3,
					unchanged: false,
					data: { settings: { theme: "fresh-legacy-theme" } },
					updatedAt: "2026-12-30T12:20:00Z",
				}),
				{ status: 200, headers: { "Content-Type": "application/json" } },
			);
		});

		const client2Online = new MasterBridgeSyncClient({
			transport: createLocalBridgeMasterSyncTransport({
				config: targetConfig2,
				token: "tok-2",
				fetchImpl: switchingFetch as typeof fetch,
			}),
			bridgeId: "local-master-bridge",
			deviceId: "dev-r20-fix5",
			storage: storage2,
		});

		// Step 2a: Sync against canonical "br_old_canonical"
		const canonicalSnap = await client2Online.pullSnapshot(["settings"]);
		expect(canonicalSnap).toMatchObject({
			status: "synced",
			bridgeId: "br_old_canonical",
			masterEpoch: 2,
			stateRev: 10,
			domains: { settings: { theme: "old-canonical-theme" } },
		});
		expect(cache2.readCanonicalBridgeId(targetAlias2)).toBe("br_old_canonical");

		// Step 2b: Same target now backed by legacy server returning bridgeId "local"
		serverMode = "legacy";
		const legacySnap = await client2Online.pullSnapshot(["settings"], {
			forceFull: true,
		});
		expect(legacySnap).toMatchObject({
			status: "synced",
			bridgeId: targetAlias2,
			masterEpoch: 1,
			stateRev: 3,
			domains: { settings: { theme: "fresh-legacy-theme" } },
		});
		expect(cache2.readCanonicalBridgeId(targetAlias2)).toBeNull();
		expect(cache2.read("local")).toBeNull();

		// Step 2c: Remount/recreate target-scoped client while offline
		const client2Offline = new MasterBridgeSyncClient({
			transport: createLocalBridgeMasterSyncTransport({
				config: targetConfig2,
				token: "tok-2",
				fetchImpl: offlineFetch as typeof fetch,
			}),
			bridgeId: "local-master-bridge",
			deviceId: "dev-r20-fix5",
			storage: storage2,
		});
		expect(client2Offline.getCachedState()).toMatchObject({
			bridgeId: targetAlias2,
			masterEpoch: 1,
			stateRev: 3,
			domains: { settings: { theme: "fresh-legacy-theme" } },
		});
		expect(await client2Offline.pullSnapshot(["settings"])).toMatchObject({
			status: "offline_cached",
			fromCache: true,
			bridgeId: targetAlias2,
			masterEpoch: 1,
			stateRev: 3,
			domains: { settings: { theme: "fresh-legacy-theme" } },
		});
	});

	it("R21 B2: canonical client br_A receiving server br_B never persists global alias br_A -> br_B", async () => {
		const storage = createMemoryStorage();
		const cache = new MasterStateLocalCache(storage);
		cache.write({
			bridgeId: "br_A",
			masterEpoch: 1,
			stateRev: 3,
			domains: { settings: { theme: "theme-a" } },
			updatedAt: "2026-12-30T03:00:00Z",
			cachedAt: "2026-12-30T03:00:00Z",
		});

		const { transport: serverBTransport } = createMockTransport(() => ({
			status: 200,
			body: {
				protocolVersion: SUPPORTED_STATE_PROTOCOL_VERSION,
				schemaVersion: SUPPORTED_STATE_SCHEMA_VERSION,
				bridgeId: "br_B",
				masterEpoch: 2,
				stateRev: 9,
				unchanged: false,
				data: { settings: { theme: "theme-b" } },
				updatedAt: "2026-12-30T09:00:00Z",
			},
		}));

		const clientA = new MasterBridgeSyncClient({
			transport: serverBTransport,
			bridgeId: "br_A",
			deviceId: "dev-r21-b2",
			cache,
		});
		const snap = await clientA.pullSnapshot(["settings"]);
		expect(snap).toMatchObject({
			status: "synced",
			bridgeId: "br_B",
			stateRev: 9,
			domains: { settings: { theme: "theme-b" } },
		});
		expect(cache.readCanonicalBridgeId("br_A")).toBeNull();

		// Subsequent canonical br_A client must still read br_A's cache and baseRev 3
		const offlineTransport: MasterBridgeRpcTransport = {
			request: vi.fn(async () => {
				throw new Error("ECONNREFUSED offline");
			}),
		};
		const clientA2 = new MasterBridgeSyncClient({
			transport: offlineTransport,
			bridgeId: "br_A",
			deviceId: "dev-r21-b2",
			cache,
		});
		expect(clientA2.getCachedState()).toMatchObject({
			bridgeId: "br_A",
			stateRev: 3,
			domains: { settings: { theme: "theme-a" } },
		});
		const offlineSnap = await clientA2.pullSnapshot(["settings"]);
		expect(offlineSnap).toMatchObject({
			status: "offline_cached",
			bridgeId: "br_A",
			stateRev: 3,
			domains: { settings: { theme: "theme-a" } },
		});
	});

	it("R21 B3: failed forceFull retry after unchanged:true from br_new rejects with transport error instead of returning br_old offline cache", async () => {
		for (const domains of [["settings"] as const, undefined] as const) {
			const storage = createMemoryStorage();
			const cache = new MasterStateLocalCache(storage);
			const targetConfig = {
				baseUrl: "http://127.0.0.1:4961",
				adapter: "agy" as const,
				persistToken: true,
				transportMode: "http" as const,
			};
			const targetAlias = `target:${getLocalBridgeTargetKey(targetConfig)}`;
			cache.writeCanonicalBridgeId(targetAlias, "br_old");
			cache.write({
				bridgeId: "br_old",
				masterEpoch: 0,
				stateRev: 7,
				domains: {
					settings: { theme: "old" },
					conversations: [{ id: "c-old" }],
					apps: [{ id: "a-old" }],
					memory: { notes: ["old"] },
				},
				updatedAt: "2026-12-30T07:00:00Z",
				cachedAt: "2026-12-30T07:00:00Z",
			});

			let callCount = 0;
			const fetchImpl = vi.fn(async () => {
				callCount += 1;
				if (callCount === 1) {
					return new Response(
						JSON.stringify({
							protocolVersion: SUPPORTED_STATE_PROTOCOL_VERSION,
							schemaVersion: SUPPORTED_STATE_SCHEMA_VERSION,
							bridgeId: "br_new",
							masterEpoch: 0,
							stateRev: 7,
							unchanged: true,
							data: {},
							updatedAt: "2026-12-30T07:05:00Z",
						}),
						{ status: 200, headers: { "Content-Type": "application/json" } },
					);
				}
				throw new Error("ECONNRESET retry failed");
			});

			const client = new MasterBridgeSyncClient({
				transport: createLocalBridgeMasterSyncTransport({
					config: targetConfig,
					token: "tok-r21-b3",
					fetchImpl: fetchImpl as typeof fetch,
				}),
				bridgeId: "local-master-bridge",
				deviceId: "dev-r21-b3",
				storage,
			});

			await expect(client.pullSnapshot(domains)).rejects.toThrow(
				/ECONNRESET retry failed/,
			);
			expect(callCount).toBe(2);
			expect(cache.readCanonicalBridgeId(targetAlias)).toBe("br_new");
			expect(client.getCachedState()).toBeNull();

			// Second offline pullSnapshot on the same client must still reject (never return br_old cache)
			await expect(client.pullSnapshot(domains)).rejects.toThrow(
				/ECONNRESET retry failed/,
			);
			expect(callCount).toBe(3);

			// Remounted offline client on the same targetConfig + storage must not fall back to br_old cache
			const remounted = new MasterBridgeSyncClient({
				transport: createLocalBridgeMasterSyncTransport({
					config: targetConfig,
					token: "tok-r21-b3",
					fetchImpl: fetchImpl as typeof fetch,
				}),
				bridgeId: "local-master-bridge",
				deviceId: "dev-r21-b3",
				storage,
			});
			expect(remounted.getCachedState()).toBeNull();
			await expect(remounted.pullSnapshot(domains)).rejects.toThrow(
				/ECONNRESET retry failed/,
			);
			expect(callCount).toBe(4);

			// Direct br_old cache remains intact for direct br_old connections
			expect(cache.read("br_old")).toMatchObject({
				bridgeId: "br_old",
				stateRev: 7,
				domains: { settings: { theme: "old" } },
			});
		}
	});

	it("R21 Fix6: fails closed on ALL non-relay and incomplete-relay HTTP targets when policy.requireRemoteRelay is true", async () => {
		const requireRemotePolicy = {
			allowLocalLoopbackSidecar: false,
			requireRemoteRelay: true,
		};
		const cases = [
			{
				label: "incomplete relay (blank relayUrl)",
				config: {
					baseUrl: "http://192.168.1.50:3940",
					adapter: "agy" as const,
					persistToken: true,
					transportMode: "relay" as const,
					relayUrl: "",
					bridgeId: "br_1",
				},
			},
			{
				label: "incomplete relay (blank bridgeId)",
				config: {
					baseUrl: "http://192.168.1.50:3940",
					adapter: "agy" as const,
					persistToken: true,
					transportMode: "relay" as const,
					relayUrl: "wss://relay.example.test/relay/client",
					bridgeId: "",
				},
			},
			{
				label: "non-relay http LAN baseUrl",
				config: {
					baseUrl: "http://192.168.1.50:3940",
					adapter: "agy" as const,
					persistToken: true,
					transportMode: "http" as const,
				},
			},
			{
				label: "non-relay http public https baseUrl",
				config: {
					baseUrl: "https://bridge.example.test",
					adapter: "agy" as const,
					persistToken: true,
					transportMode: "http" as const,
				},
			},
		];

		for (const testCase of cases) {
			const fetchImpl = vi.fn();
			const transport = createLocalBridgeMasterSyncTransport({
				config: testCase.config,
				token: "tok-explicit-secret",
				fetchImpl: fetchImpl as typeof fetch,
				mobilePolicy: requireRemotePolicy,
			});

			await expect(
				transport.request({
					method: "GET",
					path: "/v1/master-state/meta",
				}),
			).rejects.toBeInstanceOf(MobileLoopbackBlockedError);

			const client = new MasterBridgeSyncClient({
				transport,
				bridgeId: "local-master-bridge",
				deviceId: "dev-r21-fix6",
				storage: createMemoryStorage(),
			});
			await expect(client.pullSnapshot(["settings"])).rejects.toBeInstanceOf(
				MobileLoopbackBlockedError,
			);
			expect(fetchImpl).toHaveBeenCalledTimes(0);
		}

		expect(() =>
			assertMobileBridgeHttpAllowed("http://192.168.1.50:3940", {
				mobilePolicy: requireRemotePolicy,
			}),
		).toThrow(MobileLoopbackBlockedError);

		expect(() =>
			assertMobileBridgeHttpAllowed("http://192.168.1.50:3940", {
				mobilePolicy: {
					allowLocalLoopbackSidecar: false,
					requireRemoteRelay: false,
				},
			}),
		).not.toThrow();

		expect(() =>
			assertMobileBridgeHttpAllowed("http://127.0.0.1:3940", {
				mobilePolicy: {
					allowLocalLoopbackSidecar: false,
					requireRemoteRelay: false,
				},
			}),
		).toThrow(MobileLoopbackBlockedError);
	});

	it("R22 Fix3: resolveActiveMasterBridgeId ignores stale bridgeId on manual HTTP targets (embeddedSidecar: false)", async () => {
		const { resolveActiveMasterBridgeId } = await import("../master-bridge-sync");
		expect(
			resolveActiveMasterBridgeId({
				transportMode: "http",
				bridgeId: "br_stale",
				embeddedSidecar: false,
			}),
		).toBe("default");
		expect(
			resolveActiveMasterBridgeId(
				{
					transportMode: "http",
					bridgeId: "br_stale",
					embeddedSidecar: false,
				},
				"local-master-bridge",
			),
		).toBe("local-master-bridge");
		expect(
			resolveActiveMasterBridgeId({
				transportMode: "http",
				bridgeId: "br_embedded",
				embeddedSidecar: true,
			}),
		).toBe("br_embedded");
		expect(
			resolveActiveMasterBridgeId({
				transportMode: "relay",
				bridgeId: "br_relay",
				embeddedSidecar: false,
			}),
		).toBe("br_relay");
	});

	it("R24 Fix3 (Astra NB1): pullAndApplyMasterBrainRouting clears stale local endpoint when master omits bridgeEndpoint", async () => {
		localStorage.clear();
		sessionStorage.clear();
		const cfg = {
			baseUrl: "http://127.0.0.1:41979",
			adapter: "local-openai" as const,
			model: "qwen2.5:14b",
			endpoint: "http://127.0.0.1:11434/v1",
			persistToken: true,
			transportMode: "http" as const,
			bridgeId: "br_r24_nb1",
		};
		saveLocalBridgeConfig(cfg);
		setLocalBridgeToken("tok_r24_nb1", true, getLocalBridgeTargetKey(cfg));

		const fetchImpl = vi.fn(async () =>
			new Response(
				JSON.stringify({
					protocolVersion: SUPPORTED_STATE_PROTOCOL_VERSION,
					schemaVersion: SUPPORTED_STATE_SCHEMA_VERSION,
					bridgeId: "br_r24_nb1",
					masterEpoch: 1,
					stateRev: 5,
					unchanged: false,
					data: {
						settings: {
							bridgeAdapter: "local-openai",
							bridgeLocalOpenAiModel: "llama3.1:8b",
						},
					},
					updatedAt: "2026-12-30T11:00:00Z",
				}),
				{ status: 200, headers: { "Content-Type": "application/json" } },
			),
		);

		const result = await pullAndApplyMasterBrainRouting({
			fetchImpl: fetchImpl as unknown as typeof fetch,
		});
		expect(result).not.toBeNull();
		expect(result?.adapter).toBe("local-openai");
		expect(result?.model).toBe("llama3.1:8b");
		expect(result?.endpoint).toBeUndefined();
		expect(loadLocalBridgeConfig().endpoint).toBeUndefined();
	});

	it("R27 B2: in-flight pushDomainPatch with omitted bridgeId after cross-client alias switch returns ok:false and never poisons br_B cache", async () => {
		const storage = createMemoryStorage();
		let resolvePatchA: ((res: MasterBridgeRpcResponse) => void) | null = null;
		const clientA = new MasterBridgeSyncClient({
			transport: {
				targetKey: "http|http://127.0.0.1:49270",
				async request(req): Promise<MasterBridgeRpcResponse> {
					if (req.path === "/v1/master-state/patch") {
						return new Promise<MasterBridgeRpcResponse>((resolve) => {
							resolvePatchA = resolve;
						});
					}
					return {
						status: 200,
						body: {
							protocolVersion: SUPPORTED_STATE_PROTOCOL_VERSION,
							schemaVersion: SUPPORTED_STATE_SCHEMA_VERSION,
							bridgeId: "br_A",
							masterEpoch: 1,
							stateRev: 5,
							unchanged: false,
							data: { settings: { bridgeAdapter: "claude" } },
							updatedAt: "2026-12-30T10:00:00Z",
						},
					};
				},
			},
			bridgeId: "default",
			deviceId: "dev-r27-a",
			storage,
		});

		const clientB = new MasterBridgeSyncClient({
			transport: {
				targetKey: "http|http://127.0.0.1:49270",
				async request(): Promise<MasterBridgeRpcResponse> {
					return {
						status: 200,
						body: {
							protocolVersion: SUPPORTED_STATE_PROTOCOL_VERSION,
							schemaVersion: SUPPORTED_STATE_SCHEMA_VERSION,
							bridgeId: "br_B",
							masterEpoch: 1,
							stateRev: 1,
							unchanged: false,
							data: { settings: { bridgeAdapter: "codex" } },
							updatedAt: "2026-12-30T10:05:00Z",
						},
					};
				},
			},
			bridgeId: "default",
			deviceId: "dev-r27-b",
			storage,
		});

		// Prime clientA on br_A (stateRev 5)
		await clientA.pullSnapshot(["settings"]);
		expect(clientA.getCanonicalBridgeId()).toBe("br_A");
		expect(clientA.getCachedState()?.bridgeId).toBe("br_A");

		// Start in-flight pushDomainPatch on clientA
		const patchPromise = clientA.pushDomainPatch("settings", {
			bridgeAdapter: "agy",
		});
		await vi.waitFor(() => {
			expect(resolvePatchA).not.toBeNull();
		});

		// Separate clientB switches shared canonical alias to br_B (stateRev 1)
		await clientB.pullSnapshot(["settings"], { forceFull: true });
		expect(clientB.getCanonicalBridgeId()).toBe("br_B");
		// getCachedState() on clientA must immediately reflect cross-client canonical switch
		expect(clientA.getCachedState()?.bridgeId).toBe("br_B");
		expect(clientA.getCachedState()?.stateRev).toBe(1);

		// Delayed patch response from br_A arrives WITHOUT bridgeId (real wire shape)
		resolvePatchA!({
			status: 200,
			body: {
				ok: true,
				stateRev: 6,
				domainRev: 6,
				masterEpoch: 1,
				domain: "settings",
				updatedAt: "2026-12-30T10:06:00Z",
			},
		});
		const patchRes = await patchPromise;
		expect(patchRes.ok).toBe(false);
		expect(patchRes.errorCode).toBe("canonical_bridge_changed");
		// Alias and br_B cache must remain untouched
		expect(clientB.getCanonicalBridgeId()).toBe("br_B");
		expect(clientB.getCachedState()?.bridgeId).toBe("br_B");
		expect(clientB.getCachedState()?.stateRev).toBe(1);
		expect(
			(clientB.getCachedState()?.domains.settings as { bridgeAdapter?: string })
				?.bridgeAdapter,
		).toBe("codex");
	});

	it("R27 B2: in-flight checkCompatibility from br_A after cross-client switch to br_B does not revert alias or status", async () => {
		const storage = createMemoryStorage();
		let resolveMetaA: ((res: MasterBridgeRpcResponse) => void) | null = null;
		const clientA = new MasterBridgeSyncClient({
			transport: {
				targetKey: "http|http://127.0.0.1:49271",
				async request(req): Promise<MasterBridgeRpcResponse> {
					if (req.path === "/v1/master-state/meta") {
						return new Promise<MasterBridgeRpcResponse>((resolve) => {
							resolveMetaA = resolve;
						});
					}
					return {
						status: 200,
						body: {
							protocolVersion: SUPPORTED_STATE_PROTOCOL_VERSION,
							schemaVersion: SUPPORTED_STATE_SCHEMA_VERSION,
							bridgeId: "br_A",
							masterEpoch: 1,
							stateRev: 2,
							unchanged: false,
							data: { settings: {} },
							updatedAt: "2026-12-30T10:00:00Z",
						},
					};
				},
			},
			bridgeId: "default",
			deviceId: "dev-r27-meta-a",
			storage,
		});

		const clientB = new MasterBridgeSyncClient({
			transport: {
				targetKey: "http|http://127.0.0.1:49271",
				async request(): Promise<MasterBridgeRpcResponse> {
					return {
						status: 200,
						body: {
							protocolVersion: SUPPORTED_STATE_PROTOCOL_VERSION,
							schemaVersion: SUPPORTED_STATE_SCHEMA_VERSION,
							bridgeId: "br_B",
							masterEpoch: 2,
							stateRev: 1,
							unchanged: false,
							data: { settings: {} },
							updatedAt: "2026-12-30T10:05:00Z",
						},
					};
				},
			},
			bridgeId: "default",
			deviceId: "dev-r27-meta-b",
			storage,
		});

		await clientA.pullSnapshot(["settings"]);
		expect(clientA.getCanonicalBridgeId()).toBe("br_A");

		const metaPromise = clientA.checkCompatibility();
		await vi.waitFor(() => {
			expect(resolveMetaA).not.toBeNull();
		});

		// Separate client switches canonical alias to br_B
		await clientB.pullSnapshot(["settings"], { forceFull: true });
		expect(clientB.getCanonicalBridgeId()).toBe("br_B");

		// Delayed incompatible meta response from br_A arrives
		resolveMetaA!({
			status: 200,
			body: {
				protocolVersion: 999,
				schemaVersion: 999,
				bridgeId: "br_A",
				role: "master",
				masterEpoch: 1,
				stateRev: 2,
				domains: {},
				updatedAt: "2026-12-30T10:00:00Z",
			},
		});
		await expect(metaPromise).rejects.toMatchObject({
			name: "MasterSyncError",
			code: "stale_master_epoch",
			retryable: true,
		});

		// Must NOT revert shared/persisted alias to br_A or poison clientA's compatibility/status
		const cache = new MasterStateLocalCache(storage);
		expect(
			cache.readCanonicalBridgeId("target:http|http://127.0.0.1:49271"),
		).toBe("br_B");
		expect(clientB.getCanonicalBridgeId()).toBe("br_B");
		expect(clientA.getCanonicalBridgeId()).toBe("br_B");
		expect(clientA.getLastCompatibility()).toBeNull();
		expect(clientA.getStatus()).not.toBe("version_mismatch");
	});

	it("R27 r1 Blocker #1: external persisted alias change increments shared generation so in-flight checkCompatibility and pushDomainPatch reject delayed br_A responses", async () => {
		localStorage.clear();
		const targetKey = "http|http://127.0.0.1:49272";
		const targetAlias = `target:${targetKey}`;
		const externalCache = new MasterStateLocalCache();

		let resolveMetaA: ((res: MasterBridgeRpcResponse) => void) | null = null;
		let resolvePatchA: ((res: MasterBridgeRpcResponse) => void) | null = null;
		const client = new MasterBridgeSyncClient({
			transport: {
				targetKey,
				async request(req): Promise<MasterBridgeRpcResponse> {
					if (req.path === "/v1/master-state/meta") {
						return new Promise<MasterBridgeRpcResponse>((resolve) => {
							resolveMetaA = resolve;
						});
					}
					if (req.path === "/v1/master-state/patch") {
						return new Promise<MasterBridgeRpcResponse>((resolve) => {
							resolvePatchA = resolve;
						});
					}
					return {
						status: 200,
						body: {
							protocolVersion: SUPPORTED_STATE_PROTOCOL_VERSION,
							schemaVersion: SUPPORTED_STATE_SCHEMA_VERSION,
							bridgeId: "br_A",
							masterEpoch: 1,
							stateRev: 5,
							unchanged: false,
							data: { settings: { bridgeAdapter: "claude" } },
							updatedAt: "2026-12-30T10:00:00Z",
						},
					};
				},
			},
			bridgeId: "default",
			deviceId: "dev-r27-r1-b1",
		});

		// Prime client on br_A
		await client.pullSnapshot(["settings"]);
		expect(client.getCanonicalBridgeId()).toBe("br_A");
		expect(externalCache.readCanonicalBridgeId(targetAlias)).toBe("br_A");

		// Seed br_B cache so we can verify it remains completely untouched
		externalCache.write({
			bridgeId: "br_B",
			masterEpoch: 2,
			stateRev: 1,
			domains: { settings: { bridgeAdapter: "codex" } },
			updatedAt: "2026-12-30T10:05:00Z",
			cachedAt: "2026-12-30T10:05:00Z",
		});

		// Start BOTH checkCompatibility() and pushDomainPatch() against br_A
		const metaPromise = client.checkCompatibility();
		const patchPromise = client.pushDomainPatch("settings", {
			bridgeAdapter: "agy",
		});
		await vi.waitFor(() => {
			expect(resolveMetaA).not.toBeNull();
			expect(resolvePatchA).not.toBeNull();
		});

		// External tab / direct MasterStateLocalCache write switches persisted alias to br_B
		new MasterStateLocalCache().writeCanonicalBridgeId(targetAlias, "br_B");

		// Release delayed br_A compatibility and patch responses
		resolveMetaA!({
			status: 200,
			body: {
				protocolVersion: 999,
				schemaVersion: 999,
				bridgeId: "br_A",
				role: "master",
				masterEpoch: 1,
				stateRev: 5,
				domains: {},
				updatedAt: "2026-12-30T10:00:00Z",
			},
		});
		resolvePatchA!({
			status: 200,
			body: {
				ok: true,
				stateRev: 6,
				domainRev: 6,
				masterEpoch: 1,
				domain: "settings",
				updatedAt: "2026-12-30T10:06:00Z",
			},
		});

		await expect(metaPromise).rejects.toMatchObject({
			name: "MasterSyncError",
			code: "stale_master_epoch",
			retryable: true,
		});
		const patchRes = await patchPromise;

		// Both must detect the external generation advance and reject delayed br_A state
		expect(patchRes.ok).toBe(false);
		expect(patchRes.errorCode).toBe("canonical_bridge_changed");
		expect(patchRes.retryable).toBe(false);
		expect(externalCache.readCanonicalBridgeId(targetAlias)).toBe("br_B");
		expect(client.getCanonicalBridgeId()).toBe("br_B");
		expect(client.getLastCompatibility()).toBeNull();
		expect(client.getStatus()).not.toBe("version_mismatch");
		expect(externalCache.read("br_B")).toMatchObject({
			bridgeId: "br_B",
			masterEpoch: 2,
			stateRev: 1,
			domains: { settings: { bridgeAdapter: "codex" } },
		});
	});

	it("R28 B1: pushMasterBrainRouting and pushMasterPersonaSettings abort without retrying onto replacement Master br_B", async () => {
		localStorage.clear();
		sessionStorage.clear();
		const baseUrl = "http://127.0.0.1:45801";
		const targetKey = `http|${baseUrl}`;
		const targetAlias = `target:${targetKey}`;
		const bridgeCfg = {
			baseUrl,
			adapter: "claude" as const,
			persistToken: true,
			transportMode: "http" as const,
			embeddedSidecar: false,
		};
		saveLocalBridgeConfig(bridgeCfg);
		setLocalBridgeToken("tok_r28_b1", true, targetKey);

		const cache = new MasterStateLocalCache();
		let currentMaster = "br_A";
		let patchCallsToBrB = 0;
		let releasePatch: ((res: Response) => void) | null = null;

		const makeFetch = () =>
			vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
				const url = String(input);
				if (url.includes("/v1/master-state/snapshot")) {
					return new Response(
						JSON.stringify({
							protocolVersion: SUPPORTED_STATE_PROTOCOL_VERSION,
							schemaVersion: SUPPORTED_STATE_SCHEMA_VERSION,
							bridgeId: currentMaster,
							masterEpoch: currentMaster === "br_A" ? 1 : 2,
							stateRev: 5,
							unchanged: false,
							data: { settings: { bridgeAdapter: "agy" } },
							updatedAt: "2026-12-30T11:00:00Z",
						}),
						{ status: 200, headers: { "Content-Type": "application/json" } },
					);
				}
				if (url.includes("/v1/master-state/patch") && init?.method === "POST") {
					if (currentMaster === "br_B") {
						patchCallsToBrB += 1;
					}
					return await new Promise<Response>((resolve) => {
						releasePatch = resolve;
					});
				}
				return new Response(JSON.stringify({ ok: true }), { status: 200 });
			});

		// 1) pushMasterBrainRouting held on br_A while canonical identity switches to br_B
		const fetchBrain = makeFetch();
		const brainPromise = pushMasterBrainRouting(bridgeCfg, {
			fetchImpl: fetchBrain as unknown as typeof fetch,
			token: "tok_r28_b1",
			deviceId: "dev-r28-b1-brain",
		});
		await vi.waitFor(() => {
			expect(releasePatch).not.toBeNull();
		});
		currentMaster = "br_B";
		cache.writeCanonicalBridgeId(targetAlias, "br_B");
		releasePatch!(
			new Response(
				JSON.stringify({
					ok: true,
					bridgeId: "br_A",
					stateRev: 6,
					masterEpoch: 1,
					updatedAt: "2026-12-30T11:01:00Z",
				}),
				{ status: 200, headers: { "Content-Type": "application/json" } },
			),
		);
		expect(await brainPromise).toBe(false);
		expect(patchCallsToBrB).toBe(0);

		// 2) pushMasterPersonaSettings held on br_A while canonical identity switches to br_B
		currentMaster = "br_A";
		cache.writeCanonicalBridgeId(targetAlias, "br_A");
		releasePatch = null;
		const fetchPersona = makeFetch();
		const personaPromise = pushMasterPersonaSettings(
			{
				agentName: "Naia",
				userName: "Jun",
				honorific: "",
				persona: "helpful",
				personaDisabled: false,
			} as AppConfig,
			{
				bridgeConfig: bridgeCfg,
				fetchImpl: fetchPersona as unknown as typeof fetch,
				token: "tok_r28_b1",
				deviceId: "dev-r28-b1-persona",
			},
		);
		await vi.waitFor(() => {
			expect(releasePatch).not.toBeNull();
		});
		currentMaster = "br_B";
		cache.writeCanonicalBridgeId(targetAlias, "br_B");
		releasePatch!(
			new Response(
				JSON.stringify({
					error: "stale_master_epoch",
					currentRev: 1,
					currentMasterEpoch: 2,
				}),
				{ status: 409, headers: { "Content-Type": "application/json" } },
			),
		);
		expect(await personaPromise).toBe(false);
		expect(patchCallsToBrB).toBe(0);
	});

	it("R28 B2 & Neon B1: concrete client tracks localCanonicalGeneration and guards ALL async responses before error/success branches", async () => {
		localStorage.clear();
		let resolveMetaA: ((res: MasterBridgeRpcResponse) => void) | null = null;
		let resolvePatchA: ((res: MasterBridgeRpcResponse) => void) | null = null;
		let resolveSnapA: ((res: MasterBridgeRpcResponse) => void) | null = null;
		let snapCalls = 0;

		const client = new MasterBridgeSyncClient({
			transport: {
				async request(req: MasterBridgeRpcRequest): Promise<MasterBridgeRpcResponse> {
					if (req.path === "/v1/master-state/meta") {
						return await new Promise<MasterBridgeRpcResponse>((resolve) => {
							resolveMetaA = resolve;
						});
					}
					if (req.path === "/v1/master-state/patch") {
						return await new Promise<MasterBridgeRpcResponse>((resolve) => {
							resolvePatchA = resolve;
						});
					}
					snapCalls += 1;
					if (snapCalls === 1) {
						return await new Promise<MasterBridgeRpcResponse>((resolve) => {
							resolveSnapA = resolve;
						});
					}
					return {
						status: 200,
						body: {
							protocolVersion: SUPPORTED_STATE_PROTOCOL_VERSION,
							schemaVersion: SUPPORTED_STATE_SCHEMA_VERSION,
							bridgeId: "br_real_B",
							masterEpoch: 2,
							stateRev: 10,
							unchanged: false,
							data: { settings: { bridgeAdapter: "codex" } },
							updatedAt: "2026-12-30T11:10:00Z",
						},
					};
				},
			},
			bridgeId: "br_real_A",
			deviceId: "dev-r28-b2-concrete",
		});

		expect(client.getCanonicalBridgeId()).toBe("br_real_A");
		const gen0 = client.getCanonicalGeneration();

		const snapA = client.pullSnapshot(["settings"], { forceFull: true });
		const metaA = client.checkCompatibility();
		const patchA = client.pushDomainPatch("settings", { bridgeAdapter: "agy" });
		await vi.waitFor(() => {
			expect(resolveSnapA).not.toBeNull();
			expect(resolveMetaA).not.toBeNull();
			expect(resolvePatchA).not.toBeNull();
		});

		// Newer snapshot identifies br_real_B -> advances concrete localCanonicalGeneration
		const snapB = await client.pullSnapshot(["settings"], { forceFull: true });
		expect(snapB.status).toBe("synced");
		expect(client.getCanonicalBridgeId()).toBe("br_real_B");
		expect(client.getCanonicalGeneration()).toBeGreaterThan(gen0);

		// Release delayed br_real_A responses
		resolveSnapA!({
			status: 200,
			body: {
				protocolVersion: SUPPORTED_STATE_PROTOCOL_VERSION,
				schemaVersion: SUPPORTED_STATE_SCHEMA_VERSION,
				bridgeId: "br_real_A",
				masterEpoch: 1,
				stateRev: 99,
				unchanged: false,
				data: { settings: { bridgeAdapter: "claude" } },
				updatedAt: "2026-12-30T11:05:00Z",
			},
		});
		resolveMetaA!({
			status: 200,
			body: {
				protocolVersion: 999,
				schemaVersion: 999,
				bridgeId: "br_real_A",
				role: "master",
				masterEpoch: 1,
				stateRev: 1,
				domains: {},
				updatedAt: "2026-12-30T11:05:00Z",
			},
		});
		resolvePatchA!({
			status: 409,
			body: {
				error: "state_conflict",
				currentRev: 1,
				currentMasterEpoch: 1,
			},
		});

		const snapARes = await snapA;
		expect(snapARes.status).toBe("idle");
		await expect(metaA).rejects.toMatchObject({ code: "stale_master_epoch" });
		const patchARes = await patchA;
		expect(patchARes.ok).toBe(false);
		expect(patchARes.errorCode).toBe("canonical_bridge_changed");
		expect(client.getCanonicalBridgeId()).toBe("br_real_B");
		expect(client.getStatus()).toBe("synced");
		expect(client.getLastConflict()).toBeNull();
		expect(client.getLastCompatibility()).toBeNull();
	});

	it("R28 B2 & Neon B1: delayed br_A 409/503/403 and shouldCommitCache()===false 2xx never mutate status, lastConflict, or return ok:true", async () => {
		localStorage.clear();
		const targetKey = "http|http://127.0.0.1:45802";
		const targetAlias = `target:${targetKey}`;
		const cache = new MasterStateLocalCache();
		let allowCommit = true;
		const resolvers: Array<(res: MasterBridgeRpcResponse) => void> = [];

		const client = new MasterBridgeSyncClient({
			transport: {
				targetKey,
				async request(req: MasterBridgeRpcRequest): Promise<MasterBridgeRpcResponse> {
					if (req.path === "/v1/master-state/patch") {
						return await new Promise<MasterBridgeRpcResponse>((resolve) => {
							resolvers.push(resolve);
						});
					}
					return {
						status: 200,
						body: {
							protocolVersion: SUPPORTED_STATE_PROTOCOL_VERSION,
							schemaVersion: SUPPORTED_STATE_SCHEMA_VERSION,
							bridgeId: "br_A",
							masterEpoch: 1,
							stateRev: 1,
							unchanged: false,
							data: { settings: {} },
							updatedAt: "2026-12-30T11:20:00Z",
						},
					};
				},
			},
			bridgeId: "default",
			deviceId: "dev-r28-neon-b1",
			shouldCommitCache: () => allowCommit,
		});

		await client.pullSnapshot(["settings"]);
		expect(client.getStatus()).toBe("synced");

		const p409 = client.pushDomainPatch("settings", { a: 1 });
		const p503 = client.pushDomainPatch("settings", { a: 2 });
		const p403 = client.pushDomainPatch("settings", { a: 3 });
		await vi.waitFor(() => {
			expect(resolvers.length).toBe(3);
		});

		cache.writeCanonicalBridgeId(targetAlias, "br_B");
		resolvers[0]!({ status: 409, body: { error: "state_conflict", currentRev: 9 } });
		resolvers[1]!({ status: 503, body: { error: "master_lease_expired" } });
		resolvers[2]!({ status: 403, body: { error: "device_revoked" } });

		const [r409, r503, r403] = await Promise.all([p409, p503, p403]);
		expect(r409).toMatchObject({ ok: false, status: "idle", errorCode: "canonical_bridge_changed" });
		expect(r503).toMatchObject({ ok: false, status: "idle", errorCode: "canonical_bridge_changed" });
		expect(r403).toMatchObject({ ok: false, status: "idle", errorCode: "canonical_bridge_changed" });
		expect(client.getStatus()).toBe("synced");
		expect(client.getLastConflict()).toBeNull();

		// shouldCommitCache() === false on 2xx must NOT return ok:true or set status="synced"
		const p200 = client.pushDomainPatch("settings", { a: 4 });
		await vi.waitFor(() => {
			expect(resolvers.length).toBe(4);
		});
		allowCommit = false;
		resolvers[3]!({ status: 200, body: { ok: true, stateRev: 2, masterEpoch: 2 } });
		const r200 = await p200;
		expect(r200).toMatchObject({
			ok: false,
			status: "idle",
			errorCode: "canonical_bridge_changed",
			retryable: false,
		});
	});

	it("R28 Astra NB1: transient alias read error preserves in-memory identity and detects external alias change between construction and first read", async () => {
		const map = new Map<string, string>();
		let throwOnAliasRead = false;
		const storage = {
			getItem(key: string) {
				if (throwOnAliasRead && key.includes("alias:")) {
					throw new DOMException("SecurityError", "SecurityError");
				}
				return map.get(key) ?? null;
			},
			setItem(key: string, value: string) {
				map.set(key, value);
			},
			removeItem(key: string) {
				map.delete(key);
			},
		};
		const cache = new MasterStateLocalCache(storage);
		const targetKey = "http|http://127.0.0.1:45803";
		const targetAlias = `target:${targetKey}`;
		cache.writeCanonicalBridgeId(targetAlias, "br_A");

		// Construct client while storage has br_A
		const client = new MasterBridgeSyncClient({
			transport: {
				targetKey,
				async request(): Promise<MasterBridgeRpcResponse> {
					return { status: 200, body: {} };
				},
			},
			bridgeId: "default",
			deviceId: "dev-r28-nb1",
			storage,
		});

		// External tab switches alias to br_B between construction and first read
		cache.writeCanonicalBridgeId(targetAlias, "br_B");
		expect(client.getCanonicalBridgeId()).toBe("br_B");

		// Transient storage read error must preserve in-memory br_B (never reset to fallback)
		throwOnAliasRead = true;
		expect(client.getCanonicalBridgeId()).toBe("br_B");
		throwOnAliasRead = false;
		expect(client.getCanonicalBridgeId()).toBe("br_B");
	});

	it("R28 Fix2: pushDomainPatch classifies conflicts strictly on HTTP 409; non-409 (500/200) with conflict error strings throw http_error without touching lastConflict", async () => {
		const storage = createMemoryStorage();
		let nextResponse: MasterBridgeRpcResponse = {
			status: 500,
			body: { error: "state_conflict", message: "unexpected 500 conflict body" },
		};
		const { transport } = createMockTransport(() => nextResponse);
		const client = new MasterBridgeSyncClient({
			transport,
			bridgeId: "br_r28_fix2",
			deviceId: "dev-r28-fix2",
			storage,
		});

		const non409Cases: Array<{
			status: number;
			error: "state_conflict" | "stale_master_epoch";
		}> = [
			{ status: 500, error: "state_conflict" },
			{ status: 500, error: "stale_master_epoch" },
			{ status: 200, error: "state_conflict" },
			{ status: 200, error: "stale_master_epoch" },
		];

		for (const c of non409Cases) {
			nextResponse = {
				status: c.status,
				body: {
					error: c.error,
					currentRev: 99,
					currentMasterEpoch: 7,
				},
			};
			let caught: unknown;
			try {
				await client.pushDomainPatch("settings", { locale: "ko" });
			} catch (err) {
				caught = err;
			}
			expect(caught).toBeInstanceOf(MasterSyncError);
			expect((caught as MasterSyncError).code).toBe("http_error");
			expect((caught as MasterSyncError).status).toBe(c.status);
			expect(client.getLastConflict()).toBeNull();
			expect(client.getStatus()).toBe("idle");
		}
	});

	it("R28 Fix2: pushMasterBrainRouting and pushMasterPersonaSettings never merge-retry non-409 conflict error payloads, while real HTTP 409 on the same bridge still performs a single pull+merge-retry", async () => {
		localStorage.clear();
		const bridgeCfg = {
			baseUrl: "http://127.0.0.1:45809",
			adapter: "agy" as const,
			model: "gemini-2.5-pro",
			persistToken: true,
			transportMode: "http" as const,
			embeddedSidecar: false,
		};
		const targetKey = getLocalBridgeTargetKey(bridgeCfg);
		saveLocalBridgeConfig(bridgeCfg);
		setLocalBridgeToken("tok_r28_fix2", true, targetKey);

		const personaCfg = {
			agentName: "Naia",
			userName: "Jun",
			honorific: "",
			persona: "helpful",
			personaDisabled: false,
		} as AppConfig;

		// 1) Non-409 (HTTP 500) carrying state_conflict or stale_master_epoch must NOT retry
		for (const errorCode of ["state_conflict", "stale_master_epoch"] as const) {
			let brainPatchCalls = 0;
			const fetchBrain500 = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
				const url = String(input);
				if (url.includes("/v1/master-state/snapshot")) {
					return new Response(
						JSON.stringify({
							protocolVersion: SUPPORTED_STATE_PROTOCOL_VERSION,
							schemaVersion: SUPPORTED_STATE_SCHEMA_VERSION,
							bridgeId: "br_same",
							masterEpoch: 1,
							stateRev: 3,
							unchanged: false,
							data: { settings: { bridgeAdapter: "claude" } },
							updatedAt: "2026-12-30T12:00:00Z",
						}),
						{ status: 200, headers: { "Content-Type": "application/json" } },
					);
				}
				if (url.includes("/v1/master-state/patch") && init?.method === "POST") {
					brainPatchCalls += 1;
					return new Response(
						JSON.stringify({ error: errorCode, currentRev: 4, currentMasterEpoch: 2 }),
						{ status: 500, headers: { "Content-Type": "application/json" } },
					);
				}
				return new Response(JSON.stringify({ ok: true }), { status: 200 });
			});

			const brainOk = await pushMasterBrainRouting(bridgeCfg, {
				fetchImpl: fetchBrain500 as unknown as typeof fetch,
				token: "tok_r28_fix2",
				deviceId: "dev-r28-fix2-brain-500",
			});
			expect(brainOk).toBe(false);
			expect(brainPatchCalls).toBe(1);

			let personaPatchCalls = 0;
			const fetchPersona500 = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
				const url = String(input);
				if (url.includes("/v1/master-state/snapshot")) {
					return new Response(
						JSON.stringify({
							protocolVersion: SUPPORTED_STATE_PROTOCOL_VERSION,
							schemaVersion: SUPPORTED_STATE_SCHEMA_VERSION,
							bridgeId: "br_same",
							masterEpoch: 1,
							stateRev: 3,
							unchanged: false,
							data: { settings: { bridgeAdapter: "agy" } },
							updatedAt: "2026-12-30T12:00:00Z",
						}),
						{ status: 200, headers: { "Content-Type": "application/json" } },
					);
				}
				if (url.includes("/v1/master-state/patch") && init?.method === "POST") {
					personaPatchCalls += 1;
					return new Response(
						JSON.stringify({ error: errorCode, currentRev: 4, currentMasterEpoch: 2 }),
						{ status: 500, headers: { "Content-Type": "application/json" } },
					);
				}
				return new Response(JSON.stringify({ ok: true }), { status: 200 });
			});

			const personaOk = await pushMasterPersonaSettings(personaCfg, {
				bridgeConfig: bridgeCfg,
				fetchImpl: fetchPersona500 as unknown as typeof fetch,
				token: "tok_r28_fix2",
				deviceId: "dev-r28-fix2-persona-500",
			});
			expect(personaOk).toBe(false);
			expect(personaPatchCalls).toBe(1);
		}

		// 2) Real HTTP 409 on the same canonical bridge still performs a single pull+merge-retry
		let brain409PatchCalls = 0;
		let brainSnapCalls = 0;
		const fetchBrain409 = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
			const url = String(input);
			if (url.includes("/v1/master-state/snapshot")) {
				brainSnapCalls += 1;
				return new Response(
					JSON.stringify({
						protocolVersion: SUPPORTED_STATE_PROTOCOL_VERSION,
						schemaVersion: SUPPORTED_STATE_SCHEMA_VERSION,
						bridgeId: "br_same",
						masterEpoch: 1,
						stateRev: brainSnapCalls === 1 ? 3 : 4,
						unchanged: false,
						data: { settings: { bridgeAdapter: "claude", keepMe: true } },
						updatedAt: "2026-12-30T12:01:00Z",
					}),
					{ status: 200, headers: { "Content-Type": "application/json" } },
				);
			}
			if (url.includes("/v1/master-state/patch") && init?.method === "POST") {
				brain409PatchCalls += 1;
				if (brain409PatchCalls === 1) {
					return new Response(
						JSON.stringify({ error: "state_conflict", currentRev: 4, currentMasterEpoch: 1 }),
						{ status: 409, headers: { "Content-Type": "application/json" } },
					);
				}
				return new Response(
					JSON.stringify({
						ok: true,
						bridgeId: "br_same",
						stateRev: 5,
						masterEpoch: 1,
						updatedAt: "2026-12-30T12:02:00Z",
					}),
					{ status: 200, headers: { "Content-Type": "application/json" } },
				);
			}
			return new Response(JSON.stringify({ ok: true }), { status: 200 });
		});

		const brainRetryOk = await pushMasterBrainRouting(bridgeCfg, {
			fetchImpl: fetchBrain409 as unknown as typeof fetch,
			token: "tok_r28_fix2",
			deviceId: "dev-r28-fix2-brain-409",
		});
		expect(brainRetryOk).toBe(true);
		expect(brainSnapCalls).toBe(2);
		expect(brain409PatchCalls).toBe(2);

		let persona409PatchCalls = 0;
		let personaSnapCalls = 0;
		const fetchPersona409 = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
			const url = String(input);
			if (url.includes("/v1/master-state/snapshot")) {
				personaSnapCalls += 1;
				return new Response(
					JSON.stringify({
						protocolVersion: SUPPORTED_STATE_PROTOCOL_VERSION,
						schemaVersion: SUPPORTED_STATE_SCHEMA_VERSION,
						bridgeId: "br_same",
						masterEpoch: personaSnapCalls === 1 ? 1 : 2,
						stateRev: personaSnapCalls === 1 ? 5 : 6,
						unchanged: false,
						data: { settings: { bridgeAdapter: "agy" } },
						updatedAt: "2026-12-30T12:03:00Z",
					}),
					{ status: 200, headers: { "Content-Type": "application/json" } },
				);
			}
			if (url.includes("/v1/master-state/patch") && init?.method === "POST") {
				persona409PatchCalls += 1;
				if (persona409PatchCalls === 1) {
					return new Response(
						JSON.stringify({ error: "stale_master_epoch", currentRev: 6, currentMasterEpoch: 2 }),
						{ status: 409, headers: { "Content-Type": "application/json" } },
					);
				}
				return new Response(
					JSON.stringify({
						ok: true,
						bridgeId: "br_same",
						stateRev: 7,
						masterEpoch: 2,
						updatedAt: "2026-12-30T12:04:00Z",
					}),
					{ status: 200, headers: { "Content-Type": "application/json" } },
				);
			}
			return new Response(JSON.stringify({ ok: true }), { status: 200 });
		});

		const personaRetryOk = await pushMasterPersonaSettings(personaCfg, {
			bridgeConfig: bridgeCfg,
			fetchImpl: fetchPersona409 as unknown as typeof fetch,
			token: "tok_r28_fix2",
			deviceId: "dev-r28-fix2-persona-409",
		});
		expect(personaRetryOk).toBe(true);
		expect(personaSnapCalls).toBe(2);
		expect(persona409PatchCalls).toBe(2);
	});
});
