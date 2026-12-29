import { describe, it, expect, vi } from "vitest";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { BridgeApprovalCoordinator } from "../src/approval.js";
import { SHELL_TOOLS_PROTOCOL_VERSION as version, computeEffectiveShellToolRisk, validateShellToolCatalogSnapshot, type ShellToolCallSseEvent, type ShellToolDescriptor } from "../src/shell-tools-contract.js";
import { ShellToolRelayService } from "../src/shell-tools-relay.js";
import { PairingStore, hasPairingScope } from "../src/pairing.js";

const descriptor = (name = "skill_test"): ShellToolDescriptor => ({ name, description: "test", appId: "test", source: "builtin", tier: 0, riskTier: "none", parameters: { type: "object" } });
const catalog = (tools = [descriptor()]) => ({ protocolVersion: version, revision: 1, clientSessionId: "session", generatedAt: 1, tools });
const request = (tool = "skill_test", args: Record<string, unknown> = {}) => ({ protocolVersion: version, tool, args });

describe("shell tools", () => {
	it("does not trust callback replay flags or non-boolean untrusted markers", async () => {
		const relay = new ShellToolRelayService(); let event!: ShellToolCallSseEvent;
		relay.registerTurnCatalog({ turnRequestId: "turn", ownerTokenId: "owner", catalog: catalog(), emitEvent: (kind, payload) => { if (kind === "tool_call") event = payload as ShellToolCallSseEvent; } });
		const pending = relay.invokeTool({ turnRequestId: "turn", ownerTokenId: "owner", request: request() }); await Promise.resolve(); await Promise.resolve();
		const result = { protocolVersion: version, callId: event.callId, callNonce: event.callNonce, tool: event.tool, ok: true, isError: false, output: "ok", durationMs: 1, replayed: true };
		expect(() => relay.submitResult({ ownerTokenId: "owner", callId: event.callId, result: { ...result, untrusted: "yes" as never } })).toThrow("invalid_request");
		relay.submitResult({ ownerTokenId: "owner", callId: event.callId, result }); expect(await pending).not.toHaveProperty("replayed");
		expect(computeEffectiveShellToolRisk(descriptor("skill_ax_page_publish"), { visibility: "private" }).riskTier).toBe("standard");
	});
	it("fails closed on empty roots and accepts any configured workspace", async () => {
		const base = await fs.mkdtemp(path.join(os.tmpdir(), "shell-roots-")); const first = path.join(base, "first"); const second = path.join(base, "second"); await fs.mkdir(first); await fs.mkdir(second);
		try {
			const empty = new ShellToolRelayService({ workspaceAllow: [] }); empty.registerTurnCatalog({ turnRequestId: "turn", ownerTokenId: "owner", catalog: catalog(), emitEvent: () => {} });
			await expect(empty.invokeTool({ turnRequestId: "turn", ownerTokenId: "owner", request: request("skill_test", { path: "file" }) })).rejects.toMatchObject({ code: "workspace_boundary_denied" });
			const relay = new ShellToolRelayService({ workspaceAllow: [first, second] }); let event!: ShellToolCallSseEvent;
			relay.registerTurnCatalog({ turnRequestId: "turn", ownerTokenId: "owner", catalog: catalog(), emitEvent: (kind, payload) => { if (kind === "tool_call") event = payload as ShellToolCallSseEvent; } });
			const pending = relay.invokeTool({ turnRequestId: "turn", ownerTokenId: "owner", request: request("skill_test", { path: path.join(second, "file") }) });
			for (let i = 0; i < 100 && !event; i++) await new Promise(resolve => setTimeout(resolve, 5));
			expect(event).toBeDefined(); relay.submitResult({ ownerTokenId: "owner", callId: event.callId, result: { protocolVersion: version, callId: event.callId, callNonce: event.callNonce, tool: event.tool, ok: true, isError: false, output: "ok", durationMs: 1 } }); expect(await pending).toHaveProperty("ok", true);
		} finally { await fs.rm(base, { recursive: true, force: true }); }
	});
	it("preserves the publish baseline and escalates public or ambiguous visibility", () => {
		const tool = validateShellToolCatalogSnapshot(catalog([descriptor("skill_ax_page_publish")])).tools[0];
		expect(tool.riskTier).toBe("standard");
		expect(computeEffectiveShellToolRisk(tool, { visibility: "private" })).toEqual({ riskTier: "standard", scope: "session_exact" });
		for (const args of [{ visibility: "public" }, {}, { visibility: null }]) expect(computeEffectiveShellToolRisk(tool, args)).toEqual({ riskTier: "destructive", scope: "once" });
	});
	it("preserves an in-flight call when a catalog refresh is invalid", async () => {
		const relay = new ShellToolRelayService(); let event!: ShellToolCallSseEvent;
		const registration = { turnRequestId: "turn", ownerTokenId: "owner", catalog: catalog(), emitEvent: (kind: string, payload: unknown) => { if (kind === "tool_call") event = payload as ShellToolCallSseEvent; } };
		relay.registerTurnCatalog(registration);
		const pending = relay.invokeTool({ turnRequestId: "turn", ownerTokenId: "owner", request: request() }); await Promise.resolve(); await Promise.resolve();
		expect(() => relay.registerTurnCatalog({ ...registration, catalog: catalog([descriptor("bad-name")]) })).toThrow();
		expect(relay.getTurnCatalog("turn")?.tools[0].name).toBe("skill_test");
		relay.submitResult({ ownerTokenId: "owner", callId: event.callId, result: { protocolVersion: version, callId: event.callId, callNonce: event.callNonce, tool: event.tool, ok: true, isError: false, output: "ok", durationMs: 1 } });
		expect(await pending).toMatchObject({ output: "ok" });
	});
	it("validates callback envelopes and preserves error codes while redacting payloads", async () => {
		const relay = new ShellToolRelayService(); let event!: ShellToolCallSseEvent;
		relay.registerTurnCatalog({ turnRequestId: "turn", ownerTokenId: "owner", catalog: catalog(), emitEvent: (kind, payload) => { if (kind === "tool_call") event = payload as ShellToolCallSseEvent; } });
		const pending = relay.invokeTool({ turnRequestId: "turn", ownerTokenId: "owner", request: request() }); await Promise.resolve(); await Promise.resolve();
		for (const value of [null, "bad", 3, []]) {
			expect(() => relay.submitChunk({ ownerTokenId: "owner", callId: event.callId, chunk: value as never })).toThrowError(expect.objectContaining({ status: 400, code: "invalid_request" }));
			expect(() => relay.submitResult({ ownerTokenId: "owner", callId: event.callId, result: value as never })).toThrowError(expect.objectContaining({ status: 400, code: "invalid_request" }));
		}
		const chunk = { protocolVersion: version, callId: event.callId, callNonce: "x".repeat(event.callNonce.length), seq: 0, kind: "stdout" as const, data: "hello" };
		const result = { protocolVersion: version, callId: event.callId, callNonce: event.callNonce, tool: event.tool, ok: false, isError: true, output: "NAIA_PERMISSION_TOKEN=outputsecret", durationMs: 1, data: { value: "NAIA_PERMISSION_TOKEN=datasecret" }, error: { code: "tool_execution_error" as const, message: "failed with Bearer bearerSecret NAIA_PERMISSION_TOKEN=permissionSecret", retryable: false, details: { token: "xyz", info: "NAIA_PERMISSION_TOKEN=detailSecret" } } };
		expect(() => relay.submitChunk({ ownerTokenId: "owner", callId: event.callId, chunk })).toThrowError(expect.objectContaining({ status: 401, code: "unauthorized" }));
		expect(() => relay.submitResult({ ownerTokenId: "owner", callId: event.callId, result: { ...result, callNonce: "wrong" } })).toThrowError(expect.objectContaining({ status: 401, code: "unauthorized" }));
		expect(() => relay.submitResult({ ownerTokenId: "owner", callId: event.callId, result: { ...result, error: { ...result.error, code: "secret" as never } } })).toThrowError(expect.objectContaining({ status: 400, code: "invalid_request" }));
		relay.submitResult({ ownerTokenId: "owner", callId: event.callId, result });
		expect(await pending).toMatchObject({ output: "NAIA_PERMISSION_TOKEN=[REDACTED]", data: { value: "NAIA_PERMISSION_TOKEN=[REDACTED]" }, error: { code: "tool_execution_error", message: "failed with Bearer [REDACTED] NAIA_PERMISSION_TOKEN=[REDACTED]", retryable: false, details: { token: "[REDACTED]", info: "NAIA_PERMISSION_TOKEN=[REDACTED]" } } });
	});
	it("bounds and expires approval challenge entries", async () => {
		let now = 0; const relay = new ShellToolRelayService({ now: () => now });
		relay.registerTurnCatalog({ turnRequestId: "turn", ownerTokenId: "owner", catalog: catalog([descriptor("skill_ax_doc_delete")]), emitEvent: () => {} });
		for (let i = 0; i < 1001; i++) await relay.invokeTool({ turnRequestId: "turn", ownerTokenId: "owner", request: request("skill_ax_doc_delete", { i }) });
		const challenges = (relay as unknown as { challenges: Map<string, unknown> }).challenges; expect(challenges.size).toBe(1000);
		now = 300_000; await relay.invokeTool({ turnRequestId: "turn", ownerTokenId: "owner", request: request("skill_ax_doc_delete", { i: 1001 }) }); expect(challenges.size).toBe(1);
	});
	it("rejects invalid tools and deterministically caps catalogs", () => {
		for (const tool of [{ ...descriptor(), tier: 3 }, descriptor("mcp__bad"), descriptor("skill_config"), descriptor("bad-name"), { ...descriptor(), storeSignatureVerified: false }]) expect(() => validateShellToolCatalogSnapshot(catalog([tool as ShellToolDescriptor]))).toThrow();
		expect(() => validateShellToolCatalogSnapshot(catalog([descriptor(), descriptor()]))).toThrow();
		const snapshot = validateShellToolCatalogSnapshot(catalog(Array.from({ length: 130 }, (_, i) => descriptor(`tool_${i}`))));
		expect(snapshot.tools).toHaveLength(128); expect(snapshot.truncatedTools).toEqual(["tool_128", "tool_129"]);
	});
	it("enforces server risk floors", () => {
		for (const name of ["skill_ax_page_publish", "skill_appstore_install", "skill_appstore_uninstall"]) expect(computeEffectiveShellToolRisk(descriptor(name), {})).toEqual({ riskTier: "destructive", scope: "once" });
		for (const name of ["skill_ax_doc_delete", "skill_ax_schedule_delete", "skill_workspace_edit_open_file", "skill_workspace_terminal_exec"]) expect(computeEffectiveShellToolRisk(descriptor(name), {}).riskTier).toBe("standard");
		for (const name of ["skill_ax_schedule_upsert", "skill_ax_schedule_complete", "skill_ax_doc_write", "skill_ax_hwpx_fill", "skill_ax_xlsx_write", "skill_ax_pptx_write"]) expect(computeEffectiveShellToolRisk(descriptor(name), {}).riskTier).toBe("none");
	});
	it("binds results to owner and nonce, redacts secrets and deduplicates", async () => {
		const relay = new ShellToolRelayService(); let event!: ShellToolCallSseEvent;
		relay.registerTurnCatalog({ turnRequestId: "turn", ownerTokenId: "owner", catalog: catalog(), emitEvent: (kind, payload) => { if (kind === "tool_call") event = payload as ShellToolCallSseEvent; } });
		const input = { turnRequestId: "turn", ownerTokenId: "owner", request: { ...request(), idempotencyKey: "key" } };
		const resultPromise = relay.invokeTool(input); await Promise.resolve(); await Promise.resolve();
		const result = { protocolVersion: version, callId: event.callId, callNonce: event.callNonce, tool: event.tool, ok: true, isError: false, output: "Bearer secret NAIA_TURN_TOKEN=secret approvalCode=secret", durationMs: 1 };
		expect(() => relay.submitResult({ ownerTokenId: "other", callId: event.callId, result })).toThrow("call_not_found");
		expect(() => relay.submitResult({ ownerTokenId: "owner", callId: event.callId, result: { ...result, callNonce: "wrong" } })).toThrow("unauthorized");
		relay.submitChunk({ ownerTokenId: "owner", callId: event.callId, chunk: { protocolVersion: version, callId: event.callId, callNonce: event.callNonce, seq: 0, kind: "stdout", data: "hello" } });
		relay.submitResult({ ownerTokenId: "owner", callId: event.callId, result }); const response = await resultPromise; expect("output" in response && response.output).not.toContain("secret"); expect(response).not.toHaveProperty("callNonce");
		expect(await relay.invokeTool(input)).toHaveProperty("replayed", true);
		await expect(relay.invokeTool({ ...input, request: { ...input.request, args: { changed: true } } })).rejects.toMatchObject({ code: "idempotency_conflict" });
	});
	it("requires digest-bound single-use destructive approval", async () => {
		const approval = new BridgeApprovalCoordinator(); const relay = new ShellToolRelayService({ approvalCoordinator: approval }); let event!: ShellToolCallSseEvent;
		relay.registerTurnCatalog({ turnRequestId: "turn", ownerTokenId: "owner", catalog: catalog([descriptor("skill_appstore_install")]), emitEvent: (kind, payload) => { if (kind === "tool_call") event = payload as ShellToolCallSseEvent; } });
		const input = { turnRequestId: "turn", ownerTokenId: "owner", request: request("skill_appstore_install") };
		const challenge = await relay.invokeTool(input); if (!("approvalId" in challenge)) throw new Error("missing challenge");
		const decision = approval.decide(challenge.approvalId, { decision: "approve", approvalCode: challenge.approvalCode, scope: "once" });
		const pending = relay.invokeTool({ ...input, request: { ...input.request, approvalToken: decision.approvalToken } }); await Promise.resolve(); await Promise.resolve();
		relay.submitResult({ ownerTokenId: "owner", callId: event.callId, result: { protocolVersion: version, callId: event.callId, callNonce: event.callNonce, tool: event.tool, ok: true, isError: false, output: "ok", durationMs: 1 } }); await pending;
		expect(await relay.invokeTool({ ...input, request: { ...input.request, approvalToken: decision.approvalToken } })).toHaveProperty("status", 202);
	});
	it("rejects replay, injection and oversized inputs", async () => {
		const relay = new ShellToolRelayService({ now: () => 100_000 }); relay.registerTurnCatalog({ turnRequestId: "turn", ownerTokenId: "owner", catalog: catalog(), emitEvent: () => {} });
		expect(() => relay.checkReplay({ tokenId: "owner", timestamp: 69_999, nonce: "0123456789abcdef" })).toThrow("replay_detected");
		relay.checkReplay({ tokenId: "owner", timestamp: 100_000, nonce: "0123456789abcdef" }); expect(() => relay.checkReplay({ tokenId: "owner", timestamp: 100_000, nonce: "0123456789abcdef" })).toThrow("replay_detected");
		const input = { turnRequestId: "turn", ownerTokenId: "owner", request: request() };
		await expect(relay.invokeTool({ ...input, request: { ...input.request, args: JSON.parse('{"__proto__":{"polluted":true}}') } })).rejects.toMatchObject({ status: 400 });
		await expect(relay.invokeTool({ ...input, request: { ...input.request, args: { data: "x".repeat(65536) } } })).rejects.toMatchObject({ status: 413 });
		await expect(relay.invokeTool({ ...input, request: { ...input.request, bin: "sh" } })).rejects.toMatchObject({ status: 400 });
	});
	it("denies traversal, bidi and symlink escapes", async () => {
		const base = await fs.mkdtemp(path.join(os.tmpdir(), "shell-tools-")); const workspace = path.join(base, "workspace"); await fs.mkdir(workspace); await fs.symlink(base, path.join(workspace, "escape"));
		try { const relay = new ShellToolRelayService({ workspaceAllow: workspace }); relay.registerTurnCatalog({ turnRequestId: "turn", ownerTokenId: "owner", catalog: catalog(), emitEvent: () => {} });
			for (const bad of ["../secret", "%2e%2e/secret", "foo\\bar", "abc\u202edef", "escape/secret"]) await expect(relay.invokeTool({ turnRequestId: "turn", ownerTokenId: "owner", request: request("skill_test", { path: bad }) })).rejects.toMatchObject({ status: 403, code: "workspace_boundary_denied" });
		} finally { await fs.rm(base, { recursive: true, force: true }); }
	});
	it("cancels pending calls on disconnect and enforces concurrency", async () => {
		const relay = new ShellToolRelayService(); const events: string[] = []; relay.registerTurnCatalog({ turnRequestId: "turn", ownerTokenId: "owner", catalog: catalog(), emitEvent: kind => { events.push(kind); } });
		const input = { turnRequestId: "turn", ownerTokenId: "owner", request: request() }; const calls = Array.from({ length: 4 }, () => relay.invokeTool(input)); await Promise.resolve(); await Promise.resolve();
		await expect(relay.invokeTool(input)).rejects.toMatchObject({ status: 429, code: "rate_limited" }); relay.unregisterTurn("turn");
		for (const result of await Promise.all(calls)) expect(result).toMatchObject({ error: { code: "shell_disconnected" } }); expect(events).toHaveLength(4);
	});
	it("times out and emits cancellation", async () => {
		vi.useFakeTimers(); try { const relay = new ShellToolRelayService(); const events: string[] = []; relay.registerTurnCatalog({ turnRequestId: "turn", ownerTokenId: "owner", catalog: catalog(), emitEvent: kind => events.push(kind) });
			const pending = relay.invokeTool({ turnRequestId: "turn", ownerTokenId: "owner", request: { ...request(), timeoutMs: 1000 } }); await Promise.resolve(); await Promise.resolve(); await vi.advanceTimersByTimeAsync(1000);
			expect(await pending).toMatchObject({ error: { code: "tool_timeout" } }); expect(events).toEqual(["tool_call", "tool_cancel"]);
		} finally { vi.useRealTimers(); }
	});
	it("persists explicit v3 scopes and defaults without invoke", async () => {
		const dir = await fs.mkdtemp(path.join(os.tmpdir(), "pairing-scopes-")); try { const store = await PairingStore.create({ stateDir: dir }); const first = await store.exchangeCode(store.generateCode().code, "one"); if (!first.ok) throw new Error("pairing failed"); expect(hasPairingScope(store.verifyToken(first.token).scopes, "shell_tools:invoke")).toBe(false);
			const second = await store.exchangeCode(store.generateCode().code, "two", ["shell_tools:invoke"]); if (!second.ok) throw new Error("pairing failed"); expect(JSON.parse(await fs.readFile(path.join(dir, "pairings.json"), "utf8")).version).toBe(3); const reloaded = await PairingStore.create({ stateDir: dir }); expect(reloaded.verifyToken(second.token).scopes).toEqual(["shell_tools:invoke"]);
		} finally { await fs.rm(dir, { recursive: true, force: true }); }
	});
	it("rejects unregistered tools, all dangerous keys and execution overrides", async () => {
		const relay = new ShellToolRelayService(); const emit = vi.fn();
		relay.registerTurnCatalog({ turnRequestId: "turn", ownerTokenId: "owner", catalog: catalog(), emitEvent: emit });
		const invoke = (req: ReturnType<typeof request> & Record<string, unknown>) => relay.invokeTool({ turnRequestId: "turn", ownerTokenId: "owner", request: req });
		for (const name of ["skill_notify_slack", "skill_config", "cli_auto_approve", "unknown_tool"]) await expect(invoke(request(name))).rejects.toMatchObject({ status: 403, code: "tool_not_allowed" });
		for (const key of ["__proto__", "constructor", "prototype"]) await expect(invoke(request("skill_test", JSON.parse(`{"nested":{"${key}":1}}`)))).rejects.toMatchObject({ status: 400, code: "invalid_request" });
		for (const key of ["bin", "env"]) await expect(invoke({ ...request(), [key]: "unsafe" })).rejects.toMatchObject({ status: 400, code: "invalid_request" });
		expect(emit).not.toHaveBeenCalled();
	});
	it("validates chunk ordering and size, caps total, and rejects duplicate results", async () => {
		const relay = new ShellToolRelayService(); let event!: ShellToolCallSseEvent;
		relay.registerTurnCatalog({ turnRequestId: "turn", ownerTokenId: "owner", catalog: catalog(), emitEvent: (kind, payload) => { if (kind === "tool_call") event = payload as ShellToolCallSseEvent; } });
		const pending = relay.invokeTool({ turnRequestId: "turn", ownerTokenId: "owner", request: { ...request(), stream: true } }); await Promise.resolve(); await Promise.resolve();
		const chunk = { protocolVersion: version, callId: event.callId, callNonce: event.callNonce, seq: 0, kind: "stdout" as const, data: "x".repeat(65536) };
		expect(() => relay.submitChunk({ ownerTokenId: "owner", callId: event.callId, chunk: { ...chunk, seq: 1 } })).toThrow("invalid_request");
		expect(() => relay.submitChunk({ ownerTokenId: "owner", callId: event.callId, chunk: { ...chunk, data: chunk.data + "x" } })).toThrow("payload_too_large");
		for (let seq = 0; seq < 17; seq++) expect(relay.submitChunk({ ownerTokenId: "owner", callId: event.callId, chunk: { ...chunk, seq } }).truncated).toBe(seq === 16);
		const result = { protocolVersion: version, callId: event.callId, callNonce: event.callNonce, tool: event.tool, ok: true, isError: false, output: "Bearer secret sk-abcdefghijklmnop nat_abcdefghijklmnop NAIA_TURN_TOKEN=secret approvalCode=secret", durationMs: 1 };
		relay.submitResult({ ownerTokenId: "owner", callId: event.callId, result });
		const response = await pending; expect(response).toHaveProperty("truncated", true); expect(JSON.stringify(response)).not.toMatch(/secret|sk-abcdefghijklmnop|nat_abcdefghijklmnop/); expect(response).not.toHaveProperty("callNonce");
		expect(() => relay.submitResult({ ownerTokenId: "owner", callId: event.callId, result })).toThrow("call_already_terminal");
	});
	it("enforces per-token rate limits and aborts caller requests", async () => {
		const relay = new ShellToolRelayService({ now: () => 100_000 }); let event!: ShellToolCallSseEvent; const events: string[] = [];
		relay.registerTurnCatalog({ turnRequestId: "turn", ownerTokenId: "owner", catalog: catalog(), emitEvent: (kind, payload) => { events.push(kind); if (kind === "tool_call") event = payload as ShellToolCallSseEvent; } });
		for (let i = 0; i < 59; i++) {
			const pending = relay.invokeTool({ turnRequestId: "turn", ownerTokenId: "owner", request: request() }); await Promise.resolve(); await Promise.resolve();
			relay.submitResult({ ownerTokenId: "owner", callId: event.callId, result: { protocolVersion: version, callId: event.callId, callNonce: event.callNonce, tool: event.tool, ok: true, isError: false, output: "ok", durationMs: 1 } }); await pending;
		}
		const controller = new AbortController(); const pending = relay.invokeTool({ turnRequestId: "turn", ownerTokenId: "owner", request: request(), signal: controller.signal }); await Promise.resolve(); await Promise.resolve(); controller.abort();
		expect(await pending).toMatchObject({ error: { code: "tool_canceled" } }); expect(events.at(-1)).toBe("tool_cancel");
		await expect(relay.invokeTool({ turnRequestId: "turn", ownerTokenId: "owner", request: request() })).rejects.toMatchObject({ status: 429, code: "rate_limited" });
	});
	it("does not accept reusable approval for destructive tools", async () => {
		const approval = new BridgeApprovalCoordinator(); const relay = new ShellToolRelayService({ approvalCoordinator: approval });
		relay.registerTurnCatalog({ turnRequestId: "turn", ownerTokenId: "owner", catalog: catalog([descriptor("skill_ax_page_publish")]), emitEvent: () => {} });
		const input = { turnRequestId: "turn", ownerTokenId: "owner", request: request("skill_ax_page_publish", { visibility: "public" }) };
		const challenge = await relay.invokeTool(input); if (!("approvalId" in challenge)) throw new Error("missing challenge");
		const decision = approval.decide(challenge.approvalId, { decision: "approve", approvalCode: challenge.approvalCode, scope: "session_exact" });
		if (decision.ok && decision.approvalToken) expect(await relay.invokeTool({ ...input, request: { ...input.request, approvalToken: decision.approvalToken } })).toHaveProperty("status", 202);
		else expect(decision.ok).toBe(false);
	});
});
