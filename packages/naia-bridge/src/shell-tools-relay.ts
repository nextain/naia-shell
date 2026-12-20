import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { BridgeApprovalCoordinator, computeApprovalDigest } from "./approval.js";
import { redactSecrets } from "./audit-log.js";
import { computeEffectiveShellToolRisk, validateShellToolCatalogSnapshot, SHELL_TOOLS_PROTOCOL_VERSION, MAX_SHELL_TOOL_ARGS_BYTES, MAX_SHELL_TOOL_CHUNK_BYTES, MAX_SHELL_TOOL_RESULT_BYTES, DEFAULT_SHELL_TOOL_TIMEOUT_MS, MAX_SHELL_TOOL_TIMEOUT_MS, type ShellToolInvokeRequest, type ShellToolCatalogSnapshot, type ShellToolDiscoveryResponse, type ShellToolCallSseEvent, type ShellToolCancelSseEvent, type ShellToolStreamChunk, type ShellToolResultEnvelope, type ShellToolErrorCode } from "./shell-tools-contract.js";

export class ShellToolRelayError extends Error {
	constructor(public status: number, public code: ShellToolErrorCode) { super(code); }
}
type Emitter = (event: "tool_call" | "tool_cancel", payload: ShellToolCallSseEvent | ShellToolCancelSseEvent) => void;
type Turn = { ownerTokenId: string; catalog: ShellToolCatalogSnapshot; emitEvent: Emitter };
type Pending = { turnId: string; owner: string; nonce: string; tool: string; seq: number; bytes: number; truncated: boolean; timer: ReturnType<typeof setTimeout>; settle: (result: ShellToolResultEnvelope) => void; abortCleanup?: () => void };
type InvokeInput = { turnRequestId: string; ownerTokenId: string; request: ShellToolInvokeRequest; signal?: AbortSignal };
type ServiceOptions = { workspaceAllow?: string; approvalCoordinator?: BridgeApprovalCoordinator; now?: () => number };
function fail(status: number, code: ShellToolErrorCode): never { throw new ShellToolRelayError(status, code); }
const plain = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v) && (Object.getPrototypeOf(v) === Object.prototype || Object.getPrototypeOf(v) === null);
function canonical(value: unknown): string { if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`; if (plain(value)) return `{${Object.keys(value).sort().map(k => `${JSON.stringify(k)}:${canonical(value[k])}`).join(",")}}`; return JSON.stringify(value); }
function safeObject(value: unknown): boolean { if (Array.isArray(value)) return value.every(safeObject); if (value && typeof value === "object") return plain(value) && Object.keys(value).every(k => !["__proto__", "constructor", "prototype"].includes(k) && safeObject(value[k])); return value === null || ["string", "number", "boolean"].includes(typeof value); }
function redactExtra(value: unknown): unknown { if (typeof value === "string") return value.replace(/\b(NAIA_TURN_TOKEN|turnToken|approvalCode)(\s*[=:]\s*)[^\s,;]+/gi, "$1$2[REDACTED]"); if (Array.isArray(value)) return value.map(redactExtra); if (plain(value)) return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, redactExtra(v)])); return value; }

export class ShellToolRelayService {
	private turns = new Map<string, Turn>();
	private pending = new Map<string, Pending>();
	private terminal = new Map<string, string>();
	private nonces = new Map<string, number>();
	private rates = new Map<string, number[]>();
	private cache = new Map<string, { digest: string; expires: number; promise: Promise<ShellToolResultEnvelope> }>();
	private challenges = new Map<string, Array<{ id: string; digest: string }>>();
	private now: () => number;
	private approval: BridgeApprovalCoordinator;
	constructor(private options: ServiceOptions = {}) { this.now = options.now ?? Date.now; this.approval = options.approvalCoordinator ?? new BridgeApprovalCoordinator(); }
	registerTurnCatalog(input: { turnRequestId: string; ownerTokenId: string; catalog: unknown; emitEvent: Emitter; allowBrowser?: boolean }): void {
		if (this.turns.has(input.turnRequestId)) this.unregisterTurn(input.turnRequestId);
		this.turns.set(input.turnRequestId, { ownerTokenId: input.ownerTokenId, catalog: validateShellToolCatalogSnapshot(input.catalog, { allowBrowser: input.allowBrowser }), emitEvent: input.emitEvent });
	}
	getTurnCatalog(turnRequestId: string): ShellToolDiscoveryResponse | null { const turn = this.turns.get(turnRequestId); return turn ? { protocolVersion: SHELL_TOOLS_PROTOCOL_VERSION, revision: turn.catalog.revision, turnRequestId, tools: structuredClone(turn.catalog.tools) } : null; }
	unregisterTurn(turnRequestId: string, reason: "turn_canceled" | "shell_disconnected" = "shell_disconnected"): void { for (const [id, p] of this.pending) if (p.turnId === turnRequestId) this.finishCanceled(id, reason); this.turns.delete(turnRequestId); }
	checkReplay(input: { tokenId: string; timestamp: number; nonce: string }): void {
		const now = this.now(); if (!Number.isFinite(input.timestamp) || Math.abs(now - input.timestamp) > 30_000 || typeof input.nonce !== "string" || !/^(?:[a-f0-9]{16,64}|[a-f0-9-]{36})$/i.test(input.nonce)) fail(409, "replay_detected");
		for (const [k, t] of this.nonces) if (t <= now - 60_000) this.nonces.delete(k);
		const key = `${input.tokenId}\0${input.nonce}`; if (this.nonces.has(key)) fail(409, "replay_detected");
		if (this.nonces.size >= 4096) this.nonces.delete(this.nonces.keys().next().value!); this.nonces.set(key, now);
	}
	private async paths(args: unknown): Promise<void> {
		if (!this.options.workspaceAllow) return;
		const root = await fs.realpath(this.options.workspaceAllow);
		const walk = async (value: unknown): Promise<void> => { if (Array.isArray(value)) { for (const v of value) await walk(v); } else if (plain(value)) { for (const [key, v] of Object.entries(value)) { if (["path", "filePath", "sourcePath", "templatePath", "outputPath", "cwd"].includes(key)) { if (typeof v !== "string" || /\\|%2e|%2f|%5c|[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/i.test(v) || v.split("/").includes("..")) fail(403, "workspace_boundary_denied"); const target = path.resolve(root, v); let probe = target; while (true) { try { probe = await fs.realpath(probe); break; } catch (e) { if ((e as NodeJS.ErrnoException).code !== "ENOENT" || path.dirname(probe) === probe) fail(403, "workspace_boundary_denied"); probe = path.dirname(probe); } } const rel = path.relative(root, probe); if (rel === ".." || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) fail(403, "workspace_boundary_denied"); } else await walk(v); } } };
		await walk(args);
	}
	async invokeTool(input: InvokeInput): Promise<ShellToolResultEnvelope | { status: 202; error: { code: "approval_required"; message: string }; approvalId: string; approvalCode?: string }> {
		const turn = this.turns.get(input.turnRequestId); if (!turn || turn.ownerTokenId !== input.ownerTokenId) fail(503, "shell_unavailable");
		const req = input.request; if (!plain(req) || "bin" in req || "env" in req || req.protocolVersion !== SHELL_TOOLS_PROTOCOL_VERSION || !plain(req.args) || !safeObject(req.args)) fail(400, "invalid_request");
		let serialized: string; try { serialized = JSON.stringify(req.args); } catch { return fail(400, "invalid_request"); } if (Buffer.byteLength(serialized) > MAX_SHELL_TOOL_ARGS_BYTES) fail(413, "payload_too_large");
		const tool = turn.catalog.tools.find(t => t.name === req.tool); if (!tool) fail(403, "tool_not_allowed");
		await this.paths(req.args);
		const body = JSON.parse(canonical(req.args)); const digest = computeApprovalDigest({ tokenId: input.ownerTokenId, method: "TOOL", path: `${input.turnRequestId}/${tool.name}`, body });
		const key = req.idempotencyKey ? JSON.stringify([input.ownerTokenId, input.turnRequestId, req.idempotencyKey]) : undefined;
		for (const [k, v] of this.cache) if (v.expires <= this.now()) this.cache.delete(k);
		if (key && this.cache.has(key)) { const cached = this.cache.get(key)!; if (cached.digest !== digest) fail(409, "idempotency_conflict"); return { ...await cached.promise, replayed: true }; }
		const risk = computeEffectiveShellToolRisk(tool, req.args);
		if (risk.riskTier !== "none") {
			const challenges = this.challenges.get(digest) ?? [];
			const approved = !!req.approvalToken && challenges.some(challenge => { const record = this.approval.get(challenge.id); return !!record && record.status === "approved" && (risk.riskTier !== "destructive" || record.scope === "once") && this.approval.consumeApprovalToken(req.approvalToken!, challenge.digest); });
			if (!approved) { const challengeDigest = crypto.createHash("sha256").update(digest).update(crypto.randomBytes(16)).digest("hex"); const c = this.approval.createApproval({ tool: tool.name, summary: tool.name, digest: challengeDigest, tokenId: input.ownerTokenId, riskTier: risk.riskTier }); challenges.push({ id: c.approvalId, digest: challengeDigest }); this.challenges.set(digest, challenges.slice(-20)); return { status: 202, error: { code: "approval_required", message: "Approval required" }, approvalId: c.approvalId, approvalCode: c.approvalCode }; }
		}
		const recent = (this.rates.get(input.ownerTokenId) ?? []).filter(t => t > this.now() - 60_000); if (recent.length >= 60 || [...this.pending.values()].filter(p => p.turnId === input.turnRequestId).length >= 4) fail(429, "rate_limited"); recent.push(this.now()); this.rates.set(input.ownerTokenId, recent);
		if (this.turns.get(input.turnRequestId) !== turn) fail(503, "shell_unavailable");
		const callId = `stc_${crypto.randomBytes(12).toString("hex")}`; const nonce = crypto.randomBytes(16).toString("hex"); const timeout = Math.max(1000, Math.min(MAX_SHELL_TOOL_TIMEOUT_MS, Number.isFinite(req.timeoutMs) ? req.timeoutMs! : DEFAULT_SHELL_TOOL_TIMEOUT_MS));
		const promise = new Promise<ShellToolResultEnvelope>(resolve => { const timer = setTimeout(() => this.finishCanceled(callId, "timeout"), timeout); this.pending.set(callId, { turnId: input.turnRequestId, owner: input.ownerTokenId, nonce, tool: tool.name, seq: 0, bytes: 0, truncated: false, timer, settle: resolve }); });
		if (key) { if (this.cache.size >= 1000) this.cache.delete(this.cache.keys().next().value!); this.cache.set(key, { digest, expires: this.now() + 300_000, promise }); }
		if (input.signal) { const abort = () => this.finishCanceled(callId, "caller_abort"); input.signal.addEventListener("abort", abort, { once: true }); this.pending.get(callId)!.abortCleanup = () => input.signal!.removeEventListener("abort", abort); if (input.signal.aborted) abort(); }
		if (this.pending.has(callId)) try { turn.emitEvent("tool_call", { protocolVersion: SHELL_TOOLS_PROTOCOL_VERSION, requestId: input.turnRequestId, callId, callNonce: nonce, tool: tool.name, appId: tool.appId, args: req.args, deadlineMs: this.now() + timeout, stream: !!req.stream, idempotencyKey: req.idempotencyKey }); } catch { this.finishCanceled(callId, "shell_disconnected"); }
		return promise;
	}
	private getPending(owner: string, id: string, nonce: string): Pending { const p = this.pending.get(id); if (!p) return fail(this.terminal.get(id) === owner ? 409 : 404, this.terminal.get(id) === owner ? "call_already_terminal" : "call_not_found"); if (p.owner !== owner) fail(404, "call_not_found"); if (p.nonce !== nonce) fail(403, "unauthorized"); return p; }
	submitChunk(input: { ownerTokenId: string; callId: string; chunk: ShellToolStreamChunk }): { truncated: boolean } { const c = input.chunk; const p = this.getPending(input.ownerTokenId, input.callId, c.callNonce); if (c.callId !== input.callId || c.protocolVersion !== SHELL_TOOLS_PROTOCOL_VERSION || c.seq !== p.seq || !["progress", "stdout", "partial"].includes(c.kind) || typeof c.data !== "string") fail(400, "invalid_request"); const bytes = Buffer.byteLength(c.data); if (bytes > MAX_SHELL_TOOL_CHUNK_BYTES) fail(413, "payload_too_large"); p.seq++; p.bytes += bytes; if (p.bytes > MAX_SHELL_TOOL_RESULT_BYTES || c.truncated) p.truncated = true; return { truncated: p.truncated }; }
	submitResult(input: { ownerTokenId: string; callId: string; result: ShellToolResultEnvelope }): void { const r = input.result; const p = this.getPending(input.ownerTokenId, input.callId, r.callNonce ?? ""); if (r.protocolVersion !== SHELL_TOOLS_PROTOCOL_VERSION || r.callId !== input.callId || r.tool !== p.tool || typeof r.output !== "string" || typeof r.ok !== "boolean" || typeof r.isError !== "boolean" || !Number.isFinite(r.durationMs)) fail(400, "invalid_request"); if (Buffer.byteLength(JSON.stringify(r)) > MAX_SHELL_TOOL_RESULT_BYTES) fail(413, "payload_too_large"); const { callNonce: _, ...safe } = r; const result = redactExtra(redactSecrets(safe)) as ShellToolResultEnvelope; if (p.truncated) result.truncated = true; this.settle(input.callId, result); }
	cancelCall(callId: string, reason: "caller_abort" | "turn_canceled" | "approval_canceled" = "caller_abort"): void { this.finishCanceled(callId, reason); }
	private finishCanceled(id: string, reason: "caller_abort" | "turn_canceled" | "approval_canceled" | "timeout" | "shell_disconnected"): void { const p = this.pending.get(id); if (!p) return; if (reason !== "shell_disconnected") try { this.turns.get(p.turnId)?.emitEvent("tool_cancel", { protocolVersion: SHELL_TOOLS_PROTOCOL_VERSION, requestId: p.turnId, callId: id, reason }); } catch {} const code = reason === "timeout" ? "tool_timeout" : reason === "shell_disconnected" ? "shell_disconnected" : "tool_canceled"; this.settle(id, { protocolVersion: SHELL_TOOLS_PROTOCOL_VERSION, callId: id, tool: p.tool, ok: false, isError: true, output: "", durationMs: 0, error: { code, message: code, retryable: false } }); }
	private settle(id: string, result: ShellToolResultEnvelope): void { const p = this.pending.get(id); if (!p) return; clearTimeout(p.timer); p.abortCleanup?.(); this.pending.delete(id); if (this.terminal.size >= 4096) this.terminal.delete(this.terminal.keys().next().value!); this.terminal.set(id, p.owner); p.settle(result); }
}
