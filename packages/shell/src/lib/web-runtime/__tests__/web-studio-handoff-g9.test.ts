// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readCharacterLibrary, readCharacterThemes } from "../../character-theme";
import { loadConfig } from "../../config";
import { setWebAssetsModeForTests } from "../web-assets";
import * as webSettingsAssets from "../web-settings-assets";
import {
	STUDIO_PENDING_CHARACTER_STORAGE_KEY,
	consumePendingStudioCharacterCard,
	extractStudioCardExtensions,
} from "../web-studio-handoff";

vi.mock("@tauri-apps/api/core", () => ({
	invoke: vi.fn().mockResolvedValue("standard"),
}));

function makeV2HandoffCard(
	name: string,
	naiaStudio: Record<string, unknown>,
	extra?: { scenario?: string; first_mes?: string },
) {
	return {
		spec: "chara_card_v2",
		spec_version: "2.0",
		data: {
			name,
			description: `${name} 설명`,
			personality: "차분하고 다정한 성격",
			scenario: extra?.scenario ?? "비 오는 밤 카페 시나리오",
			first_mes: extra?.first_mes ?? "안녕하세요!",
			extensions: { naia_studio: naiaStudio },
		},
	};
}

describe("G9 Studio / Showcase -> Web Shell v2 handoff", () => {
	beforeEach(() => {
		localStorage.clear();
		sessionStorage.clear();
		setWebAssetsModeForTests(true);
	});

	afterEach(() => {
		setWebAssetsModeForTests(null);
		vi.restoreAllMocks();
	});

	it("apply_mode: add_slot creates a new card & theme slot for distinct characters", async () => {
		// 1) Existing user character slot
		const firstCard = makeV2HandoffCard("지나", {
			apply_mode: "add_slot",
			theme_id: "thm-jina",
			avatar_id: "av-def-jina-original",
			voice_id: "tpl-jina",
			backgrounds: [
				{
					id: "naia-autumn-office-live.mp4",
					label: "가을 오피스",
					bundled: true,
					mediaType: "video",
					isDefault: true,
				},
			],
		});
		const secondCard = makeV2HandoffCard("미호", {
			apply_mode: "add_slot",
			theme_id: "thm-miho",
			avatar_id: "av-def-minho",
			voice_id: "tpl-minho",
		});
		localStorage.setItem(
			STUDIO_PENDING_CHARACTER_STORAGE_KEY,
			JSON.stringify(firstCard),
		);
		const res1 = await consumePendingStudioCharacterCard();
		expect(res1).toMatchObject({
			handled: true,
			ok: true,
			characterName: "지나",
			applyMode: "add_slot",
			themeId: "thm-jina",
		});

		const cfg1 = loadConfig();
		const cards1 = readCharacterLibrary(cfg1?.uiPreferences?.b2cCardLibrary);
		const themes1 = readCharacterThemes(cfg1?.uiPreferences?.b2cNvaThemes);
		expect(cards1).toHaveLength(1);
		expect(themes1).toHaveLength(1);
		expect(cfg1?.backgroundVideo).toBe("naia-autumn-office-live.mp4");

		// 2) Adding a distinct character with add_slot appends a new slot
		localStorage.setItem(
			STUDIO_PENDING_CHARACTER_STORAGE_KEY,
			JSON.stringify(secondCard),
		);
		const res2 = await consumePendingStudioCharacterCard();
		expect(res2).toMatchObject({
			handled: true,
			ok: true,
			characterName: "미호",
			applyMode: "add_slot",
		});
		expect(res2.themeId).toBe("thm-miho");

		const cfg2 = loadConfig();
		const cards2 = readCharacterLibrary(cfg2?.uiPreferences?.b2cCardLibrary);
		const themes2 = readCharacterThemes(cfg2?.uiPreferences?.b2cNvaThemes);
		expect(cards2).toHaveLength(2);
		expect(themes2).toHaveLength(2);
		expect(cards2[0]?.id).toBe(cards1[0]?.id);
		expect(cards2[1]?.id).not.toBe(cards1[0]?.id);
		expect(cfg2?.uiPreferences?.b2cActiveCardId).toBe(cards2[1]?.id);

		// 3) Re-applying the exact same Studio origin refreshes its slot in
		// place instead of piling up duplicates.
		localStorage.setItem(
			STUDIO_PENDING_CHARACTER_STORAGE_KEY,
			JSON.stringify(firstCard),
		);
		const res3 = await consumePendingStudioCharacterCard();
		expect(res3).toMatchObject({
			handled: true,
			ok: true,
			characterName: "지나",
			applyMode: "add_slot",
		});
		expect(res3.themeId).toBe("thm-jina");

		const cfg3 = loadConfig();
		const cards3 = readCharacterLibrary(cfg3?.uiPreferences?.b2cCardLibrary);
		const themes3 = readCharacterThemes(cfg3?.uiPreferences?.b2cNvaThemes);
		expect(cards3).toHaveLength(2);
		expect(themes3).toHaveLength(2);
		expect(cards3.find((c) => c.name === "지나")?.id).toBe(
			cards1[0]?.id,
		);
		expect(cfg3?.uiPreferences?.b2cActiveCardId).toBe(cards3.find((c) => c.name === "지나")?.id);
	});

	it("preserves trusted voice_ref_url with user-voice: and rejects untrusted third-party URLs", async () => {
		const card = makeV2HandoffCard("루나", {
			apply_mode: "add_slot",
			theme_id: "thm-luna-voice",
			avatar_id: "av-def-naia",
			voice_id: "user-voice:usr_123",
			voice_ref_url: "https://www.naia.land/api/studio/themes/thm-luna-voice/voice-ref",
			mode: "assistant",
		});
		localStorage.setItem(
			STUDIO_PENDING_CHARACTER_STORAGE_KEY,
			JSON.stringify(card),
		);
		const res = await consumePendingStudioCharacterCard();
		expect(res).toMatchObject({ handled: true, ok: true, characterName: "루나" });

		const cfg = loadConfig();
		const themes = readCharacterThemes(cfg?.uiPreferences?.b2cNvaThemes);
		expect(themes[0]?.voiceRef).toBe(
			"https://www.naia.land/api/studio/themes/thm-luna-voice/voice-ref",
		);
		expect(cfg?.voiceRefUrl).toBe(
			"https://www.naia.land/api/studio/themes/thm-luna-voice/voice-ref",
		);
		expect(cfg?.ttsVoice).toBeUndefined();
		expect(themes[0]?.mode).toBe("assistant");
		// Assistant mode strips roleplay scenario while preserving personality.
		// The card role lives in the separate card-persona value; the user
		// persona field stays untouched.
		expect(cfg?.uiPreferences?.b2cCardPersona).toContain("차분하고 다정한 성격");
		expect(cfg?.uiPreferences?.b2cCardPersona).not.toContain(
			"비 오는 밤 카페 시나리오",
		);
		expect(cfg?.persona).toBeUndefined();

		// Untrusted voice_ref_url, loopback SSRF under https origin, and untrusted background URL must be dropped
		const untrustedHint = extractStudioCardExtensions(
			{
				specVersion: "v2",
				sourceFormat: "json",
				name: "악성",
				description: "",
				personality: "",
				scenario: "",
				first_mes: "",
				alternate_greetings: [],
				mes_example: "",
				system_prompt: "",
				post_history_instructions: "",
				creator: "",
				creator_notes: "",
				tags: [],
				character_book: { name: "", description: "", entries: [] },
				rawJson: makeV2HandoffCard("악성", {
					voice_ref_url: "https://evil.example.com/voice.wav",
					nva_url: "http://127.0.0.1:8080/internal.nva",
					backgrounds: [
						{
							id: "evil_bg",
							label: "Evil",
							url: "https://evil.example.com/bg.mp4",
							bundled: false,
							mediaType: "video",
							isDefault: true,
						},
					],
				}),
			},
			"https://www.naia.land",
		);
		expect(untrustedHint.voiceRefUrl).toBeUndefined();
		expect(untrustedHint.nvaUrl).toBeUndefined();
		expect(untrustedHint.backgrounds?.[0]?.url).toBeUndefined();
	});

	it("caches trusted remote background & .nva URLs into OPFS and preserves .nva nvaModel in CharacterTheme", async () => {
		vi.spyOn(
			webSettingsAssets,
			"isWebSettingsAssetImportSupported",
		).mockReturnValue(true);
		const importSpy = vi
			.spyOn(webSettingsAssets, "importWebSettingsAsset")
			.mockImplementation(async (kind) =>
				kind === "nva-files"
					? "opfs://naia-adk/naia-settings/nva-files/thm-neon.nva"
					: "opfs://naia-adk/naia-settings/background/thm-neon__bg-1.mp4",
			);
		const mockFetch = vi.fn().mockImplementation(async () =>
			new Response(new Uint8Array([0x50, 0x4b, 0x03, 0x04]), { status: 200 }),
		);

		const card = makeV2HandoffCard("네온", {
			apply_mode: "add_slot",
			theme_id: "thm-neon",
			nva_url: "https://www.naia.land/api/studio/avatars/av_1/download",
			backgrounds: [
				{
					id: "bg_1",
					label: "비 오는 네온 라운지",
					url: "https://www.naia.land/api/studio/backdrops/bg_1/download.mp4",
					bundled: false,
					mediaType: "video",
					isDefault: true,
				},
				{
					id: "naia-autumn-office-live.mp4",
					label: "가을 오피스",
					bundled: true,
					mediaType: "video",
					isDefault: false,
				},
			],
		});
		localStorage.setItem(
			STUDIO_PENDING_CHARACTER_STORAGE_KEY,
			JSON.stringify(card),
		);

		const res = await consumePendingStudioCharacterCard({
			fetchImpl: mockFetch as unknown as typeof fetch,
			location: {
				pathname: "/app",
				search: "",
				hash: "",
				origin: "https://www.naia.land",
			},
		});
		expect(res).toMatchObject({ handled: true, ok: true, themeId: "thm-neon" });
		expect(mockFetch).toHaveBeenCalledTimes(2);
		expect(importSpy).toHaveBeenCalledWith(
			"background",
			expect.any(File),
			expect.objectContaining({ chooseDestination: expect.any(Function) }),
		);
		expect(importSpy).toHaveBeenCalledWith(
			"nva-files",
			expect.any(File),
			expect.objectContaining({
				replace: true,
				chooseDestination: expect.any(Function),
			}),
		);

		const cfg = loadConfig();
		expect(cfg?.nvaModel).toBe("thm-neon.nva");
		expect(cfg?.backgroundVideo).toBe(
			"opfs://naia-adk/naia-settings/background/thm-neon__bg-1.mp4",
		);
		const themes = readCharacterThemes(cfg?.uiPreferences?.b2cNvaThemes);
		expect(themes[0]?.nvaModel).toBe("thm-neon.nva");
		expect(themes[0]?.backgrounds).toHaveLength(2);
		expect(themes[0]?.backgrounds?.[0]?.file).toBe(
			"opfs://naia-adk/naia-settings/background/thm-neon__bg-1.mp4",
		);
		expect(themes[0]?.backgrounds?.[1]?.file).toBe("naia-autumn-office-live.mp4");
	});
});
