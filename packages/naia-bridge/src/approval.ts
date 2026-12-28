import crypto from "node:crypto";

export type ApprovalStatus = "pending" | "approved" | "denied" | "expired" | "canceled";
export type ApprovalDecision = "approve" | "deny";
export type ApprovalRiskTier = "standard" | "destructive";
export type ApprovalScope = "once" | "session_exact";

export const DEFAULT_APPROVAL_TTL_MS = 120_000;
export const DEFAULT_APPROVAL_TOKEN_TTL_MS = 120_000;

export interface CreateApprovalInput {
	tool: string;
	summary: string;
	digest: string;
	cwd?: string;
	argv?: string[];
	riskTier?: ApprovalRiskTier;
	ttlMs?: number;
	tokenId?: string;
	commandBasename?: string;
}

export interface ApprovalRecord {
	approvalId: string;
	challengeId: string;
	approvalCode: string;
	status: ApprovalStatus;
	tool: string;
	summary: string;
	digest: string;
	cwd?: string;
	argv?: string[];
	riskTier: ApprovalRiskTier;
	createdAt: number;
	expiresAt: number;
	resolvedAt?: number;
	decision?: ApprovalDecision;
	scope?: ApprovalScope;
	tokenId?: string;
	commandBasename?: string;
}

export interface ApprovalDecisionInput {
	decision: ApprovalDecision;
	approvalCode?: string;
	scope?: ApprovalScope;
}

export interface ApprovalDecisionResult {
	ok: boolean;
	approvalId: string;
	status: ApprovalStatus;
	approved: boolean;
	approvalToken?: string;
	error?: string;
	httpStatus: number;
}

export interface ApprovalCancelResult {
	ok: boolean;
	approvalId: string;
	status: ApprovalStatus;
	error?: string;
	httpStatus: number;
}

export interface BridgeApprovalCoordinatorOptions {
	now?: () => number;
	defaultTtlMs?: number;
	tokenTtlMs?: number;
	maxRecords?: number;
}

interface IssuedApprovalToken {
	approvalId: string;
	digest: string;
	expiresAt: number;
	used: boolean;
}

const DESTRUCTIVE_EXECUTABLES = new Set([
	"rm",
	"rmdir",
	"del",
	"erase",
	"rd",
	"shred",
	"wipefs",
	"dd",
	"mkfs",
	"fdisk",
	"parted",
	"diskpart",
	"format",
	"chmod",
	"chown",
	"kill",
	"killall",
	"pkill",
	"shutdown",
	"reboot",
	"halt",
	"poweroff",
	"sh",
	"bash",
	"zsh",
	"dash",
	"fish",
	"ksh",
	"csh",
	"cmd",
	"powershell",
	"pwsh",
	"sudo",
	"su",
	"doas",
	"runas",
	// Scripting interpreters [R12-M1]
	"python",
	"python3",
	"python2",
	"py",
	"node",
	"deno",
	"bun",
	"perl",
	"ruby",
	"php",
	"lua",
	"awk",
	"osascript",
	// Network / exec tools [R12-M1]
	"curl",
	"wget",
	"nc",
	"ncat",
	"ssh",
	"scp",
	"find",
	"xargs",
	"env",
	// Command wrappers / package runners [R13-M1]
	"npx",
	"timeout",
	"nohup",
	"nice",
	"stdbuf",
	"setsid",
]);

const VERSIONED_INTERPRETER_RE =
	/^(python\d*(\.\d+)*|node\d*|perl\d*(\.\d+)*|ruby\d*(\.\d+)*|php\d*(\.\d+)*)$/;

export function normalizeCommandBasename(command: string): string {
	const trimmed = command.trim();
	const lastSlash = Math.max(trimmed.lastIndexOf("/"), trimmed.lastIndexOf("\\"));
	const base = (lastSlash >= 0 ? trimmed.slice(lastSlash + 1) : trimmed).toLowerCase();
	return base.replace(/\.(exe|cmd|bat|ps1|sh)$/i, "");
}

const GIT_GLOBAL_VALUE_FLAGS = new Set([
	"-C",
	"-c",
	"--git-dir",
	"--work-tree",
	"--namespace",
	"--config-env",
]);

const DOCKER_GLOBAL_VALUE_FLAGS = new Set([
	"-H",
	"--host",
	"--context",
	"-c",
	"--config",
	"-l",
	"--log-level",
	"--tlscacert",
	"--tlscert",
	"--tlskey",
]);

function findSubcommand(
	safeArgs: readonly string[],
	valueFlags: ReadonlySet<string>,
): { sub: string; restArgs: string[]; restLowerArgs: string[] } {
	for (let i = 0; i < safeArgs.length; i++) {
		const arg = safeArgs[i];
		if (!arg) continue;
		if (arg === "--") {
			const next = safeArgs[i + 1] ?? "";
			const rest = safeArgs.slice(i + 2);
			return {
				sub: next.toLowerCase(),
				restArgs: rest,
				restLowerArgs: rest.map((a) => a.toLowerCase()),
			};
		}
		if (arg.startsWith("-")) {
			if (
				!arg.includes("=") &&
				(valueFlags.has(arg) || valueFlags.has(arg.toLowerCase()))
			) {
				i += 1;
			}
			continue;
		}
		const rest = safeArgs.slice(i + 1);
		return {
			sub: arg.toLowerCase(),
			restArgs: rest,
			restLowerArgs: rest.map((a) => a.toLowerCase()),
		};
	}
	return { sub: "", restArgs: [], restLowerArgs: [] };
}

/**
 * Classifies a command + argv into `"destructive"` vs `"standard"` risk tier.
 * Destructive commands (file/disk deletion, shell interpreters, privilege escalation,
 * force git push/reset/clean, etc.) are never eligible for `session_exact` grant reuse.
 */
export function classifyExecRiskTier(
	command: string,
	args: readonly string[] = [],
): ApprovalRiskTier {
	const base = normalizeCommandBasename(command);
	if (!base) return "destructive";
	if (
		DESTRUCTIVE_EXECUTABLES.has(base) ||
		VERSIONED_INTERPRETER_RE.test(base) ||
		base.startsWith("mkfs.")
	) {
		return "destructive";
	}

	const safeArgs = args.map((a) => (typeof a === "string" ? a.trim() : ""));
	const lowerArgs = safeArgs.map((a) => a.toLowerCase());
	if (base === "git") {
		if (
			safeArgs.some((a) => {
				if (a === "-c" || a.startsWith("-c=")) return true;
				const lower = a.toLowerCase();
				return (
					lower === "--config-env" ||
					lower.startsWith("--config-env=") ||
					lower === "--upload-pack" ||
					lower.startsWith("--upload-pack=") ||
					lower === "--receive-pack" ||
					lower.startsWith("--receive-pack=") ||
					lower === "--exec" ||
					lower.startsWith("--exec=")
				);
			})
		) {
			return "destructive";
		}
		const { sub, restArgs, restLowerArgs } = findSubcommand(
			safeArgs,
			GIT_GLOBAL_VALUE_FLAGS,
		);
		if (sub === "push") {
			if (
				restLowerArgs.some(
					(a) =>
						a === "--force" ||
						a === "-f" ||
						a === "--force-with-lease" ||
						a === "--delete" ||
						a.startsWith("+") ||
						a.startsWith(":"),
				)
			) {
				return "destructive";
			}
		}
		if (
			sub === "reset" &&
			restLowerArgs.some((a) => a === "--hard" || a === "--merge")
		) {
			return "destructive";
		}
		if (
			sub === "clean" &&
			restLowerArgs.some((a) => a === "--force" || /^-[a-z]*f[a-z]*$/.test(a))
		) {
			return "destructive";
		}
		if (sub === "branch" && restArgs.some((a) => a === "-D")) {
			return "destructive";
		}
		if (
			(sub === "checkout" || sub === "restore") &&
			restLowerArgs.some((a) => a === "--force" || a === "-f")
		) {
			return "destructive";
		}
		if (sub === "filter-branch") {
			return "destructive";
		}
	}

	if (base === "docker") {
		const { sub } = findSubcommand(safeArgs, DOCKER_GLOBAL_VALUE_FLAGS);
		if (
			sub === "rm" ||
			sub === "rmi" ||
			sub === "prune" ||
			sub === "system" ||
			sub === "run" ||
			sub === "exec" ||
			sub === "cp" ||
			sub === "compose"
		) {
			return "destructive";
		}
	}

	if (base === "kubectl" && lowerArgs.includes("delete")) {
		return "destructive";
	}

	if (base === "terraform" && lowerArgs.includes("destroy")) {
		return "destructive";
	}

	return "standard";
}

function generateApprovalCode(): string {
	return `APPROVE-${crypto.randomBytes(4).toString("hex").toUpperCase()}`;
}

export function computeApprovalDigest(parts: {
	tokenId: string;
	method: string;
	path: string;
	body: unknown;
}): string {
	const canonical = JSON.stringify({
		tokenId: parts.tokenId,
		method: parts.method.toUpperCase(),
		path: parts.path,
		body: parts.body,
	});
	return crypto.createHash("sha256").update(canonical, "utf8").digest("hex");
}

/**
 * Human-in-the-Loop `202 Accepted` approval state machine.
 * Enforces monotonic state transitions: `pending -> approved | denied | expired | canceled`,
 * TTL expiration, idempotency for repeated identical decisions/cancels, and
 * digest-bound single-use approval tokens.
 */
export class BridgeApprovalCoordinator {
	private readonly now: () => number;
	private readonly defaultTtlMs: number;
	private readonly tokenTtlMs: number;
	private readonly maxRecords: number;
	private readonly records = new Map<string, ApprovalRecord>();
	private readonly approvalTokens = new Map<string, IssuedApprovalToken>();
	private readonly tokenByApprovalId = new Map<string, string>();
	private readonly sessionGrants = new Set<string>();

	constructor(options: BridgeApprovalCoordinatorOptions = {}) {
		this.now = options.now ?? (() => Date.now());
		this.defaultTtlMs = options.defaultTtlMs ?? DEFAULT_APPROVAL_TTL_MS;
		this.tokenTtlMs = options.tokenTtlMs ?? DEFAULT_APPROVAL_TOKEN_TTL_MS;
		this.maxRecords = options.maxRecords ?? 500;
	}

	pendingCount(): number {
		let count = 0;
		for (const record of this.records.values()) { this.refreshExpiration(record); if (record.status === "pending") count++; }
		return count;
	}

	private refreshExpiration(record: ApprovalRecord): void {
		if (record.status === "pending" && this.now() >= record.expiresAt) {
			record.status = "expired";
			record.resolvedAt = record.expiresAt;
		}
	}

	private pruneIfNeeded(): void {
		if (this.records.size < this.maxRecords) return;
		const oldestKey = this.records.keys().next().value;
		if (oldestKey) {
			this.records.delete(oldestKey);
			const tok = this.tokenByApprovalId.get(oldestKey);
			if (tok) {
				this.approvalTokens.delete(tok);
				this.tokenByApprovalId.delete(oldestKey);
			}
		}
	}

	createApproval(input: CreateApprovalInput): ApprovalRecord {
		this.pruneIfNeeded();
		const nowMs = this.now();
		const ttl = Math.max(1000, input.ttlMs ?? this.defaultTtlMs);
		const approvalId = `appr_${crypto.randomBytes(12).toString("hex")}`;
		const inferredRiskTier: ApprovalRiskTier =
			input.riskTier === "destructive" || input.tool === "cli_auto_approve"
				? "destructive"
				: input.argv && input.argv.length > 0
					? classifyExecRiskTier(input.argv[0], input.argv.slice(1))
					: input.commandBasename
						? classifyExecRiskTier(input.commandBasename, [])
						: (input.riskTier ?? "standard");
		const record: ApprovalRecord = {
			approvalId,
			challengeId: approvalId,
			approvalCode: generateApprovalCode(),
			status: "pending",
			tool: input.tool,
			summary: input.summary,
			digest: input.digest,
			cwd: input.cwd,
			argv: input.argv,
			riskTier: inferredRiskTier,
			createdAt: nowMs,
			expiresAt: nowMs + ttl,
			tokenId: input.tokenId,
			commandBasename: input.commandBasename,
		};
		this.records.set(approvalId, record);
		return { ...record };
	}

	get(approvalId: string): ApprovalRecord | null {
		const record = this.records.get(approvalId);
		if (!record) return null;
		this.refreshExpiration(record);
		return { ...record };
	}

	getApprovedToken(approvalId: string): string | null {
		const record = this.records.get(approvalId);
		if (!record) return null;
		this.refreshExpiration(record);
		if (record.status !== "approved") return null;
		const token = this.tokenByApprovalId.get(approvalId);
		if (!token) return null;
		const entry = this.approvalTokens.get(token);
		if (!entry || entry.used || this.now() >= entry.expiresAt) {
			if (entry) this.approvalTokens.delete(token);
			this.tokenByApprovalId.delete(approvalId);
			return null;
		}
		return token;
	}

	decide(approvalId: string, input: ApprovalDecisionInput): ApprovalDecisionResult {
		const record = this.records.get(approvalId);
		if (!record) {
			return {
				ok: false,
				approvalId,
				status: "expired",
				approved: false,
				error: "approval_not_found",
				httpStatus: 404,
			};
		}

		this.refreshExpiration(record);

		if (input.decision !== "approve" && input.decision !== "deny") {
			return {
				ok: false,
				approvalId,
				status: record.status,
				approved: false,
				error: "invalid_decision",
				httpStatus: 400,
			};
		}

		if (input.decision === "approve") {
			if (
				typeof input.approvalCode !== "string" ||
				input.approvalCode.trim().length === 0
			) {
				return {
					ok: false,
					approvalId,
					status: record.status,
					approved: false,
					error: "approval_code_required",
					httpStatus: 400,
				};
			}
			if (input.approvalCode !== record.approvalCode) {
				return {
					ok: false,
					approvalId,
					status: record.status,
					approved: false,
					error: "invalid_approval_code",
					httpStatus: 400,
				};
			}
		} else if (
			input.approvalCode !== undefined &&
			input.approvalCode !== record.approvalCode
		) {
			return {
				ok: false,
				approvalId,
				status: record.status,
				approved: false,
				error: "invalid_approval_code",
				httpStatus: 400,
			};
		}

		// Monotonic transition & idempotency check
		if (record.status !== "pending") {
			if (
				(record.status === "approved" && input.decision === "approve") ||
				(record.status === "denied" && input.decision === "deny")
			) {
				const existingToken =
					record.status === "approved"
						? this.tokenByApprovalId.get(approvalId)
						: undefined;
				return {
					ok: true,
					approvalId,
					status: record.status,
					approved: record.status === "approved",
					...(existingToken ? { approvalToken: existingToken } : {}),
					httpStatus: 200,
				};
			}
			return {
				ok: false,
				approvalId,
				status: record.status,
				approved: false,
				error: `approval_already_${record.status}`,
				httpStatus: 409,
			};
		}

		const nowMs = this.now();
		record.decision = input.decision;
		record.resolvedAt = nowMs;
		record.scope = input.scope ?? "once";

		if (input.decision === "deny") {
			record.status = "denied";
			return {
				ok: true,
				approvalId,
				status: "denied",
				approved: false,
				httpStatus: 200,
			};
		}

		record.status = "approved";
		const approvalToken = `nat_${crypto.randomBytes(24).toString("base64url")}`;
		this.approvalTokens.set(approvalToken, {
			approvalId,
			digest: record.digest,
			expiresAt: nowMs + this.tokenTtlMs,
			used: false,
		});
		this.tokenByApprovalId.set(approvalId, approvalToken);

		if (
			record.scope === "session_exact" &&
			record.riskTier !== "destructive" &&
			record.tokenId &&
			record.commandBasename &&
			record.cwd
		) {
			this.sessionGrants.add(
				this.makeSessionGrantKey(
					record.tokenId,
					record.tool,
					record.commandBasename,
					record.cwd,
				),
			);
		}

		return {
			ok: true,
			approvalId,
			status: "approved",
			approved: true,
			approvalToken,
			httpStatus: 200,
		};
	}

	cancel(approvalId: string): ApprovalCancelResult {
		const record = this.records.get(approvalId);
		if (!record) {
			return {
				ok: false,
				approvalId,
				status: "expired",
				error: "approval_not_found",
				httpStatus: 404,
			};
		}

		this.refreshExpiration(record);

		if (record.status === "canceled") {
			return {
				ok: true,
				approvalId,
				status: "canceled",
				httpStatus: 200,
			};
		}

		if (record.status !== "pending") {
			return {
				ok: false,
				approvalId,
				status: record.status,
				error: `approval_already_${record.status}`,
				httpStatus: 409,
			};
		}

		record.status = "canceled";
		record.resolvedAt = this.now();
		return {
			ok: true,
			approvalId,
			status: "canceled",
			httpStatus: 200,
		};
	}

	consumeApprovalToken(token: string, expectedDigest: string): boolean {
		if (!token || typeof token !== "string") return false;
		const entry = this.approvalTokens.get(token);
		if (!entry) return false;
		if (entry.used || this.now() >= entry.expiresAt) {
			this.approvalTokens.delete(token);
			return false;
		}
		if (entry.digest !== expectedDigest) {
			return false;
		}
		entry.used = true;
		this.approvalTokens.delete(token);
		return true;
	}

	hasSessionGrant(params: {
		tokenId: string;
		tool: string;
		commandBasename: string;
		cwd: string;
	}): boolean {
		if (params.tool === "cli_auto_approve") {
			return false;
		}
		return this.sessionGrants.has(
			this.makeSessionGrantKey(
				params.tokenId,
				params.tool,
				params.commandBasename,
				params.cwd,
			),
		);
	}

	private makeSessionGrantKey(
		tokenId: string,
		tool: string,
		commandBasename: string,
		cwd: string,
	): string {
		return `${tokenId}\0${tool}\0${commandBasename}\0${cwd}`;
	}
}
