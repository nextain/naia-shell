import { spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import {
	generateBridgeIdentity,
	hashPairingCode,
	loadAccountBinding,
	sanitizeAccountDeviceName,
	saveAccountBinding,
	signBridgeChallenge,
} from "../src/index.js";
import {
	createAccountRequestVerifier,
	extractVerifiedAccountId,
} from "../src/relay-account-auth.js";
// @ts-expect-error ESM bin script without .d.ts
import { parseRelayArgs } from "../bin/naia-relay.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const BRIDGE_PKG_DIR = path.resolve(__dirname, "..");
const RELAY_BIN = path.join(BRIDGE_PKG_DIR, "bin", "naia-relay.mjs");

interface SpawnedRelay {
	child: ChildProcess;
	host: string;
	port: number;
	url: string;
	httpBaseUrl: string;
	getLogs: () => { stdout: string; stderr: string };
	stop: () => Promise<void>;
}

const cleanups: Array<() => Promise<void>> = [];

afterEach(async () => {
	while (cleanups.length > 0) {
		const fn = cleanups.pop();
		if (fn) {
			await fn().catch(() => {});
		}
	}
});

async function makeTempDir(prefix: string): Promise<string> {
	const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
	cleanups.push(async () => {
		await fs.rm(dir, { recursive: true, force: true });
	});
	return dir;
}

async function spawnRelay(
	args: string[],
	envOverrides: Record<string, string | undefined> = {},
): Promise<SpawnedRelay> {
	const env: NodeJS.ProcessEnv = { ...process.env };
	delete env.NAIA_RELAY_ACCOUNT_VERIFY_URL;
	delete env.NAIA_RELAY_PUBLIC_URL;
	delete env.NAIA_RELAY_EPOCH_STORE_FILE;
	for (const [k, v] of Object.entries(envOverrides)) {
		if (v === undefined) {
			delete env[k];
		} else {
			env[k] = v;
		}
	}

	const child = spawn(
		process.execPath,
		[RELAY_BIN, "--host", "127.0.0.1", "--port", "0", "--print-ready-json", ...args],
		{ stdio: ["pipe", "pipe", "pipe"], env },
	);

	let stdout = "";
	let stderr = "";

	const stop = async () => {
		if (child.exitCode !== null) return;
		try {
			child.stdin?.end();
		} catch {
			// ignore
		}
		await new Promise<void>((resolve) => {
			const timer = setTimeout(() => {
				try {
					child.kill("SIGKILL");
				} catch {
					// ignore
				}
				resolve();
			}, 3_000);
			child.once("exit", () => {
				clearTimeout(timer);
				resolve();
			});
		});
	};

	cleanups.push(stop);

	const ready = await new Promise<{ type: string; host: string; port: number; url: string }>(
		(resolve, reject) => {
			const timer = setTimeout(() => {
				reject(new Error(`naia-relay ready timeout. stdout=${stdout} stderr=${stderr}`));
			}, 8_000);

			child.stdout?.setEncoding("utf8");
			child.stderr?.setEncoding("utf8");
			child.stdout?.on("data", (chunk: string) => {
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
			child.stderr?.on("data", (chunk: string) => {
				stderr += chunk;
			});
			child.once("exit", (code) => {
				clearTimeout(timer);
				reject(new Error(`naia-relay exited early (${String(code)}): ${stderr}`));
			});
		},
	);

	return {
		child,
		host: ready.host,
		port: ready.port,
		url: ready.url,
		httpBaseUrl: `http://${ready.host}:${ready.port}`,
		getLogs: () => ({ stdout, stderr }),
		stop,
	};
}

async function spawnRelayExpectFailure(
	args: string[],
	envOverrides: Record<string, string | undefined> = {},
): Promise<{ exitCode: number | null; stderr: string }> {
	const env: NodeJS.ProcessEnv = { ...process.env };
	delete env.NAIA_RELAY_ACCOUNT_VERIFY_URL;
	delete env.NAIA_RELAY_PUBLIC_URL;
	delete env.NAIA_RELAY_EPOCH_STORE_FILE;
	for (const [k, v] of Object.entries(envOverrides)) {
		if (v === undefined) delete env[k];
		else env[k] = v;
	}

	const child = spawn(
		process.execPath,
		[RELAY_BIN, "--host", "127.0.0.1", "--port", "0", ...args],
		{ stdio: ["pipe", "pipe", "pipe"], env },
	);

	let stderr = "";
	child.stderr?.setEncoding("utf8");
	child.stderr?.on("data", (chunk: string) => {
		stderr += chunk;
	});

	const exitCode = await new Promise<number | null>((resolve, reject) => {
		const timer = setTimeout(() => {
			child.kill("SIGKILL");
			reject(new Error(`Expected naia-relay to exit non-zero, but it kept running. stderr=${stderr}`));
		}, 5_000);
		child.once("exit", (code) => {
			clearTimeout(timer);
			resolve(code);
		});
	});

	return { exitCode, stderr };
}

async function until(fn: () => boolean, timeoutMs = 4_000): Promise<void> {
	const deadline = Date.now() + timeoutMs;
	while (Date.now() < deadline && !fn()) {
		await new Promise((r) => setTimeout(r, 15));
	}
	expect(fn()).toBe(true);
}

async function registerBridgeOverWs(params: {
	relayWsUrl: string;
	accountId?: string;
	accountToken?: string;
	role: "master" | "standby";
}): Promise<{
	ws: WebSocket;
	bridgeId: string;
	registeredFrame: Record<string, unknown>;
}> {
	const identity = generateBridgeIdentity();
	const ws = new WebSocket(`${params.relayWsUrl}/relay/bridge?bridgeId=${identity.bridgeId}`);
	cleanups.push(async () => {
		if (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING) {
			ws.close();
		}
	});
	const frames: Array<Record<string, unknown>> = [];
	ws.addEventListener("message", (event) => {
		frames.push(JSON.parse(String(event.data)) as Record<string, unknown>);
	});

	await until(() => frames.some((f) => f.type === "bridge_challenge"));
	const challengeIdx = frames.findIndex((f) => f.type === "bridge_challenge");
	const challenge = frames.splice(challengeIdx, 1)[0] as { nonce: string; ts: number };

	ws.send(
		JSON.stringify({
			type: "bridge_register",
			bridgeId: identity.bridgeId,
			pairingCodeHash: hashPairingCode("123456"),
			protocolVersion: 1,
			publicKey: identity.publicKey,
			signatureAlg: identity.alg,
			nonce: challenge.nonce,
			ts: challenge.ts,
			signature: signBridgeChallenge(
				identity.privateKeyPem,
				identity.bridgeId,
				challenge.nonce,
				challenge.ts,
			),
			...(params.accountToken !== undefined
				? { accountToken: params.accountToken }
				: { accountId: params.accountId }),
			role: params.role,
			deviceName: `test-${params.role}`,
			platform: "linux",
		}),
	);

	await until(() => frames.some((f) => f.type === "bridge_registered"));
	const regIdx = frames.findIndex((f) => f.type === "bridge_registered");
	const registeredFrame = frames.splice(regIdx, 1)[0];
	return { ws, bridgeId: identity.bridgeId, registeredFrame };
}

describe("naia-relay CLI account auth, public URL, and durable epoch store", () => {
	describe("CLI arg and env validation", () => {
		it("accepts valid --account-verify-url, --public-relay-url, and --epoch-store-file via CLI and env fallback", () => {
			const parsedHttps = parseRelayArgs(
				[
					"--account-verify-url",
					"https://api-dev.naia.land/v1/auth/me",
					"--public-relay-url",
					"wss://relay-dev.naia.land/",
					"--epoch-store-file",
					"/tmp/naia-relay-epochs.json",
				],
				{},
			);
			expect(parsedHttps.accountVerifyUrl).toBe("https://api-dev.naia.land/v1/auth/me");
			expect(parsedHttps.publicRelayUrl).toBe("wss://relay-dev.naia.land");
			expect(parsedHttps.epochStoreFile).toBe(path.resolve("/tmp/naia-relay-epochs.json"));

			// Loopback http:// and ws:// are allowed
			for (const host of ["127.0.0.1:8080", "localhost:8080", "[::1]:8080"]) {
				const parsedLoopback = parseRelayArgs(
					[
						"--account-verify-url",
						`http://${host}/v1/auth/me`,
						"--public-relay-url",
						`ws://${host}`,
					],
					{},
				);
				expect(parsedLoopback.accountVerifyUrl).toBe(`http://${host}/v1/auth/me`);
				expect(parsedLoopback.publicRelayUrl).toBe(`ws://${host}`);
			}

			// Env fallback works when CLI flags are omitted
			const fromEnv = parseRelayArgs([], {
				NAIA_RELAY_ACCOUNT_VERIFY_URL: "https://api-dev.naia.land/v1/auth/me",
				NAIA_RELAY_PUBLIC_URL: "wss://relay-dev.naia.land",
				NAIA_RELAY_EPOCH_STORE_FILE: "/tmp/env-epochs.json",
			});
			expect(fromEnv.accountVerifyUrl).toBe("https://api-dev.naia.land/v1/auth/me");
			expect(fromEnv.publicRelayUrl).toBe("wss://relay-dev.naia.land");
			expect(fromEnv.epochStoreFile).toBe(path.resolve("/tmp/env-epochs.json"));

			// CLI flags override env vars
			const overridden = parseRelayArgs(
				[
					"--account-verify-url",
					"http://127.0.0.1:9001/me",
					"--public-relay-url",
					"ws://127.0.0.1:3941",
				],
				{
					NAIA_RELAY_ACCOUNT_VERIFY_URL: "https://api-dev.naia.land/v1/auth/me",
					NAIA_RELAY_PUBLIC_URL: "wss://relay-dev.naia.land",
				},
			);
			expect(overridden.accountVerifyUrl).toBe("http://127.0.0.1:9001/me");
			expect(overridden.publicRelayUrl).toBe("ws://127.0.0.1:3941");

			// Optional by default
			const defaults = parseRelayArgs([], {});
			expect(defaults.accountVerifyUrl).toBeUndefined();
			expect(defaults.publicRelayUrl).toBeUndefined();
			expect(defaults.epochStoreFile).toBeUndefined();
		});

		it("rejects invalid or unsafe --account-verify-url and --public-relay-url fail-closed", () => {
			const badVerifyUrls = [
				"",
				"not-a-url",
				"http://api-dev.naia.land/v1/auth/me",
				"http://10.0.0.5:8080/v1/auth/me",
				"http://127.0.0.1.evil.com/v1/auth/me",
				"http://localhost.evil.com/v1/auth/me",
				"https://user:pass@api-dev.naia.land/v1/auth/me",
				"https://api-dev.naia.land/v1/auth/me#frag",
				"ws://127.0.0.1:8080/v1/auth/me",
				"file:///etc/passwd",
			];
			for (const bad of badVerifyUrls) {
				expect(() => parseRelayArgs(["--account-verify-url", bad], {})).toThrow();
				if (bad.trim().length > 0) {
					expect(() =>
						parseRelayArgs([], { NAIA_RELAY_ACCOUNT_VERIFY_URL: bad }),
					).toThrow();
				}
			}

			const badPublicUrls = [
				"",
				"not-a-url",
				"ws://relay-dev.naia.land",
				"ws://10.0.0.5:3941",
				"ws://127.0.0.1.evil.com:3941",
				"https://relay-dev.naia.land",
				"http://127.0.0.1:3941",
				"wss://user:pass@relay-dev.naia.land",
				"wss://relay-dev.naia.land#frag",
				"wss://relay-dev.naia.land?token=abc",
			];
			for (const bad of badPublicUrls) {
				expect(() => parseRelayArgs(["--public-relay-url", bad], {})).toThrow();
				if (bad.trim().length > 0) {
					expect(() => parseRelayArgs([], { NAIA_RELAY_PUBLIC_URL: bad })).toThrow();
				}
			}

			// Missing flag values fail closed
			expect(() => parseRelayArgs(["--account-verify-url"], {})).toThrow();
			expect(() => parseRelayArgs(["--public-relay-url"], {})).toThrow();
			expect(() => parseRelayArgs(["--epoch-store-file"], {})).toThrow();
			expect(() => parseRelayArgs(["--epoch-store-file", "   "], {})).toThrow();
		});

		it("exits non-zero on startup when spawned with invalid --account-verify-url or --public-relay-url", async () => {
			const res1 = await spawnRelayExpectFailure([
				"--account-verify-url",
				"http://remote.example.com/v1/auth/me",
			]);
			expect(res1.exitCode).not.toBe(0);
			expect(res1.stderr).not.toMatch(/Unknown argument/i);
			expect(res1.stderr).toMatch(/https|loopback/i);

			const res2 = await spawnRelayExpectFailure([
				"--public-relay-url",
				"ws://remote.example.com",
			]);
			expect(res2.exitCode).not.toBe(0);
			expect(res2.stderr).not.toMatch(/Unknown argument/i);
			expect(res2.stderr).toMatch(/wss|loopback/i);
		});
	});

	describe("/health and backwards compatibility", () => {
		it("reports accountAuthConfigured=false without leaking URLs and keeps /v1/account/master-bridge 401 when omitted", async () => {
			const relay = await spawnRelay([]);

			for (const healthPath of ["/health", "/relay/health"]) {
				const res = await fetch(`${relay.httpBaseUrl}${healthPath}`);
				expect(res.status).toBe(200);
				const body = (await res.json()) as Record<string, unknown>;
				expect(body.ok).toBe(true);
				expect(body.service).toBe("naia-relay");
				expect(body.accountAuthConfigured).toBe(false);
			}

			const unauth = await fetch(`${relay.httpBaseUrl}/v1/account/master-bridge`, {
				headers: { Authorization: "Bearer some-token" },
			});
			expect(unauth.status).toBe(401);
			const unauthBody = (await unauth.json()) as { error?: string; message?: string };
			expect(unauthBody.error).toBe("unauthorized");
			expect(unauthBody.message).toMatch(/not configured/i);
		});
	});

	describe("end-to-end spawned naia-relay with mock loopback account verifier", () => {
		it("enforces local Bearer guard, forwards only Authorization, accepts id/user_id/accountId, and fails closed on upstream errors, redirects, bad JSON, and timeout", async () => {
			let upstreamHits = 0;
			let redirectTargetHits = 0;
			let lastSeenHeaders: http.IncomingHttpHeaders = {};

			const mockVerifier = http.createServer((req, res) => {
				if (req.url === "/redirect-target") {
					redirectTargetHits += 1;
					res.writeHead(200, { "Content-Type": "application/json" });
					res.end(JSON.stringify({ id: "should-never-reach" }));
					return;
				}
				if (req.url !== "/v1/auth/me") {
					res.writeHead(404);
					res.end();
					return;
				}

				upstreamHits += 1;
				lastSeenHeaders = { ...req.headers };
				const auth = req.headers.authorization ?? "";

				if (auth === "Bearer tok-id") {
					res.writeHead(200, { "Content-Type": "application/json" });
					res.end(JSON.stringify({ id: "acc-from-id" }));
					return;
				}
				if (auth === "Bearer tok-user-id") {
					res.writeHead(200, { "Content-Type": "application/json" });
					res.end(JSON.stringify({ user_id: "acc-from-user-id" }));
					return;
				}
				if (auth === "Bearer tok-account-id") {
					res.writeHead(200, { "Content-Type": "application/json" });
					res.end(JSON.stringify({ accountId: "acc-from-accountId" }));
					return;
				}
				if (auth === "Bearer tok-trimmed") {
					res.writeHead(200, { "Content-Type": "application/json" });
					res.end(JSON.stringify({ id: "  acc-trimmed  " }));
					return;
				}
				if (auth === "Bearer tok-401") {
					res.writeHead(401, { "Content-Type": "application/json" });
					res.end(JSON.stringify({ error: "unauthorized" }));
					return;
				}
				if (auth === "Bearer tok-500") {
					res.writeHead(500, { "Content-Type": "application/json" });
					res.end(JSON.stringify({ error: "internal" }));
					return;
				}
				if (auth === "Bearer tok-201") {
					res.writeHead(201, { "Content-Type": "application/json" });
					res.end(JSON.stringify({ id: "acc-non-200" }));
					return;
				}
				if (auth === "Bearer tok-redirect") {
					res.writeHead(302, { Location: "/redirect-target" });
					res.end();
					return;
				}
				if (auth === "Bearer tok-bad-json") {
					res.writeHead(200, { "Content-Type": "application/json" });
					res.end("{not-valid-json");
					return;
				}
				if (auth === "Bearer tok-empty-id") {
					res.writeHead(200, { "Content-Type": "application/json" });
					res.end(JSON.stringify({ id: "   " }));
					return;
				}
				if (auth === "Bearer tok-whitespace-id") {
					res.writeHead(200, { "Content-Type": "application/json" });
					res.end(JSON.stringify({ id: "acc with space" }));
					return;
				}
				if (auth === "Bearer tok-long-id") {
					res.writeHead(200, { "Content-Type": "application/json" });
					res.end(JSON.stringify({ id: "a".repeat(129) }));
					return;
				}
				if (auth === "Bearer tok-nonstring-id") {
					res.writeHead(200, { "Content-Type": "application/json" });
					res.end(JSON.stringify({ id: 12345 }));
					return;
				}
				if (auth === "Bearer tok-timeout") {
					// Intentionally hang past 5s verifier timeout
					const timer = setTimeout(() => {
						if (!res.writableEnded) {
							res.writeHead(200, { "Content-Type": "application/json" });
							res.end(JSON.stringify({ id: "too-late" }));
						}
					}, 10_000);
					timer.unref();
					req.on("close", () => clearTimeout(timer));
					return;
				}

				res.writeHead(401);
				res.end();
			});

			await new Promise<void>((resolve) => mockVerifier.listen(0, "127.0.0.1", resolve));
			cleanups.push(() => new Promise<void>((resolve) => mockVerifier.close(() => resolve())));
			const addr = mockVerifier.address();
			if (!addr || typeof addr === "string") throw new Error("Failed to bind mock verifier");
			const verifyUrl = `http://127.0.0.1:${addr.port}/v1/auth/me`;

			const relay = await spawnRelay([
				"--account-verify-url",
				verifyUrl,
				"--public-relay-url",
				"wss://relay-dev.naia.land",
			]);

			// /health & /relay/health report accountAuthConfigured=true without leaking verifyUrl
			for (const healthPath of ["/health", "/relay/health"]) {
				const hRes = await fetch(`${relay.httpBaseUrl}${healthPath}`);
				expect(hRes.status).toBe(200);
				const rawText = await hRes.text();
				expect(rawText).not.toContain(verifyUrl);
				expect(rawText).not.toContain("/v1/auth/me");
				const hBody = JSON.parse(rawText) as Record<string, unknown>;
				expect(hBody.ok).toBe(true);
				expect(hBody.accountAuthConfigured).toBe(true);
			}

			// 1. Missing or non-Bearer Authorization headers rejected locally (upstreamHits === 0)
			const badAuthHeaders: Array<Record<string, string>> = [
				{},
				{ Authorization: "Basic dXNlcjpwYXNz" },
				{ Authorization: "Token abc123" },
				{ Authorization: "Bearer" },
				{ Authorization: "Bearer " },
				{ Authorization: "Bearer two parts" },
				{ Authorization: `Bearer ${"x".repeat(5000)}` },
			];
			for (const headers of badAuthHeaders) {
				const r = await fetch(`${relay.httpBaseUrl}/v1/account/master-bridge`, { headers });
				expect(r.status).toBe(401);
			}
			expect(upstreamHits).toBe(0);

			// 2. Valid Bearer tokens with id, user_id, accountId, and trimmed id
			const validCases: Array<[string, string]> = [
				["tok-id", "acc-from-id"],
				["tok-user-id", "acc-from-user-id"],
				["tok-account-id", "acc-from-accountId"],
				["tok-trimmed", "acc-trimmed"],
			];
			for (const [token, expectedAccountId] of validCases) {
				const r = await fetch(`${relay.httpBaseUrl}/v1/account/master-bridge`, {
					headers: {
						Authorization: `Bearer ${token}`,
						Cookie: "session=secret-cookie",
						"X-Caller-Only": "do-not-forward",
					},
				});
				expect(r.status).toBe(200);
				const body = (await r.json()) as { accountId: string; relayUrl: string };
				expect(body.accountId).toBe(expectedAccountId);
				expect(body.relayUrl).toBe("wss://relay-dev.naia.land");
				// Verify ONLY Authorization was forwarded from caller headers
				expect(lastSeenHeaders.authorization).toBe(`Bearer ${token}`);
				expect(lastSeenHeaders.cookie).toBeUndefined();
				expect(lastSeenHeaders["x-caller-only"]).toBeUndefined();
			}

			// 3. Upstream error / redirect / malformed JSON / invalid accountId -> 401 fail-closed
			const failTokens = [
				"tok-401",
				"tok-500",
				"tok-201",
				"tok-redirect",
				"tok-bad-json",
				"tok-empty-id",
				"tok-whitespace-id",
				"tok-long-id",
				"tok-nonstring-id",
			];
			for (const token of failTokens) {
				const r = await fetch(`${relay.httpBaseUrl}/v1/account/master-bridge`, {
					headers: { Authorization: `Bearer ${token}` },
				});
				expect(r.status).toBe(401);
			}
			expect(redirectTargetHits).toBe(0);

			// 4. Upstream timeout (>5s) -> 401 fail-closed
			const timeoutStart = Date.now();
			const timeoutRes = await fetch(`${relay.httpBaseUrl}/v1/account/master-bridge`, {
				headers: { Authorization: "Bearer tok-timeout" },
			});
			const elapsedMs = Date.now() - timeoutStart;
			expect(timeoutRes.status).toBe(401);
			expect(elapsedMs).toBeGreaterThanOrEqual(4_500);
			expect(elapsedMs).toBeLessThan(8_500);

			// 5. Never log Bearer tokens to stdout or stderr
			const logs = relay.getLogs();
			expect(logs.stdout + logs.stderr).not.toContain("tok-id");
			expect(logs.stdout + logs.stderr).not.toContain("tok-timeout");
			expect(logs.stdout + logs.stderr).not.toContain("tok-401");
		}, 20_000);
	});

	describe("durable --epoch-store-file across naia-relay restarts", () => {
		it("persists monotonic master epochs across restart (1 -> 2 -> restart -> >=2 -> promote 3) with 0600 file mode", async () => {
			const tmpDir = await makeTempDir("naia-relay-epoch-");
			const epochStoreFile = path.join(tmpDir, "epochs.json");

			const mockVerifier = http.createServer((req, res) => {
				if (req.url === "/v1/auth/me" && req.headers.authorization === "Bearer durable-tok") {
					res.writeHead(200, { "Content-Type": "application/json" });
					res.end(JSON.stringify({ id: "acc-durable-1" }));
					return;
				}
				res.writeHead(401);
				res.end();
			});
			await new Promise<void>((resolve) => mockVerifier.listen(0, "127.0.0.1", resolve));
			cleanups.push(() => new Promise<void>((resolve) => mockVerifier.close(() => resolve())));
			const addr = mockVerifier.address();
			if (!addr || typeof addr === "string") throw new Error("Failed to bind mock verifier");
			const verifyUrl = `http://127.0.0.1:${addr.port}/v1/auth/me`;

			// Run #1
			const relay1 = await spawnRelay([
				"--account-verify-url",
				verifyUrl,
				"--public-relay-url",
				"wss://relay-dev.naia.land",
				"--epoch-store-file",
				epochStoreFile,
			]);

			const bridgeA = await registerBridgeOverWs({
				relayWsUrl: relay1.url,
				accountToken: "durable-tok",
				role: "master",
			});
			expect(bridgeA.registeredFrame.masterEpoch).toBe(1);

			const bridgeB = await registerBridgeOverWs({
				relayWsUrl: relay1.url,
				accountToken: "durable-tok",
				role: "standby",
			});

			const promote1 = await fetch(`${relay1.httpBaseUrl}/v1/account/master-bridge/promote`, {
				method: "POST",
				headers: {
					Authorization: "Bearer durable-tok",
					"Content-Type": "application/json",
				},
				body: JSON.stringify({ bridgeId: bridgeB.bridgeId }),
			});
			expect(promote1.status).toBe(200);
			const p1Body = (await promote1.json()) as { masterEpoch: number; masterBridgeId: string };
			expect(p1Body.masterEpoch).toBe(2);
			expect(p1Body.masterBridgeId).toBe(bridgeB.bridgeId);

			// Verify durable file exists with mode 0600
			const stat = await fs.stat(epochStoreFile);
			expect(stat.mode & 0o777).toBe(0o600);

			// Stop relay #1
			bridgeA.ws.close();
			bridgeB.ws.close();
			await relay1.stop();

			// Run #2 using the same --epoch-store-file (via env var to also test env wiring)
			const relay2 = await spawnRelay([], {
				NAIA_RELAY_ACCOUNT_VERIFY_URL: verifyUrl,
				NAIA_RELAY_PUBLIC_URL: "wss://relay-dev.naia.land",
				NAIA_RELAY_EPOCH_STORE_FILE: epochStoreFile,
			});

			const snapAfterRestart = await fetch(`${relay2.httpBaseUrl}/v1/account/master-bridge`, {
				headers: { Authorization: "Bearer durable-tok" },
			});
			expect(snapAfterRestart.status).toBe(200);
			const snapBody = (await snapAfterRestart.json()) as {
				masterEpoch: number;
				relayUrl: string;
			};
			expect(snapBody.masterEpoch).toBeGreaterThanOrEqual(2);
			expect(snapBody.masterEpoch).toBe(2);
			expect(snapBody.relayUrl).toBe("wss://relay-dev.naia.land");

			// Register standby bridge C and promote -> must advance monotonically to epoch 3
			const bridgeC = await registerBridgeOverWs({
				relayWsUrl: relay2.url,
				accountToken: "durable-tok",
				role: "standby",
			});
			const promote2 = await fetch(`${relay2.httpBaseUrl}/v1/account/master-bridge/promote`, {
				method: "POST",
				headers: {
					Authorization: "Bearer durable-tok",
					"Content-Type": "application/json",
				},
				body: JSON.stringify({ bridgeId: bridgeC.bridgeId }),
			});
			expect(promote2.status).toBe(200);
			const p2Body = (await promote2.json()) as { masterEpoch: number; masterBridgeId: string };
			expect(p2Body.masterEpoch).toBe(3);
			expect(p2Body.masterBridgeId).toBe(bridgeC.bridgeId);
		}, 15_000);
	});

	describe("extractVerifiedAccountId envelope unwrapping and fail-closed guards", () => {
		it("unwraps Gateway { success: true, data: { id } } and nested data/user envelopes while preserving top-level precedence", () => {
			expect(
				extractVerifiedAccountId({
					success: true,
					data: {
						id: "uuid-live-dev-123",
						email: "user@example.com",
						displayName: "Dev User",
					},
				}),
			).toBe("uuid-live-dev-123");

			expect(extractVerifiedAccountId({ data: { user_id: "acct-data-uid" } })).toBe(
				"acct-data-uid",
			);
			expect(extractVerifiedAccountId({ data: { accountId: "acct-data-aid" } })).toBe(
				"acct-data-aid",
			);
			expect(extractVerifiedAccountId({ user: { id: "acct-user-id" } })).toBe("acct-user-id");
			expect(extractVerifiedAccountId({ user: { user_id: "acct-user-uid" } })).toBe(
				"acct-user-uid",
			);
			expect(extractVerifiedAccountId({ user: { accountId: "acct-user-aid" } })).toBe(
				"acct-user-aid",
			);

			// Top-level precedence preserved over nested data/user
			expect(
				extractVerifiedAccountId({
					id: "top-level-id",
					data: { id: "nested-data-id" },
					user: { id: "nested-user-id" },
				}),
			).toBe("top-level-id");

			// data takes precedence over user when top-level has no account ID
			expect(
				extractVerifiedAccountId({
					data: { id: "nested-data-id" },
					user: { id: "nested-user-id" },
				}),
			).toBe("nested-data-id");
		});

		it("fails closed on success=false, malformed nested shapes, invalid IDs, and inherited prototype properties", () => {
			expect(
				extractVerifiedAccountId({ success: false, data: { id: "should-reject" } }),
			).toBeNull();
			expect(extractVerifiedAccountId({ success: false, id: "should-reject" })).toBeNull();
			expect(extractVerifiedAccountId({ data: [] })).toBeNull();
			expect(extractVerifiedAccountId({ data: null })).toBeNull();
			expect(extractVerifiedAccountId({ data: "string" })).toBeNull();
			expect(extractVerifiedAccountId({ data: { id: 123 } })).toBeNull();
			expect(extractVerifiedAccountId({ data: { id: "   " } })).toBeNull();
			expect(extractVerifiedAccountId({ data: { id: "bad\nid" } })).toBeNull();
			expect(extractVerifiedAccountId({ user: { id: "bad id" } })).toBeNull();

			// Prototype-pollution / inherited property rejections
			const inheritedEnvelope = Object.create({ data: { id: "proto-id" } });
			expect(extractVerifiedAccountId(inheritedEnvelope)).toBeNull();
			const inheritedUser = Object.create({ user: { id: "proto-user-id" } });
			expect(extractVerifiedAccountId(inheritedUser)).toBeNull();
			const nestedProto = { data: Object.create({ id: "proto-nested-id" }) };
			expect(extractVerifiedAccountId(nestedProto)).toBeNull();
		});

		it("verifies wrapped Gateway /v1/auth/me envelopes in createAccountRequestVerifier and loopback naia-relay (GET + bridge_register) while rejecting success=false", async () => {
			const verifyDirect = createAccountRequestVerifier("https://api-dev.naia.land/v1/auth/me", {
				fetchImpl: async (_input, init) => {
					const auth = (init?.headers as Record<string, string> | undefined)?.authorization;
					if (auth === "Bearer tok-gw-ok") {
						return new Response(
							JSON.stringify({
								success: true,
								data: { id: "uuid-live-dev-123", email: "user@example.com" },
							}),
							{ status: 200, headers: { "Content-Type": "application/json" } },
						);
					}
					if (auth === "Bearer tok-gw-fail") {
						return new Response(
							JSON.stringify({
								success: false,
								data: { id: "should-reject" },
							}),
							{ status: 200, headers: { "Content-Type": "application/json" } },
						);
					}
					return new Response(null, { status: 401 });
				},
			});

			expect(
				await verifyDirect({
					headers: { authorization: "Bearer tok-gw-ok" },
				} as http.IncomingMessage),
			).toEqual({ accountId: "uuid-live-dev-123" });
			expect(
				await verifyDirect({
					headers: { authorization: "Bearer tok-gw-fail" },
				} as http.IncomingMessage),
			).toBeNull();

			const mockVerifier = http.createServer((req, res) => {
				if (req.url !== "/v1/auth/me") {
					res.writeHead(404);
					res.end();
					return;
				}
				const auth = req.headers.authorization ?? "";
				if (auth === "Bearer tok-gw-ok") {
					res.writeHead(200, { "Content-Type": "application/json" });
					res.end(
						JSON.stringify({
							success: true,
							data: { id: "uuid-live-dev-123", email: "user@example.com" },
						}),
					);
					return;
				}
				if (auth === "Bearer tok-gw-fail") {
					res.writeHead(200, { "Content-Type": "application/json" });
					res.end(
						JSON.stringify({
							success: false,
							data: { id: "should-reject" },
						}),
					);
					return;
				}
				res.writeHead(401);
				res.end();
			});

			await new Promise<void>((resolve) => mockVerifier.listen(0, "127.0.0.1", resolve));
			cleanups.push(() => new Promise<void>((resolve) => mockVerifier.close(() => resolve())));
			const addr = mockVerifier.address();
			if (!addr || typeof addr === "string") throw new Error("Failed to bind mock verifier");
			const verifyUrl = `http://127.0.0.1:${addr.port}/v1/auth/me`;

			const relay = await spawnRelay([
				"--account-verify-url",
				verifyUrl,
				"--public-relay-url",
				"wss://relay-dev.naia.land",
			]);

			// 1. bridge_register with accountToken verified via wrapped Gateway envelope
			const registered = await registerBridgeOverWs({
				relayWsUrl: relay.url,
				accountToken: "tok-gw-ok",
				role: "master",
			});
			expect(registered.registeredFrame.accountId).toBe("uuid-live-dev-123");
			expect(registered.registeredFrame.role).toBe("master");

			// 2. GET /v1/account/master-bridge returns 200 with unwrapped accountId and registered master
			const masterRes = await fetch(`${relay.httpBaseUrl}/v1/account/master-bridge`, {
				headers: { Authorization: "Bearer tok-gw-ok" },
			});
			expect(masterRes.status).toBe(200);
			const masterBody = (await masterRes.json()) as {
				accountId: string;
				masterBridgeId: string | null;
			};
			expect(masterBody.accountId).toBe("uuid-live-dev-123");
			expect(masterBody.masterBridgeId).toBe(registered.bridgeId);

			// 3. success=false envelope fails closed with 401 on relay
			const failRes = await fetch(`${relay.httpBaseUrl}/v1/account/master-bridge`, {
				headers: { Authorization: "Bearer tok-gw-fail" },
			});
			expect(failRes.status).toBe(401);
		}, 15_000);
	});

	describe("sanitizeAccountDeviceName and account-binding.json persistence", () => {
		const commaWinPath = ["C:", "Users", "Smith, Alice", "work"].join("\\");
		const parenWinPath = ["C:", "Users", "Alice (Work)", "projects"].join("\\");
		const braceWinPath = ["C:", "Users", "Team {EU}", "Alice Smith", "work"].join("\\");
		const quoteUnixPath = ["", "home", 'Team "HQ"', "Alice Smith", "work"].join("/");
		const escapedQuoteUnixPath = ["", "home", 'Team \\"HQ\\"', "Alice Smith", "work"].join("/");

		it("redacts embedded credentials and punctuation-containing sensitive OS paths, and falls back on bare sensitive paths", () => {
			expect(
				sanitizeAccountDeviceName(`Office ${commaWinPath}`, "safe-host"),
			).toBe("Office");
			expect(
				sanitizeAccountDeviceName(`Office ${parenWinPath}`, "safe-host"),
			).toBe("Office");
			expect(
				sanitizeAccountDeviceName('Office {"accountToken":"demo-value"}', "safe-host"),
			).toBe('Office {"accountToken":[REDACTED]}');
			expect(
				sanitizeAccountDeviceName("/Users/alice/.ssh/id_ed25519", "safe-host"),
			).toBe("safe-host");
			expect(
				sanitizeAccountDeviceName("Office authHeader: Basic demo-value", "safe-host"),
			).toBe("Office authHeader: [REDACTED]");
			expect(
				sanitizeAccountDeviceName("Office authorizationHeader: Basic demo-value", "safe-host"),
			).toBe("Office authorizationHeader: [REDACTED]");
			expect(
				sanitizeAccountDeviceName("Office sessionCookie: sid=first; session=demo-value", "safe-host"),
			).toBe("Office sessionCookie: [REDACTED]");
			expect(
				sanitizeAccountDeviceName(`Office ${braceWinPath}`, "safe-host"),
			).toBe("Office");
			expect(
				sanitizeAccountDeviceName(`Office ${quoteUnixPath}`, "safe-host"),
			).toBe("Office");
			expect(
				sanitizeAccountDeviceName(
					`Office {"path":"${escapedQuoteUnixPath}","accountToken":"demo-value"}`,
					"safe-host",
				),
			).toBe('Office {"path": ,"accountToken":[REDACTED]}');
			expect(
				sanitizeAccountDeviceName(
					`Office {"path":${braceWinPath},"accountToken":"demo-value"}`,
					"safe-host",
				),
			).toBe('Office {"path": ,"accountToken":[REDACTED]}');
		});

		it("persists sanitized deviceName in account-binding.json and reloads without leaking Alice, Smith, or demo-value", async () => {
			const cases: Array<{ rawDeviceName: string; expectedDeviceName: string }> = [
				{
					rawDeviceName: `Office ${commaWinPath}`,
					expectedDeviceName: "Office",
				},
				{
					rawDeviceName: `Office ${parenWinPath}`,
					expectedDeviceName: "Office",
				},
				{
					rawDeviceName: 'Office {"accountToken":"demo-value"}',
					expectedDeviceName: 'Office {"accountToken":[REDACTED]}',
				},
				{
					rawDeviceName: "Office authHeader: Basic demo-value",
					expectedDeviceName: "Office authHeader: [REDACTED]",
				},
				{
					rawDeviceName: "Office authorizationHeader: Basic demo-value",
					expectedDeviceName: "Office authorizationHeader: [REDACTED]",
				},
				{
					rawDeviceName: "Office sessionCookie: sid=first; session=demo-value",
					expectedDeviceName: "Office sessionCookie: [REDACTED]",
				},
				{
					rawDeviceName: `Office ${braceWinPath}`,
					expectedDeviceName: "Office",
				},
				{
					rawDeviceName: `Office ${quoteUnixPath}`,
					expectedDeviceName: "Office",
				},
				{
					rawDeviceName: `Office {"path":"${escapedQuoteUnixPath}","accountToken":"demo-value"}`,
					expectedDeviceName: 'Office {"path": ,"accountToken":[REDACTED]}',
				},
				{
					rawDeviceName: `Office {"path":${braceWinPath},"accountToken":"demo-value"}`,
					expectedDeviceName: 'Office {"path": ,"accountToken":[REDACTED]}',
				},
			];

			for (const testCase of cases) {
				const stateDir = await makeTempDir("naia-account-binding-");
				const saved = await saveAccountBinding(stateDir, {
					accountToken: "valid-account-token-123",
					accountId: "acc-sanitize-1",
					deviceName: testCase.rawDeviceName,
					platform: "pc",
				});
				expect(saved.deviceName).toBe(testCase.expectedDeviceName);

				const bindingPath = path.join(stateDir, "account-binding.json");
				const rawOnDisk = await fs.readFile(bindingPath, "utf8");
				const parsedOnDisk = JSON.parse(rawOnDisk) as { deviceName?: string };
				expect(parsedOnDisk.deviceName).toBe(testCase.expectedDeviceName);
				expect(parsedOnDisk.deviceName).not.toContain("Alice");
				expect(parsedOnDisk.deviceName).not.toContain("Smith");
				expect(parsedOnDisk.deviceName).not.toContain("demo-value");
				expect(parsedOnDisk.deviceName).not.toContain("{EU}");
				expect(parsedOnDisk.deviceName).not.toContain("HQ");
				expect(parsedOnDisk.deviceName).not.toContain("sid=first");

				const loaded = await loadAccountBinding(stateDir);
				expect(loaded).not.toBeNull();
				expect(loaded?.deviceName).toBe(testCase.expectedDeviceName);
				expect(loaded?.deviceName).not.toContain("Alice");
				expect(loaded?.deviceName).not.toContain("Smith");
				expect(loaded?.deviceName).not.toContain("demo-value");
				expect(loaded?.deviceName).not.toContain("{EU}");
				expect(loaded?.deviceName).not.toContain("HQ");
				expect(loaded?.deviceName).not.toContain("sid=first");
			}
		});
	});
});
