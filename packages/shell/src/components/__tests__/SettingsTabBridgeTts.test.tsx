// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
	getWebSettingsTtsProviderOptions,
	resolveSettingsTabTtsProvider,
} from "../SettingsTab";

const SETTINGS_TAB_PATH = resolve(__dirname, "../SettingsTab.tsx");

describe("SettingsTab TTS dropdown retires naia-local-bridge / naia-local-voice and falls back to pulip", () => {
	it("excludes naia-local-bridge and naia-local-voice even when bridge is paired or previously selected", () => {
		const unpairedOptions = getWebSettingsTtsProviderOptions({
			bridgePaired: false,
			currentProvider: "pulip",
		});
		expect(unpairedOptions).toEqual(["pulip", "browser", "nextain"]);

		const pairedOptions = getWebSettingsTtsProviderOptions({
			bridgePaired: true,
			currentProvider: "naia-local-bridge",
		});
		expect(pairedOptions).toEqual(["pulip", "browser", "nextain"]);
	});

	it("normalizes retired naia-local-bridge and naia-local-voice to pulip while preserving pulip/browser/nextain", () => {
		expect(
			resolveSettingsTabTtsProvider({
				configured: "naia-local-bridge",
				webAgentCore: true,
				kioskDemo: false,
			}),
		).toBe("pulip");

		expect(
			resolveSettingsTabTtsProvider({
				configured: "naia-local-voice",
				webAgentCore: false,
				kioskDemo: false,
			}),
		).toBe("pulip");

		expect(
			resolveSettingsTabTtsProvider({
				configured: "edge",
				webAgentCore: true,
				kioskDemo: false,
			}),
		).toBe("pulip");

		expect(
			resolveSettingsTabTtsProvider({
				configured: "pulip",
				webAgentCore: true,
				kioskDemo: false,
			}),
		).toBe("pulip");

		expect(
			resolveSettingsTabTtsProvider({
				configured: "browser",
				webAgentCore: true,
				kioskDemo: false,
			}),
		).toBe("browser");

		expect(
			resolveSettingsTabTtsProvider({
				configured: "nextain",
				webAgentCore: true,
				kioskDemo: false,
			}),
		).toBe("nextain");
	});

	it("omits naia-local-bridge option from SettingsTab web/MAS TTS dropdowns", () => {
		const src = readFileSync(SETTINGS_TAB_PATH, "utf8");
		expect(src).not.toContain('<option value="naia-local-bridge">');
		expect(src).toContain("resolveSettingsTabTtsProvider");
		expect(src).toContain("getWebSettingsTtsProviderOptions");
	});
});
