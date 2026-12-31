import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
	type BridgeServerHandle,
	createBridgeServer,
	isShellInternalStateRemove,
} from "../src/server.js";

describe("Wave 2F: Bridge internal-state cleanup exemption (.handoff-tx & logs)", () => {
	let handle: BridgeServerHandle | null = null;
	const tmpDirs: string[] = [];

	function makeTmpDir(prefix: string): string {
		const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
		tmpDirs.push(dir);
		return dir;
	}

	async function startPairedServer() {
		const stateDir = makeTmpDir("naia-w2f-state-");
		const workspaceDir = makeTmpDir("naia-w2f-ws-");
		const agentWorkspaceDir = makeTmpDir("naia-w2f-agent-ws-");
		const srv = await createBridgeServer({
			host: "127.0.0.1",
			port: 0,
			stateDir,
			workspaceDir,
			agentWorkspaceDir,
			workspaceAllow: [workspaceDir],
			requireApproval: true,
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

	it("unit-validates isShellInternalStateRemove hardening", () => {
		expect(isShellInternalStateRemove("naia-settings/.handoff-tx", false)).toBe(true);
		expect(
			isShellInternalStateRemove("naia-settings/.handoff-tx/tx1/ui-config-prev.bak", false),
		).toBe(true);
		expect(isShellInternalStateRemove("naia-adk/naia-settings/.handoff-tx", false)).toBe(
			true,
		);
		expect(
			isShellInternalStateRemove("naia-adk/naia-settings/.handoff-tx/tx1", false),
		).toBe(true);
		expect(isShellInternalStateRemove("naia-settings/logs/2026-12-28.jsonl", false)).toBe(
			true,
		);
		expect(
			isShellInternalStateRemove("naia-adk/naia-settings/logs/2026-12-28.jsonl", false),
		).toBe(true);

		// Never exempt agent fs
		expect(isShellInternalStateRemove("naia-settings/.handoff-tx/tx1", true)).toBe(false);
		expect(isShellInternalStateRemove("naia-settings/logs/a.jsonl", true)).toBe(false);

		// Reject non-internal paths and traversal/malformed paths
		expect(isShellInternalStateRemove("work/note.txt", false)).toBe(false);
		expect(isShellInternalStateRemove("naia-settings/config.json", false)).toBe(false);
		expect(isShellInternalStateRemove("naia-settings/logs", false)).toBe(false);
		expect(isShellInternalStateRemove("naia-settings/logs/", false)).toBe(false);
		expect(isShellInternalStateRemove("", false)).toBe(false);
		expect(isShellInternalStateRemove("/naia-settings/.handoff-tx", false)).toBe(false);
		expect(isShellInternalStateRemove("\\naia-settings\\.handoff-tx", false)).toBe(false);
		expect(isShellInternalStateRemove("naia-settings/.handoff-tx\\tx1", false)).toBe(false);
		expect(isShellInternalStateRemove("naia-settings/.handoff-tx\0/tx1", false)).toBe(false);
		expect(isShellInternalStateRemove("naia-settings//.handoff-tx", false)).toBe(false);
		expect(isShellInternalStateRemove("naia-settings/.handoff-tx/./tx1", false)).toBe(false);
		expect(
			isShellInternalStateRemove("naia-settings/.handoff-tx/../../secret.txt", false),
		).toBe(false);
	});

	it("exempts .handoff-tx remove-file and remove-dir without X-Naia-User-Action and leaves pendingCount === 0", async () => {
		const { srv, baseUrl, token, workspaceDir } = await startPairedServer();
		const headers = {
			Authorization: `Bearer ${token}`,
			"Content-Type": "application/json",
		};

		const txDir = path.join(workspaceDir, "naia-settings/.handoff-tx/tx-123");
		fs.mkdirSync(txDir, { recursive: true });
		fs.writeFileSync(path.join(txDir, "ui-config-prev.bak"), "{}");
		fs.writeFileSync(path.join(txDir, "config-prev.bak"), "{}");

		const r1 = await fetch(`${baseUrl}/v1/fs/remove-file`, {
			method: "POST",
			headers,
			body: JSON.stringify({
				path: "naia-settings/.handoff-tx/tx-123/ui-config-prev.bak",
			}),
		});
		expect(r1.status).toBe(200);

		const r2 = await fetch(`${baseUrl}/v1/fs/remove-file`, {
			method: "POST",
			headers,
			body: JSON.stringify({
				path: "naia-settings/.handoff-tx/tx-123/config-prev.bak",
			}),
		});
		expect(r2.status).toBe(200);

		const r3 = await fetch(`${baseUrl}/v1/fs/remove-dir`, {
			method: "POST",
			headers,
			body: JSON.stringify({ path: "naia-settings/.handoff-tx/tx-123" }),
		});
		expect(r3.status).toBe(200);

		const r4 = await fetch(`${baseUrl}/v1/fs/remove-dir`, {
			method: "POST",
			headers,
			body: JSON.stringify({ path: "naia-settings/.handoff-tx" }),
		});
		expect(r4.status).toBe(200);

		expect(fs.existsSync(path.join(workspaceDir, "naia-settings/.handoff-tx"))).toBe(false);
		expect(srv.approvalCoordinator.pendingCount()).toBe(0);
	});

	it("still gates user workspace file removal with 202 when X-Naia-User-Action is absent", async () => {
		const { srv, baseUrl, token, workspaceDir } = await startPairedServer();
		const headers = {
			Authorization: `Bearer ${token}`,
			"Content-Type": "application/json",
		};

		fs.mkdirSync(path.join(workspaceDir, "work"), { recursive: true });
		fs.writeFileSync(path.join(workspaceDir, "work/note.txt"), "hello");

		const res = await fetch(`${baseUrl}/v1/fs/remove-file`, {
			method: "POST",
			headers,
			body: JSON.stringify({ path: "work/note.txt" }),
		});
		expect(res.status).toBe(202);
		expect(srv.approvalCoordinator.pendingCount()).toBe(1);
		expect(fs.existsSync(path.join(workspaceDir, "work/note.txt"))).toBe(true);
	});

	it("returns 403 for traversal under .handoff-tx without creating an approval", async () => {
		const { srv, baseUrl, token } = await startPairedServer();
		const headers = {
			Authorization: `Bearer ${token}`,
			"Content-Type": "application/json",
		};

		const res = await fetch(`${baseUrl}/v1/fs/remove-file`, {
			method: "POST",
			headers,
			body: JSON.stringify({ path: "naia-settings/.handoff-tx/../../secret.txt" }),
		});
		expect(res.status).toBe(403);
		expect(srv.approvalCoordinator.pendingCount()).toBe(0);
	});

	it("still gates /v1/agent/fs/remove-file and /v1/agent/fs/remove-dir on .handoff-tx with 202", async () => {
		const { srv, baseUrl, token, agentWorkspaceDir } = await startPairedServer();
		const headers = {
			Authorization: `Bearer ${token}`,
			"Content-Type": "application/json",
		};

		const txDir = path.join(agentWorkspaceDir, "naia-settings/.handoff-tx/tx-agent");
		fs.mkdirSync(txDir, { recursive: true });
		fs.writeFileSync(path.join(txDir, "ui-config-prev.bak"), "{}");

		const rFile = await fetch(`${baseUrl}/v1/agent/fs/remove-file`, {
			method: "POST",
			headers,
			body: JSON.stringify({
				path: "naia-settings/.handoff-tx/tx-agent/ui-config-prev.bak",
			}),
		});
		expect(rFile.status).toBe(202);

		const rDir = await fetch(`${baseUrl}/v1/agent/fs/remove-dir`, {
			method: "POST",
			headers,
			body: JSON.stringify({
				path: "naia-settings/.handoff-tx/tx-agent",
			}),
		});
		expect(rDir.status).toBe(202);
		expect(srv.approvalCoordinator.pendingCount()).toBe(2);
	});
});
