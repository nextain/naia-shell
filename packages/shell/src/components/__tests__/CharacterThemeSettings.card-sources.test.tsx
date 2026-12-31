// @vitest-environment jsdom
import {
	cleanup,
	fireEvent,
	render,
	screen,
	waitFor,
	within,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { mockOpenUrl } = vi.hoisted(() => ({
	mockOpenUrl: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("@tauri-apps/plugin-opener", () => ({
	openUrl: mockOpenUrl,
}));

import type { AppConfig } from "../../lib/config";
import { setLocale } from "../../lib/i18n";
import { setWebAssetsModeForTests } from "../../lib/web-runtime/web-assets";
import {
	CharacterThemeSettings,
	buildStudioThemeCreateUrl,
} from "../CharacterThemeSettings";

const EXPECTED_SOURCES = [
	{ name: "RisuRealm", href: "https://realm.risuai.net/" },
	{ name: "아카라이브 AI 채팅", href: "https://arca.live/b/characterai" },
	{ name: "Chub.ai", href: "https://chub.ai/" },
] as const;

function renderCharacterThemeSettings() {
	const config = {} as AppConfig;
	return render(
		<CharacterThemeSettings
			config={config}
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

describe("CharacterThemeSettings recommended character card sources", () => {
	beforeEach(async () => {
		await setLocale("ko");
		mockOpenUrl.mockReset();
		mockOpenUrl.mockResolvedValue(undefined);
		setWebAssetsModeForTests(true);
	});

	afterEach(() => {
		setWebAssetsModeForTests(null);
		cleanup();
		vi.restoreAllMocks();
	});

	it("renders all 3 recommended SillyTavern card source links under libraryHint in Korean", () => {
		renderCharacterThemeSettings();

		const sources = screen.getByTestId("character-card-sources");
		expect(sources).toBeInTheDocument();
		expect(within(sources).getByText(/카드 구할 곳/)).toBeInTheDocument();

		const links = within(sources).getAllByRole("link");
		expect(links).toHaveLength(EXPECTED_SOURCES.length);

		for (const expected of EXPECTED_SOURCES) {
			const link = within(sources).getByRole("link", {
				name: new RegExp(expected.name.replace(".", "\\.")),
			});
			expect(link).toHaveAttribute("href", expected.href);
			expect(link).toHaveAttribute("target", "_blank");
			expect(link).toHaveAttribute("rel", "noopener noreferrer");
		}
	});

	it("renders English heading label when locale is en", async () => {
		await setLocale("en");
		renderCharacterThemeSettings();

		const sources = screen.getByTestId("character-card-sources");
		expect(
			within(sources).getByText(/Where to find cards/),
		).toBeInTheDocument();
	});

	it("opens card source links via Tauri opener on desktop and native anchor on web", async () => {
		setWebAssetsModeForTests(false);
		renderCharacterThemeSettings();

		const sources = screen.getByTestId("character-card-sources");
		const risuLink = within(sources).getByRole("link", { name: /RisuRealm/ });
		fireEvent.click(risuLink);

		await waitFor(() =>
			expect(mockOpenUrl).toHaveBeenCalledWith("https://realm.risuai.net/"),
		);

		cleanup();
		mockOpenUrl.mockReset();
		setWebAssetsModeForTests(true);
		renderCharacterThemeSettings();

		const webSources = screen.getByTestId("character-card-sources");
		const webLink = within(webSources).getByRole("link", { name: /Chub\.ai/ });
		fireEvent.click(webLink);
		expect(mockOpenUrl).not.toHaveBeenCalled();
	});

	it("renders seamless Avatars & Themes .naia theme CTA and builds studio deep-link with persona context", async () => {
		renderCharacterThemeSettings();

		const cta = screen.getByTestId("character-theme-studio-cta");
		expect(cta).toBeInTheDocument();
		expect(cta.textContent).toContain(".naia");
		expect(cta.textContent).toContain(".nva");
		expect(
			screen.getByTestId("character-theme-open-studio-btn"),
		).toBeInTheDocument();

		const studioUrl = buildStudioThemeCreateUrl({
			name: "Luna",
			description: "Calm AI strategist",
			personality: "",
		} as Parameters<typeof buildStudioThemeCreateUrl>[0]);
		expect(studioUrl).toContain("/ko/studio/nva/create?");
		expect(studioUrl).toContain("source=shell");
		expect(studioUrl).toContain("format=naia");
		expect(studioUrl).toContain("personaName=Luna");
		expect(studioUrl).toContain("personaSummary=Calm+AI+strategist");
	});
});
