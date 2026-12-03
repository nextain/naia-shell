import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	getActiveMediaNodeCountForTests,
	setBroadcastAudioTapNode,
	setBroadcastBridgeSnapshot,
} from "../../broadcast-audio-bridge";
import {
	AudioQueue,
	PcmStreamSource,
	unlockAudioContext,
	wavDurationSeconds,
} from "../audio-queue";

class FakeAudio {
	static instances: FakeAudio[] = [];
	static playImpl: () => Promise<void> = () => Promise.resolve();
	onplay: (() => void) | null = null;
	onended: (() => void) | null = null;
	onerror: ((event: Event) => void) | null = null;
	src: string;
	currentTime = 0;
	duration = 2;
	paused = false;
	ended = false;
	readyState = 4;
	pause = vi.fn();
	play = vi.fn<() => Promise<void>>(() => FakeAudio.playImpl());

	constructor(src: string) {
		this.src = src;
		FakeAudio.instances.push(this);
	}
}

describe("AudioQueue sentence callbacks", () => {
	beforeEach(() => {
		FakeAudio.instances = [];
		FakeAudio.playImpl = () => Promise.resolve();
		vi.stubGlobal("Audio", FakeAudio);
	});

	it("advances only once when play rejection and error both fire", async () => {
		const unavailable = vi.fn();
		const queue = new AudioQueue();
		FakeAudio.playImpl = () => Promise.reject(new Error("blocked"));
		queue.enqueue("first", { onPlaybackUnavailable: unavailable });
		queue.enqueue("second");
		const first = FakeAudio.instances[0];
		await Promise.resolve();
		await Promise.resolve();
		first.onerror?.(new Event("error"));
		await Promise.resolve();
		expect(unavailable).toHaveBeenCalledTimes(1);
		expect(FakeAudio.instances).toHaveLength(2);
	});

	it("ignores stale playback callbacks after clear", () => {
		const started = vi.fn();
		const unavailable = vi.fn();
		const queue = new AudioQueue();
		queue.enqueue("first", {
			onPlaybackStart: started,
			onPlaybackUnavailable: unavailable,
		});
		const first = FakeAudio.instances[0];
		queue.clear();
		first.onplay?.();
		first.onerror?.(new Event("error"));
		expect(started).not.toHaveBeenCalled();
		expect(unavailable).not.toHaveBeenCalled();
	});

	it("R43 measures only the current speech element and releases its analyser on clear", () => {
		const analyser = {
			fftSize: 0,
			getFloatTimeDomainData: (samples: Float32Array) => samples.fill(0.25),
		};
		const connect = vi.fn();
		const disconnect = vi.fn();
		const previousContext = globalThis.AudioContext;
		vi.stubGlobal("AudioContext", class {
			state = "running";
			destination = {};
			createAnalyser() { return analyser; }
			createMediaElementSource() { return { context: this, connect, disconnect }; }
		});
		try {
			const queue = new AudioQueue({ measureSpeech: () => true });
			const started = vi.fn();
			queue.enqueue("voice", { onPlaybackStart: started });
			const clip = FakeAudio.instances[0];
			clip.onplay?.();
			const playback = started.mock.calls[0][0];
			clip.currentTime = 0.5;
			expect(playback.clock()).toBe(0.5);
			expect(playback.duration()).toBe(2);
			expect(playback.readSpeechLevel()).toBe(0.25);
			expect(connect).toHaveBeenCalledWith(analyser);
			queue.clear();
			expect(playback.readSpeechLevel()).toBe(0);
			expect(disconnect).toHaveBeenCalledWith(analyser);
		} finally {
			vi.stubGlobal("AudioContext", previousContext);
		}
	});

	it("settles playback as failed when audio errors after it starts", () => {
		const unavailable = vi.fn();
		const failure = vi.fn();
		const ended = vi.fn();
		const queue = new AudioQueue();
		queue.enqueue("first", {
			onPlaybackUnavailable: unavailable,
			onPlaybackFailure: failure,
			onPlaybackEnd: ended,
		});
		const first = FakeAudio.instances[0];

		first.onplay?.();
		first.onerror?.(new Event("error"));

		expect(unavailable).not.toHaveBeenCalled();
		expect(failure).toHaveBeenCalledTimes(1);
		expect(ended).not.toHaveBeenCalled();
	});

	it("prebuffers queued sentences until playback is resumed", () => {
		const queue = new AudioQueue();
		queue.pauseBeforePlayback();
		queue.enqueue("first");
		queue.enqueue("second");
		expect(FakeAudio.instances).toHaveLength(0);
		queue.resumePlayback();
		expect(FakeAudio.instances).toHaveLength(1);
	});

	it("reads PCM duration from a RIFF/WAVE payload", () => {
		const pcmBytes = 48_000;
		const bytes = new Uint8Array(44 + pcmBytes);
		const view = new DataView(bytes.buffer);
		const chunks = [
			[0, "RIFF"],
			[8, "WAVE"],
			[12, "fmt "],
			[36, "data"],
		] as const;
		for (const [offset, text] of chunks) {
			for (let i = 0; i < text.length; i++)
				bytes[offset + i] = text.charCodeAt(i);
		}
		view.setUint32(4, bytes.length - 8, true);
		view.setUint32(16, 16, true);
		view.setUint16(20, 1, true);
		view.setUint16(22, 1, true);
		view.setUint32(24, 24_000, true);
		view.setUint32(28, 48_000, true);
		view.setUint16(32, 2, true);
		view.setUint16(34, 16, true);
		view.setUint32(40, pcmBytes, true);
		let binary = "";
		for (const byte of bytes) binary += String.fromCharCode(byte);
		expect(wavDurationSeconds(btoa(binary))).toBe(1);
	});
});

/** Minimal Web Audio doubles — jsdom has no AudioContext. */
class FakeBufferSource {
	buffer: { duration: number } | null = null;
	onended: (() => void) | null = null;
	startedAt: number | null = null;
	stopped = false;
	connect = vi.fn();
	start(at: number) {
		this.startedAt = at;
	}
	stop() {
		this.stopped = true;
	}
}

class FakeAudioContext {
	static sources: FakeBufferSource[] = [];
	static now = 0;
	state = "running";
	destination = {};
	resume = vi.fn(async () => {});
	get currentTime() {
		return FakeAudioContext.now;
	}
	createBuffer(_channels: number, length: number, rate: number) {
		return {
			duration: length / rate,
			getChannelData: () => new Float32Array(length),
		};
	}
	createBufferSource() {
		const source = new FakeBufferSource();
		FakeAudioContext.sources.push(source);
		return source;
	}
}

const pcm = (...samples: number[]) => Int16Array.from(samples);

describe("AudioQueue beforePlayback gate (NVA plan before sound)", () => {
	beforeEach(() => {
		FakeAudio.instances = [];
		FakeAudio.playImpl = () => Promise.resolve();
		vi.stubGlobal("Audio", FakeAudio);
	});

	it("does not start the sound until the gate settles", async () => {
		let release = () => {};
		const gate = vi.fn(
			() =>
				new Promise<void>((resolve) => {
					release = resolve;
				}),
		);
		const queue = new AudioQueue();
		queue.enqueue("first", { beforePlayback: gate });
		await Promise.resolve();
		await Promise.resolve();
		expect(gate).toHaveBeenCalledTimes(1);
		expect(FakeAudio.instances).toHaveLength(0);
		release();
		await new Promise((resolve) => setTimeout(resolve, 0));
		expect(FakeAudio.instances).toHaveLength(1);
		expect(FakeAudio.instances[0].play).toHaveBeenCalledTimes(1);
	});

	it("a failed gate still plays the sound", async () => {
		const queue = new AudioQueue();
		queue.enqueue("first", {
			beforePlayback: () => Promise.reject(new Error("no plan")),
		});
		await new Promise((resolve) => setTimeout(resolve, 0));
		expect(FakeAudio.instances).toHaveLength(1);
	});

	it("clear() while waiting on the gate cancels that sound", async () => {
		let release = () => {};
		const queue = new AudioQueue();
		queue.enqueue("first", {
			beforePlayback: () =>
				new Promise<void>((resolve) => {
					release = resolve;
				}),
		});
		await Promise.resolve();
		queue.clear();
		release();
		await new Promise((resolve) => setTimeout(resolve, 0));
		expect(FakeAudio.instances).toHaveLength(0);
	});
});

describe("PcmStreamSource (streaming TTS contract)", () => {
	it("replays buffered chunks to a late subscriber and ends exactly once", () => {
		const stream = new PcmStreamSource(24_000);
		stream.push(pcm(1, 2));
		stream.push(pcm(3));
		const received: number[] = [];
		let ended = 0;
		stream.subscribe(
			(chunk) => received.push(...chunk),
			() => ended++,
		);
		// Chunks that arrived before the subscriber must not be lost.
		expect(received).toEqual([1, 2, 3]);
		expect(ended).toBe(0);
		stream.push(pcm(4));
		expect(received).toEqual([1, 2, 3, 4]);
		stream.end();
		stream.push(pcm(5));
		stream.end();
		expect(received).toEqual([1, 2, 3, 4]);
		expect(ended).toBe(1);
	});

	it("signals a failed stream to a subscriber that arrives afterwards", () => {
		const stream = new PcmStreamSource(24_000);
		stream.fail();
		let ended = 0;
		stream.subscribe(
			() => {},
			() => ended++,
		);
		expect(ended).toBe(1);
		expect(stream.failed).toBe(true);
		expect(stream.chunks).toHaveLength(0);
	});

	it("stops delivering to a detached subscriber", () => {
		const stream = new PcmStreamSource(24_000);
		const received: number[] = [];
		stream.subscribe(
			(chunk) => received.push(...chunk),
			() => {},
		);
		stream.push(pcm(7));
		stream.unsubscribe();
		stream.push(pcm(8));
		expect(received).toEqual([7]);
	});
});

describe("AudioQueue streamed PCM playback", () => {
	beforeEach(() => {
		FakeAudio.instances = [];
		FakeAudio.playImpl = () => Promise.resolve();
		FakeAudioContext.sources = [];
		FakeAudioContext.now = 0;
		vi.stubGlobal("Audio", FakeAudio);
		vi.stubGlobal("AudioContext", FakeAudioContext);
	});

	it("holds a later stream until the earlier reserved sentence has played", () => {
		const queue = new AudioQueue();
		const stream = new PcmStreamSource(24_000);
		const started = vi.fn();
		queue.enqueueOrderedStream(1, stream, { onPlaybackStart: started });
		stream.push(pcm(1, 2, 3));
		// seq 1 must not jump ahead of the still-missing seq 0.
		expect(FakeAudioContext.sources).toHaveLength(0);
		expect(started).not.toHaveBeenCalled();

		queue.enqueueOrdered(0, "first-sentence");
		expect(FakeAudio.instances).toHaveLength(1);
		expect(FakeAudioContext.sources).toHaveLength(0);

		FakeAudio.instances[0].onended?.();
		expect(FakeAudioContext.sources).toHaveLength(1);
		expect(started).toHaveBeenCalledTimes(1);
	});

	it("starts playback on the first chunk and schedules later chunks back-to-back", () => {
		const onPlaybackStart = vi.fn();
		const queue = new AudioQueue({ onPlaybackStart });
		const stream = new PcmStreamSource(24_000);
		const itemStart = vi.fn();
		queue.enqueueOrderedStream(0, stream, { onPlaybackStart: itemStart });
		stream.push(new Int16Array(2_400)); // 100 ms
		expect(itemStart).toHaveBeenCalledTimes(1);
		expect(onPlaybackStart).toHaveBeenCalledTimes(1);
		stream.push(new Int16Array(2_400));
		expect(itemStart).toHaveBeenCalledTimes(1); // only the first chunk starts
		const [first, second] = FakeAudioContext.sources;
		expect(first.startedAt).toBeGreaterThan(0);
		// Gapless: the second chunk starts exactly where the first one ends.
		expect(second.startedAt).toBeCloseTo((first.startedAt ?? 0) + 0.1, 5);
	});

	it("treats an empty stream as unavailable and advances to the next sentence", () => {
		const queue = new AudioQueue();
		const stream = new PcmStreamSource(24_000);
		const unavailable = vi.fn();
		queue.enqueueOrderedStream(0, stream, {
			onPlaybackUnavailable: unavailable,
		});
		queue.enqueueOrdered(1, "second-sentence");
		expect(FakeAudio.instances).toHaveLength(0);
		stream.end();
		expect(unavailable).toHaveBeenCalledTimes(1);
		expect(FakeAudio.instances).toHaveLength(1);
	});

	it("keeps a base64 sentence behind a stream until its chunks have drained", () => {
		const queue = new AudioQueue();
		const stream = new PcmStreamSource(24_000);
		queue.enqueueOrderedStream(0, stream);
		queue.enqueueOrdered(1, "second-sentence");
		stream.push(new Int16Array(2_400));
		stream.end();
		// end() alone must not cut the scheduled audio short.
		expect(FakeAudio.instances).toHaveLength(0);
		FakeAudioContext.sources[0].onended?.();
		expect(FakeAudio.instances).toHaveLength(1);
	});

	it("stops scheduled sources on clear and ignores chunks that arrive later", () => {
		const queue = new AudioQueue();
		const stream = new PcmStreamSource(24_000);
		const started = vi.fn();
		queue.enqueueOrderedStream(0, stream, { onPlaybackStart: started });
		stream.push(new Int16Array(2_400));
		expect(FakeAudioContext.sources).toHaveLength(1);
		queue.clear();
		expect(FakeAudioContext.sources[0].stopped).toBe(true);
		stream.push(new Int16Array(2_400));
		expect(FakeAudioContext.sources).toHaveLength(1);
		expect(started).toHaveBeenCalledTimes(1);
	});

	it("#688: a stream slot that ends with whole audio plays that audio in its own order", () => {
		const queuePlaybackStart = vi.fn();
		const queue = new AudioQueue({ onPlaybackStart: queuePlaybackStart });
		const a0 = vi.fn();
		const a1 = vi.fn();
		const s0 = new PcmStreamSource(24_000);
		const s1 = new PcmStreamSource(24_000);
		const seq0 = queue.reserveSeq();
		const seq1 = queue.reserveSeq();
		expect(seq0).toBe(0);
		expect(seq1).toBe(1);
		queue.enqueueOrderedStream(0, s0, { onPlaybackStart: a0 });
		queue.enqueueOrderedStream(1, s1, { onPlaybackStart: a1 });
		s0.endWithAudio("UklGRAAA");
		s1.endWithAudio("UklGRBBB");
		expect(FakeAudio.instances).toHaveLength(1);
		expect(FakeAudio.instances[0].src).toContain("UklGRAAA");
		FakeAudio.instances[0].onplay?.();
		expect(a0).toHaveBeenCalledTimes(1);
		expect(queuePlaybackStart).toHaveBeenCalledTimes(1);
		FakeAudio.instances[0].onended?.();
		expect(FakeAudio.instances).toHaveLength(2);
		expect(FakeAudio.instances[1].src).toContain("UklGRBBB");
	});

	it("#688: whole audio on a paused queue plays after resumePlayback", () => {
		const queue = new AudioQueue();
		queue.pauseBeforePlayback();
		const stream = new PcmStreamSource(24_000);
		queue.enqueueOrderedStream(0, stream);
		stream.endWithAudio("UklGR_PAUSED");
		expect(FakeAudio.instances).toHaveLength(0);
		queue.resumePlayback();
		expect(FakeAudio.instances).toHaveLength(1);
		expect(FakeAudio.instances[0].src).toContain("UklGR_PAUSED");
	});

	it("treats a failed stream without whole audio as unavailable", () => {
		const queue = new AudioQueue();
		const stream = new PcmStreamSource(24_000);
		const unavailable = vi.fn();
		queue.enqueueOrderedStream(0, stream, {
			onPlaybackUnavailable: unavailable,
		});
		stream.fail();
		expect(unavailable).toHaveBeenCalledTimes(1);
	});
});

describe("AudioQueue sentence audio clock (NVA SoT 8)", () => {
	beforeEach(() => {
		FakeAudio.instances = [];
		FakeAudio.playImpl = () => Promise.resolve();
		FakeAudioContext.sources = [];
		FakeAudioContext.now = 0;
		vi.stubGlobal("Audio", FakeAudio);
		vi.stubGlobal("AudioContext", FakeAudioContext);
	});

	it("hands a whole-audio sentence the element's own playback position", () => {
		const started = vi.fn();
		const queue = new AudioQueue();
		queue.enqueue("first", { onPlaybackStart: started });
		const audio = FakeAudio.instances[0] as FakeAudio & {
			currentTime?: number;
		};
		audio.onplay?.();
		const { clock } = started.mock.calls[0][0] as { clock: () => number };
		audio.currentTime = 1.25;
		expect(clock()).toBe(1.25);
		audio.currentTime = 2.5;
		expect(clock()).toBe(2.5);
	});

	it("maps the PCM context timeline to the sound position and holds through gaps", () => {
		const started = vi.fn();
		const queue = new AudioQueue();
		const stream = new PcmStreamSource(24_000);
		queue.enqueueOrderedStream(0, stream, { onPlaybackStart: started });
		FakeAudioContext.now = 1;
		stream.push(new Int16Array(2_400)); // 100 ms, scheduled at 1.04
		const { clock } = started.mock.calls[0][0] as { clock: () => number };
		expect(clock()).toBe(0); // not audible yet
		FakeAudioContext.now = 1.09;
		expect(clock()).toBeCloseTo(0.05, 6);
		// Underrun: the next chunk arrives late, after the first has finished.
		FakeAudioContext.now = 1.3;
		expect(clock()).toBeCloseTo(0.1, 6); // held at the end of what played
		stream.push(new Int16Array(2_400)); // starts at 1.3
		FakeAudioContext.now = 1.35;
		expect(clock()).toBeCloseTo(0.15, 6);
	});
});

describe("P0-6a mobile TTS audio-queue recovery", () => {
	afterEach(() => {
		setBroadcastAudioTapNode(null);
		setBroadcastBridgeSnapshot({
			state: "idle",
			elapsedSeconds: 0,
			hasStreamKey: false,
			lastError: null,
		});
		vi.unstubAllGlobals();
		vi.restoreAllMocks();
	});

	it("unlockAudioContext resumes AudioContext ONLY when state is suspended and sets navigator.audioSession.type='playback'", () => {
		const resume = vi.fn(async () => {});
		let currentState: AudioContextState = "suspended";
		class SuspendedAwareAudioContext {
			get state() {
				return currentState;
			}
			destination = {};
			resume = resume;
		}
		const audioSession = { type: "ambient" };
		vi.stubGlobal("window", {
			AudioContext: SuspendedAwareAudioContext,
		});
		vi.stubGlobal("AudioContext", SuspendedAwareAudioContext);
		vi.stubGlobal("navigator", { audioSession });

		unlockAudioContext();
		expect(audioSession.type).toBe("playback");
		expect(resume).toHaveBeenCalled();

		resume.mockClear();
		currentState = "running";
		unlockAudioContext();
		expect(resume).not.toHaveBeenCalled();
	});

	it("plays <audio> directly without createMediaElementSource when broadcast and VRM metering are inactive", () => {
		FakeAudio.instances = [];
		FakeAudio.playImpl = () => Promise.resolve();
		vi.stubGlobal("Audio", FakeAudio);
		const createMediaElementSource = vi.fn();
		vi.stubGlobal(
			"AudioContext",
			class {
				state = "running";
				destination = {};
				resume = vi.fn(async () => {});
				createMediaElementSource = createMediaElementSource;
			},
		);

		const queue = new AudioQueue();
		queue.enqueue("UklGR_DIRECT");

		expect(FakeAudio.instances).toHaveLength(1);
		expect(FakeAudio.instances[0].play).toHaveBeenCalledTimes(1);
		expect(createMediaElementSource).not.toHaveBeenCalled();
	});

	it("attaches to shared AudioContext when broadcast capture is active and cleans up activeMediaNodes on clear()", () => {
		FakeAudio.instances = [];
		FakeAudio.playImpl = () => Promise.resolve();
		vi.stubGlobal("Audio", FakeAudio);
		const connect = vi.fn();
		const disconnect = vi.fn();
		const createMediaElementSource = vi.fn(function (this: unknown) {
			return { context: this, connect, disconnect };
		});
		vi.stubGlobal(
			"AudioContext",
			class {
				state = "running";
				destination = {};
				resume = vi.fn(async () => {});
				createMediaElementSource = createMediaElementSource;
			},
		);

		const fakeTap = { kind: "tap" } as unknown as AudioNode;
		setBroadcastAudioTapNode(fakeTap);

		const queue = new AudioQueue();
		queue.enqueue("UklGR_BROADCAST");

		expect(createMediaElementSource).toHaveBeenCalledTimes(1);
		expect(getActiveMediaNodeCountForTests()).toBe(1);

		// Interrupt before ended/error fires — must clean up activeMediaNodes and disconnect!
		queue.clear();
		expect(getActiveMediaNodeCountForTests()).toBe(0);
		expect(disconnect).toHaveBeenCalled();
	});
});
