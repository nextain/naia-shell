import { describe, expect, it } from "vitest";
import { LOCAL_MODEL_RECOMMENDATION_CATALOG, LOCAL_OPENAI_FALLBACK_MODELS, resolveEffectiveLocalModel } from "../src/model-defaults.js";
import { parseNvidiaSmiCsv, recommendLocalModelsForGpus, type LocalGpuInfo } from "../src/local-hardware.js";

const gpu = (index: number, total: number, free = total): LocalGpuInfo => ({ index, name: `GPU ${index}`, memoryTotalMb: total, memoryFreeMb: free, memoryUsedMb: 0, utilizationPct: 0 });

describe("local model recommendations", () => {
	it.each([[0, "8gb_fallback"], [11263, "8gb_fallback"], [11264, "12_16gb"], [22527, "12_16gb"], [22528, "24gb_plus"], [49152, "24gb_plus"]] as const)("classifies %i MiB", (total, tier) => {
		expect(recommendLocalModelsForGpus([gpu(0, total)]).tier).toBe(tier);
	});
	it("ranks individual GPUs by total, free, then index without summing or mutating", () => {
		const devices = [gpu(4, 8192), gpu(3, 24576, 23000), gpu(2, 24576, 24000), gpu(1, 24576, 24000)];
		expect(recommendLocalModelsForGpus(devices).selectedGpu?.index).toBe(1);
		expect(devices.map((g) => g.index)).toEqual([4, 3, 2, 1]);
		expect(recommendLocalModelsForGpus([gpu(0, 8192), gpu(1, 8192)]).tier).toBe("8gb_fallback");
	});
	it("gives actionable no-GPU and Apple Silicon fallbacks, including zero and invalid totals", () => {
		for (const devices of [[], [gpu(0, 0)], [gpu(0, NaN)], [gpu(0, -1)]]) {
			const result = recommendLocalModelsForGpus(devices);
			expect(result).toMatchObject({ tier: "8gb_fallback", basis: "no_gpu_fallback", selectedGpu: null, recommendedNumCtx: 8192 });
			expect(result.warnings[0]).toMatch(/4B/);
		}
		expect(recommendLocalModelsForGpus([], { platform: "darwin", arch: "arm64" })).toMatchObject({ basis: "no_gpu_fallback", warnings: [expect.stringMatching(/Apple Silicon.*unified memory/)] });
	});
	it.each([21200, 0])("warns at %i MiB free while keeping capability tier", (free) => {
		const result = recommendLocalModelsForGpus([gpu(2, 24576, free)]);
		expect(result).toMatchObject({ tier: "24gb_plus", basis: "gpu_free_vram_warning" });
		expect(result.warnings[0]).toContain(`GPU 2 has ${free} MiB free / 24576 MiB total`);
		if (free === 0) expect(result.warnings[0]).toContain("100% occupied");
	});
	it("does not warn about sufficient or unreported free memory", () => {
		for (const device of [gpu(0, 24576, 23100), { ...gpu(0, 24576, 0), memoryFreeReported: false }, gpu(0, 24576, NaN), gpu(0, 24576, -1)]) {
			expect(recommendLocalModelsForGpus([device])).toMatchObject({ tier: "24gb_plus", basis: "gpu_total_vram", warnings: [] });
		}
	});
	it("distinguishes reported zero from unavailable or malformed CSV free memory", () => {
		const result = parseNvidiaSmiCsv(["0, GPU, 24576, 0, 24576, 0", "1, GPU, 24576, [N/A], 0, 0", "2, GPU, 24576, , 0, 0", "3, GPU, 24576, 12bad, 0, 0"].join("\n"));
		expect(result.map((g) => g.memoryFreeReported)).toEqual([true, false, false, false]);
		expect(recommendLocalModelsForGpus([result[0]]).basis).toBe("gpu_free_vram_warning");
		expect(recommendLocalModelsForGpus([result[1]]).warnings).toEqual([]);
	});
	it.each([[8, /16–32 GB.*gemma3/], [24, /SSD.*swap/], [64, null]] as const)("advises for %i GB system RAM", (systemRamGb, message) => {
		const warnings = recommendLocalModelsForGpus([gpu(0, 16384)], { systemRamGb }).warnings;
		if (message) expect(warnings).toEqual([expect.stringMatching(message)]);
		else expect(warnings).toEqual([]);
	});
	it("provides primary models, context and documented artifacts", () => {
		for (const tier of ["8gb_fallback", "12_16gb", "24gb_plus"]) expect(LOCAL_MODEL_RECOMMENDATION_CATALOG.some((m) => m.tier === tier && m.primary)).toBe(true);
		const qwen = LOCAL_MODEL_RECOMMENDATION_CATALOG.find((m) => m.id === "qwen4-35b-a3b")!;
		expect(qwen.caveats.join(" ")).toMatch(/Q4_K_M.*34–36 GB.*11.5 GB.*does not fit/);
		expect(qwen.caveats.join(" ")).toMatch(/IQ3_XXS.*mmap/);
		expect(qwen.matchAliases).toContain("Qwen4-35B-A3B-Heretic-Q4_K_M");
		expect(LOCAL_MODEL_RECOMMENDATION_CATALOG.find((m) => m.id === "muse-glimmer-1.5")).toMatchObject({ license: "Apache-2.0", primary: true });
		expect(LOCAL_MODEL_RECOMMENDATION_CATALOG.find((m) => m.id === "qwen3-4b")?.recommendedNumCtx).toBe(8192);
	});
	it("preserves the existing fallback list", () => {
		expect(LOCAL_OPENAI_FALLBACK_MODELS).toEqual([{ id: "Qwen4-35B-A3B-Heretic-Q4_K_M", label: "Qwen4 35B A3B" }, { id: "Inkling-2-Mini-Uncensored", label: "Inkling 2 Mini" }, { id: "llama3.3", label: "Llama 3.3" }, { id: "gemma3", label: "Gemma 3" }]);
	});
	it("resolves explicit request, then default, then literal default", () => {
		expect(resolveEffectiveLocalModel(undefined, undefined)).toBe("default");
		expect(resolveEffectiveLocalModel(" custom ", "other")).toBe("custom");
		expect(resolveEffectiveLocalModel("default", "other")).toBe("default");
		for (const blank of ["", "   ", undefined]) expect(resolveEffectiveLocalModel(blank, " selected ")).toBe("selected");
		expect(resolveEffectiveLocalModel(" ", " ")).toBe("default");
	});
});
