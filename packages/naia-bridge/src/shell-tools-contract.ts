export const SHELL_TOOLS_PROTOCOL_VERSION = "shell-tools/v1" as const;
export const MAX_SHELL_TOOL_ARGS_BYTES = 64 * 1024; // aligned with MAX_APP_TOOL_ARGS_BYTES
export const MAX_SHELL_TOOL_RESULT_BYTES = 1024 * 1024; // 1 MiB
export const MAX_SHELL_TOOL_CHUNK_BYTES = 64 * 1024; // aligned with MAX_RPC_CHUNK_BYTES
export const MAX_SHELL_TOOL_CATALOG_SIZE = 128;
export const DEFAULT_SHELL_TOOL_TIMEOUT_MS = 20_000; // aligned with DEFAULT_APP_TOOL_TIMEOUT_MS
export const MAX_SHELL_TOOL_TIMEOUT_MS = 60_000;
export const SHELL_TOOL_NAME_RE = /^[a-z][a-z0-9_]{2,63}$/;
export const RESERVED_BRIDGE_TOOL_NAMES = new Set(["cli_auto_approve", "skill_notify_slack", "skill_config", "skill_device", "skill_environment"]);

export type ShellToolRiskTier = "none" | "standard" | "destructive";
export type ShellToolTier = 0 | 1 | 2; // tier 3 is NEVER advertised or callable
export type ShellToolApprovalScope = "once" | "session_exact";
export type ShellToolSource = "builtin" | "app_registry" | "installed_store";

export type PairingTokenScope =
	| "chat:stream"
	| "approvals:decide"
	| "shell_tools:register"
	| "shell_tools:result"
	| "shell_tools:invoke"
	| "workspace:sync";

export const DEFAULT_LEGACY_PAIRING_SCOPES: readonly PairingTokenScope[] = ["chat:stream", "approvals:decide", "shell_tools:register", "shell_tools:result"];
export const ALL_PAIRING_SCOPES: readonly PairingTokenScope[] = [...DEFAULT_LEGACY_PAIRING_SCOPES, "shell_tools:invoke", "workspace:sync"];

export type TurnTokenCapability =
	| "permission_hook"
	| "shell_tools_read"
	| "shell_tools_invoke";

export type ShellToolErrorCode =
	| "invalid_request"
	| "schema_validation_failed"
	| "unauthorized"
	| "query_token_forbidden"
	| "forbidden_scope"
	| "tool_not_allowed"
	| "workspace_boundary_denied"
	| "approval_required"
	| "approval_denied"
	| "call_not_found"
	| "idempotency_conflict"
	| "replay_detected"
	| "call_already_terminal"
	| "payload_too_large"
	| "rate_limited"
	| "shell_unavailable"
	| "shell_disconnected"
	| "tool_timeout"
	| "tool_canceled"
	| "tool_execution_error";

/** JSON Schema subset aligned with NaiaTool.parameters in packages/shell/src/lib/app-registry.ts. */
export interface ShellToolJsonSchema {
	type: "object";
	properties?: Record<string, unknown>;
	required?: string[];
	additionalProperties?: boolean;
}

/** 1. Tool List Discovery Descriptor (serializable; no handlers or secrets). */
export interface ShellToolDescriptor {
	/** Matches /^[a-z][a-z0-9_]{2,63}$/, e.g. "skill_youtube_bgm", "app_<id>_<action>". */
	name: string;
	description: string;
	parameters: ShellToolJsonSchema;
	/** Owning app id, e.g. "bgm-widget", "avatar", or installed package id. */
	appId: string;
	source: ShellToolSource;
	/** Original Shell tier (0=auto, 1=notify, 2=confirm). Tier 3 must be omitted. */
	tier: ShellToolTier;
	/** Normalized risk tier after server-side policy floor. */
	riskTier: ShellToolRiskTier;
	mutating?: boolean;
	external?: boolean;
	supportsStreaming?: boolean;
	/** Optional semver for installed app / skill cache invalidation. */
	version?: string;
}

export interface ShellToolCatalogSnapshot {
	protocolVersion: typeof SHELL_TOOLS_PROTOCOL_VERSION;
	revision: number;
	clientSessionId: string;
	generatedAt: number;
	tools: ShellToolDescriptor[];
	/** Tools dropped due to MAX_SHELL_TOOL_CATALOG_SIZE cap (names only). */
	truncatedTools?: string[];
}

/** GET /v1/internal/shell-tools response */
export interface ShellToolDiscoveryResponse {
	protocolVersion: typeof SHELL_TOOLS_PROTOCOL_VERSION;
	revision: number;
	turnRequestId: string;
	tools: ShellToolDescriptor[];
}

/** 2. Call Envelope — Loopback / Direct HTTP POST */
export interface ShellToolInvokeRequest {
	protocolVersion: typeof SHELL_TOOLS_PROTOCOL_VERSION;
	tool: string;
	args: Record<string, unknown>;
	/** Required for mutating/external tools; optional for read-only. */
	idempotencyKey?: string;
	/** Optional clamped timeout in ms (1_000..60_000). */
	timeoutMs?: number;
	stream?: boolean;
	/** Required for direct external POST /v1/shell-tools/invoke (replay protection). */
	timestamp?: number;
	nonce?: string;
	/** Target active client session (direct external HTTP callers only). */
	clientSessionId?: string;
	/** Single-use approval token (alternative to X-Naia-Approval-Token header). */
	approvalToken?: string;
}

/** 2b. SSE Relay Event: `event: tool_call` on /v1/chat/stream */
export interface ShellToolCallSseEvent {
	protocolVersion: typeof SHELL_TOOLS_PROTOCOL_VERSION;
	requestId: string; // owning chat turn requestId
	callId: string; // unique "stc_<24 hex>"
	callNonce: string; // echoed back in chunk/result callbacks
	tool: string;
	appId: string;
	args: Record<string, unknown>;
	deadlineMs: number;
	stream: boolean;
	idempotencyKey?: string;
	approval?: {
		approved: boolean;
		approvalId: string;
		riskTier: ShellToolRiskTier;
		scope: ShellToolApprovalScope;
		/** canonical SHA-256 hex digest of { tokenId, turnRequestId, tool, args } */
		digest: string;
	};
}

/** SSE Relay Event: `event: tool_cancel` on /v1/chat/stream */
export interface ShellToolCancelSseEvent {
	protocolVersion: typeof SHELL_TOOLS_PROTOCOL_VERSION;
	requestId: string;
	callId: string;
	reason: "caller_abort" | "turn_canceled" | "timeout" | "approval_canceled";
}

/** 3. Streaming Chunk Envelope (optional) — POST /v1/shell-tools/:callId/chunk */
export interface ShellToolStreamChunk {
	protocolVersion: typeof SHELL_TOOLS_PROTOCOL_VERSION;
	callId: string;
	callNonce: string;
	seq: number; // monotonic starting at 0
	kind: "progress" | "stdout" | "partial";
	data: string;
	truncated?: boolean;
}

/** 3b. Result Envelope — POST /v1/shell-tools/:callId/result AND HTTP invoke response */
export interface ShellToolErrorInfo {
	code: ShellToolErrorCode;
	message: string;
	retryable: boolean;
	details?: Record<string, unknown>;
}

export interface ShellToolResultEnvelope {
	protocolVersion: typeof SHELL_TOOLS_PROTOCOL_VERSION;
	callId: string;
	callNonce?: string; // present on Shell -> Bridge callback; stripped on external response
	tool: string;
	ok: boolean;
	isError: boolean;
	/** Canonical text output (matches existing Shell ToolHandler / vivari-workspace-rpc output). */
	output: string;
	/** Optional structured JSON payload alongside output (mirrors @naia-adk/skill-spec SkillOutput.data). */
	data?: unknown;
	/** True when output originates from untrusted external content. */
	untrusted?: boolean;
	truncated?: boolean;
	replayed?: boolean;
	durationMs: number;
	error?: ShellToolErrorInfo;
}

/** Extended /health capability negotiation */
export interface BridgeHealthCapabilitiesV2 {
	ok: boolean;
	version: string;
	capabilities: string[]; // adds "shell_tools_relay"
	shellToolsProtocol?: typeof SHELL_TOOLS_PROTOCOL_VERSION;
}

const STANDARD_TOOLS = new Set(["skill_ax_page_publish", "skill_ax_doc_write", "skill_ax_doc_delete", "skill_ax_hwpx_fill", "skill_ax_xlsx_write", "skill_ax_pptx_write", "skill_ax_schedule_upsert", "skill_ax_schedule_complete", "skill_ax_schedule_delete", "skill_workspace_edit_open_file", "skill_workspace_terminal_exec"]);

export function computeEffectiveShellToolRisk(tool: ShellToolDescriptor, args: Record<string, unknown>): { riskTier: ShellToolRiskTier; scope: ShellToolApprovalScope } {
	const destructive = tool.name === "skill_appstore_install" || tool.name === "skill_appstore_uninstall" || (tool.name === "skill_ax_page_publish" && args.visibility !== "private");
	const riskTier = destructive || tool.riskTier === "destructive" ? "destructive" : STANDARD_TOOLS.has(tool.name) || tool.riskTier === "standard" || tool.tier === 2 || tool.mutating || tool.external ? "standard" : "none";
	return { riskTier, scope: riskTier === "destructive" ? "once" : "session_exact" };
}

export function validateShellToolCatalogSnapshot(raw: unknown, options: { allowBrowser?: boolean } = {}): ShellToolCatalogSnapshot {
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new Error("invalid_catalog");
	const c = raw as ShellToolCatalogSnapshot;
	if (c.protocolVersion !== SHELL_TOOLS_PROTOCOL_VERSION || !Number.isSafeInteger(c.revision) || c.revision < 0 || typeof c.clientSessionId !== "string" || !c.clientSessionId || !Number.isFinite(c.generatedAt) || !Array.isArray(c.tools)) throw new Error("invalid_catalog");
	const seen = new Set<string>();
	const tools = c.tools.map((tool) => {
		if (!tool || typeof tool !== "object" || typeof tool.name !== "string" || !SHELL_TOOL_NAME_RE.test(tool.name) || tool.name.startsWith("mcp__") || RESERVED_BRIDGE_TOOL_NAMES.has(tool.name) || seen.has(tool.name) || ![0, 1, 2].includes(tool.tier) || !["none", "standard", "destructive"].includes(tool.riskTier) || !["builtin", "app_registry", "installed_store"].includes(tool.source) || typeof tool.description !== "string" || typeof tool.appId !== "string" || !tool.parameters || tool.parameters.type !== "object" || (tool as unknown as { storeSignatureVerified?: boolean }).storeSignatureVerified === false || (!options.allowBrowser && tool.name === "browser_open")) throw new Error("invalid_tool");
		seen.add(tool.name);
		const baselineArgs = tool.name === "skill_ax_page_publish" ? { visibility: "private" } : {};
		const riskTier = computeEffectiveShellToolRisk(tool, baselineArgs).riskTier;
		return { ...structuredClone(tool), riskTier: tool.name === "skill_ax_page_publish" && riskTier === "none" ? "standard" : riskTier };
	});
	return { protocolVersion: SHELL_TOOLS_PROTOCOL_VERSION, revision: c.revision, clientSessionId: c.clientSessionId, generatedAt: c.generatedAt, tools: tools.slice(0, MAX_SHELL_TOOL_CATALOG_SIZE), truncatedTools: tools.slice(MAX_SHELL_TOOL_CATALOG_SIZE).map(t => t.name) };
}
