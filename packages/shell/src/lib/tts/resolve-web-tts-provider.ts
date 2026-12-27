import type { AppConfig, TtsProviderId } from "../config";
import { getLocale } from "../i18n";
import { isKioskDemo } from "../kiosk-demo/flag";
import { readCachedLabCredits } from "../lab-balance";
import {
	getLocalBridgeToken,
	loadLocalBridgeConfig,
} from "../web-runtime/local-bridge-client";
import { usesWebAgentCore } from "../web-runtime/mas-web-core";
import { isValidWebAuthKey } from "../web-runtime/web-auth";
import { getDefaultDragonVoiceForLocale } from "./dragon-voice-defaults";

const MALE_VOICE_HINTS = new Set([
	"puck",
	"charon",
	"fenrir",
	"orus",
	"minho",
	"minho-anime",
	"hood_boy",
]);

function inferDragonGenderHint(
	config?: Pick<AppConfig, "voice" | "vrmModel" | "nvaModel"> | null,
): "female" | "male" {
	const candidates = [config?.voice, config?.nvaModel, config?.vrmModel]
		.filter((v): v is string => typeof v === "string" && v.trim().length > 0)
		.map((v) => v.trim().toLowerCase());
	for (const item of candidates) {
		if (
			MALE_VOICE_HINTS.has(item) ||
			item.includes("minho") ||
			item.includes("hood_boy")
		) {
			return "male";
		}
	}
	return "female";
}

/**
 * Canonical Dragon default voice ID for Official Web SaaS (`nextain` cloud TTS).
 * Unifies Dragon voice selection across all 14 supported UI languages.
 */
export function resolveDefaultWebDragonVoiceId(
	config?: Pick<AppConfig, "locale" | "voice" | "vrmModel" | "nvaModel"> | null,
): string {
	const locale = config?.locale || getLocale() || "ko";
	return getDefaultDragonVoiceForLocale(
		locale,
		inferDragonGenderHint(config),
	);
}

export interface ResolveEffectiveTtsProviderOptions {
	/**
	 * Explicit credit balance override (in normalized credits).
	 * When omitted, consults `readCachedLabCredits(Infinity)`: if known `<= 0`,
	 * falls back to `"pulip"` so zero-credit web sessions still speak without HTTP 402 errors.
	 */
	knownCredits?: number | null;
	/**
	 * When true, excludes `"naia-local-bridge"` so failure fallbacks never loop back to the bridge.
	 */
	ignoreBridge?: boolean;
}

/**
 * Resolve the effective pipeline TTS provider across Desktop, Kiosk Demo, and Official Web SaaS modes.
 *
 * - Kiosk Demo (`isKioskDemo()`): honors `config.ttsProvider` or defaults to `"nextain"`.
 * - Official Web SaaS (`usesWebAgentCore() && !isKioskDemo()`):
 *   - Honors explicit `"pulip"` (PulipTTS free browser ONNX) or `"browser"` (OS SpeechSynthesis) selection.
 *   - Defaults to `"pulip"` when `config.ttsProvider` is unset or a desktop-only provider
 *     (`"edge"`, `"naia-local-voice"`, `"vllm"`).
 *   - Uses gateway cloud TTS (`"nextain"`, `/v1/audio/speech` + NVA mouth sync) only when
 *     explicitly selected (`config.ttsProvider === "nextain"`), a valid authenticated `naiaKey`
 *     is present, and cached credits are not known to be exhausted (`<= 0`); otherwise falls
 *     back to `"pulip"`.
 * - Desktop (`!usesWebAgentCore()`): honors `config.ttsProvider` or defaults to `"edge"`.
 */
export function resolveEffectiveTtsProvider(
	config: Pick<AppConfig, "ttsProvider">,
	resolvedNaiaKey: string | undefined,
	opts?: ResolveEffectiveTtsProviderOptions,
): TtsProviderId {
	if (isKioskDemo()) {
		return config.ttsProvider || "nextain";
	}

	// Explicit `"pulip"` or `"browser"` selection (including custom OPFS/Bridge ONNX voices)
	// must NEVER be silently overridden back to `"naia-local-bridge"` or `"nextain"`, so users
	// can pair a Master Bridge LLM (e.g. Alpha FT Glimmer) with CPU WASM browser TTS.
	if (config.ttsProvider === "pulip" || config.ttsProvider === "browser") {
		return config.ttsProvider;
	}

	if (!opts?.ignoreBridge) {
		const bridgeCfg = loadLocalBridgeConfig();
		const hasBridgeToken = Boolean(getLocalBridgeToken());
		if (
			hasBridgeToken &&
			(bridgeCfg.useLocalBridgeVoice ||
				config.ttsProvider === "naia-local-bridge")
		) {
			return "naia-local-bridge";
		}
	}

	if (usesWebAgentCore()) {
		if (config.ttsProvider === "nextain") {
			const trimmedKey = resolvedNaiaKey?.trim() ?? "";
			if (!isValidWebAuthKey(trimmedKey)) {
				return "pulip";
			}
			const credits =
				opts?.knownCredits !== undefined
					? opts.knownCredits
					: (readCachedLabCredits(Number.POSITIVE_INFINITY)?.value ?? null);
			if (credits !== null && credits <= 0) {
				return "pulip";
			}
			return "nextain";
		}
		return "pulip";
	}

	if (config.ttsProvider === "naia-local-bridge") {
		return "edge";
	}

	return config.ttsProvider || "edge";
}
