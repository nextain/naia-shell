import { describe, expect, it } from "vitest";
import {
	deriveAccountScopeKey,
	OPFS_ACCOUNTS_ROOT_DIR,
} from "../opfs-account-scope";
import { isEncryptedOpfsPayload, OpfsCryptoError } from "../opfs-crypto";
import {
	getOrCreateAccountSalt,
	makeAccountOpfsSessionManager,
	OPFS_ACCOUNT_SALT_BYTES,
	OPFS_ACCOUNT_SALT_FILE,
} from "../opfs-session-key";

/**
 * In-memory FileSystemDirectoryHandle / FileSystemFileHandle mock with
 * raw byte inspection, write counting, optional async delay (for race tests),
 * and write-failure / abort tracking.
 */
class MemoryFileHandle {
	readonly kind = "file" as const;
	data = new Uint8Array(0);
	failOnWrite = false;
	abortedCount = 0;
	writeCloseCount = 0;
	writeDelayMs = 0;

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
				if (self.writeDelayMs > 0) {
					await new Promise((resolve) => setTimeout(resolve, self.writeDelayMs));
				}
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
				self.writeCloseCount += 1;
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
	saltWriteDelayMs = 0;
	failSaltWrite = false;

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
			created.saltWriteDelayMs = this.saltWriteDelayMs;
			created.failSaltWrite = this.failSaltWrite;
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
			if (name === OPFS_ACCOUNT_SALT_FILE) {
				created.writeDelayMs = this.saltWriteDelayMs;
				created.failOnWrite = this.failSaltWrite;
			}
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

function getRawScopeDir(
	root: MemoryDirectoryHandle,
	scopeKey: string,
): MemoryDirectoryHandle | undefined {
	return root.dirs.get(OPFS_ACCOUNTS_ROOT_DIR)?.dirs.get(scopeKey);
}

const TEST_ITERATIONS = 1_000;

describe("opfs-session-key", () => {
	it("creates a 16-byte .salt on first open, caches store, and reuses .salt after lockAccount/lockAll", async () => {
		const root = new MemoryDirectoryHandle("opfs-root");
		const manager = makeAccountOpfsSessionManager({
			getRoot: async () => root as unknown as FileSystemDirectoryHandle,
			iterations: TEST_ITERATIONS,
		});

		const accountA = "Alice@Example.com";
		const scopeA = await deriveAccountScopeKey(accountA);

		const store1 = await manager.openAccountStore(accountA, "session-secret-a");
		const saltFile = getRawScopeDir(root, scopeA)?.files.get(
			OPFS_ACCOUNT_SALT_FILE,
		);
		expect(saltFile).toBeDefined();
		expect(saltFile?.data.byteLength).toBe(OPFS_ACCOUNT_SALT_BYTES);
		expect(OPFS_ACCOUNT_SALT_BYTES).toBe(16);
		const initialSalt = new Uint8Array(saltFile!.data);

		await store1.writeText("notes/todo.txt", "계정 A 기밀 메모");
		const rawNote = getRawScopeDir(root, scopeA)
			?.dirs.get("notes")
			?.files.get("todo.txt")?.data;
		expect(rawNote).toBeDefined();
		expect(isEncryptedOpfsPayload(rawNote!)).toBe(true);

		// Same normalized account + same secret reuses cached store instance
		const storeCached = await manager.openAccountStore(
			"  alice@example.com ",
			"session-secret-a",
		);
		expect(storeCached).toBe(store1);

		// lockAccount evicts cache; re-opening creates a new store but reuses .salt
		await manager.lockAccount("ALICE@example.com");
		const store2 = await manager.openAccountStore(accountA, "session-secret-a");
		expect(store2).not.toBe(store1);
		expect(getRawScopeDir(root, scopeA)?.files.get(OPFS_ACCOUNT_SALT_FILE)?.data).toEqual(
			initialSalt,
		);
		expect(await store2.readText("notes/todo.txt")).toBe("계정 A 기밀 메모");

		// lockAll evicts all cached stores
		manager.lockAll();
		const store3 = await manager.openAccountStore(accountA, "session-secret-a");
		expect(store3).not.toBe(store2);
		expect(await store3.readText("notes/todo.txt")).toBe("계정 A 기밀 메모");
	});

	it("fails closed with OpfsCryptoError when re-opening with a wrong secret", async () => {
		const root = new MemoryDirectoryHandle("opfs-root");
		const manager = makeAccountOpfsSessionManager({
			getRoot: async () => root as unknown as FileSystemDirectoryHandle,
			iterations: TEST_ITERATIONS,
		});

		const storeRight = await manager.openAccountStore(
			"alice@example.com",
			"correct-secret",
		);
		await storeRight.writeText("secret.txt", "top-secret-payload");

		// Direct reopen with different secret must re-derive key (not reuse cache)
		const storeWrongDirect = await manager.openAccountStore(
			"alice@example.com",
			"wrong-secret",
		);
		expect(storeWrongDirect).not.toBe(storeRight);
		await expect(storeWrongDirect.readText("secret.txt")).rejects.toBeInstanceOf(
			OpfsCryptoError,
		);

		// Reopen after lockAccount with wrong secret also fails closed
		await manager.lockAccount("alice@example.com");
		const storeWrongLocked = await manager.openAccountStore(
			"alice@example.com",
			"another-wrong-secret",
		);
		await expect(storeWrongLocked.readText("secret.txt")).rejects.toMatchObject({
			name: "OpfsCryptoError",
			code: "DECRYPTION_FAILED",
		});
	});

	it("fails closed on corrupted .salt length without overwriting existing .salt, and aborts on write failure", async () => {
		const root = new MemoryDirectoryHandle("opfs-root");
		const accountA = "corrupt@example.com";
		const scopeA = await deriveAccountScopeKey(accountA);

		// Pre-populate a corrupted 5-byte .salt
		const accountsDir = await root.getDirectoryHandle(OPFS_ACCOUNTS_ROOT_DIR, {
			create: true,
		});
		const scopeDir = await accountsDir.getDirectoryHandle(scopeA, {
			create: true,
		});
		const saltHandle = await scopeDir.getFileHandle(OPFS_ACCOUNT_SALT_FILE, {
			create: true,
		});
		const corruptBytes = new Uint8Array([1, 2, 3, 4, 5]);
		const writable = await saltHandle.createWritable();
		await writable.write(corruptBytes);
		await writable.close();

		const manager = makeAccountOpfsSessionManager({
			getRoot: async () => root as unknown as FileSystemDirectoryHandle,
			iterations: TEST_ITERATIONS,
		});

		await expect(
			getOrCreateAccountSalt(
				root as unknown as FileSystemDirectoryHandle,
				accountA,
			),
		).rejects.toBeInstanceOf(OpfsCryptoError);

		await expect(
			manager.openAccountStore(accountA, "some-secret"),
		).rejects.toBeInstanceOf(OpfsCryptoError);

		// Existing corrupted .salt must NOT be overwritten
		const afterBytes = getRawScopeDir(root, scopeA)?.files.get(
			OPFS_ACCOUNT_SALT_FILE,
		)?.data;
		expect(afterBytes).toEqual(corruptBytes);

		// Write failure during .salt creation must call writable.abort()
		const failingRoot = new MemoryDirectoryHandle("failing-root");
		failingRoot.failSaltWrite = true;
		const failAccount = "failwrite@example.com";
		const failScope = await deriveAccountScopeKey(failAccount);
		await expect(
			getOrCreateAccountSalt(
				failingRoot as unknown as FileSystemDirectoryHandle,
				failAccount,
			),
		).rejects.toThrow();
		const failedSaltHandle = getRawScopeDir(failingRoot, failScope)?.files.get(
			OPFS_ACCOUNT_SALT_FILE,
		);
		expect(failedSaltHandle?.abortedCount).toBe(1);
	});

	it("serializes/shares concurrent openAccountStore calls to prevent .salt creation race", async () => {
		const root = new MemoryDirectoryHandle("opfs-root");
		root.saltWriteDelayMs = 25;

		const manager = makeAccountOpfsSessionManager({
			getRoot: async () => root as unknown as FileSystemDirectoryHandle,
			iterations: TEST_ITERATIONS,
		});

		const accountA = "concurrent@example.com";
		const scopeA = await deriveAccountScopeKey(accountA);

		const [store1, store2] = await Promise.all([
			manager.openAccountStore(accountA, "shared-secret"),
			manager.openAccountStore(accountA, "shared-secret"),
		]);

		expect(store1).toBe(store2);

		const saltFile = getRawScopeDir(root, scopeA)?.files.get(
			OPFS_ACCOUNT_SALT_FILE,
		);
		expect(saltFile).toBeDefined();
		expect(saltFile?.data.byteLength).toBe(OPFS_ACCOUNT_SALT_BYTES);
		expect(saltFile?.writeCloseCount).toBe(1);

		await store1.writeText("shared.txt", "concurrent-ok");
		expect(await store2.readText("shared.txt")).toBe("concurrent-ok");
	});

	it("wipes account A memory cache, OPFS files, and .salt while preserving account B", async () => {
		const root = new MemoryDirectoryHandle("opfs-root");
		const manager = makeAccountOpfsSessionManager({
			getRoot: async () => root as unknown as FileSystemDirectoryHandle,
			iterations: TEST_ITERATIONS,
		});

		const accountA = "wipe-a@example.com";
		const accountB = "keep-b@example.com";
		const scopeA = await deriveAccountScopeKey(accountA);
		const scopeB = await deriveAccountScopeKey(accountB);

		const storeA = await manager.openAccountStore(accountA, "secret-a");
		const storeB = await manager.openAccountStore(accountB, "secret-b");

		await storeA.writeText("doc.txt", "account-a-data");
		await storeB.writeText("doc.txt", "account-b-data");

		expect(getRawScopeDir(root, scopeA)?.files.has(OPFS_ACCOUNT_SALT_FILE)).toBe(
			true,
		);
		expect(getRawScopeDir(root, scopeB)?.files.has(OPFS_ACCOUNT_SALT_FILE)).toBe(
			true,
		);

		const wiped = await manager.wipeAccount(accountA);
		expect(wiped).toBe(true);
		expect(getRawScopeDir(root, scopeA)).toBeUndefined();

		// Second wipe on already-removed account returns false
		expect(await manager.wipeAccount(accountA)).toBe(false);

		// Account A cache was evicted; reopening creates a fresh store & new .salt and old file is gone
		const storeAReopened = await manager.openAccountStore(accountA, "secret-a");
		expect(storeAReopened).not.toBe(storeA);
		expect(await storeAReopened.readText("doc.txt")).toBeNull();

		// Account B remains completely intact (both cached and after lockAccount)
		expect(getRawScopeDir(root, scopeB)?.files.has(OPFS_ACCOUNT_SALT_FILE)).toBe(
			true,
		);
		expect(await storeB.readText("doc.txt")).toBe("account-b-data");
		await manager.lockAccount(accountB);
		const storeBReopened = await manager.openAccountStore(accountB, "secret-b");
		expect(await storeBReopened.readText("doc.txt")).toBe("account-b-data");
	});
});
