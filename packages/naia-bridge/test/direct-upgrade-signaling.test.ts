import crypto from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
	AccountMasterLeaseManager,
	AccountMasterRegistry,
	classifyDirectIp,
	collectDirectUpgradeCandidates,
	createBridgeServer,
	createDirectChallengeResponse,
	createRelayBridgeClient,
	createRelayServer,
	DIRECT_LAN_PRIORITY,
	DIRECT_TAILSCALE_PRIORITY,
	DirectChallengeError,
	type DirectDataChannelAdapter,
	generateBridgeIdentity,
	hashPairingCode,
	MAX_P2P_SIGNALING_BYTES,
	type P2pSignalingFrame,
	parseP2pSignalingFrame,
	parseRelayFrame,
	signBridgeChallenge,
	validateDirectCandidate,
	validateDirectCandidateUrl,
	verifyDirectChallengeResponse,
} from "../src/index.js";

const cleanup: Array<() => Promise<unknown>> = [];

afterEach(async () => {
	while (cleanup.length > 0) {
		await cleanup.pop()?.();
	}
});

async function until(fn: () => boolean, timeoutMs = 3_000): Promise<void> {
	const deadline = Date.now() + timeoutMs;
	while (Date.now() < deadline && !fn()) {
		await new Promise((resolve) => setTimeout(resolve, 10));
	}
	expect(fn()).toBe(true);
}

async function openRegisteredBridgeWs(params: {
	relayUrl: string;
	accountId?: string;
	pairingCode?: string;
}): Promise<{
	ws: WebSocket;
	identity: ReturnType<typeof generateBridgeIdentity>;
	bridgeId: string;
	frames: Array<Record<string, unknown>>;
}> {
	const identity = generateBridgeIdentity();
	const pairingCode = params.pairingCode ?? "123456";
	const ws = new WebSocket(`${params.relayUrl}/relay/bridge?bridgeId=${identity.bridgeId}`);
	cleanup.push(async () => {
		if (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING) {
			ws.close();
		}
	});
	const frames: Array<Record<string, unknown>> = [];
	ws.addEventListener("message", (event) => {
		frames.push(JSON.parse(String(event.data)) as Record<string, unknown>);
	});

	await until(() => frames.some((f) => f.type === "bridge_challenge"));
	const challengeIdx = frames.findIndex((f) => f.type === "bridge_challenge");
	const challenge = frames.splice(challengeIdx, 1)[0] as { nonce: string; ts: number };

	ws.send(
		JSON.stringify({
			type: "bridge_register",
			bridgeId: identity.bridgeId,
			pairingCodeHash: hashPairingCode(pairingCode),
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
			...(params.accountId !== undefined ? { accountId: params.accountId } : {}),
		}),
	);

	await until(() => frames.some((f) => f.type === "bridge_registered"));
	const regIdx = frames.findIndex((f) => f.type === "bridge_registered");
	frames.splice(regIdx, 1);

	return { ws, identity, bridgeId: identity.bridgeId, frames };
}

async function openClientWs(params: {
	relayUrl: string;
	bridgeId: string;
}): Promise<{
	ws: WebSocket;
	frames: Array<Record<string, unknown>>;
}> {
	const ws = new WebSocket(`${params.relayUrl}/relay/client?bridgeId=${params.bridgeId}`);
	cleanup.push(async () => {
		if (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING) {
			ws.close();
		}
	});
	const frames: Array<Record<string, unknown>> = [];
	ws.addEventListener("message", (event) => {
		frames.push(JSON.parse(String(event.data)) as Record<string, unknown>);
	});
	await new Promise<void>((resolve, reject) => {
		ws.addEventListener("open", () => resolve(), { once: true });
		ws.addEventListener("error", reject, { once: true });
	});
	return { ws, frames };
}

describe("Direct-upgrade IP classification, candidate collector, and URL validation", () => {
	it("classifies RFC1918 LAN vs Tailscale CGNAT vs loopback/link-local/public/IPv6 accurately", () => {
		// RFC1918 LAN
		expect(classifyDirectIp("10.0.0.1")).toBe("lan");
		expect(classifyDirectIp("10.255.255.254")).toBe("lan");
		expect(classifyDirectIp("172.16.0.1")).toBe("lan");
		expect(classifyDirectIp("172.31.255.254")).toBe("lan");
		expect(classifyDirectIp("192.168.0.1")).toBe("lan");
		expect(classifyDirectIp("192.168.1.42")).toBe("lan");

		// Tailscale CGNAT 100.64.0.0/10
		expect(classifyDirectIp("100.64.0.1")).toBe("tailscale");
		expect(classifyDirectIp("100.100.100.100")).toBe("tailscale");
		expect(classifyDirectIp("100.127.255.254")).toBe("tailscale");

		// Boundary exclusions
		expect(classifyDirectIp("172.15.255.255")).toBeNull();
		expect(classifyDirectIp("172.32.0.1")).toBeNull();
		expect(classifyDirectIp("100.63.255.255")).toBeNull();
		expect(classifyDirectIp("100.128.0.1")).toBeNull();
		expect(classifyDirectIp("192.167.1.1")).toBeNull();

		// Loopback, link-local, public, multicast, IPv6, obfuscated
		expect(classifyDirectIp("127.0.0.1")).toBeNull();
		expect(classifyDirectIp("169.254.169.254")).toBeNull();
		expect(classifyDirectIp("0.0.0.0")).toBeNull();
		expect(classifyDirectIp("8.8.8.8")).toBeNull();
		expect(classifyDirectIp("1.1.1.1")).toBeNull();
		expect(classifyDirectIp("224.0.0.1")).toBeNull();
		expect(classifyDirectIp("::1")).toBeNull();
		expect(classifyDirectIp("fe80::1")).toBeNull();
		expect(classifyDirectIp("010.0.0.1")).toBeNull();
		expect(classifyDirectIp("localhost")).toBeNull();
	});

	it("collectDirectUpgradeCandidates prioritizes LAN over Tailscale and excludes internal/public/IPv6", () => {
		const candidates = collectDirectUpgradeCandidates({
			port: 3940,
			interfaces: {
				lo: [{ address: "127.0.0.1", family: "IPv4", internal: true }],
				tailscale0: [
					{ address: "100.88.12.34", family: "IPv4", internal: false },
					{ address: "fd7a:115c:a1e0::1", family: "IPv6", internal: false },
				],
				eth0: [
					{ address: "192.168.1.25", family: "IPv4", internal: false },
					{ address: "192.168.1.25", family: "IPv4", internal: false }, // duplicate
					{ address: "169.254.10.10", family: "IPv4", internal: false },
					{ address: "203.0.113.10", family: "IPv4", internal: false },
				],
				wlan0: [
					{ address: "10.0.5.12", family: "IPv4", internal: false },
					{ address: "fe80::1", family: "IPv6", internal: false },
				],
			},
		});

		expect(candidates).toEqual([
			{ kind: "lan", url: "http://10.0.5.12:3940", priority: DIRECT_LAN_PRIORITY },
			{ kind: "lan", url: "http://192.168.1.25:3940", priority: DIRECT_LAN_PRIORITY },
			{ kind: "tailscale", url: "http://100.88.12.34:3940", priority: DIRECT_TAILSCALE_PRIORITY },
		]);

		const httpsCandidates = collectDirectUpgradeCandidates({
			port: 4443,
			scheme: "https",
			interfaces: {
				eth0: [{ address: "172.20.0.5", family: 4, internal: false }],
			},
		});
		expect(httpsCandidates).toEqual([
			{ kind: "lan", url: "https://172.20.0.5:4443", priority: DIRECT_LAN_PRIORITY },
		]);
	});

	it("rejects candidate URLs with credentials, query, fragment, paths, public/loopback IPs, or kind mismatch", () => {
		expect(validateDirectCandidateUrl("http://192.168.1.10:3940", "lan").ok).toBe(true);
		expect(validateDirectCandidateUrl("https://100.64.1.2:3940", "tailscale").ok).toBe(true);

		const rejected: Array<[string, "lan" | "tailscale"]> = [
			["http://user:pass@192.168.1.10:3940", "lan"],
			["http://user@192.168.1.10:3940", "lan"],
			["http://192.168.1.10:3940?token=abc", "lan"],
			["http://192.168.1.10:3940?", "lan"],
			["http://192.168.1.10:3940#frag", "lan"],
			["http://192.168.1.10:3940#", "lan"],
			["http://192.168.1.10:3940/v1/health", "lan"],
			["http://8.8.8.8:3940", "lan"],
			["http://127.0.0.1:3940", "lan"],
			["http://169.254.169.254:80", "lan"],
			["http://100.64.1.2:3940", "lan"], // kind mismatch
			["http://192.168.1.10:3940", "tailscale"], // kind mismatch
			["ws://192.168.1.10:3940", "lan"],
			["http://0xc0a8010a:3940", "lan"], // hex obfuscated IP
			["http://example.com:3940", "lan"],
		];
		for (const [url, kind] of rejected) {
			expect(validateDirectCandidateUrl(url, kind).ok, `expected reject: ${url}`).toBe(false);
			expect(validateDirectCandidate({ kind, url, priority: 100 }), `expected reject candidate: ${url}`).toBe(false);
		}
	});
});

describe("P2P signaling frame schema & size validation", () => {
	it("parses valid signaling frames and rejects invalid sessionId, oversized payload, and bad candidate URLs", () => {
		const id = generateBridgeIdentity();
		const validCandidates = JSON.stringify({
			type: "p2p_candidates",
			sessionId: "sess-p2p-01",
			bridgeId: id.bridgeId,
			publicKey: id.publicKey,
			alg: "ed25519",
			masterEpoch: 4,
			candidates: [
				{ kind: "lan", url: "http://192.168.1.20:3940", priority: 100 },
				{ kind: "tailscale", url: "http://100.70.1.2:3940", priority: 60 },
			],
			stunUrls: ["stun:stun.l.google.com:19302"],
		});
		const parsed = parseP2pSignalingFrame(validCandidates);
		expect(parsed.ok).toBe(true);

		// Invalid sessionId
		const badSession = parseRelayFrame(
			JSON.stringify({
				type: "p2p_offer",
				sessionId: "../bad session",
				bridgeId: id.bridgeId,
				sdp: "v=0\r\n",
			}),
		);
		expect(badSession.ok).toBe(false);
		if (!badSession.ok) expect(badSession.code).toBe("invalid_frame");

		// Oversized SDP (> 32 KiB)
		const hugeOffer = JSON.stringify({
			type: "p2p_offer",
			sessionId: "sess-huge-01",
			bridgeId: id.bridgeId,
			sdp: "a".repeat(MAX_P2P_SIGNALING_BYTES + 128),
		});
		const parsedHuge = parseRelayFrame(hugeOffer);
		expect(parsedHuge.ok).toBe(false);
		if (!parsedHuge.ok) expect(parsedHuge.code).toBe("signaling_frame_too_large");

		// Invalid candidate URL in p2p_candidates
		const badCandidate = parseRelayFrame(
			JSON.stringify({
				type: "p2p_candidates",
				sessionId: "sess-bad-cand",
				bridgeId: id.bridgeId,
				publicKey: id.publicKey,
				alg: "ed25519",
				masterEpoch: 1,
				candidates: [{ kind: "lan", url: "http://8.8.8.8:3940", priority: 100 }],
			}),
		);
		expect(badCandidate.ok).toBe(false);
	});
});

describe("Ed25519 Direct-Upgrade Identity Challenge (unit + HTTP POST /v1/direct/challenge)", () => {
	it("verifies genuine challenge and fails closed on spoofed key, wrong bridgeId, stale timestamp, and bad nonce", () => {
		const idA = generateBridgeIdentity();
		const idB = generateBridgeIdentity();
		const nonce = crypto.randomBytes(32).toString("hex");
		const nowMs = 1_750_000_000_000;

		const response = createDirectChallengeResponse({
			identity: idA,
			nonce,
			ts: nowMs,
			masterEpoch: 7,
		});

		const valid = verifyDirectChallengeResponse({
			expectedBridgeId: idA.bridgeId,
			expectedPublicKey: idA.publicKey,
			expectedNonce: nonce,
			response,
			nowMs: nowMs + 10_000,
		});
		expect(valid).toEqual({
			ok: true,
			bridgeId: idA.bridgeId,
			publicKey: idA.publicKey,
			masterEpoch: 7,
			ts: nowMs,
		});

		// Spoofed key (identity B trying to claim bridgeId A)
		const spoofed = verifyDirectChallengeResponse({
			expectedBridgeId: idA.bridgeId,
			response: {
				...response,
				publicKey: idB.publicKey,
				signature: signBridgeChallenge(idB.privateKeyPem, idA.bridgeId, nonce, nowMs),
			},
			nowMs,
		});
		expect(spoofed.ok).toBe(false);
		if (!spoofed.ok) expect(spoofed.code).toBe("bridge_id_mismatch");

		// Wrong expectedBridgeId
		const wrongBridge = verifyDirectChallengeResponse({
			expectedBridgeId: idB.bridgeId,
			response,
			nowMs,
		});
		expect(wrongBridge.ok).toBe(false);
		if (!wrongBridge.ok) expect(wrongBridge.code).toBe("bridge_id_mismatch");

		// Stale timestamp (> 60s skew)
		const stale = verifyDirectChallengeResponse({
			expectedBridgeId: idA.bridgeId,
			response,
			nowMs: nowMs + 60_001,
		});
		expect(stale.ok).toBe(false);
		if (!stale.ok) expect(stale.code).toBe("timestamp_skew");

		// Future timestamp (> 60s skew)
		const future = verifyDirectChallengeResponse({
			expectedBridgeId: idA.bridgeId,
			response,
			nowMs: nowMs - 60_001,
		});
		expect(future.ok).toBe(false);
		if (!future.ok) expect(future.code).toBe("timestamp_skew");

		// Tampered signature
		const badSig = verifyDirectChallengeResponse({
			expectedBridgeId: idA.bridgeId,
			response: {
				...response,
				signature: Buffer.alloc(64, 1).toString("base64url"),
			},
			nowMs,
		});
		expect(badSig.ok).toBe(false);
		if (!badSig.ok) expect(badSig.code).toBe("invalid_signature");

		// Invalid nonce rejected by creator
		expect(() =>
			createDirectChallengeResponse({
				identity: idA,
				nonce: "too-short",
				ts: nowMs,
				masterEpoch: 1,
			}),
		).toThrow(DirectChallengeError);
	});

	it("serves POST /v1/direct/challenge on BridgeServer with Bearer auth, nonce validation, and Ed25519 signature", async () => {
		const stateDir = await mkdtemp(join(tmpdir(), "naia-direct-challenge-"));
		cleanup.push(() => rm(stateDir, { recursive: true, force: true }));

		let fakeNow = 1_760_000_000_000;
		const identity = generateBridgeIdentity();
		const handle = await createBridgeServer({
			host: "127.0.0.1",
			port: 0,
			stateDir,
			identity,
			now: () => fakeNow,
			opfsMasterLease: () => ({
				masterEpoch: 9,
				role: "master",
				assertActiveMasterLease: () => {},
			}),
		});
		cleanup.push(() => handle.close());

		const base = `http://127.0.0.1:${handle.port}`;

		// Unauthenticated -> 401
		const unauth = await fetch(`${base}/v1/direct/challenge`, {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({}),
		});
		expect(unauth.status).toBe(401);

		// Pair to get a Bearer token
		const pairRes = await fetch(`${base}/v1/pair/exchange`, {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ code: handle.pairingCode }),
		});
		expect(pairRes.status).toBe(200);
		const { token } = (await pairRes.json()) as { token: string };

		// Valid challenge with explicit nonce
		const nonce = crypto.randomBytes(32).toString("hex");
		const res = await fetch(`${base}/v1/direct/challenge`, {
			method: "POST",
			headers: {
				Authorization: `Bearer ${token}`,
				"Content-Type": "application/json",
			},
			body: JSON.stringify({ nonce }),
		});
		expect(res.status).toBe(200);
		const payload = await res.json();
		const verified = verifyDirectChallengeResponse({
			expectedBridgeId: identity.bridgeId,
			expectedPublicKey: identity.publicKey,
			expectedNonce: nonce,
			response: payload,
			nowMs: fakeNow + 5_000,
		});
		expect(verified).toEqual({
			ok: true,
			bridgeId: identity.bridgeId,
			publicKey: identity.publicKey,
			masterEpoch: 9,
			ts: fakeNow,
		});

		// Stale check against same response after 65s
		fakeNow += 65_000;
		const expiredVerify = verifyDirectChallengeResponse({
			expectedBridgeId: identity.bridgeId,
			response: payload,
			nowMs: fakeNow,
		});
		expect(expiredVerify.ok).toBe(false);
		if (!expiredVerify.ok) expect(expiredVerify.code).toBe("timestamp_skew");

		// Valid challenge with omitted nonce (auto-generated)
		const autoRes = await fetch(`${base}/v1/direct/challenge`, {
			method: "POST",
			headers: {
				Authorization: `Bearer ${token}`,
				"Content-Type": "application/json",
			},
			body: JSON.stringify({}),
		});
		expect(autoRes.status).toBe(200);
		const autoPayload = await autoRes.json();
		expect(
			verifyDirectChallengeResponse({
				expectedBridgeId: identity.bridgeId,
				response: autoPayload,
				nowMs: fakeNow,
			}).ok,
		).toBe(true);

		// Invalid nonce -> 400
		const badNonceRes = await fetch(`${base}/v1/direct/challenge`, {
			method: "POST",
			headers: {
				Authorization: `Bearer ${token}`,
				"Content-Type": "application/json",
			},
			body: JSON.stringify({ nonce: "not-hex-and-short!" }),
		});
		expect(badNonceRes.status).toBe(400);
		const badNonceBody = (await badNonceRes.json()) as { error: string };
		expect(badNonceBody.error).toBe("invalid_nonce");

		// Revoked token -> 403 device_revoked
		await handle.pairingStore.revokeToken(token);
		const revokedRes = await fetch(`${base}/v1/direct/challenge`, {
			method: "POST",
			headers: {
				Authorization: `Bearer ${token}`,
				"Content-Type": "application/json",
			},
			body: JSON.stringify({ nonce }),
		});
		expect(revokedRes.status).toBe(403);
	});

	it("supports the transport-agnostic DirectDataChannelAdapter contract", () => {
		const received: Array<string | Uint8Array> = [];
		const listeners = new Set<(frame: string | Uint8Array) => void>();
		let state: DirectDataChannelAdapter["state"] = "open";
		const adapter: DirectDataChannelAdapter = {
			get state() {
				return state;
			},
			send(frame) {
				for (const cb of listeners) cb(frame);
			},
			onMessage(cb) {
				listeners.add(cb);
				return () => listeners.delete(cb);
			},
			close() {
				state = "closed";
			},
		};
		const unsub = adapter.onMessage((f) => received.push(f));
		adapter.send("ping");
		unsub();
		adapter.send("ignored");
		adapter.close();
		expect(received).toEqual(["ping"]);
		expect(adapter.state).toBe("closed");
	});
});

describe("Real RelayServer P2P signaling E2E, isolation, size cap, and rate limiting", () => {
	it("forwards p2p_candidates -> p2p_offer + p2p_ice_candidate -> p2p_answer -> p2p_close and tracks metrics", async () => {
		const relay = await createRelayServer({ host: "127.0.0.1", port: 0 });
		cleanup.push(() => relay.close());

		const bridge = await openRegisteredBridgeWs({ relayUrl: relay.url, accountId: "acc-1" });
		const client = await openClientWs({ relayUrl: relay.url, bridgeId: bridge.bridgeId });

		const sessionId = "p2p-sess-e2e-1";

		// 1. Bridge sends p2p_candidates -> client receives it
		bridge.ws.send(
			JSON.stringify({
				type: "p2p_candidates",
				sessionId,
				bridgeId: bridge.bridgeId,
				publicKey: bridge.identity.publicKey,
				alg: "ed25519",
				masterEpoch: 1,
				candidates: [
					{ kind: "lan", url: "http://192.168.1.50:3940", priority: 100 },
					{ kind: "tailscale", url: "http://100.64.10.5:3940", priority: 60 },
				],
				stunUrls: ["stun:stun.l.google.com:19302"],
			}),
		);

		await until(() => client.frames.some((f) => f.type === "p2p_candidates"));
		const candFrame = client.frames.find((f) => f.type === "p2p_candidates");
		expect(candFrame).toMatchObject({
			type: "p2p_candidates",
			sessionId,
			bridgeId: bridge.bridgeId,
			publicKey: bridge.identity.publicKey,
			alg: "ed25519",
			masterEpoch: 1,
		});

		// 2. Client sends p2p_offer + p2p_ice_candidate -> bridge receives them
		client.ws.send(
			JSON.stringify({
				type: "p2p_offer",
				sessionId,
				bridgeId: bridge.bridgeId,
				sdp: "v=0\r\no=- 1 2 IN IP4 127.0.0.1\r\ns=naia-p2p\r\n",
			}),
		);
		client.ws.send(
			JSON.stringify({
				type: "p2p_ice_candidate",
				sessionId,
				bridgeId: bridge.bridgeId,
				candidate: "candidate:1 1 UDP 2122252543 192.168.1.60 54321 typ host",
				sdpMid: "0",
				sdpMLineIndex: 0,
			}),
		);

		await until(
			() =>
				bridge.frames.some((f) => f.type === "p2p_offer") &&
				bridge.frames.some((f) => f.type === "p2p_ice_candidate"),
		);
		expect(bridge.frames.find((f) => f.type === "p2p_offer")).toMatchObject({
			type: "p2p_offer",
			sessionId,
			bridgeId: bridge.bridgeId,
		});
		expect(bridge.frames.find((f) => f.type === "p2p_ice_candidate")).toMatchObject({
			type: "p2p_ice_candidate",
			sessionId,
			bridgeId: bridge.bridgeId,
			sdpMid: "0",
			sdpMLineIndex: 0,
		});

		// 3. Bridge replies p2p_answer -> client receives it
		bridge.ws.send(
			JSON.stringify({
				type: "p2p_answer",
				sessionId,
				bridgeId: bridge.bridgeId,
				sdp: "v=0\r\no=- 9 2 IN IP4 192.168.1.50\r\ns=naia-p2p-answer\r\n",
			}),
		);
		await until(() => client.frames.some((f) => f.type === "p2p_answer"));
		expect(client.frames.find((f) => f.type === "p2p_answer")).toMatchObject({
			type: "p2p_answer",
			sessionId,
			bridgeId: bridge.bridgeId,
		});

		// 4. Close signaling session
		client.ws.send(
			JSON.stringify({
				type: "p2p_close",
				sessionId,
				bridgeId: bridge.bridgeId,
				reason: "direct_upgrade_established",
			}),
		);
		await until(() => bridge.frames.some((f) => f.type === "p2p_close"));

		// Verify metrics on handle and /health (still omitting bridges count)
		const metrics = relay.getMetrics();
		expect(metrics.signalingFramesForwarded).toBe(5);
		expect(metrics.dataRelayBytes).toBe(0);

		const healthRes = await fetch(`http://127.0.0.1:${relay.port}/health`);
		expect(healthRes.status).toBe(200);
		const healthBody = (await healthRes.json()) as Record<string, unknown>;
		expect(healthBody.ok).toBe(true);
		expect("bridges" in healthBody).toBe(false);
		expect(healthBody.metrics).toEqual({
			signalingFramesForwarded: 5,
			dataRelayBytes: 0,
		});
	});

	it("rejects oversized signaling frames (> 32 KiB) without forwarding", async () => {
		const relay = await createRelayServer({ host: "127.0.0.1", port: 0 });
		cleanup.push(() => relay.close());

		const bridge = await openRegisteredBridgeWs({ relayUrl: relay.url });
		const client = await openClientWs({ relayUrl: relay.url, bridgeId: bridge.bridgeId });

		client.ws.send(
			JSON.stringify({
				type: "p2p_offer",
				sessionId: "sess-oversize-1",
				bridgeId: bridge.bridgeId,
				sdp: "x".repeat(MAX_P2P_SIGNALING_BYTES + 256),
			}),
		);

		await until(() => client.frames.some((f) => f.type === "chat_error"));
		const errFrame = client.frames.find((f) => f.type === "chat_error");
		expect(errFrame).toMatchObject({
			type: "chat_error",
			requestId: "sess-oversize-1",
			code: "signaling_frame_too_large",
		});
		expect(bridge.frames.length).toBe(0);
		expect(relay.getMetrics().signalingFramesRejected).toBeGreaterThanOrEqual(1);
	});

	it("enforces strict cross-bridge and multi-client session isolation", async () => {
		const relay = await createRelayServer({ host: "127.0.0.1", port: 0 });
		cleanup.push(() => relay.close());

		const bridgeA = await openRegisteredBridgeWs({ relayUrl: relay.url, accountId: "acc-A" });
		const bridgeB = await openRegisteredBridgeWs({ relayUrl: relay.url, accountId: "acc-B" });

		const clientA = await openClientWs({ relayUrl: relay.url, bridgeId: bridgeA.bridgeId });
		const clientA2 = await openClientWs({ relayUrl: relay.url, bridgeId: bridgeA.bridgeId });
		const clientB = await openClientWs({ relayUrl: relay.url, bridgeId: bridgeB.bridgeId });

		// Bridge B sends p2p_candidates -> Client B receives it, Client A MUST NOT
		bridgeB.ws.send(
			JSON.stringify({
				type: "p2p_candidates",
				sessionId: "sess-bridge-b",
				bridgeId: bridgeB.bridgeId,
				publicKey: bridgeB.identity.publicKey,
				alg: "ed25519",
				masterEpoch: 1,
				candidates: [{ kind: "lan", url: "http://192.168.10.2:3940", priority: 100 }],
			}),
		);
		await until(() => clientB.frames.some((f) => f.type === "p2p_candidates"));
		await new Promise((resolve) => setTimeout(resolve, 60));
		expect(clientA.frames.length).toBe(0);

		// Client A attempts to send p2p_offer targeting bridgeB -> rejected, bridgeB receives nothing
		clientA.ws.send(
			JSON.stringify({
				type: "p2p_offer",
				sessionId: "sess-cross-1",
				bridgeId: bridgeB.bridgeId,
				sdp: "v=0\r\n",
			}),
		);
		await until(() => clientA.frames.some((f) => f.type === "chat_error"));
		expect(clientA.frames.find((f) => f.type === "chat_error")).toMatchObject({
			code: "cross_bridge_forbidden",
		});
		expect(bridgeB.frames.length).toBe(0);

		// Bridge A attempts to advertise spoofed bridgeB identity -> rejected
		bridgeA.ws.send(
			JSON.stringify({
				type: "p2p_candidates",
				sessionId: "sess-spoof-1",
				bridgeId: bridgeB.bridgeId,
				publicKey: bridgeB.identity.publicKey,
				alg: "ed25519",
				masterEpoch: 1,
				candidates: [],
			}),
		);
		await until(() => bridgeA.frames.some((f) => f.type === "chat_error"));
		expect(bridgeA.frames.find((f) => f.type === "chat_error")).toMatchObject({
			code: "cross_bridge_forbidden",
		});

		// Multi-client session isolation on bridgeA: clientA owns sess-owned-1, clientA2 cannot hijack it
		clientA.ws.send(
			JSON.stringify({
				type: "p2p_offer",
				sessionId: "sess-owned-1",
				bridgeId: bridgeA.bridgeId,
				sdp: "v=0\r\ns=clientA\r\n",
			}),
		);
		await until(() => bridgeA.frames.some((f) => f.type === "p2p_offer"));

		clientA2.ws.send(
			JSON.stringify({
				type: "p2p_ice_candidate",
				sessionId: "sess-owned-1",
				bridgeId: bridgeA.bridgeId,
				candidate: "candidate:hijack",
			}),
		);
		await until(() => clientA2.frames.some((f) => f.type === "chat_error"));
		expect(clientA2.frames.find((f) => f.type === "chat_error")).toMatchObject({
			code: "signaling_session_conflict",
		});

		// Bridge A replies p2p_answer -> delivered ONLY to clientA, NOT clientA2
		bridgeA.ws.send(
			JSON.stringify({
				type: "p2p_answer",
				sessionId: "sess-owned-1",
				bridgeId: bridgeA.bridgeId,
				sdp: "v=0\r\ns=answer-for-A\r\n",
			}),
		);
		await until(() => clientA.frames.some((f) => f.type === "p2p_answer"));
		await new Promise((resolve) => setTimeout(resolve, 50));
		expect(clientA2.frames.some((f) => f.type === "p2p_answer")).toBe(false);
	});

	it("enforces per-socket signaling rate limit (default 60 frames / 10s) with structured error and window recovery", async () => {
		let fakeNow = 1_760_000_000_000;
		const relay = await createRelayServer({
			host: "127.0.0.1",
			port: 0,
			now: () => fakeNow,
		});
		cleanup.push(() => relay.close());

		const bridge = await openRegisteredBridgeWs({ relayUrl: relay.url });
		const client = await openClientWs({ relayUrl: relay.url, bridgeId: bridge.bridgeId });

		// Send 60 signaling frames (the exact default budget)
		for (let i = 0; i < 60; i++) {
			client.ws.send(
				JSON.stringify({
					type: "p2p_ice_candidate",
					sessionId: "sess-rl-1",
					bridgeId: bridge.bridgeId,
					candidate: `candidate:${i} 1 UDP 2122252543 192.168.1.60 ${50000 + i} typ host`,
				}),
			);
		}
		await until(() => bridge.frames.length === 60);
		expect(client.frames.length).toBe(0);

		// 61st signaling frame within 10s -> rejected with signaling_rate_limited
		client.ws.send(
			JSON.stringify({
				type: "p2p_ice_candidate",
				sessionId: "sess-rl-1",
				bridgeId: bridge.bridgeId,
				candidate: "candidate:61 1 UDP 2122252543 192.168.1.60 50061 typ host",
			}),
		);
		await until(() => client.frames.some((f) => f.type === "chat_error"));
		expect(client.frames.find((f) => f.type === "chat_error")).toMatchObject({
			type: "chat_error",
			requestId: "sess-rl-1",
			code: "signaling_rate_limited",
			retryable: true,
		});
		expect(bridge.frames.length).toBe(60);

		// Advance past 10s window -> signaling recovers
		fakeNow += 10_001;
		client.ws.send(
			JSON.stringify({
				type: "p2p_ice_candidate",
				sessionId: "sess-rl-1",
				bridgeId: bridge.bridgeId,
				candidate: "candidate:62 1 UDP 2122252543 192.168.1.60 50062 typ host",
			}),
		);
		await until(() => bridge.frames.length === 61);
	});
});

describe("RelayBridgeClient P2P signaling helpers (publishDirectCandidates, sendP2pSignal, onP2pSignal)", () => {
	it("publishes direct candidates via directCandidatesProvider, dispatches inbound onP2pSignal, and sends p2p_answer via sendP2pSignal", async () => {
		const stateDir = await mkdtemp(join(tmpdir(), "naia-relay-client-p2p-1-"));
		cleanup.push(() => rm(stateDir, { recursive: true, force: true }));

		const identity = generateBridgeIdentity();
		const relay = await createRelayServer({
			host: "127.0.0.1",
			port: 0,
			masterLeaseManager: new AccountMasterLeaseManager({ leaseTtlMs: 30_000 }),
			accountRegistry: new AccountMasterRegistry(),
		});
		cleanup.push(() => relay.close());

		const bridge = await createBridgeServer({
			host: "127.0.0.1",
			port: 0,
			stateDir,
			identity,
		});
		cleanup.push(() => bridge.close());

		const advertised = collectDirectUpgradeCandidates({
			port: bridge.port,
			interfaces: {
				eth0: [{ address: "192.168.50.10", family: "IPv4", internal: false }],
				tailscale0: [{ address: "100.72.5.9", family: "IPv4", internal: false }],
			},
		});

		const receivedSignals: P2pSignalingFrame[] = [];
		let relayClientRef: ReturnType<typeof createRelayBridgeClient> | null = null;
		const relayClient = createRelayBridgeClient({
			relayUrl: relay.url,
			identity,
			pairingStore: bridge.pairingStore,
			executionManager: bridge.executionManager,
			pairingCode: bridge.pairingCode,
			accountId: "acct-relay-client-p2p-1",
			role: "master",
			localBaseUrl: `http://127.0.0.1:${bridge.port}`,
			directCandidatesProvider: () => advertised,
			onP2pSignal: async (frame) => {
				receivedSignals.push(frame);
				if (frame.type === "p2p_offer") {
					const sent = relayClientRef?.sendP2pSignal({
						type: "p2p_answer",
						sessionId: frame.sessionId,
						bridgeId: identity.bridgeId,
						sdp: "v=0\r\ns=bridge-client-answer\r\n",
					});
					expect(sent).toBe(true);
				}
			},
		});
		relayClientRef = relayClient;
		cleanup.push(() => relayClient.close());
		await relayClient.ready;

		const client = await openClientWs({ relayUrl: relay.url, bridgeId: identity.bridgeId });

		// 1. publishDirectCandidates delivers p2p_candidates with bridge identity + masterEpoch
		const published = relayClient.publishDirectCandidates("sess-pub-01", [
			"stun:stun.l.google.com:19302",
		]);
		expect(published).toBe(true);

		await until(() => client.frames.some((f) => f.type === "p2p_candidates"));
		expect(client.frames.find((f) => f.type === "p2p_candidates")).toEqual({
			type: "p2p_candidates",
			sessionId: "sess-pub-01",
			bridgeId: identity.bridgeId,
			publicKey: identity.publicKey,
			alg: "ed25519",
			masterEpoch: 1,
			candidates: advertised,
			stunUrls: ["stun:stun.l.google.com:19302"],
		});

		// 2. Client sends p2p_offer + p2p_ice_candidate + p2p_close -> onP2pSignal receives all and replies with p2p_answer
		client.ws.send(
			JSON.stringify({
				type: "p2p_offer",
				sessionId: "sess-offer-01",
				bridgeId: identity.bridgeId,
				sdp: "v=0\r\ns=client-offer\r\n",
			}),
		);
		client.ws.send(
			JSON.stringify({
				type: "p2p_ice_candidate",
				sessionId: "sess-offer-01",
				bridgeId: identity.bridgeId,
				candidate: "candidate:1 1 UDP 2122252543 192.168.50.22 50000 typ host",
				sdpMid: "0",
				sdpMLineIndex: 0,
			}),
		);

		await until(() => client.frames.some((f) => f.type === "p2p_answer"));
		expect(client.frames.find((f) => f.type === "p2p_answer")).toMatchObject({
			type: "p2p_answer",
			sessionId: "sess-offer-01",
			bridgeId: identity.bridgeId,
			sdp: "v=0\r\ns=bridge-client-answer\r\n",
		});

		client.ws.send(
			JSON.stringify({
				type: "p2p_close",
				sessionId: "sess-offer-01",
				bridgeId: identity.bridgeId,
				reason: "done",
			}),
		);
		await until(() => receivedSignals.some((f) => f.type === "p2p_close"));
		expect(receivedSignals.map((f) => f.type)).toEqual([
			"p2p_offer",
			"p2p_ice_candidate",
			"p2p_close",
		]);
		expect(relay.getMetrics().signalingFramesForwarded).toBe(5);
		expect(relay.getMetrics().signalingFramesRejected).toBe(0);
	});

	it("fails closed on invalid sessionId, oversized frames, disconnected socket, and isolates async onP2pSignal errors", async () => {
		const unhandled: unknown[] = [];
		const onUnhandled = (err: unknown) => unhandled.push(err);
		process.on("unhandledRejection", onUnhandled);
		cleanup.push(async () => {
			process.off("unhandledRejection", onUnhandled);
		});

		const stateDir = await mkdtemp(join(tmpdir(), "naia-relay-client-p2p-2-"));
		cleanup.push(() => rm(stateDir, { recursive: true, force: true }));

		const identity = generateBridgeIdentity();
		const relay = await createRelayServer({ host: "127.0.0.1", port: 0 });
		cleanup.push(() => relay.close());

		const bridge = await createBridgeServer({
			host: "127.0.0.1",
			port: 0,
			stateDir,
			identity,
		});
		cleanup.push(() => bridge.close());

		let callCount = 0;
		const relayClient = createRelayBridgeClient({
			relayUrl: relay.url,
			identity,
			pairingStore: bridge.pairingStore,
			executionManager: bridge.executionManager,
			pairingCode: bridge.pairingCode,
			localPort: bridge.port,
			onP2pSignal: async (frame) => {
				callCount += 1;
				if (callCount === 1) {
					throw new Error(`simulated async failure on ${frame.type}`);
				}
			},
		});
		cleanup.push(() => relayClient.close());
		await relayClient.ready;

		// Invalid sessionId -> fail closed (false)
		expect(relayClient.publishDirectCandidates("../bad session")).toBe(false);
		expect(relayClient.publishDirectCandidates("")).toBe(false);

		// Invalid stunUrl -> fail closed (false)
		expect(relayClient.publishDirectCandidates("sess-ok-01", ["http://not-stun"])).toBe(false);

		// Oversized signaling frame (> 32 KiB) -> fail closed (false)
		expect(
			relayClient.sendP2pSignal({
				type: "p2p_answer",
				sessionId: "sess-huge-01",
				bridgeId: identity.bridgeId,
				sdp: "x".repeat(MAX_P2P_SIGNALING_BYTES + 128),
			}),
		).toBe(false);

		// Async error inside onP2pSignal must be caught so WS loop keeps handling subsequent frames
		const client = await openClientWs({ relayUrl: relay.url, bridgeId: identity.bridgeId });
		client.ws.send(
			JSON.stringify({
				type: "p2p_offer",
				sessionId: "sess-err-01",
				bridgeId: identity.bridgeId,
				sdp: "v=0\r\ns=first-fails\r\n",
			}),
		);
		client.ws.send(
			JSON.stringify({
				type: "p2p_close",
				sessionId: "sess-err-01",
				bridgeId: identity.bridgeId,
				reason: "second-succeeds",
			}),
		);
		await until(() => callCount === 2);
		expect(unhandled).toEqual([]);

		// Disconnected / closed client -> fail closed cleanly (false)
		await relayClient.close();
		expect(relayClient.publishDirectCandidates("sess-after-close")).toBe(false);
		expect(
			relayClient.sendP2pSignal({
				type: "p2p_close",
				sessionId: "sess-after-close",
				bridgeId: identity.bridgeId,
			}),
		).toBe(false);
	});
});
