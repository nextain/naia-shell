// g1d 런타임 시험: TTS 목소리 표시 이름·호스트 설명이
// 14개 UI 언어에서 로케일을 따라 바뀌는지(고정 한국어가 아닌지) 확인한다.
import { beforeAll, describe, expect, it } from "vitest";
import { type Locale, setLocale, t } from "../i18n";
import {
	DRAGON_CLOUD_VOICES,
	browserVoicesToTtsVoiceMetas,
	getTtsProviderMeta,
	groupTtsVoicesForLocale,
} from "../tts/registry";

const HANGUL = /[\u{AC00}-\u{D7A3}]/u;
const KEY_LEAK = /g1d\./;
const ALL_LOCALES: Locale[] = [
	"ko",
	"en",
	"ja",
	"zh",
	"fr",
	"de",
	"ru",
	"es",
	"ar",
	"hi",
	"bn",
	"pt",
	"id",
	"vi",
];
const NON_KO_LOCALES = ALL_LOCALES.filter((locale) => locale !== "ko");

function collectLabels(): string[] {
	const edgeVoices = getTtsProviderMeta("edge")?.voices ?? [];
	const dragonVoices = DRAGON_CLOUD_VOICES;
	return [...edgeVoices, ...dragonVoices].map((voice) => voice.label);
}

function collectAppTexts(items: StoreProductSummary[], locale: string): string[] {
	return items.flatMap((item) => {
		const { title, description } = localizeStoreProduct(item, locale);
		return [title, description];
	});
}

describe("g1d 런타임: TTS 목소리 표시 이름", () => {
	beforeAll(async () => {
		await setLocale("en");
	});

	it.each(ALL_LOCALES)("%s: 라벨에 번역 키 문자열이 새지 않는다", async (locale) => {
		await setLocale(locale);
		for (const label of collectLabels()) {
			expect(label).not.toMatch(KEY_LEAK);
			expect(label.length).toBeGreaterThan(0);
		}
	});

	it.each(NON_KO_LOCALES)("%s: 라벨에 한글이 없다", async (locale) => {
		await setLocale(locale);
		for (const label of collectLabels()) {
			expect(label.replace("한국어 · ", "")).not.toMatch(HANGUL);
		}
	});

	it.each(ALL_LOCALES)("%s: 음성 ID별 성별·다국어 표기와 자체 명칭", async (locale) => {
		await setLocale(locale);
		const edge = getTtsProviderMeta("edge")?.voices ?? [];
		const female = t("g1d.female");
		const male = t("g1d.male");
		const multilingual = t("g1d.multilingual");
		const labels = new Map([...edge, ...DRAGON_CLOUD_VOICES].map(({ id, label }) => [id, label]));
		expect(labels.get("ko-KR-SunHiNeural")).toBe(`SunHi (${female})`);
		expect(labels.get("ko-KR-HyunsuMultilingualNeural")).toBe(`Hyunsu (${male}, ${multilingual})`);
		expect(labels.get("ko-KR-SunHi:DragonHDLatestNeural")).toBe(`SunHi HD (한국어 · ${female})`);
		expect(labels.get("ko-KR-Hyunsu:DragonHDLatestNeural")).toBe(`Hyunsu HD (한국어 · ${male})`);
		expect(labels.get("en-US-Ava:DragonHDLatestNeural")).toBe(`Ava HD (English / ${multilingual} · ${female})`);
		for (const voice of [...edge, ...DRAGON_CLOUD_VOICES]) {
			const gender = voice.gender === "female" ? female : male;
			expect(voice.label.split(/\(|, | · |\)/), voice.id).toContain(gender);
		}
	});

	it("로케일이 바뀌면 같은 목소리의 라벨이 바뀐다", async () => {
		await setLocale("ko");
		const korean = collectLabels();
		await setLocale("ja");
		const japanese = collectLabels();
		await setLocale("en");
		const english = collectLabels();
		expect(japanese).not.toEqual(korean);
		expect(english).not.toEqual(korean);
		expect(english).not.toEqual(japanese);
	});
});

describe("g1d 런타임: 로컬 음성 호스트 설명", () => {
	it.each(ALL_LOCALES)("%s: 설명이 키가 아니고 비어 있지 않다", async (locale) => {
		await setLocale(locale);
		const description = getTtsProviderMeta("naia-local-voice")?.description ?? "";
		expect(description.length).toBeGreaterThan(0);
		expect(description).not.toMatch(KEY_LEAK);
	});

	it.each(NON_KO_LOCALES)("%s: 설명에 한글이 없다", async (locale) => {
		await setLocale(locale);
		const description = getTtsProviderMeta("naia-local-voice")?.description ?? "";
		expect(description).not.toMatch(HANGUL);
	});

	it.each(ALL_LOCALES)("%s: 호스트 설명 전체가 현재 로케일의 문구다", async (locale) => {
		await setLocale(locale);
		const key = "g1d.hostVoiceDescription";
		expect(t(key)).not.toBe(key);
		expect(getTtsProviderMeta("naia-local-voice")?.description).toBe(t(key));
	});

	it("한국어·일본어 설명에는 호스트 선택과 내 목소리 만들기가 나온다", async () => {
		await setLocale("ko");
		const korean = getTtsProviderMeta("naia-local-voice")?.description;
		expect(korean).toContain("이 PC");
		expect(korean).toContain("원격 Voice Host URL");
		expect(korean).toContain("음성 참조 / 내 목소리 만들기");
		await setLocale("ja");
		const japanese = getTtsProviderMeta("naia-local-voice")?.description;
		expect(japanese).toContain("この PC");
		expect(japanese).toContain("自分の声を作成");
	});
});

describe("g1d 런타임: 음성 그룹 머리말", () => {
	it.each(ALL_LOCALES)(
		"%s: ko 그룹 머리말은 항상 한국어 표기다",
		async (locale) => {
			await setLocale(locale);
			const voices = browserVoicesToTtsVoiceMetas([
				{ name: "Korean Voice", lang: "ko-KR", voiceURI: "ko" },
				{ name: "English Voice", lang: "en-US", voiceURI: "en" },
			]);
			for (const requested of ["ko-KR", "en-US"]) {
				const groups = groupTtsVoicesForLocale(voices, requested);
				const korean = groups.find((group) => group.language === "ko");
				expect(korean?.label).toBe("한국어");
			}
		},
	);
});
