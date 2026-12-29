/**
 * PulipTTS Korean browser-default TTS engine for naia-shell.
 *
 * Uses the Apache-2.0 PulipTTS quantized ONNX model (`public/tts/pulip/model.int8.onnx.gz`)
 * inside a dedicated Web Worker (`public/tts/pulip/pulip-worker.js`) so:
 * - Zero static `onnxruntime-web` import in the JS bundle (bundle budget unaffected).
 * - Lazy initialization: worker + 6.4 MB model download happen ONLY on the first
 *   Korean `"browser"` TTS utterance (never on app boot, never for non-Korean locales,
 *   never for cloud/bridge/local-voice providers).
 * - Mobile-safe AudioContext: constructed with default device sample rate (never
 *   forcing `{ sampleRate: 24000 }`), unlocked/resumed cleanly, and fed 24 kHz PCM
 *   via `ctx.createBuffer(1, pcm.length, 24000)` for iOS Safari resampling.
 * - Instant, clean fallback to `window.speechSynthesis` on any unsupported feature,
 *   download/network failure, timeout, or worker error.
 */

import type { AudioPlaybackClock } from "../avatar/nva-speech/speech-timing";
import { Logger } from "../logger";
import {
	consumePreUnlockedPulipAudioContext,
	getPulipAudioDebugState,
	installPulipFirstGestureUnlock,
	registerPulipDebugStateProvider,
	resetPulipPreUnlockedAudioContextForTest,
} from "./pulip-audio-bootstrap";
import { resolveWebPublicAssetUrl } from "../web-runtime/web-assets";
import {
	DEFAULT_PULIP_VOICE,
	PULIP_VOICE_IDS,
	type PulipVoiceName,
} from "./pulip-voice-constants";
import {
	type CustomBrowserVoiceEmotionPresetId,
	type CustomBrowserVoiceInspectionResult,
	type CustomBrowserVoiceMetadata,
	type CustomBrowserVoiceSpeaker,
	isCustomBrowserVoiceId,
	parseCustomBrowserVoiceId,
	readCustomBrowserVoiceModel,
} from "./custom-browser-voice-store";

const TAG = "pulip-tts";

export const PULIP_SAMPLE_RATE = 24_000;
export const PULIP_CACHE_NAME = "naia-pulip-tts-v2";
export const PULIP_DEFAULT_INIT_TIMEOUT_MS = 30_000;
export const PULIP_DEFAULT_SYNTH_TIMEOUT_MS = 30_000;
export const PULIP_DEFAULT_INSPECT_TIMEOUT_MS = 25_000;
export const PULIP_DEFAULT_AUDIO_RESUME_TIMEOUT_MS = 2_500;
export const PULIP_DEFAULT_MAX_INIT_FAILURES = 2;
const BUILTIN_MODEL_KEY = "builtin";

export { DEFAULT_PULIP_VOICE, PULIP_VOICE_IDS, type PulipVoiceName };

export function isPulipVoiceSelector(voice: string | undefined): boolean {
	const normalized = voice?.trim().toLowerCase() ?? "";
	return (
		normalized === "pulip" ||
		normalized === "seori" ||
		normalized === "baram" ||
		Boolean(parseCustomBrowserVoiceId(voice))
	);
}

export type PulipStatusPhase = "idle" | "downloading" | "ready" | "fallback";

export interface PulipStatus {
	readonly phase: PulipStatusPhase;
	/** Normalized download/init progress in `[0, 1]`. */
	readonly progress: number;
	/** Whether the loaded built-in PulipTTS model exposes the 4-axis `emotion` input tensor. */
	readonly builtinSupportsEmotion?: boolean;
}

export type PulipStatusListener = (status: PulipStatus) => void;

const IDLE_PULIP_STATUS: PulipStatus = Object.freeze({
	phase: "idle",
	progress: 0,
});

export type PulipFallbackReason =
	| "wasm-unsupported"
	| "worker-unsupported"
	| "decompression-unsupported"
	| "download-failed"
	| "timeout"
	| "worker-error"
	| "audio-context-error"
	| "aborted";

export class PulipFallbackError extends Error {
	readonly code: PulipFallbackReason;

	constructor(code: PulipFallbackReason, message: string) {
		super(message);
		this.name = "PulipFallbackError";
		this.code = code;
	}
}

export interface PulipWorkerLike {
	onmessage: ((event: MessageEvent) => void) | null;
	onerror: ((event: ErrorEvent) => void) | null;
	postMessage(message: unknown, transfer?: Transferable[]): void;
	terminate(): void;
}

export interface PulipAudioBufferLike {
	duration: number;
	getChannelData(channel: number): Float32Array;
}

export interface PulipAudioBufferSourceNodeLike {
	buffer: PulipAudioBufferLike | null;
	onended: ((this: never, ev: Event) => unknown) | (() => void) | null;
	connect(destination: unknown): void;
	start(when?: number): void;
	stop(): void;
}

export interface PulipAudioContextLike {
	state: string;
	currentTime: number;
	destination: unknown;
	resume?: () => Promise<void>;
	createBuffer(
		numberOfChannels: number,
		length: number,
		sampleRate: number,
	): PulipAudioBufferLike;
	createBufferSource(): PulipAudioBufferSourceNodeLike;
}

export interface PulipSpeakOptions {
	text: string;
	voice?: string;
	speed?: number;
	pitch?: number;
	range?: number;
	/** Optional 4-axis emotion conditioning vector `[joy, anger, sadness, fear]` in `[0, 1]`. */
	emotion?: readonly [number, number, number, number] | null;
	onPlaybackStart?: (playback: AudioPlaybackClock) => void;
	onDurationChange?: (durationSeconds: number) => void;
}

export interface ScheduledPcmChunk {
	/** Offset in seconds from the utterance origin (`originAt`). */
	readonly startAt: number;
	/** Duration of this chunk in seconds. */
	readonly duration: number;
	readonly pcm: Float32Array;
	readonly sampleRate: number;
}

/**
 * Pure helper: compute centered ~25ms speech energy level in `[0, 1]` from actual
 * scheduled `Float32Array` PCM samples at `currentTimeSeconds` (relative to utterance origin).
 * Returns `0` outside active chunks or during silence.
 */
export function measureScheduledPcmSpeechLevel(
	chunks: readonly ScheduledPcmChunk[],
	currentTimeSeconds: number,
): number {
	if (!Number.isFinite(currentTimeSeconds) || currentTimeSeconds < 0) {
		return 0;
	}
	for (const chunk of chunks) {
		if (
			currentTimeSeconds >= chunk.startAt &&
			currentTimeSeconds < chunk.startAt + chunk.duration
		) {
			const { pcm, sampleRate } = chunk;
			if (pcm.length === 0 || sampleRate <= 0) return 0;
			const localSec = currentTimeSeconds - chunk.startAt;
			const centerIdx = Math.floor(localSec * sampleRate);
			const halfWindow = Math.max(1, Math.floor((sampleRate * 0.025) / 2));
			const startIdx = Math.max(0, centerIdx - halfWindow);
			const endIdx = Math.min(pcm.length, centerIdx + halfWindow);
			const count = endIdx - startIdx;
			if (count <= 0) return 0;
			let sumSq = 0;
			for (let i = startIdx; i < endIdx; i++) {
				const s = pcm[i] ?? 0;
				sumSq += s * s;
			}
			const energy = Math.sqrt(sumSq / count);
			if (!Number.isFinite(energy) || energy < 0.004) return 0;
			return Math.min(1, energy * 3.2);
		}
	}
	return 0;
}

export interface PulipSpeakResult {
	played: boolean;
	cancelled?: boolean;
}

export interface PulipEngineDeps {
	createWorker?: () => PulipWorkerLike;
	createAudioContext?: () => PulipAudioContextLike;
	readCustomModel?: (
		modelId: string,
	) => Promise<{ meta: CustomBrowserVoiceMetadata; bytes: Uint8Array } | null>;
	initTimeoutMs?: number;
	synthTimeoutMs?: number;
	inspectTimeoutMs?: number;
	audioResumeTimeoutMs?: number;
	maxInitFailures?: number;
}

/** Clamp a 4-axis emotion vector to finite floats in `[0, 1]`. */
export function normalizeEmotionVector(
	emotion?: readonly number[] | null,
): [number, number, number, number] {
	if (!emotion || emotion.length < 4) return [0, 0, 0, 0];
	const clamp = (v: unknown) => {
		const n = Number(v);
		return Number.isFinite(n) ? Math.max(0, Math.min(1, n)) : 0;
	};
	return [
		clamp(emotion[0]),
		clamp(emotion[1]),
		clamp(emotion[2]),
		clamp(emotion[3]),
	];
}

/** Resolve a PulipTTS voice selector (`pulip` | `seori` | `baram` or numeric id) -> speaker index (default: `seori` = 1). */
export function resolvePulipVoiceId(voice?: string | number | null): number {
	if (typeof voice === "number" && (voice === 0 || voice === 1 || voice === 2)) {
		return voice;
	}
	const normalized = String(voice ?? "")
		.trim()
		.toLowerCase();
	if (normalized === "pulip" || normalized === "0") return PULIP_VOICE_IDS.pulip;
	if (normalized === "baram" || normalized === "2") return PULIP_VOICE_IDS.baram;
	return PULIP_VOICE_IDS.seori;
}

/**
 * Deterministic routing contract for PulipTTS vs OS `speechSynthesis`:
 * - `"pulip"` provider: returns `true` for non-empty text if a custom voice model
 *   is selected, OR locale is Korean (`ko`/`ko-*`), OR text contains Hangul syllables
 *   (so non-Korean text without a custom model falls back cleanly to `speechSynthesis`).
 * - `"browser"` provider: returns `true` ONLY for legacy explicit PulipTTS
 *   (`pulip` | `seori` | `baram`) or `custom:*` voice IDs; regular OS voices
 *   return `false` so `window.speechSynthesis` works cleanly.
 * - All other providers (`nextain`, `naia-local-bridge`, `naia-local-voice`,
 *   `edge`, `vllm`) return `false`.
 */
export function shouldUsePulipForBrowserTts(opts: {
	provider: string | null | undefined;
	locale?: string | null;
	text?: string | null;
	voice?: string | null;
}): boolean {
	const text = opts.text?.trim() ?? "";
	if (!text) return false;
	if (opts.provider === "pulip") {
		if (isCustomBrowserVoiceId(opts.voice)) return true;
		const normLocale = opts.locale?.trim().toLowerCase() ?? "";
		if (normLocale === "ko" || normLocale.startsWith("ko-")) {
			return true;
		}
		return /[\uAC00-\uD7A3]/.test(text);
	}
	if (opts.provider === "browser") {
		if (isCustomBrowserVoiceId(opts.voice)) return true;
		const normVoice = opts.voice?.trim().toLowerCase() ?? "";
		return (
			normVoice === "pulip" ||
			normVoice === "seori" ||
			normVoice === "baram"
		);
	}
	return false;
}

/** Check whether the host browser exposes WebAssembly, Web Workers, and Web Audio (and has no latched permanent failure). */
export function isPulipRuntimeSupported(): boolean {
	if (sharedEngine?.isPermanentlyDisabled()) return false;
	if (typeof window === "undefined") return false;
	if (
		typeof WebAssembly !== "object" ||
		typeof WebAssembly.instantiate !== "function"
	) {
		return false;
	}
	if (typeof Worker !== "function") return false;
	const hasAudioCtx =
		typeof window.AudioContext === "function" ||
		typeof (
			window as unknown as { webkitAudioContext?: typeof AudioContext }
		).webkitAudioContext === "function";
	return hasAudioCtx;
}

/**
 * Pure gzip decompression helper with explicit iOS < 16.4 WebView guard:
 * if bytes begin with gzip magic `0x1f 0x8b` and `DecompressionStream` is unavailable,
 * throws a typed `PulipFallbackError("decompression-unsupported")`.
 */
export async function decompressGzipModelBytes(
	bytes: Uint8Array,
	decompressionStreamCtor: typeof DecompressionStream | null | undefined = typeof DecompressionStream ===
	"function"
		? DecompressionStream
		: null,
): Promise<Uint8Array> {
	if (bytes.length >= 2 && bytes[0] === 0x1f && bytes[1] === 0x8b) {
		if (typeof decompressionStreamCtor !== "function") {
			throw new PulipFallbackError(
				"decompression-unsupported",
				"DecompressionStream('gzip') is unavailable in this browser",
			);
		}
		const copy = new Uint8Array(bytes.byteLength);
		copy.set(bytes);
		const stream = new Blob([copy])
			.stream()
			.pipeThrough(new decompressionStreamCtor("gzip"));
		return new Uint8Array(await new Response(stream).arrayBuffer());
	}
	return bytes;
}

export function resolvePulipWorkerUrl(baseOverride?: string): string {
	return resolveWebPublicAssetUrl("/tts/pulip/pulip-worker.js", baseOverride);
}

function defaultCreateWorker(): PulipWorkerLike {
	if (typeof Worker !== "function") {
		throw new PulipFallbackError(
			"worker-unsupported",
			"Web Worker API is unavailable",
		);
	}
	return new Worker(resolvePulipWorkerUrl(), { type: "module" });
}

function defaultCreateAudioContext(): PulipAudioContextLike {
	if (typeof window === "undefined") {
		throw new PulipFallbackError(
			"audio-context-error",
			"Window is unavailable for AudioContext",
		);
	}
	// Mobile/iOS Safari safety: NEVER force `{ sampleRate: 24000 }` on AudioContext.
	// Use the device default sample rate and let `createBuffer(1, len, 24000)` resample.
	if (typeof window.AudioContext === "function") {
		return new window.AudioContext();
	}
	const WebkitCtor = (
		window as unknown as { webkitAudioContext?: typeof AudioContext }
	).webkitAudioContext;
	if (typeof WebkitCtor === "function") {
		return new WebkitCtor();
	}
	throw new PulipFallbackError(
		"audio-context-error",
		"AudioContext API is unavailable",
	);
}

function mapWorkerErrorCode(code: unknown): PulipFallbackReason {
	switch (code) {
		case "DECOMPRESSION_UNSUPPORTED":
			return "decompression-unsupported";
		case "DOWNLOAD_FAILED":
			return "download-failed";
		default:
			return "worker-error";
	}
}

function isPermanentInitFailure(
	reason: PulipFallbackReason,
	message: string,
	modelReady: boolean,
): boolean {
	if (
		reason === "wasm-unsupported" ||
		reason === "worker-unsupported" ||
		reason === "decompression-unsupported"
	) {
		return true;
	}
	if (reason === "download-failed") {
		if (/\b(?:http\s*)?(?:403|404|410)\b/i.test(message)) {
			return true;
		}
	}
	if (!modelReady) {
		if (
			/\b(webassembly|wasm|content security policy|csp|jsdelivr|cors|no available backend|err_blocked_by_client)\b/i.test(
				message,
			)
		) {
			return true;
		}
	}
	return false;
}

interface QueuedPcmChunk {
	pcm: Float32Array;
	sampleRate: number;
}

interface PendingSpeak {
	id: number;
	modelKey: string;
	isCustom: boolean;
	resolve: (result: PulipSpeakResult) => void;
	reject: (error: Error) => void;
	timer: ReturnType<typeof setTimeout> | null;
	resumeTimer: ReturnType<typeof setTimeout> | null;
	initialResume: Promise<void> | null;
	resumingAudio: boolean;
	queuedChunks: QueuedPcmChunk[];
	onPlaybackStart?: (playback: AudioPlaybackClock) => void;
	onDurationChange?: (durationSeconds: number) => void;
	playbackStarted: boolean;
	chunksEnded: boolean;
	pendingNodes: number;
	nextStartTime: number;
	originAt: number | null;
	totalDuration: number;
	scheduledChunks: ScheduledPcmChunk[];
}

interface PendingInspect {
	id: number;
	resolve: (result: CustomBrowserVoiceInspectionResult) => void;
	timer: ReturnType<typeof setTimeout> | null;
}

export class PulipTtsEngine {
	private worker: PulipWorkerLike | null = null;
	private audioCtx: PulipAudioContextLike | null = null;
	private activeSources = new Set<PulipAudioBufferSourceNodeLike>();
	private speakGen = 0;
	private latestRequestId = 0;
	private nextInspectId = 1;
	private pending: PendingSpeak | null = null;
	private pendingInspects = new Map<number, PendingInspect>();
	private modelReady = false;
	private loadedModelKey: string | null = null;
	private builtinSupportsEmotion = false;
	private builtinProbeTriggered = false;
	private permanentFailure: PulipFallbackError | null = null;
	private initFailureCount = 0;
	private status: PulipStatus = IDLE_PULIP_STATUS;
	private statusListeners = new Set<PulipStatusListener>();
	private readonly createWorkerFn: () => PulipWorkerLike;
	private readonly createAudioContextFn: () => PulipAudioContextLike;
	private readonly readCustomModelFn: (
		modelId: string,
	) => Promise<{ meta: CustomBrowserVoiceMetadata; bytes: Uint8Array } | null>;
	private readonly initTimeoutMs: number;
	private readonly synthTimeoutMs: number;
	private readonly inspectTimeoutMs: number;
	private readonly audioResumeTimeoutMs: number;
	private readonly maxInitFailures: number;

	constructor(deps: PulipEngineDeps = {}) {
		this.createWorkerFn = deps.createWorker ?? defaultCreateWorker;
		this.createAudioContextFn =
			deps.createAudioContext ?? defaultCreateAudioContext;
		this.readCustomModelFn =
			deps.readCustomModel ??
			((modelId) => readCustomBrowserVoiceModel(modelId));
		this.initTimeoutMs = deps.initTimeoutMs ?? PULIP_DEFAULT_INIT_TIMEOUT_MS;
		this.synthTimeoutMs = deps.synthTimeoutMs ?? PULIP_DEFAULT_SYNTH_TIMEOUT_MS;
		this.inspectTimeoutMs =
			deps.inspectTimeoutMs ?? PULIP_DEFAULT_INSPECT_TIMEOUT_MS;
		this.audioResumeTimeoutMs =
			deps.audioResumeTimeoutMs ?? PULIP_DEFAULT_AUDIO_RESUME_TIMEOUT_MS;
		this.maxInitFailures =
			deps.maxInitFailures ?? PULIP_DEFAULT_MAX_INIT_FAILURES;
	}

	/** Whether a permanent init failure has been latched for the current session. */
	isPermanentlyDisabled(): boolean {
		return this.permanentFailure !== null;
	}

	/** Returns the latched permanent init failure, if any. */
	getPermanentFailure(): PulipFallbackError | null {
		return this.permanentFailure;
	}

	/** Read-only current lifecycle status of this engine instance. */
	getStatus(): PulipStatus {
		return this.status;
	}

	/** Whether the loaded built-in PulipTTS ONNX model supports 4-axis emotion conditioning. */
	getBuiltinSupportsEmotion(): boolean {
		return this.builtinSupportsEmotion;
	}

	/** Subscribe to lifecycle status changes (`idle` | `downloading` | `ready` | `fallback`). */
	subscribeStatus(listener: PulipStatusListener): () => void {
		this.statusListeners.add(listener);
		return () => {
			this.statusListeners.delete(listener);
		};
	}

	private setStatus(phase: PulipStatusPhase, progress: number): void {
		const clamped = Number.isFinite(progress)
			? Math.max(0, Math.min(1, progress))
			: 0;
		const supportsEmotion = this.builtinSupportsEmotion;
		if (
			this.status.phase === phase &&
			this.status.progress === clamped &&
			Boolean(this.status.builtinSupportsEmotion) === supportsEmotion
		) {
			return;
		}
		this.status = Object.freeze(
			supportsEmotion
				? { phase, progress: clamped, builtinSupportsEmotion: true }
				: { phase, progress: clamped },
		);
		for (const listener of this.statusListeners) {
			try {
				listener(this.status);
			} catch {
				// isolate subscriber errors from TTS synthesis
			}
		}
	}

	/** Reset session-latched failure counters (useful for isolated tests). */
	resetSessionState(): void {
		this.permanentFailure = null;
		this.initFailureCount = 0;
		this.builtinSupportsEmotion = false;
		this.builtinProbeTriggered = false;
		this.setStatus("idle", 0);
	}

	/**
	 * Probe built-in model capabilities ONLY when the model is already present in
	 * CacheStorage (`naia-pulip-tts-v2`). Never triggers a cold network download.
	 */
	async probeCachedBuiltinCapabilities(): Promise<boolean> {
		if (this.builtinSupportsEmotion) return true;
		if (this.permanentFailure) return false;
		if (this.modelReady && this.loadedModelKey === BUILTIN_MODEL_KEY) {
			return this.builtinSupportsEmotion;
		}
		if (this.builtinProbeTriggered) {
			return this.builtinSupportsEmotion;
		}
		if (
			typeof WebAssembly !== "object" ||
			typeof WebAssembly.instantiate !== "function"
		) {
			return false;
		}
		let hasCachedModel = false;
		try {
			if (
				typeof caches === "undefined" ||
				typeof caches.open !== "function"
			) {
				return false;
			}
			const cache = await caches.open(PULIP_CACHE_NAME);
			const keys = await cache.keys();
			hasCachedModel = keys.some((req) => {
				const url = typeof req === "string" ? req : req?.url ?? "";
				return url.includes("model.int8.onnx");
			});
		} catch {
			return false;
		}
		if (!hasCachedModel) {
			return false;
		}
		if (
			this.builtinSupportsEmotion ||
			this.permanentFailure ||
			this.builtinProbeTriggered ||
			(this.modelReady && this.loadedModelKey === BUILTIN_MODEL_KEY)
		) {
			return this.builtinSupportsEmotion;
		}
		this.builtinProbeTriggered = true;
		try {
			const worker = this.ensureWorker();
			worker.postMessage({ type: "init" });
		} catch (err) {
			this.builtinProbeTriggered = false;
			Logger.debug(TAG, "Cached built-in capability probe skipped", {
				error: err instanceof Error ? err.message : String(err),
			});
			return false;
		}
		return this.builtinSupportsEmotion;
	}

	/** Lazily create and unlock the AudioContext with default device sample rate. */
	unlockAudioContext(): PulipAudioContextLike | null {
		try {
			const ctx = this.ensureAudioContext();
			if (
				(ctx.state === "suspended" || (ctx.state as string) === "interrupted") &&
				typeof ctx.resume === "function"
			) {
				void ctx.resume().catch(() => {});
			}
			return ctx;
		} catch {
			return null;
		}
	}

	/** Read-only audio/worker diagnostic state. Never creates AudioContext or spawns Worker. */
	getAudioDebugState(): {
		audioContextState: string | null;
		workerSpawned: boolean;
	} {
		return {
			audioContextState: this.audioCtx ? String(this.audioCtx.state) : null,
			workerSpawned: this.worker !== null,
		};
	}

	/** Re-unlock an already-created AudioContext if iOS/mobile suspended or interrupted it. Never spawns a worker. */
	reunlockAudioContextIfSuspended(): void {
		const ctx = this.audioCtx;
		if (!ctx) return;
		if (
			(ctx.state === "suspended" || (ctx.state as string) === "interrupted") &&
			typeof ctx.resume === "function"
		) {
			void ctx.resume().catch(() => {});
		}
	}

	private ensureAudioContext(): PulipAudioContextLike {
		if (this.audioCtx?.state === "closed") {
			this.audioCtx = null;
		}
		if (!this.audioCtx) {
			const preUnlocked =
				this.createAudioContextFn === defaultCreateAudioContext
					? consumePreUnlockedPulipAudioContext()
					: null;
			this.audioCtx =
				(preUnlocked as unknown as PulipAudioContextLike | null) ??
				this.createAudioContextFn();
		}
		return this.audioCtx;
	}

	private ensureWorker(): PulipWorkerLike {
		if (this.worker) return this.worker;
		const worker = this.createWorkerFn();
		worker.onmessage = (event: MessageEvent) => {
			this.handleWorkerMessage(event.data);
		};
		worker.onerror = (event: ErrorEvent) => {
			const msg = event?.message || "PulipTTS worker error";
			Logger.warn(TAG, "Worker error", { message: msg });
			const hadPendingSpeak = this.pending !== null;
			const isBackgroundProbe =
				!hadPendingSpeak && this.pendingInspects.size === 0;
			const wasCustomOnly =
				(this.pending?.isCustom ?? false) ||
				(!hadPendingSpeak && this.pendingInspects.size > 0);
			this.failAllPendingInspects(msg);
			if (isBackgroundProbe) {
				this.builtinProbeTriggered = false;
				this.terminateWorker();
				return;
			}
			const err = new PulipFallbackError("worker-error", msg);
			if (!wasCustomOnly) {
				this.setStatus("fallback", 0);
				this.recordFailureForLatch(err);
			}
			this.failPending(err, !wasCustomOnly);
			this.terminateWorker();
		};
		this.worker = worker;
		return worker;
	}

	private terminateWorker(): void {
		if (!this.worker) return;
		try {
			this.worker.terminate();
		} catch {
			// best-effort terminate
		}
		this.worker = null;
		this.modelReady = false;
		this.loadedModelKey = null;
	}

	private failAllPendingInspects(error: string): void {
		for (const [, pending] of this.pendingInspects) {
			if (pending.timer !== null) clearTimeout(pending.timer);
			pending.resolve({
				ok: false,
				supportsEmotion: false,
				voiceCount: 1,
				defaultSpeakerIndex: 0,
				error,
			});
		}
		this.pendingInspects.clear();
	}

	private postCancelToWorker(): void {
		if (!this.worker) return;
		try {
			this.worker.postMessage({ type: "cancel", id: this.latestRequestId });
		} catch {
			// ignore worker post errors on cancel
		}
	}

	private latchPermanentFailure(err: PulipFallbackError): void {
		if (!this.permanentFailure) {
			this.permanentFailure = err;
			Logger.warn(TAG, "Permanent init failure latched for session", {
				code: err.code,
				message: err.message,
				initFailureCount: this.initFailureCount,
			});
		}
		this.setStatus("fallback", 0);
		this.terminateWorker();
	}

	private recordFailureForLatch(err: PulipFallbackError): void {
		if (isPermanentInitFailure(err.code, err.message, this.modelReady)) {
			this.latchPermanentFailure(err);
			return;
		}
		if (!this.modelReady) {
			this.initFailureCount++;
			if (this.initFailureCount >= this.maxInitFailures) {
				this.latchPermanentFailure(err);
			}
		}
	}

	private stopActiveSources(): void {
		for (const src of this.activeSources) {
			try {
				src.onended = null;
				src.stop();
			} catch {
				// already stopped
			}
		}
		this.activeSources.clear();
	}

	private clearPendingTimers(pending: PendingSpeak): void {
		if (pending.timer !== null) {
			clearTimeout(pending.timer);
			pending.timer = null;
		}
		if (pending.resumeTimer !== null) {
			clearTimeout(pending.resumeTimer);
			pending.resumeTimer = null;
		}
	}

	private failPending(err: Error, markFallbackStatus = true): void {
		const current = this.pending;
		if (markFallbackStatus) {
			this.setStatus("fallback", 0);
		}
		if (!current) return;
		this.pending = null;
		this.clearPendingTimers(current);
		current.queuedChunks.length = 0;
		this.stopActiveSources();
		current.reject(err);
	}

	private cancelAndFailPending(current: PendingSpeak, err: Error): void {
		if (this.pending !== current) return;
		this.latestRequestId++;
		this.postCancelToWorker();
		this.failPending(err);
	}

	private armSynthTimer(pending: PendingSpeak, timeoutMs: number): void {
		if (pending.timer !== null) {
			clearTimeout(pending.timer);
			pending.timer = null;
		}
		pending.timer = setTimeout(() => {
			if (this.pending !== pending) return;
			const isInitTimeout = !this.modelReady && !pending.isCustom;
			this.pending = null;
			this.clearPendingTimers(pending);
			pending.queuedChunks.length = 0;
			this.stopActiveSources();
			this.latestRequestId++;
			Logger.warn(TAG, "speak:timeout", {
				id: pending.id,
				timeoutMs,
				isInitTimeout,
				isCustom: pending.isCustom,
			});
			const timeoutErr = new PulipFallbackError(
				"timeout",
				`PulipTTS timed out after ${timeoutMs}ms`,
			);
			if (!pending.isCustom) {
				this.setStatus("fallback", 0);
			}
			if (isInitTimeout) {
				this.terminateWorker();
				this.recordFailureForLatch(timeoutErr);
			} else {
				this.postCancelToWorker();
			}
			pending.reject(timeoutErr);
		}, timeoutMs);
	}

	private handleWorkerMessage(data: unknown): void {
		if (!data || typeof data !== "object") return;
		const msg = data as {
			type?: string;
			id?: number;
			code?: string;
			message?: string;
			value?: number;
			progress?: number;
			pcm?: Float32Array;
			sampleRate?: number;
			last?: boolean;
			modelKey?: string;
			ok?: boolean;
			supportsEmotion?: boolean;
			voiceCount?: number;
			defaultSpeakerIndex?: number;
			packName?: string;
			speakers?: CustomBrowserVoiceSpeaker[];
			emotions?: CustomBrowserVoiceEmotionPresetId[];
			inputNames?: string[];
			outputNames?: string[];
			error?: string;
		};
		if (msg.type === "inspect-result" && typeof msg.id === "number") {
			const pendingInspect = this.pendingInspects.get(msg.id);
			if (!pendingInspect) return;
			this.pendingInspects.delete(msg.id);
			if (pendingInspect.timer !== null) clearTimeout(pendingInspect.timer);
			pendingInspect.resolve({
				ok: msg.ok === true,
				supportsEmotion: msg.supportsEmotion === true,
				voiceCount:
					typeof msg.voiceCount === "number" && msg.voiceCount >= 1
						? msg.voiceCount
						: 1,
				defaultSpeakerIndex:
					typeof msg.defaultSpeakerIndex === "number" &&
					msg.defaultSpeakerIndex >= 0
						? msg.defaultSpeakerIndex
						: 0,
				...(typeof msg.packName === "string" && msg.packName.trim()
					? { packName: msg.packName.trim() }
					: {}),
				...(Array.isArray(msg.speakers) && msg.speakers.length > 0
					? { speakers: msg.speakers }
					: {}),
				...(Array.isArray(msg.emotions) && msg.emotions.length > 0
					? { emotions: msg.emotions }
					: {}),
				inputNames: Array.isArray(msg.inputNames) ? msg.inputNames : undefined,
				outputNames: Array.isArray(msg.outputNames)
					? msg.outputNames
					: undefined,
				error: typeof msg.error === "string" ? msg.error : undefined,
			});
			return;
		}
		if (msg.type === "ready") {
			this.modelReady = true;
			this.loadedModelKey =
				typeof msg.modelKey === "string" && msg.modelKey.length > 0
					? msg.modelKey
					: (this.pending?.modelKey ?? BUILTIN_MODEL_KEY);
			if (this.loadedModelKey === BUILTIN_MODEL_KEY) {
				this.builtinSupportsEmotion = msg.supportsEmotion === true;
			}
			this.initFailureCount = 0;
			this.setStatus("ready", 1);
			Logger.debug(TAG, "Model ready in worker", {
				modelKey: this.loadedModelKey,
				builtinSupportsEmotion: this.builtinSupportsEmotion,
			});
			return;
		}
		if (msg.type === "progress") {
			if (!this.modelReady) {
				const raw =
					typeof msg.value === "number"
						? msg.value
						: typeof msg.progress === "number"
							? msg.progress
							: this.status.progress;
				this.setStatus("downloading", raw);
			}
			return;
		}
		if (msg.type === "error") {
			if (
				typeof msg.id === "number" &&
				this.pending &&
				msg.id !== this.pending.id
			) {
				return;
			}
			if (!this.pending) {
				this.builtinProbeTriggered = false;
				Logger.debug(TAG, "Background PulipTTS worker probe error ignored", {
					code: msg.code,
					message: msg.message,
				});
				return;
			}
			const isCustomPending = this.pending.isCustom === true;
			const reason = mapWorkerErrorCode(msg.code);
			const err = new PulipFallbackError(
				reason,
				msg.message || "PulipTTS synthesis failed",
			);
			if (!isCustomPending) {
				this.setStatus("fallback", 0);
				this.recordFailureForLatch(err);
			}
			this.failPending(err, !isCustomPending);
			return;
		}
		if (msg.type === "chunk") {
			const current = this.pending;
			if (!current || msg.id !== current.id || msg.id !== this.latestRequestId) {
				// Stale chunk from a cancelled/superseded request: drop silently.
				return;
			}
			this.modelReady = true;
			this.loadedModelKey =
				typeof msg.modelKey === "string" && msg.modelKey.length > 0
					? msg.modelKey
					: current.modelKey;
			this.initFailureCount = 0;
			this.setStatus("ready", 1);

			if (msg.last) {
				if (current.timer !== null) {
					clearTimeout(current.timer);
					current.timer = null;
				}
				current.chunksEnded = true;
			} else {
				this.armSynthTimer(current, this.synthTimeoutMs);
			}

			const pcm =
				msg.pcm instanceof Float32Array ? msg.pcm : new Float32Array(0);
			const sampleRate =
				typeof msg.sampleRate === "number" && msg.sampleRate > 0
					? msg.sampleRate
					: PULIP_SAMPLE_RATE;

			if (pcm.length > 0) {
				this.enqueueOrScheduleChunk(current, pcm, sampleRate);
			} else if (
				current.chunksEnded &&
				!current.resumingAudio &&
				current.pendingNodes === 0
			) {
				this.pending = null;
				this.clearPendingTimers(current);
				current.resolve({ played: current.playbackStarted });
			}
		}
	}

	private enqueueOrScheduleChunk(
		current: PendingSpeak,
		pcm: Float32Array,
		sampleRate: number,
	): void {
		let ctx: PulipAudioContextLike;
		try {
			ctx = this.ensureAudioContext();
		} catch (err) {
			this.cancelAndFailPending(
				current,
				new PulipFallbackError(
					"audio-context-error",
					err instanceof Error ? err.message : String(err),
				),
			);
			return;
		}

		if (ctx.state === "closed") {
			this.audioCtx = null;
			this.cancelAndFailPending(
				current,
				new PulipFallbackError("audio-context-error", "AudioContext is closed"),
			);
			return;
		}

		if (ctx.state === "suspended" || ctx.state === "interrupted") {
			current.queuedChunks.push({ pcm, sampleRate });
			if (!current.resumingAudio) {
				current.resumingAudio = true;
				void this.resumeAndFlushQueuedChunks(current, ctx);
			}
			return;
		}

		if (current.resumingAudio || current.queuedChunks.length > 0) {
			current.queuedChunks.push({ pcm, sampleRate });
			return;
		}

		this.schedulePcmChunk(current, ctx, pcm, sampleRate);
	}

	private async resumeAndFlushQueuedChunks(
		current: PendingSpeak,
		ctx: PulipAudioContextLike,
	): Promise<void> {
		if (typeof ctx.resume !== "function") {
			this.cancelAndFailPending(
				current,
				new PulipFallbackError(
					"audio-context-error",
					`AudioContext is ${ctx.state} and cannot resume`,
				),
			);
			return;
		}

		let resumeCall: Promise<void>;
		try {
			resumeCall = current.initialResume ?? Promise.resolve(ctx.resume());
			current.initialResume = null;
		} catch (err) {
			this.cancelAndFailPending(
				current,
				new PulipFallbackError(
					"audio-context-error",
					err instanceof Error ? err.message : String(err),
				),
			);
			return;
		}

		try {
			await new Promise<void>((resolve, reject) => {
				let settled = false;
				const finish = (cb: () => void) => {
					if (settled) return;
					settled = true;
					if (current.resumeTimer !== null) {
						clearTimeout(current.resumeTimer);
						current.resumeTimer = null;
					}
					cb();
				};

				current.resumeTimer = setTimeout(() => {
					finish(() =>
						reject(
							new PulipFallbackError(
								"audio-context-error",
								`AudioContext remained ${ctx.state} after ${this.audioResumeTimeoutMs}ms`,
							),
						),
					);
				}, this.audioResumeTimeoutMs);

				resumeCall.then(
					() => finish(resolve),
					(err) =>
						finish(() =>
							reject(
								err instanceof PulipFallbackError
									? err
									: new PulipFallbackError(
											"audio-context-error",
											err instanceof Error ? err.message : String(err),
										),
							),
						),
				);
			});
		} catch (err) {
			if (this.pending !== current) return;
			Logger.warn(TAG, "AudioContext resume failed; triggering fallback", {
				id: current.id,
				state: ctx.state,
				error: err instanceof Error ? err.message : String(err),
			});
			this.cancelAndFailPending(
				current,
				err instanceof PulipFallbackError
					? err
					: new PulipFallbackError(
							"audio-context-error",
							err instanceof Error ? err.message : String(err),
						),
			);
			return;
		}

		if (this.pending !== current) return;

		if (
			ctx.state === "suspended" ||
			ctx.state === "interrupted" ||
			ctx.state === "closed"
		) {
			Logger.warn(TAG, "AudioContext remained suspended after resume()", {
				id: current.id,
				state: ctx.state,
			});
			this.cancelAndFailPending(
				current,
				new PulipFallbackError(
					"audio-context-error",
					`AudioContext remained ${ctx.state} after resume()`,
				),
			);
			return;
		}

		current.resumingAudio = false;
		const queued = current.queuedChunks.splice(0);
		for (const item of queued) {
			if (this.pending !== current) return;
			this.schedulePcmChunk(current, ctx, item.pcm, item.sampleRate);
		}
		if (
			this.pending === current &&
			current.chunksEnded &&
			current.pendingNodes === 0
		) {
			this.pending = null;
			this.clearPendingTimers(current);
			current.resolve({ played: current.playbackStarted });
		}
	}

	private schedulePcmChunk(
		current: PendingSpeak,
		ctx: PulipAudioContextLike,
		pcm: Float32Array,
		sampleRate: number,
	): void {
		try {
			const buffer = ctx.createBuffer(1, pcm.length, sampleRate);
			buffer.getChannelData(0).set(pcm);
			const source = ctx.createBufferSource();
			source.buffer = buffer;
			source.connect(ctx.destination);

			const now = ctx.currentTime;
			const startAt = Math.max(now + 0.01, current.nextStartTime);
			const chunkDuration =
				Number.isFinite(buffer.duration) && buffer.duration > 0
					? buffer.duration
					: pcm.length / sampleRate;
			source.start(startAt);
			current.nextStartTime = startAt + chunkDuration;
			current.pendingNodes++;
			this.activeSources.add(source);

			if (current.originAt === null) {
				current.originAt = startAt;
			}
			const originAt = current.originAt;
			current.scheduledChunks.push({
				startAt: Math.max(0, startAt - originAt),
				duration: chunkDuration,
				pcm,
				sampleRate,
			});
			current.totalDuration = Math.max(
				current.totalDuration,
				startAt + chunkDuration - originAt,
			);

			if (!current.playbackStarted) {
				current.playbackStarted = true;
				const clock = () => Math.max(0, ctx.currentTime - originAt);
				const duration = () => current.totalDuration;
				const readSpeechLevel = () =>
					measureScheduledPcmSpeechLevel(current.scheduledChunks, clock());
				current.onPlaybackStart?.({
					clock,
					duration,
					readSpeechLevel,
				});
			} else {
				current.onDurationChange?.(current.totalDuration);
			}

			source.onended = () => {
				this.activeSources.delete(source);
				if (this.pending !== current) return;
				current.pendingNodes--;
				if (
					current.chunksEnded &&
					!current.resumingAudio &&
					current.pendingNodes === 0
				) {
					this.pending = null;
					this.clearPendingTimers(current);
					current.resolve({ played: true });
				}
			};
		} catch (err) {
			this.cancelAndFailPending(
				current,
				new PulipFallbackError(
					"audio-context-error",
					err instanceof Error ? err.message : String(err),
				),
			);
		}
	}

	private cancelPendingInternal(): void {
		this.latestRequestId++;
		this.stopActiveSources();
		if (this.pending) {
			const prev = this.pending;
			this.pending = null;
			this.clearPendingTimers(prev);
			prev.queuedChunks.length = 0;
			prev.resolve({ played: prev.playbackStarted, cancelled: true });
		}
		this.postCancelToWorker();
	}

	/** Cancel any in-flight synthesis or playing PCM audio. */
	cancel(): void {
		this.speakGen++;
		this.cancelPendingInternal();
	}

	/** Inspect uploaded `.onnx` / `.onnx.gz` bytes inside the Pulip worker before saving. */
	inspectModelBytes(
		bytes: Uint8Array,
		opts?: { fileName?: string; timeoutMs?: number },
	): Promise<CustomBrowserVoiceInspectionResult> {
		if (
			typeof WebAssembly !== "object" ||
			typeof WebAssembly.instantiate !== "function"
		) {
			return Promise.resolve({
				ok: false,
				supportsEmotion: false,
				voiceCount: 1,
				defaultSpeakerIndex: 0,
				error: "WebAssembly is unavailable",
			});
		}
		let worker: PulipWorkerLike;
		try {
			worker = this.ensureWorker();
		} catch (err) {
			return Promise.resolve({
				ok: false,
				supportsEmotion: false,
				voiceCount: 1,
				defaultSpeakerIndex: 0,
				error: err instanceof Error ? err.message : String(err),
			});
		}
		const id = this.nextInspectId++;
		const timeoutMs = opts?.timeoutMs ?? this.inspectTimeoutMs;
		const copy = new Uint8Array(bytes.byteLength);
		copy.set(bytes);

		return new Promise<CustomBrowserVoiceInspectionResult>((resolve) => {
			const timer = setTimeout(() => {
				if (!this.pendingInspects.has(id)) return;
				this.pendingInspects.delete(id);
				resolve({
					ok: false,
					supportsEmotion: false,
					voiceCount: 1,
					defaultSpeakerIndex: 0,
					error: `Model inspection timed out after ${timeoutMs}ms`,
				});
			}, timeoutMs);
			this.pendingInspects.set(id, { id, resolve, timer });
			try {
				worker.postMessage(
					{
						type: "inspect",
						id,
						bytes: copy.buffer,
						fileName: opts?.fileName ?? "",
					},
					[copy.buffer],
				);
			} catch (err) {
				this.pendingInspects.delete(id);
				clearTimeout(timer);
				resolve({
					ok: false,
					supportsEmotion: false,
					voiceCount: 1,
					defaultSpeakerIndex: 0,
					error: err instanceof Error ? err.message : String(err),
				});
			}
		});
	}

	/** Evict a cached custom model session inside the worker (e.g., on delete/replace). */
	invalidateCustomModel(modelId: string): void {
		const targetKey = `custom:${modelId}`;
		if (this.loadedModelKey === targetKey) {
			this.loadedModelKey = null;
			this.modelReady = false;
		}
		if (!this.worker) return;
		try {
			this.worker.postMessage({
				type: "invalidate-custom",
				modelKey: targetKey,
			});
		} catch {
			// ignore worker post errors
		}
	}

	/** Synthesize and play a single Korean utterance through PulipTTS (built-in or custom OPFS/Bridge model). */
	speak(opts: PulipSpeakOptions): Promise<PulipSpeakResult> {
		const text = opts.text.trim();
		if (!text) return Promise.resolve({ played: false });

		const myGen = ++this.speakGen;

		const customTarget = parseCustomBrowserVoiceId(opts.voice);
		if (!customTarget) {
			return this.speakInternal({
				...opts,
				text,
				modelKey: BUILTIN_MODEL_KEY,
				voiceId: resolvePulipVoiceId(opts.voice),
				customBytes: null,
				isCustom: false,
			});
		}

		// Custom browser voice path: read from OPFS/Bridge WebFs, transfer to worker,
		// and gracefully fall back to built-in PulipTTS if missing or failing.
		return this.speakCustomWithFallback(opts, text, customTarget, myGen);
	}

	private async speakCustomWithFallback(
		opts: PulipSpeakOptions,
		text: string,
		customTarget: { modelId: string; speakerIndex?: number },
		myGen: number,
	): Promise<PulipSpeakResult> {
		const fallbackToBuiltin = () =>
			this.speakInternal({
				...opts,
				text,
				voice: DEFAULT_PULIP_VOICE,
				emotion: undefined,
				modelKey: BUILTIN_MODEL_KEY,
				voiceId: PULIP_VOICE_IDS[DEFAULT_PULIP_VOICE],
				customBytes: null,
				isCustom: false,
			});

		let loaded: { meta: CustomBrowserVoiceMetadata; bytes: Uint8Array } | null =
			null;
		try {
			loaded = await this.readCustomModelFn(customTarget.modelId);
		} catch (err) {
			if (myGen !== this.speakGen) return { played: false };
			Logger.warn(
				TAG,
				"Failed reading custom browser voice model; falling back to built-in PulipTTS",
				{
					modelId: customTarget.modelId,
					error: err instanceof Error ? err.message : String(err),
				},
			);
			return fallbackToBuiltin();
		}

		if (myGen !== this.speakGen) return { played: false };

		if (!loaded || loaded.bytes.byteLength === 0) {
			Logger.warn(
				TAG,
				"Custom browser voice model missing; falling back to built-in PulipTTS",
				{ modelId: customTarget.modelId },
			);
			return fallbackToBuiltin();
		}

		const maxSpeaker = Math.max(0, (loaded.meta.voiceCount || 1) - 1);
		const speakerIdx =
			typeof customTarget.speakerIndex === "number" &&
			customTarget.speakerIndex >= 0 &&
			customTarget.speakerIndex <= maxSpeaker
				? customTarget.speakerIndex
				: Math.max(0, Math.min(maxSpeaker, loaded.meta.defaultSpeakerIndex));
		const modelKey = `custom:${customTarget.modelId}`;

		try {
			return await this.speakInternal({
				...opts,
				text,
				modelKey,
				voiceId: speakerIdx,
				customBytes: loaded.bytes,
				isCustom: true,
			});
		} catch (err) {
			if (myGen !== this.speakGen) return { played: false };
			if (
				err instanceof PulipFallbackError &&
				(err.code === "wasm-unsupported" ||
					err.code === "worker-unsupported" ||
					err.code === "audio-context-error" ||
					err.code === "aborted")
			) {
				throw err;
			}
			Logger.warn(
				TAG,
				"Custom browser voice synthesis failed; falling back to built-in PulipTTS",
				{
					modelId: customTarget.modelId,
					error: err instanceof Error ? err.message : String(err),
				},
			);
			this.invalidateCustomModel(customTarget.modelId);
			return fallbackToBuiltin();
		}
	}

	private speakInternal(opts: {
		text: string;
		voice?: string;
		speed?: number;
		pitch?: number;
		range?: number;
		emotion?: readonly [number, number, number, number] | null;
		onPlaybackStart?: (playback: AudioPlaybackClock) => void;
		onDurationChange?: (durationSeconds: number) => void;
		modelKey: string;
		voiceId: number;
		customBytes: Uint8Array | null;
		isCustom: boolean;
	}): Promise<PulipSpeakResult> {
		if (!opts.isCustom && this.permanentFailure) {
			this.setStatus("fallback", 0);
			Logger.debug(TAG, "speak:latched-fallback", {
				code: this.permanentFailure.code,
			});
			return Promise.reject(this.permanentFailure);
		}

		if (
			typeof WebAssembly !== "object" ||
			typeof WebAssembly.instantiate !== "function"
		) {
			const err = new PulipFallbackError(
				"wasm-unsupported",
				"WebAssembly is unavailable",
			);
			this.latchPermanentFailure(err);
			return Promise.reject(err);
		}

		// Supersede any previous request cleanly.
		if (this.pending) {
			this.cancelPendingInternal();
		}

		// Unlock/prepare AudioContext synchronously if possible (iOS Safari gesture safety).
		let initialResume: Promise<void> | null = null;
		try {
			const ctx = this.ensureAudioContext();
			if (
				(ctx.state === "suspended" || ctx.state === "interrupted") &&
				typeof ctx.resume === "function"
			) {
				initialResume = Promise.resolve(ctx.resume());
				initialResume.catch(() => {});
			}
		} catch (err) {
			this.setStatus("fallback", 0);
			return Promise.reject(
				new PulipFallbackError(
					"audio-context-error",
					err instanceof Error ? err.message : String(err),
				),
			);
		}

		let worker: PulipWorkerLike;
		try {
			worker = this.ensureWorker();
		} catch (err) {
			const wrapped =
				err instanceof PulipFallbackError
					? err
					: new PulipFallbackError(
							"worker-error",
							err instanceof Error ? err.message : String(err),
						);
			if (!opts.isCustom) {
				this.setStatus("fallback", 0);
				this.recordFailureForLatch(wrapped);
			}
			return Promise.reject(wrapped);
		}

		const id = ++this.latestRequestId;
		const needsModelLoad = this.loadedModelKey !== opts.modelKey;
		const timeoutMs =
			this.modelReady && !needsModelLoad
				? this.synthTimeoutMs
				: this.initTimeoutMs;

		if (!opts.isCustom && !this.modelReady) {
			this.setStatus(
				"downloading",
				this.status.phase === "downloading" ? this.status.progress : 0,
			);
		}

		Logger.debug(TAG, "speak:start", {
			id,
			voiceId: opts.voiceId,
			modelKey: opts.modelKey,
			textLen: opts.text.length,
			modelReady: this.modelReady,
		});

		return new Promise<PulipSpeakResult>((resolve, reject) => {
			const pending: PendingSpeak = {
				id,
				modelKey: opts.modelKey,
				isCustom: opts.isCustom,
				resolve,
				reject,
				timer: null,
				resumeTimer: null,
				initialResume,
				resumingAudio: false,
				queuedChunks: [],
				onPlaybackStart: opts.onPlaybackStart,
				onDurationChange: opts.onDurationChange,
				playbackStarted: false,
				chunksEnded: false,
				pendingNodes: 0,
				nextStartTime: 0,
				originAt: null,
				totalDuration: 0,
				scheduledChunks: [],
			};

			this.pending = pending;
			this.armSynthTimer(pending, timeoutMs);

			try {
				const payload: Record<string, unknown> = {
					type: "speak",
					id,
					sentences: [opts.text],
					voice: opts.voiceId,
					speed: opts.speed ?? 1.0,
					pitch: opts.pitch ?? 0.0,
					range: opts.range ?? 1.0,
					modelKey: opts.modelKey,
				};
				if (opts.emotion) {
					payload.emotion = normalizeEmotionVector(opts.emotion);
				}
				const transfer: Transferable[] = [];
				if (opts.isCustom && opts.customBytes && needsModelLoad) {
					const copy = new Uint8Array(opts.customBytes.byteLength);
					copy.set(opts.customBytes);
					payload.modelBytes = copy.buffer;
					transfer.push(copy.buffer);
				}
				if (transfer.length > 0) {
					worker.postMessage(payload, transfer);
				} else {
					worker.postMessage(payload);
				}
			} catch (err) {
				const wrapped = new PulipFallbackError(
					"worker-error",
					err instanceof Error ? err.message : String(err),
				);
				if (!opts.isCustom) {
					this.recordFailureForLatch(wrapped);
				}
				this.failPending(wrapped, !opts.isCustom);
			}
		});
	}

	dispose(): void {
		this.cancel();
		this.failAllPendingInspects("PulipTTS engine disposed");
		this.terminateWorker();
		this.audioCtx = null;
		this.builtinSupportsEmotion = false;
		this.builtinProbeTriggered = false;
		this.setStatus("idle", 0);
	}
}

let sharedEngine: PulipTtsEngine | null = null;
let sharedEngineUnsub: (() => void) | null = null;
let sharedStatusSnapshot: PulipStatus = IDLE_PULIP_STATUS;
const sharedStatusListeners = new Set<PulipStatusListener>();

function emitSharedStatus(next: PulipStatus): void {
	if (
		sharedStatusSnapshot.phase === next.phase &&
		sharedStatusSnapshot.progress === next.progress &&
		Boolean(sharedStatusSnapshot.builtinSupportsEmotion) ===
			Boolean(next.builtinSupportsEmotion)
	) {
		return;
	}
	sharedStatusSnapshot = next;
	for (const listener of sharedStatusListeners) {
		try {
			listener(sharedStatusSnapshot);
		} catch {
			// isolate subscriber errors
		}
	}
}

function attachSharedEngine(engine: PulipTtsEngine | null): void {
	sharedEngineUnsub?.();
	sharedEngineUnsub = null;
	sharedEngine = engine;
	if (engine) {
		sharedEngineUnsub = engine.subscribeStatus((next) => {
			emitSharedStatus(next);
		});
		emitSharedStatus(engine.getStatus());
	} else {
		emitSharedStatus(IDLE_PULIP_STATUS);
	}
}

let sharedGestureUnlockInstalled = false;

function ensurePulipGestureReunlockListener(): void {
	if (
		sharedGestureUnlockInstalled ||
		typeof window === "undefined" ||
		typeof window.addEventListener !== "function"
	) {
		return;
	}
	sharedGestureUnlockInstalled = true;
	const onGesture = () => {
		sharedEngine?.reunlockAudioContextIfSuspended();
	};
	window.addEventListener("pointerdown", onGesture, { passive: true });
	window.addEventListener("touchend", onGesture, { passive: true });
}

function getSharedPulipEngine(): PulipTtsEngine {
	if (!sharedEngine) {
		attachSharedEngine(new PulipTtsEngine());
	}
	ensurePulipGestureReunlockListener();
	return sharedEngine!;
}

/** Read-only current PulipTTS status (`idle` | `downloading` | `ready` | `fallback`). Never spawns a worker. */
export function getPulipStatus(): PulipStatus {
	return sharedEngine ? sharedEngine.getStatus() : sharedStatusSnapshot;
}

/** Subscribe to PulipTTS status updates. Returns an unsubscribe function and never spawns a worker. */
export function subscribePulipStatus(
	listener: PulipStatusListener,
): () => void {
	sharedStatusListeners.add(listener);
	return () => {
		sharedStatusListeners.delete(listener);
	};
}

/** Speak a Korean utterance via the lazy singleton PulipTTS engine. */
export function speakWithPulipTts(
	opts: PulipSpeakOptions,
): Promise<PulipSpeakResult> {
	return getSharedPulipEngine().speak(opts);
}

/** Probe cached built-in PulipTTS model capabilities without triggering a cold network download. */
export function probeCachedPulipBuiltinCapabilities(): Promise<boolean> {
	return getSharedPulipEngine().probeCachedBuiltinCapabilities();
}

/** Inspect custom `.onnx` / `.onnx.gz` bytes in the Pulip worker before saving. */
export function inspectCustomBrowserVoiceBytes(
	bytes: Uint8Array,
	opts?: { fileName?: string; timeoutMs?: number },
): Promise<CustomBrowserVoiceInspectionResult> {
	return getSharedPulipEngine().inspectModelBytes(bytes, opts);
}

/** Evict a deleted/replaced custom browser voice model from the active worker cache. */
export function invalidateCustomPulipModel(modelId: string): void {
	sharedEngine?.invalidateCustomModel(modelId);
}

/** Cancel any active PulipTTS synthesis/playback without spawning a worker if unused. */
export function cancelPulipTts(): void {
	sharedEngine?.cancel();
}

registerPulipDebugStateProvider(() => {
	if (!sharedEngine) {
		return {
			hasEngine: false,
			audioContextState: null,
			workerSpawned: false,
		};
	}
	const inner = sharedEngine.getAudioDebugState();
	return {
		hasEngine: true,
		audioContextState: inner.audioContextState,
		workerSpawned: inner.workerSpawned,
	};
});

export { getPulipAudioDebugState, installPulipFirstGestureUnlock };

/** Adopt any AudioContext pre-unlocked by `pulip-audio-bootstrap` without spawning a worker. */
export function adoptPreUnlockedPulipAudioContext(): void {
	getSharedPulipEngine().unlockAudioContext();
}

/** Unlock PulipTTS AudioContext inside a user gesture handler (no worker spawned). */
export function unlockPulipAudioContext(): void {
	getSharedPulipEngine().unlockAudioContext();
}

/** Dispose the singleton engine (releases worker & AudioContext). */
export function disposePulipTts(): void {
	const prev = sharedEngine;
	attachSharedEngine(null);
	prev?.dispose();
	resetPulipPreUnlockedAudioContextForTest();
}

/** Test-only hook to inject a mock engine or reset the singleton. */
export function setPulipEngineForTest(engine: PulipTtsEngine | null): void {
	const prev = sharedEngine;
	attachSharedEngine(engine);
	if (prev && prev !== engine) {
		prev.dispose();
	}
}

/** Test-only hook to reset session-latched failure state and dispose any singleton engine. */
export function resetPulipSessionForTest(): void {
	const prev = sharedEngine;
	attachSharedEngine(null);
	prev?.dispose();
	resetPulipPreUnlockedAudioContextForTest();
}
