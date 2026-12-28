import type { WebFs } from "../../lib/web-runtime/web-fs";

export type WorkspaceClipboardMode = "cut" | "copy";
export interface WorkspaceClipboardScope {
	backend: "opfs" | "bridge" | "desktop";
	deviceId?: string | null;
	workspaceId?: string | null;
	epoch?: number;
}
export interface WorkspaceClipboardEntry {
	mode: WorkspaceClipboardMode;
	relPath: string;
	isDir: boolean;
	scope: WorkspaceClipboardScope;
}

export function scopesMatch(a: WorkspaceClipboardScope, b: WorkspaceClipboardScope): boolean {
	return a.backend === b.backend && (a.deviceId ?? null) === (b.deviceId ?? null) &&
		(a.workspaceId ?? null) === (b.workspaceId ?? null) && (a.epoch ?? 0) === (b.epoch ?? 0);
}
export function resolveClipboardOnScopeChange(entry: WorkspaceClipboardEntry | null, nextScope: WorkspaceClipboardScope): WorkspaceClipboardEntry | null {
	return entry && scopesMatch(entry.scope, nextScope) ? entry : null;
}
export function normalizeWorkspaceRelPath(raw: string): string | null {
	if (typeof raw !== "string" || !raw || raw.startsWith("/") || /[\\\x00-\x1f\x7f]/.test(raw)) return null;
	const path = raw.replace(/\/+$/, "");
	if (!path || path.split("/").some((part) => !part || part === "." || part === "..")) return null;
	return path;
}
export function normalizeTargetFolderRel(raw: string): string | null {
	return raw === "" ? "" : normalizeWorkspaceRelPath(raw);
}
export function createClipboardEntry(mode: WorkspaceClipboardMode, relPath: string, isDir: boolean, scope: WorkspaceClipboardScope): WorkspaceClipboardEntry | null {
	const path = normalizeWorkspaceRelPath(relPath);
	if (!path || (mode !== "cut" && mode !== "copy") || typeof isDir !== "boolean" || !scope) return null;
	return { mode, relPath: path, isDir, scope: { ...scope } };
}
export function isSelfOrDescendantPath(sourceRelPath: string, targetFolderRel: string): boolean {
	return targetFolderRel === sourceRelPath || targetFolderRel.startsWith(`${sourceRelPath}/`);
}
export type FailureCode = "invalid_path" | "scope_changed" | "protected_source" | "cycle_forbidden" | "dest_exists" | "source_read_failed" | "copy_failed" | "source_delete_failed";
export type GuardResult = { ok: true; destRelPath: string; noop: boolean } | { ok: false; code: FailureCode; message: string };
const failure = (code: FailureCode, message: string): GuardResult => ({ ok: false, code, message });
export function canPasteInto(entry: WorkspaceClipboardEntry, targetFolderRel: string, currentScope: WorkspaceClipboardScope, options?: { isProtectedRootPath?: (rel: string) => boolean }): GuardResult {
	const source = entry && normalizeWorkspaceRelPath(entry.relPath);
	const target = normalizeTargetFolderRel(targetFolderRel);
	if (!source || target === null || !entry.scope || !currentScope || (entry.mode !== "cut" && entry.mode !== "copy") || typeof entry.isDir !== "boolean") return failure("invalid_path", "Invalid clipboard path or entry");
	if (!scopesMatch(entry.scope, currentScope)) return failure("scope_changed", "Clipboard scope changed");
	if (entry.mode === "cut" && options?.isProtectedRootPath?.(source)) return failure("protected_source", "Source is protected");
	if (entry.isDir && isSelfOrDescendantPath(source, target)) return failure("cycle_forbidden", "Cannot paste a folder inside itself");
	const name = source.split("/").pop()!;
	const destRelPath = target ? `${target}/${name}` : name;
	if (destRelPath === source) return entry.mode === "cut" ? { ok: true, destRelPath, noop: true } : failure("dest_exists", "Destination already exists");
	return { ok: true, destRelPath, noop: false };
}

export type PasteInput = {
	fs: WebFs; entry: WorkspaceClipboardEntry; targetFolderRel: string; currentScope: WorkspaceClipboardScope;
	getCurrentScope?: () => WorkspaceClipboardScope; toFsPath?: (rel: string) => string;
	isProtectedRootPath?: (rel: string) => boolean; verifyReadback?: boolean;
};
export type PasteResult = { ok: true; mode: WorkspaceClipboardMode; destRelPath: string; noop: boolean; copiedFiles: number; createdDirs: number; sourceDeleted: boolean } | {
	ok: false; code: FailureCode; message: string; destRelPath?: string; failedPath?: string;
	rolledBack?: boolean; rollbackErrors?: string[]; sourceStillPresent?: boolean;
};
class PasteError extends Error {
	constructor(public code: FailureCode, public path: string, message: string) { super(message); }
}
export async function pasteWorkspaceClipboard(input: PasteInput): Promise<PasteResult> {
	const { fs, entry } = input;
	const guard = canPasteInto(entry, input.targetFolderRel, input.currentScope, input);
	if (!guard.ok) return guard;
	const { destRelPath } = guard;
	const path = input.toFsPath ?? ((rel: string) => rel);
	const source = normalizeWorkspaceRelPath(entry.relPath)!;
	const files: string[] = [];
	const dirs: string[] = [];
	const snapshot: Array<{ suffix: string; bytes?: Uint8Array }> = [];
	let failedPath = source;
	const checkScope = () => {
		if (!scopesMatch(entry.scope, input.getCurrentScope?.() ?? input.currentScope)) throw new PasteError("scope_changed", failedPath, "Clipboard scope changed");
	};
	const rollback = async () => {
		const errors: string[] = [];
		for (const [paths, remove] of [[files, fs.removeFile], [dirs, fs.removeDir]] as const) {
			for (const rel of [...paths].reverse()) {
				try {
					if (!remove) throw new Error("Removal method unavailable");
					await remove.call(fs, path(rel), { userInitiated: true });
				} catch (error) { errors.push(`${rel}: ${String(error)}`); }
			}
		}
		return errors;
	};
	try {
		checkScope();
		if (guard.noop) return { ok: true, mode: entry.mode, destRelPath, noop: true, copiedFiles: 0, createdDirs: 0, sourceDeleted: false };
		if (!fs.listItems) throw new PasteError("source_read_failed", source, "Directory listing unavailable");
		const target = normalizeTargetFolderRel(input.targetFolderRel)!;
		const name = destRelPath.split("/").pop()!;
		const listed = (await fs.listItems(path(target))).some((item) => item.name === name);
		const exists = await fs.exists(path(destRelPath));
		if (listed || exists) {
			return { ok: false, code: "dest_exists", message: "Destination already exists", destRelPath, rolledBack: false, sourceStillPresent: true };
		}
		const collect = async (rel: string, suffix: string, isDir: boolean): Promise<void> => {
			failedPath = rel;
			if (isDir) {
				if (!await fs.exists(path(rel))) throw new PasteError("source_read_failed", rel, "Source directory missing");
				if (rel === source) {
					const parts = rel.split("/");
					const sourceName = parts.pop()!;
					const sourceItem = (await fs.listItems!(path(parts.join("/")))).find((item) => item.name === sourceName);
					if (sourceItem?.kind === "file") throw new PasteError("source_read_failed", rel, "Source is not a directory");
				}
				snapshot.push({ suffix });
				const children = await fs.listItems!(path(rel));
				const seen = new Set<string>();
				for (const child of children) {
					if (typeof child.name !== "string" || normalizeWorkspaceRelPath(child.name) !== child.name || child.name.includes("/") || (child.kind !== "file" && child.kind !== "directory") || seen.has(child.name)) throw new PasteError("source_read_failed", rel, "Invalid directory entry");
					seen.add(child.name);
					await collect(`${rel}/${child.name}`, `${suffix}/${child.name}`, child.kind === "directory");
				}
			} else {
				if (!fs.readBytes) throw new PasteError("source_read_failed", rel, "Binary reads unavailable");
				const bytes = await fs.readBytes(path(rel));
				if (!(bytes instanceof Uint8Array)) throw new PasteError("source_read_failed", rel, "Source file could not be read");
				snapshot.push({ suffix, bytes: new Uint8Array(bytes) });
			}
		};
		try { await collect(source, "", entry.isDir); } catch (error) {
			if (error instanceof PasteError) throw error;
			throw new PasteError("source_read_failed", failedPath, String(error));
		}
		for (const item of snapshot) {
			failedPath = `${destRelPath}${item.suffix}`;
			checkScope();
			// Record before mutation: a throwing adapter may have partially created it.
			if (item.bytes === undefined) {
				dirs.push(failedPath);
				await fs.ensureDir(path(failedPath), { userInitiated: true });
			} else {
				files.push(failedPath);
				await fs.writeBytes(path(failedPath), item.bytes, {
					userInitiated: true,
				});
				if (input.verifyReadback) {
					const written = await fs.readBytes?.(path(failedPath));
					if (!written || written.length !== item.bytes.length || written.some((value, i) => value !== item.bytes![i])) throw new Error("Write verification failed");
				}
			}
		}
		// Some adapters create directories only when a child file is written.
		// Reject unmaterialized empty directories before reporting success or deleting the source.
		for (const dir of dirs) {
			failedPath = dir;
			if (!await fs.exists(path(dir))) throw new Error("Directory creation failed");
		}
		if (entry.mode === "cut") {
			const remove = entry.isDir ? fs.removeDir : fs.removeFile;
			try {
				if (!remove) throw new Error("Source removal unavailable");
				checkScope();
				await remove.call(fs, path(source), { userInitiated: true });
			} catch (error) {
				if (error instanceof PasteError) throw error;
				return { ok: false, code: "source_delete_failed", destRelPath, sourceStillPresent: true, message: String(error) };
			}
		} else checkScope();
		return { ok: true, mode: entry.mode, destRelPath, noop: false, copiedFiles: files.length, createdDirs: dirs.length, sourceDeleted: entry.mode === "cut" };
	} catch (error) {
		const rollbackErrors = await rollback();
		return { ok: false, code: error instanceof PasteError ? error.code : "copy_failed", failedPath: error instanceof PasteError ? error.path : failedPath, destRelPath, rolledBack: rollbackErrors.length === 0, rollbackErrors, sourceStillPresent: true, message: error instanceof Error ? error.message : String(error) };
	}
}
