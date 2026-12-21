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
import type { WebFs } from "./web-fs";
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

const RELAY_MAX_RAW_BYTES = 16 * 1024 * 1024;
const RAW_THRESHOLD_BYTES = 1 * 1024 * 1024;

function resolveTransportMode(): "http" | "relay" {
	try {
		return loadLocalBridgeConfig().transportMode === "relay" ? "relay" : "http";
	} catch {
		return "http";
	}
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

export class BridgeConflictError extends Error {
	readonly status = 409 as const;
	readonly currentSha256: string | null;
	readonly etag: string | null;

	constructor(
		message = "local_bridge_fs_http_409",
		currentSha256: string | null = null,
	) {
		super(message);
		this.name = "BridgeConflictError";
		this.currentSha256 = currentSha256;
		this.etag = currentSha256;
	}
}

export class BridgePreconditionFailedError extends Error {
	readonly status = 412 as const;
	readonly currentSha256: string | null;
	readonly etag: string | null;

	constructor(
		message = "local_bridge_fs_http_412",
		currentSha256: string | null = null,
	) {
		super(message);
		this.name = "BridgePreconditionFailedError";
		this.currentSha256 = currentSha256;
		this.etag = currentSha256;
	}
}

export interface LocalBridgeWebFs extends WebFs {
	writeIfAbsent(
		path: string,
		data: string | Uint8Array,
	): Promise<{ created: boolean; etag: string | null }>;
}

const CANONICAL_AX_JSON_PATHS = new Set<string>([
	".ax/work-ledger.json",
	".ax/schedule.json",
	"naia-adk/.ax/work-ledger.json",
	"naia-adk/.ax/schedule.json",
]);

function isCanonicalAxPath(norm: string): boolean {
	return CANONICAL_AX_JSON_PATHS.has(norm);
}

function normalizeEtagHeader(raw: string | null | undefined): string | null {
	if (typeof raw !== "string") return null;
	let token = raw.trim();
	if (!token) return null;
	if (token.startsWith("W/") || token.startsWith("w/")) {
		token = token.slice(2).trim();
	}
	if (token.length >= 2 && token.startsWith('"') && token.endsWith('"')) {
		token = token.slice(1, -1).trim();
	}
	return token.length > 0 ? token : null;
}

async function parseOptionalJson(res: Response): Promise<Record<string, unknown> | null> {
	try {
		const parsed: unknown = await res.json();
		if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
			return parsed as Record<string, unknown>;
		}
		return null;
	} catch {
		return null;
	}
}

/**
 * WebFs implementation backed by a paired local `naia-bridge` server (`/v1/fs/*`).
 * Replaces the 10GB browser OPFS sandbox with the user's local PC workspace folder.
 */
export function createLocalBridgeWebFs(
	opts: LocalBridgeWebFsOptions = {},
): LocalBridgeWebFs {
	const getBaseUrl = () =>
		(opts.baseUrl ? opts.baseUrl() : loadLocalBridgeConfig().baseUrl).replace(
			/\/+$/,
			"",
		);
	const getToken = () =>
		opts.getToken ? opts.getToken() : getLocalBridgeToken();
	const fetchFn = opts.fetchImpl ?? fetch;
	const lastSeenEtag = new Map<string, string>();

	function recordCanonicalEtag(
		norm: string,
		etag: string | null,
		fallbackSha?: string | null,
		found?: boolean,
	): void {
		if (!isCanonicalAxPath(norm)) return;
		if (etag) {
			lastSeenEtag.set(norm, etag);
		} else if (typeof fallbackSha === "string" && fallbackSha.length > 0) {
			lastSeenEtag.set(norm, fallbackSha);
		} else if (found === false) {
			lastSeenEtag.set(norm, "absent");
		}
	}

	async function callBridge<T>(
		pathname: string,
		init?: {
			method?: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
			headers?: Record<string, string>;
			body?: Record<string, unknown>;
			allowStatuses?: number[];
		},
	): Promise<{ status: number; data: T; etag: string | null }> {
		const token = getToken();
		if (!token) {
			throw new Error("local_bridge_unpaired");
		}
		const effectiveFetch = resolveBridgeFetch(fetchFn, { token });
		const headers: Record<string, string> = {
			Authorization: `Bearer ${token}`,
			...(init?.headers ?? {}),
		};
		if (init?.body && !headers["Content-Type"]) {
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
			method !== "GET"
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
		const etag = normalizeEtagHeader(res.headers.get("etag"));
		if (res.status === 202) {
			throw new Error("local_bridge_fs_approval_required");
		}
		if (init?.allowStatuses?.includes(res.status)) {
			const data = ((await parseOptionalJson(res)) ?? {}) as T;
			return { status: res.status, data, etag };
		}
		if (res.status === 409) {
			const errJson = await parseOptionalJson(res);
			const current =
				(typeof errJson?.currentSha256 === "string" ? errJson.currentSha256 : null) ??
				(etag && etag !== "absent" ? etag : null);
			throw new BridgeConflictError("local_bridge_fs_http_409", current);
		}
		if (res.status === 412) {
			const errJson = await parseOptionalJson(res);
			const current =
				(typeof errJson?.currentSha256 === "string" ? errJson.currentSha256 : null) ??
				(etag && etag !== "absent" ? etag : null);
			throw new BridgePreconditionFailedError("local_bridge_fs_http_412", current);
		}
		if (!res.ok) {
			throw new Error(`local_bridge_fs_http_${res.status}`);
		}
		return {
			status: res.status,
			data: (await res.json()) as T,
			etag,
		};
	}

	async function writeRawBridge(
		norm: string,
		bytes: Uint8Array<ArrayBuffer>,
		options?: {
			method?: "POST" | "PUT";
			headers?: Record<string, string>;
			allowStatuses?: number[];
		},
	): Promise<{ status: number; data: Record<string, unknown> | null; etag: string | null }> {
		const token = getToken();
		if (!token) {
			throw new Error("local_bridge_unpaired");
		}
		const effectiveFetch = resolveBridgeFetch(fetchFn, { token });
		const res = await fetchWithLocalBridgeApproval(
			`${getBaseUrl()}/v1/fs/write?path=${encodeURIComponent(norm)}`,
			{
				method: options?.method ?? "POST",
				headers: {
					Authorization: `Bearer ${token}`,
					"Content-Type": "application/octet-stream",
					...(options?.headers ?? {}),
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
		const etag = normalizeEtagHeader(res.headers.get("etag"));
		if (res.status === 202) {
			throw new Error("local_bridge_fs_approval_required");
		}
		if (options?.allowStatuses?.includes(res.status)) {
			const data = await parseOptionalJson(res);
			return { status: res.status, data, etag };
		}
		if (res.status === 409) {
			const errJson = await parseOptionalJson(res);
			const current =
				(typeof errJson?.currentSha256 === "string" ? errJson.currentSha256 : null) ??
				(etag && etag !== "absent" ? etag : null);
			throw new BridgeConflictError("local_bridge_fs_http_409", current);
		}
		if (res.status === 412) {
			const errJson = await parseOptionalJson(res);
			const current =
				(typeof errJson?.currentSha256 === "string" ? errJson.currentSha256 : null) ??
				(etag && etag !== "absent" ? etag : null);
			throw new BridgePreconditionFailedError("local_bridge_fs_http_412", current);
		}
		if (!res.ok) {
			throw new Error(`local_bridge_fs_http_${res.status}`);
		}
		const data = await parseOptionalJson(res);
		return { status: res.status, data, etag };
	}

	return {
		async readText(path: string): Promise<string | null> {
			const norm = normBridgeFilePath(path);
			const res = await callBridge<{
				found: boolean;
				dataBase64?: string;
				sha256?: string | null;
			}>(`/v1/fs/read?path=${encodeURIComponent(norm)}`);
			recordCanonicalEtag(norm, res.etag, res.data.sha256, res.data.found);
			if (!res.data.found || typeof res.data.dataBase64 !== "string") return null;
			return new TextDecoder().decode(base64ToBytes(res.data.dataBase64));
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
			const etag = normalizeEtagHeader(rawRes.headers.get("etag"));
			if (rawRes.status === 404) {
				recordCanonicalEtag(norm, etag, null, false);
				return null;
			}
			if (rawRes.ok) {
				const contentType = rawRes.headers.get("content-type") ?? "";
				if (contentType.includes("application/octet-stream")) {
					recordCanonicalEtag(norm, etag);
					return new Uint8Array(await rawRes.arrayBuffer());
				}
				const json = (await rawRes.json()) as {
					found: boolean;
					dataBase64?: string;
					sha256?: string | null;
				};
				recordCanonicalEtag(norm, etag, json.sha256, json.found);
				if (!json.found || typeof json.dataBase64 !== "string") return null;
				return base64ToBytes(json.dataBase64);
			}
			throw new Error(`local_bridge_fs_http_${rawRes.status}`);
		},

		async writeBytes(path: string, data: string | Uint8Array): Promise<void> {
			const norm = normBridgeFilePath(path);
			const bytes = toCleanUint8Array(
				typeof data === "string" ? new TextEncoder().encode(data) : data,
			);
			if (resolveTransportMode() === "relay" && bytes.byteLength > RELAY_MAX_RAW_BYTES) {
				throw new Error("local_bridge_relay_file_too_large");
			}
			if (isCanonicalAxPath(norm)) {
				let observed = lastSeenEtag.get(norm);
				if (!observed) {
					const probe = await callBridge<{
						found: boolean;
						dataBase64?: string;
						sha256?: string | null;
					}>(`/v1/fs/read?path=${encodeURIComponent(norm)}`);
					recordCanonicalEtag(norm, probe.etag, probe.data.sha256, probe.data.found);
					observed =
						lastSeenEtag.get(norm) ??
						(probe.data.found === false ? "absent" : undefined);
				}
				if (observed) {
					const condHeaders: Record<string, string> =
						observed === "absent"
							? { "If-None-Match": "*" }
							: { "If-Match": `"${observed}"` };
					if (bytes.byteLength > RAW_THRESHOLD_BYTES) {
						const rawRes = await writeRawBridge(norm, bytes, {
							method: "PUT",
							headers: condHeaders,
						});
						const nextSha =
							typeof rawRes.data?.sha256 === "string" ? rawRes.data.sha256 : null;
						recordCanonicalEtag(norm, rawRes.etag, nextSha, true);
						return;
					}
					const condBody: Record<string, unknown> =
						observed === "absent"
							? {
									path: norm,
									dataBase64: bytesToBase64(bytes),
									ifNoneMatch: "*",
								}
							: {
									path: norm,
									dataBase64: bytesToBase64(bytes),
									expectedSha256: observed,
								};
					const writeRes = await callBridge<{ ok: boolean; sha256?: string }>(
						"/v1/fs/write",
						{
							method: "PUT",
							headers: condHeaders,
							body: condBody,
						},
					);
					recordCanonicalEtag(norm, writeRes.etag, writeRes.data.sha256, true);
					return;
				}
			}
			if (bytes.byteLength > RAW_THRESHOLD_BYTES) {
				await writeRawBridge(norm, bytes, { method: "POST" });
				return;
			}
			await callBridge<{ ok: boolean }>("/v1/fs/write", {
				method: "POST",
				body: { path: norm, dataBase64: bytesToBase64(bytes) },
			});
		},

		async writeIfAbsent(
			path: string,
			data: string | Uint8Array,
		): Promise<{ created: boolean; etag: string | null }> {
			const norm = normBridgeFilePath(path);
			const bytes = toCleanUint8Array(
				typeof data === "string" ? new TextEncoder().encode(data) : data,
			);
			if (resolveTransportMode() === "relay" && bytes.byteLength > RELAY_MAX_RAW_BYTES) {
				throw new Error("local_bridge_relay_file_too_large");
			}
			if (bytes.byteLength > RAW_THRESHOLD_BYTES) {
				const rawRes = await writeRawBridge(norm, bytes, {
					method: "PUT",
					headers: { "If-None-Match": "*" },
					allowStatuses: [412],
				});
				if (rawRes.status === 412) {
					const current =
						rawRes.etag ??
						(typeof rawRes.data?.currentSha256 === "string"
							? rawRes.data.currentSha256
							: null);
					recordCanonicalEtag(norm, current);
					return { created: false, etag: current };
				}
				const createdEtag =
					rawRes.etag ??
					(typeof rawRes.data?.sha256 === "string" ? rawRes.data.sha256 : null);
				recordCanonicalEtag(norm, createdEtag);
				return { created: true, etag: createdEtag };
			}
			const res = await callBridge<{
				ok?: boolean;
				created?: boolean;
				sha256?: string | null;
				currentSha256?: string | null;
			}>("/v1/fs/write", {
				method: "PUT",
				headers: { "If-None-Match": "*" },
				body: {
					path: norm,
					dataBase64: bytesToBase64(bytes),
					ifNoneMatch: "*",
				},
				allowStatuses: [412],
			});
			if (res.status === 412) {
				const current =
					res.etag ??
					(typeof res.data?.currentSha256 === "string"
						? res.data.currentSha256
						: null);
				recordCanonicalEtag(norm, current);
				return { created: false, etag: current };
			}
			const createdEtag =
				res.etag ??
				(typeof res.data?.sha256 === "string" ? res.data.sha256 : null);
			recordCanonicalEtag(norm, createdEtag);
			return { created: true, etag: createdEtag };
		},

		async exists(path: string): Promise<boolean> {
			const norm = normBridgeDirPath(path);
			const res = await callBridge<{ exists: boolean }>(
				`/v1/fs/exists?path=${encodeURIComponent(norm)}`,
			);
			return res.data.exists === true;
		},

		async ensureDir(path: string): Promise<void> {
			const norm = normBridgeDirPath(path);
			await callBridge<{ ok: boolean }>("/v1/fs/mkdir", {
				method: "POST",
				body: { path: norm },
			});
		},

		async listEntries(path: string): Promise<string[]> {
			const norm = normBridgeDirPath(path);
			const res = await callBridge<{ entries?: string[]; items?: Array<{ name: string; kind: "file" | "directory" }> }>(
				`/v1/fs/list?path=${encodeURIComponent(norm)}`,
			);
			return Array.isArray(res.data.entries) ? res.data.entries : [];
		},

		async listItems(path: string): Promise<Array<{ name: string; kind: "file" | "directory" }>> {
			const norm = normBridgeDirPath(path);
			const res = await callBridge<{ items?: Array<{ name: string; kind: "file" | "directory" }> }>(
				`/v1/fs/list?path=${encodeURIComponent(norm)}`,
			);
			return Array.isArray(res.data.items) ? res.data.items : [];
		},

		async removeFile(path: string): Promise<void> {
			const norm = normBridgeFilePath(path);
			await callBridge<{ ok: boolean }>("/v1/fs/remove-file", {
				method: "POST",
				body: { path: norm },
			});
			if (isCanonicalAxPath(norm)) {
				lastSeenEtag.set(norm, "absent");
			}
		},

		async removeDir(path: string): Promise<void> {
			const norm = normBridgeFilePath(path);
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
