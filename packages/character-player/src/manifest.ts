/**
 * `.naia` theme bundle manifest, v1 single source.
 *
 * Mirrors the portal `naia-package.ts` bundle contract: a `.naia` ZIP holds
 * `theme.json` (portal) or `manifest.json` (legacy), `<stem>.nva` (or
 * another `*.nva`), flat-root or `backgrounds/*` backgrounds, an optional
 * flat-root `voice-ref.*`, and an optional `card.json` (with
 * `extensions.naia_theme`) / `character-card.json` / `persona` card file.
 * Persona and scenario text never enter the shell theme; they travel the
 * separate `characterCard` path (`characterCardPatch` / `applyCardToConfig`).
 */

export const NAIA_THEME_MANIFEST_VERSION = 1 as const;

export type NaiaThemeMode = "assistant" | "roleplay";

export type NaiaVoiceMode = "none" | "base" | "my" | "ref";

export type NaiaPortalTtsProvider =
  | "edge"
  | "nextain"
  | "naia-local-voice"
  | "browser"
  | "vllm";

export interface NaiaThemeBackgroundDecl {
  id: string;
  label: string;
  file: string;
  cue?: string;
}

export interface NaiaThemeManifest {
  version: 1;
  id: string;
  name: string;
  mode?: NaiaThemeMode;
  /** Avatar archive filename inside the bundle (default `avatar.nva`). */
  avatar?: string;
  /**
   * Portal `theme.json` avatar stem (no extension), e.g. `luna_portal` for
   * `<stem>.nva`. Present in every real `.naia` from `buildNaiaPackageZip`;
   * legacy `manifest.json` bundles carry `avatar` instead.
   */
  nvaModel?: string;
  /** Portal `theme.json` TTS provider (mirrors the shell `CharacterTheme`). */
  ttsProvider?: NaiaPortalTtsProvider;
  /** Portal `theme.json` TTS voice (may be `""`). */
  ttsVoice?: string;
  backgrounds?: NaiaThemeBackgroundDecl[];
  /** Default background file (must be one of `backgrounds[].file`). */
  backgroundVideo?: string;
  voiceMode?: NaiaVoiceMode;
  /** Portal voice id for `base` / `my` / `ref` modes. */
  voiceId?: string;
  /** Flat-root reference voice filename (e.g. `voice-ref.wav`). */
  voiceRef?: string;
  /** Reference voice length in seconds (0 < n <= 60). */
  voiceRefDurationSec?: number;
  /** Character card filename inside the bundle. */
  characterCard?: string;
}

const SAFE_SCENE_ID_RE = /^[a-zA-Z0-9_-]{1,64}$/;
const SAFE_BARE_FILE_RE = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,199}$/;
const VOICE_REF_EXT_RE = /\.(wav|mp3|ogg|flac|m4a)$/i;
const CONTROL_CHAR_RE = /[\x00-\x1f\x7f]/;
export const NAIA_MAX_VOICE_REF_DURATION_SEC = 60;

function isBareFilename(value: string): boolean {
  return (
    typeof value === "string" &&
    value.length > 0 &&
    !value.includes("/") &&
    !value.includes("\\") &&
    !value.includes("..") &&
    !CONTROL_CHAR_RE.test(value) &&
    SAFE_BARE_FILE_RE.test(value)
  );
}

function cleanText(value: unknown, max: number): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  if (!trimmed) return undefined;
  return trimmed.slice(0, max);
}

/**
 * Validate an unknown value as `NaiaThemeManifest` v1.
 * Returns the manifest, or throws `naia_invalid_manifest*`.
 */
export function readNaiaThemeManifest(value: unknown): NaiaThemeManifest {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("naia_invalid_manifest_shape");
  }
  const raw = value as Record<string, unknown>;
  if (raw.version !== NAIA_THEME_MANIFEST_VERSION) {
    throw new Error("naia_invalid_manifest_version");
  }
  const id = cleanText(raw.id, 100);
  const name = cleanText(raw.name, 80);
  if (!id || !name) throw new Error("naia_invalid_manifest_identity");

  const manifest: NaiaThemeManifest = { version: 1, id, name };

  if (raw.mode !== undefined) {
    if (raw.mode !== "assistant" && raw.mode !== "roleplay") {
      throw new Error("naia_invalid_manifest_mode");
    }
    manifest.mode = raw.mode;
  }

  if (raw.avatar !== undefined) {
    const avatar = cleanText(raw.avatar, 200);
    if (
      !avatar ||
      !isBareFilename(avatar) ||
      !avatar.toLowerCase().endsWith(".nva")
    ) {
      throw new Error("naia_invalid_manifest_avatar");
    }
    manifest.avatar = avatar;
  }

  if (raw.nvaModel !== undefined) {
    const nvaModel = cleanText(raw.nvaModel, 96);
    if (!nvaModel || !isBareFilename(nvaModel)) {
      throw new Error("naia_invalid_manifest_nva_model");
    }
    manifest.nvaModel = nvaModel.replace(/\.nva$/i, "") || nvaModel;
  }

  if (raw.ttsProvider !== undefined) {
    if (
      raw.ttsProvider !== "edge" &&
      raw.ttsProvider !== "nextain" &&
      raw.ttsProvider !== "naia-local-voice" &&
      raw.ttsProvider !== "browser" &&
      raw.ttsProvider !== "vllm"
    ) {
      throw new Error("naia_invalid_manifest_tts_provider");
    }
    manifest.ttsProvider = raw.ttsProvider;
  }

  if (raw.ttsVoice !== undefined) {
    const ttsVoice = cleanText(raw.ttsVoice, 300);
    if (raw.ttsVoice !== "" && !ttsVoice) {
      throw new Error("naia_invalid_manifest_tts_voice");
    }
    manifest.ttsVoice = ttsVoice ?? "";
  }

  if (raw.backgrounds !== undefined) {
    if (!Array.isArray(raw.backgrounds) || raw.backgrounds.length > 20) {
      throw new Error("naia_invalid_manifest_backgrounds");
    }
    const backgrounds: NaiaThemeBackgroundDecl[] = [];
    for (const entry of raw.backgrounds) {
      if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
        throw new Error("naia_invalid_manifest_backgrounds");
      }
      const rec = entry as Record<string, unknown>;
      const bgId = cleanText(rec.id, 64);
      const label = cleanText(rec.label, 80);
      const file =
        typeof rec.file === "string" ? rec.file.trim().slice(0, 200) : "";
      if (
        !bgId ||
        !SAFE_SCENE_ID_RE.test(bgId) ||
        !label ||
        !isBareFilename(file)
      ) {
        throw new Error("naia_invalid_manifest_backgrounds");
      }
      const cue = cleanText(rec.cue, 160);
      backgrounds.push(cue ? { id: bgId, label, file, cue } : { id: bgId, label, file });
    }
    manifest.backgrounds = backgrounds;
  }

  if (raw.backgroundVideo !== undefined) {
    const backgroundVideo =
      typeof raw.backgroundVideo === "string"
        ? raw.backgroundVideo.trim().slice(0, 200)
        : "";
    if (!isBareFilename(backgroundVideo)) {
      throw new Error("naia_invalid_manifest_background_video");
    }
    manifest.backgroundVideo = backgroundVideo;
  }

  if (raw.voiceMode !== undefined) {
    if (
      raw.voiceMode !== "none" &&
      raw.voiceMode !== "base" &&
      raw.voiceMode !== "my" &&
      raw.voiceMode !== "ref"
    ) {
      throw new Error("naia_invalid_manifest_voice_mode");
    }
    manifest.voiceMode = raw.voiceMode;
  }

  if (raw.voiceId !== undefined) {
    const voiceId = cleanText(raw.voiceId, 300);
    if (raw.voiceId !== "" && !voiceId) {
      throw new Error("naia_invalid_manifest_voice_id");
    }
    manifest.voiceId = voiceId ?? "";
  }

  if (raw.voiceRef !== undefined) {
    const voiceRef =
      typeof raw.voiceRef === "string"
        ? raw.voiceRef.trim().slice(0, 200)
        : "";
    if (!isBareFilename(voiceRef) || !VOICE_REF_EXT_RE.test(voiceRef)) {
      throw new Error("naia_invalid_manifest_voice_ref");
    }
    manifest.voiceRef = voiceRef;
  }

  if (raw.voiceRefDurationSec !== undefined) {
    const duration = raw.voiceRefDurationSec;
    if (
      typeof duration !== "number" ||
      !Number.isFinite(duration) ||
      duration <= 0
    ) {
      throw new Error("naia_invalid_manifest_voice_duration");
    }
    if (duration > NAIA_MAX_VOICE_REF_DURATION_SEC) {
      throw new Error("naia_voice_ref_too_long");
    }
    manifest.voiceRefDurationSec = duration;
  }

  if (raw.characterCard !== undefined) {
    const characterCard = cleanText(raw.characterCard, 200);
    if (!characterCard || !isBareFilename(characterCard)) {
      throw new Error("naia_invalid_manifest_character_card");
    }
    manifest.characterCard = characterCard;
  }

  return manifest;
}
