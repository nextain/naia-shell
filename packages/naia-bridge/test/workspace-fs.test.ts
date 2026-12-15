import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { type BridgeServerHandle, createBridgeServer } from "../src/server.js";
import { WorkspaceFsError, workspaceWriteBytes } from "../src/workspace-fs.js";

describe("naia-bridge /v1/fs/* workspace filesystem API", () => {
	let handle: BridgeServerHandle | null = null;
	const tmpDirs: string[] = [];

	function makeTmpDir(prefix: string): string {
		const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
		tmpDirs.push(dir);
		return dir;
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

	it("supports full CRUD, binary round-trip, and rejects unauthorized / traversal / symlink escapes", async () => {
		const stateDir = makeTmpDir("naia-bridge-state-");
		const workspaceDir = makeTmpDir("naia-bridge-ws-");
		const outsideDir = makeTmpDir("naia-bridge-outside-");
		fs.writeFileSync(path.join(outsideDir, "secret.txt"), "TOP_SECRET");
		fs.symlinkSync(outsideDir, path.join(workspaceDir, "escape-link"));

		const srv = await createBridgeServer({
			host: "127.0.0.1",
			port: 0,
			stateDir,
			workspaceDir,
		});
		handle = srv;
		const baseUrl = `http://127.0.0.1:${srv.port}`;

		// 1. Unauthenticated request must fail with 401
		const unauth = await fetch(`${baseUrl}/v1/fs/list?path=`);
		expect(unauth.status).toBe(401);

		// Pair to obtain Bearer token
		const pairRes = await fetch(`${baseUrl}/v1/pair/exchange`, {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ code: srv.pairingCode }),
		});
		expect(pairRes.status).toBe(200);
		const { token } = (await pairRes.json()) as { token: string };
		const auth = { Authorization: `Bearer ${token}` };

		// 2. Write & read UTF-8 text + binary bytes
		const writeRes = await fetch(`${baseUrl}/v1/fs/write`, {
			method: "POST",
			headers: { ...auth, "Content-Type": "application/json" },
			body: JSON.stringify({
				path: "work/docs/hello.txt",
				dataBase64: Buffer.from("안녕 나이아 브릿지!", "utf8").toString("base64"),
			}),
		});
		expect(writeRes.status).toBe(200);

		const existsRes = await fetch(
			`${baseUrl}/v1/fs/exists?path=${encodeURIComponent("work/docs/hello.txt")}`,
			{ headers: auth },
		);
		expect(((await existsRes.json()) as { exists: boolean }).exists).toBe(true);

		const readRes = await fetch(
			`${baseUrl}/v1/fs/read?path=${encodeURIComponent("work/docs/hello.txt")}`,
			{ headers: auth },
		);
		const readJson = (await readRes.json()) as { found: boolean; dataBase64: string };
		expect(readJson.found).toBe(true);
		expect(Buffer.from(readJson.dataBase64, "base64").toString("utf8")).toBe(
			"안녕 나이아 브릿지!",
		);

		// 3. List entries & remove file/dir
		const listRes = await fetch(`${baseUrl}/v1/fs/list?path=work/docs`, {
			headers: auth,
		});
		const listJson = (await listRes.json()) as { entries: string[]; items: Array<{ name: string; kind: string }> };
		expect(listJson.entries).toEqual([
			"hello.txt",
		]);
		expect(listJson.items).toContainEqual({ name: "hello.txt", kind: "file" });

		// 4. Security: path traversal must be rejected (403)
		const travRes = await fetch(
			`${baseUrl}/v1/fs/read?path=${encodeURIComponent("../etc/passwd")}`,
			{ headers: auth },
		);
		expect(travRes.status).toBe(403);

		// 5. Security: symlink escape must be rejected (403)
		const symRes = await fetch(
			`${baseUrl}/v1/fs/read?path=${encodeURIComponent("escape-link/secret.txt")}`,
			{ headers: auth },
		);
		expect(symRes.status).toBe(403);

		// 6. Remove file and dir
		const rmFile = await fetch(`${baseUrl}/v1/fs/remove-file`, {
			method: "POST",
			headers: { ...auth, "Content-Type": "application/json" },
			body: JSON.stringify({ path: "work/docs/hello.txt" }),
		});
		expect(rmFile.status).toBe(200);
		const rmDir = await fetch(`${baseUrl}/v1/fs/remove-dir`, {
			method: "POST",
			headers: { ...auth, "Content-Type": "application/json" },
			body: JSON.stringify({ path: "work" }),
		});
		expect(rmDir.status).toBe(200);
		expect(fs.existsSync(path.join(workspaceDir, "work"))).toBe(false);
	});

	it("rejects dangling symlink writes (single-hop and multi-hop) without creating outside files [R6-M3]", async () => {
		const stateDir = makeTmpDir("naia-bridge-state-");
		const workspaceDir = makeTmpDir("naia-bridge-ws-");
		const outsideDir = makeTmpDir("naia-bridge-outside-");
		const outsideFile = path.join(outsideDir, "outside-file.txt");
		const outsideHopFile = path.join(outsideDir, "outside-hop.txt");

		fs.mkdirSync(path.join(workspaceDir, "sub"), { recursive: true });
		fs.symlinkSync(outsideFile, path.join(workspaceDir, "sub", "link"));
		// Multi-hop dangling symlink: sub/hop1 -> hop2 -> outsideHopFile
		fs.symlinkSync(outsideHopFile, path.join(workspaceDir, "sub", "hop2"));
		fs.symlinkSync("hop2", path.join(workspaceDir, "sub", "hop1"));

		// Direct workspaceWriteBytes must reject with 403 symlink_escape_forbidden
		expect(() =>
			workspaceWriteBytes(workspaceDir, "sub/link", Buffer.from("escaped")),
		).toThrow(WorkspaceFsError);
		expect(fs.existsSync(outsideFile)).toBe(false);

		expect(() =>
			workspaceWriteBytes(workspaceDir, "sub/hop1", Buffer.from("escaped-hop")),
		).toThrow(WorkspaceFsError);
		expect(fs.existsSync(outsideHopFile)).toBe(false);

		// Also verify over HTTP /v1/fs/write
		const srv = await createBridgeServer({
			host: "127.0.0.1",
			port: 0,
			stateDir,
			workspaceDir,
		});
		handle = srv;
		const baseUrl = `http://127.0.0.1:${srv.port}`;
		const pairRes = await fetch(`${baseUrl}/v1/pair/exchange`, {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ code: srv.pairingCode }),
		});
		const { token } = (await pairRes.json()) as { token: string };
		const writeRes = await fetch(`${baseUrl}/v1/fs/write`, {
			method: "POST",
			headers: {
				Authorization: `Bearer ${token}`,
				"Content-Type": "application/json",
			},
			body: JSON.stringify({
				path: "sub/link",
				dataBase64: Buffer.from("escaped-http").toString("base64"),
			}),
		});
		expect(writeRes.status).toBe(403);
		expect(fs.existsSync(outsideFile)).toBe(false);
	});
});
