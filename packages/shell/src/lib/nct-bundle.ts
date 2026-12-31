import { strFromU8, unzipSync } from "fflate";
import {
	type NormalizedCharacterCard,
	parseCharacterCardJsonText,
} from "../apps/charcard/card-parser";
import type {
	CharacterTheme,
	CharacterThemeBackground,
} from "./character-theme";

export const MAX_NCT_ARCHIVE_BYTES = 250 * 1024 * 1024;
export const MAX_NCT_UNZIPPED_BYTES = 350 * 1024 * 1024;
export const MAX_NCT_VOICE_REF_BYTES = 10 * 1024 * 1024;
export const MAX_NCT_ENTRIES = 512;

const IMAGE_EXT_RE = /\.(png|jpe?g|webp|gif|avif)$/i;
const VIDEO_EXT_RE = /\.(mp4|webm|mov|m4v)$/i;
const VOICE_REF_EXT_RE = /\.(wav|mp3|ogg|flac|m4a)$/i;
const SAFE_ENTRY_RE = /^[a-zA-Z0-9._-]+$/;
const SAFE_SCENE_ID_RE = /^[a-zA-Z0-9_-]{1,64}$/;

export interface ExtractedNctBackground {
	id: string;
	label: string;
	cue?: string;
	filename: string;
	mediaType: "image" | "video";
	bytes: Uint8Array;
}

export interface ExtractedNctVoiceRef {
	filename: string;
	bytes: Uint8Array;
	durationSec?: number;
}

export interface ParsedNctArchive {
	theme: CharacterTheme;
	nva?: {
		filename: string;
		modelName: string;
		bytes: Uint8Array;
	};
	backgrounds: ExtractedNctBackground[];
	characterCard?: NormalizedCharacterCard;
	/** Optional flat-root reference voice clip (e.g. `voice-ref.wav`, 24kHz mono 16-bit PCM WAV). */
	voiceRef?: ExtractedNctVoiceRef;
}

function classifyBackgroundMedia(filename: string): "image" | "video" | null {
	if (VIDEO_EXT_RE.test(filename)) return "video";
	if (IMAGE_EXT_RE.test(filename)) return "image";
	return null;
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

function deriveSceneIdFromFilename(filename: string, index: number): string {
	const stem = filename
		.replace(/\.[^.]+$/, "")
		.replace(/[^a-zA-Z0-9_-]+/g, "_")
		.replace(/^_+|_+$/g, "")
		.slice(0, 48);
	return stem && SAFE_SCENE_ID_RE.test(stem) ? stem : `scene_${index + 1}`;
}

export function scopedNctBackgroundFilename(
	themeId: string,
	filename: string,
): string {
	const safeTheme = themeId
		.replace(/[^a-zA-Z0-9_-]+/g, "_")
		.replace(/^_+|_+$/g, "")
		.slice(0, 48);
	const cleanFile = filename.split(/[\\/]/).pop() ?? filename;
	if (!safeTheme || cleanFile.startsWith(`${safeTheme}__`)) {
		return cleanFile;
	}
	return `${safeTheme}__${cleanFile}`;
}

/**
 * Unpack and validate a `.nct` (Naia Character Theme) ZIP bundle.
 * Supports single `backgroundVideo` (image or video) as well as multi-scene `backgrounds[]`.
 */
export function parseNctArchive(zipBytes: Uint8Array): ParsedNctArchive {
	if (zipBytes.byteLength === 0) {
		throw new Error("nct_empty_archive");
	}
	if (zipBytes.byteLength > MAX_NCT_ARCHIVE_BYTES) {
		throw new Error("nct_archive_too_large");
	}

	let totalUnzipped = 0;
	let entryCount = 0;
	let rawEntries: Record<string, Uint8Array>;
	try {
		rawEntries = unzipSync(zipBytes, {
			filter(file) {
				entryCount += 1;
				if (entryCount > MAX_NCT_ENTRIES) {
					throw new Error("nct_too_many_entries");
				}
				if (!sanitizeZipEntryName(file.name)) {
					throw new Error("nct_unsafe_entry_path");
				}
				totalUnzipped += file.originalSize ?? 0;
				if (totalUnzipped > MAX_NCT_UNZIPPED_BYTES) {
					throw new Error("nct_unzipped_too_large");
				}
				return true;
			},
		});
	} catch (err) {
		if (err instanceof Error && err.message.startsWith("nct_")) {
			throw err;
		}
		throw new Error("nct_invalid_zip");
	}

	const byBaseName = new Map<string, Uint8Array>();
	const flatRootEntries = new Map<string, Uint8Array>();
	for (const [rawName, bytes] of Object.entries(rawEntries)) {
		const clean = sanitizeZipEntryName(rawName);
		if (!clean) continue;
		const base = clean.split("/").pop() ?? clean;
		byBaseName.set(base, bytes);
		if (!clean.includes("/")) {
			flatRootEntries.set(clean, bytes);
		}
	}

	// Optional embedded character card JSON (SillyTavern CCv2/CCv3)
	let characterCard: NormalizedCharacterCard | undefined;
	let cardExtensionTheme: Record<string, unknown> | undefined;
	const cardBytes =
		byBaseName.get("card.json") ?? byBaseName.get("character.json");
	if (cardBytes) {
		const cardText = strFromU8(cardBytes);
		const parsedCard = parseCharacterCardJsonText(cardText, "json");
		if (parsedCard.ok) {
			characterCard = parsedCard.card;
		}
		try {
			const rawCardObj = JSON.parse(cardText) as Record<string, unknown>;
			const dataObj =
				rawCardObj?.data && typeof rawCardObj.data === "object"
					? (rawCardObj.data as Record<string, unknown>)
					: rawCardObj;
			const ext =
				dataObj?.extensions && typeof dataObj.extensions === "object"
					? (dataObj.extensions as Record<string, unknown>)
					: undefined;
			const naiaTheme = ext?.naia_theme ?? ext?.naia_studio;
			if (naiaTheme && typeof naiaTheme === "object" && !Array.isArray(naiaTheme)) {
				cardExtensionTheme = naiaTheme as Record<string, unknown>;
			}
		} catch {
			// Ignore malformed card JSON; theme.json may still be valid.
		}
	}

	const themeBytes = byBaseName.get("theme.json");
	let rawTheme: unknown = cardExtensionTheme;
	if (themeBytes) {
		try {
			rawTheme = JSON.parse(strFromU8(themeBytes));
		} catch {
			throw new Error("nct_invalid_theme_json");
		}
	}
	if (!rawTheme) {
		throw new Error("nct_missing_theme_json");
	}

	if (typeof rawTheme !== "object" || Array.isArray(rawTheme)) {
		throw new Error("nct_invalid_theme_json");
	}
	const t = rawTheme as Record<string, unknown>;
	const resolvedVersion = t.version ?? 1;
	const resolvedId =
		typeof t.id === "string" && t.id.trim()
			? t.id.trim()
			: characterCard?.name
				? deriveSceneIdFromFilename(characterCard.name, 0)
				: "";
	const resolvedName =
		typeof t.name === "string" && t.name.trim()
			? t.name.trim()
			: characterCard?.name ?? "";
	const firstNvaFile = Array.from(byBaseName.keys()).find((name) =>
		name.toLowerCase().endsWith(".nva"),
	);
	const resolvedNvaModel =
		typeof t.nvaModel === "string" && t.nvaModel.trim()
			? t.nvaModel.trim()
			: firstNvaFile
				? firstNvaFile.replace(/\.nva$/i, "")
				: "";

	if (
		resolvedVersion !== 1 ||
		!resolvedId ||
		!resolvedName ||
		!resolvedNvaModel
	) {
		throw new Error("nct_invalid_theme_schema");
	}

	const nvaModelStem = resolvedNvaModel.replace(/\.nva$/i, "");
	const ttsProvider =
		typeof t.ttsProvider === "string" &&
		[
			"edge",
			"nextain",
			"naia-local-voice",
			"browser",
			"vllm",
			"pulip",
		].includes(t.ttsProvider)
			? (t.ttsProvider as CharacterTheme["ttsProvider"])
			: "nextain";
	const ttsVoice =
		typeof t.ttsVoice === "string" ? t.ttsVoice.trim().slice(0, 300) : "";

	// Locate .nva binary
	let nva: ParsedNctArchive["nva"];
	const preferredNvaFilename = `${nvaModelStem}.nva`;
	const matchedNvaBytes =
		byBaseName.get(preferredNvaFilename) ??
		Array.from(byBaseName.entries()).find(([name]) =>
			name.toLowerCase().endsWith(".nva"),
		)?.[1];
	const matchedNvaFilename = byBaseName.has(preferredNvaFilename)
		? preferredNvaFilename
		: Array.from(byBaseName.keys()).find((name) =>
				name.toLowerCase().endsWith(".nva"),
			);
	if (matchedNvaBytes && matchedNvaFilename) {
		nva = {
			filename: matchedNvaFilename,
			modelName: matchedNvaFilename.replace(/\.nva$/i, ""),
			bytes: matchedNvaBytes,
		};
	}

	// Extract backgrounds[] and/or legacy single backgroundVideo
	const backgrounds: ExtractedNctBackground[] = [];
	const seenBgFiles = new Set<string>();
	const declaredScenes: CharacterThemeBackground[] = [];

	if (Array.isArray(t.backgrounds)) {
		for (let i = 0; i < Math.min(t.backgrounds.length, 20); i++) {
			const entry = t.backgrounds[i];
			if (!entry || typeof entry !== "object") continue;
			const rec = entry as Record<string, unknown>;
			const file = typeof rec.file === "string" ? rec.file.trim() : "";
			if (!file || /[\\/]/.test(file)) continue;
			const mediaType = classifyBackgroundMedia(file);
			const bytes = byBaseName.get(file);
			if (!mediaType || !bytes) continue;
			const id =
				typeof rec.id === "string" && SAFE_SCENE_ID_RE.test(rec.id.trim())
					? rec.id.trim()
					: deriveSceneIdFromFilename(file, i);
			const label =
				typeof rec.label === "string" && rec.label.trim()
					? rec.label.trim().slice(0, 80)
					: id;
			const cue =
				typeof rec.cue === "string" && rec.cue.trim()
					? rec.cue.trim().slice(0, 160)
					: undefined;
			seenBgFiles.add(file);
			declaredScenes.push({ id, label, file, ...(cue ? { cue } : {}) });
			backgrounds.push({
				id,
				label,
				...(cue ? { cue } : {}),
				filename: file,
				mediaType,
				bytes,
			});
		}
	}

	const defaultBgFile =
		typeof t.backgroundVideo === "string" &&
		t.backgroundVideo.trim() &&
		!/[\\/]/.test(t.backgroundVideo.trim())
			? t.backgroundVideo.trim()
			: declaredScenes[0]?.file;

	if (defaultBgFile && !seenBgFiles.has(defaultBgFile)) {
		const mediaType = classifyBackgroundMedia(defaultBgFile);
		const bytes = byBaseName.get(defaultBgFile);
		if (mediaType && bytes) {
			const id = deriveSceneIdFromFilename(defaultBgFile, backgrounds.length);
			seenBgFiles.add(defaultBgFile);
			declaredScenes.unshift({ id, label: id, file: defaultBgFile });
			backgrounds.unshift({
				id,
				label: id,
				filename: defaultBgFile,
				mediaType,
				bytes,
			});
		}
	}

	const mode =
		t.mode === "roleplay" || t.mode === "assistant" ? t.mode : "assistant";

	// Optional flat-root reference voice file (e.g. "voice-ref.wav").
	// Directory entries / nested paths are strictly ignored to uphold flat ZIP safety.
	let voiceRef: ExtractedNctVoiceRef | undefined;
	const declaredVoiceRef =
		typeof t.voiceRef === "string" &&
		t.voiceRef.trim() &&
		!/[\\/]/.test(t.voiceRef.trim()) &&
		VOICE_REF_EXT_RE.test(t.voiceRef.trim())
			? t.voiceRef.trim()
			: undefined;
	const voiceRefCandidate =
		declaredVoiceRef ??
		(flatRootEntries.has("voice-ref.wav") ? "voice-ref.wav" : undefined);
	if (voiceRefCandidate) {
		const refBytes = flatRootEntries.get(voiceRefCandidate);
		if (
			refBytes &&
			refBytes.byteLength > 0 &&
			refBytes.byteLength <= MAX_NCT_VOICE_REF_BYTES
		) {
			const rawDuration = t.voiceRefDurationSec;
			const durationSec =
				typeof rawDuration === "number" &&
				Number.isFinite(rawDuration) &&
				rawDuration > 0 &&
				rawDuration <= 60
					? rawDuration
					: undefined;
			voiceRef = {
				filename: voiceRefCandidate,
				bytes: refBytes,
				...(durationSec !== undefined ? { durationSec } : {}),
			};
		}
	}

	const theme: CharacterTheme = {
		version: 1,
		id: resolvedId.slice(0, 100),
		name: resolvedName.slice(0, 80),
		nvaModel: nva?.modelName ?? nvaModelStem,
		ttsProvider,
		ttsVoice,
		mode,
		...(defaultBgFile ? { backgroundVideo: defaultBgFile } : {}),
		...(declaredScenes.length > 0 ? { backgrounds: declaredScenes } : {}),
		...(voiceRef ? { voiceRef: voiceRef.filename } : {}),
		...(voiceRef?.durationSec !== undefined
			? { voiceRefDurationSec: voiceRef.durationSec }
			: {}),
	};

	return {
		theme,
		...(nva ? { nva } : {}),
		backgrounds,
		...(characterCard ? { characterCard } : {}),
		...(voiceRef ? { voiceRef } : {}),
	};
}

const SCENE_TAG_RE = /\[(?:bg|scene)\s*:\s*([a-zA-Z0-9_-]{1,64})\s*\]/gi;

/**
 * Extract the last `[bg:<id>]` / `[scene:<id>]` directive from assistant text
 * and return clean user-visible text with all scene tags stripped.
 */
export function extractSceneTag(text: string): {
	sceneId: string | null;
	cleanText: string;
} {
	if (!text) return { sceneId: null, cleanText: "" };
	let sceneId: string | null = null;
	const cleanText = text
		.replace(SCENE_TAG_RE, (_match, rawId: string) => {
			sceneId = rawId.trim();
			return "";
		})
		.replace(/^\s+/, "");
	return { sceneId, cleanText };
}

/**
 * Match a scene ID or label against the active theme's registered backgrounds.
 */
export function resolveSceneBackgroundFile(
	backgrounds: readonly CharacterThemeBackground[] | undefined,
	sceneQuery: string,
): CharacterThemeBackground | null {
	if (!backgrounds || backgrounds.length === 0) return null;
	const needle = sceneQuery.trim().toLowerCase();
	if (!needle) return null;
	return (
		backgrounds.find((bg) => bg.id.toLowerCase() === needle) ??
		backgrounds.find((bg) => bg.label.toLowerCase() === needle) ??
		null
	);
}

/**
 * Build a concise system-prompt snippet instructing the character how to switch
 * between multiple registered `.nct` scene backgrounds using `[bg:<id>]`.
 */
export function buildScenePromptInstruction(
	backgrounds: readonly CharacterThemeBackground[] | undefined,
): string {
	if (!backgrounds || backgrounds.length < 2) return "";
	const lines = backgrounds.map((bg) =>
		bg.cue ? `- ${bg.id} (${bg.label}: ${bg.cue})` : `- ${bg.id} (${bg.label})`,
	);
	return [
		"Visual backdrop wallpapers available in the Naia app UI (meta-cognition: these are decorative virtual backdrops, NOT a real physical location or forced roleplay scenario; stay grounded in the user's real context and switch backdrops with [bg:<id>] only when the mood or topic naturally shifts):",
		...lines,
	].join("\n");
}
