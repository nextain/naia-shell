/**
 * Per-account OPFS session key lifecycle manager.
 *
 * Manages per-account 16-byte random `.salt` persistence, PBKDF2-HMAC-SHA-256
 * AES-256-GCM key derivation, in-memory store caching with secret-fingerprint
 * validation, concurrent open serialization, and explicit lock/wipe operations
 * for login, logout, and public-PC reset flows.
 */

import {
	clearAccountOpfsScope,
	deriveAccountScopeKey,
	resolveAccountOpfsRoot,
} from "./opfs-account-scope";
import { deriveOpfsAesKey, OpfsCryptoError } from "./opfs-crypto";
import {
	type EncryptedAccountOpfsStore,
	makeEncryptedAccountOpfsStore,
} from "./opfs-encrypted-store";

export const OPFS_ACCOUNT_SALT_FILE = ".salt";
export const OPFS_ACCOUNT_SALT_BYTES = 16;

export interface AccountOpfsSessionManagerOptions {
	getRoot: () => Promise<FileSystemDirectoryHandle>;
	iterations?: number;
	aadPrefix?: string;
	autoMigratePlaintext?: boolean;
}

export interface AccountOpfsSessionManager {
	openAccountStore(
		accountId: string | null | undefined,
		secret: string,
	): Promise<EncryptedAccountOpfsStore>;
	lockAccount(accountId?: string | null): Promise<void>;
	lockAll(): void;
	wipeAccount(accountId?: string | null): Promise<boolean>;
}

interface CachedAccountSession {
	secretFingerprint: string;
	key: CryptoKey;
	store: EncryptedAccountOpfsStore;
}

interface InFlightAccountOpen {
	secretFingerprint: string;
	promise: Promise<EncryptedAccountOpfsStore>;
	globalGen: number;
	scopeGen: number;
}

const textEncoder = new TextEncoder();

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

function isNotFoundError(err: unknown): boolean {
	if (typeof DOMException !== "undefined" && err instanceof DOMException) {
		return err.name === "NotFoundError";
	}
	if (typeof err === "object" && err !== null && "name" in err) {
		return (err as { name?: unknown }).name === "NotFoundError";
	}
	return false;
}

function toOwnedBytes(bytes: Uint8Array): Uint8Array<ArrayBuffer> {
	const copy = new Uint8Array(bytes.byteLength);
	copy.set(bytes);
	return copy;
}

function bytesToHex(bytes: Uint8Array): string {
	let hex = "";
	for (let i = 0; i < bytes.length; i++) {
		hex += bytes[i].toString(16).padStart(2, "0");
	}
	return hex;
}

async function fingerprintSecret(secret: string): Promise<string> {
	if (typeof secret !== "string" || secret.length === 0) {
		throw new OpfsCryptoError(
			"INVALID_INPUT",
			"OPFS session secret must be a non-empty string",
		);
	}
	const { subtle } = getCrypto();
	const digest = await subtle.digest("SHA-256", textEncoder.encode(secret));
	return bytesToHex(new Uint8Array(digest));
}

/**
 * Load an existing 16-byte `.salt` from `.naia-accounts/<scopeKey>/.salt`, or
 * create and persist a fresh 16-byte random salt if it does not exist yet.
 *
 * Fail-closed contract: if `.salt` exists with any length other than 16 bytes,
 * throws `OpfsCryptoError` without overwriting the file so existing ciphertext
 * is never silently rendered unrecoverable.
 */
export async function getOrCreateAccountSalt(
	root: FileSystemDirectoryHandle,
	accountId?: string | null,
): Promise<Uint8Array> {
	const accountDir = await resolveAccountOpfsRoot(root, accountId, {
		create: true,
	});

	try {
		const existingHandle = await accountDir.getFileHandle(
			OPFS_ACCOUNT_SALT_FILE,
			{ create: false },
		);
		const existingFile = await existingHandle.getFile();
		const existingBytes = new Uint8Array(await existingFile.arrayBuffer());
		if (existingBytes.byteLength !== OPFS_ACCOUNT_SALT_BYTES) {
			throw new OpfsCryptoError(
				"INVALID_INPUT",
				`Corrupted OPFS account salt length: expected ${OPFS_ACCOUNT_SALT_BYTES} bytes, got ${existingBytes.byteLength}`,
			);
		}
		return existingBytes;
	} catch (err) {
		if (!isNotFoundError(err)) {
			throw err;
		}
	}

	const salt = getCrypto().getRandomValues(
		new Uint8Array(OPFS_ACCOUNT_SALT_BYTES),
	);
	const fileHandle = await accountDir.getFileHandle(OPFS_ACCOUNT_SALT_FILE, {
		create: true,
	});
	const writable = await fileHandle.createWritable();
	try {
		await writable.write(toOwnedBytes(salt));
		await writable.close();
	} catch (err) {
		if (typeof writable.abort === "function") {
			await writable.abort().catch(() => {});
		}
		throw err;
	}
	return salt;
}

/**
 * Create a per-account OPFS session key & encrypted store lifecycle manager.
 */
export function makeAccountOpfsSessionManager(
	opts: AccountOpfsSessionManagerOptions,
): AccountOpfsSessionManager {
	const cache = new Map<string, CachedAccountSession>();
	const inFlight = new Map<string, InFlightAccountOpen>();
	const scopeGenerations = new Map<string, number>();
	let globalGen = 0;

	const getScopeGen = (scopeKey: string): number =>
		scopeGenerations.get(scopeKey) ?? 0;

	const bumpScopeGen = (scopeKey: string): void => {
		scopeGenerations.set(scopeKey, getScopeGen(scopeKey) + 1);
	};

	const openAccountStore = async (
		accountId: string | null | undefined,
		secret: string,
	): Promise<EncryptedAccountOpfsStore> => {
		const [scopeKey, secretFingerprint] = await Promise.all([
			deriveAccountScopeKey(accountId),
			fingerprintSecret(secret),
		]);

		while (true) {
			const cached = cache.get(scopeKey);
			if (cached && cached.secretFingerprint === secretFingerprint) {
				return cached.store;
			}

			const active = inFlight.get(scopeKey);
			if (active) {
				if (
					active.secretFingerprint === secretFingerprint &&
					active.globalGen === globalGen &&
					active.scopeGen === getScopeGen(scopeKey)
				) {
					return active.promise;
				}
				await active.promise.catch(() => {});
				continue;
			}

			const startGlobalGen = globalGen;
			const startScopeGen = getScopeGen(scopeKey);

			const entry: InFlightAccountOpen = {
				secretFingerprint,
				globalGen: startGlobalGen,
				scopeGen: startScopeGen,
				promise: (async () => {
					const root = await opts.getRoot();
					const salt = await getOrCreateAccountSalt(root, accountId);
					const key = await deriveOpfsAesKey(secret, salt, opts.iterations);
					const store = makeEncryptedAccountOpfsStore({
						getRoot: opts.getRoot,
						accountId,
						key,
						aadPrefix: opts.aadPrefix,
						autoMigratePlaintext: opts.autoMigratePlaintext,
					});
					if (
						globalGen === startGlobalGen &&
						getScopeGen(scopeKey) === startScopeGen
					) {
						cache.set(scopeKey, { secretFingerprint, key, store });
					}
					return store;
				})(),
			};

			inFlight.set(scopeKey, entry);
			try {
				return await entry.promise;
			} finally {
				if (inFlight.get(scopeKey) === entry) {
					inFlight.delete(scopeKey);
				}
			}
		}
	};

	const lockAccount = async (accountId?: string | null): Promise<void> => {
		const scopeKey = await deriveAccountScopeKey(accountId);
		bumpScopeGen(scopeKey);
		cache.delete(scopeKey);
		inFlight.delete(scopeKey);
	};

	const lockAll = (): void => {
		globalGen += 1;
		cache.clear();
		inFlight.clear();
	};

	const wipeAccount = async (accountId?: string | null): Promise<boolean> => {
		const scopeKey = await deriveAccountScopeKey(accountId);
		const pending = inFlight.get(scopeKey);
		bumpScopeGen(scopeKey);
		cache.delete(scopeKey);
		inFlight.delete(scopeKey);
		if (pending) {
			await pending.promise.catch(() => {});
		}
		cache.delete(scopeKey);
		const root = await opts.getRoot();
		return clearAccountOpfsScope(root, accountId);
	};

	return {
		openAccountStore,
		lockAccount,
		lockAll,
		wipeAccount,
	};
}
