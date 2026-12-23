import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { BRIDGE_VERSION, createBridgeServer } from "../src/index.js";

describe("naia-bridge version 2.0.0-dev.5 & startup log", () => {
	it("sets package.json version and BRIDGE_VERSION to 2.0.0-dev.5", () => {
		const pkgPath = path.resolve(import.meta.dirname, "../package.json");
		const pkg = JSON.parse(fs.readFileSync(pkgPath, "utf8")) as { version?: string };
		expect(pkg.version).toBe("2.0.0-dev.5");
		expect(BRIDGE_VERSION).toBe("2.0.0-dev.5");
	});

	it("reports version 2.0.0-dev.5 in /health", async () => {
		const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), "naia-bridge-ver-"));
		const handle = await createBridgeServer({
			host: "127.0.0.1",
			port: 0,
			stateDir,
			workspaceAllow: [stateDir],
		});
		try {
			const res = await fetch(`http://127.0.0.1:${handle.port}/health`);
			expect(res.status).toBe(200);
			const json = (await res.json()) as { ok: boolean; version: string };
			expect(json.ok).toBe(true);
			expect(json.version).toBe("2.0.0-dev.5");
		} finally {
			await handle.close();
			fs.rmSync(stateDir, { recursive: true, force: true });
		}
	});

	it("prints version 2.0.0-dev.5 in naia-bridge CLI startup log", async () => {
		const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), "naia-bridge-cli-ver-"));
		const binPath = path.resolve(import.meta.dirname, "../bin/naia-bridge.mjs");
		try {
			const stderrText = await new Promise<string>((resolve, reject) => {
				const child = spawn(
					process.execPath,
					[binPath, "--port", "0", "--state-dir", stateDir, "--workspace-allow", stateDir],
					{ stdio: ["pipe", "pipe", "pipe"] },
				);
				let stderr = "";
				const timer = setTimeout(() => {
					child.kill("SIGKILL");
					reject(new Error(`Timed out waiting for startup log. stderr=${stderr}`));
				}, 10000);
				child.stderr.setEncoding("utf8");
				child.stderr.on("data", (chunk: string) => {
					stderr += chunk;
					if (stderr.includes("Pairing code")) {
						clearTimeout(timer);
						child.stdin.end();
						child.on("close", () => resolve(stderr));
					}
				});
				child.on("error", (err) => {
					clearTimeout(timer);
					reject(err);
				});
			});

			expect(stderrText).toContain("naia-bridge v2.0.0-dev.5 listening on");
		} finally {
			fs.rmSync(stateDir, { recursive: true, force: true });
		}
	});

	it("emits single-use #bootstrap in foreground Dashboard URL without leaking to runtime.json", async () => {
		const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), "naia-bridge-cli-boot-"));
		const binPath = path.resolve(import.meta.dirname, "../bin/naia-bridge.mjs");
		const child = spawn(
			process.execPath,
			[binPath, "--port", "0", "--state-dir", stateDir, "--workspace-allow", stateDir, "--no-open", "--no-interactive"],
			{ stdio: ["pipe", "pipe", "pipe"], env: { ...process.env, NAIA_BRIDGE_SERVICE_MODE: "0" } },
		);
		const exited = new Promise((resolve) => child.once("exit", resolve));
		try {
			const stderrText = await new Promise<string>((resolve, reject) => {
				let stderr = "";
				const timer = setTimeout(() => {
					reject(new Error(`Timed out waiting for startup banner. stderr=${stderr}`));
				}, 10000);
				child.stderr.setEncoding("utf8");
				child.stderr.on("data", (chunk: string) => {
					stderr += chunk;
					if (stderr.includes("Tip:")) {
						clearTimeout(timer);
						resolve(stderr);
					}
				});
				child.on("error", (err) => {
					clearTimeout(timer);
					reject(err);
				});
			});

			expect(stderrText).toContain(
				"Tip: Click Connect URL above to pair in 1 click, or open Dashboard URL and click '나이아 웹셸 바로 열기 · 연결'.",
			);
			const match = stderrText.match(/^Dashboard URL: (http:\/\/127\.0\.0\.1:\d+\/ui)#bootstrap=([0-9a-f]{64})$/m);
			expect(match).not.toBeNull();
			const baseUrl = match![1].replace(/\/ui$/, "");
			const bootstrapCode = match![2];

			const runtimeRaw = fs.readFileSync(path.join(stateDir, "runtime.json"), "utf8");
			expect(runtimeRaw).not.toContain(bootstrapCode);

			const sessionRes = await fetch(`${baseUrl}/v1/control/session`, {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({ bootstrapCode }),
			});
			expect(sessionRes.status).toBe(200);
			const setCookie = sessionRes.headers.get("set-cookie") ?? "";
			expect(setCookie).toContain("naia_ctrl=");
			const sessionBody = (await sessionRes.json()) as { csrfToken?: string };
			expect(sessionBody.csrfToken).toBeTruthy();
		} finally {
			child.kill("SIGTERM");
			child.stdin.destroy();
			await exited;
			fs.rmSync(stateDir, { recursive: true, force: true });
		}
	}, 15000);
});
