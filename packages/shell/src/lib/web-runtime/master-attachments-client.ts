/**
 * Master Bridge Multimodal Attachments Client (Slice M2).
 *
 * Speaks Slice M1's `/v1/attachments` contract over `MasterBridgeRpcTransport`
 * (works transparently over PC HTTP and Mobile WSS Relay). Performs fail-closed
 * client-side pre-validation (25 MiB limit, allow-listed extensions, path
 * traversal & dangerous double-extension blocking) before sending bytes.
 */

import { Logger } from "../logger";
import { MAX_WSS_RPC_PAYLOAD_BYTES } from "../wss-relay-transport";
import { MobileLoopbackBlockedError } from "./local-bridge-client";
import type {
	MasterBridgeRpcRequest,
	MasterBridgeRpcResponse,
	MasterBridgeRpcTransport,
} from "./master-bridge-sync";

/** Single-file attachment upload limit over direct HTTP: 25 MiB (matches Slice M1 contract). */
export const MAX_ATTACHMENT_BYTES = 25 * 1024 * 1024;

/**
 * Single-file attachment upload limit over Mobile WSS Relay.
 * Reserves 64 KiB for multipart/form-data headers and RPC framing inside
 * `MAX_WSS_RPC_PAYLOAD_BYTES` (16 MiB).
 */
export const MAX_WSS_RELAY_ATTACHMENT_BYTES =
	MAX_WSS_RPC_PAYLOAD_BYTES - 64 * 1024;

export type AttachmentTransportMode = "http" | "relay";

export const ALLOWED_IMAGE_EXTENSIONS = [
	"png",
	"jpg",
	"jpeg",
	"webp",
	"gif",
] as const;

export const ALLOWED_VIDEO_EXTENSIONS = ["mp4"] as const;

export const ALLOWED_AUDIO_EXTENSIONS = [
	"mp3",
	"wav",
	"ogg",
	"m4a",
	"webm",
] as const;

export const ALLOWED_DOCUMENT_EXTENSIONS = [
	"pdf",
	"txt",
	"md",
	"csv",
	"json",
	"zip",
	"xlsx",
	"xls",
	"docx",
	"doc",
	"pptx",
	"ppt",
	"hwpx",
	"hwp",
] as const;

export const ALLOWED_ATTACHMENT_EXTENSIONS: ReadonlySet<string> = new Set([
	...ALLOWED_IMAGE_EXTENSIONS,
	...ALLOWED_VIDEO_EXTENSIONS,
	...ALLOWED_AUDIO_EXTENSIONS,
	...ALLOWED_DOCUMENT_EXTENSIONS,
]);

/**
 * Dangerous executable/script/active-content extensions blocked both as the
 * final extension AND as any inner segment of a double extension
 * (e.g. `payload.exe.png`, `script.sh.txt`, `xss.html.pdf`).
 */
export const DANGEROUS_ATTACHMENT_EXTENSIONS: ReadonlySet<string> = new Set([
	"exe",
	"bat",
	"cmd",
	"com",
	"msi",
	"scr",
	"pif",
	"sh",
	"bash",
	"zsh",
	"ps1",
	"psm1",
	"vbs",
	"vbe",
	"js",
	"mjs",
	"cjs",
	"jsx",
	"ts",
	"tsx",
	"html",
	"htm",
	"xhtml",
	"svg",
	"hta",
	"jar",
	"app",
	"dmg",
	"pkg",
	"deb",
	"rpm",
	"apk",
	"dll",
	"so",
	"dylib",
	"php",
	"py",
	"rb",
	"pl",
	"docm",
	"xlsm",
	"pptm",
]);

const IMAGE_EXT_SET: ReadonlySet<string> = new Set(ALLOWED_IMAGE_EXTENSIONS);
const VIDEO_EXT_SET: ReadonlySet<string> = new Set(ALLOWED_VIDEO_EXTENSIONS);
const AUDIO_EXT_SET: ReadonlySet<string> = new Set(ALLOWED_AUDIO_EXTENSIONS);

const EXT_TO_MIME: Readonly<Record<string, string>> = {
	png: "image/png",
	jpg: "image/jpeg",
	jpeg: "image/jpeg",
	webp: "image/webp",
	gif: "image/gif",
	mp4: "video/mp4",
	webm: "audio/webm",
	mp3: "audio/mpeg",
	wav: "audio/wav",
	ogg: "audio/ogg",
	m4a: "audio/mp4",
	pdf: "application/pdf",
	txt: "text/plain",
	md: "text/markdown",
	csv: "text/csv",
	json: "application/json",
	zip: "application/zip",
	xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
	xls: "application/vnd.ms-excel",
	docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
	doc: "application/msword",
	pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
	ppt: "application/vnd.ms-powerpoint",
	hwpx: "application/hwp+zip",
	hwp: "application/x-hwp",
};

export type AttachmentKind = "image" | "video" | "audio" | "file";

export type MasterAttachmentErrorCode =
	| "invalid_filename"
	| "empty_file"
	| "file_too_large"
	| "dangerous_extension"
	| "unsupported_extension"
	| "invalid_attachment_id"
	| "device_revoked"
	| "master_lease_expired"
	| "stale_master_epoch"
	| "transport_error"
	| "http_error";

export class MasterAttachmentError extends Error {
	readonly code: MasterAttachmentErrorCode;
	readonly status?: number;
	readonly retryable: boolean;
	readonly details?: Record<string, unknown>;

	constructor(
		code: MasterAttachmentErrorCode,
		message: string,
		opts?: {
			status?: number;
			retryable?: boolean;
			details?: Record<string, unknown>;
			cause?: unknown;
		},
	) {
		super(message);
		this.name = "MasterAttachmentError";
		this.code = code;
		this.status = opts?.status;
		this.retryable = opts?.retryable === true;
		this.details = opts?.details;
		if (opts?.cause !== undefined) {
			(this as { cause?: unknown }).cause = opts.cause;
		}
	}
}

export interface MasterAttachmentMeta {
	id: string;
	name: string;
	mime: string;
	size: number;
	sha256: string;
	kind: AttachmentKind;
	createdAt: string;
	url: string;
}

export interface UploadAttachmentInput {
	name: string;
	bytes: Uint8Array | ArrayBuffer;
	masterEpoch?: number;
	mime?: string;
	transportMode?: AttachmentTransportMode;
	maxBytes?: number;
	signal?: AbortSignal;
}

export interface DeleteAttachmentResult {
	ok: boolean;
	id: string;
	deleted: boolean;
}

export type AttachmentValidationResult =
	| {
			ok: true;
			name: string;
			extension: string;
			kind: AttachmentKind;
			inferredMime: string;
			size: number;
	  }
	| {
			ok: false;
			code:
				| "invalid_filename"
				| "empty_file"
				| "file_too_large"
				| "dangerous_extension"
				| "unsupported_extension";
			reason: string;
	  };

export interface MasterAttachmentsClientOptions {
	transport: MasterBridgeRpcTransport;
	/** Optional HTTP base URL (e.g. "http://127.0.0.1:3940") for absolute download URLs. */
	baseUrl?: string;
	/** Transport mode for payload ceiling enforcement ("http" = 25 MiB, "relay" = ~16 MiB). */
	transportMode?: AttachmentTransportMode;
	/** Optional per-file byte limit override (clamped to transport ceiling). */
	maxBytes?: number;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
	return value !== null && typeof value === "object" && !Array.isArray(value);
}

function toUint8Array(input: Uint8Array | ArrayBuffer): Uint8Array {
	return input instanceof Uint8Array ? input : new Uint8Array(input);
}

function randomBoundarySuffix(): string {
	const cryptoObj = globalThis.crypto;
	if (cryptoObj && typeof cryptoObj.getRandomValues === "function") {
		const rand = new Uint8Array(12);
		cryptoObj.getRandomValues(rand);
		let hex = "";
		for (let i = 0; i < rand.length; i++) {
			hex += rand[i].toString(16).padStart(2, "0");
		}
		return hex;
	}
	return Math.random().toString(16).slice(2) + Date.now().toString(16);
}

function containsBytes(haystack: Uint8Array, needle: Uint8Array): boolean {
	if (needle.byteLength === 0 || needle.byteLength > haystack.byteLength) {
		return false;
	}
	const first = needle[0];
	const limit = haystack.byteLength - needle.byteLength;
	for (let i = 0; i <= limit; i++) {
		if (haystack[i] !== first) continue;
		let matched = true;
		for (let j = 1; j < needle.byteLength; j++) {
			if (haystack[i + j] !== needle[j]) {
				matched = false;
				break;
			}
		}
		if (matched) return true;
	}
	return false;
}

function createUniqueBoundary(
	payload: Uint8Array,
	encoder: TextEncoder,
): string {
	for (let attempt = 0; attempt < 16; attempt++) {
		const candidate = `----NaiaAttachmentBoundary${randomBoundarySuffix()}`;
		const candidateBytes = encoder.encode(candidate);
		if (!containsBytes(payload, candidateBytes)) {
			return candidate;
		}
	}
	throw new MasterAttachmentError(
		"transport_error",
		"Failed to generate a non-colliding multipart boundary.",
	);
}

function buildMultipartAttachmentBody(input: {
	filename: string;
	bytes: Uint8Array;
	contentType?: string;
}): { boundary: string; contentTypeHeader: string; body: Uint8Array } {
	const encoder = new TextEncoder();
	const boundary = createUniqueBoundary(input.bytes, encoder);
	const safeFilename = input.filename.replace(/["\r\n]/g, "_");
	const partContentType =
		input.contentType &&
		input.contentType.trim() &&
		!hasControlChars(input.contentType)
			? input.contentType.trim()
			: "application/octet-stream";

	const headerBytes = encoder.encode(
		`--${boundary}\r\n` +
			`Content-Disposition: form-data; name="file"; filename="${safeFilename}"\r\n` +
			`Content-Type: ${partContentType}\r\n` +
			`\r\n`,
	);
	const trailerBytes = encoder.encode(`\r\n--${boundary}--\r\n`);

	const body = new Uint8Array(
		headerBytes.byteLength + input.bytes.byteLength + trailerBytes.byteLength,
	);
	body.set(headerBytes, 0);
	body.set(input.bytes, headerBytes.byteLength);
	body.set(trailerBytes, headerBytes.byteLength + input.bytes.byteLength);

	return {
		boundary,
		contentTypeHeader: `multipart/form-data; boundary=${boundary}`,
		body,
	};
}

function buildMasterEpochHeaders(masterEpoch?: number): Record<string, string> {
	if (
		typeof masterEpoch === "number" &&
		Number.isSafeInteger(masterEpoch) &&
		masterEpoch >= 0
	) {
		return { "x-master-epoch": String(masterEpoch) };
	}
	return {};
}

function hasControlChars(value: string): boolean {
	for (let i = 0; i < value.length; i++) {
		const code = value.charCodeAt(i);
		if (code <= 0x1f || code === 0x7f) return true;
	}
	return false;
}

function validateAttachmentId(rawId: string): string {
	const id = (rawId ?? "").trim();
	if (
		!id ||
		id.includes("..") ||
		id.includes("/") ||
		id.includes("\\") ||
		id.includes("?") ||
		id.includes("#") ||
		hasControlChars(id)
	) {
		throw new MasterAttachmentError(
			"invalid_attachment_id",
			`Invalid attachment ID: '${rawId}'`,
		);
	}
	return id;
}

/**
 * Classifies an attachment as `"image" | "video" | "audio" | "file"` from a
 * MIME type (e.g. `"image/png"`, `"video/mp4"`, `"audio/webm"`), bare
 * extension (e.g. `".webp"`, `"mp4"`, `".webm"`), or filename (e.g. `"voice.webm"`).
 */
export function classifyAttachmentKind(mimeOrExt: string): AttachmentKind {
	const raw = (mimeOrExt ?? "").trim().toLowerCase();
	if (!raw) return "file";

	// MIME type path (strip optional parameters like "; charset=utf-8")
	if (raw.includes("/")) {
		const mime = raw.split(";")[0]?.trim() ?? "";
		if (mime.startsWith("image/")) return "image";
		if (mime.startsWith("video/")) return "video";
		if (mime.startsWith("audio/")) return "audio";
		return "file";
	}

	// Filename or bare extension path
	const lastDot = raw.lastIndexOf(".");
	const ext = lastDot >= 0 ? raw.slice(lastDot + 1) : raw;
	if (IMAGE_EXT_SET.has(ext)) return "image";
	if (VIDEO_EXT_SET.has(ext)) return "video";
	if (AUDIO_EXT_SET.has(ext)) return "audio";
	return "file";
}

/**
 * Fail-closed client-side pre-validation before uploading an attachment.
 * Checks filename safety, dangerous double-extensions, extension whitelist,
 * non-empty payload, and the transport-appropriate size limit (25 MiB HTTP /
 * ~16 MiB WSS relay).
 */
export function validateAttachmentForUpload(input: {
	name: string;
	bytes: Uint8Array | ArrayBuffer;
	transportMode?: AttachmentTransportMode;
	maxBytes?: number;
}): AttachmentValidationResult {
	const rawName = typeof input.name === "string" ? input.name : "";
	if (hasControlChars(rawName)) {
		return {
			ok: false,
			code: "invalid_filename",
			reason: "Attachment filename contains unsafe control characters.",
		};
	}

	const name = rawName.trim();
	if (
		!name ||
		name.length > 255 ||
		name === "." ||
		name === ".." ||
		name.startsWith(".") ||
		name.endsWith(".") ||
		name.includes("..") ||
		name.includes("/") ||
		name.includes("\\") ||
		name.includes(":") ||
		name.includes("%")
	) {
		return {
			ok: false,
			code: "invalid_filename",
			reason:
				name.length > 255
					? "Attachment filename exceeds 255 characters."
					: "Attachment filename is empty or contains unsafe path characters.",
		};
	}

	const segments = name.split(".");
	if (segments.length < 2) {
		return {
			ok: false,
			code: "unsupported_extension",
			reason: "Attachment filename must include a valid file extension.",
		};
	}

	const finalExt = (segments[segments.length - 1] ?? "").toLowerCase();
	if (!finalExt) {
		return {
			ok: false,
			code: "invalid_filename",
			reason: "Attachment filename must not end with a dot.",
		};
	}

	// Inspect all dot-separated extension segments after the base name to block
	// executable/script/macro double-extensions like `report.exe.png` or `a.docm.pdf`.
	for (let i = 1; i < segments.length; i++) {
		const seg = (segments[i] ?? "").toLowerCase();
		if (DANGEROUS_ATTACHMENT_EXTENSIONS.has(seg)) {
			return {
				ok: false,
				code: "dangerous_extension",
				reason: `Attachment filename contains a blocked executable/script extension (.${seg}).`,
			};
		}
	}

	if (!ALLOWED_ATTACHMENT_EXTENSIONS.has(finalExt)) {
		return {
			ok: false,
			code: "unsupported_extension",
			reason: `File extension '.${finalExt}' is not allowed for Master Bridge attachments.`,
		};
	}

	const bytes = toUint8Array(input.bytes);
	if (bytes.byteLength <= 0) {
		return {
			ok: false,
			code: "empty_file",
			reason: "Attachment payload cannot be empty.",
		};
	}

	const transportLimit =
		input.transportMode === "relay"
			? MAX_WSS_RELAY_ATTACHMENT_BYTES
			: MAX_ATTACHMENT_BYTES;
	const effectiveMaxBytes =
		typeof input.maxBytes === "number" &&
		Number.isFinite(input.maxBytes) &&
		input.maxBytes > 0
			? Math.min(transportLimit, Math.floor(input.maxBytes))
			: transportLimit;

	if (bytes.byteLength > effectiveMaxBytes) {
		const limitLabel =
			input.transportMode === "relay"
				? `${effectiveMaxBytes} bytes (WSS relay ceiling)`
				: `${effectiveMaxBytes} bytes (25 MiB)`;
		return {
			ok: false,
			code: "file_too_large",
			reason: `Attachment exceeds maximum size of ${limitLabel}.`,
		};
	}

	const inferredMime = EXT_TO_MIME[finalExt] ?? "application/octet-stream";
	return {
		ok: true,
		name,
		extension: finalExt,
		kind: classifyAttachmentKind(finalExt),
		inferredMime,
		size: bytes.byteLength,
	};
}

function extractErrorFields(body: unknown): {
	error?: string;
	message?: string;
} {
	if (!isPlainObject(body)) return {};
	return {
		error: typeof body.error === "string" ? body.error : undefined,
		message: typeof body.message === "string" ? body.message : undefined,
	};
}

function normalizeAttachmentMeta(
	raw: Record<string, unknown>,
	fallbackUrlForId: (id: string) => string,
): MasterAttachmentMeta | null {
	const id = typeof raw.id === "string" ? raw.id.trim() : "";
	const name = typeof raw.name === "string" ? raw.name.trim() : "";
	if (!id || !name) return null;

	const mime =
		typeof raw.mime === "string" && raw.mime.trim()
			? raw.mime.trim()
			: "application/octet-stream";
	const size =
		typeof raw.size === "number" && Number.isFinite(raw.size) && raw.size >= 0
			? raw.size
			: 0;
	const sha256 = typeof raw.sha256 === "string" ? raw.sha256 : "";
	const createdAt = typeof raw.createdAt === "string" ? raw.createdAt : "";
	const rawKind = typeof raw.kind === "string" ? raw.kind : "";
	const kind: AttachmentKind =
		rawKind === "image" ||
		rawKind === "video" ||
		rawKind === "audio" ||
		rawKind === "file"
			? rawKind
			: classifyAttachmentKind(mime !== "application/octet-stream" ? mime : name);
	const url =
		typeof raw.url === "string" && raw.url.trim().startsWith("/v1/attachments/")
			? raw.url.trim()
			: fallbackUrlForId(id);

	return { id, name, mime, size, sha256, kind, createdAt, url };
}

export class MasterAttachmentsClient {
	private readonly transport: MasterBridgeRpcTransport;
	private readonly baseUrl: string | null;
	private readonly transportMode: AttachmentTransportMode;
	private readonly maxBytes?: number;

	constructor(options: MasterAttachmentsClientOptions) {
		this.transport = options.transport;
		const trimmedBase = options.baseUrl?.trim().replace(/\/+$/, "") ?? "";
		this.baseUrl = trimmedBase.length > 0 ? trimmedBase : null;
		this.transportMode = options.transportMode ?? "http";
		this.maxBytes = options.maxBytes;
	}

	/**
	 * Builds the attachment download/inline-preview URL (`GET /v1/attachments/:id`).
	 */
	getAttachmentDownloadUrl(id: string): string {
		const safeId = validateAttachmentId(id);
		const relativePath = `/v1/attachments/${encodeURIComponent(safeId)}`;
		return this.baseUrl ? `${this.baseUrl}${relativePath}` : relativePath;
	}

	/**
	 * Pre-validates and uploads a multimodal attachment to `POST /v1/attachments`
	 * as binary `multipart/form-data` (`Uint8Array`), sending `x-master-epoch`
	 * via HTTP header when provided.
	 */
	async uploadAttachment(
		input: UploadAttachmentInput,
	): Promise<MasterAttachmentMeta> {
		const effectiveTransportMode = input.transportMode ?? this.transportMode;
		const effectiveMaxBytes = input.maxBytes ?? this.maxBytes;
		const validation = validateAttachmentForUpload({
			name: input.name,
			bytes: input.bytes,
			transportMode: effectiveTransportMode,
			maxBytes: effectiveMaxBytes,
		});
		if (!validation.ok) {
			Logger.debug("master-attachments", "uploadAttachment pre-validation blocked", {
				code: validation.code,
			});
			throw new MasterAttachmentError(validation.code, validation.reason, {
				status: 400,
				retryable: false,
			});
		}

		const bytes = toUint8Array(input.bytes);
		const multipart = buildMultipartAttachmentBody({
			filename: validation.name,
			bytes,
			contentType: input.mime,
		});

		if (
			effectiveTransportMode === "relay" &&
			multipart.body.byteLength > MAX_WSS_RPC_PAYLOAD_BYTES
		) {
			throw new MasterAttachmentError(
				"file_too_large",
				`Encoded multipart payload (${multipart.body.byteLength} bytes) exceeds WSS relay limit (${MAX_WSS_RPC_PAYLOAD_BYTES} bytes).`,
				{ status: 413, retryable: false },
			);
		}

		const headers: Record<string, string> = {
			"content-type": multipart.contentTypeHeader,
			...buildMasterEpochHeaders(input.masterEpoch),
		};

		Logger.debug("master-attachments", "uploadAttachment start", {
			kind: validation.kind,
			size: validation.size,
			transportMode: effectiveTransportMode,
			hasMasterEpoch: "x-master-epoch" in headers,
		});

		const res = await this.executeRequest({
			method: "POST",
			path: "/v1/attachments",
			headers,
			body: multipart.body,
			signal: input.signal,
		});

		this.throwOnErrorResponse(res, "Attachment upload failed");

		const raw = isPlainObject(res.body) ? res.body : {};
		const record = isPlainObject(raw.attachment) ? raw.attachment : raw;
		const meta = normalizeAttachmentMeta(record, (id) =>
			this.getAttachmentDownloadUrl(id),
		);
		if (!meta) {
			throw new MasterAttachmentError(
				"http_error",
				"Master Bridge returned malformed attachment metadata",
				{ status: res.status },
			);
		}
		return meta;
	}

	/**
	 * Lists attachments stored on the Master Bridge (`GET /v1/attachments`).
	 */
	async listAttachments(opts?: {
		signal?: AbortSignal;
	}): Promise<MasterAttachmentMeta[]> {
		Logger.debug("master-attachments", "listAttachments start");
		const res = await this.executeRequest({
			method: "GET",
			path: "/v1/attachments",
			signal: opts?.signal,
		});

		this.throwOnErrorResponse(res, "Failed to list attachments");

		const raw = isPlainObject(res.body) ? res.body : {};
		const list = Array.isArray(raw.attachments)
			? raw.attachments
			: Array.isArray(res.body)
				? res.body
				: [];

		const out: MasterAttachmentMeta[] = [];
		for (const item of list) {
			if (!isPlainObject(item)) continue;
			const meta = normalizeAttachmentMeta(item, (id) =>
				this.getAttachmentDownloadUrl(id),
			);
			if (meta) out.push(meta);
		}
		return out;
	}

	/**
	 * Deletes an attachment from the Master Bridge (`DELETE /v1/attachments/:id`),
	 * sending `x-master-epoch` via HTTP header when provided.
	 */
	async deleteAttachment(
		id: string,
		opts?: { masterEpoch?: number; signal?: AbortSignal },
	): Promise<DeleteAttachmentResult> {
		const safeId = validateAttachmentId(id);
		const epochHeaders = buildMasterEpochHeaders(opts?.masterEpoch);

		Logger.debug("master-attachments", "deleteAttachment start", {
			id: safeId,
			hasMasterEpoch: "x-master-epoch" in epochHeaders,
		});

		const res = await this.executeRequest({
			method: "DELETE",
			path: `/v1/attachments/${encodeURIComponent(safeId)}`,
			...(Object.keys(epochHeaders).length > 0 ? { headers: epochHeaders } : {}),
			signal: opts?.signal,
		});

		this.throwOnErrorResponse(res, `Failed to delete attachment ${safeId}`);

		const raw = isPlainObject(res.body) ? res.body : {};
		return {
			ok: raw.ok !== false,
			id: typeof raw.id === "string" && raw.id.trim() ? raw.id.trim() : safeId,
			deleted: raw.deleted !== false,
		};
	}

	private async executeRequest(
		req: MasterBridgeRpcRequest,
	): Promise<MasterBridgeRpcResponse> {
		try {
			return await this.transport.request(req);
		} catch (err) {
			if (
				err instanceof MasterAttachmentError ||
				err instanceof MobileLoopbackBlockedError
			) {
				throw err;
			}
			throw new MasterAttachmentError(
				"transport_error",
				err instanceof Error ? err.message : String(err),
				{ retryable: true, cause: err },
			);
		}
	}

	private throwOnErrorResponse(
		res: MasterBridgeRpcResponse,
		fallbackMessage: string,
	): void {
		const raw = isPlainObject(res.body) ? res.body : {};
		const { error, message } = extractErrorFields(raw);

		if (res.status === 403 || error === "device_revoked") {
			throw new MasterAttachmentError(
				"device_revoked",
				message ?? "This device pairing has been revoked. Please re-pair.",
				{ status: 403, retryable: false, details: raw },
			);
		}
		if (res.status === 503 || error === "master_lease_expired") {
			throw new MasterAttachmentError(
				"master_lease_expired",
				message ?? "Master Bridge lease expired (fenced); retry once re-elected.",
				{ status: 503, retryable: true, details: raw },
			);
		}
		if (res.status === 409 && error === "stale_master_epoch") {
			throw new MasterAttachmentError(
				"stale_master_epoch",
				message ?? "Master Bridge epoch is stale; refresh state before retrying.",
				{ status: 409, retryable: true, details: raw },
			);
		}
		if (
			res.status === 413 ||
			error === "file_too_large" ||
			error === "attachment_too_large" ||
			error === "attachment_quota_exceeded"
		) {
			throw new MasterAttachmentError(
				"file_too_large",
				message ?? "Attachment exceeds Master Bridge size or quota limit.",
				{ status: res.status || 413, retryable: false, details: raw },
			);
		}
		if (res.status < 200 || res.status >= 300) {
			throw new MasterAttachmentError(
				"http_error",
				message ?? error ?? `${fallbackMessage} (HTTP ${res.status})`,
				{ status: res.status, retryable: res.status >= 500, details: raw },
			);
		}
	}
}
