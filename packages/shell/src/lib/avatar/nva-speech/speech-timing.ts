/**
 * NVA speech timing contract for the Shell (naia-shell#760).
 *
 * Source of truth: alpha-adk docs/developer/product/studio/nva-lipsync-sot.md
 * (sections 5 and 8). The Shell only plays two plan kinds through the
 * canonical SpeechPlayer (vendor/, byte-identical to naia-video-avatar):
 *
 *  - "aligned": a plan made for the exact sound the Shell is playing (Shell
 *    TTS, whole WAV/MP3 or streamed PCM). It is driven by that sound's own
 *    playback position (`AudioPlaybackClock`). Timers and character-count
 *    clocks are not audio clocks and must never drive an aligned plan.
 *  - "browser-timed": browser/system speechSynthesis has no readable sound,
 *    so the plan is driven by time since the utterance started and revised on
 *    every `boundary` event (`updateSpeechPlan`).
 *
 * Plan generation is not done in the Shell. Aligned plans come from the
 * gateway (`gateway-aligned-plan.ts`: POST /v1/studio/speech-plan, source
 * kind `shell_audio`, the same MFA route the studio uses). Browser-timed plans
 * come from the shared browser plan builder (moves to naia-video-avatar after
 * the web eSpeak correction). Without a plan the avatar stays on its idle
 * clip while speaking (no approximation, no mouth loop).
 */
import type { PcmStreamSource } from "../../voice/audio-queue";
import type { EmotionName } from "../../vrm/expression";
import type { SpeechPlan } from "./vendor/speech-plan.js";

export type { SpeechPlan } from "./vendor/speech-plan.js";

/** Returns the playback position, in seconds, of the sound actually playing. */
export type SpeechClock = () => number;

/** Handed to a per-sentence onPlaybackStart by the AudioQueue. */
export interface AudioPlaybackClock {
	/** Playback position of this sentence's sound (seconds, >= 0). */
	clock: SpeechClock;
	/** Duration and signal level available when measuring a queued voice clip. */
	duration?: SpeechClock;
	readSpeechLevel?: () => number;
}

/** A plan already loaded into the canonical player, waiting for its sound. */
export interface PreparedSpeech {
	/** Start drawing on `clock`, the playback position of the plan's sound. */
	play(clock: SpeechClock): Promise<boolean>;
}

export interface SpeechEmotionOptions {
	emotion?: EmotionName;
	/** Expression intensity in [0, 1]; omitted defaults to 1, 0 resolves to neutral. */
	intensity?: number;
}

export interface AvatarSpeechTiming extends SpeechEmotionOptions {
	plan: SpeechPlan;
	clock: SpeechClock;
}

/**
 * Normalize optional speech emotion/intensity to a canonical pair.
 * Clamps intensity to [0, 1] (non-finite / omitted defaults to 1);
 * intensity <= 0 or missing/neutral emotion resolves to { emotion: "neutral", intensity: 0 }.
 */
export function normalizeSpeechEmotion(options?: SpeechEmotionOptions): {
	emotion: EmotionName;
	intensity: number;
} {
	const emotion = options?.emotion;
	if (!emotion || emotion === "neutral") {
		return { emotion: "neutral", intensity: 0 };
	}
	const rawIntensity = options.intensity;
	const intensity =
		typeof rawIntensity === "number" && Number.isFinite(rawIntensity)
			? Math.min(1, Math.max(0, rawIntensity))
			: 1;
	if (intensity <= 0) {
		return { emotion: "neutral", intensity: 0 };
	}
	return { emotion, intensity };
}

/** What an aligned plan source receives for one Shell TTS sentence. */
export type AlignedSpeechAudio =
	| { kind: "whole"; audioBase64: string; durationSeconds: number | null }
	| { kind: "pcm-stream"; stream: PcmStreamSource };

export interface AlignedSpeechPlanRequest {
	text: string;
	lang?: string;
	audio: AlignedSpeechAudio;
	signal?: AbortSignal;
}

/**
 * Gateway aligned plan route (not yet available for arbitrary Shell TTS
 * audio). Must resolve to an "aligned" plan for exactly this sound, or null.
 */
export type AlignedSpeechPlanSource = (
	request: AlignedSpeechPlanRequest,
) => Promise<SpeechPlan | null>;

/**
 * One browser speechSynthesis utterance. `ready` resolves to the initial
 * browser-timed plan (or null = keep idle). `boundary` and `end` return the
 * revised plan, or null when nothing changed. Times are microseconds since
 * the utterance's onstart.
 */
export interface BrowserSpeechPlanSession {
	ready: Promise<SpeechPlan | null>;
	boundary(charIndex: number, elapsedUs: number): SpeechPlan | null;
	end(elapsedUs: number): SpeechPlan | null;
}

/** Shared browser plan builder (same contract as the web studio). */
export type BrowserSpeechPlanSource = (request: {
	text: string;
	lang: string;
}) => BrowserSpeechPlanSession | null;

let alignedSource: AlignedSpeechPlanSource | null = null;
let browserSource: BrowserSpeechPlanSource | null = null;

export function setAlignedSpeechPlanSource(
	source: AlignedSpeechPlanSource | null,
): void {
	alignedSource = source;
}

export function getAlignedSpeechPlanSource(): AlignedSpeechPlanSource | null {
	return alignedSource;
}

export function setBrowserSpeechPlanSource(
	source: BrowserSpeechPlanSource | null,
): void {
	browserSource = source;
}

export function getBrowserSpeechPlanSource(): BrowserSpeechPlanSource | null {
	return browserSource;
}

/** Plan kinds the Shell accepts for each clock (SoT 8). */
export function isAlignedPlan(plan: SpeechPlan | null | undefined): boolean {
	return plan?.quality_mode === "aligned";
}

export function isBrowserTimedPlan(
	plan: SpeechPlan | null | undefined,
): boolean {
	return plan?.quality_mode === "browser-timed";
}
