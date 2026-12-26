import { describe, expect, it } from "vitest";
import { createMemoryWebFs, type WebFs } from "../../../lib/web-runtime/web-fs";
import { canPasteInto, createClipboardEntry, normalizeWorkspaceRelPath, pasteWorkspaceClipboard, resolveClipboardOnScopeChange, scopesMatch, type WorkspaceClipboardMode, type WorkspaceClipboardScope } from "../workspaceClipboard";

const scope: WorkspaceClipboardScope = { backend: "opfs", deviceId: "one", workspaceId: "work", epoch: 1 };
const bytes = new Uint8Array([0, 255, 12, 128]);
function entry(mode: WorkspaceClipboardMode, rel = "src/a", isDir = false) {
	return createClipboardEntry(mode, rel, isDir, scope)!;
}
async function setup() {
	const fs = createMemoryWebFs();
	await fs.ensureDir("src/nested/empty");
	await fs.ensureDir("dest");
	await fs.writeBytes("src/a", bytes);
	await fs.writeBytes("src/nested/b", new Uint8Array([9]));
	return fs;
}
function paste(fs: WebFs, mode: WorkspaceClipboardMode, rel = "src/a", isDir = false, extra: Partial<Parameters<typeof pasteWorkspaceClipboard>[0]> = {}) {
	return pasteWorkspaceClipboard({ fs, entry: entry(mode, rel, isDir), targetFolderRel: "dest", currentScope: scope, ...extra });
}
describe("workspace clipboard", () => {
	it("copies binary files and retains the source", async () => {
		const fs = await setup();
		expect(await paste(fs, "copy")).toMatchObject({ ok: true, copiedFiles: 1, sourceDeleted: false });
		expect(await fs.readBytes!("dest/a")).toEqual(bytes);
		expect(await fs.readBytes!("src/a")).toEqual(bytes);
	});
	it("cuts only after writing", async () => {
		const fs = await setup(); const calls: string[] = [];
		const write = fs.writeBytes.bind(fs); const remove = fs.removeFile!.bind(fs);
		fs.writeBytes = async (...args) => { calls.push("write"); await write(...args); };
		fs.removeFile = async (...args) => { calls.push("remove"); await remove(...args); };
		expect(await paste(fs, "cut")).toMatchObject({ ok: true, sourceDeleted: true });
		expect(calls).toEqual(["write", "remove"]);
		expect(await fs.exists("src/a")).toBe(false);
	});
	it.each(["copy", "cut"] as const)("recursively %ss including empty directories", async (mode) => {
		const fs = await setup();
		expect(await paste(fs, mode, "src", true)).toMatchObject({ ok: true, copiedFiles: 2, createdDirs: 3 });
		expect(await fs.readBytes!("dest/src/a")).toEqual(bytes);
		expect(await fs.readBytes!("dest/src/nested/b")).toEqual(new Uint8Array([9]));
		expect(await fs.exists("dest/src/nested/empty")).toBe(true);
		expect(await fs.exists("src")).toBe(mode === "copy");
	});
	it.each([["copy", false], ["copy", true], ["cut", false], ["cut", true]] as const)("refuses existing destination (%s, directory=%s)", async (mode, isDir) => {
		const fs = await setup();
		if (isDir) await fs.writeBytes("dest/src/keep", new Uint8Array([42])); else await fs.writeBytes("dest/a", new Uint8Array([42]));
		expect(await paste(fs, mode, isDir ? "src" : "src/a", isDir)).toMatchObject({ ok: false, code: "dest_exists", rolledBack: false });
		expect(await fs.readBytes!(isDir ? "dest/src/keep" : "dest/a")).toEqual(new Uint8Array([42]));
		expect(await fs.exists("src/a")).toBe(true);
	});
	it.each(["copy", "cut"] as const)("supports lazy directory creation for nested %s", async (mode) => {
		const fs = createMemoryWebFs();
		await fs.writeBytes("src/nested/deep/b", bytes);
		await fs.ensureDir("dest");
		fs.ensureDir = async () => {};
		expect(await paste(fs, mode, "src", true)).toMatchObject({ ok: true, copiedFiles: 1, sourceDeleted: mode === "cut" });
		expect(await fs.readBytes!("dest/src/nested/deep/b")).toEqual(bytes);
		expect(await fs.exists("src")).toBe(mode === "copy");
	});
	it.each([false, true])("preserves source when lazy adapter cannot create empty folders (mixed=%s)", async (mixed) => {
		const fs = createMemoryWebFs();
		await fs.ensureDir("src/empty"); await fs.ensureDir("dest");
		if (mixed) await fs.writeBytes("src/nested/b", bytes);
		fs.ensureDir = async () => {};
		expect(await paste(fs, "cut", "src", true)).toMatchObject({ ok: false, code: "copy_failed", sourceStillPresent: true });
		expect(await fs.exists("src/empty")).toBe(true);
		if (mixed) expect(await fs.readBytes!("src/nested/b")).toEqual(bytes);
	});
	it("rejects a file marked as a directory without deleting it", async () => {
		const fs = await setup();
		expect(await paste(fs, "cut", "src/a", true)).toMatchObject({ ok: false, code: "source_read_failed" });
		expect(await fs.readBytes!("src/a")).toEqual(bytes);
		expect(await fs.exists("dest/a")).toBe(false);
	});
	it("rejects missing nested bytes during snapshot without touching the source", async () => {
		const fs = await setup(); const read = fs.readBytes!.bind(fs);
		fs.readBytes = async (p) => p === "src/nested/b" ? null : read(p);
		expect(await paste(fs, "cut", "src", true)).toMatchObject({ ok: false, code: "source_read_failed", sourceStillPresent: true });
		expect(await fs.exists("dest/src")).toBe(false); expect(await fs.exists("src/nested/b")).toBe(true);
	});
	it("rolls back a partial failed write", async () => {
		const fs = await setup(); const write = fs.writeBytes.bind(fs); let count = 0;
		fs.writeBytes = async (...args) => { if (++count === 2) { await write(...args); throw Error("write failed"); } await write(...args); };
		expect(await paste(fs, "cut", "src", true)).toMatchObject({ ok: false, code: "copy_failed", rolledBack: true });
		expect(await fs.exists("dest/src")).toBe(false); expect(await fs.exists("src/nested/b")).toBe(true);
	});
	it.each(["copy", "cut"] as const)("rejects %s into self and descendant", (mode) => {
		for (const target of ["src", "src/nested"]) expect(canPasteInto(entry(mode, "src", true), target, scope)).toMatchObject({ ok: false, code: "cycle_forbidden" });
	});
	it("handles the same parent safely", async () => {
		const fs = await setup(); let writes = 0; fs.writeBytes = async () => { writes++; }; fs.removeFile = async () => { writes++; };
		expect(await paste(fs, "cut", "src/a", false, { targetFolderRel: "src" })).toMatchObject({ ok: true, noop: true });
		expect(await paste(fs, "copy", "src/a", false, { targetFolderRel: "src" })).toMatchObject({ ok: false, code: "dest_exists" });
		expect(writes).toBe(0);
	});
	it("protects cut but allows copy of protected files", async () => {
		const fs = await setup(); const isProtectedRootPath = () => true;
		expect(await paste(fs, "cut", "src/a", false, { isProtectedRootPath })).toMatchObject({ ok: false, code: "protected_source" });
		expect(await paste(fs, "copy", "src/a", false, { isProtectedRootPath })).toMatchObject({ ok: true });
	});
	it.each([{ backend: "bridge" }, { deviceId: "two" }, { workspaceId: "other" }, { epoch: 2 }] as Partial<WorkspaceClipboardScope>[])("invalidates changed scope %o", (change) => {
		const next = { ...scope, ...change }; const e = entry("copy");
		expect(resolveClipboardOnScopeChange(e, next)).toBeNull();
		expect(canPasteInto(e, "dest", next)).toMatchObject({ ok: false, code: "scope_changed" });
	});
	it("normalizes optional scope fields", () => expect(scopesMatch({ backend: "opfs" }, { backend: "opfs", deviceId: null, workspaceId: null, epoch: 0 })).toBe(true));
	it("rolls back on a mid-copy scope change", async () => {
		const fs = await setup(); let live: WorkspaceClipboardScope = scope; const write = fs.writeBytes.bind(fs);
		fs.writeBytes = async (...args) => { await write(...args); live = { ...scope, deviceId: "other" }; };
		expect(await paste(fs, "cut", "src", true, { getCurrentScope: () => live })).toMatchObject({ ok: false, code: "scope_changed", rolledBack: true });
		expect(await fs.exists("src/nested/b")).toBe(true); expect(await fs.exists("dest/src")).toBe(false);
	});
	it("rolls back when scope changes immediately before source deletion", async () => {
		const fs = await setup(); let calls = 0;
		expect(await paste(fs, "cut", "src/a", false, { getCurrentScope: () => ++calls >= 3 ? { ...scope, epoch: 3 } : scope })).toMatchObject({ ok: false, code: "scope_changed", rolledBack: true });
		expect(await fs.exists("src/a")).toBe(true); expect(await fs.exists("dest/a")).toBe(false);
	});
	it.each(["missing", "throws"])("preserves destination if source delete %s", async (kind) => {
		const fs = await setup(); fs.removeFile = kind === "missing" ? undefined : async () => { throw Error("delete"); };
		expect(await paste(fs, "cut")).toMatchObject({ ok: false, code: "source_delete_failed", sourceStillPresent: true });
		expect(await fs.readBytes!("dest/a")).toEqual(bytes); expect(await fs.readBytes!("src/a")).toEqual(bytes);
	});
	it.each(["copy", "cut"] as const)("maps all filesystem paths during directory %s", async (mode) => {
		const fs = createMemoryWebFs(); await fs.ensureDir("prefix/src/nested"); await fs.ensureDir("prefix/dest"); await fs.writeBytes("prefix/src/nested/a", bytes);
		const seen: Array<[string, string]> = [];
		for (const method of ["exists", "listItems", "readBytes", "writeBytes", "ensureDir", "removeDir"] as const) {
			const original = fs[method]!.bind(fs) as (...args: any[]) => Promise<any>;
			(fs as any)[method] = async (...args: any[]) => { seen.push([method, args[0]]); return original(...args); };
		}
		expect(await paste(fs, mode, "src", true, { toFsPath: (p) => p ? `prefix/${p}` : "prefix", verifyReadback: true })).toMatchObject({ ok: true });
		expect(seen.every(([, p]) => p === "prefix" || p.startsWith("prefix/"))).toBe(true);
		expect(seen).toContainEqual(["listItems", "prefix/src/nested"]);
		expect(seen).toContainEqual(["ensureDir", "prefix/dest/src/nested"]);
		expect(seen).toContainEqual(["writeBytes", "prefix/dest/src/nested/a"]);
		if (mode === "cut") expect(seen).toContainEqual(["removeDir", "prefix/src"]);
	});
	it.each(["../x", "/abs", "a\\b", "a//b", "a/./b", "a/\u0000b"])("rejects invalid path %s", (raw) => {
		expect(normalizeWorkspaceRelPath(raw)).toBeNull(); expect(createClipboardEntry("copy", raw, false, scope)).toBeNull();
		expect(canPasteInto(entry("copy"), raw, scope)).toMatchObject({ ok: false, code: "invalid_path" });
	});
});
