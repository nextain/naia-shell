// @vitest-environment node
import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
	AccountMasterLeaseManager,
	AccountMasterRegistry,
	type BridgeServerHandle,
	createBridgeServer,
	createRelayBridgeClient,
	createRelayServer,
	type RelayBridgeClientHandle,
} from "../../../../../naia-bridge/dist/index.js";
import { routeImageTurn } from "../../llm/vision-router";
import {
	type BridgeHealthSnapshot,
	type BundleManifestV1,
	resolveEmbeddedBootPlan,
} from "../../mobile/offline-bundle-guard";
import { WssRelayTransport } from "../../wss-relay-transport";
import {
	AccountMasterDiscoveryClient,
	AccountMasterDiscoveryError,
	resolveZeroConfigBridgeTarget,
} from "../account-master-discovery";
import { MasterAttachmentsClient } from "../master-attachments-client";
import {
	type KeyValueStorage,
	MasterBridgeSyncClient,
	type MasterBridgeRpcTransport,
} from "../master-bridge-sync";

const PUBLIC_RELAY_URL = "wss://relay.naia.land";
const ACCOUNT_ID = "acct-live-unified-1225";
const ACCOUNT_TOKEN = "live-unified-account-token-1225";

// Valid PNG signature + payload bytes for M1 magic-byte sniffing
const VALID_PNG_BYTES = Buffer.concat([
	Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
	Buffer.from("naia-live-cross-package-e2e-png-payload-1225"),
]);

function sha256Hex(buf: Uint8Array): string {
	return createHash("sha256").update(buf).digest("hex");
}

function createMemoryStorage(): KeyValueStorage {
	const map = new Map<string, string>();
	return {
		getItem: (key) => map.get(key) ?? null,
		setItem: (key, value) => {
			map.set(key, value);
		},
		removeItem: (key) => {
			map.delete(key);
		},
	};
}

function makeMobileManifest(): BundleManifestV1 {
	return {
		manifestVersion: 1,
		shellVersion: "0.2.6",
		releaseTag: "web-v0.2.6",
		gitSha: "9e958736",
		builtAt: "2026-12-25T12:00:00.000Z",
		target: "mobile",
		bridgeProtocolVersion: 1,
		minBridgeVersion: "2.0.0",
		stateSchemaVersion: 1,
		offlineCapable: true,
		indexSha256: "a".repeat(64),
		assetCount: 4,
	};
}

async function waitUntil(
	predicate: () => boolean,
	timeoutMs = 5_000,
): Promise<void> {
	const deadline = Date.now() + timeoutMs;
	while (Date.now() < deadline && !predicate()) {
		await new Promise((resolve) => setTimeout(resolve, 15));
	}
	expect(predicate()).toBe(true);
}

/**
 * Wraps a connected `WssRelayTransport` into `MasterBridgeRpcTransport` while
 * recording the raw HTTP status and headers of each relayed response.
 */
function createRelayRpcTransport(transport: WssRelayTransport): {
	rpcTransport: MasterBridgeRpcTransport;
	observedStatuses: Array<{ method: string; path: string; status: number }>;
} {
	const observedStatuses: Array<{
		method: string;
		path: string;
		status: number;
	}> = [];
	const decoder = new TextDecoder();

	const rpcTransport: MasterBridgeRpcTransport = {
		async request(req) {
			const res = await transport.request(
				{
					method: req.method,
					path: req.path,
					headers: req.headers,
					body: req.body as
						| Uint8Array
						| string
						| Record<string, unknown>
						| undefined,
				},
				{ signal: req.signal },
			);
			observedStatuses.push({
				method: req.method,
				path: req.path,
				status: res.status,
			});
			let body: unknown = res.bodyJson;
			if (body === undefined && res.bodyBytes.byteLength > 0) {
				try {
					body = JSON.parse(decoder.decode(res.bodyBytes));
				} catch {
					body = res.bodyBytes;
				}
			}
			return {
				status: res.status,
				body,
			};
		},
	};

	return { rpcTransport, observedStatuses };
}

/**
 * Rewrites the validated remote `wss://relay.naia.land` origin to the in-process
 * loopback `RelayServer` WebSocket URL so real mobile `wss://` validation AND
 * real live WebSocket traffic both execute end-to-end in-process.
 */
function createLoopbackWssFactory(
	publicRelayOrigin: string,
	localRelayUrl: string,
): (url: string) => WebSocket {
	const publicOrigin = new URL(publicRelayOrigin).origin;
	const localOrigin = new URL(localRelayUrl).origin;
	return (url: string) => {
		const parsed = new URL(url);
		if (parsed.origin === publicOrigin) {
			const rewritten = `${localOrigin}${parsed.pathname}${parsed.search}`;
			return new WebSocket(rewritten);
		}
		return new WebSocket(url);
	};
}

describe("Wave 4 I1: Live cross-package naia-bridge v2 <-> naia-shell full E2E", () => {
	const cleanups: Array<() => Promise<unknown>> = [];

	afterEach(async () => {
		while (cleanups.length > 0) {
			const fn = cleanups.pop();
			if (fn) {
				await fn().catch(() => {});
			}
		}
	});

	it("verifies zero-config discovery, mobile WSS relay sync, Korean PNG attachment roundtrip, vision routing, and live 1-click PC promotion with fencing", async () => {
		const unhandled: unknown[] = [];
		const onUnhandled = (err: unknown) => {
			unhandled.push(err);
		};
		process.on("unhandledRejection", onUnhandled);
		cleanups.push(async () => {
			process.off("unhandledRejection", onUnhandled);
		});

		const tmpRoot = await fs.mkdtemp(
			path.join(os.tmpdir(), "naia-live-bridge-shell-e2e-"),
		);
		cleanups.push(() => fs.rm(tmpRoot, { recursive: true, force: true }));

		// ---------------------------------------------------------------------
		// 1. Start real RelayServer + two real BridgeServer/RelayBridgeClient PCs
		// ---------------------------------------------------------------------
		const leaseManager = new AccountMasterLeaseManager({
			leaseTtlMs: 30_000,
		});
		const accountRegistry = new AccountMasterRegistry();
		const relay = await createRelayServer({
			host: "127.0.0.1",
			port: 0,
			publicRelayUrl: PUBLIC_RELAY_URL,
			masterLeaseManager: leaseManager,
			accountRegistry,
			rateLimitMaxPerIpBridge: 20,
			verifyAccountRequest: (req) =>
				req.headers.authorization === `Bearer ${ACCOUNT_TOKEN}`
					? { accountId: ACCOUNT_ID }
					: null,
		});
		cleanups.push(() => relay.close());

		const startPcBridge = async (
			label: string,
			deviceName: string,
			platform: "linux" | "macos" | "windows",
		): Promise<{
			bridge: BridgeServerHandle;
			relayClient: RelayBridgeClientHandle;
			pairingCode: string;
		}> => {
			const pcDir = path.join(tmpRoot, label);
			let relayClientRef: RelayBridgeClientHandle | null = null;
			const bridge = await createBridgeServer({
				host: "127.0.0.1",
				port: 0,
				stateDir: path.join(pcDir, "state"),
				workspaceDir: path.join(pcDir, "workspace"),
				opfsAccountScoped: true,
				controlApiOptions: {
					configPath: path.join(pcDir, "config.json"),
					getRelayClient: () => relayClientRef,
				},
			});
			cleanups.push(() => bridge.close());

			const pairingCode = bridge.pairingCode;
			const relayClient = createRelayBridgeClient({
				relayUrl: relay.url,
				pairingStore: bridge.pairingStore,
				executionManager: bridge.executionManager,
				pairingCode,
				accountId: ACCOUNT_ID,
				role: "auto",
				deviceName,
				platform,
				localBaseUrl: `http://127.0.0.1:${bridge.port}`,
				heartbeatIntervalMs: 1_000,
			});
			relayClientRef = relayClient;
			cleanups.push(() => relayClient.close());
			await relayClient.ready;

			return { bridge, relayClient, pairingCode };
		};

		const pc1 = await startPcBridge("pc1", "Workstation PC-1", "linux");
		const pc2 = await startPcBridge("pc2", "Studio Laptop PC-2", "macos");

		expect(pc1.relayClient.getMasterLeaseStatus()).toMatchObject({
			state: "active_master",
			role: "master",
			masterEpoch: 1,
		});
		expect(pc2.relayClient.getMasterLeaseStatus()).toMatchObject({
			state: "standby",
			role: "standby",
			masterEpoch: 1,
		});

		// ---------------------------------------------------------------------
		// 2. Mobile zero-config discovery & sync over real WSS relay
		// ---------------------------------------------------------------------
		const relayHttpBase = `http://127.0.0.1:${relay.port}`;
		const discoveryClient = new AccountMasterDiscoveryClient({
			defaultBaseUrl: relayHttpBase,
		});

		// Unauthorized discovery fails closed with 401 and never leaks token text
		const badToken = "bad-secret-account-token-xyz-999";
		await expect(
			discoveryClient.fetchAccountMaster({ accountToken: badToken }),
		).rejects.toSatisfy((err: unknown) => {
			expect(err).toBeInstanceOf(AccountMasterDiscoveryError);
			const discoveryErr = err as AccountMasterDiscoveryError;
			expect(discoveryErr.code).toBe("unauthorized");
			expect(discoveryErr.status).toBe(401);
			expect(discoveryErr.message).not.toContain(badToken);
			return true;
		});

		const initialSnapshot = await discoveryClient.fetchAccountMaster({
			accountToken: ACCOUNT_TOKEN,
		});
		expect(initialSnapshot.accountId).toBe(ACCOUNT_ID);
		expect(initialSnapshot.masterBridgeId).toBe(pc1.relayClient.bridgeId);
		expect(initialSnapshot.masterEpoch).toBe(1);
		expect(initialSnapshot.relayUrl).toBe(PUBLIC_RELAY_URL);
		expect(initialSnapshot.bridges).toHaveLength(2);

		const targetPc1 = resolveZeroConfigBridgeTarget({
			snapshot: initialSnapshot,
			isMobileNative: true,
		});
		expect(targetPc1).toEqual({
			mode: "relay",
			relayUrl: PUBLIC_RELAY_URL,
			bridgeId: pc1.relayClient.bridgeId,
			masterEpoch: 1,
			reason: "mobile_auto_relay",
		});
		if (targetPc1.mode !== "relay") {
			throw new Error("Expected mobile zero-config target to resolve to relay");
		}

		const wsFactory = createLoopbackWssFactory(PUBLIC_RELAY_URL, relay.url);
		const mobileTransportPc1 = new WssRelayTransport({
			relayUrl: targetPc1.relayUrl,
			bridgeId: targetPc1.bridgeId,
			autoReconnect: false,
			heartbeatIntervalMs: 10_000,
			heartbeatTimeoutMs: 3_000,
			webSocketFactory: wsFactory,
		});
		cleanups.push(() => mobileTransportPc1.close());

		await mobileTransportPc1.connect();
		const pairPc1 = await mobileTransportPc1.pair(pc1.pairingCode);
		expect(pairPc1.ok).toBe(true);
		if (!pairPc1.ok) {
			throw new Error(`Expected pairing with pc1 to succeed: ${pairPc1.errorCode}`);
		}

		// Verify real /v1/health compatibility via resolveEmbeddedBootPlan
		const healthRes = await mobileTransportPc1.request({
			method: "GET",
			path: "/v1/health",
		});
		expect(healthRes.status).toBe(200);
		const healthBody = healthRes.bodyJson as BridgeHealthSnapshot & {
			ok?: boolean;
		};
		expect(healthBody.ok).toBe(true);
		expect(healthBody.version).toBe("2.0.0");
		expect(healthBody.stateProtocolVersion).toBe(1);
		expect(healthBody.stateSchemaVersion).toBe(1);

		const bootPlan = resolveEmbeddedBootPlan({
			manifest: makeMobileManifest(),
			online: true,
			bridgeHealth: healthBody,
		});
		expect(bootPlan.source).toBe("embedded_bundle");
		expect(bootPlan.networkRequiredForBoot).toBe(false);
		expect(bootPlan.compatibility).toEqual({
			status: "compatible",
			canBootOffline: true,
			canSyncMaster: true,
		});

		// MasterBridgeSyncClient over real WSS relay: checkCompatibility, push settings (secret stripped), pull snapshot
		const { rpcTransport: pc1Rpc, observedStatuses: pc1Statuses } =
			createRelayRpcTransport(mobileTransportPc1);
		const mobileSyncPc1 = new MasterBridgeSyncClient({
			transport: pc1Rpc,
			bridgeId: targetPc1.bridgeId,
			deviceId: "mobile-pixel-9",
			storage: createMemoryStorage(),
		});

		const compat = await mobileSyncPc1.checkCompatibility();
		expect(compat.compatible).toBe(true);
		expect(compat.meta.bridgeId).toBe(pc1.relayClient.bridgeId);
		expect(compat.meta.masterEpoch).toBe(1);

		const injectedSecret = ["sk", "proj", "never-sync-this-secret-1234567890"].join("-");
		const patchRes = await mobileSyncPc1.pushDomainPatch(
			"settings",
			{
				locale: "ko",
				provider: "ollama",
				model: "llama3.2",
				visionProvider: "openai",
				visionModel: "gpt-4o",
				apiKey: injectedSecret,
				nested: {
					refreshToken: "refresh-secret-token-999",
					theme: "dark",
				},
			},
			{ masterEpoch: 1 },
		);
		expect(patchRes).toMatchObject({
			ok: true,
			status: "synced",
			domain: "settings",
			stateRev: 1,
			masterEpoch: 1,
		});

		const pulledPc1 = await mobileSyncPc1.pullSnapshot(["settings"], {
			forceFull: true,
		});
		expect(pulledPc1.status).toBe("synced");
		expect(pulledPc1.masterEpoch).toBe(1);
		expect(pulledPc1.stateRev).toBe(1);
		const syncedSettings = pulledPc1.domains.settings as Record<string, unknown>;
		expect(syncedSettings).toEqual({
			locale: "ko",
			provider: "ollama",
			model: "llama3.2",
			visionProvider: "openai",
			visionModel: "gpt-4o",
			nested: { theme: "dark" },
		});
		expect(JSON.stringify(syncedSettings)).not.toContain(injectedSecret);
		expect(JSON.stringify(syncedSettings)).not.toContain("apiKey");
		expect(JSON.stringify(syncedSettings)).not.toContain("refreshToken");

		// ---------------------------------------------------------------------
		// 3. Real multimodal attachment roundtrip over WSS relay + routeImageTurn
		// ---------------------------------------------------------------------
		const attachmentsClient = new MasterAttachmentsClient({
			transport: pc1Rpc,
			transportMode: "relay",
		});

		const koreanFilename = "테스트-이미지.png";
		const expectedSha256 = sha256Hex(VALID_PNG_BYTES);
		const uploaded = await attachmentsClient.uploadAttachment({
			name: koreanFilename,
			bytes: new Uint8Array(VALID_PNG_BYTES),
			mime: "image/png",
			masterEpoch: 1,
		});

		const uploadObservation = pc1Statuses.find(
			(s) => s.method === "POST" && s.path === "/v1/attachments",
		);
		expect(uploadObservation?.status).toBe(201);
		expect(uploaded.name).toBe(koreanFilename);
		expect(uploaded.kind).toBe("image");
		expect(uploaded.mime).toBe("image/png");
		expect(uploaded.size).toBe(VALID_PNG_BYTES.byteLength);
		expect(uploaded.sha256).toBe(expectedSha256);
		expect(uploaded.url).toBe(`/v1/attachments/${uploaded.id}`);

		const listed = await attachmentsClient.listAttachments();
		expect(listed).toHaveLength(1);
		expect(listed[0]).toMatchObject({
			id: uploaded.id,
			name: koreanFilename,
			kind: "image",
			sha256: expectedSha256,
		});

		const downloadedRes = await mobileTransportPc1.request({
			method: "GET",
			path: uploaded.url,
		});
		expect(downloadedRes.status).toBe(200);
		expect(downloadedRes.headers["content-type"]).toContain("image/png");
		expect(Buffer.from(downloadedRes.bodyBytes).equals(VALID_PNG_BYTES)).toBe(
			true,
		);

		// Route the uploaded image through routeImageTurn using the synced settings
		const routedDelegated = await routeImageTurn({
			config: {
				provider: String(syncedSettings.provider),
				model: String(syncedSettings.model),
				visionProvider: String(syncedSettings.visionProvider),
				visionModel: String(syncedSettings.visionModel),
			},
			userText: "이 스크린샷의 핵심 내용을 요약해줘",
			locale: "ko",
			images: [
				{
					id: uploaded.id,
					name: uploaded.name,
					mimeType: uploaded.mime,
					url: uploaded.url,
					dataBase64: Buffer.from(downloadedRes.bodyBytes).toString("base64"),
				},
			],
			invokeVisionModel: async (req) => {
				expect(req.provider).toBe("openai");
				expect(req.model).toBe("gpt-4o");
				expect(req.images).toHaveLength(1);
				expect(req.images[0]?.name).toBe(koreanFilename);
				return "화면에 통합 테스트 성공 배지와 버전 2.0.0이 표시되어 있습니다.";
			},
		});
		expect(routedDelegated.strategy).toBe("delegated_vision");
		expect(routedDelegated.visionCalls).toBe(1);
		if (routedDelegated.strategy === "delegated_vision") {
			expect(routedDelegated.enrichedUserPrompt).toContain(koreanFilename);
			expect(routedDelegated.enrichedUserPrompt).toContain(
				"통합 테스트 성공 배지",
			);
			expect(routedDelegated.enrichedUserPrompt).toContain(
				"이 스크린샷의 핵심 내용을 요약해줘",
			);
		}

		// Also verify omni main model takes direct_main with zero extra vision call
		const routedDirect = await routeImageTurn({
			config: {
				provider: "openai",
				model: "gpt-4o",
				visionProvider: "",
				visionModel: "",
			},
			userText: "Describe this image",
			locale: "en",
			images: [
				{
					id: uploaded.id,
					name: uploaded.name,
					mimeType: uploaded.mime,
					url: uploaded.url,
				},
			],
		});
		expect(routedDirect.strategy).toBe("direct_main");
		expect(routedDirect.visionCalls).toBe(0);

		// ---------------------------------------------------------------------
		// 4. 1-click "이 PC를 마스터로 지정" live promotion & fencing
		// ---------------------------------------------------------------------
		const promoted = await discoveryClient.promotePcAsMaster({
			accountToken: ACCOUNT_TOKEN,
			bridgeId: pc2.relayClient.bridgeId,
		});
		expect(promoted.ok).toBe(true);
		expect(promoted.masterBridgeId).toBe(pc2.relayClient.bridgeId);
		expect(promoted.masterEpoch).toBe(2);

		await waitUntil(
			() => pc1.relayClient.getMasterLeaseStatus()?.state === "lease_expired_fenced",
		);
		await waitUntil(
			() =>
				pc2.relayClient.getMasterLeaseStatus()?.state === "active_master" &&
				pc2.relayClient.getMasterLeaseStatus()?.masterEpoch === 2,
		);

		expect(pc1.relayClient.getMasterLeaseStatus()).toMatchObject({
			state: "lease_expired_fenced",
			masterEpoch: 2,
			fenceReason: "promoted_other_master",
		});
		expect(pc2.relayClient.getMasterLeaseStatus()).toMatchObject({
			state: "active_master",
			role: "master",
			masterEpoch: 2,
		});

		// Stale write directly against fenced pc1 must fail with 503 (or 409)
		const stalePatchHttp = await fetch(
			`http://127.0.0.1:${pc1.bridge.port}/v1/master-state/patch`,
			{
				method: "POST",
				headers: {
					Authorization: `Bearer ${pairPc1.token}`,
					"Content-Type": "application/json",
				},
				body: JSON.stringify({
					baseRev: 1,
					masterEpoch: 1,
					deviceId: "mobile-pixel-9",
					domain: "settings",
					payload: { locale: "en" },
				}),
			},
		);
		expect([503, 409]).toContain(stalePatchHttp.status);
		const stalePatchBody = (await stalePatchHttp.json()) as { error?: string };
		expect(["master_lease_expired", "stale_master_epoch"]).toContain(
			stalePatchBody.error,
		);

		// Mobile re-discovers new Master pc2 (masterEpoch = 2) with zero config
		const rediscoveredSnapshot = await discoveryClient.fetchAccountMaster({
			accountToken: ACCOUNT_TOKEN,
		});
		expect(rediscoveredSnapshot.masterBridgeId).toBe(pc2.relayClient.bridgeId);
		expect(rediscoveredSnapshot.masterEpoch).toBe(2);

		const targetPc2 = resolveZeroConfigBridgeTarget({
			snapshot: rediscoveredSnapshot,
			isMobileNative: true,
		});
		expect(targetPc2).toEqual({
			mode: "relay",
			relayUrl: PUBLIC_RELAY_URL,
			bridgeId: pc2.relayClient.bridgeId,
			masterEpoch: 2,
			reason: "mobile_auto_relay",
		});
		if (targetPc2.mode !== "relay") {
			throw new Error("Expected mobile re-discovery target to resolve to relay");
		}

		// Connect mobile over real WSS relay to new Master pc2 and write/read cleanly
		const mobileTransportPc2 = new WssRelayTransport({
			relayUrl: targetPc2.relayUrl,
			bridgeId: targetPc2.bridgeId,
			autoReconnect: false,
			heartbeatIntervalMs: 10_000,
			heartbeatTimeoutMs: 3_000,
			webSocketFactory: wsFactory,
		});
		cleanups.push(() => mobileTransportPc2.close());

		await mobileTransportPc2.connect();
		const pairPc2 = await mobileTransportPc2.pair(pc2.pairingCode);
		expect(pairPc2.ok).toBe(true);
		if (!pairPc2.ok) {
			throw new Error(`Expected pairing with pc2 to succeed: ${pairPc2.errorCode}`);
		}

		const { rpcTransport: pc2Rpc } = createRelayRpcTransport(mobileTransportPc2);
		const mobileSyncPc2 = new MasterBridgeSyncClient({
			transport: pc2Rpc,
			bridgeId: targetPc2.bridgeId,
			deviceId: "mobile-pixel-9",
			storage: createMemoryStorage(),
		});

		const compatPc2 = await mobileSyncPc2.checkCompatibility();
		expect(compatPc2.compatible).toBe(true);
		expect(compatPc2.meta.bridgeId).toBe(pc2.relayClient.bridgeId);
		expect(compatPc2.meta.masterEpoch).toBe(2);

		// Stale epoch=1 write to pc2 must be rejected with 409 stale_master_epoch
		const staleEpochWrite = await mobileSyncPc2.pushDomainPatch(
			"settings",
			{ locale: "ja" },
			{ baseRev: 0, masterEpoch: 1 },
		);
		expect(staleEpochWrite.ok).toBe(false);
		expect(staleEpochWrite.errorCode).toBe("stale_master_epoch");

		// Valid epoch=2 write & read against new Master pc2 succeeds cleanly
		const pc2Patch = await mobileSyncPc2.pushDomainPatch(
			"settings",
			{
				locale: "ko",
				provider: "openai",
				model: "gpt-4o",
				promotedTo: "pc2",
			},
			{ baseRev: 0, masterEpoch: 2 },
		);
		expect(pc2Patch).toMatchObject({
			ok: true,
			status: "synced",
			domain: "settings",
			stateRev: 1,
			masterEpoch: 2,
		});

		const pc2Snapshot = await mobileSyncPc2.pullSnapshot(["settings"], {
			forceFull: true,
		});
		expect(pc2Snapshot.status).toBe("synced");
		expect(pc2Snapshot.bridgeId).toBe(pc2.relayClient.bridgeId);
		expect(pc2Snapshot.masterEpoch).toBe(2);
		expect(pc2Snapshot.stateRev).toBe(1);
		expect(pc2Snapshot.domains.settings).toEqual({
			locale: "ko",
			provider: "openai",
			model: "gpt-4o",
			promotedTo: "pc2",
		});

		expect(unhandled).toEqual([]);
	});
});
