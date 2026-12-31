import { describe, it, expect } from "vitest";
import { mkdtemp, mkdir, writeFile, symlink, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { checkOpfsPreFlightQuota, OPFS_HARD_CAP_BYTES } from "../src/opfs-sync-quota.js";
import { WorkspaceRwLockManager } from "../src/opfs-sync-lock.js";
import { validateSyncRelPath, evaluateSyncFileExclusion, parseNaiaSyncIgnore, assertSafeWorkspaceFilePath } from "../src/opfs-sync-filter.js";
const gib = 1024 ** 3;
const quota = (values: Partial<Parameters<typeof checkOpfsPreFlightQuota>[0]> = {}) => checkOpfsPreFlightQuota({ workspaceSizeBytes: 2*gib, currentOpfsUsage: 0, deltaBytes: 2*gib, quota: 10*gib, usage: 0, ...values });
describe("quota", () => {
 it("checks remaining space, warning and limits", () => {
  expect(quota({usage:9*gib})).toMatchObject({ok:false,reason:"insufficient_remaining_quota",warningMessage:expect.stringMatching(/2 GiB.*1 GiB/)});
  expect(quota()).toMatchObject({ok:true,softWarn:false});
  expect(quota({workspaceSizeBytes:8.2*gib, deltaBytes:0})).toMatchObject({softWarn:true});
  expect(quota({workspaceSizeBytes:OPFS_HARD_CAP_BYTES+1})).toMatchObject({ok:false});
  for (const n of [-1, NaN, Infinity]) expect(quota({usage:n})).toMatchObject({ok:false,reason:"invalid_quota_input"});
 });
});
describe("lock", () => {
 it("allows readers, gives queued writer priority, isolates workspaces and releases errors", async () => {
  const lock = new WorkspaceRwLockManager(); const events: string[] = []; let release!: () => void;
  const gate = new Promise<void>(r => { release = r; });
  const r1 = lock.withWorkspaceReadLock("a", async () => { events.push("r1"); await gate; });
  const r2 = lock.withWorkspaceReadLock("a", async () => { events.push("r2"); await gate; });
  await Promise.resolve();
  const w = lock.withWorkspaceWriteLock("a", async () => { events.push("w"); });
  const r3 = lock.withWorkspaceReadLock("a", async () => { events.push("r3"); });
  await lock.withWorkspaceWriteLock("b", async () => { events.push("b"); });
  expect(events).toEqual(["r1","r2","b"]); release(); await Promise.all([r1,r2,w,r3]); expect(events).toEqual(["r1","r2","b","w","r3"]);
  await expect(lock.withWorkspaceWriteLock("a", async () => { throw Error("failure"); })).rejects.toThrow("failure");
  await expect(lock.withWorkspaceReadLock("a", async () => 1)).resolves.toBe(1);
 });
});
describe("filter", () => {
 it("denies sensitive names and unsafe paths", () => {
  for (const p of [".env", ".env.local", "foo.env", "keys/a.txt", ".ssh/id_rsa", "cert.pem", "my_token.txt", "MySecret.json", ".git/HEAD", ".naia-sync-meta.json", "control.token", "audit-2026.jsonl", ".netrc", ".npmrc", ".pypirc", ".pgpass", "credentials.json", "service-account-prod.json", ".aws/x", ".gnupg/x", "x.key", "x.p12", "x.pfx", "x.jks", "id_ed25519", "identity.json", "pairings.json", "runtime.json", "daemon.lock", "audit.jsonl", ".naia-sync-txn/x", ".naia-sync-blobs/x", ".naia-sync-manifests/x"]) expect(evaluateSyncFileExclusion(p,{ignorePatterns:["!.env","!*secret*"]}).excluded,p).toBe(true);
  for (const p of ["", "/a", "C:abc", "a/../b", "a/./b", "a\\b", "%2e", "%2F", "%5c", "a\u202eb", "a\0b"]) expect(validateSyncRelPath(p),p).toBe(false);
  expect(evaluateSyncFileExclusion("x", {isSymlink:true})).toMatchObject({reason:"symlink"});
 });
 it("applies ignore and negation", () => {
  const rules = parseNaiaSyncIgnore("# comment\n\ndist/\n!dist/keep.js\n");
  expect(evaluateSyncFileExclusion("dist/a.js").excluded).toBe(false);
  expect(evaluateSyncFileExclusion("dist/a.js",{ignorePatterns:rules}).excluded).toBe(true);
  expect(evaluateSyncFileExclusion("dist/keep.js",{ignorePatterns:rules}).excluded).toBe(false);
  expect(evaluateSyncFileExclusion("node_modules/x").reason).toBe("default_excluded");
 });
 it("rejects direct and parent symlinks", async () => {
  const dir = await mkdtemp(join(tmpdir(),"sync-"));
  try { await mkdir(join(dir,"root")); await writeFile(join(dir,"outside"),"x"); await symlink(join(dir,"outside"),join(dir,"root","link")); await symlink(dir,join(dir,"root","parent"));
   await expect(assertSafeWorkspaceFilePath(join(dir,"root"),"link")).rejects.toThrow("symlink");
   await expect(assertSafeWorkspaceFilePath(join(dir,"root"),"parent/outside")).rejects.toThrow("symlink");
  } finally { await rm(dir,{recursive:true,force:true}); }
 });
});
