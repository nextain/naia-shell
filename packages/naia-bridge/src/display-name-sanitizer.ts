export const MAX_DISPLAY_NAME_LEN = 128;

const PRIVATE_KEY_MARKER_RE = /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/i;
const BEARER_TOKEN_RE = /\bBearer\s+\S+/i;
const API_KEY_TOKEN_RE = /\bsk-[A-Za-z0-9_-]{8,}/;
const JWT_TOKEN_RE = /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/;
const WINDOWS_ABS_PATH_RE = /^[a-zA-Z]:[\\/]/;
const UNIX_SENSITIVE_PATH_RE =
	/^\/(?:home|Users|root|etc|var|tmp|private|opt|srv|mnt)\//i;

const SCHEME_URL_RE =
	/\b[a-z][a-z0-9+.-]{1,15}:\/\/(?:\[[^\s\]"'{}<>,]+\]|[^\s)\]"'{}<>,])+/gi;
const BRACKETED_IPV6_RE = /\[[0-9a-fA-F]*:[0-9a-fA-F:]+\](?::\d{1,5})?/g;
const IPV4_RE = /\b(?:\d{1,3}\.){3}\d{1,3}(?::\d{1,5})?\b/g;
const LOCALHOST_RE = /\blocalhost(?::\d{1,5})?\b/gi;
const MULTI_LABEL_HOST_PORT_RE =
	/\b[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+:\d{1,5}\b/gi;
const ATTACHED_OR_STANDALONE_PORT_RE = /(?<!:):\d{1,5}\b/g;
const DISPLAY_SECRET_COMPOUND_KEY =
	"[A-Za-z0-9_-]*(?:api[_-]?key|secret|token|password|passwd|private[_-]?key|access[_-]?key|auth[_-]?(?:key|header)|authorization|set-cookie|cookie|credential|pairing[_-]?code|approval[_-]?code|bootstrap[_-]?code|session[_-]?id|jwt|naia_ctrl|x-naia-[\\w-]+)[A-Za-z0-9_-]*";

const QUOTED_SENSITIVE_OS_PATH_RE =
	/"(?:[a-zA-Z]:[\\/]|\/(?:home|Users|root|etc|var|tmp|private|opt|srv|mnt)\/)(?:\\.|[^"\\\r\n])*(?:"|$)|'(?:[a-zA-Z]:[\\/]|\/(?:home|Users|root|etc|var|tmp|private|opt|srv|mnt)\/)(?:\\.|[^'\\\r\n])*(?:'|$)/gi;
const WRAPPED_SENSITIVE_OS_PATH_RE =
	/\(\s*(?:[a-zA-Z]:[\\/]|\/(?:home|Users|root|etc|var|tmp|private|opt|srv|mnt)\/)(?:[^()\r\n]|\([^()\r\n]*\))*\s*\)|\[\s*(?:[a-zA-Z]:[\\/]|\/(?:home|Users|root|etc|var|tmp|private|opt|srv|mnt)\/)(?:[^[\]\r\n]|\[[^[\]\r\n]*\])*\s*\]/gi;
const UNQUOTED_SENSITIVE_OS_PATH_RE = new RegExp(
	`(?:^|(?<=[\\s([{"'=,:]))(?:[a-zA-Z]:[\\\\/]|\\/(?:home|Users|root|etc|var|tmp|private|opt|srv|mnt)\\/)(?:\\{[^}\\r\\n]*\\}|"[^"\\r\\n]*"|'(?:[^'\\r\\n]*)'|(?!["}\\r\\n]|[,;]\\s*["']?${DISPLAY_SECRET_COMPOUND_KEY}["']?\\s*[=:])[^\\r\\n]|\\}(?=[\\\\/]))*`,
	"gi",
);

const DISPLAY_SECRET_STRING_PATTERNS: ReadonlyArray<readonly [RegExp, string]> = [
	[
		new RegExp(
			`(["']?)\\b(${DISPLAY_SECRET_COMPOUND_KEY})\\1(\\s*[=:]\\s*)(?:"(?:\\\\.|[^"\\\\])*"|'(?:\\\\.|[^'\\\\])*'|"(?:\\\\.|[^"\\\\])*$|'(?:\\\\.|[^'\\\\])*$)`,
			"gi",
		),
		"$1$2$1$3[REDACTED]",
	],
	[
		/(["']?)\b([A-Za-z0-9_-]*(?:set-cookie|cookie)[A-Za-z0-9_-]*)\1(\s*[=:]\s*)(?!\s*\[REDACTED\])(?:"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|"(?:\\.|[^"\\])*$|'(?:\\.|[^'\\])*$|[^\r\n,}])+/gi,
		"$1$2$1$3[REDACTED]",
	],
	[
		new RegExp(
			`(["']?)\\b([A-Za-z0-9_-]*(?:authorization|auth[_-]?header)[A-Za-z0-9_-]*)\\1(\\s*[=:]\\s*)(?!\\s*["']?Bearer\\s)(?!\\s*\\[REDACTED\\])(?:"(?:\\\\.|[^"\\\\])*"|'(?:\\\\.|[^'\\\\])*'|"(?:\\\\.|[^"\\\\])*$|'(?:\\\\.|[^'\\\\])*$|(?!,\\s*["']?${DISPLAY_SECRET_COMPOUND_KEY}["']?\\s*[=:])[^\\r\\n;}\\])])+`,
			"gi",
		),
		"$1$2$1$3[REDACTED]",
	],
	[
		new RegExp(
			`(["']?)\\b(${DISPLAY_SECRET_COMPOUND_KEY})\\1(\\s*[=:]\\s*)(?!\\s*\\[REDACTED\\])(?:\\[REDACTED\\]|[^\\s&,;)\\]}"'])+`,
			"gi",
		),
		"$1$2$1$3[REDACTED]",
	],
	[/\bBearer\s+[A-Za-z0-9._~+/=-]+/gi, "Bearer [REDACTED]"],
	[/\b(?:sk|pk|rk)-(?:live|test|ant|proj)?[-_A-Za-z0-9]{10,}/g, "[REDACTED_KEY]"],
	[
		/\b(?:AIza[0-9A-Za-z_-]{20,}|gh[pousr]_[A-Za-z0-9]{20,}|AKIA[0-9A-Z]{16}|xox[baprs]-[A-Za-z0-9-]{10,}|naia_[A-Za-z0-9_-]{12,}|nat_[A-Za-z0-9_-]{12,})\b/g,
		"[REDACTED_KEY]",
	],
];

function escapeRegExp(value: string): string {
	return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export function redactDisplaySecretString(input: string): string {
	let result = input;
	for (const [pattern, replacement] of DISPLAY_SECRET_STRING_PATTERNS) {
		result = result.replace(pattern, replacement);
	}
	return result;
}

/**
 * Pure, browser-safe display-name sanitizer shared across bridge registry,
 * pairing store, and shell UI lists.
 */
export function sanitizeDisplayName(
	raw: string | null | undefined,
	fallback: string,
	identifier?: string | null,
): string {
	if (typeof raw !== "string") return fallback;
	const normalizedWhitespace = raw.replace(/[\t\r\n]+/g, " ");
	// biome-ignore lint/suspicious/noControlCharactersInRegex: strip remaining non-printable ASCII control characters
	const stripped = normalizedWhitespace
		.replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, "")
		.trim();
	if (!stripped) return fallback;
	if (
		PRIVATE_KEY_MARKER_RE.test(raw) ||
		PRIVATE_KEY_MARKER_RE.test(stripped) ||
		BEARER_TOKEN_RE.test(raw) ||
		BEARER_TOKEN_RE.test(stripped) ||
		API_KEY_TOKEN_RE.test(raw) ||
		API_KEY_TOKEN_RE.test(stripped) ||
		JWT_TOKEN_RE.test(raw) ||
		JWT_TOKEN_RE.test(stripped) ||
		WINDOWS_ABS_PATH_RE.test(stripped) ||
		UNIX_SENSITIVE_PATH_RE.test(stripped)
	) {
		return fallback;
	}
	const trimmedId = (identifier ?? "").trim();
	if (trimmedId && stripped.toLowerCase() === trimmedId.toLowerCase()) {
		return fallback;
	}
	const escapedId = trimmedId ? escapeRegExp(trimmedId) : "";

	// Strip endpoints, URLs (including bracketed IPv6 & ssh://), ports, and
	// mid-string OS paths BEFORE secret redaction so query strings inside
	// stripped URLs never leave [REDACTED] fragments behind.
	let cleaned = stripped
		.replace(SCHEME_URL_RE, " ")
		.replace(BRACKETED_IPV6_RE, " ")
		.replace(IPV4_RE, " ")
		.replace(LOCALHOST_RE, " ")
		.replace(MULTI_LABEL_HOST_PORT_RE, " ")
		.replace(ATTACHED_OR_STANDALONE_PORT_RE, "")
		.replace(QUOTED_SENSITIVE_OS_PATH_RE, " ")
		.replace(WRAPPED_SENSITIVE_OS_PATH_RE, " ")
		.replace(UNQUOTED_SENSITIVE_OS_PATH_RE, " ");

	// Apply browser-safe secret-assignment & token-prefix redaction.
	cleaned = redactDisplaySecretString(cleaned);

	// Remove wrapped/attached bridge IDs and exact identifiers.
	cleaned = cleaned
		.replace(/\(\s*br_[A-Za-z0-9_-]+\s*\)/gi, " ")
		.replace(/\[\s*br_[A-Za-z0-9_-]+\s*\]/gi, " ");
	if (escapedId) {
		cleaned = cleaned
			.replace(new RegExp(`\\(\\s*${escapedId}\\s*\\)`, "gi"), " ")
			.replace(new RegExp(`\\[\\s*${escapedId}\\s*\\]`, "gi"), " ");
		cleaned =
			trimmedId.length >= 4
				? cleaned.replace(new RegExp(escapedId, "gi"), " ")
				: cleaned.replace(
						new RegExp(`(?<![A-Za-z0-9])${escapedId}(?![A-Za-z0-9])`, "gi"),
						" ",
					);
	}
	cleaned = cleaned
		.replace(/br_[A-Za-z0-9_-]{6,}/gi, " ")
		.replace(/(?<![A-Za-z0-9])br_[A-Za-z0-9_-]+(?![A-Za-z0-9_-])/gi, " ");

	cleaned = cleaned
		.replace(/\(\s*[\s\-–—:|/·,_.;!?]*\)/g, " ")
		.replace(/\[\s*[\s\-–—:|/·,_.;!?]*\]/g, " ")
		.replace(/\s{2,}/g, " ")
		.replace(/^[\s\-–—:|/·,_.;!?]+|[\s\-–—:|/·,_.;!?[(]+$/g, "")
		.trim();
	if (
		!cleaned ||
		(trimmedId && cleaned.toLowerCase() === trimmedId.toLowerCase())
	) {
		return fallback;
	}
	return cleaned.slice(0, MAX_DISPLAY_NAME_LEN);
}

export function sanitizeOptionalDisplayName(
	raw: unknown,
	identifier?: string | null,
): string | undefined {
	if (typeof raw !== "string") return undefined;
	const cleaned = sanitizeDisplayName(raw, "", identifier);
	return cleaned.length > 0 ? cleaned : undefined;
}
