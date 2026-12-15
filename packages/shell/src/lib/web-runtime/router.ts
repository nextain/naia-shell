import { LAB_GATEWAY_URL } from "../config";
import { isKioskDemo } from "../kiosk-demo/flag";
import { handleKioskSlidesCommand } from "../kiosk-demo/slides";
import { Logger } from "../logger";
import { getAgentBridge } from "./agent-bridge";
import {
	COMMAND_TABLE,
	KIOSK_SLIDES_WEB_COMMANDS,
	STUB_RESPONSES,
} from "./command-table";
export { COMMAND_TABLE };
import {
	handleEventEmit,
	handleEventListen,
	handleEventUnlisten,
} from "./event-bus";
import { getOpfsWebFs, getWebFs, isLocalBridgeWebFsActive } from "./web-fs";
import {
	WEB_ADK_OPFS_DIR,
	WEB_ADK_PATH,
	webAdkOpfsPath,
} from "./web-adk-path";
import { handleWebKnowledgeCommand } from "./web-kb-bridge";
import {
	deleteWebMemoryFact,
	listWebMemoryFacts,
	saveWebMemoryFact,
	searchWebMemoryFacts,
} from "./web-memory-store";
import { handleWebWorkspaceCommand } from "./web-workspace-commands";
import { getWebWorkspaceFile } from "./web-workspace-files";

const warnedCommands = new Set<string>();

const ALLOWED_OPEN_URL_PROTOCOLS = new Set(["http:", "https:", "mailto:"]);

const WEB_WORKSPACE_IGNORE_DIRS = new Set([
	"node_modules",
	".git",
	".next",
	"dist",
	"build",
	".pnpm",
	".turbo",
	"__pycache__",
	".venv",
	"target",
	".users",
	".agents",
]);

function normalizeWebListParent(rawParent: unknown): {
	opfsPath: string;
	displayPrefix: string;
} {
	const raw = typeof rawParent === "string" ? rawParent.trim().replace(/\/+$/, "") : "";
	if (!raw || raw === WEB_ADK_PATH || raw === WEB_ADK_OPFS_DIR || raw === "/") {
		return {
			opfsPath: WEB_ADK_OPFS_DIR,
			displayPrefix: raw === WEB_ADK_OPFS_DIR ? WEB_ADK_OPFS_DIR : WEB_ADK_PATH,
		};
	}
	if (raw.includes("..") || raw.includes("\\") || /[\x00-\x1f\x7f]/.test(raw)) {
		throw new Error("web_workspace_invalid_path");
	}
	const useOpfsPrefix = raw.startsWith(`${WEB_ADK_PATH}/`) || !raw.startsWith(`${WEB_ADK_OPFS_DIR}/`);
	const opfsPath = webAdkOpfsPath(raw);
	const rel = opfsPath.startsWith(`${WEB_ADK_OPFS_DIR}/`)
		? opfsPath.slice(WEB_ADK_OPFS_DIR.length + 1)
		: "";
	const displayPrefix = useOpfsPrefix
		? rel
			? `${WEB_ADK_PATH}/${rel}`
			: WEB_ADK_PATH
		: opfsPath;
	return { opfsPath, displayPrefix };
}

async function listWebWorkspaceDirEntries(rawParent: unknown): Promise<
	Array<{ name: string; path: string; is_dir: boolean }>
> {
	const fs = getWebFs();
	const { opfsPath, displayPrefix } = normalizeWebListParent(rawParent);
	if (isLocalBridgeWebFsActive() && fs.listItems) {
		// Bridge mode addresses the PC workspace root directly: an empty root
		// queries `/v1/fs/list?path=` (no `workspace/` mapping or prefix),
		// mirroring the server contract
		// `resolveSafeWorkspacePath(rootDir, "", { allowRoot: true })`.
		// The normalizer stays in the lazy bridge chunk so the boot entry
		// chunk keeps its gzip budget.
		const { normalizeBridgeWorkspaceRel } = await import("./local-bridge-fs");
		const rel = normalizeBridgeWorkspaceRel(
			rawParent === WEB_ADK_PATH ||
				rawParent === WEB_ADK_OPFS_DIR ||
				!rawParent ||
				rawParent === "/"
				? ""
				: rawParent,
		);
		if (rel === null) throw new Error("web_workspace_invalid_path");
		const items = await fs.listItems(rel);
		return items.filter((item) => !item.name.startsWith(".")).map((item) => ({
			name: item.name,
			path: rel ? `${WEB_ADK_PATH}/${rel}/${item.name}` : `${WEB_ADK_PATH}/${item.name}`,
			is_dir: item.kind === "directory",
		})).sort((a, b) => a.is_dir === b.is_dir ? a.name.localeCompare(b.name) : a.is_dir ? -1 : 1);
	}
	const names = ((await fs.listEntries?.(opfsPath)) ?? []).filter(
		(name) => !name.startsWith("."),
	);
	const entries = await Promise.all(
		names.map(async (name) => {
			const childOpfs = `${opfsPath}/${name}`;
			const isDir = (await fs.readText(childOpfs)) === null;
			return {
				name,
				path: `${displayPrefix}/${name}`,
				is_dir: isDir,
			};
		}),
	);
	return entries.sort((a, b) =>
		a.is_dir === b.is_dir
			? a.name.localeCompare(b.name)
			: a.is_dir
				? -1
				: 1,
	);
}

async function listWebWorkspaceFilesRecursive(
	rawParent: unknown,
	depth = 0,
): Promise<string[]> {
	if (depth > 6) return [];
	const entries = await listWebWorkspaceDirEntries(rawParent);
	const files: string[] = [];
	for (const entry of entries) {
		if (entry.is_dir) {
			if (WEB_WORKSPACE_IGNORE_DIRS.has(entry.name)) continue;
			const children = await listWebWorkspaceFilesRecursive(entry.path, depth + 1);
			for (const child of children) {
				files.push(child);
			}
		} else {
			files.push(entry.path);
		}
	}
	return files.sort();
}

export async function routeCommand(
	cmd: string,
	args?: unknown,
	_options?: unknown,
): Promise<unknown> {
	if (isKioskDemo() && ["compile_knowledge", "read_naia_knowledge_kb", "read_naia_knowledge_config", "write_naia_knowledge_config"].includes(cmd)) {
		const { handleKioskKnowledgeCommand } = await import("../kiosk-demo/knowledge");
		return handleKioskKnowledgeCommand(cmd, args, getWebFs());
	}
	if (
		isKioskDemo() &&
		(KIOSK_SLIDES_WEB_COMMANDS as readonly string[]).includes(cmd)
	) {
		return handleKioskSlidesCommand(
			cmd,
			args as Record<string, unknown> | undefined,
		);
	}
	if (isKioskDemo() && cmd === "app_list_installed") {
		const { syncKioskSlidesAppRegistration } = await import(
			"../../apps/slides/index"
		);
		syncKioskSlidesAppRegistration();
		return [];
	}
	const classification = COMMAND_TABLE[cmd];

	if (classification === "web") {
		if (cmd === "workspace_list_dirs") {
			const parent = (args as { parent?: unknown } | undefined)?.parent;
			return listWebWorkspaceDirEntries(parent);
		}
		if (cmd === "workspace_list_files_recursive") {
			const parent = (args as { parent?: unknown } | undefined)?.parent;
			return listWebWorkspaceFilesRecursive(parent);
		}
		if (
			cmd === "workspace_read_file" ||
			cmd === "workspace_read_file_bytes" ||
			cmd === "workspace_file_size"
		) {
			const path = (args as { path?: unknown })?.path;
			if (typeof path !== "string")
				throw new Error("web_workspace_invalid_path");
			const file = await getWebWorkspaceFile(path);
			if (cmd === "workspace_file_size") return file.size;
			return cmd === "workspace_read_file"
				? file.text()
				: Array.from(new Uint8Array(await file.arrayBuffer()));
		}
		if (cmd === "workspace_write_file") {
			// 일반 웹 모드(경로 탈출·크기 검사) 및 시연판(허용 목록) OPFS 저장은 writeWebAdkFile에서 분기 처리한다.
			const { path, content } = (args ?? {}) as {
				path?: unknown;
				content?: unknown;
			};
			if (typeof path !== "string" || typeof content !== "string")
				throw new Error("web_workspace_invalid_path");
			const { writeWebAdkFile } = await import("./web-adk-edit");
			await writeWebAdkFile(path, content);
			const { notifyWorkspaceKbMutation } = await import("./web-kb-bridge");
			notifyWorkspaceKbMutation(path);
			return null;
		}
		if (cmd === "plugin:event|listen") {
			return handleEventListen(
				args as { event: string; target?: unknown; handler: number },
			);
		}
		if (cmd === "plugin:event|unlisten") {
			return handleEventUnlisten(args as { event?: string; eventId?: number });
		}
		if (cmd === "plugin:event|emit") {
			return handleEventEmit(args as { event: string; payload: unknown });
		}
		if (cmd === "plugin:opener|open_url") {
			const rawUrl = (args as { url?: unknown } | undefined)?.url;
			if (typeof rawUrl !== "string") return null;
			const trimmed = rawUrl.trim();
			if (!trimmed) return null;
			let parsed: URL;
			try {
				parsed = new URL(trimmed);
			} catch {
				Logger.warn("WebRuntime", "Blocked invalid open_url target");
				return null;
			}
			if (!ALLOWED_OPEN_URL_PROTOCOLS.has(parsed.protocol)) {
				Logger.warn(
					"WebRuntime",
					`Blocked disallowed open_url protocol: ${parsed.protocol}`,
				);
				return null;
			}
			if (typeof window !== "undefined" && typeof window.open === "function") {
				window.open(trimmed, "_blank", "noopener,noreferrer");
			}
			return null;
		}
		if (cmd === "send_to_agent_command") {
			const message = (args as { message?: string })?.message ?? "";
			const byteLen = new TextEncoder().encode(message).length;
			const MAX_MESSAGE_BYTES = 10 * 1024 * 1024;
			if (byteLen > MAX_MESSAGE_BYTES) {
				throw new Error(`Message too large: ${byteLen} bytes`);
			}
			let parsed: unknown;
			try {
				parsed = JSON.parse(message);
			} catch (e) {
				throw new Error(
					`Invalid JSON from frontend: ${e instanceof Error ? e.message : String(e)}`,
				);
			}
			if (
				typeof parsed !== "object" ||
				parsed === null ||
				Array.isArray(parsed)
			) {
				throw new Error("Message must be a JSON object");
			}
			const typeVal = (parsed as { type?: unknown }).type;
			if (typeof typeVal !== "string") {
				throw new Error("Message must have a string 'type' field");
			}
			getAgentBridge().sendLine(message);
			return null;
		}
		if (cmd === "cancel_stream") {
			const requestId = (args as { requestId?: string })?.requestId;
			getAgentBridge().sendLine(
				JSON.stringify({ type: "cancel_stream", requestId }),
			);
			return null;
		}
		if (cmd === "gateway_health") {
			let timer: ReturnType<typeof setTimeout> | undefined;
			try {
				let signal: AbortSignal;
				if (
					typeof AbortSignal !== "undefined" &&
					typeof AbortSignal.timeout === "function"
				) {
					signal = AbortSignal.timeout(5000);
				} else {
					const controller = new AbortController();
					timer = setTimeout(() => controller.abort(), 5000);
					signal = controller.signal;
				}
				try {
					const res = await fetch(`${LAB_GATEWAY_URL}/health`, { signal });
					if (res.ok) return true;
				} catch {
					// Fall through to /v1/models fallback (e.g. DEV Azure Front Door 404/CORS on /health)
				}
				const fallbackRes = await fetch(`${LAB_GATEWAY_URL}/v1/models`, {
					signal,
				});
				return fallbackRes.ok;
			} catch {
				return false;
			} finally {
				if (timer !== undefined) clearTimeout(timer);
			}
		}
		if (cmd === "memory_get_all_facts") {
			const rec = (args ?? {}) as { namespace?: unknown };
			const namespace =
				typeof rec.namespace === "string" ? rec.namespace : undefined;
			const facts = await listWebMemoryFacts(getWebFs(), {
				namespace: namespace?.trim() || "personal",
			});
			return facts.map((fact) => {
				const createdAt = Date.parse(fact.createdAt) || Date.now();
				const updatedAt = Date.parse(fact.updatedAt) || createdAt;
				return {
					id: fact.id,
					content: fact.content,
					entities: [] as string[],
					topics: fact.category ? [fact.category] : [],
					namespace: fact.namespace,
					...(fact.tags ? { tags: fact.tags } : {}),
					...(fact.sourcePath ? { sourcePath: fact.sourcePath } : {}),
					createdAt,
					updatedAt,
					importance: 0.5,
					recallCount: 0,
					lastAccessed: updatedAt,
					strength: 1,
					sourceEpisodes: fact.source ? [fact.source] : [],
				};
			});
		}
		if (cmd === "memory_delete_fact") {
			const rec = (args ?? {}) as { factId?: unknown; id?: unknown };
			const factId =
				typeof rec.factId === "string"
					? rec.factId
					: typeof rec.id === "string"
						? rec.id
						: "";
			return deleteWebMemoryFact(factId, getWebFs());
		}
		if (cmd === "memory_save_fact") {
			const rec = (args ?? {}) as {
				content?: unknown;
				category?: unknown;
				source?: unknown;
				namespace?: unknown;
				tags?: unknown;
				sourcePath?: unknown;
			};
			return saveWebMemoryFact(
				{
					content: typeof rec.content === "string" ? rec.content : "",
					category:
						typeof rec.category === "string" ? rec.category : undefined,
					source: typeof rec.source === "string" ? rec.source : undefined,
					namespace:
						typeof rec.namespace === "string" ? rec.namespace : undefined,
					tags: Array.isArray(rec.tags)
						? rec.tags.filter((t): t is string => typeof t === "string")
						: undefined,
					sourcePath:
						typeof rec.sourcePath === "string" ? rec.sourcePath : undefined,
				},
				getWebFs(),
			);
		}
		if (cmd === "memory_search_facts") {
			const rec = (args ?? {}) as {
				query?: unknown;
				limit?: unknown;
				namespace?: unknown;
				tags?: unknown;
				sourcePath?: unknown;
			};
			const query = typeof rec.query === "string" ? rec.query : "";
			const limit = typeof rec.limit === "number" ? rec.limit : 20;
			const namespace =
				typeof rec.namespace === "string" ? rec.namespace : undefined;
			const tags = Array.isArray(rec.tags)
				? rec.tags.filter((t): t is string => typeof t === "string")
				: undefined;
			const sourcePath =
				typeof rec.sourcePath === "string" ? rec.sourcePath : undefined;
			return searchWebMemoryFacts(query, limit, getWebFs(), {
				namespace: namespace?.trim() || "personal",
				tags,
				sourcePath,
			});
		}
		if (cmd === "memory_pending_count") {
			return 0;
		}
		if (
			cmd === "compile_knowledge" ||
			cmd === "read_naia_knowledge_kb" ||
			cmd === "read_naia_knowledge_config" ||
			cmd === "write_naia_knowledge_config"
		) {
			return handleWebKnowledgeCommand(cmd, args, getWebFs());
		}
		if (
			cmd === "list_conversations" ||
			cmd === "read_conversation" ||
			cmd === "delete_conversation"
		) {
			const convFs = isLocalBridgeWebFsActive() ? getOpfsWebFs() : getWebFs();
			return handleWebWorkspaceCommand(cmd, args, convFs);
		}
		if (
			cmd === "read_naia_config" ||
			cmd === "write_naia_config" ||
			cmd === "read_naia_ui_config" ||
			cmd === "write_naia_ui_config" ||
			cmd === "write_naia_path_cache" ||
			cmd === "reload_agent_settings" ||
			cmd === "reset_naia_config_files"
		) {
			return handleWebWorkspaceCommand(cmd, args, getWebFs());
		}
	}

	if (classification === "stub") {
		if (cmd in STUB_RESPONSES) {
			return STUB_RESPONSES[cmd];
		}
		return null;
	}

	// desktop-only or unlisted command
	if (!warnedCommands.has(cmd)) {
		warnedCommands.add(cmd);
		Logger.warn("WebRuntime", `desktop_only:${cmd}`);
	}

	throw new Error(`desktop_only:${cmd}`);
}

/** Reset warning tracking for isolated tests */
export function resetWarnedCommands(): void {
	warnedCommands.clear();
}
