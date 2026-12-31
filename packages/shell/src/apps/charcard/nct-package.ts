export const NCT_FORMAT_VERSION = "0.1" as const;
export const MAX_NCT_STORE_COMPRESSED_BYTES = 50 * 1024 * 1024;
export const MAX_NCT_STORE_UNCOMPRESSED_BYTES = 200 * 1024 * 1024;
export const MAX_NCT_STORE_EMBEDDED_AVATAR_BYTES = 45 * 1024 * 1024;
export const MAX_NCT_LOCAL_COMPRESSED_BYTES = 300 * 1024 * 1024;
export const MAX_NCT_LOCAL_UNCOMPRESSED_BYTES = 400 * 1024 * 1024;
export const MAX_NCT_ENTRIES = 2000;
export const MAX_NCT_JSON_ENTRY_BYTES = 8 * 1024 * 1024;
export const MAX_NCT_VOICE_REF_BYTES = 2 * 1024 * 1024; // 2 MiB
export const NCT_VOICE_REF_SAMPLE_RATE = 24_000;
export const NCT_VOICE_REF_CHANNELS = 1;
export const MIN_NCT_VOICE_REF_DURATION_SEC = 3;
export const MAX_NCT_VOICE_REF_DURATION_SEC = 15;
export const DEFAULT_NCT_VOICE_REF_PATH = "audio/voice-ref.wav";

export const ALLOWED_NCT_EXTENSIONS: ReadonlySet<string> = new Set([
	".json",
	".nva",
	".png",
	".jpg",
	".jpeg",
	".webp",
	".mp4",
	".webm",
	".ogg",
	".mp3",
	".wav",
]);

export type NctDistributionMode = "store" | "local";
export type NctSpeechTier = "light" | "full" | "expressive_sprites";
export type NctTtsMode = "cloud_preset" | "zero_shot_clone";
export type NctVoiceConsentScope = "self_voice" | "authorized_third_party";

export interface NctAvatarRef {
	url: string;
	sha256: string;
	speech_tier: NctSpeechTier;
	size_bytes?: number;
}

export interface NctSceneManifestEntry {
	id: string;
	name: string;
	background?: string;
	bgm?: string;
	trigger_keywords?: string[];
}

export interface NctManifestV1 {
	format_version: typeof NCT_FORMAT_VERSION;
	id: string;
	name: string;
	version: string;
	author?: string;
	description?: string;
	entry_card: string;
	preview?: string;
	avatar?: {
		path: string;
		speech_tier: NctSpeechTier;
	};
	avatar_ref?: NctAvatarRef;
	default_background?: string;
	audio_preset?: string;
	scenes: NctSceneManifestEntry[];
}

export interface NctAudioPreset {
	voice_id?: string;
	speech_rate?: number;
	pitch?: number;
	bgm_path?: string;
	bgm_volume?: number;
	bgm_loop?: boolean;
	// v0.2 zero-shot voice cloning fields (all optional for v0.1 compatibility)
	tts_mode?: NctTtsMode;
	voice_ref_path?: string;
	ref_sha256?: string;
	fallback_voice?: string;
	consent_at?: string;
	consent_scope?: NctVoiceConsentScope;
}

export interface NctVoiceCloneResolution {
	ttsMode: NctTtsMode;
	hasEmbeddedVoiceRef: boolean;
	effectiveTtsMode: "zero_shot_clone" | "cloud_preset" | "cloud_preset_fallback";
	voiceRefPath?: string;
	refSha256?: string;
	fallbackVoice?: string;
	durationSec?: number;
}

export interface InspectedVoiceRefWav {
	sampleRate: number;
	channels: number;
	bitsPerSample: number;
	dataBytes: number;
	durationSec: number;
}

export type VoiceRefWavInspectResult =
	| { ok: true; info: InspectedVoiceRefWav }
	| {
			ok: false;
			code: "NCT_VOICE_REF_TOO_LARGE" | "NCT_INVALID_VOICE_REF_AUDIO";
			detail?: string;
	  };

export interface NctExportEntry {
	path: string;
	bytes: Uint8Array;
}

export type NctExportPrepareResult =
	| {
			ok: true;
			entries: NctExportEntry[];
			audioPreset: NctAudioPreset;
			excludedVoiceRef: boolean;
	  }
	| { ok: false; code: "NCT_VOICE_REF_MISSING_CONSENT"; detail?: string };

export type NctValidationErrorCode =
	| "NCT_FILE_TOO_LARGE"
	| "NCT_CORRUPT_ZIP"
	| "NCT_ENCRYPTED_ZIP"
	| "NCT_ZIP64_NOT_SUPPORTED"
	| "NCT_TOO_MANY_ENTRIES"
	| "NCT_UNSAFE_PATH"
	| "NCT_DISALLOWED_FILE_TYPE"
	| "NCT_DECOMPRESSION_BOMB"
	| "NCT_MISSING_MANIFEST"
	| "NCT_INVALID_MANIFEST"
	| "NCT_MISSING_CARD"
	| "NCT_INVALID_CARD_JSON"
	| "NCT_MISSING_REFERENCED_ENTRY"
	| "NCT_MISSING_AVATAR"
	| "NCT_STORE_FULL_AVATAR_REQUIRES_REF"
	| "NCT_INVALID_AVATAR_REF"
	| "NCT_INVALID_AUDIO_PRESET"
	| "NCT_VOICE_REF_TOO_LARGE"
	| "NCT_INVALID_VOICE_REF_AUDIO"
	| "NCT_VOICE_REF_HASH_MISMATCH"
	| "NCT_VOICE_REF_MISSING_CONSENT";

export interface NctEntrySummary {
	path: string;
	compressedSize: number;
	uncompressedSize: number;
}

export interface InspectedNctPackage {
	mode: NctDistributionMode;
	manifest: NctManifestV1;
	cardRawJson: Record<string, unknown>;
	audioPreset?: NctAudioPreset;
	voiceClone?: NctVoiceCloneResolution;
	entries: NctEntrySummary[];
	totalCompressedBytes: number;
	totalDeclaredUncompressedBytes: number;
	hasEmbeddedAvatar: boolean;
	requiresRemoteAvatarDownload: boolean;
}

export type NctInspectResult =
	| { ok: true; pkg: InspectedNctPackage }
	| { ok: false; code: NctValidationErrorCode; detail?: string };

interface ZipCentralDirEntry {
	path: string;
	method: number;
	flags: number;
	crc32: number;
	compressedSize: number;
	uncompressedSize: number;
	localHeaderOffset: number;
}

const SHA256_HEX_RE = /^[0-9a-fA-F]{64}$/;
const WINDOWS_DRIVE_RE = /^[A-Za-z]:/;
const ISO_8601_TIMESTAMP_RE =
	/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|[+-]\d{2}:\d{2})$/;

const CRC32_TABLE = (() => {
	const table = new Uint32Array(256);
	for (let i = 0; i < 256; i++) {
		let c = i;
		for (let k = 0; k < 8; k++) {
			c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
		}
		table[i] = c >>> 0;
	}
	return table;
})();

function computeCrc32(bytes: Uint8Array): number {
	let crc = 0xffffffff;
	for (let i = 0; i < bytes.byteLength; i++) {
		crc = CRC32_TABLE[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
	}
	return (crc ^ 0xffffffff) >>> 0;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isNonEmptyString(value: unknown): value is string {
	return typeof value === "string" && value.trim().length > 0;
}

function isSpeechTier(value: unknown): value is NctSpeechTier {
	return value === "light" || value === "full" || value === "expressive_sprites";
}

function isTtsMode(value: unknown): value is NctTtsMode {
	return value === "cloud_preset" || value === "zero_shot_clone";
}

function isVoiceConsentScope(value: unknown): value is NctVoiceConsentScope {
	return value === "self_voice" || value === "authorized_third_party";
}

function isValidIso8601Timestamp(value: unknown): value is string {
	if (typeof value !== "string" || !ISO_8601_TIMESTAMP_RE.test(value)) {
		return false;
	}
	const parsed = Date.parse(value);
	return Number.isFinite(parsed);
}

async function computeSha256Hex(bytes: Uint8Array): Promise<string> {
	const digest = await globalThis.crypto.subtle.digest(
		"SHA-256",
		new Uint8Array(bytes),
	);
	const out = new Uint8Array(digest);
	let hex = "";
	for (let i = 0; i < out.byteLength; i++) {
		hex += out[i].toString(16).padStart(2, "0");
	}
	return hex;
}

export function inspectVoiceRefWavBytes(
	bytes: Uint8Array,
): VoiceRefWavInspectResult {
	if (bytes.byteLength > MAX_NCT_VOICE_REF_BYTES) {
		return {
			ok: false,
			code: "NCT_VOICE_REF_TOO_LARGE",
			detail: `voice-ref WAV size ${bytes.byteLength} exceeds ${MAX_NCT_VOICE_REF_BYTES} bytes`,
		};
	}
	if (bytes.byteLength < 44) {
		return {
			ok: false,
			code: "NCT_INVALID_VOICE_REF_AUDIO",
			detail: "voice-ref WAV is shorter than 44-byte header",
		};
	}

	const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
	const readFourCC = (offset: number): string =>
		String.fromCharCode(
			bytes[offset],
			bytes[offset + 1],
			bytes[offset + 2],
			bytes[offset + 3],
		);

	if (readFourCC(0) !== "RIFF" || readFourCC(8) !== "WAVE") {
		return {
			ok: false,
			code: "NCT_INVALID_VOICE_REF_AUDIO",
			detail: "voice-ref audio is not a RIFF/WAVE file",
		};
	}

	let fmtFound = false;
	let audioFormat = 0;
	let channels = 0;
	let sampleRate = 0;
	let byteRate = 0;
	let blockAlign = 0;
	let bitsPerSample = 0;
	let dataFound = false;
	let dataBytes = 0;

	let offset = 12;
	while (offset + 8 <= bytes.byteLength) {
		const chunkId = readFourCC(offset);
		const chunkSize = view.getUint32(offset + 4, true);
		const chunkDataStart = offset + 8;
		const chunkDataEnd = chunkDataStart + chunkSize;
		if (chunkDataEnd > bytes.byteLength) {
			return {
				ok: false,
				code: "NCT_INVALID_VOICE_REF_AUDIO",
				detail: `truncated WAV chunk '${chunkId}'`,
			};
		}

		if (chunkId === "fmt ") {
			if (chunkSize < 16) {
				return {
					ok: false,
					code: "NCT_INVALID_VOICE_REF_AUDIO",
					detail: "WAV fmt chunk shorter than 16 bytes",
				};
			}
			fmtFound = true;
			audioFormat = view.getUint16(chunkDataStart, true);
			channels = view.getUint16(chunkDataStart + 2, true);
			sampleRate = view.getUint32(chunkDataStart + 4, true);
			byteRate = view.getUint32(chunkDataStart + 8, true);
			blockAlign = view.getUint16(chunkDataStart + 12, true);
			bitsPerSample = view.getUint16(chunkDataStart + 14, true);
		} else if (chunkId === "data") {
			dataFound = true;
			dataBytes = chunkSize;
		}

		offset = chunkDataEnd + (chunkSize % 2);
	}

	if (!fmtFound || !dataFound) {
		return {
			ok: false,
			code: "NCT_INVALID_VOICE_REF_AUDIO",
			detail: "WAV missing required fmt or data chunk",
		};
	}

	if (audioFormat !== 1) {
		return {
			ok: false,
			code: "NCT_INVALID_VOICE_REF_AUDIO",
			detail: `WAV audioFormat must be PCM (1), got ${audioFormat}`,
		};
	}
	if (channels !== NCT_VOICE_REF_CHANNELS) {
		return {
			ok: false,
			code: "NCT_INVALID_VOICE_REF_AUDIO",
			detail: `WAV must be mono (${NCT_VOICE_REF_CHANNELS} ch), got ${channels}`,
		};
	}
	if (sampleRate !== NCT_VOICE_REF_SAMPLE_RATE) {
		return {
			ok: false,
			code: "NCT_INVALID_VOICE_REF_AUDIO",
			detail: `WAV sampleRate must be ${NCT_VOICE_REF_SAMPLE_RATE} Hz, got ${sampleRate}`,
		};
	}
	if (
		bitsPerSample !== 8 &&
		bitsPerSample !== 16 &&
		bitsPerSample !== 24 &&
		bitsPerSample !== 32
	) {
		return {
			ok: false,
			code: "NCT_INVALID_VOICE_REF_AUDIO",
			detail: `unsupported PCM bitsPerSample: ${bitsPerSample}`,
		};
	}

	const expectedBlockAlign = channels * (bitsPerSample / 8);
	const expectedByteRate = sampleRate * expectedBlockAlign;
	if (blockAlign !== expectedBlockAlign || byteRate !== expectedByteRate) {
		return {
			ok: false,
			code: "NCT_INVALID_VOICE_REF_AUDIO",
			detail: "inconsistent WAV blockAlign or byteRate",
		};
	}
	if (dataBytes === 0 || dataBytes % expectedBlockAlign !== 0) {
		return {
			ok: false,
			code: "NCT_INVALID_VOICE_REF_AUDIO",
			detail: "WAV data chunk empty or misaligned",
		};
	}

	const durationSec = dataBytes / expectedByteRate;
	if (
		durationSec < MIN_NCT_VOICE_REF_DURATION_SEC ||
		durationSec > MAX_NCT_VOICE_REF_DURATION_SEC
	) {
		return {
			ok: false,
			code: "NCT_INVALID_VOICE_REF_AUDIO",
			detail: `WAV duration ${durationSec.toFixed(2)}s outside [${MIN_NCT_VOICE_REF_DURATION_SEC}, ${MAX_NCT_VOICE_REF_DURATION_SEC}]s`,
		};
	}

	return {
		ok: true,
		info: {
			sampleRate,
			channels,
			bitsPerSample,
			dataBytes,
			durationSec,
		},
	};
}

export function prepareNctExportEntries(
	entries: readonly NctExportEntry[],
	audioPreset: NctAudioPreset,
	options?: { includeVoiceRef?: boolean },
): NctExportPrepareResult {
	const includeVoiceRef = options?.includeVoiceRef === true;
	const refPath = isNonEmptyString(audioPreset.voice_ref_path)
		? audioPreset.voice_ref_path
		: DEFAULT_NCT_VOICE_REF_PATH;

	if (includeVoiceRef) {
		if (
			!isValidIso8601Timestamp(audioPreset.consent_at) ||
			!isVoiceConsentScope(audioPreset.consent_scope)
		) {
			return {
				ok: false,
				code: "NCT_VOICE_REF_MISSING_CONSENT",
				detail:
					"including voice-ref.wav in export requires valid consent_at (ISO-8601) and consent_scope",
			};
		}
		return {
			ok: true,
			entries: entries.map((entry) => ({ ...entry })),
			audioPreset: { ...audioPreset },
			excludedVoiceRef: false,
		};
	}

	const targetLower = refPath.toLowerCase();
	const filteredEntries = entries
		.filter((entry) => entry.path.toLowerCase() !== targetLower)
		.map((entry) => ({ ...entry }));

	const sanitizedPreset: NctAudioPreset = { ...audioPreset };
	delete sanitizedPreset.ref_sha256;
	delete sanitizedPreset.voice_ref_path;

	return {
		ok: true,
		entries: filteredEntries,
		audioPreset: sanitizedPreset,
		excludedVoiceRef: true,
	};
}

function isUnsafeZipPath(path: string): boolean {
	if (!path) return true;
	if (
		path.includes("\0") ||
		path.includes("\\") ||
		path.startsWith("/") ||
		WINDOWS_DRIVE_RE.test(path) ||
		path.includes("..")
	) {
		return true;
	}
	const segments = path.split("/");
	return segments.some((seg) => seg === "" || seg === "." || seg === "..");
}

function isAllowedNctFileExtension(entryPath: string): boolean {
	const slashIdx = entryPath.lastIndexOf("/");
	const basename = slashIdx >= 0 ? entryPath.slice(slashIdx + 1) : entryPath;
	const dotIdx = basename.lastIndexOf(".");
	if (dotIdx <= 0) return false;
	const ext = basename.slice(dotIdx).toLowerCase();
	return ALLOWED_NCT_EXTENSIONS.has(ext);
}

function validateHttpsUrl(rawUrl: string): boolean {
	try {
		const parsed = new URL(rawUrl);
		return parsed.protocol === "https:";
	} catch {
		return false;
	}
}

function readUtf8Strict(bytes: Uint8Array): string {
	return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
}

function hasZip64ExtraField(extra: Uint8Array): boolean {
	if (extra.byteLength < 4) return false;
	const view = new DataView(extra.buffer, extra.byteOffset, extra.byteLength);
	let offset = 0;
	while (offset + 4 <= extra.byteLength) {
		const headerId = view.getUint16(offset, true);
		const dataSize = view.getUint16(offset + 2, true);
		if (headerId === 0x0001) return true;
		offset += 4 + dataSize;
	}
	return false;
}

function findZipEocdOffset(bytes: Uint8Array): number {
	if (bytes.byteLength < 22) return -1;
	const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
	const minEocdOffset = Math.max(0, bytes.byteLength - 22 - 0xffff);
	for (let pos = bytes.byteLength - 22; pos >= minEocdOffset; pos--) {
		if (view.getUint32(pos, true) === 0x06054b50) {
			const commentLen = view.getUint16(pos + 20, true);
			if (pos + 22 + commentLen === bytes.byteLength) {
				return pos;
			}
		}
	}
	return -1;
}

async function inflateRawWithSizeCheck(
	compressed: Uint8Array,
	expectedUncompressedSize: number,
	maxAllowedBytes: number,
): Promise<
	| { ok: true; bytes: Uint8Array }
	| {
			ok: false;
			code: "NCT_DECOMPRESSION_BOMB" | "NCT_CORRUPT_ZIP";
			detail?: string;
	  }
> {
	if (typeof DecompressionStream !== "function") {
		return {
			ok: false,
			code: "NCT_CORRUPT_ZIP",
			detail: "DecompressionStream is unavailable in this runtime",
		};
	}
	let ds: DecompressionStream;
	try {
		ds = new DecompressionStream("deflate-raw");
	} catch (err) {
		return {
			ok: false,
			code: "NCT_CORRUPT_ZIP",
			detail: err instanceof Error ? err.message : String(err),
		};
	}

	const writer = ds.writable.getWriter();
	const reader = ds.readable.getReader();
	const writeTask = (async () => {
		try {
			await writer.write(new Uint8Array(compressed));
			await writer.close();
		} catch {
			// Reader cancellation or stream error is handled on the reader side.
		}
	})();

	const chunks: Uint8Array[] = [];
	let totalBytes = 0;
	try {
		while (true) {
			const { done, value } = await reader.read();
			if (done) break;
			if (value && value.byteLength > 0) {
				totalBytes += value.byteLength;
				if (
					totalBytes > expectedUncompressedSize ||
					totalBytes > maxAllowedBytes
				) {
					await reader.cancel().catch(() => {});
					await writeTask;
					return {
						ok: false,
						code: "NCT_DECOMPRESSION_BOMB",
						detail: "decompressed stream exceeded declared or maximum size",
					};
				}
				chunks.push(value);
			}
		}
		await writeTask;
	} catch (err) {
		await reader.cancel().catch(() => {});
		await writeTask;
		return {
			ok: false,
			code: "NCT_CORRUPT_ZIP",
			detail: err instanceof Error ? err.message : String(err),
		};
	}

	if (totalBytes !== expectedUncompressedSize) {
		return {
			ok: false,
			code: "NCT_DECOMPRESSION_BOMB",
			detail: `declared size ${expectedUncompressedSize} != actual ${totalBytes}`,
		};
	}

	const out = new Uint8Array(totalBytes);
	let offset = 0;
	for (const chunk of chunks) {
		out.set(chunk, offset);
		offset += chunk.byteLength;
	}
	return { ok: true, bytes: out };
}

async function extractZipEntry(
	bytes: Uint8Array,
	view: DataView,
	entry: ZipCentralDirEntry,
	zipBaseOffset: number,
	actualCdOffset: number,
	maxEntryBytes: number,
	remainingTotalBudget: number,
): Promise<
	| { ok: true; bytes: Uint8Array }
	| {
			ok: false;
			code: "NCT_DECOMPRESSION_BOMB" | "NCT_CORRUPT_ZIP" | "NCT_ENCRYPTED_ZIP";
			detail?: string;
	  }
> {
	const lhOffset = entry.localHeaderOffset;
	if (lhOffset < zipBaseOffset || lhOffset + 30 > actualCdOffset) {
		return {
			ok: false,
			code: "NCT_CORRUPT_ZIP",
			detail: "local file header out of bounds",
		};
	}
	if (view.getUint32(lhOffset, true) !== 0x04034b50) {
		return {
			ok: false,
			code: "NCT_CORRUPT_ZIP",
			detail: "invalid local file header signature",
		};
	}
	const lfFlags = view.getUint16(lhOffset + 6, true);
	const lfMethod = view.getUint16(lhOffset + 8, true);
	const lfNameLen = view.getUint16(lhOffset + 26, true);
	const lfExtraLen = view.getUint16(lhOffset + 28, true);

	if ((lfFlags & 0x0001) !== 0 || (lfFlags & 0x0040) !== 0) {
		return {
			ok: false,
			code: "NCT_ENCRYPTED_ZIP",
			detail: "encrypted local header",
		};
	}
	if (lfMethod !== entry.method) {
		return {
			ok: false,
			code: "NCT_CORRUPT_ZIP",
			detail: "compression method mismatch between CD and local header",
		};
	}
	if (entry.method !== 0 && entry.method !== 8) {
		return {
			ok: false,
			code: "NCT_CORRUPT_ZIP",
			detail: `unsupported compression method ${entry.method}`,
		};
	}

	const dataStart = lhOffset + 30 + lfNameLen + lfExtraLen;
	const dataEnd = dataStart + entry.compressedSize;
	if (
		dataStart < zipBaseOffset ||
		dataEnd > actualCdOffset ||
		dataEnd < dataStart
	) {
		return {
			ok: false,
			code: "NCT_CORRUPT_ZIP",
			detail: "entry data out of bounds",
		};
	}

	const effectiveMax = Math.min(maxEntryBytes, remainingTotalBudget);
	if (entry.uncompressedSize > effectiveMax) {
		return {
			ok: false,
			code: "NCT_DECOMPRESSION_BOMB",
			detail: `entry ${entry.path} uncompressed size exceeds ${effectiveMax} bytes`,
		};
	}

	let content: Uint8Array;
	if (entry.method === 0) {
		if (entry.compressedSize !== entry.uncompressedSize) {
			return {
				ok: false,
				code: "NCT_DECOMPRESSION_BOMB",
				detail: "stored entry compressed size != uncompressed size",
			};
		}
		content = bytes.subarray(dataStart, dataEnd);
	} else {
		const inflated = await inflateRawWithSizeCheck(
			bytes.subarray(dataStart, dataEnd),
			entry.uncompressedSize,
			effectiveMax,
		);
		if (!inflated.ok) {
			return inflated;
		}
		content = inflated.bytes;
	}

	if (computeCrc32(content) !== entry.crc32) {
		return {
			ok: false,
			code: "NCT_CORRUPT_ZIP",
			detail: `CRC32 mismatch on ${entry.path}`,
		};
	}

	return { ok: true, bytes: content };
}

function validateSafeOptionalPath(
	value: unknown,
	fieldName: string,
):
	| { ok: true; value: string | undefined }
	| { ok: false; code: "NCT_INVALID_MANIFEST" | "NCT_UNSAFE_PATH"; detail: string } {
	if (value === undefined) return { ok: true, value: undefined };
	if (!isNonEmptyString(value)) {
		return {
			ok: false,
			code: "NCT_INVALID_MANIFEST",
			detail: `${fieldName} must be a non-empty string`,
		};
	}
	if (isUnsafeZipPath(value)) {
		return {
			ok: false,
			code: "NCT_UNSAFE_PATH",
			detail: `${fieldName} contains an unsafe path`,
		};
	}
	return { ok: true, value };
}

export function validateNctManifest(
	raw: unknown,
):
	| { ok: true; manifest: NctManifestV1 }
	| { ok: false; code: NctValidationErrorCode; detail?: string } {
	if (!isPlainObject(raw)) {
		return {
			ok: false,
			code: "NCT_INVALID_MANIFEST",
			detail: "manifest must be a JSON object",
		};
	}

	if (raw.format_version !== NCT_FORMAT_VERSION) {
		return {
			ok: false,
			code: "NCT_INVALID_MANIFEST",
			detail: `unsupported format_version: ${String(raw.format_version)}`,
		};
	}

	if (!isNonEmptyString(raw.id)) {
		return {
			ok: false,
			code: "NCT_INVALID_MANIFEST",
			detail: "manifest.id is required",
		};
	}
	if (!isNonEmptyString(raw.name)) {
		return {
			ok: false,
			code: "NCT_INVALID_MANIFEST",
			detail: "manifest.name is required",
		};
	}
	if (!isNonEmptyString(raw.version)) {
		return {
			ok: false,
			code: "NCT_INVALID_MANIFEST",
			detail: "manifest.version is required",
		};
	}

	if (raw.author !== undefined && typeof raw.author !== "string") {
		return {
			ok: false,
			code: "NCT_INVALID_MANIFEST",
			detail: "manifest.author must be a string",
		};
	}
	if (raw.description !== undefined && typeof raw.description !== "string") {
		return {
			ok: false,
			code: "NCT_INVALID_MANIFEST",
			detail: "manifest.description must be a string",
		};
	}

	let entryCard = "card.json";
	if (raw.entry_card !== undefined) {
		const checked = validateSafeOptionalPath(raw.entry_card, "entry_card");
		if (!checked.ok) return checked;
		if (checked.value) entryCard = checked.value;
	}

	const previewRes = validateSafeOptionalPath(raw.preview, "preview");
	if (!previewRes.ok) return previewRes;

	const defaultBgRes = validateSafeOptionalPath(
		raw.default_background,
		"default_background",
	);
	if (!defaultBgRes.ok) return defaultBgRes;

	const audioPresetRes = validateSafeOptionalPath(
		raw.audio_preset,
		"audio_preset",
	);
	if (!audioPresetRes.ok) return audioPresetRes;

	let avatar: NctManifestV1["avatar"];
	if (raw.avatar !== undefined) {
		if (!isPlainObject(raw.avatar)) {
			return {
				ok: false,
				code: "NCT_INVALID_MANIFEST",
				detail: "manifest.avatar must be an object",
			};
		}
		if (!isNonEmptyString(raw.avatar.path)) {
			return {
				ok: false,
				code: "NCT_INVALID_MANIFEST",
				detail: "manifest.avatar.path must be a non-empty string",
			};
		}
		if (isUnsafeZipPath(raw.avatar.path)) {
			return {
				ok: false,
				code: "NCT_UNSAFE_PATH",
				detail: "manifest.avatar.path contains an unsafe path",
			};
		}
		if (!isSpeechTier(raw.avatar.speech_tier)) {
			return {
				ok: false,
				code: "NCT_INVALID_MANIFEST",
				detail: "manifest.avatar.speech_tier must be 'light', 'expressive_sprites' or 'full'",
			};
		}
		avatar = {
			path: raw.avatar.path,
			speech_tier: raw.avatar.speech_tier,
		};
	}

	let avatarRef: NctAvatarRef | undefined;
	if (raw.avatar_ref !== undefined) {
		if (!isPlainObject(raw.avatar_ref)) {
			return {
				ok: false,
				code: "NCT_INVALID_AVATAR_REF",
				detail: "manifest.avatar_ref must be an object",
			};
		}
		if (
			!isNonEmptyString(raw.avatar_ref.url) ||
			!validateHttpsUrl(raw.avatar_ref.url)
		) {
			return {
				ok: false,
				code: "NCT_INVALID_AVATAR_REF",
				detail: "manifest.avatar_ref.url must be a valid https:// URL",
			};
		}
		if (
			typeof raw.avatar_ref.sha256 !== "string" ||
			!SHA256_HEX_RE.test(raw.avatar_ref.sha256)
		) {
			return {
				ok: false,
				code: "NCT_INVALID_AVATAR_REF",
				detail: "manifest.avatar_ref.sha256 must be a 64-character hex digest",
			};
		}
		if (!isSpeechTier(raw.avatar_ref.speech_tier)) {
			return {
				ok: false,
				code: "NCT_INVALID_AVATAR_REF",
				detail: "manifest.avatar_ref.speech_tier must be 'light', 'expressive_sprites' or 'full'",
			};
		}
		if (
			raw.avatar_ref.size_bytes !== undefined &&
			(typeof raw.avatar_ref.size_bytes !== "number" ||
				!Number.isFinite(raw.avatar_ref.size_bytes) ||
				raw.avatar_ref.size_bytes < 0)
		) {
			return {
				ok: false,
				code: "NCT_INVALID_AVATAR_REF",
				detail: "manifest.avatar_ref.size_bytes must be a non-negative number",
			};
		}
		avatarRef = {
			url: raw.avatar_ref.url,
			sha256: raw.avatar_ref.sha256,
			speech_tier: raw.avatar_ref.speech_tier,
			...(raw.avatar_ref.size_bytes !== undefined
				? { size_bytes: raw.avatar_ref.size_bytes }
				: {}),
		};
	}

	const scenes: NctSceneManifestEntry[] = [];
	if (raw.scenes !== undefined) {
		if (!Array.isArray(raw.scenes)) {
			return {
				ok: false,
				code: "NCT_INVALID_MANIFEST",
				detail: "manifest.scenes must be an array",
			};
		}
		for (let i = 0; i < raw.scenes.length; i++) {
			const item = raw.scenes[i];
			if (!isPlainObject(item)) {
				return {
					ok: false,
					code: "NCT_INVALID_MANIFEST",
					detail: `manifest.scenes[${i}] must be an object`,
				};
			}
			if (!isNonEmptyString(item.id) || !isNonEmptyString(item.name)) {
				return {
					ok: false,
					code: "NCT_INVALID_MANIFEST",
					detail: `manifest.scenes[${i}] requires non-empty id and name`,
				};
			}
			const bgRes = validateSafeOptionalPath(
				item.background,
				`scenes[${i}].background`,
			);
			if (!bgRes.ok) return bgRes;
			const bgmRes = validateSafeOptionalPath(item.bgm, `scenes[${i}].bgm`);
			if (!bgmRes.ok) return bgmRes;

			let triggerKeywords: string[] | undefined;
			if (item.trigger_keywords !== undefined) {
				if (
					!Array.isArray(item.trigger_keywords) ||
					!item.trigger_keywords.every((kw) => typeof kw === "string")
				) {
					return {
						ok: false,
						code: "NCT_INVALID_MANIFEST",
						detail: `manifest.scenes[${i}].trigger_keywords must be string[]`,
					};
				}
				triggerKeywords = [...item.trigger_keywords];
			}

			scenes.push({
				id: item.id,
				name: item.name,
				...(bgRes.value !== undefined ? { background: bgRes.value } : {}),
				...(bgmRes.value !== undefined ? { bgm: bgmRes.value } : {}),
				...(triggerKeywords !== undefined
					? { trigger_keywords: triggerKeywords }
					: {}),
			});
		}
	}

	if (!avatar && !avatarRef) {
		return {
			ok: false,
			code: "NCT_MISSING_AVATAR",
			detail: "manifest must declare either avatar or avatar_ref",
		};
	}

	const manifest: NctManifestV1 = {
		format_version: NCT_FORMAT_VERSION,
		id: raw.id,
		name: raw.name,
		version: raw.version,
		...(raw.author !== undefined ? { author: raw.author } : {}),
		...(raw.description !== undefined ? { description: raw.description } : {}),
		entry_card: entryCard,
		...(previewRes.value !== undefined ? { preview: previewRes.value } : {}),
		...(avatar !== undefined ? { avatar } : {}),
		...(avatarRef !== undefined ? { avatar_ref: avatarRef } : {}),
		...(defaultBgRes.value !== undefined
			? { default_background: defaultBgRes.value }
			: {}),
		...(audioPresetRes.value !== undefined
			? { audio_preset: audioPresetRes.value }
			: {}),
		scenes,
	};

	return { ok: true, manifest };
}

function validateAudioPreset(
	raw: unknown,
	entryMap: Map<string, ZipCentralDirEntry>,
):
	| { ok: true; preset: NctAudioPreset }
	| { ok: false; code: NctValidationErrorCode; detail?: string } {
	if (!isPlainObject(raw)) {
		return {
			ok: false,
			code: "NCT_INVALID_AUDIO_PRESET",
			detail: "audio_preset must be a JSON object",
		};
	}

	if (raw.voice_id !== undefined && !isNonEmptyString(raw.voice_id)) {
		return {
			ok: false,
			code: "NCT_INVALID_AUDIO_PRESET",
			detail: "audio_preset.voice_id must be a non-empty string",
		};
	}
	if (
		raw.speech_rate !== undefined &&
		(typeof raw.speech_rate !== "number" ||
			!Number.isFinite(raw.speech_rate) ||
			raw.speech_rate < 0.25 ||
			raw.speech_rate > 4.0)
	) {
		return {
			ok: false,
			code: "NCT_INVALID_AUDIO_PRESET",
			detail: "audio_preset.speech_rate must be between 0.25 and 4.0",
		};
	}
	if (
		raw.pitch !== undefined &&
		(typeof raw.pitch !== "number" || !Number.isFinite(raw.pitch))
	) {
		return {
			ok: false,
			code: "NCT_INVALID_AUDIO_PRESET",
			detail: "audio_preset.pitch must be a finite number",
		};
	}
	if (
		raw.bgm_volume !== undefined &&
		(typeof raw.bgm_volume !== "number" ||
			!Number.isFinite(raw.bgm_volume) ||
			raw.bgm_volume < 0 ||
			raw.bgm_volume > 1)
	) {
		return {
			ok: false,
			code: "NCT_INVALID_AUDIO_PRESET",
			detail: "audio_preset.bgm_volume must be between 0 and 1",
		};
	}
	if (raw.bgm_loop !== undefined && typeof raw.bgm_loop !== "boolean") {
		return {
			ok: false,
			code: "NCT_INVALID_AUDIO_PRESET",
			detail: "audio_preset.bgm_loop must be a boolean",
		};
	}
	if (raw.bgm_path !== undefined) {
		if (!isNonEmptyString(raw.bgm_path)) {
			return {
				ok: false,
				code: "NCT_INVALID_AUDIO_PRESET",
				detail: "audio_preset.bgm_path must be a non-empty string",
			};
		}
		if (isUnsafeZipPath(raw.bgm_path)) {
			return {
				ok: false,
				code: "NCT_UNSAFE_PATH",
				detail: "audio_preset.bgm_path contains an unsafe path",
			};
		}
		if (!entryMap.has(raw.bgm_path)) {
			return {
				ok: false,
				code: "NCT_MISSING_REFERENCED_ENTRY",
				detail: `audio_preset.bgm_path not found in archive: ${raw.bgm_path}`,
			};
		}
	}

	if (raw.tts_mode !== undefined && !isTtsMode(raw.tts_mode)) {
		return {
			ok: false,
			code: "NCT_INVALID_AUDIO_PRESET",
			detail: "audio_preset.tts_mode must be 'cloud_preset' or 'zero_shot_clone'",
		};
	}
	if (raw.voice_ref_path !== undefined) {
		if (!isNonEmptyString(raw.voice_ref_path)) {
			return {
				ok: false,
				code: "NCT_INVALID_AUDIO_PRESET",
				detail: "audio_preset.voice_ref_path must be a non-empty string",
			};
		}
		if (isUnsafeZipPath(raw.voice_ref_path)) {
			return {
				ok: false,
				code: "NCT_UNSAFE_PATH",
				detail: "audio_preset.voice_ref_path contains an unsafe path",
			};
		}
	}
	if (
		raw.fallback_voice !== undefined &&
		!isNonEmptyString(raw.fallback_voice)
	) {
		return {
			ok: false,
			code: "NCT_INVALID_AUDIO_PRESET",
			detail: "audio_preset.fallback_voice must be a non-empty string",
		};
	}
	if (
		raw.tts_mode === "zero_shot_clone" &&
		!isNonEmptyString(raw.fallback_voice)
	) {
		return {
			ok: false,
			code: "NCT_INVALID_AUDIO_PRESET",
			detail:
				"audio_preset.fallback_voice is required when tts_mode is 'zero_shot_clone'",
		};
	}

	const preset: NctAudioPreset = {
		...(raw.voice_id !== undefined ? { voice_id: raw.voice_id } : {}),
		...(raw.speech_rate !== undefined ? { speech_rate: raw.speech_rate } : {}),
		...(raw.pitch !== undefined ? { pitch: raw.pitch } : {}),
		...(raw.bgm_path !== undefined ? { bgm_path: raw.bgm_path } : {}),
		...(raw.bgm_volume !== undefined ? { bgm_volume: raw.bgm_volume } : {}),
		...(raw.bgm_loop !== undefined ? { bgm_loop: raw.bgm_loop } : {}),
		...(raw.tts_mode !== undefined ? { tts_mode: raw.tts_mode } : {}),
		...(raw.voice_ref_path !== undefined
			? { voice_ref_path: raw.voice_ref_path }
			: {}),
		...(typeof raw.ref_sha256 === "string"
			? { ref_sha256: raw.ref_sha256 }
			: {}),
		...(raw.fallback_voice !== undefined
			? { fallback_voice: raw.fallback_voice }
			: {}),
		...(typeof raw.consent_at === "string"
			? { consent_at: raw.consent_at }
			: {}),
		...(isVoiceConsentScope(raw.consent_scope)
			? { consent_scope: raw.consent_scope }
			: {}),
	};

	return { ok: true, preset };
}

export async function inspectNctPackageBytes(
	bytes: Uint8Array,
	options?: { mode?: NctDistributionMode },
): Promise<NctInspectResult> {
	const mode: NctDistributionMode = options?.mode ?? "store";
	const maxCompressedBytes =
		mode === "store"
			? MAX_NCT_STORE_COMPRESSED_BYTES
			: MAX_NCT_LOCAL_COMPRESSED_BYTES;
	const maxUncompressedBytes =
		mode === "store"
			? MAX_NCT_STORE_UNCOMPRESSED_BYTES
			: MAX_NCT_LOCAL_UNCOMPRESSED_BYTES;

	// 1. Mode-specific compressed size limit
	if (bytes.byteLength > maxCompressedBytes) {
		return {
			ok: false,
			code: "NCT_FILE_TOO_LARGE",
			detail: `archive size ${bytes.byteLength} exceeds ${mode} limit of ${maxCompressedBytes} bytes`,
		};
	}
	if (bytes.byteLength < 22) {
		return {
			ok: false,
			code: "NCT_CORRUPT_ZIP",
			detail: "archive shorter than ZIP EOCD record",
		};
	}

	// 2. Parse ZIP EOCD & Central Directory
	const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
	const eocdPos = findZipEocdOffset(bytes);
	if (eocdPos < 0) {
		return {
			ok: false,
			code: "NCT_CORRUPT_ZIP",
			detail: "EOCD record not found",
		};
	}

	if (eocdPos >= 20 && view.getUint32(eocdPos - 20, true) === 0x07064b50) {
		return {
			ok: false,
			code: "NCT_ZIP64_NOT_SUPPORTED",
			detail: "ZIP64 EOCD locator present",
		};
	}

	const diskNumber = view.getUint16(eocdPos + 4, true);
	const cdStartDisk = view.getUint16(eocdPos + 6, true);
	const entriesOnDisk = view.getUint16(eocdPos + 8, true);
	const totalEntries = view.getUint16(eocdPos + 10, true);
	const cdSize = view.getUint32(eocdPos + 12, true);
	const cdOffset = view.getUint32(eocdPos + 16, true);

	if (
		diskNumber === 0xffff ||
		cdStartDisk === 0xffff ||
		entriesOnDisk === 0xffff ||
		totalEntries === 0xffff ||
		cdSize === 0xffffffff ||
		cdOffset === 0xffffffff
	) {
		return {
			ok: false,
			code: "NCT_ZIP64_NOT_SUPPORTED",
			detail: "ZIP64 sentinel in EOCD",
		};
	}

	if (diskNumber !== 0 || cdStartDisk !== 0 || entriesOnDisk !== totalEntries) {
		return {
			ok: false,
			code: "NCT_CORRUPT_ZIP",
			detail: "multi-disk ZIP not supported",
		};
	}

	if (totalEntries > MAX_NCT_ENTRIES) {
		return {
			ok: false,
			code: "NCT_TOO_MANY_ENTRIES",
			detail: `entry count ${totalEntries} exceeds limit ${MAX_NCT_ENTRIES}`,
		};
	}

	const actualCdOffset = eocdPos - cdSize;
	const zipBaseOffset = actualCdOffset - cdOffset;
	if (actualCdOffset < 0 || zipBaseOffset < 0 || cdSize > eocdPos) {
		return {
			ok: false,
			code: "NCT_CORRUPT_ZIP",
			detail: "central directory out of bounds",
		};
	}

	const entryMap = new Map<string, ZipCentralDirEntry>();
	const seenLowerPaths = new Set<string>();
	const entries: NctEntrySummary[] = [];
	let totalDeclaredUncompressedBytes = 0;
	let cdPtr = actualCdOffset;
	const cdEnd = actualCdOffset + cdSize;

	for (let i = 0; i < totalEntries; i++) {
		if (cdPtr + 46 > cdEnd) {
			return {
				ok: false,
				code: "NCT_CORRUPT_ZIP",
				detail: "truncated central directory entry",
			};
		}
		if (view.getUint32(cdPtr, true) !== 0x02014b50) {
			return {
				ok: false,
				code: "NCT_CORRUPT_ZIP",
				detail: "invalid central directory signature",
			};
		}

		const flags = view.getUint16(cdPtr + 8, true);
		const method = view.getUint16(cdPtr + 10, true);
		const crc32 = view.getUint32(cdPtr + 16, true);
		const compressedSize = view.getUint32(cdPtr + 20, true);
		const uncompressedSize = view.getUint32(cdPtr + 24, true);
		const fileNameLen = view.getUint16(cdPtr + 28, true);
		const extraLen = view.getUint16(cdPtr + 30, true);
		const commentLen = view.getUint16(cdPtr + 32, true);
		const rawLocalHeaderOffset = view.getUint32(cdPtr + 42, true);

		const entryEnd = cdPtr + 46 + fileNameLen + extraLen + commentLen;
		if (entryEnd > cdEnd) {
			return {
				ok: false,
				code: "NCT_CORRUPT_ZIP",
				detail: "central directory entry exceeds bounds",
			};
		}

		if ((flags & 0x0001) !== 0 || (flags & 0x0040) !== 0 || method === 99) {
			return {
				ok: false,
				code: "NCT_ENCRYPTED_ZIP",
				detail: "encrypted ZIP entry is not supported",
			};
		}

		const extraBytes = bytes.subarray(
			cdPtr + 46 + fileNameLen,
			cdPtr + 46 + fileNameLen + extraLen,
		);
		if (
			compressedSize === 0xffffffff ||
			uncompressedSize === 0xffffffff ||
			rawLocalHeaderOffset === 0xffffffff ||
			hasZip64ExtraField(extraBytes)
		) {
			return {
				ok: false,
				code: "NCT_ZIP64_NOT_SUPPORTED",
				detail: "ZIP64 entry is not supported",
			};
		}

		if (method !== 0 && method !== 8) {
			return {
				ok: false,
				code: "NCT_CORRUPT_ZIP",
				detail: `unsupported compression method ${method}`,
			};
		}

		const nameBytes = bytes.subarray(cdPtr + 46, cdPtr + 46 + fileNameLen);
		cdPtr = entryEnd;

		const lh = rawLocalHeaderOffset + zipBaseOffset;
		if (
			lh < zipBaseOffset ||
			lh + 30 > actualCdOffset ||
			view.getUint32(lh, true) !== 0x04034b50
		) {
			return {
				ok: false,
				code: "NCT_CORRUPT_ZIP",
				detail: "invalid local file header",
			};
		}

		const localFlags = view.getUint16(lh + 6, true);
		if ((localFlags & 0x0041) !== 0) {
			return {
				ok: false,
				code: "NCT_ENCRYPTED_ZIP",
				detail: "encrypted local header",
			};
		}

		const localNameLen = view.getUint16(lh + 26, true);
		const localExtraLen = view.getUint16(lh + 28, true);
		if (
			lh + 30 + localNameLen + localExtraLen > actualCdOffset ||
			localNameLen !== nameBytes.length ||
			!nameBytes.every((b, idx) => b === bytes[lh + 30 + idx]) ||
			view.getUint16(lh + 8, true) !== method ||
			(localFlags & 8) !== (flags & 8) ||
			(!(flags & 8) &&
				(view.getUint32(lh + 14, true) !== crc32 ||
					view.getUint32(lh + 18, true) !== compressedSize ||
					view.getUint32(lh + 22, true) !== uncompressedSize))
		) {
			return {
				ok: false,
				code: "NCT_CORRUPT_ZIP",
				detail: "local and central headers differ",
			};
		}

		let entryPath: string;
		try {
			entryPath = readUtf8Strict(nameBytes);
		} catch {
			return {
				ok: false,
				code: "NCT_UNSAFE_PATH",
				detail: "invalid UTF-8 in ZIP entry path",
			};
		}

		if (entryPath.endsWith("/")) {
			const dirPath = entryPath.slice(0, -1);
			if (isUnsafeZipPath(dirPath)) {
				return {
					ok: false,
					code: "NCT_UNSAFE_PATH",
					detail: `unsafe directory path: ${entryPath}`,
				};
			}
			if (compressedSize !== 0 || uncompressedSize !== 0) {
				return {
					ok: false,
					code: "NCT_CORRUPT_ZIP",
					detail: `directory entry has non-zero size: ${entryPath}`,
				};
			}
			continue;
		}

		if (isUnsafeZipPath(entryPath)) {
			return {
				ok: false,
				code: "NCT_UNSAFE_PATH",
				detail: `unsafe entry path: ${entryPath}`,
			};
		}

		const lowerPath = entryPath.toLowerCase();
		if (entryMap.has(entryPath) || seenLowerPaths.has(lowerPath)) {
			return {
				ok: false,
				code: "NCT_UNSAFE_PATH",
				detail: `duplicate entry path: ${entryPath}`,
			};
		}

		if (!isAllowedNctFileExtension(entryPath)) {
			return {
				ok: false,
				code: "NCT_DISALLOWED_FILE_TYPE",
				detail: `disallowed file extension in entry: ${entryPath}`,
			};
		}

		if (method === 0 && compressedSize !== uncompressedSize) {
			return {
				ok: false,
				code: "NCT_DECOMPRESSION_BOMB",
				detail: `stored entry size mismatch on ${entryPath}`,
			};
		}

		totalDeclaredUncompressedBytes += uncompressedSize;
		if (totalDeclaredUncompressedBytes > maxUncompressedBytes) {
			return {
				ok: false,
				code: "NCT_DECOMPRESSION_BOMB",
				detail: `declared uncompressed total ${totalDeclaredUncompressedBytes} exceeds ${mode} limit of ${maxUncompressedBytes} bytes`,
			};
		}

		seenLowerPaths.add(lowerPath);
		entryMap.set(entryPath, {
			path: entryPath,
			method,
			flags,
			crc32,
			compressedSize,
			uncompressedSize,
			localHeaderOffset: lh,
		});
		entries.push({
			path: entryPath,
			compressedSize,
			uncompressedSize,
		});
	}

	let actualExtractedBytes = 0;

	// 3. Extract and validate manifest.json
	const manifestEntry = entryMap.get("manifest.json");
	if (!manifestEntry) {
		return {
			ok: false,
			code: "NCT_MISSING_MANIFEST",
			detail: "manifest.json is missing from archive",
		};
	}

	const manifestExtracted = await extractZipEntry(
		bytes,
		view,
		manifestEntry,
		zipBaseOffset,
		actualCdOffset,
		MAX_NCT_JSON_ENTRY_BYTES,
		maxUncompressedBytes - actualExtractedBytes,
	);
	if (!manifestExtracted.ok) {
		return manifestExtracted;
	}
	actualExtractedBytes += manifestExtracted.bytes.byteLength;

	let manifestRaw: unknown;
	try {
		manifestRaw = JSON.parse(readUtf8Strict(manifestExtracted.bytes));
	} catch (err) {
		return {
			ok: false,
			code: "NCT_INVALID_MANIFEST",
			detail: err instanceof Error ? err.message : "invalid manifest JSON",
		};
	}

	const manifestValidation = validateNctManifest(manifestRaw);
	if (!manifestValidation.ok) {
		return manifestValidation;
	}
	const { manifest } = manifestValidation;

	// 4. Extract and validate entry_card (default card.json)
	const cardEntry = entryMap.get(manifest.entry_card);
	if (!cardEntry) {
		return {
			ok: false,
			code: "NCT_MISSING_CARD",
			detail: `entry_card not found in archive: ${manifest.entry_card}`,
		};
	}

	const cardExtracted = await extractZipEntry(
		bytes,
		view,
		cardEntry,
		zipBaseOffset,
		actualCdOffset,
		MAX_NCT_JSON_ENTRY_BYTES,
		maxUncompressedBytes - actualExtractedBytes,
	);
	if (!cardExtracted.ok) {
		return cardExtracted;
	}
	actualExtractedBytes += cardExtracted.bytes.byteLength;

	let cardRawJson: Record<string, unknown>;
	try {
		const parsedCard: unknown = JSON.parse(readUtf8Strict(cardExtracted.bytes));
		if (!isPlainObject(parsedCard)) {
			return {
				ok: false,
				code: "NCT_INVALID_CARD_JSON",
				detail: "entry_card JSON must be an object",
			};
		}
		cardRawJson = parsedCard;
	} catch (err) {
		return {
			ok: false,
			code: "NCT_INVALID_CARD_JSON",
			detail: err instanceof Error ? err.message : "invalid entry_card JSON",
		};
	}

	// 5. Reference integrity check across manifest paths
	const referencedPaths: Array<{ label: string; path: string | undefined }> = [
		{ label: "manifest.avatar.path", path: manifest.avatar?.path },
		{ label: "manifest.preview", path: manifest.preview },
		{ label: "manifest.default_background", path: manifest.default_background },
		{ label: "manifest.audio_preset", path: manifest.audio_preset },
	];
	for (let i = 0; i < manifest.scenes.length; i++) {
		const scene = manifest.scenes[i];
		referencedPaths.push(
			{ label: `manifest.scenes[${i}].background`, path: scene.background },
			{ label: `manifest.scenes[${i}].bgm`, path: scene.bgm },
		);
	}
	for (const ref of referencedPaths) {
		if (ref.path !== undefined && !entryMap.has(ref.path)) {
			return {
				ok: false,
				code: "NCT_MISSING_REFERENCED_ENTRY",
				detail: `${ref.label} not found in archive: ${ref.path}`,
			};
		}
	}

	// 6. Avatar policy enforcement (store vs local)
	if (!manifest.avatar && !manifest.avatar_ref) {
		return {
			ok: false,
			code: "NCT_MISSING_AVATAR",
			detail: "manifest must declare either avatar or avatar_ref",
		};
	}

	if (mode === "store" && manifest.avatar) {
		const avatarEntry = entryMap.get(manifest.avatar.path);
		if (!manifest.avatar_ref && manifest.avatar.speech_tier === "full") {
			return {
				ok: false,
				code: "NCT_STORE_FULL_AVATAR_REQUIRES_REF",
				detail:
					"store mode requires avatar_ref for full speech_tier avatars instead of embedding",
			};
		}
		if (
			avatarEntry &&
			avatarEntry.uncompressedSize > MAX_NCT_STORE_EMBEDDED_AVATAR_BYTES
		) {
			return {
				ok: false,
				code: "NCT_STORE_FULL_AVATAR_REQUIRES_REF",
				detail: `embedded avatar size ${avatarEntry.uncompressedSize} exceeds store limit of ${MAX_NCT_STORE_EMBEDDED_AVATAR_BYTES} bytes`,
			};
		}
	}

	// 7. Optional audio_preset extraction, v0.2 voice-clone validation & fallback
	let audioPreset: NctAudioPreset | undefined;
	let voiceClone: NctVoiceCloneResolution | undefined;
	if (manifest.audio_preset !== undefined) {
		const presetEntry = entryMap.get(manifest.audio_preset);
		if (!presetEntry) {
			return {
				ok: false,
				code: "NCT_MISSING_REFERENCED_ENTRY",
				detail: `audio_preset not found in archive: ${manifest.audio_preset}`,
			};
		}
		const presetExtracted = await extractZipEntry(
			bytes,
			view,
			presetEntry,
			zipBaseOffset,
			actualCdOffset,
			MAX_NCT_JSON_ENTRY_BYTES,
			maxUncompressedBytes - actualExtractedBytes,
		);
		if (!presetExtracted.ok) {
			return presetExtracted;
		}
		actualExtractedBytes += presetExtracted.bytes.byteLength;

		let presetRaw: unknown;
		try {
			presetRaw = JSON.parse(readUtf8Strict(presetExtracted.bytes));
		} catch (err) {
			return {
				ok: false,
				code: "NCT_INVALID_AUDIO_PRESET",
				detail:
					err instanceof Error ? err.message : "invalid audio_preset JSON",
			};
		}

		const presetValidation = validateAudioPreset(presetRaw, entryMap);
		if (!presetValidation.ok) {
			return presetValidation;
		}
		audioPreset = presetValidation.preset;

		const ttsMode: NctTtsMode = audioPreset.tts_mode ?? "cloud_preset";
		if (ttsMode === "cloud_preset") {
			voiceClone = {
				ttsMode: "cloud_preset",
				hasEmbeddedVoiceRef: false,
				effectiveTtsMode: "cloud_preset",
			};
		} else {
			const refPath = audioPreset.voice_ref_path ?? DEFAULT_NCT_VOICE_REF_PATH;
			const refEntry = entryMap.get(refPath);
			if (!refEntry) {
				voiceClone = {
					ttsMode: "zero_shot_clone",
					hasEmbeddedVoiceRef: false,
					effectiveTtsMode: "cloud_preset_fallback",
					fallbackVoice: audioPreset.fallback_voice,
				};
			} else {
				if (refEntry.uncompressedSize > MAX_NCT_VOICE_REF_BYTES) {
					return {
						ok: false,
						code: "NCT_VOICE_REF_TOO_LARGE",
						detail: `voice-ref ${refPath} size ${refEntry.uncompressedSize} exceeds ${MAX_NCT_VOICE_REF_BYTES} bytes`,
					};
				}
				if (
					!isValidIso8601Timestamp(audioPreset.consent_at) ||
					!isVoiceConsentScope(audioPreset.consent_scope)
				) {
					return {
						ok: false,
						code: "NCT_VOICE_REF_MISSING_CONSENT",
						detail:
							"embedded voice-ref requires valid consent_at (ISO-8601) and consent_scope",
					};
				}

				const refExtracted = await extractZipEntry(
					bytes,
					view,
					refEntry,
					zipBaseOffset,
					actualCdOffset,
					MAX_NCT_VOICE_REF_BYTES,
					maxUncompressedBytes - actualExtractedBytes,
				);
				if (!refExtracted.ok) {
					return refExtracted;
				}
				actualExtractedBytes += refExtracted.bytes.byteLength;

				if (refExtracted.bytes.byteLength > MAX_NCT_VOICE_REF_BYTES) {
					return {
						ok: false,
						code: "NCT_VOICE_REF_TOO_LARGE",
						detail: `voice-ref ${refPath} extracted size ${refExtracted.bytes.byteLength} exceeds ${MAX_NCT_VOICE_REF_BYTES} bytes`,
					};
				}

				if (
					!audioPreset.ref_sha256 ||
					!SHA256_HEX_RE.test(audioPreset.ref_sha256)
				) {
					return {
						ok: false,
						code: "NCT_VOICE_REF_HASH_MISMATCH",
						detail:
							"embedded voice-ref requires a valid 64-hex ref_sha256 digest",
					};
				}

				const actualSha256 = await computeSha256Hex(refExtracted.bytes);
				if (actualSha256 !== audioPreset.ref_sha256.toLowerCase()) {
					return {
						ok: false,
						code: "NCT_VOICE_REF_HASH_MISMATCH",
						detail: `voice-ref SHA-256 mismatch: expected ${audioPreset.ref_sha256.toLowerCase()}, got ${actualSha256}`,
					};
				}

				const wavCheck = inspectVoiceRefWavBytes(refExtracted.bytes);
				if (!wavCheck.ok) {
					return wavCheck;
				}

				voiceClone = {
					ttsMode: "zero_shot_clone",
					hasEmbeddedVoiceRef: true,
					effectiveTtsMode: "zero_shot_clone",
					voiceRefPath: refPath,
					refSha256: actualSha256,
					fallbackVoice: audioPreset.fallback_voice,
					durationSec: wavCheck.info.durationSec,
				};
			}
		}
	}

	return {
		ok: true,
		pkg: {
			mode,
			manifest,
			cardRawJson,
			...(audioPreset !== undefined ? { audioPreset } : {}),
			...(voiceClone !== undefined ? { voiceClone } : {}),
			entries,
			totalCompressedBytes: bytes.byteLength,
			totalDeclaredUncompressedBytes,
			hasEmbeddedAvatar: Boolean(manifest.avatar),
			requiresRemoteAvatarDownload: Boolean(
				manifest.avatar_ref && !manifest.avatar,
			),
		},
	};
}
