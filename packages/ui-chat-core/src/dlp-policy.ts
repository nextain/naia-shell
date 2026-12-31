import type {
	ChatCoreFeatures,
	ChatDlpGuardEvaluation,
	ChatDlpMode,
	ChatDlpPolicy,
} from "./types.js";

/**
 * Pure DLP guard evaluator across `none` / `mode-a` / `mode-b` / `mode-c`
 * aligned to the canonical `naia-team` DLP polarity:
 *
 * Invariants:
 * - `mode-a` (STRICTEST isolation — default for isolated `io.naia.team` tenants):
 *   forces `blockClipboardCopy: true`, `blockExternalLinks: true`,
 *   `markdownLinksEnabled: false`, and `voiceEnabled: false` even if
 *   `features.voiceEnabled === true` or `features.markdownLinksEnabled === true`.
 * - `mode-b` (GUARDED / balanced):
 *   forces `blockClipboardCopy: true`, `blockExternalLinks: true`, and
 *   `markdownLinksEnabled: false`, while `voiceEnabled` follows
 *   `features.voiceEnabled === true`.
 * - `mode-c` (FLEXIBLE) and `none`:
 *   do not force clipboard, external-link, or voice blocks by mode alone;
 *   explicit `dlpPolicy.blockClipboardCopy === true` or
 *   `dlpPolicy.blockExternalLinks === true` can still tighten `mode-c` or `none`
 *   without ever weakening `mode-a` or `mode-b`.
 */
export function evaluateDlpGuards(
	dlpPolicy: ChatDlpPolicy | undefined,
	features: ChatCoreFeatures,
): ChatDlpGuardEvaluation {
	const mode: ChatDlpMode = dlpPolicy?.mode ?? "none";

	const modeForcesNoClipboard = mode === "mode-a" || mode === "mode-b";
	const modeForcesNoExternalLinks = mode === "mode-a" || mode === "mode-b";
	const modeForcesNoVoice = mode === "mode-a";

	const blockClipboardCopy =
		modeForcesNoClipboard || dlpPolicy?.blockClipboardCopy === true;
	const blockExternalLinks =
		modeForcesNoExternalLinks || dlpPolicy?.blockExternalLinks === true;

	const requestedMarkdownLinks = features.markdownLinksEnabled ?? true;
	const markdownLinksEnabled = !blockExternalLinks && requestedMarkdownLinks;

	const voiceEnabled = !modeForcesNoVoice && features.voiceEnabled === true;

	const rawWatermark = dlpPolicy?.watermarkText?.trim();
	const watermarkText =
		rawWatermark && rawWatermark.length > 0 ? rawWatermark : undefined;

	return {
		mode,
		blockClipboardCopy,
		blockExternalLinks,
		markdownLinksEnabled,
		voiceEnabled,
		...(watermarkText !== undefined ? { watermarkText } : {}),
	};
}
