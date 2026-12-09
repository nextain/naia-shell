import { Logger } from "../logger";
import { checkWebGpu, type GpuLike } from "./webgpu-check";
import {
	contextWindowForWebLlmProfile,
	evictWebLlmModelCache,
	isWebLlmModelId,
	modelNeedsShaderF16,
	readWebLlmModelChoice,
	readWebLlmProfileChoice,
	resolvePreviousWebLlmModel,
	WEB_LLM_DEFAULT_PROFILE,
	WEB_LLM_FALLBACK_F32,
	type WebLlmModelId,
	type WebLlmProfile,
} from "./webllm-model";
import { setWebModelStatus } from "./web-model-status";

export interface StartWebModelBridgeOpts {
	model: WebLlmModelId | null;
	profile?: WebLlmProfile;
	contextWindow?: number;
}

export async function startWebModel(deps: {
	gpu: GpuLike | undefined;
	storage: { getItem(key: string): string | null } | null;
	engineKind: string | undefined;
	buildModel?: string;
	preferredModel?: WebLlmModelId;
	preferredProfile?: WebLlmProfile;
	isCurrent?: () => boolean;
	bridge: { start(opts: StartWebModelBridgeOpts): void };
}): Promise<void> {
	try {
		if (deps.buildModel !== undefined && !isWebLlmModelId(deps.buildModel)) {
			Logger.warn("WebModel", "ignored VITE_NAIA_WEB_LLM_MODEL", {
				value: deps.buildModel,
			});
		}
		const choice = deps.preferredModel
			? { model: deps.preferredModel, explicit: true }
			: readWebLlmModelChoice(deps.storage, deps.buildModel);
		let model = choice.model;
		setWebModelStatus({ phase: "checking", model, progress: 0 });

		if (deps.engineKind === "fake") {
			const fakeProfileChoice = deps.preferredProfile
				? { profile: deps.preferredProfile, explicit: true }
				: readWebLlmProfileChoice(deps.storage, null);
			const fakeContextWindow = contextWindowForWebLlmProfile(
				fakeProfileChoice.profile,
			);
			const includeProfile =
				fakeProfileChoice.explicit ||
				fakeProfileChoice.profile !== WEB_LLM_DEFAULT_PROFILE;
			setWebModelStatus({
				phase: "loading",
				progress: 0,
				profile: fakeProfileChoice.profile,
				contextWindow: fakeContextWindow,
			});
			deps.bridge.start(
				includeProfile
					? {
							model,
							profile: fakeProfileChoice.profile,
							contextWindow: fakeContextWindow,
						}
					: { model },
			);
			return;
		}

		const result = await checkWebGpu(deps.gpu);
		if (deps.isCurrent && !deps.isCurrent()) return;
		if (!result.ok) {
			setWebModelStatus({
				phase: "error",
				errorKind: "no-webgpu",
				errorMessage: result.message,
			});
			deps.bridge.start({ model: null });
			return;
		}

		if (modelNeedsShaderF16(model) && !result.shaderF16) {
			if (!choice.explicit) {
				const from = model;
				const to = WEB_LLM_FALLBACK_F32;
				model = to;
				Logger.info("WebModel", "auto-selected f32 model", { from, to });
			} else {
				setWebModelStatus({
					phase: "error",
					errorKind: "no-shader-f16",
					adapter: result.adapter,
					shaderF16: result.shaderF16,
				});
				deps.bridge.start({ model: null });
				return;
			}
		}

		const profileChoice = deps.preferredProfile
			? { profile: deps.preferredProfile, explicit: true }
			: readWebLlmProfileChoice(deps.storage, result.limits);
		const profile = profileChoice.profile;
		const contextWindow = contextWindowForWebLlmProfile(profile);
		const includeProfile =
			profileChoice.explicit || profile !== WEB_LLM_DEFAULT_PROFILE;

		if (profile === "safe-6gb" && !profileChoice.explicit) {
			Logger.info("WebModel", "auto-selected safe-6gb profile from WebGPU limits", {
				contextWindow,
				limits: result.limits,
			});
		}

		const previousModel = resolvePreviousWebLlmModel(deps.storage);
		if (previousModel && previousModel !== model) {
			Logger.info("WebModel", "evicting previous cached model before start", {
				from: previousModel,
				to: model,
			});
			await evictWebLlmModelCache(previousModel);
			if (deps.isCurrent && !deps.isCurrent()) return;
		}

		setWebModelStatus({
			phase: "loading",
			model,
			profile,
			contextWindow,
			progress: 0,
			adapter: result.adapter,
			shaderF16: result.shaderF16,
		});
		deps.bridge.start(
			includeProfile ? { model, profile, contextWindow } : { model },
		);
	} catch (err: unknown) {
		if (deps.isCurrent && !deps.isCurrent()) return;
		const errorMessage = err instanceof Error ? err.message : String(err);
		Logger.error("WebModel", "unexpected error during startWebModel", {
			message: errorMessage,
		});
		setWebModelStatus({
			phase: "error",
			errorKind: "load-failed",
			errorMessage,
		});
		deps.bridge.start({ model: null });
	}
}
