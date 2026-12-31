// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AvatarSpeechTiming } from "../../avatar/nva-speech/speech-timing";
import { validateSpeechPlan } from "../../avatar/nva-speech/vendor/speech-plan.js";
import { setLocale } from "../../i18n";
import type { VrmLipSyncSource } from "../../vrm/lip-sync";
import {
	PULIP_SAMPLE_RATE,
	type PulipAudioBufferLike,
	type PulipAudioBufferSourceNodeLike,
	type PulipAudioContextLike,
	PulipTtsEngine,
	type PulipWorkerLike,
	resetPulipSessionForTest,
	setPulipEngineForTest,
} from "../pulip-tts";
import {
	type CascadeSpeechRenderer,
	type OrderedTtsQueue,
	type SentenceTtsPipelineDeps,
	createSentenceTtsPipeline,
} from "../sentence-pipeline";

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
	onstart: ((ev: Event) => void) | null = null;
	onend: ((ev: Event) => void) | null = null;
	onerror: ((ev: Event) => void) | null = null;
	onboundary: ((ev: SpeechSynthesisEvent) => void) | null = null;
	constructor(text: string) {
		this.text = text;
	}
}

function createMockWorker() {
	const posted: unknown[] = [];
	const worker: PulipWorkerLike & { emitMessage: (data: unknown) => void } = {
		onmessage: null,
		onerror: null,
		postMessage: vi.fn((msg: unknown) => {
			posted.push(msg);
		}),
		terminate: vi.fn(),
		emitMessage(data: unknown) {
			this.onmessage?.({ data } as MessageEvent);
		},
	};
	return { worker, posted };
}

function createMockAudioContext() {
	const sources: Array<
		PulipAudioBufferSourceNodeLike & { startedAt?: number }
	> = [];
	const ctx: PulipAudioContextLike = {
		state: "running",
		currentTime: 0,
		destination: {},
		resume: vi.fn(async () => {}),
		createBuffer(_channels: number, length: number, sampleRate: number) {
			const data = new Float32Array(length);
			return {
				duration: length / sampleRate,
				getChannelData: () => data,
			} satisfies PulipAudioBufferLike;
		},
		createBufferSource() {
			const src: PulipAudioBufferSourceNodeLike & { startedAt?: number } = {
				buffer: null,
				onended: null,
				connect: vi.fn(),
				start: vi.fn((when?: number) => {
					src.startedAt = when ?? 0;
				}),
				stop: vi.fn(),
			};
			sources.push(src);
			return src;
		},
	};
	return { ctx, sources };
}

function createMockQueue(): OrderedTtsQueue {
	let seq = 1;
	return {
		reserveSeq: () => seq++,
		enqueueOrdered: vi.fn(),
		skipOrdered: vi.fn(),
	};
}

describe("PulipTTS NVA + VRM lip-sync pipeline", () => {
	let speechSpeakSpy: ReturnType<typeof vi.fn>;

	beforeEach(async () => {
		await setLocale("ko");
		vi.stubGlobal("Worker", class FakeWorker {});
		vi.stubGlobal("AudioContext", class FakeAudioContext {});
		vi.stubGlobal("SpeechSynthesisUtterance", MockSpeechSynthesisUtterance);
		speechSpeakSpy = vi.fn((utter: MockSpeechSynthesisUtterance) => {
			utter.onstart?.(new Event("start"));
			utter.onend?.(new Event("end"));
		});
		Object.defineProperty(window, "speechSynthesis", {
			configurable: true,
			value: {
				speak: speechSpeakSpy,
				cancel: vi.fn(),
				getVoices: () => [],
			},
		});
	});

	afterEach(async () => {
		resetPulipSessionForTest();
		vi.unstubAllGlobals();
		await setLocale("ko");
	});

	it.each([
		{ voice: "baram", expectedSpeaker: 2 },
		{ voice: "seori", expectedSpeaker: 1 },
		{ voice: "pulip", expectedSpeaker: 0 },
		{ voice: "custom:alpha-emotion-v1:3", expectedSpeaker: 3 },
	])(
		"drives NVA playSpeechTiming (valid browser-timed plan) and VRM lip-sync for voice=$voice",
		async ({ voice, expectedSpeaker }) => {
			const { worker, posted } = createMockWorker();
			const mockAudio = createMockAudioContext();
			const engine = new PulipTtsEngine({
				createWorker: () => worker,
				createAudioContext: () => mockAudio.ctx,
				readCustomModel: async (modelId) => ({
					meta: {
						id: modelId,
						displayName: "Alpha",
						fileName: "alpha.onnx.gz",
						sizeBytes: 16,
						supportsEmotion: true,
						voiceCount: 4,
						defaultSpeakerIndex: 3,
						sha256Prefix: "deadbeef0000",
						createdAt: 1,
					},
					bytes: new Uint8Array([1, 2, 3, 4]),
				}),
			});
			setPulipEngineForTest(engine);

			const playSpeechTiming = vi.fn().mockResolvedValue(true);
			const updateSpeechPlan = vi.fn().mockReturnValue(true);
			const setSpeakingVisual = vi.fn();
			const renderer: CascadeSpeechRenderer = {
				hasAuthoredClip: () => false,
				playAuthoredClip: vi.fn().mockResolvedValue(undefined),
				setSpeakingVisual,
				playSpeechTiming,
				updateSpeechPlan,
			};

			const vrmSources: Array<VrmLipSyncSource | null> = [];
			const setSpeaking = vi.fn();
			const queue = createMockQueue();

			const deps: SentenceTtsPipelineDeps = {
				getVoiceConfig: () => ({ ttsProvider: "pulip", voice }),
				getRenderer: () => renderer,
				getVrmLipSyncSink: () => (source) => {
					vrmSources.push(source);
				},
				getQueue: () => queue,
				getScheduler: () => null,
				generateRequestId: () => "req-1",
				reserveReveal: () => vi.fn(),
				beginCascadeJob: () => vi.fn(),
				setOutputStage: vi.fn(),
				getBrowserTurnGeneration: () => 1,
				setSpeaking,
				getLocalRefAudioB64: () => null,
				addCostEntry: vi.fn(),
				notifyLocalVoiceUnavailable: vi.fn().mockResolvedValue(undefined),
				getBrowserSpeechPlanSource: () => null,
			};

			const pipeline = createSentenceTtsPipeline(deps);
			const settled = new Promise<string>((resolve) => {
				pipeline.sendSentence("안녕하세요 반갑습니다.", {
					onSentenceSettled: resolve,
				});
			});

			// Flush microtask for custom model read
			await vi.waitFor(() => {
				expect(posted.length).toBeGreaterThanOrEqual(1);
			});

			const req = posted[0] as { id: number; voice: number };
			expect(req.voice).toBe(expectedSpeaker);

			// Emit 0.8s voiced PCM chunk
			const pcm = new Float32Array(Math.floor(PULIP_SAMPLE_RATE * 0.8)).fill(
				0.22,
			);
			worker.emitMessage({
				type: "chunk",
				id: req.id,
				index: 0,
				last: true,
				sampleRate: PULIP_SAMPLE_RATE,
				pcm,
			});

			expect(playSpeechTiming).toHaveBeenCalledTimes(1);
			const timingArg = playSpeechTiming.mock.calls[0]![0];
			expect(timingArg.plan.quality_mode).toBe("browser-timed");
			expect(validateSpeechPlan(timingArg.plan).ok).toBe(true);
			expect(typeof timingArg.clock).toBe("function");
			expect(setSpeakingVisual).toHaveBeenCalledWith(true);

			// VRM lip-sync sink receives active source with voiced pose during playback
			expect(vrmSources.length).toBeGreaterThanOrEqual(1);
			const activeVrm = vrmSources[0];
			expect(typeof activeVrm).toBe("function");
			let maxWeight = 0;
			for (const t of [0.12, 0.2, 0.28, 0.36, 0.44, 0.52]) {
				mockAudio.ctx.currentTime = t;
				const pose = activeVrm!();
				if (pose && pose.weight > maxWeight) {
					maxWeight = pose.weight;
				}
			}
			expect(maxWeight).toBeGreaterThan(0.05);

			// End playback -> clears VRM sink and speaking visual
			for (const src of mockAudio.sources) {
				(src.onended as (() => void) | null)?.();
			}
			await expect(settled).resolves.toBe("played");
			expect(vrmSources[vrmSources.length - 1]).toBeNull();
			expect(setSpeaking).toHaveBeenLastCalledWith(false);
			expect(setSpeakingVisual).toHaveBeenLastCalledWith(false);
		},
	);

	it("updates NVA speech plan on multi-chunk duration changes and guards against interrupt/stale turns", async () => {
		const { worker, posted } = createMockWorker();
		const mockAudio = createMockAudioContext();
		const engine = new PulipTtsEngine({
			createWorker: () => worker,
			createAudioContext: () => mockAudio.ctx,
		});
		setPulipEngineForTest(engine);

		const playSpeechTiming = vi.fn().mockResolvedValue(true);
		const updateSpeechPlan = vi.fn().mockReturnValue(true);
		const renderer: CascadeSpeechRenderer = {
			hasAuthoredClip: () => false,
			playAuthoredClip: vi.fn().mockResolvedValue(undefined),
			setSpeakingVisual: vi.fn(),
			playSpeechTiming,
			updateSpeechPlan,
		};

		const vrmSources: Array<VrmLipSyncSource | null> = [];
		const pipeline = createSentenceTtsPipeline({
			getVoiceConfig: () => ({ ttsProvider: "pulip", voice: "baram" }),
			getRenderer: () => renderer,
			getVrmLipSyncSink: () => (s) => vrmSources.push(s),
			getQueue: () => createMockQueue(),
			getScheduler: () => null,
			generateRequestId: () => "req-multi",
			reserveReveal: () => vi.fn(),
			beginCascadeJob: () => vi.fn(),
			setOutputStage: vi.fn(),
			getBrowserTurnGeneration: () => 1,
			setSpeaking: vi.fn(),
			getLocalRefAudioB64: () => null,
			addCostEntry: vi.fn(),
			notifyLocalVoiceUnavailable: vi.fn().mockResolvedValue(undefined),
			getBrowserSpeechPlanSource: () => null,
		});

		pipeline.sendSentence("바람 목소리로 길게 이야기합니다.");
		const req = posted[0] as { id: number };

		// Chunk 0 (0.6s)
		worker.emitMessage({
			type: "chunk",
			id: req.id,
			index: 0,
			last: false,
			sampleRate: PULIP_SAMPLE_RATE,
			pcm: new Float32Array(Math.floor(PULIP_SAMPLE_RATE * 0.6)).fill(0.2),
		});
		expect(playSpeechTiming).toHaveBeenCalledTimes(1);
		const firstDurationUs =
			playSpeechTiming.mock.calls[0]![0].plan.audio.duration_us;
		await Promise.resolve();

		// Chunk 1 (+0.7s -> 1.3s total)
		worker.emitMessage({
			type: "chunk",
			id: req.id,
			index: 1,
			last: false,
			sampleRate: PULIP_SAMPLE_RATE,
			pcm: new Float32Array(Math.floor(PULIP_SAMPLE_RATE * 0.7)).fill(0.2),
		});
		expect(updateSpeechPlan).toHaveBeenCalledTimes(1);
		const updatedPlan = updateSpeechPlan.mock.calls[0]![0];
		expect(validateSpeechPlan(updatedPlan).ok).toBe(true);
		expect(updatedPlan.audio.duration_us).toBeGreaterThan(firstDurationUs);

		// Interrupt -> clears VRM sink and blocks any late chunk updates
		pipeline.interrupt();
		await Promise.resolve();
		expect(vrmSources[vrmSources.length - 1]).toBeNull();

		worker.emitMessage({
			type: "chunk",
			id: req.id,
			index: 2,
			last: true,
			sampleRate: PULIP_SAMPLE_RATE,
			pcm: new Float32Array(PULIP_SAMPLE_RATE).fill(0.2),
		});
		expect(updateSpeechPlan).toHaveBeenCalledTimes(1);
	});

	it("keeps OS browser provider cleanly separated onto speechSynthesis without invoking PulipTTS", async () => {
		const { worker, posted } = createMockWorker();
		const mockAudio = createMockAudioContext();
		const engine = new PulipTtsEngine({
			createWorker: () => worker,
			createAudioContext: () => mockAudio.ctx,
		});
		setPulipEngineForTest(engine);

		const pipeline = createSentenceTtsPipeline({
			getVoiceConfig: () => ({ ttsProvider: "browser", voice: "" }),
			getRenderer: () => ({
				hasAuthoredClip: () => false,
				playAuthoredClip: vi.fn().mockResolvedValue(undefined),
				setSpeakingVisual: vi.fn(),
			}),
			getQueue: () => createMockQueue(),
			getScheduler: () => null,
			generateRequestId: () => "req-os",
			reserveReveal: () => vi.fn(),
			beginCascadeJob: () => vi.fn(),
			setOutputStage: vi.fn(),
			getBrowserTurnGeneration: () => 1,
			setSpeaking: vi.fn(),
			getLocalRefAudioB64: () => null,
			addCostEntry: vi.fn(),
			notifyLocalVoiceUnavailable: vi.fn().mockResolvedValue(undefined),
			getBrowserSpeechPlanSource: () => null,
		});

		const settled = new Promise<string>((resolve) => {
			pipeline.sendSentence("브라우저 기본 음성 테스트입니다.", {
				onSentenceSettled: resolve,
			});
		});

		await expect(settled).resolves.toBe("played");
		expect(posted).toHaveLength(0);
		expect(speechSpeakSpy).toHaveBeenCalledTimes(1);
	});

	it("flushes pending onDurationChange once async playSpeechTiming resolves", async () => {
		const { worker, posted } = createMockWorker();
		const mockAudio = createMockAudioContext();
		const engine = new PulipTtsEngine({
			createWorker: () => worker,
			createAudioContext: () => mockAudio.ctx,
		});
		setPulipEngineForTest(engine);

		const deferred: { resolve: ((ok: boolean) => void) | null } = {
			resolve: null,
		};
		const playSpeechTiming = vi.fn(
			(_timing: AvatarSpeechTiming) =>
				new Promise<boolean>((resolve) => {
					deferred.resolve = resolve;
				}),
		);
		const updateSpeechPlan = vi.fn().mockReturnValue(true);
		const renderer: CascadeSpeechRenderer = {
			hasAuthoredClip: () => false,
			playAuthoredClip: vi.fn().mockResolvedValue(undefined),
			setSpeakingVisual: vi.fn(),
			playSpeechTiming,
			updateSpeechPlan,
		};

		const pipeline = createSentenceTtsPipeline({
			getVoiceConfig: () => ({ ttsProvider: "pulip", voice: "baram" }),
			getRenderer: () => renderer,
			getQueue: () => createMockQueue(),
			getScheduler: () => null,
			generateRequestId: () => "req-pending-dur",
			reserveReveal: () => vi.fn(),
			beginCascadeJob: () => vi.fn(),
			setOutputStage: vi.fn(),
			getBrowserTurnGeneration: () => 1,
			setSpeaking: vi.fn(),
			getLocalRefAudioB64: () => null,
			addCostEntry: vi.fn(),
			notifyLocalVoiceUnavailable: vi.fn().mockResolvedValue(undefined),
			getBrowserSpeechPlanSource: () => null,
		});

		pipeline.sendSentence("안녕하세요 반갑습니다.");
		const req = posted[0] as { id: number };

		// Chunk 0 (0.5s) starts playSpeechTiming, which has NOT resolved yet
		worker.emitMessage({
			type: "chunk",
			id: req.id,
			index: 0,
			last: false,
			sampleRate: PULIP_SAMPLE_RATE,
			pcm: new Float32Array(Math.floor(PULIP_SAMPLE_RATE * 0.5)).fill(0.2),
		});
		expect(playSpeechTiming).toHaveBeenCalledTimes(1);
		const firstDurationUs =
			playSpeechTiming.mock.calls[0]![0].plan.audio.duration_us;

		// Chunk 1 (+0.9s -> 1.4s total) arrives BEFORE playSpeechTiming resolves
		worker.emitMessage({
			type: "chunk",
			id: req.id,
			index: 1,
			last: true,
			sampleRate: PULIP_SAMPLE_RATE,
			pcm: new Float32Array(Math.floor(PULIP_SAMPLE_RATE * 0.9)).fill(0.2),
		});
		expect(updateSpeechPlan).toHaveBeenCalledTimes(0);

		// Once playSpeechTiming resolves, pending duration flushes immediately
		deferred.resolve?.(true);
		await vi.waitFor(() => {
			expect(updateSpeechPlan).toHaveBeenCalledTimes(1);
		});
		const flushedPlan = updateSpeechPlan.mock.calls[0]![0];
		expect(validateSpeechPlan(flushedPlan).ok).toBe(true);
		expect(flushedPlan.audio.duration_us).toBeGreaterThan(firstDurationUs);
		expect(flushedPlan.audio.duration_us).toBeGreaterThanOrEqual(1_300_000);
	});

	it("preserves gateway-refined speech plan units across subsequent onDurationChange updates", async () => {
		const { worker, posted } = createMockWorker();
		const mockAudio = createMockAudioContext();
		const engine = new PulipTtsEngine({
			createWorker: () => worker,
			createAudioContext: () => mockAudio.ctx,
		});
		setPulipEngineForTest(engine);

		const originalFetch = globalThis.fetch;
		const fetchMock = vi.fn(async () =>
			new Response(
				JSON.stringify({
					words: [
						{
							word: "바람",
							char_start: 0,
							char_end: 2,
							// Distinctive labiodental unit never emitted by Korean Hangul local G2P
							units: ["labiodental", "vowel-round"],
							weights: [1, 2],
						},
					],
				}),
				{ status: 200, headers: { "Content-Type": "application/json" } },
			),
		);
		vi.stubGlobal("fetch", fetchMock);

		try {
			const playSpeechTiming = vi.fn().mockResolvedValue(true);
			const updateSpeechPlan = vi.fn().mockReturnValue(true);
			const renderer: CascadeSpeechRenderer = {
				hasAuthoredClip: () => false,
				playAuthoredClip: vi.fn().mockResolvedValue(undefined),
				setSpeakingVisual: vi.fn(),
				playSpeechTiming,
				updateSpeechPlan,
			};

			const pipeline = createSentenceTtsPipeline({
				getVoiceConfig: () => ({
					ttsProvider: "pulip",
					voice: "baram",
					gatewayUrl: "https://api-dev.naia.land",
					naiaKey: "gw-test-key",
				}),
				getRenderer: () => renderer,
				getQueue: () => createMockQueue(),
				getScheduler: () => null,
				generateRequestId: () => "req-refined",
				reserveReveal: () => vi.fn(),
				beginCascadeJob: () => vi.fn(),
				setOutputStage: vi.fn(),
				getBrowserTurnGeneration: () => 1,
				setSpeaking: vi.fn(),
				getLocalRefAudioB64: () => null,
				addCostEntry: vi.fn(),
				notifyLocalVoiceUnavailable: vi.fn().mockResolvedValue(undefined),
				getBrowserSpeechPlanSource: () => () => null,
			});

			pipeline.sendSentence("바람");
			const req = posted[0] as { id: number };

			// Chunk 0 (0.6s) triggers playSpeechTiming + gateway refinement
			worker.emitMessage({
				type: "chunk",
				id: req.id,
				index: 0,
				last: false,
				sampleRate: PULIP_SAMPLE_RATE,
				pcm: new Float32Array(Math.floor(PULIP_SAMPLE_RATE * 0.6)).fill(0.2),
			});

			await vi.waitFor(() => {
				expect(updateSpeechPlan).toHaveBeenCalledTimes(1);
			});
			const refinedApplied = updateSpeechPlan.mock.calls[0]![0];
			expect(
				refinedApplied.events.some(
					(e: { unit: string }) => e.unit === "labiodental",
				),
			).toBe(true);

			// Chunk 1 (+1.0s -> 1.6s total) must scale the refined plan, NOT overwrite with raw localWords
			worker.emitMessage({
				type: "chunk",
				id: req.id,
				index: 1,
				last: true,
				sampleRate: PULIP_SAMPLE_RATE,
				pcm: new Float32Array(Math.floor(PULIP_SAMPLE_RATE * 1.0)).fill(0.2),
			});

			expect(updateSpeechPlan).toHaveBeenCalledTimes(2);
			const scaledPlan = updateSpeechPlan.mock.calls[1]![0];
			expect(validateSpeechPlan(scaledPlan).ok).toBe(true);
			expect(scaledPlan.audio.duration_us).toBeGreaterThanOrEqual(1_550_000);
			expect(
				scaledPlan.events.some(
					(e: { unit: string }) => e.unit === "labiodental",
				),
			).toBe(true);
		} finally {
			vi.stubGlobal("fetch", originalFetch);
		}
	});
});
