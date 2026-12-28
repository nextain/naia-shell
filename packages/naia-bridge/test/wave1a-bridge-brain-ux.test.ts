import fs from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
	buildCliArgv,
	injectLocalOpenAiModelIdentity,
} from "../src/adapters.js";
import { createBridgeServer, type BridgeServerHandle } from "../src/server.js";

const ORIGIN = "http://localhost:5173";

describe("Wave 1A: bridge brain sync, CLI effort/models, and direct user FS actions (#4,#5,#7)", () => {
	const handles: BridgeServerHandle[] = [];
	const servers: http.Server[] = [];
	const tempDirs: string[] = [];

	afterEach(async () => {
		for (const h of handles.splice(0)) {
			await h.close().catch(() => {});
		}
		for (const s of servers.splice(0)) {
			await new Promise<void>((resolve) => s.close(() => resolve()));
		}
		for (const dir of tempDirs.splice(0)) {
			await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
		}
	});

	async function mkTmp(prefix: string): Promise<string> {
		const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
		tempDirs.push(dir);
		return dir;
	}

	async function pairBridge(baseUrl: string, code: string): Promise<string> {
		const res = await fetch(`${baseUrl}/v1/pair/exchange`, {
			method: "POST",
			headers: { "Content-Type": "application/json", Origin: ORIGIN },
			body: JSON.stringify({ code }),
		});
		expect(res.status).toBe(200);
		const json = (await res.json()) as { token: string };
		return json.token;
	}

	it("#5: returns concrete defaultModel, models, and supportedEfforts in GET /v1/adapters", async () => {
		const stateDir = await mkTmp("naia-w1a-state-");
		const workspaceDir = await mkTmp("naia-w1a-ws-");
		const handle = await createBridgeServer({
			host: "127.0.0.1",
			port: 0,
			stateDir,
			workspaceAllow: [workspaceDir],
			extraAllowedOrigins: [ORIGIN],
		});
		handles.push(handle);
		const baseUrl = `http://127.0.0.1:${handle.port}`;
		const token = await pairBridge(baseUrl, handle.pairingCode);

		const res = await fetch(`${baseUrl}/v1/adapters`, {
			headers: { Authorization: `Bearer ${token}`, Origin: ORIGIN },
		});
		expect(res.status).toBe(200);
		const json = (await res.json()) as {
			adapters: Array<{
				id: string;
				defaultModel?: string;
				models?: string[];
				supportedEfforts?: string[];
			}>;
		};

		const byId = new Map(json.adapters.map((a) => [a.id, a]));
		expect(byId.get("codex")?.defaultModel).toBeTruthy();
		expect(byId.get("codex")?.models?.length).toBeGreaterThan(0);
		expect(byId.get("codex")?.supportedEfforts).toEqual([
			"low",
			"medium",
			"high",
			"xhigh",
		]);
		expect(byId.get("claude")?.defaultModel).toBeTruthy();
		expect(byId.get("claude")?.supportedEfforts).toEqual([
			"low",
			"medium",
			"high",
		]);
		expect(byId.get("agy")?.defaultModel).toBeTruthy();
		expect(byId.get("agy")?.supportedEfforts).toEqual([
			"low",
			"medium",
			"high",
			"xhigh",
		]);
		expect(byId.get("local-openai")?.defaultModel).toBeTruthy();
		expect(byId.get("local-openai")?.supportedEfforts).toEqual([
			"low",
			"medium",
			"high",
		]);
	});

	it("#5: forwards allowlisted reasoning_effort safely in buildCliArgv and rejects invalid effort in /v1/chat/stream", async () => {
		const codexArgv = buildCliArgv("codex", {
			model: "gpt-6.2-sol",
			reasoning_effort: "xhigh",
		});
		expect(codexArgv).toContain("-c");
		expect(codexArgv).toContain("model_reasoning_effort=xhigh");

		const claudeArgv = buildCliArgv("claude", {
			model: "claude-opus-5-5",
			reasoning_effort: "high",
		});
		expect(claudeArgv).toContain("--effort");
		expect(claudeArgv).toContain("high");

		const agyArgv = buildCliArgv("agy", {
			reasoning_effort: "medium",
		});
		expect(agyArgv).toContain("--effort");
		expect(agyArgv).toContain("medium");

		// Shell-injection or unknown effort values are never added to argv
		const unsafeArgv = buildCliArgv("codex", {
			reasoning_effort: "high; rm -rf /",
		});
		expect(unsafeArgv.join(" ")).not.toContain("model_reasoning_effort");

		// Server endpoint strictly rejects non-allowlisted reasoning_effort with 400
		const stateDir = await mkTmp("naia-w1a-effort-state-");
		const handle = await createBridgeServer({
			host: "127.0.0.1",
			port: 0,
			stateDir,
			extraAllowedOrigins: [ORIGIN],
		});
		handles.push(handle);
		const baseUrl = `http://127.0.0.1:${handle.port}`;
		const token = await pairBridge(baseUrl, handle.pairingCode);

		const badRes = await fetch(`${baseUrl}/v1/chat/stream`, {
			method: "POST",
			headers: {
				Authorization: `Bearer ${token}`,
				"Content-Type": "application/json",
				Origin: ORIGIN,
			},
			body: JSON.stringify({
				adapter: "local-openai",
				reasoning_effort: "extreme;whoami",
				prompt: "hi",
			}),
		});
		expect(badRes.status).toBe(400);
		const badJson = (await badRes.json()) as { error: string };
		expect(badJson.error).toBe("invalid_reasoning_effort");
	});

	it("#4: syncs Master brain routing (agy -> codex -> local-openai qwen4) and injects local model self-identity", async () => {
		const capturedRequests: Array<{
			model?: string;
			reasoning_effort?: string;
			messages?: Array<{ role: string; content: string }>;
		}> = [];

		const mockOpenAi = http.createServer(async (req, res) => {
			let body = "";
			for await (const chunk of req) body += chunk.toString();
			capturedRequests.push(JSON.parse(body));
			res.writeHead(200, { "Content-Type": "text/event-stream" });
			res.write(
				`data: ${JSON.stringify({ choices: [{ delta: { content: "저는 qwen4 모델입니다." } }] })}\n\n`,
			);
			res.write("data: [DONE]\n\n");
			res.end();
		});
		await new Promise<void>((resolve) =>
			mockOpenAi.listen(0, "127.0.0.1", () => resolve()),
		);
		servers.push(mockOpenAi);
		const openAiAddr = mockOpenAi.address();
		const openAiPort =
			typeof openAiAddr === "object" && openAiAddr ? openAiAddr.port : 0;
		const openAiEndpoint = `http://127.0.0.1:${openAiPort}`;

		const stateDir = await mkTmp("naia-w1a-sync-state-");
		const handle = await createBridgeServer({
			host: "127.0.0.1",
			port: 0,
			stateDir,
			extraAllowedOrigins: [ORIGIN],
		});
		handles.push(handle);
		const baseUrl = `http://127.0.0.1:${handle.port}`;
		const token = await pairBridge(baseUrl, handle.pairingCode);

		// Client 1 patches Master settings: agy -> codex -> local-openai (qwen4)
		const patch1 = await fetch(`${baseUrl}/v1/master-state/patch`, {
			method: "POST",
			headers: {
				Authorization: `Bearer ${token}`,
				"Content-Type": "application/json",
				Origin: ORIGIN,
			},
			body: JSON.stringify({
				baseRev: 0,
				masterEpoch: 0,
				deviceId: "pc-master",
				domain: "settings",
				payload: {
					bridgeAdapter: "codex",
					bridgeModel: "gpt-6.2-sol",
					bridgeReasoningEffort: "high",
					bridgeRoutingUpdatedAt: Date.now(),
				},
			}),
		});
		expect(patch1.status).toBe(200);

		const patch2 = await fetch(`${baseUrl}/v1/master-state/patch`, {
			method: "POST",
			headers: {
				Authorization: `Bearer ${token}`,
				"Content-Type": "application/json",
				Origin: ORIGIN,
			},
			body: JSON.stringify({
				baseRev: 1,
				masterEpoch: 0,
				deviceId: "pc-master",
				domain: "settings",
				payload: {
					bridgeAdapter: "local-openai",
					bridgeModel: "qwen4",
					bridgeLocalOpenAiModel: "qwen4",
					bridgeReasoningEffort: "medium",
					bridgeEndpoint: openAiEndpoint,
					bridgeRoutingUpdatedAt: Date.now(),
				},
			}),
		});
		expect(patch2.status).toBe(200);

		// Client 2 calls /v1/chat/stream without specifying adapter/model -> falls back to Master routing
		const chatRes = await fetch(`${baseUrl}/v1/chat/stream`, {
			method: "POST",
			headers: {
				Authorization: `Bearer ${token}`,
				"Content-Type": "application/json",
				Origin: ORIGIN,
			},
			body: JSON.stringify({
				prompt: "무슨 모델이야?",
			}),
		});
		expect(chatRes.status).toBe(200);
		const sseText = await chatRes.text();
		expect(sseText).toContain("qwen4");

		expect(capturedRequests).toHaveLength(1);
		expect(capturedRequests[0]?.model).toBe("qwen4");
		expect(capturedRequests[0]?.reasoning_effort).toBe("medium");
		const sysMsgs = (capturedRequests[0]?.messages ?? []).filter(
			(m) => m.role === "system",
		);
		expect(
			sysMsgs.some((m) =>
				m.content.includes(
					'[Runtime Info] You are currently running as local model "qwen4" via local-openai.',
				),
			),
		).toBe(true);

		// Unit check: injectLocalOpenAiModelIdentity preserves existing first system message verbatim
		const merged = injectLocalOpenAiModelIdentity(
			[
				{ role: "system", content: "Persona prompt" },
				{ role: "user", content: "무슨 모델이야?" },
			],
			"qwen4",
		);
		expect(merged[0]).toEqual({ role: "system", content: "Persona prompt" });
		expect(merged[1]?.role).toBe("system");
		expect(merged[1]?.content).toContain('"qwen4"');
	});

	it("#7: X-Naia-User-Action: 1 bypasses requireApproval on /v1/fs/* but NEVER on /v1/agent/fs/*", async () => {
		const stateDir = await mkTmp("naia-w1a-fs-state-");
		const workspaceDir = await mkTmp("naia-w1a-fs-ws-");
		const handle = await createBridgeServer({
			host: "127.0.0.1",
			port: 0,
			stateDir,
			workspaceAllow: [workspaceDir],
			requireApproval: true,
			extraAllowedOrigins: [ORIGIN],
		});
		handles.push(handle);
		const baseUrl = `http://127.0.0.1:${handle.port}`;
		const token = await pairBridge(baseUrl, handle.pairingCode);

		// 1. /v1/fs/write WITHOUT X-Naia-User-Action -> 202 approval required
		const noHeaderRes = await fetch(`${baseUrl}/v1/fs/write`, {
			method: "POST",
			headers: {
				Authorization: `Bearer ${token}`,
				"Content-Type": "application/json",
				Origin: ORIGIN,
			},
			body: JSON.stringify({
				path: "work/gated.md",
				dataBase64: Buffer.from("hello").toString("base64"),
			}),
		});
		expect(noHeaderRes.status).toBe(202);

		// 2. /v1/fs/write WITH X-Naia-User-Action: 1 -> 200 immediate write
		const userWriteRes = await fetch(`${baseUrl}/v1/fs/write`, {
			method: "POST",
			headers: {
				Authorization: `Bearer ${token}`,
				"Content-Type": "application/json",
				"X-Naia-User-Action": "1",
				Origin: ORIGIN,
			},
			body: JSON.stringify({
				path: "work/direct-user.md",
				dataBase64: Buffer.from("created by user").toString("base64"),
			}),
		});
		expect(userWriteRes.status).toBe(200);
		const written = await fs.readFile(
			path.join(workspaceDir, "work/direct-user.md"),
			"utf8",
		);
		expect(written).toBe("created by user");

		// 3. Path traversal is STILL rejected even with X-Naia-User-Action: 1
		const traversalRes = await fetch(`${baseUrl}/v1/fs/write`, {
			method: "POST",
			headers: {
				Authorization: `Bearer ${token}`,
				"Content-Type": "application/json",
				"X-Naia-User-Action": "1",
				Origin: ORIGIN,
			},
			body: JSON.stringify({
				path: "../escape.txt",
				dataBase64: Buffer.from("nope").toString("base64"),
			}),
		});
		expect([400, 403]).toContain(traversalRes.status);

		// 4. /v1/agent/fs/write WITH spoofed X-Naia-User-Action: 1 STILL returns 202!
		const agentWriteRes = await fetch(`${baseUrl}/v1/agent/fs/write`, {
			method: "POST",
			headers: {
				Authorization: `Bearer ${token}`,
				"Content-Type": "application/json",
				"X-Naia-User-Action": "1",
				Origin: ORIGIN,
			},
			body: JSON.stringify({
				path: "work/agent-spoof.md",
				dataBase64: Buffer.from("agent").toString("base64"),
			}),
		});
		expect(agentWriteRes.status).toBe(202);

		// 5. /v1/fs/remove-file WITH X-Naia-User-Action: 1 -> 200 immediate delete
		const userDeleteRes = await fetch(`${baseUrl}/v1/fs/remove-file`, {
			method: "POST",
			headers: {
				Authorization: `Bearer ${token}`,
				"Content-Type": "application/json",
				"X-Naia-User-Action": "1",
				Origin: ORIGIN,
			},
			body: JSON.stringify({ path: "work/direct-user.md" }),
		});
		expect(userDeleteRes.status).toBe(200);
	});
});
