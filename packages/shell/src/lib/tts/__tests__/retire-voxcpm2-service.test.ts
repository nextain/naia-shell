// @vitest-environment jsdom
import { createElement } from "react";
import { act, cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
	SettingsTab,
	getWebSettingsTtsProviderOptions,
	resolveSettingsTabTtsProvider,
} from "../../../components/SettingsTab";
import {
	isRecommendedLocalValue,
	slotRecommendation,
	tierRecommendedSlots,
} from "../../capabilities/tier-slots";
import { VRAM_TIERS } from "../../capabilities/vram-tiers";
import { type AppConfig, loadConfig, saveConfig } from "../../config";
import * as localBridgeClient from "../../web-runtime/local-bridge-client";
import {
	LOCAL_BRIDGE_CONFIG_KEY,
	clearLocalBridgeToken,
	loadLocalBridgeConfig,
	saveLocalBridgeConfig,
	setLocalBridgeToken,
} from "../../web-runtime/local-bridge-client";
import { getTtsProviderMeta, listTtsProviderMetas } from "../registry";
import { resolveEffectiveTtsProvider } from "../resolve-web-tts-provider";
import { createSentenceTtsPipeline } from "../sentence-pipeline";
import { synthesizeTts } from "../synthesize";

const { mockUsesWebAgentCore, mockIsKioskDemo, mockInvoke } = vi.hoisted(() => ({
	mockUsesWebAgentCore: vi.fn<() => boolean>(() => false),
	mockIsKioskDemo: vi.fn<() => boolean>(() => false),
	mockInvoke: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("@tauri-apps/api/core", () => ({
	invoke: mockInvoke,
	convertFileSrc: (path: string) => path,
}));

vi.mock("@tauri-apps/api/event", () => ({
	listen: vi.fn().mockResolvedValue(() => {}),
}));

vi.mock("@tauri-apps/plugin-dialog", () => ({
	open: vi.fn(),
	save: vi.fn(),
}));

vi.mock("@tauri-apps/plugin-opener", () => ({
	openPath: vi.fn(),
	openUrl: vi.fn(),
}));

vi.mock("../../web-runtime/mas-web-core", () => ({
	usesWebAgentCore: () => mockUsesWebAgentCore(),
	isMasWebCore: () => false,
	buildDesktopOAuthLoginParams: vi.fn(() => ""),
}));

vi.mock("../../kiosk-demo/flag", () => ({
	isKioskDemo: () => mockIsKioskDemo(),
}));

describe("retire VoxCPM2 (naia-local-voice / naia-local-bridge) from service UI & routing", () => {
	afterEach(() => {
		cleanup();
		vi.restoreAllMocks();
		mockUsesWebAgentCore.mockReturnValue(false);
		mockIsKioskDemo.mockReturnValue(false);
		mockInvoke.mockReset();
		mockInvoke.mockResolvedValue(undefined);
		clearLocalBridgeToken();
		localStorage.clear();
		sessionStorage.clear();
	});

	it("listTtsProviderMetas() excludes naia-local-voice and naia-local-bridge while keeping pulip and legacy meta lookups", () => {
		const ids = listTtsProviderMetas().map((m) => m.id);
		expect(ids).toContain("pulip");
		expect(ids).not.toContain("naia-local-voice");
		expect(ids).not.toContain("naia-local-bridge");
		// Legacy getTtsProviderMeta() lookup stays intact so stored configs/i18n do not crash
		expect(getTtsProviderMeta("naia-local-voice")?.id).toBe("naia-local-voice");
		expect(getTtsProviderMeta("naia-local-bridge")?.id).toBe(
			"naia-local-bridge",
		);
	});

	it("resolveEffectiveTtsProvider() falls back to pulip for naia-local-voice and naia-local-bridge in both web and desktop modes", () => {
		mockUsesWebAgentCore.mockReturnValue(true);
		expect(
			resolveEffectiveTtsProvider({ ttsProvider: "naia-local-voice" }, "naia_k"),
		).toBe("pulip");
		expect(
			resolveEffectiveTtsProvider(
				{ ttsProvider: "naia-local-bridge" },
				"naia_k",
			),
		).toBe("pulip");

		mockUsesWebAgentCore.mockReturnValue(false);
		expect(
			resolveEffectiveTtsProvider({ ttsProvider: "naia-local-voice" }, "naia_k"),
		).toBe("pulip");
		expect(
			resolveEffectiveTtsProvider(
				{ ttsProvider: "naia-local-bridge" },
				"naia_k",
			),
		).toBe("pulip");
	});

	it("resolveEffectiveTtsProvider() never routes to naia-local-bridge even when bridgeCfg.useLocalBridgeVoice is true and a bridge token is paired", () => {
		setLocalBridgeToken("bridge-token-paired");
		saveLocalBridgeConfig({
			baseUrl: "http://127.0.0.1:3940",
			adapter: "agy",
			persistToken: false,
			useLocalBridgeVoice: true,
		});

		mockUsesWebAgentCore.mockReturnValue(true);
		expect(resolveEffectiveTtsProvider({}, "naia_k")).toBe("pulip");
		expect(
			resolveEffectiveTtsProvider(
				{ ttsProvider: "naia-local-bridge" },
				"naia_k",
			),
		).toBe("pulip");

		mockUsesWebAgentCore.mockReturnValue(false);
		expect(resolveEffectiveTtsProvider({}, "naia_k")).toBe("edge");
		expect(
			resolveEffectiveTtsProvider(
				{ ttsProvider: "naia-local-bridge" },
				"naia_k",
			),
		).toBe("pulip");
	});

	it("getWebSettingsTtsProviderOptions() excludes naia-local-bridge and naia-local-voice even when paired or previously selected", () => {
		const opts = getWebSettingsTtsProviderOptions({
			bridgePaired: true,
			currentProvider: "naia-local-bridge",
		});
		expect(opts).toEqual(["pulip", "browser", "nextain"]);
		expect(opts).not.toContain("naia-local-bridge");
		expect(opts).not.toContain("naia-local-voice");

		expect(
			resolveSettingsTabTtsProvider({
				configured: "naia-local-bridge",
				webAgentCore: true,
				kioskDemo: false,
			}),
		).toBe("pulip");
		expect(
			resolveSettingsTabTtsProvider({
				configured: "naia-local-voice",
				webAgentCore: false,
				kioskDemo: false,
			}),
		).toBe("pulip");
	});

	it("tier-slots recommends pulip (not naia-local-voice) for local tts capability", () => {
		const tier12g =
			VRAM_TIERS.find((x) => x.id === "local-voice-12g") ?? null;
		expect(tier12g).not.toBeNull();
		const rec = slotRecommendation(tier12g, "tts");
		expect(rec).toEqual({
			slot: "tts",
			capability: "tts",
			localValue: "pulip",
		});
		expect(
			tierRecommendedSlots(tier12g).some(
				(r) => r.localValue === "naia-local-voice",
			),
		).toBe(false);
		expect(isRecommendedLocalValue(tier12g, "tts", "pulip")).toBe(true);
		expect(
			isRecommendedLocalValue(tier12g, "tts", "naia-local-voice"),
		).toBe(false);
	});

	it("r1 blocker 1: synthNextain and sentence-pipeline never hijack to local bridge VoxCPM2 even with legacy useLocalBridgeVoice=true and paired token", async () => {
		mockUsesWebAgentCore.mockReturnValue(true);
		// Inject legacy persisted useLocalBridgeVoice: true directly into localStorage
		localStorage.setItem(
			LOCAL_BRIDGE_CONFIG_KEY,
			JSON.stringify({
				baseUrl: "http://127.0.0.1:3940",
				adapter: "agy",
				persistToken: true,
				useLocalBridgeVoice: true,
			}),
		);
		setLocalBridgeToken("bridge-token-paired-r1");

		// loadLocalBridgeConfig normalizes legacy useLocalBridgeVoice to false
		expect(loadLocalBridgeConfig().useLocalBridgeVoice).toBe(false);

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
			text: "클라우드 음성 직행 검증",
			provider: "nextain",
			naiaKey: "gw-live-authenticated-session-token",
			gatewayUrl: "https://api.naia.land",
			localRefAudioBase64: "UklGRref==",
		});

		expect(bridgeSpy).not.toHaveBeenCalled();
		expect(fetchSpy).toHaveBeenCalledTimes(1);
		expect(String(fetchSpy.mock.calls[0]?.[0])).toContain("/v1/audio/speech");
		expect(res.audioBase64.length).toBeGreaterThan(0);

		// sentence-pipeline shouldAttachLocalRefAudio("nextain") must NOT fetch/attach local ref audio
		const getLocalRefAudioB64 = vi.fn(() => "UklGRref==");
		const queue = {
			nextSeq: 0,
			reserveSeq: vi.fn(() => queue.nextSeq++),
			enqueueOrdered: vi.fn(),
			skipOrdered: vi.fn(),
		};
		const pipeline = createSentenceTtsPipeline({
			generateRequestId: () => "req-r1-0",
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

		pipeline.sendSentence("파이프라인 클라우드 직행 검증.");
		await new Promise((r) => setTimeout(r, 30));

		expect(bridgeSpy).not.toHaveBeenCalled();
		expect(getLocalRefAudioB64).not.toHaveBeenCalled();
		expect(fetchSpy).toHaveBeenCalledTimes(2);
	});

	it("r1 blocker 2: mounting SettingsTab in desktop mode with persisted localGpuTier never writes naia-local-voice or invokes start_voxcpm2/install_voxcpm2_runtime", async () => {
		mockUsesWebAgentCore.mockReturnValue(false);
		mockInvoke.mockImplementation((cmd: string) => {
			if (cmd === "detect_gpu_vram") return Promise.resolve(16);
			if (cmd === "secure_store_get") return Promise.resolve("gw-live-member-key");
			if (cmd === "voxcpm2_installation_status") {
				return Promise.resolve({
					phase: "ready-to-start",
					ready: false,
					canStart: true,
					summary: "ok",
					steps: [],
				});
			}
			return Promise.resolve([]);
		});
		localStorage.setItem("naia-adk-path", "/adk-desktop-r1");
		localStorage.setItem("naia-remote-key", "gw-live-member-key");
		// Simulate a legacy persisted desktop config with an explicit GPU tier + retired naia-local-voice
		localStorage.setItem(
			"naia-config",
			JSON.stringify({
				provider: "nextain",
				model: "gpt-6.1-terra",
				apiKey: "",
				naiaKey: "gw-live-member-key",
				localGpuTier: "balanced",
				localVoiceEnabled: true,
				ttsProvider: "naia-local-voice",
				ttsEnabled: true,
			}),
		);
		vi.spyOn(globalThis, "fetch").mockImplementation(async () =>
			new Response(JSON.stringify({ models: [], data: [] }), {
				status: 200,
				headers: { "Content-Type": "application/json" },
			}),
		);

		render(createElement(SettingsTab));
		await act(async () => {
			await new Promise((r) => setTimeout(r, 50));
		});

		const persisted = JSON.parse(
			localStorage.getItem("naia-config") || "{}",
		) as Partial<AppConfig>;
		expect(persisted.ttsProvider).not.toBe("naia-local-voice");
		expect(persisted.ttsProvider).toBe("pulip");
		expect(mockInvoke).not.toHaveBeenCalledWith(
			"start_voxcpm2",
			expect.anything(),
		);
		expect(mockInvoke).not.toHaveBeenCalledWith("start_voxcpm2");
		expect(mockInvoke).not.toHaveBeenCalledWith(
			"install_voxcpm2_runtime",
			expect.anything(),
		);
		expect(mockInvoke).not.toHaveBeenCalledWith("install_voxcpm2_runtime");
	});

	it("r1 impl note: loadConfig() in web mode normalizes legacy naia-local-bridge and naia-local-voice to pulip", () => {
		mockUsesWebAgentCore.mockReturnValue(true);

		saveConfig({
			provider: "nextain",
			model: "gpt-6.1-terra",
			apiKey: "",
			ttsProvider: "naia-local-bridge",
		} as AppConfig);
		expect(loadConfig()?.ttsProvider).toBe("pulip");

		saveConfig({
			provider: "nextain",
			model: "gpt-6.1-terra",
			apiKey: "",
			ttsProvider: "naia-local-voice",
		} as AppConfig);
		expect(loadConfig()?.ttsProvider).toBe("pulip");
	});
});
