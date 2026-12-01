import { describe, expect, it } from "vitest";
import { sha256Hex } from "../../../lib/web-runtime/opfs-cloud-backup";
import { webAdkOpfsPath } from "../../../lib/web-runtime/web-adk-path";
import type { WebFs } from "../../../lib/web-runtime/web-fs";
import {
	PERSONAL_SYNC_ALLOWLIST,
	executeSync,
	isAllowedPersonalSyncPath,
	isExcludedSyncPath,
	loadSyncBaseline,
	planSync,
	validateSyncRelativePath,
} from "../sync-engine";
import type { CloudDriveAdapter, RemoteFileEntry } from "../types";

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
				typeof data === "string" ? new TextEncoder().encode(data) : new Uint8Array(data);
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
					const rest = key.slice(prefix.length);
					entries.add(rest.split("/")[0]);
				}
			}
			for (const dir of dirs) {
				if (dir.startsWith(prefix)) {
					const rest = dir.slice(prefix.length);
					entries.add(rest.split("/")[0]);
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
	const remote = new Map<string, { entry: RemoteFileEntry; data: Uint8Array }>();
	let seq = 1;

	const adapter: CloudDriveAdapter = {
		id: "google-drive",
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
			const sha = options?.sha256 ?? (await sha256Hex(data));
			const existing = remote.get(path);
			const id = existing?.entry.id ?? `rem-${seq++}`;
			const entry: RemoteFileEntry = {
				id,
				path,
				size: data.byteLength,
				modifiedTime: "2026-12-01T00:00:00Z",
				sha256: sha,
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
		async ensureFolder(folderPath) {
			return `folder:${folderPath}`;
		},
	};

	return { adapter, remote };
}

describe("sync-engine", () => {
	it("excludes forbidden paths and blocks path traversal", () => {
		expect(isExcludedSyncPath("work/.git/config")).toBe(true);
		expect(isExcludedSyncPath("work/node_modules/pkg/index.js")).toBe(true);
		expect(isExcludedSyncPath(".naia-sync/state-google-drive.json")).toBe(true);
		expect(isExcludedSyncPath("work/a.conflict-20261201-120000.txt")).toBe(true);
		expect(isExcludedSyncPath("work/readme.md")).toBe(false);

		expect(() => validateSyncRelativePath("../etc/passwd")).toThrow();
		expect(() => validateSyncRelativePath("/abs/path")).toThrow();
		expect(() => validateSyncRelativePath("work/bad\u0000name")).toThrow();
		expect(validateSyncRelativePath("work/ok.txt")).toBe("work/ok.txt");
	});

	it("performs 3-way bidirectional sync, persists baseline, and preserves conflicts non-destructively", async () => {
		const { fs, files } = createMemoryWebFs();
		const { adapter, remote } = createMemoryAdapter();

		await fs.writeBytes(webAdkOpfsPath("work/local-only.txt"), "hello-local");
		await adapter.uploadFile(
			"work/remote-only.txt",
			new TextEncoder().encode("hello-remote"),
		);

		// First sync: uploads local-only, downloads remote-only
		const res1 = await executeSync({
			adapter,
			webFs: fs,
			direction: "bidirectional",
			rootDirs: ["work"],
			now: () => new Date("2026-12-01T12:00:00Z"),
		});
		expect(res1.uploaded).toBe(1);
		expect(res1.downloaded).toBe(1);
		expect(res1.conflicts).toHaveLength(0);
		expect(remote.has("work/local-only.txt")).toBe(true);
		expect(await fs.readText(webAdkOpfsPath("work/remote-only.txt"))).toBe(
			"hello-remote",
		);

		const baseline = await loadSyncBaseline(fs, "google-drive");
		expect(Object.keys(baseline.entries)).toContain("work/local-only.txt");

		// Second sync with identical files: noop
		const res2 = await executeSync({
			adapter,
			webFs: fs,
			direction: "bidirectional",
			rootDirs: ["work"],
		});
		expect(res2.uploaded).toBe(0);
		expect(res2.downloaded).toBe(0);

		// Divergent edit on both sides -> non-destructive conflict copy
		await fs.writeBytes(webAdkOpfsPath("work/local-only.txt"), "local-v2");
		await adapter.uploadFile(
			"work/local-only.txt",
			new TextEncoder().encode("remote-v2"),
		);

		const res3 = await executeSync({
			adapter,
			webFs: fs,
			direction: "bidirectional",
			rootDirs: ["work"],
			now: () => new Date("2026-12-01T12:34:56Z"),
		});
		expect(res3.conflicts).toHaveLength(1);
		const conflict = res3.conflicts[0];
		expect(conflict.path).toBe("work/local-only.txt");
		expect(conflict.conflictCopyPath).toBe(
			"work/local-only.conflict-20261201-123456.txt",
		);
		// Original local file untouched
		expect(await fs.readText(webAdkOpfsPath("work/local-only.txt"))).toBe(
			"local-v2",
		);
		// Remote version saved as conflict copy
		expect(await fs.readText(webAdkOpfsPath(conflict.conflictCopyPath))).toBe(
			"remote-v2",
		);
		expect(files.size).toBeGreaterThanOrEqual(3);
	});

	it("blocks mass delete by MASS_DELETE_GUARD unless allowMassDelete is true", () => {
		const entries: Record<
			string,
			{ path: string; sha256: string; syncedAt: string }
		> = {};
		const remoteFiles: RemoteFileEntry[] = [];
		for (let i = 0; i < 12; i++) {
			const p = `work/f${i}.txt`;
			entries[p] = {
				path: p,
				sha256: `hash-${i}`,
				syncedAt: "2026-12-01T00:00:00Z",
			};
			remoteFiles.push({
				id: `id-${i}`,
				path: p,
				size: 10,
				modifiedTime: "2026-12-01T00:00:00Z",
				sha256: `hash-${i}`,
			});
		}

		const planBlocked = planSync({
			provider: "google-drive",
			direction: "bidirectional",
			localFiles: [],
			remoteFiles,
			baseline: {
				version: 1,
				provider: "google-drive",
				updatedAt: "2026-12-01T00:00:00Z",
				entries,
			},
			rootDirs: ["work"],
			propagateDeletes: true,
			allowMassDelete: false,
		});
		expect(planBlocked.massDeleteBlocked).toBe(true);
		expect(planBlocked.massDeleteReason).toContain("MASS_DELETE_GUARD");

		const planAllowed = planSync({
			provider: "google-drive",
			direction: "bidirectional",
			localFiles: [],
			remoteFiles,
			baseline: {
				version: 1,
				provider: "google-drive",
				updatedAt: "2026-12-01T00:00:00Z",
				entries,
			},
			rootDirs: ["work"],
			propagateDeletes: true,
			allowMassDelete: true,
		});
		expect(planAllowed.massDeleteBlocked).toBe(false);
		expect(planAllowed.counts["delete-remote"]).toBe(12);
	});

	it("supports AbortSignal cancellation", async () => {
		const { fs } = createMemoryWebFs();
		const { adapter } = createMemoryAdapter();
		await fs.writeBytes(webAdkOpfsPath("work/a.txt"), "a");
		const controller = new AbortController();
		controller.abort();

		const res = await executeSync({
			adapter,
			webFs: fs,
			direction: "upload",
			rootDirs: ["work"],
			signal: controller.signal,
		});
		expect(res.aborted).toBe(true);
		expect(res.uploaded).toBe(0);
	});

	it("enforces PERSONAL_SYNC_ALLOWLIST and blocks org/private/conversation/settings/secret paths", async () => {
		expect(PERSONAL_SYNC_ALLOWLIST).toEqual([
			"work",
			"personal/work",
			"memory-personal.json",
		]);

		// Allowed personal paths
		expect(isAllowedPersonalSyncPath("work/note.md")).toBe(true);
		expect(isAllowedPersonalSyncPath("personal/work/draft.md")).toBe(true);
		expect(isAllowedPersonalSyncPath("memory-personal.json")).toBe(true);

		// Disallowed org / private / conversation / settings / secret paths
		const blockedPaths = [
			"conversations/c1.json",
			"naia-settings/config.json",
			"orgs/nextain/doc.md",
			"org:nextain/secret.md",
			"data-private/secret.txt",
			".ssh/id_ed25519",
			"keys/private.pem",
			"secrets/token.json",
			".ax/memory.json",
			"work/orgs/leak.md",
			"work/.ssh/id_rsa",
			"work/secrets/api.key",
			"personal/other/file.txt",
		];
		for (const p of blockedPaths) {
			expect(isAllowedPersonalSyncPath(p), `expected ${p} to be blocked`).toBe(
				false,
			);
		}

		// planSync rejects disallowed rootDirs explicitly
		const emptyBaseline = {
			version: 1 as const,
			provider: "google-drive" as const,
			updatedAt: "2026-12-01T00:00:00Z",
			entries: {},
		};
		for (const badRoot of [
			"conversations",
			"naia-settings",
			"orgs",
			"orgs/nextain",
			"org:nextain",
			"data-private",
			".ssh",
			"keys",
			"secrets",
		]) {
			expect(() =>
				planSync({
					provider: "google-drive",
					direction: "bidirectional",
					localFiles: [],
					remoteFiles: [],
					baseline: emptyBaseline,
					rootDirs: [badRoot],
				}),
			).toThrow(/sync_disallowed_root/);
		}

		// planSync filters out disallowed local/remote paths even under default allowlist
		const plan = planSync({
			provider: "google-drive",
			direction: "bidirectional",
			localFiles: [
				{ path: "work/ok.md", size: 4, sha256: "h1" },
				{ path: "personal/work/ok2.md", size: 4, sha256: "h2" },
				{ path: "memory-personal.json", size: 4, sha256: "h3" },
				{ path: "conversations/chat.json", size: 10, sha256: "h4" },
				{ path: "naia-settings/prefs.json", size: 10, sha256: "h5" },
				{ path: "orgs/nextain/doc.md", size: 10, sha256: "h6" },
				{ path: "data-private/secret.txt", size: 10, sha256: "h7" },
			],
			remoteFiles: [
				{
					id: "r-bad",
					path: "orgs/nextain/remote.md",
					size: 10,
					modifiedTime: "2026-12-01T00:00:00Z",
				},
			],
			baseline: emptyBaseline,
		});
		expect(plan.items.map((i) => i.path).sort()).toEqual([
			"memory-personal.json",
			"personal/work/ok2.md",
			"work/ok.md",
		]);

		// executeSync rejects disallowed rootDirs and never uploads blocked local files
		const { fs } = createMemoryWebFs();
		const { adapter, remote } = createMemoryAdapter();
		await fs.writeBytes(webAdkOpfsPath("work/ok.txt"), "ok");
		await fs.writeBytes(webAdkOpfsPath("personal/work/p.txt"), "p");
		await fs.writeBytes(webAdkOpfsPath("memory-personal.json"), '{"k":1}');
		await fs.writeBytes(webAdkOpfsPath("conversations/c1.json"), "secret-chat");
		await fs.writeBytes(webAdkOpfsPath("naia-settings/s.json"), "secret-set");
		await fs.writeBytes(webAdkOpfsPath("orgs/nextain/doc.md"), "org-doc");
		await fs.writeBytes(webAdkOpfsPath("data-private/secret.txt"), "private");

		await expect(
			executeSync({
				adapter,
				webFs: fs,
				direction: "upload",
				rootDirs: ["conversations"],
			}),
		).rejects.toThrow(/sync_disallowed_root/);

		const res = await executeSync({
			adapter,
			webFs: fs,
			direction: "upload",
		});
		expect(res.uploaded).toBe(3);
		expect(Array.from(remote.keys()).sort()).toEqual([
			"memory-personal.json",
			"personal/work/p.txt",
			"work/ok.txt",
		]);
	});
});
