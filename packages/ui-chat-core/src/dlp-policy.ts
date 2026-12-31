import type {
	ChatCoreFeatures,
	ChatDlpGuardEvaluation,
	ChatDlpMode,
	ChatDlpPolicy,
} from "./types.js";

/**
 * Pure DLP guard evaluator across `none` / `mode-a` / `mode-b` / `mode-c`.
 *
 * Invariants:
 * - `voiceEnabled` is fail-closed: requires `features.voiceEnabled === true` AND
 *   is forced `false` in strict `mode-c`.
 * - `mode-b` and `mode-c` force `blockClipboardCopy: true`, `blockExternalLinks: true`,
 *   and `markdownLinksEnabled: false` regardless of looser feature flags.
 * - Explicit `dlpPolicy.blockClipboardCopy` or `dlpPolicy.blockExternalLinks` can
 *   tighten `none` or `mode-a` without ever weakening stricter mode floors.
 */
export function evaluateDlpGuards(
	dlpPolicy: ChatDlpPolicy | undefined,
	features: ChatCoreFeatures,
): ChatDlpGuardEvaluation {
	const mode: ChatDlpMode = dlpPolicy?.mode ?? "none";

	const modeForcesNoClipboard = mode === "mode-b" || mode === "mode-c";
	const modeForcesNoExternalLinks = mode === "mode-b" || mode === "mode-c";
	const modeForcesNoVoice = mode === "mode-c";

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
