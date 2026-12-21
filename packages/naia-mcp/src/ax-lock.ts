import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

const SAFE_AX_FILE_NAME_RE = /^[a-zA-Z0-9._-]{1,128}$/;
const ALLOWED_AX_DOC_PREFIXES = ["work/", "projects/", "ax/", "docs/"] as const;
const CONTROL_CHAR_RE = /[\x00-\x1f\x7f]/;
const DEFAULT_STALE_LOCK_MS = 30_000;
const DEFAULT_LOCK_TIMEOUT_MS = 5_000;
const DEFAULT_RETRY_BASE_MS = 15;
const MAX_RECLAIM_GEN = 16;
const SAFE_RECLAIM_KEY_TOKEN_RE = /^[a-zA-Z0-9_-]{8,128}$/;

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
	staleLockMs?: number;
	timeoutMs?: number;
	retryBaseMs?: number;
	now?: () => number;
	skipInProcessMutex?: boolean;
}

interface LockMetadata {
	pid: number;
	token: string;
	acquiredAt: number;
}

function isProcessAlive(pid: number): boolean {
	if (!Number.isInteger(pid) || pid <= 0) return false;
	try {
		process.kill(pid, 0);
		return true;
	} catch (err: unknown) {
		const code = (err as NodeJS.ErrnoException)?.code;
		return code === "EPERM";
	}
}

function readLockMetadata(lockPath: string): LockMetadata | null {
	let fd: number;
	try {
		fd = fs.openSync(lockPath, fs.constants.O_RDONLY | noFollowFlag);
	} catch {
		return null;
	}
	try {
		const raw = fs.readFileSync(fd, "utf8").trim();
		if (!raw) return null;
		const parsed = JSON.parse(raw) as Partial<LockMetadata> | null;
		if (!parsed || typeof parsed !== "object") return null;
		if (
			typeof parsed.pid !== "number" ||
			!Number.isInteger(parsed.pid) ||
			parsed.pid <= 0 ||
			typeof parsed.token !== "string" ||
			parsed.token.length === 0
		) {
			return null;
		}
		return {
			pid: parsed.pid,
			token: parsed.token,
			acquiredAt: typeof parsed.acquiredAt === "number" ? parsed.acquiredAt : 0,
		};
	} catch {
		return null;
	} finally {
		try {
			fs.closeSync(fd);
		} catch {
			// ignore
		}
	}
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
 * `O_CREAT | O_EXCL | O_WRONLY | O_NOFOLLOW` (`0o600`) lock file carrying JSON ownership
 * metadata (`pid`, `token`, `acquiredAt`), a live heartbeat, and safe atomic stale reclaim.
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
	const staleMs = options?.staleLockMs ?? options?.staleMs ?? DEFAULT_STALE_LOCK_MS;
	const timeoutMs = options?.timeoutMs ?? DEFAULT_LOCK_TIMEOUT_MS;
	const retryBaseMs = options?.retryBaseMs ?? DEFAULT_RETRY_BASE_MS;
	const now = options?.now ?? (() => Date.now());

	const runCritical = async (): Promise<T> => {
		// Re-verify .ax directory after waiting on in-process queue.
		const verified = ensureSafeAxDir(realRoot);
		const verifiedTarget = path.join(verified.axDir, fileName);
		assertSafeAxTargetFile(verifiedTarget);

		const deadline = now() + timeoutMs;
		const myToken = crypto.randomUUID();
		let myIno: number | bigint = -1;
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
					myIno = fs.fstatSync(fd).ino;
					const payload = Buffer.from(
						JSON.stringify({
							pid: process.pid,
							token: myToken,
							acquiredAt: now(),
						}),
						"utf8",
					);
					let offset = 0;
					while (offset < payload.length) {
						offset += fs.writeSync(fd, payload, offset, payload.length - offset);
					}
					fs.fsyncSync(fd);
				} catch (writeErr) {
					try {
						fs.closeSync(fd);
					} catch {
						// ignore
					}
					try {
						const st = fs.lstatSync(lockPath);
						if (!st.isSymbolicLink() && st.ino === myIno) {
							fs.unlinkSync(lockPath);
						}
					} catch {
						// ignore
					}
					throw writeErr;
				}
				fs.closeSync(fd);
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

				const staleStat = lockStat;
				if (now() - staleStat.mtimeMs > staleMs) {
					const staleMeta = readLockMetadata(lockPath);
					const ownerAlive = staleMeta !== null && isProcessAlive(staleMeta.pid);
					if (!ownerAlive) {
						const staleKey =
							staleMeta?.token && SAFE_RECLAIM_KEY_TOKEN_RE.test(staleMeta.token)
								? staleMeta.token
								: `ino-${staleStat.dev}-${staleStat.ino}-${Math.trunc(staleStat.mtimeMs)}`;
						const reclaimPathFor = (gen: number): string =>
							`${lockPath}.reclaim.${staleKey}.${gen}`;
						const reclaimToken = crypto.randomUUID();
						const reclaimStaleMs = Math.max(staleMs * 2, 1000);
						let acquiredGen = -1;
						let reclaimPath = "";
						let reclaimIno: number | bigint = -1;
						let reclaimAcquired = false;

						for (let gen = 0; gen < MAX_RECLAIM_GEN; gen += 1) {
							const candidatePath = reclaimPathFor(gen);
							try {
								const rfd = fs.openSync(
									candidatePath,
									fs.constants.O_CREAT |
										fs.constants.O_EXCL |
										fs.constants.O_WRONLY |
										noFollowFlag,
									0o600,
								);
								try {
									reclaimIno = fs.fstatSync(rfd).ino;
									const reclaimPayload = Buffer.from(
										JSON.stringify({
											pid: process.pid,
											token: reclaimToken,
											acquiredAt: now(),
										}),
										"utf8",
									);
									let offset = 0;
									while (offset < reclaimPayload.length) {
										offset += fs.writeSync(
											rfd,
											reclaimPayload,
											offset,
											reclaimPayload.length - offset,
										);
									}
									fs.fsyncSync(rfd);
								} catch (reclaimWriteErr) {
									try {
										fs.closeSync(rfd);
									} catch {
										// ignore
									}
									try {
										const st = fs.lstatSync(candidatePath);
										if (!st.isSymbolicLink() && st.isFile() && st.ino === reclaimIno) {
											fs.unlinkSync(candidatePath);
										}
									} catch {
										// ignore
									}
									throw reclaimWriteErr;
								}
								fs.closeSync(rfd);
								acquiredGen = gen;
								reclaimPath = candidatePath;
								reclaimAcquired = true;
								break;
							} catch (reclaimErr: unknown) {
								const rCode = (reclaimErr as NodeJS.ErrnoException)?.code;
								if (rCode === "ELOOP") {
									throw new AxLockError(
										"symlink_escape_forbidden",
										"Reclaim lock file must not be a symlink",
									);
								}
								if (rCode !== "EEXIST") {
									throw reclaimErr;
								}

								// Never unlink a contended .reclaim.* file while the stale lock exists.
								let rStat: fs.Stats;
								try {
									rStat = fs.lstatSync(candidatePath);
								} catch (rStatErr: unknown) {
									if ((rStatErr as NodeJS.ErrnoException)?.code === "ENOENT") {
										// Raced with owner finishing; stop advancing and retry outer loop.
										break;
									}
									throw rStatErr;
								}

								if (rStat.isSymbolicLink() || !rStat.isFile() || rStat.nlink !== 1) {
									throw new AxLockError(
										"symlink_escape_forbidden",
										"Reclaim lock file is not a regular unshared file",
									);
								}

								if (now() - rStat.mtimeMs <= reclaimStaleMs) {
									break;
								}

								const rMeta = readLockMetadata(candidatePath);
								if (rMeta !== null && isProcessAlive(rMeta.pid)) {
									break;
								}

								// Provably abandoned (age > reclaimStaleMs AND dead/missing PID):
								// advance to gen + 1 and race atomically on O_CREAT | O_EXCL.
							}
						}

						if (reclaimAcquired) {
							let unlinkedStale = false;
							let staleLockGoneOrReplaced = false;
							try {
								let curStat: fs.Stats | null = null;
								try {
									curStat = fs.lstatSync(lockPath);
								} catch (curErr: unknown) {
									if ((curErr as NodeJS.ErrnoException)?.code !== "ENOENT") {
										throw curErr;
									}
								}
								if (!curStat) {
									staleLockGoneOrReplaced = true;
								} else {
									if (curStat.isSymbolicLink() || !curStat.isFile() || curStat.nlink !== 1) {
										throw new AxLockError(
											"symlink_escape_forbidden",
											"Lock file is not a regular unshared file",
										);
									}
									const curMeta = readLockMetadata(lockPath);
									const tokenMatches = staleMeta
										? curMeta?.token === staleMeta.token
										: curMeta === null;
									const sameStaleInstance =
										curStat.dev === staleStat.dev &&
										curStat.ino === staleStat.ino &&
										tokenMatches;
									const curOwnerAlive = curMeta !== null && isProcessAlive(curMeta.pid);
									if (!sameStaleInstance) {
										staleLockGoneOrReplaced = true;
									} else if (now() - curStat.mtimeMs > staleMs && !curOwnerAlive) {
										try {
											fs.unlinkSync(lockPath);
											unlinkedStale = true;
											staleLockGoneOrReplaced = true;
										} catch (unlinkErr: unknown) {
											if ((unlinkErr as NodeJS.ErrnoException)?.code === "ENOENT") {
												staleLockGoneOrReplaced = true;
											} else {
												throw unlinkErr;
											}
										}
									}
								}
							} finally {
								if ((unlinkedStale || staleLockGoneOrReplaced) && acquiredGen > 0) {
									for (let prevGen = 0; prevGen < acquiredGen; prevGen += 1) {
										const prevPath = reclaimPathFor(prevGen);
										try {
											const pStat = fs.lstatSync(prevPath);
											if (
												!pStat.isSymbolicLink() &&
												pStat.isFile() &&
												pStat.nlink === 1 &&
												now() - pStat.mtimeMs > reclaimStaleMs
											) {
												const pMeta = readLockMetadata(prevPath);
												if (pMeta === null || !isProcessAlive(pMeta.pid)) {
													fs.unlinkSync(prevPath);
												}
											}
										} catch {
											// Ignore if already removed by another process.
										}
									}
								}
								try {
									const rSt = fs.lstatSync(reclaimPath);
									if (!rSt.isSymbolicLink() && rSt.isFile() && rSt.ino === reclaimIno) {
										const rMeta = readLockMetadata(reclaimPath);
										if (rMeta && rMeta.token === reclaimToken) {
											fs.unlinkSync(reclaimPath);
										}
									}
								} catch {
									// Ignore if already unlinked during teardown.
								}
							}
							if (unlinkedStale) {
								continue;
							}
						}
					}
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

		const heartbeatIntervalMs = Math.max(50, Math.floor(staleMs / 3));
		const heartbeatTimer = setInterval(() => {
			try {
				const st = fs.lstatSync(lockPath);
				if (st.isSymbolicLink() || !st.isFile() || st.ino !== myIno) {
					return;
				}
				const meta = readLockMetadata(lockPath);
				if (!meta || meta.token !== myToken) {
					return;
				}
				const ts = new Date(now());
				fs.utimesSync(lockPath, ts, ts);
			} catch {
				// Best-effort heartbeat; ignore transient errors during teardown.
			}
		}, heartbeatIntervalMs);
		heartbeatTimer.unref?.();

		try {
			assertSafeAxTargetFile(verifiedTarget);
			return await fn({
				realRoot: verified.realRoot,
				axDir: verified.axDir,
				targetPath: verifiedTarget,
			});
		} finally {
			clearInterval(heartbeatTimer);
			try {
				const st = fs.lstatSync(lockPath);
				if (!st.isSymbolicLink() && st.isFile() && st.ino === myIno) {
					const meta = readLockMetadata(lockPath);
					if (meta && meta.token === myToken) {
						fs.unlinkSync(lockPath);
					}
				}
			} catch {
				// Ignore if already unlinked or inaccessible during teardown.
			}
		}
	};

	return options?.skipInProcessMutex
		? runCritical()
		: runWithInProcessMutex(lockPath, runCritical);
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
