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
type ServiceOptions = { workspaceAllow?: string | string[]; approvalCoordinator?: BridgeApprovalCoordinator; now?: () => number };
function fail(status: number, code: ShellToolErrorCode): never { throw new ShellToolRelayError(status, code); }
const plain = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v) && (Object.getPrototypeOf(v) === Object.prototype || Object.getPrototypeOf(v) === null);
function canonical(value: unknown): string { if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`; if (plain(value)) return `{${Object.keys(value).sort().map(k => `${JSON.stringify(k)}:${canonical(value[k])}`).join(",")}}`; return JSON.stringify(value); }
function safeObject(value: unknown): boolean { if (Array.isArray(value)) return value.every(safeObject); if (value && typeof value === "object") return plain(value) && Object.keys(value).every(k => !["__proto__", "constructor", "prototype"].includes(k) && safeObject(value[k])); return value === null || ["string", "number", "boolean"].includes(typeof value); }
function redactExtra(value: unknown): unknown { if (typeof value === "string") return value.replace(/\b(NAIA_TURN_TOKEN|NAIA_PERMISSION_TOKEN|turnToken|approvalCode)(\s*[=:]\s*)[^\s,;]+/gi, "$1$2[REDACTED]"); if (Array.isArray(value)) return value.map(redactExtra); if (plain(value)) return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, redactExtra(v)])); return value; }
const errorCodes = new Set<ShellToolErrorCode>(["invalid_request", "schema_validation_failed", "unauthorized", "query_token_forbidden", "forbidden_scope", "tool_not_allowed", "workspace_boundary_denied", "approval_required", "approval_denied", "call_not_found", "idempotency_conflict", "replay_detected", "call_already_terminal", "payload_too_large", "rate_limited", "shell_unavailable", "shell_disconnected", "tool_timeout", "tool_canceled", "tool_execution_error"]);

export class ShellToolRelayService {
	private turns = new Map<string, Turn>();
	private pending = new Map<string, Pending>();
	private terminal = new Map<string, string>();
	private nonces = new Map<string, number>();
	private rates = new Map<string, number[]>();
	private cache = new Map<string, { digest: string; expires: number; promise: Promise<ShellToolResultEnvelope> }>();
	private challenges = new Map<string, Array<{ id: string; digest: string; expires: number }>>();
	private now: () => number;
	private approval: BridgeApprovalCoordinator;
	constructor(private options: ServiceOptions = {}) { this.now = options.now ?? Date.now; this.approval = options.approvalCoordinator ?? new BridgeApprovalCoordinator(); }
	registerTurnCatalog(input: { turnRequestId: string; ownerTokenId: string; catalog: unknown; emitEvent: Emitter; allowBrowser?: boolean }): void {
		const catalog = validateShellToolCatalogSnapshot(input.catalog, { allowBrowser: input.allowBrowser });
		if (this.turns.has(input.turnRequestId)) this.unregisterTurn(input.turnRequestId);
		this.turns.set(input.turnRequestId, { ownerTokenId: input.ownerTokenId, catalog, emitEvent: input.emitEvent });
	}
	getTurnCatalog(turnRequestId: string): ShellToolDiscoveryResponse | null { const turn = this.turns.get(turnRequestId); return turn ? { protocolVersion: SHELL_TOOLS_PROTOCOL_VERSION, revision: turn.catalog.revision, turnRequestId, tools: structuredClone(turn.catalog.tools) } : null; }
	getTurnOwner(id: string): string | null { return this.turns.get(id)?.ownerTokenId ?? null; }
	findActiveTurnForOwner(owner: string, session?: string): string | null { for (const [id, turn] of this.turns) if (turn.ownerTokenId === owner && (session === undefined || turn.catalog.clientSessionId === session)) return id; return null; }
	updateTurnCatalog(input: { turnRequestId: string; ownerTokenId: string; catalog: unknown; allowBrowser?: boolean }): ShellToolDiscoveryResponse {
		const turn = this.turns.get(input.turnRequestId); if (!turn || turn.ownerTokenId !== input.ownerTokenId) fail(404, "call_not_found");
		const catalog = validateShellToolCatalogSnapshot(input.catalog, { allowBrowser: input.allowBrowser });
		for (const [id, pending] of this.pending) if (pending.turnId === input.turnRequestId && !catalog.tools.some(tool => tool.name === pending.tool)) this.finishCanceled(id, "turn_canceled");
		turn.catalog = catalog; return this.getTurnCatalog(input.turnRequestId)!;
	}
	unregisterTurn(turnRequestId: string, reason: "turn_canceled" | "shell_disconnected" = "shell_disconnected"): void { for (const [id, p] of this.pending) if (p.turnId === turnRequestId) this.finishCanceled(id, reason); this.turns.delete(turnRequestId); }
	checkReplay(input: { tokenId: string; timestamp: number; nonce: string }): void {
		const now = this.now(); if (!Number.isFinite(input.timestamp) || Math.abs(now - input.timestamp) > 30_000 || typeof input.nonce !== "string" || !/^(?:[a-f0-9]{16,64}|[a-f0-9-]{36})$/i.test(input.nonce)) fail(409, "replay_detected");
		for (const [k, t] of this.nonces) if (t <= now - 60_000) this.nonces.delete(k);
		const key = `${input.tokenId}\0${input.nonce}`; if (this.nonces.has(key)) fail(409, "replay_detected");
		if (this.nonces.size >= 4096) this.nonces.delete(this.nonces.keys().next().value!); this.nonces.set(key, now);
	}
	private async paths(args: unknown): Promise<void> {
		if (this.options.workspaceAllow === undefined) return;
		const configured = Array.isArray(this.options.workspaceAllow) ? this.options.workspaceAllow : [this.options.workspaceAllow];
		const roots: string[] = []; for (const root of configured) { try { roots.push(await fs.realpath(root)); } catch { /* Invalid roots never grant access. */ } }
		const inside = (root: string, candidate: string) => { const rel = path.relative(root, candidate); return rel !== ".." && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel); };
		const walk = async (value: unknown): Promise<void> => { if (Array.isArray(value)) { for (const v of value) await walk(v); } else if (plain(value)) { for (const [key, v] of Object.entries(value)) { if (["path", "filePath", "sourcePath", "templatePath", "outputPath", "cwd"].includes(key)) {
			if (typeof v !== "string" || /\\|%2e|%2f|%5c|[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/i.test(v) || v.split("/").includes("..")) fail(403, "workspace_boundary_denied");
			let allowed = false; for (const root of roots) { const target = path.resolve(root, v); if (!inside(root, target)) continue; let probe = target; while (true) { try { probe = await fs.realpath(probe); break; } catch (e) { if ((e as NodeJS.ErrnoException).code !== "ENOENT" || path.dirname(probe) === probe) { probe = ""; break; } probe = path.dirname(probe); } } if (probe && inside(root, probe)) { allowed = true; break; } } if (!allowed) fail(403, "workspace_boundary_denied");
		} else await walk(v); } } };
		await walk(args);
	}
	async invokeTool(input: InvokeInput): Promise<ShellToolResultEnvelope | { status: 202; error: { code: "approval_required"; message: string }; approvalId: string; challengeId: string; approvalCode: string; tool: string; summary: string; riskTier: "standard" | "destructive"; expiresAt: number }> {
		const turn = this.turns.get(input.turnRequestId); if (!turn || turn.ownerTokenId !== input.ownerTokenId) fail(503, "shell_unavailable");
		const req = input.request; if (!plain(req) || "bin" in req || "env" in req || req.protocolVersion !== SHELL_TOOLS_PROTOCOL_VERSION || !plain(req.args) || !safeObject(req.args)) fail(400, "invalid_request");
		let serialized: string; try { serialized = JSON.stringify(req.args); } catch { return fail(400, "invalid_request"); } if (Buffer.byteLength(serialized) > MAX_SHELL_TOOL_ARGS_BYTES) fail(413, "payload_too_large");
		const tool = turn.catalog.tools.find(t => t.name === req.tool); if (!tool) fail(403, "tool_not_allowed");
		await this.paths(req.args);
		if (this.turns.get(input.turnRequestId) !== turn || !turn.catalog.tools.includes(tool)) fail(403, "tool_not_allowed");
		const body = JSON.parse(canonical(req.args)); const digest = computeApprovalDigest({ tokenId: input.ownerTokenId, method: "TOOL", path: `${input.turnRequestId}/${tool.name}`, body });
		const key = req.idempotencyKey ? JSON.stringify([input.ownerTokenId, input.turnRequestId, req.idempotencyKey]) : undefined;
		for (const [k, v] of this.cache) if (v.expires <= this.now()) this.cache.delete(k);
		if (key && this.cache.has(key)) { const cached = this.cache.get(key)!; if (cached.digest !== digest) fail(409, "idempotency_conflict"); return { ...await cached.promise, replayed: true }; }
		const risk = computeEffectiveShellToolRisk(tool, req.args);
		if (risk.riskTier !== "none") {
			for (const [k, entries] of this.challenges) { const live = entries.filter(entry => entry.expires > this.now()); if (live.length) this.challenges.set(k, live); else this.challenges.delete(k); }
			const challenges = this.challenges.get(digest) ?? [];
			const approved = !!req.approvalToken && challenges.some(challenge => { const record = this.approval.get(challenge.id); return !!record && record.status === "approved" && (risk.riskTier !== "destructive" || record.scope === "once") && this.approval.consumeApprovalToken(req.approvalToken!, challenge.digest); });
			if (!approved) { const challengeDigest = crypto.createHash("sha256").update(digest).update(crypto.randomBytes(16)).digest("hex"); const c = this.approval.createApproval({ tool: tool.name, summary: tool.name, digest: challengeDigest, tokenId: input.ownerTokenId, riskTier: risk.riskTier }); challenges.push({ id: c.approvalId, digest: challengeDigest, expires: this.now() + 300_000 }); if (!this.challenges.has(digest) && this.challenges.size >= 1000) this.challenges.delete(this.challenges.keys().next().value!); this.challenges.set(digest, challenges.slice(-20)); return { status: 202, error: { code: "approval_required", message: "Approval required" }, approvalId: c.approvalId, challengeId: c.challengeId, approvalCode: c.approvalCode, tool: c.tool, summary: c.summary, riskTier: c.riskTier, expiresAt: c.expiresAt }; }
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
	private getPending(owner: string, id: string, nonce: unknown): Pending { const p = this.pending.get(id); if (!p) return fail(this.terminal.get(id) === owner ? 409 : 404, this.terminal.get(id) === owner ? "call_already_terminal" : "call_not_found"); if (p.owner !== owner) fail(404, "call_not_found"); const expected = Buffer.from(p.nonce); const actual = typeof nonce === "string" ? Buffer.from(nonce) : Buffer.alloc(0); if (expected.length !== actual.length || !crypto.timingSafeEqual(expected, actual)) fail(401, "unauthorized"); return p; }
	submitChunk(input: { ownerTokenId: string; callId: string; chunk: ShellToolStreamChunk }): { truncated: boolean } { const c = input.chunk; if (!plain(c)) fail(400, "invalid_request"); const p = this.getPending(input.ownerTokenId, input.callId, c.callNonce); if (c.callId !== input.callId || c.protocolVersion !== SHELL_TOOLS_PROTOCOL_VERSION || c.seq !== p.seq || !["progress", "stdout", "partial"].includes(c.kind) || typeof c.data !== "string") fail(400, "invalid_request"); const bytes = Buffer.byteLength(c.data); if (bytes > MAX_SHELL_TOOL_CHUNK_BYTES) fail(413, "payload_too_large"); p.seq++; p.bytes += bytes; if (p.bytes > MAX_SHELL_TOOL_RESULT_BYTES || c.truncated) p.truncated = true; return { truncated: p.truncated }; }
	submitResult(input: { ownerTokenId: string; callId: string; result: ShellToolResultEnvelope }): void {
		const r = input.result; if (!plain(r)) fail(400, "invalid_request"); const p = this.getPending(input.ownerTokenId, input.callId, r.callNonce);
		if (r.protocolVersion !== SHELL_TOOLS_PROTOCOL_VERSION || r.callId !== input.callId || r.tool !== p.tool || typeof r.output !== "string" || typeof r.ok !== "boolean" || typeof r.isError !== "boolean" || (r.untrusted !== undefined && typeof r.untrusted !== "boolean") || !Number.isFinite(r.durationMs) || (r.error !== undefined && (!plain(r.error) || !errorCodes.has(r.error.code as ShellToolErrorCode) || typeof r.error.message !== "string" || typeof r.error.retryable !== "boolean" || (r.error.details !== undefined && !plain(r.error.details))))) fail(400, "invalid_request");
		if (Buffer.byteLength(JSON.stringify(r)) > MAX_SHELL_TOOL_RESULT_BYTES) fail(413, "payload_too_large");
		const result: ShellToolResultEnvelope = { protocolVersion: r.protocolVersion, callId: r.callId, tool: r.tool, ok: r.ok, isError: r.isError, output: redactExtra(redactSecrets(r.output)) as string, durationMs: r.durationMs };
		if (r.data !== undefined) result.data = redactExtra(redactSecrets(r.data));
		if (r.untrusted !== undefined) result.untrusted = r.untrusted;
		if (r.truncated !== undefined || p.truncated) result.truncated = !!r.truncated || p.truncated;
		if (r.error) { result.error = { code: r.error.code, message: redactExtra(redactSecrets(r.error.message)) as string, retryable: r.error.retryable }; if (r.error.details !== undefined) result.error.details = redactExtra(redactSecrets(r.error.details)) as Record<string, unknown>; }
		this.settle(input.callId, result);
	}
	cancelCall(callId: string, reason: "caller_abort" | "turn_canceled" | "approval_canceled" = "caller_abort"): void { this.finishCanceled(callId, reason); }
	private finishCanceled(id: string, reason: "caller_abort" | "turn_canceled" | "approval_canceled" | "timeout" | "shell_disconnected"): void { const p = this.pending.get(id); if (!p) return; if (reason !== "shell_disconnected") try { this.turns.get(p.turnId)?.emitEvent("tool_cancel", { protocolVersion: SHELL_TOOLS_PROTOCOL_VERSION, requestId: p.turnId, callId: id, reason }); } catch {} const code = reason === "timeout" ? "tool_timeout" : reason === "shell_disconnected" ? "shell_disconnected" : "tool_canceled"; this.settle(id, { protocolVersion: SHELL_TOOLS_PROTOCOL_VERSION, callId: id, tool: p.tool, ok: false, isError: true, output: "", durationMs: 0, error: { code, message: code, retryable: false } }); }
	private settle(id: string, result: ShellToolResultEnvelope): void { const p = this.pending.get(id); if (!p) return; clearTimeout(p.timer); p.abortCleanup?.(); this.pending.delete(id); if (this.terminal.size >= 4096) this.terminal.delete(this.terminal.keys().next().value!); this.terminal.set(id, p.owner); p.settle(result); }
}
