import crypto from "node:crypto";
import { validateAdapterId } from "./adapter-registry.js";
import type { AdapterId, ChatMessage } from "./adapters.js";

/**
 * Maximum allowed relay frame size in UTF-8 bytes (1 MiB).
 */
export const MAX_RELAY_FRAME_BYTES = 1_048_576;

export const RELAY_PROTOCOL_VERSION = 1 as const;

export const BRIDGE_ID_RE = /^[a-zA-Z0-9_-]{4,64}$/;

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

export interface BridgeRegisterFrame {
	type: "bridge_register";
	bridgeId: string;
	pairingCodeHash: string;
	pairingCodeHashAlg?: PairingCodeHashAlg;
	protocolVersion: 1;
}

export interface BridgeRegisteredFrame {
	type: "bridge_registered";
	bridgeId: string;
	sessionId: string;
}

export interface ClientPairFrame {
	type: "client_pair";
	bridgeId: string;
	code: string;
	clientId?: string;
}

export interface ClientPairResultFrame {
	type: "client_pair_result";
	ok: boolean;
	token?: string;
	expiresAt?: number;
	errorCode?: string;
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
}

export interface ChatDeltaFrame {
	type: "chat_delta";
	requestId: string;
	text: string;
}

export interface ChatDoneFrame {
	type: "chat_done";
	requestId: string;
}

export interface ChatErrorFrame {
	type: "chat_error";
	requestId: string;
	code: string;
	message: string;
}

export interface ChatAbortFrame {
	type: "chat_abort";
	requestId: string;
	bearerToken: string;
}

export interface PingFrame {
	type: "ping";
	ts: number;
}

export interface PongFrame {
	type: "pong";
	ts: number;
}

export type RelayFrame =
	| BridgeRegisterFrame
	| BridgeRegisteredFrame
	| ClientPairFrame
	| ClientPairResultFrame
	| ChatStreamRequestFrame
	| ChatDeltaFrame
	| ChatDoneFrame
	| ChatErrorFrame
	| ChatAbortFrame
	| PingFrame
	| PongFrame;

export type RelayParseErrorCode =
	| "frame_too_large"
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

	const type = obj.type;
	switch (type) {
		case "bridge_register": {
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
			return {
				ok: true,
				frame: {
					type: "bridge_register",
					bridgeId: obj.bridgeId,
					pairingCodeHash: obj.pairingCodeHash,
					...(declaredAlg !== undefined ? { pairingCodeHashAlg: declaredAlg } : {}),
					protocolVersion: 1,
				},
			};
		}

		case "bridge_registered": {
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
				},
			};
		}

		case "client_pair": {
			if (
				!validateBridgeId(obj.bridgeId) ||
				typeof obj.code !== "string" ||
				!isOptionalString(obj.clientId)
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
					...(obj.clientId !== undefined ? { clientId: obj.clientId } : {}),
				},
			};
		}

		case "client_pair_result": {
			if (
				typeof obj.ok !== "boolean" ||
				!isOptionalString(obj.token) ||
				(obj.expiresAt !== undefined && typeof obj.expiresAt !== "number") ||
				!isOptionalString(obj.errorCode) ||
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
			if (!isNonEmptyString(obj.requestId)) {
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
				},
			};
		}

		case "chat_error": {
			if (
				!isNonEmptyString(obj.requestId) ||
				!isNonEmptyString(obj.code) ||
				typeof obj.message !== "string"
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
