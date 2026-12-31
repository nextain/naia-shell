import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { createBridgeServer } from "../src/server.js";
import { runShellToolCli } from "../src/shell-tools-cli.js";
import { SHELL_TOOLS_PROTOCOL_VERSION as version } from "../src/shell-tools-contract.js";
import { createRelayServer } from "../src/relay-server.js";
import { createRelayBridgeClient, executeLocalHttpRpc } from "../src/relay-client.js";
import { AuditLogger } from "../src/audit-log.js";

const descriptor = (name: string) => ({ name, description: "test", appId: "test", source: "builtin", tier: 0, riskTier: "none", parameters: { type: "object" } });
const catalog = (revision = 1) => ({ protocolVersion: version, revision, clientSessionId: "session", generatedAt: 1, tools: [descriptor("skill_youtube_bgm"), descriptor("skill_ax_page_publish")] });

describe("shell tools HTTP integration", () => {
	it("wires scoped turns, reverse SSE, CLI, refresh, replay, approvals and disconnect", async () => {
		const dir = await fs.mkdtemp(path.join(os.tmpdir(), "shell-tools-http-"));
		const fake = path.join(dir, "fake.mjs"); const tokenFile = path.join(dir, "turn.json");
		await fs.writeFile(fake, `#!/usr/bin/env node\nimport fs from 'node:fs';\nfs.writeFileSync(${JSON.stringify(tokenFile)}, JSON.stringify({ url: process.env.NAIA_BRIDGE_URL, token: process.env.NAIA_TURN_TOKEN }));\nsetTimeout(() => {}, 30000);\n`, { mode: 0o755 });
		const auditLogger = new AuditLogger({ stateDir: dir });
		const bridge = await createBridgeServer({ host: "127.0.0.1", port: 0, stateDir: dir, workspaceAllow: [dir], mcpEntrypoint: null, auditLogger, resolveCliBin: id => id === "codex" ? fake : null });
		const base = `http://127.0.0.1:${bridge.port}`;
		const exchange = async (scoped = false) => { const code = bridge.pairingStore.generateCode().code; const result = await bridge.pairingStore.exchangeCode(code, "127.0.0.1", scoped ? ["chat:stream", "shell_tools:register", "shell_tools:result", "shell_tools:invoke", "approvals:decide"] : undefined); if (!result.ok) throw new Error("pair failed"); return result.token; };
		let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
		try {
			const token = await exchange(true); const other = await exchange();
			const scopedCode = bridge.pairingStore.generateCode().code;
			const scoped = await bridge.pairingStore.exchangeCode(scopedCode, "127.0.0.1", ["chat:stream"]);
			if (!scoped.ok) throw new Error("pair failed");
			const headers = { Authorization: `Bearer ${token}`, "Content-Type": "application/json" };
			const post = (route: string, body: unknown, bearer = token, extra: Record<string, string> = {}) => fetch(base + route, { method: "POST", headers: { Authorization: `Bearer ${bearer}`, "Content-Type": "application/json", ...extra }, body: JSON.stringify(body) });
			const forbidden = await post("/v1/chat/stream", { adapter: "codex", shellTools: catalog() }, scoped.token);
			expect(forbidden.status).toBe(403); expect((await forbidden.json()).error).toBe("forbidden_scope");
			for (const route of ["/health", "/v1/health"]) { const value = await (await fetch(base + route)).json(); expect(value.shellToolsProtocol).toBe(version); expect(value.capabilities).toContain("shell_tools_relay"); }
			expect((await post("/v1/chat/stream", { adapter: "codex", shellTools: {} })).status).toBe(400);
			const stream = await fetch(base + "/v1/chat/stream", { method: "POST", headers, body: JSON.stringify({ requestId: "turn", adapter: "codex", prompt: "test", shellTools: catalog() }) }); expect(stream.status).toBe(200); reader = stream.body!.getReader();
			let buffer = ""; const nextEvent = async (kind: string) => { while (true) { const sep = buffer.indexOf("\n\n"); if (sep >= 0) { const frame = buffer.slice(0, sep); buffer = buffer.slice(sep + 2); if (frame.startsWith(`event: ${kind}\n`)) return JSON.parse(frame.slice(frame.indexOf("data: ") + 6)); continue; } const part = await reader!.read(); if (part.done) throw new Error("SSE ended"); buffer += new TextDecoder().decode(part.value); } };
			let env: { url: string; token: string } | undefined;
			for (let i = 0; i < 100 && !env; i++) { try { env = JSON.parse(await fs.readFile(tokenFile, "utf8")); } catch { await new Promise(resolve => setTimeout(resolve, 20)); } }
			if (!env) throw new Error("CLI did not receive token");
			expect(env.url).toBe(base); const turnEnv = { NAIA_BRIDGE_URL: base, NAIA_TURN_TOKEN: env.token };
			const internal = { "X-Naia-Turn-Token": env.token };
			expect((await post("/v1/internal/claude-permission/request", {}, token, { "X-Naia-Permission-Token": env.token })).status).toBe(401);
			let output = ""; const io = { env: turnEnv, stdout: (s: string) => { output += s; }, stderr: (s: string) => { output += s; } };
			expect(await runShellToolCli(["list"], io)).toBe(0); expect(JSON.parse(output).revision).toBe(1); output = "";
			expect((await post("/v1/shell-tools/catalog", { turnRequestId: "turn", catalog: catalog(2) }, other)).status).toBe(404);
			expect((await post("/v1/shell-tools/catalog", { turnRequestId: "turn", catalog: catalog(2) })).status).toBe(200);
			expect((await (await fetch(base + "/v1/internal/shell-tools", { headers: internal })).json()).revision).toBe(2);
			expect((await post("/v1/shell-tools/invoke", {}, other)).status).toBe(403);
			expect((await post("/v1/shell-tools/invoke?token=bad", {})).status).toBe(401);
			expect((await post("/v1/shell-tools/invoke", { timestamp: 0, nonce: "0123456789abcdef" })).status).toBe(409);
			const invoke = runShellToolCli(["invoke", "--name", "skill_youtube_bgm", "--args", '{"action":"play"}'], io);
			const call = await nextEvent("tool_call"); const result = { protocolVersion: version, callId: call.callId, callNonce: call.callNonce, tool: call.tool, ok: true, isError: false, output: "played", durationMs: 1 };
			expect((await post(`/v1/shell-tools/${call.callId}/result`, result, other)).status).toBe(404);
			expect((await post(`/v1/shell-tools/${call.callId}/chunk`, { protocolVersion: version, callId: call.callId, callNonce: call.callNonce, seq: 0, kind: "progress", data: "playing" })).status).toBe(200);
			expect((await post(`/v1/shell-tools/${call.callId}/result`, result)).status).toBe(200); expect(await invoke).toBe(0); expect(JSON.parse(output).output).toBe("played");
			const request = { protocolVersion: version, tool: "skill_youtube_bgm", args: {}, timestamp: Date.now(), nonce: "0123456789abcdef" };
			const direct = post("/v1/shell-tools/invoke", request); const directCall = await nextEvent("tool_call"); await post(`/v1/shell-tools/${directCall.callId}/result`, { ...result, callId: directCall.callId, callNonce: directCall.callNonce }); expect((await direct).status).toBe(200); expect((await post("/v1/shell-tools/invoke", request)).status).toBe(409);
			const publish = { protocolVersion: version, tool: "skill_ax_page_publish", args: { visibility: "public" } };
			const oversized = await post("/v1/internal/shell-tools/invoke", { data: "x".repeat(100_000) }, token, internal);
			expect(oversized.status).toBe(413); expect(oversized.headers.get("connection")).toBe("close"); expect((await oversized.json()).error).toBe("payload_too_large");
			const challenge = await (await post("/v1/internal/shell-tools/invoke", publish, token, internal)).json(); expect(challenge.error.code).toBe("approval_required");
			const decision = await (await post(`/v1/approvals/${challenge.approvalId}/decision`, { decision: "approve", scope: "once", approvalCode: challenge.approvalCode })).json();
			const approved = post("/v1/internal/shell-tools/invoke", publish, token, { ...internal, "X-Naia-Approval-Token": decision.approvalToken }); const publishCall = await nextEvent("tool_call"); await post(`/v1/shell-tools/${publishCall.callId}/result`, { ...result, callId: publishCall.callId, callNonce: publishCall.callNonce, tool: publishCall.tool }); expect((await approved).status).toBe(200);
			const unapproved = await post("/v1/internal/shell-tools/invoke", publish, token, { ...internal, "X-Naia-Approval-Token": decision.approvalToken }); expect(unapproved.status).toBe(202); const pendingApproval = await unapproved.json();
			const parked = post("/v1/internal/shell-tools/invoke", { protocolVersion: version, tool: "skill_youtube_bgm", args: {} }, token, internal); await nextEvent("tool_call"); await reader.cancel(); reader = undefined; expect((await parked).status).toBe(502);
			for (let i = 0; i < 100 && bridge.executionManager.resolveTurnToken(env.token); i++) await new Promise(resolve => setTimeout(resolve, 20));
			expect((await (await fetch(base + `/v1/approvals/${pendingApproval.approvalId}`, { headers })).json()).status).toBe("canceled");
			expect((await fetch(base + "/v1/internal/shell-tools", { headers: internal })).status).toBe(401);
			await auditLogger.flush(); const audit = auditLogger.getRecentRedacted(200);
			expect(audit).toEqual(expect.arrayContaining([
				expect.objectContaining({ event: "shell_tool_invoke", status: 409, detail: expect.objectContaining({ tool: "skill_youtube_bgm", error: "replay_detected" }) }),
				expect.objectContaining({ event: "shell_tool_invoke", status: 413, detail: expect.objectContaining({ error: "payload_too_large" }) }),
				expect.objectContaining({ event: "shell_tool_catalog_refresh", status: 404 }),
				expect.objectContaining({ event: "shell_tool_catalog_refresh", status: 200 }),
				expect.objectContaining({ event: "shell_tool_chunk", status: 200, detail: expect.objectContaining({ callId: call.callId }) }),
				expect.objectContaining({ event: "shell_tool_result", status: 404, detail: expect.objectContaining({ callId: call.callId, error: expect.any(String) }) }),
				expect.objectContaining({ event: "shell_tool_result", status: 200, detail: expect.objectContaining({ callId: call.callId }) }),
			]));
		} finally { await reader?.cancel(); await bridge.close(); await fs.rm(dir, { recursive: true, force: true }); }
	}, 20000);
	it("rejects non-loopback CLI URLs without sending credentials", async () => { const fetchImpl = vi.fn<typeof fetch>(); expect(await runShellToolCli(["list"], { env: { NAIA_BRIDGE_URL: "https://evil.example.com", NAIA_TURN_TOKEN: "secret" }, fetchImpl, stderr: () => {} })).toBe(1); expect(fetchImpl).not.toHaveBeenCalled(); });
	it("rejects missing and empty option values before fetch", async () => {
		const fetchImpl = vi.fn<typeof fetch>(); const deps = { env: { NAIA_BRIDGE_URL: "http://127.0.0.1:1234", NAIA_TURN_TOKEN: "token" }, fetchImpl, stderr: () => {} };
		for (const flag of ["--args-file", "--args", "--name", "--idempotency-key", "--timeout-ms", "--approval-token"]) {
			expect(await runShellToolCli(["invoke", "--name", "skill_youtube_bgm", flag, ""], deps)).toBe(1);
			expect(await runShellToolCli(["invoke", flag], deps)).toBe(1);
		}
		expect(fetchImpl).not.toHaveBeenCalled();
	});
	it("relays shell calls, approvals, cancellations and results over WSS", async () => {
		const dir = await fs.mkdtemp(path.join(os.tmpdir(), "shell-tools-wss-"));
		const fake = path.join(dir, "fake.mjs"); const tokenFile = path.join(dir, "turn.json"); const exitFile = path.join(dir, "exit");
		await fs.writeFile(fake, `#!/usr/bin/env node\nimport fs from 'node:fs';\nfs.writeFileSync(${JSON.stringify(tokenFile)}, JSON.stringify({ url: process.env.NAIA_BRIDGE_URL, token: process.env.NAIA_TURN_TOKEN }));\nconst timer = setInterval(() => { if (fs.existsSync(${JSON.stringify(exitFile)})) { clearInterval(timer); console.log('done'); } }, 20);\n`, { mode: 0o755 });
		const bridge = await createBridgeServer({ host: "127.0.0.1", port: 0, stateDir: dir, workspaceAllow: [dir], mcpEntrypoint: null, resolveCliBin: id => id === "codex" ? fake : null });
		const relay = await createRelayServer({ host: "127.0.0.1", port: 0 });
		const client = createRelayBridgeClient({ relayUrl: relay.url, pairingStore: bridge.pairingStore, executionManager: bridge.executionManager, pairingCode: bridge.pairingCode, localBaseUrl: `http://127.0.0.1:${bridge.port}` });
		let ws: WebSocket | undefined;
		try {
			await client.ready;
			const pair = await bridge.pairingStore.exchangeCode(bridge.pairingCode, "127.0.0.1"); if (!pair.ok) throw new Error("pair failed");
			ws = new WebSocket(`${relay.url}/relay/client?bridgeId=${client.bridgeId}`);
			const frames: Array<Record<string, any>> = [];
			ws.addEventListener("message", e => frames.push(JSON.parse(String(e.data))));
			await new Promise<void>((resolve, reject) => { ws!.addEventListener("open", () => resolve(), { once: true }); ws!.addEventListener("error", reject, { once: true }); });
			const waitFrame = async (predicate: (frame: Record<string, any>) => boolean) => { for (let i = 0; i < 500; i++) { const index = frames.findIndex(predicate); if (index >= 0) return frames.splice(index, 1)[0]; await new Promise(resolve => setTimeout(resolve, 10)); } throw new Error(`Timed out waiting for relay frame: ${JSON.stringify(frames)}`); };
			const send = (requestId: string, route: string, body: unknown, stream = false) => ws!.send(JSON.stringify({ type: "rpc_request", requestId, token: pair.token, method: "POST", path: route, body, stream }));
			send("chat-rpc", "/v1/chat/stream", { requestId: "wss-turn", adapter: "codex", prompt: "test", shellTools: catalog() }, true);
			let env: { url: string; token: string } | undefined;
			for (let i = 0; i < 300 && !env; i++) { try { env = JSON.parse(await fs.readFile(tokenFile, "utf8")); } catch { await new Promise(resolve => setTimeout(resolve, 10)); } }
			if (!env) throw new Error(`CLI did not start: ${JSON.stringify(frames)}`);
			const invoke = (tool: string, signal?: AbortSignal) => fetch(`${env!.url}/v1/internal/shell-tools/invoke`, { method: "POST", signal, headers: { "Content-Type": "application/json", "X-Naia-Turn-Token": env!.token }, body: JSON.stringify({ protocolVersion: version, tool, args: tool === "skill_ax_page_publish" ? { visibility: "public" } : {} }) });
			const invocation = invoke("skill_youtube_bgm");
			const call = (await waitFrame(f => f.type === "rpc_chunk" && f.event === "tool_call")).data;
			expect(call).toMatchObject({ tool: "skill_youtube_bgm", callId: expect.any(String), callNonce: expect.any(String) });
			const result = { protocolVersion: version, callId: call.callId, callNonce: call.callNonce, tool: call.tool, ok: true, isError: false, output: "played", durationMs: 1 };
			send("result-rpc", `/v1/shell-tools/${call.callId}/result`, result);
			expect((await waitFrame(f => f.type === "rpc_response" && f.requestId === "result-rpc")).status).toBe(200);
			const { callNonce: _nonce, ...callerResult } = result;
			expect(await (await invocation).json()).toEqual(callerResult);
			const approval = await invoke("skill_ax_page_publish"); expect(approval.status).toBe(202);
			expect((await waitFrame(f => f.type === "rpc_chunk" && f.event === "approval_request")).data).toMatchObject({ approvalId: expect.any(String) });
			const abort = new AbortController(); const canceled = invoke("skill_youtube_bgm", abort.signal).catch(() => undefined);
			const pending = (await waitFrame(f => f.type === "rpc_chunk" && f.event === "tool_call")).data; abort.abort(); await canceled;
			expect((await waitFrame(f => f.type === "rpc_chunk" && f.event === "tool_cancel")).data.callId).toBe(pending.callId);
			await fs.writeFile(exitFile, "exit");
			await waitFrame(f => f.type === "rpc_chunk" && f.requestId === "chat-rpc" && f.event === "done");
		} finally { ws?.close(); await client.close(); await relay.close(); await bridge.close(); await fs.rm(dir, { recursive: true, force: true }); }
	}, 20000);
	it("drops unknown SSE events without mislabeling their data", async () => {
		const events: Array<{ event: string; data: unknown }> = [];
		const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(new Response('event: status\ndata: {"ok":true}\n\nevent: unknown\ndata: {"secret":true}\n\nevent: tool_call\ndata: {"callId":"a"}\n\nevent: done\ndata: {}\n\n', { headers: { "content-type": "text/event-stream" } }));
		await executeLocalHttpRpc({ requestId: "test", method: "POST", path: "/v1/chat/stream", headers: {}, token: "token", stream: true, signal: new AbortController().signal, emitStreamEvent: (event, data) => events.push({ event, data }) }, "http://127.0.0.1:1234", fetchImpl);
		expect(events).toEqual([{ event: "status", data: { ok: true } }, { event: "tool_call", data: { callId: "a" } }, { event: "done", data: {} }]);
	});
});
