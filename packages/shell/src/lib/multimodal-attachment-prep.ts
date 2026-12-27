/**
 * Chat Multimodal Attachment Preparation & Clipboard/Drop Validation.
 *
 * Prepares pending attachments (images, mp4/webm/mov videos, text/code docs,
 * audio/binary docs) for LLM turns:
 * - Images: bounded base64 inline images (resizing > 1600px via canvas when available)
 * - Videos: extracts up to 6 evenly-spaced JPEG keyframes (max 1024px) via <video> + <canvas>
 *   with bounded timeout & deterministic object URL cleanup, plus structured metadata text
 * - Text/code documents: bounded UTF-8 text blocks (32 KiB/file, 64 KiB total)
 * - Audio / binary documents: structured metadata text notes
 *
 * Keeps `AttachmentRef` wire contracts pure (no raw base64 in `chat_request`).
 */

import type { PendingMultimodalAttachment } from "../components/MultimodalAttachmentBar";
import { t } from "./i18n";
import {
	type AttachmentKind,
	type AttachmentTransportMode,
	MAX_ATTACHMENT_BYTES,
	MAX_WSS_RELAY_ATTACHMENT_BYTES,
	classifyAttachmentKind,
	validateAttachmentForUpload,
} from "./web-runtime/master-attachments-client";

export type WireImageMimeType = "image/png" | "image/jpeg" | "image/webp";

export interface PreparedAttachmentRef {
	readonly id: string;
	readonly kind: "image";
	readonly mimeType: WireImageMimeType;
	readonly sizeBytes: number;
	readonly localRef: string;
	readonly name?: string;
}

export interface PreparedInlineImage {
	readonly id: string;
	readonly localRef: string;
	readonly kind: "image";
	readonly mimeType: WireImageMimeType;
	readonly sizeBytes: number;
	readonly name: string;
	readonly dataBase64: string;
}

export interface SentAttachmentBadge {
	readonly id: string;
	readonly name: string;
	readonly kind: AttachmentKind;
	readonly size: number;
	readonly mime: string;
}

export interface PreparedTurnAttachments {
	/** Wire-safe AttachmentRef[] for chat_request (zero raw base64). */
	readonly attachmentRefs: readonly PreparedAttachmentRef[];
	/** Staged inline images posted to agent-worker out-of-band. */
	readonly inlineImages: readonly PreparedInlineImage[];
	/** Structured video/document context text to append to the LLM user turn. */
	readonly contextText: string;
	/** Compact badges to render inside the sent user chat bubble. */
	readonly badges: readonly SentAttachmentBadge[];
}

export interface VideoKeyframeExtractOptions {
	maxFrames: number;
	maxDimension: number;
	timeoutMs: number;
}

export interface VideoKeyframeExtractionResult {
	readonly frames: readonly {
		readonly mimeType: "image/jpeg";
		readonly dataBase64: string;
		readonly sizeBytes: number;
		readonly timestampSec: number;
	}[];
	readonly durationSec: number | null;
	readonly width: number | null;
	readonly height: number | null;
	readonly unsupportedReason?: string;
}

export interface ImageResizeResult {
	readonly mimeType: WireImageMimeType;
	readonly dataBase64: string;
	readonly sizeBytes: number;
}

export interface PrepareAttachmentsOptions {
	maxImageDimension?: number;
	maxVideoKeyframes?: number;
	maxVideoDimension?: number;
	videoTimeoutMs?: number;
	maxTextFileBytes?: number;
	maxTotalTextBytes?: number;
	/** Injectable for deterministic tests. */
	extractVideoKeyframes?: (
		file: File,
		opts: VideoKeyframeExtractOptions,
	) => Promise<VideoKeyframeExtractionResult>;
	/** Injectable for deterministic tests. */
	resizeImage?: (
		file: File,
		mime: string,
		maxDimension: number,
	) => Promise<ImageResizeResult | null>;
}

export interface ValidatePendingAttachmentsOptions {
	transportMode?: AttachmentTransportMode;
	maxBytes?: number;
	now?: () => number;
	createPreviewUrl?: (file: File) => string | undefined;
}

export interface ValidatePendingAttachmentsResult {
	readonly accepted: PendingMultimodalAttachment[];
	readonly errors: string[];
}

export const DEFAULT_MAX_IMAGE_DIMENSION = 1600;
export const DEFAULT_MAX_VIDEO_KEYFRAMES = 6;
export const DEFAULT_MAX_VIDEO_DIMENSION = 1024;
export const DEFAULT_VIDEO_TIMEOUT_MS = 5_000;
export const DEFAULT_MAX_TEXT_FILE_BYTES = 32 * 1024;
export const DEFAULT_MAX_TOTAL_TEXT_BYTES = 64 * 1024;

const TEXT_DOCUMENT_EXTENSIONS = new Set([
	"txt",
	"md",
	"markdown",
	"json",
	"csv",
	"yaml",
	"yml",
	"log",
	"xml",
	"html",
	"htm",
	"ts",
	"tsx",
	"js",
	"jsx",
	"mjs",
	"cjs",
	"py",
	"css",
	"sql",
	"toml",
	"ini",
	"env",
	"sh",
	"rs",
	"go",
	"java",
	"c",
	"cpp",
	"h",
]);

const IMAGE_MIME_TO_EXT: Readonly<Record<string, string>> = {
	"image/png": "png",
	"image/jpeg": "jpg",
	"image/jpg": "jpg",
	"image/webp": "webp",
	"image/gif": "gif",
};

const SUPPORTED_CLIPBOARD_IMAGE_MIMES = new Set([
	"image/png",
	"image/jpeg",
	"image/jpg",
	"image/webp",
	"image/gif",
]);

export function formatBytesShort(bytes: number): string {
	if (!Number.isFinite(bytes) || bytes < 0) return "0 B";
	if (bytes < 1024) return `${Math.floor(bytes)} B`;
	if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
	return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function bytesToBase64(bytes: Uint8Array): string {
	if (bytes.byteLength === 0) return "";
	let binary = "";
	const chunkSize = 0x8000;
	for (let i = 0; i < bytes.byteLength; i += chunkSize) {
		binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
	}
	return btoa(binary);
}

export function estimateBase64DecodedBytes(base64: string): number {
	const trimmed = base64.trim();
	if (!trimmed) return 0;
	const padding = trimmed.endsWith("==") ? 2 : trimmed.endsWith("=") ? 1 : 0;
	return Math.max(0, Math.floor((trimmed.length * 3) / 4) - padding);
}

function sanitizeLocalRefSegment(raw: string): string {
	const cleaned = raw.replace(/[^A-Za-z0-9_-]+/g, "_").replace(/^_+|_+$/g, "");
	return cleaned.slice(0, 48) || "att";
}

function getFileExtension(name: string): string {
	const trimmed = name.trim();
	const dot = trimmed.lastIndexOf(".");
	if (dot < 0 || dot === trimmed.length - 1) return "";
	return trimmed.slice(dot + 1).toLowerCase();
}

function isTextDocumentFile(name: string, mime: string): boolean {
	const ext = getFileExtension(name);
	if (TEXT_DOCUMENT_EXTENSIONS.has(ext)) return true;
	const lowerMime = mime.toLowerCase();
	if (lowerMime.startsWith("text/")) return true;
	if (
		lowerMime === "application/json" ||
		lowerMime === "application/xml" ||
		lowerMime === "application/javascript" ||
		lowerMime === "application/x-yaml"
	) {
		return true;
	}
	return false;
}

function normalizeWireImageMime(mime: string): WireImageMimeType {
	const lower = mime.toLowerCase();
	if (lower === "image/jpeg" || lower === "image/jpg") return "image/jpeg";
	if (lower === "image/webp") return "image/webp";
	return "image/png";
}

async function readFileBytes(file: File): Promise<Uint8Array> {
	if (typeof file.arrayBuffer === "function") {
		const buf = await file.arrayBuffer();
		return new Uint8Array(buf);
	}
	return new Uint8Array(0);
}

function safeCreateObjectUrl(file: File): string | undefined {
	try {
		if (
			typeof URL !== "undefined" &&
			typeof URL.createObjectURL === "function"
		) {
			return URL.createObjectURL(file);
		}
	} catch {
		// Ignore environments without object URL support.
	}
	return undefined;
}

export function safeRevokeObjectUrl(url?: string): void {
	if (!url) return;
	try {
		if (
			typeof URL !== "undefined" &&
			typeof URL.revokeObjectURL === "function"
		) {
			URL.revokeObjectURL(url);
		}
	} catch {
		// Ignore cleanup errors.
	}
}

function parseDataUrlBase64(dataUrl: string): {
	mimeType: WireImageMimeType;
	dataBase64: string;
} | null {
	const match = /^data:(image\/(?:png|jpeg|webp));base64,([A-Za-z0-9+/=]+)$/i.exec(
		dataUrl.trim(),
	);
	if (!match) return null;
	return {
		mimeType: normalizeWireImageMime(match[1]),
		dataBase64: match[2],
	};
}

/**
 * Browser-only canvas resizer / GIF-to-PNG converter.
 * Returns null if running in a headless/jsdom environment without canvas decoding.
 */
async function defaultResizeImageInBrowser(
	file: File,
	mime: string,
	maxDimension: number,
): Promise<ImageResizeResult | null> {
	if (
		typeof document === "undefined" ||
		typeof document.createElement !== "function"
	) {
		return null;
	}
	const isGif = mime.toLowerCase() === "image/gif";
	let bitmap: ImageBitmap | null = null;
	try {
		if (typeof createImageBitmap === "function") {
			bitmap = await createImageBitmap(file);
		}
	} catch {
		bitmap = null;
	}
	if (!bitmap) {
		return null;
	}
	try {
		const srcW = bitmap.width;
		const srcH = bitmap.height;
		if (srcW <= 0 || srcH <= 0) return null;
		const needsResize = srcW > maxDimension || srcH > maxDimension;
		if (!needsResize && !isGif) {
			return null;
		}
		const scale = needsResize
			? Math.min(maxDimension / srcW, maxDimension / srcH)
			: 1;
		const dstW = Math.max(1, Math.round(srcW * scale));
		const dstH = Math.max(1, Math.round(srcH * scale));
		const canvas = document.createElement("canvas");
		canvas.width = dstW;
		canvas.height = dstH;
		const ctx = canvas.getContext("2d");
		if (!ctx) return null;
		ctx.drawImage(bitmap, 0, 0, dstW, dstH);
		const targetMime: WireImageMimeType = isGif
			? "image/png"
			: normalizeWireImageMime(mime);
		const quality = targetMime === "image/png" ? undefined : 0.85;
		const dataUrl = canvas.toDataURL(targetMime, quality);
		const parsed = parseDataUrlBase64(dataUrl);
		if (!parsed || !parsed.dataBase64) return null;
		return {
			mimeType: parsed.mimeType,
			dataBase64: parsed.dataBase64,
			sizeBytes: estimateBase64DecodedBytes(parsed.dataBase64),
		};
	} catch {
		return null;
	} finally {
		try {
			bitmap.close();
		} catch {
			// Ignore close errors.
		}
	}
}

/**
 * Extract up to `maxFrames` evenly-spaced JPEG keyframes from a browser `<video>`
 * element onto a `<canvas>` (max `maxDimension` px), with a strict total timeout
 * and deterministic cleanup of the temporary object URL.
 */
export async function extractVideoKeyframesInBrowser(
	file: File,
	opts: VideoKeyframeExtractOptions,
): Promise<VideoKeyframeExtractionResult> {
	if (
		typeof document === "undefined" ||
		typeof document.createElement !== "function"
	) {
		return {
			frames: [],
			durationSec: null,
			width: null,
			height: null,
			unsupportedReason: "no-dom",
		};
	}
	const objectUrl = safeCreateObjectUrl(file);
	if (!objectUrl) {
		return {
			frames: [],
			durationSec: null,
			width: null,
			height: null,
			unsupportedReason: "no-object-url",
		};
	}

	const video = document.createElement("video");
	video.muted = true;
	video.playsInline = true;
	video.preload = "auto";
	video.crossOrigin = "anonymous";

	const deadline = Date.now() + Math.max(500, opts.timeoutMs);
	const remainingMs = () => Math.max(0, deadline - Date.now());

	const waitForEvent = (
		eventName: string,
		timeoutMs: number,
	): Promise<boolean> =>
		new Promise<boolean>((resolve) => {
			if (timeoutMs <= 0) {
				resolve(false);
				return;
			}
			let settled = false;
			const done = (ok: boolean) => {
				if (settled) return;
				settled = true;
				clearTimeout(timer);
				video.removeEventListener(eventName, onOk);
				video.removeEventListener("error", onErr);
				resolve(ok);
			};
			const onOk = () => done(true);
			const onErr = () => done(false);
			const timer = setTimeout(() => done(false), timeoutMs);
			video.addEventListener(eventName, onOk, { once: true });
			video.addEventListener("error", onErr, { once: true });
		});

	try {
		const metaPromise = waitForEvent("loadeddata", remainingMs());
		video.src = objectUrl;
		if (typeof video.load === "function") {
			video.load();
		}
		const loaded = await metaPromise;
		if (!loaded) {
			return {
				frames: [],
				durationSec: null,
				width: null,
				height: null,
				unsupportedReason: "timeout-or-decode-error",
			};
		}

		const srcW = video.videoWidth || 0;
		const srcH = video.videoHeight || 0;
		const rawDuration = video.duration;
		const durationSec =
			Number.isFinite(rawDuration) && rawDuration > 0 ? rawDuration : null;
		if (srcW <= 0 || srcH <= 0) {
			return {
				frames: [],
				durationSec,
				width: null,
				height: null,
				unsupportedReason: "no-video-track",
			};
		}

		const maxFrames = Math.max(1, Math.min(6, Math.floor(opts.maxFrames)));
		const targetCount =
			durationSec === null
				? 1
				: durationSec < 0.25
					? 1
					: Math.min(maxFrames, Math.max(2, Math.round(durationSec * 2)));

		const timestamps: number[] = [];
		if (durationSec === null || targetCount === 1) {
			timestamps.push(0);
		} else {
			for (let i = 0; i < targetCount; i++) {
				// Evenly spaced interior points so we avoid blank/black 0.0s or EOF frames.
				const t = (durationSec * (i + 0.5)) / targetCount;
				timestamps.push(Math.min(Math.max(0, t), Math.max(0, durationSec - 0.05)));
			}
		}

		const scale =
			srcW > opts.maxDimension || srcH > opts.maxDimension
				? Math.min(opts.maxDimension / srcW, opts.maxDimension / srcH)
				: 1;
		const dstW = Math.max(1, Math.round(srcW * scale));
		const dstH = Math.max(1, Math.round(srcH * scale));
		const canvas = document.createElement("canvas");
		canvas.width = dstW;
		canvas.height = dstH;
		const ctx = canvas.getContext("2d");
		if (!ctx) {
			return {
				frames: [],
				durationSec,
				width: srcW,
				height: srcH,
				unsupportedReason: "no-canvas-2d",
			};
		}

		const frames: Array<{
			mimeType: "image/jpeg";
			dataBase64: string;
			sizeBytes: number;
			timestampSec: number;
		}> = [];

		for (const ts of timestamps) {
			const rem = remainingMs();
			if (rem <= 50) break;
			if (Math.abs((video.currentTime || 0) - ts) > 0.02) {
				const seeked = waitForEvent("seeked", rem);
				try {
					video.currentTime = ts;
				} catch {
					break;
				}
				const ok = await seeked;
				if (!ok) continue;
			}
			try {
				ctx.drawImage(video, 0, 0, dstW, dstH);
				const dataUrl = canvas.toDataURL("image/jpeg", 0.82);
				const parsed = parseDataUrlBase64(dataUrl);
				if (parsed && parsed.dataBase64) {
					frames.push({
						mimeType: "image/jpeg",
						dataBase64: parsed.dataBase64,
						sizeBytes: estimateBase64DecodedBytes(parsed.dataBase64),
						timestampSec: ts,
					});
				}
			} catch {
				// Skip frame on canvas failure.
			}
		}

		return {
			frames,
			durationSec,
			width: srcW,
			height: srcH,
			...(frames.length === 0 ? { unsupportedReason: "no-frames-captured" } : {}),
		};
	} finally {
		try {
			video.pause();
			video.removeAttribute("src");
			if (typeof video.load === "function") {
				video.load();
			}
		} catch {
			// Ignore teardown errors.
		}
		safeRevokeObjectUrl(objectUrl);
	}
}

/**
 * Prepare pending multimodal attachments for an LLM chat turn:
 * - Images → `PreparedInlineImage` + wire-safe `AttachmentRef`
 * - Videos → up to 6 JPEG keyframes + structured `[첨부 동영상: ...]` text note
 * - Text/code docs → bounded UTF-8 text blocks (32 KiB/file, 64 KiB total)
 * - Audio / binary docs → structured metadata notes
 */
export async function preparePendingAttachmentsForTurn(
	attachments: readonly PendingMultimodalAttachment[],
	opts: PrepareAttachmentsOptions = {},
): Promise<PreparedTurnAttachments> {
	const maxImageDimension = opts.maxImageDimension ?? DEFAULT_MAX_IMAGE_DIMENSION;
	const maxVideoKeyframes = opts.maxVideoKeyframes ?? DEFAULT_MAX_VIDEO_KEYFRAMES;
	const maxVideoDimension = opts.maxVideoDimension ?? DEFAULT_MAX_VIDEO_DIMENSION;
	const videoTimeoutMs = opts.videoTimeoutMs ?? DEFAULT_VIDEO_TIMEOUT_MS;
	const maxTextFileBytes = opts.maxTextFileBytes ?? DEFAULT_MAX_TEXT_FILE_BYTES;
	const maxTotalTextBytes = opts.maxTotalTextBytes ?? DEFAULT_MAX_TOTAL_TEXT_BYTES;
	const extractVideo = opts.extractVideoKeyframes ?? extractVideoKeyframesInBrowser;
	const resizeImage = opts.resizeImage ?? defaultResizeImageInBrowser;

	const attachmentRefs: PreparedAttachmentRef[] = [];
	const inlineImages: PreparedInlineImage[] = [];
	const textNotes: string[] = [];
	const badges: SentAttachmentBadge[] = [];

	let remainingTextBytes = maxTotalTextBytes;
	let seq = 0;

	for (const item of attachments) {
		seq += 1;
		const safeId = sanitizeLocalRefSegment(item.id || `item_${seq}`);
		badges.push({
			id: item.id,
			name: item.name,
			kind: item.kind,
			size: item.size,
			mime: item.mime,
		});

		if (item.kind === "image") {
			let prepared: ImageResizeResult | null = null;
			try {
				prepared = await resizeImage(item.file, item.mime, maxImageDimension);
			} catch {
				prepared = null;
			}
			let mimeType: WireImageMimeType;
			let dataBase64: string;
			let sizeBytes: number;
			if (prepared && prepared.dataBase64) {
				mimeType = prepared.mimeType;
				dataBase64 = prepared.dataBase64;
				sizeBytes = prepared.sizeBytes;
			} else if (item.mime.toLowerCase() === "image/gif") {
				// Do NOT mislabel raw GIF bytes as image/png when canvas transcoding is unavailable.
				textNotes.push(
					`[첨부 이미지: ${item.name} (image/gif, ${formatBytesShort(item.size)}) — 브라우저에서 PNG로 변환할 수 없어 메타데이터만 전달됨]`,
				);
				continue;
			} else {
				const bytes = await readFileBytes(item.file);
				mimeType = normalizeWireImageMime(item.mime);
				dataBase64 = bytesToBase64(bytes);
				sizeBytes = bytes.byteLength || item.size;
			}
			if (dataBase64) {
				const localRef = `att_img_${seq}_${safeId}`;
				inlineImages.push({
					id: item.id,
					localRef,
					kind: "image",
					mimeType,
					sizeBytes,
					name: item.name,
					dataBase64,
				});
				attachmentRefs.push({
					id: item.id,
					kind: "image",
					mimeType,
					sizeBytes,
					localRef,
					name: item.name,
				});
			} else {
				textNotes.push(
					`[첨부 이미지: ${item.name} (${item.mime}, ${formatBytesShort(item.size)})]`,
				);
			}
			continue;
		}

		if (item.kind === "video") {
			let extracted: VideoKeyframeExtractionResult;
			try {
				extracted = await extractVideo(item.file, {
					maxFrames: maxVideoKeyframes,
					maxDimension: maxVideoDimension,
					timeoutMs: videoTimeoutMs,
				});
			} catch {
				extracted = {
					frames: [],
					durationSec: null,
					width: null,
					height: null,
					unsupportedReason: "extract-error",
				};
			}

			if (extracted.frames.length > 0) {
				const durationPart =
					extracted.durationSec !== null
						? `, ${extracted.durationSec.toFixed(1)}초`
						: "";
				const dimPart =
					extracted.width && extracted.height
						? `, ${extracted.width}×${extracted.height}`
						: "";
				textNotes.push(
					`[첨부 동영상: ${item.name} (${formatBytesShort(item.size)}${durationPart}${dimPart}) — 대표 프레임 ${extracted.frames.length}장, 오디오 트랙 미전사]`,
				);
				extracted.frames.forEach((frame, idx) => {
					const frameId = `${item.id}-f${idx + 1}`;
					const localRef = `att_vid_${seq}_${safeId}_f${idx + 1}`;
					const frameName = `${item.name}#frame${idx + 1}.jpg`;
					inlineImages.push({
						id: frameId,
						localRef,
						kind: "image",
						mimeType: "image/jpeg",
						sizeBytes: frame.sizeBytes,
						name: frameName,
						dataBase64: frame.dataBase64,
					});
					attachmentRefs.push({
						id: frameId,
						kind: "image",
						mimeType: "image/jpeg",
						sizeBytes: frame.sizeBytes,
						localRef,
						name: frameName,
					});
				});
			} else {
				const durationPart =
					extracted.durationSec !== null
						? `, ${extracted.durationSec.toFixed(1)}초`
						: "";
				const dimPart =
					extracted.width && extracted.height
						? `, ${extracted.width}×${extracted.height}`
						: "";
				textNotes.push(
					`[첨부 동영상: ${item.name} (${item.mime || "video/mp4"}, ${formatBytesShort(item.size)}${durationPart}${dimPart}) — 브라우저에서 프레임을 추출할 수 없어 메타데이터만 전달됨]`,
				);
			}
			continue;
		}

		if (item.kind === "audio") {
			textNotes.push(
				`[첨부 오디오: ${item.name} (${item.mime || "audio/mpeg"}, ${formatBytesShort(item.size)})]`,
			);
			continue;
		}

		// Document / file
		if (isTextDocumentFile(item.name, item.mime)) {
			const bytes = await readFileBytes(item.file);
			const budget = Math.min(maxTextFileBytes, remainingTextBytes);
			if (budget > 0 && bytes.byteLength > 0) {
				const slice = bytes.subarray(0, budget);
				const truncated = bytes.byteLength > budget;
				const decoded = new TextDecoder("utf-8", { fatal: false }).decode(slice);
				remainingTextBytes = Math.max(0, remainingTextBytes - slice.byteLength);
				const ext = getFileExtension(item.name);
				const truncNote = truncated
					? `\n...(전체 ${formatBytesShort(bytes.byteLength)} 중 ${formatBytesShort(slice.byteLength)}만 포함)`
					: "";
				textNotes.push(
					`[첨부 파일: ${item.name} (${formatBytesShort(item.size)})]\n\`\`\`${ext}\n${decoded}${truncNote}\n\`\`\``,
				);
			} else {
				textNotes.push(
					`[첨부 파일: ${item.name} (${item.mime || "text/plain"}, ${formatBytesShort(item.size)})]`,
				);
			}
		} else {
			textNotes.push(
				`[첨부 문서: ${item.name} (${item.mime || "application/octet-stream"}, ${formatBytesShort(item.size)})]`,
			);
		}
	}

	return {
		attachmentRefs,
		inlineImages,
		contextText: textNotes.join("\n\n"),
		badges,
	};
}

function resolveEffectiveLimitBytes(
	transportMode: AttachmentTransportMode,
	maxBytes?: number,
): number {
	const ceiling =
		transportMode === "relay"
			? MAX_WSS_RELAY_ATTACHMENT_BYTES
			: MAX_ATTACHMENT_BYTES;
	if (
		typeof maxBytes === "number" &&
		Number.isFinite(maxBytes) &&
		maxBytes > 0
	) {
		return Math.min(ceiling, Math.floor(maxBytes));
	}
	return ceiling;
}

async function readFileBytesBounded(
	file: File,
	effectiveLimit: number,
): Promise<{ bytes: Uint8Array; syntheticOversize: boolean }> {
	if (typeof file.size === "number" && file.size > effectiveLimit) {
		return { bytes: new Uint8Array(0), syntheticOversize: true };
	}
	if (typeof file.arrayBuffer === "function") {
		const buf = await file.arrayBuffer();
		return { bytes: new Uint8Array(buf), syntheticOversize: false };
	}
	const fallbackLen =
		typeof file.size === "number" && file.size > 0
			? Math.min(file.size, effectiveLimit)
			: 0;
	return { bytes: new Uint8Array(fallbackLen), syntheticOversize: false };
}

function normalizePastedImageFile(file: File, timestamp: number, idx: number): File {
	const trimmedName = (file.name ?? "").trim();
	const lowerMime = (file.type ?? "").toLowerCase();
	const mappedExt = IMAGE_MIME_TO_EXT[lowerMime];
	const existingExt = getFileExtension(trimmedName);

	const needsGeneratedName =
		!trimmedName ||
		trimmedName === "image" ||
		trimmedName === "blob" ||
		!existingExt;

	if (!needsGeneratedName) {
		return file;
	}
	const ext = mappedExt || "png";
	const suffix = idx > 0 ? `-${idx + 1}` : "";
	const generatedName = `pasted-image-${timestamp}${suffix}.${ext}`;
	try {
		return new File([file], generatedName, {
			type: file.type || `image/${ext === "jpg" ? "jpeg" : ext}`,
			lastModified: file.lastModified || timestamp,
		});
	} catch {
		// Minimal environments where File constructor is unavailable.
		return Object.assign(file, { name: generatedName });
	}
}

/**
 * Extract image `File` objects from a paste event's `clipboardData`.
 * Inspects `clipboardData.items` first and falls back to `clipboardData.files`,
 * returning an empty array when only plain text is being pasted.
 */
export function extractClipboardImageFiles(
	clipboardData: DataTransfer | null | undefined,
	now: () => number = Date.now,
): File[] {
	if (!clipboardData) return [];
	const rawFiles: File[] = [];

	const items = clipboardData.items;
	if (items && items.length > 0) {
		for (let i = 0; i < items.length; i++) {
			const item = items[i];
			if (!item || item.kind !== "file") continue;
			const mime = (item.type ?? "").toLowerCase();
			if (mime && !SUPPORTED_CLIPBOARD_IMAGE_MIMES.has(mime) && !mime.startsWith("image/")) {
				continue;
			}
			const file = typeof item.getAsFile === "function" ? item.getAsFile() : null;
			if (!file) continue;
			const fileMime = (file.type || mime).toLowerCase();
			if (
				SUPPORTED_CLIPBOARD_IMAGE_MIMES.has(fileMime) ||
				fileMime.startsWith("image/")
			) {
				rawFiles.push(file);
			}
		}
	}

	if (rawFiles.length === 0 && clipboardData.files && clipboardData.files.length > 0) {
		for (let i = 0; i < clipboardData.files.length; i++) {
			const file = clipboardData.files[i];
			if (!file) continue;
			const fileMime = (file.type ?? "").toLowerCase();
			if (
				SUPPORTED_CLIPBOARD_IMAGE_MIMES.has(fileMime) ||
				fileMime.startsWith("image/")
			) {
				rawFiles.push(file);
			}
		}
	}

	if (rawFiles.length === 0) return [];
	const ts = now();
	return rawFiles.map((file, idx) => normalizePastedImageFile(file, ts, idx));
}

/**
 * Shared fail-closed validator & builder for file picker, clipboard paste, and drag-and-drop.
 */
export async function validateAndBuildPendingAttachments(
	files: readonly File[] | FileList,
	opts: ValidatePendingAttachmentsOptions = {},
): Promise<ValidatePendingAttachmentsResult> {
	const list = Array.from(files ?? []);
	if (list.length === 0) {
		return { accepted: [], errors: [] };
	}
	const transportMode = opts.transportMode ?? "http";
	const maxBytes = opts.maxBytes;
	const now = opts.now ?? Date.now;
	const createPreviewUrl = opts.createPreviewUrl ?? safeCreateObjectUrl;
	const effectiveLimit = resolveEffectiveLimitBytes(transportMode, maxBytes);

	const accepted: PendingMultimodalAttachment[] = [];
	const errors: string[] = [];

	const ts = now();
	for (let i = 0; i < list.length; i++) {
		const rawFile = list[i];
		const file =
			rawFile.type?.startsWith("image/") && !getFileExtension(rawFile.name)
				? normalizePastedImageFile(rawFile, ts, i)
				: rawFile;

		// Step 1: fast fail-closed filename/extension validation before reading payload.
		const nameCheck = validateAttachmentForUpload({
			name: file.name,
			bytes: new Uint8Array([1]),
			transportMode,
			maxBytes,
		});
		if (!nameCheck.ok) {
			if (
				nameCheck.code === "dangerous_extension" ||
				nameCheck.code === "unsupported_extension"
			) {
				errors.push(
					t("multimodalAttachment.errorBlockedExt", { name: file.name }),
				);
			} else {
				errors.push(
					t("multimodalAttachment.errorInvalid", {
						name: file.name,
						reason: nameCheck.reason,
					}),
				);
			}
			continue;
		}

		// Step 2: payload & transport-limit validation.
		const { bytes, syntheticOversize } = await readFileBytesBounded(
			file,
			effectiveLimit,
		);
		if (syntheticOversize) {
			errors.push(
				t("multimodalAttachment.errorTooLarge", {
					name: file.name,
					limit: formatBytesShort(effectiveLimit),
				}),
			);
			continue;
		}

		const fullCheck = validateAttachmentForUpload({
			name: file.name,
			bytes,
			transportMode,
			maxBytes,
		});
		if (!fullCheck.ok) {
			if (fullCheck.code === "file_too_large") {
				errors.push(
					t("multimodalAttachment.errorTooLarge", {
						name: file.name,
						limit: formatBytesShort(effectiveLimit),
					}),
				);
			} else if (
				fullCheck.code === "dangerous_extension" ||
				fullCheck.code === "unsupported_extension"
			) {
				errors.push(
					t("multimodalAttachment.errorBlockedExt", { name: file.name }),
				);
			} else {
				errors.push(
					t("multimodalAttachment.errorInvalid", {
						name: file.name,
						reason: fullCheck.reason,
					}),
				);
			}
			continue;
		}

		const kind = classifyAttachmentKind(fullCheck.extension);
		const previewUrl = kind === "image" ? createPreviewUrl(file) : undefined;
		accepted.push({
			id: `att-${now()}-${Math.random().toString(36).slice(2, 8)}`,
			file,
			name: fullCheck.name,
			size: fullCheck.size,
			mime: fullCheck.inferredMime,
			kind,
			previewUrl,
		});
	}

	return { accepted, errors };
}
