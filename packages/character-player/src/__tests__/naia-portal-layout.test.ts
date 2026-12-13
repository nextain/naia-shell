import { strToU8, zipSync } from "fflate";
import { describe, expect, it } from "vitest";
import { mapNaiaManifestToShellTheme } from "../mapper.js";
import { parseNaiaZipBundle } from "../zip.js";

/**
 * Regression for review finding #1 (rv-...-agy-neon-medium):
 * `parseNaiaZipBundle` must accept the exact layout produced by portal
 * `buildNaiaPackageZip` (`naia-package.ts`): `theme.json` (with `nvaModel`,
 * `ttsProvider`, `ttsVoice`, no `voiceMode`), flat-root `<stem>.nva`,
 * flat-root backgrounds, flat-root `voice-ref.wav`, and `card.json` carrying
 * `extensions.naia_theme` — not just the legacy `manifest.json` layout.
 */
function portalZip() {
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
      { id: "space_2", label: "Space 2", file: "space_2.mp4" },
    ],
    voiceRef: "voice-ref.wav",
    voiceRefDurationSec: 12.5,
  };
  const card = {
    spec: "chara_card_v2",
    spec_version: "2.0",
    data: {
      name: "Luna Portal",
      description: "Portal persona.",
      extensions: { naia_theme: manifest, other: 1 },
    },
  };
  return zipSync({
    "luna_portal.nva": new Uint8Array([0x50, 0x4b, 0x03, 0x04, 9, 9]),
    "space_1.webp": new Uint8Array([0x52, 0x49, 0x46, 0x46]),
    "space_2.mp4": new Uint8Array([0x00, 0x00, 0x00, 0x18]),
    "voice-ref.wav": new Uint8Array([0x52, 0x49, 0x46, 0x46, 0x24, 0x00]),
    "theme.json": strToU8(JSON.stringify(manifest)),
    "card.json": strToU8(JSON.stringify(card)),
  });
}

describe("parseNaiaZipBundle (portal naia-package.ts layout)", () => {
  it("accepts theme.json + flat-root assets + card.json", () => {
    const parsed = parseNaiaZipBundle(portalZip());
    expect(parsed.manifest.id).toBe("luna_portal");
    expect(parsed.nvaFilename).toBe("luna_portal.nva");
    expect(parsed.nvaBytes.byteLength).toBeGreaterThan(0);
    expect(
      parsed.backgrounds.map((bg) => [bg.file, bg.mediaType]),
    ).toEqual([
      ["space_1.webp", "image"],
      ["space_2.mp4", "video"],
    ]);
    expect(parsed.voiceRef?.filename).toBe("voice-ref.wav");
    expect(parsed.voiceRef?.durationSec).toBe(12.5);
    expect(parsed.characterCard?.filename).toBe("card.json");
    expect(parsed.characterCard?.data).toMatchObject({
      data: { extensions: { naia_theme: { id: "luna_portal" } } },
    });
  });

  it("preserves portal nvaModel/ttsProvider/ttsVoice in the shell mapping", () => {
    const parsed = parseNaiaZipBundle(portalZip());
    const mapped = mapNaiaManifestToShellTheme(parsed.manifest, {
      nvaFilename: parsed.nvaFilename,
    });
    expect(mapped.theme.nvaModel).toBe("luna_portal");
    expect(mapped.theme.ttsProvider).toBe("edge");
    expect(mapped.theme.ttsVoice).toBe("en-US-AriaNeural");
  });

  it("falls back to card.json extensions.naia_theme when no manifest file exists", () => {
    const manifest = {
      version: 1,
      id: "card_only",
      name: "Card Only",
      mode: "roleplay",
      nvaModel: "card_only",
      ttsProvider: "nextain",
      ttsVoice: "luna",
    };
    const zip = zipSync({
      "card_only.nva": new Uint8Array([0x50, 0x4b, 0x03, 0x04, 7]),
      "card.json": strToU8(
        JSON.stringify({ data: { extensions: { naia_theme: manifest } } }),
      ),
    });
    const parsed = parseNaiaZipBundle(zip);
    expect(parsed.manifest.id).toBe("card_only");
    expect(parsed.nvaFilename).toBe("card_only.nva");
  });
});
