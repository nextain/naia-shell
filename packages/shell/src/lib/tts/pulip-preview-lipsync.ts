import { useAvatarStore } from "../../stores/avatar";
import { useCascadeAvatarStore } from "../../stores/cascade-avatar";
import type { AvatarSpeechRenderer } from "../avatar/avatar-renderer";
import {
	buildAudioTimedSpeechPlanFromWords,
	type SpeechPlanUnitsWord,
	synthesizePronunciationWordsFromText,
} from "../avatar/nva-speech/browser-speech-plan";
import {
	type AudioPlaybackClock,
	isBrowserTimedPlan,
} from "../avatar/nva-speech/speech-timing";
import { loadConfig } from "../config";
import { resolveShellAvatarSelection } from "../config-seed";
import { getLocale } from "../i18n";
import { Logger } from "../logger";
import type { EmotionName } from "../vrm/expression";
import { createAudioVrmLipSync, type VrmLipSyncSource } from "../vrm/lip-sync";
import type { CustomBrowserVoiceEmotionPresetId } from "./custom-browser-voice-store";
import * as pulipTts from "./pulip-tts";

const TAG = "pulip-preview-lipsync";

export interface MappedAvatarEmotion {
	readonly emotion: EmotionName;
	readonly intensity: number;
}

export interface SpeakPulipPreviewOptions {
	text: string;
	voice?: string;
	locale?: string;
	emotionPreset?: CustomBrowserVoiceEmotionPresetId;
	/** Optional 4-axis PulipTTS emotion conditioning vector `[joy, anger, sadness, fear]`. */
	emotion?: readonly [number, number, number, number] | null;
	speed?: number;
	pitch?: number;
	range?: number;
	onPlaybackStart?: (playback: AudioPlaybackClock) => void;
	onDurationChange?: (durationSeconds: number) => void;
}

interface ActivePreviewState {
	generation: number;
	started: boolean;
	hadOverriddenEmotion: boolean;
	priorEmotion: EmotionName;
	renderer: AvatarSpeechRenderer | null;
	vrmSink: ((source: VrmLipSyncSource | null) => void) | null;
}

let previewGeneration = 0;
let activePreview: ActivePreviewState | null = null;

/**
 * Map a custom browser voice emotion preset to the shell avatar emotion + intensity.
 */
export function mapCustomVoicePresetToAvatarEmotion(
	preset?: CustomBrowserVoiceEmotionPresetId,
): MappedAvatarEmotion {
	switch (preset) {
		case "joy":
			return { emotion: "happy", intensity: 1 };
		case "anger":
			return { emotion: "angry", intensity: 1 };
		case "sadness":
			return { emotion: "sad", intensity: 1 };
		case "fear":
			return { emotion: "surprised", intensity: 1 };
		default:
			return { emotion: "neutral", intensity: 0 };
	}
}

export function getWebVrmLipSyncSink():
	| ((source: VrmLipSyncSource | null) => void)
	| null {
	if (resolveShellAvatarSelection(loadConfig()).avatarProvider !== "vrm") {
		return null;
	}
	return useAvatarStore.getState().setLipSyncSource;
}

function resolveActiveNvaRenderer(): AvatarSpeechRenderer | null {
	const renderer = useCascadeAvatarStore.getState().renderer;
	const config = loadConfig();
	return renderer?.modelId && renderer.modelId !== config?.nvaModel
		? null
		: renderer;
}

function resolvePronunciationWords(text: string): SpeechPlanUnitsWord[] {
	const words = synthesizePronunciationWordsFromText(text);
	if (words.length > 0) return words;
	const trimmed = text.trim();
	if (!trimmed) return [];
	return [
		{
			word: trimmed,
			char_start: 0,
			char_end: trimmed.length,
			units: ["vowel-open", "closed", "vowel-mid"],
		},
	];
}

function clearPreviewVisuals(state: ActivePreviewState): void {
	if (!state.started) return;
	(state.vrmSink ?? getWebVrmLipSyncSink())?.(null);
	(resolveActiveNvaRenderer() ?? state.renderer)?.setSpeakingVisual(false);
	useAvatarStore.getState().setSpeaking(false);
	if (state.hadOverriddenEmotion) {
		useAvatarStore.getState().setEmotion(state.priorEmotion);
	}
}

/**
 * Cancel any active PulipTTS Settings preview and cleanly restore avatar speaking/emotion state.
 * No-op if no preview is active (does not disturb live chat TTS).
 */
export function cancelPulipPreviewLipSync(): void {
	const prev = activePreview;
	if (!prev) return;
	previewGeneration += 1;
	activePreview = null;
	Logger.debug(TAG, "cancelPulipPreviewLipSync", {
		generation: prev.generation,
		started: prev.started,
	});
	pulipTts.cancelPulipTts();
	clearPreviewVisuals(prev);
}

/**
 * Speak a Settings voice/emotion preview through PulipTTS while driving live
 * NVA (`playSpeechTiming` / `updateSpeechPlan` / `setSpeakingVisual`) and
 * VRM (`createAudioVrmLipSync` -> `setLipSyncSource`) lip-sync.
 */
export async function speakPulipPreviewWithLipSync(
	options: SpeakPulipPreviewOptions,
): Promise<{ played: boolean }> {
	const prev = activePreview;
	if (prev) {
		clearPreviewVisuals(prev);
	}
	const myGen = ++previewGeneration;
	const priorEmotion = useAvatarStore.getState().currentEmotion;

	const previewState: ActivePreviewState = {
		generation: myGen,
		started: false,
		hadOverriddenEmotion: false,
		priorEmotion,
		renderer: null,
		vrmSink: null,
	};
	activePreview = previewState;

	const isCurrent = () => myGen === previewGeneration;
	const speechLocale =
		options.locale?.trim() ||
		getLocale() ||
		(typeof document !== "undefined" ? document.documentElement.lang : "") ||
		"ko-KR";
	const words = resolvePronunciationWords(options.text);
	const { emotion: avatarEmotion, intensity: avatarIntensity } =
		mapCustomVoicePresetToAvatarEmotion(options.emotionPreset);

	let playTimingReady = false;
	let pendingDurationSec: number | null = null;
	let lastDurationSec = 0;

	Logger.debug(TAG, "speakPulipPreviewWithLipSync start", {
		generation: myGen,
		voice: options.voice,
		locale: speechLocale,
		emotionPreset: options.emotionPreset ?? "neutral",
		avatarEmotion,
		wordCount: words.length,
	});

	const flushPendingPlanUpdate = () => {
		if (!isCurrent()) return;
		const nextDuration = pendingDurationSec;
		pendingDurationSec = null;
		if (nextDuration === null || nextDuration <= lastDurationSec) return;
		lastDurationSec = nextDuration;
		if (words.length > 0) {
			const updatedPlan = buildAudioTimedSpeechPlanFromWords({
				text: options.text,
				locale: speechLocale,
				words,
				durationSeconds: lastDurationSec,
			});
			if (updatedPlan && isBrowserTimedPlan(updatedPlan)) {
				(
					resolveActiveNvaRenderer() ?? previewState.renderer
				)?.updateSpeechPlan?.(updatedPlan);
			}
		}
		options.onDurationChange?.(lastDurationSec);
	};

	try {
		void resolveActiveNvaRenderer()
			?.warmSpeechAssets?.({ force: true })
			?.catch?.(() => {});
		return await pulipTts.speakWithPulipTts({
			text: options.text,
			voice: options.voice,
			...(options.speed !== undefined ? { speed: options.speed } : {}),
			...(options.pitch !== undefined ? { pitch: options.pitch } : {}),
			...(options.range !== undefined ? { range: options.range } : {}),
			...(options.emotion ? { emotion: options.emotion } : {}),
			onPlaybackStart: (playback) => {
				if (!isCurrent()) return;
				previewState.started = true;
				const renderer = resolveActiveNvaRenderer();
				const vrmSink = getWebVrmLipSyncSink();
				previewState.renderer = renderer;
				previewState.vrmSink = vrmSink;

				const initialDuration = playback.duration?.();
				if (
					typeof initialDuration === "number" &&
					Number.isFinite(initialDuration) &&
					initialDuration > 0
				) {
					lastDurationSec = initialDuration;
				}

				if (avatarEmotion !== "neutral") {
					previewState.hadOverriddenEmotion = true;
					useAvatarStore.getState().setEmotion(avatarEmotion);
				}

				if (renderer?.playSpeechTiming && words.length > 0) {
					const initialPlan = buildAudioTimedSpeechPlanFromWords({
						text: options.text,
						locale: speechLocale,
						words,
						durationSeconds: lastDurationSec > 0 ? lastDurationSec : undefined,
					});
					if (initialPlan && isBrowserTimedPlan(initialPlan)) {
						void Promise.resolve(
							renderer.playSpeechTiming({
								plan: initialPlan,
								clock: playback.clock,
								emotion: avatarEmotion,
								intensity: avatarIntensity,
							}),
						)
							.then(() => {
								playTimingReady = true;
								flushPendingPlanUpdate();
							})
							.catch(() => {});
					}
				}

				renderer?.setSpeakingVisual(true);
				useAvatarStore.getState().setSpeaking(true);
				if (vrmSink) {
					vrmSink(createAudioVrmLipSync(options.text, speechLocale, playback));
				}
				options.onPlaybackStart?.(playback);
			},
			onDurationChange: (nextDuration) => {
				if (!isCurrent()) return;
				if (!Number.isFinite(nextDuration) || nextDuration <= 0) return;
				if (!playTimingReady) {
					if (
						pendingDurationSec === null ||
						nextDuration > pendingDurationSec
					) {
						pendingDurationSec = nextDuration;
					}
					return;
				}
				if (nextDuration <= lastDurationSec) return;
				lastDurationSec = nextDuration;
				if (words.length > 0) {
					const updatedPlan = buildAudioTimedSpeechPlanFromWords({
						text: options.text,
						locale: speechLocale,
						words,
						durationSeconds: nextDuration,
					});
					if (updatedPlan && isBrowserTimedPlan(updatedPlan)) {
						(
							resolveActiveNvaRenderer() ?? previewState.renderer
						)?.updateSpeechPlan?.(updatedPlan);
					}
				}
				options.onDurationChange?.(nextDuration);
			},
		});
	} finally {
		if (isCurrent()) {
			if (activePreview?.generation === myGen) {
				activePreview = null;
			}
			clearPreviewVisuals(previewState);
		}
	}
}
