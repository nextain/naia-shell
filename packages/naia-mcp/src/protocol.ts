import type { AxStore } from "./ax-store.js";
import type { KbStore } from "./kb-store.js";
import type { MemoryStore } from "./memory-store.js";

export const MCP_SERVER_NAME = "naia-mcp";
export const MCP_SERVER_VERSION = "0.1.0";
const SUPPORTED_PROTOCOL_VERSIONS = new Set(["2024-11-05", "2025-03-26"]);

export interface JsonRpcRequest {
	jsonrpc: "2.0";
	id?: number | string | null;
	method: string;
	params?: Record<string, unknown>;
}

export interface JsonRpcResponse {
	jsonrpc: "2.0";
	id: number | string | null;
	result?: unknown;
	error?: {
		code: number;
		message: string;
	};
}

export interface McpServerDeps {
	memoryStore: MemoryStore;
	kbStore: KbStore;
	axStore: AxStore;
	defaultNamespace?: string;
}

const TOOL_DEFINITIONS = [
	{
		name: "memory_search",
		description: "Search persisted memories in a namespace (personal or org:<id>)",
		inputSchema: {
			type: "object",
			properties: {
				query: { type: "string" },
				namespace: { type: "string" },
				limit: { type: "number" },
			},
			required: ["query"],
		},
	},
	{
		name: "memory_save",
		description: "Save a memory entry into a namespace with automatic secret redaction",
		inputSchema: {
			type: "object",
			properties: {
				id: { type: "string" },
				content: { type: "string" },
				namespace: { type: "string" },
				tags: { type: "array", items: { type: "string" } },
				sourcePath: { type: "string" },
			},
			required: ["content"],
		},
	},
	{
		name: "kb_search",
		description: "Search allowed workspace markdown (.md) documents",
		inputSchema: {
			type: "object",
			properties: {
				query: { type: "string" },
				limit: { type: "number" },
			},
			required: ["query"],
		},
	},
	{
		name: "kb_compile",
		description: "Compile summary digest from allowed workspace markdown (.md) documents",
		inputSchema: {
			type: "object",
			properties: {
				query: { type: "string" },
				paths: { type: "array", items: { type: "string" } },
				limit: { type: "number" },
			},
		},
	},
	{
		name: "skill_ax_work_list",
		description: "List AX work items from state-dir",
		inputSchema: {
			type: "object",
			properties: {
				status: { type: "string" },
			},
		},
	},
	{
		name: "skill_ax_work_upsert",
		description: "Create or update an AX work item",
		inputSchema: {
			type: "object",
			properties: {
				id: { type: "string" },
				title: { type: "string" },
				status: { type: "string" },
				owner: { type: "string" },
				notes: { type: "string" },
			},
			required: ["title"],
		},
	},
	{
		name: "skill_ax_schedule_list",
		description: "List AX schedule items from state-dir",
		inputSchema: {
			type: "object",
			properties: {
				status: { type: "string" },
			},
		},
	},
	{
		name: "skill_ax_schedule_upsert",
		description: "Create or update an AX schedule item",
		inputSchema: {
			type: "object",
			properties: {
				id: { type: "string" },
				title: { type: "string" },
				startAt: { type: "string" },
				endAt: { type: "string" },
				status: { type: "string" },
				notes: { type: "string" },
			},
			required: ["title", "startAt"],
		},
	},
];

function toolSuccess(payload: unknown): { content: Array<{ type: "text"; text: string }>; isError: false } {
	return {
		content: [{ type: "text", text: JSON.stringify(payload) }],
		isError: false,
	};
}

function toolFailure(message: string): { content: Array<{ type: "text"; text: string }>; isError: true } {
	return {
		content: [{ type: "text", text: message }],
		isError: true,
	};
}

export class McpProtocolServer {
	private readonly deps: McpServerDeps;

	constructor(deps: McpServerDeps) {
		this.deps = deps;
	}

	async handleLine(line: string): Promise<string | null> {
		const trimmed = line.trim();
		if (!trimmed) return null;

		let parsed: unknown;
		try {
			parsed = JSON.parse(trimmed);
		} catch {
			return JSON.stringify({
				jsonrpc: "2.0",
				id: null,
				error: { code: -32700, message: "Parse error" },
			});
		}

		const response = await this.handleMessage(parsed);
		return response ? JSON.stringify(response) : null;
	}

	async handleMessage(raw: unknown): Promise<JsonRpcResponse | null> {
		if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
			return {
				jsonrpc: "2.0",
				id: null,
				error: { code: -32600, message: "Invalid Request" },
			};
		}

		const msg = raw as Partial<JsonRpcRequest>;
		const hasId = msg.id !== undefined;
		const id = hasId ? (msg.id ?? null) : null;

		if (msg.jsonrpc !== "2.0" || typeof msg.method !== "string") {
			return {
				jsonrpc: "2.0",
				id,
				error: { code: -32600, message: "Invalid Request" },
			};
		}

		// Notification: no response
		if (msg.method === "notifications/initialized" || !hasId) {
			return null;
		}

		const params =
			msg.params && typeof msg.params === "object" && !Array.isArray(msg.params)
				? (msg.params as Record<string, unknown>)
				: {};

		switch (msg.method) {
			case "initialize": {
				const requestedVersion =
					typeof params.protocolVersion === "string" ? params.protocolVersion : "2024-11-05";
				const protocolVersion = SUPPORTED_PROTOCOL_VERSIONS.has(requestedVersion)
					? requestedVersion
					: "2024-11-05";
				return {
					jsonrpc: "2.0",
					id,
					result: {
						protocolVersion,
						capabilities: { tools: {} },
						serverInfo: {
							name: MCP_SERVER_NAME,
							version: MCP_SERVER_VERSION,
						},
					},
				};
			}
			case "ping": {
				return {
					jsonrpc: "2.0",
					id,
					result: {},
				};
			}
			case "tools/list": {
				return {
					jsonrpc: "2.0",
					id,
					result: { tools: TOOL_DEFINITIONS },
				};
			}
			case "tools/call": {
				const toolName = typeof params.name === "string" ? params.name : "";
				if (!toolName) {
					return {
						jsonrpc: "2.0",
						id,
						error: { code: -32602, message: "Invalid params: tool name is required" },
					};
				}
				const toolArgs =
					params.arguments && typeof params.arguments === "object" && !Array.isArray(params.arguments)
						? (params.arguments as Record<string, unknown>)
						: {};
				const result = await this.executeTool(toolName, toolArgs);
				return {
					jsonrpc: "2.0",
					id,
					result,
				};
			}
			default: {
				return {
					jsonrpc: "2.0",
					id,
					error: { code: -32601, message: `Method not found: ${msg.method}` },
				};
			}
		}
	}

	private async executeTool(
		name: string,
		args: Record<string, unknown>,
	): Promise<{ content: Array<{ type: "text"; text: string }>; isError: boolean }> {
		try {
			switch (name) {
				case "memory_search": {
					const query = typeof args.query === "string" ? args.query : "";
					const namespace =
						typeof args.namespace === "string" ? args.namespace : this.deps.defaultNamespace;
					const limit = typeof args.limit === "number" ? args.limit : undefined;
					const results = await this.deps.memoryStore.searchMemory({ query, namespace, limit });
					return toolSuccess({ results });
				}
				case "memory_save": {
					const content = typeof args.content === "string" ? args.content : "";
					const namespace =
						typeof args.namespace === "string" ? args.namespace : this.deps.defaultNamespace;
					const id = typeof args.id === "string" ? args.id : undefined;
					const tags = Array.isArray(args.tags) ? (args.tags as string[]) : undefined;
					const sourcePath = typeof args.sourcePath === "string" ? args.sourcePath : undefined;
					const entry = await this.deps.memoryStore.saveMemory({
						id,
						content,
						namespace,
						tags,
						sourcePath,
					});
					return toolSuccess({ entry });
				}
				case "kb_search": {
					const query = typeof args.query === "string" ? args.query : "";
					const limit = typeof args.limit === "number" ? args.limit : undefined;
					const results = await this.deps.kbStore.search({ query, limit });
					return toolSuccess({ results });
				}
				case "kb_compile": {
					const query = typeof args.query === "string" ? args.query : undefined;
					const paths = Array.isArray(args.paths)
						? args.paths.filter((p): p is string => typeof p === "string")
						: undefined;
					const limit = typeof args.limit === "number" ? args.limit : undefined;
					const compiled = await this.deps.kbStore.compile({ query, paths, limit });
					return toolSuccess(compiled);
				}
				case "skill_ax_work_list": {
					const status = typeof args.status === "string" ? args.status : undefined;
					const items = await this.deps.axStore.listWork({ status });
					return toolSuccess({ items });
				}
				case "skill_ax_work_upsert": {
					const item = await this.deps.axStore.upsertWork({
						id: typeof args.id === "string" ? args.id : undefined,
						title: typeof args.title === "string" ? args.title : "",
						status: typeof args.status === "string" ? args.status : undefined,
						owner: typeof args.owner === "string" ? args.owner : undefined,
						notes: typeof args.notes === "string" ? args.notes : undefined,
					});
					return toolSuccess({ item });
				}
				case "skill_ax_schedule_list": {
					const status = typeof args.status === "string" ? args.status : undefined;
					const items = await this.deps.axStore.listSchedule({ status });
					return toolSuccess({ items });
				}
				case "skill_ax_schedule_upsert": {
					const item = await this.deps.axStore.upsertSchedule({
						id: typeof args.id === "string" ? args.id : undefined,
						title: typeof args.title === "string" ? args.title : "",
						startAt: typeof args.startAt === "string" ? args.startAt : "",
						endAt: typeof args.endAt === "string" ? args.endAt : undefined,
						status: typeof args.status === "string" ? args.status : undefined,
						notes: typeof args.notes === "string" ? args.notes : undefined,
					});
					return toolSuccess({ item });
				}
				default:
					return toolFailure(`Unknown tool: ${name}`);
			}
		} catch (err) {
			return toolFailure(err instanceof Error ? err.message : String(err));
		}
	}
}
