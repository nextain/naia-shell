import { CreateMLCEngine, prebuiltAppConfig } from "@mlc-ai/web-llm";
import type { AppConfig } from "@mlc-ai/web-llm";
import type { WebLLMEngineLike } from "@naia-agent/composition/browser-agent.js";
import {
	WEB_LLM_SAFE_6GB_CONTEXT_WINDOW,
	WEB_LLM_STANDARD_8GB_CONTEXT_WINDOW,
} from "../src/lib/web-runtime/webllm-model";
import {
	WEB_LLM_NETWORK_CACHE_ERROR_NAME,
	isWebLlmCacheNetworkError,
} from "./webllm-context-budget";

// Prebuilt Qwen3 configs ship a 4096-token window (~3.87 GB VRAM, safe-6gb profile).
// 8192 (standard-8gb profile) fits a character card and a longer conversation while
// keeping the f16 KV cache near 1.2 GB (~4.4-4.8 GB VRAM total for 4B).
export const WEB_LLM_CONTEXT_WINDOW = WEB_LLM_STANDARD_8GB_CONTEXT_WINDOW;
export {
	WEB_LLM_SAFE_6GB_CONTEXT_WINDOW,
	WEB_LLM_STANDARD_8GB_CONTEXT_WINDOW,
};

/** Pause before the single immediate retry of a transient cache/network failure. */
export const WEB_LLM_CACHE_RETRY_DELAY_MS = 800;

/**
 * IndexedDB-backed download cache for the model-shard fallback. The default
 * prebuilt config uses the Cache Storage API (`cacheBackend: "cache"`), whose
 * `cache.add()` rejects large/opaque-redirected shards
 * (`Qwen3.5-4B-q4f32_1-MLC`: 78 shards via HF XetHub 302 redirects) on some
 * Windows Chrome setups. `cacheBackend: "indexeddb"` downloads the same
 * shards with `fetch()` + `arrayBuffer()` instead, bypassing `Cache.add()`.
 * (Installed `@mlc-ai/web-llm@0.2.89` exposes this as `cacheBackend`, not the
 * older `useIndexedDBCache` flag.)
 */
export function resolveWebLlmIndexedDbAppConfig(
	base: AppConfig = prebuiltAppConfig,
): AppConfig {
	return { ...base, cacheBackend: "indexeddb" };
}

function sleep(ms: number): Promise<void> {
	return new Promise<void>((resolve) => {
		setTimeout(resolve, ms);
	});
}

function tagNetworkCacheError(err: unknown): Error {
	const message = err instanceof Error ? err.message : String(err);
	const tagged = new Error(message);
	tagged.name = WEB_LLM_NETWORK_CACHE_ERROR_NAME;
	if (err instanceof Error && typeof err.stack === "string") {
		tagged.stack = err.stack;
	}
	(tagged as { cause?: unknown }).cause = err;
	return tagged;
}

export interface CreateWebLLMEngineOptions {
	contextWindow?: number;
}

export function resolveWebLLMContextWindow(contextWindow?: number): number {
	if (
		typeof contextWindow === "number" &&
		Number.isFinite(contextWindow) &&
		contextWindow >= 1024
	) {
		return Math.floor(contextWindow);
	}
	return WEB_LLM_CONTEXT_WINDOW;
}

/**
 * Creates a WebLLM engine, tolerating transient model-download failures.
 * A first `Cache.add()` / network failure is retried once after a short
 * backoff; a repeated failure reloads with the IndexedDB-backed download
 * cache instead of failing the whole model. WebGPU/device-unsupported errors
 * are never retried — they throw immediately with their original error. When
 * every attempt fails with a cache/network error, the thrown error is named
 * `NetworkCacheError` so the UI shows a network/cache retry hint instead of
 * misreporting the device as unsupported.
 */
export async function createWebLLMEngine(
	modelId: string,
	onProgress: (p: { progress: number; text: string }) => void,
	options?: CreateWebLLMEngineOptions,
): Promise<WebLLMEngineLike> {
	const contextWindowSize = resolveWebLLMContextWindow(options?.contextWindow);
	const initProgressCallback = (report: {
		progress: number;
		text: string;
	}) => {
		onProgress({ progress: report.progress, text: report.text });
	};
	try {
		return await CreateMLCEngine(
			modelId,
			{ initProgressCallback },
			{ context_window_size: contextWindowSize },
		);
	} catch (firstErr) {
		if (!isWebLlmCacheNetworkError(firstErr)) throw firstErr;
	}
	await sleep(WEB_LLM_CACHE_RETRY_DELAY_MS);
	try {
		return await CreateMLCEngine(
			modelId,
			{ initProgressCallback },
			{ context_window_size: contextWindowSize },
		);
	} catch (retryErr) {
		if (!isWebLlmCacheNetworkError(retryErr)) throw retryErr;
	}
	try {
		return await CreateMLCEngine(
			modelId,
			{
				initProgressCallback,
				appConfig: resolveWebLlmIndexedDbAppConfig(),
			},
			{ context_window_size: contextWindowSize },
		);
	} catch (fallbackErr) {
		if (isWebLlmCacheNetworkError(fallbackErr)) {
			throw tagNetworkCacheError(fallbackErr);
		}
		throw fallbackErr;
	}
}
