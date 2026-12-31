// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { loadConfig, saveConfig, type AppConfig } from "../../config";
import { clearCachedLabCredits, primeLabCredits } from "../../lab-balance";
import * as localBridgeClient from "../../web-runtime/local-bridge-client";
import {
	LOCAL_BRIDGE_CONFIG_KEY,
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

	it("normalizes retired ttsProvider='naia-local-bridge' to 'pulip' in loadConfig() during web mode", () => {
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
		expect(loaded?.ttsProvider).toBe("pulip");
	});

	it("retires naia-local-bridge from resolveEffectiveTtsProvider even when paired with useLocalBridgeVoice", () => {
		saveLocalBridgeConfig({
			baseUrl: "http://127.0.0.1:3940",
			adapter: "agy",
			persistToken: false,
			useLocalBridgeVoice: true,
		});
		setLocalBridgeToken("tok-bridge-voice-1");

		// Web mode: defaults to pulip and normalizes retired naia-local-bridge to pulip
		setWebAssetsModeForTests(true);
		vi.stubEnv("VITE_NAIA_KIOSK_DEMO", "0");
		expect(resolveEffectiveTtsProvider({ ttsProvider: undefined }, undefined)).toBe(
			"pulip",
		);
		expect(
			resolveEffectiveTtsProvider(
				{ ttsProvider: "naia-local-bridge" },
				undefined,
				{ ignoreBridge: true },
			),
		).toBe("pulip");

		primeLabCredits(5);
		expect(
			resolveEffectiveTtsProvider(
				{ ttsProvider: "naia-local-bridge" },
				"gw-live-authenticated-session-token",
				{ ignoreBridge: true },
			),
		).toBe("pulip");

		// Desktop mode: defaults to edge and normalizes retired naia-local-bridge to pulip
		setWebAssetsModeForTests(false);
		expect(resolveEffectiveTtsProvider({ ttsProvider: undefined }, undefined)).toBe(
			"edge",
		);
		expect(
			resolveEffectiveTtsProvider(
				{ ttsProvider: "naia-local-bridge" },
				undefined,
				{ ignoreBridge: true },
			),
		).toBe("pulip");

		clearLocalBridgeToken();
		expect(
			resolveEffectiveTtsProvider({ ttsProvider: "naia-local-bridge" }, undefined),
		).toBe("pulip");
	});

	it("rejects retired naia-local-bridge and naia-local-voice in synthesizeTts without invoking local bridge VoxCPM2", async () => {
		setWebAssetsModeForTests(false);
		saveLocalBridgeConfig({
			baseUrl: "http://127.0.0.1:3940",
			adapter: "agy",
			persistToken: false,
			useLocalBridgeVoice: true,
			voiceGpuIndex: 1,
		});
		setLocalBridgeToken("tok-bridge-voice-2");

		const spy = vi.spyOn(localBridgeClient, "synthesizeViaLocalBridgeVoice");

		await expect(
			synthesizeTts({
				text: "안녕하세요 브릿지 음성입니다",
				voice: "default",
				provider: "naia-local-bridge",
			}),
		).rejects.toThrow(/퇴역된 TTS provider/);

		await expect(
			synthesizeTts({
				text: "로컬 음성 테스트",
				voice: "default",
				provider: "naia-local-voice",
			}),
		).rejects.toThrow(/퇴역된 TTS provider/);

		expect(spy).not.toHaveBeenCalled();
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

	it("sentence-pipeline never invokes local bridge VoxCPM2 when naia-local-bridge is configured", async () => {
		setWebAssetsModeForTests(true);
		vi.stubEnv("VITE_NAIA_KIOSK_DEMO", "0");
		localStorage.setItem(
			LOCAL_BRIDGE_CONFIG_KEY,
			JSON.stringify({
				baseUrl: "http://127.0.0.1:3940",
				adapter: "agy",
				persistToken: false,
				useLocalBridgeVoice: true,
			}),
		);
		setLocalBridgeToken("tok-bridge-pipe-1");
		primeLabCredits(5);

		const bridgeSpy = vi.spyOn(
			localBridgeClient,
			"synthesizeViaLocalBridgeVoice",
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

		expect(bridgeSpy).not.toHaveBeenCalled();
	});

	it("synthNextain always routes to Naia Cloud /v1/audio/speech and never hijacks to local bridge VoxCPM2", async () => {
		setWebAssetsModeForTests(true);
		vi.stubEnv("VITE_NAIA_KIOSK_DEMO", "0");
		localStorage.setItem(
			LOCAL_BRIDGE_CONFIG_KEY,
			JSON.stringify({
				baseUrl: "http://127.0.0.1:3940",
				adapter: "agy",
				persistToken: false,
				useLocalBridgeVoice: true,
			}),
		);
		setLocalBridgeToken("tok-bridge-ref-2");

		const bridgeSpy = vi.spyOn(
			localBridgeClient,
			"synthesizeViaLocalBridgeVoice",
		);
		const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async () =>
			new Response(new Uint8Array([0x49, 0x44, 0x33, 0x04]), {
				status: 200,
				headers: { "Content-Type": "audio/mpeg" },
			}),
		);

		const res = await synthesizeTts({
			text: "클라우드 음성 직행 테스트",
			provider: "nextain",
			naiaKey: "gw-live-authenticated-session-token",
			gatewayUrl: "https://api.naia.land",
			localRefAudioBase64: "UklGRinlineRef==",
		});

		expect(bridgeSpy).not.toHaveBeenCalled();
		expect(fetchSpy).toHaveBeenCalledTimes(1);
		expect(String(fetchSpy.mock.calls[0]?.[0])).toContain("/v1/audio/speech");
		expect(res.audioBase64.length).toBeGreaterThan(0);

		// sentence-pipeline with nextain never reads/attaches local VoxCPM2 ref audio
		const getLocalRefAudioB64 = vi.fn(() => "UklGRpipelineRef==");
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
				ttsProvider: "nextain",
				voice: "ko-KR-SunHi:DragonHDLatestNeural",
				naiaKey: "gw-live-authenticated-session-token",
				gatewayUrl: "https://api.naia.land",
			}),
			getScheduler: () => null,
			getBrowserTurnGeneration: () => 0,
			setSpeaking: vi.fn(),
			getLocalRefAudioB64,
			addCostEntry: vi.fn(),
			notifyLocalVoiceUnavailable: vi.fn(async () => {}),
		});

		pipeline.sendSentence("파이프라인 클라우드 직행 테스트.");
		await new Promise((r) => setTimeout(r, 30));

		expect(bridgeSpy).not.toHaveBeenCalled();
		expect(getLocalRefAudioB64).not.toHaveBeenCalled();
		expect(fetchSpy).toHaveBeenCalledTimes(2);
	});
});
