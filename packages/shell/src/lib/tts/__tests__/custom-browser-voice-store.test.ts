// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	clearLocalBridgeToken,
	saveLocalBridgeConfig,
	setLocalBridgeToken,
} from "../../web-runtime/local-bridge-client";
import { setWebAssetsModeForTests } from "../../web-runtime/web-assets";
import { webAdkOpfsPath } from "../../web-runtime/web-adk-path";
import {
	createMemoryWebFs,
	setLocalBridgeWebFs,
	setWebFsForTests,
} from "../../web-runtime/web-fs";
import { WEB_SETTINGS_ASSETS_CHANGED_EVENT } from "../../web-runtime/web-nva-archive";
import {
	CUSTOM_BROWSER_VOICE_MAX_ONNX_BYTES,
	CUSTOM_BROWSER_VOICE_MAX_ONNX_GZ_BYTES,
	CustomBrowserVoiceError,
	deleteCustomBrowserVoiceModel,
	formatCustomBrowserVoiceId,
	getCustomBrowserVoiceSpeakerName,
	getCustomBrowserVoiceStorageKind,
	listCustomBrowserVoiceModels,
	parseCustomBrowserVoiceId,
	readCustomBrowserVoiceModel,
	sanitizeCustomVoiceFileName,
	uploadCustomBrowserVoiceModel,
} from "../custom-browser-voice-store";
import {
	PulipTtsEngine,
	type PulipAudioContextLike,
	type PulipWorkerLike,
	normalizeEmotionVector,
	resetPulipSessionForTest,
	setPulipEngineForTest,
} from "../pulip-tts";
import { resolveEffectiveTtsProvider } from "../resolve-web-tts-provider";
import {
	type SentenceTtsPipelineDeps,
	createSentenceTtsPipeline,
} from "../sentence-pipeline";

function makeFile(name: string, bytes: Uint8Array): File {
	const copy = new Uint8Array(bytes.byteLength);
	copy.set(bytes);
	return new File([copy.buffer], name, { type: "application/octet-stream" });
}

function makeFakeSizedFile(name: string, size: number): File {
	const f = makeFile(name, new Uint8Array([1, 2, 3, 4]));
	Object.defineProperty(f, "size", { value: size, configurable: true });
	return f;
}

function createMockAudioContext(): PulipAudioContextLike {
	return {
		state: "running",
		currentTime: 0,
		destination: {},
		resume: vi.fn(async () => {}),
		createBuffer(_c, len, sr) {
			return {
				duration: len / sr,
				getChannelData: () => new Float32Array(len),
			};
		},
		createBufferSource() {
			const src = {
				buffer: null,
				onended: null as (() => void) | null,
				connect: vi.fn(),
				start: vi.fn(() => {
					queueMicrotask(() => src.onended?.());
				}),
				stop: vi.fn(),
			};
			return src;
		},
	};
}

describe("custom-browser-voice-store (OPFS + Master Bridge persistence & validation)", () => {
	beforeEach(() => {
		localStorage.clear();
		sessionStorage.clear();
		clearLocalBridgeToken();
		setLocalBridgeWebFs(null);
		setWebFsForTests(null);
		setWebAssetsModeForTests(true);
		vi.stubEnv("VITE_NAIA_KIOSK_DEMO", "0");
	});

	afterEach(() => {
		resetPulipSessionForTest();
		setLocalBridgeWebFs(null);
		setWebFsForTests(null);
		setWebAssetsModeForTests(null);
		clearLocalBridgeToken();
		vi.unstubAllEnvs();
		vi.unstubAllGlobals();
		vi.restoreAllMocks();
	});

	it("uploads valid .onnx.gz and .onnx models to OPFS WebFs, lists, reads, and deletes cleanly", async () => {
		const opfs = createMemoryWebFs();
		setWebFsForTests(opfs);
		expect(getCustomBrowserVoiceStorageKind()).toBe("opfs");

		const changedEvents: Event[] = [];
		const onChanged = (ev: Event) => changedEvents.push(ev);
		window.addEventListener(WEB_SETTINGS_ASSETS_CHANGED_EVENT, onChanged);

		const gzPayload = new Uint8Array([0x1f, 0x8b, 0x08, 0x00, 0xaa, 0xbb]);
		const rawPayload = new Uint8Array([0x08, 0x09, 0x10, 0x11, 0x12]);

		const alphaMeta = await uploadCustomBrowserVoiceModel(
			makeFile("alpha-emotion-v1-int8.onnx.gz", gzPayload),
			{
				fs: opfs,
				inspectBytes: async () => ({
					ok: true,
					supportsEmotion: true,
					voiceCount: 4,
					defaultSpeakerIndex: 3,
				}),
			},
		);

		expect(alphaMeta.id).toBe("alpha-emotion-v1-int8");
		expect(alphaMeta.fileName).toBe("alpha-emotion-v1-int8.onnx.gz");
		expect(alphaMeta.supportsEmotion).toBe(true);
		expect(alphaMeta.voiceCount).toBe(4);
		expect(alphaMeta.defaultSpeakerIndex).toBe(3);
		expect(alphaMeta.sizeBytes).toBe(gzPayload.byteLength);
		expect(alphaMeta.sha256Prefix.length).toBeGreaterThanOrEqual(8);

		const plainMeta = await uploadCustomBrowserVoiceModel(
			makeFile("Luke Custom.onnx", rawPayload),
			{
				fs: opfs,
				inspectBytes: async () => ({
					ok: true,
					supportsEmotion: false,
					voiceCount: 1,
					defaultSpeakerIndex: 0,
				}),
			},
		);

		expect(plainMeta.id).toBe("luke-custom");
		expect(plainMeta.fileName).toBe("luke-custom.onnx");
		expect(plainMeta.supportsEmotion).toBe(false);

		const listed = await listCustomBrowserVoiceModels({ fs: opfs });
		expect(listed.map((m) => m.id).sort()).toEqual([
			"alpha-emotion-v1-int8",
			"luke-custom",
		]);

		const readBack = await readCustomBrowserVoiceModel(alphaMeta.id, {
			fs: opfs,
		});
		expect(readBack).not.toBeNull();
		expect(Array.from(readBack!.bytes)).toEqual(Array.from(gzPayload));
		expect(readBack!.meta.supportsEmotion).toBe(true);

		const invalidated: string[] = [];
		await deleteCustomBrowserVoiceModel(alphaMeta.id, {
			fs: opfs,
			onInvalidateModel: (id) => invalidated.push(id),
		});
		expect(invalidated).toEqual([alphaMeta.id]);

		const afterDelete = await listCustomBrowserVoiceModels({ fs: opfs });
		expect(afterDelete.map((m) => m.id)).toEqual(["luke-custom"]);
		expect(await readCustomBrowserVoiceModel(alphaMeta.id, { fs: opfs })).toBeNull();
		expect(changedEvents.length).toBeGreaterThanOrEqual(3);

		window.removeEventListener(WEB_SETTINGS_ASSETS_CHANGED_EVENT, onChanged);
	});

	it("persists to active LocalBridgeWebFs and reports 'bridge' storage kind", async () => {
		const bridgeFs = createMemoryWebFs();
		setLocalBridgeWebFs(bridgeFs);
		expect(getCustomBrowserVoiceStorageKind()).toBe("bridge");

		const payload = new Uint8Array([0x1f, 0x8b, 0x01, 0x02, 0x03]);
		const saved = await uploadCustomBrowserVoiceModel(
			makeFile("alpha-bridge.onnx.gz", payload),
			{
				inspectBytes: async () => ({
					ok: true,
					supportsEmotion: true,
					voiceCount: 4,
					defaultSpeakerIndex: 3,
				}),
			},
		);

		const listed = await listCustomBrowserVoiceModels();
		expect(listed).toHaveLength(1);
		expect(listed[0].id).toBe(saved.id);

		const snapshotKeys = Object.keys(bridgeFs.snapshot());
		expect(
			snapshotKeys.some((k) =>
				k.endsWith("naia-settings/voice-models/alpha-bridge.onnx.gz"),
			),
		).toBe(true);
		expect(
			snapshotKeys.some((k) =>
				k.endsWith("naia-settings/voice-models/alpha-bridge.meta.json"),
			),
		).toBe(true);
	});

	it("rejects oversized files, wrong extensions, traversal filenames, and invalid ONNX schema with ZERO orphan files", async () => {
		const fs = createMemoryWebFs();

		// Wrong extensions
		for (const bad of ["voice.txt", "malware.exe", "model.onnx.zip"]) {
			await expect(
				uploadCustomBrowserVoiceModel(makeFile(bad, new Uint8Array([1, 2])), {
					fs,
					inspectBytes: async () => ({
						ok: true,
						supportsEmotion: false,
						voiceCount: 1,
						defaultSpeakerIndex: 0,
					}),
				}),
			).rejects.toMatchObject({ code: "unsupported" });
		}

		// Traversal / unsafe filenames
		for (const bad of [
			"../evil.onnx",
			"sub/evil.onnx",
			"sub\\evil.onnx",
			"%2e%2e/evil.onnx",
			"evil\0.onnx",
		]) {
			expect(() => sanitizeCustomVoiceFileName(bad)).toThrowError(
				CustomBrowserVoiceError,
			);
			await expect(
				uploadCustomBrowserVoiceModel(makeFile(bad, new Uint8Array([1, 2])), {
					fs,
					inspectBytes: async () => ({
						ok: true,
						supportsEmotion: false,
						voiceCount: 1,
						defaultSpeakerIndex: 0,
					}),
				}),
			).rejects.toMatchObject({ code: "invalid_filename" });
		}

		// Oversized .onnx.gz (> 25 MiB) and .onnx (> 40 MiB)
		await expect(
			uploadCustomBrowserVoiceModel(
				makeFakeSizedFile(
					"huge.onnx.gz",
					CUSTOM_BROWSER_VOICE_MAX_ONNX_GZ_BYTES + 1,
				),
				{ fs },
			),
		).rejects.toMatchObject({ code: "too_large" });

		await expect(
			uploadCustomBrowserVoiceModel(
				makeFakeSizedFile("huge.onnx", CUSTOM_BROWSER_VOICE_MAX_ONNX_BYTES + 1),
				{ fs },
			),
		).rejects.toMatchObject({ code: "too_large" });

		// Invalid ONNX schema rejected by pre-save worker inspection
		await expect(
			uploadCustomBrowserVoiceModel(
				makeFile("bogus.onnx", new Uint8Array([9, 8, 7, 6])),
				{
					fs,
					inspectBytes: async () => ({
						ok: false,
						supportsEmotion: false,
						voiceCount: 1,
						defaultSpeakerIndex: 0,
						error: "Missing required ONNX inputs: tokens",
					}),
				},
			),
		).rejects.toMatchObject({ code: "invalid_model" });

		// ZERO orphan files written across all rejections
		expect(Object.keys(fs.snapshot())).toHaveLength(0);
		expect(await listCustomBrowserVoiceModels({ fs })).toEqual([]);
	});

	it("rolls back binary file if metadata write fails (zero orphan files)", async () => {
		const backing = createMemoryWebFs();
		const flakyFs = {
			...backing,
			async writeBytes(path: string, data: string | Uint8Array) {
				if (path.endsWith(".meta.json")) {
					throw new DOMException("Quota exceeded", "QuotaExceededError");
				}
				await backing.writeBytes(path, data);
			},
		};

		await expect(
			uploadCustomBrowserVoiceModel(
				makeFile("rollback-test.onnx.gz", new Uint8Array([0x1f, 0x8b, 1, 2])),
				{
					fs: flakyFs,
					inspectBytes: async () => ({
						ok: true,
						supportsEmotion: true,
						voiceCount: 4,
						defaultSpeakerIndex: 3,
					}),
				},
			),
		).rejects.toMatchObject({ code: "quota" });

		expect(
			Object.keys(backing.snapshot()).filter((k) =>
				k.includes("rollback-test"),
			),
		).toEqual([]);
	});

	it("parses and formats custom voice selectors safely", () => {
		expect(parseCustomBrowserVoiceId("custom:alpha-v1")).toEqual({
			modelId: "alpha-v1",
		});
		expect(parseCustomBrowserVoiceId("custom:alpha-v1:3")).toEqual({
			modelId: "alpha-v1",
			speakerIndex: 3,
		});
		expect(parseCustomBrowserVoiceId("pulip")).toBeNull();
		expect(parseCustomBrowserVoiceId("custom:../escape")).toBeNull();
		expect(parseCustomBrowserVoiceId("custom:alpha:-1")).toBeNull();
		expect(formatCustomBrowserVoiceId("alpha-v1", 3)).toBe("custom:alpha-v1:3");
		expect(normalizeEmotionVector([1.5, -0.2, Number.NaN, 0.7])).toEqual([
			1, 0, 0, 0.7,
		]);
	});

	it("switches between built-in and custom models, forwards [1,4] emotion vector, and falls back to built-in PulipTTS when missing or failing", async () => {
		const fs = createMemoryWebFs();
		const modelBytes = new Uint8Array([0x1f, 0x8b, 0x08, 0x00, 0x42]);
		const saved = await uploadCustomBrowserVoiceModel(
			makeFile("alpha-emo.onnx.gz", modelBytes),
			{
				fs,
				inspectBytes: async () => ({
					ok: true,
					supportsEmotion: true,
					voiceCount: 4,
					defaultSpeakerIndex: 3,
				}),
			},
		);

		const posted: Array<Record<string, unknown>> = [];
		let failNextCustom = false;
		const worker: PulipWorkerLike = {
			onmessage: null,
			onerror: null,
			postMessage(msg: unknown) {
				const rec = msg as Record<string, unknown>;
				posted.push(rec);
				if (rec.type === "speak") {
					const id = rec.id as number;
					const modelKey = rec.modelKey as string;
					queueMicrotask(() => {
						if (failNextCustom && modelKey.startsWith("custom:")) {
							failNextCustom = false;
							worker.onmessage?.({
								data: {
									type: "error",
									id,
									code: "SYNTH_FAILED",
									message: "corrupt custom weights",
								},
							} as MessageEvent);
							return;
						}
						worker.onmessage?.({
							data: { type: "ready", modelKey },
						} as MessageEvent);
						worker.onmessage?.({
							data: {
								type: "chunk",
								id,
								index: 0,
								last: true,
								sampleRate: 24000,
								modelKey,
								pcm: new Float32Array([0.1, -0.1, 0.2]),
							},
						} as MessageEvent);
					});
				}
			},
			terminate: vi.fn(),
		};

		const engine = new PulipTtsEngine({
			createWorker: () => worker,
			createAudioContext: () => createMockAudioContext(),
			readCustomModel: (id) => readCustomBrowserVoiceModel(id, { fs }),
		});

		// 1. Custom model speak with emotion vector -> sends modelBytes + emotion + speaker 3
		const res1 = await engine.speak({
			text: "기쁜 알파 목소리입니다.",
			voice: formatCustomBrowserVoiceId(saved.id, 3),
			emotion: [1, 0, 0, 0],
		});
		expect(res1.played).toBe(true);
		expect(posted[0]).toMatchObject({
			type: "speak",
			modelKey: `custom:${saved.id}`,
			voice: 3,
			emotion: [1, 0, 0, 0],
		});
		expect(posted[0].modelBytes).toBeInstanceOf(ArrayBuffer);

		// 2. Subsequent speak on same custom model reuses cached session (no redundant modelBytes transfer)
		const res2 = await engine.speak({
			text: "두 번째 문장입니다.",
			voice: formatCustomBrowserVoiceId(saved.id, 3),
			emotion: [0, 0, 1, 0],
		});
		expect(res2.played).toBe(true);
		expect(posted[1].modelBytes).toBeUndefined();
		expect(posted[1].emotion).toEqual([0, 0, 1, 0]);

		// 3. Switch back to built-in PulipTTS
		const res3 = await engine.speak({
			text: "기본 풀잎 목소리입니다.",
			voice: "seori",
		});
		expect(res3.played).toBe(true);
		expect(posted[2]).toMatchObject({
			type: "speak",
			modelKey: "builtin",
			voice: 1,
		});

		// 4. Missing custom model falls back gracefully to built-in PulipTTS default (seori = voice 1)
		const res4 = await engine.speak({
			text: "삭제된 커스텀 음성 폴백",
			voice: "custom:deleted-model:3",
		});
		expect(res4.played).toBe(true);
		expect(posted[3]).toMatchObject({
			type: "speak",
			modelKey: "builtin",
			voice: 1,
		});

		// 5. Failing custom model falls back to built-in PulipTTS without latching permanent failure
		failNextCustom = true;
		const res5 = await engine.speak({
			text: "오류 발생 커스텀 음성 폴백",
			voice: formatCustomBrowserVoiceId(saved.id, 3),
		});
		expect(res5.played).toBe(true);
		expect(engine.isPermanentlyDisabled()).toBe(false);
		const lastSpeak = [...posted]
			.reverse()
			.find((m) => m.type === "speak");
		expect(lastSpeak).toMatchObject({
			modelKey: "builtin",
			voice: 1,
		});
	});

	it("#8 regression: missing custom:alpha-emotion-v1-int8:3 with empty OPFS falls back audibly to built-in seori (speaker 1) with lip-sync", async () => {
		const emptyOpfs = createMemoryWebFs();
		setWebFsForTests(emptyOpfs);

		const posted: Array<Record<string, unknown>> = [];
		const worker: PulipWorkerLike = {
			onmessage: null,
			onerror: null,
			postMessage(msg: unknown) {
				const rec = msg as Record<string, unknown>;
				posted.push(rec);
				if (rec.type === "speak") {
					const id = rec.id as number;
					const modelKey = rec.modelKey as string;
					queueMicrotask(() => {
						worker.onmessage?.({
							data: { type: "ready", modelKey },
						} as MessageEvent);
						worker.onmessage?.({
							data: {
								type: "chunk",
								id,
								index: 0,
								last: true,
								sampleRate: 24000,
								pcm: new Float32Array(2400).fill(0.2),
							},
						} as MessageEvent);
					});
				}
			},
			terminate: vi.fn(),
		};

		const onPlaybackStart = vi.fn();
		const engine = new PulipTtsEngine({
			createWorker: () => worker,
			createAudioContext: () => createMockAudioContext(),
			readCustomModel: (modelId) =>
				readCustomBrowserVoiceModel(modelId, { fs: emptyOpfs }),
		});

		const result = await engine.speak({
			text: "원격 PC에서도 서리 목소리로 바로 말합니다.",
			voice: "custom:alpha-emotion-v1-int8:3",
			onPlaybackStart,
		});

		expect(result.played).toBe(true);
		expect(onPlaybackStart).toHaveBeenCalledTimes(1);
		expect(posted).toHaveLength(1);
		expect(posted[0]).toMatchObject({
			type: "speak",
			modelKey: "builtin",
			voice: 1,
		});
	});

	it("Bridge LLM + Browser Custom Voice coexistence: paired bridge + ttsProvider='browser' resolves to 'browser' and speaks via PulipTtsEngine", async () => {
		const bridgeFs = createMemoryWebFs();
		setLocalBridgeWebFs(bridgeFs);
		saveLocalBridgeConfig({
			baseUrl: "http://127.0.0.1:3940",
			adapter: "agy",
			persistToken: false,
			useLocalBridgeVoice: true, // even if previously true, explicit "browser" wins!
		});
		setLocalBridgeToken("tok-alpha-glimmer-bridge");

		const saved = await uploadCustomBrowserVoiceModel(
			makeFile("alpha-emotion-v1-int8.onnx.gz", new Uint8Array([0x1f, 0x8b, 1])),
			{
				inspectBytes: async () => ({
					ok: true,
					supportsEmotion: true,
					voiceCount: 4,
					defaultSpeakerIndex: 3,
				}),
			},
		);

		// Provider resolution MUST honor explicit "browser" even when bridge token & useLocalBridgeVoice are active
		const resolved = resolveEffectiveTtsProvider(
			{ ttsProvider: "browser" },
			"gw-live-authenticated-session-token",
		);
		expect(resolved).toBe("browser");

		// Stub browser runtime APIs in jsdom so isPulipRuntimeSupported() returns true
		vi.stubGlobal("Worker", class MockWorker {});
		vi.stubGlobal("AudioContext", class MockAudioContext {});

		// Sentence pipeline routes custom browser voice through PulipTtsEngine (0 bridge/cloud fetches)
		const posted: Array<Record<string, unknown>> = [];
		const worker: PulipWorkerLike = {
			onmessage: null,
			onerror: null,
			postMessage(msg: unknown) {
				const rec = msg as Record<string, unknown>;
				posted.push(rec);
				if (rec.type === "speak") {
					queueMicrotask(() => {
						worker.onmessage?.({
							data: {
								type: "chunk",
								id: rec.id,
								index: 0,
								last: true,
								sampleRate: 24000,
								modelKey: rec.modelKey,
								pcm: new Float32Array([0.1, -0.1]),
							},
						} as MessageEvent);
					});
				}
			},
			terminate: vi.fn(),
		};
		const engine = new PulipTtsEngine({
			createWorker: () => worker,
			createAudioContext: () => createMockAudioContext(),
		});
		setPulipEngineForTest(engine);

		const settled = vi.fn();
		const queue = {
			nextSeq: 0,
			reserveSeq: vi.fn(() => queue.nextSeq++),
			enqueueOrdered: vi.fn(),
			skipOrdered: vi.fn(),
		};
		const deps: SentenceTtsPipelineDeps = {
			generateRequestId: () => "req-coexist-1",
			reserveReveal: vi.fn(() => vi.fn()),
			getRenderer: () => null,
			beginCascadeJob: vi.fn(() => vi.fn()),
			setOutputStage: vi.fn(),
			getQueue: () => queue,
			getVoiceConfig: () => ({
				ttsProvider: resolved,
				voice: formatCustomBrowserVoiceId(saved.id, 3),
			}),
			getScheduler: () => null,
			getBrowserTurnGeneration: () => 0,
			setSpeaking: vi.fn(),
			getLocalRefAudioB64: () => null,
			addCostEntry: vi.fn(),
			notifyLocalVoiceUnavailable: vi.fn(async () => {}),
		};

		const pipeline = createSentenceTtsPipeline(deps);
		pipeline.sendSentence("알파 브릿지 LLM과 커스텀 브라우저 음성이 함께 동작합니다.", {
			onSentenceSettled: settled,
		});

		await vi.waitFor(() => {
			expect(settled).toHaveBeenCalledWith("played");
		});
		expect(posted[0]).toMatchObject({
			type: "speak",
			modelKey: `custom:${saved.id}`,
			voice: 3,
		});
	});

	it("persists packName -> displayName, speakers, emotions from inspection and remains backward-compatible with legacy .meta.json", async () => {
		const fs = createMemoryWebFs();
		const payload = new Uint8Array([0x1f, 0x8b, 0x08, 0x00, 0x99]);

		const saved = await uploadCustomBrowserVoiceModel(
			makeFile("raw-file-stem.onnx.gz", payload),
			{
				fs,
				inspectBytes: async () => ({
					ok: true,
					supportsEmotion: true,
					voiceCount: 2,
					defaultSpeakerIndex: 1,
					packName: "Studio Duo Pack",
					speakers: [
						{ id: 0, name: "맑은톤" },
						{ id: 1, name: "차분톤" },
					],
					emotions: ["neutral", "joy"],
				}),
			},
		);

		expect(saved.displayName).toBe("Studio Duo Pack");
		expect(saved.packName).toBe("Studio Duo Pack");
		expect(saved.speakers).toEqual([
			{ id: 0, name: "맑은톤" },
			{ id: 1, name: "차분톤" },
		]);
		expect(saved.emotions).toEqual(["neutral", "joy"]);
		expect(getCustomBrowserVoiceSpeakerName(saved, 0)).toBe("맑은톤");
		expect(getCustomBrowserVoiceSpeakerName(saved, 1)).toBe("차분톤");
		expect(getCustomBrowserVoiceSpeakerName(saved, 2)).toBeNull();

		// Legacy .meta.json without packName / speakers / emotions loads cleanly
		const relDir = webAdkOpfsPath("naia-settings/voice-models");
		await fs.ensureDir(relDir);
		await fs.writeBytes(`${relDir}/legacy-voice.onnx`, new Uint8Array([1, 2, 3]));
		await fs.writeBytes(
			`${relDir}/legacy-voice.meta.json`,
			JSON.stringify({
				id: "legacy-voice",
				displayName: "Legacy Voice",
				fileName: "legacy-voice.onnx",
				sizeBytes: 3,
				supportsEmotion: true,
				voiceCount: 2,
				defaultSpeakerIndex: 0,
				sha256Prefix: "abcdef012345",
				createdAt: 1000,
			}),
		);

		const listed = await listCustomBrowserVoiceModels({ fs });
		const legacy = listed.find((m) => m.id === "legacy-voice");
		expect(legacy).toBeDefined();
		expect(legacy!.displayName).toBe("Legacy Voice");
		expect(legacy!.packName).toBeUndefined();
		expect(legacy!.speakers).toBeUndefined();
		expect(legacy!.emotions).toBeUndefined();
		expect(getCustomBrowserVoiceSpeakerName(legacy!, 0)).toBeNull();

		// PulipTtsEngine forwards packName, speakers, emotions from worker inspect-result
		const worker: PulipWorkerLike = {
			onmessage: null,
			onerror: null,
			postMessage(msg: unknown) {
				const rec = msg as Record<string, unknown>;
				if (rec.type === "inspect") {
					queueMicrotask(() => {
						worker.onmessage?.({
							data: {
								type: "inspect-result",
								id: rec.id,
								ok: true,
								supportsEmotion: true,
								voiceCount: 2,
								defaultSpeakerIndex: 1,
								packName: "Worker Pack",
								speakers: [
									{ id: 0, name: "A" },
									{ id: 1, name: "B" },
								],
								emotions: ["neutral", "sadness"],
							},
						} as MessageEvent);
					});
				}
			},
			terminate: vi.fn(),
		};
		const engine = new PulipTtsEngine({
			createWorker: () => worker,
			createAudioContext: () => createMockAudioContext(),
		});
		const inspected = await engine.inspectModelBytes(payload);
		expect(inspected).toMatchObject({
			ok: true,
			packName: "Worker Pack",
			speakers: [
				{ id: 0, name: "A" },
				{ id: 1, name: "B" },
			],
			emotions: ["neutral", "sadness"],
		});
	});
});
