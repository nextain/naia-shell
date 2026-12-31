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
	/**
	 * Optional commit-time assertion invoked before creating/opening the file,
	 * after `createWritable()` resolves, before atomic `move()` (or `close()`),
	 * and after commit completes.
	 * If it throws before commit, the staged write is aborted (never committed)
	 * and no target file is created or modified.
	 */
	assertBeforeCommit?: () => void;
	/**
	 * Optional callback invoked only once this write has actually committed its
	 * payload to the target path (after atomic `move()` / `close()` succeeds,
	 * before any post-commit `assertBeforeCommit()` check throws).
	 */
	onCommitted?: () => void;
	/**
	 * Marks a direct human-initiated File Explorer UI action (New File, Save,
	 * Rename, etc.) so `naia-bridge` `/v1/fs/*` can bypass agent approval.
	 * NEVER set from AI agent tool execution paths.
	 */
	userInitiated?: boolean;
	/**
	 * Optional explicit CAS precondition for canonical `.ax/*.json` writes on
	 * `naia-bridge` (`/v1/fs/write`).
	 * - `undefined`: use default behavior (bridge cache / probe)
	 * - `null`: explicit create-only (`If-None-Match: "*"`)
	 * - `string`: explicit SHA-256 hex (`If-Match` / `expectedSha256`)
	 */
	expectedSha256?: string | null;
}

export interface WebFsActionOptions {
	/**
	 * Marks a direct human-initiated File Explorer UI action (New Folder, Delete,
	 * Rename). NEVER set from AI agent tool execution paths.
	 */
	userInitiated?: boolean;
}

const ATOMIC_WRITE_TEMP_ROOT = ".naia-write-tmp";
const scopedWriteCommitGuards = new Map<string, () => void>();
const writeCommitHooks = new WeakMap<
	() => void,
	(path: string, fs: WebFs) => void
>();

/**
 * Associate a commit-notification callback with a specific `assertBeforeCommit`
 * guard function reference so callers going through shims that only forward
 * `assertBeforeCommit` (such as `web-workspace-files.ts`) can distinguish
 * writes that actually committed from writes aborted before commit.
 */
export function registerWriteCommitHook(
	guard: (() => void) | undefined,
	onCommitted: (path: string, fs: WebFs) => void,
): () => void {
	if (!guard) return () => {};
	writeCommitHooks.set(guard, onCommitted);
	return () => {
		if (writeCommitHooks.get(guard) === onCommitted) {
			writeCommitHooks.delete(guard);
		}
	};
}

function notifyWriteCommitted(
	guard: (() => void) | undefined,
	options: WebFsWriteOptions | undefined,
	path: string,
	fs: WebFs,
): void {
	try {
		options?.onCommitted?.();
	} catch {
		// Commit observers must never mask commit results.
	}
	if (!guard) return;
	const hook = writeCommitHooks.get(guard);
	if (!hook) return;
	try {
		hook(path, fs);
	} catch {
		// Commit observers must never mask commit results.
	}
}

/**
 * Bind an `assertBeforeCommit` guard to a single normalized path for the
 * duration of one async call (used by locked config writes whose IPC shim
 * does not accept callback parameters). Always restored/cleared in `finally`.
 */
export function runWithScopedWriteCommitGuard<T>(
	path: string,
	guard: () => void,
	task: () => Promise<T>,
): Promise<T> {
	const norm = validateAndSplitPath(path).join("/");
	const prev = scopedWriteCommitGuards.get(norm);
	scopedWriteCommitGuards.set(norm, guard);
	return task().finally(() => {
		if (prev) scopedWriteCommitGuards.set(norm, prev);
		else scopedWriteCommitGuards.delete(norm);
	});
}

export interface WebFs {
	readText(path: string): Promise<string | null>; // null when absent
	/**
	 * Read UTF-8 text together with its CAS SHA-256 snapshot token when
	 * supported (e.g. `local-bridge-fs.ts`). `sha256` is `null` when absent.
	 */
	readTextWithSha?(
		path: string,
	): Promise<{ text: string | null; sha256: string | null }>;
	/** 바이너리 안전 읽기. 없으면 null. */
	readBytes?(path: string): Promise<Uint8Array | null>;
	writeBytes(
		path: string,
		data: string | Uint8Array,
		options?: WebFsWriteOptions,
	): Promise<void>; // creates parent directories
	exists(path: string): Promise<boolean>; // file or directory
	ensureDir(path: string, options?: WebFsActionOptions): Promise<void>;
	/** 디렉토리 직속 항목 이름 목록. 디렉토리가 없으면 빈 배열. */
	listEntries?(path: string): Promise<string[]>;
	listItems?(path: string): Promise<Array<{ name: string; kind: "file" | "directory" }>>;
	/** 파일 삭제. 이미 없으면 무시. */
	removeFile?(path: string, options?: WebFsActionOptions): Promise<void>;
	/** 디렉토리를 안의 것까지 삭제. 이미 없으면 무시. */
	removeDir?(path: string, options?: WebFsActionOptions): Promise<void>;
	/** OPFS 루트의 모든 최상위 항목을 안전하게 삭제(웹판 초기화용). */
	clearRoot?(): Promise<void>;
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

export interface WebFsWritableFileStream {
	write(data: string | Blob): Promise<void>;
	close(): Promise<void>;
	abort?(): Promise<void>;
}

export interface WebFsFileHandle {
	getFile(): Promise<{
		text(): Promise<string>;
		arrayBuffer?(): Promise<ArrayBuffer>;
		size?: number;
		lastModified?: number;
	}>;
	createWritable(): Promise<WebFsWritableFileStream>;
	move?(
		destinationDirectory: WebFsDirectoryHandle,
		newName: string,
	): Promise<void>;
}

function hasAtomicHandleMoveSupport(): boolean {
	return (
		typeof FileSystemFileHandle !== "undefined" &&
		typeof (FileSystemFileHandle.prototype as { move?: unknown }).move ===
			"function"
	);
}

function createTempWriteId(): string {
	if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
		return crypto.randomUUID();
	}
	return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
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

		async writeBytes(
			path: string,
			data: string | Uint8Array,
			options?: WebFsWriteOptions,
		): Promise<void> {
			const segs = validateAndSplitPath(path);
			const norm = segs.join("/");
			const assertBeforeCommit =
				options?.assertBeforeCommit ?? scopedWriteCommitGuards.get(norm);
			assertBeforeCommit?.();
			const rootDir = await getRoot();
			let currentDir = rootDir;

			for (let i = 0; i < segs.length - 1; i++) {
				assertBeforeCommit?.();
				currentDir = await currentDir.getDirectoryHandle(segs[i], {
					create: true,
				});
			}

			const fileName = segs[segs.length - 1];
			const toWriteChunk = (): string | Blob => {
				if (typeof data === "string") {
					return data;
				}
				const buf = new ArrayBuffer(data.byteLength);
				new Uint8Array(buf).set(data);
				return new Blob([buf]);
			};

			// Preferred strategy: write to an isolated OPFS temp directory using
			// the exact leaf filename, close the temp stream, re-check the commit
			// guard, and commit via atomic `move(currentDir, fileName)`. On abort,
			// only the isolated temp directory is removed — the target file is
			// never created as an empty orphan and `currentDir.removeEntry` is
			// never invoked against a shared target path.
			if (hasAtomicHandleMoveSupport()) {
				assertBeforeCommit?.();
				const tempRootDir = await rootDir.getDirectoryHandle(
					ATOMIC_WRITE_TEMP_ROOT,
					{ create: true },
				);
				const tempId = createTempWriteId();
				const tempDir = await tempRootDir.getDirectoryHandle(tempId, {
					create: true,
				});
				try {
					assertBeforeCommit?.();
					const tempHandle = await tempDir.getFileHandle(fileName, {
						create: true,
					});
					if (typeof tempHandle.move === "function") {
						const writable = await tempHandle.createWritable();
						let aborted = false;
						const abortWritable = async () => {
							if (aborted) return;
							aborted = true;
							if (typeof writable.abort === "function") {
								await writable.abort().catch(() => {});
							}
						};
						try {
							assertBeforeCommit?.();
						} catch (guardErr) {
							await abortWritable();
							throw guardErr;
						}
						let writeError: unknown = null;
						let hasWriteError = false;
						try {
							await writable.write(toWriteChunk());
						} catch (err) {
							hasWriteError = true;
							writeError = err;
						}
						if (hasWriteError) {
							if (typeof writable.abort === "function") {
								await abortWritable();
							} else {
								try {
									await writable.close();
								} catch {
									// Preserve original writeError.
								}
							}
							throw writeError;
						}
						try {
							assertBeforeCommit?.();
						} catch (guardErr) {
							await abortWritable();
							throw guardErr;
						}
						await writable.close();
						assertBeforeCommit?.();
						await tempHandle.move(currentDir, fileName);
						notifyWriteCommitted(assertBeforeCommit, options, norm, fs);
						assertBeforeCommit?.();
						emitWebFsMutation(norm, "write", fs);
						return;
					}
				} finally {
					await tempRootDir
						.removeEntry(tempId, { recursive: true })
						.catch(() => {});
				}
			}

			// Fallback strategy (when `FileSystemFileHandle.move()` is unavailable):
			// write directly, abort on pre-commit error, and fail closed without
			// calling `currentDir.removeEntry()` after a metadata snapshot so a
			// concurrent file committed between check and delete can never be lost.
			assertBeforeCommit?.();
			const fileHandle = await currentDir.getFileHandle(fileName, {
				create: true,
			});

			const writable = await fileHandle.createWritable();
			let aborted = false;
			const abortWritable = async () => {
				if (aborted) return;
				aborted = true;
				if (typeof writable.abort === "function") {
					await writable.abort().catch(() => {});
				}
			};
			try {
				assertBeforeCommit?.();
			} catch (guardErr) {
				await abortWritable();
				throw guardErr;
			}
			let writeError: unknown = null;
			let hasWriteError = false;
			try {
				await writable.write(toWriteChunk());
			} catch (err) {
				hasWriteError = true;
				writeError = err;
			}

			if (hasWriteError) {
				if (typeof writable.abort === "function") {
					await abortWritable();
				} else {
					try {
						await writable.close();
					} catch {
						// write 실패 시 close 실패는 무시하고 원래 writeError 보존
					}
				}
				throw writeError;
			}

			try {
				assertBeforeCommit?.();
			} catch (guardErr) {
				await abortWritable();
				throw guardErr;
			}

			await writable.close();
			notifyWriteCommitted(assertBeforeCommit, options, norm, fs);
			assertBeforeCommit?.();
			emitWebFsMutation(norm, "write", fs);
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

		async writeBytes(
			path: string,
			data: string | Uint8Array,
			options?: WebFsWriteOptions,
		): Promise<void> {
			const segs = validateAndSplitPath(path);
			const norm = segs.join("/");
			const assertBeforeCommit =
				options?.assertBeforeCommit ?? scopedWriteCommitGuards.get(norm);
			assertBeforeCommit?.();
			for (let i = 1; i < segs.length; i++) {
				dirs.add(segs.slice(0, i).join("/"));
			}
			files.set(norm, data);
			notifyWriteCommitted(assertBeforeCommit, options, norm, fs);
			emitWebFsMutation(norm, "write", fs);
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
let webFsRevision = 0;

/** Monotonic counter incremented on every WebFs adapter switch (detects ABA). */
export function getWebFsRevision(): number {
	return webFsRevision;
}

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
	webFsRevision++;
	masAdkRuntime = runtime;
	masAdkFs = null;
}

export function isMasAdkWebFsActive(): boolean {
	if (masAdkRuntime) {
		return masAdkRuntime.isMasWebCore();
	}
	return (
		import.meta.env?.MODE !== "web" &&
		(import.meta.env?.VITE_NAIA_MAS_WEB_CORE === "1" ||
			import.meta.env?.VITE_NAIA_DESKTOP_WEB_CORE === "1" ||
			import.meta.env?.VITE_NAIA_DESKTOP_WEB_CORE === "true")
	);
}

export function setWebFsForTests(fs: WebFs | null): void {
	webFsRevision++;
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
	webFsRevision++;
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
