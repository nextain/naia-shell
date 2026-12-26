// @vitest-environment node
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
	AccountMasterLeaseManager,
	AccountMasterRegistry,
	type BridgeServerHandle,
	collectDirectUpgradeCandidates,
	createBridgeServer,
	createRelayBridgeClient,
	createRelayServer,
	hashPairingCode,
	loadOrCreateBridgeIdentity,
	type RelayBridgeClientHandle,
	signBridgeChallenge,
} from "../../../../naia-bridge/dist/index.js";
import {
	bindDirectUpgradeSignaling,
	DirectUpgradeTransport,
	type P2pCandidatesMessage,
	type P2pSignalMessage,
	type RtcDataChannelLike,
	type RtcPeerConnectionLike,
	validateDirectCandidateUrl,
} from "../direct-upgrade-transport";
import type { MasterBridgeRpcTransport } from "../web-runtime/master-bridge-sync";
import { WssRelayTransport } from "../wss-relay-transport";

const PUBLIC_RELAY_URL = "wss://relay.naia.land";
const ACCOUNT_ID = "acct-wave5-direct-e2e-1225";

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

function createLoopbackWssFactory(
	publicRelayOrigin: string,
	localRelayUrl: string,
): (url: string) => WebSocket {
	const publicOrigin = new URL(publicRelayOrigin).origin;
	const localOrigin = new URL(localRelayUrl).origin;
	return (url: string) => {
		const parsed = new URL(url);
		if (parsed.origin === publicOrigin) {
			return new WebSocket(`${localOrigin}${parsed.pathname}${parsed.search}`);
		}
		return new WebSocket(url);
	};
}

function wrapRelayRpcTransport(transport: WssRelayTransport): {
	rpcTransport: MasterBridgeRpcTransport;
	calls: Array<{ method: string; path: string; status: number }>;
} {
	const calls: Array<{ method: string; path: string; status: number }> = [];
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
			calls.push({ method: req.method, path: req.path, status: res.status });
			let body: unknown = res.bodyJson;
			if (body === undefined && res.bodyBytes.byteLength > 0) {
				try {
					body = JSON.parse(decoder.decode(res.bodyBytes));
				} catch {
					body = res.bodyBytes;
				}
			}
			return { status: res.status, body };
		},
	};

	return { rpcTransport, calls };
}

describe("Wave 5 Live Cross-Package D1 <-> D2 Direct-Upgrade & Signaling E2E", () => {
	const cleanups: Array<() => Promise<unknown>> = [];

	afterEach(async () => {
		while (cleanups.length > 0) {
			const fn = cleanups.pop();
			if (fn) {
				await fn().catch(() => {});
			}
		}
	});

	it("1. verifies real Ed25519 POST /v1/direct/challenge against live BridgeServer, upgrades to lan_direct, and routes /v1/master-state/meta directly bypassing RelayServer", async () => {
		const unhandled: unknown[] = [];
		const onUnhandled = (err: unknown) => unhandled.push(err);
		process.on("unhandledRejection", onUnhandled);
		cleanups.push(async () => {
			process.off("unhandledRejection", onUnhandled);
		});

		const tmpRoot = await fs.mkdtemp(
			path.join(os.tmpdir(), "naia-live-direct-e2e-1-"),
		);
		cleanups.push(() => fs.rm(tmpRoot, { recursive: true, force: true }));

		const stateDir = path.join(tmpRoot, "state");
		const identity = await loadOrCreateBridgeIdentity(stateDir);

		// Verify D1 collectDirectUpgradeCandidates output is directly accepted by D2 validator
		const collected = collectDirectUpgradeCandidates({
			port: 3940,
			interfaces: {
				eth0: [{ address: "192.168.1.42", family: "IPv4", internal: false }],
				tailscale0: [
					{ address: "100.88.12.34", family: "IPv4", internal: false },
				],
				lo: [{ address: "127.0.0.1", family: "IPv4", internal: true }],
			},
		});
		expect(collected).toHaveLength(2);
		for (const candidate of collected) {
			expect(
				validateDirectCandidateUrl(candidate, {
					allowLocalLoopbackSidecar: false,
					requireRemoteRelay: true,
				}).ok,
			).toBe(true);
		}

		// Start real RelayServer + BridgeServer + RelayBridgeClient sharing the persisted Ed25519 identity
		const relay = await createRelayServer({
			host: "127.0.0.1",
			port: 0,
			publicRelayUrl: PUBLIC_RELAY_URL,
			masterLeaseManager: new AccountMasterLeaseManager({ leaseTtlMs: 30_000 }),
			accountRegistry: new AccountMasterRegistry(),
		});
		cleanups.push(() => relay.close());

		let relayClientRef: RelayBridgeClientHandle | null = null;
		const bridge: BridgeServerHandle = await createBridgeServer({
			host: "127.0.0.1",
			port: 0,
			stateDir,
			workspaceDir: path.join(tmpRoot, "workspace"),
			identity,
			opfsAccountScoped: true,
			controlApiOptions: {
				configPath: path.join(tmpRoot, "config.json"),
				getRelayClient: () => relayClientRef,
			},
		});
		cleanups.push(() => bridge.close());

		const relayClient = createRelayBridgeClient({
			relayUrl: relay.url,
			identity,
			pairingStore: bridge.pairingStore,
			executionManager: bridge.executionManager,
			pairingCode: bridge.pairingCode,
			accountId: ACCOUNT_ID,
			role: "auto",
			deviceName: "Wave5 Master PC",
			platform: "linux",
			localBaseUrl: `http://127.0.0.1:${bridge.port}`,
			heartbeatIntervalMs: 1_000,
		});
		relayClientRef = relayClient;
		cleanups.push(() => relayClient.close());
		await relayClient.ready;
		expect(relayClient.bridgeId).toBe(identity.bridgeId);

		// Connect real WssRelayTransport and pair to get a real Bearer token
		const wssTransport = new WssRelayTransport({
			relayUrl: PUBLIC_RELAY_URL,
			bridgeId: identity.bridgeId,
			autoReconnect: false,
			heartbeatIntervalMs: 10_000,
			heartbeatTimeoutMs: 3_000,
			webSocketFactory: createLoopbackWssFactory(PUBLIC_RELAY_URL, relay.url),
		});
		cleanups.push(() => wssTransport.close());
		await wssTransport.connect();
		const paired = await wssTransport.pair(bridge.pairingCode);
		expect(paired.ok).toBe(true);
		if (!paired.ok || !paired.token) {
			throw new Error("Expected pairing to succeed with token");
		}

		const { rpcTransport, calls: relayCalls } =
			wrapRelayRpcTransport(wssTransport);
		expect(relay.getMetrics().dataRelayBytes).toBe(0);

		const liveDirectUrl = `http://127.0.0.1:${bridge.port}`;

		// Test with real fetch + real WebCrypto Ed25519 verification (unpinned publicKey derives bridgeId cryptographically)
		const directTransport = new DirectUpgradeTransport({
			bridgeId: identity.bridgeId,
			masterEpoch: 1,
			relayTransport: rpcTransport,
			bearerToken: paired.token,
			candidates: [{ kind: "lan", url: liveDirectUrl, priority: 100 }],
			mobilePolicy: {
				allowLocalLoopbackSidecar: true,
				requireRemoteRelay: false,
			},
		});
		cleanups.push(async () => directTransport.close());

		const upgraded = await directTransport.attemptDirectUpgrade();
		expect(upgraded.activePath).toBe("lan_direct");
		expect(upgraded.directUpgraded).toBe(true);
		expect(upgraded.upgradedAt).toBeGreaterThan(0);
		expect(upgraded.fallbackReason).toBeUndefined();
		expect(directTransport.getActiveDirectUrl()).toBe(liveDirectUrl);

		// Route live /v1/master-state/meta directly over lan_direct without touching RelayServer
		const metaRes = await directTransport.request({
			method: "GET",
			path: "/v1/master-state/meta",
		});
		expect(metaRes.status).toBe(200);
		expect(metaRes.body).toMatchObject({
			protocolVersion: 1,
			schemaVersion: 1,
			bridgeId: identity.bridgeId,
			masterEpoch: 1,
		});

		const telemetry = directTransport.getTelemetry();
		expect(telemetry.directRequests).toBe(1);
		expect(telemetry.relayFallbackRequests).toBe(0);
		expect(telemetry.relayBytesSaved).toBeGreaterThan(0);
		expect(relayCalls).toHaveLength(0);
		expect(relay.getMetrics().dataRelayBytes).toBe(0);

		// Also verify pinned bridgePublicKey succeeds against the same live BridgeServer
		const pinnedTransport = new DirectUpgradeTransport({
			bridgeId: identity.bridgeId,
			bridgePublicKey: identity.publicKey,
			masterEpoch: 1,
			relayTransport: rpcTransport,
			bearerToken: paired.token,
			candidates: [{ kind: "lan", url: liveDirectUrl, priority: 100 }],
			mobilePolicy: {
				allowLocalLoopbackSidecar: true,
				requireRemoteRelay: false,
			},
		});
		cleanups.push(async () => pinnedTransport.close());

		const pinnedUpgraded = await pinnedTransport.attemptDirectUpgrade();
		expect(pinnedUpgraded.activePath).toBe("lan_direct");
		expect(pinnedUpgraded.directUpgraded).toBe(true);
		expect(unhandled).toEqual([]);
	});

	it("2. rejects spoofed real BridgeServer with mismatched bridgeId fail-closed and completes live RPCs over WssRelayTransport fallback", async () => {
		const unhandled: unknown[] = [];
		const onUnhandled = (err: unknown) => unhandled.push(err);
		process.on("unhandledRejection", onUnhandled);
		cleanups.push(async () => {
			process.off("unhandledRejection", onUnhandled);
		});

		const tmpRoot = await fs.mkdtemp(
			path.join(os.tmpdir(), "naia-live-direct-e2e-2-"),
		);
		cleanups.push(() => fs.rm(tmpRoot, { recursive: true, force: true }));

		const relay = await createRelayServer({
			host: "127.0.0.1",
			port: 0,
			publicRelayUrl: PUBLIC_RELAY_URL,
			masterLeaseManager: new AccountMasterLeaseManager({ leaseTtlMs: 30_000 }),
			accountRegistry: new AccountMasterRegistry(),
		});
		cleanups.push(() => relay.close());

		// Legitimate Bridge A (expected Master)
		const stateDirA = path.join(tmpRoot, "bridge-a", "state");
		const identityA = await loadOrCreateBridgeIdentity(stateDirA);
		let relayClientARef: RelayBridgeClientHandle | null = null;
		const bridgeA = await createBridgeServer({
			host: "127.0.0.1",
			port: 0,
			stateDir: stateDirA,
			workspaceDir: path.join(tmpRoot, "bridge-a", "workspace"),
			identity: identityA,
			opfsAccountScoped: true,
			controlApiOptions: {
				configPath: path.join(tmpRoot, "bridge-a", "config.json"),
				getRelayClient: () => relayClientARef,
			},
		});
		cleanups.push(() => bridgeA.close());

		const relayClientA = createRelayBridgeClient({
			relayUrl: relay.url,
			identity: identityA,
			pairingStore: bridgeA.pairingStore,
			executionManager: bridgeA.executionManager,
			pairingCode: bridgeA.pairingCode,
			accountId: ACCOUNT_ID,
			role: "auto",
			deviceName: "Legitimate Master A",
			platform: "linux",
			localBaseUrl: `http://127.0.0.1:${bridgeA.port}`,
			heartbeatIntervalMs: 1_000,
		});
		relayClientARef = relayClientA;
		cleanups.push(() => relayClientA.close());
		await relayClientA.ready;

		// Second real BridgeServer B with a completely different Ed25519 identity
		const stateDirB = path.join(tmpRoot, "bridge-b", "state");
		const identityB = await loadOrCreateBridgeIdentity(stateDirB);
		expect(identityB.bridgeId).not.toBe(identityA.bridgeId);

		const bridgeB = await createBridgeServer({
			host: "127.0.0.1",
			port: 0,
			stateDir: stateDirB,
			workspaceDir: path.join(tmpRoot, "bridge-b", "workspace"),
			identity: identityB,
		});
		cleanups.push(() => bridgeB.close());

		// Obtain a valid Bearer token for Bridge B so Bridge B returns HTTP 200 with a real Ed25519 challenge signed by B
		const pairBRes = await fetch(
			`http://127.0.0.1:${bridgeB.port}/v1/pair/exchange`,
			{
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ code: bridgeB.pairingCode }),
			},
		);
		expect(pairBRes.status).toBe(200);
		const { token: tokenB } = (await pairBRes.json()) as { token: string };

		// Connect real WssRelayTransport to legitimate Bridge A
		const wssTransportA = new WssRelayTransport({
			relayUrl: PUBLIC_RELAY_URL,
			bridgeId: identityA.bridgeId,
			autoReconnect: false,
			heartbeatIntervalMs: 10_000,
			heartbeatTimeoutMs: 3_000,
			webSocketFactory: createLoopbackWssFactory(PUBLIC_RELAY_URL, relay.url),
		});
		cleanups.push(() => wssTransportA.close());
		await wssTransportA.connect();
		const pairedA = await wssTransportA.pair(bridgeA.pairingCode);
		expect(pairedA.ok).toBe(true);

		const { rpcTransport: relayRpcA, calls: relayCallsA } =
			wrapRelayRpcTransport(wssTransportA);

		// Point DirectUpgradeTransport (expecting Bridge A) at spoofed Bridge B's live URL
		const transport = new DirectUpgradeTransport({
			bridgeId: identityA.bridgeId,
			bridgePublicKey: identityA.publicKey,
			masterEpoch: 1,
			relayTransport: relayRpcA,
			bearerToken: tokenB,
			candidates: [
				{
					kind: "lan",
					url: `http://127.0.0.1:${bridgeB.port}`,
					priority: 100,
				},
			],
			mobilePolicy: {
				allowLocalLoopbackSidecar: true,
				requireRemoteRelay: false,
			},
		});
		cleanups.push(async () => transport.close());

		const result = await transport.attemptDirectUpgrade();
		expect(result.activePath).toBe("wss_relay_fallback");
		expect(result.directUpgraded).toBe(false);
		expect(result.fallbackReason).toBe("challenge_identity_mismatch");
		expect(transport.getActiveDirectUrl()).toBeNull();

		// Live RPC seamlessly completes via WssRelayTransport against legitimate Bridge A
		const metaRes = await transport.request({
			method: "GET",
			path: "/v1/master-state/meta",
		});
		expect(metaRes.status).toBe(200);
		expect(metaRes.body).toMatchObject({
			protocolVersion: 1,
			schemaVersion: 1,
			bridgeId: identityA.bridgeId,
			masterEpoch: 1,
		});

		const telemetry = transport.getTelemetry();
		expect(telemetry.activePath).toBe("wss_relay_fallback");
		expect(telemetry.directRequests).toBe(0);
		expect(telemetry.relayFallbackRequests).toBe(1);
		expect(relayCallsA).toHaveLength(1);
		expect(relay.getMetrics().dataRelayBytes).toBeGreaterThan(0);
		expect(unhandled).toEqual([]);
	});

	it("3. completes real RelayServer P2P signaling roundtrip (p2p_candidates -> p2p_offer -> p2p_answer -> p2p_ice_candidate) with DirectUpgradeTransport wire frames and verifies signalingFramesForwarded >= 4", async () => {
		const unhandled: unknown[] = [];
		const onUnhandled = (err: unknown) => unhandled.push(err);
		process.on("unhandledRejection", onUnhandled);
		cleanups.push(async () => {
			process.off("unhandledRejection", onUnhandled);
		});

		const tmpRoot = await fs.mkdtemp(
			path.join(os.tmpdir(), "naia-live-direct-e2e-3-"),
		);
		cleanups.push(() => fs.rm(tmpRoot, { recursive: true, force: true }));

		const identity = await loadOrCreateBridgeIdentity(
			path.join(tmpRoot, "state"),
		);
		const relay = await createRelayServer({
			host: "127.0.0.1",
			port: 0,
			publicRelayUrl: PUBLIC_RELAY_URL,
		});
		cleanups.push(() => relay.close());

		// Open & authenticate real Bridge WS using real Ed25519 challenge-response
		const bridgeWs = new WebSocket(
			`${relay.url}/relay/bridge?bridgeId=${identity.bridgeId}`,
		);
		cleanups.push(async () => {
			if (
				bridgeWs.readyState === WebSocket.OPEN ||
				bridgeWs.readyState === WebSocket.CONNECTING
			) {
				bridgeWs.close();
			}
		});
		const bridgeFrames: Array<Record<string, unknown>> = [];
		bridgeWs.addEventListener("message", (ev) => {
			bridgeFrames.push(
				JSON.parse(String(ev.data)) as Record<string, unknown>,
			);
		});

		await waitUntil(() =>
			bridgeFrames.some((f) => f.type === "bridge_challenge"),
		);
		const challenge = bridgeFrames.find(
			(f) => f.type === "bridge_challenge",
		) as { nonce: string; ts: number };
		bridgeWs.send(
			JSON.stringify({
				type: "bridge_register",
				bridgeId: identity.bridgeId,
				pairingCodeHash: hashPairingCode("654321"),
				protocolVersion: 1,
				publicKey: identity.publicKey,
				signatureAlg: identity.alg,
				nonce: challenge.nonce,
				ts: challenge.ts,
				signature: signBridgeChallenge(
					identity.privateKeyPem,
					identity.bridgeId,
					challenge.nonce,
					challenge.ts,
				),
				accountId: ACCOUNT_ID,
			}),
		);
		await waitUntil(() =>
			bridgeFrames.some((f) => f.type === "bridge_registered"),
		);

		// Open real Client WS connected to the same bridgeId
		const clientWs = new WebSocket(
			`${relay.url}/relay/client?bridgeId=${identity.bridgeId}`,
		);
		cleanups.push(async () => {
			if (
				clientWs.readyState === WebSocket.OPEN ||
				clientWs.readyState === WebSocket.CONNECTING
			) {
				clientWs.close();
			}
		});
		const clientFrames: Array<Record<string, unknown>> = [];
		const signalListeners = new Set<(sig: P2pSignalMessage) => void>();
		clientWs.addEventListener("message", (ev) => {
			const parsed = JSON.parse(String(ev.data)) as Record<string, unknown>;
			clientFrames.push(parsed);
			if (
				parsed.type === "p2p_answer" ||
				parsed.type === "p2p_ice_candidate"
			) {
				for (const listener of signalListeners) {
					listener(parsed as unknown as P2pSignalMessage);
				}
			}
		});
		await new Promise<void>((resolve, reject) => {
			clientWs.addEventListener("open", () => resolve(), { once: true });
			clientWs.addEventListener("error", reject, { once: true });
		});

		// Step A: Bridge broadcasts real p2p_candidates collected by collectDirectUpgradeCandidates -> RelayServer forwards to Client WS
		const advertisedCandidates = collectDirectUpgradeCandidates({
			port: 3940,
			interfaces: {
				eth0: [{ address: "192.168.1.50", family: "IPv4", internal: false }],
				tailscale0: [
					{ address: "100.64.10.5", family: "IPv4", internal: false },
				],
			},
		});
		bridgeWs.send(
			JSON.stringify({
				type: "p2p_candidates",
				sessionId: "sess-candidates-01",
				bridgeId: identity.bridgeId,
				publicKey: identity.publicKey,
				alg: identity.alg,
				masterEpoch: 1,
				candidates: advertisedCandidates,
				stunUrls: ["stun:stun.l.google.com:19302"],
			}),
		);
		await waitUntil(() =>
			clientFrames.some((f) => f.type === "p2p_candidates"),
		);
		expect(
			clientFrames.find((f) => f.type === "p2p_candidates"),
		).toMatchObject({
			type: "p2p_candidates",
			bridgeId: identity.bridgeId,
			publicKey: identity.publicKey,
			alg: "ed25519",
			candidates: advertisedCandidates,
		});

		// Step B: Wire DirectUpgradeTransport WebRTC signaling directly over the live Client WS -> RelayServer -> Bridge WS
		// When Bridge WS receives p2p_offer from RelayServer, Bridge WS responds with real p2p_answer + p2p_ice_candidate
		let bridgeAnswered = false;
		bridgeWs.addEventListener("message", (ev) => {
			const frame = JSON.parse(String(ev.data)) as Record<string, unknown>;
			if (frame.type === "p2p_offer" && !bridgeAnswered) {
				bridgeAnswered = true;
				const sid = String(frame.sessionId);
				bridgeWs.send(
					JSON.stringify({
						type: "p2p_answer",
						sessionId: sid,
						bridgeId: identity.bridgeId,
						sdp: "v=0\r\no=- 2 2 IN IP4 192.168.1.50\r\ns=naia-bridge-answer\r\n",
					}),
				);
				bridgeWs.send(
					JSON.stringify({
						type: "p2p_ice_candidate",
						sessionId: sid,
						bridgeId: identity.bridgeId,
						candidate:
							"candidate:bridge 1 UDP 2122252543 192.168.1.50 54321 typ host",
						sdpMid: "0",
						sdpMLineIndex: 0,
					}),
				);
			}
		});

		let remoteAnswerApplied = false;
		let remoteIceApplied = false;
		let openChannel: (() => void) | null = null;
		const maybeOpenChannel = () => {
			if (remoteAnswerApplied && remoteIceApplied && openChannel) {
				openChannel();
			}
		};

		const peerConnectionFactory = (): RtcPeerConnectionLike => {
			const channel: RtcDataChannelLike = {
				readyState: "connecting",
				onopen: null,
				onmessage: null,
				onclose: null,
				onerror: null,
				send() {},
				close() {
					channel.readyState = "closed";
				},
			};
			openChannel = () => {
				if (channel.readyState === "open") return;
				channel.readyState = "open";
				pc.connectionState = "connected";
				channel.onopen?.({});
			};
			const pc: RtcPeerConnectionLike = {
				connectionState: "new",
				onicecandidate: null,
				onconnectionstatechange: null,
				createDataChannel() {
					return channel;
				},
				async createOffer() {
					return {
						type: "offer",
						sdp: "v=0\r\no=- 1 2 IN IP4 127.0.0.1\r\ns=naia-shell-offer\r\n",
					};
				},
				async setLocalDescription() {
					// Emit a local ICE candidate immediately so RelayServer forwards it before channel open
					queueMicrotask(() => {
						pc.onicecandidate?.({
							candidate: {
								candidate:
									"candidate:client 1 UDP 2122252543 10.0.0.2 50000 typ host",
								sdpMid: "0",
								sdpMLineIndex: 0,
							},
						});
					});
				},
				async setRemoteDescription() {
					remoteAnswerApplied = true;
					maybeOpenChannel();
				},
				async addIceCandidate() {
					remoteIceApplied = true;
					maybeOpenChannel();
				},
				close() {
					pc.connectionState = "closed";
				},
			};
			return pc;
		};

		const dummyRelayTransport: MasterBridgeRpcTransport = {
			async request() {
				return { status: 200, body: { via: "relay" } };
			},
		};

		const transport = new DirectUpgradeTransport({
			bridgeId: identity.bridgeId,
			relayTransport: dummyRelayTransport,
			webrtc: {
				// Forward DirectUpgradeTransport signals verbatim onto live RelayServer Client WS
				sendSignal(signal) {
					clientWs.send(JSON.stringify(signal));
				},
				onSignal(handler) {
					signalListeners.add(handler);
					return () => {
						signalListeners.delete(handler);
					};
				},
				peerConnectionFactory,
			},
		});
		cleanups.push(async () => transport.close());

		const upgraded = await transport.attemptDirectUpgrade();
		expect(upgraded.activePath).toBe("webrtc_p2p");
		expect(upgraded.directUpgraded).toBe(true);

		// Wait until Bridge WS also receives client's p2p_ice_candidate forwarded by RelayServer
		await waitUntil(() =>
			bridgeFrames.some((f) => f.type === "p2p_ice_candidate"),
		);

		expect(bridgeFrames.some((f) => f.type === "p2p_offer")).toBe(true);
		const forwardedClientIce = bridgeFrames.find(
			(f) => f.type === "p2p_ice_candidate",
		);
		expect(forwardedClientIce).toMatchObject({
			type: "p2p_ice_candidate",
			bridgeId: identity.bridgeId,
			candidate: "candidate:client 1 UDP 2122252543 10.0.0.2 50000 typ host",
			sdpMid: "0",
			sdpMLineIndex: 0,
		});
		expect(clientFrames.some((f) => f.type === "p2p_answer")).toBe(true);
		expect(clientFrames.some((f) => f.type === "p2p_ice_candidate")).toBe(true);

		// Verify RelayServer signaling metrics: p2p_candidates + p2p_offer + p2p_answer + 2x p2p_ice_candidate >= 4
		const metrics = relay.getMetrics();
		expect(metrics.signalingFramesForwarded).toBeGreaterThanOrEqual(4);
		expect(metrics.signalingFramesRejected).toBe(0);
		expect(metrics.dataRelayBytes).toBe(0);
		expect(unhandled).toEqual([]);
	});

	it("4. wires RelayBridgeClient <-> WssRelayTransport <-> DirectUpgradeTransport with ZERO manual client WebSockets for both auto lan_direct upgrade and WebRTC P2P signaling", async () => {
		const unhandled: unknown[] = [];
		const onUnhandled = (err: unknown) => unhandled.push(err);
		process.on("unhandledRejection", onUnhandled);
		cleanups.push(async () => {
			process.off("unhandledRejection", onUnhandled);
		});

		const tmpRoot = await fs.mkdtemp(
			path.join(os.tmpdir(), "naia-live-direct-e2e-4-"),
		);
		cleanups.push(() => fs.rm(tmpRoot, { recursive: true, force: true }));

		const stateDir = path.join(tmpRoot, "state");
		const identity = await loadOrCreateBridgeIdentity(stateDir);

		// 1. Start real RelayServer + real BridgeServer + real RelayBridgeClient (no manual WS anywhere!)
		const relay = await createRelayServer({
			host: "127.0.0.1",
			port: 0,
			publicRelayUrl: PUBLIC_RELAY_URL,
			masterLeaseManager: new AccountMasterLeaseManager({ leaseTtlMs: 30_000 }),
			accountRegistry: new AccountMasterRegistry(),
		});
		cleanups.push(() => relay.close());

		let relayClientRef: RelayBridgeClientHandle | null = null;
		const bridge: BridgeServerHandle = await createBridgeServer({
			host: "127.0.0.1",
			port: 0,
			stateDir,
			workspaceDir: path.join(tmpRoot, "workspace"),
			identity,
			opfsAccountScoped: true,
			controlApiOptions: {
				configPath: path.join(tmpRoot, "config.json"),
				getRelayClient: () => relayClientRef,
			},
		});
		cleanups.push(() => bridge.close());

		const advertisedLanOrigin = `http://192.168.1.50:${bridge.port}`;
		const advertisedCandidates = collectDirectUpgradeCandidates({
			port: bridge.port,
			interfaces: {
				eth0: [{ address: "192.168.1.50", family: "IPv4", internal: false }],
				tailscale0: [
					{ address: "100.64.10.5", family: "IPv4", internal: false },
				],
			},
		});

		const bridgeReceivedSignals: Array<Record<string, unknown>> = [];
		const relayClient = createRelayBridgeClient({
			relayUrl: relay.url,
			identity,
			pairingStore: bridge.pairingStore,
			executionManager: bridge.executionManager,
			pairingCode: bridge.pairingCode,
			accountId: ACCOUNT_ID,
			role: "auto",
			deviceName: "Wave6 Wired Master PC",
			platform: "linux",
			localBaseUrl: `http://127.0.0.1:${bridge.port}`,
			heartbeatIntervalMs: 1_000,
			directCandidatesProvider: () => advertisedCandidates,
			onP2pSignal: (frame) => {
				bridgeReceivedSignals.push(frame as unknown as Record<string, unknown>);
				if (frame.type === "p2p_offer") {
					const sentAnswer = relayClientRef?.sendP2pSignal({
						type: "p2p_answer",
						sessionId: frame.sessionId,
						bridgeId: identity.bridgeId,
						sdp: "v=0\r\no=- 2 2 IN IP4 192.168.1.50\r\ns=wave6-bridge-answer\r\n",
					});
					const sentIce = relayClientRef?.sendP2pSignal({
						type: "p2p_ice_candidate",
						sessionId: frame.sessionId,
						bridgeId: identity.bridgeId,
						candidate:
							"candidate:bridge 1 UDP 2122252543 192.168.1.50 54321 typ host",
						sdpMid: "0",
						sdpMLineIndex: 0,
					});
					expect(sentAnswer).toBe(true);
					expect(sentIce).toBe(true);
				}
			},
		});
		relayClientRef = relayClient;
		cleanups.push(() => relayClient.close());
		await relayClient.ready;

		// 2. Connect real WssRelayTransport and pair via real RelayServer -> RelayBridgeClient
		const wssTransport = new WssRelayTransport({
			relayUrl: PUBLIC_RELAY_URL,
			bridgeId: identity.bridgeId,
			autoReconnect: false,
			heartbeatIntervalMs: 10_000,
			heartbeatTimeoutMs: 3_000,
			webSocketFactory: createLoopbackWssFactory(PUBLIC_RELAY_URL, relay.url),
		});
		cleanups.push(() => wssTransport.close());
		await wssTransport.connect();

		const paired = await wssTransport.pair(bridge.pairingCode);
		expect(paired.ok).toBe(true);
		if (!paired.ok || !paired.token) {
			throw new Error("Expected pairing to succeed");
		}

		// 3. Bind P2P signaling directly to WssRelayTransport (zero manual client WebSockets)
		const signaling = bindDirectUpgradeSignaling(wssTransport);
		const receivedCandidatesFrames: P2pCandidatesMessage[] = [];
		const unsubCandidates = signaling.onCandidates((msg) => {
			receivedCandidatesFrames.push(msg);
		});
		cleanups.push(async () => unsubCandidates());

		// 4. Bridge publishes candidates via RelayBridgeClient.publishDirectCandidates -> WssRelayTransport.onP2pSignal
		const published = relayClient.publishDirectCandidates(
			"sess-wave6-candidates-01",
			["stun:stun.l.google.com:19302"],
		);
		expect(published).toBe(true);

		await waitUntil(() => receivedCandidatesFrames.length === 1);
		const candMsg = receivedCandidatesFrames[0];
		expect(candMsg).toMatchObject({
			type: "p2p_candidates",
			sessionId: "sess-wave6-candidates-01",
			bridgeId: identity.bridgeId,
			publicKey: identity.publicKey,
			alg: "ed25519",
			masterEpoch: 1,
			candidates: advertisedCandidates,
			stunUrls: ["stun:stun.l.google.com:19302"],
		});

		// 5. DirectUpgradeTransport consumes advertised candidates, verifies real Ed25519 POST /v1/direct/challenge, and upgrades to lan_direct
		const { rpcTransport, calls: relayCalls } =
			wrapRelayRpcTransport(wssTransport);
		const loopbackBridgeOrigin = `http://127.0.0.1:${bridge.port}`;
		const lanLoopbackFetch: typeof fetch = (input, init) => {
			const rawUrl =
				typeof input === "string"
					? input
					: input instanceof URL
						? input.toString()
						: input.url;
			if (rawUrl.startsWith(advertisedLanOrigin)) {
				return fetch(
					`${loopbackBridgeOrigin}${rawUrl.slice(advertisedLanOrigin.length)}`,
					init,
				);
			}
			return fetch(input, init);
		};

		const lanDirectTransport = new DirectUpgradeTransport({
			bridgeId: candMsg.bridgeId,
			bridgePublicKey: candMsg.publicKey,
			masterEpoch: candMsg.masterEpoch,
			relayTransport: rpcTransport,
			bearerToken: paired.token,
			candidates: candMsg.candidates,
			fetchImpl: lanLoopbackFetch,
			mobilePolicy: {
				allowLocalLoopbackSidecar: false,
				requireRemoteRelay: true,
			},
		});
		cleanups.push(async () => lanDirectTransport.close());

		const lanUpgraded = await lanDirectTransport.attemptDirectUpgrade();
		expect(lanUpgraded.activePath).toBe("lan_direct");
		expect(lanUpgraded.directUpgraded).toBe(true);
		expect(lanUpgraded.fallbackReason).toBeUndefined();
		expect(lanDirectTransport.getActiveDirectUrl()).toBe(advertisedLanOrigin);

		const metaRes = await lanDirectTransport.request({
			method: "GET",
			path: "/v1/master-state/meta",
		});
		expect(metaRes.status).toBe(200);
		expect(metaRes.body).toMatchObject({
			protocolVersion: 1,
			schemaVersion: 1,
			bridgeId: identity.bridgeId,
			masterEpoch: 1,
		});
		expect(relayCalls).toHaveLength(0);
		expect(relay.getMetrics().dataRelayBytes).toBe(0);

		// 6. Verify p2p_offer / p2p_answer / p2p_ice_candidate exchange directly over WssRelayTransport <-> RelayBridgeClient
		const clientObservedSignals: P2pSignalMessage[] = [];
		const unsubClientSig = signaling.onSignal((sig) => {
			clientObservedSignals.push(sig);
		});
		cleanups.push(async () => unsubClientSig());

		let remoteAnswerApplied = false;
		let remoteIceApplied = false;
		let openChannel: (() => void) | null = null;
		const maybeOpenChannel = () => {
			if (remoteAnswerApplied && remoteIceApplied && openChannel) {
				openChannel();
			}
		};

		const peerConnectionFactory = (): RtcPeerConnectionLike => {
			const channel: RtcDataChannelLike = {
				readyState: "connecting",
				onopen: null,
				onmessage: null,
				onclose: null,
				onerror: null,
				send() {},
				close() {
					channel.readyState = "closed";
				},
			};
			openChannel = () => {
				if (channel.readyState === "open") return;
				channel.readyState = "open";
				pc.connectionState = "connected";
				channel.onopen?.({});
			};
			const pc: RtcPeerConnectionLike = {
				connectionState: "new",
				onicecandidate: null,
				onconnectionstatechange: null,
				createDataChannel() {
					return channel;
				},
				async createOffer() {
					return {
						type: "offer",
						sdp: "v=0\r\no=- 1 2 IN IP4 127.0.0.1\r\ns=wave6-shell-offer\r\n",
					};
				},
				async setLocalDescription() {
					queueMicrotask(() => {
						pc.onicecandidate?.({
							candidate: {
								candidate:
									"candidate:client 1 UDP 2122252543 10.0.0.9 51234 typ host",
								sdpMid: "0",
								sdpMLineIndex: 0,
							},
						});
					});
				},
				async setRemoteDescription() {
					remoteAnswerApplied = true;
					maybeOpenChannel();
				},
				async addIceCandidate() {
					remoteIceApplied = true;
					maybeOpenChannel();
				},
				close() {
					pc.connectionState = "closed";
				},
			};
			return pc;
		};

		const webrtcTransport = new DirectUpgradeTransport({
			bridgeId: identity.bridgeId,
			relayTransport: rpcTransport,
			webrtc: {
				...signaling,
				peerConnectionFactory,
			},
		});
		cleanups.push(async () => webrtcTransport.close());

		const webrtcUpgraded = await webrtcTransport.attemptDirectUpgrade();
		expect(webrtcUpgraded.activePath).toBe("webrtc_p2p");
		expect(webrtcUpgraded.directUpgraded).toBe(true);

		await waitUntil(() =>
			bridgeReceivedSignals.some((f) => f.type === "p2p_ice_candidate"),
		);

		expect(bridgeReceivedSignals.some((f) => f.type === "p2p_offer")).toBe(
			true,
		);
		expect(
			bridgeReceivedSignals.find((f) => f.type === "p2p_ice_candidate"),
		).toMatchObject({
			type: "p2p_ice_candidate",
			bridgeId: identity.bridgeId,
			candidate: "candidate:client 1 UDP 2122252543 10.0.0.9 51234 typ host",
			sdpMid: "0",
			sdpMLineIndex: 0,
		});
		expect(clientObservedSignals.some((f) => f.type === "p2p_answer")).toBe(
			true,
		);
		expect(
			clientObservedSignals.some((f) => f.type === "p2p_ice_candidate"),
		).toBe(true);

		const metrics = relay.getMetrics();
		expect(metrics.signalingFramesForwarded).toBeGreaterThanOrEqual(4);
		expect(metrics.signalingFramesRejected).toBe(0);
		expect(metrics.dataRelayBytes).toBe(0);
		expect(unhandled).toEqual([]);
	});
});
