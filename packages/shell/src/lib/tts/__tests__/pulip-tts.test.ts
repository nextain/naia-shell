// @vitest-environment jsdom
import { Blob as NodeBlob } from "node:buffer";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { DecompressionStream as NodeDecompressionStream } from "node:stream/web";
import { gzipSync } from "node:zlib";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setLocale } from "../../i18n";
import { resolveWebPublicAssetUrl } from "../../web-runtime/web-assets";
import {
	DEFAULT_PULIP_VOICE,
	PULIP_CACHE_NAME,
	PULIP_SAMPLE_RATE,
	PulipFallbackError,
	type PulipStatus,
	PulipTtsEngine,
	type PulipAudioContextLike,
	type PulipWorkerLike,
	decompressGzipModelBytes,
	cancelPulipTts,
	getPulipStatus,
	measureScheduledPcmSpeechLevel,
	resetPulipSessionForTest,
	resolvePulipVoiceId,
	resolvePulipWorkerUrl,
	setPulipEngineForTest,
	shouldUsePulipForBrowserTts,
	speakWithPulipTts,
	subscribePulipStatus,
} from "../pulip-tts";
import {
	type OrderedTtsQueue,
	type SentenceTtsPipelineDeps,
	createSentenceTtsPipeline,
} from "../sentence-pipeline";
import { synthesizeTts } from "../synthesize";

vi.mock("../synthesize", () => ({
	synthesizeTts: vi.fn(),
	LocalVoiceTimeoutError: class LocalVoiceTimeoutError extends Error {
		constructor(ms: number) {
			super(`timeout ${ms}`);
			this.name = "LocalVoiceTimeoutError";
		}
	},
}));

class MockSpeechSynthesisUtterance {
	text: string;
	lang = "";
	voice: SpeechSynthesisVoice | null = null;
	onstart: (() => void) | null = null;
	onend: (() => void) | null = null;
	onerror: (() => void) | null = null;
	onboundary: ((e: { charIndex: number; elapsedTime: number }) => void) | null =
		null;
	constructor(text: string) {
		this.text = text;
	}
}

function createMockAudioContext(opts?: {
	initialState?: string;
	resumeImpl?: (ctx: PulipAudioContextLike) => Promise<void>;
}) {
	const createBufferCalls: Array<[number, number, number]> = [];
	const sources: Array<{
		started: boolean;
		stopped: boolean;
		onended: (() => void) | null;
		triggerEnd: () => void;
	}> = [];
	const resume = vi.fn(() => {
		if (opts?.resumeImpl) {
			return opts.resumeImpl(ctx);
		}
		ctx.state = "running";
		return Promise.resolve();
	});
	const ctx: PulipAudioContextLike = {
		state: opts?.initialState ?? "suspended",
		currentTime: 0,
		destination: { kind: "dest" },
		resume,
		createBuffer(channels: number, length: number, sampleRate: number) {
			createBufferCalls.push([channels, length, sampleRate]);
			const data = new Float32Array(length);
			return {
				duration: length / sampleRate,
				getChannelData: () => data,
			};
		},
		createBufferSource() {
			const src = {
				buffer: null,
				onended: null as (() => void) | null,
				started: false,
				stopped: false,
				connect: vi.fn(),
				start: vi.fn(() => {
					src.started = true;
				}),
				stop: vi.fn(() => {
					src.stopped = true;
				}),
				triggerEnd: () => {
					src.onended?.();
				},
			};
			sources.push(src);
			return src;
		},
	};
	return { ctx, createBufferCalls, sources, resume };
}

function createMockWorker() {
	const posted: unknown[] = [];
	const worker: PulipWorkerLike & {
		emitMessage: (data: unknown) => void;
		emitError: (message: string) => void;
		terminated: boolean;
	} = {
		onmessage: null,
		onerror: null,
		terminated: false,
		postMessage(msg: unknown) {
			posted.push(msg);
		},
		terminate() {
			this.terminated = true;
		},
		emitMessage(data: unknown) {
			this.onmessage?.({ data } as MessageEvent);
		},
		emitError(message: string) {
			this.onerror?.({ message } as ErrorEvent);
		},
	};
	return { worker, posted };
}

function createMockQueue(): OrderedTtsQueue {
	let seq = 0;
	return {
		reserveSeq: () => seq++,
		enqueueOrdered: vi.fn(),
		skipOrdered: vi.fn(),
	};
}

function makePipelineDeps(
	overrides: Partial<SentenceTtsPipelineDeps> = {},
): SentenceTtsPipelineDeps {
	let req = 0;
	const queue = createMockQueue();
	return {
		getVoiceConfig: () => ({ ttsProvider: "pulip" }),
		getRenderer: () => ({
			hasAuthoredClip: () => false,
			playAuthoredClip: vi.fn().mockResolvedValue(undefined),
			setSpeakingVisual: vi.fn(),
		}),
		getQueue: () => queue,
		getScheduler: () => null,
		generateRequestId: () => `req-${req++}`,
		reserveReveal: () => vi.fn(),
		beginCascadeJob: () => vi.fn(),
		setOutputStage: vi.fn(),
		getBrowserTurnGeneration: () => 1,
		setSpeaking: vi.fn(),
		getLocalRefAudioB64: () => null,
		addCostEntry: vi.fn(),
		notifyLocalVoiceUnavailable: vi.fn().mockResolvedValue(undefined),
		...overrides,
	};
}

describe("PulipTTS Korean browser-default engine", () => {
	beforeEach(async () => {
		await setLocale("ko");
		vi.stubGlobal("SpeechSynthesisUtterance", MockSpeechSynthesisUtterance);
		vi.mocked(synthesizeTts).mockReset();
	});

	afterEach(async () => {
		resetPulipSessionForTest();
		vi.unstubAllGlobals();
		await setLocale("ko");
	});

	it("routes pulip provider for Korean/Hangul/custom voices, keeps OS browser provider separate, and excludes non-client providers", () => {
		expect(
			shouldUsePulipForBrowserTts({
				provider: "pulip",
				locale: "ko",
				text: "안녕하세요",
			}),
		).toBe(true);
		expect(
			shouldUsePulipForBrowserTts({
				provider: "pulip",
				locale: "ko-KR",
				text: "반가워요",
			}),
		).toBe(true);
		// Hangul text under pulip provider even when UI locale is en
		expect(
			shouldUsePulipForBrowserTts({
				provider: "pulip",
				locale: "en",
				text: "안녕하세요",
			}),
		).toBe(true);
		// Non-Korean text without a custom model falls back cleanly to speechSynthesis
		expect(
			shouldUsePulipForBrowserTts({
				provider: "pulip",
				locale: "en",
				text: "Hello world",
			}),
		).toBe(false);
		expect(
			shouldUsePulipForBrowserTts({
				provider: "pulip",
				locale: "ja",
				text: "こんにちは",
			}),
		).toBe(false);
		// OS "browser" provider with default/OS voice must NOT hijack into PulipTTS
		expect(
			shouldUsePulipForBrowserTts({
				provider: "browser",
				locale: "ko",
				text: "안녕하세요",
				voice: "",
			}),
		).toBe(false);
		expect(
			shouldUsePulipForBrowserTts({
				provider: "browser",
				locale: "ko",
				text: "안녕하세요",
				voice: "Google 한국의",
			}),
		).toBe(false);
		// Legacy explicit PulipTTS or custom voice under "browser" still routes to PulipTTS
		expect(
			shouldUsePulipForBrowserTts({
				provider: "browser",
				locale: "ko",
				text: "안녕하세요",
				voice: "baram",
			}),
		).toBe(true);
		// Cloud / bridge / local-voice / edge / vllm must never trigger PulipTTS
		for (const provider of [
			"nextain",
			"naia-local-bridge",
			"naia-local-voice",
			"edge",
			"vllm",
		]) {
			expect(
				shouldUsePulipForBrowserTts({
					provider,
					locale: "ko",
					text: "안녕하세요",
				}),
			).toBe(false);
		}
	});

	it("resolves PulipTTS voice ids (pulip=0, seori=1, baram=2, default=seori)", () => {
		expect(DEFAULT_PULIP_VOICE).toBe("seori");
		expect(resolvePulipVoiceId(undefined)).toBe(1);
		expect(resolvePulipVoiceId("")).toBe(1);
		expect(resolvePulipVoiceId("pulip")).toBe(0);
		expect(resolvePulipVoiceId("0")).toBe(0);
		expect(resolvePulipVoiceId(0)).toBe(0);
		expect(resolvePulipVoiceId("seori")).toBe(1);
		expect(resolvePulipVoiceId("1")).toBe(1);
		expect(resolvePulipVoiceId("baram")).toBe(2);
		expect(resolvePulipVoiceId("2")).toBe(2);
		expect(resolvePulipVoiceId("unknown-voice")).toBe(1);
	});

	it("measures centered PCM RMS level accurately and emits duration/readSpeechLevel/onDurationChange", async () => {
		const silent = new Float32Array(2400);
		const loud = new Float32Array(2400).fill(0.25);
		const chunks = [
			{ startAt: 0, duration: 0.1, pcm: silent, sampleRate: PULIP_SAMPLE_RATE },
			{ startAt: 0.1, duration: 0.1, pcm: loud, sampleRate: PULIP_SAMPLE_RATE },
		];
		expect(measureScheduledPcmSpeechLevel(chunks, -0.05)).toBe(0);
		expect(measureScheduledPcmSpeechLevel(chunks, 0.05)).toBe(0);
		expect(measureScheduledPcmSpeechLevel(chunks, 0.15)).toBeGreaterThan(0.5);
		expect(measureScheduledPcmSpeechLevel(chunks, 0.25)).toBe(0);

		const mockAudio = createMockAudioContext();
		const { worker, posted } = createMockWorker();
		const engine = new PulipTtsEngine({
			createWorker: () => worker,
			createAudioContext: () => mockAudio.ctx,
		});

		const onStart = vi.fn();
		const onDurationChange = vi.fn();
		const speakPromise = engine.speak({
			text: "첫 번째 문장입니다. 두 번째 문장입니다.",
			onPlaybackStart: onStart,
			onDurationChange,
		});

		const req = posted[0] as { id: number; voice: number };
		expect(req.voice).toBe(1); // default seori

		worker.emitMessage({
			type: "chunk",
			id: req.id,
			index: 0,
			last: false,
			sampleRate: PULIP_SAMPLE_RATE,
			pcm: new Float32Array(PULIP_SAMPLE_RATE).fill(0.2),
		});

		expect(onStart).toHaveBeenCalledTimes(1);
		const playback = onStart.mock.calls[0]![0];
		expect(playback.duration?.()).toBeCloseTo(1.0, 2);
		mockAudio.ctx.currentTime = 0.5;
		expect(playback.readSpeechLevel?.()).toBeGreaterThan(0.3);

		worker.emitMessage({
			type: "chunk",
			id: req.id,
			index: 1,
			last: true,
			sampleRate: PULIP_SAMPLE_RATE,
			pcm: new Float32Array(PULIP_SAMPLE_RATE / 2).fill(0.2),
		});

		expect(onDurationChange).toHaveBeenCalledTimes(1);
		expect(onDurationChange.mock.calls[0]![0]).toBeCloseTo(1.5, 2);
		expect(playback.duration?.()).toBeCloseTo(1.5, 2);

		for (const src of mockAudio.sources) src.onended?.();
		await expect(speakPromise).resolves.toEqual({ played: true });
	});

	it("throws typed PulipFallbackError when gzip bytes arrive without DecompressionStream", async () => {
		const gzipped = new Uint8Array([0x1f, 0x8b, 0x08, 0x00, 0x01, 0x02]);
		await expect(decompressGzipModelBytes(gzipped, null)).rejects.toThrow(
			PulipFallbackError,
		);
		await expect(
			decompressGzipModelBytes(gzipped, null),
		).rejects.toMatchObject({
			code: "decompression-unsupported",
		});

		// Already-decompressed bytes pass through untouched even without DecompressionStream
		const plain = new Uint8Array([0x08, 0x07, 0x12, 0x04]);
		const out = await decompressGzipModelBytes(plain, null);
		expect(out).toBe(plain);
	});

	it("constructs AudioContext with default device sample rate (no { sampleRate: 24000 }) and feeds 24kHz PCM via createBuffer", async () => {
		const ctorArgs: unknown[][] = [];
		const mockAudio = createMockAudioContext();
		class SpyAudioContext {
			constructor(...args: unknown[]) {
				ctorArgs.push(args);
				return mockAudio.ctx as unknown as SpyAudioContext;
			}
		}
		vi.stubGlobal("AudioContext", SpyAudioContext);
		vi.stubGlobal("Worker", class FakeWorker {});

		const { worker, posted } = createMockWorker();
		const engine = new PulipTtsEngine({
			createWorker: () => worker,
		});

		const onStart = vi.fn();
		const speakPromise = engine.speak({
			text: "안녕하세요",
			voice: "seori",
			onPlaybackStart: onStart,
		});

		// Constructor must be called with NO options (never forcing sampleRate: 24000)
		expect(ctorArgs).toHaveLength(1);
		expect(ctorArgs[0]).toEqual([]);
		expect(mockAudio.resume).toHaveBeenCalledTimes(1);

		const req = posted[0] as { type: string; id: number; voice: number };
		expect(req.type).toBe("speak");
		expect(req.voice).toBe(1);

		// Emit a 24kHz PCM chunk
		const pcm = new Float32Array([0.1, -0.2, 0.3, -0.1]);
		worker.emitMessage({
			type: "chunk",
			id: req.id,
			index: 0,
			last: true,
			sampleRate: PULIP_SAMPLE_RATE,
			pcm,
		});

		expect(mockAudio.createBufferCalls).toEqual([
			[1, pcm.length, PULIP_SAMPLE_RATE],
		]);
		expect(onStart).toHaveBeenCalledTimes(1);
		expect(mockAudio.sources).toHaveLength(1);

		mockAudio.sources[0].triggerEnd();
		await expect(speakPromise).resolves.toEqual({ played: true });
		engine.dispose();
	});

	it("drops stale chunks after cancel()", async () => {
		const mockAudio = createMockAudioContext();
		const { worker, posted } = createMockWorker();
		const engine = new PulipTtsEngine({
			createWorker: () => worker,
			createAudioContext: () => mockAudio.ctx,
		});

		const first = engine.speak({ text: "첫 번째 문장" });
		const firstId = (posted[0] as { id: number }).id;

		engine.cancel();
		await expect(first).resolves.toMatchObject({ cancelled: true });

		// Late chunk for cancelled request must be ignored
		worker.emitMessage({
			type: "chunk",
			id: firstId,
			index: 0,
			last: true,
			sampleRate: PULIP_SAMPLE_RATE,
			pcm: new Float32Array([0.2, 0.2]),
		});
		expect(mockAudio.createBufferCalls).toHaveLength(0);
		engine.dispose();
	});

	it("routes Korean browser TTS through PulipTTS in sentence-pipeline and falls back to speechSynthesis on error", async () => {
		const mockAudio = createMockAudioContext();
		vi.stubGlobal("AudioContext", function FakeAudioContext() {
			return mockAudio.ctx;
		});
		vi.stubGlobal("Worker", class FakeWorker {});
		const speakSpy = vi.fn((utter: MockSpeechSynthesisUtterance) => {
			utter.onstart?.();
			utter.onend?.();
		});
		vi.stubGlobal("speechSynthesis", {
			speak: speakSpy,
			cancel: vi.fn(),
			getVoices: () => [],
		});

		const { worker, posted } = createMockWorker();
		const workerFactory = vi.fn(() => worker);
		setPulipEngineForTest(
			new PulipTtsEngine({
				createWorker: workerFactory,
				createAudioContext: () => mockAudio.ctx,
			}),
		);

		const settled = vi.fn();
		const pipeline = createSentenceTtsPipeline(makePipelineDeps());

		// 1) Korean browser TTS uses PulipTTS (not speechSynthesis)
		pipeline.sendSentence("안녕하세요.", { onSentenceSettled: settled });
		expect(workerFactory).toHaveBeenCalledTimes(1);
		expect(speakSpy).not.toHaveBeenCalled();

		const req1 = posted[0] as { id: number };
		worker.emitMessage({
			type: "chunk",
			id: req1.id,
			index: 0,
			last: true,
			sampleRate: PULIP_SAMPLE_RATE,
			pcm: new Float32Array([0.1, 0.2]),
		});
		mockAudio.sources[0].triggerEnd();
		await Promise.resolve();
		await Promise.resolve();
		expect(settled).toHaveBeenCalledWith("played");

		// 2) Worker download/synthesis error falls back cleanly to window.speechSynthesis
		const settledFallback = vi.fn();
		pipeline.sendSentence("두 번째 문장입니다.", {
			onSentenceSettled: settledFallback,
		});
		const req2 = posted[1] as { id: number };
		worker.emitMessage({
			type: "error",
			id: req2.id,
			code: "DOWNLOAD_FAILED",
			message: "HTTP 503",
		});

		await vi.waitFor(() => {
			expect(speakSpy).toHaveBeenCalledTimes(1);
		});
		expect(settledFallback).toHaveBeenCalledWith("played");
	});

	it("uses speechSynthesis with 0 PulipTTS worker/model fetches for non-Korean locales (en / ja)", async () => {
		const mockAudio = createMockAudioContext();
		vi.stubGlobal("AudioContext", function FakeAudioContext() {
			return mockAudio.ctx;
		});
		vi.stubGlobal("Worker", class FakeWorker {});
		const speakSpy = vi.fn((utter: MockSpeechSynthesisUtterance) => {
			utter.onstart?.();
			utter.onend?.();
		});
		vi.stubGlobal("speechSynthesis", {
			speak: speakSpy,
			cancel: vi.fn(),
			getVoices: () => [],
		});

		const workerFactory = vi.fn(() => createMockWorker().worker);
		setPulipEngineForTest(
			new PulipTtsEngine({
				createWorker: workerFactory,
				createAudioContext: () => mockAudio.ctx,
			}),
		);

		const pipeline = createSentenceTtsPipeline(makePipelineDeps());

		await setLocale("en");
		pipeline.sendSentence("Hello from English locale.");
		await setLocale("ja");
		pipeline.sendSentence("こんにちは。");

		expect(workerFactory).not.toHaveBeenCalled();
		expect(speakSpy).toHaveBeenCalledTimes(2);
	});

	it("causes 0 PulipTTS worker/model fetches for cloud (nextain) and bridge (naia-local-bridge) providers", async () => {
		const mockAudio = createMockAudioContext();
		vi.stubGlobal("AudioContext", function FakeAudioContext() {
			return mockAudio.ctx;
		});
		vi.stubGlobal("Worker", class FakeWorker {});
		const workerFactory = vi.fn(() => createMockWorker().worker);
		setPulipEngineForTest(
			new PulipTtsEngine({
				createWorker: workerFactory,
				createAudioContext: () => mockAudio.ctx,
			}),
		);
		vi.mocked(synthesizeTts).mockResolvedValue({
			audioBase64: "SUQzBAAAAAA=",
		});

		for (const provider of ["nextain", "naia-local-bridge"] as const) {
			const pipeline = createSentenceTtsPipeline(
				makePipelineDeps({
					getVoiceConfig: () => ({
						ttsProvider: provider,
						naiaKey: "test-key",
						gatewayUrl: "https://api.naia.land",
					}),
				}),
			);
			pipeline.sendSentence("클라우드 및 브릿지 음성 테스트입니다.");
		}

		await Promise.resolve();
		expect(workerFactory).not.toHaveBeenCalled();
		expect(synthesizeTts).toHaveBeenCalledTimes(2);
	});

	it("ships zero PulipTTS character art files and includes complete Apache-2.0 THIRD_PARTY_NOTICES.md", () => {
		const shellRoot = resolve(__dirname, "../../../..");
		const pulipDir = resolve(shellRoot, "public/tts/pulip");
		expect(existsSync(pulipDir)).toBe(true);

		const files = readdirSync(pulipDir, { recursive: true }).map(String);
		expect(files).toContain("model.int8.onnx.gz");
		expect(files).toContain("korean-g2p.js");
		expect(files).toContain("pulip-worker.js");

		// Strict CHARACTER_ART.md compliance: zero .webp, og.png, or media/ art assets
		const forbidden = files.filter(
			(f) =>
				f.toLowerCase().endsWith(".webp") ||
				f.toLowerCase().endsWith("og.png") ||
				f.toLowerCase().includes("media/"),
		);
		expect(forbidden).toEqual([]);

		const noticesPath = resolve(shellRoot, "THIRD_PARTY_NOTICES.md");
		expect(existsSync(noticesPath)).toBe(true);
		const notices = readFileSync(noticesPath, "utf8");
		expect(notices).toContain("Apache License");
		expect(notices).toContain("Version 2.0, January 2004");
		expect(notices).toContain("https://github.com/heavyrain39/PulipTTS");
		expect(notices).toContain("https://github.com/n4ze3m/tiny-voca");
		expect(notices).toContain("https://github.com/QwenLM/Qwen3-TTS");
		expect(notices).toContain("ONNX Runtime Web");
		expect(notices).toContain("NOT");
		expect(notices).toContain("impersonation");
	});

	it("falls back promptly instead of hanging when AudioContext stays suspended (never-resolving resume)", async () => {
		const mockAudio = createMockAudioContext({
			initialState: "suspended",
			resumeImpl: () => new Promise<void>(() => {}),
		});
		vi.stubGlobal("AudioContext", function FakeAudioContext() {
			return mockAudio.ctx;
		});
		vi.stubGlobal("Worker", class FakeWorker {});
		const speakSpy = vi.fn((utter: MockSpeechSynthesisUtterance) => {
			utter.onstart?.();
			utter.onend?.();
		});
		vi.stubGlobal("speechSynthesis", {
			speak: speakSpy,
			cancel: vi.fn(),
			getVoices: () => [],
		});

		const { worker, posted } = createMockWorker();
		const engine = new PulipTtsEngine({
			createWorker: () => worker,
			createAudioContext: () => mockAudio.ctx,
			audioResumeTimeoutMs: 40,
		});
		setPulipEngineForTest(engine);

		const settled = vi.fn();
		const pipeline = createSentenceTtsPipeline(makePipelineDeps());
		pipeline.sendSentence("잠긴 오디오 컨텍스트 테스트입니다.", {
			onSentenceSettled: settled,
		});

		const req = posted[0] as { id: number };
		worker.emitMessage({
			type: "chunk",
			id: req.id,
			index: 0,
			last: true,
			sampleRate: PULIP_SAMPLE_RATE,
			pcm: new Float32Array([0.1, -0.1, 0.2]),
		});

		await vi.waitFor(
			() => {
				expect(speakSpy).toHaveBeenCalledTimes(1);
			},
			{ timeout: 1000 },
		);
		expect(settled).toHaveBeenCalledWith("played");
		// Never started a broken suspended Web Audio source node
		expect(mockAudio.sources).toHaveLength(0);
		// Worker received a clean cancel message
		expect(
			posted.some((m) => (m as { type?: string }).type === "cancel"),
		).toBe(true);
	});

	it("falls back immediately when AudioContext resume() resolves while still suspended or rejects", async () => {
		// Case 1: resume() resolves without leaving suspended state
		const stuckAudio = createMockAudioContext({
			initialState: "suspended",
			resumeImpl: () => Promise.resolve(),
		});
		const worker1 = createMockWorker();
		const engine1 = new PulipTtsEngine({
			createWorker: () => worker1.worker,
			createAudioContext: () => stuckAudio.ctx,
			audioResumeTimeoutMs: 50,
		});
		const onStart1 = vi.fn();
		const p1 = engine1.speak({ text: "테스트 하나", onPlaybackStart: onStart1 });
		const req1 = worker1.posted[0] as { id: number };
		worker1.worker.emitMessage({
			type: "chunk",
			id: req1.id,
			index: 0,
			last: true,
			sampleRate: PULIP_SAMPLE_RATE,
			pcm: new Float32Array([0.1, 0.2]),
		});
		await expect(p1).rejects.toMatchObject({ code: "audio-context-error" });
		expect(onStart1).not.toHaveBeenCalled();
		expect(stuckAudio.sources).toHaveLength(0);
		engine1.dispose();

		// Case 2: resume() rejects (autoplay policy NotAllowedError)
		const rejectedAudio = createMockAudioContext({
			initialState: "suspended",
			resumeImpl: () => Promise.reject(new Error("NotAllowedError")),
		});
		const worker2 = createMockWorker();
		const engine2 = new PulipTtsEngine({
			createWorker: () => worker2.worker,
			createAudioContext: () => rejectedAudio.ctx,
			audioResumeTimeoutMs: 50,
		});
		const p2 = engine2.speak({ text: "테스트 둘" });
		const req2 = worker2.posted[0] as { id: number };
		worker2.worker.emitMessage({
			type: "chunk",
			id: req2.id,
			index: 0,
			last: true,
			sampleRate: PULIP_SAMPLE_RATE,
			pcm: new Float32Array([0.1, 0.2]),
		});
		await expect(p2).rejects.toMatchObject({ code: "audio-context-error" });
		expect(rejectedAudio.sources).toHaveLength(0);
		engine2.dispose();
	});

	it("latches permanent init failures (decompression-unsupported & HTTP 404) so 2nd utterance falls back with 0 retries", async () => {
		const speakSpy = vi.fn((utter: MockSpeechSynthesisUtterance) => {
			utter.onstart?.();
			utter.onend?.();
		});
		vi.stubGlobal("speechSynthesis", {
			speak: speakSpy,
			cancel: vi.fn(),
			getVoices: () => [],
		});
		vi.stubGlobal("Worker", class FakeWorker {});

		for (const failure of [
			{
				code: "DECOMPRESSION_UNSUPPORTED",
				message: "DecompressionStream('gzip') is not supported",
				expectedCode: "decompression-unsupported",
			},
			{
				code: "DOWNLOAD_FAILED",
				message: "HTTP 404",
				expectedCode: "download-failed",
			},
		]) {
			speakSpy.mockClear();
			const mockAudio = createMockAudioContext();
			vi.stubGlobal("AudioContext", function FakeAudioContext() {
				return mockAudio.ctx;
			});

			const createdWorkers: ReturnType<typeof createMockWorker>[] = [];
			const workerFactory = vi.fn(() => {
				const created = createMockWorker();
				createdWorkers.push(created);
				return created.worker;
			});
			const engine = new PulipTtsEngine({
				createWorker: workerFactory,
				createAudioContext: () => mockAudio.ctx,
			});
			setPulipEngineForTest(engine);

			const pipeline = createSentenceTtsPipeline(makePipelineDeps());

			// Utterance 1 fails permanently -> terminates worker & falls back to speechSynthesis
			const settled1 = vi.fn();
			pipeline.sendSentence("첫 번째 한국어 문장입니다.", {
				onSentenceSettled: settled1,
			});
			expect(workerFactory).toHaveBeenCalledTimes(1);
			const req1 = createdWorkers[0].posted[0] as { id: number };
			createdWorkers[0].worker.emitMessage({
				type: "error",
				id: req1.id,
				code: failure.code,
				message: failure.message,
			});

			await vi.waitFor(() => {
				expect(speakSpy).toHaveBeenCalledTimes(1);
			});
			expect(settled1).toHaveBeenCalledWith("played");
			expect(createdWorkers[0].worker.terminated).toBe(true);
			expect(engine.isPermanentlyDisabled()).toBe(true);
			expect(engine.getPermanentFailure()?.code).toBe(failure.expectedCode);

			// Utterance 2 falls back immediately with 0 extra worker creations or postMessage calls
			const settled2 = vi.fn();
			pipeline.sendSentence("두 번째 한국어 문장입니다.", {
				onSentenceSettled: settled2,
			});
			await vi.waitFor(() => {
				expect(speakSpy).toHaveBeenCalledTimes(2);
			});
			expect(settled2).toHaveBeenCalledWith("played");
			expect(workerFactory).toHaveBeenCalledTimes(1);
			expect(createdWorkers[0].posted).toHaveLength(1);

			// Direct engine.speak() also rejects immediately without spawning another worker
			await expect(engine.speak({ text: "세 번째 문장" })).rejects.toMatchObject(
				{ code: failure.expectedCode },
			);
			expect(workerFactory).toHaveBeenCalledTimes(1);

			resetPulipSessionForTest();
		}
	});

	it("terminates the background worker on init timeout and falls back cleanly", async () => {
		const mockAudio = createMockAudioContext();
		vi.stubGlobal("AudioContext", function FakeAudioContext() {
			return mockAudio.ctx;
		});
		vi.stubGlobal("Worker", class FakeWorker {});
		const speakSpy = vi.fn((utter: MockSpeechSynthesisUtterance) => {
			utter.onstart?.();
			utter.onend?.();
		});
		vi.stubGlobal("speechSynthesis", {
			speak: speakSpy,
			cancel: vi.fn(),
			getVoices: () => [],
		});

		const { worker } = createMockWorker();
		const workerFactory = vi.fn(() => worker);
		setPulipEngineForTest(
			new PulipTtsEngine({
				createWorker: workerFactory,
				createAudioContext: () => mockAudio.ctx,
				initTimeoutMs: 40,
			}),
		);

		const settled = vi.fn();
		const pipeline = createSentenceTtsPipeline(makePipelineDeps());
		pipeline.sendSentence("초기화 시간 초과 테스트입니다.", {
			onSentenceSettled: settled,
		});
		expect(workerFactory).toHaveBeenCalledTimes(1);
		expect(worker.terminated).toBe(false);

		await vi.waitFor(
			() => {
				expect(speakSpy).toHaveBeenCalledTimes(1);
			},
			{ timeout: 1000 },
		);
		expect(worker.terminated).toBe(true);
		expect(settled).toHaveBeenCalledWith("played");
	});

	it("latches blocked CDN / WASM init errors and repeated worker init failures for the session", async () => {
		const mockAudio = createMockAudioContext();

		// 1) Blocked jsDelivr CDN / WASM failure latches immediately
		const cdnWorker = createMockWorker();
		const cdnWorkerFactory = vi.fn(() => cdnWorker.worker);
		const cdnEngine = new PulipTtsEngine({
			createWorker: cdnWorkerFactory,
			createAudioContext: () => mockAudio.ctx,
		});
		const pCdn1 = cdnEngine.speak({ text: "차단된 CDN 테스트" });
		const reqCdn1 = cdnWorker.posted[0] as { id: number };
		cdnWorker.worker.emitMessage({
			type: "error",
			id: reqCdn1.id,
			code: "SYNTH_FAILED",
			message:
				"Failed to fetch https://cdn.jsdelivr.net/npm/onnxruntime-web@1.31.1/dist/ort-wasm-simd-threaded.wasm",
		});
		await expect(pCdn1).rejects.toMatchObject({ code: "worker-error" });
		expect(cdnWorker.worker.terminated).toBe(true);
		expect(cdnEngine.isPermanentlyDisabled()).toBe(true);

		await expect(cdnEngine.speak({ text: "두 번째 호출" })).rejects.toMatchObject(
			{ code: "worker-error" },
		);
		expect(cdnWorkerFactory).toHaveBeenCalledTimes(1);
		cdnEngine.dispose();

		// 2) Repeated generic worker init failures latch after maxInitFailures (2)
		const workers: ReturnType<typeof createMockWorker>[] = [];
		const repeatFactory = vi.fn(() => {
			const w = createMockWorker();
			workers.push(w);
			return w.worker;
		});
		const repeatEngine = new PulipTtsEngine({
			createWorker: repeatFactory,
			createAudioContext: () => mockAudio.ctx,
			maxInitFailures: 2,
		});

		const pRep1 = repeatEngine.speak({ text: "첫 번째 실패" });
		workers[0].worker.emitError("unexpected worker crash");
		await expect(pRep1).rejects.toMatchObject({ code: "worker-error" });
		expect(repeatEngine.isPermanentlyDisabled()).toBe(false);

		const pRep2 = repeatEngine.speak({ text: "두 번째 실패" });
		workers[1].worker.emitError("unexpected worker crash");
		await expect(pRep2).rejects.toMatchObject({ code: "worker-error" });
		expect(repeatEngine.isPermanentlyDisabled()).toBe(true);

		// 3rd utterance falls back immediately with 0 extra worker creations
		await expect(
			repeatEngine.speak({ text: "세 번째 호출" }),
		).rejects.toMatchObject({ code: "worker-error" });
		expect(repeatFactory).toHaveBeenCalledTimes(2);
		repeatEngine.dispose();
	});

	it("exposes read-only getPulipStatus / subscribePulipStatus lifecycle without spawning a worker eagerly", async () => {
		resetPulipSessionForTest();
		expect(getPulipStatus()).toEqual({ phase: "idle", progress: 0 });

		const observed: PulipStatus[] = [];
		const unsub = subscribePulipStatus((status) => {
			observed.push({ ...status });
		});

		const mockAudio = createMockAudioContext();
		const { worker, posted } = createMockWorker();
		const workerFactory = vi.fn(() => worker);
		const engine = new PulipTtsEngine({
			createWorker: workerFactory,
			createAudioContext: () => mockAudio.ctx,
		});
		setPulipEngineForTest(engine);

		// Subscribing and reading status must never eagerly spawn a worker
		expect(workerFactory).toHaveBeenCalledTimes(0);
		expect(getPulipStatus()).toEqual({ phase: "idle", progress: 0 });

		const speakPromise = speakWithPulipTts({ text: "진행 상태 테스트" });
		expect(workerFactory).toHaveBeenCalledTimes(1);
		expect(getPulipStatus()).toEqual({ phase: "downloading", progress: 0 });

		worker.emitMessage({ type: "progress", value: 0.45 });
		expect(getPulipStatus()).toEqual({ phase: "downloading", progress: 0.45 });

		worker.emitMessage({ type: "progress", value: 1.5 });
		expect(getPulipStatus()).toEqual({ phase: "downloading", progress: 1 });

		worker.emitMessage({ type: "ready" });
		expect(getPulipStatus()).toEqual({ phase: "ready", progress: 1 });

		const req = posted[0] as { id: number };
		worker.emitMessage({
			type: "chunk",
			id: req.id,
			index: 0,
			last: true,
			sampleRate: PULIP_SAMPLE_RATE,
			pcm: new Float32Array(240),
		});
		mockAudio.sources[0].triggerEnd();
		await expect(speakPromise).resolves.toEqual({ played: true });

		// Worker error transitions status cleanly to fallback
		const pErr = speakWithPulipTts({ text: "오류 폴백 테스트" });
		const req2 = posted[1] as { id: number };
		worker.emitMessage({
			type: "error",
			id: req2.id,
			code: "SYNTH_FAILED",
			message: "boom",
		});
		await expect(pErr).rejects.toMatchObject({ code: "worker-error" });
		expect(getPulipStatus()).toEqual({ phase: "fallback", progress: 0 });

		expect(observed).toEqual([
			{ phase: "downloading", progress: 0 },
			{ phase: "downloading", progress: 0.45 },
			{ phase: "downloading", progress: 1 },
			{ phase: "ready", progress: 1 },
			{ phase: "fallback", progress: 0 },
		]);

		// Unsubscribe stops further callbacks
		const countBeforeUnsub = observed.length;
		unsub();
		resetPulipSessionForTest();
		expect(getPulipStatus()).toEqual({ phase: "idle", progress: 0 });
		expect(observed.length).toBe(countBeforeUnsub);
	});

	it("keeps all 4 PulipTTS UI & status i18n keys in parity across all 14 locale files", () => {
		const localesDir = resolve(__dirname, "../../locales");
		const locales = [
			"ko",
			"en",
			"ja",
			"zh",
			"fr",
			"de",
			"ru",
			"es",
			"ar",
			"hi",
			"bn",
			"pt",
			"id",
			"vi",
		];
		const requiredKeys = [
			"settings.pulipTtsProviderName",
			"settings.pulipBuiltinEmotionHint",
			"settings.pulipTtsAttributionPrefix",
			"settings.pulipTtsStatusDownloading",
			"settings.pulipTtsStatusReady",
			"settings.pulipTtsStatusFallback",
			"settings.customVoiceTitle",
			"settings.customVoiceUpload",
			"settings.customVoiceEmotionBadge",
			"settings.customVoiceSpeakerLabel",
			"settings.customVoiceEmotionNeutral",
			"settings.customVoiceEmotionJoy",
			"settings.customVoiceEmotionAnger",
			"settings.customVoiceEmotionSadness",
			"settings.customVoiceEmotionFear",
			"settings.customVoiceErrorInvalidModel",
		];

		for (const loc of locales) {
			const src = readFileSync(resolve(localesDir, `${loc}.ts`), "utf8");
			for (const key of requiredKeys) {
				expect(src, `${loc}.ts missing ${key}`).toContain(`"${key}"`);
			}
			expect(src, `${loc}.ts missing {percent} placeholder`).toContain(
				"{percent}",
			);
			expect(src, `${loc}.ts missing {index} placeholder`).toContain(
				"{index}",
			);
		}

		const koSrc = readFileSync(resolve(localesDir, "ko.ts"), "utf8");
		expect(koSrc).toContain(
			"한국어 브라우저 음성 (최초 1회 약 10MB·오프라인 동작):",
		);
	});

	it("routes custom:<id> browser voices via PulipTTS regardless of UI locale and inspects schema via worker", async () => {
		expect(
			shouldUsePulipForBrowserTts({
				provider: "browser",
				locale: "en-US",
				text: "Hello custom voice",
				voice: "custom:alpha-emotion-v1:3",
			}),
		).toBe(true);

		const { worker, posted } = createMockWorker();
		const engine = new PulipTtsEngine({
			createWorker: () => worker,
			createAudioContext: () => createMockAudioContext().ctx,
		});

		const validPromise = engine.inspectModelBytes(
			new Uint8Array([0x1f, 0x8b, 0x08, 0x00]),
			{ fileName: "alpha-emotion-v1-int8.onnx.gz" },
		);
		const req1 = posted[0] as { type: string; id: number; bytes: ArrayBuffer };
		expect(req1.type).toBe("inspect");
		expect(req1.bytes).toBeInstanceOf(ArrayBuffer);
		worker.emitMessage({
			type: "inspect-result",
			id: req1.id,
			ok: true,
			supportsEmotion: true,
			voiceCount: 4,
			defaultSpeakerIndex: 3,
		});
		await expect(validPromise).resolves.toMatchObject({
			ok: true,
			supportsEmotion: true,
			voiceCount: 4,
			defaultSpeakerIndex: 3,
		});

		const invalidPromise = engine.inspectModelBytes(new Uint8Array([1, 2, 3]), {
			fileName: "bad.onnx",
		});
		const req2 = posted[1] as { type: string; id: number };
		worker.emitMessage({
			type: "inspect-result",
			id: req2.id,
			ok: false,
			error: "Missing required ONNX inputs",
		});
		await expect(invalidPromise).resolves.toMatchObject({ ok: false });
		expect(engine.isPermanentlyDisabled()).toBe(false);
	});

	it("hardens pulip-worker.js against mid-load invalidate-custom race and >45 MiB gzip bombs", async () => {
		const workerPath = resolve(
			__dirname,
			"../../../../public/tts/pulip/pulip-worker.js",
		);
		const rawSrc = readFileSync(workerPath, "utf8");
		// Strip top-level ES module imports (single- and multi-line) and bind import.meta.url for direct unit execution
		const executableSrc = rawSrc
			.replace(/^\s*import[\s\S]*?;\s*$/gm, "")
			.replaceAll("import.meta.url", '"https://naia.local/tts/pulip/pulip-worker.js"');

		const createWorkerHarness = (
			createImpl: (bytes: Uint8Array) => Promise<unknown>,
		) => {
			const posted: Array<Record<string, unknown>> = [];
			const workerSelf: Record<string, unknown> = {
				PulipG2P: {
					phonemize: () => ({ ids: [0, 1, 0], stress: [0, 0, 0] }),
				},
				onmessage: null,
			};
			const ortMock = {
				env: { wasm: { numThreads: 1, wasmPaths: {} } },
				Tensor: class MockTensor {
					constructor(
						public type: string,
						public data: unknown,
						public dims: number[],
					) {}
				},
				InferenceSession: {
					create: vi.fn(createImpl),
				},
			};
			const run = new Function(
				"ort",
				"self",
				"postMessage",
				"Blob",
				"DecompressionStream",
				"parseOnnxVoicePackMetadata",
				"resolveVoicePackAgainstProbedCount",
				executableSrc,
			);
			run(
				ortMock,
				workerSelf,
				(msg: Record<string, unknown>) => posted.push(msg),
				NodeBlob,
				NodeDecompressionStream,
				() => null,
				(_pack: unknown, count: number) => ({
					voiceCount: count,
					defaultSpeakerIndex: 0,
				}),
			);
			const dispatch = (data: Record<string, unknown>) => {
				(
					workerSelf.onmessage as (ev: { data: Record<string, unknown> }) => void
				)({ data });
			};
			return { posted, ortMock, dispatch };
		};

		// 1) Mid-load invalidate-custom race: delete arrives while InferenceSession.create is still pending
		let resolveFirstCreate!: (sess: unknown) => void;
		let notifyCreateStarted!: () => void;
		const createStartedPromise = new Promise<void>((r) => {
			notifyCreateStarted = r;
		});

		const firstRelease = vi.fn().mockResolvedValue(undefined);
		const secondRelease = vi.fn().mockResolvedValue(undefined);
		const validSchema = {
			inputNames: [
				"tokens",
				"stress",
				"voice",
				"speed",
				"pitch_shift",
				"pitch_range",
				"emotion",
			],
			outputNames: ["audio"],
			run: vi.fn().mockResolvedValue({ audio: { data: new Float32Array(16) } }),
		};

		let callIdx = 0;
		const raceHarness = createWorkerHarness(async () => {
			callIdx++;
			if (callIdx === 1) {
				notifyCreateStarted();
				return new Promise((resolveCreate) => {
					resolveFirstCreate = resolveCreate;
				});
			}
			return { ...validSchema, release: secondRelease };
		});

		// Kick off load-custom (activeModelKey is still null while create() is pending)
		raceHarness.dispatch({
			type: "load-custom",
			id: 101,
			modelKey: "custom:alpha-deleted",
			modelBytes: new Uint8Array([0x08, 0x07, 0x12, 0x04]),
		});
		await createStartedPromise;

		// Delete/invalidate while mid-load!
		raceHarness.dispatch({
			type: "invalidate-custom",
			modelKey: "custom:alpha-deleted",
		});

		// Now let the in-flight InferenceSession.create resolve
		resolveFirstCreate({ ...validSchema, release: firstRelease });

		await vi.waitFor(() => {
			expect(
				raceHarness.posted.some(
					(m) => m.type === "error" && m.code === "CUSTOM_MODEL_INVALIDATED",
				),
			).toBe(true);
		});
		expect(firstRelease).toHaveBeenCalledTimes(1);
		expect(
			raceHarness.posted.some(
				(m) => m.type === "ready" && m.modelKey === "custom:alpha-deleted",
			),
		).toBe(false);

		// Re-uploading the same key after invalidation must succeed cleanly
		raceHarness.dispatch({
			type: "load-custom",
			id: 102,
			modelKey: "custom:alpha-deleted",
			modelBytes: new Uint8Array([0x08, 0x07, 0x12, 0x04]),
		});
		await vi.waitFor(() => {
			expect(
				raceHarness.posted.some(
					(m) => m.type === "ready" && m.modelKey === "custom:alpha-deleted",
				),
			).toBe(true);
		});
		expect(secondRelease).not.toHaveBeenCalled();

		// 2) Gzip bomb (>45 MiB decompressed from tiny ~45 KB compressed payload) -> MODEL_TOO_LARGE
		const receivedBytes: Uint8Array[] = [];
		const gzipHarness = createWorkerHarness(async (bytes: Uint8Array) => {
			receivedBytes.push(bytes);
			return { ...validSchema, release: vi.fn().mockResolvedValue(undefined) };
		});

		const gzipBomb = new Uint8Array(gzipSync(Buffer.alloc(46 * 1024 * 1024)));
		expect(gzipBomb.byteLength).toBeLessThan(200 * 1024); // tiny compressed bomb

		gzipHarness.dispatch({
			type: "inspect",
			id: 201,
			bytes: gzipBomb,
			fileName: "bomb.onnx.gz",
		});
		await vi.waitFor(() => {
			expect(
				gzipHarness.posted.some(
					(m) => m.type === "inspect-result" && m.id === 201,
				),
			).toBe(true);
		});
		expect(gzipHarness.posted.find((m) => m.id === 201)).toMatchObject({
			type: "inspect-result",
			ok: false,
			code: "MODEL_TOO_LARGE",
		});
		expect(gzipHarness.ortMock.InferenceSession.create).not.toHaveBeenCalled();

		gzipHarness.dispatch({
			type: "load-custom",
			id: 202,
			modelKey: "custom:bomb",
			modelBytes: gzipBomb,
		});
		await vi.waitFor(() => {
			expect(
				gzipHarness.posted.some((m) => m.type === "error" && m.id === 202),
			).toBe(true);
		});
		expect(gzipHarness.posted.find((m) => m.id === 202)).toMatchObject({
			type: "error",
			code: "MODEL_TOO_LARGE",
		});
		expect(gzipHarness.ortMock.InferenceSession.create).not.toHaveBeenCalled();

		// 3) Valid small gzipped payload still decompresses cleanly through streaming reader
		const smallPlain = new Uint8Array([0x08, 0x07, 0x12, 0x04, 0x42, 0x99]);
		const smallGzip = new Uint8Array(gzipSync(Buffer.from(smallPlain)));
		gzipHarness.dispatch({
			type: "load-custom",
			id: 203,
			modelKey: "custom:valid-small",
			modelBytes: smallGzip,
		});
		await vi.waitFor(() => {
			expect(
				gzipHarness.posted.some(
					(m) => m.type === "ready" && m.modelKey === "custom:valid-small",
				),
			).toBe(true);
		});
		expect(gzipHarness.ortMock.InferenceSession.create).toHaveBeenCalledTimes(1);
		expect(Array.from(receivedBytes[0])).toEqual(Array.from(smallPlain));
	});

	it("resolves pulip-worker.js against /app/ and /visual-agent/ mount base paths", () => {
		const prev = window.location.pathname;
		try {
			window.history.replaceState({}, "", "/");
			expect(resolvePulipWorkerUrl()).toBe("/tts/pulip/pulip-worker.js");
			expect(resolveWebPublicAssetUrl("tts/pulip/pulip-worker.js")).toBe(
				"/tts/pulip/pulip-worker.js",
			);

			for (const route of [
				"/app",
				"/app/",
				"/app/settings",
				"/visual-agent/demo",
			]) {
				window.history.replaceState({}, "", route);
				expect(resolvePulipWorkerUrl(), `route=${route}`).toBe(
					"/app/tts/pulip/pulip-worker.js",
				);
				expect(
					resolveWebPublicAssetUrl("tts/pulip/pulip-worker.js"),
					`relative route=${route}`,
				).toBe("/app/tts/pulip/pulip-worker.js");
				expect(
					resolveWebPublicAssetUrl("/tts/pulip/model.int8.onnx.gz"),
					`model route=${route}`,
				).toBe("/app/tts/pulip/model.int8.onnx.gz");
			}

			expect(resolvePulipWorkerUrl("/custom/")).toBe(
				"/custom/tts/pulip/pulip-worker.js",
			);
			expect(resolvePulipWorkerUrl("/")).toBe("/tts/pulip/pulip-worker.js");
		} finally {
			window.history.replaceState({}, "", prev || "/");
		}
	});

	it("syncs PULIP_CACHE_NAME ('naia-pulip-tts-v2') with sw.js PRESERVED_CACHES and propagates builtinSupportsEmotion on ready", async () => {
		expect(PULIP_CACHE_NAME).toBe("naia-pulip-tts-v2");

		const swSrc = readFileSync(
			resolve(__dirname, "../../../../public/sw.js"),
			"utf8",
		);
		expect(swSrc).toContain('PRESERVED_CACHES = new Set(["naia-pulip-tts-v2"])');
		expect(swSrc).not.toContain("naia-pulip-tts-v1");

		const mockAudio = createMockAudioContext();
		const { worker, posted } = createMockWorker();
		const engine = new PulipTtsEngine({
			createWorker: () => worker,
			createAudioContext: () => mockAudio.ctx,
		});
		setPulipEngineForTest(engine);

		expect(engine.getBuiltinSupportsEmotion()).toBe(false);
		expect(getPulipStatus().builtinSupportsEmotion).toBeUndefined();

		const p = speakWithPulipTts({ text: "감정 지원 프로브" });
		worker.emitMessage({
			type: "ready",
			modelKey: "builtin",
			supportsEmotion: true,
		});
		expect(engine.getBuiltinSupportsEmotion()).toBe(true);
		expect(getPulipStatus()).toEqual({
			phase: "ready",
			progress: 1,
			builtinSupportsEmotion: true,
		});

		// Custom model ready without emotion must NOT clobber builtinSupportsEmotion
		worker.emitMessage({
			type: "ready",
			modelKey: "custom:other",
			supportsEmotion: false,
		});
		expect(engine.getBuiltinSupportsEmotion()).toBe(true);
		expect(getPulipStatus().builtinSupportsEmotion).toBe(true);

		const req = posted[0] as { id: number };
		worker.emitMessage({
			type: "chunk",
			id: req.id,
			index: 0,
			last: true,
			sampleRate: PULIP_SAMPLE_RATE,
			pcm: new Float32Array(240),
		});
		mockAudio.sources[0].triggerEnd();
		await expect(p).resolves.toEqual({ played: true });
	});

	it("evicts naia-pulip-tts-v1, revalidates naia-pulip-tts-v2 via HEAD headers, falls back offline, and sends [0,0,0,0] emotion default in pulip-worker.js", async () => {
		const workerPath = resolve(
			__dirname,
			"../../../../public/tts/pulip/pulip-worker.js",
		);
		const rawSrc = readFileSync(workerPath, "utf8");
		const executableSrc = rawSrc
			.replace(/^\s*import[\s\S]*?;\s*$/gm, "")
			.replaceAll(
				"import.meta.url",
				'"https://naia.local/tts/pulip/pulip-worker.js"',
			);

		// In-memory CacheStorage mock pre-seeded with stale v1 bucket
		const buckets = new Map<string, Map<string, Response>>();
		buckets.set(
			"naia-pulip-tts-v1",
			new Map([["https://naia.local/tts/pulip/model.int8.onnx.gz", new Response(new Uint8Array([9, 9]))]]),
		);
		const deletedBuckets: string[] = [];
		const mockCaches = {
			keys: vi.fn(async () => Array.from(buckets.keys())),
			delete: vi.fn(async (name: string) => {
				deletedBuckets.push(name);
				return buckets.delete(name);
			}),
			open: vi.fn(async (name: string) => {
				if (!buckets.has(name)) buckets.set(name, new Map());
				const store = buckets.get(name)!;
				return {
					match: async (url: string) => {
						const found = store.get(url);
						return found ? found.clone() : undefined;
					},
					put: async (url: string, resp: Response) => {
						store.set(url, resp.clone());
					},
				};
			}),
		};

		let serverVersion = 1;
		let offlineHead = false;
		const fetchCalls: Array<{ method: string; url: string }> = [];
		const payloadV1 = new Uint8Array([0x08, 0x07, 0x01, 0x01]);
		const payloadV2 = new Uint8Array([0x08, 0x07, 0x02, 0x02, 0x02]);
		const mockFetch = vi.fn(async (url: string, init?: RequestInit) => {
			const method = (init?.method ?? "GET").toUpperCase();
			fetchCalls.push({ method, url });
			const bytes = serverVersion === 1 ? payloadV1 : payloadV2;
			const headers = new Headers({
				etag: `"v${serverVersion}"`,
				"content-length": String(bytes.byteLength),
				"last-modified":
					serverVersion === 1
						? "Sat, 26 Dec 2026 00:00:00 GMT"
						: "Sun, 27 Dec 2026 00:00:00 GMT",
			});
			if (method === "HEAD") {
				if (offlineHead) {
					throw new TypeError("NetworkError: offline");
				}
				return new Response(null, { status: 200, headers });
			}
			return new Response(bytes.slice(), { status: 200, headers });
		});

		const runFeeds: Array<Record<string, { data: unknown; dims: number[] }>> = [];
		const createdModelBytes: Uint8Array[] = [];

		const spawnWorker = () => {
			const posted: Array<Record<string, unknown>> = [];
			const workerSelf: Record<string, unknown> = {
				PulipG2P: {
					phonemize: () => ({ ids: [0, 1, 2, 0], stress: [0, 0, 0, 0] }),
				},
				onmessage: null,
			};
			const ortMock = {
				env: { wasm: { numThreads: 1, wasmPaths: {} } },
				Tensor: class MockTensor {
					constructor(
						public type: string,
						public data: unknown,
						public dims: number[],
					) {}
				},
				InferenceSession: {
					create: vi.fn(async (bytes: Uint8Array) => {
						createdModelBytes.push(bytes);
						return {
							inputNames: [
								"tokens",
								"stress",
								"voice",
								"speed",
								"pitch_shift",
								"pitch_range",
								"emotion",
							],
							outputNames: ["audio"],
							run: vi.fn(
								async (
									feeds: Record<string, { data: unknown; dims: number[] }>,
								) => {
									runFeeds.push(feeds);
									return { audio: { data: new Float32Array(240).fill(0.1) } };
								},
							),
							release: vi.fn().mockResolvedValue(undefined),
						};
					}),
				},
			};
			const run = new Function(
				"ort",
				"self",
				"postMessage",
				"Blob",
				"DecompressionStream",
				"caches",
				"fetch",
				"Response",
				"Headers",
				"parseOnnxVoicePackMetadata",
				"resolveVoicePackAgainstProbedCount",
				executableSrc,
			);
			run(
				ortMock,
				workerSelf,
				(msg: Record<string, unknown>) => posted.push(msg),
				NodeBlob,
				NodeDecompressionStream,
				mockCaches,
				mockFetch,
				Response,
				Headers,
				() => null,
				(_pack: unknown, count: number) => ({
					voiceCount: count,
					defaultSpeakerIndex: 0,
				}),
			);
			const dispatch = (data: Record<string, unknown>) => {
				(
					workerSelf.onmessage as (ev: { data: Record<string, unknown> }) => void
				)({ data });
			};
			return { posted, dispatch };
		};

		// 1) Initial load: evicts v1, downloads v1 payload into v2 with preserved headers, reports supportsEmotion: true, and sends [0,0,0,0] when emotion omitted
		const w1 = spawnWorker();
		w1.dispatch({
			type: "speak",
			id: 1,
			sentences: ["안녕"],
			voice: 2,
			emotion: null,
		});
		await vi.waitFor(() => {
			expect(w1.posted.some((m) => m.type === "chunk" && m.id === 1)).toBe(true);
		});
		expect(deletedBuckets).toContain("naia-pulip-tts-v1");
		expect(buckets.has("naia-pulip-tts-v1")).toBe(false);
		expect(buckets.has("naia-pulip-tts-v2")).toBe(true);
		const cachedResp = buckets
			.get("naia-pulip-tts-v2")!
			.get("https://naia.local/tts/pulip/model.int8.onnx.gz");
		expect(cachedResp?.headers.get("etag")).toBe('"v1"');
		expect(cachedResp?.headers.get("content-length")).toBe(
			String(payloadV1.byteLength),
		);
		expect(
			w1.posted.find((m) => m.type === "ready" && m.modelKey === "builtin"),
		).toMatchObject({
			type: "ready",
			modelKey: "builtin",
			supportsEmotion: true,
		});
		expect(runFeeds[0]?.emotion?.dims).toEqual([1, 4]);
		expect(Array.from(runFeeds[0]?.emotion?.data as Float32Array)).toEqual([
			0, 0, 0, 0,
		]);

		// 2) Reload with matching HEAD etag -> 0 redundant GET downloads
		fetchCalls.length = 0;
		const w2 = spawnWorker();
		w2.dispatch({ type: "init" });
		await vi.waitFor(() => {
			expect(w2.posted.some((m) => m.type === "ready")).toBe(true);
		});
		expect(fetchCalls.map((c) => c.method)).toEqual(["HEAD"]);
		expect(Array.from(createdModelBytes.at(-1)!)).toEqual(
			Array.from(payloadV1),
		);

		// 3) Offline HEAD failure -> seamlessly serves cached v1 bytes
		fetchCalls.length = 0;
		offlineHead = true;
		const w3 = spawnWorker();
		w3.dispatch({ type: "init" });
		await vi.waitFor(() => {
			expect(w3.posted.some((m) => m.type === "ready")).toBe(true);
		});
		expect(fetchCalls.map((c) => c.method)).toEqual(["HEAD"]);
		expect(Array.from(createdModelBytes.at(-1)!)).toEqual(
			Array.from(payloadV1),
		);

		// 4) Server updates model (ETag changes to "v2") -> HEAD triggers fresh GET and updates cache!
		fetchCalls.length = 0;
		offlineHead = false;
		serverVersion = 2;
		const w4 = spawnWorker();
		w4.dispatch({ type: "init" });
		await vi.waitFor(() => {
			expect(w4.posted.some((m) => m.type === "ready")).toBe(true);
		});
		expect(fetchCalls.map((c) => c.method)).toEqual(["HEAD", "GET"]);
		expect(Array.from(createdModelBytes.at(-1)!)).toEqual(
			Array.from(payloadV2),
		);
		expect(
			buckets
				.get("naia-pulip-tts-v2")!
				.get("https://naia.local/tts/pulip/model.int8.onnx.gz")
				?.headers.get("etag"),
		).toBe('"v2"');
	});

	it("probeCachedBuiltinCapabilities skips worker spawn when naia-pulip-tts-v2 cache is empty", async () => {
		const origCaches = (globalThis as { caches?: unknown }).caches;
		(globalThis as { caches?: unknown }).caches = {
			open: vi.fn(async () => ({
				keys: vi.fn(async () => []),
			})),
		};
		try {
			const workerFactory = vi.fn(() => createMockWorker().worker);
			const engine = new PulipTtsEngine({
				createWorker: workerFactory,
				createAudioContext: () => createMockAudioContext().ctx,
			});

			await expect(engine.probeCachedBuiltinCapabilities()).resolves.toBe(
				false,
			);
			expect(workerFactory).not.toHaveBeenCalled();
			expect(engine.getStatus()).toEqual({ phase: "idle", progress: 0 });
			engine.dispose();
		} finally {
			(globalThis as { caches?: unknown }).caches = origCaches;
		}
	});

	it("probeCachedBuiltinCapabilities posts init and sets builtinSupportsEmotion when model.int8.onnx.gz is cached", async () => {
		const origCaches = (globalThis as { caches?: unknown }).caches;
		(globalThis as { caches?: unknown }).caches = {
			open: vi.fn(async (name: string) => ({
				keys: vi.fn(async () =>
					name === "naia-pulip-tts-v2"
						? [{ url: "https://dev.naia.land/app/tts/pulip/model.int8.onnx.gz" }]
						: [],
				),
			})),
		};
		try {
			const { worker, posted } = createMockWorker();
			const workerFactory = vi.fn(() => worker);
			const engine = new PulipTtsEngine({
				createWorker: workerFactory,
				createAudioContext: () => createMockAudioContext().ctx,
			});

			await engine.probeCachedBuiltinCapabilities();
			// Deduplicated on second call
			await engine.probeCachedBuiltinCapabilities();
			expect(workerFactory).toHaveBeenCalledTimes(1);
			expect(posted).toEqual([{ type: "init" }]);

			worker.emitMessage({
				type: "ready",
				modelKey: "builtin",
				supportsEmotion: true,
			});
			expect(engine.getBuiltinSupportsEmotion()).toBe(true);
			expect(engine.getStatus()).toEqual({
				phase: "ready",
				progress: 1,
				builtinSupportsEmotion: true,
			});
			engine.dispose();
		} finally {
			(globalThis as { caches?: unknown }).caches = origCaches;
		}
	});

	it("pulip-worker treats 200 text/html SPA fallback for model.int8.onnx.gz as a miss and loads ./model.int8.onnx", async () => {
		const workerSrc = readFileSync(
			resolve(__dirname, "../../../../public/tts/pulip/pulip-worker.js"),
			"utf8",
		);
		const executableSrc = workerSrc
			.replace(/^import\s+[\s\S]*?from\s+["'][^"']+["'];?\s*$/gm, "")
			.replace(/^import\s+["'][^"']+["'];?\s*$/gm, "")
			.replaceAll("import.meta.url", '"https://naia.local/tts/pulip/pulip-worker.js"');

		const rawOnnxBytes = new Uint8Array([0x08, 0x07, 0x12, 0x04, 0x6f, 0x6e, 0x6e, 0x78]);
		const fetchedUrls: string[] = [];
		const createdModelBytes: Uint8Array[] = [];

		const mockFetch = vi.fn(async (url: string) => {
			fetchedUrls.push(String(url));
			if (String(url).endsWith("model.int8.onnx.gz")) {
				return new Response("<!doctype html><html><body>SPA</body></html>", {
					status: 200,
					headers: new Headers({ "content-type": "text/html; charset=utf-8" }),
				});
			}
			if (String(url).endsWith("model.int8.onnx")) {
				return new Response(rawOnnxBytes.slice(), {
					status: 200,
					headers: new Headers({
						"content-type": "application/octet-stream",
						"content-length": String(rawOnnxBytes.byteLength),
					}),
				});
			}
			return new Response("Not Found", { status: 404 });
		});

		const posted: Array<Record<string, unknown>> = [];
		const workerSelf: Record<string, unknown> = {
			PulipG2P: {
				phonemize: () => ({ ids: [0, 1, 2, 0], stress: [0, 0, 0, 0] }),
			},
			onmessage: null,
		};
		const ortMock = {
			env: { wasm: { numThreads: 1, wasmPaths: {} } },
			Tensor: class MockTensor {
				constructor(
					public type: string,
					public data: unknown,
					public dims: number[],
				) {}
			},
			InferenceSession: {
				create: vi.fn(async (bytes: Uint8Array) => {
					createdModelBytes.push(bytes);
					return {
						inputNames: [
							"tokens",
							"stress",
							"voice",
							"speed",
							"pitch_shift",
							"pitch_range",
						],
						outputNames: ["audio"],
						run: vi.fn(),
						release: vi.fn().mockResolvedValue(undefined),
					};
				}),
			},
		};
		const run = new Function(
			"ort",
			"self",
			"postMessage",
			"Blob",
			"DecompressionStream",
			"caches",
			"fetch",
			"Response",
			"Headers",
			"parseOnnxVoicePackMetadata",
			"resolveVoicePackAgainstProbedCount",
			executableSrc,
		);
		run(
			ortMock,
			workerSelf,
			(msg: Record<string, unknown>) => posted.push(msg),
			NodeBlob,
			NodeDecompressionStream,
			undefined,
			mockFetch,
			Response,
			Headers,
			() => null,
			(_pack: unknown, count: number) => ({
				voiceCount: count,
				defaultSpeakerIndex: 0,
			}),
		);

		(workerSelf.onmessage as (ev: { data: Record<string, unknown> }) => void)({
			data: { type: "init" },
		});

		await vi.waitFor(() => {
			expect(posted.some((m) => m.type === "ready")).toBe(true);
		});
		expect(fetchedUrls).toEqual([
			"https://naia.local/tts/pulip/model.int8.onnx.gz",
			"https://naia.local/tts/pulip/model.int8.onnx",
		]);
		expect(Array.from(createdModelBytes[0]!)).toEqual(Array.from(rawOnnxBytes));
	});

	it("cancels custom voice speak cleanly when cancel() / cancelPulipTts() fires while readCustomModelFn is pending", async () => {
		const mockAudio = createMockAudioContext({ initialState: "running" });
		const { worker, posted } = createMockWorker();
		const workerFactory = vi.fn(() => worker);

		let resolveModel!: (
			value: {
				meta: {
					id: string;
					name: string;
					fileName: string;
					storagePath: string;
					sizeBytes: number;
					uploadedAt: number;
					supportsEmotion: boolean;
					voiceCount: number;
					defaultSpeakerIndex: number;
				};
				bytes: Uint8Array;
			} | null,
		) => void;
		let rejectModel!: (err: Error) => void;

		const readCustomModel = vi
			.fn()
			.mockImplementationOnce(
				() =>
					new Promise((resolve) => {
						resolveModel = resolve;
					}),
			)
			.mockImplementationOnce(
				() =>
					new Promise((_resolve, reject) => {
						rejectModel = reject;
					}),
			);

		const engine = new PulipTtsEngine({
			createWorker: workerFactory,
			createAudioContext: () => mockAudio.ctx,
			readCustomModel,
		});
		setPulipEngineForTest(engine);

		// Case 1: cancelPulipTts() fires while readCustomModelFn is still pending -> resolves { played: false } with 0 worker synth calls
		const onPlaybackStart = vi.fn();
		const p1 = speakWithPulipTts({
			text: "커스텀 모델 로딩 중 취소 테스트",
			voice: "custom:m1:0",
			onPlaybackStart,
		});

		expect(readCustomModel).toHaveBeenCalledTimes(1);
		cancelPulipTts();

		resolveModel({
			meta: {
				id: "m1",
				name: "Custom Voice",
				fileName: "custom.onnx",
				storagePath: "custom-voices/m1.onnx",
				sizeBytes: 4,
				uploadedAt: Date.now(),
				supportsEmotion: false,
				voiceCount: 1,
				defaultSpeakerIndex: 0,
			},
			bytes: new Uint8Array([1, 2, 3, 4]),
		});

		await expect(p1).resolves.toEqual({ played: false });
		expect(workerFactory).not.toHaveBeenCalled();
		expect(posted).toHaveLength(0);
		expect(onPlaybackStart).not.toHaveBeenCalled();

		// Case 2: cancel() fires while readCustomModelFn rejects -> resolves { played: false } without falling back to built-in PulipTTS
		const p2 = engine.speak({
			text: "커스텀 모델 읽기 실패 전 취소 테스트",
			voice: "custom:m2:0",
			onPlaybackStart,
		});
		expect(readCustomModel).toHaveBeenCalledTimes(2);
		engine.cancel();
		rejectModel(new Error("OPFS read error"));

		await expect(p2).resolves.toEqual({ played: false });
		expect(workerFactory).not.toHaveBeenCalled();
		expect(posted).toHaveLength(0);
		expect(onPlaybackStart).not.toHaveBeenCalled();
	});
});
