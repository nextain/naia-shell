import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it, vi } from "vitest";
import {
	buildWebRtcAudioConstraints,
	createCapacitorVoiceAudioBridge,
} from "../src/voice-audio-bridge.js";

describe("capacitor-native-bridge voice-audio-bridge", () => {
	it("fails closed without invoking native plugin when voiceEnabled is false (io.naia.team beta v1)", async () => {
		const isAvailableSpy = vi.fn(async () => ({
			supported: true,
			platform: "android" as const,
		}));
		const acquireSpy = vi.fn(async () => ({
			ok: true,
			sessionToken: "tok-1",
		}));
		const releaseSpy = vi.fn(async () => {});

		const bridge = createCapacitorVoiceAudioBridge(
			{ voiceEnabled: false },
			{
				Capacitor: {
					isNativePlatform: () => true,
					getPlatform: () => "android",
					Plugins: {
						NaiaVoiceAudio: {
							isAvailable: isAvailableSpy,
							acquireAudioSession: acquireSpy,
							releaseAudioSession: releaseSpy,
						},
					},
				},
			},
		);

		expect(await bridge.isAvailable()).toEqual({
			supported: false,
			platform: "android",
		});
		expect(
			await bridge.acquireAudioSession({
				aec: true,
				ns: true,
				agc: true,
				bluetoothSco: true,
			}),
		).toEqual({
			ok: false,
			error: "voice_disabled_by_host",
		});
		await bridge.releaseAudioSession("tok-1");

		expect(isAvailableSpy).not.toHaveBeenCalled();
		expect(acquireSpy).not.toHaveBeenCalled();
		expect(releaseSpy).not.toHaveBeenCalled();
	});

	it("delegates cleanly to NaiaVoiceAudio when voiceEnabled is true", async () => {
		const acquireSpy = vi.fn(async () => ({
			ok: true,
			sessionToken: "session-abc",
		}));
		const releaseSpy = vi.fn(async () => {});

		const bridge = createCapacitorVoiceAudioBridge(
			{ voiceEnabled: true },
			{
				Capacitor: {
					isNativePlatform: () => true,
					getPlatform: () => "ios",
					Plugins: {
						NaiaVoiceAudio: {
							isAvailable: async () => ({ supported: true, platform: "ios" }),
							acquireAudioSession: acquireSpy,
							releaseAudioSession: releaseSpy,
						},
					},
				},
			},
		);

		expect(await bridge.isAvailable()).toEqual({
			supported: true,
			platform: "ios",
		});
		const acquired = await bridge.acquireAudioSession({
			aec: true,
			ns: true,
			agc: false,
			bluetoothSco: true,
		});
		expect(acquired).toEqual({ ok: true, sessionToken: "session-abc" });
		expect(acquireSpy).toHaveBeenCalledWith({
			aec: true,
			ns: true,
			agc: false,
			bluetoothSco: true,
		});

		await bridge.releaseAudioSession("session-abc");
		expect(releaseSpy).toHaveBeenCalledWith({ sessionToken: "session-abc" });
	});

	it("returns unavailable when voiceEnabled is true but plugin is absent", async () => {
		const bridge = createCapacitorVoiceAudioBridge({ voiceEnabled: true }, {});
		expect(await bridge.isAvailable()).toEqual({
			supported: false,
			platform: "web",
		});
		expect(
			await bridge.acquireAudioSession({ aec: true, ns: true, agc: true }),
		).toEqual({
			ok: false,
			error: "voice_audio_plugin_unavailable",
		});
	});

	it("builds standard WebRTC MediaTrackConstraints for WebView fallback", () => {
		expect(
			buildWebRtcAudioConstraints({ aec: true, ns: false, agc: true }),
		).toEqual({
			echoCancellation: true,
			noiseSuppression: false,
			autoGainControl: true,
		});
	});

	it("ships Android Kotlin and iOS Swift hardware-AEC reference plugins", () => {
		const pkgRoot = resolve(import.meta.dirname, "..");
		const kt = readFileSync(
			resolve(pkgRoot, "native/android/NaiaVoiceAudioPlugin.kt"),
			"utf8",
		);
		const swift = readFileSync(
			resolve(pkgRoot, "native/ios/NaiaVoiceAudioPlugin.swift"),
			"utf8",
		);

		expect(kt).toContain("MODE_IN_COMMUNICATION");
		expect(kt).toContain("requestAudioFocus");
		expect(kt).toContain("AcousticEchoCanceler");
		expect(kt).toContain("NoiseSuppressor");
		expect(kt).toContain("AutomaticGainControl");
		expect(kt).toContain("startBluetoothSco");
		expect(kt).toContain("releaseAudioSession");

		expect(swift).toContain("CAPBridgedPlugin");
		expect(swift).toContain('public let identifier = "NaiaVoiceAudioPlugin"');
		expect(swift).toContain('public let jsName = "NaiaVoiceAudio"');
		expect(swift).toContain("AVAudioSession");
		expect(swift).toContain(".playAndRecord");
		expect(swift).toContain(".voiceChat");
		expect(swift).toContain(".allowBluetooth");
		expect(swift).toContain(".defaultToSpeaker");
		expect(swift).toContain("releaseAudioSession");
	});

	it("ships pure-Java Android NaiaVoiceAudioPlugin.java with full hardware-AEC parity", () => {
		const pkgRoot = resolve(import.meta.dirname, "..");
		const javaSrc = readFileSync(
			resolve(pkgRoot, "native/android/NaiaVoiceAudioPlugin.java"),
			"utf8",
		);

		expect(javaSrc).toContain("package land.naia.capacitor.voice;");
		expect(javaSrc).toContain('@CapacitorPlugin(name = "NaiaVoiceAudio")');
		expect(javaSrc).toContain("public class NaiaVoiceAudioPlugin extends Plugin");
		expect(javaSrc).toContain("public void isAvailable(PluginCall call)");
		expect(javaSrc).toContain("public void acquireAudioSession(PluginCall call)");
		expect(javaSrc).toContain("public void releaseAudioSession(PluginCall call)");
		expect(javaSrc).toContain("handleOnDestroy()");
		expect(javaSrc).toContain("synchronized (lock)");
		expect(javaSrc).toContain("activeSessionToken");
		expect(javaSrc).toContain("AudioManager.MODE_IN_COMMUNICATION");
		expect(javaSrc).toContain("AudioFocusRequest");
		expect(javaSrc).toContain("startBluetoothSco");
		expect(javaSrc).toContain("AcousticEchoCanceler.isAvailable()");
		expect(javaSrc).toContain("NoiseSuppressor.isAvailable()");
		expect(javaSrc).toContain("AutomaticGainControl.isAvailable()");
	});
});
