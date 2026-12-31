import {
	type NormalizedCharacterCard,
	parseCharacterCardBytes,
	parseCharacterCardJsonText,
} from "../../apps/charcard/card-parser";
import { useAppStore } from "../../stores/app";
import { useAvatarStore } from "../../stores/avatar";
import { useChatStore } from "../../stores/chat";
import {
	type ConfigJsonRollbackInfo,
	type ReadNaiaConfigOptions,
	type UiConfigRollbackInfo,
	getAdkBindingRevision,
	getAdkPath,
	readNaiaUiConfig,
	rollbackConfigIfNeeded,
	rollbackUiConfigIfNeeded,
	writeNaiaConfig,
} from "../adk-store";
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
	CARD_VOICE_KEY,
	USER_AGENT_NAME_KEY,
	USER_PERSONA_KEY,
	applyCardToConfig,
	buildCardVoiceBinding,
	withoutPersonaOverwrite,
} from "../effective-persona";
import {
	type AppConfig,
	CONFIG_STORAGE_KEY,
	loadConfig,
	saveConfig,
} from "../config";
import { getLocale } from "../i18n";
import { Logger } from "../logger";
import { MAX_NCT_VOICE_REF_BYTES } from "../nct-bundle";
import {
	applyCommittedUiPreferencesDelta,
	patchUiPreferences,
} from "../ui-preferences";
import { WEB_ADK_OPFS_DIR, WEB_ADK_PATH } from "./web-adk-path";
import { WEB_LLM_MODEL_ID } from "./webllm-model";
import { WEB_NVA_ASSETS, isWebMode } from "./web-assets";
import {
	type WebFs,
	getWebFs,
	getWebFsRevision,
	isLocalBridgeWebFsActive,
	isMasAdkWebFsActive,
	registerWriteCommitHook,
} from "./web-fs";
import { WEB_SETTINGS_ASSETS_CHANGED_EVENT } from "./web-nva-archive";
import {
	importWebSettingsAsset,
	isWebSettingsAssetImportSupported,
} from "./web-settings-assets";
import {
	type ImportWebWorkspaceFileBeforeWriteInfo,
	withWorkspaceImportLock,
} from "./web-workspace-files";
import {
	claimStudioHandoffSeq,
	readHandoffSeqState,
	recordCommittedSeq,
	withStudioHandoffLock,
} from "./studio-handoff-intent";

export const STUDIO_PENDING_CHARACTER_STORAGE_KEY =
	"naia-web-pending-character-card";

const STUDIO_CANONICAL_NVA_ALIASES: Readonly<Record<string, string>> = {
	default: "naia",
	naia: "naia",
	"naia-original": "naia",
	"naia-anime": "naia",
	"av-def-naia": "naia",
	"av-default-naia": "naia",
	"av-def-naia-original": "naia",
	"av-default-naia-original": "naia",
	"av-def-naia-anime": "naia",
	"av-default-naia-anime": "naia",
	jina: "jina",
	"av-def-jina": "jina",
	"av-default-jina": "jina",
	"jina-original": "jina",
	"av-def-jina-original": "jina",
	"av-default-jina-original": "jina",
	"jina-anime": "jina-anime",
	"av-def-jina-anime": "jina-anime",
	"av-default-jina-anime": "jina-anime",
	minho: "minho",
	"av-def-minho": "minho",
	"av-default-minho": "minho",
	"minho-original": "minho",
	"av-def-minho-original": "minho",
	"av-default-minho-original": "minho",
	"minho-anime": "minho-anime",
	"av-def-minho-anime": "minho-anime",
	"av-default-minho-anime": "minho-anime",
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

export async function readBoundedResponseBytes(
	res: Response,
	maxBytes: number,
): Promise<Uint8Array<ArrayBuffer> | null> {
	const rawLen = res.headers?.get?.("content-length");
	if (rawLen) {
		const declared = Number(rawLen);
		if (Number.isFinite(declared) && declared > maxBytes) {
			await res.body?.cancel?.().catch(() => {});
			return null;
		}
	}
	if (
		res.body &&
		typeof res.body.pipeThrough === "function" &&
		typeof TransformStream === "function" &&
		typeof Response === "function"
	) {
		let total = 0;
		let exceeded = false;
		const limiter = new TransformStream<Uint8Array, Uint8Array>(
			{
				transform(chunk, controller) {
					if (!chunk || chunk.byteLength === 0) return;
					total += chunk.byteLength;
					if (total > maxBytes) {
						exceeded = true;
						controller.error(new Error("response_size_limit_exceeded"));
						return;
					}
					controller.enqueue(chunk);
				},
			},
			undefined,
			{ highWaterMark: 0 },
		);
		try {
			const bounded = res.body.pipeThrough(limiter);
			const buf = await new Response(bounded).arrayBuffer();
			if (exceeded || buf.byteLength > maxBytes) return null;
			return new Uint8Array(buf);
		} catch (err) {
			if (exceeded) return null;
			throw err;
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

function hash64Hex(input: string): string {
	let h1 = 0x811c9dc5;
	let h2 = 0x9e3779b9;
	for (let i = 0; i < input.length; i++) {
		const ch = input.charCodeAt(i);
		h1 ^= ch;
		h1 = Math.imul(h1, 0x01000193);
		h2 ^= ch + ((i + 1) & 0xff);
		h2 = Math.imul(h2, 0x85ebca6b);
	}
	h2 ^= h2 >>> 13;
	h2 = Math.imul(h2, 0xc2b2ae35);
	h2 ^= h2 >>> 16;
	return (
		(h1 >>> 0).toString(16).padStart(8, "0") +
		(h2 >>> 0).toString(16).padStart(8, "0")
	);
}

/**
 * Normalize an identifier for safe ASCII storage while preventing collisions
 * across distinct inputs that exceed `maxLen` or differ only in stripped
 * characters (e.g. `"card/alpha"` vs `"card:alpha"`). Already-safe inputs
 * within `maxLen` are returned verbatim for compatibility.
 */
function normalizeSafeStudioId(
	raw: unknown,
	maxLen = 64,
): string | undefined {
	if (typeof raw !== "string") return undefined;
	const trimmed = raw.trim();
	if (!trimmed) return undefined;
	if (/^[a-zA-Z0-9_-]+$/.test(trimmed) && trimmed.length <= maxLen) {
		return trimmed;
	}
	const suffix = hash64Hex(trimmed);
	const headMax = Math.max(0, maxLen - suffix.length - 1);
	const head = headMax > 0 ? sanitizeSafeIdentifier(trimmed, headMax) : undefined;
	return (head ? `${head}-${suffix}` : `id-${suffix}`).slice(0, maxLen);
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
 * Deterministic OPFS filename prefix for one Studio theme. Already-safe ASCII
 * theme ids up to 36 chars are kept verbatim; longer ids, ids with unsafe
 * characters, or missing theme ids are hashed with a 64-bit digest of the full
 * source identity so distinct themes never collide onto the same filename.
 */
export function studioThemePrefix(hint: {
	themeId?: string;
	assetId?: string;
	nvaUrl?: string;
}, cardName: string): string {
	const safeThemeId = hint.themeId
		? normalizeSafeStudioId(hint.themeId, 36)
		: undefined;
	if (safeThemeId) return safeThemeId;
	return `studio-${hash64Hex(`${cardName}|${hint.nvaUrl ?? ""}|${hint.assetId ?? ""}`)}`;
}

/**
 * Build a deterministic, collision-free ASCII filename stem for a
 * `(themePrefix, suffix)` tuple while preserving legacy unambiguous mappings.
 *
 * - Normal (verbatim) outputs never contain `"___"` and use at most one `"__"`
 *   delimiter without adjacent underscores at the boundary.
 * - Ambiguous or overflowing tuples always include `"___<hash64>"` derived from
 *   the canonical JSON tuple `[prefix, suffix ?? null]`, making them strictly
 *   disjoint from the verbatim set (so e.g. `(luna, night__v1)`,
 *   `(luna__night, v1)`, `(luna__v1, undefined)`, `(luna, v1)`, `(luna_, v1)`,
 *   and `(luna, _v1)` all resolve to distinct stems).
 */
export function buildStudioTupleStem(
	prefix: string,
	suffix: string | undefined,
	maxBaseLen = 96,
): string {
	if (suffix === undefined) {
		if (!prefix.includes("__") && prefix.length <= maxBaseLen) {
			return prefix;
		}
		const digest = hash64Hex(JSON.stringify([prefix, null]));
		const marker = `___${digest}`;
		const headBudget = Math.max(1, maxBaseLen - marker.length);
		const cleanHead = prefix
			.replace(/_+/g, "_")
			.replace(/^[_-]+|[_-]+$/g, "")
			.slice(0, headBudget);
		return `${cleanHead || "id"}${marker}`.slice(0, maxBaseLen);
	}
	if (
		!prefix.includes("__") &&
		!suffix.includes("__") &&
		!prefix.endsWith("_") &&
		!suffix.startsWith("_") &&
		prefix.length + 2 + suffix.length <= maxBaseLen
	) {
		return `${prefix}__${suffix}`;
	}
	const digest = hash64Hex(JSON.stringify([prefix, suffix]));
	const marker = `___${digest}`;
	const cleanP = prefix.replace(/_+/g, "_").replace(/^[_-]+|[_-]+$/g, "");
	const cleanS = suffix.replace(/_+/g, "_").replace(/^[_-]+|[_-]+$/g, "");
	const budget = Math.max(1, maxBaseLen - marker.length);
	let readable: string;
	if (cleanP && cleanS && budget >= 4) {
		const pMax = Math.min(cleanP.length, Math.max(1, Math.floor((budget - 2) / 2)));
		const sMax = Math.max(1, budget - 2 - pMax);
		const pHead = cleanP.slice(0, pMax).replace(/[_-]+$/g, "") || "id";
		const sHead = cleanS.slice(0, sMax).replace(/^[_-]+/g, "") || "id";
		readable = `${pHead}__${sHead}`;
	} else {
		readable = (cleanP || cleanS || "id").slice(0, budget);
	}
	return `${readable}${marker}`.slice(0, maxBaseLen);
}

/**
 * Generate a strictly deterministic, collision-free disambiguated stem when
 * the preferred tuple stem is already owned by another card/theme/showcase or
 * exists as an unowned (e.g. legacy bare) file in OPFS. Its hash preimage
 * includes `"disambig"` and `attempt`, keeping it disjoint from verbatim and
 * `buildStudioTupleStem` hashed stems.
 */
function buildDisambiguatedTupleStem(
	prefix: string,
	suffix: string | undefined,
	attempt: number,
	maxBaseLen = 96,
): string {
	const digest = hash64Hex(
		JSON.stringify([prefix, suffix ?? null, "disambig", attempt]),
	);
	const marker = `___${digest}`;
	const cleanP = prefix.replace(/_+/g, "_").replace(/^[_-]+|[_-]+$/g, "");
	const cleanS = (suffix ?? "")
		.replace(/_+/g, "_")
		.replace(/^[_-]+|[_-]+$/g, "");
	const budget = Math.max(1, maxBaseLen - marker.length);
	let readable: string;
	if (cleanP && cleanS && budget >= 4) {
		const pMax = Math.min(
			cleanP.length,
			Math.max(1, Math.floor((budget - 2) / 2)),
		);
		const sMax = Math.max(1, budget - 2 - pMax);
		const pHead = cleanP.slice(0, pMax).replace(/[_-]+$/g, "") || "id";
		const sHead = cleanS.slice(0, sMax).replace(/^[_-]+/g, "") || "id";
		readable = `${pHead}__${sHead}`;
	} else {
		readable = (cleanP || cleanS || "id").slice(0, budget);
	}
	return `${readable}${marker}`.slice(0, maxBaseLen);
}

function leafLower(ref: string | undefined): string | undefined {
	if (!ref) return undefined;
	const leaf = ref.split(/[/\\]/).pop()?.trim();
	return leaf ? leaf.toLowerCase() : undefined;
}

interface AssetFilenameOwnership {
	relSubdir: string;
	otherOwned: Set<string>;
	own: Set<string>;
	existing: Set<string>;
	listed: boolean;
	reserved: Set<string>;
}

function resolveHandoffOpfsPath(rel: string, adkOpfsDir?: string): string {
	const cleanDir = adkOpfsDir?.trim().replace(/^\/+|\/+$/g, "");
	return cleanDir ? `${cleanDir}/${rel}` : `${WEB_ADK_OPFS_DIR}/${rel}`;
}

async function listExistingOpfsFilenames(
	relSubdir: string,
	fsOverride?: WebFs | null,
	adkOpfsDir?: string,
): Promise<{ listed: boolean; names: Set<string> }> {
	const names = new Set<string>();
	try {
		const fs = fsOverride ?? getWebFs();
		const relDir = resolveHandoffOpfsPath(relSubdir, adkOpfsDir);
		if (typeof fs.listItems === "function") {
			const items = await fs.listItems(relDir);
			for (const item of items) {
				if (item.kind === "file") names.add(item.name.toLowerCase());
			}
			return { listed: true, names };
		}
		if (typeof fs.listEntries === "function") {
			const entries = await fs.listEntries(relDir);
			for (const name of entries) {
				names.add(name.toLowerCase());
			}
			return { listed: true, names };
		}
	} catch {
		// Directory missing or OPFS unavailable (e.g. unit test mocking importWebSettingsAsset).
	}
	return { listed: false, names };
}

async function checkOpfsFileExists(
	relSubdir: string,
	filename: string,
	fsOverride?: WebFs | null,
	adkOpfsDir?: string,
): Promise<boolean> {
	try {
		const fs = fsOverride ?? getWebFs();
		return await fs.exists(
			resolveHandoffOpfsPath(`${relSubdir}/${filename}`, adkOpfsDir),
		);
	} catch {
		return false;
	}
}

function computePhase0TargetKeys(
	hint: StudioCardAvatarHint,
	incomingRaw: RawStudioIdentity,
	normalizedCardName: string,
): string[] {
	const keys = new Set<string>();
	if (hint.showcaseId || incomingRaw.rawShowcaseId) {
		keys.add(`showcase:${incomingRaw.rawShowcaseId ?? hint.showcaseId}`);
	} else if (hint.themeId || incomingRaw.rawThemeId) {
		keys.add(`theme:${incomingRaw.rawThemeId ?? hint.themeId}`);
	} else if (hint.assetId) {
		keys.add(`asset:${hint.assetId}`);
	} else if (hint.nvaUrl) {
		keys.add(`url:${hint.nvaUrl}`);
	} else if (normalizedCardName) {
		keys.add(`name:${normalizedCardName}`);
	}
	return [...keys];
}

function collectAllTargetKeys(
	phase0Keys: string[],
	slotId: string | undefined,
	allocatedThemeId: string | undefined,
	rawThemeId: string | undefined,
): string[] {
	const keys = new Set<string>(phase0Keys);
	if (slotId) keys.add(`slot:${slotId}`);
	if (allocatedThemeId) keys.add(`theme:${allocatedThemeId}`);
	if (rawThemeId) keys.add(`theme:${rawThemeId}`);
	return [...keys];
}

async function loadFreshConfigForHandoff(
	readOpts?: ReadNaiaConfigOptions,
): Promise<AppConfig | null> {
	const localCfg = loadConfig();
	if (
		!isWebMode() ||
		!getAdkPath() ||
		!isWebSettingsAssetImportSupported()
	) {
		return localCfg;
	}
	try {
		const persistedUi = readOpts
			? await readNaiaUiConfig(undefined, readOpts)
			: await readNaiaUiConfig();
		if (!persistedUi) return localCfg;
		const localUiPrefs =
			localCfg?.uiPreferences &&
			typeof localCfg.uiPreferences === "object" &&
			!Array.isArray(localCfg.uiPreferences)
				? localCfg.uiPreferences
				: {};
		const fileUiPrefs =
			persistedUi.uiPreferences &&
			typeof persistedUi.uiPreferences === "object" &&
			!Array.isArray(persistedUi.uiPreferences)
				? (persistedUi.uiPreferences as Record<string, unknown>)
				: {};
		return {
			...(localCfg ?? {}),
			...(persistedUi.avatarProvider !== undefined
				? {
						avatarProvider:
							persistedUi.avatarProvider as AppConfig["avatarProvider"],
					}
				: {}),
			...(persistedUi.nvaModel !== undefined
				? { nvaModel: persistedUi.nvaModel as string }
				: {}),
			...(persistedUi.ttsProvider !== undefined
				? { ttsProvider: persistedUi.ttsProvider as AppConfig["ttsProvider"] }
				: {}),
			...(persistedUi.ttsVoice !== undefined
				? { ttsVoice: persistedUi.ttsVoice as string }
				: {}),
			...(persistedUi.backgroundVideo !== undefined
				? { backgroundVideo: persistedUi.backgroundVideo as string }
				: {}),
			...(persistedUi.backgroundImage !== undefined
				? { backgroundImage: persistedUi.backgroundImage as string }
				: {}),
			...(persistedUi.voiceRefUrl !== undefined
				? { voiceRefUrl: persistedUi.voiceRefUrl as string }
				: {}),
			uiPreferences: { ...localUiPrefs, ...fileUiPrefs },
		} as AppConfig;
	} catch {
		return localCfg;
	}
}

async function pickAvailableAssetFilename(
	prefix: string,
	suffix: string | undefined,
	ext: string,
	ownership: AssetFilenameOwnership | undefined,
	exists: (name: string) => Promise<boolean>,
	maxBaseLen = 96,
): Promise<string> {
	const baseCandidate = `${buildStudioTupleStem(prefix, suffix, maxBaseLen)}.${ext}`;
	if (!ownership) return baseCandidate;
	for (let attempt = 0; attempt <= 1024; attempt++) {
		const stem =
			attempt === 0
				? buildStudioTupleStem(prefix, suffix, maxBaseLen)
				: buildDisambiguatedTupleStem(prefix, suffix, attempt, maxBaseLen);
		const candidate = `${stem}.${ext}`;
		const lower = candidate.toLowerCase();
		if (ownership.reserved.has(lower)) continue;
		if (ownership.otherOwned.has(lower)) continue;
		if (!ownership.own.has(lower) && (await exists(candidate))) continue;
		return candidate;
	}
	throw new Error(`unable_to_allocate_unique_asset_filename:${prefix}:${ext}`);
}

async function createAssetDestinationPlan(
	prefix: string,
	suffix: string | undefined,
	ext: string,
	ownership: AssetFilenameOwnership | undefined,
	maxBaseLen = 96,
	fsOverride?: WebFs | null,
	adkOpfsDir?: string,
): Promise<{
	preferred: string;
	chooseDestination?: (
		exists: (name: string) => Promise<boolean>,
	) => Promise<string>;
}> {
	const preferred = await pickAvailableAssetFilename(
		prefix,
		suffix,
		ext,
		ownership,
		async (candidate) => {
			if (!ownership) return false;
			return ownership.listed
				? ownership.existing.has(candidate.toLowerCase())
				: checkOpfsFileExists(
						ownership.relSubdir,
						candidate,
						fsOverride,
						adkOpfsDir,
					);
		},
		maxBaseLen,
	);
	if (!ownership) return { preferred };
	return {
		preferred,
		chooseDestination: (liveExists) =>
			pickAvailableAssetFilename(
				prefix,
				suffix,
				ext,
				ownership,
				liveExists,
				maxBaseLen,
			),
	};
}

interface RawStudioIdentity {
	rawThemeId?: string;
	legacyThemeId?: string;
	rawShowcaseId?: string;
	legacyShowcaseId?: string;
}

function extractRawStudioIdentity(
	rawJson: Record<string, unknown> | undefined,
): RawStudioIdentity {
	const raw = rawJson ?? {};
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
	const rawTheme = studio.theme_id ?? studio.themeId;
	const rawThemeId =
		typeof rawTheme === "string" && rawTheme.trim()
			? rawTheme.trim()
			: undefined;
	const rawShowcase = studio.showcase_id ?? studio.showcaseId;
	const rawShowcaseId =
		typeof rawShowcase === "string" && rawShowcase.trim()
			? rawShowcase.trim()
			: undefined;
	return {
		...(rawThemeId
			? {
					rawThemeId,
					legacyThemeId: sanitizeSafeIdentifier(rawThemeId, 100),
				}
			: {}),
		...(rawShowcaseId
			? {
					rawShowcaseId,
					legacyShowcaseId: sanitizeSafeIdentifier(rawShowcaseId, 100),
				}
			: {}),
	};
}

function conflictDisambiguatedThemeId(
	themeId: string,
	rawThemeId?: string,
	attempt = 0,
): string {
	const seed = rawThemeId ?? themeId;
	if (attempt <= 0) {
		return (
			normalizeSafeStudioId(`${themeId}-${hash64Hex(seed)}`, 100) ?? themeId
		);
	}
	const suffix = hash64Hex(JSON.stringify([themeId, seed, attempt]));
	const headBudget = Math.max(1, 100 - suffix.length - 1);
	const head = sanitizeSafeIdentifier(themeId, headBudget) ?? "theme";
	return `${head}-${suffix}`.slice(0, 100);
}

function allocateDeterministicThemeId(
	baseThemeId: string,
	rawSeed: string | undefined,
	isTaken: (id: string) => boolean,
): string {
	if (!isTaken(baseThemeId)) return baseThemeId;
	for (let attempt = 0; attempt <= 1024; attempt++) {
		const candidate = conflictDisambiguatedThemeId(baseThemeId, rawSeed, attempt);
		if (!isTaken(candidate)) return candidate;
	}
	throw new Error(`unable_to_allocate_unique_theme_id:${baseThemeId}`);
}

function matchesShowcaseSlot(
	candidate: SavedCharacterCard,
	incomingShowcaseId: string | undefined,
	incomingRaw: RawStudioIdentity,
): boolean {
	if (!incomingShowcaseId || !candidate.showcaseId) return false;
	const candidateRaw = extractRawStudioIdentity(candidate.rawJson);
	if (candidate.showcaseId === incomingShowcaseId) {
		return (
			!candidateRaw.rawShowcaseId ||
			!incomingRaw.rawShowcaseId ||
			candidateRaw.rawShowcaseId === incomingRaw.rawShowcaseId
		);
	}
	return Boolean(
		incomingRaw.rawShowcaseId &&
			candidateRaw.rawShowcaseId === incomingRaw.rawShowcaseId &&
			incomingRaw.legacyShowcaseId &&
			candidate.showcaseId === incomingRaw.legacyShowcaseId,
	);
}

const GENERATED_STUDIO_THEME_ID_RE =
	/^studio-theme-studio-[0-9a-f]{16}(?:-[0-9a-f]{16})?$/;

function isGeneratedStudioThemeSlot(candidate: SavedCharacterCard): boolean {
	const candidateRaw = extractRawStudioIdentity(candidate.rawJson);
	if (candidateRaw.rawThemeId) return false;
	if (!candidate.themeId) return false;
	const expectedBase = `studio-theme-${studioThemePrefix(
		{ assetId: candidate.assetId, nvaUrl: candidate.nvaUrl },
		candidate.name,
	)}`;
	if (candidate.themeId === expectedBase) return true;
	return GENERATED_STUDIO_THEME_ID_RE.test(candidate.themeId);
}

function hasConflictingAssetIdentity(
	candidate: SavedCharacterCard,
	incomingAsset?: { assetId?: string; nvaUrl?: string },
): boolean {
	if (!incomingAsset) return false;
	if (
		candidate.assetId &&
		incomingAsset.assetId &&
		candidate.assetId !== incomingAsset.assetId
	) {
		return true;
	}
	if (
		candidate.nvaUrl &&
		incomingAsset.nvaUrl &&
		candidate.nvaUrl !== incomingAsset.nvaUrl
	) {
		return true;
	}
	if (candidate.nvaUrl && !incomingAsset.nvaUrl) {
		return true;
	}
	return false;
}

function findMatchingThemeSlot(
	library: SavedCharacterCard[],
	incomingThemeId: string,
	incomingRaw: RawStudioIdentity,
	incomingAsset?: { assetId?: string; nvaUrl?: string },
): SavedCharacterCard | undefined {
	// Pass 1: exact canonical themeId match (refuse stealing on raw ID mismatch,
	// generated theme slots, or unverified legacy slots with conflicting assets).
	const exact = library.find((c) => {
		if (c.themeId !== incomingThemeId) return false;
		const candidateRaw = extractRawStudioIdentity(c.rawJson);
		if (candidateRaw.rawThemeId && incomingRaw.rawThemeId) {
			return candidateRaw.rawThemeId === incomingRaw.rawThemeId;
		}
		if (!candidateRaw.rawThemeId && incomingRaw.rawThemeId) {
			if (isGeneratedStudioThemeSlot(c)) return false;
			if (hasConflictingAssetIdentity(c, incomingAsset)) return false;
		}
		return true;
	});
	if (exact) return exact;
	// Pass 2: legacy sanitized themeId match when original raw theme_id matches exactly.
	if (
		incomingRaw.rawThemeId &&
		incomingRaw.legacyThemeId &&
		incomingRaw.legacyThemeId !== incomingThemeId
	) {
		const legacyMatch = library.find((c) => {
			if (c.themeId !== incomingRaw.legacyThemeId) return false;
			const candidateRaw = extractRawStudioIdentity(c.rawJson);
			return candidateRaw.rawThemeId === incomingRaw.rawThemeId;
		});
		if (legacyMatch) return legacyMatch;
	}
	// Pass 3: deterministic conflict-disambiguated themeId allocated when
	// another card already owned the canonical/legacy ID (including occupied
	// fallback probes). Prefer exact attempt-0 match, then later deterministic
	// probes, then any non-showcase card whose original raw theme_id matches
	// exactly (e.g. if an earlier blocking card was later deleted).
	if (incomingRaw.rawThemeId) {
		const rawMatches = library.filter(
			(c) =>
				extractRawStudioIdentity(c.rawJson).rawThemeId ===
				incomingRaw.rawThemeId,
		);
		if (rawMatches.length > 0) {
			for (let attempt = 0; attempt <= 16; attempt++) {
				const probeId = conflictDisambiguatedThemeId(
					incomingThemeId,
					incomingRaw.rawThemeId,
					attempt,
				);
				const probeMatch = rawMatches.find((c) => c.themeId === probeId);
				if (probeMatch) return probeMatch;
			}
			return rawMatches[0];
		}
	}
	return undefined;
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
	invalidNvaUrl?: string;
	invalidNvaError?: string;
	ttsVoice?: string;
	/** 스튜디오가 보냈지만 셸 음성 합성이 못 쓰는 목소리(예: user-voice:). */
	unsupportedVoice?: string;
	voiceRefUrl?: string;
	invalidVoiceRefUrl?: string;
	invalidVoiceRefError?: string;
	backgroundVideo?: string;
	backgrounds?: StudioHandoffBackground[];
	applyMode?: StudioApplyMode;
	themeId?: string;
	assetId?: string;
	assetRevision?: string;
	showcaseId?: string;
	mode?: CharacterThemeMode;
}

function hasOwnField(obj: Record<string, unknown>, key: string): boolean {
	return Object.prototype.hasOwnProperty.call(obj, key);
}

function safeDescribeInvalidValue(value: unknown): string {
	if (typeof value === "string") return value.trim();
	if (value === null) return "null";
	if (value === undefined) return "undefined";
	const t = typeof value;
	if (t === "number" || t === "boolean" || t === "bigint") return String(value);
	if (t === "symbol") {
		const desc = (value as symbol).description;
		return desc ? `Symbol(${desc})` : "Symbol()";
	}
	if (t === "function") return "[function]";
	if (Array.isArray(value)) return "[array]";
	return "[object]";
}

function isZipOrDownloadUrl(url: string): boolean {
	return (
		/\/api\/studio\/.*\/download(?:[/?#]|$)/i.test(url) ||
		/\.nva(?:[?#]|$)/i.test(url)
	);
}

function isPreviewDirectoryPath(val: string): boolean {
	return (
		val.startsWith("/nva/") ||
		val.startsWith("/api/nva-preview/") ||
		/^https:\/\/([a-z0-9-]+\.)?naia\.land\//i.test(val)
	);
}

function normalizePreviewModelKey(raw: string): string {
	const cleaned = raw.replace(/\/manifest\.json$/i, "").replace(/\/+$/, "");
	const match = cleaned.match(/\/nva\/([^/?#]+)$/i);
	if (match?.[1]) {
		const id = match[1].toLowerCase();
		const alias = STUDIO_CANONICAL_NVA_ALIASES[id];
		if (alias) return alias;
		if ((WEB_NVA_ASSETS as readonly string[]).includes(match[1])) {
			return match[1];
		}
	}
	return cleaned;
}

function looksLikeUrlOrPath(val: string): boolean {
	return (
		val.includes("://") ||
		val.startsWith("/") ||
		val.startsWith("\\") ||
		val.includes("..") ||
		/[\x00-\x1f\x7f]/.test(val) ||
		/^(?:https?|javascript|data|blob|file|vbscript):/i.test(val)
	);
}

interface ResolvedUrlEntry {
	key: string;
	normalized: string;
	raw: string;
}

function resolveValidatedUrlAliases(
	entries: ReadonlyArray<{ key: string; value: unknown; present: boolean }>,
	shellOrigin: string | undefined,
): {
	trustedUrls: ResolvedUrlEntry[];
	invalidValue?: string;
	conflict?: boolean;
} {
	const trustedUrls: ResolvedUrlEntry[] = [];
	for (const entry of entries) {
		if (!entry.present || entry.value === undefined || entry.value === null) {
			continue;
		}
		if (typeof entry.value !== "string") {
			return {
				trustedUrls,
				invalidValue: safeDescribeInvalidValue(entry.value),
			};
		}
		const trimmed = entry.value.trim();
		if (!trimmed) continue;
		const trusted = isTrustedCharacterHandoffUrl(trimmed, shellOrigin);
		if (!trusted) {
			return { trustedUrls, invalidValue: trimmed };
		}
		trustedUrls.push({
			key: entry.key,
			normalized: trusted.toString(),
			raw: trimmed,
		});
	}
	if (trustedUrls.length > 1) {
		const first = trustedUrls[0].normalized;
		if (trustedUrls.some((item) => item.normalized !== first)) {
			return {
				trustedUrls,
				invalidValue: trustedUrls.map((item) => item.raw).join(" != "),
				conflict: true,
			};
		}
	}
	return { trustedUrls };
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
	const themeId = normalizeSafeStudioId(studio.theme_id ?? studio.themeId, 100);
	if (themeId) hint.themeId = themeId;
	const showcaseId = normalizeSafeStudioId(
		studio.showcase_id ?? studio.showcaseId,
		100,
	);
	if (showcaseId) hint.showcaseId = showcaseId;
	const assetId = normalizeSafeStudioId(
		studio.asset_id ?? studio.assetId,
		100,
	);
	if (assetId) hint.assetId = assetId;
	const assetRevision = normalizeSafeStudioId(
		studio.asset_revision ??
			studio.assetRevision ??
			studio.sha256 ??
			studio.nva_sha256,
		64,
	);
	if (assetRevision) hint.assetRevision = assetRevision;
	if (studio.mode === "assistant" || studio.mode === "roleplay") {
		hint.mode = studio.mode;
	}

	const nvaUrlEntries = [
		{ key: "nva_url", value: studio.nva_url, present: hasOwnField(studio, "nva_url") },
		{ key: "nvaUrl", value: studio.nvaUrl, present: hasOwnField(studio, "nvaUrl") },
		{ key: "avatar_url", value: studio.avatar_url, present: hasOwnField(studio, "avatar_url") },
		{ key: "avatarUrl", value: studio.avatarUrl, present: hasOwnField(studio, "avatarUrl") },
	];
	const resolvedNvaUrls = resolveValidatedUrlAliases(nvaUrlEntries, shellOrigin);
	if (resolvedNvaUrls.invalidValue !== undefined) {
		hint.invalidNvaUrl = resolvedNvaUrls.invalidValue;
		hint.invalidNvaError = resolvedNvaUrls.conflict
			? "conflicting_nva_url"
			: "untrusted_nva_url";
	} else if (resolvedNvaUrls.trustedUrls.length > 0) {
		const primaryEntry = resolvedNvaUrls.trustedUrls[0];
		const isExplicitNvaUrlKey =
			primaryEntry.key === "nva_url" || primaryEntry.key === "nvaUrl";
		if (isExplicitNvaUrlKey || isZipOrDownloadUrl(primaryEntry.normalized)) {
			hint.nvaUrl = primaryEntry.normalized;
		} else if (isPreviewDirectoryPath(primaryEntry.raw)) {
			hint.nvaModel = normalizePreviewModelKey(primaryEntry.raw);
		} else {
			hint.nvaUrl = primaryEntry.normalized;
		}
	}

	const nvaModelEntries = [
		{ key: "nva_model", value: studio.nva_model, present: hasOwnField(studio, "nva_model") },
		{ key: "nvaModel", value: studio.nvaModel, present: hasOwnField(studio, "nvaModel") },
		{ key: "canonical_key", value: studio.canonical_key, present: hasOwnField(studio, "canonical_key") },
		{ key: "canonicalKey", value: studio.canonicalKey, present: hasOwnField(studio, "canonicalKey") },
		{ key: "avatar_id", value: studio.avatar_id, present: hasOwnField(studio, "avatar_id") },
		{ key: "avatarId", value: studio.avatarId, present: hasOwnField(studio, "avatarId") },
		{ key: "extensions.nvaModel", value: extensions.nvaModel, present: hasOwnField(extensions, "nvaModel") },
	];
	// Validate explicit aliases even when they refer to local files or a URL
	// that is not yet in the built-in avatar library.
	const declaredModels = new Set<string>();
	for (const alias of [studio.nva_model, studio.nvaModel, extensions.nvaModel, extensions.nva_model]) {
		if (typeof alias !== "string" || !alias.trim()) continue;
		const val = alias.trim();
		const canonical = STUDIO_CANONICAL_NVA_ALIASES[val.toLowerCase()];
		if (canonical) declaredModels.add(canonical);
		else if (looksLikeUrlOrPath(val)) {
			const trusted = isTrustedCharacterHandoffUrl(val, shellOrigin);
			if (!trusted) {
				hint.invalidNvaUrl = val;
				hint.invalidNvaError = "untrusted_nva_url";
				break;
			}
			declaredModels.add(isPreviewDirectoryPath(val) ? normalizePreviewModelKey(val) : trusted.toString());
		} else declaredModels.add(val);
	}
	if (declaredModels.size > 1 && hint.invalidNvaUrl === undefined) {
		hint.invalidNvaUrl = "conflicting models";
		hint.invalidNvaError = "conflicting_nva_model";
	}
	const resolvedModels: string[] = [];
	if (hint.nvaModel) {
		resolvedModels.push(hint.nvaModel);
	}
	if (hint.invalidNvaUrl === undefined) {
		for (const entry of nvaModelEntries) {
			if (!entry.present || entry.value === undefined || entry.value === null) {
				continue;
			}
			if (typeof entry.value !== "string") {
				hint.invalidNvaUrl = safeDescribeInvalidValue(entry.value);
				hint.invalidNvaError = "untrusted_nva_url";
				break;
			}
			const val = entry.value.trim();
			if (!val) continue;
			if (looksLikeUrlOrPath(val)) {
				const trusted = isTrustedCharacterHandoffUrl(val, shellOrigin);
				if (!trusted) {
					hint.invalidNvaUrl = val;
					hint.invalidNvaError = "untrusted_nva_url";
					break;
				}
				const normalizedUrl = trusted.toString();
				if (isZipOrDownloadUrl(normalizedUrl)) {
					if (hint.nvaUrl && hint.nvaUrl !== normalizedUrl) {
						hint.invalidNvaUrl = `${hint.nvaUrl} != ${val}`;
						hint.invalidNvaError = "conflicting_nva_url";
						break;
					}
					continue;
				}
				if (isPreviewDirectoryPath(val)) {
					const previewModel = normalizePreviewModelKey(val);
					if (!resolvedModels.includes(previewModel)) {
						resolvedModels.push(previewModel);
					}
				}
				continue;
			}
			const alias = STUDIO_CANONICAL_NVA_ALIASES[val.toLowerCase()];
			if (alias) {
				if (!resolvedModels.includes(alias)) {
					resolvedModels.push(alias);
				}
				continue;
			}
			if ((WEB_NVA_ASSETS as readonly string[]).includes(val)) {
				if (!resolvedModels.includes(val)) {
					resolvedModels.push(val);
				}
			}
		}
		if (hint.invalidNvaUrl === undefined) {
			if (resolvedModels.length > 1) {
				hint.invalidNvaUrl = resolvedModels.join(" != ");
				hint.invalidNvaError = "conflicting_nva_model";
				delete hint.nvaModel;
			} else if (resolvedModels.length === 1) {
				hint.nvaModel = resolvedModels[0];
			}
		}
	}

	const voiceRefEntries = [
		{ key: "voice_ref_url", value: studio.voice_ref_url, present: hasOwnField(studio, "voice_ref_url") },
		{ key: "voiceRefUrl", value: studio.voiceRefUrl, present: hasOwnField(studio, "voiceRefUrl") },
	];
	const resolvedVoiceRefUrls = resolveValidatedUrlAliases(
		voiceRefEntries,
		shellOrigin,
	);
	if (resolvedVoiceRefUrls.invalidValue !== undefined) {
		hint.invalidVoiceRefUrl = resolvedVoiceRefUrls.invalidValue;
		hint.invalidVoiceRefError = resolvedVoiceRefUrls.conflict
			? "conflicting_voice_ref_url"
			: "untrusted_voice_ref_url";
	} else if (resolvedVoiceRefUrls.trustedUrls.length > 0) {
		hint.voiceRefUrl = resolvedVoiceRefUrls.trustedUrls[0].normalized;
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

/**
 * Sniff the actual image/video container from magic bytes so a mislabeled
 * HTTP Content-Type (e.g. image/webp for PNG bytes, or application/octet-stream)
 * never causes probeWebBackgroundPlayable's magic-byte check to reject a valid file.
 */
export function sniffBackgroundExtFromBytes(bytes?: Uint8Array | null): string | null {
	if (!bytes || bytes.byteLength < 4) return null;
	if (
		bytes.byteLength >= 8 &&
		bytes[0] === 0x89 &&
		bytes[1] === 0x50 &&
		bytes[2] === 0x4e &&
		bytes[3] === 0x47 &&
		bytes[4] === 0x0d &&
		bytes[5] === 0x0a &&
		bytes[6] === 0x1a &&
		bytes[7] === 0x0a
	) {
		return "png";
	}
	if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
		return "jpg";
	}
	if (
		bytes.byteLength >= 6 &&
		bytes[0] === 0x47 &&
		bytes[1] === 0x49 &&
		bytes[2] === 0x46 &&
		bytes[3] === 0x38 &&
		(bytes[4] === 0x37 || bytes[4] === 0x39) &&
		bytes[5] === 0x61
	) {
		return "gif";
	}
	if (
		bytes.byteLength >= 12 &&
		bytes[0] === 0x52 &&
		bytes[1] === 0x49 &&
		bytes[2] === 0x46 &&
		bytes[3] === 0x46 &&
		bytes[8] === 0x57 &&
		bytes[9] === 0x45 &&
		bytes[10] === 0x42 &&
		bytes[11] === 0x50
	) {
		return "webp";
	}
	if (bytes[0] === 0x42 && bytes[1] === 0x4d) {
		return "bmp";
	}
	if (
		bytes.byteLength >= 12 &&
		bytes[4] === 0x66 &&
		bytes[5] === 0x74 &&
		bytes[6] === 0x79 &&
		bytes[7] === 0x70
	) {
		const brand = String.fromCharCode(
			bytes[8],
			bytes[9],
			bytes[10],
			bytes[11],
		);
		if (brand === "avif" || brand === "avis") return "avif";
		if (brand === "qt  ") return "mov";
		return "mp4";
	}
	if (
		bytes[0] === 0x1a &&
		bytes[1] === 0x45 &&
		bytes[2] === 0xdf &&
		bytes[3] === 0xa3
	) {
		return "webm";
	}
	return null;
}

function guessBackgroundExt(
	url: string,
	mediaType?: "image" | "video",
	contentType?: string | null,
	bytes?: Uint8Array | null,
): string {
	const sniffed = sniffBackgroundExtFromBytes(bytes);
	if (sniffed) return sniffed;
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

const STUDIO_REMOTE_USER_ID_STORAGE_KEY = "naia-remote-user-id";
const STUDIO_ADK_PATH_STORAGE_KEY = "naia-adk-path";

interface StudioHandoffOriginalIdentity {
	cardName: string;
	rawThemeId?: string;
	rawShowcaseId?: string;
	themeId?: string;
	showcaseId?: string;
	assetId?: string;
	nvaUrl?: string;
	sourceName: string;
}

interface StudioHandoffContextSnapshot {
	storageAvailable: boolean;
	remoteUserId: string | null;
	configUserId: string | null;
	adkPath: string | null;
	adkBindingRevision: number;
	origin: string | null;
	configStorageKey: string;
	fsBackend: "bridge" | "mas" | "opfs";
	fsInstance: WebFs | null;
	webFsRevision: number;
	adkOpfsDir: string;
	abortedReason: string | null;
	originalIdentity?: StudioHandoffOriginalIdentity;
}

function extractConfigUserId(raw: string | null | undefined): string | null {
	if (!raw) return null;
	try {
		const parsed = JSON.parse(raw) as Record<string, unknown>;
		if (
			parsed &&
			typeof parsed === "object" &&
			!Array.isArray(parsed) &&
			typeof parsed.naiaUserId === "string" &&
			parsed.naiaUserId.trim()
		) {
			return parsed.naiaUserId.trim();
		}
	} catch {
		return null;
	}
	return null;
}

type LocalStorageMutationListener = (
	key: string | null,
	newValue: string | null,
) => void;

const sameTabStorageListeners = new Set<LocalStorageMutationListener>();
let storagePatchRefCount = 0;
let restoreStoragePatch: (() => void) | null = null;

function readGlobalLocalStorage(): Storage | null {
	try {
		return typeof localStorage !== "undefined" ? localStorage : null;
	} catch {
		return null;
	}
}

function notifySameTabStorageListeners(
	key: string | null,
	newValue: string | null,
): void {
	if (sameTabStorageListeners.size === 0) return;
	for (const listener of sameTabStorageListeners) {
		try {
			listener(key, newValue);
		} catch {
			// Guard listeners must never break localStorage callers.
		}
	}
}

function subscribeSameTabStorageMutations(
	listener: LocalStorageMutationListener,
): () => void {
	sameTabStorageListeners.add(listener);
	if (storagePatchRefCount === 0 && typeof Storage !== "undefined") {
		const targetProto = Storage.prototype;
		const origSetItem = targetProto.setItem;
		const origRemoveItem = targetProto.removeItem;
		const origClear = targetProto.clear;
		const origGetItem = targetProto.getItem;
		const patchedSetItem: Storage["setItem"] = function (
			this: Storage,
			key: string,
			value: string,
		): void {
			origSetItem.call(this, key, value);
			if (this === readGlobalLocalStorage()) {
				const k = String(key);
				let next: string | null;
				try {
					next = origGetItem.call(this, k);
				} catch {
					next = String(value);
				}
				notifySameTabStorageListeners(k, next);
			}
		};
		const patchedRemoveItem: Storage["removeItem"] = function (
			this: Storage,
			key: string,
		): void {
			origRemoveItem.call(this, key);
			if (this === readGlobalLocalStorage()) {
				notifySameTabStorageListeners(String(key), null);
			}
		};
		const patchedClear: Storage["clear"] = function (this: Storage): void {
			origClear.call(this);
			if (this === readGlobalLocalStorage()) {
				notifySameTabStorageListeners(null, null);
			}
		};
		targetProto.setItem = patchedSetItem;
		targetProto.removeItem = patchedRemoveItem;
		targetProto.clear = patchedClear;
		restoreStoragePatch = () => {
			if (targetProto.setItem === patchedSetItem) {
				targetProto.setItem = origSetItem;
			}
			if (targetProto.removeItem === patchedRemoveItem) {
				targetProto.removeItem = origRemoveItem;
			}
			if (targetProto.clear === patchedClear) {
				targetProto.clear = origClear;
			}
		};
	}
	storagePatchRefCount++;
	let detached = false;
	return () => {
		if (detached) return;
		detached = true;
		sameTabStorageListeners.delete(listener);
		storagePatchRefCount = Math.max(0, storagePatchRefCount - 1);
		if (storagePatchRefCount === 0 && restoreStoragePatch) {
			const restore = restoreStoragePatch;
			restoreStoragePatch = null;
			restore();
		}
	};
}

function attachHandoffContextWatcher(
	expected: StudioHandoffContextSnapshot,
): () => void {
	const handleStorageMutation = (
		key: string | null,
		newValue: string | null,
	) => {
		if (expected.abortedReason) return;
		if (key === null) {
			expected.abortedReason = "account_changed";
			return;
		}
		if (key === STUDIO_REMOTE_USER_ID_STORAGE_KEY) {
			const nextUser =
				typeof newValue === "string" && newValue.trim()
					? newValue.trim()
					: null;
			if (nextUser !== expected.remoteUserId) {
				expected.abortedReason = "account_changed";
			}
			return;
		}
		if (key === STUDIO_ADK_PATH_STORAGE_KEY) {
			const nextPath = normalizeAdkPathForGuard(newValue);
			if (nextPath !== expected.adkPath) {
				expected.abortedReason = "workspace_changed";
			}
			return;
		}
		if (key === expected.configStorageKey) {
			const nextConfigUser = extractConfigUserId(newValue);
			if (nextConfigUser !== expected.configUserId) {
				expected.abortedReason = "account_changed";
			}
		}
	};
	const detachSameTab = subscribeSameTabStorageMutations(handleStorageMutation);
	if (typeof window === "undefined" || typeof window.addEventListener !== "function") {
		return detachSameTab;
	}
	const onStorage = (ev: StorageEvent) => {
		handleStorageMutation(ev.key, ev.newValue);
	};
	window.addEventListener("storage", onStorage);
	// Named property writes and delete bypass Storage.prototype methods. A
	// same-origin, inert browsing context receives their native events, even
	// for an A -> B -> A transition wholly inside this document.
	let observer: HTMLIFrameElement | undefined;
	if (typeof document !== "undefined" && document.body?.appendChild) {
		try {
			observer = document.createElement("iframe");
			observer.hidden = true;
			observer.tabIndex = -1;
			observer.setAttribute("aria-hidden", "true");
			observer.setAttribute("title", "Storage observer");
			document.body.appendChild(observer);
			const frame = observer.contentWindow;
			// Initialise the browsing context's storage area before subscribing.
			if (frame?.localStorage) frame.addEventListener("storage", onStorage);
		} catch {
			observer?.remove();
			observer = undefined;
		}
	}
	return () => {
		window.removeEventListener("storage", onStorage);
		observer?.contentWindow?.removeEventListener("storage", onStorage);
		observer?.remove();
		detachSameTab();
	};
}

function equalByteArrays(
	a: Uint8Array | null | undefined,
	b: Uint8Array | null | undefined,
): boolean {
	if (a === b) return true;
	if (!a || !b || a.byteLength !== b.byteLength) return false;
	for (let i = 0; i < a.byteLength; i++) {
		if (a[i] !== b[i]) return false;
	}
	return true;
}

function isHandoffAbortError(err: unknown): boolean {
	const msg = err instanceof Error ? err.message : String(err);
	return (
		msg === "workspace_changed" ||
		msg === "account_changed" ||
		msg === "storage_namespace_changed" ||
		msg === "import_identity_changed"
	);
}

function normalizeAdkPathForGuard(path: string | null | undefined): string | null {
	const trimmed = typeof path === "string" ? path.trim() : "";
	return trimmed ? trimmed.replace(/[/\\]+$/, "") : null;
}

function readSafeStorageSnapshot(): {
	storageAvailable: boolean;
	remoteUserId: string | null;
	configUserId: string | null;
	adkPath: string | null;
} {
	const adkPath = normalizeAdkPathForGuard(
		(() => {
			try {
				return getAdkPath();
			} catch {
				return null;
			}
		})(),
	);
	try {
		if (typeof localStorage === "undefined") {
			return {
				storageAvailable: false,
				remoteUserId: null,
				configUserId: null,
				adkPath,
			};
		}
		const remoteRaw = localStorage.getItem(STUDIO_REMOTE_USER_ID_STORAGE_KEY);
		const remoteUserId =
			typeof remoteRaw === "string" && remoteRaw.trim()
				? remoteRaw.trim()
				: null;
		const configUserId = extractConfigUserId(
			localStorage.getItem(CONFIG_STORAGE_KEY),
		);
		return {
			storageAvailable: true,
			remoteUserId,
			configUserId,
			adkPath,
		};
	} catch {
		return {
			storageAvailable: false,
			remoteUserId: null,
			configUserId: null,
			adkPath,
		};
	}
}

function readSafeFsSnapshot(): {
	fsBackend: "bridge" | "mas" | "opfs";
	fsInstance: WebFs | null;
} {
	const fsBackend: "bridge" | "mas" | "opfs" = isLocalBridgeWebFsActive()
		? "bridge"
		: isMasAdkWebFsActive()
			? "mas"
			: "opfs";
	let fsInstance: WebFs | null = null;
	try {
		fsInstance = getWebFs();
	} catch {
		fsInstance = null;
	}
	return { fsBackend, fsInstance };
}

function resolveHandoffOrigin(shellOrigin?: string): string | null {
	if (typeof shellOrigin === "string" && shellOrigin.trim()) {
		return shellOrigin.trim();
	}
	if (typeof window !== "undefined" && typeof window.location?.origin === "string") {
		return window.location.origin;
	}
	return null;
}

function captureHandoffContext(
	shellOrigin?: string,
	originalIdentity?: StudioHandoffOriginalIdentity,
): StudioHandoffContextSnapshot {
	const storage = readSafeStorageSnapshot();
	const fs = readSafeFsSnapshot();
	return {
		...storage,
		adkBindingRevision: getAdkBindingRevision(),
		origin: resolveHandoffOrigin(shellOrigin),
		configStorageKey: CONFIG_STORAGE_KEY,
		fsBackend: fs.fsBackend,
		fsInstance: fs.fsInstance,
		webFsRevision: getWebFsRevision(),
		adkOpfsDir: WEB_ADK_OPFS_DIR,
		abortedReason: null,
		...(originalIdentity ? { originalIdentity } : {}),
	};
}

function sameOriginalIdentity(
	a: StudioHandoffOriginalIdentity,
	b: StudioHandoffOriginalIdentity,
): boolean {
	return (
		a.cardName === b.cardName &&
		a.rawThemeId === b.rawThemeId &&
		a.rawShowcaseId === b.rawShowcaseId &&
		a.themeId === b.themeId &&
		a.showcaseId === b.showcaseId &&
		a.assetId === b.assetId &&
		a.nvaUrl === b.nvaUrl &&
		a.sourceName === b.sourceName
	);
}

function assertHandoffContext(
	expected: StudioHandoffContextSnapshot,
	shellOrigin?: string,
	currentIdentity?: StudioHandoffOriginalIdentity,
): void {
	if (expected.abortedReason) {
		throw new Error(expected.abortedReason);
	}
	const currentStorage = readSafeStorageSnapshot();
	if (
		currentStorage.adkPath !== expected.adkPath ||
		getAdkBindingRevision() !== expected.adkBindingRevision
	) {
		throw new Error("workspace_changed");
	}
	const currentFs = readSafeFsSnapshot();
	const currentOrigin = resolveHandoffOrigin(shellOrigin);
	if (
		currentStorage.storageAvailable !== expected.storageAvailable ||
		currentOrigin !== expected.origin ||
		CONFIG_STORAGE_KEY !== expected.configStorageKey ||
		currentFs.fsBackend !== expected.fsBackend ||
		currentFs.fsInstance !== expected.fsInstance ||
		getWebFsRevision() !== expected.webFsRevision ||
		WEB_ADK_OPFS_DIR !== expected.adkOpfsDir
	) {
		throw new Error("storage_namespace_changed");
	}
	if (
		currentStorage.remoteUserId !== expected.remoteUserId ||
		currentStorage.configUserId !== expected.configUserId
	) {
		throw new Error("account_changed");
	}
	if (
		expected.originalIdentity &&
		currentIdentity &&
		!sameOriginalIdentity(expected.originalIdentity, currentIdentity)
	) {
		throw new Error("import_identity_changed");
	}
}

export async function writeVoiceRefToOpfs(
	filename: string,
	bytes: Uint8Array,
	chooseDestination?: (
		exists: (name: string) => Promise<boolean>,
	) => Promise<string>,
	options?: {
		fs?: WebFs;
		adkOpfsDir?: string;
		assertBeforeCommit?: () => void;
		onBeforeWrite?: (
			info: ImportWebWorkspaceFileBeforeWriteInfo,
		) => Promise<void> | void;
		onFileWritten?: (info: {
			opfsPath: string;
			relPath: string;
			existedBefore: boolean;
			fs: WebFs;
		}) => void;
	},
): Promise<string> {
	return withWorkspaceImportLock(async () => {
		options?.assertBeforeCommit?.();
		const fs = options?.fs ?? getWebFs();
		const relDir = resolveHandoffOpfsPath(
			"naia-settings/voice-ref",
			options?.adkOpfsDir,
		);
		await fs.ensureDir(relDir);
		options?.assertBeforeCommit?.();
		let destination = filename;
		if (chooseDestination) {
			let listedNames: Set<string> | null = null;
			try {
				if (typeof fs.listItems === "function") {
					const items = await fs.listItems(relDir);
					listedNames = new Set(items.map((item) => item.name.toLowerCase()));
				} else if (typeof fs.listEntries === "function") {
					const entries = await fs.listEntries(relDir);
					listedNames = new Set(entries.map((entry) => entry.toLowerCase()));
				}
			} catch {
				listedNames = null;
			}
			const liveExists = async (candidate: string): Promise<boolean> => {
				if (listedNames !== null) {
					return listedNames.has(candidate.toLowerCase());
				}
				return fs.exists(`${relDir}/${candidate}`);
			};
			destination = await chooseDestination(liveExists);
			if (
				!destination ||
				destination === "." ||
				destination === ".." ||
				destination.includes("/") ||
				destination.includes("\\") ||
				destination.includes("\0")
			) {
				throw new Error(`invalid_voice_ref_destination:${destination}`);
			}
		}
		options?.assertBeforeCommit?.();
		const destRel = resolveHandoffOpfsPath(
			`naia-settings/voice-ref/${destination}`,
			options?.adkOpfsDir,
		);
		const opfsPath = `${WEB_ADK_PATH}/naia-settings/voice-ref/${destination}`;
		const existed = await fs.exists(destRel);
		let prevBytes: Uint8Array | null = null;
		if (existed && options?.onBeforeWrite && typeof fs.readBytes === "function") {
			try {
				prevBytes = await fs.readBytes(destRel);
			} catch (err) {
				throw new Error(
					`handoff_backup_failed:${err instanceof Error ? err.message : String(err)}`,
				);
			}
			if (prevBytes === null) {
				throw new Error("handoff_backup_failed:unreadable_existing_file");
			}
		}
		if (options?.onBeforeWrite) {
			await options.onBeforeWrite({
				opfsPath,
				relPath: destRel,
				existedBefore: existed,
				prevBytes,
				nextBytes: bytes,
				fs,
			});
			options?.assertBeforeCommit?.();
		}
		let writeCommitted = false;
		// Preserve caller's `assertBeforeCommit` identity when `onBeforeWrite` is
		// supplied so an outer `registerWriteCommitHook` (in handoff transactions)
		// correlates commit notifications directly through `fs.writeBytes`.
		const writeAssertBeforeCommit = options?.onBeforeWrite
			? options.assertBeforeCommit
			: options?.assertBeforeCommit
				? () => {
						options.assertBeforeCommit?.();
					}
				: undefined;
		const unregisterCommitHook = options?.onBeforeWrite
			? () => {}
			: registerWriteCommitHook(writeAssertBeforeCommit, (committedPath) => {
					if (committedPath === destRel) writeCommitted = true;
				});
		try {
			await fs.writeBytes(destRel, bytes, {
				...(writeAssertBeforeCommit
					? { assertBeforeCommit: writeAssertBeforeCommit }
					: {}),
				onCommitted: () => {
					writeCommitted = true;
				},
			});
			writeCommitted = true;
		} catch (error) {
			if (writeCommitted && !existed && !options?.onBeforeWrite) {
				const currentBytes = await fs.readBytes?.(destRel).catch(() => null);
				if (currentBytes !== null && equalByteArrays(currentBytes, bytes)) {
					await fs.removeFile?.(destRel, { userInitiated: true }).catch(() => {});
				}
			}
			throw error;
		} finally {
			unregisterCommitHook();
		}
		options?.onFileWritten?.({
			opfsPath,
			relPath: destRel,
			existedBefore: existed,
			fs,
		});
		options?.assertBeforeCommit?.();
		return opfsPath;
	});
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

interface StudioAssetOwnershipSets {
	nva: AssetFilenameOwnership;
	background: AssetFilenameOwnership;
	voiceRef: AssetFilenameOwnership;
}

interface DownloadedStudioBackground {
	bgId: string;
	uniqueSafeId: string;
	ext: string;
	mime: string;
	bytes: Uint8Array<ArrayBuffer>;
}

interface DownloadedStudioAssets {
	backgrounds: DownloadedStudioBackground[];
	legacyBackground?: {
		ext: string;
		mime: string;
		bytes: Uint8Array<ArrayBuffer>;
	};
	nva?: {
		revSlug?: string;
		bytes: Uint8Array<ArrayBuffer>;
	};
	voiceRef?: {
		ext: string;
		bytes: Uint8Array<ArrayBuffer>;
	};
}

async function downloadRemoteStudioAssets(
	hint: StudioCardAvatarHint,
	fetchFn?: typeof fetch,
	shellOrigin?: string,
): Promise<DownloadedStudioAssets> {
	const result: DownloadedStudioAssets = { backgrounds: [] };
	if (!fetchFn || !isWebSettingsAssetImportSupported()) {
		return result;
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
					bytes,
				);
				const baseSafeId = sanitizeSafeIdentifier(bg.id, 40) ?? `bg_${i + 1}`;
				const uniqueSafeId = usedBgNames.has(baseSafeId)
					? `${baseSafeId}_${i + 1}`
					: baseSafeId;
				usedBgNames.add(uniqueSafeId);
				const isVideo = ext === "mp4" || ext === "webm" || ext === "mov";
				const mime = isVideo
					? `video/${ext === "mov" ? "quicktime" : ext}`
					: `image/${ext === "jpg" ? "jpeg" : ext}`;
				result.backgrounds.push({
					bgId: bg.id,
					uniqueSafeId,
					ext,
					mime,
					bytes,
				});
			} catch (err) {
				Logger.warn("StudioHandoff", "remote background OPFS cache skipped", {
					id: bg.id,
					error: err instanceof Error ? err.message : String(err),
				});
			}
		}
	}

	// Legacy single remote or same-origin relative `background_video` URL (without backgrounds[])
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
							bytes,
						);
						const isVideo = ext === "mp4" || ext === "webm" || ext === "mov";
						const mime = isVideo
							? `video/${ext === "mov" ? "quicktime" : ext}`
							: `image/${ext === "jpg" ? "jpeg" : ext}`;
						result.legacyBackground = { ext, mime, bytes };
					}
				}
			} catch (err) {
				Logger.warn("StudioHandoff", "legacy remote background cache skipped", {
					error: err instanceof Error ? err.message : String(err),
				});
			}
		}
	}

	if (hint.nvaUrl) {
		const trustedNva = isTrustedCharacterHandoffUrl(
			hint.nvaUrl,
			effectiveShellOrigin,
		);
		if (trustedNva) {
			try {
				let inlineNva = ensureStudioDownloadInlineParam(trustedNva);
				if (hint.assetRevision && !inlineNva.searchParams.has("rev")) {
					const withRev = new URL(inlineNva.toString());
					withRev.searchParams.set("rev", hint.assetRevision);
					inlineNva = withRev;
				}
				const res = await fetchFn(inlineNva.toString(), {
					cache: "no-store",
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
						const revSlug = hint.assetRevision
							? (normalizeSafeStudioId(hint.assetRevision, 58) ??
								hash64Hex(hint.assetRevision))
							: undefined;
						result.nva = { revSlug, bytes };
					}
				}
			} catch (err) {
				Logger.warn("StudioHandoff", "remote NVA OPFS cache skipped", {
					error: err instanceof Error ? err.message : String(err),
				});
			}
		}
	}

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
						result.voiceRef = {
							ext: guessVoiceRefExt(trustedVoice.pathname),
							bytes,
						};
					}
				}
			} catch (err) {
				Logger.warn("StudioHandoff", "remote voice_ref OPFS cache skipped", {
					error: err instanceof Error ? err.message : String(err),
				});
			}
		}
	}

	return result;
}

interface AssetTxJournalEntry {
	relPath: string;
	existedBefore: boolean;
	prevBytes: Uint8Array | null;
	nextBytes: Uint8Array;
	fs: WebFs;
	/**
	 * True only after this transaction's `writeBytes` actually committed to
	 * `relPath` (atomic `move()` / `close()` succeeded). Uncommitted entries
	 * must never delete or overwrite a concurrent file on rollback even when
	 * the concurrent file happens to hold identical bytes.
	 */
	committed: boolean;
	backupPath?: string;
}

async function persistDownloadedStudioAssetsToOpfs(
	hint: StudioCardAvatarHint,
	downloaded: DownloadedStudioAssets,
	themePrefix: string,
	ownership: StudioAssetOwnershipSets,
	assertBeforeCommit?: () => void,
	assetJournal?: AssetTxJournalEntry[],
	originFs?: WebFs | null,
	adkOpfsDir?: string,
	backupDir?: string,
	backupPaths?: string[],
): Promise<{
	cachedBackgrounds: Map<string, string>;
	cachedLegacyBackground?: string;
	cachedNvaModel?: string;
	cachedVoiceRef?: string;
	nvaCacheFailed: boolean;
}> {
	const cachedBackgrounds = new Map<string, string>();
	if (!isWebSettingsAssetImportSupported()) {
		return { cachedBackgrounds, nvaCacheFailed: !!hint.nvaUrl };
	}
	const isFatalAssetError = (err: unknown): boolean => {
		if (isHandoffAbortError(err)) return true;
		const msg = err instanceof Error ? err.message : String(err);
		return msg.startsWith("handoff_backup_failed:");
	};
	let backupSeq = 0;
	let activeJournalEntry: AssetTxJournalEntry | null = null;
	// Dedicated guard wrapper per invocation so `registerWriteCommitHook`
	// correlates commit notifications through `web-workspace-files.ts` (which
	// forwards only `assertBeforeCommit` to `fs.writeBytes`).
	const txAssertBeforeCommit = () => {
		assertBeforeCommit?.();
	};
	const unregisterCommitHook = registerWriteCommitHook(
		txAssertBeforeCommit,
		(committedPath) => {
			if (activeJournalEntry && committedPath === activeJournalEntry.relPath) {
				activeJournalEntry.committed = true;
			}
		},
	);
	const onBeforeWrite = async (
		info: ImportWebWorkspaceFileBeforeWriteInfo,
	): Promise<void> => {
		assertBeforeCommit?.();
		const entry: AssetTxJournalEntry = {
			relPath: info.relPath,
			existedBefore: info.existedBefore,
			prevBytes: info.prevBytes ? new Uint8Array(info.prevBytes) : null,
			nextBytes: new Uint8Array(info.nextBytes),
			fs: info.fs,
			committed: false,
		};
		if (info.existedBefore && info.prevBytes && backupDir) {
			const backupPath = `${backupDir}/asset-${backupSeq++}.bak`;
			entry.backupPath = backupPath;
			backupPaths?.push(backupPath);
			try {
				await info.fs.writeBytes(backupPath, info.prevBytes, {
					...(assertBeforeCommit ? { assertBeforeCommit } : {}),
				});
			} catch (err) {
				if (isHandoffAbortError(err)) throw err;
				throw new Error(
					`handoff_backup_failed:${err instanceof Error ? err.message : String(err)}`,
				);
			}
		}
		activeJournalEntry = entry;
		assetJournal?.push(entry);
	};
	const onFileWritten = (info: {
		opfsPath: string;
		relPath: string;
		existedBefore: boolean;
		fs: WebFs;
	}): void => {
		if (activeJournalEntry && info.relPath === activeJournalEntry.relPath) {
			activeJournalEntry.committed = true;
		}
	};
	const sharedWriteOpts = {
		...(originFs ? { fs: originFs } : {}),
		...(adkOpfsDir ? { adkOpfsDir } : {}),
		assertBeforeCommit: txAssertBeforeCommit,
		onBeforeWrite,
		onFileWritten,
	};

	try {
	// Persist the NVA archive FIRST. If a requested NVA fails to download or
	// cache, abort before writing any voice reference or background bytes so
	// existing OPFS reference files are never overwritten by a failed handoff.
	let cachedNvaModel: string | undefined;
	if (hint.nvaUrl) {
		if (!downloaded.nva) return { cachedBackgrounds, nvaCacheFailed: true };
		assertBeforeCommit?.();
		try {
			const plan = await createAssetDestinationPlan(
				themePrefix,
				downloaded.nva.revSlug,
				"nva",
				ownership.nva,
				96,
				originFs,
				adkOpfsDir,
			);
			const nvaFile = new File([downloaded.nva.bytes], plan.preferred, {
				type: "application/octet-stream",
			});
			const opfsNvaPath = await importWebSettingsAsset("nva-files", nvaFile, {
				replace: true,
				...(plan.chooseDestination
					? { chooseDestination: plan.chooseDestination }
					: {}),
				...sharedWriteOpts,
			});
			const storedLeaf = leafLower(opfsNvaPath);
			if (storedLeaf) ownership.nva.reserved.add(storedLeaf);
			cachedNvaModel = opfsNvaPath.split("/").pop() ?? plan.preferred;
		} catch (err) {
			if (isFatalAssetError(err)) throw err;
			Logger.warn("StudioHandoff", "remote NVA OPFS cache skipped", {
				error: err instanceof Error ? err.message : String(err),
			});
		} finally {
			activeJournalEntry = null;
		}
		if (!cachedNvaModel) return { cachedBackgrounds, nvaCacheFailed: true };
	}

	for (const bg of downloaded.backgrounds) {
		assertBeforeCommit?.();
		try {
			const plan = await createAssetDestinationPlan(
				themePrefix,
				bg.uniqueSafeId,
				bg.ext,
				ownership.background,
				96,
				originFs,
				adkOpfsDir,
			);
			const file = new File([bg.bytes], plan.preferred, { type: bg.mime });
			const opfsPath = await importWebSettingsAsset("background", file, {
				...(plan.chooseDestination
					? { chooseDestination: plan.chooseDestination }
					: {}),
				...sharedWriteOpts,
			});
			const storedLeaf = leafLower(opfsPath);
			if (storedLeaf) ownership.background.reserved.add(storedLeaf);
			cachedBackgrounds.set(bg.bgId, opfsPath);
		} catch (err) {
			if (isFatalAssetError(err)) throw err;
			Logger.warn("StudioHandoff", "remote background OPFS cache skipped", {
				id: bg.bgId,
				error: err instanceof Error ? err.message : String(err),
			});
		} finally {
			activeJournalEntry = null;
		}
	}

	let cachedLegacyBackground: string | undefined;
	if (downloaded.legacyBackground) {
		assertBeforeCommit?.();
		try {
			const plan = await createAssetDestinationPlan(
				themePrefix,
				"bg",
				downloaded.legacyBackground.ext,
				ownership.background,
				96,
				originFs,
				adkOpfsDir,
			);
			const file = new File([downloaded.legacyBackground.bytes], plan.preferred, {
				type: downloaded.legacyBackground.mime,
			});
			cachedLegacyBackground = await importWebSettingsAsset("background", file, {
				...(plan.chooseDestination
					? { chooseDestination: plan.chooseDestination }
					: {}),
				...sharedWriteOpts,
			});
			const storedLeaf = leafLower(cachedLegacyBackground);
			if (storedLeaf) ownership.background.reserved.add(storedLeaf);
		} catch (err) {
			if (isFatalAssetError(err)) throw err;
			Logger.warn("StudioHandoff", "legacy remote background cache skipped", {
				error: err instanceof Error ? err.message : String(err),
			});
		} finally {
			activeJournalEntry = null;
		}
	}

	let cachedVoiceRef: string | undefined;
	if (downloaded.voiceRef) {
		assertBeforeCommit?.();
		try {
			const plan = await createAssetDestinationPlan(
				themePrefix,
				"voice-ref",
				downloaded.voiceRef.ext,
				ownership.voiceRef,
				96,
				originFs,
				adkOpfsDir,
			);
			cachedVoiceRef = await writeVoiceRefToOpfs(
				plan.preferred,
				downloaded.voiceRef.bytes,
				plan.chooseDestination,
				sharedWriteOpts,
			);
			const storedLeaf = leafLower(cachedVoiceRef);
			if (storedLeaf) ownership.voiceRef.reserved.add(storedLeaf);
		} catch (err) {
			if (isFatalAssetError(err)) throw err;
			Logger.warn("StudioHandoff", "remote voice_ref OPFS cache skipped", {
				error: err instanceof Error ? err.message : String(err),
			});
		} finally {
			activeJournalEntry = null;
		}
	}

	return {
		cachedBackgrounds,
		cachedLegacyBackground,
		cachedNvaModel,
		cachedVoiceRef,
		nvaCacheFailed: false,
	};
	} finally {
		activeJournalEntry = null;
		unregisterCommitHook();
	}
}

export interface ApplyStudioCardOptions {
	fetchImpl?: typeof fetch;
	shellOrigin?: string;
	/** Internal: origin context captured at the start of `consumePendingStudioCharacterCard`. */
	__originContext?: StudioHandoffContextSnapshot;
	claimedSeq?: number;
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
	staleRejected?: boolean;
	supersededActive?: boolean;
	invalidAssetUrl?: boolean;
	invalidAssetError?: string;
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
	staleRejected?: boolean;
	supersededActive?: boolean;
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
		...(applied.staleRejected ? { staleRejected: true as const } : {}),
		...(applied.supersededActive ? { supersededActive: true as const } : {}),
	};
}

export async function applyNormalizedCharacterCardToWebShell(
	card: NormalizedCharacterCard,
	sourceBase64?: string,
	sourceName = "studio-character.json",
	options?: ApplyStudioCardOptions,
): Promise<AppliedStudioCardResult> {
	const locale = getLocale();
	const studioHint = extractStudioCardExtensions(card, options?.shellOrigin);

	// Reject explicitly provided but untrusted/invalid asset URLs immediately
	// before claiming intent, fetching any asset, writing OPFS, or changing
	// any voice, theme, card, or active slot.
	if (
		studioHint.invalidNvaUrl !== undefined ||
		studioHint.invalidVoiceRefUrl !== undefined
	) {
		Logger.warn("StudioHandoff", "invalid or conflicting asset URL; handoff rejected", {
			themeId: studioHint.themeId,
			hasInvalidNvaUrl: studioHint.invalidNvaUrl !== undefined,
			hasInvalidVoiceRefUrl: studioHint.invalidVoiceRefUrl !== undefined,
			error:
				studioHint.invalidNvaError ?? studioHint.invalidVoiceRefError,
		});
		return {
			cardId: "",
			name: "",
			greeting: "",
			...(studioHint.themeId ? { themeId: studioHint.themeId } : {}),
			...(studioHint.applyMode ? { applyMode: studioHint.applyMode } : {}),
			...(studioHint.invalidNvaUrl !== undefined
				? { nvaCacheFailed: true }
				: {}),
			invalidAssetUrl: true,
			invalidAssetError:
				studioHint.invalidNvaUrl !== undefined
					? (studioHint.invalidNvaError ?? "untrusted_nva_url")
					: (studioHint.invalidVoiceRefError ?? "untrusted_voice_ref_url"),
		};
	}

	const isAddSlot = studioHint.applyMode === "add_slot";
	const normalizedCardName = card.name.trim().toLowerCase();
	const incomingRaw = extractRawStudioIdentity(card.rawJson);
	const originalIdentity: StudioHandoffOriginalIdentity = {
		cardName: card.name,
		rawThemeId: incomingRaw.rawThemeId,
		rawShowcaseId: incomingRaw.rawShowcaseId,
		themeId: studioHint.themeId,
		showcaseId: studioHint.showcaseId,
		assetId: studioHint.assetId,
		nvaUrl: studioHint.nvaUrl,
		sourceName,
	};
	const originContext: StudioHandoffContextSnapshot = options?.__originContext
		? options.__originContext
		: captureHandoffContext(options?.shellOrigin, originalIdentity);
	if (!originContext.originalIdentity) {
		originContext.originalIdentity = originalIdentity;
	}
	const detachWatcher = options?.__originContext
		? () => {}
		: attachHandoffContextWatcher(originContext);
	const originFs = originContext.fsInstance;
	const originAdkOpfsDir = originContext.adkOpfsDir;
	const originReadOpts: ReadNaiaConfigOptions | undefined =
		originFs || originAdkOpfsDir
			? {
					...(originFs ? { fs: originFs } : {}),
					...(originAdkOpfsDir ? { adkOpfsDir: originAdkOpfsDir } : {}),
				}
			: undefined;
	const assertCurrentHandoff = () =>
		assertHandoffContext(originContext, options?.shellOrigin, originalIdentity);
	const phase0TargetKeys = computePhase0TargetKeys(
		studioHint,
		incomingRaw,
		normalizedCardName,
	);

	// Phase 0: Reuse the sequence number claimed at handoff entry (before any
	// remote card JSON/PNG download), or claim one now for direct callers.
	const claimedSeq =
		typeof options?.claimedSeq === "number" &&
		Number.isFinite(options.claimedSeq) &&
		options.claimedSeq > 0
			? Math.floor(options.claimedSeq)
			: await claimStudioHandoffSeq();

	try {
	// Phase 1: Download remote asset bytes outside cross-tab locks so slow
	// network I/O never blocks other tabs. All ownership resolution, filename
	// allocation, OPFS writes, and config commits happen in Phase 2 against
	// fresh state inside STUDIO_HANDOFF_LOCK (+ IMPORT_LOCK / CONFIG_LOCK).
	const downloadedAssets = await downloadRemoteStudioAssets(
		studioHint,
		options?.fetchImpl,
		options?.shellOrigin,
	);
	assertCurrentHandoff();

	const committed = await withStudioHandoffLock(async () => {
		assertCurrentHandoff();
		const txId = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
		const backupDir = resolveHandoffOpfsPath(
			`naia-settings/.handoff-tx/${txId}`,
			originAdkOpfsDir,
		);
		const backupPaths: string[] = [];
		const assetJournal: AssetTxJournalEntry[] = [];
		const uiRollbackInfos: UiConfigRollbackInfo[] = [];
		const configRollbackInfos: ConfigJsonRollbackInfo[] = [];
		const rollbackAssets = async () => {
			if (assetJournal.length === 0) return;
			await withWorkspaceImportLock(async () => {
				for (let i = assetJournal.length - 1; i >= 0; i--) {
					const entry = assetJournal[i];
					if (!entry.committed) {
						continue;
					}
					const fs = entry.fs;
					try {
						const currentBytes = (await fs.readBytes?.(entry.relPath).catch(() => null)) ?? null;
						if (!entry.existedBefore) {
							// Only remove a newly created file that THIS transaction actually
							// committed and that still holds the bytes we wrote.
							if (currentBytes !== null && equalByteArrays(currentBytes, entry.nextBytes)) {
								await fs
									.removeFile?.(entry.relPath, { userInitiated: true })
									.catch(() => {});
							}
							continue;
						}
						// Existing file overwritten on reimport: restore only if THIS
						// transaction committed and the file still holds the exact bytes
						// written by this transaction.
						if (entry.prevBytes === null) continue;
						if (currentBytes !== null && equalByteArrays(currentBytes, entry.prevBytes)) {
							continue;
						}
						if (currentBytes !== null && equalByteArrays(currentBytes, entry.nextBytes)) {
							await fs
								.writeBytes(entry.relPath, entry.prevBytes, { userInitiated: true })
								.catch(() => {});
						}
					} catch {
						// Best-effort rollback on captured original adapter.
					}
				}
				assetJournal.length = 0;
			}).catch(() => {});
		};
		const rollbackConfigs = async () => {
			for (let i = uiRollbackInfos.length - 1; i >= 0; i--) {
				await rollbackUiConfigIfNeeded(uiRollbackInfos[i]);
			}
			for (let i = configRollbackInfos.length - 1; i >= 0; i--) {
				await rollbackConfigIfNeeded(configRollbackInfos[i]);
			}
		};
		const cleanupBackupDir = async () => {
			if (!originFs || backupPaths.length === 0) return;
			try {
				for (const bp of backupPaths.splice(0)) {
					await originFs
						.removeFile?.(bp, { userInitiated: true })
						.catch((err) => {
							Logger.warn("WebStudioHandoff", "Failed to remove handoff backup file", {
								path: bp,
								error: err instanceof Error ? err.message : String(err),
							});
						});
				}
				await originFs
					.removeDir?.(backupDir, { userInitiated: true })
					.catch((err) => {
						Logger.warn("WebStudioHandoff", "Failed to remove handoff backup dir", {
							backupDir,
							error: err instanceof Error ? err.message : String(err),
						});
					});
				const txRoot = resolveHandoffOpfsPath(
					"naia-settings/.handoff-tx",
					originAdkOpfsDir,
				);
				const remaining = await originFs.listEntries?.(txRoot).catch(() => null);
				if (remaining && remaining.length === 0) {
					await originFs
						.removeDir?.(txRoot, { userInitiated: true })
						.catch((err) => {
							Logger.warn("WebStudioHandoff", "Failed to remove empty handoff tx root", {
								txRoot,
								error: err instanceof Error ? err.message : String(err),
							});
						});
				}
			} catch (err) {
				Logger.warn("WebStudioHandoff", "Handoff backup cleanup failed", {
					backupDir,
					error: err instanceof Error ? err.message : String(err),
				});
			}
		};
		try {
		const existing = await loadFreshConfigForHandoff(originReadOpts);
		assertCurrentHandoff();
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
		const currentThemes = readCharacterThemes(
			existing?.uiPreferences?.b2cNvaThemes,
		);

		// Re-applying the same Studio origin refreshes its slot in place instead
		// of piling up duplicates — regardless of `apply_mode`. Distinct
		// characters or themes still land in their own slots.
		// Resolve `sameStudioSlot` across ALL slots (INCLUDING showcase slots) and
		// allocate the final unique `themeId` BEFORE persisting any asset so
		// retries, showcase refreshes, and occupied fallback IDs never overwrite
		// another owner's archive or theme.
		const sameStudioSlot =
			(studioHint.showcaseId
				? currentLibrary.find((c) =>
						matchesShowcaseSlot(c, studioHint.showcaseId, incomingRaw),
					)
				: undefined) ??
			(studioHint.themeId
				? findMatchingThemeSlot(
						currentLibrary.filter(
							(c) => !c.showcaseId && !studioHint.showcaseId,
						),
						studioHint.themeId,
						incomingRaw,
						{ assetId: studioHint.assetId, nvaUrl: studioHint.nvaUrl },
					)
				: undefined) ??
			(studioHint.showcaseId || studioHint.themeId
				? undefined
				: currentLibrary.find((c) => {
						if (c.showcaseId) return false;
						// Never let a standalone avatar (or an add_slot without theme_id)
						// overwrite an explicit theme slot sharing the same avatar/asset.
						if (c.themeId) {
							if (!isAddSlot || !isGeneratedStudioThemeSlot(c)) {
								return false;
							}
						}
						if (studioHint.assetId && c.assetId)
							return c.assetId === studioHint.assetId;
						if (studioHint.nvaUrl || c.nvaUrl) {
							return !!studioHint.nvaUrl && studioHint.nvaUrl === c.nvaUrl;
						}
						if (!c.themeId && studioHint.nvaModel && c.nvaModel) {
							return studioHint.nvaModel === c.nvaModel;
						}
						return (
							!studioHint.assetId &&
							!c.assetId &&
							!!normalizedCardName &&
							c.name.trim().toLowerCase() === normalizedCardName
						);
					}));

		// Check ownership across EVERY card slot (including all showcases) and
		// EVERY theme (including orphan themes with no card pointing to them).
		const themeIdOwnedByOtherCard = (id: string) =>
			currentLibrary.some(
				(c) => c.themeId === id && c.id !== sameStudioSlot?.id,
			);
		const existingThemeIds = new Set(currentThemes.map((t) => t.id));
		const isThemeIdTakenByOther = (id: string) =>
			themeIdOwnedByOtherCard(id) ||
			(existingThemeIds.has(id) &&
				!(sameStudioSlot?.themeId === id && !themeIdOwnedByOtherCard(id)));

		const ownsThemeId = Boolean(
			sameStudioSlot?.themeId &&
				!themeIdOwnedByOtherCard(sameStudioSlot.themeId),
		);
		const existingTheme = ownsThemeId
			? currentThemes.find((t) => t.id === sameStudioSlot!.themeId)
			: studioHint.themeId && !isThemeIdTakenByOther(studioHint.themeId)
				? currentThemes.find((t) => t.id === studioHint.themeId)
				: undefined;

		const baseThemePrefix = studioThemePrefix(studioHint, card.name);
		let allocatedThemeId: string | undefined;
		if (isAddSlot || studioHint.themeId) {
			if (ownsThemeId) {
				allocatedThemeId = sameStudioSlot!.themeId;
			} else if (studioHint.themeId) {
				allocatedThemeId = allocateDeterministicThemeId(
					studioHint.themeId,
					incomingRaw.rawThemeId,
					isThemeIdTakenByOther,
				);
			} else {
				const baseThemeId = `studio-theme-${baseThemePrefix}`;
				allocatedThemeId = allocateDeterministicThemeId(
					baseThemeId,
					card.name,
					isThemeIdTakenByOther,
				);
			}
		}

		// Reject stale late results BEFORE any OPFS write or config mutation.
		const seqState = readHandoffSeqState();
		const allTargetKeys = collectAllTargetKeys(
			phase0TargetKeys,
			sameStudioSlot?.id,
			allocatedThemeId,
			incomingRaw.rawThemeId,
		);
		const latestTargetSeq = allTargetKeys.reduce(
			(max, key) => Math.max(max, seqState.targetCommittedSeq[key] ?? 0),
			0,
		);
		const preservedNvaModel =
			sameStudioSlot &&
			[sameStudioSlot.nvaModel, existingTheme?.nvaModel].find(
				(m): m is string =>
					typeof m === "string" && SAFE_NVA_MODEL_RE.test(m),
			);
		if (claimedSeq < seqState.resetCommittedSeq || claimedSeq < latestTargetSeq) {
			Logger.warn("StudioHandoff", "stale handoff rejected before commit", {
				claimedSeq,
				latestTargetSeq,
				resetCommittedSeq: seqState.resetCommittedSeq,
				themeId: allocatedThemeId,
			});
			return {
				rejected: true as const,
				staleRejected: true,
				nvaCacheFailed: Boolean(studioHint.nvaUrl && !downloadedAssets.nva),
				cardId: sameStudioSlot?.id ?? "",
				name: "",
				greeting: "",
				createdThemeId: sameStudioSlot?.themeId,
				effectiveNvaModel: preservedNvaModel,
				ttsEnabled: existing?.ttsEnabled ?? true,
				resolvedScenes: [] as CharacterThemeBackground[],
				safeThemeDefaultBg: undefined as string | undefined,
				preservedThemeScenes: [] as CharacterThemeBackground[],
				preservedThemeDefaultBg: undefined as string | undefined,
				hasAssetsChanged: false,
				supersededActive: false,
			};
		}

		const isSupersededActive = claimedSeq < seqState.activeCommittedSeq;

		// Reject failed remote NVA downloads BEFORE persisting voiceRef/background
		// bytes or changing any theme, voice, card, fallback NVA, or active slot.
		if (studioHint.nvaUrl && !downloadedAssets.nva) {
			Logger.warn("StudioHandoff", "NVA download failed; handoff rejected", {
				themeId: allocatedThemeId,
				hasOwnedSlot: Boolean(sameStudioSlot),
			});
			return {
				rejected: true as const,
				staleRejected: false,
				nvaCacheFailed: true,
				cardId: sameStudioSlot?.id ?? "",
				name: sameStudioSlot?.name ?? existingTheme?.name ?? "",
				greeting: sameStudioSlot?.greeting ?? "",
				createdThemeId: existingTheme?.id ?? sameStudioSlot?.themeId,
				effectiveNvaModel: preservedNvaModel,
				ttsEnabled: existing?.ttsEnabled ?? true,
				resolvedScenes: [] as CharacterThemeBackground[],
				safeThemeDefaultBg: undefined as string | undefined,
				preservedThemeScenes: [] as CharacterThemeBackground[],
				preservedThemeDefaultBg: undefined as string | undefined,
				hasAssetsChanged: false,
				supersededActive: false,
			};
		}

		const themePrefix =
			allocatedThemeId && studioHint.themeId
				? studioThemePrefix(
						{ ...studioHint, themeId: allocatedThemeId },
						card.name,
					)
				: allocatedThemeId &&
					  !studioHint.themeId &&
					  allocatedThemeId !== `studio-theme-${baseThemePrefix}`
					? studioThemePrefix({ themeId: allocatedThemeId }, card.name)
					: baseThemePrefix;

		// Build file-level ownership sets across ALL other slots, ALL other themes,
		// active config refs, and live OPFS directories so bare legacy filenames
		// (e.g. `luna__v1.nva`) and unowned files are never overwritten.
		const otherOwnedNva = new Set<string>();
		const otherOwnedBg = new Set<string>();
		const otherOwnedVoiceRef = new Set<string>();
		const ownNva = new Set<string>();
		const ownBg = new Set<string>();
		const ownVoiceRef = new Set<string>();
		const addRef = (target: Set<string>, value: string | undefined) => {
			const leaf = leafLower(value);
			if (leaf) target.add(leaf);
		};

		for (const c of currentLibrary) {
			if (sameStudioSlot && c.id === sameStudioSlot.id) {
				addRef(ownNva, c.nvaModel);
			} else {
				addRef(otherOwnedNva, c.nvaModel);
			}
		}
		for (const t of currentThemes) {
			const isOwnTheme = Boolean(
				ownsThemeId && t.id === sameStudioSlot?.themeId,
			);
			if (isOwnTheme) {
				addRef(ownNva, t.nvaModel);
				addRef(ownBg, t.backgroundVideo);
				for (const bg of t.backgrounds ?? []) addRef(ownBg, bg.file);
				addRef(ownVoiceRef, t.voiceRef);
			} else {
				addRef(otherOwnedNva, t.nvaModel);
				addRef(otherOwnedBg, t.backgroundVideo);
				for (const bg of t.backgrounds ?? []) addRef(otherOwnedBg, bg.file);
				addRef(otherOwnedVoiceRef, t.voiceRef);
			}
		}
		// Never treat a filename owned by any other slot/theme as writable by self.
		for (const name of otherOwnedNva) ownNva.delete(name);
		for (const name of otherOwnedBg) ownBg.delete(name);
		for (const name of otherOwnedVoiceRef) ownVoiceRef.delete(name);
		// Protect active config refs when not explicitly owned by sameStudioSlot.
		const activeCfgNva = leafLower(existing?.nvaModel);
		if (activeCfgNva && !ownNva.has(activeCfgNva)) {
			otherOwnedNva.add(activeCfgNva);
		}
		const activeCfgBg = leafLower(existing?.backgroundVideo);
		if (activeCfgBg && !ownBg.has(activeCfgBg)) otherOwnedBg.add(activeCfgBg);
		const activeCfgBgImg = leafLower(existing?.backgroundImage);
		if (activeCfgBgImg && !ownBg.has(activeCfgBgImg)) {
			otherOwnedBg.add(activeCfgBgImg);
		}
		const activeCfgVoiceRef = leafLower(existing?.voiceRefUrl);
		if (activeCfgVoiceRef && !ownVoiceRef.has(activeCfgVoiceRef)) {
			otherOwnedVoiceRef.add(activeCfgVoiceRef);
		}

		const canInspectOpfs = Boolean(
			options?.fetchImpl && isWebSettingsAssetImportSupported(),
		);
		const needsNvaListing = canInspectOpfs && Boolean(downloadedAssets.nva);
		const needsBgListing =
			canInspectOpfs &&
			Boolean(
				downloadedAssets.backgrounds.length > 0 ||
					downloadedAssets.legacyBackground,
			);
		const needsVoiceListing =
			canInspectOpfs && Boolean(downloadedAssets.voiceRef);
		const [nvaDirSnapshot, bgDirSnapshot, voiceDirSnapshot] = await Promise.all([
			needsNvaListing
				? listExistingOpfsFilenames("naia-settings/nva-files", originFs, originAdkOpfsDir)
				: Promise.resolve({ listed: false, names: new Set<string>() }),
			needsBgListing
				? listExistingOpfsFilenames("naia-settings/background", originFs, originAdkOpfsDir)
				: Promise.resolve({ listed: false, names: new Set<string>() }),
			needsVoiceListing
				? listExistingOpfsFilenames("naia-settings/voice-ref", originFs, originAdkOpfsDir)
				: Promise.resolve({ listed: false, names: new Set<string>() }),
		]);
		assertCurrentHandoff();

		const assetOwnership: StudioAssetOwnershipSets = {
			nva: {
				relSubdir: "naia-settings/nva-files",
				otherOwned: otherOwnedNva,
				own: ownNva,
				existing: nvaDirSnapshot.names,
				listed: nvaDirSnapshot.listed,
				reserved: new Set<string>(),
			},
			background: {
				relSubdir: "naia-settings/background",
				otherOwned: otherOwnedBg,
				own: ownBg,
				existing: bgDirSnapshot.names,
				listed: bgDirSnapshot.listed,
				reserved: new Set<string>(),
			},
			voiceRef: {
				relSubdir: "naia-settings/voice-ref",
				otherOwned: otherOwnedVoiceRef,
				own: ownVoiceRef,
				existing: voiceDirSnapshot.names,
				listed: voiceDirSnapshot.listed,
				reserved: new Set<string>(),
			},
		};

		const {
			cachedBackgrounds,
			cachedLegacyBackground,
			cachedNvaModel,
			cachedVoiceRef,
			nvaCacheFailed,
		} = await persistDownloadedStudioAssetsToOpfs(
			studioHint,
			downloadedAssets,
			themePrefix,
			assetOwnership,
			assertCurrentHandoff,
			assetJournal,
			originFs,
			originAdkOpfsDir,
			backupDir,
			backupPaths,
		);
		assertCurrentHandoff();

		// Reject if persisting the requested NVA archive to OPFS failed (no
		// theme, voice, card, fallback NVA, or active slot mutations).
		if (nvaCacheFailed) {
			return {
				rejected: true as const,
				staleRejected: false,
				nvaCacheFailed: true,
				cardId: sameStudioSlot?.id ?? "",
				name: sameStudioSlot?.name ?? existingTheme?.name ?? "",
				greeting: sameStudioSlot?.greeting ?? "",
				createdThemeId: existingTheme?.id ?? sameStudioSlot?.themeId,
				effectiveNvaModel: preservedNvaModel,
				ttsEnabled: existing?.ttsEnabled ?? true,
				resolvedScenes: [] as CharacterThemeBackground[],
				safeThemeDefaultBg: undefined as string | undefined,
				preservedThemeScenes: [] as CharacterThemeBackground[],
				preservedThemeDefaultBg: undefined as string | undefined,
				hasAssetsChanged: false,
				supersededActive: false,
			};
		}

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
		// When fetching/validating a refreshed remote `.nva` fails for an owned
		// theme, keep that theme's prior voice settings together with its kept
		// `.nva` package instead of overwriting or clearing them with the failed
		// request's voice fields.
		const preserveExistingThemeVoice = Boolean(nvaCacheFailed && existingTheme);
		const effectiveTtsProvider = preserveExistingThemeVoice
			? existingTheme!.ttsProvider
			: studioHint.ttsVoice
				? ("nextain" as const)
				: undefined;
		const effectiveTtsVoice = preserveExistingThemeVoice
			? existingTheme!.ttsVoice || undefined
			: studioHint.ttsVoice;
		const effectiveVoiceRef = preserveExistingThemeVoice
			? existingTheme!.voiceRef
			: (cachedVoiceRef ?? studioHint.voiceRefUrl);
		// If fetching/validating a refreshed remote `.nva` fails, keep the previous
		// working local package instead of falling back to "naia" or a dead URL.
		const fallbackNvaModel = nvaCacheFailed
			? [sameStudioSlot?.nvaModel, existingTheme?.nvaModel].find(
					(m): m is string =>
						typeof m === "string" && SAFE_NVA_MODEL_RE.test(m),
				)
			: undefined;
		const effectiveNvaModel =
			cachedNvaModel ?? fallbackNvaModel ?? studioHint.nvaModel;
		const effectiveAssetRevision = cachedNvaModel
			? studioHint.assetRevision
			: nvaCacheFailed
				? sameStudioSlot?.assetRevision
				: studioHint.assetRevision;
		const preservedThemeDefaultBg =
			safeThemeDefaultBg ?? existingTheme?.backgroundVideo;
		const preservedThemeScenes =
			resolvedScenes.length > 0
				? resolvedScenes
				: existingTheme?.backgrounds ?? [];
		const configDefaultBg =
			safeThemeDefaultBg ??
			(studioHint.themeId ? existingTheme?.backgroundVideo : undefined);
		const freshCardId = sameStudioSlot
			? sameStudioSlot.id
			: makeUniqueSlotId(safeCardIdFromName(card.name), existingCardIds);

		// Build & append CharacterTheme when apply_mode === "add_slot" or themeId is supplied.
		// Never reclaim an unowned theme by matching name/model — keep the unique
		// `allocatedThemeId` so unrelated themes keep their voice & settings.
		let nextThemes: CharacterTheme[] | undefined;
		let createdThemeId: string | undefined;
		if (isAddSlot || studioHint.themeId) {
			const themeNvaModel =
				effectiveNvaModel && SAFE_NVA_MODEL_RE.test(effectiveNvaModel)
					? effectiveNvaModel
					: existingTheme?.nvaModel &&
						  SAFE_NVA_MODEL_RE.test(existingTheme.nvaModel)
						? existingTheme.nvaModel
						: "naia";
			const newThemeName = card.name.slice(0, 80) || "Studio Theme";
			createdThemeId = allocatedThemeId;
			if (!createdThemeId) {
				throw new Error("missing_allocated_theme_id");
			}
			const newTheme: CharacterTheme = {
				version: 1,
				id: createdThemeId,
				name: newThemeName,
				nvaModel: themeNvaModel,
				ttsProvider: preserveExistingThemeVoice
					? existingTheme!.ttsProvider
					: studioHint.ttsVoice
						? "nextain"
						: existing?.ttsProvider ?? "nextain",
				ttsVoice: preserveExistingThemeVoice
					? existingTheme!.ttsVoice
					: studioHint.ttsVoice ?? "",
				...(studioHint.mode ? { mode: studioHint.mode } : {}),
				...(preservedThemeDefaultBg
					? { backgroundVideo: preservedThemeDefaultBg }
					: {}),
				...(preservedThemeScenes.length > 0
					? { backgrounds: preservedThemeScenes }
					: {}),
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
			...(nvaCacheFailed && sameStudioSlot?.assetId
				? { assetId: sameStudioSlot.assetId }
				: studioHint.assetId
					? { assetId: studioHint.assetId }
					: {}),
			...(effectiveAssetRevision ? { assetRevision: effectiveAssetRevision } : {}),
			...(nvaCacheFailed && sameStudioSlot?.nvaUrl
				? { nvaUrl: sameStudioSlot.nvaUrl }
				: studioHint.nvaUrl
					? { nvaUrl: studioHint.nvaUrl }
					: {}),
			...(nvaCacheFailed && sameStudioSlot?.showcaseId
				? { showcaseId: sameStudioSlot.showcaseId }
				: studioHint.showcaseId
					? { showcaseId: studioHint.showcaseId }
					: {}),
			...(effectiveNvaModel ? { nvaModel: effectiveNvaModel } : {}),
		};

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
		const existingActiveCardId =
			typeof existing?.uiPreferences?.b2cActiveCardId === "string"
				? existing.uiPreferences.b2cActiveCardId
				: undefined;
		const existingActiveCard = existingActiveCardId
			? rawMerged.cards.find((c) => c.id === existingActiveCardId)
			: undefined;
		const budgetedCards = enforceCardLibraryBudget(
			rawMerged.cards,
			isSupersededActive && existingActiveCard
				? existingActiveCard
				: rawMerged.card,
		);
		const merged = {
			card: isSupersededActive
				? rawMerged.card
				: (budgetedCards[budgetedCards.length - 1] ?? rawMerged.card),
			cards: budgetedCards,
		};

		let nextUiPreferences: Record<string, unknown>;
		let nextConfig: AppConfig;
		let shouldClearTtsVoice = false;
		let uiPreferencesDelta: Record<string,unknown>;

		if (isSupersededActive) {
   uiPreferencesDelta = {
    b2cCardLibrary: merged.cards,
    ...(nextThemes ? {b2cNvaThemes: nextThemes} : {}),
   };

			// A newer request for another theme/slot has already committed active
			// state. Record this valid disjoint theme/card without changing the
			// active theme, active slot, voice setting, NVA, or persona.
			nextUiPreferences = {
				...(existing?.uiPreferences ?? {}),
				b2cCardLibrary: merged.cards,
				...(nextThemes ? { b2cNvaThemes: nextThemes } : {}),
			};
			nextConfig = {
				apiKey: existing?.apiKey ?? "",
				...(existing ?? {}),
				provider: existing?.provider || "nextain",
				model:
					existing?.model ||
					(existing?.provider === "webllm"
						? WEB_LLM_MODEL_ID
						: NEXTAIN_DEFAULT_MODEL),
				uiPreferences: nextUiPreferences,
			};
		} else {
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
				(existing?.provider === "webllm"
					? WEB_LLM_MODEL_ID
					: NEXTAIN_DEFAULT_MODEL);
			const existingPrefs =
			existing?.uiPreferences &&
			typeof existing.uiPreferences === "object" &&
			!Array.isArray(existing.uiPreferences)
				? existing.uiPreferences
				: {};
		const appliedPrefs =
			appliedCard.uiPreferences &&
			typeof appliedCard.uiPreferences === "object" &&
			!Array.isArray(appliedCard.uiPreferences)
				? appliedCard.uiPreferences
				: {};
		const currentLocal = loadConfig();
		const currentLocalPrefs =
			currentLocal?.uiPreferences &&
			typeof currentLocal.uiPreferences === "object" &&
			!Array.isArray(currentLocal.uiPreferences)
				? currentLocal.uiPreferences
				: {};
		// Submit only keys owned/changed by this handoff so concurrent preference
		// updates (for example, workspaceRailCollapsed toggled in another tab while
		// asset writes were paused) are never rolled back by a stale snapshot.
		const nextVoiceBinding = buildCardVoiceBinding(merged.card.id, {
			ttsVoice: effectiveTtsVoice,
			voiceRefUrl: effectiveVoiceRef,
		});
		uiPreferencesDelta = {
			b2cCardLibrary: merged.cards,
			b2cActiveCardId: merged.card.id,
			[CARD_VOICE_KEY]: nextVoiceBinding,
			...(patch.persona
				? {
						[CARD_PERSONA_KEY]: patch.persona,
						[CARD_PERSONA_CARD_ID_KEY]: merged.card.id,
					}
				: {
						[CARD_PERSONA_KEY]: undefined,
						[CARD_PERSONA_CARD_ID_KEY]: undefined,
					}),
			...(nextThemes ? { b2cNvaThemes: nextThemes } : {}),
		};
		for (const key of [USER_AGENT_NAME_KEY, USER_PERSONA_KEY] as const) {
			if (
				!Object.prototype.hasOwnProperty.call(existingPrefs, key) &&
				!Object.prototype.hasOwnProperty.call(currentLocalPrefs, key) &&
				Object.prototype.hasOwnProperty.call(appliedPrefs, key)
			) {
				uiPreferencesDelta[key] = appliedPrefs[key];
			}
		}
		nextUiPreferences = {...existingPrefs};
  for (const [key, value] of Object.entries(uiPreferencesDelta)) {
    if (value === undefined) delete nextUiPreferences[key];
    else nextUiPreferences[key] = value;
  }
  nextConfig = {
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
				...(effectiveTtsProvider
					? {
							ttsProvider: effectiveTtsProvider,
							...(effectiveTtsVoice ? { ttsVoice: effectiveTtsVoice } : {}),
						}
					: {}),
				...(effectiveVoiceRef ? { voiceRefUrl: effectiveVoiceRef } : {}),
				...(configDefaultBg ? { backgroundVideo: configDefaultBg } : {}),
				uiPreferences: nextUiPreferences,
			};

			shouldClearTtsVoice = Boolean(
				!effectiveTtsVoice &&
					(preserveExistingThemeVoice ||
						(nvaCacheFailed && (isAddSlot || studioHint.themeId)) ||
						effectiveNvaModel ||
						studioHint.unsupportedVoice ||
						effectiveVoiceRef),
			);
			if (shouldClearTtsVoice) {
				delete nextConfig.ttsVoice;
			}
			if (!effectiveVoiceRef) {
				delete nextConfig.voiceRefUrl;
			}
			if (configDefaultBg) {
				delete nextConfig.backgroundImage;
			}
			if (!preserveExistingThemeVoice && studioHint.unsupportedVoice) {
				Logger.warn("StudioHandoff", "studio voice not usable for shell TTS", {
					voice: studioHint.unsupportedVoice,
				});
			}
		}
		assertCurrentHandoff();

		recordCommittedSeq(
			seqState,
			claimedSeq,
			collectAllTargetKeys(
				allTargetKeys,
				merged.card.id,
				createdThemeId,
				incomingRaw.rawThemeId,
			),
			!isSupersededActive,
		);

		// Commit durable OPFS writes BEFORE mutating localStorage or in-memory
		// stores so a same-path account/namespace change during any delayed
		// write (including during close()) leaves neither account modified.
		const useCapturedConfigFs = Boolean(
			originFs && isWebMode() && originContext.adkPath === WEB_ADK_PATH,
		);
		const backupConfigFile = async (rel: string, name: string) => {
			if (!useCapturedConfigFs || !originFs) return;
			const srcPath = resolveHandoffOpfsPath(rel, originAdkOpfsDir);
			const text = await originFs.readText(srcPath).catch(() => null);
			if (text === null) return;
			const backupPath = `${backupDir}/${name}`;
			backupPaths.push(backupPath);
			try {
				await originFs.writeBytes(backupPath, text, {
					assertBeforeCommit: assertCurrentHandoff,
				});
			} catch (err) {
				if (isHandoffAbortError(err)) throw err;
				throw new Error(
					`handoff_backup_failed:${err instanceof Error ? err.message : String(err)}`,
				);
			}
		};
		await backupConfigFile("naia-settings/ui-config.json", "ui-config-prev.bak");
		await backupConfigFile("naia-settings/config.json", "config-prev.bak");
		assertCurrentHandoff();

		try {
			await patchUiPreferences(uiPreferencesDelta, {
				assertBeforeCommit: assertCurrentHandoff,
				skipLocalCache: true,
				...(useCapturedConfigFs && originFs ? { fs: originFs } : {}),
				...(originAdkOpfsDir ? { adkOpfsDir: originAdkOpfsDir } : {}),
				onRollbackInfo: (info) => {
					uiRollbackInfos.push(info);
				},
			});
			assertCurrentHandoff();
		} catch (err) {
			if (isHandoffAbortError(err)) throw err;
			Logger.warn("StudioHandoff", "uiPreferences persistence skipped", {
				error: String(err),
			});
		}
		try {
			assertCurrentHandoff();
			await writeNaiaConfig(
				{
					...nextConfig,
     ...(shouldClearTtsVoice ? { ttsVoice: undefined } : {}),
     ...(!isSupersededActive && !effectiveVoiceRef ? {voiceRefUrl: undefined} : {}),
					uiPreferences: uiPreferencesDelta,
				} as unknown as Record<string, unknown>,
				{
					assertBeforeCommit: assertCurrentHandoff,
					...(useCapturedConfigFs && originFs ? { fs: originFs } : {}),
					...(originAdkOpfsDir ? { adkOpfsDir: originAdkOpfsDir } : {}),
					onUiRollbackInfo: (info) => {
						uiRollbackInfos.push(info);
					},
					onConfigRollbackInfo: (info) => {
						configRollbackInfos.push(info);
					},
				},
			);
			assertCurrentHandoff();
		} catch (err) {
			if (isHandoffAbortError(err)) {
				throw err;
			}
			Logger.warn("StudioHandoff", "OPFS config write skipped", {
				error: String(err),
			});
		}
		assertCurrentHandoff();
		// Clean up staged backup files INSIDE the rollback scope and re-check
		// context BEFORE mutating localStorage or in-memory preferences, so an
		// account/workspace change during backup deletion still rolls back all
		// OPFS config and asset writes cleanly.
		await cleanupBackupDir();
		assertCurrentHandoff();
		// Re-merge delta onto fresh localStorage right before saving so
		// concurrent preference updates (e.g. workspaceRailCollapsed) survive.
		if (originContext.storageAvailable) {
			const latestLocal = loadConfig();
			const latestLocalPrefs =
				latestLocal?.uiPreferences &&
				typeof latestLocal.uiPreferences === "object" &&
				!Array.isArray(latestLocal.uiPreferences)
					? latestLocal.uiPreferences
					: {};
			const finalLocalPrefs: Record<string, unknown> = { ...latestLocalPrefs };
			for (const [key, value] of Object.entries(uiPreferencesDelta)) {
				if (key === "__proto__" || key === "constructor" || key === "prototype") {
					continue;
				}
				if (value === undefined) delete finalLocalPrefs[key];
				else finalLocalPrefs[key] = value;
			}
			try {
				saveConfig({ ...nextConfig, uiPreferences: finalLocalPrefs });
			} catch (err) {
				Logger.warn("StudioHandoff", "localStorage config save skipped", {
					error: String(err),
				});
			}
		}
		applyCommittedUiPreferencesDelta(uiPreferencesDelta);

		return {
			rejected: false as const,
			staleRejected: false,
			cardId: merged.card.id,
			name: isSupersededActive ? "" : card.name,
			greeting: isSupersededActive ? "" : greeting,
			createdThemeId,
			effectiveNvaModel,
			ttsEnabled: nextConfig.ttsEnabled,
			nvaCacheFailed,
			resolvedScenes,
			safeThemeDefaultBg,
			preservedThemeScenes,
			preservedThemeDefaultBg,
			hasAssetsChanged: Boolean(
				cachedBackgrounds.size > 0 || cachedLegacyBackground || cachedNvaModel,
			),
			supersededActive: isSupersededActive,
		};
		} catch (err) {
			const msg = err instanceof Error ? err.message : String(err);
			if (isHandoffAbortError(err) || msg.startsWith("handoff_backup_failed:")) {
				await rollbackConfigs();
				await rollbackAssets();
			}
			throw err;
		} finally {
			await cleanupBackupDir();
		}
	});

	assertCurrentHandoff();
	if (committed.rejected || committed.supersededActive) {
		if (
			!committed.rejected &&
			committed.hasAssetsChanged &&
			typeof window !== "undefined"
		) {
			window.dispatchEvent(new Event(WEB_SETTINGS_ASSETS_CHANGED_EVENT));
		}
		return {
			cardId: committed.cardId,
			name: committed.name,
			greeting: committed.greeting,
			...(committed.createdThemeId ? { themeId: committed.createdThemeId } : {}),
			...(studioHint.applyMode ? { applyMode: studioHint.applyMode } : {}),
			...(committed.effectiveNvaModel
				? {
						nvaModel: committed.effectiveNvaModel,
						avatarProvider: "naia-video-avatar" as const,
					}
				: {}),
			ttsEnabled: committed.ttsEnabled,
			...(committed.nvaCacheFailed ? { nvaCacheFailed: true as const } : {}),
			...(committed.staleRejected ? { staleRejected: true as const } : {}),
			...(committed.supersededActive ? { supersededActive: true as const } : {}),
		};
	}

	if (committed.ttsEnabled !== undefined) {
		useAppStore.getState().setTtsEnabled(committed.ttsEnabled);
	}
	const avatarStore = useAvatarStore.getState();
	if (committed.resolvedScenes.length > 0) {
		avatarStore.setSceneBackgrounds(committed.resolvedScenes);
		const activeScene =
			committed.resolvedScenes.find((s) => s.file === committed.safeThemeDefaultBg) ??
			committed.resolvedScenes[0];
		avatarStore.setActiveSceneId(activeScene?.id ?? "");
	} else if (committed.preservedThemeScenes.length > 0 && studioHint.themeId) {
		avatarStore.setSceneBackgrounds(committed.preservedThemeScenes);
		const activeScene =
			committed.preservedThemeScenes.find(
				(s) => s.file === committed.preservedThemeDefaultBg,
			) ?? committed.preservedThemeScenes[0];
		avatarStore.setActiveSceneId(activeScene?.id ?? "");
	} else if (!studioHint.themeId) {
		avatarStore.setSceneBackgrounds([]);
		avatarStore.setActiveSceneId("");
	}

	const chat = useChatStore.getState();
	chat.newConversation();
	if (committed.greeting.trim().length > 0) {
		chat.addMessage({
			role: "assistant",
			content: committed.greeting,
		});
	}

	if (typeof window !== "undefined") {
		if (committed.hasAssetsChanged) {
			window.dispatchEvent(new Event(WEB_SETTINGS_ASSETS_CHANGED_EVENT));
		}
		window.dispatchEvent(new CustomEvent("naia-config-changed"));
	}

	return {
		cardId: committed.cardId,
		name: committed.name,
		greeting: committed.greeting,
		...(committed.createdThemeId ? { themeId: committed.createdThemeId } : {}),
		...(studioHint.applyMode ? { applyMode: studioHint.applyMode } : {}),
		...(committed.effectiveNvaModel
			? {
					nvaModel: committed.effectiveNvaModel,
					avatarProvider: "naia-video-avatar" as const,
				}
			: {}),
		ttsEnabled: committed.ttsEnabled,
		...(committed.nvaCacheFailed ? { nvaCacheFailed: true as const } : {}),
	};
	} finally {
		detachWatcher();
	}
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
	staleRejected?: boolean;
	supersededActive?: boolean;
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
	const originContext = captureHandoffContext(loc?.origin);
	const detachWatcher = attachHandoffContextWatcher(originContext);
	try {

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

	const toConsumeResult = (
		applied: AppliedStudioCardResult,
	): ConsumeStudioHandoffResult => {
		if (applied.invalidAssetUrl) {
			return {
				handled: true,
				ok: false,
				error: applied.invalidAssetError ?? "untrusted_asset_url",
				...appliedStudioResult(applied),
			};
		}
		if (applied.staleRejected) {
			return {
				handled: true,
				ok: false,
				error: "stale_handoff",
				...appliedStudioResult(applied),
			};
		}
		return {
			handled: true,
			ok: true,
			characterName: applied.name,
			...appliedStudioResult(applied),
		};
	};

	// 1. Prefer same-origin localStorage payload written directly by Studio
	if (pendingJsonText?.trim()) {
		const parsed = parseCharacterCardJsonText(pendingJsonText, "json");
		if (parsed.ok) {
			const claimedSeq = await claimStudioHandoffSeq();
			const applied = await applyNormalizedCharacterCardToWebShell(
				parsed.card,
				encodeUtf8Base64(pendingJsonText),
				"studio-handoff.json",
				{ fetchImpl: fetchFn, shellOrigin: loc?.origin, claimedSeq, __originContext: originContext },
			);
			return toConsumeResult(applied);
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
			// Claim intent BEFORE downloading the remote card JSON/PNG so a slow
			// earlier remote card can never overtake a newer handoff started
			// while the download is in flight.
			const claimedSeq = await claimStudioHandoffSeq();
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
					assertHandoffContext(originContext, loc?.origin);
					const applied = await applyNormalizedCharacterCardToWebShell(
						parsedPng.card,
						bytesToBase64(bodyBytes),
						"studio-card.png",
						{ fetchImpl: fetchFn, shellOrigin: loc?.origin, claimedSeq, __originContext: originContext },
					);
					return toConsumeResult(applied);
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
				assertHandoffContext(originContext, loc?.origin);
				const applied = await applyNormalizedCharacterCardToWebShell(
					parsedJson.card,
					encodeUtf8Base64(candidateJson),
					"studio-handoff.json",
					{ fetchImpl: fetchFn, shellOrigin: loc?.origin, claimedSeq, __originContext: originContext },
				);
				return toConsumeResult(applied);
			} catch (err) {
				if (
					err instanceof Error &&
					(err.message === "workspace_changed" ||
						err.message === "account_changed" ||
						err.message === "storage_namespace_changed" ||
						err.message === "import_identity_changed")
				) {
					throw err;
				}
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
		const claimedSeq = await claimStudioHandoffSeq();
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
			{ fetchImpl: fetchFn, shellOrigin: loc?.origin, claimedSeq, __originContext: originContext },
		);
		return toConsumeResult(applied);
	}

	return { handled: true, ok: false, error: "invalid_pending_character_card" };
	} finally {
		detachWatcher();
	}
}
