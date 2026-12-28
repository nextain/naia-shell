// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { setLocale } from "../../i18n";
import { Logger } from "../../logger";
import { AudioQueue } from "../../voice/audio-queue";
import {
	buildStudioVoiceRefDraft,
	clearActiveStudioVoiceRefDraft,
	setActiveStudioVoiceRefDraft,
} from "../../voice/zero-shot-clone-router";
import { setWebAssetsModeForTests } from "../../web-runtime/web-assets";
import { LocalVoiceScheduler } from "../local-voice-scheduler";
import {
	ALIGNED_PLAN_WAIT_MS,
	type SentenceTtsPipeline,
	type SentenceTtsPipelineDeps,
	createSentenceTtsPipeline,
} from "../sentence-pipeline";

vi.mock("../synthesize", () => ({ synthesizeTts: vi.fn() }));
import { synthesizeTts } from "../synthesize";
const synthesizeMock = vi.mocked(synthesizeTts);

function makeDeps(overrides: Partial<SentenceTtsPipelineDeps> = {}) {
	let nextId = 0;
	const queue = {
		nextSeq: 0,
		reserveSeq: vi.fn(() => queue.nextSeq++),
		enqueueOrdered: vi.fn(),
		skipOrdered: vi.fn(),
	};
	const reveal = vi.fn();
	const deps: SentenceTtsPipelineDeps = {
		generateRequestId: () => `req-${nextId++}`,
		reserveReveal: vi.fn(() => reveal),
		getRenderer: () => null,
		beginCascadeJob: vi.fn(() => vi.fn()),
		setOutputStage: vi.fn(),
		getQueue: () => queue,
		getVoiceConfig: () => ({ ttsProvider: "nextain", voice: "naia-default" }),
		getScheduler: () => null,
		getBrowserTurnGeneration: () => 0,
		setSpeaking: vi.fn(),
		getLocalRefAudioB64: () => null,
		addCostEntry: vi.fn(),
		notifyLocalVoiceUnavailable: vi.fn(async () => {}),
		...overrides,
	};
	return { deps, queue, reveal };
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

describe("sentence TTS pipeline (FR-VOICE.16 Phase 2b)", () => {
	afterEach(() => {
		clearActiveStudioVoiceRefDraft();
		setWebAssetsModeForTests(null);
		vi.clearAllMocks();
		vi.unstubAllGlobals();
		vi.unstubAllEnvs();
	});

	it("plays an authored NVA clip instead of synthesizing, revealing on ready", async () => {
		const playAuthoredClip = vi.fn(
			async (_t: string, cb: { onPlaybackReady: () => void }) => {
				cb.onPlaybackReady();
			},
		);
		const { deps, reveal } = makeDeps({
			getRenderer: () => ({
				hasAuthoredClip: () => true,
				playAuthoredClip,
				setSpeakingVisual: vi.fn(),
			}),
		});
		const pipeline = createSentenceTtsPipeline(deps);
		pipeline.sendSentence("안녕하세요.");
		await flush();
		expect(playAuthoredClip).toHaveBeenCalledTimes(1);
		expect(synthesizeMock).not.toHaveBeenCalled();
		expect(reveal).toHaveBeenCalled();
		expect(deps.setOutputStage).toHaveBeenCalledWith("render");
	});

	it("R43 routes a client-side provider through browser speech and starts VRM timing on playback", () => {
		const speak = vi.fn();
		const setLipSync = vi.fn();
		vi.stubGlobal("speechSynthesis", { speak, cancel: vi.fn() });
		vi.stubGlobal(
			"SpeechSynthesisUtterance",
			class {
				text: string;
				lang = "";
				onstart: (() => void) | null = null;
				onend: (() => void) | null = null;
				onerror: (() => void) | null = null;
				constructor(text: string) {
					this.text = text;
				}
			},
		);
		const { deps } = makeDeps({
			getVoiceConfig: () => ({ ttsProvider: "browser" }),
			getVrmLipSyncSink: () => setLipSync,
		});
		createSentenceTtsPipeline(deps).sendSentence("Hello there.");
		expect(speak).toHaveBeenCalledTimes(1);
		expect(synthesizeMock).not.toHaveBeenCalled();
		expect(setLipSync).not.toHaveBeenCalled();
		const utterance = speak.mock.calls[0][0];
		utterance.onstart();
		expect(setLipSync).toHaveBeenCalledWith(expect.any(Function));
		utterance.onend();
		expect(deps.setSpeaking).toHaveBeenLastCalledWith(false);
	});

	it("selects matching SpeechSynthesisVoice when browser voice is configured in web mode", () => {
		setWebAssetsModeForTests(true);
		const utterances: Array<{
			text: string;
			lang: string;
			voice: unknown;
		}> = [];
		const koVoice = {
			voiceURI: "ko-KR-SunHi",
			name: "Microsoft SunHi",
			lang: "ko-KR",
		};
		vi.stubGlobal("speechSynthesis", {
			speak: vi.fn((u) => utterances.push(u)),
			cancel: vi.fn(),
			getVoices: () => [koVoice],
		});
		vi.stubGlobal(
			"SpeechSynthesisUtterance",
			class {
				lang = "";
				voice: unknown = null;
				onstart: (() => void) | null = null;
				onend: (() => void) | null = null;
				onerror: (() => void) | null = null;
				constructor(public text: string) {}
			},
		);
		const { deps } = makeDeps({
			getVoiceConfig: () => ({
				ttsProvider: "browser",
				voice: "ko-KR-SunHi",
			}),
		});
		createSentenceTtsPipeline(deps).sendSentence("안녕하세요.");
		expect(utterances).toHaveLength(1);
		expect(utterances[0].voice).toBe(koVoice);
		expect(utterances[0].lang).toBe("ko-KR");
	});

	it("automatically chooses a voice in the current UI language", async () => {
		setWebAssetsModeForTests(true);
		await setLocale("ja");
		const japanese = { voiceURI: "ja-voice", name: "Japanese", lang: "ja-JP" };
		const speak = vi.fn();
		vi.stubGlobal("speechSynthesis", {
			speak,
			cancel: vi.fn(),
			getVoices: () => [
				{ voiceURI: "ko-voice", name: "Korean", lang: "ko-KR" },
				japanese,
			],
		});
		vi.stubGlobal(
			"SpeechSynthesisUtterance",
			class {
				lang = "";
				voice: unknown = null;
				constructor(public text: string) {}
			},
		);
		const { deps } = makeDeps({
			getVoiceConfig: () => ({ ttsProvider: "browser" }),
		});
		createSentenceTtsPipeline(deps).sendSentence("こんにちは。");
		expect(speak.mock.calls[0][0]).toMatchObject({
			voice: japanese,
			lang: "ja-JP",
		});
		await setLocale("en");
	});

	it("keeps desktop baseline behavior (sets utter.lang directly without utter.voice lookup) when isWebMode() is false", () => {
		setWebAssetsModeForTests(false);
		const utterances: Array<{
			text: string;
			lang: string;
			voice: unknown;
		}> = [];
		const getVoices = vi.fn(() => [
			{
				voiceURI: "ko-KR-SunHi",
				name: "Microsoft SunHi",
				lang: "ko-KR",
			},
		]);
		vi.stubGlobal("speechSynthesis", {
			speak: vi.fn((u) => utterances.push(u)),
			cancel: vi.fn(),
			getVoices,
		});
		vi.stubGlobal(
			"SpeechSynthesisUtterance",
			class {
				lang = "";
				voice: unknown = null;
				onstart: (() => void) | null = null;
				onend: (() => void) | null = null;
				onerror: (() => void) | null = null;
				constructor(public text: string) {}
			},
		);
		const { deps } = makeDeps({
			getVoiceConfig: () => ({
				ttsProvider: "browser",
				voice: "ko-KR-SunHi",
			}),
		});
		createSentenceTtsPipeline(deps).sendSentence("안녕하세요.");
		expect(utterances).toHaveLength(1);
		expect(getVoices).not.toHaveBeenCalled();
		expect(utterances[0].voice).toBeNull();
		expect(utterances[0].lang).toBe("ko-KR-SunHi");
	});

	it("reports browser speech failure to the host", () => {
		const utterances: Array<{ onerror: (() => void) | null }> = [];
		vi.stubGlobal("speechSynthesis", {
			speak: (utterance: { onerror: (() => void) | null }) =>
				utterances.push(utterance),
			cancel: vi.fn(),
		});
		vi.stubGlobal(
			"SpeechSynthesisUtterance",
			class {
				lang = "";
				onstart = null;
				onend = null;
				onerror: (() => void) | null = null;
			},
		);
		const onPlaybackFailure = vi.fn();
		const { deps } = makeDeps({
			getVoiceConfig: () => ({ ttsProvider: "browser" }),
			onPlaybackFailure,
		});
		createSentenceTtsPipeline(deps).sendSentence("Hello.");
		utterances[0].onerror?.();
		expect(onPlaybackFailure).toHaveBeenCalledOnce();
	});

	it("sends the same normalized text to browser and remote providers", async () => {
		const utterances: Array<{ text: string }> = [];
		vi.stubGlobal("speechSynthesis", {
			speak: vi.fn((utterance: { text: string }) => utterances.push(utterance)),
			cancel: vi.fn(),
		});
		vi.stubGlobal(
			"SpeechSynthesisUtterance",
			class {
				lang = "";
				onstart: (() => void) | null = null;
				onend: (() => void) | null = null;
				onerror: (() => void) | null = null;
				constructor(public text: string) {}
			},
		);
		const source = "**안내** https://example.com 😊";
		const { deps: browserDeps } = makeDeps({
			getVoiceConfig: () => ({ ttsProvider: "browser", voice: "ko-KR" }),
		});
		createSentenceTtsPipeline(browserDeps).sendSentence(source);

		synthesizeMock.mockResolvedValue({ audioBase64: "QUJD" });
		const { deps: remoteDeps } = makeDeps({
			getVoiceConfig: () => ({ ttsProvider: "nextain", voice: "ko-KR" }),
		});
		createSentenceTtsPipeline(remoteDeps).sendSentence(source);
		await flush();

		expect(utterances[0]?.text).toBe("안내");
		expect(synthesizeMock).toHaveBeenCalledWith(
			expect.objectContaining({ text: "안내" }),
		);
	});

	it("enqueues shell synthesis in reserved order and records the cost", async () => {
		synthesizeMock.mockResolvedValue({ audioBase64: "QUJD", costUsd: 0.01 });
		const { deps, queue } = makeDeps();
		const pipeline = createSentenceTtsPipeline(deps);
		pipeline.sendSentence("First sentence.");
		await flush();
		expect(queue.enqueueOrdered).toHaveBeenCalledWith(
			0,
			"QUJD",
			expect.objectContaining({ onPlaybackStart: expect.any(Function) }),
		);
		// The shell applies no markup of its own; the gateway costUsd is used as-is.
		expect(deps.addCostEntry).toHaveBeenCalledWith(
			expect.objectContaining({
				cost: 0.01,
				model: "tts:nextain",
			}),
		);
	});

	it("emits an accepted WAV result for diagnostics without blocking playback", async () => {
		synthesizeMock.mockResolvedValue({ audioBase64: "QUJD" });
		const onSynthesisResult = vi.fn();
		const { deps, queue } = makeDeps({ onSynthesisResult });
		createSentenceTtsPipeline(deps).sendSentence("Recorded sentence.");
		await flush();
		expect(onSynthesisResult).toHaveBeenCalledWith(
			expect.objectContaining({
				text: "Recorded sentence.",
				provider: "nextain",
				audioBase64: "QUJD",
				elapsedMs: expect.any(Number),
				audioDurationSeconds: null,
			}),
		);
		expect(queue.enqueueOrdered).toHaveBeenCalledWith(
			0,
			"QUJD",
			expect.any(Object),
		);
	});

	it("local engine failure: one notice, no browser fallback, slot released", async () => {
		synthesizeMock.mockRejectedValue(new Error("ECONNREFUSED"));
		const speak = vi.fn();
		vi.stubGlobal("speechSynthesis", { speak, cancel: vi.fn() });
		const scheduler = new LocalVoiceScheduler({
			pausePlayback: vi.fn(),
			resumePlayback: vi.fn(),
		});
		const { deps, queue, reveal } = makeDeps({
			getVoiceConfig: () => ({ ttsProvider: "naia-local-voice" }),
			getScheduler: () => scheduler,
		});
		const pipeline = createSentenceTtsPipeline(deps);
		pipeline.sendSentence("First.");
		pipeline.sendSentence("Second.");
		await flush();
		await flush();
		expect(speak).not.toHaveBeenCalled(); // FR-VOICE.2: no free-voice masquerade
		expect(deps.notifyLocalVoiceUnavailable).toHaveBeenCalledTimes(1); // once
		expect(queue.skipOrdered).toHaveBeenCalledWith(0);
		expect(queue.skipOrdered).toHaveBeenCalledWith(1);
		expect(reveal).toHaveBeenCalled();
		expect(pipeline.hasActiveRequests()).toBe(false);
	});

	it("S5: kiosk demo local-voice timeout or error falls back to browser speechSynthesis without warning bubble and syncs mouth state", async () => {
		vi.stubEnv("MODE", "web");
		vi.stubEnv("VITE_NAIA_KIOSK_DEMO", "1");
		setWebAssetsModeForTests(true);
		synthesizeMock.mockRejectedValue(
			new Error("호스트 음성 합성 시간 초과 (8s)"),
		);
		const utterances: Array<{
			text: string;
			onstart: (() => void) | null;
			onend: (() => void) | null;
		}> = [];
		const speak = vi.fn((u) => utterances.push(u));
		vi.stubGlobal("speechSynthesis", {
			speak,
			cancel: vi.fn(),
			getVoices: () => [],
		});
		vi.stubGlobal(
			"SpeechSynthesisUtterance",
			class {
				lang = "";
				voice: unknown = null;
				onstart: (() => void) | null = null;
				onend: (() => void) | null = null;
				onerror: (() => void) | null = null;
				constructor(public text: string) {}
			},
		);
		const setSpeakingVisual = vi.fn();
		const { deps, queue, reveal } = makeDeps({
			getVoiceConfig: () => ({
				ttsProvider: "naia-local-voice",
				vllmTtsHost: "https://bc250-0-voice.nextain.io",
				voice: "naia-default",
			}),
			getRenderer: () => ({
				hasAuthoredClip: () => false,
				playAuthoredClip: vi.fn(),
				setSpeakingVisual,
			}),
		});
		const pipeline = createSentenceTtsPipeline(deps);
		pipeline.sendSentence("게스트님, 안녕하세요.");
		await flush();
		await flush();
		expect(deps.notifyLocalVoiceUnavailable).not.toHaveBeenCalled();
		expect(queue.skipOrdered).toHaveBeenCalledWith(0);
		expect(speak).toHaveBeenCalledTimes(1);
		expect(utterances[0].text).toContain("게스트님, 안녕하세요");
		utterances[0].onstart?.();
		expect(reveal).toHaveBeenCalled();
		expect(deps.setSpeaking).toHaveBeenCalledWith(true);
		expect(setSpeakingVisual).toHaveBeenCalledWith(true);
		utterances[0].onend?.();
		expect(deps.setSpeaking).toHaveBeenCalledWith(false);
		expect(setSpeakingVisual).toHaveBeenCalledWith(false);
		expect(pipeline.hasActiveRequests()).toBe(false);
	});

	it("cloud failure falls back to browser TTS so speech is never dropped", async () => {
		synthesizeMock.mockRejectedValue(new Error("quota"));
		const speak = vi.fn();
		vi.stubGlobal("speechSynthesis", { speak, cancel: vi.fn() });
		vi.stubGlobal(
			"SpeechSynthesisUtterance",
			class {
				lang = "";
				onstart: (() => void) | null = null;
				onend: (() => void) | null = null;
				onerror: (() => void) | null = null;
				constructor(public text: string) {}
			},
		);
		const { deps } = makeDeps();
		createSentenceTtsPipeline(deps).sendSentence("Cloudy sentence.");
		await flush();
		expect(speak).toHaveBeenCalledTimes(1);
		expect(deps.notifyLocalVoiceUnavailable).not.toHaveBeenCalled();
	});

	it("interrupt drops a late synthesis result: no enqueue, no billing", async () => {
		let resolveSynthesis!: (v: {
			audioBase64: string;
			costUsd?: number;
		}) => void;
		synthesizeMock.mockReturnValue(
			new Promise((resolve) => {
				resolveSynthesis = resolve;
			}) as ReturnType<typeof synthesizeTts>,
		);
		const { deps, queue } = makeDeps();
		const pipeline = createSentenceTtsPipeline(deps);
		pipeline.sendSentence("Will be superseded.");
		pipeline.interrupt();
		resolveSynthesis({ audioBase64: "QUJD", costUsd: 0.01 });
		await flush();
		expect(queue.enqueueOrdered).not.toHaveBeenCalled();
		expect(deps.addCostEntry).not.toHaveBeenCalled();
	});

	it("interrupt cancels a live browser utterance (Phase 3 lifecycle ownership)", () => {
		const cancel = vi.fn();
		vi.stubGlobal("speechSynthesis", { speak: vi.fn(), cancel });
		vi.stubGlobal(
			"SpeechSynthesisUtterance",
			class {
				lang = "";
				onstart: (() => void) | null = null;
				onend: (() => void) | null = null;
				onerror: (() => void) | null = null;
				constructor(public text: string) {}
			},
		);
		const { deps } = makeDeps({
			getVoiceConfig: () => ({ ttsProvider: "browser" }),
		});
		const pipeline = createSentenceTtsPipeline(deps);
		pipeline.sendSentence("Speaking now.");
		pipeline.interrupt();
		expect(cancel).toHaveBeenCalledTimes(1);
		// Session teardown is NOT a barge-in: dispose must never silence an
		// ongoing chat-mode browser reply (original ChatArea behavior).
		pipeline.dispose();
		expect(cancel).toHaveBeenCalledTimes(1);
	});

	it("keeps the recent-utterance ring at 6 for the STT echo filter", () => {
		synthesizeMock.mockResolvedValue({ audioBase64: "QUJD" });
		const { deps } = makeDeps();
		const pipeline = createSentenceTtsPipeline(deps);
		for (let i = 1; i <= 8; i++) pipeline.sendSentence(`Sentence number ${i}.`);
		expect(pipeline.recentTexts()).toHaveLength(6);
		expect(pipeline.recentTexts()[0]).toContain("3");
		pipeline.dispose();
		expect(pipeline.recentTexts()).toHaveLength(0);
	});
});

describe("sentence TTS pipeline — local voice streaming slot", () => {
	afterEach(() => {
		clearActiveStudioVoiceRefDraft();
		setWebAssetsModeForTests(null);
		vi.clearAllMocks();
		vi.unstubAllGlobals();
		vi.unstubAllEnvs();
	});

	/** A queue that understands the streaming contract. */
	function makeStreamingDeps(scheduler: LocalVoiceScheduler | null = null) {
		const { deps, queue, reveal } = makeDeps({
			getVoiceConfig: () => ({ ttsProvider: "naia-local-voice" }),
			getScheduler: () => scheduler,
		});
		const streaming = Object.assign(queue, {
			enqueueOrderedStream: vi.fn(),
		});
		return { deps, queue: streaming, reveal };
	}

	const chunkOf = (...samples: number[]) => Int16Array.from(samples);

	it("reserves the ordered slot as a stream before synthesis and feeds it chunks", async () => {
		synthesizeMock.mockImplementation(async (opts: any) => {
			opts.onPcmChunk?.(chunkOf(1, 2), 24_000);
			opts.onPcmChunk?.(chunkOf(3), 24_000);
			return { audioBase64: "QUJD" };
		});
		const { deps, queue } = makeStreamingDeps();
		createSentenceTtsPipeline(deps).sendSentence("첫 문장.");
		expect(queue.enqueueOrderedStream).toHaveBeenCalledTimes(1);
		// The slot is claimed before the request leaves — that is what removes
		// the whole-page wait before the first sound.
		expect(queue.enqueueOrderedStream.mock.invocationCallOrder[0]).toBeLessThan(
			synthesizeMock.mock.invocationCallOrder[0],
		);
		await flush();
		expect(synthesizeMock).toHaveBeenCalledWith(
			expect.objectContaining({ streamPcm: true }),
		);
		const [seq, stream] = queue.enqueueOrderedStream.mock.calls[0];
		expect(seq).toBe(0);
		expect(stream.chunks.map((c: Int16Array) => Array.from(c))).toEqual([
			[1, 2],
			[3],
		]);
		expect(stream.ended).toBe(true);
		expect(stream.failed).toBe(false);
		expect(queue.enqueueOrdered).not.toHaveBeenCalled();
	});

	it("keeps the whole-WAV path when the queue cannot take a stream", async () => {
		synthesizeMock.mockResolvedValue({ audioBase64: "QUJD" });
		const { deps, queue } = makeDeps({
			getVoiceConfig: () => ({ ttsProvider: "naia-local-voice" }),
		});
		createSentenceTtsPipeline(deps).sendSentence("첫 문장.");
		await flush();
		expect(synthesizeMock).toHaveBeenCalledWith(
			expect.objectContaining({ streamPcm: false }),
		);
		expect(queue.enqueueOrdered).toHaveBeenCalledWith(
			0,
			"QUJD",
			expect.any(Object),
		);
	});

	it("plays the assembled WAV when the host answered without streaming", async () => {
		synthesizeMock.mockResolvedValue({ audioBase64: "QUJD" });
		const { deps, queue } = makeStreamingDeps();
		createSentenceTtsPipeline(deps).sendSentence("첫 문장.");
		await flush();
		const stream = queue.enqueueOrderedStream.mock.calls[0][1];
		expect(stream.chunks).toHaveLength(0);
		// #688: the whole WAV plays in the reserved slot directly.
		expect(stream.wholeAudioBase64).toBe("QUJD");
		expect(stream.ended).toBe(true);
		expect(queue.enqueueOrdered).not.toHaveBeenCalled();
	});

	it("releases a failed stream slot so the next sentence is not stalled", async () => {
		synthesizeMock.mockRejectedValue(new Error("ECONNREFUSED"));
		const { deps, queue } = makeStreamingDeps();
		const pipeline = createSentenceTtsPipeline(deps);
		pipeline.sendSentence("첫 문장.");
		pipeline.sendSentence("둘째 문장.");
		await flush();
		await flush();
		const seqs = queue.enqueueOrderedStream.mock.calls.map(
			(call: unknown[]) => call[0],
		);
		expect(seqs).toEqual([0, 1]);
		for (const call of queue.enqueueOrderedStream.mock.calls) {
			expect(call[1].failed).toBe(true);
			expect(call[1].ended).toBe(true);
		}
		// fail() replaces skipOrdered for streamed slots — never both.
		expect(queue.skipOrdered).not.toHaveBeenCalled();
		expect(pipeline.hasActiveRequests()).toBe(false);
	});

	it("FR-VOICE.20: the first chunk resumes playback before the sentence finishes", async () => {
		const pausePlayback = vi.fn();
		const resumePlayback = vi.fn();
		const scheduler = new LocalVoiceScheduler({
			pausePlayback,
			resumePlayback,
		});
		let sendChunk!: (chunk: Int16Array) => void;
		let finish!: (value: { audioBase64: string }) => void;
		synthesizeMock.mockImplementation((opts: any) => {
			sendChunk = (chunk) => opts.onPcmChunk?.(chunk, 24_000);
			return new Promise((resolve) => {
				finish = resolve;
			}) as ReturnType<typeof synthesizeTts>;
		});
		const { deps, queue } = makeStreamingDeps(scheduler);
		createSentenceTtsPipeline(deps).sendSentence("첫 문장.");
		await flush();
		expect(pausePlayback).toHaveBeenCalledTimes(1);
		expect(resumePlayback).not.toHaveBeenCalled();

		sendChunk(chunkOf(1, 2));
		expect(resumePlayback).toHaveBeenCalledTimes(1);
		// Synthesis has not returned yet — the release came from the chunk, not
		// from the finished WAV.
		expect(queue.enqueueOrdered).not.toHaveBeenCalled();

		sendChunk(chunkOf(3));
		expect(resumePlayback).toHaveBeenCalledTimes(1); // only the first chunk

		finish({ audioBase64: "QUJD" });
		await flush();
		// The sentence played through the streamed slot, so the assembled WAV is
		// never enqueued a second time.
		expect(queue.enqueueOrdered).not.toHaveBeenCalled();
		expect(queue.enqueueOrderedStream.mock.calls[0][1].ended).toBe(true);
	});

	it("FR-VOICE.20: a host that sends no chunks still releases through the enqueue path", async () => {
		const pausePlayback = vi.fn();
		const resumePlayback = vi.fn();
		const scheduler = new LocalVoiceScheduler({
			pausePlayback,
			resumePlayback,
		});
		synthesizeMock.mockResolvedValue({ audioBase64: "QUJD" });
		const { deps, queue } = makeStreamingDeps(scheduler);
		createSentenceTtsPipeline(deps).sendSentence("첫 문장.");
		await flush();
		const stream = queue.enqueueOrderedStream.mock.calls[0][1];
		expect(stream.wholeAudioBase64).toBe("QUJD");
		expect(stream.ended).toBe(true);
		expect(queue.enqueueOrdered).not.toHaveBeenCalled();
		expect(resumePlayback).toHaveBeenCalledTimes(1);
	});

	it("#688: a non-streaming local host is audible through the real AudioQueue", async () => {
		// Under the old code, enqueueOrderedStream advanced the flush cursor, so
		// re-enqueueing the whole WAV via deps.getQueue()?.enqueueOrdered(seq, audioBase64)
		// left it stuck in pendingOrdered forever and no Audio was ever created.
		const createdAudio: FakeAudio[] = [];
		class FakeAudio {
			src: string;
			onplay: (() => void) | null = null;
			onended: (() => void) | null = null;
			onerror: ((event: Event) => void) | null = null;
			pause = vi.fn();
			play = vi.fn(async () => {
				this.onplay?.();
			});
			constructor(src: string) {
				this.src = src;
				createdAudio.push(this);
			}
		}
		class FakeAudioContext {
			state = "running";
			destination = {};
			resume = vi.fn(async () => {});
			createBuffer = vi.fn();
			createBufferSource = vi.fn();
		}
		vi.stubGlobal("Audio", FakeAudio);
		vi.stubGlobal("AudioContext", FakeAudioContext);

		const queue = new AudioQueue();
		const { deps } = makeDeps({
			getQueue: () => queue,
			getVoiceConfig: () => ({ ttsProvider: "naia-local-voice" }),
		});

		synthesizeMock
			.mockResolvedValueOnce({ audioBase64: "UklGRkFBQQ==" })
			.mockResolvedValueOnce({ audioBase64: "UklGRkJCQg==" });

		const pipeline = createSentenceTtsPipeline(deps);
		pipeline.sendSentence("첫 문장.");
		pipeline.sendSentence("둘째 문장.");

		await flush();
		await flush();

		expect(createdAudio).toHaveLength(1);
		expect(createdAudio[0].src).toContain("UklGRkFBQQ==");

		createdAudio[0].onended?.();
		await flush();

		expect(createdAudio).toHaveLength(2);
		expect(createdAudio[1].src).toContain("UklGRkJCQg==");
	});

	it("#688: a serial job that starts after its sentence was revealed does not re-raise the tts stage", async () => {
		vi.useFakeTimers();
		try {
			const pausePlayback = vi.fn();
			const resumePlayback = vi.fn();
			const scheduler = new LocalVoiceScheduler({
				pausePlayback,
				resumePlayback,
			});
			let resolveFirst!: (val: { audioBase64: string }) => void;
			const firstPromise = new Promise<{ audioBase64: string }>((resolve) => {
				resolveFirst = resolve;
			});
			synthesizeMock
				.mockImplementationOnce(() => firstPromise)
				.mockResolvedValueOnce({ audioBase64: "QUJD" });

			const { deps } = makeStreamingDeps(scheduler);
			const pipeline = createSentenceTtsPipeline(deps);
			pipeline.sendSentence("첫 문장.");
			pipeline.sendSentence("둘째 문장.");

			await vi.advanceTimersByTimeAsync(0);

			expect(deps.setOutputStage).toHaveBeenCalledWith("tts");
			expect(deps.setOutputStage).toHaveBeenCalledTimes(1);

			// Advance 5 s so sentence 2's reveal cap fires while sentence 2 is still queued
			vi.advanceTimersByTime(5_000);

			// Finish sentence 1
			resolveFirst({ audioBase64: "QUJD" });
			await vi.advanceTimersByTimeAsync(0);
			await vi.advanceTimersByTimeAsync(0);

			// Sentence 2's job starts now, but since sentence 2 was already revealed,
			// setOutputStage("tts") must NOT be called again.
			expect(synthesizeMock).toHaveBeenCalledTimes(2);
			expect(deps.setOutputStage).toHaveBeenCalledTimes(1);
		} finally {
			vi.useRealTimers();
		}
	});
});

describe("sentence TTS pipeline — canonical NVA plan ports (naia-shell#760, SoT 8)", () => {
	afterEach(() => {
		vi.clearAllMocks();
		vi.unstubAllGlobals();
	});

	const plan = (mode: string) =>
		({
			version: "1",
			quality_mode: mode,
			audio: { duration_us: 500_000 },
			events: [{ unit: "sil", start_us: 0, end_us: 500_000 }],
		}) as never;

	function nvaRenderer() {
		return {
			hasAuthoredClip: () => false,
			playAuthoredClip: vi.fn(),
			setSpeakingVisual: vi.fn(),
			playSpeechTiming: vi.fn(async () => true),
			updateSpeechPlan: vi.fn(() => true),
		};
	}

	it("prefetches one page during current playback and reuses its exact audio and canonical plan", async () => {
		synthesizeMock.mockResolvedValue({ audioBase64: "QUJD" });
		const currentPlay = vi.fn(async () => true);
		const prefetchedPlay = vi.fn(async () => true);
		const prefetched = { play: prefetchedPlay };
		const renderer = {
			...nvaRenderer(),
			canPlaySpeechPlans: () => true,
			prepareSpeechTiming: vi.fn(async () => ({ play: currentPlay })),
			prefetchSpeechTiming: vi.fn(async () => prefetched),
		};
		const aligned = vi.fn(async () => plan("aligned"));
		const pipelineRef: { current?: SentenceTtsPipeline } = {};
		let prefetchPromise: Promise<void> | null = null;
		const { deps, queue } = makeDeps({
			getRenderer: () => renderer,
			getAlignedSpeechPlanSource: () => aligned,
			onPlaybackStart: () => {
				const pipeline = pipelineRef.current;
				if (!pipeline) return;
				prefetchPromise = pipeline.prefetchSentence("다음 쪽 문장입니다.", {
					prefetchId: "slides-prefetch-1/0",
					prefetchGroupId: "slides-prefetch-1",
					prepareAvatar: true,
				});
			},
		});
		const pipeline = createSentenceTtsPipeline(deps);
		pipelineRef.current = pipeline;
		pipeline.sendSentence("현재 쪽 문장입니다.");
		await flush();
		const current = queue.enqueueOrdered.mock.calls[0][2] as GatedCallbacks;
		expect(synthesizeMock).toHaveBeenCalledTimes(1);
		current.onPlaybackStart({ clock: () => 0.2 });
		expect(prefetchPromise).toBeInstanceOf(Promise);
		await prefetchPromise;
		await flush();
		const currentPlanLoadCount = renderer.prepareSpeechTiming.mock.calls.length;
		expect(synthesizeMock).toHaveBeenCalledTimes(2);
		expect(aligned).toHaveBeenCalledTimes(2);
		expect(renderer.prefetchSpeechTiming).toHaveBeenCalledTimes(1);
		// The prefetch holds media and a prepared canonical plan; it never plays or enqueues it.
		expect(queue.enqueueOrdered).toHaveBeenCalledTimes(1);
		expect(prefetchedPlay).not.toHaveBeenCalled();

		pipeline.interrupt({ preservePrefetchId: "slides-prefetch-1" });
		pipeline.sendSentence("다음 쪽 문장입니다.", {
			prefetchId: "slides-prefetch-1/0",
		});
		await flush();
		expect(synthesizeMock).toHaveBeenCalledTimes(2);
		expect(aligned).toHaveBeenCalledTimes(2);
		expect(queue.enqueueOrdered).toHaveBeenCalledTimes(2);
		const next = queue.enqueueOrdered.mock.calls[1][2] as GatedCallbacks;
		await next.beforePlayback?.();
		expect(renderer.prepareSpeechTiming).toHaveBeenCalledTimes(
			currentPlanLoadCount,
		);
		next.onPlaybackStart({ clock: () => 0.1 });
		await flush();
		expect(prefetchedPlay).toHaveBeenCalledWith(expect.any(Function));
	});

	it("can defer a page's avatar stage while its audio and aligned plan are prefetched", async () => {
		synthesizeMock.mockResolvedValue({ audioBase64: "QUJD" });
		const prefetchedPlay = vi.fn(async () => true);
		const renderer = {
			...nvaRenderer(),
			canPlaySpeechPlans: () => true,
			prepareSpeechTiming: vi.fn(async () => ({
				play: vi.fn(async () => true),
			})),
			prefetchSpeechTiming: vi.fn(async () => ({ play: prefetchedPlay })),
		};
		const { deps, queue } = makeDeps({
			getRenderer: () => renderer,
			getAlignedSpeechPlanSource: () => async () => plan("aligned"),
		});
		const pipeline = createSentenceTtsPipeline(deps);
		await pipeline.prefetchSentence("다음 쪽 첫 문장입니다.", {
			prefetchId: "slides-prefetch-deferred/0",
			prefetchGroupId: "slides-prefetch-deferred",
			prepareAvatar: false,
		});
		expect(renderer.prefetchSpeechTiming).not.toHaveBeenCalled();

		await pipeline.preparePrefetchedSpeechTiming("slides-prefetch-deferred/0");
		expect(renderer.prefetchSpeechTiming).toHaveBeenCalledTimes(1);
		pipeline.interrupt({ preservePrefetchId: "slides-prefetch-deferred" });
		pipeline.sendSentence("다음 쪽 첫 문장입니다.", {
			prefetchId: "slides-prefetch-deferred/0",
		});
		await flush();
		const callbacks = queue.enqueueOrdered.mock.calls[0][2] as GatedCallbacks;
		await callbacks.beforePlayback?.();
		callbacks.onPlaybackStart({ clock: () => 0.2 });
		await flush();

		expect(renderer.prepareSpeechTiming).not.toHaveBeenCalled();
		expect(prefetchedPlay).toHaveBeenCalledWith(expect.any(Function));
		expect(await prefetchedPlay.mock.results[0]?.value).toBe(true);
	});

	it("1a/1c promotes sentence N before prefetching N+1's canonical stage", async () => {
		synthesizeMock.mockResolvedValue({ audioBase64: "QUJD" });
		const calls: string[] = [];
		const currentPlay = vi.fn(async (_clock: () => number) => {
			calls.push("play-N");
			return true;
		});
		const followingPlay = vi.fn(async () => {
			calls.push("play-N+1");
			return true;
		});
		const renderer = {
			...nvaRenderer(),
			canPlaySpeechPlans: () => true,
			prepareSpeechTiming: vi.fn(async () => ({
				play: async (clock: () => number) => {
					const played = await currentPlay(clock);
					if (played) calls.push("N-active");
					return played;
				},
			})),
			prefetchSpeechTiming: vi.fn(async () => {
				// The real standby renderer cancels its previous standby stage on
				// entry; the active N stage must already have been promoted by then.
				if (calls.includes("N-active")) calls.push("clear-standby-after-N");
				calls.push("prefetch-N+1");
				return { play: followingPlay };
			}),
		};
		const aligned = vi.fn(async () => plan("aligned"));
		const { deps, queue } = makeDeps({
			getRenderer: () => renderer,
			getAlignedSpeechPlanSource: () => aligned,
		});
		const pipeline = createSentenceTtsPipeline(deps);
		pipeline.sendSentence("문장 N입니다.");
		pipeline.sendSentence("문장 N+1입니다.");
		await flush();
		const first = queue.enqueueOrdered.mock.calls[0][2] as GatedCallbacks;
		const second = queue.enqueueOrdered.mock.calls[1][2] as GatedCallbacks;
		expect(aligned).toHaveBeenCalledTimes(2);
		await first.beforePlayback?.();
		first.onPlaybackStart({ clock: () => 0.1 });
		await flush();

		expect(renderer.prefetchSpeechTiming).toHaveBeenCalledTimes(1);
		expect(calls.indexOf("play-N")).toBeLessThan(calls.indexOf("prefetch-N+1"));
		expect(calls).toContain("N-active");
		// N+1's standby preparation is already running before its audio reaches
		// beforePlayback; it must not replace the plan currently playing for N.
		await second.beforePlayback?.();
		second.onPlaybackStart({ clock: () => 0.2 });
		await flush();
		expect(currentPlay).toHaveBeenCalledWith(expect.any(Function));
		expect(followingPlay).toHaveBeenCalledWith(expect.any(Function));
		expect(await currentPlay.mock.results[0]?.value).toBe(true);
		expect(await followingPlay.mock.results[0]?.value).toBe(true);
	});

	it("1b reuses a 2.5-second next-sentence stage after at least 2 seconds of playback", async () => {
		vi.useFakeTimers();
		const debugSpy = vi.spyOn(Logger, "debug");
		try {
			synthesizeMock.mockResolvedValue({ audioBase64: "QUJD" });
			const firstPlay = vi.fn(async () => true);
			const nextPlay = vi.fn(async () => true);
			const renderer = {
				...nvaRenderer(),
				canPlaySpeechPlans: () => true,
				prepareSpeechTiming: vi.fn(async () => ({ play: firstPlay })),
				prefetchSpeechTiming: vi.fn(async () => {
					await new Promise((resolve) => setTimeout(resolve, 2_500));
					return { play: nextPlay };
				}),
			};
			const { deps, queue } = makeDeps({
				getRenderer: () => renderer,
				getAlignedSpeechPlanSource: () => async () => plan("aligned"),
			});
			const pipeline = createSentenceTtsPipeline(deps);
			pipeline.sendSentence("2초 이상 재생할 N입니다.");
			pipeline.sendSentence("이어지는 N+1입니다.");
			await vi.advanceTimersByTimeAsync(0);
			const first = queue.enqueueOrdered.mock.calls[0][2] as GatedCallbacks;
			const second = queue.enqueueOrdered.mock.calls[1][2] as GatedCallbacks;
			await first.beforePlayback?.();
			first.onPlaybackStart({ clock: () => 0.1 });
			await vi.advanceTimersByTimeAsync(2_000);
			expect(renderer.prefetchSpeechTiming).toHaveBeenCalledTimes(1);
			await vi.advanceTimersByTimeAsync(500);
			const prepareCountBeforeNPlus1 =
				renderer.prepareSpeechTiming.mock.calls.length;
			await second.beforePlayback?.();
			second.onPlaybackStart({ clock: () => 0.2 });
			await vi.advanceTimersByTimeAsync(0);

			expect(renderer.prepareSpeechTiming).toHaveBeenCalledTimes(
				prepareCountBeforeNPlus1,
			);
			expect(nextPlay).toHaveBeenCalledWith(expect.any(Function));
			expect(firstPlay).toHaveBeenCalledWith(expect.any(Function));
			expect(await nextPlay.mock.results[0]?.value).toBe(true);
			expect(
				debugSpy.mock.calls.some(
					([component, message]) =>
						component === "tts-pipeline" &&
						message === "aligned speech prepare limit reached",
				),
			).toBe(false);
		} finally {
			debugSpy.mockRestore();
			vi.useRealTimers();
		}
	});

	it("1d discards a same-page stage that finishes after interruption", async () => {
		synthesizeMock.mockResolvedValue({ audioBase64: "QUJD" });
		let resolvePrefetch!: (
			prepared: { play: (clock: () => number) => Promise<boolean> } | null,
		) => void;
		const nextPlay = vi.fn(async () => true);
		const renderer = {
			...nvaRenderer(),
			canPlaySpeechPlans: () => true,
			prepareSpeechTiming: vi.fn(async () => ({
				play: vi.fn(async () => true),
			})),
			prefetchSpeechTiming: vi.fn(
				() =>
					new Promise<{
						play: (clock: () => number) => Promise<boolean>;
					} | null>((resolve) => {
						resolvePrefetch = resolve;
					}),
			),
			cancelPrefetchedSpeechTiming: vi.fn(),
		};
		const { deps, queue } = makeDeps({
			getRenderer: () => renderer,
			getAlignedSpeechPlanSource: () => async () => plan("aligned"),
		});
		const pipeline = createSentenceTtsPipeline(deps);
		pipeline.sendSentence("현재 문장입니다.");
		pipeline.sendSentence("이동 후에는 재생하면 안 되는 문장입니다.");
		await flush();
		const first = queue.enqueueOrdered.mock.calls[0][2] as GatedCallbacks;
		const second = queue.enqueueOrdered.mock.calls[1][2] as GatedCallbacks;
		await first.beforePlayback?.();
		first.onPlaybackStart({ clock: () => 0.1 });
		await flush();
		expect(renderer.prefetchSpeechTiming).toHaveBeenCalledTimes(1);

		pipeline.interrupt();
		expect(renderer.cancelPrefetchedSpeechTiming).toHaveBeenCalled();
		resolvePrefetch({ play: nextPlay });
		await flush();
		second.onPlaybackStart({ clock: () => 0.2 });
		await flush();
		expect(nextPlay).not.toHaveBeenCalled();
	});

	it("keeps a consumed prefetched plan playable when the following page is prefetched after video", async () => {
		synthesizeMock.mockResolvedValue({ audioBase64: "QUJD" });
		let stagedPlanAvailable = true;
		const prefetchedPlay = vi.fn(async () => stagedPlanAvailable);
		const prefetched = { play: prefetchedPlay };
		const renderer = {
			...nvaRenderer(),
			canPlaySpeechPlans: () => true,
			prepareSpeechTiming: vi.fn(async () => ({
				play: vi.fn(async () => true),
			})),
			prefetchSpeechTiming: vi.fn(async () => prefetched),
			cancelPrefetchedSpeechTiming: vi.fn(() => {
				stagedPlanAvailable = false;
			}),
		};
		const aligned = vi.fn(async () => plan("aligned"));
		const pipelineRef: { current?: SentenceTtsPipeline } = {};
		let firstPagePrefetch: Promise<void> | null = null;
		let followingPagePrefetch: Promise<void> | null = null;
		let playbackStarts = 0;
		const { deps, queue } = makeDeps({
			getRenderer: () => renderer,
			getAlignedSpeechPlanSource: () => aligned,
			onPlaybackStart: () => {
				const start = playbackStarts++;
				if (start === 0) {
					firstPagePrefetch = Promise.all([
						pipelineRef.current?.prefetchSentence("영상 뒤 첫 문장입니다.", {
							prefetchId: "slides-prefetch-video/0",
							prefetchGroupId: "slides-prefetch-video",
							prepareAvatar: true,
						}),
						pipelineRef.current?.prefetchSentence("영상 뒤 둘째 문장입니다.", {
							prefetchId: "slides-prefetch-video/1",
							prefetchGroupId: "slides-prefetch-video",
						}),
					]).then(() => undefined);
				} else if (start === 1) {
					followingPagePrefetch =
						pipelineRef.current?.prefetchSentence(
							"다음 페이지 첫 문장입니다.",
							{
								prefetchId: "slides-prefetch-following/0",
								prefetchGroupId: "slides-prefetch-following",
								prepareAvatar: true,
							},
						) ?? Promise.resolve();
				}
			},
		});
		const pipeline = createSentenceTtsPipeline(deps);
		pipelineRef.current = pipeline;

		pipeline.sendSentence("영상 전 페이지 문장입니다.");
		await flush();
		const beforeVideo = queue.enqueueOrdered.mock.calls[0][2] as GatedCallbacks;
		beforeVideo.onPlaybackStart({ clock: () => 0.1 });
		await firstPagePrefetch;

		let endVideo!: () => void;
		const videoEnded = new Promise<void>((resolve) => {
			endVideo = resolve;
		});
		endVideo();
		await videoEnded;

		pipeline.interrupt({ preservePrefetchId: "slides-prefetch-video" });
		pipeline.sendSentence("영상 뒤 첫 문장입니다.", {
			prefetchId: "slides-prefetch-video/0",
		});
		await flush();
		const afterVideo = queue.enqueueOrdered.mock.calls[1][2] as GatedCallbacks;
		await afterVideo.beforePlayback?.();
		afterVideo.onPlaybackStart({ clock: () => 0.2 });
		await flush();

		expect(renderer.cancelPrefetchedSpeechTiming).not.toHaveBeenCalled();
		expect(prefetchedPlay).toHaveBeenCalledWith(expect.any(Function));
		expect(await prefetchedPlay.mock.results[0]?.value).toBe(true);
		await followingPagePrefetch;
	});

	it("discards an in-flight prefetched result after its page generation is cancelled", async () => {
		let resolveSynthesis!: (result: { audioBase64: string }) => void;
		synthesizeMock.mockReturnValue(
			new Promise((resolve) => {
				resolveSynthesis = resolve;
			}) as ReturnType<typeof synthesizeTts>,
		);
		const { deps, queue } = makeDeps();
		const pipeline = createSentenceTtsPipeline(deps) as unknown as {
			prefetchSentence(
				sentence: string,
				options: { prefetchId: string; prefetchGroupId: string },
			): Promise<void>;
			cancelPrefetch(prefetchId: string): void;
		};
		const pending = pipeline.prefetchSentence("폐기할 다음 쪽입니다.", {
			prefetchId: "slides-prefetch-2/0",
			prefetchGroupId: "slides-prefetch-2",
		});
		pipeline.cancelPrefetch("slides-prefetch-2");
		resolveSynthesis({ audioBase64: "QUJD" });
		await pending;
		await flush();
		expect(queue.enqueueOrdered).not.toHaveBeenCalled();
	});

	it("serializes each next-page prefetch sentence without launching a request burst", async () => {
		const deferredSynthesis: Array<(value: { audioBase64: string }) => void> =
			[];
		synthesizeMock.mockImplementation(
			() =>
				new Promise((resolve) => {
					deferredSynthesis.push(resolve);
				}) as ReturnType<typeof synthesizeTts>,
		);
		const { deps, queue } = makeDeps();
		const pipeline = createSentenceTtsPipeline(deps);
		const first = pipeline.prefetchSentence("다음 쪽 첫 문장.", {
			prefetchId: "slides-prefetch-serial/0",
			prefetchGroupId: "slides-prefetch-serial",
		});
		const second = pipeline.prefetchSentence("다음 쪽 둘째 문장.", {
			prefetchId: "slides-prefetch-serial/1",
			prefetchGroupId: "slides-prefetch-serial",
		});
		await flush();
		expect(synthesizeMock).toHaveBeenCalledTimes(1);
		expect(queue.enqueueOrdered).not.toHaveBeenCalled();

		const resolveFirst = deferredSynthesis[0];
		resolveFirst({ audioBase64: "first-audio" });
		await first;
		await flush();
		expect(synthesizeMock).toHaveBeenCalledTimes(2);
		const resolveSecond = deferredSynthesis[1];
		resolveSecond({ audioBase64: "second-audio" });
		await second;
		await flush();
		expect(queue.enqueueOrdered).not.toHaveBeenCalled();
	});

	it("plays an aligned plan for Shell TTS on that sentence's audio clock", async () => {
		synthesizeMock.mockResolvedValue({ audioBase64: "QUJD" });
		const renderer = nvaRenderer();
		const aligned = vi.fn(async () => plan("aligned"));
		const { deps, queue } = makeDeps({
			getRenderer: () => renderer,
			getAlignedSpeechPlanSource: () => aligned,
		});
		createSentenceTtsPipeline(deps).sendSentence("첫 문장입니다.");
		await flush();
		expect(aligned).toHaveBeenCalledWith(
			expect.objectContaining({
				text: "첫 문장입니다.",
				audio: expect.objectContaining({ kind: "whole", audioBase64: "QUJD" }),
			}),
		);
		const callbacks = queue.enqueueOrdered.mock.calls[0][2] as {
			onPlaybackStart: (p?: { clock: () => number }) => void;
		};
		const clock = () => 0.3;
		callbacks.onPlaybackStart({ clock });
		await flush();
		expect(renderer.playSpeechTiming).toHaveBeenCalledWith({
			plan: expect.objectContaining({ quality_mode: "aligned" }),
			clock,
			emotion: "neutral",
			intensity: 0,
		});
	});

	it("never runs a non-aligned plan on the Shell audio path", async () => {
		synthesizeMock.mockResolvedValue({ audioBase64: "QUJD" });
		const renderer = nvaRenderer();
		const { deps, queue } = makeDeps({
			getRenderer: () => renderer,
			getAlignedSpeechPlanSource: () => async () => plan("browser-timed"),
		});
		createSentenceTtsPipeline(deps).sendSentence("문장.");
		await flush();
		const callbacks = queue.enqueueOrdered.mock.calls[0][2] as {
			onPlaybackStart: (p?: { clock: () => number }) => void;
		};
		callbacks.onPlaybackStart({ clock: () => 0 });
		await flush();
		expect(renderer.playSpeechTiming).not.toHaveBeenCalled();
	});

	it("without a plan source the avatar is left idle (no request, no timing)", async () => {
		synthesizeMock.mockResolvedValue({ audioBase64: "QUJD" });
		const renderer = nvaRenderer();
		const { deps, queue } = makeDeps({
			getRenderer: () => renderer,
			getAlignedSpeechPlanSource: () => null,
		});
		createSentenceTtsPipeline(deps).sendSentence("문장.");
		await flush();
		const callbacks = queue.enqueueOrdered.mock.calls[0][2] as {
			onPlaybackStart: (p?: { clock: () => number }) => void;
		};
		callbacks.onPlaybackStart({ clock: () => 0 });
		await flush();
		expect(renderer.playSpeechTiming).not.toHaveBeenCalled();
	});

	it("a plan that resolves after interrupt never starts", async () => {
		synthesizeMock.mockResolvedValue({ audioBase64: "QUJD" });
		const renderer = nvaRenderer();
		let resolvePlan: (value: unknown) => void = () => {};
		const { deps, queue } = makeDeps({
			getRenderer: () => renderer,
			getAlignedSpeechPlanSource: () => () =>
				new Promise((resolve) => {
					resolvePlan = resolve;
				}) as never,
		});
		const pipeline = createSentenceTtsPipeline(deps);
		pipeline.sendSentence("문장.");
		await flush();
		const callbacks = queue.enqueueOrdered.mock.calls[0][2] as {
			onPlaybackStart: (p?: { clock: () => number }) => void;
		};
		callbacks.onPlaybackStart({ clock: () => 0 });
		pipeline.interrupt();
		resolvePlan(plan("aligned"));
		await flush();
		expect(renderer.playSpeechTiming).not.toHaveBeenCalled();
	});

	function preparingRenderer() {
		const play = vi.fn(async (_clock: () => number) => true);
		const renderer = {
			...nvaRenderer(),
			canPlaySpeechPlans: () => true,
			prepareSpeechTiming: vi.fn(async () => ({ play })),
		};
		return { renderer, play };
	}

	type GatedCallbacks = {
		onPlaybackStart: (p?: { clock: () => number }) => void;
		beforePlayback?: () => Promise<unknown>;
	};

	it("loads the aligned plan before the sound starts, then plays it on the sound clock", async () => {
		synthesizeMock.mockResolvedValue({ audioBase64: "QUJD" });
		const { renderer, play } = preparingRenderer();
		const { deps, queue } = makeDeps({
			getRenderer: () => renderer,
			getAlignedSpeechPlanSource: () => async () => plan("aligned"),
		});
		createSentenceTtsPipeline(deps).sendSentence("첫 문장입니다.");
		await flush();
		const callbacks = queue.enqueueOrdered.mock.calls[0][2] as GatedCallbacks;
		expect(callbacks.beforePlayback).toBeTypeOf("function");
		await callbacks.beforePlayback?.();
		// Loaded before the sound: nothing left to wait for at the first sound.
		expect(renderer.prepareSpeechTiming).toHaveBeenCalledWith(
			expect.objectContaining({ quality_mode: "aligned" }),
			{ emotion: "neutral", intensity: 0 },
		);
		expect(play).not.toHaveBeenCalled();
		const clock = () => 0;
		callbacks.onPlaybackStart({ clock });
		await flush();
		expect(play).toHaveBeenCalledWith(clock);
		expect(renderer.playSpeechTiming).not.toHaveBeenCalled();
	});

	it("a plan not ready within the wait lets the sound play idle and never starts late", async () => {
		vi.useFakeTimers();
		try {
			synthesizeMock.mockResolvedValue({ audioBase64: "QUJD" });
			const { renderer, play } = preparingRenderer();
			let resolvePlan: (value: unknown) => void = () => {};
			const { deps, queue } = makeDeps({
				getRenderer: () => renderer,
				getAlignedSpeechPlanSource: () => () =>
					new Promise((resolve) => {
						resolvePlan = resolve;
					}) as never,
			});
			createSentenceTtsPipeline(deps).sendSentence("문장입니다.");
			await vi.advanceTimersByTimeAsync(0);
			const callbacks = queue.enqueueOrdered.mock.calls[0][2] as GatedCallbacks;
			const gate = callbacks.beforePlayback?.();
			await vi.advanceTimersByTimeAsync(ALIGNED_PLAN_WAIT_MS);
			await gate;
			callbacks.onPlaybackStart({ clock: () => 0 });
			resolvePlan(plan("aligned"));
			await vi.advanceTimersByTimeAsync(0);
			expect(renderer.prepareSpeechTiming).not.toHaveBeenCalled();
			expect(play).not.toHaveBeenCalled();
		} finally {
			vi.useRealTimers();
		}
	});

	it("local voice is fetched whole, not streamed, while an NVA plan avatar is active", async () => {
		synthesizeMock.mockResolvedValue({ audioBase64: "QUJD" });
		const { renderer } = preparingRenderer();
		const { deps, queue } = makeDeps({
			getRenderer: () => renderer,
			getVoiceConfig: () => ({ ttsProvider: "naia-local-voice" }),
			getAlignedSpeechPlanSource: () => async () => plan("aligned"),
		});
		const streamQueue = { ...queue, enqueueOrderedStream: vi.fn() };
		deps.getQueue = () => streamQueue;
		createSentenceTtsPipeline(deps).sendSentence("문장입니다.");
		await flush();
		expect(streamQueue.enqueueOrderedStream).not.toHaveBeenCalled();
		expect(synthesizeMock).toHaveBeenCalledWith(
			expect.objectContaining({ streamPcm: false }),
		);
		expect(queue.enqueueOrdered.mock.calls[0][2]).toEqual(
			expect.objectContaining({ beforePlayback: expect.any(Function) }),
		);
	});

	it("uses the gateway shell_audio source by default when logged in", async () => {
		synthesizeMock.mockResolvedValue({ audioBase64: "QUJD" });
		const fetchMock = vi.fn(async () => new Response("{}", { status: 503 }));
		vi.stubGlobal("fetch", fetchMock);
		const { renderer } = preparingRenderer();
		const { deps, queue } = makeDeps({
			getRenderer: () => renderer,
			getVoiceConfig: () => ({
				ttsProvider: "nextain",
				naiaKey: "k",
				gatewayUrl: "https://gw.example",
			}),
		});
		deps.getAlignedSpeechPlanSource = undefined;
		createSentenceTtsPipeline(deps).sendSentence("문장입니다.");
		await flush();
		const callbacks = queue.enqueueOrdered.mock.calls[0][2] as GatedCallbacks;
		expect(callbacks.beforePlayback).toBeTypeOf("function");
	});

	it("browser speech: browser-timed plan on the utterance clock, revised on boundary", async () => {
		const utterances: Array<{
			onstart: (() => void) | null;
			onboundary: ((e: { charIndex: number }) => void) | null;
			onend: (() => void) | null;
		}> = [];
		vi.stubGlobal("speechSynthesis", {
			speak: vi.fn((u: (typeof utterances)[number]) => utterances.push(u)),
			cancel: vi.fn(),
		});
		vi.stubGlobal(
			"SpeechSynthesisUtterance",
			class {
				lang = "";
				onstart = null;
				onboundary = null;
				onend = null;
				onerror = null;
				constructor(public text: string) {}
			},
		);
		const renderer = nvaRenderer();
		const session = {
			ready: Promise.resolve(plan("browser-timed")),
			boundary: vi.fn(() => plan("browser-timed")),
			end: vi.fn(() => null),
		};
		const browserSource = vi.fn(() => session);
		const { deps } = makeDeps({
			getRenderer: () => renderer,
			getVoiceConfig: () => ({ ttsProvider: "browser", voice: "ko-KR" }),
			getBrowserSpeechPlanSource: () => browserSource,
		});
		createSentenceTtsPipeline(deps).sendSentence("안녕하세요 반갑습니다.");
		expect(browserSource).toHaveBeenCalledWith({
			text: "안녕하세요 반갑습니다.",
			lang: "ko-KR",
		});
		const utter = utterances[0];
		utter.onstart?.();
		await flush();
		expect(renderer.playSpeechTiming).toHaveBeenCalledWith({
			plan: expect.objectContaining({ quality_mode: "browser-timed" }),
			clock: expect.any(Function),
			emotion: "neutral",
			intensity: 0,
		});
		utter.onboundary?.({ charIndex: 6 });
		expect(session.boundary).toHaveBeenCalledWith(6, expect.any(Number));
		// Once when session.ready refines the 0-RTT local G2P plan, plus once on boundary.
		expect(renderer.updateSpeechPlan).toHaveBeenCalledTimes(2);
		utter.onend?.();
		expect(session.end).toHaveBeenCalled();
		expect(renderer.setSpeakingVisual).toHaveBeenLastCalledWith(false);
	});

	it("browser speech refuses an aligned plan from the browser port", async () => {
		const utterances: Array<{ onstart: (() => void) | null }> = [];
		vi.stubGlobal("speechSynthesis", {
			speak: vi.fn((u: (typeof utterances)[number]) => utterances.push(u)),
			cancel: vi.fn(),
		});
		vi.stubGlobal(
			"SpeechSynthesisUtterance",
			class {
				lang = "";
				onstart = null;
				onend = null;
				onerror = null;
				constructor(public text: string) {}
			},
		);
		const renderer = nvaRenderer();
		const { deps } = makeDeps({
			getRenderer: () => renderer,
			getVoiceConfig: () => ({ ttsProvider: "browser", voice: "ko-KR" }),
			getBrowserSpeechPlanSource: () => () => ({
				ready: Promise.resolve(plan("aligned")),
				boundary: () => null,
				end: () => null,
			}),
		});
		createSentenceTtsPipeline(deps).sendSentence("문장.");
		utterances[0].onstart?.();
		await flush();
		// 0-RTT local browser-timed plan may start immediately, but the refused "aligned" plan
		// from the browser port must never be played or applied via updateSpeechPlan.
		for (const call of renderer.playSpeechTiming.mock.calls as unknown as Array<[{ plan?: { quality_mode?: string } }]>) {
			expect(call[0]?.plan?.quality_mode).not.toBe("aligned");
		}
		expect(renderer.updateSpeechPlan).not.toHaveBeenCalled();
	});
});

describe("sentence TTS pipeline — caller playback hold (r13 first greeting)", () => {
	afterEach(() => {
		vi.clearAllMocks();
		vi.unstubAllGlobals();
	});

	const alignedPlan = {
		version: "1",
		quality_mode: "aligned",
		audio: { duration_us: 500_000 },
		events: [{ unit: "sil", start_us: 0, end_us: 500_000 }],
	} as never;
	type Gated = {
		onPlaybackStart: (p?: { clock: () => number }) => void;
		beforePlayback?: () => Promise<unknown>;
	};
	function speechRenderer(prepare: () => Promise<unknown>) {
		return {
			hasAuthoredClip: () => false,
			playAuthoredClip: vi.fn(),
			setSpeakingVisual: vi.fn(),
			playSpeechTiming: vi.fn(async () => true),
			canPlaySpeechPlans: () => true,
			prepareSpeechTiming: vi.fn(prepare),
		} as never;
	}

	it("assets ready: the hold learns the plan is ready and the sound waits for it", async () => {
		synthesizeMock.mockResolvedValue({ audioBase64: "QUJD" });
		const play = vi.fn(async () => true);
		const aligned = vi.fn(async () => alignedPlan);
		const { deps, queue } = makeDeps({
			getRenderer: () => speechRenderer(async () => ({ play })),
			getAlignedSpeechPlanSource: () => aligned,
		});
		let releaseHold: () => void = () => {};
		let planReady: boolean | null = null;
		createSentenceTtsPipeline(deps).sendSentence("안녕하세요.", {
			beforePlayback: async ({ speechPlanReady }) => {
				planReady = await speechPlanReady;
				await new Promise<void>((resolve) => {
					releaseHold = resolve;
				});
			},
		});
		await flush();
		expect(aligned).toHaveBeenCalledTimes(1);
		const callbacks = queue.enqueueOrdered.mock.calls[0][2] as Gated;
		let open = false;
		const gate = callbacks.beforePlayback?.().then(() => {
			open = true;
		});
		await flush();
		expect(planReady).toBe(true);
		expect(open).toBe(false);
		releaseHold();
		await gate;
		expect(open).toBe(true);
	});

	it("assets not ready in time: the plan wait ends, the hold hears no plan, the sound plays", async () => {
		vi.useFakeTimers();
		try {
			synthesizeMock.mockResolvedValue({ audioBase64: "QUJD" });
			const { deps, queue } = makeDeps({
				// speech/atlas.bin still loading: prepare never settles.
				getRenderer: () => speechRenderer(() => new Promise(() => {})),
				getAlignedSpeechPlanSource: () => async () => alignedPlan,
			});
			let planReady: boolean | null = null;
			createSentenceTtsPipeline(deps).sendSentence("안녕하세요.", {
				beforePlayback: async ({ speechPlanReady }) => {
					planReady = await speechPlanReady;
				},
			});
			await vi.advanceTimersByTimeAsync(0);
			const callbacks = queue.enqueueOrdered.mock.calls[0][2] as Gated;
			const gate = callbacks.beforePlayback?.();
			await vi.advanceTimersByTimeAsync(ALIGNED_PLAN_WAIT_MS);
			await gate;
			expect(planReady).toBe(false);
		} finally {
			vi.useRealTimers();
		}
	});

	it("speech plan 400 or a throwing hold never blocks the sound", async () => {
		synthesizeMock.mockResolvedValue({ audioBase64: "QUJD" });
		const { deps, queue } = makeDeps({
			getRenderer: () => speechRenderer(async () => null),
			getAlignedSpeechPlanSource: () => async () => {
				throw new Error("speech plan HTTP 400");
			},
		});
		let planReady: boolean | null = null;
		const settledWith = vi.fn();
		createSentenceTtsPipeline(deps).sendSentence("안녕하세요.", {
			beforePlayback: async ({ speechPlanReady }) => {
				planReady = await speechPlanReady;
				throw new Error("wave failed");
			},
			onSentenceSettled: settledWith,
		});
		await flush();
		const callbacks = queue.enqueueOrdered.mock.calls[0][2] as Gated & {
			onPlaybackEnd?: () => void;
		};
		await callbacks.beforePlayback?.();
		expect(planReady).toBe(false);
		callbacks.onPlaybackStart({ clock: () => 0 });
		callbacks.onPlaybackEnd?.();
		expect(settledWith).toHaveBeenCalledWith("played");
	});

	it("voice failure: the hold runs before the browser fallback and the sentence still settles", async () => {
		synthesizeMock.mockRejectedValue(new Error("tts 502"));
		const { deps, queue, reveal } = makeDeps();
		const hold = vi.fn(async () => {});
		const settledWith = vi.fn();
		createSentenceTtsPipeline(deps).sendSentence("안녕하세요.", {
			beforePlayback: hold,
			onSentenceSettled: settledWith,
		});
		await flush();
		await flush();
		expect(hold).toHaveBeenCalledTimes(1);
		expect(queue.skipOrdered).toHaveBeenCalledTimes(1);
		expect(reveal).toHaveBeenCalled();
		expect(settledWith).toHaveBeenCalledTimes(1);
		expect(settledWith.mock.calls[0][0]).not.toBe("cancelled");
	});

	it("Direction A: waits for active AudioQueue DragonHD sentence to finish before starting browser speechSynthesis fallback", async () => {
		const spoken: Array<{
			text: string;
			onstart: (() => void) | null;
			onend: (() => void) | null;
			onerror: (() => void) | null;
		}> = [];
		const speak = vi.fn(
			(utter: {
				text: string;
				onstart: (() => void) | null;
				onend: (() => void) | null;
				onerror: (() => void) | null;
			}) => {
				spoken.push(utter);
			},
		);
		const cancel = vi.fn();
		vi.stubGlobal("speechSynthesis", { speak, cancel });
		vi.stubGlobal(
			"SpeechSynthesisUtterance",
			class {
				lang = "";
				onstart: (() => void) | null = null;
				onend: (() => void) | null = null;
				onerror: (() => void) | null = null;
				constructor(public text: string) {}
			},
		);

		synthesizeMock
			.mockResolvedValueOnce({ audioBase64: "RFJBR09O" })
			.mockRejectedValueOnce(new Error("nextain 503"));

		const { deps, queue } = makeDeps({
			getVoiceConfig: () => ({
				ttsProvider: "nextain",
				voice: "ko-KR-SunHi:DragonHDLatestNeural",
			}),
		});
		const pipeline = createSentenceTtsPipeline(deps);
		pipeline.sendSentence("첫 번째 드래곤 문장입니다.");
		await flush();

		const s0Callbacks = queue.enqueueOrdered.mock.calls[0][2] as {
			onPlaybackStart: (playback?: unknown) => void;
			onPlaybackEnd?: () => void;
		};
		// Sentence 0 is actively playing in AudioQueue
		s0Callbacks.onPlaybackStart({ clock: () => 0 });

		// Sentence 1 fails cloud TTS and falls back to browser speechSynthesis
		pipeline.sendSentence("두 번째 폴백 문장입니다.");
		await flush();
		await flush();

		// MUST NOT overlap while Sentence 0 is still playing in AudioQueue!
		expect(speak).not.toHaveBeenCalled();

		// Once Sentence 0 finishes playing in AudioQueue, browser fallback starts
		s0Callbacks.onPlaybackEnd?.();
		await flush();
		await flush();

		expect(speak).toHaveBeenCalledTimes(1);
		expect(spoken[0]?.text).toBe("두 번째 폴백 문장입니다.");
	});

	it("Direction B: holds AudioQueue DragonHD playback until active browser speechSynthesis utterance finishes", async () => {
		const spoken: Array<{
			text: string;
			onstart: (() => void) | null;
			onend: (() => void) | null;
			onerror: (() => void) | null;
		}> = [];
		const speak = vi.fn(
			(utter: {
				text: string;
				onstart: (() => void) | null;
				onend: (() => void) | null;
				onerror: (() => void) | null;
			}) => {
				spoken.push(utter);
			},
		);
		const cancel = vi.fn();
		vi.stubGlobal("speechSynthesis", { speak, cancel });
		vi.stubGlobal(
			"SpeechSynthesisUtterance",
			class {
				lang = "";
				onstart: (() => void) | null = null;
				onend: (() => void) | null = null;
				onerror: (() => void) | null = null;
				constructor(public text: string) {}
			},
		);

		synthesizeMock
			.mockRejectedValueOnce(new Error("nextain timeout"))
			.mockResolvedValueOnce({ audioBase64: "RFJBR09OMg==" });

		const { deps, queue } = makeDeps({
			getVoiceConfig: () => ({
				ttsProvider: "nextain",
				voice: "ko-KR-SunHi:DragonHDLatestNeural",
			}),
		});
		const pipeline = createSentenceTtsPipeline(deps);

		// Sentence 0 fails cloud TTS and starts speaking via browser speechSynthesis
		pipeline.sendSentence("첫 번째 브라우저 문장입니다.");
		await flush();
		await flush();
		expect(speak).toHaveBeenCalledTimes(1);
		spoken[0]?.onstart?.();

		// Sentence 1 succeeds on DragonHD and is enqueued into AudioQueue
		pipeline.sendSentence("두 번째 드래곤 문장입니다.");
		await flush();
		expect(queue.enqueueOrdered).toHaveBeenCalledTimes(1);
		const s1Callbacks = queue.enqueueOrdered.mock.calls[0][2] as {
			beforePlayback?: () => Promise<unknown>;
		};
		expect(s1Callbacks.beforePlayback).toBeTypeOf("function");

		let gateResolved = false;
		const gatePromise = Promise.resolve(s1Callbacks.beforePlayback?.()).then(
			() => {
				gateResolved = true;
			},
		);
		await flush();
		// DragonHD MUST NOT start while browser speechSynthesis is still speaking!
		expect(gateResolved).toBe(false);

		// Once browser utterance finishes, DragonHD gate releases
		spoken[0]?.onend?.();
		await gatePromise;
		expect(gateResolved).toBe(true);
	});

	it("interrupt during pending browser fallback cancels cleanly without calling speechSynthesis.speak", async () => {
		const speak = vi.fn();
		const cancel = vi.fn();
		vi.stubGlobal("speechSynthesis", { speak, cancel });
		vi.stubGlobal(
			"SpeechSynthesisUtterance",
			class {
				lang = "";
				onstart: (() => void) | null = null;
				onend: (() => void) | null = null;
				onerror: (() => void) | null = null;
				constructor(public text: string) {}
			},
		);

		synthesizeMock
			.mockResolvedValueOnce({ audioBase64: "RFJBR09O" })
			.mockRejectedValueOnce(new Error("nextain 503"));

		const { deps, queue } = makeDeps({
			getVoiceConfig: () => ({
				ttsProvider: "nextain",
				voice: "ko-KR-SunHi:DragonHDLatestNeural",
			}),
		});
		const settled1 = vi.fn();
		const pipeline = createSentenceTtsPipeline(deps);

		pipeline.sendSentence("첫 번째 문장입니다.");
		await flush();
		const s0Callbacks = queue.enqueueOrdered.mock.calls[0][2] as {
			onPlaybackStart: (playback?: unknown) => void;
			onPlaybackEnd?: () => void;
		};
		s0Callbacks.onPlaybackStart({ clock: () => 0 });

		pipeline.sendSentence("두 번째 문장입니다.", {
			onSentenceSettled: settled1,
		});
		await flush();
		await flush();
		expect(speak).not.toHaveBeenCalled();

		pipeline.interrupt();
		await flush();
		await flush();

		expect(cancel).toHaveBeenCalledTimes(1);
		expect(speak).not.toHaveBeenCalled();
		expect(settled1).toHaveBeenCalledWith("cancelled");
	});

	it("fast-failing seq+1 browser fallback waits while earlier seq is still synthesizing cloud TTS", async () => {
		const spoken: Array<{ text: string; onend: (() => void) | null }> = [];
		const speak = vi.fn(
			(utter: { text: string; onend: (() => void) | null }) => {
				spoken.push(utter);
			},
		);
		const cancel = vi.fn();
		vi.stubGlobal("speechSynthesis", { speak, cancel });
		vi.stubGlobal(
			"SpeechSynthesisUtterance",
			class {
				lang = "";
				onstart: (() => void) | null = null;
				onend: (() => void) | null = null;
				onerror: (() => void) | null = null;
				constructor(public text: string) {}
			},
		);

		let resolveFirstSynth!: (val: { audioBase64: string }) => void;
		synthesizeMock
			.mockImplementationOnce(
				() =>
					new Promise<{ audioBase64: string }>((resolve) => {
						resolveFirstSynth = resolve;
					}),
			)
			.mockRejectedValueOnce(new Error("nextain 503"));

		const { deps, queue } = makeDeps({
			getVoiceConfig: () => ({
				ttsProvider: "nextain",
				voice: "ko-KR-SunHi:DragonHDLatestNeural",
			}),
		});
		const pipeline = createSentenceTtsPipeline(deps);

		// seq 0 starts cloud TTS synthesis (still in-flight, not yet enqueued)
		pipeline.sendSentence("첫 번째 문장입니다.");
		// seq 1 fails cloud synthesis immediately and wants browser fallback
		pipeline.sendSentence("두 번째 문장입니다.");
		await flush();
		await flush();

		// seq 1 MUST NOT overtake in-flight seq 0!
		expect(speak).not.toHaveBeenCalled();

		// Now seq 0 finishes synthesis and starts/ends AudioQueue playback
		resolveFirstSynth({ audioBase64: "RFJBR09O" });
		await flush();
		await flush();
		const s0Callbacks = queue.enqueueOrdered.mock.calls[0][2] as {
			onPlaybackStart: (playback?: unknown) => void;
			onPlaybackEnd?: () => void;
		};
		s0Callbacks.onPlaybackStart({ clock: () => 0 });
		await flush();
		expect(speak).not.toHaveBeenCalled();

		s0Callbacks.onPlaybackEnd?.();
		await flush();
		await flush();

		expect(speak).toHaveBeenCalledTimes(1);
		expect(spoken[0]?.text).toBe("두 번째 문장입니다.");
	});

	it("P0-6a requests includeVisemes=true for NVA renderer and consumes inline visemes with 0-RTT (skipping gateway speech-plan upload)", async () => {
		const alignedSource = vi.fn(async () => null);
		const playPrepared = vi.fn(async () => true);
		const prepareSpeechTiming = vi.fn(async (_plan: unknown) => ({
			play: playPrepared,
		}));
		const playSpeechTiming = vi.fn(async () => true);

		synthesizeMock.mockResolvedValueOnce({
			audioBase64: "RFJBR09O_MP3",
			visemes: [
				{ viseme_id: 0, audio_offset_us: 0, unit: "sil" },
				{ viseme_id: 1, audio_offset_us: 60_000, unit: "vowel-open" },
				{ viseme_id: 21, audio_offset_us: 180_000, unit: "closed" },
			],
		});

		const { deps, queue } = makeDeps({
			getVoiceConfig: () => ({
				ttsProvider: "nextain",
				voice: "ko-KR-SunHi:DragonHDLatestNeural",
			}),
			getRenderer: () => ({
				hasAuthoredClip: () => false,
				playAuthoredClip: vi.fn(async () => {}),
				setSpeakingVisual: vi.fn(),
				canPlaySpeechPlans: () => true,
				prepareSpeechTiming,
				playSpeechTiming,
			}),
			getAlignedSpeechPlanSource: () => alignedSource,
		});

		const pipeline = createSentenceTtsPipeline(deps);
		pipeline.sendSentence("안녕하세요.");
		await flush();
		await flush();

		expect(synthesizeMock).toHaveBeenCalledWith(
			expect.objectContaining({
				provider: "nextain",
				includeVisemes: true,
			}),
		);
		// Must NOT upload audio to POST /v1/studio/speech-plan?wait=true when visemes arrived inline!
		expect(alignedSource).not.toHaveBeenCalled();

		const callbacks = queue.enqueueOrdered.mock.calls[0][2] as {
			beforePlayback?: () => Promise<unknown>;
			onPlaybackStart: (playback: { clock: () => number }) => void;
		};
		expect(callbacks.beforePlayback).toBeDefined();
		await callbacks.beforePlayback?.();
		expect(prepareSpeechTiming).toHaveBeenCalledTimes(1);
		const passedPlan = prepareSpeechTiming.mock.calls[0][0] as {
			version: string;
			quality_mode: string;
			events: Array<{ unit: string; start_us: number; end_us: number }>;
			audio: { duration_us: number };
		};
		expect(passedPlan.version).toBe("1");
		expect(passedPlan.quality_mode).toBe("aligned");
		expect(passedPlan.events.length).toBeGreaterThan(0);
		expect(passedPlan.events[0].start_us).toBe(0);
		expect(passedPlan.events.at(-1)?.end_us).toBe(passedPlan.audio.duration_us);
	});

	it("P0-6a falls back to gateway alignedSpeechPlanSource when TTS response has no inline visemes", async () => {
		const alignedSource = vi.fn(async () => null);
		const prepareSpeechTiming = vi.fn(async () => ({
			play: vi.fn(async () => true),
		}));
		const playSpeechTiming = vi.fn(async () => true);

		synthesizeMock.mockResolvedValueOnce({
			audioBase64: "RFJBR09O_NO_VISEMES",
		});

		const { deps } = makeDeps({
			getVoiceConfig: () => ({
				ttsProvider: "nextain",
				voice: "ko-KR-SunHi:DragonHDLatestNeural",
			}),
			getRenderer: () => ({
				hasAuthoredClip: () => false,
				playAuthoredClip: vi.fn(async () => {}),
				setSpeakingVisual: vi.fn(),
				canPlaySpeechPlans: () => true,
				prepareSpeechTiming,
				playSpeechTiming,
			}),
			getAlignedSpeechPlanSource: () => alignedSource,
		});

		const pipeline = createSentenceTtsPipeline(deps);
		pipeline.sendSentence("안녕하세요.");
		await flush();
		await flush();

		expect(alignedSource).toHaveBeenCalledTimes(1);
	});

	it("passes active studio zero-shot preset to synthesizeTts on real sendSentence path (Round 2 Finding 1)", async () => {
		const sampleRate = 24_000;
		const frames = sampleRate * 4;
		const dataSize = frames * 2;
		const wav = new Uint8Array(44 + dataSize);
		const view = new DataView(wav.buffer);
		wav.set([0x52, 0x49, 0x46, 0x46], 0);
		view.setUint32(4, 36 + dataSize, true);
		wav.set([0x57, 0x41, 0x56, 0x45, 0x66, 0x6d, 0x74, 0x20], 8);
		view.setUint32(16, 16, true);
		view.setUint16(20, 1, true);
		view.setUint16(22, 1, true);
		view.setUint32(24, sampleRate, true);
		view.setUint32(28, sampleRate * 2, true);
		view.setUint16(32, 2, true);
		view.setUint16(34, 16, true);
		wav.set([0x64, 0x61, 0x74, 0x61], 36);
		view.setUint32(40, dataSize, true);
		for (let i = 0; i < frames; i++) {
			const s = Math.sin((2 * Math.PI * 440 * i) / sampleRate) * 0.25;
			view.setInt16(44 + i * 2, Math.round(s * 32767), true);
		}

		const built = await buildStudioVoiceRefDraft(wav, {
			consentConfirmed: true,
			consentScope: "self_voice",
			consentAt: "2026-12-04T02:00:00Z",
			fallbackVoice: "ko-KR-SunHi:DragonHDLatestNeural",
		});
		expect(built.ok).toBe(true);
		if (!built.ok) return;
		setActiveStudioVoiceRefDraft(built.draft);

		synthesizeMock.mockResolvedValueOnce({
			audioBase64: "WkVST19TSE9UX0FVRElP",
		});

		const { deps } = makeDeps({
			getVoiceConfig: () => ({
				ttsProvider: "nextain",
				voice: "ko-KR-SunHi:DragonHDLatestNeural",
			}),
		});

		const pipeline = createSentenceTtsPipeline(deps);
		pipeline.sendSentence("제로샷 프로덕션 경로 테스트입니다.");
		await flush();
		await flush();

		expect(synthesizeMock).toHaveBeenCalledTimes(1);
		const callArgs = synthesizeMock.mock.calls[0][0];
		expect(callArgs.zeroShotPreset).toMatchObject({
			tts_mode: "zero_shot_clone",
			hasEmbeddedVoiceRef: true,
			ref_sha256: built.draft.refSha256,
			fallback_voice: "ko-KR-SunHi:DragonHDLatestNeural",
			referenceAudioBase64: Buffer.from(wav).toString("base64"),
		});
	});
});
