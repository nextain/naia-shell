// @vitest-environment jsdom
import { strToU8, zipSync } from "fflate";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
	completeNaiaConfigHydration,
	readNaiaUiConfig,
	writeNaiaUiConfig,
} from "../adk-store";
import {
	type CharacterTheme,
	readCharacterThemes,
	themePatch,
} from "../character-theme";
import { mergeBootConfig } from "../config";
import { parseNctArchive } from "../nct-bundle";
import { WEB_ADK_PATH } from "../web-runtime/web-adk-path";
import { setWebAssetsModeForTests } from "../web-runtime/web-assets";
import {
	createMemoryWebFs,
	setWebFsForTests,
} from "../web-runtime/web-fs";

describe("PulipTTS in CharacterTheme & NCT bundle", () => {
	it("readCharacterThemes accepts ttsProvider 'pulip' with built-in and custom voice selectors, and themePatch preserves both", () => {
		const builtinTheme: CharacterTheme = {
			version: 1,
			id: "pulip-builtin",
			name: "지나 기본 풀잎",
			nvaModel: "jina",
			ttsProvider: "pulip",
			ttsVoice: "female-bright",
			backgroundVideo: "naia-autumn-office-live.mp4",
		};
		const customTheme: CharacterTheme = {
			version: 1,
			id: "pulip-custom",
			name: "지나 커스텀 풀잎",
			nvaModel: "jina",
			ttsProvider: "pulip",
			ttsVoice: "custom-voice:my-pack#speaker-0",
			backgroundVideo: "naia-autumn-office-live.mp4",
		};

		const parsed = readCharacterThemes([builtinTheme, customTheme]);
		expect(parsed).toEqual([builtinTheme, customTheme]);

		expect(themePatch(builtinTheme)).toEqual({
			avatarProvider: "naia-video-avatar",
			nvaModel: "jina",
			ttsProvider: "pulip",
			ttsVoice: "female-bright",
			backgroundVideo: "naia-autumn-office-live.mp4",
		});
		expect(themePatch(customTheme)).toEqual({
			avatarProvider: "naia-video-avatar",
			nvaModel: "jina",
			ttsProvider: "pulip",
			ttsVoice: "custom-voice:my-pack#speaker-0",
			backgroundVideo: "naia-autumn-office-live.mp4",
		});
	});

	it("parseNctArchive preserves ttsProvider 'pulip' with custom voice selector", () => {
		const zip = zipSync({
			"theme.json": strToU8(
				JSON.stringify({
					version: 1,
					id: "jina-pulip-nct",
					name: "지나 풀잎 번들",
					nvaModel: "jina",
					ttsProvider: "pulip",
					ttsVoice: "custom-voice:pack1#0",
					backgroundVideo: "office.mp4",
				}),
			),
			"jina.nva": new Uint8Array([0x50, 0x4b, 0x03, 0x04]),
			"office.mp4": new Uint8Array([0x00, 0x00, 0x00, 0x18]),
		});

		const parsed = parseNctArchive(zip);
		expect(parsed.theme.ttsProvider).toBe("pulip");
		expect(parsed.theme.ttsVoice).toBe("custom-voice:pack1#0");
	});
});

describe("Display theme & uiFontScale persistence across rapid background change", () => {
	beforeEach(() => {
		localStorage.clear();
		localStorage.setItem("naia-adk-path", WEB_ADK_PATH);
		setWebAssetsModeForTests(true);
		completeNaiaConfigHydration();
	});

	afterEach(() => {
		setWebAssetsModeForTests(null);
		setWebFsForTests(null);
		localStorage.clear();
	});

	it("preserves theme and uiFontScale when writeNaiaUiConfig is followed immediately by backgroundVideo write and boot merge", async () => {
		const fs = createMemoryWebFs();
		setWebFsForTests(fs);
		const p1 = writeNaiaUiConfig({ theme: "espresso" }, WEB_ADK_PATH, { fs });
		const p2 = writeNaiaUiConfig({ uiFontScale: "large" }, WEB_ADK_PATH, { fs });
		const p3 = writeNaiaUiConfig(
			{ backgroundVideo: "naia-autumn-office-live.mp4" },
			WEB_ADK_PATH,
			{ fs },
		);
		const results = await Promise.all([p1, p2, p3]);
		expect(results).toEqual([true, true, true]);

		const uiConfig = await readNaiaUiConfig(WEB_ADK_PATH, { fs });
		expect(uiConfig).not.toBeNull();
		expect(uiConfig?.theme).toBe("espresso");
		expect(uiConfig?.uiFontScale).toBe("large");
		expect(uiConfig?.backgroundVideo).toBe("naia-autumn-office-live.mp4");

		const merged = mergeBootConfig(null, {}, uiConfig);
		expect(merged).not.toBeNull();
		expect(merged?.theme).toBe("espresso");
		expect(merged?.uiFontScale).toBe("large");
		expect(merged?.backgroundVideo).toBe("naia-autumn-office-live.mp4");
	});
});
