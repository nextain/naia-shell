// @vitest-environment jsdom
import { createHash } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { NvaManifest } from "../../../nva";
import { setWebAssetsModeForTests } from "../../../web-runtime/web-assets";
import { PrebakedAvatarRenderer } from "../../prebaked-renderer";
import { CanonicalSpeechStage } from "../canonical-speech-stage";
import { RangeSpeechPlayer } from "../range-speech-player";
import {
	prewarmWebSpeechAssets,
	resetSpeechAssetPrewarmForTests,
} from "../speech-asset-prewarm";
import { SPEECH_UNITS } from "../vendor/speech-plan.js";

function sha256Hex(data: Uint8Array | string): string {
	return createHash("sha256").update(data).digest("hex");
}

function makeSliceBytes(fill: number, length: number): Uint8Array {
	const bytes = new Uint8Array(length);
	bytes.fill(fill);
	return bytes;
}

function buildSpeechBundle() {
	const slice1 = makeSliceBytes(0x11, 12);
	const slice2 = makeSliceBytes(0x22, 12);
	const slice3 = makeSliceBytes(0x33, 12);
	const atlasBytes = new Uint8Array(36);
	atlasBytes.set(slice1, 0);
	atlasBytes.set(slice2, 12);
	atlasBytes.set(slice3, 24);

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
			"closed>sil": {
				offset: 24,
				length: 12,
				sha256: sha256Hex(slice3),
				frames: 5,
				fps: 25,
				codec: "vp09.00.10.08",
				lossless: true,
			},
		},
	};

	const neutralBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x01, 0x02]);
	const atlasIndexText = JSON.stringify(atlasIndex);
	const validationText = JSON.stringify({ status: "passed" });
	const qualityText = JSON.stringify({ sync: { status: "passed" } });
	const talkingClipBytes = new Uint8Array([0x1a, 0x45, 0xdf, 0xa3, 0x01]);
	const idleClipBytes = new Uint8Array([0x1a, 0x45, 0xdf, 0xa3, 0x02]);

	const validationSha = sha256Hex(validationText);
	const qualitySha = sha256Hex(qualityText);

	const receipt = {
		version: "1",
		job_id: "job_opfslipsync001",
		assets: [
			{
				role: "neutral_head",
				path: "speech/neutral.png",
				sha256: sha256Hex(neutralBytes),
				bytes: neutralBytes.byteLength,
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
				sha256: sha256Hex(atlasIndexText),
				bytes: Buffer.byteLength(atlasIndexText),
			},
			{
				role: "validation_report",
				path: "speech/validation.json",
				sha256: validationSha,
				bytes: Buffer.byteLength(validationText),
			},
			{
				role: "quality_report",
				path: "speech/quality.json",
				sha256: qualitySha,
				bytes: Buffer.byteLength(qualityText),
			},
		],
		provenance: {
			generator: { kind: "naia-test", version: "1.0.0" },
			input_sha256: "a".repeat(64),
			settings_sha256: "b".repeat(64),
			inventory_version: "1.0.0",
			inventory: [...SPEECH_UNITS],
			representation: "factorized-difference-layer",
			validation: {
				status: "passed",
				report_sha256: validationSha,
			},
		},
		quality: {
			report_sha256: qualitySha,
			sync: { status: "passed" },
			continuity: { status: "passed" },
			naturalness: { status: "passed" },
			performance: { status: "passed" },
			bundle: { status: "passed" },
		},
		source_deleted_at: "2026-12-04T00:00:00.000Z",
	};

	const receiptText = JSON.stringify(receipt);
	const manifest = {
		nva_version: "0.2",
		canvas: { width: 512, height: 512 },
		animations: {
			idle: { clip: "clips/idle.webm", loop: true, can_talk: false },
			talking: {
				clip: "clips/talking-ko.webm",
				loop: true,
				can_talk: true,
				ditto_region: [100, 100, 128, 128],
			},
		},
		speech_motion: {
			version: "1",
			representation: "factorized-difference-layer",
			inventory_version: "1.0.0",
			inventory: [...SPEECH_UNITS],
			neutral_head: "speech/neutral.png",
			atlas: "speech/atlas.bin",
			atlas_index: "speech/atlas-index.json",
			validation_report: "speech/validation.json",
			quality_report: "speech/quality.json",
			provenance: "speech/generation-result.json",
		},
	} as unknown as NvaManifest;

	const allAssets = new Map<string, Blob>([
		["clips/idle.webm", new Blob([idleClipBytes])],
		["clips/talking-ko.webm", new Blob([talkingClipBytes])],
		["speech/neutral.png", new Blob([neutralBytes])],
		["speech/atlas.bin", new Blob([atlasBytes])],
		["speech/atlas-index.json", new Blob([atlasIndexText])],
		["speech/validation.json", new Blob([validationText])],
		["speech/quality.json", new Blob([qualityText])],
		["speech/generation-result.json", new Blob([receiptText])],
	]);

	const plan = {
		version: "1",
		text: "ah",
		quality_mode: "aligned" as const,
		audio: {
			sha256: "c".repeat(64),
			duration_us: 360_000,
		},
		aligner: {
			provider: "test-aligner",
			version: "1.0.0",
			model_sha256: "d".repeat(64),
		},
		events: [
			{ unit: "sil", start_us: 0, end_us: 120_000 },
			{ unit: "vowel-open", start_us: 120_000, end_us: 240_000 },
			{ unit: "sil", start_us: 240_000, end_us: 360_000 },
		],
	};

	return { manifest, allAssets, atlasBytes, plan };
}

function stubDesktopWebMediaEnvironment() {
	Object.defineProperty(window, "innerWidth", {
		value: 1440,
		configurable: true,
	});
	Object.defineProperty(window, "innerHeight", {
		value: 900,
		configurable: true,
	});
	document.documentElement.removeAttribute("data-naia-mobile");
	const fakeContext = {
		clearRect: vi.fn(),
		drawImage: vi.fn(),
		save: vi.fn(),
		restore: vi.fn(),
		globalAlpha: 1,
		globalCompositeOperation: "source-over",
		imageSmoothingEnabled: true,
		imageSmoothingQuality: "high",
	};
	vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(
		() => fakeContext as never,
	);
	vi.spyOn(HTMLMediaElement.prototype, "load").mockImplementation(function (
		this: HTMLMediaElement,
	) {
		Object.defineProperty(this, "readyState", {
			value: 4,
			configurable: true,
		});
		queueMicrotask(() => {
			this.dispatchEvent(new Event("loadeddata"));
		});
	});
	vi.spyOn(HTMLMediaElement.prototype, "play").mockImplementation(async () => {});
	vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {});
	let urlSeq = 0;
	const origCreate = URL.createObjectURL;
	const origRevoke = URL.revokeObjectURL;
	URL.createObjectURL = vi.fn(() => `blob:opfs-test-${++urlSeq}`);
	URL.revokeObjectURL = vi.fn();
	vi.stubGlobal(
		"createImageBitmap",
		vi.fn(async () => ({ width: 512, height: 512, close: vi.fn() })),
	);
	vi.stubGlobal(
		"requestAnimationFrame",
		vi.fn(() => 1),
	);
	vi.stubGlobal("cancelAnimationFrame", vi.fn());
	return () => {
		URL.createObjectURL = origCreate;
		URL.revokeObjectURL = origRevoke;
		vi.unstubAllGlobals();
	};
}

describe("Web-mode OPFS uploaded .nva lipsync (CanonicalSpeechStage)", () => {
	afterEach(() => {
		setWebAssetsModeForTests(null);
		resetSpeechAssetPrewarmForTests();
		vi.restoreAllMocks();
	});

	it("PrebakedAvatarRenderer with OPFS webArchive uses loadAssetBlob for speech/atlas.bin without calling fetch(opfs://...)", async () => {
		const cleanup = stubDesktopWebMediaEnvironment();
		try {
			setWebAssetsModeForTests(true);
			const { manifest, allAssets, plan } = buildSpeechBundle();
			const fetchSpy = vi.fn(async (input: RequestInfo | URL) => {
				throw new TypeError(`Failed to fetch ${String(input)}`);
			});
			vi.stubGlobal("fetch", fetchSpy);

			const loadedPaths: string[] = [];
			const renderer = new PrebakedAvatarRenderer({
				manifest,
				locale: "ko",
				resolveAssetUrl: async (path) =>
					`opfs://naia-adk/naia-settings/nva-files/alpha-real.nva/${path}`,
				loadAssetBlob: async (path) => {
					loadedPaths.push(path);
					const blob = allAssets.get(path);
					if (!blob) throw new Error(`missing archive asset: ${path}`);
					return blob;
				},
				idleGestureIntervalMs: 0,
			});

			const parent = document.createElement("div");
			const video = document.createElement("video");
			const canvas = document.createElement("canvas");
			parent.appendChild(video);
			parent.appendChild(canvas);
			renderer.start(video, canvas);

			const prepared = await renderer.prepareSpeechTiming(plan as never);
			expect(prepared).not.toBeNull();
			expect(loadedPaths).toContain("speech/atlas.bin");
			expect(fetchSpy).not.toHaveBeenCalled();

			const started = await prepared!.play(() => 0.12);
			expect(started).toBe(true);

			renderer.stop();
		} finally {
			cleanup();
		}
	});

	it("PrebakedAvatarRenderer with static web bundle (loadAssetBlob: undefined) preserves RangeSpeechPlayer 206 streaming without full atlas.bin fetch", async () => {
		const cleanup = stubDesktopWebMediaEnvironment();
		try {
			setWebAssetsModeForTests(true);
			const { manifest, allAssets, atlasBytes, plan } = buildSpeechBundle();
			const requestedRanges: string[] = [];
			const fullAtlasFetches: string[] = [];

			const mockFetch = vi.fn(
				async (input: RequestInfo | URL, init?: RequestInit) => {
					const url = String(input);
					const headers = init?.headers as Record<string, string> | undefined;
					const range = headers?.Range;
					if (url.endsWith("/speech/atlas.bin")) {
						if (!range) {
							fullAtlasFetches.push(url);
							return {
								ok: true,
								status: 200,
								headers: new Headers(),
								blob: async () => new Blob([atlasBytes]),
							} as unknown as Response;
						}
						requestedRanges.push(range);
						const match = /^bytes=(\d+)-(\d+)$/.exec(range);
						if (!match) {
							return {
								ok: false,
								status: 400,
								headers: new Headers(),
								blob: async () => new Blob([]),
							} as unknown as Response;
						}
						const start = Number(match[1]);
						const end = Number(match[2]);
						const slice = atlasBytes.slice(start, end + 1);
						return {
							ok: true,
							status: 206,
							headers: new Headers({
								"Content-Range": `bytes ${start}-${end}/${atlasBytes.byteLength}`,
							}),
							blob: async () => new Blob([slice]),
						} as unknown as Response;
					}
					const relPath = url.replace(/^\/app\/nva\/naia\//, "");
					const blob = allAssets.get(relPath);
					if (!blob) {
						return {
							ok: false,
							status: 404,
							headers: new Headers(),
							blob: async () => new Blob([]),
						} as unknown as Response;
					}
					return {
						ok: true,
						status: 200,
						headers: new Headers(),
						blob: async () => blob,
					} as unknown as Response;
				},
			);
			vi.stubGlobal("fetch", mockFetch);

			const renderer = new PrebakedAvatarRenderer({
				manifest,
				locale: "ko",
				resolveAssetUrl: async (path) => `/app/nva/naia/${path}`,
				loadAssetBlob: undefined,
				idleGestureIntervalMs: 0,
			});

			const parent = document.createElement("div");
			const video = document.createElement("video");
			const canvas = document.createElement("canvas");
			parent.appendChild(video);
			parent.appendChild(canvas);
			renderer.start(video, canvas);

			const prepared = await renderer.prepareSpeechTiming(plan as never);
			expect(prepared).not.toBeNull();
			expect(fullAtlasFetches).toEqual([]);
			expect(requestedRanges).toEqual(["bytes=0-11", "bytes=12-23"]);

			const started = await prepared!.play(() => 0.12);
			expect(started).toBe(true);

			renderer.stop();
		} finally {
			cleanup();
		}
	});

	it("CanonicalSpeechStage defensively falls back to loadAsset Blob when resolveAssetUrl returns an opfs:// URL in web mode", async () => {
		const cleanup = stubDesktopWebMediaEnvironment();
		try {
			setWebAssetsModeForTests(true);
			const { manifest, allAssets, plan } = buildSpeechBundle();
			const fetchSpy = vi.fn(async (input: RequestInfo | URL) => {
				throw new TypeError(`Failed to fetch ${String(input)}`);
			});
			vi.stubGlobal("fetch", fetchSpy);

			const loadedPaths: string[] = [];
			const host = document.createElement("video");
			const parent = document.createElement("div");
			parent.appendChild(host);

			const stage = new CanonicalSpeechStage({
				manifest,
				host,
				loadAsset: async (path) => {
					loadedPaths.push(path);
					const blob = allAssets.get(path);
					if (!blob) throw new Error(`missing asset: ${path}`);
					return blob;
				},
				resolveAssetUrl: async (path) =>
					`opfs://naia-adk/naia-settings/nva-files/uploaded.nva/${path}`,
			});

			const prepared = await stage.prepare(plan as never);
			expect(prepared).not.toBeNull();
			expect(loadedPaths).toContain("speech/atlas.bin");
			expect(fetchSpy).not.toHaveBeenCalled();

			const started = await prepared!.play(() => 0.12);
			expect(started).toBe(true);
			expect(stage.speaking).toBe(true);

			stage.stop();
			stage.dispose();
		} finally {
			cleanup();
		}
	});

	it("RangeSpeechPlayer refuses non-HTTP opfs:// atlas URL without invoking fetch", async () => {
		const cleanup = stubDesktopWebMediaEnvironment();
		try {
			const { manifest, allAssets, plan } = buildSpeechBundle();
			const nonAtlasAssets = new Map(allAssets);
			nonAtlasAssets.delete("speech/atlas.bin");

			const fetchSpy = vi.fn(async () => {
				throw new Error("fetch must not be called for opfs://");
			});

			const player = new RangeSpeechPlayer({
				audio: document.createElement("audio"),
				canvas: document.createElement("canvas"),
				bodyVideo: document.createElement("video"),
				speechVideos: [
					document.createElement("video"),
					document.createElement("video"),
				],
				resolveAtlasUrl: async () =>
					"opfs://naia-adk/naia-settings/nva-files/uploaded.nva/speech/atlas.bin",
				fetchImplementation: fetchSpy as unknown as typeof globalThis.fetch,
			});

			await expect(
				player.loadAudioClock({
					manifest,
					assets: nonAtlasAssets,
					plan: plan as never,
				}),
			).rejects.toThrow(/http|range|scheme|opfs/i);
			expect(fetchSpy).not.toHaveBeenCalled();
			player.dispose();
		} finally {
			cleanup();
		}
	});

	it("prewarmWebSpeechAssets skips opfs:// nvaModel paths without calling fetch", async () => {
		Object.defineProperty(window, "innerWidth", {
			value: 1440,
			configurable: true,
		});
		Object.defineProperty(window, "innerHeight", {
			value: 900,
			configurable: true,
		});
		document.documentElement.removeAttribute("data-naia-mobile");
		const fetchSpy = vi.fn();
		vi.stubGlobal("fetch", fetchSpy);

		try {
			await prewarmWebSpeechAssets(
				"opfs://naia-adk/naia-settings/nva-files/alpha-real.nva",
			);
			await prewarmWebSpeechAssets(
				"opfs://naia-adk/naia-settings/nva-files/alpha-real",
			);
			expect(fetchSpy).not.toHaveBeenCalled();
		} finally {
			vi.unstubAllGlobals();
		}
	});
});
