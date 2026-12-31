import type {
	ChatApprovalCardViewModel,
	ChatApprovalRequest,
	ChatApprovalTier,
	ChatDlpPolicy,
} from "./types.js";

export interface ClassifyApprovalTierOptions {
	readOnly?: boolean;
	irreversible?: boolean;
	externalSideEffect?: boolean;
	secretAdjacent?: boolean;
}

const EXPLICIT_CODE_TOKENS = new Set([
	// Destructive
	"delete",
	"remove",
	"rm",
	"unlink",
	"purge",
	"drop",
	"wipe",
	"destroy",
	"truncate",
	"reset",
	"format",
	// External send / publish / network egress
	"send",
	"mail",
	"gmail",
	"email",
	"dm",
	"post",
	"publish",
	"tweet",
	"broadcast",
	"webhook",
	"upload",
	"deploy",
	"push",
	"share_external",
	"submit",
	// Secret / credential / privilege
	"secret",
	"secrets",
	"credential",
	"credentials",
	"token",
	"tokens",
	"apikey",
	"password",
	"passwords",
	"passwd",
	"cookie",
	"cookies",
	"oauth",
	"jwt",
	"bearer",
	"env",
	"dotenv",
	"exfiltrate",
	"keyring",
	"keychain",
	"sudo",
	"chmod",
	"chown",
	"revoke",
]);

const EXPLICIT_CODE_COMPOUNDS = [
	"share_external",
	"export_external",
	"upload_external",
] as const;

const EXPLICIT_CODE_TOKEN_PAIRS: readonly (readonly [string, string])[] = [
	// Secret / key patterns
	["api", "key"],
	["api", "keys"],
	["private", "key"],
	["access", "key"],
	["secret", "key"],
	["signing", "key"],
	["ssh", "key"],
	["encryption", "key"],
	["auth", "key"],
	["master", "key"],
	["client", "secret"],
	// External share / egress patterns
	["share", "external"],
	["share", "public"],
	["share", "link"],
	["export", "external"],
	["upload", "external"],
	["external", "link"],
	["send", "mail"],
	["mail", "send"],
];

const EXPLICIT_CODE_COMPACT_COMPOUNDS = [
	"apikey",
	"privatekey",
	"accesskey",
	"secretkey",
	"shareexternal",
	"externalshare",
	"exportexternal",
	"uploadexternal",
	"publicshare",
	"sharepublic",
] as const;

const RESTRICTED_AUTO_TOKENS = new Set([
	"key",
	"keys",
	"external",
	"share",
	"shared",
	"public",
	"auth",
	"login",
	"session",
	"admin",
	"system",
	"network",
	"http",
	"https",
	"url",
	"env",
	"dotenv",
	"config",
	"settings",
	"wallet",
	"bank",
	"card",
	"payment",
	"billing",
	"ssh",
	"gpg",
	"cert",
	"certificate",
	"pem",
]);

const CONFIRM_TOKENS = new Set([
	"write",
	"edit",
	"modify",
	"update",
	"create",
	"save",
	"patch",
	"append",
	"move",
	"rename",
	"copy",
	"mkdir",
	"fill",
	"exec",
	"execute",
	"run",
	"spawn",
	"shell",
	"bash",
	"command",
	"install",
	"uninstall",
	"apply",
	"commit",
	"merge",
	"sync",
]);

const AUTO_READ_ONLY_TOKENS = new Set([
	"read",
	"get",
	"list",
	"ls",
	"search",
	"find",
	"grep",
	"stat",
	"inspect",
	"probe",
	"view",
	"count",
	"status",
	"check",
	"head",
	"tail",
	"cat",
	"glob",
	"outline",
	"preview",
]);

const RAW_APPROVAL_CODE_RE = /\bAPPROVE-[A-Z0-9_-]+\b/gi;

/**
 * Tokenizes a tool name across `.`, `_`, `-`, `/`, `:`, whitespace, AND camelCase
 * boundaries (e.g., `gmail.send` -> `["gmail", "send"]`,
 * `file.read_write` -> `["file", "read", "write"]`,
 * `sendEmail` -> `["send", "email"]`).
 */
export function tokenizeToolName(toolName: string): string[] {
	if (typeof toolName !== "string") {
		return [];
	}
	const trimmed = toolName.trim();
	if (trimmed.length === 0) {
		return [];
	}
	const withCamelSpaces = trimmed
		.replace(/([a-z0-9])([A-Z])/g, "$1 $2")
		.replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2");
	return withCamelSpaces
		.split(/[._\-/:\s]+/)
		.map((part) => part.toLowerCase())
		.filter((part) => part.length > 0);
}

/**
 * Strips any raw `APPROVE-...` approval tokens from user-visible text and
 * collapses leftover redundant whitespace or empty delimiters cleanly.
 */
export function redactApprovalCodes(text: string): string {
	if (typeof text !== "string" || text.length === 0) {
		return "";
	}
	return text
		.replace(RAW_APPROVAL_CODE_RE, "")
		.replace(/\(\s*\)/g, "")
		.replace(/\[\s*\]/g, "")
		.replace(/\s+([,.;:!?])/g, "$1")
		.replace(/([:;,-])\s*([:;,-])+/g, "$1")
		.replace(/^\s*[:;,-]+\s*/, "")
		.replace(/\s*[:;,-]+\s*$/, "")
		.replace(/\s{2,}/g, " ")
		.trim();
}

/**
 * Classifies a tool invocation into the 3-tier confirmation UX model,
 * strictly **highest-risk first (fail-closed)**:
 * 1. `"explicit_code"`: any destructive, external-send/egress, or secret/privilege token
 *    (or explicit `irreversible` / `externalSideEffect` / `secretAdjacent` flag).
 * 2. `"confirm"`: any mutating or command-execution token.
 * 3. `"auto"`: ONLY when read-only (`opts.readOnly === true` or a read-only token matches)
 *    AND ZERO `explicit_code` or `confirm` tokens match.
 * 4. Any unrecognized or ambiguous tool name defaults fail-closed to `"confirm"`.
 */
export function classifyApprovalTier(
	toolName: string,
	opts: ClassifyApprovalTierOptions = {},
): ChatApprovalTier {
	if (
		opts.irreversible === true ||
		opts.externalSideEffect === true ||
		opts.secretAdjacent === true
	) {
		return "explicit_code";
	}

	const tokens = tokenizeToolName(toolName);
	const tokenSet = new Set(tokens);
	const compactTokens = tokens.join("");
	const lowerRaw = typeof toolName === "string" ? toolName.toLowerCase() : "";

	// 1. Highest risk first: explicit_code
	if (
		tokens.some((tok) => EXPLICIT_CODE_TOKENS.has(tok)) ||
		EXPLICIT_CODE_COMPOUNDS.some((compound) => lowerRaw.includes(compound)) ||
		EXPLICIT_CODE_TOKEN_PAIRS.some(
			([a, b]) => tokenSet.has(a) && tokenSet.has(b),
		) ||
		EXPLICIT_CODE_COMPACT_COMPOUNDS.some((compound) =>
			compactTokens.includes(compound),
		)
	) {
		return "explicit_code";
	}

	// 2. Medium risk: confirm
	if (tokens.some((tok) => CONFIRM_TOKENS.has(tok))) {
		return "confirm";
	}

	// 3. Low risk: auto (ONLY when zero explicit_code/confirm/restricted tokens matched)
	if (
		!tokens.some((tok) => RESTRICTED_AUTO_TOKENS.has(tok)) &&
		(opts.readOnly === true ||
			tokens.some((tok) => AUTO_READ_ONLY_TOKENS.has(tok)))
	) {
		return "auto";
	}

	// 4. Unrecognized / ambiguous / restricted -> fail-closed to confirm
	return "confirm";
}

/**
 * Builds a host-agnostic approval card view model enforcing the 3-tier UX rules:
 * - `showRawCode` is `true` ONLY when `approval.tier === "explicit_code"` and a non-empty `code` is present.
 * - Whenever `tier !== "explicit_code"` (`showRawCode === false`):
 *   - `code` and `displayCode` are strictly `undefined`.
 *   - Any raw `APPROVE-...` token embedded in `target` or `summary` is redacted.
 * - `allowOneClickConfirm` is `true` for `tier === "confirm"`.
 * - `copyCodeAllowed` is `false` under `mode-a` (strictest), `mode-b` (guarded),
 *   or whenever `dlpPolicy?.blockClipboardCopy === true`.
 * - `isExpired(nowMs)` returns `true` when `nowMs >= approval.expiresAt`.
 */
export function buildApprovalCardViewModel(
	approval: ChatApprovalRequest,
	dlpPolicy?: ChatDlpPolicy,
): ChatApprovalCardViewModel {
	const hasNonEmptyCode =
		typeof approval.code === "string" && approval.code.trim().length > 0;
	const showRawCode = approval.tier === "explicit_code" && hasNonEmptyCode;
	const clipboardBlocked =
		dlpPolicy?.blockClipboardCopy === true ||
		dlpPolicy?.mode === "mode-a" ||
		dlpPolicy?.mode === "mode-b";

	const target = showRawCode
		? approval.target
		: redactApprovalCodes(approval.target);
	const summary = showRawCode
		? approval.summary
		: redactApprovalCodes(approval.summary);

	return {
		requestId: approval.requestId,
		toolName: approval.toolName,
		tier: approval.tier,
		target,
		summary,
		...(approval.byteLength !== undefined
			? { byteLength: approval.byteLength }
			: {}),
		expiresAt: approval.expiresAt,
		showRawCode,
		...(showRawCode
			? { code: approval.code!.trim(), displayCode: approval.code!.trim() }
			: { code: undefined }),
		allowOneClickConfirm: approval.tier === "confirm",
		requiresExplicitCode: approval.tier === "explicit_code",
		autoApproved: approval.tier === "auto",
		copyCodeAllowed: showRawCode && !clipboardBlocked,
		isExpired: (nowMs = Date.now()) => nowMs >= approval.expiresAt,
	};
}
