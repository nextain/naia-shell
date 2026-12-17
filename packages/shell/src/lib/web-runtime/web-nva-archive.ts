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
import { isKioskDemo } from "../kiosk-demo/flag";
import {
	type NvaManifest,
	collectNvaManifestClipPaths,
	isPrebakedNvaManifest,
	parseNvaManifest,
	resolveNvaAssetPath,
} from "../nva";
import { WEB_ADK_PATH, webAdkOpfsPath } from "./web-adk-path";
import { getWebFs } from "./web-fs";
import {
	hasParentDirectorySegment,
	isBenignWebSettingsListError,
	isNotFoundError,
	splitWebAdkPath,
} from "./web-adk-policy";
import { WEB_NVA_ASSETS } from "./web-assets";

export const WEB_NVA_FILES_DIR = `${WEB_ADK_PATH}/naia-settings/nva-files`;
export const WEB_SETTINGS_ASSETS_CHANGED_EVENT =
	"naia-web-settings-assets-changed";

export const MAX_WEB_NVA_ARCHIVE_BYTES = 256 * 1024 * 1024;
const MAX_WEB_NVA_ENTRIES = 512;
const MAX_WEB_NVA_UNZIPPED_BYTES = 512 * 1024 * 1024;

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
	if (!rawName || rawName.includes("\0")) return null;
	const unified = rawName
		.replace(/\\/g, "/")
		.replace(/^(?:\.\/)+/, "")
		.replace(/^\/+/, "");
	if (!unified || unified.endsWith("/")) return null;
	const parts = unified.split("/");
	if (parts.some((part) => !part || part === "." || part === "..")) {
		return null;
	}
	return parts.join("/");
}

async function openAdkRelDir(parts: readonly string[]): Promise<string | null> {
	const rel = webAdkOpfsPath(parts.join("/"));
	const fs = getWebFs();
	try {
		if (typeof fs.listItems === "function") {
			// Probe via listing: missing and empty directories both yield no
			// entries, and both mean "nothing to list" for every caller.
			await fs.listItems(rel);
		} else if (!(await fs.exists(rel))) {
			return null;
		}
		return rel;
	} catch (error) {
		// 폴더가 없을 때만 null. 권한·용량 오류는 호출자가 목록·선택을
		// 보존하고 원인을 표시할 수 있도록 그대로 던진다.
		if (isBenignWebSettingsListError(error)) return null;
		throw error;
	}
}

async function readBlobBytes(blob: Blob): Promise<Uint8Array> {
	if (typeof blob.arrayBuffer === "function") {
		return new Uint8Array(await blob.arrayBuffer());
	}
	return new Uint8Array(await new Response(blob).arrayBuffer());
}

/**
 * List user-imported `.nva` archives (and extracted directories, if any) under
 * `opfs://naia-adk/naia-settings/nva-files`. 폴더가 없거나 저장소 API가 없을
 * 때만 빈 목록을 돌려준다. 나머지 저장소 오류는 그대로 던진다.
 */
export async function listWebUploadedNvaModels(): Promise<string[]> {
	if (isKioskDemo()) return [];
	const relDir = await openAdkRelDir(["naia-settings", "nva-files"]);
	if (!relDir) return [];
	let items: Array<{ name: string; kind: "file" | "directory" }>;
	try {
		items = (await getWebFs().listItems?.(relDir)) ?? [];
	} catch (error) {
		if (isBenignWebSettingsListError(error)) return [];
		throw error;
	}
	const found = items
		.filter((entry) => {
			if (entry.name.startsWith(".")) return false;
			if (entry.kind === "file") return /\.nva$/i.test(entry.name);
			return entry.kind === "directory";
		})
		.map((entry) => entry.name)
		.sort((a, b) => a.localeCompare(b));
	return found;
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
	const stackedAlternates = new Set(
		Object.values(manifest.stacked_alpha?.clips ?? {}).filter(
			(value): value is string => typeof value === "string",
		),
	);
	for (const clipPath of collectNvaManifestClipPaths(manifest)) {
		resolveNvaAssetPath(bundleDir, clipPath);
		// stacked_alpha 대체본은 없어도 된다. 나머지 필수 클립은 ZIP 안에
		// 있어야 한다. 없으면 저장·선택 전에 실패한다(재생 시점이 아님).
		if (stackedAlternates.has(clipPath)) continue;
		const normalizedClip = normalizeArchiveEntryPath(clipPath);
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
			const stackedCandidate =
				manifest.stacked_alpha?.clips?.[cleanRel] ??
				manifest.stacked_alpha?.clips?.[relativePath];
			if (stackedCandidate) {
				const cleanStacked = normalizeArchiveEntryPath(stackedCandidate);
				if (cleanStacked && files.has(cleanStacked)) {
					return cleanStacked;
				}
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

function isNvaImagePath(path: string): boolean {
	return NVA_IMAGE_EXTENSIONS.has(path.split(".").pop()?.toLowerCase() ?? "");
}

/**
 * Validate every video clip the renderer must play before accepting the archive.
 * Every non-image entry is opened as video (fail closed: an unknown extension
 * such as .mov that the browser cannot open rejects the archive). Image entries
 * (png/jpg/jpeg/webp speech_light frames) are already checked for presence by
 * `parseWebNvaZipBytes`, and stacked_alpha alternates are optional (the webm is
 * used when they cannot be opened), so neither can reject the archive here.
 */
export async function probeWebNvaArchiveDecodable(
	archive: LoadedWebNvaArchive,
): Promise<boolean> {
	if (typeof document === "undefined") return false;
	const required = collectNvaManifestClipPaths({
		...archive.manifest,
		stacked_alpha: undefined,
	});
	const clips = new Set(
		required.map(normalizeArchiveEntryPath).filter(
			(path): path is string => path === null || !isNvaImagePath(path),
		),
	);
	if (clips.size === 0) return false;
	for (const path of clips) {
		if (!path) return false;
		const bytes = archive.files.get(path);
		if (!bytes || !(await probeNvaClip(bytes, nvaAssetMimeType(path)))) return false;
	}
	return true;
}

async function probeNvaClip(bytes: Uint8Array, mime: string): Promise<boolean> {
	const video = document.createElement("video");
	let objectUrl: string;
	try {
		if (!video.canPlayType(mime)) return false;
		objectUrl = URL.createObjectURL(new Blob([bytes as BlobPart], { type: mime }));
	} catch {
		return false;
	}
	return new Promise((resolve) => {
		const finish = (ok: boolean) => {
			clearTimeout(timer);
			video.onloadeddata = null;
			video.onerror = null;
			video.removeAttribute("src");
			URL.revokeObjectURL(objectUrl);
			resolve(ok);
		};
		const timer = setTimeout(() => finish(false), 5000);
		video.onloadeddata = () => finish(true);
		video.onerror = () => finish(false);
		video.preload = "auto";
		video.src = objectUrl;
	});
}

async function findUploadedNvaFile(
	nvaModel: string,
): Promise<{ file: File; bundleDir: string } | null> {
	const trimmed = nvaModel.trim();
	if (!trimmed || hasParentDirectorySegment(trimmed)) return null;

	const readNvaBytes = async (relPath: string): Promise<Uint8Array | null> => {
		try {
			return (await getWebFs().readBytes?.(relPath)) ?? null;
		} catch (error) {
			if (isNotFoundError(error)) return null;
			throw error;
		}
	};
	const toNvaFile = (bytes: Uint8Array, leaf: string): File => {
		const buffer = new ArrayBuffer(bytes.byteLength);
		new Uint8Array(buffer).set(bytes);
		return new File([buffer], leaf, { type: "application/zip" });
	};

	if (trimmed.startsWith(`${WEB_ADK_PATH}/`)) {
		const parts = splitWebAdkPath(trimmed);
		if (!parts || parts.length < 2) return null;
		const bytes = await readNvaBytes(parts.join("/"));
		if (!bytes) return null;
		return { file: toNvaFile(bytes, parts[parts.length - 1]), bundleDir: trimmed };
	}

	const segments = trimmed.split(/[/\\]/).filter(Boolean);
	const leaf = segments.at(-1) ?? "";
	if (!leaf || leaf === "." || leaf === "..") return null;

	const nvaRelDir = await openAdkRelDir(["naia-settings", "nva-files"]);
	if (!nvaRelDir) return null;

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
 * Resolve an OPFS-uploaded `.nva` archive if present. Returns `null` when no
 * matching OPFS archive exists so built-in `/nva/<bundle>` loading can proceed.
 */
export async function loadWebUploadedNvaArchive(
	nvaModel: string,
): Promise<LoadedWebNvaArchive | null> {
	if (!isCandidateWebUploadedNvaModel(nvaModel)) return null;
	const located = await findUploadedNvaFile(nvaModel);
	if (!located) return null;
	if (located.file.size > MAX_WEB_NVA_ARCHIVE_BYTES) {
		throw new Error("nva_archive_size_invalid");
	}
	const bytes = await readBlobBytes(located.file);
	return parseWebNvaZipBytes(bytes, located.bundleDir);
}
