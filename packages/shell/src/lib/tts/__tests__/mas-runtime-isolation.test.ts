// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type AppConfig, loadConfig, saveConfig } from "../../config";
import { clearCachedLabCredits, primeLabCredits } from "../../lab-balance";
import {
	clearLocalBridgeToken,
	saveLocalBridgeConfig,
	setLocalBridgeToken,
} from "../../web-runtime/local-bridge-client";
import {
	buildDesktopOAuthLoginParams,
	isMasWebCore,
	setMasWebCoreForTests,
	usesWebAgentCore,
} from "../../web-runtime/mas-web-core";
import { setWebAssetsModeForTests } from "../../web-runtime/web-assets";
import { resolveEffectiveTtsProvider } from "../resolve-web-tts-provider";
import {
	type SentenceTtsPipelineDeps,
	createSentenceTtsPipeline,
} from "../sentence-pipeline";

const SHELL_SRC = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");

describe("B-P2-1 MAS Web+Bridge runtime isolation, OAuth deep-link, TTS fallback & NVA lip-sync", () => {
	beforeEach(() => {
		localStorage.clear();
		sessionStorage.clear();
		clearCachedLabCredits();
		clearLocalBridgeToken();
		setWebAssetsModeForTests(null);
		setMasWebCoreForTests(null);
	});

	afterEach(() => {
		vi.restoreAllMocks();
		vi.unstubAllEnvs();
		clearCachedLabCredits();
		clearLocalBridgeToken();
		setWebAssetsModeForTests(null);
		setMasWebCoreForTests(null);
		localStorage.clear();
		sessionStorage.clear();
	});

	it("resolves isMasWebCore() and usesWebAgentCore() consistently across Desktop, MAS, and Web", () => {
		// Default desktop
		setWebAssetsModeForTests(false);
		vi.stubEnv("VITE_NAIA_MAS_WEB_CORE", "0");
		expect(isMasWebCore()).toBe(false);
		expect(usesWebAgentCore()).toBe(false);

		// MAS Web+Bridge runtime (Tauri desktop + VITE_NAIA_MAS_WEB_CORE=1)
		vi.stubEnv("VITE_NAIA_MAS_WEB_CORE", "1");
		expect(isMasWebCore()).toBe(true);
		expect(usesWebAgentCore()).toBe(true);

		// Web mode takes precedence over MAS flag, while usesWebAgentCore() stays true
		setWebAssetsModeForTests(true);
		expect(isMasWebCore()).toBe(false);
		expect(usesWebAgentCore()).toBe(true);
	});

	it("omits redirect_uri in OAuth login params when isMasWebCore() is true so MAS returns via naia:// deep-link [R20-H1]", () => {
		const callbackUrl = "http://127.0.0.1:18792/auth/callback";

		setWebAssetsModeForTests(false);
		setMasWebCoreForTests(false);
		const desktopParams = buildDesktopOAuthLoginParams({
			state: "nonce-desktop-1",
			callbackUrl,
		});
		expect(desktopParams.get("redirect")).toBe("desktop");
		expect(desktopParams.get("app")).toBe("naia-os");
		expect(desktopParams.get("source")).toBe("desktop");
		expect(desktopParams.get("redirect_uri")).toBe(callbackUrl);
		expect(desktopParams.get("state")).toBe("nonce-desktop-1");

		setMasWebCoreForTests(true);
		const masParams = buildDesktopOAuthLoginParams({
			state: "nonce-mas-1",
			callbackUrl,
		});
		expect(masParams.get("redirect")).toBe("desktop");
		expect(masParams.get("app")).toBe("naia-os");
		expect(masParams.get("source")).toBe("desktop");
		expect(masParams.has("redirect_uri")).toBe(false);
		expect(masParams.get("state")).toBe("nonce-mas-1");

		// All 3 OAuth login surfaces must use buildDesktopOAuthLoginParams instead of hardcoded redirect_uri
		for (const rel of [
			"components/AdkSetupScreen.tsx",
			"components/OnboardingWizard.tsx",
			"components/SettingsTab.tsx",
		]) {
			const src = readFileSync(resolve(SHELL_SRC, rel), "utf8");
			expect(src).toContain("buildDesktopOAuthLoginParams");
			expect(src).not.toMatch(/redirect_uri\s*:\s*OAUTH_CALLBACK_URL/);
		}
	});

	it("forbids 'edge' fallback in MAS and resolves TTS strictly as naia-local-bridge -> nextain -> browser", () => {
		setWebAssetsModeForTests(false);
		setMasWebCoreForTests(true);
		vi.stubEnv("VITE_NAIA_KIOSK_DEMO", "0");

		// 1. Paired naia-local-bridge takes top priority
		saveLocalBridgeConfig({
			baseUrl: "http://127.0.0.1:3940",
			adapter: "agy",
			persistToken: false,
			useLocalBridgeVoice: true,
		});
		setLocalBridgeToken("tok-mas-bridge-1");
		expect(
			resolveEffectiveTtsProvider({ ttsProvider: "edge" }, undefined),
		).toBe("naia-local-bridge");

		// 2. With ignoreBridge=true and valid naiaKey + credits -> nextain (never edge)
		primeLabCredits(10);
		expect(
			resolveEffectiveTtsProvider(
				{ ttsProvider: "naia-local-bridge" },
				"gw-live-authenticated-session-token",
				{ ignoreBridge: true },
			),
		).toBe("nextain");

		// 3. Logged out or credits <= 0 -> browser (never edge)
		clearLocalBridgeToken();
		expect(
			resolveEffectiveTtsProvider({ ttsProvider: undefined }, undefined),
		).toBe("browser");
		expect(resolveEffectiveTtsProvider({ ttsProvider: "edge" }, undefined)).toBe(
			"browser",
		);
		primeLabCredits(0);
		expect(
			resolveEffectiveTtsProvider(
				{ ttsProvider: "nextain" },
				"gw-live-authenticated-session-token",
			),
		).toBe("browser");

		// 4. loadConfig() in MAS normalizes desktop-only 'edge' to 'browser' and preserves 'naia-local-bridge'
		const edgeCfg: AppConfig = {
			provider: "nextain",
			model: "gpt-6.1-terra",
			apiKey: "",
			ttsProvider: "edge",
		};
		saveConfig(edgeCfg);
		expect(loadConfig()?.ttsProvider).toBe("browser");

		saveConfig({ ...edgeCfg, ttsProvider: "naia-local-bridge" });
		expect(loadConfig()?.ttsProvider).toBe("naia-local-bridge");
	});

	it("drives NVA lip-sync and voice matching for 'browser' TTS in MAS when isWebMode() is false [R19-H1, R20-H2]", async () => {
		setWebAssetsModeForTests(false);
		setMasWebCoreForTests(true);
		vi.stubEnv("VITE_NAIA_KIOSK_DEMO", "0");

		const utterances: SpeechSynthesisUtterance[] = [];
		const mockVoice = {
			voiceURI: "com.apple.voice.compact.ko-KR.Yuna",
			name: "Yuna",
			lang: "ko-KR",
			default: true,
			localService: true,
		} as SpeechSynthesisVoice;

		class FakeUtterance {
			text: string;
			lang = "";
			voice: SpeechSynthesisVoice | null = null;
			onstart: (() => void) | null = null;
			onend: (() => void) | null = null;
			onerror: (() => void) | null = null;
			onboundary: ((ev: { charIndex?: number; elapsedTime?: number }) => void) | null = null;
			constructor(text: string) {
				this.text = text;
			}
		}

		vi.stubGlobal("SpeechSynthesisUtterance", FakeUtterance);
		Object.defineProperty(window, "speechSynthesis", {
			configurable: true,
			value: {
				getVoices: () => [mockVoice],
				cancel: vi.fn(),
				speak: vi.fn((u: FakeUtterance) => {
					utterances.push(u as unknown as SpeechSynthesisUtterance);
					setTimeout(() => {
						u.onstart?.();
						u.onboundary?.({ charIndex: 0, elapsedTime: 0.05 });
						u.onend?.();
					}, 0);
				}),
			},
		});

		const speechPlans: unknown[] = [];
		const deps: SentenceTtsPipelineDeps = {
			audioQueue: {
				enqueue: vi.fn(),
				enqueueStream: vi.fn(),
				clear: vi.fn(),
				isPlaying: false,
				onLevel: null,
			} as unknown as SentenceTtsPipelineDeps["audioQueue"],
			getVoiceConfig: () => ({
				ttsProvider: "browser",
				voice: "Yuna",
				locale: "ko",
			}),
			getAvatarProvider: () => "naia-video-avatar",
			getAudioMuted: () => false,
			isVoiceModeActive: () => false,
			isKioskDemo: () => false,
			getNaiaKey: async () => undefined,
			getBrowserTurnGeneration: () => 1,
			setTtsSpeaking: vi.fn(),
			emitSpeakingStart: vi.fn(),
			emitSpeakingEnd: vi.fn(),
			emitSpeechPlan: (plan) => {
				speechPlans.push(plan);
			},
			emitLipSyncLevel: vi.fn(),
			onCreditExhausted: vi.fn(),
		};

		const pipeline = createSentenceTtsPipeline(deps);
		pipeline.push("안녕하세요 나이아입니다.");
		await pipeline.flush();

		expect(utterances.length).toBeGreaterThan(0);
		// Matched voice via usesWebAgentCore() path instead of assigning voice name to utter.lang
		expect(utterances[0].voice).toBe(mockVoice);
		expect(utterances[0].lang).toBe("ko-KR");
		// Browser speech plan was generated for NVA lip-sync in MAS
		expect(speechPlans.some((p) => p !== null)).toBe(true);
	});

	it("produces audio-timed NVA lip-sync plan for 'naia-local-bridge' whole audio in MAS without naiaKey [R20-H2]", async () => {
		setWebAssetsModeForTests(false);
		setMasWebCoreForTests(true);
		vi.stubEnv("VITE_NAIA_KIOSK_DEMO", "0");

		saveLocalBridgeConfig({
			baseUrl: "http://127.0.0.1:3940",
			adapter: "agy",
			persistToken: false,
			useLocalBridgeVoice: true,
		});
		setLocalBridgeToken("tok-mas-lipsync-1");

		// Minimal 44-byte valid PCM WAV header + 1600 bytes of silence (~50ms @ 16kHz 16-bit mono)
		const wavBytes = new Uint8Array(44 + 1600);
		const view = new DataView(wavBytes.buffer);
		// "RIFF"
		wavBytes.set([0x52, 0x49, 0x46, 0x46], 0);
		view.setUint32(4, 36 + 1600, true);
		// "WAVEfmt "
		wavBytes.set([0x57, 0x41, 0x56, 0x45, 0x66, 0x6d, 0x74, 0x20], 8);
		view.setUint32(16, 16, true);
		view.setUint16(20, 1, true);
		view.setUint16(22, 1, true);
		view.setUint32(24, 16000, true);
		view.setUint32(28, 32000, true);
		view.setUint16(32, 2, true);
		view.setUint16(34, 16, true);
		// "data"
		wavBytes.set([0x64, 0x61, 0x74, 0x61], 36);
		view.setUint32(40, 1600, true);
		const wavB64 = Buffer.from(wavBytes).toString("base64");

		vi.stubGlobal(
			"fetch",
			vi.fn(async (input: RequestInfo | URL) => {
				const url = String(input);
				if (url.includes("/v1/voice/speech")) {
					return new Response(
						JSON.stringify({
							audioBase64: wavB64,
							mimeType: "audio/wav",
						}),
						{
							status: 200,
							headers: { "Content-Type": "application/json" },
						},
					);
				}
				return new Response("not found", { status: 404 });
			}),
		);

		const enqueued: Array<{ speechPlan?: unknown }> = [];
		const deps: SentenceTtsPipelineDeps = {
			audioQueue: {
				enqueue: vi.fn((_audio: string, _mime?: string, opts?: { speechPlan?: unknown; onStart?: () => void; onEnd?: () => void }) => {
					enqueued.push({ speechPlan: opts?.speechPlan });
					opts?.onStart?.();
					opts?.onEnd?.();
				}),
				enqueueStream: vi.fn(),
				clear: vi.fn(),
				isPlaying: false,
				onLevel: null,
			} as unknown as SentenceTtsPipelineDeps["audioQueue"],
			getVoiceConfig: () => ({
				ttsProvider: "naia-local-bridge",
				locale: "ko",
			}),
			getAvatarProvider: () => "naia-video-avatar",
			getAudioMuted: () => false,
			isVoiceModeActive: () => false,
			isKioskDemo: () => false,
			getNaiaKey: async () => undefined,
			getBrowserTurnGeneration: () => 1,
			setTtsSpeaking: vi.fn(),
			emitSpeakingStart: vi.fn(),
			emitSpeakingEnd: vi.fn(),
			emitSpeechPlan: vi.fn(),
			emitLipSyncLevel: vi.fn(),
			onCreditExhausted: vi.fn(),
		};

		const pipeline = createSentenceTtsPipeline(deps);
		pipeline.push("반갑습니다 로컬 브릿지 음성입니다.");
		await pipeline.flush();

		expect(enqueued.length).toBeGreaterThan(0);
		expect(enqueued[0].speechPlan).toBeTruthy();
	});
});
