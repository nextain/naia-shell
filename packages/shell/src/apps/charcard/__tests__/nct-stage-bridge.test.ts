import { describe, expect, it } from "vitest";
import {
	NAIA_CARD_SCHEMA_VERSION,
	type NaiaCharacterCard,
} from "../naia-card-schema";
import {
	type InspectedNctPackage,
	NCT_FORMAT_VERSION,
	type NctAudioPreset,
	type NctManifestV1,
} from "../nct-package";
import {
	buildNctAppContextPayload,
	createNctStageState,
	isSafeStageAssetPath,
	matchSceneByKeywords,
	selectNctScene,
} from "../nct-stage-bridge";

const SAMPLE_SHA256 =
	"0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";

function makeCard(
	overrides?: Partial<NaiaCharacterCard>,
): NaiaCharacterCard {
	return {
		meta: {
			schema_version: NAIA_CARD_SCHEMA_VERSION,
			source_format: "ccv3",
			id: "hana-01",
			name: "하나",
			creator: "alpha-studio",
			tags: ["cafe", "slice-of-life"],
		},
		persona: {
			description: "별빛 카페의 바리스타 하나.",
			personality: "차분하고 다정함",
			scenario: "비 오는 저녁, 별빛 카페에서 손님을 맞는다.",
			first_message: "어서 오세요, 따뜻한 라떼 한 잔 드릴까요?",
			alternate_greetings: [],
			system_prompt: "자연스럽고 따뜻하게 응답한다.",
			post_history_instructions: "",
			example_dialogue: "",
		},
		world: {
			lorebook_entries: [
				{
					id: 1,
					keys: ["별빛 카페"],
					secondary_keys: [],
					content: "골목 끝 2층에 있는 아늑한 카페.",
					comment: "cafe",
					enabled: true,
					constant: false,
					selective: false,
					insertion_order: 100,
					priority: 10,
					position: "before_char",
				},
				{
					id: 2,
					keys: ["루프탑"],
					secondary_keys: [],
					content: "야경이 보이는 옥상 테라스.",
					comment: "rooftop",
					enabled: true,
					constant: false,
					selective: false,
					insertion_order: 100,
					priority: 10,
					position: "after_char",
				},
			],
			scenes: [
				{
					id: "cafe-night",
					name: "카페 야간 (카드)",
					description: "창밖으로 빗소리가 들리는 밤의 카페.",
					background_ref: "backgrounds/card-fallback.webp",
					bgm_ref: "audio/card-night.ogg",
					trigger_keywords: ["밤", "야간"],
				},
				{
					id: "rooftop",
					name: "옥상 테라스",
					description: "도시의 불빛이 내려다보이는 조용한 옥상.",
					background_ref: "backgrounds/rooftop.png",
					bgm_ref: "audio/rooftop.mp3",
					trigger_keywords: ["옥상", "Rooftop", "(.*)+$"],
				},
			],
		},
		assets: {
			extra_media: [],
		},
		safety: {
			stripped_executable_fields: [],
		},
		...overrides,
	};
}

function makePackage(opts?: {
	manifest?: Partial<NctManifestV1>;
	audioPreset?: NctAudioPreset;
	hasEmbeddedAvatar?: boolean;
	requiresRemoteAvatarDownload?: boolean;
}): InspectedNctPackage {
	const manifest: NctManifestV1 = {
		format_version: NCT_FORMAT_VERSION,
		id: "starlight-cafe-theme",
		name: "별빛 카페 테마",
		version: "1.0.0",
		entry_card: "card.json",
		avatar: {
			path: "avatar.nva",
			speech_tier: "light",
		},
		default_background: "backgrounds/default.webp",
		audio_preset: "audio/audio-preset.json",
		scenes: [
			{
				id: "cafe-night",
				name: "별빛 카페 야간",
				background: "backgrounds/night.webp",
				bgm: "audio/rain-night.ogg",
				trigger_keywords: ["비 오는 밤", "Night Rain"],
			},
			{
				id: "minimal-scene",
				name: "기본값 폴백 씬",
				trigger_keywords: ["기본 씬"],
			},
		],
		...opts?.manifest,
	};

	return {
		mode: "store",
		manifest,
		cardRawJson: {},
		audioPreset:
			opts && "audioPreset" in opts
				? opts.audioPreset
				: {
						voice_id: "ko-KR-hana-v1",
						speech_rate: 1.0,
						pitch: 0,
						bgm_path: "audio/default-bgm.ogg",
						bgm_volume: 0.4,
						bgm_loop: true,
					},
		entries: [],
		totalCompressedBytes: 1024,
		totalDeclaredUncompressedBytes: 2048,
		hasEmbeddedAvatar: opts?.hasEmbeddedAvatar ?? true,
		requiresRemoteAvatarDownload: opts?.requiresRemoteAvatarDownload ?? false,
	};
}

describe("nct-stage-bridge", () => {
	describe("isSafeStageAssetPath", () => {
		it("accepts safe relative paths with allowed stage asset extensions", () => {
			expect(isSafeStageAssetPath("avatar.nva")).toBe(true);
			expect(isSafeStageAssetPath("backgrounds/default.webp")).toBe(true);
			expect(isSafeStageAssetPath("backgrounds/stage-01.PNG")).toBe(true);
			expect(isSafeStageAssetPath("audio/rain_night.ogg")).toBe(true);
			expect(isSafeStageAssetPath("audio/theme.mp3")).toBe(true);
			expect(isSafeStageAssetPath("video/intro.webm")).toBe(true);
		});

		it("rejects traversal, leading slash, backslash, NUL, drive/scheme, and disallowed extensions", () => {
			expect(isSafeStageAssetPath(undefined)).toBe(false);
			expect(isSafeStageAssetPath("")).toBe(false);
			expect(isSafeStageAssetPath("   ")).toBe(false);
			expect(isSafeStageAssetPath("../evil.webp")).toBe(false);
			expect(isSafeStageAssetPath("backgrounds/../evil.webp")).toBe(false);
			expect(isSafeStageAssetPath("/etc/passwd.png")).toBe(false);
			expect(isSafeStageAssetPath("backgrounds\\night.webp")).toBe(false);
			expect(isSafeStageAssetPath("backgrounds/night\0.webp")).toBe(false);
			expect(isSafeStageAssetPath("C:backgrounds/night.webp")).toBe(false);
			expect(isSafeStageAssetPath("https://evil.example/bg.webp")).toBe(false);
			expect(isSafeStageAssetPath("./backgrounds/night.webp")).toBe(false);
			expect(isSafeStageAssetPath("backgrounds//night.webp")).toBe(false);
			expect(isSafeStageAssetPath("evil.js")).toBe(false);
			expect(isSafeStageAssetPath("backgrounds/xss.svg")).toBe(false);
			expect(isSafeStageAssetPath("scripts/run.html")).toBe(false);
			expect(isSafeStageAssetPath("backgrounds/noext")).toBe(false);
			expect(isSafeStageAssetPath("card.json")).toBe(false);
		});
	});

	describe("createNctStageState", () => {
		it("binds Light embedded avatar, defaults, and merges manifest + card scenes with deduplication", () => {
			const pkg = makePackage();
			const card = makeCard();
			const state = createNctStageState(pkg, card);

			expect(state.themeId).toBe("starlight-cafe-theme");
			expect(state.themeName).toBe("별빛 카페 테마");
			expect(state.themeVersion).toBe("1.0.0");
			expect(state.activeSceneId).toBeNull();
			expect(state.defaultBackgroundPath).toBe("backgrounds/default.webp");
			expect(state.defaultBgmPath).toBe("audio/default-bgm.ogg");
			expect(state.activeBackgroundPath).toBe("backgrounds/default.webp");
			expect(state.activeBgmPath).toBe("audio/default-bgm.ogg");
			expect(state.avatar).toEqual({
				mode: "embedded",
				speechTier: "light",
				embeddedPath: "avatar.nva",
			});

			// manifest.scenes takes priority on duplicate id "cafe-night" while enriching description from card
			expect(state.scenes.map((s) => s.id)).toEqual([
				"cafe-night",
				"minimal-scene",
				"rooftop",
			]);
			expect(state.scenes[0]).toEqual({
				id: "cafe-night",
				name: "별빛 카페 야간",
				description: "창밖으로 빗소리가 들리는 밤의 카페.",
				backgroundPath: "backgrounds/night.webp",
				bgmPath: "audio/rain-night.ogg",
				triggerKeywords: ["비 오는 밤", "Night Rain"],
			});
			expect(state.scenes[2]).toEqual({
				id: "rooftop",
				name: "옥상 테라스",
				description: "도시의 불빛이 내려다보이는 조용한 옥상.",
				backgroundPath: "backgrounds/rooftop.png",
				bgmPath: "audio/rooftop.mp3",
				triggerKeywords: ["옥상", "Rooftop", "(.*)+$"],
			});
		});

		it("binds Full remote avatar_ref when avatar is external", () => {
			const remoteRef = {
				url: "https://cdn.naia.example/avatars/hana-full.nva",
				sha256: SAMPLE_SHA256,
				speech_tier: "full" as const,
				size_bytes: 120 * 1024 * 1024,
			};
			const pkg = makePackage({
				manifest: {
					avatar: undefined,
					avatar_ref: remoteRef,
				},
				hasEmbeddedAvatar: false,
				requiresRemoteAvatarDownload: true,
			});

			const state = createNctStageState(pkg, makeCard());
			expect(state.avatar).toEqual({
				mode: "remote",
				speechTier: "full",
				remoteRef,
			});
		});

		it("blocks unsafe asset paths fail-closed across defaults, avatar, audio preset, and scenes", () => {
			const pkg = makePackage({
				manifest: {
					avatar: {
						path: "../evil.nva",
						speech_tier: "light",
					},
					default_background: "../evil.webp",
					scenes: [
						{
							id: "unsafe-scene",
							name: "Unsafe Scene",
							background: "evil.js",
							bgm: "/etc/secret.mp3",
							trigger_keywords: ["unsafe"],
						},
					],
				},
				audioPreset: {
					voice_id: "ko-KR-hana-v1",
					bgm_path: "audio\\evil.ogg",
				},
			});
			const card = makeCard({
				world: {
					lorebook_entries: [],
					scenes: [
						{
							id: "card-unsafe",
							name: "Card Unsafe",
							description: "bad paths",
							background_ref: "../escape.png",
							bgm_ref: "malware.sh",
							trigger_keywords: [],
						},
					],
				},
			});

			const state = createNctStageState(pkg, card);
			expect(state.defaultBackgroundPath).toBeUndefined();
			expect(state.defaultBgmPath).toBeUndefined();
			expect(state.activeBackgroundPath).toBeUndefined();
			expect(state.activeBgmPath).toBeUndefined();
			expect(state.avatar.embeddedPath).toBeUndefined();
			expect(state.audioPreset?.bgm_path).toBeUndefined();
			expect(state.scenes[0].backgroundPath).toBeUndefined();
			expect(state.scenes[0].bgmPath).toBeUndefined();
			expect(state.scenes[1].backgroundPath).toBeUndefined();
			expect(state.scenes[1].bgmPath).toBeUndefined();
		});
	});

	describe("selectNctScene", () => {
		it("switches to a scene with custom background/bgm, falls back to defaults when omitted, and resets on null", () => {
			const initial = createNctStageState(makePackage(), makeCard());

			// 1. Switch to scene with custom bg + bgm
			const toNight = selectNctScene(initial, "cafe-night");
			expect(toNight.ok).toBe(true);
			if (!toNight.ok) return;
			expect(toNight.changed).toBe(true);
			expect(toNight.state.activeSceneId).toBe("cafe-night");
			expect(toNight.state.activeBackgroundPath).toBe("backgrounds/night.webp");
			expect(toNight.state.activeBgmPath).toBe("audio/rain-night.ogg");
			// Immutability: initial state untouched
			expect(initial.activeSceneId).toBeNull();
			expect(initial.activeBackgroundPath).toBe("backgrounds/default.webp");

			// 2. Selecting same scene again reports changed: false
			const sameScene = selectNctScene(toNight.state, "cafe-night");
			expect(sameScene.ok).toBe(true);
			if (!sameScene.ok) return;
			expect(sameScene.changed).toBe(false);

			// 3. Switch to scene without background/bgm -> falls back to package defaults
			const toMinimal = selectNctScene(toNight.state, "minimal-scene");
			expect(toMinimal.ok).toBe(true);
			if (!toMinimal.ok) return;
			expect(toMinimal.changed).toBe(true);
			expect(toMinimal.state.activeSceneId).toBe("minimal-scene");
			expect(toMinimal.state.activeBackgroundPath).toBe(
				"backgrounds/default.webp",
			);
			expect(toMinimal.state.activeBgmPath).toBe("audio/default-bgm.ogg");

			// 4. Switch to null -> returns to default stage
			const reset = selectNctScene(toMinimal.state, null);
			expect(reset.ok).toBe(true);
			if (!reset.ok) return;
			expect(reset.changed).toBe(true);
			expect(reset.state.activeSceneId).toBeNull();
			expect(reset.state.activeBackgroundPath).toBe("backgrounds/default.webp");
			expect(reset.state.activeBgmPath).toBe("audio/default-bgm.ogg");
		});

		it("returns NCT_SCENE_NOT_FOUND without mutating state for unknown sceneId", () => {
			const initial = createNctStageState(makePackage(), makeCard());
			const res = selectNctScene(initial, "does-not-exist");
			expect(res).toEqual({ ok: false, code: "NCT_SCENE_NOT_FOUND" });
			expect(initial.activeSceneId).toBeNull();
		});
	});

	describe("matchSceneByKeywords", () => {
		it("matches Korean and case-insensitive English keywords deterministically", () => {
			const state = createNctStageState(makePackage(), makeCard());

			expect(matchSceneByKeywords(state, "오늘 비 오는 밤 분위기 좋네요")).toBe(
				"cafe-night",
			);
			expect(matchSceneByKeywords(state, "Let's walk in the night rain!")).toBe(
				"cafe-night",
			);
			expect(matchSceneByKeywords(state, "ROOFTOP view is amazing")).toBe(
				"rooftop",
			);
			expect(matchSceneByKeywords(state, "옥상에 올라가 볼까요?")).toBe(
				"rooftop",
			);
		});

		it("returns null for empty or unmatched text", () => {
			const state = createNctStageState(makePackage(), makeCard());
			expect(matchSceneByKeywords(state, "")).toBeNull();
			expect(matchSceneByKeywords(state, "   ")).toBeNull();
			expect(matchSceneByKeywords(state, "아무 관련 없는 문장입니다")).toBeNull();
		});

		it("treats regex metacharacters as plain literal substrings without ReDoS", () => {
			const state = createNctStageState(makePackage(), makeCard());
			// Long string that would trigger catastrophic backtracking if compiled as RegExp
			const longNonMatching = `${"a".repeat(20_000)}!`;
			expect(matchSceneByKeywords(state, longNonMatching)).toBeNull();
			// Exact literal match of "(.*)+$" succeeds safely
			expect(matchSceneByKeywords(state, "literal token (.*)+$ here")).toBe(
				"rooftop",
			);
		});
	});

	describe("buildNctAppContextPayload", () => {
		it("builds declarative context payload before and after scene switch including voiceId", () => {
			const card = makeCard();
			const initial = createNctStageState(makePackage(), card);

			const before = buildNctAppContextPayload(initial, card);
			expect(before).toEqual({
				source: "nct-stage",
				themeId: "starlight-cafe-theme",
				themeName: "별빛 카페 테마",
				characterName: "하나",
				activeSceneId: null,
				activeSceneName: null,
				activeSceneDescription: "",
				personaSummary: {
					description: "별빛 카페의 바리스타 하나.",
					personality: "차분하고 다정함",
					scenario: "비 오는 저녁, 별빛 카페에서 손님을 맞는다.",
					firstMessage: "어서 오세요, 따뜻한 라떼 한 잔 드릴까요?",
					systemPrompt: "자연스럽고 따뜻하게 응답한다.",
				},
				lorebookEntryCount: 2,
				avatarSpeechTier: "light",
				voiceId: "ko-KR-hana-v1",
			});

			const switched = selectNctScene(initial, "cafe-night");
			expect(switched.ok).toBe(true);
			if (!switched.ok) return;

			const after = buildNctAppContextPayload(switched.state, card);
			expect(after.activeSceneId).toBe("cafe-night");
			expect(after.activeSceneName).toBe("별빛 카페 야간");
			expect(after.activeSceneDescription).toBe(
				"창밖으로 빗소리가 들리는 밤의 카페.",
			);
			expect(after.voiceId).toBe("ko-KR-hana-v1");
		});
	});
});
