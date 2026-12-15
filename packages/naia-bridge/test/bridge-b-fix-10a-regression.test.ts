import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ExecutionManager, resolveNaiaMcpEntrypoint } from "../src/adapters.js";
import { BridgeApprovalCoordinator, classifyExecRiskTier } from "../src/approval.js";
import type { TurnMemoryHooks } from "../src/hooks.js";
import { PairingStore } from "../src/pairing.js";
import { createRelayBridgeClient } from "../src/relay-client.js";
import { generateBridgeIdentity } from "../src/relay-protocol.js";
import { type BridgeServerHandle, createBridgeServer } from "../src/server.js";
import { createBuiltinCliPresets } from "../src/adapter-registry.js";
import { TEXT_RUNNER_ADAPTER_ID, createRegistryWithTextRunner } from "./text-runner-adapter.js";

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

describe("B-FIX-10A Regression Suite ([C1], [C2], [C4], [H1], [H2])", () => {
	let stateDir: string;
	let workspaceDir: string;
	let binDir: string;
	let handle: BridgeServerHandle | null = null;

	beforeEach(async () => {
		stateDir = await fs.mkdtemp(path.join(os.tmpdir(), "naia-bfix10a-state-"));
		workspaceDir = await fs.mkdtemp(path.join(os.tmpdir(), "naia-bfix10a-ws-"));
		binDir = await fs.mkdtemp(path.join(os.tmpdir(), "naia-bfix10a-bin-"));
	});

	afterEach(async () => {
		if (handle) {
			await handle.close();
			handle = null;
		}
		await fs.rm(stateDir, { recursive: true, force: true });
		await fs.rm(workspaceDir, { recursive: true, force: true });
		await fs.rm(binDir, { recursive: true, force: true });
	});

	it("[C1] resolves @nextain/naia-mcp and injects MCP config + NAIA_MCP_ENTRY for text-runner (claude-shaped) and codex", async () => {
		const resolved = await resolveNaiaMcpEntrypoint();
		expect(resolved).toBeTruthy();
		expect(resolved).toMatch(/naia-mcp/);

		const inspectBin = path.join(binDir, "inspect-cli.mjs");
		await fs.writeFile(
			inspectBin,
			`#!/usr/bin/env node
import fs from "node:fs";
const args = process.argv.slice(2);
const mcpIdx = args.indexOf("--mcp-config");
let mcpConfig = null;
if (mcpIdx >= 0 && args[mcpIdx + 1]) {
  mcpConfig = JSON.parse(fs.readFileSync(args[mcpIdx + 1], "utf8"));
}
let stdin = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => { stdin += chunk; });
process.stdin.on("end", () => {
  process.stdout.write(JSON.stringify({
    args,
    mcpConfig,
    mcpConfigPath: mcpIdx >= 0 ? args[mcpIdx + 1] : null,
    envEntry: process.env.NAIA_MCP_ENTRY ?? null,
  }));
});
`,
			{ mode: 0o755 },
		);

		const codexPreset = createBuiltinCliPresets().find((preset) => preset.id === "codex");
		if (!codexPreset) throw new Error("builtin codex preset missing");
		const registry = createRegistryWithTextRunner();
		registry.register({ ...codexPreset, outputFormat: "text" });
		const mgr = new ExecutionManager({
			workspaceAllow: [workspaceDir],
			mcpStateDir: stateDir,
			adapterRegistry: registry,
			resolveCliBin: (id) =>
				(id === TEXT_RUNNER_ADAPTER_ID || id === "codex" ? inspectBin : null),
		});

		// 1. text-runner (claude-shaped invocation) gets --mcp-config <tmpJson> + NAIA_MCP_ENTRY, and tmpJson is cleaned up after exit
		let claudeOut = "";
		await mgr.runChatTurn(
			{ requestId: "mcp-claude-1", adapter: TEXT_RUNNER_ADAPTER_ID, prompt: "hi", cwd: workspaceDir },
			{
				onDelta: (t) => {
					claudeOut += t;
				},
				onDone: () => {},
				onError: (c, m) => {
					throw new Error(`${c}: ${m}`);
				},
			},
		);
		const claudeInfo = JSON.parse(claudeOut) as {
			args: string[];
			mcpConfig: { mcpServers: { naia: { command: string; args: string[] } } };
			mcpConfigPath: string;
			envEntry: string;
		};
		expect(claudeInfo.args).toContain("--mcp-config");
		expect(claudeInfo.mcpConfig.mcpServers.naia.command).toBe(process.execPath);
		expect(claudeInfo.mcpConfig.mcpServers.naia.args[0]).toBe(resolved);
		expect(claudeInfo.mcpConfig.mcpServers.naia.args).toContain("--state-dir");
		expect(claudeInfo.mcpConfig.mcpServers.naia.args).toContain(stateDir);
		expect(claudeInfo.envEntry).toBe(resolved);
		await expect(fs.access(claudeInfo.mcpConfigPath)).rejects.toThrow();

		// 2. codex gets -c mcp_servers.naia.command=... and -c mcp_servers.naia.args=... + NAIA_MCP_ENTRY
		let codexOut = "";
		await mgr.runChatTurn(
			{ requestId: "mcp-codex-1", adapter: "codex", prompt: "hi", cwd: workspaceDir },
			{
				onDelta: (t) => {
					codexOut += t;
				},
				onDone: () => {},
				onError: (c, m) => {
					throw new Error(`${c}: ${m}`);
				},
			},
		);
		const codexInfo = JSON.parse(codexOut) as { args: string[]; envEntry: string };
		expect(codexInfo.args.some((a) => a.startsWith("mcp_servers.naia.command="))).toBe(true);
		expect(codexInfo.args.some((a) => a.startsWith("mcp_servers.naia.args="))).toBe(true);
		expect(codexInfo.args[codexInfo.args.length - 1]).toBe("-");
		expect(codexInfo.envEntry).toBe(resolved);

		// Retired CLI IDs are rejected rather than falling back to generic argv.
		const retiredErrors: string[] = [];
		await mgr.runChatTurn(
			{ requestId: "retired-cli-1", adapter: "gemini", prompt: "hi", cwd: workspaceDir },
			{ onDelta: () => {}, onDone: () => {}, onError: (code) => retiredErrors.push(code) },
		);
		expect(retiredErrors).toContain("invalid_adapter");
	});

	it("[C2] gates /v1/fs/{write,remove-file,remove-dir} with 202 approval and blocks session_exact on destructive exec", async () => {
		expect(classifyExecRiskTier("rm", ["-rf", "/tmp/x"])).toBe("destructive");
		expect(classifyExecRiskTier("/bin/bash", ["-c", "echo hi"])).toBe("destructive");
		expect(classifyExecRiskTier("powershell.exe", ["-Command", "ls"])).toBe("destructive");
		expect(classifyExecRiskTier("git", ["push", "--force", "origin", "main"])).toBe("destructive");
		expect(classifyExecRiskTier("git", ["reset", "--hard", "HEAD~1"])).toBe("destructive");
		expect(classifyExecRiskTier("git", ["clean", "-fd"])).toBe("destructive");
		expect(classifyExecRiskTier("git", ["status"])).toBe("standard");
		expect(classifyExecRiskTier("echo", ["hello"])).toBe("standard");
		expect(classifyExecRiskTier("node", ["-v"])).toBe("destructive");

		// Coordinator blocks session_exact grant for destructive commands
		const coord = new BridgeApprovalCoordinator();
		const rmPending = coord.createApproval({
			tool: "local_exec",
			summary: "rm file",
			digest: "d-rm",
			cwd: workspaceDir,
			argv: ["rm", "-f", "a.txt"],
			tokenId: "tok-1",
			commandBasename: "rm",
		});
		expect(rmPending.riskTier).toBe("destructive");
		const rmDecision = coord.decide(rmPending.approvalId, {
			decision: "approve",
			approvalCode: rmPending.approvalCode,
			scope: "session_exact",
		});
		expect(rmDecision.ok).toBe(true);
		expect(
			coord.hasSessionGrant({
				tokenId: "tok-1",
				tool: "local_exec",
				commandBasename: "rm",
				cwd: workspaceDir,
			}),
		).toBe(false);

		// HTTP server gates /v1/fs/write, /v1/fs/remove-file, /v1/fs/remove-dir when requireApproval: true
		handle = await createBridgeServer({
			host: "127.0.0.1",
			port: 0,
			stateDir,
			workspaceDir,
			workspaceAllow: [workspaceDir],
			requireApproval: true,
		});
		const token = await pairAndGetToken(handle.port, handle.pairingCode);
		const base = `http://127.0.0.1:${handle.port}`;
		const headers = {
			Authorization: `Bearer ${token}`,
			"Content-Type": "application/json",
		};

		// 1. /v1/fs/write -> 202
		const write202 = await fetch(`${base}/v1/fs/write`, {
			method: "POST",
			headers,
			body: JSON.stringify({ path: "sub/a.txt", text: "hello" }),
		});
		expect(write202.status).toBe(202);
		const wPending = (await write202.json()) as { approvalId: string; approvalCode: string };

		// Approving without approvalCode fails with 400
		const badApprove = await fetch(`${base}/v1/approvals/${wPending.approvalId}/decision`, {
			method: "POST",
			headers,
			body: JSON.stringify({ decision: "approve" }),
		});
		expect(badApprove.status).toBe(400);

		// Approving with approvalCode succeeds and allows retry
		const goodApprove = await fetch(`${base}/v1/approvals/${wPending.approvalId}/decision`, {
			method: "POST",
			headers,
			body: JSON.stringify({ decision: "approve", approvalCode: wPending.approvalCode }),
		});
		expect(goodApprove.status).toBe(200);
		const { approvalToken: writeTok } = (await goodApprove.json()) as { approvalToken: string };

		const writeOk = await fetch(`${base}/v1/fs/write`, {
			method: "POST",
			headers: { ...headers, "X-Naia-Approval-Token": writeTok },
			body: JSON.stringify({ path: "sub/a.txt", text: "hello" }),
		});
		expect(writeOk.status).toBe(200);

		// 2. /v1/fs/remove-file -> 202 with destructive riskTier
		const rmFile202 = await fetch(`${base}/v1/fs/remove-file`, {
			method: "POST",
			headers,
			body: JSON.stringify({ path: "sub/a.txt" }),
		});
		expect(rmFile202.status).toBe(202);
		const rmFilePending = (await rmFile202.json()) as {
			approvalId: string;
			approvalCode: string;
			riskTier: string;
		};
		expect(rmFilePending.riskTier).toBe("destructive");

		// 3. /v1/fs/remove-dir -> 202 with destructive riskTier
		const rmDir202 = await fetch(`${base}/v1/fs/remove-dir`, {
			method: "POST",
			headers,
			body: JSON.stringify({ path: "sub" }),
		});
		expect(rmDir202.status).toBe(202);
		const rmDirPending = (await rmDir202.json()) as { riskTier: string };
		expect(rmDirPending.riskTier).toBe("destructive");
	});

	it("[C4] returns 403 workspace_not_configured when workspaceAllow is empty and 403 for out-of-workspace cwd", async () => {
		// Part A: empty workspaceAllow
		handle = await createBridgeServer({
			host: "127.0.0.1",
			port: 0,
			stateDir,
			workspaceAllow: [],
		});
		const token = await pairAndGetToken(handle.port, handle.pairingCode);
		const base = `http://127.0.0.1:${handle.port}`;
		const headers = {
			Authorization: `Bearer ${token}`,
			"Content-Type": "application/json",
		};

		const agentFsRes = await fetch(`${base}/v1/agent/fs/read?path=foo.txt`, {
			headers: { Authorization: `Bearer ${token}` },
		});
		expect(agentFsRes.status).toBe(403);
		expect(((await agentFsRes.json()) as { error: string }).error).toBe(
			"workspace_not_configured",
		);

		const cliRes = await fetch(`${base}/v1/cli/run`, {
			method: "POST",
			headers,
			body: JSON.stringify({ cli: "claude", prompt: "hi" }),
		});
		expect(cliRes.status).toBe(403);
		expect(((await cliRes.json()) as { error: string }).error).toBe("workspace_not_configured");

		const chatCliRes = await fetch(`${base}/v1/chat/stream`, {
			method: "POST",
			headers,
			body: JSON.stringify({ adapter: "claude", prompt: "hi" }),
		});
		expect(chatCliRes.status).toBe(403);
		expect(((await chatCliRes.json()) as { error: string }).error).toBe(
			"workspace_not_configured",
		);

		// local-openai is exempt from workspace_not_configured
		const chatOpenAiRes = await fetch(`${base}/v1/chat/stream`, {
			method: "POST",
			headers,
			body: JSON.stringify({
				adapter: "local-openai",
				endpoint: "http://169.254.169.254",
				prompt: "hi",
			}),
		});
		expect(chatOpenAiRes.status).toBe(200); // SSE starts (then emits ssrf_blocked error event)

		await handle.close();
		handle = null;

		// Part B: out-of-workspace cwd returns 403 on both /v1/chat/stream and /v1/cli/run
		const outsideDir = await fs.mkdtemp(path.join(os.tmpdir(), "naia-bfix10a-outside-"));
		try {
			handle = await createBridgeServer({
				host: "127.0.0.1",
				port: 0,
				stateDir,
				workspaceAllow: [workspaceDir],
			});
			const tok2 = await pairAndGetToken(handle.port, handle.pairingCode);
			const h2 = { Authorization: `Bearer ${tok2}`, "Content-Type": "application/json" };

			const chatOutside = await fetch(`http://127.0.0.1:${handle.port}/v1/chat/stream`, {
				method: "POST",
				headers: h2,
				body: JSON.stringify({ adapter: "claude", prompt: "hi", cwd: outsideDir }),
			});
			expect(chatOutside.status).toBe(403);

			const cliOutside = await fetch(`http://127.0.0.1:${handle.port}/v1/cli/run`, {
				method: "POST",
				headers: h2,
				body: JSON.stringify({ cli: "claude", prompt: "hi", cwd: outsideDir }),
			});
			expect(cliOutside.status).toBe(403);
		} finally {
			await fs.rm(outsideDir, { recursive: true, force: true });
		}
	});

	it("[H1] forwards sessionId, autoApprove, status, stderr, extracted sessionId, and turnHooks in relay-client chat_stream_request", async () => {
		const mockCli = path.join(binDir, "relay-mock-claude.mjs");
		await fs.writeFile(
			mockCli,
			`#!/usr/bin/env node
let stdin = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (c) => { stdin += c; });
process.stdin.on("end", () => {
  process.stderr.write("relay-stderr-line\\n");
  process.stdout.write(JSON.stringify({ type: "init", session_id: "sess_relay_99" }) + "\\n");
  process.stdout.write("ARGS=" + JSON.stringify(process.argv.slice(2)) + " PROMPT=" + stdin.trim());
});
`,
			{ mode: 0o755 },
		);

		const pairingStore = await PairingStore.create({ stateDir });
		const { code } = pairingStore.generateCode();
		const pairRes = await pairingStore.exchangeCode(code, "127.0.0.1");
		expect(pairRes.ok).toBe(true);
		const bearerToken = pairRes.ok ? pairRes.token : "";

		const executionManager = new ExecutionManager({
			workspaceAllow: [workspaceDir],
			allowAutoApprove: true,
			mcpEntrypoint: null,
			adapterRegistry: createRegistryWithTextRunner(),
			resolveCliBin: (id) => (id === TEXT_RUNNER_ADAPTER_ID ? mockCli : null),
		});

		const afterTurnCalls: Array<{ userText: string; assistantText: string }> = [];
		const turnHooks: TurnMemoryHooks = {
			beforeTurn: async (input) => ({
				prompt: `[HOOKED] ${input.prompt ?? ""}`,
			}),
			afterTurn: async (input) => {
				afterTurnCalls.push({
					userText: input.userText,
					assistantText: input.assistantText,
				});
			},
		};

		// Fake WebSocket capturing sent frames and delivering synthetic relay frames
		const sentFrames: Array<Record<string, unknown>> = [];
		const listeners = new Map<string, Array<(ev: unknown) => void>>();
		const fakeWs = {
			readyState: WebSocket.OPEN,
			send: (data: string) => {
				sentFrames.push(JSON.parse(data) as Record<string, unknown>);
			},
			close: () => {},
			addEventListener: (type: string, fn: (ev: unknown) => void) => {
				const list = listeners.get(type) ?? [];
				list.push(fn);
				listeners.set(type, list);
			},
		} as unknown as WebSocket;

		const emitWs = (type: string, ev: unknown) => {
			for (const fn of listeners.get(type) ?? []) {
				fn(ev);
			}
		};

		const client = createRelayBridgeClient({
			relayUrl: "ws://127.0.0.1:19999",
			identity: generateBridgeIdentity(),
			pairingStore,
			executionManager,
			turnHooks,
			workspaceAllow: [workspaceDir],
			heartbeatMs: 0,
			webSocketFactory: () => fakeWs,
		});
		client.ready.catch(() => {});

		try {
			emitWs("open", {});
			emitWs("message", {
				data: JSON.stringify({
					type: "chat_stream_request",
					requestId: "relay-h1-1",
					bearerToken,
					adapter: TEXT_RUNNER_ADAPTER_ID,
					prompt: "hello relay",
					cwd: workspaceDir,
					sessionId: "sess_prev_1",
					autoApprove: true,
				}),
			});

			// Wait until chat_done arrives
			for (let i = 0; i < 60; i++) {
				if (sentFrames.some((f) => f.type === "chat_done" && f.requestId === "relay-h1-1")) {
					break;
				}
				await new Promise((r) => setTimeout(r, 25));
			}

			const doneFrame = sentFrames.find(
				(f) => f.type === "chat_done" && f.requestId === "relay-h1-1",
			);
			expect(doneFrame).toBeDefined();
			expect(doneFrame?.sessionId).toBe("sess_relay_99");

			const statusFrame = sentFrames.find(
				(f) => f.type === "rpc_chunk" && f.event === "status" && f.requestId === "relay-h1-1",
			);
			expect(statusFrame).toBeDefined();

			const stderrFrame = sentFrames.find(
				(f) => f.type === "rpc_chunk" && f.event === "stderr" && f.requestId === "relay-h1-1",
			);
			expect(stderrFrame).toBeDefined();
			expect((stderrFrame?.data as { text?: string })?.text).toContain("relay-stderr-line");

			const deltas = sentFrames
				.filter((f) => f.type === "chat_delta" && f.requestId === "relay-h1-1")
				.map((f) => String(f.text))
				.join("");
			expect(deltas).toContain("--dangerously-skip-permissions");
			expect(deltas).toContain("--resume");
			expect(deltas).toContain("sess_prev_1");
			expect(deltas).toContain("PROMPT=[HOOKED] hello relay");

			// Wait briefly for async afterTurn
			for (let i = 0; i < 20 && afterTurnCalls.length === 0; i++) {
				await new Promise((r) => setTimeout(r, 15));
			}
			expect(afterTurnCalls).toHaveLength(1);
			expect(afterTurnCalls[0].userText).toBe("hello relay");
			expect(afterTurnCalls[0].assistantText).toContain("PROMPT=[HOOKED] hello relay");
		} finally {
			await client.close();
		}
	});

	it("[H2] emits audit log entries for /v1/fs/*, /v1/browser/*, and /v1/chat/stream", async () => {
		const mockCli = path.join(binDir, "audit-mock-claude.mjs");
		await fs.writeFile(
			mockCli,
			`#!/usr/bin/env node
let stdin = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => { stdin += chunk; });
process.stdin.on("end", () => { process.stdout.write("audit-ok"); });
`,
			{ mode: 0o755 },
		);

		handle = await createBridgeServer({
			host: "127.0.0.1",
			port: 0,
			stateDir,
			workspaceDir,
			workspaceAllow: [workspaceDir],
			requireApproval: false,
			allowBrowser: false,
			mcpEntrypoint: null,
			adapterRegistry: createRegistryWithTextRunner(),
			resolveCliBin: (id) => (id === TEXT_RUNNER_ADAPTER_ID ? mockCli : null),
		});
		const token = await pairAndGetToken(handle.port, handle.pairingCode);
		const base = `http://127.0.0.1:${handle.port}`;
		const headers = {
			Authorization: `Bearer ${token}`,
			"Content-Type": "application/json",
		};

		// 1. /v1/fs/write + /v1/fs/remove-file + error
		expect(
			(
				await fetch(`${base}/v1/fs/write`, {
					method: "POST",
					headers,
					body: JSON.stringify({ path: "audit.txt", text: "123" }),
				})
			).status,
		).toBe(200);
		expect(
			(
				await fetch(`${base}/v1/fs/remove-file`, {
					method: "POST",
					headers,
					body: JSON.stringify({ path: "audit.txt" }),
				})
			).status,
		).toBe(200);
		expect(
			(
				await fetch(`${base}/v1/fs/write`, {
					method: "POST",
					headers,
					body: JSON.stringify({ path: "../escape.txt", text: "nope" }),
				})
			).status,
		).toBe(403);

		// 2. /v1/browser/navigate (disabled -> browser_error audit entry)
		expect(
			(
				await fetch(`${base}/v1/browser/navigate`, {
					method: "POST",
					headers,
					body: JSON.stringify({ url: "https://example.com" }),
				})
			).status,
		).toBe(403);

		// 3. /v1/chat/stream turn
		const chatRes = await fetch(`${base}/v1/chat/stream`, {
			method: "POST",
			headers,
			body: JSON.stringify({ adapter: TEXT_RUNNER_ADAPTER_ID, prompt: "audit me", cwd: workspaceDir }),
		});
		expect(chatRes.status).toBe(200);
		expect(await chatRes.text()).toContain("audit-ok");

		await handle.auditLogger.flush();
		const auditRaw = await fs.readFile(path.join(stateDir, "audit.jsonl"), "utf8");
		const events = auditRaw
			.trim()
			.split("\n")
			.map((line) => JSON.parse(line) as { event: string; path: string; status: number });

		expect(events.some((e) => e.event === "fs_write" && e.status === 200)).toBe(true);
		expect(events.some((e) => e.event === "fs_remove_file" && e.status === 200)).toBe(true);
		expect(events.some((e) => e.event === "fs_error" && e.status === 403)).toBe(true);
		expect(events.some((e) => e.event === "browser_error" && e.status === 403)).toBe(true);
		expect(events.some((e) => e.event === "chat_stream" && e.status === 200)).toBe(true);
	});
});
