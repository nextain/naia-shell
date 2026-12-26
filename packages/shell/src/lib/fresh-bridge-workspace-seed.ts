import { UI_PERSIST_KEYS } from "./adk-store";
import type { AppConfig } from "./config";
import type { Locale } from "./i18n";

const EXTRA_PRESERVED_UI_KEYS = [
	"backgroundColor",
	"avatarType",
	"vrmModelPath",
	"videoAvatarUrl",
	"videoAvatarId",
	"videoAvatarTitle",
	"videoAvatarMode",
	"selectedAvatarId",
	"avatarId",
	"avatarName",
	"bgmPlaylist",
] as const;

const PRESERVE_UI_KEYS = new Set<string>([
	...UI_PERSIST_KEYS,
	...EXTRA_PRESERVED_UI_KEYS,
]);

const PRESERVE_PROFILE_KEYS = [
	"agentName",
	"userName",
	"persona",
	"honorific",
	"speechStyle",
	"personaDisabled",
	"installedWebApps",
] as const;

export interface FreshBridgeWorkspaceSeed {
	preservedLocale: Locale;
	preservedTtsEnabled: boolean;
	preservedUiSeed: Record<string, unknown>;
	hasPreservedUiSeed: boolean;
	mergedConfigSeed: AppConfig;
	initialAgentConfig: Partial<AppConfig>;
}

/**
 * Snapshot browser locale, TTS toggle, and UI/avatar/profile identity keys
 * before switching to a newly connected empty PC workspace via naia-bridge.
 */
export function buildFreshBridgeWorkspaceSeed(
	cachedBeforeSwitch: Record<string, unknown> | null,
	fallbackLocale: Locale,
	adkPath: string,
): FreshBridgeWorkspaceSeed {
	const preservedLocale: Locale =
		typeof cachedBeforeSwitch?.locale === "string" &&
		cachedBeforeSwitch.locale
			? (cachedBeforeSwitch.locale as Locale)
			: fallbackLocale;
	const preservedTtsEnabled =
		typeof cachedBeforeSwitch?.ttsEnabled === "boolean"
			? cachedBeforeSwitch.ttsEnabled
			: true;
	const preservedUiSeed: Record<string, unknown> = {};
	const preservedProfileSeed: Record<string, unknown> = {};
	if (cachedBeforeSwitch) {
		for (const key of PRESERVE_UI_KEYS) {
			if (cachedBeforeSwitch[key] !== undefined) {
				preservedUiSeed[key] = cachedBeforeSwitch[key];
			}
		}
		for (const key of PRESERVE_PROFILE_KEYS) {
			const value = cachedBeforeSwitch[key];
			if (value !== undefined) {
				preservedProfileSeed[key] = Array.isArray(value) ? [...value] : value;
			}
		}
	}
	const hasPreservedUiSeed = Object.keys(preservedUiSeed).length > 0;
	return {
		preservedLocale,
		preservedTtsEnabled,
		preservedUiSeed,
		hasPreservedUiSeed,
		mergedConfigSeed: {
			...preservedUiSeed,
			...preservedProfileSeed,
			locale: preservedLocale,
			ttsEnabled: preservedTtsEnabled,
			onboardingComplete: true,
			workspaceRoot: adkPath,
		} as AppConfig,
		initialAgentConfig: {
			...preservedProfileSeed,
			locale: preservedLocale,
			onboardingComplete: true,
		},
	};
}

export function isFreshBridgeWorkspaceSwitchBoot(params: {
	webMode: boolean;
	fsGeneration: number;
	bridgeFsActive: boolean;
}): boolean {
	return params.webMode && params.fsGeneration > 0 && params.bridgeFsActive;
}
