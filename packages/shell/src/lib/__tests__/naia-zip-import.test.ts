// @vitest-environment jsdom
import { strToU8, zipSync } from "fflate";
import { describe, expect, it, vi } from "vitest";
import { readCharacterThemes } from "../character-theme";
import {
	buildNaiaZipCharacterTheme,
	hasNaiaZipMagic,
	importNaiaZipAssetsViaTauri,
	parseNaiaThemeImport,
	parseNaiaZipImport,
	type NaiaZipImportResult,
	type TauriNaiaInvoke,
} from "../naia-theme-import";
import {
	STUDIO_EMBEDDED_EXPORT_NAIA_EVENT,
	dispatchStudioEmbeddedApplyNct,
} from "../studio-embedded-apply";

function naiaManifest(extra: Record<string, unknown> = {}) {
	return JSON.stringify({
		version: 1,
		id: "luna-voice",
		name: "Luna Voice",
		mode: "assistant",
		avatar: "avatar.nva",
		backgrounds: [
			{ id: "lib_day", label: "Day Library", file: "library.webp" },
			{ id: "lib_live", label: "Live Library", file: "library-live.mp4" },
		],
		backgroundVideo: "library-live.mp4",
		voiceMode: "ref",
		voiceId: "",
		voiceRef: "voice-ref.wav",
		voiceRefDurationSec: 8.2,
		...extra,
	});
}

function naiaZip(extraManifest: Record<string, unknown> = {}) {
	return zipSync({
		"manifest.json": strToU8(naiaManifest(extraManifest)),
		"avatar.nva": new Uint8Array([0x50, 0x4b, 0x03, 0x04, 1, 2, 3]),
		"backgrounds/library.webp": new Uint8Array([0x52, 0x49, 0x46, 0x46]),
		"backgrounds/library-live.mp4": new Uint8Array([0x00, 0x00, 0x00, 0x18]),
		"voice-ref.wav": new Uint8Array([0x52, 0x49, 0x46, 0x46, 0x24, 0x00]),
	});
}

describe("web .naia ZIP import (dispatchStudioEmbeddedApplyNct)", () => {
	it("writes nva + scoped backgrounds + theme voice-ref and forwards voiceRef", async () => {
		const zipBytes = naiaZip();
		const fetchFn = vi.fn(
			async () =>
				new Response(zipBytes as BodyInit, {
					status: 200,
					headers: { "Content-Type": "application/zip" },
				}),
		) as unknown as typeof fetch;
		const writeOpfsNva = vi.fn(async () => {});
		const writeOpfsBackground = vi.fn(async () => {});
		const writeOpfsVoiceRef = vi.fn(
			async (fileName: string) =>
				`opfs://naia-adk/naia-settings/voice-ref/${fileName}`,
		);
		const bindWebAvatar = vi.fn(async () => {});
		const applyWebTheme = vi.fn(
			async (_payload: {
				themeId: string;
				name: string;
				nvaModel: string;
				backgroundVideo?: string;
				backgrounds?: Array<{
					id: string;
					label: string;
					file: string;
					cue?: string;
				}>;
				voiceRef?: string;
				voiceRefDurationSec?: number;
			}) => {},
		);

		const result = await dispatchStudioEmbeddedApplyNct(
			{
				type: STUDIO_EMBEDDED_EXPORT_NAIA_EVENT,
				bundleId: "luna-voice",
				downloadUrl: "https://www.naia.land/api/studio/themes/luna-voice.naia",
				displayName: "Luna Voice",
			},
			{
				fetchFn,
				writeOpfsNva,
				writeOpfsBackground,
				writeOpfsVoiceRef,
				bindWebAvatar,
				applyWebTheme,
			},
		);

		expect(result.ok).toBe(true);
		if (!result.ok) return;
		expect(result.themeId).toBe("luna-voice");
		expect(writeOpfsNva).toHaveBeenCalledWith(
			"avatar.nva",
			expect.any(Uint8Array),
		);
		expect(writeOpfsBackground).toHaveBeenCalledWith(
			"luna-voice__library.webp",
			expect.any(Uint8Array),
		);
		expect(writeOpfsBackground).toHaveBeenCalledWith(
			"luna-voice__library-live.mp4",
			expect.any(Uint8Array),
		);
		expect(writeOpfsVoiceRef).toHaveBeenCalledWith(
			"luna-voice__voice-ref.wav",
			expect.any(Uint8Array),
		);
		expect(applyWebTheme).toHaveBeenCalledTimes(1);
		const payload = applyWebTheme.mock.calls[0]?.[0];
		expect(payload?.voiceRef).toBe(
			"opfs://naia-adk/naia-settings/voice-ref/luna-voice__voice-ref.wav",
		);
		expect(payload?.voiceRefDurationSec).toBe(8.2);
		expect(result.voiceRef).toBe(payload?.voiceRef);
		expect(result.voiceRefDurationSec).toBe(8.2);
	});

	it("maps voiceMode none to browser TTS with an empty voice", async () => {
		const parsed = await parseNaiaZipImport(
			naiaZip({ voiceMode: "none", voiceId: "ignored" }),
		);
		expect(parsed.theme.ttsProvider).toBe("browser");
		expect(parsed.theme.ttsVoice).toBe("");
	});

	it("parses the exact portal buildNaiaPackageZip layout (theme.json + flat root + card.json)", async () => {
		const manifest = {
			version: 1,
			id: "luna_portal",
			name: "Luna Portal",
			mode: "assistant",
			nvaModel: "luna_portal",
			ttsProvider: "edge",
			ttsVoice: "en-US-AriaNeural",
			backgroundVideo: "space_1.webp",
			backgrounds: [
				{ id: "space_1", label: "Space 1", file: "space_1.webp" },
			],
			voiceRef: "voice-ref.wav",
			voiceRefDurationSec: 12.5,
		};
		const bytes = zipSync({
			"luna_portal.nva": new Uint8Array([0x50, 0x4b, 0x03, 0x04, 9, 9]),
			"space_1.webp": new Uint8Array([0x52, 0x49, 0x46, 0x46]),
			"voice-ref.wav": new Uint8Array([0x52, 0x49, 0x46, 0x46, 0x24, 0x00]),
			"theme.json": strToU8(JSON.stringify(manifest)),
			"card.json": strToU8(
				JSON.stringify({
					data: { extensions: { naia_theme: manifest } },
				}),
			),
		});
		const parsed = await parseNaiaZipImport(bytes);
		expect(parsed.theme.id).toBe("luna_portal");
		expect(parsed.theme.nvaModel).toBe("luna_portal");
		expect(parsed.theme.ttsProvider).toBe("edge");
		expect(parsed.theme.ttsVoice).toBe("en-US-AriaNeural");
		expect(parsed.nvaFilename).toBe("luna_portal.nva");
		expect(parsed.voiceRef?.filename).toBe("voice-ref.wav");
		expect(parsed.characterCardFilename).toBe("card.json");
	});

	it("reports the actual card filename when the manifest declares none", async () => {
		const bytes = zipSync({
			"manifest.json": strToU8(naiaManifest()),
			"avatar.nva": new Uint8Array([0x50, 0x4b, 0x03, 0x04, 1, 2, 3]),
			"backgrounds/library.webp": new Uint8Array([0x52, 0x49, 0x46, 0x46]),
			"card.json": strToU8(JSON.stringify({ name: "Luna Voice" })),
		});
		const parsed = await parseNaiaZipImport(bytes);
		expect(parsed.characterCardFilename).toBe("card.json");
		expect(parsed.characterCardData).toMatchObject({ name: "Luna Voice" });
	});
});

describe("legacy JSON theme import compatibility", () => {
	it("still accepts CharacterTheme JSON and keeps the 60s voice cap", () => {
		const legacy = JSON.stringify({
			version: 1,
			id: "legacy-theme",
			name: "Legacy",
			nvaModel: "legacy_avatar",
			ttsProvider: "browser",
			ttsVoice: "",
			mode: "assistant",
		});
		const ok = parseNaiaThemeImport(legacy, (value) =>
			readCharacterThemes(value),
		);
		expect(ok.themes).toHaveLength(1);
		expect(ok.skipped).toBe(0);

		const overlong = JSON.stringify({
			version: 1,
			id: "legacy-voice",
			name: "Legacy Voice",
			nvaModel: "legacy_avatar",
			ttsProvider: "nextain",
			ttsVoice: "voice",
			voiceRef: "voice-ref.wav",
			voiceRefDurationSec: 61,
		});
		const dropped = parseNaiaThemeImport(overlong, (value) =>
			readCharacterThemes(value),
		);
		expect(dropped.themes).toHaveLength(0);
		expect(dropped.skipped).toBe(1);
	});

	it("rejects non-ZIP bytes for the ZIP path", async () => {
		expect(hasNaiaZipMagic(new Uint8Array([0x7b, 0x7d]))).toBe(false);
		await expect(
			parseNaiaZipImport(new Uint8Array([0x7b, 0x7d])),
		).rejects.toThrow("naia_invalid_zip_header");
	});
});

describe("desktop invoke flow (import_naia_theme_asset)", () => {
	function desktopParsed(): NaiaZipImportResult {
		return {
			theme: {
				version: 1,
				id: "malfoy-ts",
				name: "Malfoy TS",
				nvaModel: "avatar",
				ttsProvider: "nextain",
				ttsVoice: "",
				mode: "assistant",
				backgroundVideo: "library-live.mp4",
				backgrounds: [
					{ id: "lib_day", label: "Day Library", file: "library.webp" },
					{ id: "lib_live", label: "Live Library", file: "library-live.mp4" },
				],
				voiceRef: "voice-ref.wav",
				voiceRefDurationSec: 8.2,
			},
			nvaFilename: "avatar.nva",
			nvaBytes: new Uint8Array([0x50, 0x4b, 0x03, 0x04]),
			backgrounds: [
				{
					id: "lib_day",
					label: "Day Library",
					file: "library.webp",
					bytes: new Uint8Array([1, 2]),
					mediaType: "image",
				},
				{
					id: "lib_live",
					label: "Live Library",
					file: "library-live.mp4",
					bytes: new Uint8Array([3, 4]),
					mediaType: "video",
				},
			],
			voiceRef: {
				filename: "voice-ref.wav",
				bytes: new Uint8Array([5, 6]),
				durationSec: 8.2,
			},
		};
	}

	it("records the actual (unique_dest) filenames in CharacterTheme", async () => {
		const calls: Array<{ cmd: string; args: Record<string, unknown> }> = [];
		const invoke: TauriNaiaInvoke = async <T>(
			cmd: string,
			args: Record<string, unknown>,
		): Promise<T> => {
			calls.push({ cmd, args });
			if (args.kind === "nva") return "avatar" as unknown as T;
			// Existing `library-live.mp4` collides: Rust returns the deduped name.
			if (args.kind === "background" && args.filename === "library-live.mp4") {
				return "bg_1.mp4" as unknown as T;
			}
			if (args.kind === "background") return args.filename as unknown as T;
			if (args.kind === "voice-ref") return "malfoy-ts-voice-ref.wav" as unknown as T;
			throw new Error(`unexpected invoke ${cmd}`);
		};

		const parsed = desktopParsed();
		const stored = await importNaiaZipAssetsViaTauri(parsed, {
			adkPath: "/fake/adk",
			invoke,
		});
		expect(stored.nvaModel).toBe("avatar");
		expect(stored.backgroundFiles).toEqual(["library.webp", "bg_1.mp4"]);
		expect(stored.voiceRef).toBe("malfoy-ts-voice-ref.wav");
		expect(
			calls.filter((call) => call.cmd === "import_naia_theme_asset"),
		).toHaveLength(4);
		expect(calls[0]?.args).toMatchObject({ kind: "nva" });

		const theme = buildNaiaZipCharacterTheme(parsed, {
			themeId: "malfoy-ts",
			...stored,
		});
		expect(theme.backgrounds?.[1]?.file).toBe("bg_1.mp4");
		expect(theme.backgroundVideo).toBe("bg_1.mp4");
		expect(theme.nvaModel).toBe("avatar");
		expect(theme.voiceRef).toBe("malfoy-ts-voice-ref.wav");
		expect(theme.voiceRefDurationSec).toBe(8.2);
		expect(readCharacterThemes([theme])).toHaveLength(1);
	});
});
