/**
 * Image Input -> Vision Model Routing Engine (Slice M2).
 *
 * Deterministic 3-case routing for multimodal image turns:
 *   1. Main model supports omni/vision -> auto-link vision slot to main model
 *      (`mode: "auto_main"`, `autoLinked: true`) and send images directly to
 *      main (`strategy: "direct_main"`, `visionCalls: 0`, zero double-calling).
 *   2. Main model is text-only + dedicated Vision model configured -> delegate
 *      image interpretation once to the configured Vision model
 *      (`mode: "delegated_vision"`) and inject the structured visual summary
 *      into the text-only main model's prompt. Failures return a deterministic
 *      fail-safe error result (never silently drop attached images).
 *   3. Main model is text-only + NO Vision model configured -> return a
 *      deterministic localized fail-safe guidance message
 *      (`mode: "unconfigured"`, `strategy: "fail_safe_guidance"`) without
 *      throwing or silently ignoring the image.
 */

import type { AppConfig } from "../config";
import { Logger } from "../logger";
import {
	getCachedNaiaModelMetadata,
	getLlmModel,
	isOmniModel,
} from "./registry";

export const VISION_UNCONFIGURED_GUIDANCE_KEY =
	"settings.vision.unconfiguredGuidance" as const;

export type VisionSlotMode = "auto_main" | "delegated_vision" | "unconfigured";

export type VisionSlotConfigInput = Pick<
	AppConfig,
	"provider" | "model" | "visionProvider" | "visionModel"
>;

export type VisionSlotResolution =
	| {
			mode: "auto_main";
			provider: string;
			model: string;
			autoLinked: true;
			canAnalyzeImages: true;
	  }
	| {
			mode: "delegated_vision";
			provider: string;
			model: string;
			autoLinked: false;
			canAnalyzeImages: true;
	  }
	| {
			mode: "unconfigured";
			provider: null;
			model: null;
			autoLinked: false;
			canAnalyzeImages: false;
			guidanceKey: typeof VISION_UNCONFIGURED_GUIDANCE_KEY;
	  };

export interface VisionImageInput {
	/** Attachment ID (e.g. from Master Bridge /v1/attachments) or client-local ID. */
	id?: string;
	/** Optional display filename. */
	name?: string;
	/** MIME type (e.g. "image/png", "image/jpeg", "image/webp"). */
	mimeType: string;
	/** URL or data URI referencing the image. */
	url?: string;
	/** Optional raw base64 image payload (without data: prefix). */
	dataBase64?: string;
}

export interface VisionModelInvocationRequest {
	provider: string;
	model: string;
	images: readonly VisionImageInput[];
	prompt: string;
}

export type VisionModelInvoker = (
	req: VisionModelInvocationRequest,
) => Promise<string | { description: string }>;

export interface RouteImageTurnParams {
	config: VisionSlotConfigInput;
	userText: string;
	images: readonly VisionImageInput[];
	invokeVisionModel?: VisionModelInvoker;
	locale?: string;
	mainCapabilities?: readonly string[];
}

export interface DirectMainImageMessage {
	role: "user";
	content: string;
	images: readonly VisionImageInput[];
}

export type ImageTurnRouteResult =
	| {
			strategy: "direct_main";
			resolution: Extract<VisionSlotResolution, { mode: "auto_main" }>;
			messagesWithImages: DirectMainImageMessage[];
			visionCalls: 0;
	  }
	| {
			strategy: "delegated_vision";
			resolution: Extract<VisionSlotResolution, { mode: "delegated_vision" }>;
			enrichedUserPrompt: string;
			visionDescription: string;
			visionCalls: 1;
	  }
	| {
			strategy: "delegated_vision_error";
			resolution: Extract<VisionSlotResolution, { mode: "delegated_vision" }>;
			errorCode:
				| "vision_invocation_failed"
				| "vision_invoker_missing"
				| "vision_empty_response";
			errorDetail: string;
			guidanceMessage: string;
			visionCalls: number;
	  }
	| {
			strategy: "fail_safe_guidance";
			resolution: Extract<VisionSlotResolution, { mode: "unconfigured" }>;
			guidanceKey: typeof VISION_UNCONFIGURED_GUIDANCE_KEY;
			guidanceMessage: string;
			visionCalls: 0;
	  };

export interface VisionSlotViewModel {
	mode: VisionSlotMode;
	badgeText: string;
	helperText: string;
	selectedProvider: string | null;
	selectedModel: string | null;
	isAutoLinked: boolean;
	showUnconfiguredWarning: boolean;
	guidanceKey?: typeof VISION_UNCONFIGURED_GUIDANCE_KEY;
}

const VISION_CAPABILITY_TAGS = new Set<string>([
	"vision",
	"multimodal",
	"omni",
	"vlm",
]);

const KNOWN_GATEWAY_PREFIXES = new Set<string>([
	"vertexai",
	"azure",
	"openai",
	"anthropic",
	"google",
	"upstage",
	"clova",
	"motif",
	"xai",
	"zai",
	"nextain",
	"naia",
	"openrouter",
	"bedrock",
	"ollama",
	"vllm",
]);

const NON_VISION_UTILITY_RE =
	/(?:^|[-_/.:])(?:embed|embedding|rerank|reranker|tts|asr|whisper|transcribe)(?:$|[-_/.:\d])/i;

const KNOWN_VISION_MODEL_PATTERNS: readonly RegExp[] = [
	/^gemini-(?!embedding)/i,
	/^claude-(?:3|4|5|(?:sonnet|opus|haiku|fable)(?:-[345]|$))/i,
	/^gpt-(?:4o|4\.1|4\.5|4-vision|5|6)/i,
	/^grok-(?:2-vision|3|4)/i,
	/^gemma-?4(?:$|[-_.:])/i,
	/^qwen[\w.-]*-(?:vl|omni)(?:$|[-_.:])/i,
	/^muse-glimmer(?:$|[-_.:])/i,
	/^llava(?:$|[-_.:])/i,
	/^minicpm-[ov](?:$|[-_.:])/i,
	/^naia-[\w.-]*-omni(?:$|[-_.:])/i,
	/^pixtral(?:$|[-_.:])/i,
	/^internvl(?:$|[-_.\d:])/i,
	/^llama-?3\.2-[\w.-]*vision/i,
];

function hasVisionCapabilityTag(capabilities?: readonly string[]): boolean {
	if (!capabilities || capabilities.length === 0) return false;
	for (const cap of capabilities) {
		if (
			typeof cap === "string" &&
			VISION_CAPABILITY_TAGS.has(cap.trim().toLowerCase())
		) {
			return true;
		}
	}
	return false;
}

function extractModelIdCandidates(rawModelId: string): string[] {
	const trimmed = rawModelId.trim().toLowerCase();
	if (!trimmed) return [];

	const candidates = new Set<string>([trimmed]);
	const slashLast = trimmed.includes("/")
		? trimmed.slice(trimmed.lastIndexOf("/") + 1)
		: trimmed;
	if (slashLast) {
		candidates.add(slashLast);
	}

	const colonIdx = slashLast.indexOf(":");
	if (colonIdx > 0) {
		const left = slashLast.slice(0, colonIdx);
		const right = slashLast.slice(colonIdx + 1);
		if (KNOWN_GATEWAY_PREFIXES.has(left) && right) {
			candidates.add(right);
		} else if (left) {
			candidates.add(left);
		}
	}

	return Array.from(candidates);
}

function isKoreanLocale(locale?: string): boolean {
	if (!locale || !locale.trim()) return true;
	return locale.trim().toLowerCase().startsWith("ko");
}

function buildUnconfiguredGuidanceMessage(
	mainModel: string,
	locale?: string,
): string {
	const modelLabel = mainModel.trim() || "현재 모델";
	if (isKoreanLocale(locale)) {
		return `현재 메인 모델(${modelLabel})은 텍스트 전용이며 시각(Vision) 모델이 설정되어 있지 않아 첨부한 이미지를 분석할 수 없습니다. 설정 > 두뇌 > 시각(Vision) 모델에서 전용 시각 모델을 선택하거나 옴니/비전 지원 메인 모델로 전환해 주세요.`;
	}
	const enLabel = mainModel.trim() || "current model";
	return `The active main model (${enLabel}) is text-only and no Vision model is configured, so the attached image cannot be analyzed. Please select a dedicated Vision model in Settings > Brain > Vision Model or switch to an omni/vision-capable main model.`;
}

function buildDelegatedErrorGuidanceMessage(
	visionModel: string,
	locale?: string,
): string {
	if (isKoreanLocale(locale)) {
		return `전용 시각 모델(${visionModel})로 이미지를 분석하지 못했습니다. 시각 모델 연결 상태와 설정을 확인한 뒤 다시 시도해 주세요.`;
	}
	return `Failed to analyze the attached image with the configured Vision model (${visionModel}). Please check the Vision model configuration and try again.`;
}

function buildVisionAnalysisPrompt(
	userText: string,
	images: readonly VisionImageInput[],
	locale?: string,
): string {
	const trimmedText = userText.trim();
	const imageNames = images
		.map((img, idx) => img.name?.trim() || `image-${idx + 1}`)
		.join(", ");
	if (isKoreanLocale(locale)) {
		return [
			`첨부된 이미지(${images.length}개: ${imageNames})의 내용을 메인 텍스트 모델이 정확히 이해할 수 있도록 구조화하여 설명해 주세요.`,
			"보이는 텍스트(OCR), 주요 객체, UI/화면 상태, 수치·표·오류 메시지 등 핵심 정보를 빠짐없이 정리해 주세요.",
			trimmedText ? `사용자 질문: ${trimmedText}` : "",
		]
			.filter(Boolean)
			.join("\n");
	}
	return [
		`Analyze the attached image(s) (${images.length}: ${imageNames}) and produce a concise, structured visual summary for a text-only main model.`,
		"Include visible text (OCR), key objects, UI/screen elements, numbers, tables, or error messages.",
		trimmedText ? `User request: ${trimmedText}` : "",
	]
		.filter(Boolean)
		.join("\n");
}

function buildEnrichedMainPrompt(
	userText: string,
	visionDescription: string,
	images: readonly VisionImageInput[],
	visionModel: string,
	locale?: string,
): string {
	const trimmedUser = userText.trim();
	const trimmedDesc = visionDescription.trim();
	const imageList = images
		.map((img, idx) => img.name?.trim() || img.id?.trim() || `image-${idx + 1}`)
		.join(", ");

	if (isKoreanLocale(locale)) {
		return [
			`[시각 모델 분석 결과 — ${visionModel} / 첨부 이미지 ${images.length}개: ${imageList}]`,
			trimmedDesc,
			"",
			"[사용자 요청]",
			trimmedUser || "(첨부된 이미지에 대해 설명해 주세요.)",
		].join("\n");
	}

	return [
		`[Visual Analysis — ${visionModel} / ${images.length} attached image(s): ${imageList}]`,
		trimmedDesc,
		"",
		"[User Request]",
		trimmedUser || "(Please respond based on the attached image.)",
	].join("\n");
}

/**
 * Determines whether the given `(providerId, modelId)` natively supports
 * vision/image input.
 */
export function supportsVisionInput(
	providerId: string,
	modelId: string,
	capabilities?: readonly string[],
): boolean {
	if (hasVisionCapabilityTag(capabilities)) {
		return true;
	}

	const normalizedProvider = (providerId ?? "").trim();
	const normalizedModel = (modelId ?? "").trim();
	if (!normalizedModel) {
		return false;
	}

	if (isOmniModel(normalizedProvider, normalizedModel)) {
		return true;
	}

	const staticMeta = getLlmModel(normalizedProvider, normalizedModel);
	if (hasVisionCapabilityTag(staticMeta?.capabilities)) {
		return true;
	}

	const candidates = extractModelIdCandidates(normalizedModel);
	if (normalizedProvider === "nextain" || normalizedProvider === "naia") {
		const cached = getCachedNaiaModelMetadata();
		if (cached) {
			for (const candidate of candidates) {
				const liveMeta = cached.get(candidate);
				if (hasVisionCapabilityTag(liveMeta?.capabilities)) {
					return true;
				}
			}
		}
	}

	for (const candidate of candidates) {
		if (
			NON_VISION_UTILITY_RE.test(candidate) &&
			!/(?:omni|realtime|vision|-vl\b)/i.test(candidate)
		) {
			return false;
		}
	}

	for (const candidate of candidates) {
		for (const pattern of KNOWN_VISION_MODEL_PATTERNS) {
			if (pattern.test(candidate)) {
				return true;
			}
		}
	}

	return false;
}

/**
 * Resolves the effective Vision slot for the current `AppConfig`.
 *
 * - Case 1: Main model supports omni/vision -> `auto_main` (`autoLinked: true`)
 * - Case 2: Main model is text-only + `visionProvider` & `visionModel` set -> `delegated_vision`
 * - Case 3: Main model is text-only + no vision model configured -> `unconfigured`
 */
export function resolveVisionSlot(
	config: VisionSlotConfigInput,
	options?: { mainCapabilities?: readonly string[] },
): VisionSlotResolution {
	const mainProvider = (config.provider ?? "").trim();
	const mainModel = (config.model ?? "").trim();
	const visionProvider = (config.visionProvider ?? "").trim();
	const visionModel = (config.visionModel ?? "").trim();

	if (
		supportsVisionInput(mainProvider, mainModel, options?.mainCapabilities)
	) {
		Logger.debug("vision-router", "resolveVisionSlot auto_main", {
			provider: mainProvider,
			model: mainModel,
		});
		return {
			mode: "auto_main",
			provider: mainProvider,
			model: mainModel,
			autoLinked: true,
			canAnalyzeImages: true,
		};
	}

	if (visionProvider.length > 0 && visionModel.length > 0) {
		Logger.debug("vision-router", "resolveVisionSlot delegated_vision", {
			mainProvider,
			mainModel,
			visionProvider,
			visionModel,
		});
		return {
			mode: "delegated_vision",
			provider: visionProvider,
			model: visionModel,
			autoLinked: false,
			canAnalyzeImages: true,
		};
	}

	Logger.debug("vision-router", "resolveVisionSlot unconfigured", {
		mainProvider,
		mainModel,
	});
	return {
		mode: "unconfigured",
		provider: null,
		model: null,
		autoLinked: false,
		canAnalyzeImages: false,
		guidanceKey: VISION_UNCONFIGURED_GUIDANCE_KEY,
	};
}

/**
 * Routes a user turn containing one or more attached images deterministically.
 */
export async function routeImageTurn(
	params: RouteImageTurnParams,
): Promise<ImageTurnRouteResult> {
	const { config, userText, images, invokeVisionModel, locale } = params;
	const resolution = resolveVisionSlot(config, {
		mainCapabilities: params.mainCapabilities,
	});

	Logger.debug("vision-router", "routeImageTurn start", {
		mode: resolution.mode,
		imageCount: images.length,
	});

	if (resolution.mode === "auto_main") {
		return {
			strategy: "direct_main",
			resolution,
			messagesWithImages: [
				{
					role: "user",
					content: userText,
					images: [...images],
				},
			],
			visionCalls: 0,
		};
	}

	if (resolution.mode === "unconfigured") {
		return {
			strategy: "fail_safe_guidance",
			resolution,
			guidanceKey: VISION_UNCONFIGURED_GUIDANCE_KEY,
			guidanceMessage: buildUnconfiguredGuidanceMessage(
				config.model ?? "",
				locale,
			),
			visionCalls: 0,
		};
	}

	// Case 2: delegated_vision
	if (typeof invokeVisionModel !== "function") {
		Logger.warn("vision-router", "delegated vision invoker missing", {
			provider: resolution.provider,
			model: resolution.model,
		});
		return {
			strategy: "delegated_vision_error",
			resolution,
			errorCode: "vision_invoker_missing",
			errorDetail: "Vision model invoker is not available in this runtime.",
			guidanceMessage: buildDelegatedErrorGuidanceMessage(
				resolution.model,
				locale,
			),
			visionCalls: 0,
		};
	}

	const visionPrompt = buildVisionAnalysisPrompt(userText, images, locale);
	let rawOutput: string | { description: string };
	try {
		rawOutput = await invokeVisionModel({
			provider: resolution.provider,
			model: resolution.model,
			images: [...images],
			prompt: visionPrompt,
		});
	} catch (err) {
		const errorDetail = err instanceof Error ? err.message : String(err);
		Logger.warn("vision-router", "delegated vision invocation failed", {
			provider: resolution.provider,
			model: resolution.model,
			error: errorDetail,
		});
		return {
			strategy: "delegated_vision_error",
			resolution,
			errorCode: "vision_invocation_failed",
			errorDetail,
			guidanceMessage: buildDelegatedErrorGuidanceMessage(
				resolution.model,
				locale,
			),
			visionCalls: 1,
		};
	}

	const visionDescription = (
		typeof rawOutput === "string"
			? rawOutput
			: typeof rawOutput?.description === "string"
				? rawOutput.description
				: ""
	).trim();

	if (!visionDescription) {
		Logger.warn("vision-router", "delegated vision returned empty description", {
			provider: resolution.provider,
			model: resolution.model,
		});
		return {
			strategy: "delegated_vision_error",
			resolution,
			errorCode: "vision_empty_response",
			errorDetail: "Vision model returned an empty visual description.",
			guidanceMessage: buildDelegatedErrorGuidanceMessage(
				resolution.model,
				locale,
			),
			visionCalls: 1,
		};
	}

	const enrichedUserPrompt = buildEnrichedMainPrompt(
		userText,
		visionDescription,
		images,
		resolution.model,
		locale,
	);

	return {
		strategy: "delegated_vision",
		resolution,
		enrichedUserPrompt,
		visionDescription,
		visionCalls: 1,
	};
}

/**
 * Pure UI-ready view-model helper for PC and mobile Brain Settings UI
 * (wired in Wave 2 B3 without colliding with parallel SettingsTab edits).
 */
export function buildVisionSlotViewModel(
	config: VisionSlotConfigInput,
	locale?: string,
	options?: { mainCapabilities?: readonly string[] },
): VisionSlotViewModel {
	const resolution = resolveVisionSlot(config, options);
	const ko = isKoreanLocale(locale);

	if (resolution.mode === "auto_main") {
		return {
			mode: "auto_main",
			badgeText: ko ? "메인 모델 자동 연동" : "Auto-linked to main model",
			helperText: ko
				? `현재 메인 모델(${resolution.model})이 이미지 입력을 직접 지원하므로 별도 호출 없이 메인 모델로 바로 전달됩니다.`
				: `Your main model (${resolution.model}) natively supports image input, so images are sent directly without an extra vision call.`,
			selectedProvider: resolution.provider,
			selectedModel: resolution.model,
			isAutoLinked: true,
			showUnconfiguredWarning: false,
		};
	}

	if (resolution.mode === "delegated_vision") {
		return {
			mode: "delegated_vision",
			badgeText: ko ? "전용 시각 모델 연결됨" : "Dedicated vision model active",
			helperText: ko
				? `텍스트 전용 메인 모델 사용 시 첨부 이미지는 ${resolution.model} 모델이 먼저 분석한 뒤 메인 모델에 전달됩니다.`
				: `Attached images are analyzed first by ${resolution.model} and summarized for your text-only main model.`,
			selectedProvider: resolution.provider,
			selectedModel: resolution.model,
			isAutoLinked: false,
			showUnconfiguredWarning: false,
		};
	}

	return {
		mode: "unconfigured",
		badgeText: ko ? "시각 모델 미설정" : "Vision model not configured",
		helperText: buildUnconfiguredGuidanceMessage(config.model ?? "", locale),
		selectedProvider: null,
		selectedModel: null,
		isAutoLinked: false,
		showUnconfiguredWarning: true,
		guidanceKey: VISION_UNCONFIGURED_GUIDANCE_KEY,
	};
}
