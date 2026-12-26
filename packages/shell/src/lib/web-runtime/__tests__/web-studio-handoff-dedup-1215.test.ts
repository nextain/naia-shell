// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as adkStore from "../../adk-store";
import {
	readCharacterLibrary,
	readCharacterThemes,
} from "../../character-theme";
import { loadConfig } from "../../config";
import { resetUiPreferencesForTests } from "../../ui-preferences";
import { setWebAssetsModeForTests } from "../web-assets";
import {
	STUDIO_PENDING_CHARACTER_STORAGE_KEY,
	consumePendingStudioCharacterCard,
} from "../web-studio-handoff";

vi.mock("@tauri-apps/api/core", () => ({
	invoke: vi.fn().mockResolvedValue("standard"),
}));

function makeStudioCard(
	name: string,
	naiaStudio: Record<string, unknown>,
) {
	return {
		spec: "chara_card_v2",
		spec_version: "2.0",
		data: {
			name,
			description: `${name} description`,
			personality: "Warm and attentive",
			scenario: "Evening cafe",
			first_mes: "Hello there!",
			extensions: { naia_studio: naiaStudio },
		},
	};
}

function queueStudioCard(name: string, naiaStudio: Record<string, unknown>) {
	localStorage.setItem(
		STUDIO_PENDING_CHARACTER_STORAGE_KEY,
		JSON.stringify(makeStudioCard(name, naiaStudio)),
	);
	return consumePendingStudioCharacterCard({
		location: {
			pathname: "/app",
			search: "",
			hash: "",
			origin: "https://www.naia.land",
		},
	});
}

describe("Studio handoff avatar/theme dedup 1215", () => {
	beforeEach(() => {
		localStorage.clear();
		sessionStorage.clear();
		resetUiPreferencesForTests();
		setWebAssetsModeForTests(true);
		vi.spyOn(adkStore, "writeNaiaConfig").mockResolvedValue();
	});

	afterEach(() => {
		resetUiPreferencesForTests();
		setWebAssetsModeForTests(null);
		vi.restoreAllMocks();
	});

	it("re-applying the same showcaseId in add_slot mode refreshes in place (naia/jina/minho)", async () => {
		for (const [name, showcaseId, avatarId] of [
			["나이아", "official-naia-default-avatar", "av-def-naia"],
			["지나", "official-jina-anime-avatar", "av-def-jina-anime"],
			["민호", "official-minho-anime-avatar", "av-def-minho-anime"],
		] as Array<[string, string, string]>) {
			localStorage.clear();
			resetUiPreferencesForTests();

			const first = await queueStudioCard(name, {
				apply_mode: "add_slot",
				showcase_id: showcaseId,
				theme_id: `thm-${showcaseId}`,
				avatar_id: avatarId,
			});
			expect(first).toMatchObject({ handled: true, ok: true });
			const cards1 = readCharacterLibrary(
				loadConfig()?.uiPreferences?.b2cCardLibrary,
			);
			const themes1 = readCharacterThemes(
				loadConfig()?.uiPreferences?.b2cNvaThemes,
			);
			expect(cards1).toHaveLength(1);
			expect(themes1).toHaveLength(1);

			const second = await queueStudioCard(name, {
				apply_mode: "add_slot",
				showcase_id: showcaseId,
				theme_id: `thm-${showcaseId}`,
				avatar_id: avatarId,
			});
			expect(second).toMatchObject({ handled: true, ok: true });
			const cards2 = readCharacterLibrary(
				loadConfig()?.uiPreferences?.b2cCardLibrary,
			);
			const themes2 = readCharacterThemes(
				loadConfig()?.uiPreferences?.b2cNvaThemes,
			);
			expect(cards2).toHaveLength(1);
			expect(themes2).toHaveLength(1);
			expect(cards2[0]?.id).toBe(cards1[0]?.id);
			expect(cards2[0]?.showcaseId).toBe(showcaseId);
			expect(themes2[0]?.id).toBe(themes1[0]?.id);
		}
	});

	it("matches without showcaseId via assetId or normalized name (no duplicate slot/theme)", async () => {
		await queueStudioCard("지나", {
			apply_mode: "add_slot",
			theme_id: "thm-jina-solo",
			asset_id: "asset-jina-1",
			avatar_id: "av-def-jina",
		});
		// Same asset, edited display name: refresh in place.
		await queueStudioCard("지나 리뉴얼", {
			apply_mode: "add_slot",
			theme_id: "thm-jina-solo",
			asset_id: "asset-jina-1",
			avatar_id: "av-def-jina",
		});
		let cards = readCharacterLibrary(
			loadConfig()?.uiPreferences?.b2cCardLibrary,
		);
		let themes = readCharacterThemes(
			loadConfig()?.uiPreferences?.b2cNvaThemes,
		);
		expect(cards).toHaveLength(1);
		expect(themes).toHaveLength(1);
		expect(cards[0]?.name).toBe("지나 리뉴얼");

		// Same normalized name with different spacing/case, no asset hint.
		localStorage.clear();
		resetUiPreferencesForTests();
		await queueStudioCard("Jina", {
			apply_mode: "add_slot",
			avatar_id: "av-def-jina",
		});
		await queueStudioCard("  jina  ", {
			apply_mode: "add_slot",
			avatar_id: "av-def-jina",
		});
		cards = readCharacterLibrary(loadConfig()?.uiPreferences?.b2cCardLibrary);
		expect(cards).toHaveLength(1);
	});

	it("reuses the existing slot for a bare avatar re-apply with the same nvaModel", async () => {
		await queueStudioCard("나의 아바타", {
			avatar_id: "av-def-jina",
		});
		const cards1 = readCharacterLibrary(
			loadConfig()?.uiPreferences?.b2cCardLibrary,
		);
		expect(cards1).toHaveLength(1);
		expect(cards1[0]?.nvaModel).toBe("jina");

		await queueStudioCard("나의 아바타 수정", {
			avatar_id: "av-def-jina",
		});
		const cards2 = readCharacterLibrary(
			loadConfig()?.uiPreferences?.b2cCardLibrary,
		);
		expect(cards2).toHaveLength(1);
		expect(cards2[0]?.id).toBe(cards1[0]?.id);
		expect(cards2[0]?.nvaModel).toBe("jina");
	});

	it("separates two themes and the same-named source avatar across re-apply", async () => {
		for (const id of ["lesson", "evening", null, "lesson", null]) {
			const res = await queueStudioCard("지나", {
				avatar_id: "av-def-jina",
				...(id ? { theme_id: id, apply_mode: "add_slot" } : { asset_id: "av-def-jina" }),
			});
			expect(res).toMatchObject({ handled: true, ok: true });
		}
		const prefs = loadConfig()?.uiPreferences;
		const cards = readCharacterLibrary(prefs?.b2cCardLibrary);
		expect(cards).toHaveLength(3);
		expect(cards.map(c => c.themeId ?? "avatar").sort()).toEqual(["avatar", "evening", "lesson"]);
		expect(readCharacterThemes(prefs?.b2cNvaThemes)).toHaveLength(2);
		expect(cards.find(c => c.id === prefs?.b2cActiveCardId)?.assetId).toBe("av-def-jina");
	});

	it("does not let add_slot without theme_id overwrite an explicit theme slot sharing the same avatar", async () => {
		await queueStudioCard("지나", {
			apply_mode: "add_slot",
			theme_id: "lesson",
			avatar_id: "av-def-jina",
			asset_id: "av-def-jina",
			background_video: "naia-autumn-office-live.mp4",
		});
		await queueStudioCard("지나", {
			apply_mode: "add_slot",
			avatar_id: "av-def-jina",
			asset_id: "av-def-jina",
		});
		const prefs = loadConfig()?.uiPreferences;
		const cards = readCharacterLibrary(prefs?.b2cCardLibrary);
		expect(cards).toHaveLength(2);
		expect(cards.find((c) => c.themeId === "lesson")?.name).toBe("지나");
		expect(readCharacterThemes(prefs?.b2cNvaThemes).find((t) => t.id === "lesson")?.backgroundVideo).toBe(
			"naia-autumn-office-live.mp4",
		);
	});

	it("preserves a theme's changed background on re-apply without background override", async () => {
		await queueStudioCard("지나", {
			apply_mode: "add_slot",
			theme_id: "lesson",
			avatar_id: "av-def-jina",
			background_video: "naia-autumn-office-live.mp4",
		});
		// Simulate user switching this theme's saved background inside the shell
		const cfg = loadConfig()!;
		const themes = readCharacterThemes(cfg.uiPreferences?.b2cNvaThemes).map((t) =>
			t.id === "lesson" ? { ...t, backgroundVideo: "naia-sky-garden-live.mp4" } : t,
		);
		localStorage.setItem(
			"naia-config",
			JSON.stringify({
				...cfg,
				backgroundVideo: "naia-sky-garden-live.mp4",
				uiPreferences: { ...cfg.uiPreferences, b2cNvaThemes: themes },
			}),
		);
		await queueStudioCard("지나", {
			apply_mode: "add_slot",
			theme_id: "lesson",
			avatar_id: "av-def-jina",
		});
		const after = loadConfig()!;
		expect(after.backgroundVideo).toBe("naia-sky-garden-live.mp4");
		expect(
			readCharacterThemes(after.uiPreferences?.b2cNvaThemes).find((t) => t.id === "lesson")?.backgroundVideo,
		).toBe("naia-sky-garden-live.mp4");
	});

	it("keeps distinct characters (jina vs minho) in separate slots", async () => {
		await queueStudioCard("지나", {
			apply_mode: "add_slot",
			showcase_id: "official-jina-anime-avatar",
			theme_id: "thm-official-jina",
			avatar_id: "av-def-jina-anime",
		});
		await queueStudioCard("민호", {
			apply_mode: "add_slot",
			showcase_id: "official-minho-anime-avatar",
			theme_id: "thm-official-minho",
			avatar_id: "av-def-minho-anime",
		});
		const cards = readCharacterLibrary(
			loadConfig()?.uiPreferences?.b2cCardLibrary,
		);
		const themes = readCharacterThemes(
			loadConfig()?.uiPreferences?.b2cNvaThemes,
		);
		expect(cards).toHaveLength(2);
		expect(themes).toHaveLength(2);
		expect(new Set(cards.map((c) => c.id)).size).toBe(2);
		expect(new Set(themes.map((t) => t.id)).size).toBe(2);
	});
});
