import { describe, expect, it } from "vitest";
import {
	clearAccountOpfsScope,
	deriveAccountScopeKey,
	resolveAccountOpfsRoot,
} from "../opfs-account-scope";
import {
	deriveOpfsAesKey,
	decryptOpfsBytes,
	encryptOpfsBytes,
	isEncryptedOpfsPayload,
	OpfsCryptoError,
} from "../opfs-crypto";

/**
 * In-memory FileSystemDirectoryHandle mock for OPFS account isolation tests.
 */
class MemoryFileHandle {
	readonly kind = "file" as const;
	private data = new Uint8Array(0);

	constructor(readonly name: string) {}

	async getFile(): Promise<File> {
		const bytes = new Uint8Array(this.data);
		return {
			name: this.name,
			size: bytes.byteLength,
			async text() {
				return new TextDecoder().decode(bytes);
			},
			async arrayBuffer() {
				return bytes.buffer;
			},
		} as unknown as File;
	}

	async createWritable(): Promise<FileSystemWritableFileStream> {
		const chunks: Uint8Array[] = [];
		const self = this;
		return {
			async write(chunk: string | Uint8Array | ArrayBuffer | Blob) {
				if (typeof chunk === "string") {
					chunks.push(new TextEncoder().encode(chunk));
				} else if (chunk instanceof Uint8Array) {
					chunks.push(new Uint8Array(chunk));
				} else if (chunk instanceof ArrayBuffer) {
					chunks.push(new Uint8Array(chunk));
				} else if (chunk && typeof chunk.arrayBuffer === "function") {
					chunks.push(new Uint8Array(await chunk.arrayBuffer()));
				}
			},
			async close() {
				const total = chunks.reduce((acc, c) => acc + c.byteLength, 0);
				const merged = new Uint8Array(total);
				let offset = 0;
				for (const c of chunks) {
					merged.set(c, offset);
					offset += c.byteLength;
				}
				self.data = merged;
			},
		} as unknown as FileSystemWritableFileStream;
	}
}

class MemoryDirectoryHandle {
	readonly kind = "directory" as const;
	readonly dirs = new Map<string, MemoryDirectoryHandle>();
	readonly files = new Map<string, MemoryFileHandle>();

	constructor(readonly name: string) {}

	async getDirectoryHandle(
		name: string,
		options?: FileSystemGetDirectoryOptions,
	): Promise<FileSystemDirectoryHandle> {
		if (name === "" || name === "." || name === ".." || name.includes("/") || name.includes("\\")) {
			throw new TypeError(`Invalid directory entry name: ${name}`);
		}
		const existing = this.dirs.get(name);
		if (existing) {
			return existing as unknown as FileSystemDirectoryHandle;
		}
		if (options?.create) {
			const created = new MemoryDirectoryHandle(name);
			this.dirs.set(name, created);
			return created as unknown as FileSystemDirectoryHandle;
		}
		throw new DOMException(`Directory not found: ${name}`, "NotFoundError");
	}

	async getFileHandle(
		name: string,
		options?: FileSystemGetFileOptions,
	): Promise<FileSystemFileHandle> {
		if (name === "" || name === "." || name === ".." || name.includes("/") || name.includes("\\")) {
			throw new TypeError(`Invalid file entry name: ${name}`);
		}
		const existing = this.files.get(name);
		if (existing) {
			return existing as unknown as FileSystemFileHandle;
		}
		if (options?.create) {
			const created = new MemoryFileHandle(name);
			this.files.set(name, created);
			return created as unknown as FileSystemFileHandle;
		}
		throw new DOMException(`File not found: ${name}`, "NotFoundError");
	}

	async removeEntry(
		name: string,
		options?: FileSystemRemoveOptions,
	): Promise<void> {
		if (this.files.has(name)) {
			this.files.delete(name);
			return;
		}
		const dir = this.dirs.get(name);
		if (dir) {
			if (!options?.recursive && (dir.dirs.size > 0 || dir.files.size > 0)) {
				throw new DOMException("Directory not empty", "InvalidModificationError");
			}
			this.dirs.delete(name);
			return;
		}
		throw new DOMException(`Entry not found: ${name}`, "NotFoundError");
	}
}

async function writeTextFile(
	dir: FileSystemDirectoryHandle,
	fileName: string,
	content: string,
): Promise<void> {
	const fh = await dir.getFileHandle(fileName, { create: true });
	const writable = await fh.createWritable();
	await writable.write(content);
	await writable.close();
}

async function readTextFile(
	dir: FileSystemDirectoryHandle,
	fileName: string,
): Promise<string | null> {
	try {
		const fh = await dir.getFileHandle(fileName, { create: false });
		const file = await fh.getFile();
		return await file.text();
	} catch (err) {
		if (err instanceof DOMException && err.name === "NotFoundError") {
			return null;
		}
		throw err;
	}
}

describe("opfs-account-scope", () => {
	it("derives deterministic acct_<32hex> keys with trim/lowercase normalization and no raw email exposure", async () => {
		const key1 = await deriveAccountScopeKey("User@Example.COM");
		const key2 = await deriveAccountScopeKey("  user@example.com \n");
		const key3 = await deriveAccountScopeKey("other@example.com");

		expect(key1).toMatch(/^acct_[0-9a-f]{32}$/);
		expect(key1).toBe(key2);
		expect(key1).not.toBe(key3);
		expect(key1).not.toContain("user");
		expect(key1).not.toContain("example");
		expect(key1).not.toContain("@");
	});

	it("maps empty, whitespace, null, and undefined accountId to guest", async () => {
		expect(await deriveAccountScopeKey("")).toBe("guest");
		expect(await deriveAccountScopeKey("   \t\n ")).toBe("guest");
		expect(await deriveAccountScopeKey(null)).toBe("guest");
		expect(await deriveAccountScopeKey(undefined)).toBe("guest");
	});

	it("safely hashes path-traversal and separator inputs without exposing them", async () => {
		const traversal = await deriveAccountScopeKey("../admin");
		const nested = await deriveAccountScopeKey("a/b\\c");

		expect(traversal).toMatch(/^acct_[0-9a-f]{32}$/);
		expect(nested).toMatch(/^acct_[0-9a-f]{32}$/);
		expect(traversal).not.toContain("..");
		expect(traversal).not.toContain("/");
		expect(nested).not.toContain("/");
		expect(nested).not.toContain("\\");
		expect(traversal).not.toBe(nested);
	});

	it("isolates accounts A and B under .naia-accounts/<scopeKey> and clears only account A", async () => {
		const root = new MemoryDirectoryHandle("opfs-root");
		const rootHandle = root as unknown as FileSystemDirectoryHandle;

		const dirA = await resolveAccountOpfsRoot(rootHandle, "alice@example.com");
		const dirB = await resolveAccountOpfsRoot(rootHandle, "bob@example.com");
		const dirTraversal = await resolveAccountOpfsRoot(rootHandle, "../admin");

		await writeTextFile(dirA, "secret.txt", "alice-only-data");
		await writeTextFile(dirB, "secret.txt", "bob-only-data");
		await writeTextFile(dirTraversal, "secret.txt", "traversal-isolated");

		expect(await readTextFile(dirA, "secret.txt")).toBe("alice-only-data");
		expect(await readTextFile(dirB, "secret.txt")).toBe("bob-only-data");
		expect(await readTextFile(dirTraversal, "secret.txt")).toBe(
			"traversal-isolated",
		);

		// Verify physical directory layout: .naia-accounts/<scopeKey>
		const accountsDir = root.dirs.get(".naia-accounts");
		expect(accountsDir).toBeDefined();
		const scopeA = await deriveAccountScopeKey("alice@example.com");
		const scopeB = await deriveAccountScopeKey("bob@example.com");
		expect(accountsDir?.dirs.has(scopeA)).toBe(true);
		expect(accountsDir?.dirs.has(scopeB)).toBe(true);

		// Clearing account A removes A without touching B
		expect(await clearAccountOpfsScope(rootHandle, "alice@example.com")).toBe(
			true,
		);
		expect(accountsDir?.dirs.has(scopeA)).toBe(false);
		expect(accountsDir?.dirs.has(scopeB)).toBe(true);

		// Re-resolving B still has B's data
		const dirBAfter = await resolveAccountOpfsRoot(
			rootHandle,
			"bob@example.com",
			{ create: false },
		);
		expect(await readTextFile(dirBAfter, "secret.txt")).toBe("bob-only-data");

		// Re-resolving A with create:false throws NotFoundError
		await expect(
			resolveAccountOpfsRoot(rootHandle, "alice@example.com", {
				create: false,
			}),
		).rejects.toThrow();

		// Clearing absent account returns false without throwing
		expect(await clearAccountOpfsScope(rootHandle, "alice@example.com")).toBe(
			false,
		);
		expect(
			await clearAccountOpfsScope(
				new MemoryDirectoryHandle("empty-root") as unknown as FileSystemDirectoryHandle,
				"nobody@example.com",
			),
		).toBe(false);
	});
});

describe("opfs-crypto (AES-256-GCM)", () => {
	const salt = new TextEncoder().encode("naia-opfs-test-salt-01");
	const testIterations = 1_000;

	it("derives non-extractable AES-256-GCM key and roundtrips empty, UTF-8 Korean, and large binary payloads", async () => {
		const key = await deriveOpfsAesKey("test-passphrase", salt, testIterations);
		expect(key.extractable).toBe(false);
		expect(key.algorithm.name).toBe("AES-GCM");
		expect((key.algorithm as AesKeyAlgorithm).length).toBe(256);

		// 1. Empty payload
		const emptyPlain = new Uint8Array(0);
		const emptyEnc = await encryptOpfsBytes(emptyPlain, key);
		expect(emptyEnc.byteLength).toBe(37); // 8 magic + 1 ver + 12 iv + 0 ct + 16 tag
		expect(isEncryptedOpfsPayload(emptyEnc)).toBe(true);
		expect(await decryptOpfsBytes(emptyEnc, key)).toEqual(emptyPlain);

		// 2. UTF-8 Korean text with AAD
		const koreanPlain = new TextEncoder().encode(
			"안녕하세요, 공용 PC에서도 안전하게 암호화됩니다! 🔒",
		);
		const aad = new TextEncoder().encode("acct_0123456789abcdef:/notes.md");
		const koreanEnc = await encryptOpfsBytes(koreanPlain, key, aad);
		expect(isEncryptedOpfsPayload(koreanEnc)).toBe(true);
		expect(await decryptOpfsBytes(koreanEnc, key, aad)).toEqual(koreanPlain);

		// 3. Large binary payload (128 KiB)
		const largePlain = new Uint8Array(128 * 1024);
		for (let i = 0; i < largePlain.length; i++) {
			largePlain[i] = (i * 31) & 0xff;
		}
		const largeEnc = await encryptOpfsBytes(largePlain, key);
		expect(await decryptOpfsBytes(largeEnc, key)).toEqual(largePlain);
	});

	it("generates distinct random IVs and ciphertexts for identical plaintext", async () => {
		const key = await deriveOpfsAesKey("same-secret", salt, testIterations);
		const plaintext = new TextEncoder().encode("identical plaintext content");

		const enc1 = await encryptOpfsBytes(plaintext, key);
		const enc2 = await encryptOpfsBytes(plaintext, key);

		const iv1 = enc1.subarray(9, 21);
		const iv2 = enc2.subarray(9, 21);
		expect(iv1).not.toEqual(iv2);
		expect(enc1).not.toEqual(enc2);

		expect(await decryptOpfsBytes(enc1, key)).toEqual(plaintext);
		expect(await decryptOpfsBytes(enc2, key)).toEqual(plaintext);
	});

	it("fails closed with OpfsCryptoError on tampering, wrong key, wrong AAD, truncation, bad magic, or bad version", async () => {
		const key = await deriveOpfsAesKey("correct-secret", salt, testIterations);
		const wrongKey = await deriveOpfsAesKey(
			"wrong-secret",
			salt,
			testIterations,
		);
		const aad = new TextEncoder().encode("file:config.json");
		const wrongAad = new TextEncoder().encode("file:other.json");
		const plaintext = new TextEncoder().encode('{"theme":"dark"}');

		const encrypted = await encryptOpfsBytes(plaintext, key, aad);

		// 1-byte tamper in ciphertext/tag
		const tampered = new Uint8Array(encrypted);
		tampered[tampered.length - 1] ^= 0x01;
		await expect(decryptOpfsBytes(tampered, key, aad)).rejects.toThrow(
			OpfsCryptoError,
		);

		// 1-byte tamper in IV
		const tamperedIv = new Uint8Array(encrypted);
		tamperedIv[10] ^= 0x80;
		await expect(decryptOpfsBytes(tamperedIv, key, aad)).rejects.toThrow(
			OpfsCryptoError,
		);

		// Wrong key
		await expect(decryptOpfsBytes(encrypted, wrongKey, aad)).rejects.toThrow(
			OpfsCryptoError,
		);

		// Wrong AAD / missing AAD
		await expect(decryptOpfsBytes(encrypted, key, wrongAad)).rejects.toThrow(
			OpfsCryptoError,
		);
		await expect(decryptOpfsBytes(encrypted, key)).rejects.toThrow(
			OpfsCryptoError,
		);

		// Truncated payload (< 37 bytes)
		const truncated = encrypted.subarray(0, 36);
		await expect(decryptOpfsBytes(truncated, key, aad)).rejects.toThrow(
			OpfsCryptoError,
		);

		// Bad magic
		const badMagic = new Uint8Array(encrypted);
		badMagic[0] = 0x58; // 'X'
		await expect(decryptOpfsBytes(badMagic, key, aad)).rejects.toThrow(
			OpfsCryptoError,
		);

		// Bad version
		const badVersion = new Uint8Array(encrypted);
		badVersion[8] = 0x02;
		await expect(decryptOpfsBytes(badVersion, key, aad)).rejects.toThrow(
			OpfsCryptoError,
		);
	});

	it("distinguishes legacy plaintext from NAIAENC1 payloads via isEncryptedOpfsPayload", async () => {
		const key = await deriveOpfsAesKey("migration-secret", salt, testIterations);
		const plaintext = new TextEncoder().encode(
			"plain legacy OPFS content longer than 37 bytes for testing migration detection",
		);
		const encrypted = await encryptOpfsBytes(plaintext, key);

		expect(isEncryptedOpfsPayload(plaintext)).toBe(false);
		expect(isEncryptedOpfsPayload(new Uint8Array(0))).toBe(false);
		expect(isEncryptedOpfsPayload(encrypted.subarray(0, 36))).toBe(false);
		expect(isEncryptedOpfsPayload(encrypted)).toBe(true);

		const wrongVersion = new Uint8Array(encrypted);
		wrongVersion[8] = 0x02;
		expect(isEncryptedOpfsPayload(wrongVersion)).toBe(false);
	});
});
