// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useAvatarStore } from "../../../stores/avatar";
import * as adkStore from "../../adk-store";
import * as characterTheme from "../../character-theme";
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
import * as webFs from "../web-fs";
import * as webSettingsAssets from "../web-settings-assets";
import {
	STUDIO_PENDING_CHARACTER_STORAGE_KEY,
	consumePendingStudioCharacterCard,
	extractStudioCardExtensions,
	studioThemePrefix,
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
				const prevPrefs =
					(persistedUiConfig?.uiPreferences as Record<string, unknown>) ?? {};
				const patchPrefs =
					(patch.uiPreferences as Record<string, unknown>) ?? {};
				const mergedPrefs: Record<string, unknown> = { ...prevPrefs };
				for (const [k, v] of Object.entries(patchPrefs)) {
					if (v === undefined) delete mergedPrefs[k];
					else mergedPrefs[k] = v;
				}
				persistedUiConfig = {
					...(persistedUiConfig ?? {}),
					...patch,
					uiPreferences: mergedPrefs,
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

		// writeNaiaUiConfig received only the handoff delta (no untouched chatMode)
		expect(writeUiSpy).toHaveBeenCalledWith(
			expect.objectContaining({
				uiPreferences: expect.objectContaining({
					b2cActiveCardId: liveCards[0]?.id,
					b2cCardLibrary: liveCards,
					b2cNvaThemes: liveThemes,
					b2cCardVoice: expect.objectContaining({
						cardId: liveCards[0]?.id,
						ttsVoice: "naia-voice:tpl-jina",
					}),
				}),
			}),
			"opfs://naia-adk",
			expect.objectContaining({
				assertBeforeCommit: expect.any(Function),
			}),
		);
		const uiPatch = writeUiSpy.mock.calls[0]?.[0]?.uiPreferences as Record<
			string,
			unknown
		>;
		expect(Object.prototype.hasOwnProperty.call(uiPatch, "chatMode")).toBe(
			false,
		);
		expect(
			(persistedUiConfig?.uiPreferences as Record<string, unknown>)?.chatMode,
		).toBe("app");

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
			["av-default-naia", "naia"],
			["av-def-naia-original", "naia"],
			["av-default-naia-original", "naia"],
			["av-def-naia-anime", "naia"],
			["av-default-naia-anime", "naia"],
			["default", "naia"],
			["av-def-jina", "jina"],
			["av-default-jina", "jina"],
			["av-def-jina-original", "jina"],
			["av-default-jina-original", "jina"],
			["av-def-jina-anime", "jina-anime"],
			["av-default-jina-anime", "jina-anime"],
			["av-def-minho", "minho"],
			["av-default-minho", "minho"],
			["av-def-minho-original", "minho"],
			["av-default-minho-original", "minho"],
			["av-def-minho-anime", "minho-anime"],
			["av-default-minho-anime", "minho-anime"],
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
			{ credentials: "include", cache: "no-store" },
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

	it("uses asset_revision for rev cache-busting and OPFS filename, and falls back to the old package on refresh failure", async () => {
		vi.spyOn(adkStore, "writeNaiaConfig").mockResolvedValue();
		vi.spyOn(
			webSettingsAssets,
			"isWebSettingsAssetImportSupported",
		).mockReturnValue(true);

		const importedNames: string[] = [];
		const importSpy = vi
			.spyOn(webSettingsAssets, "importWebSettingsAsset")
			.mockImplementation(async (_kind, file, options) => {
				expect(options).toMatchObject({
					replace: true,
					chooseDestination: expect.any(Function),
				});
				importedNames.push(file.name);
				return `opfs://naia-adk/naia-settings/nva-files/${file.name}`;
			});

		const mockFetch = vi.fn().mockResolvedValueOnce(
			new Response(new Uint8Array([0x50, 0x4b, 0x03, 0x04]), { status: 200 }),
		);

		const makeRevCard = (rev: string) =>
			makeStudioCard("아리아", {
				apply_mode: "add_slot",
				theme_id: "thm-rev",
				avatar_id: "av_42",
				asset_revision: rev,
				nva_url: "/api/studio/avatars/av_42/download?inline=1",
			});

		localStorage.setItem(
			STUDIO_PENDING_CHARACTER_STORAGE_KEY,
			JSON.stringify(makeRevCard("aaaa1111bbbb2222")),
		);
		const first = await consumePendingStudioCharacterCard({
			fetchImpl: mockFetch as unknown as typeof fetch,
			location: {
				pathname: "/app",
				search: "",
				hash: "",
				origin: "https://www.naia.land",
			},
		});
		expect(first).toMatchObject({
			handled: true,
			ok: true,
			nvaModel: "thm-rev__aaaa1111bbbb2222.nva",
		});
		expect(mockFetch).toHaveBeenNthCalledWith(
			1,
			"https://www.naia.land/api/studio/avatars/av_42/download?inline=1&rev=aaaa1111bbbb2222",
			{ credentials: "include", cache: "no-store" },
		);
		expect(importedNames).toEqual(["thm-rev__aaaa1111bbbb2222.nva"]);
		expect(
			readCharacterLibrary(loadConfig()?.uiPreferences?.b2cCardLibrary)[0]
				?.assetRevision,
		).toBe("aaaa1111bbbb2222");

		// Second apply with a new speech SHA fails to download: must preserve the
		// previous working OPFS package instead of falling back to "naia" or a URL.
		mockFetch.mockRejectedValueOnce(new Error("network down"));
		localStorage.setItem(
			STUDIO_PENDING_CHARACTER_STORAGE_KEY,
			JSON.stringify(makeRevCard("cccc3333dddd4444")),
		);
		const failed = await consumePendingStudioCharacterCard({
			fetchImpl: mockFetch as unknown as typeof fetch,
			location: {
				pathname: "/app",
				search: "",
				hash: "",
				origin: "https://www.naia.land",
			},
		});
		expect(failed).toMatchObject({
			handled: true,
			ok: true,
			nvaCacheFailed: true,
			nvaModel: "thm-rev__aaaa1111bbbb2222.nva",
		});
		const afterFail = loadConfig();
		expect(afterFail?.nvaModel).toBe("thm-rev__aaaa1111bbbb2222.nva");
		expect(
			readCharacterThemes(afterFail?.uiPreferences?.b2cNvaThemes)[0]?.nvaModel,
		).toBe("thm-rev__aaaa1111bbbb2222.nva");
		expect(
			readCharacterLibrary(afterFail?.uiPreferences?.b2cCardLibrary)[0]
				?.assetRevision,
		).toBe("aaaa1111bbbb2222");

		// Third apply with the new speech SHA succeeds: fetches with new rev and updates package.
		mockFetch.mockResolvedValueOnce(
			new Response(new Uint8Array([0x50, 0x4b, 0x03, 0x04]), { status: 200 }),
		);
		localStorage.setItem(
			STUDIO_PENDING_CHARACTER_STORAGE_KEY,
			JSON.stringify(makeRevCard("cccc3333dddd4444")),
		);
		const refreshed = await consumePendingStudioCharacterCard({
			fetchImpl: mockFetch as unknown as typeof fetch,
			location: {
				pathname: "/app",
				search: "",
				hash: "",
				origin: "https://www.naia.land",
			},
		});
		expect(refreshed).toMatchObject({
			handled: true,
			ok: true,
			nvaModel: "thm-rev__cccc3333dddd4444.nva",
		});
		expect(mockFetch).toHaveBeenNthCalledWith(
			3,
			"https://www.naia.land/api/studio/avatars/av_42/download?inline=1&rev=cccc3333dddd4444",
			{ credentials: "include", cache: "no-store" },
		);
		expect(importSpy).toHaveBeenCalledTimes(2);
		expect(loadConfig()?.nvaModel).toBe("thm-rev__cccc3333dddd4444.nva");
		expect(
			readCharacterThemes(loadConfig()?.uiPreferences?.b2cNvaThemes)[0]?.nvaModel,
		).toBe("thm-rev__cccc3333dddd4444.nva");
		expect(
			readCharacterLibrary(loadConfig()?.uiPreferences?.b2cCardLibrary)[0]
				?.assetRevision,
		).toBe("cccc3333dddd4444");
	});

	it("produces distinct OPFS prefixes for long IDs sharing 36 chars and unsafe-character IDs", () => {
		const prefixA = studioThemePrefix(
			{ themeId: "studio-theme-collision-prefix-000001A" },
			"Theme",
		);
		const prefixB = studioThemePrefix(
			{ themeId: "studio-theme-collision-prefix-000001B" },
			"Theme",
		);
		expect(prefixA).not.toBe(prefixB);
		expect(prefixA.length).toBeLessThanOrEqual(36);
		expect(prefixB.length).toBeLessThanOrEqual(36);
		expect(prefixA).toBe(
			studioThemePrefix({ themeId: "studio-theme-collision-prefix-000001A" }, "Theme"),
		);

		const unsafeA = studioThemePrefix({ themeId: "card/alpha" }, "Theme");
		const unsafeB = studioThemePrefix({ themeId: "card:alpha" }, "Theme");
		expect(unsafeA).not.toBe(unsafeB);
		expect(unsafeA).toMatch(/^[a-zA-Z0-9_-]{1,36}$/);
		expect(unsafeB).toMatch(/^[a-zA-Z0-9_-]{1,36}$/);
	});

	it("isolates distinct asset_revision values sharing first 12 or 58 chars and preserves legacy cached filename on failed refresh", async () => {
		vi.spyOn(adkStore, "writeNaiaConfig").mockResolvedValue();
		vi.spyOn(
			webSettingsAssets,
			"isWebSettingsAssetImportSupported",
		).mockReturnValue(true);
		const importedNames: string[] = [];
		vi.spyOn(webSettingsAssets, "importWebSettingsAsset").mockImplementation(
			async (_kind, file) => {
				importedNames.push(file.name);
				return `opfs://naia-adk/naia-settings/nva-files/${file.name}`;
			},
		);
		const mockFetch = vi
			.fn()
			.mockResolvedValueOnce(
				new Response(new Uint8Array([0x50, 0x4b, 0x03, 0x04]), { status: 200 }),
			)
			.mockResolvedValueOnce(
				new Response(new Uint8Array([0x50, 0x4b, 0x03, 0x05]), { status: 200 }),
			)
			.mockResolvedValueOnce(
				new Response(new Uint8Array([0x50, 0x4b, 0x03, 0x06]), { status: 200 }),
			)
			.mockResolvedValueOnce(
				new Response(new Uint8Array([0x50, 0x4b, 0x03, 0x07]), { status: 200 }),
			);

		const baseRev58 = "a".repeat(58);
		const revs = [
			"20261220rev0-aaa",
			"20261220rev0-bbb",
			`${baseRev58}111111`,
			`${baseRev58}222222`,
		];
		for (const rev of revs) {
			localStorage.setItem(
				STUDIO_PENDING_CHARACTER_STORAGE_KEY,
				JSON.stringify(
					makeStudioCard("RevISO", {
						apply_mode: "add_slot",
						theme_id: "studio-theme-collision-prefix-000001A",
						asset_revision: rev,
						nva_url: "/api/studio/avatars/av_iso/download?inline=1",
					}),
				),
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
			expect(res.ok).toBe(true);
			expect(res.nvaModel).toMatch(/^[a-zA-Z0-9_-]{1,96}\.nva$/i);
		}
		expect(new Set(importedNames).size).toBe(4);

		// Legacy cached filename already stored in card library stays intact on failed refresh
		saveConfig({
			provider: "nextain",
			model: "gpt-5.6-luna",
			apiKey: "",
			onboardingComplete: true,
			nvaModel: "minho-anime",
			uiPreferences: {
				b2cCardLibrary: [
					{
						version: 1,
						id: "legacy-jina-id",
						name: "지나",
						rawJson: makeStudioCard("지나", {}),
						greeting: "Hello there!",
						sourceName: "jina.json",
						sourceBase64: btoa("legacy-jina"),
						assetId: "av-legacy-jina",
						assetRevision: "aaaa1111bbbb2222",
						nvaUrl: "https://www.naia.land/api/studio/avatars/av-legacy-jina/download?inline=1",
						nvaModel: "thm-rev__aaaa1111bbbb.nva",
					},
				],
				b2cNvaThemes: [],
			},
		} as AppConfig);
		mockFetch.mockRejectedValueOnce(new Error("offline"));
		localStorage.setItem(
			STUDIO_PENDING_CHARACTER_STORAGE_KEY,
			JSON.stringify(
				makeStudioCard("지나", {
					asset_id: "av-legacy-jina",
					asset_revision: "cccc3333dddd4444",
					nva_url: "/api/studio/avatars/av-legacy-jina/download?inline=1",
				}),
			),
		);
		const failedLegacy = await consumePendingStudioCharacterCard({
			fetchImpl: mockFetch as unknown as typeof fetch,
			location: {
				pathname: "/app",
				search: "",
				hash: "",
				origin: "https://www.naia.land",
			},
		});
		expect(failedLegacy).toMatchObject({
			handled: true,
			ok: true,
			nvaCacheFailed: true,
			nvaModel: "thm-rev__aaaa1111bbbb.nva",
		});
		const lib = readCharacterLibrary(loadConfig()?.uiPreferences?.b2cCardLibrary);
		expect(lib).toHaveLength(1);
		expect(lib[0]?.id).toBe("legacy-jina-id");
		expect(lib[0]?.assetRevision).toBe("aaaa1111bbbb2222");
	});

	it("does not treat absolute /api/studio/.../download URLs as playable nvaModel directories", () => {
		const hint = extractStudioCardExtensions(
			{
				specVersion: "v2",
				sourceFormat: "json",
				name: "Custom",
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
				rawJson: makeStudioCard("Custom", {
					nva_url: "https://www.naia.land/api/studio/avatars/av_99/download?inline=1",
				}),
			},
			"https://www.naia.land",
		);
		expect(hint.nvaUrl).toBe(
			"https://www.naia.land/api/studio/avatars/av_99/download?inline=1",
		);
		expect(hint.nvaModel).toBeUndefined();
	});

	it("disambiguates ambiguous (themePrefix, revision) OPFS filenames while preserving unambiguous mappings", async () => {
		vi.spyOn(adkStore, "writeNaiaConfig").mockResolvedValue();
		vi.spyOn(
			webSettingsAssets,
			"isWebSettingsAssetImportSupported",
		).mockReturnValue(true);
		const importedNames: string[] = [];
		vi.spyOn(webSettingsAssets, "importWebSettingsAsset").mockImplementation(
			async (_kind, file) => {
				importedNames.push(file.name);
				return `opfs://naia-adk/naia-settings/nva-files/${file.name}`;
			},
		);
		const mockFetch = vi.fn().mockImplementation(async () =>
			new Response(new Uint8Array([0x50, 0x4b, 0x03, 0x04]), { status: 200 }),
		);

		const cases: Array<{
			name: string;
			theme_id: string;
			asset_revision?: string;
		}> = [
			{ name: "LunaA", theme_id: "luna", asset_revision: "night__v1" },
			{ name: "LunaB", theme_id: "luna__night", asset_revision: "v1" },
			{ name: "LunaBare", theme_id: "luna__v1" },
			{ name: "LunaSplit", theme_id: "luna", asset_revision: "v1" },
			{ name: "LunaTrail", theme_id: "luna_", asset_revision: "v1" },
			{ name: "LunaLead", theme_id: "luna", asset_revision: "_v1" },
		];
		const results: string[] = [];
		for (const c of cases) {
			localStorage.setItem(
				STUDIO_PENDING_CHARACTER_STORAGE_KEY,
				JSON.stringify(
					makeStudioCard(c.name, {
						apply_mode: "add_slot",
						theme_id: c.theme_id,
						...(c.asset_revision ? { asset_revision: c.asset_revision } : {}),
						nva_url: `/api/studio/avatars/${c.name.toLowerCase()}/download?inline=1`,
					}),
				),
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
			expect(res.ok).toBe(true);
			expect(res.nvaModel).toMatch(/^[a-zA-Z0-9_-]{1,96}\.nva$/i);
			results.push(res.nvaModel!);
		}
		// All 6 tuple combinations must yield distinct filenames.
		expect(new Set(results).size).toBe(6);
		// Existing unambiguous mapping `(luna, v1)` stays verbatim.
		expect(results[3]).toBe("luna__v1.nva");
		// Disambiguated names stay deterministic on retry.
		localStorage.setItem(
			STUDIO_PENDING_CHARACTER_STORAGE_KEY,
			JSON.stringify(
				makeStudioCard("LunaA", {
					apply_mode: "add_slot",
					theme_id: "luna",
					asset_revision: "night__v1",
					nva_url: "/api/studio/avatars/lunaa/download?inline=1",
				}),
			),
		);
		const retry = await consumePendingStudioCharacterCard({
			fetchImpl: mockFetch as unknown as typeof fetch,
			location: {
				pathname: "/app",
				search: "",
				hash: "",
				origin: "https://www.naia.land",
			},
		});
		expect(retry.nvaModel).toBe(results[0]);
	});

	it("preserves legacy sanitized card/alpha on failed refresh and never duplicates or steals card-alpha", async () => {
		vi.spyOn(adkStore, "writeNaiaConfig").mockResolvedValue();
		vi.spyOn(
			webSettingsAssets,
			"isWebSettingsAssetImportSupported",
		).mockReturnValue(true);
		const mockFetch = vi.fn().mockResolvedValue(
			new Response("error", { status: 500 }),
		);

		// 1) Legacy baseline saved `card/alpha` as `themeId: "card-alpha"` with cached `card-alpha.nva`.
		const legacySlashRaw = makeStudioCard("LegacySlash", {
			apply_mode: "add_slot",
			theme_id: "card/alpha",
			asset_id: "av-slash",
			asset_revision: "rev-1",
			nva_url: "/api/studio/avatars/av-slash/download?inline=1",
		});
		saveConfig({
			provider: "nextain",
			model: "gpt-5.6-luna",
			apiKey: "",
			onboardingComplete: true,
			nvaModel: "card-alpha.nva",
			uiPreferences: {
				b2cActiveCardId: "legacy-slash-card",
				b2cCardLibrary: [
					{
						version: 1,
						id: "legacy-slash-card",
						name: "LegacySlash",
						rawJson: legacySlashRaw,
						greeting: "Hello there!",
						sourceName: "legacy-slash.json",
						sourceBase64: btoa(JSON.stringify(legacySlashRaw)),
						themeId: "card-alpha",
						assetId: "av-slash",
						assetRevision: "rev-1",
						nvaUrl: "https://www.naia.land/api/studio/avatars/av-slash/download?inline=1",
						nvaModel: "card-alpha.nva",
					},
				],
				b2cNvaThemes: [
					{
						version: 1,
						id: "card-alpha",
						name: "LegacySlash",
						nvaModel: "card-alpha.nva",
						ttsProvider: "nextain",
						ttsVoice: "",
					},
				],
			},
		} as AppConfig);

		localStorage.setItem(
			STUDIO_PENDING_CHARACTER_STORAGE_KEY,
			JSON.stringify(
				makeStudioCard("LegacySlash", {
					apply_mode: "add_slot",
					theme_id: "card/alpha",
					asset_id: "av-slash",
					asset_revision: "rev-2",
					nva_url: "/api/studio/avatars/av-slash/download?inline=1",
				}),
			),
		);
		const failedLegacy = await consumePendingStudioCharacterCard({
			fetchImpl: mockFetch as unknown as typeof fetch,
			location: {
				pathname: "/app",
				search: "",
				hash: "",
				origin: "https://www.naia.land",
			},
		});
		expect(failedLegacy).toMatchObject({
			handled: true,
			ok: true,
			nvaCacheFailed: true,
			themeId: "card-alpha",
			nvaModel: "card-alpha.nva",
		});
		const afterLegacyFail = loadConfig();
		const legLib = readCharacterLibrary(afterLegacyFail?.uiPreferences?.b2cCardLibrary);
		const legThemes = readCharacterThemes(afterLegacyFail?.uiPreferences?.b2cNvaThemes);
		expect(legLib).toHaveLength(1);
		expect(legLib[0]?.id).toBe("legacy-slash-card");
		expect(legLib[0]?.themeId).toBe("card-alpha");
		expect(legLib[0]?.nvaModel).toBe("card-alpha.nva");
		expect(legLib[0]?.assetRevision).toBe("rev-1");
		expect(legThemes).toHaveLength(1);
		expect(legThemes[0]?.id).toBe("card-alpha");
		expect(legThemes[0]?.nvaModel).toBe("card-alpha.nva");
		expect(afterLegacyFail?.nvaModel).toBe("card-alpha.nva");

		// 2) Incoming real `card-alpha` must NOT steal legacy `card/alpha` slot or theme;
		// re-applying `card-alpha` must refresh its own new slot without duplicating.
		vi.spyOn(webSettingsAssets, "importWebSettingsAsset").mockImplementation(
			async (_kind, file) => `opfs://naia-adk/naia-settings/nva-files/${file.name}`,
		);
		mockFetch.mockImplementation(
			async () =>
				new Response(new Uint8Array([0x50, 0x4b, 0x03, 0x04]), { status: 200 }),
		);
		for (let i = 0; i < 2; i++) {
			localStorage.setItem(
				STUDIO_PENDING_CHARACTER_STORAGE_KEY,
				JSON.stringify(
					makeStudioCard("RealHyphen", {
						apply_mode: "add_slot",
						theme_id: "card-alpha",
						asset_id: "av-hyphen",
						asset_revision: `h-rev-${i + 1}`,
						nva_url: "/api/studio/avatars/av-hyphen/download?inline=1",
					}),
				),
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
			expect(res.ok).toBe(true);
		}
		const afterHyphen = loadConfig();
		const libH = readCharacterLibrary(afterHyphen?.uiPreferences?.b2cCardLibrary);
		const themesH = readCharacterThemes(afterHyphen?.uiPreferences?.b2cNvaThemes);
		expect(libH).toHaveLength(2);
		expect(themesH).toHaveLength(2);
		const keptLegacy = libH.find((c) => c.id === "legacy-slash-card");
		const keptLegacyTheme = themesH.find((t) => t.id === "card-alpha");
		const newHyphen = libH.find((c) => c.name === "RealHyphen");
		expect(keptLegacy?.themeId).toBe("card-alpha");
		expect(keptLegacy?.nvaModel).toBe("card-alpha.nva");
		expect(keptLegacyTheme?.name).toBe("LegacySlash");
		expect(keptLegacyTheme?.nvaModel).toBe("card-alpha.nva");
		expect(newHyphen?.themeId).not.toBe("card-alpha");
		expect(newHyphen?.nvaModel).not.toBe("card-alpha.nva");
		expect(newHyphen?.assetRevision).toBe("h-rev-2");

		// 2b) Incoming `card-alpha` WITHOUT asset_revision must NOT overwrite
		// legacy `card/alpha`'s cached `card-alpha.nva` OPFS filename either.
		localStorage.setItem(
			STUDIO_PENDING_CHARACTER_STORAGE_KEY,
			JSON.stringify(
				makeStudioCard("RealHyphenNoRev", {
					apply_mode: "add_slot",
					theme_id: "card-alpha",
					asset_id: "av-hyphen",
					nva_url: "/api/studio/avatars/av-hyphen/download?inline=1",
				}),
			),
		);
		const noRevRes = await consumePendingStudioCharacterCard({
			fetchImpl: mockFetch as unknown as typeof fetch,
			location: {
				pathname: "/app",
				search: "",
				hash: "",
				origin: "https://www.naia.land",
			},
		});
		expect(noRevRes.ok).toBe(true);
		expect(noRevRes.themeId).not.toBe("card-alpha");
		expect(noRevRes.nvaModel).not.toBe("card-alpha.nva");

		// 3) Conflict: existing real `card-alpha` (raw theme_id === "card-alpha") must NOT be
		// stolen by a failing `card/alpha` refresh.
		const realHyphenRaw = makeStudioCard("RealHyphenOnly", {
			apply_mode: "add_slot",
			theme_id: "card-alpha",
			asset_id: "av-hyphen",
			asset_revision: "real-rev-1",
			nva_url: "/api/studio/avatars/av-hyphen/download?inline=1",
		});
		saveConfig({
			provider: "nextain",
			model: "gpt-5.6-luna",
			apiKey: "",
			onboardingComplete: true,
			nvaModel: "card-alpha.nva",
			uiPreferences: {
				b2cActiveCardId: "real-hyphen-card",
				b2cCardLibrary: [
					{
						version: 1,
						id: "real-hyphen-card",
						name: "RealHyphenOnly",
						rawJson: realHyphenRaw,
						greeting: "Hello there!",
						sourceName: "real-hyphen.json",
						sourceBase64: btoa(JSON.stringify(realHyphenRaw)),
						themeId: "card-alpha",
						assetId: "av-hyphen",
						assetRevision: "real-rev-1",
						nvaUrl: "https://www.naia.land/api/studio/avatars/av-hyphen/download?inline=1",
						nvaModel: "card-alpha.nva",
					},
				],
				b2cNvaThemes: [
					{
						version: 1,
						id: "card-alpha",
						name: "RealHyphenOnly",
						nvaModel: "card-alpha.nva",
						ttsProvider: "nextain",
						ttsVoice: "",
					},
				],
			},
		} as AppConfig);
		mockFetch.mockResolvedValueOnce(new Response("error", { status: 500 }));
		localStorage.setItem(
			STUDIO_PENDING_CHARACTER_STORAGE_KEY,
			JSON.stringify(
				makeStudioCard("IncomingSlash", {
					apply_mode: "add_slot",
					theme_id: "card/alpha",
					asset_id: "av-slash",
					asset_revision: "slash-rev-2",
					nva_url: "/api/studio/avatars/av-slash/download?inline=1",
				}),
			),
		);
		const conflictRes = await consumePendingStudioCharacterCard({
			fetchImpl: mockFetch as unknown as typeof fetch,
			location: {
				pathname: "/app",
				search: "",
				hash: "",
				origin: "https://www.naia.land",
			},
		});
		expect(conflictRes.nvaCacheFailed).toBe(true);
		const afterConflict = loadConfig();
		const libC = readCharacterLibrary(afterConflict?.uiPreferences?.b2cCardLibrary);
		const themesC = readCharacterThemes(afterConflict?.uiPreferences?.b2cNvaThemes);
		const realAfter = libC.find((c) => c.id === "real-hyphen-card");
		const realThemeAfter = themesC.find((t) => t.id === "card-alpha");
		const slashAfter = libC.find((c) => c.name === "IncomingSlash");
		expect(realAfter?.themeId).toBe("card-alpha");
		expect(realAfter?.nvaModel).toBe("card-alpha.nva");
		expect(realAfter?.assetRevision).toBe("real-rev-1");
		expect(realThemeAfter?.name).toBe("RealHyphenOnly");
		expect(realThemeAfter?.nvaModel).toBe("card-alpha.nva");
		// Failed download for a new conflicting card must be rejected without
		// adding a broken slot/theme or touching the existing card-alpha owner.
		expect(slashAfter).toBeUndefined();
		expect(libC).toHaveLength(1);
		expect(themesC).toHaveLength(1);
	});

	it("protects bare legacy luna__v1.nva (owned and unowned OPFS) when importing (luna, v1)", async () => {
		vi.spyOn(adkStore, "writeNaiaConfig").mockResolvedValue();
		vi.spyOn(
			webSettingsAssets,
			"isWebSettingsAssetImportSupported",
		).mockReturnValue(true);

		// In-memory virtual OPFS file store to verify exact byte preservation.
		const nvaFiles = new Map<string, Uint8Array>();
		const bgFiles = new Map<string, Uint8Array>();
		const voiceFiles = new Map<string, Uint8Array>();
		const dirFor = (relPath: string) => {
			if (relPath.includes("naia-settings/nva-files")) return nvaFiles;
			if (relPath.includes("naia-settings/background")) return bgFiles;
			if (relPath.includes("naia-settings/voice-ref")) return voiceFiles;
			return null;
		};
		const mockFs: webFs.WebFs = {
			readText: async () => null,
			writeBytes: async (p, data) => {
				const d = dirFor(p);
				const name = p.split("/").pop()!;
				if (d) d.set(name, typeof data === "string" ? new TextEncoder().encode(data) : new Uint8Array(data));
			},
			exists: async (p) => {
				const d = dirFor(p);
				const name = p.split("/").pop()!;
				return Boolean(d && d.has(name));
			},
			ensureDir: async () => {},
			listItems: async (p) => {
				const d = dirFor(p);
				if (!d) return [];
				return [...d.keys()].map((name) => ({ name, kind: "file" as const }));
			},
		};
		vi.spyOn(webFs, "getWebFs").mockReturnValue(mockFs);
		vi.spyOn(webSettingsAssets, "importWebSettingsAsset").mockImplementation(
			async (kind, file) => {
				const bytes = new Uint8Array(await file.arrayBuffer());
				const d = kind === "nva-files" ? nvaFiles : bgFiles;
				d.set(file.name, bytes);
				return `opfs://naia-adk/naia-settings/${kind}/${file.name}`;
			},
		);

		const bytesA = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0xaa, 0xaa]);
		const bytesB = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0xbb, 0xbb, 0xbb]);
		const bytesC = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0xcc, 0xcc, 0xcc, 0xcc]);

		// Seed bare legacy `luna__v1.nva` owned by `LunaBare` (`themeId: "luna__v1"`).
		nvaFiles.set("luna__v1.nva", new Uint8Array(bytesA));
		const bareRaw = makeStudioCard("LunaBare", {
			apply_mode: "add_slot",
			theme_id: "luna__v1",
			asset_id: "a",
			nva_url: "/api/studio/avatars/a/download?inline=1",
		});
		saveConfig({
			provider: "nextain",
			model: "gpt-5.6-luna",
			apiKey: "",
			onboardingComplete: true,
			nvaModel: "luna__v1.nva",
			uiPreferences: {
				b2cActiveCardId: "bare-card",
				b2cCardLibrary: [
					{
						version: 1,
						id: "bare-card",
						name: "LunaBare",
						rawJson: bareRaw,
						greeting: "Hello!",
						sourceName: "bare.json",
						sourceBase64: btoa(JSON.stringify(bareRaw)),
						themeId: "luna__v1",
						assetId: "a",
						nvaUrl: "https://www.naia.land/api/studio/avatars/a/download?inline=1",
						nvaModel: "luna__v1.nva",
					},
				],
				b2cNvaThemes: [
					{
						version: 1,
						id: "luna__v1",
						name: "LunaBare",
						nvaModel: "luna__v1.nva",
						ttsProvider: "nextain",
						ttsVoice: "",
					},
				],
			},
		} as AppConfig);

		const mockFetch = vi.fn().mockImplementation(async () => new Response(bytesB, { status: 200 }));
		localStorage.setItem(
			STUDIO_PENDING_CHARACTER_STORAGE_KEY,
			JSON.stringify(
				makeStudioCard("LunaSplit", {
					apply_mode: "add_slot",
					theme_id: "luna",
					asset_id: "b",
					asset_revision: "v1",
					nva_url: "/api/studio/avatars/b/download?inline=1",
				}),
			),
		);
		const first = await consumePendingStudioCharacterCard({
			fetchImpl: mockFetch as unknown as typeof fetch,
			location: { pathname: "/app", search: "", hash: "", origin: "https://www.naia.land" },
		});
		expect(first.ok).toBe(true);
		expect(first.nvaModel).not.toBe("luna__v1.nva");
		expect(first.nvaModel).toMatch(/^luna__v1___[0-9a-f]{16}\.nva$/);
		expect(nvaFiles.get("luna__v1.nva")).toEqual(bytesA);
		expect(nvaFiles.get(first.nvaModel!)).toEqual(bytesB);

		// Retry of LunaSplit updates deterministically in place without touching luna__v1.nva.
		mockFetch.mockImplementationOnce(async () => new Response(bytesC, { status: 200 }));
		localStorage.setItem(
			STUDIO_PENDING_CHARACTER_STORAGE_KEY,
			JSON.stringify(
				makeStudioCard("LunaSplit", {
					apply_mode: "add_slot",
					theme_id: "luna",
					asset_id: "b",
					asset_revision: "v1",
					nva_url: "/api/studio/avatars/b/download?inline=1",
				}),
			),
		);
		const retry = await consumePendingStudioCharacterCard({
			fetchImpl: mockFetch as unknown as typeof fetch,
			location: { pathname: "/app", search: "", hash: "", origin: "https://www.naia.land" },
		});
		expect(retry.nvaModel).toBe(first.nvaModel);
		expect(nvaFiles.get("luna__v1.nva")).toEqual(bytesA);
		expect(nvaFiles.get(first.nvaModel!)).toEqual(bytesC);

		// Unowned bare OPFS file (no card/theme referencing it) is also preserved.
		nvaFiles.clear();
		bgFiles.clear();
		voiceFiles.clear();
		nvaFiles.set("orphan__v1.nva", new Uint8Array(bytesA));
		bgFiles.set("orphan__bg.png", new Uint8Array(bytesA));
		voiceFiles.set("orphan__voice-ref.wav", new Uint8Array(bytesA));
		saveConfig({
			provider: "nextain",
			model: "gpt-5.6-luna",
			apiKey: "",
			onboardingComplete: true,
			uiPreferences: { b2cCardLibrary: [], b2cNvaThemes: [] },
		} as AppConfig);
		const orphanFetch = vi.fn().mockImplementation(async (url: string) => {
			if (url.includes("/avatars/")) return new Response(bytesB, { status: 200 });
			if (url.includes("/backdrops/")) {
				return new Response(bytesB, { status: 200, headers: { "content-type": "image/png" } });
			}
			return new Response(bytesB, { status: 200 });
		});
		localStorage.setItem(
			STUDIO_PENDING_CHARACTER_STORAGE_KEY,
			JSON.stringify(
				makeStudioCard("OrphanSplit", {
					apply_mode: "add_slot",
					theme_id: "orphan",
					asset_id: "b",
					asset_revision: "v1",
					nva_url: "/api/studio/avatars/b/download?inline=1",
					background_video: "/api/studio/backdrops/bg1/download",
					voice_ref_url: "/api/studio/voices/v1.wav",
				}),
			),
		);
		const orphanRes = await consumePendingStudioCharacterCard({
			fetchImpl: orphanFetch as unknown as typeof fetch,
			location: { pathname: "/app", search: "", hash: "", origin: "https://www.naia.land" },
		});
		expect(orphanRes.ok).toBe(true);
		expect(orphanRes.nvaModel).not.toBe("orphan__v1.nva");
		expect(nvaFiles.get("orphan__v1.nva")).toEqual(bytesA);
		expect(bgFiles.get("orphan__bg.png")).toEqual(bytesA);
		expect(voiceFiles.get("orphan__voice-ref.wav")).toEqual(bytesA);
		expect(nvaFiles.size).toBe(2);
		expect(bgFiles.size).toBe(2);
		expect(voiceFiles.size).toBe(2);
	});

	it("isolates showcase slots sharing a theme_id across imports, refreshes, and failures", async () => {
		vi.spyOn(adkStore, "writeNaiaConfig").mockResolvedValue();
		vi.spyOn(
			webSettingsAssets,
			"isWebSettingsAssetImportSupported",
		).mockReturnValue(true);
		const nvaFiles = new Map<string, Uint8Array>();
		const mockFs: webFs.WebFs = {
			readText: async () => null,
			writeBytes: async () => {},
			exists: async (p) => nvaFiles.has(p.split("/").pop()!),
			ensureDir: async () => {},
			listItems: async () => [...nvaFiles.keys()].map((name) => ({ name, kind: "file" as const })),
		};
		vi.spyOn(webFs, "getWebFs").mockReturnValue(mockFs);
		vi.spyOn(webSettingsAssets, "importWebSettingsAsset").mockImplementation(
			async (_kind, file) => {
				nvaFiles.set(file.name, new Uint8Array(await file.arrayBuffer()));
				return `opfs://naia-adk/naia-settings/nva-files/${file.name}`;
			},
		);

		const bytesA = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0x01]);
		const bytesA2 = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0x01, 0x02]);
		const bytesB = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0x02, 0x02]);
		const bytesC = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0x03, 0x03, 0x03]);
		const payloads: Record<string, { status: number; body: Uint8Array<ArrayBuffer> }> = {
			a: { status: 200, body: bytesA },
			b: { status: 200, body: bytesB },
			c: { status: 200, body: bytesC },
		};
		const mockFetch = vi.fn().mockImplementation(async (url: string) => {
			const id = url.match(/\/avatars\/([^/]+)\/download/)?.[1] ?? "";
			const entry = payloads[id] ?? { status: 500, body: new Uint8Array() };
			return new Response(entry.body, { status: entry.status });
		});

		const run = async (name: string, showcaseId: string, assetId: string) => {
			localStorage.setItem(
				STUDIO_PENDING_CHARACTER_STORAGE_KEY,
				JSON.stringify(
					makeStudioCard(name, {
						apply_mode: "add_slot",
						theme_id: "shared",
						showcase_id: showcaseId,
						asset_id: assetId,
						nva_url: `/api/studio/avatars/${assetId}/download?inline=1`,
					}),
				),
			);
			return consumePendingStudioCharacterCard({
				fetchImpl: mockFetch as unknown as typeof fetch,
				location: { pathname: "/app", search: "", hash: "", origin: "https://www.naia.land" },
			});
		};

		const r1 = await run("First", "show-1", "a");
		const r2 = await run("Second", "show-2", "b");
		const r3 = await run("Third", "show-3", "c");
		expect(new Set([r1.themeId, r2.themeId, r3.themeId]).size).toBe(3);
		expect(new Set([r1.nvaModel, r2.nvaModel, r3.nvaModel]).size).toBe(3);
		expect(nvaFiles.get(r1.nvaModel!)).toEqual(bytesA);
		expect(nvaFiles.get(r2.nvaModel!)).toEqual(bytesB);
		expect(nvaFiles.get(r3.nvaModel!)).toEqual(bytesC);

		// Refreshing show-1 must keep show-1's own themeId/file and leave show-2 & show-3 untouched.
		payloads.a = { status: 200, body: bytesA2 };
		const r1Again = await run("FirstAgain", "show-1", "a");
		expect(r1Again.themeId).toBe(r1.themeId);
		expect(r1Again.nvaModel).toBe(r1.nvaModel);
		expect(nvaFiles.get(r1.nvaModel!)).toEqual(bytesA2);
		expect(nvaFiles.get(r2.nvaModel!)).toEqual(bytesB);
		expect(nvaFiles.get(r3.nvaModel!)).toEqual(bytesC);

		// Refreshing show-2 must keep show-2's own themeId/file and leave show-1 & show-3 untouched.
		const r2Again = await run("SecondAgain", "show-2", "b");
		expect(r2Again.themeId).toBe(r2.themeId);
		expect(r2Again.nvaModel).toBe(r2.nvaModel);
		expect(nvaFiles.get(r1.nvaModel!)).toEqual(bytesA2);
		expect(nvaFiles.get(r2.nvaModel!)).toEqual(bytesB);
		expect(nvaFiles.get(r3.nvaModel!)).toEqual(bytesC);

		// Failed refresh of show-1 preserves everything with zero duplicates or naia fallback.
		payloads.a = { status: 500, body: new Uint8Array() };
		const r1Fail = await run("FirstFail", "show-1", "a");
		expect(r1Fail.nvaCacheFailed).toBe(true);
		expect(r1Fail.themeId).toBe(r1.themeId);
		expect(r1Fail.nvaModel).toBe(r1.nvaModel);
		const cfg = loadConfig();
		const lib = readCharacterLibrary(cfg?.uiPreferences?.b2cCardLibrary);
		const themes = readCharacterThemes(cfg?.uiPreferences?.b2cNvaThemes);
		expect(lib).toHaveLength(3);
		expect(themes).toHaveLength(3);
		expect(nvaFiles.get(r1.nvaModel!)).toEqual(bytesA2);
		expect(nvaFiles.get(r2.nvaModel!)).toEqual(bytesB);
		expect(nvaFiles.get(r3.nvaModel!)).toEqual(bytesC);
	});

	it("allocates deterministic unique themeId before caching when conflict fallback ID is already occupied", async () => {
		vi.spyOn(adkStore, "writeNaiaConfig").mockResolvedValue();
		vi.spyOn(
			webSettingsAssets,
			"isWebSettingsAssetImportSupported",
		).mockReturnValue(true);
		const nvaFiles = new Map<string, Uint8Array>();
		const mockFs: webFs.WebFs = {
			readText: async () => null,
			writeBytes: async () => {},
			exists: async (p) => nvaFiles.has(p.split("/").pop()!),
			ensureDir: async () => {},
			listItems: async () => [...nvaFiles.keys()].map((name) => ({ name, kind: "file" as const })),
		};
		vi.spyOn(webFs, "getWebFs").mockReturnValue(mockFs);
		vi.spyOn(webSettingsAssets, "importWebSettingsAsset").mockImplementation(
			async (_kind, file) => {
				nvaFiles.set(file.name, new Uint8Array(await file.arrayBuffer()));
				return `opfs://naia-adk/naia-settings/nva-files/${file.name}`;
			},
		);

		const bytesA = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0x10]);
		const bytesB = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0x20, 0x20]);
		const bytesC = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0x30, 0x30, 0x30]);

		// Seed legacy `card/alpha` saved as `card-alpha` with `card-alpha.nva` (bytesA).
		nvaFiles.set("card-alpha.nva", new Uint8Array(bytesA));
		const legacySlashRaw = makeStudioCard("LegacySlashAlpha", {
			apply_mode: "add_slot",
			theme_id: "card/alpha",
			asset_id: "av-legacy-slash",
			asset_revision: "rev-1",
			nva_url: "/api/studio/avatars/av-legacy-slash/download?inline=1",
		});
		saveConfig({
			provider: "nextain",
			model: "gpt-5.6-luna",
			apiKey: "",
			onboardingComplete: true,
			nvaModel: "card-alpha.nva",
			uiPreferences: {
				b2cActiveCardId: "legacy-slash",
				b2cCardLibrary: [
					{
						version: 1,
						id: "legacy-slash",
						name: "LegacySlashAlpha",
						rawJson: legacySlashRaw,
						greeting: "Hello!",
						sourceName: "legacy.json",
						sourceBase64: btoa(JSON.stringify(legacySlashRaw)),
						themeId: "card-alpha",
						assetId: "av-legacy-slash",
						assetRevision: "rev-1",
						nvaUrl: "https://www.naia.land/api/studio/avatars/av-legacy-slash/download?inline=1",
						nvaModel: "card-alpha.nva",
					},
				],
				b2cNvaThemes: [
					{
						version: 1,
						id: "card-alpha",
						name: "LegacySlashAlpha",
						nvaModel: "card-alpha.nva",
						ttsProvider: "nextain",
						ttsVoice: "",
					},
				],
			},
		} as AppConfig);

		const payloads: Record<string, { status: number; body: Uint8Array<ArrayBuffer> }> = {
			a: { status: 200, body: bytesA },
			b: { status: 200, body: bytesB },
			c: { status: 200, body: bytesC },
			fail: { status: 500, body: new Uint8Array() },
		};
		const mockFetch = vi.fn().mockImplementation(async (url: string) => {
			const id = url.match(/\/avatars\/([^/]+)\/download/)?.[1] ?? "";
			const entry = payloads[id] ?? { status: 500, body: new Uint8Array() };
			return new Response(entry.body, { status: entry.status });
		});

		const run = async (name: string, themeId: string, assetId: string) => {
			localStorage.setItem(
				STUDIO_PENDING_CHARACTER_STORAGE_KEY,
				JSON.stringify(
					makeStudioCard(name, {
						apply_mode: "add_slot",
						theme_id: themeId,
						asset_id: assetId,
						nva_url: `/api/studio/avatars/${assetId}/download?inline=1`,
					}),
				),
			);
			return consumePendingStudioCharacterCard({
				fetchImpl: mockFetch as unknown as typeof fetch,
				location: { pathname: "/app", search: "", hash: "", origin: "https://www.naia.land" },
			});
		};

		// 1. Literal card occupies the exact attempt-0 conflict fallback ID `card-alpha-d4cffa4e1cc5ffbc`.
		const literal = await run("Literal", "card-alpha-d4cffa4e1cc5ffbc", "a");
		expect(literal.themeId).toBe("card-alpha-d4cffa4e1cc5ffbc");
		expect(literal.nvaModel).toBe("card-alpha-d4cffa4e1cc5ffbc.nva");
		expect(nvaFiles.get("card-alpha.nva")).toEqual(bytesA);
		expect(nvaFiles.get("card-alpha-d4cffa4e1cc5ffbc.nva")).toEqual(bytesA);

		// 2. Incoming `card-alpha` must allocate a 3rd deterministic unique ID BEFORE caching.
		const hyphen = await run("Hyphen", "card-alpha", "b");
		expect(hyphen.themeId).not.toBe("card-alpha");
		expect(hyphen.themeId).not.toBe("card-alpha-d4cffa4e1cc5ffbc");
		expect(hyphen.nvaModel).toBe(`${hyphen.themeId}.nva`);
		expect(nvaFiles.get("card-alpha.nva")).toEqual(bytesA);
		expect(nvaFiles.get("card-alpha-d4cffa4e1cc5ffbc.nva")).toEqual(bytesA);
		expect(nvaFiles.get(hyphen.nvaModel!)).toEqual(bytesB);

		// 3. Failed refresh of `card-alpha` matches Hyphen, preserves its exact ID & archive, no naia fallback.
		const hyphenFail = await run("HyphenRefresh", "card-alpha", "fail");
		expect(hyphenFail.nvaCacheFailed).toBe(true);
		expect(hyphenFail.themeId).toBe(hyphen.themeId);
		expect(hyphenFail.nvaModel).toBe(hyphen.nvaModel);
		const afterFail = loadConfig();
		const libFail = readCharacterLibrary(afterFail?.uiPreferences?.b2cCardLibrary);
		const themesFail = readCharacterThemes(afterFail?.uiPreferences?.b2cNvaThemes);
		expect(libFail).toHaveLength(3);
		expect(themesFail).toHaveLength(3);
		expect(themesFail.every((t) => t.nvaModel !== "naia")).toBe(true);
		expect(nvaFiles.get("card-alpha.nva")).toEqual(bytesA);
		expect(nvaFiles.get("card-alpha-d4cffa4e1cc5ffbc.nva")).toEqual(bytesA);
		expect(nvaFiles.get(hyphen.nvaModel!)).toEqual(bytesB);

		// 4. Successful retry updates only Hyphen's own archive.
		const hyphenOk = await run("HyphenOk", "card-alpha", "c");
		expect(hyphenOk.themeId).toBe(hyphen.themeId);
		expect(hyphenOk.nvaModel).toBe(hyphen.nvaModel);
		expect(nvaFiles.get("card-alpha.nva")).toEqual(bytesA);
		expect(nvaFiles.get("card-alpha-d4cffa4e1cc5ffbc.nva")).toEqual(bytesA);
		expect(nvaFiles.get(hyphen.nvaModel!)).toEqual(bytesC);
	});

	it("protects orphan theme entries and pre-existing shared nvaModel files from overwrite", async () => {
		vi.spyOn(adkStore, "writeNaiaConfig").mockResolvedValue();
		vi.spyOn(
			webSettingsAssets,
			"isWebSettingsAssetImportSupported",
		).mockReturnValue(true);
		const nvaFiles = new Map<string, Uint8Array>();
		const mockFs: webFs.WebFs = {
			readText: async () => null,
			writeBytes: async () => {},
			exists: async (p) => nvaFiles.has(p.split("/").pop()!),
			ensureDir: async () => {},
			listItems: async () => [...nvaFiles.keys()].map((name) => ({ name, kind: "file" as const })),
		};
		vi.spyOn(webFs, "getWebFs").mockReturnValue(mockFs);
		vi.spyOn(webSettingsAssets, "importWebSettingsAsset").mockImplementation(
			async (_kind, file) => {
				nvaFiles.set(file.name, new Uint8Array(await file.arrayBuffer()));
				return `opfs://naia-adk/naia-settings/nva-files/${file.name}`;
			},
		);

		const bytesA = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0x77]);
		const bytesB = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0x88, 0x88]);
		nvaFiles.set("orphan-thm.nva", new Uint8Array(bytesA));
		saveConfig({
			provider: "nextain",
			model: "gpt-5.6-luna",
			apiKey: "",
			onboardingComplete: true,
			uiPreferences: {
				b2cCardLibrary: [],
				b2cNvaThemes: [
					{
						version: 1,
						id: "orphan-thm",
						name: "OrphanTheme",
						nvaModel: "orphan-thm.nva",
						ttsProvider: "nextain",
						ttsVoice: "",
					},
				],
			},
		} as AppConfig);

		const mockFetch = vi.fn().mockImplementation(async () => new Response(bytesB, { status: 200 }));
		localStorage.setItem(
			STUDIO_PENDING_CHARACTER_STORAGE_KEY,
			JSON.stringify(
				makeStudioCard("NewOrphanClaim", {
					apply_mode: "add_slot",
					theme_id: "orphan-thm",
					asset_id: "b",
					nva_url: "/api/studio/avatars/b/download?inline=1",
				}),
			),
		);
		const res = await consumePendingStudioCharacterCard({
			fetchImpl: mockFetch as unknown as typeof fetch,
			location: { pathname: "/app", search: "", hash: "", origin: "https://www.naia.land" },
		});
		expect(res.ok).toBe(true);
		expect(res.themeId).not.toBe("orphan-thm");
		expect(res.nvaModel).not.toBe("orphan-thm.nva");
		expect(nvaFiles.get("orphan-thm.nva")).toEqual(bytesA);
		expect(nvaFiles.get(res.nvaModel!)).toEqual(bytesB);
	});

	it("does not let add_slot without theme_id overwrite an explicit studio-theme-* slot sharing the same asset", async () => {
		vi.spyOn(adkStore, "writeNaiaConfig").mockResolvedValue();
		vi.spyOn(
			webSettingsAssets,
			"isWebSettingsAssetImportSupported",
		).mockReturnValue(true);
		const nvaFiles = new Map<string, Uint8Array>();
		const mockFs: webFs.WebFs = {
			readText: async () => null,
			writeBytes: async () => {},
			exists: async (p) => nvaFiles.has(p.split("/").pop()!),
			ensureDir: async () => {},
			listItems: async () =>
				[...nvaFiles.keys()].map((name) => ({ name, kind: "file" as const })),
		};
		vi.spyOn(webFs, "getWebFs").mockReturnValue(mockFs);
		vi.spyOn(webSettingsAssets, "importWebSettingsAsset").mockImplementation(
			async (_kind, file, options) => {
				const dest = options?.chooseDestination
					? await options.chooseDestination(async (name) => nvaFiles.has(name))
					: file.name;
				nvaFiles.set(dest, new Uint8Array(await file.arrayBuffer()));
				return `opfs://naia-adk/naia-settings/nva-files/${dest}`;
			},
		);

		const bytesA = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0xa1, 0xa2]);
		const bytesB = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0xb1, 0xb2, 0xb3]);
		let currentPayload: Uint8Array<ArrayBuffer> = bytesA;
		const mockFetch = vi.fn().mockImplementation(
			async () => new Response(currentPayload, { status: 200 }),
		);

		// 1. Explicit theme ID that happens to start with "studio-theme-".
		localStorage.setItem(
			STUDIO_PENDING_CHARACTER_STORAGE_KEY,
			JSON.stringify(
				makeStudioCard("Explicit", {
					apply_mode: "add_slot",
					theme_id: "studio-theme-original",
					asset_id: "a",
					nva_url: "/api/studio/avatars/a/download?inline=1",
				}),
			),
		);
		const explicitRes = await consumePendingStudioCharacterCard({
			fetchImpl: mockFetch as unknown as typeof fetch,
			location: {
				pathname: "/app",
				search: "",
				hash: "",
				origin: "https://www.naia.land",
			},
		});
		expect(explicitRes).toMatchObject({
			ok: true,
			themeId: "studio-theme-original",
			nvaModel: "studio-theme-original.nva",
		});

		// 2. add_slot without theme_id sharing asset_id "a" must NOT replace Explicit or its file.
		currentPayload = bytesB;
		localStorage.setItem(
			STUDIO_PENDING_CHARACTER_STORAGE_KEY,
			JSON.stringify(
				makeStudioCard("Standalone", {
					apply_mode: "add_slot",
					asset_id: "a",
					nva_url: "/api/studio/avatars/a/download?inline=1",
				}),
			),
		);
		const standaloneRes = await consumePendingStudioCharacterCard({
			fetchImpl: mockFetch as unknown as typeof fetch,
			location: {
				pathname: "/app",
				search: "",
				hash: "",
				origin: "https://www.naia.land",
			},
		});
		expect(standaloneRes.ok).toBe(true);
		expect(standaloneRes.themeId).not.toBe("studio-theme-original");
		expect(standaloneRes.nvaModel).not.toBe("studio-theme-original.nva");
		expect(nvaFiles.get("studio-theme-original.nva")).toEqual(bytesA);
		expect(nvaFiles.get(standaloneRes.nvaModel!)).toEqual(bytesB);

		const cfg = loadConfig();
		const lib = readCharacterLibrary(cfg?.uiPreferences?.b2cCardLibrary);
		const themes = readCharacterThemes(cfg?.uiPreferences?.b2cNvaThemes);
		expect(lib).toHaveLength(2);
		expect(themes).toHaveLength(2);
		expect(lib.find((c) => c.name === "Explicit")?.nvaModel).toBe(
			"studio-theme-original.nva",
		);
		expect(lib.find((c) => c.name === "Standalone")?.nvaModel).toBe(
			standaloneRes.nvaModel,
		);
	});

	it("does not let an explicit theme_id steal a previously generated theme slot", async () => {
		vi.spyOn(adkStore, "writeNaiaConfig").mockResolvedValue();
		vi.spyOn(
			webSettingsAssets,
			"isWebSettingsAssetImportSupported",
		).mockReturnValue(true);
		const nvaFiles = new Map<string, Uint8Array>();
		const mockFs: webFs.WebFs = {
			readText: async () => null,
			writeBytes: async () => {},
			exists: async (p) => nvaFiles.has(p.split("/").pop()!),
			ensureDir: async () => {},
			listItems: async () =>
				[...nvaFiles.keys()].map((name) => ({ name, kind: "file" as const })),
		};
		vi.spyOn(webFs, "getWebFs").mockReturnValue(mockFs);
		vi.spyOn(webSettingsAssets, "importWebSettingsAsset").mockImplementation(
			async (_kind, file, options) => {
				const dest = options?.chooseDestination
					? await options.chooseDestination(async (name) => nvaFiles.has(name))
					: file.name;
				nvaFiles.set(dest, new Uint8Array(await file.arrayBuffer()));
				return `opfs://naia-adk/naia-settings/nva-files/${dest}`;
			},
		);

		const bytesB = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0xb1, 0xb2]);
		const bytesC = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0xc1, 0xc2, 0xc3]);
		const mockFetch = vi.fn().mockImplementation(async (url: string) => {
			if (url.includes("/avatars/c/")) return new Response(bytesC, { status: 200 });
			return new Response(bytesB, { status: 200 });
		});

		// 1. Card without theme_id generates `studio-theme-studio-<hash>`.
		localStorage.setItem(
			STUDIO_PENDING_CHARACTER_STORAGE_KEY,
			JSON.stringify(
				makeStudioCard("Generated", {
					apply_mode: "add_slot",
					asset_id: "b",
					nva_url: "/api/studio/avatars/b/download?inline=1",
				}),
			),
		);
		const genRes = await consumePendingStudioCharacterCard({
			fetchImpl: mockFetch as unknown as typeof fetch,
			location: {
				pathname: "/app",
				search: "",
				hash: "",
				origin: "https://www.naia.land",
			},
		});
		expect(genRes.ok).toBe(true);
		expect(genRes.themeId).toMatch(/^studio-theme-studio-[0-9a-f]{16}$/);
		const genThemeId = genRes.themeId!;
		const genFile = genRes.nvaModel!;

		// 2. Explicit card using that exact generated ID with a different asset must NOT steal Generated.
		localStorage.setItem(
			STUDIO_PENDING_CHARACTER_STORAGE_KEY,
			JSON.stringify(
				makeStudioCard("Literal", {
					apply_mode: "add_slot",
					theme_id: genThemeId,
					asset_id: "c",
					nva_url: "/api/studio/avatars/c/download?inline=1",
				}),
			),
		);
		const litRes = await consumePendingStudioCharacterCard({
			fetchImpl: mockFetch as unknown as typeof fetch,
			location: {
				pathname: "/app",
				search: "",
				hash: "",
				origin: "https://www.naia.land",
			},
		});
		expect(litRes.ok).toBe(true);
		expect(litRes.themeId).not.toBe(genThemeId);
		expect(loadConfig()?.uiPreferences?.b2cActiveCardId).not.toBe(
			readCharacterLibrary(loadConfig()?.uiPreferences?.b2cCardLibrary).find(
				(c) => c.name === "Generated",
			)?.id,
		);
		expect(nvaFiles.get(genFile)).toEqual(bytesB);
		expect(nvaFiles.get(litRes.nvaModel!)).toEqual(bytesC);

		const lib = readCharacterLibrary(loadConfig()?.uiPreferences?.b2cCardLibrary);
		const themes = readCharacterThemes(loadConfig()?.uiPreferences?.b2cNvaThemes);
		expect(lib).toHaveLength(2);
		expect(themes).toHaveLength(2);
		expect(lib.find((c) => c.name === "Generated")?.themeId).toBe(genThemeId);
		expect(lib.find((c) => c.name === "Generated")?.nvaModel).toBe(genFile);
		expect(lib.find((c) => c.name === "Literal")?.themeId).toBe(litRes.themeId);
		expect(lib.find((c) => c.name === "Literal")?.nvaModel).toBe(litRes.nvaModel);

		// 3. Re-applying Literal refreshes Literal in place without touching Generated.
		localStorage.setItem(
			STUDIO_PENDING_CHARACTER_STORAGE_KEY,
			JSON.stringify(
				makeStudioCard("LiteralRetry", {
					apply_mode: "add_slot",
					theme_id: genThemeId,
					asset_id: "c",
					nva_url: "/api/studio/avatars/c/download?inline=1",
				}),
			),
		);
		const litRetry = await consumePendingStudioCharacterCard({
			fetchImpl: mockFetch as unknown as typeof fetch,
			location: {
				pathname: "/app",
				search: "",
				hash: "",
				origin: "https://www.naia.land",
			},
		});
		expect(litRetry.themeId).toBe(litRes.themeId);
		expect(readCharacterLibrary(loadConfig()?.uiPreferences?.b2cCardLibrary)).toHaveLength(2);
		expect(nvaFiles.get(genFile)).toEqual(bytesB);
	});

	it("preserves files created concurrently during download and serializes simultaneous handoffs", async () => {
		vi.spyOn(adkStore, "writeNaiaConfig").mockResolvedValue();
		vi.spyOn(
			webSettingsAssets,
			"isWebSettingsAssetImportSupported",
		).mockReturnValue(true);
		const nvaFiles = new Map<string, Uint8Array>();
		const mockFs: webFs.WebFs = {
			readText: async () => null,
			writeBytes: async () => {},
			exists: async (p) => nvaFiles.has(p.split("/").pop()!),
			ensureDir: async () => {},
			listItems: async () =>
				[...nvaFiles.keys()].map((name) => ({ name, kind: "file" as const })),
		};
		vi.spyOn(webFs, "getWebFs").mockReturnValue(mockFs);
		vi.spyOn(webSettingsAssets, "importWebSettingsAsset").mockImplementation(
			async (_kind, file, options) => {
				const dest = options?.chooseDestination
					? await options.chooseDestination(async (name) => nvaFiles.has(name))
					: file.name;
				nvaFiles.set(dest, new Uint8Array(await file.arrayBuffer()));
				return `opfs://naia-adk/naia-settings/nva-files/${dest}`;
			},
		);

		const bytesA = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0xaa, 0x01]);
		const bytesB = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0xbb, 0x02, 0x03]);
		const bytesC = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0xcc, 0x04, 0x05, 0x06]);

		// Simulate another tab creating `luna__v1.nva` while fetch is in flight.
		const raceFetch = vi.fn().mockImplementation(async () => {
			nvaFiles.set("luna__v1.nva", new Uint8Array(bytesA));
			return new Response(bytesB, { status: 200 });
		});
		localStorage.setItem(
			STUDIO_PENDING_CHARACTER_STORAGE_KEY,
			JSON.stringify(
				makeStudioCard("LunaSplit", {
					apply_mode: "add_slot",
					theme_id: "luna",
					asset_id: "b",
					asset_revision: "v1",
					nva_url: "/api/studio/avatars/b/download?inline=1",
				}),
			),
		);
		const raceRes = await consumePendingStudioCharacterCard({
			fetchImpl: raceFetch as unknown as typeof fetch,
			location: {
				pathname: "/app",
				search: "",
				hash: "",
				origin: "https://www.naia.land",
			},
		});
		expect(raceRes.ok).toBe(true);
		expect(raceRes.nvaModel).not.toBe("luna__v1.nva");
		expect(nvaFiles.get("luna__v1.nva")).toEqual(bytesA);
		expect(nvaFiles.get(raceRes.nvaModel!)).toEqual(bytesB);

		// Simulate two simultaneous handoffs committing overlapping downloads.
		let releaseFetch!: () => void;
		const fetchGate = new Promise<void>((resolve) => {
			releaseFetch = resolve;
		});
		let seenDownloads = 0;
		const bothFetch = vi.fn().mockImplementation(async (url: string) => {
			seenDownloads++;
			if (seenDownloads === 2) releaseFetch();
			await fetchGate;
			return new Response(
				url.includes("/avatars/c/") ? bytesC : bytesA,
				{ status: 200 },
			);
		});
		const card1 = makeStudioCard("TabOne", {
			apply_mode: "add_slot",
			theme_id: "tab-one",
			asset_id: "a",
			nva_url: "/api/studio/avatars/a/download?inline=1",
		});
		const card2 = makeStudioCard("TabTwo", {
			apply_mode: "add_slot",
			theme_id: "tab-two",
			asset_id: "c",
			nva_url: "/api/studio/avatars/c/download?inline=1",
		});
		const [res1, res2] = await Promise.all([
			consumePendingStudioCharacterCard({
				fetchImpl: bothFetch as unknown as typeof fetch,
				location: {
					pathname: "/app",
					search: `?character=${encodeURIComponent(btoa(JSON.stringify(card1)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, ""))}`,
					hash: "",
					origin: "https://www.naia.land",
				},
			}),
			consumePendingStudioCharacterCard({
				fetchImpl: bothFetch as unknown as typeof fetch,
				location: {
					pathname: "/app",
					search: `?character=${encodeURIComponent(btoa(JSON.stringify(card2)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, ""))}`,
					hash: "",
					origin: "https://www.naia.land",
				},
			}),
		]);
		expect(res1.ok).toBe(true);
		expect(res2.ok).toBe(true);
		const lib = readCharacterLibrary(loadConfig()?.uiPreferences?.b2cCardLibrary);
		const themes = readCharacterThemes(loadConfig()?.uiPreferences?.b2cNvaThemes);
		expect(lib.some((c) => c.name === "TabOne")).toBe(true);
		expect(lib.some((c) => c.name === "TabTwo")).toBe(true);
		expect(themes.some((t) => t.id === "tab-one")).toBe(true);
		expect(themes.some((t) => t.id === "tab-two")).toBe(true);
		expect(nvaFiles.get(res1.nvaModel!)).toEqual(bytesA);
		expect(nvaFiles.get(res2.nvaModel!)).toEqual(bytesC);
	});

	it("does not reclaim an unowned studio-theme-* entry matching by name and model", async () => {
		vi.spyOn(adkStore, "writeNaiaConfig").mockResolvedValue();
		saveConfig({
			provider: "nextain",
			model: "gpt-5.6-luna",
			apiKey: "",
			onboardingComplete: true,
			avatarProvider: "naia-video-avatar",
			uiPreferences: {
				b2cCardLibrary: [],
				b2cNvaThemes: [
					{
						version: 1,
						id: "studio-theme-old",
						name: "Orphan",
						nvaModel: "naia",
						ttsProvider: "nextain",
						ttsVoice: "preserve-me",
					},
				],
			},
		} as AppConfig);

		localStorage.setItem(
			STUDIO_PENDING_CHARACTER_STORAGE_KEY,
			JSON.stringify(
				makeStudioCard("Orphan", {
					apply_mode: "add_slot",
					nva_model: "naia",
				}),
			),
		);
		const res = await consumePendingStudioCharacterCard({
			location: {
				pathname: "/app",
				search: "",
				hash: "",
				origin: "https://www.naia.land",
			},
		});
		expect(res.ok).toBe(true);
		expect(res.themeId).not.toBe("studio-theme-old");

		const cfg = loadConfig();
		const themes = readCharacterThemes(cfg?.uiPreferences?.b2cNvaThemes);
		expect(themes).toHaveLength(2);
		expect(themes.find((t) => t.id === "studio-theme-old")?.ttsVoice).toBe(
			"preserve-me",
		);
		expect(themes.find((t) => t.id === res.themeId)?.name).toBe("Orphan");
	});

	it("passes committed nextConfig (not a clobbered localStorage read) to writeNaiaConfig", async () => {
		const seedCfg = {
			provider: "nextain",
			model: "gpt-5.6-luna",
			apiKey: "",
			onboardingComplete: true,
			avatarProvider: "naia-video-avatar",
			uiPreferences: {
				b2cCardLibrary: [],
				b2cNvaThemes: [],
			},
		} as AppConfig;
		saveConfig(seedCfg);
		await hydrateUiPreferences(
			{ uiPreferences: { b2cCardLibrary: [], b2cNvaThemes: [] } },
			{ adkPath: "opfs://naia-adk", canPersist: true },
		);

		vi.spyOn(adkStore, "writeNaiaUiConfig").mockImplementation(async () => {
			// Simulate another tab clobbering localStorage between patchUiPreferences
			// and writeNaiaConfig inside the same handoff.
			saveConfig({
				...seedCfg,
				uiPreferences: { b2cCardLibrary: [], b2cNvaThemes: [] },
			});
			return true;
		});
		const writeCfgSpy = vi
			.spyOn(adkStore, "writeNaiaConfig")
			.mockResolvedValue();

		localStorage.setItem(
			STUDIO_PENDING_CHARACTER_STORAGE_KEY,
			JSON.stringify(
				makeStudioCard("TabLunaSplit", {
					apply_mode: "add_slot",
					theme_id: "luna",
					nva_model: "naia",
				}),
			),
		);
		const res = await consumePendingStudioCharacterCard({
			location: {
				pathname: "/app",
				search: "",
				hash: "",
				origin: "https://www.naia.land",
			},
		});
		expect(res.ok).toBe(true);
		expect(writeCfgSpy).toHaveBeenCalledTimes(1);
		const committed = writeCfgSpy.mock.calls[0]?.[0] as unknown as AppConfig;
		const committedCards = readCharacterLibrary(
			committed?.uiPreferences?.b2cCardLibrary,
		);
		expect(committedCards.map((c) => c.name)).toContain("TabLunaSplit");
	});

	it("preserves concurrent workspaceRailCollapsed updates made while asset import is paused", async () => {
		let diskUi: Record<string, unknown> = {
			avatarProvider: "naia-video-avatar",
			uiPreferences: {
				workspaceRailCollapsed: false,
				chatMode: "workspace",
				unknownField: { keep: "yes" },
				b2cCardLibrary: [],
				b2cNvaThemes: [],
			},
		};
		const seedCfg = {
			provider: "nextain",
			model: "gpt-5.6-luna",
			apiKey: "",
			onboardingComplete: true,
			avatarProvider: "naia-video-avatar",
			uiPreferences: { ...(diskUi.uiPreferences as Record<string, unknown>) },
		} as AppConfig;
		saveConfig(seedCfg);
		await hydrateUiPreferences(diskUi, {
			adkPath: "opfs://naia-adk",
			canPersist: true,
		});

		vi.spyOn(webSettingsAssets, "isWebSettingsAssetImportSupported").mockReturnValue(true);
		vi.spyOn(adkStore, "getAdkPath").mockReturnValue("opfs://naia-adk");
		const readUiSpy = vi
			.spyOn(adkStore, "readNaiaUiConfig")
			.mockImplementation(async () => {
				// Capture stale pre-toggle snapshot, then simulate another tab updating
				// workspaceRailCollapsed in both OPFS and localStorage before commit.
				const stale = structuredClone(diskUi);
				const updatedPrefs = {
					...(diskUi.uiPreferences as Record<string, unknown>),
					workspaceRailCollapsed: true,
				};
				diskUi = { ...diskUi, uiPreferences: updatedPrefs };
				saveConfig({ ...seedCfg, uiPreferences: updatedPrefs });
				return stale;
			});

		const writeUiSpy = vi
			.spyOn(adkStore, "writeNaiaUiConfig")
			.mockImplementation(async (patch) => {
				const mergedPrefs: Record<string, unknown> = {
					...(diskUi.uiPreferences as Record<string, unknown>),
				};
				for (const [k, v] of Object.entries(
					(patch.uiPreferences as Record<string, unknown>) ?? {},
				)) {
					if (v === undefined) delete mergedPrefs[k];
					else mergedPrefs[k] = v;
				}
				diskUi = { ...diskUi, ...patch, uiPreferences: mergedPrefs };
				return true;
			});
		const writeCfgSpy = vi
			.spyOn(adkStore, "writeNaiaConfig")
			.mockImplementation(async (cfg) => {
				const mergedPrefs: Record<string, unknown> = {
					...(diskUi.uiPreferences as Record<string, unknown>),
				};
				for (const [k, v] of Object.entries(
					(cfg.uiPreferences as Record<string, unknown>) ?? {},
				)) {
					if (v === undefined) delete mergedPrefs[k];
					else mergedPrefs[k] = v;
				}
				diskUi = { ...diskUi, uiPreferences: mergedPrefs };
			});

		localStorage.setItem(
			STUDIO_PENDING_CHARACTER_STORAGE_KEY,
			JSON.stringify(
				makeStudioCard("TabLunaBare", {
					apply_mode: "add_slot",
					theme_id: "luna__v1",
					nva_model: "naia",
				}),
			),
		);
		const res = await consumePendingStudioCharacterCard({
			location: {
				pathname: "/app",
				search: "",
				hash: "",
				origin: "https://www.naia.land",
			},
		});
		expect(res.ok).toBe(true);
		expect(readUiSpy).toHaveBeenCalledTimes(1);

		const uiDelta = writeUiSpy.mock.calls[0]?.[0]?.uiPreferences as Record<
			string,
			unknown
		>;
		const cfgDelta = writeCfgSpy.mock.calls[0]?.[0]?.uiPreferences as Record<
			string,
			unknown
		>;
		expect(
			Object.prototype.hasOwnProperty.call(uiDelta, "workspaceRailCollapsed"),
		).toBe(false);
		expect(
			Object.prototype.hasOwnProperty.call(cfgDelta, "workspaceRailCollapsed"),
		).toBe(false);
		expect(
			(diskUi.uiPreferences as Record<string, unknown>).workspaceRailCollapsed,
		).toBe(true);
		expect((diskUi.uiPreferences as Record<string, unknown>).unknownField).toEqual({
			keep: "yes",
		});
		expect(loadConfig()?.uiPreferences?.workspaceRailCollapsed).toBe(true);
		expect(getUiPreferencesSnapshot().workspaceRailCollapsed).toBe(true);
	});

	it("aborts handoff commit if active ADK path changed mid-import (no cross-account write)", async () => {
		const seedCfg = {
			provider: "nextain",
			model: "gpt-5.6-luna",
			apiKey: "",
			onboardingComplete: true,
			uiPreferences: { b2cCardLibrary: [], b2cNvaThemes: [] },
		} as AppConfig;
		saveConfig(seedCfg);
		await hydrateUiPreferences(
			{ uiPreferences: { b2cCardLibrary: [], b2cNvaThemes: [] } },
			{ adkPath: "opfs://naia-adk", canPersist: true },
		);

		let currentPath = "opfs://naia-adk";
		vi.spyOn(webSettingsAssets, "isWebSettingsAssetImportSupported").mockReturnValue(true);
		vi.spyOn(adkStore, "getAdkPath").mockImplementation(() => currentPath);
		vi.spyOn(adkStore, "readNaiaUiConfig").mockImplementation(async () => {
			// Simulate switching account/workspace before handoff commit.
			currentPath = "/tmp/other-account-adk";
			return { uiPreferences: { b2cCardLibrary: [], b2cNvaThemes: [] } };
		});
		const writeUiSpy = vi.spyOn(adkStore, "writeNaiaUiConfig");
		const writeCfgSpy = vi.spyOn(adkStore, "writeNaiaConfig");

		localStorage.setItem(
			STUDIO_PENDING_CHARACTER_STORAGE_KEY,
			JSON.stringify(
				makeStudioCard("CrossAccountGuard", {
					apply_mode: "add_slot",
					theme_id: "cross",
					nva_model: "naia",
				}),
			),
		);
		await expect(
			consumePendingStudioCharacterCard({
				location: {
					pathname: "/app",
					search: "",
					hash: "",
					origin: "https://www.naia.land",
				},
			}),
		).rejects.toThrow("workspace_changed");
		expect(writeUiSpy).not.toHaveBeenCalled();
		expect(writeCfgSpy).not.toHaveBeenCalled();
	});

	it("explicitly deletes card persona keys when imported card has empty persona", async () => {
		const seedCfg = {
			provider: "nextain",
			model: "gpt-5.6-luna",
			apiKey: "",
			onboardingComplete: true,
			uiPreferences: {
				b2cCardLibrary: [],
				b2cNvaThemes: [],
				b2cActiveCardId: "old-card",
				b2cCardPersona: "Old Role",
				b2cCardPersonaCardId: "old-card",
			},
		} as AppConfig;
		saveConfig(seedCfg);
		await hydrateUiPreferences(
			{ uiPreferences: seedCfg.uiPreferences },
			{ adkPath: "opfs://naia-adk", canPersist: true },
		);
		const writeUiSpy = vi
			.spyOn(adkStore, "writeNaiaUiConfig")
			.mockResolvedValue(true);
		const writeCfgSpy = vi
			.spyOn(adkStore, "writeNaiaConfig")
			.mockResolvedValue();

		vi.spyOn(characterTheme, "characterCardPatch").mockReturnValueOnce({
			patch: { persona: "", agentName: "BlankPersona", personaDisabled: false },
			greeting: "",
			truncated: false,
		});
		const blankCard = {
			spec: "chara_card_v2",
			spec_version: "2.0",
			data: {
				name: "BlankPersona",
				description: "",
				personality: "",
				scenario: "",
				first_mes: "hi",
				extensions: {
					naia_studio: { apply_mode: "add_slot", theme_id: "blank", nva_model: "naia" },
				},
			},
		};
		localStorage.setItem(
			STUDIO_PENDING_CHARACTER_STORAGE_KEY,
			JSON.stringify(blankCard),
		);
		const res = await consumePendingStudioCharacterCard({
			location: {
				pathname: "/app",
				search: "",
				hash: "",
				origin: "https://www.naia.land",
			},
		});
		expect(res.ok).toBe(true);
		const cfgDelta = writeCfgSpy.mock.calls[0]?.[0]?.uiPreferences as Record<
			string,
			unknown
		>;
		const uiDelta = writeUiSpy.mock.calls[0]?.[0]?.uiPreferences as Record<
			string,
			unknown
		>;
		expect(cfgDelta).toHaveProperty("b2cCardPersona", undefined);
		expect(cfgDelta).toHaveProperty("b2cCardPersonaCardId", undefined);
		expect(uiDelta).toHaveProperty("b2cCardPersona", undefined);
		expect(uiDelta).toHaveProperty("b2cCardPersonaCardId", undefined);
	});

	it("aborts same-path account switch (naia-remote-user-id A -> B) without modifying either account or persona backup", async () => {
		const seedCfg = {
			provider: "nextain",
			model: "gpt-5.6-luna",
			apiKey: "",
			onboardingComplete: true,
			naiaUserId: "stub-user-a",
			agentName: "AgentA",
			persona: "Persona A",
			uiPreferences: { b2cCardLibrary: [], b2cNvaThemes: [] },
		} as AppConfig;
		localStorage.setItem("naia-remote-user-id", "stub-user-a");
		saveConfig(seedCfg);
		await hydrateUiPreferences(
			{ uiPreferences: { b2cCardLibrary: [], b2cNvaThemes: [] } },
			{ adkPath: "opfs://naia-adk", canPersist: true },
		);

		vi.spyOn(webSettingsAssets, "isWebSettingsAssetImportSupported").mockReturnValue(true);
		vi.spyOn(adkStore, "getAdkPath").mockReturnValue("opfs://naia-adk");
		vi.spyOn(adkStore, "readNaiaUiConfig").mockImplementation(async () => {
			// Same ADK path, switched account A -> B mid-import!
			localStorage.setItem("naia-remote-user-id", "stub-user-b");
			saveConfig({
				...seedCfg,
				naiaUserId: "stub-user-b",
				agentName: "AgentB",
				persona: "Persona B",
			});
			return { uiPreferences: { b2cCardLibrary: [], b2cNvaThemes: [] } };
		});
		const writeUiSpy = vi.spyOn(adkStore, "writeNaiaUiConfig");
		const writeCfgSpy = vi.spyOn(adkStore, "writeNaiaConfig");

		localStorage.setItem(
			STUDIO_PENDING_CHARACTER_STORAGE_KEY,
			JSON.stringify(
				makeStudioCard("CardFromA", {
					apply_mode: "add_slot",
					theme_id: "card-a",
					nva_model: "naia",
					tts_voice: "naia-voice:tpl-jina",
				}),
			),
		);
		await expect(
			consumePendingStudioCharacterCard({
				location: {
					pathname: "/app",
					search: "",
					hash: "",
					origin: "https://www.naia.land",
				},
			}),
		).rejects.toThrow("account_changed");
		expect(writeUiSpy).not.toHaveBeenCalled();
		expect(writeCfgSpy).not.toHaveBeenCalled();
		const afterB = loadConfig();
		expect(afterB?.naiaUserId).toBe("stub-user-b");
		expect(afterB?.agentName).toBe("AgentB");
		expect(afterB?.persona).toBe("Persona B");
		expect(afterB?.uiPreferences?.b2cCardLibrary).toEqual([]);
		expect(afterB?.uiPreferences?.b2cUserAgentName).toBeUndefined();
		expect(afterB?.uiPreferences?.b2cUserPersona).toBeUndefined();
		expect(afterB?.uiPreferences?.b2cPersonaBackup).toBeUndefined();
		expect(afterB?.uiPreferences?.b2cCardVoice).toBeUndefined();
	});

	it("aborts same-path naiaUserId-only and storage-namespace changes mid-import", async () => {
		const seedCfg = {
			provider: "nextain",
			model: "gpt-5.6-luna",
			apiKey: "",
			onboardingComplete: true,
			naiaUserId: "stub-only-a",
			agentName: "OnlyA",
			persona: "Only A persona",
			uiPreferences: { b2cCardLibrary: [], b2cNvaThemes: [] },
		} as AppConfig;
		saveConfig(seedCfg);
		await hydrateUiPreferences(
			{ uiPreferences: { b2cCardLibrary: [], b2cNvaThemes: [] } },
			{ adkPath: "opfs://naia-adk", canPersist: true },
		);

		vi.spyOn(webSettingsAssets, "isWebSettingsAssetImportSupported").mockReturnValue(true);
		vi.spyOn(adkStore, "getAdkPath").mockReturnValue("opfs://naia-adk");
		vi.spyOn(adkStore, "readNaiaUiConfig").mockImplementationOnce(async () => {
			saveConfig({ ...seedCfg, naiaUserId: "stub-only-b", agentName: "OnlyB" });
			return { uiPreferences: { b2cCardLibrary: [], b2cNvaThemes: [] } };
		});
		const writeUiSpy = vi.spyOn(adkStore, "writeNaiaUiConfig");
		const writeCfgSpy = vi.spyOn(adkStore, "writeNaiaConfig");

		localStorage.setItem(
			STUDIO_PENDING_CHARACTER_STORAGE_KEY,
			JSON.stringify(
				makeStudioCard("UserIdOnlySwitch", {
					apply_mode: "add_slot",
					theme_id: "uid-switch",
					nva_model: "naia",
				}),
			),
		);
		await expect(
			consumePendingStudioCharacterCard({
				location: {
					pathname: "/app",
					search: "",
					hash: "",
					origin: "https://www.naia.land",
				},
			}),
		).rejects.toThrow("account_changed");
		expect(writeUiSpy).not.toHaveBeenCalled();
		expect(writeCfgSpy).not.toHaveBeenCalled();
		expect(loadConfig()?.agentName).toBe("OnlyB");

		// Storage namespace swap (WebFs instance replaced mid-import)
		vi.spyOn(adkStore, "readNaiaUiConfig").mockImplementationOnce(async () => {
			webFs.setWebFsForTests(webFs.createMemoryWebFs());
			return { uiPreferences: { b2cCardLibrary: [], b2cNvaThemes: [] } };
		});
		localStorage.setItem(
			STUDIO_PENDING_CHARACTER_STORAGE_KEY,
			JSON.stringify(
				makeStudioCard("NsSwap", {
					apply_mode: "add_slot",
					theme_id: "ns-swap",
					nva_model: "naia",
				}),
			),
		);
		try {
			await expect(
				consumePendingStudioCharacterCard({
					location: {
						pathname: "/app",
						search: "",
						hash: "",
						origin: "https://www.naia.land",
					},
				}),
			).rejects.toThrow("storage_namespace_changed");
			expect(writeUiSpy).not.toHaveBeenCalled();
			expect(writeCfgSpy).not.toHaveBeenCalled();
		} finally {
			webFs.setWebFsForTests(null);
		}
	});

	it("rolls back ui-config.json when writeNaiaConfig aborts on delayed account change", async () => {
		const memFs = webFs.createMemoryWebFs();
		webFs.setWebFsForTests(memFs);
		const priorUi = JSON.stringify({
			avatarProvider: "naia-video-avatar",
			uiPreferences: {
				b2cCardLibrary: [],
				b2cNvaThemes: [],
				workspaceRailCollapsed: true,
			},
		}, null, 2);
		await memFs.writeBytes("naia-adk/naia-settings/ui-config.json", priorUi);

		const seedCfg = {
			provider: "nextain",
			model: "gpt-5.6-luna",
			apiKey: "",
			onboardingComplete: true,
			naiaUserId: "stub-rb-a",
			agentName: "RbA",
			persona: "Rb A persona",
			uiPreferences: {
				b2cCardLibrary: [],
				b2cNvaThemes: [],
				workspaceRailCollapsed: true,
			},
		} as AppConfig;
		localStorage.setItem("naia-remote-user-id", "stub-rb-a");
		saveConfig(seedCfg);
		await hydrateUiPreferences(
			{ uiPreferences: seedCfg.uiPreferences },
			{ adkPath: "opfs://naia-adk", canPersist: true },
		);

		vi.spyOn(adkStore, "getAdkPath").mockReturnValue("opfs://naia-adk");
		vi.spyOn(adkStore, "readNaiaUiConfig").mockResolvedValue(
			JSON.parse(priorUi) as Record<string, unknown>,
		);
		vi.spyOn(adkStore, "writeNaiaUiConfig").mockImplementation(
			async (patch, adkPath, opts) => {
				const written = JSON.stringify({
					avatarProvider: "naia-video-avatar",
					uiPreferences: {
						...(seedCfg.uiPreferences ?? {}),
						...((patch.uiPreferences as Record<string, unknown>) ?? {}),
					},
				}, null, 2);
				await memFs.writeBytes("naia-adk/naia-settings/ui-config.json", written);
				opts?.onUiRollbackInfo?.({
					adkPath: adkPath ?? "opfs://naia-adk",
					priorUiText: priorUi,
					writtenUiText: written,
				});
				return true;
			},
		);
		vi.spyOn(adkStore, "writeNaiaConfig").mockImplementation(async () => {
			localStorage.setItem("naia-remote-user-id", "stub-rb-b");
			saveConfig({ ...seedCfg, naiaUserId: "stub-rb-b", agentName: "RbB" });
			throw new Error("account_changed");
		});

		localStorage.setItem(
			STUDIO_PENDING_CHARACTER_STORAGE_KEY,
			JSON.stringify(
				makeStudioCard("RollbackCard", {
					apply_mode: "add_slot",
					theme_id: "rb-card",
					nva_model: "naia",
				}),
			),
		);
		try {
			await expect(
				consumePendingStudioCharacterCard({
					location: {
						pathname: "/app",
						search: "",
						hash: "",
						origin: "https://www.naia.land",
					},
				}),
			).rejects.toThrow("account_changed");
			expect(
				await memFs.readText("naia-adk/naia-settings/ui-config.json"),
			).toBe(priorUi);
			expect(loadConfig()?.agentName).toBe("RbB");
			expect(loadConfig()?.uiPreferences?.b2cCardLibrary).toEqual([]);
			expect(loadConfig()?.uiPreferences?.b2cUserAgentName).toBeUndefined();
		} finally {
			webFs.setWebFsForTests(null);
		}
	});

	it("supports one-off import when localStorage is unavailable (no-localStorage state)", async () => {
		const originalLs = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
		const throwingLs = {
			getItem: () => {
				throw new Error("SecurityError");
			},
			setItem: () => {
				throw new Error("SecurityError");
			},
			removeItem: () => {
				throw new Error("SecurityError");
			},
			clear: () => {
				throw new Error("SecurityError");
			},
			key: () => null,
			length: 0,
		};
		const cardB64 = Buffer.from(
			JSON.stringify(
				makeStudioCard("NoLsOneOff", {
					apply_mode: "add_slot",
					theme_id: "no-ls",
					nva_model: "naia",
				}),
			),
			"utf8",
		)
			.toString("base64")
			.replace(/\+/g, "-")
			.replace(/\//g, "_")
			.replace(/=+$/, "");
		vi.spyOn(adkStore, "writeNaiaConfig").mockResolvedValue();
		Object.defineProperty(globalThis, "localStorage", {
			configurable: true,
			value: throwingLs,
		});
		try {
			const res = await consumePendingStudioCharacterCard({
				location: {
					pathname: "/app",
					search: `?character=${encodeURIComponent(cardB64)}`,
					hash: "",
					origin: "https://www.naia.land",
				},
				replaceUrl: () => {},
			});
			expect(res).toMatchObject({
				handled: true,
				ok: true,
				characterName: "NoLsOneOff",
			});
		} finally {
			if (originalLs) {
				Object.defineProperty(globalThis, "localStorage", originalLs);
			}
		}
	});

	it("downloads, OPFS-caches, and activates a custom non-bundled motion backdrop (/api/studio/backdrops/bg-forest/file) without falling back to Aurora", async () => {
		const files = new Map<string, Uint8Array>();
		const memFs = {
			ensureDir: async () => {},
			exists: async (p: string) => files.has(p),
			readText: async (p: string) => {
				const bytes = files.get(p);
				if (!bytes) throw new Error("ENOENT");
				return new TextDecoder().decode(bytes);
			},
			readBytes: async (p: string) => {
				const bytes = files.get(p);
				if (!bytes) throw new Error("ENOENT");
				return bytes;
			},
			writeBytes: async (p: string, data: Uint8Array | string) => {
				files.set(
					p,
					typeof data === "string"
						? new TextEncoder().encode(data)
						: new Uint8Array(data),
				);
			},
			listItems: async (dir: string) => {
				const prefix = dir.endsWith("/") ? dir : `${dir}/`;
				const out: Array<{ name: string; kind: "file" | "directory" }> = [];
				for (const key of files.keys()) {
					if (key.startsWith(prefix)) {
						const rest = key.slice(prefix.length);
						if (!rest.includes("/")) {
							out.push({ name: rest, kind: "file" });
						}
					}
				}
				return out;
			},
		};
		webFs.setWebFsForTests(memFs as unknown as webFs.WebFs);
		const origStorage = Object.getOwnPropertyDescriptor(navigator, "storage");
		Object.defineProperty(navigator, "storage", {
			configurable: true,
			value: { getDirectory: vi.fn() },
		});

		const createdUrls: string[] = [];
		const origCreateObjectURL = URL.createObjectURL;
		const origRevokeObjectURL = URL.revokeObjectURL;
		URL.createObjectURL = vi.fn(() => {
			const url = `blob:https://dev.naia.land/mock-${createdUrls.length + 1}`;
			createdUrls.push(url);
			return url;
		});
		URL.revokeObjectURL = vi.fn();

		const origCreateElement = document.createElement.bind(document);
		let probedPreload = "";
		let probedMuted = false;
		const createElSpy = vi
			.spyOn(document, "createElement")
			.mockImplementation((tagName: string) => {
				const el = origCreateElement(tagName);
				if (tagName.toLowerCase() === "video") {
					const vid = el as HTMLVideoElement;
					vid.canPlayType = vi.fn(() => "probably") as unknown as typeof vid.canPlayType;
					vid.load = vi.fn(() => {
						probedPreload = vid.preload || vid.getAttribute("preload") || "";
						probedMuted = vid.muted;
						queueMicrotask(() => {
							vid.onloadeddata?.(new Event("loadeddata"));
						});
					});
				}
				return el;
			});

		const mockFetch = vi.fn().mockResolvedValue(
			new Response(new Uint8Array([0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70]), {
				status: 200,
				headers: { "content-type": "video/mp4" },
			}),
		);

		try {
			const card = makeStudioCard("Seraphina", {
				apply_mode: "add_slot",
				theme_id: "thm_2508f201fc87",
				nva_model: "naia",
				backgrounds: [
					{
						id: "bg-forest",
						label: "Enchanted forest clearing with s",
						url: "/api/studio/backdrops/bg-forest/file",
						bundled: false,
						mediaType: "video",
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
					pathname: "/visual-agent/webgpu-qa-dev",
					search: "",
					hash: "",
					origin: "https://dev.naia.land",
				},
			});

			expect(res).toMatchObject({
				handled: true,
				ok: true,
				themeId: "thm_2508f201fc87",
			});
			expect(mockFetch).toHaveBeenCalledWith(
				"https://dev.naia.land/api/studio/backdrops/bg-forest/file",
				{ credentials: "include" },
			);
			expect(probedPreload).toBe("auto");
			expect(probedMuted).toBe(true);

			const expectedBgPath =
				"opfs://naia-adk/naia-settings/background/thm_2508f201fc87__bg-forest.mp4";
			expect(characterTheme.isSafeThemeBackgroundRef(expectedBgPath)).toBe(true);
			expect(loadConfig()?.backgroundVideo).toBe(expectedBgPath);

			const avatarStore = useAvatarStore.getState();
			expect(avatarStore.sceneBackgrounds).toHaveLength(1);
			expect(avatarStore.sceneBackgrounds[0]).toMatchObject({
				id: "bg-forest",
				file: expectedBgPath,
			});
			expect(avatarStore.activeSceneId).toBe("bg-forest");

			// Reload check: persisted themes & backgroundVideo resolve to the OPFS blob URL, not Aurora
			const savedThemes = readCharacterThemes(
				loadConfig()?.uiPreferences?.b2cNvaThemes,
			);
			expect(savedThemes[0]?.backgroundVideo).toBe(expectedBgPath);
			const loadedBgUrl = await characterTheme.loadWebThemeBackgroundUrl(
				loadConfig()?.backgroundVideo,
				await webSettingsAssets.listWebBackgroundPaths(),
			);
			expect(loadedBgUrl).toMatch(/^blob:https:\/\/dev\.naia\.land\//);
			expect(loadedBgUrl).not.toContain("naia-starlight-lake-live");
		} finally {
			createElSpy.mockRestore();
			URL.createObjectURL = origCreateObjectURL;
			URL.revokeObjectURL = origRevokeObjectURL;
			if (origStorage) {
				Object.defineProperty(navigator, "storage", origStorage);
			} else {
				delete (navigator as unknown as { storage?: unknown }).storage;
			}
			webFs.setWebFsForTests(null);
		}
	});
});
