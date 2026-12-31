import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
	buildLoopbackVoiceAuthHeaders,
	DEFAULT_LOCAL_VOICE_CANDIDATE_URLS,
	detectLocalGpus,
	isLoopbackVoiceUrl,
	parseNvidiaSmiCsv,
	probeLocalVoiceEngine,
	relayLocalVoiceSpeech,
	resolveLocalVoiceBaseUrl,
	uploadLocalVoiceReference,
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

	it("detects VoxCPM2 health payload { status: 'idle', ready: true, busy: false } as ttsReady: true", async () => {
		const status = await probeLocalVoiceEngine({
			voiceBaseUrl: "http://127.0.0.1:22620",
			fetchImpl: (async () =>
				new Response(JSON.stringify({ status: "idle", ready: true, busy: false }), {
					status: 200,
					headers: { "Content-Type": "application/json" },
				})) as unknown as typeof fetch,
		});
		expect(status).toEqual({
			reachable: true,
			ttsReady: true,
			url: "http://127.0.0.1:22620",
		});
	});

	it("auto-probes :22620 first when unset, falls back to :8910 when :22620 is unreachable, and reports :22620 if all fail", async () => {
		expect(DEFAULT_LOCAL_VOICE_CANDIDATE_URLS).toEqual([
			"http://127.0.0.1:22620",
			"http://127.0.0.1:8910",
		]);
		const prevEnv = process.env.NAIA_LOCAL_VOICE_URL;
		delete process.env.NAIA_LOCAL_VOICE_URL;
		try {
			const seenHealthy22620: string[] = [];
			const status22620 = await probeLocalVoiceEngine({
				fetchImpl: (async (input: RequestInfo | URL) => {
					const u = String(input);
					seenHealthy22620.push(u);
					if (u === "http://127.0.0.1:22620/health") {
						return new Response(JSON.stringify({ status: "idle", ready: true, busy: false }), {
							status: 200,
							headers: { "Content-Type": "application/json" },
						});
					}
					throw new Error("ECONNREFUSED");
				}) as unknown as typeof fetch,
			});
			expect(status22620).toEqual({
				reachable: true,
				ttsReady: true,
				url: "http://127.0.0.1:22620",
			});
			expect(seenHealthy22620).toEqual(["http://127.0.0.1:22620/health"]);

			const seenFallback8910: string[] = [];
			const status8910 = await probeLocalVoiceEngine({
				fetchImpl: (async (input: RequestInfo | URL) => {
					const u = String(input);
					seenFallback8910.push(u);
					if (u === "http://127.0.0.1:8910/health") {
						return new Response(JSON.stringify({ ok: true, tts_ready: true }), {
							status: 200,
							headers: { "Content-Type": "application/json" },
						});
					}
					throw new Error("ECONNREFUSED");
				}) as unknown as typeof fetch,
			});
			expect(status8910).toEqual({
				reachable: true,
				ttsReady: true,
				url: "http://127.0.0.1:8910",
			});
			expect(seenFallback8910).toEqual([
				"http://127.0.0.1:22620/health",
				"http://127.0.0.1:8910/health",
			]);

			const statusAllDown = await probeLocalVoiceEngine({
				fetchImpl: (async () => {
					throw new Error("ECONNREFUSED");
				}) as unknown as typeof fetch,
			});
			expect(statusAllDown).toMatchObject({
				reachable: false,
				ttsReady: false,
				url: "http://127.0.0.1:22620",
			});
		} finally {
			if (prevEnv === undefined) delete process.env.NAIA_LOCAL_VOICE_URL;
			else process.env.NAIA_LOCAL_VOICE_URL = prevEnv;
		}
	});

	it("probes ONLY explicit voiceBaseUrl without fallback hopping and still enforces SSRF guard", async () => {
		const seen: string[] = [];
		const explicitDown = await probeLocalVoiceEngine({
			voiceBaseUrl: "http://127.0.0.1:22620",
			fetchImpl: (async (input: RequestInfo | URL) => {
				const u = String(input);
				seen.push(u);
				if (u === "http://127.0.0.1:8910/health") {
					return new Response(JSON.stringify({ ok: true }), { status: 200 });
				}
				throw new Error("ECONNREFUSED");
			}) as unknown as typeof fetch,
		});
		expect(explicitDown.reachable).toBe(false);
		expect(explicitDown.url).toBe("http://127.0.0.1:22620");
		expect(seen).toEqual(["http://127.0.0.1:22620/health"]);

		const ssrfFetch = vi.fn();
		const ssrfBlocked = await probeLocalVoiceEngine({
			voiceBaseUrl: "http://169.254.169.254:22620",
			fetchImpl: ssrfFetch as unknown as typeof fetch,
		});
		expect(ssrfBlocked.reachable).toBe(false);
		expect(ssrfBlocked.ttsReady).toBe(false);
		expect(ssrfBlocked.error).toBe("local_voice_non_loopback_forbidden");
		expect(ssrfFetch).not.toHaveBeenCalled();
	});

	it("auto-targets reachable :22620 in relayLocalVoiceSpeech and relays WAV bytes cleanly", async () => {
		const prevEnv = process.env.NAIA_LOCAL_VOICE_URL;
		delete process.env.NAIA_LOCAL_VOICE_URL;
		const wavBytes = Buffer.from("RIFFauto22620wav");
		const seenUrls: string[] = [];
		try {
			const result = await relayLocalVoiceSpeech(
				{
					input: "자동 포트 탐색 테스트",
					model: "voxcpm2",
					refAudioBase64: "UklGRg==",
					referenceSha256: "abc123sha",
				},
				{
					fetchImpl: (async (input: RequestInfo | URL, init?: RequestInit) => {
						const u = String(input);
						seenUrls.push(u);
						if (u === "http://127.0.0.1:22620/health") {
							return new Response(JSON.stringify({ status: "idle", ready: true, busy: false }), {
								status: 200,
								headers: { "Content-Type": "application/json" },
							});
						}
						if (u === "http://127.0.0.1:22620/v1/audio/speech") {
							const payload = JSON.parse(String(init?.body)) as Record<string, unknown>;
							expect(payload.ref_audio_base64).toBe("UklGRg==");
							expect(payload.reference_audio_base64).toBe("UklGRg==");
							expect(payload.reference_sha256).toBe("abc123sha");
							return new Response(wavBytes, {
								status: 200,
								headers: { "Content-Type": "audio/wav" },
							});
						}
						return new Response("not found", { status: 404 });
					}) as unknown as typeof fetch,
				},
			);
			expect(result.ok).toBe(true);
			expect(result.status).toBe(200);
			expect(result.contentType).toContain("audio/wav");
			expect(result.audioBytes?.toString()).toBe("RIFFauto22620wav");
			expect(seenUrls).toEqual([
				"http://127.0.0.1:22620/health",
				"http://127.0.0.1:22620/voice",
				"http://127.0.0.1:22620/v1/audio/speech",
			]);
		} finally {
			if (prevEnv === undefined) delete process.env.NAIA_LOCAL_VOICE_URL;
			else process.env.NAIA_LOCAL_VOICE_URL = prevEnv;
		}
	});

	it("accepts both reference_audio_base64 (with reference_sha256) and ref_audio_base64 on POST /v1/voice/speech and forwards both", async () => {
		const stateDir = await fs.mkdtemp(path.join(os.tmpdir(), "naia-bridge-ref-audio-"));
		const prevEnv = process.env.NAIA_LOCAL_VOICE_URL;
		delete process.env.NAIA_LOCAL_VOICE_URL;
		const forwardedPayloads: Array<Record<string, unknown>> = [];
		const wavBytes = Buffer.from("RIFFrefaudiowav");
		const mockVoiceFetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
			const u = String(input);
			if (u === "http://127.0.0.1:22620/health") {
				return new Response(JSON.stringify({ status: "idle", ready: true, busy: false }), {
					status: 200,
					headers: { "Content-Type": "application/json" },
				});
			}
			if (u === "http://127.0.0.1:22620/v1/audio/speech") {
				forwardedPayloads.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
				return new Response(wavBytes, {
					status: 200,
					headers: { "Content-Type": "audio/wav" },
				});
			}
			throw new Error("ECONNREFUSED");
		}) as unknown as typeof fetch;

		let handle: BridgeServerHandle | undefined;
		try {
			handle = await createBridgeServer({
				host: "127.0.0.1",
				port: 0,
				stateDir,
				nvidiaSmiRunner: async () => "",
				localVoiceFetchImpl: mockVoiceFetch,
			});

			const pairRes = await fetch(`http://127.0.0.1:${handle.port}/v1/pair/exchange`, {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ code: handle.pairingCode }),
			});
			const { token } = (await pairRes.json()) as { token: string };

			const res1 = await fetch(`http://127.0.0.1:${handle.port}/v1/voice/speech`, {
				method: "POST",
				headers: {
					Authorization: `Bearer ${token}`,
					"Content-Type": "application/json",
				},
				body: JSON.stringify({
					input: "첫 번째 참조 음성 테스트",
					reference_audio_base64: "REF_ONE_B64",
					reference_sha256: "sha256-first",
				}),
			});
			expect(res1.status).toBe(200);
			expect(Buffer.from(await res1.arrayBuffer()).toString()).toBe("RIFFrefaudiowav");

			const res2 = await fetch(`http://127.0.0.1:${handle.port}/v1/voice/speech`, {
				method: "POST",
				headers: {
					Authorization: `Bearer ${token}`,
					"Content-Type": "application/json",
				},
				body: JSON.stringify({
					input: "두 번째 참조 음성 테스트",
					ref_audio_base64: "REF_TWO_B64",
				}),
			});
			expect(res2.status).toBe(200);
			expect(Buffer.from(await res2.arrayBuffer()).toString()).toBe("RIFFrefaudiowav");

			expect(forwardedPayloads).toHaveLength(2);
			expect(forwardedPayloads[0]).toMatchObject({
				input: "첫 번째 참조 음성 테스트",
				ref_audio_base64: "REF_ONE_B64",
				reference_audio_base64: "REF_ONE_B64",
				reference_sha256: "sha256-first",
			});
			expect(forwardedPayloads[1]).toMatchObject({
				input: "두 번째 참조 음성 테스트",
				ref_audio_base64: "REF_TWO_B64",
				reference_audio_base64: "REF_TWO_B64",
			});
			expect(forwardedPayloads[1]).not.toHaveProperty("reference_sha256");
		} finally {
			if (handle) await handle.close();
			if (prevEnv === undefined) delete process.env.NAIA_LOCAL_VOICE_URL;
			else process.env.NAIA_LOCAL_VOICE_URL = prevEnv;
			await fs.rm(stateDir, { recursive: true, force: true });
		}
	});

	it("attaches loopback-only Authorization Bearer token from localVoiceToken and NAIA_LOCAL_VOICE_TOKEN and resolves 401 local_access_denied", async () => {
		const prevToken = process.env.NAIA_LOCAL_VOICE_TOKEN;
		delete process.env.NAIA_LOCAL_VOICE_TOKEN;
		const expectedToken = "voxcpm2-launch-secret-123";
		const wavBytes = Buffer.from("RIFFauthedwav");
		const seenAuthHeaders: Array<{ url: string; method: string; auth: string | undefined }> = [];

		const gatedFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
			const u = String(input);
			const method = init?.method ?? "GET";
			const headers = (init?.headers ?? {}) as Record<string, string>;
			const auth = headers.Authorization ?? headers.authorization;
			seenAuthHeaders.push({ url: u, method, auth });
			if (auth !== `Bearer ${expectedToken}`) {
				return new Response(JSON.stringify({ error: "local_access_denied" }), {
					status: 401,
					headers: { "Content-Type": "application/json" },
				});
			}
			if (u.endsWith("/health")) {
				return new Response(JSON.stringify({ status: "idle", ready: true }), {
					status: 200,
					headers: { "Content-Type": "application/json" },
				});
			}
			if (u.endsWith("/voice") && method === "PUT") {
				return new Response(JSON.stringify({ ok: true }), {
					status: 200,
					headers: { "Content-Type": "application/json" },
				});
			}
			if (u.endsWith("/v1/audio/speech") && method === "POST") {
				return new Response(wavBytes, {
					status: 200,
					headers: { "Content-Type": "audio/wav" },
				});
			}
			return new Response("not found", { status: 404 });
		}) as unknown as typeof fetch;

		try {
			// Without token -> 401 local_access_denied
			const unauthed = await relayLocalVoiceSpeech(
				{ input: "토큰 없음 테스트" },
				{ voiceBaseUrl: "http://127.0.0.1:22620", fetchImpl: gatedFetch },
			);
			expect(unauthed.ok).toBe(false);
			expect(unauthed.status).toBe(401);
			expect(unauthed.error).toContain("local_access_denied");

			// With explicit localVoiceToken -> /health, PUT /voice, POST /v1/audio/speech all succeed
			seenAuthHeaders.length = 0;
			const probed = await probeLocalVoiceEngine({
				voiceBaseUrl: "http://127.0.0.1:22620",
				localVoiceToken: `  ${expectedToken}  `,
				fetchImpl: gatedFetch,
			});
			expect(probed).toEqual({
				reachable: true,
				ttsReady: true,
				url: "http://127.0.0.1:22620",
			});

			const authed = await relayLocalVoiceSpeech(
				{ input: "토큰 인증 테스트", refAudioBase64: "UklGRg==" },
				{
					voiceBaseUrl: "http://127.0.0.1:22620",
					localVoiceToken: expectedToken,
					fetchImpl: gatedFetch,
				},
			);
			expect(authed.ok).toBe(true);
			expect(authed.status).toBe(200);
			expect(authed.audioBytes?.toString()).toBe("RIFFauthedwav");
			expect(seenAuthHeaders).toEqual([
				{ url: "http://127.0.0.1:22620/health", method: "GET", auth: `Bearer ${expectedToken}` },
				{ url: "http://127.0.0.1:22620/voice", method: "PUT", auth: `Bearer ${expectedToken}` },
				{ url: "http://127.0.0.1:22620/v1/audio/speech", method: "POST", auth: `Bearer ${expectedToken}` },
			]);

			// Via NAIA_LOCAL_VOICE_TOKEN env var
			seenAuthHeaders.length = 0;
			process.env.NAIA_LOCAL_VOICE_TOKEN = ` ${expectedToken} `;
			const envAuthed = await relayLocalVoiceSpeech(
				{ input: "환경변수 토큰 테스트" },
				{ voiceBaseUrl: "http://127.0.0.1:22620", fetchImpl: gatedFetch },
			);
			expect(envAuthed.ok).toBe(true);
			expect(envAuthed.status).toBe(200);
			expect(seenAuthHeaders).toEqual([
				{ url: "http://127.0.0.1:22620/v1/audio/speech", method: "POST", auth: `Bearer ${expectedToken}` },
			]);
		} finally {
			if (prevToken === undefined) delete process.env.NAIA_LOCAL_VOICE_TOKEN;
			else process.env.NAIA_LOCAL_VOICE_TOKEN = prevToken;
		}
	});

	it("NEVER sends localVoiceToken or NAIA_LOCAL_VOICE_TOKEN to non-loopback LAN voice URLs (credential exfiltration guard)", async () => {
		const prevToken = process.env.NAIA_LOCAL_VOICE_TOKEN;
		process.env.NAIA_LOCAL_VOICE_TOKEN = "env-super-secret-token";
		const observedRequests: Array<{ url: string; method: string; headers: Record<string, string> }> = [];

		expect(isLoopbackVoiceUrl("http://127.0.0.1:22620")).toBe(true);
		expect(isLoopbackVoiceUrl("http://localhost:22620")).toBe(true);
		expect(isLoopbackVoiceUrl("http://[::1]:22620")).toBe(true);
		expect(isLoopbackVoiceUrl("http://192.168.1.50:22620")).toBe(false);
		expect(isLoopbackVoiceUrl("http://127.0.0.1.evil.test:22620")).toBe(false);
		expect(buildLoopbackVoiceAuthHeaders("http://192.168.1.50:22620", "explicit-secret")).toEqual({});
		expect(buildLoopbackVoiceAuthHeaders("http://127.0.0.1:22620", "explicit-secret")).toEqual({
			Authorization: "Bearer explicit-secret",
		});

		const lanFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
			const u = String(input);
			const method = init?.method ?? "GET";
			const headers = { ...((init?.headers ?? {}) as Record<string, string>) };
			observedRequests.push({ url: u, method, headers });
			if (u.endsWith("/health")) {
				return new Response(JSON.stringify({ ok: true, ready: true }), {
					status: 200,
					headers: { "Content-Type": "application/json" },
				});
			}
			if (u.endsWith("/voice")) {
				return new Response(JSON.stringify({ ok: true }), {
					status: 200,
					headers: { "Content-Type": "application/json" },
				});
			}
			return new Response(Buffer.from("RIFFlanwav"), {
				status: 200,
				headers: { "Content-Type": "audio/wav" },
			});
		}) as unknown as typeof fetch;

		try {
			const probe = await probeLocalVoiceEngine({
				voiceBaseUrl: "http://192.168.1.50:22620",
				allowLanVoice: true,
				localVoiceToken: "explicit-secret-token",
				fetchImpl: lanFetch,
			});
			expect(probe.reachable).toBe(true);
			expect(probe.ttsReady).toBe(true);

			const upload = await uploadLocalVoiceReference("UklGRg==", {
				voiceBaseUrl: "http://192.168.1.50:22620",
				allowLanVoice: true,
				localVoiceToken: "explicit-secret-token",
				fetchImpl: lanFetch,
			});
			expect(upload.ok).toBe(true);

			const relay = await relayLocalVoiceSpeech(
				{ input: "LAN 요청 테스트", refAudioBase64: "UklGRg==" },
				{
					voiceBaseUrl: "http://192.168.1.50:22620",
					allowLanVoice: true,
					localVoiceToken: "explicit-secret-token",
					fetchImpl: lanFetch,
				},
			);
			expect(relay.ok).toBe(true);

			expect(observedRequests).toHaveLength(4);
			for (const req of observedRequests) {
				const headerKeys = Object.keys(req.headers).map((k) => k.toLowerCase());
				expect(headerKeys).not.toContain("authorization");
			}
		} finally {
			if (prevToken === undefined) delete process.env.NAIA_LOCAL_VOICE_TOKEN;
			else process.env.NAIA_LOCAL_VOICE_TOKEN = prevToken;
		}
	});

	it("uploads PUT /voice then sets voice=naia-current in relayLocalVoiceSpeech, and handles 404/405 fallback, 3xx redirect, and 400/401/403 fail-fast", async () => {
		const wavBytes = Buffer.from("RIFFputvoicewav");

		// Case 1: PUT /voice returns 200 -> voice becomes naia-current for empty/default/naia-default/naia-current, preserved for custom voice
		const calls200: Array<{ url: string; method: string; body: Record<string, unknown> }> = [];
		const fetch200 = (async (input: RequestInfo | URL, init?: RequestInit) => {
			const u = String(input);
			const method = init?.method ?? "GET";
			calls200.push({ url: u, method, body: JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown> });
			if (u.endsWith("/voice") && method === "PUT") {
				return new Response(JSON.stringify({ ok: true }), { status: 200 });
			}
			if (u.endsWith("/v1/audio/speech") && method === "POST") {
				return new Response(wavBytes, { status: 200, headers: { "Content-Type": "audio/wav" } });
			}
			return new Response("not found", { status: 404 });
		}) as unknown as typeof fetch;

		const resDefault = await relayLocalVoiceSpeech(
			{
				input: "참조 음성 업로드 테스트",
				voice: "naia-default",
				refAudioBase64: "REF_WAV_B64",
				referenceSha256: "sha-ref-1",
			},
			{ voiceBaseUrl: "http://127.0.0.1:22620", fetchImpl: fetch200 },
		);
		expect(resDefault.ok).toBe(true);
		expect(calls200).toHaveLength(2);
		expect(calls200[0]).toEqual({
			url: "http://127.0.0.1:22620/voice",
			method: "PUT",
			body: { audio_base64: "REF_WAV_B64" },
		});
		expect(calls200[1].url).toBe("http://127.0.0.1:22620/v1/audio/speech");
		expect(calls200[1].body).toMatchObject({
			voice: "naia-current",
			ref_audio_base64: "REF_WAV_B64",
			reference_audio_base64: "REF_WAV_B64",
			reference_sha256: "sha-ref-1",
		});

		// Non-default custom voice is preserved even when PUT /voice succeeds
		calls200.length = 0;
		const resCustom = await relayLocalVoiceSpeech(
			{ input: "커스텀 보이스", voice: "narrator-jp", refAudioBase64: "REF_WAV_B64" },
			{ voiceBaseUrl: "http://127.0.0.1:22620", fetchImpl: fetch200 },
		);
		expect(resCustom.ok).toBe(true);
		expect(calls200[1].body.voice).toBe("narrator-jp");

		// Case 2: PUT /voice returns 404 or 405 -> falls back cleanly to inline POST /v1/audio/speech
		for (const fallbackStatus of [404, 405] as const) {
			const fallbackBodies: Array<Record<string, unknown>> = [];
			const resFallback = await relayLocalVoiceSpeech(
				{ input: "폴백 테스트", refAudioBase64: "INLINE_REF_B64" },
				{
					voiceBaseUrl: "http://127.0.0.1:8910",
					fetchImpl: (async (input: RequestInfo | URL, init?: RequestInit) => {
						const u = String(input);
						if (u.endsWith("/voice")) {
							return new Response("not supported", { status: fallbackStatus });
						}
						if (u.endsWith("/v1/audio/speech")) {
							fallbackBodies.push(JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>);
							return new Response(wavBytes, { status: 200, headers: { "Content-Type": "audio/wav" } });
						}
						return new Response("not found", { status: 404 });
					}) as unknown as typeof fetch,
				},
			);
			expect(resFallback.ok).toBe(true);
			expect(fallbackBodies).toHaveLength(1);
			expect(fallbackBodies[0]).toMatchObject({
				voice: "default",
				ref_audio_base64: "INLINE_REF_B64",
				reference_audio_base64: "INLINE_REF_B64",
			});
		}

		// Case 3: PUT /voice returns 3xx redirect -> fail closed (403 local_voice_redirect_blocked), never POSTs
		const speechCalledOnRedirect = vi.fn();
		const resRedirect = await relayLocalVoiceSpeech(
			{ input: "리다이렉트 차단", refAudioBase64: "REF_WAV_B64" },
			{
				voiceBaseUrl: "http://127.0.0.1:22620",
				fetchImpl: (async (input: RequestInfo | URL) => {
					const u = String(input);
					if (u.endsWith("/voice")) {
						return new Response(null, {
							status: 302,
							headers: { Location: "http://evil.example/steal" },
						});
					}
					speechCalledOnRedirect();
					return new Response(wavBytes, { status: 200 });
				}) as unknown as typeof fetch,
			},
		);
		expect(resRedirect.ok).toBe(false);
		expect(resRedirect.status).toBe(403);
		expect(resRedirect.error).toBe("local_voice_redirect_blocked");
		expect(speechCalledOnRedirect).not.toHaveBeenCalled();

		// Case 4: PUT /voice returns 400 / 401 / 403 -> fail fast with exact status & error detail, never POSTs
		for (const [status, errBody] of [
			[400, '{"error":"invalid_wav"}'],
			[401, '{"error":"local_access_denied"}'],
			[403, '{"error":"forbidden_voice"}'],
		] as const) {
			const speechCalled = vi.fn();
			const resFailFast = await relayLocalVoiceSpeech(
				{ input: "실패 즉시 반환", refAudioBase64: "REF_WAV_B64" },
				{
					voiceBaseUrl: "http://127.0.0.1:22620",
					fetchImpl: (async (input: RequestInfo | URL) => {
						const u = String(input);
						if (u.endsWith("/voice")) {
							return new Response(errBody, { status });
						}
						speechCalled();
						return new Response(wavBytes, { status: 200 });
					}) as unknown as typeof fetch,
				},
			);
			expect(resFailFast.ok).toBe(false);
			expect(resFailFast.status).toBe(status);
			expect(resFailFast.error).toBe(errBody);
			expect(speechCalled).not.toHaveBeenCalled();
		}
	});

	it("exposes PUT /v1/voice/reference requiring pairing auth, proxies to local PUT /voice with loopback token, and never leaks localVoiceToken", async () => {
		const stateDir = await fs.mkdtemp(path.join(os.tmpdir(), "naia-bridge-voice-ref-"));
		const voiceSecret = "super-secret-local-voice-token-999";
		const controlToken = "ctrl-token-for-status-leak-check";
		const upstreamPutCalls: Array<{ url: string; auth: string | undefined; body: Record<string, unknown> }> = [];
		let forceUpstreamStatus: number | null = null;

		const mockVoiceFetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
			const u = String(input);
			const method = init?.method ?? "GET";
			const headers = (init?.headers ?? {}) as Record<string, string>;
			const auth = headers.Authorization ?? headers.authorization;
			if (u.endsWith("/health")) {
				if (auth !== `Bearer ${voiceSecret}`) {
					return new Response(JSON.stringify({ error: "local_access_denied" }), { status: 401 });
				}
				return new Response(JSON.stringify({ status: "idle", ready: true }), {
					status: 200,
					headers: { "Content-Type": "application/json" },
				});
			}
			if (u.endsWith("/voice") && method === "PUT") {
				upstreamPutCalls.push({
					url: u,
					auth,
					body: JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>,
				});
				if (forceUpstreamStatus !== null) {
					return new Response(JSON.stringify({ error: "local_access_denied" }), {
						status: forceUpstreamStatus,
						headers: { "Content-Type": "application/json" },
					});
				}
				if (auth !== `Bearer ${voiceSecret}`) {
					return new Response(JSON.stringify({ error: "local_access_denied" }), { status: 401 });
				}
				return new Response(JSON.stringify({ ok: true }), {
					status: 200,
					headers: { "Content-Type": "application/json" },
				});
			}
			return new Response("not found", { status: 404 });
		}) as unknown as typeof fetch;

		let handle: BridgeServerHandle | undefined;
		try {
			handle = await createBridgeServer({
				host: "127.0.0.1",
				port: 0,
				stateDir,
				controlToken,
				nvidiaSmiRunner: async () => "",
				localVoiceBaseUrl: "http://127.0.0.1:22620",
				localVoiceToken: voiceSecret,
				localVoiceFetchImpl: mockVoiceFetch,
			});

			// Unauthenticated PUT /v1/voice/reference -> 401
			const unauthed = await fetch(`http://127.0.0.1:${handle.port}/v1/voice/reference`, {
				method: "PUT",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ audio_base64: "UklGRg==" }),
			});
			expect(unauthed.status).toBe(401);

			const pairRes = await fetch(`http://127.0.0.1:${handle.port}/v1/pair/exchange`, {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ code: handle.pairingCode }),
			});
			const { token } = (await pairRes.json()) as { token: string };

			// Valid audio_base64 -> 200 { ok: true, voice: "naia-current" }
			const putOk = await fetch(`http://127.0.0.1:${handle.port}/v1/voice/reference`, {
				method: "PUT",
				headers: {
					Authorization: `Bearer ${token}`,
					"Content-Type": "application/json",
				},
				body: JSON.stringify({ audio_base64: "UklGRk1PQ0s=" }),
			});
			expect(putOk.status).toBe(200);
			expect(await putOk.json()).toEqual({ ok: true, voice: "naia-current" });

			// Also accepts reference_audio_base64 alias
			const putAlias = await fetch(`http://127.0.0.1:${handle.port}/v1/voice/reference`, {
				method: "PUT",
				headers: {
					Authorization: `Bearer ${token}`,
					"Content-Type": "application/json",
				},
				body: JSON.stringify({ reference_audio_base64: "QUxJQVNfV0FW" }),
			});
			expect(putAlias.status).toBe(200);
			expect(await putAlias.json()).toEqual({ ok: true, voice: "naia-current" });

			expect(upstreamPutCalls).toEqual([
				{
					url: "http://127.0.0.1:22620/voice",
					auth: `Bearer ${voiceSecret}`,
					body: { audio_base64: "UklGRk1PQ0s=" },
				},
				{
					url: "http://127.0.0.1:22620/voice",
					auth: `Bearer ${voiceSecret}`,
					body: { audio_base64: "QUxJQVNfV0FW" },
				},
			]);

			// Empty payload -> 400
			const putEmpty = await fetch(`http://127.0.0.1:${handle.port}/v1/voice/reference`, {
				method: "PUT",
				headers: {
					Authorization: `Bearer ${token}`,
					"Content-Type": "application/json",
				},
				body: JSON.stringify({ audio_base64: "   " }),
			});
			expect(putEmpty.status).toBe(400);

			// Upstream 401 failure propagates status cleanly without leaking token
			forceUpstreamStatus = 401;
			const putUpstream401 = await fetch(`http://127.0.0.1:${handle.port}/v1/voice/reference`, {
				method: "PUT",
				headers: {
					Authorization: `Bearer ${token}`,
					"Content-Type": "application/json",
				},
				body: JSON.stringify({ audio_base64: "UklGRg==" }),
			});
			expect(putUpstream401.status).toBe(401);
			const errText = await putUpstream401.text();
			expect(errText).not.toContain(voiceSecret);
			forceUpstreamStatus = null;

			// Security boundary: /v1/hardware and /v1/control/status NEVER leak localVoiceToken
			const hwRes = await fetch(`http://127.0.0.1:${handle.port}/v1/hardware`, {
				headers: { Authorization: `Bearer ${token}` },
			});
			expect(hwRes.status).toBe(200);
			const hwText = await hwRes.text();
			expect(hwText).not.toContain(voiceSecret);
			expect(JSON.parse(hwText).voiceEngine.ttsReady).toBe(true);

			const ctrlRes = await fetch(`http://127.0.0.1:${handle.port}/v1/control/status`, {
				headers: { "X-Naia-Control-Token": controlToken },
			});
			expect(ctrlRes.status).toBe(200);
			const ctrlText = await ctrlRes.text();
			expect(ctrlText).not.toContain(voiceSecret);

			// voiceEnabled: false -> 503 voice_disabled
			handle.updateRuntimeConfig({ voiceEnabled: false });
			const putDisabled = await fetch(`http://127.0.0.1:${handle.port}/v1/voice/reference`, {
				method: "PUT",
				headers: {
					Authorization: `Bearer ${token}`,
					"Content-Type": "application/json",
				},
				body: JSON.stringify({ audio_base64: "UklGRg==" }),
			});
			expect(putDisabled.status).toBe(503);
			expect(await putDisabled.json()).toEqual({ error: "voice_disabled" });
		} finally {
			if (handle) await handle.close();
			await fs.rm(stateDir, { recursive: true, force: true });
		}
	});
});
