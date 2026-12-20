import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
	detectLocalGpus,
	parseNvidiaSmiCsv,
	probeLocalVoiceEngine,
	relayLocalVoiceSpeech,
	resolveLocalVoiceBaseUrl,
} from "../src/local-hardware.js";
import { resolveEffectiveLocalModel } from "../src/model-defaults.js";
import { LOCAL_MODEL_RECOMMENDATION_CATALOG } from "../src/model-defaults.js";
import { matchRecommendedModelsAgainstProviders, type LocalLlmProviderStatus } from "../src/local-llm.js";
import { type BridgeServerHandle, createBridgeServer } from "../src/server.js";

const handles: BridgeServerHandle[] = [];

afterEach(async () => {
	while (handles.length > 0) {
		const h = handles.pop();
		if (h) await h.close();
	}
});

describe("local-hardware (GPU detection & local voice relay)", () => {
	it("matches installed models by alias and runtime priority, and previews only pullable models", () => {
		const provider = (id: LocalLlmProviderStatus["id"], models: string[]): LocalLlmProviderStatus =>
			({ id, name: id, endpoint: "http://localhost", available: true, latencyMs: 1, models });
		const [gemma, , qwen, hfOnly, ollama] = LOCAL_MODEL_RECOMMENDATION_CATALOG;
		expect(matchRecommendedModelsAgainstProviders([gemma, qwen], [
			provider("vllm", ["gemma3", "Qwen4-35B-A3B-Heretic-Q4_K_M"]),
			provider("ollama", ["GEMMA3:latest"]),
		])).toEqual([
			{ id: gemma.id, installed: true, matchedRuntime: "ollama", matchedModelId: "GEMMA3:latest" },
			{ id: qwen.id, installed: true, matchedRuntime: "vllm", matchedModelId: "Qwen4-35B-A3B-Heretic-Q4_K_M" },
		]);
		const missing = matchRecommendedModelsAgainstProviders([gemma, hfOnly, ollama], []);
		expect(missing[0].pullCommandPreview).toBe("ollama pull gemma3:4b");
		expect(missing[1]).not.toHaveProperty("pullCommandPreview");
		expect(missing[2].pullCommandPreview).toBe("ollama pull muse-glimmer:30b");
	});
	it("parses multi-GPU nvidia-smi CSV output accurately", () => {
		const csv = [
			"0, NVIDIA GeForce RTX 3090, 24576, 8036, 16540, 12",
			"1, NVIDIA GeForce RTX 3090, 24576, 2678, 21898, 45",
		].join("\n");
		const gpus = parseNvidiaSmiCsv(csv);
		expect(gpus).toHaveLength(2);
		expect(gpus[0]).toEqual({
			index: 0,
			name: "NVIDIA GeForce RTX 3090",
			memoryTotalMb: 24576,
			memoryFreeMb: 8036,
			memoryFreeReported: true,
			memoryUsedMb: 16540,
			utilizationPct: 12,
		});
		expect(gpus[1].index).toBe(1);
		expect(gpus[1].memoryFreeMb).toBe(2678);
	});

	it("ignores non-string local model inputs from JavaScript callers", () => {
		const resolve = resolveEffectiveLocalModel as (request: unknown, fallback: unknown) => string;
		expect(resolve(42, " selected ")).toBe("selected");
		expect(resolve(" custom ", {})).toBe("custom");
		expect(resolve({}, false)).toBe("default");
	});

	it("returns empty GPU list gracefully when nvidia-smi is unavailable", async () => {
		const gpus = await detectLocalGpus(async () => {
			throw new Error("ENOENT");
		});
		expect(gpus).toEqual([]);
	});

	it("rejects non-loopback local voice URLs (SSRF guard)", () => {
		expect(() => resolveLocalVoiceBaseUrl("http://169.254.169.254:8910")).toThrow(
			"local_voice_non_loopback_forbidden",
		);
		expect(resolveLocalVoiceBaseUrl("http://127.0.0.1:8910/")).toBe(
			"http://127.0.0.1:8910",
		);
	});

	it("exposes GET /v1/hardware and POST /v1/voice/speech on bridge server", async () => {
		const stateDir = await fs.mkdtemp(path.join(os.tmpdir(), "naia-bridge-hw-"));
		const wavBytes = Buffer.from("RIFFmockwavdata");
		const llmFetch = vi.fn(async () => { throw new Error("ECONNREFUSED"); });
		const mockVoiceFetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
			const url = String(input);
			if (url.endsWith("/health")) {
				return new Response(JSON.stringify({ ok: true, tts_ready: true }), {
					status: 200,
					headers: { "Content-Type": "application/json" },
				});
			}
			if (url.endsWith("/v1/audio/speech")) {
				expect((init?.headers as Record<string, string>)["X-Naia-Gpu-Index"]).toBe("0");
				return new Response(wavBytes, {
					status: 200,
					headers: { "Content-Type": "audio/wav" },
				});
			}
			return new Response("not found", { status: 404 });
		}) as unknown as typeof fetch;

		const handle = await createBridgeServer({
			host: "127.0.0.1",
			port: 0,
			stateDir,
			nvidiaSmiRunner: async () =>
				"0, NVIDIA GeForce RTX 3090, 24576, 12000, 12576, 5\n1, NVIDIA GeForce RTX 3090, 24576, 20000, 4576, 0\n",
			localVoiceBaseUrl: "http://127.0.0.1:8910",
			localVoiceFetchImpl: mockVoiceFetch,
			fetchImpl: llmFetch as unknown as typeof fetch,
		});
		handles.push(handle);

		const pairRes = await fetch(`http://127.0.0.1:${handle.port}/v1/pair/exchange`, {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ code: handle.pairingCode }),
		});
		const { token } = (await pairRes.json()) as { token: string };

		const hwRes = await fetch(`http://127.0.0.1:${handle.port}/v1/hardware`, {
			headers: { Authorization: `Bearer ${token}` },
		});
		expect(hwRes.status).toBe(200);
		const hwJson = (await hwRes.json()) as {
			gpuCount: number;
			gpus: Array<{ index: number; name: string }>;
			voiceEngine: { reachable: boolean; ttsReady: boolean };
			recommendedModels: { tier: string; installStatus?: Array<{ installed: boolean }> };
		};
		expect(hwJson.gpuCount).toBe(2);
		expect(hwJson.gpus[0].name).toBe("NVIDIA GeForce RTX 3090");
		expect(hwJson.voiceEngine.reachable).toBe(true);
		expect(hwJson.voiceEngine.ttsReady).toBe(true);
		expect(hwJson.recommendedModels.tier).toBe("24gb_plus");
		expect(hwJson.recommendedModels).not.toHaveProperty("installStatus");
		expect(llmFetch).not.toHaveBeenCalled();
		const withLlm = await fetch(`http://127.0.0.1:${handle.port}/v1/hardware?include_llm=1`, {
			headers: { Authorization: `Bearer ${token}` },
		});
		expect(withLlm.status).toBe(200);
		const overlay = await withLlm.json() as typeof hwJson;
		expect(overlay.recommendedModels.installStatus?.length).toBeGreaterThan(0);
		expect(overlay.recommendedModels.installStatus?.every((status) => !status.installed)).toBe(true);
		expect(llmFetch).toHaveBeenCalled();

		const ttsRes = await fetch(`http://127.0.0.1:${handle.port}/v1/voice/speech`, {
			method: "POST",
			headers: {
				Authorization: `Bearer ${token}`,
				"Content-Type": "application/json",
			},
			body: JSON.stringify({
				input: "안녕하세요, 로컬 음성 테스트입니다.",
				model: "voxcpm2",
				gpu_index: 0,
			}),
		});
		expect(ttsRes.status).toBe(200);
		expect(ttsRes.headers.get("content-type")).toContain("audio/wav");
		const audioBuf = Buffer.from(await ttsRes.arrayBuffer());
		expect(audioBuf.toString()).toBe("RIFFmockwavdata");
	});

	it("probes unreachable voice engine cleanly without throwing", async () => {
		const status = await probeLocalVoiceEngine({
			voiceBaseUrl: "http://127.0.0.1:8910",
			fetchImpl: (async () => {
				throw new Error("ECONNREFUSED");
			}) as unknown as typeof fetch,
		});
		expect(status.reachable).toBe(false);
		expect(status.ttsReady).toBe(false);

		const relayFail = await relayLocalVoiceSpeech(
			{ input: "" },
			{ voiceBaseUrl: "http://127.0.0.1:8910" },
		);
		expect(relayFail.ok).toBe(false);
		expect(relayFail.status).toBe(400);
	});
});
