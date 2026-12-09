import { CreateMLCEngine } from "@mlc-ai/web-llm";
import type { WebLLMEngineLike } from "@naia-agent/composition/browser-agent.js";
import {
	WEB_LLM_SAFE_6GB_CONTEXT_WINDOW,
	WEB_LLM_STANDARD_8GB_CONTEXT_WINDOW,
} from "../src/lib/web-runtime/webllm-model";

// Prebuilt Qwen3 configs ship a 4096-token window (~3.87 GB VRAM, safe-6gb profile).
// 8192 (standard-8gb profile) fits a character card and a longer conversation while
// keeping the f16 KV cache near 1.2 GB (~4.4-4.8 GB VRAM total for 4B).
export const WEB_LLM_CONTEXT_WINDOW = WEB_LLM_STANDARD_8GB_CONTEXT_WINDOW;
export {
	WEB_LLM_SAFE_6GB_CONTEXT_WINDOW,
	WEB_LLM_STANDARD_8GB_CONTEXT_WINDOW,
};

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

export function createWebLLMEngine(
	modelId: string,
	onProgress: (p: { progress: number; text: string }) => void,
	options?: CreateWebLLMEngineOptions,
): Promise<WebLLMEngineLike> {
	const contextWindowSize = resolveWebLLMContextWindow(options?.contextWindow);
	return CreateMLCEngine(
		modelId,
		{
			initProgressCallback: (report) => {
				onProgress({ progress: report.progress, text: report.text });
			},
		},
		{ context_window_size: contextWindowSize },
	);
}
