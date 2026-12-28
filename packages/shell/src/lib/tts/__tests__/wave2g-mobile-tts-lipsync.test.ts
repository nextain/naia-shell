// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	PULIP_DEFAULT_AUDIO_RESUME_TIMEOUT_MS,
	PULIP_DEFAULT_INIT_TIMEOUT_MS,
	PULIP_DEFAULT_SYNTH_TIMEOUT_MS,
	resetPulipSessionForTest,
	unlockPulipAudioContext,
} from "../pulip-tts";
import { unlockAudioContext } from "../../voice/audio-queue";
import { PrebakedAvatarRenderer } from "../../avatar/prebaked-renderer";
import { createSentenceTtsPipeline } from "../sentence-pipeline";

describe("Wave 2G: Mobile PulipTTS & NVA Lip-Sync Stability", () => {
	const originalAudioContext = window.AudioContext;
	const originalWorker = globalThis.Worker;
	const originalSpeechSynthesis = window.speechSynthesis;
	const originalUtterance = globalThis.SpeechSynthesisUtterance;

	beforeEach(() => {
		resetPulipSessionForTest();
		document.documentElement.removeAttribute("data-naia-mobile");
		document.documentElement.removeAttribute("data-layout-orientation");
	});

	afterEach(() => {
		resetPulipSessionForTest();
		document.documentElement.removeAttribute("data-naia-mobile");
		document.documentElement.removeAttribute("data-layout-orientation");
		Object.defineProperty(window, "AudioContext", {
			configurable: true,
			writable: true,
			value: originalAudioContext,
		});
		Object.defineProperty(globalThis, "Worker", {
			configurable: true,
			writable: true,
			value: originalWorker,
		});
		Object.defineProperty(window, "speechSynthesis", {
			configurable: true,
			writable: true,
			value: originalSpeechSynthesis,
		});
		Object.defineProperty(globalThis, "SpeechSynthesisUtterance", {
			configurable: true,
			writable: true,
			value: originalUtterance,
		});
		vi.restoreAllMocks();
	});

	it("exports raised mobile-safe PulipTTS default timeouts", () => {
		expect(PULIP_DEFAULT_AUDIO_RESUME_TIMEOUT_MS).toBe(2_500);
		expect(PULIP_DEFAULT_INIT_TIMEOUT_MS).toBe(30_000);
		expect(PULIP_DEFAULT_SYNTH_TIMEOUT_MS).toBe(30_000);
	});

	it("unlockPulipAudioContext() on first gesture before first speak creates/resumes AudioContext WITHOUT spawning Worker", () => {
		const resumeMock = vi.fn().mockResolvedValue(undefined);
		const audioCtorMock = vi.fn(function MockAudioContext(this: Record<string, unknown>) {
			this.state = "suspended";
			this.resume = resumeMock;
			this.close = vi.fn().mockResolvedValue(undefined);
		});
		const workerCtorMock = vi.fn();

		Object.defineProperty(window, "AudioContext", {
			configurable: true,
			writable: true,
			value: audioCtorMock,
		});
		Object.defineProperty(globalThis, "Worker", {
			configurable: true,
			writable: true,
			value: workerCtorMock,
		});

		unlockPulipAudioContext();

		expect(audioCtorMock).toHaveBeenCalledTimes(1);
		expect(resumeMock).toHaveBeenCalledTimes(1);
		expect(workerCtorMock).not.toHaveBeenCalled();

		// Passive global pointerdown/touchend re-unlocks interrupted/suspended AudioContext
		window.dispatchEvent(new Event("pointerdown"));
		expect(resumeMock).toHaveBeenCalledTimes(2);
		expect(workerCtorMock).not.toHaveBeenCalled();
	});

	it("unlockAudioContext() recovers iOS 'interrupted' AudioContext state", () => {
		const resumeMock = vi.fn().mockResolvedValue(undefined);
		const audioCtorMock = vi.fn(function MockInterruptedAudioContext(
			this: Record<string, unknown>,
		) {
			this.state = "interrupted";
			this.resume = resumeMock;
			this.close = vi.fn().mockResolvedValue(undefined);
		});
		Object.defineProperty(window, "AudioContext", {
			configurable: true,
			writable: true,
			value: audioCtorMock,
		});

		unlockAudioContext();
		expect(resumeMock).toHaveBeenCalled();
	});

	it("enables canPlaySpeechPlans/playSpeechTiming/prepareSpeechTiming on mobile portrait while keeping warmSpeechAssets/prefetchSpeechTiming skipped", async () => {
		document.documentElement.setAttribute("data-naia-mobile", "true");
		document.documentElement.setAttribute("data-layout-orientation", "portrait");

		const renderer = Object.create(
			PrebakedAvatarRenderer.prototype,
		) as PrebakedAvatarRenderer;
		const internal = renderer as unknown as {
			speechStage: {
				start: ReturnType<typeof vi.fn>;
				warmAssets: ReturnType<typeof vi.fn>;
				prepare: ReturnType<typeof vi.fn>;
			};
			disposed: boolean;
			activeGesture: boolean;
			config: { manifest: { animations: Record<string, { clip?: string }> } };
			keyColorFor: ReturnType<typeof vi.fn>;
			prepareStage: ReturnType<typeof vi.fn>;
			mountedVideo: HTMLElement;
		};

		internal.disposed = false;
		internal.activeGesture = false;
		internal.config = { manifest: { animations: {} } };
		internal.keyColorFor = vi.fn().mockReturnValue(null);
		internal.mountedVideo = document.createElement("div");
		internal.speechStage = {
			start: vi.fn().mockResolvedValue(true),
			warmAssets: vi.fn().mockResolvedValue(undefined),
			prepare: vi.fn().mockResolvedValue({ play: vi.fn(), dispose: vi.fn() }),
		};
		internal.prepareStage = vi
			.fn()
			.mockResolvedValue({ play: vi.fn(), dispose: vi.fn() });

		expect(renderer.canPlaySpeechPlans()).toBe(true);

		const dummyPlan = {
			kind: "browser-timed" as const,
			text: "안녕하세요",
			locale: "ko-KR",
			segments: [],
			durationSeconds: 1.0,
		};
		const played = await renderer.playSpeechTiming({
			plan: dummyPlan as never,
			clock: () => 0,
		});
		expect(played).toBe(true);
		expect(internal.speechStage.start).toHaveBeenCalledTimes(1);

		const prepared = await renderer.prepareSpeechTiming(dummyPlan as never);
		expect(prepared).not.toBeNull();

		// Boot bandwidth & dual-decoder prefetch MUST remain skipped on mobile portrait
		await renderer.warmSpeechAssets();
		expect(internal.speechStage.warmAssets).not.toHaveBeenCalled();

		const prefetched = await renderer.prefetchSpeechTiming(dummyPlan as never);
		expect(prefetched).toBeNull();
	});

	it("speakViaSpeechSynthesis() invokes playSpeechTiming() immediately with 0-RTT local G2P plan when browserSource() is null", async () => {
		const playSpeechTiming = vi.fn().mockResolvedValue(true);
		const setSpeakingVisual = vi.fn();
		const capturedUtterances: Array<{ onstart?: () => void; onend?: () => void }> = [];

		class MockUtterance {
			text: string;
			lang = "ko-KR";
			onstart?: () => void;
			onend?: () => void;
			onerror?: () => void;
			onboundary?: (e: unknown) => void;
			constructor(text: string) {
				this.text = text;
			}
		}

		Object.defineProperty(globalThis, "SpeechSynthesisUtterance", {
			configurable: true,
			writable: true,
			value: MockUtterance,
		});
		Object.defineProperty(window, "speechSynthesis", {
			configurable: true,
			writable: true,
			value: {
				speak: vi.fn((u: MockUtterance) => {
					capturedUtterances.push(u);
					u.onstart?.();
				}),
				cancel: vi.fn(),
				resume: vi.fn(),
				getVoices: vi.fn(() => []),
			},
		});

		let nextSeq = 0;
		const pipeline = createSentenceTtsPipeline({
			generateRequestId: () => "req-1",
			reserveReveal: vi.fn(() => vi.fn()),
			getRenderer: () =>
				({
					hasAuthoredClip: () => false,
					playSpeechTiming,
					setSpeakingVisual,
					updateSpeechPlan: vi.fn(),
					canPlaySpeechPlans: () => true,
				}) as never,
			beginCascadeJob: vi.fn(() => vi.fn()),
			setOutputStage: vi.fn(),
			getQueue: () => ({
				reserveSeq: vi.fn(() => nextSeq++),
				enqueueOrdered: vi.fn(),
				skipOrdered: vi.fn(),
			}),
			getVoiceConfig: () => ({
				ttsProvider: "browser",
				voice: "ko-KR",
			}),
			getScheduler: () => null,
			getBrowserTurnGeneration: () => 1,
			setSpeaking: vi.fn(),
			getLocalRefAudioB64: () => null,
			addCostEntry: vi.fn(),
			notifyLocalVoiceUnavailable: vi.fn(async () => {}),
			getBrowserSpeechPlanSource: () => null,
		});

		pipeline.sendSentence("안녕하세요 반갑습니다");
		await new Promise((r) => setTimeout(r, 10));

		expect(capturedUtterances.length).toBeGreaterThanOrEqual(1);
		expect(playSpeechTiming).toHaveBeenCalledTimes(1);
		const callArg = playSpeechTiming.mock.calls[0]?.[0];
		expect(callArg?.plan).toBeTruthy();
	});

	it("speakViaSpeechSynthesis() fires 0-RTT playSpeechTiming() immediately on utter.onstart even when session.ready never resolves", async () => {
		const playSpeechTiming = vi.fn().mockResolvedValue(true);
		const updateSpeechPlan = vi.fn();
		const setSpeakingVisual = vi.fn();

		class MockUtterance {
			text: string;
			lang = "ko-KR";
			onstart?: () => void;
			onend?: () => void;
			onerror?: () => void;
			onboundary?: (e: unknown) => void;
			constructor(text: string) {
				this.text = text;
			}
		}

		Object.defineProperty(globalThis, "SpeechSynthesisUtterance", {
			configurable: true,
			writable: true,
			value: MockUtterance,
		});
		Object.defineProperty(window, "speechSynthesis", {
			configurable: true,
			writable: true,
			value: {
				speak: vi.fn((u: MockUtterance) => {
					u.onstart?.();
				}),
				cancel: vi.fn(),
				resume: vi.fn(),
				getVoices: vi.fn(() => []),
			},
		});

		const neverResolvingReady = new Promise<null>(() => {
			// Intentionally pending forever to simulate a slow/stalled gateway
		});
		let nextSeq = 0;
		const pipeline = createSentenceTtsPipeline({
			generateRequestId: () => "req-slow-gw",
			reserveReveal: vi.fn(() => vi.fn()),
			getRenderer: () =>
				({
					hasAuthoredClip: () => false,
					playSpeechTiming,
					setSpeakingVisual,
					updateSpeechPlan,
					canPlaySpeechPlans: () => true,
				}) as never,
			beginCascadeJob: vi.fn(() => vi.fn()),
			setOutputStage: vi.fn(),
			getQueue: () => ({
				reserveSeq: vi.fn(() => nextSeq++),
				enqueueOrdered: vi.fn(),
				skipOrdered: vi.fn(),
			}),
			getVoiceConfig: () => ({
				ttsProvider: "browser",
				voice: "ko-KR",
			}),
			getScheduler: () => null,
			getBrowserTurnGeneration: () => 1,
			setSpeaking: vi.fn(),
			getLocalRefAudioB64: () => null,
			addCostEntry: vi.fn(),
			notifyLocalVoiceUnavailable: vi.fn(async () => {}),
			getBrowserSpeechPlanSource: () => () => ({
				ready: neverResolvingReady,
				boundary: () => null,
				end: () => null,
			}),
		});

		pipeline.sendSentence("게이트웨이가 느려도 립싱크는 즉시 시작합니다");
		await new Promise((r) => setTimeout(r, 10));

		expect(playSpeechTiming).toHaveBeenCalledTimes(1);
		expect(playSpeechTiming.mock.calls[0]?.[0]?.plan?.quality_mode).toBe(
			"browser-timed",
		);
		expect(updateSpeechPlan).not.toHaveBeenCalled();
	});
});
