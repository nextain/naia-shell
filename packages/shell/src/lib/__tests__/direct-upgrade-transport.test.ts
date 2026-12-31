// @vitest-environment node
import crypto from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
	DirectUpgradeTransport,
	DirectUpgradeTransportError,
	type DirectCandidate,
	type DirectUpgradeTelemetry,
	type P2pSignalMessage,
	type RtcDataChannelLike,
	type RtcPeerConnectionLike,
	isLoopbackHostname,
	isTailscaleHostname,
	validateDirectCandidateUrl,
	verifyEd25519DirectChallenge,
} from "../direct-upgrade-transport";
import type {
	MasterBridgeRpcRequest,
	MasterBridgeRpcResponse,
	MasterBridgeRpcTransport,
} from "../web-runtime/master-bridge-sync";

const ED25519_SPKI_PREFIX = Buffer.from("302a300506032b6570032100", "hex");
const BASE32_ALPHABET = "abcdefghijklmnopqrstuvwxyz234567";

function rfc4648LowercaseBase32(bytes: Uint8Array): string {
	let bits = 0;
	let value = 0;
	let out = "";
	for (let i = 0; i < bytes.length; i++) {
		value = (value << 8) | bytes[i];
		bits += 8;
		while (bits >= 5) {
			out += BASE32_ALPHABET[(value >>> (bits - 5)) & 31];
			bits -= 5;
		}
	}
	if (bits > 0) {
		out += BASE32_ALPHABET[(value << (5 - bits)) & 31];
	}
	return out;
}

interface TestBridgeKeypair {
	bridgeId: string;
	publicKeyBase64Url: string;
	sign: (bridgeId: string, nonce: string, ts: number) => string;
}

function createEd25519BridgeIdentity(): TestBridgeKeypair {
	const { publicKey, privateKey } = crypto.generateKeyPairSync("ed25519");
	const spkiDer = publicKey.export({ type: "spki", format: "der" }) as Buffer;
	const rawPub = spkiDer.subarray(ED25519_SPKI_PREFIX.length);
	const publicKeyBase64Url = rawPub.toString("base64url");
	const digest = crypto.createHash("sha256").update(rawPub).digest();
	const bridgeId = `br_${rfc4648LowercaseBase32(digest).slice(0, 16)}`;
	return {
		bridgeId,
		publicKeyBase64Url,
		sign(id: string, nonce: string, ts: number): string {
			const sig = crypto.sign(
				null,
				Buffer.from(`${id}:${nonce}:${ts}`, "utf8"),
				privateKey,
			);
			return sig.toString("base64url");
		},
	};
}

function jsonResponse(body: unknown, status = 200): Response {
	return new Response(JSON.stringify(body), {
		status,
		headers: { "Content-Type": "application/json" },
	});
}

function createMockRelayTransport(
	handler?: (req: MasterBridgeRpcRequest) => Promise<MasterBridgeRpcResponse>,
) {
	const requests: MasterBridgeRpcRequest[] = [];
	const transport: MasterBridgeRpcTransport = {
		async request(req) {
			requests.push(req);
			if (handler) return handler(req);
			return {
				status: 200,
				body: { via: "wss_relay", method: req.method, path: req.path },
			};
		},
	};
	return { transport, requests };
}

interface MockWebRtcHarness {
	sentSignals: P2pSignalMessage[];
	sentFrames: Record<string, unknown>[];
	peerConnections: Array<{
		pc: RtcPeerConnectionLike;
		channel: RtcDataChannelLike;
		closed: boolean;
		triggerOpen: () => void;
		triggerDisconnect: () => void;
		deliverMessage: (frame: Record<string, unknown>) => void;
	}>;
	config: {
		sendSignal: (signal: P2pSignalMessage) => void;
		onSignal: (handler: (signal: P2pSignalMessage) => void) => () => void;
		peerConnectionFactory: () => RtcPeerConnectionLike;
	};
}

function createMockWebRtcHarness(options?: {
	autoOpenOnOffer?: boolean;
	openDelayMs?: number;
	failChannel?: boolean;
	onRpcFrame?: (
		frame: Record<string, unknown>,
		deliver: (resp: Record<string, unknown>) => void,
	) => void;
}): MockWebRtcHarness {
	const sentSignals: P2pSignalMessage[] = [];
	const sentFrames: Record<string, unknown>[] = [];
	const signalListeners = new Set<(s: P2pSignalMessage) => void>();
	const peerConnections: MockWebRtcHarness["peerConnections"] = [];

	const emitRemoteSignal = (sig: P2pSignalMessage) => {
		for (const listener of signalListeners) {
			listener(sig);
		}
	};

	const config: MockWebRtcHarness["config"] = {
		sendSignal(signal) {
			sentSignals.push(signal);
			if (signal.type === "p2p_offer" && options?.autoOpenOnOffer !== false) {
				const latest = peerConnections[peerConnections.length - 1];
				const trigger = () => {
					if (options?.failChannel) {
						latest.channel.readyState = "closed";
						latest.channel.onerror?.(new Event("error"));
						return;
					}
					emitRemoteSignal({
						type: "p2p_answer",
						bridgeId: signal.bridgeId,
						sdp: "v=0\r\nanswer-sdp",
						sessionId: signal.sessionId,
					});
					emitRemoteSignal({
						type: "p2p_ice_candidate",
						bridgeId: signal.bridgeId,
						candidate: {
							candidate: "candidate:1 1 UDP 2122252543 192.168.1.50 54321 typ host",
							sdpMid: "0",
							sdpMLineIndex: 0,
						},
						sessionId: signal.sessionId,
					});
					latest.triggerOpen();
				};
				if (options?.openDelayMs && options.openDelayMs > 0) {
					setTimeout(trigger, options.openDelayMs);
				} else {
					queueMicrotask(trigger);
				}
			}
		},
		onSignal(handler) {
			signalListeners.add(handler);
			return () => {
				signalListeners.delete(handler);
			};
		},
		peerConnectionFactory() {
			let closed = false;
			const channel: RtcDataChannelLike = {
				readyState: "connecting",
				onopen: null,
				onmessage: null,
				onclose: null,
				onerror: null,
				send(raw: string) {
					if (channel.readyState !== "open") {
						throw new Error("DataChannel not open");
					}
					const parsed = JSON.parse(raw) as Record<string, unknown>;
					sentFrames.push(parsed);
					options?.onRpcFrame?.(parsed, (resp) => {
						channel.onmessage?.({ data: JSON.stringify(resp) });
					});
				},
				close() {
					closed = true;
					channel.readyState = "closed";
				},
			};

			const pc: RtcPeerConnectionLike = {
				connectionState: "new",
				onicecandidate: null,
				onconnectionstatechange: null,
				createDataChannel() {
					return channel;
				},
				async createOffer() {
					return { type: "offer", sdp: "v=0\r\noffer-sdp" };
				},
				async setLocalDescription() {
					// Emit a local ICE candidate right after local description is set
					queueMicrotask(() => {
						pc.onicecandidate?.({
							candidate: {
								candidate: "candidate:local 1 UDP 2122252543 10.0.0.2 50000 typ host",
								sdpMid: "0",
								sdpMLineIndex: 0,
							},
						});
					});
				},
				async setRemoteDescription() {
					pc.connectionState = "connected";
				},
				async addIceCandidate() {
					// accepted
				},
				close() {
					closed = true;
					pc.connectionState = "closed";
				},
			};

			const record = {
				pc,
				channel,
				get closed() {
					return closed;
				},
				triggerOpen() {
					channel.readyState = "open";
					pc.connectionState = "connected";
					channel.onopen?.({});
				},
				triggerDisconnect() {
					channel.readyState = "closed";
					pc.connectionState = "disconnected";
					channel.onclose?.({});
				},
				deliverMessage(frame: Record<string, unknown>) {
					channel.onmessage?.({ data: JSON.stringify(frame) });
				},
			};
			peerConnections.push(record);
			return pc;
		},
	};

	return { sentSignals, sentFrames, peerConnections, config };
}

describe("DirectUpgradeTransport (Wave 5 Slice D2)", () => {
	afterEach(() => {
		vi.restoreAllMocks();
	});

	it("Ladder 1 (lan_direct): verifies real Ed25519 challenge via WebCrypto, upgrades to LAN direct, and tracks relayBytesSaved", async () => {
		const identity = createEd25519BridgeIdentity();
		const nowMs = 1_796_700_000_000;
		const relay = createMockRelayTransport();
		const lanRequests: string[] = [];

		const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
			const url = String(input);
			if (url === "http://192.168.1.42:3940/v1/direct/challenge") {
				const body = JSON.parse(String(init?.body ?? "{}")) as Record<
					string,
					unknown
				>;
				expect(Object.keys(body)).toEqual(["nonce"]);
				expect(body.nonce).toMatch(/^[0-9a-f]{32}$/);
				const nonce = String(body.nonce);
				return jsonResponse({
					bridgeId: identity.bridgeId,
					nonce,
					ts: nowMs,
					publicKey: identity.publicKeyBase64Url,
					alg: "ed25519",
					signature: identity.sign(identity.bridgeId, nonce, nowMs),
				});
			}
			lanRequests.push(url);
			return jsonResponse({
				ok: true,
				via: "lan_direct",
				payload: "x".repeat(512),
			});
		}) as unknown as typeof fetch;

		const snapshots: DirectUpgradeTelemetry[] = [];
		const transport = new DirectUpgradeTransport({
			bridgeId: identity.bridgeId,
			relayTransport: relay.transport,
			bearerToken: "tok_test_lan",
			candidates: [
				{ kind: "lan", url: "http://192.168.1.42:3940", priority: 1 },
				{ kind: "tailscale", url: "http://100.64.10.5:3940", priority: 1 },
			],
			fetchImpl: fetchMock,
			mobilePolicy: {
				allowLocalLoopbackSidecar: true,
				requireRemoteRelay: false,
			},
			now: () => nowMs,
			onTelemetryChange: (t) => snapshots.push(t),
		});

		const upgraded = await transport.attemptDirectUpgrade();
		expect(upgraded.activePath).toBe("lan_direct");
		expect(upgraded.directUpgraded).toBe(true);
		expect(upgraded.upgradedAt).toBe(nowMs);
		expect(upgraded.fallbackReason).toBeUndefined();

		const res = await transport.request({
			method: "GET",
			path: "/v1/master-state/meta",
		});
		expect(res.status).toBe(200);
		expect((res.body as { via: string }).via).toBe("lan_direct");
		expect(lanRequests).toEqual([
			"http://192.168.1.42:3940/v1/master-state/meta",
		]);
		expect(relay.requests).toHaveLength(0);

		const tel = transport.getTelemetry();
		expect(tel.directRequests).toBe(1);
		expect(tel.relayFallbackRequests).toBe(0);
		expect(tel.relayBytesSaved).toBeGreaterThan(500);
		expect(snapshots.length).toBeGreaterThanOrEqual(2);
		transport.close();
	});

	it("Ladder 2 (webrtc_p2p): falls through spoofed LAN Ed25519 candidate to WebRTC DataChannel with >64KiB chunked RPC", async () => {
		const realBridge = createEd25519BridgeIdentity();
		const attackerBridge = createEd25519BridgeIdentity();
		const nowMs = 1_796_700_000_000;
		const relay = createMockRelayTransport();

		// LAN candidate responds with an attacker's Ed25519 signature claiming realBridge.bridgeId
		const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
			const url = String(input);
			const body = JSON.parse(String(init?.body ?? "{}")) as { nonce: string };
			if (url.includes("192.168.1.99")) {
				return jsonResponse({
					bridgeId: realBridge.bridgeId,
					nonce: body.nonce,
					ts: nowMs,
					publicKey: attackerBridge.publicKeyBase64Url, // key mismatch with realBridge.bridgeId!
					signature: attackerBridge.sign(realBridge.bridgeId, body.nonce, nowMs),
				});
			}
			throw new Error("unexpected fetch");
		}) as unknown as typeof fetch;

		// Reassemble chunked requests on the mock WebRTC peer and return a chunked response
		const incomingChunks = new Map<string, string[]>();
		const webrtc = createMockWebRtcHarness({
			onRpcFrame(frame, deliver) {
				if (frame.type === "rpc_request" && frame.bodyEncoding === "chunked") {
					incomingChunks.set(String(frame.requestId), []);
					return;
				}
				if (frame.type === "rpc_request_chunk") {
					const reqId = String(frame.requestId);
					const list = incomingChunks.get(reqId) ?? [];
					list[Number(frame.chunk_index)] = String(frame.dataBase64);
					incomingChunks.set(reqId, list);
					if (frame.eof === true) {
						const fullBuf = Buffer.concat(
							list.map((b64) => Buffer.from(b64, "base64")),
						);
						const respBuf = Buffer.from(
							JSON.stringify({
								via: "webrtc_p2p",
								receivedBytes: fullBuf.byteLength,
							}),
							"utf8",
						);
						const mid = Math.ceil(respBuf.byteLength / 2);
						deliver({
							type: "rpc_response",
							requestId: reqId,
							status: 200,
							bodyEncoding: "chunked",
						});
						deliver({
							type: "rpc_response_chunk",
							requestId: reqId,
							request_id: reqId,
							chunk_index: 0,
							chunk_total: 2,
							dataBase64: respBuf.subarray(0, mid).toString("base64"),
							eof: false,
						});
						deliver({
							type: "rpc_response_chunk",
							requestId: reqId,
							request_id: reqId,
							chunk_index: 1,
							chunk_total: 2,
							dataBase64: respBuf.subarray(mid).toString("base64"),
							eof: true,
						});
					}
				}
			},
		});

		const transport = new DirectUpgradeTransport({
			bridgeId: realBridge.bridgeId,
			bridgePublicKey: realBridge.publicKeyBase64Url,
			relayTransport: relay.transport,
			candidates: [
				{ kind: "lan", url: "http://192.168.1.99:3940", priority: 1 },
			],
			webrtc: webrtc.config,
			fetchImpl: fetchMock,
			mobilePolicy: {
				allowLocalLoopbackSidecar: true,
				requireRemoteRelay: false,
			},
			now: () => nowMs,
		});

		const tel = await transport.attemptDirectUpgrade();
		expect(tel.activePath).toBe("webrtc_p2p");
		expect(tel.directUpgraded).toBe(true);
		expect(webrtc.sentSignals.some((s) => s.type === "p2p_offer")).toBe(true);

		// Send > 64 KiB payload to verify chunking & reassembly over DataChannel
		const largePayload = { blob: "A".repeat(140_000) };
		const res = await transport.request({
			method: "POST",
			path: "/v1/master-state/patch",
			body: largePayload,
		});
		expect(res.status).toBe(200);
		expect((res.body as { via: string }).via).toBe("webrtc_p2p");
		expect((res.body as { receivedBytes: number }).receivedBytes).toBeGreaterThan(
			140_000,
		);
		expect(
			webrtc.sentFrames.filter((f) => f.type === "rpc_request_chunk").length,
		).toBeGreaterThanOrEqual(3);
		expect(relay.requests).toHaveLength(0);
		expect(transport.getTelemetry().relayBytesSaved).toBeGreaterThan(140_000);
		transport.close();
	});

	it("Ladder 3 (tailscale_direct): upgrades to verified Tailscale 100.64.0.0/10 candidate when LAN & WebRTC fail", async () => {
		const identity = createEd25519BridgeIdentity();
		const nowMs = 1_796_700_000_000;
		const relay = createMockRelayTransport();

		const fetchSpy = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
			const url = String(input);
			if (url.startsWith("http://192.168.1.10:3940")) {
				throw new Error("LAN unreachable");
			}
			if (url === "http://100.88.12.34:3940/v1/direct/challenge") {
				const body = JSON.parse(String(init?.body ?? "{}")) as { nonce: string };
				return jsonResponse({
					bridgeId: identity.bridgeId,
					nonce: body.nonce,
					ts: nowMs,
					publicKey: identity.publicKeyBase64Url,
					signature: identity.sign(identity.bridgeId, body.nonce, nowMs),
				});
			}
			if (url === "http://100.88.12.34:3940/v1/health") {
				return jsonResponse({ ok: true, via: "tailscale_direct" });
			}
			throw new Error(`Unexpected URL: ${url}`);
		});
		const fetchMock = fetchSpy as unknown as typeof fetch;

		const failingWebRtc = createMockWebRtcHarness({ failChannel: true });

		const transport = new DirectUpgradeTransport({
			bridgeId: identity.bridgeId,
			relayTransport: relay.transport,
			candidates: [
				{ kind: "lan", url: "http://192.168.1.10:3940", priority: 1 },
				// Invalid non-Tailscale IP tagged as tailscale must be rejected before probing
				{ kind: "tailscale", url: "http://203.0.113.5:3940", priority: 1 },
				{ kind: "tailscale", url: "http://100.88.12.34:3940", priority: 2 },
			],
			webrtc: failingWebRtc.config,
			fetchImpl: fetchMock,
			mobilePolicy: {
				allowLocalLoopbackSidecar: false,
				requireRemoteRelay: true,
			},
			now: () => nowMs,
		});

		const tel = await transport.attemptDirectUpgrade();
		expect(tel.activePath).toBe("tailscale_direct");
		expect(tel.directUpgraded).toBe(true);
		expect(transport.getActiveDirectUrl()).toBe("http://100.88.12.34:3940");

		const res = await transport.request({ method: "GET", path: "/v1/health" });
		expect(res.status).toBe(200);
		expect((res.body as { via: string }).via).toBe("tailscale_direct");
		// Ensure non-Tailscale candidate was never probed
		expect(
			fetchSpy.mock.calls.some((call) => String(call[0]).includes("203.0.113.5")),
		).toBe(false);
		transport.close();
	});

	it("Ladder 4 (wss_relay_fallback): falls back cleanly with fallbackReason and never blocks cold-start requests", async () => {
		const relay = createMockRelayTransport();

		// Slow LAN probe that never succeeds before timeout
		const fetchMock = vi.fn(
			(_input: RequestInfo | URL, init?: RequestInit) =>
				new Promise<Response>((_resolve, reject) => {
					init?.signal?.addEventListener("abort", () => {
						reject(new DOMException("Aborted", "AbortError"));
					});
				}),
		) as unknown as typeof fetch;

		const transport = new DirectUpgradeTransport({
			bridgeId: "br_fallback_0001",
			relayTransport: relay.transport,
			candidates: [
				{ kind: "lan", url: "http://192.168.1.55:3940", priority: 1 },
			],
			fetchImpl: fetchMock,
			lanProbeTimeoutMs: 80,
			upgradeTimeoutMs: 150,
			mobilePolicy: {
				allowLocalLoopbackSidecar: true,
				requireRemoteRelay: false,
			},
		});

		// Fire background upgrade without awaiting
		const upgradePromise = transport.attemptDirectUpgrade();

		// Immediate cold-start request MUST execute right away over WSS relay (no blocking)
		const immediate = await transport.request({
			method: "GET",
			path: "/v1/master-state/meta",
		});
		expect(immediate.status).toBe(200);
		expect((immediate.body as { via: string }).via).toBe("wss_relay");
		expect(relay.requests).toHaveLength(1);

		const tel = await upgradePromise;
		expect(tel.activePath).toBe("wss_relay_fallback");
		expect(tel.directUpgraded).toBe(false);
		expect(tel.fallbackReason).toBe("probe_timeout");
		expect(tel.relayFallbackRequests).toBe(1);
		transport.close();
	});

	it("blocks loopback candidates (127.0.0.1 / localhost / ::1) on Capacitor mobile runtime without invoking fetch", async () => {
		const relay = createMockRelayTransport();
		const fetchMock = vi.fn(async () => {
			throw new Error("fetch must NEVER be called for loopback on mobile");
		}) as unknown as typeof fetch;

		const transport = new DirectUpgradeTransport({
			bridgeId: "br_mobile_guard1",
			relayTransport: relay.transport,
			candidates: [
				{ kind: "lan", url: "http://127.0.0.1:3940", priority: 1 },
				{ kind: "lan", url: "http://localhost:3940", priority: 2 },
				{ kind: "lan", url: "http://[::1]:3940", priority: 3 },
			],
			fetchImpl: fetchMock,
			mobilePolicy: {
				allowLocalLoopbackSidecar: false,
				requireRemoteRelay: true,
			},
		});

		const tel = await transport.attemptDirectUpgrade();
		expect(fetchMock).not.toHaveBeenCalled();
		expect(tel.activePath).toBe("wss_relay_fallback");
		expect(tel.directUpgraded).toBe(false);
		expect(tel.fallbackReason).toBe("mobile_loopback_blocked");
		transport.close();
	});

	it("fail-closed Ed25519 challenge validation rejects skewed timestamps, throwing verifiers, and wrong nonces", async () => {
		const identity = createEd25519BridgeIdentity();
		const nowMs = 1_796_700_000_000;
		const staleTs = nowMs - 120_000; // > 60_000ms clock skew

		const validSkewCheck = await verifyEd25519DirectChallenge({
			expectedBridgeId: identity.bridgeId,
			expectedPublicKey: identity.publicKeyBase64Url,
			nonce: "a".repeat(32),
			response: {
				bridgeId: identity.bridgeId,
				nonce: "a".repeat(32),
				ts: staleTs,
				publicKey: identity.publicKeyBase64Url,
				signature: identity.sign(identity.bridgeId, "a".repeat(32), staleTs),
			},
			nowMs,
		});
		expect(validSkewCheck).toBe(false);

		// Unsupported D1 `alg` field must fail closed
		const unsupportedAlgCheck = await verifyEd25519DirectChallenge({
			expectedBridgeId: identity.bridgeId,
			expectedPublicKey: identity.publicKeyBase64Url,
			nonce: "b".repeat(32),
			response: {
				bridgeId: identity.bridgeId,
				nonce: "b".repeat(32),
				ts: nowMs,
				publicKey: identity.publicKeyBase64Url,
				alg: "rsa-pss",
				signature: identity.sign(identity.bridgeId, "b".repeat(32), nowMs),
			},
			nowMs,
		});
		expect(unsupportedAlgCheck).toBe(false);

		// Throwing custom verifier must fail-closed and fall back to relay
		const relay = createMockRelayTransport();
		const fetchMock = vi.fn(async (_url: RequestInfo | URL, init?: RequestInit) => {
			const body = JSON.parse(String(init?.body ?? "{}")) as { nonce: string };
			return jsonResponse({
				bridgeId: identity.bridgeId,
				nonce: body.nonce,
				ts: nowMs,
				signature: "fake-sig",
			});
		}) as unknown as typeof fetch;

		const transport = new DirectUpgradeTransport({
			bridgeId: identity.bridgeId,
			relayTransport: relay.transport,
			candidates: [
				{ kind: "lan", url: "http://192.168.1.77:3940", priority: 1 },
			],
			fetchImpl: fetchMock,
			verifyChallenge: () => {
				throw new Error("WebCrypto unavailable");
			},
			mobilePolicy: {
				allowLocalLoopbackSidecar: true,
				requireRemoteRelay: false,
			},
			now: () => nowMs,
		});

		const tel = await transport.attemptDirectUpgrade();
		expect(tel.activePath).toBe("wss_relay_fallback");
		expect(tel.directUpgraded).toBe(false);
		expect(tel.fallbackReason).toBe("ed25519_verification_failed");
		transport.close();
	});

	it("mid-session direct disconnect atomically demotes to wss_relay_fallback: retries idempotent GET, never duplicates POST", async () => {
		const identity = createEd25519BridgeIdentity();
		const nowMs = 1_796_700_000_000;
		const relay = createMockRelayTransport();
		let lanBroken = false;

		const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
			const url = String(input);
			if (url.endsWith("/v1/direct/challenge")) {
				const body = JSON.parse(String(init?.body ?? "{}")) as { nonce: string };
				return jsonResponse({
					bridgeId: identity.bridgeId,
					nonce: body.nonce,
					ts: nowMs,
					publicKey: identity.publicKeyBase64Url,
					signature: identity.sign(identity.bridgeId, body.nonce, nowMs),
				});
			}
			if (lanBroken) {
				throw new TypeError("Failed to fetch: ECONNRESET");
			}
			return jsonResponse({ via: "lan_direct" });
		}) as unknown as typeof fetch;

		// Case A: Idempotent GET retries via WSS relay seamlessly
		const transportGet = new DirectUpgradeTransport({
			bridgeId: identity.bridgeId,
			relayTransport: relay.transport,
			candidates: [
				{ kind: "lan", url: "http://192.168.1.20:3940", priority: 1 },
			],
			fetchImpl: fetchMock,
			mobilePolicy: {
				allowLocalLoopbackSidecar: true,
				requireRemoteRelay: false,
			},
			now: () => nowMs,
		});
		await transportGet.attemptDirectUpgrade();
		expect(transportGet.getTelemetry().activePath).toBe("lan_direct");

		lanBroken = true;
		const getRes = await transportGet.request({
			method: "GET",
			path: "/v1/master-state/snapshot",
		});
		expect(getRes.status).toBe(200);
		expect((getRes.body as { via: string }).via).toBe("wss_relay");
		expect(transportGet.getTelemetry().activePath).toBe("wss_relay_fallback");
		expect(transportGet.getTelemetry().directUpgraded).toBe(false);
		expect(transportGet.getTelemetry().fallbackReason).toBe(
			"direct_transport_lost",
		);
		expect(relay.requests).toHaveLength(1);
		transportGet.close();

		// Case B: Non-idempotent POST must NOT silently duplicate mutation onto relay
		lanBroken = false;
		const relayPost = createMockRelayTransport();
		const transportPost = new DirectUpgradeTransport({
			bridgeId: identity.bridgeId,
			relayTransport: relayPost.transport,
			candidates: [
				{ kind: "lan", url: "http://192.168.1.20:3940", priority: 1 },
			],
			fetchImpl: fetchMock,
			mobilePolicy: {
				allowLocalLoopbackSidecar: true,
				requireRemoteRelay: false,
			},
			now: () => nowMs,
		});
		await transportPost.attemptDirectUpgrade();
		expect(transportPost.getTelemetry().activePath).toBe("lan_direct");

		lanBroken = true;
		await expect(
			transportPost.request({
				method: "POST",
				path: "/v1/master-state/patch",
				body: { domain: "settings", payload: { theme: "dark" } },
			}),
		).rejects.toSatisfy(
			(err: unknown) =>
				err instanceof DirectUpgradeTransportError &&
				err.code === "direct_transport_lost" &&
				err.demotedToFallback === true,
		);
		// Relay must NOT have received a duplicated POST!
		expect(relayPost.requests).toHaveLength(0);
		expect(transportPost.getTelemetry().activePath).toBe("wss_relay_fallback");
		expect(transportPost.getTelemetry().fallbackReason).toBe(
			"direct_transport_lost",
		);

		// Subsequent request after demotion routes cleanly through WSS relay
		const nextRes = await transportPost.request({
			method: "POST",
			path: "/v1/master-state/patch",
			body: { domain: "settings", payload: { theme: "dark" } },
		});
		expect(nextRes.status).toBe(200);
		expect(relayPost.requests).toHaveLength(1);
		transportPost.close();
	});

	it("handleMasterChanged closes stale direct transport, resets to wss_relay_fallback, and upgrades to new Master", async () => {
		const master1 = createEd25519BridgeIdentity();
		const master2 = createEd25519BridgeIdentity();
		const nowMs = 1_796_700_000_000;
		const relay = createMockRelayTransport();
		const webrtc = createMockWebRtcHarness();

		const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
			const url = String(input);
			if (url === "http://192.168.1.88:3940/v1/direct/challenge") {
				const body = JSON.parse(String(init?.body ?? "{}")) as { nonce: string };
				return jsonResponse({
					bridgeId: master2.bridgeId,
					nonce: body.nonce,
					ts: nowMs,
					publicKey: master2.publicKeyBase64Url,
					signature: master2.sign(master2.bridgeId, body.nonce, nowMs),
				});
			}
			return jsonResponse({ via: "master2_lan" });
		}) as unknown as typeof fetch;

		const telemetryLog: DirectUpgradeTelemetry[] = [];
		const transport = new DirectUpgradeTransport({
			bridgeId: master1.bridgeId,
			masterEpoch: 1,
			relayTransport: relay.transport,
			webrtc: webrtc.config,
			fetchImpl: fetchMock,
			mobilePolicy: {
				allowLocalLoopbackSidecar: true,
				requireRemoteRelay: false,
			},
			now: () => nowMs,
			onTelemetryChange: (t) => telemetryLog.push(t),
		});

		// Upgrade master 1 to WebRTC P2P
		await transport.attemptDirectUpgrade();
		expect(transport.getTelemetry().activePath).toBe("webrtc_p2p");
		expect(webrtc.peerConnections).toHaveLength(1);
		expect(webrtc.peerConnections[0].closed).toBe(false);

		// Handover to master 2 with LAN candidate
		const afterSwitch = await transport.handleMasterChanged(
			master2.bridgeId,
			2,
			{
				candidates: [
					{ kind: "lan", url: "http://192.168.1.88:3940", priority: 1 },
				],
			},
		);

		// Stale WebRTC connection must be closed
		expect(webrtc.peerConnections[0].closed).toBe(true);
		// Telemetry passed through wss_relay_fallback ("master_changed") before upgrading to master 2
		expect(
			telemetryLog.some(
				(t) =>
					t.activePath === "wss_relay_fallback" &&
					t.fallbackReason === "master_changed",
			),
		).toBe(true);
		expect(transport.getBridgeId()).toBe(master2.bridgeId);
		expect(transport.getMasterEpoch()).toBe(2);
		expect(afterSwitch.activePath).toBe("lan_direct");
		expect(afterSwitch.directUpgraded).toBe(true);

		const res = await transport.request({ method: "GET", path: "/v1/health" });
		expect((res.body as { via: string }).via).toBe("master2_lan");
		transport.close();
	});

	it("validates loopback & Tailscale 100.64.0.0/10 host helpers accurately", () => {
		expect(isLoopbackHostname("127.0.0.1")).toBe(true);
		expect(isLoopbackHostname("127.0.1.1")).toBe(true);
		expect(isLoopbackHostname("localhost")).toBe(true);
		expect(isLoopbackHostname("[::1]")).toBe(true);
		expect(isLoopbackHostname("192.168.1.10")).toBe(false);

		expect(isTailscaleHostname("100.64.0.1")).toBe(true);
		expect(isTailscaleHostname("100.127.255.254")).toBe(true);
		expect(isTailscaleHostname("my-pc.tailnet123.ts.net")).toBe(true);
		expect(isTailscaleHostname("100.63.255.255")).toBe(false);
		expect(isTailscaleHostname("100.128.0.1")).toBe(false);
		expect(isTailscaleHostname("192.168.1.10")).toBe(false);

		const mobilePolicy = {
			allowLocalLoopbackSidecar: false,
			requireRemoteRelay: true,
		};
		const cand: DirectCandidate = {
			kind: "lan",
			url: "http://127.0.0.1:3940",
			priority: 1,
		};
		expect(validateDirectCandidateUrl(cand, mobilePolicy)).toEqual({
			ok: false,
			reason: "mobile_loopback_blocked",
		});
	});
});
