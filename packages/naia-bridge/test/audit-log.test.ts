import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { AuditLogger, redactSecrets } from "../src/audit-log.js";
import { type BridgeServerHandle, createBridgeServer } from "../src/server.js";

describe("B-P0-1 Default-Enabled Audit Log (0o600, Secret Masking, Daily Rotation)", () => {
	let stateDir: string;
	let workspaceDir: string;
	let handle: BridgeServerHandle | null = null;

	beforeEach(async () => {
		stateDir = await fs.mkdtemp(path.join(os.tmpdir(), "naia-bridge-audit-state-"));
		workspaceDir = await fs.mkdtemp(path.join(os.tmpdir(), "naia-bridge-audit-ws-"));
	});

	afterEach(async () => {
		if (handle) {
			await handle.close();
			handle = null;
		}
		await fs.rm(stateDir, { recursive: true, force: true });
		await fs.rm(workspaceDir, { recursive: true, force: true });
	});

	it("masks Authorization headers, Bearer tokens, API keys, approval tokens, and pairing codes", () => {
		const masked = redactSecrets({
			authorization: "Bearer super-secret-token-12345",
			"x-naia-approval-token": "appr_secret_999",
			apiKey: "sk-live-1234567890abcdef",
			pairingCode: "654321",
			note: "Called with Bearer my-jwt-token and key sk-ant-api03-abcdef1234567890",
		}) as Record<string, string>;

		expect(masked.authorization).toBe("[REDACTED]");
		expect(masked["x-naia-approval-token"]).toBe("[REDACTED]");
		expect(masked.apiKey).toBe("[REDACTED]");
		expect(masked.pairingCode).toBe("[REDACTED]");
		expect(masked.note).not.toContain("my-jwt-token");
		expect(masked.note).not.toContain("sk-ant-api03-abcdef1234567890");
	});

	it("writes 0o600 audit.jsonl, rotates daily, and prunes rotated files older than 7 days", async () => {
		const dayMs = 24 * 60 * 60 * 1000;
		let currentMs = Date.UTC(2026, 11, 1, 12, 0, 0); // 2026-12-01
		const logger = new AuditLogger({
			stateDir,
			now: () => currentMs,
			maxRetentionDays: 7,
		});

		// Write entries across 10 consecutive days
		for (let day = 0; day < 10; day++) {
			await logger.record({
				event: "exec",
				method: "POST",
				path: "/v1/exec",
				status: 200,
				detail: `day-${day}`,
			});
			currentMs += dayMs;
		}

		const activePath = path.join(stateDir, "audit.jsonl");
		const st = await fs.stat(activePath);
		expect(st.mode & 0o777).toBe(0o600);

		const files = (await fs.readdir(stateDir)).filter((f) => f.startsWith("audit"));
		const rotated = files.filter((f) => /^audit-\d{4}-\d{2}-\d{2}\.jsonl$/.test(f)).sort();
		// Max 7 rotated days retained (older days pruned)
		expect(rotated.length).toBeLessThanOrEqual(7);
		expect(rotated).not.toContain("audit-2026-12-01.jsonl");
		expect(rotated).not.toContain("audit-2026-12-02.jsonl");
		expect(files).toContain("audit.jsonl");
	});

	it("enables --state-dir/audit.jsonl by default on createBridgeServer and never leaks secrets", async () => {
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
		expect(pairRes.status).toBe(200);
		const { token } = (await pairRes.json()) as { token: string };

		const execRes = await fetch(`http://127.0.0.1:${handle.port}/v1/exec`, {
			method: "POST",
			headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
			body: JSON.stringify({
				command: process.execPath,
				args: ["-e", "console.log('hi')"],
				cwd: workspaceDir,
			}),
		});
		expect(execRes.status).toBe(200);

		const auditPath = path.join(stateDir, "audit.jsonl");
		const st = await fs.stat(auditPath);
		expect(st.mode & 0o777).toBe(0o600);

		const content = await fs.readFile(auditPath, "utf8");
		expect(content).toContain("/v1/pair/exchange");
		expect(content).toContain("/v1/exec");
		expect(content).not.toContain(token);
		expect(content).not.toContain(handle.pairingCode);
	});
});
