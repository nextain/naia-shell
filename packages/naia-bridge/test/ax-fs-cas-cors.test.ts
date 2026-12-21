import { spawn } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
	AxLockError,
	isCanonicalAxJsonPath,
	validateAxDocPath,
	withAxFileLock,
	writeAxFileAtomic,
} from "@nextain/naia-mcp";
import { afterEach, describe, expect, it } from "vitest";
import { type BridgeServerHandle, createBridgeServer } from "../src/server.js";

function sha256(content: string | Buffer): string {
	return crypto
		.createHash("sha256")
		.update(typeof content === "string" ? Buffer.from(content, "utf8") : content)
		.digest("hex");
}

describe("WP4-1: /v1/fs/read ETag, PUT/POST /v1/fs/write CAS, and withAxFileLock", () => {
	let handle: BridgeServerHandle | null = null;
	const tmpDirs: string[] = [];

	function makeTmpDir(prefix: string): string {
		const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
		tmpDirs.push(dir);
		return dir;
	}

	async function startPairedBridge(opts: {
		workspaceDir: string;
		workspaceSource?: "explicit" | "default";
		requireApproval?: boolean;
	}): Promise<{ baseUrl: string; token: string }> {
		const stateDir = makeTmpDir("naia-bridge-wp41-state-");
		const srv = await createBridgeServer({
			host: "127.0.0.1",
			port: 0,
			stateDir,
			workspaceDir: opts.workspaceDir,
			workspaceSource: opts.workspaceSource ?? "explicit",
			requireApproval: opts.requireApproval ?? false,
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
		for (const d of tmpDirs.splice(0)) {
			fs.rmSync(d, { recursive: true, force: true });
		}
	});

	it("GET /v1/fs/read returns ETag 'absent' & sha256: null when missing, and ETag '<sha256>' & sha256 when present", async () => {
		const ws = makeTmpDir("naia-bridge-wp41-ws-");
		const { baseUrl, token } = await startPairedBridge({ workspaceDir: ws });
		const auth = { Authorization: `Bearer ${token}` };

		const missingRes = await fetch(
			`${baseUrl}/v1/fs/read?path=${encodeURIComponent(".ax/schedule.json")}`,
			{ headers: auth },
		);
		expect(missingRes.status).toBe(200);
		expect(missingRes.headers.get("etag")).toBe('"absent"');
		expect(await missingRes.json()).toEqual({ ok: true, found: false, sha256: null });

		const bodyText = `${JSON.stringify({ version: 1, items: [] }, null, 2)}\n`;
		fs.mkdirSync(path.join(ws, ".ax"), { recursive: true });
		fs.writeFileSync(path.join(ws, ".ax", "schedule.json"), bodyText, "utf8");
		const expectedHash = sha256(bodyText);

		const presentRes = await fetch(
			`${baseUrl}/v1/fs/read?path=${encodeURIComponent(".ax/schedule.json")}`,
			{ headers: auth },
		);
		expect(presentRes.status).toBe(200);
		expect(presentRes.headers.get("etag")).toBe(`"${expectedHash}"`);
		const presentJson = (await presentRes.json()) as {
			ok: boolean;
			found: boolean;
			dataBase64: string;
			sha256: string;
		};
		expect(presentJson.ok).toBe(true);
		expect(presentJson.found).toBe(true);
		expect(presentJson.sha256).toBe(expectedHash);
		expect(Buffer.from(presentJson.dataBase64, "base64").toString("utf8")).toBe(bodyText);
	});

	it("PUT and POST /v1/fs/write with If-None-Match: * create files atomically (201 + ETag + created: true, zero 428)", async () => {
		const ws = makeTmpDir("naia-bridge-wp41-ws-");
		const { baseUrl, token } = await startPairedBridge({
			workspaceDir: ws,
			workspaceSource: "default",
			requireApproval: true,
		});

		const seedFiles = [
			{ method: "PUT", rel: "work/index.md", text: "# Welcome\n" },
			{ method: "PUT", rel: ".ax/schedule.json", text: '{"version":1,"items":[]}\n' },
			{ method: "POST", rel: ".ax/work-ledger.json", text: '{"version":1,"items":[]}\n' },
			{ method: "PUT", rel: "naia-adk/.ax/schedule.json", text: '{"version":1,"items":[]}\n' },
		] as const;

		for (const item of seedFiles) {
			const res = await fetch(`${baseUrl}/v1/fs/write`, {
				method: item.method,
				headers: {
					Authorization: `Bearer ${token}`,
					"Content-Type": "application/json",
					"If-None-Match": "*",
				},
				body: JSON.stringify({ path: item.rel, text: item.text }),
			});
			expect(`${item.method} ${item.rel} -> ${res.status}`).toBe(
				`${item.method} ${item.rel} -> 201`,
			);
			const expectedHash = sha256(item.text);
			expect(res.headers.get("etag")).toBe(`"${expectedHash}"`);
			expect(await res.json()).toEqual({ ok: true, created: true, sha256: expectedHash });
		}
	});

	it("returns 412 Precondition Failed with currentSha256 and never overwrites user data on If-None-Match: *", async () => {
		const ws = makeTmpDir("naia-bridge-wp41-ws-");
		const { baseUrl, token } = await startPairedBridge({ workspaceDir: ws });

		const userContent = "# User Sprint Plan\n- Ship WP4-1\n";
		fs.mkdirSync(path.join(ws, "work"), { recursive: true });
		fs.writeFileSync(path.join(ws, "work", "index.md"), userContent, "utf8");
		const userHash = sha256(userContent);

		// Concurrent conditional-create attempts must all get 412 and never clobber user data.
		const attempts = await Promise.all(
			[1, 2, 3].map((n) =>
				fetch(`${baseUrl}/v1/fs/write`, {
					method: "PUT",
					headers: {
						Authorization: `Bearer ${token}`,
						"Content-Type": "application/json",
						"If-None-Match": "*",
					},
					body: JSON.stringify({
						path: "work/index.md",
						text: `# Default Welcome ${n}\n`,
					}),
				}),
			),
		);

		for (const res of attempts) {
			expect(res.status).toBe(412);
			expect(res.headers.get("etag")).toBe(`"${userHash}"`);
			expect(await res.json()).toEqual({
				error: "precondition_failed",
				currentSha256: userHash,
			});
		}
		expect(fs.readFileSync(path.join(ws, "work", "index.md"), "utf8")).toBe(userContent);
	});

	it("rejects unguarded POST and PUT /v1/fs/write to canonical .ax JSON files with 428 ax_cas_required", async () => {
		const ws = makeTmpDir("naia-bridge-wp41-ws-");
		const { baseUrl, token } = await startPairedBridge({ workspaceDir: ws });

		for (const method of ["POST", "PUT"] as const) {
			for (const rel of [
				".ax/work-ledger.json",
				".ax/schedule.json",
				"naia-adk/.ax/work-ledger.json",
				"naia-adk/.ax/schedule.json",
			]) {
				const res = await fetch(`${baseUrl}/v1/fs/write`, {
					method,
					headers: {
						Authorization: `Bearer ${token}`,
						"Content-Type": "application/json",
					},
					body: JSON.stringify({ path: rel, text: '{"version":1,"items":[]}\n' }),
				});
				expect(res.status).toBe(428);
				expect(await res.json()).toMatchObject({ error: "ax_cas_required" });
			}
		}
	});

	it("rejects conflicting If-None-Match: * + If-Match with 400 conflicting_preconditions", async () => {
		const ws = makeTmpDir("naia-bridge-wp41-ws-");
		const { baseUrl, token } = await startPairedBridge({ workspaceDir: ws });

		const res = await fetch(`${baseUrl}/v1/fs/write`, {
			method: "PUT",
			headers: {
				Authorization: `Bearer ${token}`,
				"Content-Type": "application/json",
				"If-None-Match": "*",
				"If-Match": '"deadbeef"',
			},
			body: JSON.stringify({ path: ".ax/schedule.json", text: "{}" }),
		});
		expect(res.status).toBe(400);
		expect(await res.json()).toMatchObject({ error: "conflicting_preconditions" });
	});

	it("enforces If-Match CAS (200 on match, 409 on stale) and monotonically preserves legacyImport.importedIds", async () => {
		const ws = makeTmpDir("naia-bridge-wp41-ws-");
		const { baseUrl, token } = await startPairedBridge({ workspaceDir: ws });

		const initialDoc = {
			version: 1,
			items: [{ id: "sched-1", title: "Standup" }],
			legacyImport: {
				version: 1,
				importedAt: "2026-12-20T00:00:00Z",
				importedIds: ["legacy-a", "legacy-b"],
			},
		};
		const initialText = `${JSON.stringify(initialDoc, null, 2)}\n`;

		const createRes = await fetch(`${baseUrl}/v1/fs/write`, {
			method: "PUT",
			headers: {
				Authorization: `Bearer ${token}`,
				"Content-Type": "application/json",
				"If-None-Match": "*",
			},
			body: JSON.stringify({ path: ".ax/schedule.json", text: initialText }),
		});
		expect(createRes.status).toBe(201);
		const createJson = (await createRes.json()) as { sha256: string };
		const etag1 = createRes.headers.get("etag")!;
		expect(etag1).toBe(`"${createJson.sha256}"`);

		// Stale If-Match -> 409 ax_write_conflict, disk untouched.
		const staleRes = await fetch(`${baseUrl}/v1/fs/write`, {
			method: "PUT",
			headers: {
				Authorization: `Bearer ${token}`,
				"Content-Type": "application/json",
				"If-Match": '"0000000000000000"',
			},
			body: JSON.stringify({
				path: ".ax/schedule.json",
				text: JSON.stringify({ version: 1, items: [] }),
			}),
		});
		expect(staleRes.status).toBe(409);
		expect(staleRes.headers.get("etag")).toBe(etag1);
		expect(await staleRes.json()).toEqual({
			error: "ax_write_conflict",
			currentSha256: createJson.sha256,
		});
		expect(fs.readFileSync(path.join(ws, ".ax", "schedule.json"), "utf8")).toBe(initialText);

		// Matching If-Match that omits legacyImport -> 200 and preserves legacyImport.importedIds!
		const updatePayload = {
			version: 1,
			items: [
				{ id: "sched-1", title: "Standup" },
				{ id: "sched-2", title: "Review" },
			],
		};
		const updateRes = await fetch(`${baseUrl}/v1/fs/write`, {
			method: "PUT",
			headers: {
				Authorization: `Bearer ${token}`,
				"Content-Type": "application/json",
				"If-Match": etag1,
			},
			body: JSON.stringify({
				path: ".ax/schedule.json",
				text: JSON.stringify(updatePayload, null, 2),
			}),
		});
		expect(updateRes.status).toBe(200);
		const updateJson = (await updateRes.json()) as { ok: boolean; sha256: string };
		expect(updateJson.ok).toBe(true);
		const diskText = fs.readFileSync(path.join(ws, ".ax", "schedule.json"), "utf8");
		expect(updateJson.sha256).toBe(sha256(diskText));
		expect(updateRes.headers.get("etag")).toBe(`"${updateJson.sha256}"`);

		const diskDoc = JSON.parse(diskText) as {
			items: Array<{ id: string }>;
			legacyImport?: { importedAt?: string; importedIds?: string[] };
		};
		expect(diskDoc.items.map((i) => i.id)).toEqual(["sched-1", "sched-2"]);
		expect(diskDoc.legacyImport?.importedAt).toBe("2026-12-20T00:00:00Z");
		expect(diskDoc.legacyImport?.importedIds).toEqual(["legacy-a", "legacy-b"]);

		// Second update shrinking legacyImport.importedIds to ["legacy-b", "legacy-c"] -> monotonic union!
		const unionRes = await fetch(`${baseUrl}/v1/fs/write`, {
			method: "PUT",
			headers: {
				Authorization: `Bearer ${token}`,
				"Content-Type": "application/json",
				"If-Match": updateRes.headers.get("etag")!,
			},
			body: JSON.stringify({
				path: ".ax/schedule.json",
				text: JSON.stringify({
					version: 1,
					items: diskDoc.items,
					legacyImport: { importedIds: ["legacy-b", "legacy-c"] },
				}),
			}),
		});
		expect(unionRes.status).toBe(200);
		const diskDoc2 = JSON.parse(
			fs.readFileSync(path.join(ws, ".ax", "schedule.json"), "utf8"),
		) as { legacyImport?: { importedIds?: string[] } };
		expect(diskDoc2.legacyImport?.importedIds).toEqual(["legacy-a", "legacy-b", "legacy-c"]);
	});

	it("fails closed with 403 symlink_escape_forbidden on symlink targets for If-None-Match: * and .ax/", async () => {
		const ws = makeTmpDir("naia-bridge-wp41-ws-");
		const outside = makeTmpDir("naia-bridge-wp41-out-");
		const outsideTarget = path.join(outside, "victim.txt");
		fs.writeFileSync(outsideTarget, "ORIGINAL_OUTSIDE", "utf8");

		// 1. Inside-workspace symlink for work/index.md
		fs.mkdirSync(path.join(ws, "work"), { recursive: true });
		fs.writeFileSync(path.join(ws, "work", "real.md"), "REAL", "utf8");
		fs.symlinkSync(path.join(ws, "work", "real.md"), path.join(ws, "work", "index.md"));

		// 2. Symlink .ax directory pointing to an inside dir (must still be rejected by withAxFileLock)
		const fakeAxDir = path.join(ws, "fake-ax");
		fs.mkdirSync(fakeAxDir, { recursive: true });
		fs.symlinkSync(fakeAxDir, path.join(ws, ".ax"));

		const { baseUrl, token } = await startPairedBridge({ workspaceDir: ws });

		const symFileRes = await fetch(`${baseUrl}/v1/fs/write`, {
			method: "PUT",
			headers: {
				Authorization: `Bearer ${token}`,
				"Content-Type": "application/json",
				"If-None-Match": "*",
			},
			body: JSON.stringify({ path: "work/index.md", text: "OVERWRITE" }),
		});
		expect(symFileRes.status).toBe(403);
		expect(await symFileRes.json()).toMatchObject({ error: "symlink_escape_forbidden" });

		const symAxRes = await fetch(`${baseUrl}/v1/fs/write`, {
			method: "PUT",
			headers: {
				Authorization: `Bearer ${token}`,
				"Content-Type": "application/json",
				"If-None-Match": "*",
			},
			body: JSON.stringify({ path: ".ax/schedule.json", text: "{}" }),
		});
		expect(symAxRes.status).toBe(403);
		expect(await symAxRes.json()).toMatchObject({ error: "symlink_escape_forbidden" });
	});

	it("withAxFileLock serializes concurrent writers, reclaims stale locks, and fails closed on symlink .ax dir", async () => {
		const ws = makeTmpDir("naia-bridge-wp41-lock-");

		// 1. Concurrent serialization (no lost updates across 10 overlapping async increments)
		await Promise.all(
			Array.from({ length: 10 }, (_, idx) =>
				withAxFileLock(ws, "work-ledger.json", async ({ axDir, targetPath }) => {
					const current = fs.existsSync(targetPath)
						? (JSON.parse(fs.readFileSync(targetPath, "utf8")) as { count: number; order: number[] })
						: { count: 0, order: [] };
					await new Promise((r) => setTimeout(r, 5));
					current.count += 1;
					current.order.push(idx);
					writeAxFileAtomic(axDir, targetPath, `${JSON.stringify(current)}\n`);
				}),
			),
		);
		const finalData = JSON.parse(
			fs.readFileSync(path.join(ws, ".ax", "work-ledger.json"), "utf8"),
		) as { count: number; order: number[] };
		expect(finalData.count).toBe(10);
		expect(finalData.order).toHaveLength(10);
		// Lock file must be cleaned up after completion.
		expect(fs.existsSync(path.join(ws, ".ax", "work-ledger.json.lock"))).toBe(false);

		// 2. Stale lock reclaim (mtime > 30s old)
		const staleLockPath = path.join(ws, ".ax", "schedule.json.lock");
		fs.writeFileSync(staleLockPath, "999999\n0\n", { mode: 0o600 });
		const staleTime = new Date(Date.now() - 60_000);
		fs.utimesSync(staleLockPath, staleTime, staleTime);

		let reclaimed = false;
		await withAxFileLock(ws, "schedule.json", ({ axDir, targetPath }) => {
			reclaimed = true;
			writeAxFileAtomic(axDir, targetPath, '{"ok":true}\n');
		});
		expect(reclaimed).toBe(true);
		expect(fs.existsSync(staleLockPath)).toBe(false);
		expect(JSON.parse(fs.readFileSync(path.join(ws, ".ax", "schedule.json"), "utf8"))).toEqual({
			ok: true,
		});

		// 3. Symlink .ax dir fails closed
		const wsSym = makeTmpDir("naia-bridge-wp41-lock-sym-");
		const realTargetDir = makeTmpDir("naia-bridge-wp41-lock-target-");
		fs.symlinkSync(realTargetDir, path.join(wsSym, ".ax"));
		await expect(
			withAxFileLock(wsSym, "schedule.json", () => "nope"),
		).rejects.toSatisfy(
			(err: unknown) => err instanceof AxLockError && err.code === "symlink_escape_forbidden",
		);

		// 4. Canonical path matcher & docPath allowlist helpers
		expect(isCanonicalAxJsonPath(".ax/work-ledger.json")).toEqual({
			isCanonical: true,
			fileName: "work-ledger.json",
		});
		expect(isCanonicalAxJsonPath("naia-adk/.ax/schedule.json")).toEqual({
			isCanonical: true,
			fileName: "schedule.json",
		});
		expect(isCanonicalAxJsonPath(".ax/other.json")).toEqual({
			isCanonical: false,
			fileName: null,
		});
		expect(validateAxDocPath("work/index.md")).toBe(true);
		expect(validateAxDocPath("projects/demo/spec.md")).toBe(true);
		expect(validateAxDocPath("ax/notes.md")).toBe(true);
		expect(validateAxDocPath("docs/readme.md")).toBe(true);
		expect(validateAxDocPath("../work/index.md")).toBe(false);
		expect(validateAxDocPath("/work/index.md")).toBe(false);
		expect(validateAxDocPath("work/sub/../index.md")).toBe(false);
		expect(validateAxDocPath("work\\index.md")).toBe(false);
		expect(validateAxDocPath("work/a\nb.md")).toBe(false);
		expect(validateAxDocPath("etc/passwd")).toBe(false);
	});

	it("blocks symlink alias bypass of canonical .ax/ CAS (alias -> .ax fails closed and leaves .ax/schedule.json untouched)", async () => {
		const ws = makeTmpDir("naia-bridge-wp41-alias-");
		const original = `${JSON.stringify({ version: 1, items: [{ id: "keep-me", title: "Original" }] }, null, 2)}\n`;
		fs.mkdirSync(path.join(ws, ".ax"), { recursive: true });
		fs.writeFileSync(path.join(ws, ".ax", "schedule.json"), original, "utf8");
		fs.symlinkSync(".ax", path.join(ws, "alias"));

		const { baseUrl, token } = await startPairedBridge({ workspaceDir: ws });

		// 1. Unguarded JSON POST to alias/schedule.json -> must fail closed (403), never 200.
		const jsonPostRes = await fetch(`${baseUrl}/v1/fs/write`, {
			method: "POST",
			headers: {
				Authorization: `Bearer ${token}`,
				"Content-Type": "application/json",
			},
			body: JSON.stringify({ path: "alias/schedule.json", text: '{"version":1,"items":[]}\n' }),
		});
		expect(jsonPostRes.status).toBe(403);
		expect(await jsonPostRes.json()).toMatchObject({ error: "symlink_escape_forbidden" });

		// 2. Guarded JSON PUT with If-Match to alias/schedule.json -> still rejected (403).
		const jsonPutRes = await fetch(`${baseUrl}/v1/fs/write`, {
			method: "PUT",
			headers: {
				Authorization: `Bearer ${token}`,
				"Content-Type": "application/json",
				"If-Match": `"${sha256(original)}"`,
			},
			body: JSON.stringify({ path: "alias/schedule.json", text: '{"version":1,"items":[]}\n' }),
		});
		expect(jsonPutRes.status).toBe(403);
		expect(await jsonPutRes.json()).toMatchObject({ error: "symlink_escape_forbidden" });

		// 3. Unguarded raw octet-stream PUT to alias/schedule.json -> must fail closed (403).
		const rawPayload = Buffer.from('{"version":1,"items":[]}\n', "utf8");
		const rawPutRes = await fetch(
			`${baseUrl}/v1/fs/write?path=${encodeURIComponent("alias/schedule.json")}`,
			{
				method: "PUT",
				headers: {
					Authorization: `Bearer ${token}`,
					"Content-Type": "application/octet-stream",
					"Content-Length": String(rawPayload.byteLength),
				},
				body: rawPayload,
			},
		);
		expect(rawPutRes.status).toBe(403);
		expect(await rawPutRes.json()).toMatchObject({ error: "symlink_escape_forbidden" });

		// Canonical .ax/schedule.json must remain byte-for-byte untouched.
		expect(fs.readFileSync(path.join(ws, ".ax", "schedule.json"), "utf8")).toBe(original);
	});

	it("enforces If-None-Match, If-Match, 428, and 400 on raw application/octet-stream writes without overwriting", async () => {
		const ws = makeTmpDir("naia-bridge-wp41-raw-cas-");
		const existingIndex = "# Existing User Work Index\nDo NOT overwrite.\n";
		fs.mkdirSync(path.join(ws, "work"), { recursive: true });
		fs.writeFileSync(path.join(ws, "work", "index.md"), existingIndex, "utf8");
		const existingHash = sha256(existingIndex);

		const { baseUrl, token } = await startPairedBridge({ workspaceDir: ws });

		// 1. Raw PUT with If-None-Match: * on existing work/index.md -> 412 Precondition Failed, verbatim bytes preserved.
		const clobberBuf = Buffer.from("# Clobbered\n", "utf8");
		const existingRawRes = await fetch(
			`${baseUrl}/v1/fs/write?path=${encodeURIComponent("work/index.md")}`,
			{
				method: "PUT",
				headers: {
					Authorization: `Bearer ${token}`,
					"Content-Type": "application/octet-stream",
					"Content-Length": String(clobberBuf.byteLength),
					"If-None-Match": "*",
				},
				body: clobberBuf,
			},
		);
		expect(existingRawRes.status).toBe(412);
		expect(existingRawRes.headers.get("etag")).toBe(`"${existingHash}"`);
		expect(await existingRawRes.json()).toEqual({
			error: "precondition_failed",
			currentSha256: existingHash,
		});
		expect(fs.readFileSync(path.join(ws, "work", "index.md"), "utf8")).toBe(existingIndex);

		// 2. Raw PUT with If-None-Match: * on absent file -> 201 Created + ETag.
		const newRawBuf = Buffer.from("brand-new-raw-content\n", "utf8");
		const createRawRes = await fetch(
			`${baseUrl}/v1/fs/write?path=${encodeURIComponent("work/new-raw.txt")}`,
			{
				method: "PUT",
				headers: {
					Authorization: `Bearer ${token}`,
					"Content-Type": "application/octet-stream",
					"Content-Length": String(newRawBuf.byteLength),
					"If-None-Match": "*",
				},
				body: newRawBuf,
			},
		);
		expect(createRawRes.status).toBe(201);
		expect(createRawRes.headers.get("etag")).toBe(`"${sha256(newRawBuf)}"`);
		expect(await createRawRes.json()).toEqual({
			ok: true,
			created: true,
			sha256: sha256(newRawBuf),
		});

		// 3. Raw PUT combining If-None-Match: * + If-Match -> 400 conflicting_preconditions.
		const conflictPrecondRes = await fetch(
			`${baseUrl}/v1/fs/write?path=${encodeURIComponent(".ax/schedule.json")}`,
			{
				method: "PUT",
				headers: {
					Authorization: `Bearer ${token}`,
					"Content-Type": "application/octet-stream",
					"Content-Length": "2",
					"If-None-Match": "*",
					"If-Match": '"deadbeef"',
				},
				body: Buffer.from("{}", "utf8"),
			},
		);
		expect(conflictPrecondRes.status).toBe(400);
		expect(await conflictPrecondRes.json()).toMatchObject({
			error: "conflicting_preconditions",
		});

		// 4. Raw PUT to canonical .ax/schedule.json without preconditions -> 428 ax_cas_required.
		const unguardedRawRes = await fetch(
			`${baseUrl}/v1/fs/write?path=${encodeURIComponent(".ax/schedule.json")}`,
			{
				method: "PUT",
				headers: {
					Authorization: `Bearer ${token}`,
					"Content-Type": "application/octet-stream",
					"Content-Length": "2",
				},
				body: Buffer.from("{}", "utf8"),
			},
		);
		expect(unguardedRawRes.status).toBe(428);
		expect(await unguardedRawRes.json()).toMatchObject({ error: "ax_cas_required" });

		// 5. Raw PUT canonical .ax/schedule.json: create (201) -> stale If-Match (409) -> matching If-Match (200 + monotonic legacyImport).
		const schedInitial = Buffer.from(
			`${JSON.stringify(
				{
					version: 1,
					items: [{ id: "r1", title: "Raw1" }],
					legacyImport: { importedAt: "2026-12-20T00:00:00Z", importedIds: ["l1"] },
				},
				null,
				2,
			)}\n`,
			"utf8",
		);
		const rawCreateAx = await fetch(
			`${baseUrl}/v1/fs/write?path=${encodeURIComponent(".ax/schedule.json")}`,
			{
				method: "PUT",
				headers: {
					Authorization: `Bearer ${token}`,
					"Content-Type": "application/octet-stream",
					"Content-Length": String(schedInitial.byteLength),
					"If-None-Match": "*",
				},
				body: schedInitial,
			},
		);
		expect(rawCreateAx.status).toBe(201);
		const axEtag1 = rawCreateAx.headers.get("etag")!;

		const rawStaleAx = await fetch(
			`${baseUrl}/v1/fs/write?path=${encodeURIComponent(".ax/schedule.json")}`,
			{
				method: "PUT",
				headers: {
					Authorization: `Bearer ${token}`,
					"Content-Type": "application/octet-stream",
					"Content-Length": "2",
					"If-Match": '"0000000000000000"',
				},
				body: Buffer.from("{}", "utf8"),
			},
		);
		expect(rawStaleAx.status).toBe(409);
		expect(rawStaleAx.headers.get("etag")).toBe(axEtag1);

		const schedNext = Buffer.from(
			JSON.stringify({ version: 1, items: [{ id: "r1", title: "Raw1" }, { id: "r2", title: "Raw2" }] }),
			"utf8",
		);
		const rawUpdateAx = await fetch(
			`${baseUrl}/v1/fs/write?path=${encodeURIComponent(".ax/schedule.json")}`,
			{
				method: "PUT",
				headers: {
					Authorization: `Bearer ${token}`,
					"Content-Type": "application/octet-stream",
					"Content-Length": String(schedNext.byteLength),
					"If-Match": axEtag1,
				},
				body: schedNext,
			},
		);
		expect(rawUpdateAx.status).toBe(200);
		const diskSched = JSON.parse(
			fs.readFileSync(path.join(ws, ".ax", "schedule.json"), "utf8"),
		) as { items: Array<{ id: string }>; legacyImport?: { importedIds?: string[] } };
		expect(diskSched.items.map((i) => i.id)).toEqual(["r1", "r2"]);
		expect(diskSched.legacyImport?.importedIds).toEqual(["l1"]);
	});

	it("withAxFileLock heartbeat protects long-running live holders, reclaims dead-PID stale locks, and never unlinks a swapped successor lock", async () => {
		const ws = makeTmpDir("naia-bridge-wp41-lock-safe-");
		const lockPath = path.join(ws, ".ax", "schedule.json.lock");

		// (a) Live lock holder running longer than staleLockMs (120ms vs 300ms work) keeps mutual exclusion intact.
		let activeCount = 0;
		let maxConcurrent = 0;
		const timeline: string[] = [];
		let holderInoDuringWork: number | bigint = -1;
		let holderInoAfterWork: number | bigint = -1;

		const holderPromise = withAxFileLock(
			ws,
			"schedule.json",
			async () => {
				activeCount += 1;
				maxConcurrent = Math.max(maxConcurrent, activeCount);
				timeline.push("holder:start");
				holderInoDuringWork = fs.lstatSync(lockPath).ino;
				await new Promise((r) => setTimeout(r, 300));
				holderInoAfterWork = fs.lstatSync(lockPath).ino;
				timeline.push("holder:end");
				activeCount -= 1;
			},
			{ staleLockMs: 120, timeoutMs: 2_000 },
		);

		// Start a cross-process-equivalent waiter (bypassing the in-process FIFO queue so it directly polls lockPath).
		await new Promise((r) => setTimeout(r, 25));
		const waiterPromise = withAxFileLock(
			ws,
			"schedule.json",
			async () => {
				activeCount += 1;
				maxConcurrent = Math.max(maxConcurrent, activeCount);
				timeline.push("waiter:start");
				await new Promise((r) => setTimeout(r, 20));
				timeline.push("waiter:end");
				activeCount -= 1;
			},
			{ staleLockMs: 120, timeoutMs: 2_000, skipInProcessMutex: true },
		);

		await Promise.all([holderPromise, waiterPromise]);
		expect(maxConcurrent).toBe(1);
		expect(holderInoDuringWork).toBe(holderInoAfterWork);
		expect(timeline).toEqual(["holder:start", "holder:end", "waiter:start", "waiter:end"]);
		expect(fs.existsSync(lockPath)).toBe(false);

		// (b) Dead-PID JSON stale lock IS cleanly reclaimed.
		fs.writeFileSync(
			lockPath,
			JSON.stringify({ pid: 999_999_999, token: "dead-owner-token", acquiredAt: 0 }),
			{ mode: 0o600 },
		);
		const oldTime = new Date(Date.now() - 10_000);
		fs.utimesSync(lockPath, oldTime, oldTime);

		let reclaimedDead = false;
		await withAxFileLock(
			ws,
			"schedule.json",
			({ axDir, targetPath }) => {
				reclaimedDead = true;
				writeAxFileAtomic(axDir, targetPath, '{"reclaimed":true}\n');
			},
			{ staleLockMs: 100, timeoutMs: 1_000 },
		);
		expect(reclaimedDead).toBe(true);
		expect(fs.existsSync(lockPath)).toBe(false);

		// (c) External lock swap does NOT cause original holder's finally to delete the successor's lock.
		const successorPayload = JSON.stringify({
			pid: process.pid,
			token: "successor-unique-token",
			acquiredAt: Date.now(),
		});
		await withAxFileLock(
			ws,
			"schedule.json",
			() => {
				// Simulate external replacement of lockPath with a successor lock.
				fs.unlinkSync(lockPath);
				fs.writeFileSync(lockPath, successorPayload, { mode: 0o600 });
			},
			{ staleLockMs: 5_000 },
		);
		expect(fs.existsSync(lockPath)).toBe(true);
		expect(fs.readFileSync(lockPath, "utf8")).toBe(successorPayload);
		// Clean up test successor lock file.
		fs.unlinkSync(lockPath);
	});

	it("withAxFileLock serializes 6 concurrent waiters racing to reclaim a single dead-PID stale lock via .reclaim mutex without displacing any live lock", async () => {
		const ws = makeTmpDir("naia-bridge-wp41-reclaim-race-");
		const axDir = path.join(ws, ".ax");
		fs.mkdirSync(axDir, { recursive: true });
		const lockPath = path.join(axDir, "work-ledger.json.lock");
		const reclaimPath = `${lockPath}.reclaim`;

		// Plant a single stale lock owned by a dead PID.
		fs.writeFileSync(
			lockPath,
			JSON.stringify({ pid: 999_999_999, token: "dead-stale-owner", acquiredAt: 0 }),
			{ mode: 0o600 },
		);
		const staleTime = new Date(Date.now() - 60_000);
		fs.utimesSync(lockPath, staleTime, staleTime);

		let activeCount = 0;
		let maxConcurrent = 0;
		let displacedCount = 0;
		const completedIds: number[] = [];

		await Promise.all(
			Array.from({ length: 6 }, (_, idx) =>
				withAxFileLock(
					ws,
					"work-ledger.json",
					async ({ axDir: lockedAxDir, targetPath }) => {
						activeCount += 1;
						maxConcurrent = Math.max(maxConcurrent, activeCount);
						const startStat = fs.lstatSync(lockPath);
						const current = fs.existsSync(targetPath)
							? (JSON.parse(fs.readFileSync(targetPath, "utf8")) as {
									count: number;
									ids: number[];
								})
							: { count: 0, ids: [] };
						await new Promise((r) => setTimeout(r, 15));
						const endStat = fs.lstatSync(lockPath);
						if (startStat.ino !== endStat.ino) {
							displacedCount += 1;
						}
						current.count += 1;
						current.ids.push(idx);
						writeAxFileAtomic(lockedAxDir, targetPath, `${JSON.stringify(current)}\n`);
						completedIds.push(idx);
						activeCount -= 1;
					},
					{
						staleLockMs: 120,
						timeoutMs: 5_000,
						retryBaseMs: 5,
						skipInProcessMutex: true,
					},
				),
			),
		);

		expect(maxConcurrent).toBe(1);
		expect(displacedCount).toBe(0);
		expect(completedIds).toHaveLength(6);
		const finalDoc = JSON.parse(
			fs.readFileSync(path.join(axDir, "work-ledger.json"), "utf8"),
		) as { count: number; ids: number[] };
		expect(finalDoc.count).toBe(6);
		expect(finalDoc.ids.sort((a, b) => a - b)).toEqual([0, 1, 2, 3, 4, 5]);
		expect(fs.existsSync(lockPath)).toBe(false);
		expect(fs.existsSync(reclaimPath)).toBe(false);
		expect(
			fs
				.readdirSync(axDir)
				.filter((name) => name.includes(".lock") || name.includes(".reclaim")),
		).toEqual([]);
	});

	it("withAxFileLock enforces strict multi-process mutual exclusion across real OS child processes contending on stale main lock + abandoned .reclaim.0", async () => {
		const ws = makeTmpDir("naia-bridge-wp41-mp-reclaim-");
		const workerDir = makeTmpDir("naia-bridge-wp41-mp-worker-");
		const axDir = path.join(ws, ".ax");
		fs.mkdirSync(axDir, { recursive: true });

		const staleToken = "dead-stale-mp-owner";
		const lockPath = path.join(axDir, "work-ledger.json.lock");
		const abandonedReclaim0 = `${lockPath}.reclaim.${staleToken}.0`;
		const staleTime = new Date(Date.now() - 60_000);

		// Plant BOTH a stale main lock (dead PID, old mtime) AND an abandoned gen-0 reclaim file (dead PID, old mtime).
		fs.writeFileSync(
			lockPath,
			JSON.stringify({ pid: 999_999_999, token: staleToken, acquiredAt: 0 }),
			{ mode: 0o600 },
		);
		fs.utimesSync(lockPath, staleTime, staleTime);

		fs.writeFileSync(
			abandonedReclaim0,
			JSON.stringify({ pid: 999_999_998, token: "dead-reclaim-gen0", acquiredAt: 0 }),
			{ mode: 0o600 },
		);
		fs.utimesSync(abandonedReclaim0, staleTime, staleTime);

		const mcpDistPath = path.resolve(
			path.dirname(fileURLToPath(import.meta.url)),
			"../../naia-mcp/dist/index.js",
		);
		const mcpDistUrl = pathToFileURL(mcpDistPath).href;

		const workerScriptPath = path.join(workerDir, "worker.mjs");
		const logPath = path.join(workerDir, "events.jsonl");
		const gatePath = path.join(workerDir, "go");
		const WORKER_COUNT = 6;

		fs.writeFileSync(
			workerScriptPath,
			`import fs from "node:fs";
import path from "node:path";
import { withAxFileLock, writeAxFileAtomic } from ${JSON.stringify(mcpDistUrl)};

const [ws, logPath, gatePath, readyPath, workerIdStr] = process.argv.slice(2);
const workerId = Number(workerIdStr);
const lockPath = path.join(ws, ".ax", "work-ledger.json.lock");

fs.writeFileSync(readyPath, String(process.pid));
while (!fs.existsSync(gatePath)) {
	await new Promise((r) => setTimeout(r, 5));
}

await withAxFileLock(
	ws,
	"work-ledger.json",
	async ({ axDir, targetPath }) => {
		const enterTs = Date.now();
		const startStat = fs.lstatSync(lockPath);
		const startMeta = JSON.parse(fs.readFileSync(lockPath, "utf8"));
		fs.appendFileSync(
			logPath,
			JSON.stringify({
				event: "enter",
				workerId,
				pid: process.pid,
				ts: enterTs,
				ino: String(startStat.ino),
				lockPid: startMeta.pid,
			}) + "\\n",
		);

		const current = fs.existsSync(targetPath)
			? JSON.parse(fs.readFileSync(targetPath, "utf8"))
			: { count: 0, workers: [] };

		await new Promise((r) => setTimeout(r, 25));

		let displaced = false;
		let endIno = "";
		try {
			const endStat = fs.lstatSync(lockPath);
			endIno = String(endStat.ino);
			const endMeta = JSON.parse(fs.readFileSync(lockPath, "utf8"));
			if (endStat.ino !== startStat.ino || endMeta.pid !== process.pid || endMeta.token !== startMeta.token) {
				displaced = true;
			}
		} catch {
			displaced = true;
		}

		const exitTs = Date.now();
		current.count += 1;
		current.workers.push({ workerId, pid: process.pid, enterTs, exitTs, displaced });
		writeAxFileAtomic(axDir, targetPath, JSON.stringify(current, null, 2) + "\\n");

		fs.appendFileSync(
			logPath,
			JSON.stringify({
				event: "exit",
				workerId,
				pid: process.pid,
				ts: exitTs,
				ino: endIno,
				displaced,
			}) + "\\n",
		);
	},
	{ staleLockMs: 120, timeoutMs: 15_000, retryBaseMs: 5 },
);
`,
			"utf8",
		);

		const readyPaths = Array.from({ length: WORKER_COUNT }, (_, i) =>
			path.join(workerDir, `ready-${i}`),
		);

		const childPromises = readyPaths.map(
			(readyPath, idx) =>
				new Promise<{ code: number | null; stderr: string; stdout: string }>((resolve, reject) => {
					const child = spawn(
						process.execPath,
						[workerScriptPath, ws, logPath, gatePath, readyPath, String(idx)],
						{ stdio: ["ignore", "pipe", "pipe"] },
					);
					let stdout = "";
					let stderr = "";
					child.stdout.on("data", (chunk) => {
						stdout += String(chunk);
					});
					child.stderr.on("data", (chunk) => {
						stderr += String(chunk);
					});
					child.on("error", reject);
					child.on("close", (code) => resolve({ code, stdout, stderr }));
				}),
		);

		// Wait until all child processes have booted and reached the start barrier.
		const readyDeadline = Date.now() + 10_000;
		while (!readyPaths.every((p) => fs.existsSync(p))) {
			if (Date.now() > readyDeadline) {
				throw new Error("Timed out waiting for multi-process lock workers to become ready");
			}
			await new Promise((r) => setTimeout(r, 10));
		}

		// Release all 6 OS processes simultaneously!
		fs.writeFileSync(gatePath, "go");

		const results = await Promise.all(childPromises);
		for (const res of results) {
			expect(res.stderr).toBe("");
			expect(res.code).toBe(0);
		}

		// Verify strict mutual exclusion in the shared append log: ZERO overlapping critical sections.
		const events = fs
			.readFileSync(logPath, "utf8")
			.trim()
			.split("\n")
			.map((line) => JSON.parse(line) as {
				event: "enter" | "exit";
				workerId: number;
				pid: number;
				ts: number;
				ino: string;
				lockPid?: number;
				displaced?: boolean;
			});
		expect(events).toHaveLength(WORKER_COUNT * 2);

		let activePid: number | null = null;
		let activeWorkerId: number | null = null;
		for (const ev of events) {
			if (ev.event === "enter") {
				expect(activePid).toBeNull();
				expect(ev.lockPid).toBe(ev.pid);
				activePid = ev.pid;
				activeWorkerId = ev.workerId;
			} else {
				expect(ev.pid).toBe(activePid);
				expect(ev.workerId).toBe(activeWorkerId);
				expect(ev.displaced).toBe(false);
				activePid = null;
				activeWorkerId = null;
			}
		}
		expect(activePid).toBeNull();

		// Verify 100% worker completion, distinct OS PIDs, ZERO active-lock unlinks, and ZERO leftover lock/reclaim files.
		const finalDoc = JSON.parse(
			fs.readFileSync(path.join(axDir, "work-ledger.json"), "utf8"),
		) as {
			count: number;
			workers: Array<{
				workerId: number;
				pid: number;
				enterTs: number;
				exitTs: number;
				displaced: boolean;
			}>;
		};
		expect(finalDoc.count).toBe(WORKER_COUNT);
		expect(finalDoc.workers).toHaveLength(WORKER_COUNT);
		expect(new Set(finalDoc.workers.map((w) => w.pid)).size).toBe(WORKER_COUNT);
		expect(finalDoc.workers.map((w) => w.workerId).sort((a, b) => a - b)).toEqual([
			0, 1, 2, 3, 4, 5,
		]);
		expect(finalDoc.workers.every((w) => w.displaced === false)).toBe(true);

		const remainingLockArtifacts = fs
			.readdirSync(axDir)
			.filter((name) => name.includes(".lock") || name.includes(".reclaim"));
		expect(remainingLockArtifacts).toEqual([]);
	}, 20_000);
});
