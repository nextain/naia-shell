import { createHash, randomUUID } from "node:crypto";
import { constants } from "node:fs";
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
 conflictPolicy?: "reject" | "conflict_copy"; reportResults?: boolean; assertCommitAllowed: () => void | Promise<void>;
 backupModeOverride?: BackupMode; installModeOverride?: "atomic_rename" | "copy_verify";
 hooks?: { afterEntryInstalled?: (index: number) => void | Promise<void>; beforeBackupVerify?: (index: number, backupPath: string) => void | Promise<void> };
}
const fail = (status: number, code: string): never => { throw new OpfsSyncError(status, code); };
async function info(file: string): Promise<{ size: number; sha256: string } | null> {
 try {
  const st = await lstat(file); if (!st.isFile() || st.isSymbolicLink()) return fail(403, "sync_path_excluded");
  const handle = await open(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  try { const opened = await handle.stat(); if (!opened.isFile() || opened.ino !== st.ino || opened.dev !== st.dev) return fail(403, "sync_path_excluded");
   const hash = createHash("sha256"); let size = 0; for await (const chunk of handle.createReadStream({ autoClose: false })) { size += (chunk as Buffer).length; hash.update(chunk as Buffer); }
   return { size, sha256: hash.digest("hex") };
  } finally { await handle.close(); }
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
 /** Recover on startup; serializes with commits and readers. */
 async recoverWorkspaceTransactions(workspaceId: string): Promise<{ needsManualRecovery: boolean }> {
  return this.store.locks.withWorkspaceWriteLock(workspaceId, () => this.recoverLocked(workspaceId));
 }
 private async recoverLocked(workspaceId: string): Promise<{ needsManualRecovery: boolean }> {
  const root = this.store.workspace(workspaceId).rootDir;
  for (const name of await journals(root)) {
   const dir = path.join(root, ".naia-sync-txn", name), file = path.join(dir, "journal.json"); let j: SyncTxnJournal;
   try { j = JSON.parse(await readFile(file, "utf8")) as SyncTxnJournal;
    if (!j || j.workspaceId !== workspaceId || j.txnId !== name || !Array.isArray(j.ops) || !Number.isSafeInteger(j.newWorkspaceRev) || j.newWorkspaceRev < 0 || !Number.isSafeInteger(j.lastTouchedIndex) || j.lastTouchedIndex < -1 || j.lastTouchedIndex >= j.ops.length || j.ops.some(e => !e || typeof e.relPath !== "string" || typeof e.hadOriginal !== "boolean" || !["pending", "backing_up", "backed_up", "installing", "installed", "rolled_back"].includes(e.entryState))) throw new Error("invalid_journal");
   } catch { return { needsManualRecovery: true }; }
   if (j.state === "needs_manual_recovery") return { needsManualRecovery: true };
   if (j.state === "committing" || j.state === "rolling_back") {
    try { await this.rollbackJournalLocked(root, dir, j); } catch (e) { if (!(e instanceof OpfsSyncError) || !["etag_conflict", "sync_batch_rolled_back"].includes(e.error)) return { needsManualRecovery: true }; }
   } else if (j.state === "rolled_back") {
    if (j.hostEditConflictDetected && !j.workspaceRevBumped) { await this.store.ensureWorkspaceRevision(workspaceId, j.newWorkspaceRev); j.workspaceRevBumped = true; await save(file, j); }
    await rm(dir, { recursive: true, force: true });
   } else if (j.state === "committed") { await this.store.recoverCommittedSnapshot(workspaceId, j.newWorkspaceRev); await rm(dir, { recursive: true, force: true }); }
   else if (j.state === "staging" || j.state === "prepared") await rm(dir, { recursive: true, force: true });
   else return { needsManualRecovery: true };
  }
  return { needsManualRecovery: false };
 }
 private async rollbackJournalLocked(root: string, dir: string, j: SyncTxnJournal): Promise<never> {
  const file = path.join(dir, "journal.json");
  const manual = async (): Promise<never> => { j.state = "needs_manual_recovery"; await save(file, j); return fail(503, "needs_manual_recovery"); };
  const matches = (v: { size: number; sha256: string } | null, e: SyncTxnOperation) => !!v && v.size === e.originalSize && v.sha256 === e.originalSha256;
  try {
   j.state = "rolling_back"; await save(file, j);
   const highest = j.ops.reduce((m, op, idx) => op.entryState !== "pending" ? idx : m, -1);
   for (let i = Math.max(j.lastTouchedIndex, highest); i >= 0; i--) {
    const e = j.ops[i]; if (!e || e.entryState === "pending") continue;
    const target = await safe(root, e.relPath), backup = e.backupRel ? path.join(dir, e.backupRel) : undefined;
    if (backup && !path.resolve(backup).startsWith(path.resolve(dir, "backup") + path.sep)) return await manual();
    const t = await info(target), b = backup ? await info(backup) : null;
    const race = (j.failureReason === "posix_backup_host_edit_race" && (j.conflictRelPath === e.relPath || j.failedRelPath === e.relPath)) || e.restoredHostEdit === true;
    if (!e.hadOriginal) { if (t) await rm(target); }
    else if (b && !t && e.backupMode === "posix_rename") {
     if (race || !matches(b, e)) { j.failureReason = "posix_backup_host_edit_race"; j.hostEditConflictDetected = true; j.conflictRelPath ??= e.relPath; j.failedRelPath = e.relPath; e.restoredHostEdit = true; e.restoredSha256 = b.sha256; await save(file, j); }
     await rename(backup!, target);
    } else if (b) {
     if (matches(b, e)) {
      if (e.backupMode === "posix_rename") await rename(backup!, target);
      else { await copyFile(backup!, target); if (!matches(await info(target), e)) return await manual(); const restored = await open(target, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0)); try { await restored.sync(); } finally { await restored.close(); } await rm(backup!); }
     } else if (t && !race && e.backupMode === "opfs_copy" && matches(t, e)) await rm(backup!);
     else return await manual();
    } else if (t) {
     if (e.restoredHostEdit && t.sha256 === e.restoredSha256) { j.hostEditConflictDetected = true; j.conflictRelPath ??= e.relPath; }
     else if (e.entryState !== "rolled_back" && !matches(t, e)) return await manual();
    }
    e.entryState = "rolled_back"; await save(file, j);
   }
   if (j.hostEditConflictDetected && !j.workspaceRevBumped) { await this.store.ensureWorkspaceRevision(j.workspaceId, j.newWorkspaceRev); j.workspaceRevBumped = true; }
   j.state = "rolled_back"; await save(file, j); await rm(dir, { recursive: true, force: true });
  } catch (error) { if (error instanceof OpfsSyncError && error.error === "needs_manual_recovery") throw error; return await manual(); }
  throw new OpfsSyncError(j.hostEditConflictDetected ? 409 : 500, j.hostEditConflictDetected ? "etag_conflict" : "sync_batch_rolled_back", false, `${j.conflictRelPath ?? j.failedRelPath ?? "unknown"}: ${j.failureReason ?? "rollback"}`);
 }
 async commitBatch(input: SyncBatchInput): Promise<{ workspaceRev: number; committedOps?: number; conflictCopies?: string[] }> {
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
   if ((await this.recoverLocked(input.workspaceId)).needsManualRecovery) return fail(503, "needs_manual_recovery");
   let meta: { workspaceRev: number; totalBytes?: number } = { workspaceRev: 0 }; try { meta = JSON.parse(await readFile(path.join(root, ".naia-sync-meta.json"), "utf8")); } catch (e) { if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e; }
   const entries: SyncTxnOperation[] = []; let delta = 0;
   for (const op of input.ops) {
    let rel = op.relPath, current = await info(await safe(root, rel)), kind: SyncTxnOperation["op"] = op.op;
    if ((current?.sha256 ?? null) !== op.expectedBaseEtag) {
     if (input.conflictPolicy !== "conflict_copy" || op.op !== "write") return fail(409, input.baseWorkspaceRev === meta.workspaceRev ? "etag_conflict" : "workspace_rev_conflict");
     const ext = path.posix.extname(rel), stem = rel.slice(0, rel.length - ext.length), stamp = new Date().toISOString().replace(/[-:]/g, "").replace(/\.\d{3}Z$/, "Z");
     rel = `${stem}.conflict-${input.deviceId}-${stamp}${ext}`; if (evaluateSyncFileExclusion(rel, { ignorePatterns: patterns }).excluded) return fail(403, "sync_path_excluded"); if (seen.has(rel) || await info(await safe(root, rel))) return fail(409, "etag_conflict");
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
      if (b?.size !== e.originalSize || b?.sha256 !== e.originalSha256) {
       if (e.backupMode === "posix_rename" && b) { journal.state = "rolling_back"; journal.failedRelPath = e.relPath; journal.failureReason = "posix_backup_host_edit_race"; journal.hostEditConflictDetected = true; journal.conflictRelPath ??= e.relPath; e.restoredHostEdit = true; e.restoredSha256 = b.sha256; await save(file, journal); }
       throw new OpfsSyncError(409, "etag_conflict");
      }
      e.backupVerified = true; e.entryState = "backed_up"; await save(file, journal);
     }
     e.entryState = "installing"; await save(file, journal);
     if (e.op === "delete") { if (e.backupMode === "opfs_copy") await rm(target); if (await info(target)) throw new Error("delete_failed"); }
     else { const source = path.join(dir, e.stagedRel!); if (input.installModeOverride === "copy_verify") await copyFile(source, target); else await rename(source, target); const installed = await info(target); if (installed?.size !== e.newSize || installed?.sha256 !== e.newSha256) throw new Error("install_verify_failed"); }
     e.entryState = "installed"; await save(file, journal); await input.hooks?.afterEntryInstalled?.(i);
    }
    journal.state = "committed"; await save(file, journal);
    await this.store.recoverCommittedSnapshot(input.workspaceId, journal.newWorkspaceRev); await rm(dir, { recursive: true, force: true });
    await Promise.all(input.ops.filter((op): op is Extract<SyncBatchOperation, { op: "write" }> => op.op === "write").map(op => this.store.discardStagedUpload(input.workspaceId, op.uploadId).catch(() => {}))); return { workspaceRev: journal.newWorkspaceRev, ...(input.reportResults ? { committedOps: entries.length, conflictCopies: entries.filter(e => e.op === "conflict").map(e => e.relPath) } : {}) };
   } catch (error) {
    if (journal.state === "committed") return fail(503, "needs_manual_recovery");
    if (journal.state !== "committing" && journal.state !== "rolling_back") { await rm(dir, { recursive: true, force: true }); throw error; }
    journal.failedRelPath ??= entries[journal.lastTouchedIndex]?.relPath; journal.failureReason ??= error instanceof Error ? error.message : String(error);
    return this.rollbackJournalLocked(root, dir, journal);
   }
  });
 }
}
