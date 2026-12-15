import { writeNaiaConfig } from "../adk-store";
import { type AppConfig, LAB_GATEWAY_URL, saveConfig } from "../config";
import { fetchNaiaChatModels } from "../llm/small-model";
import { Logger } from "../logger";
import { applyNaiaCloudModelDefaults, effectiveMainRole } from "../slots/model";
import {
	shouldAutoFallbackToCloudProvider,
	type WebModelErrorKind,
} from "./web-model-status";

/**
 * Logged-in `no-webgpu` auto cloud fallback predicate. The effective main
 * role (`llmRoles.main`) wins over the stale top-level `provider` mirror, so
 * a config repaired only at the top level (or only in the role) still reads
 * correctly. Authentication is checked by the caller (`isWebAuthenticated`).
 */
export function shouldAutoCloudFallbackAfterNoWebgpu(
	cfg: AppConfig | null,
	errorKind?: WebModelErrorKind,
): boolean {
	if (!cfg) return false;
	const main = effectiveMainRole(cfg);
	if (main.provider !== "webllm") return false;
	return shouldAutoFallbackToCloudProvider({
		provider: "webllm",
		errorKind,
		isAuthenticated: true,
	});
}

/**
 * Logged-in `no-webgpu` auto cloud fallback. Applies the Naia cloud model
 * defaults (`provider` + `model` + `llmRoles.main`) and persists them to the
 * ADK config and the local config. The caller supplies `restartAgentBridge`
 * (kept out of this module so standalone builds never pull agent-bridge in).
 */
export async function applyNoWebgpuCloudFallback(
	cfg: AppConfig,
	opts?: {
		gatewayUrl?: string;
		restartAgentBridge?: () => void | Promise<void>;
	},
): Promise<AppConfig> {
	Logger.debug("WebAuth", "applying no-webgpu cloud fallback", {
		model: cfg.model ?? null,
	});
	const models = await fetchNaiaChatModels(
		opts?.gatewayUrl ?? LAB_GATEWAY_URL,
	).catch(() => null);
	const next = applyNaiaCloudModelDefaults(cfg, models);
	saveConfig(next);
	await writeNaiaConfig(next as unknown as Record<string, unknown>);
	await opts?.restartAgentBridge?.();
	return next;
}
