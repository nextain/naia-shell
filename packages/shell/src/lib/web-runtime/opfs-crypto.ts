/**
 * WebCrypto AES-256-GCM encryption core module for OPFS at-rest storage.
 *
 * Binary envelope format:
 *   [8B magic "NAIAENC1"][1B version 0x01][12B random IV][ciphertext + 16B GCM auth tag]
 *
 * Fail-closed contract:
 *   Any magic mismatch, unsupported version, truncated payload, tampered bytes,
 *   wrong key, or wrong AAD throws `OpfsCryptoError` (never falls back to plaintext).
 */

export const OPFS_CRYPTO_MAGIC_TEXT = "NAIAENC1";
export const OPFS_CRYPTO_VERSION = 0x01;
export const OPFS_CRYPTO_IV_BYTES = 12;
export const OPFS_CRYPTO_GCM_TAG_BYTES = 16;
export const OPFS_CRYPTO_HEADER_BYTES = 8 + 1 + OPFS_CRYPTO_IV_BYTES; // 21 bytes
export const OPFS_CRYPTO_MIN_PAYLOAD_BYTES =
	OPFS_CRYPTO_HEADER_BYTES + OPFS_CRYPTO_GCM_TAG_BYTES; // 37 bytes
export const OPFS_CRYPTO_DEFAULT_PBKDF2_ITERATIONS = 100_000;

const OPFS_CRYPTO_MAGIC_BYTES = new Uint8Array([
	0x4e, // 'N'
	0x41, // 'A'
	0x49, // 'I'
	0x41, // 'A'
	0x45, // 'E'
	0x4e, // 'N'
	0x43, // 'C'
	0x31, // '1'
]);

const AES_GCM_KEY_BITS = 256;
const AES_GCM_TAG_BITS = OPFS_CRYPTO_GCM_TAG_BYTES * 8;

export type OpfsCryptoErrorCode =
	| "CRYPTO_UNAVAILABLE"
	| "INVALID_INPUT"
	| "INVALID_MAGIC"
	| "UNSUPPORTED_VERSION"
	| "TRUNCATED_PAYLOAD"
	| "KEY_DERIVATION_FAILED"
	| "ENCRYPTION_FAILED"
	| "DECRYPTION_FAILED";

export class OpfsCryptoError extends Error {
	readonly code: OpfsCryptoErrorCode;
	readonly cause?: unknown;

	constructor(
		code: OpfsCryptoErrorCode,
		message: string,
		options?: { cause?: unknown },
	) {
		super(message);
		this.name = "OpfsCryptoError";
		this.code = code;
		if (options && "cause" in options) {
			this.cause = options.cause;
		}
		Object.setPrototypeOf(this, new.target.prototype);
	}
}

function getCrypto(): Crypto {
	const webCrypto = globalThis.crypto;
	if (!webCrypto?.subtle || typeof webCrypto.getRandomValues !== "function") {
		throw new OpfsCryptoError(
			"CRYPTO_UNAVAILABLE",
			"WebCrypto API (crypto.subtle and crypto.getRandomValues) is unavailable",
		);
	}
	return webCrypto;
}

/**
 * Copy a Uint8Array view into an owned ArrayBuffer-backed Uint8Array so
 * subarray offsets and SharedArrayBuffer types never cause WebCrypto errors.
 */
function toOwnedBytes(bytes: Uint8Array): Uint8Array<ArrayBuffer> {
	const copy = new Uint8Array(bytes.byteLength);
	copy.set(bytes);
	return copy;
}

function hasMagicPrefix(bytes: Uint8Array): boolean {
	if (bytes.byteLength < OPFS_CRYPTO_MAGIC_BYTES.length) {
		return false;
	}
	for (let i = 0; i < OPFS_CRYPTO_MAGIC_BYTES.length; i++) {
		if (bytes[i] !== OPFS_CRYPTO_MAGIC_BYTES[i]) {
			return false;
		}
	}
	return true;
}

/**
 * Derive a non-extractable AES-256-GCM CryptoKey using PBKDF2-HMAC-SHA-256.
 */
export async function deriveOpfsAesKey(
	secret: string,
	salt: Uint8Array,
	iterations: number = OPFS_CRYPTO_DEFAULT_PBKDF2_ITERATIONS,
): Promise<CryptoKey> {
	if (typeof secret !== "string" || secret.length === 0) {
		throw new OpfsCryptoError(
			"INVALID_INPUT",
			"OPFS key derivation requires a non-empty secret",
		);
	}
	if (!(salt instanceof Uint8Array) || salt.byteLength === 0) {
		throw new OpfsCryptoError(
			"INVALID_INPUT",
			"OPFS key derivation requires a non-empty salt",
		);
	}
	if (!Number.isInteger(iterations) || iterations < 1) {
		throw new OpfsCryptoError(
			"INVALID_INPUT",
			"OPFS key derivation iterations must be a positive integer",
		);
	}

	const { subtle } = getCrypto();
	try {
		const secretBytes = new TextEncoder().encode(secret);
		const baseKey = await subtle.importKey(
			"raw",
			secretBytes,
			"PBKDF2",
			false,
			["deriveKey"],
		);
		return await subtle.deriveKey(
			{
				name: "PBKDF2",
				hash: "SHA-256",
				salt: toOwnedBytes(salt),
				iterations,
			},
			baseKey,
			{
				name: "AES-GCM",
				length: AES_GCM_KEY_BITS,
			},
			false,
			["encrypt", "decrypt"],
		);
	} catch (err) {
		if (err instanceof OpfsCryptoError) {
			throw err;
		}
		throw new OpfsCryptoError(
			"KEY_DERIVATION_FAILED",
			"Failed to derive AES-256-GCM key for OPFS storage",
			{ cause: err },
		);
	}
}

/**
 * Encrypt plaintext bytes with AES-256-GCM using a fresh 96-bit random IV
 * and prepend the `NAIAENC1` + version `0x01` + IV header.
 */
export async function encryptOpfsBytes(
	plaintext: Uint8Array,
	key: CryptoKey,
	aad?: Uint8Array,
): Promise<Uint8Array> {
	if (!(plaintext instanceof Uint8Array)) {
		throw new OpfsCryptoError(
			"INVALID_INPUT",
			"Plaintext must be a Uint8Array",
		);
	}
	const webCrypto = getCrypto();
	const iv = webCrypto.getRandomValues(new Uint8Array(OPFS_CRYPTO_IV_BYTES));
	const algorithm: AesGcmParams =
		aad !== undefined
			? {
					name: "AES-GCM",
					iv,
					tagLength: AES_GCM_TAG_BITS,
					additionalData: toOwnedBytes(aad),
				}
			: {
					name: "AES-GCM",
					iv,
					tagLength: AES_GCM_TAG_BITS,
				};

	try {
		const cipherBuffer = await webCrypto.subtle.encrypt(
			algorithm,
			key,
			toOwnedBytes(plaintext),
		);
		const cipherBytes = new Uint8Array(cipherBuffer);
		const envelope = new Uint8Array(
			OPFS_CRYPTO_HEADER_BYTES + cipherBytes.byteLength,
		);
		envelope.set(OPFS_CRYPTO_MAGIC_BYTES, 0);
		envelope[OPFS_CRYPTO_MAGIC_BYTES.length] = OPFS_CRYPTO_VERSION;
		envelope.set(iv, OPFS_CRYPTO_MAGIC_BYTES.length + 1);
		envelope.set(cipherBytes, OPFS_CRYPTO_HEADER_BYTES);
		return envelope;
	} catch (err) {
		if (err instanceof OpfsCryptoError) {
			throw err;
		}
		throw new OpfsCryptoError(
			"ENCRYPTION_FAILED",
			"Failed to encrypt OPFS payload",
			{ cause: err },
		);
	}
}

/**
 * Detect whether a byte buffer matches the `NAIAENC1` v1 encrypted envelope
 * header and minimum length (`8 + 1 + 12 + 16 = 37` bytes).
 *
 * Used to distinguish legacy plaintext OPFS files during migration.
 */
export function isEncryptedOpfsPayload(bytes: Uint8Array): boolean {
	if (!(bytes instanceof Uint8Array)) {
		return false;
	}
	if (bytes.byteLength < OPFS_CRYPTO_MIN_PAYLOAD_BYTES) {
		return false;
	}
	if (!hasMagicPrefix(bytes)) {
		return false;
	}
	return bytes[OPFS_CRYPTO_MAGIC_BYTES.length] === OPFS_CRYPTO_VERSION;
}

/**
 * Decrypt a `NAIAENC1` v1 AES-256-GCM envelope.
 *
 * Strictly fail-closed: throws `OpfsCryptoError` on any format mismatch,
 * truncation, tampering, wrong key, or wrong AAD.
 */
export async function decryptOpfsBytes(
	payload: Uint8Array,
	key: CryptoKey,
	aad?: Uint8Array,
): Promise<Uint8Array> {
	if (!(payload instanceof Uint8Array)) {
		throw new OpfsCryptoError(
			"INVALID_INPUT",
			"Encrypted payload must be a Uint8Array",
		);
	}
	if (payload.byteLength < OPFS_CRYPTO_MAGIC_BYTES.length) {
		throw new OpfsCryptoError(
			"TRUNCATED_PAYLOAD",
			`Encrypted OPFS payload is too short (${payload.byteLength} bytes)`,
		);
	}
	if (!hasMagicPrefix(payload)) {
		throw new OpfsCryptoError(
			"INVALID_MAGIC",
			"Encrypted OPFS payload has an invalid magic header",
		);
	}
	if (payload.byteLength < OPFS_CRYPTO_MAGIC_BYTES.length + 1) {
		throw new OpfsCryptoError(
			"TRUNCATED_PAYLOAD",
			"Encrypted OPFS payload is missing version byte",
		);
	}
	const version = payload[OPFS_CRYPTO_MAGIC_BYTES.length];
	if (version !== OPFS_CRYPTO_VERSION) {
		throw new OpfsCryptoError(
			"UNSUPPORTED_VERSION",
			`Unsupported OPFS encryption version: 0x${version.toString(16).padStart(2, "0")}`,
		);
	}
	if (payload.byteLength < OPFS_CRYPTO_MIN_PAYLOAD_BYTES) {
		throw new OpfsCryptoError(
			"TRUNCATED_PAYLOAD",
			`Encrypted OPFS payload is shorter than minimum ${OPFS_CRYPTO_MIN_PAYLOAD_BYTES} bytes`,
		);
	}

	const iv = payload.subarray(
		OPFS_CRYPTO_MAGIC_BYTES.length + 1,
		OPFS_CRYPTO_HEADER_BYTES,
	);
	const ciphertext = payload.subarray(OPFS_CRYPTO_HEADER_BYTES);
	const { subtle } = getCrypto();
	const algorithm: AesGcmParams =
		aad !== undefined
			? {
					name: "AES-GCM",
					iv: toOwnedBytes(iv),
					tagLength: AES_GCM_TAG_BITS,
					additionalData: toOwnedBytes(aad),
				}
			: {
					name: "AES-GCM",
					iv: toOwnedBytes(iv),
					tagLength: AES_GCM_TAG_BITS,
				};

	try {
		const plainBuffer = await subtle.decrypt(
			algorithm,
			key,
			toOwnedBytes(ciphertext),
		);
		return new Uint8Array(plainBuffer);
	} catch (err) {
		if (err instanceof OpfsCryptoError) {
			throw err;
		}
		throw new OpfsCryptoError(
			"DECRYPTION_FAILED",
			"Failed to decrypt OPFS payload (authentication failed, wrong key, or wrong AAD)",
			{ cause: err },
		);
	}
}
