// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../lib/web-runtime/web-settings-assets", async (importOriginal) => {
	const mod =
		await importOriginal<typeof import("../../lib/web-runtime/web-settings-assets")>();
	return {
		...mod,
		importWebSettingsAsset: vi.fn(
			async (kind: string, file: File) =>
				`opfs://naia-adk/naia-settings/${kind}/${file.name}`,
		),
	};
});

vi.mock("../../lib/web-runtime/web-studio-handoff", async (importOriginal) => {
	const mod =
		await importOriginal<typeof import("../../lib/web-runtime/web-studio-handoff")>();
	return {
		...mod,
		writeVoiceRefToOpfs: vi.fn(
			async (fileName: string) =>
				`opfs://naia-adk/naia-settings/voice-ref/${fileName}`,
		),
	};
});

import type { AppConfig } from "../../lib/config";
import { setLocale } from "../../lib/i18n";
import { setWebAssetsModeForTests } from "../../lib/web-runtime/web-assets";
import { CharacterThemeSettings } from "../CharacterThemeSettings";

function renderModes(
	mode: "all" | "cards" | "themes",
) {
	const config = {} as AppConfig;
	return render(
		<CharacterThemeSettings
			config={config}
			mode={mode}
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

describe("CharacterThemeSettings modes (FR-CHARCARD-SPK.4)", () => {
	beforeEach(async () => {
		await setLocale("ko");
		setWebAssetsModeForTests(true);
	});

	afterEach(() => {
		setWebAssetsModeForTests(null);
		cleanup();
		vi.restoreAllMocks();
	});

	it("renders only the card section in cards mode", () => {
		renderModes("cards");
		expect(screen.getByTestId("character-card-section")).toBeTruthy();
		expect(screen.queryByTestId("character-theme-section")).toBeNull();
	});

	it("renders only the theme section in themes mode", () => {
		renderModes("themes");
		expect(screen.queryByTestId("character-card-section")).toBeNull();
		expect(screen.getByTestId("character-theme-section")).toBeTruthy();
	});

	it("renders both sections by default", () => {
		renderModes("all");
		expect(screen.getByTestId("character-card-section")).toBeTruthy();
		expect(screen.getByTestId("character-theme-section")).toBeTruthy();
	});

	it("labels saved cards as existing-card management on web with a concise studio CTA", () => {
		renderModes("cards");
		expect(screen.getByTestId("character-card-section")).toHaveTextContent(
			"기존 카드 관리",
		);
		renderModes("themes");
		const cta = screen.getAllByTestId("character-theme-studio-cta")[0];
		expect(cta.textContent).toContain(".naia");
		expect(cta.textContent).not.toContain("끊김 없이");
	});

	it("rejects an invalid .naia file without saving or applying", async () => {
		const onTheme = vi.fn().mockResolvedValue(undefined);
		const onSaveThemes = vi.fn().mockResolvedValue(undefined);
		render(
			<CharacterThemeSettings
				config={{} as AppConfig}
				mode="themes"
				currentTheme={{ nvaModel: "", ttsProvider: "edge", ttsVoice: "" }}
				onCard={vi.fn().mockResolvedValue(undefined)}
				onTheme={onTheme}
				onSaveThemes={onSaveThemes}
				onPreferences={vi.fn().mockResolvedValue(undefined)}
			/>,
		);
		const input = screen.getByTestId(
			"character-theme-naia-file-input",
		) as HTMLInputElement;
		const file = new File(["not a theme at all"], "broken.naia", {
			type: "application/json",
		});
		fireEvent.change(input, { target: { files: [file] } });
		await waitFor(() => expect(screen.getByRole("alert")).toBeTruthy());
		expect(onSaveThemes).not.toHaveBeenCalled();
		expect(onTheme).not.toHaveBeenCalled();
	});

	it("uses English labels without gaps", async () => {
		await setLocale("en");
		renderModes("themes");
		expect(screen.getByTestId("character-theme-section")).toHaveTextContent(
			"Themes",
		);
		await setLocale("ko");
	});
});
