import { afterEach, describe, expect, it } from "vitest";
import { createHash } from "node:crypto";
import { mkdtemp, mkdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { OpfsSyncStore } from "../src/opfs-sync-store.js";
import { OPFS_CHUNK_BYTES, OPFS_READER_LEASE_TTL_MS } from "../src/opfs-sync-quota.js";
import { assertSafeWorkspaceFilePath, evaluateSyncFileExclusion } from "../src/opfs-sync-filter.js";
import { checkOpfsPreFlightQuota } from "../src/opfs-sync-quota.js";
const sha = (b: Buffer | string) => createHash("sha256").update(b).digest("hex");
const dirs: string[] = [];
async function setup() { const root = await mkdtemp(join(tmpdir(), "opfs-store-")); dirs.push(root); const store = new OpfsSyncStore(); await store.registerWorkspace({ workspaceId: "w", rootDir: root, displayName: "Work" }); return { root, store }; }
afterEach(async () => { await Promise.all(dirs.splice(0).map(d => rm(d, { recursive: true, force: true }))); });
describe("sync store", () => {
 it("filters and validates missing paths and formats quota", async () => {
  const { root } = await setup(); await mkdir(join(root, "packages")); await symlink(tmpdir(), join(root, "link"));
  expect(evaluateSyncFileExclusion("packages/foo/dist/a.js", { ignorePatterns: ["dist/"] }).excluded).toBe(true);
  expect(evaluateSyncFileExclusion("packages/foo/dist/a.js", { ignorePatterns: ["/dist/"] }).excluded).toBe(false);
  expect(await assertSafeWorkspaceFilePath(root, "packages/new/file", { allowMissingTail: true })).toBe(join(root, "packages/new/file"));
  await expect(assertSafeWorkspaceFilePath(root, "link/new", { allowMissingTail: true })).rejects.toThrow("symlink");
  await expect(assertSafeWorkspaceFilePath(root, "new/file")).rejects.toThrow();
  expect(checkOpfsPreFlightQuota({ workspaceSizeBytes: 1.234567 * 1024 ** 3, currentOpfsUsage: 0, deltaBytes: 0, quota: 0, usage: 0 })).toMatchObject({ warningMessage: expect.stringContaining("1.23 GiB") });
 });
 it("pins old blobs, returns exact delta, then expires leases and collects", async () => {
  const { root, store } = await setup(); await writeFile(join(root, "a.txt"), "old"); await writeFile(join(root, "gone.txt"), "gone"); await writeFile(join(root, ".env"), "secret"); await symlink(join(root, "a.txt"), join(root, "link"));
  const first = await store.getManifest({ workspaceId: "w", tokenId: "one", masterEpoch: 1, now: 100 });
  expect(first.workspaceRev).toBe(1); expect(first.files.map(f => f.relPath)).toEqual(["a.txt", "gone.txt"]);
  expect((await store.getManifest({ workspaceId: "w", tokenId: "other", masterEpoch: 1, now: 100 })).workspaceRev).toBe(1);
  await writeFile(join(root, "a.txt"), "new"); await rm(join(root, "gone.txt")); await writeFile(join(root, "added.txt"), "added");
  const second = await store.getManifest({ workspaceId: "w", tokenId: "one", masterEpoch: 1, sinceRev: 1, now: 101 });
  expect(second.workspaceRev).toBe(2); expect(second.files).toEqual(expect.arrayContaining([expect.objectContaining({ relPath: "a.txt", sha256: sha("new") }), expect.objectContaining({ relPath: "added.txt" }), expect.objectContaining({ relPath: "gone.txt", deleted: true })])); expect(second.files).toHaveLength(3);
  const request = { workspaceId: "w", tokenId: "one", sha256: sha("old"), rev: 1, lease: first.readerLeaseId, offset: 0, length: 64, now: 102 };
  await store.runGarbageCollection("w", 102); expect((await store.readBlobChunk(request)).chunk.toString()).toBe("old");
  await expect(store.readBlobChunk({ ...request, tokenId: "wrong" })).rejects.toMatchObject({ status: 410, error: "sync_lease_expired", retryable: true });
  await expect(store.readBlobChunk({ ...request, rev: undefined })).rejects.toMatchObject({ status: 400, error: "invalid_lease_params" });
  await expect(store.readBlobChunk({ ...request, lease: undefined })).rejects.toMatchObject({ status: 400, error: "invalid_lease_params" });
  await expect(store.readBlobChunk({ ...request, sha256: sha("secret") })).rejects.toMatchObject({ status: 404, error: "blob_not_found" });
  await store.runGarbageCollection("w", 101 + OPFS_READER_LEASE_TTL_MS); await expect(store.readBlobChunk({ ...request, now: 101 + OPFS_READER_LEASE_TTL_MS })).rejects.toMatchObject({ status: 410, error: "sync_lease_expired" });
  await expect(readFile(join(root, ".naia-sync-blobs", sha("old")))).rejects.toThrow(); await expect(readFile(join(root, ".naia-sync-manifests/1.json"))).rejects.toThrow();
 });
 it("evicts oldest leases and prevents cross-workspace reads", async () => {
  const { root, store } = await setup(); await writeFile(join(root, "a"), "a");
  const leases = []; for (let n = 0; n < 9; n++) leases.push(await store.getManifest({ workspaceId: "w", tokenId: "t", masterEpoch: 1, now: 100 + n }));
  await expect(store.readBlobChunk({ workspaceId: "w", tokenId: "t", sha256: sha("a"), rev: 1, lease: leases[0].readerLeaseId, offset: 0, length: 1, now: 110 })).rejects.toMatchObject({ status: 410 });
  const other = await mkdtemp(join(tmpdir(), "opfs-other-")); dirs.push(other); await store.registerWorkspace({ workspaceId: "other", rootDir: other, displayName: "Other" }); await store.getManifest({ workspaceId: "other", tokenId: "t", masterEpoch: 1, now: 110 });
  await expect(store.readBlobChunk({ workspaceId: "other", tokenId: "t", sha256: sha("a"), offset: 0, length: 1 })).rejects.toMatchObject({ status: 404 });
  await expect(store.readBlobChunk({ workspaceId: "other", tokenId: "t", sha256: sha("a"), rev: 1, lease: leases[8].readerLeaseId, offset: 0, length: 1, now: 110 })).rejects.toMatchObject({ status: 410 });
 });
 it("stages sequential chunks and verifies both chunk and file hashes", async () => {
  const { store } = await setup(); const a = Buffer.alloc(OPFS_CHUNK_BYTES, 65), b = Buffer.from("tail"), base = { workspaceId: "w", uploadId: "upload_123" };
  await store.stageChunk({ ...base, offset: 0, chunk: a, chunkSha256: sha(a) });
  const manifest = await store.getManifest({ workspaceId: "w", tokenId: "t", masterEpoch: 1 }); expect(manifest.files).toEqual([]);
  await expect(store.stageChunk({ ...base, offset: a.length, chunk: b, chunkSha256: sha(a) })).rejects.toMatchObject({ status: 400, error: "chunk_sha256_mismatch" });
  await expect(store.stageChunk({ ...base, offset: a.length, chunk: Buffer.alloc(OPFS_CHUNK_BYTES + 1), chunkSha256: "" })).rejects.toMatchObject({ status: 400 });
  await store.stageChunk({ ...base, offset: a.length, chunk: b, chunkSha256: sha(b) });
  await expect(store.finalizeStagedUpload({ ...base, expectedSize: a.length + b.length, expectedSha256: sha(b) })).rejects.toMatchObject({ status: 400, error: "file_sha256_mismatch" });
  const file = await store.finalizeStagedUpload({ ...base, expectedSize: a.length + b.length, expectedSha256: sha(Buffer.concat([a,b])) }); expect(await readFile(file)).toEqual(Buffer.concat([a,b])); await store.discardStagedUpload("w", base.uploadId);
 });
 it("stages an empty file and rejects a missing upload or invalid initial offset", async () => {
  const { root, store } = await setup();
  const empty = Buffer.alloc(0), base = { workspaceId: "w", uploadId: "empty_upload" };
  await expect(store.finalizeStagedUpload({ ...base, expectedSize: 0, expectedSha256: sha(empty) })).rejects.toMatchObject({ status: 404, error: "staged_upload_not_found" });
  await expect(store.stageChunk({ ...base, offset: 1, chunk: Buffer.from("x"), chunkSha256: sha("x") })).rejects.toMatchObject({ status: 400, error: "invalid_chunk_offset" });
  await expect(readFile(join(root, ".naia-sync-staging", "empty_upload.part"))).rejects.toMatchObject({ code: "ENOENT" });
  await store.stageChunk({ ...base, offset: 0, chunk: empty, chunkSha256: sha(empty) });
  const file = await store.finalizeStagedUpload({ ...base, expectedSize: 0, expectedSha256: sha(empty) });
  expect(await readFile(file)).toEqual(empty);
 });
});
