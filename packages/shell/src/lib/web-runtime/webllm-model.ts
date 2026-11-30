export const WEB_LLM_MODEL_ID = "Qwen3.5-4B-q4f16_1-MLC";
export const WEB_LLM_FALLBACK_F32 = "Qwen3.5-4B-q4f32_1-MLC";
export const WEB_LLM_GEMMA_MODEL_ID = "gemma3-1b-it-q4f16_1-MLC";

export const WEB_LLM_MODEL_IDS = [
	WEB_LLM_MODEL_ID,
	WEB_LLM_FALLBACK_F32,
	WEB_LLM_GEMMA_MODEL_ID,
] as const;

export type WebLlmModelId = (typeof WEB_LLM_MODEL_IDS)[number];

export const LEGACY_WEB_LLM_MODEL_IDS = [
	"Qwen3-4B-q4f16_1-MLC",
	"Qwen3-4B-q4f32_1-MLC",
] as const;

export type LegacyWebLlmModelId = (typeof LEGACY_WEB_LLM_MODEL_IDS)[number];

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
	deleteModelAllInfoInCache?: (modelId: string) => Promise<void>;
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
		} else {
			const webllm = await import("@mlc-ai/web-llm");
			if (typeof webllm.deleteModelAllInfoInCache === "function") {
				await webllm.deleteModelAllInfoInCache(modelId);
				deletedViaWebLlm = true;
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

export const WEB_LLM_MODEL_LABELS: Record<WebLlmModelId, string> = {
	"Qwen3.5-4B-q4f16_1-MLC": "Qwen3.5 4B (4bit f16)",
	"Qwen3.5-4B-q4f32_1-MLC": "Qwen3.5 4B (4bit f32)",
	"gemma3-1b-it-q4f16_1-MLC": "Gemma 3 1B (4bit f16)",
};

export const LEGACY_WEB_LLM_MODEL_LABELS: Record<LegacyWebLlmModelId, string> = {
	"Qwen3-4B-q4f16_1-MLC": "Qwen3 4B (4bit f16)",
	"Qwen3-4B-q4f32_1-MLC": "Qwen3 4B (4bit f32)",
};

export function formatWebLlmModelLabel(modelId: string): string {
	if (isWebLlmModelId(modelId)) return WEB_LLM_MODEL_LABELS[modelId];
	if (isLegacyWebLlmModelId(modelId)) return LEGACY_WEB_LLM_MODEL_LABELS[modelId];
	return modelId;
}
