import { type ChildProcess, spawn } from "node:child_process";
import fs from "node:fs/promises";
import path from "node:path";
import { validateWorkspaceCwd } from "./security.js";

export const DEFAULT_EXEC_TIMEOUT_MS = 60_000;
export const MAX_EXEC_TIMEOUT_MS = 600_000;
export const MAX_EXEC_STREAM_BYTES = 512 * 1024; // 512 KiB per stream
const MAX_EXEC_ARGS = 128;
const MAX_AUDIT_RING_ENTRIES = 200;

export class ExecRunnerError extends Error {
	readonly status: number;
	readonly code: string;

	constructor(status: number, code: string, message: string) {
		super(message);
		this.name = "ExecRunnerError";
		this.status = status;
		this.code = code;
	}
}

export interface LocalExecRequest {
	command: string;
	args?: string[];
	cwd?: string;
	timeoutMs?: number;
}

export interface LocalExecResult {
	ok: boolean;
	exitCode: number | null;
	signal: string | null;
	timedOut: boolean;
	truncated: boolean;
	stdout: string;
	stderr: string;
	durationMs: number;
	cwd: string;
}

export interface ExecAuditEntry {
	timestamp: string;
	command: string;
	argsCount: number;
	cwd: string;
	exitCode: number | null;
	timedOut: boolean;
	truncated: boolean;
	durationMs: number;
}

export interface LocalExecOptions {
	allowExec?: boolean;
	workspaceAllow?: string[];
	workspaceDir?: string;
	auditLogPath?: string;
	env?: NodeJS.ProcessEnv;
	spawnImpl?: typeof spawn;
	signal?: AbortSignal;
	auditRing?: ExecAuditEntry[];
	killGraceMs?: number;
	platform?: NodeJS.Platform;
}

const COMMAND_CONTROL_RE = /[\x00-\x1f\x7f]/;

export function isExecEnabled(options: { allowExec?: boolean; env?: NodeJS.ProcessEnv }): boolean {
	if (typeof options.allowExec === "boolean") {
		return options.allowExec;
	}
	const env = options.env ?? process.env;
	return env.NAIA_BRIDGE_ALLOW_EXEC === "1" || env.NAIA_BRIDGE_ALLOW_EXEC === "true";
}

function killExecChild(
	child: ChildProcess,
	graceMs = 3000,
	platform: NodeJS.Platform = process.platform,
): void {
	const pid = child.pid;
	if (!pid) return;

	if (platform === "win32") {
		try {
			spawn("taskkill", ["/PID", String(pid), "/T", "/F"], {
				shell: false,
				stdio: "ignore",
			});
		} catch {
			try {
				child.kill("SIGKILL");
			} catch {
				// already exited
			}
		}
		return;
	}

	try {
		process.kill(-pid, "SIGTERM");
	} catch {
		try {
			child.kill("SIGTERM");
		} catch {
			return;
		}
	}
	const timer = setTimeout(() => {
		if (child.exitCode !== null || child.signalCode !== null) return;
		try {
			process.kill(-pid, "SIGKILL");
		} catch {
			try {
				child.kill("SIGKILL");
			} catch {
				// already exited
			}
		}
	}, graceMs);
	timer.unref();
}

export async function runLocalExec(
	req: LocalExecRequest,
	options: LocalExecOptions = {},
): Promise<LocalExecResult> {
	if (!isExecEnabled(options)) {
		throw new ExecRunnerError(
			403,
			"exec_disabled",
			"Local command execution is disabled. Enable via allowExec or NAIA_BRIDGE_ALLOW_EXEC=1.",
		);
	}

	const command = typeof req.command === "string" ? req.command.trim() : "";
	if (!command || command.length > 512 || COMMAND_CONTROL_RE.test(command)) {
		throw new ExecRunnerError(400, "invalid_command", "Invalid or empty command");
	}

	const rawArgs = req.args ?? [];
	if (!Array.isArray(rawArgs) || rawArgs.length > MAX_EXEC_ARGS) {
		throw new ExecRunnerError(400, "invalid_args", "args must be an array of at most 128 strings");
	}
	const args: string[] = [];
	for (const item of rawArgs) {
		if (typeof item !== "string" || item.includes("\x00")) {
			throw new ExecRunnerError(400, "invalid_args", "Each argument must be a string without NUL bytes");
		}
		args.push(item);
	}

	const allowedRoots = (options.workspaceAllow ?? []).filter(
		(root) => typeof root === "string" && root.trim().length > 0,
	);
	if (allowedRoots.length === 0) {
		throw new ExecRunnerError(
			403,
			"workspace_not_configured",
			"No allowed workspace directories configured (--workspace-allow is required for /v1/exec)",
		);
	}

	const requestedCwd =
		typeof req.cwd === "string" && req.cwd.trim() ? req.cwd.trim() : allowedRoots[0];

	const resolvedCwd = validateWorkspaceCwd(requestedCwd, allowedRoots);
	if (!resolvedCwd) {
		throw new ExecRunnerError(
			403,
			"cwd_outside_workspace",
			"Requested cwd is outside allowed workspace directories",
		);
	}

	let timeoutMs = DEFAULT_EXEC_TIMEOUT_MS;
	if (req.timeoutMs !== undefined) {
		if (typeof req.timeoutMs !== "number" || !Number.isFinite(req.timeoutMs) || req.timeoutMs <= 0) {
			throw new ExecRunnerError(400, "invalid_timeout", "timeoutMs must be a positive number");
		}
		timeoutMs = Math.min(Math.round(req.timeoutMs), MAX_EXEC_TIMEOUT_MS);
	}

	const spawnFn = options.spawnImpl ?? spawn;
	const effectivePlatform = options.platform ?? process.platform;
	const killGraceMs = options.killGraceMs ?? 3000;
	const startedAt = Date.now();

	const result = await new Promise<LocalExecResult>((resolve) => {
		let stdoutBytes = 0;
		let stderrBytes = 0;
		let truncated = false;
		let timedOut = false;
		let finished = false;
		const stdoutChunks: Buffer[] = [];
		const stderrChunks: Buffer[] = [];

		const child = spawnFn(command, args, {
			shell: false,
			detached: effectivePlatform !== "win32",
			cwd: resolvedCwd,
			stdio: ["ignore", "pipe", "pipe"],
		});

		const finish = (exitCode: number | null, signal: string | null) => {
			if (finished) return;
			finished = true;
			clearTimeout(timer);
			if (options.signal) {
				options.signal.removeEventListener("abort", onAbort);
			}
			const durationMs = Date.now() - startedAt;
			resolve({
				ok: !timedOut && exitCode === 0,
				exitCode,
				signal,
				timedOut,
				truncated,
				stdout: Buffer.concat(stdoutChunks).toString("utf8"),
				stderr: Buffer.concat(stderrChunks).toString("utf8"),
				durationMs,
				cwd: resolvedCwd,
			});
		};

		const onAbort = () => {
			killExecChild(child, killGraceMs, effectivePlatform);
		};
		if (options.signal) {
			if (options.signal.aborted) {
				onAbort();
			} else {
				options.signal.addEventListener("abort", onAbort, { once: true });
			}
		}

		const timer = setTimeout(() => {
			timedOut = true;
			killExecChild(child, killGraceMs, effectivePlatform);
		}, timeoutMs);
		timer.unref();

		child.stdout?.on("data", (chunk: Buffer) => {
			if (stdoutBytes >= MAX_EXEC_STREAM_BYTES) {
				truncated = true;
				return;
			}
			const remaining = MAX_EXEC_STREAM_BYTES - stdoutBytes;
			if (chunk.length > remaining) {
				stdoutChunks.push(chunk.subarray(0, remaining));
				stdoutBytes += remaining;
				truncated = true;
			} else {
				stdoutChunks.push(chunk);
				stdoutBytes += chunk.length;
			}
		});

		child.stderr?.on("data", (chunk: Buffer) => {
			if (stderrBytes >= MAX_EXEC_STREAM_BYTES) {
				truncated = true;
				return;
			}
			const remaining = MAX_EXEC_STREAM_BYTES - stderrBytes;
			if (chunk.length > remaining) {
				stderrChunks.push(chunk.subarray(0, remaining));
				stderrBytes += remaining;
				truncated = true;
			} else {
				stderrChunks.push(chunk);
				stderrBytes += chunk.length;
			}
		});

		child.on("error", (err: Error) => {
			stderrChunks.push(Buffer.from(err.message, "utf8"));
			finish(null, null);
		});

		child.on("close", (code, sig) => {
			finish(code, sig);
		});
	});

	const auditEntry: ExecAuditEntry = {
		timestamp: new Date().toISOString(),
		command: path.basename(command),
		argsCount: args.length,
		cwd: resolvedCwd,
		exitCode: result.exitCode,
		timedOut: result.timedOut,
		truncated: result.truncated,
		durationMs: result.durationMs,
	};

	if (options.auditRing) {
		options.auditRing.push(auditEntry);
		while (options.auditRing.length > MAX_AUDIT_RING_ENTRIES) {
			options.auditRing.shift();
		}
	}

	const auditPath = options.auditLogPath ?? (options.env ?? process.env).NAIA_BRIDGE_AUDIT_LOG;
	if (auditPath) {
		try {
			await fs.mkdir(path.dirname(auditPath), { recursive: true, mode: 0o700 });
			await fs.appendFile(auditPath, `${JSON.stringify(auditEntry)}\n`, { mode: 0o600 });
			await fs.chmod(auditPath, 0o600);
		} catch {
			// Best-effort audit file append; ring buffer still retains entry
		}
	}

	return result;
}
