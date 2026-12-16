import {
	LEGACY_WEB_LLM_MODEL_IDS,
	LEGACY_WEB_LLM_MODEL_LABELS,
	WEB_LLM_FALLBACK_F32,
	WEB_LLM_GEMMA_MODEL_ID,
	WEB_LLM_MODEL_ID,
	WEB_LLM_MODEL_IDS,
	WEB_LLM_MODEL_LABELS,
	type LegacyWebLlmModelId,
	type WebLlmModelId,
} from "../llm/model-defaults";

export {
	LEGACY_WEB_LLM_MODEL_IDS,
	LEGACY_WEB_LLM_MODEL_LABELS,
	WEB_LLM_FALLBACK_F32,
	WEB_LLM_GEMMA_MODEL_ID,
	WEB_LLM_MODEL_ID,
	WEB_LLM_MODEL_IDS,
	WEB_LLM_MODEL_LABELS,
};
export type {
	LegacyWebLlmModelId,
	WebLlmModelId,
} from "../llm/model-defaults";

export function isWebLlmModelId(value: unknown): value is WebLlmModelId {
	return (
		typeof value === "string" &&
		(WEB_LLM_MODEL_IDS as readonly string[]).includes(value)
	);
}

export function isLegacyWebLlmModelId(
	value: unknown,
): value is LegacyWebLlmModelId {
	return (
		typeof value === "string" &&
		(LEGACY_WEB_LLM_MODEL_IDS as readonly string[]).includes(value)
	);
}

export function modelNeedsShaderF16(id: WebLlmModelId): boolean {
	return id.includes("q4f16");
}

export const WEB_LLM_MODEL_PREF_KEY = "naia-web-llm-model";
export const WEB_LLM_CACHED_MODEL_KEY = "naia-web-llm-cached-model";
export const WEB_LLM_PROFILE_PREF_KEY = "naia-web-llm-profile";

export const WEB_LLM_PROFILES = ["safe-6gb", "standard-8gb"] as const;
export type WebLlmProfile = (typeof WEB_LLM_PROFILES)[number];
export const WEB_LLM_DEFAULT_PROFILE: WebLlmProfile = "standard-8gb";

export const WEB_LLM_SAFE_6GB_CONTEXT_WINDOW = 4096;
export const WEB_LLM_STANDARD_8GB_CONTEXT_WINDOW = 8192;

// WebGPU adapters on 6GB / constrained GPUs commonly expose maxBufferSize <= 1 GiB
// or maxStorageBufferBindingSize <= 512 MiB. Falling back to 4096 ctx (~3.87 GB VRAM)
// avoids WebGPU device-lost OOMs on 6GB laptops while keeping 8192 ctx on 8GB+ GPUs.
export const WEB_LLM_SAFE_6GB_MAX_BUFFER_BYTES = 1_073_741_824;
export const WEB_LLM_SAFE_6GB_MAX_STORAGE_BINDING_BYTES = 536_870_912;

export interface WebLlmProfileSpec {
	readonly id: WebLlmProfile;
	readonly model: WebLlmModelId;
	readonly contextWindow: number;
	readonly approxVramGb: string;
}

export const WEB_LLM_PROFILE_SPECS: Record<WebLlmProfile, WebLlmProfileSpec> = {
	"safe-6gb": {
		id: "safe-6gb",
		model: WEB_LLM_MODEL_ID,
		contextWindow: WEB_LLM_SAFE_6GB_CONTEXT_WINDOW,
		approxVramGb: "~3.87 GB",
	},
	"standard-8gb": {
		id: "standard-8gb",
		model: WEB_LLM_MODEL_ID,
		contextWindow: WEB_LLM_STANDARD_8GB_CONTEXT_WINDOW,
		approxVramGb: "~4.4–4.8 GB",
	},
};

export interface WebGpuAdapterLimitsLike {
	readonly maxBufferSize?: number;
	readonly maxStorageBufferBindingSize?: number;
}

export function isWebLlmProfile(value: unknown): value is WebLlmProfile {
	return (
		typeof value === "string" &&
		(WEB_LLM_PROFILES as readonly string[]).includes(value)
	);
}

export function contextWindowForWebLlmProfile(profile: WebLlmProfile): number {
	return WEB_LLM_PROFILE_SPECS[profile].contextWindow;
}

export function detectWebLlmProfileFromAdapter(
	limits?: WebGpuAdapterLimitsLike | null,
): WebLlmProfile {
	if (!limits) return WEB_LLM_DEFAULT_PROFILE;
	if (
		typeof limits.maxBufferSize === "number" &&
		Number.isFinite(limits.maxBufferSize) &&
		limits.maxBufferSize > 0 &&
		limits.maxBufferSize <= WEB_LLM_SAFE_6GB_MAX_BUFFER_BYTES
	) {
		return "safe-6gb";
	}
	if (
		typeof limits.maxStorageBufferBindingSize === "number" &&
		Number.isFinite(limits.maxStorageBufferBindingSize) &&
		limits.maxStorageBufferBindingSize > 0 &&
		limits.maxStorageBufferBindingSize <=
			WEB_LLM_SAFE_6GB_MAX_STORAGE_BINDING_BYTES
	) {
		return "safe-6gb";
	}
	return WEB_LLM_DEFAULT_PROFILE;
}

export function readWebLlmProfileChoice(
	storage: { getItem(key: string): string | null } | null,
	limits?: WebGpuAdapterLimitsLike | null,
): { profile: WebLlmProfile; explicit: boolean } {
	if (storage) {
		try {
			const saved = storage.getItem(WEB_LLM_PROFILE_PREF_KEY);
			if (isWebLlmProfile(saved)) {
				return { profile: saved, explicit: true };
			}
		} catch {
			// Ignore storage read failures and fall back to adapter detection.
		}
	}
	return {
		profile: detectWebLlmProfileFromAdapter(limits),
		explicit: false,
	};
}

export function readWebLlmProfilePreference(
	storage: { getItem(key: string): string | null } | null,
): WebLlmProfile | "auto" {
	if (!storage) return "auto";
	try {
		const saved = storage.getItem(WEB_LLM_PROFILE_PREF_KEY);
		if (isWebLlmProfile(saved)) return saved;
	} catch {
		// ignore
	}
	return "auto";
}

export interface WebLlmStorageLike {
	getItem(key: string): string | null;
	setItem(key: string, value: string): void;
	removeItem(key: string): void;
}

export function getSafeLocalStorage(): WebLlmStorageLike | null {
	try {
		const storage = (
			globalThis as { localStorage?: WebLlmStorageLike }
		).localStorage;
		return storage ?? null;
	} catch {
		return null;
	}
}

export function writeWebLlmProfilePreference(
	storage: {
		setItem(key: string, value: string): void;
		removeItem(key: string): void;
	} | null,
	preference: WebLlmProfile | "auto",
): void {
	if (!storage) return;
	try {
		if (preference === "auto") {
			storage.removeItem(WEB_LLM_PROFILE_PREF_KEY);
		} else {
			storage.setItem(WEB_LLM_PROFILE_PREF_KEY, preference);
		}
	} catch {
		// ignore storage write failures
	}
}

export function readWebLlmModelChoice(
	storage: { getItem(key: string): string | null } | null,
	buildOverride?: string,
): { model: WebLlmModelId; explicit: boolean } {
	if (storage) {
		try {
			const saved = storage.getItem(WEB_LLM_MODEL_PREF_KEY);
			if (isWebLlmModelId(saved)) {
				return { model: saved, explicit: true };
			}
		} catch {
			// getItem 이 던지면 저장값이 없는 것으로 본다.
		}
	}
	if (isWebLlmModelId(buildOverride)) {
		return { model: buildOverride, explicit: true };
	}
	return { model: WEB_LLM_MODEL_ID, explicit: false };
}

export function readWebLlmModelPreference(
	storage: { getItem(key: string): string | null } | null,
	buildOverride?: string,
): WebLlmModelId {
	return readWebLlmModelChoice(storage, buildOverride).model;
}

export function readCachedWebLlmModel(
	storage: { getItem(key: string): string | null } | null,
): string | null {
	if (!storage) return null;
	try {
		const cached = storage.getItem(WEB_LLM_CACHED_MODEL_KEY);
		return cached && cached.trim().length > 0 ? cached.trim() : null;
	} catch {
		return null;
	}
}

export function resolvePreviousWebLlmModel(
	storage: { getItem(key: string): string | null } | null,
	activeModel?: string | null,
): string | null {
	const cached = readCachedWebLlmModel(storage);
	if (cached) return cached;
	let savedPref: string | null = null;
	if (storage) {
		try {
			savedPref = storage.getItem(WEB_LLM_MODEL_PREF_KEY);
		} catch {
			savedPref = null;
		}
	}
	if (isLegacyWebLlmModelId(savedPref)) {
		return savedPref;
	}
	if (isWebLlmModelId(activeModel) || isLegacyWebLlmModelId(activeModel)) {
		return activeModel;
	}
	if (isWebLlmModelId(savedPref)) {
		return savedPref;
	}
	return null;
}

export function writeCachedWebLlmModel(
	storage: { setItem(key: string, value: string): void } | null,
	modelId: string,
): void {
	if (!storage) return;
	try {
		storage.setItem(WEB_LLM_CACHED_MODEL_KEY, modelId);
	} catch {
		// ignore storage write failures
	}
}

export function clearCachedWebLlmModel(
	storage: { getItem(key: string): string | null; removeItem(key: string): void } | null,
	onlyIfModelId?: string,
): void {
	if (!storage) return;
	try {
		if (onlyIfModelId) {
			const current = storage.getItem(WEB_LLM_CACHED_MODEL_KEY);
			if (current !== onlyIfModelId) return;
		}
		storage.removeItem(WEB_LLM_CACHED_MODEL_KEY);
	} catch {
		// ignore storage removal failures
	}
}

export interface EvictWebLlmCacheDeps {
	deleteModelAllInfoInCache?: (
		modelId: string,
		appConfig?: unknown,
	) => Promise<void>;
	caches?: CacheStorage | null;
	storage?: { getItem(key: string): string | null; removeItem(key: string): void } | null;
}

export interface EvictWebLlmCacheResult {
	deletedViaWebLlm: boolean;
	deletedCacheEntries: number;
	errors?: string[];
}

/**
 * Deletes a previously cached WebGPU model's artifacts to stay within the
 * browser's ~10GB storage quota before downloading a replacement model.
 */
export async function evictWebLlmModelCache(
	modelId: string,
	deps?: EvictWebLlmCacheDeps,
): Promise<EvictWebLlmCacheResult> {
	let deletedViaWebLlm = false;
	let deletedCacheEntries = 0;
	const errors: string[] = [];

	if (!modelId) {
		return { deletedViaWebLlm, deletedCacheEntries };
	}

	try {
		if (deps?.deleteModelAllInfoInCache) {
			await deps.deleteModelAllInfoInCache(modelId);
			deletedViaWebLlm = true;
			// The IndexedDB-cache fallback (`cacheBackend: "indexeddb"`, see
			// web-worker/webllm-engine.ts) keeps shards outside Cache Storage,
			// so clear that backend too.
			try {
				await deps.deleteModelAllInfoInCache(modelId, {
					cacheBackend: "indexeddb",
				});
			} catch (idbErr) {
				errors.push(
					idbErr instanceof Error ? idbErr.message : String(idbErr),
				);
			}
		} else {
			const webllm = await import("@mlc-ai/web-llm");
			if (typeof webllm.deleteModelAllInfoInCache === "function") {
				await webllm.deleteModelAllInfoInCache(modelId);
				deletedViaWebLlm = true;
				// Same IndexedDB-backend cleanup for the real cache helper.
				try {
					const idbAppConfig = {
						...webllm.prebuiltAppConfig,
						cacheBackend: "indexeddb" as const,
					};
					await webllm.deleteModelAllInfoInCache(modelId, idbAppConfig);
				} catch (idbErr) {
					errors.push(
						idbErr instanceof Error ? idbErr.message : String(idbErr),
					);
				}
			}
		}
	} catch (err) {
		errors.push(err instanceof Error ? err.message : String(err));
		// Continue to direct Cache Storage cleanup if web-llm cache helper throws
		// (e.g. legacy model ID no longer in prebuiltAppConfig or unavailable IDB).
	}

	const cacheStorage =
		deps?.caches !== undefined
			? deps.caches
			: typeof globalThis !== "undefined" && "caches" in globalThis
				? globalThis.caches
				: null;

	if (cacheStorage && typeof cacheStorage.keys === "function") {
		try {
			const cacheNames = await cacheStorage.keys();
			for (const name of cacheNames) {
				const lower = name.toLowerCase();
				if (name.includes(modelId)) {
					const removed = await cacheStorage.delete(name);
					if (removed) deletedCacheEntries += 1;
					continue;
				}
				if (!lower.includes("webllm") && !lower.includes("mlc")) continue;
				const cache = await cacheStorage.open(name);
				const requests = await cache.keys();
				for (const req of requests) {
					if (req.url.includes(modelId)) {
						const removed = await cache.delete(req);
						if (removed) deletedCacheEntries += 1;
					}
				}
			}
		} catch (err) {
			errors.push(err instanceof Error ? err.message : String(err));
			// Ignore Cache Storage access errors in restricted/non-secure contexts.
		}
	}

	const globalLocalStorage = (
		globalThis as {
			localStorage?: {
				getItem(key: string): string | null;
				removeItem(key: string): void;
			};
		}
	).localStorage;
	const storage =
		deps?.storage !== undefined ? deps.storage : (globalLocalStorage ?? null);
	if (deletedViaWebLlm || deletedCacheEntries > 0 || errors.length === 0) {
		clearCachedWebLlmModel(storage, modelId);
	}

	return errors.length > 0
		? { deletedViaWebLlm, deletedCacheEntries, errors }
		: { deletedViaWebLlm, deletedCacheEntries };
}

export const WEB_LLM_PROFILE_LABELS: Record<WebLlmProfile, string> = {
	"safe-6gb": "6GB 안전 프로파일 (4096 ctx · ~3.87 GB VRAM)",
	"standard-8gb": "8GB 기본 프로파일 (8192 ctx · ~4.4–4.8 GB VRAM)",
};

export function formatWebLlmProfileLabel(profile: WebLlmProfile): string {
	return WEB_LLM_PROFILE_LABELS[profile];
}

export function formatWebLlmModelLabel(modelId: string): string {
	if (isWebLlmModelId(modelId)) return WEB_LLM_MODEL_LABELS[modelId];
	if (isLegacyWebLlmModelId(modelId)) return LEGACY_WEB_LLM_MODEL_LABELS[modelId];
	return modelId;
}
