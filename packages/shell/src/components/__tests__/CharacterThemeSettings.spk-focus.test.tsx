// @vitest-environment jsdom
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { AppConfig } from "../../lib/config";
import { setLocale } from "../../lib/i18n";
import { setWebAssetsModeForTests } from "../../lib/web-runtime/web-assets";
import { useAppStore } from "../../stores/app";
import { CharacterThemeSettings } from "../CharacterThemeSettings";

vi.mock("@tauri-apps/api/core", () => ({
	invoke: vi.fn().mockResolvedValue(undefined),
}));

function renderSettings() {
	return render(
		<CharacterThemeSettings
			config={{} as AppConfig}
			currentTheme={{
				nvaModel: "",
				ttsProvider: "edge",
				ttsVoice: "",
			}}
			onCard={vi.fn().mockResolvedValue(undefined)}
			onTheme={vi.fn().mockResolvedValue(undefined)}
			onSaveThemes={vi.fn().mockResolvedValue(undefined)}
			onPreferences={vi.fn().mockResolvedValue(undefined)}
		/>,
	);
}

describe("CharacterThemeSettings SP-K deep-link focus (FR-CHARCARD-SPK.1)", () => {
	beforeEach(async () => {
		await setLocale("ko");
		setWebAssetsModeForTests(true);
		useAppStore.setState({
			requestedSettingsFocus: null,
			requestedReturnApp: null,
		});
	});

	afterEach(() => {
		setWebAssetsModeForTests(null);
		cleanup();
		vi.restoreAllMocks();
	});

	it("opens the theme section and focuses the real import action on theme-import", async () => {
		useAppStore.setState({
			requestedSettingsFocus: "theme-import",
			requestedReturnApp: "land.naia.charcard",
		});
		renderSettings();

		await waitFor(() => {
			const section = screen.getByTestId("character-theme-section");
			expect((section as HTMLDetailsElement).open).toBe(true);
		});
		await waitFor(() => {
			expect(document.activeElement).toBe(
				screen.getByTestId("character-theme-naia-import-btn"),
			);
		});
		// 초점은 소비하고 복귀 앱은 남긴다
		expect(useAppStore.getState().requestedSettingsFocus).toBeNull();
		expect(useAppStore.getState().requestedReturnApp).toBe(
			"land.naia.charcard",
		);
	});

	it("leaves the theme section closed without a deep-link", async () => {
		renderSettings();
		await waitFor(() =>
			expect(screen.getByTestId("character-theme-section")).toBeTruthy(),
		);
		expect(
			(screen.getByTestId("character-theme-section") as HTMLDetailsElement)
				.open,
		).toBe(false);
		expect(
			screen.queryByTestId("character-theme-naia-pending"),
		).toBeNull();
	});
});
