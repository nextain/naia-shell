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
 * SP-K (FR-CHARCARD-SPK.3): `.naia` ZIP 가져오기와 적용을 분리한다.
 * 가져온 직후에는 저장·적용하지 않고 포함 범위만 미리 보여 주며,
 * 명시적 확인 뒤에만 저장·적용한다. 취소하면 활성 설정을 바꾸지 않는다.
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

describe("CharacterThemeSettings .naia ZIP import stages apply behind confirmation", () => {
	beforeEach(async () => {
		await setLocale("ko");
		setWebAssetsModeForTests(true);
	});

	afterEach(() => {
		setWebAssetsModeForTests(null);
		cleanup();
		vi.restoreAllMocks();
	});

	function importZipFile() {
		const input = screen.getByTestId(
			"character-theme-naia-file-input",
		) as HTMLInputElement;
		const file = new File([naiaZipBytes() as BlobPart], "import-apply.naia", {
			type: "application/zip",
		});
		fireEvent.change(input, { target: { files: [file] } });
	}

	it("retries activation from the saved library entry without importing twice", async () => {
		const onTheme = vi.fn().mockRejectedValueOnce(new Error("late index")).mockResolvedValue(undefined);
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

		importZipFile();

		await waitFor(() =>
			expect(screen.getByTestId("character-theme-naia-pending")).toBeTruthy(),
		);
		const confirm = screen.getByTestId("character-theme-naia-confirm-btn");
		fireEvent.click(confirm);
		await waitFor(() => expect(screen.getByTestId("character-theme-naia-pending")
			.querySelector('[role="alert"]')).not.toBeNull());
		expect(onTheme).toHaveBeenCalledTimes(1);
		fireEvent.click(confirm);
		await waitFor(() => expect(screen.queryByTestId("character-theme-naia-pending")).toBeNull());
		expect(onTheme).toHaveBeenCalledTimes(2);
		expect(onTheme.mock.calls[0]?.[0]).toBe(onTheme.mock.calls[1]?.[0]);
		expect(onSaveThemes).toHaveBeenCalledTimes(1);
	});

	it("keeps the preview available for retry when video validation times out", async () => {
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

		importZipFile();

		await waitFor(() =>
			expect(screen.getByTestId("character-theme-naia-pending")).toBeTruthy(),
		);
		const { importWebSettingsAsset } = await import("../../lib/web-runtime/web-settings-assets");
		vi.mocked(importWebSettingsAsset).mockRejectedValueOnce(new Error("nva_clip_timeout"));
		fireEvent.click(screen.getByTestId("character-theme-naia-confirm-btn"));
		const pending = screen.getByTestId("character-theme-naia-pending");
		await waitFor(() => expect(pending.querySelector('[role="alert"]')?.textContent)
			.toBeTruthy());
		expect(onTheme).not.toHaveBeenCalled();
		expect(onSaveThemes).not.toHaveBeenCalled();
		fireEvent.click(screen.getByTestId("character-theme-naia-confirm-btn"));
		await waitFor(() => expect(onTheme).toHaveBeenCalledTimes(1));
		expect(screen.queryByTestId("character-theme-naia-pending")).toBeNull();
	});

	it("shows the included scope first and applies only after confirmation", async () => {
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

		importZipFile();

		await waitFor(() =>
			expect(screen.getByTestId("character-theme-naia-pending")).toBeTruthy(),
		);
		// 가져온 직후에는 저장·적용하지 않는다.
		expect(onSaveThemes).not.toHaveBeenCalled();
		expect(onTheme).not.toHaveBeenCalled();
		// 포함 범위가 보인다: 인물·배경 1개·목소리 있음·동봉 카드 없음.
		expect(
			screen.getByTestId("character-theme-naia-scope-nva"),
		).toHaveTextContent("avatar.nva");
		expect(
			screen.getByTestId("character-theme-naia-scope-backgrounds"),
		).toHaveTextContent("1");
		expect(
			screen.getByTestId("character-theme-naia-scope-voice"),
		).toHaveTextContent("있음");
		expect(
			screen.getByTestId("character-theme-naia-scope-card"),
		).toHaveTextContent("없음");

		fireEvent.click(screen.getByTestId("character-theme-naia-confirm-btn"));

		await waitFor(() => expect(onSaveThemes).toHaveBeenCalledTimes(1));
		await waitFor(() => expect(onTheme).toHaveBeenCalledTimes(1));
		const applied = onTheme.mock.calls[0]?.[0] as { id: string; name: string };
		expect(applied.id).toBe("import-apply");
		expect(applied.name).toBe("Import Apply");
		const saved = onSaveThemes.mock.calls[0]?.[0] as Array<{ id: string }>;
		expect(saved.map((theme) => theme.id)).toContain("import-apply");
		expect(
			screen.queryByTestId("character-theme-naia-pending"),
		).toBeNull();
	});

	it("cancelling keeps the previous themes and applies nothing", async () => {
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

		importZipFile();
		await waitFor(() =>
			expect(screen.getByTestId("character-theme-naia-pending")).toBeTruthy(),
		);

		fireEvent.click(screen.getByTestId("character-theme-naia-cancel-btn"));

		await waitFor(() =>
			expect(
				screen.queryByTestId("character-theme-naia-pending"),
			).toBeNull(),
		);
		expect(onSaveThemes).not.toHaveBeenCalled();
		expect(onTheme).not.toHaveBeenCalled();
	});

	it("selects and applies a saved theme with an OPFS custom motion backdrop", async () => {
		const onTheme = vi.fn().mockResolvedValue(undefined);
		const customBgRef =
			"opfs://naia-adk/naia-settings/background/thm_2508f201fc87__bg-forest.mp4";
		const savedTheme = {
			version: 1 as const,
			id: "thm_2508f201fc87",
			name: "Seraphina Forest",
			nvaModel: "naia",
			ttsProvider: "nextain" as const,
			ttsVoice: "seraphina",
			backgroundVideo: customBgRef,
			backgrounds: [
				{
					id: "bg-forest",
					label: "Enchanted forest clearing with s",
					file: customBgRef,
				},
			],
		};

		render(
			<CharacterThemeSettings
				mode="themes"
				config={{
					uiPreferences: {
						b2cNvaThemes: [savedTheme],
					},
				} as unknown as AppConfig}
				currentTheme={{
					nvaModel: "",
					ttsProvider: "edge",
					ttsVoice: "",
				}}
				onCard={vi.fn().mockResolvedValue(undefined)}
				onTheme={onTheme}
				onSaveThemes={vi.fn().mockResolvedValue(undefined)}
				onPreferences={vi.fn().mockResolvedValue(undefined)}
			/>,
		);

		const select = screen.getByLabelText(
			/저장한 테마|저장된 테마|Saved themes/i,
		) as HTMLSelectElement;
		fireEvent.change(select, { target: { value: "thm_2508f201fc87" } });

		const applyButtons = screen.getAllByRole("button", {
			name: /테마 적용|Apply theme/i,
		});
		fireEvent.click(applyButtons[applyButtons.length - 1]!);

		await waitFor(() => expect(onTheme).toHaveBeenCalledTimes(1));
		expect(onTheme.mock.calls[0]?.[0]).toMatchObject({
			id: "thm_2508f201fc87",
			backgroundVideo: customBgRef,
			backgrounds: [
				expect.objectContaining({
					id: "bg-forest",
					file: customBgRef,
				}),
			],
		});
	});
});
