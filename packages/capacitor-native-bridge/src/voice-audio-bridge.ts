import {
	getCapacitorPlatform,
	resolveTargetWindow,
	UNSET_WINDOW,
} from "./runtime.js";
import type {
	CapacitorNativeBridgeConfig,
	CapacitorVoiceAudioBridge,
	CapacitorWindowLike,
	VoiceAudioSessionOptions,
	WebRtcAudioConstraints,
} from "./types.js";

/**
 * Builds standard WebRTC `MediaTrackConstraints`-compatible audio flags for
 * WebView / browser fallback when native audio session control is unavailable.
 */
export function buildWebRtcAudioConstraints(opts: {
	aec: boolean;
	ns: boolean;
	agc: boolean;
}): WebRtcAudioConstraints {
	return {
		echoCancellation: Boolean(opts.aec),
		noiseSuppression: Boolean(opts.ns),
		autoGainControl: Boolean(opts.agc),
	};
}

/**
 * Creates a fail-closed `CapacitorVoiceAudioBridge`.
 *
 * - When `config.voiceEnabled !== true` (e.g., `io.naia.team` beta v1):
 *   NEVER invokes any native plugin; `isAvailable()` returns `{ supported: false, platform }`
 *   and `acquireAudioSession()` returns `{ ok: false, error: "voice_disabled_by_host" }`.
 * - When `config.voiceEnabled === true` and `window.Capacitor?.Plugins?.NaiaVoiceAudio`
 *   exists: delegates cleanly to the native plugin.
 */
export function createCapacitorVoiceAudioBridge(
	config: Pick<CapacitorNativeBridgeConfig, "voiceEnabled">,
	win: CapacitorWindowLike | typeof UNSET_WINDOW = UNSET_WINDOW,
): CapacitorVoiceAudioBridge {
	const voiceEnabled = config?.voiceEnabled === true;

	const getPlugin = () => {
		const target = resolveTargetWindow(win);
		return target?.Capacitor?.Plugins?.NaiaVoiceAudio;
	};

	const getPlatform = () => getCapacitorPlatform(win);

	return {
		async isAvailable() {
			const platform = getPlatform();
			if (!voiceEnabled) {
				return { supported: false, platform };
			}
			const plugin = getPlugin();
			if (typeof plugin?.isAvailable !== "function") {
				return { supported: false, platform };
			}
			const res = await plugin.isAvailable();
			return {
				supported: res?.supported === true,
				platform: res?.platform ?? platform,
			};
		},

		async acquireAudioSession(opts: VoiceAudioSessionOptions) {
			if (!voiceEnabled) {
				return { ok: false, error: "voice_disabled_by_host" };
			}
			const plugin = getPlugin();
			if (typeof plugin?.acquireAudioSession !== "function") {
				return { ok: false, error: "voice_audio_plugin_unavailable" };
			}
			return plugin.acquireAudioSession({
				aec: Boolean(opts.aec),
				ns: Boolean(opts.ns),
				agc: Boolean(opts.agc),
				...(opts.bluetoothSco !== undefined
					? { bluetoothSco: Boolean(opts.bluetoothSco) }
					: {}),
			});
		},

		async releaseAudioSession(sessionToken: string) {
			if (!voiceEnabled) {
				return;
			}
			if (typeof sessionToken !== "string" || sessionToken.trim().length === 0) {
				return;
			}
			const plugin = getPlugin();
			if (typeof plugin?.releaseAudioSession !== "function") {
				return;
			}
			await plugin.releaseAudioSession({ sessionToken });
		},
	};
}
