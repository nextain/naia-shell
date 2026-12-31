import fs from "node:fs/promises";
import path from "node:path";

const SENSITIVE_KEY_RE =
	/authorization|token|secret|apikey|api_key|password|passwd|pairingcode|pairing_code|privatekey|private_key|cookie|credential|approvalcode|approval_code|bootstrapcode|bootstrap_code|naia_ctrl|^x-naia-/i;

const SECRET_STRING_PATTERNS: Array<[RegExp, string]> = [
	[/\b(cookie|set-cookie)\s*:\s*[^\r\n]*/gi, "$1: [REDACTED]"],
	[/\b(x-naia-[\w-]+)\s*:\s*[^\s,'";]+/gi, "$1: [REDACTED]"],
	[/\b(authorization)\s*:(?!\s*Bearer\s)\s*[^\r\n,;'"]+/gi, "$1: [REDACTED]"],
	[/\bnaia_ctrl=[^\s;,"']+/gi, "naia_ctrl=[REDACTED]"],
	[/\b(bootstrapCode|bootstrap_code|naia_ctrl|controlToken|token|secret|password|x-naia-[\w-]+)(\s*[=:]\s*)[^\s&,;]+/gi, "$1$2[REDACTED]"],
	[/\bBearer\s+[A-Za-z0-9._~+/=-]+/gi, "Bearer [REDACTED]"],
	[/\b(?:sk|pk|rk)-(?:live|test|ant|proj)?[-_A-Za-z0-9]{10,}/g, "[REDACTED_KEY]"],
	[/\b(?:AIza[0-9A-Za-z_-]{20,}|gh[pousr]_[A-Za-z0-9]{20,}|xox[baprs]-[A-Za-z0-9-]{10,}|naia_[A-Za-z0-9_-]{12,}|nat_[A-Za-z0-9_-]{12,})\b/g, "[REDACTED_KEY]"],
];

export function redactSecretString(input: string): string {
	let result = input;
	for (const [pattern, replacement] of SECRET_STRING_PATTERNS) {
		result = result.replace(pattern, replacement);
	}
	return result;
}

export function redactSecrets(value: unknown, depth = 0): unknown {
	if (depth > 8) return "[TRUNCATED]";
	if (value === null || value === undefined) return value;
	if (typeof value === "string") {
		return redactSecretString(value);
	}
	if (typeof value === "number" || typeof value === "boolean") {
		return value;
	}
	if (Array.isArray(value)) {
		return value.map((item) => redactSecrets(item, depth + 1));
	}
	if (typeof value === "object") {
		const out: Record<string, unknown> = {};
		for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
			if (SENSITIVE_KEY_RE.test(k) || k.toLowerCase() === "code") {
				out[k] = "[REDACTED]";
			} else {
				out[k] = redactSecrets(v, depth + 1);
			}
		}
		return out;
	}
	return String(value);
}

export interface AuditLogEntry {
	timestamp?: string;
	event: string;
	method?: string;
	path?: string;
	status?: number;
	requestId?: string;
	detail?: unknown;
	[key: string]: unknown;
}

export interface AuditLoggerOptions {
	stateDir: string;
	fileName?: string;
	maxRetentionDays?: number;
	now?: () => number;
}

function formatUtcDate(ms: number): string {
	return new Date(ms).toISOString().slice(0, 10);
}

const ROTATED_AUDIT_RE = /^audit-(\d{4}-\d{2}-\d{2})\.jsonl$/;

/**
 * Default-enabled JSONL audit logger (`--state-dir/audit.jsonl`, `0o600`,
 * daily UTC rotation, max 7-day retention, automatic secret masking).
 */
export class AuditLogger {
	readonly filePath: string;
	private readonly stateDir: string;
	private readonly maxRetentionDays: number;
	private readonly now: () => number;
	private currentDate: string | null = null;
	private writeQueue: Promise<void> = Promise.resolve();
	private recent: AuditLogEntry[] = [];
	private listeners = new Set<(entry: AuditLogEntry) => void>();

	subscribe(listener: (entry: AuditLogEntry) => void): (() => void) | null {
		if (this.listeners.size >= 8) return null;
		this.listeners.add(listener);
		return () => { this.listeners.delete(listener); };
	}

	getRecentRedacted(tail: number): AuditLogEntry[] {
		return structuredClone(this.recent.slice(-Math.max(1, Math.min(200, Number.isFinite(tail) ? Math.floor(tail) : 1))));
	}

	constructor(options: AuditLoggerOptions) {
		this.stateDir = path.resolve(options.stateDir);
		this.filePath = path.join(this.stateDir, options.fileName ?? "audit.jsonl");
		this.maxRetentionDays = Math.max(1, options.maxRetentionDays ?? 7);
		this.now = options.now ?? (() => Date.now());
	}

	async record(entry: AuditLogEntry): Promise<void> {
		const op = this.writeQueue.then(() => this.writeInternal(entry));
		this.writeQueue = op.catch(() => {});
		return op;
	}

	async flush(): Promise<void> {
		await this.writeQueue;
	}

	private async writeInternal(entry: AuditLogEntry): Promise<void> {
		const nowMs = this.now();
		const today = formatUtcDate(nowMs);

		await fs.mkdir(this.stateDir, { recursive: true, mode: 0o700 });

		// Detect date change and rotate active file
		if (this.currentDate === null) {
			try {
				const st = await fs.stat(this.filePath);
				this.currentDate = formatUtcDate(st.mtimeMs);
			} catch {
				this.currentDate = today;
			}
		}

		if (this.currentDate !== today) {
			const rotatedPath = path.join(this.stateDir, `audit-${this.currentDate}.jsonl`);
			try {
				await fs.rename(this.filePath, rotatedPath);
				await fs.chmod(rotatedPath, 0o600);
			} catch (err: unknown) {
				if ((err as NodeJS.ErrnoException)?.code !== "ENOENT") {
					// Best-effort rotation
				}
			}
			this.currentDate = today;
			await this.pruneRotatedFiles(nowMs);
		}

		const sanitized = redactSecrets({
			...entry,
			timestamp: entry.timestamp ?? new Date(nowMs).toISOString(),
		});
		await fs.appendFile(this.filePath, `${JSON.stringify(sanitized)}\n`, {
			mode: 0o600,
		});
		await fs.chmod(this.filePath, 0o600);
		const safe = sanitized as AuditLogEntry;
		this.recent.push(safe);
		if (this.recent.length > 200) this.recent.shift();
		for (const listener of this.listeners) {
			try { listener(structuredClone(safe)); } catch { /* isolate subscribers */ }
		}
	}

	private async pruneRotatedFiles(nowMs: number): Promise<void> {
		try {
			const files = await fs.readdir(this.stateDir);
			const cutoffMs = nowMs - this.maxRetentionDays * 24 * 60 * 60 * 1000;
			const rotated: Array<{ name: string; dateMs: number }> = [];

			for (const name of files) {
				const match = ROTATED_AUDIT_RE.exec(name);
				if (!match) continue;
				const parsed = Date.parse(`${match[1]}T00:00:00.000Z`);
				if (!Number.isFinite(parsed)) continue;
				rotated.push({ name, dateMs: parsed });
			}

			// Sort newest first; delete anything older than cutoff or beyond maxRetentionDays count
			rotated.sort((a, b) => b.dateMs - a.dateMs);
			for (let i = 0; i < rotated.length; i++) {
				if (i >= this.maxRetentionDays || rotated[i].dateMs < cutoffMs) {
					await fs.rm(path.join(this.stateDir, rotated[i].name), { force: true });
				}
			}
		} catch {
			// Best-effort pruning
		}
	}
}
