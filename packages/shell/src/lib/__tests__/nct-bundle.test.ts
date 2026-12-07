import { strToU8, zipSync } from "fflate";
import { describe, expect, it } from "vitest";
import { characterCardPatch } from "../character-theme";
import {
	buildScenePromptInstruction,
	extractSceneTag,
	parseNctArchive,
	resolveSceneBackgroundFile,
} from "../nct-bundle";

function makeSampleCardJson(extraExtensions?: Record<string, unknown>) {
	return JSON.stringify({
		spec: "chara_card_v3",
		spec_version: "3.0",
		data: {
			name: "Jina",
			description: "Calm AI product planner in a bright studio.",
			personality: "Warm, analytical",
			scenario: "Working together in an office or late-night cafe.",
			first_mes: "안녕하세요, 오늘 어떤 작업을 도와드릴까요?",
			mes_example: "",
			...(extraExtensions ? { extensions: extraExtensions } : {}),
		},
	});
}

describe("nct-bundle", () => {
	it("unpacks theme.json + .nva + multiple space backgrounds (image & video) + character.json", () => {
		const zip = zipSync({
			"theme.json": strToU8(
				JSON.stringify({
					version: 1,
					id: "jina-studio",
					name: "지나 스튜디오",
					nvaModel: "jina_anime",
					ttsProvider: "nextain",
					ttsVoice: "ko-KR-SunHiNeural",
					backgroundVideo: "bg_office.webp",
					backgrounds: [
						{
							id: "office_day",
							label: "낮 사무실",
							file: "bg_office.webp",
							cue: "평소 업무 대화",
						},
						{
							id: "cafe_night",
							label: "밤 카페",
							file: "bg_cafe.mp4",
							cue: "휴식 및 깊은 대화",
						},
					],
				}),
			),
			"jina_anime.nva": new Uint8Array([0x50, 0x4b, 0x03, 0x04, 1, 2, 3]),
			"bg_office.webp": new Uint8Array([0x52, 0x49, 0x46, 0x46, 9, 8]),
			"bg_cafe.mp4": new Uint8Array([0x00, 0x00, 0x00, 0x18, 0x66, 0x74]),
			"character.json": strToU8(makeSampleCardJson()),
		});

		const parsed = parseNctArchive(zip);
		expect(parsed.theme.id).toBe("jina-studio");
		expect(parsed.theme.nvaModel).toBe("jina_anime");
		expect(parsed.theme.backgroundVideo).toBe("bg_office.webp");
		expect(parsed.theme.backgrounds).toHaveLength(2);
		expect(parsed.nva?.filename).toBe("jina_anime.nva");
		expect(parsed.backgrounds.map((b) => [b.id, b.mediaType, b.filename])).toEqual(
			[
				["office_day", "image", "bg_office.webp"],
				["cafe_night", "video", "bg_cafe.mp4"],
			],
		);
		expect(parsed.characterCard?.name).toBe("Jina");
	});

	it("supports SillyTavern CCv3 card.json with extensions.naia_theme without theme.json", () => {
		const zip = zipSync({
			"card.json": strToU8(
				makeSampleCardJson({
					naia_theme: {
						version: 1,
						id: "jina-ccv3",
						ttsProvider: "nextain",
						ttsVoice: "ko-KR-SunHiNeural",
						backgrounds: [
							{
								id: "terrace",
								label: "테라스",
								file: "terrace.png",
								cue: "저녁 산책",
							},
						],
					},
				}),
			),
			"jina_ccv3.nva": new Uint8Array([0x50, 0x4b, 0x03, 0x04]),
			"terrace.png": new Uint8Array([0x89, 0x50, 0x4e, 0x47]),
		});

		const parsed = parseNctArchive(zip);
		expect(parsed.theme.id).toBe("jina-ccv3");
		expect(parsed.theme.name).toBe("Jina");
		expect(parsed.theme.nvaModel).toBe("jina_ccv3");
		expect(parsed.theme.backgroundVideo).toBe("terrace.png");
		expect(parsed.backgrounds).toHaveLength(1);
		expect(parsed.backgrounds[0]?.mediaType).toBe("image");
	});

	it("rejects unsafe path traversal entries in .nct archives", () => {
		const zip = zipSync({
			"../evil.mp4": new Uint8Array([1, 2, 3]),
			"theme.json": strToU8(
				JSON.stringify({
					version: 1,
					id: "bad",
					name: "Bad",
					nvaModel: "bad",
				}),
			),
		});
		expect(() => parseNctArchive(zip)).toThrow("nct_unsafe_entry_path");
	});

	it("extracts and strips [bg:<id>] and [scene:<id>] tags cleanly", () => {
		expect(extractSceneTag("[bg:cafe_night] 따뜻한 커피 한 잔 어때요?")).toEqual({
			sceneId: "cafe_night",
			cleanText: "따뜻한 커피 한 잔 어때요?",
		});
		expect(
			extractSceneTag("[SCENE:office_day] 자, 회의 시작하죠. [bg:terrace]"),
		).toEqual({
			sceneId: "terrace",
			cleanText: "자, 회의 시작하죠. ",
		});
		expect(extractSceneTag("일반 대화입니다.")).toEqual({
			sceneId: null,
			cleanText: "일반 대화입니다.",
		});
	});

	it("resolves scene backgrounds by id or label and builds prompt instructions", () => {
		const scenes = [
			{
				id: "office_day",
				label: "낮 사무실",
				file: "bg_office.webp",
				cue: "업무 대화",
			},
			{
				id: "cafe_night",
				label: "밤 카페",
				file: "bg_cafe.mp4",
				cue: "휴식 대화",
			},
		];
		expect(resolveSceneBackgroundFile(scenes, "CAFE_NIGHT")?.file).toBe(
			"bg_cafe.mp4",
		);
		expect(resolveSceneBackgroundFile(scenes, "낮 사무실")?.id).toBe(
			"office_day",
		);
		expect(resolveSceneBackgroundFile(scenes, "unknown")).toBeNull();

		const prompt = buildScenePromptInstruction(scenes);
		expect(prompt).toContain("[bg:<id>]");
		expect(prompt).toContain("decorative virtual backdrops");
		expect(prompt).toContain("office_day");
		expect(prompt).toContain("cafe_night");
		expect(buildScenePromptInstruction([scenes[0]])).toBe("");
	});

	it("strips roleplay scenario and greeting in assistant mode while preserving character personality", () => {
		const zip = zipSync({
			"card.json": strToU8(
				makeSampleCardJson({
					naia_theme: {
						version: 1,
						id: "jina-assist",
						mode: "assistant",
						ttsProvider: "nextain",
						ttsVoice: "ko-KR-SunHiNeural",
					},
				}),
			),
			"jina_assist.nva": new Uint8Array([0x50, 0x4b, 0x03, 0x04]),
		});
		const parsed = parseNctArchive(zip);
		expect(parsed.theme.mode).toBe("assistant");
		expect(parsed.characterCard).toBeDefined();
		const stripped = characterCardPatch(
			parsed.characterCard!,
			"Luke",
			"ko",
			{ stripScenario: true },
		);
		expect(stripped.patch.agentName).toBe("Jina");
		expect(stripped.patch.persona).toContain("Warm, analytical");
		expect(stripped.patch.persona).not.toContain("late-night cafe");
		expect(stripped.greeting).toBe("");
	});

	it("G9 extracts flat-root voice-ref.wav with durationSec and ignores nested audio/ paths", () => {
		const fakeWav = new Uint8Array([0x52, 0x49, 0x46, 0x46, 0x24, 0x00, 0x00, 0x00]);
		const zipFlat = zipSync({
			"theme.json": strToU8(
				JSON.stringify({
					version: 1,
					id: "luna-voice",
					name: "루나 보이스 테마",
					nvaModel: "luna",
					ttsProvider: "nextain",
					ttsVoice: "naia-voice:tpl-jina",
					voiceRef: "voice-ref.wav",
					voiceRefDurationSec: 8.2,
				}),
			),
			"luna.nva": new Uint8Array([0x50, 0x4b, 0x03, 0x04]),
			"voice-ref.wav": fakeWav,
		});

		const parsed = parseNctArchive(zipFlat);
		expect(parsed.voiceRef?.filename).toBe("voice-ref.wav");
		expect(parsed.voiceRef?.durationSec).toBe(8.2);
		expect(parsed.voiceRef?.bytes).toEqual(fakeWav);
		expect(parsed.theme.voiceRef).toBe("voice-ref.wav");
		expect(parsed.theme.voiceRefDurationSec).toBe(8.2);

		// Nested audio/voice-ref.wav must NOT be accepted as a flat-root voiceRef
		const zipNested = zipSync({
			"theme.json": strToU8(
				JSON.stringify({
					version: 1,
					id: "luna-nested",
					name: "루나 중첩",
					nvaModel: "luna",
					ttsProvider: "nextain",
					ttsVoice: "",
					voiceRef: "audio/voice-ref.wav",
				}),
			),
			"luna.nva": new Uint8Array([0x50, 0x4b, 0x03, 0x04]),
			"audio/voice-ref.wav": fakeWav,
		});
		const parsedNested = parseNctArchive(zipNested);
		expect(parsedNested.voiceRef).toBeUndefined();
		expect(parsedNested.theme.voiceRef).toBeUndefined();
	});
});
