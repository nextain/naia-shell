/**
 * Zero-Config Automatic Direct-Upgrade Transport (Wave 5 Slice D2).
 *
 * Pure Browser / WebView / Capacitor-compatible implementation of
 * `MasterBridgeRpcTransport` (zero Node-only imports) enforcing the Wave 5 §6
 * control/data-plane separation ladder:
 *   1. `lan_direct`         — Ed25519-verified LAN candidate (<= 600ms) -> HTTP direct
 *   2. `webrtc_p2p`         — RTCPeerConnection + chunked RTCDataChannel via signaling-only callbacks
 *   3. `tailscale_direct`   — Ed25519-verified Tailscale 100.64.0.0/10 candidate -> HTTP direct
 *   4. `wss_relay_fallback` — Control WSS relay fallback (never blocks cold start)
 *
 * Security & Failover invariants:
 * - Fail-closed Ed25519 challenge verification over `${bridgeId}:${nonce}:${ts}`
 *   with <= 60s clock skew tolerance before accepting any LAN or Tailscale URL.
 * - Strictly respects `getMobileBridgeTransportPolicy()` — rejects loopback
 *   (`127.0.0.1`, `localhost`, `::1`, `0.0.0.0`, `127.x.x.x`) on Capacitor mobile.
 * - While upgrade runs (or fails), `request()` executes immediately over `relayTransport`.
 * - Mid-session direct transport loss atomically demotes to `wss_relay_fallback`
 *   (`fallbackReason: "direct_transport_lost"`), retries idempotent `GET` safely,
 *   and surfaces non-idempotent (`POST`/`DELETE`) errors without duplicating mutations.
 * - `handleMasterChanged(newMasterBridgeId, newMasterEpoch)` closes stale direct
 *   transports, resets to `wss_relay_fallback`, and starts a fresh upgrade race.
 */

import {
	type MobileBridgeTransportPolicy,
	getMobileBridgeTransportPolicy,
} from "./mobile/capacitor-runtime";
import type {
	MasterBridgeRpcRequest,
	MasterBridgeRpcResponse,
	MasterBridgeRpcTransport,
} from "./web-runtime/master-bridge-sync";
import type { WssRelayTransport } from "./wss-relay-transport";

export const DEFAULT_LAN_PROBE_TIMEOUT_MS = 600;
export const DEFAULT_UPGRADE_TIMEOUT_MS = 3_000;
export const DEFAULT_CHALLENGE_MAX_CLOCK_SKEW_MS = 60_000;
export const DEFAULT_DIRECT_REQUEST_TIMEOUT_MS = 30_000;
export const MAX_DIRECT_RPC_CHUNK_BYTES = 64 * 1024;
export const MAX_DIRECT_RPC_PAYLOAD_BYTES = 16 * 1024 * 1024;

export type DirectTransportPath =
	| "lan_direct"
	| "webrtc_p2p"
	| "tailscale_direct"
	| "wss_relay_fallback";

export interface DirectCandidate {
	kind: "lan" | "tailscale";
	url: string;
	priority: number;
}

export interface DirectUpgradeTelemetry {
	activePath: DirectTransportPath;
	directUpgraded: boolean;
	upgradedAt?: number;
	lastProbeMs?: number;
	fallbackReason?: string;
	relayBytesSaved: number;
	directRequests: number;
	relayFallbackRequests: number;
}

export interface DirectChallengeResponse {
	bridgeId: string;
	nonce: string;
	ts: number;
	signature: string;
	publicKey?: string;
	signatureAlg?: string;
	alg?: string;
}

export interface VerifyDirectChallengeParams {
	expectedBridgeId: string;
	expectedPublicKey?: string;
	nonce: string;
	response: DirectChallengeResponse;
	nowMs: number;
}

export type VerifyDirectChallengeFn = (
	params: VerifyDirectChallengeParams,
) => Promise<boolean> | boolean;

export type P2pSignalMessage =
	| {
			type: "p2p_offer";
			bridgeId: string;
			sdp: string;
			sessionId?: string;
	  }
	| {
			type: "p2p_answer";
			bridgeId: string;
			sdp: string;
			sessionId?: string;
	  }
	| {
			type: "p2p_ice_candidate";
			bridgeId: string;
			candidate: RTCIceCandidateInit | string;
			sdpMid?: string | null;
			sdpMLineIndex?: number | null;
			sessionId?: string;
	  };

export interface P2pCandidatesMessage {
	type: "p2p_candidates";
	sessionId: string;
	bridgeId: string;
	publicKey: string;
	alg?: string;
	masterEpoch?: number;
	candidates: DirectCandidate[];
	stunUrls?: string[];
}

export type WssP2pSignalingTransportLike = Pick<
	WssRelayTransport,
	"sendP2pSignal" | "onP2pSignal"
>;

export interface DirectUpgradeSignalingAdapter {
	sendSignal: (signal: P2pSignalMessage) => void;
	onSignal: (handler: (signal: P2pSignalMessage) => void) => () => void;
	onCandidates: (handler: (frame: P2pCandidatesMessage) => void) => () => void;
}

/**
 * Convenience adapter that binds a `WssRelayTransport`'s built-in P2P signaling
 * methods directly to `DirectUpgradeTransport`'s WebRTC signaling callbacks
 * (`{ sendSignal, onSignal }`) plus candidate advertisements (`onCandidates`).
 */
export function bindDirectUpgradeSignaling(
	relayTransport: WssP2pSignalingTransportLike,
): DirectUpgradeSignalingAdapter {
	return {
		sendSignal(signal: P2pSignalMessage): void {
			if (
				signal.type === "p2p_ice_candidate" &&
				typeof signal.candidate !== "string"
			) {
				const init = signal.candidate;
				relayTransport.sendP2pSignal({
					type: "p2p_ice_candidate",
					bridgeId: signal.bridgeId,
					...(signal.sessionId !== undefined
						? { sessionId: signal.sessionId }
						: {}),
					candidate: typeof init?.candidate === "string" ? init.candidate : "",
					sdpMid: init?.sdpMid ?? signal.sdpMid ?? null,
					sdpMLineIndex: init?.sdpMLineIndex ?? signal.sdpMLineIndex ?? null,
				});
				return;
			}
			relayTransport.sendP2pSignal({ ...signal });
		},
		onSignal(handler: (signal: P2pSignalMessage) => void): () => void {
			return relayTransport.onP2pSignal((frame) => {
				if (!frame || typeof frame !== "object") return;
				const bridgeId = frame.bridgeId;
				if (typeof bridgeId !== "string" || !bridgeId) return;
				const sessionId =
					typeof frame.sessionId === "string" ? frame.sessionId : undefined;

				if (
					(frame.type === "p2p_offer" || frame.type === "p2p_answer") &&
					typeof frame.sdp === "string"
				) {
					handler({
						type: frame.type,
						bridgeId,
						sdp: frame.sdp,
						...(sessionId !== undefined ? { sessionId } : {}),
					});
					return;
				}

				if (
					frame.type === "p2p_ice_candidate" &&
					typeof frame.candidate === "string"
				) {
					handler({
						type: "p2p_ice_candidate",
						bridgeId,
						candidate: frame.candidate,
						sdpMid:
							typeof frame.sdpMid === "string" || frame.sdpMid === null
								? frame.sdpMid
								: null,
						sdpMLineIndex:
							typeof frame.sdpMLineIndex === "number" ||
							frame.sdpMLineIndex === null
								? frame.sdpMLineIndex
								: null,
						...(sessionId !== undefined ? { sessionId } : {}),
					});
				}
			});
		},
		onCandidates(handler: (frame: P2pCandidatesMessage) => void): () => void {
			return relayTransport.onP2pSignal((frame) => {
				if (
					!frame ||
					typeof frame !== "object" ||
					frame.type !== "p2p_candidates"
				) {
					return;
				}
				if (
					typeof frame.sessionId !== "string" ||
					typeof frame.bridgeId !== "string" ||
					typeof frame.publicKey !== "string" ||
					!Array.isArray(frame.candidates)
				) {
					return;
				}
				const candidates: DirectCandidate[] = [];
				for (const item of frame.candidates) {
					if (
						item &&
						typeof item === "object" &&
						!Array.isArray(item) &&
						(item.kind === "lan" || item.kind === "tailscale") &&
						typeof item.url === "string" &&
						typeof item.priority === "number" &&
						Number.isFinite(item.priority)
					) {
						candidates.push({
							kind: item.kind,
							url: item.url,
							priority: item.priority,
						});
					}
				}
				const stunUrls = Array.isArray(frame.stunUrls)
					? frame.stunUrls.filter((u): u is string => typeof u === "string")
					: undefined;
				handler({
					type: "p2p_candidates",
					sessionId: frame.sessionId,
					bridgeId: frame.bridgeId,
					publicKey: frame.publicKey,
					...(typeof frame.alg === "string" ? { alg: frame.alg } : {}),
					...(typeof frame.masterEpoch === "number"
						? { masterEpoch: frame.masterEpoch }
						: {}),
					candidates,
					...(stunUrls !== undefined ? { stunUrls } : {}),
				});
			});
		},
	};
}

/** Minimal structural subset of `RTCDataChannel` for native + mock test compatibility. */
export interface RtcDataChannelLike {
	readyState: string;
	send(data: string): void;
	close(): void;
	onopen: ((ev?: unknown) => void) | null;
	onmessage: ((ev: { data: unknown }) => void) | null;
	onclose: ((ev?: unknown) => void) | null;
	onerror: ((ev?: unknown) => void) | null;
}

/** Minimal structural subset of `RTCPeerConnection` for native + mock test compatibility. */
export interface RtcPeerConnectionLike {
	connectionState?: string;
	createDataChannel(
		label: string,
		options?: RTCDataChannelInit,
	): RtcDataChannelLike;
	createOffer(): Promise<RTCSessionDescriptionInit>;
	setLocalDescription(desc: RTCSessionDescriptionInit): Promise<void>;
	setRemoteDescription(desc: RTCSessionDescriptionInit): Promise<void>;
	addIceCandidate(candidate: RTCIceCandidateInit): Promise<void>;
	close(): void;
	onicecandidate:
		| ((ev: { candidate: RTCIceCandidate | RTCIceCandidateInit | null }) => void)
		| null;
	onconnectionstatechange?: ((ev?: unknown) => void) | null;
}

export interface DirectUpgradeWebRtcConfig {
	sendSignal: (signal: P2pSignalMessage) => Promise<void> | void;
	onSignal: (handler: (signal: P2pSignalMessage) => void) => (() => void) | void;
	peerConnectionFactory?: (config?: RTCConfiguration) => RtcPeerConnectionLike;
	iceServers?: RTCIceServer[];
	dataChannelLabel?: string;
	requestTimeoutMs?: number;
	maxChunkBytes?: number;
	maxPayloadBytes?: number;
	enabled?: boolean;
}

export interface DirectUpgradeTransportOptions {
	bridgeId: string;
	/** Optional pinned raw 32-byte Ed25519 public key (base64url, no padding). */
	bridgePublicKey?: string;
	masterEpoch?: number;
	relayTransport: MasterBridgeRpcTransport;
	bearerToken?: string | null;
	getBearerToken?: () => string | null;
	candidates?: DirectCandidate[];
	webrtc?: DirectUpgradeWebRtcConfig;
	fetchImpl?: typeof fetch;
	verifyChallenge?: VerifyDirectChallengeFn;
	mobilePolicy?: MobileBridgeTransportPolicy;
	lanProbeTimeoutMs?: number;
	upgradeTimeoutMs?: number;
	maxClockSkewMs?: number;
	directRequestTimeoutMs?: number;
	now?: () => number;
	onTelemetryChange?: (telemetry: DirectUpgradeTelemetry) => void;
}

export type DirectUpgradeTransportErrorCode =
	| "direct_transport_lost"
	| "payload_too_large"
	| "corrupt_chunk"
	| "timeout"
	| "aborted"
	| "closed";

export class DirectUpgradeTransportError extends Error {
	readonly code: DirectUpgradeTransportErrorCode;
	readonly demotedToFallback: boolean;

	constructor(
		code: DirectUpgradeTransportErrorCode,
		message: string,
		opts?: { demotedToFallback?: boolean; cause?: unknown },
	) {
		super(message);
		this.name = "DirectUpgradeTransportError";
		this.code = code;
		this.demotedToFallback = opts?.demotedToFallback === true;
		if (opts?.cause !== undefined) {
			(this as { cause?: unknown }).cause = opts.cause;
		}
	}
}

interface ActiveDirectTransport extends MasterBridgeRpcTransport {
	readonly path: Exclude<DirectTransportPath, "wss_relay_fallback">;
	close(): void;
}

// ---------------------------------------------------------------------------
// Pure Browser Crypto & Encoding Helpers (zero Node imports)
// ---------------------------------------------------------------------------

// ASN.1 SPKI DER header for a 32-byte raw Ed25519 public key
const ED25519_SPKI_PREFIX = new Uint8Array([
	0x30, 0x2a, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x70, 0x03, 0x21, 0x00,
]);
const BASE32_ALPHABET = "abcdefghijklmnopqrstuvwxyz234567";
const BASE64_STRICT_RE =
	/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;
const BASE64URL_RE = /^[A-Za-z0-9_-]+$/;
const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
	const copy = new Uint8Array(bytes.byteLength);
	copy.set(bytes);
	return copy.buffer;
}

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

function bytesToBase64(bytes: Uint8Array): string {
	let binary = "";
	const step = 0x8000;
	for (let i = 0; i < bytes.length; i += step) {
		const chunk = bytes.subarray(i, Math.min(i + step, bytes.length));
		let part = "";
		for (let j = 0; j < chunk.length; j++) {
			part += String.fromCharCode(chunk[j]);
		}
		binary += part;
	}
	return btoa(binary);
}

function base64ToBytes(b64: string): Uint8Array | null {
	if (typeof b64 !== "string") return null;
	if (b64.length === 0) return new Uint8Array(0);
	if (b64.length % 4 !== 0 || !BASE64_STRICT_RE.test(b64)) {
		return null;
	}
	try {
		const binary = atob(b64);
		const out = new Uint8Array(binary.length);
		for (let i = 0; i < binary.length; i++) {
			out[i] = binary.charCodeAt(i);
		}
		return out;
	} catch {
		return null;
	}
}

function base64OrBase64UrlToBytes(raw: string): Uint8Array | null {
	if (typeof raw !== "string" || raw.length === 0) return null;
	if (BASE64URL_RE.test(raw)) {
		const normalized = raw.replace(/-/g, "+").replace(/_/g, "/");
		const pad = (4 - (normalized.length % 4)) % 4;
		return base64ToBytes(`${normalized}${"=".repeat(pad)}`);
	}
	return base64ToBytes(raw);
}

function concatUint8Arrays(
	parts: Uint8Array[],
	totalLength: number,
): Uint8Array {
	const out = new Uint8Array(totalLength);
	let offset = 0;
	for (const part of parts) {
		out.set(part, offset);
		offset += part.byteLength;
	}
	return out;
}

/**
 * Generates a fresh 32-hex-character (128-bit) random nonce via Web Crypto.
 */
export function generateChallengeNonce(): string {
	const bytes = new Uint8Array(16);
	if (
		typeof globalThis.crypto !== "undefined" &&
		typeof globalThis.crypto.getRandomValues === "function"
	) {
		globalThis.crypto.getRandomValues(bytes);
	} else {
		for (let i = 0; i < bytes.length; i++) {
			bytes[i] = Math.floor(Math.random() * 256);
		}
	}
	let hex = "";
	for (let i = 0; i < bytes.length; i++) {
		hex += bytes[i].toString(16).padStart(2, "0");
	}
	return hex;
}

function generateRequestId(): string {
	if (
		typeof globalThis.crypto !== "undefined" &&
		typeof globalThis.crypto.randomUUID === "function"
	) {
		return globalThis.crypto.randomUUID();
	}
	return `drpc-${Date.now().toString(36)}-${generateChallengeNonce().slice(0, 8)}`;
}

async function deriveBridgeIdFromRawPublicKey(
	rawPub: Uint8Array,
): Promise<string> {
	const subtle = globalThis.crypto?.subtle;
	if (!subtle) {
		throw new Error("WebCrypto subtle unavailable");
	}
	const digest = new Uint8Array(
		await subtle.digest("SHA-256", toArrayBuffer(rawPub)),
	);
	return `br_${rfc4648LowercaseBase32(digest).slice(0, 16)}`;
}

/**
 * Verifies an Ed25519 direct-upgrade challenge response using Web Crypto
 * `crypto.subtle` (strictly fail-closed on any mismatch or runtime error).
 *
 * Signature payload: UTF-8 `${bridgeId}:${nonce}:${ts}`.
 */
export async function verifyEd25519DirectChallenge(
	params: VerifyDirectChallengeParams,
): Promise<boolean> {
	try {
		const { expectedBridgeId, expectedPublicKey, nonce, response, nowMs } =
			params;
		if (!response || typeof response !== "object") return false;
		if (response.bridgeId !== expectedBridgeId) return false;
		if (response.nonce !== nonce) return false;
		if (
			typeof response.ts !== "number" ||
			!Number.isFinite(response.ts) ||
			Math.abs(nowMs - response.ts) > DEFAULT_CHALLENGE_MAX_CLOCK_SKEW_MS
		) {
			return false;
		}
		if (
			response.signatureAlg !== undefined &&
			response.signatureAlg !== "ed25519"
		) {
			return false;
		}
		if (response.alg !== undefined && response.alg !== "ed25519") {
			return false;
		}
		if (
			typeof response.signature !== "string" ||
			response.signature.trim().length === 0
		) {
			return false;
		}

		// Pin public key: if expectedPublicKey is supplied, response.publicKey (if present) must match it.
		if (
			expectedPublicKey &&
			response.publicKey &&
			response.publicKey !== expectedPublicKey
		) {
			return false;
		}
		const pubKeyStr = expectedPublicKey ?? response.publicKey;
		if (typeof pubKeyStr !== "string" || pubKeyStr.trim().length === 0) {
			return false;
		}

		const rawPub = base64OrBase64UrlToBytes(pubKeyStr.trim());
		if (!rawPub || rawPub.byteLength !== 32) {
			return false;
		}

		// When no pinned publicKey was supplied, bind the response publicKey cryptographically
		// to expectedBridgeId (`br_<base32(sha256(rawPub)).slice(0, 16)>`) to prevent key substitution.
		if (!expectedPublicKey) {
			const derivedId = await deriveBridgeIdFromRawPublicKey(rawPub);
			if (derivedId !== expectedBridgeId) {
				return false;
			}
		}

		const sigBytes = base64OrBase64UrlToBytes(response.signature.trim());
		if (!sigBytes || sigBytes.byteLength !== 64) {
			return false;
		}

		const subtle = globalThis.crypto?.subtle;
		if (!subtle) {
			return false;
		}

		let cryptoKey: CryptoKey;
		try {
			cryptoKey = await subtle.importKey(
				"raw",
				toArrayBuffer(rawPub),
				{ name: "Ed25519" },
				false,
				["verify"],
			);
		} catch {
			// Fallback to SPKI DER wrapper for WebView runtimes that require SPKI for Ed25519
			const spki = new Uint8Array(
				ED25519_SPKI_PREFIX.byteLength + rawPub.byteLength,
			);
			spki.set(ED25519_SPKI_PREFIX, 0);
			spki.set(rawPub, ED25519_SPKI_PREFIX.byteLength);
			cryptoKey = await subtle.importKey(
				"spki",
				toArrayBuffer(spki),
				{ name: "Ed25519" },
				false,
				["verify"],
			);
		}

		const messageBytes = textEncoder.encode(
			`${response.bridgeId}:${response.nonce}:${response.ts}`,
		);
		const verified = await subtle.verify(
			{ name: "Ed25519" },
			cryptoKey,
			toArrayBuffer(sigBytes),
			toArrayBuffer(messageBytes),
		);
		return verified === true;
	} catch {
		return false;
	}
}

// ---------------------------------------------------------------------------
// Candidate URL Validation (Mobile Loopback Guard & Tailscale 100.64.0.0/10)
// ---------------------------------------------------------------------------

function normalizeHostname(hostname: string): string {
	return hostname.trim().toLowerCase().replace(/^\[|\]$/g, "");
}

export function isLoopbackHostname(hostname: string): boolean {
	const normalized = normalizeHostname(hostname);
	if (
		normalized === "127.0.0.1" ||
		normalized === "localhost" ||
		normalized === "::1" ||
		normalized === "0.0.0.0" ||
		normalized.endsWith(".localhost")
	) {
		return true;
	}
	if (/^127\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.test(normalized)) {
		return true;
	}
	return false;
}

/**
 * Checks whether a hostname is a valid Tailscale direct endpoint:
 * - CGNAT `100.64.0.0/10` (`100.64.0.0` – `100.127.255.255`)
 * - Tailscale IPv6 `fd7a:115c:a1e0::/48`
 * - Tailscale MagicDNS `*.ts.net`
 */
export function isTailscaleHostname(hostname: string): boolean {
	const normalized = normalizeHostname(hostname);
	if (!normalized) return false;
	if (normalized.endsWith(".ts.net") && normalized.length > ".ts.net".length) {
		return true;
	}
	if (normalized.startsWith("fd7a:115c:a1e0:")) {
		return true;
	}
	const ipv4Match = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(
		normalized,
	);
	if (!ipv4Match) return false;
	const o1 = Number(ipv4Match[1]);
	const o2 = Number(ipv4Match[2]);
	const o3 = Number(ipv4Match[3]);
	const o4 = Number(ipv4Match[4]);
	if (o1 > 255 || o2 > 255 || o3 > 255 || o4 > 255) return false;
	return o1 === 100 && o2 >= 64 && o2 <= 127;
}

export function validateDirectCandidateUrl(
	candidate: DirectCandidate,
	mobilePolicy: MobileBridgeTransportPolicy,
): { ok: true; url: string } | { ok: false; reason: string } {
	if (!candidate || typeof candidate.url !== "string" || !candidate.url.trim()) {
		return { ok: false, reason: "empty_candidate_url" };
	}
	let parsed: URL;
	try {
		parsed = new URL(candidate.url.trim());
	} catch {
		return { ok: false, reason: "malformed_candidate_url" };
	}
	if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
		return { ok: false, reason: "unsupported_candidate_scheme" };
	}
	if (!parsed.hostname || parsed.username || parsed.password) {
		return { ok: false, reason: "invalid_candidate_authority" };
	}
	const blockLoopback =
		!mobilePolicy.allowLocalLoopbackSidecar || mobilePolicy.requireRemoteRelay;
	if (blockLoopback && isLoopbackHostname(parsed.hostname)) {
		return { ok: false, reason: "mobile_loopback_blocked" };
	}
	if (candidate.kind === "tailscale" && !isTailscaleHostname(parsed.hostname)) {
		return { ok: false, reason: "invalid_tailscale_host" };
	}
	const normalized = `${parsed.origin}${parsed.pathname.replace(/\/+$/, "")}`;
	return { ok: true, url: normalized };
}

function estimatePayloadBytes(value: unknown): number {
	if (value === undefined || value === null) return 0;
	if (value instanceof Uint8Array) return value.byteLength;
	if (typeof value === "string") return textEncoder.encode(value).byteLength;
	try {
		return textEncoder.encode(JSON.stringify(value)).byteLength;
	} catch {
		return 0;
	}
}

function estimateRequestBytes(req: MasterBridgeRpcRequest): number {
	return (
		req.method.length +
		req.path.length +
		estimatePayloadBytes(req.body) +
		32
	);
}

function estimateResponseBytes(res: MasterBridgeRpcResponse): number {
	return estimatePayloadBytes(res.body) + 16;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
	return value !== null && typeof value === "object" && !Array.isArray(value);
}

function isAbortError(err: unknown): boolean {
	if (!err || typeof err !== "object") return false;
	const name = (err as { name?: unknown }).name;
	return name === "AbortError";
}

// ---------------------------------------------------------------------------
// Direct HTTP Sub-Transport (LAN Direct / Tailscale Direct)
// ---------------------------------------------------------------------------

function createDirectHttpTransport(opts: {
	path: "lan_direct" | "tailscale_direct";
	baseUrl: string;
	fetchImpl: typeof fetch;
	getBearerToken: () => string | null;
	requestTimeoutMs: number;
}): ActiveDirectTransport {
	let closed = false;
	const activeControllers = new Set<AbortController>();

	return {
		path: opts.path,
		async request(
			req: MasterBridgeRpcRequest,
		): Promise<MasterBridgeRpcResponse> {
			if (closed) {
				throw new DirectUpgradeTransportError(
					"direct_transport_lost",
					"Direct HTTP transport is closed",
					{ demotedToFallback: true },
				);
			}
			const controller = new AbortController();
			activeControllers.add(controller);

			let externalAbortHandler: (() => void) | undefined;
			if (req.signal) {
				if (req.signal.aborted) {
					activeControllers.delete(controller);
					throw new DirectUpgradeTransportError(
						"aborted",
						"Request aborted before send",
					);
				}
				externalAbortHandler = () => controller.abort();
				req.signal.addEventListener("abort", externalAbortHandler, {
					once: true,
				});
			}

			let timedOut = false;
			const timer = setTimeout(() => {
				timedOut = true;
				controller.abort();
			}, opts.requestTimeoutMs);

			try {
				const relPath = req.path.startsWith("/") ? req.path : `/${req.path}`;
				const headers: Record<string, string> = {
					Accept: "application/json",
					...(req.headers ?? {}),
				};
				const token = opts.getBearerToken();
				if (token && !headers.Authorization && !headers.authorization) {
					headers.Authorization = `Bearer ${token}`;
				}
				let body: BodyInit | undefined;
				if (req.body !== undefined) {
					if (req.body instanceof Uint8Array) {
						if (!headers["Content-Type"] && !headers["content-type"]) {
							headers["Content-Type"] = "application/octet-stream";
						}
						body = toArrayBuffer(req.body);
					} else if (typeof req.body === "string") {
						body = req.body;
					} else {
						if (!headers["Content-Type"] && !headers["content-type"]) {
							headers["Content-Type"] = "application/json";
						}
						body = JSON.stringify(req.body);
					}
				}

				const res = await opts.fetchImpl(`${opts.baseUrl}${relPath}`, {
					method: req.method,
					headers,
					body,
					signal: controller.signal,
				});
				const parsedBody = await res.json().catch(() => undefined);
				return {
					status: res.status,
					body: parsedBody,
				};
			} catch (err) {
				if (req.signal?.aborted && !timedOut) {
					throw new DirectUpgradeTransportError(
						"aborted",
						"Direct HTTP request aborted",
						{ cause: err },
					);
				}
				throw new DirectUpgradeTransportError(
					"direct_transport_lost",
					timedOut
						? "Direct HTTP request timed out"
						: "Direct HTTP transport network error",
					{ demotedToFallback: true, cause: err },
				);
			} finally {
				clearTimeout(timer);
				activeControllers.delete(controller);
				if (req.signal && externalAbortHandler) {
					req.signal.removeEventListener("abort", externalAbortHandler);
				}
			}
		},
		close(): void {
			closed = true;
			for (const controller of activeControllers) {
				try {
					controller.abort();
				} catch {
					// ignore
				}
			}
			activeControllers.clear();
		},
	};
}

// ---------------------------------------------------------------------------
// Direct WebRTC DataChannel Chunked RPC Sub-Transport
// ---------------------------------------------------------------------------

interface PendingDataChannelRpc {
	resolve: (res: MasterBridgeRpcResponse) => void;
	reject: (err: Error) => void;
	timer: ReturnType<typeof setTimeout>;
	cleanupAbort?: () => void;
	chunkedStatus?: number;
	chunkTotal?: number;
	receivedCount: number;
	totalBytes: number;
	chunks?: Array<Uint8Array | undefined>;
}

function createWebRtcDataChannelTransport(opts: {
	pc: RtcPeerConnectionLike;
	channel: RtcDataChannelLike;
	getBearerToken: () => string | null;
	requestTimeoutMs: number;
	maxChunkBytes: number;
	maxPayloadBytes: number;
	onTransportLost: () => void;
}): ActiveDirectTransport {
	let closed = false;
	const pending = new Map<string, PendingDataChannelRpc>();

	const failAllPending = (err: Error) => {
		for (const [id, entry] of pending.entries()) {
			clearTimeout(entry.timer);
			entry.cleanupAbort?.();
			entry.reject(err);
			pending.delete(id);
		}
	};

	const handleChannelLost = () => {
		if (closed) return;
		closed = true;
		failAllPending(
			new DirectUpgradeTransportError(
				"direct_transport_lost",
				"WebRTC DataChannel closed unexpectedly",
				{ demotedToFallback: true },
			),
		);
		opts.onTransportLost();
	};

	opts.channel.onclose = () => {
		handleChannelLost();
	};
	opts.channel.onerror = () => {
		handleChannelLost();
	};
	opts.pc.onconnectionstatechange = () => {
		const state = opts.pc.connectionState;
		if (state === "failed" || state === "disconnected" || state === "closed") {
			handleChannelLost();
		}
	};

	opts.channel.onmessage = (ev) => {
		const raw = typeof ev.data === "string" ? ev.data : "";
		if (!raw) return;
		let frame: Record<string, unknown>;
		try {
			const parsed = JSON.parse(raw) as unknown;
			if (!isPlainObject(parsed)) return;
			frame = parsed;
		} catch {
			return;
		}

		const requestId =
			typeof frame.requestId === "string"
				? frame.requestId
				: typeof frame.request_id === "string"
					? frame.request_id
					: "";
		if (!requestId) return;
		const entry = pending.get(requestId);
		if (!entry) return;

		if (frame.type === "rpc_response") {
			const status = typeof frame.status === "number" ? frame.status : 500;
			const bodyEncoding = frame.bodyEncoding;

			if (bodyEncoding === "chunked") {
				entry.chunkedStatus = status;
				return;
			}

			if (bodyEncoding === "base64" && typeof frame.body === "string") {
				const decoded = base64ToBytes(frame.body);
				if (!decoded) {
					entry.reject(
						new DirectUpgradeTransportError(
							"corrupt_chunk",
							"Corrupt base64 response over WebRTC DataChannel",
						),
					);
					return;
				}
				let body: unknown = decoded;
				try {
					body = JSON.parse(textDecoder.decode(decoded));
				} catch {
					// keep raw Uint8Array when not JSON
				}
				entry.resolve({ status, body });
				return;
			}

			entry.resolve({ status, body: frame.body });
			return;
		}

		if (frame.type === "rpc_response_chunk") {
			const chunkIndex = frame.chunk_index;
			const chunkTotal = frame.chunk_total;
			const dataBase64 = frame.dataBase64;

			if (
				typeof chunkIndex !== "number" ||
				typeof chunkTotal !== "number" ||
				!Number.isInteger(chunkIndex) ||
				!Number.isInteger(chunkTotal) ||
				chunkTotal <= 0 ||
				chunkIndex < 0 ||
				chunkIndex >= chunkTotal ||
				typeof dataBase64 !== "string"
			) {
				entry.reject(
					new DirectUpgradeTransportError(
						"corrupt_chunk",
						"Invalid chunk metadata over WebRTC DataChannel",
					),
				);
				return;
			}

			const decoded = base64ToBytes(dataBase64);
			if (!decoded || decoded.byteLength > opts.maxChunkBytes) {
				entry.reject(
					new DirectUpgradeTransportError(
						"corrupt_chunk",
						"Corrupt or oversized chunk over WebRTC DataChannel",
					),
				);
				return;
			}

			if (entry.chunkTotal === undefined) {
				entry.chunkTotal = chunkTotal;
				entry.chunks = new Array<Uint8Array | undefined>(chunkTotal);
			} else if (entry.chunkTotal !== chunkTotal || !entry.chunks) {
				entry.reject(
					new DirectUpgradeTransportError(
						"corrupt_chunk",
						"Inconsistent chunk_total over WebRTC DataChannel",
					),
				);
				return;
			}

			if (entry.chunks[chunkIndex] !== undefined) {
				entry.reject(
					new DirectUpgradeTransportError(
						"corrupt_chunk",
						"Duplicate chunk_index over WebRTC DataChannel",
					),
				);
				return;
			}

			entry.totalBytes += decoded.byteLength;
			if (entry.totalBytes > opts.maxPayloadBytes) {
				entry.reject(
					new DirectUpgradeTransportError(
						"payload_too_large",
						"Chunked response exceeds maximum payload bytes",
					),
				);
				return;
			}

			entry.chunks[chunkIndex] = decoded;
			entry.receivedCount += 1;

			if (frame.eof === true || entry.receivedCount === entry.chunkTotal) {
				if (entry.receivedCount !== entry.chunkTotal) {
					entry.reject(
						new DirectUpgradeTransportError(
							"corrupt_chunk",
							"Missing chunks on EOF over WebRTC DataChannel",
						),
					);
					return;
				}
				const combined = concatUint8Arrays(
					entry.chunks as Uint8Array[],
					entry.totalBytes,
				);
				let body: unknown = combined;
				try {
					body = JSON.parse(textDecoder.decode(combined));
				} catch {
					// keep raw bytes if non-JSON
				}
				entry.resolve({
					status: entry.chunkedStatus ?? 200,
					body,
				});
			}
		}
	};

	return {
		path: "webrtc_p2p",
		async request(
			req: MasterBridgeRpcRequest,
		): Promise<MasterBridgeRpcResponse> {
			if (closed || opts.channel.readyState !== "open") {
				throw new DirectUpgradeTransportError(
					"direct_transport_lost",
					"WebRTC DataChannel is not open",
					{ demotedToFallback: true },
				);
			}
			if (req.signal?.aborted) {
				throw new DirectUpgradeTransportError(
					"aborted",
					"WebRTC RPC request aborted",
				);
			}

			const requestId = generateRequestId();
			const token = opts.getBearerToken() ?? "";
			let rawBytes: Uint8Array | undefined;
			let isBinary = false;
			if (req.body !== undefined) {
				if (req.body instanceof Uint8Array) {
					rawBytes = req.body;
					isBinary = true;
				} else if (typeof req.body === "string") {
					rawBytes = textEncoder.encode(req.body);
				} else {
					rawBytes = textEncoder.encode(JSON.stringify(req.body));
				}
				if (rawBytes.byteLength > opts.maxPayloadBytes) {
					throw new DirectUpgradeTransportError(
						"payload_too_large",
						`WebRTC RPC body exceeds maximum size of ${opts.maxPayloadBytes} bytes`,
					);
				}
			}

			return new Promise<MasterBridgeRpcResponse>((resolve, reject) => {
				const entry: PendingDataChannelRpc = {
					resolve: (res) => {
						clearTimeout(entry.timer);
						entry.cleanupAbort?.();
						pending.delete(requestId);
						resolve(res);
					},
					reject: (err) => {
						clearTimeout(entry.timer);
						entry.cleanupAbort?.();
						pending.delete(requestId);
						reject(err);
					},
					timer: setTimeout(() => {
						entry.reject(
							new DirectUpgradeTransportError(
								"direct_transport_lost",
								`WebRTC RPC request ${requestId} timed out`,
								{ demotedToFallback: true },
							),
						);
					}, opts.requestTimeoutMs),
					receivedCount: 0,
					totalBytes: 0,
				};

				if (req.signal) {
					const onAbort = () => {
						entry.reject(
							new DirectUpgradeTransportError(
								"aborted",
								"WebRTC RPC request aborted",
							),
						);
					};
					req.signal.addEventListener("abort", onAbort, { once: true });
					entry.cleanupAbort = () =>
						req.signal?.removeEventListener("abort", onAbort);
				}

				pending.set(requestId, entry);

				try {
					const relPath = req.path.startsWith("/") ? req.path : `/${req.path}`;
					if (rawBytes && rawBytes.byteLength > opts.maxChunkBytes) {
						const totalChunks = Math.ceil(
							rawBytes.byteLength / opts.maxChunkBytes,
						);
						opts.channel.send(
							JSON.stringify({
								type: "rpc_request",
								requestId,
								token,
								method: req.method,
								path: relPath,
								...(req.headers ? { headers: req.headers } : {}),
								bodyEncoding: "chunked",
							}),
						);
						for (let i = 0; i < totalChunks; i++) {
							const slice = rawBytes.subarray(
								i * opts.maxChunkBytes,
								Math.min((i + 1) * opts.maxChunkBytes, rawBytes.byteLength),
							);
							opts.channel.send(
								JSON.stringify({
									type: "rpc_request_chunk",
									requestId,
									request_id: requestId,
									chunk_index: i,
									chunk_total: totalChunks,
									dataBase64: bytesToBase64(slice),
									eof: i === totalChunks - 1,
								}),
							);
						}
					} else if (rawBytes && isBinary) {
						opts.channel.send(
							JSON.stringify({
								type: "rpc_request",
								requestId,
								token,
								method: req.method,
								path: relPath,
								...(req.headers ? { headers: req.headers } : {}),
								body: bytesToBase64(rawBytes),
								bodyEncoding: "base64",
							}),
						);
					} else {
						opts.channel.send(
							JSON.stringify({
								type: "rpc_request",
								requestId,
								token,
								method: req.method,
								path: relPath,
								...(req.headers ? { headers: req.headers } : {}),
								...(req.body !== undefined
									? { body: req.body, bodyEncoding: "json" }
									: {}),
							}),
						);
					}
				} catch (err) {
					entry.reject(
						new DirectUpgradeTransportError(
							"direct_transport_lost",
							"Failed to send over WebRTC DataChannel",
							{ demotedToFallback: true, cause: err },
						),
					);
				}
			});
		},
		close(): void {
			if (closed) return;
			closed = true;
			opts.channel.onopen = null;
			opts.channel.onmessage = null;
			opts.channel.onclose = null;
			opts.channel.onerror = null;
			opts.pc.onicecandidate = null;
			opts.pc.onconnectionstatechange = null;
			failAllPending(
				new DirectUpgradeTransportError(
					"closed",
					"WebRTC direct transport closed",
				),
			);
			try {
				opts.channel.close();
			} catch {
				// ignore
			}
			try {
				opts.pc.close();
			} catch {
				// ignore
			}
		},
	};
}

// ---------------------------------------------------------------------------
// DirectUpgradeTransport
// ---------------------------------------------------------------------------

export class DirectUpgradeTransport implements MasterBridgeRpcTransport {
	private bridgeId: string;
	private bridgePublicKey?: string;
	private masterEpoch: number;
	private readonly relayTransport: MasterBridgeRpcTransport;
	private readonly bearerToken?: string | null;
	private readonly getBearerTokenFn?: () => string | null;
	private candidates: DirectCandidate[];
	private readonly webrtcConfig?: DirectUpgradeWebRtcConfig;
	private readonly fetchImpl: typeof fetch;
	private readonly verifyChallengeFn: VerifyDirectChallengeFn;
	private readonly mobilePolicyOverride?: MobileBridgeTransportPolicy;
	private readonly lanProbeTimeoutMs: number;
	private readonly upgradeTimeoutMs: number;
	private readonly maxClockSkewMs: number;
	private readonly directRequestTimeoutMs: number;
	private readonly now: () => number;
	private readonly onTelemetryChange?: (
		telemetry: DirectUpgradeTelemetry,
	) => void;

	private activeDirect: ActiveDirectTransport | null = null;
	private activeDirectUrl: string | null = null;
	private upgradeGeneration = 0;
	private upgradeInFlight: Promise<DirectUpgradeTelemetry> | null = null;
	private closed = false;

	private telemetry: DirectUpgradeTelemetry = {
		activePath: "wss_relay_fallback",
		directUpgraded: false,
		relayBytesSaved: 0,
		directRequests: 0,
		relayFallbackRequests: 0,
	};

	constructor(options: DirectUpgradeTransportOptions) {
		this.bridgeId = options.bridgeId.trim();
		this.bridgePublicKey = options.bridgePublicKey?.trim() || undefined;
		this.masterEpoch = options.masterEpoch ?? 0;
		this.relayTransport = options.relayTransport;
		this.bearerToken = options.bearerToken;
		this.getBearerTokenFn = options.getBearerToken;
		this.candidates = [...(options.candidates ?? [])];
		this.webrtcConfig = options.webrtc;
		this.fetchImpl = options.fetchImpl ?? fetch;
		this.verifyChallengeFn =
			options.verifyChallenge ?? verifyEd25519DirectChallenge;
		this.mobilePolicyOverride = options.mobilePolicy;
		this.lanProbeTimeoutMs = Math.max(
			50,
			options.lanProbeTimeoutMs ?? DEFAULT_LAN_PROBE_TIMEOUT_MS,
		);
		this.upgradeTimeoutMs = Math.max(
			100,
			options.upgradeTimeoutMs ?? DEFAULT_UPGRADE_TIMEOUT_MS,
		);
		this.maxClockSkewMs = Math.max(
			1_000,
			options.maxClockSkewMs ?? DEFAULT_CHALLENGE_MAX_CLOCK_SKEW_MS,
		);
		this.directRequestTimeoutMs = Math.max(
			500,
			options.directRequestTimeoutMs ?? DEFAULT_DIRECT_REQUEST_TIMEOUT_MS,
		);
		this.now = options.now ?? (() => Date.now());
		this.onTelemetryChange = options.onTelemetryChange;
	}

	getBridgeId(): string {
		return this.bridgeId;
	}

	getMasterEpoch(): number {
		return this.masterEpoch;
	}

	getActiveDirectUrl(): string | null {
		return this.activeDirectUrl;
	}

	getTelemetry(): DirectUpgradeTelemetry {
		return { ...this.telemetry };
	}

	setCandidates(candidates: DirectCandidate[]): void {
		this.candidates = [...candidates];
	}

	private resolveBearerToken(): string | null {
		if (this.getBearerTokenFn) {
			return this.getBearerTokenFn();
		}
		return this.bearerToken ?? null;
	}

	private resolveMobilePolicy(): MobileBridgeTransportPolicy {
		return this.mobilePolicyOverride ?? getMobileBridgeTransportPolicy();
	}

	private emitTelemetry(): void {
		this.onTelemetryChange?.(this.getTelemetry());
	}

	private closeActiveDirect(): void {
		if (this.activeDirect) {
			const prev = this.activeDirect;
			this.activeDirect = null;
			this.activeDirectUrl = null;
			try {
				prev.close();
			} catch {
				// ignore
			}
		}
	}

	private demoteToFallback(reason: string): void {
		this.closeActiveDirect();
		this.telemetry = {
			...this.telemetry,
			activePath: "wss_relay_fallback",
			directUpgraded: false,
			upgradedAt: undefined,
			fallbackReason: reason,
		};
		this.emitTelemetry();
	}

	/**
	 * Executes an RPC request without cold-start blocking:
	 * - While upgrading or on fallback -> routes immediately via `relayTransport`.
	 * - Once upgraded -> routes via active direct transport and tracks `relayBytesSaved`.
	 * - If the active direct transport drops mid-session -> atomically demotes to
	 *   `wss_relay_fallback`, retries idempotent `GET` transparently, and surfaces
	 *   non-idempotent errors (`POST`/`DELETE`) without duplicating mutations.
	 */
	async request(
		req: MasterBridgeRpcRequest,
	): Promise<MasterBridgeRpcResponse> {
		if (this.closed) {
			throw new DirectUpgradeTransportError(
				"closed",
				"DirectUpgradeTransport is closed",
			);
		}

		const direct = this.activeDirect;
		if (this.telemetry.directUpgraded && direct) {
			try {
				const res = await direct.request(req);
				const saved = estimateRequestBytes(req) + estimateResponseBytes(res);
				this.telemetry = {
					...this.telemetry,
					directRequests: this.telemetry.directRequests + 1,
					relayBytesSaved: this.telemetry.relayBytesSaved + saved,
				};
				this.emitTelemetry();
				return res;
			} catch (err) {
				if (
					(err instanceof DirectUpgradeTransportError &&
						err.code === "aborted") ||
					isAbortError(err)
				) {
					throw err;
				}
				// Transport/network failure -> atomically demote to WSS relay fallback
				if (this.activeDirect === direct) {
					this.demoteToFallback("direct_transport_lost");
				}
				if (req.method === "GET") {
					return this.executeViaRelay(req);
				}
				if (err instanceof DirectUpgradeTransportError) {
					throw err;
				}
				throw new DirectUpgradeTransportError(
					"direct_transport_lost",
					"Direct transport lost during non-idempotent request; demoted to WSS relay fallback",
					{ demotedToFallback: true, cause: err },
				);
			}
		}

		return this.executeViaRelay(req);
	}

	private async executeViaRelay(
		req: MasterBridgeRpcRequest,
	): Promise<MasterBridgeRpcResponse> {
		this.telemetry = {
			...this.telemetry,
			relayFallbackRequests: this.telemetry.relayFallbackRequests + 1,
		};
		this.emitTelemetry();
		return this.relayTransport.request(req);
	}

	/**
	 * Runs the strict-priority background upgrade ladder bounded by `upgradeTimeoutMs`:
	 *   1. `lan_direct` (<= lanProbeTimeoutMs = 600ms)
	 *   2. `webrtc_p2p` (signaling-only RTCPeerConnection + DataChannel)
	 *   3. `tailscale_direct` (100.64.0.0/10 verified candidate)
	 *   4. `wss_relay_fallback` (records `fallbackReason`)
	 */
	async attemptDirectUpgrade(
		overrideCandidates?: DirectCandidate[],
	): Promise<DirectUpgradeTelemetry> {
		if (this.closed) {
			return this.getTelemetry();
		}
		if (overrideCandidates) {
			this.candidates = [...overrideCandidates];
		}
		if (this.upgradeInFlight) {
			return this.upgradeInFlight;
		}

		const generation = ++this.upgradeGeneration;
		const runPromise = this.runUpgradeLadder(generation).finally(() => {
			if (this.upgradeInFlight === runPromise) {
				this.upgradeInFlight = null;
			}
		});
		this.upgradeInFlight = runPromise;
		return runPromise;
	}

	/**
	 * Closes stale direct transports on Master handover, resets cleanly to
	 * `wss_relay_fallback`, updates target `bridgeId`/`masterEpoch`, and initiates
	 * a fresh direct upgrade for the new Master.
	 */
	handleMasterChanged(
		newMasterBridgeId: string,
		newMasterEpoch: number,
		opts?: {
			candidates?: DirectCandidate[];
			bridgePublicKey?: string;
		},
	): Promise<DirectUpgradeTelemetry> {
		this.upgradeGeneration += 1;
		this.upgradeInFlight = null;
		this.closeActiveDirect();

		this.bridgeId = newMasterBridgeId.trim();
		this.masterEpoch = newMasterEpoch;
		if (opts?.candidates !== undefined) {
			this.candidates = [...opts.candidates];
		}
		if (opts?.bridgePublicKey !== undefined) {
			this.bridgePublicKey = opts.bridgePublicKey.trim() || undefined;
		}

		this.telemetry = {
			...this.telemetry,
			activePath: "wss_relay_fallback",
			directUpgraded: false,
			upgradedAt: undefined,
			fallbackReason: "master_changed",
		};
		this.emitTelemetry();

		if (this.closed) {
			return Promise.resolve(this.getTelemetry());
		}
		return this.attemptDirectUpgrade();
	}

	close(): void {
		this.closed = true;
		this.upgradeGeneration += 1;
		this.upgradeInFlight = null;
		this.closeActiveDirect();
	}

	private isGenerationCurrent(generation: number): boolean {
		return !this.closed && this.upgradeGeneration === generation;
	}

	private async runUpgradeLadder(
		generation: number,
	): Promise<DirectUpgradeTelemetry> {
		const startMs = this.now();
		const deadlineMs = startMs + this.upgradeTimeoutMs;
		const policy = this.resolveMobilePolicy();

		const sortedLan = this.candidates
			.filter((c) => c.kind === "lan")
			.sort((a, b) => a.priority - b.priority);
		const sortedTailscale = this.candidates
			.filter((c) => c.kind === "tailscale")
			.sort((a, b) => a.priority - b.priority);

		const failureReasons: string[] = [];

		// 1. Priority 1: LAN Direct (<= lanProbeTimeoutMs)
		if (sortedLan.length > 0) {
			const lanBudget = Math.min(
				this.lanProbeTimeoutMs,
				Math.max(1, deadlineMs - this.now()),
			);
			const lanResult = await this.probeCandidates(
				sortedLan,
				policy,
				lanBudget,
				generation,
			);
			if (!this.isGenerationCurrent(generation)) {
				return this.getTelemetry();
			}
			if (lanResult.ok) {
				this.promoteDirectTransport(
					createDirectHttpTransport({
						path: "lan_direct",
						baseUrl: lanResult.url,
						fetchImpl: this.fetchImpl,
						getBearerToken: () => this.resolveBearerToken(),
						requestTimeoutMs: this.directRequestTimeoutMs,
					}),
					lanResult.url,
					startMs,
				);
				return this.getTelemetry();
			}
			if (lanResult.reason) {
				failureReasons.push(lanResult.reason);
			}
		}

		// 2 & 3. Priority 2: WebRTC P2P, Priority 3: Tailscale Direct
		// Run Tailscale probe in parallel with WebRTC when both exist so Tailscale
		// still succeeds inside `upgradeTimeoutMs` if WebRTC fails/times out, while
		// strictly preferring `webrtc_p2p` whenever WebRTC succeeds.
		const remainingAfterLan = deadlineMs - this.now();
		if (remainingAfterLan <= 0) {
			this.recordFallback(
				failureReasons[0] ?? "upgrade_timeout",
				startMs,
				generation,
			);
			return this.getTelemetry();
		}

		const hasWebRtc = Boolean(
			this.webrtcConfig && this.webrtcConfig.enabled !== false,
		);
		const hasTailscale = sortedTailscale.length > 0;

		const tailscalePromise = hasTailscale
			? this.probeCandidates(
					sortedTailscale,
					policy,
					remainingAfterLan,
					generation,
				)
			: null;

		if (hasWebRtc && this.webrtcConfig) {
			const webrtcBudget = hasTailscale
				? Math.max(100, Math.min(remainingAfterLan, Math.floor(remainingAfterLan * 0.75)))
				: remainingAfterLan;
			const webrtcResult = await this.attemptWebRtcUpgrade(
				this.webrtcConfig,
				webrtcBudget,
				generation,
			);
			if (!this.isGenerationCurrent(generation)) {
				if (webrtcResult.ok) {
					webrtcResult.transport.close();
				}
				return this.getTelemetry();
			}
			if (webrtcResult.ok) {
				this.promoteDirectTransport(webrtcResult.transport, null, startMs);
				return this.getTelemetry();
			}
			if (webrtcResult.reason) {
				failureReasons.push(webrtcResult.reason);
			}
		}

		if (tailscalePromise) {
			const tsResult = await tailscalePromise;
			if (!this.isGenerationCurrent(generation)) {
				return this.getTelemetry();
			}
			if (tsResult.ok) {
				this.promoteDirectTransport(
					createDirectHttpTransport({
						path: "tailscale_direct",
						baseUrl: tsResult.url,
						fetchImpl: this.fetchImpl,
						getBearerToken: () => this.resolveBearerToken(),
						requestTimeoutMs: this.directRequestTimeoutMs,
					}),
					tsResult.url,
					startMs,
				);
				return this.getTelemetry();
			}
			if (tsResult.reason) {
				failureReasons.push(tsResult.reason);
			}
		}

		// 4. Priority 4: WSS Relay Fallback
		const fallbackReason =
			failureReasons.length > 0
				? failureReasons[0]
				: "no_direct_candidates";
		this.recordFallback(fallbackReason, startMs, generation);
		return this.getTelemetry();
	}

	private promoteDirectTransport(
		transport: ActiveDirectTransport,
		directUrl: string | null,
		startMs: number,
	): void {
		this.closeActiveDirect();
		const nowMs = this.now();
		this.activeDirect = transport;
		this.activeDirectUrl = directUrl;
		this.telemetry = {
			...this.telemetry,
			activePath: transport.path,
			directUpgraded: true,
			upgradedAt: nowMs,
			lastProbeMs: Math.max(0, nowMs - startMs),
			fallbackReason: undefined,
		};
		this.emitTelemetry();
	}

	private recordFallback(
		reason: string,
		startMs: number,
		generation: number,
	): void {
		if (!this.isGenerationCurrent(generation)) return;
		this.closeActiveDirect();
		const nowMs = this.now();
		this.telemetry = {
			...this.telemetry,
			activePath: "wss_relay_fallback",
			directUpgraded: false,
			upgradedAt: undefined,
			lastProbeMs: Math.max(0, nowMs - startMs),
			fallbackReason: reason,
		};
		this.emitTelemetry();
	}

	private async probeCandidates(
		candidates: DirectCandidate[],
		policy: MobileBridgeTransportPolicy,
		timeoutMs: number,
		generation: number,
	): Promise<{ ok: true; url: string } | { ok: false; reason: string }> {
		const validCandidates: Array<{ candidate: DirectCandidate; url: string }> =
			[];
		let firstRejectReason: string | null = null;

		for (const candidate of candidates) {
			const check = validateDirectCandidateUrl(candidate, policy);
			if (check.ok) {
				validCandidates.push({ candidate, url: check.url });
			} else if (!firstRejectReason) {
				firstRejectReason = check.reason;
			}
		}

		if (validCandidates.length === 0) {
			return {
				ok: false,
				reason: firstRejectReason ?? "no_valid_candidates",
			};
		}

		// Probe candidates in parallel bounded by `timeoutMs`, then pick the highest
		// priority (lowest `priority` number) candidate that passed Ed25519 verification.
		const probeResults = await Promise.all(
			validCandidates.map(async ({ candidate, url }) => {
				const res = await this.probeSingleCandidate(
					url,
					timeoutMs,
					generation,
				);
				return { candidate, url, res };
			}),
		);

		probeResults.sort(
			(a, b) => a.candidate.priority - b.candidate.priority,
		);
		for (const item of probeResults) {
			if (item.res.ok) {
				return { ok: true, url: item.url };
			}
		}

		let reason: string | undefined;
		for (const item of probeResults) {
			if (!item.res.ok && item.res.reason) {
				reason = item.res.reason;
				break;
			}
		}
		return { ok: false, reason: reason ?? firstRejectReason ?? "probe_failed" };
	}

	private async probeSingleCandidate(
		normalizedUrl: string,
		timeoutMs: number,
		generation: number,
	): Promise<{ ok: true } | { ok: false; reason: string }> {
		const nonce = generateChallengeNonce();
		const controller = new AbortController();
		let timedOut = false;
		const timer = setTimeout(() => {
			timedOut = true;
			controller.abort();
		}, Math.max(1, timeoutMs));

		try {
			const headers: Record<string, string> = {
				"Content-Type": "application/json",
				Accept: "application/json",
			};
			const token = this.resolveBearerToken();
			if (token) {
				headers.Authorization = `Bearer ${token}`;
			}
			const res = await this.fetchImpl(`${normalizedUrl}/v1/direct/challenge`, {
				method: "POST",
				headers,
				body: JSON.stringify({
					nonce,
				}),
				signal: controller.signal,
			});

			if (!this.isGenerationCurrent(generation)) {
				return { ok: false, reason: "stale_generation" };
			}
			if (res.status < 200 || res.status >= 300) {
				return { ok: false, reason: `challenge_http_${res.status}` };
			}
			const parsed = await res.json().catch(() => null);
			if (!isPlainObject(parsed)) {
				return { ok: false, reason: "challenge_invalid_json" };
			}

			const bridgeId = parsed.bridgeId;
			const respNonce = parsed.nonce;
			const ts = parsed.ts;
			const signature = parsed.signature;
			const publicKey =
				typeof parsed.publicKey === "string" ? parsed.publicKey : undefined;
			const signatureAlg =
				typeof parsed.signatureAlg === "string"
					? parsed.signatureAlg
					: undefined;
			const alg = typeof parsed.alg === "string" ? parsed.alg : undefined;

			if (
				typeof bridgeId !== "string" ||
				typeof respNonce !== "string" ||
				typeof ts !== "number" ||
				!Number.isFinite(ts) ||
				typeof signature !== "string"
			) {
				return { ok: false, reason: "challenge_malformed_response" };
			}

			const nowMs = this.now();
			if (bridgeId !== this.bridgeId || respNonce !== nonce) {
				return { ok: false, reason: "challenge_identity_mismatch" };
			}
			if (Math.abs(nowMs - ts) > this.maxClockSkewMs) {
				return { ok: false, reason: "challenge_timestamp_skew" };
			}

			let verified = false;
			try {
				verified =
					(await this.verifyChallengeFn({
						expectedBridgeId: this.bridgeId,
						expectedPublicKey: this.bridgePublicKey,
						nonce,
						response: {
							bridgeId,
							nonce: respNonce,
							ts,
							signature,
							...(publicKey ? { publicKey } : {}),
							...(signatureAlg ? { signatureAlg } : {}),
							...(alg ? { alg } : {}),
						},
						nowMs,
					})) === true;
			} catch {
				verified = false;
			}

			if (!verified) {
				return { ok: false, reason: "ed25519_verification_failed" };
			}
			return { ok: true };
		} catch {
			return {
				ok: false,
				reason: timedOut ? "probe_timeout" : "probe_network_error",
			};
		} finally {
			clearTimeout(timer);
		}
	}

	private async attemptWebRtcUpgrade(
		config: DirectUpgradeWebRtcConfig,
		timeoutMs: number,
		generation: number,
	): Promise<
		| { ok: true; transport: ActiveDirectTransport }
		| { ok: false; reason: string }
	> {
		const factory =
			config.peerConnectionFactory ??
			(typeof globalThis.RTCPeerConnection === "function"
				? (rtcConfig?: RTCConfiguration) =>
						new globalThis.RTCPeerConnection(
							rtcConfig,
						) as unknown as RtcPeerConnectionLike
				: null);

		if (!factory) {
			return { ok: false, reason: "webrtc_unavailable" };
		}

		const expectedBridgeId = this.bridgeId;
		const sessionId = generateChallengeNonce().slice(0, 16);
		let pc: RtcPeerConnectionLike;
		try {
			pc = factory(
				config.iceServers ? { iceServers: config.iceServers } : undefined,
			);
		} catch {
			return { ok: false, reason: "webrtc_init_failed" };
		}

		let channel: RtcDataChannelLike;
		try {
			channel = pc.createDataChannel(config.dataChannelLabel ?? "naia-rpc", {
				ordered: true,
			});
		} catch {
			try {
				pc.close();
			} catch {
				// ignore
			}
			return { ok: false, reason: "webrtc_datachannel_failed" };
		}

		let unsubscribeSignal: (() => void) | void;
		let remoteDescSet = false;
		const queuedIce: RTCIceCandidateInit[] = [];

		return new Promise<
			| { ok: true; transport: ActiveDirectTransport }
			| { ok: false; reason: string }
		>((resolve) => {
			let settled = false;

			const cleanupPending = (closePc: boolean) => {
				clearTimeout(timer);
				if (typeof unsubscribeSignal === "function") {
					try {
						unsubscribeSignal();
					} catch {
						// ignore
					}
					unsubscribeSignal = undefined;
				}
				if (closePc) {
					channel.onopen = null;
					channel.onerror = null;
					channel.onclose = null;
					pc.onicecandidate = null;
					try {
						channel.close();
					} catch {
						// ignore
					}
					try {
						pc.close();
					} catch {
						// ignore
					}
				}
			};

			const fail = (reason: string) => {
				if (settled) return;
				settled = true;
				cleanupPending(true);
				resolve({ ok: false, reason });
			};

			const succeed = () => {
				if (settled) return;
				if (!this.isGenerationCurrent(generation)) {
					fail("stale_generation");
					return;
				}
				settled = true;
				cleanupPending(false);

				const transport = createWebRtcDataChannelTransport({
					pc,
					channel,
					getBearerToken: () => this.resolveBearerToken(),
					requestTimeoutMs:
						config.requestTimeoutMs ?? this.directRequestTimeoutMs,
					maxChunkBytes: Math.min(
						config.maxChunkBytes ?? MAX_DIRECT_RPC_CHUNK_BYTES,
						MAX_DIRECT_RPC_CHUNK_BYTES,
					),
					maxPayloadBytes: Math.min(
						config.maxPayloadBytes ?? MAX_DIRECT_RPC_PAYLOAD_BYTES,
						MAX_DIRECT_RPC_PAYLOAD_BYTES,
					),
					onTransportLost: () => {
						if (this.activeDirect === transport) {
							this.demoteToFallback("direct_transport_lost");
						}
					},
				});
				resolve({ ok: true, transport });
			};

			const timer = setTimeout(() => {
				fail("webrtc_timeout");
			}, Math.max(50, timeoutMs));

			channel.onopen = () => {
				succeed();
			};
			channel.onerror = () => {
				fail("webrtc_channel_error");
			};
			channel.onclose = () => {
				fail("webrtc_channel_closed");
			};

			pc.onicecandidate = (ev) => {
				if (settled || !ev?.candidate) return;
				const candidateInit: RTCIceCandidateInit =
					typeof (ev.candidate as RTCIceCandidate).toJSON === "function"
						? (ev.candidate as RTCIceCandidate).toJSON()
						: (ev.candidate as RTCIceCandidateInit);
				const candidateStr =
					typeof candidateInit.candidate === "string"
						? candidateInit.candidate
						: "";
				void Promise.resolve(
					config.sendSignal({
						type: "p2p_ice_candidate",
						bridgeId: expectedBridgeId,
						candidate: candidateStr,
						sdpMid: candidateInit.sdpMid ?? null,
						sdpMLineIndex: candidateInit.sdpMLineIndex ?? null,
						sessionId,
					}),
				).catch(() => {
					// Signaling ICE errors are non-fatal unless channel fails to open
				});
			};

			try {
				unsubscribeSignal = config.onSignal((signal) => {
					if (settled || !signal || signal.bridgeId !== expectedBridgeId) {
						return;
					}
					if (signal.sessionId && signal.sessionId !== sessionId) {
						return;
					}
					if (signal.type === "p2p_answer") {
						void pc
							.setRemoteDescription({ type: "answer", sdp: signal.sdp })
							.then(async () => {
								remoteDescSet = true;
								while (queuedIce.length > 0) {
									const next = queuedIce.shift();
									if (next) {
										await pc.addIceCandidate(next).catch(() => {});
									}
								}
							})
							.catch(() => {
								fail("webrtc_answer_failed");
							});
					} else if (signal.type === "p2p_ice_candidate") {
						const iceInit: RTCIceCandidateInit =
							typeof signal.candidate === "string"
								? {
										candidate: signal.candidate,
										sdpMid: signal.sdpMid ?? null,
										sdpMLineIndex: signal.sdpMLineIndex ?? null,
									}
								: signal.candidate;
						if (remoteDescSet) {
							void pc.addIceCandidate(iceInit).catch(() => {});
						} else {
							queuedIce.push(iceInit);
						}
					}
				});
			} catch {
				fail("webrtc_signaling_subscribe_failed");
				return;
			}

			// Initiate SDP offer
			void (async () => {
				try {
					const offer = await pc.createOffer();
					if (settled) return;
					await pc.setLocalDescription(offer);
					if (settled) return;
					if (!offer.sdp) {
						fail("webrtc_empty_offer");
						return;
					}
					await config.sendSignal({
						type: "p2p_offer",
						bridgeId: expectedBridgeId,
						sdp: offer.sdp,
						sessionId,
					});
					if (channel.readyState === "open") {
						succeed();
					}
				} catch {
					fail("webrtc_offer_failed");
				}
			})();
		});
	}
}
