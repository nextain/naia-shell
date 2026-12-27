import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	type SpeechPlan,
	normalizeSpeechEmotion,
} from "../../avatar/nva-speech/speech-timing";
import type { EmotionName } from "../../vrm/expression";
import {
	resolvePulipEmotionVector,
	resolveUtteranceSpeechEmotion,
} from "../speech-emotion";

const {
	synthesizeMock,
	speakWithPulipTtsMock,
	cancelPulipTtsMock,
	shouldUsePulipMock,
	isPulipRuntimeSupportedMock,
} = vi.hoisted(() => ({
	synthesizeMock: vi.fn(),
	speakWithPulipTtsMock: vi.fn(),
	cancelPulipTtsMock: vi.fn(),
	shouldUsePulipMock: vi.fn(() => false),
	isPulipRuntimeSupportedMock: vi.fn(() => true),
}));

vi.mock("../synthesize", () => ({
	synthesizeTts: synthesizeMock,
}));

vi.mock("../pulip-tts", async (importOriginal) => {
	const actual = await importOriginal<typeof import("../pulip-tts")>();
	return {
		...actual,
		speakWithPulipTts: speakWithPulipTtsMock,
		cancelPulipTts: cancelPulipTtsMock,
		shouldUsePulipForBrowserTts: shouldUsePulipMock,
		isPulipRuntimeSupported: isPulipRuntimeSupportedMock,
	};
});

import {
	type CascadeSpeechRenderer,
	type OrderedTtsQueue,
	type SentenceTtsPipelineDeps,
	createSentenceTtsPipeline,
} from "../sentence-pipeline";

const flush = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

function makeAlignedPlan(text = "테스트 문장"): SpeechPlan {
	return {
		version: "1",
		text,
		quality_mode: "aligned",
		audio: { sha256: "a".repeat(64), duration_us: 1_000_000 },
		aligner: { provider: "mfa", version: "1", model_sha256: "b".repeat(64) },
		events: [{ unit: "aa", start_us: 0, end_us: 1_000_000 }],
	};
}

function makeDeps(overrides: Partial<SentenceTtsPipelineDeps> = {}) {
	let seqCounter = 0;
	let reqCounter = 0;
	const enqueued: Array<{
		seq: number;
		audioBase64: string;
		callbacks: Parameters<OrderedTtsQueue["enqueueOrdered"]>[2];
	}> = [];
	const queue = {
		reserveSeq: vi.fn(() => ++seqCounter),
		enqueueOrdered: vi.fn(
			(
				seq: number,
				audioBase64: string,
				callbacks: Parameters<OrderedTtsQueue["enqueueOrdered"]>[2],
			) => {
				enqueued.push({ seq, audioBase64, callbacks });
			},
		),
		skipOrdered: vi.fn(),
	};
	const deps: SentenceTtsPipelineDeps = {
		getVoiceConfig: () => ({ ttsProvider: "nextain", voice: "ko-KR-SunHi" }),
		getRenderer: () => null,
		getQueue: () => queue,
		getScheduler: () => null,
		generateRequestId: () => `req-${++reqCounter}`,
		reserveReveal: () => () => {},
		beginCascadeJob: () => () => {},
		setOutputStage: () => {},
		getBrowserTurnGeneration: () => 1,
		setSpeaking: vi.fn(),
		getLocalRefAudioB64: () => null,
		addCostEntry: vi.fn(),
		notifyLocalVoiceUnavailable: vi.fn(async () => {}),
		...overrides,
	};
	return { deps, queue, enqueued };
}

describe("normalizeSpeechEmotion", () => {
	it("defaults omitted or non-finite intensity to 1 and clamps to [0, 1]", () => {
		expect(normalizeSpeechEmotion({ emotion: "happy" })).toEqual({
			emotion: "happy",
			intensity: 1,
		});
		expect(
			normalizeSpeechEmotion({ emotion: "sad", intensity: Number.NaN }),
		).toEqual({
			emotion: "sad",
			intensity: 1,
		});
		expect(
			normalizeSpeechEmotion({ emotion: "angry", intensity: 2.5 }),
		).toEqual({
			emotion: "angry",
			intensity: 1,
		});
		expect(
			normalizeSpeechEmotion({ emotion: "surprised", intensity: 0.4 }),
		).toEqual({
			emotion: "surprised",
			intensity: 0.4,
		});
	});

	it("resolves intensity <= 0, missing emotion, or neutral to { emotion: 'neutral', intensity: 0 }", () => {
		expect(normalizeSpeechEmotion()).toEqual({
			emotion: "neutral",
			intensity: 0,
		});
		expect(normalizeSpeechEmotion({ emotion: "happy", intensity: 0 })).toEqual({
			emotion: "neutral",
			intensity: 0,
		});
		expect(
			normalizeSpeechEmotion({ emotion: "sad", intensity: -0.3 }),
		).toEqual({
			emotion: "neutral",
			intensity: 0,
		});
		expect(
			normalizeSpeechEmotion({ emotion: "neutral", intensity: 0.9 }),
		).toEqual({
			emotion: "neutral",
			intensity: 0,
		});
	});
});

describe("resolvePulipEmotionVector", () => {
	it("maps happy/angry/sad to axes 0/1/2 scaled by intensity", () => {
		expect(resolvePulipEmotionVector("happy")).toEqual([1, 0, 0, 0]);
		expect(resolvePulipEmotionVector("happy", 0.7)).toEqual([0.7, 0, 0, 0]);
		expect(resolvePulipEmotionVector("angry", 0.5)).toEqual([0, 0.5, 0, 0]);
		expect(resolvePulipEmotionVector("sad", 0.8)).toEqual([0, 0, 0.8, 0]);
		expect(resolvePulipEmotionVector("happy", 1.8)).toEqual([1, 0, 0, 0]);
	});

	it("NEVER maps surprised to fear, and maps think/neutral/zero-intensity to zeros", () => {
		expect(resolvePulipEmotionVector("surprised", 1)).toEqual([0, 0, 0, 0]);
		expect(resolvePulipEmotionVector("surprised", 0.9)).toEqual([0, 0, 0, 0]);
		expect(resolvePulipEmotionVector("think", 1)).toEqual([0, 0, 0, 0]);
		expect(resolvePulipEmotionVector("neutral", 1)).toEqual([0, 0, 0, 0]);
		expect(resolvePulipEmotionVector("happy", 0)).toEqual([0, 0, 0, 0]);
		expect(resolvePulipEmotionVector(null, 1)).toEqual([0, 0, 0, 0]);
	});
});

describe("resolveUtteranceSpeechEmotion", () => {
	it("extracts inline tags, normalizes think to neutral, and preserves surprised for NVA", () => {
		expect(resolveUtteranceSpeechEmotion("[HAPPY] 반가워요!", "sad", 0.8)).toEqual(
			{
				emotion: "happy",
				intensity: 0.8,
				pulipVector: [0.8, 0, 0, 0],
			},
		);

		expect(
			resolveUtteranceSpeechEmotion("[SURPRISED] 정말요?!", "happy", 0.75),
		).toEqual({
			emotion: "surprised",
			intensity: 0.75,
			pulipVector: [0, 0, 0, 0],
		});

		expect(resolveUtteranceSpeechEmotion("[THINK] 음...", "happy", 1)).toEqual({
			emotion: "neutral",
			intensity: 0,
			pulipVector: [0, 0, 0, 0],
		});
	});

	it("falls back to fallbackEmotion when sentence has no inline tag", () => {
		expect(resolveUtteranceSpeechEmotion("그냥 평범한 문장", "sad", 0.6)).toEqual(
			{
				emotion: "sad",
				intensity: 0.6,
				pulipVector: [0, 0, 0.6, 0],
			},
		);
		expect(resolveUtteranceSpeechEmotion("그냥 평범한 문장", "think")).toEqual({
			emotion: "neutral",
			intensity: 0,
			pulipVector: [0, 0, 0, 0],
		});
	});
});

describe("SentenceTtsPipeline emotion wiring", () => {
	beforeEach(() => {
		vi.clearAllMocks();
		shouldUsePulipMock.mockReturnValue(false);
		isPulipRuntimeSupportedMock.mockReturnValue(true);
	});

	afterEach(() => {
		vi.restoreAllMocks();
	});

	it("forwards locked pulipVector to speakWithPulipTts and { emotion, intensity } to playSpeechTiming", async () => {
		shouldUsePulipMock.mockReturnValue(true);
		let resolvePulip!: (value: { played: boolean; cancelled: boolean }) => void;
		speakWithPulipTtsMock.mockImplementation((opts) => {
			opts.onPlaybackStart?.({
				clock: () => 0.1,
				duration: () => 1.2,
			});
			return new Promise((resolve) => {
				resolvePulip = resolve;
			});
		});

		const setEmotion = vi.fn();
		const playSpeechTiming = vi.fn(async () => true);
		const renderer: CascadeSpeechRenderer = {
			hasAuthoredClip: () => false,
			playAuthoredClip: vi.fn(async () => {}),
			setSpeakingVisual: vi.fn(),
			playSpeechTiming,
			setEmotion,
		};

		let storeEmotion: EmotionName = "happy";
		const setCurrentEmotion = vi.fn((e: EmotionName) => {
			storeEmotion = e;
		});
		const { deps } = makeDeps({
			getVoiceConfig: () => ({ ttsProvider: "browser", voice: "ko-KR" }),
			getRenderer: () => renderer,
			getCurrentEmotion: () => storeEmotion,
			setCurrentEmotion,
		});

		const pipeline = createSentenceTtsPipeline(deps);
		pipeline.sendSentence("안녕하세요 반가워요!", { intensity: 0.85 });
		await flush();

		expect(speakWithPulipTtsMock).toHaveBeenCalledWith(
			expect.objectContaining({
				emotion: [0.85, 0, 0, 0],
			}),
		);
		expect(playSpeechTiming).toHaveBeenCalledWith(
			expect.objectContaining({
				emotion: "happy",
				intensity: 0.85,
			}),
		);
		expect(setEmotion).toHaveBeenCalledWith("happy", 0.85);

		// Global store change mid-speech must NOT alter the locked utterance or prevent final reset.
		storeEmotion = "angry";
		resolvePulip({ played: true, cancelled: false });
		await flush();

		expect(setEmotion).toHaveBeenLastCalledWith("neutral", 0);
		expect(setCurrentEmotion).toHaveBeenLastCalledWith("neutral");
	});

	it("passes { emotion, intensity } to prepareSpeechTiming and prefetchSpeechTiming", async () => {
		synthesizeMock.mockResolvedValue({ audioBase64: "QUJD" });
		const preparedPlay = vi.fn(async () => true);
		const prefetchedPlay = vi.fn(async () => true);
		const prepareSpeechTiming = vi.fn(async () => ({ play: preparedPlay }));
		const prefetchSpeechTiming = vi.fn(async () => ({ play: prefetchedPlay }));
		const setEmotion = vi.fn();
		const renderer: CascadeSpeechRenderer = {
			hasAuthoredClip: () => false,
			playAuthoredClip: vi.fn(async () => {}),
			setSpeakingVisual: vi.fn(),
			canPlaySpeechPlans: () => true,
			playSpeechTiming: vi.fn(async () => true),
			prepareSpeechTiming,
			prefetchSpeechTiming,
			setEmotion,
		};

		let storeEmotion: EmotionName = "happy";
		const { deps, enqueued } = makeDeps({
			getRenderer: () => renderer,
			getAlignedSpeechPlanSource: () => async (req) => makeAlignedPlan(req.text),
			getCurrentEmotion: () => storeEmotion,
		});

		const pipeline = createSentenceTtsPipeline(deps);
		// Sentence 1 locked as happy (from store)
		pipeline.sendSentence("첫 번째 문장입니다.", { intensity: 0.7 });
		// Sentence 2 locked as surprised (from inline tag)
		pipeline.sendSentence("[SURPRISED] 두 번째 문장이에요!", { intensity: 0.9 });
		await flush();

		// Mutate global store after sendSentence — locked emotions must remain intact.
		storeEmotion = "angry";

		expect(enqueued).toHaveLength(2);
		await enqueued[0]!.callbacks.beforePlayback?.();
		expect(prepareSpeechTiming).toHaveBeenCalledWith(
			expect.objectContaining({ quality_mode: "aligned" }),
			{ emotion: "happy", intensity: 0.7 },
		);

		// Starting sentence 1 triggers standby prefetch for sentence 2 with sentence 2's locked emotion!
		enqueued[0]!.callbacks.onPlaybackStart({ clock: () => 0 });
		await flush();
		expect(setEmotion).toHaveBeenCalledWith("happy", 0.7);
		expect(prefetchSpeechTiming).toHaveBeenCalledWith(
			expect.objectContaining({ quality_mode: "aligned" }),
			{ emotion: "surprised", intensity: 0.9 },
		);
	});

	it("prevents consecutive utterance A's late end/cancel from clobbering B's emotion, and resets on B's end", async () => {
		synthesizeMock.mockResolvedValue({ audioBase64: "QUJD" });
		const setEmotion = vi.fn();
		const setCurrentEmotion = vi.fn();
		const renderer: CascadeSpeechRenderer = {
			hasAuthoredClip: () => false,
			playAuthoredClip: vi.fn(async () => {}),
			setSpeakingVisual: vi.fn(),
			playSpeechTiming: vi.fn(async () => true),
			setEmotion,
		};

		const { deps, enqueued } = makeDeps({
			getRenderer: () => renderer,
			getAlignedSpeechPlanSource: () => async (req) => makeAlignedPlan(req.text),
			setCurrentEmotion,
		});

		const pipeline = createSentenceTtsPipeline(deps);
		pipeline.sendSentence("[HAPPY] 첫 번째 발화입니다.");
		pipeline.sendSentence("[SAD] 두 번째 발화입니다.");
		await flush();

		expect(enqueued).toHaveLength(2);
		const [first, second] = enqueued;

		// A starts
		first!.callbacks.onPlaybackStart({ clock: () => 0 });
		await flush();
		expect(setEmotion).toHaveBeenLastCalledWith("happy", 1);

		// B starts before A's late onPlaybackEnd arrives
		second!.callbacks.onPlaybackStart({ clock: () => 0 });
		await flush();
		expect(setEmotion).toHaveBeenLastCalledWith("sad", 1);

		// A's late end MUST NOT reset B's emotion
		setEmotion.mockClear();
		setCurrentEmotion.mockClear();
		first!.callbacks.onPlaybackEnd?.();
		expect(setEmotion).not.toHaveBeenCalled();
		expect(setCurrentEmotion).not.toHaveBeenCalled();

		// B's final end resets to neutral
		second!.callbacks.onPlaybackEnd?.();
		expect(setEmotion).toHaveBeenCalledWith("neutral", 0);
		expect(setCurrentEmotion).toHaveBeenCalledWith("neutral");
	});

	it("resets active utterance to neutral on interrupt/dispose without throwing on legacy renderers lacking setEmotion", async () => {
		synthesizeMock.mockResolvedValue({ audioBase64: "QUJD" });
		const setCurrentEmotion = vi.fn();
		// Legacy renderer without setEmotion
		const legacyRenderer: CascadeSpeechRenderer = {
			hasAuthoredClip: () => false,
			playAuthoredClip: vi.fn(async () => {}),
			setSpeakingVisual: vi.fn(),
			playSpeechTiming: vi.fn(async () => true),
		};

		const { deps, enqueued } = makeDeps({
			getRenderer: () => legacyRenderer,
			getAlignedSpeechPlanSource: () => async (req) => makeAlignedPlan(req.text),
			setCurrentEmotion,
		});

		const pipeline = createSentenceTtsPipeline(deps);
		pipeline.sendSentence("[ANGRY] 중단될 발화입니다.");
		await flush();

		enqueued[0]!.callbacks.onPlaybackStart({ clock: () => 0 });
		await flush();

		expect(() => pipeline.interrupt()).not.toThrow();
		expect(setCurrentEmotion).toHaveBeenCalledWith("neutral");

		// Second utterance with setEmotion renderer + dispose()
		const setEmotion = vi.fn();
		const modernRenderer: CascadeSpeechRenderer = {
			...legacyRenderer,
			setEmotion,
		};
		const { deps: deps2, enqueued: enqueued2 } = makeDeps({
			getRenderer: () => modernRenderer,
			getAlignedSpeechPlanSource: () => async (req) => makeAlignedPlan(req.text),
			setCurrentEmotion,
		});
		setCurrentEmotion.mockClear();
		const pipeline2 = createSentenceTtsPipeline(deps2);
		pipeline2.sendSentence("[HAPPY] 정리될 발화입니다.");
		await flush();

		enqueued2[0]!.callbacks.onPlaybackStart({ clock: () => 0 });
		await flush();
		expect(setEmotion).toHaveBeenCalledWith("happy", 1);

		pipeline2.dispose();
		expect(setEmotion).toHaveBeenLastCalledWith("neutral", 0);
		expect(setCurrentEmotion).toHaveBeenLastCalledWith("neutral");
	});
});
