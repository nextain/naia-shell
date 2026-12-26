// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { loadConfig, saveConfig, type AppConfig } from "../../config";
import { clearCachedLabCredits, primeLabCredits } from "../../lab-balance";
import * as localBridgeClient from "../../web-runtime/local-bridge-client";
import {
	clearLocalBridgeToken,
	saveLocalBridgeConfig,
	setLocalBridgeToken,
} from "../../web-runtime/local-bridge-client";
import { setWebAssetsModeForTests } from "../../web-runtime/web-assets";
import { getTtsProviderMeta } from "../registry";
import { resolveEffectiveTtsProvider } from "../resolve-web-tts-provider";
import {
	type SentenceTtsPipelineDeps,
	createSentenceTtsPipeline,
} from "../sentence-pipeline";
import { synthesizeTts } from "../synthesize";

describe("B-P1-2 naia-local-bridge TTS provider, config preservation, and self-fallback loop prevention", () => {
	beforeEach(() => {
		localStorage.clear();
		sessionStorage.clear();
		clearCachedLabCredits();
		clearLocalBridgeToken();
		setWebAssetsModeForTests(null);
	});

	afterEach(() => {
		vi.restoreAllMocks();
		vi.unstubAllEnvs();
		clearCachedLabCredits();
		clearLocalBridgeToken();
		setWebAssetsModeForTests(null);
		localStorage.clear();
		sessionStorage.clear();
	});

	it("registers naia-local-bridge in TTS provider registry as free, non-client-side, and keyless", () => {
		const meta = getTtsProviderMeta("naia-local-bridge");
		expect(meta).toBeDefined();
		expect(meta?.id).toBe("naia-local-bridge");
		expect(meta?.isFree).toBe(true);
		expect(meta?.isClientSide).toBe(false);
		expect(meta?.requiresApiKey).toBe(false);
	});

	it("preserves ttsProvider='naia-local-bridge' in loadConfig() during web mode", () => {
		setWebAssetsModeForTests(true);
		vi.stubEnv("VITE_NAIA_KIOSK_DEMO", "0");
		const cfg: AppConfig = {
			provider: "nextain",
			model: "gpt-6.1-terra",
			apiKey: "",
			ttsProvider: "naia-local-bridge",
		};
		saveConfig(cfg);
		const loaded = loadConfig();
		expect(loaded?.ttsProvider).toBe("naia-local-bridge");
	});

	it("prioritizes naia-local-bridge when paired with useLocalBridgeVoice, and breaks self-fallback loops with ignoreBridge", () => {
		saveLocalBridgeConfig({
			baseUrl: "http://127.0.0.1:3940",
			adapter: "agy",
			persistToken: false,
			useLocalBridgeVoice: true,
		});
		setLocalBridgeToken("tok-bridge-voice-1");

		// Web mode: logged out + 0 credits still resolves to naia-local-bridge
		setWebAssetsModeForTests(true);
		vi.stubEnv("VITE_NAIA_KIOSK_DEMO", "0");
		expect(resolveEffectiveTtsProvider({ ttsProvider: undefined }, undefined)).toBe(
			"naia-local-bridge",
		);

		// Self-fallback loop prevention: ignoreBridge=true NEVER returns naia-local-bridge
		// Web mode logged out -> browser
		expect(
			resolveEffectiveTtsProvider(
				{ ttsProvider: "naia-local-bridge" },
				undefined,
				{ ignoreBridge: true },
			),
		).toBe("browser");

		// Web mode logged in with credits -> nextain
		primeLabCredits(5);
		expect(
			resolveEffectiveTtsProvider(
				{ ttsProvider: "naia-local-bridge" },
				"gw-live-authenticated-session-token",
				{ ignoreBridge: true },
			),
		).toBe("nextain");

		// Desktop mode: resolves to naia-local-bridge when paired, falls back to edge when ignoreBridge=true
		setWebAssetsModeForTests(false);
		expect(resolveEffectiveTtsProvider({ ttsProvider: undefined }, undefined)).toBe(
			"naia-local-bridge",
		);
		expect(
			resolveEffectiveTtsProvider(
				{ ttsProvider: "naia-local-bridge" },
				undefined,
				{ ignoreBridge: true },
			),
		).toBe("edge");

		// Desktop mode without bridge token: strips naia-local-bridge to edge instead of looping
		clearLocalBridgeToken();
		expect(
			resolveEffectiveTtsProvider({ ttsProvider: "naia-local-bridge" }, undefined),
		).toBe("edge");
	});

	it("synthesizes via POST /v1/voice/speech when provider is naia-local-bridge without naiaKey or web mode", async () => {
		setWebAssetsModeForTests(false);
		saveLocalBridgeConfig({
			baseUrl: "http://127.0.0.1:3940",
			adapter: "agy",
			persistToken: false,
			useLocalBridgeVoice: true,
			voiceGpuIndex: 1,
		});
		setLocalBridgeToken("tok-bridge-voice-2");

		const wavBytes = new Uint8Array([0x52, 0x49, 0x46, 0x46, 0x24, 0x00, 0x00, 0x00]); // "RIFF..."
		const wavBlob = new Blob([wavBytes], { type: "audio/wav" });
		const spy = vi
			.spyOn(localBridgeClient, "synthesizeViaLocalBridgeVoice")
			.mockResolvedValue(wavBlob);

		const result = await synthesizeTts({
			text: "안녕하세요 브릿지 음성입니다",
			voice: "default",
			provider: "naia-local-bridge",
		});

		expect(spy).toHaveBeenCalledTimes(1);
		expect(spy).toHaveBeenCalledWith(
			expect.objectContaining({
				input: "안녕하세요 브릿지 음성입니다",
				voice: "default",
				gpuIndex: 1,
			}),
		);
		expect(result.audioBase64.startsWith("UklGR")).toBe(true);
	});

	it("does not re-enter local bridge voice inside synthNextain when skipBridgeVoice is true", async () => {
		setWebAssetsModeForTests(true);
		vi.stubEnv("VITE_NAIA_KIOSK_DEMO", "0");
		saveLocalBridgeConfig({
			baseUrl: "http://127.0.0.1:3940",
			adapter: "agy",
			persistToken: false,
			useLocalBridgeVoice: true,
		});
		setLocalBridgeToken("tok-bridge-voice-3");

		const bridgeSpy = vi
			.spyOn(localBridgeClient, "synthesizeViaLocalBridgeVoice")
			.mockRejectedValue(new Error("bridge voice down"));

		const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue(
			new Response(new Uint8Array([0x49, 0x44, 0x33]), {
				status: 200,
				headers: { "Content-Type": "audio/mpeg" },
			}),
		);

		const res = await synthesizeTts({
			text: "fallback to cloud",
			provider: "nextain",
			naiaKey: "gw-live-authenticated-session-token",
			gatewayUrl: "https://api.naia.land",
			skipBridgeVoice: true,
		});

		expect(bridgeSpy).not.toHaveBeenCalled();
		expect(fetchSpy).toHaveBeenCalledTimes(1);
		expect(res.audioBase64.length).toBeGreaterThan(0);
	});

	it("sentence-pipeline falls back from failed naia-local-bridge to nextain (skipBridgeVoice) or browser without self-loop", async () => {
		setWebAssetsModeForTests(true);
		vi.stubEnv("VITE_NAIA_KIOSK_DEMO", "0");
		saveLocalBridgeConfig({
			baseUrl: "http://127.0.0.1:3940",
			adapter: "agy",
			persistToken: false,
			useLocalBridgeVoice: true,
		});
		setLocalBridgeToken("tok-bridge-pipe-1");
		primeLabCredits(5);

		const bridgeSpy = vi
			.spyOn(localBridgeClient, "synthesizeViaLocalBridgeVoice")
			.mockRejectedValue(new Error("bridge voice unavailable"));
		const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue(
			new Response(new Uint8Array([0x49, 0x44, 0x33, 0x04]), {
				status: 200,
				headers: { "Content-Type": "audio/mpeg" },
			}),
		);

		let reqIdx = 0;
		const queue = {
			nextSeq: 0,
			reserveSeq: vi.fn(() => queue.nextSeq++),
			enqueueOrdered: vi.fn(),
			skipOrdered: vi.fn(),
		};
		const deps: SentenceTtsPipelineDeps = {
			generateRequestId: () => `req-${reqIdx++}`,
			reserveReveal: vi.fn(() => vi.fn()),
			getRenderer: () => null,
			beginCascadeJob: vi.fn(() => vi.fn()),
			setOutputStage: vi.fn(),
			getQueue: () => queue,
			getVoiceConfig: () => ({
				ttsProvider: "naia-local-bridge",
				voice: "ko-KR-SunHi:DragonHDLatestNeural",
				naiaKey: "gw-live-authenticated-session-token",
				gatewayUrl: "https://api.naia.land",
			}),
			getScheduler: () => null,
			getBrowserTurnGeneration: () => 0,
			setSpeaking: vi.fn(),
			getLocalRefAudioB64: () => null,
			addCostEntry: vi.fn(),
			notifyLocalVoiceUnavailable: vi.fn(async () => {}),
		};

		const pipeline = createSentenceTtsPipeline(deps);
		pipeline.sendSentence("테스트 문장입니다.");
		await new Promise((r) => setTimeout(r, 30));

		// Bridge was attempted ONCE (no self-fallback loop), then fell back to cloud nextain
		expect(bridgeSpy).toHaveBeenCalledTimes(1);
		expect(fetchSpy).toHaveBeenCalledTimes(1);
		expect(queue.enqueueOrdered).toHaveBeenCalledTimes(1);
	});

	it("forwards localRefAudioBase64 and refAudioUrl from synthNaiaLocalBridge without touching :8910", async () => {
		setWebAssetsModeForTests(true);
		vi.stubEnv("VITE_NAIA_KIOSK_DEMO", "0");
		saveLocalBridgeConfig({
			baseUrl: "http://127.0.0.1:3940",
			adapter: "agy",
			persistToken: false,
			useLocalBridgeVoice: true,
			voiceGpuIndex: 0,
		});
		setLocalBridgeToken("tok-bridge-ref-1");

		const wavBytes = new Uint8Array([0x52, 0x49, 0x46, 0x46, 0x24, 0x00, 0x00, 0x00]);
		const wavBlob = new Blob([wavBytes], { type: "audio/wav" });
		const bridgeSpy = vi
			.spyOn(localBridgeClient, "synthesizeViaLocalBridgeVoice")
			.mockResolvedValue(wavBlob);
		const fetchSpy = vi.spyOn(globalThis, "fetch");

		// 1. Explicit localRefAudioBase64 is forwarded (and suppresses refAudioUrl)
		saveConfig({
			provider: "nextain",
			model: "gpt-6.1-terra",
			apiKey: "",
			ttsProvider: "naia-local-bridge",
			voiceRefUrl: "https://stnaiapub.example/ref-audio/cc0/cc0-ko-female-01.wav",
		});
		await synthesizeTts({
			text: "참조 음성 전달 테스트",
			voice: "naia-current",
			provider: "naia-local-bridge",
			localRefAudioBase64: "UklGRiQAAABXQVZF",
		});
		expect(bridgeSpy).toHaveBeenLastCalledWith(
			expect.objectContaining({
				input: "참조 음성 전달 테스트",
				voice: "naia-current",
				refAudioBase64: "UklGRiQAAABXQVZF",
			}),
		);
		expect(bridgeSpy.mock.calls.at(-1)?.[0]).not.toHaveProperty("refAudioUrl");

		// 2. Empty/absent localRefAudioBase64 omits refAudioBase64 and forwards valid HTTP(S) preset refAudioUrl
		await synthesizeTts({
			text: "프리셋 URL 전달 테스트",
			voice: "default",
			provider: "naia-local-bridge",
			localRefAudioBase64: "   ",
		});
		expect(bridgeSpy).toHaveBeenLastCalledWith(
			expect.objectContaining({
				input: "프리셋 URL 전달 테스트",
				refAudioUrl: "https://stnaiapub.example/ref-audio/cc0/cc0-ko-female-01.wav",
			}),
		);
		expect(bridgeSpy.mock.calls.at(-1)?.[0]).not.toHaveProperty("refAudioBase64");

		// 3. Zero :8910 loopback or cloud /v1/ref-audio fetches
		expect(fetchSpy).not.toHaveBeenCalled();
	});

	it("forwards localRefAudioBase64 in synthNextain inline bridge shortcut and sentence-pipeline", async () => {
		setWebAssetsModeForTests(true);
		vi.stubEnv("VITE_NAIA_KIOSK_DEMO", "0");
		saveLocalBridgeConfig({
			baseUrl: "http://127.0.0.1:3940",
			adapter: "agy",
			persistToken: false,
			useLocalBridgeVoice: true,
		});
		setLocalBridgeToken("tok-bridge-ref-2");

		const wavBytes = new Uint8Array([0x52, 0x49, 0x46, 0x46, 0x24, 0x00, 0x00, 0x00]);
		const wavBlob = new Blob([wavBytes], { type: "audio/wav" });
		const bridgeSpy = vi
			.spyOn(localBridgeClient, "synthesizeViaLocalBridgeVoice")
			.mockResolvedValue(wavBlob);
		const fetchSpy = vi.spyOn(globalThis, "fetch");

		// Direct synthNextain inline bridge shortcut
		await synthesizeTts({
			text: "인라인 브릿지 단축 경로",
			provider: "nextain",
			naiaKey: "gw-live-authenticated-session-token",
			gatewayUrl: "https://api.naia.land",
			localRefAudioBase64: "UklGRinlineRef==",
		});
		expect(bridgeSpy).toHaveBeenLastCalledWith(
			expect.objectContaining({
				input: "인라인 브릿지 단축 경로",
				refAudioBase64: "UklGRinlineRef==",
			}),
		);
		expect(fetchSpy).not.toHaveBeenCalled();

		// sentence-pipeline forwards getLocalRefAudioB64() for naia-local-bridge
		let reqIdx = 0;
		const queue = {
			nextSeq: 0,
			reserveSeq: vi.fn(() => queue.nextSeq++),
			enqueueOrdered: vi.fn(),
			skipOrdered: vi.fn(),
		};
		const pipeline = createSentenceTtsPipeline({
			generateRequestId: () => `req-ref-${reqIdx++}`,
			reserveReveal: vi.fn(() => vi.fn()),
			getRenderer: () => null,
			beginCascadeJob: vi.fn(() => vi.fn()),
			setOutputStage: vi.fn(),
			getQueue: () => queue,
			getVoiceConfig: () => ({
				ttsProvider: "naia-local-bridge",
				voice: "naia-current",
			}),
			getScheduler: () => null,
			getBrowserTurnGeneration: () => 0,
			setSpeaking: vi.fn(),
			getLocalRefAudioB64: () => "UklGRpipelineRef==",
			addCostEntry: vi.fn(),
			notifyLocalVoiceUnavailable: vi.fn(async () => {}),
		});

		pipeline.sendSentence("파이프라인 브릿지 클로닝 테스트.");
		await new Promise((r) => setTimeout(r, 30));

		expect(bridgeSpy).toHaveBeenLastCalledWith(
			expect.objectContaining({
				input: "파이프라인 브릿지 클로닝 테스트.",
				voice: "naia-current",
				refAudioBase64: "UklGRpipelineRef==",
			}),
		);
		expect(fetchSpy).not.toHaveBeenCalled();
	});
});
