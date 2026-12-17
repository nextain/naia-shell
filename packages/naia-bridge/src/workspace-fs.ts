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
	const fromEnv = process.env.NAIA_BRIDGE_WORKSPACE?.trim();
	if (fromEnv) return path.resolve(fromEnv);
	if (stateDir && stateDir.trim()) {
		return path.join(path.resolve(stateDir), "workspace");
	}
	return path.join(os.homedir(), "naia-workspace");
}

function ensureRootDir(rootDir: string): string {
	const absRoot = path.resolve(rootDir);
	fs.mkdirSync(absRoot, { recursive: true });
	return fs.realpathSync(absRoot);
}

function isWithinRoot(candidate: string, realRoot: string): boolean {
	return candidate === realRoot || candidate.startsWith(`${realRoot}${path.sep}`);
}

const MAX_SYMLINK_HOPS = 40;

/**
 * Resolves a symlink path (including dangling symlinks and multi-hop chains)
 * and rejects any hop whose resolved destination escapes `realRoot` [R6-M3].
 */
function resolveSymlinkInsideRoot(linkPath: string, realRoot: string): string {
	let current = linkPath;
	for (let hop = 0; hop < MAX_SYMLINK_HOPS; hop++) {
		try {
			const real = fs.realpathSync(current);
			if (!isWithinRoot(real, realRoot)) {
				throw new WorkspaceFsError(
					403,
					"symlink_escape_forbidden",
					"Symlink escapes workspace root",
				);
			}
			return real;
		} catch (err: unknown) {
			if (err instanceof WorkspaceFsError) throw err;
			if ((err as NodeJS.ErrnoException)?.code !== "ENOENT") throw err;
		}

		// Target does not exist (dangling symlink or missing child under symlink)
		let lst: fs.Stats | null = null;
		try {
			lst = fs.lstatSync(current);
		} catch (err: unknown) {
			if ((err as NodeJS.ErrnoException)?.code !== "ENOENT") throw err;
		}

		if (lst?.isSymbolicLink()) {
			const rawTarget = fs.readlinkSync(current);
			const parentReal = fs.realpathSync(path.dirname(current));
			const next = path.resolve(parentReal, rawTarget);
			if (!isWithinRoot(next, realRoot)) {
				throw new WorkspaceFsError(
					403,
					"symlink_escape_forbidden",
					"Symlink escapes workspace root",
				);
			}
			current = next;
			continue;
		}

		// `current` itself does not exist: verify deepest existing ancestor stays within `realRoot`
		let probe = path.dirname(current);
		const tail: string[] = [path.basename(current)];
		while (probe !== realRoot && probe !== path.dirname(probe)) {
			try {
				const probeStat = fs.lstatSync(probe);
				if (probeStat.isSymbolicLink()) {
					const resolvedProbe = resolveSymlinkInsideRoot(probe, realRoot);
					const combined = path.resolve(resolvedProbe, ...tail.reverse());
					if (!isWithinRoot(combined, realRoot)) {
						throw new WorkspaceFsError(
							403,
							"symlink_escape_forbidden",
							"Symlink escapes workspace root",
						);
					}
					return combined;
				}
				const realProbe = fs.realpathSync(probe);
				const combined = path.resolve(realProbe, ...tail.reverse());
				if (!isWithinRoot(combined, realRoot)) {
					throw new WorkspaceFsError(
						403,
						"symlink_escape_forbidden",
						"Symlink escapes workspace root",
					);
				}
				return combined;
			} catch (err: unknown) {
				if (err instanceof WorkspaceFsError) throw err;
				if ((err as NodeJS.ErrnoException)?.code !== "ENOENT") throw err;
			}
			tail.push(path.basename(probe));
			probe = path.dirname(probe);
		}

		if (!isWithinRoot(current, realRoot)) {
			throw new WorkspaceFsError(
				403,
				"symlink_escape_forbidden",
				"Symlink escapes workspace root",
			);
		}
		return current;
	}

	throw new WorkspaceFsError(
		403,
		"symlink_escape_forbidden",
		"Too many symlink levels",
	);
}

/**
 * Validates a relative POSIX path and resolves it strictly inside `rootDir`,
 * rejecting traversal (`..`), absolute paths, drive prefixes, null bytes,
 * and symlink escapes (including dangling symlinks) outside the workspace root.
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
	if (!isWithinRoot(candidate, realRoot)) {
		throw new WorkspaceFsError(403, "path_outside_workspace", "Path escapes workspace root");
	}

	// Walk every segment with lstatSync so dangling symlinks cannot bypass containment [R6-M3]
	let current = realRoot;
	for (const seg of segs) {
		current = path.join(current, seg);
		let lst: fs.Stats;
		try {
			lst = fs.lstatSync(current);
		} catch (err: unknown) {
			if ((err as NodeJS.ErrnoException)?.code === "ENOENT") {
				break;
			}
			throw err;
		}
		if (lst.isSymbolicLink()) {
			current = resolveSymlinkInsideRoot(current, realRoot);
		}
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
	if (!isWithinRoot(realParent, realRoot)) {
		throw new WorkspaceFsError(403, "symlink_escape_forbidden", "Parent escapes workspace root");
	}
	// Reject writing through any symlink (including dangling symlinks) [R6-M3]
	try {
		const lst = fs.lstatSync(target);
		if (lst.isSymbolicLink()) {
			throw new WorkspaceFsError(
				403,
				"symlink_escape_forbidden",
				"Writing through symlinks is forbidden",
			);
		}
	} catch (err: unknown) {
		if (err instanceof WorkspaceFsError) throw err;
		if ((err as NodeJS.ErrnoException)?.code !== "ENOENT") throw err;
	}
	const noFollowFlag = typeof fs.constants.O_NOFOLLOW === "number" ? fs.constants.O_NOFOLLOW : 0;
	const flags =
		fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_TRUNC | noFollowFlag;
	let fd: number;
	try {
		fd = fs.openSync(target, flags, 0o666);
	} catch (err: unknown) {
		if ((err as NodeJS.ErrnoException)?.code === "ELOOP") {
			throw new WorkspaceFsError(
				403,
				"symlink_escape_forbidden",
				"Writing through symlinks is forbidden",
			);
		}
		throw err;
	}
	try {
		fs.writeFileSync(fd, data);
	} finally {
		fs.closeSync(fd);
	}
}

/**
 * Atomic create-only write for default-workspace ADK bootstrap exemption.
 * Uses `O_CREAT | O_EXCL` so an existing file (or dangling symlink) is never
 * overwritten: the kernel returns `EEXIST` and the caller falls back to the
 * normal `checkFsApproval` path. Mirrors the `lstatSync` symlink rejection of
 * `workspaceWriteBytes` (Windows `O_NOFOLLOW === 0` 대응).
 */
export function workspaceWriteBytesExclusive(
	rootDir: string,
	relPath: string,
	data: Buffer,
): void {
	const target = resolveSafeWorkspacePath(rootDir, relPath);
	fs.mkdirSync(path.dirname(target), { recursive: true });
	// Re-verify parent realpath after mkdir
	const realRoot = ensureRootDir(rootDir);
	const realParent = fs.realpathSync(path.dirname(target));
	if (!isWithinRoot(realParent, realRoot)) {
		throw new WorkspaceFsError(403, "symlink_escape_forbidden", "Parent escapes workspace root");
	}
	// Reject writing through any symlink (including dangling symlinks)
	try {
		const lst = fs.lstatSync(target);
		if (lst.isSymbolicLink()) {
			throw new WorkspaceFsError(
				403,
				"symlink_escape_forbidden",
				"Writing through symlinks is forbidden",
			);
		}
	} catch (err: unknown) {
		if (err instanceof WorkspaceFsError) throw err;
		if ((err as NodeJS.ErrnoException)?.code !== "ENOENT") throw err;
	}
	const noFollowFlag = typeof fs.constants.O_NOFOLLOW === "number" ? fs.constants.O_NOFOLLOW : 0;
	const flags =
		fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | noFollowFlag;
	let fd: number;
	try {
		fd = fs.openSync(target, flags, 0o666);
	} catch (err: unknown) {
		if ((err as NodeJS.ErrnoException)?.code === "ELOOP") {
			throw new WorkspaceFsError(
				403,
				"symlink_escape_forbidden",
				"Writing through symlinks is forbidden",
			);
		}
		throw err;
	}
	try {
		fs.writeFileSync(fd, data);
	} finally {
		fs.closeSync(fd);
	}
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

export function workspaceListItems(
	rootDir: string,
	relPath: string,
): Array<{ name: string; kind: "file" | "directory" }> {
	const target = resolveSafeWorkspacePath(rootDir, relPath, { allowRoot: true });
	try {
		if (!fs.statSync(target).isDirectory()) return [];
		return fs.readdirSync(target, { withFileTypes: true })
			.filter((entry) => entry.isFile() || entry.isDirectory())
			.map((entry) => ({
				name: entry.name,
				kind: entry.isDirectory() ? "directory" as const : "file" as const,
			}))
			.sort((a, b) => a.name.localeCompare(b.name));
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
