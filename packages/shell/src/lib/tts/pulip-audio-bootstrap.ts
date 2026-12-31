export interface PulipAudioDebugState {
	hasEngine: boolean;
	audioContextState: string | null;
	workerSpawned: boolean;
}

type PulipDebugStateProvider = () => PulipAudioDebugState;

let preUnlockedAudioContext: AudioContext | null = null;
let debugStateProvider: PulipDebugStateProvider | null = null;
let firstGestureUnlockInstalled = false;
let removeFirstGestureListeners: (() => void) | null = null;

function createBrowserAudioContext(): AudioContext | null {
	if (typeof window === "undefined") {
		return null;
	}
	try {
		if (typeof window.AudioContext === "function") {
			return new window.AudioContext();
		}
		const WebkitCtor = (
			window as unknown as { webkitAudioContext?: typeof AudioContext }
		).webkitAudioContext;
		if (typeof WebkitCtor === "function") {
			return new WebkitCtor();
		}
	} catch {
		return null;
	}
	return null;
}

/** Register the live PulipTTS singleton debug-state provider once `pulip-tts.ts` loads. */
export function registerPulipDebugStateProvider(
	fn: PulipDebugStateProvider | null,
): void {
	debugStateProvider = fn;
}

/** Hand off the synchronously pre-unlocked AudioContext (if any) to `PulipTtsEngine`. */
export function consumePreUnlockedPulipAudioContext(): AudioContext | null {
	const ctx = preUnlockedAudioContext;
	preUnlockedAudioContext = null;
	if (!ctx || ctx.state === "closed") {
		return null;
	}
	return ctx;
}

/** Read-only current PulipTTS AudioContext & Worker state. Never creates AudioContext or spawns a worker. */
export function getPulipAudioDebugState(): PulipAudioDebugState {
	if (debugStateProvider) {
		const live = debugStateProvider();
		if (live.hasEngine) {
			return live;
		}
	}
	if (preUnlockedAudioContext && preUnlockedAudioContext.state !== "closed") {
		return {
			hasEngine: true,
			audioContextState: String(preUnlockedAudioContext.state),
			workerSpawned: false,
		};
	}
	return {
		hasEngine: false,
		audioContextState: null,
		workerSpawned: false,
	};
}

/**
 * Install an idempotent passive first-gesture AudioContext unlock listener so
 * mobile browsers unlock the application's PulipTTS AudioContext synchronously
 * on the very first user tap without pulling `pulip-tts.ts` into the entry chunk
 * or spawning the ONNX Web Worker.
 */
export function installPulipFirstGestureUnlock(): void {
	if (
		firstGestureUnlockInstalled ||
		typeof window === "undefined" ||
		typeof window.addEventListener !== "function"
	) {
		return;
	}
	firstGestureUnlockInstalled = true;
	const onFirstGesture = () => {
		if (removeFirstGestureListeners) {
			removeFirstGestureListeners();
			removeFirstGestureListeners = null;
		}
		if (
			!preUnlockedAudioContext ||
			preUnlockedAudioContext.state === "closed"
		) {
			preUnlockedAudioContext = createBrowserAudioContext();
		}
		if (
			preUnlockedAudioContext &&
			(preUnlockedAudioContext.state === "suspended" ||
				(preUnlockedAudioContext.state as string) === "interrupted") &&
			typeof preUnlockedAudioContext.resume === "function"
		) {
			void preUnlockedAudioContext.resume().catch(() => {});
		}
		void import("./pulip-tts")
			.then((m) => {
				m.adoptPreUnlockedPulipAudioContext();
			})
			.catch(() => {});
	};
	window.addEventListener("pointerdown", onFirstGesture, {
		passive: true,
		once: true,
	});
	window.addEventListener("touchend", onFirstGesture, {
		passive: true,
		once: true,
	});
	removeFirstGestureListeners = () => {
		window.removeEventListener("pointerdown", onFirstGesture);
		window.removeEventListener("touchend", onFirstGesture);
	};
}

/** Test-only hook to release any pre-unlocked AudioContext and reset first-gesture listeners. */
export function resetPulipPreUnlockedAudioContextForTest(): void {
	if (removeFirstGestureListeners) {
		removeFirstGestureListeners();
		removeFirstGestureListeners = null;
	}
	firstGestureUnlockInstalled = false;
	const ctx = preUnlockedAudioContext;
	preUnlockedAudioContext = null;
	if (ctx && typeof ctx.close === "function") {
		try {
			void ctx.close().catch(() => {});
		} catch {
			// ignore close error in test cleanup
		}
	}
}
