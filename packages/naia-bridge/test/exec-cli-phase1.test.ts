import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { buildCliArgv, detectAdapters, validateSessionId } from "../src/adapters.js";
import { MAX_EXEC_STREAM_BYTES } from "../src/exec-runner.js";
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

describe("NAIA Bridge Phase 1: CLI relay flags, sessionId, and opt-in /v1/exec", () => {
	let stateDir: string;
	let workspaceDir: string;
	let outsideDir: string;
	let handle: BridgeServerHandle | null = null;

	beforeEach(async () => {
		stateDir = await fs.mkdtemp(path.join(os.tmpdir(), "naia-bridge-p1-state-"));
		workspaceDir = await fs.mkdtemp(path.join(os.tmpdir(), "naia-bridge-p1-ws-"));
		outsideDir = await fs.mkdtemp(path.join(os.tmpdir(), "naia-bridge-p1-out-"));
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

	it("builds safe headless CLI argv for claude/codex/agy/gemini with opt-in autoApprove and sessionId", () => {
		expect(buildCliArgv("claude", { model: "sonnet", sessionId: "sess_01-a", autoApprove: true }, { allowAutoApprove: false })).toEqual([
			"-p",
			"--output-format",
			"stream-json",
			"--verbose",
			"--resume",
			"sess_01-a",
			"--model",
			"sonnet",
		]);
		expect(buildCliArgv("claude", { autoApprove: true }, { allowAutoApprove: true })).toContain(
			"--dangerously-skip-permissions",
		);
		expect(buildCliArgv("codex", { autoApprove: true }, { allowAutoApprove: false })).toEqual([
			"exec",
			"--json",
			"--skip-git-repo-check",
			"-s",
			"workspace-write",
			"-",
		]);
		expect(buildCliArgv("codex", { autoApprove: true, model: "gpt-5" }, { allowAutoApprove: true })).toEqual([
			"exec",
			"--json",
			"--skip-git-repo-check",
			"--approve-for-me",
			"-m",
			"gpt-5",
			"-",
		]);
		expect(buildCliArgv("agy", { model: "gemini-pro" })).toEqual([
			"--input-format",
			"stream-json",
			"--output-format",
			"stream-json",
			"--model",
			"gemini-pro",
		]);
		expect(buildCliArgv("gemini", { model: "gemini-2.5" })).toEqual([
			"-p",
			"",
			"--output-format",
			"stream-json",
			"--model",
			"gemini-2.5",
		]);
	});

	it("validates sessionId strictly to block flag/shell injection", () => {
		expect(validateSessionId("sess-123_abc.45")).toBe(true);
		expect(validateSessionId("")).toBe(false);
		expect(validateSessionId("sess;rm -rf /")).toBe(false);
		expect(validateSessionId("../etc/passwd")).toBe(false);
		expect(validateSessionId("a".repeat(129))).toBe(false);
	});

	it("detects gemini CLI and llama.cpp local-openai candidate", async () => {
		const adapters = await detectAdapters({
			resolveCliBin: (id) => (id === "gemini" || id === "claude" ? `/usr/bin/${id}` : null),
			probeEndpoint: async (ep) => ep.includes("8080"),
		});
		const gemini = adapters.find((a) => a.id === "gemini");
		expect(gemini?.available).toBe(true);
		const localOpenAi = adapters.find((a) => a.id === "local-openai");
		const llamaCpp = localOpenAi?.candidates?.find((c) => c.name === "llama.cpp");
		expect(llamaCpp).toEqual({ name: "llama.cpp", endpoint: "http://127.0.0.1:8080", available: true });
	});

	it("blocks POST /v1/exec with 403 exec_disabled when allowExec is not enabled", async () => {
		handle = await createBridgeServer({
			host: "127.0.0.1",
			port: 0,
			stateDir,
			workspaceAllow: [workspaceDir],
		});
		const token = await pairAndGetToken(handle.port, handle.pairingCode);

		const res = await fetch(`http://127.0.0.1:${handle.port}/v1/exec`, {
			method: "POST",
			headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
			body: JSON.stringify({ command: process.execPath, args: ["-e", "console.log('hi')"] }),
		});
		expect(res.status).toBe(403);
		const body = (await res.json()) as { error: string };
		expect(body.error).toBe("exec_disabled");
	});

	it("executes commands inside allowed workspace, enforces cwd jail, timeout, truncation, and audit log", async () => {
		const auditFile = path.join(stateDir, "exec-audit.jsonl");
		handle = await createBridgeServer({
			host: "127.0.0.1",
			port: 0,
			stateDir,
			workspaceAllow: [workspaceDir],
			allowExec: true,
			auditLogPath: auditFile,
		});
		const token = await pairAndGetToken(handle.port, handle.pairingCode);

		// 1. Outside workspace cwd blocked
		const escaped = await fetch(`http://127.0.0.1:${handle.port}/v1/exec`, {
			method: "POST",
			headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
			body: JSON.stringify({ command: process.execPath, args: ["-e", "1"], cwd: outsideDir }),
		});
		expect(escaped.status).toBe(403);
		expect(((await escaped.json()) as { error: string }).error).toBe("cwd_outside_workspace");

		// 2. Normal execution inside workspace
		const okRes = await fetch(`http://127.0.0.1:${handle.port}/v1/exec`, {
			method: "POST",
			headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
			body: JSON.stringify({
				command: process.execPath,
				args: ["-e", "console.log('hello-exec'); console.error('err-line')"],
				cwd: workspaceDir,
			}),
		});
		expect(okRes.status).toBe(200);
		const okBody = (await okRes.json()) as {
			ok: boolean;
			exitCode: number;
			stdout: string;
			stderr: string;
			timedOut: boolean;
			truncated: boolean;
		};
		expect(okBody.ok).toBe(true);
		expect(okBody.exitCode).toBe(0);
		expect(okBody.stdout.trim()).toBe("hello-exec");
		expect(okBody.stderr.trim()).toBe("err-line");
		expect(okBody.timedOut).toBe(false);
		expect(okBody.truncated).toBe(false);

		// 3. Timeout enforcement
		const timeoutRes = await fetch(`http://127.0.0.1:${handle.port}/v1/exec`, {
			method: "POST",
			headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
			body: JSON.stringify({
				command: process.execPath,
				args: ["-e", "setTimeout(() => {}, 10000)"],
				cwd: workspaceDir,
				timeoutMs: 150,
			}),
		});
		expect(timeoutRes.status).toBe(200);
		const timeoutBody = (await timeoutRes.json()) as { ok: boolean; timedOut: boolean };
		expect(timeoutBody.ok).toBe(false);
		expect(timeoutBody.timedOut).toBe(true);

		// 4. Output truncation cap
		const truncRes = await fetch(`http://127.0.0.1:${handle.port}/v1/exec`, {
			method: "POST",
			headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
			body: JSON.stringify({
				command: process.execPath,
				args: ["-e", `process.stdout.write('A'.repeat(${MAX_EXEC_STREAM_BYTES + 4096}))`],
				cwd: workspaceDir,
			}),
		});
		expect(truncRes.status).toBe(200);
		const truncBody = (await truncRes.json()) as { truncated: boolean; stdout: string };
		expect(truncBody.truncated).toBe(true);
		expect(Buffer.byteLength(truncBody.stdout, "utf8")).toBe(MAX_EXEC_STREAM_BYTES);

		// 5. Audit log persisted both in memory and JSONL file
		expect(handle.execAuditLog.length).toBe(3);
		const rawAudit = await fs.readFile(auditFile, "utf8");
		const lines = rawAudit.trim().split("\n");
		expect(lines.length).toBe(3);
		const parsed = JSON.parse(lines[0]) as { command: string; exitCode: number };
		expect(parsed.exitCode).toBe(0);
	});
});
