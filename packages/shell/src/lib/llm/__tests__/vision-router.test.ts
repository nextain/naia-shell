import { describe, expect, it, vi } from "vitest";
import type { AppConfig } from "../../config";
import { stripSecretsForMasterSync } from "../../web-runtime/master-bridge-sync";
import {
	buildVisionSlotViewModel,
	resolveVisionSlot,
	routeImageTurn,
	supportsVisionInput,
	VISION_UNCONFIGURED_GUIDANCE_KEY,
	type VisionImageInput,
} from "../vision-router";

const SAMPLE_IMAGE: VisionImageInput = {
	id: "att_01",
	name: "dashboard-error.png",
	mimeType: "image/png",
	url: "/v1/attachments/att_01",
};

describe("supportsVisionInput", () => {
	it.each([
		["nextain", "gemini-2.5-flash"],
		["nextain", "vertexai:gemini-2.5-flash"],
		["claude-code-cli", "claude-sonnet-4"],
		["claude-code-cli", "claude-3-5-sonnet-20241022"],
		["claude-code-cli", "claude-opus-4-8"],
		["claude-code-cli", "claude-fable-5"],
		["nextain", "gpt-4o"],
		["nextain", "gpt-4.1-mini"],
		["codex", "gpt-5.6-sol"],
		["nextain", "gpt-6-luna"],
		["grok", "grok-2-vision-1212"],
		["grok", "grok-3"],
		["grok", "grok-4.6"],
		["ollama", "gemma-4-27b"],
		["ollama", "gemma4:e4b"],
		["vllm", "qwen2.5-vl-7b-instruct"],
		["vllm", "qwen-vl-max"],
		["vllm", "muse-glimmer-1.5-30b"],
		["ollama", "llava:latest"],
		["ollama", "minicpm-o-2.6"],
		["nextain", "naia-0.9-omni-24g"],
		["vllm", "pixtral-12b"],
		["vllm", "internvl2.5-8b"],
	])("returns true for omni/vision model (%s / %s)", (provider, model) => {
		expect(supportsVisionInput(provider, model)).toBe(true);
	});

	it.each([
		["vllm", "qwen3.5-9b"],
		["vllm", "qwen4-35b-a3b"],
		["vllm", "Qwen4-35B-A3B-Heretic-Q4_K_M"],
		["nextain", "deepseek-r1"],
		["nextain", "deepseek-v3"],
		["nextain", "deepseek-v4-pro"],
		["ollama", "llama-3.1-8b"],
		["ollama", "mistral-7b"],
		["nextain", "solar-pro4"],
		["ollama", "dna3:latest"],
		["webllm", "gemma3-1b-it-q4f16_1-MLC"],
		["nextain", "gemini-embedding-001"],
		["nextain", ""],
	])("returns false for text-only or utility model (%s / %s)", (provider, model) => {
		expect(supportsVisionInput(provider, model)).toBe(false);
	});

	it("honors explicit vision/multimodal/omni/vlm capability tags for custom models", () => {
		expect(
			supportsVisionInput("vllm", "custom-internal-model", ["llm", "vision"]),
		).toBe(true);
		expect(
			supportsVisionInput("vllm", "custom-internal-model", ["multimodal"]),
		).toBe(true);
		expect(
			supportsVisionInput("vllm", "custom-internal-model", ["omni"]),
		).toBe(true);
		expect(
			supportsVisionInput("vllm", "custom-internal-model", ["vlm"]),
		).toBe(true);
		expect(
			supportsVisionInput("vllm", "custom-internal-model", ["llm"]),
		).toBe(false);
	});
});

describe("resolveVisionSlot", () => {
	it.each([
		["nextain", "gemini-2.5-flash"],
		["claude-code-cli", "claude-sonnet-4"],
		["nextain", "naia-0.9-omni-24g"],
		["vllm", "muse-glimmer-1.5-30b"],
	])(
		"auto-links main omni/vision model (%s / %s) with autoLinked: true",
		(provider, model) => {
			const res = resolveVisionSlot({
				provider,
				model,
				// Even if a separate vision model was left over in config, omni/vision main takes precedence to avoid double-call.
				visionProvider: "ollama",
				visionModel: "llava:latest",
			});
			expect(res).toEqual({
				mode: "auto_main",
				provider,
				model,
				autoLinked: true,
				canAnalyzeImages: true,
			});
		},
	);

	it("returns delegated_vision when main model is text-only and vision model is configured", () => {
		const res = resolveVisionSlot({
			provider: "vllm",
			model: "qwen4-35b-a3b",
			visionProvider: "vllm",
			visionModel: "muse-glimmer-1.5-30b",
		});
		expect(res).toEqual({
			mode: "delegated_vision",
			provider: "vllm",
			model: "muse-glimmer-1.5-30b",
			autoLinked: false,
			canAnalyzeImages: true,
		});
	});

	it("returns unconfigured with guidanceKey when main model is text-only and vision slot is unset or incomplete", () => {
		expect(
			resolveVisionSlot({
				provider: "nextain",
				model: "deepseek-r1",
			}),
		).toEqual({
			mode: "unconfigured",
			provider: null,
			model: null,
			autoLinked: false,
			canAnalyzeImages: false,
			guidanceKey: VISION_UNCONFIGURED_GUIDANCE_KEY,
		});

		// Partial config (provider without model) still resolves to unconfigured
		expect(
			resolveVisionSlot({
				provider: "vllm",
				model: "qwen4-35b-a3b",
				visionProvider: "nextain",
				visionModel: "   ",
			}),
		).toEqual({
			mode: "unconfigured",
			provider: null,
			model: null,
			autoLinked: false,
			canAnalyzeImages: false,
			guidanceKey: VISION_UNCONFIGURED_GUIDANCE_KEY,
		});
	});
});

describe("routeImageTurn", () => {
	it.each([
		["nextain", "gemini-2.5-flash"],
		["claude-code-cli", "claude-sonnet-4"],
		["nextain", "naia-0.9-omni-24g"],
		["vllm", "muse-glimmer-1.5-30b"],
	])(
		"Case 1 (%s / %s): routes directly to main model with visionCalls: 0 (no double-call)",
		async (provider, model) => {
			const invokeVisionModel = vi.fn(async () => "should not be called");

			const result = await routeImageTurn({
				config: {
					provider,
					model,
					visionProvider: "vllm",
					visionModel: "qwen2.5-vl-7b",
				},
				userText: "이 오류 화면 원인 알려줘",
				images: [SAMPLE_IMAGE],
				invokeVisionModel,
				locale: "ko",
			});

			expect(result.strategy).toBe("direct_main");
			expect(result.visionCalls).toBe(0);
			expect(invokeVisionModel).not.toHaveBeenCalled();
			if (result.strategy === "direct_main") {
				expect(result.resolution.autoLinked).toBe(true);
				expect(result.messagesWithImages).toEqual([
					{
						role: "user",
						content: "이 오류 화면 원인 알려줘",
						images: [SAMPLE_IMAGE],
					},
				]);
			}
		},
	);

	it("Case 2: text-only main (qwen4-35b-a3b) + configured vision model invokes vision once and enriches main prompt", async () => {
		const invokeVisionModel = vi.fn(async (req) => {
			expect(req.provider).toBe("vllm");
			expect(req.model).toBe("muse-glimmer-1.5-30b");
			expect(req.images).toEqual([SAMPLE_IMAGE]);
			expect(req.prompt).toContain("이 에러 로그 설명해줘");
			return "화면 중앙에 HTTP 502 Bad Gateway 오류가 표시되어 있습니다.";
		});

		const result = await routeImageTurn({
			config: {
				provider: "vllm",
				model: "qwen4-35b-a3b",
				visionProvider: "vllm",
				visionModel: "muse-glimmer-1.5-30b",
			},
			userText: "이 에러 로그 설명해줘",
			images: [SAMPLE_IMAGE],
			invokeVisionModel,
			locale: "ko",
		});

		expect(invokeVisionModel).toHaveBeenCalledTimes(1);
		expect(result.strategy).toBe("delegated_vision");
		expect(result.visionCalls).toBe(1);
		if (result.strategy === "delegated_vision") {
			expect(result.visionDescription).toBe(
				"화면 중앙에 HTTP 502 Bad Gateway 오류가 표시되어 있습니다.",
			);
			expect(result.enrichedUserPrompt).toContain("HTTP 502 Bad Gateway");
			expect(result.enrichedUserPrompt).toContain("이 에러 로그 설명해줘");
			expect(result.enrichedUserPrompt).toContain("muse-glimmer-1.5-30b");
		}
	});

	it("Case 2 fail-safe: returns deterministic error result if vision model call fails or returns empty (never silently drops image)", async () => {
		const failingInvoker = vi.fn(async () => {
			throw new Error("vision upstream timeout");
		});

		const failed = await routeImageTurn({
			config: {
				provider: "nextain",
				model: "deepseek-r1",
				visionProvider: "vllm",
				visionModel: "qwen2.5-vl-7b",
			},
			userText: "What does this chart show?",
			images: [SAMPLE_IMAGE],
			invokeVisionModel: failingInvoker,
			locale: "en",
		});

		expect(failingInvoker).toHaveBeenCalledTimes(1);
		expect(failed.strategy).toBe("delegated_vision_error");
		if (failed.strategy === "delegated_vision_error") {
			expect(failed.errorCode).toBe("vision_invocation_failed");
			expect(failed.errorDetail).toContain("vision upstream timeout");
			expect(failed.visionCalls).toBe(1);
			expect(failed.guidanceMessage).toContain("qwen2.5-vl-7b");
		}

		const emptyInvoker = vi.fn(async () => "   ");
		const empty = await routeImageTurn({
			config: {
				provider: "nextain",
				model: "deepseek-r1",
				visionProvider: "vllm",
				visionModel: "qwen2.5-vl-7b",
			},
			userText: "Analyze image",
			images: [SAMPLE_IMAGE],
			invokeVisionModel: emptyInvoker,
			locale: "en",
		});
		expect(empty.strategy).toBe("delegated_vision_error");
		if (empty.strategy === "delegated_vision_error") {
			expect(empty.errorCode).toBe("vision_empty_response");
			expect(empty.visionCalls).toBe(1);
		}

		const noInvoker = await routeImageTurn({
			config: {
				provider: "nextain",
				model: "deepseek-r1",
				visionProvider: "vllm",
				visionModel: "qwen2.5-vl-7b",
			},
			userText: "Analyze image",
			images: [SAMPLE_IMAGE],
			locale: "ko",
		});
		expect(noInvoker.strategy).toBe("delegated_vision_error");
		if (noInvoker.strategy === "delegated_vision_error") {
			expect(noInvoker.errorCode).toBe("vision_invoker_missing");
			expect(noInvoker.visionCalls).toBe(0);
		}
	});

	it("Case 3: text-only main (deepseek-r1) + unset vision model returns localized fail_safe_guidance without throwing", async () => {
		const invokeVisionModel = vi.fn(async () => "should not be called");

		const koResult = await routeImageTurn({
			config: {
				provider: "nextain",
				model: "deepseek-r1",
			},
			userText: "이 사진 설명해줘",
			images: [SAMPLE_IMAGE],
			invokeVisionModel,
			locale: "ko",
		});

		expect(invokeVisionModel).not.toHaveBeenCalled();
		expect(koResult.strategy).toBe("fail_safe_guidance");
		expect(koResult.visionCalls).toBe(0);
		if (koResult.strategy === "fail_safe_guidance") {
			expect(koResult.guidanceKey).toBe(VISION_UNCONFIGURED_GUIDANCE_KEY);
			expect(koResult.guidanceMessage).toContain("deepseek-r1");
			expect(koResult.guidanceMessage).toContain("시각(Vision)");
		}

		const enResult = await routeImageTurn({
			config: {
				provider: "vllm",
				model: "qwen4-35b-a3b",
			},
			userText: "Describe this photo",
			images: [SAMPLE_IMAGE],
			locale: "en",
		});
		expect(enResult.strategy).toBe("fail_safe_guidance");
		if (enResult.strategy === "fail_safe_guidance") {
			expect(enResult.guidanceMessage).toContain("qwen4-35b-a3b");
			expect(enResult.guidanceMessage).toContain("Vision model");
		}
	});
});

describe("buildVisionSlotViewModel", () => {
	it("returns auto-linked badge and helper for omni/vision main models", () => {
		const koVm = buildVisionSlotViewModel(
			{ provider: "nextain", model: "gemini-2.5-flash" },
			"ko",
		);
		expect(koVm).toMatchObject({
			mode: "auto_main",
			selectedProvider: "nextain",
			selectedModel: "gemini-2.5-flash",
			isAutoLinked: true,
			showUnconfiguredWarning: false,
		});
		expect(koVm.badgeText).toContain("자동 연동");
		expect(koVm.helperText).toContain("gemini-2.5-flash");

		const enVm = buildVisionSlotViewModel(
			{ provider: "nextain", model: "naia-0.9-omni-24g" },
			"en",
		);
		expect(enVm.mode).toBe("auto_main");
		expect(enVm.isAutoLinked).toBe(true);
		expect(enVm.showUnconfiguredWarning).toBe(false);
		expect(enVm.badgeText).toMatch(/auto-linked/i);
	});

	it("returns delegated vision status when text-only main has dedicated vision model configured", () => {
		const vm = buildVisionSlotViewModel(
			{
				provider: "vllm",
				model: "qwen4-35b-a3b",
				visionProvider: "vllm",
				visionModel: "muse-glimmer-1.5-30b",
			},
			"ko",
		);
		expect(vm).toMatchObject({
			mode: "delegated_vision",
			selectedProvider: "vllm",
			selectedModel: "muse-glimmer-1.5-30b",
			isAutoLinked: false,
			showUnconfiguredWarning: false,
		});
		expect(vm.helperText).toContain("muse-glimmer-1.5-30b");
	});

	it("returns unconfigured warning for text-only main model without vision model set", () => {
		const vm = buildVisionSlotViewModel(
			{ provider: "nextain", model: "deepseek-r1" },
			"ko",
		);
		expect(vm).toMatchObject({
			mode: "unconfigured",
			selectedProvider: null,
			selectedModel: null,
			isAutoLinked: false,
			showUnconfiguredWarning: true,
			guidanceKey: VISION_UNCONFIGURED_GUIDANCE_KEY,
		});
		expect(vm.badgeText).toContain("미설정");
		expect(vm.helperText).toContain("deepseek-r1");
	});
});

describe("AppConfig vision fields + Master Bridge settings sync", () => {
	it("preserves non-secret visionProvider and visionModel through stripSecretsForMasterSync", () => {
		const cfg: Partial<AppConfig> = {
			provider: "vllm",
			model: "qwen4-35b-a3b",
			visionProvider: "vllm",
			visionModel: "muse-glimmer-1.5-30b",
			apiKey: "sk-proj-secret1234567890",
			naiaKey: "naia-secret-value",
		};

		const sanitized = stripSecretsForMasterSync(cfg);
		expect(sanitized.visionProvider).toBe("vllm");
		expect(sanitized.visionModel).toBe("muse-glimmer-1.5-30b");
		expect("apiKey" in sanitized).toBe(false);
		expect("naiaKey" in sanitized).toBe(false);
	});
});
