import type { TranslationKey } from "../locales/keys";

export type BridgeTranslateFn = (
	key: TranslationKey,
	params?: Readonly<Record<string, string | number>>,
) => string;

/**
 * Maps raw technical/HTTP/bridge error codes or messages to localized user-friendly copy.
 * Never returns raw stack traces, filesystem paths, or English developer error codes.
 */
export function localizeBridgeError(
	rawError: string | null | undefined,
	t: BridgeTranslateFn,
	fallbackKey: TranslationKey = "localBridge.managedErrorGeneric",
): string {
	const text = (rawError ?? "").trim();
	if (!text) {
		return t(fallbackKey);
	}

	// Preserve already-localized Chrome 142+ Local Network Access guidance
	if (/chrome 142|local network access|로컬 네트워크 액세스/i.test(text)) {
		return text;
	}

	if (
		/remote wss:\/\/ relay url and bridge id are required|mobile_loopback_blocked/i.test(
			text,
		)
	) {
		return t("localBridge.mobileRemoteWssRequired");
	}
	if (/relay url and bridge id are required/i.test(text)) {
		return t("localBridge.relayConfigRequired");
	}

	if (
		/failed to load|out of memory|vram|insufficient|cuda|\boom\b|vram_oom/i.test(
			text,
		)
	) {
		return t("localBridge.managedErrorOom");
	}
	if (/no_active_code|invalid_code|invalid pairing/i.test(text)) {
		return t("localBridge.bridgeErrorPairInvalid");
	}
	if (/expired/i.test(text)) {
		return t("localBridge.bridgeErrorPairExpired");
	}
	if (
		/\b(401|403)\b|unauthorized|forbidden|invalid_token|missing_token/i.test(
			text,
		)
	) {
		return t("localBridge.bridgeErrorAuth");
	}
	if (/unknown_model|model_not_found/i.test(text)) {
		return t("localBridge.bridgeErrorUnknownModel");
	}
	if (/model_in_use/i.test(text)) {
		return t("localBridge.bridgeErrorModelInUse");
	}
	if (/download_failed|checksum|sha256/i.test(text)) {
		return t("localBridge.bridgeErrorDownloadFailed");
	}
	if (/cancelled|canceled/i.test(text)) {
		return t("localBridge.bridgeErrorCancelled");
	}
	if (/timeout|timed out|etimedout|aborterror|\baborted\b/i.test(text)) {
		return t("localBridge.bridgeErrorTimeout");
	}
	if (/\b503\b|service_unavailable|\bbusy\b/i.test(text)) {
		return t("localBridge.bridgeErrorServiceUnavailable");
	}
	if (
		/econnrefused|econnreset|err_connection_refused|failed to fetch|network|local_bridge_unpaired|external_loopback_required/i.test(
			text,
		)
	) {
		return t("localBridge.bridgeErrorConnection");
	}

	return t(fallbackKey);
}

/**
 * Strips filesystem paths and JS/Node stack trace frames before rendering
 * diagnostic details inside a collapsed <details> disclosure.
 */
export function sanitizeBridgeErrorDetails(rawError: string): string {
	return rawError
		.split(/\r?\n/)
		.filter((line) => !/^\s+at\s+/.test(line))
		.join("\n")
		.replace(/\/home\/[^\s/:]+/g, "~")
		.replace(/\/Users\/[^\s/:]+/g, "~")
		.replace(/[A-Za-z]:\\Users\\[^\s\\:]+/g, "~")
		.trim();
}
