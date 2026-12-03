import type { AnchoredCompactionState } from "@naia-agent/composition/browser-agent.js";
import { describe, expect, it } from "vitest";
import {
	deriveAccountScopeKey,
	OPFS_ACCOUNTS_ROOT_DIR,
} from "../../src/lib/web-runtime/opfs-account-scope";
import { isEncryptedOpfsPayload } from "../../src/lib/web-runtime/opfs-crypto";
import type { EncryptedAccountOpfsStore } from "../../src/lib/web-runtime/opfs-encrypted-store";
import { makeAccountOpfsSessionManager } from "../../src/lib/web-runtime/opfs-session-key";
import {
	COMPACTION_STATE_DIR,
	COMPACTION_STATE_FILE,
	makeOpfsCompactionStateStore,
	type OpfsCompactionDirectoryHandleLike,
} from "../opfs-compaction-state";

// `@naia-agent/*` runtime modules resolve in web mode (`NAIA_WEB_AGENT_DIR`).
const webMemMod = await import("../web-memory-knowledge-tools").catch(
	() => null,
);

const TEST_ITERATIONS = 1_000;

class MemoryFileHandle {
	readonly kind = "file" as const;
	data = new Uint8Array(0);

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
			async abort() {},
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

	async *values() {
		for (const d of this.dirs.values()) {
			yield { kind: "directory" as const, name: d.name };
		}
		for (const fname of this.files.keys()) {
			yield { kind: "file" as const, name: fname };
		}
	}
}

function readRawBytes(
	root: MemoryDirectoryHandle,
	segments: readonly string[],
): Uint8Array | undefined {
	let dir: MemoryDirectoryHandle | undefined = root;
	for (let i = 0; i < segments.length - 1; i++) {
		dir = dir?.dirs.get(segments[i]);
	}
	return dir?.files.get(segments[segments.length - 1])?.data;
}

function makeSampleCompactionState(
	overrides?: Partial<AnchoredCompactionState>,
): AnchoredCompactionState {
	return {
		version: 1,
		sessionId: "sess-enc-alpha-1",
		sections: {
			goal: "계정 A 기밀 로드맵 확정",
			decisions: ["예산 42,000,000원 승인"],
			constraints: ["공용 PC 암호화 필수"],
			filesModified: ["docs/secret-roadmap.md"],
			numbersAndDates: ["2026-12-03", "42,000,000원"],
			openItems: ["후속 보안 점검"],
			supersededValues: ["30,000,000원"],
		},
		lastRecap: "[Anchored handoff — encrypted compaction state]",
		compactedCount: 4,
		baseCompactedCount: 0,
		headOriginSig: "user\u00008\u0000secret-a",
		lastHeadLength: 4,
		lastHeadEndSig: "assistant\u00006\u0000done-a",
		tailSigs: ["user\u00005\u0000tail1"],
		overrideMap: { "30,000,000원": "42,000,000원" },
		updatedAt: 1_764_750_000_000,
		...overrides,
	};
}

describe("opfs-compaction-state encrypted store wiring", () => {
	it("stores NAIAENC1 ciphertext on disk, restores identical state, and isolates accounts A and B", async () => {
		const root = new MemoryDirectoryHandle("opfs-root");
		const getRoot = async () =>
			root as unknown as FileSystemDirectoryHandle &
				OpfsCompactionDirectoryHandleLike;
		const manager = makeAccountOpfsSessionManager({
			getRoot,
			iterations: TEST_ITERATIONS,
		});

		const accountA = "alice@example.com";
		const accountB = "bob@example.com";
		const scopeA = await deriveAccountScopeKey(accountA);
		const scopeB = await deriveAccountScopeKey(accountB);

		const stateA = makeSampleCompactionState({
			sessionId: "sess-alice-secret",
		});
		const stateB = makeSampleCompactionState({
			sessionId: "sess-bob-secret",
			sections: {
				...makeSampleCompactionState().sections,
				goal: "계정 B 전용 프로젝트 계획",
			},
		});

		const storeA = makeOpfsCompactionStateStore(getRoot, {
			getEncryptedStore: () =>
				manager.openAccountStore(accountA, "alice-secret-pass"),
		});
		await storeA.saveState(stateA);

		// Raw disk bytes under .naia-accounts/<scopeA>/.naia/compaction-state.json must be NAIAENC1 ciphertext.
		const rawA = readRawBytes(root, [
			OPFS_ACCOUNTS_ROOT_DIR,
			scopeA,
			COMPACTION_STATE_DIR,
			COMPACTION_STATE_FILE,
		]);
		expect(rawA).toBeDefined();
		expect(isEncryptedOpfsPayload(rawA!)).toBe(true);
		const rawTextA = new TextDecoder().decode(rawA!);
		expect(rawTextA).not.toContain("sess-alice-secret");
		expect(rawTextA).not.toContain("계정 A 기밀 로드맵 확정");
		expect(rawTextA).not.toContain("42,000,000원");
		// Unencrypted root path must NOT be written when encrypted store is active.
		expect(
			readRawBytes(root, [COMPACTION_STATE_DIR, COMPACTION_STATE_FILE]),
		).toBeUndefined();

		// Reload via fresh compaction store restores identical AnchoredCompactionState.
		const storeAReload = makeOpfsCompactionStateStore(getRoot, {
			getEncryptedStore: () =>
				manager.openAccountStore(accountA, "alice-secret-pass"),
		});
		await expect(storeAReload.loadState()).resolves.toEqual(stateA);

		// Account B starts empty (isolated from Account A) and writes independently.
		const storeB = makeOpfsCompactionStateStore(getRoot, {
			getEncryptedStore: () =>
				manager.openAccountStore(accountB, "bob-secret-pass"),
		});
		await expect(storeB.loadState()).resolves.toBeUndefined();

		await storeB.saveState(stateB);
		const rawB = readRawBytes(root, [
			OPFS_ACCOUNTS_ROOT_DIR,
			scopeB,
			COMPACTION_STATE_DIR,
			COMPACTION_STATE_FILE,
		]);
		expect(rawB).toBeDefined();
		expect(isEncryptedOpfsPayload(rawB!)).toBe(true);
		expect(new TextDecoder().decode(rawB!)).not.toContain("sess-bob-secret");

		await expect(storeAReload.loadState()).resolves.toEqual(stateA);
		await expect(storeB.loadState()).resolves.toEqual(stateB);
	});

	it("falls back to unencrypted OPFS path when getEncryptedStore returns null", async () => {
		const root = new MemoryDirectoryHandle("opfs-root");
		const getRoot = async () =>
			root as unknown as FileSystemDirectoryHandle &
				OpfsCompactionDirectoryHandleLike;
		const state = makeSampleCompactionState({ sessionId: "sess-plain-null" });

		const store = makeOpfsCompactionStateStore(getRoot, {
			getEncryptedStore: async () => null,
		});
		await store.saveState(state);

		const rawPlain = readRawBytes(root, [
			COMPACTION_STATE_DIR,
			COMPACTION_STATE_FILE,
		]);
		expect(rawPlain).toBeDefined();
		expect(isEncryptedOpfsPayload(rawPlain!)).toBe(false);
		expect(new TextDecoder().decode(rawPlain!)).toContain("sess-plain-null");
		await expect(store.loadState()).resolves.toEqual(state);
	});

	it("returns undefined without crashing on OpfsCryptoError (wrong key)", async () => {
		const root = new MemoryDirectoryHandle("opfs-root");
		const getRoot = async () =>
			root as unknown as FileSystemDirectoryHandle &
				OpfsCompactionDirectoryHandleLike;
		const manager = makeAccountOpfsSessionManager({
			getRoot,
			iterations: TEST_ITERATIONS,
		});

		const accountA = "alice@example.com";
		const writer = makeOpfsCompactionStateStore(getRoot, {
			getEncryptedStore: () =>
				manager.openAccountStore(accountA, "correct-secret-1"),
		});
		await writer.saveState(makeSampleCompactionState());

		await manager.lockAccount(accountA);
		const wrongKeyReader = makeOpfsCompactionStateStore(getRoot, {
			getEncryptedStore: () =>
				manager.openAccountStore(accountA, "wrong-secret-999"),
		});
		await expect(wrongKeyReader.loadState()).resolves.toBeUndefined();
	});
});

const baseExecutor = {
	specs: () => [{ name: "read_file", description: "read", parameters: {} }],
	execute: async () => ({ output: "base-result" }),
};

const call = (name: string, args: Record<string, unknown> = {}) => ({
	id: `c-${name}`,
	name,
	args,
});

describe.skipIf(!webMemMod)(
	"web-memory-knowledge-tools encrypted store wiring",
	() => {
		it("encrypts memory & knowledge files as NAIAENC1, restores them, and isolates accounts A and B", async () => {
			const root = new MemoryDirectoryHandle("opfs-root");
			const manager = makeAccountOpfsSessionManager({
				getRoot: async () => root as unknown as FileSystemDirectoryHandle,
				iterations: TEST_ITERATIONS,
			});

			const accountA = "alice@example.com";
			const accountB = "bob@example.com";
			const scopeA = await deriveAccountScopeKey(accountA);
			const scopeB = await deriveAccountScopeKey(accountB);

			let tick = 1_764_750_000_000;
			const now = () => {
				tick += 1000;
				return tick;
			};

			const exA = webMemMod!.withWebMemoryKnowledgeTools(baseExecutor, {
				getRoot: async () => root as unknown as never,
				getEncryptedStore: () =>
					manager.openAccountStore(accountA, "alice-pass-123"),
				now,
			});

			const memSaveA = await exA.execute(
				call("skill_memory_save", {
					text: "앨리스의 비밀 커피 주문은 디카페인 오트 라떼이다",
					tags: ["coffee", "alice-secret"],
				}),
				{},
			);
			expect(memSaveA.isError).toBeFalsy();

			const kbStoreA = await exA.execute(
				call("skill_knowledge_store", {
					title: "Alice Security Handbook",
					content:
						"앨리스 프로젝트 키 회전 주기는 30일이며 AES-256-GCM 암호화를 사용한다.",
				}),
				{},
			);
			expect(kbStoreA.isError).toBeFalsy();

			// Verify raw disk bytes are NAIAENC1 ciphertext and do NOT contain plaintext.
			const rawMemA = readRawBytes(root, [
				OPFS_ACCOUNTS_ROOT_DIR,
				scopeA,
				".naia",
				"web-memory.json",
			]);
			expect(rawMemA).toBeDefined();
			expect(isEncryptedOpfsPayload(rawMemA!)).toBe(true);
			expect(new TextDecoder().decode(rawMemA!)).not.toContain("오트 라떼");
			expect(new TextDecoder().decode(rawMemA!)).not.toContain("alice-secret");

			const rawKbA = readRawBytes(root, [
				OPFS_ACCOUNTS_ROOT_DIR,
				scopeA,
				".naia",
				"web-knowledge-store.json",
			]);
			expect(rawKbA).toBeDefined();
			expect(isEncryptedOpfsPayload(rawKbA!)).toBe(true);
			expect(new TextDecoder().decode(rawKbA!)).not.toContain(
				"Alice Security Handbook",
			);
			expect(new TextDecoder().decode(rawKbA!)).not.toContain("키 회전 주기");

			// Unencrypted root paths must NOT be written.
			expect(readRawBytes(root, [".naia", "web-memory.json"])).toBeUndefined();
			expect(
				readRawBytes(root, [".naia", "web-knowledge-store.json"]),
			).toBeUndefined();

			// Fresh instance for Account A restores both memory and knowledge.
			const exAReload = webMemMod!.withWebMemoryKnowledgeTools(baseExecutor, {
				getRoot: async () => root as unknown as never,
				getEncryptedStore: () =>
					manager.openAccountStore(accountA, "alice-pass-123"),
				now,
			});
			const recallA = await exAReload.execute(
				call("skill_memory_recall", { query: "오트 라떼" }),
				{},
			);
			expect(recallA.isError).toBeFalsy();
			const recallAParsed = JSON.parse(recallA.output);
			expect(recallAParsed.hits.length).toBe(1);
			expect(recallAParsed.hits[0].text).toContain("디카페인 오트 라떼");

			const searchA = await exAReload.execute(
				call("skill_knowledge_search", { query: "키 회전 주기" }),
				{},
			);
			expect(searchA.isError).toBeFalsy();
			const searchAParsed = JSON.parse(searchA.output);
			expect(searchAParsed.empty).toBe(false);
			expect(searchAParsed.hits[0].title).toBe("Alice Security Handbook");

			// Account B has zero cross-account leakage from Account A.
			const exB = webMemMod!.withWebMemoryKnowledgeTools(baseExecutor, {
				getRoot: async () => root as unknown as never,
				getEncryptedStore: () =>
					manager.openAccountStore(accountB, "bob-pass-456"),
				now,
			});
			const recallBFromA = await exB.execute(
				call("skill_memory_recall", { query: "오트 라떼" }),
				{},
			);
			expect(recallBFromA.isError).toBeFalsy();
			expect(JSON.parse(recallBFromA.output).hits).toEqual([]);

			const searchBFromA = await exB.execute(
				call("skill_knowledge_search", { query: "Alice Security Handbook" }),
				{},
			);
			expect(searchBFromA.isError).toBeFalsy();
			expect(JSON.parse(searchBFromA.output).hits).toEqual([]);

			// Account B can store and recall its own encrypted memory independently.
			await exB.execute(
				call("skill_memory_save", {
					text: "밥은 에스프레소를 선호한다",
				}),
				{},
			);
			const rawMemB = readRawBytes(root, [
				OPFS_ACCOUNTS_ROOT_DIR,
				scopeB,
				".naia",
				"web-memory.json",
			]);
			expect(rawMemB).toBeDefined();
			expect(isEncryptedOpfsPayload(rawMemB!)).toBe(true);
			expect(new TextDecoder().decode(rawMemB!)).not.toContain("에스프레소");

			// Account A still cannot see Account B's memory.
			const recallAFromB = await exAReload.execute(
				call("skill_memory_recall", { query: "에스프레소" }),
				{},
			);
			expect(JSON.parse(recallAFromB.output).hits).toEqual([]);
		});

		it("supports dynamic account switching on a single executor instance without cross-account leakage", async () => {
			const root = new MemoryDirectoryHandle("opfs-root");
			const manager = makeAccountOpfsSessionManager({
				getRoot: async () => root as unknown as FileSystemDirectoryHandle,
				iterations: TEST_ITERATIONS,
			});

			let activeStore: EncryptedAccountOpfsStore | null =
				await manager.openAccountStore("alice@example.com", "alice-pw");

			const ex = webMemMod!.withWebMemoryKnowledgeTools(baseExecutor, {
				getRoot: async () => root as unknown as never,
				getEncryptedStore: async () => activeStore,
			});

			await ex.execute(
				call("skill_memory_save", { text: "Alice-only secret token 777" }),
				{},
			);

			// Switch active session to Bob on the SAME executor instance.
			activeStore = await manager.openAccountStore("bob@example.com", "bob-pw");
			const bobRecall = await ex.execute(
				call("skill_memory_recall", { query: "secret token 777" }),
				{},
			);
			expect(bobRecall.isError).toBeFalsy();
			expect(JSON.parse(bobRecall.output).hits).toEqual([]);
		});

		it("falls back safely to empty results on OpfsCryptoError (wrong key)", async () => {
			const root = new MemoryDirectoryHandle("opfs-root");
			const manager = makeAccountOpfsSessionManager({
				getRoot: async () => root as unknown as FileSystemDirectoryHandle,
				iterations: TEST_ITERATIONS,
			});
			const accountA = "alice@example.com";

			const writer = webMemMod!.withWebMemoryKnowledgeTools(baseExecutor, {
				getRoot: async () => root as unknown as never,
				getEncryptedStore: () =>
					manager.openAccountStore(accountA, "right-key-1"),
			});
			await writer.execute(
				call("skill_memory_save", { text: "기밀 메모 내용" }),
				{},
			);
			await writer.execute(
				call("skill_knowledge_store", {
					title: "기밀 문서",
					content: "기밀 문서 본문 내용입니다.",
				}),
				{},
			);

			await manager.lockAccount(accountA);
			const wrongReader = webMemMod!.withWebMemoryKnowledgeTools(baseExecutor, {
				getRoot: async () => root as unknown as never,
				getEncryptedStore: () =>
					manager.openAccountStore(accountA, "wrong-key-999"),
			});

			const memRes = await wrongReader.execute(
				call("skill_memory_recall", { query: "기밀" }),
				{},
			);
			expect(memRes.isError).toBeFalsy();
			expect(JSON.parse(memRes.output).hits).toEqual([]);

			const kbRes = await wrongReader.execute(
				call("skill_knowledge_search", { query: "기밀" }),
				{},
			);
			expect(kbRes.isError).toBeFalsy();
			expect(JSON.parse(kbRes.output).hits).toEqual([]);
		});
	},
);
