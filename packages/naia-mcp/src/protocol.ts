import dns from "node:dns/promises";
import net from "node:net";
import type { AxStore } from "./ax-store.js";
import type { KbStore } from "./kb-store.js";
import type { MemoryStore } from "./memory-store.js";

export const MCP_SERVER_NAME = "naia-mcp";
export const MCP_SERVER_VERSION = "0.2.0-dev.4";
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
