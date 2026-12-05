import {
	AuthExpiredError,
	type CloudDriveAdapter,
	type RemoteFileEntry,
	type UploadFileOptions,
} from "./types";

export const GOOGLE_DRIVE_SIMPLE_UPLOAD_LIMIT = 5 * 1024 * 1024; // 5 MiB
const DRIVE_API_BASE = "https://www.googleapis.com/drive/v3";
const DRIVE_UPLOAD_BASE = "https://www.googleapis.com/upload/drive/v3";
const FOLDER_MIME = "application/vnd.google-apps.folder";

export interface GoogleDriveAdapterOptions {
	getAccessToken: () => Promise<string> | string;
	rootFolderName?: string;
	fetchImpl?: typeof fetch;
	maxRetries?: number;
	baseDelayMs?: number;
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

function escapeDriveQueryValue(value: string): string {
	return value.replace(/\\/g, "\\\\").replace(/'/g, "\\'");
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

interface DriveFileResource {
	id: string;
	name: string;
	mimeType?: string;
	size?: string;
	modifiedTime?: string;
	appProperties?: Record<string, string>;
}

export function createGoogleDriveAdapter(
	options: GoogleDriveAdapterOptions,
): CloudDriveAdapter {
	const fetchImpl = options.fetchImpl ?? fetch;
	const rootFolderName = options.rootFolderName ?? "Naia ADK Sync";
	const maxRetries = options.maxRetries ?? 4;
	const baseDelayMs = options.baseDelayMs ?? 300;
	const sleepFn = options.sleep ?? defaultSleep;

	const folderCache = new Map<string, string>();
	let rootFolderId: string | null = null;

	async function authorizedFetch(
		url: string,
		init: RequestInit = {},
		signal?: AbortSignal,
	): Promise<Response> {
		let attempt = 0;
		while (true) {
			if (signal?.aborted) {
				throw new DOMException("Aborted", "AbortError");
			}
			const token = await options.getAccessToken();
			const headers = new Headers(init.headers);
			headers.set("Authorization", `Bearer ${token}`);

			const res = await fetchImpl(url, {
				...init,
				headers,
				signal,
			});

			if (res.status === 401) {
				throw new AuthExpiredError("google-drive");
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

	async function findOrCreateFolder(
		name: string,
		parentId: string | null,
		signal?: AbortSignal,
	): Promise<string> {
		const qParts = [
			`name='${escapeDriveQueryValue(name)}'`,
			`mimeType='${FOLDER_MIME}'`,
			"trashed=false",
		];
		if (parentId) {
			qParts.push(`'${escapeDriveQueryValue(parentId)}' in parents`);
		}
		const query = encodeURIComponent(qParts.join(" and "));
		const listRes = await authorizedFetch(
			`${DRIVE_API_BASE}/files?q=${query}&fields=files(id,name)&pageSize=1`,
			{ method: "GET" },
			signal,
		);
		if (!listRes.ok) {
			throw new Error(`Google Drive folder lookup failed (${listRes.status})`);
		}
		const listJson = (await listRes.json()) as {
			files?: Array<{ id: string; name: string }>;
		};
		if (listJson.files && listJson.files.length > 0) {
			return listJson.files[0].id;
		}

		const createBody: Record<string, unknown> = {
			name,
			mimeType: FOLDER_MIME,
		};
		if (parentId) {
			createBody.parents = [parentId];
		}
		const createRes = await authorizedFetch(
			`${DRIVE_API_BASE}/files?fields=id,name`,
			{
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify(createBody),
			},
			signal,
		);
		if (!createRes.ok) {
			throw new Error(`Google Drive folder create failed (${createRes.status})`);
		}
		const created = (await createRes.json()) as { id: string };
		return created.id;
	}

	async function ensureRootFolder(signal?: AbortSignal): Promise<string> {
		if (rootFolderId) return rootFolderId;
		const segments = rootFolderName
			.split("/")
			.map((s) => s.trim())
			.filter((s) => s.length > 0 && s !== "." && s !== "..");
		const effectiveSegments = segments.length > 0 ? segments : ["Naia ADK Sync"];
		let parentId: string | null = null;
		for (const seg of effectiveSegments) {
			parentId = await findOrCreateFolder(seg, parentId, signal);
		}
		rootFolderId = parentId as string;
		return rootFolderId;
	}

	async function ensureFolder(
		relativeFolderPath: string,
		signal?: AbortSignal,
	): Promise<string> {
		const normalized = relativeFolderPath.replace(/^\/+|\/+$/g, "");
		if (!normalized) {
			return ensureRootFolder(signal);
		}
		const cached = folderCache.get(normalized);
		if (cached) return cached;

		let parentId = await ensureRootFolder(signal);
		const segments = normalized.split("/").filter(Boolean);
		let currentPath = "";
		for (const seg of segments) {
			currentPath = currentPath ? `${currentPath}/${seg}` : seg;
			const segCached = folderCache.get(currentPath);
			if (segCached) {
				parentId = segCached;
			} else {
				parentId = await findOrCreateFolder(seg, parentId, signal);
				folderCache.set(currentPath, parentId);
			}
		}
		return parentId;
	}

	async function listChildrenRecursive(
		folderId: string,
		prefix: string,
		out: RemoteFileEntry[],
		signal?: AbortSignal,
	): Promise<void> {
		let pageToken: string | undefined;
		do {
			const q = encodeURIComponent(
				`'${escapeDriveQueryValue(folderId)}' in parents and trashed=false`,
			);
			const tokenPart = pageToken
				? `&pageToken=${encodeURIComponent(pageToken)}`
				: "";
			const url = `${DRIVE_API_BASE}/files?q=${q}&fields=nextPageToken,files(id,name,mimeType,size,modifiedTime,appProperties)&pageSize=200${tokenPart}`;
			const res = await authorizedFetch(url, { method: "GET" }, signal);
			if (!res.ok) {
				throw new Error(`Google Drive list failed (${res.status})`);
			}
			const json = (await res.json()) as {
				nextPageToken?: string;
				files?: DriveFileResource[];
			};
			for (const file of json.files ?? []) {
				const relPath = prefix ? `${prefix}/${file.name}` : file.name;
				if (file.mimeType === FOLDER_MIME) {
					folderCache.set(relPath, file.id);
					await listChildrenRecursive(file.id, relPath, out, signal);
				} else {
					out.push({
						id: file.id,
						path: relPath,
						size: file.size ? Number.parseInt(file.size, 10) : 0,
						modifiedTime: file.modifiedTime ?? new Date(0).toISOString(),
						sha256: file.appProperties?.naiaSha256,
						mimeType: file.mimeType,
					});
				}
			}
			pageToken = json.nextPageToken;
		} while (pageToken);
	}

	async function listFiles(signal?: AbortSignal): Promise<RemoteFileEntry[]> {
		const rootId = await ensureRootFolder(signal);
		const out: RemoteFileEntry[] = [];
		await listChildrenRecursive(rootId, "", out, signal);
		return out;
	}

	async function downloadFile(
		remoteId: string,
		signal?: AbortSignal,
	): Promise<Uint8Array> {
		const res = await authorizedFetch(
			`${DRIVE_API_BASE}/files/${encodeURIComponent(remoteId)}?alt=media`,
			{ method: "GET" },
			signal,
		);
		if (!res.ok) {
			throw new Error(`Google Drive download failed (${res.status})`);
		}
		return new Uint8Array(await res.arrayBuffer());
	}

	async function uploadFile(
		path: string,
		data: Uint8Array,
		uploadOptions?: UploadFileOptions,
	): Promise<RemoteFileEntry> {
		const signal = uploadOptions?.signal;
		const parts = path.split("/").filter(Boolean);
		const fileName = parts[parts.length - 1];
		const parentPath = parts.slice(0, -1).join("/");
		const parentId = await ensureFolder(parentPath, signal);

		const metadata: Record<string, unknown> = {
			name: fileName,
		};
		if (!uploadOptions?.existingId) {
			metadata.parents = [parentId];
		}
		if (uploadOptions?.sha256) {
			metadata.appProperties = { naiaSha256: uploadOptions.sha256 };
		}

		const isUpdate = Boolean(uploadOptions?.existingId);
		const method = isUpdate ? "PATCH" : "POST";
		const targetPath = isUpdate
			? `/files/${encodeURIComponent(uploadOptions?.existingId as string)}`
			: "/files";

		if (data.byteLength <= GOOGLE_DRIVE_SIMPLE_UPLOAD_LIMIT) {
			const boundary = "naia_sync_boundary_7f9a2c";
			const metaJson = JSON.stringify(metadata);
			const textPart =
				`--${boundary}\r\n` +
				`Content-Type: application/json; charset=UTF-8\r\n\r\n` +
				`${metaJson}\r\n` +
				`--${boundary}\r\n` +
				`Content-Type: application/octet-stream\r\n\r\n`;
			const closing = `\r\n--${boundary}--`;
			const bodyStr = textPart + new TextDecoder().decode(data) + closing;

			const res = await authorizedFetch(
				`${DRIVE_UPLOAD_BASE}${targetPath}?uploadType=multipart&fields=id,name,size,modifiedTime,appProperties`,
				{
					method,
					headers: {
						"Content-Type": `multipart/related; boundary=${boundary}`,
					},
					body: bodyStr,
				},
				signal,
			);
			if (!res.ok) {
				throw new Error(`Google Drive multipart upload failed (${res.status})`);
			}
			const file = (await res.json()) as DriveFileResource;
			return {
				id: file.id,
				path,
				size: file.size ? Number.parseInt(file.size, 10) : data.byteLength,
				modifiedTime: file.modifiedTime ?? new Date().toISOString(),
				sha256: file.appProperties?.naiaSha256 ?? uploadOptions?.sha256,
			};
		}

		// > 5 MiB: Resumable upload
		const initRes = await authorizedFetch(
			`${DRIVE_UPLOAD_BASE}${targetPath}?uploadType=resumable&fields=id,name,size,modifiedTime,appProperties`,
			{
				method,
				headers: {
					"Content-Type": "application/json; charset=UTF-8",
					"X-Upload-Content-Type": "application/octet-stream",
					"X-Upload-Content-Length": String(data.byteLength),
				},
				body: JSON.stringify(metadata),
			},
			signal,
		);
		if (!initRes.ok) {
			throw new Error(
				`Google Drive resumable session init failed (${initRes.status})`,
			);
		}
		const sessionUrl = initRes.headers.get("Location");
		if (!sessionUrl) {
			throw new Error("Google Drive resumable session missing Location header");
		}
		const putRes = await authorizedFetch(
			sessionUrl,
			{
				method: "PUT",
				headers: {
					"Content-Type": "application/octet-stream",
					"Content-Length": String(data.byteLength),
				},
				body: toArrayBuffer(data),
			},
			signal,
		);
		if (!putRes.ok) {
			throw new Error(`Google Drive resumable upload failed (${putRes.status})`);
		}
		const file = (await putRes.json()) as DriveFileResource;
		return {
			id: file.id,
			path,
			size: file.size ? Number.parseInt(file.size, 10) : data.byteLength,
			modifiedTime: file.modifiedTime ?? new Date().toISOString(),
			sha256: file.appProperties?.naiaSha256 ?? uploadOptions?.sha256,
		};
	}

	async function deleteFile(
		remoteId: string,
		signal?: AbortSignal,
	): Promise<void> {
		const res = await authorizedFetch(
			`${DRIVE_API_BASE}/files/${encodeURIComponent(remoteId)}`,
			{ method: "DELETE" },
			signal,
		);
		if (!res.ok && res.status !== 404) {
			throw new Error(`Google Drive delete failed (${res.status})`);
		}
	}

	return {
		id: "google-drive",
		listFiles,
		downloadFile,
		uploadFile,
		deleteFile,
		ensureFolder,
	};
}
