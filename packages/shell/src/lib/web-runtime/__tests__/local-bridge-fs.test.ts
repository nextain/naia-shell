import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import {
	listWorkLedgerCards,
	updateWorkLedgerCardStatus,
	upsertWorkLedgerCard,
} from "../../../apps/ax-dashboard/ax-opfs-adapter";
import { ensureAxSeedData, readScheduleStore } from "../../../apps/ax-dashboard/ax-store";
import {
	BridgeConflictError,
	BridgePreconditionFailedError,
	createLocalBridgeWebFs,
} from "../local-bridge-fs";
import { WEB_ADK_PATH } from "../web-adk-path";
import { createMemoryWebFs, createOpfsWebFs, type WebFsDirectoryHandle } from "../web-fs";

interface TestBridgeServerHandle {
	port: number;
	pairingCode: string;
	close: () => Promise<void>;
}

interface TestBridgeModule {
	createBridgeServer: (opts: {
		host: string;
		port: number;
		stateDir: string;
		workspaceDir: string;
		workspaceSource?: "explicit" | "default";
		requireApproval?: boolean;
	}) => Promise<TestBridgeServerHandle>;
}

async function loadBridgeServerFactory(): Promise<TestBridgeModule["createBridgeServer"]> {
	// Import bridge TypeScript source directly (zero reliance on pre-built dist/ artifacts).
	const bridgeSourcePath = fileURLToPath(
		new URL("../../../../../naia-bridge/src/server.ts", import.meta.url),
	);
	const mod = (await import(/* @vite-ignore */ bridgeSourcePath)) as TestBridgeModule;
	return mod.createBridgeServer;
}

describe("LocalBridgeWebFs CAS & writeIfAbsent E2E against real naia-bridge HTTP server", () => {
	let handle: TestBridgeServerHandle | null = null;
	const tmpDirs: string[] = [];

	function makeTmpDir(prefix: string): string {
		const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
		tmpDirs.push(dir);
		return dir;
	}

	async function startBridge(workspaceDir: string): Promise<{ baseUrl: string; token: string }> {
		const createBridgeServer = await loadBridgeServerFactory();
		const stateDir = makeTmpDir("naia-shell-bridge-fs-state-");
		const srv = await createBridgeServer({
			host: "127.0.0.1",
			port: 0,
			stateDir,
			workspaceDir,
			workspaceSource: "explicit",
			requireApproval: false,
		});
		handle = srv;
		const baseUrl = `http://127.0.0.1:${srv.port}`;
		const pairRes = await fetch(`${baseUrl}/v1/pair/exchange`, {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ code: srv.pairingCode }),
		});
		expect(pairRes.status).toBe(200);
		const { token } = (await pairRes.json()) as { token: string };
		return { baseUrl, token };
	}

	afterEach(async () => {
		if (handle) {
			await handle.close();
			handle = null;
		}
		for (const dir of tmpDirs.splice(0)) {
			fs.rmSync(dir, { recursive: true, force: true });
		}
	});

	it("creates and updates .ax/schedule.json and .ax/work-ledger.json via writeBytes and writeIfAbsent with zero 428 errors", async () => {
		const ws = makeTmpDir("naia-shell-bridge-fs-ws-");
		const { baseUrl, token } = await startBridge(ws);

		const client = createLocalBridgeWebFs({
			baseUrl: () => baseUrl,
			getToken: () => token,
			fetchImpl: fetch,
		});

		// 1. Unprimed writeBytes on .ax/schedule.json MUST fail closed (409 ax_etag_not_loaded) and never probe-and-overwrite
		const sched1 = `${JSON.stringify({ version: 1, items: [{ id: "s1", title: "Kickoff" }] }, null, 2)}\n`;
		await expect(
			client.writeBytes(`${WEB_ADK_PATH}/.ax/schedule.json`, sched1),
		).rejects.toSatisfy(
			(err: unknown) =>
				err instanceof BridgeConflictError &&
				err.status === 409 &&
				err.code === "ax_etag_not_loaded",
		);

		// Reading absent state primes "absent", allowing conditional create via If-None-Match: *
		expect(await client.readText(`${WEB_ADK_PATH}/.ax/schedule.json`)).toBeNull();
		await client.writeBytes(`${WEB_ADK_PATH}/.ax/schedule.json`, sched1);
		expect(await client.readText(`${WEB_ADK_PATH}/.ax/schedule.json`)).toBe(sched1);

		// 2. Subsequent writeBytes after readText updates via If-Match using tracked ETag (zero 428)
		const sched2 = `${JSON.stringify(
			{
				version: 1,
				items: [
					{ id: "s1", title: "Kickoff" },
					{ id: "s2", title: "Demo" },
				],
			},
			null,
			2,
		)}\n`;
		await client.writeBytes(".ax/schedule.json", sched2);
		expect(fs.readFileSync(path.join(ws, ".ax", "schedule.json"), "utf8")).toBe(sched2);

		// 3. writeIfAbsent creates .ax/work-ledger.json when absent, and returns created: false (never throws) when present
		const ledger1 = `${JSON.stringify({ version: 1, items: [{ id: "w1", title: "Ship CAS" }] }, null, 2)}\n`;
		const firstCreate = await client.writeIfAbsent(".ax/work-ledger.json", ledger1);
		expect(firstCreate.created).toBe(true);
		expect(typeof firstCreate.etag).toBe("string");

		const secondCreate = await client.writeIfAbsent(
			".ax/work-ledger.json",
			'{"version":1,"items":[{"id":"clobber","title":"No"}]}\n',
		);
		expect(secondCreate.created).toBe(false);
		expect(secondCreate.etag).toBe(firstCreate.etag);
		expect(fs.readFileSync(path.join(ws, ".ax", "work-ledger.json"), "utf8")).toBe(ledger1);

		// 4. Using explicit expectedEtag from writeIfAbsent updates cleanly via If-Match (without polluting lastReadEtag)
		const ledger2 = `${JSON.stringify(
			{
				version: 1,
				items: [
					{ id: "w1", title: "Ship CAS" },
					{ id: "w2", title: "Verify E2E" },
				],
			},
			null,
			2,
		)}\n`;
		await client.writeBytes(".ax/work-ledger.json", ledger2, {
			expectedEtag: secondCreate.etag,
		});
		expect(fs.readFileSync(path.join(ws, ".ax", "work-ledger.json"), "utf8")).toBe(ledger2);

		// 5. writeIfAbsent also works on non-canonical workspace files like work/index.md
		const idx1 = await client.writeIfAbsent("work/index.md", "# Initial\n");
		expect(idx1.created).toBe(true);
		const idx2 = await client.writeIfAbsent("work/index.md", "# Overwrite Attempt\n");
		expect(idx2.created).toBe(false);
		expect(idx2.etag).toBe(idx1.etag);
		expect(fs.readFileSync(path.join(ws, "work", "index.md"), "utf8")).toBe("# Initial\n");
	});

	it("prevents lost updates on a SINGLE shared LocalBridgeWebFs when two operations read version A concurrently", async () => {
		const ws = makeTmpDir("naia-shell-bridge-fs-same-client-");
		const { baseUrl, token } = await startBridge(ws);

		const sharedClient = createLocalBridgeWebFs({
			baseUrl: () => baseUrl,
			getToken: () => token,
			fetchImpl: fetch,
		});

		const payloadA = '{"version":1,"items":[{"id":"a","title":"Version A"}]}\n';
		const payloadB = '{"version":1,"items":[{"id":"a","title":"Version A"},{"id":"b","title":"Op 1 Write B"}]}\n';
		const payloadA2 = '{"version":1,"items":[{"id":"a","title":"Version A"},{"id":"a2","title":"Op 2 Stale A-based Write"}]}\n';
		const payloadC = '{"version":1,"items":[{"id":"a","title":"Version A"},{"id":"b","title":"Op 1 Write B"},{"id":"c","title":"Op 3 Write C"}]}\n';

		const seed = await sharedClient.writeIfAbsent(".ax/work-ledger.json", payloadA);
		expect(seed.created).toBe(true);

		// Op 1 and Op 2 BOTH read version A through the SAME shared LocalBridgeWebFs instance
		const r1 = await sharedClient.readText(".ax/work-ledger.json");
		const r2 = await sharedClient.readText(".ax/work-ledger.json");
		expect(r1).toBe(payloadA);
		expect(r2).toBe(payloadA);

		// Op 1 writes B -> succeeds (200); shared cache must NOT advance to B's ETag!
		await sharedClient.writeBytes(".ax/work-ledger.json", payloadB);
		expect(fs.readFileSync(path.join(ws, ".ax", "work-ledger.json"), "utf8")).toBe(payloadB);

		// Op 2 writes its stale A-based payload -> MUST reject with 409 BridgeConflictError, preserving payloadB!
		await expect(
			sharedClient.writeBytes(".ax/work-ledger.json", payloadA2),
		).rejects.toSatisfy(
			(err: unknown) => err instanceof BridgeConflictError && err.status === 409,
		);
		expect(fs.readFileSync(path.join(ws, ".ax", "work-ledger.json"), "utf8")).toBe(payloadB);

		// Sequential Op 3 reads B explicitly and writes C -> succeeds (200)
		const r3 = await sharedClient.readTextWithEtag(".ax/work-ledger.json");
		expect(r3.text).toBe(payloadB);
		expect(typeof r3.etag).toBe("string");
		await sharedClient.writeBytes(".ax/work-ledger.json", payloadC);
		expect(fs.readFileSync(path.join(ws, ".ax", "work-ledger.json"), "utf8")).toBe(payloadC);
	});

	it("preserves user schedule and work/index.md on cold-start race with ensureAxSeedData and rejects unprimed writeBytes", async () => {
		const ws = makeTmpDir("naia-shell-bridge-fs-coldstart-");
		const { baseUrl, token } = await startBridge(ws);

		const bridgeFs = createLocalBridgeWebFs({
			baseUrl: () => baseUrl,
			getToken: () => token,
			fetchImpl: fetch,
		});
		const concurrentWriter = createLocalBridgeWebFs({
			baseUrl: () => baseUrl,
			getToken: () => token,
			fetchImpl: fetch,
		});

		const realUserSchedule = `${JSON.stringify(
			{
				version: 1,
				agentId: "naia",
				updatedAt: "2026-12-21T01:00:00.000Z",
				items: [
					{
						id: "user-sched-1",
						title: "Production Launch Review",
						kind: "schedule",
						status: "todo",
						start: "2026-12-22T10:00",
						updatedAt: "2026-12-21T01:00:00.000Z",
					},
				],
			},
			null,
			2,
		)}\n`;
		const realUserIndex = "# User Sprint Plan\nKeep this untouched!\n";

		// Unprimed writeBytes without prior read must fail closed with 409 ax_etag_not_loaded
		// and NEVER probe-and-overwrite a concurrently created schedule.
		await concurrentWriter.writeIfAbsent(".ax/schedule.json", realUserSchedule);
		await concurrentWriter.writeIfAbsent("work/index.md", realUserIndex);

		await expect(
			bridgeFs.writeBytes(
				`${WEB_ADK_PATH}/.ax/schedule.json`,
				'{"version":1,"agentId":"naia","updatedAt":"2026-12-21T00:00:00.000Z","items":[]}\n',
			),
		).rejects.toSatisfy(
			(err: unknown) =>
				err instanceof BridgeConflictError &&
				err.status === 409 &&
				err.code === "ax_etag_not_loaded",
		);

		// ensureAxSeedData uses writeIfAbsent (If-None-Match: *) and preserves existing user files
		await ensureAxSeedData(bridgeFs);
		const store = await readScheduleStore(bridgeFs);
		expect(store.items.map((i) => i.id)).toEqual(["user-sched-1"]);
		expect(store.items[0]?.title).toBe("Production Launch Review");
		expect(fs.readFileSync(path.join(ws, "work", "index.md"), "utf8")).toBe(realUserIndex);
		// .ax/work-ledger.json was absent, so ensureAxSeedData seeded it cleanly
		expect(fs.existsSync(path.join(ws, ".ax", "work-ledger.json"))).toBe(true);

		// Verify pure MemoryWebFs and OpfsWebFs writeIfAbsent also never clobber concurrent user writes
		const memFs = createMemoryWebFs();
		await memFs.writeBytes("naia-adk/work/index.md", realUserIndex);
		const memRes = await memFs.writeIfAbsent?.("naia-adk/work/index.md", "# Default\n");
		expect(memRes).toEqual({ created: false, etag: null });
		expect(await memFs.readText("naia-adk/work/index.md")).toBe(realUserIndex);

		const files = new Map<string, string>();
		const fakeRoot: WebFsDirectoryHandle = {
			async getDirectoryHandle() {
				return fakeRoot;
			},
			async getFileHandle(name, opts) {
				if (!files.has(name)) {
					if (!opts?.create) {
						throw new DOMException("Not found", "NotFoundError");
					}
					files.set(name, "");
				}
				return {
					async getFile() {
						return { text: async () => files.get(name) ?? "" };
					},
					async createWritable() {
						let buf = "";
						return {
							async write(chunk) {
								buf = typeof chunk === "string" ? chunk : await chunk.text();
							},
							async close() {
								files.set(name, buf);
							},
						};
					},
				};
			},
			async removeEntry(name) {
				files.delete(name);
			},
		};
		const opfsFs = createOpfsWebFs(async () => fakeRoot);
		await opfsFs.writeBytes("naia-adk/work/index.md", realUserIndex);
		const opfsRes = await opfsFs.writeIfAbsent?.("naia-adk/work/index.md", "# Default\n");
		expect(opfsRes).toEqual({ created: false, etag: null });
		expect(await opfsFs.readText("naia-adk/work/index.md")).toBe(realUserIndex);
	});

	it("throws BridgeConflictError (409) on concurrent stale CAS write and BridgePreconditionFailedError (412) on stale absent write", async () => {
		const ws = makeTmpDir("naia-shell-bridge-fs-conflict-");
		const { baseUrl, token } = await startBridge(ws);

		const clientA = createLocalBridgeWebFs({
			baseUrl: () => baseUrl,
			getToken: () => token,
			fetchImpl: fetch,
		});
		const clientB = createLocalBridgeWebFs({
			baseUrl: () => baseUrl,
			getToken: () => token,
			fetchImpl: fetch,
		});

		// Both clients observe absent .ax/work-ledger.json
		expect(await clientA.readText(".ax/work-ledger.json")).toBeNull();
		expect(await clientB.readText(".ax/work-ledger.json")).toBeNull();

		// Client A creates it first (201)
		const docA1 = '{"version":1,"items":[{"id":"a1","title":"A1"}]}\n';
		await clientA.writeBytes(".ax/work-ledger.json", docA1);

		// Client B still thinks it's absent -> sends If-None-Match: * -> gets 412 BridgePreconditionFailedError
		await expect(
			clientB.writeBytes(".ax/work-ledger.json", '{"version":1,"items":[{"id":"b1","title":"B1"}]}\n'),
		).rejects.toSatisfy(
			(err: unknown) => err instanceof BridgePreconditionFailedError && err.status === 412,
		);
		expect(fs.readFileSync(path.join(ws, ".ax", "work-ledger.json"), "utf8")).toBe(docA1);

		// Client B reads latest state, Client A reads A1 and updates ahead of Client B -> Client B gets 409 BridgeConflictError
		expect(await clientB.readText(".ax/work-ledger.json")).toBe(docA1);
		expect(await clientA.readText(".ax/work-ledger.json")).toBe(docA1);
		const docA2 = '{"version":1,"items":[{"id":"a1","title":"A1"},{"id":"a2","title":"A2"}]}\n';
		await clientA.writeBytes(".ax/work-ledger.json", docA2);

		await expect(
			clientB.writeBytes(".ax/work-ledger.json", '{"version":1,"items":[{"id":"b2","title":"B2"}]}\n'),
		).rejects.toSatisfy(
			(err: unknown) => err instanceof BridgeConflictError && err.status === 409,
		);
		expect(fs.readFileSync(path.join(ws, ".ax", "work-ledger.json"), "utf8")).toBe(docA2);

		// After re-reading via readBytes, Client B updates cleanly with fresh ETag
		const latestBytes = await clientB.readBytes?.(".ax/work-ledger.json");
		expect(new TextDecoder().decode(latestBytes ?? new Uint8Array())).toBe(docA2);
		const docB3 =
			'{"version":1,"items":[{"id":"a1","title":"A1"},{"id":"a2","title":"A2"},{"id":"b3","title":"B3"}]}\n';
		await clientB.writeBytes(".ax/work-ledger.json", docB3);
		expect(fs.readFileSync(path.join(ws, ".ax", "work-ledger.json"), "utf8")).toBe(docB3);
	});

	it("keeps ax-opfs-adapter upsertWorkLedgerCard and updateWorkLedgerCardStatus compatible against real bridge CAS (zero 428)", async () => {
		const ws = makeTmpDir("naia-shell-bridge-fs-adapter-");
		const { baseUrl, token } = await startBridge(ws);

		const client = createLocalBridgeWebFs({
			baseUrl: () => baseUrl,
			getToken: () => token,
			fetchImpl: fetch,
		});

		const created = await upsertWorkLedgerCard(
			{ title: "Close WP4-1 r1 BLOCKERs", role: "naia", status: "open" },
			client,
		);
		expect(created.title).toBe("Close WP4-1 r1 BLOCKERs");

		const updated = await updateWorkLedgerCardStatus(created.id, "done", client);
		expect(updated?.status).toBe("done");

		const listed = await listWorkLedgerCards(client);
		expect(listed).toHaveLength(1);
		expect(listed[0]?.id).toBe(created.id);
		expect(listed[0]?.status).toBe("done");
	});
});
