/**
 * Account-isolated encrypted OPFS file store with path-bound AAD and
 * optional best-effort plaintext migration.
 *
 * Builds on top of `opfs-account-scope.ts` and `opfs-crypto.ts`:
 * - Every file operation is strictly scoped under `.naia-accounts/<scopeKey>/`.
 * - Every encrypted file binds its AAD to `${aadPrefix}:${scopeKey}:${normalizedRelPath}`,
 *   preventing cross-file and cross-account ciphertext swap attacks.
 * - Encrypted files (`NAIAENC1` v1) are decrypted fail-closed (`OpfsCryptoError`);
 *   legacy unencrypted files can be read and optionally upgraded in-place.
 */

import {
	clearAccountOpfsScope,
	deriveAccountScopeKey,
	resolveAccountOpfsRoot,
} from "./opfs-account-scope";
import {
	decryptOpfsBytes,
	encryptOpfsBytes,
	isEncryptedOpfsPayload,
} from "./opfs-crypto";

export const OPFS_STORE_DEFAULT_AAD_PREFIX = "naia-opfs-v1";

export interface EncryptedAccountOpfsStoreOptions {
	getRoot: () => Promise<FileSystemDirectoryHandle>;
	accountId?: string | null;
	key: CryptoKey;
	aadPrefix?: string;
	autoMigratePlaintext?: boolean;
}

export interface EncryptedAccountOpfsStore {
	writeBytes(relPath: string, plaintext: Uint8Array): Promise<void>;
	writeText(relPath: string, text: string): Promise<void>;
	readBytes(relPath: string): Promise<Uint8Array | null>;
	readText(relPath: string): Promise<string | null>;
	exists(relPath: string): Promise<boolean>;
	deleteFile(relPath: string): Promise<boolean>;
	clearAccount(): Promise<boolean>;
}

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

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

/**
 * Validate and split an account-scoped relative OPFS path into safe segments.
 *
 * Strictly rejects empty paths, leading/trailing `/`, empty segments (`//`),
 * `.`, `..`, backslashes (`\`), and null bytes (`\0`).
 */
export function normalizeScopedRelPath(relPath: string): string[] {
	if (typeof relPath !== "string" || relPath.length === 0) {
		throw new Error("OPFS relative path must be a non-empty string");
	}
	if (relPath.includes("\0")) {
		throw new Error("OPFS relative path must not contain null bytes");
	}
	if (relPath.includes("\\")) {
		throw new Error("OPFS relative path must not contain backslashes");
	}
	if (relPath.startsWith("/") || relPath.endsWith("/")) {
		throw new Error(
			`OPFS relative path must not start or end with '/': ${relPath}`,
		);
	}

	const segments = relPath.split("/");
	for (const seg of segments) {
		if (seg.length === 0 || seg === "." || seg === "..") {
			throw new Error(`Invalid OPFS relative path segment in: ${relPath}`);
		}
	}
	return segments;
}

function buildFileAad(
	aadPrefix: string,
	scopeKey: string,
	segments: string[],
): Uint8Array {
	const normalizedRelPath = segments.join("/");
	return textEncoder.encode(`${aadPrefix}:${scopeKey}:${normalizedRelPath}`);
}

async function writeEncryptedToFileHandle(
	fileHandle: FileSystemFileHandle,
	plaintext: Uint8Array,
	key: CryptoKey,
	aad: Uint8Array,
): Promise<void> {
	const encrypted = await encryptOpfsBytes(plaintext, key, aad);
	const writable = await fileHandle.createWritable();
	try {
		await writable.write(toOwnedBytes(encrypted));
		await writable.close();
	} catch (err) {
		if (typeof writable.abort === "function") {
			await writable.abort().catch(() => {});
		}
		throw err;
	}
}

async function resolveParentDirectory(
	root: FileSystemDirectoryHandle,
	accountId: string | null | undefined,
	segments: string[],
	create: boolean,
): Promise<FileSystemDirectoryHandle | null> {
	let dir: FileSystemDirectoryHandle;
	try {
		dir = await resolveAccountOpfsRoot(root, accountId, { create });
		for (let i = 0; i < segments.length - 1; i++) {
			dir = await dir.getDirectoryHandle(segments[i], { create });
		}
		return dir;
	} catch (err) {
		if (!create && isNotFoundError(err)) {
			return null;
		}
		throw err;
	}
}

/**
 * Create an account-scoped encrypted OPFS file store.
 */
export function makeEncryptedAccountOpfsStore(
	opts: EncryptedAccountOpfsStoreOptions,
): EncryptedAccountOpfsStore {
	const aadPrefix = opts.aadPrefix ?? OPFS_STORE_DEFAULT_AAD_PREFIX;
	const autoMigratePlaintext = opts.autoMigratePlaintext === true;
	let scopeKeyPromise: Promise<string> | null = null;

	const getScopeKey = (): Promise<string> => {
		if (!scopeKeyPromise) {
			scopeKeyPromise = deriveAccountScopeKey(opts.accountId);
		}
		return scopeKeyPromise;
	};

	const writeBytes = async (
		relPath: string,
		plaintext: Uint8Array,
	): Promise<void> => {
		const segments = normalizeScopedRelPath(relPath);
		const [root, scopeKey] = await Promise.all([
			opts.getRoot(),
			getScopeKey(),
		]);
		const parentDir = await resolveParentDirectory(
			root,
			opts.accountId,
			segments,
			true,
		);
		if (!parentDir) {
			throw new Error(`Failed to resolve OPFS directory for path: ${relPath}`);
		}
		const fileName = segments[segments.length - 1];
		const fileHandle = await parentDir.getFileHandle(fileName, {
			create: true,
		});
		const aad = buildFileAad(aadPrefix, scopeKey, segments);
		await writeEncryptedToFileHandle(fileHandle, plaintext, opts.key, aad);
	};

	const writeText = async (relPath: string, text: string): Promise<void> => {
		await writeBytes(relPath, textEncoder.encode(text));
	};

	const readBytes = async (relPath: string): Promise<Uint8Array | null> => {
		const segments = normalizeScopedRelPath(relPath);
		const [root, scopeKey] = await Promise.all([
			opts.getRoot(),
			getScopeKey(),
		]);
		const parentDir = await resolveParentDirectory(
			root,
			opts.accountId,
			segments,
			false,
		);
		if (!parentDir) {
			return null;
		}

		let fileHandle: FileSystemFileHandle;
		try {
			fileHandle = await parentDir.getFileHandle(
				segments[segments.length - 1],
				{ create: false },
			);
		} catch (err) {
			if (isNotFoundError(err)) {
				return null;
			}
			throw err;
		}

		const file = await fileHandle.getFile();
		const raw = new Uint8Array(await file.arrayBuffer());
		const aad = buildFileAad(aadPrefix, scopeKey, segments);

		if (isEncryptedOpfsPayload(raw)) {
			return decryptOpfsBytes(raw, opts.key, aad);
		}

		if (autoMigratePlaintext) {
			try {
				await writeEncryptedToFileHandle(fileHandle, raw, opts.key, aad);
			} catch {
				// Best-effort plaintext upgrade: do not break read on write failure.
			}
		}

		return raw;
	};

	const readText = async (relPath: string): Promise<string | null> => {
		const bytes = await readBytes(relPath);
		return bytes === null ? null : textDecoder.decode(bytes);
	};

	const exists = async (relPath: string): Promise<boolean> => {
		const segments = normalizeScopedRelPath(relPath);
		const root = await opts.getRoot();
		const parentDir = await resolveParentDirectory(
			root,
			opts.accountId,
			segments,
			false,
		);
		if (!parentDir) {
			return false;
		}
		try {
			await parentDir.getFileHandle(segments[segments.length - 1], {
				create: false,
			});
			return true;
		} catch (err) {
			if (isNotFoundError(err)) {
				return false;
			}
			throw err;
		}
	};

	const deleteFile = async (relPath: string): Promise<boolean> => {
		const segments = normalizeScopedRelPath(relPath);
		const root = await opts.getRoot();
		const parentDir = await resolveParentDirectory(
			root,
			opts.accountId,
			segments,
			false,
		);
		if (!parentDir) {
			return false;
		}
		try {
			await parentDir.removeEntry(segments[segments.length - 1]);
			return true;
		} catch (err) {
			if (isNotFoundError(err)) {
				return false;
			}
			throw err;
		}
	};

	const clearAccount = async (): Promise<boolean> => {
		const root = await opts.getRoot();
		return clearAccountOpfsScope(root, opts.accountId);
	};

	return {
		writeBytes,
		writeText,
		readBytes,
		readText,
		exists,
		deleteFile,
		clearAccount,
	};
}
