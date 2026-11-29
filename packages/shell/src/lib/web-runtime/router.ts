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
import { getWebFs } from "./web-fs";
import {
	deleteWebMemoryFact,
	listWebMemoryFacts,
} from "./web-memory-store";
import { handleWebWorkspaceCommand } from "./web-workspace-commands";
import { getWebWorkspaceFile } from "./web-workspace-files";

const warnedCommands = new Set<string>();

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
			// 시연판 탐색기의 허용 목록 파일만 OPFS 에 저장한다(경로·크기 검사는 writeKioskAdkFile).
			const { path, content } = (args ?? {}) as {
				path?: unknown;
				content?: unknown;
			};
			if (typeof path !== "string" || typeof content !== "string")
				throw new Error("web_workspace_invalid_path");
			const { writeKioskAdkFile } = await import("./web-adk-edit");
			await writeKioskAdkFile(path, content);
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
			const facts = await listWebMemoryFacts(getWebFs());
			return facts.map((fact) => {
				const createdAt = Date.parse(fact.createdAt) || Date.now();
				const updatedAt = Date.parse(fact.updatedAt) || createdAt;
				return {
					id: fact.id,
					content: fact.content,
					entities: [] as string[],
					topics: fact.category ? [fact.category] : [],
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
		if (cmd === "memory_pending_count") {
			return 0;
		}
		if (
			cmd === "read_naia_config" ||
			cmd === "write_naia_config" ||
			cmd === "read_naia_ui_config" ||
			cmd === "write_naia_ui_config" ||
			cmd === "write_naia_path_cache" ||
			cmd === "reload_agent_settings" ||
			cmd === "list_conversations" ||
			cmd === "read_conversation" ||
			cmd === "delete_conversation"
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
