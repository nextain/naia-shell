import os from "node:os";
import {
	type BridgeIdentity,
	type BridgeSignatureAlg,
	classifyDirectIp,
	decodeRawEd25519PublicKey,
	DEFAULT_BRIDGE_SIGNATURE_ALG,
	deriveBridgeIdFromPublicKey,
	type DirectCandidate,
	type DirectCandidateKind,
	isSupportedBridgeSignatureAlg,
	MAX_P2P_CANDIDATES,
	signBridgeChallenge,
	validateBridgeId,
	validateDirectCandidate,
	validateDirectCandidateUrl,
	verifyBridgeChallengeSignature,
} from "./relay-protocol.js";

export {
	classifyDirectIp,
	validateDirectCandidate,
	validateDirectCandidateUrl,
	type DirectCandidate,
	type DirectCandidateKind,
};

export const DIRECT_LAN_PRIORITY = 100 as const;
export const DIRECT_TAILSCALE_PRIORITY = 60 as const;
export const DIRECT_CHALLENGE_DEFAULT_MAX_SKEW_MS = 60_000 as const;

const DIRECT_NONCE_HEX_RE = /^[0-9a-f]{32,128}$/i;

export interface NetworkInterfaceAddressLike {
	address: string;
	family: string | number;
	internal: boolean;
}

export type NetworkInterfacesMap = Record<
	string,
	ReadonlyArray<NetworkInterfaceAddressLike> | undefined
>;

export interface CollectDirectUpgradeCandidatesOptions {
	port: number;
	scheme?: "http" | "https";
	interfaces?: NetworkInterfacesMap;
}

/**
 * Enumerates non-internal IPv4 network interfaces and returns prioritized
 * direct-upgrade candidates (`lan` priority 100, `tailscale` priority 60).
 * Loopback, link-local, public, and IPv6 addresses are strictly excluded.
 */
export function collectDirectUpgradeCandidates(
	options: CollectDirectUpgradeCandidatesOptions,
): DirectCandidate[] {
	const { port, scheme = "http" } = options;
	if (!Number.isInteger(port) || port < 1 || port > 65535) {
		throw new RangeError(`Invalid direct-upgrade port: ${String(port)}`);
	}
	if (scheme !== "http" && scheme !== "https") {
		throw new RangeError(`Unsupported direct-upgrade scheme: ${String(scheme)}`);
	}

	const ifaceMap: NetworkInterfacesMap = options.interfaces ?? os.networkInterfaces();
	const seen = new Set<string>();
	const candidates: DirectCandidate[] = [];

	for (const entries of Object.values(ifaceMap)) {
		if (!Array.isArray(entries)) continue;
		for (const entry of entries) {
			if (!entry || entry.internal) continue;
			if (entry.family !== "IPv4" && entry.family !== 4) continue;
			const kind = classifyDirectIp(entry.address);
			if (!kind) continue;

			const url = `${scheme}://${entry.address}:${port}`;
			const checked = validateDirectCandidateUrl(url, kind);
			if (!checked.ok) continue;
			if (seen.has(checked.url)) continue;
			seen.add(checked.url);

			candidates.push({
				kind,
				url: checked.url,
				priority: kind === "lan" ? DIRECT_LAN_PRIORITY : DIRECT_TAILSCALE_PRIORITY,
			});
		}
	}

	candidates.sort((a, b) => {
		if (b.priority !== a.priority) return b.priority - a.priority;
		return a.url.localeCompare(b.url);
	});

	return candidates.slice(0, MAX_P2P_CANDIDATES);
}

export function isValidDirectChallengeNonce(value: unknown): value is string {
	return typeof value === "string" && DIRECT_NONCE_HEX_RE.test(value);
}

export class DirectChallengeError extends Error {
	readonly code: "invalid_nonce" | "invalid_timestamp" | "invalid_master_epoch" | "invalid_identity";

	constructor(
		code: "invalid_nonce" | "invalid_timestamp" | "invalid_master_epoch" | "invalid_identity",
		message: string,
	) {
		super(message);
		this.name = "DirectChallengeError";
		this.code = code;
	}
}

export interface DirectChallengeResponse {
	bridgeId: string;
	publicKey: string;
	alg: BridgeSignatureAlg;
	nonce: string;
	ts: number;
	masterEpoch: number;
	signature: string;
}

export interface CreateDirectChallengeResponseInput {
	identity: BridgeIdentity;
	nonce: string;
	ts?: number;
	masterEpoch?: number;
}

/**
 * Signs `${identity.bridgeId}:${nonce}:${ts}` with the bridge's Ed25519 private key
 * to prove direct-endpoint ownership of `bridgeId` (fail-closed validation on nonce/ts/identity).
 */
export function createDirectChallengeResponse(
	input: CreateDirectChallengeResponseInput,
): DirectChallengeResponse {
	const { identity, nonce } = input;
	const ts = input.ts ?? Date.now();
	const masterEpoch = input.masterEpoch ?? 0;

	if (!isValidDirectChallengeNonce(nonce)) {
		throw new DirectChallengeError(
			"invalid_nonce",
			"Direct challenge nonce must be 32..128 hexadecimal characters",
		);
	}
	if (typeof ts !== "number" || !Number.isFinite(ts) || ts < 0) {
		throw new DirectChallengeError(
			"invalid_timestamp",
			"Direct challenge timestamp must be a finite non-negative number",
		);
	}
	if (typeof masterEpoch !== "number" || !Number.isSafeInteger(masterEpoch) || masterEpoch < 0) {
		throw new DirectChallengeError(
			"invalid_master_epoch",
			"Direct challenge masterEpoch must be a non-negative safe integer",
		);
	}
	if (
		!identity ||
		!validateBridgeId(identity.bridgeId) ||
		!isSupportedBridgeSignatureAlg(identity.alg) ||
		typeof identity.publicKey !== "string" ||
		typeof identity.privateKeyPem !== "string" ||
		decodeRawEd25519PublicKey(identity.publicKey) === null
	) {
		throw new DirectChallengeError("invalid_identity", "Invalid bridge identity");
	}
	if (identity.bridgeId.startsWith("br_")) {
		const derived = deriveBridgeIdFromPublicKey(identity.publicKey);
		if (derived !== identity.bridgeId) {
			throw new DirectChallengeError(
				"invalid_identity",
				"Bridge identity publicKey does not derive bridgeId",
			);
		}
	}

	const signature = signBridgeChallenge(identity.privateKeyPem, identity.bridgeId, nonce, ts);
	return {
		bridgeId: identity.bridgeId,
		publicKey: identity.publicKey,
		alg: DEFAULT_BRIDGE_SIGNATURE_ALG,
		nonce,
		ts,
		masterEpoch,
		signature,
	};
}

export type DirectChallengeVerifyErrorCode =
	| "invalid_response"
	| "invalid_nonce"
	| "nonce_mismatch"
	| "unsupported_alg"
	| "invalid_public_key"
	| "bridge_id_mismatch"
	| "public_key_mismatch"
	| "timestamp_skew"
	| "invalid_signature";

export type DirectChallengeVerifyResult =
	| {
			ok: true;
			bridgeId: string;
			publicKey: string;
			masterEpoch: number;
			ts: number;
	  }
	| {
			ok: false;
			code: DirectChallengeVerifyErrorCode;
			message: string;
	  };

export interface VerifyDirectChallengeResponseInput {
	expectedBridgeId: string;
	expectedPublicKey?: string;
	expectedNonce?: string;
	response: unknown;
	nowMs?: number;
	maxSkewMs?: number;
}

/**
 * Fail-closed verification of a LAN/Tailscale direct-upgrade Ed25519 challenge response.
 * Prevents rogue LAN/CGNAT hosts from impersonating a paired bridge.
 */
export function verifyDirectChallengeResponse(
	input: VerifyDirectChallengeResponseInput,
): DirectChallengeVerifyResult {
	const {
		expectedBridgeId,
		expectedPublicKey,
		expectedNonce,
		response,
		nowMs = Date.now(),
		maxSkewMs = DIRECT_CHALLENGE_DEFAULT_MAX_SKEW_MS,
	} = input;

	if (!validateBridgeId(expectedBridgeId)) {
		return {
			ok: false,
			code: "bridge_id_mismatch",
			message: "Expected bridgeId is invalid",
		};
	}

	if (!response || typeof response !== "object" || Array.isArray(response)) {
		return {
			ok: false,
			code: "invalid_response",
			message: "Challenge response must be an object",
		};
	}

	const rec = response as Record<string, unknown>;
	if (typeof rec.bridgeId !== "string" || rec.bridgeId !== expectedBridgeId) {
		return {
			ok: false,
			code: "bridge_id_mismatch",
			message: "Challenge response bridgeId does not match expectedBridgeId",
		};
	}

	if (!isSupportedBridgeSignatureAlg(rec.alg)) {
		return {
			ok: false,
			code: "unsupported_alg",
			message: `Unsupported signature algorithm: ${String(rec.alg)}`,
		};
	}

	if (!isValidDirectChallengeNonce(rec.nonce)) {
		return {
			ok: false,
			code: "invalid_nonce",
			message: "Challenge response nonce is invalid",
		};
	}

	if (expectedNonce !== undefined && rec.nonce !== expectedNonce) {
		return {
			ok: false,
			code: "nonce_mismatch",
			message: "Challenge response nonce does not match expectedNonce",
		};
	}

	if (
		typeof rec.ts !== "number" ||
		!Number.isFinite(rec.ts) ||
		rec.ts < 0 ||
		typeof rec.masterEpoch !== "number" ||
		!Number.isSafeInteger(rec.masterEpoch) ||
		rec.masterEpoch < 0
	) {
		return {
			ok: false,
			code: "invalid_response",
			message: "Challenge response timestamp or masterEpoch is invalid",
		};
	}

	if (Math.abs(nowMs - rec.ts) > maxSkewMs) {
		return {
			ok: false,
			code: "timestamp_skew",
			message: `Challenge response timestamp skew exceeds ${maxSkewMs}ms`,
		};
	}

	if (typeof rec.publicKey !== "string" || decodeRawEd25519PublicKey(rec.publicKey) === null) {
		return {
			ok: false,
			code: "invalid_public_key",
			message: "Challenge response publicKey is not a valid raw 32-byte Ed25519 key",
		};
	}

	if (expectedPublicKey !== undefined && rec.publicKey !== expectedPublicKey) {
		return {
			ok: false,
			code: "public_key_mismatch",
			message: "Challenge response publicKey does not match expectedPublicKey",
		};
	}

	let derivedBridgeId: string;
	try {
		derivedBridgeId = deriveBridgeIdFromPublicKey(rec.publicKey);
	} catch {
		return {
			ok: false,
			code: "invalid_public_key",
			message: "Failed to derive bridgeId from publicKey",
		};
	}

	if (derivedBridgeId !== expectedBridgeId) {
		return {
			ok: false,
			code: "bridge_id_mismatch",
			message: "Derived bridgeId from publicKey does not match expectedBridgeId",
		};
	}

	if (typeof rec.signature !== "string") {
		return {
			ok: false,
			code: "invalid_signature",
			message: "Challenge response signature is missing",
		};
	}

	const sigValid = verifyBridgeChallengeSignature(
		rec.publicKey,
		rec.bridgeId,
		rec.nonce,
		rec.ts,
		rec.signature,
		rec.alg,
	);
	if (!sigValid) {
		return {
			ok: false,
			code: "invalid_signature",
			message: "Ed25519 direct challenge signature verification failed",
		};
	}

	return {
		ok: true,
		bridgeId: rec.bridgeId,
		publicKey: rec.publicKey,
		masterEpoch: rec.masterEpoch,
		ts: rec.ts,
	};
}

export type DirectDataChannelState = "connecting" | "open" | "closing" | "closed";

/**
 * Transport-agnostic data channel contract for future pure-TS WebRTC DataChannel
 * plug-in without native C++ addon dependencies.
 */
export interface DirectDataChannelAdapter {
	readonly state: DirectDataChannelState;
	send(frame: string | Uint8Array): void | Promise<void>;
	onMessage(cb: (frame: string | Uint8Array) => void): () => void;
	close(reason?: string): void | Promise<void>;
}
