import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

const SAFE_AX_FILE_NAME_RE = /^[a-zA-Z0-9._-]{1,128}$/;
const ALLOWED_AX_DOC_PREFIXES = ["work/", "projects/", "ax/", "docs/"] as const;
const CONTROL_CHAR_RE = /[\x00-\x1f\x7f]/;
const DEFAULT_STALE_LOCK_MS = 30_000;
const DEFAULT_LOCK_TIMEOUT_MS = 5_000;
const DEFAULT_RETRY_BASE_MS = 15;

const noFollowFlag =
	typeof fs.constants.O_NOFOLLOW === "number" ? fs.constants.O_NOFOLLOW : 0;

export class AxLockError extends Error {
	readonly code: string;

	constructor(code: string, message: string) {
		super(message);
		this.name = "AxLockError";
		this.code = code;
	}
}

export interface AxFileLockContext {
	realRoot: string;
	axDir: string;
	targetPath: string;
}

export interface AxFileLockOptions {
	staleMs?: number;
	timeoutMs?: number;
	retryBaseMs?: number;
	now?: () => number;
}

export interface CanonicalAxJsonMatch {
	isCanonical: boolean;
	fileName: "work-ledger.json" | "schedule.json" | null;
}

const inProcessQueues = new Map<string, Promise<void>>();

async function runWithInProcessMutex<T>(key: string, fn: () => Promise<T>): Promise<T> {
	const prev = inProcessQueues.get(key) ?? Promise.resolve();
	let release!: () => void;
	const next = new Promise<void>((resolve) => {
		release = resolve;
	});
	const tail = prev.then(
		() => next,
		() => next,
	);
	inProcessQueues.set(key, tail);
	await prev.catch(() => {});
	try {
		return await fn();
	} finally {
		release();
		if (inProcessQueues.get(key) === tail) {
			inProcessQueues.delete(key);
		}
	}
}

function sleepMs(ms: number): Promise<void> {
	return new Promise((resolve) => setTimeout(resolve, ms));
}

function assertSafeAxFileName(fileName: string): void {
	if (
		typeof fileName !== "string" ||
		!SAFE_AX_FILE_NAME_RE.test(fileName) ||
		fileName === "." ||
		fileName === ".." ||
		fileName.includes("..")
	) {
		throw new AxLockError("invalid_ax_filename", `Invalid .ax file name: ${String(fileName)}`);
	}
}

function ensureSafeAxDir(workspaceRoot: string): { realRoot: string; axDir: string } {
	if (typeof workspaceRoot !== "string" || workspaceRoot.trim().length === 0) {
		throw new AxLockError("invalid_workspace_root", "workspaceRoot must be a non-empty string");
	}
	const realRoot = fs.realpathSync(workspaceRoot);
	const axDir = path.join(realRoot, ".ax");

	let st: fs.Stats | null = null;
	try {
		st = fs.lstatSync(axDir);
	} catch (err: unknown) {
		if ((err as NodeJS.ErrnoException)?.code !== "ENOENT") throw err;
	}

	if (st) {
		if (st.isSymbolicLink()) {
			throw new AxLockError(
				"symlink_escape_forbidden",
				".ax directory must not be a symlink",
			);
		}
		if (!st.isDirectory()) {
			throw new AxLockError("invalid_ax_dir", ".ax exists and is not a directory");
		}
	} else {
		try {
			fs.mkdirSync(axDir, { mode: 0o700 });
		} catch (err: unknown) {
			if ((err as NodeJS.ErrnoException)?.code !== "EEXIST") throw err;
		}
		const createdStat = fs.lstatSync(axDir);
		if (createdStat.isSymbolicLink()) {
			throw new AxLockError(
				"symlink_escape_forbidden",
				".ax directory must not be a symlink",
			);
		}
		if (!createdStat.isDirectory()) {
			throw new AxLockError("invalid_ax_dir", ".ax exists and is not a directory");
		}
	}

	const realAxDir = fs.realpathSync(axDir);
	if (realAxDir !== axDir) {
		throw new AxLockError(
			"symlink_escape_forbidden",
			".ax directory realpath does not match expected workspace .ax path",
		);
	}
	return { realRoot, axDir };
}

function assertSafeAxTargetFile(filePath: string): void {
	let st: fs.Stats;
	try {
		st = fs.lstatSync(filePath);
	} catch (err: unknown) {
		if ((err as NodeJS.ErrnoException)?.code === "ENOENT") return;
		throw err;
	}
	if (st.isSymbolicLink()) {
		throw new AxLockError(
			"symlink_escape_forbidden",
			"Target .ax file must not be a symlink",
		);
	}
	if (!st.isFile()) {
		throw new AxLockError("invalid_ax_target", "Target .ax path is not a regular file");
	}
	if (st.nlink !== 1) {
		throw new AxLockError(
			"symlink_escape_forbidden",
			"Target .ax file must not have hard links (nlink !== 1)",
		);
	}
}

function bestEffortFsyncDir(dirPath: string): void {
	try {
		const dirFd = fs.openSync(dirPath, fs.constants.O_RDONLY | noFollowFlag);
		try {
			fs.fsyncSync(dirFd);
		} finally {
			fs.closeSync(dirFd);
		}
	} catch (err: unknown) {
		const code = (err as NodeJS.ErrnoException)?.code;
		if (
			code === "EINVAL" ||
			code === "EPERM" ||
			code === "EISDIR" ||
			code === "EBADF" ||
			code === "EACCES" ||
			code === "ENOSYS" ||
			code === "ENOTSUP"
		) {
			return;
		}
		// Best-effort fsync on directory fd — never fail an already-renamed commit.
	}
}

/**
 * Shared host-side serialization & symlink-hardening lock for `<workspaceRoot>/.ax/<fileName>`.
 * Combines an in-process per-lock-path FIFO Promise mutex with a cross-process
 * `O_CREAT | O_EXCL | O_WRONLY | O_NOFOLLOW` (`0o600`) lock file with 30s stale reclaim.
 */
export async function withAxFileLock<T>(
	workspaceRoot: string,
	fileName: string,
	fn: (ctx: AxFileLockContext) => Promise<T> | T,
	options?: AxFileLockOptions,
): Promise<T> {
	assertSafeAxFileName(fileName);
	const { realRoot, axDir } = ensureSafeAxDir(workspaceRoot);
	const targetPath = path.join(axDir, fileName);
	assertSafeAxTargetFile(targetPath);

	const lockPath = path.join(axDir, `${fileName}.lock`);
	const staleMs = options?.staleMs ?? DEFAULT_STALE_LOCK_MS;
	const timeoutMs = options?.timeoutMs ?? DEFAULT_LOCK_TIMEOUT_MS;
	const retryBaseMs = options?.retryBaseMs ?? DEFAULT_RETRY_BASE_MS;
	const now = options?.now ?? (() => Date.now());

	return runWithInProcessMutex(lockPath, async () => {
		// Re-verify .ax directory after waiting on in-process queue.
		const verified = ensureSafeAxDir(realRoot);
		const verifiedTarget = path.join(verified.axDir, fileName);
		assertSafeAxTargetFile(verifiedTarget);

		const deadline = now() + timeoutMs;
		let acquired = false;
		let attempt = 0;

		while (true) {
			attempt += 1;
			try {
				const fd = fs.openSync(
					lockPath,
					fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_WRONLY | noFollowFlag,
					0o600,
				);
				try {
					const payload = Buffer.from(`${process.pid}\n${now()}\n`, "utf8");
					fs.writeSync(fd, payload, 0, payload.length);
				} finally {
					fs.closeSync(fd);
				}
				acquired = true;
				break;
			} catch (err: unknown) {
				const code = (err as NodeJS.ErrnoException)?.code;
				if (code === "ELOOP") {
					throw new AxLockError(
						"symlink_escape_forbidden",
						"Lock file must not be a symlink",
					);
				}
				if (code !== "EEXIST") {
					throw err;
				}

				// Inspect existing lock file for symlink tampering or staleness.
				let lockStat: fs.Stats | null = null;
				try {
					lockStat = fs.lstatSync(lockPath);
				} catch (statErr: unknown) {
					if ((statErr as NodeJS.ErrnoException)?.code === "ENOENT") {
						continue;
					}
					throw statErr;
				}

				if (lockStat.isSymbolicLink()) {
					throw new AxLockError(
						"symlink_escape_forbidden",
						"Lock file must not be a symlink",
					);
				}
				if (!lockStat.isFile() || lockStat.nlink !== 1) {
					throw new AxLockError(
						"symlink_escape_forbidden",
						"Lock file is not a regular unshared file",
					);
				}

				if (now() - lockStat.mtimeMs >= staleMs) {
					try {
						fs.unlinkSync(lockPath);
					} catch (unlinkErr: unknown) {
						if ((unlinkErr as NodeJS.ErrnoException)?.code !== "ENOENT") {
							throw unlinkErr;
						}
					}
					continue;
				}

				const remaining = deadline - now();
				if (remaining <= 0) {
					break;
				}
				const delay = Math.min(remaining, Math.min(100, retryBaseMs * attempt));
				await sleepMs(Math.max(1, delay));
			}
		}

		if (!acquired) {
			throw new AxLockError(
				"ax_lock_timeout",
				`Timed out waiting for .ax lock on ${fileName} after ${timeoutMs}ms`,
			);
		}

		try {
			assertSafeAxTargetFile(verifiedTarget);
			return await fn({
				realRoot: verified.realRoot,
				axDir: verified.axDir,
				targetPath: verifiedTarget,
			});
		} finally {
			try {
				const st = fs.lstatSync(lockPath);
				if (!st.isSymbolicLink()) {
					fs.unlinkSync(lockPath);
				}
			} catch {
				// Ignore if already unlinked or inaccessible during teardown.
			}
		}
	});
}

/**
 * Atomic single-file write inside `.ax/`: creates `<targetPath>.<pid>.<6-hex>.tmp`
 * with `O_CREAT | O_EXCL | O_WRONLY | O_NOFOLLOW` (`0o600`), writes all bytes,
 * fsyncs the temp file, re-verifies `targetPath` is not a symlink, renames into place,
 * and best-effort fsyncs `axDir`.
 */
export function writeAxFileAtomic(
	axDir: string,
	targetPath: string,
	data: Buffer | string,
): void {
	const dirStat = fs.lstatSync(axDir);
	if (dirStat.isSymbolicLink() || !dirStat.isDirectory()) {
		throw new AxLockError("symlink_escape_forbidden", ".ax directory must not be a symlink");
	}
	const realAxDir = fs.realpathSync(axDir);
	const resolvedTarget = path.resolve(targetPath);
	if (path.dirname(resolvedTarget) !== realAxDir) {
		throw new AxLockError(
			"invalid_ax_target",
			"targetPath must be directly inside axDir",
		);
	}
	assertSafeAxTargetFile(resolvedTarget);

	const buf = Buffer.isBuffer(data) ? data : Buffer.from(data, "utf8");
	const hex = crypto.randomBytes(3).toString("hex");
	const tmpPath = `${resolvedTarget}.${process.pid}.${hex}.tmp`;

	let fd: number;
	try {
		fd = fs.openSync(
			tmpPath,
			fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_WRONLY | noFollowFlag,
			0o600,
		);
	} catch (err: unknown) {
		if ((err as NodeJS.ErrnoException)?.code === "ELOOP") {
			throw new AxLockError(
				"symlink_escape_forbidden",
				"Temp file must not be a symlink",
			);
		}
		throw err;
	}

	let closed = false;
	try {
		let offset = 0;
		while (offset < buf.length) {
			offset += fs.writeSync(fd, buf, offset, buf.length - offset);
		}
		fs.fsyncSync(fd);
		fs.closeSync(fd);
		closed = true;

		assertSafeAxTargetFile(resolvedTarget);
		fs.renameSync(tmpPath, resolvedTarget);
	} catch (err) {
		if (!closed) {
			try {
				fs.closeSync(fd);
			} catch {
				// ignore
			}
		}
		try {
			fs.unlinkSync(tmpPath);
		} catch {
			// ignore
		}
		throw err;
	}

	bestEffortFsyncDir(realAxDir);
}

/**
 * Matches canonical `.ax/` JSON store paths (both workspace-root and `naia-adk/` prefixed).
 */
export function isCanonicalAxJsonPath(relPath: string): CanonicalAxJsonMatch {
	if (typeof relPath !== "string") {
		return { isCanonical: false, fileName: null };
	}
	const trimmed = relPath.trim();
	if (
		trimmed.length === 0 ||
		trimmed.startsWith("/") ||
		trimmed.includes("\\") ||
		trimmed.includes("\0") ||
		trimmed.includes("//") ||
		trimmed.split("/").some((seg) => seg === "." || seg === "..")
	) {
		return { isCanonical: false, fileName: null };
	}

	if (trimmed === ".ax/work-ledger.json" || trimmed === "naia-adk/.ax/work-ledger.json") {
		return { isCanonical: true, fileName: "work-ledger.json" };
	}
	if (trimmed === ".ax/schedule.json" || trimmed === "naia-adk/.ax/schedule.json") {
		return { isCanonical: true, fileName: "schedule.json" };
	}
	return { isCanonical: false, fileName: null };
}

/**
 * Enforces the Web Shell docPath allowlist (`work/`, `projects/`, `ax/`, `docs/`),
 * rejecting traversal (`..`), leading `/`, `\`, and ASCII control characters.
 */
export function validateAxDocPath(docPath: string): boolean {
	if (typeof docPath !== "string" || docPath.length === 0) return false;
	if (CONTROL_CHAR_RE.test(docPath)) return false;
	if (docPath.startsWith("/") || docPath.endsWith("/") || docPath.includes("\\")) return false;
	if (docPath.includes("//")) return false;

	const hasAllowedPrefix = ALLOWED_AX_DOC_PREFIXES.some((prefix) => docPath.startsWith(prefix));
	if (!hasAllowedPrefix) return false;

	const segs = docPath.split("/");
	if (segs.length < 2) return false;
	for (const seg of segs) {
		if (!seg || seg === "." || seg === "..") return false;
	}
	return true;
}
