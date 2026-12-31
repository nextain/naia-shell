/**
 * Unified OPFS + Master Bridge asset storage for custom browser voice models
 * (`.onnx` / `.onnx.gz`, PulipTTS / TinyVocaEmotion compatible).
 *
 * Files live under `naia-settings/voice-models/` via `getWebFs()`:
 * - Standalone web (`dev.naia.land/app`): stored in browser OPFS
 * - Paired Master Bridge (`LocalBridgeWebFs` active): stored in the bridge
 *   workspace under `naia-settings/voice-models/` and auto-synced across devices.
 */

import { isKioskDemo } from "../kiosk-demo/flag";
import { Logger } from "../logger";
import { webAdkOpfsPath } from "../web-runtime/web-adk-path";
import {
	hasParentDirectorySegment,
	isBenignWebSettingsListError,
	isNotFoundError,
} from "../web-runtime/web-adk-policy";
import {
	getOpfsWebFs,
	getWebFs,
	isLocalBridgeWebFsActive,
	type WebFs,
} from "../web-runtime/web-fs";
import { WEB_SETTINGS_ASSETS_CHANGED_EVENT } from "../web-runtime/web-nva-archive";
import { isWebSettingsAssetImportSupported } from "../web-runtime/web-settings-assets";

const TAG = "custom-browser-voice-store";

export const CUSTOM_BROWSER_VOICE_PREFIX = "custom:";
export const CUSTOM_BROWSER_VOICE_SUBDIR = "naia-settings/voice-models";

/** Max `.onnx.gz` upload size: 25 MiB. */
export const CUSTOM_BROWSER_VOICE_MAX_ONNX_GZ_BYTES = 25 * 1024 * 1024;
/** Max uncompressed `.onnx` upload size: 40 MiB. */
export const CUSTOM_BROWSER_VOICE_MAX_ONNX_BYTES = 40 * 1024 * 1024;

export type CustomBrowserVoiceEmotionPresetId =
	| "neutral"
	| "joy"
	| "anger"
	| "sadness"
	| "fear";

export const CUSTOM_BROWSER_VOICE_EMOTION_PRESETS: Readonly<
	Record<
		CustomBrowserVoiceEmotionPresetId,
		readonly [number, number, number, number]
	>
> = Object.freeze({
	neutral: [0, 0, 0, 0] as const,
	joy: [1, 0, 0, 0] as const,
	anger: [0, 1, 0, 0] as const,
	sadness: [0, 0, 1, 0] as const,
	fear: [0, 0, 0, 1] as const,
});

export const DEFAULT_CUSTOM_BROWSER_VOICE_EMOTIONS: readonly CustomBrowserVoiceEmotionPresetId[] =
	Object.freeze(["neutral", "joy", "anger", "sadness", "fear"] as const);

export type CustomBrowserVoiceStorageKind = "opfs" | "bridge";

export interface CustomBrowserVoiceSpeaker {
	id: number;
	name: string;
}

export interface CustomBrowserVoiceMetadata {
	id: string;
	displayName: string;
	fileName: string;
	sizeBytes: number;
	supportsEmotion: boolean;
	voiceCount: number;
	defaultSpeakerIndex: number;
	packName?: string;
	speakers?: CustomBrowserVoiceSpeaker[];
	emotions?: CustomBrowserVoiceEmotionPresetId[];
	sha256Prefix: string;
	createdAt: number;
}

export interface CustomBrowserVoiceInspectionResult {
	ok: boolean;
	supportsEmotion: boolean;
	voiceCount: number;
	defaultSpeakerIndex: number;
	packName?: string;
	speakers?: CustomBrowserVoiceSpeaker[];
	emotions?: CustomBrowserVoiceEmotionPresetId[];
	inputNames?: string[];
	outputNames?: string[];
	error?: string;
}

export interface ParsedCustomBrowserVoice {
	modelId: string;
	speakerIndex?: number;
}

export type CustomBrowserVoiceErrorCode =
	| "unsupported"
	| "too_large"
	| "invalid_filename"
	| "invalid_model"
	| "unsupported_browser"
	| "quota"
	| "write_failed";

export class CustomBrowserVoiceError extends Error {
	constructor(
		readonly code: CustomBrowserVoiceErrorCode,
		message?: string,
	) {
		super(message ?? code);
		this.name = "CustomBrowserVoiceError";
	}
}

export interface CustomBrowserVoiceStoreDeps {
	fs?: WebFs;
	inspectBytes?: (
		bytes: Uint8Array,
		opts?: { fileName?: string },
	) => Promise<CustomBrowserVoiceInspectionResult>;
	onInvalidateModel?: (modelId: string) => void;
	allowWithoutStorageCheck?: boolean;
}

const SAFE_MODEL_ID_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/;
const UNSAFE_FILENAME_CHAR_RE =
	/[\\/\x00-\x1f\x7f\u200e-\u200f\u202a-\u202e\u2066-\u2069\ufeff]/;
const UNSAFE_LABEL_CHARS_RE =
	/[\u0000-\u001f\u007f\u200e\u200f\u202a-\u202e\u2066-\u2069]/g;
const ENCODED_TRAVERSAL_RE = /%(?:2e|2f|5c)/i;
const VALID_EMOTION_PRESET_SET = new Set<CustomBrowserVoiceEmotionPresetId>([
	"neutral",
	"joy",
	"anger",
	"sadness",
	"fear",
]);

function sanitizeMetadataLabel(raw: unknown, maxLen: number): string {
	if (typeof raw !== "string") return "";
	return raw.replace(UNSAFE_LABEL_CHARS_RE, "").trim().slice(0, maxLen);
}

function normalizeMetadataSpeakers(
	raw: unknown,
	voiceCount: number,
): CustomBrowserVoiceSpeaker[] | undefined {
	if (!Array.isArray(raw)) return undefined;
	const seen = new Map<number, CustomBrowserVoiceSpeaker>();
	for (const entry of raw) {
		if (!entry || typeof entry !== "object") continue;
		const id = (entry as { id?: unknown }).id;
		if (
			typeof id !== "number" ||
			!Number.isInteger(id) ||
			id < 0 ||
			id >= voiceCount ||
			id >= 64
		) {
			continue;
		}
		if (seen.has(id)) continue;
		const name = sanitizeMetadataLabel((entry as { name?: unknown }).name, 64);
		if (!name) continue;
		seen.set(id, { id, name });
	}
	if (seen.size === 0) return undefined;
	return Array.from(seen.values()).sort((a, b) => a.id - b.id);
}

function normalizeMetadataEmotions(
	raw: unknown,
): CustomBrowserVoiceEmotionPresetId[] | undefined {
	if (!Array.isArray(raw)) return undefined;
	const seen = new Set<CustomBrowserVoiceEmotionPresetId>();
	const out: CustomBrowserVoiceEmotionPresetId[] = [];
	for (const item of raw) {
		if (
			typeof item === "string" &&
			VALID_EMOTION_PRESET_SET.has(item as CustomBrowserVoiceEmotionPresetId) &&
			!seen.has(item as CustomBrowserVoiceEmotionPresetId)
		) {
			const emotionId = item as CustomBrowserVoiceEmotionPresetId;
			seen.add(emotionId);
			out.push(emotionId);
		}
	}
	return out.length > 0 ? out : undefined;
}

/** Look up a speaker's display name from `naia.voice_pack` metadata, or `null` if unavailable. */
export function getCustomBrowserVoiceSpeakerName(
	model: Pick<CustomBrowserVoiceMetadata, "speakers"> | null | undefined,
	speakerIdx: number,
): string | null {
	if (!model || !Array.isArray(model.speakers)) return null;
	const found = model.speakers.find((s) => s.id === speakerIdx);
	const name = found?.name?.trim();
	return name ? name : null;
}

function voiceModelsRelDir(): string {
	return webAdkOpfsPath(CUSTOM_BROWSER_VOICE_SUBDIR);
}

/** Whether active WebFs points to Master Bridge workspace or browser OPFS. */
export function getCustomBrowserVoiceStorageKind(): CustomBrowserVoiceStorageKind {
	return isLocalBridgeWebFsActive() ? "bridge" : "opfs";
}

/** Whether uploading/storing custom browser voice models is supported in this environment. */
export function isCustomBrowserVoiceStorageSupported(): boolean {
	return isWebSettingsAssetImportSupported();
}

/** Returns true if a `ttsVoice` string targets an uploaded custom browser voice model. */
export function isCustomBrowserVoiceId(voice?: string | null): boolean {
	return parseCustomBrowserVoiceId(voice) !== null;
}

/**
 * Parse `"custom:<modelId>"` or `"custom:<modelId>:<speakerIdx>"`.
 * Returns `null` for built-in voices or malformed/unsafe identifiers.
 */
export function parseCustomBrowserVoiceId(
	voice?: string | null,
): ParsedCustomBrowserVoice | null {
	if (typeof voice !== "string") return null;
	const trimmed = voice.trim();
	if (!trimmed.startsWith(CUSTOM_BROWSER_VOICE_PREFIX)) return null;
	const rest = trimmed.slice(CUSTOM_BROWSER_VOICE_PREFIX.length);
	if (!rest) return null;
	const parts = rest.split(":");
	if (parts.length > 2) return null;
	const modelId = parts[0] ?? "";
	if (!SAFE_MODEL_ID_RE.test(modelId)) return null;
	if (parts.length === 1) {
		return { modelId };
	}
	const rawIdx = parts[1] ?? "";
	if (!/^\d+$/.test(rawIdx)) return null;
	const speakerIndex = Number.parseInt(rawIdx, 10);
	if (!Number.isSafeInteger(speakerIndex) || speakerIndex < 0 || speakerIndex > 64) {
		return null;
	}
	return { modelId, speakerIndex };
}

/** Format a custom voice selector (`"custom:<modelId>"` or `"custom:<modelId>:<speakerIdx>"`). */
export function formatCustomBrowserVoiceId(
	modelId: string,
	speakerIndex?: number,
): string {
	if (!SAFE_MODEL_ID_RE.test(modelId)) {
		throw new CustomBrowserVoiceError(
			"invalid_filename",
			`Invalid custom voice model id: ${modelId}`,
		);
	}
	if (
		typeof speakerIndex === "number" &&
		Number.isInteger(speakerIndex) &&
		speakerIndex >= 0
	) {
		return `${CUSTOM_BROWSER_VOICE_PREFIX}${modelId}:${speakerIndex}`;
	}
	return `${CUSTOM_BROWSER_VOICE_PREFIX}${modelId}`;
}

/**
 * Validate and sanitize an uploaded filename against path traversal, null/control
 * characters, bidi overrides, and extension whitelist (`.onnx.gz` or `.onnx`).
 */
export function sanitizeCustomVoiceFileName(rawName: string): {
	baseId: string;
	ext: ".onnx.gz" | ".onnx";
	displayName: string;
} {
	if (typeof rawName !== "string") {
		throw new CustomBrowserVoiceError(
			"invalid_filename",
			"Missing voice model filename",
		);
	}
	const trimmed = rawName.trim();
	if (
		!trimmed ||
		trimmed === "." ||
		trimmed === ".." ||
		hasParentDirectorySegment(trimmed) ||
		UNSAFE_FILENAME_CHAR_RE.test(trimmed) ||
		ENCODED_TRAVERSAL_RE.test(trimmed)
	) {
		throw new CustomBrowserVoiceError(
			"invalid_filename",
			`Unsafe voice model filename: ${rawName}`,
		);
	}
	const lower = trimmed.toLowerCase();
	let ext: ".onnx.gz" | ".onnx";
	let stem: string;
	if (lower.endsWith(".onnx.gz")) {
		ext = ".onnx.gz";
		stem = trimmed.slice(0, -".onnx.gz".length);
	} else if (lower.endsWith(".onnx")) {
		ext = ".onnx";
		stem = trimmed.slice(0, -".onnx".length);
	} else {
		throw new CustomBrowserVoiceError(
			"unsupported",
			`Unsupported voice model file extension: ${trimmed}`,
		);
	}
	const cleanStem = stem.trim();
	if (!cleanStem || cleanStem === "." || cleanStem === "..") {
		throw new CustomBrowserVoiceError(
			"invalid_filename",
			`Invalid voice model stem: ${trimmed}`,
		);
	}
	const asciiSlug = cleanStem
		.toLowerCase()
		.replace(/[^a-z0-9_-]+/g, "-")
		.replace(/-+/g, "-")
		.replace(/^[-_]+|[-_]+$/g, "")
		.slice(0, 56);
	const baseId = asciiSlug && /^[a-z0-9]/.test(asciiSlug) ? asciiSlug : "voice";
	const displayName = cleanStem.slice(0, 80);
	return { baseId, ext, displayName };
}

/** Validate uploaded size against extension-specific byte limits. */
export function validateCustomVoiceSize(
	sizeBytes: number,
	ext: ".onnx.gz" | ".onnx",
): void {
	if (!Number.isFinite(sizeBytes) || sizeBytes <= 0) {
		throw new CustomBrowserVoiceError(
			"invalid_model",
			"Voice model file is empty",
		);
	}
	const limit =
		ext === ".onnx.gz"
			? CUSTOM_BROWSER_VOICE_MAX_ONNX_GZ_BYTES
			: CUSTOM_BROWSER_VOICE_MAX_ONNX_BYTES;
	if (sizeBytes > limit) {
		throw new CustomBrowserVoiceError(
			"too_large",
			`Voice model exceeds ${Math.round(limit / (1024 * 1024))} MiB limit`,
		);
	}
}

async function computeSha256Prefix(bytes: Uint8Array): Promise<string> {
	try {
		if (
			typeof crypto !== "undefined" &&
			typeof crypto.subtle?.digest === "function"
		) {
			const copy = new Uint8Array(bytes.byteLength);
			copy.set(bytes);
			const digest = await crypto.subtle.digest("SHA-256", copy.buffer);
			const arr = new Uint8Array(digest);
			let hex = "";
			for (let i = 0; i < 6 && i < arr.length; i++) {
				hex += arr[i].toString(16).padStart(2, "0");
			}
			return hex;
		}
	} catch {
		// Fall through to deterministic FNV-1a digest
	}
	let h1 = 0x811c9dc5;
	let h2 = 0x01000193;
	for (let i = 0; i < bytes.length; i++) {
		h1 ^= bytes[i];
		h1 = Math.imul(h1, 0x01000193);
		h2 ^= bytes[i] ^ (i & 0xff);
		h2 = Math.imul(h2, 0x01000193);
	}
	return (
		(h1 >>> 0).toString(16).padStart(8, "0") +
		(h2 >>> 0).toString(16).padStart(8, "0")
	).slice(0, 12);
}

async function listVoiceDirFileNames(fs: WebFs): Promise<string[]> {
	const relDir = voiceModelsRelDir();
	try {
		if (typeof fs.listItems === "function") {
			const items = await fs.listItems(relDir);
			return items
				.filter((item) => item.kind === "file" && !item.name.startsWith("."))
				.map((item) => item.name);
		}
		if (typeof fs.listEntries === "function") {
			const entries = await fs.listEntries(relDir);
			return entries.filter((name) => !name.startsWith("."));
		}
		return [];
	} catch (error) {
		if (isBenignWebSettingsListError(error)) return [];
		throw error;
	}
}

async function allocateUniqueModelId(
	fs: WebFs,
	baseId: string,
	shaPrefix: string,
): Promise<string> {
	const existing = new Set(
		(await listVoiceDirFileNames(fs)).map((n) => n.toLowerCase()),
	);
	const initial =
		baseId === "voice" ? `voice-${shaPrefix.slice(0, 8)}` : baseId;
	const hasCollision = (candidate: string) =>
		existing.has(`${candidate}.onnx.gz`) ||
		existing.has(`${candidate}.onnx`) ||
		existing.has(`${candidate}.meta.json`);
	if (!hasCollision(initial)) return initial;
	for (let i = 2; i < 1000; i++) {
		const suffix = `-${i}`;
		const candidate = `${initial.slice(0, 64 - suffix.length)}${suffix}`;
		if (!hasCollision(candidate)) return candidate;
	}
	return `${initial.slice(0, 50)}-${Date.now().toString(36)}`;
}

function normalizeMetadata(
	raw: unknown,
	fallbackId: string,
	fallbackFileName: string,
): CustomBrowserVoiceMetadata | null {
	if (!raw || typeof raw !== "object") return null;
	const rec = raw as Record<string, unknown>;
	const id =
		typeof rec.id === "string" && SAFE_MODEL_ID_RE.test(rec.id)
			? rec.id
			: fallbackId;
	if (!SAFE_MODEL_ID_RE.test(id)) return null;
	const fileName =
		typeof rec.fileName === "string" &&
		(rec.fileName === `${id}.onnx.gz` || rec.fileName === `${id}.onnx`)
			? rec.fileName
			: fallbackFileName;
	const displayName =
		typeof rec.displayName === "string" && rec.displayName.trim()
			? rec.displayName.trim().slice(0, 80)
			: id;
	const sizeBytes =
		typeof rec.sizeBytes === "number" &&
		Number.isFinite(rec.sizeBytes) &&
		rec.sizeBytes >= 0
			? rec.sizeBytes
			: 0;
	const supportsEmotion = rec.supportsEmotion === true;
	const voiceCount =
		typeof rec.voiceCount === "number" &&
		Number.isInteger(rec.voiceCount) &&
		rec.voiceCount >= 1 &&
		rec.voiceCount <= 64
			? rec.voiceCount
			: 1;
	const rawDefaultSpeaker =
		typeof rec.defaultSpeakerIndex === "number" &&
		Number.isInteger(rec.defaultSpeakerIndex)
			? rec.defaultSpeakerIndex
			: 0;
	const defaultSpeakerIndex = Math.max(
		0,
		Math.min(voiceCount - 1, rawDefaultSpeaker),
	);
	const sha256Prefix =
		typeof rec.sha256Prefix === "string" ? rec.sha256Prefix.slice(0, 16) : "";
	const createdAt =
		typeof rec.createdAt === "number" && Number.isFinite(rec.createdAt)
			? rec.createdAt
			: 0;
	const packName = sanitizeMetadataLabel(rec.packName, 80);
	const speakers = normalizeMetadataSpeakers(rec.speakers, voiceCount);
	const emotions = supportsEmotion
		? normalizeMetadataEmotions(rec.emotions)
		: undefined;
	return {
		id,
		displayName,
		fileName,
		sizeBytes,
		supportsEmotion,
		voiceCount,
		defaultSpeakerIndex,
		...(packName ? { packName } : {}),
		...(speakers ? { speakers } : {}),
		...(emotions ? { emotions } : {}),
		sha256Prefix,
		createdAt,
	};
}

function emitVoiceModelsChanged(): void {
	try {
		globalThis.window?.dispatchEvent(
			new Event(WEB_SETTINGS_ASSETS_CHANGED_EVENT),
		);
	} catch {
		// ignore non-DOM environments
	}
}

/**
 * List uploaded custom browser voice models stored in `naia-settings/voice-models/`
 * (works identically for OPFS and active `LocalBridgeWebFs`).
 */
export async function listCustomBrowserVoiceModels(
	deps?: Pick<CustomBrowserVoiceStoreDeps, "fs">,
): Promise<CustomBrowserVoiceMetadata[]> {
	if (isKioskDemo() && !deps?.fs) return [];
	const fs = deps?.fs ?? getWebFs();
	const relDir = voiceModelsRelDir();
	const names = await listVoiceDirFileNames(fs);
	if (names.length === 0) return [];

	const nameSet = new Set(names);
	const models: CustomBrowserVoiceMetadata[] = [];
	const handledModelFiles = new Set<string>();

	for (const name of names) {
		if (!name.endsWith(".meta.json")) continue;
		const id = name.slice(0, -".meta.json".length);
		if (!SAFE_MODEL_ID_RE.test(id)) continue;
		const text = await fs.readText(`${relDir}/${name}`).catch(() => null);
		if (!text) continue;
		let parsed: unknown;
		try {
			parsed = JSON.parse(text);
		} catch {
			continue;
		}
		const fallbackFile = nameSet.has(`${id}.onnx.gz`)
			? `${id}.onnx.gz`
			: nameSet.has(`${id}.onnx`)
				? `${id}.onnx`
				: "";
		if (!fallbackFile) continue;
		const meta = normalizeMetadata(parsed, id, fallbackFile);
		if (!meta || !nameSet.has(meta.fileName)) continue;
		handledModelFiles.add(meta.fileName);
		models.push(meta);
	}

	// Also surface manually copied `.onnx` / `.onnx.gz` files (e.g. dropped into Master Bridge folder)
	for (const name of names) {
		if (handledModelFiles.has(name)) continue;
		const lower = name.toLowerCase();
		if (!lower.endsWith(".onnx.gz") && !lower.endsWith(".onnx")) continue;
		const stem = lower.endsWith(".onnx.gz")
			? name.slice(0, -".onnx.gz".length)
			: name.slice(0, -".onnx".length);
		if (!SAFE_MODEL_ID_RE.test(stem)) continue;
		models.push({
			id: stem,
			displayName: stem,
			fileName: name,
			sizeBytes: 0,
			supportsEmotion: false,
			voiceCount: 1,
			defaultSpeakerIndex: 0,
			sha256Prefix: "",
			createdAt: 0,
		});
	}

	return models.sort(
		(a, b) =>
			b.createdAt - a.createdAt || a.displayName.localeCompare(b.displayName),
	);
}

const BRIDGE_VOICE_READ_TIMEOUT_MS = 5_000;

async function readCustomVoiceFromFs(
	fs: WebFs,
	modelId: string,
	relDir: string,
	timeoutMs?: number,
): Promise<{ meta: CustomBrowserVoiceMetadata; bytes: Uint8Array } | null> {
	const doRead = async (): Promise<{
		meta: CustomBrowserVoiceMetadata;
		bytes: Uint8Array;
	} | null> => {
		let parsedMeta: CustomBrowserVoiceMetadata | null = null;
		const metaText = await fs
			.readText(`${relDir}/${modelId}.meta.json`)
			.catch(() => null);
		if (metaText) {
			try {
				const parsed = JSON.parse(metaText);
				const candidateFile =
					parsed &&
					typeof parsed === "object" &&
					typeof (parsed as { fileName?: unknown }).fileName === "string"
						? (parsed as { fileName: string }).fileName
						: `${modelId}.onnx.gz`;
				parsedMeta = normalizeMetadata(parsed, modelId, candidateFile);
			} catch {
				parsedMeta = null;
			}
		}

		const candidateFiles = parsedMeta
			? [parsedMeta.fileName]
			: [`${modelId}.onnx.gz`, `${modelId}.onnx`];

		for (const fileName of candidateFiles) {
			const bytes = await fs
				.readBytes?.(`${relDir}/${fileName}`)
				.catch(() => null);
			if (bytes && bytes.byteLength > 0) {
				const meta: CustomBrowserVoiceMetadata = parsedMeta ?? {
					id: modelId,
					displayName: modelId,
					fileName,
					sizeBytes: bytes.byteLength,
					supportsEmotion: false,
					voiceCount: 1,
					defaultSpeakerIndex: 0,
					sha256Prefix: "",
					createdAt: 0,
				};
				if (meta.sizeBytes <= 0) {
					meta.sizeBytes = bytes.byteLength;
				}
				return { meta, bytes };
			}
		}
		return null;
	};

	if (!timeoutMs || timeoutMs <= 0) {
		return doRead().catch(() => null);
	}
	let timer: ReturnType<typeof setTimeout> | null = null;
	try {
		return await Promise.race([
			doRead().catch(() => null),
			new Promise<null>((resolve) => {
				timer = setTimeout(() => resolve(null), timeoutMs);
			}),
		]);
	} finally {
		if (timer !== null) clearTimeout(timer);
	}
}

/**
 * Read binary model bytes and metadata for an uploaded custom browser voice model.
 * Checks local OPFS first when a remote bridge is active, then falls back to the
 * bridged workspace with a bounded timeout. Returns `null` if unavailable so callers
 * can cleanly fall back to built-in PulipTTS (`seori`).
 */
export async function readCustomBrowserVoiceModel(
	modelId: string,
	deps?: Pick<CustomBrowserVoiceStoreDeps, "fs">,
): Promise<{ meta: CustomBrowserVoiceMetadata; bytes: Uint8Array } | null> {
	if (!SAFE_MODEL_ID_RE.test(modelId)) return null;
	if (isKioskDemo() && !deps?.fs) return null;
	const relDir = voiceModelsRelDir();
	if (deps?.fs) {
		return readCustomVoiceFromFs(deps.fs, modelId, relDir);
	}
	if (isLocalBridgeWebFsActive()) {
		const local = await readCustomVoiceFromFs(getOpfsWebFs(), modelId, relDir);
		if (local) return local;
		return readCustomVoiceFromFs(
			getWebFs(),
			modelId,
			relDir,
			BRIDGE_VOICE_READ_TIMEOUT_MS,
		);
	}
	return readCustomVoiceFromFs(getWebFs(), modelId, relDir);
}

/**
 * Validate (filename, extension, byte size, ONNX worker schema) and persist a
 * custom `.onnx` / `.onnx.gz` browser voice model to OPFS / Master Bridge WebFs.
 *
 * Pre-save worker inspection runs BEFORE writing any bytes to WebFs, and any
 * write error rolls back both model & metadata files so zero orphan files remain.
 */
export async function uploadCustomBrowserVoiceModel(
	file: File,
	deps?: CustomBrowserVoiceStoreDeps,
): Promise<CustomBrowserVoiceMetadata> {
	if (
		!deps?.fs &&
		!deps?.allowWithoutStorageCheck &&
		!isCustomBrowserVoiceStorageSupported()
	) {
		throw new CustomBrowserVoiceError(
			"unsupported_browser",
			"Browser storage (OPFS or Local Bridge) is unavailable",
		);
	}

	const { baseId, ext, displayName } = sanitizeCustomVoiceFileName(file.name);
	validateCustomVoiceSize(file.size, ext);

	const bytes = new Uint8Array(await file.arrayBuffer());
	validateCustomVoiceSize(bytes.byteLength, ext);

	// Pre-save worker schema validation: reject invalid models BEFORE writing to WebFs
	const inspectFn =
		deps?.inspectBytes ??
		(async (raw: Uint8Array, opts?: { fileName?: string }) => {
			const { inspectCustomBrowserVoiceBytes } = await import("./pulip-tts");
			return inspectCustomBrowserVoiceBytes(raw, opts);
		});

	let inspection: CustomBrowserVoiceInspectionResult;
	try {
		inspection = await inspectFn(bytes, { fileName: file.name });
	} catch (error) {
		throw new CustomBrowserVoiceError(
			"invalid_model",
			error instanceof Error ? error.message : String(error),
		);
	}

	if (!inspection.ok) {
		throw new CustomBrowserVoiceError(
			"invalid_model",
			inspection.error || "Invalid PulipTTS ONNX voice model schema",
		);
	}

	const fs = deps?.fs ?? getWebFs();
	const relDir = voiceModelsRelDir();
	const sha256Prefix = await computeSha256Prefix(bytes);
	const id = await allocateUniqueModelId(fs, baseId, sha256Prefix);
	const fileName = `${id}${ext}`;
	const voiceCount = Math.max(1, Math.min(64, Math.floor(inspection.voiceCount || 1)));
	const defaultSpeakerIndex = Math.max(
		0,
		Math.min(voiceCount - 1, Math.floor(inspection.defaultSpeakerIndex || 0)),
	);
	const packName = sanitizeMetadataLabel(inspection.packName, 80);
	const speakers = normalizeMetadataSpeakers(inspection.speakers, voiceCount);
	const emotions =
		inspection.supportsEmotion === true
			? normalizeMetadataEmotions(inspection.emotions)
			: undefined;

	const meta: CustomBrowserVoiceMetadata = {
		id,
		displayName: packName || displayName,
		fileName,
		sizeBytes: bytes.byteLength,
		supportsEmotion: inspection.supportsEmotion === true,
		voiceCount,
		defaultSpeakerIndex,
		...(packName ? { packName } : {}),
		...(speakers ? { speakers } : {}),
		...(emotions ? { emotions } : {}),
		sha256Prefix,
		createdAt: Date.now(),
	};

	const modelRelPath = `${relDir}/${fileName}`;
	const metaRelPath = `${relDir}/${id}.meta.json`;

	try {
		await fs.ensureDir(relDir, { userInitiated: true });
		await fs.writeBytes(modelRelPath, bytes, { userInitiated: true });
		await fs.writeBytes(metaRelPath, JSON.stringify(meta, null, 2), {
			userInitiated: true,
		});
	} catch (error) {
		// Roll back cleanly so zero orphan files remain on partial write failure
		await fs.removeFile?.(metaRelPath, { userInitiated: true }).catch(() => {});
		await fs.removeFile?.(modelRelPath, { userInitiated: true }).catch(() => {});
		if (error instanceof DOMException && error.name === "QuotaExceededError") {
			throw new CustomBrowserVoiceError("quota", "Browser storage quota exceeded");
		}
		Logger.warn(TAG, "Failed to persist custom browser voice model", {
			id,
			fileName,
			error: error instanceof Error ? error.message : String(error),
		});
		throw new CustomBrowserVoiceError(
			"write_failed",
			error instanceof Error ? error.message : String(error),
		);
	}

	emitVoiceModelsChanged();
	return meta;
}

/**
 * Delete an uploaded custom browser voice model (both binary file & `.meta.json`),
 * invalidate any cached worker session, and broadcast `WEB_SETTINGS_ASSETS_CHANGED_EVENT`.
 */
export async function deleteCustomBrowserVoiceModel(
	modelId: string,
	deps?: Pick<CustomBrowserVoiceStoreDeps, "fs" | "onInvalidateModel">,
): Promise<void> {
	if (!SAFE_MODEL_ID_RE.test(modelId)) {
		throw new CustomBrowserVoiceError(
			"invalid_filename",
			`Invalid custom voice model id: ${modelId}`,
		);
	}
	const fs = deps?.fs ?? getWebFs();
	const relDir = voiceModelsRelDir();
	const targets = [
		`${relDir}/${modelId}.meta.json`,
		`${relDir}/${modelId}.onnx.gz`,
		`${relDir}/${modelId}.onnx`,
	];
	for (const relPath of targets) {
		try {
			await fs.removeFile?.(relPath, { userInitiated: true });
		} catch (error) {
			if (!isNotFoundError(error)) {
				Logger.warn(TAG, "Failed removing custom browser voice file", {
					relPath,
					error: error instanceof Error ? error.message : String(error),
				});
				throw error;
			}
		}
	}

	if (deps?.onInvalidateModel) {
		deps.onInvalidateModel(modelId);
	} else {
		try {
			const { invalidateCustomPulipModel } = await import("./pulip-tts");
			invalidateCustomPulipModel(modelId);
		} catch {
			// best-effort invalidation
		}
	}

	emitVoiceModelsChanged();
}

/** Format byte size into a human-readable MB / KB label (e.g. `6.8 MB`). */
export function formatCustomVoiceSize(sizeBytes: number): string {
	if (!Number.isFinite(sizeBytes) || sizeBytes <= 0) return "—";
	if (sizeBytes >= 1024 * 1024) {
		return `${(sizeBytes / (1024 * 1024)).toFixed(1)} MB`;
	}
	return `${Math.max(1, Math.round(sizeBytes / 1024))} KB`;
}
