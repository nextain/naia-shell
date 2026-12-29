// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useAvatarStore } from "../../../stores/avatar";
import { useCascadeAvatarStore } from "../../../stores/cascade-avatar";
import type { AvatarSpeechRenderer } from "../../avatar/avatar-renderer";
import type { AudioPlaybackClock } from "../../avatar/nva-speech/speech-timing";
import { validateSpeechPlan } from "../../avatar/nva-speech/vendor/speech-plan.js";
import { setLocale } from "../../i18n";
import {
	cancelPulipPreviewLipSync,
	mapCustomVoicePresetToAvatarEmotion,
	speakPulipPreviewWithLipSync,
} from "../pulip-preview-lipsync";
import * as pulipTts from "../pulip-tts";

function createMockPlayback(
	initialDuration = 1.2,
	initialTime = 0.25,
	level = 0.22,
): {
	playback: AudioPlaybackClock;
	setTime: (t: number) => void;
	setDuration: (d: number) => void;
} {
	let currentTime = initialTime;
	let duration = initialDuration;
	return {
		playback: {
			clock: () => currentTime,
			duration: () => duration,
			readSpeechLevel: () => level,
		},
		setTime: (t) => {
			currentTime = t;
		},
		setDuration: (d) => {
			duration = d;
		},
	};
}

function createMockRenderer(
	overrides: Partial<AvatarSpeechRenderer> = {},
) {
	const setSpeakingVisual = vi.fn<(active: boolean) => void>();
	const playSpeechTiming = vi
		.fn<NonNullable<AvatarSpeechRenderer["playSpeechTiming"]>>()
		.mockResolvedValue(true);
	const updateSpeechPlan = vi
		.fn<NonNullable<AvatarSpeechRenderer["updateSpeechPlan"]>>()
		.mockReturnValue(true);
	const renderer: AvatarSpeechRenderer = {
		hasAuthoredClip: () => false,
		playAuthoredClip: vi.fn().mockResolvedValue(undefined),
		setSpeakingVisual,
		playSpeechTiming,
		updateSpeechPlan,
		setVoice: vi.fn().mockResolvedValue(true),
		interrupt: vi.fn(),
		stop: vi.fn(),
		...overrides,
	};
	return Object.assign(renderer, {
		setSpeakingVisual,
		playSpeechTiming:
			(overrides.playSpeechTiming as typeof playSpeechTiming | undefined) ??
			playSpeechTiming,
		updateSpeechPlan:
			(overrides.updateSpeechPlan as typeof updateSpeechPlan | undefined) ??
			updateSpeechPlan,
	});
}

describe("pulip-preview-lipsync", () => {
	beforeEach(async () => {
		localStorage.clear();
		sessionStorage.clear();
		await setLocale("ko");
		useCascadeAvatarStore.setState(useCascadeAvatarStore.getInitialState());
		useAvatarStore.setState({
			currentEmotion: "neutral",
			isSpeaking: false,
			lipSyncSource: null,
		});
	});

	afterEach(() => {
		cancelPulipPreviewLipSync();
		vi.restoreAllMocks();
		localStorage.clear();
		sessionStorage.clear();
	});

	it("maps custom voice emotion presets to avatar emotions and intensities", () => {
		expect(mapCustomVoicePresetToAvatarEmotion("joy")).toEqual({
			emotion: "happy",
			intensity: 1,
		});
		expect(mapCustomVoicePresetToAvatarEmotion("anger")).toEqual({
			emotion: "angry",
			intensity: 1,
		});
		expect(mapCustomVoicePresetToAvatarEmotion("sadness")).toEqual({
			emotion: "sad",
			intensity: 1,
		});
		expect(mapCustomVoicePresetToAvatarEmotion("fear")).toEqual({
			emotion: "surprised",
			intensity: 1,
		});
		expect(mapCustomVoicePresetToAvatarEmotion("neutral")).toEqual({
			emotion: "neutral",
			intensity: 0,
		});
		expect(mapCustomVoicePresetToAvatarEmotion(undefined)).toEqual({
			emotion: "neutral",
			intensity: 0,
		});
	});

	it.each([
		{ preset: "joy" as const, expectedEmotion: "happy", expectedIntensity: 1 },
		{
			preset: "sadness" as const,
			expectedEmotion: "sad",
			expectedIntensity: 1,
		},
		{
			preset: "anger" as const,
			expectedEmotion: "angry",
			expectedIntensity: 1,
		},
		{
			preset: "fear" as const,
			expectedEmotion: "surprised",
			expectedIntensity: 1,
		},
		{
			preset: "neutral" as const,
			expectedEmotion: "neutral",
			expectedIntensity: 0,
		},
	])(
		"drives NVA playSpeechTiming with browser-timed plan, clock, and mapped emotion ($preset -> $expectedEmotion)",
		async ({ preset, expectedEmotion, expectedIntensity }) => {
			const renderer = createMockRenderer();
			useCascadeAvatarStore.getState().setRenderer(renderer);
			const { playback } = createMockPlayback(1.1);

			let emotionDuringPlayback: string | null = null;
			let speakingDuringPlayback = false;
			vi.spyOn(pulipTts, "speakWithPulipTts").mockImplementation(
				async (opts) => {
					opts.onPlaybackStart?.(playback);
					emotionDuringPlayback = useAvatarStore.getState().currentEmotion;
					speakingDuringPlayback = useAvatarStore.getState().isSpeaking;
					return { played: true };
				},
			);

			const res = await speakPulipPreviewWithLipSync({
				text: "안녕하세요 반갑습니다.",
				voice: "custom:b1:0",
				locale: "ko",
				emotionPreset: preset,
			});

			expect(res).toEqual({ played: true });
			expect(renderer.playSpeechTiming).toHaveBeenCalledTimes(1);
			const timingArg = renderer.playSpeechTiming.mock.calls[0]![0];
			expect(timingArg.plan.quality_mode).toBe("browser-timed");
			expect(validateSpeechPlan(timingArg.plan).ok).toBe(true);
			expect(timingArg.clock).toBe(playback.clock);
			expect(timingArg.emotion).toBe(expectedEmotion);
			expect(timingArg.intensity).toBe(expectedIntensity);
			expect(renderer.setSpeakingVisual).toHaveBeenNthCalledWith(1, true);
			expect(renderer.setSpeakingVisual).toHaveBeenLastCalledWith(false);
			expect(speakingDuringPlayback).toBe(true);
			expect(emotionDuringPlayback).toBe(expectedEmotion);
			expect(useAvatarStore.getState().isSpeaking).toBe(false);
			expect(useAvatarStore.getState().currentEmotion).toBe("neutral");
		},
	);

	it("calls renderer.updateSpeechPlan on onDurationChange both after and queued before playSpeechTiming resolves", async () => {
		let resolveTiming!: (ok: boolean) => void;
		const timingPromise = new Promise<boolean>((resolve) => {
			resolveTiming = resolve;
		});
		const renderer = createMockRenderer({
			playSpeechTiming: vi.fn(() => timingPromise),
		});
		useCascadeAvatarStore.getState().setRenderer(renderer);
		const { playback } = createMockPlayback(0.8);

		let finishSpeak!: () => void;
		const speakDone = new Promise<void>((resolve) => {
			finishSpeak = resolve;
		});
		let capturedOnDurationChange: ((d: number) => void) | undefined;

		vi.spyOn(pulipTts, "speakWithPulipTts").mockImplementation(async (opts) => {
			capturedOnDurationChange = opts.onDurationChange;
			opts.onPlaybackStart?.(playback);
			// Fire duration change BEFORE playSpeechTiming resolves
			opts.onDurationChange?.(1.6);
			await speakDone;
			return { played: true };
		});

		const onDurationChangeSpy = vi.fn();
		const previewPromise = speakPulipPreviewWithLipSync({
			text: "안녕하세요 테스트 문장입니다.",
			voice: "pulip",
			locale: "ko",
			onDurationChange: onDurationChangeSpy,
		});

		// Should not call updateSpeechPlan yet because playSpeechTiming is still pending
		expect(renderer.updateSpeechPlan).not.toHaveBeenCalled();
		expect(onDurationChangeSpy).not.toHaveBeenCalled();

		// Resolve playSpeechTiming -> queued 1.6s update flushes immediately
		resolveTiming(true);
		await vi.waitFor(() => {
			expect(renderer.updateSpeechPlan).toHaveBeenCalledTimes(1);
		});
		expect(
			renderer.updateSpeechPlan.mock.calls[0]![0].audio.duration_us,
		).toBeGreaterThanOrEqual(1_550_000);
		expect(onDurationChangeSpy).toHaveBeenCalledTimes(1);
		expect(onDurationChangeSpy).toHaveBeenLastCalledWith(1.6);

		// Subsequent duration change after playSpeechTiming is ready updates immediately
		capturedOnDurationChange?.(2.4);
		expect(renderer.updateSpeechPlan).toHaveBeenCalledTimes(2);
		expect(
			renderer.updateSpeechPlan.mock.calls[1]![0].audio.duration_us,
		).toBeGreaterThanOrEqual(2_350_000);
		expect(onDurationChangeSpy).toHaveBeenCalledTimes(2);
		expect(onDurationChangeSpy).toHaveBeenLastCalledWith(2.4);

		finishSpeak();
		await previewPromise;
		expect(renderer.setSpeakingVisual).toHaveBeenLastCalledWith(false);
	});

	it("attaches AudioPlaybackClock-backed VRM lip-sync source and clears to null on finish and error", async () => {
		localStorage.setItem(
			"naia-config",
			JSON.stringify({ avatarProvider: "vrm", vrmModel: "/models/custom.vrm" }),
		);
		const { playback, setTime } = createMockPlayback(1.2, 0.25, 0.25);

		let maxWeightDuringSpeech = 0;
		vi.spyOn(pulipTts, "speakWithPulipTts").mockImplementationOnce(
			async (opts) => {
				opts.onPlaybackStart?.(playback);
				const src = useAvatarStore.getState().lipSyncSource;
				expect(typeof src).toBe("function");
				for (const t of [0.15, 0.3, 0.45, 0.6]) {
					setTime(t);
					const pose = src!();
					if (pose && pose.weight > maxWeightDuringSpeech) {
						maxWeightDuringSpeech = pose.weight;
					}
				}
				return { played: true };
			},
		);

		await speakPulipPreviewWithLipSync({
			text: "안녕하세요 반갑습니다.",
			voice: "pulip",
			locale: "ko",
		});

		expect(maxWeightDuringSpeech).toBeGreaterThan(0.05);
		expect(useAvatarStore.getState().lipSyncSource).toBeNull();
		expect(useAvatarStore.getState().isSpeaking).toBe(false);

		// Also verify cleanup on error
		vi.spyOn(pulipTts, "speakWithPulipTts").mockImplementationOnce(
			async (opts) => {
				opts.onPlaybackStart?.(playback);
				expect(typeof useAvatarStore.getState().lipSyncSource).toBe("function");
				throw new Error("synth error");
			},
		);

		await expect(
			speakPulipPreviewWithLipSync({
				text: "오류 테스트",
				voice: "pulip",
				locale: "ko",
			}),
		).rejects.toThrow("synth error");

		expect(useAvatarStore.getState().lipSyncSource).toBeNull();
		expect(useAvatarStore.getState().isSpeaking).toBe(false);
	});

	it("prevents stale overlapping preview finally from clearing newer preview speaking visual", async () => {
		const renderer = createMockRenderer();
		useCascadeAvatarStore.getState().setRenderer(renderer);
		const { playback: pb1 } = createMockPlayback(1.0);
		const { playback: pb2 } = createMockPlayback(1.2);

		let resolveFirst!: () => void;
		let resolveSecond!: () => void;

		vi.spyOn(pulipTts, "speakWithPulipTts")
			.mockImplementationOnce(async (opts) => {
				opts.onPlaybackStart?.(pb1);
				await new Promise<void>((r) => {
					resolveFirst = r;
				});
				return { played: true };
			})
			.mockImplementationOnce(async (opts) => {
				opts.onPlaybackStart?.(pb2);
				await new Promise<void>((r) => {
					resolveSecond = r;
				});
				return { played: true };
			});

		const p1 = speakPulipPreviewWithLipSync({
			text: "첫 번째 미리듣기",
			voice: "custom:b1:0",
			emotionPreset: "joy",
		});

		expect(useAvatarStore.getState().isSpeaking).toBe(true);
		expect(useAvatarStore.getState().currentEmotion).toBe("happy");

		// Launch second preview before first finishes
		const p2 = speakPulipPreviewWithLipSync({
			text: "두 번째 미리듣기",
			voice: "custom:b1:0",
			emotionPreset: "sadness",
		});

		expect(useAvatarStore.getState().currentEmotion).toBe("sad");
		renderer.setSpeakingVisual.mockClear();

		// Finish first (stale) preview -> MUST NOT clear speaking visual or restore emotion
		resolveFirst();
		await p1;

		expect(renderer.setSpeakingVisual).not.toHaveBeenCalledWith(false);
		expect(useAvatarStore.getState().isSpeaking).toBe(true);
		expect(useAvatarStore.getState().currentEmotion).toBe("sad");

		// Finish second (active) preview -> clears speaking visual and restores original "neutral"
		resolveSecond();
		await p2;

		expect(renderer.setSpeakingVisual).toHaveBeenLastCalledWith(false);
		expect(useAvatarStore.getState().isSpeaking).toBe(false);
		expect(useAvatarStore.getState().currentEmotion).toBe("neutral");
	});

	it("restores baseline emotion immediately when an emotion preview (joy) is superseded by a neutral/built-in preview", async () => {
		const renderer = createMockRenderer();
		useCascadeAvatarStore.getState().setRenderer(renderer);
		const { playback: pb1 } = createMockPlayback(1.0);
		const { playback: pb2 } = createMockPlayback(1.1);

		let resolveFirst!: () => void;
		let resolveSecond!: () => void;

		vi.spyOn(pulipTts, "speakWithPulipTts")
			.mockImplementationOnce(async (opts) => {
				opts.onPlaybackStart?.(pb1);
				await new Promise<void>((r) => {
					resolveFirst = r;
				});
				return { played: true };
			})
			.mockImplementationOnce(async (opts) => {
				opts.onPlaybackStart?.(pb2);
				await new Promise<void>((r) => {
					resolveSecond = r;
				});
				return { played: true };
			});

		const p1 = speakPulipPreviewWithLipSync({
			text: "기쁨 미리듣기",
			voice: "custom:b1:0",
			emotionPreset: "joy",
		});
		expect(useAvatarStore.getState().currentEmotion).toBe("happy");
		expect(useAvatarStore.getState().isSpeaking).toBe(true);

		// Supersede with neutral / built-in preview -> must immediately restore "neutral" (never stay stuck on "happy")
		const p2 = speakPulipPreviewWithLipSync({
			text: "기본 중립 미리듣기",
			voice: "baram",
			emotionPreset: "neutral",
		});
		expect(useAvatarStore.getState().currentEmotion).toBe("neutral");
		expect(useAvatarStore.getState().isSpeaking).toBe(true);

		resolveFirst();
		await p1;
		expect(useAvatarStore.getState().currentEmotion).toBe("neutral");
		expect(useAvatarStore.getState().isSpeaking).toBe(true);

		resolveSecond();
		await p2;
		expect(useAvatarStore.getState().currentEmotion).toBe("neutral");
		expect(useAvatarStore.getState().isSpeaking).toBe(false);
		expect(renderer.setSpeakingVisual).toHaveBeenLastCalledWith(false);
	});

	it("cleans up speaking visual, VRM lipSyncSource, and emotion when superseding preview rejects before onPlaybackStart", async () => {
		localStorage.setItem(
			"naia-config",
			JSON.stringify({ avatarProvider: "vrm", vrmModel: "/models/custom.vrm" }),
		);
		const renderer = createMockRenderer();
		useCascadeAvatarStore.getState().setRenderer(renderer);
		const { playback: pb1 } = createMockPlayback(1.2);

		let resolveFirst!: () => void;

		vi.spyOn(pulipTts, "speakWithPulipTts")
			.mockImplementationOnce(async (opts) => {
				opts.onPlaybackStart?.(pb1);
				await new Promise<void>((r) => {
					resolveFirst = r;
				});
				return { played: true };
			})
			.mockImplementationOnce(async () => {
				throw new Error("superseding preview failed before playback start");
			});

		const p1 = speakPulipPreviewWithLipSync({
			text: "첫 번째 활성 미리듣기",
			voice: "custom:b1:0",
			emotionPreset: "joy",
		});
		expect(useAvatarStore.getState().isSpeaking).toBe(true);
		expect(useAvatarStore.getState().currentEmotion).toBe("happy");
		expect(typeof useAvatarStore.getState().lipSyncSource).toBe("function");

		// Superseding preview fails before onPlaybackStart -> previous preview visuals MUST already be cleaned up
		await expect(
			speakPulipPreviewWithLipSync({
				text: "실패하는 두 번째 미리듣기",
				voice: "pulip",
			}),
		).rejects.toThrow("superseding preview failed before playback start");

		expect(useAvatarStore.getState().isSpeaking).toBe(false);
		expect(useAvatarStore.getState().lipSyncSource).toBeNull();
		expect(useAvatarStore.getState().currentEmotion).toBe("neutral");
		expect(renderer.setSpeakingVisual).toHaveBeenLastCalledWith(false);

		resolveFirst();
		await p1;
		expect(useAvatarStore.getState().isSpeaking).toBe(false);
		expect(useAvatarStore.getState().lipSyncSource).toBeNull();
		expect(useAvatarStore.getState().currentEmotion).toBe("neutral");
	});

	it("cancelPulipPreviewLipSync cancels active preview and restores speaking/emotion state", async () => {
		const renderer = createMockRenderer();
		useCascadeAvatarStore.getState().setRenderer(renderer);
		const { playback } = createMockPlayback(1.5);
		const cancelSpy = vi
			.spyOn(pulipTts, "cancelPulipTts")
			.mockImplementation(() => {});

		let resolveSpeak!: () => void;
		vi.spyOn(pulipTts, "speakWithPulipTts").mockImplementation(async (opts) => {
			opts.onPlaybackStart?.(playback);
			await new Promise<void>((r) => {
				resolveSpeak = r;
			});
			return { played: false };
		});

		const p = speakPulipPreviewWithLipSync({
			text: "취소 테스트",
			voice: "custom:b1:0",
			emotionPreset: "anger",
		});

		expect(useAvatarStore.getState().isSpeaking).toBe(true);
		expect(useAvatarStore.getState().currentEmotion).toBe("angry");

		cancelPulipPreviewLipSync();

		expect(cancelSpy).toHaveBeenCalledTimes(1);
		expect(renderer.setSpeakingVisual).toHaveBeenLastCalledWith(false);
		expect(useAvatarStore.getState().isSpeaking).toBe(false);
		expect(useAvatarStore.getState().currentEmotion).toBe("neutral");

		resolveSpeak();
		await p;
	});

	it("warms NVA speech assets in parallel immediately when speakPulipPreviewWithLipSync starts (before onPlaybackStart)", async () => {
		const callOrder: string[] = [];
		const warmSpeechAssets = vi.fn(async () => {
			callOrder.push("warmSpeechAssets");
		});
		const renderer = createMockRenderer({ warmSpeechAssets });
		useCascadeAvatarStore.getState().setRenderer(renderer);
		const { playback } = createMockPlayback(1.2);

		let resolveSpeak!: () => void;
		vi.spyOn(pulipTts, "speakWithPulipTts").mockImplementation(async (opts) => {
			callOrder.push("speakWithPulipTts");
			expect(warmSpeechAssets).toHaveBeenCalledTimes(1);
			expect(warmSpeechAssets).toHaveBeenCalledWith({ force: true });
			await new Promise<void>((r) => {
				resolveSpeak = r;
			});
			callOrder.push("onPlaybackStart");
			opts.onPlaybackStart?.(playback);
			return { played: true };
		});

		const p = speakPulipPreviewWithLipSync({
			text: "모바일 워밍업 테스트",
			voice: "pulip",
			locale: "ko",
		});

		expect(warmSpeechAssets).toHaveBeenCalledTimes(1);
		expect(warmSpeechAssets).toHaveBeenCalledWith({ force: true });
		expect(callOrder).toEqual(["warmSpeechAssets", "speakWithPulipTts"]);

		resolveSpeak();
		await p;
		expect(callOrder).toEqual([
			"warmSpeechAssets",
			"speakWithPulipTts",
			"onPlaybackStart",
		]);
	});
});
