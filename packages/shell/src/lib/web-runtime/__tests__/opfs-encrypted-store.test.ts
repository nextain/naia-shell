import { describe, expect, it } from "vitest";
import { deriveAccountScopeKey } from "../opfs-account-scope";
import {
	deriveOpfsAesKey,
	isEncryptedOpfsPayload,
	OpfsCryptoError,
} from "../opfs-crypto";
import {
	makeEncryptedAccountOpfsStore,
	normalizeScopedRelPath,
} from "../opfs-encrypted-store";

/**
 * In-memory FileSystemDirectoryHandle / FileSystemFileHandle mock with
 * raw byte inspection and optional write-failure / abort tracking.
 */
class MemoryFileHandle {
	readonly kind = "file" as const;
	data = new Uint8Array(0);
	failOnWrite = false;
	failCreateWritable = false;
	abortedCount = 0;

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
		if (this.failCreateWritable) {
			throw new DOMException("Read-only quota error", "QuotaExceededError");
		}
		const chunks: Uint8Array[] = [];
		const self = this;
		return {
			async write(chunk: string | Uint8Array | ArrayBuffer | Blob) {
				if (self.failOnWrite) {
					throw new DOMException("Simulated write failure", "AbortError");
				}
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
			async abort() {
				self.abortedCount += 1;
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
		if (
			name === "" ||
			name === "." ||
			name === ".." ||
			name.includes("/") ||
			name.includes("\\")
		) {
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
		if (
			name === "" ||
			name === "." ||
			name === ".." ||
			name.includes("/") ||
			name.includes("\\")
		) {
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
				throw new DOMException(
					"Directory not empty",
					"InvalidModificationError",
				);
			}
			this.dirs.delete(name);
			return;
		}
		throw new DOMException(`Entry not found: ${name}`, "NotFoundError");
	}
}

function getRawMemoryFile(
	root: MemoryDirectoryHandle,
	scopeKey: string,
	segments: string[],
): MemoryFileHandle {
	let dir = root.dirs.get(".naia-accounts")?.dirs.get(scopeKey);
	if (!dir) {
		throw new Error(`Scope directory not found: ${scopeKey}`);
	}
	for (const seg of segments.slice(0, -1)) {
		dir = dir.dirs.get(seg);
		if (!dir) {
			throw new Error(`Nested directory not found: ${seg}`);
		}
	}
	const file = dir.files.get(segments[segments.length - 1]);
	if (!file) {
		throw new Error(`File not found: ${segments.join("/")}`);
	}
	return file;
}

function writeRawMemoryFile(
	root: MemoryDirectoryHandle,
	scopeKey: string,
	segments: string[],
	bytes: Uint8Array,
): MemoryFileHandle {
	let accountsDir = root.dirs.get(".naia-accounts");
	if (!accountsDir) {
		accountsDir = new MemoryDirectoryHandle(".naia-accounts");
		root.dirs.set(".naia-accounts", accountsDir);
	}
	let dir: MemoryDirectoryHandle | undefined = accountsDir.dirs.get(scopeKey);
	if (!dir) {
		dir = new MemoryDirectoryHandle(scopeKey);
		accountsDir.dirs.set(scopeKey, dir);
	}
	let currentDir: MemoryDirectoryHandle = dir;
	for (const seg of segments.slice(0, -1)) {
		let next: MemoryDirectoryHandle | undefined = currentDir.dirs.get(seg);
		if (!next) {
			next = new MemoryDirectoryHandle(seg);
			currentDir.dirs.set(seg, next);
		}
		currentDir = next;
	}
	const fileName = segments[segments.length - 1];
	const file = new MemoryFileHandle(fileName);
	file.data = new Uint8Array(bytes);
	currentDir.files.set(fileName, file);
	return file;
}

describe("opfs-encrypted-store", () => {
	const salt = new TextEncoder().encode("naia-opfs-store-test-salt-01");
	const testIterations = 1_000;

	async function makeTestKey(secret = "store-secret-key"): Promise<CryptoKey> {
		return deriveOpfsAesKey(secret, salt, testIterations);
	}

	it("roundtrips writeBytes/readBytes and writeText/readText on nested paths and stores NAIAENC1 ciphertext on disk", async () => {
		const root = new MemoryDirectoryHandle("opfs-root");
		const key = await makeTestKey();
		const store = makeEncryptedAccountOpfsStore({
			getRoot: async () => root as unknown as FileSystemDirectoryHandle,
			accountId: "alice@example.com",
			key,
		});

		const secretText = "비밀 노트: 공용 PC OPFS 암호화 테스트 2026";
		await store.writeText("work/sub/note.md", secretText);

		expect(await store.exists("work/sub/note.md")).toBe(true);
		expect(await store.readText("work/sub/note.md")).toBe(secretText);

		// Inspect raw bytes on disk: must be NAIAENC1 envelope and must not leak plaintext
		const scopeKey = await deriveAccountScopeKey("alice@example.com");
		const rawFile = getRawMemoryFile(root, scopeKey, [
			"work",
			"sub",
			"note.md",
		]);
		expect(isEncryptedOpfsPayload(rawFile.data)).toBe(true);
		const rawAscii = new TextDecoder("utf-8", { fatal: false }).decode(
			rawFile.data,
		);
		expect(rawAscii.startsWith("NAIAENC1")).toBe(true);
		expect(rawAscii).not.toContain("비밀 노트");
		expect(rawAscii).not.toContain("OPFS");

		// Binary roundtrip
		const bin = new Uint8Array([0, 1, 2, 127, 128, 254, 255]);
		await store.writeBytes("bin/data.bin", bin);
		expect(await store.readBytes("bin/data.bin")).toEqual(bin);

		// Delete file
		expect(await store.deleteFile("work/sub/note.md")).toBe(true);
		expect(await store.exists("work/sub/note.md")).toBe(false);
		expect(await store.readText("work/sub/note.md")).toBeNull();
		expect(await store.deleteFile("work/sub/note.md")).toBe(false);
	});

	it("rejects path traversal, leading slash, backslash, empty segments, and null bytes", async () => {
		const invalidPaths = [
			"",
			"/",
			"../a",
			"/abs/a",
			"a/../b",
			"a\\b",
			".",
			"..",
			"a/./b",
			"a//b",
			"a/b/",
			"a\0b",
		];

		for (const p of invalidPaths) {
			expect(() => normalizeScopedRelPath(p)).toThrow();
		}

		expect(normalizeScopedRelPath("work/sub/note.md")).toEqual([
			"work",
			"sub",
			"note.md",
		]);

		const root = new MemoryDirectoryHandle("opfs-root");
		const key = await makeTestKey();
		const store = makeEncryptedAccountOpfsStore({
			getRoot: async () => root as unknown as FileSystemDirectoryHandle,
			accountId: "alice@example.com",
			key,
		});

		for (const p of ["../a", "/abs/a", "a/../b", "a\\b", ""]) {
			await expect(store.writeText(p, "x")).rejects.toThrow();
			await expect(store.readText(p)).rejects.toThrow();
			await expect(store.exists(p)).rejects.toThrow();
			await expect(store.deleteFile(p)).rejects.toThrow();
		}
	});

	it("isolates accounts A and B and selectively removes only account A on clearAccount()", async () => {
		const root = new MemoryDirectoryHandle("opfs-root");
		const keyA = await makeTestKey("alice-secret");
		const keyB = await makeTestKey("bob-secret");
		const getRoot = async () => root as unknown as FileSystemDirectoryHandle;

		const storeA = makeEncryptedAccountOpfsStore({
			getRoot,
			accountId: "alice@example.com",
			key: keyA,
		});
		const storeB = makeEncryptedAccountOpfsStore({
			getRoot,
			accountId: "bob@example.com",
			key: keyB,
		});

		await storeA.writeText("docs/plan.md", "alice-plan");
		await storeB.writeText("docs/plan.md", "bob-plan");

		expect(await storeA.readText("docs/plan.md")).toBe("alice-plan");
		expect(await storeB.readText("docs/plan.md")).toBe("bob-plan");

		expect(await storeA.clearAccount()).toBe(true);
		expect(await storeA.exists("docs/plan.md")).toBe(false);
		expect(await storeA.readText("docs/plan.md")).toBeNull();
		expect(await storeA.clearAccount()).toBe(false);

		// Account B remains intact
		expect(await storeB.exists("docs/plan.md")).toBe(true);
		expect(await storeB.readText("docs/plan.md")).toBe("bob-plan");
	});

	it("blocks cross-file and cross-account ciphertext swap attacks via path-bound AAD (fail-closed)", async () => {
		const root = new MemoryDirectoryHandle("opfs-root");
		const sharedKey = await makeTestKey("same-key-for-swap-test");
		const getRoot = async () => root as unknown as FileSystemDirectoryHandle;

		const storeA = makeEncryptedAccountOpfsStore({
			getRoot,
			accountId: "alice@example.com",
			key: sharedKey,
		});
		const storeB = makeEncryptedAccountOpfsStore({
			getRoot,
			accountId: "bob@example.com",
			key: sharedKey,
		});

		await storeA.writeText("a.txt", "classified-a-content");
		const scopeA = await deriveAccountScopeKey("alice@example.com");
		const scopeB = await deriveAccountScopeKey("bob@example.com");
		const rawA = getRawMemoryFile(root, scopeA, ["a.txt"]).data;

		// Cross-file swap within same account: copy a.txt ciphertext to b.txt
		writeRawMemoryFile(root, scopeA, ["b.txt"], rawA);
		await expect(storeA.readText("b.txt")).rejects.toThrow(OpfsCryptoError);

		// Cross-account swap with same relative path and same key: copy A's a.txt to B's a.txt
		writeRawMemoryFile(root, scopeB, ["a.txt"], rawA);
		await expect(storeB.readText("a.txt")).rejects.toThrow(OpfsCryptoError);
	});

	it("reads legacy plaintext files and upgrades to NAIAENC1 only when autoMigratePlaintext is true", async () => {
		const root = new MemoryDirectoryHandle("opfs-root");
		const key = await makeTestKey();
		const getRoot = async () => root as unknown as FileSystemDirectoryHandle;
		const scopeKey = await deriveAccountScopeKey("legacy@example.com");
		const legacyPlaintext =
			"legacy unencrypted OPFS content before Phase 2 migration (long enough > 37B)";

		// 1. autoMigratePlaintext: false keeps plaintext on disk
		writeRawMemoryFile(
			root,
			scopeKey,
			["legacy", "keep-plain.txt"],
			new TextEncoder().encode(legacyPlaintext),
		);
		const storeNoMigrate = makeEncryptedAccountOpfsStore({
			getRoot,
			accountId: "legacy@example.com",
			key,
			autoMigratePlaintext: false,
		});
		expect(await storeNoMigrate.readText("legacy/keep-plain.txt")).toBe(
			legacyPlaintext,
		);
		const rawStillPlain = getRawMemoryFile(root, scopeKey, [
			"legacy",
			"keep-plain.txt",
		]).data;
		expect(isEncryptedOpfsPayload(rawStillPlain)).toBe(false);

		// 2. autoMigratePlaintext: true returns plaintext AND upgrades disk to NAIAENC1
		writeRawMemoryFile(
			root,
			scopeKey,
			["legacy", "upgrade.txt"],
			new TextEncoder().encode(legacyPlaintext),
		);
		const storeMigrate = makeEncryptedAccountOpfsStore({
			getRoot,
			accountId: "legacy@example.com",
			key,
			autoMigratePlaintext: true,
		});
		expect(await storeMigrate.readText("legacy/upgrade.txt")).toBe(
			legacyPlaintext,
		);
		const rawUpgraded = getRawMemoryFile(root, scopeKey, [
			"legacy",
			"upgrade.txt",
		]).data;
		expect(isEncryptedOpfsPayload(rawUpgraded)).toBe(true);
		// Subsequent read decrypts the newly migrated ciphertext cleanly
		expect(await storeMigrate.readText("legacy/upgrade.txt")).toBe(
			legacyPlaintext,
		);

		// 3. Best-effort migration: if re-write fails, read still succeeds with plaintext
		const failingFile = writeRawMemoryFile(
			root,
			scopeKey,
			["legacy", "readonly.txt"],
			new TextEncoder().encode(legacyPlaintext),
		);
		failingFile.failCreateWritable = true;
		expect(await storeMigrate.readText("legacy/readonly.txt")).toBe(
			legacyPlaintext,
		);
	});

	it("throws OpfsCryptoError on tampered ciphertext or wrong key, returns null on missing files, and aborts failed writes", async () => {
		const root = new MemoryDirectoryHandle("opfs-root");
		const key = await makeTestKey("correct-key");
		const wrongKey = await makeTestKey("wrong-key");
		const getRoot = async () => root as unknown as FileSystemDirectoryHandle;

		const store = makeEncryptedAccountOpfsStore({
			getRoot,
			accountId: "alice@example.com",
			key,
		});
		const storeWrongKey = makeEncryptedAccountOpfsStore({
			getRoot,
			accountId: "alice@example.com",
			key: wrongKey,
		});

		// Missing file returns null
		expect(await store.readBytes("does/not/exist.bin")).toBeNull();
		expect(await store.readText("does/not/exist.txt")).toBeNull();
		expect(await store.exists("does/not/exist.txt")).toBe(false);

		// Wrong key fails closed
		await store.writeText("secret.txt", "top-secret");
		await expect(storeWrongKey.readText("secret.txt")).rejects.toThrow(
			OpfsCryptoError,
		);

		// Tampered ciphertext fails closed
		const scopeKey = await deriveAccountScopeKey("alice@example.com");
		const rawFile = getRawMemoryFile(root, scopeKey, ["secret.txt"]);
		rawFile.data[rawFile.data.length - 1] ^= 0xff;
		await expect(store.readText("secret.txt")).rejects.toThrow(OpfsCryptoError);

		// Failed write calls best-effort abort()
		const failTarget = writeRawMemoryFile(
			root,
			scopeKey,
			["fail.txt"],
			new Uint8Array(0),
		);
		failTarget.failOnWrite = true;
		await expect(store.writeText("fail.txt", "data")).rejects.toThrow();
		expect(failTarget.abortedCount).toBe(1);
	});
});
