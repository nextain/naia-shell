// @vitest-environment jsdom
import { createHash } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SpeechPlayer } from "../vendor/speech-player.js";
import { SPEECH_UNITS } from "../vendor/speech-plan.js";

function sha256Hex(bytes: Uint8Array): string {
	return createHash("sha256").update(bytes).digest("hex");
}

function makeWholeHeadBundle({
	anchorFrameIndex = 24,
	fps = 24,
	shoulderRowPx = 420,
}: {
	anchorFrameIndex?: number;
	fps?: number;
	shoulderRowPx?: number;
} = {}) {
	const slice1 = new Uint8Array(12).fill(0x11);
	const slice2 = new Uint8Array(12).fill(0x22);
	const atlasBytes = new Uint8Array(24);
	atlasBytes.set(slice1, 0);
	atlasBytes.set(slice2, 12);

	const atlasIndex = {
		version: "1",
		entries: {
			"sil>vowel-open": {
				offset: 0,
				length: 12,
				sha256: sha256Hex(slice1),
				frames: 5,
				fps: 25,
				codec: "vp09.00.10.08",
				lossless: true,
			},
			"vowel-open>sil": {
				offset: 12,
				length: 12,
				sha256: sha256Hex(slice2),
				frames: 5,
				fps: 25,
				codec: "vp09.00.10.08",
				lossless: true,
			},
		},
	};
	const atlasIndexBytes = new TextEncoder().encode(JSON.stringify(atlasIndex));
	const neutralHeadBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3, 4]);
	const talkingClipBytes = new Uint8Array([0x1a, 0x45, 0xdf, 0xa3, 5, 6, 7, 8]);
	const idleClipBytes = new Uint8Array([0x1a, 0x45, 0xdf, 0xa3, 9, 10, 11, 12]);
	const validationBytes = new TextEncoder().encode(
		JSON.stringify({ status: "passed" }),
	);
	const qualityBytes = new TextEncoder().encode(
		JSON.stringify({ sync: { status: "passed" } }),
	);
	const validationSha = sha256Hex(validationBytes);
	const qualitySha = sha256Hex(qualityBytes);
	const provenanceBytes = new TextEncoder().encode(
		JSON.stringify({
			version: "1",
			job_id: "job_0123456789abcdef",
			assets: [
				{
					role: "neutral_head",
					path: "speech/neutral-head.png",
					sha256: sha256Hex(neutralHeadBytes),
					bytes: neutralHeadBytes.byteLength,
				},
				{
					role: "speech_atlas",
					path: "speech/atlas.bin",
					sha256: sha256Hex(atlasBytes),
					bytes: atlasBytes.byteLength,
				},
				{
					role: "speech_atlas_index",
					path: "speech/atlas-index.json",
					sha256: sha256Hex(atlasIndexBytes),
					bytes: atlasIndexBytes.byteLength,
				},
				{
					role: "validation_report",
					path: "speech/validation.json",
					sha256: validationSha,
					bytes: validationBytes.byteLength,
				},
				{
					role: "quality_report",
					path: "speech/quality.json",
					sha256: qualitySha,
					bytes: qualityBytes.byteLength,
				},
			],
			provenance: {
				generator: { kind: "naia-test", version: "1.0.0" },
				input_sha256: "a".repeat(64),
				settings_sha256: "b".repeat(64),
				inventory_version: "1.0.0",
				inventory: [...SPEECH_UNITS],
				representation: "whole-head-layer",
				region: [32, 48, 512, 512],
				validation: {
					status: "passed",
					report_sha256: validationSha,
				},
			},
			quality: {
				report_sha256: qualitySha,
				sync: { status: "screened" },
				continuity: { status: "screened" },
				naturalness: { status: "screened" },
				performance: { status: "screened" },
				bundle: { status: "screened" },
			},
			source_deleted_at: "2026-12-21T00:00:00.000Z",
		}),
	);

	const manifest = {
		nva_version: "0.2",
		canvas: { width: 576, height: 1024, fps },
		animations: {
			idle: { clip: "clips/idle.webm", loop: true, can_talk: false, fps },
			talking: { clip: "clips/talking-ko.webm", loop: true, can_talk: true, fps },
		},
		speech_motion: {
			version: "1",
			inventory_version: "1.0.0",
			inventory: [...SPEECH_UNITS],
			representation: "whole-head-layer",
			region: [32, 48, 512, 512],
			anchor_frame_index: anchorFrameIndex,
			ditto_region: {
				fit: {
					shoulder_row_px: shoulderRowPx,
				},
			},
			neutral_head: "speech/neutral-head.png",
			atlas: "speech/atlas.bin",
			atlas_index: "speech/atlas-index.json",
			validation_report: "speech/validation.json",
			quality_report: "speech/quality.json",
			provenance: "speech/generation-result.json",
		},
	};

	const assets = new Map<string, Blob>([
		["clips/idle.webm", new Blob([idleClipBytes], { type: "video/webm" })],
		["clips/talking-ko.webm", new Blob([talkingClipBytes], { type: "video/webm" })],
		["speech/neutral-head.png", new Blob([neutralHeadBytes], { type: "image/png" })],
		["speech/atlas.bin", new Blob([atlasBytes], { type: "application/octet-stream" })],
		["speech/atlas-index.json", new Blob([atlasIndexBytes], { type: "application/json" })],
		["speech/validation.json", new Blob([validationBytes], { type: "application/json" })],
		["speech/quality.json", new Blob([qualityBytes], { type: "application/json" })],
		["speech/generation-result.json", new Blob([provenanceBytes], { type: "application/json" })],
	]);

	const plan = {
		version: "1" as const,
		text: "hello",
		quality_mode: "aligned" as const,
		audio: { duration_us: 400_000, sha256: "a".repeat(64) },
		aligner: {
			provider: "test-aligner",
			version: "1.0.0",
			model_sha256: "b".repeat(64),
		},
		events: [
			{ unit: "sil" as const, start_us: 0, end_us: 100_000 },
			{ unit: "vowel-open" as const, start_us: 100_000, end_us: 300_000 },
			{ unit: "sil" as const, start_us: 300_000, end_us: 400_000 },
		],
	};

	return { manifest, assets, plan };
}

function makeFakeVideo(options: { delaySeek?: boolean; duration?: number } = {}) {
	const listeners = new Map<string, Set<() => void>>();
	let currentTimeValue = 0;
	let seekingValue = false;
	const currentTimeWrites: number[] = [];

	const video = {
		src: "",
		preload: "",
		muted: false,
		loop: false,
		playsInline: false,
		readyState: 4,
		duration: options.duration ?? 4,
		style: {} as Record<string, string>,
		get currentTime() {
			return currentTimeValue;
		},
		set currentTime(val: number) {
			currentTimeWrites.push(val);
			currentTimeValue = val;
			if (options.delaySeek) {
				seekingValue = true;
			}
		},
		get seeking() {
			return seekingValue;
		},
		set seeking(val: boolean) {
			seekingValue = val;
		},
		addEventListener(type: string, cb: () => void) {
			let set = listeners.get(type);
			if (!set) {
				set = new Set();
				listeners.set(type, set);
			}
			set.add(cb);
		},
		removeEventListener(type: string, cb: () => void) {
			listeners.get(type)?.delete(cb);
		},
		emit(type: string) {
			if (type === "seeked") seekingValue = false;
			for (const cb of [...(listeners.get(type) ?? [])]) {
				listeners.get(type)?.delete(cb);
				cb();
			}
		},
		load() {
			queueMicrotask(() => video.emit("loadeddata"));
		},
		play: vi.fn().mockResolvedValue(undefined),
		pause: vi.fn(),
		remove: vi.fn(),
		currentTimeWrites,
	};
	return video;
}

function makeFakeCanvas() {
	const clearRect = vi.fn();
	const drawImage = vi.fn();
	const context = {
		clearRect,
		drawImage,
		save: vi.fn(),
		restore: vi.fn(),
		globalAlpha: 1,
		globalCompositeOperation: "source-over",
	};
	const canvas = {
		width: 0,
		height: 0,
		getContext: vi.fn().mockReturnValue(context),
	};
	return { canvas, context, clearRect, drawImage };
}

afterEach(() => {
	vi.restoreAllMocks();
});

describe("SpeechPlayer whole-head-layer ghosting fixes (7ba6e0d8 port)", () => {
	it("pre-seeks bodyVideo to anchor_frame_index / fps in #loadMotion and awaits seeked", async () => {
		const { manifest, assets, plan } = makeWholeHeadBundle({
			anchorFrameIndex: 36,
			fps: 24,
		});
		const bodyVideo = makeFakeVideo({ delaySeek: true, duration: 5 });
		const speechVideo = makeFakeVideo();
		const { canvas } = makeFakeCanvas();
		const audio = makeFakeVideo();
		const player = new SpeechPlayer({
			audio: audio as unknown as HTMLAudioElement,
			canvas: canvas as unknown as HTMLCanvasElement,
			bodyVideo: bodyVideo as unknown as HTMLVideoElement,
			speechVideos: [
				speechVideo as unknown as HTMLVideoElement,
				makeFakeVideo() as unknown as HTMLVideoElement,
			],
			urlApi: {
				createObjectURL: () => "blob:test",
				revokeObjectURL: () => {},
			} as unknown as typeof URL,
			imageLoader: async () => ({ width: 512, height: 512, close: vi.fn() }) as unknown as ImageBitmap,
			requestFrame: () => 1,
			cancelFrame: () => {},
		});

		let settled = false;
		const loadPromise = player
			.loadAudioClock({ manifest, assets, plan })
			.then(() => {
				settled = true;
			});

		await vi.waitFor(() => {
			expect(bodyVideo.currentTime).toBeCloseTo(1.5, 5);
			expect(bodyVideo.seeking).toBe(true);
		});
		expect(settled).toBe(false);

		bodyVideo.emit("seeked");
		await loadPromise;
		expect(settled).toBe(true);
		expect(bodyVideo.play).not.toHaveBeenCalled();
		player.dispose();
	});

	it("does not overwrite bodyVideo.currentTime in #draw while bodyVideo.seeking is true", async () => {
		const { manifest, assets, plan } = makeWholeHeadBundle({
			anchorFrameIndex: 24,
			fps: 24,
		});
		const bodyVideo = makeFakeVideo({ delaySeek: false, duration: 5 });
		const speechVideo = makeFakeVideo();
		const { canvas } = makeFakeCanvas();
		const audio = makeFakeVideo();
		let rafCallback: (() => void) | null = null;
		const player = new SpeechPlayer({
			audio: audio as unknown as HTMLAudioElement,
			canvas: canvas as unknown as HTMLCanvasElement,
			bodyVideo: bodyVideo as unknown as HTMLVideoElement,
			speechVideos: [
				speechVideo as unknown as HTMLVideoElement,
				makeFakeVideo() as unknown as HTMLVideoElement,
			],
			urlApi: {
				createObjectURL: () => "blob:test",
				revokeObjectURL: () => {},
			} as unknown as typeof URL,
			imageLoader: async () => ({ width: 512, height: 512, close: vi.fn() }) as unknown as ImageBitmap,
			requestFrame: (cb) => {
				rafCallback = cb;
				return 1;
			},
			cancelFrame: () => {},
		});

		await player.loadAudioClock({ manifest, assets, plan });
		await player.playAudioClock(() => 0.1);
		expect(rafCallback).toBeTypeOf("function");

		// Simulate an in-flight seek whose currentTime has not yet reached anchor (1.0s)
		bodyVideo.currentTime = 0.2;
		bodyVideo.seeking = true;
		const writesBefore = bodyVideo.currentTimeWrites.length;
		rafCallback!();
		expect(bodyVideo.currentTimeWrites.length).toBe(writesBefore);

		// Once seeking completes, #draw restores bodyVideo.currentTime to anchor (1.0s)
		bodyVideo.seeking = false;
		rafCallback!();
		expect(bodyVideo.currentTimeWrites.length).toBe(writesBefore + 1);
		expect(bodyVideo.currentTime).toBeCloseTo(1.0, 5);
		player.dispose();
	});

	it("clears the body head band above shoulder_row_px - 16 in whole-head-layer mode before compositing", async () => {
		const { manifest, assets, plan } = makeWholeHeadBundle({
			anchorFrameIndex: 12,
			fps: 24,
			shoulderRowPx: 420,
		});
		const bodyVideo = makeFakeVideo({ duration: 5 });
		const speechVideo = makeFakeVideo();
		const { canvas, clearRect, drawImage } = makeFakeCanvas();
		const audio = makeFakeVideo();
		const player = new SpeechPlayer({
			audio: audio as unknown as HTMLAudioElement,
			canvas: canvas as unknown as HTMLCanvasElement,
			bodyVideo: bodyVideo as unknown as HTMLVideoElement,
			speechVideos: [
				speechVideo as unknown as HTMLVideoElement,
				makeFakeVideo() as unknown as HTMLVideoElement,
			],
			urlApi: {
				createObjectURL: () => "blob:test",
				revokeObjectURL: () => {},
			} as unknown as typeof URL,
			imageLoader: async () => ({ width: 512, height: 512, close: vi.fn() }) as unknown as ImageBitmap,
			requestFrame: () => 1,
			cancelFrame: () => {},
		});

		await player.loadAudioClock({ manifest, assets, plan });

		// region = [32, 48, 512, 512], shoulder_row_px = 420 -> clearBottom = min(48 + 512, 420 - 16) = 404
		expect(clearRect).toHaveBeenCalledWith(0, 0, 576, 1024);
		expect(clearRect).toHaveBeenCalledWith(32, 0, 512, 404);
		// Body video drawn first, then head band cleared, then neutralHead composited
		const bodyDrawOrder = drawImage.mock.invocationCallOrder[0];
		const headClearOrder = clearRect.mock.invocationCallOrder[1];
		expect(headClearOrder).toBeGreaterThan(bodyDrawOrder);
		player.dispose();
	});
});
