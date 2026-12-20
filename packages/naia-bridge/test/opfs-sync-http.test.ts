import { afterEach, expect, it, vi } from "vitest";
import { createHash } from "node:crypto";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import http from "node:http";
import vm from "node:vm";
import { createBridgeServer, type BridgeServerHandle } from "../src/server.js";
import { OPFS_CHUNK_BYTES } from "../src/opfs-sync-quota.js";
import { OpfsSyncStore } from "../src/opfs-sync-store.js";

const dirs: string[] = [], servers: BridgeServerHandle[] = [];
const hash = (data: string | Buffer) => createHash("sha256").update(data).digest("hex");
afterEach(async () => { await Promise.all(servers.splice(0).map(s => s.close())); await Promise.all(dirs.splice(0).map(d => rm(d, { recursive: true, force: true }))); });
async function setup(extra: Parameters<typeof createBridgeServer>[0] = { stateDir: "" }) {
 const dir = await mkdtemp(path.join(tmpdir(), "sync-http-")); dirs.push(dir);
 const workspace = path.join(dir, "workspace"); await mkdir(workspace); await writeFile(path.join(workspace, "a.txt"), "old");
 const handle = await createBridgeServer({ ...extra, stateDir: path.join(dir, "state"), port: 0, controlToken: "control", opfsSyncWorkspaces: [{ workspaceId: "w", rootDir: workspace }] }); servers.push(handle);
 const pair = async (scopes: ("workspace:sync" | "chat:stream")[]) => { const code = handle.pairingStore.generateCode().code; const result = await handle.pairingStore.exchangeCode(code, "127.0.0.1", scopes); if (!result.ok) throw new Error("pairing failed"); return result; };
 const token = await pair(["workspace:sync"]); const base = `http://127.0.0.1:${handle.port}`;
 const call = (route: string, init: RequestInit = {}, bearer = token.token) => fetch(base + route, { ...init, headers: { authorization: `Bearer ${bearer}`, ...init.headers } });
 return { dir, workspace, handle, token, pair, base, call };
}
it("exposes scoped snapshots, stages chunks and commits without invalidating a pinned reader", async () => {
 const x = await setup();
 expect((await (await fetch(x.base + "/health")).json()).capabilities).toContain("opfs_sync");
 expect((await (await x.call("/v1/sync/workspaces")).json()).workspaces).toMatchObject([{ workspaceId: "w", totalBytes: 3 }]);
 const manifest = await (await x.call("/v1/sync/w/manifest")).json(); expect(manifest.workspaceRev).toBe(1);
 const blob = `/v1/sync/w/blob/${hash("old")}?rev=1&lease=${manifest.readerLeaseId}`;
 const before = await x.call(blob); expect(before.headers.get("x-chunk-sha256")).toBe(hash("old")); expect(await before.text()).toBe("old");
 expect((await x.call(`/v1/sync/w/blob/${hash("old")}?rev=1`)).status).toBe(400);
 expect((await x.call(`/v1/sync/w/blob/${hash("old")}?rev=1&lease=expired`)).status).toBe(410);
 const clock = vi.spyOn(Date, "now").mockReturnValue(manifest.leaseExpiresAt + 1);
 try { const expired = await x.call(blob); expect(expired.status).toBe(410); expect(await expired.json()).toMatchObject({ error: "sync_lease_expired" }); } finally { clock.mockRestore(); }
 expect((await x.call(`/v1/sync/w/blob/${hash("other")}`)).status).toBe(404);
 for (const [offset, data] of [[0, "ne"], [2, "w!"]] as const) expect((await x.call(`/v1/sync/w/stage/upload_01?offset=${offset}`, { method: "PUT", headers: { "x-chunk-sha256": hash(data) }, body: data })).status).toBe(200);
 const commit = await x.call("/v1/sync/w/commit", { method: "POST", body: JSON.stringify({ baseWorkspaceRev: 1, masterEpoch: 0, ops: [{ op: "write", relPath: "a.txt", expectedBaseEtag: hash("old"), uploadId: "upload_01", newSize: 4, newSha256: hash("new!") }] }) });
 expect(commit.status).toBe(200); expect(await commit.json()).toMatchObject({ workspaceRev: 2, manifestRevision: 2, committedOps: 1, conflictCopies: [] });
 expect(await (await x.call(blob)).text()).toBe("old");
 const status = await (await fetch(x.base + "/v1/control/status", { headers: { "x-naia-control-token": "control" } })).json();
 expect(status.opfsSync).toMatchObject({ totalBytes: 4, lastSyncAt: expect.any(Number) });
 expect(await readFile(path.join(x.workspace, "a.txt"), "utf8")).toBe("new!");
});
it("rejects a device revoked between staging verification and commit", async () => {
 const store = new OpfsSyncStore();
 const original = store.finalizeStagedUpload.bind(store); let revoke = async () => {};
 store.finalizeStagedUpload = async input => { const result = await original(input); await revoke(); return result; };
 const x = await setup({ stateDir: "", opfsSyncStore: store });
 revoke = async () => { await x.handle.pairingStore.revokeToken(x.token.token); };
 const m = await (await x.call("/v1/sync/w/manifest")).json();
 expect((await x.call("/v1/sync/w/stage/upload_04", { method: "PUT", headers: { "x-chunk-sha256": hash("new") }, body: "new" })).status).toBe(200);
 const result = await x.call("/v1/sync/w/commit", { method: "POST", body: JSON.stringify({ baseWorkspaceRev: m.workspaceRev, masterEpoch: 0, ops: [{ op: "write", relPath: "a.txt", expectedBaseEtag: hash("old"), uploadId: "upload_04", newSize: 3, newSha256: hash("new") }] }) });
 expect(result.status).toBe(403); expect(await result.json()).toMatchObject({ error: "device_revoked" }); expect(await readFile(path.join(x.workspace, "a.txt"), "utf8")).toBe("old");
});
it("enforces scope, validation, secret exclusion, conflicts and bounded chunks", async () => {
 const x = await setup();
 expect((await fetch(x.base + "/v1/sync/workspaces")).status).toBe(401);
 const legacy = await x.pair(["chat:stream"]);
 const denied = await x.call("/v1/sync/workspaces", {}, legacy.token); expect(denied.status).toBe(403); expect(await denied.json()).toMatchObject({ error: "forbidden_scope" });
 expect((await x.call("/v1/sync/w/manifest?sinceRev=-1")).status).toBe(400);
 const stage = (data: Buffer, sha: string) => x.call("/v1/sync/w/stage/upload_02", { method: "PUT", headers: { "x-chunk-sha256": sha }, body: data as unknown as BodyInit });
 expect((await stage(Buffer.from("bad"), hash("wrong"))).status).toBe(400);
 const tooLarge = await stage(Buffer.alloc(OPFS_CHUNK_BYTES + 1), hash("x")); expect(tooLarge.status).toBe(413); expect(await tooLarge.json()).toMatchObject({ error: "chunk_too_large" });
 const m = await (await x.call("/v1/sync/w/manifest")).json();
 const commit = (relPath: string, etag: string | null) => x.call("/v1/sync/w/commit", { method: "POST", body: JSON.stringify({ baseWorkspaceRev: m.workspaceRev, masterEpoch: 0, ops: [{ op: "delete", relPath, expectedBaseEtag: etag }] }) });
 expect((await commit(".env", null)).status).toBe(403);
 await writeFile(path.join(x.workspace, "a.txt"), "host");
 const conflict = await commit("a.txt", hash("old")); expect(conflict.status).toBe(409); expect(await conflict.json()).toMatchObject({ error: "etag_conflict" });
});
it.each([1, 2])("denies legacy version %s tokens even if a scope field was injected", async version => {
 const dir = await mkdtemp(path.join(tmpdir(), "sync-legacy-")); dirs.push(dir);
 const stateDir = path.join(dir, "state"), workspace = path.join(dir, "workspace"); await mkdir(stateDir); await mkdir(workspace);
 const token = "legacy-token", tokenHashHex = createHash("sha512").update(token).digest("hex");
 await writeFile(path.join(stateDir, "pairings.json"), JSON.stringify({ version, hashAlg: "sha512", tokens: [{ tokenId: "legacy", tokenHashHex, createdAt: Date.now(), expiresAt: Date.now() + 100000, scopes: ["workspace:sync"] }] }));
 const handle = await createBridgeServer({ stateDir, port: 0, opfsSyncWorkspaces: [{ workspaceId: "w", rootDir: workspace }] }); servers.push(handle);
 const response = await fetch(`http://127.0.0.1:${handle.port}/v1/sync/workspaces`, { headers: { authorization: `Bearer ${token}` } });
 expect(response.status).toBe(403); expect(await response.json()).toMatchObject({ error: "forbidden_scope" });
});
it("never serves a blob from a different workspace", async () => {
 const store = new OpfsSyncStore(), x = await setup({ stateDir: "", opfsSyncStore: store });
 const otherRoot = path.join(x.dir, "other"); await mkdir(otherRoot); await store.registerWorkspace({ workspaceId: "other", rootDir: otherRoot, displayName: "other" });
 await x.call("/v1/sync/w/manifest"); await x.call("/v1/sync/other/manifest");
 const result = await x.call(`/v1/sync/other/blob/${hash("old")}`); expect(result.status).toBe(404); expect(await result.json()).toMatchObject({ error: "blob_not_found" });
});
it("limits concurrent requests per token while allowing a second device", async () => {
 const x = await setup(), other = await x.pair(["workspace:sync"]);
 const req = http.request(x.base + "/v1/sync/w/stage/upload_03?offset=0", { method: "PUT", headers: { authorization: `Bearer ${x.token.token}`, "x-chunk-sha256": hash("abc"), "transfer-encoding": "chunked" } });
 req.on("error", () => {}); req.write("a");
 await new Promise(resolve => setTimeout(resolve, 50));
 const blocked = await x.call("/v1/sync/workspaces"); expect(blocked.status).toBe(429); expect(await blocked.json()).toMatchObject({ error: "sync_stream_limit_exceeded", retryable: true });
 expect((await x.call("/v1/sync/workspaces", {}, other.token)).status).toBe(200);
 req.end("bc"); await new Promise<void>(resolve => req.on("response", res => { res.resume(); res.on("end", resolve); }));
});
it("fails closed for fenced masters and manual recovery", async () => {
 let fenced = true;
 const x = await setup({ stateDir: "", opfsAccountScoped: true, opfsMasterLease: () => ({ masterEpoch: 1, assertActiveMasterLease: () => { if (fenced) throw new Error("fenced"); } }) });
 const m = await (await x.call("/v1/sync/w/manifest")).json();
 const commit = (epoch: number) => x.call("/v1/sync/w/commit", { method: "POST", body: JSON.stringify({ baseWorkspaceRev: m.workspaceRev, masterEpoch: epoch, ops: [{ op: "delete", relPath: "a.txt", expectedBaseEtag: hash("old") }] }) });
 expect((await commit(1)).status).toBe(503); fenced = false; expect((await commit(0)).status).toBe(409);
 const journal = path.join(x.workspace, ".naia-sync-txn", "broken"); await mkdir(journal, { recursive: true }); await writeFile(path.join(journal, "journal.json"), "{}");
 const response = await commit(1); expect(response.status).toBe(503); expect(await response.json()).toMatchObject({ error: "needs_manual_recovery" });
});
it("renders sync status and recovery alerts using text-only DOM helpers", async () => {
 const source = await readFile(path.resolve("ui/app.js"), "utf8");
 expect(source).not.toMatch(/innerHTML|outerHTML|insertAdjacentHTML/);
 const syncCard = source.slice(source.indexOf("function syncCard()"), source.indexOf("function devices()"));
 const nodes: Array<{ text?: string; role?: string }> = [];
 const node = { append: (...items: Array<{ text?: string; role?: string }>) => nodes.push(...items) };
 const el = (_tag: string, text: string) => ({ text, setAttribute: (_name: string, role: string) => { nodes.push({ role }); } });
 for (const opfsSync of [null, { enabledWorkspaces: 2, totalBytes: 42, activeLeases: 1, lastSyncAt: null, needsManualRecoveryWorkspaces: ["w"] }]) {
  vm.runInNewContext(syncCard + "\nsyncCard();", { status: { opfsSync }, card: () => node, el, Date });
 }
 expect(nodes.map(n => n.text).join(" ")).toContain("Not configured");
 expect(nodes.map(n => n.text).join(" ")).toContain("Enabled workspaces: 2");
 expect(nodes.map(n => n.text).join(" ")).toContain("Manual recovery required: w");
 expect(nodes.some(n => n.role === "alert")).toBe(true);
 expect(nodes.map(n => n.text).join(" ")).toContain(".env, keys, symlinks, *token*, *secret*");
});
