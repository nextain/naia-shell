import { afterEach, describe, expect, it, vi } from "vitest";
import { makeOpfsReadFs } from "../opfs-read-fs";
import {
	OPFS_WORK_MAX_FILE_BYTES,
	OPFS_WORK_WRITE_TOOL_NAMES,
	makeOpfsWorkWriteTools,
	validateOpfsWorkPath,
	type OpfsWritableDirectoryHandleLike,
	type OpfsWritableFileHandleLike,
} from "../opfs-work-write-tools";

function makeNotFoundError(name: string): Error {
	return Object.assign(new Error(`Not found: ${name}`), {
		name: "NotFoundError",
	});
}

function makeTypeMismatchError(name: string): Error {
	return Object.assign(new Error(`Type mismatch: ${name}`), {
		name: "TypeMismatchError",
	});
}

interface MemDirNode {
	kind: "directory";
	children: Map<string, MemNode>;
}

interface MemFileNode {
	kind: "file";
	content: string;
}

type MemNode = MemDirNode | MemFileNode;

function createInMemoryOpfsRoot() {
	const rootNode: MemDirNode = { kind: "directory", children: new Map() };

	function wrapFile(fileNode: MemFileNode): OpfsWritableFileHandleLike {
		return {
			async getFile() {
				const size = new TextEncoder().encode(fileNode.content).byteLength;
				return {
					size,
					async text() {
						return fileNode.content;
					},
				};
			},
			async createWritable() {
				let buffer = "";
				return {
					async write(data: string | Uint8Array) {
						buffer +=
							typeof data === "string"
								? data
								: new TextDecoder().decode(data);
					},
					async close() {
						fileNode.content = buffer;
					},
				};
			},
		};
	}

	function wrapDir(dirNode: MemDirNode): OpfsWritableDirectoryHandleLike & {
		values(): AsyncIterable<{ kind: "file" | "directory"; name: string }>;
	} {
		return {
			async getDirectoryHandle(name: string, options?: { create?: boolean }) {
				const existing = dirNode.children.get(name);
				if (existing) {
					if (existing.kind !== "directory") {
						throw makeTypeMismatchError(name);
					}
					return wrapDir(existing);
				}
				if (options?.create) {
					const created: MemDirNode = {
						kind: "directory",
						children: new Map(),
					};
					dirNode.children.set(name, created);
					return wrapDir(created);
				}
				throw makeNotFoundError(name);
			},
			async getFileHandle(name: string, options?: { create?: boolean }) {
				const existing = dirNode.children.get(name);
				if (existing) {
					if (existing.kind !== "file") {
						throw makeTypeMismatchError(name);
					}
					return wrapFile(existing);
				}
				if (options?.create) {
					const created: MemFileNode = { kind: "file", content: "" };
					dirNode.children.set(name, created);
					return wrapFile(created);
				}
				throw makeNotFoundError(name);
			},
			async *values() {
				for (const [name, node] of dirNode.children.entries()) {
					yield { kind: node.kind, name };
				}
			},
		};
	}

	return {
		rootNode,
		getRoot: async () => wrapDir(rootNode),
	};
}

describe("OPFS work/ write_file & edit_file tools", () => {
	afterEach(() => {
		vi.unstubAllGlobals();
		vi.unstubAllEnvs();
	});

	it("writes and edits files inside work/ and reads them back via makeOpfsReadFs", async () => {
		const { getRoot } = createInMemoryOpfsRoot();
		const tools = makeOpfsWorkWriteTools({ getRoot });
		const readFs = makeOpfsReadFs(getRoot as never);

		expect(tools.specs().map((s) => s.name)).toEqual([...OPFS_WORK_WRITE_TOOL_NAMES]);

		// Module 4 / Module 5: create work/index.html
		const writeRes = await tools.execute(
			{
				id: "call-1",
				name: "write_file",
				args: {
					path: "work/index.html",
					content: "<!doctype html><h1>Hello</h1><p>Score: 0</p>",
				},
			},
			{},
		);
		expect(writeRes.isError).toBeFalsy();
		expect(JSON.parse(writeRes.output)).toMatchObject({
			ok: true,
			path: "work/index.html",
		});

		expect(await readFs.readText(["work", "index.html"])).toBe(
			"<!doctype html><h1>Hello</h1><p>Score: 0</p>",
		);

		// Edit work/index.html preserving special replacement tokens like $&
		const editRes = await tools.execute(
			{
				id: "call-2",
				name: "edit_file",
				args: {
					path: "./work/index.html",
					old_text: "Score: 0",
					new_text: "Score: $& + 10",
				},
			},
			{},
		);
		expect(editRes.isError).toBeFalsy();
		expect(JSON.parse(editRes.output)).toMatchObject({
			ok: true,
			path: "work/index.html",
			replacements: 1,
		});
		expect(await readFs.readText(["work", "index.html"])).toBe(
			"<!doctype html><h1>Hello</h1><p>Score: $& + 10</p>",
		);

		// Nested subdirectory + replace_all
		const nestedWrite = await tools.execute(
			{
				id: "call-3",
				name: "write_file",
				args: {
					path: "work/docs/plan.md",
					content: "TODO item 1\nTODO item 2\n",
				},
			},
			{},
		);
		expect(nestedWrite.isError).toBeFalsy();

		const ambiguousEdit = await tools.execute(
			{
				id: "call-4",
				name: "edit_file",
				args: {
					path: "work/docs/plan.md",
					old_text: "TODO",
					new_text: "DONE",
				},
			},
			{},
		);
		expect(ambiguousEdit.isError).toBe(true);

		const replaceAllEdit = await tools.execute(
			{
				id: "call-5",
				name: "edit_file",
				args: {
					path: "work/docs/plan.md",
					old_text: "TODO",
					new_text: "DONE",
					replace_all: true,
				},
			},
			{},
		);
		expect(replaceAllEdit.isError).toBeFalsy();
		expect(JSON.parse(replaceAllEdit.output)).toMatchObject({
			ok: true,
			replacements: 2,
		});
		expect(await readFs.readText(["work", "docs", "plan.md"])).toBe(
			"DONE item 1\nDONE item 2\n",
		);
	});

	it("blocks path traversal (..), absolute paths, and any path outside work/", async () => {
		const { getRoot } = createInMemoryOpfsRoot();
		const tools = makeOpfsWorkWriteTools({ getRoot });

		const forbiddenPaths = [
			"../secret.txt",
			"work/../AGENTS.md",
			"work/sub/../../naia-settings/config.json",
			"work/./index.html",
			"/work/index.html",
			"\\work\\index.html",
			"~/work/index.html",
			"C:\\work\\index.html",
			"opfs://naia-adk/work/index.html",
			"file:///work/index.html",
			"AGENTS.md",
			"naia-settings/config.json",
			"memory/secret.md",
			"work2/index.html",
			"work",
			"work/",
			"work//index.html",
			"work/bad\0name.txt",
			"",
			"   ",
		];

		for (const badPath of forbiddenPaths) {
			expect(validateOpfsWorkPath(badPath).ok, `expected reject: ${badPath}`).toBe(
				false,
			);
			const wRes = await tools.execute(
				{
					id: "w-bad",
					name: "write_file",
					args: { path: badPath, content: "pwned" },
				},
				{},
			);
			expect(wRes.isError, `write_file should fail for ${badPath}`).toBe(true);

			const eRes = await tools.execute(
				{
					id: "e-bad",
					name: "edit_file",
					args: { path: badPath, old_text: "a", new_text: "b" },
				},
				{},
			);
			expect(eRes.isError, `edit_file should fail for ${badPath}`).toBe(true);
		}
	});

	it("enforces 1MB UTF-8 file size limit on write_file and edit_file", async () => {
		const { getRoot } = createInMemoryOpfsRoot();
		const tools = makeOpfsWorkWriteTools({ getRoot });

		const oversizedAscii = "a".repeat(OPFS_WORK_MAX_FILE_BYTES + 1);
		const resAscii = await tools.execute(
			{
				id: "size-1",
				name: "write_file",
				args: { path: "work/too-big.txt", content: oversizedAscii },
			},
			{},
		);
		expect(resAscii.isError).toBe(true);
		expect(resAscii.output).toContain("exceeds");

		// Korean char is 3 bytes in UTF-8: 350_000 chars = 1,050,000 bytes > 1 MiB
		const oversizedKorean = "가".repeat(350_000);
		const resKorean = await tools.execute(
			{
				id: "size-2",
				name: "write_file",
				args: { path: "work/too-big-ko.txt", content: oversizedKorean },
			},
			{},
		);
		expect(resKorean.isError).toBe(true);

		// Edit growing past custom maxBytes is also blocked
		const smallCapTools = makeOpfsWorkWriteTools({ getRoot, maxBytes: 32 });
		const initRes = await smallCapTools.execute(
			{
				id: "size-3",
				name: "write_file",
				args: { path: "work/small.txt", content: "hello" },
			},
			{},
		);
		expect(initRes.isError).toBeFalsy();

		const growRes = await smallCapTools.execute(
			{
				id: "size-4",
				name: "edit_file",
				args: {
					path: "work/small.txt",
					old_text: "hello",
					new_text: "x".repeat(40),
				},
			},
			{},
		);
		expect(growRes.isError).toBe(true);
		expect(growRes.output).toContain("exceeds");
	});

	it("rejects empty old_text, missing files (NotFoundError), existing files > 1MB, and aborts writable on write failure", async () => {
		const { getRoot } = createInMemoryOpfsRoot();
		const tools = makeOpfsWorkWriteTools({ getRoot });

		// Empty old_text
		const emptyOld = await tools.execute(
			{
				id: "e-empty",
				name: "edit_file",
				args: { path: "work/a.txt", old_text: "", new_text: "x" },
			},
			{},
		);
		expect(emptyOld.isError).toBe(true);
		expect(emptyOld.output).toContain("old_text");

		// NotFoundError on missing file
		const missing = await tools.execute(
			{
				id: "e-missing",
				name: "edit_file",
				args: { path: "work/does-not-exist.txt", old_text: "a", new_text: "b" },
			},
			{},
		);
		expect(missing.isError).toBe(true);
		expect(missing.output).toContain("not found");

		// Existing file > 1MB rejected before reading/editing
		const oversizedExistingRoot = {
			async getDirectoryHandle() {
				return this;
			},
			async getFileHandle() {
				return {
					async getFile() {
						return {
							size: OPFS_WORK_MAX_FILE_BYTES + 100,
							async text() {
								return "huge";
							},
						};
					},
					async createWritable() {
						throw new Error("should not be called");
					},
				};
			},
		};
		const oversizedTools = makeOpfsWorkWriteTools({
			getRoot: async () => oversizedExistingRoot,
		});
		const oversizedEdit = await oversizedTools.execute(
			{
				id: "e-existing-big",
				name: "edit_file",
				args: { path: "work/huge.txt", old_text: "huge", new_text: "small" },
			},
			{},
		);
		expect(oversizedEdit.isError).toBe(true);
		expect(oversizedEdit.output).toContain("exceeds");

		// P2-3: writable.write() failure triggers writable.abort() cleanup
		const abortSpy = vi.fn(async () => {});
		const failingWriteRoot = {
			async getDirectoryHandle() {
				return this;
			},
			async getFileHandle() {
				return {
					async getFile() {
						return { size: 0, async text() { return ""; } };
					},
					async createWritable() {
						return {
							async write() {
								throw new Error("QuotaExceededError");
							},
							async close() {},
							abort: abortSpy,
						};
					},
				};
			},
		};
		const failTools = makeOpfsWorkWriteTools({
			getRoot: async () => failingWriteRoot,
		});
		const failRes = await failTools.execute(
			{
				id: "w-fail",
				name: "write_file",
				args: { path: "work/fail.txt", content: "hello" },
			},
			{},
		);
		expect(failRes.isError).toBe(true);
		expect(abortSpy).toHaveBeenCalledTimes(1);
	});

	it("agent-worker does NOT expose write_file/edit_file in kiosk demo mode", async () => {
		vi.resetModules();
		const startBrowserAgentMock = vi.fn((_opts?: unknown) => ({
			stop: vi.fn(),
		}));
		vi.doMock("@naia-agent/composition/browser-agent.js", () => ({
			BROWSER_READ_TOOL_NAMES: ["read_file"],
			DEFAULT_CONVERSATION_MAX_TOKENS: 64_000,
			makeAnchoredBrowserCompaction: vi.fn(() => ({
				compact: vi.fn(async () => ({ recap: "", droppedCount: 0 })),
			})),
			makeBrowserReadTools: vi.fn(() => ({
				specs: () => [{ name: "read_file", description: "", parameters: {} }],
				execute: vi.fn(async () => ({ output: "" })),
			})),
			makePersonaSourceStore: vi.fn(() => ({ load: () => ({ personaText: "" }) })),
			makeWebLLMProvider: vi.fn(),
			makeWorkspaceContextStore: vi.fn(() => ({})),
			startBrowserAgent: startBrowserAgentMock,
		}));
		vi.doMock("@naia-agent/adapters/knowledge-skill.js", () => ({
			makeKnowledgeSkillsExecutor: vi.fn(() => ({
				specs: () => [],
				execute: vi.fn(async () => ({ output: "" })),
			})),
		}));
		vi.doMock("../web-app-tools", () => ({
			WEB_APP_TOOL_NAMES: ["get_time"],
			WEB_TIME_TOOL_NAME: "get_time",
			makeWebTimeExecutor: vi.fn(() => ({
				specs: () => [],
				execute: vi.fn(async () => ({ output: "" })),
			})),
			withWebAppTools: vi.fn((base: unknown) => base),
		}));
		vi.doMock("../web-memory-knowledge-tools", () => ({
			WEB_MEMORY_KNOWLEDGE_TOOL_NAMES: [],
			withWebMemoryKnowledgeTools: vi.fn((base: unknown) => base),
		}));

		const outer = new MessageChannel();
		const inner = new MessageChannel();
		const worker = Object.assign(new EventTarget(), { postMessage: vi.fn() });
		const notFound = async () => {
			throw new DOMException("missing", "NotFoundError");
		};

		vi.stubEnv("MODE", "web");
		vi.stubEnv("VITE_NAIA_KIOSK_DEMO", "1");
		vi.stubGlobal("self", worker);
		vi.stubGlobal(
			"MessageChannel",
			function () {
				return inner;
			},
		);
		vi.stubGlobal("navigator", {
			storage: {
				getDirectory: vi.fn(async () => ({
					getDirectoryHandle: notFound,
					getFileHandle: notFound,
				})),
			},
		});

		try {
			await import("../agent-worker");
			worker.dispatchEvent(
				new MessageEvent("message", {
					data: { kind: "naia-agent-connect", model: null },
					ports: [outer.port1],
				}),
			);
			const agentOpts = startBrowserAgentMock.mock.calls[0]?.[0] as
				| { toolExecutor?: { specs: () => Array<{ name: string }> } }
				| undefined;
			const toolNames = agentOpts?.toolExecutor?.specs().map((s) => s.name) ?? [];
			expect(toolNames).not.toContain("write_file");
			expect(toolNames).not.toContain("edit_file");
		} finally {
			outer.port1.close();
			outer.port2.close();
			inner.port1.close();
			inner.port2.close();
		}
	});
});
