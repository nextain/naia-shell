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

const AUTO_READ_ONLY_RE =
	/(?:^|[._:-])(read|list|search|inspect|get|status|stat|glob|grep|view|fetch_local|outline|preview)(?:$|[._:-])/i;

const EXPLICIT_CODE_HIGH_RISK_RE =
	/(?:^|[._:-])(delete|remove|rm|purge|drop|wipe|destroy|truncate|send_email|email_send|external_send|publish|webhook|export_external|upload_external|secret|credential|token_export|keychain|sudo|chmod_recursive|format_disk)(?:$|[._:-])/i;

/**
 * Classifies a tool invocation into the 3-tier confirmation UX model:
 * - `"auto"`: read-only / low-risk inspection tools
 * - `"confirm"`: standard local file write / tool execution (1-click Allow Once / Allow Session / Deny;
 *   never exposes raw `APPROVE-...` codes in normal display)
 * - `"explicit_code"`: high-risk irreversible delete / external send / secret-adjacent actions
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
	const normalized = typeof toolName === "string" ? toolName.trim() : "";
	if (normalized.length > 0 && EXPLICIT_CODE_HIGH_RISK_RE.test(normalized)) {
		return "explicit_code";
	}
	if (opts.readOnly === true) {
		return "auto";
	}
	if (normalized.length > 0 && AUTO_READ_ONLY_RE.test(normalized)) {
		return "auto";
	}
	return "confirm";
}

/**
 * Builds a host-agnostic approval card view model enforcing the 3-tier UX rules:
 * - `showRawCode` is `true` ONLY when `approval.tier === "explicit_code"` and a non-empty `code` is present.
 * - `displayCode` is strictly `undefined` on `"confirm"` and `"auto"` tiers even if `approval.code` was set.
 * - `allowOneClickConfirm` is `true` for `tier === "confirm"`.
 * - `copyCodeAllowed` respects `dlpPolicy?.blockClipboardCopy !== true`.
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
		dlpPolicy?.mode === "mode-b" ||
		dlpPolicy?.mode === "mode-c";

	return {
		requestId: approval.requestId,
		toolName: approval.toolName,
		tier: approval.tier,
		target: approval.target,
		summary: approval.summary,
		...(approval.byteLength !== undefined
			? { byteLength: approval.byteLength }
			: {}),
		expiresAt: approval.expiresAt,
		showRawCode,
		...(showRawCode ? { displayCode: approval.code!.trim() } : {}),
		allowOneClickConfirm: approval.tier === "confirm",
		requiresExplicitCode: approval.tier === "explicit_code",
		autoApproved: approval.tier === "auto",
		copyCodeAllowed: showRawCode && !clipboardBlocked,
		isExpired: (nowMs = Date.now()) => nowMs >= approval.expiresAt,
	};
}
