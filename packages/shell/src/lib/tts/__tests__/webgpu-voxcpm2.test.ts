// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { saveConfig, type AppConfig } from "../../config";
import { setWebAssetsModeForTests } from "../../web-runtime/web-assets";
import { synthesizeTts } from "../synthesize";
import {
	WebGpuVoxCpm2Runtime,
	checkWebGpuVoxCpm2Eligibility,
	enforceWebGpuVoiceVramGuard,
	isWebGpuVoxCpm2Enabled,
	loadWebGpuVoxCpm2Config,
	saveWebGpuVoxCpm2Config,
	setWebGpuVoxCpm2RuntimeForTests,
} from "../webgpu-voxcpm2";

function makeFakeOrtModule() {
	const created: Array<{ bytes: Uint8Array; released: boolean }> = [];
	const runCalls: Array<{ idx: number; feeds: Record<string, unknown> }> = [];
	const mod = {
		InferenceSession: {
			create: vi.fn(
				async (
					bytes: Uint8Array,
					_options?: {
						executionProviders?: string[];
						externalData?: Array<{ path: string; data: Uint8Array }>;
					},
				) => {
				const idx = created.length;
				const rec = { bytes, released: false };
				created.push(rec);
				return {
					run: vi.fn(async (feeds: Record<string, unknown>) => {
						runCalls.push({ idx, feeds });
						// Decoder returns 4 float samples
						return {
							out: { data: new Float32Array([0.1, -0.1, 0.25, -0.25]) },
						};
					}),
					release: vi.fn(async () => {
						rec.released = true;
					}),
				};
			}),
		},
	};
	return { mod, created, runCalls };
}

describe("webgpu-voxcpm2", () => {
	beforeEach(() => {
		localStorage.clear();
		setWebGpuVoxCpm2RuntimeForTests(null);
		setWebAssetsModeForTests(null);
		Object.defineProperty(navigator, "gpu", {
			value: { requestAdapter: vi.fn(async () => ({})) },
			configurable: true,
		});
	});

	afterEach(() => {
		setWebGpuVoxCpm2RuntimeForTests(null);
		setWebAssetsModeForTests(null);
		localStorage.clear();
		vi.unstubAllGlobals();
		vi.restoreAllMocks();
	});

	it("persists config in localStorage and defaults to disabled", () => {
		expect(isWebGpuVoxCpm2Enabled()).toBe(false);
		saveWebGpuVoxCpm2Config({ enabled: true });
		expect(isWebGpuVoxCpm2Enabled()).toBe(true);
		expect(loadWebGpuVoxCpm2Config().enabled).toBe(true);
	});

	it("enforces VRAM mutual exclusion when active LLM provider is webllm", () => {
		const blocked = checkWebGpuVoxCpm2Eligibility({
			activeLlmProvider: "webllm",
			hasWebGpu: true,
		});
		expect(blocked.allowed).toBe(false);
		expect(blocked.reason).toBe("webllm-vram-conflict");

		const allowed = checkWebGpuVoxCpm2Eligibility({
			activeLlmProvider: "openai",
			hasWebGpu: true,
		});
		expect(allowed.allowed).toBe(true);

		const noGpu = checkWebGpuVoxCpm2Eligibility({
			activeLlmProvider: "openai",
			hasWebGpu: false,
		});
		expect(noGpu.allowed).toBe(false);
		expect(noGpu.reason).toBe("webgpu-unsupported");
	});

	it("auto-disables WebGPU VoxCPM2 and disposes sessions when switching to webllm", async () => {
		const { mod, created } = makeFakeOrtModule();
		const fakeFetch = vi.fn(
			async () => new Response(new Uint8Array([1, 2, 3, 4]), { status: 200 }),
		);
		const runtime = new WebGpuVoxCpm2Runtime({
			ortLoader: async () => mod,
			fetchImpl: fakeFetch as unknown as typeof fetch,
		});
		setWebGpuVoxCpm2RuntimeForTests(runtime);
		saveWebGpuVoxCpm2Config({ enabled: true });

		await runtime.preload({ activeLlmProvider: "openai" });
		expect(runtime.isReady()).toBe(true);
		expect(created.length).toBeGreaterThanOrEqual(3);

		const disabled = await enforceWebGpuVoiceVramGuard("webllm");
		expect(disabled).toBe(true);
		expect(isWebGpuVoxCpm2Enabled()).toBe(false);
		expect(runtime.isReady()).toBe(false);
		expect(created.every((c) => c.released)).toBe(true);
	});

	it("synthesizes WAV audio via dynamic ONNX WebGPU pipeline and uses audio_vae_encoder when reference audio is provided", async () => {
		const { mod, runCalls } = makeFakeOrtModule();
		const fakeFetch = vi.fn(
			async () => new Response(new Uint8Array([9, 8, 7, 6]), { status: 200 }),
		);
		const runtime = new WebGpuVoxCpm2Runtime({
			ortLoader: async () => mod,
			fetchImpl: fakeFetch as unknown as typeof fetch,
		});

		const refWavBytes = new Uint8Array(64);
		refWavBytes.set([82, 73, 70, 70], 0); // RIFF
		const refBase64 = btoa(String.fromCharCode(...refWavBytes));

		const res = await runtime.synthesize({
			text: "안녕하세요, 나이아입니다.",
			referenceAudioBase64: refBase64,
			activeLlmProvider: "nextain",
		});

		expect(res.sampleRate).toBe(24_000);
		expect(res.audioBase64.length).toBeGreaterThan(20);
		expect(atob(res.audioBase64).startsWith("RIFF")).toBe(true);
		// encoder + textEmbed + baseLm + residualLm + dit + decoder = 6 runs
		expect(runCalls).toHaveLength(6);
		expect(runCalls[2]?.feeds).toHaveProperty("prompt_latent");
		// Verify externalData (.onnx.data) was passed to audio_vae_encoder session
		const encoderCreateCall = mod.InferenceSession.create.mock.calls.find(
			([, opts]) => Boolean((opts as { externalData?: unknown[] } | undefined)?.externalData?.length),
		);
		expect(encoderCreateCall).toBeDefined();
	});

	it("routes web nextain TTS through WebGPU VoxCPM2 when enabled, and falls back to Cloud DragonHD on failure", async () => {
		setWebAssetsModeForTests(true);
		saveConfig({
			provider: "nextain",
			model: "gpt-4o-mini",
			ttsProvider: "nextain",
		} as AppConfig);
		saveWebGpuVoxCpm2Config({ enabled: true });

		const { mod } = makeFakeOrtModule();
		const modelFetch = vi.fn(
			async () => new Response(new Uint8Array([1, 2, 3, 4]), { status: 200 }),
		);
		const runtime = new WebGpuVoxCpm2Runtime({
			ortLoader: async () => mod,
			fetchImpl: modelFetch as unknown as typeof fetch,
		});
		setWebGpuVoxCpm2RuntimeForTests(runtime);

		const globalFetch = vi.fn(
			async () =>
				new Response(JSON.stringify({ audio_content: "SGVsbG8=" }), {
					status: 200,
					headers: { "Content-Type": "application/json" },
				}),
		);
		vi.stubGlobal("fetch", globalFetch);

		const ok = await synthesizeTts({
			text: "웹지피유 테스트",
			provider: "nextain",
			naiaKey: "test-key",
			gatewayUrl: "https://dev.naia.land",
		});
		expect(atob(ok.audioBase64).startsWith("RIFF")).toBe(true);
		// Cloud gateway was NOT called because WebGPU VoxCPM2 succeeded
		expect(globalFetch).not.toHaveBeenCalled();

		// Now simulate WebGPU runtime failure -> should fall back to cloud DragonHD
		const brokenRuntime = new WebGpuVoxCpm2Runtime({
			ortLoader: async () => {
				throw new Error("simulated webgpu init failure");
			},
		});
		setWebGpuVoxCpm2RuntimeForTests(brokenRuntime);

		const fallback = await synthesizeTts({
			text: "폴백 테스트",
			provider: "nextain",
			naiaKey: "test-key",
			gatewayUrl: "https://dev.naia.land",
		});
		expect(fallback.audioBase64.length).toBeGreaterThan(0);
		expect(globalFetch).toHaveBeenCalledTimes(1);
	});
});
