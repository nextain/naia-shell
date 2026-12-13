import { strToU8, zipSync } from "fflate";
import { describe, expect, it } from "vitest";
import { mapNaiaManifestToShellTheme } from "../mapper.js";
import { readNaiaThemeManifest } from "../manifest.js";
import { hasNaiaZipMagic, parseNaiaZipBundle } from "../zip.js";

function manifestJson(extra: Record<string, unknown> = {}) {
  return JSON.stringify({
    version: 1,
    id: "malfoy-ts",
    name: "Malfoy TS",
    mode: "assistant",
    avatar: "avatar.nva",
    backgrounds: [
      { id: "library_day", label: "Day Library", file: "library.webp" },
      { id: "library_live", label: "Live Library", file: "library-live.mp4" },
    ],
    backgroundVideo: "library-live.mp4",
    voiceMode: "ref",
    voiceId: "",
    voiceRef: "voice-ref.wav",
    voiceRefDurationSec: 8.2,
    characterCard: "character-card.json",
    ...extra,
  });
}

function fullZip(extraManifest: Record<string, unknown> = {}) {
  return zipSync({
    "manifest.json": strToU8(manifestJson(extraManifest)),
    "avatar.nva": new Uint8Array([0x50, 0x4b, 0x03, 0x04, 1, 2, 3]),
    "backgrounds/library.webp": new Uint8Array([0x52, 0x49, 0x46, 0x46]),
    "backgrounds/library-live.mp4": new Uint8Array([0x00, 0x00, 0x00, 0x18]),
    "voice-ref.wav": new Uint8Array([0x52, 0x49, 0x46, 0x46, 0x24, 0x00]),
    "character-card.json": strToU8(
      JSON.stringify({ name: "Malfoy TS", description: "Slytherin heir." }),
    ),
  });
}

describe("parseNaiaZipBundle", () => {
  it("unpacks a full bundle (avatar + image/live backgrounds + voice ref + card)", () => {
    const parsed = parseNaiaZipBundle(fullZip());
    expect(parsed.manifest.id).toBe("malfoy-ts");
    expect(parsed.nvaFilename).toBe("avatar.nva");
    expect(parsed.nvaBytes.byteLength).toBeGreaterThan(0);
    expect(
      parsed.backgrounds.map((bg) => [bg.file, bg.mediaType]),
    ).toEqual([
      ["library.webp", "image"],
      ["library-live.mp4", "video"],
    ]);
    expect(parsed.voiceRef?.filename).toBe("voice-ref.wav");
    expect(parsed.voiceRef?.durationSec).toBe(8.2);
    expect(parsed.characterCard?.filename).toBe("character-card.json");
    expect(parsed.characterCard?.data).toMatchObject({ name: "Malfoy TS" });
  });

  it("maps voiceMode none to browser TTS and keeps the card off the theme", () => {
    const parsed = parseNaiaZipBundle(
      fullZip({ voiceMode: "none", voiceId: "should-be-ignored" }),
    );
    const mapped = mapNaiaManifestToShellTheme(parsed.manifest, {
      nvaFilename: parsed.nvaFilename,
    });
    expect(mapped.theme.version).toBe(1);
    expect(mapped.theme.ttsProvider).toBe("browser");
    expect(mapped.theme.ttsVoice).toBe("");
    expect(mapped.theme.nvaModel).toBe("avatar");
    expect(mapped.theme.backgroundVideo).toBe("library-live.mp4");
    expect(mapped.theme.backgrounds).toHaveLength(2);
    expect(mapped.theme.voiceRef).toBe("voice-ref.wav");
    expect(mapped.theme.voiceRefDurationSec).toBe(8.2);
    expect(mapped.theme).not.toHaveProperty("persona");
    expect(mapped.theme).not.toHaveProperty("scenario");
    expect(mapped.characterCardFilename).toBe("character-card.json");
  });

  it("rejects voice refs longer than the 60s cap", () => {
    expect(() => parseNaiaZipBundle(fullZip({ voiceRefDurationSec: 61 }))).toThrow(
      "naia_voice_ref_too_long",
    );
    expect(() =>
      readNaiaThemeManifest(JSON.parse(manifestJson({ voiceRefDurationSec: 120 }))),
    ).toThrow("naia_voice_ref_too_long");
  });

  it("rejects corrupted archives and non-ZIP bytes", () => {
    expect(hasNaiaZipMagic(new Uint8Array([0x3c, 0x68, 0x74, 0x6d]))).toBe(false);
    expect(() =>
      parseNaiaZipBundle(new Uint8Array([0x3c, 0x68, 0x74, 0x6d])),
    ).toThrow("naia_invalid_zip_header");
    expect(() =>
      parseNaiaZipBundle(new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0xff])),
    ).toThrow();
  });

  it("rejects path traversal entries", () => {
    const evil = zipSync({
      "manifest.json": strToU8(manifestJson()),
      "avatar.nva": new Uint8Array([0x50, 0x4b, 0x03, 0x04]),
      "../evil.mp4": new Uint8Array([1, 2, 3]),
    });
    expect(() => parseNaiaZipBundle(evil)).toThrow("naia_unsafe_entry_path");
  });

  it("requires manifest.json and an .nva payload", () => {
    const noManifest = zipSync({
      "avatar.nva": new Uint8Array([0x50, 0x4b, 0x03, 0x04]),
    });
    expect(() => parseNaiaZipBundle(noManifest)).toThrow("naia_missing_manifest");
    const noNva = zipSync({
      "manifest.json": strToU8(manifestJson()),
    });
    expect(() => parseNaiaZipBundle(noNva)).toThrow("naia_missing_nva");
  });
});
