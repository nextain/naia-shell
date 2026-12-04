// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import {
	type NvaManifest,
	collectNvaManifestClipPaths,
	parseNvaManifest,
} from "../../../nva";
import { PrebakedAvatarRenderer } from "../../prebaked-renderer";
import {
	LightSpeechStage,
	hasLightSpeechTier,
	pickLightFrameKeyAtTime,
	speechUnitToLightFrameKey,
} from "../light-speech-stage";
import type { SpeechPlan } from "../speech-timing";

const VALID_LIGHT_SPEECH = {
	version: 1 as const,
	frames: {
		closed: "speech_light/closed.png",
		a: "speech_light/a.png",
		i: "speech_light/i.png",
		u: "speech_light/u.png",
		e: "speech_light/e.png",
		o: "speech_light/o.png",
	},
	openness_scores: {
		a: 0.24,
		i: 0.14,
		u: 0.13,
		e: 0.19,
		o: 0.21,
	},
	anchor_box: { x: 140, y: 210, w: 96, h: 64 },
};

function makeLightManifest(overrides: Partial<NvaManifest> = {}): NvaManifest {
	return {
		nva_version: "0.2",
		canvas: { width: 406, height: 720 },
		animations: {
			idle: { clip: "clips/body.webm", loop: true, can_talk: false },
		},
		vrm_slots: {
			profile: {
				generation_mode: "prebaked_webm_only",
				default_locale: "ko-KR",
			},
			speech: {},
		},
		speech_tier: "light",
		speech_light: VALID_LIGHT_SPEECH,
		...overrides,
	};
}

function makeAlignedPlan(
	events: SpeechPlan["events"],
	durationUs = 1_000_000,
): SpeechPlan {
	return {
		version: "1",
		text: "안녕하세요",
		quality_mode: "aligned",
		audio: {
			sha256: "a".repeat(64),
			duration_us: durationUs,
		},
		aligner: {
			provider: "mfa",
			version: "3.0.0",
			model_sha256: "b".repeat(64),
		},
		events,
	};
}

function makeBrowserTimedPlan(
	events: SpeechPlan["events"],
	durationUs = 1_000_000,
): SpeechPlan {
	return {
		version: "1",
		text: "안녕하세요",
		quality_mode: "browser-timed",
		audio: {
			duration_us: durationUs,
		},
		events,
	};
}

describe("Track 1 Light speech manifest parsing & non-fallback contract (D17-rev1)", () => {
	it("parses valid speech_tier='light' manifest and collects all 6 light frame paths", () => {
		const raw = JSON.stringify(makeLightManifest());
		const parsed = parseNvaManifest(raw);
		expect(parsed.speech_tier).toBe("light");
		expect(parsed.speech_light?.frames.a).toBe("speech_light/a.png");

		const paths = collectNvaManifestClipPaths(parsed);
		expect(paths).toContain("speech_light/closed.png");
		expect(paths).toContain("speech_light/a.png");
		expect(paths).toContain("speech_light/i.png");
		expect(paths).toContain("speech_light/u.png");
		expect(paths).toContain("speech_light/e.png");
		expect(paths).toContain("speech_light/o.png");
	});

	it("rejects invalid speech_tier values in parseNvaManifest", () => {
		const raw = JSON.stringify(
			makeLightManifest({ speech_tier: "turbo" as unknown as "light" }),
		);
		expect(() => parseNvaManifest(raw)).toThrow(/Invalid NVA speech_tier/);
	});

	it("rejects speech_tier='light' when speech_light is missing or fails closed-mouth gate", () => {
		const missingLight = JSON.stringify(
			makeLightManifest({ speech_light: undefined }),
		);
		expect(() => parseNvaManifest(missingLight)).toThrow(/speech_light/i);

		const closedMouth = JSON.stringify(
			makeLightManifest({
				speech_light: {
					...VALID_LIGHT_SPEECH,
					openness_scores: { ...VALID_LIGHT_SPEECH.openness_scores, a: 0.02 },
				},
			}),
		);
		expect(() => parseNvaManifest(closedMouth)).toThrow(
			/closed_mouth_below_threshold/,
		);
	});

	it("hasLightSpeechTier is false for full/omitted bundles even if speech_light is attached", () => {
		expect(hasLightSpeechTier(makeLightManifest())).toBe(true);
		expect(hasLightSpeechTier(makeLightManifest({ speech_tier: "full" }))).toBe(
			false,
		);
		expect(
			hasLightSpeechTier(makeLightManifest({ speech_tier: undefined })),
		).toBe(false);
		expect(
			hasLightSpeechTier(
				makeLightManifest({
					speech_light: {
						...VALID_LIGHT_SPEECH,
						openness_scores: { ...VALID_LIGHT_SPEECH.openness_scores, o: 0.01 },
					},
				}),
			),
		).toBe(false);
	});
});

describe("LightSpeechStage playback & PrebakedAvatarRenderer integration", () => {
	afterEach(() => {
		vi.restoreAllMocks();
	});

	it("maps frozen speech units deterministically to Light frame keys", () => {
		expect(speechUnitToLightFrameKey("sil")).toBe("closed");
		expect(speechUnitToLightFrameKey("closed")).toBe("closed");
		expect(speechUnitToLightFrameKey("vowel-open")).toBe("a");
		expect(speechUnitToLightFrameKey("vowel-spread")).toBe("i");
		expect(speechUnitToLightFrameKey("vowel-mid")).toBe("e");
		expect(speechUnitToLightFrameKey("vowel-round")).toBe("o");
		expect(speechUnitToLightFrameKey("velar")).toBe("u");

		const plan = makeAlignedPlan([
			{ unit: "sil", start_us: 0, end_us: 200_000 },
			{ unit: "vowel-open", start_us: 200_000, end_us: 600_000 },
			{ unit: "vowel-round", start_us: 600_000, end_us: 1_000_000 },
		]);
		expect(pickLightFrameKeyAtTime(plan, 0.1)).toBe("closed");
		expect(pickLightFrameKeyAtTime(plan, 0.35)).toBe("a");
		expect(pickLightFrameKeyAtTime(plan, 0.75)).toBe("o");
		expect(pickLightFrameKeyAtTime(plan, 1.05)).toBe("closed");
	});

	it("renders aligned plan frames on the audio clock at anchor_box and stops at duration_us", async () => {
		const host = document.createElement("video");
		Object.defineProperty(host, "readyState", { value: 4, configurable: true });
		Object.defineProperty(host, "videoWidth", {
			value: 406,
			configurable: true,
		});
		Object.defineProperty(host, "videoHeight", {
			value: 720,
			configurable: true,
		});

		const drawCalls: Array<{
			img: unknown;
			args: number[];
		}> = [];
		const fakeCtx = {
			clearRect: vi.fn(),
			drawImage: vi.fn((img: unknown, ...args: number[]) => {
				drawCalls.push({ img, args });
			}),
		} as unknown as CanvasRenderingContext2D;

		const origCreateElement = document.createElement.bind(document);
		vi.spyOn(document, "createElement").mockImplementation(((tag: string) => {
			const el = origCreateElement(tag);
			if (tag === "canvas") {
				vi.spyOn(el as HTMLCanvasElement, "getContext").mockReturnValue(
					fakeCtx as never,
				);
			}
			return el;
		}) as typeof document.createElement);

		const rafQueue: FrameRequestCallback[] = [];
		const stage = new LightSpeechStage({
			manifest: makeLightManifest(),
			host,
			loadAsset: vi.fn(async (path) => new Blob([path], { type: "image/png" })),
			decodeImage: vi.fn(
				async (_blob, key) =>
					({ __lightFrameKey: key }) as unknown as CanvasImageSource,
			),
			requestFrame: (cb) => {
				rafQueue.push(cb);
				return rafQueue.length;
			},
			cancelFrame: vi.fn(),
		});

		let nowSec = 0.25;
		const plan = makeAlignedPlan([
			{ unit: "sil", start_us: 0, end_us: 200_000 },
			{ unit: "vowel-open", start_us: 200_000, end_us: 700_000 },
			{ unit: "vowel-spread", start_us: 700_000, end_us: 1_000_000 },
		]);

		const started = await stage.start({ plan, clock: () => nowSec });
		expect(started).toBe(true);
		expect(stage.speaking).toBe(true);
		expect(stage.assetsLoaded).toBe(true);

		// Frame 1 at t=0.25s -> vowel-open ("a") drawn at anchor_box (140, 210, 96, 64)
		rafQueue.shift()?.(16);
		const lastSprite1 = drawCalls[drawCalls.length - 1];
		expect(lastSprite1.img).toEqual({ __lightFrameKey: "a" });
		expect(lastSprite1.args).toEqual([140, 210, 96, 64]);

		// Frame 2 at t=0.80s -> vowel-spread ("i")
		nowSec = 0.8;
		rafQueue.shift()?.(32);
		const lastSprite2 = drawCalls[drawCalls.length - 1];
		expect(lastSprite2.img).toEqual({ __lightFrameKey: "i" });
		expect(lastSprite2.args).toEqual([140, 210, 96, 64]);

		// Frame 3 at t=1.05s -> past duration_us -> auto-stop
		nowSec = 1.05;
		rafQueue.shift()?.(48);
		expect(stage.speaking).toBe(false);

		stage.dispose();
	});

	it("accepts browser-timed plan updates and rejects approximate/unknown quality modes", async () => {
		const host = document.createElement("video");
		const stage = new LightSpeechStage({
			manifest: makeLightManifest(),
			host,
			loadAsset: vi.fn(async () => new Blob(["x"], { type: "image/png" })),
			decodeImage: vi.fn(
				async (_blob, key) =>
					({ __lightFrameKey: key }) as unknown as CanvasImageSource,
			),
			requestFrame: () => 1,
			cancelFrame: vi.fn(),
		});

		const badPlan = {
			...makeBrowserTimedPlan(
				[{ unit: "sil", start_us: 0, end_us: 500_000 }],
				500_000,
			),
			quality_mode: "invalid-mode" as unknown as "browser-timed",
		};
		expect(await stage.start({ plan: badPlan, clock: () => 0 })).toBe(false);

		const plan1 = makeBrowserTimedPlan(
			[{ unit: "vowel-open", start_us: 0, end_us: 500_000 }],
			500_000,
		);
		expect(await stage.start({ plan: plan1, clock: () => 0.1 })).toBe(true);

		const plan2 = makeBrowserTimedPlan(
			[{ unit: "vowel-round", start_us: 0, end_us: 600_000 }],
			600_000,
		);
		expect(stage.update(plan2)).toBe(true);
		stage.dispose();
	});

	it("PrebakedAvatarRenderer activates LightSpeechStage for speech_tier='light' and NEVER falls back for 'full'", async () => {
		vi.spyOn(HTMLMediaElement.prototype, "play").mockResolvedValue();
		vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {});

		const lightRenderer = new PrebakedAvatarRenderer({
			manifest: makeLightManifest(),
			locale: "ko-KR",
			resolveAssetUrl: async () => "blob:idle",
			loadAssetBlob: async () => new Blob(["png"], { type: "image/png" }),
		});
		const video = document.createElement("video");
		const canvas = document.createElement("canvas");
		lightRenderer.start(video, canvas);
		expect(lightRenderer.speechTier).toBe("light");
		expect(lightRenderer.canPlaySpeechPlans()).toBe(true);
		lightRenderer.stop();

		// D17-rev1: Full bundle without speech_motion MUST NOT fall back to Light even if speech_light is present.
		const fullRenderer = new PrebakedAvatarRenderer({
			manifest: makeLightManifest({ speech_tier: "full" }),
			locale: "ko-KR",
			resolveAssetUrl: async () => "blob:idle",
			loadAssetBlob: async () => new Blob(["png"], { type: "image/png" }),
		});
		fullRenderer.start(
			document.createElement("video"),
			document.createElement("canvas"),
		);
		expect(fullRenderer.speechTier).toBe("full");
		expect(fullRenderer.canPlaySpeechPlans()).toBe(false);
		fullRenderer.stop();
	});

	it("warmAssets loads all 6 frames once and a newer stop/prepare supersedes earlier preparation", async () => {
		const host = document.createElement("video");
		const loadAsset = vi.fn(
			async (path: string) => new Blob([path], { type: "image/png" }),
		);
		const stage = new LightSpeechStage({
			manifest: makeLightManifest(),
			host,
			loadAsset,
			decodeImage: vi.fn(
				async (_blob, key) =>
					({ __lightFrameKey: key }) as unknown as CanvasImageSource,
			),
			requestFrame: () => 1,
			cancelFrame: vi.fn(),
		});

		await stage.warmAssets();
		expect(stage.assetsLoaded).toBe(true);
		expect(loadAsset).toHaveBeenCalledTimes(6);

		const plan = makeAlignedPlan(
			[{ unit: "vowel-open", start_us: 0, end_us: 500_000 }],
			500_000,
		);
		const prepared = await stage.prepare(plan);
		expect(prepared).toBeTruthy();
		expect(loadAsset).toHaveBeenCalledTimes(6);

		stage.stop();
		expect(await prepared?.play(() => 0.1)).toBe(false);
		expect(stage.speaking).toBe(false);
		stage.dispose();
	});
});
