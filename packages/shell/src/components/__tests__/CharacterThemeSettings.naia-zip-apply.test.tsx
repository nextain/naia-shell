// @vitest-environment jsdom
import {
	cleanup,
	fireEvent,
	render,
	screen,
	waitFor,
} from "@testing-library/react";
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

/**
 * Regression for review finding #2 (rv-...-agy-neon-medium), part 2:
 * importing a local `.naia` ZIP saved the theme but never selected or
 * applied it (`onTheme` was never called), unlike the manual apply flow.
 */
function naiaZipBytes(): Uint8Array {
	const manifest = JSON.stringify({
		version: 1,
		id: "import-apply",
		name: "Import Apply",
		mode: "assistant",
		avatar: "avatar.nva",
		backgrounds: [{ id: "lib_day", label: "Day Library", file: "library.webp" }],
		backgroundVideo: "library.webp",
		voiceMode: "ref",
		voiceId: "",
		voiceRef: "voice-ref.wav",
		voiceRefDurationSec: 8.2,
	});
	return zipSync({
		"manifest.json": strToU8(manifest),
		"avatar.nva": new Uint8Array([0x50, 0x4b, 0x03, 0x04, 1, 2, 3]),
		"backgrounds/library.webp": new Uint8Array([0x52, 0x49, 0x46, 0x46]),
		"voice-ref.wav": new Uint8Array([0x52, 0x49, 0x46, 0x46, 0x24, 0x00]),
	});
}

describe("CharacterThemeSettings .naia ZIP import applies the theme", () => {
	beforeEach(async () => {
		await setLocale("ko");
		setWebAssetsModeForTests(true);
	});

	afterEach(() => {
		setWebAssetsModeForTests(null);
		cleanup();
		vi.restoreAllMocks();
	});

	it("selects and applies the imported theme after saving", async () => {
		const onTheme = vi.fn().mockResolvedValue(undefined);
		const onSaveThemes = vi.fn().mockResolvedValue(undefined);
		render(
			<CharacterThemeSettings
				config={{} as AppConfig}
				currentTheme={{
					nvaModel: "",
					ttsProvider: "edge",
					ttsVoice: "",
				}}
				onCard={vi.fn().mockResolvedValue(undefined)}
				onTheme={onTheme}
				onSaveThemes={onSaveThemes}
				onPreferences={vi.fn().mockResolvedValue(undefined)}
			/>,
		);

		const input = screen.getByTestId(
			"character-theme-naia-file-input",
		) as HTMLInputElement;
		const file = new File([naiaZipBytes() as BlobPart], "import-apply.naia", {
			type: "application/zip",
		});
		fireEvent.change(input, { target: { files: [file] } });

		await waitFor(() => expect(onSaveThemes).toHaveBeenCalledTimes(1));
		await waitFor(() => expect(onTheme).toHaveBeenCalledTimes(1));
		const applied = onTheme.mock.calls[0]?.[0] as { id: string; name: string };
		expect(applied.id).toBe("import-apply");
		expect(applied.name).toBe("Import Apply");
		const saved = onSaveThemes.mock.calls[0]?.[0] as Array<{ id: string }>;
		expect(saved.map((theme) => theme.id)).toContain("import-apply");
	});
});
