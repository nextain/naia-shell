import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
	type BridgeServerHandle,
	MAX_RAW_FS_CHUNK_BYTES,
	createBridgeServer,
} from "../src/server.js";

describe("Wave 2C: Bridge FS chunked raw read & chunked raw write", () => {
	let handle: BridgeServerHandle | null = null;
	const tmpDirs: string[] = [];

	function makeTmpDir(prefix: string): string {
		const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
		tmpDirs.push(dir);
		return dir;
	}

	async function startPairedServer(opts?: {
		requireApproval?: boolean;
		workspaceAllow?: string[];
	}) {
		const stateDir = makeTmpDir("naia-w2c-state-");
		const workspaceDir = makeTmpDir("naia-w2c-ws-");
		const agentWorkspaceDir = makeTmpDir("naia-w2c-agent-ws-");
		const srv = await createBridgeServer({
			host: "127.0.0.1",
			port: 0,
			stateDir,
			workspaceDir,
			agentWorkspaceDir,
			workspaceAllow: opts?.workspaceAllow ?? [workspaceDir],
			requireApproval: opts?.requireApproval ?? false,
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
		return { srv, baseUrl, token, workspaceDir, agentWorkspaceDir };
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

	it("reads raw files in slices with X-Naia-File-Size, handles offset >= size, invalid params, and symlinks", async () => {
		const { baseUrl, token, workspaceDir } = await startPairedServer();
		const auth = { Authorization: `Bearer ${token}` };

		// Create a 250 KiB binary file with deterministic pattern
		const totalSize = 250 * 1024 + 17;
		const source = crypto.randomBytes(totalSize);
		const relPath = "naia-settings/nva-files/alpha.nva";
		fs.mkdirSync(path.join(workspaceDir, "naia-settings/nva-files"), {
			recursive: true,
		});
		fs.writeFileSync(path.join(workspaceDir, relPath), source);

		// 1. Full raw read emits X-Naia-File-Size and CORS exposes it
		const fullRes = await fetch(
			`${baseUrl}/v1/fs/read?path=${encodeURIComponent(relPath)}&format=raw`,
			{
				headers: {
					...auth,
					Origin: "https://www.naia.land",
				},
			},
		);
		expect(fullRes.status).toBe(200);
		expect(fullRes.headers.get("x-naia-file-size")).toBe(String(totalSize));
		const expose = fullRes.headers.get("access-control-expose-headers") ?? "";
		expect(expose).toContain("X-Naia-File-Size");
		expect(expose).toContain("X-Naia-Slice-Offset");
		expect(Buffer.from(await fullRes.arrayBuffer()).equals(source)).toBe(true);

		// 2. Multi-slice read reassembles identical bytes
		const chunkSize = 64 * 1024;
		const chunks: Buffer[] = [];
		for (let offset = 0; offset < totalSize; offset += chunkSize) {
			const res = await fetch(
				`${baseUrl}/v1/fs/read?path=${encodeURIComponent(relPath)}&format=raw&offset=${offset}&length=${chunkSize}`,
				{ headers: auth },
			);
			expect(res.status).toBe(200);
			expect(res.headers.get("x-naia-file-size")).toBe(String(totalSize));
			expect(res.headers.get("x-naia-slice-offset")).toBe(String(offset));
			chunks.push(Buffer.from(await res.arrayBuffer()));
		}
		expect(Buffer.concat(chunks).equals(source)).toBe(true);

		// 3. offset >= size returns 200 with 0-byte body
		const eofRes = await fetch(
			`${baseUrl}/v1/fs/read?path=${encodeURIComponent(relPath)}&format=raw&offset=${totalSize}&length=1024`,
			{ headers: auth },
		);
		expect(eofRes.status).toBe(200);
		expect(eofRes.headers.get("content-length")).toBe("0");
		expect(eofRes.headers.get("x-naia-file-size")).toBe(String(totalSize));
		expect(eofRes.headers.get("x-naia-slice-offset")).toBe(String(totalSize));
		expect((await eofRes.arrayBuffer()).byteLength).toBe(0);

		// 4. Invalid slice params return 400 invalid_slice_params
		for (const qs of [
			"offset=-1&length=100",
			"offset=abc&length=100",
			"offset=0&length=0",
			`offset=0&length=${MAX_RAW_FS_CHUNK_BYTES + 1}`,
			"offset=0",
		]) {
			const bad = await fetch(
				`${baseUrl}/v1/fs/read?path=${encodeURIComponent(relPath)}&format=raw&${qs}`,
				{ headers: auth },
			);
			expect(bad.status).toBe(400);
			const body = (await bad.json()) as { error: string };
			expect(body.error).toBe("invalid_slice_params");
		}

		// 5. Symlink protection on sliced read
		const outsideDir = makeTmpDir("naia-w2c-outside-");
		fs.writeFileSync(path.join(outsideDir, "secret.bin"), Buffer.from("secret"));
		fs.symlinkSync(
			path.join(outsideDir, "secret.bin"),
			path.join(workspaceDir, "sym.bin"),
		);
		const symRes = await fetch(
			`${baseUrl}/v1/fs/read?path=sym.bin&format=raw&offset=0&length=100`,
			{ headers: auth },
		);
		expect(symRes.status).toBe(403);
	});

	it("assembles multi-chunk raw writes atomically on /v1/fs/write-chunk, rejects uploadId on /v1/fs/write, honors X-Naia-User-Action on /v1/fs/*, and enforces approval on /v1/agent/fs/*", async () => {
		const { baseUrl, token, workspaceDir, srv } = await startPairedServer({
			requireApproval: true,
		});
		const auth = { Authorization: `Bearer ${token}` };
		const relPath = "work/uploads/chunked-upload.nva";
		const payload = crypto.randomBytes(180 * 1024 + 33);
		const expectedSha = crypto.createHash("sha256").update(payload).digest("hex");
		const uploadId = "upload_wave2c_test_001";
		const chunkSize = 64 * 1024;

		// 0. Passing uploadId to /v1/fs/write must reject 400 without touching existing file
		const existingRel = "work/uploads/existing.nva";
		const existingAbs = path.join(workspaceDir, existingRel);
		fs.mkdirSync(path.dirname(existingAbs), { recursive: true });
		fs.writeFileSync(existingAbs, Buffer.from("original-intact-bytes"));
		const legacyRouteRes = await fetch(
			`${baseUrl}/v1/fs/write?path=${encodeURIComponent(existingRel)}&uploadId=legacy_001&offset=0&final=0`,
			{
				method: "POST",
				headers: {
					...auth,
					"Content-Type": "application/octet-stream",
					"X-Naia-User-Action": "1",
				},
				body: Buffer.from("should-not-overwrite"),
			},
		);
		expect(legacyRouteRes.status).toBe(400);
		const legacyErr = (await legacyRouteRes.json()) as { error?: string };
		expect(legacyErr.error).toBe("chunked_upload_requires_write_chunk");
		expect(fs.readFileSync(existingAbs, "utf8")).toBe("original-intact-bytes");

		// 1. Without X-Naia-User-Action on /v1/fs/write-chunk when requireApproval=true -> 202
		const blockedRes = await fetch(
			`${baseUrl}/v1/fs/write-chunk?path=${encodeURIComponent(relPath)}&uploadId=blocked_upload_001&offset=0&final=1`,
			{
				method: "POST",
				headers: {
					...auth,
					"Content-Type": "application/octet-stream",
				},
				body: payload.subarray(0, 1024),
			},
		);
		expect(blockedRes.status).toBe(202);

		// 2. With X-Naia-User-Action: 1 on /v1/fs/write-chunk -> multi-chunk atomic assembly succeeds
		let finalJson: { ok?: boolean; path?: string; bytes?: number; sha256?: string } | null = null;
		for (let offset = 0; offset < payload.byteLength; offset += chunkSize) {
			const end = Math.min(offset + chunkSize, payload.byteLength);
			const isFinal = end >= payload.byteLength;
			const res = await fetch(
				`${baseUrl}/v1/fs/write-chunk?path=${encodeURIComponent(relPath)}&uploadId=${uploadId}&offset=${offset}&final=${isFinal ? "1" : "0"}`,
				{
					method: "POST",
					headers: {
						...auth,
						"Content-Type": "application/octet-stream",
						"X-Naia-User-Action": "1",
					},
					body: payload.subarray(offset, end),
				},
			);
			expect(res.status).toBe(200);
			const json = (await res.json()) as Record<string, unknown>;
			if (!isFinal) {
				expect(json.ok).toBe(true);
				expect(json.uploadId).toBe(uploadId);
				expect(json.offset).toBe(end);
				// Target file must not exist until final=1
				expect(fs.existsSync(path.join(workspaceDir, relPath))).toBe(false);
			} else {
				finalJson = json as typeof finalJson;
			}
		}

		expect(finalJson).toEqual({
			ok: true,
			path: relPath,
			bytes: payload.byteLength,
			sha256: expectedSha,
		});
		const onDisk = fs.readFileSync(path.join(workspaceDir, relPath));
		expect(onDisk.equals(payload)).toBe(true);
		// Temp file cleaned up
		const nvaDirFiles = fs.readdirSync(
			path.join(workspaceDir, "work/uploads"),
		);
		expect(nvaDirFiles.filter((f) => f.startsWith(".naia-chunk-tmp-"))).toEqual([]);

		// 3. STRICT approval enforcement on /v1/agent/fs/write-chunk EVEN WITH X-Naia-User-Action: 1
		const agentRes = await fetch(
			`${baseUrl}/v1/agent/fs/write-chunk?path=agent-out.bin&uploadId=agent_upload_001&offset=0&final=1`,
			{
				method: "POST",
				headers: {
					...auth,
					"Content-Type": "application/octet-stream",
					"X-Naia-User-Action": "1",
				},
				body: Buffer.from("agent payload"),
			},
		);
		expect(agentRes.status).toBe(202);
		const agentJson = (await agentRes.json()) as { approvalId?: string };
		expect(typeof agentJson.approvalId).toBe("string");

		// 4. Orphan chunk temp file is cleaned up on server close
		const orphanId = "orphan_upload_001";
		const orphanRes = await fetch(
			`${baseUrl}/v1/fs/write-chunk?path=orphan.bin&uploadId=${orphanId}&offset=0&final=0`,
			{
				method: "POST",
				headers: {
					...auth,
					"Content-Type": "application/octet-stream",
					"X-Naia-User-Action": "1",
				},
				body: Buffer.from("partial"),
			},
		);
		expect(orphanRes.status).toBe(200);
		expect(fs.existsSync(path.join(workspaceDir, `.naia-chunk-tmp-${orphanId}`))).toBe(
			true,
		);
		await srv.close();
		handle = null;
		expect(fs.existsSync(path.join(workspaceDir, `.naia-chunk-tmp-${orphanId}`))).toBe(
			false,
		);
	});
});
