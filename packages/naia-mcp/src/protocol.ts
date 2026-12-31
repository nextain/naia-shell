import dns from "node:dns/promises";
import net from "node:net";
import type { AxStore } from "./ax-store.js";
import type { KbStore } from "./kb-store.js";
import type { MemoryStore } from "./memory-store.js";
import { SkillRouter, type SkillTrustLevel } from "./skill-router.js";

export const MCP_SERVER_NAME = "naia-mcp";
export const MCP_SERVER_VERSION = "0.3.0";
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
	skillRouter?: SkillRouter;
	defaultNamespace?: string;
	/**
	 * Visible-browser control (item 3). The `browser_open` tool is registered
	 * only when `allowBrowser` is true (bridge --allow-browser). Every call
	 * goes through the bridge approval card; without a granted approval, or
	 * without a reachable visible browser, the tool fails closed with an
	 * honest Korean error instead of driving anything silently.
	 */
	browser?: BrowserControlOptions;
}

export interface BrowserControlOptions {
	allowBrowser: boolean;
	cdpUrl?: string;
	fetchImpl?: typeof fetch;
	env?: NodeJS.ProcessEnv;
	now?: () => number;
	sleepMs?: (ms: number) => Promise<void>;
	pollIntervalMs?: number;
	waitTimeoutMs?: number;
	/**
	 * DNS lookup for navigation-URL SSRF checks (injectable for tests).
	 * Defaults to the system resolver; every resolved address is screened.
	 */
	lookupImpl?: (hostname: string) => Promise<Array<{ address: string }>>;
	/** Loopback / LAN navigation targets (default deny, mirrors bridge browser-cdp). */
	allowLoopback?: boolean;
	allowLan?: boolean;
}

export const DEFAULT_BROWSER_CDP_URL = "http://127.0.0.1:9222";
const DEFAULT_BROWSER_WAIT_TIMEOUT_MS = 120_000;
const DEFAULT_BROWSER_POLL_INTERVAL_MS = 1_000;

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
		name: "memory_delete",
		description: "Delete a persisted memory entry by id from a namespace (personal or org:<id>)",
		inputSchema: {
			type: "object",
			properties: {
				id: { type: "string" },
				namespace: { type: "string" },
			},
			required: ["id"],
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
		name: "kb_read_doc",
		description:
			"Safely read an allowed workspace document (.md, .txt, .json, .csv, .yaml, .yml, .docx, .hwpx) with secret redaction and bounded output",
		inputSchema: {
			type: "object",
			properties: {
				path: { type: "string" },
				maxChars: { type: "number" },
			},
			required: ["path"],
		},
	},
	{
		name: "skill_search",
		description: "Search discovered skills by metadata only without loading full SKILL.md bodies",
		inputSchema: {
			type: "object",
			properties: {
				query: { type: "string" },
				topK: { type: "number" },
				top_k: { type: "number" },
				trustLevels: {
					type: "array",
					items: {
						type: "string",
						enum: ["official", "workspace", "external", "internal-signed", "external-untrusted"],
					},
				},
				trust_levels: {
					type: "array",
					items: {
						type: "string",
						enum: ["official", "workspace", "external", "internal-signed", "external-untrusted"],
					},
				},
			},
			required: ["query"],
		},
	},
	{
		name: "skill_load",
		description:
			"Load a discovered skill body by id (external and manual-only skills are blocked fail-closed unless explicitly approved)",
		inputSchema: {
			type: "object",
			properties: {
				id: { type: "string" },
				skill_id: { type: "string" },
				allowExternal: { type: "boolean" },
				allow_external: { type: "boolean" },
				allowManualOnly: { type: "boolean" },
				allow_manual_only: { type: "boolean" },
				expectedSha256: { type: "string" },
				expected_sha256: { type: "string" },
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

const BROWSER_OPEN_TOOL = {
	name: "browser_open",
	description:
		"Open a URL in the user's visible local browser through the local bridge. " +
		"Every call requires an explicit user approval on the bridge approval card first; " +
		"without approval nothing is driven. " +
		"On headless servers with no visible browser this returns an honest error.",
	inputSchema: {
		type: "object",
		properties: {
			url: { type: "string" },
		},
		required: ["url"],
	},
};

function isBrowserToolEnabled(deps: McpServerDeps): boolean {
	return deps.browser?.allowBrowser === true;
}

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

type NavIpKind = "public" | "loopback" | "lan" | "blocked";

function classifyNavIpv4(ip: string): NavIpKind {
	const parts = ip.split(".").map((n) => Number(n));
	if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
		return "blocked";
	}
	const [a, b] = parts;
	if (a === 0) return "blocked"; // 0.0.0.0/8
	if (a === 169 && b === 254) return "blocked"; // 169.254.0.0/16 link-local / metadata
	if (a >= 224) return "blocked"; // multicast & reserved
	if (a === 127) return "loopback"; // 127.0.0.0/8
	if (a === 10) return "lan"; // 10.0.0.0/8
	if (a === 172 && b >= 16 && b <= 31) return "lan"; // 172.16.0.0/12
	if (a === 192 && b === 168) return "lan"; // 192.168.0.0/16
	if (a === 100 && b >= 64 && b <= 127) return "lan"; // 100.64.0.0/10
	return "public";
}

function classifyNavIp(addr: string): NavIpKind {
	const clean = addr.trim().replace(/^\[|\]$/g, "");
	if (net.isIP(clean) === 0) return "blocked";
	if (net.isIP(clean) === 4) return classifyNavIpv4(clean);
	const lower = clean.toLowerCase();
	const v4mapped = lower.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
	if (v4mapped) return classifyNavIpv4(v4mapped[1]);
	const v4mappedHex = lower.match(/^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/);
	if (v4mappedHex) {
		const hi = Number.parseInt(v4mappedHex[1], 16);
		const lo = Number.parseInt(v4mappedHex[2], 16);
		return classifyNavIpv4(`${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`);
	}
	if (lower === "::1" || lower === "0:0:0:0:0:0:0:1") return "loopback";
	if (lower === "::" || lower === "0:0:0:0:0:0:0:0" || /^fe[89ab][0-9a-f]:/.test(lower)) return "blocked"; // unspecified / link-local
	if (/^f[cd][0-9a-f]{2}:/.test(lower)) return "lan"; // fc00::/7 ULA
	if (lower.startsWith("ff")) return "blocked"; // ff00::/8 multicast
	return "public";
}

/**
 * SSRF screen for `browser_open` navigation targets. Mirrors the bridge
 * `browser-cdp.ts` `validateNavigationUrl` policy (link-local / metadata /
 * loopback / LAN denied by default; DNS-rebinding resistant: every resolved
 * address is screened). Runs before the approval request so blocked targets
 * never reach the approval card, the network, or CDP.
 */
async function validateBrowserNavigationUrl(
	rawUrl: string,
	browser?: BrowserControlOptions,
): Promise<string> {
	const invalid = `열 수 없는 주소입니다: ${rawUrl.slice(0, 120)}`;
	let parsed: URL;
	try {
		parsed = new URL(rawUrl.trim());
	} catch {
		throw new Error(invalid);
	}
	if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
		throw new Error(invalid);
	}
	if (parsed.username || parsed.password) {
		throw new Error("차단된 주소라 열 수 없습니다.");
	}
	const hostname = parsed.hostname.trim().toLowerCase().replace(/^\[|\]$/g, "").replace(/\.$/, "");
	if (!hostname) {
		throw new Error(invalid);
	}
	const blocked = (detail: string): Error =>
		new Error(`차단된 주소라 열 수 없습니다: ${detail.slice(0, 120)}`);
	if (hostname === "metadata.google.internal" || hostname === "metadata.goog") {
		throw blocked(hostname);
	}
	const isLocalhostName =
		hostname === "localhost" ||
		hostname.endsWith(".localhost") ||
		hostname === "localhost.localdomain" ||
		hostname === "ip6-localhost" ||
		hostname === "ip6-loopback";
	const enforce = (kind: NavIpKind, label: string): void => {
		if (kind === "blocked") throw blocked(label);
		if (kind === "loopback" && browser?.allowLoopback !== true) throw blocked(label);
		if (kind === "lan" && browser?.allowLan !== true) throw blocked(label);
	};
	if (isLocalhostName) {
		enforce("loopback", hostname);
		return parsed.toString();
	}
	if (hostname.endsWith(".local")) {
		enforce("lan", hostname);
		return parsed.toString();
	}
	if (net.isIP(hostname) !== 0) {
		enforce(classifyNavIp(hostname), hostname);
		return parsed.toString();
	}
	const lookup = browser?.lookupImpl ?? ((host: string) => dns.lookup(host, { all: true }));
	let resolved: Array<{ address: string }>;
	try {
		resolved = await lookup(hostname);
	} catch {
		throw blocked(hostname);
	}
	if (!Array.isArray(resolved) || resolved.length === 0) {
		throw blocked(hostname);
	}
	for (const entry of resolved) {
		const address = typeof entry?.address === "string" ? entry.address : "";
		enforce(classifyNavIp(address), address || hostname);
	}
	return parsed.toString();
}

export class McpProtocolServer {
	private readonly deps: McpServerDeps;
	private readonly skillRouter: SkillRouter;

	constructor(deps: McpServerDeps) {
		this.deps = deps;
		this.skillRouter = deps.skillRouter ?? new SkillRouter({ skillRoots: [] });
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
						capabilities: { tools: {}, resources: {} },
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
			case "resources/list": {
				const resources = await this.listResources();
				return {
					jsonrpc: "2.0",
					id,
					result: { resources },
				};
			}
			case "resources/read": {
				const uri = typeof params.uri === "string" ? params.uri.trim() : "";
				if (!uri) {
					return {
						jsonrpc: "2.0",
						id,
						error: { code: -32602, message: "Invalid params: uri is required" },
					};
				}
				try {
					const contents = await this.readResource(uri);
					return {
						jsonrpc: "2.0",
						id,
						result: { contents },
					};
				} catch (err) {
					return {
						jsonrpc: "2.0",
						id,
						error: {
							code: -32602,
							message: `Invalid params: ${err instanceof Error ? err.message : String(err)}`,
						},
					};
				}
			}
			case "tools/list": {
				return {
					jsonrpc: "2.0",
					id,
					result: {
						tools: isBrowserToolEnabled(this.deps)
							? [...TOOL_DEFINITIONS, BROWSER_OPEN_TOOL]
							: TOOL_DEFINITIONS,
					},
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
				case "memory_delete": {
					const id = typeof args.id === "string" ? args.id : "";
					const namespace =
						typeof args.namespace === "string" ? args.namespace : this.deps.defaultNamespace;
					const deleted = await this.deps.memoryStore.deleteMemory({ id, namespace });
					return toolSuccess(deleted);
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
				case "kb_read_doc": {
					const targetPath = typeof args.path === "string" ? args.path : "";
					const maxChars = typeof args.maxChars === "number" ? args.maxChars : undefined;
					const doc = await this.deps.kbStore.readDocument(targetPath, { maxChars });
					return toolSuccess(doc);
				}
				case "skill_search": {
					const query = typeof args.query === "string" ? args.query : "";
					const topK =
						typeof args.topK === "number"
							? args.topK
							: typeof args.top_k === "number"
								? args.top_k
								: undefined;
					const rawTrustLevels = Array.isArray(args.trustLevels)
						? args.trustLevels
						: Array.isArray(args.trust_levels)
							? args.trust_levels
							: undefined;
					const trustLevels = rawTrustLevels
						? rawTrustLevels
								.map((t): SkillTrustLevel | null => {
									if (t === "official") return "official";
									if (t === "workspace" || t === "internal-signed") return "workspace";
									if (t === "external" || t === "external-untrusted") return "external";
									return null;
								})
								.filter((t): t is SkillTrustLevel => t !== null)
						: undefined;
					const res = await this.skillRouter.search({ query, topK, trustLevels });
					return toolSuccess(res);
				}
				case "skill_load": {
					const id =
						typeof args.id === "string" && args.id.trim().length > 0
							? args.id
							: typeof args.skill_id === "string"
								? args.skill_id
								: "";
					const allowExternal = args.allowExternal === true || args.allow_external === true;
					const allowManualOnly = args.allowManualOnly === true || args.allow_manual_only === true;
					const expectedSha256 =
						typeof args.expectedSha256 === "string"
							? args.expectedSha256
							: typeof args.expected_sha256 === "string"
								? args.expected_sha256
								: undefined;
					const res = await this.skillRouter.load({
						id,
						allowExternal,
						allowManualOnly,
						expectedSha256,
					});
					return toolSuccess(res);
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
				case "browser_open": {
					return this.executeBrowserOpen(args);
				}
				default:
					return toolFailure(`Unknown tool: ${name}`);
			}
		} catch (err) {
			return toolFailure(err instanceof Error ? err.message : String(err));
		}
	}

	private async listResources(): Promise<
		Array<{ uri: string; name: string; description: string; mimeType: string }>
	> {
		const resources: Array<{ uri: string; name: string; description: string; mimeType: string }> = [];

		const namespaces = await this.deps.memoryStore.listNamespaces();
		for (const ns of namespaces) {
			resources.push({
				uri: `naia://memory/${ns}`,
				name: `Memory (${ns})`,
				description: `Persisted memory entries in namespace ${ns}`,
				mimeType: "application/json",
			});
		}

		resources.push({
			uri: "naia://skills/index",
			name: "Skill Index",
			description: "Metadata index of discovered skills (bodies excluded)",
			mimeType: "application/json",
		});

		const skills = await this.skillRouter.listIndex();
		for (const skill of skills.slice(0, 50)) {
			resources.push({
				uri: `naia://skills/${encodeURIComponent(skill.id)}`,
				name: skill.name,
				description: skill.description || `Skill (${skill.trustLevel}, ${skill.executionPolicy})`,
				mimeType: skill.executionPolicy === "auto_allowed" ? "text/markdown" : "application/json",
			});
		}

		const docs = await this.deps.kbStore.listAllowedDocuments(50);
		for (const doc of docs) {
			const encodedRelPath = doc.relPath
				.split("/")
				.map((seg) => encodeURIComponent(seg))
				.join("/");
			resources.push({
				uri: `naia://kb/${doc.rootIndex}/${encodedRelPath}`,
				name: doc.relPath,
				description: `Allowed workspace document (${doc.ext})`,
				mimeType: doc.ext === ".md" ? "text/markdown" : "text/plain",
			});
		}

		return resources;
	}

	private async readResource(
		uri: string,
	): Promise<Array<{ uri: string; mimeType: string; text: string }>> {
		if (uri.startsWith("naia://memory/")) {
			const namespace = uri.slice("naia://memory/".length);
			const exists = await this.deps.memoryStore.hasNamespace(namespace);
			if (!exists) {
				throw new Error(`Memory namespace not found: ${namespace}`);
			}
			const entries = await this.deps.memoryStore.listEntries(namespace);
			return [
				{
					uri,
					mimeType: "application/json",
					text: JSON.stringify({ namespace, entries }),
				},
			];
		}

		if (uri === "naia://skills/index") {
			const entries = await this.skillRouter.listIndex();
			return [
				{
					uri,
					mimeType: "application/json",
					text: JSON.stringify({ version: 1, entries }),
				},
			];
		}

		if (uri.startsWith("naia://skills/")) {
			const rawId = uri.slice("naia://skills/".length);
			let decodedId: string;
			try {
				decodedId = decodeURIComponent(rawId);
			} catch {
				throw new Error(`Malformed percent-encoding in skill URI: ${uri}`);
			}
			const id = decodedId.trim();
			if (!id || id.includes("/")) {
				throw new Error(`Invalid skill resource URI: ${uri}`);
			}
			const res = await this.skillRouter.load({
				id,
				allowExternal: false,
				allowManualOnly: false,
			});
			if (res.blocked || !res.ok) {
				return [
					{
						uri,
						mimeType: "application/json",
						text: JSON.stringify({
							blocked: true,
							reason: res.reason,
							entry: res.entry,
						}),
					},
				];
			}
			return [
				{
					uri,
					mimeType: "text/markdown",
					text: res.content ?? "",
				},
			];
		}

		if (uri.startsWith("naia://kb/")) {
			const rest = uri.slice("naia://kb/".length);
			const slashIdx = rest.indexOf("/");
			if (slashIdx <= 0) {
				throw new Error(`Invalid KB resource URI: ${uri}`);
			}
			const rootIndexStr = rest.slice(0, slashIdx);
			if (!/^\d+$/.test(rootIndexStr)) {
				throw new Error(`Invalid KB root index in URI: ${uri}`);
			}
			const rootIndex = Number.parseInt(rootIndexStr, 10);
			const encodedRel = rest.slice(slashIdx + 1);
			if (!encodedRel) {
				throw new Error(`Missing KB relative path in URI: ${uri}`);
			}
			let decodedRel: string;
			try {
				decodedRel = encodedRel
					.split("/")
					.map((seg) => decodeURIComponent(seg))
					.join("/");
			} catch {
				throw new Error(`Malformed percent-encoding in KB URI: ${uri}`);
			}
			const safePath = await this.deps.kbStore.resolveAllowedDocByRelative(rootIndex, decodedRel);
			const doc = await this.deps.kbStore.readDocument(safePath);
			return [
				{
					uri,
					mimeType: doc.format === "md" ? "text/markdown" : "text/plain",
					text: doc.content,
				},
			];
		}

		throw new Error(`Unsupported resource URI: ${uri}`);
	}

	private browserEnv(): NodeJS.ProcessEnv {
		return this.deps.browser?.env ?? process.env;
	}

	private async executeBrowserOpen(
		args: Record<string, unknown>,
	): Promise<{ content: Array<{ type: "text"; text: string }>; isError: boolean }> {
		const browser = this.deps.browser;
		if (!isBrowserToolEnabled(this.deps)) {
			return toolFailure(
				"가시 브라우저 조종이 꺼져 있습니다. --allow-browser 로 브리지를 다시 실행하세요.",
			);
		}
		const rawUrl = typeof args.url === "string" ? args.url.trim() : "";
		let targetUrl: string;
		try {
			// SSRF screen first: blocked targets never reach the approval card.
			targetUrl = await validateBrowserNavigationUrl(rawUrl, browser);
		} catch (err) {
			return toolFailure(err instanceof Error ? err.message : `열 수 없는 주소입니다: ${rawUrl.slice(0, 120)}`);
		}
		const parsed = new URL(targetUrl);
		const env = this.browserEnv();
		const bridgeUrl = (env.NAIA_BRIDGE_URL ?? "").trim().replace(/\/+$/, "");
		const permissionToken = (env.NAIA_PERMISSION_TOKEN ?? "").trim();
		if (!bridgeUrl || !permissionToken) {
			// Fail closed: without the bridge approval channel the tool must not
			// drive any browser.
			return toolFailure(
				"브리지 승인 경로에 연결할 수 없어 가시 브라우저를 열지 않았습니다.",
			);
		}
		const fetchImpl = browser?.fetchImpl ?? fetch;
		const now = browser?.now ?? (() => Date.now());
		const sleepMs =
			browser?.sleepMs ?? ((ms: number) => new Promise((r) => setTimeout(r, ms)));
		const pollIntervalMs = browser?.pollIntervalMs ?? DEFAULT_BROWSER_POLL_INTERVAL_MS;
		const waitTimeoutMs = browser?.waitTimeoutMs ?? DEFAULT_BROWSER_WAIT_TIMEOUT_MS;

		let approvalId = "";
		try {
			const res = await fetchImpl(`${bridgeUrl}/v1/internal/claude-permission/request`, {
				method: "POST",
				headers: {
					"Content-Type": "application/json",
					"X-Naia-Permission-Token": permissionToken,
				},
				body: JSON.stringify({
					toolName: "browser_open",
					toolClass: "browser",
					summary: `browser_open ${parsed.toString().slice(0, 200)}`,
				}),
			});
			if (res.status !== 200) {
				return toolFailure("브리지 승인 요청이 거부되어 브라우저를 열지 않았습니다.");
			}
			const data = (await res.json()) as {
				denied?: unknown;
				reason?: unknown;
				approvalId?: unknown;
			};
			if (data.denied === true) {
				const reason =
					typeof data.reason === "string" && data.reason.trim()
						? data.reason.trim()
						: "승인이 거부되었습니다.";
				return toolFailure(`${reason} 브라우저를 열지 않았습니다.`);
			}
			if (typeof data.approvalId !== "string" || !data.approvalId) {
				return toolFailure("브리지 승인 요청이 거부되어 브라우저를 열지 않았습니다.");
			}
			approvalId = data.approvalId;
		} catch {
			return toolFailure("브리지 승인 요청에 실패해 브라우저를 열지 않았습니다.");
		}

		const deadline = now() + waitTimeoutMs;
		for (;;) {
			if (now() >= deadline) {
				return toolFailure("승인 요청 시간이 지나 브라우저를 열지 않았습니다. 다시 시도하세요.");
			}
			let status = "";
			try {
				const res = await fetchImpl(
					`${bridgeUrl}/v1/internal/claude-permission/status?approvalId=${encodeURIComponent(approvalId)}`,
					{ headers: { "X-Naia-Permission-Token": permissionToken } },
				);
				if (res.status === 200) {
					const data = (await res.json()) as { status?: unknown };
					status = typeof data.status === "string" ? data.status : "";
				} else {
					status = "denied";
				}
			} catch {
				return toolFailure("승인이 거부되어 브라우저를 열지 않았습니다.");
			}
			if (status === "approved") break;
			if (status === "denied" || status === "expired" || status === "canceled") {
				return toolFailure("승인이 거부되어 브라우저를 열지 않았습니다.");
			}
			await sleepMs(pollIntervalMs);
		}

		const cdpBase =
			browser?.cdpUrl?.trim() ||
			env.NAIA_BRIDGE_CDP_URL?.trim() ||
			DEFAULT_BROWSER_CDP_URL;
		let cdpUrl: URL;
		try {
			cdpUrl = new URL(cdpBase);
		} catch {
			return toolFailure("브라우저 연결 주소가 올바르지 않습니다.");
		}
		const host = cdpUrl.hostname.toLowerCase();
		if (host !== "127.0.0.1" && host !== "localhost" && host !== "::1") {
			return toolFailure("브라우저 연결 주소가 올바르지 않습니다.");
		}
		try {
			// Chrome DevTools Protocol opens a target with the raw URL as the
			// query string (`/json/new?<url>`), not a `url=` parameter.
			const openUrl = `${cdpUrl.origin}/json/new?${encodeURI(parsed.toString())}`;
			const res = await fetchImpl(openUrl, { method: "PUT" });
			if (!res.ok) {
				return toolFailure(
					`브라우저에 연결할 수 없습니다(HTTP ${res.status}). ` +
						"가시 브라우저가 없는 headless 서버에서는 화면에 보여줄 수 없습니다.",
				);
			}
			const data = (await res.json().catch(() => ({}))) as { id?: unknown };
			return toolSuccess({
				url: parsed.toString(),
				...(typeof data.id === "string" ? { targetId: data.id } : {}),
				message: "사용자의 가시 브라우저에서 페이지를 열었습니다.",
			});
		} catch (err) {
			return toolFailure(
				`브라우저에 연결할 수 없습니다(${err instanceof Error ? err.message : String(err)}). ` +
					"가시 브라우저가 없는 headless 서버에서는 화면에 보여줄 수 없습니다.",
			);
		}
	}
}
