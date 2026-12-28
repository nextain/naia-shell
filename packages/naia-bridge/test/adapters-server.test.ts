import { spawn } from "node:child_process";
import fs from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { type BridgeServerHandle, createBridgeServer } from "../src/server.js";

async function pairAndGetToken(port: number, pairingCode: string): Promise<string> {
	const res = await fetch(`http://127.0.0.1:${port}/v1/pair/exchange`, {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify({ code: pairingCode }),
	});
	expect(res.status).toBe(200);
	const data = (await res.json()) as { token: string };
	return data.token;
}

describe("Adapters, Injection Defense, Process Lifecycle, Local-OpenAI & Sidecar [H4, M7, M8]", () => {
	let stateDir: string;
	let binDir: string;
	let handle: BridgeServerHandle | null = null;

	beforeEach(async () => {
		stateDir = await fs.mkdtemp(path.join(os.tmpdir(), "naia-bridge-adp-"));
		binDir = await fs.mkdtemp(path.join(os.tmpdir(), "naia-bridge-bin-"));
	});

	afterEach(async () => {
		if (handle) {
			await handle.close();
			handle = null;
		}
		await fs.rm(stateDir, { recursive: true, force: true });
		await fs.rm(binDir, { recursive: true, force: true });
	});

	it("passes dash-leading prompt safely via stdin without CLI flag injection [H4]", async () => {
		const mockCli = path.join(binDir, "mock-agy.mjs");
		await fs.writeFile(
			mockCli,
			`#!/usr/bin/env node
const args = process.argv.slice(2);
if (args.some((a) => a.includes("--mcp-config"))) {
  process.stderr.write("INJECTION_DETECTED");
  process.exit(2);
}
let stdin = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (c) => { stdin += c; });
process.stdin.on("end", () => {
  const parsed = JSON.parse(stdin.trim());
  process.stdout.write("ECHO:" + parsed.message.content);
});
`,
			{ mode: 0o755 },
		);

		handle = await createBridgeServer({
			host: "127.0.0.1",
			port: 0,
			stateDir,
			workspaceAllow: [stateDir],
			mcpEntrypoint: null,
			resolveCliBin: (adapter) => (adapter === "agy" ? mockCli : null),
		});
		const token = await pairAndGetToken(handle.port, handle.pairingCode);

		const res = await fetch(`http://127.0.0.1:${handle.port}/v1/chat/stream`, {
			method: "POST",
			headers: {
				Authorization: `Bearer ${token}`,
				"Content-Type": "application/json",
			},
			body: JSON.stringify({
				requestId: "req-inj-1",
				adapter: "agy",
				prompt: "--mcp-config=/tmp/pwn hello",
			}),
		});
		expect(res.status).toBe(200);
		const text = await res.text();
		expect(text).toContain("event: delta");
		expect(text).toContain("ECHO:--mcp-config=/tmp/pwn hello");
		expect(text).toContain("event: done");
	});

	it("rejects non-whitelisted SSH targets, shell metacharacters, and client-supplied bin/env [H4]", async () => {
		handle = await createBridgeServer({
			host: "127.0.0.1",
			port: 0,
			stateDir,
			sshAllow: ["dev@my-workstation"],
		});
		const token = await pairAndGetToken(handle.port, handle.pairingCode);

		const nonAllowed = await fetch(`http://127.0.0.1:${handle.port}/v1/chat/stream`, {
			method: "POST",
			headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
			body: JSON.stringify({
				requestId: "ssh-1",
				adapter: "ssh",
				target: "root@other-host",
				prompt: "ls",
			}),
		});
		expect(nonAllowed.status).toBe(400);

		const metaChar = await fetch(`http://127.0.0.1:${handle.port}/v1/chat/stream`, {
			method: "POST",
			headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
			body: JSON.stringify({
				requestId: "ssh-2",
				adapter: "ssh",
				target: "user@host;id",
				prompt: "ls",
			}),
		});
		expect(metaChar.status).toBe(400);

		const binOverride = await fetch(`http://127.0.0.1:${handle.port}/v1/chat/stream`, {
			method: "POST",
			headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
			body: JSON.stringify({
				requestId: "bin-1",
				adapter: "agy",
				bin: "/bin/sh",
				prompt: "hi",
			}),
		});
		expect(binOverride.status).toBe(400);
	});

	it("aborts a running CLI process group via POST /v1/chat/abort and enforces output cap & concurrency limit [M7]", async () => {
		const slowCli = path.join(binDir, "slow-cli.mjs");
		const pidFile = path.join(stateDir, "child.pid");
		await fs.writeFile(
			slowCli,
			`#!/usr/bin/env node
import fs from "node:fs";
fs.writeFileSync(${JSON.stringify(pidFile)}, String(process.pid));
process.stdout.write("START\\n");
setInterval(() => { process.stdout.write("tick\\n"); }, 50);
`,
			{ mode: 0o755 },
		);

		const floodCli = path.join(binDir, "flood-cli.mjs");
		await fs.writeFile(
			floodCli,
			`#!/usr/bin/env node
const chunk = "A".repeat(4096);
for (let i = 0; i < 64; i++) process.stdout.write(chunk);
`,
			{ mode: 0o755 },
		);

		handle = await createBridgeServer({
			host: "127.0.0.1",
			port: 0,
			stateDir,
			workspaceAllow: [stateDir],
			maxOutputBytes: 16 * 1024, // 16KB cap for fast test (default is 10MB)
			maxConcurrency: 2,
			resolveCliBin: (adapter) =>
				adapter === "agy" ? slowCli : adapter === "claude" ? floodCli : null,
		});
		const token = await pairAndGetToken(handle.port, handle.pairingCode);

		// 1) Start slow stream and abort it via /v1/chat/abort
		const streamPromise = fetch(`http://127.0.0.1:${handle.port}/v1/chat/stream`, {
			method: "POST",
			headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
			body: JSON.stringify({ requestId: "req-abort-1", adapter: "agy", prompt: "go" }),
		}).then((r) => r.text());

		// Wait briefly for child to write pidFile
		for (let i = 0; i < 30; i++) {
			try {
				await fs.access(pidFile);
				break;
			} catch {
				await new Promise((r) => setTimeout(r, 25));
			}
		}

		const abortRes = await fetch(`http://127.0.0.1:${handle.port}/v1/chat/abort`, {
			method: "POST",
			headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
			body: JSON.stringify({ requestId: "req-abort-1" }),
		});
		expect(abortRes.status).toBe(200);
		const abortJson = (await abortRes.json()) as { aborted: boolean };
		expect(abortJson.aborted).toBe(true);

		const abortedBody = await streamPromise;
		expect(abortedBody).toContain("START");

		// 2) Output limit exceeded
		const floodRes = await fetch(`http://127.0.0.1:${handle.port}/v1/chat/stream`, {
			method: "POST",
			headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
			body: JSON.stringify({ requestId: "req-flood-1", adapter: "claude", prompt: "flood" }),
		});
		const floodText = await floodRes.text();
		expect(floodText).toContain("event: error");
		expect(floodText).toContain("output_limit_exceeded");

		// 3) Concurrency limit (maxConcurrency: 2 -> 3rd concurrent turn rejected)
		const c1 = fetch(`http://127.0.0.1:${handle.port}/v1/chat/stream`, {
			method: "POST",
			headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
			body: JSON.stringify({ requestId: "req-conc-1", adapter: "agy", prompt: "1" }),
		}).then((r) => r.text());
		const c2 = fetch(`http://127.0.0.1:${handle.port}/v1/chat/stream`, {
			method: "POST",
			headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
			body: JSON.stringify({ requestId: "req-conc-2", adapter: "agy", prompt: "2" }),
		}).then((r) => r.text());

		for (let i = 0; i < 30 && handle.executionManager.activeCount() < 2; i++) {
			await new Promise((r) => setTimeout(r, 20));
		}

		const c3Res = await fetch(`http://127.0.0.1:${handle.port}/v1/chat/stream`, {
			method: "POST",
			headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
			body: JSON.stringify({ requestId: "req-conc-3", adapter: "agy", prompt: "3" }),
		});
		const c3Text = await c3Res.text();
		expect(c3Text).toContain("event: error");
		expect(c3Text).toContain("concurrency_limit_exceeded");

		await fetch(`http://127.0.0.1:${handle.port}/v1/chat/abort`, {
			method: "POST",
			headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
			body: JSON.stringify({ requestId: "req-conc-1" }),
		});
		await fetch(`http://127.0.0.1:${handle.port}/v1/chat/abort`, {
			method: "POST",
			headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
			body: JSON.stringify({ requestId: "req-conc-2" }),
		});
		await Promise.all([c1, c2]);

		// 4) Token revoke over HTTP immediately invalidates Bearer token
		const revokeRes = await fetch(`http://127.0.0.1:${handle.port}/v1/pair/revoke`, {
			method: "POST",
			headers: { Authorization: `Bearer ${token}` },
		});
		expect(revokeRes.status).toBe(200);
		const afterRevoke = await fetch(`http://127.0.0.1:${handle.port}/v1/adapters`, {
			headers: { Authorization: `Bearer ${token}` },
		});
		expect(afterRevoke.status).toBe(401);
	});

	it("streams SSE deltas from a mock local-openai HTTP server and completes cleanly", async () => {
		const mockOpenAi = http.createServer((req, res) => {
			if (req.url === "/v1/chat/completions" && req.method === "POST") {
				res.writeHead(200, { "Content-Type": "text/event-stream" });
				res.write(
					`data: ${JSON.stringify({ choices: [{ delta: { content: "Hello " } }] })}\n\n`,
				);
				res.write(
					`data: ${JSON.stringify({ choices: [{ delta: { content: "Naia!" } }] })}\n\n`,
				);
				res.write("data: [DONE]\n\n");
				res.end();
				return;
			}
			res.writeHead(404);
			res.end();
		});
		await new Promise<void>((resolve) => mockOpenAi.listen(0, "127.0.0.1", resolve));
		const addr = mockOpenAi.address();
		const openAiPort = typeof addr === "object" && addr ? addr.port : 0;

		try {
			handle = await createBridgeServer({ host: "127.0.0.1", port: 0, stateDir });
			const token = await pairAndGetToken(handle.port, handle.pairingCode);

			const res = await fetch(`http://127.0.0.1:${handle.port}/v1/chat/stream`, {
				method: "POST",
				headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
				body: JSON.stringify({
					requestId: "req-openai-1",
					adapter: "local-openai",
					endpoint: `http://127.0.0.1:${openAiPort}`,
					model: "qwen2.5",
					messages: [{ role: "user", content: "say hi" }],
				}),
			});
			expect(res.status).toBe(200);
			const sse = await res.text();
			expect(sse).toContain("Hello ");
			expect(sse).toContain("Naia!");
			expect(sse).toContain("event: done");
		} finally {
			await new Promise<void>((resolve) => mockOpenAi.close(() => resolve()));
		}
	});

	it("runs CLI sidecar mode: --port 0 --print-ready-json -> /health 200 -> stdin EOF exits cleanly [M8]", async () => {
		const binPath = path.resolve(import.meta.dirname, "../bin/naia-bridge.mjs");
		const child = spawn(
			process.execPath,
			[binPath, "--host", "127.0.0.1", "--port", "0", "--state-dir", stateDir, "--print-ready-json", "--no-relay"],
			{ stdio: ["pipe", "pipe", "pipe"] },
		);

		const readyLine = await new Promise<string>((resolve, reject) => {
			let buf = "";
			const timer = setTimeout(() => reject(new Error("sidecar ready timeout")), 10_000);
			child.stdout.setEncoding("utf8");
			child.stdout.on("data", (chunk: string) => {
				buf += chunk;
				const idx = buf.indexOf("\n");
				if (idx !== -1) {
					clearTimeout(timer);
					resolve(buf.slice(0, idx));
				}
			});
			child.on("exit", (code) => {
				clearTimeout(timer);
				reject(new Error(`sidecar exited early with code ${code}`));
			});
		});

		const ready = JSON.parse(readyLine) as {
			type: string;
			host: string;
			port: number;
			pairingCode: string;
		};
		expect(ready.type).toBe("ready");
		expect(ready.host).toBe("127.0.0.1");
		expect(ready.port).toBeGreaterThan(0);
		expect(ready.pairingCode).toMatch(/^\d{6}$/);

		const healthRes = await fetch(`http://127.0.0.1:${ready.port}/health`);
		expect(healthRes.status).toBe(200);
		const healthJson = (await healthRes.json()) as { ok: boolean };
		expect(healthJson.ok).toBe(true);

		// Close stdin -> sidecar should exit cleanly with code 0
		const exitCode = await new Promise<number | null>((resolve, reject) => {
			const timer = setTimeout(() => reject(new Error("sidecar exit timeout")), 5_000);
			child.on("exit", (code) => {
				clearTimeout(timer);
				resolve(code);
			});
			child.stdin.end();
		});
		expect(exitCode).toBe(0);
	});
});
