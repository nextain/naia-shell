import {
	isSessionAutoApprovalForbidden,
	shouldAutoApproveWebOpfsWrite,
} from "./chat-code-approval";

export type ShellApprovalTier = "auto" | "confirm" | "explicit_code";

export interface ClassifyShellApprovalTierInput {
	toolName: string;
	target?: string;
	sessionId?: string;
	args?: Record<string, unknown>;
	description?: string;
}

const APPROVAL_CODE_TOKEN_RE = /\bAPPROVE-[A-Z0-9_-]+\b/gi;

const EXPLICIT_CODE_TOKENS = new Set<string>([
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
	"submit",
	"secret",
	"credential",
	"credentials",
	"token",
	"apikey",
	"password",
	"keychain",
	"keyring",
	"sudo",
	"chmod",
	"chown",
	"revoke",
	"exec",
	"execute",
	"command",
	"shell",
	"bash",
	"spawn",
]);

const EXPLICIT_CODE_COMPOUND_PAIRS: ReadonlyArray<readonly [string, string]> = [
	["api", "key"],
	["private", "key"],
	["access", "key"],
	["secret", "key"],
	["share", "external"],
	["external", "share"],
	["export", "external"],
	["public", "share"],
	["send", "mail"],
	["mail", "send"],
];

const PURE_READ_ONLY_ALLOWLIST = new Set<string>([
	"file.read",
	"document.read",
	"workspace.read",
	"fs.read",
	"read_file",
	"list_files",
	"search_files",
	"grep",
	"glob",
	"stat",
	"status",
	"get_metadata",
]);

const SENSITIVE_BASENAMES = new Set<string>([
	".env",
	"agents.md",
	"soul.md",
	"memory.md",
	"id_rsa",
	"id_ed25519",
	"credentials",
	"secrets",
	"keychain",
]);

const SENSITIVE_PATH_SEGMENTS = new Set<string>([
	"naia-settings",
	"credentials",
	"secrets",
	"keychain",
	".ssh",
]);

const CANDIDATE_PATH_KEYS = [
	"path",
	"filePath",
	"file_path",
	"outputPath",
	"output_path",
	"targetPath",
	"target_path",
] as const;

/**
 * Splits a tool name across punctuation/whitespace separators AND camelCase boundaries.
 */
export function tokenizeApprovalToolName(toolName: string): string[] {
	if (typeof toolName !== "string" || !toolName.trim()) return [];
	const splitCamel = toolName
		.replace(/([a-z0-9])([A-Z])/g, "$1 $2")
		.replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2");
	return splitCamel
		.split(/[._\-/:\s]+/)
		.map((part) => part.trim().toLowerCase())
		.filter(Boolean);
}

/**
 * Strips any untrusted `APPROVE-...` token from text so tool arguments/targets
 * cannot spoof the genuine one-time approval code.
 */
export function redactApprovalCodeTokens(text: string): string {
	if (typeof text !== "string" || !text) return "";
	if (!APPROVAL_CODE_TOKEN_RE.test(text)) {
		APPROVAL_CODE_TOKEN_RE.lastIndex = 0;
		return text;
	}
	APPROVAL_CODE_TOKEN_RE.lastIndex = 0;
	const cleaned = text
		.replace(APPROVAL_CODE_TOKEN_RE, "")
		.replace(/\(\s*\)/g, "")
		.replace(/\[\s*\]/g, "")
		.replace(/\s+([,.;:!?])/g, "$1")
		.replace(/([([])\s+/g, "$1")
		.replace(/\s+([)\]])/g, "$1")
		.replace(/\s{2,}/g, " ")
		.replace(/^[\s,:;-]+|[\s,:;-]+$/g, "")
		.trim();
	return cleaned || "[REDACTED]";
}

function isSensitiveTargetPath(rawPath: string): boolean {
	if (typeof rawPath !== "string" || !rawPath.trim()) return false;
	const normalized = rawPath
		.trim()
		.replace(/\\/g, "/")
		.replace(/\/+/g, "/")
		.toLowerCase();
	const segments = normalized.split("/").filter(Boolean);
	if (segments.length === 0) return false;
	const basename = segments[segments.length - 1];
	if (
		SENSITIVE_BASENAMES.has(basename) ||
		basename.startsWith(".env.") ||
		basename.startsWith("id_rsa") ||
		basename.startsWith("id_ed25519") ||
		basename.includes("credentials") ||
		basename.includes("secrets") ||
		basename.includes("keychain")
	) {
		return true;
	}
	for (const seg of segments) {
		if (
			SENSITIVE_PATH_SEGMENTS.has(seg) ||
			seg === ".env" ||
			seg.startsWith(".env.")
		) {
			return true;
		}
	}
	return false;
}

function collectCandidateTargets(
	input: ClassifyShellApprovalTierInput,
): string[] {
	const targets: string[] = [];
	if (typeof input.target === "string" && input.target.trim()) {
		targets.push(input.target.trim());
	}
	if (input.args && typeof input.args === "object") {
		for (const key of CANDIDATE_PATH_KEYS) {
			const val = input.args[key];
			if (typeof val === "string" && val.trim()) {
				targets.push(val.trim());
			}
		}
	}
	return targets;
}

function hasExplicitCodeTokens(tokens: string[]): boolean {
	if (tokens.length === 0) return false;
	const tokenSet = new Set(tokens);
	for (const tok of tokens) {
		if (EXPLICIT_CODE_TOKENS.has(tok)) return true;
	}
	for (const [first, second] of EXPLICIT_CODE_COMPOUND_PAIRS) {
		if (tokenSet.has(first) && tokenSet.has(second)) {
			return true;
		}
	}
	return false;
}

/**
 * Highest-risk-first, fail-closed 3-tier approval classifier.
 * 1. `explicit_code`: local-bridge session, sensitive target paths, destructive/send/secret/exec tokens or compound pairs.
 * 2. `auto`: strict allowlist only (safe Web OPFS write OR exact pure read-only tool name).
 * 3. `confirm`: everything else (including unrecognized/ambiguous tools).
 */
export function classifyShellApprovalTier(
	input: ClassifyShellApprovalTierInput,
): ShellApprovalTier {
	// 1. explicit_code FIRST (highest risk / fail-closed)
	if (isSessionAutoApprovalForbidden(input.sessionId ?? "")) {
		return "explicit_code";
	}
	const targets = collectCandidateTargets(input);
	if (targets.some((t) => isSensitiveTargetPath(t))) {
		return "explicit_code";
	}
	const tokens = tokenizeApprovalToolName(input.toolName);
	if (hasExplicitCodeTokens(tokens)) {
		return "explicit_code";
	}
	if (
		input.args?.scope === "app" ||
		input.toolName === "vivari_workspace_write"
	) {
		if (
			targets.some(
				(t) =>
					t.toLowerCase().includes("local-bridge") ||
					hasExplicitCodeTokens(tokenizeApprovalToolName(t)),
			)
		) {
			return "explicit_code";
		}
	}

	// 2. auto SECOND (strict allowlist only)
	if (
		shouldAutoApproveWebOpfsWrite({
			toolName: input.toolName,
			args: input.args,
			description: input.description ?? input.target,
		})
	) {
		return "auto";
	}
	const normalizedName =
		typeof input.toolName === "string"
			? input.toolName.trim().toLowerCase()
			: "";
	if (PURE_READ_ONLY_ALLOWLIST.has(normalizedName)) {
		return "auto";
	}

	// 3. confirm THIRD (mutating non-destructive or unrecognized/ambiguous — fail-closed)
	return "confirm";
}

export function getShellApprovalTierLabel(tier: ShellApprovalTier): {
	badge: string;
} {
	switch (tier) {
		case "explicit_code":
			return { badge: "고위험 · 코드 승인 (Explicit Code)" };
		case "auto":
			return { badge: "자동 허용 (Auto)" };
		case "confirm":
		default:
			return { badge: "확인 필요 (Confirm)" };
	}
}
