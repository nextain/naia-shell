import { invoke as tauriInvoke } from "@tauri-apps/api/core";
import { Logger } from "../logger";
import { WEB_ADK_OPFS_DIR, WEB_ADK_PATH } from "./web-adk-path";

export type WebFsMutationKind = "write" | "remove_file" | "remove_dir";
export type WebFsMutationListener = (
	path: string,
	kind: WebFsMutationKind,
	fs: WebFs,
) => void;

const webFsMutationListeners = new Set<WebFsMutationListener>();

export function registerWebFsMutationListener(
	listener: WebFsMutationListener,
): () => void {
	webFsMutationListeners.add(listener);
	return () => {
		webFsMutationListeners.delete(listener);
	};
}

function emitWebFsMutation(
	path: string,
	kind: WebFsMutationKind,
	fs: WebFs,
): void {
	for (const listener of webFsMutationListeners) {
		try {
			listener(path, kind, fs);
		} catch {
			// Mutation hooks must never break filesystem operations.
		}
	}
}

export interface WebFsWriteOptions {
	expectedEtag?: string | null;
	ifNoneMatch?: "*";
}

const CANONICAL_AX_JSON_PATHS = new Set<string>([
	".ax/work-ledger.json",
	".ax/schedule.json",
]);

/**
 * Returns true when `path` targets one of the canonical `.ax/` JSON state files
 * (`.ax/schedule.json` or `.ax/work-ledger.json`), normalized for `opfs://naia-adk/`,
 * `naia-adk/`, leading slashes, backslashes, and letter case.
 */
export function isCanonicalAxPath(path: string): boolean {
	if (typeof path !== "string") return false;
	let norm = path.trim().replace(/\\/g, "/").toLowerCase();
	if (norm.startsWith(`${WEB_ADK_PATH}/`)) {
		norm = norm.slice(WEB_ADK_PATH.length + 1);
	}
	norm = norm.replace(/^\/+/, "");
	if (norm.startsWith(`${WEB_ADK_OPFS_DIR}/`)) {
		norm = norm.slice(WEB_ADK_OPFS_DIR.length + 1);
	}
	norm = norm.replace(/^\/+/, "");
	return CANONICAL_AX_JSON_PATHS.has(norm);
}

export interface WebFs {
	readText(path: string): Promise<string | null>; // null when absent
	/** Read UTF-8 text together with its observed version ETag (`"absent"` when missing, if supported). */
	readTextWithEtag?(
		path: string,
	): Promise<{ text: string | null; etag: string | null }>;
	/** 바이너리 안전 읽기. 없으면 null. */
	readBytes?(path: string): Promise<Uint8Array | null>;
	writeBytes(
		path: string,
		data: string | Uint8Array,
		opts?: WebFsWriteOptions,
	): Promise<void>; // creates parent directories
	/**
	 * Atomically create `path` ONLY if absent. Never overwrites existing content.
	 * Returns `{ created: true, etag }` if newly created, `{ created: false, etag }` if already present.
	 */
	writeIfAbsent?(
		path: string,
		data: string | Uint8Array,
	): Promise<{ created: boolean; etag: string | null }>;
	exists(path: string): Promise<boolean>; // file or directory
	ensureDir(path: string): Promise<void>;
	/** 디렉토리 직속 항목 이름 목록. 디렉토리가 없으면 빈 배열. */
	listEntries?(path: string): Promise<string[]>;
	listItems?(path: string): Promise<Array<{ name: string; kind: "file" | "directory" }>>;
	/** 파일 삭제. 이미 없으면 무시. */
	removeFile?(path: string): Promise<void>;
	/** 디렉토리를 안의 것까지 삭제. 이미 없으면 무시. */
	removeDir?(path: string): Promise<void>;
	/** OPFS 루트의 모든 최상위 항목을 안전하게 삭제(웹판 초기화용). */
	clearRoot?(): Promise<void>;
}

const opfsInProcessPathLocks = new Map<string, Promise<void>>();

async function runWithInProcessPathMutex<T>(
	lockName: string,
	fn: () => Promise<T>,
	lockMap: Map<string, Promise<void>> = opfsInProcessPathLocks,
): Promise<T> {
	const prev = lockMap.get(lockName) ?? Promise.resolve();
	let release!: () => void;
	const next = new Promise<void>((resolve) => {
		release = resolve;
	});
	const tail = prev.then(
		() => next,
		() => next,
	);
	lockMap.set(lockName, tail);
	await prev.catch(() => {});
	try {
		return await fn();
	} finally {
		release();
		if (lockMap.get(lockName) === tail) {
			lockMap.delete(lockName);
		}
	}
}

async function withOpfsPathLock<T>(
	normPath: string,
	fn: () => Promise<T>,
): Promise<T> {
	const lockName = `naia-opfs-create:${normPath}`;
	const locks =
		typeof navigator !== "undefined"
			? (
					navigator as unknown as {
						locks?: {
							request: <R>(
								name: string,
								options: { mode: "exclusive" },
								cb: () => Promise<R>,
							) => Promise<R>;
						};
					}
				).locks
			: undefined;
	if (locks && typeof locks.request === "function") {
		return locks.request(lockName, { mode: "exclusive" }, fn);
	}
	return runWithInProcessPathMutex(lockName, fn);
}

export async function writeWebFsIfAbsent(
	fs: WebFs,
	path: string,
	data: string | Uint8Array,
): Promise<{ created: boolean; etag: string | null }> {
	if (typeof fs.writeIfAbsent === "function") {
		return fs.writeIfAbsent(path, data);
	}
	const norm = validateAndSplitPath(path).join("/");
	return runWithInProcessPathMutex(`fallback:${norm}`, async () => {
		if (await fs.exists(path)) {
			return { created: false, etag: null };
		}
		await fs.writeBytes(path, data);
		return { created: true, etag: null };
	});
}

export function validateAndSplitPath(path: string): string[] {
	if (!path || typeof path !== "string") {
		throw new Error(`web_fs_invalid_path:${path}`);
	}
	const segs = path.split("/");
	for (const seg of segs) {
		if (seg === "" || seg === "." || seg === "..") {
			throw new Error(`web_fs_invalid_path:${path}`);
		}
	}
	return segs;
}

function isNotFoundError(e: unknown): boolean {
	if (typeof DOMException !== "undefined" && e instanceof DOMException) {
		return e.name === "NotFoundError" || e.name === "TypeMismatchError";
	}
	if (e && typeof e === "object" && "name" in e) {
		const name = (e as { name?: unknown }).name;
		return name === "NotFoundError" || name === "TypeMismatchError";
	}
	return false;
}

function isExactNotFoundError(e: unknown): boolean {
	if (typeof DOMException !== "undefined" && e instanceof DOMException) {
		return e.name === "NotFoundError";
	}
	if (e && typeof e === "object" && "name" in e) {
		const name = (e as { name?: unknown }).name;
		return name === "NotFoundError";
	}
	return false;
}

export interface WebFsWritableFileStream {
	write(data: string | Blob): Promise<void>;
	close(): Promise<void>;
}

export interface WebFsFileHandle {
	getFile(): Promise<{
		text(): Promise<string>;
		arrayBuffer?(): Promise<ArrayBuffer>;
	}>;
	createWritable(): Promise<WebFsWritableFileStream>;
}

export interface WebFsDirectoryHandle {
	getDirectoryHandle(
		name: string,
		options?: { create?: boolean },
	): Promise<WebFsDirectoryHandle>;
	getFileHandle(
		name: string,
		options?: { create?: boolean },
	): Promise<WebFsFileHandle>;
	removeEntry(name: string, options?: { recursive?: boolean }): Promise<void>;
	keys?(): AsyncIterable<string>;
	entries?(): AsyncIterable<[string, unknown]>;
	values?(): AsyncIterable<unknown>;
	[Symbol.asyncIterator]?(): AsyncIterableIterator<[string, unknown]>;
}

export function createOpfsWebFs(
	getRoot: () => Promise<WebFsDirectoryHandle>,
): WebFs {
	const fs: WebFs = {
		async readBytes(path: string): Promise<Uint8Array | null> {
			const segs = validateAndSplitPath(path);
			let currentDir: WebFsDirectoryHandle;
			try {
				currentDir = await getRoot();
			} catch (e) {
				if (isNotFoundError(e)) return null;
				throw e;
			}
			for (let i = 0; i < segs.length - 1; i++) {
				try {
					currentDir = await currentDir.getDirectoryHandle(segs[i], {
						create: false,
					});
				} catch (e) {
					if (isNotFoundError(e)) return null;
					throw e;
				}
			}
			try {
				const fileHandle = await currentDir.getFileHandle(
					segs[segs.length - 1],
					{ create: false },
				);
				const file = await fileHandle.getFile();
				if (file.arrayBuffer) return new Uint8Array(await file.arrayBuffer());
				return new TextEncoder().encode(await file.text());
			} catch (e) {
				if (isNotFoundError(e)) return null;
				throw e;
			}
		},

		async readText(path: string): Promise<string | null> {
			const segs = validateAndSplitPath(path);
			let currentDir: WebFsDirectoryHandle;
			try {
				currentDir = await getRoot();
			} catch (e) {
				if (isNotFoundError(e)) return null;
				throw e;
			}

			for (let i = 0; i < segs.length - 1; i++) {
				try {
					currentDir = await currentDir.getDirectoryHandle(segs[i], {
						create: false,
					});
				} catch (e) {
					if (isNotFoundError(e)) return null;
					throw e;
				}
			}

			const fileName = segs[segs.length - 1];
			let fileHandle: WebFsFileHandle;
			try {
				fileHandle = await currentDir.getFileHandle(fileName, {
					create: false,
				});
			} catch (e) {
				if (isNotFoundError(e)) return null;
				throw e;
			}

			try {
				const file = await fileHandle.getFile();
				return await file.text();
			} catch (e) {
				if (isNotFoundError(e)) return null;
				throw e;
			}
		},

		async writeBytes(path: string, data: string | Uint8Array): Promise<void> {
			const segs = validateAndSplitPath(path);
			const normPath = segs.join("/");
			await withOpfsPathLock(normPath, async () => {
				let currentDir = await getRoot();

				for (let i = 0; i < segs.length - 1; i++) {
					currentDir = await currentDir.getDirectoryHandle(segs[i], {
						create: true,
					});
				}

				const fileName = segs[segs.length - 1];
				let isNewFile = false;
				try {
					await currentDir.getFileHandle(fileName, { create: false });
				} catch (e) {
					if (isExactNotFoundError(e)) {
						isNewFile = true;
					} else {
						throw e;
					}
				}

				const fileHandle = await currentDir.getFileHandle(fileName, {
					create: true,
				});

				try {
					const writable = await fileHandle.createWritable();
					let writeError: unknown = null;
					let hasWriteError = false;
					try {
						let chunk: string | Blob;
						if (typeof data === "string") {
							chunk = data;
						} else {
							const buf = new ArrayBuffer(data.byteLength);
							new Uint8Array(buf).set(data);
							chunk = new Blob([buf]);
						}
						await writable.write(chunk);
					} catch (err) {
						hasWriteError = true;
						writeError = err;
					}

					if (hasWriteError) {
						try {
							await writable.close();
						} catch {
							// write 실패 시 close 실패는 무시하고 원래 writeError 보존
						}
						throw writeError;
					}

					await writable.close();
				} catch (e) {
					if (isNewFile) {
						try {
							await currentDir.removeEntry(fileName);
						} catch {
							// ignore cleanup error to preserve original error
						}
					}
					throw e;
				}
				emitWebFsMutation(normPath, "write", fs);
			});
		},

		async writeIfAbsent(
			path: string,
			data: string | Uint8Array,
		): Promise<{ created: boolean; etag: string | null }> {
			const segs = validateAndSplitPath(path);
			const normPath = segs.join("/");
			return withOpfsPathLock(normPath, async () => {
				let currentDir = await getRoot();

				for (let i = 0; i < segs.length - 1; i++) {
					currentDir = await currentDir.getDirectoryHandle(segs[i], {
						create: true,
					});
				}

				const fileName = segs[segs.length - 1];
				try {
					await currentDir.getFileHandle(fileName, { create: false });
					return { created: false, etag: null };
				} catch (e) {
					if (!isExactNotFoundError(e)) {
						throw e;
					}
				}

				const fileHandle = await currentDir.getFileHandle(fileName, {
					create: true,
				});

				try {
					const writable = await fileHandle.createWritable();
					let writeError: unknown = null;
					let hasWriteError = false;
					try {
						let chunk: string | Blob;
						if (typeof data === "string") {
							chunk = data;
						} else {
							const buf = new ArrayBuffer(data.byteLength);
							new Uint8Array(buf).set(data);
							chunk = new Blob([buf]);
						}
						await writable.write(chunk);
					} catch (err) {
						hasWriteError = true;
						writeError = err;
					}

					if (hasWriteError) {
						try {
							await writable.close();
						} catch {
							// preserve original writeError
						}
						throw writeError;
					}

					await writable.close();
				} catch (e) {
					try {
						await currentDir.removeEntry(fileName);
					} catch {
						// ignore cleanup error to preserve original error
					}
					throw e;
				}
				emitWebFsMutation(normPath, "write", fs);
				return { created: true, etag: null };
			});
		},

		async exists(path: string): Promise<boolean> {
			const segs = validateAndSplitPath(path);
			let currentDir: WebFsDirectoryHandle;
			try {
				currentDir = await getRoot();
			} catch (e) {
				if (isNotFoundError(e)) return false;
				throw e;
			}

			for (let i = 0; i < segs.length - 1; i++) {
				try {
					currentDir = await currentDir.getDirectoryHandle(segs[i], {
						create: false,
					});
				} catch (e) {
					if (isNotFoundError(e)) return false;
					throw e;
				}
			}

			const last = segs[segs.length - 1];
			try {
				await currentDir.getFileHandle(last, { create: false });
				return true;
			} catch (e) {
				if (!isNotFoundError(e)) throw e;
			}

			try {
				await currentDir.getDirectoryHandle(last, { create: false });
				return true;
			} catch (e) {
				if (!isNotFoundError(e)) throw e;
			}

			return false;
		},

		async ensureDir(path: string): Promise<void> {
			const segs = validateAndSplitPath(path);
			let currentDir = await getRoot();
			for (let i = 0; i < segs.length; i++) {
				currentDir = await currentDir.getDirectoryHandle(segs[i], {
					create: true,
				});
			}
		},

		async listEntries(path: string): Promise<string[]> {
			const segs = validateAndSplitPath(path);
			let currentDir: WebFsDirectoryHandle;
			try {
				currentDir = await getRoot();
			} catch (e) {
				if (isNotFoundError(e)) return [];
				throw e;
			}
			for (let i = 0; i < segs.length; i++) {
				try {
					currentDir = await currentDir.getDirectoryHandle(segs[i], {
						create: false,
					});
				} catch (e) {
					if (isNotFoundError(e)) return [];
					throw e;
				}
			}
			const names: string[] = [];
			if (typeof currentDir.keys === "function") {
				for await (const name of currentDir.keys()) {
					names.push(name);
				}
			} else if (typeof currentDir.entries === "function") {
				for await (const [name] of currentDir.entries()) {
					names.push(name);
				}
			} else if (typeof currentDir[Symbol.asyncIterator] === "function") {
				for await (const [name] of currentDir as AsyncIterable<
					[string, unknown]
				>) {
					names.push(name);
				}
			}
			return names.sort();
		},

		async listItems(
			path: string,
		): Promise<Array<{ name: string; kind: "file" | "directory" }>> {
			const segs = path === "" ? [] : validateAndSplitPath(path);
			let currentDir: WebFsDirectoryHandle;
			try {
				currentDir = await getRoot();
			} catch (e) {
				if (isNotFoundError(e)) return [];
				throw e;
			}
			for (let i = 0; i < segs.length; i++) {
				try {
					currentDir = await currentDir.getDirectoryHandle(segs[i], {
						create: false,
					});
				} catch (e) {
					if (isNotFoundError(e)) return [];
					throw e;
				}
			}
			const resolveKind = async (name: string): Promise<"file" | "directory"> => {
				try {
					await currentDir.getDirectoryHandle(name, { create: false });
					return "directory";
				} catch (e) {
					if (!isNotFoundError(e)) throw e;
					return "file";
				}
			};
			const items: Array<{ name: string; kind: "file" | "directory" }> = [];
			if (typeof currentDir.entries === "function") {
				for await (const [name, handle] of currentDir.entries()) {
					const kind =
						(handle as { kind?: unknown } | null)?.kind === "directory"
							? ("directory" as const)
							: (handle as { kind?: unknown } | null)?.kind === "file"
								? ("file" as const)
								: await resolveKind(name);
					items.push({ name, kind });
				}
			} else if (typeof currentDir[Symbol.asyncIterator] === "function") {
				for await (const [name, handle] of currentDir as AsyncIterable<
					[string, unknown]
				>) {
					const kind =
						(handle as { kind?: unknown } | null)?.kind === "directory"
							? ("directory" as const)
							: (handle as { kind?: unknown } | null)?.kind === "file"
								? ("file" as const)
								: await resolveKind(name);
					items.push({ name, kind });
				}
			} else if (typeof currentDir.keys === "function") {
				for await (const name of currentDir.keys()) {
					items.push({ name, kind: await resolveKind(name) });
				}
			} else if (typeof currentDir.values === "function") {
				for await (const entry of currentDir.values()) {
					const record = (entry ?? {}) as { kind?: unknown; name?: unknown };
					const name = typeof record.name === "string" ? record.name : null;
					if (!name) continue;
					const kind =
						record.kind === "directory"
							? ("directory" as const)
							: record.kind === "file"
								? ("file" as const)
								: await resolveKind(name);
					items.push({ name, kind });
				}
			}
			return items.sort((a, b) => a.name.localeCompare(b.name));
		},

		async removeFile(path: string): Promise<void> {
			const segs = validateAndSplitPath(path);
			let currentDir: WebFsDirectoryHandle;
			try {
				currentDir = await getRoot();
			} catch (e) {
				if (isNotFoundError(e)) return;
				throw e;
			}
			for (let i = 0; i < segs.length - 1; i++) {
				try {
					currentDir = await currentDir.getDirectoryHandle(segs[i], {
						create: false,
					});
				} catch (e) {
					if (isNotFoundError(e)) return;
					throw e;
				}
			}
			const fileName = segs[segs.length - 1];
			try {
				await currentDir.removeEntry(fileName);
			} catch (e) {
				if (isNotFoundError(e)) return;
				throw e;
			}
			emitWebFsMutation(segs.join("/"), "remove_file", fs);
		},

		async removeDir(path: string): Promise<void> {
			const segs = validateAndSplitPath(path);
			try {
				let currentDir = await getRoot();
				for (let i = 0; i < segs.length - 1; i++) {
					currentDir = await currentDir.getDirectoryHandle(segs[i], {
						create: false,
					});
				}
				await currentDir.removeEntry(segs[segs.length - 1], {
					recursive: true,
				});
			} catch (e) {
				if (isNotFoundError(e)) return;
				throw e;
			}
			emitWebFsMutation(segs.join("/"), "remove_dir", fs);
		},

		async clearRoot(): Promise<void> {
			let root: WebFsDirectoryHandle;
			try {
				root = await getRoot();
			} catch (e) {
				if (isNotFoundError(e)) return;
				throw e;
			}
			const listDirNames = async (dir: WebFsDirectoryHandle): Promise<string[]> => {
				const names: string[] = [];
				if (typeof dir.keys === "function") {
					for await (const name of dir.keys()) {
						names.push(name);
					}
				} else if (typeof dir.entries === "function") {
					for await (const [name] of dir.entries()) {
						names.push(name);
					}
				} else {
					const asyncIter = dir[Symbol.asyncIterator];
					if (typeof asyncIter === "function") {
						for await (const [name] of asyncIter.call(dir)) {
							names.push(name);
						}
					}
				}
				return names;
			};
			const clearDirectoryRecursive = async (
				dir: WebFsDirectoryHandle,
				prefix = "",
			): Promise<void> => {
				const names = await listDirNames(dir);
				for (const name of names) {
					const entryPath = prefix ? `${prefix}/${name}` : name;
					try {
						await dir.removeEntry(name, { recursive: true });
					} catch (e) {
						if (isNotFoundError(e)) continue;
						// If recursive removal fails (e.g. transient lock on a nested file),
						// descend and remove children individually, then retry removing the directory.
						try {
							const childDir = await dir.getDirectoryHandle(name, {
								create: false,
							});
							await clearDirectoryRecursive(childDir, entryPath);
							await dir.removeEntry(name, { recursive: true });
						} catch (innerError) {
							// Best-effort per entry so one locked file does not block clearing others,
							// but log the residual entry rather than swallowing silently.
							Logger.warn(
								"WebFs",
								`Failed to remove OPFS entry "${entryPath}" during clearRoot`,
								{
									entry: name,
									path: entryPath,
									error:
										innerError instanceof Error
											? innerError.message
											: String(innerError),
								},
							);
						}
					}
				}
			};
			await clearDirectoryRecursive(root);
		},
	};
	return fs;
}

export function createMemoryWebFs(): WebFs & {
	snapshot(): Record<string, string | "<dir>">;
} {
	const dirs = new Set<string>();
	const files = new Map<string, string | Uint8Array>();
	const memoryPathLocks = new Map<string, Promise<void>>();

	const fs: WebFs & {
		snapshot(): Record<string, string | "<dir>">;
	} = {
		async readBytes(path: string): Promise<Uint8Array | null> {
			const norm = validateAndSplitPath(path).join("/");
			const val = files.get(norm);
			if (val === undefined) return null;
			if (typeof val === "string") return new TextEncoder().encode(val);
			return new Uint8Array(val);
		},

		async readText(path: string): Promise<string | null> {
			const segs = validateAndSplitPath(path);
			const norm = segs.join("/");
			const val = files.get(norm);
			if (val === undefined) return null;
			if (typeof val === "string") return val;
			return new TextDecoder().decode(val);
		},

		async writeBytes(path: string, data: string | Uint8Array): Promise<void> {
			const segs = validateAndSplitPath(path);
			const norm = segs.join("/");
			await runWithInProcessPathMutex(
				norm,
				async () => {
					for (let i = 1; i < segs.length; i++) {
						dirs.add(segs.slice(0, i).join("/"));
					}
					files.set(norm, data);
					emitWebFsMutation(norm, "write", fs);
				},
				memoryPathLocks,
			);
		},

		async writeIfAbsent(
			path: string,
			data: string | Uint8Array,
		): Promise<{ created: boolean; etag: string | null }> {
			const segs = validateAndSplitPath(path);
			const norm = segs.join("/");
			return runWithInProcessPathMutex(
				norm,
				async () => {
					if (files.has(norm) || dirs.has(norm)) {
						return { created: false, etag: null };
					}
					for (let i = 1; i < segs.length; i++) {
						dirs.add(segs.slice(0, i).join("/"));
					}
					files.set(norm, data);
					emitWebFsMutation(norm, "write", fs);
					return { created: true, etag: null };
				},
				memoryPathLocks,
			);
		},

		async exists(path: string): Promise<boolean> {
			const segs = validateAndSplitPath(path);
			const norm = segs.join("/");
			return files.has(norm) || dirs.has(norm);
		},

		async ensureDir(path: string): Promise<void> {
			const segs = validateAndSplitPath(path);
			for (let i = 1; i <= segs.length; i++) {
				dirs.add(segs.slice(0, i).join("/"));
			}
		},

		async listEntries(path: string): Promise<string[]> {
			const segs = validateAndSplitPath(path);
			const prefix = `${segs.join("/")}/`;
			const entries = new Set<string>();
			for (const filePath of files.keys()) {
				if (filePath.startsWith(prefix)) {
					const rest = filePath.slice(prefix.length);
					const firstSeg = rest.split("/")[0];
					if (firstSeg) entries.add(firstSeg);
				}
			}
			for (const dirPath of dirs) {
				if (dirPath.startsWith(prefix)) {
					const rest = dirPath.slice(prefix.length);
					const firstSeg = rest.split("/")[0];
					if (firstSeg) entries.add(firstSeg);
				}
			}
			return [...entries];
		},

		async listItems(
			path: string,
		): Promise<Array<{ name: string; kind: "file" | "directory" }>> {
			const norm = path === "" ? "" : validateAndSplitPath(path).join("/");
			const prefix = norm === "" ? "" : `${norm}/`;
			const kinds = new Map<string, "file" | "directory">();
			const collect = (itemPath: string, kind: "file" | "directory"): void => {
				if (!itemPath.startsWith(prefix)) return;
				const rest = itemPath.slice(prefix.length);
				const firstSeg = rest.split("/")[0];
				if (!firstSeg) return;
				if (kind === "directory") {
					kinds.set(firstSeg, "directory");
				} else if (!kinds.has(firstSeg)) {
					kinds.set(firstSeg, "file");
				}
			};
			for (const filePath of files.keys()) collect(filePath, "file");
			for (const dirPath of dirs) collect(dirPath, "directory");
			return [...kinds.entries()]
				.map(([name, kind]) => ({ name, kind }))
				.sort((a, b) => a.name.localeCompare(b.name));
		},

		async removeFile(path: string): Promise<void> {
			const segs = validateAndSplitPath(path);
			const norm = segs.join("/");
			files.delete(norm);
			emitWebFsMutation(norm, "remove_file", fs);
		},

		async removeDir(path: string): Promise<void> {
			const norm = validateAndSplitPath(path).join("/");
			const inside = (item: string) =>
				item === norm || item.startsWith(`${norm}/`);
			for (const filePath of [...files.keys()])
				if (inside(filePath)) files.delete(filePath);
			for (const dirPath of [...dirs])
				if (inside(dirPath)) dirs.delete(dirPath);
			emitWebFsMutation(norm, "remove_dir", fs);
		},

		async clearRoot(): Promise<void> {
			files.clear();
			dirs.clear();
		},

		snapshot(): Record<string, string | "<dir>"> {
			const res: Record<string, string | "<dir>"> = {};
			for (const d of dirs) {
				res[d] = "<dir>";
			}
			for (const [p, val] of files.entries()) {
				res[p] = typeof val === "string" ? val : new TextDecoder().decode(val);
			}
			return res;
		},
	};
	return fs;
}

export interface MasAdkWebFsRuntime {
	isMasWebCore: () => boolean;
	getAdkPath: () => string | null;
}

export interface MasAdkWebFsOptions {
	invoke?: <T = unknown>(
		cmd: string,
		args?: Record<string, unknown>,
	) => Promise<T>;
	getAdkPath?: () => string | null;
}

let activeFs: WebFs | null = null;
let localBridgeFs: WebFs | null = null;
let masAdkFs: WebFs | null = null;
let masAdkRuntime: MasAdkWebFsRuntime | null = null;
let testFs: WebFs | null = null;

function readFallbackAdkPath(): string | null {
	try {
		const storage = (
			globalThis as {
				localStorage?: { getItem?: (key: string) => string | null };
			}
		).localStorage;
		const val = storage?.getItem?.("naia-adk-path");
		return typeof val === "string" && val.trim() ? val.trim() : null;
	} catch {
		return null;
	}
}

function toMasAdkRelPath(path: string): string {
	if (path === "" || path === WEB_ADK_PATH || path === WEB_ADK_OPFS_DIR) {
		return "";
	}
	const segs = validateAndSplitPath(path);
	if (segs[0] === "naia-adk") {
		return segs.slice(1).join("/");
	}
	return segs.join("/");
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
 * WebFs adapter backed by native MAS App Sandbox `{adkPath}` via Tauri `mas_adk_ipc`
 * (`adk_read_file`, `adk_write_file`, `adk_read_file_base64`, `adk_write_file_base64`,
 * `adk_remove_file`, `adk_remove_dir`, `adk_list_dir`).
 */
export function createMasAdkWebFs(opts: MasAdkWebFsOptions = {}): WebFs {
	const invokeCmd =
		opts.invoke ??
		(<T = unknown>(cmd: string, args?: Record<string, unknown>): Promise<T> => {
			switch (cmd) {
				case "adk_read_file":
					return tauriInvoke<T>("adk_read_file", args);
				case "adk_read_file_base64":
					return tauriInvoke<T>("adk_read_file_base64", args);
				case "adk_write_file":
					return tauriInvoke<T>("adk_write_file", args);
				case "adk_write_file_base64":
					return tauriInvoke<T>("adk_write_file_base64", args);
				case "adk_list_dir":
					return tauriInvoke<T>("adk_list_dir", args);
				case "adk_remove_file":
					return tauriInvoke<T>("adk_remove_file", args);
				case "adk_remove_dir":
					return tauriInvoke<T>("adk_remove_dir", args);
				default:
					return Promise.reject(new Error(`unsupported_mas_adk_cmd:${cmd}`));
			}
		});
	const resolveAdkPath = (): string => {
		const raw = (
			opts.getAdkPath?.() ??
			masAdkRuntime?.getAdkPath() ??
			readFallbackAdkPath() ??
			""
		).trim();
		if (!raw) {
			throw new Error("mas_adk_path_not_configured");
		}
		return raw;
	};

	const masPathLocks = new Map<string, Promise<void>>();

	const fs: WebFs = {
		async readText(path: string): Promise<string | null> {
			const relPath = toMasAdkRelPath(path);
			if (!relPath) return null;
			const adkPath = resolveAdkPath();
			const result = await invokeCmd<string | null>("adk_read_file", {
				adkPath,
				relPath,
			});
			return typeof result === "string" ? result : null;
		},

		async readBytes(path: string): Promise<Uint8Array | null> {
			const relPath = toMasAdkRelPath(path);
			if (!relPath) return null;
			const adkPath = resolveAdkPath();
			const b64 = await invokeCmd<string | null>("adk_read_file_base64", {
				adkPath,
				relPath,
			});
			if (typeof b64 !== "string") return null;
			return base64ToBytes(b64);
		},

		async writeBytes(path: string, data: string | Uint8Array): Promise<void> {
			const segs = validateAndSplitPath(path);
			const relPath = toMasAdkRelPath(path);
			if (!relPath) {
				throw new Error(`web_fs_invalid_path:${path}`);
			}
			const adkPath = resolveAdkPath();
			await runWithInProcessPathMutex(
				`${adkPath}:${relPath}`,
				async () => {
					if (typeof data === "string") {
						await invokeCmd("adk_write_file", {
							adkPath,
							relPath,
							content: data,
						});
					} else {
						await invokeCmd("adk_write_file_base64", {
							adkPath,
							relPath,
							dataBase64: bytesToBase64(data),
						});
					}
					emitWebFsMutation(segs.join("/"), "write", fs);
				},
				masPathLocks,
			);
		},

		async writeIfAbsent(
			path: string,
			data: string | Uint8Array,
		): Promise<{ created: boolean; etag: string | null }> {
			const segs = validateAndSplitPath(path);
			const relPath = toMasAdkRelPath(path);
			if (!relPath) {
				throw new Error(`web_fs_invalid_path:${path}`);
			}
			const adkPath = resolveAdkPath();
			return runWithInProcessPathMutex(
				`${adkPath}:${relPath}`,
				async () => {
					if (await fs.exists(path)) {
						return { created: false, etag: null };
					}
					if (typeof data === "string") {
						await invokeCmd("adk_write_file", {
							adkPath,
							relPath,
							content: data,
						});
					} else {
						await invokeCmd("adk_write_file_base64", {
							adkPath,
							relPath,
							dataBase64: bytesToBase64(data),
						});
					}
					emitWebFsMutation(segs.join("/"), "write", fs);
					return { created: true, etag: null };
				},
				masPathLocks,
			);
		},

		async exists(path: string): Promise<boolean> {
			const relPath = toMasAdkRelPath(path);
			if (!relPath) return true;
			const adkPath = resolveAdkPath();
			try {
				const content = await invokeCmd<string | null>("adk_read_file", {
					adkPath,
					relPath,
				});
				if (typeof content === "string") return true;
			} catch {
				// Directory or unreadable file — check parent listing below.
			}
			const segs = relPath.split("/");
			const leaf = segs[segs.length - 1];
			const parentRel = segs.slice(0, -1).join("/");
			try {
				const entries = await invokeCmd<string[]>("adk_list_dir", {
					adkPath,
					...(parentRel ? { relPath: parentRel } : {}),
				});
				return Array.isArray(entries) && entries.includes(leaf);
			} catch {
				return false;
			}
		},

		async ensureDir(path: string): Promise<void> {
			validateAndSplitPath(path);
			// adk_write_file creates parent directories atomically on write.
		},

		async listEntries(path: string): Promise<string[]> {
			const relPath = toMasAdkRelPath(path);
			const adkPath = resolveAdkPath();
			try {
				const entries = await invokeCmd<string[]>("adk_list_dir", {
					adkPath,
					...(relPath ? { relPath } : {}),
				});
				return Array.isArray(entries) ? [...entries].sort() : [];
			} catch {
				return [];
			}
		},

		async listItems(
			path: string,
		): Promise<Array<{ name: string; kind: "file" | "directory" }>> {
			const relPath = toMasAdkRelPath(path);
			const adkPath = resolveAdkPath();
			let entries: unknown;
			try {
				entries = await invokeCmd<unknown>("adk_list_dir", {
					adkPath,
					...(relPath ? { relPath } : {}),
				});
			} catch {
				return [];
			}
			if (!Array.isArray(entries)) return [];
			const probeChildKind = async (name: string): Promise<"file" | "directory"> => {
				const childRel = relPath ? `${relPath}/${name}` : name;
				try {
					await invokeCmd<unknown>("adk_list_dir", { adkPath, relPath: childRel });
					return "directory";
				} catch {
					return "file";
				}
			};
			const items = await Promise.all(
				entries.map(async (entry): Promise<{ name: string; kind: "file" | "directory" }> => {
					if (typeof entry === "string") {
						// Legacy names-only contract: probe the child to classify it.
						return { name: entry, kind: await probeChildKind(entry) };
					}
					if (entry && typeof entry === "object") {
						const record = entry as { name?: unknown; kind?: unknown };
						if (typeof record.name === "string") {
							return {
								name: record.name,
								kind: record.kind === "directory" ? "directory" : "file",
							};
						}
					}
					return { name: String(entry), kind: "file" as const };
				}),
			);
			return items.sort((a, b) => a.name.localeCompare(b.name));
		},

		async removeFile(path: string): Promise<void> {
			const segs = validateAndSplitPath(path);
			const relPath = toMasAdkRelPath(path);
			if (!relPath) {
				throw new Error(`web_fs_invalid_path:${path}`);
			}
			const adkPath = resolveAdkPath();
			await invokeCmd("adk_remove_file", {
				adkPath,
				relPath,
			});
			emitWebFsMutation(segs.join("/"), "remove_file", fs);
		},

		async removeDir(path: string): Promise<void> {
			const segs = validateAndSplitPath(path);
			const relPath = toMasAdkRelPath(path);
			if (!relPath) {
				throw new Error(`web_fs_invalid_path:${path}`);
			}
			const adkPath = resolveAdkPath();
			await invokeCmd("adk_remove_dir", {
				adkPath,
				relPath,
			});
			emitWebFsMutation(segs.join("/"), "remove_dir", fs);
		},
	};
	return fs;
}

export function registerMasAdkWebFsRuntime(
	runtime: MasAdkWebFsRuntime | null,
): void {
	masAdkRuntime = runtime;
	masAdkFs = null;
}

export function isMasAdkWebFsActive(): boolean {
	if (masAdkRuntime) {
		return masAdkRuntime.isMasWebCore();
	}
	return (
		import.meta.env?.MODE !== "web" &&
		import.meta.env?.VITE_NAIA_MAS_WEB_CORE === "1"
	);
}

export function setWebFsForTests(fs: WebFs | null): void {
	testFs = fs;
}

export type LocalBridgeWebFsListener = (fs: WebFs | null) => void;

const localBridgeWebFsListeners = new Set<LocalBridgeWebFsListener>();

/**
 * Subscribe to local bridge connect/disconnect transitions. The listener
 * runs on every `setLocalBridgeWebFs` call so views (e.g. `WebWorkspace`)
 * can reactively switch between Bridge and OPFS filesystems. Kept minimal
 * (listener set only, no DOM events) so the boot entry chunk keeps its
 * gzip budget.
 */
export function subscribeLocalBridgeWebFs(
	listener: LocalBridgeWebFsListener,
): () => void {
	localBridgeWebFsListeners.add(listener);
	return () => {
		localBridgeWebFsListeners.delete(listener);
	};
}

export function setLocalBridgeWebFs(fs: WebFs | null): void {
	localBridgeFs = fs;
	for (const listener of [...localBridgeWebFsListeners]) {
		try {
			listener(fs);
		} catch {
			// Listener failures must never break filesystem switching.
		}
	}
}

export function isLocalBridgeWebFsActive(): boolean {
	return localBridgeFs !== null;
}

export function getOpfsWebFs(): WebFs {
	if (testFs) return testFs;
	if (!activeFs) {
		activeFs = createOpfsWebFs(() => navigator.storage.getDirectory());
	}
	return activeFs;
}

export function getWebFs(): WebFs {
	if (testFs) return testFs;
	if (localBridgeFs) return localBridgeFs;
	if (isMasAdkWebFsActive()) {
		if (!masAdkFs) {
			masAdkFs = createMasAdkWebFs();
		}
		return masAdkFs;
	}
	return getOpfsWebFs();
}
