/**
 * Account-scoped OPFS directory isolation core module.
 *
 * Maps normalized account identifiers into deterministic SHA-256-derived
 * directory names (`acct_<32hex>`) under `.naia-accounts/` so raw emails,
 * special characters, and path-traversal segments never appear in OPFS paths.
 */

export const OPFS_ACCOUNTS_ROOT_DIR = ".naia-accounts";
export const GUEST_ACCOUNT_SCOPE = "guest";

const ACCOUNT_SCOPE_PREFIX = "acct_";
const ACCOUNT_SCOPE_HASH_BYTES = 16; // 32 lowercase hex chars
const ACCOUNT_SCOPE_PATTERN = /^(?:guest|acct_[0-9a-f]{32})$/;

function getSubtleCrypto(): SubtleCrypto {
	const subtle = globalThis.crypto?.subtle;
	if (!subtle) {
		throw new Error("WebCrypto subtle API is unavailable");
	}
	return subtle;
}

function bytesToHex(bytes: Uint8Array): string {
	let hex = "";
	for (let i = 0; i < bytes.length; i++) {
		hex += bytes[i].toString(16).padStart(2, "0");
	}
	return hex;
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

function assertSafeScopeKey(scopeKey: string): void {
	if (!ACCOUNT_SCOPE_PATTERN.test(scopeKey)) {
		throw new Error(`Invalid account OPFS scope key: ${scopeKey}`);
	}
}

/**
 * Derive a deterministic, filesystem-safe OPFS scope key for an account.
 *
 * - Normalizes `accountId` via `trim().toLowerCase()`.
 * - Empty, whitespace-only, `null`, or `undefined` returns `"guest"`.
 * - Non-empty values return `acct_<first 32 hex chars of SHA-256>`.
 */
export async function deriveAccountScopeKey(
	accountId?: string | null,
): Promise<string> {
	if (typeof accountId !== "string") {
		return GUEST_ACCOUNT_SCOPE;
	}
	const normalized = accountId.trim().toLowerCase();
	if (normalized.length === 0) {
		return GUEST_ACCOUNT_SCOPE;
	}
	const subtle = getSubtleCrypto();
	const encoded = new TextEncoder().encode(normalized);
	const digest = await subtle.digest("SHA-256", encoded);
	const prefixBytes = new Uint8Array(digest, 0, ACCOUNT_SCOPE_HASH_BYTES);
	return `${ACCOUNT_SCOPE_PREFIX}${bytesToHex(prefixBytes)}`;
}

/**
 * Resolve the account-isolated OPFS root directory handle at
 * `<root>/.naia-accounts/<scopeKey>`.
 */
export async function resolveAccountOpfsRoot(
	root: FileSystemDirectoryHandle,
	accountId?: string | null,
	opts?: { create?: boolean },
): Promise<FileSystemDirectoryHandle> {
	const create = opts?.create ?? true;
	const scopeKey = await deriveAccountScopeKey(accountId);
	assertSafeScopeKey(scopeKey);

	const accountsDir = await root.getDirectoryHandle(OPFS_ACCOUNTS_ROOT_DIR, {
		create,
	});
	return accountsDir.getDirectoryHandle(scopeKey, { create });
}

/**
 * Recursively remove only the specified account's OPFS scope directory.
 *
 * Returns `true` if the directory existed and was removed, or `false` if the
 * `.naia-accounts` root or the account scope directory did not exist.
 */
export async function clearAccountOpfsScope(
	root: FileSystemDirectoryHandle,
	accountId?: string | null,
): Promise<boolean> {
	const scopeKey = await deriveAccountScopeKey(accountId);
	assertSafeScopeKey(scopeKey);

	let accountsDir: FileSystemDirectoryHandle;
	try {
		accountsDir = await root.getDirectoryHandle(OPFS_ACCOUNTS_ROOT_DIR, {
			create: false,
		});
	} catch (err) {
		if (isNotFoundError(err)) {
			return false;
		}
		throw err;
	}

	try {
		await accountsDir.removeEntry(scopeKey, { recursive: true });
		return true;
	} catch (err) {
		if (isNotFoundError(err)) {
			return false;
		}
		throw err;
	}
}
