import type { NvaManifest } from "../../nva";
import type { SpeechStageLike } from "./light-speech-stage";
import type { AvatarSpeechTiming, PreparedSpeech, SpeechEmotionOptions, SpeechPlan } from "./speech-timing";
import { validateSpeechPlan } from "./vendor/speech-plan.js";
import { expressiveSpec, expressiveUnitAt, loadExpressiveFrames, type ExpressiveSpec } from "./expressive-core";

type Frames = Awaited<ReturnType<typeof loadExpressiveFrames>>;
type Config = {
	manifest: NvaManifest;
	host: HTMLVideoElement;
	loadAsset: (path: string) => Promise<Blob>;
};

export class ExpressiveSpeechStage implements SpeechStageLike {
	readonly canvas: HTMLCanvasElement;
	private readonly ctx: CanvasRenderingContext2D;
	private readonly spec: ExpressiveSpec;
	private readonly abort = new AbortController();
	private loading: Promise<Frames> | null = null;
	private frames: Frames | null = null;
	private plan: SpeechPlan | null = null;
	private raf: number | null = null;
	private generation = 0;

	constructor(private readonly config: Config) {
		const spec = expressiveSpec(config.manifest);
		if (!spec) throw new Error("Missing expressive speech bundle");
		this.spec = spec;
		this.canvas = config.host.ownerDocument.createElement("canvas");
		this.canvas.width = spec.width;
		this.canvas.height = spec.height;
		const ctx = this.canvas.getContext("2d", { alpha: true });
		if (!ctx) throw new Error("Canvas unavailable");
		this.ctx = ctx;
	}

	get speaking() { return !!this.plan; }
	get assetsLoaded() { return !!this.frames; }

	async warmAssets(): Promise<void> {
		const signal = this.abort.signal;
		if (signal.aborted || this.frames) return;
		const pending = this.loading ??= loadExpressiveFrames(this.spec, this.config.loadAsset, signal);
		try {
			const frames = await pending;
			if (!signal.aborted) this.frames = frames;
		} catch (error) {
			// The shell prewarms without awaiting. A switch disposes this stage
			// while a sprite is loading. Only consume this stage's own abort.
			if (!signal.aborted || error !== signal.reason) throw error;
		} finally {
			if (this.loading === pending) this.loading = null;
		}
	}

	async start(timing: AvatarSpeechTiming): Promise<boolean> {
		if (typeof timing.clock !== "function") return false;
		const ready = await this.prepare(timing.plan, timing);
		return ready ? ready.play(timing.clock) : false;
	}

	async prepare(plan: SpeechPlan, expression: SpeechEmotionOptions = {}): Promise<PreparedSpeech | null> {
		if (this.abort.signal.aborted || !plan ||
			(plan.quality_mode !== "aligned" && plan.quality_mode !== "browser-timed") ||
			!validateSpeechPlan(plan).ok) return null;
		this.stop();
		const pinned = { emotion: expression.emotion, intensity: expression.intensity };
		const token = this.generation;
		try { await this.warmAssets(); } catch { return null; }
		if (!this.frames || this.generation !== token) return null;
		let used = false;
		return {
			play: async (clock) => {
				if (used || this.generation !== token || !this.frames || typeof clock !== "function") return false;
				used = true;
				this.plan = plan;
				const tick = () => {
					if (this.generation !== token || !this.plan || !this.frames) return;
					try {
						const t = clock();
						if (this.generation !== token || !this.plan || !this.frames) return;
						this.frames.paint(this.ctx, expressiveUnitAt(this.plan.events, t), false, pinned);
						this.raf = requestAnimationFrame(tick);
					} catch {
						if (token === this.generation) this.stop();
					}
				};
				tick();
				return this.speaking && token === this.generation;
			},
		};
	}

	update(plan: SpeechPlan): boolean {
		if (this.plan?.quality_mode !== "browser-timed" || plan?.quality_mode !== "browser-timed" ||
			!validateSpeechPlan(plan).ok) return false;
		this.plan = plan;
		return true;
	}

	stop(): void {
		this.generation++;
		if (this.raf !== null) cancelAnimationFrame(this.raf);
		this.raf = null;
		this.plan = null;
	}

	dispose(): void {
		if (this.abort.signal.aborted) return;
		this.stop();
		this.abort.abort();
		this.frames = null;
		this.loading = null;
		this.canvas.width = this.canvas.height = 0;
	}
}
