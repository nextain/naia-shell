/**
 * Sequential audio playback queue for pipeline voice.
 *
 * Queues MP3 base64 chunks and plays them in order.
 * Supports interrupt (clear all), avatar speaking state,
 * and ordered enqueue for out-of-order TTS responses.
 */

import type { AudioPlaybackClock } from "../avatar/nva-speech/speech-timing";
import {
	attachMediaElementToSharedContext,
	connectSourceNodeToSharedContext,
	detachMediaElementFromSharedContext,
	getSharedAudioContext,
	hasBroadcastAudioTap,
} from "../broadcast-audio-bridge";
import { Logger } from "../logger";
import { unlockPulipAudioContext } from "../tts/pulip-tts";

export interface AudioQueueCallbacks {
	onPlaybackStart?: () => void;
	onPlaybackEnd?: () => void;
	/** Enable a local analyser on the speech element for VRM lip-sync. */
	measureSpeech?: () => boolean;
	/** Audio output device ID (from enumerateDevices). Applied via setSinkId. */
	outputDeviceId?: string;
}

export interface AudioQueueItemCallbacks {
	/**
	 * Fires when this exact sentence starts playing, not merely when queued.
	 * `playback.clock()` is that sound's own playback position (SoT 8 audio clock).
	 */
	onPlaybackStart?: (playback: AudioPlaybackClock) => void;
	/** Fires if this sentence cannot start playback. */
	onPlaybackUnavailable?: () => void;
	/** Fires if playback fails after this sentence started. */
	onPlaybackFailure?: () => void;
	/** Fires when this exact sentence's audio playback has ended. */
	onPlaybackEnd?: () => void;
	/**
	 * Awaited when this sentence's turn comes, before its sound starts (whole
	 * audio only). Lets the avatar load the plan for this exact sound so the
	 * first mouth frame and the first sound start together. A rejection or a
	 * newer clear() never blocks the sound: it plays after the gate settles.
	 */
	beforePlayback?: () => Promise<unknown>;
}

interface AudioQueueItem extends AudioQueueItemCallbacks {
	audioBase64?: string;
	seq?: number;
	/** Streaming PCM item (local voice engines that stream `audio/pcm`). */
	stream?: PcmStreamSource;
}

/**
 * PCM16 chunk stream produced by a streaming TTS response. The producer
 * (`synthNaiaLocalVoice`) pushes chunks as they arrive; the AudioQueue
 * subscribes when the item's turn comes and schedules chunks back-to-back on
 * a Web Audio timeline (same scheme as the naia.land realtime demo), so the
 * first chunk plays while the engine is still synthesizing the rest.
 */
export class PcmStreamSource {
	readonly chunks: Int16Array[] = [];
	wholeAudioBase64: string | null = null;
	ended = false;
	failed = false;
	private onChunk: ((chunk: Int16Array) => void) | null = null;
	private onEnd: (() => void) | null = null;
	constructor(public sampleRate = 24000) {}
	/** Host answered one whole WAV/MP3 instead of PCM chunks: close the stream and let the queue play this audio in the SAME ordered slot. */
	endWithAudio(audioBase64: string): void {
		if (this.ended) return;
		this.wholeAudioBase64 = audioBase64;
		this.end();
	}
	push(chunk: Int16Array): void {
		if (this.ended || chunk.length === 0) return;
		this.chunks.push(chunk);
		this.onChunk?.(chunk);
	}
	end(): void {
		if (this.ended) return;
		this.ended = true;
		this.onEnd?.();
	}
	fail(): void {
		this.failed = true;
		this.end();
	}
	subscribe(onChunk: (chunk: Int16Array) => void, onEnd: () => void): void {
		this.onChunk = onChunk;
		this.onEnd = onEnd;
		for (const c of this.chunks) onChunk(c);
		if (this.ended) onEnd();
	}
	unsubscribe(): void {
		this.onChunk = null;
		this.onEnd = null;
	}
}

export class AudioQueue {
	private queue: AudioQueueItem[] = [];
	private current: HTMLAudioElement | null = null;
	private currentStream: PcmStreamSource | null = null;
	private disconnectSpeechMeter: (() => void) | null = null;
	private streamSources = new Set<AudioBufferSourceNode>();
	private playing = false;
	private playbackPaused = false;
	private generation = 0;
	private callbacks: AudioQueueCallbacks;

	// Ordered enqueue: buffer out-of-order items until their turn.
	// A `null` value marks a reserved slot whose synthesis failed / fell back —
	// it advances the cursor without playing, so later seqs don't stall.
	private nextExpectedSeq = 0;
	private pendingOrdered: Map<number, AudioQueueItem | null> = new Map();

	constructor(callbacks: AudioQueueCallbacks = {}) {
		this.callbacks = callbacks;
	}

	/** Add MP3 base64 audio to the queue. Starts playback if idle. */
	enqueue(mp3Base64: string, callbacks: AudioQueueItemCallbacks = {}): void {
		this.queue.push({ audioBase64: mp3Base64, ...callbacks });
		if (!this.playing && !this.playbackPaused) {
			this.playNext();
		} else {
			Logger.debug("AudioQueue", "enqueue:held", {
				playing: this.playing,
				paused: this.playbackPaused,
				queued: this.queue.length,
			});
		}
	}

	private enqueueItem(item: AudioQueueItem): void {
		this.queue.push(item);
		if (!this.playing && !this.playbackPaused) this.playNext();
	}

	/** Hold queued audio without stopping an item that is already playing. */
	pauseBeforePlayback(): void {
		this.playbackPaused = true;
	}

	/** Release a prebuffered queue and start its first item. */
	resumePlayback(): void {
		this.playbackPaused = false;
		if (!this.playing && this.queue.length > 0) this.playNext();
	}

	/**
	 * Reserve a sequence number for ordered enqueue.
	 * Call this BEFORE sending the TTS request to guarantee ordering.
	 */
	reserveSeq(): number {
		return this.nextExpectedSeq++;
	}

	/**
	 * Enqueue audio by sequence number. Buffers out-of-order items
	 * and flushes them in order when their turn arrives.
	 */
	enqueueOrdered(
		seq: number,
		mp3Base64: string,
		callbacks: AudioQueueItemCallbacks = {},
	): void {
		Logger.debug("AudioQueue", "enqueueOrdered", {
			seq,
			cursor: this.flushCursor,
			playing: this.playing,
			paused: this.playbackPaused,
		});
		this.pendingOrdered.set(seq, { audioBase64: mp3Base64, ...callbacks, seq });
		this.flushOrdered();
	}

	/**
	 * Enqueue a streaming PCM item by sequence number. Playback starts on the
	 * first chunk once this seq's turn arrives; `stream.end()`/`fail()` closes it.
	 */
	enqueueOrderedStream(
		seq: number,
		stream: PcmStreamSource,
		callbacks: AudioQueueItemCallbacks = {},
	): void {
		Logger.debug("AudioQueue", "enqueueOrderedStream", {
			seq,
			cursor: this.flushCursor,
		});
		this.pendingOrdered.set(seq, { stream, ...callbacks, seq });
		this.flushOrdered();
	}

	/**
	 * Release a reserved sequence slot without audio (synthesis failed or fell
	 * back to a non-queued path, e.g. browser TTS). Without this, the contiguous
	 * flush cursor would stall forever waiting for the missing seq.
	 */
	skipOrdered(seq: number): void {
		this.pendingOrdered.set(seq, null);
		this.flushOrdered();
	}

	/** Reset sequence counter (call when starting a new response). */
	resetSeq(): void {
		this.nextExpectedSeq = 0;
		this.flushCursor = 0;
		this.pendingOrdered.clear();
	}

	private flushCursor = 0;

	private flushOrdered(): void {
		while (this.pendingOrdered.has(this.flushCursor)) {
			const item = this.pendingOrdered.get(this.flushCursor);
			this.pendingOrdered.delete(this.flushCursor);
			this.flushCursor++;
			// null = skipped slot (failed/fell-back synthesis); advance only.
			if (item?.stream) this.enqueueItem(item);
			else if (item?.audioBase64) this.enqueue(item.audioBase64, item);
		}
	}

	/** Stop current playback and clear all queued audio. */
	clear(): void {
		this.generation++;
		this.queue = [];
		this.playbackPaused = false;
		this.pendingOrdered.clear();
		this.flushCursor = 0;
		this.nextExpectedSeq = 0;
		this.clearSpeechMeter();
		if (this.current) {
			const interrupted = this.current;
			this.current = null;
			interrupted.pause();
			interrupted.src = "";
			detachMediaElementFromSharedContext(interrupted);
		}
		if (this.currentStream) {
			this.currentStream.unsubscribe();
			this.currentStream = null;
		}
		for (const src of this.streamSources) {
			try {
				src.stop();
			} catch {
				/* already stopped */
			}
		}
		this.streamSources.clear();
		if (this.playing) {
			this.playing = false;
			this.callbacks.onPlaybackEnd?.();
		}
	}

	private clearSpeechMeter(): void {
		this.disconnectSpeechMeter?.();
		this.disconnectSpeechMeter = null;
	}

	/** Whether audio is currently playing or queued. */
	get isActive(): boolean {
		return this.playing || this.queue.length > 0;
	}

	/** Destroy the queue and release resources. */
	destroy(): void {
		this.clear();
	}

	/** Play a streaming PCM item: schedule chunks back-to-back as they arrive. */
	private playStream(
		item: AudioQueueItem,
		stream: PcmStreamSource,
		generation: number,
		wasPlaying: boolean,
	): void {
		const ctx = ensureAudioContext(this.callbacks.outputDeviceId);
		Logger.debug("AudioQueue", "playStream:begin", {
			ctxState: ctx.state,
			buffered: stream.chunks.length,
			ended: stream.ended,
		});
		this.currentStream = stream;
		let nextStart = 0;
		let started = false;
		// Scheduled pieces of this sound on the context timeline. The clock maps
		// ctx.currentTime to a position in the sound, holding through underrun gaps.
		const pieces: { at: number; offset: number; duration: number }[] = [];
		let soundSeconds = 0;
		const clock = () => {
			const now = ctx.currentTime;
			let position = 0;
			for (const piece of pieces) {
				if (now < piece.at) break;
				position = piece.offset + Math.min(now - piece.at, piece.duration);
			}
			return position;
		};
		let advanced = false;
		let pending = 0;
		let ended = false;
		const isCurrent = () =>
			generation === this.generation && this.currentStream === stream;
		const advance = () => {
			if (!isCurrent() || advanced) return;
			advanced = true;
			if (started) {
				if (stream.failed) item.onPlaybackFailure?.();
				else item.onPlaybackEnd?.();
			}
			stream.unsubscribe();
			this.currentStream = null;
			this.playNext();
		};
		const maybeFinish = () => {
			if (ended && pending === 0) advance();
		};
		stream.subscribe(
			(chunk) => {
				if (!isCurrent()) return;
				const buf = ctx.createBuffer(1, chunk.length, stream.sampleRate);
				const ch = buf.getChannelData(0);
				for (let i = 0; i < chunk.length; i++) ch[i] = chunk[i] / 0x8000;
				const src = ctx.createBufferSource();
				src.buffer = buf;
				connectSourceNodeToSharedContext(src, ctx);
				const now = ctx.currentTime;
				// 40 ms lead on the very first chunk absorbs scheduling jitter.
				const at = Math.max(now + (started ? 0 : 0.04), nextStart);
				src.start(at);
				nextStart = at + buf.duration;
				pieces.push({ at, offset: soundSeconds, duration: buf.duration });
				soundSeconds += buf.duration;
				pending++;
				this.streamSources.add(src);
				src.onended = () => {
					this.streamSources.delete(src);
					pending--;
					maybeFinish();
				};
				if (!started) {
					started = true;
					Logger.debug("AudioQueue", "playStream:first chunk scheduled", {
						at: Number(at.toFixed(3)),
						now: Number(now.toFixed(3)),
						ctxState: ctx.state,
					});
					item.onPlaybackStart?.({ clock });
					if (!wasPlaying) this.callbacks.onPlaybackStart?.();
				}
			},
			() => {
				if (!isCurrent()) return;
				ended = true;
				Logger.debug("AudioQueue", "playStream:source ended", {
					pending,
					started,
				});
				if (!started) {
					if (stream.wholeAudioBase64) {
						if (!isCurrent() || advanced) return;
						advanced = true;
						stream.unsubscribe();
						this.currentStream = null;
						this.queue.unshift({
							audioBase64: stream.wholeAudioBase64,
							onPlaybackStart: item.onPlaybackStart,
							onPlaybackUnavailable: item.onPlaybackUnavailable,
							onPlaybackFailure: item.onPlaybackFailure,
							onPlaybackEnd: item.onPlaybackEnd,
							beforePlayback: item.beforePlayback,
						});
						this.playing = wasPlaying;
						this.playNext();
						return;
					}
					// Nothing arrived (failed/empty synthesis): release the slot.
					item.onPlaybackUnavailable?.();
					advance();
					return;
				}
				maybeFinish();
			},
		);
	}

	private playNext(): void {
		if (this.queue.length === 0) {
			Logger.debug("AudioQueue", "playNext:empty → end", {});
			this.playing = false;
			this.callbacks.onPlaybackEnd?.();
			return;
		}
		Logger.debug("AudioQueue", "playNext:start", {
			queued: this.queue.length,
		});

		const item = this.queue.shift();
		if (!item) {
			this.playing = false;
			this.callbacks.onPlaybackEnd?.();
			return;
		}
		const generation = this.generation;
		const wasPlaying = this.playing;
		this.playing = true;
		if (item.stream) {
			this.playStream(item, item.stream, generation, wasPlaying);
			return;
		}
		if (item.beforePlayback) {
			const gate = item.beforePlayback;
			const beforePlaybackStartedAt = Date.now();
			Logger.debug("AudioQueue", "beforePlayback started", {
				seq: item.seq ?? null,
			});
			void Promise.resolve()
				.then(gate)
				.then(
					() => {
						Logger.debug("AudioQueue", "beforePlayback settled", {
							seq: item.seq ?? null,
							elapsedMs: Date.now() - beforePlaybackStartedAt,
							ok: true,
						});
					},
					(error) => {
						Logger.warn("AudioQueue", "beforePlayback failed", {
							seq: item.seq ?? null,
							elapsedMs: Date.now() - beforePlaybackStartedAt,
							error: error instanceof Error ? error.name : "unknown",
						});
					},
				)
				.then(() => {
					if (generation !== this.generation) return;
					this.playAudio(item, generation, wasPlaying);
				});
			return;
		}
		this.playAudio(item, generation, wasPlaying);
	}

	private playAudio(
		item: AudioQueueItem,
		generation: number,
		wasPlaying: boolean,
	): void {
		const mp3Base64 = item.audioBase64 ?? "";

		// WAV base64 starts with "UklGR" (RIFF header); use audio/wav MIME for omni model output
		const isWav = mp3Base64.startsWith("UklGR");
		const audio = new Audio(
			`data:audio/${isWav ? "wav" : "mp3"};base64,${mp3Base64}`,
		);
		const measure = this.callbacks.measureSpeech?.() === true;
		const source =
			measure || hasBroadcastAudioTap()
				? attachMediaElementToSharedContext(audio, { transient: true })
				: undefined;
		const readSpeechLevel =
			measure && source ? this.createSpeechMeter(source, audio) : undefined;
		// Apply output device if specified (setSinkId is non-standard, guarded)
		const setSinkId = (
			audio as unknown as { setSinkId?: (id: string) => Promise<void> }
		).setSinkId;
		if (this.callbacks.outputDeviceId && setSinkId) {
			setSinkId.call(audio, this.callbacks.outputDeviceId).catch(() => {});
		}
		this.current = audio;

		let started = false;
		let unavailableSignaled = false;
		let advanced = false;
		const isCurrent = () =>
			generation === this.generation && this.current === audio;
		const signalUnavailable = () => {
			if (!isCurrent() || started || unavailableSignaled) return;
			unavailableSignaled = true;
			item.onPlaybackUnavailable?.();
		};
		const advance = () => {
			if (!isCurrent() || advanced) return;
			advanced = true;
			this.clearSpeechMeter();
			this.current = null;
			this.playNext();
		};

		audio.onplay = () => {
			if (!isCurrent()) return;
			started = true;
			item.onPlaybackStart?.({
				clock: () => audio.currentTime || 0,
				...(measure ? { duration: () => audio.duration, readSpeechLevel } : {}),
			});
			// Only fire onPlaybackStart for the first chunk in a sequence
			if (!wasPlaying) {
				this.callbacks.onPlaybackStart?.();
			}
		};

		audio.onended = () => {
			if (!isCurrent()) return;
			item.onPlaybackEnd?.();
			advance();
		};

		audio.onerror = (e) => {
			Logger.warn("AudioQueue", "Audio playback error", { error: String(e) });
			if (started) item.onPlaybackFailure?.();
			else signalUnavailable();
			advance();
		};

		audio.play().catch((err) => {
			Logger.warn("AudioQueue", "Audio play rejected", { error: String(err) });
			signalUnavailable();
			advance();
		});
	}

	private createSpeechMeter(
		source: MediaElementAudioSourceNode,
		audio: HTMLAudioElement,
	): (() => number) | undefined {
		try {
			const analyser = source.context.createAnalyser();
			analyser.fftSize = 1024;
			const samples = new Float32Array(analyser.fftSize);
			source.connect(analyser);
			this.disconnectSpeechMeter = () => {
				try {
					source.disconnect(analyser);
				} catch {
					/* Transient audio may already be disconnected. */
				}
			};
			return () => {
				if (
					this.current !== audio ||
					audio.paused ||
					audio.ended ||
					audio.readyState < 2
				) {
					return 0;
				}
				analyser.getFloatTimeDomainData(samples);
				let squared = 0;
				for (const sample of samples) squared += sample * sample;
				return Math.sqrt(squared / samples.length);
			};
		} catch {
			Logger.debug("AudioQueue", "speech meter unavailable");
			return undefined;
		}
	}
}

/** Shared Web Audio context for streamed PCM playback (lazily created, one per page). */
function ensureAudioContext(outputDeviceId?: string): AudioContext {
	return getSharedAudioContext(outputDeviceId);
}

/**
 * Unlock Web Audio and browser speechSynthesis synchronously within a user
 * gesture handler (e.g. kiosk "들어가기" click) before any async boundary.
 */
export function unlockAudioContext(): void {
	if (typeof window === "undefined") return;
	try {
		const nav = (typeof navigator !== "undefined" ? navigator : undefined) as
			| (Navigator & { audioSession?: { type?: string } })
			| undefined;
		if (nav?.audioSession && nav.audioSession.type !== "playback") {
			nav.audioSession.type = "playback";
		}
	} catch {
		// best-effort iOS Safari audioSession configuration
	}
	try {
		if (typeof window.AudioContext === "function") {
			const ctx = getSharedAudioContext();
			if (ctx.state === "suspended" || (ctx.state as string) === "interrupted") {
				void ctx.resume?.()?.catch?.(() => {});
			}
		} else {
			const WebkitCtor = (
				window as unknown as { webkitAudioContext?: typeof AudioContext }
			).webkitAudioContext;
			if (WebkitCtor) {
				const ctx = new WebkitCtor();
				if (ctx.state === "suspended" || (ctx.state as string) === "interrupted") {
					void ctx.resume?.()?.catch?.(() => {});
				}
			}
		}
	} catch {
		// best-effort audio context creation/resume
	}
	unlockPulipAudioContext();
	if ("speechSynthesis" in window && window.speechSynthesis) {
		try {
			window.speechSynthesis.cancel?.();
			window.speechSynthesis.resume?.();
		} catch {
			// best-effort speechSynthesis unlock
		}
	}
}

/** Return the PCM duration encoded by a RIFF/WAVE base64 payload. */
export function wavDurationSeconds(audioBase64: string): number | null {
	try {
		const binary = atob(audioBase64);
		if (
			binary.length < 44 ||
			binary.slice(0, 4) !== "RIFF" ||
			binary.slice(8, 12) !== "WAVE"
		) {
			return null;
		}
		const bytes = Uint8Array.from(binary, (char) => char.charCodeAt(0));
		const view = new DataView(bytes.buffer);
		let offset = 12;
		let byteRate = 0;
		let dataSize = 0;
		while (offset + 8 <= bytes.length) {
			const id = binary.slice(offset, offset + 4);
			const size = view.getUint32(offset + 4, true);
			const body = offset + 8;
			if (id === "fmt " && size >= 12 && body + 12 <= bytes.length) {
				byteRate = view.getUint32(body + 8, true);
			} else if (id === "data") {
				dataSize = Math.min(size, Math.max(0, bytes.length - body));
				break;
			}
			offset = body + size + (size % 2);
		}
		return byteRate > 0 && dataSize > 0 ? dataSize / byteRate : null;
	} catch {
		return null;
	}
}
