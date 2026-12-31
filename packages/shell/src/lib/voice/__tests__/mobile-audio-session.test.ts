import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createMicStream } from "../../mic-stream";
import {
	type CapacitorAudioWindowLike,
	acquireMobileVoiceAudioSession,
	buildMobileMicConstraints,
	isHostVoiceEnabled,
} from "../mobile-audio-session";

describe("mobile-audio-session", () => {
	describe("isHostVoiceEnabled", () => {
		it("returns true when Capacitor config is absent", () => {
			expect(isHostVoiceEnabled(undefined)).toBe(true);
			expect(isHostVoiceEnabled({})).toBe(true);
			expect(isHostVoiceEnabled({ Capacitor: {} })).toBe(true);
		});

		it("returns true when voiceEnabled is true or omitted", () => {
			expect(
				isHostVoiceEnabled({
					Capacitor: { config: { plugins: { NaiaBridge: { voiceEnabled: true } } } },
				}),
			).toBe(true);
			expect(
				isHostVoiceEnabled({
					Capacitor: { config: { plugins: { NaiaBridge: {} } } },
				}),
			).toBe(true);
		});

		it("returns false ONLY when voiceEnabled is explicitly false (io.naia.team fail-closed)", () => {
			expect(
				isHostVoiceEnabled({
					Capacitor: {
						config: { plugins: { NaiaBridge: { voiceEnabled: false } } },
					},
				}),
			).toBe(false);
		});

		it("enforces strict boolean false check (true or omitted -> true, strict false -> false)", () => {
			expect(
				isHostVoiceEnabled({
					Capacitor: {
						config: { plugins: { NaiaBridge: { voiceEnabled: true } } },
					},
				}),
			).toBe(true);
			expect(
				isHostVoiceEnabled({
					Capacitor: {
						config: { plugins: { NaiaBridge: { voiceEnabled: undefined } } },
					},
				}),
			).toBe(true);
			expect(
				isHostVoiceEnabled({
					Capacitor: {
						config: {
							plugins: {
								NaiaBridge: { voiceEnabled: "false" as unknown as boolean },
							},
						},
					},
				}),
			).toBe(true);
			expect(
				isHostVoiceEnabled({
					Capacitor: {
						config: { plugins: { NaiaBridge: { voiceEnabled: false } } },
					},
				}),
			).toBe(false);
		});
	});

	describe("buildMobileMicConstraints", () => {
		it("defaults AEC/NS/AGC to true", () => {
			expect(buildMobileMicConstraints()).toEqual({
				echoCancellation: true,
				noiseSuppression: true,
				autoGainControl: true,
			});
		});

		it("respects explicit false overrides", () => {
			expect(
				buildMobileMicConstraints({ aec: true, ns: false, agc: false }),
			).toEqual({
				echoCancellation: true,
				noiseSuppression: false,
				autoGainControl: false,
			});
		});

		it("supports default enabled constraints and explicit all-false overrides", () => {
			expect(buildMobileMicConstraints({})).toEqual({
				echoCancellation: true,
				noiseSuppression: true,
				autoGainControl: true,
			});
			expect(
				buildMobileMicConstraints({ aec: false, ns: false, agc: false }),
			).toEqual({
				echoCancellation: false,
				noiseSuppression: false,
				autoGainControl: false,
			});
		});
	});

	describe("acquireMobileVoiceAudioSession", () => {
		it("returns safe no-op outside Capacitor native runtime", async () => {
			const session = await acquireMobileVoiceAudioSession({}, {});
			expect(session.acquired).toBe(false);
			expect(session.blocked).toBe(false);
			expect(session.sessionToken).toBeUndefined();
			await expect(session.release()).resolves.toBeUndefined();
		});

		it("fails closed when host voiceEnabled is false and NEVER invokes native plugin", async () => {
			const acquireAudioSession = vi.fn();
			const releaseAudioSession = vi.fn();
			const win: CapacitorAudioWindowLike = {
				Capacitor: {
					isNativePlatform: () => true,
					getPlatform: () => "android",
					config: {
						plugins: {
							NaiaBridge: { voiceEnabled: false },
						},
					},
					Plugins: {
						NaiaVoiceAudio: {
							acquireAudioSession,
							releaseAudioSession,
						},
					},
				},
			};

			const session = await acquireMobileVoiceAudioSession(
				{ aec: true, ns: true, agc: true, bluetoothSco: true },
				win,
			);
			expect(session.acquired).toBe(false);
			expect(session.blocked).toBe(true);
			expect(session.error).toBe("voice_disabled_by_host");
			expect(acquireAudioSession).not.toHaveBeenCalled();
			await expect(session.release()).resolves.toBeUndefined();
			expect(releaseAudioSession).not.toHaveBeenCalled();
		});

		it("acquires native audio session on Capacitor Android and releases idempotently", async () => {
			const acquireAudioSession = vi.fn().mockResolvedValue({
				ok: true,
				sessionToken: "android-tok-123",
			});
			const releaseAudioSession = vi.fn().mockResolvedValue(undefined);
			const win: CapacitorAudioWindowLike = {
				Capacitor: {
					isNativePlatform: () => true,
					getPlatform: () => "android",
					config: {
						plugins: {
							NaiaBridge: { voiceEnabled: true },
						},
					},
					Plugins: {
						NaiaVoiceAudio: {
							acquireAudioSession,
							releaseAudioSession,
						},
					},
				},
			};

			const session = await acquireMobileVoiceAudioSession(
				{ aec: true, ns: true, agc: false, bluetoothSco: true },
				win,
			);
			expect(session.acquired).toBe(true);
			expect(session.blocked).toBe(false);
			expect(session.sessionToken).toBe("android-tok-123");
			expect(acquireAudioSession).toHaveBeenCalledWith({
				aec: true,
				ns: true,
				agc: false,
				bluetoothSco: true,
			});

			await session.release();
			await session.release();
			expect(releaseAudioSession).toHaveBeenCalledTimes(1);
			expect(releaseAudioSession).toHaveBeenCalledWith({
				sessionToken: "android-tok-123",
			});
		});

		it("acquires native audio session on Capacitor iOS and swallows release errors", async () => {
			const acquireAudioSession = vi.fn().mockResolvedValue({
				ok: true,
				sessionToken: "ios-tok-456",
			});
			const releaseAudioSession = vi
				.fn()
				.mockRejectedValue(new Error("AVAudioSession deactivation failed"));
			const win: CapacitorAudioWindowLike = {
				Capacitor: {
					isNativePlatform: () => true,
					getPlatform: () => "ios",
					Plugins: {
						NaiaVoiceAudio: {
							acquireAudioSession,
							releaseAudioSession,
						},
					},
				},
			};

			const session = await acquireMobileVoiceAudioSession({}, win);
			expect(session.acquired).toBe(true);
			expect(session.sessionToken).toBe("ios-tok-456");
			await expect(session.release()).resolves.toBeUndefined();
			expect(releaseAudioSession).toHaveBeenCalledTimes(1);
		});

		it("returns non-blocking error when native acquire returns ok: false", async () => {
			const acquireAudioSession = vi.fn().mockResolvedValue({
				ok: false,
				error: "audio_focus_denied",
			});
			const win: CapacitorAudioWindowLike = {
				Capacitor: {
					isNativePlatform: () => true,
					Plugins: {
						NaiaVoiceAudio: {
							acquireAudioSession,
						},
					},
				},
			};

			const session = await acquireMobileVoiceAudioSession({}, win);
			expect(session.acquired).toBe(false);
			expect(session.blocked).toBe(false);
			expect(session.error).toBe("audio_focus_denied");
		});
	});

	describe("createMicStream integration", () => {
		beforeEach(() => {
			vi.restoreAllMocks();
		});

		afterEach(() => {
			vi.unstubAllGlobals();
		});

		it("acquires native audio session and releases it on mic.stop()", async () => {
			const acquireAudioSession = vi.fn().mockResolvedValue({
				ok: true,
				sessionToken: "mic-tok-1",
			});
			const releaseAudioSession = vi.fn().mockResolvedValue(undefined);

			vi.stubGlobal("window", {
				Capacitor: {
					isNativePlatform: () => true,
					Plugins: {
						NaiaVoiceAudio: {
							acquireAudioSession,
							releaseAudioSession,
						},
					},
				},
			});

			const stopTrack = vi.fn();
			const fakeStream = { getTracks: () => [{ stop: stopTrack }] };
			const getUserMedia = vi.fn().mockResolvedValue(fakeStream);
			vi.stubGlobal("navigator", {
				mediaDevices: { getUserMedia },
			});

			const closeCtx = vi.fn().mockResolvedValue(undefined);
			const sourceDisconnect = vi.fn();
			const sourceConnect = vi.fn();
			const procDisconnect = vi.fn();
			const procConnect = vi.fn();
			class FakeAudioContext {
				sampleRate = 16000;
				destination = {};
				createMediaStreamSource = () => ({
					connect: sourceConnect,
					disconnect: sourceDisconnect,
				});
				createScriptProcessor = () => ({
					connect: procConnect,
					disconnect: procDisconnect,
					onaudioprocess: null,
				});
				close = closeCtx;
			}
			vi.stubGlobal("AudioContext", FakeAudioContext);

			const mic = await createMicStream({
				onChunk: vi.fn(),
				autoGainControl: false,
			});

			expect(acquireAudioSession).toHaveBeenCalledWith({
				aec: true,
				ns: true,
				agc: false,
				bluetoothSco: true,
			});
			expect(getUserMedia).toHaveBeenCalledWith({
				audio: {
					echoCancellation: true,
					noiseSuppression: true,
					autoGainControl: false,
				},
			});

			mic.start();
			mic.stop();
			mic.stop(); // idempotent release check

			expect(stopTrack).toHaveBeenCalled();
			expect(closeCtx).toHaveBeenCalled();
			expect(releaseAudioSession).toHaveBeenCalledTimes(1);
			expect(releaseAudioSession).toHaveBeenCalledWith({
				sessionToken: "mic-tok-1",
			});
		});

		it("releases native audio session immediately when getUserMedia throws", async () => {
			const acquireAudioSession = vi.fn().mockResolvedValue({
				ok: true,
				sessionToken: "mic-tok-leak-guard",
			});
			const releaseAudioSession = vi.fn().mockResolvedValue(undefined);

			vi.stubGlobal("window", {
				Capacitor: {
					isNativePlatform: () => true,
					Plugins: {
						NaiaVoiceAudio: {
							acquireAudioSession,
							releaseAudioSession,
						},
					},
				},
			});

			const getUserMedia = vi
				.fn()
				.mockRejectedValue(new Error("NotAllowedError: Permission denied"));
			vi.stubGlobal("navigator", {
				mediaDevices: { getUserMedia },
			});

			await expect(createMicStream({ onChunk: vi.fn() })).rejects.toThrow(
				"NotAllowedError: Permission denied",
			);

			expect(releaseAudioSession).toHaveBeenCalledTimes(1);
			expect(releaseAudioSession).toHaveBeenCalledWith({
				sessionToken: "mic-tok-leak-guard",
			});
		});

		it("throws fail-closed when host voiceEnabled is false without calling getUserMedia", async () => {
			const getUserMedia = vi.fn();
			vi.stubGlobal("window", {
				Capacitor: {
					isNativePlatform: () => true,
					config: {
						plugins: {
							NaiaBridge: { voiceEnabled: false },
						},
					},
				},
			});
			vi.stubGlobal("navigator", {
				mediaDevices: { getUserMedia },
			});

			await expect(createMicStream({ onChunk: vi.fn() })).rejects.toThrow(
				"Voice capture is disabled by host policy",
			);
			expect(getUserMedia).not.toHaveBeenCalled();
		});
	});
});
