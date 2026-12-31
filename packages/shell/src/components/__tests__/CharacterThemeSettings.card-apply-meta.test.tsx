// @vitest-environment jsdom
import {
	cleanup,
	fireEvent,
	render,
	screen,
	waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	encodeUtf8Base64,
	readCharacterLibrary,
	type SavedCharacterCard,
} from "../../lib/character-theme";
import { type AppConfig, saveConfig } from "../../lib/config";
import { setLocale } from "../../lib/i18n";
import { setWebAssetsModeForTests } from "../../lib/web-runtime/web-assets";
import { CharacterThemeSettings } from "../CharacterThemeSettings";

vi.mock("@tauri-apps/api/core", () => ({
	invoke: vi.fn().mockResolvedValue("standard"),
}));

describe("CharacterThemeSettings saved card Apply metadata preservation", () => {
	beforeEach(async () => {
		localStorage.clear();
		sessionStorage.clear();
		await setLocale("en");
		setWebAssetsModeForTests(true);
	});

	afterEach(() => {
		cleanup();
		setWebAssetsModeForTests(null);
		vi.restoreAllMocks();
	});

	it("preserves assetId, assetRevision, nvaUrl, showcaseId, and nvaModel and restores avatar when applying an unthemed saved card", async () => {
		const rawCard = {
			spec: "chara_card_v2",
			spec_version: "2.0",
			data: {
				name: "Jina",
				description: "Assistant",
				personality: "Warm",
				scenario: "Office",
				first_mes: "Hello!",
			},
		};
		const savedJina: SavedCharacterCard = {
			version: 1,
			id: "studio-jina-saved",
			name: "Jina",
			rawJson: rawCard,
			greeting: "Hello!",
			sourceName: "studio-handoff.json",
			sourceBase64: encodeUtf8Base64(JSON.stringify(rawCard)),
			assetId: "av-jina-card",
			assetRevision: "jina-rev-1",
			nvaUrl: "http://127.0.0.1:42239/api/studio/avatars/av-jina-card/download?inline=1",
			showcaseId: "official-jina-showcase",
			nvaModel: "studio-0becd57d__jina-rev-1.nva",
		};
		const config: AppConfig = {
			provider: "nextain",
			model: "gpt-5.6-luna",
			apiKey: "",
			onboardingComplete: true,
			avatarProvider: "naia-video-avatar",
			nvaModel: "minho-anime",
			uiPreferences: {
				b2cCardLibrary: [savedJina],
				b2cActiveCardId: "",
				b2cNvaThemes: [],
			},
		};
		saveConfig(config);

		const onCard = vi.fn().mockResolvedValue(undefined);
		const { container } = render(
			<CharacterThemeSettings
				config={config}
				mode="cards"
				currentTheme={{
					nvaModel: "minho-anime",
					ttsProvider: "edge",
					ttsVoice: "",
				}}
				onCard={onCard}
				onTheme={vi.fn().mockResolvedValue(undefined)}
				onSaveThemes={vi.fn().mockResolvedValue(undefined)}
				onPreferences={vi.fn().mockResolvedValue(undefined)}
			/>,
		);

		const details = screen.getByTestId("character-card-section");
		fireEvent.click(details.querySelector("summary")!);
		const jinaBtn = container.querySelector(
			".character-card-library button",
		) as HTMLButtonElement;
		expect(jinaBtn).toBeTruthy();
		fireEvent.click(jinaBtn);
		fireEvent.click(screen.getByTestId("charcard-apply-btn"));

		await waitFor(() => expect(onCard).toHaveBeenCalledTimes(1));
		const [patch] = onCard.mock.calls[0];
		expect(patch.avatarProvider).toBe("naia-video-avatar");
		expect(patch.nvaModel).toBe("studio-0becd57d__jina-rev-1.nva");
		const nextLibrary = readCharacterLibrary(
			patch.uiPreferences?.b2cCardLibrary,
		);
		expect(nextLibrary).toHaveLength(1);
		expect(nextLibrary[0]).toMatchObject({
			id: "studio-jina-saved",
			assetId: "av-jina-card",
			assetRevision: "jina-rev-1",
			nvaUrl: savedJina.nvaUrl,
			showcaseId: "official-jina-showcase",
			nvaModel: "studio-0becd57d__jina-rev-1.nva",
		});
	});
});
