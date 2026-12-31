import { afterEach, expect, it } from "vitest";
import { createHash } from "node:crypto";
import { mkdtemp, mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { OpfsSyncStore } from "../src/opfs-sync-store.js";
import { OpfsSyncJournalCommitter, type SyncTxnJournal, type SyncTxnOperation } from "../src/opfs-sync-journal.js";

const sha = (s: string) => createHash("sha256").update(s).digest("hex");
const roots: string[] = [];
afterEach(async () => { await Promise.all(roots.splice(0).map(p => rm(p, { recursive: true, force: true }))); });
async function setup() {
 const root = await mkdtemp(join(tmpdir(), "recovery-")); roots.push(root);
 const store = new OpfsSyncStore(); await store.registerWorkspace({ workspaceId: "w", rootDir: root, displayName: "W" });
 const committer = new OpfsSyncJournalCommitter(store), dir = join(root, ".naia-sync-txn", "txn");
 await mkdir(join(dir, "backup"), { recursive: true });
 const op = (relPath: string, state: SyncTxnOperation["entryState"] = "backing_up"): SyncTxnOperation => ({ op: "write", relPath, hadOriginal: true, originalSize: 3, originalSha256: sha("old"), expectedBaseEtag: sha("old"), backupVerified: false, backupRel: `backup/${relPath}`, backupMode: "opfs_copy", entryState: state });
 const j: SyncTxnJournal = { txnId: "txn", workspaceId: "w", baseWorkspaceRev: 1, newWorkspaceRev: 2, masterEpoch: 1, state: "committing", createdAt: 0, updatedAt: 0, lastTouchedIndex: 0, hostEditConflictDetected: false, workspaceRevBumped: false, ops: [op("a")] };
 const save = () => writeFile(join(dir, "journal.json"), JSON.stringify(j));
 const recover = () => committer.recoverWorkspaceTransactions("w");
 const contents = (name: string) => readFile(join(root, name), "utf8");
 const rev = async () => JSON.parse(await contents(".naia-sync-meta.json")).workspaceRev;
 return { root, dir, store, committer, op, j, save, recover, contents, rev };
}

it.each(["staging", "prepared"] as const)("discards %s without modifying workspace", async state => {
 const x = await setup(); x.j.state = state; await writeFile(join(x.root, "a"), "old"); await x.save();
 expect(await x.recover()).toEqual({ needsManualRecovery: false }); expect(await x.contents("a")).toBe("old"); expect(await readdir(join(x.root, ".naia-sync-txn"))).toEqual([]);
});
it("recovers committed snapshot and revision idempotently", async () => {
 const x = await setup(); x.j.state = "committed"; await writeFile(join(x.root, "a"), "new"); await x.save();
 expect(await x.recover()).toEqual({ needsManualRecovery: false }); expect(await x.rev()).toBe(2);
 const manifest = await x.store.getManifest({ workspaceId: "w", tokenId: "t", masterEpoch: 1 }); expect(manifest.workspaceRev).toBe(2); expect(manifest.files[0].sha256).toBe(sha("new"));
 expect(await x.recover()).toEqual({ needsManualRecovery: false }); expect(await x.rev()).toBe(2);
});
it("restores all touched entries and skips a host-edited pending entry", async () => {
 const x = await setup(); x.j.ops = ["a", "b", "c", "d"].map(n => x.op(n, n === "d" ? "pending" : "installed")); x.j.lastTouchedIndex = 2;
 for (const n of ["a", "b", "c"]) { await writeFile(join(x.root, n), "new"); await writeFile(join(x.dir, "backup", n), "old"); }
 await writeFile(join(x.root, "d"), "host"); await x.save(); expect(await x.recover()).toEqual({ needsManualRecovery: false });
 for (const n of ["a", "b", "c"]) expect(await x.contents(n)).toBe("old"); expect(await x.contents("d")).toBe("host");
});
it.each(["after backup", "before rename", "new file installed"])("rolls back five-file batch %s", async point => {
 const x = await setup(); x.j.ops = ["a", "b", "c", "d", "e"].map(n => x.op(n, "pending"));
 for (const n of ["a", "b"]) { const e = x.j.ops[n === "a" ? 0 : 1]; e.entryState = "installed"; e.backupMode = "posix_rename"; await writeFile(join(x.root, n), "new"); await writeFile(join(x.dir, "backup", n), "old"); }
 x.j.lastTouchedIndex = 2; const c = x.j.ops[2]; c.entryState = "backing_up"; c.backupMode = "posix_rename";
 if (point === "after backup") { c.entryState = "backed_up"; c.backupVerified = true; await writeFile(join(x.dir, "backup", "c"), "old"); }
 else await writeFile(join(x.root, "c"), "old");
 await writeFile(join(x.root, "d"), "old"); await writeFile(join(x.root, "e"), "old");
 if (point === "new file installed") { c.entryState = "pending"; x.j.ops.push({ ...x.op("fresh", "installed"), hadOriginal: false }); x.j.lastTouchedIndex = 5; await writeFile(join(x.root, "fresh"), "new"); }
 await x.save(); expect(await x.recover()).toEqual({ needsManualRecovery: false });
 for (const n of ["a", "b", "c", "d", "e"]) expect(await x.contents(n)).toBe("old");
 if (point === "new file installed") await expect(x.contents("fresh")).rejects.toMatchObject({ code: "ENOENT" });
});
it.each([false, true])("removes corrupt copied backup while target remains intact (verified=%s)", async verified => {
 const x = await setup(); x.j.ops[0].backupVerified = verified; await writeFile(join(x.root, "a"), "old"); await writeFile(join(x.dir, "backup", "a"), ""); await x.save();
 expect(await x.recover()).toEqual({ needsManualRecovery: false }); expect(await x.contents("a")).toBe("old");
});
it("preserves corrupt copied backup without target and blocks subsequent commit", async () => {
 const x = await setup(); x.j.ops[0].backupVerified = true; await writeFile(join(x.dir, "backup", "a"), "bad"); await x.save();
 expect(await x.recover()).toEqual({ needsManualRecovery: true }); expect(await readFile(join(x.dir, "backup", "a"), "utf8")).toBe("bad");
 await x.store.stageChunk({ workspaceId: "w", uploadId: "upload_a", offset: 0, chunk: Buffer.from("new"), chunkSha256: sha("new") });
 await expect(x.committer.commitBatch({ workspaceId: "w", deviceId: "A", masterEpoch: 1, baseWorkspaceRev: 1, assertCommitAllowed: () => {}, ops: [{ op: "write", relPath: "a", expectedBaseEtag: null, uploadId: "upload_a", newSize: 3, newSha256: sha("new") }] })).rejects.toMatchObject({ status: 503, error: "needs_manual_recovery" });
});
it.each(["delete", "partial install"])("restores verified copy after %s", async mode => {
 const x = await setup(); if (mode === "delete") x.j.ops[0].op = "delete"; x.j.ops[0].entryState = "installing"; x.j.ops[0].backupVerified = true;
 await writeFile(join(x.dir, "backup", "a"), "old"); if (mode !== "delete") await writeFile(join(x.root, "a"), "partial"); await x.save();
 expect(await x.recover()).toEqual({ needsManualRecovery: false }); expect(await x.contents("a")).toBe("old");
});
it("removes orphan new file and tolerates absent original and backup", async () => {
 const x = await setup(); x.j.ops.push({ ...x.op("b", "installing"), hadOriginal: false }); x.j.lastTouchedIndex = 1; await writeFile(join(x.root, "b"), "partial"); await x.save();
 expect(await x.recover()).toEqual({ needsManualRecovery: false }); await expect(x.contents("b")).rejects.toMatchObject({ code: "ENOENT" });
});
it("recovers same-size POSIX host edit and bumps revision once", async () => {
 const x = await setup(); x.j.ops[0].backupMode = "posix_rename"; await writeFile(join(x.dir, "backup", "a"), "new"); await x.save();
 expect(await x.recover()).toEqual({ needsManualRecovery: false }); expect(await x.contents("a")).toBe("new"); expect(await x.rev()).toBe(2);
 await x.recover(); expect(await x.rev()).toBe(2);
});
it("recognizes already restored host edit after second crash", async () => {
 const x = await setup(); Object.assign(x.j.ops[0], { backupMode: "posix_rename", restoredHostEdit: true, restoredSha256: sha("new") }); x.j.failureReason = "posix_backup_host_edit_race";
 await writeFile(join(x.root, "a"), "new"); await x.save(); expect(await x.recover()).toEqual({ needsManualRecovery: false }); expect(await x.contents("a")).toBe("new"); expect(await x.rev()).toBe(2);
});
it("finishes a rolled-back conflict revision bump", async () => {
 const x = await setup(); x.j.state = "rolled_back"; x.j.hostEditConflictDetected = true; await x.save();
 expect(await x.recover()).toEqual({ needsManualRecovery: false }); expect(await x.rev()).toBe(2); await x.recover(); expect(await x.rev()).toBe(2);
});
it("preserves both sides of anomalous POSIX host edit", async () => {
 const x = await setup(); Object.assign(x.j.ops[0], { backupMode: "posix_rename", restoredHostEdit: true }); x.j.failureReason = "posix_backup_host_edit_race"; x.j.conflictRelPath = "a";
 await writeFile(join(x.root, "a"), "old"); await writeFile(join(x.dir, "backup", "a"), "new"); await x.save();
 expect(await x.recover()).toEqual({ needsManualRecovery: true }); expect(await x.contents("a")).toBe("old"); expect(await readFile(join(x.dir, "backup", "a"), "utf8")).toBe("new");
});
it("flags corrupt journals in status and blocks recovery", async () => {
 const x = await setup(); await writeFile(join(x.dir, "journal.json"), "{"); expect((await x.store.getSyncStatusSnapshot()).needsManualRecoveryWorkspaces).toEqual(["w"]); expect(await x.recover()).toEqual({ needsManualRecovery: true });
});
it.each(["secret", "token"])("rejects excluded conflict path containing %s", async deviceId => {
 const x = await setup(); await rm(x.dir, { recursive: true }); await writeFile(join(x.root, "a"), "host"); await x.store.stageChunk({ workspaceId: "w", uploadId: "upload_a", offset: 0, chunk: Buffer.from("new"), chunkSha256: sha("new") });
 await expect(x.committer.commitBatch({ workspaceId: "w", deviceId, masterEpoch: 1, baseWorkspaceRev: 0, assertCommitAllowed: () => {}, conflictPolicy: "conflict_copy", ops: [{ op: "write", relPath: "a", expectedBaseEtag: sha("old"), uploadId: "upload_a", newSize: 3, newSha256: sha("new") }] })).rejects.toMatchObject({ status: 403, error: "sync_path_excluded" });
});
it("cleans staged upload after successful commit", async () => {
 const x = await setup(); await rm(x.dir, { recursive: true }); await x.store.stageChunk({ workspaceId: "w", uploadId: "upload_a", offset: 0, chunk: Buffer.from("new"), chunkSha256: sha("new") });
 await x.committer.commitBatch({ workspaceId: "w", deviceId: "A", masterEpoch: 1, baseWorkspaceRev: 0, assertCommitAllowed: () => {}, ops: [{ op: "write", relPath: "a", expectedBaseEtag: null, uploadId: "upload_a", newSize: 3, newSha256: sha("new") }] });
 await expect(readFile(join(x.root, ".naia-sync-staging", "upload_a.part"))).rejects.toMatchObject({ code: "ENOENT" });
});
it("rolls back earlier files before reporting a live POSIX backup host-edit race", async () => {
 const x = await setup(); await rm(x.dir, { recursive: true });
 for (const n of ["a", "b"]) { await writeFile(join(x.root, n), "old"); await x.store.stageChunk({ workspaceId: "w", uploadId: `upload_${n}`, offset: 0, chunk: Buffer.from("new"), chunkSha256: sha("new") }); }
 const ops = ["a", "b"].map(n => ({ op: "write" as const, relPath: n, expectedBaseEtag: sha("old"), uploadId: `upload_${n}`, newSize: 3, newSha256: sha("new") }));
 await expect(x.committer.commitBatch({ workspaceId: "w", deviceId: "A", masterEpoch: 1, baseWorkspaceRev: 0, assertCommitAllowed: () => {}, ops, hooks: { beforeBackupVerify: async (i, backup) => { if (i === 1) await writeFile(backup, "hot"); } } })).rejects.toMatchObject({ status: 409, error: "etag_conflict", message: expect.stringContaining("b") });
 expect(await x.contents("a")).toBe("old"); expect(await x.contents("b")).toBe("hot"); expect(await x.rev()).toBe(1);
});
