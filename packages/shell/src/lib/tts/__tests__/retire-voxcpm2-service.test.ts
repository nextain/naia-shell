// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import {
	getWebSettingsTtsProviderOptions,
	resolveSettingsTabTtsProvider,
} from "../../../components/SettingsTab";
import {
	isRecommendedLocalValue,
	slotRecommendation,
	tierRecommendedSlots,
} from "../../capabilities/tier-slots";
import { VRAM_TIERS } from "../../capabilities/vram-tiers";
import {
	saveLocalBridgeConfig,
	setLocalBridgeToken,
} from "../../web-runtime/local-bridge-client";
import { getTtsProviderMeta, listTtsProviderMetas } from "../registry";
import { resolveEffectiveTtsProvider } from "../resolve-web-tts-provider";

const { mockUsesWebAgentCore, mockIsKioskDemo } = vi.hoisted(() => ({
	mockUsesWebAgentCore: vi.fn<() => boolean>(() => false),
	mockIsKioskDemo: vi.fn<() => boolean>(() => false),
}));

vi.mock("../../web-runtime/mas-web-core", () => ({
	usesWebAgentCore: () => mockUsesWebAgentCore(),
}));

vi.mock("../../kiosk-demo/flag", () => ({
	isKioskDemo: () => mockIsKioskDemo(),
}));

describe("retire VoxCPM2 (naia-local-voice / naia-local-bridge) from service UI & routing", () => {
	afterEach(() => {
		mockUsesWebAgentCore.mockReturnValue(false);
		mockIsKioskDemo.mockReturnValue(false);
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
});
