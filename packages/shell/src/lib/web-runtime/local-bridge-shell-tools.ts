import {
	AX_DASHBOARD_TOOLS,
	AX_TOOL_NAMES,
} from "../../apps/ax-dashboard/ax-tool-specs";
import { appRegistry, getActiveAppBridge } from "../app-registry";
import { registerLocalBridgeShellToolsProvider } from "./local-bridge-client";
import type { WebFs } from "./web-fs";

export const SHELL_TOOLS_PROTOCOL_VERSION = "shell-tools/v1" as const;
export const MAX_SHELL_TOOL_CATALOG_SIZE = 128;
export const SHELL_TOOL_NAME_RE = /^[a-z][a-z0-9_]{2,63}$/;
export const RESERVED_BRIDGE_TOOL_NAMES = new Set([
	"cli_auto_approve",
	"skill_notify_slack",
	"skill_config",
	"skill_device",
	"skill_environment",
]);

export type ShellToolRiskTier = "none" | "standard" | "destructive";
export type ShellToolTier = 0 | 1 | 2;
export type ShellToolSource = "builtin" | "app_registry" | "installed_store";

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

export interface ShellToolJsonSchema {
	type: "object";
	properties?: Record<string, unknown>;
	required?: string[];
	additionalProperties?: boolean;
}

export interface ShellToolDescriptor {
	name: string;
	description: string;
	parameters: ShellToolJsonSchema;
	appId: string;
	source: ShellToolSource;
	tier: ShellToolTier;
	riskTier: ShellToolRiskTier;
	mutating?: boolean;
	external?: boolean;
	supportsStreaming?: boolean;
	version?: string;
}

export interface ShellToolCatalogSnapshot {
	protocolVersion: typeof SHELL_TOOLS_PROTOCOL_VERSION;
	revision: number;
	clientSessionId: string;
	generatedAt: number;
	tools: ShellToolDescriptor[];
	truncatedTools?: string[];
}

export interface ShellToolCallSseEvent {
	protocolVersion: typeof SHELL_TOOLS_PROTOCOL_VERSION;
	requestId: string;
	callId: string;
	callNonce: string;
	tool: string;
	appId: string;
	args: Record<string, unknown>;
	deadlineMs: number;
	stream: boolean;
	idempotencyKey?: string;
}

export interface ShellToolErrorInfo {
	code: ShellToolErrorCode;
	message: string;
	retryable: boolean;
	details?: Record<string, unknown>;
}

export interface ShellToolResultEnvelope {
	protocolVersion: typeof SHELL_TOOLS_PROTOCOL_VERSION;
	callId: string;
	callNonce?: string;
	tool: string;
	ok: boolean;
	isError: boolean;
	output: string;
	data?: unknown;
	untrusted?: boolean;
	truncated?: boolean;
	replayed?: boolean;
	durationMs: number;
	error?: ShellToolErrorInfo;
}

export const APPSTORE_TOOLS: ShellToolDescriptor[] = [
	{
		name: "skill_appstore_list",
		description:
			"List available and installed apps in the Naia App Store. Optional query or installedOnly filter.",
		parameters: {
			type: "object",
			properties: {
				query: {
					type: "string",
					description: "Optional search keyword to filter apps",
				},
				installedOnly: {
					type: "boolean",
					description: "If true, list only installed apps",
				},
			},
			required: [],
		},
		appId: "appstore",
		source: "builtin",
		tier: 0,
		riskTier: "none",
	},
	{
		name: "skill_appstore_open",
		description:
			"Open the Naia App Store or activate an already-installed app by appId.",
		parameters: {
			type: "object",
			properties: {
				appId: {
					type: "string",
					description: "Optional installed app ID to open",
				},
			},
			required: [],
		},
		appId: "appstore",
		source: "builtin",
		tier: 1,
		riskTier: "none",
	},
	{
		name: "skill_appstore_install",
		description: "Install an app from the Naia App Store by appId.",
		parameters: {
			type: "object",
			properties: {
				appId: {
					type: "string",
					description: "Store app ID to install",
				},
			},
			required: ["appId"],
		},
		appId: "appstore",
		source: "builtin",
		tier: 2,
		riskTier: "destructive",
		mutating: true,
		external: true,
	},
	{
		name: "skill_appstore_uninstall",
		description: "Uninstall an installed app by appId.",
		parameters: {
			type: "object",
			properties: {
				appId: {
					type: "string",
					description: "Installed app ID to uninstall",
				},
			},
			required: ["appId"],
		},
		appId: "appstore",
		source: "builtin",
		tier: 2,
		riskTier: "destructive",
		mutating: true,
	},
];

const AX_TOOL_NAME_SET = new Set<string>(AX_TOOL_NAMES);
const APPSTORE_TOOL_NAME_SET = new Set<string>(
	APPSTORE_TOOLS.map((tool) => tool.name),
);

const STANDARD_RISK_TOOLS = new Set<string>([
	"skill_ax_page_publish",
	"skill_ax_doc_write",
	"skill_ax_doc_delete",
	"skill_ax_hwpx_fill",
	"skill_ax_xlsx_write",
	"skill_ax_pptx_write",
	"skill_ax_schedule_upsert",
	"skill_ax_schedule_complete",
	"skill_ax_schedule_delete",
	"skill_workspace_edit_open_file",
	"skill_workspace_terminal_exec",
]);

const DESTRUCTIVE_RISK_TOOLS = new Set<string>([
	"skill_appstore_install",
	"skill_appstore_uninstall",
]);

function normalizeParameters(raw: unknown): ShellToolJsonSchema {
	if (raw && typeof raw === "object" && !Array.isArray(raw)) {
		const obj = raw as Record<string, unknown>;
		const properties =
			obj.properties &&
			typeof obj.properties === "object" &&
			!Array.isArray(obj.properties)
				? (obj.properties as Record<string, unknown>)
				: {};
		const required = Array.isArray(obj.required)
			? obj.required.filter((item): item is string => typeof item === "string")
			: [];
		return {
			type: "object",
			properties,
			required,
		};
	}
	return { type: "object", properties: {}, required: [] };
}

function normalizeRiskTier(
	name: string,
	tier: ShellToolTier,
	hint?: ShellToolRiskTier,
	mutating?: boolean,
	external?: boolean,
): ShellToolRiskTier {
	if (DESTRUCTIVE_RISK_TOOLS.has(name) || hint === "destructive") {
		return "destructive";
	}
	if (
		STANDARD_RISK_TOOLS.has(name) ||
		hint === "standard" ||
		tier === 2 ||
		mutating ||
		external
	) {
		return "standard";
	}
	return "none";
}

export function buildLocalBridgeShellToolsCatalog(options: {
	clientSessionId: string;
	revision?: number;
	allowBrowser?: boolean;
}): ShellToolCatalogSnapshot {
	const clientSessionId = options.clientSessionId.trim() || "default";
	const revision =
		typeof options.revision === "number" &&
		Number.isSafeInteger(options.revision) &&
		options.revision >= 0
			? options.revision
			: 1;
	const allowBrowser = options.allowBrowser === true;

	const rawCandidates: ShellToolDescriptor[] = [];

	// 1. AX Dashboard built-in tools
	for (const tool of AX_DASHBOARD_TOOLS) {
		const tierNum = typeof tool.tier === "number" ? tool.tier : 1;
		if (tierNum !== 0 && tierNum !== 1 && tierNum !== 2) continue;
		const riskTier = normalizeRiskTier(tool.name, tierNum);
		rawCandidates.push({
			name: tool.name,
			description: tool.description,
			parameters: normalizeParameters(tool.parameters),
			appId: "ax-dashboard",
			source: "builtin",
			tier: tierNum,
			riskTier,
			...(riskTier !== "none" ? { mutating: true } : {}),
		});
	}

	// 2. App Store tools
	for (const tool of APPSTORE_TOOLS) {
		rawCandidates.push({
			...tool,
			parameters: normalizeParameters(tool.parameters),
		});
	}

	// 3. Active tools from appRegistry (e.g. skill_youtube_bgm, clock, installed mini-apps)
	const reg = appRegistry as unknown as {
		list?: () => Array<{
			id: string;
			source?: "installed" | "code";
			storeSignatureVerified?: boolean;
			tools?: Array<{
				name: string;
				description: string;
				parameters?: unknown;
				tier?: number;
			}>;
		}>;
		getAllTools?: () => Array<{
			appId?: string;
			name: string;
			description: string;
			parameters?: unknown;
			tier?: number;
		}>;
	};
	if (typeof reg.getAllTools === "function") {
		for (const tool of reg.getAllTools()) {
			const tierNum = typeof tool.tier === "number" ? tool.tier : 1;
			if (tierNum !== 0 && tierNum !== 1 && tierNum !== 2) continue;
			rawCandidates.push({
				name: tool.name,
				description: tool.description || tool.name,
				parameters: normalizeParameters(tool.parameters),
				appId: tool.appId || "app-registry",
				source: "app_registry",
				tier: tierNum,
				riskTier: normalizeRiskTier(tool.name, tierNum),
			});
		}
	}
	if (typeof reg.list === "function") {
		for (const app of reg.list()) {
			if (!app || !Array.isArray(app.tools) || app.tools.length === 0) continue;
			if (app.source === "installed" && app.storeSignatureVerified === false) {
				continue;
			}
			const source: ShellToolSource =
				app.source === "installed" ? "installed_store" : "app_registry";
			for (const tool of app.tools) {
				const tierNum = typeof tool.tier === "number" ? tool.tier : 1;
				if (tierNum !== 0 && tierNum !== 1 && tierNum !== 2) continue;
				rawCandidates.push({
					name: tool.name,
					description: tool.description || tool.name,
					parameters: normalizeParameters(tool.parameters),
					appId: app.id || "app-registry",
					source,
					tier: tierNum,
					riskTier: normalizeRiskTier(tool.name, tierNum),
				});
			}
		}
	}

	const seen = new Set<string>();
	const validated: ShellToolDescriptor[] = [];
	for (const candidate of rawCandidates) {
		if (!candidate || typeof candidate.name !== "string") continue;
		const name = candidate.name.trim();
		if (
			!SHELL_TOOL_NAME_RE.test(name) ||
			name.startsWith("mcp__") ||
			RESERVED_BRIDGE_TOOL_NAMES.has(name) ||
			seen.has(name) ||
			(!allowBrowser && name === "browser_open")
		) {
			continue;
		}
		if (
			candidate.tier !== 0 &&
			candidate.tier !== 1 &&
			candidate.tier !== 2
		) {
			continue;
		}
		seen.add(name);
		validated.push({
			...candidate,
			name,
			description:
				typeof candidate.description === "string"
					? candidate.description
					: name,
			appId:
				typeof candidate.appId === "string" && candidate.appId.trim()
					? candidate.appId.trim()
					: "shell",
			parameters: normalizeParameters(candidate.parameters),
			riskTier: normalizeRiskTier(
				name,
				candidate.tier,
				candidate.riskTier,
				candidate.mutating,
				candidate.external,
			),
		});
	}

	const tools = validated.slice(0, MAX_SHELL_TOOL_CATALOG_SIZE);
	const truncatedTools = validated
		.slice(MAX_SHELL_TOOL_CATALOG_SIZE)
		.map((t) => t.name);

	return {
		protocolVersion: SHELL_TOOLS_PROTOCOL_VERSION,
		revision,
		clientSessionId,
		generatedAt: Date.now(),
		tools,
		...(truncatedTools.length > 0 ? { truncatedTools } : {}),
	};
}

export async function executeLocalBridgeShellToolCall(
	call: ShellToolCallSseEvent,
	deps?: { fs?: WebFs; signal?: AbortSignal },
): Promise<ShellToolResultEnvelope> {
	const startedAt = Date.now();
	const elapsed = () => Math.max(0, Date.now() - startedAt);
	const makeErrorEnvelope = (
		code: ShellToolErrorCode,
		message: string,
	): ShellToolResultEnvelope => ({
		protocolVersion: SHELL_TOOLS_PROTOCOL_VERSION,
		callId: call.callId,
		callNonce: call.callNonce,
		tool: call.tool,
		ok: false,
		isError: true,
		output: message,
		durationMs: elapsed(),
		error: {
			code,
			message,
			retryable: false,
		},
	});

	if (deps?.signal?.aborted) {
		return makeErrorEnvelope("tool_canceled", "Tool call canceled");
	}

	const args =
		call.args && typeof call.args === "object" && !Array.isArray(call.args)
			? call.args
			: {};

	try {
		if (AX_TOOL_NAME_SET.has(call.tool)) {
			const [{ executeAxTool }, { getWebFs }] = await Promise.all([
				import("../../apps/ax-dashboard/ax-tools"),
				import("./web-fs"),
			]);
			const res = await executeAxTool(call.tool, args, {
				fs: deps?.fs ?? getWebFs(),
			});
			const isError = Boolean(res.isError);
			const output = typeof res.output === "string" ? res.output : "";
			return {
				protocolVersion: SHELL_TOOLS_PROTOCOL_VERSION,
				callId: call.callId,
				callNonce: call.callNonce,
				tool: call.tool,
				ok: !isError,
				isError,
				output,
				durationMs: elapsed(),
				...(isError
					? {
							error: {
								code: "tool_execution_error" as const,
								message: output || `AX tool ${call.tool} failed`,
								retryable: false,
							},
						}
					: {}),
			};
		}

		if (APPSTORE_TOOL_NAME_SET.has(call.tool)) {
			const { executeAppStoreTool } = await import("./web-appstore-tools");
			const res = await executeAppStoreTool(call.tool, args);
			const isError = Boolean(res.isError);
			const output = typeof res.output === "string" ? res.output : "";
			return {
				protocolVersion: SHELL_TOOLS_PROTOCOL_VERSION,
				callId: call.callId,
				callNonce: call.callNonce,
				tool: call.tool,
				ok: !isError,
				isError,
				output,
				durationMs: elapsed(),
				...(isError
					? {
							error: {
								code: "tool_execution_error" as const,
								message: output || `App Store tool ${call.tool} failed`,
								retryable: false,
							},
						}
					: {}),
			};
		}

		// App Registry dispatch
		const regWithExec = appRegistry as unknown as {
			executeTool?: (
				tool: string,
				toolArgs: Record<string, unknown>,
			) => Promise<string | { output?: string; isError?: boolean }>;
		};
		if (typeof regWithExec.executeTool === "function") {
			const raw = await regWithExec.executeTool(call.tool, args);
			if (typeof raw === "string") {
				return {
					protocolVersion: SHELL_TOOLS_PROTOCOL_VERSION,
					callId: call.callId,
					callNonce: call.callNonce,
					tool: call.tool,
					ok: true,
					isError: false,
					output: raw,
					durationMs: elapsed(),
				};
			}
			const isError = Boolean(raw?.isError);
			const output = typeof raw?.output === "string" ? raw.output : "ok";
			return {
				protocolVersion: SHELL_TOOLS_PROTOCOL_VERSION,
				callId: call.callId,
				callNonce: call.callNonce,
				tool: call.tool,
				ok: !isError,
				isError,
				output,
				durationMs: elapsed(),
				...(isError
					? {
							error: {
								code: "tool_execution_error" as const,
								message: output || `App tool ${call.tool} failed`,
								retryable: false,
							},
						}
					: {}),
			};
		}

		let targetAppId = call.appId;
		if (!targetAppId) {
			const owner = appRegistry
				.list()
				.find((app) => app.tools?.some((t) => t.name === call.tool));
			if (owner) targetAppId = owner.id;
		}
		if (targetAppId) {
			const activeBridge = getActiveAppBridge(targetAppId, call.tool);
			if (activeBridge) {
				const output = await activeBridge.callTool(call.tool, args);
				return {
					protocolVersion: SHELL_TOOLS_PROTOCOL_VERSION,
					callId: call.callId,
					callNonce: call.callNonce,
					tool: call.tool,
					ok: true,
					isError: false,
					output: typeof output === "string" ? output : "ok",
					durationMs: elapsed(),
				};
			}
		}

		return makeErrorEnvelope(
			"shell_unavailable",
			`Tool handler not available for ${call.tool}`,
		);
	} catch (err) {
		const message = err instanceof Error ? err.message : String(err);
		return makeErrorEnvelope("tool_execution_error", message);
	}
}

registerLocalBridgeShellToolsProvider({
	buildCatalog: buildLocalBridgeShellToolsCatalog,
	executeCall: executeLocalBridgeShellToolCall,
});
