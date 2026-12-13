/**
 * `.naia` ZIP bundle parser (portal `naia-package.ts` contract).
 *
 * Layout: `theme.json` (portal) or `manifest.json` (legacy), `<stem>.nva`
 * (or another `*.nva`), flat-root or `backgrounds/*` backgrounds, optional
 * flat-root `voice-ref.*`, optional `card.json` (with `extensions.naia_theme`),
 * `character-card.json` / `persona` card file.
 */

import { strFromU8, unzipSync } from "fflate";
import {
  NAIA_MAX_VOICE_REF_DURATION_SEC,
  type NaiaThemeManifest,
  readNaiaThemeManifest,
} from "./manifest.js";

export const NAIA_ZIP_MAGIC_0 = 0x50;
export const NAIA_ZIP_MAGIC_1 = 0x4b;
export const NAIA_ZIP_MAGIC_2 = 0x03;
export const NAIA_ZIP_MAGIC_3 = 0x04;

export const MAX_NAIA_ARCHIVE_BYTES = 250 * 1024 * 1024;
export const MAX_NAIA_UNZIPPED_BYTES = 350 * 1024 * 1024;
export const MAX_NAIA_VOICE_REF_BYTES = 10 * 1024 * 1024;
export const MAX_NAIA_ENTRIES = 512;

const SAFE_ENTRY_RE = /^[a-zA-Z0-9._-]+$/;
const IMAGE_EXT_RE = /\.(png|jpe?g|webp|gif|bmp)$/i;
const VIDEO_EXT_RE = /\.(mp4|webm|mov|m4v)$/i;
const VOICE_REF_EXT_RE = /\.(wav|mp3|ogg|flac|m4a)$/i;
const NVA_EXT_RE = /\.nva$/i;

export type NaiaBackgroundMediaType = "image" | "video";

export interface NaiaZipBackground {
  id: string;
  label: string;
  file: string;
  cue?: string;
  bytes: Uint8Array;
  mediaType: NaiaBackgroundMediaType;
}

export interface NaiaZipVoiceRef {
  filename: string;
  bytes: Uint8Array;
  durationSec?: number;
}

export interface NaiaZipCharacterCard {
  filename: string;
  bytes: Uint8Array;
  /** Parsed JSON value when the card file holds JSON, else raw text. */
  data: unknown;
}

export interface NaiaZipBundle {
  manifest: NaiaThemeManifest;
  nvaBytes: Uint8Array;
  nvaFilename: string;
  backgrounds: NaiaZipBackground[];
  voiceRef?: NaiaZipVoiceRef;
  characterCard?: NaiaZipCharacterCard;
}

/** ZIP local file header magic (`PK\x03\x04`). */
export function hasNaiaZipMagic(bytes: Uint8Array): boolean {
  return (
    bytes.byteLength >= 4 &&
    bytes[0] === NAIA_ZIP_MAGIC_0 &&
    bytes[1] === NAIA_ZIP_MAGIC_1 &&
    bytes[2] === NAIA_ZIP_MAGIC_2 &&
    bytes[3] === NAIA_ZIP_MAGIC_3
  );
}

function sanitizeZipEntryName(rawName: string): string | null {
  const normalized = rawName.replace(/^\.\/+/, "").trim();
  if (
    !normalized ||
    normalized.endsWith("/") ||
    normalized.includes("..") ||
    normalized.includes("\\") ||
    normalized.startsWith("/") ||
    /[\x00-\x1f\x7f]/.test(normalized)
  ) {
    return null;
  }
  const segments = normalized.split("/");
  if (segments.some((seg) => !seg || !SAFE_ENTRY_RE.test(seg))) {
    return null;
  }
  return normalized;
}

function classifyBackgroundMedia(filename: string): NaiaBackgroundMediaType | null {
  if (VIDEO_EXT_RE.test(filename)) return "video";
  if (IMAGE_EXT_RE.test(filename)) return "image";
  return null;
}

/**
 * Last-resort manifest source: portal `card.json` embeds the exact theme
 * under `data.extensions.naia_theme` (or top-level `extensions.naia_theme`).
 * Returns the validated manifest, or throws `naia_missing_manifest`.
 */
function readEmbeddedCardThemeManifest(
  byBaseName: Map<string, Uint8Array>,
): NaiaThemeManifest {
  for (const name of ["card.json", "character-card.json", "persona.json"]) {
    const bytes = byBaseName.get(name);
    if (!bytes || bytes.byteLength === 0) continue;
    let parsed: unknown;
    try {
      parsed = JSON.parse(strFromU8(bytes));
    } catch {
      continue;
    }
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) continue;
    const root = parsed as Record<string, unknown>;
    const data =
      root.data && typeof root.data === "object" && !Array.isArray(root.data)
        ? (root.data as Record<string, unknown>)
        : root;
    const extensions =
      data.extensions &&
      typeof data.extensions === "object" &&
      !Array.isArray(data.extensions)
        ? (data.extensions as Record<string, unknown>)
        : undefined;
    const embedded = extensions?.naia_theme;
    if (!embedded || typeof embedded !== "object" || Array.isArray(embedded)) {
      continue;
    }
    try {
      return readNaiaThemeManifest(embedded);
    } catch (error) {
      if (error instanceof Error && error.message.startsWith("naia_")) {
        throw error;
      }
      throw new Error("naia_invalid_manifest_json");
    }
  }
  throw new Error("naia_missing_manifest");
}

function deriveSceneId(filename: string, index: number): string {
  const stem = filename
    .replace(/\.[^.]+$/, "")
    .replace(/[^a-zA-Z0-9_-]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 48);
  return stem || `scene_${index + 1}`;
}

/**
 * Unpack and validate a `.naia` ZIP bundle.
 * Throws `naia_*` errors for magic, shape, traversal, duration, and size faults.
 */
export function parseNaiaZipBundle(zipBytes: Uint8Array): NaiaZipBundle {
  if (!hasNaiaZipMagic(zipBytes)) {
    throw new Error("naia_invalid_zip_header");
  }
  if (zipBytes.byteLength > MAX_NAIA_ARCHIVE_BYTES) {
    throw new Error("naia_archive_too_large");
  }

  let totalUnzipped = 0;
  let entryCount = 0;
  let rawEntries: Record<string, Uint8Array>;
  try {
    rawEntries = unzipSync(zipBytes, {
      filter(file) {
        entryCount += 1;
        if (entryCount > MAX_NAIA_ENTRIES) {
          throw new Error("naia_too_many_entries");
        }
        if (!sanitizeZipEntryName(file.name)) {
          throw new Error("naia_unsafe_entry_path");
        }
        totalUnzipped += file.originalSize ?? 0;
        if (totalUnzipped > MAX_NAIA_UNZIPPED_BYTES) {
          throw new Error("naia_unzipped_too_large");
        }
        return true;
      },
    });
  } catch (error) {
    if (error instanceof Error && error.message.startsWith("naia_")) {
      throw error;
    }
    throw new Error("naia_invalid_zip");
  }

  const byPath = new Map<string, Uint8Array>();
  const byBaseName = new Map<string, Uint8Array>();
  const flatRoot = new Map<string, Uint8Array>();
  for (const [rawName, bytes] of Object.entries(rawEntries)) {
    const clean = sanitizeZipEntryName(rawName);
    if (!clean) continue;
    byPath.set(clean, bytes);
    const base = clean.split("/").pop() ?? clean;
    if (!byBaseName.has(base)) byBaseName.set(base, bytes);
    if (!clean.includes("/")) flatRoot.set(clean, bytes);
  }

  // Portal `buildNaiaPackageZip` writes `theme.json` (never `manifest.json`);
  // legacy bundles write `manifest.json`. A bare `card.json` can also carry
  // the theme under `data.extensions.naia_theme` / `extensions.naia_theme`.
  const manifestBytes =
    byPath.get("manifest.json") ??
    flatRoot.get("manifest.json") ??
    byPath.get("theme.json") ??
    flatRoot.get("theme.json");
  let manifest: NaiaThemeManifest;
  if (manifestBytes) {
    try {
      manifest = readNaiaThemeManifest(JSON.parse(strFromU8(manifestBytes)));
    } catch (error) {
      if (error instanceof Error && error.message.startsWith("naia_")) {
        throw error;
      }
      throw new Error("naia_invalid_manifest_json");
    }
  } else {
    manifest = readEmbeddedCardThemeManifest(byBaseName);
  }

  const declaredAvatar = manifest.avatar?.trim();
  const declaredStem = manifest.nvaModel?.trim();
  const declaredStemFile =
    declaredStem && !declaredStem.toLowerCase().endsWith(".nva")
      ? `${declaredStem}.nva`
      : declaredStem;
  const nvaFilename =
    (declaredAvatar && byBaseName.has(declaredAvatar) ? declaredAvatar : undefined) ??
    (declaredStemFile && byBaseName.has(declaredStemFile)
      ? declaredStemFile
      : undefined) ??
    (byBaseName.has("avatar.nva") ? "avatar.nva" : undefined) ??
    Array.from(byBaseName.keys()).find((name) => NVA_EXT_RE.test(name));
  const nvaBytes = nvaFilename ? byBaseName.get(nvaFilename) : undefined;
  if (!nvaFilename || !nvaBytes || nvaBytes.byteLength === 0) {
    throw new Error("naia_missing_nva");
  }

  const backgrounds: NaiaZipBackground[] = [];
  const seenFiles = new Set<string>();
  const declared = manifest.backgrounds ?? [];
  for (let i = 0; i < Math.min(declared.length, 20); i += 1) {
    const decl = declared[i]!;
    const mediaType = classifyBackgroundMedia(decl.file);
    const bytes =
      byPath.get(`backgrounds/${decl.file}`) ?? byBaseName.get(decl.file);
    if (!mediaType || !bytes || bytes.byteLength === 0) continue;
    seenFiles.add(decl.file);
    backgrounds.push({
      id: decl.id || deriveSceneId(decl.file, i),
      label: decl.label || decl.id || deriveSceneId(decl.file, i),
      file: decl.file,
      ...(decl.cue ? { cue: decl.cue } : {}),
      bytes,
      mediaType,
    });
  }

  const defaultBg = manifest.backgroundVideo ?? declared[0]?.file;
  if (defaultBg && !seenFiles.has(defaultBg)) {
    const mediaType = classifyBackgroundMedia(defaultBg);
    const bytes =
      byPath.get(`backgrounds/${defaultBg}`) ?? byBaseName.get(defaultBg);
    if (mediaType && bytes && bytes.byteLength > 0) {
      backgrounds.unshift({
        id: deriveSceneId(defaultBg, backgrounds.length),
        label: deriveSceneId(defaultBg, backgrounds.length),
        file: defaultBg,
        bytes,
        mediaType,
      });
    }
  }

  let voiceRef: NaiaZipVoiceRef | undefined;
  const declaredVoiceRef = manifest.voiceRef?.trim();
  const voiceCandidate =
    (declaredVoiceRef && flatRoot.has(declaredVoiceRef) ? declaredVoiceRef : undefined) ??
    (declaredVoiceRef && byBaseName.has(declaredVoiceRef) ? declaredVoiceRef : undefined) ??
    Array.from(flatRoot.keys()).find((name) => VOICE_REF_EXT_RE.test(name));
  if (voiceCandidate) {
    const bytes = flatRoot.get(voiceCandidate) ?? byBaseName.get(voiceCandidate);
    if (bytes && bytes.byteLength > 0) {
      if (bytes.byteLength > MAX_NAIA_VOICE_REF_BYTES) {
        throw new Error("naia_voice_ref_too_large");
      }
      const durationSec = manifest.voiceRefDurationSec;
      if (
        durationSec !== undefined &&
        durationSec > NAIA_MAX_VOICE_REF_DURATION_SEC
      ) {
        throw new Error("naia_voice_ref_too_long");
      }
      voiceRef = {
        filename: voiceCandidate,
        bytes,
        ...(durationSec !== undefined ? { durationSec } : {}),
      };
    }
  } else if (
    manifest.voiceRefDurationSec !== undefined &&
    manifest.voiceRefDurationSec > NAIA_MAX_VOICE_REF_DURATION_SEC
  ) {
    throw new Error("naia_voice_ref_too_long");
  }

  let characterCard: NaiaZipCharacterCard | undefined;
  const declaredCard = manifest.characterCard?.trim();
  const cardFilename =
    (declaredCard && byBaseName.has(declaredCard) ? declaredCard : undefined) ??
    (byBaseName.has("character-card.json") ? "character-card.json" : undefined) ??
    (byBaseName.has("card.json") ? "card.json" : undefined) ??
    (byBaseName.has("persona.json") ? "persona.json" : undefined) ??
    (flatRoot.has("persona") ? "persona" : undefined);
  if (cardFilename) {
    const bytes = byBaseName.get(cardFilename);
    if (bytes && bytes.byteLength > 0) {
      let data: unknown;
      try {
        data = JSON.parse(strFromU8(bytes));
      } catch {
        data = strFromU8(bytes);
      }
      characterCard = { filename: cardFilename, bytes, data };
    }
  }

  return {
    manifest,
    nvaBytes,
    nvaFilename,
    backgrounds,
    ...(voiceRef ? { voiceRef } : {}),
    ...(characterCard ? { characterCard } : {}),
  };
}
