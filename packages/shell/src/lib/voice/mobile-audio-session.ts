/**
 * Zero-dependency Capacitor mobile audio session bridge for naia-shell.
 *
 * Strictly browser-safe: zero `node:*` imports and zero `@capacitor/*`
 * dependencies. Talks to `window.Capacitor?.Plugins?.NaiaVoiceAudio` when
 * executing inside a native Capacitor WebView, and fails closed when the host
 * app configuration sets `Capacitor.config.plugins.NaiaBridge.voiceEnabled === false`.
 */
import {
	type CapacitorWindowLike,
	isCapacitorNativeRuntime,
} from "../mobile/capacitor-runtime";

export interface NaiaVoiceAudioAvailabilityResult {
	supported: boolean;
	platform?: string;
	hardwareAec?: boolean;
	hardwareNs?: boolean;
	hardwareAgc?: boolean;
}

export interface NaiaVoiceAudioAcquireOptions {
	aec: boolean;
	ns: boolean;
	agc: boolean;
	bluetoothSco?: boolean;
}

export interface NaiaVoiceAudioAcquireResult {
	ok: boolean;
	sessionToken?: string;
	error?: string;
	hardwareAecActive?: boolean;
	hardwareNsActive?: boolean;
	hardwareAgcActive?: boolean;
}

export interface NaiaVoiceAudioPlugin {
	isAvailable?: () => Promise<NaiaVoiceAudioAvailabilityResult>;
	acquireAudioSession?: (
		opts: NaiaVoiceAudioAcquireOptions,
	) => Promise<NaiaVoiceAudioAcquireResult>;
	releaseAudioSession?: (opts: { sessionToken: string }) => Promise<void>;
}

export interface CapacitorAudioGlobal {
	isNativePlatform?: () => unknown;
	getPlatform?: () => unknown;
	config?: {
		plugins?: {
			NaiaBridge?: {
				voiceEnabled?: boolean;
			};
		};
	};
	Plugins?: {
		NaiaVoiceAudio?: NaiaVoiceAudioPlugin;
	};
}

export type CapacitorAudioWindowLike =
	| {
			Capacitor?: CapacitorAudioGlobal;
	  }
	| null
	| undefined;

export interface MobileMicConstraintOptions {
	aec?: boolean;
	ns?: boolean;
	agc?: boolean;
}

export interface MobileVoiceAudioSessionOptions
	extends MobileMicConstraintOptions {
	bluetoothSco?: boolean;
}

export interface MobileVoiceAudioSessionHandle {
	acquired: boolean;
	blocked: boolean;
	sessionToken?: string;
	error?: string;
	release: () => Promise<void>;
}

const UNSET_WINDOW = Symbol("unset-audio-window");

function resolveTargetWindow(
	win: CapacitorAudioWindowLike | typeof UNSET_WINDOW,
): CapacitorAudioWindowLike {
	if (win !== UNSET_WINDOW) {
		return win;
	}
	return typeof window !== "undefined"
		? (window as unknown as CapacitorAudioWindowLike)
		: undefined;
}

const NOOP_RELEASE = async (): Promise<void> => {};

/**
 * Returns `false` ONLY when `Capacitor.config.plugins.NaiaBridge.voiceEnabled === false`
 * (fail-closed host policy, e.g. `io.naia.team`). Otherwise returns `true`.
 */
export function isHostVoiceEnabled(
	win: CapacitorAudioWindowLike | typeof UNSET_WINDOW = UNSET_WINDOW,
): boolean {
	const target = resolveTargetWindow(win);
	return target?.Capacitor?.config?.plugins?.NaiaBridge?.voiceEnabled !== false;
}

/**
 * Builds standard `MediaTrackConstraints` for mobile/desktop voice capture
 * with hardware AEC/NS/AGC defaults enabled.
 */
export function buildMobileMicConstraints(
	opts: MobileMicConstraintOptions = {},
): MediaTrackConstraints {
	return {
		echoCancellation: opts.aec ?? true,
		noiseSuppression: opts.ns ?? true,
		autoGainControl: opts.agc ?? true,
	};
}

/**
 * Acquires a native `NaiaVoiceAudio` hardware-AEC audio session when executing
 * inside a Capacitor native runtime.
 *
 * - Fail-closed when `!isHostVoiceEnabled(win)`: never invokes any native plugin.
 * - Outside Capacitor native runtime: returns a safe no-op handle.
 * - Returned `release()` is strictly idempotent and never throws.
 */
export async function acquireMobileVoiceAudioSession(
	opts: MobileVoiceAudioSessionOptions = {},
	win: CapacitorAudioWindowLike | typeof UNSET_WINDOW = UNSET_WINDOW,
): Promise<MobileVoiceAudioSessionHandle> {
	const target = resolveTargetWindow(win);

	if (!isHostVoiceEnabled(target)) {
		return {
			acquired: false,
			blocked: true,
			error: "voice_disabled_by_host",
			release: NOOP_RELEASE,
		};
	}

	if (!isCapacitorNativeRuntime(target as CapacitorWindowLike)) {
		return {
			acquired: false,
			blocked: false,
			release: NOOP_RELEASE,
		};
	}

	const plugin = target?.Capacitor?.Plugins?.NaiaVoiceAudio;
	if (typeof plugin?.acquireAudioSession !== "function") {
		return {
			acquired: false,
			blocked: false,
			release: NOOP_RELEASE,
		};
	}

	let res: NaiaVoiceAudioAcquireResult | undefined;
	try {
		res = await plugin.acquireAudioSession({
			aec: opts.aec ?? true,
			ns: opts.ns ?? true,
			agc: opts.agc ?? true,
			bluetoothSco: opts.bluetoothSco ?? true,
		});
	} catch (err) {
		return {
			acquired: false,
			blocked: false,
			error:
				err instanceof Error && err.message
					? err.message
					: "audio_session_acquire_failed",
			release: NOOP_RELEASE,
		};
	}

	if (
		res?.ok === true &&
		typeof res.sessionToken === "string" &&
		res.sessionToken.trim().length > 0
	) {
		const sessionToken = res.sessionToken;
		let released = false;
		const release = async (): Promise<void> => {
			if (released) return;
			released = true;
			try {
				await plugin.releaseAudioSession?.({ sessionToken });
			} catch {
				// Never throw during audio session teardown.
			}
		};
		return {
			acquired: true,
			blocked: false,
			sessionToken,
			release,
		};
	}

	return {
		acquired: false,
		blocked: false,
		error: res?.error || "audio_session_acquire_failed",
		release: NOOP_RELEASE,
	};
}
