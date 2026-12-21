import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createBridgeServer } from "../src/server.js";

const tmpDirs: string[] = [];
function makeTmpDir(prefix: string): string {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
	tmpDirs.push(dir);
	return dir;
}

afterEach(() => {
	for (const d of tmpDirs.splice(0)) {
		fs.rmSync(d, { recursive: true, force: true });
	}
});

async function createPairedServer(opts: {
	workspaceAllow: string[];
	workspaceDir?: string;
	requireApproval: boolean;
}): Promise<{ base: string; token: string; close: () => Promise<void>; stateDir: string }> {
	const stateDir = makeTmpDir("naia-bridge-single-root-");
	const handle = await createBridgeServer({
		host: "127.0.0.1",
		port: 0,
		stateDir,
		workspaceAllow: opts.workspaceAllow,
		...(opts.workspaceDir ? { workspaceDir: opts.workspaceDir } : {}),
		requireApproval: opts.requireApproval,
	});
	const base = `http://127.0.0.1:${handle.port}`;
	const pairRes = await fetch(`${base}/v1/pair/exchange`, {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify({ code: handle.pairingCode, label: "single-root-test" }),
	});
	expect(pairRes.status).toBe(200);
	const pairData = (await pairRes.json()) as { token: string };
	return { base, token: pairData.token, close: () => handle.close(), stateDir };
}

function rawRequest(
	base: string,
	token: string,
	rel: string,
	opts: { body?: Buffer; contentLength?: string; chunked?: boolean } = {},
): Promise<{ status: number; headers: http.IncomingHttpHeaders; text: string; bytes: Buffer }> {
	return new Promise((resolve, reject) => {
		const url = new URL(`${base}/v1/fs/write?path=${encodeURIComponent(rel)}`);
		const headers: Record<string, string> = {
			Authorization: `Bearer ${token}`,
			"Content-Type": "application/octet-stream",
		};
		if (opts.contentLength !== undefined) headers["Content-Length"] = opts.contentLength;
		const req = http.request(
			{ host: "127.0.0.1", port: url.port, path: `${url.pathname}${url.search}`, method: "POST", headers },
			(res) => {
				const chunks: Buffer[] = [];
				res.on("data", (c: Buffer) => chunks.push(c));
				res.on("end", () => {
					const bytes = Buffer.concat(chunks);
					resolve({ status: res.statusCode ?? 0, headers: res.headers, text: bytes.toString("utf8"), bytes });
				});
			},
		);
		req.on("error", reject);
		if (opts.body) req.write(opts.body);
		req.end();
	});
}

describe("single adk root: effective workspace + raw binary fs", () => {
	it("routes /v1/fs/* to workspaceAllow[0] when workspaceDir is unset", async () => {
		const ws = makeTmpDir("naia-bridge-ws-");
		const srv = await createPairedServer({ workspaceAllow: [ws], requireApproval: false });
		try {
			const writeRes = await fetch(`${srv.base}/v1/fs/write`, {
				method: "POST",
				headers: { Authorization: `Bearer ${srv.token}`, "Content-Type": "application/json" },
				body: JSON.stringify({ path: "work/a.txt", text: "hello-root" }),
			});
			expect(writeRes.status).toBe(200);
			expect(fs.readFileSync(path.join(ws, "work", "a.txt"), "utf8")).toBe("hello-root");
			expect(fs.existsSync(path.join(srv.stateDir, "workspace"))).toBe(false);
		} finally {
			await srv.close();
		}
	});

	it("streams GET raw bytes and keeps the JSON contract", async () => {
		const ws = makeTmpDir("naia-bridge-ws-");
		const srv = await createPairedServer({ workspaceAllow: [ws], requireApproval: false });
		try {
			const payload = Buffer.from([0, 1, 2, 250, 255, 65, 66, 67]);
			fs.mkdirSync(path.join(ws, "naia-settings", "background"), { recursive: true });
			fs.writeFileSync(path.join(ws, "naia-settings", "background", "clip.bin"), payload);

			const rawRes = await fetch(
				`${srv.base}/v1/fs/read?path=${encodeURIComponent("naia-settings/background/clip.bin")}&format=raw`,
				{ headers: { Authorization: `Bearer ${srv.token}` } },
			);
			expect(rawRes.status).toBe(200);
			expect(rawRes.headers.get("content-type")).toBe("application/octet-stream");
			expect(new Uint8Array(await rawRes.arrayBuffer())).toEqual(new Uint8Array(payload));

			const acceptRes = await fetch(
				`${srv.base}/v1/fs/read?path=${encodeURIComponent("naia-settings/background/clip.bin")}`,
				{ headers: { Authorization: `Bearer ${srv.token}`, Accept: "application/octet-stream" } },
			);
			expect(acceptRes.status).toBe(200);
			expect(new Uint8Array(await acceptRes.arrayBuffer())).toEqual(new Uint8Array(payload));

			const jsonRes = await fetch(
				`${srv.base}/v1/fs/read?path=${encodeURIComponent("naia-settings/background/clip.bin")}`,
				{ headers: { Authorization: `Bearer ${srv.token}` } },
			);
			const json = (await jsonRes.json()) as { ok: boolean; found: boolean; dataBase64: string };
			expect(json).toMatchObject({ ok: true, found: true });
			expect(Buffer.from(json.dataBase64, "base64")).toEqual(payload);

			const missing = await fetch(`${srv.base}/v1/fs/read?path=nope.bin&format=raw`, {
				headers: { Authorization: `Bearer ${srv.token}` },
			});
			expect(missing.status).toBe(404);

			const traversal = await fetch(`${srv.base}/v1/fs/read?path=${encodeURIComponent("../evil")}&format=raw`, {
				headers: { Authorization: `Bearer ${srv.token}` },
			});
			expect(traversal.status).toBe(403);
		} finally {
			await srv.close();
		}
	});

	it("writes raw octet-stream bodies atomically", async () => {
		const ws = makeTmpDir("naia-bridge-ws-");
		const srv = await createPairedServer({ workspaceAllow: [ws], requireApproval: false });
		try {
			const payload = Buffer.from([10, 20, 30, 40, 50]);
			const res = await rawRequest(srv.base, srv.token, "work/blob.bin", {
				body: payload,
				contentLength: String(payload.length),
			});
			expect(res.status).toBe(200);
			expect(JSON.parse(res.text)).toMatchObject({ ok: true });
			expect(fs.readFileSync(path.join(ws, "work", "blob.bin"))).toEqual(payload);

			const empty = await rawRequest(srv.base, srv.token, "work/empty.bin", {
				contentLength: "0",
			});
			expect(empty.status).toBe(200);
			expect(fs.readFileSync(path.join(ws, "work", "empty.bin")).length).toBe(0);

			// Aborted upload (fewer bytes than declared, connection destroyed):
			// the server must drop the temp file and never publish a partial write.
			await new Promise<void>((resolvePromise) => {
				const url = new URL(`${srv.base}/v1/fs/write?path=${encodeURIComponent("work/short.bin")}`);
				const req = http.request(
					{
						host: "127.0.0.1",
						port: url.port,
						path: `${url.pathname}${url.search}`,
						method: "POST",
						headers: {
							Authorization: `Bearer ${srv.token}`,
							"Content-Type": "application/octet-stream",
							"Content-Length": "10",
						},
					},
					() => {},
				);
				req.on("error", () => {});
				req.on("close", () => resolvePromise());
				req.write(Buffer.from("12345"));
				setTimeout(() => req.destroy(), 100);
				setTimeout(() => resolvePromise(), 5000);
			});
			const workDir = path.join(ws, "work");
			let leftovers: string[] = [];
			for (let i = 0; i < 50; i++) {
				leftovers = fs.existsSync(workDir)
					? fs.readdirSync(workDir).filter((f) => f.startsWith(".naia-tmp-"))
					: [];
				if (!fs.existsSync(path.join(workDir, "short.bin")) && leftovers.length === 0) break;
				await new Promise((r) => setTimeout(r, 100));
			}
			expect(fs.existsSync(path.join(workDir, "short.bin"))).toBe(false);
			expect(leftovers).toEqual([]);

			const oversized = await rawRequest(srv.base, srv.token, "work/huge.bin", {
				contentLength: String(221 * 1024 * 1024),
			});
			expect(oversized.status).toBe(413);
		} finally {
			await srv.close();
		}
	});

	it("rejects raw writes without Content-Length with 411", async () => {
		const ws = makeTmpDir("naia-bridge-ws-");
		const srv = await createPairedServer({ workspaceAllow: [ws], requireApproval: false });
		try {
			const res = await fetch(`${srv.base}/v1/fs/write?path=${encodeURIComponent("work/chunked.bin")}`, {
				method: "POST",
				headers: { Authorization: `Bearer ${srv.token}`, "Content-Type": "application/octet-stream" },
				body: new ReadableStream({
					start(controller) {
						controller.enqueue(new TextEncoder().encode("chunked"));
						controller.close();
					},
				}),
				// @ts-expect-error undici duplex flag for streaming bodies
				duplex: "half",
			});
			expect(res.status).toBe(411);
		} finally {
			await srv.close();
		}
	});

	it("returns a parseable 202 for small unapproved raw writes", async () => {
		const ws = makeTmpDir("naia-bridge-ws-");
		const srv = await createPairedServer({ workspaceAllow: [ws], requireApproval: true });
		try {
			const payload = Buffer.from("needs-approval");
			const res = await rawRequest(srv.base, srv.token, "work/pending.bin", {
				body: payload,
				contentLength: String(payload.length),
			});
			expect(res.status).toBe(202);
			const json = JSON.parse(res.text) as { approvalId?: string; tool?: string };
			expect(typeof json.approvalId).toBe("string");
			expect(json.tool).toBe("fs_write");
			expect(fs.existsSync(path.join(ws, "work", "pending.bin"))).toBe(false);
		} finally {
			await srv.close();
		}
	});

	it("exempts shell internal state paths from fs_write approval (JSON and raw)", async () => {
		const ws = makeTmpDir("naia-bridge-ws-");
		const srv = await createPairedServer({ workspaceAllow: [ws], requireApproval: true });
		const auth = { Authorization: `Bearer ${srv.token}`, "Content-Type": "application/json" };
		try {
			for (const rel of [
				"naia-settings/ui-config.json",
				"conversations/t.json",
				"naia-adk/naia-settings/config.json",
				"naia-adk/conversations/c.json",
				"naia-adk/.ax/work.json",
			]) {
				const res = await fetch(`${srv.base}/v1/fs/write`, {
					method: "POST",
					headers: auth,
					body: JSON.stringify({ path: rel, text: "{}" }),
				});
				expect(`${rel} -> ${res.status}`).toBe(`${rel} -> 200`);
			}
			// Canonical .ax/schedule.json is still exempt from fs_write approval (202),
			// while enforcing CAS preconditions (If-None-Match: * -> 201 Created).
			const axCreate = await fetch(`${srv.base}/v1/fs/write`, {
				method: "PUT",
				headers: { ...auth, "If-None-Match": "*" },
				body: JSON.stringify({ path: ".ax/schedule.json", text: "{}" }),
			});
			expect(`.ax/schedule.json -> ${axCreate.status}`).toBe(".ax/schedule.json -> 201");
			const gated = await fetch(`${srv.base}/v1/fs/write`, {
				method: "POST",
				headers: auth,
				body: JSON.stringify({ path: "work/a.txt", text: "x" }),
			});
			expect(gated.status).toBe(202);

			const rawExempt = await rawRequest(srv.base, srv.token, "naia-settings/raw.bin", {
				body: Buffer.from([1, 2, 3]),
				contentLength: "3",
			});
			expect(rawExempt.status).toBe(200);
			expect(fs.readFileSync(path.join(ws, "naia-settings", "raw.bin"))).toEqual(Buffer.from([1, 2, 3]));

			const rawAgent = await new Promise<number>((resolvePromise, rejectPromise) => {
				const url = new URL(`${srv.base}/v1/agent/fs/write?path=${encodeURIComponent("naia-settings/raw.bin")}`);
				const req = http.request(
					{
						host: "127.0.0.1",
						port: url.port,
						path: `${url.pathname}${url.search}`,
						method: "POST",
						headers: {
							Authorization: `Bearer ${srv.token}`,
							"Content-Type": "application/octet-stream",
							"Content-Length": "3",
						},
					},
					(res) => {
						res.resume();
						res.on("end", () => resolvePromise(res.statusCode ?? 0));
					},
				);
				req.on("error", rejectPromise);
				req.write(Buffer.from([9, 9, 9]));
				req.end();
			});
			expect(rawAgent).toBe(202);
		} finally {
			await srv.close();
		}
	});
});
