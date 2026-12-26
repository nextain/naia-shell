import { createHash } from "node:crypto";

export const MAX_BRIDGE_ATTACHMENT_BYTES = 25 * 1024 * 1024; // 25 MiB
export const DEFAULT_BRIDGE_ATTACHMENT_QUOTA_BYTES = 500 * 1024 * 1024; // 500 MiB
export const MAX_BRIDGE_MULTIPART_OVERHEAD_BYTES = 65536; // 64 KiB

export type BridgeAttachmentKind = "image" | "video" | "audio" | "file";

export const BRIDGE_ATTACHMENT_ID_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/;

const DANGEROUS_DOUBLE_EXTENSION_RE =
	/^(exe|bat|cmd|com|sh|ps1|js|mjs|cjs|msi|scr|vbs|jar|docm|xlsm|pptm|html|htm|svg)$/iu;

interface AttachmentSpec {
	mime: string;
	kind: BridgeAttachmentKind;
}

const ATTACHMENT_SPECS: Readonly<Record<string, AttachmentSpec>> = {
	// Images
	png: { mime: "image/png", kind: "image" },
	jpg: { mime: "image/jpeg", kind: "image" },
	jpeg: { mime: "image/jpeg", kind: "image" },
	webp: { mime: "image/webp", kind: "image" },
	gif: { mime: "image/gif", kind: "image" },
	// Videos
	mp4: { mime: "video/mp4", kind: "video" },
	// Audio
	webm: { mime: "audio/webm", kind: "audio" },
	ogg: { mime: "audio/ogg", kind: "audio" },
	m4a: { mime: "audio/mp4", kind: "audio" },
	mp3: { mime: "audio/mpeg", kind: "audio" },
	wav: { mime: "audio/wav", kind: "audio" },
	// Documents & Files
	pdf: { mime: "application/pdf", kind: "file" },
	txt: { mime: "text/plain", kind: "file" },
	md: { mime: "text/markdown", kind: "file" },
	csv: { mime: "text/csv", kind: "file" },
	json: { mime: "application/json", kind: "file" },
	zip: { mime: "application/zip", kind: "file" },
	xlsx: {
		mime: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
		kind: "file",
	},
	xls: { mime: "application/vnd.ms-excel", kind: "file" },
	docx: {
		mime: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
		kind: "file",
	},
	doc: { mime: "application/msword", kind: "file" },
	pptx: {
		mime: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
		kind: "file",
	},
	ppt: { mime: "application/vnd.ms-powerpoint", kind: "file" },
	hwpx: { mime: "application/hwp+zip", kind: "file" },
	hwp: { mime: "application/x-hwp", kind: "file" },
};

export class BridgeAttachmentError extends Error {
	constructor(
		public readonly status: number,
		public readonly error: string,
		public readonly retryable = false,
		public readonly details?: Record<string, unknown>,
		message = error,
	) {
		super(message);
		this.name = "BridgeAttachmentError";
	}
}

export interface ValidatedBridgeAttachment {
	mime: string;
	kind: BridgeAttachmentKind;
	sha256: string;
	size: number;
}

export interface ParsedMultipartAttachment {
	name: string;
	data: Buffer;
}

export interface ByteRange {
	start: number;
	end: number;
}

export function isValidBridgeAttachmentId(value: unknown): value is string {
	return (
		typeof value === "string" &&
		value !== "." &&
		value !== ".." &&
		BRIDGE_ATTACHMENT_ID_RE.test(value)
	);
}

function startsWithSignature(data: Buffer, signature: string | readonly number[]): boolean {
	const bytes =
		typeof signature === "string"
			? Buffer.from(signature, "ascii")
			: Buffer.from(signature);
	if (data.length < bytes.length) return false;
	return data.subarray(0, bytes.length).equals(bytes);
}

/**
 * Validate filename fail-closed without trusting caller metadata.
 * Returns the lowercase allowlisted extension and canonical attachment spec.
 */
export function validateBridgeAttachmentFilename(name: string): {
	extension: string;
	mime: string;
	kind: BridgeAttachmentKind;
} {
	if (
		typeof name !== "string" ||
		name.length === 0 ||
		name.length > 255 ||
		// biome-ignore lint/suspicious/noControlCharactersInRegex: explicitly reject ASCII control chars
		/[/\\\x00-\x1f\x7f]/u.test(name) ||
		name !== name.trim() ||
		/[:%]/u.test(name) ||
		name.startsWith(".") ||
		name.endsWith(".") ||
		name.includes("..")
	) {
		throw new BridgeAttachmentError(
			400,
			"invalid_attachment_filename",
			false,
			undefined,
			"Invalid attachment filename",
		);
	}

	const parts = name.split(".");
	if (
		parts.length < 2 ||
		parts.some((part) => part.length === 0) ||
		parts
			.slice(1, -1)
			.some((part) => DANGEROUS_DOUBLE_EXTENSION_RE.test(part.trim()))
	) {
		throw new BridgeAttachmentError(
			400,
			"invalid_attachment_filename",
			false,
			undefined,
			"Invalid attachment filename",
		);
	}

	const extension = parts[parts.length - 1].toLowerCase();
	const spec = Object.hasOwn(ATTACHMENT_SPECS, extension)
		? ATTACHMENT_SPECS[extension]
		: undefined;
	if (!spec) {
		throw new BridgeAttachmentError(
			400,
			"attachment_extension_not_allowed",
			false,
			undefined,
			"Attachment extension is not allowed",
		);
	}

	return { extension, mime: spec.mime, kind: spec.kind };
}

/**
 * Fail-closed attachment validation before writing any bytes to disk.
 * Never trusts client-supplied Content-Type headers; sniffs magic bytes strictly.
 */
export function validateBridgeAttachment(
	name: string,
	data: Buffer,
): ValidatedBridgeAttachment {
	if (data.length > MAX_BRIDGE_ATTACHMENT_BYTES) {
		throw new BridgeAttachmentError(
			413,
			"attachment_too_large",
			false,
			{ maxBytes: MAX_BRIDGE_ATTACHMENT_BYTES },
			"Attachment exceeds 25 MB",
		);
	}

	const { extension, mime, kind } = validateBridgeAttachmentFilename(name);

	let valid = false;
	switch (extension) {
		case "png":
			valid = startsWithSignature(data, [137, 80, 78, 71, 13, 10, 26, 10]);
			break;
		case "jpg":
		case "jpeg":
			valid = startsWithSignature(data, [255, 216, 255]);
			break;
		case "gif":
			valid =
				startsWithSignature(data, "GIF87a") ||
				startsWithSignature(data, "GIF89a");
			break;
		case "webp":
			valid =
				data.length >= 12 &&
				startsWithSignature(data, "RIFF") &&
				data.subarray(8, 12).toString("ascii") === "WEBP";
			break;
		case "pdf":
			valid = startsWithSignature(data, "%PDF-");
			break;
		case "zip":
			valid =
				startsWithSignature(data, [80, 75, 3, 4]) ||
				startsWithSignature(data, [80, 75, 5, 6]) ||
				startsWithSignature(data, [80, 75, 7, 8]);
			break;
		case "xlsx":
		case "docx":
		case "pptx":
		case "hwpx":
			valid = startsWithSignature(data, [0x50, 0x4b, 0x03, 0x04]);
			break;
		case "xls":
		case "doc":
		case "ppt":
			valid = startsWithSignature(data, [
				0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1,
			]);
			break;
		case "hwp":
			valid =
				startsWithSignature(data, [
					0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1,
				]) || startsWithSignature(data, "HWP Document File");
			break;
		case "webm":
			valid = startsWithSignature(data, [0x1a, 0x45, 0xdf, 0xa3]);
			break;
		case "ogg":
			valid = startsWithSignature(data, "OggS");
			break;
		case "m4a":
		case "mp4":
			valid =
				data.length >= 8 && data.subarray(4, 8).toString("ascii") === "ftyp";
			break;
		case "mp3":
			valid =
				startsWithSignature(data, "ID3") ||
				startsWithSignature(data, [0xff, 0xfb]) ||
				startsWithSignature(data, [0xff, 0xf3]) ||
				startsWithSignature(data, [0xff, 0xf2]);
			break;
		case "wav":
			valid =
				data.length >= 12 &&
				startsWithSignature(data, "RIFF") &&
				data.subarray(8, 12).toString("ascii") === "WAVE";
			break;
		default: {
			try {
				const value = new TextDecoder("utf-8", { fatal: true }).decode(data);
				valid =
					// biome-ignore lint/suspicious/noControlCharactersInRegex: reject binary control bytes in text files
					!/[\x00-\x08\x0b\x0c\x0e-\x1f]/u.test(value) &&
					!startsWithSignature(data, "MZ") &&
					!startsWithSignature(data, [127, 69, 76, 70]) &&
					!startsWithSignature(data, "%PDF-") &&
					!startsWithSignature(data, "GIF87a") &&
					!startsWithSignature(data, "GIF89a") &&
					!(
						data.length >= 12 &&
						startsWithSignature(data, "RIFF") &&
						data.subarray(8, 12).toString("ascii") === "WEBP"
					) &&
					!startsWithSignature(data, [80, 75, 3, 4]) &&
					!startsWithSignature(data, [80, 75, 5, 6]) &&
					!startsWithSignature(data, [80, 75, 7, 8]);
				if (valid && extension === "json") {
					JSON.parse(value);
				}
			} catch {
				valid = false;
			}
		}
	}

	if (!valid) {
		throw new BridgeAttachmentError(
			400,
			"attachment_content_mismatch",
			false,
			undefined,
			"Attachment content does not match its extension",
		);
	}

	return {
		mime,
		kind,
		sha256: createHash("sha256").update(data).digest("hex"),
		size: data.length,
	};
}

function extractMultipartBoundary(contentType: string): string {
	const trimmed = contentType.trim();
	const parts = trimmed.split(";");
	if (parts.length < 2 || parts[0].trim().toLowerCase() !== "multipart/form-data") {
		throw new BridgeAttachmentError(
			400,
			"invalid_multipart_boundary",
			false,
			undefined,
			"Invalid multipart boundary",
		);
	}

	let boundary: string | undefined;
	for (const rawParam of parts.slice(1)) {
		const param = rawParam.trim();
		if (param.length === 0) continue;
		const match = /^boundary=(?:"([^"\r\n]+)"|([^;\s]+))$/i.exec(param);
		if (match) {
			if (boundary !== undefined) {
				throw new BridgeAttachmentError(
					400,
					"invalid_multipart_boundary",
					false,
					undefined,
					"Duplicate multipart boundary",
				);
			}
			boundary = match[1] ?? match[2];
		}
	}

	if (
		!boundary ||
		boundary.length > 70 ||
		// biome-ignore lint/suspicious/noControlCharactersInRegex: reject control chars in boundary
		/[\x00-\x1f\x7f]/.test(boundary)
	) {
		throw new BridgeAttachmentError(
			400,
			"invalid_multipart_boundary",
			false,
			undefined,
			"Invalid multipart boundary",
		);
	}

	return boundary;
}

/**
 * Zero-dependency single-file `multipart/form-data` parser with bounded size
 * enforcement and fail-closed attachment validation.
 */
export function parseMultipartAttachment(
	contentType: string,
	payload: Buffer,
): ParsedMultipartAttachment {
	const boundary = extractMultipartBoundary(contentType);
	if (payload.length > MAX_BRIDGE_ATTACHMENT_BYTES + MAX_BRIDGE_MULTIPART_OVERHEAD_BYTES) {
		throw new BridgeAttachmentError(
			413,
			"attachment_too_large",
			false,
			{ maxBytes: MAX_BRIDGE_ATTACHMENT_BYTES },
			"Attachment exceeds 25 MB",
		);
	}

	const first = Buffer.from(`--${boundary}\r\n`);
	const delimiter = Buffer.from(`\r\n--${boundary}`);
	if (!payload.subarray(0, first.length).equals(first)) {
		throw new BridgeAttachmentError(
			400,
			"invalid_multipart_body",
			false,
			undefined,
			"Invalid multipart body",
		);
	}

	let offset = first.length;
	let file: ParsedMultipartAttachment | undefined;
	while (offset < payload.length) {
		const headerEnd = payload.indexOf("\r\n\r\n", offset);
		if (headerEnd < offset || headerEnd - offset > 16384) {
			throw new BridgeAttachmentError(
				400,
				"invalid_multipart_headers",
				false,
				undefined,
				"Invalid multipart headers",
			);
		}
		const headers = payload.subarray(offset, headerEnd).toString("utf8");
		const contentEnd = payload.indexOf(delimiter, headerEnd + 4);
		if (contentEnd < 0) {
			throw new BridgeAttachmentError(
				400,
				"incomplete_multipart_body",
				false,
				undefined,
				"Incomplete multipart body",
			);
		}
		const disposition = headers
			.split("\r\n")
			.find((line) => /^content-disposition:/i.test(line));
		const filenameMatch =
			disposition && /;\s*filename="([^"\r\n]*)"/i.exec(disposition);
		if (filenameMatch) {
			if (file) {
				throw new BridgeAttachmentError(
					400,
					"multiple_attachments_not_allowed",
					false,
					undefined,
					"Exactly one attachment is required",
				);
			}
			file = {
				name: filenameMatch[1],
				data: payload.subarray(headerEnd + 4, contentEnd),
			};
		}

		offset = contentEnd + delimiter.length;
		const marker = payload.subarray(offset, offset + 2).toString("ascii");
		if (marker === "--") {
			const tail = payload.subarray(offset + 2).toString("ascii");
			if (tail !== "" && tail !== "\r\n") {
				throw new BridgeAttachmentError(
					400,
					"invalid_multipart_ending",
					false,
					undefined,
					"Invalid multipart ending",
				);
			}
			if (!file) {
				throw new BridgeAttachmentError(
					400,
					"attachment_required",
					false,
					undefined,
					"Attachment is required",
				);
			}
			validateBridgeAttachment(file.name, file.data);
			return file;
		}
		if (marker !== "\r\n") {
			throw new BridgeAttachmentError(
				400,
				"invalid_multipart_delimiter",
				false,
				undefined,
				"Invalid multipart delimiter",
			);
		}
		offset += 2;
	}

	throw new BridgeAttachmentError(
		400,
		"incomplete_multipart_body",
		false,
		undefined,
		"Incomplete multipart body",
	);
}

/**
 * Normalize legacy `audio/mp4` with `.mp4` filename to `video/mp4` when serving.
 */
export function normalizeServedMime(mime: string, name: string): string {
	if (mime.toLowerCase() === "audio/mp4" && name.toLowerCase().endsWith(".mp4")) {
		return "video/mp4";
	}
	return mime;
}

export function shouldServeInline(mime: string, name: string): boolean {
	const effective = normalizeServedMime(mime, name).toLowerCase();
	return effective.startsWith("image/") || effective.startsWith("video/");
}

function encodeRfc5987ValueChars(str: string): string {
	return encodeURIComponent(str).replace(
		/['()*]/g,
		(c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`,
	);
}

/**
 * Build RFC-safe Content-Disposition header:
 * - `inline` for `image/*` and `video/*` (including legacy `audio/mp4` + `.mp4`)
 * - `attachment; filename="..."` with sanitized ASCII fallback (+ RFC 5987 filename* when non-ASCII)
 */
export function formatContentDisposition(mime: string, name: string): string {
	if (shouldServeInline(mime, name)) {
		return "inline";
	}
	const sanitizedAscii =
		name
			// biome-ignore lint/suspicious/noControlCharactersInRegex: strip control chars from header
			.replace(/["\\\r\n\x00-\x1f\x7f]/g, "_")
			.replace(/[^\x20-\x7e]/g, "_")
			.trim() || "attachment";
	const hasNonAscii = /[^\x20-\x7e]/.test(name);
	if (hasNonAscii) {
		return `attachment; filename="${sanitizedAscii}"; filename*=UTF-8''${encodeRfc5987ValueChars(name)}`;
	}
	return `attachment; filename="${sanitizedAscii}"`;
}

/**
 * Parse a single HTTP `Range: bytes=...` header against `totalSize`.
 * Rejects multi-range, malformed, or out-of-bounds ranges with HTTP 416.
 */
export function parseSingleByteRange(
	rangeHeader: string,
	totalSize: number,
): ByteRange {
	const rangeError = (): BridgeAttachmentError =>
		new BridgeAttachmentError(
			416,
			"range_not_satisfiable",
			false,
			{ totalSize },
			"Requested range not satisfiable",
		);

	if (totalSize <= 0) throw rangeError();
	const trimmed = rangeHeader.trim();
	const match = /^bytes=(\d*)-(\d*)$/i.exec(trimmed);
	if (!match) throw rangeError();

	const [, rawStart, rawEnd] = match;
	if (rawStart === "" && rawEnd === "") throw rangeError();

	if (rawStart === "") {
		// Suffix byte range: bytes=-<suffixLength>
		const suffixLength = Number(rawEnd);
		if (!Number.isSafeInteger(suffixLength) || suffixLength <= 0) {
			throw rangeError();
		}
		const start = Math.max(0, totalSize - suffixLength);
		return { start, end: totalSize - 1 };
	}

	const start = Number(rawStart);
	if (!Number.isSafeInteger(start) || start < 0 || start >= totalSize) {
		throw rangeError();
	}

	if (rawEnd === "") {
		return { start, end: totalSize - 1 };
	}

	const parsedEnd = Number(rawEnd);
	if (!Number.isSafeInteger(parsedEnd) || parsedEnd < start) {
		throw rangeError();
	}
	const end = Math.min(parsedEnd, totalSize - 1);
	return { start, end };
}
