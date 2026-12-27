// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
	getWebSettingsTtsProviderOptions,
	resolveSettingsTabTtsProvider,
} from "../SettingsTab";

const SETTINGS_TAB_PATH = resolve(__dirname, "../SettingsTab.tsx");

describe("B-FIX-1 SettingsTab TTS dropdown naia-local-bridge exposure & web/MAS preservation", () => {
	it("exposes naia-local-bridge option when bridge is paired and hides it when unpaired & unselected", () => {
		const unpairedOptions = getWebSettingsTtsProviderOptions({
			bridgePaired: false,
			currentProvider: "pulip",
		});
		expect(unpairedOptions).toEqual(["pulip", "browser", "nextain"]);

		const pairedOptions = getWebSettingsTtsProviderOptions({
			bridgePaired: true,
			currentProvider: "pulip",
		});
		expect(pairedOptions).toEqual([
			"pulip",
			"browser",
			"nextain",
			"naia-local-bridge",
		]);
	});

	it("preserves naia-local-bridge in web and MAS modes instead of resetting to edge or browser", () => {
		expect(
			resolveSettingsTabTtsProvider({
				configured: "naia-local-bridge",
				webAgentCore: true,
				kioskDemo: false,
			}),
		).toBe("naia-local-bridge");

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

	it("wires naia-local-bridge option into both SettingsTab web/MAS TTS dropdowns without resetting to edge", () => {
		const src = readFileSync(SETTINGS_TAB_PATH, "utf8");
		expect(src).toContain('value="naia-local-bridge"');
		expect(src).toContain("resolveSettingsTabTtsProvider");
		expect(src).toContain("getWebSettingsTtsProviderOptions");
	});
});
