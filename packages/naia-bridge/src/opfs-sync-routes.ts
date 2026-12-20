import type { IncomingMessage, ServerResponse } from "node:http";
import { OpfsSyncError, OpfsSyncStore } from "./opfs-sync-store.js";
import { OpfsSyncJournalCommitter, type SyncBatchOperation } from "./opfs-sync-journal.js";
import { OPFS_CHUNK_BYTES, OPFS_SYNC_PROTOCOL_VERSION } from "./opfs-sync-quota.js";
import { hasPairingScope } from "./pairing.js";
import type { PairingTokenScope } from "./shell-tools-contract.js";
import type { AuditLogger } from "./audit-log.js";

const json = (res: ServerResponse, status: number, data: unknown) => { res.writeHead(status, { "content-type": "application/json" }); res.end(JSON.stringify(data)); };
const invalid = (error = "invalid_query"): never => { throw new OpfsSyncError(400, error); };
function integer(value: string | null, fallback?: number): number | undefined {
 if (value === null) return fallback;
 if (!/^(0|[1-9]\d*)$/.test(value) || !Number.isSafeInteger(Number(value))) return invalid();
 return Number(value);
}
async function readBounded(req: IncomingMessage, limit: number, code: string): Promise<Buffer> {
 return new Promise((resolve, reject) => {
  const chunks: Buffer[] = []; let size = 0, done = false;
  req.on("data", (part: Buffer) => { if (done) return; size += part.length; if (size > limit) { done = true; chunks.length = 0; reject(new OpfsSyncError(413, code)); return; } chunks.push(part); });
  req.once("end", () => { if (!done) { done = true; resolve(Buffer.concat(chunks, size)); } });
  req.once("error", error => { if (!done) { done = true; reject(error); } });
  req.once("aborted", () => { if (!done) { done = true; reject(new Error("request_aborted")); } });
 });
}
export function createOpfsSyncRoutes(deps: { store: OpfsSyncStore; committer: OpfsSyncJournalCommitter; audit: AuditLogger; verify: (bearer: string) => boolean; master?: () => { masterEpoch: number; assertActiveMasterLease(): void } | null; accountScoped?: boolean }) {
 const inflight = new Set<string>();
 return async (req: IncomingMessage, res: ServerResponse, url: URL, auth: { tokenId: string; scopes?: PairingTokenScope[]; bearer: string }) => {
  const method = req.method ?? "GET", parts = url.pathname.split("/").slice(3); let workspaceId = "", action = "unknown", status = 200;
  try {
   if (!hasPairingScope(auth.scopes, "workspace:sync")) throw new OpfsSyncError(403, "forbidden_scope");
   if (inflight.has(auth.tokenId)) throw new OpfsSyncError(429, "sync_stream_limit_exceeded", true);
   inflight.add(auth.tokenId);
   try {
    try { workspaceId = parts[0] ? decodeURIComponent(parts[0]) : ""; } catch { return invalid(); }
    action = parts[1] ?? "workspaces";
    const master = deps.master?.();
    if (method === "GET" && workspaceId === "workspaces" && parts.length === 1) {
     const snapshot = await deps.store.getSyncStatusSnapshot();
     const workspaces = await Promise.all(deps.store.listWorkspaces().map(async w => { const m = await deps.store.getManifest({ workspaceId: w.workspaceId, tokenId: auth.tokenId, masterEpoch: master?.masterEpoch ?? 0 }); return { workspaceId: w.workspaceId, displayName: w.displayName, totalBytes: m.totalBytes, excludedCount: m.excludedCount, needsManualRecovery: snapshot.needsManualRecoveryWorkspaces.includes(w.workspaceId) }; }));
     json(res, 200, { protocolVersion: OPFS_SYNC_PROTOCOL_VERSION, workspaces }); return;
    }
    if (method === "GET" && action === "manifest" && parts.length === 2) { json(res, 200, await deps.store.getManifest({ workspaceId, tokenId: auth.tokenId, masterEpoch: master?.masterEpoch ?? 0, sinceRev: integer(url.searchParams.get("sinceRev")) })); return; }
    if (method === "GET" && action === "blob" && parts.length === 3) {
     const result = await deps.store.readBlobChunk({ workspaceId, tokenId: auth.tokenId, sha256: parts[2], rev: integer(url.searchParams.get("rev")), lease: url.searchParams.get("lease") ?? undefined, offset: integer(url.searchParams.get("offset"), 0)!, length: integer(url.searchParams.get("length"), OPFS_CHUNK_BYTES)! });
     res.writeHead(200, { "content-type": "application/octet-stream", "x-chunk-sha256": result.chunkSha256, "x-sync-total-size": String(result.totalSize), "x-sync-eof": String(result.eof), "x-sync-workspace-rev": String(result.workspaceRev) }); res.end(result.chunk); return;
    }
    if (method === "PUT" && action === "stage" && parts.length === 3) {
     const offset = integer(url.searchParams.get("offset"), 0)!, chunkSha256 = req.headers["x-chunk-sha256"];
     if (typeof chunkSha256 !== "string" || !/^[a-f0-9]{64}$/.test(chunkSha256)) return invalid("invalid_chunk_sha256");
     const chunk = await readBounded(req, OPFS_CHUNK_BYTES, "chunk_too_large"); await deps.store.stageChunk({ workspaceId, uploadId: parts[2], offset, chunk, chunkSha256 });
     json(res, 200, { ok: true, uploadId: parts[2], offset, bytesWritten: chunk.length, chunkSha256 }); return;
    }
    if (method === "POST" && action === "commit" && parts.length === 2) {
     let body: any; try { body = JSON.parse((await readBounded(req, 1024 * 1024, "payload_too_large")).toString()); } catch (e) { if (e instanceof OpfsSyncError) throw e; return invalid("invalid_json"); }
     if (!body || !Number.isSafeInteger(body.baseWorkspaceRev) || body.baseWorkspaceRev < 0 || !Number.isSafeInteger(body.masterEpoch) || body.masterEpoch < 0 || !Array.isArray(body.ops) || !body.ops.length || (body.conflictPolicy !== undefined && !["reject", "conflict_copy"].includes(body.conflictPolicy)) || body.ops.some((op: any) => !op || typeof op.relPath !== "string" || !(op.expectedBaseEtag === null || typeof op.expectedBaseEtag === "string") || !["write", "delete"].includes(op.op) || (op.op === "write" && (typeof op.uploadId !== "string" || !/^[a-f0-9]{64}$/.test(op.newSha256) || !Number.isSafeInteger(op.newSize) || op.newSize < 0)))) return invalid("invalid_batch");
     const assertCommitAllowed = () => { if (!deps.verify(auth.bearer)) throw new OpfsSyncError(403, "device_revoked"); const lease = deps.master?.(); if (deps.accountScoped || lease) { if (!lease) throw new OpfsSyncError(503, "master_lease_expired", true); try { lease.assertActiveMasterLease(); } catch { throw new OpfsSyncError(503, "master_lease_expired", true); } if (lease.masterEpoch !== body.masterEpoch) throw new OpfsSyncError(409, "stale_master_epoch"); } };
     const result = await deps.committer.commitBatch({ workspaceId, deviceId: auth.tokenId, masterEpoch: body.masterEpoch, baseWorkspaceRev: body.baseWorkspaceRev, ops: body.ops as SyncBatchOperation[], conflictPolicy: body.conflictPolicy, assertCommitAllowed, reportResults: true });
     json(res, 200, { ok: true, workspaceId, manifestRevision: result.workspaceRev, ...result }); return;
    }
    throw new OpfsSyncError(404, "not_found");
   } finally { inflight.delete(auth.tokenId); }
  } catch (e) { const err = e instanceof OpfsSyncError ? e : new OpfsSyncError(500, "internal_error"); status = err.status; if (!res.headersSent) { if (err.status === 413) res.setHeader("connection", "close"); json(res, err.status, { error: err.error, ...(err.retryable ? { retryable: true } : {}), ...(err.message !== err.error ? { message: err.message } : {}) }); } }
  finally { void deps.audit.record({ event: "opfs_sync", method, path: "/v1/sync", status, detail: { tokenId: auth.tokenId, deviceId: auth.tokenId, workspaceId, action } }).catch(() => {}); }
 };
}
