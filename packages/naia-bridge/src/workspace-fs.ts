import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export class WorkspaceFsError extends Error {
	readonly status: number;
	readonly code: string;

	constructor(status: number, code: string, message: string) {
		super(message);
		this.name = "WorkspaceFsError";
		this.status = status;
		this.code = code;
	}
}

export function resolveDefaultWorkspaceDir(stateDir?: string): string {
	if (stateDir && stateDir.trim()) {
		return path.join(path.resolve(stateDir), "workspace");
	}
	const fromEnv = process.env.NAIA_BRIDGE_WORKSPACE?.trim();
	if (fromEnv) return path.resolve(fromEnv);
	return path.join(os.homedir(), "naia-workspace");
}

function ensureRootDir(rootDir: string): string {
	const absRoot = path.resolve(rootDir);
	fs.mkdirSync(absRoot, { recursive: true });
	return fs.realpathSync(absRoot);
}

/**
 * Validates a relative POSIX path and resolves it strictly inside `rootDir`,
 * rejecting traversal (`..`), absolute paths, drive prefixes, null bytes,
 * and symlink escapes outside the workspace root.
 */
export function resolveSafeWorkspacePath(
	rootDir: string,
	relPath: string,
	options?: { allowRoot?: boolean },
): string {
	const realRoot = ensureRootDir(rootDir);
	if (typeof relPath !== "string" || relPath.includes("\0")) {
		throw new WorkspaceFsError(400, "invalid_path", "Invalid workspace path");
	}
	const trimmed = relPath.trim();
	if (!trimmed) {
		if (options?.allowRoot) return realRoot;
		throw new WorkspaceFsError(400, "invalid_path", "Path must not be empty");
	}
	if (trimmed.startsWith("/") || trimmed.startsWith("\\") || /^[a-zA-Z]:/.test(trimmed)) {
		throw new WorkspaceFsError(403, "path_outside_workspace", "Absolute paths are forbidden");
	}
	const segs = trimmed.split("/");
	for (const seg of segs) {
		if (!seg || seg === "." || seg === ".." || seg.includes("\\")) {
			throw new WorkspaceFsError(403, "path_traversal_forbidden", "Invalid path segment");
		}
	}

	const candidate = path.resolve(realRoot, ...segs);
	if (candidate !== realRoot && !candidate.startsWith(`${realRoot}${path.sep}`)) {
		throw new WorkspaceFsError(403, "path_outside_workspace", "Path escapes workspace root");
	}

	// Verify deepest existing ancestor does not symlink outside workspace root
	let probe = candidate;
	while (probe !== realRoot) {
		if (fs.existsSync(probe)) {
			const realProbe = fs.realpathSync(probe);
			if (realProbe !== realRoot && !realProbe.startsWith(`${realRoot}${path.sep}`)) {
				throw new WorkspaceFsError(403, "symlink_escape_forbidden", "Symlink escapes workspace root");
			}
			break;
		}
		const parent = path.dirname(probe);
		if (parent === probe) break;
		probe = parent;
	}

	return candidate;
}

export function workspaceReadBytes(rootDir: string, relPath: string): Buffer | null {
	const target = resolveSafeWorkspacePath(rootDir, relPath);
	try {
		const st = fs.statSync(target);
		if (!st.isFile()) return null;
		return fs.readFileSync(target);
	} catch (err: unknown) {
		if ((err as NodeJS.ErrnoException)?.code === "ENOENT") return null;
		throw err;
	}
}

export function workspaceWriteBytes(rootDir: string, relPath: string, data: Buffer): void {
	const target = resolveSafeWorkspacePath(rootDir, relPath);
	fs.mkdirSync(path.dirname(target), { recursive: true });
	// Re-verify parent realpath after mkdir
	const realRoot = ensureRootDir(rootDir);
	const realParent = fs.realpathSync(path.dirname(target));
	if (realParent !== realRoot && !realParent.startsWith(`${realRoot}${path.sep}`)) {
		throw new WorkspaceFsError(403, "symlink_escape_forbidden", "Parent escapes workspace root");
	}
	fs.writeFileSync(target, data);
}

export function workspaceExists(rootDir: string, relPath: string): boolean {
	const target = resolveSafeWorkspacePath(rootDir, relPath, { allowRoot: true });
	return fs.existsSync(target);
}

export function workspaceEnsureDir(rootDir: string, relPath: string): void {
	const target = resolveSafeWorkspacePath(rootDir, relPath, { allowRoot: true });
	fs.mkdirSync(target, { recursive: true });
}

export function workspaceListEntries(rootDir: string, relPath: string): string[] {
	const target = resolveSafeWorkspacePath(rootDir, relPath, { allowRoot: true });
	try {
		const st = fs.statSync(target);
		if (!st.isDirectory()) return [];
		return fs.readdirSync(target).sort();
	} catch (err: unknown) {
		if ((err as NodeJS.ErrnoException)?.code === "ENOENT") return [];
		throw err;
	}
}

export function workspaceRemoveFile(rootDir: string, relPath: string): void {
	const target = resolveSafeWorkspacePath(rootDir, relPath);
	try {
		const st = fs.lstatSync(target);
		if (st.isDirectory()) return;
		fs.unlinkSync(target);
	} catch (err: unknown) {
		if ((err as NodeJS.ErrnoException)?.code === "ENOENT") return;
		throw err;
	}
}

export function workspaceRemoveDir(rootDir: string, relPath: string): void {
	const target = resolveSafeWorkspacePath(rootDir, relPath);
	try {
		fs.rmSync(target, { recursive: true, force: true });
	} catch (err: unknown) {
		if ((err as NodeJS.ErrnoException)?.code === "ENOENT") return;
		throw err;
	}
}
