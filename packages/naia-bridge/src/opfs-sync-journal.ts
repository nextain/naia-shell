import { createHash, randomUUID } from "node:crypto";
import { createReadStream } from "node:fs";
import { copyFile, lstat, mkdir, open, readFile, readdir, rename, rm } from "node:fs/promises";
import path from "node:path";
import { assertSafeWorkspaceFilePath, evaluateSyncFileExclusion, parseNaiaSyncIgnore } from "./opfs-sync-filter.js";
import { OPFS_HARD_CAP_BYTES } from "./opfs-sync-quota.js";
import { OpfsSyncError, OpfsSyncStore } from "./opfs-sync-store.js";

export type SyncTxnState = "staging" | "prepared" | "committing" | "committed" | "rolling_back" | "rolled_back" | "needs_manual_recovery";
export type SyncEntryState = "pending" | "backing_up" | "backed_up" | "installing" | "installed" | "rolled_back";
type BackupMode = "posix_rename" | "opfs_copy";
export interface SyncTxnOperation {
 op: "write" | "delete" | "conflict"; relPath: string; stagedRel?: string; backupRel?: string;
 hadOriginal: boolean; originalSha256?: string; originalSize?: number; backupMode?: BackupMode;
 backupVerified: boolean; restoredHostEdit?: boolean; restoredSha256?: string;
 expectedBaseEtag: string | null; newSha256?: string; newSize?: number; entryState: SyncEntryState;
}
export interface SyncTxnJournal {
 txnId: string; workspaceId: string; baseWorkspaceRev: number; newWorkspaceRev: number; masterEpoch: number;
 state: SyncTxnState; createdAt: number; updatedAt: number; lastTouchedIndex: number;
 hostEditConflictDetected: boolean; conflictRelPath?: string; workspaceRevBumped: boolean;
 ops: SyncTxnOperation[]; failedRelPath?: string; failureReason?: string;
}
export type SyncBatchOperation = { relPath: string; expectedBaseEtag: string | null } &
 ({ op: "write"; uploadId: string; newSha256: string; newSize: number } | { op: "delete" });
export interface SyncBatchInput {
 workspaceId: string; deviceId: string; masterEpoch: number; baseWorkspaceRev: number; ops: SyncBatchOperation[];
 conflictPolicy?: "reject" | "conflict_copy"; assertCommitAllowed: () => void | Promise<void>;
 backupModeOverride?: BackupMode; installModeOverride?: "atomic_rename" | "copy_verify";
 hooks?: { afterEntryInstalled?: (index: number) => void | Promise<void>; beforeBackupVerify?: (index: number, backupPath: string) => void | Promise<void> };
}
const fail = (status: number, code: string): never => { throw new OpfsSyncError(status, code); };
async function info(file: string): Promise<{ size: number; sha256: string } | null> {
 try {
  const st = await lstat(file); if (!st.isFile() || st.isSymbolicLink()) return fail(403, "sync_path_excluded");
  const hash = createHash("sha256"); for await (const chunk of createReadStream(file)) hash.update(chunk as Buffer);
  return { size: st.size, sha256: hash.digest("hex") };
 } catch (e) { if ((e as NodeJS.ErrnoException).code === "ENOENT") return null; throw e; }
}
async function save(file: string, journal: SyncTxnJournal): Promise<void> {
 journal.updatedAt = Date.now(); const temp = `${file}.${randomUUID()}.tmp`;
 try { const h = await open(temp, "wx", 0o600); try { await h.writeFile(JSON.stringify(journal)); await h.sync(); } finally { await h.close(); } await rename(temp, file); }
 finally { await rm(temp, { force: true }); }
}
async function safe(root: string, rel: string): Promise<string> {
 try { return await assertSafeWorkspaceFilePath(root, rel, { allowMissingTail: true }); } catch { return fail(403, "sync_path_excluded"); }
}
async function journals(root: string): Promise<string[]> {
 try { return await readdir(path.join(root, ".naia-sync-txn")); } catch (e) { if ((e as NodeJS.ErrnoException).code === "ENOENT") return []; throw e; }
}
export class OpfsSyncJournalCommitter {
 constructor(private readonly store: OpfsSyncStore) {}
 async commitBatch(input: SyncBatchInput): Promise<{ workspaceRev: number }> {
  await input.assertCommitAllowed();
  const root = this.store.workspace(input.workspaceId).rootDir;
  if (!/^[A-Za-z0-9_-]{1,128}$/.test(input.deviceId) || !input.ops.length) return fail(400, "invalid_batch");
  let ignore = ""; try { ignore = await readFile(await safe(root, ".naiasyncignore"), "utf8"); } catch (e) { if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e; }
  const patterns = parseNaiaSyncIgnore(ignore), seen = new Set<string>(), staged: (string | undefined)[] = []; let bytes = 0;
  for (const op of input.ops) {
   if (seen.has(op.relPath)) return fail(400, "duplicate_path"); seen.add(op.relPath);
   if (evaluateSyncFileExclusion(op.relPath, { ignorePatterns: patterns }).excluded) return fail(403, "sync_path_excluded");
   await safe(root, op.relPath);
   if (op.op === "write") { bytes += op.newSize; if (bytes > OPFS_HARD_CAP_BYTES) return fail(413, "workspace_too_large"); staged.push(await this.store.finalizeStagedUpload({ workspaceId: input.workspaceId, uploadId: op.uploadId, expectedSha256: op.newSha256, expectedSize: op.newSize })); }
   else staged.push(undefined);
  }
  return this.store.locks.withWorkspaceWriteLock(input.workspaceId, async () => {
   await input.assertCommitAllowed();
   for (const name of await journals(root)) {
    try { const j = JSON.parse(await readFile(path.join(root, ".naia-sync-txn", name, "journal.json"), "utf8")) as SyncTxnJournal; if (j.state === "needs_manual_recovery" || j.state !== "rolled_back") return fail(503, "needs_manual_recovery"); }
    catch (e) { if (e instanceof OpfsSyncError) throw e; return fail(503, "needs_manual_recovery"); }
   }
   let meta: { workspaceRev: number; totalBytes?: number } = { workspaceRev: 0 }; try { meta = JSON.parse(await readFile(path.join(root, ".naia-sync-meta.json"), "utf8")); } catch (e) { if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e; }
   const entries: SyncTxnOperation[] = []; let delta = 0;
   for (const op of input.ops) {
    let rel = op.relPath, current = await info(await safe(root, rel)), kind: SyncTxnOperation["op"] = op.op;
    if ((current?.sha256 ?? null) !== op.expectedBaseEtag) {
     if (input.conflictPolicy !== "conflict_copy" || op.op !== "write") return fail(409, input.baseWorkspaceRev === meta.workspaceRev ? "etag_conflict" : "workspace_rev_conflict");
     const ext = path.posix.extname(rel), stem = rel.slice(0, rel.length - ext.length), stamp = new Date().toISOString().replace(/[-:]/g, "").replace(/\.\d{3}Z$/, "Z");
     rel = `${stem}.conflict-${input.deviceId}-${stamp}${ext}`; if (seen.has(rel) || await info(await safe(root, rel))) return fail(409, "etag_conflict");
     seen.add(rel); current = null; kind = "conflict";
    }
    delta += (op.op === "write" ? op.newSize : 0) - (current?.size ?? 0);
    entries.push({ op: kind, relPath: rel, hadOriginal: !!current, originalSha256: current?.sha256, originalSize: current?.size, expectedBaseEtag: current?.sha256 ?? null, backupVerified: false, entryState: "pending", ...(op.op === "write" ? { newSha256: op.newSha256, newSize: op.newSize } : {}) });
   }
   if (await this.store.getLiveWorkspaceBytes(input.workspaceId) + delta > OPFS_HARD_CAP_BYTES) return fail(413, "workspace_too_large");
   const txnId = randomUUID(), dir = path.join(root, ".naia-sync-txn", txnId), file = path.join(dir, "journal.json"), now = Date.now();
   const journal: SyncTxnJournal = { txnId, workspaceId: input.workspaceId, baseWorkspaceRev: input.baseWorkspaceRev, newWorkspaceRev: meta.workspaceRev + 1, masterEpoch: input.masterEpoch, state: "staging", createdAt: now, updatedAt: now, lastTouchedIndex: -1, hostEditConflictDetected: false, workspaceRevBumped: false, ops: entries };
   await mkdir(path.join(dir, "staged"), { recursive: true, mode: 0o700 }); await mkdir(path.join(dir, "backup"), { mode: 0o700 });
   try {
    await save(file, journal);
    for (let i = 0; i < entries.length; i++) if (staged[i]) { entries[i].stagedRel = `staged/${i}`; await copyFile(staged[i]!, path.join(dir, entries[i].stagedRel!)); const s = await info(path.join(dir, entries[i].stagedRel!)); if (s?.size !== entries[i].newSize || s?.sha256 !== entries[i].newSha256) return fail(400, "file_sha256_mismatch"); }
    journal.state = "prepared"; await save(file, journal); journal.state = "committing"; await save(file, journal);
    for (let i = 0; i < entries.length; i++) {
     const e = entries[i], target = await safe(root, e.relPath); await mkdir(path.dirname(target), { recursive: true });
     journal.lastTouchedIndex = i;
     if (e.hadOriginal) {
      e.backupRel = `backup/${i}`; e.backupMode = input.backupModeOverride ?? "posix_rename"; e.entryState = "backing_up"; await save(file, journal);
      const backup = path.join(dir, e.backupRel); if (e.backupMode === "posix_rename") await rename(target, backup); else await copyFile(target, backup);
      await input.hooks?.beforeBackupVerify?.(i, backup); const b = await info(backup);
      if (b?.size !== e.originalSize || b?.sha256 !== e.originalSha256) throw new OpfsSyncError(409, "etag_conflict");
      e.backupVerified = true; e.entryState = "backed_up"; await save(file, journal);
     }
     e.entryState = "installing"; await save(file, journal);
     if (e.op === "delete") { if (e.backupMode === "opfs_copy") await rm(target); if (await info(target)) throw new Error("delete_failed"); }
     else { const source = path.join(dir, e.stagedRel!); if (input.installModeOverride === "copy_verify") { await copyFile(source, target); const installed = await info(target); if (installed?.size !== e.newSize || installed?.sha256 !== e.newSha256) throw new Error("install_verify_failed"); } else await rename(source, target); }
     e.entryState = "installed"; await save(file, journal); await input.hooks?.afterEntryInstalled?.(i);
    }
    journal.state = "committed"; await save(file, journal);
    const snapshot = await this.store.publishCommittedSnapshot(input.workspaceId); await rm(dir, { recursive: true, force: true }); return { workspaceRev: snapshot.workspaceRev };
   } catch (error) {
    if (journal.state === "committed") return fail(503, "needs_manual_recovery");
    if (journal.state !== "committing") { await rm(dir, { recursive: true, force: true }); throw error; }
    try {
     journal.state = "rolling_back"; await save(file, journal);
     for (let i = journal.lastTouchedIndex; i >= 0; i--) {
      const e = entries[i], target = await safe(root, e.relPath), backup = e.backupRel && path.join(dir, e.backupRel), b = backup ? await info(backup) : null, t = await info(target);
      if (e.hadOriginal && b) {
       if (t && !e.backupVerified) { if (e.backupMode !== "opfs_copy") throw new Error("ambiguous_backup"); await rm(backup!); }
       else { if (t && t.sha256 !== e.newSha256 && !(e.op === "delete" && t.sha256 === e.originalSha256)) throw new Error("target_changed"); if (t) await rm(target); await rename(backup!, target); }
      } else if (e.hadOriginal && !t) throw new Error("missing_original");
      else if (!e.hadOriginal && t) { if (t.sha256 !== e.newSha256) throw new Error("target_changed"); await rm(target); }
      e.entryState = "rolled_back"; await save(file, journal);
     }
     journal.state = "rolled_back"; await save(file, journal); await rm(dir, { recursive: true, force: true });
    } catch { journal.state = "needs_manual_recovery"; await save(file, journal); return fail(503, "needs_manual_recovery"); }
    if (error instanceof OpfsSyncError && error.error === "etag_conflict") throw error;
    return fail(500, "sync_batch_rolled_back");
   }
  });
 }
}
