import { describe, expect, it } from "vitest";
import {
	createMemoryWebFs,
	createOpfsWebFs,
	registerWriteCommitHook,
	validateAndSplitPath,
	type WebFsDirectoryHandle,
	type WebFsFileHandle,
} from "../web-fs";

describe("web-fs", () => {
	describe("path validation", () => {
		it("accepts valid relative paths", () => {
			expect(validateAndSplitPath("a/b/c.txt")).toEqual(["a", "b", "c.txt"]);
			expect(
				validateAndSplitPath("naia-adk/naia-settings/config.json"),
			).toEqual(["naia-adk", "naia-settings", "config.json"]);
		});

		it("rejects empty path or invalid segments", () => {
			expect(() => validateAndSplitPath("")).toThrow("web_fs_invalid_path:");
			expect(() => validateAndSplitPath("/a/b")).toThrow(
				"web_fs_invalid_path:/a/b",
			);
			expect(() => validateAndSplitPath("a//b")).toThrow(
				"web_fs_invalid_path:a//b",
			);
			expect(() => validateAndSplitPath("a/./b")).toThrow(
				"web_fs_invalid_path:a/./b",
			);
			expect(() => validateAndSplitPath("a/../b")).toThrow(
				"web_fs_invalid_path:a/../b",
			);
			expect(() => validateAndSplitPath("a/b/")).toThrow(
				"web_fs_invalid_path:a/b/",
			);
		});
	});

	describe("MemoryWebFs", () => {
		it("performs read and write roundtrip", async () => {
			const fs = createMemoryWebFs();
			expect(await fs.readText("test/file.txt")).toBeNull();
			expect(await fs.exists("test/file.txt")).toBe(false);

			await fs.writeBytes("test/file.txt", "hello world");
			expect(await fs.readText("test/file.txt")).toBe("hello world");
			expect(await fs.exists("test/file.txt")).toBe(true);
			expect(await fs.exists("test")).toBe(true);
		});

		it("supports uint8array writes", async () => {
			const fs = createMemoryWebFs();
			const bytes = new TextEncoder().encode("binary content");
			await fs.writeBytes("dir/sub/binary.bin", bytes);

			expect(await fs.readText("dir/sub/binary.bin")).toBe("binary content");
			expect(await fs.exists("dir/sub/binary.bin")).toBe(true);
			expect(await fs.exists("dir/sub")).toBe(true);
		});

		it("creates intermediate directories and handles ensureDir", async () => {
			const fs = createMemoryWebFs();
			await fs.ensureDir("projects/naia-template-project");

			expect(await fs.exists("projects")).toBe(true);
			expect(await fs.exists("projects/naia-template-project")).toBe(true);
			expect(await fs.exists("projects/other")).toBe(false);

			const snap = fs.snapshot();
			expect(snap["projects/naia-template-project"]).toBe("<dir>");
		});
	});

	describe("OpfsWebFs with mock handles", () => {
		interface MockFileHandle extends WebFsFileHandle {
			kind?: "file";
			name: string;
		}

		interface MockDirHandle extends WebFsDirectoryHandle {
			kind?: "directory";
			name: string;
			getDirectoryHandle(
				name: string,
				options?: { create?: boolean },
			): Promise<MockDirHandle>;
			getFileHandle(
				name: string,
				options?: { create?: boolean },
			): Promise<MockFileHandle>;
			removeEntry(name: string): Promise<void>;
		}

		it("returns null on NotFoundError during readText and exists", async () => {
			const notFoundError = new DOMException("Not found", "NotFoundError");

			const mockRoot: MockDirHandle = {
				kind: "directory",
				name: "root",
				async getDirectoryHandle() {
					throw notFoundError;
				},
				async getFileHandle() {
					throw notFoundError;
				},
				async removeEntry() {},
			};

			const fs = createOpfsWebFs(() => Promise.resolve(mockRoot));
			expect(await fs.readText("missing/dir/file.txt")).toBeNull();
			expect(await fs.exists("missing/dir/file.txt")).toBe(false);
		});

		it("throws non-NotFoundError from getDirectoryHandle or getFileHandle", async () => {
			const diskError = new Error("Disk hardware failure");

			const mockRoot: MockDirHandle = {
				kind: "directory",
				name: "root",
				async getDirectoryHandle() {
					throw diskError;
				},
				async getFileHandle() {
					throw diskError;
				},
				async removeEntry() {},
			};

			const fs = createOpfsWebFs(() => Promise.resolve(mockRoot));
			await expect(fs.readText("dir/file.txt")).rejects.toThrow(
				"Disk hardware failure",
			);
			await expect(fs.exists("dir/file.txt")).rejects.toThrow(
				"Disk hardware failure",
			);
		});

		it("writes bytes via createWritable and closes", async () => {
			let writtenData: unknown = null;
			let closed = false;

			const mockFile: MockFileHandle = {
				kind: "file",
				name: "data.txt",
				async getFile() {
					return {
						async text() {
							return String(writtenData);
						},
					};
				},
				async createWritable() {
					return {
						async write(data: unknown) {
							writtenData = data;
						},
						async close() {
							closed = true;
						},
					};
				},
			};

			const mockSubDir: MockDirHandle = {
				kind: "directory",
				name: "sub",
				async getDirectoryHandle() {
					throw new DOMException("Not found", "NotFoundError");
				},
				async getFileHandle(name: string) {
					if (name === "data.txt") return mockFile;
					throw new DOMException("Not found", "NotFoundError");
				},
				async removeEntry() {},
			};

			const mockRoot: MockDirHandle = {
				kind: "directory",
				name: "root",
				async getDirectoryHandle(name: string) {
					if (name === "sub") return mockSubDir;
					throw new DOMException("Not found", "NotFoundError");
				},
				async getFileHandle() {
					throw new DOMException("Not found", "NotFoundError");
				},
				async removeEntry() {},
			};

			const fs = createOpfsWebFs(() => Promise.resolve(mockRoot));
			await fs.writeBytes("sub/data.txt", "mock content");
			expect(writtenData).toBe("mock content");
			expect(closed).toBe(true);

			const text = await fs.readText("sub/data.txt");
			expect(text).toBe("mock content");
			expect(await fs.exists("sub/data.txt")).toBe(true);
		});

		it("does not leave a target file if createWritable fails when atomic move() is available", async () => {
			let failWritable = true;
			const createTempBackedDir = () => {
				interface DirNode {
					dirs: Map<string, DirNode>;
					files: Map<string, { text: string }>;
				}
				const root: DirNode = { dirs: new Map(), files: new Map() };
				const wrap = (node: DirNode): MockDirHandle & { __node: DirNode } => ({
					kind: "directory",
					name: "dir",
					__node: node,
					async getDirectoryHandle(name: string, options?: { create?: boolean }) {
						let child = node.dirs.get(name);
						if (!child) {
							if (options?.create) {
								child = { dirs: new Map(), files: new Map() };
								node.dirs.set(name, child);
							} else {
								throw new DOMException("Not found", "NotFoundError");
							}
						}
						return wrap(child);
					},
					async getFileHandle(name: string, options?: { create?: boolean }) {
						if (!node.files.has(name)) {
							if (options?.create) {
								node.files.set(name, { text: "" });
							} else {
								throw new DOMException("Not found", "NotFoundError");
							}
						}
						return {
							kind: "file",
							name,
							async getFile() {
								const f = node.files.get(name);
								if (!f) throw new DOMException("Not found", "NotFoundError");
								return { async text() { return f.text; } };
							},
							async createWritable() {
								if (failWritable) throw new Error("createWritable failed");
								return {
									async write(data: unknown) { node.files.set(name, { text: String(data) }); },
									async close() {},
								};
							},
							async move(destDir: WebFsDirectoryHandle, newName: string) {
								const dest = (destDir as unknown as { __node: DirNode }).__node;
								const f = node.files.get(name);
								if (!f) throw new DOMException("Not found", "NotFoundError");
								node.files.delete(name);
								dest.files.set(newName, { ...f });
							},
						};
					},
					async removeEntry(name: string) {
						if (node.files.delete(name) || node.dirs.delete(name)) return;
						throw new DOMException("Not found", "NotFoundError");
					},
				});
				return { root, handle: wrap(root) };
			};
			const prevHandle = (globalThis as { FileSystemFileHandle?: unknown }).FileSystemFileHandle;
			class FakeFileSystemFileHandle {
				move() {}
			}
			(globalThis as { FileSystemFileHandle?: unknown }).FileSystemFileHandle =
				FakeFileSystemFileHandle;
			try {
				const { root, handle } = createTempBackedDir();
				const fs = createOpfsWebFs(() => Promise.resolve(handle));
				await expect(fs.writeBytes("new-file.txt", "content")).rejects.toThrow(
					"createWritable failed",
				);
				expect(await fs.exists("new-file.txt")).toBe(false);
				expect(root.dirs.get(".naia-write-tmp")?.dirs.size).toBe(0);
			} finally {
				if (prevHandle === undefined) {
					delete (globalThis as { FileSystemFileHandle?: unknown }).FileSystemFileHandle;
				} else {
					(globalThis as { FileSystemFileHandle?: unknown }).FileSystemFileHandle = prevHandle;
				}
			}
		});

		it("preserves pre-existing file if createWritable fails", async () => {
			let failWritable = false;
			const files = new Map<string, { text: string }>();

			const createMockFile = (name: string): MockFileHandle => ({
				kind: "file",
				name,
				async getFile() {
					const f = files.get(name);
					if (!f) throw new DOMException("Not found", "NotFoundError");
					return {
						async text() {
							return f.text;
						},
					};
				},
				async createWritable() {
					if (failWritable) {
						throw new Error("createWritable failed");
					}
					return {
						async write(data: string | Blob) {
							files.set(name, { text: String(data) });
						},
						async close() {},
					};
				},
			});

			const mockDir: MockDirHandle = {
				kind: "directory",
				name: "root",
				async getDirectoryHandle() {
					throw new DOMException("Not found", "NotFoundError");
				},
				async getFileHandle(name: string, options?: { create?: boolean }) {
					if (!files.has(name)) {
						if (options?.create) {
							files.set(name, { text: "" });
						} else {
							throw new DOMException("Not found", "NotFoundError");
						}
					}
					return createMockFile(name);
				},
				async removeEntry(name: string) {
					if (!files.has(name)) {
						throw new DOMException("Not found", "NotFoundError");
					}
					files.delete(name);
				},
			};

			const fs = createOpfsWebFs(() => Promise.resolve(mockDir));

			await fs.writeBytes("existing-file.txt", "initial content");
			expect(await fs.exists("existing-file.txt")).toBe(true);

			failWritable = true;
			await expect(
				fs.writeBytes("existing-file.txt", "updated content"),
			).rejects.toThrow("createWritable failed");
			expect(await fs.exists("existing-file.txt")).toBe(true);
			expect(await fs.readText("existing-file.txt")).toBe("initial content");
		});

		it("preserves write error when both write and close fail, closes once, and leaves no target file", async () => {
			const writeErr = new Error("write failed");
			const closeErr = new Error("close failed");
			let closeCalls = 0;
			interface DirNode {
				dirs: Map<string, DirNode>;
				files: Map<string, { text: string }>;
			}
			const root: DirNode = { dirs: new Map(), files: new Map() };
			const wrap = (node: DirNode): MockDirHandle & { __node: DirNode } => ({
				kind: "directory",
				name: "dir",
				__node: node,
				async getDirectoryHandle(name: string, options?: { create?: boolean }) {
					let child = node.dirs.get(name);
					if (!child) {
						if (options?.create) {
							child = { dirs: new Map(), files: new Map() };
							node.dirs.set(name, child);
						} else {
							throw new DOMException("Not found", "NotFoundError");
						}
					}
					return wrap(child);
				},
				async getFileHandle(name: string, options?: { create?: boolean }) {
					if (!node.files.has(name)) {
						if (options?.create) {
							node.files.set(name, { text: "" });
						} else {
							throw new DOMException("Not found", "NotFoundError");
						}
					}
					return {
						kind: "file",
						name,
						async getFile() {
							const f = node.files.get(name);
							if (!f) throw new DOMException("Not found", "NotFoundError");
							return { async text() { return f.text; } };
						},
						async createWritable() {
							return {
								async write() { throw writeErr; },
								async close() { closeCalls++; throw closeErr; },
							};
						},
						async move(destDir: WebFsDirectoryHandle, newName: string) {
							const dest = (destDir as unknown as { __node: DirNode }).__node;
							const f = node.files.get(name);
							if (!f) throw new DOMException("Not found", "NotFoundError");
							node.files.delete(name);
							dest.files.set(newName, { ...f });
						},
					};
				},
				async removeEntry(name: string) {
					if (node.files.delete(name) || node.dirs.delete(name)) return;
					throw new DOMException("Not found", "NotFoundError");
				},
			});
			const prevHandle = (globalThis as { FileSystemFileHandle?: unknown }).FileSystemFileHandle;
			class FakeFileSystemFileHandle {
				move() {}
			}
			(globalThis as { FileSystemFileHandle?: unknown }).FileSystemFileHandle =
				FakeFileSystemFileHandle;
			try {
				const fs = createOpfsWebFs(() => Promise.resolve(wrap(root)));
				await expect(
					fs.writeBytes("new-file-both-fail.txt", "content"),
				).rejects.toBe(writeErr);
				expect(closeCalls).toBe(1);
				expect(await fs.exists("new-file-both-fail.txt")).toBe(false);
				expect(root.dirs.get(".naia-write-tmp")?.dirs.size).toBe(0);
			} finally {
				if (prevHandle === undefined) {
					delete (globalThis as { FileSystemFileHandle?: unknown }).FileSystemFileHandle;
				} else {
					(globalThis as { FileSystemFileHandle?: unknown }).FileSystemFileHandle = prevHandle;
				}
			}
		});

		it("preserves close error when write succeeds but close fails, and leaves no target file", async () => {
			const closeErr = new Error("close failed only");
			let closeCalls = 0;
			interface DirNode {
				dirs: Map<string, DirNode>;
				files: Map<string, { text: string }>;
			}
			const root: DirNode = { dirs: new Map(), files: new Map() };
			const wrap = (node: DirNode): MockDirHandle & { __node: DirNode } => ({
				kind: "directory",
				name: "dir",
				__node: node,
				async getDirectoryHandle(name: string, options?: { create?: boolean }) {
					let child = node.dirs.get(name);
					if (!child) {
						if (options?.create) {
							child = { dirs: new Map(), files: new Map() };
							node.dirs.set(name, child);
						} else {
							throw new DOMException("Not found", "NotFoundError");
						}
					}
					return wrap(child);
				},
				async getFileHandle(name: string, options?: { create?: boolean }) {
					if (!node.files.has(name)) {
						if (options?.create) {
							node.files.set(name, { text: "" });
						} else {
							throw new DOMException("Not found", "NotFoundError");
						}
					}
					return {
						kind: "file",
						name,
						async getFile() {
							const f = node.files.get(name);
							if (!f) throw new DOMException("Not found", "NotFoundError");
							return { async text() { return f.text; } };
						},
						async createWritable() {
							return {
								async write(data: string | Blob) { node.files.set(name, { text: String(data) }); },
								async close() { closeCalls++; throw closeErr; },
							};
						},
						async move(destDir: WebFsDirectoryHandle, newName: string) {
							const dest = (destDir as unknown as { __node: DirNode }).__node;
							const f = node.files.get(name);
							if (!f) throw new DOMException("Not found", "NotFoundError");
							node.files.delete(name);
							dest.files.set(newName, { ...f });
						},
					};
				},
				async removeEntry(name: string) {
					if (node.files.delete(name) || node.dirs.delete(name)) return;
					throw new DOMException("Not found", "NotFoundError");
				},
			});
			const prevHandle = (globalThis as { FileSystemFileHandle?: unknown }).FileSystemFileHandle;
			class FakeFileSystemFileHandle {
				move() {}
			}
			(globalThis as { FileSystemFileHandle?: unknown }).FileSystemFileHandle =
				FakeFileSystemFileHandle;
			try {
				const fs = createOpfsWebFs(() => Promise.resolve(wrap(root)));
				await expect(
					fs.writeBytes("new-file-close-fail.txt", "content"),
				).rejects.toBe(closeErr);
				expect(closeCalls).toBe(1);
				expect(await fs.exists("new-file-close-fail.txt")).toBe(false);
				expect(root.dirs.get(".naia-write-tmp")?.dirs.size).toBe(0);
			} finally {
				if (prevHandle === undefined) {
					delete (globalThis as { FileSystemFileHandle?: unknown }).FileSystemFileHandle;
				} else {
					(globalThis as { FileSystemFileHandle?: unknown }).FileSystemFileHandle = prevHandle;
				}
			}
		});

		it("implements listEntries and removeFile through OpfsWebFs directory handles", async () => {
			interface InMemoryDirNode {
				dirs: Map<string, InMemoryDirNode>;
				files: Map<string, string>;
			}
			const makeDirNode = (): InMemoryDirNode => ({
				dirs: new Map(),
				files: new Map(),
			});
			const rootNode = makeDirNode();

			const toHandle = (
				node: InMemoryDirNode,
				dirName: string,
			): MockDirHandle => ({
				kind: "directory",
				name: dirName,
				async getDirectoryHandle(
					subName: string,
					options?: { create?: boolean },
				) {
					let child = node.dirs.get(subName);
					if (!child) {
						if (options?.create) {
							child = makeDirNode();
							node.dirs.set(subName, child);
						} else {
							throw new DOMException("Not found", "NotFoundError");
						}
					}
					return toHandle(child, subName);
				},
				async getFileHandle(fileName: string, options?: { create?: boolean }) {
					if (!node.files.has(fileName)) {
						if (options?.create) {
							node.files.set(fileName, "");
						} else {
							throw new DOMException("Not found", "NotFoundError");
						}
					}
					return {
						kind: "file",
						name: fileName,
						async getFile() {
							const textVal = node.files.get(fileName);
							if (textVal === undefined) {
								throw new DOMException("Not found", "NotFoundError");
							}
							return {
								async text() {
									return textVal;
								},
							};
						},
						async createWritable() {
							return {
								async write(data: unknown) {
									if (data instanceof Blob) {
										node.files.set(fileName, await data.text());
									} else {
										node.files.set(fileName, String(data));
									}
								},
								async close() {},
							};
						},
					};
				},
				async removeEntry(entryName: string) {
					if (node.files.has(entryName)) {
						node.files.delete(entryName);
						return;
					}
					if (node.dirs.has(entryName)) {
						node.dirs.delete(entryName);
						return;
					}
					throw new DOMException("Not found", "NotFoundError");
				},
				async *keys() {
					for (const k of node.dirs.keys()) yield k;
					for (const k of node.files.keys()) yield k;
				},
			});

			const opfs = createOpfsWebFs(() =>
				Promise.resolve(toHandle(rootNode, "root")),
			);

			// Missing directory returns empty array
			expect(await opfs.listEntries?.("naia-adk/conversations")).toEqual([]);

			// Write two conversation files via OpfsWebFs and list them
			await opfs.writeBytes(
				"naia-adk/conversations/chat-b.jsonl",
				'{"role":"user","content":"b"}\n',
			);
			await opfs.writeBytes(
				"naia-adk/conversations/chat-a.jsonl",
				'{"role":"user","content":"a"}\n',
			);
			expect(await opfs.listEntries?.("naia-adk/conversations")).toEqual([
				"chat-a.jsonl",
				"chat-b.jsonl",
			]);

			// Remove one file and verify listEntries + exists
			await opfs.removeFile?.("naia-adk/conversations/chat-a.jsonl");
			expect(await opfs.exists("naia-adk/conversations/chat-a.jsonl")).toBe(
				false,
			);
			expect(await opfs.listEntries?.("naia-adk/conversations")).toEqual([
				"chat-b.jsonl",
			]);

			// Removing an already-missing file does not throw
			await expect(
				opfs.removeFile?.("naia-adk/conversations/chat-a.jsonl"),
			).resolves.toBeUndefined();
		});

		it("preserves a concurrent file written while createWritable is pending and cleans up untouched empty files", async () => {
			const makeStatMockFs = (
				onCreateWritable: (
					name: string,
					files: Map<string, { bytes: Uint8Array; mtime: number; token: number }>,
				) => void,
				onBeforeCheck?: (
					name: string,
					files: Map<string, { bytes: Uint8Array; mtime: number; token: number }>,
				) => void,
			) => {
				const files = new Map<
					string,
					{ bytes: Uint8Array; mtime: number; token: number }
				>();
				const removed: string[] = [];
				let nextToken = 1;
				const toHandle = (name: string, token: number): MockFileHandle => ({
					kind: "file",
					name,
					async getFile() {
						const f = files.get(name);
						if (!f) throw new DOMException("Not found", "NotFoundError");
						return {
							size: f.bytes.byteLength,
							lastModified: f.mtime,
							async text() {
								return new TextDecoder().decode(f.bytes);
							},
							async arrayBuffer() {
								const copy = new Uint8Array(f.bytes.byteLength);
								copy.set(f.bytes);
								return copy.buffer;
							},
						};
					},
					async createWritable() {
						onCreateWritable(name, files);
						return {
							async write() {},
							async close() {},
							async abort() {},
						};
					},
					...({
						__token: token,
						async isSameEntry(other: WebFsFileHandle) {
							return (other as { __token?: number }).__token === token;
						},
					} as object),
				});
				const mockDir: MockDirHandle = {
					kind: "directory",
					name: "root",
					async getDirectoryHandle() {
						throw new DOMException("Not found", "NotFoundError");
					},
					async getFileHandle(name: string, options?: { create?: boolean }) {
						if (!files.has(name)) {
							if (options?.create) {
								onBeforeCheck?.(name, files);
								if (!files.has(name)) {
									files.set(name, {
										bytes: new Uint8Array(0),
										mtime: 1000,
										token: nextToken++,
									});
								}
							} else {
								throw new DOMException("Not found", "NotFoundError");
							}
						}
						return toHandle(name, files.get(name)!.token);
					},
					async removeEntry(name: string) {
						removed.push(name);
						files.delete(name);
					},
				};
				return {
					fs: createOpfsWebFs(() => Promise.resolve(mockDir)),
					files,
					removed,
					bumpToken: () => nextToken++,
				};
			};

			// 1) Another tab writes a 590,763-byte NVA while createWritable() is pending.
			const concurrentBytes = new Uint8Array(590_763);
			concurrentBytes.fill(0x5a);
			let aborted1 = false;
			const case1 = makeStatMockFs((name, files) => {
				files.set(name, {
					bytes: concurrentBytes,
					mtime: 2000,
					token: files.get(name)!.token,
				});
				aborted1 = true;
			});
			await expect(
				case1.fs.writeBytes("luna.nva", new Uint8Array([1, 2, 3]), {
					assertBeforeCommit: () => {
						if (aborted1) throw new Error("account_changed");
					},
				}),
			).rejects.toThrow("account_changed");
			expect(case1.removed).toEqual([]);
			expect(case1.files.get("luna.nva")?.bytes.byteLength).toBe(590_763);

			// 2) File was populated between create:false and create:true.
			let aborted2 = false;
			const case2 = makeStatMockFs(
				() => {
					aborted2 = true;
				},
				(name, files) => {
					files.set(name, { bytes: new Uint8Array([9, 8, 7]), mtime: 1500, token: 99 });
				},
			);
			await expect(
				case2.fs.writeBytes("race-create.nva", new Uint8Array([1, 2, 3]), {
					assertBeforeCommit: () => {
						if (aborted2) throw new Error("account_changed");
					},
				}),
			).rejects.toThrow("account_changed");
			expect(case2.removed).toEqual([]);
			expect(case2.files.get("race-create.nva")?.bytes).toEqual(
				new Uint8Array([9, 8, 7]),
			);

			// 3) Entry was unlinked & replaced by a new empty file (isSameEntry=false) or mtime changed.
			let aborted3 = false;
			const case3 = makeStatMockFs((name, files) => {
				files.set(name, {
					bytes: new Uint8Array(0),
					mtime: 1000,
					token: case3.bumpToken(),
				});
				aborted3 = true;
			});
			await expect(
				case3.fs.writeBytes("replaced-empty.nva", new Uint8Array([1, 2, 3]), {
					assertBeforeCommit: () => {
						if (aborted3) throw new Error("account_changed");
					},
				}),
			).rejects.toThrow("account_changed");
			expect(case3.removed).toEqual([]);

			let aborted4 = false;
			const case4 = makeStatMockFs((name, files) => {
				files.set(name, {
					bytes: new Uint8Array(0),
					mtime: 2500,
					token: files.get(name)!.token,
				});
				aborted4 = true;
			});
			await expect(
				case4.fs.writeBytes("mtime-bumped.nva", new Uint8Array([1, 2, 3]), {
					assertBeforeCommit: () => {
						if (aborted4) throw new Error("account_changed");
					},
				}),
			).rejects.toThrow("account_changed");
			expect(case4.removed).toEqual([]);

			// Fallback (no FileSystemFileHandle.prototype.move): never invoke
			// `currentDir.removeEntry` after a metadata snapshot on abort, so a
			// concurrent file written between check and delete is always preserved.
			let aborted5 = false;
			const case5 = makeStatMockFs(() => {
				aborted5 = true;
			});
			await expect(
				case5.fs.writeBytes("orphan.nva", new Uint8Array([1, 2, 3]), {
					assertBeforeCommit: () => {
						if (aborted5) throw new Error("account_changed");
					},
				}),
			).rejects.toThrow("account_changed");
			expect(case5.removed).toEqual([]);
		});

		it("stages writes in an isolated OPFS temp directory and commits via atomic move()", async () => {
			interface MemDir {
				kind: "directory";
				name: string;
				dirs: Map<string, MemDir>;
				files: Map<string, { bytes: Uint8Array; locked: boolean }>;
				removed: string[];
			}
			const makeDir = (name: string): MemDir => ({
				kind: "directory",
				name,
				dirs: new Map(),
				files: new Map(),
				removed: [],
			});
			const rootNode = makeDir("root");
			const moveCalls: Array<{ from: string; toDir: string; toName: string }> = [];
			let moveError: Error | null = null;
			let onBeforeWriteClose: ((targetDir: MemDir, fileName: string) => void) | null = null;
			let onAfterMove: (() => void) | null = null;

			const wrapDir = (node: MemDir): WebFsDirectoryHandle & { __node: MemDir } => ({
				__node: node,
				async getDirectoryHandle(name: string, options?: { create?: boolean }) {
					let child = node.dirs.get(name);
					if (!child) {
						if (options?.create) {
							child = makeDir(name);
							node.dirs.set(name, child);
						} else {
							throw new DOMException("Not found", "NotFoundError");
						}
					}
					return wrapDir(child);
				},
				async getFileHandle(name: string, options?: { create?: boolean }) {
					if (!node.files.has(name)) {
						if (options?.create) {
							node.files.set(name, { bytes: new Uint8Array(0), locked: false });
						} else {
							throw new DOMException("Not found", "NotFoundError");
						}
					}
					const handle: WebFsFileHandle = {
						async getFile() {
							const f = node.files.get(name);
							if (!f) throw new DOMException("Not found", "NotFoundError");
							return {
								size: f.bytes.byteLength,
								async text() {
									return new TextDecoder().decode(f.bytes);
								},
								async arrayBuffer() {
									const copy = new Uint8Array(f.bytes.byteLength);
									copy.set(f.bytes);
									return copy.buffer;
								},
							};
						},
						async createWritable() {
							let staged = new Uint8Array(0);
							return {
								async write(data: string | Blob) {
									if (data instanceof Blob) {
										staged = new Uint8Array(await data.arrayBuffer());
									} else {
										staged = new TextEncoder().encode(String(data));
									}
								},
								async close() {
									const f = node.files.get(name);
									if (!f) throw new DOMException("Not found", "NotFoundError");
									f.bytes = staged;
									const nvaDir = rootNode.dirs
										.get("naia-adk")
										?.dirs.get("naia-settings")
										?.dirs.get("nva-files");
									if (nvaDir && onBeforeWriteClose) {
										onBeforeWriteClose(nvaDir, name);
									}
								},
								async abort() {},
							};
						},
						async move(destDir: WebFsDirectoryHandle, newName: string) {
							const destNode = (destDir as unknown as { __node: MemDir }).__node;
							moveCalls.push({ from: `${node.name}/${name}`, toDir: destNode.name, toName: newName });
							if (moveError) throw moveError;
							const f = node.files.get(name);
							if (!f) throw new DOMException("Not found", "NotFoundError");
							node.files.delete(name);
							destNode.files.set(newName, { bytes: new Uint8Array(f.bytes), locked: false });
							onAfterMove?.();
						},
					};
					return handle;
				},
				async removeEntry(name: string) {
					node.removed.push(name);
					if (node.files.has(name)) {
						node.files.delete(name);
						return;
					}
					if (node.dirs.has(name)) {
						node.dirs.delete(name);
						return;
					}
					throw new DOMException("Not found", "NotFoundError");
				},
				async *keys() {
					for (const k of node.dirs.keys()) yield k;
					for (const k of node.files.keys()) yield k;
				},
			});

			const prevHandle = (globalThis as { FileSystemFileHandle?: unknown }).FileSystemFileHandle;
			class FakeFileSystemFileHandle {
				move() {}
			}
			(globalThis as { FileSystemFileHandle?: unknown }).FileSystemFileHandle =
				FakeFileSystemFileHandle;

			try {
				const fs = createOpfsWebFs(() => Promise.resolve(wrapDir(rootNode)));
				const targetPath = "naia-adk/naia-settings/nva-files/luna-bg__v1.nva";
				const payload = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0xaa]);

				// 1) Abort before move() leaves NO orphan target file, removes temp dir,
				//    never calls currentDir.removeEntry, and never triggers commit hook.
				let abort1 = false;
				let committed1 = 0;
				const guard1 = () => {
					if (abort1) throw new Error("account_changed");
				};
				const unreg1 = registerWriteCommitHook(guard1, () => {
					committed1++;
				});
				onBeforeWriteClose = () => {
					abort1 = true;
				};
				await expect(
					fs.writeBytes(targetPath, payload, { assertBeforeCommit: guard1 }),
				).rejects.toThrow("account_changed");
				unreg1();
				const nvaDir = rootNode.dirs
					.get("naia-adk")!
					.dirs.get("naia-settings")!
					.dirs.get("nva-files")!;
				expect(nvaDir.files.has("luna-bg__v1.nva")).toBe(false);
				expect(nvaDir.removed).toEqual([]);
				expect(rootNode.dirs.get(".naia-write-tmp")?.dirs.size).toBe(0);
				expect(committed1).toBe(0);
				expect(moveCalls).toEqual([]);

				// 2) Concurrent identical-byte file survives abort before move().
				let abort2 = false;
				let committed2 = 0;
				const guard2 = () => {
					if (abort2) throw new Error("account_changed");
				};
				const unreg2 = registerWriteCommitHook(guard2, () => {
					committed2++;
				});
				onBeforeWriteClose = (dir, leaf) => {
					dir.files.set(leaf, { bytes: new Uint8Array(payload), locked: false });
					abort2 = true;
				};
				await expect(
					fs.writeBytes(targetPath, payload, { assertBeforeCommit: guard2 }),
				).rejects.toThrow("account_changed");
				unreg2();
				expect(nvaDir.files.get("luna-bg__v1.nva")?.bytes).toEqual(payload);
				expect(nvaDir.removed).toEqual([]);
				expect(committed2).toBe(0);
				expect(rootNode.dirs.get(".naia-write-tmp")?.dirs.size).toBe(0);

				// 3) move() failure (e.g. locked target) leaves prior file intact and does not commit.
				onBeforeWriteClose = null;
				moveError = new DOMException("Locked", "NoModificationAllowedError");
				let committed3 = 0;
				const guard3 = () => {};
				const unreg3 = registerWriteCommitHook(guard3, () => {
					committed3++;
				});
				const newerPayload = new Uint8Array([9, 8, 7]);
				await expect(
					fs.writeBytes(targetPath, newerPayload, { assertBeforeCommit: guard3 }),
				).rejects.toThrow("Locked");
				unreg3();
				moveError = null;
				expect(nvaDir.files.get("luna-bg__v1.nva")?.bytes).toEqual(payload);
				expect(committed3).toBe(0);
				expect(rootNode.dirs.get(".naia-write-tmp")?.dirs.size).toBe(0);

				// 4) Post-move assertBeforeCommit failure STILL notifies commit hook.
				let abort4 = false;
				let committed4 = 0;
				const guard4 = () => {
					if (abort4) throw new Error("account_changed");
				};
				const unreg4 = registerWriteCommitHook(guard4, () => {
					committed4++;
				});
				onAfterMove = () => {
					abort4 = true;
				};
				await expect(
					fs.writeBytes(targetPath, newerPayload, { assertBeforeCommit: guard4 }),
				).rejects.toThrow("account_changed");
				unreg4();
				onAfterMove = null;
				expect(committed4).toBe(1);
				expect(nvaDir.files.get("luna-bg__v1.nva")?.bytes).toEqual(newerPayload);
				expect(rootNode.dirs.get(".naia-write-tmp")?.dirs.size).toBe(0);
			} finally {
				if (prevHandle === undefined) {
					delete (globalThis as { FileSystemFileHandle?: unknown }).FileSystemFileHandle;
				} else {
					(globalThis as { FileSystemFileHandle?: unknown }).FileSystemFileHandle =
						prevHandle;
				}
			}
		});
	});
});
