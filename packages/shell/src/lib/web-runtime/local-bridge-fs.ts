import {
	type LocalBridgeApprovalHandler,
	createDefaultBridgeApprovalHandler,
	fetchWithLocalBridgeApproval,
	getLocalBridgeToken,
	loadLocalBridgeConfig,
	resolveBridgeFetch,
} from "./local-bridge-client";
import { WEB_ADK_PATH } from "./web-adk-path";
import type { WebFs } from "./web-fs";
import { getWebFs, validateAndSplitPath } from "./web-fs";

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
		init?: { method?: "GET" | "POST"; body?: Record<string, unknown> },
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
			const norm = validateAndSplitPath(path).join("/");
			const res = await callBridge<{ found: boolean; dataBase64?: string }>(
				`/v1/fs/read?path=${encodeURIComponent(norm)}`,
			);
			if (!res.found || typeof res.dataBase64 !== "string") return null;
			return new TextDecoder().decode(base64ToBytes(res.dataBase64));
		},

		async readBytes(path: string): Promise<Uint8Array | null> {
			const norm = validateAndSplitPath(path).join("/");
			const res = await callBridge<{ found: boolean; dataBase64?: string }>(
				`/v1/fs/read?path=${encodeURIComponent(norm)}`,
			);
			if (!res.found || typeof res.dataBase64 !== "string") return null;
			return base64ToBytes(res.dataBase64);
		},

		async writeBytes(path: string, data: string | Uint8Array): Promise<void> {
			const norm = validateAndSplitPath(path).join("/");
			const bytes =
				typeof data === "string" ? new TextEncoder().encode(data) : data;
			await callBridge<{ ok: boolean }>("/v1/fs/write", {
				method: "POST",
				body: { path: norm, dataBase64: bytesToBase64(bytes) },
			});
		},

		async exists(path: string): Promise<boolean> {
			const norm = validateAndSplitPath(path).join("/");
			const res = await callBridge<{ exists: boolean }>(
				`/v1/fs/exists?path=${encodeURIComponent(norm)}`,
			);
			return res.exists === true;
		},

		async ensureDir(path: string): Promise<void> {
			const norm = validateAndSplitPath(path).join("/");
			await callBridge<{ ok: boolean }>("/v1/fs/mkdir", {
				method: "POST",
				body: { path: norm },
			});
		},

		async listEntries(path: string): Promise<string[]> {
			const norm = path.trim() ? validateAndSplitPath(path).join("/") : "workspace";
			const res = await callBridge<{ entries?: string[]; items?: Array<{ name: string; kind: "file" | "directory" }> }>(
				`/v1/fs/list?path=${encodeURIComponent(norm)}`,
			);
			return Array.isArray(res.entries) ? res.entries : [];
		},

		async listItems(path: string): Promise<Array<{ name: string; kind: "file" | "directory" }>> {
			const norm = path.trim() ? validateAndSplitPath(path).join("/") : "workspace";
			const res = await callBridge<{ items?: Array<{ name: string; kind: "file" | "directory" }> }>(
				`/v1/fs/list?path=${encodeURIComponent(norm)}`,
			);
			return Array.isArray(res.items) ? res.items : [];
		},

		async removeFile(path: string): Promise<void> {
			const norm = validateAndSplitPath(path).join("/");
			await callBridge<{ ok: boolean }>("/v1/fs/remove-file", {
				method: "POST",
				body: { path: norm },
			});
		},

		async removeDir(path: string): Promise<void> {
			const norm = validateAndSplitPath(path).join("/");
			await callBridge<{ ok: boolean }>("/v1/fs/remove-dir", {
				method: "POST",
				body: { path: norm },
			});
		},
	};
}

/**
 * Bridge-mode workspace file read for previews: resolves an OPFS-style
 * `opfs://naia-adk/...` path against the PC workspace root without the
 * `naia-adk/` prefix. Only `work/` and `projects/` are servable.
 * Lives outside the boot entry chunk; callers load it lazily.
 */
export async function readBridgeWorkspaceFile(path: string): Promise<File> {
	const prefix = `${WEB_ADK_PATH}/`;
	const relative = path.startsWith(prefix) ? path.slice(prefix.length) : path;
	const parts = relative.split("/");
	if (
		!/^(?:work|projects)\//.test(relative) ||
		parts.some(
			(part) => !part || part === "." || part === ".." || part.includes("\\"),
		)
	) {
		throw new Error("web_workspace_invalid_path");
	}
	const bytes = await getWebFs().readBytes?.(relative);
	if (!bytes) throw new DOMException("File not found", "NotFoundError");
	const buffer = new ArrayBuffer(bytes.byteLength);
	new Uint8Array(buffer).set(bytes);
	return new File([buffer], parts[parts.length - 1]);
}
