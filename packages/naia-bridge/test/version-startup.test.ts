import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { BRIDGE_VERSION, createBridgeServer } from "../src/index.js";

describe("naia-bridge version 2.0.0-dev.1 & startup log", () => {
	it("sets package.json version and BRIDGE_VERSION to 2.0.0-dev.1", () => {
		const pkgPath = path.resolve(import.meta.dirname, "../package.json");
		const pkg = JSON.parse(fs.readFileSync(pkgPath, "utf8")) as { version?: string };
		expect(pkg.version).toBe("2.0.0-dev.1");
		expect(BRIDGE_VERSION).toBe("2.0.0-dev.1");
	});

	it("reports version 2.0.0-dev.1 in /health", async () => {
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
			expect(json.version).toBe("2.0.0-dev.1");
		} finally {
			await handle.close();
			fs.rmSync(stateDir, { recursive: true, force: true });
		}
	});

	it("prints version 2.0.0-dev.1 in naia-bridge CLI startup log", async () => {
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

			expect(stderrText).toContain("naia-bridge v2.0.0-dev.1 listening on");
		} finally {
			fs.rmSync(stateDir, { recursive: true, force: true });
		}
	});
});
