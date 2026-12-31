import { afterEach, expect, it } from "vitest";
import { createHash } from "node:crypto";
import { mkdtemp, mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { OpfsSyncStore, OpfsSyncError } from "../src/opfs-sync-store.js";
import { OpfsSyncJournalCommitter, type SyncBatchOperation } from "../src/opfs-sync-journal.js";
const sha = (s: string) => createHash("sha256").update(s).digest("hex");
const dirs: string[] = [];
afterEach(async () => { await Promise.all(dirs.splice(0).map(root => rm(root, { recursive: true, force: true }))); });
async function setup(files: Record<string, string>) {
 const root = await mkdtemp(join(tmpdir(), "journal-")); dirs.push(root);
 for (const [name, value] of Object.entries(files)) await writeFile(join(root, name), value);
 const store = new OpfsSyncStore(); await store.registerWorkspace({ workspaceId: "w", rootDir: root, displayName: "W" });
 const old = await store.getManifest({ workspaceId: "w", tokenId: "t", masterEpoch: 1 });
 const committer = new OpfsSyncJournalCommitter(store);
 const base = { workspaceId: "w", deviceId: "A", masterEpoch: 1, baseWorkspaceRev: old.workspaceRev, assertCommitAllowed: () => {} };
 async function upload(relPath: string, value: string, expectedBaseEtag: string | null, uploadId = `upload_${relPath.replace(/\W/g, "_")}`): Promise<SyncBatchOperation> {
  await store.stageChunk({ workspaceId: "w", uploadId, offset: 0, chunk: Buffer.from(value), chunkSha256: sha(value) });
  return { op: "write", relPath, expectedBaseEtag, uploadId, newSha256: sha(value), newSize: Buffer.byteLength(value) };
 }
 return { root, store, old, committer, base, upload };
}
it.each(["posix_rename", "opfs_copy"] as const)("commits a verified batch using %s", async mode => {
 const { root, store, old, committer, base, upload } = await setup({ a: "old", gone: "bye" });
 const ops: SyncBatchOperation[] = [await upload("a", "new", sha("old")), await upload("added", "fresh", null), { op: "delete", relPath: "gone", expectedBaseEtag: sha("bye") }];
 expect(await committer.commitBatch({ ...base, ops, backupModeOverride: mode, installModeOverride: mode === "opfs_copy" ? "copy_verify" : "atomic_rename" })).toEqual({ workspaceRev: old.workspaceRev + 1 });
 expect(await readFile(join(root, "a"), "utf8")).toBe("new"); expect(await readFile(join(root, "added"), "utf8")).toBe("fresh"); await expect(readFile(join(root, "gone"))).rejects.toMatchObject({ code: "ENOENT" });
 const manifest = await store.getManifest({ workspaceId: "w", tokenId: "t", masterEpoch: 1 }); expect(manifest.files.map(f => f.relPath)).toEqual(["a", "added"]);
 expect(await readFile(join(root, ".naia-sync-blobs", sha("new")), "utf8")).toBe("new"); expect(await readdir(join(root, ".naia-sync-txn"))).toEqual([]);
});
it("detects unchanged-revision host edits and unexpected files, or creates conflict copies", async () => {
 const { root, committer, base, upload } = await setup({ a: "old", existing: "host" });
 const a = await upload("a", "client", sha("old")), unexpected = await upload("existing", "client", null);
 await writeFile(join(root, "a"), "host edit");
 await expect(committer.commitBatch({ ...base, ops: [a] })).rejects.toMatchObject({ status: 409, error: "etag_conflict" });
 await expect(committer.commitBatch({ ...base, ops: [unexpected] })).rejects.toMatchObject({ status: 409, error: "etag_conflict" });
 await committer.commitBatch({ ...base, ops: [a], conflictPolicy: "conflict_copy" });
 expect(await readFile(join(root, "a"), "utf8")).toBe("host edit"); const conflict = (await readdir(root)).find(n => /^a\.conflict-A-\d{8}T\d{6}Z$/.test(n)); expect(conflict).toBeDefined(); expect(await readFile(join(root, conflict!), "utf8")).toBe("client");
});
it("serializes competing device commits", async () => {
 const { committer, base, upload } = await setup({ a: "old" });
 const a = await upload("a", "first", sha("old"), "upload_first"), b = await upload("a", "second", sha("old"), "upload_second");
 const results = await Promise.allSettled([committer.commitBatch({ ...base, ops: [a] }), committer.commitBatch({ ...base, deviceId: "B", ops: [b] })]);
 expect(results.filter(r => r.status === "fulfilled")).toHaveLength(1); expect(results.find(r => r.status === "rejected")).toMatchObject({ reason: { status: 409 } });
});
it("blocks manifest and blob readers during a multi-file swap", async () => {
 const { store, old, committer, base, upload } = await setup({ a: "old", b: "old", c: "old", d: "old", e: "old" });
 const ops = await Promise.all(["a", "b", "c", "d", "e"].map(n => upload(n, `new-${n}`, sha("old"))));
 let release!: () => void, reached!: () => void; const paused = new Promise<void>(r => { reached = r; }), gate = new Promise<void>(r => { release = r; });
 const commit = committer.commitBatch({ ...base, ops, hooks: { afterEntryInstalled: async i => { if (i === 1) { reached(); await gate; } } } }); await paused;
 let finished = false; const manifest = store.getManifest({ workspaceId: "w", tokenId: "t", masterEpoch: 1 }).then(x => { finished = true; return x; });
 const blob = store.readBlobChunk({ workspaceId: "w", tokenId: "t", rev: old.workspaceRev, lease: old.readerLeaseId, sha256: sha("old"), offset: 0, length: 10 });
 await new Promise(r => setTimeout(r, 30)); expect(finished).toBe(false); release(); await commit;
 expect((await manifest).files.map(f => f.sha256)).toEqual(["a", "b", "c", "d", "e"].map(n => sha(`new-${n}`))); expect((await blob).chunk.toString()).toBe("old");
});
it("blocks manual recovery and enforces guards and excluded paths", async () => {
 const { root, store, committer, base, upload } = await setup({ a: "old" }); const op = await upload("a", "new", sha("old"));
 for (const [status, code] of [[503, "master_lease_expired"], [409, "stale_master_epoch"], [403, "device_revoked"]] as const) await expect(committer.commitBatch({ ...base, ops: [op], assertCommitAllowed: () => { throw new OpfsSyncError(status, code); } })).rejects.toMatchObject({ status, error: code });
 await expect(committer.commitBatch({ ...base, ops: [{ ...op, relPath: ".env" }] })).rejects.toMatchObject({ status: 403, error: "sync_path_excluded" });
 await mkdir(join(root, ".naia-sync-txn", "broken"), { recursive: true }); await writeFile(join(root, ".naia-sync-txn", "broken", "journal.json"), JSON.stringify({ state: "needs_manual_recovery" }));
 await expect(committer.commitBatch({ ...base, ops: [op] })).rejects.toMatchObject({ status: 503, error: "needs_manual_recovery" }); expect((await store.getSyncStatusSnapshot()).needsManualRecoveryWorkspaces).toEqual(["w"]);
});
it("rolls back earlier installed files when an installation fails", async () => {
 const { root, committer, base, upload } = await setup({ a: "old-a", b: "old-b" });
 const ops = [await upload("a", "new-a", sha("old-a")), await upload("b", "new-b", sha("old-b"))];
 await expect(committer.commitBatch({ ...base, ops, hooks: { afterEntryInstalled: i => { if (i === 1) throw new Error("test"); } } })).rejects.toMatchObject({ status: 500, error: "sync_batch_rolled_back" });
 expect(await readFile(join(root, "a"), "utf8")).toBe("old-a"); expect(await readFile(join(root, "b"), "utf8")).toBe("old-b");
});
it("verifies copied backups and rolls back earlier entries on mismatch", async () => {
 const { root, committer, base, upload } = await setup({ a: "old-a", b: "old-b" });
 const ops = [await upload("a", "new-a", sha("old-a")), await upload("b", "new-b", sha("old-b"))];
 await expect(committer.commitBatch({ ...base, ops, backupModeOverride: "opfs_copy", hooks: { beforeBackupVerify: async (i, backup) => { if (i === 1) await writeFile(backup, "broken"); } } })).rejects.toMatchObject({ status: 500, error: "sync_batch_rolled_back" });
 expect(await readFile(join(root, "a"), "utf8")).toBe("old-a"); expect(await readFile(join(root, "b"), "utf8")).toBe("old-b");
});
it("checks the authorization guard again after acquiring the lock", async () => {
 const { root, committer, base, upload } = await setup({ a: "old" }); const op = await upload("a", "new", sha("old")); let calls = 0;
 await expect(committer.commitBatch({ ...base, ops: [op], assertCommitAllowed: () => { if (++calls === 2) throw new OpfsSyncError(409, "stale_master_epoch"); } })).rejects.toMatchObject({ status: 409, error: "stale_master_epoch" });
 expect(await readFile(join(root, "a"), "utf8")).toBe("old");
});
