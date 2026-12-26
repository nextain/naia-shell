/**
 * Desktop Remote Master Bridge ADK Routing & Bidirectional Character Sync.
 *
 * Keeps local Desktop Tauri ADK behavior 100% intact when running against a
 * local loopback sidecar (`http://127.0.0.1:3940`, `transportMode: "http"`),
 * while routing ADK config (`naia-settings/config.json`, `ui-config.json`,
 * `slots-manifest.json`) and media assets (`vrm-files`, `nva-files`,
 * `background`, `bgm-musics`) through `getWebFs()` (`LocalBridgeWebFs` →
 * `/v1/fs/*`) whenever a Desktop app is connected to a remote Master Bridge.
 *
 * Intentionally avoids importing `local-bridge-client.ts` to prevent circular
 * dependencies (`adk-store` → `remote-adk-bridge` → `local-bridge-client` →
 * `adk-store`) and keep the boot chunk small.
 */

import { WEB_ADK_OPFS_DIR, WEB_ADK_PATH, webAdkOpfsPath } from "./web-adk-path";
import { isWebMode } from "./web-assets";
import {
	getWebFs,
	isLocalBridgeWebFsActive,
	subscribeLocalBridgeWebFs,
	type WebFs,
} from "./web-fs";

const LOCAL_BRIDGE_CONFIG_STORAGE_KEY = "naia-local-bridge-config";
const DEFAULT_LOCAL_BRIDGE_URL = "http://127.0.0.1:3940";
export const DESKTOP_REMOTE_ADK_FLAG_KEY = "naia-desktop-remote-adk-enabled";

const SHELL_THEME_IDS = new Set([
	"system",
	"espresso",
	"midnight",
	"ocean",
	"forest",
	"rose",
	"latte",
	"sakura",
	"cloud",
]);

const BACKGROUND_IMAGE_EXTS = new Set([
	"png",
	"jpg",
	"jpeg",
	"webp",
	"gif",
	"bmp",
	"avif",
]);

const EXACT_REMOTE_SECRET_KEYS = new Set<string>([
	"apikey",
	"naiakey",
	"secret",
	"token",
	"password",
	"passwd",
	"privatekey",
	"refreshtoken",
	"accesstoken",
	"clientsecret",
	"authorization",
	"cookie",
	"cookies",
	"credential",
	"credentials",
	"oauthsecret",
	"idtoken",
	"sessiontoken",
	"bearertoken",
	"gatewaytoken",
	"streamkey",
	"subllmapikey",
	"memoryllmapikey",
	"memoryembeddingapikey",
	"qdrantapikey",
	"googleapikey",
	"openaittsapikey",
	"elevenlabsapikey",
	"openairealtimeapikey",
	"broadcaststreamkey",
	"broadcastrestoretoken",
]);

const REMOTE_SECRET_KEY_SUFFIXES = [
	"apikey",
	"secret",
	"privatekey",
	"password",
	"passwd",
	"token",
	"authorization",
	"cookie",
	"cookies",
	"credential",
	"credentials",
	"streamkey",
] as const;

export interface RemoteBridgeTargetHint {
	baseUrl?: string;
	transportMode?: "http" | "relay";
}

let desktopRemoteAdkFlagOverride: boolean | null = null;
let activeRemoteBridgeTargetHint: RemoteBridgeTargetHint | null = null;

// Clear any runtime bridge target hint automatically whenever bridge WebFs is detached.
subscribeLocalBridgeWebFs((fs) => {
	if (!fs) {
		activeRemoteBridgeTargetHint = null;
	}
});

/**
 * Returns `true` when `url` points to a local loopback host (`127.x.x.x`,
 * `localhost`, `*.localhost`, or `[::1]`). Empty or malformed URLs default
 * to `true` (fail-safe to local Desktop Tauri ADK).
 */
export function isLoopbackBridgeUrl(url: string): boolean {
	if (typeof url !== "string") return true;
	const trimmed = url.trim();
	if (!trimmed) return true;
	const candidate = trimmed.includes("://") ? trimmed : `http://${trimmed}`;
	let hostname: string;
	try {
		hostname = new URL(candidate).hostname.toLowerCase();
	} catch {
		return true;
	}
	const bare = hostname.replace(/^\[|\]$/g, "");
	if (
		bare === "localhost" ||
		bare.endsWith(".localhost") ||
		bare === "::1" ||
		bare === "0:0:0:0:0:0:0:1"
	) {
		return true;
	}
	if (/^127(?:\.(?:25[0-5]|2[0-4]\d|1?\d?\d)){3}$/.test(bare)) {
		return true;
	}
	return false;
}

/**
 * Explicitly enable or clear the desktop-remote-ADK opt-in flag (e.g. for
 * port-forwarded loopback tunnels or tests). Pass `null` or `false` to clear.
 */
export function setDesktopRemoteBridgeAdkEnabled(
	enabled: boolean | null,
): void {
	desktopRemoteAdkFlagOverride = enabled === true ? true : null;
	try {
		if (typeof localStorage !== "undefined") {
			if (enabled === true) {
				localStorage.setItem(DESKTOP_REMOTE_ADK_FLAG_KEY, "1");
			} else {
				localStorage.removeItem(DESKTOP_REMOTE_ADK_FLAG_KEY);
			}
		}
	} catch {
		// Ignore storage access errors in restricted runtimes.
	}
}

export function isDesktopRemoteBridgeAdkExplicitlyEnabled(): boolean {
	if (desktopRemoteAdkFlagOverride !== null) {
		return desktopRemoteAdkFlagOverride;
	}
	try {
		if (typeof localStorage !== "undefined") {
			return localStorage.getItem(DESKTOP_REMOTE_ADK_FLAG_KEY) === "1";
		}
	} catch {
		// Ignore storage access errors.
	}
	return false;
}

/**
 * Record an explicit runtime bridge target passed to `activateLocalBridgeEngine`.
 * Automatically cleared when bridge WebFs is detached.
 */
export function setActiveRemoteBridgeTargetHint(
	hint: RemoteBridgeTargetHint | null,
): void {
	if (!hint || (!hint.baseUrl?.trim() && !hint.transportMode)) {
		activeRemoteBridgeTargetHint = null;
		return;
	}
	activeRemoteBridgeTargetHint = {
		...(hint.baseUrl?.trim() ? { baseUrl: hint.baseUrl.trim() } : {}),
		...(hint.transportMode ? { transportMode: hint.transportMode } : {}),
	};
}

function readStoredBridgeTarget(): {
	baseUrl: string;
	transportMode: "http" | "relay";
} {
	try {
		if (typeof localStorage === "undefined") {
			return { baseUrl: DEFAULT_LOCAL_BRIDGE_URL, transportMode: "http" };
		}
		const raw = localStorage.getItem(LOCAL_BRIDGE_CONFIG_STORAGE_KEY);
		if (!raw) {
			return { baseUrl: DEFAULT_LOCAL_BRIDGE_URL, transportMode: "http" };
		}
		const parsed = JSON.parse(raw) as {
			baseUrl?: unknown;
			transportMode?: unknown;
		} | null;
		if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
			return { baseUrl: DEFAULT_LOCAL_BRIDGE_URL, transportMode: "http" };
		}
		const baseUrl =
			typeof parsed.baseUrl === "string" && parsed.baseUrl.trim().length > 0
				? parsed.baseUrl.trim().replace(/\/+$/, "")
				: DEFAULT_LOCAL_BRIDGE_URL;
		const transportMode =
			parsed.transportMode === "relay" ? "relay" : "http";
		return { baseUrl, transportMode };
	} catch {
		return { baseUrl: DEFAULT_LOCAL_BRIDGE_URL, transportMode: "http" };
	}
}

/**
 * Returns `true` whenever `LocalBridgeWebFs` is active AND either:
 * - Web/Mobile mode (`isWebMode() === true`), OR
 * - Desktop mode targeting a remote Master Bridge (`transportMode === "relay"`,
 *   non-loopback `baseUrl`, or explicit desktop-remote-ADK flag enabled).
 *
 * Safety invariant: When Desktop Tauri runs against its own local loopback
 * sidecar (`http://127.0.0.1:3940`, `transportMode: "http"`) without the
 * explicit desktop-remote-ADK flag, this returns `false` so local Tauri ADK
 * behavior is 100% preserved.
 */
export function isRemoteBridgeAdkActive(): boolean {
	if (!isLocalBridgeWebFsActive()) return false;
	if (isWebMode()) return true;
	if (isDesktopRemoteBridgeAdkExplicitlyEnabled()) return true;
	const stored = readStoredBridgeTarget();
	const transportMode =
		activeRemoteBridgeTargetHint?.transportMode ?? stored.transportMode;
	const baseUrl = activeRemoteBridgeTargetHint?.baseUrl ?? stored.baseUrl;
	if (transportMode === "relay") return true;
	if (!isLoopbackBridgeUrl(baseUrl)) return true;
	return false;
}

/**
 * Returns `true` whenever ADK assets/files should be read through WebFs
 * (Web/Mobile mode OR Desktop Tauri connected to a remote Master Bridge ADK).
 */
export function useWebOrRemoteBridgeAdkFs(): boolean {
	return isWebMode() || isRemoteBridgeAdkActive();
}

/**
 * Normalize a remote bridge asset path (`opfs://naia-adk/naia-settings/...`,
 * `naia-adk/naia-settings/...`, or `naia-settings/...`) to the canonical
 * `opfs://naia-adk/naia-settings/...` form understood by web asset helpers.
 * Returns `null` if the path is not a safe `naia-settings/` asset reference.
 */
export function normalizeRemoteBridgeAssetPath(filePath: string): string | null {
	if (typeof filePath !== "string") return null;
	const trimmed = filePath.trim();
	if (!trimmed) return null;
	let rel: string | null = null;
	if (trimmed.startsWith(`${WEB_ADK_PATH}/naia-settings/`)) {
		rel = trimmed.slice(WEB_ADK_PATH.length + 1);
	} else if (trimmed.startsWith(`${WEB_ADK_OPFS_DIR}/naia-settings/`)) {
		rel = trimmed.slice(WEB_ADK_OPFS_DIR.length + 1);
	} else if (trimmed.startsWith("naia-settings/")) {
		rel = trimmed;
	}
	if (!rel) return null;
	if (rel.includes("\\") || /[\x00-\x1f\x7f]/.test(rel)) return null;
	const segs = rel.split("/");
	if (segs.length < 2) return null;
	for (const seg of segs) {
		if (!seg || seg === "." || seg === "..") return null;
	}
	return `${WEB_ADK_PATH}/${segs.join("/")}`;
}

// ── Secret Key Rejection & Stripping ──────────────────────────────────────────

function normalizeSecretKeyName(key: string): string {
	return key.trim().toLowerCase().replace(/[_-]/g, "");
}

/**
 * Returns `true` when `key` represents a credential or secret that must never
 * be written into remote ADK config/ui-config files.
 */
export function isRemoteBridgeSecretKey(key: string): boolean {
	if (!key || typeof key !== "string") return false;
	const norm = normalizeSecretKeyName(key);
	if (!norm) return false;
	if (EXACT_REMOTE_SECRET_KEYS.has(norm)) return true;
	return REMOTE_SECRET_KEY_SUFFIXES.some((suffix) => norm.endsWith(suffix));
}

function findForbiddenSecretKeyPath(
	value: unknown,
	prefix = "",
	seen = new WeakSet<object>(),
): string | null {
	if (value === null || value === undefined || typeof value !== "object") {
		return null;
	}
	if (seen.has(value)) return null;
	seen.add(value);
	if (Array.isArray(value)) {
		for (let i = 0; i < value.length; i++) {
			const hit = findForbiddenSecretKeyPath(value[i], `${prefix}[${i}]`, seen);
			if (hit) return hit;
		}
		return null;
	}
	for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
		const path = prefix ? `${prefix}.${key}` : key;
		if (isRemoteBridgeSecretKey(key)) {
			return path;
		}
		const hit = findForbiddenSecretKeyPath(entry, path, seen);
		if (hit) return hit;
	}
	return null;
}

/**
 * Throws if any secret key (`apiKey`, `secret`, `token`, etc.) is present
 * anywhere in `value`.
 */
export function assertNoRemoteBridgeSecretKeys(value: unknown): void {
	const forbiddenPath = findForbiddenSecretKeyPath(value);
	if (forbiddenPath) {
		throw new Error(`remote_adk_secret_key_forbidden:${forbiddenPath}`);
	}
}

/**
 * Deeply strip any forbidden secret keys (and `undefined` entries) from a
 * plain record before serializing to remote ADK storage.
 */
export function stripRemoteBridgeSecretKeys(
	record: Record<string, unknown>,
): Record<string, unknown> {
	const stripValue = (value: unknown): unknown => {
		if (value === null || value === undefined || typeof value !== "object") {
			return value;
		}
		if (Array.isArray(value)) {
			return value.map((item) => stripValue(item));
		}
		const out: Record<string, unknown> = {};
		for (const [key, entry] of Object.entries(
			value as Record<string, unknown>,
		)) {
			if (entry === undefined) continue;
			if (isRemoteBridgeSecretKey(key)) continue;
			out[key] = stripValue(entry);
		}
		return out;
	};
	return stripValue(record) as Record<string, unknown>;
}

// ── Remote Bridge ADK JSON Read/Write ─────────────────────────────────────────

function normalizeRemoteAdkSettingsOpfsPath(relPath: string): string {
	if (typeof relPath !== "string") {
		throw new Error(`remote_adk_invalid_path:${String(relPath)}`);
	}
	let trimmed = relPath.trim();
	if (trimmed.startsWith(`${WEB_ADK_PATH}/`)) {
		trimmed = trimmed.slice(WEB_ADK_PATH.length + 1);
	} else if (trimmed.startsWith(`${WEB_ADK_OPFS_DIR}/`)) {
		trimmed = trimmed.slice(WEB_ADK_OPFS_DIR.length + 1);
	}
	trimmed = trimmed.replace(/^\/+/, "");
	if (!trimmed || trimmed.includes("\\") || /[\x00-\x1f\x7f]/.test(trimmed)) {
		throw new Error(`remote_adk_invalid_path:${relPath}`);
	}
	const rel = trimmed.includes("/") ? trimmed : `naia-settings/${trimmed}`;
	const segs = rel.split("/");
	if (segs.length < 2 || segs[0] !== "naia-settings") {
		throw new Error(`remote_adk_invalid_path:${relPath}`);
	}
	for (const seg of segs) {
		if (!seg || seg === "." || seg === "..") {
			throw new Error(`remote_adk_invalid_path:${relPath}`);
		}
	}
	return webAdkOpfsPath(segs.join("/"));
}

/**
 * Read a JSON file under `naia-settings/<file>` from the active WebFs
 * (`LocalBridgeWebFs` → `/v1/fs/read` when remote Master Bridge is active).
 * Returns `null` when the file is absent or empty.
 */
export async function readRemoteBridgeJsonFile<T>(
	relPath: string,
	fs?: WebFs,
): Promise<T | null> {
	const targetPath = normalizeRemoteAdkSettingsOpfsPath(relPath);
	const activeFs = fs ?? getWebFs();
	const text = await activeFs.readText(targetPath);
	if (text === null || text.trim() === "") return null;
	const parsed: unknown = JSON.parse(text);
	if (!parsed || typeof parsed !== "object") {
		throw new Error(`remote_adk_invalid_json:${relPath}`);
	}
	return parsed as T;
}

/**
 * Write a JSON file under `naia-settings/<file>` via the active WebFs
 * (`LocalBridgeWebFs` → `/v1/fs/write`). Rejects any payload containing
 * secret keys (`apiKey`, `secret`, `token`, etc.).
 */
export async function writeRemoteBridgeJsonFile(
	relPath: string,
	value: unknown,
	fs?: WebFs,
): Promise<void> {
	const targetPath = normalizeRemoteAdkSettingsOpfsPath(relPath);
	assertNoRemoteBridgeSecretKeys(value);
	const json = JSON.stringify(value, null, 2);
	if (typeof json !== "string") {
		throw new Error(`remote_adk_invalid_payload:${relPath}`);
	}
	const activeFs = fs ?? getWebFs();
	await activeFs.writeBytes(targetPath, json);
}

// ── Bidirectional Character / Persona / Avatar / Theme / NVA Patch Helper ────

export interface RemoteAdkCharacterThemePersonaPatch {
	characterName?: string;
	persona?: Record<string, unknown>;
	avatarPath?: string;
	backgroundPath?: string;
	bgmPath?: string;
	themeId?: string;
	nvaPath?: string;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isImagePath(filePath: string): boolean {
	const clean = filePath.split(/[?#]/)[0] ?? "";
	const ext = clean.split(".").pop()?.toLowerCase() ?? "";
	return BACKGROUND_IMAGE_EXTS.has(ext);
}

/**
 * Atomically validate and merge non-secret character/persona fields into
 * `naia-settings/config.json` and avatar/NVA/background/BGM/theme fields into
 * `naia-settings/ui-config.json` via `getWebFs()`.
 *
 * Rejects any secret keys BEFORE performing any write so a rejected patch
 * never mutates remote ADK files.
 */
export async function applyCharacterThemeAndPersonaToRemoteAdk(
	patch: RemoteAdkCharacterThemePersonaPatch,
	fs?: WebFs,
): Promise<{ configUpdated: boolean; uiConfigUpdated: boolean }> {
	assertNoRemoteBridgeSecretKeys(patch);

	const hasConfigFields =
		patch.characterName !== undefined || patch.persona !== undefined;
	const hasUiFields =
		patch.avatarPath !== undefined ||
		patch.backgroundPath !== undefined ||
		patch.bgmPath !== undefined ||
		patch.themeId !== undefined ||
		patch.nvaPath !== undefined;

	if (!hasConfigFields && !hasUiFields) {
		return { configUpdated: false, uiConfigUpdated: false };
	}

	const activeFs = fs ?? getWebFs();
	let configUpdated = false;
	let uiConfigUpdated = false;

	if (hasConfigFields) {
		const existingConfig =
			(await readRemoteBridgeJsonFile<Record<string, unknown>>(
				"naia-settings/config.json",
				activeFs,
			)) ?? {};
		const nextConfig: Record<string, unknown> = stripRemoteBridgeSecretKeys({
			...existingConfig,
		});

		if (typeof patch.characterName === "string") {
			const trimmedName = patch.characterName.trim();
			if (trimmedName) {
				nextConfig.agentName = trimmedName;
				nextConfig.NAIA_AGENT_NAME = trimmedName;
			}
		}

		if (isPlainRecord(patch.persona)) {
			const personaRec = patch.persona;
			if (typeof personaRec.persona === "string") {
				nextConfig.persona = personaRec.persona;
			} else if (typeof personaRec.systemPrompt === "string") {
				nextConfig.persona = personaRec.systemPrompt;
			} else if (typeof personaRec.prompt === "string") {
				nextConfig.persona = personaRec.prompt;
			}
			if (
				typeof personaRec.agentName === "string" &&
				personaRec.agentName.trim() &&
				!patch.characterName
			) {
				nextConfig.agentName = personaRec.agentName.trim();
				nextConfig.NAIA_AGENT_NAME = personaRec.agentName.trim();
			}
			if (typeof personaRec.userName === "string" && personaRec.userName.trim()) {
				nextConfig.userName = personaRec.userName.trim();
				nextConfig.NAIA_USER_NAME = personaRec.userName.trim();
			}
			if (typeof personaRec.honorific === "string") {
				nextConfig.honorific = personaRec.honorific.trim();
			}
			if (
				typeof personaRec.speechStyle === "string" &&
				personaRec.speechStyle.trim()
			) {
				nextConfig.speechStyle = personaRec.speechStyle.trim();
				nextConfig.NAIA_SPEECH_STYLE = personaRec.speechStyle.trim();
			}
			if (typeof personaRec.locale === "string" && personaRec.locale.trim()) {
				nextConfig.locale = personaRec.locale.trim();
				nextConfig.NAIA_LOCALE = personaRec.locale.trim();
			}
			if (typeof personaRec.personaDisabled === "boolean") {
				nextConfig.personaDisabled = personaRec.personaDisabled;
			}

			const existingProfile = isPlainRecord(nextConfig.personaProfile)
				? nextConfig.personaProfile
				: {};
			nextConfig.personaProfile = {
				...existingProfile,
				...personaRec,
			};
		}

		await writeRemoteBridgeJsonFile(
			"naia-settings/config.json",
			nextConfig,
			activeFs,
		);
		configUpdated = true;
	}

	if (hasUiFields) {
		const existingUi =
			(await readRemoteBridgeJsonFile<Record<string, unknown>>(
				"naia-settings/ui-config.json",
				activeFs,
			)) ?? {};
		const nextUi: Record<string, unknown> = stripRemoteBridgeSecretKeys({
			...existingUi,
		});

		if (typeof patch.avatarPath === "string" && patch.avatarPath.trim()) {
			const trimmedAvatar = patch.avatarPath.trim();
			nextUi.vrmModel = trimmedAvatar;
			if (!patch.nvaPath) {
				nextUi.avatarProvider = /\.nva$/i.test(trimmedAvatar)
					? "naia-video-avatar"
					: "vrm";
			}
		}

		if (typeof patch.nvaPath === "string" && patch.nvaPath.trim()) {
			nextUi.nvaModel = patch.nvaPath.trim();
			nextUi.avatarProvider = "naia-video-avatar";
		}

		if (
			typeof patch.backgroundPath === "string" &&
			patch.backgroundPath.trim()
		) {
			const trimmedBg = patch.backgroundPath.trim();
			nextUi.backgroundVideo = trimmedBg;
			if (isImagePath(trimmedBg)) {
				nextUi.backgroundImage = trimmedBg;
			} else {
				delete nextUi.backgroundImage;
			}
		}

		if (typeof patch.bgmPath === "string" && patch.bgmPath.trim()) {
			nextUi.bgmTrack = patch.bgmPath.trim();
			nextUi.bgmSource = "local";
		}

		if (typeof patch.themeId === "string" && patch.themeId.trim()) {
			const trimmedTheme = patch.themeId.trim();
			if (SHELL_THEME_IDS.has(trimmedTheme)) {
				nextUi.theme = trimmedTheme;
			} else {
				const existingPrefs = isPlainRecord(nextUi.uiPreferences)
					? nextUi.uiPreferences
					: {};
				nextUi.uiPreferences = {
					...existingPrefs,
					b2cActiveThemeId: trimmedTheme,
				};
			}
		}

		await writeRemoteBridgeJsonFile(
			"naia-settings/ui-config.json",
			nextUi,
			activeFs,
		);
		uiConfigUpdated = true;
	}

	return { configUpdated, uiConfigUpdated };
}
