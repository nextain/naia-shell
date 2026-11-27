// g1d 런타임 시험: TTS 목소리 표시 이름·호스트 설명이
// 14개 UI 언어에서 로케일을 따라 바뀌는지(고정 한국어가 아닌지) 확인한다.
import { beforeAll, describe, expect, it } from "vitest";
import { type Locale, setLocale } from "../i18n";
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

function collectAppTexts(locale: string): string[] {
	return STAGE1_HOSTED_MINI_APPS.flatMap((app) => {
		const localized = localizeStoreProduct(
			{ appId: app.appId, manifest: app.manifest },
			locale,
		);
		return [localized.title, localized.description];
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
			expect(label).not.toMatch(HANGUL);
		}
	});

	it("ko: 성별 단어가 한국어로 나온다", async () => {
		await setLocale("ko");
		const labels = collectLabels();
		expect(labels.some((label) => label.includes("여성"))).toBe(true);
		expect(labels.some((label) => label.includes("남성"))).toBe(true);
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

	it("ko: 설명에 한국어 음성 참조 문구가 들어간다", async () => {
		await setLocale("ko");
		const description = getTtsProviderMeta("naia-local-voice")?.description ?? "";
		expect(description).toMatch(HANGUL);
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
