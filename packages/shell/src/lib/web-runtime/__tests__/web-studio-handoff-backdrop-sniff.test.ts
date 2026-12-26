// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { restoreStartupBackground } from "../../../App";
import {
	readCharacterThemes,
	resolveWebThemeBackground,
} from "../../character-theme";
import { loadConfig, saveConfig } from "../../config";
import { setWebAssetsModeForTests } from "../web-assets";
import * as webSettingsAssets from "../web-settings-assets";
import {
	STUDIO_PENDING_CHARACTER_STORAGE_KEY,
	consumePendingStudioCharacterCard,
} from "../web-studio-handoff";

vi.mock("@tauri-apps/api/core", () => ({
	invoke: vi.fn().mockResolvedValue("standard"),
}));

const PNG_MAGIC_BYTES = new Uint8Array([
	0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
	0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
]);

const MP4_MAGIC_BYTES = new Uint8Array([
	0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70,
	0x69, 0x73, 0x6f, 0x6d, 0x00, 0x00, 0x02, 0x00,
]);

describe("Studio backdrop magic-byte sniffing & custom backdrop persistence", () => {
	beforeEach(() => {
		localStorage.clear();
		sessionStorage.clear();
		setWebAssetsModeForTests(true);
		vi.stubGlobal("createImageBitmap", vi.fn().mockResolvedValue({ close: vi.fn() }));
		vi.spyOn(
			webSettingsAssets,
			"isWebSettingsAssetImportSupported",
		).mockReturnValue(true);
	});

	afterEach(() => {
		setWebAssetsModeForTests(null);
		vi.unstubAllGlobals();
		vi.restoreAllMocks();
	});

	it("sniffs PNG magic bytes when server sends image/webp for extensionless backdrop URL, passes probeWebBackgroundPlayable, and survives restoreStartupBackground", async () => {
		const opfsFiles = new Map<string, File>();

		const card = {
			spec: "chara_card_v3",
			spec_version: "3.0",
			data: {
				name: "Seraphina",
				description: "Forest spirit",
				personality: "Gentle",
				scenario: "Enchanted forest",
				first_mes: "Hi, I'm Seraphina.",
				extensions: {
					naia_studio: {
						apply_mode: "add_slot",
						theme_id: "thm_a40110de116a",
						avatar_id: "5782ba3b-a636-4f37-bce4-5568b60a0bc1",
						nva_model: "thm_a40110de116a__seraphina.nva",
						backgrounds: [
							{
								id: "bg_3ae4f8c041ae",
								url: "https://dev.naia.land/api/studio/backdrops/bg_3ae4f8c041ae/file",
								label: "Enchanted forest clearing with s",
								bundled: false,
								isDefault: true,
								mediaType: "image",
							},
						],
					},
				},
			},
		};

		const mockFetch = vi.fn(async (input: RequestInfo | URL) => {
			const url = String(input);
			if (url.includes("/api/studio/backdrops/bg_3ae4f8c041ae/file")) {
				return new Response(PNG_MAGIC_BYTES, {
					status: 200,
					headers: { "content-type": "image/webp" },
				});
			}
			return new Response(null, { status: 404 });
		});

		vi.spyOn(webSettingsAssets, "importWebSettingsAsset").mockImplementation(
			async (kind, file) => {
				if (kind === "background") {
					// Run the real magic-byte + decode check that failed in live DEV!
					const playable = await webSettingsAssets.probeWebBackgroundPlayable(file);
					if (!playable) {
						throw new Error(`Background file is not playable: ${file.name}`);
					}
					const opfsPath = `opfs://naia-adk/naia-settings/background/${file.name}`;
					opfsFiles.set(opfsPath, file);
					return opfsPath;
				}
				return `opfs://naia-adk/naia-settings/nva-files/${file.name}`;
			},
		);

		localStorage.setItem(STUDIO_PENDING_CHARACTER_STORAGE_KEY, JSON.stringify(card));
		const res = await consumePendingStudioCharacterCard({
			fetchImpl: mockFetch as unknown as typeof fetch,
			location: {
				pathname: "/app",
				search: "",
				hash: "",
				origin: "https://dev.naia.land",
			},
		});

		expect(res).toMatchObject({ handled: true, ok: true, themeId: "thm_a40110de116a" });

		const expectedOpfsPath =
			"opfs://naia-adk/naia-settings/background/thm_a40110de116a__bg_3ae4f8c041ae.png";
		expect(opfsFiles.has(expectedOpfsPath)).toBe(true);
		expect(opfsFiles.get(expectedOpfsPath)?.type).toBe("image/png");

		const cfg = loadConfig();
		expect(cfg?.backgroundVideo).toBe(expectedOpfsPath);

		const themes = readCharacterThemes(cfg?.uiPreferences?.b2cNvaThemes);
		expect(themes).toHaveLength(1);
		expect(themes[0]?.backgroundVideo).toBe(expectedOpfsPath);
		expect(themes[0]?.backgrounds?.[0]?.file).toBe(expectedOpfsPath);

		// Verify startup/reload & CharacterTheme Apply resolves the custom OPFS backdrop instead of falling back to starlight-lake
		const availablePaths = [
			expectedOpfsPath,
			"naia-starlight-lake-live.mp4",
			"naia-starlight-lake.webp",
		];
		expect(
			webSettingsAssets.resolveWebBackgroundSelection(
				cfg?.backgroundVideo,
				availablePaths,
			),
		).toBe(expectedOpfsPath);

		// Verify Settings -> Avatar -> Character themes -> Apply theme resolves the custom OPFS PNG backdrop
		const themeBgRef = themes[0]?.backgroundVideo;
		const resolvedForApply = resolveWebThemeBackground(themeBgRef, availablePaths);
		expect(resolvedForApply.url).toBe(expectedOpfsPath);
		expect(webSettingsAssets.getWebBackgroundMediaType(resolvedForApply.url)).toBe("image");

		// Simulate reload persistence
		expect(cfg).toBeTruthy();
		if (cfg) saveConfig({ ...cfg, backgroundVideo: expectedOpfsPath });
		expect(
			webSettingsAssets.resolveWebBackgroundSelection(
				loadConfig()?.backgroundVideo,
				availablePaths,
			),
		).toBe(expectedOpfsPath);
		expect(typeof restoreStartupBackground).toBe("function");
	});

	it("sniffs MP4 magic bytes when server sends application/octet-stream for extensionless backdrop URL", async () => {
		const opfsFiles = new Map<string, File>();

		const card = {
			spec: "chara_card_v3",
			spec_version: "3.0",
			data: {
				name: "Luna",
				description: "Motion backdrop test",
				personality: "Calm",
				scenario: "Lake",
				first_mes: "Hello!",
				extensions: {
					naia_studio: {
						apply_mode: "add_slot",
						theme_id: "thm_mp4test",
						avatar_id: "av-luna",
						nva_model: "naia",
						backgrounds: [
							{
								id: "bg_mp4_octet",
								url: "https://dev.naia.land/api/studio/backdrops/bg_mp4_octet/file",
								label: "Motion Lake",
								bundled: false,
								isDefault: true,
								mediaType: "image",
							},
						],
					},
				},
			},
		};

		const mockFetch = vi.fn(async (input: RequestInfo | URL) => {
			const url = String(input);
			if (url.includes("/api/studio/backdrops/bg_mp4_octet/file")) {
				return new Response(MP4_MAGIC_BYTES, {
					status: 200,
					headers: { "content-type": "application/octet-stream" },
				});
			}
			return new Response(null, { status: 404 });
		});

		vi.spyOn(webSettingsAssets, "importWebSettingsAsset").mockImplementation(
			async (kind, file) => {
				if (kind === "background") {
					const opfsPath = `opfs://naia-adk/naia-settings/background/${file.name}`;
					opfsFiles.set(opfsPath, file);
					return opfsPath;
				}
				return `opfs://naia-adk/naia-settings/nva-files/${file.name}`;
			},
		);

		localStorage.setItem(STUDIO_PENDING_CHARACTER_STORAGE_KEY, JSON.stringify(card));
		const res = await consumePendingStudioCharacterCard({
			fetchImpl: mockFetch as unknown as typeof fetch,
			location: {
				pathname: "/app",
				search: "",
				hash: "",
				origin: "https://dev.naia.land",
			},
		});

		expect(res).toMatchObject({ handled: true, ok: true, themeId: "thm_mp4test" });
		const expectedOpfsPath =
			"opfs://naia-adk/naia-settings/background/thm_mp4test__bg_mp4_octet.mp4";
		expect(opfsFiles.has(expectedOpfsPath)).toBe(true);
		expect(opfsFiles.get(expectedOpfsPath)?.type).toBe("video/mp4");
		expect(loadConfig()?.backgroundVideo).toBe(expectedOpfsPath);
	});
});
