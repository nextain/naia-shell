import { describe, expect, it } from "vitest";
import { computeBgmVoiceAction } from "../voice-bgm-coordinator";

describe("computeBgmVoiceAction — YouTube/local BGM & voice coordinator", () => {
	it("never auto-plays or mutates playback when manuallyStopped is true", () => {
		expect(
			computeBgmVoiceAction({
				isPlaying: true,
				manuallyStopped: true,
				userVolume: 0.5,
				isAvatarSpeaking: true,
				isVoiceListening: false,
				isMobile: true,
			}),
		).toEqual({ action: "none" });

		expect(
			computeBgmVoiceAction({
				isPlaying: false,
				manuallyStopped: true,
				userVolume: 0.5,
				isAvatarSpeaking: false,
				isVoiceListening: false,
				isMobile: true,
				wasPausedForVoice: true,
			}),
		).toEqual({ action: "none" });

		expect(
			computeBgmVoiceAction({
				isPlaying: true,
				manuallyStopped: true,
				userVolume: 0.5,
				isAvatarSpeaking: false,
				isVoiceListening: false,
				isMobile: false,
				wasDuckedForVoice: true,
			}),
		).toEqual({ action: "none" });
	});

	it("pauses BGM on mobile when avatar is speaking or voice is listening while playing", () => {
		expect(
			computeBgmVoiceAction({
				isPlaying: true,
				manuallyStopped: false,
				userVolume: 0.6,
				isAvatarSpeaking: true,
				isVoiceListening: false,
				isMobile: true,
			}),
		).toEqual({ action: "pause_for_voice" });

		expect(
			computeBgmVoiceAction({
				isPlaying: true,
				manuallyStopped: false,
				userVolume: 0.6,
				isAvatarSpeaking: false,
				isVoiceListening: true,
				isMobile: true,
			}),
		).toEqual({ action: "pause_for_voice" });
	});

	it("resumes BGM on mobile after voice ends when previously paused for voice", () => {
		expect(
			computeBgmVoiceAction({
				isPlaying: true,
				manuallyStopped: false,
				userVolume: 0.6,
				isAvatarSpeaking: false,
				isVoiceListening: false,
				isMobile: true,
				wasPausedForVoice: true,
			}),
		).toEqual({ action: "resume_after_voice" });
	});

	it("ducks BGM on desktop to 20% (min 0.05) when avatar is speaking or voice is listening", () => {
		expect(
			computeBgmVoiceAction({
				isPlaying: true,
				manuallyStopped: false,
				userVolume: 0.5,
				isAvatarSpeaking: true,
				isVoiceListening: false,
				isMobile: false,
			}),
		).toEqual({ action: "duck", targetVolume: 0.1 });

		expect(
			computeBgmVoiceAction({
				isPlaying: true,
				manuallyStopped: false,
				userVolume: 0.3,
				isAvatarSpeaking: false,
				isVoiceListening: true,
				isMobile: false,
			}),
		).toEqual({ action: "duck", targetVolume: 0.06 });

		expect(
			computeBgmVoiceAction({
				isPlaying: true,
				manuallyStopped: false,
				userVolume: 0.1,
				isAvatarSpeaking: true,
				isVoiceListening: false,
				isMobile: false,
			}),
		).toEqual({ action: "duck", targetVolume: 0.05 });
	});

	it("restores userVolume on desktop after voice ends when previously ducked", () => {
		expect(
			computeBgmVoiceAction({
				isPlaying: true,
				manuallyStopped: false,
				userVolume: 0.5,
				isAvatarSpeaking: false,
				isVoiceListening: false,
				isMobile: false,
				wasDuckedForVoice: true,
			}),
		).toEqual({ action: "restore_volume", targetVolume: 0.5 });
	});

	it("returns none when not playing and not previously paused/ducked for voice", () => {
		expect(
			computeBgmVoiceAction({
				isPlaying: false,
				manuallyStopped: false,
				userVolume: 0.5,
				isAvatarSpeaking: true,
				isVoiceListening: true,
				isMobile: true,
			}),
		).toEqual({ action: "none" });

		expect(
			computeBgmVoiceAction({
				isPlaying: true,
				manuallyStopped: false,
				userVolume: 0.5,
				isAvatarSpeaking: false,
				isVoiceListening: false,
				isMobile: false,
			}),
		).toEqual({ action: "none" });
	});
});
