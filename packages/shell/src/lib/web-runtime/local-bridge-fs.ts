import {
	type LocalBridgeApprovalHandler,
	createDefaultBridgeApprovalHandler,
	fetchWithLocalBridgeApproval,
	getLocalBridgeToken,
	loadLocalBridgeConfig,
	resolveBridgeFetch,
} from "./local-bridge-client";
import { WEB_ADK_OPFS_DIR, WEB_ADK_PATH } from "./web-adk-path";
import { resolveWorkspaceMimeType } from "./web-mime";
import type { WebFs, WebFsActionOptions, WebFsWriteOptions } from "./web-fs";
import { getWebFs } from "./web-fs";

export interface LocalBridgeWebFsOptions {
	baseUrl?: () => string;
	getToken?: () => string | null;
	fetchImpl?: typeof fetch;
	onApprovalRequired?: LocalBridgeApprovalHandler;
}

function bytesToBase64(bytes: Uint8Array): string {
	let binary = "";
	const chunkSize = 0x8000;
	for (let i = 0; i < bytes.length; i += chunkSize) {
		binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
	}
	return btoa(binary);
}

function base64ToBytes(b64: string): Uint8Array {
	const binary = atob(b64);
	const out = new Uint8Array(binary.length);
	for (let i = 0; i < binary.length; i++) {
		out[i] = binary.charCodeAt(i);
	}
	return out;
}

/**
 * Normalize an OPFS-style or plain path to a `naia-bridge` workspace-relative
 * path. Kept in this lazy chunk (outside the boot entry) so the entry chunk
 * stays within its gzip budget.
 * `""`, `"/"`, `opfs://naia-adk`, and `naia-adk` address the workspace root
 * (returned as `""`, mirroring the bridge server contract
 * `resolveSafeWorkspacePath(rootDir, "", { allowRoot: true })`).
 * `opfs://naia-adk/<rel>` and `naia-adk/<rel>` strip the logical root prefix.
 * Returns `null` for unsafe paths: absolute paths, `..` traversal, empty
 * segments, backslashes, control characters, and NUL.
 */
export function normalizeBridgeWorkspaceRel(raw: unknown): string | null {
	if (typeof raw !== "string") return null;
	const trimmed = raw.trim();
	// The empty root path addresses the workspace root.
	if (!trimmed) return "";
	if (
		trimmed === "/" ||
		trimmed === WEB_ADK_PATH ||
		trimmed === WEB_ADK_OPFS_DIR
	) {
		return "";
	}
	let rel = trimmed;
	if (rel.startsWith(`${WEB_ADK_PATH}/`)) {
		rel = rel.slice(WEB_ADK_PATH.length + 1);
	} else if (rel.startsWith(`${WEB_ADK_OPFS_DIR}/`)) {
		rel = rel.slice(WEB_ADK_OPFS_DIR.length + 1);
	}
	if (!rel) return "";
	if (rel.startsWith("/")) return null;
	for (const ch of rel) {
		const code = ch.charCodeAt(0);
		if (ch === "\\" || code <= 0x1f || code === 0x7f) return null;
	}
	const segs = rel.split("/");
	for (const seg of segs) {
		if (!seg || seg === "." || seg === "..") return null;
	}
	return segs.join("/");
}

/**
 * Resolve a file path against the bridge workspace root. Empty (root),
 * absolute, traversal, and control-character paths are rejected, mirroring
 * the `naia-bridge` server contract (`resolveSafeWorkspacePath` without
 * `allowRoot`).
 */
function normBridgeFilePath(path: string): string {
	const norm = normalizeBridgeWorkspaceRel(path);
	if (norm === null || norm === "") {
		throw new Error(`web_fs_invalid_path:${String(path)}`);
	}
	return norm;
}

/**
 * Resolve a directory path against the bridge workspace root. The workspace
 * root itself (`""`) is allowed, mirroring the server contract
 * `resolveSafeWorkspacePath(rootDir, "", { allowRoot: true })`.
 */
function normBridgeDirPath(path: string): string {
	if (typeof path !== "string") {
		throw new Error(`web_fs_invalid_path:${String(path)}`);
	}
	if (!path.trim() || path.trim() === "/") return "";
	const norm = normalizeBridgeWorkspaceRel(path);
	if (norm === null) {
		throw new Error(`web_fs_invalid_path:${String(path)}`);
	}
	return norm;
}

export const RELAY_MAX_RAW_BYTES = 16 * 1024 * 1024;
const RAW_THRESHOLD_BYTES = 1 * 1024 * 1024;

function resolveTransportMode(): "http" | "relay" {
	try {
		return loadLocalBridgeConfig().transportMode === "relay" ? "relay" : "http";
	} catch {
		return "http";
	}
}

export function isLocalBridgeRelayTransport(): boolean {
	return resolveTransportMode() === "relay";
}

/** Copy-on-alias: fetch/relay bodies must not reference a pooled ArrayBuffer. */
function toCleanUint8Array(view: Uint8Array): Uint8Array<ArrayBuffer> {
	if (
		view.byteOffset === 0 &&
		view.buffer instanceof ArrayBuffer &&
		view.buffer.byteLength === view.byteLength
	) {
		return view as Uint8Array<ArrayBuffer>;
	}
	const copy = new Uint8Array(new ArrayBuffer(view.byteLength));
	copy.set(view);
	return copy;
}

/**
 * WebFs implementation backed by a paired local `naia-bridge` server (`/v1/fs/*`).
 * Replaces the 10GB browser OPFS sandbox with the user's local PC workspace folder.
 */
export function createLocalBridgeWebFs(
	opts: LocalBridgeWebFsOptions = {},
): WebFs {
	const getBaseUrl = () =>
		(opts.baseUrl ? opts.baseUrl() : loadLocalBridgeConfig().baseUrl).replace(
			/\/+$/,
			"",
		);
	const getToken = () =>
		opts.getToken ? opts.getToken() : getLocalBridgeToken();
	const fetchFn = opts.fetchImpl ?? fetch;

	async function callBridge<T>(
		pathname: string,
		init?: {
			method?: "GET" | "POST";
			body?: Record<string, unknown>;
			userInitiated?: boolean;
		},
	): Promise<T> {
		const token = getToken();
		if (!token) {
			throw new Error("local_bridge_unpaired");
		}
		const effectiveFetch = resolveBridgeFetch(fetchFn, { token });
		const headers: Record<string, string> = {
			Authorization: `Bearer ${token}`,
		};
		if (init?.body) {
			headers["Content-Type"] = "application/json";
		}
		if (init?.userInitiated === true) {
			headers["X-Naia-User-Action"] = "1";
		}
		const method = init?.method ?? "GET";
		const url = `${getBaseUrl()}${pathname}`;
		const reqInit: RequestInit = {
			method,
			headers,
			body: init?.body ? JSON.stringify(init.body) : undefined,
		};
		const res =
			method === "POST"
				? await fetchWithLocalBridgeApproval(url, reqInit, {
						fetchImpl: effectiveFetch,
						onApprovalRequired:
							opts.onApprovalRequired ??
							createDefaultBridgeApprovalHandler({
								baseUrl: getBaseUrl(),
								token,
								fetchImpl: effectiveFetch,
							}),
					})
				: await effectiveFetch(url, reqInit);
		if (res.status === 202) {
			throw new Error("local_bridge_fs_approval_required");
		}
		if (!res.ok) {
			throw new Error(`local_bridge_fs_http_${res.status}`);
		}
		return (await res.json()) as T;
	}

	return {
		async readText(path: string): Promise<string | null> {
			const norm = normBridgeFilePath(path);
			const res = await callBridge<{ found: boolean; dataBase64?: string }>(
				`/v1/fs/read?path=${encodeURIComponent(norm)}`,
			);
			if (!res.found || typeof res.dataBase64 !== "string") return null;
			return new TextDecoder().decode(base64ToBytes(res.dataBase64));
		},

		async readBytes(path: string): Promise<Uint8Array | null> {
			const norm = normBridgeFilePath(path);
			const token = getToken();
			if (!token) {
				throw new Error("local_bridge_unpaired");
			}
			const rawRes = await resolveBridgeFetch(fetchFn, { token })(
				`${getBaseUrl()}/v1/fs/read?path=${encodeURIComponent(norm)}&format=raw`,
				{ headers: { Authorization: `Bearer ${token}` } },
			);
			if (rawRes.status === 404) return null;
			if (rawRes.ok) {
				const contentType = rawRes.headers.get("content-type") ?? "";
				if (contentType.includes("application/octet-stream")) {
					return new Uint8Array(await rawRes.arrayBuffer());
				}
				const json = (await rawRes.json()) as { found: boolean; dataBase64?: string };
				if (!json.found || typeof json.dataBase64 !== "string") return null;
				return base64ToBytes(json.dataBase64);
			}
			throw new Error(`local_bridge_fs_http_${rawRes.status}`);
		},

		async writeBytes(
			path: string,
			data: string | Uint8Array,
			options?: WebFsWriteOptions,
		): Promise<void> {
			const norm = normBridgeFilePath(path);
			const userInitiated = options?.userInitiated === true;
			const bytes = toCleanUint8Array(
				typeof data === "string" ? new TextEncoder().encode(data) : data,
			);
			if (resolveTransportMode() === "relay" && bytes.byteLength > RELAY_MAX_RAW_BYTES) {
				throw new Error("local_bridge_relay_file_too_large");
			}
			if (bytes.byteLength > RAW_THRESHOLD_BYTES) {
				const token = getToken();
				if (!token) {
					throw new Error("local_bridge_unpaired");
				}
				const effectiveFetch = resolveBridgeFetch(fetchFn, { token });
				const res = await fetchWithLocalBridgeApproval(
					`${getBaseUrl()}/v1/fs/write?path=${encodeURIComponent(norm)}`,
					{
						method: "POST",
						headers: {
							Authorization: `Bearer ${token}`,
							"Content-Type": "application/octet-stream",
							...(userInitiated ? { "X-Naia-User-Action": "1" } : {}),
						},
						body: bytes,
					},
					{
						fetchImpl: effectiveFetch,
						onApprovalRequired:
							opts.onApprovalRequired ??
							createDefaultBridgeApprovalHandler({
								baseUrl: getBaseUrl(),
								token,
								fetchImpl: effectiveFetch,
							}),
					},
				);
				if (res.status === 202) {
					throw new Error("local_bridge_fs_approval_required");
				}
				if (!res.ok) {
					throw new Error(`local_bridge_fs_http_${res.status}`);
				}
				return;
			}
			await callBridge<{ ok: boolean }>("/v1/fs/write", {
				method: "POST",
				body: { path: norm, dataBase64: bytesToBase64(bytes) },
				userInitiated,
			});
		},

		async exists(path: string): Promise<boolean> {
			const norm = normBridgeDirPath(path);
			const res = await callBridge<{ exists: boolean }>(
				`/v1/fs/exists?path=${encodeURIComponent(norm)}`,
			);
			return res.exists === true;
		},

		async ensureDir(path: string, options?: WebFsActionOptions): Promise<void> {
			const norm = normBridgeDirPath(path);
			await callBridge<{ ok: boolean }>("/v1/fs/mkdir", {
				method: "POST",
				body: { path: norm },
				userInitiated: options?.userInitiated === true,
			});
		},

		async listEntries(path: string): Promise<string[]> {
			const norm = normBridgeDirPath(path);
			const res = await callBridge<{ entries?: string[]; items?: Array<{ name: string; kind: "file" | "directory" }> }>(
				`/v1/fs/list?path=${encodeURIComponent(norm)}`,
			);
			return Array.isArray(res.entries) ? res.entries : [];
		},

		async listItems(path: string): Promise<Array<{ name: string; kind: "file" | "directory" }>> {
			const norm = normBridgeDirPath(path);
			const res = await callBridge<{ items?: Array<{ name: string; kind: "file" | "directory" }> }>(
				`/v1/fs/list?path=${encodeURIComponent(norm)}`,
			);
			return Array.isArray(res.items) ? res.items : [];
		},

		async removeFile(path: string, options?: WebFsActionOptions): Promise<void> {
			const norm = normBridgeFilePath(path);
			await callBridge<{ ok: boolean }>("/v1/fs/remove-file", {
				method: "POST",
				body: { path: norm },
				userInitiated: options?.userInitiated === true,
			});
		},

		async removeDir(path: string, options?: WebFsActionOptions): Promise<void> {
			const norm = normBridgeFilePath(path);
			await callBridge<{ ok: boolean }>("/v1/fs/remove-dir", {
				method: "POST",
				body: { path: norm },
				userInitiated: options?.userInitiated === true,
			});
		},
	};
}

/**
 * Bridge-mode workspace file read for previews: resolves an OPFS-style
 * `opfs://naia-adk/...` path against the PC workspace root without the
 * `naia-adk/` prefix. Any safe workspace-relative path under the
 * `--workspace-allow` root is servable; traversal, absolute, and
 * control-character paths are rejected.
 * Lives outside the boot entry chunk; callers load it lazily.
 */
export async function readBridgeWorkspaceFile(path: string): Promise<File> {
	const relative = normalizeBridgeWorkspaceRel(path);
	if (relative === null || relative === "") {
		throw new Error("web_workspace_invalid_path");
	}
	const parts = relative.split("/");
	const fileName = parts[parts.length - 1];
	const bytes = await getWebFs().readBytes?.(relative);
	if (!bytes) throw new DOMException("File not found", "NotFoundError");
	const buffer = new ArrayBuffer(bytes.byteLength);
	new Uint8Array(buffer).set(bytes);
	return new File([buffer], fileName, { type: resolveWorkspaceMimeType(fileName) });
}

export { resolveWorkspaceMimeType };
