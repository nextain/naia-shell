import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { webAdkOpfsPath } from "../../../lib/web-runtime/web-adk-path";
import type { WebFs } from "../../../lib/web-runtime/web-fs";
import {
	type AutoSyncDocumentLike,
	DEFAULT_AUTO_SYNC_DEBOUNCE_MS,
	createAutoSyncController,
} from "../auto-sync-controller";
import {
	DEFAULT_SYNC_PROFILE_ID,
	buildProfileRemotePath,
	createProfileScopedAdapter,
	resolveProfileSyncConflict,
	sanitizeSyncProfileId,
} from "../profile-sync";
import type { CloudDriveAdapter, RemoteFileEntry } from "../types";

function createFakeDocument(
	initialState: DocumentVisibilityState = "visible",
): AutoSyncDocumentLike & {
	setVisibilityState: (next: DocumentVisibilityState) => void;
	listenerCount: () => number;
} {
	let state: DocumentVisibilityState = initialState;
	const listeners = new Set<() => void>();
	return {
		get visibilityState() {
			return state;
		},
		addEventListener(_type, listener) {
			listeners.add(listener);
		},
		removeEventListener(_type, listener) {
			listeners.delete(listener);
		},
		setVisibilityState(next) {
			state = next;
			for (const listener of [...listeners]) {
				listener();
			}
		},
		listenerCount() {
			return listeners.size;
		},
	};
}

function createMemoryWebFs(): {
	fs: WebFs;
	files: Map<string, Uint8Array>;
} {
	const files = new Map<string, Uint8Array>();
	const dirs = new Set<string>();

	const ensureParents = (path: string) => {
		const parts = path.split("/");
		for (let i = 1; i < parts.length; i++) {
			dirs.add(parts.slice(0, i).join("/"));
		}
	};

	const fs: WebFs = {
		async readText(path) {
			const data = files.get(path);
			return data ? new TextDecoder().decode(data) : null;
		},
		async readBytes(path) {
			const data = files.get(path);
			return data ? new Uint8Array(data) : null;
		},
		async writeBytes(path, data) {
			ensureParents(path);
			const bytes =
				typeof data === "string"
					? new TextEncoder().encode(data)
					: new Uint8Array(data);
			files.set(path, bytes);
		},
		async exists(path) {
			return files.has(path) || dirs.has(path);
		},
		async ensureDir(path) {
			ensureParents(`${path}/_`);
		},
		async listEntries(path) {
			const prefix = `${path}/`;
			const entries = new Set<string>();
			for (const key of files.keys()) {
				if (key.startsWith(prefix)) {
					entries.add(key.slice(prefix.length).split("/")[0]);
				}
			}
			for (const dir of dirs) {
				if (dir.startsWith(prefix)) {
					entries.add(dir.slice(prefix.length).split("/")[0]);
				}
			}
			return Array.from(entries).sort();
		},
		async removeFile(path) {
			files.delete(path);
		},
	};

	return { fs, files };
}

function createMemoryAdapter(): {
	adapter: CloudDriveAdapter;
	remote: Map<string, { entry: RemoteFileEntry; data: Uint8Array }>;
} {
	const remote = new Map<
		string,
		{ entry: RemoteFileEntry; data: Uint8Array }
	>();
	let seq = 1;

	const adapter: CloudDriveAdapter = {
		id: "onedrive",
		async listFiles() {
			return Array.from(remote.values()).map((v) => ({ ...v.entry }));
		},
		async downloadFile(remoteId) {
			for (const item of remote.values()) {
				if (item.entry.id === remoteId) {
					return new Uint8Array(item.data);
				}
			}
			throw new Error(`remote_not_found:${remoteId}`);
		},
		async uploadFile(path, data, options) {
			const existing = remote.get(path);
			const id = existing?.entry.id ?? `rem-${seq++}`;
			const entry: RemoteFileEntry = {
				id,
				path,
				size: data.byteLength,
				modifiedTime: "2026-12-04T04:00:00Z",
				sha256: options?.sha256,
			};
			remote.set(path, { entry, data: new Uint8Array(data) });
			return entry;
		},
		async deleteFile(remoteId) {
			for (const [k, v] of remote.entries()) {
				if (v.entry.id === remoteId) {
					remote.delete(k);
					return;
				}
			}
		},
		async ensureFolder(relativeFolderPath) {
			return `folder-${relativeFolderPath}`;
		},
	};

	return { adapter, remote };
}

describe("profile-sync", () => {
	it("defaults empty/omitted profileId to default and accepts valid 1-32 char slugs", () => {
		expect(DEFAULT_SYNC_PROFILE_ID).toBe("default");
		expect(sanitizeSyncProfileId(undefined)).toBe("default");
		expect(sanitizeSyncProfileId(null)).toBe("default");
		expect(sanitizeSyncProfileId("")).toBe("default");
		expect(sanitizeSyncProfileId("alpha")).toBe("alpha");
		expect(sanitizeSyncProfileId("work_01-pc")).toBe("work_01-pc");
		expect(sanitizeSyncProfileId("a".repeat(32))).toBe("a".repeat(32));
	});

	it("fails closed on invalid profileId with path traversal, slashes, spaces, uppercase, or length > 32", () => {
		const invalidIds = [
			"..",
			"../alpha",
			"alpha/beta",
			"alpha\\beta",
			"alpha beta",
			" ",
			" alpha",
			"Alpha",
			"alpha.prod",
			"a".repeat(33),
			"alpha\u0000",
		];
		for (const raw of invalidIds) {
			expect(
				() => sanitizeSyncProfileId(raw),
				`expected reject: ${raw}`,
			).toThrow();
		}
	});

	it("builds profile remote paths under Apps/Naia/profiles/<profileId>/ and blocks path traversal", () => {
		expect(buildProfileRemotePath("alpha", "naia-settings/config.json")).toBe(
			"Apps/Naia/profiles/alpha/naia-settings/config.json",
		);
		expect(buildProfileRemotePath(undefined, "work/alpha.nct")).toBe(
			"Apps/Naia/profiles/default/work/alpha.nct",
		);

		const badRelPaths = [
			"",
			"../secrets.json",
			"work/../../etc/passwd",
			"/abs/path.json",
			"work\\..\\evil.json",
			"work/file\u0000.json",
			".",
		];
		for (const bad of badRelPaths) {
			expect(
				() => buildProfileRemotePath("alpha", bad),
				`expected reject relPath: ${bad}`,
			).toThrow();
		}
	});

	it("resolves sync conflicts using LWW (latest updatedAt wins) and returns loser backup snapshot path", () => {
		const now = new Date("2026-12-04T04:30:15.000Z");

		const remoteWins = resolveProfileSyncConflict(
			{
				path: "naia-settings/config.json",
				updatedAt: "2026-12-04T04:10:00.000Z",
				sha256: "local-hash",
			},
			{
				path: "naia-settings/config.json",
				updatedAt: "2026-12-04T04:20:00.000Z",
				sha256: "remote-hash",
			},
			{ profileId: "alpha", now },
		);

		expect(remoteWins.winner).toBe("remote");
		expect(remoteWins.loser).toBe("local");
		expect(remoteWins.remotePath).toBe(
			"Apps/Naia/profiles/alpha/naia-settings/config.json",
		);
		expect(remoteWins.backupRemotePath).toBe(
			"Apps/Naia/profiles/alpha/.backups/20261204T043015Z-config.json",
		);

		const localWins = resolveProfileSyncConflict(
			{
				path: "memory-personal.json",
				updatedAt: "2026-12-04T04:25:00.000Z",
				sha256: "local-newer",
			},
			{
				path: "memory-personal.json",
				updatedAt: "2026-12-04T04:20:00.000Z",
				sha256: "remote-older",
			},
			{ profileId: "work", now },
		);

		expect(localWins.winner).toBe("local");
		expect(localWins.loser).toBe("remote");
		expect(localWins.backupRemotePath).toBe(
			"Apps/Naia/profiles/work/.backups/20261204T043015Z-memory-personal.json",
		);

		// Deterministic tie-break (equal updatedAt -> local wins) and invalid timestamp fail-closed
		const tied = resolveProfileSyncConflict(
			{
				path: "work/notes.md",
				updatedAt: "2026-12-04T04:20:00.000Z",
			},
			{
				path: "work/notes.md",
				updatedAt: "2026-12-04T04:20:00.000Z",
			},
			{ profileId: "alpha", now },
		);
		expect(tied.winner).toBe("local");
		expect(tied.loser).toBe("remote");

		expect(() =>
			resolveProfileSyncConflict(
				{ path: "work/notes.md", updatedAt: "not-a-date" },
				{ path: "work/notes.md", updatedAt: "2026-12-04T04:20:00.000Z" },
				{ profileId: "alpha", now },
			),
		).toThrow(/sync_invalid_updated_at/);
	});

	it("isolates profile-scoped adapter listings and skips .backups snapshots", async () => {
		const { adapter } = createMemoryAdapter();
		await adapter.uploadFile(
			"Apps/Naia/profiles/alpha/work/doc.md",
			new TextEncoder().encode("alpha"),
		);
		await adapter.uploadFile(
			"Apps/Naia/profiles/alpha/.backups/20261204T043015Z-doc.md",
			new TextEncoder().encode("backup"),
		);
		await adapter.uploadFile(
			"Apps/Naia/profiles/work/work/other.md",
			new TextEncoder().encode("work"),
		);

		const alphaAdapter = createProfileScopedAdapter(adapter, "alpha");
		const listed = await alphaAdapter.listFiles();
		expect(listed.map((f) => f.path)).toEqual(["work/doc.md"]);

		expect(() => createProfileScopedAdapter(alphaAdapter, "work")).toThrow(
			/sync_profile_adapter_mismatch/,
		);
	});
});

describe("auto-sync-controller", () => {
	beforeEach(() => {
		vi.useFakeTimers();
	});

	afterEach(() => {
		vi.useRealTimers();
	});

	it("triggers automatic pull on start and visibilitychange -> visible, and serializes/coalesces concurrent pulls", async () => {
		const doc = createFakeDocument("hidden");
		let resolvePull!: () => void;
		const pull = vi.fn(
			() =>
				new Promise<void>((resolve) => {
					resolvePull = resolve;
				}),
		);
		const push = vi.fn(async () => {});
		const onError = vi.fn();

		const controller = createAutoSyncController({
			profileId: "alpha",
			pull,
			push,
			documentTarget: doc,
			onError,
		});

		controller.start();
		expect(pull).toHaveBeenCalledTimes(1);
		expect(pull).toHaveBeenCalledWith(
			expect.objectContaining({ profileId: "alpha" }),
		);

		// Concurrent triggerPull and visibilitychange while first pull is in flight must coalesce
		const p1 = controller.triggerPull();
		doc.setVisibilityState("visible");
		expect(pull).toHaveBeenCalledTimes(1);

		resolvePull();
		await p1;
		await vi.advanceTimersByTimeAsync(0);
		expect(pull).toHaveBeenCalledTimes(1);

		// Next hidden -> visible transition triggers a fresh pull
		doc.setVisibilityState("hidden");
		expect(pull).toHaveBeenCalledTimes(1);

		const nextPullPromise = new Promise<void>((resolve) => {
			resolvePull = resolve;
		});
		pull.mockImplementationOnce(() => nextPullPromise);
		doc.setVisibilityState("visible");
		expect(pull).toHaveBeenCalledTimes(2);
		resolvePull();
		await nextPullPromise;

		expect(onError).not.toHaveBeenCalled();
		controller.dispose();
	});

	it("debounces markDirty() for 3000ms by default before pushing and reports errors via onError", async () => {
		expect(DEFAULT_AUTO_SYNC_DEBOUNCE_MS).toBe(3000);
		const doc = createFakeDocument("visible");
		const pull = vi.fn(async () => {});
		const push = vi.fn(async () => {
			throw new Error("network_down");
		});
		const onError = vi.fn();

		const controller = createAutoSyncController({
			profileId: "alpha",
			pull,
			push,
			pullOnStart: false,
			documentTarget: doc,
			onError,
		});

		controller.start();
		controller.markDirty();
		await vi.advanceTimersByTimeAsync(1500);
		controller.markDirty();
		await vi.advanceTimersByTimeAsync(2999);
		expect(push).not.toHaveBeenCalled();

		await vi.advanceTimersByTimeAsync(1);
		expect(push).toHaveBeenCalledTimes(1);
		expect(onError).toHaveBeenCalledTimes(1);
		expect(onError).toHaveBeenCalledWith(expect.any(Error), "push");

		controller.dispose();
	});

	it("cleans up timers and visibilitychange listeners completely on dispose()", async () => {
		const doc = createFakeDocument("hidden");
		const pull = vi.fn(async () => {});
		const push = vi.fn(async () => {});
		const onError = vi.fn();

		const controller = createAutoSyncController({
			profileId: "default",
			pull,
			push,
			pullOnStart: false,
			documentTarget: doc,
			onError,
		});

		controller.start();
		expect(doc.listenerCount()).toBe(1);

		controller.markDirty();
		controller.dispose();

		expect(doc.listenerCount()).toBe(0);
		doc.setVisibilityState("visible");
		controller.markDirty();
		await vi.advanceTimersByTimeAsync(10_000);

		expect(pull).not.toHaveBeenCalled();
		expect(push).not.toHaveBeenCalled();
	});

	it("reuses sync-engine sensitive key fail-closed filter when pushing via profile-scoped adapter", async () => {
		vi.useRealTimers();
		const { fs } = createMemoryWebFs();
		const { adapter, remote } = createMemoryAdapter();
		const scoped = createProfileScopedAdapter(adapter, "alpha");

		// Valid settings JSON with an API key that must be stripped
		await fs.writeBytes(
			webAdkOpfsPath("naia-settings/config.json"),
			JSON.stringify({
				theme: "dark",
				model: "alpha-v1",
				apiKey: "sk-secret-must-not-upload",
				maxTokens: 4096,
			}),
		);
		// Malformed settings JSON must fail closed (skipped, never uploaded)
		await fs.writeBytes(
			webAdkOpfsPath("naia-settings/llm.json"),
			'{"apiKey":"sk-raw-malformed", broken',
		);

		const onError = vi.fn();
		const controller = createAutoSyncController({
			profileId: "alpha",
			adapter: scoped,
			webFs: fs,
			rootDirs: ["naia-settings"],
			debounceMs: 10,
			pullOnStart: false,
			documentTarget: null,
			onError,
		});

		controller.start();
		await controller.flushPush();

		expect(onError).not.toHaveBeenCalled();
		const uploadedConfig = remote.get(
			"Apps/Naia/profiles/alpha/naia-settings/config.json",
		);
		expect(uploadedConfig).toBeDefined();
		const uploadedText = new TextDecoder().decode(uploadedConfig?.data);
		expect(uploadedText).toContain('"theme": "dark"');
		expect(uploadedText).toContain('"maxTokens": 4096');
		expect(uploadedText).not.toContain("sk-secret-must-not-upload");
		expect(remote.has("Apps/Naia/profiles/alpha/naia-settings/llm.json")).toBe(
			false,
		);

		controller.dispose();
	});

	it("serializes visibilitychange pulls behind an in-flight push and coalesces duplicates", async () => {
		const doc = createFakeDocument("hidden");
		const order: string[] = [];
		let resolvePush!: () => void;
		const push = vi.fn(
			() =>
				new Promise<void>((resolve) => {
					order.push("push:start");
					resolvePush = () => {
						order.push("push:end");
						resolve();
					};
				}),
		);
		const pull = vi.fn(async () => {
			order.push("pull");
		});
		const onError = vi.fn();

		const controller = createAutoSyncController({
			profileId: "alpha",
			pull,
			push,
			pullOnStart: false,
			documentTarget: doc,
			onError,
		});

		controller.start();
		const pushPromise = controller.flushPush();
		expect(push).toHaveBeenCalledTimes(1);
		expect(pull).toHaveBeenCalledTimes(0);

		// Multiple visibilitychange->visible while push is running must queue ONE pull after push finishes
		doc.setVisibilityState("visible");
		doc.setVisibilityState("hidden");
		doc.setVisibilityState("visible");
		expect(pull).toHaveBeenCalledTimes(0);

		resolvePush();
		await pushPromise;
		await vi.advanceTimersByTimeAsync(0);

		expect(pull).toHaveBeenCalledTimes(1);
		expect(order).toEqual(["push:start", "push:end", "pull"]);
		expect(onError).not.toHaveBeenCalled();

		controller.dispose();
	});
});
