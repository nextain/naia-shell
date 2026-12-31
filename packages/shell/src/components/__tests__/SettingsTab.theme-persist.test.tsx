// @vitest-environment jsdom
import {
	cleanup,
	fireEvent,
	render,
	screen,
	waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as adkStore from "../../lib/adk-store";
import { loadConfig, saveConfig } from "../../lib/config";
import { setLocale } from "../../lib/i18n";
import { WEB_ADK_PATH } from "../../lib/web-runtime/web-adk-path";
import { setWebAssetsModeForTests } from "../../lib/web-runtime/web-assets";
import {
	createMemoryWebFs,
	setWebFsForTests,
} from "../../lib/web-runtime/web-fs";
import { useAppStore } from "../../stores/app";
import { SettingsTab } from "../SettingsTab";

const { mockInvoke } = vi.hoisted(() => ({
	mockInvoke: vi.fn(),
}));

vi.mock("@tauri-apps/api/core", () => ({
	invoke: mockInvoke,
	convertFileSrc: (path: string) => path,
}));

vi.mock("@tauri-apps/api/event", () => ({
	listen: vi.fn().mockResolvedValue(() => {}),
}));

vi.mock("@tauri-apps/plugin-dialog", () => ({
	open: vi.fn(),
	save: vi.fn(),
}));

vi.mock("@tauri-apps/plugin-opener", () => ({
	openPath: vi.fn(),
	openUrl: vi.fn(),
}));

describe("SettingsTab display theme & fontScale ui-config persistence", () => {
	let persistedUiJson = "";

	beforeEach(async () => {
		await setLocale("ko");
		localStorage.clear();
		localStorage.setItem("naia-adk-path", WEB_ADK_PATH);
		persistedUiJson = "";
		document.documentElement.removeAttribute("data-theme");
		document.documentElement.removeAttribute("data-ui-font-scale");
		mockInvoke.mockReset();
		mockInvoke.mockImplementation(async (cmd: string, args?: Record<string, unknown>) => {
			if (cmd === "read_naia_ui_config") return persistedUiJson;
			if (cmd === "write_naia_ui_config") {
				persistedUiJson = String(args?.json ?? "");
				return true;
			}
			if (cmd === "read_naia_config") return "";
			return [];
		});
		setWebAssetsModeForTests(true);
		setWebFsForTests(createMemoryWebFs());
		adkStore.completeNaiaConfigHydration();
		saveConfig({
			provider: "naia",
			model: "naia-default",
			apiKey: "",
			theme: "midnight",
			uiFontScale: "normal",
		});
		useAppStore.getState().setActiveApp(null);
	});

	afterEach(() => {
		setWebAssetsModeForTests(null);
		setWebFsForTests(null);
		vi.unstubAllEnvs();
		cleanup();
		localStorage.clear();
		vi.restoreAllMocks();
	});

	it("persists display theme and uiFontScale via writeNaiaUiConfig on immediate selection", async () => {
		const writeUiSpy = vi.spyOn(adkStore, "writeNaiaUiConfig");

		render(<SettingsTab />);

		const displayTabBtn = document.querySelector<HTMLButtonElement>(
			'[data-settings-tab="display"]',
		);
		expect(displayTabBtn).not.toBeNull();
		fireEvent.click(displayTabBtn as HTMLButtonElement);

		const lightBtn = screen.getByTestId("appearance-espresso");
		fireEvent.click(lightBtn);

		expect(document.documentElement.getAttribute("data-theme")).toBe(
			"espresso",
		);
		expect(loadConfig()?.theme).toBe("espresso");
		expect(writeUiSpy).toHaveBeenCalledWith({ theme: "espresso" });

		const largeFontBtn = screen.getByTestId("ui-font-scale-large");
		fireEvent.click(largeFontBtn);

		expect(loadConfig()?.uiFontScale).toBe("large");
		expect(writeUiSpy).toHaveBeenCalledWith({ uiFontScale: "large" });

		await waitFor(async () => {
			const uiCfg = await adkStore.readNaiaUiConfig();
			expect(uiCfg?.theme).toBe("espresso");
			expect(uiCfg?.uiFontScale).toBe("large");
		});
	});
});
