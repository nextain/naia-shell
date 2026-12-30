import { spawn } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { createFileMemoryStore, createTurnMemoryHooks } from "../src/index.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PKG_ROOT = path.resolve(__dirname, "..");
const REPO_ROOT = path.resolve(PKG_ROOT, "../..");
const CLI_ENTRY = path.resolve(PKG_ROOT, "bin/naia-bridge.mjs");

interface ReadyPayload {
	type: string;
	host: string;
	port: number;
	pairingCode: string;
	bridgeId?: string;
}

function spawnBridgeCli(args: string[]): {
	child: ReturnType<typeof spawn>;
	ready: Promise<ReadyPayload>;
	stop: () => Promise<void>;
} {
	const child = spawn(process.execPath, [CLI_ENTRY, ...args], {
		stdio: ["pipe", "pipe", "pipe"],
	});

	let stderr = "";
	child.stderr?.setEncoding("utf8");
	child.stderr?.on("data", (chunk: string) => {
		stderr += chunk;
	});

	const ready = new Promise<ReadyPayload>((resolve, reject) => {
		let stdout = "";
		const timer = setTimeout(() => {
			reject(new Error(`Timed out waiting for naia-bridge ready JSON. stderr=${stderr}`));
		}, 15_000);

		child.stdout?.setEncoding("utf8");
		child.stdout?.on("data", (chunk: string) => {
			stdout += chunk;
			const newlineIdx = stdout.indexOf("\n");
			if (newlineIdx >= 0) {
				const line = stdout.slice(0, newlineIdx).trim();
				clearTimeout(timer);
				try {
					resolve(JSON.parse(line) as ReadyPayload);
				} catch (err) {
					reject(new Error(`Invalid ready JSON "${line}": ${String(err)}`));
				}
			}
		});

		child.once("exit", (code) => {
			clearTimeout(timer);
			reject(new Error(`naia-bridge exited early (code=${code}). stderr=${stderr}`));
		});
	});

	const stop = async () => {
		if (child.exitCode !== null) return;
		await new Promise<void>((resolve) => {
			const forceTimer = setTimeout(() => {
				try {
					child.kill("SIGKILL");
				} catch {
					// ignore
				}
				resolve();
			}, 5_000);
			child.once("exit", () => {
				clearTimeout(forceTimer);
				resolve();
			});
			child.stdin?.end();
		});
	};

	return { child, ready, stop };
}

describe("BG-C9 CLI default leaseManager & turnHooks wiring + R3-H1 public package manifests", () => {
	const cleanups: Array<() => Promise<void>> = [];

	afterEach(async () => {
		while (cleanups.length > 0) {
			const fn = cleanups.pop();
			if (fn) {
				await fn().catch(() => {});
			}
		}
	});

	it("injects default LeaseManager (--state-dir/lease.json 0o600) in bin/naia-bridge.mjs so /v1/lease/* returns 200 instead of 503", async () => {
		const stateDir = await fs.mkdtemp(path.join(os.tmpdir(), "naia-bridge-cli-lease-"));
		cleanups.push(() => fs.rm(stateDir, { recursive: true, force: true }));

		const proc = spawnBridgeCli([
			"--host",
			"127.0.0.1",
			"--port",
			"0",
			"--state-dir",
			stateDir,
			"--print-ready-json",
		]);
		cleanups.push(proc.stop);

		const ready = await proc.ready;
		expect(ready.type).toBe("ready");
		expect(ready.port).toBeGreaterThan(0);

		const baseUrl = `http://${ready.host}:${ready.port}`;

		// Pair to obtain Bearer token
		const pairRes = await fetch(`${baseUrl}/v1/pair/exchange`, {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ code: ready.pairingCode }),
		});
		expect(pairRes.status).toBe(200);
		const pairData = (await pairRes.json()) as { token: string };
		const authHeaders = {
			Authorization: `Bearer ${pairData.token}`,
			"Content-Type": "application/json",
		};

		// GET /v1/lease must return 200 (not 503 lease_not_configured)
		const initialLease = await fetch(`${baseUrl}/v1/lease?ownerId=cli-owner`, {
			headers: authHeaders,
		});
		expect(initialLease.status).toBe(200);

		// POST /v1/lease/acquire persists --state-dir/lease.json with 0o600
		const acqRes = await fetch(`${baseUrl}/v1/lease/acquire`, {
			method: "POST",
			headers: authHeaders,
			body: JSON.stringify({ ownerId: "cli-owner", role: "local" }),
		});
		expect(acqRes.status).toBe(200);
		const acqJson = (await acqRes.json()) as { acquired: boolean; mode: string };
		expect(acqJson.acquired).toBe(true);
		expect(acqJson.mode).toBe("active");

		const leasePath = path.join(stateDir, "lease.json");
		const leaseStat = await fs.stat(leasePath);
		expect(leaseStat.mode & 0o777).toBe(0o600);

		// POST /v1/lease/renew & /v1/lease/release
		const renewRes = await fetch(`${baseUrl}/v1/lease/renew`, {
			method: "POST",
			headers: authHeaders,
			body: JSON.stringify({ ownerId: "cli-owner" }),
		});
		expect(renewRes.status).toBe(200);
		expect(((await renewRes.json()) as { renewed: boolean }).renewed).toBe(true);

		const relRes = await fetch(`${baseUrl}/v1/lease/release`, {
			method: "POST",
			headers: authHeaders,
			body: JSON.stringify({ ownerId: "cli-owner" }),
		});
		expect(relRes.status).toBe(200);
		expect(((await relRes.json()) as { released: boolean }).released).toBe(true);
	});

	it("R18 Fable NB1: serves persistent non-'local' bridgeId matching identity.json in --no-relay --print-ready-json sidecar mode", async () => {
		const stateDir = await fs.mkdtemp(path.join(os.tmpdir(), "naia-bridge-cli-sidecar-id-"));
		cleanups.push(() => fs.rm(stateDir, { recursive: true, force: true }));

		const proc = spawnBridgeCli([
			"--host",
			"127.0.0.1",
			"--port",
			"0",
			"--state-dir",
			stateDir,
			"--no-relay",
			"--print-ready-json",
		]);
		cleanups.push(proc.stop);

		const ready = await proc.ready;
		expect(ready.type).toBe("ready");
		expect(ready.port).toBeGreaterThan(0);

		const identityRaw = JSON.parse(
			await fs.readFile(path.join(stateDir, "identity.json"), "utf8"),
		) as { bridgeId: string };
		expect(typeof identityRaw.bridgeId).toBe("string");
		expect(identityRaw.bridgeId.length).toBeGreaterThan(0);
		expect(identityRaw.bridgeId).not.toBe("local");
		expect(ready.bridgeId).toBe(identityRaw.bridgeId);

		const baseUrl = `http://${ready.host}:${ready.port}`;
		const pairRes = await fetch(`${baseUrl}/v1/pair/exchange`, {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ code: ready.pairingCode }),
		});
		expect(pairRes.status).toBe(200);
		const { token } = (await pairRes.json()) as { token: string };
		const authHeaders = { Authorization: `Bearer ${token}` };

		const metaRes = await fetch(`${baseUrl}/v1/master-state/meta`, {
			headers: authHeaders,
		});
		expect(metaRes.status).toBe(200);
		const metaJson = (await metaRes.json()) as { bridgeId: string };
		expect(metaJson.bridgeId).toBe(identityRaw.bridgeId);
		expect(metaJson.bridgeId).not.toBe("local");

		const snapRes = await fetch(`${baseUrl}/v1/master-state/snapshot?domains=settings`, {
			headers: authHeaders,
		});
		expect(snapRes.status).toBe(200);
		const snapJson = (await snapRes.json()) as { bridgeId: string };
		expect(snapJson.bridgeId).toBe(identityRaw.bridgeId);
		expect(snapJson.bridgeId).not.toBe("local");
	});

	it("persists TurnMemoryHooks via file-backed memory store under --state-dir/memory with 0o600 and secret masking", async () => {
		const stateDir = await fs.mkdtemp(path.join(os.tmpdir(), "naia-bridge-cli-hooks-"));
		cleanups.push(() => fs.rm(stateDir, { recursive: true, force: true }));

		const store = createFileMemoryStore({ stateDir });
		const hooks = createTurnMemoryHooks({ memoryStore: store });

		const fakeSecret = `${"sk"}-testSecretToken987654321`;
		const saved = await hooks.afterTurn({
			userText: "결정: 배포 포트는 3940 으로 유지",
			assistantText: `약속: 비밀키 ${fakeSecret} 은 마스킹 처리합니다.`,
		});
		expect(saved).not.toBeNull();
		expect(saved?.content).toContain("[REDACTED]");
		expect(saved?.content).not.toContain("testSecretToken");

		const memFile = path.join(stateDir, "memory", "personal.json");
		const stat = await fs.stat(memFile);
		expect(stat.mode & 0o777).toBe(0o600);

		const before = await hooks.beforeTurn({
			messages: [{ role: "user", content: "배포 포트 3940 결정 알려줘" }],
		});
		expect(before.injectedBlock).toContain("[naia-memory]");
		expect(before.injectedBlock).toContain("3940");
		expect(before.messages[0]?.role).toBe("system");
	});

	it("publishes @nextain/naia-bridge and @nextain/naia-mcp with public npm metadata (private: false, files, bin, exports)", async () => {
		const bridgePkg = JSON.parse(
			await fs.readFile(path.join(REPO_ROOT, "packages/naia-bridge/package.json"), "utf8"),
		) as Record<string, unknown>;
		const mcpPkg = JSON.parse(
			await fs.readFile(path.join(REPO_ROOT, "packages/naia-mcp/package.json"), "utf8"),
		) as Record<string, unknown>;

		expect(bridgePkg.name).toBe("@nextain/naia-bridge");
		expect(bridgePkg.private).toBe(false);
		expect(bridgePkg.files).toEqual(expect.arrayContaining(["bin", "dist"]));
		expect((bridgePkg.bin as Record<string, string>)["naia-bridge"]).toBe("./bin/naia-bridge.mjs");
		expect((bridgePkg.publishConfig as Record<string, string>)?.access).toBe("public");

		expect(mcpPkg.name).toBe("@nextain/naia-mcp");
		expect(mcpPkg.private).toBe(false);
		expect(mcpPkg.files).toEqual(expect.arrayContaining(["bin", "dist"]));
		expect((mcpPkg.bin as Record<string, string>)["naia-mcp"]).toBe("./bin/naia-mcp.mjs");
		expect((mcpPkg.exports as Record<string, unknown>)["./bin/naia-mcp.mjs"]).toBe(
			"./bin/naia-mcp.mjs",
		);
		expect((mcpPkg.publishConfig as Record<string, string>)?.access).toBe("public");
	});
});
