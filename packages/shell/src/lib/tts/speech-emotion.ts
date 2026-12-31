import {
	normalizeSpeechEmotion,
} from "../avatar/nva-speech/speech-timing";
import { type EmotionName, extractExpression } from "../vrm/expression";

export interface UtteranceSpeechEmotion {
	emotion: EmotionName;
	intensity: number;
	pulipVector: [number, number, number, number];
}

function clamp01(value?: number): number {
	if (typeof value !== "number" || !Number.isFinite(value)) return 1;
	return Math.min(1, Math.max(0, value));
}

/**
 * Map a Shell EmotionName + intensity into PulipTTS's 4-axis conditioning
 * vector `[happy, angry, sad, fear]`.
 *
 * CRITICAL: `surprised` is NEVER auto-mapped to `fear` — it resolves to
 * `[0, 0, 0, 0]` for PulipTTS while being preserved for NVA facial rendering.
 */
export function resolvePulipEmotionVector(
	emotion?: EmotionName | null,
	intensity?: number,
): [number, number, number, number] {
	const v = clamp01(intensity);
	if (v <= 0 || !emotion) return [0, 0, 0, 0];
	switch (emotion) {
		case "happy":
			return [v, 0, 0, 0];
		case "angry":
			return [0, v, 0, 0];
		case "sad":
			return [0, 0, v, 0];
		case "surprised":
		case "think":
		case "neutral":
		default:
			return [0, 0, 0, 0];
	}
}

/**
 * Resolve and lock the speech emotion + PulipTTS 4-axis vector for one
 * utterance. Inline tags (`[HAPPY]`, `[SURPRISED]`, `[THINK]`, etc.) take
 * priority over `fallbackEmotion`. For speech playback, `"think"` normalizes
 * to `"neutral"` (`intensity: 0`) while `"surprised"` is preserved for NVA
 * with a zero PulipTTS vector.
 */
export function resolveUtteranceSpeechEmotion(
	rawSentence: string,
	fallbackEmotion?: EmotionName | null,
	intensity?: number,
): UtteranceSpeechEmotion {
	const inlineEmotion = extractExpression(rawSentence).emotion;
	const chosen: EmotionName = inlineEmotion ?? fallbackEmotion ?? "neutral";
	const normalized = normalizeSpeechEmotion({ emotion: chosen, intensity });

	const speechEmotion: EmotionName =
		normalized.emotion === "think" ? "neutral" : normalized.emotion;
	const speechIntensity =
		speechEmotion === "neutral" ? 0 : normalized.intensity;

	return {
		emotion: speechEmotion,
		intensity: speechIntensity,
		pulipVector: resolvePulipEmotionVector(speechEmotion, speechIntensity),
	};
}
