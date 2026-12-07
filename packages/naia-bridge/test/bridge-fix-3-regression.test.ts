import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { LeaseManager } from "../src/lease.js";
import { probeLocalVoiceEngine, relayLocalVoiceSpeech } from "../src/local-hardware.js";
import { createRelayServer } from "../src/relay-server.js";
import { createBridgeServer } from "../src/server.js";

const tmpDirs: string[] = [];
function makeTmpDir(prefix: string): string {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
	tmpDirs.push(dir);
	return dir;
}

afterEach(() => {
	for (const d of tmpDirs.splice(0)) {
		fs.rmSync(d, { recursive: true, force: true });
	}
});

describe("B-FIX-3 Regression Suite (relay health, lease standby, agent-fs isolation, 202 gates, voice redirect)", () => {
	it("omits bridges count from unauthenticated naia-relay /health response (LOW-1)", async () => {
		const relay = await createRelayServer({ host: "127.0.0.1", port: 0 });
		try {
			const res = await fetch(`http://127.0.0.1:${relay.port}/health`);
			expect(res.status).toBe(200);
			const body = (await res.json()) as Record<string, unknown>;
			expect(body.ok).toBe(true);
			expect(body.service).toBe("naia-relay");
			expect("bridges" in body).toBe(false);
		} finally {
			await relay.close();
		}
	});

	it("switches lease mode to standby on expiry when remoteAuthority is true (HIGH-4)", async () => {
		const dir = makeTmpDir("naia-lease-standby-");
		let now = 1_000_000;
		const lm = new LeaseManager({
			stateDir: dir,
			ttlMs: 10_000,
			now: () => now,
		});
		await lm.acquireLease({ ownerId: "alpha-1", ttlMs: 10_000 });
		expect(lm.getLeaseStatus({ selfOwnerId: "alpha-1", remoteAuthority: true }).mode).toBe("active");

		// Advance past TTL
		now += 20_000;
		const status = lm.getLeaseStatus({ selfOwnerId: "alpha-1", remoteAuthority: true });
		expect(status.expired).toBe(true);
		expect(status.mode).toBe("standby");
	});

	it("isolates /v1/agent/fs/* from user /v1/fs/* workspace and enforces 202 approval on browser & CLI autoApprove (HIGH-2, HIGH-6)", async () => {
		const stateDir = makeTmpDir("naia-bridge-state-");
		const userWs = makeTmpDir("naia-bridge-user-ws-");
		const agentWs = makeTmpDir("naia-bridge-agent-ws-");

		const handle = await createBridgeServer({
			host: "127.0.0.1",
			port: 0,
			stateDir,
			workspaceAllow: [userWs, agentWs],
			workspaceDir: userWs,
			agentWorkspaceDir: agentWs,
			allowBrowser: true,
			requireApproval: true,
		});
		try {
			const base = `http://127.0.0.1:${handle.port}`;
			const pairRes = await fetch(`${base}/v1/pair/exchange`, {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ code: handle.pairingCode, label: "b-fix-3-test" }),
			});
			expect(pairRes.status).toBe(200);
			const pairData = (await pairRes.json()) as { token: string };
			const authHeaders = {
				Authorization: `Bearer ${pairData.token}`,
				"Content-Type": "application/json",
			};

			// Write to /v1/agent/fs/write -> requires 202 approval when requireApproval is true
			const writeAgentPending = await fetch(`${base}/v1/agent/fs/write`, {
				method: "POST",
				headers: authHeaders,
				body: JSON.stringify({ path: "secret.txt", text: "agent-only" }),
			});
			expect(writeAgentPending.status).toBe(202);
			const writePendingJson = (await writeAgentPending.json()) as {
				approvalId?: string;
				approvalCode?: string;
			};
			expect(typeof writePendingJson.approvalId).toBe("string");
			expect(writePendingJson.approvalId!.length).toBeGreaterThan(0);

			// Approve the agent FS write and retry with X-Naia-Approval-Token
			const decideRes = await fetch(
				`${base}/v1/approvals/${writePendingJson.approvalId}/decision`,
				{
					method: "POST",
					headers: authHeaders,
					body: JSON.stringify({
						decision: "approve",
						approvalCode: writePendingJson.approvalCode,
					}),
				},
			);
			expect(decideRes.status).toBe(200);
			const decideJson = (await decideRes.json()) as { approvalToken?: string };
			expect(typeof decideJson.approvalToken).toBe("string");

			const writeAgent = await fetch(`${base}/v1/agent/fs/write`, {
				method: "POST",
				headers: {
					...authHeaders,
					"X-Naia-Approval-Token": decideJson.approvalToken!,
				},
				body: JSON.stringify({ path: "secret.txt", text: "agent-only" }),
			});
			expect(writeAgent.status).toBe(200);

			const readAgent = await fetch(`${base}/v1/agent/fs/read?path=secret.txt`, {
				headers: { Authorization: `Bearer ${pairData.token}` },
			});
			const readAgentJson = (await readAgent.json()) as { found: boolean; dataBase64?: string };
			expect(readAgentJson.found).toBe(true);
			expect(Buffer.from(readAgentJson.dataBase64!, "base64").toString("utf8")).toBe("agent-only");

			const readUser = await fetch(`${base}/v1/fs/read?path=secret.txt`, {
				headers: { Authorization: `Bearer ${pairData.token}` },
			});
			const readUserJson = (await readUser.json()) as { found: boolean };
			expect(readUserJson.found).toBe(false);

			// /v1/browser/navigate requires 202 approval when requireApproval is true
			const navRes = await fetch(`${base}/v1/browser/navigate`, {
				method: "POST",
				headers: authHeaders,
				body: JSON.stringify({ url: "https://example.com" }),
			});
			expect(navRes.status).toBe(202);
			const navJson = (await navRes.json()) as { approvalId?: string };
			expect(typeof navJson.approvalId).toBe("string");
			expect(navJson.approvalId!.length).toBeGreaterThan(0);

			// /v1/cli/run with autoApprove: true requires 202 approval when requireApproval is true
			const cliRes = await fetch(`${base}/v1/cli/run`, {
				method: "POST",
				headers: authHeaders,
				body: JSON.stringify({ cli: "codex", prompt: "hello", autoApprove: true }),
			});
			expect(cliRes.status).toBe(202);
			const cliJson = (await cliRes.json()) as { approvalId?: string };
			expect(typeof cliJson.approvalId).toBe("string");
			expect(cliJson.approvalId!.length).toBeGreaterThan(0);
		} finally {
			await handle.close();
		}
	});

	it("blocks 3xx redirects in probeLocalVoiceEngine and relayLocalVoiceSpeech (HIGH-6)", async () => {
		const redirectFetch: typeof fetch = async () =>
			new Response(null, {
				status: 302,
				headers: { Location: "http://169.254.169.254/latest/meta-data/" },
			});
		const probe = await probeLocalVoiceEngine({
			voiceBaseUrl: "http://127.0.0.1:8910",
			fetchImpl: redirectFetch,
		});
		expect(probe.reachable).toBe(false);
		expect(probe.error).toBe("local_voice_redirect_blocked");

		const relay = await relayLocalVoiceSpeech(
			{ input: "hello" },
			{ voiceBaseUrl: "http://127.0.0.1:8910", fetchImpl: redirectFetch },
		);
		expect(relay.ok).toBe(false);
		expect(relay.status).toBe(403);
		expect(relay.error).toBe("local_voice_redirect_blocked");
	});
});
