// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { strToU8, zipSync } from "fflate";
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

function fullZipBytes(): Uint8Array {
	const manifest = JSON.stringify({
		version: 1,
		id: "lake-full",
		name: "별빛 호수",
		mode: "assistant",
		avatar: "avatar.nva",
		backgrounds: [{ id: "lake", label: "Lake", file: "lake.webp" }],
		backgroundVideo: "lake.webp",
		voiceRef: "voice-ref.wav",
		voiceRefDurationSec: 8.2,
	});
	return zipSync({
		"manifest.json": strToU8(manifest),
		"avatar.nva": new Uint8Array([0x50, 0x4b, 0x03, 0x04, 1, 2, 3]),
		"lake.webp": new Uint8Array([0x52, 0x49, 0x46, 0x46]),
		"voice-ref.wav": new Uint8Array([0x52, 0x49, 0x46, 0x46, 0x24, 0x00]),
		"card.json": strToU8(JSON.stringify({ name: "호수 탐정" })),
	});
}

function avatarOnlyZipBytes(): Uint8Array {
	const manifest = JSON.stringify({
		version: 1,
		id: "avatar-only",
		name: "인물만",
		mode: "assistant",
		avatar: "avatar.nva",
		backgrounds: [],
	});
	return zipSync({
		"manifest.json": strToU8(manifest),
		"avatar.nva": new Uint8Array([0x50, 0x4b, 0x03, 0x04, 4, 5, 6]),
	});
}

function renderPreview(currentTheme?: {
	nvaModel: string;
	ttsProvider: "edge";
	ttsVoice: string;
}) {
	const onTheme = vi.fn().mockResolvedValue(undefined);
	const onCard = vi.fn().mockResolvedValue(undefined);
	const onPreferences = vi.fn().mockResolvedValue(undefined);
	render(
		<CharacterThemeSettings
			config={{} as AppConfig}
			mode="themes"
			currentTheme={
				currentTheme ?? { nvaModel: "", ttsProvider: "edge", ttsVoice: "" }
			}
			onCard={onCard}
			onTheme={onTheme}
			onSaveThemes={vi.fn().mockResolvedValue(undefined)}
			onPreferences={onPreferences}
		/>,
	);
	return { onTheme, onCard, onPreferences };
}

function importNaia(bytes: Uint8Array, name: string) {
	const input = screen.getByTestId(
		"character-theme-naia-file-input",
	) as HTMLInputElement;
	fireEvent.change(input, {
		target: {
			files: [new File([bytes as BlobPart], name, { type: "application/zip" })],
		},
	});
}

describe("CharacterThemeSettings .naia preview redesign 1219 (FR-WEB-SETTINGS-REDESIGN-1219.3)", () => {
	beforeEach(async () => {
		await setLocale("ko");
		setWebAssetsModeForTests(true);
	});

	afterEach(() => {
		setWebAssetsModeForTests(null);
		cleanup();
		vi.restoreAllMocks();
	});

	it("shows name, changed rows, bundled artwork, consent and cancel/apply hierarchy without auto apply", async () => {
		const { onTheme } = renderPreview();
		importNaia(fullZipBytes(), "lake.naia");
		const pending = await screen.findByTestId("character-theme-naia-pending");
		expect(pending.textContent).toContain("별빛 호수");
		for (const id of [
			"character-theme-naia-scope-nva",
			"character-theme-naia-scope-backgrounds",
			"character-theme-naia-scope-voice",
			"character-theme-naia-scope-card",
		]) {
			expect(screen.getByTestId(id)).toBeTruthy();
		}
		expect(pending.textContent).toContain("호수 탐정");
		expect(screen.getByTestId("character-theme-naia-scope-card").textContent)
			.toContain("보관함에 추가");
		// Changed rows are marked; nothing is applied by selecting alone.
		expect(pending.querySelectorAll(".character-theme-preview__chip--changed")).toHaveLength(4);
		expect(onTheme).not.toHaveBeenCalled();
		// These fixtures contain an invalid NVA. A stock portrait or scene would mislead the user.
		const stage = screen.getByTestId("character-theme-naia-artwork");
		expect(stage.querySelector('img[src^="/"], video[src^="/"]')).toBeNull();
		// Consent + cancel/apply hierarchy.
		expect(pending.textContent).toContain("적용을 누르기 전까지");
		const apply = screen.getByTestId("character-theme-naia-confirm-btn");
		const cancel = screen.getByTestId("character-theme-naia-cancel-btn");
		expect(apply.className).toContain("character-theme-preview__apply");
		expect(cancel.className).toContain("character-theme-preview__cancel");
	});

	it("marks retained rows as kept when the file omits them or matches current", async () => {
		renderPreview({ nvaModel: "avatar.nva", ttsProvider: "edge", ttsVoice: "" });
		importNaia(avatarOnlyZipBytes(), "avatar-only.naia");
		const pending = await screen.findByTestId("character-theme-naia-pending");
		expect(
			pending.querySelectorAll(".character-theme-preview__chip--changed"),
		).toHaveLength(0);
		expect(pending.textContent).toContain("유지됨");
	});

	it("moves focus into the preview and cancels with Escape without applying", async () => {
		const { onTheme } = renderPreview();
		importNaia(fullZipBytes(), "lake.naia");
		const pending = await screen.findByTestId("character-theme-naia-pending");
		await waitFor(() =>
			expect(document.activeElement).toBe(pending),
		);
		fireEvent.keyDown(pending, { key: "Escape" });
		await waitFor(() =>
			expect(screen.queryByTestId("character-theme-naia-pending")).toBeNull(),
		);
		expect(onTheme).not.toHaveBeenCalled();
	});

	it("rejects a broken file without preview or apply", async () => {
		const { onTheme } = renderPreview();
		importNaia(
			new Uint8Array([1, 2, 3, 4]),
			"broken.naia",
		);
		await waitFor(() => expect(screen.getByRole("alert")).toBeTruthy());
		expect(screen.queryByTestId("character-theme-naia-pending")).toBeNull();
		expect(onTheme).not.toHaveBeenCalled();
	});
});
