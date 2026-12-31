import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
	type BridgeServerHandle,
	createBridgeServer,
	hasNoSymlinkSegmentsInWorkspace,
	isShellInternalStateRemove,
	isShellInternalStateWrite,
} from "../server.js";

describe("Bridge internal-state symlink approval-bypass prevention", () => {
	let handle: BridgeServerHandle | null = null;
	const tmpDirs: string[] = [];

	function makeTmpDir(prefix: string): string {
		const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
		tmpDirs.push(dir);
		return dir;
	}

	async function startPairedServer() {
		const stateDir = makeTmpDir("naia-symlink-state-");
		const workspaceDir = makeTmpDir("naia-symlink-ws-");
		const agentWorkspaceDir = makeTmpDir("naia-symlink-agent-ws-");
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
		return { srv, baseUrl, token, stateDir, workspaceDir, agentWorkspaceDir };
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

	it("blocks remove-file and remove-dir with HTTP 202 when naia-settings/.handoff-tx is a symlink to ../work", async () => {
		const { srv, baseUrl, token, stateDir, workspaceDir } = await startPairedServer();
		const headers = {
			Authorization: `Bearer ${token}`,
			"Content-Type": "application/json",
		};

		fs.mkdirSync(path.join(workspaceDir, "work"), { recursive: true });
		fs.writeFileSync(path.join(workspaceDir, "work/note.txt"), "important user data");
		fs.mkdirSync(path.join(workspaceDir, "naia-settings"), { recursive: true });
		fs.symlinkSync("../work", path.join(workspaceDir, "naia-settings/.handoff-tx"));

		// Direct helper check
		expect(
			hasNoSymlinkSegmentsInWorkspace(workspaceDir, "naia-settings/.handoff-tx/note.txt"),
		).toBe(false);
		expect(
			isShellInternalStateRemove("naia-settings/.handoff-tx/note.txt", false, workspaceDir),
		).toBe(false);
		expect(
			isShellInternalStateRemove("naia-settings/.handoff-tx", false, workspaceDir),
		).toBe(false);

		// POST /v1/fs/remove-file through symlink -> HTTP 202 (fs_approval_required)
		const rFile = await fetch(`${baseUrl}/v1/fs/remove-file`, {
			method: "POST",
			headers,
			body: JSON.stringify({ path: "naia-settings/.handoff-tx/note.txt" }),
		});
		expect(rFile.status).toBe(202);
		const bodyFile = (await rFile.json()) as {
			error?: string;
			approvalId?: string;
			status?: string;
			tool?: string;
		};
		expect(bodyFile.error).toBe("fs_approval_required");
		expect(bodyFile.status).toBe("pending");
		expect(bodyFile.tool).toBe("fs_remove_file");
		expect(typeof bodyFile.approvalId).toBe("string");
		expect(fs.existsSync(path.join(workspaceDir, "work/note.txt"))).toBe(true);
		expect(srv.approvalCoordinator.pendingCount()).toBe(1);

		// POST /v1/fs/remove-dir on symlink itself -> HTTP 202 (fs_approval_required)
		const rDir = await fetch(`${baseUrl}/v1/fs/remove-dir`, {
			method: "POST",
			headers,
			body: JSON.stringify({ path: "naia-settings/.handoff-tx" }),
		});
		expect(rDir.status).toBe(202);
		const bodyDir = (await rDir.json()) as {
			error?: string;
			approvalId?: string;
			status?: string;
			tool?: string;
		};
		expect(bodyDir.error).toBe("fs_approval_required");
		expect(bodyDir.status).toBe("pending");
		expect(bodyDir.tool).toBe("fs_remove_dir");
		expect(typeof bodyDir.approvalId).toBe("string");
		expect(fs.existsSync(path.join(workspaceDir, "work/note.txt"))).toBe(true);
		expect(srv.approvalCoordinator.pendingCount()).toBe(2);

		const auditText = fs.readFileSync(path.join(stateDir, "audit.jsonl"), "utf8");
		expect(auditText.match(/"event":"fs_approval_required"/g)?.length).toBe(2);
	});

	it("blocks remove-file and write with HTTP 202 when naia-settings/logs is a symlink to ../work", async () => {
		const { srv, baseUrl, token, stateDir, workspaceDir } = await startPairedServer();
		const headers = {
			Authorization: `Bearer ${token}`,
			"Content-Type": "application/json",
		};

		fs.mkdirSync(path.join(workspaceDir, "work"), { recursive: true });
		fs.writeFileSync(path.join(workspaceDir, "work/keep.txt"), "keep me");
		fs.mkdirSync(path.join(workspaceDir, "naia-settings"), { recursive: true });
		fs.symlinkSync("../work", path.join(workspaceDir, "naia-settings/logs"));

		expect(
			isShellInternalStateRemove("naia-settings/logs/keep.txt", false, workspaceDir),
		).toBe(false);
		expect(
			isShellInternalStateWrite("naia-settings/logs/overwrite.txt", false, workspaceDir),
		).toBe(false);

		const rRemove = await fetch(`${baseUrl}/v1/fs/remove-file`, {
			method: "POST",
			headers,
			body: JSON.stringify({ path: "naia-settings/logs/keep.txt" }),
		});
		expect(rRemove.status).toBe(202);
		const bodyRemove = (await rRemove.json()) as {
			error?: string;
			status?: string;
			tool?: string;
		};
		expect(bodyRemove.error).toBe("fs_approval_required");
		expect(bodyRemove.status).toBe("pending");
		expect(bodyRemove.tool).toBe("fs_remove_file");
		expect(fs.existsSync(path.join(workspaceDir, "work/keep.txt"))).toBe(true);

		const rWrite = await fetch(`${baseUrl}/v1/fs/write`, {
			method: "POST",
			headers,
			body: JSON.stringify({
				path: "naia-settings/logs/overwrite.txt",
				text: "pwned",
			}),
		});
		expect(rWrite.status).toBe(202);
		const bodyWrite = (await rWrite.json()) as {
			error?: string;
			status?: string;
			tool?: string;
		};
		expect(bodyWrite.error).toBe("fs_approval_required");
		expect(bodyWrite.status).toBe("pending");
		expect(bodyWrite.tool).toBe("fs_write");
		expect(fs.existsSync(path.join(workspaceDir, "work/overwrite.txt"))).toBe(false);
		expect(srv.approvalCoordinator.pendingCount()).toBe(2);

		const auditText = fs.readFileSync(path.join(stateDir, "audit.jsonl"), "utf8");
		expect(auditText.match(/"event":"fs_approval_required"/g)?.length).toBe(2);
	});

	it("allows remove-file and remove-dir with HTTP 200 and 0 approvals for real naia-settings/.handoff-tx/tx-1/asset-0.bak", async () => {
		const { srv, baseUrl, token, workspaceDir } = await startPairedServer();
		const headers = {
			Authorization: `Bearer ${token}`,
			"Content-Type": "application/json",
		};

		const txDir = path.join(workspaceDir, "naia-settings/.handoff-tx/tx-1");
		fs.mkdirSync(txDir, { recursive: true });
		fs.writeFileSync(path.join(txDir, "asset-0.bak"), "backup-bytes");

		expect(
			hasNoSymlinkSegmentsInWorkspace(
				workspaceDir,
				"naia-settings/.handoff-tx/tx-1/asset-0.bak",
			),
		).toBe(true);

		const rFile = await fetch(`${baseUrl}/v1/fs/remove-file`, {
			method: "POST",
			headers,
			body: JSON.stringify({ path: "naia-settings/.handoff-tx/tx-1/asset-0.bak" }),
		});
		expect(rFile.status).toBe(200);

		const rDir = await fetch(`${baseUrl}/v1/fs/remove-dir`, {
			method: "POST",
			headers,
			body: JSON.stringify({ path: "naia-settings/.handoff-tx/tx-1" }),
		});
		expect(rDir.status).toBe(200);

		expect(fs.existsSync(txDir)).toBe(false);
		expect(srv.approvalCoordinator.pendingCount()).toBe(0);
	});

	it("still gates /v1/agent/fs/remove-file with HTTP 202 for real naia-settings/.handoff-tx/tx-1/asset-0.bak", async () => {
		const { srv, baseUrl, token, stateDir, agentWorkspaceDir } = await startPairedServer();
		const headers = {
			Authorization: `Bearer ${token}`,
			"Content-Type": "application/json",
		};

		const txDir = path.join(agentWorkspaceDir, "naia-settings/.handoff-tx/tx-1");
		fs.mkdirSync(txDir, { recursive: true });
		fs.writeFileSync(path.join(txDir, "asset-0.bak"), "agent-backup-bytes");

		const rAgentFile = await fetch(`${baseUrl}/v1/agent/fs/remove-file`, {
			method: "POST",
			headers,
			body: JSON.stringify({ path: "naia-settings/.handoff-tx/tx-1/asset-0.bak" }),
		});
		expect(rAgentFile.status).toBe(202);
		const bodyAgent = (await rAgentFile.json()) as {
			error?: string;
			status?: string;
			tool?: string;
		};
		expect(bodyAgent.error).toBe("agent_fs_approval_required");
		expect(bodyAgent.status).toBe("pending");
		expect(bodyAgent.tool).toBe("agent_fs_remove_file");
		expect(fs.existsSync(path.join(txDir, "asset-0.bak"))).toBe(true);
		expect(srv.approvalCoordinator.pendingCount()).toBe(1);

		const auditText = fs.readFileSync(path.join(stateDir, "audit.jsonl"), "utf8");
		expect(auditText.match(/"event":"agent_fs_approval_required"/g)?.length).toBe(1);
	});
});
