/**
 * Pure state coordinator for YouTube & local BGM synchronization with voice
 * conversation (TTS speaking / STT listening).
 *
 * - Mobile: pause BGM during voice conversation to prevent OS single-audio-focus
 *   conflicts, then resume after voice ends unless manually stopped.
 * - Desktop: duck BGM to 20% of userVolume (floor 0.05) during voice
 *   conversation, then restore userVolume after voice ends.
 * - Manual stop latch (`manuallyStopped === true`): never auto-play, pause,
 *   duck, or restore.
 */

export interface BgmVoiceCoordinatorInput {
	readonly isPlaying: boolean;
	readonly manuallyStopped?: boolean;
	readonly userVolume: number;
	readonly isAvatarSpeaking: boolean;
	readonly isVoiceListening: boolean;
	readonly isMobile: boolean;
	readonly wasPausedForVoice?: boolean;
	readonly wasDuckedForVoice?: boolean;
}

export type BgmVoiceAction =
	| { readonly action: "none" }
	| { readonly action: "pause_for_voice" }
	| { readonly action: "resume_after_voice" }
	| { readonly action: "duck"; readonly targetVolume: number }
	| { readonly action: "restore_volume"; readonly targetVolume: number };

const MIN_DUCK_VOLUME = 0.05;
const DUCK_RATIO = 0.2;

function clampVolume(volume: number): number {
	if (!Number.isFinite(volume)) return 0.3;
	return Math.max(0, Math.min(1, volume));
}

export function computeBgmVoiceAction(
	input: BgmVoiceCoordinatorInput,
): BgmVoiceAction {
	if (input.manuallyStopped) {
		return { action: "none" };
	}

	const voiceActive = input.isAvatarSpeaking || input.isVoiceListening;
	const userVolume = clampVolume(input.userVolume);

	if (voiceActive) {
		if (!input.isPlaying) {
			return { action: "none" };
		}
		if (input.isMobile) {
			return { action: "pause_for_voice" };
		}
		const targetVolume = Math.max(
			MIN_DUCK_VOLUME,
			Number((userVolume * DUCK_RATIO).toFixed(2)),
		);
		return { action: "duck", targetVolume };
	}

	if (input.wasPausedForVoice) {
		return { action: "resume_after_voice" };
	}
	if (input.wasDuckedForVoice) {
		return { action: "restore_volume", targetVolume: userVolume };
	}

	return { action: "none" };
}
