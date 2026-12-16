import {
	WEB_LLM_FALLBACK_F32,
	WEB_LLM_MODEL_ID,
	writeCachedWebLlmModel,
	type WebLlmModelId,
	type WebLlmProfile,
} from "./webllm-model";
import { getWebAdkStatus, type WebAdkStatus } from "./web-adk-status";

export type WebModelPhase = "checking" | "loading" | "ready" | "error";
export type WebModelErrorKind =
	| "no-webgpu"
	| "no-shader-f16"
	| "device-lost"
	| "load-failed";

export interface WebGpuAdapterSummary {
	vendor: string;
	architecture: string;
	description: string;
}

export interface WebModelStatus {
	phase: WebModelPhase;
	model: WebLlmModelId;
	profile?: WebLlmProfile;
	contextWindow?: number;
	progress: number; // 0..1
	adapter?: WebGpuAdapterSummary;
	shaderF16?: boolean;
	errorKind?: WebModelErrorKind;
	errorMessage?: string;
}

let currentStatus: WebModelStatus = {
	phase: "checking",
	model: WEB_LLM_MODEL_ID,
	progress: 0,
};

const listeners = new Set<() => void>();

export function getWebModelStatus(): WebModelStatus {
	return currentStatus;
}

export function subscribeWebModelStatus(listener: () => void): () => void {
	listeners.add(listener);
	return () => {
		listeners.delete(listener);
	};
}

export function setWebModelStatus(patch: Partial<WebModelStatus>): void {
	const nextPhase = patch.phase ?? currentStatus.phase;
	const nextStatus: WebModelStatus = {
		...currentStatus,
		...patch,
	};
	if (nextPhase !== "error") {
		delete nextStatus.errorKind;
		delete nextStatus.errorMessage;
	}
	currentStatus = nextStatus;
	if (nextStatus.phase === "ready" && nextStatus.model) {
		const globalLocalStorage = (
			globalThis as {
				localStorage?: { setItem(key: string, value: string): void };
			}
		).localStorage;
		writeCachedWebLlmModel(globalLocalStorage ?? null, nextStatus.model);
	}
	for (const listener of listeners) {
		listener();
	}
}

export function resetWebModelStatusForTests(): void {
	currentStatus = {
		phase: "checking",
		model: WEB_LLM_MODEL_ID,
		progress: 0,
	};
	listeners.clear();
}

export function isWebSendBlocked(
	status: WebModelStatus,
	adkStatus?: WebAdkStatus,
	provider = "webllm",
): boolean {
	const adk = adkStatus ?? getWebAdkStatus();
	return (
		(provider === "webllm" && status.phase !== "ready") || adk.phase !== "ready"
	);
}

export function fallbackModelFor(status: WebModelStatus): WebLlmModelId | null {
	if (
		status.model === WEB_LLM_MODEL_ID &&
		status.errorKind !== "no-webgpu" &&
		status.shaderF16 !== true
	) {
		return WEB_LLM_FALLBACK_F32;
	}
	return null;
}

/**
 * Logged-in web users must not strand on the `no-webgpu` error wall: when
 * the on-device provider cannot start, fall back to the cloud provider
 * automatically. Guests keep the manual login/cloud-recovery guidance.
 */
export function shouldAutoFallbackToCloudProvider(args: {
	provider?: string;
	errorKind?: WebModelErrorKind;
	isAuthenticated: boolean;
}): boolean {
	return (
		args.provider === "webllm" &&
		args.errorKind === "no-webgpu" &&
		args.isAuthenticated === true
	);
}

/**
 * True for retry-exhausted model-download failures: the worker tags the
 * engine-error as `NetworkCacheError` (see web-worker/webllm-engine.ts), and
 * raw download errors match the same cache/network classifier. Either way the
 * failure is a network/cache retry case — never a device-unsupported case.
 */
export function isNetworkCacheEngineError(
	name: string | undefined,
	message?: unknown,
): boolean {
	if (name === "NetworkCacheError") return true;
	if (typeof message !== "string" || message.trim().length === 0) {
		return false;
	}
	if (/webgpu|shader[\s-]?f-?16|device[\s-]?lost/i.test(message)) return false;
	return /cache\.add|network|failed to (?:execute 'add'|fetch)|fetch failed|cannot fetch|econn|etimedout|enotfound|err_(?:network|connection|aborted|timed_out)| 502| 503| 504|redirect|xethub|huggingface/i.test(
		message,
	);
}

export function errorKindFromEngineErrorName(
	name: string | undefined,
	message?: unknown,
): WebModelErrorKind {
	if (name === "WebGPUNotAvailableError" || name === "WebGPUNotFoundError") {
		return "no-webgpu";
	}
	if (name === "ShaderF16SupportError") {
		return "no-shader-f16";
	}
	if (name === "DeviceLostError") {
		return "device-lost";
	}
	// Network/cache download failures (incl. the worker's `NetworkCacheError`)
	// stay `load-failed` with a retry hint — never a device-unsupported error.
	if (isNetworkCacheEngineError(name, message)) {
		return "load-failed";
	}
	return "load-failed";
}
