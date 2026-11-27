import { type Locale, t } from "../i18n";
import type { TtsProviderMeta, TtsVoiceMeta } from "./types";

const providers = new Map<string, TtsProviderMeta>();

export function registerTtsProviderMeta(meta: TtsProviderMeta): void {
	providers.set(meta.id, meta);
}

export function getTtsProviderMeta(id: string): TtsProviderMeta | undefined {
	return providers.get(id);
}

export function listTtsProviderMetas(): TtsProviderMeta[] {
	const providerOrder = ["edge", "naia-local-voice", "nextain"];
	return Array.from(providers.values()).sort((left, right) => {
		const leftPriority = providerOrder.indexOf(left.id);
		const rightPriority = providerOrder.indexOf(right.id);
		if (leftPriority >= 0 || rightPriority >= 0) {
			if (leftPriority < 0) return 1;
			if (rightPriority < 0) return -1;
			return leftPriority - rightPriority;
		}
		return 0;
	});
}

// ── Providers (order: free → local → Naia managed) ──

registerTtsProviderMeta({
	id: "browser",
	name: "Browser TTS",
	description:
		"Browser built-in speech synthesis. No API key, no cost. Voice quality varies by OS.",
	requiresApiKey: false,
	isFree: true,
	isClientSide: true,
	pricing: "Free",
});

registerTtsProviderMeta({
	id: "edge",
	name: "Microsoft Edge TTS",
	// Real MS neural voices, keyless — synthesized in the bgm/media sidecar
	// (node msedge-tts), since the in-app webview can't do the MS WS handshake
	// (can't set the required headers/Origin). Shell → sidecar /edge-tts (#363).
	description:
		"Free, no API key. Neural voices for 14+ languages (via local sidecar).",
	requiresApiKey: false,
	isFree: true,
	pricing: "Free",
	voices: [
		{ id: "ko-KR-SunHiNeural", get label() { return `SunHi (${t("g1d.female")})`; }, gender: "female" },
		{ id: "ko-KR-InJoonNeural", get label() { return `InJoon (${t("g1d.male")})`; }, gender: "male" },
		{
			id: "ko-KR-HyunsuMultilingualNeural",
			get label() { return `Hyunsu (${t("g1d.male")}, ${t("g1d.multilingual")})`; },
			gender: "male",
		},
		{ id: "en-US-AriaNeural", get label() { return `Aria (${t("g1d.english")}, ${t("g1d.female")})`; }, gender: "female" },
		{ id: "en-US-GuyNeural", get label() { return `Guy (${t("g1d.english")}, ${t("g1d.male")})`; }, gender: "male" },
		{
			id: "ja-JP-NanamiNeural",
			get label() { return `Nanami (${t("g1d.japanese")}, ${t("g1d.female")})`; },
			gender: "female",
		},
		{
			id: "zh-CN-XiaoxiaoNeural",
			get label() { return `Xiaoxiao (${t("g1d.chinese")}, ${t("g1d.female")})`; },
			gender: "female",
		},
	],
});

const MULTILINGUAL_SECONDARY_LOCALES: readonly Locale[] = [
	"ru",
	"hi",
	"bn",
	"ko",
	"ja",
	"zh",
	"fr",
	"de",
	"es",
	"ar",
	"pt",
	"id",
	"vi",
];

export const DRAGON_CLOUD_VOICES: readonly TtsVoiceMeta[] = [
	{
		id: "ko-KR-SunHi:DragonHDLatestNeural",
		get label() { return `SunHi HD (${t("g1d.langNameKo")} · ${t("g1d.female")})`; },
		language: "ko",
		gender: "female",
	},
	{
		id: "ko-KR-Hyunsu:DragonHDLatestNeural",
		get label() { return `Hyunsu HD (${t("g1d.langNameKo")} · ${t("g1d.male")})`; },
		language: "ko",
		gender: "male",
	},
	{
		id: "en-US-Ava:DragonHDLatestNeural",
		get label() { return `Ava HD (English / ${t("g1d.multilingual")} · ${t("g1d.female")})`; },
		language: "en",
		gender: "female",
		secondaryLocales: MULTILINGUAL_SECONDARY_LOCALES,
	},
	{
		id: "en-US-Andrew:DragonHDLatestNeural",
		get label() { return `Andrew HD (English / ${t("g1d.multilingual")} · ${t("g1d.male")})`; },
		language: "en",
		gender: "male",
		secondaryLocales: MULTILINGUAL_SECONDARY_LOCALES,
	},
	{
		id: "ja-JP-Nanami:DragonHDLatestNeural",
		get label() { return `Nanami HD (日本語 · ${t("g1d.female")})`; },
		language: "ja",
		gender: "female",
	},
	{
		id: "ja-JP-Masaru:DragonHDLatestNeural",
		get label() { return `Masaru HD (日本語 · ${t("g1d.male")})`; },
		language: "ja",
		gender: "male",
	},
	{
		id: "zh-CN-Xiaochen:DragonHDLatestNeural",
		get label() { return `Xiaochen HD (中文 · ${t("g1d.female")})`; },
		language: "zh",
		gender: "female",
	},
	{
		id: "zh-CN-Xiaoxiao:DragonHDFlashLatestNeural",
		get label() { return `Xiaoxiao HD Flash (中文 · ${t("g1d.female")})`; },
		language: "zh",
		gender: "female",
	},
	{
		id: "zh-TW-HsiaoChen:DragonLatestNeural",
		get label() { return `HsiaoChen Dragon (繁體中文 · ${t("g1d.female")})`; },
		language: "zh",
		gender: "female",
	},
	{
		id: "es-ES-Ximena:DragonHDLatestNeural",
		get label() { return `Ximena HD (Español · ${t("g1d.female")})`; },
		language: "es",
		gender: "female",
	},
	{
		id: "es-ES-Tristan:DragonHDLatestNeural",
		get label() { return `Tristan HD (Español · ${t("g1d.male")})`; },
		language: "es",
		gender: "male",
	},
	{
		id: "fr-FR-Vivienne:DragonHDLatestNeural",
		get label() { return `Vivienne HD (Français · ${t("g1d.female")})`; },
		language: "fr",
		gender: "female",
	},
	{
		id: "fr-FR-Remy:DragonHDLatestNeural",
		get label() { return `Remy HD (Français · ${t("g1d.male")})`; },
		language: "fr",
		gender: "male",
	},
	{
		id: "de-DE-Seraphina:DragonHDLatestNeural",
		get label() { return `Seraphina HD (Deutsch · ${t("g1d.female")})`; },
		language: "de",
		gender: "female",
	},
	{
		id: "de-DE-Florian:DragonHDLatestNeural",
		get label() { return `Florian HD (Deutsch · ${t("g1d.male")})`; },
		language: "de",
		gender: "male",
	},
	{
		id: "pt-BR-Thalita:DragonHDLatestNeural",
		get label() { return `Thalita HD (Português · ${t("g1d.female")})`; },
		language: "pt",
		gender: "female",
	},
	{
		id: "pt-BR-Macerio:DragonHDLatestNeural",
		get label() { return `Macerio HD (Português · ${t("g1d.male")})`; },
		language: "pt",
		gender: "male",
	},
	{
		id: "id-ID-Gadis:DragonHDLatestNeural",
		get label() { return `Gadis HD (Bahasa Indonesia · ${t("g1d.female")})`; },
		language: "id",
		gender: "female",
	},
	{
		id: "id-ID-Ardi:DragonHDLatestNeural",
		get label() { return `Ardi HD (Bahasa Indonesia · ${t("g1d.male")})`; },
		language: "id",
		gender: "male",
	},
	{
		id: "vi-VN-HoaiMy:DragonLatestNeural",
		get label() { return `HoaiMy Dragon (Tiếng Việt · ${t("g1d.female")})`; },
		language: "vi",
		gender: "female",
	},
	{
		id: "ar-EG-Hoda:DragonLatestNeural",
		get label() { return `Hoda Dragon (العربية · ${t("g1d.female")})`; },
		language: "ar",
		gender: "female",
	},
	{
		id: "ar-SA-Hamed:DragonLatestNeural",
		get label() { return `Hamed Dragon (العربية · ${t("g1d.male")})`; },
		language: "ar",
		gender: "male",
	},
	{
		id: "it-IT-Isabella:DragonHDLatestNeural",
		get label() { return `Isabella HD (Italiano · ${t("g1d.female")})`; },
		language: "it",
		gender: "female",
	},
	{
		id: "it-IT-Alessio:DragonHDLatestNeural",
		get label() { return `Alessio HD (Italiano · ${t("g1d.male")})`; },
		language: "it",
		gender: "male",
	},
	{
		id: "th-TH-Premwadee:DragonLatestNeural",
		get label() { return `Premwadee Dragon (ไทย · ${t("g1d.female")})`; },
		language: "th",
		gender: "female",
	},
	{
		id: "th-TH-Pattara:DragonLatestNeural",
		get label() { return `Pattara Dragon (ไทย · ${t("g1d.male")})`; },
		language: "th",
		gender: "male",
	},
];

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

function normalizeLocaleCode(rawLocale?: string): Locale {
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
	const locale = normalizeLocaleCode(rawLocale);
	return DRAGON_LOCALE_DEFAULT_VOICES[locale][gender];
}

export function getRecommendedDragonVoicesForLocale(
	rawLocale?: string,
): TtsVoiceMeta[] {
	const locale = normalizeLocaleCode(rawLocale);
	const pair = DRAGON_LOCALE_DEFAULT_VOICES[locale];
	const byId = new Map(DRAGON_CLOUD_VOICES.map((voice) => [voice.id, voice]));
	const recommended: TtsVoiceMeta[] = [];
	const seen = new Set<string>();
	const pushVoice = (voice: TtsVoiceMeta | undefined) => {
		if (!voice || seen.has(voice.id)) return;
		seen.add(voice.id);
		recommended.push(voice);
	};
	pushVoice(byId.get(pair.female));
	pushVoice(byId.get(pair.male));
	for (const voice of DRAGON_CLOUD_VOICES) {
		if (voice.language === locale) pushVoice(voice);
	}
	return recommended;
}

/** UI 14개 언어 순서. 목소리 묶음 순서도 이것을 따른다. */
const VOICE_LANGUAGE_ORDER: readonly string[] = [
	"ko", "en", "ja", "zh", "fr", "de", "ru", "es", "ar", "hi", "bn", "pt", "id", "vi",
];

function labelFor(language: string): string {
	if (language === "ko") return t("g1d.langNameKo");
	return VOICE_LANGUAGE_LABELS[language] ?? (language || "—");
}

const VOICE_LANGUAGE_LABELS: Readonly<Record<string, string>> = {
	en: "English",
	ja: "日本語",
	zh: "中文",
	fr: "Français",
	de: "Deutsch",
	ru: "Русский",
	es: "Español",
	ar: "العربية",
	hi: "हिन्दी",
	bn: "বাংলা",
	pt: "Português",
	id: "Bahasa Indonesia",
	vi: "Tiếng Việt",
	it: "Italiano",
	th: "ไทย",
};

/** 브라우저 speechSynthesis 목소리(SpeechSynthesisVoice 모양)를 묶을 수 있는 형태로 바꾼다. */
export function browserVoicesToTtsVoiceMetas(
	voices: readonly { name: string; lang?: string; voiceURI?: string }[],
): TtsVoiceMeta[] {
	return voices.map((voice) => {
		const language = (voice.lang ?? "").trim().toLowerCase().split(/[-_]/)[0];
		return {
			id: voice.voiceURI || voice.name,
			label: voice.lang ? `${voice.name} (${voice.lang})` : voice.name,
			...(language ? { language } : {}),
		};
	});
}

export interface TtsVoiceGroup {
	/** 언어 코드. 언어 정보가 없는 목소리는 "". */
	readonly language: string;
	readonly label: string;
	/** 현재 UI 언어로 말할 수 있는 목소리 묶음(맨 앞). */
	readonly current: boolean;
	readonly voices: readonly TtsVoiceMeta[];
}

/**
 * R25-v: 목소리 목록을 언어별로 묶는다. 현재 UI 언어로 말할 수 있는 목소리
 * (그 언어 목소리 + 그 언어를 지원하는 다국어 목소리)를 맨 앞 묶음에 두고,
 * 나머지는 14개 언어 순서, 그 밖의 언어는 뒤에 둔다. 한국어 화면에
 * 포르투갈어 목소리가 섞여 보이던 문제를 막는다.
 */
export function groupTtsVoicesForLocale(
	voices: readonly TtsVoiceMeta[],
	rawLocale?: string,
): TtsVoiceGroup[] {
	const locale = normalizeLocaleCode(rawLocale);
	const speaksLocale = (voice: TtsVoiceMeta) =>
		voice.language === locale ||
		(voice.secondaryLocales?.includes(locale) ?? false);
	const current = voices.filter(speaksLocale);
	const rest = new Map<string, TtsVoiceMeta[]>();
	for (const voice of voices) {
		if (speaksLocale(voice)) continue;
		const lang = voice.language ?? "";
		const list = rest.get(lang) ?? [];
		list.push(voice);
		rest.set(lang, list);
	}
	const rank = (lang: string) => {
		const i = VOICE_LANGUAGE_ORDER.indexOf(lang);
		return i >= 0 ? i : lang ? VOICE_LANGUAGE_ORDER.length : VOICE_LANGUAGE_ORDER.length + 1;
	};
	const groups: TtsVoiceGroup[] = [];
	if (current.length > 0) {
		groups.push({
			language: locale,
			label: labelFor(locale),
			current: true,
			voices: current,
		});
	}
	for (const lang of [...rest.keys()].sort((a, b) => rank(a) - rank(b) || a.localeCompare(b))) {
		groups.push({
			language: lang,
			label: labelFor(lang),
			current: false,
			voices: rest.get(lang) ?? [],
		});
	}
	return groups;
}

registerTtsProviderMeta({
	id: "nextain",
	name: "Naia Cloud TTS (Dragon)",
	description:
		"Azure Dragon HD / Dragon Neural voices for 14 languages, billed in Naia credits via the gateway.",
	requiresApiKey: false,
	requiresNaiaKey: true,
	pricing: "Naia credits",
	voices: [...DRAGON_CLOUD_VOICES],
});

// ── Local vLLM TTS (OpenAI-compatible /v1/audio/speech) ──

registerTtsProviderMeta({
	id: "vllm",
	name: "vLLM TTS",
	description:
		"Local vLLM TTS server — supports Kokoro and other TTS models via /v1/audio/speech.",
	requiresApiKey: false,
	isFree: true,
	pricing: "Free (local)",
	isLocal: true,
});

// ── Naia Local Voice (VoxCPM2 GPU TTS) ──

registerTtsProviderMeta({
	id: "naia-local-voice",
	name: "Naia Host Voice (GPU)",
	get description() {
		return t("g1d.hostVoiceDescription");
	},
	requiresApiKey: false,
	requiresNaiaKey: true,
	isFree: true,
	pricing: "Free (local GPU)",
	isLocal: true,
	// 고정 voice 목록 없음(의도) — 로컬 음성은 **ref-audio 클로닝**(음성 참조 / 내 목소리
	// 만들기 = RefAudioSection)으로 음색을 정한다. 그래서 클라우드 TTS용 일반 voice 드롭다운
	// ("기본음색 + 미리듣기")을 띄우지 않는다. ttsVoice 는 SettingsTab 이 "default" 로 설정
	// (synthVllm 이 voice 미지정 시 "default" 사용 — VoxCPM2 가 ref audio 로 음색 결정).
});
