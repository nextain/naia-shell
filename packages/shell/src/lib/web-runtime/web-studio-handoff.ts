import {
	type NormalizedCharacterCard,
	parseCharacterCardBytes,
	parseCharacterCardJsonText,
} from "../../apps/charcard/card-parser";
import { useAppStore } from "../../stores/app";
import { useAvatarStore } from "../../stores/avatar";
import { useChatStore } from "../../stores/chat";
import { writeNaiaConfig } from "../adk-store";
import { NEXTAIN_DEFAULT_MODEL } from "../llm/model-defaults";
import {
	CARD_LIBRARY_MAX_BYTES,
	CARD_PERSONA_CARD_ID_KEY,
	CARD_PERSONA_KEY,
	type CharacterTheme,
	type CharacterThemeBackground,
	type CharacterThemeMode,
	type SavedCharacterCard,
	characterCardPatch,
	encodeUtf8Base64,
	isBundledWebBackgroundFilename,
	isSafeThemeBackgroundRef,
	mergeCharacterCard,
	readCharacterLibrary,
	readCharacterThemes,
} from "../character-theme";
import {
	applyCardToConfig,
	withoutPersonaOverwrite,
} from "../effective-persona";
import { type AppConfig, loadConfig, saveConfig } from "../config";
import { getLocale } from "../i18n";
import { Logger } from "../logger";
import { MAX_NCT_VOICE_REF_BYTES } from "../nct-bundle";
import { patchUiPreferences } from "../ui-preferences";
import { WEB_ADK_PATH } from "./web-adk-path";
import { WEB_LLM_MODEL_ID } from "./webllm-model";
import { WEB_NVA_ASSETS } from "./web-assets";
import { WEB_SETTINGS_ASSETS_CHANGED_EVENT } from "./web-nva-archive";
import {
	importWebSettingsAsset,
	isWebSettingsAssetImportSupported,
} from "./web-settings-assets";

export const STUDIO_PENDING_CHARACTER_STORAGE_KEY =
	"naia-web-pending-character-card";

const STUDIO_CANONICAL_NVA_ALIASES: Readonly<Record<string, string>> = {
	naia: "naia",
	"naia-original": "naia",
	"naia-anime": "naia",
	"av-def-naia": "naia",
	"av-def-naia-original": "naia",
	"av-def-naia-anime": "naia",
	jina: "jina",
	"av-def-jina": "jina",
	"jina-original": "jina",
	"av-def-jina-original": "jina",
	"jina-anime": "jina-anime",
	"av-def-jina-anime": "jina-anime",
	minho: "minho",
	"av-def-minho": "minho",
	"minho-original": "minho",
	"av-def-minho-original": "minho",
	"minho-anime": "minho-anime",
	"av-def-minho-anime": "minho-anime",
};

function isLoopbackHost(hostname: string): boolean {
	return hostname === "localhost" || hostname === "127.0.0.1";
}

function isLoopbackOrigin(origin: string | undefined): boolean {
	if (!origin) return false;
	try {
		return isLoopbackHost(new URL(origin).hostname);
	} catch {
		return false;
	}
}

function isTrustedCharacterHandoffUrl(
	rawUrl: string,
	shellOrigin?: string,
): URL | null {
	if (
		!rawUrl ||
		rawUrl.includes("\\") ||
		/[\x00-\x1f\x7f]/.test(rawUrl)
	) {
		return null;
	}
	try {
		const base =
			shellOrigin ||
			(typeof window !== "undefined"
				? window.location.origin
				: "https://dev.naia.land");
		const parsed = new URL(rawUrl, base);
		if (parsed.username || parsed.password) return null;
		if (/(%2f|%5c|\.\.)/i.test(parsed.pathname)) return null;
		const allowLoopback = isLoopbackOrigin(base);
		const isLoopback = isLoopbackHost(parsed.hostname);
		if (parsed.protocol !== "https:" && !(parsed.protocol === "http:" && isLoopback && allowLoopback)) {
			return null;
		}
		if (shellOrigin && parsed.origin === shellOrigin) return parsed;
		if (
			parsed.hostname === "naia.land" ||
			parsed.hostname.endsWith(".naia.land") ||
			(isLoopback && allowLoopback)
		) {
			return parsed;
		}
		return null;
	} catch {
		return null;
	}
}

const MAX_REMOTE_CARD_BYTES = 5 * 1024 * 1024;

async function readBoundedResponseBytes(
	res: Response,
	maxBytes: number,
): Promise<Uint8Array<ArrayBuffer> | null> {
	const rawLen = res.headers?.get?.("content-length");
	if (rawLen) {
		const declared = Number(rawLen);
		if (Number.isFinite(declared) && declared > maxBytes) {
			return null;
		}
	}
	if (res.body && typeof res.body.getReader === "function") {
		const reader = res.body.getReader();
		const chunks: Uint8Array[] = [];
		let total = 0;
		try {
			while (true) {
				const { done, value } = await reader.read();
				if (done) break;
				if (!value) continue;
				total += value.byteLength;
				if (total > maxBytes) {
					await reader.cancel().catch(() => {});
					return null;
				}
				chunks.push(value);
			}
		} finally {
			reader.releaseLock();
		}
		const merged = new Uint8Array(total);
		let offset = 0;
		for (const chunk of chunks) {
			merged.set(chunk, offset);
			offset += chunk.byteLength;
		}
		return merged;
	}
	const bytes = new Uint8Array(await res.arrayBuffer());
	return bytes.byteLength <= maxBytes ? bytes : null;
}

export function decodeBase64UrlToBytes(input: string): Uint8Array | null {
	const trimmed = input.trim();
	if (!trimmed) return null;
	const standard = trimmed.replace(/-/g, "+").replace(/_/g, "/");
	const padLen = (4 - (standard.length % 4)) % 4;
	const padded = standard + "=".repeat(padLen);
	try {
		const binary = atob(padded);
		const bytes = new Uint8Array(binary.length);
		for (let i = 0; i < binary.length; i++) {
			bytes[i] = binary.charCodeAt(i);
		}
		return bytes;
	} catch {
		return null;
	}
}

function bytesToBase64(bytes: Uint8Array): string {
	let binary = "";
	for (let i = 0; i < bytes.length; i++) {
		binary += String.fromCharCode(bytes[i]);
	}
	return btoa(binary);
}

function safeCardIdFromName(name: string): string {
	const slug = name
		.toLowerCase()
		.replace(/[^a-z0-9_-]+/g, "-")
		.replace(/^-+|-+$/g, "")
		.slice(0, 48);
	const suffix = Math.random().toString(36).slice(2, 8);
	return `studio-${slug || "card"}-${suffix}`;
}

function shortHash8(input: string): string {
	let hash = 0x811c9dc5;
	for (let i = 0; i < input.length; i++) {
		hash ^= input.charCodeAt(i);
		hash = Math.imul(hash, 0x01000193);
	}
	return (hash >>> 0).toString(16).padStart(8, "0");
}

/**
 * Same-origin Studio file downloads (`/api/studio/.../download`) must carry
 * `?inline=1` so the response streams inline instead of bouncing to external
 * storage (302 → CORS failure or untrusted-redirect rejection).
 */
export function ensureStudioDownloadInlineParam(url: URL): URL {
	if (!/\/api\/studio\//i.test(url.pathname)) return url;
	if (!/\/download(?:\/|$)/i.test(url.pathname)) return url;
	if (url.searchParams.has("inline")) return url;
	const next = new URL(url.toString());
	next.searchParams.set("inline", "1");
	return next;
}

/**
 * Deterministic OPFS filename prefix for one Studio theme. A safe ASCII
 * theme id is kept verbatim; anything else (e.g. a Korean card name, which
 * would collapse to bare `"studio"` and collide) becomes `studio-<hash8>`
 * derived from the card name + remote asset URL.
 */
export function studioThemePrefix(hint: {
	themeId?: string;
	assetId?: string;
	nvaUrl?: string;
}, cardName: string): string {
	const safeThemeId = hint.themeId
		? sanitizeSafeIdentifier(hint.themeId, 36)
		: undefined;
	if (safeThemeId) return safeThemeId;
	return `studio-${shortHash8(`${cardName}|${hint.nvaUrl ?? ""}|${hint.assetId ?? ""}`)}`;
}

export interface StudioHandoffBackground {
	id: string;
	label: string;
	url?: string;
	bundled?: boolean;
	mediaType?: "image" | "video";
	isDefault?: boolean;
	cue?: string;
}

export type StudioApplyMode = "add_slot" | "replace";

export interface StudioCardAvatarHint {
	nvaModel?: string;
	nvaUrl?: string;
	ttsVoice?: string;
	/** 스튜디오가 보냈지만 셸 음성 합성이 못 쓰는 목소리(예: user-voice:). */
	unsupportedVoice?: string;
	voiceRefUrl?: string;
	backgroundVideo?: string;
	backgrounds?: StudioHandoffBackground[];
	applyMode?: StudioApplyMode;
	themeId?: string;
	assetId?: string;
	showcaseId?: string;
	mode?: CharacterThemeMode;
}

/**
 * 스튜디오 목소리 이름을 게이트웨이 /v1/audio/speech 가 받는 형태로 맞춘다.
 * - Dragon/Azure·Google 이름(ko-KR-…)과 naia-voice:… 는 그대로.
 * - 맨 카탈로그 이름(cc0-ko-female-01 등)은 naia-voice: 를 붙인다 — 게이트웨이는
 *   이 머리말이 있어야 나이아 목소리로 보내고, 없으면 Google 목소리로 처리한다.
 * - user-voice:… 는 스튜디오 작업에서만 쓰여 동기 합성 경로가 받지 않으므로 undefined.
 */
export function normalizeStudioVoiceId(raw: string): string | undefined {
	const voice = raw.trim();
	if (!voice) return undefined;
	if (/^user-voice:/i.test(voice)) return undefined;
	if (/^naia-voice:[^\s]+$/.test(voice)) return voice;
	if (/^[a-z]{2,3}-[A-Z]{2,4}-/.test(voice)) return voice;
	if (/^[A-Za-z0-9][A-Za-z0-9_.-]*$/.test(voice)) return `naia-voice:${voice}`;
	return undefined;
}

function sanitizeSafeIdentifier(raw: unknown, maxLen = 64): string | undefined {
	if (typeof raw !== "string") return undefined;
	const trimmed = raw.trim();
	if (!trimmed) return undefined;
	const safe = trimmed.replace(/[^a-zA-Z0-9_-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, maxLen);
	return safe || undefined;
}

export function extractStudioCardExtensions(
	card: NormalizedCharacterCard,
	shellOrigin?: string,
): StudioCardAvatarHint {
	const raw = card.rawJson ?? {};
	const data =
		typeof raw.data === "object" && raw.data !== null
			? (raw.data as Record<string, unknown>)
			: raw;
	const extensions =
		typeof data.extensions === "object" && data.extensions !== null
			? (data.extensions as Record<string, unknown>)
			: {};
	const studio =
		typeof extensions.naia_studio === "object" &&
		extensions.naia_studio !== null
			? (extensions.naia_studio as Record<string, unknown>)
			: {};

	const hint: StudioCardAvatarHint = {};

	const rawApplyMode = studio.apply_mode ?? studio.applyMode;
	if (rawApplyMode === "add_slot" || rawApplyMode === "replace") {
		hint.applyMode = rawApplyMode;
	}
	const themeId = sanitizeSafeIdentifier(studio.theme_id ?? studio.themeId, 100);
	if (themeId) hint.themeId = themeId;
	const showcaseId = sanitizeSafeIdentifier(
		studio.showcase_id ?? studio.showcaseId,
		100,
	);
	if (showcaseId) hint.showcaseId = showcaseId;
	const assetId = sanitizeSafeIdentifier(
		studio.asset_id ?? studio.assetId,
		100,
	);
	if (assetId) hint.assetId = assetId;
	if (studio.mode === "assistant" || studio.mode === "roleplay") {
		hint.mode = studio.mode;
	}

	const rawNvaUrl = studio.nva_url ?? studio.nvaUrl;
	if (typeof rawNvaUrl === "string" && rawNvaUrl.trim()) {
		const trustedNva = isTrustedCharacterHandoffUrl(rawNvaUrl.trim(), shellOrigin);
		if (trustedNva) {
			hint.nvaUrl = trustedNva.toString();
		}
	}

	const nvaCandidates = [
		studio.nva_url,
		studio.nvaUrl,
		studio.avatar_url,
		studio.avatarUrl,
		studio.nva_model,
		studio.nvaModel,
		studio.canonical_key,
		studio.canonicalKey,
		studio.avatar_id,
		studio.avatarId,
		extensions.nvaModel,
	];
	for (const candidate of nvaCandidates) {
		if (typeof candidate !== "string" || !candidate.trim()) continue;
		const val = candidate.trim();
		const alias = STUDIO_CANONICAL_NVA_ALIASES[val.toLowerCase()];
		if (alias) {
			hint.nvaModel = alias;
			break;
		}
		if ((WEB_NVA_ASSETS as readonly string[]).includes(val)) {
			hint.nvaModel = val;
			break;
		}
		if (
			val.startsWith("/nva/") ||
			val.startsWith("/api/nva-preview/") ||
			/^https:\/\/([a-z0-9-]+\.)?naia\.land\//i.test(val)
		) {
			hint.nvaModel = val.replace(/\/manifest\.json$/i, "").replace(/\/+$/, "");
			break;
		}
	}

	const rawVoiceRefUrl = studio.voice_ref_url ?? studio.voiceRefUrl;
	if (typeof rawVoiceRefUrl === "string" && rawVoiceRefUrl.trim()) {
		const trustedVoiceRef = isTrustedCharacterHandoffUrl(
			rawVoiceRefUrl.trim(),
			shellOrigin,
		);
		if (trustedVoiceRef) {
			hint.voiceRefUrl = trustedVoiceRef.toString();
		}
	}

	const voiceCandidates = [
		studio.tts_voice,
		studio.ttsVoice,
		studio.voice_id,
		studio.voiceId,
		extensions.ttsVoice,
	];
	for (const v of voiceCandidates) {
		if (typeof v !== "string" || v.trim().length === 0) continue;
		const voice = normalizeStudioVoiceId(v);
		if (voice) hint.ttsVoice = voice;
		else if (!hint.voiceRefUrl) hint.unsupportedVoice = v.trim();
		break;
	}

	const bgCandidates = [
		studio.background_video,
		studio.backgroundVideo,
		extensions.backgroundVideo,
	];
	for (const b of bgCandidates) {
		if (typeof b === "string" && b.trim().length > 0) {
			hint.backgroundVideo = b.trim();
			break;
		}
	}

	if (Array.isArray(studio.backgrounds)) {
		const parsedBgs: StudioHandoffBackground[] = [];
		for (let i = 0; i < Math.min(studio.backgrounds.length, 20); i++) {
			const item = studio.backgrounds[i];
			if (!item || typeof item !== "object") continue;
			const rec = item as Record<string, unknown>;
			const rawId = typeof rec.id === "string" ? rec.id.trim() : "";
			if (!rawId || rawId.includes("..") || rawId.includes("\\")) continue;
			const label =
				typeof rec.label === "string" && rec.label.trim()
					? rec.label.trim().slice(0, 80)
					: rawId.slice(0, 80);
			const isShellBundled =
				rec.bundled === true && isBundledWebBackgroundFilename(rawId);
			const mediaType =
				rec.mediaType === "video" || rec.mediaType === "image"
					? rec.mediaType
					: undefined;
			const isDefault = rec.isDefault === true;
			const cue =
				typeof rec.cue === "string" && rec.cue.trim()
					? rec.cue.trim().slice(0, 160)
					: undefined;
			let trustedUrl: string | undefined;
			if (!isShellBundled && typeof rec.url === "string" && rec.url.trim()) {
				const parsedUrl = isTrustedCharacterHandoffUrl(rec.url.trim(), shellOrigin);
				if (parsedUrl) trustedUrl = parsedUrl.toString();
			}
			parsedBgs.push({
				id: rawId,
				label,
				...(trustedUrl ? { url: trustedUrl } : {}),
				...(isShellBundled ? { bundled: true } : {}),
				...(mediaType ? { mediaType } : {}),
				...(isDefault ? { isDefault: true } : {}),
				...(cue ? { cue } : {}),
			});
		}
		if (parsedBgs.length > 0) {
			hint.backgrounds = parsedBgs;
			if (!hint.backgroundVideo) {
				const defBg = parsedBgs.find((bg) => bg.isDefault) ?? parsedBgs[0];
				if (defBg?.bundled && isBundledWebBackgroundFilename(defBg.id)) {
					hint.backgroundVideo = defBg.id;
				}
			}
		}
	}

	return hint;
}

const MAX_REMOTE_HANDOFF_BG_BYTES = 50 * 1024 * 1024;
const MAX_REMOTE_HANDOFF_NVA_BYTES = 200 * 1024 * 1024;
const SAFE_NVA_MODEL_RE = /^[a-zA-Z0-9_-]{1,96}(?:\.nva)?$/i;

function guessBackgroundExt(
	url: string,
	mediaType?: "image" | "video",
	contentType?: string | null,
): string {
	const pathLeaf = url.split("?")[0]?.split("/").pop()?.toLowerCase() ?? "";
	const match = pathLeaf.match(/\.(mp4|webm|mov|png|jpe?g|webp|gif|avif)$/);
	if (match) return match[1];
	const ct = (contentType ?? "").split(";")[0]?.trim().toLowerCase();
	switch (ct) {
		case "image/png":
			return "png";
		case "image/jpeg":
			return "jpg";
		case "image/webp":
			return "webp";
		case "image/gif":
			return "gif";
		case "image/avif":
			return "avif";
		case "video/mp4":
			return "mp4";
		case "video/webm":
			return "webm";
		case "video/quicktime":
			return "mov";
		default:
			return mediaType === "video" ? "mp4" : "webp";
	}
}

function guessVoiceRefExt(url: string): string {
	const pathLeaf = url.split("?")[0]?.split("/").pop()?.toLowerCase() ?? "";
	const match = pathLeaf.match(/\.(wav|mp3|ogg|flac|m4a)$/);
	return match ? match[1] : "wav";
}

function makeUniqueSlotId(base: string, existingIds: ReadonlySet<string>): string {
	if (!existingIds.has(base)) return base;
	for (let i = 0; i < 8; i++) {
		const candidate = `${base.slice(0, 88)}-${Math.random().toString(36).slice(2, 8)}`;
		if (!existingIds.has(candidate)) return candidate;
	}
	return `${base.slice(0, 80)}-${Date.now().toString(36)}`;
}

export async function writeVoiceRefToOpfs(
	filename: string,
	bytes: Uint8Array,
): Promise<string> {
	const root = await navigator.storage.getDirectory();
	let dir = await root.getDirectoryHandle("naia-adk", { create: true });
	dir = await dir.getDirectoryHandle("naia-settings", { create: true });
	dir = await dir.getDirectoryHandle("voice-ref", { create: true });
	const handle = await dir.getFileHandle(filename, { create: true });
	const writable = await handle.createWritable();
	try {
		await writable.write(bytes as unknown as BufferSource);
	} finally {
		await writable.close();
	}
	return `${WEB_ADK_PATH}/naia-settings/voice-ref/${filename}`;
}

function enforceCardLibraryBudget(
	cards: SavedCharacterCard[],
	activeCard: SavedCharacterCard,
): SavedCharacterCard[] {
	// Keep activeCard at the end, cap at 30 items
	let list = [...cards.filter((c) => c.id !== activeCard.id), activeCard].slice(-30);
	// Evict oldest non-active entries while total serialized size exceeds CARD_LIBRARY_MAX_BYTES
	while (list.length > 1 && JSON.stringify(list).length > CARD_LIBRARY_MAX_BYTES) {
		list = list.slice(1);
	}
	// If the single active card itself exceeds the budget (e.g. giant PNG base64), fall back to compact JSON base64
	if (JSON.stringify(list).length > CARD_LIBRARY_MAX_BYTES) {
		const compactActive: SavedCharacterCard = {
			...activeCard,
			sourceBase64: encodeUtf8Base64(JSON.stringify(activeCard.rawJson)),
		};
		list = [compactActive];
	}
	return list;
}

async function cacheRemoteStudioAssetsToOpfs(
	hint: StudioCardAvatarHint,
	themePrefix: string,
	fetchFn?: typeof fetch,
	shellOrigin?: string,
): Promise<{
	cachedBackgrounds: Map<string, string>;
	cachedLegacyBackground?: string;
	cachedNvaModel?: string;
	cachedVoiceRef?: string;
	nvaCacheFailed: boolean;
}> {
	const cachedBackgrounds = new Map<string, string>();
	if (!fetchFn || !isWebSettingsAssetImportSupported()) {
		return { cachedBackgrounds, nvaCacheFailed: !!hint.nvaUrl };
	}
	const effectiveShellOrigin =
		shellOrigin ||
		(typeof window !== "undefined" ? window.location.origin : undefined);

	const usedBgNames = new Set<string>();
	if (hint.backgrounds?.length) {
		for (let i = 0; i < hint.backgrounds.length; i++) {
			const bg = hint.backgrounds[i];
			if (bg.bundled || !bg.url) continue;
			const trusted = isTrustedCharacterHandoffUrl(bg.url, effectiveShellOrigin);
			if (!trusted) continue;
			try {
				const inlineBg = ensureStudioDownloadInlineParam(trusted);
				const res = await fetchFn(inlineBg.toString(), {
					credentials:
						trusted.origin === effectiveShellOrigin ? "include" : "omit",
				});
				if (!res.ok) continue;
				if (
					res.url &&
					!isTrustedCharacterHandoffUrl(res.url, effectiveShellOrigin)
				) {
					continue;
				}
				const bytes = await readBoundedResponseBytes(
					res,
					MAX_REMOTE_HANDOFF_BG_BYTES,
				);
				if (!bytes || bytes.byteLength === 0) continue;
				const ext = guessBackgroundExt(
					trusted.pathname,
					bg.mediaType,
					res.headers?.get?.("content-type"),
				);
				const baseSafeId = sanitizeSafeIdentifier(bg.id, 40) ?? `bg_${i + 1}`;
				const uniqueSafeId = usedBgNames.has(baseSafeId)
					? `${baseSafeId}_${i + 1}`
					: baseSafeId;
				usedBgNames.add(uniqueSafeId);
				const filename = `${themePrefix}__${uniqueSafeId}.${ext}`;
				const isVideo =
					bg.mediaType === "video" ||
					ext === "mp4" ||
					ext === "webm" ||
					ext === "mov";
				const mime = isVideo
					? `video/${ext === "mov" ? "quicktime" : ext}`
					: `image/${ext === "jpg" ? "jpeg" : ext}`;
				const file = new File([bytes], filename, { type: mime });
				const opfsPath = await importWebSettingsAsset("background", file);
				cachedBackgrounds.set(bg.id, opfsPath);
			} catch (err) {
				Logger.warn("StudioHandoff", "remote background OPFS cache skipped", {
					id: bg.id,
					error: err instanceof Error ? err.message : String(err),
				});
			}
		}
	}

	// Legacy single remote or same-origin relative `background_video` URL (without backgrounds[])
	let cachedLegacyBackground: string | undefined;
	if (
		!hint.backgrounds?.length &&
		hint.backgroundVideo &&
		(/^https?:\/\//i.test(hint.backgroundVideo) ||
			hint.backgroundVideo.startsWith("/"))
	) {
		const trustedBg = isTrustedCharacterHandoffUrl(
			hint.backgroundVideo,
			effectiveShellOrigin,
		);
		if (trustedBg) {
			try {
				const inlineBg = ensureStudioDownloadInlineParam(trustedBg);
				const res = await fetchFn(inlineBg.toString(), {
					credentials:
						trustedBg.origin === effectiveShellOrigin ? "include" : "omit",
				});
				if (
					res.ok &&
					(!res.url ||
						isTrustedCharacterHandoffUrl(res.url, effectiveShellOrigin))
				) {
					const bytes = await readBoundedResponseBytes(
						res,
						MAX_REMOTE_HANDOFF_BG_BYTES,
					);
					if (bytes && bytes.byteLength > 0) {
						const ext = guessBackgroundExt(
							trustedBg.pathname,
							undefined,
							res.headers?.get?.("content-type"),
						);
						const isVideo = ext === "mp4" || ext === "webm" || ext === "mov";
						const mime = isVideo
							? `video/${ext === "mov" ? "quicktime" : ext}`
							: `image/${ext === "jpg" ? "jpeg" : ext}`;
						const file = new File([bytes], `${themePrefix}__bg.${ext}`, {
							type: mime,
						});
						cachedLegacyBackground = await importWebSettingsAsset(
							"background",
							file,
						);
					}
				}
			} catch (err) {
				Logger.warn("StudioHandoff", "legacy remote background cache skipped", {
					error: err instanceof Error ? err.message : String(err),
				});
			}
		}
	}

	let cachedNvaModel: string | undefined;
	if (hint.nvaUrl) {
		const trustedNva = isTrustedCharacterHandoffUrl(
			hint.nvaUrl,
			effectiveShellOrigin,
		);
		if (trustedNva) {
			try {
				const inlineNva = ensureStudioDownloadInlineParam(trustedNva);
				const res = await fetchFn(inlineNva.toString(), {
					credentials:
						trustedNva.origin === effectiveShellOrigin ? "include" : "omit",
				});
				if (
					res.ok &&
					(!res.url ||
						isTrustedCharacterHandoffUrl(res.url, effectiveShellOrigin))
				) {
					const bytes = await readBoundedResponseBytes(
						res,
						MAX_REMOTE_HANDOFF_NVA_BYTES,
					);
					if (bytes && bytes.byteLength > 0) {
						const nvaFile = new File([bytes], `${themePrefix}.nva`, {
							type: "application/octet-stream",
						});
						const opfsNvaPath = await importWebSettingsAsset(
							"nva-files",
							nvaFile,
						);
						cachedNvaModel = opfsNvaPath.split("/").pop() ?? `${themePrefix}.nva`;
					}
				}
			} catch (err) {
				Logger.warn("StudioHandoff", "remote NVA OPFS cache skipped", {
					error: err instanceof Error ? err.message : String(err),
				});
			}
		}
	}

	let cachedVoiceRef: string | undefined;
	if (hint.voiceRefUrl) {
		const trustedVoice = isTrustedCharacterHandoffUrl(
			hint.voiceRefUrl,
			effectiveShellOrigin,
		);
		if (trustedVoice) {
			try {
				const inlineVoice = ensureStudioDownloadInlineParam(trustedVoice);
				const res = await fetchFn(inlineVoice.toString(), {
					credentials:
						trustedVoice.origin === effectiveShellOrigin ? "include" : "omit",
				});
				if (
					res.ok &&
					(!res.url ||
						isTrustedCharacterHandoffUrl(res.url, effectiveShellOrigin))
				) {
					const bytes = await readBoundedResponseBytes(
						res,
						MAX_NCT_VOICE_REF_BYTES,
					);
					if (bytes && bytes.byteLength > 0) {
						const ext = guessVoiceRefExt(trustedVoice.pathname);
						const filename = `${themePrefix}__voice-ref.${ext}`;
						cachedVoiceRef = await writeVoiceRefToOpfs(filename, bytes);
					}
				}
			} catch (err) {
				Logger.warn("StudioHandoff", "remote voice_ref OPFS cache skipped", {
					error: err instanceof Error ? err.message : String(err),
				});
			}
		}
	}

	// A requested remote `.nva` that never made it into OPFS must surface as a
	// warning — never as a silent stick on the previous character.
	const nvaCacheFailed = !!hint.nvaUrl && !cachedNvaModel;
	return {
		cachedBackgrounds,
		cachedLegacyBackground,
		cachedNvaModel,
		cachedVoiceRef,
		nvaCacheFailed,
	};
}

export interface ApplyStudioCardOptions {
	fetchImpl?: typeof fetch;
	shellOrigin?: string;
}

export interface AppliedStudioCardResult {
	cardId: string;
	name: string;
	greeting: string;
	themeId?: string;
	applyMode?: StudioApplyMode;
	nvaModel?: string;
	avatarProvider?: "vrm" | "naia-video-avatar";
	ttsEnabled?: boolean;
	nvaCacheFailed?: boolean;
}

export interface StudioHandoffLiveState {
	nvaModel?: string;
	avatarProvider?: "vrm" | "naia-video-avatar";
	ttsEnabled: boolean;
}

/**
 * Resolve the live avatar/TTS state a Studio handoff applies on top of the
 * persisted config. Unknown avatar providers never reach the avatar setter
 * and `ttsEnabled` always resolves to a concrete value.
 */
export function resolveStudioHandoffLiveState(
	res: Pick<
		AppliedStudioCardResult,
		"nvaModel" | "avatarProvider" | "ttsEnabled"
	>,
	completedConfig?: Pick<
		AppConfig,
		"nvaModel" | "avatarProvider" | "ttsEnabled"
	> | null,
): StudioHandoffLiveState {
	const nextNvaModel = res.nvaModel ?? completedConfig?.nvaModel;
	const nextProvider = res.avatarProvider ?? completedConfig?.avatarProvider;
	return {
		...(nextNvaModel ? { nvaModel: nextNvaModel } : {}),
		...(nextProvider === "vrm" || nextProvider === "naia-video-avatar"
			? { avatarProvider: nextProvider }
			: {}),
		ttsEnabled: res.ttsEnabled ?? completedConfig?.ttsEnabled ?? true,
	};
}

function appliedStudioResult(applied: AppliedStudioCardResult): {
	themeId?: string;
	applyMode?: StudioApplyMode;
	nvaModel?: string;
	avatarProvider?: "vrm" | "naia-video-avatar";
	ttsEnabled?: boolean;
	nvaCacheFailed?: boolean;
} {
	return {
		...(applied.themeId ? { themeId: applied.themeId } : {}),
		...(applied.applyMode ? { applyMode: applied.applyMode } : {}),
		...(applied.nvaModel ? { nvaModel: applied.nvaModel } : {}),
		...(applied.avatarProvider
			? { avatarProvider: applied.avatarProvider }
			: {}),
		...(applied.ttsEnabled !== undefined
			? { ttsEnabled: applied.ttsEnabled }
			: {}),
		...(applied.nvaCacheFailed ? { nvaCacheFailed: true as const } : {}),
	};
}

export async function applyNormalizedCharacterCardToWebShell(
	card: NormalizedCharacterCard,
	sourceBase64?: string,
	sourceName = "studio-character.json",
	options?: ApplyStudioCardOptions,
): Promise<AppliedStudioCardResult> {
	const existing = loadConfig();
	const locale = getLocale();
	const studioHint = extractStudioCardExtensions(card, options?.shellOrigin);
	const { patch, greeting } = characterCardPatch(
		card,
		existing?.userName,
		locale,
		studioHint.mode === "assistant" ? { stripScenario: true } : undefined,
	);
	const currentLibrary = readCharacterLibrary(
		existing?.uiPreferences?.b2cCardLibrary,
	);
	const existingCardIds = new Set(currentLibrary.map((c) => c.id));
	const isAddSlot = studioHint.applyMode === "add_slot";

	const themePrefix = studioThemePrefix(studioHint, card.name);
	const {
		cachedBackgrounds,
		cachedLegacyBackground,
		cachedNvaModel,
		cachedVoiceRef,
		nvaCacheFailed,
	} = await cacheRemoteStudioAssetsToOpfs(
		studioHint,
		themePrefix,
		options?.fetchImpl,
		options?.shellOrigin,
	);

	// Resolve effective background & theme scenes from cached OPFS or validated bundled filenames
	const resolvedScenes: CharacterThemeBackground[] = [];
	const usedSceneIds = new Set<string>();
	let resolvedDefaultBg = cachedLegacyBackground ?? studioHint.backgroundVideo;
	if (studioHint.backgrounds?.length) {
		for (let i = 0; i < studioHint.backgrounds.length; i++) {
			const bg = studioHint.backgrounds[i];
			const cachedOpfs = cachedBackgrounds.get(bg.id);
			const fileRef =
				cachedOpfs ??
				(bg.bundled && isBundledWebBackgroundFilename(bg.id)
					? bg.id
					: undefined);
			if (!fileRef) continue;
			const baseSceneId =
				sanitizeSafeIdentifier(bg.id, 56) ?? `scene_${i + 1}`;
			const uniqueSceneId = usedSceneIds.has(baseSceneId)
				? `${baseSceneId}_${i + 1}`
				: baseSceneId;
			usedSceneIds.add(uniqueSceneId);
			resolvedScenes.push({
				id: uniqueSceneId,
				label: bg.label,
				file: fileRef,
				...(bg.cue ? { cue: bg.cue } : {}),
			});
			if (bg.isDefault) {
				resolvedDefaultBg = fileRef;
			}
		}
		if (!resolvedDefaultBg && resolvedScenes[0]) {
			resolvedDefaultBg = resolvedScenes[0].file;
		}
	}

	const safeThemeDefaultBg =
		resolvedDefaultBg && isSafeThemeBackgroundRef(resolvedDefaultBg)
			? resolvedDefaultBg
			: undefined;
	const effectiveNvaModel = cachedNvaModel ?? studioHint.nvaModel;
	const effectiveVoiceRef = cachedVoiceRef ?? studioHint.voiceRefUrl;

	// Re-applying the same Studio origin refreshes its slot in place instead
	// of piling up duplicates — regardless of `apply_mode`. Distinct
	// characters or themes still land in their own slots.
	const normalizedCardName = card.name.trim().toLowerCase();
	const sameStudioSlot =
		(studioHint.showcaseId
			? currentLibrary.find((c) => c.showcaseId === studioHint.showcaseId)
			: undefined) ??
		(studioHint.themeId
			? currentLibrary.find((c) => c.themeId === studioHint.themeId)
			: undefined) ??
		(studioHint.assetId
			? currentLibrary.find((c) => c.assetId === studioHint.assetId)
			: undefined) ??
		(studioHint.nvaUrl
			? currentLibrary.find((c) => c.nvaUrl === studioHint.nvaUrl)
			: undefined) ??
		(normalizedCardName
			? currentLibrary.find(
					(c) =>
						typeof c.name === "string" &&
						c.name.trim().toLowerCase() === normalizedCardName,
				)
			: undefined) ??
		(!studioHint.themeId && effectiveNvaModel
			? currentLibrary.find(
					(c) => !c.themeId && c.nvaModel === effectiveNvaModel,
				)
			: undefined);
	const freshCardId = sameStudioSlot
		? sameStudioSlot.id
		: makeUniqueSlotId(safeCardIdFromName(card.name), existingCardIds);

	// Build & append CharacterTheme when apply_mode === "add_slot" or themeId is supplied
	let nextThemes: CharacterTheme[] | undefined;
	let createdThemeId: string | undefined;
	if (isAddSlot || studioHint.themeId) {
		const currentThemes = readCharacterThemes(
			existing?.uiPreferences?.b2cNvaThemes,
		);
		const existingThemeIds = new Set(currentThemes.map((t) => t.id));
		const baseThemeId = studioHint.themeId ?? `studio-theme-${themePrefix}`;
		const themeNvaModel =
			effectiveNvaModel && SAFE_NVA_MODEL_RE.test(effectiveNvaModel)
				? effectiveNvaModel
				: "naia";
		const newThemeName = card.name.slice(0, 80) || "Studio Theme";
		if (sameStudioSlot?.themeId) {
			createdThemeId = sameStudioSlot.themeId;
		} else if (studioHint.themeId) {
			createdThemeId = studioHint.themeId;
		} else if (existingThemeIds.has(baseThemeId)) {
			createdThemeId = baseThemeId;
		} else {
			const sameNameModelTheme = currentThemes.find(
				(t) => t.name === newThemeName && t.nvaModel === themeNvaModel,
			);
			createdThemeId =
				sameNameModelTheme?.id ??
				makeUniqueSlotId(baseThemeId, existingThemeIds);
		}
		const newTheme: CharacterTheme = {
			version: 1,
			id: createdThemeId,
			name: newThemeName,
			nvaModel: themeNvaModel,
			ttsProvider: studioHint.ttsVoice ? "nextain" : existing?.ttsProvider ?? "nextain",
			ttsVoice: studioHint.ttsVoice ?? "",
			...(studioHint.mode ? { mode: studioHint.mode } : {}),
			...(safeThemeDefaultBg ? { backgroundVideo: safeThemeDefaultBg } : {}),
			...(resolvedScenes.length > 0 ? { backgrounds: resolvedScenes } : {}),
			...(effectiveVoiceRef ? { voiceRef: effectiveVoiceRef } : {}),
		};
		const validNewTheme = readCharacterThemes([newTheme])[0];
		if (validNewTheme) {
			const baseThemes = currentThemes
				.filter((t) => t.id !== validNewTheme.id)
				.slice(-29);
			nextThemes = [...baseThemes, validNewTheme];
		} else {
			createdThemeId = undefined;
		}
	}

	const incomingSaved: SavedCharacterCard = {
		version: 1,
		id: freshCardId,
		name: card.name,
		rawJson: card.rawJson,
		greeting,
		sourceName,
		sourceBase64:
			sourceBase64 || encodeUtf8Base64(JSON.stringify(card.rawJson)),
		...(createdThemeId ? { themeId: createdThemeId } : {}),
		...(studioHint.assetId ? { assetId: studioHint.assetId } : {}),
		...(studioHint.nvaUrl ? { nvaUrl: studioHint.nvaUrl } : {}),
		...(studioHint.showcaseId ? { showcaseId: studioHint.showcaseId } : {}),
		...(effectiveNvaModel ? { nvaModel: effectiveNvaModel } : {}),
	};

	// Non-overwriting `apply_mode: "add_slot"`: append a new slot, except a
	// same-origin re-apply refreshes its slot in place. A same-origin match
	// without `add_slot` also refreshes its slot in place instead of piling
	// up a duplicate. Either way all saved characters stay within the
	// 2MB/30-card budget.
	const sameSlotMerged = sameStudioSlot
		? {
				card: incomingSaved,
				cards: currentLibrary.map((c) =>
					c.id === sameStudioSlot.id ? incomingSaved : c,
				),
			}
		: undefined;
	const rawMerged =
		sameSlotMerged ??
		(isAddSlot
			? {
					card: incomingSaved,
					cards: [...currentLibrary, incomingSaved],
				}
			: mergeCharacterCard(currentLibrary, incomingSaved));
	const budgetedCards = enforceCardLibraryBudget(rawMerged.cards, rawMerged.card);
	const merged = {
		card: budgetedCards[budgetedCards.length - 1] ?? rawMerged.card,
		cards: budgetedCards,
	};

	// 스튜디오 카드 적용도 사용자 페르소나 칸을 덮어쓰지 않는다. 카드
	// 역할은 별도 값에 두고, 기존 페르소나 값은 그대로 보존한다.
	// config.json 의 persona·agentName 은 코어·웹 워커가 읽으므로 카드 값을 쓰고,
	// 적용 전 사용자 값은 보존 키에 담는다(applyCardToConfig).
	const appliedCard = applyCardToConfig(
		{
			persona: existing?.persona,
			agentName: existing?.agentName,
			personaDisabled: existing?.personaDisabled,
			uiPreferences: existing?.uiPreferences,
		},
		{
			agentName: patch.agentName,
			uiPreferences: { ...(nextThemes ? { b2cNvaThemes: nextThemes } : {}) },
		},
		patch.persona ? { id: merged.card.id, persona: patch.persona } : null,
	);
	const cardStripped = {
		...withoutPersonaOverwrite(patch),
		persona: appliedCard.persona,
	};
	const nextProvider = existing?.provider || "nextain";
	const nextModel =
		existing?.model ||
		(existing?.provider === "webllm" ? WEB_LLM_MODEL_ID : NEXTAIN_DEFAULT_MODEL);
	const nextConfig: AppConfig = {
		apiKey: existing?.apiKey ?? "",
		...(existing ?? {}),
		...cardStripped,
		provider: nextProvider,
		model: nextModel,
		onboardingComplete: true,
		ttsEnabled: existing?.ttsEnabled ?? true,
		...(effectiveNvaModel
			? {
					avatarProvider: "naia-video-avatar" as const,
					nvaModel: effectiveNvaModel,
				}
			: {}),
		...(studioHint.ttsVoice
			? {
					ttsProvider: "nextain" as const,
					ttsVoice: studioHint.ttsVoice,
				}
			: {}),
		...(effectiveVoiceRef ? { voiceRefUrl: effectiveVoiceRef } : {}),
		...(safeThemeDefaultBg
			? { backgroundVideo: safeThemeDefaultBg }
			: {}),
		uiPreferences: {
			...(appliedCard.uiPreferences ?? {}),
			b2cCardLibrary: merged.cards,
			b2cActiveCardId: merged.card.id,
			[CARD_PERSONA_KEY]: patch.persona,
			[CARD_PERSONA_CARD_ID_KEY]: merged.card.id,
			...(nextThemes ? { b2cNvaThemes: nextThemes } : {}),
		},
	};

	// 캐릭터는 바뀌는데 카드에 쓸 수 있는 목소리가 없으면 앞 캐릭터 목소리를 남기지
	// 않는다 — 기본 목소리(언어·캐릭터 기준)로 돌아간다.
	if (
		!studioHint.ttsVoice &&
		(effectiveNvaModel || studioHint.unsupportedVoice || effectiveVoiceRef)
	) {
		delete nextConfig.ttsVoice;
	}
	if (!effectiveVoiceRef) {
		delete nextConfig.voiceRefUrl;
	}
	if (safeThemeDefaultBg) {
		delete nextConfig.backgroundImage;
	}
	if (studioHint.unsupportedVoice) {
		Logger.warn("StudioHandoff", "studio voice not usable for shell TTS", {
			voice: studioHint.unsupportedVoice,
		});
	}

	saveConfig(nextConfig);
	if (nextConfig.ttsEnabled !== undefined) {
		useAppStore.getState().setTtsEnabled(nextConfig.ttsEnabled);
	}
	if (resolvedScenes.length > 0) {
		const avatarStore = useAvatarStore.getState();
		avatarStore.setSceneBackgrounds(resolvedScenes);
		const activeScene =
			resolvedScenes.find((s) => s.file === safeThemeDefaultBg) ??
			resolvedScenes[0];
		avatarStore.setActiveSceneId(activeScene?.id ?? "");
	}
	const uiPrefPatch: Record<string, unknown> = {
		...(appliedCard.uiPreferences ?? {}),
		b2cCardLibrary: merged.cards,
		b2cActiveCardId: merged.card.id,
		[CARD_PERSONA_KEY]: patch.persona,
		[CARD_PERSONA_CARD_ID_KEY]: merged.card.id,
		...(nextThemes ? { b2cNvaThemes: nextThemes } : {}),
	};
	try {
		await patchUiPreferences(uiPrefPatch);
	} catch (err) {
		Logger.warn("StudioHandoff", "uiPreferences persistence skipped", {
			error: String(err),
		});
	}
	try {
		await writeNaiaConfig(
			(loadConfig() ?? nextConfig) as unknown as Record<string, unknown>,
		);
	} catch (err) {
		Logger.warn("StudioHandoff", "OPFS config write skipped", {
			error: String(err),
		});
	}

	const chat = useChatStore.getState();
	chat.newConversation();
	if (greeting.trim().length > 0) {
		chat.addMessage({
			role: "assistant",
			content: greeting,
		});
	}

	if (typeof window !== "undefined") {
		if (
			cachedBackgrounds.size > 0 ||
			cachedLegacyBackground ||
			cachedNvaModel
		) {
			window.dispatchEvent(new Event(WEB_SETTINGS_ASSETS_CHANGED_EVENT));
		}
		window.dispatchEvent(new CustomEvent("naia-config-changed"));
	}

	return {
		cardId: merged.card.id,
		name: card.name,
		greeting,
		...(createdThemeId ? { themeId: createdThemeId } : {}),
		...(studioHint.applyMode ? { applyMode: studioHint.applyMode } : {}),
		...(effectiveNvaModel
			? {
					nvaModel: effectiveNvaModel,
					avatarProvider: "naia-video-avatar" as const,
				}
			: {}),
		ttsEnabled: nextConfig.ttsEnabled,
		...(nvaCacheFailed ? { nvaCacheFailed: true as const } : {}),
	};
}

export interface ConsumeStudioHandoffOptions {
	fetchImpl?: typeof fetch;
	location?: { pathname: string; search: string; hash: string; origin?: string };
	replaceUrl?: (cleanUrl: string) => void;
}

export interface ConsumeStudioHandoffResult {
	handled: boolean;
	ok: boolean;
	characterName?: string;
	themeId?: string;
	applyMode?: StudioApplyMode;
	nvaModel?: string;
	avatarProvider?: "vrm" | "naia-video-avatar";
	ttsEnabled?: boolean;
	nvaCacheFailed?: boolean;
	error?: string;
}

/**
 * Consume pending character card handoff from Naia Studio (`/ko/studio` -> `/app`):
 * 1) `localStorage["naia-web-pending-character-card"]` (V2/V3 JSON string)
 * 2) URL query `?character=<base64url_or_handoff_url>` or `?applyCard=<...>`
 */
export async function consumePendingStudioCharacterCard(
	opts?: ConsumeStudioHandoffOptions,
): Promise<ConsumeStudioHandoffResult> {
	const fetchFn = opts?.fetchImpl ?? ((input, init) => fetch(input, init));
	const loc =
		opts?.location ??
		(typeof window !== "undefined"
			? {
					pathname: window.location.pathname,
					search: window.location.search,
					hash: window.location.hash,
					origin: window.location.origin,
				}
			: null);

	let pendingJsonText: string | null = null;
	try {
		if (typeof localStorage !== "undefined") {
			pendingJsonText = localStorage.getItem(
				STUDIO_PENDING_CHARACTER_STORAGE_KEY,
			);
			if (pendingJsonText !== null) {
				localStorage.removeItem(STUDIO_PENDING_CHARACTER_STORAGE_KEY);
			}
		}
	} catch {
		pendingJsonText = null;
	}

	let queryParamValue = "";
	if (loc?.search) {
		const params = new URLSearchParams(loc.search);
		const rawParam =
			params.get("character")?.trim() || params.get("applyCard")?.trim() || "";
		if (rawParam) {
			queryParamValue = rawParam;
			params.delete("character");
			params.delete("applyCard");
			const nextSearch = params.toString();
			const cleanUrl = `${loc.pathname}${nextSearch ? `?${nextSearch}` : ""}${loc.hash || ""}`;
			const replace =
				opts?.replaceUrl ??
				((u: string) => {
					if (
						typeof window !== "undefined" &&
						typeof window.history?.replaceState === "function"
					) {
						window.history.replaceState({}, "", u);
					}
				});
			replace(cleanUrl);
		}
	}

	if (!pendingJsonText?.trim() && !queryParamValue) {
		return { handled: false, ok: false };
	}

	// 1. Prefer same-origin localStorage payload written directly by Studio
	if (pendingJsonText?.trim()) {
		const parsed = parseCharacterCardJsonText(pendingJsonText, "json");
		if (parsed.ok) {
			const applied = await applyNormalizedCharacterCardToWebShell(
				parsed.card,
				encodeUtf8Base64(pendingJsonText),
				"studio-handoff.json",
				{ fetchImpl: fetchFn, shellOrigin: loc?.origin },
			);
			return {
				handled: true,
				ok: true,
				characterName: applied.name,
				...appliedStudioResult(applied),
			};
		}
		Logger.warn("StudioHandoff", "localStorage card parse failed; trying URL param", {
			error: parsed.code,
		});
	}

	// 2. Fallback / standalone URL parameter (`?character=<url_or_base64url>`)
	if (queryParamValue) {
		const looksLikeUrl =
			queryParamValue.startsWith("/") ||
			/^https?:\/\//i.test(queryParamValue);
		if (looksLikeUrl) {
			const trustedUrl = isTrustedCharacterHandoffUrl(
				queryParamValue,
				loc?.origin,
			);
			if (!trustedUrl) {
				return {
					handled: true,
					ok: false,
					error: "untrusted_character_handoff_url",
				};
			}
			try {
				const res = await fetchFn(trustedUrl.toString(), {
					credentials:
						trustedUrl.origin === loc?.origin ? "include" : "omit",
				});
				if (!res.ok) {
					return {
						handled: true,
						ok: false,
						error: `handoff_http_${res.status}`,
					};
				}
				if (res.url && !isTrustedCharacterHandoffUrl(res.url, loc?.origin)) {
					return {
						handled: true,
						ok: false,
						error: "untrusted_character_handoff_url",
					};
				}
				const contentType =
					res.headers?.get?.("content-type")?.toLowerCase() ?? "";
				const bodyBytes = await readBoundedResponseBytes(
					res,
					MAX_REMOTE_CARD_BYTES,
				);
				if (!bodyBytes) {
					return {
						handled: true,
						ok: false,
						error: "handoff_payload_too_large",
					};
				}
				if (contentType.includes("image/png")) {
					const parsedPng = await parseCharacterCardBytes(
						bodyBytes,
						"studio-card.png",
					);
					if (!parsedPng.ok) {
						return { handled: true, ok: false, error: parsedPng.code };
					}
					const applied = await applyNormalizedCharacterCardToWebShell(
						parsedPng.card,
						bytesToBase64(bodyBytes),
						"studio-card.png",
						{ fetchImpl: fetchFn, shellOrigin: loc?.origin },
					);
					return {
						handled: true,
						ok: true,
						characterName: applied.name,
						...appliedStudioResult(applied),
					};
				}
				const rawBody = new TextDecoder().decode(bodyBytes);
				// Support either raw card JSON or `{ card: {...} }` / `{ data: {...} }` envelope
				let candidateJson = rawBody;
				try {
					const envelope = JSON.parse(rawBody) as Record<string, unknown>;
					if (
						envelope &&
						typeof envelope === "object" &&
						!envelope.spec &&
						typeof envelope.card === "object" &&
						envelope.card !== null
					) {
						candidateJson = JSON.stringify(envelope.card);
					}
				} catch {
					// let card parser surface syntax error
				}
				const parsedJson = parseCharacterCardJsonText(candidateJson, "json");
				if (!parsedJson.ok) {
					return { handled: true, ok: false, error: parsedJson.code };
				}
				const applied = await applyNormalizedCharacterCardToWebShell(
					parsedJson.card,
					encodeUtf8Base64(candidateJson),
					"studio-handoff.json",
					{ fetchImpl: fetchFn, shellOrigin: loc?.origin },
				);
				return {
					handled: true,
					ok: true,
					characterName: applied.name,
					...appliedStudioResult(applied),
				};
			} catch (err) {
				return {
					handled: true,
					ok: false,
					error: err instanceof Error ? err.message : String(err),
				};
			}
		}

		// Base64url-encoded JSON or PNG bytes
		const decodedBytes = decodeBase64UrlToBytes(queryParamValue);
		if (!decodedBytes) {
			return { handled: true, ok: false, error: "invalid_base64url_character" };
		}
		const isPng =
			decodedBytes.length > 8 &&
			decodedBytes[0] === 0x89 &&
			decodedBytes[1] === 0x50 &&
			decodedBytes[2] === 0x4e &&
			decodedBytes[3] === 0x47;
		const parsed = await parseCharacterCardBytes(
			decodedBytes,
			isPng ? "character.png" : "character.json",
		);
		if (!parsed.ok) {
			return { handled: true, ok: false, error: parsed.code };
		}
		const applied = await applyNormalizedCharacterCardToWebShell(
			parsed.card,
			bytesToBase64(decodedBytes),
			isPng ? "character.png" : "character.json",
			{ fetchImpl: fetchFn, shellOrigin: loc?.origin },
		);
		return {
			handled: true,
			ok: true,
			characterName: applied.name,
			...appliedStudioResult(applied),
		};
	}

	return { handled: true, ok: false, error: "invalid_pending_character_card" };
}
