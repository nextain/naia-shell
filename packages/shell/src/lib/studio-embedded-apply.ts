import { isSafeThemeVoiceRef } from "./character-theme";
import { loadConfig, saveConfig } from "./config";
import {
	type StudioNvaApplyEnvironment,
	type StudioNvaApplyRequest,
	isStudioNvaApplyRequest,
} from "./studio-nva-apply-request";
import { WEB_ADK_OPFS_DIR, webAdkOpfsPath } from "./web-runtime/web-adk-path";
import { isWebMode } from "./web-runtime/web-assets";
import { WEB_SETTINGS_ASSETS_CHANGED_EVENT } from "./web-runtime/web-nva-archive";

export const STUDIO_EMBEDDED_APPLY_NVA_EVENT = "naia-studio:apply-nva";
export const STUDIO_EMBEDDED_EXPORT_NAIA_EVENT = "naia-studio:export-naia";
export const STUDIO_EMBEDDED_EXPORT_NCT_EVENT = "naia-studio:export-nct";
export const STUDIO_EMBEDDED_DESKTOP_APPLY_EVENT =
	"naia-studio-embedded-apply-request";

export const MAX_WEB_STUDIO_NVA_BYTES = 200 * 1024 * 1024;
export const MAX_LOCAL_STUDIO_NVA_BYTES = 400 * 1024 * 1024;

const ALLOWED_STUDIO_HTTPS_ORIGINS = new Set([
	"https://www.naia.land",
	"https://dev.naia.land",
	"https://naia.land",
]);

const ALLOWED_STUDIO_DOWNLOAD_HOSTS = new Set([
	"www.naia.land",
	"dev.naia.land",
	"naia.land",
	"api.naia.land",
	"api-dev.naia.land",
	"studio.naia.land",
	"cdn.naia.land",
]);

const SAFE_ID_RE = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/;
const LOCALE_RE = /^[a-z]{2,3}(?:-[A-Za-z0-9]{2,8})?$/;

export type StudioApplyRuntime = "web" | "desktop";

export interface StudioEmbeddedApplyNvaMessage {
	type: typeof STUDIO_EMBEDDED_APPLY_NVA_EVENT;
	avatarId: string;
	requestId: string;
	environment: StudioNvaApplyEnvironment;
	downloadUrl?: string;
	displayName?: string;
	sizeBytes?: number;
}

export interface StudioEmbeddedExportNctMessage {
	type:
		| typeof STUDIO_EMBEDDED_EXPORT_NAIA_EVENT
		| typeof STUDIO_EMBEDDED_EXPORT_NCT_EVENT;
	bundleId: string;
	avatarId?: string;
	downloadUrl?: string;
	displayName?: string;
	sizeBytes?: number;
}

export type StudioEmbeddedMessage =
	| StudioEmbeddedApplyNvaMessage
	| StudioEmbeddedExportNctMessage;

export type StudioNvaDownloadUrlValidation =
	| { ok: true; url: URL; maxBytes: number }
	| { ok: false; reason: string };

export interface StudioEmbeddedApplyDeps {
	isWeb?: boolean;
	fetchImpl?: typeof fetch;
	enqueueDesktopRequest?: (request: StudioNvaApplyRequest) => void;
	writeOpfsNva?: (fileName: string, bytes: Uint8Array) => Promise<void>;
	bindWebAvatar?: (modelName: string) => Promise<void>;
	maxWebBytes?: number;
}

export type StudioEmbeddedApplyResult =
	| {
			ok: true;
			runtime: "desktop";
			request: StudioNvaApplyRequest;
	  }
	| {
			ok: true;
			runtime: "web";
			opfsPath: string;
			modelName: string;
			byteLength: number;
	  }
	| {
			ok: false;
			runtime: StudioApplyRuntime;
			error: string;
	  };

function isLoopbackHost(hostname: string): boolean {
	return hostname === "localhost" || hostname === "127.0.0.1";
}

function isSafeIdentifier(value: unknown): value is string {
	return (
		typeof value === "string" && SAFE_ID_RE.test(value) && !value.includes("..")
	);
}

/**
 * Verify that `origin` is an explicitly allowed Naia Studio origin:
 * production (`https://www.naia.land`), development (`https://dev.naia.land`),
 * apex (`https://naia.land`), or a local HTTP development loopback origin.
 */
export function isAllowedStudioOrigin(origin: string): boolean {
	if (typeof origin !== "string" || !origin || origin === "null") {
		return false;
	}
	let parsed: URL;
	try {
		parsed = new URL(origin);
	} catch {
		return false;
	}
	if (parsed.origin !== origin) return false;
	if (parsed.username || parsed.password) return false;
	if (ALLOWED_STUDIO_HTTPS_ORIGINS.has(parsed.origin)) {
		return true;
	}
	if (parsed.protocol === "http:" && isLoopbackHost(parsed.hostname)) {
		return true;
	}
	return false;
}

export function resolveStudioEnvironmentFromOrigin(
	origin: string,
): StudioNvaApplyEnvironment {
	try {
		const parsed = new URL(origin);
		if (
			parsed.hostname === "dev.naia.land" ||
			isLoopbackHost(parsed.hostname)
		) {
			return "development";
		}
	} catch {
		// fall through to production default
	}
	return "production";
}

export function resolveStudioEmbedUrl(options?: {
	environment?: StudioNvaApplyEnvironment;
	locale?: string;
	baseOrigin?: string;
}): string {
	const environment = options?.environment ?? "production";
	const defaultOrigin =
		environment === "development"
			? "https://dev.naia.land"
			: "https://www.naia.land";
	const origin =
		options?.baseOrigin && isAllowedStudioOrigin(options.baseOrigin)
			? options.baseOrigin
			: defaultOrigin;
	const rawLocale = options?.locale?.trim() ?? "ko";
	const locale = LOCALE_RE.test(rawLocale) ? rawLocale : "ko";
	return `${origin}/${locale}/studio?embed=shell`;
}

function hasPathTraversalAttempt(rawUrl: string, pathname: string): boolean {
	const withoutQuery = rawUrl.split(/[?#]/, 1)[0] ?? "";
	const lowerRaw = withoutQuery.toLowerCase();
	if (
		lowerRaw.includes("\\") ||
		lowerRaw.includes("%5c") ||
		lowerRaw.includes("%00") ||
		rawUrl.includes("\0")
	) {
		return true;
	}
	const authorityEnd = withoutQuery.indexOf("://");
	const pathStart =
		authorityEnd >= 0 ? withoutQuery.indexOf("/", authorityEnd + 3) : -1;
	const rawPath = pathStart >= 0 ? withoutQuery.slice(pathStart) : "";
	const rawSegments = rawPath.split("/");
	for (const seg of rawSegments) {
		if (seg === "..") return true;
		try {
			const decoded = decodeURIComponent(seg);
			if (
				decoded === ".." ||
				decoded.includes("..") ||
				decoded.includes("/") ||
				decoded.includes("\\") ||
				decoded.includes("\0")
			) {
				return true;
			}
		} catch {
			return true;
		}
	}
	const normalizedSegments = pathname.split("/");
	return normalizedSegments.some((seg) => seg === "..");
}

/**
 * Validate a signed `.nva` download URL from Naia Studio:
 * - requires `https:` protocol and an allowlisted Naia domain
 * - rejects credentials, path traversal segments, and encoded separators
 * - enforces runtime size caps (200 MiB web, 400 MiB desktop/local)
 */
export function validateStudioNvaDownloadUrl(
	rawUrl: string,
	options?: { runtime?: StudioApplyRuntime; contentLengthBytes?: number },
): StudioNvaDownloadUrlValidation {
	const runtime = options?.runtime ?? "web";
	const maxBytes =
		runtime === "desktop"
			? MAX_LOCAL_STUDIO_NVA_BYTES
			: MAX_WEB_STUDIO_NVA_BYTES;

	if (typeof rawUrl !== "string" || !rawUrl.trim()) {
		return { ok: false, reason: "missing_download_url" };
	}
	const trimmed = rawUrl.trim();
	let parsed: URL;
	try {
		parsed = new URL(trimmed);
	} catch {
		return { ok: false, reason: "invalid_download_url" };
	}
	if (parsed.protocol !== "https:") {
		return { ok: false, reason: "insecure_protocol" };
	}
	if (parsed.username || parsed.password) {
		return { ok: false, reason: "credentials_not_allowed" };
	}
	if (!ALLOWED_STUDIO_DOWNLOAD_HOSTS.has(parsed.hostname.toLowerCase())) {
		return { ok: false, reason: "untrusted_download_host" };
	}
	if (hasPathTraversalAttempt(trimmed, parsed.pathname)) {
		return { ok: false, reason: "path_traversal_blocked" };
	}
	if (options?.contentLengthBytes !== undefined) {
		if (
			!Number.isFinite(options.contentLengthBytes) ||
			options.contentLengthBytes <= 0
		) {
			return { ok: false, reason: "invalid_content_length" };
		}
		if (options.contentLengthBytes > maxBytes) {
			return { ok: false, reason: "size_limit_exceeded" };
		}
	}
	return { ok: true, url: parsed, maxBytes };
}

/** Verify ZIP local file header magic bytes (`PK\x03\x04`). */
export function hasValidZipHeader(bytes: Uint8Array): boolean {
	return (
		bytes.byteLength >= 4 &&
		bytes[0] === 0x50 &&
		bytes[1] === 0x4b &&
		bytes[2] === 0x03 &&
		bytes[3] === 0x04
	);
}

/**
 * Parse and validate an embedded Studio `postMessage` event.
 * Returns `null` for any untrusted origin, unknown event type, or malformed payload.
 */
export function parseStudioEmbeddedMessage(event: {
	origin: string;
	data: unknown;
}): StudioEmbeddedMessage | null {
	if (!isAllowedStudioOrigin(event.origin)) {
		return null;
	}
	if (
		!event.data ||
		typeof event.data !== "object" ||
		Array.isArray(event.data)
	) {
		return null;
	}
	const raw = event.data as Record<string, unknown>;
	const type = raw.type;

	if (type === STUDIO_EMBEDDED_APPLY_NVA_EVENT) {
		if (!isSafeIdentifier(raw.avatarId)) {
			return null;
		}
		const requestId =
			typeof raw.requestId === "string" && raw.requestId.trim().length > 0
				? raw.requestId.trim().slice(0, 128)
				: `studio-embed-${raw.avatarId}-${Date.now()}`;
		const environment: StudioNvaApplyEnvironment =
			raw.environment === "production" || raw.environment === "development"
				? raw.environment
				: resolveStudioEnvironmentFromOrigin(event.origin);
		const downloadUrl =
			typeof raw.downloadUrl === "string" && raw.downloadUrl.trim().length > 0
				? raw.downloadUrl.trim()
				: undefined;
		const displayName =
			typeof raw.displayName === "string" && raw.displayName.trim().length > 0
				? raw.displayName.trim().slice(0, 120)
				: undefined;
		const sizeBytes =
			typeof raw.sizeBytes === "number" &&
			Number.isFinite(raw.sizeBytes) &&
			raw.sizeBytes > 0
				? raw.sizeBytes
				: undefined;

		return {
			type: STUDIO_EMBEDDED_APPLY_NVA_EVENT,
			avatarId: raw.avatarId,
			requestId,
			environment,
			...(downloadUrl !== undefined ? { downloadUrl } : {}),
			...(displayName !== undefined ? { displayName } : {}),
			...(sizeBytes !== undefined ? { sizeBytes } : {}),
		};
	}

	if (
		type === STUDIO_EMBEDDED_EXPORT_NAIA_EVENT ||
		type === STUDIO_EMBEDDED_EXPORT_NCT_EVENT
	) {
		if (!isSafeIdentifier(raw.bundleId)) {
			return null;
		}
		const avatarId = isSafeIdentifier(raw.avatarId) ? raw.avatarId : undefined;
		const downloadUrl =
			typeof raw.downloadUrl === "string" && raw.downloadUrl.trim().length > 0
				? raw.downloadUrl.trim()
				: undefined;
		const displayName =
			typeof raw.displayName === "string" && raw.displayName.trim().length > 0
				? raw.displayName.trim().slice(0, 120)
				: undefined;
		const sizeBytes =
			typeof raw.sizeBytes === "number" &&
			Number.isFinite(raw.sizeBytes) &&
			raw.sizeBytes > 0
				? raw.sizeBytes
				: undefined;

		return {
			type,
			bundleId: raw.bundleId,
			...(avatarId !== undefined ? { avatarId } : {}),
			...(downloadUrl !== undefined ? { downloadUrl } : {}),
			...(displayName !== undefined ? { displayName } : {}),
			...(sizeBytes !== undefined ? { sizeBytes } : {}),
		};
	}

	return null;
}

export function toDesktopStudioNvaApplyRequest(
	message: StudioEmbeddedApplyNvaMessage,
): StudioNvaApplyRequest {
	const request: StudioNvaApplyRequest = {
		requestId: message.requestId,
		avatarId: message.avatarId,
		environment: message.environment,
	};
	if (!isStudioNvaApplyRequest(request)) {
		throw new Error("invalid_studio_nva_apply_request");
	}
	return request;
}

async function defaultWriteOpfsNva(
	fileName: string,
	bytes: Uint8Array,
): Promise<void> {
	if (
		typeof navigator === "undefined" ||
		typeof navigator.storage?.getDirectory !== "function"
	) {
		throw new Error("opfs_unavailable");
	}
	const originRoot = await navigator.storage.getDirectory();
	let dir = await originRoot.getDirectoryHandle(WEB_ADK_OPFS_DIR, {
		create: true,
	});
	dir = await dir.getDirectoryHandle("naia-settings", { create: true });
	dir = await dir.getDirectoryHandle("nva-files", { create: true });
	const fileHandle = await dir.getFileHandle(fileName, { create: true });
	const writable = await fileHandle.createWritable();
	try {
		await writable.write(bytes as BufferSource);
	} finally {
		await writable.close();
	}
}

async function defaultBindWebAvatar(modelName: string): Promise<void> {
	const existing = loadConfig();
	saveConfig({
		provider: existing?.provider ?? "webllm",
		model: existing?.model ?? "",
		apiKey: existing?.apiKey ?? "",
		...(existing ?? {}),
		avatarProvider: "naia-video-avatar",
		nvaModel: modelName,
	});
	if (typeof window !== "undefined") {
		window.dispatchEvent(new Event(WEB_SETTINGS_ASSETS_CHANGED_EVENT));
		window.dispatchEvent(new CustomEvent("naia-config-changed"));
	}
}

/**
 * Runtime-branched `.nva` apply bridge:
 * - Desktop (`!isWeb`): normalizes to `StudioNvaApplyRequest` and enqueues directly
 *   for `StudioNvaApplyHost` without going through a deep link.
 * - Web (`isWeb`): validates signed URL + size cap, downloads bytes, verifies ZIP
 *   header, writes to OPFS (`naia-adk/naia-settings/nva-files/<avatarId>.nva`),
 *   and binds the avatar to the web player.
 */
export async function dispatchStudioEmbeddedApply(
	message: StudioEmbeddedApplyNvaMessage,
	deps?: StudioEmbeddedApplyDeps,
): Promise<StudioEmbeddedApplyResult> {
	const isWeb = deps?.isWeb ?? isWebMode();

	if (!isWeb) {
		if (message.downloadUrl) {
			const validation = validateStudioNvaDownloadUrl(message.downloadUrl, {
				runtime: "desktop",
				contentLengthBytes: message.sizeBytes,
			});
			if (!validation.ok) {
				return { ok: false, runtime: "desktop", error: validation.reason };
			}
		}
		const request = toDesktopStudioNvaApplyRequest(message);
		if (deps?.enqueueDesktopRequest) {
			deps.enqueueDesktopRequest(request);
		} else if (typeof window !== "undefined") {
			window.dispatchEvent(
				new CustomEvent<StudioNvaApplyRequest>(
					STUDIO_EMBEDDED_DESKTOP_APPLY_EVENT,
					{ detail: request },
				),
			);
		}
		return { ok: true, runtime: "desktop", request };
	}

	if (!message.downloadUrl) {
		return { ok: false, runtime: "web", error: "missing_download_url" };
	}
	const validation = validateStudioNvaDownloadUrl(message.downloadUrl, {
		runtime: "web",
		contentLengthBytes: message.sizeBytes,
	});
	if (!validation.ok) {
		return { ok: false, runtime: "web", error: validation.reason };
	}

	const fetchFn = deps?.fetchImpl ?? ((input, init) => fetch(input, init));
	let response: Response;
	try {
		response = await fetchFn(validation.url.toString(), {
			credentials: "omit",
		});
	} catch (error) {
		return {
			ok: false,
			runtime: "web",
			error: error instanceof Error ? error.message : "download_failed",
		};
	}

	if (!response.ok) {
		return {
			ok: false,
			runtime: "web",
			error: `download_http_${response.status}`,
		};
	}

	if (response.url) {
		const finalUrlCheck = validateStudioNvaDownloadUrl(response.url, {
			runtime: "web",
		});
		if (!finalUrlCheck.ok) {
			return { ok: false, runtime: "web", error: finalUrlCheck.reason };
		}
	}

	const maxWebBytes =
		typeof deps?.maxWebBytes === "number" &&
		Number.isFinite(deps.maxWebBytes) &&
		deps.maxWebBytes > 0
			? Math.min(deps.maxWebBytes, MAX_WEB_STUDIO_NVA_BYTES)
			: MAX_WEB_STUDIO_NVA_BYTES;

	const contentLengthHeader = response.headers?.get?.("content-length");
	if (contentLengthHeader) {
		const declaredSize = Number(contentLengthHeader);
		if (
			!Number.isFinite(declaredSize) ||
			declaredSize <= 0 ||
			declaredSize > maxWebBytes
		) {
			return { ok: false, runtime: "web", error: "size_limit_exceeded" };
		}
	}

	let bytes: Uint8Array;
	try {
		if (response.body && typeof response.body.getReader === "function") {
			const reader = response.body.getReader();
			const chunks: Uint8Array[] = [];
			let totalBytes = 0;
			try {
				while (true) {
					const { done, value } = await reader.read();
					if (done) break;
					if (!value || value.byteLength === 0) continue;
					totalBytes += value.byteLength;
					if (totalBytes > maxWebBytes) {
						await reader.cancel().catch(() => {});
						return {
							ok: false,
							runtime: "web",
							error: "size_limit_exceeded",
						};
					}
					chunks.push(value);
				}
			} finally {
				reader.releaseLock();
			}
			bytes = new Uint8Array(totalBytes);
			let offset = 0;
			for (const chunk of chunks) {
				bytes.set(chunk, offset);
				offset += chunk.byteLength;
			}
		} else {
			bytes = new Uint8Array(await response.arrayBuffer());
		}
	} catch (error) {
		return {
			ok: false,
			runtime: "web",
			error: error instanceof Error ? error.message : "download_read_failed",
		};
	}

	if (bytes.byteLength === 0 || bytes.byteLength > maxWebBytes) {
		return { ok: false, runtime: "web", error: "size_limit_exceeded" };
	}
	if (!hasValidZipHeader(bytes)) {
		return { ok: false, runtime: "web", error: "invalid_zip_header" };
	}

	const fileName = message.avatarId.toLowerCase().endsWith(".nva")
		? message.avatarId
		: `${message.avatarId}.nva`;
	const opfsPath = webAdkOpfsPath(`naia-settings/nva-files/${fileName}`);

	try {
		const writer = deps?.writeOpfsNva ?? defaultWriteOpfsNva;
		await writer(fileName, bytes);
		const binder = deps?.bindWebAvatar ?? defaultBindWebAvatar;
		await binder(fileName);
	} catch (error) {
		return {
			ok: false,
			runtime: "web",
			error: error instanceof Error ? error.message : "opfs_apply_failed",
		};
	}

	return {
		ok: true,
		runtime: "web",
		opfsPath,
		modelName: fileName,
		byteLength: bytes.byteLength,
	};
}

export interface StudioEmbeddedNctApplyResult {
	ok: boolean;
	runtime: "web";
	themeId?: string;
	modelName?: string;
	backgroundFiles?: string[];
	voiceRef?: string;
	voiceRefDurationSec?: number;
	byteLength?: number;
	error?: string;
}

export interface StudioEmbeddedNctApplyDeps {
	fetchFn?: typeof fetch;
	writeOpfsNva?: (fileName: string, bytes: Uint8Array) => Promise<void>;
	writeOpfsBackground?: (fileName: string, bytes: Uint8Array) => Promise<void>;
	writeOpfsVoiceRef?: (fileName: string, bytes: Uint8Array) => Promise<string>;
	bindWebAvatar?: (modelName: string) => Promise<void>;
	applyWebTheme?: (payload: {
		themeId: string;
		name: string;
		nvaModel: string;
		backgroundVideo?: string;
		backgrounds?: Array<{
			id: string;
			label: string;
			file: string;
			cue?: string;
		}>;
		voiceRef?: string;
		voiceRefDurationSec?: number;
	}) => Promise<void>;
	maxWebBytes?: number;
}

async function defaultWriteOpfsVoiceRef(
	fileName: string,
	bytes: Uint8Array,
): Promise<string> {
	const { writeVoiceRefToOpfs } = await import(
		"./web-runtime/web-studio-handoff"
	);
	return writeVoiceRefToOpfs(fileName, bytes);
}

const VOICE_REF_EXT_RE = /\.(wav|mp3|ogg|flac|m4a)$/i;

/**
 * Theme-scoped reference voice filename (`<theme-id>__voice-ref.<ext>`),
 * mirroring `web-studio-handoff.ts` remote cache naming. Returns null when
 * the source filename or theme id cannot be made safe.
 */
export function scopedVoiceRefFilename(
	themeId: string,
	sourceFilename: string,
): string | null {
	const ext = sourceFilename.split(".").pop()?.toLowerCase() ?? "";
	if (!ext || !VOICE_REF_EXT_RE.test(`.${ext}`)) return null;
	const safeTheme = themeId
		.replace(/[^a-zA-Z0-9_-]+/g, "_")
		.replace(/^_+|_+$/g, "")
		.slice(0, 48);
	if (!safeTheme) return null;
	const leaf = sourceFilename.split(/[\\/]/).pop() ?? sourceFilename;
	if (!leaf || leaf.includes("..")) return null;
	if (leaf.startsWith(`${safeTheme}__`)) {
		return isSafeThemeVoiceRef(leaf) ? leaf : null;
	}
	const scoped = `${safeTheme}__voice-ref.${ext}`;
	return isSafeThemeVoiceRef(scoped) ? scoped : null;
}

async function defaultWriteOpfsBackground(
	fileName: string,
	bytes: Uint8Array,
): Promise<void> {
	if (
		typeof navigator === "undefined" ||
		typeof navigator.storage?.getDirectory !== "function"
	) {
		throw new Error("opfs_unavailable");
	}
	const root = await navigator.storage.getDirectory();
	const adkDir = await root.getDirectoryHandle("naia-adk", { create: true });
	const settingsDir = await adkDir.getDirectoryHandle("naia-settings", {
		create: true,
	});
	const bgDir = await settingsDir.getDirectoryHandle("background", {
		create: true,
	});
	const fileHandle = await bgDir.getFileHandle(fileName, { create: true });
	const writable = await fileHandle.createWritable();
	const copy = new Uint8Array(bytes.byteLength);
	copy.set(bytes);
	try {
		await writable.write(copy);
		await writable.close();
	} catch (error) {
		await writable.abort?.().catch(() => {});
		throw error;
	}
}

/**
 * Download, unpack, isolate OPFS background filenames (`<themeId>__<file>`),
 * and apply a `.nct` (Naia Character Theme) ZIP bundle in web runtime.
 * Dynamically imports `./nct-bundle` to keep the main entry bundle within budget.
 */
export async function dispatchStudioEmbeddedApplyNct(
	message: StudioEmbeddedExportNctMessage,
	deps?: StudioEmbeddedNctApplyDeps,
): Promise<StudioEmbeddedNctApplyResult> {
	if (!message.downloadUrl) {
		return { ok: false, runtime: "web", error: "missing_download_url" };
	}
	const urlCheck = validateStudioNvaDownloadUrl(message.downloadUrl, {
		runtime: "web",
	});
	if (!urlCheck.ok) {
		return { ok: false, runtime: "web", error: urlCheck.reason };
	}

	const fetchFn = deps?.fetchFn ?? fetch;
	let response: Response;
	try {
		response = await fetchFn(urlCheck.url, {
			method: "GET",
			credentials: "omit",
			redirect: "follow",
		});
	} catch (error) {
		return {
			ok: false,
			runtime: "web",
			error: error instanceof Error ? error.message : "download_failed",
		};
	}
	if (!response.ok) {
		return {
			ok: false,
			runtime: "web",
			error: `download_http_${response.status}`,
		};
	}

	const bytes = new Uint8Array(await response.arrayBuffer());
	const maxBytes = deps?.maxWebBytes ?? 250 * 1024 * 1024;
	if (bytes.byteLength === 0 || bytes.byteLength > maxBytes) {
		return { ok: false, runtime: "web", error: "size_limit_exceeded" };
	}
	if (!hasValidZipHeader(bytes)) {
		return { ok: false, runtime: "web", error: "invalid_zip_header" };
	}

	const { parseNctArchive, scopedNctBackgroundFilename } = await import(
		"./nct-bundle"
	);
	let parsed: ReturnType<typeof parseNctArchive>;
	try {
		parsed = parseNctArchive(bytes);
	} catch (nctError) {
		// Fall back to `.naia` manifest.json bundles (portal `naia-package.ts`
		// contract) and normalize them to the `.nct` parsed shape.
		try {
			const { parseNaiaZipBundle, mapNaiaManifestToShellTheme } =
				await import("@naia/character-player");
			const bundle = parseNaiaZipBundle(bytes);
			const mapped = mapNaiaManifestToShellTheme(bundle.manifest, {
				nvaFilename: bundle.nvaFilename,
			});
			parsed = {
				theme: {
					...mapped.theme,
					nvaModel: mapped.theme.nvaModel,
				},
				...(bundle.nvaBytes.byteLength > 0
					? {
							nva: {
								filename: bundle.nvaFilename,
								modelName: mapped.theme.nvaModel,
								bytes: bundle.nvaBytes,
							},
						}
					: {}),
				backgrounds: bundle.backgrounds.map((bg) => ({
					id: bg.id,
					label: bg.label,
					...(bg.cue ? { cue: bg.cue } : {}),
					filename: bg.file,
					mediaType: bg.mediaType,
					bytes: bg.bytes,
				})),
				...(bundle.voiceRef
					? {
							voiceRef: {
								filename: bundle.voiceRef.filename,
								bytes: bundle.voiceRef.bytes,
								...(bundle.voiceRef.durationSec !== undefined
									? { durationSec: bundle.voiceRef.durationSec }
									: {}),
							},
						}
					: {}),
			};
		} catch {
			return {
				ok: false,
				runtime: "web",
				error:
					nctError instanceof Error ? nctError.message : "nct_parse_failed",
			};
		}
	}

	const nvaWriter = deps?.writeOpfsNva ?? defaultWriteOpfsNva;
	const bgWriter = deps?.writeOpfsBackground ?? defaultWriteOpfsBackground;
	const binder = deps?.bindWebAvatar ?? defaultBindWebAvatar;

	try {
		let boundModel = parsed.theme.nvaModel;
		if (parsed.nva) {
			await nvaWriter(parsed.nva.filename, parsed.nva.bytes);
			await binder(parsed.nva.filename);
			boundModel = parsed.nva.filename;
		}

		const writtenBgFiles: string[] = [];
		const scopedScenes = [];
		for (const bg of parsed.backgrounds) {
			const scopedName = scopedNctBackgroundFilename(
				parsed.theme.id,
				bg.filename,
			);
			await bgWriter(scopedName, bg.bytes);
			writtenBgFiles.push(scopedName);
			scopedScenes.push({
				id: bg.id,
				label: bg.label,
				file: scopedName,
				...(bg.cue ? { cue: bg.cue } : {}),
			});
		}

		const defaultScopedBg = parsed.theme.backgroundVideo
			? scopedNctBackgroundFilename(
					parsed.theme.id,
					parsed.theme.backgroundVideo,
				)
			: writtenBgFiles[0];

		let appliedVoiceRef: string | undefined;
		let appliedVoiceRefDurationSec: number | undefined;
		if (parsed.voiceRef) {
			const scopedVoiceFile = scopedVoiceRefFilename(
				parsed.theme.id,
				parsed.voiceRef.filename,
			);
			if (scopedVoiceFile) {
				const voiceWriter = deps?.writeOpfsVoiceRef ?? defaultWriteOpfsVoiceRef;
				appliedVoiceRef = await voiceWriter(
					scopedVoiceFile,
					parsed.voiceRef.bytes,
				);
				appliedVoiceRefDurationSec = parsed.voiceRef.durationSec;
			}
		}

		if (deps?.applyWebTheme) {
			await deps.applyWebTheme({
				themeId: parsed.theme.id,
				name: parsed.theme.name,
				nvaModel: boundModel,
				...(defaultScopedBg ? { backgroundVideo: defaultScopedBg } : {}),
				...(scopedScenes.length > 0 ? { backgrounds: scopedScenes } : {}),
				...(appliedVoiceRef ? { voiceRef: appliedVoiceRef } : {}),
				...(appliedVoiceRefDurationSec !== undefined
					? { voiceRefDurationSec: appliedVoiceRefDurationSec }
					: {}),
			});
		}

		return {
			ok: true,
			runtime: "web",
			themeId: parsed.theme.id,
			modelName: boundModel,
			backgroundFiles: writtenBgFiles,
			...(appliedVoiceRef ? { voiceRef: appliedVoiceRef } : {}),
			...(appliedVoiceRefDurationSec !== undefined
				? { voiceRefDurationSec: appliedVoiceRefDurationSec }
				: {}),
			byteLength: bytes.byteLength,
		};
	} catch (error) {
		return {
			ok: false,
			runtime: "web",
			error: error instanceof Error ? error.message : "nct_apply_failed",
		};
	}
}
