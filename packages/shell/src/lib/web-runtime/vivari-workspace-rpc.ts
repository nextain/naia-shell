import { createVivariMountHost, resolveVivariMountPath } from "./vivari-mount";
import { type WebFs, getWebFs } from "./web-fs";

const MAX_FILE_BYTES = 512 * 1024;
const WRITE_LOCK = "naia-ax-opfs-write";
const SYNC_CHANNEL = "naia-ax-sync";
const INVALID_REQUEST = "vivari_workspace_invalid_request";
const FILE_TOO_LARGE = "vivari_workspace_file_too_large";
const WRITE_DENIED = "vivari_workspace_write_denied";
const WORKSPACE_REQUEST = "guest/workspace";
export const VIVARI_WORKSPACE_WRITE_TOOL = "vivari_workspace_write";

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
	| { bytes: number };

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
	return globalThis.navigator?.locks?.request(name, job) ?? job();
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
	const host = createVivariMountHost({ fs: deps.fs ?? getWebFs() });
	const withLock = deps.withLock ?? defaultLock;
	const notify = deps.notify ?? broadcast;
	const authorizeWrite = deps.authorizeWrite;
	return async (request: unknown): Promise<WorkspaceResult> => {
		if (!request || typeof request !== "object") {
			throw new Error(INVALID_REQUEST);
		}
		const { operation, path, encoding, text, base64 } = request as Record<
			string,
			unknown
		>;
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
				const approval = await authorizeWrite?.(
					change,
					typeof text === "string"
						? { content: text }
						: { base64: encodeBase64(bytes) },
				);
				if (!approval) throw new Error(WRITE_DENIED);
				await withLock(WRITE_LOCK, async () => {
					if (deps.signal?.aborted || (approval !== true && approval.aborted)) {
						throw new Error(WRITE_DENIED);
					}
					await host.write(path, bytes);
					try {
						notify(change);
					} catch {
						// A failed notification cannot roll back the completed write.
					}
				});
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
						message === WRITE_DENIED
					? message
					: "vivari_workspace_io_failed";
			return { method: "guest/workspaceResult", params: { id, error: code } };
		}
	};
}
