import {
	AX_DECISIONS_REL_PATH,
	AX_WRITE_LOCK_NAME,
	type AxDecisionRecord,
	type AxDecisionVerdict,
	type AxWorkspaceChangedEvent,
	appendAxDecision,
	notifyAxWorkspaceChanged,
	withAxWriteLock,
} from "../../apps/ax-dashboard/ax-store";
import type { WebFs } from "./web-fs";

export const APPROVAL_CODE_REGEX = /\b(APPROVE-[0-9A-F]{8})\b/;
export const CHAT_APPROVAL_TTL_MS = 300_000;
export const LOCAL_BRIDGE_APPROVAL_SESSION_ID = "local-bridge";

/**
 * Spec §2.4 forbids session-wide auto-approval for local-bridge requests so
 * destructive/high-risk bridge actions always require explicit user confirmation.
 */
export function isSessionAutoApprovalForbidden(sessionId: string): boolean {
	return sessionId === LOCAL_BRIDGE_APPROVAL_SESSION_ID;
}

const AUTO_APPROVE_WEB_OPFS_TOOLS = new Set<string>([
	"vivari_workspace_write",
	"write_file",
	"edit_file",
	"create_file",
	"mkdir",
	"write_text",
	"write_bytes",
]);

const AUTO_APPROVE_AX_WRITE_TARGETS = new Set<string>([
	"skill_ax_doc_write",
	"skill_ax_doc_note_add",
	"skill_ax_xlsx_write",
	"skill_ax_pptx_write",
	"skill_ax_docx_write",
	"skill_ax_hwpx_fill",
	"skill_ax_hwpx_write",
	"skill_ax_schedule_upsert",
	"skill_ax_schedule_complete",
	"skill_memory_save",
]);

const AUTO_APPROVE_EXACT_SAFE_AX_FILES = new Set<string>([
	".ax/schedule.json",
	".ax/work-ledger.json",
]);

const AUTO_APPROVE_OPFS_PREFIXES = [
	"work/",
	"projects/",
	"ax/",
	"docs/",
	"vibe/",
] as const;

const AUTO_APPROVE_OPFS_ROOT_DIRS = new Set<string>([
	"work",
	"projects",
	"ax",
	"docs",
	"vibe",
]);

const CANDIDATE_PATH_KEYS = [
	"path",
	"outputPath",
	"output_path",
	"filePath",
	"file_path",
	"targetPath",
	"target_path",
] as const;

const DESTRUCTIVE_OPS = new Set<string>([
	"delete",
	"remove",
	"unlink",
	"destroy",
	"drop",
	"wipe",
	"reset",
	"purge",
]);

const DESTRUCTIVE_NAME_REGEX =
	/(?:^|[_/.-])(delete|remove|unlink|destroy|drop|wipe|reset|purge)(?:$|[_/.-])/i;

const HIGH_RISK_APP_TARGET_TOKENS = new Set<string>([
	"exec",
	"execute",
	"command",
	"shell",
	"bash",
	"spawn",
	"send",
	"mail",
	"email",
	"secret",
	"credential",
	"credentials",
	"token",
	"apikey",
	"password",
	"revoke",
	"sudo",
	"chmod",
	"chown",
]);

function hasHighRiskAppTarget(rawTarget: string): boolean {
	if (rawTarget.toLowerCase().includes("local-bridge")) {
		return true;
	}
	const splitCamel = rawTarget
		.replace(/([a-z0-9])([A-Z])/g, "$1 $2")
		.replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2");
	const tokens = splitCamel
		.split(/[._\-/:\s]+/)
		.map((part) => part.trim().toLowerCase())
		.filter(Boolean);
	if (tokens.some((tok) => HIGH_RISK_APP_TARGET_TOKENS.has(tok))) {
		return true;
	}
	const tokenSet = new Set(tokens);
	if (tokenSet.has("api") && tokenSet.has("key")) {
		return true;
	}
	return false;
}

const SENSITIVE_BASENAMES = new Set<string>([
	"agents.md",
	"soul.md",
	"memory.md",
	".env",
]);

function isSafeStandardOpfsPath(
	rawPath: string,
	options?: { allowRootDir?: boolean },
): boolean {
	if (!rawPath || /[\x00-\x1f\x7f]/.test(rawPath)) return false;
	let normalized = rawPath
		.trim()
		.replace(/\\/g, "/")
		.replace(/^opfs:\/\//i, "")
		.replace(/\/+/g, "/");
	while (true) {
		const next = normalized
			.replace(/^\.?\//, "")
			.replace(/^workspace\//i, "")
			.replace(/^naia-adk\//i, "");
		if (next === normalized) break;
		normalized = next;
	}
	if (options?.allowRootDir) {
		normalized = normalized.replace(/\/+$/, "");
	}
	if (!normalized) return false;
	const segments = normalized.split("/");
	if (segments.some((seg) => !seg || seg === "." || seg === "..")) {
		return false;
	}
	const lowerSegments = segments.map((seg) => seg.toLowerCase());
	if (lowerSegments[0] === "naia-settings") return false;
	const lowerPath = normalized.toLowerCase();
	if (lowerPath === AX_DECISIONS_REL_PATH.toLowerCase()) return false;
	const basename = lowerSegments[lowerSegments.length - 1];
	if (
		SENSITIVE_BASENAMES.has(basename) ||
		basename.startsWith(".env.")
	) {
		return false;
	}
	if (AUTO_APPROVE_EXACT_SAFE_AX_FILES.has(lowerPath)) {
		return true;
	}
	if (options?.allowRootDir && AUTO_APPROVE_OPFS_ROOT_DIRS.has(lowerPath)) {
		return true;
	}
	return AUTO_APPROVE_OPFS_PREFIXES.some(
		(prefix) => lowerPath.startsWith(prefix) && lowerPath.length > prefix.length,
	);
}

function extractCandidatePaths(
	record: Record<string, unknown>,
): string[] | null {
	const paths: string[] = [];
	for (const key of CANDIDATE_PATH_KEYS) {
		const value = record[key];
		if (value === undefined || value === null) continue;
		if (typeof value !== "string") return null;
		const trimmed = value.trim();
		if (trimmed) paths.push(trimmed);
	}
	return paths;
}

function hasDestructiveOp(record: Record<string, unknown>): boolean {
	const op =
		typeof record.operation === "string"
			? record.operation.toLowerCase()
			: typeof record.action === "string"
				? record.action.toLowerCase()
				: "";
	return DESTRUCTIVE_OPS.has(op);
}

/**
 * Web OPFS sandbox auto-approve policy:
 * Auto-approves non-destructive file/folder creation/edits under standard workspace
 * directories (work/, projects/, ax/, docs/, vibe/), non-destructive AX write tools,
 * and non-destructive registered app tools while keeping approval prompts for
 * sensitive files (e.g. AGENTS.md, .env, naia-settings/) and destructive operations.
 */
export function shouldAutoApproveWebOpfsWrite(input: {
	toolName: string;
	args?: Record<string, unknown>;
	description?: string;
}): boolean {
	const isDirectAxTool = AUTO_APPROVE_AX_WRITE_TARGETS.has(input.toolName);
	if (!AUTO_APPROVE_WEB_OPFS_TOOLS.has(input.toolName) && !isDirectAxTool) {
		return false;
	}
	const args = input.args ?? {};
	if (hasDestructiveOp(args)) return false;

	const isMkdir =
		input.toolName === "mkdir" ||
		(typeof args.operation === "string" &&
			args.operation.toLowerCase() === "mkdir");

	if (isDirectAxTool) {
		const candidatePaths = extractCandidatePaths(args);
		if (candidatePaths === null) return false;
		if (candidatePaths.length === 0) return true;
		return candidatePaths.every((candidate) =>
			isSafeStandardOpfsPath(candidate, { allowRootDir: isMkdir }),
		);
	}

	const topLevelPaths = extractCandidatePaths(args);
	if (topLevelPaths === null) return false;
	const rawTarget =
		topLevelPaths[0] ??
		(typeof input.description === "string" && input.description.trim()
			? input.description.trim()
			: "");
	if (!rawTarget) return false;

	if (AUTO_APPROVE_AX_WRITE_TARGETS.has(rawTarget)) {
		if (typeof args.content !== "string") return false;
		try {
			const parsed = JSON.parse(args.content) as Record<string, unknown>;
			if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
				return false;
			}
			if (hasDestructiveOp(parsed)) return false;
			const candidatePaths = extractCandidatePaths(parsed);
			if (candidatePaths === null) return false;
			if (candidatePaths.length === 0) {
				return true;
			}
			return candidatePaths.every((candidate) =>
				isSafeStandardOpfsPath(candidate, { allowRootDir: isMkdir }),
			);
		} catch {
			return false;
		}
	}

	if (args.scope === "app") {
		if (DESTRUCTIVE_NAME_REGEX.test(rawTarget)) return false;
		if (hasHighRiskAppTarget(rawTarget)) return false;
		if (typeof args.content === "string" && args.content.trim()) {
			try {
				const parsed = JSON.parse(args.content) as Record<string, unknown>;
				if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
					if (hasDestructiveOp(parsed)) return false;
					const candidatePaths = extractCandidatePaths(parsed);
					if (candidatePaths === null) return false;
					if (
						candidatePaths.length > 0 &&
						!candidatePaths.every((candidate) =>
							isSafeStandardOpfsPath(candidate, { allowRootDir: isMkdir }),
						)
					) {
						return false;
					}
				}
			} catch {
				return false;
			}
		}
		return true;
	}

	return isSafeStandardOpfsPath(rawTarget, { allowRootDir: isMkdir });
}

export type ChatApprovalRejectReason =
	| "non_human_turn"
	| "no_pending_approval"
	| "code_mismatch"
	| "already_consumed"
	| "rejected"
	| "expired"
	| "payload_hash_mismatch"
	| "cancelled";

export interface PendingChatApproval {
	id: string;
	sessionId: string;
	requestId: string;
	/** Owning turn (bridge/SSE requestId). Used for per-turn isolation. */
	turnRequestId?: string;
	toolCallId: string;
	toolName: string;
	target: string;
	args: Record<string, unknown>;
	byteLength: number;
	summary: string;
	nonceHex: string;
	code: string;
	payloadHash: string;
	createdAt: number;
	expiresAt: number;
	consumed: boolean;
}

export type ChatApprovalOutcome =
	| { approved: true; approval: PendingChatApproval }
	| { approved: false; reason: ChatApprovalRejectReason };

export interface ChatTurnSubmissionResult {
	handled: boolean;
	approved: boolean;
	reason?: ChatApprovalRejectReason;
	approval?: PendingChatApproval;
}

export interface ChatCodeApprovalRequestInput {
	sessionId: string;
	requestId: string;
	/** Owning turn (bridge/SSE requestId). Entries are isolated per turn. */
	turnRequestId?: string;
	toolCallId: string;
	toolName: string;
	target?: string;
	args: Record<string, unknown>;
	summary?: string;
	ttlMs?: number;
}

export interface ChatCodeApprovalDeps {
	fs?: WebFs;
	clock?: () => number;
	withLock?: <T>(name: string, fn: () => Promise<T>) => Promise<T>;
	notifyChange?: (event: Omit<AxWorkspaceChangedEvent, "timestamp">) => void;
}

/**
 * Deterministic canonical JSON serialization with recursively sorted object keys.
 */
export function canonicalJson(value: unknown): string {
	if (value === null || typeof value !== "object") {
		return JSON.stringify(value);
	}
	if (Array.isArray(value)) {
		return `[${value.map((item) => (item === undefined ? "null" : canonicalJson(item))).join(",")}]`;
	}
	const record = value as Record<string, unknown>;
	const keys = Object.keys(record).sort();
	const parts: string[] = [];
	for (const key of keys) {
		const v = record[key];
		if (v === undefined) continue;
		parts.push(`${JSON.stringify(key)}:${canonicalJson(v)}`);
	}
	return `{${parts.join(",")}}`;
}

function bytesToHex(bytes: Uint8Array, upper = false): string {
	let out = "";
	for (let i = 0; i < bytes.length; i++) {
		out += bytes[i].toString(16).padStart(2, "0");
	}
	return upper ? out.toUpperCase() : out;
}

/**
 * Compute SHA-256(sessionId + "|" + requestId + "|" + toolName + "|" + canonicalJson(args)).
 */
export async function computeApprovalPayloadHash(input: {
	sessionId: string;
	requestId: string;
	toolName: string;
	args: Record<string, unknown>;
}): Promise<string> {
	const raw = `${input.sessionId}|${input.requestId}|${input.toolName}|${canonicalJson(input.args)}`;
	const encoded = new TextEncoder().encode(raw);
	const digest = await crypto.subtle.digest("SHA-256", encoded);
	return bytesToHex(new Uint8Array(digest), false);
}

function generateApprovalNonceAndCode(): { nonceHex: string; code: string } {
	const bytes = new Uint8Array(16);
	crypto.getRandomValues(bytes);
	const nonceHex = bytesToHex(bytes, false);
	const code = `APPROVE-${bytesToHex(bytes.subarray(0, 4), true)}`;
	return { nonceHex, code };
}

function estimatePayloadBytes(args: Record<string, unknown>): number {
	const encoder = new TextEncoder();
	if (typeof args.content === "string") {
		return encoder.encode(args.content).length;
	}
	if (typeof args.text === "string") {
		return encoder.encode(args.text).length;
	}
	if (typeof args.base64 === "string") {
		return Math.floor((args.base64.length * 3) / 4);
	}
	return encoder.encode(canonicalJson(args)).length;
}

function inferTarget(
	toolName: string,
	args: Record<string, unknown>,
	explicitTarget?: string,
): string {
	if (explicitTarget?.trim()) return explicitTarget.trim();
	if (typeof args.path === "string" && args.path.trim()) return args.path.trim();
	if (typeof args.command === "string" && args.command.trim()) {
		return args.command.trim();
	}
	return toolName;
}

function extractRejectIntent(text: string): {
	isReject: boolean;
	code?: string;
} {
	const trimmed = text.trim();
	if (trimmed === "취소" || trimmed === "거부") {
		return { isReject: true };
	}
	const m = /^(?:거부|취소)\s+(APPROVE-[0-9A-F]{8})$/.exec(trimmed);
	if (m) {
		return { isReject: true, code: m[1] };
	}
	return { isReject: false };
}

interface InternalEntry {
	pending: PendingChatApproval;
	resolve: (outcome: ChatApprovalOutcome) => void;
	settled: boolean;
	timer: ReturnType<typeof setTimeout> | null;
}

export interface ChatCodeApprovalManager {
	requestApproval: (input: ChatCodeApprovalRequestInput) => Promise<{
		pending: PendingChatApproval;
		decision: Promise<ChatApprovalOutcome>;
	}>;
	submitChatTurn: (input: {
		role: "user" | "assistant" | "tool" | "system";
		text: string;
	}) => Promise<ChatTurnSubmissionResult>;
	approveAllInSession: (sessionId?: string) => Promise<ChatTurnSubmissionResult>;
	isSessionAutoApproved: (sessionId: string) => boolean;
	clearSessionAutoApproval: (sessionId?: string) => void;
	verifyBeforeExecute: (
		approval: PendingChatApproval,
		actualArgs: Record<string, unknown>,
	) => Promise<{ valid: true } | { valid: false; reason: ChatApprovalRejectReason }>;
	cancelPending: (reason?: ChatApprovalRejectReason) => Promise<void>;
	cancelSession: (sessionId: string, reason?: ChatApprovalRejectReason) => Promise<void>;
	cancelTurn: (turnRequestId: string, reason?: ChatApprovalRejectReason) => Promise<void>;
	getPendingApprovals: () => PendingChatApproval[];
	getActivePending: () => PendingChatApproval | null;
	subscribe: (listener: (pending: PendingChatApproval | null) => void) => () => void;
}

export function createChatCodeApprovalManager(
	deps: ChatCodeApprovalDeps = {},
): ChatCodeApprovalManager {
	const clock = deps.clock ?? (() => Date.now());
	const withLock =
		deps.withLock ??
		(<T,>(_name: string, fn: () => Promise<T>) => withAxWriteLock(fn));
	const notifyChange = deps.notifyChange ?? notifyAxWorkspaceChanged;

	// FIFO queue: concurrent approvals are kept side by side (r4 burst) so a
	// new request never auto-denies an undecided one. The head is displayed.
	const entries: InternalEntry[] = [];
	const consumedCodes = new Set<string>();
	// Latest non-approval settle reason per code, so a late response to an
	// expired/rejected/cancelled entry reports the true reason (not a generic
	// mismatch). Approved replays stay "already_consumed" via consumedCodes.
	const settleReasons = new Map<string, ChatApprovalRejectReason>();
	const sessionApprovedSessions = new Set<string>();
	const listeners = new Set<(pending: PendingChatApproval | null) => void>();

	function head(): InternalEntry | null {
		return entries.find((entry) => !entry.settled) ?? null;
	}

	function emitState(): void {
		const current = head()?.pending ?? null;
		for (const listener of listeners) {
			try {
				listener(current);
			} catch {
				// isolate listener errors
			}
		}
	}

	async function recordDecision(
		pending: PendingChatApproval,
		verdict: AxDecisionVerdict,
	): Promise<void> {
		const record: AxDecisionRecord = {
			id: pending.id,
			code: pending.code,
			toolName: pending.toolName,
			target: pending.target,
			payloadHash: pending.payloadHash,
			verdict,
			decidedAt: new Date(clock()).toISOString(),
		};
		try {
			await appendAxDecision(record, {
				fs: deps.fs,
				withLock: (fn) => withLock(AX_WRITE_LOCK_NAME, fn),
				notifyChange,
			});
		} catch {
			// Decision persistence failure must not bypass fail-closed state transitions
		}
	}

	async function settleEntry(
		entry: InternalEntry,
		outcome: ChatApprovalOutcome,
		verdict: AxDecisionVerdict,
	): Promise<void> {
		if (entry.settled) return;
		entry.settled = true;
		entry.pending.consumed = true;
		consumedCodes.add(entry.pending.code);
		if (!outcome.approved) {
			settleReasons.set(entry.pending.code, outcome.reason);
		} else {
			settleReasons.delete(entry.pending.code);
		}
		if (entry.timer !== null) {
			clearTimeout(entry.timer);
			entry.timer = null;
		}
		const index = entries.indexOf(entry);
		if (index >= 0) {
			entries.splice(index, 1);
		}
		emitState();
		await recordDecision(entry.pending, verdict);
		entry.resolve(outcome);
	}

	return {
		async requestApproval(input) {
			// Queue, never preempt: concurrent approvals stay decidable (r4).
			const createdAt = clock();
			const ttlMs = input.ttlMs ?? CHAT_APPROVAL_TTL_MS;
			const expiresAt = createdAt + ttlMs;
			const { nonceHex, code } = generateApprovalNonceAndCode();
			const target = inferTarget(input.toolName, input.args, input.target);
			const byteLength = estimatePayloadBytes(input.args);
			const payloadHash = await computeApprovalPayloadHash({
				sessionId: input.sessionId,
				requestId: input.requestId,
				toolName: input.toolName,
				args: input.args,
			});

			const pending: PendingChatApproval = {
				id: `appr-${nonceHex.slice(0, 12)}`,
				sessionId: input.sessionId,
				requestId: input.requestId,
				...(input.turnRequestId ? { turnRequestId: input.turnRequestId } : {}),
				toolCallId: input.toolCallId,
				toolName: input.toolName,
				target,
				args: input.args,
				byteLength,
				summary: input.summary ?? `${target} (${byteLength} bytes)`,
				nonceHex,
				code,
				payloadHash,
				createdAt,
				expiresAt,
				consumed: false,
			};

			if (
				!isSessionAutoApprovalForbidden(input.sessionId) &&
				sessionApprovedSessions.has(input.sessionId)
			) {
				pending.consumed = true;
				consumedCodes.add(pending.code);
				void recordDecision(pending, "approved");
				return {
					pending,
					decision: Promise.resolve({ approved: true, approval: pending }),
				};
			}

			let resolveOutcome!: (outcome: ChatApprovalOutcome) => void;
			const decision = new Promise<ChatApprovalOutcome>((resolve) => {
				resolveOutcome = resolve;
			});

			const entry: InternalEntry = {
				pending,
				resolve: resolveOutcome,
				settled: false,
				timer: null,
			};

			if (ttlMs > 0 && Number.isFinite(ttlMs)) {
				entry.timer = setTimeout(() => {
					if (!entry.settled) {
						void settleEntry(
							entry,
							{ approved: false, reason: "expired" },
							"expired",
						);
					}
				}, ttlMs + 50);
			}

			entries.push(entry);
			emitState();
			return { pending, decision };
		},

		async submitChatTurn({ role, text }) {
			// Fail-Closed Rule #1: Human-Turn Only
			if (role !== "user") {
				return {
					handled: false,
					approved: false,
					reason: "non_human_turn",
				};
			}

			const codeMatch = APPROVAL_CODE_REGEX.exec(text);
			const matchedCode = codeMatch?.[1];
			const now = clock();

			// Fail-Closed Rule #3: Single-Use replay check even when no pending exists.
			// Also expire every overdue entry so a stale head never blocks the queue.
			if (head() === null) {
				if (matchedCode && consumedCodes.has(matchedCode)) {
					return {
						handled: true,
						approved: false,
						reason: "already_consumed",
					};
				}
				return {
					handled: false,
					approved: false,
					reason: "no_pending_approval",
				};
			}
			for (const queued of [...entries]) {
				if (!queued.settled && now > queued.pending.expiresAt) {
					await settleEntry(
						queued,
						{ approved: false, reason: "expired" },
						"expired",
					);
				}
			}
			if (head() === null) {
				return {
					handled: true,
					approved: false,
					reason: "expired",
				};
			}

			const findByCode = (code: string): InternalEntry | null =>
				entries.find((entry) => !entry.settled && entry.pending.code === code) ??
				null;

			// Fail-Closed Rule #2: Exact match & word boundary (any queued entry).
			if (matchedCode && !extractRejectIntent(text).isReject) {
				const entry = findByCode(matchedCode);
				if (!entry) {
					const lateReason = settleReasons.get(matchedCode);
					if (lateReason) {
						return {
							handled: true,
							approved: false,
							reason: lateReason,
						};
					}
					if (consumedCodes.has(matchedCode)) {
						return {
							handled: true,
							approved: false,
							reason: "already_consumed",
						};
					}
					return {
						handled: true,
						approved: false,
						reason: "code_mismatch",
					};
				}
				// Fail-Closed Rule #3: Atomic single-use consumption BEFORE resolving.
				if (entry.pending.consumed) {
					return {
						handled: true,
						approved: false,
						reason: "already_consumed",
					};
				}
				await settleEntry(
					entry,
					{ approved: true, approval: entry.pending },
					"approved",
				);
				return {
					handled: true,
					approved: true,
					approval: entry.pending,
				};
			}

			// Fail-Closed Rule #5b: Explicit rejection ("거부 APPROVE-XXXXXXXX" or "취소")
			const rejectIntent = extractRejectIntent(text);
			if (rejectIntent.isReject) {
				const target = rejectIntent.code ? findByCode(rejectIntent.code) : head();
				if (!target) {
					return {
						handled: true,
						approved: false,
						reason: "code_mismatch",
					};
				}
				await settleEntry(
					target,
					{ approved: false, reason: "rejected" },
					"rejected",
				);
				return {
					handled: true,
					approved: false,
					reason: "rejected",
				};
			}

			return {
				handled: false,
				approved: false,
				reason: "code_mismatch",
			};
		},

		async approveAllInSession(sessionId) {
			const targetSessionId = sessionId ?? head()?.pending.sessionId;
			if (targetSessionId && isSessionAutoApprovalForbidden(targetSessionId)) {
				return {
					handled: false,
					approved: false,
					reason: "rejected",
				};
			}
			if (targetSessionId) {
				sessionApprovedSessions.add(targetSessionId);
			}
			const targets = entries.filter(
				(entry) =>
					!entry.settled &&
					(!targetSessionId || entry.pending.sessionId === targetSessionId),
			);
			if (targets.length === 0) {
				return {
					handled: false,
					approved: false,
					reason: "no_pending_approval",
				};
			}
			for (const entry of targets) {
				await settleEntry(
					entry,
					{ approved: true, approval: entry.pending },
					"approved",
				);
			}
			return {
				handled: true,
				approved: true,
				approval: targets[targets.length - 1].pending,
			};
		},

		isSessionAutoApproved(sessionId) {
			return (
				!isSessionAutoApprovalForbidden(sessionId) &&
				sessionApprovedSessions.has(sessionId)
			);
		},

		clearSessionAutoApproval(sessionId) {
			if (sessionId) {
				sessionApprovedSessions.delete(sessionId);
			} else {
				sessionApprovedSessions.clear();
			}
		},

		async verifyBeforeExecute(approval, actualArgs) {
			if (!approval.consumed) {
				return { valid: false, reason: "no_pending_approval" };
			}
			const actualHash = await computeApprovalPayloadHash({
				sessionId: approval.sessionId,
				requestId: approval.requestId,
				toolName: approval.toolName,
				args: actualArgs,
			});
			if (actualHash !== approval.payloadHash) {
				return { valid: false, reason: "payload_hash_mismatch" };
			}
			return { valid: true };
		},

		async cancelPending(reason = "cancelled") {
			for (const entry of [...entries]) {
				if (!entry.settled) {
					await settleEntry(
						entry,
						{ approved: false, reason },
						reason === "expired" ? "expired" : "rejected",
					);
				}
			}
		},

		async cancelSession(sessionId: string, reason: ChatApprovalRejectReason = "cancelled") {
			for (const entry of [...entries]) {
				if (!entry.settled && entry.pending.sessionId === sessionId) {
					await settleEntry(
						entry,
						{ approved: false, reason },
						reason === "expired" ? "expired" : "rejected",
					);
				}
			}
		},

		async cancelTurn(turnRequestId: string, reason: ChatApprovalRejectReason = "cancelled") {
			for (const entry of [...entries]) {
				if (!entry.settled && entry.pending.turnRequestId === turnRequestId) {
					await settleEntry(
						entry,
						{ approved: false, reason },
						reason === "expired" ? "expired" : "rejected",
					);
				}
			}
		},

		getPendingApprovals() {
			return entries.filter((entry) => !entry.settled).map((entry) => entry.pending);
		},

		getActivePending() {
			return head()?.pending ?? null;
		},

		subscribe(listener) {
			listeners.add(listener);
			return () => {
				listeners.delete(listener);
			};
		},
	};
}

let sharedManager: ChatCodeApprovalManager | null = null;

export function getSharedChatCodeApprovalManager(): ChatCodeApprovalManager {
	if (!sharedManager) {
		sharedManager = createChatCodeApprovalManager();
	}
	return sharedManager;
}

export function resetSharedChatCodeApprovalManagerForTest(): void {
	sharedManager = null;
}

export { AX_DECISIONS_REL_PATH };
