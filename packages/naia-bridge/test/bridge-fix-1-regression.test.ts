import { spawn } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { BrowserCdpError, validateNavigationUrl } from "../src/browser-cdp.js";
import { createFileMemoryStore } from "../src/hooks.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const BRIDGE_PKG_DIR = path.resolve(__dirname, "..");

const tempDirs: string[] = [];

async function makeTempDir(prefix: string): Promise<string> {
	const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
	tempDirs.push(dir);
	return dir;
}

afterEach(async () => {
	while (tempDirs.length > 0) {
		const dir = tempDirs.pop();
		if (dir) {
			await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
		}
	}
});

describe("B-FIX-1 regression: hooks mutex, browser-cdp SSRF, naia-relay CLI, package deps", () => {
	it("serializes 20 concurrent saveMemory() calls in the same namespace without losing entries", async () => {
		const stateDir = await makeTempDir("naia-bridge-hooks-race-");
		const store = createFileMemoryStore({ stateDir });

		const saved = await Promise.all(
			Array.from({ length: 20 }, (_, i) =>
				store.saveMemory({
					namespace: "race-test",
					content: `concurrent-entry-${i}`,
					tags: ["race", `idx-${i}`],
				}),
			),
		);
		expect(saved).toHaveLength(20);

		const raw = await fs.readFile(path.join(stateDir, "memory", "race-test.json"), "utf8");
		const parsed = JSON.parse(raw) as { entries: Array<{ content: string }> };
		expect(parsed.entries).toHaveLength(20);

		const contents = new Set(parsed.entries.map((e) => e.content));
		for (let i = 0; i < 20; i++) {
			expect(contents.has(`concurrent-entry-${i}`)).toBe(true);
		}
	});

	it("blocks cloud metadata, loopback, link-local, and RFC1918/ULA SSRF URLs in validateNavigationUrl()", () => {
		const blockedUrls = [
			"http://169.254.169.254/latest/meta-data/",
			"http://10.0.0.1/admin",
			"http://172.16.0.10/internal",
			"http://192.168.1.1/router",
			"http://127.0.0.1:3940/health",
			"http://localhost:3940/health",
			"http://[::1]:3940/health",
			"http://[fc00::1]/",
			"http://[fd12:3456::1]/",
			"http://[fe80::1]/",
			"http://[::ffff:127.0.0.1]/",
			"http://[::ffff:169.254.169.254]/",
		];

		for (const url of blockedUrls) {
			expect(() => validateNavigationUrl(url)).toThrow(BrowserCdpError);
		}

		// Public URLs are allowed
		expect(validateNavigationUrl("https://example.com/docs")).toBe("https://example.com/docs");

		// Explicit opt-in for loopback / LAN
		expect(validateNavigationUrl("http://127.0.0.1:5173/", { allowLoopback: true })).toBe(
			"http://127.0.0.1:5173/",
		);
		expect(validateNavigationUrl("http://192.168.1.50:8080/", { allowLan: true })).toBe(
			"http://192.168.1.50:8080/",
		);
		// Cloud metadata stays blocked even with allowLan/allowLoopback
		expect(() =>
			validateNavigationUrl("http://169.254.169.254/latest/meta-data/", {
				allowLoopback: true,
				allowLan: true,
			}),
		).toThrow(BrowserCdpError);
	});

	it("declares @nextain/naia-mcp dependency and naia-relay bin in package.json", async () => {
		const pkg = JSON.parse(
			await fs.readFile(path.join(BRIDGE_PKG_DIR, "package.json"), "utf8"),
		) as {
			bin?: Record<string, string>;
			dependencies?: Record<string, string>;
		};

		expect(pkg.bin?.["naia-relay"]).toBe("./bin/naia-relay.mjs");
		expect(pkg.dependencies?.["@nextain/naia-mcp"]).toBeTruthy();
	});

	it("spawns bin/naia-relay.mjs --print-ready-json and serves /health cleanly", async () => {
		const relayBin = path.join(BRIDGE_PKG_DIR, "bin", "naia-relay.mjs");
		const child = spawn(
			process.execPath,
			[relayBin, "--host", "127.0.0.1", "--port", "0", "--print-ready-json"],
			{ stdio: ["pipe", "pipe", "pipe"] },
		);

		try {
			const ready = await new Promise<{ type: string; host: string; port: number; url: string }>(
				(resolve, reject) => {
					let stdout = "";
					let stderr = "";
					const timer = setTimeout(() => {
						reject(new Error(`naia-relay timed out. stdout=${stdout} stderr=${stderr}`));
					}, 8_000);

					child.stdout.setEncoding("utf8");
					child.stderr.setEncoding("utf8");
					child.stdout.on("data", (chunk: string) => {
						stdout += chunk;
						const nl = stdout.indexOf("\n");
						if (nl >= 0) {
							clearTimeout(timer);
							try {
								resolve(JSON.parse(stdout.slice(0, nl).trim()));
							} catch (err) {
								reject(err);
							}
						}
					});
					child.stderr.on("data", (chunk: string) => {
						stderr += chunk;
					});
					child.on("exit", (code) => {
						clearTimeout(timer);
						reject(new Error(`naia-relay exited early (${String(code)}): ${stderr}`));
					});
				},
			);

			expect(ready.type).toBe("ready");
			expect(ready.host).toBe("127.0.0.1");
			expect(ready.port).toBeGreaterThan(0);

			const res = await fetch(`http://127.0.0.1:${ready.port}/health`);
			expect(res.status).toBe(200);
			const body = (await res.json()) as { ok?: boolean };
			expect(body.ok).toBe(true);
		} finally {
			child.stdin.end();
			await new Promise<void>((resolve) => {
				const timer = setTimeout(() => {
					child.kill("SIGKILL");
					resolve();
				}, 3_000);
				child.once("exit", () => {
					clearTimeout(timer);
					resolve();
				});
			});
		}
	});
});
