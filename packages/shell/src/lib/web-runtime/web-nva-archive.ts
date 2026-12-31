/**
 * Browser OPFS `.nva` archive reader and asset listing for Web edition (R17).
 *
 * Files imported into `opfs://naia-adk/naia-settings/nva-files/` via the File
 * Explorer stay stored as original `.nva` ZIP archives (preserving download
 * fidelity for FR-WEB-SETTINGS-FILES.3), while the Avatar settings picker and
 * `VideoAvatarCanvas` list and play them directly in the browser without native
 * Tauri IPC or server uploads.
 */

import { unzipSync } from "fflate";
import {
	isStackedAlphaClipUrl,
	shouldUseStackedAlpha,
} from "../avatar/nva-stacked-alpha";
import { isKioskDemo } from "../kiosk-demo/flag";
import { Logger } from "../logger";
import {
	type NvaManifest,
	assertValidNvaCanvasDimensions,
	collectNvaManifestClipEntries,
	collectNvaManifestClipPaths,
	isPrebakedNvaManifest,
	normalizeNvaRelativePath,
	normalizeNvaStackedAlphaClips,
	parseNvaManifest,
	resolveNvaAssetPath,
} from "../nva";
import type { NvaManifestDisplayMeta } from "../nva-display";
import { WEB_ADK_PATH, webAdkOpfsPath } from "./web-adk-path";
import { getOpfsWebFs, getWebFs, isLocalBridgeWebFsActive, type WebFs } from "./web-fs";
import {
	hasParentDirectorySegment,
	isBenignWebSettingsListError,
	isNotFoundError,
	splitWebAdkPath,
} from "./web-adk-policy";
import { WEB_NVA_ASSETS } from "./web-assets";

export const WEB_NVA_FILES_DIR = `${WEB_ADK_PATH}/naia-settings/nva-files`;
export const WEB_NVA_RETRY_EVENT = "naia-web-nva-retry";
export const WEB_SETTINGS_ASSETS_CHANGED_EVENT =
	"naia-web-settings-assets-changed";

export const MAX_WEB_NVA_ARCHIVE_BYTES = 256 * 1024 * 1024;
const MAX_WEB_NVA_ENTRIES = 512;
const MAX_WEB_NVA_UNZIPPED_BYTES = 512 * 1024 * 1024;
const SHOWCASE_NVA_NAME_RE = /^showcase-([A-Za-z0-9_-]+)(?:\.nva)?$/i;
const SAFE_CUSTOM_NVA_FILENAME_RE = /^[\p{L}\p{N}][\p{L}\p{N}._\- ]{0,127}\.nva$/iu;
const SHOWCASE_HYDRATE_TIMEOUT_MS = 20_000;

function isSafeCustomNvaLeaf(leaf: string): boolean {
	if (!leaf || leaf.length > 128 || leaf !== leaf.trim()) return false;
	if (
		leaf.includes("..") ||
		leaf.includes("/") ||
		leaf.includes("\\") ||
		leaf.includes("\0")
	) {
		return false;
	}
	return SAFE_CUSTOM_NVA_FILENAME_RE.test(leaf);
}

/**
 * Extract the public showcase ID from an NVA model identifier such as
 * `"showcase-shw_b5fcde11dd20.nva"` or `"showcase-shw_b5fcde11dd20"`.
 */
export function extractShowcaseNvaId(nvaModel: string): string | null {
	const trimmed = nvaModel.trim();
	if (!trimmed || hasParentDirectorySegment(trimmed)) return null;
	const leaf = trimmed.split(/[/\\]/).filter(Boolean).pop() ?? "";
	const match = SHOWCASE_NVA_NAME_RE.exec(leaf);
	return match?.[1] ?? null;
}

/**
 * Returns true when `nvaModel` is a safe custom `.nva` filename or showcase
 * archive identifier (not a path traversal or malformed string).
 */
export function isCustomUploadedNvaFileName(nvaModel: string): boolean {
	const trimmed = nvaModel.trim();
	if (!trimmed || hasParentDirectorySegment(trimmed)) return false;
	const leaf = trimmed.split(/[/\\]/).filter(Boolean).pop() ?? "";
	if (!leaf || leaf === "." || leaf === "..") return false;
	return SHOWCASE_NVA_NAME_RE.test(leaf) || isSafeCustomNvaLeaf(leaf);
}

/**
 * Save a downloaded or uploaded `.nva` binary archive directly into local
 * browser OPFS (`naia-adk/naia-settings/nva-files/<fileName>`), bypassing any
 * active remote Master Bridge WSS relay.
 */
export async function saveWebUploadedNvaArchive(
	fileName: string,
	bytes: Uint8Array,
): Promise<string> {
	const trimmed = fileName.trim();
	const leaf = trimmed.split(/[/\\]/).filter(Boolean).pop() ?? "";
	if (
		!leaf ||
		hasParentDirectorySegment(trimmed) ||
		!isSafeCustomNvaLeaf(leaf)
	) {
		throw new Error("nva_invalid_filename");
	}
	const opfs = getOpfsWebFs();
	const relDir = webAdkOpfsPath("naia-settings/nva-files");
	const relPath = `${relDir}/${leaf}`;
	await opfs.ensureDir(relDir);
	await opfs.writeBytes(relPath, bytes);
	return relPath;
}

export interface LoadedWebNvaArchive {
	readonly bundleDir: string;
	readonly manifest: NvaManifest;
	/** ZIP 안의 정규화 경로별 원본 바이트. 가져오기 검증을 노출한다. */
	readonly files: ReadonlyMap<string, Uint8Array>;
	resolveAssetUrl(
		relativePath: string,
		useStackedAlpha: boolean,
	): Promise<string>;
	loadAssetBlob(
		relativePath: string,
		useStackedAlpha: boolean,
	): Promise<Blob>;
}

function nvaAssetMimeType(path: string): string {
	const ext = path.split(".").pop()?.toLowerCase() ?? "";
	if (ext === "webm") return "video/webm";
	if (ext === "mp4") return "video/mp4";
	if (ext === "png") return "image/png";
	if (ext === "jpg" || ext === "jpeg") return "image/jpeg";
	if (ext === "webp") return "image/webp";
	if (ext === "json") return "application/json";
	return "application/octet-stream";
}

function normalizeArchiveEntryPath(rawName: string): string | null {
	return normalizeNvaRelativePath(rawName);
}

async function readBlobBytes(blob: Blob): Promise<Uint8Array> {
	if (typeof blob.arrayBuffer === "function") {
		return new Uint8Array(await blob.arrayBuffer());
	}
	return new Uint8Array(await new Response(blob).arrayBuffer());
}

async function listNvaDirNamesFromFs(fs: WebFs): Promise<string[]> {
	const rel = webAdkOpfsPath("naia-settings/nva-files");
	try {
		if (typeof fs.listItems === "function") {
			const items = await fs.listItems(rel);
			return items
				.filter((entry) => {
					if (entry.name.startsWith(".")) return false;
					if (entry.kind === "file") return /\.nva$/i.test(entry.name);
					return entry.kind === "directory";
				})
				.map((entry) => entry.name);
		}
		if (!(await fs.exists(rel))) return [];
		const entries = (await fs.listEntries?.(rel)) ?? [];
		return entries.filter((name) => !name.startsWith("."));
	} catch (error) {
		if (isBenignWebSettingsListError(error)) return [];
		throw error;
	}
}

/**
 * List user-imported `.nva` archives (and extracted directories, if any) under
 * `opfs://naia-adk/naia-settings/nva-files`. 폴더가 없거나 저장소 API가 없을
 * 때만 빈 목록을 돌려준다. 나머지 저장소 오류는 그대로 던진다.
 */
export async function listWebUploadedNvaModels(): Promise<string[]> {
	if (isKioskDemo()) return [];
	const found = new Set<string>();
	const primaryNames = await listNvaDirNamesFromFs(getWebFs());
	for (const name of primaryNames) found.add(name);
	if (isLocalBridgeWebFsActive()) {
		try {
			const localNames = await listNvaDirNamesFromFs(getOpfsWebFs());
			for (const name of localNames) found.add(name);
		} catch {
			// Local OPFS unavailable; keep bridge listing.
		}
	}
	return Array.from(found).sort((a, b) => a.localeCompare(b));
}

/**
 * Combined web NVA list: built-in static bundles first, followed by user-uploaded
 * OPFS `.nva` models without duplicates.
 */
export async function listWebNvaAssets(): Promise<string[]> {
	const uploaded = await listWebUploadedNvaModels();
	if (uploaded.length === 0) return [...WEB_NVA_ASSETS];
	const seen = new Set<string>(WEB_NVA_ASSETS);
	const merged = [...WEB_NVA_ASSETS];
	for (const item of uploaded) {
		if (!seen.has(item)) {
			seen.add(item);
			merged.push(item);
		}
	}
	return merged;
}

/**
 * Returns true when `nvaModel` may refer to an OPFS-imported `.nva` model rather
 * than one of the 5 static `/nva/<bundle>` directories or a Studio preview URL.
 */
export function isCandidateWebUploadedNvaModel(nvaModel: string): boolean {
	const trimmed = nvaModel.trim();
	if (!trimmed || isKioskDemo()) return false;
	if (
		trimmed.startsWith("/api/nva-preview/") ||
		/^https?:\/\//i.test(trimmed)
	) {
		return false;
	}
	if (trimmed.startsWith(`${WEB_ADK_PATH}/`)) return true;
	if (/\.nva$/i.test(trimmed)) return true;
	return !WEB_NVA_ASSETS.includes(trimmed);
}

/** Parse and validate an in-memory `.nva` ZIP buffer into a playable bundle. */
export function parseWebNvaZipBytes(
	rawBytes: Uint8Array,
	bundleDir: string,
): LoadedWebNvaArchive {
	if (rawBytes.byteLength === 0 || rawBytes.byteLength > MAX_WEB_NVA_ARCHIVE_BYTES) {
		throw new Error("nva_archive_size_invalid");
	}
	let entryCount = 0;
	let unzippedTotal = 0;
	let rawEntries: Record<string, Uint8Array>;
	try {
		rawEntries = unzipSync(rawBytes, {
			filter(file) {
				if (++entryCount > MAX_WEB_NVA_ENTRIES) {
					throw new Error("nva_archive_too_many_entries");
				}
				unzippedTotal += file.originalSize ?? 0;
				if (unzippedTotal > MAX_WEB_NVA_UNZIPPED_BYTES) {
					throw new Error("nva_archive_too_large");
				}
				return true;
			},
		});
	} catch (error) {
		if (
			error instanceof Error &&
			error.message.startsWith("nva_archive_")
		) {
			throw error;
		}
		throw new Error("nva_invalid_zip");
	}

	const normalizedFiles = new Map<string, Uint8Array>();
	for (const [rawName, content] of Object.entries(rawEntries)) {
		if (rawName.endsWith("/") && content.byteLength === 0) continue;
		const normalized = normalizeArchiveEntryPath(rawName);
		if (!normalized) {
			throw new Error("nva_invalid_entry_path");
		}
		normalizedFiles.set(normalized, content);
	}

	let files = normalizedFiles;
	if (!files.has("manifest.json")) {
		// Unwrap a single top-level folder (`my-avatar/manifest.json`) when present.
		const prefixes = new Set<string>();
		for (const key of files.keys()) {
			const slash = key.indexOf("/");
			if (slash <= 0) {
				prefixes.clear();
				break;
			}
			prefixes.add(key.slice(0, slash + 1));
		}
		if (prefixes.size === 1) {
			const [prefix] = [...prefixes];
			if (prefix && files.has(`${prefix}manifest.json`)) {
				const unwrapped = new Map<string, Uint8Array>();
				for (const [key, value] of files.entries()) {
					unwrapped.set(key.slice(prefix.length), value);
				}
				files = unwrapped;
			}
		}
	}

	const manifestBytes = files.get("manifest.json");
	if (!manifestBytes) {
		throw new Error("nva_missing_manifest");
	}
	const manifestText = new TextDecoder("utf-8", { fatal: false }).decode(
		manifestBytes,
	);
	const manifest = parseNvaManifest(manifestText);
	if (!isPrebakedNvaManifest(manifest)) {
		throw new Error("NVA requires vrm_slots prebaked WebM assets");
	}
	const stackedAlphaMap = normalizeNvaStackedAlphaClips(manifest.stacked_alpha);
	const stackedAlternates = new Set(stackedAlphaMap.values());
	for (const clipPath of collectNvaManifestClipPaths(manifest)) {
		resolveNvaAssetPath(bundleDir, clipPath);
		const normalizedClip = normalizeArchiveEntryPath(clipPath);
		// stacked_alpha 대체본은 없어도 된다. 나머지 필수 클립은 ZIP 안에
		// 있어야 한다. 없으면 저장·선택 전에 실패한다(재생 시점이 아님).
		if (normalizedClip && stackedAlternates.has(normalizedClip)) continue;
		if (!normalizedClip || !files.has(normalizedClip)) {
			throw new Error(`nva_missing_clip:${clipPath}`);
		}
	}

	const pickArchiveRelativePath = (
		relativePath: string,
		useStackedAlpha: boolean,
	): string => {
		resolveNvaAssetPath(bundleDir, relativePath);
		const cleanRel = normalizeArchiveEntryPath(relativePath);
		if (!cleanRel) throw new Error("Invalid NVA asset path");
		if (useStackedAlpha) {
			const cleanStacked = stackedAlphaMap.get(cleanRel);
			if (
				cleanStacked &&
				files.has(cleanStacked) &&
				browserCanPlayStackedOverBase(cleanStacked, cleanRel)
			) {
				return cleanStacked;
			}
		}
		return cleanRel;
	};

	const normalizedBundleDir = bundleDir.replace(/\/+$/, "");

	return {
		bundleDir: normalizedBundleDir,
		manifest,
		files,
		async resolveAssetUrl(relativePath, useStackedAlpha) {
			const chosen = pickArchiveRelativePath(relativePath, useStackedAlpha);
			return `${normalizedBundleDir}/${chosen}`;
		},
		async loadAssetBlob(relativePath, useStackedAlpha) {
			const chosen = pickArchiveRelativePath(relativePath, useStackedAlpha);
			const bytes = files.get(chosen);
			if (!bytes) {
				throw new Error(`NVA asset ${chosen} unavailable (404)`);
			}
			return new Blob([bytes as BlobPart], { type: nvaAssetMimeType(chosen) });
		},
	};
}

const NVA_IMAGE_EXTENSIONS = new Set(["png", "jpg", "jpeg", "webp"]);
const NVA_SHA256_HEX_RE = /^[0-9a-f]{64}$/i;
const SUPPORTED_WEBM_VIDEO_CODECS = new Set(["V_VP8", "V_VP9", "V_AV1"]);

export interface WebNvaPreflightOptions {
	signal?: AbortSignal;
	/** Override stacked-alpha preference (defaults to `shouldUseStackedAlpha()`). */
	useStackedAlpha?: boolean;
}

function browserCanPlayStackedOverBase(
	stackedPath: string,
	basePath: string,
): boolean {
	if (typeof document === "undefined") return true;
	try {
		const probe = document.createElement("video");
		if (typeof probe.canPlayType !== "function") return true;
		const stackedMime = nvaAssetMimeType(stackedPath);
		if (probe.canPlayType(stackedMime)) return true;
		const baseMime = nvaAssetMimeType(basePath);
		// Only skip the stacked alternate when this browser genuinely plays the
		// base format (e.g. WebM-only runtime) and cannot play the stacked format.
		if (probe.canPlayType(baseMime)) return false;
		return true;
	} catch {
		return true;
	}
}

function createAbortError(signal?: AbortSignal): Error {
	if (signal?.reason instanceof Error) return signal.reason;
	if (typeof DOMException === "function") {
		return new DOMException("The operation was aborted.", "AbortError");
	}
	const err = new Error("The operation was aborted.");
	err.name = "AbortError";
	return err;
}

export function isAbortError(error: unknown): boolean {
	if (error instanceof DOMException && error.name === "AbortError") return true;
	if (error instanceof Error && error.name === "AbortError") return true;
	return false;
}

function throwIfAborted(signal?: AbortSignal): void {
	if (signal?.aborted) {
		throw createAbortError(signal);
	}
}

async function sha256Hex(data: Uint8Array): Promise<string> {
	const copy = new Uint8Array(data.byteLength);
	copy.set(data);
	const digest = await crypto.subtle.digest("SHA-256", copy.buffer);
	const bytes = new Uint8Array(digest);
	let hex = "";
	for (let i = 0; i < bytes.length; i++) {
		hex += bytes[i].toString(16).padStart(2, "0");
	}
	return hex;
}

function isNvaImagePath(path: string): boolean {
	return NVA_IMAGE_EXTENSIONS.has(path.split(".").pop()?.toLowerCase() ?? "");
}

function fileExtensionLower(path: string): string {
	const dot = path.lastIndexOf(".");
	return dot >= 0 ? path.slice(dot + 1).toLowerCase() : "";
}

function isIsoBmffBytes(bytes: Uint8Array): boolean {
	return (
		bytes.byteLength >= 12 &&
		bytes[4] === 0x66 &&
		bytes[5] === 0x74 &&
		bytes[6] === 0x79 &&
		bytes[7] === 0x70
	);
}

function isEbmlWebmBytes(bytes: Uint8Array): boolean {
	return (
		bytes.byteLength >= 4 &&
		bytes[0] === 0x1a &&
		bytes[1] === 0x45 &&
		bytes[2] === 0xdf &&
		bytes[3] === 0xa3
	);
}

interface EbmlVint {
	value: number;
	next: number;
	isUnknownSize: boolean;
}

function readEbmlVint(
	bytes: Uint8Array,
	pos: number,
	keepMarker: boolean,
): EbmlVint | null {
	if (pos >= bytes.byteLength) return null;
	const first = bytes[pos];
	if (first === 0) return null;
	let length = 1;
	let mask = 0x80;
	while (length <= 8 && (first & mask) === 0) {
		mask >>= 1;
		length += 1;
	}
	if (length > 8 || pos + length > bytes.byteLength) return null;
	let value = keepMarker ? first : first & (mask - 1);
	let allOnes = !keepMarker && (first & (mask - 1)) === mask - 1;
	for (let i = 1; i < length; i++) {
		const b = bytes[pos + i];
		value = value * 256 + b;
		if (b !== 0xff) allOnes = false;
	}
	return {
		value,
		next: pos + length,
		isUnknownSize: !keepMarker && allOnes,
	};
}

function readUintBE(bytes: Uint8Array, start: number, end: number): number {
	let value = 0;
	for (let i = start; i < end; i++) {
		value = value * 256 + bytes[i];
	}
	return value;
}

function readInt16BE(bytes: Uint8Array, pos: number): number {
	const v = (bytes[pos] << 8) | bytes[pos + 1];
	return v & 0x8000 ? v - 0x10000 : v;
}

function readFloatBE(bytes: Uint8Array, start: number, end: number): number | undefined {
	const len = end - start;
	if (len !== 4 && len !== 8) return undefined;
	const view = new DataView(bytes.buffer, bytes.byteOffset + start, len);
	const val = len === 4 ? view.getFloat32(0, false) : view.getFloat64(0, false);
	return Number.isFinite(val) ? val : undefined;
}

interface Vp9HeaderInfo {
	profile: number;
	isKey: boolean;
	showFrame: boolean;
	isSuperframe: boolean;
	dims: { width: number; height: number } | null;
}

function parseVp9HeaderInfo(data: Uint8Array): Vp9HeaderInfo | null {
	if (data.byteLength < 1) return null;
	const isSuperframe = (data[data.byteLength - 1] & 0xe0) === 0xc0;
	let bitPos = 0;
	const totalBits = data.byteLength * 8;
	const readBits = (n: number): number | null => {
		if (bitPos + n > totalBits) return null;
		let v = 0;
		for (let i = 0; i < n; i++) {
			const b = data[bitPos >> 3];
			v = (v << 1) | ((b >> (7 - (bitPos & 7))) & 1);
			bitPos += 1;
		}
		return v;
	};
	const skipColorConfig = (profile: number): boolean => {
		if (profile >= 2 && readBits(1) === null) return false;
		const colorSpace = readBits(3);
		if (colorSpace === null) return false;
		if (colorSpace !== 7) {
			if (readBits(1) === null) return false;
			if ((profile === 1 || profile === 3) && readBits(3) === null) return false;
		} else if ((profile === 1 || profile === 3) && readBits(1) === null) {
			return false;
		}
		return true;
	};
	const readFrameSize = (): { width: number; height: number } | null => {
		const wMinus1 = readBits(16);
		const hMinus1 = readBits(16);
		if (wMinus1 === null || hMinus1 === null) return null;
		return { width: wMinus1 + 1, height: hMinus1 + 1 };
	};
	const marker = readBits(2);
	if (marker !== 2) return null;
	const pLow = readBits(1);
	const pHigh = readBits(1);
	if (pLow === null || pHigh === null) return null;
	const profile = (pHigh << 1) | pLow;
	if (profile === 3 && readBits(1) === null) return null;
	const showExisting = readBits(1);
	if (showExisting === null) return null;
	if (showExisting === 1) {
		return { profile, isKey: false, showFrame: true, isSuperframe, dims: null };
	}
	const frameType = readBits(1);
	const showFrame = readBits(1);
	const errorResilient = readBits(1);
	if (frameType === null || showFrame === null || errorResilient === null) {
		return null;
	}
	if (frameType === 0) {
		let dims: { width: number; height: number } | null = null;
		if (!isSuperframe) {
			if (
				readBits(8) !== 0x49 ||
				readBits(8) !== 0x83 ||
				readBits(8) !== 0x42
			) {
				return null;
			}
			if (skipColorConfig(profile)) {
				dims = readFrameSize();
			}
		}
		return {
			profile,
			isKey: true,
			showFrame: showFrame === 1,
			isSuperframe,
			dims,
		};
	}
	if (isSuperframe) {
		return {
			profile,
			isKey: false,
			showFrame: true,
			isSuperframe,
			dims: null,
		};
	}
	const intraOnly = showFrame === 0 ? readBits(1) : 0;
	if (intraOnly === null) return null;
	if (errorResilient === 0 && readBits(2) === null) return null;
	if (intraOnly === 1) {
		let dims: { width: number; height: number } | null = null;
		if (!isSuperframe) {
			if (
				readBits(8) !== 0x49 ||
				readBits(8) !== 0x83 ||
				readBits(8) !== 0x42
			) {
				return null;
			}
			if ((profile === 0 || skipColorConfig(profile)) && readBits(8) !== null) {
				dims = readFrameSize();
			}
		}
		return {
			profile,
			isKey: false,
			showFrame: showFrame === 1,
			isSuperframe,
			dims,
		};
	}
	let dims: { width: number; height: number } | null = null;
	if (readBits(8) !== null && readBits(12) !== null) {
		let hasRef = false;
		for (let i = 0; i < 3; i++) {
			const foundRef = readBits(1);
			if (foundRef === null || foundRef === 1) {
				hasRef = true;
				break;
			}
		}
		if (!hasRef) dims = readFrameSize();
	}
	return {
		profile,
		isKey: false,
		showFrame: showFrame === 1,
		isSuperframe,
		dims,
	};
}

interface ParsedWebmTrack {
	codecId: string;
	width?: number;
	height?: number;
	codecPrivate?: Uint8Array;
	alphaMode?: number;
}

interface ParsedWebmPacket {
	data: Uint8Array;
	timestampUs: number;
	isKey: boolean;
	showFrame: boolean;
	profile: number;
}

interface ParsedWebmClip {
	track: ParsedWebmTrack;
	packets: ParsedWebmPacket[];
	alphaPackets: ParsedWebmPacket[];
	hasLacing: boolean;
	hasSuperframes: boolean;
	alphaHasSuperframes: boolean;
	expectedVisibleFrames: number;
	expectedAlphaVisibleFrames: number;
	gopSeekTargetsSec: number[];
	gopProbeComplete: boolean;
	gopProbeIncompleteReason?: GopProbeIncompleteReason;
	frameCount: number;
	frameStepSec: number;
	firstFrameDims?: { width: number; height: number };
}

/**
 * Maximum number of GOP seek probes performed by the non-playing GOP-seek
 * fallback when neither WebCodecs nor sequential `<video>` playback is
 * available. Clips exceeding this limit fail closed on that fallback.
 */
export const MAX_WEB_NVA_GOP_PROBES = 256;
const MIN_WEB_NVA_SEEK_TARGET_SEC = 0.005;
const WEB_NVA_SEEK_EXACT_EPSILON_SEC = 0.0005;
const MAX_WEB_NVA_SEEK_RETRIES = 64;
const WEB_CODECS_MAX_QUEUE_SIZE = 32;
const NVA_CLIP_PROBE_PLAYBACK_RATES = [16, 8, 4, 2, 1] as const;
const NVA_CLIP_PROBE_LOAD_TIMEOUT_MS = 20_000;
const NVA_CLIP_PROBE_WATCHDOG_MS = 250;
const NVA_CLIP_PROBE_STALL_TIMEOUT_MS = 8_000;
const NVA_CLIP_PROBE_MAX_TIMEOUT_MS = 45_000;
const NVA_CLIP_PROBE_END_EPSILON_SEC = 0.05;

type GopProbeIncompleteReason =
	| "empty_packets"
	| "gop_limit_exceeded"
	| "unrepresentable_target"
	| "lacing_unsupported";

interface GopSeekPlan {
	targets: number[];
	complete: boolean;
	incompleteReason?: GopProbeIncompleteReason;
}

function computeGopSeekPlan(packets: ParsedWebmPacket[]): GopSeekPlan {
	if (packets.length === 0) {
		return { targets: [], complete: false, incompleteReason: "empty_packets" };
	}
	const sorted = [...packets].sort((a, b) => a.timestampUs - b.timestampUs);
	const targets: number[] = [];
	const pushTargetSec = (targetSec: number): GopProbeIncompleteReason | null => {
		if (!Number.isFinite(targetSec) || targetSec <= MIN_WEB_NVA_SEEK_TARGET_SEC) {
			return "unrepresentable_target";
		}
		if (targets.length > 0 && targetSec - targets[targets.length - 1] <= 0.001) {
			return "unrepresentable_target";
		}
		if (targets.length >= MAX_WEB_NVA_GOP_PROBES) {
			return "gop_limit_exceeded";
		}
		targets.push(targetSec);
		return null;
	};
	let gopLastTsUs: number | undefined;
	let gopFrameCount = 0;
	for (const pkt of sorted) {
		if (pkt.isKey && gopLastTsUs !== undefined) {
			if (pkt.timestampUs <= gopLastTsUs) {
				return {
					targets: [],
					complete: false,
					incompleteReason: "unrepresentable_target",
				};
			}
			// A lone initial frame at t = 0 is already decoded on `loadeddata`.
			// Multi-frame GOPs or any GOP past t = 0 must be represented by a seek target.
			if (!(gopLastTsUs === 0 && gopFrameCount === 1)) {
				const targetUs = Math.min(gopLastTsUs + 500, pkt.timestampUs - 1000);
				const err =
					targetUs <= 1_000
						? "unrepresentable_target"
						: pushTargetSec(targetUs / 1e6);
				if (err) {
					return { targets: [], complete: false, incompleteReason: err };
				}
			}
			gopLastTsUs = pkt.timestampUs;
			gopFrameCount = 1;
		} else {
			gopLastTsUs =
				gopLastTsUs === undefined
					? pkt.timestampUs
					: Math.max(gopLastTsUs, pkt.timestampUs);
			gopFrameCount += 1;
		}
	}
	if (sorted.length > 1) {
		const err =
			gopLastTsUs === undefined
				? "unrepresentable_target"
				: pushTargetSec((gopLastTsUs + 500) / 1e6);
		if (err) {
			return { targets: [], complete: false, incompleteReason: err };
		}
	}
	return { targets, complete: true };
}

interface ClipIntegrityExpectation {
	path: string;
	expectedWidth: number;
	expectedHeight: number;
	expectedFps: number;
	sha256?: string;
	frames?: number;
	durationS?: number;
}

function inspectWebmClipIntegrity(
	bytes: Uint8Array,
	expectation: ClipIntegrityExpectation,
): ParsedWebmClip {
	const { path, expectedWidth, expectedHeight, expectedFps, frames, durationS } =
		expectation;
	const videoTracks = new Map<number, ParsedWebmTrack>();
	const packetsByTrack = new Map<number, ParsedWebmPacket[]>();
	const alphaPacketsByTrack = new Map<number, ParsedWebmPacket[]>();
	let timestampScaleNs = 1_000_000;
	let containerDurationRaw: number | undefined;
	let clusterTimestamp = 0;
	let frameCount = 0;
	let hasLacing = false;
	let hasSuperframes = false;
	let alphaHasSuperframes = false;
	let truncated = false;
	let minTimestampSec: number | undefined;
	let maxTimestampSec: number | undefined;
	let firstFrameDims: { width: number; height: number } | undefined;

	const checkDims = (w: number, h: number) => {
		if (
			expectedWidth > 0 &&
			expectedHeight > 0 &&
			(w !== expectedWidth || h !== expectedHeight)
		) {
			throw new Error(`nva_clip_dimensions_mismatch:${path}`);
		}
		if (
			firstFrameDims &&
			(firstFrameDims.width !== w || firstFrameDims.height !== h)
		) {
			throw new Error(`nva_clip_dimensions_mismatch:${path}`);
		}
		firstFrameDims ??= { width: w, height: h };
	};

	const recordVideoBlock = (
		elStart: number,
		elEnd: number,
		isSimpleBlock: boolean,
		hasReferenceBlock: boolean,
	): {
		trackNum: number;
		track: ParsedWebmTrack;
		tsUs: number;
		isKey: boolean;
	} | null => {
		const tnum = readEbmlVint(bytes, elStart, false);
		if (!tnum || tnum.next + 3 > elEnd) {
			truncated = true;
			return null;
		}
		const track = videoTracks.get(tnum.value);
		if (!track) return null;
		const relTs = readInt16BE(bytes, tnum.next);
		const flags = bytes[tnum.next + 2];
		const tsNs = (clusterTimestamp + relTs) * timestampScaleNs;
		const tsSec = tsNs / 1e9;
		const tsUs = Math.round(tsNs / 1000);
		if ((flags & 0x06) !== 0) {
			hasLacing = true;
			return null;
		}
		const payload = bytes.subarray(tnum.next + 3, elEnd);
		if (payload.byteLength === 0) {
			throw new Error(`nva_clip_unplayable:${path}`);
		}
		frameCount += 1;
		minTimestampSec =
			minTimestampSec === undefined
				? tsSec
				: Math.min(minTimestampSec, tsSec);
		maxTimestampSec =
			maxTimestampSec === undefined
				? tsSec
				: Math.max(maxTimestampSec, tsSec);
		let isKey = isSimpleBlock ? (flags & 0x80) !== 0 : !hasReferenceBlock;
		let showFrame = true;
		let profile = 0;
		if (track.codecId === "V_VP9") {
			const header = parseVp9HeaderInfo(payload);
			if (!header) {
				throw new Error(`nva_clip_unplayable:${path}`);
			}
			if (header.isSuperframe) hasSuperframes = true;
			if (header.dims) checkDims(header.dims.width, header.dims.height);
			if (header.isKey) isKey = true;
			showFrame = header.showFrame;
			profile = header.profile;
		}
		let list = packetsByTrack.get(tnum.value);
		if (!list) {
			list = [];
			packetsByTrack.set(tnum.value, list);
		}
		list.push({
			data: payload,
			timestampUs: tsUs,
			isKey,
			showFrame,
			profile,
		});
		return { trackNum: tnum.value, track, tsUs, isKey };
	};

	const validateEbmlHeader = (start: number, end: number) => {
		let docType: string | undefined;
		let p = start;
		while (p < end) {
			const id = readEbmlVint(bytes, p, true);
			const size = id ? readEbmlVint(bytes, id.next, false) : null;
			if (!id || !size || size.isUnknownSize) {
				throw new Error(`nva_clip_unplayable:${path}`);
			}
			const elStart = size.next;
			const elEnd = elStart + size.value;
			if (elEnd > end) {
				throw new Error(`nva_clip_unplayable:${path}`);
			}
			if (id.value === 0x4286) {
				// EBMLVersion
				if (size.value === 0 || size.value > 8) {
					throw new Error(`nva_clip_unplayable:${path}`);
				}
				const ver = readUintBE(bytes, elStart, elEnd);
				if (ver !== 1) {
					throw new Error(`nva_clip_unplayable:${path}`);
				}
			} else if (id.value === 0x42f7) {
				// EBMLReadVersion
				if (size.value === 0 || size.value > 8) {
					throw new Error(`nva_clip_unplayable:${path}`);
				}
				const ver = readUintBE(bytes, elStart, elEnd);
				if (ver !== 1) {
					throw new Error(`nva_clip_unplayable:${path}`);
				}
			} else if (id.value === 0x42f2) {
				// EBMLMaxIDLength
				if (size.value === 0 || size.value > 8) {
					throw new Error(`nva_clip_unplayable:${path}`);
				}
				const maxIdLen = readUintBE(bytes, elStart, elEnd);
				if (maxIdLen === 0 || maxIdLen > 4) {
					throw new Error(`nva_clip_unplayable:${path}`);
				}
			} else if (id.value === 0x42f3) {
				// EBMLMaxSizeLength
				if (size.value === 0 || size.value > 8) {
					throw new Error(`nva_clip_unplayable:${path}`);
				}
				const maxSizeLen = readUintBE(bytes, elStart, elEnd);
				if (maxSizeLen === 0 || maxSizeLen > 8) {
					throw new Error(`nva_clip_unplayable:${path}`);
				}
			} else if (id.value === 0x4282) {
				// DocType
				docType = new TextDecoder("ascii").decode(
					bytes.subarray(elStart, elEnd),
				);
			} else if (id.value === 0x4287 || id.value === 0x4285) {
				// DocTypeVersion / DocTypeReadVersion
				if (size.value === 0 || size.value > 8) {
					throw new Error(`nva_clip_unplayable:${path}`);
				}
				const ver = readUintBE(bytes, elStart, elEnd);
				if (ver === 0 || (id.value === 0x4285 && ver > 4)) {
					throw new Error(`nva_clip_unplayable:${path}`);
				}
			}
			p = elEnd;
		}
		if (docType !== "webm") {
			throw new Error(`nva_clip_unplayable:${path}`);
		}
	};

	const rootId = readEbmlVint(bytes, 0, true);
	const rootSize = rootId ? readEbmlVint(bytes, rootId.next, false) : null;
	if (
		!rootId ||
		rootId.value !== 0x1a45dfa3 ||
		!rootSize ||
		rootSize.isUnknownSize
	) {
		throw new Error(`nva_clip_unplayable:${path}`);
	}
	const ebmlHeaderEnd = rootSize.next + rootSize.value;
	if (ebmlHeaderEnd > bytes.byteLength) {
		throw new Error(`nva_clip_truncated:${path}`);
	}
	validateEbmlHeader(rootSize.next, ebmlHeaderEnd);

	let hasSegment = false;

	const walk = (start: number, end: number) => {
		let p = start;
		while (p < end && !truncated) {
			const id = readEbmlVint(bytes, p, true);
			if (!id) {
				truncated = true;
				return;
			}
			const size = readEbmlVint(bytes, id.next, false);
			if (!size) {
				truncated = true;
				return;
			}
			const elStart = size.next;
			const elEnd = size.isUnknownSize ? end : elStart + size.value;
			if (!size.isUnknownSize && elEnd > end) {
				truncated = true;
				return;
			}
			if (
				id.value === 0x18538067 ||
				id.value === 0x1549a966 ||
				id.value === 0x1654ae6b ||
				id.value === 0xe0
			) {
				if (id.value === 0x18538067) hasSegment = true;
				walk(elStart, elEnd);
			} else if (id.value === 0x2ad7b1) {
				const scale = readUintBE(bytes, elStart, elEnd);
				if (scale > 0) timestampScaleNs = scale;
			} else if (id.value === 0x4489) {
				containerDurationRaw = readFloatBE(bytes, elStart, elEnd);
			} else if (id.value === 0xae) {
				let trackNum: number | undefined;
				let trackType: number | undefined;
				let codecId = "";
				let codecPrivate: Uint8Array | undefined;
				let pixelWidth: number | undefined;
				let pixelHeight: number | undefined;
				let alphaMode: number | undefined;
				const walkTrack = (ts: number, te: number) => {
					let tp = ts;
					while (tp < te && !truncated) {
						const tid = readEbmlVint(bytes, tp, true);
						const tsz = tid ? readEbmlVint(bytes, tid.next, false) : null;
						if (!tid || !tsz) {
							truncated = true;
							return;
						}
						const telStart = tsz.next;
						const telEnd = tsz.isUnknownSize ? te : telStart + tsz.value;
						if (!tsz.isUnknownSize && telEnd > te) {
							truncated = true;
							return;
						}
						if (tid.value === 0xe0) {
							walkTrack(telStart, telEnd);
						} else if (tid.value === 0xd7) {
							trackNum = readUintBE(bytes, telStart, telEnd);
						} else if (tid.value === 0x83) {
							trackType = readUintBE(bytes, telStart, telEnd);
						} else if (tid.value === 0x86) {
							codecId = new TextDecoder("ascii").decode(
								bytes.subarray(telStart, telEnd),
							);
						} else if (tid.value === 0x63a2) {
							codecPrivate = bytes.subarray(telStart, telEnd);
						} else if (tid.value === 0xb0) {
							pixelWidth = readUintBE(bytes, telStart, telEnd);
						} else if (tid.value === 0xba) {
							pixelHeight = readUintBE(bytes, telStart, telEnd);
						} else if (tid.value === 0x53c0) {
							alphaMode = readUintBE(bytes, telStart, telEnd);
						}
						tp = telEnd;
					}
				};
				walkTrack(elStart, elEnd);
				if (trackType === 1 && trackNum !== undefined) {
					if (!SUPPORTED_WEBM_VIDEO_CODECS.has(codecId)) {
						throw new Error(`nva_clip_unplayable:${path}`);
					}
					videoTracks.set(trackNum, {
						codecId,
						width: pixelWidth,
						height: pixelHeight,
						codecPrivate,
						alphaMode,
					});
					if (pixelWidth !== undefined && pixelHeight !== undefined) {
						checkDims(pixelWidth, pixelHeight);
					}
				}
			} else if (id.value === 0x1f43b675) {
				clusterTimestamp = 0;
				walk(elStart, elEnd);
			} else if (id.value === 0xe7) {
				clusterTimestamp = readUintBE(bytes, elStart, elEnd);
			} else if (id.value === 0xa0) {
				let bp = elStart;
				let hasReferenceBlock = false;
				const pendingBlocks: Array<[number, number]> = [];
				const alphaAdditions: Uint8Array[] = [];
				while (bp < elEnd && !truncated) {
					const bid = readEbmlVint(bytes, bp, true);
					const bsz = bid ? readEbmlVint(bytes, bid.next, false) : null;
					if (!bid || !bsz) {
						truncated = true;
						return;
					}
					const bStart = bsz.next;
					const bEnd = bsz.isUnknownSize ? elEnd : bStart + bsz.value;
					if (!bsz.isUnknownSize && bEnd > elEnd) {
						truncated = true;
						return;
					}
					if (bid.value === 0xfb) {
						hasReferenceBlock = true;
					} else if (bid.value === 0xa1) {
						pendingBlocks.push([bStart, bEnd]);
					} else if (bid.value === 0x75a1) {
						let ap = bStart;
						while (ap < bEnd && !truncated) {
							const aid = readEbmlVint(bytes, ap, true);
							const asz = aid ? readEbmlVint(bytes, aid.next, false) : null;
							if (!aid || !asz) {
								truncated = true;
								return;
							}
							const aStart = asz.next;
							const aEnd = asz.isUnknownSize ? bEnd : aStart + asz.value;
							if (!asz.isUnknownSize && aEnd > bEnd) {
								truncated = true;
								return;
							}
							if (aid.value === 0xa6) {
								let mp = aStart;
								let blockAddId = 1;
								let additional: Uint8Array | undefined;
								while (mp < aEnd && !truncated) {
									const mid = readEbmlVint(bytes, mp, true);
									const msz = mid ? readEbmlVint(bytes, mid.next, false) : null;
									if (!mid || !msz) {
										truncated = true;
										return;
									}
									const mStart = msz.next;
									const mEnd = msz.isUnknownSize ? aEnd : mStart + msz.value;
									if (!msz.isUnknownSize && mEnd > aEnd) {
										truncated = true;
										return;
									}
									if (mid.value === 0xee) {
										blockAddId = readUintBE(bytes, mStart, mEnd);
									} else if (mid.value === 0xa5) {
										additional = bytes.subarray(mStart, mEnd);
									}
									mp = mEnd;
								}
								if (blockAddId === 1 && additional !== undefined) {
									alphaAdditions.push(additional);
								}
							}
							ap = aEnd;
						}
					}
					bp = bEnd;
				}
				for (const [bStart, bEnd] of pendingBlocks) {
					const recorded = recordVideoBlock(
						bStart,
						bEnd,
						false,
						hasReferenceBlock,
					);
					if (recorded && alphaAdditions.length > 0) {
						let alphaList = alphaPacketsByTrack.get(recorded.trackNum);
						if (!alphaList) {
							alphaList = [];
							alphaPacketsByTrack.set(recorded.trackNum, alphaList);
						}
						for (const alphaPayload of alphaAdditions) {
							if (alphaPayload.byteLength === 0) {
								throw new Error(`nva_clip_unplayable:${path}`);
							}
							if (recorded.track.codecId === "V_VP9") {
								const alphaHeader = parseVp9HeaderInfo(alphaPayload);
								if (!alphaHeader) {
									throw new Error(`nva_clip_unplayable:${path}`);
								}
								if (alphaHeader.isSuperframe) alphaHasSuperframes = true;
								if (alphaHeader.dims) {
									checkDims(alphaHeader.dims.width, alphaHeader.dims.height);
								}
								alphaList.push({
									data: alphaPayload,
									timestampUs: recorded.tsUs,
									isKey: alphaHeader.isKey,
									showFrame: alphaHeader.showFrame,
									profile: alphaHeader.profile,
								});
							} else if (recorded.track.codecId === "V_VP8") {
								alphaList.push({
									data: alphaPayload,
									timestampUs: recorded.tsUs,
									isKey: (alphaPayload[0] & 1) === 0,
									showFrame: true,
									profile: 0,
								});
							}
						}
					}
				}
			} else if (id.value === 0xa3) {
				recordVideoBlock(elStart, elEnd, true, false);
			}
			p = elEnd;
		}
	};

	walk(ebmlHeaderEnd, bytes.byteLength);

	if (truncated) {
		throw new Error(`nva_clip_truncated:${path}`);
	}
	if (!hasSegment || videoTracks.size === 0 || frameCount === 0) {
		throw new Error(`nva_clip_unplayable:${path}`);
	}
	if (frames !== undefined && !hasLacing && frameCount !== frames) {
		throw new Error(`nva_clip_frame_count_mismatch:${path}`);
	}

	const containerDurationSec =
		containerDurationRaw !== undefined && containerDurationRaw > 0
			? (containerDurationRaw * timestampScaleNs) / 1e9
			: undefined;
	const spanSec =
		minTimestampSec !== undefined && maxTimestampSec !== undefined
			? Math.max(0, maxTimestampSec - minTimestampSec)
			: 0;
	const frameStepSec =
		frameCount > 1 && spanSec > 0
			? spanSec / (frameCount - 1)
			: expectedFps > 0
				? 1 / expectedFps
				: 1 / 24;
	const coveredDurationSec = spanSec + frameStepSec;

	if (durationS !== undefined) {
		const lowerTol = Math.max(0.05, frameStepSec * 1.5);
		const upperTol = Math.max(0.1, frameStepSec * 2);
		if (coveredDurationSec + lowerTol < durationS) {
			throw new Error(`nva_clip_duration_mismatch:${path}`);
		}
		if (coveredDurationSec > durationS + upperTol) {
			throw new Error(`nva_clip_duration_mismatch:${path}`);
		}
		if (
			containerDurationSec !== undefined &&
			containerDurationSec + lowerTol < durationS
		) {
			throw new Error(`nva_clip_duration_mismatch:${path}`);
		}
	}
	if (containerDurationSec !== undefined) {
		const tol = Math.max(0.1, frameStepSec * 2);
		if (coveredDurationSec + tol < containerDurationSec) {
			throw new Error(`nva_clip_duration_mismatch:${path}`);
		}
	}

	let primaryTrack: ParsedWebmTrack | undefined;
	let primaryPackets: ParsedWebmPacket[] = [];
	let primaryAlphaPackets: ParsedWebmPacket[] = [];
	for (const [tnum, track] of videoTracks) {
		const pkts = packetsByTrack.get(tnum) ?? [];
		if (pkts.length > 0) {
			primaryTrack = track;
			primaryPackets = pkts;
			primaryAlphaPackets = alphaPacketsByTrack.get(tnum) ?? [];
			break;
		}
	}
	if (!primaryTrack) {
		if (!hasLacing) throw new Error(`nva_clip_unplayable:${path}`);
		const firstTrack = videoTracks.values().next().value as ParsedWebmTrack;
		return {
			track: firstTrack,
			packets: [],
			alphaPackets: [],
			hasLacing,
			hasSuperframes,
			alphaHasSuperframes,
			expectedVisibleFrames: 0,
			expectedAlphaVisibleFrames: 0,
			gopSeekTargetsSec: [],
			gopProbeComplete: false,
			gopProbeIncompleteReason: "lacing_unsupported",
			frameCount,
			frameStepSec,
			firstFrameDims,
		};
	}
	const expectedVisibleFrames = primaryPackets.reduce(
		(sum, pkt) => sum + (pkt.showFrame ? 1 : 0),
		0,
	);
	const expectedAlphaVisibleFrames = primaryAlphaPackets.reduce(
		(sum, pkt) => sum + (pkt.showFrame ? 1 : 0),
		0,
	);
	if (!hasLacing && expectedVisibleFrames === 0) {
		throw new Error(`nva_clip_unplayable:${path}`);
	}
	const gopPlan = hasLacing
		? {
				targets: [],
				complete: false,
				incompleteReason: "lacing_unsupported" as const,
			}
		: computeGopSeekPlan(primaryPackets);
	return {
		track: primaryTrack,
		packets: primaryPackets,
		alphaPackets: primaryAlphaPackets,
		hasLacing,
		hasSuperframes,
		alphaHasSuperframes,
		expectedVisibleFrames,
		expectedAlphaVisibleFrames,
		gopSeekTargetsSec: gopPlan.targets,
		gopProbeComplete: gopPlan.complete,
		gopProbeIncompleteReason: gopPlan.incompleteReason,
		frameCount,
		frameStepSec,
		firstFrameDims,
	};
}

function buildVp9CodecCandidatesForTrack(
	track: ParsedWebmTrack,
	fallbackProfile: number,
): string[] {
	const candidates: string[] = [];
	let profile = fallbackProfile;
	let level = 10;
	let bitDepth = profile >= 2 ? 10 : 8;
	const priv = track.codecPrivate;
	if (priv && priv.byteLength >= 3) {
		let p = 0;
		while (p + 2 <= priv.byteLength) {
			const featureId = priv[p];
			const len = priv[p + 1];
			if (p + 2 + len > priv.byteLength) break;
			const val = len === 1 ? priv[p + 2] : undefined;
			if (val !== undefined) {
				if (featureId === 1) profile = val;
				else if (featureId === 2) level = val;
				else if (featureId === 3) bitDepth = val;
			}
			p += 2 + len;
		}
	}
	const pStr = String(profile).padStart(2, "0");
	const lStr = String(level).padStart(2, "0");
	const bStr = String(bitDepth).padStart(2, "0");
	candidates.push(`vp09.${pStr}.${lStr}.${bStr}`);
	if (lStr !== "31") candidates.push(`vp09.${pStr}.31.${bStr}`);
	if (lStr !== "10") candidates.push(`vp09.${pStr}.10.${bStr}`);
	return candidates;
}

async function pickSupportedVideoDecoderConfig(
	track: ParsedWebmTrack,
	fallbackProfile: number,
	path: string,
	signal?: AbortSignal,
): Promise<VideoDecoderConfig | null> {
	const candidateCodecs =
		track.codecId === "V_VP9"
			? buildVp9CodecCandidatesForTrack(track, fallbackProfile)
			: track.codecId === "V_VP8"
				? ["vp8"]
				: [];
	for (const codec of candidateCodecs) {
		throwIfAborted(signal);
		const config: VideoDecoderConfig = {
			codec,
			...(track.width && track.height
				? {
						codedWidth: track.width,
						codedHeight: track.height,
					}
				: {}),
		};
		try {
			const res = await VideoDecoder.isConfigSupported(config);
			if (res.supported) {
				return res.config ?? config;
			}
		} catch (err) {
			Logger.warn("WebNvaArchive", "WebCodecs config probe failed", {
				path,
				codec,
				error: err instanceof Error ? err.message : String(err),
			});
		}
	}
	return null;
}

async function waitForDecoderQueue(
	decoder: VideoDecoder,
	signal?: AbortSignal,
	shouldStop?: () => boolean,
): Promise<void> {
	while (decoder.decodeQueueSize > WEB_CODECS_MAX_QUEUE_SIZE) {
		throwIfAborted(signal);
		if (shouldStop?.() || decoder.state === "closed") return;
		await new Promise<void>((resolve) => {
			let done = false;
			const finish = () => {
				if (done) return;
				done = true;
				clearTimeout(timer);
				signal?.removeEventListener("abort", finish);
				decoder.removeEventListener?.("dequeue", finish);
				resolve();
			};
			const timer = setTimeout(finish, 16);
			signal?.addEventListener("abort", finish, { once: true });
			if (typeof decoder.addEventListener === "function") {
				decoder.addEventListener("dequeue", finish, { once: true });
			}
		});
	}
}

async function decodePacketStreamWithWebCodecs(
	packets: ParsedWebmPacket[],
	supportedConfig: VideoDecoderConfig,
	expectation: ClipIntegrityExpectation,
	options: {
		isAlpha: boolean;
		hasSuperframes: boolean;
		expectedVisibleFrames: number;
		initialDims?: { width: number; height: number };
		signal?: AbortSignal;
	},
): Promise<void> {
	const { path, expectedWidth, expectedHeight, frames } = expectation;
	const { isAlpha, hasSuperframes, expectedVisibleFrames, signal } = options;
	let decodedFrames = 0;
	let decodeError: unknown = null;
	let dimError: Error | null = null;
	let firstFrameDims = options.initialDims;

	const decoder = new VideoDecoder({
		output(frame) {
			try {
				const w = frame.displayWidth;
				const h = frame.displayHeight;
				if (w > 0 && h > 0) {
					if (
						expectedWidth > 0 &&
						expectedHeight > 0 &&
						(w !== expectedWidth || h !== expectedHeight)
					) {
						dimError ??= new Error(`nva_clip_dimensions_mismatch:${path}`);
					} else if (
						firstFrameDims &&
						(firstFrameDims.width !== w || firstFrameDims.height !== h)
					) {
						dimError ??= new Error(`nva_clip_dimensions_mismatch:${path}`);
					} else {
						firstFrameDims ??= { width: w, height: h };
					}
				}
				decodedFrames += 1;
			} finally {
				frame.close();
			}
		},
		error(err) {
			decodeError ??= err;
		},
	});

	try {
		decoder.configure(supportedConfig);
		for (const pkt of packets) {
			throwIfAborted(signal);
			if (decodeError || dimError) break;
			if (decoder.decodeQueueSize > WEB_CODECS_MAX_QUEUE_SIZE) {
				await waitForDecoderQueue(
					decoder,
					signal,
					() => Boolean(decodeError || dimError),
				);
				throwIfAborted(signal);
				if (decodeError || dimError) break;
			}
			decoder.decode(
				new EncodedVideoChunk({
					type: pkt.isKey ? "key" : "delta",
					timestamp: pkt.timestampUs,
					data: pkt.data,
				}),
			);
		}
		throwIfAborted(signal);
		if (!decodeError && !dimError) {
			await decoder.flush();
		}
		throwIfAborted(signal);
	} catch (err) {
		if (isAbortError(err) || signal?.aborted) {
			throw isAbortError(err) ? err : createAbortError(signal);
		}
		decodeError ??= err;
	} finally {
		try {
			if (decoder.state !== "closed") decoder.close();
		} catch (closeErr) {
			Logger.warn("WebNvaArchive", "WebCodecs decoder close failed", {
				path,
				stream: isAlpha ? "alpha" : "color",
				error:
					closeErr instanceof Error ? closeErr.message : String(closeErr),
			});
		}
	}

	if (dimError) throw dimError;
	if (decodeError) {
		Logger.warn("WebNvaArchive", "WebCodecs decode failed", {
			path,
			stream: isAlpha ? "alpha" : "color",
			error:
				decodeError instanceof Error
					? decodeError.message
					: String(decodeError),
		});
		throw new Error(`nva_clip_unplayable:${path}`);
	}
	if (decodedFrames === 0) {
		throw new Error(`nva_clip_unplayable:${path}`);
	}
	if (!isAlpha && frames !== undefined && decodedFrames !== frames) {
		throw new Error(`nva_clip_frame_count_mismatch:${path}`);
	}
	if (
		!hasSuperframes &&
		expectedVisibleFrames > 0 &&
		decodedFrames < expectedVisibleFrames
	) {
		throw new Error(`nva_clip_unplayable:${path}`);
	}
}

async function decodeWebmPacketsWithWebCodecs(
	parsed: ParsedWebmClip,
	expectation: ClipIntegrityExpectation,
	signal?: AbortSignal,
): Promise<"decoded" | "unsupported"> {
	throwIfAborted(signal);
	if (
		typeof VideoDecoder !== "function" ||
		typeof EncodedVideoChunk !== "function" ||
		parsed.hasLacing ||
		parsed.packets.length === 0
	) {
		return "unsupported";
	}
	const colorConfig = await pickSupportedVideoDecoderConfig(
		parsed.track,
		parsed.packets[0]?.profile ?? 0,
		expectation.path,
		signal,
	);
	throwIfAborted(signal);
	if (!colorConfig) return "unsupported";

	let alphaConfig: VideoDecoderConfig | null = null;
	if (parsed.alphaPackets.length > 0) {
		alphaConfig = await pickSupportedVideoDecoderConfig(
			parsed.track,
			parsed.alphaPackets[0]?.profile ?? parsed.packets[0]?.profile ?? 0,
			expectation.path,
			signal,
		);
		throwIfAborted(signal);
		if (!alphaConfig) return "unsupported";
	}

	await decodePacketStreamWithWebCodecs(
		parsed.packets,
		colorConfig,
		expectation,
		{
			isAlpha: false,
			hasSuperframes: parsed.hasSuperframes,
			expectedVisibleFrames: parsed.expectedVisibleFrames,
			initialDims: parsed.firstFrameDims,
			signal,
		},
	);
	if (parsed.alphaPackets.length > 0 && alphaConfig) {
		await decodePacketStreamWithWebCodecs(
			parsed.alphaPackets,
			alphaConfig,
			expectation,
			{
				isAlpha: true,
				hasSuperframes: parsed.alphaHasSuperframes,
				expectedVisibleFrames: parsed.expectedAlphaVisibleFrames,
				initialDims: parsed.firstFrameDims,
				signal,
			},
		);
	}
	return "decoded";
}

function clipIntegrityExpectationKey(
	expectation: Pick<
		ClipIntegrityExpectation,
		"path" | "expectedWidth" | "expectedHeight"
	>,
): string {
	return `${expectation.path}:${expectation.expectedWidth}x${expectation.expectedHeight}`;
}

function collectClipIntegrityExpectations(
	manifest: NvaManifest,
	files?: ReadonlyMap<string, Uint8Array>,
	useStackedAlpha = shouldUseStackedAlpha(),
): ClipIntegrityExpectation[] {
	const { width: expectedWidth, height: expectedHeight } =
		assertValidNvaCanvasDimensions(manifest.canvas);
	const stackedAlphaMap = normalizeNvaStackedAlphaClips(manifest.stacked_alpha);
	const expectedFps =
		typeof manifest.canvas?.fps === "number" &&
		Number.isFinite(manifest.canvas.fps) &&
		manifest.canvas.fps > 0
			? manifest.canvas.fps
			: 24;

	const baseMerged = new Map<string, ClipIntegrityExpectation>();
	for (const entry of collectNvaManifestClipEntries(manifest)) {
		const normalized = normalizeArchiveEntryPath(entry.path);
		if (!normalized) {
			throw new Error(`nva_missing_clip:${entry.path}`);
		}
		const existing = baseMerged.get(normalized) ?? {
			path: normalized,
			expectedWidth,
			expectedHeight,
			expectedFps,
		};
		if (entry.sha256 !== undefined) {
			if (
				typeof entry.sha256 !== "string" ||
				!NVA_SHA256_HEX_RE.test(entry.sha256)
			) {
				throw new Error(`nva_clip_digest_invalid:${normalized}`);
			}
			const digest = entry.sha256.toLowerCase();
			if (existing.sha256 !== undefined && existing.sha256 !== digest) {
				throw new Error(`nva_clip_metadata_invalid:${normalized}`);
			}
			existing.sha256 = digest;
		}
		if (entry.frames !== undefined) {
			if (
				typeof entry.frames !== "number" ||
				!Number.isInteger(entry.frames) ||
				entry.frames <= 0
			) {
				throw new Error(`nva_clip_metadata_invalid:${normalized}`);
			}
			if (existing.frames !== undefined && existing.frames !== entry.frames) {
				throw new Error(`nva_clip_metadata_invalid:${normalized}`);
			}
			existing.frames = entry.frames;
		}
		if (entry.duration_s !== undefined) {
			if (
				typeof entry.duration_s !== "number" ||
				!Number.isFinite(entry.duration_s) ||
				entry.duration_s <= 0
			) {
				throw new Error(`nva_clip_metadata_invalid:${normalized}`);
			}
			if (
				existing.durationS !== undefined &&
				Math.abs(existing.durationS - entry.duration_s) > 0.001
			) {
				throw new Error(`nva_clip_metadata_invalid:${normalized}`);
			}
			existing.durationS = entry.duration_s;
		}
		baseMerged.set(normalized, existing);
	}

	// Match actual rendered clip priority: when stacked_alpha is preferred and
	// a playable alternate exists in the archive, validate the stacked alternate
	// first with stacked (color-top-alpha-bottom) dimensions before validating
	// the required base clip. Always validate the stacked role even if another
	// animation references the same physical file as a base clip, and key
	// expectations by path + required dimensions so conflicting roles fail
	// closed instead of bypassing the stacked height requirement. Do not copy
	// base sha256/frames onto the alternate.
	const ordered = new Map<string, ClipIntegrityExpectation>();
	const upsertExpectation = (expectation: ClipIntegrityExpectation): void => {
		const key = clipIntegrityExpectationKey(expectation);
		const existing = ordered.get(key);
		if (!existing) {
			ordered.set(key, { ...expectation });
			return;
		}
		if (expectation.sha256 !== undefined) {
			if (
				existing.sha256 !== undefined &&
				existing.sha256 !== expectation.sha256
			) {
				throw new Error(`nva_clip_metadata_invalid:${expectation.path}`);
			}
			existing.sha256 = expectation.sha256;
		}
		if (expectation.frames !== undefined) {
			if (
				existing.frames !== undefined &&
				existing.frames !== expectation.frames
			) {
				throw new Error(`nva_clip_metadata_invalid:${expectation.path}`);
			}
			existing.frames = expectation.frames;
		}
		if (
			expectation.durationS !== undefined &&
			(existing.durationS === undefined ||
				expectation.durationS > existing.durationS)
		) {
			existing.durationS = expectation.durationS;
		}
	};
	for (const base of baseMerged.values()) {
		if (useStackedAlpha && files && !isNvaImagePath(base.path)) {
			const stackedPath = stackedAlphaMap.get(base.path);
			if (
				stackedPath &&
				files.has(stackedPath) &&
				browserCanPlayStackedOverBase(stackedPath, base.path)
			) {
				upsertExpectation({
					path: stackedPath,
					expectedWidth,
					expectedHeight: expectedHeight * 2,
					expectedFps,
					...(base.durationS !== undefined
						? { durationS: base.durationS }
						: {}),
				});
			}
		}
		const baseIsStackedUrl =
			!isNvaImagePath(base.path) && isStackedAlphaClipUrl(base.path);
		upsertExpectation(
			baseIsStackedUrl
				? {
						...base,
						expectedHeight: expectedHeight * 2,
					}
				: base,
		);
	}
	return [...ordered.values()];
}

interface ClipProbeStatus {
	decoded: boolean;
	gopSeekTargetsSec: number[];
	gopProbeComplete: boolean;
	gopProbeIncompleteReason?: GopProbeIncompleteReason;
	/** Exact frame count verified by container parsing; never sourced from manifest.frames. */
	verifiedFrameCount?: number;
	frameStepSec?: number;
}

async function validateArchiveIntegrityInternal(
	archive: LoadedWebNvaArchive,
	signal?: AbortSignal,
	useStackedAlpha = shouldUseStackedAlpha(),
): Promise<Map<string, ClipProbeStatus>> {
	throwIfAborted(signal);
	const expectations = collectClipIntegrityExpectations(
		archive.manifest,
		archive.files,
		useStackedAlpha,
	);
	const statusByKey = new Map<string, ClipProbeStatus>();
	for (const expectation of expectations) {
		throwIfAborted(signal);
		const bytes = archive.files.get(expectation.path);
		if (!bytes) {
			throw new Error(`nva_missing_clip:${expectation.path}`);
		}
		if (expectation.sha256 !== undefined) {
			const actual = await sha256Hex(bytes);
			throwIfAborted(signal);
			if (actual !== expectation.sha256) {
				throw new Error(`nva_clip_hash_mismatch:${expectation.path}`);
			}
		}
		if (!isNvaImagePath(expectation.path)) {
			const ext = fileExtensionLower(expectation.path);
			if (ext === "webm") {
				if (!isEbmlWebmBytes(bytes)) {
					throw new Error(`nva_clip_unplayable:${expectation.path}`);
				}
				const parsed = inspectWebmClipIntegrity(bytes, expectation);
				const decodeStatus = await decodeWebmPacketsWithWebCodecs(
					parsed,
					expectation,
					signal,
				);
				const hasVerifiedFrameCount =
					!parsed.hasLacing &&
					!parsed.hasSuperframes &&
					!parsed.alphaHasSuperframes;
				statusByKey.set(clipIntegrityExpectationKey(expectation), {
					decoded: decodeStatus === "decoded",
					gopSeekTargetsSec: parsed.gopSeekTargetsSec,
					gopProbeComplete: parsed.gopProbeComplete,
					gopProbeIncompleteReason: parsed.gopProbeIncompleteReason,
					verifiedFrameCount: hasVerifiedFrameCount
						? parsed.frameCount
						: undefined,
					frameStepSec: parsed.frameStepSec,
				});
			} else if (ext === "mp4" || ext === "m4v" || ext === "mov") {
				if (!isIsoBmffBytes(bytes)) {
					throw new Error(`nva_clip_unplayable:${expectation.path}`);
				}
				// Never trust editable manifest.frames for single-frame shortcuts.
				// ISOBMFF sample tables are not parsed here, so verifiedFrameCount is undefined.
				statusByKey.set(clipIntegrityExpectationKey(expectation), {
					decoded: false,
					gopSeekTargetsSec: [],
					gopProbeComplete: true,
					verifiedFrameCount: undefined,
					frameStepSec:
						expectation.expectedFps > 0 ? 1 / expectation.expectedFps : 1 / 24,
				});
			} else {
				throw new Error(`nva_clip_unplayable:${expectation.path}`);
			}
		}
	}
	return statusByKey;
}

/**
 * Validate declared clip digests (`sha256`), container magic (fail closed on
 * non-EBML `.webm`, non-BMFF `.mp4`/`.m4v`/`.mov`, and unknown extensions),
 * EBML header / `DocType=webm`, supported WebM video codec IDs, container/VP9
 * frame dimensions, truncation, coverage of declared `frames` and `duration_s`,
 * non-zero visible frames, and full WebCodecs frame decodability when available.
 * Present, playable `stacked_alpha` alternates preferred by the renderer are
 * also validated with stacked (`width x 2*height`) dimensions first.
 */
export async function validateWebNvaArchiveIntegrity(
	archive: LoadedWebNvaArchive,
	options?: WebNvaPreflightOptions,
): Promise<void> {
	await validateArchiveIntegrityInternal(
		archive,
		options?.signal,
		options?.useStackedAlpha ?? shouldUseStackedAlpha(),
	);
}

/**
 * Validate every video clip the renderer must play before accepting the archive,
 * matching actual rendered clip priority (including present, playable
 * `stacked_alpha` alternates ahead of base clips when preferred).
 * First runs `validateWebNvaArchiveIntegrity` (declared digests, container magic,
 * EBML header, codec IDs, container/VP9 frame dimensions, truncation, frame and
 * duration coverage, non-zero visible frames, and full WebCodecs frame decode
 * when supported), then opens every non-image entry in an offscreen `<video>`.
 * Whenever WebCodecs did not decode all frames (including MP4/M4V/MOV and WebM
 * without WebCodecs support, with lacing, or exceeding `MAX_WEB_NVA_GOP_PROBES`),
 * the clip is validated via muted sequential playback to `ended` with bounded
 * stall/overall timeouts and `AbortSignal` cancellation. If sequential playback
 * is unavailable (for example autoplay blocked or non-playing host), WebM clips
 * with a complete GOP plan fall back to exact GOP seeks (never skipping targets
 * within a tolerance), and clips without a complete GOP plan (including MP4)
 * fail closed. Image entries (png/jpg/jpeg/webp speech_light frames) are already
 * checked for presence (and digest when declared).
 */
export async function probeWebNvaArchiveDecodable(
	archive: LoadedWebNvaArchive,
	options?: WebNvaPreflightOptions,
): Promise<boolean> {
	const signal = options?.signal;
	const useStackedAlpha = options?.useStackedAlpha ?? shouldUseStackedAlpha();
	const statusByKey = await validateArchiveIntegrityInternal(
		archive,
		signal,
		useStackedAlpha,
	);
	throwIfAborted(signal);
	if (typeof document === "undefined") return false;
	const videoExpectations = collectClipIntegrityExpectations(
		archive.manifest,
		archive.files,
		useStackedAlpha,
	).filter((item) => !isNvaImagePath(item.path));
	if (videoExpectations.length === 0) return false;
	for (const item of videoExpectations) {
		throwIfAborted(signal);
		const bytes = archive.files.get(item.path);
		const status = statusByKey.get(clipIntegrityExpectationKey(item));
		if (
			!bytes ||
			!(await probeNvaClip(
				bytes,
				nvaAssetMimeType(item.path),
				item,
				status?.decoded !== true,
				status?.gopSeekTargetsSec ?? [],
				status?.gopProbeComplete ?? false,
				status?.gopProbeIncompleteReason,
				status?.verifiedFrameCount,
				status?.frameStepSec,
				signal,
			))
		) {
			return false;
		}
	}
	return true;
}

/**
 * Shared preflight used identically by `.nva` import (`importWebSettingsAsset`)
 * and OPFS runtime loading (`loadWebUploadedNvaArchive`). Throws on any
 * integrity, codec, frame, or browser playback probe failure.
 */
export async function preflightWebNvaArchive(
	archive: LoadedWebNvaArchive,
	options?: WebNvaPreflightOptions,
): Promise<void> {
	const ok = await probeWebNvaArchiveDecodable(archive, options);
	if (!ok) {
		throw new Error("nva_clip_unplayable");
	}
}

interface VideoPlaybackQualityLike {
	totalVideoFrames?: number;
}

type ProbeVideoElement = HTMLVideoElement & {
	getVideoPlaybackQuality?: () => VideoPlaybackQualityLike;
	requestVideoFrameCallback?: (cb: () => void) => number;
	cancelVideoFrameCallback?: (id: number) => void;
};

function readTotalVideoFrames(video: ProbeVideoElement): number | null {
	if (typeof video.getVideoPlaybackQuality !== "function") return null;
	try {
		const quality = video.getVideoPlaybackQuality();
		const total = quality?.totalVideoFrames;
		return typeof total === "number" && Number.isFinite(total) && total >= 0
			? total
			: null;
	} catch {
		return null;
	}
}

function setProbePlaybackRate(video: HTMLVideoElement): void {
	for (const rate of NVA_CLIP_PROBE_PLAYBACK_RATES) {
		try {
			video.defaultPlaybackRate = rate;
			video.playbackRate = rate;
			return;
		} catch {
			// Browser rejected this rate; try the next lower rate.
		}
	}
}

function isPlayBlockedOrUnsupportedError(err: unknown): boolean {
	if (!err || typeof err !== "object") return false;
	const name = (err as { name?: unknown }).name;
	if (name === "NotAllowedError" || name === "NotSupportedError") return true;
	const message = (err as { message?: unknown }).message;
	return (
		typeof message === "string" &&
		/not implemented.*play|not allowed|not supported/i.test(message)
	);
}

function isDurationShort(
	actualDurationSec: number,
	expectation: ClipIntegrityExpectation,
): boolean {
	if (
		expectation.durationS === undefined ||
		!Number.isFinite(actualDurationSec) ||
		actualDurationSec <= 0
	) {
		return false;
	}
	const tol = Math.max(
		0.1,
		Math.min(
			0.5,
			expectation.expectedFps > 0 ? 2 / expectation.expectedFps : 0.1,
		),
	);
	return actualDurationSec + tol < expectation.durationS;
}

async function probeNvaClip(
	bytes: Uint8Array,
	mime: string,
	expectation: ClipIntegrityExpectation,
	probeWholeStream = false,
	gopSeekTargetsSec: readonly number[] = [],
	gopProbeComplete = false,
	gopProbeIncompleteReason?: GopProbeIncompleteReason,
	verifiedFrameCount?: number,
	_parsedFrameStepSec?: number,
	signal?: AbortSignal,
): Promise<boolean> {
	throwIfAborted(signal);
	const video = document.createElement("video") as ProbeVideoElement;
	let objectUrl: string;
	try {
		if (!video.canPlayType(mime)) return false;
		objectUrl = URL.createObjectURL(new Blob([bytes as BlobPart], { type: mime }));
	} catch (err) {
		Logger.warn("WebNvaArchive", "Unable to prepare video probe element", {
			path: expectation.path,
			mime,
			error: err instanceof Error ? err.message : String(err),
		});
		throw new Error(`nva_clip_unplayable:${expectation.path}`);
	}
	return new Promise((resolve, reject) => {
		let settled = false;
		let stallTimer: ReturnType<typeof setInterval> | null = null;
		let rvfcId: number | null = null;
		let mode: "loading" | "playing" | "seeking" = "loading";
		let maxTime = 0;
		let maxFrames = 0;
		let lastProgressAt = performance.now();

		const clearPlaybackTimers = () => {
			if (stallTimer !== null) {
				clearInterval(stallTimer);
				stallTimer = null;
			}
			if (
				rvfcId !== null &&
				typeof video.cancelVideoFrameCallback === "function"
			) {
				try {
					video.cancelVideoFrameCallback(rvfcId);
				} catch {
					// Ignore cancellation errors during teardown.
				}
				rvfcId = null;
			}
		};

		const clearTimers = () => {
			clearTimeout(loadTimer);
			clearTimeout(hardTimer);
			clearPlaybackTimers();
		};

		const onAbort = () => {
			finish(false, createAbortError(signal));
		};
		const onTimeUpdate = () => {
			if (settled || mode !== "playing") return;
			const cur = video.currentTime;
			if (Number.isFinite(cur) && cur > maxTime + 0.001) {
				maxTime = cur;
				lastProgressAt = performance.now();
			}
		};
		const onEnded = () => {
			if (settled || mode !== "playing") return;
			if (signal?.aborted) {
				finish(false, createAbortError(signal));
				return;
			}
			if (
				video.error ||
				video.readyState < 2 ||
				video.videoWidth <= 0 ||
				video.videoHeight <= 0
			) {
				Logger.warn("WebNvaArchive", "Video sequential probe ended without valid frame", {
					path: expectation.path,
					readyState: video.readyState,
					videoWidth: video.videoWidth,
					videoHeight: video.videoHeight,
					errorCode: video.error?.code,
					errorMessage: video.error?.message,
				});
				finish(false, new Error(`nva_clip_unplayable:${expectation.path}`));
				return;
			}
			if (
				expectation.expectedWidth > 0 &&
				expectation.expectedHeight > 0 &&
				(video.videoWidth !== expectation.expectedWidth ||
					video.videoHeight !== expectation.expectedHeight)
			) {
				finish(
					false,
					new Error(`nva_clip_dimensions_mismatch:${expectation.path}`),
				);
				return;
			}
			const actualDuration = video.duration;
			if (isDurationShort(actualDuration, expectation)) {
				finish(
					false,
					new Error(`nva_clip_duration_mismatch:${expectation.path}`),
				);
				return;
			}
			const totalFrames = readTotalVideoFrames(video);
			if (totalFrames !== null && totalFrames === 0) {
				Logger.warn("WebNvaArchive", "Video sequential probe decoded zero frames", {
					path: expectation.path,
					duration: actualDuration,
					currentTime: video.currentTime,
				});
				finish(false, new Error(`nva_clip_unplayable:${expectation.path}`));
				return;
			}
			if (Number.isFinite(actualDuration) && actualDuration > 0) {
				if (video.currentTime + NVA_CLIP_PROBE_END_EPSILON_SEC < actualDuration) {
					Logger.warn("WebNvaArchive", "Video sequential probe ended prematurely", {
						path: expectation.path,
						currentTime: video.currentTime,
						duration: actualDuration,
						totalFrames,
					});
					finish(false, new Error(`nva_clip_unplayable:${expectation.path}`));
					return;
				}
			} else if (
				maxTime <= 0 &&
				maxFrames <= 0 &&
				(totalFrames === null || totalFrames === 0) &&
				verifiedFrameCount !== 1
			) {
				Logger.warn("WebNvaArchive", "Video sequential probe ended without progress", {
					path: expectation.path,
					duration: actualDuration,
					currentTime: video.currentTime,
					totalFrames,
				});
				finish(false, new Error(`nva_clip_unplayable:${expectation.path}`));
				return;
			}
			finish(true);
		};

		const finish = (ok: boolean, error?: Error) => {
			if (settled) return;
			settled = true;
			clearTimers();
			signal?.removeEventListener("abort", onAbort);
			video.removeEventListener("timeupdate", onTimeUpdate);
			video.removeEventListener("ended", onEnded);
			video.onloadeddata = null;
			video.onseeked = null;
			video.onerror = null;
			try {
				if (typeof video.pause === "function") video.pause();
			} catch {
				// Ignore teardown pause errors (e.g. jsdom).
			}
			video.removeAttribute("src");
			try {
				if (typeof video.load === "function") video.load();
			} catch {
				// Ignore teardown load errors (e.g. jsdom).
			}
			URL.revokeObjectURL(objectUrl);
			if (error) reject(error);
			else resolve(ok);
		};

		const startGopSeekFallback = () => {
			if (settled) return;
			if (signal?.aborted) {
				finish(false, createAbortError(signal));
				return;
			}
			clearPlaybackTimers();
			video.removeEventListener("timeupdate", onTimeUpdate);
			video.removeEventListener("ended", onEnded);
			mode = "seeking";
			if (!gopProbeComplete) {
				Logger.warn("WebNvaArchive", "Whole-stream GOP validation incomplete", {
					path: expectation.path,
					reason: gopProbeIncompleteReason,
					maxGopProbes: MAX_WEB_NVA_GOP_PROBES,
				});
				finish(false, new Error(`nva_clip_unplayable:${expectation.path}`));
				return;
			}
			if (isDurationShort(video.duration, expectation)) {
				finish(
					false,
					new Error(`nva_clip_duration_mismatch:${expectation.path}`),
				);
				return;
			}
			const targets: number[] = [];
			if (gopSeekTargetsSec.length > 0) {
				// Never clamp or skip parsed media timestamps against HTMLMediaElement.duration;
				// browsers may report Infinity or a stale/truncated container duration.
				for (const t of gopSeekTargetsSec) {
					if (
						!Number.isFinite(t) ||
						t <= MIN_WEB_NVA_SEEK_TARGET_SEC ||
						(targets.length > 0 && t - targets[targets.length - 1] <= 0.001)
					) {
						Logger.warn(
							"WebNvaArchive",
							"Video probe cannot represent all GOP seek targets",
							{
								path: expectation.path,
								target: t,
								prevTarget: targets[targets.length - 1],
							},
						);
						finish(false, new Error(`nva_clip_unplayable:${expectation.path}`));
						return;
					}
					targets.push(t);
				}
			} else if (verifiedFrameCount === 1) {
				finish(true);
				return;
			} else {
				Logger.warn(
					"WebNvaArchive",
					"Video probe cannot validate clip without sequential playback or complete GOP targets",
					{
						path: expectation.path,
						duration: video.duration,
						verifiedFrameCount,
					},
				);
				finish(false, new Error(`nva_clip_unplayable:${expectation.path}`));
				return;
			}

			let index = 0;
			let retries = 0;
			let attemptPrevCur = -Infinity;
			let attemptPrevDur = NaN;
			const seekNext = () => {
				while (index < targets.length) {
					if (settled) return;
					if (signal?.aborted) {
						finish(false, createAbortError(signal));
						return;
					}
					const target = targets[index];
					// Never skip GOP targets within a frame tolerance: skipping even
					// 14 ms can bypass a corrupted trailing delta frame of the prior GOP.
					if (Math.abs(video.currentTime - target) <= WEB_NVA_SEEK_EXACT_EPSILON_SEC) {
						index += 1;
						retries = 0;
						continue;
					}
					attemptPrevCur = video.currentTime;
					attemptPrevDur = video.duration;
					try {
						video.currentTime = target;
						return;
					} catch (err) {
						Logger.warn("WebNvaArchive", "Video GOP-seek threw", {
							path: expectation.path,
							target,
							error: err instanceof Error ? err.message : String(err),
						});
						finish(false, new Error(`nva_clip_unplayable:${expectation.path}`));
						return;
					}
				}
				finish(true);
			};
			video.onseeked = () => {
				if (settled || mode !== "seeking") return;
				if (signal?.aborted) {
					finish(false, createAbortError(signal));
					return;
				}
				if (
					video.error ||
					video.readyState < 2 ||
					video.videoWidth <= 0 ||
					video.videoHeight <= 0
				) {
					Logger.warn("WebNvaArchive", "Video GOP-seek probe produced no frame", {
						path: expectation.path,
						currentTime: video.currentTime,
						readyState: video.readyState,
						videoWidth: video.videoWidth,
						videoHeight: video.videoHeight,
						errorCode: video.error?.code,
						errorMessage: video.error?.message,
					});
					finish(false, new Error(`nva_clip_unplayable:${expectation.path}`));
					return;
				}
				const target = targets[index];
				const cur = video.currentTime;
				const dur = video.duration;
				if (cur + WEB_NVA_SEEK_EXACT_EPSILON_SEC >= target) {
					index += 1;
					retries = 0;
					seekNext();
					return;
				}
				const progressed =
					cur > attemptPrevCur + 0.001 ||
					(Number.isFinite(dur) &&
						dur > 0 &&
						(!Number.isFinite(attemptPrevDur) ||
							dur > attemptPrevDur + 0.001));
				if (progressed && retries < MAX_WEB_NVA_SEEK_RETRIES) {
					retries += 1;
					seekNext();
					return;
				}
				Logger.warn(
					"WebNvaArchive",
					"Video GOP-seek could not reach target timestamp",
					{
						path: expectation.path,
						target,
						currentTime: cur,
						duration: dur,
						retries,
					},
				);
				finish(false, new Error(`nva_clip_unplayable:${expectation.path}`));
			};
			seekNext();
		};

		const startSequentialPlayback = () => {
			if (typeof video.play !== "function") {
				startGopSeekFallback();
				return;
			}
			mode = "playing";
			video.muted = true;
			video.playsInline = true;
			setProbePlaybackRate(video);
			lastProgressAt = performance.now();
			maxTime = Number.isFinite(video.currentTime) ? video.currentTime : 0;
			maxFrames = readTotalVideoFrames(video) ?? 0;

			video.addEventListener("timeupdate", onTimeUpdate);
			video.addEventListener("ended", onEnded, { once: true });

			if (typeof video.requestVideoFrameCallback === "function") {
				const onFrame = () => {
					rvfcId = null;
					if (settled || mode !== "playing") return;
					const cur = video.currentTime;
					const frames = readTotalVideoFrames(video);
					if (Number.isFinite(cur) && cur > maxTime + 0.001) {
						maxTime = cur;
					}
					if (frames !== null && frames > maxFrames) {
						maxFrames = frames;
					}
					lastProgressAt = performance.now();
					rvfcId = video.requestVideoFrameCallback?.(onFrame) ?? null;
				};
				try {
					rvfcId = video.requestVideoFrameCallback(onFrame);
				} catch {
					rvfcId = null;
				}
			}

			stallTimer = setInterval(() => {
				if (settled || mode !== "playing") return;
				if (signal?.aborted) {
					finish(false, createAbortError(signal));
					return;
				}
				const cur = video.currentTime;
				const frames = readTotalVideoFrames(video);
				if (Number.isFinite(cur) && cur > maxTime + 0.001) {
					maxTime = cur;
					lastProgressAt = performance.now();
				}
				if (frames !== null && frames > maxFrames) {
					maxFrames = frames;
					lastProgressAt = performance.now();
				}
				if (performance.now() - lastProgressAt >= NVA_CLIP_PROBE_STALL_TIMEOUT_MS) {
					Logger.warn("WebNvaArchive", "Video sequential probe stalled", {
						path: expectation.path,
						currentTime: cur,
						duration: video.duration,
						totalFrames: frames,
					});
					finish(false, new Error("nva_clip_timeout"));
				}
			}, NVA_CLIP_PROBE_WATCHDOG_MS);

			let playPromise: Promise<void> | undefined;
			try {
				const maybePromise = video.play();
				if (!maybePromise || typeof maybePromise.then !== "function") {
					startGopSeekFallback();
					return;
				}
				playPromise = maybePromise;
			} catch (err) {
				if (isPlayBlockedOrUnsupportedError(err) && !video.error) {
					startGopSeekFallback();
					return;
				}
				Logger.warn("WebNvaArchive", "Video sequential probe play() threw", {
					path: expectation.path,
					error: err instanceof Error ? err.message : String(err),
				});
				finish(false, new Error(`nva_clip_unplayable:${expectation.path}`));
				return;
			}

			playPromise
				.then(() => {
					if (settled || mode !== "playing") return;
					setProbePlaybackRate(video);
				})
				.catch((err) => {
					if (settled || mode !== "playing") return;
					if (signal?.aborted) {
						finish(false, createAbortError(signal));
						return;
					}
					if (isAbortError(err)) {
						// HTMLMediaElement rejects play() with AbortError when a very
						// short clip reaches EOF before the play() promise settles
						// ("interrupted by end of playback"). Let onEnded verify it.
						if (video.ended) {
							onEnded();
						}
						return;
					}
					if (isPlayBlockedOrUnsupportedError(err) && !video.error) {
						Logger.warn(
							"WebNvaArchive",
							"Sequential playback unavailable; falling back to exact GOP seeks",
							{
								path: expectation.path,
								error: err instanceof Error ? err.message : String(err),
							},
						);
						startGopSeekFallback();
						return;
					}
					Logger.warn("WebNvaArchive", "Video sequential probe play() rejected", {
						path: expectation.path,
						error: err instanceof Error ? err.message : String(err),
					});
					finish(false, new Error(`nva_clip_unplayable:${expectation.path}`));
				});
		};

		if (signal?.aborted) {
			finish(false, createAbortError(signal));
			return;
		}
		signal?.addEventListener("abort", onAbort, { once: true });
		// Bound initial header/first-frame load to 20 s, then enforce an 8 s
		// progress watchdog and 45 s hard ceiling during sequential playback
		// (or exact GOP-seek fallback). Never accept undecoded bytes.
		const loadTimer = setTimeout(
			() => finish(false, new Error("nva_clip_timeout")),
			NVA_CLIP_PROBE_LOAD_TIMEOUT_MS,
		);
		const hardTimer = setTimeout(
			() => finish(false, new Error("nva_clip_timeout")),
			NVA_CLIP_PROBE_MAX_TIMEOUT_MS,
		);
		video.onloadeddata = () => {
			clearTimeout(loadTimer);
			if (
				video.error ||
				(video.readyState >= 2 &&
					(video.videoWidth <= 0 || video.videoHeight <= 0))
			) {
				Logger.warn("WebNvaArchive", "Video probe loaded without decodable frame", {
					path: expectation.path,
					readyState: video.readyState,
					videoWidth: video.videoWidth,
					videoHeight: video.videoHeight,
					errorCode: video.error?.code,
					errorMessage: video.error?.message,
				});
				finish(false, new Error(`nva_clip_unplayable:${expectation.path}`));
				return;
			}
			if (
				video.videoWidth > 0 &&
				video.videoHeight > 0 &&
				expectation.expectedWidth > 0 &&
				expectation.expectedHeight > 0 &&
				(video.videoWidth !== expectation.expectedWidth ||
					video.videoHeight !== expectation.expectedHeight)
			) {
				finish(
					false,
					new Error(`nva_clip_dimensions_mismatch:${expectation.path}`),
				);
				return;
			}
			if (probeWholeStream) {
				startSequentialPlayback();
				return;
			}
			if (isDurationShort(video.duration, expectation)) {
				finish(
					false,
					new Error(`nva_clip_duration_mismatch:${expectation.path}`),
				);
				return;
			}
			finish(true);
		};
		video.onerror = () => {
			Logger.warn("WebNvaArchive", "Video probe failed to decode clip", {
				path: expectation.path,
				errorCode: video.error?.code,
				errorMessage: video.error?.message,
			});
			finish(false, new Error(`nva_clip_unplayable:${expectation.path}`));
		};
		video.muted = true;
		video.playsInline = true;
		video.preload = "auto";
		video.src = objectUrl;
	});
}

async function findUploadedNvaFile(
	nvaModel: string,
	options?: { localCacheOnly?: boolean },
): Promise<{ file: File; bundleDir: string } | null> {
	const trimmed = nvaModel.trim();
	if (!trimmed || hasParentDirectorySegment(trimmed)) return null;

	const readNvaBytesFromFs = async (
		fs: WebFs,
		relPath: string,
		ignoreAllErrors: boolean,
	): Promise<Uint8Array | null> => {
		try {
			return (await fs.readBytes?.(relPath)) ?? null;
		} catch (error) {
			if (
				ignoreAllErrors ||
				isNotFoundError(error) ||
				isBenignWebSettingsListError(error)
			) {
				return null;
			}
			throw error;
		}
	};
	const readNvaBytes = async (relPath: string): Promise<Uint8Array | null> => {
		const isBridge = isLocalBridgeWebFsActive();
		if (isBridge) {
			// Local-first: always check fast browser OPFS cache before touching remote bridge.
			const opfs = getOpfsWebFs();
			const localBytes = await readNvaBytesFromFs(opfs, relPath, true);
			if (localBytes && localBytes.byteLength > 0) return localBytes;
			if (options?.localCacheOnly === true) return null;
			// Showcase archives are hydrated over same-origin HTTP rather than pulled over WSS relay.
			if (extractShowcaseNvaId(trimmed)) return null;
			let bridgeBytes: Uint8Array | null = null;
			try {
				bridgeBytes = (await getWebFs().readBytes?.(relPath)) ?? null;
			} catch (error) {
				Logger.warn("WebNvaArchive", "Bridge NVA archive read failed", {
					relPath,
					error: error instanceof Error ? error.message : String(error),
				});
				// A failed transfer is not a missing asset. Returning null here
				// would label the built-in fallback as the user's custom avatar.
				if (isNotFoundError(error)) return null;
				throw new Error("nva_bridge_read_failed");
			}
			if (bridgeBytes && bridgeBytes.byteLength > 0 && opfs !== getWebFs()) {
				const lastSlash = relPath.lastIndexOf("/");
				const parentDir = lastSlash > 0 ? relPath.slice(0, lastSlash) : "";
				try {
					if (parentDir) await opfs.ensureDir(parentDir);
					await opfs.writeBytes(relPath, bridgeBytes);
				} catch (mirrorError) {
					Logger.warn(
						"WebNvaArchive",
						"Failed to mirror bridge NVA archive to local OPFS",
						{
							relPath,
							bytes: bridgeBytes.byteLength,
							error:
								mirrorError instanceof Error
									? mirrorError.message
									: String(mirrorError),
						},
					);
				}
			}
			return bridgeBytes;
		}
		return readNvaBytesFromFs(getWebFs(), relPath, false);
	};
	const toNvaFile = (bytes: Uint8Array, leaf: string): File => {
		const buffer = new ArrayBuffer(bytes.byteLength);
		new Uint8Array(buffer).set(bytes);
		return new File([buffer], leaf, { type: "application/zip" });
	};

	if (trimmed.startsWith(`${WEB_ADK_PATH}/`)) {
		const parts = splitWebAdkPath(trimmed);
		if (!parts || parts.length < 2) return null;
		const bytes = await readNvaBytes(webAdkOpfsPath(parts.join("/")));
		if (!bytes) return null;
		return { file: toNvaFile(bytes, parts[parts.length - 1]), bundleDir: trimmed };
	}

	const segments = trimmed.split(/[/\\]/).filter(Boolean);
	const leaf = segments.at(-1) ?? "";
	if (!leaf || leaf === "." || leaf === "..") return null;

	const nvaRelDir = webAdkOpfsPath("naia-settings/nva-files");

	const candidates = /\.nva$/i.test(leaf) ? [leaf] : [leaf, `${leaf}.nva`];
	for (const candidate of candidates) {
		if (!/\.nva$/i.test(candidate)) continue;
		const bytes = await readNvaBytes(`${nvaRelDir}/${candidate}`);
		if (!bytes) continue;
		return {
			file: toNvaFile(bytes, candidate),
			bundleDir: `${WEB_NVA_FILES_DIR}/${candidate}`,
		};
	}
	return null;
}

/**
 * Auto-hydrate a public showcase NVA archive (`showcase-<id>.nva`) from
 * same-origin `/api/showcase/<id>/avatar/download`, cache it into local
 * browser OPFS, and return the validated playable archive.
 * Returns `null` if `nvaModel` is not a showcase archive or download fails.
 */
export async function hydrateShowcaseWebNvaArchive(
	nvaModel: string,
	options?: WebNvaPreflightOptions & {
		fetchImpl?: typeof fetch;
		origin?: string;
		timeoutMs?: number;
	},
): Promise<LoadedWebNvaArchive | null> {
	throwIfAborted(options?.signal);
	const showcaseId = extractShowcaseNvaId(nvaModel);
	if (!showcaseId) return null;
	const origin =
		options?.origin ??
		(typeof window !== "undefined" ? window.location.origin : "");
	if (!origin || origin === "null") return null;

	const downloadUrl = `${origin.replace(/\/+$/, "")}/api/showcase/${encodeURIComponent(showcaseId)}/avatar/download`;
	const fetchFn = options?.fetchImpl ?? fetch;
	const timeoutMs = options?.timeoutMs ?? SHOWCASE_HYDRATE_TIMEOUT_MS;
	const timeoutController = new AbortController();
	const onParentAbort = () => timeoutController.abort(options?.signal?.reason);
	options?.signal?.addEventListener("abort", onParentAbort, { once: true });
	const timer = setTimeout(() => timeoutController.abort(), timeoutMs);

	let bytes: Uint8Array;
	try {
		const res = await fetchFn(downloadUrl, {
			credentials: "omit",
			signal: timeoutController.signal,
		});
		if (!res.ok) {
			Logger.warn("WebNvaArchive", "Showcase NVA auto-hydrate HTTP error", {
				nvaModel,
				showcaseId,
				status: res.status,
			});
			return null;
		}
		bytes = new Uint8Array(await res.arrayBuffer());
	} catch (error) {
		if (options?.signal?.aborted) {
			throw createAbortError(options.signal);
		}
		Logger.warn("WebNvaArchive", "Showcase NVA auto-hydrate failed", {
			nvaModel,
			showcaseId,
			error: error instanceof Error ? error.message : String(error),
		});
		return null;
	} finally {
		clearTimeout(timer);
		options?.signal?.removeEventListener("abort", onParentAbort);
	}

	throwIfAborted(options?.signal);
	if (
		bytes.byteLength < 4 ||
		bytes.byteLength > MAX_WEB_NVA_ARCHIVE_BYTES ||
		bytes[0] !== 0x50 ||
		bytes[1] !== 0x4b ||
		bytes[2] !== 0x03 ||
		bytes[3] !== 0x04
	) {
		Logger.warn("WebNvaArchive", "Showcase NVA auto-hydrate returned invalid ZIP", {
			nvaModel,
			showcaseId,
			byteLength: bytes.byteLength,
		});
		return null;
	}

	const fileName = `showcase-${showcaseId}.nva`;
	const bundleDir = `${WEB_NVA_FILES_DIR}/${fileName}`;
	const archive = parseWebNvaZipBytes(bytes, bundleDir);
	await preflightWebNvaArchive(archive, options);
	throwIfAborted(options?.signal);

	// Best-effort cache into local browser OPFS so subsequent loads are instant.
	try {
		await saveWebUploadedNvaArchive(fileName, bytes);
	} catch (error) {
		Logger.warn("WebNvaArchive", "Failed to cache hydrated showcase NVA in OPFS", {
			fileName,
			error: error instanceof Error ? error.message : String(error),
		});
	}
	return archive;
}

/**
 * Resolve an OPFS-uploaded `.nva` archive if present. Returns `null` when no
 * matching OPFS archive exists so built-in `/nva/<bundle>` loading can proceed.
 */
export async function loadWebUploadedNvaArchive(
	nvaModel: string,
	options?: WebNvaPreflightOptions,
): Promise<LoadedWebNvaArchive | null> {
	throwIfAborted(options?.signal);
	if (!isCandidateWebUploadedNvaModel(nvaModel)) return null;
	const located = await findUploadedNvaFile(nvaModel);
	throwIfAborted(options?.signal);
	if (!located) return null;
	if (located.file.size > MAX_WEB_NVA_ARCHIVE_BYTES) {
		throw new Error("nva_archive_size_invalid");
	}
	const bytes = await readBlobBytes(located.file);
	throwIfAborted(options?.signal);
	const archive = parseWebNvaZipBytes(bytes, located.bundleDir);
	await preflightWebNvaArchive(archive, options);
	throwIfAborted(options?.signal);
	return archive;
}

const MAX_MANIFEST_JSON_BYTES = 512 * 1024;
const uploadedNvaManifestMetaCache = new Map<
	string,
	NvaManifestDisplayMeta | null
>();

/** Clear the in-memory cache of OPFS `.nva` manifest display metadata. */
export function clearWebUploadedNvaManifestMetaCache(): void {
	uploadedNvaManifestMetaCache.clear();
}

/**
 * Lightweight reader that extracts only display metadata from `manifest.json`
 * inside an OPFS-uploaded `.nva` archive (skipping all video/audio clips).
 * Results are cached per leaf filename; invalid or missing archives yield `null`.
 */
export async function readWebUploadedNvaManifestMeta(
	nvaModel: string,
): Promise<NvaManifestDisplayMeta | null> {
	if (!isCandidateWebUploadedNvaModel(nvaModel)) return null;
	const leaf = nvaModel.trim().split(/[/\\]/).filter(Boolean).pop() ?? "";
	if (!leaf) return null;
	if (uploadedNvaManifestMetaCache.has(leaf)) {
		return uploadedNvaManifestMetaCache.get(leaf) ?? null;
	}
	const bridgeActive = isLocalBridgeWebFsActive();
	try {
		const located = await findUploadedNvaFile(
			nvaModel,
			bridgeActive ? { localCacheOnly: true } : undefined,
		);
		if (!located) {
			if (!bridgeActive) {
				uploadedNvaManifestMetaCache.set(leaf, null);
			}
			return null;
		}
		if (located.file.size === 0 || located.file.size > MAX_WEB_NVA_ARCHIVE_BYTES) {
			uploadedNvaManifestMetaCache.set(leaf, null);
			return null;
		}
		const bytes = await readBlobBytes(located.file);
		const entries = unzipSync(bytes, {
			filter(file) {
				const size = file.originalSize ?? 0;
				return (
					/(?:^|\/)manifest\.json$/i.test(file.name) &&
					size <= MAX_MANIFEST_JSON_BYTES
				);
			},
		});
		const manifestEntry = Object.entries(entries)
			.sort(([a], [b]) => a.split("/").length - b.split("/").length)[0];
		if (!manifestEntry) {
			uploadedNvaManifestMetaCache.set(leaf, null);
			return null;
		}
		const text = new TextDecoder("utf-8", { fatal: false }).decode(
			manifestEntry[1],
		);
		const parsed: unknown = JSON.parse(text);
		if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
			uploadedNvaManifestMetaCache.set(leaf, null);
			return null;
		}
		const rec = parsed as NvaManifestDisplayMeta;
		const meta: NvaManifestDisplayMeta = {
			...(rec.name !== undefined ? { name: rec.name } : {}),
			...(rec.title !== undefined ? { title: rec.title } : {}),
			...(rec.displayName !== undefined ? { displayName: rec.displayName } : {}),
			...(rec.tagline !== undefined ? { tagline: rec.tagline } : {}),
			...(rec.meta && typeof rec.meta === "object"
				? {
						meta: {
							...(rec.meta.name !== undefined ? { name: rec.meta.name } : {}),
							...(rec.meta.title !== undefined ? { title: rec.meta.title } : {}),
							...(rec.meta.displayName !== undefined
								? { displayName: rec.meta.displayName }
								: {}),
							...(rec.meta.tagline !== undefined
								? { tagline: rec.meta.tagline }
								: {}),
						},
					}
				: {}),
		};
		uploadedNvaManifestMetaCache.set(leaf, meta);
		return meta;
	} catch {
		uploadedNvaManifestMetaCache.set(leaf, null);
		return null;
	}
}
