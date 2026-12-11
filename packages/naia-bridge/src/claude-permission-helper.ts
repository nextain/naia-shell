/**
 * PreToolUse hook helper for the claude adapter (alpha-bridge-cli-approval-1211).
 *
 * Invoked by Claude Code as `NAIA_PERMISSION_TOKEN=<per-turn> node
 * naia-claude-permission.mjs` with the hook JSON on stdin. It re-applies the
 * local gates (fail-closed without asking), asks the bridge over loopback for
 * gated tools, long-polls for the shell decision, and prints a PreToolUse
 * allow/deny JSON document to stdout (exit 0 in all cases: deny is a
 * decision, not a crash). Any error, timeout, or missing decision observed
 * by this helper prints deny. (A hook timeout enforced by Claude Code itself
 * kills this process, so no output is printed then; that case is non-blocking
 * in Claude Code and falls back to its default permission flow — see
 * `claude-permission.ts`, finding #4.)
 */
import {
	classifyClaudeHookTool,
	decideClaudeHookAction,
	formatHookAllow,
	formatHookDeny,
} from "./claude-permission.js";

export interface ClaudePermissionHelperEnv {
	NAIA_PERMISSION_TOKEN?: string;
	NAIA_BRIDGE_URL?: string;
	NAIA_WORKSPACES?: string;
	NAIA_ALLOW_EXEC?: string;
	NAIA_ALLOW_BROWSER?: string;
	NAIA_PERMISSION_WAIT_MS?: string;
}

export interface ClaudePermissionHelperDeps {
	env: ClaudePermissionHelperEnv;
	readStdin: () => Promise<string>;
	fetchImpl?: typeof fetch;
	now?: () => number;
	sleepMs?: (ms: number) => Promise<void>;
	writeStdout: (text: string) => void;
}

const DENY_FALLBACK_REASON =
	"승인을 확인하지 못했습니다. 안전을 위해 거부합니다.";

function parseEnabled(value: string | undefined): boolean {
	return value === "1" || value === "true";
}

function parseWorkspaces(raw: string | undefined): string[] {
	if (!raw) return [];
	try {
		const parsed: unknown = JSON.parse(raw);
		if (!Array.isArray(parsed)) return [];
		return parsed.filter(
			(v): v is string => typeof v === "string" && v.trim().length > 0,
		);
	} catch {
		return [];
	}
}

async function pollApprovalStatus(options: {
	baseUrl: string;
	permissionToken: string;
	approvalId: string;
	deadlineMs: number;
	now: () => number;
	sleepMs: (ms: number) => Promise<void>;
	fetchImpl: typeof fetch;
}): Promise<"approved" | "denied" | "timeout"> {
	for (;;) {
		if (options.now() >= options.deadlineMs) return "timeout";
		let status = "";
		try {
			const res = await options.fetchImpl(
				`${options.baseUrl}/v1/internal/claude-permission/status?approvalId=${encodeURIComponent(options.approvalId)}`,
				{ headers: { "X-Naia-Permission-Token": options.permissionToken } },
			);
			if (res.status === 200) {
				const data = (await res.json()) as { status?: unknown };
				status = typeof data.status === "string" ? data.status : "";
			} else {
				status = "denied";
			}
		} catch {
			return "denied";
		}
		if (status === "approved") return "approved";
		if (status === "denied" || status === "expired" || status === "canceled") {
			return "denied";
		}
		await options.sleepMs(1000);
	}
}

export async function runClaudePermissionHelper(
	deps: ClaudePermissionHelperDeps,
): Promise<number> {
	const env = deps.env ?? {};
	const now = deps.now ?? (() => Date.now());
	const sleepMs = deps.sleepMs ?? ((ms: number) => new Promise((r) => setTimeout(r, ms)));
	const fetchImpl = deps.fetchImpl ?? fetch;

	let raw = "";
	try {
		raw = await deps.readStdin();
	} catch {
		deps.writeStdout(formatHookDeny(DENY_FALLBACK_REASON));
		return 0;
	}
	let parsed: unknown = null;
	try {
		parsed = JSON.parse(raw) as unknown;
	} catch {
		deps.writeStdout(formatHookDeny(DENY_FALLBACK_REASON));
		return 0;
	}
	const obj =
		parsed && typeof parsed === "object" && !Array.isArray(parsed)
			? (parsed as Record<string, unknown>)
			: null;
	const toolName = typeof obj?.["tool_name"] === "string" ? (obj["tool_name"] as string) : "";
	const toolInput =
		obj?.["tool_input"] && typeof obj["tool_input"] === "object" && !Array.isArray(obj["tool_input"])
			? (obj["tool_input"] as Record<string, unknown>)
			: {};
	const toolUseId = typeof obj?.["tool_use_id"] === "string" ? (obj["tool_use_id"] as string) : undefined;
	if (!toolName) {
		deps.writeStdout(formatHookDeny(DENY_FALLBACK_REASON));
		return 0;
	}

	const policy = {
		allowExec: parseEnabled(env.NAIA_ALLOW_EXEC),
		allowBrowser: parseEnabled(env.NAIA_ALLOW_BROWSER),
		workspaceAllow: parseWorkspaces(env.NAIA_WORKSPACES),
	};
	const action = decideClaudeHookAction(
		{ toolName, toolInput, toolUseId },
		policy,
	);
	if (action.verdict === "ignore") {
		return 0;
	}
	if (action.verdict === "deny") {
		deps.writeStdout(formatHookDeny(action.reason ?? DENY_FALLBACK_REASON));
		return 0;
	}

	const baseUrl = (env.NAIA_BRIDGE_URL ?? "").trim().replace(/\/+$/, "");
	const permissionToken = (env.NAIA_PERMISSION_TOKEN ?? "").trim();
	if (!baseUrl || !permissionToken) {
		deps.writeStdout(formatHookDeny(DENY_FALLBACK_REASON));
		return 0;
	}

	// Ask the bridge: it re-validates gates (realpath containment included),
	// creates the approval, and emits the SSE approval_request for the card.
	let approvalId = "";
	let expiresAt = 0;
	try {
		const res = await fetchImpl(`${baseUrl}/v1/internal/claude-permission/request`, {
			method: "POST",
			headers: {
				"Content-Type": "application/json",
				"X-Naia-Permission-Token": permissionToken,
			},
			body: JSON.stringify({
				toolName,
				toolClass: classifyClaudeHookTool(toolName),
				filePath: action.filePath,
				command: action.command,
				summary: action.summary,
			}),
		});
		if (res.status !== 200) {
			deps.writeStdout(formatHookDeny(DENY_FALLBACK_REASON));
			return 0;
		}
		const data = (await res.json()) as {
			denied?: unknown;
			reason?: unknown;
			approvalId?: unknown;
			approvalCode?: unknown;
			expiresAt?: unknown;
		};
		if (data.denied === true) {
			deps.writeStdout(
				formatHookDeny(
					typeof data.reason === "string" && data.reason.trim()
						? data.reason
						: DENY_FALLBACK_REASON,
				),
			);
			return 0;
		}
		if (typeof data.approvalId !== "string" || !data.approvalId) {
			deps.writeStdout(formatHookDeny(DENY_FALLBACK_REASON));
			return 0;
		}
		approvalId = data.approvalId;
		expiresAt = typeof data.expiresAt === "number" ? data.expiresAt : 0;
	} catch {
		deps.writeStdout(formatHookDeny(DENY_FALLBACK_REASON));
		return 0;
	}

	const waitCapRaw = env.NAIA_PERMISSION_WAIT_MS;
	const waitCap = waitCapRaw !== undefined && waitCapRaw !== "" ? Number(waitCapRaw) : NaN;
	const hardCap = Number.isFinite(waitCap) && waitCap > 0 ? Math.floor(waitCap) : 280_000;
	const serverDeadline = expiresAt > now() ? expiresAt - 2000 : now();
	const deadlineMs = Math.min(now() + hardCap, Math.max(now(), serverDeadline));
	const verdict = await pollApprovalStatus({
		baseUrl,
		permissionToken,
		approvalId,
		deadlineMs,
		now,
		sleepMs,
		fetchImpl,
	});
	if (verdict === "approved") {
		deps.writeStdout(formatHookAllow());
		return 0;
	}
	deps.writeStdout(
		formatHookDeny(
			verdict === "timeout"
				? "승인 요청 시간이 지났습니다. 다시 시도하세요."
				: "승인이 거부되었습니다.",
		),
	);
	return 0;
}
