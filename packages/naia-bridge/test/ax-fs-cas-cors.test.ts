import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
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
});
