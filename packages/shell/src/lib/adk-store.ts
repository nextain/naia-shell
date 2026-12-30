import { invoke } from "@tauri-apps/api/core";
import { convertFileSrc } from "@tauri-apps/api/core";
import {
	type AppConfig,
	DERIVED_AGENT_ENV_KEYS,
	LAB_GATEWAY_URL,
	loadConfig,
	mergeBootConfig,
	saveConfig,
} from "./config";
import { applyKioskDemoMainModel } from "./config-seed";
import { createLocalMediaUrl } from "./local-media-url";
import { Logger } from "./logger";
import { SECRET_KEYS, deleteSecretKey, getSecretKey } from "./secure-store";
import {
	WEB_BACKGROUND_ASSETS,
	WEB_NVA_ASSETS,
	WEB_VRM_ASSETS,
	isDesktopWebCore,
	isWebMode,
	normalizeRetiredWebBackgroundInRecord,
	resolveWebPublicAssetUrl,
} from "./web-runtime/web-assets";
import { isBenignWebSettingsListError } from "./web-runtime/web-adk-policy";
import {
	listWebBgmMusicPaths,
	readWebBgmMusicBlob,
	webBgmFileName,
} from "./web-runtime/web-bgm-music";
import { listWebNvaAssets } from "./web-runtime/web-nva-archive";
import { resetWebAppData } from "./web-runtime/web-reset";
import { readHandoffWriteEpoch } from "./web-runtime/studio-handoff-intent";
import { WEB_ADK_PATH, webAdkOpfsPath } from "./web-runtime/web-adk-path";
import {
	type WebFs,
	getWebFs,
	runWithScopedWriteCommitGuard,
} from "./web-runtime/web-fs";
import {
	listWebBackgroundPaths,
	listWebVrmPaths,
	readWebSettingsAssetBlob,
} from "./web-runtime/web-settings-assets";
import {
	isRemoteBridgeAdkActive,
	normalizeRemoteBridgeAssetPath,
	readRemoteBridgeJsonFile,
	stripRemoteBridgeSecretKeys,
	useWebOrRemoteBridgeAdkFs,
	writeRemoteBridgeJsonFile,
} from "./web-runtime/remote-adk-bridge";
import {
	type SlotsManifest,
	buildSlotsManifest,
	serializeSlotsManifest,
} from "./slots/manifest";

const ADK_PATH_KEY = "naia-adk-path";

// App starts children before the workspace-owned config files have finished
// hydrating. A child may persist a harmless UI preference during that window,
// but its incomplete bootstrap object must never replace the config SoT.
// Standalone utility/test callers never begin this gate and retain the normal
// immediate-write behavior.
let configHydrationPending = false;
const configHydrationListeners = new Set<() => void>();

export function subscribeNaiaConfigHydration(listener: () => void): () => void {
	configHydrationListeners.add(listener);
	return () => configHydrationListeners.delete(listener);
}

function notifyConfigHydrationChanged(): void {
	for (const listener of configHydrationListeners) listener();
}

export function beginNaiaConfigHydration(): void {
	if (configHydrationPending) return;
	configHydrationPending = true;
	notifyConfigHydrationChanged();
}

export function completeNaiaConfigHydration(): void {
	if (!configHydrationPending) return;
	configHydrationPending = false;
	notifyConfigHydrationChanged();
}

export function isNaiaConfigHydrationPending(): boolean {
	return configHydrationPending;
}

// ── ADK Path ──────────────────────────────────────────────────────────────────

let adkBindingRevision = 0;
let configRestoreRevision = 0;

/** Monotonic counter incremented on every ADK binding change (detects ABA). */
export function getAdkBindingRevision(): number {
	return adkBindingRevision;
}

/** Native adk-path is the bootstrap authority; never migrate a WebView pointer. */
export async function bootstrapAdkPath(): Promise<void> {
	Logger.debug("adk-store", "bootstrap native workspace");
	const previous = getAdkPath();
	localStorage.removeItem(ADK_PATH_KEY);
	// Clear derived settings even when the path is unchanged: the data home may
	// have changed while the WebView profile was reused.
	localStorage.removeItem("naia-config");
	const path = await invoke<string | null>("read_naia_path_cache");
	if (path?.trim()) localStorage.setItem(ADK_PATH_KEY, path.trim());
	Logger.debug("adk-store", "native workspace restored", {
		selected: !!path,
		changed: previous !== path,
	});
}

export function getAdkPath(): string | null {
	try {
		if (typeof localStorage === "undefined") return null;
		return localStorage.getItem(ADK_PATH_KEY);
	} catch {
		return null;
	}
}

export async function setAdkPath(path: string): Promise<void> {
	// Normalize: remove trailing slash/backslash
	const normalized = path.replace(/[/\\]+$/, "");
	// Native rebinding is the commit point. Keep the existing bootstrap pointer
	// and config untouched while the agent is restarting or if the rebind fails.
	await invoke("write_naia_path_cache", { adkPath: normalized });
	adkBindingRevision++;
	localStorage.setItem(ADK_PATH_KEY, normalized);
	// config.workspaceRoot is defined as an adkPath mirror (see config.ts). The
	// two used to drift: onboarding's AdkSetupScreen writes only the adk path,
	// while a stale config.workspaceRoot could survive a partial reset — and
	// WorkspaceCenterArea prefers config.workspaceRoot, so the old repo (e.g.
	// the dev-detected alpha-adk) kept winning over the freshly selected path.
	// Mirror the value here so no caller can leave the two SoTs inconsistent.
	const cfg = loadConfig();
	if (cfg && cfg.workspaceRoot !== normalized) {
		saveConfig({ ...cfg, workspaceRoot: normalized });
	}
	// The workspace app is keepAlive and mounts during onboarding, before the
	// user has picked a workspace. Announce the new binding so it re-reads the
	// path and re-runs workspace_set_root instead of staying on whatever it
	// auto-detected first (the dev cwd). #447-6.
	if (typeof window !== "undefined") {
		window.dispatchEvent(
			new CustomEvent("naia-adk-path-changed", { detail: normalized }),
		);
	}
}

export function isAdkInitialized(): boolean {
	return !!getAdkPath();
}

export function clearAdkPath(): void {
	adkBindingRevision++;
	localStorage.removeItem(ADK_PATH_KEY);
}

/**
 * Forget only the selected workspace binding. The workspace and its settings
 * remain untouched; the next launch returns to the ADK setup screen.
 */
export async function resetAdkPathBinding(): Promise<void> {
	await invoke("clear_naia_path_cache");
	clearAdkPath();
	const cfg = loadConfig();
	if (cfg?.workspaceRoot !== undefined) {
		saveConfig({ ...cfg, workspaceRoot: undefined });
	}
}

/**
 * Reset only persisted application configuration. Workspace assets and
 * knowledge remain intact; credentials are removed from the secure store.
 * The bootstrap pointer is cleared last so a failed native/secure-store reset
 * remains retryable from the same workspace instead of silently resurrecting
 * a partial configuration on the next launch.
 */
export async function resetNaiaPersistedSettings(): Promise<void> {
	if (isWebMode()) {
		await resetWebAppData({ skipReload: true });
		return;
	}
	const adkPath = getAdkPath();
	if (adkPath) {
		await invoke("reset_naia_config_files", { adkPath });
	}
	await Promise.all(SECRET_KEYS.map((key) => deleteSecretKey(key)));
	localStorage.removeItem("naia-config");
	clearAdkPath();
}

// ── Asset listing ─────────────────────────────────────────────────────────────

export type NaiaAssetSubdir =
	| "vrm-files"
	| "background"
	| "bgm-musics"
	| "nva-files";

/**
 * Returns absolute file paths inside {adkPath}/naia-settings/{subdir}/.
 * 웹판에는 Tauri IPC가 없어 dist 번들 자산 카탈로그(/avatars/*, /backgrounds/*)를
 * 그대로 돌려준다. 데스크톱 아바타·배경 표시 코드는 URL을 그대로 fetch하므로
 * 호출자 변경 없이 동작한다 (새 렌더러 없음).
 */
export async function listNaiaAssets(
	subdir: NaiaAssetSubdir,
): Promise<string[]> {
	if (useWebOrRemoteBridgeAdkFs()) {
		if (subdir === "vrm-files") {
			const bundled = WEB_VRM_ASSETS.map((asset) => asset.url);
			let uploaded: string[];
			try {
				uploaded = await listWebVrmPaths();
			} catch (error) {
				if (!isBenignWebSettingsListError(error)) throw error;
				uploaded = [];
			}
			return [...bundled, ...uploaded];
		}
		// 폴더가 없거나 저장소 API가 없을 때만 빈 사용자 목록으로 접는다.
		// 권한·용량 등 나머지 오류는 호출자가 목록·기존 선택을 보존하고
		// 원인을 표시할 수 있도록 그대로 던진다.
		if (subdir === "background") {
			// 번들 카탈로그 뒤에 사용자가 올린 브라우저 저장소 파일을 붙인다.
			// 동명 파일도 각각 살린다(선택 식별자가 전체 경로라 겹치지 않음).
			const bundled = WEB_BACKGROUND_ASSETS.map((asset) => asset.url);
			let uploaded: string[];
			try {
				uploaded = await listWebBackgroundPaths();
			} catch (error) {
				if (!isBenignWebSettingsListError(error)) throw error;
				uploaded = [];
			}
			return [...bundled, ...uploaded];
		}
		if (subdir === "nva-files") {
			try {
				return await listWebNvaAssets();
			} catch (error) {
				if (!isBenignWebSettingsListError(error)) throw error;
				return [...WEB_NVA_ASSETS];
			}
		}
		// R10: 사용자가 이 브라우저에 올린 음악(OPFS).
		if (subdir === "bgm-musics") {
			try {
				return await listWebBgmMusicPaths();
			} catch (error) {
				if (!isBenignWebSettingsListError(error)) throw error;
				return [];
			}
		}
		return [];
	}
	const adkPath = getAdkPath();
	if (!adkPath) {
		return isDesktopWebCore() && subdir === "background"
			? WEB_BACKGROUND_ASSETS.map((asset) => asset.url)
			: [];
	}
	try {
		const filenames = await invoke<string[]>("list_naia_assets", {
			adkPath,
			subdir,
		});
		const sep = adkPath.includes("\\") ? "\\" : "/";
		const resolved = filenames.map(
			(name) => `${adkPath}${sep}naia-settings${sep}${subdir}${sep}${name}`,
		);
		if (resolved.length === 0 && isDesktopWebCore() && subdir === "background") {
			return WEB_BACKGROUND_ASSETS.map((asset) => asset.url);
		}
		return resolved;
	} catch {
		if (isDesktopWebCore() && subdir === "background") {
			return WEB_BACKGROUND_ASSETS.map((asset) => asset.url);
		}
		return [];
	}
}

/** Convert a local file path to an asset:// URL for use in <video>/<audio>/<img> */
export function toAssetUrl(filePath: string): string {
	return convertFileSrc(filePath);
}

const LOCAL_MIME_TYPES: Record<string, string> = {
	mp3: "audio/mpeg",
	ogg: "audio/ogg",
	wav: "audio/wav",
	aac: "audio/aac",
	flac: "audio/flac",
	m4a: "audio/mp4",
	png: "image/png",
	jpg: "image/jpeg",
	jpeg: "image/jpeg",
	webp: "image/webp",
	gif: "image/gif",
	bmp: "image/bmp",
	avif: "image/avif",
	mp4: "video/mp4",
	webm: "video/webm",
	mov: "video/quicktime",
};
const BLOB_URL_EXTS = new Set(Object.keys(LOCAL_MIME_TYPES));
const EXTRA_BLOB_MIME_TYPES: Record<string, string> = {
	json: "application/json",
	bin: "application/octet-stream",
};

/**
 * Read a local bundle/workspace file via Rust as a typed `Blob` (base64 IPC).
 * Used directly by desktop NVA / `CanonicalSpeechStage` `loadAssetBlob` and by
 * `toLocalBlobUrl`.
 */
export async function readLocalBlob(
	filePath: string,
	allowedBase = getAdkPath() ?? "",
): Promise<Blob> {
	const ext = filePath.split(".").pop()?.toLowerCase() ?? "";
	const mimeType = LOCAL_MIME_TYPES[ext] ?? EXTRA_BLOB_MIME_TYPES[ext] ?? "";
	if (isRemoteBridgeAdkActive()) {
		const remoteAssetPath = normalizeRemoteBridgeAssetPath(filePath);
		if (remoteAssetPath) {
			if (webBgmFileName(remoteAssetPath)) {
				return readWebBgmMusicBlob(remoteAssetPath);
			}
			if (
				remoteAssetPath.startsWith(
					`${WEB_ADK_PATH}/naia-settings/background/`,
				) ||
				remoteAssetPath.startsWith(
					`${WEB_ADK_PATH}/naia-settings/vrm-files/`,
				) ||
				remoteAssetPath.startsWith(`${WEB_ADK_PATH}/naia-settings/nva-files/`)
			) {
				return readWebSettingsAssetBlob(remoteAssetPath);
			}
			const bytes = await getWebFs().readBytes?.(
				webAdkOpfsPath(remoteAssetPath),
			);
			if (!bytes) {
				throw new DOMException("File not found", "NotFoundError");
			}
			const copy = new Uint8Array(bytes.byteLength);
			copy.set(bytes);
			return new Blob([copy], { type: mimeType });
		}
	}
	// Rust returns base64 to avoid JSON number-array OOM (14 MB file → ~200 MB JS heap).
	const b64 = await invoke<string>("read_local_binary", {
		path: filePath,
		allowedBase,
	});
	const raw = atob(b64);
	const bytes = new Uint8Array(raw.length);
	for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);
	return new Blob([bytes], { type: mimeType });
}


/**
 * Read a local file via Rust and return an object URL (blob:, or MediaSource for
 * webm video on Linux — see local-media-url.ts).
 * Works for images, audio, and video (IPC is local so transfer is fast).
 * Caller is responsible for revoking the returned URL when done.
 */
export async function toLocalBlobUrl(filePath: string): Promise<string> {
	const useRemoteOrWeb = useWebOrRemoteBridgeAdkFs();
	const effectivePath = isRemoteBridgeAdkActive()
		? (normalizeRemoteBridgeAssetPath(filePath) ?? filePath)
		: filePath;
	// 웹판 및 원격 Master Bridge ADK: dist 번들 자산·원격·blob/data URL은 fetch 가능한 그대로 둔다.
	// (웹 convertFileSrc는 identity라 아래 fallback과 결과가 같지만, 실패한
	//  read_local_binary 왕복 전에 바로 반환해 desktop_only 경고를 남기지 않는다.)
	if (
		(useRemoteOrWeb || isDesktopWebCore()) &&
		/^(https?:|blob:|data:|\/|avatars\/|assets\/|backgrounds\/|nva\/)/.test(
			effectivePath,
		)
	) {
		return resolveWebPublicAssetUrl(effectivePath);
	}
	// R10: 웹판·원격 브릿지 ADK에 올린 음악은 WebFs 에서 읽어 blob: URL 로 재생한다.
	if (useRemoteOrWeb && webBgmFileName(effectivePath)) {
		return createLocalMediaUrl(await readWebBgmMusicBlob(effectivePath));
	}
	// 설정에서 올린 배경·VRM·NVA 사용자 파일은 WebFs(OPFS 또는 원격 LocalBridgeWebFs)에서 읽어
	// 임시 Blob URL을 만든다(새로고침 뒤에도 같은 식별자로 다시 만든다).
	// 파일이 사라지면 호출자가 기본 배경으로 복구하도록 실패를 그대로 둔다.
	if (useRemoteOrWeb && effectivePath.startsWith(`${WEB_ADK_PATH}/`)) {
		if (
			effectivePath.startsWith(`${WEB_ADK_PATH}/naia-settings/background/`) ||
			effectivePath.startsWith(`${WEB_ADK_PATH}/naia-settings/vrm-files/`) ||
			effectivePath.startsWith(`${WEB_ADK_PATH}/naia-settings/nva-files/`)
		) {
			return createLocalMediaUrl(await readWebSettingsAssetBlob(effectivePath));
		}
		if (isRemoteBridgeAdkActive()) {
			return createLocalMediaUrl(await readLocalBlob(effectivePath));
		}
		return createLocalMediaUrl(await readWebSettingsAssetBlob(effectivePath));
	}
	const ext = filePath.split(".").pop()?.toLowerCase() ?? "";
	if (!BLOB_URL_EXTS.has(ext)) {
		// Video or unknown — asset URL (may fail on Windows, no workaround without streaming)
		return convertFileSrc(filePath);
	}
	try {
		return createLocalMediaUrl(await readLocalBlob(filePath));
	} catch {
		Logger.warn("adk-store", "local media read failed; using asset protocol", {
			extension: ext,
		});
		return convertFileSrc(filePath);
	}
}

/** Copy bundled default assets (VRM/background/BGM) into naia-settings on first init.
 *  Rust reads from the app resource directory directly — no IPC binary transfer. */
export async function copyBundledAssets(adkPath: string): Promise<void> {
	await invoke("copy_bundled_assets", { adkPath });
}

// ── File-based config ─────────────────────────────────────────────────────────

// G-03: Secret keys — stripped from config.json (flow via OS keychain / IPC creds_update).
const SECRET_CONFIG_KEYS = new Set([
	"apiKey",
	"naiaKey",
	"gatewayToken",
	"memoryEmbeddingApiKey",
	"memoryLlmApiKey",
	"subLlmApiKey",
	"qdrantApiKey",
	"broadcastStreamKey",
]);

// G-08: UI-only fields — naia-agent doesn't consume these. Stripped to prevent
// flattenConfig() from polluting process.env with THEME, APP_POSITION, BGM_TRACK, etc.
const UI_ONLY_CONFIG_KEYS = new Set([
	// UI-local preferences are grouped by the shell so individual screens can
	// migrate their legacy localStorage keys without adding agent fields.
	"uiPreferences",
	// Appearance
	"theme",
	"uiFontScale",
	"backgroundImage",
	"backgroundVideo",
	"vrmModel",
	"avatarProvider",
	"nvaModel",
	"customVrms",
	"customBgs",
	// Settings presentation preferences
	"modelSortMode",
	// STT/TTS UI features
	"sttProvider",
	"sttModel",
	"ttsEnabled",
	"ttsVoice",
	"ttsProvider",
	"ttsOutputDeviceId",
	"sttInputDeviceId",
	"vllmSttHost",
	"vllmSttModel",
	"vllmTtsHost",
	// Voice/Live UI
	"liveProvider",
	"liveVoice",
	"liveModel",
	"voice",
	"voiceConversation",
	// App layout
	"appPosition",
	"appVisible",
	"appSize",
	"deletedApps",
	// BGM / media player state
	"bgmTrack",
	"bgmSource",
	"bgmYoutubeVideoId",
	"bgmYoutubeTitle",
	"bgmYoutubeChannel",
	"bgmYoutubeThumbnail",
	"bgmYoutubeBackgroundVideo",
	"bgmVolume",
	"bgmPlaying",
	// Broadcast streaming UI settings (0.2.6)
	"broadcastPlatform",
	"broadcastServerUrl",
	"broadcastResolution",
	"broadcastRestoreToken",
	// Opt-in proactive speech profile (shell configures agent at startup)
	"proactiveSpeechProfile",
	"proactiveSpeechPermitted",
	"proactiveSpeechIdleMs",
	"proactiveSpeechIntervalMs",
	"proactiveSpeechTimezone",
	"proactiveSpeechBgmAutoPlay",
	"proactiveSpeechWeatherConsented",
	"proactiveSpeechWeatherLatitude",
	"proactiveSpeechWeatherLongitude",
	"proactiveSpeechKnowledgeScope",
	// Gateway TTS routing (UI-side routing, not agent)
	"gatewayTtsAuto",
	"gatewayTtsMode",
	// User display ID (not used by agent directly)
	"naiaUserId",
]);

function stripForAgent(
	config: Record<string, unknown>,
): Record<string, unknown> {
	const out: Record<string, unknown> = {};
	for (const [k, v] of Object.entries(config)) {
		if (
			SECRET_CONFIG_KEYS.has(k) ||
			UI_ONLY_CONFIG_KEYS.has(k) ||
			DERIVED_AGENT_ENV_KEYS.has(k)
		)
			continue;
		if (k === "mainModelThinkingLevels" && v && typeof v === "object" && !Array.isArray(v)) {
			const levels: Record<string, string> = {};
			for (const [key, value] of Object.entries(v)) {
				try {
					const pair: unknown = JSON.parse(key);
					if (Array.isArray(pair) && pair.length === 2 && pair.every(part => typeof part === "string" && part.length > 0 && part.length <= 300 && !/[\u0000-\u001f]/.test(part)) && typeof value === "string" && ["off", "low", "high", "xhigh", "max"].includes(value)) levels[JSON.stringify(pair)] = value;
				} catch { /* Invalid keys are not configuration. */ }
			}
			out[k] = levels;
			continue;
		}
		if (k === "llmRoles" && v && typeof v === "object" && !Array.isArray(v)) {
			const roles: Record<string, unknown> = {};
			for (const role of ["expert", "main", "sub", "memory"]) {
				const raw = (v as Record<string, unknown>)[role];
				if (!raw || typeof raw !== "object" || Array.isArray(raw)) continue;
				const source = raw as Record<string, unknown>;
				const clean: Record<string, string> = {};
				for (const field of [
					"provider",
					"model",
					"baseUrl",
					"credentialRef",
					"inherit",
				]) {
					if (typeof source[field] === "string" && source[field])
						clean[field] = source[field] as string;
				}
				if (typeof source.thinkingLevel === "string" && ["off", "low", "high", "xhigh", "max"].includes(source.thinkingLevel)) {
					clean.thinkingLevel = source.thinkingLevel;
				}
				if (Object.keys(clean).length) roles[role] = clean;
			}
			out[k] = roles;
			continue;
		}
		out[k] = v;
	}
	return out;
}

/**
 * Build the explicit env-var mappings that naia-agent's loadEnvAndConfig()
 * cannot derive from camelCase flattenConfig() alone.
 *
 * G-02: ollama/vllm → OPENAI_BASE_URL
 * G-05: memoryEmbeddingProvider → NAIA_EMBED_PROVIDER / NAIA_EMBED_MODEL
 * G-07: nextain → NAIA_MAIN_PROVIDER=naia (not "nextain")
 * CR-fix-1: nextain → NAIA_ANYLLM_BASE_URL (naia-agent:241 requires both KEY+URL)
 */
export function buildNaiaConfigEnv(cfg: {
	provider?: string;
	model?: string;
	ollamaHost?: string;
	vllmHost?: string;
	naiaGatewayUrl?: string;
	memoryEmbeddingProvider?: string;
	memoryEmbeddingModel?: string;
	memoryEmbeddingBaseUrl?: string;
	memoryLlmProvider?: string;
	memoryLlmModel?: string;
	memoryLlmBaseUrl?: string;
	agentName?: string;
	userName?: string;
	speechStyle?: string;
	locale?: string;
}): Record<string, string> {
	const out: Record<string, string> = {};

	// NAIA_MAIN_PROVIDER / NAIA_MAIN_MODEL — flattenConfig produces PROVIDER/MODEL,
	// not NAIA_MAIN_*. Write them explicitly so --stdio mode resolves the right branch.
	if (cfg.provider) {
		out.NAIA_MAIN_PROVIDER = cfg.provider === "nextain" ? "naia" : cfg.provider;
	}
	if (cfg.model) out.NAIA_MAIN_MODEL = cfg.model;

	// NAIA_ANYLLM_BASE_URL — naia-agent buildLLMClient() requires BOTH
	// NAIA_ANYLLM_API_KEY AND NAIA_ANYLLM_BASE_URL to activate the naia branch.
	// Without this, standalone cold-start falls through to lower-priority providers.
	if (cfg.provider === "nextain") {
		out.NAIA_ANYLLM_BASE_URL = cfg.naiaGatewayUrl?.trim() || LAB_GATEWAY_URL;
	}

	// OPENAI_BASE_URL is scoped to the active provider so a saved host can never leak.
	// #602: 타사 직결 openai 공급자는 제거됐다 — 로컬 ollama/vllm(OpenAI 호환)만 남는다.
	if (cfg.provider === "ollama" && cfg.ollamaHost) {
		out.OPENAI_BASE_URL = `${cfg.ollamaHost.replace(/\/+$/, "").replace(/\/v1$/, "")}/v1`;
	} else if (cfg.provider === "vllm" && cfg.vllmHost) {
		out.OPENAI_BASE_URL = cfg.vllmHost.replace(/\/?$/, "/v1");
	}

	// NAIA_EMBED_PROVIDER / NAIA_EMBED_MODEL — optional; absent = OfflineEmbeddingProvider.
	const ep = cfg.memoryEmbeddingProvider;
	if (ep && ep !== "none" && ep !== "offline") {
		const embedDefaults: Record<string, string> = {
			naia: "google/text-embedding-004",
			vllm: "BAAI/bge-m3",
			ollama: "nomic-embed-text",
		};
		out.NAIA_EMBED_PROVIDER = ep;
		out.NAIA_EMBED_MODEL = cfg.memoryEmbeddingModel || embedDefaults[ep] || "";
		if (cfg.memoryEmbeddingBaseUrl) {
			out.NAIA_EMBED_BASE_URL = cfg.memoryEmbeddingBaseUrl;
		}
	}

	if (cfg.agentName) out.NAIA_AGENT_NAME = cfg.agentName;
	if (cfg.userName) out.NAIA_USER_NAME = cfg.userName;
	if (cfg.speechStyle) out.NAIA_SPEECH_STYLE = cfg.speechStyle;
	if (cfg.locale) out.NAIA_LOCALE = cfg.locale;

	if (cfg.memoryLlmProvider && cfg.memoryLlmProvider !== "none") {
		out.NAIA_LLM_PROVIDER = cfg.memoryLlmProvider;
		if (cfg.memoryLlmModel) out.NAIA_LLM_MODEL = cfg.memoryLlmModel;
		if (cfg.memoryLlmBaseUrl) out.NAIA_LLM_BASE_URL = cfg.memoryLlmBaseUrl;
	}

	return out;
}

/**
 * G-04: Map a naia-os API key field + provider → the naia-agent env var name.
 * Returns null when the provider doesn't use a keychain-storable key
 * (e.g. ollama/vllm are open, gemini routes through naia-cloud).
 */
function resolveAgentEnvKey(
	provider: string,
	keyField: "apiKey" | "naiaKey",
): string | null {
	if (keyField === "naiaKey") return "NAIA_ANYLLM_API_KEY";
	// #329 fix: `apiKey` and `naiaKey` MUST NOT map to the same env var.
	// Pre-fix, `provider === "nextain"` mapped both fields to
	// `NAIA_ANYLLM_API_KEY`, so a stale `apiKey` from an earlier session would
	// overwrite the valid `naiaKey` via the secret IPC race — observed as
	// `[오류] Unauthorized` in 2026-05-26 e2e 04 debugging. nextain provider uses
	// `naiaKey` only; the `apiKey` field has no meaning here.
	if (provider === "nextain") return null;
	// #602: 타사 직결 클라우드 LLM 공급자(openai/anthropic/gemini/xai/zai=glm)는
	// 흔적 없이 제거됐다 — 그들의 direct API 키 매핑도 함께 지운다. 남는 원격 ollama 만
	// OpenAI 호환 클라이언트라 키를 쓰고, 나머지(vllm/claude-code-cli/codex/grok)는
	// 로컬·CLI 로그인이라 저장 키가 없다.
	if (provider === "ollama") return "OPENAI_API_KEY";
	return null;
}

/**
 * Write an API key to naia-agent's OS keychain (DPAPI/macOS Keychain/Secret Service)
 * so the standalone agent can read it on startup without a separate `naia-agent login`.
 * Silently no-ops if the provider doesn't use a keychain-storable key.
 */
export async function writeAgentKey(
	provider: string,
	keyField: "apiKey" | "naiaKey",
	value: string,
): Promise<void> {
	await writeAgentKeyStrict(provider, keyField, value).catch(() => {
		// Best-effort callers still have an in-process creds_update fallback.
	});
}

/**
 * Persist a provider credential for flows that cannot report completion until
 * the standalone Agent can recover the same credential after a restart.
 */
export async function writeAgentKeyStrict(
	provider: string,
	keyField: "apiKey" | "naiaKey",
	value: string,
): Promise<void> {
	const adkPath = getAdkPath();
	return writeAgentKeyStrictAtPath(provider, keyField, value, adkPath);
}

/**
 * Persist a provider credential to a previously captured ADK.
 *
 * OAuth callbacks can yield after the user switches workspaces.  The caller
 * captures this path before its first await and native code rejects a changed
 * workspace instead of writing the callback credential into the new ADK.
 */
export async function writeAgentKeyStrictAtPath(
	provider: string,
	keyField: "apiKey" | "naiaKey",
	value: string,
	adkPath: string | null,
): Promise<void> {
	if (!adkPath) throw new Error("ADK path is not configured");
	if (!value) throw new Error("Agent credential is empty");
	const envKey = resolveAgentEnvKey(provider, keyField);
	if (!envKey) return;
	await invoke("write_agent_key", { adkPath, envKey, value });
}

/**
 * Write a non-provider-scoped secret to the agent's OS keychain under an explicit
 * account name (envKey). 메모리 비밀(embed/qdrant/llm apiKey)처럼 provider 매핑이 없는
 * 시크릿용 — config.json 에서 strip 되므로 agent 가 키체인 account(NAIA_MEMORY_*_API_KEY)로 읽는다.
 * envKey 는 alphanumeric + underscore 만(Rust write_agent_key 검증). 빈 값/adk 없음 = no-op.
 */
export async function writeAgentSecret(
	envKey: string,
	value: string,
): Promise<void> {
	const adkPath = getAdkPath();
	return writeAgentSecretAtPath(envKey, value, adkPath);
}

/** Persist a non-provider secret to a captured ADK, rejecting a changed path. */
export async function writeAgentSecretAtPath(
	envKey: string,
	value: string,
	adkPath: string | null,
): Promise<void> {
	if (!adkPath || !value) return;
	await invoke("write_agent_key", { adkPath, envKey, value }).catch(() => {
		// Non-fatal — env fallback / next save retries.
	});
}

/**
 * provider 의 키(apiKey/naiaKey)가 *저장돼 있는지*만 확인한다(값은 안 가져옴 — 비밀을 webview 로 되읽지
 * 않는다). 근거 = naia-settings/credentials 매니페스트. Settings 가 입력란을 `*****`(저장됨)로 마스킹하는 데 사용.
 */
export async function agentKeyExists(
	provider: string,
	keyField: "apiKey" | "naiaKey",
): Promise<boolean> {
	const adkPath = getAdkPath();
	if (!adkPath) return false;
	const envKey = resolveAgentEnvKey(provider, keyField);
	if (!envKey) return false;
	return invoke<boolean>("agent_key_exists", { adkPath, envKey }).catch(
		() => false,
	);
}

/**
 * Reads the workspace configuration file.  A workspace may be in the middle of
 * first-run creation, so callers must treat this as a partial configuration and
 * provide their own required-field defaults before using it as an AppConfig.
 */
function isDesktopRemoteBridgeAdk(): boolean {
	return !isWebMode() && isRemoteBridgeAdkActive();
}

function resolveAdkPath(adkPathOverride?: string | null): string | null {
	if (adkPathOverride !== undefined) return adkPathOverride;
	return getAdkPath() ?? (isDesktopRemoteBridgeAdk() ? WEB_ADK_PATH : null);
}

function parsePersistedConfig<T extends object>(
	command: string,
	json: unknown,
): T | null {
	if (typeof json !== "string") {
		throw new Error(`${command}_invalid_response`);
	}
	if (json.trim() === "") return null;
	const parsed: unknown = JSON.parse(json);
	if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
		throw new Error(`${command}_invalid_json`);
	}
	return parsed as T;
}

export interface ReadNaiaConfigOptions {
	/** Optional captured WebFs adapter so reads stay bound to the original storage. */
	fs?: WebFs;
	/** Optional captured OPFS root directory name (e.g. `WEB_ADK_OPFS_DIR`). */
	adkOpfsDir?: string;
}

function resolveOpfsRelPath(rel: string, adkOpfsDir?: string): string {
	const cleanDir = adkOpfsDir?.trim().replace(/^\/+|\/+$/g, "");
	return cleanDir ? `${cleanDir}/${rel}` : webAdkOpfsPath(rel);
}

export async function readNaiaConfigUnlocked(
	adkPathOverride?: string | null,
	options?: ReadNaiaConfigOptions,
): Promise<Partial<AppConfig> | null> {
	const adkPath = resolveAdkPath(adkPathOverride);
	if (!adkPath) return null;
	if (isDesktopRemoteBridgeAdk()) {
		return readRemoteBridgeJsonFile<Partial<AppConfig>>(
			"naia-settings/config.json",
			options?.fs,
		);
	}
	if (options?.fs && isWebMode() && adkPath === WEB_ADK_PATH) {
		const content = await options.fs.readText(
			resolveOpfsRelPath("naia-settings/config.json", options.adkOpfsDir),
		);
		return parsePersistedConfig<Partial<AppConfig>>(
			"read_naia_config",
			content ?? "",
		);
	}
	const json = await invoke<unknown>("read_naia_config", { adkPath });
	return parsePersistedConfig<Partial<AppConfig>>("read_naia_config", json);
}

export async function readNaiaConfig(
	adkPathOverride?: string | null,
	options?: ReadNaiaConfigOptions,
): Promise<Partial<AppConfig> | null> {
	return withWebConfigLock(() =>
		readNaiaConfigUnlocked(adkPathOverride, options),
	);
}

/**
 * Cross-seam contract (UC-MODEL-SELECT): a provider/model SELECTION in the UI must
 * become the agent's persisted config — both the `model` field (read by the gRPC
 * agent on ReloadSettings/SetWorkspace) AND the NAIA_MAIN_MODEL env (stdio fallback).
 *
 * Pure on purpose: the production bug (2026-06-17) was that the model dropdown +
 * handleProviderChange only called setModel/setProvider (React state) and never
 * persisted, so the agent kept loading a stale model (e.g. an omni
 * `gemini-2.5-flash-live` left over from a prior voice session) while the UI showed
 * the newly-picked `gemini-3.1-flash-lite`. No test exercised the UI→config seam
 * (every e2e injected config via writeConfig), so it shipped silently. This function
 * is the contract anchor: given the current config + a selection, it returns the exact
 * config that must be persisted. Callers persist it via saveConfig + writeNaiaConfig.
 */
export function applyModelSelectionToConfig(
	current: Record<string, unknown> | null,
	provider: string,
	model: string,
): Record<string, unknown> {
	const previousRoles = current?.llmRoles;
	const roles =
		previousRoles &&
		typeof previousRoles === "object" &&
		!Array.isArray(previousRoles)
			? (previousRoles as Record<string, unknown>)
			: {};
	const previousMain = roles.main;
	const main =
		previousMain &&
		typeof previousMain === "object" &&
		!Array.isArray(previousMain)
			? (previousMain as Record<string, unknown>)
			: {};
	// A provider/model switch is an immediate main-role edit too. Keeping only
	// the legacy flat fields here was the stale-main-provider seam that made
	// the UI and the reloaded agent disagree until a later Apply click.
	const next = applyKioskDemoMainModel({
		...(current ?? {}),
		provider,
		model,
		llmRoles: { ...roles, main: { ...main, provider, model } },
	} as Partial<AppConfig>) as Record<string, unknown>;
	return {
		...next,
		...buildNaiaConfigEnv(next as Parameters<typeof buildNaiaConfigEnv>[0]),
	};
}

// ── 워크스페이스별 UI 정체성(VRM/배경/BGM) — ui-config.json (agent 미소비, env 오염 방지) ──────────
// config.json 은 agent 가 읽어 stripForAgent 로 UI키가 제거됨 → UI 설정이 전역 localStorage 에만 살았다.
// "localStorage = adkPath 뿐" (UC-CONFIG-SOT / FR-CONFIG-SOT.4) 를 지키려면 **config.json 에서 strip 하는
// UI 키 = ui-config.json 에 저장하는 키** 가 일치해야 한다 — 안 그러면 어느 파일에도 SoT 가 없는 키
// (vllmTtsHost·theme·appPosition 등)가 부팅 시 기본값으로 리셋된다(로컬 보이스 호스트 저장 안 됨 회귀).
// 따라서 ui-config.json 에는 `UI_ONLY_CONFIG_KEYS` 전체를 저장하되, **영속 부적절한 세션/휘발 상태만 제외**한다.
const UI_SESSION_ONLY_KEYS = new Set<string>([
	// 미디어 재생 중 여부 — 휘발 UI 상태(다음 실행에 이어서 재생하지 않는다).
	"bgmPlaying",
]);

/** ui-config.json 에 저장할 UI 키 = UI_ONLY 전체 − 세션/휘발 상태. */
export const UI_PERSIST_KEYS: readonly string[] = [...UI_ONLY_CONFIG_KEYS].filter(
	(k) => !UI_SESSION_ONLY_KEYS.has(k),
);

/**
 * Applies a UI-config patch without treating an omitted key as a delete.
 *
 * During boot several independent UI components persist their own small state
 * (for example BGM volume).  Those callers do not necessarily have the fully
 * hydrated configuration yet.  Replacing ui-config.json with that subset
 * erased the selected NVA and local voice host.  An own property with
 * `undefined` remains an explicit delete, so Settings can still clear a
 * persisted choice deliberately.
 */
function isPlainRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Merge a `uiPreferences` delta onto freshly read on-disk preferences so a
 * delayed preference write never replaces unrelated themes, cards, active
 * selection, voices, or unknown fields.
 */
function mergeUiPreferencesPatch(
	persisted: unknown,
	patch: Record<string, unknown>,
): Record<string, unknown> {
	const next: Record<string, unknown> = isPlainRecord(persisted)
		? { ...persisted }
		: {};
	for (const [key, value] of Object.entries(patch)) {
		if (key === "__proto__" || key === "constructor" || key === "prototype") {
			continue;
		}
		if (value === undefined) {
			delete next[key];
		} else {
			next[key] = value;
		}
	}
	return next;
}

function mergeUiConfigPatch(
	persisted: Record<string, unknown> | null,
	patch: Record<string, unknown>,
): Record<string, unknown> {
	const next = { ...(persisted ?? {}) };
	for (const key of UI_PERSIST_KEYS) {
		if (!Object.prototype.hasOwnProperty.call(patch, key)) continue;
		if (key === "uiPreferences") {
			if (patch[key] === undefined) {
				delete next[key];
			} else if (isPlainRecord(patch[key])) {
				next[key] = mergeUiPreferencesPatch(
					persisted?.uiPreferences,
					patch[key],
				);
			}
			continue;
		}
		if (patch[key] === undefined) {
			delete next[key];
		} else {
			next[key] = patch[key];
		}
	}
	return next;
}

export interface PriorFieldState {
	present: boolean;
	value: unknown;
}

export interface UiConfigRollbackInfo {
	adkPath: string;
	/** Captured original WebFs adapter reference for rollback isolation. */
	fs?: WebFs;
	/** Captured OPFS path for `ui-config.json`. */
	uiOpfsPath?: string;
	priorUiText: string | null;
	writtenUiText: string;
	/** Exact prior and written states for top-level UI_PERSIST_KEYS touched by this commit. */
	priorUiKeys?: Record<string, PriorFieldState>;
	writtenUiKeys?: Record<string, PriorFieldState>;
	/** Delta keys written by this commit for surgical rollback when ui-config changed concurrently. */
	uiPreferencesDelta?: Record<string, unknown>;
	/** Exact prior values for keys in `uiPreferencesDelta` (absent = did not exist). */
	priorUiPreferences?: Record<string, PriorFieldState>;
	/** Exact written values for keys in `uiPreferencesDelta` (only revert if still unchanged). */
	writtenUiPreferences?: Record<string, PriorFieldState>;
	/** Internal idempotency guard so layered catch blocks never double-revert. */
	rolledBack?: boolean;
}

export interface ConfigJsonRollbackInfo {
	adkPath: string;
	fs?: WebFs;
	configOpfsPath?: string;
	priorConfigText: string | null;
	writtenConfigText: string;
	priorConfigKeys?: Record<string, PriorFieldState>;
	writtenConfigKeys?: Record<string, PriorFieldState>;
	rolledBack?: boolean;
}

export interface WriteNaiaConfigOptions {
	/**
	 * Optional commit-time guard invoked under `withWebConfigLock` before and
	 * during OPFS `writeBytes` commits. When it throws, no commit completes and
	 * any earlier file written in the same transaction is rolled back.
	 */
	assertBeforeCommit?: () => void;
	/** Optional captured WebFs adapter so writes and rollbacks stay bound to one storage. */
	fs?: WebFs;
	/** Optional captured OPFS root directory name (e.g. `WEB_ADK_OPFS_DIR`). */
	adkOpfsDir?: string;
	/** Optional callback populated with rollback info after `ui-config.json` commits. */
	onUiRollbackInfo?: (info: UiConfigRollbackInfo) => void;
	/** Optional callback populated with rollback info after `config.json` commits. */
	onConfigRollbackInfo?: (info: ConfigJsonRollbackInfo) => void;
}

function jsonValuesEqual(a: unknown, b: unknown): boolean {
	if (Object.is(a, b)) return true;
	if (typeof a !== typeof b || a === null || b === null) return false;
	if (Array.isArray(a) || Array.isArray(b)) {
		if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) {
			return false;
		}
		for (let i = 0; i < a.length; i++) {
			if (!jsonValuesEqual(a[i], b[i])) return false;
		}
		return true;
	}
	if (typeof a === "object" && typeof b === "object") {
		const recA = a as Record<string, unknown>;
		const recB = b as Record<string, unknown>;
		const keysA = Object.keys(recA).filter((k) => recA[k] !== undefined);
		const keysB = Object.keys(recB).filter((k) => recB[k] !== undefined);
		if (keysA.length !== keysB.length) return false;
		for (const key of keysA) {
			if (
				!Object.prototype.hasOwnProperty.call(recB, key) ||
				!jsonValuesEqual(recA[key], recB[key])
			) {
				return false;
			}
		}
		return true;
	}
	return false;
}

function fieldStatesMatchCurrent(
	record: Record<string, unknown>,
	key: string,
	written: PriorFieldState | undefined,
): boolean {
	if (!written) return true;
	const hasCurrent = Object.prototype.hasOwnProperty.call(record, key);
	if (!written.present) return !hasCurrent;
	return hasCurrent && jsonValuesEqual(record[key], written.value);
}

function captureFieldStates(
	record: Record<string, unknown> | null,
	keys: Iterable<string>,
): Record<string, PriorFieldState> {
	const out: Record<string, PriorFieldState> = {};
	const base = record ?? {};
	for (const key of keys) {
		if (key === "__proto__" || key === "constructor" || key === "prototype") {
			continue;
		}
		if (
			Object.prototype.hasOwnProperty.call(base, key) &&
			base[key] !== undefined
		) {
			out[key] = { present: true, value: snapshotConfig(base[key]) };
		} else {
			out[key] = { present: false, value: undefined };
		}
	}
	return out;
}

function capturePriorUiPreferences(
	persisted: Record<string, unknown> | null,
	patch: Record<string, unknown>,
): Record<string, PriorFieldState> | undefined {
	if (!isPlainRecord(patch.uiPreferences)) return undefined;
	const prior = isPlainRecord(persisted?.uiPreferences)
		? persisted.uiPreferences
		: {};
	return captureFieldStates(prior, Object.keys(patch.uiPreferences));
}

function normalizeJsonTextForWebWrite(jsonVal: string): string {
	try {
		const parsed = JSON.parse(jsonVal) as unknown;
		if (isPlainRecord(parsed) && normalizeRetiredWebBackgroundInRecord(parsed)) {
			return JSON.stringify(parsed, null, 2);
		}
	} catch {
		// Caller already validated JSON.
	}
	return jsonVal;
}

async function rollbackUiConfigUnlocked(
	info: UiConfigRollbackInfo | null | undefined,
): Promise<void> {
	if (!info || info.rolledBack || !isWebMode() || info.adkPath !== WEB_ADK_PATH) {
		return;
	}
	info.rolledBack = true;
	const uiOpfsPath = info.uiOpfsPath ?? webAdkOpfsPath("naia-settings/ui-config.json");
	const fs = info.fs ?? getWebFs();
	const currentText = await fs.readText(uiOpfsPath).catch(() => null);
	if (currentText === info.writtenUiText) {
		if (info.priorUiText === null) {
			await fs.removeFile?.(uiOpfsPath, { userInitiated: true }).catch(() => {});
		} else {
			await fs
				.writeBytes(uiOpfsPath, info.priorUiText, { userInitiated: true })
				.catch(() => {});
		}
		return;
	}
	if (!currentText) return;
	if (!info.priorUiPreferences && !info.priorUiKeys) return;
	try {
		const current = JSON.parse(currentText) as Record<string, unknown>;
		if (!isPlainRecord(current)) return;
		let changed = false;
		if (info.priorUiKeys) {
			for (const [key, prior] of Object.entries(info.priorUiKeys)) {
				const written = info.writtenUiKeys?.[key];
				if (!fieldStatesMatchCurrent(current, key, written)) continue;
				if (prior.present) current[key] = snapshotConfig(prior.value);
				else delete current[key];
				changed = true;
			}
		}
		if (info.priorUiPreferences) {
			const prefs = isPlainRecord(current.uiPreferences)
				? { ...current.uiPreferences }
				: {};
			let prefsChanged = false;
			for (const [key, prior] of Object.entries(info.priorUiPreferences)) {
				const written = info.writtenUiPreferences?.[key];
				if (!fieldStatesMatchCurrent(prefs, key, written)) continue;
				if (prior.present) prefs[key] = snapshotConfig(prior.value);
				else delete prefs[key];
				prefsChanged = true;
			}
			if (prefsChanged) {
				current.uiPreferences = prefs;
				changed = true;
			}
		}
		if (changed) {
			await fs.writeBytes(uiOpfsPath, JSON.stringify(current, null, 2));
		}
	} catch {
		// Best-effort surgical rollback.
	}
}

async function rollbackConfigUnlocked(
	info: ConfigJsonRollbackInfo | null | undefined,
): Promise<void> {
	if (!info || info.rolledBack || !isWebMode() || info.adkPath !== WEB_ADK_PATH) {
		return;
	}
	info.rolledBack = true;
	const configOpfsPath =
		info.configOpfsPath ?? webAdkOpfsPath("naia-settings/config.json");
	const fs = info.fs ?? getWebFs();
	const currentText = await fs.readText(configOpfsPath).catch(() => null);
	if (currentText === info.writtenConfigText) {
		if (info.priorConfigText === null) {
			await fs
				.removeFile?.(configOpfsPath, { userInitiated: true })
				.catch(() => {});
		} else {
			await fs
				.writeBytes(configOpfsPath, info.priorConfigText, { userInitiated: true })
				.catch(() => {});
		}
		return;
	}
	if (!currentText || !info.priorConfigKeys) return;
	try {
		const current = JSON.parse(currentText) as Record<string, unknown>;
		if (!isPlainRecord(current)) return;
		let changed = false;
		for (const [key, prior] of Object.entries(info.priorConfigKeys)) {
			const written = info.writtenConfigKeys?.[key];
			if (!fieldStatesMatchCurrent(current, key, written)) continue;
			if (prior.present) current[key] = snapshotConfig(prior.value);
			else delete current[key];
			changed = true;
		}
		if (changed) {
			await fs.writeBytes(configOpfsPath, JSON.stringify(current, null, 2));
		}
	} catch {
		// Best-effort surgical rollback.
	}
}

/**
 * Roll back a previously committed guarded `ui-config.json` write inside
 * `withWebConfigLock`, using the captured original storage adapter when present.
 * Restores exact prior bytes when untouched, or reverts only keys still equal
 * to what this commit wrote (both top-level UI_PERSIST_KEYS and uiPreferences).
 */
export async function rollbackUiConfigIfNeeded(
	info: UiConfigRollbackInfo | null | undefined,
): Promise<void> {
	if (!info || info.rolledBack || !isWebMode() || info.adkPath !== WEB_ADK_PATH) {
		return;
	}
	await withWebConfigLock(() => rollbackUiConfigUnlocked(info)).catch(() => {});
}

/**
 * Roll back a previously committed guarded `config.json` write inside
 * `withWebConfigLock`, using the captured original storage adapter when present.
 */
export async function rollbackConfigIfNeeded(
	info: ConfigJsonRollbackInfo | null | undefined,
): Promise<void> {
	if (!info || info.rolledBack || !isWebMode() || info.adkPath !== WEB_ADK_PATH) {
		return;
	}
	await withWebConfigLock(() => rollbackConfigUnlocked(info)).catch(() => {});
}

/**
 * Execute a config read-modify-write inside `withWebConfigLock` (and the
 * serialized `naiaConfigWriteTail`) so checks against fresh on-disk state
 * (e.g. selective card voice clearing) cannot race with another tab.
 */
export function runConfigMutationUnderLock<T>(
	adkPathOverride: string | null | undefined,
	task: (ctx: {
		adkPath: string;
		agentConfig: Record<string, unknown> | null;
		uiConfig: Record<string, unknown> | null;
	}) => Promise<{ result: T; patch?: Record<string, unknown> | null }>,
): Promise<T> {
	const adkPath = resolveAdkPath(adkPathOverride);
	if (!adkPath) return Promise.reject(new Error("workspace required"));
	let capturedResult!: T;
	const operation = naiaConfigWriteTail.then(async () => {
		capturedResult = await withWebConfigLock(async () => {
			let agentConfig: Record<string, unknown> | null = null;
			let uiConfig: Record<string, unknown> | null = null;
			try {
				agentConfig = (await readNaiaConfigUnlocked(adkPath)) as Record<string, unknown> | null;
			} catch {
				agentConfig = null;
			}
			try {
				uiConfig = await readNaiaUiConfigUnlocked(adkPath);
			} catch {
				uiConfig = null;
			}
			const { result, patch } = await task({ adkPath, agentConfig, uiConfig });
			if (patch) {
				await writeNaiaConfigUnlocked(patch, adkPath);
			}
			return result;
		});
		await reloadAgentSettings().catch(() => {});
	});
	naiaConfigWriteTail = operation.then(
		() => undefined,
		() => undefined,
	);
	return operation.then(() => capturedResult);
}

/** UI 정체성 키만 `{adkPath}/naia-settings/ui-config.json` 에 저장(FR-WS.2). */
async function writeNaiaUiConfigNow(
	config: Record<string, unknown>,
	adkPathOverride?: string | null,
	agentConfigHasLocale = false,
	options?: WriteNaiaConfigOptions,
): Promise<boolean> {
	const adkPath = resolveAdkPath(adkPathOverride);
	if (!adkPath) return false;
	const guard = options?.assertBeforeCommit;
	let guardFailed = false;
	let guardError: unknown = null;
	const trackedGuard = guard
		? () => {
				try {
					guard();
				} catch (err) {
					guardFailed = true;
					guardError = err;
					throw err;
				}
			}
		: undefined;
	const useScopedWebGuard = Boolean(
		trackedGuard && isWebMode() && adkPath === WEB_ADK_PATH,
	);
	const capturedFs = options?.fs;
	const readOpts: ReadNaiaConfigOptions | undefined =
		capturedFs || options?.adkOpfsDir
			? {
					...(capturedFs ? { fs: capturedFs } : {}),
					...(options?.adkOpfsDir ? { adkOpfsDir: options.adkOpfsDir } : {}),
				}
			: undefined;
	const uiOpfsPath = resolveOpfsRelPath(
		"naia-settings/ui-config.json",
		options?.adkOpfsDir,
	);
	let localRollbackInfo: UiConfigRollbackInfo | null = null;
	try {
		trackedGuard?.();
		// Preserve existing selections when a caller supplies only the UI fields it
		// owns. An empty file is a valid first-run state; I/O and malformed data
		// return false here so the enclosing config transaction can reject it.
		const persistedUi = await readNaiaUiConfigUnlocked(adkPath, readOpts);
		trackedGuard?.();
		const touchedTopKeys = new Set<string>();
		for (const key of UI_PERSIST_KEYS) {
			if (key === "uiPreferences") continue;
			if (Object.prototype.hasOwnProperty.call(config, key)) {
				touchedTopKeys.add(key);
			}
		}
		if (agentConfigHasLocale) {
			touchedTopKeys.add("locale");
		}
		const fsForRollback =
			useScopedWebGuard || (capturedFs && isWebMode() && adkPath === WEB_ADK_PATH)
				? (capturedFs ?? getWebFs())
				: undefined;
		const priorUiText =
			fsForRollback && (guard || options?.onUiRollbackInfo)
				? await fsForRollback.readText(uiOpfsPath).catch(() => null)
				: null;
		const priorUiPrefsSnapshot =
			guard || options?.onUiRollbackInfo
				? capturePriorUiPreferences(persistedUi, config)
				: undefined;
		const priorUiKeys =
			guard || options?.onUiRollbackInfo
				? captureFieldStates(persistedUi, touchedTopKeys)
				: undefined;
		const uiConfig = mergeUiConfigPatch(persistedUi, config);
		// Older Shell versions incorrectly stored locale in ui-config.json.
		// Keep that only copy until the agent config actually has its replacement.
		if (agentConfigHasLocale) uiConfig.locale = undefined;
		const rawJson = JSON.stringify(uiConfig, null, 2);
		const writtenUiPrefsSnapshot =
			guard || options?.onUiRollbackInfo
				? capturePriorUiPreferences(uiConfig, config)
				: undefined;
		const writtenUiKeys =
			guard || options?.onUiRollbackInfo
				? captureFieldStates(uiConfig, touchedTopKeys)
				: undefined;
		trackedGuard?.();
		if (capturedFs && isWebMode() && adkPath === WEB_ADK_PATH) {
			const toWrite = normalizeJsonTextForWebWrite(rawJson);
			let writeErr: unknown = null;
			let hadWriteErr = false;
			try {
				await capturedFs.writeBytes(uiOpfsPath, toWrite, {
					...(trackedGuard ? { assertBeforeCommit: trackedGuard } : {}),
				});
			} catch (err) {
				hadWriteErr = true;
				writeErr = err;
			}
			const afterText =
				hadWriteErr && (guard || options?.onUiRollbackInfo)
					? await capturedFs.readText(uiOpfsPath).catch(() => null)
					: toWrite;
			if (guard || options?.onUiRollbackInfo) {
				localRollbackInfo = {
					adkPath,
					fs: capturedFs,
					uiOpfsPath,
					priorUiText,
					writtenUiText: toWrite,
					...(priorUiKeys ? { priorUiKeys } : {}),
					...(writtenUiKeys ? { writtenUiKeys } : {}),
					...(isPlainRecord(config.uiPreferences)
						? { uiPreferencesDelta: config.uiPreferences }
						: {}),
					...(priorUiPrefsSnapshot
						? { priorUiPreferences: priorUiPrefsSnapshot }
						: {}),
					...(writtenUiPrefsSnapshot
						? { writtenUiPreferences: writtenUiPrefsSnapshot }
						: {}),
				};
				if (!hadWriteErr || afterText !== priorUiText) {
					options?.onUiRollbackInfo?.(localRollbackInfo);
				}
			}
			if (hadWriteErr) {
				if (guardFailed) {
					if (localRollbackInfo && afterText !== priorUiText) {
						await rollbackUiConfigUnlocked(localRollbackInfo);
					}
					throw guardError;
				}
				throw writeErr;
			}
		} else if (useScopedWebGuard && trackedGuard) {
			const toWrite = normalizeJsonTextForWebWrite(rawJson);
			let writeErr: unknown = null;
			let hadWriteErr = false;
			try {
				await runWithScopedWriteCommitGuard(uiOpfsPath, trackedGuard, () =>
					invoke("write_naia_ui_config", {
						adkPath,
						json: rawJson,
					}),
				);
			} catch (err) {
				hadWriteErr = true;
				writeErr = err;
			}
			const afterText =
				hadWriteErr && fsForRollback && (guard || options?.onUiRollbackInfo)
					? await fsForRollback.readText(uiOpfsPath).catch(() => null)
					: toWrite;
			if (fsForRollback && (guard || options?.onUiRollbackInfo)) {
				localRollbackInfo = {
					adkPath,
					fs: fsForRollback,
					uiOpfsPath,
					priorUiText,
					writtenUiText: toWrite,
					...(priorUiKeys ? { priorUiKeys } : {}),
					...(writtenUiKeys ? { writtenUiKeys } : {}),
					...(isPlainRecord(config.uiPreferences)
						? { uiPreferencesDelta: config.uiPreferences }
						: {}),
					...(priorUiPrefsSnapshot
						? { priorUiPreferences: priorUiPrefsSnapshot }
						: {}),
					...(writtenUiPrefsSnapshot
						? { writtenUiPreferences: writtenUiPrefsSnapshot }
						: {}),
				};
				if (!hadWriteErr || afterText !== priorUiText) {
					options?.onUiRollbackInfo?.(localRollbackInfo);
				}
			}
			if (hadWriteErr) {
				if (guardFailed) {
					if (localRollbackInfo && afterText !== priorUiText) {
						await rollbackUiConfigUnlocked(localRollbackInfo);
					}
					throw guardError;
				}
				throw writeErr;
			}
		} else if (isDesktopRemoteBridgeAdk()) {
			const safeRemoteUi = stripRemoteBridgeSecretKeys(uiConfig);
			await writeRemoteBridgeJsonFile(
				"naia-settings/ui-config.json",
				safeRemoteUi,
				capturedFs,
			);
		} else {
			await invoke("write_naia_ui_config", {
				adkPath,
				json: rawJson,
			});
		}
		if (trackedGuard) {
			try {
				trackedGuard();
			} catch (err) {
				await rollbackUiConfigUnlocked(localRollbackInfo);
				throw err;
			}
		}
		return true;
	} catch {
		if (guardFailed) {
			await rollbackUiConfigUnlocked(localRollbackInfo);
			throw guardError;
		}
		return false;
	}
}

const WEB_CONFIG_WRITE_LOCK = "naia-web-config-write";

function readWebHandoffWriteEpoch(): number {
 return isWebMode() ? readHandoffWriteEpoch() : 0;
}

export function withWebConfigLock<T>(task: () => Promise<T>): Promise<T> {
	if (!isWebMode()) return task();
	let locks: LockManager | undefined;
	try {
		locks = globalThis.navigator?.locks;
	} catch (error) {
		return Promise.reject(error);
	}
	if (typeof locks?.request === "function") {
		try {
			return locks
				.request(WEB_CONFIG_WRITE_LOCK, task)
				.then((result) => result as T);
		} catch (error) {
			return Promise.reject(error);
		}
	}
	return task();
}

/** Serialize standalone UI patches with full config writes. */
export function writeNaiaUiConfig(
	config: Record<string, unknown>,
	adkPathOverride?: string | null,
	options?: WriteNaiaConfigOptions,
): Promise<boolean> {
	if (configHydrationPending) return Promise.resolve(false);
	const configSnapshot = snapshotConfig(config);
	const adkPath = resolveAdkPath(adkPathOverride);
	let guardFailed = false;
	let guardError: unknown = null;
	const wrappedOptions: WriteNaiaConfigOptions | undefined =
		options?.assertBeforeCommit || options?.fs || options?.adkOpfsDir
			? {
					...options,
					...(options.assertBeforeCommit
						? {
								assertBeforeCommit: () => {
									try {
										options.assertBeforeCommit?.();
									} catch (err) {
										guardFailed = true;
										guardError = err;
										throw err;
									}
								},
							}
						: {}),
				}
			: options;
	const capturedEpoch = readWebHandoffWriteEpoch();
	const readOpts: ReadNaiaConfigOptions | undefined =
		options?.fs || options?.adkOpfsDir
			? {
					...(options.fs ? { fs: options.fs } : {}),
					...(options.adkOpfsDir ? { adkOpfsDir: options.adkOpfsDir } : {}),
				}
			: undefined;
	const operation = naiaConfigWriteTail.then(() =>
		withWebConfigLock(async () => {
			if (capturedEpoch < readWebHandoffWriteEpoch()) return false;
 wrappedOptions?.assertBeforeCommit?.();
			let agentConfigHasLocale = false;
			try {
				agentConfigHasLocale = !!(await readNaiaConfigUnlocked(
					adkPath,
					readOpts,
				))?.locale;
			} catch {
				// Preserve a legacy UI-only locale if the agent config is unreadable.
			}
			wrappedOptions?.assertBeforeCommit?.();
			return writeNaiaUiConfigNow(
				configSnapshot,
				adkPath,
				agentConfigHasLocale,
				wrappedOptions,
			);
		}).catch((error) => {
			if (guardFailed) throw guardError;
			Logger.warn("adk-store", "ui-config lock failed", {
				error: error instanceof Error ? error.message : String(error),
			});
			return false;
		}),
	);
	naiaConfigWriteTail = operation.then(
		() => undefined,
		() => undefined,
	);
	return operation;
}

/** ui-config.json 읽기(워크스페이스 전환 복원용). 없으면 null. 호출자가 이미 `withWebConfigLock` 보유 시 사용. */
export async function readNaiaUiConfigUnlocked(
	adkPathOverride?: string | null,
	options?: ReadNaiaConfigOptions,
): Promise<Record<string, unknown> | null> {
	const adkPath = resolveAdkPath(adkPathOverride);
	if (!adkPath) return null;
	if (isDesktopRemoteBridgeAdk()) {
		return readRemoteBridgeJsonFile<Record<string, unknown>>(
			"naia-settings/ui-config.json",
			options?.fs,
		);
	}
	if (options?.fs && isWebMode() && adkPath === WEB_ADK_PATH) {
		const content = await options.fs.readText(
			resolveOpfsRelPath("naia-settings/ui-config.json", options.adkOpfsDir),
		);
		return parsePersistedConfig<Record<string, unknown>>(
			"read_naia_ui_config",
			content ?? "",
		);
	}
	const json = await invoke<unknown>("read_naia_ui_config", { adkPath });
	return parsePersistedConfig<Record<string, unknown>>(
		"read_naia_ui_config",
		json,
	);
}

/** ui-config.json 읽기(워크스페이스 전환 복원용). 없으면 null. */
export async function readNaiaUiConfig(
	adkPathOverride?: string | null,
	options?: ReadNaiaConfigOptions,
): Promise<Record<string, unknown> | null> {
	return withWebConfigLock(() =>
		readNaiaUiConfigUnlocked(adkPathOverride, options),
	);
}

/**
 * 워크스페이스 전환 시 그 워크스페이스의 설정을 localStorage `naia-config` 로 복원(FR-WS.1/.3).
 * config.json(persona·이름·말투·locale·provider/model 등 agent 소비분) + ui-config.json(VRM/배경/BGM)
 * 을 병합. AdkSetupScreen handleLoadConfirm 과 동형(전환 경로의 비대칭 해소). reload 직전에 호출한다.
 * 누락 키는 자연히 빠져 호출측(avatar store 등)의 번들 기본값 폴백으로 떨어진다(FR-WS.3).
 */
export async function applyWorkspaceConfigToLocal(): Promise<void> {
	const initialLocalAdkPath = getAdkPath();
	const remoteDesktop = isDesktopRemoteBridgeAdk();
	const adkPath = remoteDesktop
		? (initialLocalAdkPath ?? WEB_ADK_PATH)
		: initialLocalAdkPath;
	if (!adkPath) return;
	const bindingRevision = adkBindingRevision;
	const restoreRevision = ++configRestoreRevision;
	const [fileConfig, uiConfig] = await withWebConfigLock(async () => {
		const fc = (await readNaiaConfigUnlocked(adkPath)) ?? {};
		const uc = (await readNaiaUiConfigUnlocked(adkPath)) ?? {};
		return [fc, uc] as const;
	});
	const merged = {
		...(mergeBootConfig(null, fileConfig, uiConfig) ?? {}),
		onboardingComplete: true,
		workspaceRoot: adkPath,
	};
	if (
		bindingRevision !== adkBindingRevision ||
		restoreRevision !== configRestoreRevision ||
		getAdkPath() !== initialLocalAdkPath ||
		isDesktopRemoteBridgeAdk() !== remoteDesktop
	) {
		Logger.debug("AdkStore", "discard superseded config restore", {});
		return;
	}
	localStorage.setItem("naia-config", JSON.stringify(merged));
}

/**
 * R2.2a: AppConfig → slots-manifest.json write(`{adk}/naia-settings/`).
 * windows-manager loader 가 read 해 어느 로컬 서비스(VoxCPM2 등)를 띄울지 결정(Phase 2 계약).
 * 비밀(naiaKey/apiKey) 미포함 — buildSlotsManifest 가 provider/model/localUrl 만 직렬화.
 */
let slotsManifestWriteTail: Promise<void> = Promise.resolve();

async function writeSlotsManifestNow(
	config: AppConfig,
	detectedVramGb?: number,
	adkPathOverride?: string | null,
): Promise<SlotsManifest | null> {
	if (isWebMode()) return null;
	const adkPath = resolveAdkPath(adkPathOverride);
	if (!adkPath) return null;
	const remoteDesktop = isDesktopRemoteBridgeAdk();
	// ★tier 해석(buildSlotsManifest 가 "auto" → 해석된 id 로)에 VRAM 이 필요.
	// 호출처가 vram 을 안 넘기면 자체 감지(detect_gpu_vram IPC) — 모든 write 경로가
	// Record the resolved voice-only loader tier in the manifest.
	let vram = detectedVramGb;
	if (vram === undefined && !remoteDesktop) {
		try {
			const { detectGpuVramGb } = await import("./capabilities/gpu");
			vram = (await detectGpuVramGb()) ?? undefined;
		} catch {
			/* IPC 미가용(온보딩 전 등) — tier 미해석, loader 가 --gpu 로 폴백 */
		}
	}
	const manifest = buildSlotsManifest(config, {
		detectedVramGb: vram,
		now: () => new Date().toISOString(),
	});
	if (remoteDesktop) {
		await writeRemoteBridgeJsonFile(
			"naia-settings/slots-manifest.json",
			JSON.parse(serializeSlotsManifest(manifest)),
		);
		return manifest;
	}
	await invoke("write_slots_manifest", {
		adkPath,
		json: serializeSlotsManifest(manifest),
	});
	return manifest;
}

/** Serialize native manifest writes so hydration, profile restore, and logout
 * cannot race and leave an older account/tier snapshot on disk. */
export function writeSlotsManifest(
	config: AppConfig,
	detectedVramGb?: number,
	adkPathOverride?: string | null,
): Promise<SlotsManifest | null> {
	const configSnapshot = snapshotConfig(config);
	const adkPath = resolveAdkPath(adkPathOverride);
	const operation = slotsManifestWriteTail.then(() =>
		writeSlotsManifestNow(configSnapshot, detectedVramGb, adkPath),
	);
	slotsManifestWriteTail = operation.then(
		() => undefined,
		() => undefined,
	);
	return operation;
}

let naiaConfigWriteTail: Promise<void> = Promise.resolve();

function snapshotConfig<T>(config: T): T {
	if (Array.isArray(config)) {
		return config.map((item) => snapshotConfig(item)) as T;
	}
	if (config && typeof config === "object") {
		const snapshot: Record<string, unknown> = {};
		for (const [key, value] of Object.entries(config)) {
			snapshot[key] = snapshotConfig(value);
		}
		return snapshot as T;
	}
	return config;
}

/**
 * Write only `naia-settings/config.json` without modifying `ui-config.json`.
 * Caller must already hold `withWebConfigLock` when in web mode.
 */
export async function writeNaiaConfigJsonOnlyUnlocked(
	config: Record<string, unknown>,
	adkPath: string | null,
	fs?: WebFs,
): Promise<Record<string, unknown> | null> {
	const remoteDesktop = isDesktopRemoteBridgeAdk();
	const effectiveAdkPath = adkPath ?? (remoteDesktop ? WEB_ADK_PATH : null);
	if (!effectiveAdkPath) return null;
	const publicAgentConfig = stripForAgent(
		applyKioskDemoMainModel(config as Partial<AppConfig>) as Record<
			string,
			unknown
		>,
	);
	const normalizedAgentConfig = {
		...publicAgentConfig,
		...buildNaiaConfigEnv(
			publicAgentConfig as Parameters<typeof buildNaiaConfigEnv>[0],
		),
	};
	if (remoteDesktop) {
		const safeRemoteConfig = stripRemoteBridgeSecretKeys(normalizedAgentConfig);
		await writeRemoteBridgeJsonFile(
			"naia-settings/config.json",
			safeRemoteConfig,
			fs,
		);
		return safeRemoteConfig;
	}
	await invoke("write_naia_config", {
		adkPath: effectiveAdkPath,
		json: JSON.stringify(normalizedAgentConfig, null, 2),
	});
	return normalizedAgentConfig;
}

async function writeNaiaConfigUnlocked(
	config: Record<string, unknown>,
	adkPath: string | null,
	options?: WriteNaiaConfigOptions,
): Promise<void> {
	if (!adkPath) return;
	const guard = options?.assertBeforeCommit;
	let guardFailed = false;
	let guardError: unknown = null;
	const trackedGuard = guard
		? () => {
				try {
					guard();
				} catch (err) {
					guardFailed = true;
					guardError = err;
					throw err;
				}
			}
		: undefined;
	const useScopedWebGuard = Boolean(
		trackedGuard && isWebMode() && adkPath === WEB_ADK_PATH,
	);
	const capturedFs = options?.fs;
	const configOpfsPath = resolveOpfsRelPath(
		"naia-settings/config.json",
		options?.adkOpfsDir,
	);
	const fsForRollback =
		useScopedWebGuard || (capturedFs && isWebMode() && adkPath === WEB_ADK_PATH)
			? (capturedFs ?? getWebFs())
			: undefined;
	const prevConfigText =
		fsForRollback && (guard || options?.onConfigRollbackInfo)
			? await fsForRollback.readText(configOpfsPath).catch(() => null)
			: null;
	let parsedPrevConfig: Record<string, unknown> | null = null;
	if (prevConfigText) {
		try {
			const parsed = JSON.parse(prevConfigText) as unknown;
			if (isPlainRecord(parsed)) parsedPrevConfig = parsed;
		} catch {
			parsedPrevConfig = null;
		}
	}
	const publicAgentConfig = stripForAgent(
		applyKioskDemoMainModel(config as Partial<AppConfig>) as Record<
			string,
			unknown
		>,
	);
	const normalizedAgentConfigPreview = {
		...publicAgentConfig,
		...buildNaiaConfigEnv(
			publicAgentConfig as Parameters<typeof buildNaiaConfigEnv>[0],
		),
	};
	const configKeys = new Set<string>([
		...Object.keys(normalizedAgentConfigPreview),
		...Object.keys(parsedPrevConfig ?? {}),
	]);
	const priorConfigKeys =
		guard || options?.onConfigRollbackInfo
			? captureFieldStates(parsedPrevConfig, configKeys)
			: undefined;
	const writtenConfigKeys =
		guard || options?.onConfigRollbackInfo
			? captureFieldStates(normalizedAgentConfigPreview, configKeys)
			: undefined;

	let configRollbackInfo: ConfigJsonRollbackInfo | null = null;
	let localUiRollbackInfo: UiConfigRollbackInfo | null = null;

	trackedGuard?.();
	let normalizedAgentConfig: Record<string, unknown> | null;
	try {
		if (capturedFs && isWebMode() && adkPath === WEB_ADK_PATH) {
			const rawJson = JSON.stringify(normalizedAgentConfigPreview, null, 2);
			const toWrite = normalizeJsonTextForWebWrite(rawJson);
			let writeErr: unknown = null;
			let hadWriteErr = false;
			try {
				await capturedFs.writeBytes(configOpfsPath, toWrite, {
					...(trackedGuard ? { assertBeforeCommit: trackedGuard } : {}),
				});
			} catch (err) {
				hadWriteErr = true;
				writeErr = err;
			}
			const afterText =
				hadWriteErr && (guard || options?.onConfigRollbackInfo)
					? await capturedFs.readText(configOpfsPath).catch(() => null)
					: toWrite;
			if (guard || options?.onConfigRollbackInfo) {
				configRollbackInfo = {
					adkPath,
					fs: capturedFs,
					configOpfsPath,
					priorConfigText: prevConfigText,
					writtenConfigText: toWrite,
					...(priorConfigKeys ? { priorConfigKeys } : {}),
					...(writtenConfigKeys ? { writtenConfigKeys } : {}),
				};
				if (!hadWriteErr || afterText !== prevConfigText) {
					options?.onConfigRollbackInfo?.(configRollbackInfo);
				}
			}
			if (hadWriteErr) {
				if (configRollbackInfo && afterText !== prevConfigText) {
					await rollbackConfigUnlocked(configRollbackInfo);
				}
				if (guardFailed) throw guardError;
				throw writeErr;
			}
			normalizedAgentConfig = normalizedAgentConfigPreview;
		} else if (useScopedWebGuard && trackedGuard) {
			const toWrite = normalizeJsonTextForWebWrite(
				JSON.stringify(normalizedAgentConfigPreview, null, 2),
			);
			let writeErr: unknown = null;
			let hadWriteErr = false;
			let written: Record<string, unknown> | null = null;
			try {
				written = await runWithScopedWriteCommitGuard(
					configOpfsPath,
					trackedGuard,
					() => writeNaiaConfigJsonOnlyUnlocked(config, adkPath),
				);
			} catch (err) {
				hadWriteErr = true;
				writeErr = err;
			}
			const afterText =
				hadWriteErr && fsForRollback && (guard || options?.onConfigRollbackInfo)
					? await fsForRollback.readText(configOpfsPath).catch(() => null)
					: toWrite;
			if (fsForRollback && (guard || options?.onConfigRollbackInfo)) {
				configRollbackInfo = {
					adkPath,
					fs: fsForRollback,
					configOpfsPath,
					priorConfigText: prevConfigText,
					writtenConfigText: toWrite,
					...(priorConfigKeys ? { priorConfigKeys } : {}),
					...(writtenConfigKeys ? { writtenConfigKeys } : {}),
				};
				if (!hadWriteErr || afterText !== prevConfigText) {
					options?.onConfigRollbackInfo?.(configRollbackInfo);
				}
			}
			if (hadWriteErr) {
				if (configRollbackInfo && afterText !== prevConfigText) {
					await rollbackConfigUnlocked(configRollbackInfo);
				}
				if (guardFailed) throw guardError;
				throw writeErr;
			}
			normalizedAgentConfig = written;
		} else {
			normalizedAgentConfig = await writeNaiaConfigJsonOnlyUnlocked(
				config,
				adkPath,
				capturedFs,
			);
		}
	} catch (err) {
		if (guardFailed) throw guardError;
		throw err;
	}
	if (!normalizedAgentConfig || !adkPath) return;
	try {
		trackedGuard?.();
	} catch (err) {
		await rollbackConfigUnlocked(configRollbackInfo);
		throw err;
	}
	// UI 정체성(VRM/배경/BGM)은 agent 가 안 읽으므로 별도 ui-config.json 에 — 워크스페이스 전환 복원용(FR-WS.2).
	const wrappedOptions: WriteNaiaConfigOptions | undefined =
		trackedGuard || options?.onUiRollbackInfo || options?.fs || options?.adkOpfsDir
			? {
					...options,
					...(trackedGuard ? { assertBeforeCommit: trackedGuard } : {}),
					onUiRollbackInfo: (info) => {
						localUiRollbackInfo = info;
						options?.onUiRollbackInfo?.(info);
					},
				}
			: options;
	let uiOk: boolean;
	try {
		uiOk = await writeNaiaUiConfigNow(
			config,
			adkPath,
			typeof normalizedAgentConfig.locale === "string" &&
				normalizedAgentConfig.locale.length > 0,
			wrappedOptions,
		);
	} catch (err) {
		await rollbackUiConfigUnlocked(localUiRollbackInfo);
		await rollbackConfigUnlocked(configRollbackInfo);
		if (guardFailed) throw guardError;
		throw err;
	}
	if (!uiOk) {
		if (guardFailed) {
			await rollbackUiConfigUnlocked(localUiRollbackInfo);
			await rollbackConfigUnlocked(configRollbackInfo);
			throw guardError;
		}
		// config.json is the locale source of truth. A secondary UI preference
		// write must not make callers roll back a locale already committed there.
		Logger.warn("adk-store", "ui-config write failed after config commit", {
			adkPath,
		});
	}
}

async function writeNaiaConfigNow(
 config: Record<string, unknown>,
 adkPath: string | null,
 capturedEpoch: number,
	options?: WriteNaiaConfigOptions,
): Promise<void> {
	if (!adkPath) return;
	let configRollbackInfo: ConfigJsonRollbackInfo | null = null;
	let uiRollbackInfo: UiConfigRollbackInfo | null = null;
	const wrappedOptions: WriteNaiaConfigOptions | undefined =
		options?.assertBeforeCommit
			? {
					...options,
					onConfigRollbackInfo: (info) => {
						configRollbackInfo = info;
						options.onConfigRollbackInfo?.(info);
					},
					onUiRollbackInfo: (info) => {
						uiRollbackInfo = info;
						options.onUiRollbackInfo?.(info);
					},
				}
			: options;
	const written = await withWebConfigLock(async () => {
		if (capturedEpoch < readWebHandoffWriteEpoch()) return false;
		await writeNaiaConfigUnlocked(config, adkPath, wrappedOptions);
		return true;
	});
	if (!written) return;
	if (options?.assertBeforeCommit) {
		try {
			options.assertBeforeCommit();
		} catch (err) {
			await withWebConfigLock(async () => {
				await rollbackUiConfigUnlocked(uiRollbackInfo);
				await rollbackConfigUnlocked(configRollbackInfo);
			}).catch(() => {});
			throw err;
		}
	}
	await finishNaiaConfigWrite(config, adkPath);
}

/**
 * Background debounced writeback helper for web mode: evaluates `getConfig()`
 * inside `withWebConfigLock` and preserves `uiPreferences` already committed to
 * OPFS `ui-config.json` so a delayed sync timer from one tab can never roll
 * back another tab's newer Studio card/theme or UI preference mutation.
 */
export function writeNaiaConfigPreservingUiPreferences(
	getConfig: () => Record<string, unknown> | null,
	adkPathOverride?: string | null,
	options?: WriteNaiaConfigOptions,
): Promise<void> {
	if (configHydrationPending) return Promise.resolve();
	const pathSnapshot = resolveAdkPath(adkPathOverride);
	const originFs =
		options?.fs ??
		(isWebMode() && pathSnapshot === WEB_ADK_PATH ? getWebFs() : undefined);
	const operation = naiaConfigWriteTail.then(async () => {
		if (!pathSnapshot) return;
		const effectiveConfig = await withWebConfigLock(async () => {
			if (configHydrationPending) return null;
			if (
				originFs &&
				isWebMode() &&
				pathSnapshot === WEB_ADK_PATH &&
				getWebFs() !== originFs
			) {
				return null;
			}
			if (options?.assertBeforeCommit) {
				try {
					options.assertBeforeCommit();
				} catch {
					return null;
				}
			}
			const raw = getConfig();
			if (!raw) return null;
			const configSnapshot = snapshotConfig(raw);
			let persistedUi: Record<string, unknown> | null;
			try {
				persistedUi = await readNaiaUiConfigUnlocked(
					pathSnapshot,
					originFs
						? { fs: originFs, adkOpfsDir: options?.adkOpfsDir }
						: undefined,
				);
			} catch (error) {
				Logger.warn(
					"adk-store",
					"skipped config writeback; ui-config unreadable",
					{
						adkPath: pathSnapshot,
						error: error instanceof Error ? error.message : String(error),
					},
				);
				return null;
			}
			if (
				originFs &&
				isWebMode() &&
				pathSnapshot === WEB_ADK_PATH &&
				getWebFs() !== originFs
			) {
				return null;
			}
			const persistedPrefs = isPlainRecord(persistedUi?.uiPreferences)
				? persistedUi.uiPreferences
				: null;
			const mergedConfig = persistedPrefs
				? { ...configSnapshot, uiPreferences: persistedPrefs }
				: configSnapshot;
			await writeNaiaConfigUnlocked(mergedConfig, pathSnapshot, {
				...options,
				...(originFs ? { fs: originFs } : {}),
			});
			return mergedConfig;
		});
		if (effectiveConfig) {
			if (
				originFs &&
				isWebMode() &&
				pathSnapshot === WEB_ADK_PATH &&
				getWebFs() !== originFs
			) {
				return;
			}
			await finishNaiaConfigWrite(effectiveConfig, pathSnapshot);
		}
	});
	naiaConfigWriteTail = operation.then(
		() => undefined,
		() => undefined,
	);
	return operation;
}

async function finishNaiaConfigWrite(
	config: Record<string, unknown>,
	adkPath: string,
): Promise<void> {
	// R2.2a: 로컬 cascade 구동 결정용 slots-manifest.json 동기화(windows-manager loader 가 read).
	// 비밀 0(buildSlotsManifest 가 provider/model 만 직렬화). 항상 config 와 동기.
	// 실패는 config 저장을 막지 않되(부가 산출물) 영구 stale 추적 위해 로깅.
	// The public config intentionally omits naiaKey. Restore only its presence for
	// the derived member gate; buildSlotsManifest never serializes the credential.
	// Without this, any ordinary UI-config sync overwrites a valid member manifest
	// with gate.naiaAccount=false and tears down the selected local voice/avatar.
	let manifestConfig = config as unknown as AppConfig;
	// The write path is captured when the transaction is queued. If the user
	// switches ADKs while an awaited write is in flight, never read the newly
	// selected ADK's credential into the old workspace's manifest. Login/setup
	// passes its freshly persisted key in `config`, so it remains safe even
	// while hydration is still pending.
	if (!manifestConfig.naiaKey && !isDesktopRemoteBridgeAdk() && adkPath === getAdkPath()) {
		try {
			const naiaKey = await getSecretKey("naiaKey");
			if (naiaKey) manifestConfig = { ...manifestConfig, naiaKey };
		} catch {
			// Native start_voxcpm2 independently verifies the profile. A secure
			// store failure therefore remains fail-closed here.
		}
	}
	await writeSlotsManifest(manifestConfig, undefined, adkPath).catch((e) => {
		Logger.warn("adk-store", "slots-manifest write failed", {
			error: e instanceof Error ? e.message : String(e),
		});
	});
	// 저장 성공은 실행 중 Agent가 provider와 memory 재적용을 확인한 뒤에만
	// 확정한다. 아직 Agent가 없는 온보딩 상태는 native가 available:false로
	// 정상 반환하며, 다음 SetWorkspace가 저장 파일을 읽는다.
	// Do not deduplicate this acknowledgement by config text: the Agent may
	// have restarted or retained an old memory instance since the prior write.
	await reloadAgentSettings();
}

/** Config is committed, but a running Agent did not acknowledge the reload. */
export class AgentSettingsReloadError extends Error {
	constructor(cause: unknown) {
		super(
			`Settings were saved, but the running Agent could not reload them: ${cause instanceof Error ? cause.message : String(cause)}`,
		);
		this.name = "AgentSettingsReloadError";
	}
}

let masAdkSnapshotSyncHandler: (() => Promise<unknown>) | null = null;

/**
 * Decoupled registration hook so `agent-bridge.ts` can register MAS ADK snapshot
 * synchronization without `adk-store.ts` importing `agent-bridge.ts` (which pulls
 * `virtual:naia-agent-worker` into standalone builds such as `naia-slides`).
 */
export function registerMasAdkSnapshotSync(
	handler: (() => Promise<unknown>) | null,
): void {
	masAdkSnapshotSyncHandler = handler;
}

/** Native returns available:false when no Agent is running; that is normal. */
export async function reloadAgentSettings(): Promise<void> {
	if (isDesktopWebCore()) {
		if (masAdkSnapshotSyncHandler) {
			await masAdkSnapshotSyncHandler().catch(() => null);
		}
		return;
	}
	if (isDesktopRemoteBridgeAdk()) {
		return;
	}
	try {
		const result = await invoke<{ available?: boolean }>(
			"reload_agent_settings",
		);
		if (result && result.available === false) return;
	} catch (error) {
		Logger.warn("adk-store", "Agent settings reload failed", {
			error: error instanceof Error ? error.message : String(error),
		});
		throw new AgentSettingsReloadError(error);
	}
}

/**
 * Persist a complete config to one captured ADK path.
 *
 * Setup uses this while App hydration is pending: the ordinary writer remains
 * gated so an incomplete localStorage snapshot cannot win the startup race,
 * while the explicit selected-workspace transaction can finish before setup
 * calls onComplete(). Both the path and deep config snapshot are captured
 * before entering the shared write tail.
 */
export function writeNaiaConfigAtPath(
	config: Record<string, unknown>,
	adkPath: string | null,
	options?: WriteNaiaConfigOptions,
): Promise<void> {
	const configSnapshot = snapshotConfig(config);
	const pathSnapshot = adkPath ? adkPath.replace(/[/\\]+$/, "") : null;
	const capturedEpoch = readWebHandoffWriteEpoch();
 const operation = naiaConfigWriteTail.then(() =>
  writeNaiaConfigNow(configSnapshot, pathSnapshot, capturedEpoch, options),
	);
	naiaConfigWriteTail = operation.then(
		() => undefined,
		() => undefined,
	);
	return operation;
}

/** Keep config, UI config, and the derived slots manifest as one ordered
 * transaction. In particular, logout must remain after any pending restore. */
export function writeNaiaConfig(
	config: Record<string, unknown>,
	options?: WriteNaiaConfigOptions,
): Promise<void> {
	if (configHydrationPending) return Promise.resolve();
	const adkPath =
		getAdkPath() ?? (isDesktopRemoteBridgeAdk() ? WEB_ADK_PATH : null);
	return writeNaiaConfigAtPath(config, adkPath, options);
}
