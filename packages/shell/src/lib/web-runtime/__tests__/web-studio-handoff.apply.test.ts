// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useAvatarStore } from "../../../stores/avatar";
import * as adkStore from "../../adk-store";
import {
	readCharacterLibrary,
	readCharacterThemes,
} from "../../character-theme";
import { type AppConfig, loadConfig, saveConfig } from "../../config";
import {
	getUiPreferencesSnapshot,
	hydrateUiPreferences,
	resetUiPreferencesForTests,
} from "../../ui-preferences";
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

function makeStudioCard(
	name: string,
	naiaStudio: Record<string, unknown>,
	extra?: { scenario?: string; first_mes?: string },
) {
	return {
		spec: "chara_card_v2",
		spec_version: "2.0",
		data: {
			name,
			description: `${name} description`,
			personality: "Warm and attentive",
			scenario: extra?.scenario ?? "Evening cafe",
			first_mes: extra?.first_mes ?? "Hello there!",
			extensions: { naia_studio: naiaStudio },
		},
	};
}

describe("Studio -> Web Shell handoff apply fixes (1A/1B/1C)", () => {
	beforeEach(() => {
		localStorage.clear();
		sessionStorage.clear();
		resetUiPreferencesForTests();
		setWebAssetsModeForTests(true);
		useAvatarStore.getState().setSceneBackgrounds([]);
		useAvatarStore.getState().setActiveSceneId("");
	});

	afterEach(() => {
		resetUiPreferencesForTests();
		setWebAssetsModeForTests(null);
		vi.restoreAllMocks();
	});

	it("1A: App.tsx awaits hydrateUiPreferences before setConfigHydrated(true) in both boot paths", () => {
		const appSource = readFileSync(
			resolve(__dirname, "../../../App.tsx"),
			"utf8",
		);
		const persistHydrateRe =
			/await hydrateUiPreferences\((?:null|uiConfig),\s*\{\s*adkPath,\s*canPersist:\s*true,\s*\}\);/g;
		const matches = [...appSource.matchAll(persistHydrateRe)];
		expect(matches.length).toBe(2);

		for (const match of matches) {
			const idx = match.index ?? -1;
			expect(idx).toBeGreaterThan(0);
			const beforeWindow = appSource.slice(Math.max(0, idx - 600), idx);
			const afterWindow = appSource.slice(idx, idx + 260);
			expect(beforeWindow).not.toContain("setConfigHydrated(true);");
			expect(afterWindow).toContain("setConfigHydrated(true);");
			// Single-ADK-root (§2.3): a stale FS-generation guard must sit
			// between hydration and setConfigHydrated so an older OPFS
			// microtask cannot mark a newer bridge state hydrated.
			const gap = afterWindow.slice(
				0,
				afterWindow.indexOf("setConfigHydrated(true);"),
			);
			expect(gap).toContain("fsGenerationRef.current !== genAtRead");
		}
	});

	it("1A: persists b2cCardLibrary, b2cActiveCardId, and b2cNvaThemes via patchUiPreferences / writeNaiaUiConfig and survives reload", async () => {
		let persistedUiConfig: Record<string, unknown> | null = {
			uiPreferences: { chatMode: "app" },
		};
		const writeUiSpy = vi
			.spyOn(adkStore, "writeNaiaUiConfig")
			.mockImplementation(async (patch) => {
				persistedUiConfig = {
					...(persistedUiConfig ?? {}),
					...patch,
				};
				return true;
			});
		vi.spyOn(adkStore, "writeNaiaConfig").mockResolvedValue();

		// Simulate App.tsx boot hydration completing before consumePendingStudioCharacterCard runs
		saveConfig({
			provider: "webllm",
			model: "test-model",
			apiKey: "",
			backgroundVideo: "naia-autumn-office-live.mp4",
			uiPreferences: { chatMode: "app" },
		} as AppConfig);
		await hydrateUiPreferences(persistedUiConfig, {
			adkPath: "opfs://naia-adk",
			canPersist: true,
		});

		const card = makeStudioCard("세라", {
			apply_mode: "add_slot",
			theme_id: "thm-sera",
			avatar_id: "av-def-jina",
			voice_id: "tpl-jina",
		});
		localStorage.setItem(
			STUDIO_PENDING_CHARACTER_STORAGE_KEY,
			JSON.stringify(card),
		);

		const res = await consumePendingStudioCharacterCard({
			location: {
				pathname: "/app",
				search: "",
				hash: "",
				origin: "https://www.naia.land",
			},
		});
		expect(res).toMatchObject({
			handled: true,
			ok: true,
			characterName: "세라",
			themeId: "thm-sera",
			applyMode: "add_slot",
		});

		// In-memory ui-preferences snapshot is updated immediately
		const liveSnapshot = getUiPreferencesSnapshot();
		expect(liveSnapshot.chatMode).toBe("app");
		const liveCards = readCharacterLibrary(liveSnapshot.b2cCardLibrary);
		const liveThemes = readCharacterThemes(liveSnapshot.b2cNvaThemes);
		expect(liveCards).toHaveLength(1);
		expect(liveSnapshot.b2cActiveCardId).toBe(liveCards[0]?.id);
		expect(liveThemes).toHaveLength(1);
		expect(liveThemes[0]?.id).toBe("thm-sera");

		// writeNaiaUiConfig received the updated uiPreferences
		expect(writeUiSpy).toHaveBeenCalledWith(
			expect.objectContaining({
				uiPreferences: expect.objectContaining({
					chatMode: "app",
					b2cActiveCardId: liveCards[0]?.id,
					b2cCardLibrary: liveCards,
					b2cNvaThemes: liveThemes,
				}),
			}),
			"opfs://naia-adk",
		);

		// Simulate hard page reload: reset in-memory state and re-hydrate from persisted ui-config.json
		resetUiPreferencesForTests();
		await hydrateUiPreferences(persistedUiConfig, {
			adkPath: "opfs://naia-adk",
			canPersist: true,
		});
		const reloadedSnapshot = getUiPreferencesSnapshot();
		const reloadedCards = readCharacterLibrary(reloadedSnapshot.b2cCardLibrary);
		const reloadedThemes = readCharacterThemes(reloadedSnapshot.b2cNvaThemes);
		expect(reloadedCards).toHaveLength(1);
		expect(reloadedCards[0]?.name).toBe("세라");
		expect(reloadedSnapshot.b2cActiveCardId).toBe(reloadedCards[0]?.id);
		expect(reloadedThemes).toHaveLength(1);
		expect(reloadedThemes[0]?.nvaModel).toBe("jina");
	});

	it("1B: maps av-def-jina, av-def-minho, and all official default Studio avatar aliases cleanly", () => {
		const cases: Array<[string, string]> = [
			["av-def-naia", "naia"],
			["av-def-naia-original", "naia"],
			["av-def-naia-anime", "naia"],
			["av-def-jina", "jina"],
			["av-def-jina-original", "jina"],
			["av-def-jina-anime", "jina-anime"],
			["av-def-minho", "minho"],
			["av-def-minho-original", "minho"],
			["av-def-minho-anime", "minho-anime"],
			["naia", "naia"],
			["jina", "jina"],
			["minho", "minho"],
		];

		for (const [avatarId, expectedModel] of cases) {
			const hint = extractStudioCardExtensions(
				{
					specVersion: "v2",
					sourceFormat: "json",
					name: "Test",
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
					rawJson: makeStudioCard("Test", { avatar_id: avatarId }),
				},
				"https://www.naia.land",
			);
			expect(hint.nvaModel, `alias ${avatarId}`).toBe(expectedModel);
		}
	});

	it("1B: resolves same-origin relative nva_url with credentials: include and sets both config.nvaModel and theme.nvaModel", async () => {
		vi.spyOn(adkStore, "writeNaiaConfig").mockResolvedValue();
		vi.spyOn(
			webSettingsAssets,
			"isWebSettingsAssetImportSupported",
		).mockReturnValue(true);
		const importSpy = vi
			.spyOn(webSettingsAssets, "importWebSettingsAsset")
			.mockResolvedValue(
				"opfs://naia-adk/naia-settings/nva-files/thm-custom-nva.nva",
			);
		const mockFetch = vi.fn().mockResolvedValue(
			new Response(new Uint8Array([0x50, 0x4b, 0x03, 0x04]), {
				status: 200,
			}),
		);

		const card = makeStudioCard("아리아", {
			apply_mode: "add_slot",
			theme_id: "thm-custom-nva",
			nva_url: "/api/studio/avatars/av_42/download?inline=1",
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

		expect(res).toMatchObject({
			handled: true,
			ok: true,
			characterName: "아리아",
			themeId: "thm-custom-nva",
		});
		expect(mockFetch).toHaveBeenCalledWith(
			"https://www.naia.land/api/studio/avatars/av_42/download?inline=1",
			{ credentials: "include" },
		);
		expect(importSpy).toHaveBeenCalledWith("nva-files", expect.any(File));

		const cfg = loadConfig();
		expect(cfg?.nvaModel).toBe("thm-custom-nva.nva");
		expect(cfg?.avatarProvider).toBe("naia-video-avatar");
		const themes = readCharacterThemes(cfg?.uiPreferences?.b2cNvaThemes);
		expect(themes[0]?.nvaModel).toBe("thm-custom-nva.nva");
	});

	it("1C: caches non-bundled same-origin image backdrop (/studio/backdrops/evening-cafe.webp), replaces naia-autumn-office-live.mp4, and clears stale backgroundImage", async () => {
		vi.spyOn(adkStore, "writeNaiaConfig").mockResolvedValue();
		vi.spyOn(
			webSettingsAssets,
			"isWebSettingsAssetImportSupported",
		).mockReturnValue(true);

		const importedFiles: File[] = [];
		vi.spyOn(webSettingsAssets, "importWebSettingsAsset").mockImplementation(
			async (_kind, file) => {
				importedFiles.push(file);
				return `opfs://naia-adk/naia-settings/background/${file.name}`;
			},
		);

		const mockFetch = vi.fn().mockResolvedValue(
			new Response(new Uint8Array([0x52, 0x49, 0x46, 0x46]), {
				status: 200,
				headers: { "content-type": "image/webp" },
			}),
		);

		// Pre-existing config is stuck on the default autumn video + a stale backgroundImage
		saveConfig({
			provider: "webllm",
			model: "test-model",
			apiKey: "",
			backgroundVideo: "naia-autumn-office-live.mp4",
			backgroundImage: "/backgrounds/stale.webp",
		} as AppConfig);

		// Studio sends a non-shell-bundled backdrop (even if Studio marked bundled: true)
		const card = makeStudioCard("유나", {
			apply_mode: "add_slot",
			theme_id: "thm-cafe",
			avatar_id: "av-def-minho",
			backgrounds: [
				{
					id: "evening-cafe.webp",
					label: "Evening Cafe",
					url: "/studio/backdrops/evening-cafe.webp",
					bundled: true,
					mediaType: "image",
					isDefault: true,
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

		expect(res).toMatchObject({
			handled: true,
			ok: true,
			characterName: "유나",
			themeId: "thm-cafe",
		});
		expect(mockFetch).toHaveBeenCalledWith(
			"https://www.naia.land/studio/backdrops/evening-cafe.webp",
			{ credentials: "include" },
		);
		expect(importedFiles).toHaveLength(1);
		expect(importedFiles[0]?.name).toBe("thm-cafe__evening-cafe-webp.webp");
		expect(importedFiles[0]?.type).toBe("image/webp");

		const cfg = loadConfig();
		expect(cfg?.nvaModel).toBe("minho");
		// Replaces naia-autumn-office-live.mp4 with the cached OPFS .webp path
		expect(cfg?.backgroundVideo).toBe(
			"opfs://naia-adk/naia-settings/background/thm-cafe__evening-cafe-webp.webp",
		);
		expect(cfg?.backgroundImage).toBeUndefined();
		expect(
			webSettingsAssets.getWebBackgroundMediaType(cfg?.backgroundVideo ?? ""),
		).toBe("image");

		const themes = readCharacterThemes(cfg?.uiPreferences?.b2cNvaThemes);
		expect(themes[0]?.backgroundVideo).toBe(
			"opfs://naia-adk/naia-settings/background/thm-cafe__evening-cafe-webp.webp",
		);
		expect(themes[0]?.backgrounds?.[0]?.file).toBe(
			"opfs://naia-adk/naia-settings/background/thm-cafe__evening-cafe-webp.webp",
		);

		// Live avatar store scene list also updated
		expect(useAvatarStore.getState().sceneBackgrounds).toHaveLength(1);
		expect(useAvatarStore.getState().sceneBackgrounds[0]?.file).toBe(
			"opfs://naia-adk/naia-settings/background/thm-cafe__evening-cafe-webp.webp",
		);
	});

	it("1C: supports extensionless /api/studio/backdrops/... via content-type and legacy relative background_video URLs", async () => {
		vi.spyOn(adkStore, "writeNaiaConfig").mockResolvedValue();
		vi.spyOn(
			webSettingsAssets,
			"isWebSettingsAssetImportSupported",
		).mockReturnValue(true);

		const importedFiles: File[] = [];
		vi.spyOn(webSettingsAssets, "importWebSettingsAsset").mockImplementation(
			async (_kind, file) => {
				importedFiles.push(file);
				return `opfs://naia-adk/naia-settings/background/${file.name}`;
			},
		);

		const mockFetch = vi.fn().mockResolvedValue(
			new Response(new Uint8Array([0x89, 0x50, 0x4e, 0x47]), {
				status: 200,
				headers: { "content-type": "image/png; charset=binary" },
			}),
		);

		const card = makeStudioCard("하늘", {
			apply_mode: "add_slot",
			theme_id: "thm-sky",
			background_video: "/api/studio/backdrops/bg_99/download",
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

		expect(res).toMatchObject({ handled: true, ok: true, themeId: "thm-sky" });
		expect(mockFetch).toHaveBeenCalledWith(
			"https://www.naia.land/api/studio/backdrops/bg_99/download?inline=1",
			{ credentials: "include" },
		);
		expect(importedFiles[0]?.name).toBe("thm-sky__bg.png");
		expect(importedFiles[0]?.type).toBe("image/png");
		expect(loadConfig()?.backgroundVideo).toBe(
			"opfs://naia-adk/naia-settings/background/thm-sky__bg.png",
		);
	});
});
