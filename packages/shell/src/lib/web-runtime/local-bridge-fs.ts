import {
	type LocalBridgeApprovalHandler,
	createDefaultBridgeApprovalHandler,
	fetchWithLocalBridgeApproval,
	getLocalBridgeTargetKey,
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
export const RELAY_CHUNK_BYTES = 8 * 1024 * 1024;
export const MAX_BRIDGE_RAW_BYTES = 260 * 1024 * 1024;
const RAW_THRESHOLD_BYTES = 1 * 1024 * 1024;
const CANONICAL_AX_JSON_RE = /(?:^|\/)\.ax\/(?:schedule|work-ledger)\.json$/i;
const SHA256_HEX_RE = /^[a-f0-9]{64}$/i;

export function isCanonicalAxJsonRelPath(norm: string): boolean {
	return CANONICAL_AX_JSON_RE.test(norm);
}

function extractSha256Token(raw: unknown): string | null {
	if (typeof raw !== "string") return null;
	const cleaned = raw
		.trim()
		.replace(/^W\//i, "")
		.replace(/^"+|"+$/g, "")
		.trim()
		.toLowerCase();
	return SHA256_HEX_RE.test(cleaned) ? cleaned : null;
}

function isAbsentEtag(raw: unknown): boolean {
	if (typeof raw !== "string") return false;
	const cleaned = raw
		.trim()
		.replace(/^W\//i, "")
		.replace(/^"+|"+$/g, "")
		.trim()
		.toLowerCase();
	return cleaned === "absent";
}

function generateChunkUploadId(): string {
	if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
		return crypto.randomUUID();
	}
	return `up_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 12)}`;
}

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
	const getToken = () => {
		if (opts.getToken) return opts.getToken();
		const cfg = loadLocalBridgeConfig();
		const effectiveCfg = opts.baseUrl ? { ...cfg, baseUrl: opts.baseUrl() } : cfg;
		return getLocalBridgeToken(getLocalBridgeTargetKey(effectiveCfg));
	};
	const fetchFn = opts.fetchImpl ?? fetch;
	const knownShaByPath = new Map<string, string | null>();

	async function probeCanonicalSha(norm: string): Promise<string | null> {
		const token = getToken();
		if (!token) {
			throw new Error("local_bridge_unpaired");
		}
		const effectiveFetch = resolveBridgeFetch(fetchFn, { token });
		const res = await effectiveFetch(
			`${getBaseUrl()}/v1/fs/read?path=${encodeURIComponent(norm)}`,
			{ headers: { Authorization: `Bearer ${token}` } },
		);
		if (res.status === 404) {
			knownShaByPath.set(norm, null);
			return null;
		}
		if (!res.ok) {
			throw new Error(`local_bridge_fs_http_${res.status}`);
		}
		const etagHeader = res.headers.get("etag");
		let sha: string | null = null;
		try {
			const json = (await res.json()) as { found?: boolean; sha256?: string };
			if (json.found === false) {
				knownShaByPath.set(norm, null);
				return null;
			}
			sha = extractSha256Token(json.sha256) ?? extractSha256Token(etagHeader);
		} catch {
			sha = isAbsentEtag(etagHeader) ? null : extractSha256Token(etagHeader);
		}
		knownShaByPath.set(norm, sha);
		return sha;
	}

	function recordCanonicalReadResponse(
		norm: string,
		etagHeader: string | null,
		json?: { found?: boolean; sha256?: string },
	): void {
		if (!isCanonicalAxJsonRelPath(norm)) return;
		if (json && json.found === false) {
			knownShaByPath.set(norm, null);
			return;
		}
		const sha =
			extractSha256Token(json?.sha256) ?? extractSha256Token(etagHeader);
		if (sha) {
			knownShaByPath.set(norm, sha);
		} else if (isAbsentEtag(etagHeader)) {
			knownShaByPath.set(norm, null);
		}
	}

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

	async function readBytesChunked(
		norm: string,
		token: string,
		effectiveFetch: typeof fetch,
	): Promise<Uint8Array | null> {
		const firstRes = await effectiveFetch(
			`${getBaseUrl()}/v1/fs/read?path=${encodeURIComponent(norm)}&format=raw&offset=0&length=${RELAY_CHUNK_BYTES}`,
			{ headers: { Authorization: `Bearer ${token}` } },
		);
		if (firstRes.status === 404) {
			if (isCanonicalAxJsonRelPath(norm)) knownShaByPath.set(norm, null);
			return null;
		}
		if (!firstRes.ok) {
			throw new Error(`local_bridge_fs_http_${firstRes.status}`);
		}
		const contentType = firstRes.headers.get("content-type") ?? "";
		if (!contentType.includes("application/octet-stream")) {
			const json = (await firstRes.json()) as { found: boolean; dataBase64?: string; sha256?: string };
			recordCanonicalReadResponse(norm, firstRes.headers.get("etag"), json);
			if (!json.found || typeof json.dataBase64 !== "string") return null;
			return base64ToBytes(json.dataBase64);
		}
		recordCanonicalReadResponse(norm, firstRes.headers.get("etag"));
		const first = new Uint8Array(await firstRes.arrayBuffer());
		const fileSizeHeader = firstRes.headers.get("x-naia-file-size");
		const totalSize =
			fileSizeHeader !== null && /^\d+$/.test(fileSizeHeader.trim())
				? Number(fileSizeHeader.trim())
				: Number.NaN;
		if (!Number.isFinite(totalSize)) {
			return first;
		}
		if (totalSize > MAX_BRIDGE_RAW_BYTES) {
			throw new Error("local_bridge_file_too_large");
		}
		if (first.byteLength >= totalSize) {
			return first;
		}
		const out = new Uint8Array(totalSize);
		out.set(first, 0);
		let offset = first.byteLength;
		while (offset < totalSize) {
			const sliceLen = Math.min(RELAY_CHUNK_BYTES, totalSize - offset);
			const sliceRes = await effectiveFetch(
				`${getBaseUrl()}/v1/fs/read?path=${encodeURIComponent(norm)}&format=raw&offset=${offset}&length=${sliceLen}`,
				{ headers: { Authorization: `Bearer ${token}` } },
			);
			if (sliceRes.status === 404) return null;
			if (!sliceRes.ok) {
				throw new Error(`local_bridge_fs_http_${sliceRes.status}`);
			}
			const chunk = new Uint8Array(await sliceRes.arrayBuffer());
			if (chunk.byteLength === 0) {
				throw new Error("local_bridge_fs_incomplete_read");
			}
			const copyLen = Math.min(chunk.byteLength, totalSize - offset);
			out.set(chunk.subarray(0, copyLen), offset);
			offset += copyLen;
		}
		return out;
	}

	return {
		async readTextWithSha(
			path: string,
		): Promise<{ text: string | null; sha256: string | null }> {
			const norm = normBridgeFilePath(path);
			const res = await callBridge<{
				found: boolean;
				dataBase64?: string;
				sha256?: string;
			}>(`/v1/fs/read?path=${encodeURIComponent(norm)}`);
			if (!res.found) {
				if (isCanonicalAxJsonRelPath(norm)) {
					knownShaByPath.set(norm, null);
				}
				return { text: null, sha256: null };
			}
			const sha = extractSha256Token(res.sha256);
			if (isCanonicalAxJsonRelPath(norm) && sha) {
				knownShaByPath.set(norm, sha);
			}
			const text =
				typeof res.dataBase64 === "string"
					? new TextDecoder().decode(base64ToBytes(res.dataBase64))
					: null;
			return { text, sha256: sha };
		},

		async readText(path: string): Promise<string | null> {
			const norm = normBridgeFilePath(path);
			const res = await callBridge<{
				found: boolean;
				dataBase64?: string;
				sha256?: string;
			}>(`/v1/fs/read?path=${encodeURIComponent(norm)}`);
			if (isCanonicalAxJsonRelPath(norm)) {
				if (res.found) {
					const sha = extractSha256Token(res.sha256);
					if (sha) knownShaByPath.set(norm, sha);
				} else {
					knownShaByPath.set(norm, null);
				}
			}
			if (!res.found || typeof res.dataBase64 !== "string") return null;
			return new TextDecoder().decode(base64ToBytes(res.dataBase64));
		},

		async readBytes(path: string): Promise<Uint8Array | null> {
			const norm = normBridgeFilePath(path);
			const token = getToken();
			if (!token) {
				throw new Error("local_bridge_unpaired");
			}
			const effectiveFetch = resolveBridgeFetch(fetchFn, { token });
			if (resolveTransportMode() === "relay") {
				return readBytesChunked(norm, token, effectiveFetch);
			}
			const rawRes = await effectiveFetch(
				`${getBaseUrl()}/v1/fs/read?path=${encodeURIComponent(norm)}&format=raw`,
				{ headers: { Authorization: `Bearer ${token}` } },
			);
			if (rawRes.status === 404) {
				if (isCanonicalAxJsonRelPath(norm)) knownShaByPath.set(norm, null);
				return null;
			}
			if (rawRes.status === 413) {
				return readBytesChunked(norm, token, effectiveFetch);
			}
			if (rawRes.ok) {
				const contentType = rawRes.headers.get("content-type") ?? "";
				if (contentType.includes("application/octet-stream")) {
					recordCanonicalReadResponse(norm, rawRes.headers.get("etag"));
					return new Uint8Array(await rawRes.arrayBuffer());
				}
				const json = (await rawRes.json()) as {
					found: boolean;
					dataBase64?: string;
					sha256?: string;
				};
				recordCanonicalReadResponse(norm, rawRes.headers.get("etag"), json);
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
			const isCanonicalAx = isCanonicalAxJsonRelPath(norm);

			if (isCanonicalAx) {
				const token = getToken();
				if (!token) {
					throw new Error("local_bridge_unpaired");
				}
				const effectiveFetch = resolveBridgeFetch(fetchFn, { token });
				const approvalHandler =
					opts.onApprovalRequired ??
					createDefaultBridgeApprovalHandler({
						baseUrl: getBaseUrl(),
						token,
						fetchImpl: effectiveFetch,
					});
				const hasExplicitExpectedSha = Boolean(
					options &&
						Object.prototype.hasOwnProperty.call(options, "expectedSha256") &&
						options.expectedSha256 !== undefined,
				);
				let expectedSha: string | null;
				if (hasExplicitExpectedSha) {
					const explicit = options?.expectedSha256;
					expectedSha =
						explicit === null
							? null
							: (extractSha256Token(explicit) ?? explicit ?? null);
				} else {
					if (!knownShaByPath.has(norm)) {
						await probeCanonicalSha(norm);
					}
					expectedSha = knownShaByPath.get(norm) ?? null;
				}
				const useRaw = bytes.byteLength > RAW_THRESHOLD_BYTES;
				const headers: Record<string, string> = {
					Authorization: `Bearer ${token}`,
					"Content-Type": useRaw
						? "application/octet-stream"
						: "application/json",
					...(userInitiated ? { "X-Naia-User-Action": "1" } : {}),
				};
				let url: string;
				let body: BodyInit;
				if (useRaw) {
					url = `${getBaseUrl()}/v1/fs/write?path=${encodeURIComponent(norm)}`;
					if (expectedSha === null) {
						headers["If-None-Match"] = "*";
					} else {
						headers["If-Match"] = `"${expectedSha}"`;
					}
					body = bytes;
				} else {
					url = `${getBaseUrl()}/v1/fs/write`;
					body = JSON.stringify({
						path: norm,
						dataBase64: bytesToBase64(bytes),
						...(expectedSha === null
							? { ifNoneMatch: "*" }
							: { expectedSha256: expectedSha }),
					});
				}

				const res = await fetchWithLocalBridgeApproval(
					url,
					{ method: "POST", headers, body },
					{
						fetchImpl: effectiveFetch,
						onApprovalRequired: approvalHandler,
					},
				);
				if (res.status === 202) {
					throw new Error("local_bridge_fs_approval_required");
				}

				let parsedJson: Record<string, unknown> | null = null;
				try {
					const rawJson = await res.json();
					if (rawJson && typeof rawJson === "object") {
						parsedJson = rawJson as Record<string, unknown>;
					}
				} catch {
					parsedJson = null;
				}

				if (res.ok) {
					const nextSha =
						extractSha256Token(parsedJson?.sha256) ??
						extractSha256Token(res.headers.get("etag"));
					if (nextSha) {
						knownShaByPath.set(norm, nextSha);
					}
					return;
				}

				if (res.status === 409 || res.status === 412) {
					const etagHeader = res.headers.get("etag");
					if (
						parsedJson &&
						Object.prototype.hasOwnProperty.call(parsedJson, "currentSha256")
					) {
						const cur = parsedJson.currentSha256;
						if (cur === null) {
							knownShaByPath.set(norm, null);
						} else {
							const curSha = extractSha256Token(cur);
							if (curSha) {
								knownShaByPath.set(norm, curSha);
							} else {
								knownShaByPath.delete(norm);
							}
						}
					} else if (isAbsentEtag(etagHeader)) {
						knownShaByPath.set(norm, null);
					} else {
						const etagSha = extractSha256Token(etagHeader);
						if (etagSha) {
							knownShaByPath.set(norm, etagSha);
						} else {
							knownShaByPath.delete(norm);
						}
					}
					const err = new Error(`local_bridge_fs_http_${res.status}`) as Error & {
						code?: string;
						status?: number;
					};
					err.code = "local_bridge_fs_cas_conflict";
					err.status = res.status;
					throw err;
				}

				knownShaByPath.delete(norm);
				throw new Error(`local_bridge_fs_http_${res.status}`);
			}

			if (resolveTransportMode() === "relay" && bytes.byteLength > RELAY_CHUNK_BYTES) {
				if (bytes.byteLength > MAX_BRIDGE_RAW_BYTES) {
					throw new Error("local_bridge_relay_file_too_large");
				}
				const token = getToken();
				if (!token) {
					throw new Error("local_bridge_unpaired");
				}
				const effectiveFetch = resolveBridgeFetch(fetchFn, { token });
				const uploadId = generateChunkUploadId();
				const approvalHandler =
					opts.onApprovalRequired ??
					createDefaultBridgeApprovalHandler({
						baseUrl: getBaseUrl(),
						token,
						fetchImpl: effectiveFetch,
					});
				for (let offset = 0; offset < bytes.byteLength; offset += RELAY_CHUNK_BYTES) {
					const end = Math.min(offset + RELAY_CHUNK_BYTES, bytes.byteLength);
					const isFinal = end >= bytes.byteLength;
					const chunk = toCleanUint8Array(bytes.subarray(offset, end));
					const res = await fetchWithLocalBridgeApproval(
						`${getBaseUrl()}/v1/fs/write-chunk?path=${encodeURIComponent(norm)}&uploadId=${encodeURIComponent(uploadId)}&offset=${offset}&final=${isFinal ? "1" : "0"}`,
						{
							method: "POST",
							headers: {
								Authorization: `Bearer ${token}`,
								"Content-Type": "application/octet-stream",
								...(userInitiated ? { "X-Naia-User-Action": "1" } : {}),
							},
							body: chunk,
						},
						{
							fetchImpl: effectiveFetch,
							onApprovalRequired: approvalHandler,
						},
					);
					if (res.status === 202) {
						throw new Error("local_bridge_fs_approval_required");
					}
					if (
						offset === 0 &&
						(res.status === 404 || res.status === 405 || res.status === 413)
					) {
						throw new Error("local_bridge_relay_file_too_large");
					}
					if (!res.ok) {
						throw new Error(`local_bridge_fs_http_${res.status}`);
					}
					let ack: Record<string, unknown> | null = null;
					try {
						const parsed = await res.json();
						if (parsed && typeof parsed === "object") {
							ack = parsed as Record<string, unknown>;
						}
					} catch {
						ack = null;
					}
					if (!isFinal) {
						if (
							!ack ||
							ack.ok !== true ||
							ack.uploadId !== uploadId ||
							ack.offset !== offset + chunk.byteLength
						) {
							throw new Error(
								offset === 0
									? "local_bridge_relay_file_too_large"
									: "local_bridge_fs_chunk_ack_invalid",
							);
						}
					} else if (
						!ack ||
						ack.ok !== true ||
						ack.bytes !== bytes.byteLength
					) {
						throw new Error("local_bridge_fs_chunk_ack_invalid");
					}
				}
				return;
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
			if (isCanonicalAxJsonRelPath(norm)) {
				knownShaByPath.set(norm, null);
			}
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
