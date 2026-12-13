/**
 * Claude CLI permission-prompt bridge (alpha-bridge-cli-approval-1211).
 *
 * Installed Claude Code (2.1.310, `claude --help` 313 lines) has NO
 * `--permission-prompt-tool` flag, so the bridge delegates permission
 * prompts through the documented PreToolUse hook channel instead: claude is
 * launched with `--settings <per-turn tmpfile>` whose `hooks.PreToolUse`
 * entries invoke the bundled helper (`bin/naia-claude-permission.mjs`).
 * The helper asks the bridge over loopback with a per-turn token; the bridge
 * creates an approval and emits an SSE `approval_request` chunk the shell
 * already renders as a card. Timeout / disconnect / turn-cancel observed by
 * the helper prints deny (fail-closed). A Claude-side hook timeout or a hook
 * child that fails to start is non-blocking in Claude Code, so then there is
 * no helper output and Claude falls back to its own default `-p` permission
 * flow (deny for gated tools, as before the bridge; finding #4). claude argv
 * never sets `--permission-mode`, so that fallback cannot become allow.
 *
 * This module is pure (no I/O): settings-shape builders, hook tool
 * classification, and the local gating decision. Server re-validates every
 * gated request with realpath containment before creating an approval.
 */
import path from "node:path";
import { fileURLToPath } from "node:url";

export type ClaudeHookToolClass = "exec" | "browser" | "other";

export type ClaudeHookVerdict = "ask" | "deny" | "ignore";

export interface ClaudeHookToolInput {
	toolName: string;
	toolInput: Record<string, unknown>;
	toolUseId?: string;
}

export interface ClaudePermissionPolicy {
	allowExec: boolean;
	allowBrowser: boolean;
	workspaceAllow: string[];
}

export interface ClaudeHookAction {
	verdict: ClaudeHookVerdict;
	/** Korean reason shown to the model (and thus the shell bubble). */
	reason?: string;
	/** Short Korean summary used for the approval card when verdict is ask. */
	summary: string;
	toolClass: ClaudeHookToolClass;
	filePath?: string;
	command?: string;
}

export interface ClaudeApprovalEventPayload {
	requestId: string;
	approvalId: string;
	challengeId: string;
	approvalCode: string;
	tool: string;
	summary: string;
	riskTier: "standard" | "destructive";
	expiresAt: number;
}

const EXEC_TOOLS = new Set(["Write", "Edit", "NotebookEdit", "Bash"]);
const BROWSER_TOOLS = new Set(["WebFetch", "WebSearch"]);
/**
 * Visible-browser control tools exposed to the model through the bundled MCP
 * server when the bridge runs with --allow-browser (item 3). They drive the
 * user's visible browser via loopback CDP and always go through the bridge
 * approval card — never silently allowed, never a headless bypass.
 */
const BROWSER_CONTROL_TOOLS = new Set([
	"browser_open",
	"browser_navigate",
	"browser_snapshot",
	"browser_screenshot",
]);
const FILE_TOOLS = new Set(["Write", "Edit", "NotebookEdit"]);

export const CLAUDE_PERMISSION_HOOK_MATCHERS = [
	"Write|Edit|NotebookEdit|Bash",
	"WebFetch|WebSearch",
] as const;

/**
 * MCP servers surface as `mcp__<server>__<tool>` in hook payloads; the bridge
 * gate cares about the leaf tool name.
 */
export function stripMcpToolPrefix(toolName: string): string {
	const marker = "__";
	const last = toolName.lastIndexOf(marker);
	if (toolName.startsWith("mcp__") && last > "mcp__".length) {
		return toolName.slice(last + marker.length);
	}
	return toolName;
}

export function classifyClaudeHookTool(toolName: string): ClaudeHookToolClass {
	const leaf = stripMcpToolPrefix(toolName);
	if (EXEC_TOOLS.has(leaf)) return "exec";
	if (BROWSER_TOOLS.has(leaf)) return "browser";
	if (BROWSER_CONTROL_TOOLS.has(leaf)) return "browser";
	return "other";
}

function asNonEmptyString(value: unknown): string | null {
	if (typeof value !== "string") return null;
	const trimmed = value.trim();
	return trimmed.length > 0 ? trimmed : null;
}

/** Lexical containment only; the server re-checks with realpath. */
export function isPathInsideWorkspaceAllow(
	filePath: string,
	workspaceAllow: string[],
): boolean {
	const normalized = path.resolve(filePath);
	for (const root of workspaceAllow) {
		if (typeof root !== "string" || root.trim().length === 0) continue;
		const base = path.resolve(root.trim());
		if (normalized === base || normalized.startsWith(base + path.sep)) {
			return true;
		}
	}
	return false;
}

function truncateSummary(text: string, max = 120): string {
	const oneLine = text.replace(/\s+/g, " ").trim();
	if (oneLine.length <= max) return oneLine;
	return `${oneLine.slice(0, max)}…`;
}

export function decideClaudeHookAction(
	input: ClaudeHookToolInput,
	policy: ClaudePermissionPolicy,
): ClaudeHookAction {
	const toolName = stripMcpToolPrefix(input.toolName);
	const toolClass = classifyClaudeHookTool(toolName);
	const toolInput = input.toolInput ?? {};

	if (toolClass === "other") {
		return { verdict: "ignore", summary: toolName, toolClass };
	}

	if (toolClass === "exec" && !policy.allowExec) {
		return {
			verdict: "deny",
			toolClass,
			summary: `${toolName} 실행 거부됨 (로컬 명령 실행 꺼짐)`,
			reason:
				"로컬 명령 실행이 꺼져 있습니다. " +
				"쓰기·명령을 쓰려면 --allow-exec 로 브리지를 다시 실행하세요.",
		};
	}
	if (toolClass === "browser" && !policy.allowBrowser) {
		const isControl = BROWSER_CONTROL_TOOLS.has(toolName);
		return {
			verdict: "deny",
			toolClass,
			summary: isControl
				? `${toolName} 거부됨 (가시 브라우저 제어 꺼짐)`
				: `${toolName} 가져오기 거부됨 (로컬 브라우저 제어 꺼짐)`,
			reason:
				"로컬 브라우저 제어가 꺼져 있습니다. " +
				(isControl
					? "가시 브라우저 조종을 쓰려면 --allow-browser 로 브리지를 다시 실행하세요."
					: "웹 가져오기를 쓰려면 --allow-browser 로 브리지를 다시 실행하세요."),
		};
	}

	if (FILE_TOOLS.has(toolName)) {
		const filePath = asNonEmptyString(toolInput["file_path"]);
		if (!filePath) {
			return {
				verdict: "deny",
				toolClass,
				summary: `${toolName} 거부됨 (대상 경로 없음)`,
				reason: "대상 파일 경로가 없어 승인할 수 없습니다.",
			};
		}
		if (!isPathInsideWorkspaceAllow(filePath, policy.workspaceAllow)) {
			return {
				verdict: "deny",
				toolClass,
				filePath,
				summary: `${toolName} 거부됨 (작업 폴더 밖)`,
				reason:
					"작업 폴더 밖에는 쓸 수 없습니다. " +
					"브리지 작업 폴더 안의 경로로 다시 시도하세요.",
			};
		}
		return {
			verdict: "ask",
			toolClass,
			filePath,
			summary: truncateSummary(`${toolName} ${filePath}`),
		};
	}

	// Bash / WebFetch / WebSearch: ask the shell via the approval card.
	const command =
		toolName === "Bash"
			? asNonEmptyString(toolInput["command"])
			: asNonEmptyString(toolInput["url"]);
	if (toolName === "Bash") {
		if (!command) {
			return {
				verdict: "deny",
				toolClass,
				summary: "Bash 거부됨 (명령 없음)",
				reason: "실행할 명령이 없어 승인할 수 없습니다.",
			};
		}
		return {
			verdict: "ask",
			toolClass,
			command,
			summary: truncateSummary(`Bash ${command}`),
		};
	}
	return {
		verdict: "ask",
		toolClass,
		summary: truncateSummary(`${toolName} ${command ?? ""}`.trim() || toolName),
	};
}

export interface ClaudePermissionSettingsOptions {
	/** Shell command the PreToolUse hook runs (node + helper + token env). */
	helperCommand: string;
	/** Hook `timeout` in seconds (fail-closed when it fires). */
	hookTimeoutSec: number;
}

export function buildClaudePermissionSettings(
	options: ClaudePermissionSettingsOptions,
): Record<string, unknown> {
	const timeout = Math.max(1, Math.floor(options.hookTimeoutSec));
	return {
		hooks: {
			PreToolUse: CLAUDE_PERMISSION_HOOK_MATCHERS.map((matcher) => ({
				matcher,
				hooks: [{ type: "command", command: options.helperCommand, timeout }],
			})),
		},
	};
}

export function buildClaudePermissionHelperCommand(options: {
	nodePath: string;
	helperPath: string;
	permissionToken: string;
}): string {
	const quote = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;
	return (
		`NAIA_PERMISSION_TOKEN=${quote(options.permissionToken)} ` +
		`${quote(options.nodePath)} ${quote(options.helperPath)}`
	);
}

/**
 * Default runnable helper for PreToolUse hook commands: the bundled entry
 * script `bin/naia-claude-permission.mjs` (it imports the compiled file in
 * this package's `dist/`). The bare `dist/claude-permission-helper.js`
 * module must NOT be used here: it is a library with no stdin entrypoint,
 * so running it directly stays silent and Claude falls back to its own
 * default `-p` permission flow (the original silent deny, finding #1).
 * No existence gate here (both files appear after build/packaging).
 */
export function defaultClaudePermissionHelperPath(): string {
	const packageRoot = path.resolve(
		path.dirname(fileURLToPath(import.meta.url)),
		"..",
	);
	return path.join(packageRoot, "bin", "naia-claude-permission.mjs");
}

export function formatHookAllow(): string {
	return JSON.stringify({
		hookSpecificOutput: {
			hookEventName: "PreToolUse",
			permissionDecision: "allow",
		},
	});
}

export function formatHookDeny(reason: string): string {
	return JSON.stringify({
		hookSpecificOutput: {
			hookEventName: "PreToolUse",
			permissionDecision: "deny",
			permissionDecisionReason: reason,
		},
	});
}
