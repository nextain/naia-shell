/**
 * Bounded VRM (GLB) & NVA (ZIP) thumbnail extraction and LRU object URL cache.
 *
 * Pure binary/ZIP extraction with zero Three.js/WebGL dependency and strict
 * bounds + magic-byte checks (fail-closed, PNG/JPEG/WebP only).
 */

import { unzipSync } from "fflate";
import { normalizeNvaRelativePath } from "./nva";
import { isValidVrmGlbHeader } from "./vrm-glb-header";
import { webAdkOpfsPath } from "./web-runtime/web-adk-path";
import { getOpfsWebFs, isLocalBridgeWebFsActive } from "./web-runtime/web-fs";
import {
	MAX_WEB_NVA_ARCHIVE_BYTES,
	WEB_NVA_FILES_DIR,
} from "./web-runtime/web-nva-archive";
import {
	WEB_SETTINGS_VRM_DIR,
	readWebSettingsAssetBlob,
} from "./web-runtime/web-settings-assets";

export type ExtractedThumbnailMimeType =
	| "image/png"
	| "image/jpeg"
	| "image/webp";

export interface ExtractedAvatarThumbnail {
	readonly bytes: Uint8Array;
	readonly mimeType: ExtractedThumbnailMimeType;
}

export { isValidVrmGlbHeader };

const GLB_CHUNK_JSON = 0x4e4f534a; // "JSON"
const GLB_CHUNK_BIN = 0x004e4942; // "BIN\0"
const MAX_GLB_JSON_BYTES = 32 * 1024 * 1024;
const MAX_VRM_IMAGE_BYTES = 20 * 1024 * 1024;
const MAX_VRM_DATA_URI_BASE64_CHARS = 28 * 1024 * 1024;

const MAX_NVA_MANIFEST_BYTES = 512 * 1024;
const MAX_NVA_IMAGE_BYTES = 15 * 1024 * 1024;
const MAX_NVA_IMAGE_ENTRIES = 24;
const MAX_NVA_VIDEO_CLIP_BYTES = 64 * 1024 * 1024;

const THUMB_CACHE_MAX_ENTRIES = 64;

const IMAGE_EXTENSIONS = [".png", ".webp", ".jpg", ".jpeg"] as const;

const CANONICAL_NVA_THUMBNAIL_PATHS = [
	"thumbnail.png",
	"thumbnail.webp",
	"thumbnail.jpg",
	"thumbnail.jpeg",
	"preview.png",
	"preview.webp",
	"preview.jpg",
	"preview.jpeg",
	"speech_expressive/anchor.png",
	"speech_expressive/anchor.webp",
	"speech_expressive/anchor.jpg",
	"speech_expressive/anchor.jpeg",
	"speech/neutral-head.png",
	"speech/neutral-head.webp",
	"speech/neutral-head.jpg",
	"speech/neutral-head.jpeg",
	"assets/reference.png",
	"assets/reference.webp",
	"assets/reference.jpg",
	"assets/reference.jpeg",
	"idle.webp",
	"idle.png",
	"idle.jpg",
	"idle.jpeg",
] as const;

function isSafeNonNegativeInt(value: unknown): value is number {
	return (
		typeof value === "number" &&
		Number.isSafeInteger(value) &&
		value >= 0
	);
}

/**
 * Sniffs actual raster image magic bytes (PNG / JPEG / WebP only).
 * Rejects SVG, HTML, and unknown binary payloads (fail-closed).
 */
export function sniffAvatarImageMime(
	bytes: Uint8Array,
): ExtractedThumbnailMimeType | null {
	if (bytes.byteLength >= 8) {
		if (
			bytes[0] === 0x89 &&
			bytes[1] === 0x50 &&
			bytes[2] === 0x4e &&
			bytes[3] === 0x47 &&
			bytes[4] === 0x0d &&
			bytes[5] === 0x0a &&
			bytes[6] === 0x1a &&
			bytes[7] === 0x0a
		) {
			return "image/png";
		}
	}
	if (bytes.byteLength >= 3) {
		if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
			return "image/jpeg";
		}
	}
	if (bytes.byteLength >= 12) {
		if (
			bytes[0] === 0x52 &&
			bytes[1] === 0x49 &&
			bytes[2] === 0x46 &&
			bytes[3] === 0x46 &&
			bytes[8] === 0x57 &&
			bytes[9] === 0x45 &&
			bytes[10] === 0x42 &&
			bytes[11] === 0x50
		) {
			return "image/webp";
		}
	}
	return null;
}

function decodeBase64ToBytes(base64: string): Uint8Array | null {
	const cleaned = base64.replace(/[\r\n\s]+/g, "");
	if (!cleaned || cleaned.length > MAX_VRM_DATA_URI_BASE64_CHARS) return null;
	if (!/^[A-Za-z0-9+/]*={0,2}$/.test(cleaned)) return null;
	try {
		const binary = atob(cleaned);
		const out = new Uint8Array(binary.length);
		for (let i = 0; i < binary.length; i++) {
			out[i] = binary.charCodeAt(i);
		}
		return out;
	} catch {
		return null;
	}
}

/**
 * Extracts the embedded portrait thumbnail from a VRM (GLB v2) binary.
 * Supports both VRM 1.0 (`VRMC_vrm.meta.thumbnailImage`) and VRM 0.x (`VRM.meta.texture`).
 * Returns a standalone `.slice()` copy so the full VRM buffer is not retained.
 */
export function extractVrmThumbnailFromBytes(
	bytes: Uint8Array,
): ExtractedAvatarThumbnail | null {
	if (!isValidVrmGlbHeader(bytes) || bytes.byteLength < 20) return null;
	const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
	const totalLength = view.getUint32(8, true);
	if (totalLength < 20 || totalLength > bytes.byteLength) return null;

	let jsonChunk: Uint8Array | null = null;
	let binChunk: Uint8Array | null = null;
	let offset = 12;

	while (offset < totalLength) {
		if (offset + 8 > totalLength) return null;
		const chunkLength = view.getUint32(offset, true);
		const chunkType = view.getUint32(offset + 4, true);
		const dataStart = offset + 8;
		if (chunkLength > totalLength - dataStart) return null;

		if (chunkType === GLB_CHUNK_JSON && jsonChunk === null) {
			if (chunkLength === 0 || chunkLength > MAX_GLB_JSON_BYTES) return null;
			jsonChunk = bytes.subarray(dataStart, dataStart + chunkLength);
		} else if (chunkType === GLB_CHUNK_BIN && binChunk === null) {
			binChunk = bytes.subarray(dataStart, dataStart + chunkLength);
		}
		offset = dataStart + chunkLength;
	}

	if (!jsonChunk) return null;

	let gltf: Record<string, unknown>;
	try {
		const parsed: unknown = JSON.parse(new TextDecoder().decode(jsonChunk));
		if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
			return null;
		}
		gltf = parsed as Record<string, unknown>;
	} catch {
		return null;
	}

	const extensions =
		gltf.extensions && typeof gltf.extensions === "object"
			? (gltf.extensions as Record<string, unknown>)
			: null;
	if (!extensions) return null;

	let imageIndex: number | null = null;

	// VRM 1.0: extensions.VRMC_vrm.meta.thumbnailImage
	const vrm1 =
		extensions.VRMC_vrm && typeof extensions.VRMC_vrm === "object"
			? (extensions.VRMC_vrm as Record<string, unknown>)
			: null;
	const vrm1Meta =
		vrm1?.meta && typeof vrm1.meta === "object"
			? (vrm1.meta as Record<string, unknown>)
			: null;
	if (isSafeNonNegativeInt(vrm1Meta?.thumbnailImage)) {
		imageIndex = vrm1Meta.thumbnailImage;
	}

	// VRM 0.x: extensions.VRM.meta.texture -> textures[texIdx].source
	if (imageIndex === null) {
		const vrm0 =
			extensions.VRM && typeof extensions.VRM === "object"
				? (extensions.VRM as Record<string, unknown>)
				: null;
		const vrm0Meta =
			vrm0?.meta && typeof vrm0.meta === "object"
				? (vrm0.meta as Record<string, unknown>)
				: null;
		if (isSafeNonNegativeInt(vrm0Meta?.texture)) {
			const textures = Array.isArray(gltf.textures) ? gltf.textures : null;
			const tex = textures?.[vrm0Meta.texture];
			if (tex && typeof tex === "object") {
				const source = (tex as Record<string, unknown>).source;
				if (isSafeNonNegativeInt(source)) {
					imageIndex = source;
				}
			}
		}
	}

	if (imageIndex === null) return null;

	const images = Array.isArray(gltf.images) ? gltf.images : null;
	const imageObj = images?.[imageIndex];
	if (!imageObj || typeof imageObj !== "object") return null;
	const imageRecord = imageObj as Record<string, unknown>;

	let rawImageBytes: Uint8Array | null = null;

	if (isSafeNonNegativeInt(imageRecord.bufferView)) {
		if (!binChunk) return null;
		const bufferViews = Array.isArray(gltf.bufferViews)
			? gltf.bufferViews
			: null;
		const bvObj = bufferViews?.[imageRecord.bufferView];
		if (!bvObj || typeof bvObj !== "object") return null;
		const bv = bvObj as Record<string, unknown>;
		const byteOffset = bv.byteOffset === undefined ? 0 : bv.byteOffset;
		const byteLength = bv.byteLength;
		if (!isSafeNonNegativeInt(byteOffset) || !isSafeNonNegativeInt(byteLength)) {
			return null;
		}
		if (
			byteLength <= 0 ||
			byteLength > MAX_VRM_IMAGE_BYTES ||
			byteOffset > binChunk.byteLength - byteLength
		) {
			return null;
		}
		rawImageBytes = binChunk.slice(byteOffset, byteOffset + byteLength);
	} else if (typeof imageRecord.uri === "string") {
		const match = /^data:image\/(png|jpeg|jpg|webp);base64,([\s\S]+)$/i.exec(
			imageRecord.uri.trim(),
		);
		if (!match) return null;
		const decoded = decodeBase64ToBytes(match[2]);
		if (
			!decoded ||
			decoded.byteLength === 0 ||
			decoded.byteLength > MAX_VRM_IMAGE_BYTES
		) {
			return null;
		}
		rawImageBytes = decoded;
	}

	if (!rawImageBytes) return null;
	const mimeType = sniffAvatarImageMime(rawImageBytes);
	if (!mimeType) return null;
	return { bytes: rawImageBytes, mimeType };
}

function isImagePath(path: string): boolean {
	const lower = path.toLowerCase();
	return IMAGE_EXTENSIONS.some((ext) => lower.endsWith(ext));
}

function stripSingleWrapperPrefix(
	normalizedPaths: readonly string[],
): string {
	if (normalizedPaths.some((p) => p.toLowerCase() === "manifest.json")) {
		return "";
	}
	const manifestEntry = normalizedPaths.find((p) => {
		const parts = p.split("/");
		return parts.length === 2 && parts[1].toLowerCase() === "manifest.json";
	});
	if (manifestEntry) {
		return `${manifestEntry.split("/")[0]}/`;
	}
	// If no manifest.json, check if all entries share one top-level directory
	const topDirs = new Set(
		normalizedPaths
			.map((p) => (p.includes("/") ? p.split("/")[0] : ""))
			.filter(Boolean),
	);
	if (
		topDirs.size === 1 &&
		normalizedPaths.every((p) => p.includes("/"))
	) {
		const [onlyDir] = topDirs;
		return `${onlyDir}/`;
	}
	return "";
}

function collectManifestImageCandidates(manifest: unknown): string[] {
	if (!manifest || typeof manifest !== "object" || Array.isArray(manifest)) {
		return [];
	}
	const m = manifest as Record<string, unknown>;
	const meta =
		m.meta && typeof m.meta === "object"
			? (m.meta as Record<string, unknown>)
			: null;
	const exprStates =
		m.expression_states && typeof m.expression_states === "object"
			? (m.expression_states as Record<string, unknown>)
			: null;
	const neutralState =
		exprStates?.neutral && typeof exprStates.neutral === "object"
			? (exprStates.neutral as Record<string, unknown>)
			: null;
	const speechExpressive =
		m.speech_expressive && typeof m.speech_expressive === "object"
			? (m.speech_expressive as Record<string, unknown>)
			: null;
	const speechMotion =
		m.speech_motion && typeof m.speech_motion === "object"
			? (m.speech_motion as Record<string, unknown>)
			: null;

	const rawCandidates: unknown[] = [
		meta?.thumbnail,
		m.thumbnail,
		neutralState?.preview_image,
		neutralState?.image,
		speechExpressive?.anchor,
		speechMotion?.neutral_head,
	];

	const out: string[] = [];
	for (const candidate of rawCandidates) {
		if (typeof candidate !== "string") continue;
		const normalized = normalizeNvaRelativePath(candidate);
		if (normalized && isImagePath(normalized)) {
			out.push(normalized);
		}
	}
	return out;
}

/**
 * Extracts a static portrait thumbnail image from an `.nva` ZIP archive.
 * Uses a strict `fflate` filter to skip large video/audio/atlas payloads.
 */
export function extractNvaThumbnailFromBytes(
	bytes: Uint8Array,
): ExtractedAvatarThumbnail | null {
	if (bytes.byteLength === 0 || bytes.byteLength > MAX_WEB_NVA_ARCHIVE_BYTES) {
		return null;
	}

	let imageCount = 0;
	let unzipped: Record<string, Uint8Array>;
	try {
		unzipped = unzipSync(bytes, {
			filter(file) {
				const normalized = normalizeNvaRelativePath(file.name);
				if (!normalized) return false;
				const lower = normalized.toLowerCase();
				if (
					lower === "manifest.json" ||
					(lower.endsWith("/manifest.json") && lower.split("/").length === 2)
				) {
					return file.originalSize <= MAX_NVA_MANIFEST_BYTES;
				}
				if (isImagePath(lower)) {
					if (imageCount >= MAX_NVA_IMAGE_ENTRIES) return false;
					if (file.originalSize > MAX_NVA_IMAGE_BYTES) return false;
					imageCount += 1;
					return true;
				}
				return false;
			},
		});
	} catch {
		return null;
	}

	const normalizedEntries = new Map<string, Uint8Array>();
	for (const [rawName, data] of Object.entries(unzipped)) {
		const normalized = normalizeNvaRelativePath(rawName);
		if (!normalized) continue;
		const lower = normalized.toLowerCase();
		if (
			(lower === "manifest.json" || lower.endsWith("/manifest.json")) &&
			data.byteLength > MAX_NVA_MANIFEST_BYTES
		) {
			continue;
		}
		if (isImagePath(lower) && data.byteLength > MAX_NVA_IMAGE_BYTES) {
			continue;
		}
		normalizedEntries.set(normalized, data);
	}

	if (normalizedEntries.size === 0) return null;

	const prefix = stripSingleWrapperPrefix(Array.from(normalizedEntries.keys()));
	const relMap = new Map<string, Uint8Array>();
	const relLowerMap = new Map<string, Uint8Array>();

	for (const [fullPath, data] of normalizedEntries.entries()) {
		const rel =
			prefix && fullPath.startsWith(prefix)
				? fullPath.slice(prefix.length)
				: fullPath;
		if (!rel) continue;
		relMap.set(rel, data);
		const lower = rel.toLowerCase();
		if (!relLowerMap.has(lower)) {
			relLowerMap.set(lower, data);
		}
	}

	const tryLookup = (relPath: string): ExtractedAvatarThumbnail | null => {
		const data = relMap.get(relPath) ?? relLowerMap.get(relPath.toLowerCase());
		if (!data || data.byteLength === 0 || data.byteLength > MAX_NVA_IMAGE_BYTES) {
			return null;
		}
		const mimeType = sniffAvatarImageMime(data);
		if (!mimeType) return null;
		return { bytes: data.slice(), mimeType };
	};

	// Priority 1: Manifest-declared relative image paths
	const manifestBytes = relLowerMap.get("manifest.json");
	if (manifestBytes) {
		try {
			const manifest: unknown = JSON.parse(
				new TextDecoder().decode(manifestBytes),
			);
			for (const candidate of collectManifestImageCandidates(manifest)) {
				const found = tryLookup(candidate);
				if (found) return found;
			}
		} catch {
			// Ignore malformed manifest and fall through to canonical filenames
		}
	}

	// Priority 2: Canonical fallback filenames
	for (const candidate of CANONICAL_NVA_THUMBNAIL_PATHS) {
		const found = tryLookup(candidate);
		if (found) return found;
	}

	return null;
}

function clipMimeType(path: string): string {
	const lower = path.toLowerCase();
	if (lower.endsWith(".webm")) return "video/webm";
	if (lower.endsWith(".mp4")) return "video/mp4";
	return "application/octet-stream";
}

function isStackedMp4Path(path: string): boolean {
	return /\.stacked\.mp4$/i.test(path);
}

/**
 * Browser-only fallback invoked ONLY when `extractNvaThumbnailFromBytes` returns `null`.
 * Unzips only the idle clip (<= 64 MiB), captures frame 0 into a 160x160 portrait
 * cover-cropped canvas (cropping the top half for `*.stacked.mp4`), and returns a blob URL.
 */
export async function extractNvaVideoFirstFrameBlobUrl(
	bytes: Uint8Array,
): Promise<string | null> {
	if (
		typeof document === "undefined" ||
		typeof URL === "undefined" ||
		typeof URL.createObjectURL !== "function"
	) {
		return null;
	}
	if (bytes.byteLength === 0 || bytes.byteLength > MAX_WEB_NVA_ARCHIVE_BYTES) {
		return null;
	}

	// Step 1: Read manifest.json only to discover idle clip path
	let manifestClipCandidates: string[] = [];
	try {
		const manifestMap = unzipSync(bytes, {
			filter(file) {
				const normalized = normalizeNvaRelativePath(file.name);
				if (!normalized) return false;
				const lower = normalized.toLowerCase();
				return (
					(lower === "manifest.json" ||
						(lower.endsWith("/manifest.json") &&
							lower.split("/").length === 2)) &&
					file.originalSize <= MAX_NVA_MANIFEST_BYTES
				);
			},
		});
		const firstManifest = Object.values(manifestMap)[0];
		if (firstManifest && firstManifest.byteLength <= MAX_NVA_MANIFEST_BYTES) {
			const parsed = JSON.parse(
				new TextDecoder().decode(firstManifest),
			) as Record<string, unknown>;
			const animations =
				parsed?.animations && typeof parsed.animations === "object"
					? (parsed.animations as Record<string, unknown>)
					: null;
			const idle =
				animations?.idle && typeof animations.idle === "object"
					? (animations.idle as Record<string, unknown>)
					: null;
			if (typeof idle?.clip === "string") {
				const norm = normalizeNvaRelativePath(idle.clip);
				if (norm) manifestClipCandidates.push(norm.toLowerCase());
			}
			const stacked =
				parsed?.stacked_alpha && typeof parsed.stacked_alpha === "object"
					? (parsed.stacked_alpha as Record<string, unknown>)
					: null;
			const stackedClips =
				stacked?.clips && typeof stacked.clips === "object"
					? (stacked.clips as Record<string, unknown>)
					: null;
			if (stackedClips) {
				for (const alt of Object.values(stackedClips)) {
					if (typeof alt === "string") {
						const norm = normalizeNvaRelativePath(alt);
						if (norm) manifestClipCandidates.push(norm.toLowerCase());
					}
				}
			}
		}
	} catch {
		manifestClipCandidates = [];
	}

	const targetClips = new Set<string>([
		...manifestClipCandidates,
		"clips/idle.webm",
		"clips/idle.mp4",
		"clips/idle.stacked.mp4",
	]);

	let extractedClipName = "";
	let extractedClipBytes: Uint8Array | null = null;
	try {
		const clipMap = unzipSync(bytes, {
			filter(file) {
				if (extractedClipBytes) return false;
				const normalized = normalizeNvaRelativePath(file.name);
				if (!normalized) return false;
				if (file.originalSize > MAX_NVA_VIDEO_CLIP_BYTES) return false;
				const lower = normalized.toLowerCase();
				const withoutWrapper = lower.includes("/")
					? lower.slice(lower.indexOf("/") + 1)
					: lower;
				if (targetClips.has(lower) || targetClips.has(withoutWrapper)) {
					return true;
				}
				return false;
			},
		});
		for (const [name, data] of Object.entries(clipMap)) {
			if (data.byteLength > 0 && data.byteLength <= MAX_NVA_VIDEO_CLIP_BYTES) {
				extractedClipName = name;
				extractedClipBytes = data;
				break;
			}
		}
	} catch {
		return null;
	}

	if (!extractedClipBytes) return null;

	const clipCopy = new Uint8Array(extractedClipBytes.byteLength);
	clipCopy.set(extractedClipBytes);
	const videoBlob = new Blob([clipCopy], {
		type: clipMimeType(extractedClipName),
	});
	const videoUrl = URL.createObjectURL(videoBlob);
	const video = document.createElement("video");
	video.muted = true;
	video.playsInline = true;
	video.preload = "auto";

	try {
		const loaded = await new Promise<boolean>((resolve) => {
			let settled = false;
			const finish = (ok: boolean) => {
				if (settled) return;
				settled = true;
				clearTimeout(timer);
				video.onloadeddata = null;
				video.onerror = null;
				resolve(ok);
			};
			const timer = setTimeout(() => finish(false), 3000);
			video.onloadeddata = () => finish(true);
			video.onerror = () => finish(false);
			video.src = videoUrl;
			if (typeof video.load === "function") {
				video.load();
			}
		});
		if (!loaded || !video.videoWidth || !video.videoHeight) {
			return null;
		}
		const sourceWidth = video.videoWidth;
		const sourceHeight = isStackedMp4Path(extractedClipName)
			? Math.max(1, Math.floor(video.videoHeight / 2))
			: video.videoHeight;

		const size = 160;
		const canvas = document.createElement("canvas");
		canvas.width = size;
		canvas.height = size;
		const ctx = canvas.getContext("2d");
		if (!ctx) return null;

		// Portrait cover-crop anchored near the top (head/face region)
		const cropSize = Math.min(sourceWidth, sourceHeight);
		const sx = Math.max(0, Math.floor((sourceWidth - cropSize) / 2));
		const sy = 0;
		ctx.drawImage(video, sx, sy, cropSize, cropSize, 0, 0, size, size);

		const outBlob = await new Promise<Blob | null>((resolve) => {
			if (typeof canvas.toBlob !== "function") {
				resolve(null);
				return;
			}
			canvas.toBlob((blob) => resolve(blob), "image/webp", 0.85);
		});
		if (!outBlob) return null;
		return URL.createObjectURL(outBlob);
	} catch {
		return null;
	} finally {
		video.pause?.();
		video.removeAttribute("src");
		URL.revokeObjectURL(videoUrl);
	}
}

// ---------------------------------------------------------------------------
// Bounded LRU Object URL Cache (max 64 entries)
// ---------------------------------------------------------------------------

const thumbnailCache = new Map<string, string | null>();

function revokeBlobUrlIfUnused(url: string | null | undefined): void {
	if (!url || !url.startsWith("blob:")) return;
	for (const value of thumbnailCache.values()) {
		if (value === url) return;
	}
	try {
		URL.revokeObjectURL(url);
	} catch {
		// Ignore in environments without revokeObjectURL
	}
}

function setCachedEntry(key: string, url: string | null): void {
	if (!key) return;
	const prev = thumbnailCache.get(key);
	if (thumbnailCache.has(key)) {
		thumbnailCache.delete(key);
	}
	thumbnailCache.set(key, url);
	if (prev && prev !== url) {
		revokeBlobUrlIfUnused(prev);
	}
	while (thumbnailCache.size > THUMB_CACHE_MAX_ENTRIES) {
		const oldestKey = thumbnailCache.keys().next().value;
		if (oldestKey === undefined) break;
		const oldestUrl = thumbnailCache.get(oldestKey);
		thumbnailCache.delete(oldestKey);
		revokeBlobUrlIfUnused(oldestUrl);
	}
}

export function getCachedAvatarThumbnail(key: string): string | null | undefined {
	if (!thumbnailCache.has(key)) return undefined;
	const value = thumbnailCache.get(key) ?? null;
	// Refresh LRU recency
	thumbnailCache.delete(key);
	thumbnailCache.set(key, value);
	return value;
}

export function primeAvatarThumbnail(key: string, url: string | null): void {
	setCachedEntry(key, url);
}

export function revokeAvatarThumbnail(key: string): void {
	if (!thumbnailCache.has(key)) return;
	const prev = thumbnailCache.get(key);
	thumbnailCache.delete(key);
	revokeBlobUrlIfUnused(prev);
}

export function pruneAvatarThumbnails(activeKeys: Iterable<string>): void {
	const keep = new Set(activeKeys);
	for (const key of Array.from(thumbnailCache.keys())) {
		if (!keep.has(key)) {
			const prev = thumbnailCache.get(key);
			thumbnailCache.delete(key);
			revokeBlobUrlIfUnused(prev);
		}
	}
}

export function clearAvatarThumbnailCache(): void {
	const urls = new Set<string>();
	for (const value of thumbnailCache.values()) {
		if (value && value.startsWith("blob:")) {
			urls.add(value);
		}
	}
	thumbnailCache.clear();
	for (const url of urls) {
		try {
			URL.revokeObjectURL(url);
		} catch {
			// Ignore
		}
	}
}

function createBlobUrlFromExtracted(
	extracted: ExtractedAvatarThumbnail | null,
): string | null {
	if (!extracted) return null;
	if (typeof URL === "undefined" || typeof URL.createObjectURL !== "function") {
		return null;
	}
	const copy = new Uint8Array(extracted.bytes.byteLength);
	copy.set(extracted.bytes);
	return URL.createObjectURL(new Blob([copy], { type: extracted.mimeType }));
}

async function readBlobOrFileBytes(blob: Blob): Promise<Uint8Array> {
	if (typeof blob.arrayBuffer === "function") {
		return new Uint8Array(await blob.arrayBuffer());
	}
	return new Uint8Array(await new Response(blob).arrayBuffer());
}

/**
 * Extracts a thumbnail object URL directly from a user-selected File (`.vrm` or `.nva`)
 * for immediate import preview.
 */
export async function extractAvatarThumbnailUrlFromFile(
	kind: "vrm-files" | "nva-files",
	file: File,
): Promise<string | null> {
	try {
		const bytes = await readBlobOrFileBytes(file);
		if (kind === "vrm-files") {
			return createBlobUrlFromExtracted(extractVrmThumbnailFromBytes(bytes));
		}
		const staticThumb = extractNvaThumbnailFromBytes(bytes);
		if (staticThumb) {
			return createBlobUrlFromExtracted(staticThumb);
		}
		return await extractNvaVideoFirstFrameBlobUrl(bytes);
	} catch {
		return null;
	}
}

/**
 * Reads an OPFS-stored web VRM file, extracts its embedded GLB portrait thumbnail,
 * and caches the resulting object URL.
 */
export async function readWebVrmThumbnailUrl(
	path: string,
): Promise<string | null> {
	const trimmed = path.trim();
	if (!trimmed) return null;
	const cached = getCachedAvatarThumbnail(trimmed);
	if (cached !== undefined) return cached;

	const fullPath = trimmed.startsWith(`${WEB_SETTINGS_VRM_DIR}/`)
		? trimmed
		: `${WEB_SETTINGS_VRM_DIR}/${trimmed.split(/[/\\]/).filter(Boolean).pop() ?? trimmed}`;

	try {
		const blob = await readWebSettingsAssetBlob(fullPath);
		const bytes = await readBlobOrFileBytes(blob);
		const url = createBlobUrlFromExtracted(extractVrmThumbnailFromBytes(bytes));
		setCachedEntry(trimmed, url);
		return url;
	} catch {
		setCachedEntry(trimmed, null);
		return null;
	}
}

/**
 * Reads an OPFS-stored web `.nva` archive, extracts its portrait thumbnail
 * (static image first, then video frame-0 fallback), and caches the object URL.
 */
export async function readWebNvaThumbnailUrl(
	nvaModel: string,
): Promise<string | null> {
	const trimmed = nvaModel.trim();
	if (!trimmed) return null;
	const cached = getCachedAvatarThumbnail(trimmed);
	if (cached !== undefined) return cached;

	const leaf = trimmed.split(/[/\\]/).filter(Boolean).pop() ?? trimmed;
	const fullPath = trimmed.startsWith(`${WEB_NVA_FILES_DIR}/`)
		? trimmed
		: `${WEB_NVA_FILES_DIR}/${leaf}`;

	if (isLocalBridgeWebFsActive()) {
		try {
			const relPath = webAdkOpfsPath(`naia-settings/nva-files/${leaf}`);
			const bytes = (await getOpfsWebFs().readBytes?.(relPath)) ?? null;
			if (!bytes || bytes.byteLength === 0) {
				return null;
			}
			const staticThumb = extractNvaThumbnailFromBytes(bytes);
			const url = staticThumb
				? createBlobUrlFromExtracted(staticThumb)
				: await extractNvaVideoFirstFrameBlobUrl(bytes);
			setCachedEntry(trimmed, url);
			return url;
		} catch {
			return null;
		}
	}

	try {
		const blob = await readWebSettingsAssetBlob(fullPath);
		const bytes = await readBlobOrFileBytes(blob);
		const staticThumb = extractNvaThumbnailFromBytes(bytes);
		const url = staticThumb
			? createBlobUrlFromExtracted(staticThumb)
			: await extractNvaVideoFirstFrameBlobUrl(bytes);
		setCachedEntry(trimmed, url);
		return url;
	} catch {
		setCachedEntry(trimmed, null);
		return null;
	}
}
