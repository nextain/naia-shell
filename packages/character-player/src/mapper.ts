/**
 * Map a `.naia` manifest to the shell `CharacterTheme` contract.
 *
 * Field mirror of `packages/shell/src/lib/character-theme.ts`
 * (`CharacterTheme`: `version: 1`, `id`, `name`, `mode`, `nvaModel`,
 * `backgrounds: { id, label, file, cue? }[]`, `backgroundVideo`,
 * `ttsProvider`, `ttsVoice`, `voiceRef`, `voiceRefDurationSec`).
 * Persona and scenario text are never copied here; cards travel the
 * separate `characterCardPatch` / `applyCardToConfig` path so the user
 * `persona` is not overwritten.
 */

import type { NaiaThemeManifest } from "./manifest.js";

export type ShellThemeMode = "assistant" | "roleplay";

export type ShellTtsProvider =
  | "edge"
  | "nextain"
  | "naia-local-voice"
  | "browser"
  | "vllm";

export interface ShellThemeBackground {
  id: string;
  label: string;
  file: string;
  cue?: string;
}

/** Structural mirror of the shell `CharacterTheme` (v1). */
export interface ShellThemeFields {
  version: 1;
  id: string;
  name: string;
  nvaModel: string;
  ttsProvider: ShellTtsProvider;
  ttsVoice: string;
  mode?: ShellThemeMode;
  backgroundVideo?: string;
  backgrounds?: ShellThemeBackground[];
  voiceRef?: string;
  voiceRefDurationSec?: number;
}

export interface MappedShellTheme {
  theme: ShellThemeFields;
  /** Card filename inside the bundle, for the separate card path. */
  characterCardFilename?: string;
}

const SAFE_NVA_MODEL_RE = /^[a-zA-Z0-9_-]{1,96}(?:\.nva)?$/i;

const KNOWN_TTS_PROVIDERS: ReadonlySet<string> = new Set([
  "edge",
  "nextain",
  "naia-local-voice",
  "browser",
  "vllm",
]);

function nvaModelStem(nvaFilename: string, fallbackId: string): string {
  const stem = nvaFilename.replace(/\.nva$/i, "");
  if (stem && SAFE_NVA_MODEL_RE.test(stem)) return stem;
  const fallback = fallbackId.replace(/[^a-zA-Z0-9_-]+/g, "_").slice(0, 96);
  if (fallback && SAFE_NVA_MODEL_RE.test(fallback)) return fallback;
  return "avatar";
}

/**
 * Map `manifest` (+ the parsed bundle's actual `nvaFilename`) to shell
 * theme fields. `scopedFile` rewrites a bare bundle filename to its
 * stored name (web: `<theme-id>__<file>` OPFS; desktop: `unique_dest`
 * actual name); defaults to identity.
 */
export function mapNaiaManifestToShellTheme(
  manifest: NaiaThemeManifest,
  options?: {
    nvaFilename?: string;
    scopedFile?: (bareFilename: string) => string;
  },
): MappedShellTheme {
  const scope = options?.scopedFile ?? ((file: string) => file);
  // Portal `theme.json` carries the avatar as a bare `nvaModel` stem (no
  // `avatar` field); prefer it over the legacy default when the caller does
  // not pin an explicit bundle filename.
  const portalNvaFile = manifest.nvaModel
    ? manifest.nvaModel.toLowerCase().endsWith(".nva")
      ? manifest.nvaModel
      : `${manifest.nvaModel}.nva`
    : undefined;
  const nvaFilename =
    options?.nvaFilename ?? portalNvaFile ?? manifest.avatar ?? "avatar.nva";

  const backgrounds: ShellThemeBackground[] | undefined =
    manifest.backgrounds && manifest.backgrounds.length > 0
      ? manifest.backgrounds.slice(0, 20).map((bg) => ({
          id: bg.id,
          label: bg.label,
          file: scope(bg.file),
          ...(bg.cue ? { cue: bg.cue } : {}),
        }))
      : undefined;

  const backgroundVideo =
    manifest.backgroundVideo != null
      ? scope(manifest.backgroundVideo)
      : backgrounds?.[0]?.file;

  // Portal `theme.json` states the provider/voice directly (no `voiceMode`);
  // preserve them verbatim. Legacy `manifest.json` bundles keep the old
  // `voiceMode: "none"` → `browser`/`""` rule, else `voiceId` passthrough.
  const portalProvider =
    manifest.ttsProvider && KNOWN_TTS_PROVIDERS.has(manifest.ttsProvider)
      ? (manifest.ttsProvider as ShellTtsProvider)
      : undefined;
  const voiceNone = manifest.voiceMode === "none";
  const ttsProvider: ShellTtsProvider =
    portalProvider ?? (voiceNone ? "browser" : "nextain");
  const ttsVoice = portalProvider
    ? (manifest.ttsVoice ?? "")
    : voiceNone
      ? ""
      : (manifest.voiceId ?? "");

  const theme: ShellThemeFields = {
    version: 1,
    id: manifest.id.slice(0, 100),
    name: manifest.name.slice(0, 80),
    nvaModel: nvaModelStem(nvaFilename, manifest.id),
    ttsProvider,
    ttsVoice: ttsVoice.slice(0, 300),
    mode: manifest.mode ?? "assistant",
    ...(backgroundVideo ? { backgroundVideo } : {}),
    ...(backgrounds ? { backgrounds } : {}),
    ...(manifest.voiceRef ? { voiceRef: scope(manifest.voiceRef) } : {}),
    ...(manifest.voiceRefDurationSec !== undefined
      ? { voiceRefDurationSec: manifest.voiceRefDurationSec }
      : {}),
  };

  const cardFilename =
    manifest.characterCard?.trim() || undefined;

  return {
    theme,
    ...(cardFilename ? { characterCardFilename: cardFilename } : {}),
  };
}
