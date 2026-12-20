import { createHash, randomUUID } from "node:crypto";
import { constants, createReadStream } from "node:fs";
import { link, lstat, mkdir, open, readFile, readdir, realpath, rename, rm, stat } from "node:fs/promises";
import path from "node:path";
import { evaluateSyncFileExclusion, parseNaiaSyncIgnore } from "./opfs-sync-filter.js";
import { WorkspaceRwLockManager } from "./opfs-sync-lock.js";
import { OPFS_CHUNK_BYTES, OPFS_HARD_CAP_BYTES, OPFS_MAX_FILES_PER_MANIFEST, OPFS_MAX_READER_LEASES_PER_DEVICE, OPFS_READER_LEASE_TTL_MS, OPFS_SYNC_PROTOCOL_VERSION } from "./opfs-sync-quota.js";

export interface OpfsManifestEntry { relPath: string; sizeBytes: number; sha256: string; etag: string; mtimeMs: number; deleted?: boolean }
interface Snapshot { workspaceRev: number; totalBytes: number; excludedCount: number; files: OpfsManifestEntry[] }
export interface OpfsSyncManifest extends Snapshot { protocolVersion: typeof OPFS_SYNC_PROTOCOL_VERSION; workspaceId: string; masterEpoch: number; manifestRevision: number; readerLeaseId: string; leaseExpiresAt: number; generatedAt: number }
interface Workspace { workspaceId: string; rootDir: string; displayName: string }
interface Lease { id: string; workspaceId: string; tokenId: string; rev: number; expires: number }
export class OpfsSyncError extends Error {
 constructor(public status: number, public error: string, public retryable = false, message = error) { super(message); }
}
const fail = (status: number, error: string): never => { throw new OpfsSyncError(status, error); };
const hash = (data: Buffer) => createHash("sha256").update(data).digest("hex");
async function hashFile(file: string): Promise<string> {
 const h = createHash("sha256"); for await (const chunk of createReadStream(file)) h.update(chunk as Buffer); return h.digest("hex");
}
async function atomicWrite(file: string, data: string | Buffer, immutable = false): Promise<void> {
 await mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
 const temp = `${file}.${randomUUID()}.tmp`;
 try { const handle = await open(temp, "wx", 0o600); try { await handle.writeFile(data); await handle.sync(); } finally { await handle.close(); } if (immutable) await link(temp, file); else await rename(temp, file); }
 finally { await rm(temp, { force: true }); }
}
async function readJson<T>(file: string): Promise<T | undefined> {
 try { return JSON.parse(await readFile(file, "utf8")) as T; } catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined; throw error; }
}
export class OpfsSyncStore {
 private readonly workspaces = new Map<string, Workspace>();
 private readonly leases = new Map<string, Lease>();
 private readonly stagingLocks = new WorkspaceRwLockManager();
 private lastSyncAt: number | null = null;
 constructor(readonly locks = new WorkspaceRwLockManager()) {}
 async registerWorkspace(input: Workspace): Promise<void> {
  if (!input.workspaceId || this.workspaces.has(input.workspaceId)) fail(400, "invalid_workspace");
  const rootDir = await realpath(input.rootDir); if (!(await stat(rootDir)).isDirectory()) fail(400, "invalid_workspace");
  if ([...this.workspaces.values()].some(w => w.rootDir === rootDir)) fail(400, "invalid_workspace");
  this.workspaces.set(input.workspaceId, { ...input, rootDir });
 }
 unregisterWorkspace(workspaceId: string): void { this.workspaces.delete(workspaceId); for (const [id, lease] of this.leases) if (lease.workspaceId === workspaceId) this.leases.delete(id); }
 listWorkspaces(): Workspace[] { return [...this.workspaces.values()].map(w => ({ ...w })); }
 workspace(id: string): Workspace { return this.workspaces.get(id) ?? fail(404, "workspace_not_found"); }
 private file(w: Workspace, ...parts: string[]): string { return path.join(w.rootDir, ...parts); }
 private async latest(w: Workspace): Promise<Snapshot | undefined> { return readJson(this.file(w, ".naia-sync-manifests", "latest.json")); }
 private async snapshot(w: Workspace, rev: number): Promise<Snapshot | undefined> { return readJson(this.file(w, ".naia-sync-manifests", `${rev}.json`)); }
 private async scan(w: Workspace, save: boolean): Promise<Omit<Snapshot, "workspaceRev">> {
  let ignore = ""; try { const ignorePath = this.file(w, ".naiasyncignore"); if (!(await lstat(ignorePath)).isSymbolicLink()) ignore = await readFile(ignorePath, "utf8"); } catch (e) { if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e; }
  const patterns = parseNaiaSyncIgnore(ignore), files: OpfsManifestEntry[] = []; let excludedCount = 0, totalBytes = 0;
  const visit = async (dir: string, prefix: string): Promise<void> => {
   const entries = await readdir(dir, { withFileTypes: true }); entries.sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
   for (const entry of entries) {
    const rel = prefix ? `${prefix}/${entry.name}` : entry.name, full = path.join(dir, entry.name);
    if (!prefix && /^\.naia-sync-(?:blobs|manifests|staging|txn|meta\.json)$/.test(entry.name)) continue;
    if (evaluateSyncFileExclusion(rel, { ignorePatterns: patterns, isSymlink: entry.isSymbolicLink() }).excluded) { excludedCount++; continue; }
    if (entry.isDirectory()) { await visit(full, rel); continue; }
    if (!entry.isFile()) { excludedCount++; continue; }
    const info = await lstat(full); if (!info.isFile() || info.isSymbolicLink()) { excludedCount++; continue; }
    totalBytes += info.size; if (totalBytes > OPFS_HARD_CAP_BYTES) fail(413, "workspace_too_large");
    if (files.length >= OPFS_MAX_FILES_PER_MANIFEST) fail(413, "too_many_files");
    let sha256: string;
    const source = await open(full, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
    try {
     const opened = await source.stat(); if (!opened.isFile() || opened.ino !== info.ino || opened.dev !== info.dev) throw new Error("workspace_changed_during_scan");
     const digest = createHash("sha256"); let copied = 0;
     const blobDir = this.file(w, ".naia-sync-blobs"); if (save) await mkdir(blobDir, { recursive: true, mode: 0o700 });
     const temp = path.join(blobDir, `${randomUUID()}.tmp`); const output = save ? await open(temp, "wx", 0o600) : undefined;
     try {
      for await (const part of source.createReadStream({ autoClose: false })) { const chunk = part as Buffer; copied += chunk.length; if (copied > info.size) throw new Error("workspace_changed_during_scan"); digest.update(chunk); if (output) await output.writeFile(chunk); }
      const after = await source.stat(); if (copied !== info.size || after.mtimeMs !== info.mtimeMs || after.size !== info.size) throw new Error("workspace_changed_during_scan");
      sha256 = digest.digest("hex");
      if (output) { await output.sync(); await output.close(); try { await link(temp, path.join(blobDir, sha256)); } catch (e) { if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e; } }
     } finally { if (output) { await output.close(); await rm(temp, { force: true }); } }
    } finally { await source.close(); }
    files.push({ relPath: rel, sizeBytes: info.size, sha256, etag: sha256, mtimeMs: info.mtimeMs });
   }
  };
  await visit(w.rootDir, ""); return { files, totalBytes, excludedCount };
 }
 private differs(a: Snapshot | undefined, b: Omit<Snapshot, "workspaceRev">): boolean { return !a || JSON.stringify([a.files, a.excludedCount]) !== JSON.stringify([b.files, b.excludedCount]); }
 /** Caller holds the workspace lock. */
 async getLiveWorkspaceBytes(workspaceId: string): Promise<number> { return (await this.scan(this.workspace(workspaceId), false)).totalBytes; }
 /** Caller must hold the workspace write lock; reserved for the journal commit implementation. */
 async publishCommittedSnapshot(workspaceId: string): Promise<Snapshot> {
  const w = this.workspace(workspaceId), scanned = await this.scan(w, true);
  const meta = await readJson<{ workspaceRev: number }>(this.file(w, ".naia-sync-meta.json"));
  const latest = await this.latest(w); let workspaceRev = Math.max(meta?.workspaceRev ?? 0, latest?.workspaceRev ?? 0) + 1;
  while (await this.snapshot(w, workspaceRev)) workspaceRev++;
  const snapshot = { ...scanned, workspaceRev }, json = JSON.stringify(snapshot);
  await atomicWrite(this.file(w, ".naia-sync-manifests", `${workspaceRev}.json`), json, true);
  await atomicWrite(this.file(w, ".naia-sync-manifests", "latest.json"), json);
  await atomicWrite(this.file(w, ".naia-sync-meta.json"), JSON.stringify(snapshot));
  this.lastSyncAt = Date.now(); return snapshot;
 }
 /** Caller holds the write lock. Complete a previously committed journal idempotently. */
 async recoverCommittedSnapshot(workspaceId: string, rev: number): Promise<void> {
  const w = this.workspace(workspaceId), existing = await this.snapshot(w, rev);
  const snapshot = existing ?? { ...(await this.scan(w, true)), workspaceRev: rev };
  const json = JSON.stringify(snapshot);
  if (!existing) await atomicWrite(this.file(w, ".naia-sync-manifests", `${rev}.json`), json, true);
  const latest = await this.latest(w);
  if (!latest || latest.workspaceRev <= rev) await atomicWrite(this.file(w, ".naia-sync-manifests", "latest.json"), json);
  const meta = await readJson<{ workspaceRev: number }>(this.file(w, ".naia-sync-meta.json"));
  if (!meta || meta.workspaceRev < rev) await atomicWrite(this.file(w, ".naia-sync-meta.json"), json);
  this.lastSyncAt = Date.now();
 }
 /** Caller holds the write lock. */
 async ensureWorkspaceRevision(workspaceId: string, rev: number): Promise<void> {
  const file = this.file(this.workspace(workspaceId), ".naia-sync-meta.json");
  const meta = await readJson<{ workspaceRev: number }>(file) ?? { workspaceRev: 0 };
  if (meta.workspaceRev < rev) await atomicWrite(file, JSON.stringify({ ...meta, workspaceRev: rev }));
 }
 private prune(now: number): void { for (const [id, lease] of this.leases) if (lease.expires <= now) this.leases.delete(id); }
 private async response(w: Workspace, snapshot: Snapshot, input: { tokenId: string; masterEpoch: number; sinceRev?: number; now?: number }): Promise<OpfsSyncManifest> {
  const now = input.now ?? Date.now(); this.prune(now);
  const matching = [...this.leases.values()].filter(l => l.workspaceId === w.workspaceId && l.tokenId === input.tokenId);
  while (matching.length >= OPFS_MAX_READER_LEASES_PER_DEVICE) this.leases.delete(matching.shift()!.id);
  const id = randomUUID(), expires = now + OPFS_READER_LEASE_TTL_MS;
  this.leases.set(id, { id, workspaceId: w.workspaceId, tokenId: input.tokenId, rev: snapshot.workspaceRev, expires });
  let files = snapshot.files;
  if (input.sinceRev !== undefined && Number.isSafeInteger(input.sinceRev) && input.sinceRev >= 0 && input.sinceRev <= snapshot.workspaceRev) {
   const old = await this.snapshot(w, input.sinceRev);
   if (old) {
    const before = new Map(old.files.map(f => [f.relPath, f])), after = new Map(snapshot.files.map(f => [f.relPath, f]));
    files = snapshot.files.filter(f => JSON.stringify(before.get(f.relPath)) !== JSON.stringify(f));
    for (const f of old.files) if (!after.has(f.relPath)) files.push({ relPath: f.relPath, sizeBytes: 0, sha256: "", etag: "", mtimeMs: 0, deleted: true });
   }
  }
  return { ...snapshot, files, protocolVersion: OPFS_SYNC_PROTOCOL_VERSION, workspaceId: w.workspaceId, masterEpoch: input.masterEpoch, manifestRevision: snapshot.workspaceRev, readerLeaseId: id, leaseExpiresAt: expires, generatedAt: now };
 }
 async getWorkspaceSummary(workspaceId: string): Promise<{ workspaceId: string; displayName: string; totalBytes: number; excludedCount: number; workspaceRev: number }> {
  const w = this.workspace(workspaceId);
  return this.locks.withWorkspaceReadLock(workspaceId, async () => {
   const latest = await this.latest(w);
   const summary = latest ?? { ...(await this.scan(w, false)), workspaceRev: 0 };
   return { workspaceId: w.workspaceId, displayName: w.displayName, totalBytes: summary.totalBytes, excludedCount: summary.excludedCount, workspaceRev: summary.workspaceRev };
  });
 }
 async getManifest(input: { workspaceId: string; tokenId: string; masterEpoch: number; sinceRev?: number; now?: number }): Promise<OpfsSyncManifest> {
  const w = this.workspace(input.workspaceId);
  const result = await this.locks.withWorkspaceReadLock(w.workspaceId, async () => { const latest = await this.latest(w), scanned = await this.scan(w, false); return this.differs(latest, scanned) ? undefined : this.response(w, latest!, input); });
  if (result) return result;
  return this.locks.withWorkspaceWriteLock(w.workspaceId, async () => { const latest = await this.latest(w), scanned = await this.scan(w, false); const current = this.differs(latest, scanned) ? await this.publishCommittedSnapshot(w.workspaceId) : latest!; return this.response(w, current, input); });
 }
 async readBlobChunk(input: { workspaceId: string; tokenId: string; sha256: string; rev?: number; lease?: string; offset: number; length: number; now?: number }): Promise<{ chunk: Buffer; chunkSha256: string; totalSize: number; eof: boolean; workspaceRev: number }> {
  const w = this.workspace(input.workspaceId);
  if ((input.rev === undefined) !== (input.lease === undefined)) fail(400, "invalid_lease_params");
  if (!/^[0-9a-f]{64}$/.test(input.sha256) || !Number.isSafeInteger(input.offset) || input.offset < 0 || !Number.isSafeInteger(input.length) || input.length <= 0 || input.length > OPFS_CHUNK_BYTES) fail(400, "invalid_blob_params");
  return this.locks.withWorkspaceReadLock(w.workspaceId, async () => {
   let snapshot: Snapshot | undefined;
   if (input.lease !== undefined) {
    const lease = this.leases.get(input.lease);
    if (!lease || lease.expires <= (input.now ?? Date.now()) || lease.workspaceId !== w.workspaceId || lease.tokenId !== input.tokenId || lease.rev !== input.rev) throw new OpfsSyncError(410, "sync_lease_expired", true, "Reader lease expired; re-fetch manifest");
    snapshot = await this.snapshot(w, input.rev!);
   } else snapshot = await this.latest(w);
   if (!snapshot || !snapshot.files.some(f => !f.deleted && f.sha256 === input.sha256)) return fail(404, "blob_not_found");
   let handle; try { handle = await open(this.file(w, ".naia-sync-blobs", input.sha256), "r"); } catch (e) { if ((e as NodeJS.ErrnoException).code === "ENOENT") return fail(404, "blob_not_found"); throw e; }
   try { const info = await handle.stat(), buffer = Buffer.alloc(input.length), { bytesRead } = await handle.read(buffer, 0, input.length, input.offset), chunk = buffer.subarray(0, bytesRead); return { chunk, chunkSha256: hash(chunk), totalSize: info.size, eof: input.offset + bytesRead >= info.size, workspaceRev: snapshot.workspaceRev }; } finally { await handle.close(); }
  });
 }
 async runGarbageCollection(workspaceId: string, now = Date.now()): Promise<void> {
  const w = this.workspace(workspaceId); await this.locks.withWorkspaceWriteLock(workspaceId, async () => {
   this.prune(now); const latest = await this.latest(w); const revs = new Set([...this.leases.values()].filter(l => l.workspaceId === workspaceId).map(l => l.rev)); if (latest) revs.add(latest.workspaceRev);
   const blobs = new Set<string>(); for (const rev of revs) { const snapshot = await this.snapshot(w, rev); if (!snapshot) throw new Error("pinned_manifest_missing"); for (const f of snapshot.files) if (!f.deleted) blobs.add(f.sha256); }
   for (const [dir, keep] of [[".naia-sync-manifests", (name: string) => !/^\d+\.json$/.test(name) || revs.has(Number(name.slice(0, -5)))], [".naia-sync-blobs", (name: string) => !/^[0-9a-f]{64}$/.test(name) || blobs.has(name)]] as const) {
    let names: string[]; try { names = await readdir(this.file(w, dir)); } catch (e) { if ((e as NodeJS.ErrnoException).code === "ENOENT") continue; throw e; }
    for (const name of names) if (!keep(name)) await rm(this.file(w, dir, name), { force: true });
   }
  });
 }
 private stagePath(workspaceId: string, uploadId: string): string { if (!/^[A-Za-z0-9_-]{8,128}$/.test(uploadId)) return fail(400, "invalid_upload_id"); return this.file(this.workspace(workspaceId), ".naia-sync-staging", `${uploadId}.part`); }
 async stageChunk(input: { workspaceId: string; uploadId: string; offset: number; chunk: Buffer; chunkSha256: string }): Promise<void> {
  const file = this.stagePath(input.workspaceId, input.uploadId);
  if (!Number.isSafeInteger(input.offset) || input.offset < 0 || (input.chunk.length === 0 && input.offset !== 0) || input.chunk.length > OPFS_CHUNK_BYTES) fail(400, "invalid_chunk");
  if (hash(input.chunk) !== input.chunkSha256) fail(400, "chunk_sha256_mismatch");
  if (input.offset + input.chunk.length > OPFS_HARD_CAP_BYTES) fail(413, "upload_too_large");
  await this.stagingLocks.withWorkspaceWriteLock(file, async () => {
   let size = 0; try { size = (await stat(file)).size; } catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
   if (size !== input.offset) fail(400, "invalid_chunk_offset");
   await mkdir(path.dirname(file), { recursive: true, mode: 0o700 }); const h = await open(file, "a+", 0o600); try { await h.writeFile(input.chunk); } finally { await h.close(); }
  });
 }
 async finalizeStagedUpload(input: { workspaceId: string; uploadId: string; expectedSha256: string; expectedSize: number }): Promise<string> {
  const file = this.stagePath(input.workspaceId, input.uploadId);
  return this.stagingLocks.withWorkspaceWriteLock(file, async () => { let info; try { info = await stat(file); } catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return fail(404, "staged_upload_not_found"); throw error; } if (!Number.isSafeInteger(input.expectedSize) || input.expectedSize < 0 || info.size !== input.expectedSize || await hashFile(file) !== input.expectedSha256) return fail(400, "file_sha256_mismatch"); return file; });
 }
 async discardStagedUpload(workspaceId: string, uploadId: string): Promise<void> { const file = this.stagePath(workspaceId, uploadId); await this.stagingLocks.withWorkspaceWriteLock(file, async () => { await rm(file, { force: true }); }); }
 async getSyncStatusSnapshot(pruneLeases = true): Promise<{ enabledWorkspaces: number; activeLeases: number; lastSyncAt: number | null; totalBytes: number; needsManualRecoveryWorkspaces: string[] }> {
  if (pruneLeases) this.prune(Date.now()); let totalBytes = 0; const needsManualRecoveryWorkspaces: string[] = [];
  for (const w of this.workspaces.values()) {
   totalBytes += (await this.latest(w))?.totalBytes ?? 0;
   let names: string[]; try { names = await readdir(this.file(w, ".naia-sync-txn")); } catch (e) { if ((e as NodeJS.ErrnoException).code === "ENOENT") continue; throw e; }
   for (const name of names) { try { const journal = await readJson<{ state: string }>(this.file(w, ".naia-sync-txn", name, "journal.json")); if (!journal || journal.state === "needs_manual_recovery") throw new Error("recovery_required"); } catch { needsManualRecoveryWorkspaces.push(w.workspaceId); break; } }
  }
  return { enabledWorkspaces: this.workspaces.size, activeLeases: this.leases.size, lastSyncAt: this.lastSyncAt, totalBytes, needsManualRecoveryWorkspaces };
 }
}
