// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resolveTtsVoiceId } from "../../../components/chat-voice-utils";
import type { AppConfig } from "../../config";
import { clearCachedLabCredits, primeLabCredits } from "../../lab-balance";
import {
	clearLocalBridgeToken,
	saveLocalBridgeConfig,
	setLocalBridgeToken,
} from "../../web-runtime/local-bridge-client";
import { setWebAssetsModeForTests } from "../../web-runtime/web-assets";
import { resolveEffectiveTtsProvider } from "../resolve-web-tts-provider";

describe("resolveEffectiveTtsProvider & Official Web SaaS Cloud TTS unlock", () => {
	beforeEach(() => {
		clearCachedLabCredits();
		setWebAssetsModeForTests(null);
	});

	afterEach(() => {
		clearCachedLabCredits();
		setWebAssetsModeForTests(null);
		vi.unstubAllEnvs();
	});

	it("defaults to pulip in Official Web SaaS mode (even when logged in) and unlocks nextain only when explicitly selected with valid key and credits", () => {
		setWebAssetsModeForTests(true);
		vi.stubEnv("VITE_NAIA_KIOSK_DEMO", "0");

		// Unset provider in Web mode defaults to free PulipTTS even when authenticated
		expect(
			resolveEffectiveTtsProvider(
				{ ttsProvider: undefined },
				"gw-live-authenticated-session-token",
			),
		).toBe("pulip");

		// Desktop-only providers ("edge", "naia-local-voice", "vllm") also resolve to "pulip" in Web mode
		expect(
			resolveEffectiveTtsProvider(
				{ ttsProvider: "edge" },
				"gw-live-authenticated-session-token",
			),
		).toBe("pulip");
		expect(
			resolveEffectiveTtsProvider(
				{ ttsProvider: "naia-local-voice" },
				"gw-live-authenticated-session-token",
			),
		).toBe("pulip");

		// Explicit "nextain" uses gateway cloud TTS when authenticated with valid key
		expect(
			resolveEffectiveTtsProvider(
				{ ttsProvider: "nextain" },
				"gw-live-authenticated-session-token",
			),
		).toBe("nextain");
	});

	it("falls back to pulip when nextain is unauthenticated or credits are exhausted, and honors explicit pulip/browser without bridge override", () => {
		setWebAssetsModeForTests(true);
		vi.stubEnv("VITE_NAIA_KIOSK_DEMO", "0");

		// Unauthenticated or malformed key -> pulip TTS
		expect(
			resolveEffectiveTtsProvider({ ttsProvider: undefined }, undefined),
		).toBe("pulip");
		expect(resolveEffectiveTtsProvider({ ttsProvider: "nextain" }, "")).toBe(
			"pulip",
		);
		expect(
			resolveEffectiveTtsProvider({ ttsProvider: "nextain" }, "short"),
		).toBe("pulip");

		// Explicit user preference for free PulipTTS or OS browser TTS is respected even when logged in
		expect(
			resolveEffectiveTtsProvider(
				{ ttsProvider: "pulip" },
				"gw-live-authenticated-session-token",
			),
		).toBe("pulip");
		expect(
			resolveEffectiveTtsProvider(
				{ ttsProvider: "browser" },
				"gw-live-authenticated-session-token",
			),
		).toBe("browser");

		// Explicit pulip or browser TTS is NEVER overridden back to naia-local-bridge
		// even when a Master Bridge token is paired for LLM.
		saveLocalBridgeConfig({
			baseUrl: "http://127.0.0.1:3940",
			adapter: "agy",
			persistToken: false,
			useLocalBridgeVoice: true,
		});
		setLocalBridgeToken("tok-bridge-llm-coexist");
		expect(
			resolveEffectiveTtsProvider(
				{ ttsProvider: "pulip" },
				"gw-live-authenticated-session-token",
			),
		).toBe("pulip");
		expect(
			resolveEffectiveTtsProvider(
				{ ttsProvider: "browser" },
				"gw-live-authenticated-session-token",
			),
		).toBe("browser");
		clearLocalBridgeToken();

		// Cached credit balance confirmed <= 0 -> graceful fallback to pulip TTS
		primeLabCredits(0);
		expect(
			resolveEffectiveTtsProvider(
				{ ttsProvider: "nextain" },
				"gw-live-authenticated-session-token",
			),
		).toBe("pulip");

		// Positive credit balance -> explicit nextain cloud TTS unlocked, unset stays pulip
		primeLabCredits(2.5);
		expect(
			resolveEffectiveTtsProvider(
				{ ttsProvider: "nextain" },
				"gw-live-authenticated-session-token",
			),
		).toBe("nextain");
		expect(
			resolveEffectiveTtsProvider(
				{ ttsProvider: undefined },
				"gw-live-authenticated-session-token",
			),
		).toBe("pulip");
	});

	it("preserves Kiosk Demo default (nextain) and Desktop default (edge) unchanged", () => {
		setWebAssetsModeForTests(true);
		vi.stubEnv("MODE", "web");
		vi.stubEnv("VITE_NAIA_KIOSK_DEMO", "1");
		expect(
			resolveEffectiveTtsProvider({ ttsProvider: undefined }, undefined),
		).toBe("nextain");

		setWebAssetsModeForTests(false);
		vi.stubEnv("MODE", "production");
		vi.stubEnv("VITE_NAIA_KIOSK_DEMO", "0");
		expect(
			resolveEffectiveTtsProvider({ ttsProvider: undefined }, undefined),
		).toBe("edge");
		expect(
			resolveEffectiveTtsProvider(
				{ ttsProvider: "naia-local-voice" },
				undefined,
			),
		).toBe("naia-local-voice");
	});

	it("resolves unified Dragon default voice across all 14 supported locales on Official Web SaaS cloud TTS configs", () => {
		setWebAssetsModeForTests(true);
		vi.stubEnv("VITE_NAIA_KIOSK_DEMO", "0");

		const baseConfig: AppConfig = {
			provider: "nextain",
			model: "gpt-6.1-terra",
			apiKey: "",
			locale: "ko",
			ttsProvider: "nextain",
		};
		expect(resolveTtsVoiceId(baseConfig)).toBe(
			"ko-KR-SunHi:DragonHDLatestNeural",
		);
		expect(
			resolveTtsVoiceId({ ...baseConfig, nvaModel: "minho-anime" }),
		).toBe("ko-KR-Hyunsu:DragonHDLatestNeural");
		expect(
			resolveTtsVoiceId({ ...baseConfig, voice: "Kore" }),
		).toBe("ko-KR-SunHi:DragonHDLatestNeural");
		expect(
			resolveTtsVoiceId({
				...baseConfig,
				ttsVoice: "ja-JP-Nanami:DragonHDLatestNeural",
			}),
		).toBe("ja-JP-Nanami:DragonHDLatestNeural");
	});

	it("maps all 14 supported shell locales (female & male) to verified Azure eastus2 Dragon voice IDs accepted by dragon_voice.py", async () => {
		const {
			DRAGON_LOCALE_DEFAULT_VOICES,
			getDefaultDragonVoiceForLocale,
			getRecommendedDragonVoicesForLocale,
			getTtsProviderMeta,
		} = await import("../registry");
		const allLocales = [
			"ko",
			"en",
			"ja",
			"zh",
			"fr",
			"de",
			"ru",
			"es",
			"ar",
			"hi",
			"bn",
			"pt",
			"id",
			"vi",
		] as const;
		// Matches naia-anyllm dragon_voice.py _AZURE_VOICE + ":Dragon"
		const gatewayDragonRegex =
			/^[a-z]{2,3}-[A-Z]{2}-[A-Za-z0-9]+:[A-Za-z0-9]*Dragon[A-Za-z0-9]*Neural$/;
		const registeredIds = new Set(
			(getTtsProviderMeta("nextain")?.voices ?? []).map((v) => v.id),
		);

		expect(Object.keys(DRAGON_LOCALE_DEFAULT_VOICES).sort()).toEqual(
			[...allLocales].sort(),
		);
		for (const locale of allLocales) {
			const female = getDefaultDragonVoiceForLocale(locale, "female");
			const male = getDefaultDragonVoiceForLocale(locale, "male");
			expect(female).toMatch(gatewayDragonRegex);
			expect(male).toMatch(gatewayDragonRegex);
			expect(registeredIds.has(female)).toBe(true);
			expect(registeredIds.has(male)).toBe(true);

			const recommended = getRecommendedDragonVoicesForLocale(locale);
			expect(recommended.length).toBeGreaterThanOrEqual(2);
			expect(recommended[0].id).toBe(female);
		}
	});
});
