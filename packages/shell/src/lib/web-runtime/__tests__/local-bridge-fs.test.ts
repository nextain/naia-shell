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
import {
	ensureAxSeedData,
	listScheduleItems,
	readScheduleStore,
	upsertScheduleItem,
} from "../../../apps/ax-dashboard/ax-store";
import {
	writeSyncedDownloadFile,
} from "../../../apps/cloud-drive-sync/sync-engine";
import {
	BridgeConflictError,
	BridgePreconditionFailedError,
	createLocalBridgeWebFs,
	isCanonicalAxPath,
} from "../local-bridge-fs";
import {
	createEncryptedOpfsBackup,
	restoreEncryptedOpfsBackup,
	sha256Hex,
} from "../opfs-cloud-backup";
import { WEB_ADK_PATH, webAdkOpfsPath } from "../web-adk-path";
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

	it("creates and updates .ax/schedule.json and .ax/work-ledger.json via explicit per-operation preconditions and writeIfAbsent with zero 428 errors", async () => {
		const ws = makeTmpDir("naia-shell-bridge-fs-ws-");
		const { baseUrl, token } = await startBridge(ws);

		const client = createLocalBridgeWebFs({
			baseUrl: () => baseUrl,
			getToken: () => token,
			fetchImpl: fetch,
		});

		// 1. Unpinned writeBytes on .ax/schedule.json MUST fail closed (409 ax_etag_not_loaded),
		// BOTH before and AFTER readText() (ZERO shared instance-level ETag cache).
		const sched1 = `${JSON.stringify({ version: 1, items: [{ id: "s1", title: "Kickoff" }] }, null, 2)}\n`;
		await expect(
			client.writeBytes(`${WEB_ADK_PATH}/.ax/schedule.json`, sched1),
		).rejects.toSatisfy(
			(err: unknown) =>
				err instanceof BridgeConflictError &&
				err.status === 409 &&
				err.code === "ax_etag_not_loaded",
		);

		expect(await client.readText(`${WEB_ADK_PATH}/.ax/schedule.json`)).toBeNull();
		await expect(
			client.writeBytes(`${WEB_ADK_PATH}/.ax/schedule.json`, sched1),
		).rejects.toSatisfy(
			(err: unknown) =>
				err instanceof BridgeConflictError &&
				err.status === 409 &&
				err.code === "ax_etag_not_loaded",
		);

		// Explicit absent precondition creates cleanly via If-None-Match: *
		const initialRead = await client.readTextWithEtag(`${WEB_ADK_PATH}/.ax/schedule.json`);
		expect(initialRead).toEqual({ text: null, etag: "absent" });
		await client.writeBytes(`${WEB_ADK_PATH}/.ax/schedule.json`, sched1, {
			expectedEtag: initialRead.etag,
		});

		const afterCreate = await client.readTextWithEtag(`${WEB_ADK_PATH}/.ax/schedule.json`);
		expect(afterCreate.text).toBe(sched1);
		expect(typeof afterCreate.etag).toBe("string");

		// Even after reading an existing file, unpinned writeBytes still fails closed
		await expect(
			client.writeBytes(".ax/schedule.json", sched1),
		).rejects.toSatisfy(
			(err: unknown) =>
				err instanceof BridgeConflictError &&
				err.status === 409 &&
				err.code === "ax_etag_not_loaded",
		);

		// 2. Explicit expectedEtag updates cleanly via If-Match (zero 428)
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
		await client.writeBytes(".ax/schedule.json", sched2, {
			expectedEtag: afterCreate.etag,
		});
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

		// 4. Explicit expectedEtag from writeIfAbsent updates cleanly via If-Match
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

	it("prevents lost updates on a SINGLE shared LocalBridgeWebFs even when an unrelated read observes version B between Op1 read(A) and write(A')", async () => {
		const ws = makeTmpDir("naia-shell-bridge-fs-interleaved-");
		const { baseUrl, token } = await startBridge(ws);

		const sharedClient = createLocalBridgeWebFs({
			baseUrl: () => baseUrl,
			getToken: () => token,
			fetchImpl: fetch,
		});
		const externalClient = createLocalBridgeWebFs({
			baseUrl: () => baseUrl,
			getToken: () => token,
			fetchImpl: fetch,
		});

		const schedA = `${JSON.stringify(
			{
				version: 1,
				agentId: "naia",
				updatedAt: "2026-12-21T01:00:00.000Z",
				items: [
					{
						id: "s-a",
						title: "Version A",
						kind: "schedule",
						status: "todo",
						start: "2026-12-22T09:00",
						updatedAt: "2026-12-21T01:00:00.000Z",
					},
				],
			},
			null,
			2,
		)}\n`;
		const schedB = `${JSON.stringify(
			{
				version: 1,
				agentId: "naia",
				updatedAt: "2026-12-21T01:05:00.000Z",
				items: [
					{
						id: "s-a",
						title: "Version A",
						kind: "schedule",
						status: "todo",
						start: "2026-12-22T09:00",
						updatedAt: "2026-12-21T01:00:00.000Z",
					},
					{
						id: "s-b",
						title: "External Version B",
						kind: "schedule",
						status: "todo",
						start: "2026-12-22T11:00",
						updatedAt: "2026-12-21T01:05:00.000Z",
					},
				],
			},
			null,
			2,
		)}\n`;
		const schedA2 = `${JSON.stringify(
			{
				version: 1,
				agentId: "naia",
				updatedAt: "2026-12-21T01:06:00.000Z",
				items: [
					{
						id: "s-a",
						title: "Version A",
						kind: "schedule",
						status: "todo",
						start: "2026-12-22T09:00",
						updatedAt: "2026-12-21T01:00:00.000Z",
					},
					{
						id: "s-a2",
						title: "Stale A-based Write",
						kind: "schedule",
						status: "todo",
						start: "2026-12-22T12:00",
						updatedAt: "2026-12-21T01:06:00.000Z",
					},
				],
			},
			null,
			2,
		)}\n`;

		// Seed version A
		const seed = await sharedClient.writeIfAbsent(".ax/schedule.json", schedA);
		expect(seed.created).toBe(true);

		// Part 1 — Direct LocalBridgeWebFs interleaved-read regression:
		// 1. Op1 reads version A and captures its own etagA
		const op1Read = await sharedClient.readTextWithEtag(".ax/schedule.json");
		expect(op1Read.text).toBe(schedA);
		expect(typeof op1Read.etag).toBe("string");

		// 2. External writer updates .ax/schedule.json to version B
		const extRead = await externalClient.readTextWithEtag(".ax/schedule.json");
		await externalClient.writeBytes(".ax/schedule.json", schedB, {
			expectedEtag: extRead.etag,
		});

		// 3. Unrelated reads on the SAME sharedClient instance observe version B
		const listedDuringOp1 = await listScheduleItems({}, sharedClient);
		expect(listedDuringOp1.map((i) => i.id)).toEqual(["s-a", "s-b"]);
		expect(await sharedClient.readText(".ax/schedule.json")).toBe(schedB);

		// 4. Op1 writes A' using its captured etagA -> MUST reject with 409, preserving B!
		await expect(
			sharedClient.writeBytes(".ax/schedule.json", schedA2, {
				expectedEtag: op1Read.etag,
			}),
		).rejects.toSatisfy(
			(err: unknown) => err instanceof BridgeConflictError && err.status === 409,
		);
		expect(fs.readFileSync(path.join(ws, ".ax", "schedule.json"), "utf8")).toBe(schedB);

		// Part 2 — End-to-end upsertScheduleItem paused between readTextWithEtag and writeBytes
		// with an external write + interleaved listScheduleItems on the SAME sharedClient:
		let releaseScheduleWrite!: () => void;
		const scheduleWriteGate = new Promise<void>((resolve) => {
			releaseScheduleWrite = resolve;
		});
		let notifyScheduleReadDone!: () => void;
		const scheduleReadDone = new Promise<void>((resolve) => {
			notifyScheduleReadDone = resolve;
		});
		let pausedOnce = false;

		const pausedScheduleClient: typeof sharedClient = {
			...sharedClient,
			async readTextWithEtag(p: string) {
				const res = await sharedClient.readTextWithEtag(p);
				if (!pausedOnce && p.endsWith(".ax/schedule.json")) {
					pausedOnce = true;
					notifyScheduleReadDone();
					await scheduleWriteGate;
				}
				return res;
			},
		};

		const pendingUpsert = upsertScheduleItem(
			{ title: "Stale Schedule Upsert", start: "2026-12-22T15:00" },
			pausedScheduleClient,
		);

		// Wait until upsertScheduleItem has read version B and captured its ETag
		await scheduleReadDone;

		// External process writes version C directly to Bridge while upsertScheduleItem is paused
		const extSchedRead = await externalClient.readTextWithEtag(".ax/schedule.json");
		const parsedSched = JSON.parse(extSchedRead.text ?? "{}") as {
			version: number;
			agentId: string;
			updatedAt: string;
			items: Array<Record<string, unknown>>;
		};
		parsedSched.items.push({
			id: "s-c",
			title: "External Version C",
			kind: "schedule",
			status: "todo",
			start: "2026-12-22T14:00",
			updatedAt: "2026-12-21T01:10:00.000Z",
		});
		await externalClient.writeBytes(
			".ax/schedule.json",
			`${JSON.stringify(parsedSched, null, 2)}\n`,
			{ expectedEtag: extSchedRead.etag },
		);

		// Unrelated UI refresh on the SAME sharedClient reads version C
		const refreshedSchedule = await listScheduleItems({}, sharedClient);
		expect(refreshedSchedule.map((i) => i.id)).toContain("s-c");

		// Release upsertScheduleItem -> MUST reject with 409 and preserve version C intact
		releaseScheduleWrite();
		await expect(pendingUpsert).rejects.toSatisfy(
			(err: unknown) => err instanceof BridgeConflictError && err.status === 409,
		);
		const diskScheduleAfter = await readScheduleStore(externalClient);
		expect(diskScheduleAfter.items.map((i) => i.id)).toEqual(["s-a", "s-b", "s-c"]);

		// Part 3 — End-to-end upsertWorkLedgerCard paused between readTextWithEtag and writeBytes
		// with an external write + interleaved listWorkLedgerCards on the SAME sharedClient:
		const initialCard = await upsertWorkLedgerCard(
			{ id: "w-a", title: "Ledger Version A", role: "naia", status: "open" },
			externalClient,
		);
		expect(initialCard.id).toBe("w-a");

		let releaseLedgerWrite!: () => void;
		const ledgerWriteGate = new Promise<void>((resolve) => {
			releaseLedgerWrite = resolve;
		});
		let notifyLedgerReadDone!: () => void;
		const ledgerReadDone = new Promise<void>((resolve) => {
			notifyLedgerReadDone = resolve;
		});
		let pausedLedgerOnce = false;

		const pausedLedgerClient: typeof sharedClient = {
			...sharedClient,
			async readTextWithEtag(p: string) {
				const res = await sharedClient.readTextWithEtag(p);
				if (!pausedLedgerOnce && p.endsWith(".ax/work-ledger.json")) {
					pausedLedgerOnce = true;
					notifyLedgerReadDone();
					await ledgerWriteGate;
				}
				return res;
			},
		};

		const pendingLedgerUpsert = upsertWorkLedgerCard(
			{ id: "w-stale", title: "Stale Ledger Upsert", role: "naia", status: "open" },
			pausedLedgerClient,
		);
		await ledgerReadDone;

		// External process writes version B directly to Bridge while upsertWorkLedgerCard is paused
		const extLedgerRead = await externalClient.readTextWithEtag(".ax/work-ledger.json");
		const parsedLedger = JSON.parse(extLedgerRead.text ?? "{}") as {
			version: number;
			updatedAt: string;
			items: Array<Record<string, unknown>>;
		};
		parsedLedger.items.push({
			id: "w-b",
			title: "External Ledger Version B",
			role: "naia",
			status: "open",
			createdAt: "2026-12-21T01:12:00.000Z",
		});
		await externalClient.writeBytes(
			".ax/work-ledger.json",
			`${JSON.stringify(parsedLedger, null, 2)}\n`,
			{ expectedEtag: extLedgerRead.etag },
		);

		// Unrelated read on the SAME sharedClient observes version B
		const refreshedCards = await listWorkLedgerCards(sharedClient);
		expect(refreshedCards.map((c) => c.id)).toContain("w-b");

		// Release upsertWorkLedgerCard -> MUST reject with 409 and preserve w-b intact
		releaseLedgerWrite();
		await expect(pendingLedgerUpsert).rejects.toSatisfy(
			(err: unknown) => err instanceof BridgeConflictError && err.status === 409,
		);
		const finalCards = await listWorkLedgerCards(externalClient);
		expect(finalCards.map((c) => c.id).sort()).toEqual(["w-a", "w-b"]);
	});

	it("preserves user schedule and work/index.md on a TRUE concurrent cold-start seed race with ensureAxSeedData", async () => {
		const ws = makeTmpDir("naia-shell-bridge-fs-coldstart-");
		const { baseUrl, token } = await startBridge(ws);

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

		// Both files are ABSENT when ensureAxSeedData starts!
		expect(fs.existsSync(path.join(ws, ".ax", "schedule.json"))).toBe(false);
		expect(fs.existsSync(path.join(ws, "work", "index.md"))).toBe(false);

		let notifySeedPutIntercepted!: () => void;
		const seedPutIntercepted = new Promise<void>((resolve) => {
			notifySeedPutIntercepted = resolve;
		});
		let releaseSeedPut!: () => void;
		const seedPutGate = new Promise<void>((resolve) => {
			releaseSeedPut = resolve;
		});
		let interceptedSchedulePut = false;
		let interceptedScheduleStatus: number | null = null;

		// Wrap fetchImpl to pause ensureAxSeedData's PUT /v1/fs/write (If-None-Match: *)
		// for .ax/schedule.json AFTER ensureAxSeedData passes its exists() check and
		// BEFORE the PUT reaches the Bridge server.
		const racingFetch: typeof fetch = async (input, init) => {
			const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
			const method = (init?.method ?? "GET").toUpperCase();
			if (
				!interceptedSchedulePut &&
				method === "PUT" &&
				url.includes("/v1/fs/write") &&
				typeof init?.body === "string" &&
				init.body.includes(".ax/schedule.json")
			) {
				interceptedSchedulePut = true;
				const headers = new Headers(init.headers);
				expect(headers.get("If-None-Match")).toBe("*");
				notifySeedPutIntercepted();
				await seedPutGate;
				const res = await fetch(input, init);
				interceptedScheduleStatus = res.status;
				return res;
			}
			return fetch(input, init);
		};

		const bridgeFs = createLocalBridgeWebFs({
			baseUrl: () => baseUrl,
			getToken: () => token,
			fetchImpl: racingFetch,
		});

		// Start ensureAxSeedData while workspace is completely empty (true cold-start)
		const seedPromise = ensureAxSeedData(bridgeFs);

		// Wait until ensureAxSeedData passed its exists() check and is about to PUT .ax/schedule.json
		await seedPutIntercepted;

		// Concurrently write the user's real .ax/schedule.json and work/index.md from a second client
		const schedCreated = await concurrentWriter.writeIfAbsent(".ax/schedule.json", realUserSchedule);
		const indexCreated = await concurrentWriter.writeIfAbsent("work/index.md", realUserIndex);
		expect(schedCreated.created).toBe(true);
		expect(indexCreated.created).toBe(true);

		// Release ensureAxSeedData's paused PUT -> Bridge returns 412, seed completes cleanly without throwing
		releaseSeedPut();
		await expect(seedPromise).resolves.toBeUndefined();
		expect(interceptedScheduleStatus).toBe(412);

		// User's real files are 100% preserved
		const store = await readScheduleStore(bridgeFs);
		expect(store.items.map((i) => i.id)).toEqual(["user-sched-1"]);
		expect(store.items[0]?.title).toBe("Production Launch Review");
		expect(fs.readFileSync(path.join(ws, "work", "index.md"), "utf8")).toBe(realUserIndex);
		// .ax/work-ledger.json remained absent, so ensureAxSeedData seeded it cleanly
		expect(fs.existsSync(path.join(ws, ".ax", "work-ledger.json"))).toBe(true);

		// Unpinned writeBytes without explicit expectedEtag still fails closed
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
		const absentA = await clientA.readTextWithEtag(".ax/work-ledger.json");
		const absentB = await clientB.readTextWithEtag(".ax/work-ledger.json");
		expect(absentA).toEqual({ text: null, etag: "absent" });
		expect(absentB).toEqual({ text: null, etag: "absent" });

		// Client A creates it first (201) using explicit absent precondition
		const docA1 = '{"version":1,"items":[{"id":"a1","title":"A1"}]}\n';
		await clientA.writeBytes(".ax/work-ledger.json", docA1, {
			expectedEtag: absentA.etag,
		});

		// Client B still holds absent precondition -> sends If-None-Match: * -> gets 412 BridgePreconditionFailedError
		await expect(
			clientB.writeBytes(
				".ax/work-ledger.json",
				'{"version":1,"items":[{"id":"b1","title":"B1"}]}\n',
				{ expectedEtag: absentB.etag },
			),
		).rejects.toSatisfy(
			(err: unknown) => err instanceof BridgePreconditionFailedError && err.status === 412,
		);
		expect(fs.readFileSync(path.join(ws, ".ax", "work-ledger.json"), "utf8")).toBe(docA1);

		// Client B and Client A both read A1; Client A updates ahead of Client B -> Client B gets 409 BridgeConflictError
		const readB1 = await clientB.readTextWithEtag(".ax/work-ledger.json");
		const readA1 = await clientA.readTextWithEtag(".ax/work-ledger.json");
		expect(readB1.text).toBe(docA1);
		expect(readA1.text).toBe(docA1);
		const docA2 = '{"version":1,"items":[{"id":"a1","title":"A1"},{"id":"a2","title":"A2"}]}\n';
		await clientA.writeBytes(".ax/work-ledger.json", docA2, {
			expectedEtag: readA1.etag,
		});

		await expect(
			clientB.writeBytes(
				".ax/work-ledger.json",
				'{"version":1,"items":[{"id":"b2","title":"B2"}]}\n',
				{ expectedEtag: readB1.etag },
			),
		).rejects.toSatisfy(
			(err: unknown) => err instanceof BridgeConflictError && err.status === 409,
		);
		expect(fs.readFileSync(path.join(ws, ".ax", "work-ledger.json"), "utf8")).toBe(docA2);

		// After re-reading via readBytesWithEtag, Client B updates cleanly with fresh ETag
		const latest = await clientB.readBytesWithEtag(".ax/work-ledger.json");
		expect(new TextDecoder().decode(latest.bytes ?? new Uint8Array())).toBe(docA2);
		const docB3 =
			'{"version":1,"items":[{"id":"a1","title":"A1"},{"id":"a2","title":"A2"},{"id":"b3","title":"B3"}]}\n';
		await clientB.writeBytes(".ax/work-ledger.json", docB3, {
			expectedEtag: latest.etag,
		});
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

	it("restores encrypted OPFS backups containing .ax/schedule.json and .ax/work-ledger.json against real bridge server (clearBeforeRestore true & false)", async () => {
		const ws = makeTmpDir("naia-shell-bridge-fs-backup-restore-");
		const { baseUrl, token } = await startBridge(ws);

		const client = createLocalBridgeWebFs({
			baseUrl: () => baseUrl,
			getToken: () => token,
			fetchImpl: fetch,
		});

		const schedBackup1 = `${JSON.stringify(
			{
				version: 1,
				agentId: "naia",
				updatedAt: "2026-12-21T02:00:00.000Z",
				items: [
					{
						id: "s-bkp-1",
						title: "Restored Backup Schedule",
						kind: "schedule",
						status: "todo",
						start: "2026-12-23T09:00",
						updatedAt: "2026-12-21T02:00:00.000Z",
					},
				],
			},
			null,
			2,
		)}\n`;
		const ledgerBackup1 = `${JSON.stringify(
			{
				version: 1,
				updatedAt: "2026-12-21T02:00:00.000Z",
				items: [
					{
						id: "w-bkp-1",
						title: "Restored Backup Work Card",
						role: "naia",
						status: "open",
						createdAt: "2026-12-21T02:00:00.000Z",
					},
				],
			},
			null,
			2,
		)}\n`;
		const noteBackup1 = "# Restored Note v1\nHello from encrypted backup.\n";

		const srcFs1 = createMemoryWebFs();
		await srcFs1.writeBytes("naia-adk/.ax/schedule.json", schedBackup1);
		await srcFs1.writeBytes("naia-adk/.ax/work-ledger.json", ledgerBackup1);
		await srcFs1.writeBytes("naia-adk/work/note.md", noteBackup1);

		const backup1 = await createEncryptedOpfsBackup("bridge-backup-pass", {
			fs: srcFs1,
			pbkdf2Iterations: 10_000,
		});
		expect(backup1.fileCount).toBe(3);

		// Seed existing files on the real bridge workspace before clearBeforeRestore: true
		await client.writeBytes("work/stale.md", "stale-file-to-remove");
		await client.writeIfAbsent(
			".ax/schedule.json",
			'{"version":1,"agentId":"naia","updatedAt":"2026-12-20T00:00:00.000Z","items":[]}\n',
		);
		await client.writeIfAbsent(
			".ax/work-ledger.json",
			'{"version":1,"updatedAt":"2026-12-20T00:00:00.000Z","items":[]}\n',
		);

		// 1. clearBeforeRestore: true -> clears rootDirs (.ax, work, ...) and writes canonical .ax/ files with If-None-Match: *
		const restored1 = await restoreEncryptedOpfsBackup(
			backup1.envelope,
			"bridge-backup-pass",
			{
				fs: client,
				expectedSha256: backup1.sha256,
				clearBeforeRestore: true,
			},
		);
		expect(restored1.fileCount).toBe(3);
		expect(fs.existsSync(path.join(ws, "work", "stale.md"))).toBe(false);
		expect(fs.readFileSync(path.join(ws, ".ax", "schedule.json"), "utf8")).toBe(
			schedBackup1,
		);
		expect(
			fs.readFileSync(path.join(ws, ".ax", "work-ledger.json"), "utf8"),
		).toBe(ledgerBackup1);
		expect(fs.readFileSync(path.join(ws, "work", "note.md"), "utf8")).toBe(
			noteBackup1,
		);

		// 2. clearBeforeRestore: false -> overwrites existing .ax/schedule.json & .ax/work-ledger.json via observed ETag while keeping unrelated files
		await client.writeBytes("work/keep.md", "keep-during-merge-restore");
		const schedBackup2 = `${JSON.stringify(
			{
				version: 1,
				agentId: "naia",
				updatedAt: "2026-12-21T03:00:00.000Z",
				items: [
					{
						id: "s-bkp-2",
						title: "Overwritten Schedule v2",
						kind: "schedule",
						status: "done",
						start: "2026-12-24T10:30",
						updatedAt: "2026-12-21T03:00:00.000Z",
					},
				],
			},
			null,
			2,
		)}\n`;
		const ledgerBackup2 = `${JSON.stringify(
			{
				version: 1,
				updatedAt: "2026-12-21T03:00:00.000Z",
				items: [
					{
						id: "w-bkp-2",
						title: "Overwritten Work Card v2",
						role: "naia",
						status: "done",
						createdAt: "2026-12-21T03:00:00.000Z",
					},
				],
			},
			null,
			2,
		)}\n`;
		const noteBackup2 = "# Restored Note v2\nUpdated without clearing.\n";

		const srcFs2 = createMemoryWebFs();
		await srcFs2.writeBytes("naia-adk/.ax/schedule.json", schedBackup2);
		await srcFs2.writeBytes("naia-adk/.ax/work-ledger.json", ledgerBackup2);
		await srcFs2.writeBytes("naia-adk/work/note.md", noteBackup2);

		const backup2 = await createEncryptedOpfsBackup("bridge-backup-pass", {
			fs: srcFs2,
			pbkdf2Iterations: 10_000,
		});

		const restored2 = await restoreEncryptedOpfsBackup(
			backup2.envelope,
			"bridge-backup-pass",
			{
				fs: client,
				expectedSha256: backup2.sha256,
				clearBeforeRestore: false,
			},
		);
		expect(restored2.fileCount).toBe(3);
		expect(fs.readFileSync(path.join(ws, ".ax", "schedule.json"), "utf8")).toBe(
			schedBackup2,
		);
		expect(
			fs.readFileSync(path.join(ws, ".ax", "work-ledger.json"), "utf8"),
		).toBe(ledgerBackup2);
		expect(fs.readFileSync(path.join(ws, "work", "note.md"), "utf8")).toBe(
			noteBackup2,
		);
		expect(fs.readFileSync(path.join(ws, "work", "keep.md"), "utf8")).toBe(
			"keep-during-merge-restore",
		);

		// 3. clearBeforeRestore: false on a workspace where .ax/schedule.json is absent -> creates cleanly via If-None-Match: *
		fs.rmSync(path.join(ws, ".ax", "schedule.json"), { force: true });
		const restored3 = await restoreEncryptedOpfsBackup(
			backup1.envelope,
			"bridge-backup-pass",
			{
				fs: client,
				expectedSha256: backup1.sha256,
				clearBeforeRestore: false,
			},
		);
		expect(restored3.fileCount).toBe(3);
		expect(fs.readFileSync(path.join(ws, ".ax", "schedule.json"), "utf8")).toBe(
			schedBackup1,
		);

		// 4. Unpinned direct writeBytes on .ax/schedule.json MUST still fail closed (never weakened)
		await expect(
			client.writeBytes(".ax/schedule.json", schedBackup2),
		).rejects.toSatisfy(
			(err: unknown) =>
				err instanceof BridgeConflictError &&
				err.status === 409 &&
				err.code === "ax_etag_not_loaded",
		);
	});

	it("enforces CAS preconditions for cloud sync download of .ax/schedule.json through real LocalBridgeWebFs", async () => {
		const ws = makeTmpDir("naia-shell-bridge-fs-sync-download-");
		const { baseUrl, token } = await startBridge(ws);

		const syncClient = createLocalBridgeWebFs({
			baseUrl: () => baseUrl,
			getToken: () => token,
			fetchImpl: fetch,
		});
		const externalClient = createLocalBridgeWebFs({
			baseUrl: () => baseUrl,
			getToken: () => token,
			fetchImpl: fetch,
		});

		const schedOpfsPath = webAdkOpfsPath(".ax/schedule.json");
		expect(isCanonicalAxPath(schedOpfsPath)).toBe(true);

		const v1Text = '{"version":1,"items":[{"id":"sync-1","title":"Remote v1"}]}\n';
		const v2Text = '{"version":1,"items":[{"id":"sync-1","title":"Remote v2"}]}\n';
		const v3ExternalText =
			'{"version":1,"items":[{"id":"sync-ext","title":"Concurrent Disk Write"}]}\n';
		const v4Text = '{"version":1,"items":[{"id":"sync-4","title":"Stale Remote v4"}]}\n';

		const v1Bytes = new TextEncoder().encode(v1Text);
		const v2Bytes = new TextEncoder().encode(v2Text);
		const v4Bytes = new TextEncoder().encode(v4Text);

		// 1. Absent create -> passes If-None-Match: * and creates cleanly
		await writeSyncedDownloadFile(syncClient, schedOpfsPath, v1Bytes, undefined);
		expect(fs.readFileSync(path.join(ws, ".ax", "schedule.json"), "utf8")).toBe(
			v1Text,
		);

		// Absent-create attempt when file already exists MUST reject with 412
		await expect(
			writeSyncedDownloadFile(syncClient, schedOpfsPath, v2Bytes, undefined),
		).rejects.toSatisfy(
			(err: unknown) =>
				err instanceof BridgePreconditionFailedError && err.status === 412,
		);
		expect(fs.readFileSync(path.join(ws, ".ax", "schedule.json"), "utf8")).toBe(
			v1Text,
		);

		// 2. Update with matching local sha256 -> passes expectedEtag and succeeds cleanly
		const v1Sha = await sha256Hex(v1Bytes);
		await writeSyncedDownloadFile(syncClient, schedOpfsPath, v2Bytes, v1Sha);
		expect(fs.readFileSync(path.join(ws, ".ax", "schedule.json"), "utf8")).toBe(
			v2Text,
		);

		// 3. Concurrent disk modification after scan -> passes stale v2Sha and rejects with 409 BridgeConflictError
		const v2Sha = await sha256Hex(v2Bytes);
		const extRead = await externalClient.readTextWithEtag(".ax/schedule.json");
		await externalClient.writeBytes(".ax/schedule.json", v3ExternalText, {
			expectedEtag: extRead.etag,
		});

		await expect(
			writeSyncedDownloadFile(syncClient, schedOpfsPath, v4Bytes, v2Sha),
		).rejects.toSatisfy(
			(err: unknown) =>
				err instanceof BridgeConflictError && err.status === 409,
		);
		// Concurrent disk write is preserved intact
		expect(fs.readFileSync(path.join(ws, ".ax", "schedule.json"), "utf8")).toBe(
			v3ExternalText,
		);
	});
});
