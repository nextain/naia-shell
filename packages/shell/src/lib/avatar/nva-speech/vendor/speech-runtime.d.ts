// Types for the canonical speech-runtime.js (vendored bytes, see VENDOR.json).
import type { SpeechAtlasIndex } from "./speech-atlas-index.js";
import type { SpeechPlan } from "./speech-plan.js";

export interface SpeechScheduleTransition {
	key: string;
}
export interface SpeechSchedule {
	duration_us: number;
	transitions: SpeechScheduleTransition[];
}
export function buildSpeechSchedule(
	plan: SpeechPlan,
	options: { availableKeys: string[] },
): SpeechSchedule;
export function prefetchSpeechRanges(
	schedule: SpeechSchedule,
	atlasIndex: SpeechAtlasIndex,
): Array<{ key: string }>;
export function resolveSpeechLayers(
	schedule: SpeechSchedule,
	timeUs: number,
): Array<{ key: string; index: number; frame: number; opacity: number }>;
export class SpeechPlaybackState {
	constructor(getState: () => string, setState: (next: string) => void);
	begin(state: string): object;
	settle(token: object, outcome: string): void;
}
