import fs from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ExecutionManager } from "../src/adapters.js";
import { classifyExecRiskTier } from "../src/approval.js";
import { PairingStore } from "../src/pairing.js";
import { createRelayBridgeClient } from "../src/relay-client.js";
import { generateBridgeIdentity } from "../src/relay-protocol.js";
import { createRelayServer } from "../src/relay-server.js";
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

describe("B-FIX-12 Round 10 Regression Suite ([R10-H2], [R10-M1], [R10-M2], [R10-L1])", () => {
	let stateDir: string;
	let workspaceDir: string;
	let handle: BridgeServerHandle | null = null;
	const cleanups: Array<() => Promise<void> | void> = [];

	beforeEach(async () => {
		stateDir = await fs.mkdtemp(path.join(os.tmpdir(), "naia-bfix12-state-"));
		workspaceDir = await fs.mkdtemp(path.join(os.tmpdir(), "naia-bfix12-ws-"));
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
	});

	it("[R10-H2] emits terminal rpc_chunk event:'done' on OpenAI [DONE] SSE EOF and cleans up relay-server requestToClient, and emits event:'error' on premature upstream drop", async () => {
		const upstreamServer = http.createServer((req, res) => {
			if (req.url === "/v1/openai-sse") {
				res.writeHead(200, {
					"Content-Type": "text/event-stream",
					"Cache-Control": "no-cache",
				});
				res.write('data: {"choices":[{"delta":{"content":"hello"}}]}\n\n');
				res.write("data: [DONE]\n\n");
				res.end();
				return;
			}
			if (req.url === "/v1/broken-sse") {
				res.writeHead(200, {
					"Content-Type": "text/event-stream",
					"Transfer-Encoding": "chunked",
				});
				res.write('data: {"choices":[{"delta":{"content":"partial"}}]}\n\n');
				// Abruptly destroy the underlying socket mid-stream without EOF chunk
				setTimeout(() => {
					res.socket?.destroy();
				}, 25);
				return;
			}
			res.writeHead(404);
			res.end();
		});
		await new Promise<void>((resolve) => upstreamServer.listen(0, "127.0.0.1", resolve));
		cleanups.push(
			() =>
				new Promise<void>((resolve) => {
					upstreamServer.close(() => resolve());
				}),
		);
		const upstreamAddr = upstreamServer.address();
		if (!upstreamAddr || typeof upstreamAddr === "string") {
			throw new Error("Expected TCP address");
		}
		const upstreamUrl = `http://127.0.0.1:${upstreamAddr.port}`;

		const relayServer = await createRelayServer({ host: "127.0.0.1", port: 0 });
		cleanups.push(() => relayServer.close());

		const pairingStore = await PairingStore.create({ stateDir });
		const { code } = pairingStore.generateCode();
		const pairResult = await pairingStore.exchangeCode(code, "127.0.0.1");
		if (!pairResult.ok) throw new Error("Pairing failed");
		const token = pairResult.token;

		const identity = generateBridgeIdentity();
		const bridgeClient = createRelayBridgeClient({
			relayUrl: relayServer.url,
			bridgeId: identity.bridgeId,
			identity,
			pairingStore,
			executionManager: new ExecutionManager(),
			pairingCode: code,
			localBaseUrl: upstreamUrl,
		});
		cleanups.push(() => bridgeClient.close());
		await bridgeClient.ready;

		const clientWs = new WebSocket(
			`${relayServer.url}/relay/client?bridgeId=${encodeURIComponent(identity.bridgeId)}`,
		);
		cleanups.push(() => {
			if (clientWs.readyState === WebSocket.OPEN || clientWs.readyState === WebSocket.CONNECTING) {
				clientWs.close();
			}
		});
		await waitForOpen(clientWs);

		// 1. OpenAI SSE stream ending in data: [DONE]\n\n without explicit event: done
		const reqId1 = "r10-h2-openai-sse";
		const frames1: Array<Record<string, unknown>> = [];
		const done1 = new Promise<void>((resolve, reject) => {
			const timer = setTimeout(() => reject(new Error("Timed out waiting for done")), 5000);
			const onMsg = (ev: MessageEvent) => {
				const frame = JSON.parse(String(ev.data)) as Record<string, unknown>;
				if (frame.requestId !== reqId1) return;
				frames1.push(frame);
				if (frame.type === "rpc_chunk" && frame.event === "done") {
					clearTimeout(timer);
					clientWs.removeEventListener("message", onMsg);
					resolve();
				}
			};
			clientWs.addEventListener("message", onMsg);
		});

		clientWs.send(
			JSON.stringify({
				type: "rpc_request",
				requestId: reqId1,
				method: "POST",
				path: "/v1/openai-sse",
				token,
				stream: true,
			}),
		);
		await done1;

		expect(frames1.map((f) => ({ type: f.type, event: f.event, data: f.data }))).toEqual([
			{ type: "rpc_chunk", event: "delta", data: { choices: [{ delta: { content: "hello" } }] } },
			{ type: "rpc_chunk", event: "delta", data: "[DONE]" },
			{ type: "rpc_chunk", event: "done", data: "" },
		]);

		// Verify relay-server cleaned up requestToClient for reqId1:
		// Sending a follow-up rpc_request_chunk for reqId1 must immediately return 400 corrupt_chunk
		const cleanupCheck = new Promise<Record<string, unknown>>((resolve, reject) => {
			const timer = setTimeout(() => reject(new Error("Timed out waiting for 400")), 3000);
			const onMsg = (ev: MessageEvent) => {
				const frame = JSON.parse(String(ev.data)) as Record<string, unknown>;
				if (frame.requestId === reqId1 && frame.type === "rpc_response") {
					clearTimeout(timer);
					clientWs.removeEventListener("message", onMsg);
					resolve(frame);
				}
			};
			clientWs.addEventListener("message", onMsg);
		});
		clientWs.send(
			JSON.stringify({
				type: "rpc_request_chunk",
				requestId: reqId1,
				request_id: reqId1,
				chunk_index: 0,
				chunk_total: 1,
				dataBase64: "",
				eof: true,
			}),
		);
		const cleanupRes = await cleanupCheck;
		expect(cleanupRes.status).toBe(400);
		expect((cleanupRes.body as { error: string }).error).toBe("corrupt_chunk");

		// 2. Premature upstream SSE drop emits terminal event: "error" with upstream_stream_error
		const reqId2 = "r10-h2-broken-sse";
		const frames2: Array<Record<string, unknown>> = [];
		const done2 = new Promise<void>((resolve, reject) => {
			const timer = setTimeout(() => reject(new Error("Timed out waiting for error")), 5000);
			const onMsg = (ev: MessageEvent) => {
				const frame = JSON.parse(String(ev.data)) as Record<string, unknown>;
				if (frame.requestId !== reqId2) return;
				frames2.push(frame);
				if (frame.type === "rpc_chunk" && frame.event === "error") {
					clearTimeout(timer);
					clientWs.removeEventListener("message", onMsg);
					resolve();
				}
			};
			clientWs.addEventListener("message", onMsg);
		});

		clientWs.send(
			JSON.stringify({
				type: "rpc_request",
				requestId: reqId2,
				method: "POST",
				path: "/v1/broken-sse",
				token,
				stream: true,
			}),
		);
		await done2;

		const errFrame = frames2.find((f) => f.type === "rpc_chunk" && f.event === "error");
		expect(errFrame).toBeDefined();
		const parsedErr = JSON.parse(String(errFrame?.data)) as { code: string; message: string };
		expect(parsedErr.code).toBe("upstream_stream_error");
		expect(parsedErr.message.length).toBeGreaterThan(0);
	});

	it("[R10-M1] validates workspaceAllow and cwd on POST /v1/exec BEFORE issuing 202 approval challenge", async () => {
		// Case 1: workspaceAllow is empty -> 403 workspace_not_configured (no 202 approval created)
		handle = await createBridgeServer({
			host: "127.0.0.1",
			port: 0,
			stateDir,
			workspaceAllow: [],
			allowExec: true,
			requireApproval: true,
		});
		const token1 = await pairAndGetToken(handle.port, handle.pairingCode);
		const base1 = `http://127.0.0.1:${handle.port}`;
		const headers1 = {
			Authorization: `Bearer ${token1}`,
			"Content-Type": "application/json",
		};

		const noWsRes = await fetch(`${base1}/v1/exec`, {
			method: "POST",
			headers: headers1,
			body: JSON.stringify({ command: "echo", args: ["hi"] }),
		});
		expect(noWsRes.status).toBe(403);
		const noWsBody = (await noWsRes.json()) as { error: string; approvalId?: string };
		expect(noWsBody.error).toBe("workspace_not_configured");
		expect(noWsBody.approvalId).toBeUndefined();

		await handle.close();
		handle = null;

		// Case 2: cwd outside workspaceAllow -> 403 cwd_outside_workspace (no 202 approval created)
		const outsideDir = await fs.mkdtemp(path.join(os.tmpdir(), "naia-bfix12-outside-"));
		cleanups.push(() => fs.rm(outsideDir, { recursive: true, force: true }));

		handle = await createBridgeServer({
			host: "127.0.0.1",
			port: 0,
			stateDir,
			workspaceAllow: [workspaceDir],
			allowExec: true,
			requireApproval: true,
		});
		const token2 = await pairAndGetToken(handle.port, handle.pairingCode);
		const base2 = `http://127.0.0.1:${handle.port}`;
		const headers2 = {
			Authorization: `Bearer ${token2}`,
			"Content-Type": "application/json",
		};

		const outsideRes = await fetch(`${base2}/v1/exec`, {
			method: "POST",
			headers: headers2,
			body: JSON.stringify({ command: "echo", args: ["hi"], cwd: outsideDir }),
		});
		expect(outsideRes.status).toBe(403);
		const outsideBody = (await outsideRes.json()) as { error: string; approvalId?: string };
		expect(outsideBody.error).toBe("cwd_outside_workspace");
		expect(outsideBody.approvalId).toBeUndefined();

		// Case 3: omitted cwd defaults to workspaceAllow[0] and reaches 202 approval gate
		const omittedCwdRes = await fetch(`${base2}/v1/exec`, {
			method: "POST",
			headers: headers2,
			body: JSON.stringify({ command: "echo", args: ["hi"] }),
		});
		expect(omittedCwdRes.status).toBe(202);
	});

	it("[R10-M2] isolates /v1/fs/* to <stateDir>/workspace when options.stateDir is set without workspaceDir", async () => {
		handle = await createBridgeServer({
			host: "127.0.0.1",
			port: 0,
			stateDir,
		});
		const token = await pairAndGetToken(handle.port, handle.pairingCode);
		const base = `http://127.0.0.1:${handle.port}`;
		const headers = {
			Authorization: `Bearer ${token}`,
			"Content-Type": "application/json",
		};

		const writeRes = await fetch(`${base}/v1/fs/write`, {
			method: "POST",
			headers,
			body: JSON.stringify({
				path: "isolated.txt",
				dataBase64: Buffer.from("state-dir-isolated", "utf8").toString("base64"),
			}),
		});
		expect(writeRes.status).toBe(200);

		const expectedFile = path.join(stateDir, "workspace", "isolated.txt");
		const onDisk = await fs.readFile(expectedFile, "utf8");
		expect(onDisk).toBe("state-dir-isolated");

		const readRes = await fetch(`${base}/v1/fs/read?path=isolated.txt`, { headers });
		expect(readRes.status).toBe(200);
		const readBody = (await readRes.json()) as { found: boolean; dataBase64: string };
		expect(readBody.found).toBe(true);
		expect(Buffer.from(readBody.dataBase64, "base64").toString("utf8")).toBe(
			"state-dir-isolated",
		);
	});

	it("[R10-L1] classifies docker destructive subcommands even when leading empty-string args are present", () => {
		expect(classifyExecRiskTier("docker", ["", "rm", "container-1"])).toBe("destructive");
		expect(classifyExecRiskTier("docker", ["", "--debug", "rmi", "img"])).toBe("destructive");
		expect(classifyExecRiskTier("docker", ["", "ps"])).toBe("standard");
	});

	it("[R11-L2] handles value-taking global flags before subcommands for docker and git", () => {
		expect(classifyExecRiskTier("docker", ["-H", "tcp://127.0.0.1:2375", "rm", "c1"])).toBe(
			"destructive",
		);
		expect(classifyExecRiskTier("docker", ["--host", "unix:///var/run/docker.sock", "rmi", "img"])).toBe(
			"destructive",
		);
		expect(classifyExecRiskTier("docker", ["--context", "prod", "system", "prune", "-af"])).toBe(
			"destructive",
		);
		expect(classifyExecRiskTier("docker", ["-c", "prod", "-l", "debug", "prune"])).toBe(
			"destructive",
		);
		expect(
			classifyExecRiskTier("docker", [
				"--config",
				"/tmp/dcfg",
				"--log-level",
				"warn",
				"--tlscacert",
				"ca.pem",
				"--tlscert",
				"cert.pem",
				"--tlskey",
				"key.pem",
				"rm",
				"-f",
				"c1",
			]),
		).toBe("destructive");
		expect(classifyExecRiskTier("docker", ["-H", "tcp://127.0.0.1:2375", "ps"])).toBe("standard");

		expect(classifyExecRiskTier("git", ["-c", "k=v", "reset", "--hard"])).toBe("destructive");
		expect(classifyExecRiskTier("git", ["-C", "/tmp/repo", "push", "--force"])).toBe("destructive");
		expect(
			classifyExecRiskTier("git", [
				"--git-dir",
				"/tmp/repo/.git",
				"--work-tree",
				"/tmp/repo",
				"clean",
				"-fd",
			]),
		).toBe("destructive");
		expect(
			classifyExecRiskTier("git", [
				"--namespace",
				"ns",
				"--config-env",
				"foo=BAR",
				"branch",
				"-D",
				"old",
			]),
		).toBe("destructive");
		expect(classifyExecRiskTier("git", ["-C", "/tmp/repo", "status"])).toBe("standard");
		expect(
			classifyExecRiskTier("git", ["-C", "/tmp/repo", "reset", "--soft", "HEAD~1"]),
		).toBe("standard");
		expect(classifyExecRiskTier("git", ["-c", "k=v", "reset", "--soft", "HEAD~1"])).toBe(
			"destructive",
		);
	});
});
