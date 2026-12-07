import fs from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { parseArgs } from "../bin/naia-bridge.mjs";
import { runLocalExec } from "../src/exec-runner.js";
import {
	isLoopbackBindHost,
	validateOriginHeader,
	validateWorkspaceCwd,
} from "../src/security.js";
import { type BridgeServerHandle, createBridgeServer } from "../src/server.js";

function rawHttpRequest(opts: {
	port: number;
	method: string;
	path: string;
	headers?: Record<string, string>;
	body?: string;
}): Promise<{ status: number; headers: http.IncomingHttpHeaders; body: string }> {
	return new Promise((resolve, reject) => {
		const req = http.request(
			{
				host: "127.0.0.1",
				port: opts.port,
				method: opts.method,
				path: opts.path,
				headers: opts.headers,
			},
			(res) => {
				let data = "";
				res.setEncoding("utf8");
				res.on("data", (chunk) => {
					data += chunk;
				});
				res.on("end", () => {
					resolve({
						status: res.statusCode ?? 0,
						headers: res.headers,
						body: data,
					});
				});
			},
		);
		req.on("error", reject);
		if (opts.body) req.write(opts.body);
		req.end();
	});
}

function isPidAlive(pid: number): boolean {
	try {
		process.kill(pid, 0);
		return true;
	} catch {
		return false;
	}
}

describe("B-P0-1 Security & Boundary Contract", () => {
	let stateDir: string;
	let workspaceDir: string;
	let outsideDir: string;
	let handle: BridgeServerHandle | null = null;

	beforeEach(async () => {
		stateDir = await fs.mkdtemp(path.join(os.tmpdir(), "naia-bridge-p0-sec-"));
		workspaceDir = await fs.mkdtemp(path.join(os.tmpdir(), "naia-bridge-p0-ws-"));
		outsideDir = await fs.mkdtemp(path.join(os.tmpdir(), "naia-bridge-p0-out-"));
	});

	afterEach(async () => {
		if (handle) {
			await handle.close();
			handle = null;
		}
		await fs.rm(stateDir, { recursive: true, force: true });
		await fs.rm(workspaceDir, { recursive: true, force: true });
		await fs.rm(outsideDir, { recursive: true, force: true });
	});

	it("allows exact-match Origins including tauri://localhost, http://tauri.localhost, https://localhost and rejects evil origins with 403", async () => {
		// Raw Origin string exact-match (defeats WHATWG new URL("tauri://localhost").origin === "null")
		expect(validateOriginHeader("tauri://localhost")).toEqual({
			allowed: true,
			origin: "tauri://localhost",
		});
		expect(validateOriginHeader("http://tauri.localhost")).toEqual({
			allowed: true,
			origin: "http://tauri.localhost",
		});
		expect(validateOriginHeader("https://tauri.localhost")).toEqual({
			allowed: true,
			origin: "https://tauri.localhost",
		});
		expect(validateOriginHeader("https://localhost")).toEqual({
			allowed: true,
			origin: "https://localhost",
		});
		expect(validateOriginHeader("http://127.0.0.1:5173")).toEqual({
			allowed: true,
			origin: "http://127.0.0.1:5173",
		});
		expect(validateOriginHeader("http://localhost:3000")).toEqual({
			allowed: true,
			origin: "http://localhost:3000",
		});
		expect(validateOriginHeader("https://www.naia.land")).toEqual({
			allowed: true,
			origin: "https://www.naia.land",
		});
		expect(validateOriginHeader("https://dev.naia.land")).toEqual({
			allowed: true,
			origin: "https://dev.naia.land",
		});

		// Disallowed origins fail-closed
		expect(validateOriginHeader("https://evil.com").allowed).toBe(false);
		expect(validateOriginHeader("https://localhost:8443").allowed).toBe(false);
		expect(validateOriginHeader("tauri://localhost.evil.com").allowed).toBe(false);
		expect(validateOriginHeader("null").allowed).toBe(false);

		// Extra allowed origins via env
		const prevEnv = process.env.NAIA_BRIDGE_ALLOWED_ORIGINS;
		process.env.NAIA_BRIDGE_ALLOWED_ORIGINS = "https://custom.example.com,app://desktop";
		try {
			expect(validateOriginHeader("https://custom.example.com")).toEqual({
				allowed: true,
				origin: "https://custom.example.com",
			});
			expect(validateOriginHeader("app://desktop")).toEqual({
				allowed: true,
				origin: "app://desktop",
			});
		} finally {
			if (prevEnv === undefined) {
				delete process.env.NAIA_BRIDGE_ALLOWED_ORIGINS;
			} else {
				process.env.NAIA_BRIDGE_ALLOWED_ORIGINS = prevEnv;
			}
		}

		// Live HTTP check: tauri://localhost returns exact ACAO (not "null") and includes X-Naia-Approval-Token
		handle = await createBridgeServer({ host: "127.0.0.1", port: 0, stateDir });
		const tauriRes = await rawHttpRequest({
			port: handle.port,
			method: "OPTIONS",
			path: "/v1/exec",
			headers: {
				Host: `127.0.0.1:${handle.port}`,
				Origin: "tauri://localhost",
			},
		});
		expect(tauriRes.status).toBe(204);
		expect(tauriRes.headers["access-control-allow-origin"]).toBe("tauri://localhost");
		expect(String(tauriRes.headers["access-control-allow-headers"])).toContain(
			"X-Naia-Approval-Token",
		);

		const evilRes = await rawHttpRequest({
			port: handle.port,
			method: "GET",
			path: "/health",
			headers: {
				Host: `127.0.0.1:${handle.port}`,
				Origin: "https://evil.com",
			},
		});
		expect(evilRes.status).toBe(403);
	});

	it("enforces loopback-only bind host by default and rejects 0.0.0.0 without explicit opt-in", async () => {
		expect(isLoopbackBindHost("127.0.0.1")).toBe(true);
		expect(isLoopbackBindHost("localhost")).toBe(true);
		expect(isLoopbackBindHost("::1")).toBe(true);
		expect(isLoopbackBindHost("0.0.0.0")).toBe(false);
		expect(isLoopbackBindHost("::")).toBe(false);

		await expect(
			createBridgeServer({ host: "0.0.0.0", port: 0, stateDir }),
		).rejects.toThrow(/loopback/i);

		const cliOpts = parseArgs(["--host", "0.0.0.0", "--allow-non-loopback-bind"]);
		expect(cliOpts.allowNonLoopbackBind).toBe(true);
	});

	it("blocks symlink escapes outside workspaceAllow via realpathSync and fails closed when workspaceAllow is empty", async () => {
		const symlinkPath = path.join(workspaceDir, "escape-link");
		await fs.symlink(outsideDir, symlinkPath);

		// Symlink pointing outside workspaceAllow MUST return null
		expect(validateWorkspaceCwd(symlinkPath, [workspaceDir])).toBeNull();
		// Nested non-existent subdir inside escaping symlink MUST also return null
		expect(validateWorkspaceCwd(path.join(symlinkPath, "nested"), [workspaceDir])).toBeNull();
		// Real subdir inside workspaceAllow is allowed
		const validSubdir = path.join(workspaceDir, "sub");
		await fs.mkdir(validSubdir, { recursive: true });
		expect(validateWorkspaceCwd(validSubdir, [workspaceDir])).toBe(
			await fs.realpath(validSubdir),
		);

		// HTTP /v1/exec fails closed with 403 on symlink escape
		handle = await createBridgeServer({
			host: "127.0.0.1",
			port: 0,
			stateDir,
			workspaceAllow: [workspaceDir],
			allowExec: true,
		});
		const pairRes = await fetch(`http://127.0.0.1:${handle.port}/v1/pair/exchange`, {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ code: handle.pairingCode }),
		});
		const { token } = (await pairRes.json()) as { token: string };

		const escapeRes = await fetch(`http://127.0.0.1:${handle.port}/v1/exec`, {
			method: "POST",
			headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
			body: JSON.stringify({
				command: process.execPath,
				args: ["-e", "console.log('pwn')"],
				cwd: symlinkPath,
			}),
		});
		expect(escapeRes.status).toBe(403);

		// Empty workspaceAllow fails closed with 403 workspace_not_configured
		await expect(
			runLocalExec(
				{ command: process.execPath, args: ["-e", "1"] },
				{ allowExec: true, workspaceAllow: [] },
			),
		).rejects.toMatchObject({ status: 403, code: "workspace_not_configured" });
	});

	it("terminates entire process group (PGID) on timeout so grandchild processes are not orphaned", async () => {
		if (process.platform === "win32") return;

		const grandchildPidFile = path.join(workspaceDir, "grandchild.pid");
		const script = `
			const { spawn } = require("node:child_process");
			const fs = require("node:fs");
			const gc = spawn(process.execPath, ["-e", "setTimeout(() => process.exit(0), 5000); setInterval(() => {}, 1000)"], { stdio: "ignore" });
			fs.writeFileSync(${JSON.stringify(grandchildPidFile)}, String(gc.pid));
			setTimeout(() => process.exit(0), 5000);
			setInterval(() => {}, 1000);
		`;

		const result = await runLocalExec(
			{
				command: process.execPath,
				args: ["-e", script],
				cwd: workspaceDir,
				timeoutMs: 300,
			},
			{
				allowExec: true,
				workspaceAllow: [workspaceDir],
				killGraceMs: 200,
			},
		);
		expect(result.timedOut).toBe(true);

		const rawPid = await fs.readFile(grandchildPidFile, "utf8");
		const grandchildPid = Number(rawPid.trim());
		expect(Number.isInteger(grandchildPid) && grandchildPid > 0).toBe(true);

		// Wait briefly for OS to reap the killed process group
		let alive = true;
		for (let i = 0; i < 20; i++) {
			alive = isPidAlive(grandchildPid);
			if (!alive) break;
			await new Promise((r) => setTimeout(r, 50));
		}
		expect(alive).toBe(false);
	});
});
