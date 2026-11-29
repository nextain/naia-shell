import { AX_TOOL_NAMES, executeAxTool } from "../../apps/ax-dashboard/ax-tools";
import {
	type AdkSkillDocument,
	type AdkSkillSummary,
	listAdkSkills,
	readAdkSkill,
} from "./vivari-adk-skills";
import { createVivariMountHost, resolveVivariMountPath } from "./vivari-mount";
import { type WebFs, getWebFs } from "./web-fs";
import {
	type WorkspaceKbHit,
	type WorkspaceKbSource,
	compileWorkspaceKb,
	listWorkspaceKbSources,
	searchWorkspaceKb,
} from "./web-kb-bridge";
import {
	type WebMemoryFact,
	deleteWebMemoryFact,
	listWebMemoryFacts,
	saveWebMemoryFact,
	searchWebMemoryFacts,
} from "./web-memory-store";

const MAX_FILE_BYTES = 512 * 1024;
const WRITE_LOCK = "naia-ax-opfs-write";
const SYNC_CHANNEL = "naia-ax-sync";
const INVALID_REQUEST = "vivari_workspace_invalid_request";
const FILE_TOO_LARGE = "vivari_workspace_file_too_large";
const WRITE_DENIED = "vivari_workspace_write_denied";
const WORKSPACE_REQUEST = "guest/workspace";
export const VIVARI_WORKSPACE_WRITE_TOOL = "vivari_workspace_write";

const AX_TOOL_NAME_SET = new Set<string>(AX_TOOL_NAMES);
const AX_WRITE_TOOLS = new Set<string>([
	"skill_ax_doc_write",
	"skill_ax_hwpx_fill",
	"skill_ax_schedule_upsert",
	"skill_ax_schedule_complete",
]);

interface WorkspaceChange {
	scope: string;
	path: string;
}

export type VivariWorkspaceWriteApproval = (
	change: WorkspaceChange,
	payload: { content: string } | { base64: string },
) => Promise<boolean | AbortSignal>;

interface WorkspaceDeps {
	fs?: WebFs;
	withLock?: <T>(name: string, job: () => Promise<T>) => Promise<T>;
	notify?: (change: WorkspaceChange) => void;
	authorizeWrite?: VivariWorkspaceWriteApproval;
	signal?: AbortSignal;
}

type WorkspaceResult =
	| { base64: string | null }
	| { text: string | null }
	| { entries: string[] }
	| { bytes: number }
	| { skills: AdkSkillSummary[] }
	| { skill: AdkSkillDocument | null }
	| { output: string; isError: boolean }
	| { facts: WebMemoryFact[] }
	| { fact: WebMemoryFact }
	| { deleted: boolean }
	| { sources: WorkspaceKbSource[] }
	| { scope: string; sources: number; cards: number }
	| { scope: string; totalCards: number; hits: WorkspaceKbHit[] };

export interface VivariWorkspaceFrame {
	id?: number | string | null;
	method?: string;
	params?: Record<string, unknown>;
}

type WorkspaceResponse =
	| {
			method: "guest/workspaceResult";
			params: { id: string; result: WorkspaceResult };
	  }
	| { method: "guest/workspaceResult"; params: { id: string; error: string } };

function defaultLock<T>(name: string, job: () => Promise<T>): Promise<T> {
	return (
		(globalThis.navigator?.locks?.request(name, job) as
			| Promise<T>
			| undefined) ?? job()
	);
}

function broadcast(change: WorkspaceChange): void {
	if (typeof BroadcastChannel === "undefined") return;
	const channel = new BroadcastChannel(SYNC_CHANNEL);
	try {
		channel.postMessage({ type: "ax_workspace_changed", ...change });
	} finally {
		channel.close();
	}
}

function decodeBase64(value: string): Uint8Array {
	if (value.length > Math.ceil(MAX_FILE_BYTES / 3) * 4) {
		throw new Error(FILE_TOO_LARGE);
	}
	try {
		return Uint8Array.from(atob(value), (byte) => byte.charCodeAt(0));
	} catch {
		throw new Error(INVALID_REQUEST);
	}
}

function encodeBase64(bytes: Uint8Array): string {
	let binary = "";
	for (let offset = 0; offset < bytes.length; offset += 0x4000) {
		binary += String.fromCharCode(...bytes.subarray(offset, offset + 0x4000));
	}
	return btoa(binary);
}

/** Each operation reads or writes the shell's OPFS through the existing path map. */
export function createVivariWorkspaceHandler(deps: WorkspaceDeps = {}) {
	const fs = deps.fs ?? getWebFs();
	const host = createVivariMountHost({ fs });
	const withLock = deps.withLock ?? defaultLock;
	const notify = deps.notify ?? broadcast;
	const authorizeWrite = deps.authorizeWrite;

	async function runApprovedWrite<T>(
		change: WorkspaceChange,
		payload: { content: string } | { base64: string },
		action: () => Promise<T>,
		shouldNotify = false,
	): Promise<T> {
		const approval = await authorizeWrite?.(change, payload);
		if (!approval) throw new Error(WRITE_DENIED);
		return withLock(WRITE_LOCK, async () => {
			if (deps.signal?.aborted || (approval !== true && approval.aborted)) {
				throw new Error(WRITE_DENIED);
			}
			const result = await action();
			if (shouldNotify) {
				try {
					notify(change);
				} catch {
					// A failed notification cannot roll back the completed write.
				}
			}
			return result;
		});
	}

	return async (request: unknown): Promise<WorkspaceResult> => {
		if (!request || typeof request !== "object") {
			throw new Error(INVALID_REQUEST);
		}
		const rec = request as Record<string, unknown>;
		const { operation, path, encoding, text, base64 } = rec;

		switch (operation) {
			case "skill_list":
				return { skills: await listAdkSkills(fs) };
			case "skill_read": {
				const target =
					typeof rec.name === "string"
						? rec.name
						: typeof path === "string"
							? path
							: null;
				if (target === null) throw new Error(INVALID_REQUEST);
				return { skill: await readAdkSkill(target, fs) };
			}
			case "ax_tool": {
				const tool = rec.tool;
				if (typeof tool !== "string" || !AX_TOOL_NAME_SET.has(tool)) {
					throw new Error(INVALID_REQUEST);
				}
				const rawArgs = rec.args;
				if (
					rawArgs !== undefined &&
					(typeof rawArgs !== "object" ||
						rawArgs === null ||
						Array.isArray(rawArgs))
				) {
					throw new Error(INVALID_REQUEST);
				}
				const toolArgs = (rawArgs as Record<string, unknown> | undefined) ?? {};
				if (AX_WRITE_TOOLS.has(tool)) {
					const res = await runApprovedWrite(
						{ scope: "ax", path: tool },
						{ content: JSON.stringify(toolArgs) },
						() => executeAxTool(tool, toolArgs, { fs }),
					);
					return { output: res.output, isError: Boolean(res.isError) };
				}
				const res = await executeAxTool(tool, toolArgs, { fs });
				return { output: res.output, isError: Boolean(res.isError) };
			}
			case "memory_list":
				return { facts: await listWebMemoryFacts(fs) };
			case "memory_search": {
				if (typeof rec.query !== "string") throw new Error(INVALID_REQUEST);
				const limit = typeof rec.limit === "number" ? rec.limit : undefined;
				return { facts: await searchWebMemoryFacts(rec.query, limit, fs) };
			}
			case "memory_save": {
				if (typeof rec.content !== "string") {
					throw new Error(INVALID_REQUEST);
				}
				if (!rec.content.trim()) {
					throw new Error("memory_fact_empty");
				}
				const category =
					typeof rec.category === "string" ? rec.category : undefined;
				const source = typeof rec.source === "string" ? rec.source : undefined;
				const fact = await runApprovedWrite(
					{ scope: "memory", path: "naia-settings/memory-facts.json" },
					{ content: JSON.stringify({ content: rec.content, category, source }) },
					() =>
						saveWebMemoryFact(
							{ content: rec.content as string, category, source },
							fs,
						),
				);
				return { fact };
			}
			case "memory_delete": {
				if (typeof rec.id !== "string" || !rec.id.trim()) {
					throw new Error(INVALID_REQUEST);
				}
				const id = rec.id.trim();
				const deleted = await runApprovedWrite(
					{ scope: "memory", path: `naia-settings/memory-facts.json#${id}` },
					{ content: JSON.stringify({ id }) },
					() => deleteWebMemoryFact(id, fs),
				);
				return { deleted };
			}
			case "kb_sources":
				return { sources: await listWorkspaceKbSources(fs) };
			case "kb_search": {
				if (typeof rec.query !== "string") throw new Error(INVALID_REQUEST);
				const scope = typeof rec.scope === "string" ? rec.scope : undefined;
				const limit = typeof rec.limit === "number" ? rec.limit : undefined;
				return searchWorkspaceKb({ query: rec.query, scope, limit }, fs);
			}
			case "kb_compile": {
				const scope = typeof rec.scope === "string" ? rec.scope : undefined;
				const scopeLabel = scope ?? "workspace";
				return runApprovedWrite(
					{
						scope: "kb",
						path: `naia-settings/knowledge/${scopeLabel}/kb.json`,
					},
					{ content: JSON.stringify({ scope: scopeLabel }) },
					() => compileWorkspaceKb({ scope }, fs),
				);
			}
			default:
				break;
		}

		if (typeof path !== "string") throw new Error(INVALID_REQUEST);
		if (
			// biome-ignore lint/suspicious/noControlCharactersInRegex: Reject control characters at the guest path boundary.
			/[\x00-\x1f\x7f]/.test(path) ||
			path.split("/").some((part) => part.startsWith("."))
		) {
			throw new Error("vivari_mount_denied");
		}

		switch (operation) {
			case "list":
				return {
					entries: (await host.list(path)).filter(
						(name) => !name.startsWith("."),
					),
				};
			case "read": {
				if (encoding !== undefined && encoding !== "utf8") {
					throw new Error(INVALID_REQUEST);
				}
				const bytes = await host.readBytes(path);
				if (bytes !== null && bytes.length > MAX_FILE_BYTES) {
					throw new Error(FILE_TOO_LARGE);
				}
				return encoding === "utf8"
					? { text: bytes === null ? null : new TextDecoder().decode(bytes) }
					: { base64: bytes === null ? null : encodeBase64(bytes) };
			}
			case "write": {
				resolveVivariMountPath(path);
				let bytes: Uint8Array;
				if (typeof text === "string" && base64 === undefined) {
					if (text.length > MAX_FILE_BYTES) throw new Error(FILE_TOO_LARGE);
					bytes = new TextEncoder().encode(text);
				} else if (typeof base64 === "string" && text === undefined) {
					bytes = decodeBase64(base64);
				} else {
					throw new Error(INVALID_REQUEST);
				}
				if (bytes.length > MAX_FILE_BYTES) throw new Error(FILE_TOO_LARGE);
				const [, , directory, ...parts] = path.split("/");
				const scope = `work/${directory}`;
				const change = { scope, path: `${scope}/${parts.join("/")}` };
				await runApprovedWrite(
					change,
					typeof text === "string"
						? { content: text }
						: { base64: encodeBase64(bytes) },
					() => host.write(path, bytes),
					true,
				);
				return { bytes: bytes.length };
			}
			default:
				throw new Error(INVALID_REQUEST);
		}
	};
}

/** Consume only host callbacks from the guest's stdout. Other frames stay with Codex. */
export function createVivariWorkspaceDispatcher(deps: WorkspaceDeps = {}) {
	const handle = createVivariWorkspaceHandler(deps);
	return async (
		frame: VivariWorkspaceFrame,
	): Promise<WorkspaceResponse | undefined> => {
		if (frame.id !== undefined || frame.method !== WORKSPACE_REQUEST) return;
		const { id, request } = frame.params ?? {};
		if (typeof id !== "string" || !/^workspace-[1-9][0-9]*$/.test(id)) return;
		try {
			return {
				method: "guest/workspaceResult",
				params: { id, result: await handle(request) },
			};
		} catch (error) {
			const message = error instanceof Error ? error.message : "";
			const code = message.startsWith("vivari_mount_denied")
				? "vivari_mount_denied"
				: message === INVALID_REQUEST ||
						message === FILE_TOO_LARGE ||
						message === WRITE_DENIED ||
						message === "memory_fact_empty" ||
						message === "memory_fact_too_large" ||
						message === "invalid_kb_scope"
					? message
					: "vivari_workspace_io_failed";
			return { method: "guest/workspaceResult", params: { id, error: code } };
		}
	};
}
