import {
	AuthExpiredError,
	type CloudDriveAdapter,
	type RemoteFileEntry,
	type UploadFileOptions,
} from "./types";

export const ONEDRIVE_SIMPLE_UPLOAD_LIMIT = 4 * 1024 * 1024; // 4 MiB
export const ONEDRIVE_CHUNK_SIZE = 3_276_800; // 3.2 MiB (multiple of 320 KiB)

const GRAPH_BASE = "https://graph.microsoft.com/v1.0/me/drive";

export interface OneDriveAdapterOptions {
	getAccessToken: () => Promise<string> | string;
	rootSubfolder?: string;
	fetchImpl?: typeof fetch;
	maxRetries?: number;
	baseDelayMs?: number;
	chunkSize?: number;
	sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
}

function defaultSleep(ms: number, signal?: AbortSignal): Promise<void> {
	return new Promise((resolve, reject) => {
		if (signal?.aborted) {
			reject(new DOMException("Aborted", "AbortError"));
			return;
		}
		const timer = setTimeout(() => {
			signal?.removeEventListener("abort", onAbort);
			resolve();
		}, ms);
		const onAbort = () => {
			clearTimeout(timer);
			reject(new DOMException("Aborted", "AbortError"));
		};
		signal?.addEventListener("abort", onAbort, { once: true });
	});
}

function encodeGraphPath(path: string): string {
	return path
		.split("/")
		.filter(Boolean)
		.map((seg) => encodeURIComponent(seg))
		.join("/");
}

function toArrayBuffer(data: Uint8Array): ArrayBuffer {
	if (
		data.byteOffset === 0 &&
		data.byteLength === data.buffer.byteLength &&
		data.buffer instanceof ArrayBuffer
	) {
		return data.buffer;
	}
	const copy = new Uint8Array(data.byteLength);
	copy.set(data);
	return copy.buffer;
}

interface GraphDriveItem {
	id: string;
	name: string;
	size?: number;
	eTag?: string;
	lastModifiedDateTime?: string;
	folder?: { childCount?: number };
	file?: {
		mimeType?: string;
		hashes?: {
			sha256Hash?: string;
		};
	};
}

export function createOneDriveAdapter(
	options: OneDriveAdapterOptions,
): CloudDriveAdapter {
	const fetchImpl = options.fetchImpl ?? fetch;
	const rootSubfolder = (options.rootSubfolder ?? "NaiaADK").replace(
		/^\/+|\/+$/g,
		"",
	);
	const maxRetries = options.maxRetries ?? 4;
	const baseDelayMs = options.baseDelayMs ?? 300;
	const chunkSize = options.chunkSize ?? ONEDRIVE_CHUNK_SIZE;
	const sleepFn = options.sleep ?? defaultSleep;

	async function authorizedFetch(
		url: string,
		init: RequestInit = {},
		signal?: AbortSignal,
		includeAuth = true,
	): Promise<Response> {
		let attempt = 0;
		while (true) {
			if (signal?.aborted) {
				throw new DOMException("Aborted", "AbortError");
			}
			const headers = new Headers(init.headers);
			if (includeAuth) {
				const token = await options.getAccessToken();
				headers.set("Authorization", `Bearer ${token}`);
			}

			const res = await fetchImpl(url, {
				...init,
				headers,
				signal,
			});

			if (res.status === 401) {
				throw new AuthExpiredError("onedrive");
			}

			if (
				(res.status === 429 || (res.status >= 500 && res.status <= 599)) &&
				attempt < maxRetries
			) {
				const retryAfter = res.headers.get("Retry-After");
				const parsedRetry = retryAfter ? Number.parseInt(retryAfter, 10) : Number.NaN;
				const delay =
					Number.isFinite(parsedRetry) && parsedRetry > 0
						? parsedRetry * 1000
						: baseDelayMs * 2 ** attempt;
				attempt++;
				await sleepFn(delay, signal);
				continue;
			}

			return res;
		}
	}

	async function listChildrenByUrl(
		initialUrl: string,
		prefix: string,
		out: RemoteFileEntry[],
		signal?: AbortSignal,
	): Promise<void> {
		let nextUrl: string | undefined = initialUrl;
		while (nextUrl) {
			const res = await authorizedFetch(nextUrl, { method: "GET" }, signal);
			if (res.status === 404) {
				return;
			}
			if (!res.ok) {
				throw new Error(`OneDrive list failed (${res.status})`);
			}
			const json = (await res.json()) as {
				value?: GraphDriveItem[];
				"@odata.nextLink"?: string;
			};
			for (const item of json.value ?? []) {
				const relPath = prefix ? `${prefix}/${item.name}` : item.name;
				if (item.folder) {
					await listChildrenByUrl(
						`${GRAPH_BASE}/items/${encodeURIComponent(item.id)}/children`,
						relPath,
						out,
						signal,
					);
				} else {
					out.push({
						id: item.id,
						path: relPath,
						size: item.size ?? 0,
						modifiedTime:
							item.lastModifiedDateTime ?? new Date(0).toISOString(),
						etag: item.eTag,
						sha256: item.file?.hashes?.sha256Hash?.toLowerCase(),
						mimeType: item.file?.mimeType,
					});
				}
			}
			nextUrl = json["@odata.nextLink"];
		}
	}

	async function listFiles(signal?: AbortSignal): Promise<RemoteFileEntry[]> {
		const out: RemoteFileEntry[] = [];
		const rootUrl = rootSubfolder
			? `${GRAPH_BASE}/special/approot:/${encodeGraphPath(rootSubfolder)}:/children`
			: `${GRAPH_BASE}/special/approot/children`;
		await listChildrenByUrl(rootUrl, "", out, signal);
		return out;
	}

	async function downloadFile(
		remoteId: string,
		signal?: AbortSignal,
	): Promise<Uint8Array> {
		const res = await authorizedFetch(
			`${GRAPH_BASE}/items/${encodeURIComponent(remoteId)}/content`,
			{ method: "GET" },
			signal,
		);
		if (!res.ok) {
			throw new Error(`OneDrive download failed (${res.status})`);
		}
		return new Uint8Array(await res.arrayBuffer());
	}

	async function uploadFile(
		path: string,
		data: Uint8Array,
		uploadOptions?: UploadFileOptions,
	): Promise<RemoteFileEntry> {
		const signal = uploadOptions?.signal;
		const fullPath = rootSubfolder ? `${rootSubfolder}/${path}` : path;
		const encodedFullPath = encodeGraphPath(fullPath);

		if (data.byteLength <= ONEDRIVE_SIMPLE_UPLOAD_LIMIT) {
			const res = await authorizedFetch(
				`${GRAPH_BASE}/special/approot:/${encodedFullPath}:/content`,
				{
					method: "PUT",
					headers: { "Content-Type": "application/octet-stream" },
					body: toArrayBuffer(data),
				},
				signal,
			);
			if (!res.ok) {
				throw new Error(`OneDrive simple upload failed (${res.status})`);
			}
			const item = (await res.json()) as GraphDriveItem;
			return {
				id: item.id,
				path,
				size: item.size ?? data.byteLength,
				modifiedTime: item.lastModifiedDateTime ?? new Date().toISOString(),
				etag: item.eTag,
				sha256:
					item.file?.hashes?.sha256Hash?.toLowerCase() ?? uploadOptions?.sha256,
			};
		}

		// > 4 MiB: Upload session with chunked PUTs
		const sessionRes = await authorizedFetch(
			`${GRAPH_BASE}/special/approot:/${encodedFullPath}:/createUploadSession`,
			{
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({
					item: { "@microsoft.graph.conflictBehavior": "replace" },
				}),
			},
			signal,
		);
		if (!sessionRes.ok) {
			throw new Error(
				`OneDrive createUploadSession failed (${sessionRes.status})`,
			);
		}
		const sessionJson = (await sessionRes.json()) as { uploadUrl?: string };
		if (!sessionJson.uploadUrl) {
			throw new Error("OneDrive createUploadSession missing uploadUrl");
		}

		const total = data.byteLength;
		let offset = 0;
		let finalItem: GraphDriveItem | null = null;
		while (offset < total) {
			const end = Math.min(offset + chunkSize, total);
			const chunk = data.subarray(offset, end);
			const putRes = await authorizedFetch(
				sessionJson.uploadUrl,
				{
					method: "PUT",
					headers: {
						"Content-Length": String(chunk.byteLength),
						"Content-Range": `bytes ${offset}-${end - 1}/${total}`,
					},
					body: toArrayBuffer(chunk),
				},
				signal,
				false,
			);
			if (!putRes.ok && putRes.status !== 202) {
				throw new Error(`OneDrive chunk upload failed (${putRes.status})`);
			}
			if (putRes.status === 200 || putRes.status === 201) {
				finalItem = (await putRes.json()) as GraphDriveItem;
			}
			offset = end;
		}

		if (!finalItem) {
			throw new Error("OneDrive upload session did not return final DriveItem");
		}
		return {
			id: finalItem.id,
			path,
			size: finalItem.size ?? total,
			modifiedTime: finalItem.lastModifiedDateTime ?? new Date().toISOString(),
			etag: finalItem.eTag,
			sha256:
				finalItem.file?.hashes?.sha256Hash?.toLowerCase() ??
				uploadOptions?.sha256,
		};
	}

	async function deleteFile(
		remoteId: string,
		signal?: AbortSignal,
	): Promise<void> {
		const res = await authorizedFetch(
			`${GRAPH_BASE}/items/${encodeURIComponent(remoteId)}`,
			{ method: "DELETE" },
			signal,
		);
		if (!res.ok && res.status !== 404) {
			throw new Error(`OneDrive delete failed (${res.status})`);
		}
	}

	async function ensureFolder(
		relativeFolderPath: string,
		signal?: AbortSignal,
	): Promise<string> {
		const normalized = relativeFolderPath.replace(/^\/+|\/+$/g, "");
		const fullPath = rootSubfolder
			? normalized
				? `${rootSubfolder}/${normalized}`
				: rootSubfolder
			: normalized;
		if (!fullPath) return "approot";

		const res = await authorizedFetch(
			`${GRAPH_BASE}/special/approot:/${encodeGraphPath(fullPath)}`,
			{ method: "GET" },
			signal,
		);
		if (res.ok) {
			const existing = (await res.json()) as { id: string };
			return existing.id;
		}
		return fullPath;
	}

	return {
		id: "onedrive",
		listFiles,
		downloadFile,
		uploadFile,
		deleteFile,
		ensureFolder,
	};
}
