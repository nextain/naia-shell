import type { Locale } from "../i18n";

/**
 * Canonical Dragon voice mapping for all 14 supported UI locales (`Locale`).
 * Locales without a primary eastus2 Dragon voice (`ru`, `hi`, `bn`, and male
 * counterparts for `zh` / `vi`) map to the verified Azure `eastus2` DragonHD
 * 92-locale multilingual voices (`Ava` / `Andrew`).
 */
export const DRAGON_LOCALE_DEFAULT_VOICES: Readonly<
	Record<Locale, { readonly female: string; readonly male: string }>
> = {
	ko: {
		female: "ko-KR-SunHi:DragonHDLatestNeural",
		male: "ko-KR-Hyunsu:DragonHDLatestNeural",
	},
	en: {
		female: "en-US-Ava:DragonHDLatestNeural",
		male: "en-US-Andrew:DragonHDLatestNeural",
	},
	ja: {
		female: "ja-JP-Nanami:DragonHDLatestNeural",
		male: "ja-JP-Masaru:DragonHDLatestNeural",
	},
	zh: {
		female: "zh-CN-Xiaochen:DragonHDLatestNeural",
		male: "en-US-Andrew:DragonHDLatestNeural",
	},
	fr: {
		female: "fr-FR-Vivienne:DragonHDLatestNeural",
		male: "fr-FR-Remy:DragonHDLatestNeural",
	},
	de: {
		female: "de-DE-Seraphina:DragonHDLatestNeural",
		male: "de-DE-Florian:DragonHDLatestNeural",
	},
	ru: {
		female: "en-US-Ava:DragonHDLatestNeural",
		male: "en-US-Andrew:DragonHDLatestNeural",
	},
	es: {
		female: "es-ES-Ximena:DragonHDLatestNeural",
		male: "es-ES-Tristan:DragonHDLatestNeural",
	},
	ar: {
		female: "ar-EG-Hoda:DragonLatestNeural",
		male: "ar-SA-Hamed:DragonLatestNeural",
	},
	hi: {
		female: "en-US-Ava:DragonHDLatestNeural",
		male: "en-US-Andrew:DragonHDLatestNeural",
	},
	bn: {
		female: "en-US-Ava:DragonHDLatestNeural",
		male: "en-US-Andrew:DragonHDLatestNeural",
	},
	pt: {
		female: "pt-BR-Thalita:DragonHDLatestNeural",
		male: "pt-BR-Macerio:DragonHDLatestNeural",
	},
	id: {
		female: "id-ID-Gadis:DragonHDLatestNeural",
		male: "id-ID-Ardi:DragonHDLatestNeural",
	},
	vi: {
		female: "vi-VN-HoaiMy:DragonLatestNeural",
		male: "en-US-Andrew:DragonHDLatestNeural",
	},
};

export function normalizeDragonLocale(rawLocale?: string): Locale {
	const code = (rawLocale || "ko").trim().toLowerCase().split(/[-_]/)[0];
	return Object.prototype.hasOwnProperty.call(
		DRAGON_LOCALE_DEFAULT_VOICES,
		code,
	)
		? (code as Locale)
		: "ko";
}

export function getDefaultDragonVoiceForLocale(
	rawLocale?: string,
	gender: "female" | "male" = "female",
): string {
	const locale = normalizeDragonLocale(rawLocale);
	return DRAGON_LOCALE_DEFAULT_VOICES[locale][gender];
}
