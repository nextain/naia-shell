import crypto from "node:crypto";
import fs from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createBuiltinCliPresets } from "../src/adapter-registry.js";
import { ExecutionManager } from "../src/adapters.js";
import {
	BridgeApprovalCoordinator,
	classifyExecRiskTier,
	computeApprovalDigest,
} from "../src/approval.js";
import { browserNavigate } from "../src/browser-cdp.js";
import type { TurnMemoryHooks } from "../src/hooks.js";
import { PairingStore } from "../src/pairing.js";
import { createRelayBridgeClient } from "../src/relay-client.js";
import { generateBridgeIdentity, parseRelayFrame } from "../src/relay-protocol.js";
import { createRelayServer } from "../src/relay-server.js";
import { type BridgeServerHandle, createBridgeServer } from "../src/server.js";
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

function waitForOpen(ws: WebSocket, timeoutMs = 5000): Promise<void> {
	return new Promise((resolve, reject) => {
		if (ws.readyState === WebSocket.OPEN) {
			resolve();
			return;
		}
		const timer = setTimeout(() => reject(new Error("WebSocket open timeout")), timeoutMs);
		ws.addEventListener(
			"open",
			() => {
				clearTimeout(timer);
				resolve();
			},
			{ once: true },
		);
		ws.addEventListener(
			"error",
			(err) => {
				clearTimeout(timer);
				reject(err);
			},
			{ once: true },
		);
	});
}

function encodeWsTextFrame(text: string): Buffer {
	const payload = Buffer.from(text, "utf8");
	if (payload.length < 126) {
		return Buffer.concat([Buffer.from([0x81, payload.length]), payload]);
	}
	const header = Buffer.alloc(4);
	header[0] = 0x81;
	header[1] = 126;
	header.writeUInt16BE(payload.length, 2);
	return Buffer.concat([header, payload]);
}

function decodeWsClientFrame(buf: Buffer): string | null {
	if (buf.length < 6) return null;
	const masked = (buf[1] & 0x80) !== 0;
	let len = buf[1] & 0x7f;
	let offset = 2;
	if (len === 126) {
		len = buf.readUInt16BE(2);
		offset = 4;
	}
	if (!masked || buf.length < offset + 4 + len) return null;
	const mask = buf.subarray(offset, offset + 4);
	const data = Buffer.alloc(len);
	for (let i = 0; i < len; i++) {
		data[i] = buf[offset + 4 + i] ^ mask[i % 4];
	}
	return data.toString("utf8");
}

describe("B-FIX-11A Round 9 Regression Suite ([R9-C1], [R9-H1..H4], [R9-M1], [R9-M4b])", () => {
	let stateDir: string;
	let workspaceDir: string;
	let binDir: string;
	let handle: BridgeServerHandle | null = null;
	const cleanups: Array<() => Promise<void> | void> = [];

	beforeEach(async () => {
		stateDir = await fs.mkdtemp(path.join(os.tmpdir(), "naia-bfix11a-state-"));
		workspaceDir = await fs.mkdtemp(path.join(os.tmpdir(), "naia-bfix11a-ws-"));
		binDir = await fs.mkdtemp(path.join(os.tmpdir(), "naia-bfix11a-bin-"));
	});

	afterEach(async () => {
		while (cleanups.length > 0) {
			const fn = cleanups.pop();
			if (fn) await fn();
		}
		if (handle) {
			await handle.close();
			handle = null;
		}
		await fs.rm(stateDir, { recursive: true, force: true });
		await fs.rm(workspaceDir, { recursive: true, force: true });
		await fs.rm(binDir, { recursive: true, force: true });
	});

	it("[R9-C1] agy builtin preset has capabilities.mcp=false and NEVER emits --mcp-config even when mcpConfigPath is supplied", async () => {
		const presets = createBuiltinCliPresets();
		const agy = presets.find((p) => p.id === "agy");
		const claude = presets.find((p) => p.id === "claude");
		const codex = presets.find((p) => p.id === "codex");

		expect(agy).toBeDefined();
		expect(claude).toBeDefined();
		expect(codex).toBeDefined();

		expect(agy?.capabilities?.mcp).toBe(false);
		expect(claude?.capabilities?.mcp).toBe(true);
		expect(codex?.capabilities?.mcp).toBe(true);

		const agyArgv = agy!.buildInvocation(
			{ requestId: "r-agy", adapter: "agy", prompt: "hello", model: "gemini-2.5-pro", sessionId: "sess_1" },
			{ mcpConfigPath: "/tmp/should-never-appear.json", allowAutoApprove: true },
		);
		expect(agyArgv).not.toContain("--mcp-config");
		expect(agyArgv).not.toContain("/tmp/should-never-appear.json");

		const claudeArgv = claude!.buildInvocation(
			{ requestId: "r-claude", adapter: "claude", prompt: "hello" },
			{ mcpConfigPath: "/tmp/claude-mcp.json" },
		);
		expect(claudeArgv).toContain("--mcp-config");
		expect(claudeArgv).toContain("/tmp/claude-mcp.json");

		const codexArgv = codex!.buildInvocation(
			{ requestId: "r-codex", adapter: "codex", prompt: "hello" },
			{ mcpServerCommand: "/usr/bin/node", mcpServerArgs: ["/tmp/mcp.mjs"] },
		);
		expect(codexArgv.some((a) => a.startsWith("mcp_servers.naia.command="))).toBe(true);

		// Also verify end-to-end inside ExecutionManager.runChatTurn for agy
		const mockAgy = path.join(binDir, "mock-agy.mjs");
		await fs.writeFile(
			mockAgy,
			`#!/usr/bin/env node
process.stdin.resume();
process.stdin.on("end", () => {
  process.stdout.write(JSON.stringify({ args: process.argv.slice(2), mcpEnv: process.env.NAIA_MCP_ENTRY ?? null }));
});
`,
			{ mode: 0o755 },
		);

		const mgr = new ExecutionManager({
			workspaceAllow: [workspaceDir],
			mcpEntrypoint: "/tmp/fake-naia-mcp.mjs",
			resolveCliBin: (id) => (id === "agy" ? mockAgy : null),
		});

		let out = "";
		let errCode: string | null = null;
		await mgr.runChatTurn(
			{ requestId: "r-agy-exec", adapter: "agy", prompt: "probe" },
			{
				onDelta: (t) => {
					out += t;
				},
				onDone: () => {},
				onError: (c) => {
					errCode = c;
				},
			},
		);
		expect(errCode).toBeNull();
		const parsed = JSON.parse(out.trim()) as { args: string[]; mcpEnv: string | null };
		expect(parsed.args).not.toContain("--mcp-config");
		expect(parsed.mcpEnv).toBeNull();
	});

	it("[R9-H1][R9-H2] real client <-> relay-server <-> relay-client roundtrip preserves sessionId, memoryNamespace, chat_done.sessionId, and enforces workspace_not_configured + requireApproval", async () => {
		// Unit check parseRelayFrame validation
		expect(
			parseRelayFrame(
				JSON.stringify({
					type: "chat_stream_request",
					requestId: "r1",
					bearerToken: "tok",
					adapter: "claude",
					sessionId: "bad session id!",
				}),
			).ok,
		).toBe(false);
		expect(
			parseRelayFrame(
				JSON.stringify({
					type: "chat_stream_request",
					requestId: "r1",
					bearerToken: "tok",
					adapter: "claude",
					autoApprove: "yes",
				}),
			).ok,
		).toBe(false);
		expect(
			parseRelayFrame(
				JSON.stringify({
					type: "chat_done",
					requestId: "r1",
					sessionId: "invalid id!!",
				}),
			).ok,
		).toBe(false);

		const mockCli = path.join(binDir, "relay-roundtrip-claude.mjs");
		await fs.writeFile(
			mockCli,
			`#!/usr/bin/env node
const args = process.argv.slice(2);
let stdin = "";
process.stdin.on("data", (c) => { stdin += c.toString("utf8"); });
process.stdin.on("end", () => {
  process.stdout.write(JSON.stringify({ type: "system", session_id: "sess_roundtrip_77" }) + "\\n");
  process.stdout.write(JSON.stringify({ args, cwd: process.cwd(), stdin }) + "\\n");
});
`,
			{ mode: 0o755 },
		);

		const relayServer = await createRelayServer({ host: "127.0.0.1", port: 0 });
		cleanups.push(() => relayServer.close());

		// Part A: Bridge with workspaceAllow + requireApproval + approvalCoordinator + turnHooks
		const pairingStore = await PairingStore.create({ stateDir });
		const { code } = pairingStore.generateCode();
		const exchanged = await pairingStore.exchangeCode(code, "127.0.0.1");
		expect(exchanged.ok).toBe(true);
		const bearerToken = exchanged.ok ? exchanged.token : "";
		const verified = pairingStore.verifyToken(bearerToken);
		expect(verified.valid).toBe(true);
		const tokenId = verified.tokenId!;

		const approvalCoordinator = new BridgeApprovalCoordinator();
		const executionManager = new ExecutionManager({
			workspaceAllow: [workspaceDir],
			allowAutoApprove: true,
			mcpEntrypoint: null,
			adapterRegistry: createRegistryWithTextRunner(),
			resolveCliBin: (id) => (id === TEXT_RUNNER_ADAPTER_ID ? mockCli : null),
		});

		const observedNamespaces: Array<string | undefined> = [];
		const turnHooks: TurnMemoryHooks = {
			beforeTurn: async (input) => {
				observedNamespaces.push(input.namespace);
				return { prompt: `[NS:${input.namespace ?? "none"}] ${input.prompt ?? ""}` };
			},
			afterTurn: async (input) => {
				observedNamespaces.push(`after:${input.namespace ?? "none"}`);
			},
		};

		const identity = generateBridgeIdentity();
		const bridgeClient = createRelayBridgeClient({
			relayUrl: relayServer.url,
			identity,
			pairingStore,
			executionManager,
			turnHooks,
			workspaceAllow: [workspaceDir],
			requireApproval: true,
			approvalCoordinator,
			pairingCode: code,
			heartbeatMs: 5000,
		});
		cleanups.push(() => bridgeClient.close());
		await bridgeClient.ready;

		const clientWs = new WebSocket(`${relayServer.url}/relay/client?bridgeId=${identity.bridgeId}`);
		cleanups.push(() => {
			if (clientWs.readyState === WebSocket.OPEN || clientWs.readyState === WebSocket.CONNECTING) {
				clientWs.close();
			}
		});
		await waitForOpen(clientWs);

		const received: Array<Record<string, unknown>> = [];
		clientWs.addEventListener("message", (ev) => {
			received.push(JSON.parse(String(ev.data)) as Record<string, unknown>);
		});

		const waitForFrame = async (
			predicate: (f: Record<string, unknown>) => boolean,
			timeoutMs = 5000,
		) => {
			const start = Date.now();
			while (Date.now() - start < timeoutMs) {
				const found = received.find(predicate);
				if (found) return found;
				await new Promise((r) => setTimeout(r, 20));
			}
			throw new Error(`Timed out waiting for relay frame; received=${JSON.stringify(received)}`);
		};

		// 1. autoApprove: true WITHOUT approvalToken/grant -> blocked by requireApproval
		clientWs.send(
			JSON.stringify({
				type: "chat_stream_request",
				requestId: "req-blocked-approve",
				bearerToken,
				adapter: TEXT_RUNNER_ADAPTER_ID,
				prompt: "need approval",
				autoApprove: true,
			}),
		);
		const blockedErr = await waitForFrame(
			(f) => f.type === "chat_error" && f.requestId === "req-blocked-approve",
		);
		expect(blockedErr.code).toBe("approval_required");

		// 2. Mint valid approvalToken for exact digest and send with sessionId + memoryNamespace (omitting cwd -> defaults to workspaceAllow[0])
		const realWsDir = await fs.realpath(workspaceDir);
		const digest = computeApprovalDigest({
			tokenId,
			method: "POST",
			path: "/v1/chat/stream",
			body: {
				adapter: TEXT_RUNNER_ADAPTER_ID,
				prompt: "approved turn",
				messages: [],
				model: "",
				target: "",
				endpoint: "",
				cwd: realWsDir,
				autoApprove: true,
			},
		});
		const pending = approvalCoordinator.createApproval({
			tool: "cli_auto_approve",
			summary: "Relay approve test",
			digest,
			cwd: realWsDir,
			tokenId,
			commandBasename: "claude",
		});
		const approved = approvalCoordinator.decide(pending.approvalId, {
			decision: "approve",
			approvalCode: pending.approvalCode,
		});
		expect(approved.ok).toBe(true);
		const approvalToken = approved.approvalToken ?? "";

		clientWs.send(
			JSON.stringify({
				type: "chat_stream_request",
				requestId: "req-approved-rt",
				bearerToken,
				adapter: TEXT_RUNNER_ADAPTER_ID,
				prompt: "approved turn",
				sessionId: "sess_in_42",
				memoryNamespace: "ns-alpha",
				autoApprove: true,
				approvalToken,
			}),
		);

		const doneFrame = await waitForFrame(
			(f) => f.type === "chat_done" && f.requestId === "req-approved-rt",
		);
		expect(doneFrame.sessionId).toBe("sess_roundtrip_77");

		const deltas = received
			.filter((f) => f.type === "chat_delta" && f.requestId === "req-approved-rt")
			.map((f) => String(f.text))
			.join("");
		expect(deltas).toContain("--dangerously-skip-permissions");
		expect(deltas).toContain("--resume");
		expect(deltas).toContain("sess_in_42");
		expect(deltas).toContain("[NS:ns-alpha] approved turn");
		expect(deltas).toContain(realWsDir);
		expect(observedNamespaces).toContain("ns-alpha");

		// Part B: Bridge with empty workspaceAllow -> workspace_not_configured error frame
		const identity2 = generateBridgeIdentity();
		const bridgeClientNoWs = createRelayBridgeClient({
			relayUrl: relayServer.url,
			identity: identity2,
			pairingStore,
			executionManager: new ExecutionManager({ workspaceAllow: [] }),
			workspaceAllow: [],
			pairingCode: code,
			heartbeatMs: 5000,
		});
		cleanups.push(() => bridgeClientNoWs.close());
		await bridgeClientNoWs.ready;

		const clientWs2 = new WebSocket(`${relayServer.url}/relay/client?bridgeId=${identity2.bridgeId}`);
		cleanups.push(() => {
			if (clientWs2.readyState === WebSocket.OPEN || clientWs2.readyState === WebSocket.CONNECTING) {
				clientWs2.close();
			}
		});
		await waitForOpen(clientWs2);
		const received2: Array<Record<string, unknown>> = [];
		clientWs2.addEventListener("message", (ev) => {
			received2.push(JSON.parse(String(ev.data)) as Record<string, unknown>);
		});
		clientWs2.send(
			JSON.stringify({
				type: "chat_stream_request",
				requestId: "req-no-ws",
				bearerToken,
				adapter: "claude",
				prompt: "hi",
			}),
		);
		let noWsErr: Record<string, unknown> | undefined;
		for (let i = 0; i < 100; i++) {
			noWsErr = received2.find((f) => f.type === "chat_error" && f.requestId === "req-no-ws");
			if (noWsErr) break;
			await new Promise((r) => setTimeout(r, 20));
		}
		expect(noWsErr?.code).toBe("workspace_not_configured");
	});

	it("[R9-H3] defaults omitted cwd to workspaceAllow[0] on /v1/cli/run, /v1/chat/stream, and ExecutionManager.runChatTurn, and fails closed when workspaceAllow is empty", async () => {
		const mockCli = path.join(binDir, "cwd-echo-claude.mjs");
		await fs.writeFile(
			mockCli,
			`#!/usr/bin/env node
process.stdin.resume();
process.stdin.on("end", () => {
  process.stdout.write("CWD=" + process.cwd());
});
`,
			{ mode: 0o755 },
		);

		const realWsDir = await fs.realpath(workspaceDir);

		// 1. ExecutionManager fail-closed when workspaceAllow is empty
		const emptyMgr = new ExecutionManager({
			workspaceAllow: [],
			mcpEntrypoint: null,
			resolveCliBin: (id) => (id === "claude" ? mockCli : null),
		});
		let emptyErr: string | null = null;
		await emptyMgr.runChatTurn(
			{ requestId: "r-empty-ws", adapter: "claude", prompt: "hi" },
			{
				onDelta: () => {},
				onDone: () => {},
				onError: (c) => {
					emptyErr = c;
				},
			},
		);
		expect(emptyErr).toBe("workspace_not_configured");

		// 2. HTTP /v1/cli/run and /v1/chat/stream with omitted cwd default to workspaceAllow[0]
		handle = await createBridgeServer({
			host: "127.0.0.1",
			port: 0,
			stateDir,
			workspaceAllow: [workspaceDir],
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

		const cliRes = await fetch(`${base}/v1/cli/run`, {
			method: "POST",
			headers,
			body: JSON.stringify({ cli: TEXT_RUNNER_ADAPTER_ID, prompt: "check cwd" }),
		});
		expect(cliRes.status).toBe(200);
		expect(await cliRes.text()).toContain(`CWD=${realWsDir}`);

		const chatRes = await fetch(`${base}/v1/chat/stream`, {
			method: "POST",
			headers,
			body: JSON.stringify({ adapter: TEXT_RUNNER_ADAPTER_ID, prompt: "check cwd" }),
		});
		expect(chatRes.status).toBe(200);
		expect(await chatRes.text()).toContain(`CWD=${realWsDir}`);
	});

	it("[R9-H4] rejects non-string args on /v1/exec with 400 invalid_args and safely handles non-strings in classifyExecRiskTier", async () => {
		// Direct unit check on classifyExecRiskTier defensive handling
		expect(classifyExecRiskTier("git", [123 as unknown as string, "status"])).toBe("standard");
		expect(
			classifyExecRiskTier("git", [null as unknown as string, "push", "--force"]),
		).toBe("destructive");

		handle = await createBridgeServer({
			host: "127.0.0.1",
			port: 0,
			stateDir,
			workspaceAllow: [workspaceDir],
			allowExec: true,
			requireApproval: true,
		});
		const token = await pairAndGetToken(handle.port, handle.pairingCode);
		const base = `http://127.0.0.1:${handle.port}`;
		const headers = {
			Authorization: `Bearer ${token}`,
			"Content-Type": "application/json",
		};

		const badElemRes = await fetch(`${base}/v1/exec`, {
			method: "POST",
			headers,
			body: JSON.stringify({ command: "echo", args: [123, null], cwd: workspaceDir }),
		});
		expect(badElemRes.status).toBe(400);
		expect(((await badElemRes.json()) as { error: string }).error).toBe("invalid_args");

		const badTypeRes = await fetch(`${base}/v1/exec`, {
			method: "POST",
			headers,
			body: JSON.stringify({ command: "echo", args: "not-an-array", cwd: workspaceDir }),
		});
		expect(badTypeRes.status).toBe(400);
		expect(((await badTypeRes.json()) as { error: string }).error).toBe("invalid_args");
	});

	it("[R9-M1] binds approval digest to messages/model/target/endpoint on /v1/chat/stream and model on /v1/cli/run", async () => {
		const mockCli = path.join(binDir, "digest-mock-claude.mjs");
		await fs.writeFile(
			mockCli,
			`#!/usr/bin/env node
process.stdin.resume();
process.stdin.on("end", () => { process.stdout.write("ok"); });
`,
			{ mode: 0o755 },
		);

		handle = await createBridgeServer({
			host: "127.0.0.1",
			port: 0,
			stateDir,
			workspaceAllow: [workspaceDir],
			requireApproval: true,
			allowAutoApprove: true,
			mcpEntrypoint: null,
			resolveCliBin: (id) => (id === "claude" ? mockCli : null),
		});
		const token = await pairAndGetToken(handle.port, handle.pairingCode);
		const base = `http://127.0.0.1:${handle.port}`;
		const headers = {
			Authorization: `Bearer ${token}`,
			"Content-Type": "application/json",
		};

		// 1. /v1/chat/stream: request approval for model-a + messages "safe"
		const pendingRes = await fetch(`${base}/v1/chat/stream`, {
			method: "POST",
			headers,
			body: JSON.stringify({
				adapter: "claude",
				model: "model-a",
				messages: [{ role: "user", content: "safe" }],
				cwd: workspaceDir,
				autoApprove: true,
			}),
		});
		expect(pendingRes.status).toBe(202);
		const pending = (await pendingRes.json()) as { approvalId: string; approvalCode: string };

		const approveRes = await fetch(`${base}/v1/approvals/${pending.approvalId}/decision`, {
			method: "POST",
			headers,
			body: JSON.stringify({ decision: "approve", approvalCode: pending.approvalCode }),
		});
		expect(approveRes.status).toBe(200);
		const { approvalToken } = (await approveRes.json()) as { approvalToken: string };

		// Mutating messages or model must NOT accept the approval token -> returns 202 again
		const tamperedMsgRes = await fetch(`${base}/v1/chat/stream`, {
			method: "POST",
			headers: { ...headers, "X-Naia-Approval-Token": approvalToken },
			body: JSON.stringify({
				adapter: "claude",
				model: "model-a",
				messages: [{ role: "user", content: "tampered" }],
				cwd: workspaceDir,
				autoApprove: true,
			}),
		});
		expect(tamperedMsgRes.status).toBe(202);

		const tamperedModelRes = await fetch(`${base}/v1/chat/stream`, {
			method: "POST",
			headers: { ...headers, "X-Naia-Approval-Token": approvalToken },
			body: JSON.stringify({
				adapter: "claude",
				model: "model-b",
				messages: [{ role: "user", content: "safe" }],
				cwd: workspaceDir,
				autoApprove: true,
			}),
		});
		expect(tamperedModelRes.status).toBe(202);

		// 2. /v1/cli/run: approval token bound to model-a is rejected when model changes to model-b
		const cliPendingRes = await fetch(`${base}/v1/cli/run`, {
			method: "POST",
			headers,
			body: JSON.stringify({
				cli: "claude",
				prompt: "hi",
				model: "model-a",
				cwd: workspaceDir,
				autoApprove: true,
			}),
		});
		expect(cliPendingRes.status).toBe(202);
		const cliPending = (await cliPendingRes.json()) as {
			approvalId: string;
			approvalCode: string;
		};
		const cliApproveRes = await fetch(`${base}/v1/approvals/${cliPending.approvalId}/decision`, {
			method: "POST",
			headers,
			body: JSON.stringify({ decision: "approve", approvalCode: cliPending.approvalCode }),
		});
		expect(cliApproveRes.status).toBe(200);
		const { approvalToken: cliTok } = (await cliApproveRes.json()) as { approvalToken: string };

		const cliTamperedModel = await fetch(`${base}/v1/cli/run`, {
			method: "POST",
			headers: { ...headers, "X-Naia-Approval-Token": cliTok },
			body: JSON.stringify({
				cli: "claude",
				prompt: "hi",
				model: "model-b",
				cwd: workspaceDir,
				autoApprove: true,
			}),
		});
		expect(cliTamperedModel.status).toBe(202);
	});

	it("[R9-M4b] accepts IPv6 loopback [::1] CDP WebSocket URLs", async () => {
		const upgradedSockets = new Set<import("node:stream").Duplex>();
		let ipv6Port = 0;
		const ipv6Cdp = http.createServer((req, res) => {
			if (req.url === "/json/list") {
				res.writeHead(200, { "Content-Type": "application/json" });
				res.end(
					JSON.stringify([
						{
							id: "page-v6",
							type: "page",
							title: "IPv6 Page",
							url: "https://example.com",
							webSocketDebuggerUrl: `ws://[::1]:${ipv6Port}/devtools/page/page-v6`,
						},
					]),
				);
				return;
			}
			res.writeHead(404);
			res.end();
		});
		ipv6Cdp.on("upgrade", (req, socket) => {
			upgradedSockets.add(socket);
			socket.on("close", () => upgradedSockets.delete(socket));
			const key = req.headers["sec-websocket-key"];
			if (!key) {
				socket.destroy();
				return;
			}
			const accept = crypto
				.createHash("sha1")
				.update(`${key}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`)
				.digest("base64");
			socket.write(
				"HTTP/1.1 101 Switching Protocols\r\n" +
					"Upgrade: websocket\r\n" +
					"Connection: Upgrade\r\n" +
					`Sec-WebSocket-Accept: ${accept}\r\n\r\n`,
			);
			socket.on("data", (chunk: Buffer) => {
				const text = decodeWsClientFrame(chunk);
				if (!text) return;
				const cmd = JSON.parse(text) as { id: number; method: string };
				socket.write(encodeWsTextFrame(JSON.stringify({ id: cmd.id, result: { frameId: "v6-frame" } })));
			});
		});

		await new Promise<void>((resolve) => {
			ipv6Cdp.listen(0, "::1", () => {
				const addr = ipv6Cdp.address();
				if (addr && typeof addr === "object") {
					ipv6Port = addr.port;
				}
				resolve();
			});
		});
		cleanups.push(async () => {
			for (const s of upgradedSockets) s.destroy();
			await new Promise<void>((resolve) => ipv6Cdp.close(() => resolve()));
		});

		const navResult = await browserNavigate("https://example.com/v6", {
			allowBrowser: true,
			cdpUrl: `http://[::1]:${ipv6Port}`,
			lookupImpl: async () => [{ address: "93.184.216.34", family: 4 }],
		});
		expect(navResult.ok).toBe(true);
		expect(navResult.targetId).toBe("page-v6");
		expect(navResult.frameId).toBe("v6-frame");
	});
});
