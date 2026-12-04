/**
 * D17-rev1 경량 발화(Light) 티어 재생 스테이지.
 *
 * - `speech_tier === "light"` 및 게이트 통과 `speech_light` 매니페스트가 명시된 번들에서만 동작한다.
 * - Full 번들(`speech_tier` 미지정 또는 `"full"`)은 절대 이 경로로 폴백하지 않는다.
 * - `aligned` / `browser-timed` SpeechPlan 과 실제 재생 시계(`clock()`)로만 프레임을 선택한다.
 */
import type { NvaManifest } from "../../nva";
import {
	LIGHT_SPEECH_FRAME_KEYS,
	type LightSpeechFrameKey,
	type NvaLightSpeechManifest,
	parseNvaLightSpeechManifest,
	resolveNvaSpeechTier,
	validateLightTierManifest,
} from "./speech-tier-schema";
import type {
	AvatarSpeechTiming,
	PreparedSpeech,
	SpeechPlan,
} from "./speech-timing";
import { validateSpeechPlan } from "./vendor/speech-plan.js";

/** Common stage contract shared by CanonicalSpeechStage and LightSpeechStage. */
export interface SpeechStageLike {
	readonly canvas: HTMLCanvasElement;
	readonly speaking: boolean;
	readonly assetsLoaded: boolean;
	start(timing: AvatarSpeechTiming): Promise<boolean>;
	prepare(plan: SpeechPlan): Promise<PreparedSpeech | null>;
	update(plan: SpeechPlan): boolean;
	warmAssets(): Promise<void>;
	stop(): void;
	dispose(): void;
}

export interface LightSpeechStageConfig {
	manifest: NvaManifest;
	host: HTMLVideoElement;
	loadAsset: (path: string) => Promise<Blob>;
	/** Test seam for decoding frame blobs in headless/jsdom environments. */
	decodeImage?: (
		blob: Blob,
		key: LightSpeechFrameKey,
	) => Promise<CanvasImageSource>;
	/** Test seam for scheduling frame ticks. */
	requestFrame?: (cb: FrameRequestCallback) => number;
	/** Test seam for cancelling frame ticks. */
	cancelFrame?: (id: number) => void;
}

/**
 * True ONLY when the manifest explicitly declares `speech_tier === "light"`
 * and carries a gate-validated `speech_light` asset descriptor.
 * Full or legacy bundles ALWAYS return false (no implicit Full -> Light fallback).
 */
export function hasLightSpeechTier(manifest: NvaManifest): boolean {
	try {
		if (resolveNvaSpeechTier(manifest) !== "light") return false;
		if (!manifest.speech_light) return false;
		const parsed = parseNvaLightSpeechManifest(manifest.speech_light);
		return validateLightTierManifest(parsed).ok;
	} catch {
		return false;
	}
}

/** Maps a frozen SpeechPlan unit to one of the 6 Light sprite frame keys. */
export function speechUnitToLightFrameKey(unit: string): LightSpeechFrameKey {
	switch (unit) {
		case "vowel-open":
			return "a";
		case "vowel-spread":
		case "palatal":
		case "postalveolar":
			return "i";
		case "vowel-mid":
			return "e";
		case "vowel-round":
			return "o";
		case "velar":
		case "glottal":
			return "u";
		default:
			return "closed";
	}
}

/** Picks the Light sprite frame key for `timeSeconds` inside a validated SpeechPlan. */
export function pickLightFrameKeyAtTime(
	plan: SpeechPlan,
	timeSeconds: number,
): LightSpeechFrameKey {
	if (!Number.isFinite(timeSeconds) || timeSeconds < 0) return "closed";
	const tUs = Math.round(timeSeconds * 1_000_000);
	if (tUs >= plan.audio.duration_us) return "closed";
	for (const event of plan.events) {
		if (tUs >= event.start_us && tUs < event.end_us) {
			return speechUnitToLightFrameKey(event.unit);
		}
	}
	return "closed";
}

async function defaultDecodeImage(
	blob: Blob,
	ownedUrls: string[],
	ownedBitmaps: ImageBitmap[],
): Promise<CanvasImageSource> {
	if (typeof createImageBitmap === "function") {
		const bitmap = await createImageBitmap(blob);
		ownedBitmaps.push(bitmap);
		return bitmap;
	}
	const url = URL.createObjectURL(blob);
	ownedUrls.push(url);
	return new Promise<HTMLImageElement>((resolve, reject) => {
		const img = new Image();
		img.onload = () => resolve(img);
		img.onerror = () =>
			reject(new Error("Failed to decode light speech frame"));
		img.src = url;
	});
}

export class LightSpeechStage implements SpeechStageLike {
	readonly canvas: HTMLCanvasElement;
	private readonly ctx: CanvasRenderingContext2D | null;
	private readonly lightManifest: NvaLightSpeechManifest;
	private readonly ownedUrls: string[] = [];
	private readonly ownedBitmaps: ImageBitmap[] = [];
	private framesPromise: Promise<
		Record<LightSpeechFrameKey, CanvasImageSource>
	> | null = null;
	private frames: Record<LightSpeechFrameKey, CanvasImageSource> | null = null;
	private activePlan: SpeechPlan | null = null;
	private activeMode: "aligned" | "browser-timed" | null = null;
	private activeClock: (() => number) | null = null;
	private rafId: number | null = null;
	private generation = 0;
	private disposed = false;

	constructor(private readonly config: LightSpeechStageConfig) {
		if (!hasLightSpeechTier(config.manifest) || !config.manifest.speech_light) {
			throw new Error(
				"LightSpeechStage requires a validated light-tier manifest.",
			);
		}
		this.lightManifest = parseNvaLightSpeechManifest(
			config.manifest.speech_light,
		);
		const doc = config.host.ownerDocument;
		this.canvas = doc.createElement("canvas");
		this.canvas.width = Math.max(1, config.manifest.canvas.width);
		this.canvas.height = Math.max(1, config.manifest.canvas.height);
		this.ctx = this.canvas.getContext("2d", { alpha: true });
	}

	get speaking(): boolean {
		return (
			!this.disposed && this.activePlan !== null && this.activeClock !== null
		);
	}

	get assetsLoaded(): boolean {
		return !this.disposed && this.frames !== null;
	}

	async warmAssets(): Promise<void> {
		if (this.disposed) return;
		await this.loadFrames();
	}

	async start(timing: AvatarSpeechTiming): Promise<boolean> {
		if (typeof timing.clock !== "function") return false;
		const prepared = await this.prepare(timing.plan);
		return prepared ? prepared.play(timing.clock) : false;
	}

	async prepare(plan: SpeechPlan): Promise<PreparedSpeech | null> {
		if (this.disposed) return null;
		const mode = plan?.quality_mode;
		if (mode !== "aligned" && mode !== "browser-timed") return null;
		if (!validateSpeechPlan(plan).ok) return null;

		const generation = ++this.generation;
		this.stopPlaybackOnly();
		try {
			await this.loadFrames();
		} catch {
			return null;
		}
		if (generation !== this.generation || this.disposed) return null;

		let used = false;
		return {
			play: async (clock) => {
				if (used || typeof clock !== "function") return false;
				used = true;
				if (generation !== this.generation || this.disposed) return false;
				this.activePlan = plan;
				this.activeMode = mode;
				this.activeClock = clock;
				this.scheduleTick();
				return true;
			},
		};
	}

	update(plan: SpeechPlan): boolean {
		if (
			this.disposed ||
			!this.speaking ||
			this.activeMode !== "browser-timed" ||
			plan?.quality_mode !== "browser-timed" ||
			!validateSpeechPlan(plan).ok
		) {
			return false;
		}
		this.activePlan = plan;
		return true;
	}

	stop(): void {
		this.generation++;
		this.stopPlaybackOnly();
	}

	dispose(): void {
		if (this.disposed) return;
		this.disposed = true;
		this.stop();
		for (const bitmap of this.ownedBitmaps) {
			try {
				bitmap.close();
			} catch {
				// ignore close errors
			}
		}
		this.ownedBitmaps.length = 0;
		for (const url of this.ownedUrls) {
			URL.revokeObjectURL(url);
		}
		this.ownedUrls.length = 0;
		this.frames = null;
		this.framesPromise = null;
	}

	private stopPlaybackOnly(): void {
		if (this.rafId !== null) {
			const cancel =
				this.config.cancelFrame ?? ((id: number) => cancelAnimationFrame(id));
			cancel(this.rafId);
			this.rafId = null;
		}
		this.activePlan = null;
		this.activeMode = null;
		this.activeClock = null;
	}

	private async loadFrames(): Promise<
		Record<LightSpeechFrameKey, CanvasImageSource>
	> {
		if (this.frames) return this.frames;
		if (!this.framesPromise) {
			this.framesPromise = (async () => {
				const entries = await Promise.all(
					LIGHT_SPEECH_FRAME_KEYS.map(async (key) => {
						const path = this.lightManifest.frames[key];
						const blob = await this.config.loadAsset(path);
						const img = this.config.decodeImage
							? await this.config.decodeImage(blob, key)
							: await defaultDecodeImage(
									blob,
									this.ownedUrls,
									this.ownedBitmaps,
								);
						return [key, img] as const;
					}),
				);
				const loaded = Object.fromEntries(entries) as Record<
					LightSpeechFrameKey,
					CanvasImageSource
				>;
				if (!this.disposed) {
					this.frames = loaded;
				}
				return loaded;
			})();
		}
		return this.framesPromise;
	}

	private scheduleTick(): void {
		const request =
			this.config.requestFrame ??
			((cb: FrameRequestCallback) => requestAnimationFrame(cb));
		this.rafId = request(() => {
			this.rafId = null;
			if (this.disposed || !this.activePlan || !this.activeClock) return;
			const nowSec = this.activeClock();
			if (
				!Number.isFinite(nowSec) ||
				Math.round(nowSec * 1_000_000) >= this.activePlan.audio.duration_us
			) {
				this.renderFrame("closed");
				this.stopPlaybackOnly();
				return;
			}
			const key = pickLightFrameKeyAtTime(this.activePlan, nowSec);
			this.renderFrame(key);
			if (
				!this.disposed &&
				this.activePlan !== null &&
				this.activeClock !== null
			) {
				this.scheduleTick();
			}
		});
	}

	private renderFrame(key: LightSpeechFrameKey): void {
		const ctx = this.ctx;
		if (!ctx) return;
		const { width, height } = this.canvas;
		ctx.clearRect(0, 0, width, height);
		const host = this.config.host;
		if (
			(host.readyState ?? 0) >= 2 &&
			host.videoWidth > 0 &&
			host.videoHeight > 0
		) {
			ctx.drawImage(host, 0, 0, width, height);
		}
		const sprite = this.frames?.[key];
		if (sprite) {
			const box = this.lightManifest.anchor_box;
			ctx.drawImage(sprite, box.x, box.y, box.w, box.h);
		}
	}
}
