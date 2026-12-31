import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { validateAdapterId } from "./adapter-registry.js";
import { type AdapterId, type ChatMessage, validateSessionId } from "./adapters.js";
import type { MasterHeartbeatAck, MasterFencedFrame, MasterChangedFrame, MasterReleaseFrame, MasterReleaseAckFrame } from "./master-lease.js";

export interface MasterHeartbeatFrame {
	type: "master_heartbeat";
	accountId: string;
	bridgeId: string;
	heartbeatSeq: number;
	masterEpoch: number;
}

export { DEFAULT_MASTER_LEASE_TTL_MS, MASTER_LEASE_RENEW_INTERVAL_MS, MASTER_LEASE_SAFETY_MARGIN_MS, SUSPEND_JUMP_THRESHOLD_MS } from "./master-lease.js";
export type { AccountMasterLease, MasterHeartbeatRequest, MasterHeartbeatAck, MasterFencedFrame, MasterChangedFrame, MasterReleaseFrame, MasterReleaseAckFrame, MasterEpochStore, MasterLeaseClientState } from "./master-lease.js";

interface MasterLeaseFields {
 accountId?: string; role?: string; takeover?: boolean; takeoverProof?: string;
 lastEpoch?: number; heartbeatSeq?: number; masterEpoch?: number; leaseTtlMs?: number; serverRemainingMs?: number;
}

/**
 * Maximum allowed relay frame size in UTF-8 bytes (1 MiB).
 */
export const MAX_RELAY_FRAME_BYTES = 1_048_576;

/**
 * Maximum allowed P2P signaling frame size in UTF-8 bytes (32 KiB).
 * Signaling-only control plane cap — bulk data MUST NEVER traverse signaling frames.
 */
export const MAX_P2P_SIGNALING_BYTES = 32 * 1024;

export const MAX_P2P_CANDIDATES = 16;
export const MAX_P2P_STUN_URLS = 8;

/**
 * Maximum raw payload bytes per RPC chunk frame (64 KiB).
 */
export const MAX_RPC_CHUNK_BYTES = 64 * 1024;

/**
 * Maximum total reassembled RPC payload bytes (16 MiB).
 */
export const MAX_RPC_PAYLOAD_BYTES = 16 * 1024 * 1024;

export const RELAY_PROTOCOL_VERSION = 1 as const;

export const BRIDGE_ID_RE = /^[a-zA-Z0-9_-]{4,64}$/;

/**
 * Supported bridge identity signature algorithms (crypto-agile; Ed25519 per v3.0 §2.2.2).
 */
export type BridgeSignatureAlg = "ed25519";
export const DEFAULT_BRIDGE_SIGNATURE_ALG: BridgeSignatureAlg = "ed25519";

export function isSupportedBridgeSignatureAlg(
	value: unknown,
): value is BridgeSignatureAlg {
	return value === "ed25519";
}

/**
 * Validates that an `rpc_request.path` is a safe relative path on the local bridge:
 * must start with `/`, must not start with `//` or `/\`, must not contain `\`,
 * and must not contain ASCII control characters (`0x00-0x1f`, `0x7f`). [R12-H1]
 */
export function isSafeRpcPath(value: unknown): value is string {
	if (typeof value !== "string" || value.trim().length === 0) return false;
	if (!value.startsWith("/")) return false;
	if (value.startsWith("//") || value.startsWith("/\\")) return false;
	if (value.includes("\\")) return false;
	// biome-ignore lint/suspicious/noControlCharactersInRegex: explicitly reject ASCII control chars
	if (/[\x00-\x1f\x7f]/.test(value)) return false;
	return true;
}

// ASN.1 SPKI DER prefix for 32-byte raw Ed25519 public key
const ED25519_SPKI_PREFIX = Buffer.from("302a300506032b6570032100", "hex");
const BASE64URL_RE = /^[A-Za-z0-9_-]+$/;
const BASE64_STRICT_RE = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;
const NONCE_HEX_RE = /^[0-9a-f]{32,128}$/i;
const P2P_SESSION_ID_RE = /^[a-zA-Z0-9._:-]{4,128}$/;
const STUN_URL_RE = /^stuns?:[a-zA-Z0-9.-]+(?::\d{1,5})?$/;
const STRICT_IPV4_OCTET_RE = /^(?:0|[1-9]\d{0,2})$/;

export type DirectCandidateKind = "lan" | "tailscale";

export interface DirectCandidate {
	kind: DirectCandidateKind;
	url: string;
	priority: number;
}

/**
 * Classifies a canonical dotted-quad IPv4 address for direct bridge upgrades:
 * - RFC1918 private LAN (`10.0.0.0/8`, `172.16.0.0/12`, `192.168.0.0/16`) -> `"lan"`
 * - CGNAT / Tailscale (`100.64.0.0/10`) -> `"tailscale"`
 * - Loopback, link-local, public, multicast, IPv6, or invalid -> `null`
 */
export function classifyDirectIp(ip: string): DirectCandidateKind | null {
	if (typeof ip !== "string" || ip.length < 7 || ip.length > 15) {
		return null;
	}
	const parts = ip.split(".");
	if (parts.length !== 4) return null;
	const octets: number[] = [];
	for (const part of parts) {
		if (!STRICT_IPV4_OCTET_RE.test(part)) return null;
		const n = Number(part);
		if (!Number.isInteger(n) || n < 0 || n > 255) return null;
		octets.push(n);
	}
	const [a, b] = octets;
	// RFC1918 LAN
	if (a === 10) return "lan";
	if (a === 172 && b >= 16 && b <= 31) return "lan";
	if (a === 192 && b === 168) return "lan";
	// CGNAT 100.64.0.0/10 (Tailscale)
	if (a === 100 && b >= 64 && b <= 127) return "tailscale";
	return null;
}

/**
 * Validates a direct-upgrade candidate URL strictly:
 * - Only `http:` or `https:` schemes
 * - Zero embedded credentials, query string, fragment, backslashes, or non-root path
 * - Canonical IPv4 host matching RFC1918 (`"lan"`) or CGNAT (`"tailscale"`)
 * - If `expectedKind` is provided, the IP classification must match it exactly
 */
export function validateDirectCandidateUrl(
	rawUrl: unknown,
	expectedKind?: DirectCandidateKind,
): { ok: true; kind: DirectCandidateKind; url: string } | { ok: false; message: string } {
	if (typeof rawUrl !== "string" || rawUrl.length === 0 || rawUrl.length > 256) {
		return { ok: false, message: "Candidate URL must be a non-empty string (<= 256 chars)" };
	}
	// biome-ignore lint/suspicious/noControlCharactersInRegex: explicitly reject ASCII control chars and whitespace
	if (/[\x00-\x20\x7f]/.test(rawUrl)) {
		return { ok: false, message: "Candidate URL must not contain whitespace or control characters" };
	}
	if (rawUrl.includes("@") || rawUrl.includes("?") || rawUrl.includes("#") || rawUrl.includes("\\")) {
		return { ok: false, message: "Candidate URL must not contain credentials, query, fragment, or backslashes" };
	}
	let parsed: URL;
	try {
		parsed = new URL(rawUrl);
	} catch {
		return { ok: false, message: "Candidate URL is malformed" };
	}
	if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
		return { ok: false, message: "Candidate URL protocol must be http: or https:" };
	}
	if (parsed.username !== "" || parsed.password !== "") {
		return { ok: false, message: "Candidate URL must not contain embedded credentials" };
	}
	if (parsed.search !== "" || parsed.hash !== "") {
		return { ok: false, message: "Candidate URL must not contain query or fragment" };
	}
	if (parsed.pathname !== "/" && parsed.pathname !== "") {
		return { ok: false, message: "Candidate URL must not contain a path" };
	}

	const rawAuthority = rawUrl.slice(`${parsed.protocol}//`.length).replace(/\/$/, "");
	const defaultPort = parsed.protocol === "https:" ? "443" : "80";
	const canonicalAuthority = parsed.port ? `${parsed.hostname}:${parsed.port}` : parsed.hostname;
	const canonicalWithDefaultPort = `${parsed.hostname}:${defaultPort}`;
	if (rawAuthority !== canonicalAuthority && rawAuthority !== canonicalWithDefaultPort) {
		return { ok: false, message: "Candidate URL host must be a canonical IPv4 address" };
	}

	if (parsed.port !== "") {
		const portNum = Number(parsed.port);
		if (!Number.isInteger(portNum) || portNum < 1 || portNum > 65535) {
			return { ok: false, message: "Candidate URL port is out of range" };
		}
	}

	const kind = classifyDirectIp(parsed.hostname);
	if (!kind) {
		return { ok: false, message: "Candidate URL host must be a private LAN or Tailscale IPv4 address" };
	}
	if (expectedKind !== undefined && kind !== expectedKind) {
		return {
			ok: false,
			message: `Candidate URL host classification '${kind}' does not match declared kind '${expectedKind}'`,
		};
	}

	return {
		ok: true,
		kind,
		url: `${parsed.protocol}//${canonicalAuthority}`,
	};
}

export function validateDirectCandidate(value: unknown): value is DirectCandidate {
	if (!value || typeof value !== "object" || Array.isArray(value)) return false;
	const rec = value as Record<string, unknown>;
	if (rec.kind !== "lan" && rec.kind !== "tailscale") return false;
	if (
		typeof rec.priority !== "number" ||
		!Number.isFinite(rec.priority) ||
		rec.priority < 0 ||
		rec.priority > 10_000
	) {
		return false;
	}
	const urlCheck = validateDirectCandidateUrl(rec.url, rec.kind);
	return urlCheck.ok;
}

export function validateP2pSessionId(value: unknown): value is string {
	return typeof value === "string" && P2P_SESSION_ID_RE.test(value);
}

export function validateStunUrl(value: unknown): value is string {
	if (typeof value !== "string" || value.length === 0 || value.length > 256) {
		return false;
	}
	if (!STUN_URL_RE.test(value)) return false;
	const portMatch = value.match(/:(\d+)$/);
	if (portMatch) {
		const port = Number(portMatch[1]);
		if (!Number.isInteger(port) || port < 1 || port > 65535) return false;
	}
	return true;
}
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

export interface BridgeIdentity {
	readonly alg: BridgeSignatureAlg;
	readonly publicKey: string; // 32-byte raw Ed25519 public key, base64url (no padding)
	readonly privateKeyPem: string;
	readonly bridgeId: string;
}

export function decodeRawEd25519PublicKey(rawPublicKeyBase64Url: string): Buffer | null {
	if (
		typeof rawPublicKeyBase64Url !== "string" ||
		rawPublicKeyBase64Url.length < 40 ||
		rawPublicKeyBase64Url.length > 64 ||
		!BASE64URL_RE.test(rawPublicKeyBase64Url)
	) {
		return null;
	}
	const buf = Buffer.from(rawPublicKeyBase64Url, "base64url");
	if (buf.length !== 32) {
		return null;
	}
	return buf;
}

/**
 * Derives canonical deterministic bridgeId from a 32-byte raw Ed25519 public key
 * encoded as base64url (no padding): `"br_" + rfc4648LowercaseBase32(sha256(raw32)).slice(0, 16)`.
 */
export function deriveBridgeIdFromPublicKey(rawPublicKeyBase64Url: string): string {
	const raw = decodeRawEd25519PublicKey(rawPublicKeyBase64Url);
	if (!raw) {
		throw new Error("Invalid raw 32-byte Ed25519 base64url publicKey");
	}
	const digest = crypto.createHash("sha256").update(raw).digest();
	return `br_${rfc4648LowercaseBase32(digest).slice(0, 16)}`;
}

/**
 * Generates a fresh Ed25519 bridge identity and its deterministic `br_...` bridgeId.
 */
export function generateBridgeIdentity(): BridgeIdentity {
	const { publicKey, privateKey } = crypto.generateKeyPairSync("ed25519");
	const spkiDer = publicKey.export({ type: "spki", format: "der" }) as Buffer;
	if (
		spkiDer.length !== ED25519_SPKI_PREFIX.length + 32 ||
		!spkiDer.subarray(0, ED25519_SPKI_PREFIX.length).equals(ED25519_SPKI_PREFIX)
	) {
		throw new Error("Unexpected Ed25519 SPKI DER encoding");
	}
	const rawPub = spkiDer.subarray(ED25519_SPKI_PREFIX.length);
	const rawPubBase64Url = rawPub.toString("base64url");
	const privateKeyPem = privateKey.export({ type: "pkcs8", format: "pem" }).toString();
	return {
		alg: DEFAULT_BRIDGE_SIGNATURE_ALG,
		publicKey: rawPubBase64Url,
		privateKeyPem,
		bridgeId: deriveBridgeIdFromPublicKey(rawPubBase64Url),
	};
}

/**
 * Loads or creates a persistent Ed25519 bridge identity at `<stateDir>/identity.json` (0o600).
 */
export async function loadOrCreateBridgeIdentity(stateDir: string): Promise<BridgeIdentity> {
	const identityPath = path.join(stateDir, "identity.json");
	try {
		const raw = await fs.readFile(identityPath, "utf8");
		const parsed = JSON.parse(raw) as {
			alg?: unknown;
			publicKey?: unknown;
			privateKeyPem?: unknown;
		};
		if (
			parsed &&
			isSupportedBridgeSignatureAlg(parsed.alg) &&
			typeof parsed.publicKey === "string" &&
			typeof parsed.privateKeyPem === "string" &&
			decodeRawEd25519PublicKey(parsed.publicKey) !== null
		) {
			const bridgeId = deriveBridgeIdFromPublicKey(parsed.publicKey);
			// Quick self-check that privateKeyPem matches publicKey
			const testNonce = "00".repeat(16);
			const sig = signBridgeChallenge(parsed.privateKeyPem, bridgeId, testNonce, 1);
			if (verifyBridgeChallengeSignature(parsed.publicKey, bridgeId, testNonce, 1, sig, parsed.alg)) {
				return {
					alg: parsed.alg,
					publicKey: parsed.publicKey,
					privateKeyPem: parsed.privateKeyPem,
					bridgeId,
				};
			}
		}
	} catch {
		// Fall through to create new identity
	}

	const identity = generateBridgeIdentity();
	await fs.mkdir(stateDir, { recursive: true, mode: 0o700 });
	const tmpPath = path.join(
		stateDir,
		`.identity-${process.pid}-${crypto.randomBytes(6).toString("hex")}.tmp`,
	);
	await fs.writeFile(
		tmpPath,
		`${JSON.stringify(
			{
				version: 1,
				alg: identity.alg,
				bridgeId: identity.bridgeId,
				publicKey: identity.publicKey,
				privateKeyPem: identity.privateKeyPem,
			},
			null,
			2,
		)}\n`,
		{ encoding: "utf8", mode: 0o600 },
	);
	await fs.chmod(tmpPath, 0o600);
	await fs.rename(tmpPath, identityPath);
	return identity;
}

/**
 * Signs a relay bridge challenge: `ed25519Sign(privKey, bridgeId + ":" + nonce + ":" + ts)`.
 */
export function signBridgeChallenge(
	privateKeyPem: string,
	bridgeId: string,
	nonce: string,
	ts: number,
): string {
	const msg = Buffer.from(`${bridgeId}:${nonce}:${ts}`, "utf8");
	const sig = crypto.sign(null, msg, privateKeyPem);
	return sig.toString("base64url");
}

/**
 * Verifies a relay bridge challenge signature against a raw 32-byte base64url Ed25519 public key.
 */
export function verifyBridgeChallengeSignature(
	rawPublicKeyBase64Url: string,
	bridgeId: string,
	nonce: string,
	ts: number,
	signatureBase64Url: string,
	signatureAlg: BridgeSignatureAlg = DEFAULT_BRIDGE_SIGNATURE_ALG,
): boolean {
	if (!isSupportedBridgeSignatureAlg(signatureAlg)) {
		return false;
	}
	const rawPub = decodeRawEd25519PublicKey(rawPublicKeyBase64Url);
	if (!rawPub) return false;
	if (
		typeof signatureBase64Url !== "string" ||
		signatureBase64Url.length < 64 ||
		signatureBase64Url.length > 128 ||
		!BASE64URL_RE.test(signatureBase64Url)
	) {
		return false;
	}
	const sigBuf = Buffer.from(signatureBase64Url, "base64url");
	if (sigBuf.length !== 64) {
		return false;
	}
	try {
		const spkiDer = Buffer.concat([ED25519_SPKI_PREFIX, rawPub]);
		const keyObj = crypto.createPublicKey({ key: spkiDer, format: "der", type: "spki" });
		const msg = Buffer.from(`${bridgeId}:${nonce}:${ts}`, "utf8");
		return crypto.verify(null, msg, keyObj, sigBuf);
	} catch {
		return false;
	}
}

/**
 * Allowed pairing-code hash algorithms for `bridge_register` frames.
 * - `sha512` (128 hex chars): default per internal PQC/security policy.
 * - `sha256` (64 hex chars): accepted only for backward compatibility with legacy v1 bridges.
 */
export type PairingCodeHashAlg = "sha512" | "sha256";
export const DEFAULT_PAIRING_CODE_HASH_ALG: PairingCodeHashAlg = "sha512";

const SHA512_HEX_RE = /^[0-9a-f]{128}$/i;
const SHA256_HEX_RE = /^[0-9a-f]{64}$/i;

export function isSupportedPairingCodeHashAlg(
	value: unknown,
): value is PairingCodeHashAlg {
	return value === "sha512" || value === "sha256";
}

function isValidPairingCodeHash(
	hash: string,
	alg?: PairingCodeHashAlg,
): boolean {
	if (alg === "sha512") return SHA512_HEX_RE.test(hash);
	if (alg === "sha256") return SHA256_HEX_RE.test(hash);
	return SHA512_HEX_RE.test(hash) || SHA256_HEX_RE.test(hash);
}

function isValidRelayAdapter(adapter: unknown): adapter is AdapterId {
	return typeof adapter === "string" && validateAdapterId(adapter);
}

/**
 * [§3.2] Normalized keys that are strictly forbidden in any relay frame
 * to guarantee subscription OAuth tokens and SSH private keys are never
 * transmitted to or stored by the relay server.
 */
const DISALLOWED_CREDENTIAL_KEYS = new Set<string>([
	"oauthtoken",
	"refreshtoken",
	"sshprivatekey",
	"anthropicapikey",
	"openaiapikey",
	"googleoauthtoken",
	"googleapikey",
	"apikey",
	"privatekey",
	"accesstoken",
	"idtoken",
	"clientsecret",
	"subscriptiontoken",
]);

export class DisallowedCredentialFieldError extends Error {
	readonly code = "disallowed_credential_field" as const;
	readonly field: string;

	constructor(field: string) {
		super(
			`disallowed_credential_field: field '${field}' is forbidden in relay frames [§3.2]`,
		);
		this.name = "DisallowedCredentialFieldError";
		this.field = field;
	}
}

export interface BridgeChallengeFrame {
	type: "bridge_challenge";
	nonce: string;
	ts: number;
}

export interface BridgeRegisterFrame extends MasterLeaseFields {
	type: "bridge_register";
	bridgeId: string;
	pairingCodeHash: string;
	pairingCodeHashAlg?: PairingCodeHashAlg;
	protocolVersion: 1;
	publicKey?: string;
	signature?: string;
	signatureAlg?: BridgeSignatureAlg;
	nonce?: string;
	ts?: number;
	accountToken?: string;
	deviceName?: string;
	platform?: string;
	localUrls?: string[];
	autoRole?: boolean;
	autoStandbyOnConflict?: boolean;
}

export interface BridgeRegisteredFrame extends MasterLeaseFields {
	type: "bridge_registered";
	bridgeId: string;
	sessionId: string;
}

export interface BridgePairingUpdateFrame {
	type: "bridge_pairing_update";
	pairingCodeHash: string;
	pairingCodeHashAlg?: PairingCodeHashAlg;
}

export interface ClientPairFrame {
	type: "client_pair";
	bridgeId: string;
	code: string;
	accountToken?: string;
	deviceName?: string;
	platform?: "pc" | "mobile" | "web";
	authMode?: "code" | "account_verified";
	verifiedAccountId?: string;
	clientId?: string;
	clientIp?: string;
}

export interface ClientPairResultFrame {
	type: "client_pair_result";
	ok: boolean;
	token?: string;
	expiresAt?: number;
	errorCode?: string;
	status?: number;
	retryAfterMs?: number;
	clientId?: string;
}

export interface ChatStreamRequestFrame {
	type: "chat_stream_request";
	requestId: string;
	bearerToken: string;
	adapter: AdapterId;
	model?: string;
	target?: string;
	endpoint?: string;
	messages?: ChatMessage[];
	prompt?: string;
	cwd?: string;
	sessionId?: string;
	autoApprove?: boolean;
	memoryNamespace?: string;
	approvalToken?: string;
}

export interface ChatDeltaFrame {
	type: "chat_delta";
	requestId: string;
	text: string;
}

export interface ChatDoneFrame {
	type: "chat_done";
	requestId: string;
	sessionId?: string;
}

export interface ChatErrorFrame {
	type: "chat_error";
	requestId: string;
	code: string;
	message: string;
	retryable?: boolean;
}

export interface ChatAbortFrame {
	type: "chat_abort";
	requestId: string;
	bearerToken: string;
}

export type RpcBodyEncoding = "json" | "base64" | "chunked";

export interface RpcRequestFrame extends MasterLeaseFields {
	type: "rpc_request";
	requestId: string;
	token: string;
	method: string;
	path: string;
	headers?: Record<string, string>;
	body?: unknown;
	bodyEncoding?: RpcBodyEncoding;
	stream?: boolean;
}

export interface RpcRequestChunkFrame extends MasterLeaseFields {
	type: "rpc_request_chunk";
	requestId: string;
	request_id: string;
	chunk_index: number;
	chunk_total: number;
	dataBase64: string;
	eof?: boolean;
	sha256?: string;
}

export interface RpcResponseFrame extends MasterLeaseFields {
	type: "rpc_response";
	requestId: string;
	status: number;
	headers?: Record<string, string>;
	body?: unknown;
	bodyEncoding?: RpcBodyEncoding;
}

export interface RpcResponseChunkFrame extends MasterLeaseFields {
	type: "rpc_response_chunk";
	requestId: string;
	request_id: string;
	chunk_index: number;
	chunk_total: number;
	dataBase64: string;
	eof?: boolean;
	sha256?: string;
}

export type RpcStreamEventType =
	| "status"
	| "stderr"
	| "delta"
	| "tool"
	| "tool_call"
	| "tool_cancel"
	| "approval_request"
	| "done"
	| "error";

export interface RpcChunkFrame extends MasterLeaseFields {
	type: "rpc_chunk";
	requestId: string;
	event: RpcStreamEventType;
	data: unknown;
}

export interface RpcAbortFrame extends MasterLeaseFields {
	type: "rpc_abort";
	requestId: string;
	token: string;
}

export interface PingFrame {
	type: "ping";
	ts: number;
}

export interface PongFrame {
	type: "pong";
	ts: number;
}

export interface P2pCandidatesFrame {
	type: "p2p_candidates";
	sessionId: string;
	bridgeId: string;
	publicKey: string;
	alg: BridgeSignatureAlg;
	masterEpoch: number;
	candidates: DirectCandidate[];
	stunUrls?: string[];
}

export interface P2pOfferFrame {
	type: "p2p_offer";
	sessionId: string;
	bridgeId: string;
	sdp: string;
}

export interface P2pAnswerFrame {
	type: "p2p_answer";
	sessionId: string;
	bridgeId: string;
	sdp: string;
}

export interface P2pIceCandidateFrame {
	type: "p2p_ice_candidate";
	sessionId: string;
	bridgeId: string;
	candidate: string;
	sdpMid?: string | null;
	sdpMLineIndex?: number | null;
}

export interface P2pCloseFrame {
	type: "p2p_close";
	sessionId: string;
	bridgeId: string;
	reason?: string;
}

export type P2pSignalingFrame =
	| P2pCandidatesFrame
	| P2pOfferFrame
	| P2pAnswerFrame
	| P2pIceCandidateFrame
	| P2pCloseFrame;

export function isP2pSignalingFrame(frame: RelayFrame): frame is P2pSignalingFrame {
	return (
		frame.type === "p2p_candidates" ||
		frame.type === "p2p_offer" ||
		frame.type === "p2p_answer" ||
		frame.type === "p2p_ice_candidate" ||
		frame.type === "p2p_close"
	);
}

export type RelayFrame =
	| MasterHeartbeatFrame
	| MasterHeartbeatAck
	| MasterFencedFrame
	| MasterChangedFrame
	| MasterReleaseFrame
	| MasterReleaseAckFrame
	| BridgeChallengeFrame
	| BridgeRegisterFrame
	| BridgeRegisteredFrame
	| BridgePairingUpdateFrame
	| ClientPairFrame
	| ClientPairResultFrame
	| ChatStreamRequestFrame
	| ChatDeltaFrame
	| ChatDoneFrame
	| ChatErrorFrame
	| ChatAbortFrame
	| RpcRequestFrame
	| RpcRequestChunkFrame
	| RpcResponseFrame
	| RpcResponseChunkFrame
	| RpcChunkFrame
	| RpcAbortFrame
	| P2pCandidatesFrame
	| P2pOfferFrame
	| P2pAnswerFrame
	| P2pIceCandidateFrame
	| P2pCloseFrame
	| PingFrame
	| PongFrame;

export type RelayParseErrorCode =
	| "frame_too_large"
	| "signaling_frame_too_large"
	| "invalid_json"
	| "invalid_frame"
	| "disallowed_credential_field";

export type RelayParseResult =
	| { ok: true; frame: RelayFrame }
	| {
			ok: false;
			code: RelayParseErrorCode;
			message: string;
			requestId?: string;
	  };

export function validateBridgeId(value: unknown): value is string {
	return typeof value === "string" && BRIDGE_ID_RE.test(value);
}

export function hashPairingCode(
	code: string,
	alg: PairingCodeHashAlg = DEFAULT_PAIRING_CODE_HASH_ALG,
): string {
	if (!isSupportedPairingCodeHashAlg(alg)) {
		throw new Error(`Unsupported pairing code hash algorithm: ${String(alg)}`);
	}
	return crypto.createHash(alg).update(code, "utf8").digest("hex");
}

function normalizeFieldKey(key: string): string {
	return key.toLowerCase().replace(/[_-]/g, "");
}

/**
 * Recursively scans a payload for disallowed subscription/OAuth/SSH credential fields.
 * Returns the first offending key name or null if clean.
 */
export function findDisallowedCredentialField(
	payload: unknown,
	maxDepth = 16,
): string | null {
	if (maxDepth <= 0 || payload === null || typeof payload !== "object") {
		return null;
	}
	if (Array.isArray(payload)) {
		for (const item of payload) {
			const found = findDisallowedCredentialField(item, maxDepth - 1);
			if (found) return found;
		}
		return null;
	}
	const record = payload as Record<string, unknown>;
	for (const key of Object.keys(record)) {
		if (DISALLOWED_CREDENTIAL_KEYS.has(normalizeFieldKey(key))) {
			return key;
		}
		const found = findDisallowedCredentialField(record[key], maxDepth - 1);
		if (found) return found;
	}
	return null;
}

/**
 * [§3.2] Guard helper that throws `DisallowedCredentialFieldError` if any
 * forbidden OAuth token, API key, or SSH private key field is present.
 */
export function assertNoDisallowedCredentialFields(payload: unknown): void {
	const offending = findDisallowedCredentialField(payload);
	if (offending !== null) {
		throw new DisallowedCredentialFieldError(offending);
	}
}

function isNonEmptyString(value: unknown): value is string {
	return typeof value === "string" && value.length > 0;
}

function isOptionalString(value: unknown): value is string | undefined {
	return value === undefined || typeof value === "string";
}

function isStringRecord(value: unknown): value is Record<string, string> {
	if (value === null || typeof value !== "object" || Array.isArray(value)) {
		return false;
	}
	return Object.values(value as Record<string, unknown>).every((v) => typeof v === "string");
}

function isValidBodyEncoding(value: unknown): value is RpcBodyEncoding {
	return value === "json" || value === "base64" || value === "chunked";
}

function isValidRpcStreamEvent(value: unknown): value is RpcStreamEventType {
	return (
		value === "status" ||
		value === "stderr" ||
		value === "delta" ||
		value === "tool" ||
		value === "tool_call" ||
		value === "tool_cancel" ||
		value === "approval_request" ||
		value === "done" ||
		value === "error"
	);
}

function isValidMessages(value: unknown): value is ChatMessage[] {
	if (!Array.isArray(value)) return false;
	return value.every(
		(m) =>
			m !== null &&
			typeof m === "object" &&
			typeof (m as Record<string, unknown>).role === "string" &&
			typeof (m as Record<string, unknown>).content === "string",
	);
}

export function isValidStrictBase64(value: string): boolean {
	if (typeof value !== "string") return false;
	if (value.length === 0) return true;
	if (value.length % 4 !== 0) return false;
	return BASE64_STRICT_RE.test(value);
}

/**
 * Splits a binary/UTF-8 payload into `<= 64 KiB` RPC chunk frames.
 */
export function splitIntoRpcChunks<T extends "rpc_request_chunk" | "rpc_response_chunk">(
	requestId: string,
	data: Uint8Array | Buffer,
	type: T,
	options?: { chunkSize?: number; maxTotalBytes?: number },
): Array<T extends "rpc_request_chunk" ? RpcRequestChunkFrame : RpcResponseChunkFrame> {
	const chunkSize = Math.min(options?.chunkSize ?? MAX_RPC_CHUNK_BYTES, MAX_RPC_CHUNK_BYTES);
	const maxTotalBytes = options?.maxTotalBytes ?? MAX_RPC_PAYLOAD_BYTES;
	if (chunkSize <= 0) {
		throw new Error("chunkSize must be positive");
	}
	const buf = Buffer.isBuffer(data) ? data : Buffer.from(data.buffer, data.byteOffset, data.byteLength);
	if (buf.byteLength > maxTotalBytes) {
		throw new Error(`RPC payload exceeds maximum size of ${maxTotalBytes} bytes`);
	}
	const totalChunks = Math.max(1, Math.ceil(buf.byteLength / chunkSize));
	const frames: Array<RpcRequestChunkFrame | RpcResponseChunkFrame> = [];
	for (let i = 0; i < totalChunks; i++) {
		const slice = buf.subarray(i * chunkSize, (i + 1) * chunkSize);
		frames.push({
			type,
			requestId,
			request_id: requestId,
			chunk_index: i,
			chunk_total: totalChunks,
			dataBase64: slice.toString("base64"),
			eof: i === totalChunks - 1,
		});
	}
	return frames as Array<T extends "rpc_request_chunk" ? RpcRequestChunkFrame : RpcResponseChunkFrame>;
}

export type RpcChunkPushResult =
	| { ok: true; done: false }
	| { ok: true; done: true; data: Buffer }
	| { ok: false; status: 400 | 413; code: "corrupt_chunk" | "payload_too_large"; message: string };

interface PendingChunkBuffer {
	chunkTotal: number;
	receivedCount: number;
	totalBytes: number;
	chunks: Array<Buffer | undefined>;
	createdAt: number;
}

export interface RpcChunkReassemblerOptions {
	maxChunkBytes?: number;
	maxTotalBytes?: number;
}

/**
 * Fail-closed RPC chunk reassembler enforcing `<= 64 KiB` per chunk,
 * `<= 16 MiB` total payload, strict base64 decoding, exact index bounds,
 * no duplicates, and no missing chunks on EOF.
 */
export class RpcChunkReassembler {
	private readonly maxChunkBytes: number;
	private readonly maxTotalBytes: number;
	private readonly pending = new Map<string, PendingChunkBuffer>();

	constructor(options: RpcChunkReassemblerOptions = {}) {
		this.maxChunkBytes = Math.min(options.maxChunkBytes ?? MAX_RPC_CHUNK_BYTES, MAX_RPC_CHUNK_BYTES);
		this.maxTotalBytes = options.maxTotalBytes ?? MAX_RPC_PAYLOAD_BYTES;
	}

	abort(requestId: string): void {
		this.pending.delete(requestId);
	}

	clear(): void {
		this.pending.clear();
	}

	push(frame: RpcRequestChunkFrame | RpcResponseChunkFrame): RpcChunkPushResult {
		const requestId = frame.requestId || frame.request_id;
		if (!isNonEmptyString(requestId)) {
			return {
				ok: false,
				status: 400,
				code: "corrupt_chunk",
				message: "Missing request_id in RPC chunk",
			};
		}
		if (
			frame.request_id !== undefined &&
			frame.requestId !== undefined &&
			frame.request_id !== frame.requestId
		) {
			this.pending.delete(requestId);
			return {
				ok: false,
				status: 400,
				code: "corrupt_chunk",
				message: "Mismatched requestId and request_id in RPC chunk",
			};
		}

		const { chunk_index, chunk_total, dataBase64, eof, sha256 } = frame;
		if (
			!Number.isInteger(chunk_total) ||
			chunk_total <= 0 ||
			chunk_total > Math.ceil(this.maxTotalBytes / 1) ||
			!Number.isInteger(chunk_index) ||
			chunk_index < 0 ||
			chunk_index >= chunk_total
		) {
			this.pending.delete(requestId);
			return {
				ok: false,
				status: 400,
				code: "corrupt_chunk",
				message: `Invalid chunk_index (${String(chunk_index)}) / chunk_total (${String(chunk_total)})`,
			};
		}

		if (!isValidStrictBase64(dataBase64)) {
			this.pending.delete(requestId);
			return {
				ok: false,
				status: 400,
				code: "corrupt_chunk",
				message: "Corrupted base64 payload in RPC chunk",
			};
		}

		const decoded = Buffer.from(dataBase64, "base64");
		if (decoded.byteLength > this.maxChunkBytes) {
			this.pending.delete(requestId);
			return {
				ok: false,
				status: 400,
				code: "corrupt_chunk",
				message: `RPC chunk exceeds maximum chunk size of ${this.maxChunkBytes} bytes`,
			};
		}

		if (sha256 !== undefined) {
			const actualHash = crypto.createHash("sha256").update(decoded).digest("hex");
			if (actualHash !== sha256.toLowerCase()) {
				this.pending.delete(requestId);
				return {
					ok: false,
					status: 400,
					code: "corrupt_chunk",
					message: "RPC chunk sha256 integrity mismatch",
				};
			}
		}

		let state = this.pending.get(requestId);
		if (!state) {
			state = {
				chunkTotal: chunk_total,
				receivedCount: 0,
				totalBytes: 0,
				chunks: new Array<Buffer | undefined>(chunk_total),
				createdAt: Date.now(),
			};
			this.pending.set(requestId, state);
		} else if (state.chunkTotal !== chunk_total) {
			this.pending.delete(requestId);
			return {
				ok: false,
				status: 400,
				code: "corrupt_chunk",
				message: "Inconsistent chunk_total across RPC chunks",
			};
		}

		if (state.chunks[chunk_index] !== undefined) {
			this.pending.delete(requestId);
			return {
				ok: false,
				status: 400,
				code: "corrupt_chunk",
				message: `Duplicate chunk_index ${chunk_index}`,
			};
		}

		state.totalBytes += decoded.byteLength;
		if (state.totalBytes > this.maxTotalBytes) {
			this.pending.delete(requestId);
			return {
				ok: false,
				status: 413,
				code: "payload_too_large",
				message: `Reassembled RPC payload exceeds maximum size of ${this.maxTotalBytes} bytes`,
			};
		}

		state.chunks[chunk_index] = decoded;
		state.receivedCount += 1;

		if (eof === true && state.receivedCount < state.chunkTotal) {
			this.pending.delete(requestId);
			return {
				ok: false,
				status: 400,
				code: "corrupt_chunk",
				message: `EOF received with missing chunks (${state.receivedCount}/${state.chunkTotal})`,
			};
		}

		if (state.receivedCount === state.chunkTotal) {
			this.pending.delete(requestId);
			const ordered: Buffer[] = [];
			for (let i = 0; i < state.chunkTotal; i++) {
				const part = state.chunks[i];
				if (!part) {
					return {
						ok: false,
						status: 400,
						code: "corrupt_chunk",
						message: `Missing chunk at index ${i}`,
					};
				}
				ordered.push(part);
			}
			return { ok: true, done: true, data: Buffer.concat(ordered, state.totalBytes) };
		}

		return { ok: true, done: false };
	}
}

/**
 * Parses and validates a raw relay WebSocket message against the RelayFrame schema,
 * 1 MiB size cap, and §3.2 disallowed credential field guard.
 */
export function parseRelayFrame(
	raw: string | Buffer,
	maxBytes: number = MAX_RELAY_FRAME_BYTES,
): RelayParseResult {
	const byteLength = Buffer.isBuffer(raw)
		? raw.byteLength
		: Buffer.byteLength(raw, "utf8");
	if (byteLength > maxBytes) {
		return {
			ok: false,
			code: "frame_too_large",
			message: `Relay frame exceeds maximum size of ${maxBytes} bytes`,
		};
	}

	const text = Buffer.isBuffer(raw) ? raw.toString("utf8") : raw;
	let parsed: unknown;
	try {
		parsed = JSON.parse(text);
	} catch {
		return {
			ok: false,
			code: "invalid_json",
			message: "Relay frame is not valid JSON",
		};
	}

	if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
		return {
			ok: false,
			code: "invalid_frame",
			message: "Relay frame must be a JSON object",
		};
	}

	const obj = parsed as Record<string, unknown>;
	const requestId =
		typeof obj.requestId === "string" && obj.requestId.length > 0
			? obj.requestId
			: typeof obj.request_id === "string" && obj.request_id.length > 0
				? obj.request_id
				: undefined;

	try {
		assertNoDisallowedCredentialFields(obj);
	} catch (err) {
		return {
			ok: false,
			code: "disallowed_credential_field",
			message: err instanceof Error ? err.message : "disallowed_credential_field",
			requestId,
		};
	}

	const nonnegative = (v: unknown): v is number => typeof v === "number" && Number.isSafeInteger(v) && v >= 0;
	const account = (v: unknown): v is string => typeof v === "string" && v.length > 0 && v.length <= 128;
	const optional = (key: string, check: (v: unknown) => boolean) => obj[key] === undefined || check(obj[key]);
	const leaseFields = (keys: string[]) => Object.fromEntries(keys.filter(k => obj[k] !== undefined).map(k => [k, obj[k]])) as MasterLeaseFields;
	const validLeaseFields = (keys: string[], allowAutoRole = false) => keys.every(k => optional(k, k === "accountId" ? account : k === "role" ? v => v === "master" || v === "standby" || (allowAutoRole && v === "auto") : k === "takeover" ? v => typeof v === "boolean" : k === "takeoverProof" ? v => typeof v === "string" && v.length <= 512 : nonnegative));
	const invalidLease = () => ({ ok: false as const, code: "invalid_frame" as const, message: "Invalid master lease frame" });
	const registerKeys = ["accountId", "role", "takeover", "takeoverProof", "lastEpoch", "heartbeatSeq"];
	const registeredKeys = ["accountId", "role", "masterEpoch", "heartbeatSeq", "leaseTtlMs", "serverRemainingMs"];
	const type = obj.type;
	switch (type) {
		case "master_heartbeat":
		case "master_release":
		case "master_changed": {
			if (!account(obj.accountId) || !validateBridgeId(obj.bridgeId) || !nonnegative(obj.masterEpoch) || (type === "master_heartbeat" && !nonnegative(obj.heartbeatSeq))) return invalidLease();
			if (type === "master_heartbeat") return { ok: true, frame: { type, accountId: obj.accountId, bridgeId: obj.bridgeId, masterEpoch: obj.masterEpoch, heartbeatSeq: obj.heartbeatSeq as number } };
			return { ok: true, frame: { type, accountId: obj.accountId, bridgeId: obj.bridgeId, masterEpoch: obj.masterEpoch } };
		}
		case "heartbeat_ack": {
			if (!nonnegative(obj.heartbeatSeq) || !nonnegative(obj.masterEpoch) || !nonnegative(obj.leaseTtlMs) || !nonnegative(obj.serverRemainingMs)) return invalidLease();
			return { ok: true, frame: { type, heartbeatSeq: obj.heartbeatSeq, masterEpoch: obj.masterEpoch, leaseTtlMs: obj.leaseTtlMs, serverRemainingMs: obj.serverRemainingMs } };
		}
		case "master_fenced": {
			if (!nonnegative(obj.currentEpoch) || !isNonEmptyString(obj.reason)) return invalidLease();
			return { ok: true, frame: { type, currentEpoch: obj.currentEpoch, reason: obj.reason } };
		}
		case "master_release_ack": {
			if (!nonnegative(obj.masterEpoch)) return invalidLease();
			return { ok: true, frame: { type, masterEpoch: obj.masterEpoch } };
		}
		case "bridge_challenge": {
			if (
				typeof obj.nonce !== "string" ||
				!NONCE_HEX_RE.test(obj.nonce) ||
				typeof obj.ts !== "number" ||
				!Number.isFinite(obj.ts)
			) {
				return {
					ok: false,
					code: "invalid_frame",
					message: "Invalid bridge_challenge frame",
				};
			}
			return {
				ok: true,
				frame: {
					type: "bridge_challenge",
					nonce: obj.nonce,
					ts: obj.ts,
				},
			};
		}

		case "bridge_register": {
			if (!validLeaseFields(registerKeys, true)) return invalidLease();
			if (
				obj.accountToken !== undefined &&
				(typeof obj.accountToken !== "string" ||
					obj.accountToken.length === 0 ||
					obj.accountToken.length > 4096 ||
					!/^[\x21-\x7e]+$/.test(obj.accountToken))
			) {
				return { ok: false, code: "invalid_frame", message: "Invalid bridge_register accountToken" };
			}
			if (obj.deviceName !== undefined && (typeof obj.deviceName !== "string" || obj.deviceName.length > 128)) {
				return { ok: false, code: "invalid_frame", message: "Invalid bridge_register deviceName" };
			}
			if (obj.platform !== undefined && (typeof obj.platform !== "string" || obj.platform.length > 32)) {
				return { ok: false, code: "invalid_frame", message: "Invalid bridge_register platform" };
			}
			if (
				obj.localUrls !== undefined &&
				(!Array.isArray(obj.localUrls) ||
					obj.localUrls.length > 8 ||
					!obj.localUrls.every((u) => typeof u === "string" && u.length <= 256))
			) {
				return { ok: false, code: "invalid_frame", message: "Invalid bridge_register localUrls" };
			}
			if (obj.autoRole !== undefined && typeof obj.autoRole !== "boolean") {
				return { ok: false, code: "invalid_frame", message: "Invalid bridge_register autoRole" };
			}
			if (
				obj.autoStandbyOnConflict !== undefined &&
				typeof obj.autoStandbyOnConflict !== "boolean"
			) {
				return {
					ok: false,
					code: "invalid_frame",
					message: "Invalid bridge_register autoStandbyOnConflict",
				};
			}
			const hasAlg = obj.pairingCodeHashAlg !== undefined;
			if (hasAlg && !isSupportedPairingCodeHashAlg(obj.pairingCodeHashAlg)) {
				return {
					ok: false,
					code: "invalid_frame",
					message: "Invalid bridge_register frame",
				};
			}
			const declaredAlg = hasAlg
				? (obj.pairingCodeHashAlg as PairingCodeHashAlg)
				: undefined;
			if (
				!validateBridgeId(obj.bridgeId) ||
				typeof obj.pairingCodeHash !== "string" ||
				!isValidPairingCodeHash(obj.pairingCodeHash, declaredAlg) ||
				obj.protocolVersion !== RELAY_PROTOCOL_VERSION ||
				"pairingCode" in obj ||
				"code" in obj
			) {
				return {
					ok: false,
					code: "invalid_frame",
					message: "Invalid bridge_register frame",
				};
			}
			if (obj.publicKey !== undefined && typeof obj.publicKey !== "string") {
				return { ok: false, code: "invalid_frame", message: "Invalid bridge_register publicKey" };
			}
			if (obj.signature !== undefined && typeof obj.signature !== "string") {
				return { ok: false, code: "invalid_frame", message: "Invalid bridge_register signature" };
			}
			if (
				obj.signatureAlg !== undefined &&
				!isSupportedBridgeSignatureAlg(obj.signatureAlg)
			) {
				return {
					ok: false,
					code: "invalid_frame",
					message: "Unsupported bridge_register signatureAlg",
				};
			}
			if (
				obj.nonce !== undefined &&
				(typeof obj.nonce !== "string" || !NONCE_HEX_RE.test(obj.nonce))
			) {
				return { ok: false, code: "invalid_frame", message: "Invalid bridge_register nonce" };
			}
			if (obj.ts !== undefined && (typeof obj.ts !== "number" || !Number.isFinite(obj.ts))) {
				return { ok: false, code: "invalid_frame", message: "Invalid bridge_register ts" };
			}
			return {
				ok: true,
				frame: {
					type: "bridge_register",
					bridgeId: obj.bridgeId,
					pairingCodeHash: obj.pairingCodeHash,
					...(declaredAlg !== undefined ? { pairingCodeHashAlg: declaredAlg } : {}),
					protocolVersion: 1,
					...leaseFields(registerKeys),
					...(obj.publicKey !== undefined ? { publicKey: obj.publicKey } : {}),
					...(obj.signature !== undefined ? { signature: obj.signature } : {}),
					...(obj.signatureAlg !== undefined
						? { signatureAlg: obj.signatureAlg as BridgeSignatureAlg }
						: {}),
					...(obj.nonce !== undefined ? { nonce: obj.nonce } : {}),
					...(obj.ts !== undefined ? { ts: obj.ts } : {}),
					...(obj.accountToken !== undefined ? { accountToken: obj.accountToken } : {}),
					...(obj.deviceName !== undefined ? { deviceName: obj.deviceName } : {}),
					...(obj.platform !== undefined ? { platform: obj.platform } : {}),
					...(obj.localUrls !== undefined ? { localUrls: obj.localUrls as string[] } : {}),
					...(obj.autoRole !== undefined ? { autoRole: obj.autoRole } : {}),
					...(obj.autoStandbyOnConflict !== undefined
						? { autoStandbyOnConflict: obj.autoStandbyOnConflict }
						: {}),
				},
			};
		}

		case "bridge_registered": {
			if (!validLeaseFields(registeredKeys)) return invalidLease();
			if (!validateBridgeId(obj.bridgeId) || !isNonEmptyString(obj.sessionId)) {
				return {
					ok: false,
					code: "invalid_frame",
					message: "Invalid bridge_registered frame",
				};
			}
			return {
				ok: true,
				frame: {
					type: "bridge_registered",
					bridgeId: obj.bridgeId,
					sessionId: obj.sessionId,
					...leaseFields(registeredKeys),
				},
			};
		}

		case "bridge_pairing_update": {
			const hasAlg = obj.pairingCodeHashAlg !== undefined;
			if (hasAlg && !isSupportedPairingCodeHashAlg(obj.pairingCodeHashAlg)) {
				return {
					ok: false,
					code: "invalid_frame",
					message: "Invalid bridge_pairing_update frame",
				};
			}
			const declaredAlg = hasAlg
				? (obj.pairingCodeHashAlg as PairingCodeHashAlg)
				: undefined;
			if (
				typeof obj.pairingCodeHash !== "string" ||
				!isValidPairingCodeHash(obj.pairingCodeHash, declaredAlg)
			) {
				return {
					ok: false,
					code: "invalid_frame",
					message: "Invalid bridge_pairing_update frame",
				};
			}
			return {
				ok: true,
				frame: {
					type: "bridge_pairing_update",
					pairingCodeHash: obj.pairingCodeHash,
					...(declaredAlg !== undefined ? { pairingCodeHashAlg: declaredAlg } : {}),
				},
			};
		}

		case "client_pair": {
			if (
				!validateBridgeId(obj.bridgeId) ||
				typeof obj.code !== "string" ||
				!isOptionalString(obj.clientId) ||
				!isOptionalString(obj.clientIp) ||
				(obj.accountToken !== undefined &&
					(typeof obj.accountToken !== "string" ||
						obj.accountToken.length === 0 ||
						obj.accountToken.length > 4096 ||
						!/^[\x21-\x7e]+$/.test(obj.accountToken))) ||
				(obj.deviceName !== undefined &&
					(typeof obj.deviceName !== "string" || obj.deviceName.length > 128)) ||
				(obj.platform !== undefined &&
					obj.platform !== "pc" &&
					obj.platform !== "mobile" &&
					obj.platform !== "web") ||
				(obj.authMode !== undefined &&
					obj.authMode !== "code" &&
					obj.authMode !== "account_verified") ||
				(obj.verifiedAccountId !== undefined && !account(obj.verifiedAccountId))
			) {
				return {
					ok: false,
					code: "invalid_frame",
					message: "Invalid client_pair frame",
				};
			}
			return {
				ok: true,
				frame: {
					type: "client_pair",
					bridgeId: obj.bridgeId,
					code: obj.code,
					...(obj.accountToken !== undefined ? { accountToken: obj.accountToken } : {}),
					...(obj.deviceName !== undefined ? { deviceName: obj.deviceName } : {}),
					...(obj.platform !== undefined ? { platform: obj.platform as "pc" | "mobile" | "web" } : {}),
					...(obj.authMode !== undefined ? { authMode: obj.authMode as "code" | "account_verified" } : {}),
					...(obj.verifiedAccountId !== undefined ? { verifiedAccountId: obj.verifiedAccountId } : {}),
					...(obj.clientId !== undefined ? { clientId: obj.clientId } : {}),
					...(obj.clientIp !== undefined ? { clientIp: obj.clientIp } : {}),
				},
			};
		}

		case "client_pair_result": {
			if (
				typeof obj.ok !== "boolean" ||
				!isOptionalString(obj.token) ||
				(obj.expiresAt !== undefined && typeof obj.expiresAt !== "number") ||
				!isOptionalString(obj.errorCode) ||
				(obj.status !== undefined && typeof obj.status !== "number") ||
				(obj.retryAfterMs !== undefined && typeof obj.retryAfterMs !== "number") ||
				!isOptionalString(obj.clientId)
			) {
				return {
					ok: false,
					code: "invalid_frame",
					message: "Invalid client_pair_result frame",
				};
			}
			return {
				ok: true,
				frame: {
					type: "client_pair_result",
					ok: obj.ok,
					...(obj.token !== undefined ? { token: obj.token } : {}),
					...(obj.expiresAt !== undefined ? { expiresAt: obj.expiresAt } : {}),
					...(obj.errorCode !== undefined ? { errorCode: obj.errorCode } : {}),
					...(obj.status !== undefined ? { status: obj.status } : {}),
					...(obj.retryAfterMs !== undefined ? { retryAfterMs: obj.retryAfterMs } : {}),
					...(obj.clientId !== undefined ? { clientId: obj.clientId } : {}),
				},
			};
		}

		case "chat_stream_request": {
			if (
				!isNonEmptyString(obj.requestId) ||
				typeof obj.bearerToken !== "string" ||
				typeof obj.adapter !== "string" ||
				!isValidRelayAdapter(obj.adapter) ||
				!isOptionalString(obj.model) ||
				!isOptionalString(obj.target) ||
				!isOptionalString(obj.endpoint) ||
				!isOptionalString(obj.prompt) ||
				!isOptionalString(obj.cwd) ||
				!isOptionalString(obj.sessionId) ||
				(obj.sessionId !== undefined && !validateSessionId(obj.sessionId)) ||
				(obj.autoApprove !== undefined && typeof obj.autoApprove !== "boolean") ||
				!isOptionalString(obj.memoryNamespace) ||
				!isOptionalString(obj.approvalToken) ||
				(obj.messages !== undefined && !isValidMessages(obj.messages))
			) {
				return {
					ok: false,
					code: "invalid_frame",
					message: "Invalid chat_stream_request frame",
					requestId,
				};
			}
			return {
				ok: true,
				frame: {
					type: "chat_stream_request",
					requestId: obj.requestId,
					bearerToken: obj.bearerToken,
					adapter: obj.adapter as AdapterId,
					...(obj.model !== undefined ? { model: obj.model } : {}),
					...(obj.target !== undefined ? { target: obj.target } : {}),
					...(obj.endpoint !== undefined ? { endpoint: obj.endpoint } : {}),
					...(obj.messages !== undefined ? { messages: obj.messages } : {}),
					...(obj.prompt !== undefined ? { prompt: obj.prompt } : {}),
					...(obj.cwd !== undefined ? { cwd: obj.cwd } : {}),
					...(obj.sessionId !== undefined ? { sessionId: obj.sessionId } : {}),
					...(obj.autoApprove !== undefined ? { autoApprove: obj.autoApprove } : {}),
					...(obj.memoryNamespace !== undefined ? { memoryNamespace: obj.memoryNamespace } : {}),
					...(obj.approvalToken !== undefined ? { approvalToken: obj.approvalToken } : {}),
				},
			};
		}

		case "chat_delta": {
			if (!isNonEmptyString(obj.requestId) || typeof obj.text !== "string") {
				return {
					ok: false,
					code: "invalid_frame",
					message: "Invalid chat_delta frame",
					requestId,
				};
			}
			return {
				ok: true,
				frame: {
					type: "chat_delta",
					requestId: obj.requestId,
					text: obj.text,
				},
			};
		}

		case "chat_done": {
			if (
				!isNonEmptyString(obj.requestId) ||
				!isOptionalString(obj.sessionId) ||
				(obj.sessionId !== undefined && !validateSessionId(obj.sessionId))
			) {
				return {
					ok: false,
					code: "invalid_frame",
					message: "Invalid chat_done frame",
					requestId,
				};
			}
			return {
				ok: true,
				frame: {
					type: "chat_done",
					requestId: obj.requestId,
					...(obj.sessionId !== undefined ? { sessionId: obj.sessionId } : {}),
				},
			};
		}

		case "chat_error": {
			if (
				!isNonEmptyString(obj.requestId) ||
				!isNonEmptyString(obj.code) ||
				typeof obj.message !== "string" ||
				(obj.retryable !== undefined && typeof obj.retryable !== "boolean")
			) {
				return {
					ok: false,
					code: "invalid_frame",
					message: "Invalid chat_error frame",
					requestId,
				};
			}
			return {
				ok: true,
				frame: {
					type: "chat_error",
					requestId: obj.requestId,
					code: obj.code,
					message: obj.message,
					...(obj.retryable !== undefined ? { retryable: obj.retryable } : {}),
				},
			};
		}

		case "chat_abort": {
			if (
				!isNonEmptyString(obj.requestId) ||
				typeof obj.bearerToken !== "string"
			) {
				return {
					ok: false,
					code: "invalid_frame",
					message: "Invalid chat_abort frame",
					requestId,
				};
			}
			return {
				ok: true,
				frame: {
					type: "chat_abort",
					requestId: obj.requestId,
					bearerToken: obj.bearerToken,
				},
			};
		}

		case "rpc_request": {
			if (
				!isNonEmptyString(obj.requestId) ||
				typeof obj.token !== "string" ||
				!isNonEmptyString(obj.method) ||
				!isSafeRpcPath(obj.path) ||
				(obj.headers !== undefined && !isStringRecord(obj.headers)) ||
				(obj.bodyEncoding !== undefined && !isValidBodyEncoding(obj.bodyEncoding)) ||
				(obj.stream !== undefined && typeof obj.stream !== "boolean")
			) {
				return {
					ok: false,
					code: "invalid_frame",
					message: "Invalid rpc_request frame",
					requestId,
				};
			}
			return {
				ok: true,
				frame: {
					type: "rpc_request",
					requestId: obj.requestId,
					token: obj.token,
					method: obj.method.toUpperCase(),
					path: obj.path,
					...(obj.headers !== undefined ? { headers: obj.headers } : {}),
					...(obj.body !== undefined ? { body: obj.body } : {}),
					...(obj.bodyEncoding !== undefined ? { bodyEncoding: obj.bodyEncoding } : {}),
					...(obj.stream !== undefined ? { stream: obj.stream } : {}),
				},
			};
		}

		case "rpc_request_chunk":
		case "rpc_response_chunk": {
			const reqId =
				isNonEmptyString(obj.requestId)
					? obj.requestId
					: isNonEmptyString(obj.request_id)
						? obj.request_id
						: null;
			if (
				!reqId ||
				(obj.requestId !== undefined &&
					obj.request_id !== undefined &&
					obj.requestId !== obj.request_id) ||
				typeof obj.chunk_index !== "number" ||
				!Number.isInteger(obj.chunk_index) ||
				obj.chunk_index < 0 ||
				typeof obj.chunk_total !== "number" ||
				!Number.isInteger(obj.chunk_total) ||
				obj.chunk_total <= 0 ||
				obj.chunk_index >= obj.chunk_total ||
				typeof obj.dataBase64 !== "string" ||
				(obj.eof !== undefined && typeof obj.eof !== "boolean") ||
				!isOptionalString(obj.sha256)
			) {
				return {
					ok: false,
					code: "invalid_frame",
					message: `Invalid ${type} frame`,
					requestId,
				};
			}
			return {
				ok: true,
				frame: {
					type,
					requestId: reqId,
					request_id: reqId,
					chunk_index: obj.chunk_index,
					chunk_total: obj.chunk_total,
					dataBase64: obj.dataBase64,
					...(obj.eof !== undefined ? { eof: obj.eof } : {}),
					...(obj.sha256 !== undefined ? { sha256: obj.sha256 } : {}),
				},
			};
		}

		case "rpc_response": {
			if (
				!isNonEmptyString(obj.requestId) ||
				typeof obj.status !== "number" ||
				!Number.isInteger(obj.status) ||
				obj.status < 100 ||
				obj.status > 599 ||
				(obj.headers !== undefined && !isStringRecord(obj.headers)) ||
				(obj.bodyEncoding !== undefined && !isValidBodyEncoding(obj.bodyEncoding))
			) {
				return {
					ok: false,
					code: "invalid_frame",
					message: "Invalid rpc_response frame",
					requestId,
				};
			}
			return {
				ok: true,
				frame: {
					type: "rpc_response",
					requestId: obj.requestId,
					status: obj.status,
					...(obj.headers !== undefined ? { headers: obj.headers } : {}),
					...(obj.body !== undefined ? { body: obj.body } : {}),
					...(obj.bodyEncoding !== undefined ? { bodyEncoding: obj.bodyEncoding } : {}),
				},
			};
		}

		case "rpc_chunk": {
			if (
				!isNonEmptyString(obj.requestId) ||
				!isValidRpcStreamEvent(obj.event)
			) {
				return {
					ok: false,
					code: "invalid_frame",
					message: "Invalid rpc_chunk frame",
					requestId,
				};
			}
			return {
				ok: true,
				frame: {
					type: "rpc_chunk",
					requestId: obj.requestId,
					event: obj.event,
					data: obj.data,
				},
			};
		}

		case "rpc_abort": {
			if (!isNonEmptyString(obj.requestId) || typeof obj.token !== "string") {
				return {
					ok: false,
					code: "invalid_frame",
					message: "Invalid rpc_abort frame",
					requestId,
				};
			}
			return {
				ok: true,
				frame: {
					type: "rpc_abort",
					requestId: obj.requestId,
					token: obj.token,
				},
			};
		}

		case "p2p_candidates":
		case "p2p_offer":
		case "p2p_answer":
		case "p2p_ice_candidate":
		case "p2p_close": {
			const signalingReqId =
				typeof obj.sessionId === "string" && obj.sessionId.length > 0
					? obj.sessionId
					: requestId;
			if (byteLength > MAX_P2P_SIGNALING_BYTES) {
				return {
					ok: false,
					code: "signaling_frame_too_large",
					message: `P2P signaling frame exceeds maximum size of ${MAX_P2P_SIGNALING_BYTES} bytes`,
					requestId: signalingReqId,
				};
			}
			if (!validateP2pSessionId(obj.sessionId) || !validateBridgeId(obj.bridgeId)) {
				return {
					ok: false,
					code: "invalid_frame",
					message: `Invalid ${type} frame: invalid sessionId or bridgeId`,
					requestId: signalingReqId,
				};
			}

			if (type === "p2p_candidates") {
				if (
					typeof obj.publicKey !== "string" ||
					decodeRawEd25519PublicKey(obj.publicKey) === null ||
					!isSupportedBridgeSignatureAlg(obj.alg) ||
					!nonnegative(obj.masterEpoch) ||
					!Array.isArray(obj.candidates) ||
					obj.candidates.length > MAX_P2P_CANDIDATES
				) {
					return {
						ok: false,
						code: "invalid_frame",
						message: "Invalid p2p_candidates frame",
						requestId: obj.sessionId,
					};
				}
				if (obj.bridgeId.startsWith("br_")) {
					const derived = deriveBridgeIdFromPublicKey(obj.publicKey);
					if (derived !== obj.bridgeId) {
						return {
							ok: false,
							code: "invalid_frame",
							message: "p2p_candidates publicKey does not match bridgeId",
							requestId: obj.sessionId,
						};
					}
				}
				const normalizedCandidates: DirectCandidate[] = [];
				for (const item of obj.candidates) {
					if (!validateDirectCandidate(item)) {
						return {
							ok: false,
							code: "invalid_frame",
							message: "Invalid candidate in p2p_candidates frame",
							requestId: obj.sessionId,
						};
					}
					const checked = validateDirectCandidateUrl(item.url, item.kind);
					if (!checked.ok) {
						return {
							ok: false,
							code: "invalid_frame",
							message: checked.message,
							requestId: obj.sessionId,
						};
					}
					normalizedCandidates.push({
						kind: item.kind,
						url: checked.url,
						priority: item.priority,
					});
				}
				if (obj.stunUrls !== undefined) {
					if (
						!Array.isArray(obj.stunUrls) ||
						obj.stunUrls.length > MAX_P2P_STUN_URLS ||
						!obj.stunUrls.every((u) => validateStunUrl(u))
					) {
						return {
							ok: false,
							code: "invalid_frame",
							message: "Invalid stunUrls in p2p_candidates frame",
							requestId: obj.sessionId,
						};
					}
				}
				return {
					ok: true,
					frame: {
						type: "p2p_candidates",
						sessionId: obj.sessionId,
						bridgeId: obj.bridgeId,
						publicKey: obj.publicKey,
						alg: obj.alg,
						masterEpoch: obj.masterEpoch,
						candidates: normalizedCandidates,
						...(obj.stunUrls !== undefined ? { stunUrls: obj.stunUrls as string[] } : {}),
					},
				};
			}

			if (type === "p2p_offer" || type === "p2p_answer") {
				if (
					typeof obj.sdp !== "string" ||
					obj.sdp.trim().length === 0 ||
					obj.sdp.includes("\0") ||
					Buffer.byteLength(obj.sdp, "utf8") > MAX_P2P_SIGNALING_BYTES
				) {
					return {
						ok: false,
						code: "invalid_frame",
						message: `Invalid ${type} frame: invalid sdp`,
						requestId: obj.sessionId,
					};
				}
				return {
					ok: true,
					frame: {
						type,
						sessionId: obj.sessionId,
						bridgeId: obj.bridgeId,
						sdp: obj.sdp,
					},
				};
			}

			if (type === "p2p_ice_candidate") {
				if (
					typeof obj.candidate !== "string" ||
					obj.candidate.includes("\0") ||
					Buffer.byteLength(obj.candidate, "utf8") > 4096
				) {
					return {
						ok: false,
						code: "invalid_frame",
						message: "Invalid p2p_ice_candidate frame: invalid candidate",
						requestId: obj.sessionId,
					};
				}
				if (
					obj.sdpMid !== undefined &&
					obj.sdpMid !== null &&
					// biome-ignore lint/suspicious/noControlCharactersInRegex: reject ASCII control chars in sdpMid
					(typeof obj.sdpMid !== "string" || obj.sdpMid.length > 128 || /[\x00-\x1f\x7f]/.test(obj.sdpMid))
				) {
					return {
						ok: false,
						code: "invalid_frame",
						message: "Invalid p2p_ice_candidate frame: invalid sdpMid",
						requestId: obj.sessionId,
					};
				}
				if (
					obj.sdpMLineIndex !== undefined &&
					obj.sdpMLineIndex !== null &&
					(typeof obj.sdpMLineIndex !== "number" ||
						!Number.isSafeInteger(obj.sdpMLineIndex) ||
						obj.sdpMLineIndex < 0 ||
						obj.sdpMLineIndex > 65535)
				) {
					return {
						ok: false,
						code: "invalid_frame",
						message: "Invalid p2p_ice_candidate frame: invalid sdpMLineIndex",
						requestId: obj.sessionId,
					};
				}
				return {
					ok: true,
					frame: {
						type: "p2p_ice_candidate",
						sessionId: obj.sessionId,
						bridgeId: obj.bridgeId,
						candidate: obj.candidate,
						...(obj.sdpMid !== undefined ? { sdpMid: obj.sdpMid as string | null } : {}),
						...(obj.sdpMLineIndex !== undefined
							? { sdpMLineIndex: obj.sdpMLineIndex as number | null }
							: {}),
					},
				};
			}

			// p2p_close
			if (
				obj.reason !== undefined &&
				// biome-ignore lint/suspicious/noControlCharactersInRegex: reject ASCII control chars in reason
				(typeof obj.reason !== "string" || obj.reason.length > 256 || /[\x00-\x1f\x7f]/.test(obj.reason))
			) {
				return {
					ok: false,
					code: "invalid_frame",
					message: "Invalid p2p_close frame: invalid reason",
					requestId: obj.sessionId,
				};
			}
			return {
				ok: true,
				frame: {
					type: "p2p_close",
					sessionId: obj.sessionId,
					bridgeId: obj.bridgeId,
					...(obj.reason !== undefined ? { reason: obj.reason as string } : {}),
				},
			};
		}

		case "ping": {
			if (typeof obj.ts !== "number" || !Number.isFinite(obj.ts)) {
				return {
					ok: false,
					code: "invalid_frame",
					message: "Invalid ping frame",
				};
			}
			return {
				ok: true,
				frame: { type: "ping", ts: obj.ts },
			};
		}

		case "pong": {
			if (typeof obj.ts !== "number" || !Number.isFinite(obj.ts)) {
				return {
					ok: false,
					code: "invalid_frame",
					message: "Invalid pong frame",
				};
			}
			return {
				ok: true,
				frame: { type: "pong", ts: obj.ts },
			};
		}

		default:
			return {
				ok: false,
				code: "invalid_frame",
				message: `Unknown relay frame type: ${String(type)}`,
				requestId,
			};
	}
}

export type P2pSignalingParseResult =
	| { ok: true; frame: P2pSignalingFrame }
	| {
			ok: false;
			code: RelayParseErrorCode;
			message: string;
			requestId?: string;
	  };

/**
 * Strictly parses and validates a standalone P2P signaling frame enforcing the
 * `<= 32 KiB` (`MAX_P2P_SIGNALING_BYTES`) control-plane size cap.
 */
export function parseP2pSignalingFrame(
	raw: string | Buffer,
	maxBytes: number = MAX_P2P_SIGNALING_BYTES,
): P2pSignalingParseResult {
	const effectiveCap = Math.min(maxBytes, MAX_P2P_SIGNALING_BYTES);
	const byteLength = Buffer.isBuffer(raw)
		? raw.byteLength
		: Buffer.byteLength(raw, "utf8");
	if (byteLength > effectiveCap) {
		return {
			ok: false,
			code: "signaling_frame_too_large",
			message: `P2P signaling frame exceeds maximum size of ${effectiveCap} bytes`,
		};
	}
	const parsed = parseRelayFrame(raw, MAX_RELAY_FRAME_BYTES);
	if (!parsed.ok) {
		return parsed;
	}
	if (!isP2pSignalingFrame(parsed.frame)) {
		return {
			ok: false,
			code: "invalid_frame",
			message: `Expected P2P signaling frame, received '${parsed.frame.type}'`,
		};
	}
	return { ok: true, frame: parsed.frame };
}
