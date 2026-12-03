/**
 * Web-mode URL Range speech player for CanonicalSpeechStage (P0-4).
 *
 * Uses the vendored `SpeechAtlasSource(atlasUrl)` HTTP 206 Range reader so web
 * browsers (especially iOS/iPadOS Safari) never download or hash the full
 * 144 MB `speech/atlas.bin` into a Blob + ArrayBuffer in memory.
 *
 * All verification, scheduling, caching, and blending delegate to the
 * byte-identical vendored modules under `./vendor/`.
 */
import type { SpeechPlayerLike } from "./canonical-speech-stage";
import type { SpeechPlan } from "./speech-timing";
import { derive, validateManifest } from "./vendor/nva-core.js";
import {
	type SpeechAtlasIndex,
	validateSpeechAtlasIndex,
} from "./vendor/speech-atlas-index.js";
import { SpeechAtlasSource } from "./vendor/speech-atlas-source.js";
import {
	SpeechVideoCache,
	drawBlendedFactorizedSpeechFrame,
	drawBlendedWholeHeadSpeechFrame,
} from "./vendor/speech-browser-runtime.js";
import type { SpeechMotionManifest } from "./vendor/speech-bundle.js";
import { validateSpeechPlan } from "./vendor/speech-plan.js";
import type { SpeechPlayerOptions } from "./vendor/speech-player.js";
import {
	type SpeechSchedule,
	SpeechPlaybackState,
	buildSpeechSchedule,
	prefetchSpeechRanges,
	resolveSpeechLayers,
} from "./vendor/speech-runtime.js";

export interface RangeSpeechPlayerOptions extends SpeechPlayerOptions {
	/** Resolves the HTTP URL of `speech/atlas.bin` for HTTP 206 Range slicing. */
	resolveAtlasUrl: () => Promise<string>;
	/** Optional fetch implementation override (test seam). */
	fetchImplementation?: typeof globalThis.fetch;
}

interface ReceiptAsset {
	path: string;
	bytes: number;
	sha256: string;
}

interface GenerationReceipt {
	assets: ReceiptAsset[];
}

interface ManifestLike {
	canvas: { width: number; height: number };
	speech_motion?: SpeechMotionManifest;
}

async function blobSha256(blob: Blob): Promise<string> {
	const digest = await globalThis.crypto.subtle.digest(
		"SHA-256",
		await blob.arrayBuffer(),
	);
	return [...new Uint8Array(digest)]
		.map((byte) => byte.toString(16).padStart(2, "0"))
		.join("");
}

function requiredAsset(assets: Map<string, Blob>, path: string): Blob {
	const blob = assets?.get?.(path);
	if (!(blob instanceof Blob) || blob.size === 0)
		throw new Error(`missing NVA asset: ${path}`);
	return blob;
}

function abortError(): Error {
	const error = new Error("SpeechPlayer was disposed during preparation");
	error.name = "AbortError";
	return error;
}

function waitForMedia(
	element: HTMLMediaElement,
	event = "loadeddata",
	signal?: AbortSignal,
): Promise<void> {
	return new Promise((resolve, reject) => {
		const cleanup = () => {
			element.removeEventListener(event, loaded);
			element.removeEventListener("error", failed);
			signal?.removeEventListener("abort", aborted);
		};
		const loaded = () => {
			cleanup();
			resolve();
		};
		const failed = () => {
			cleanup();
			reject(new Error("NVA media decode failed"));
		};
		const aborted = () => {
			cleanup();
			reject(abortError());
		};
		if (signal?.aborted) return aborted();
		element.addEventListener(event, loaded, { once: true });
		element.addEventListener("error", failed, { once: true });
		signal?.addEventListener("abort", aborted, { once: true });
		element.load();
	});
}

export class RangeSpeechPlayer implements SpeechPlayerLike {
	state: "empty" | "loading" | "ready" | "speaking" | "disposed" = "empty";
	mode: "external" | "audio-clock" | null = null;

	private readonly canvas: HTMLCanvasElement;
	private readonly context: CanvasRenderingContext2D;
	private readonly seedVideos: HTMLVideoElement[];
	private readonly usedVideos = new WeakSet<HTMLVideoElement>();
	private readonly mediaContainer: ParentNode | null;
	private readonly videoFactory: () => HTMLVideoElement | null;
	private readonly urlApi: {
		createObjectURL(blob: Blob): string;
		revokeObjectURL(url: string): void;
	};
	private readonly imageLoader: (blob: Blob) => Promise<unknown>;
	private readonly requestFrame: (callback: () => void) => number;
	private readonly cancelFrame: (handle: number) => void;
	private readonly resolveAtlasUrl: () => Promise<string>;
	private readonly fetchImplementation: typeof globalThis.fetch;
	private readonly playbackState: SpeechPlaybackState;

	private bodyVideo: HTMLVideoElement | null = null;
	private neutralHead: { close?: () => void } | null = null;
	private speechVideoCache: SpeechVideoCache | null = null;
	private urls: string[] = [];
	private bundleManifest: unknown = null;
	private bundleAssets: Map<string, Blob> | null = null;
	private bundleReady = false;
	private manifest: ManifestLike | null = null;
	private atlasIndex: SpeechAtlasIndex | null = null;
	private atlasSource: SpeechAtlasSource | null = null;
	private representation = "factorized-difference-layer";
	private region: number[] = [];
	private schedule: SpeechSchedule | null = null;
	private pending = new Map<string, Promise<HTMLVideoElement | null>>();
	private onScreenKeys = new Set<string>();
	private transitionLoadQueue: Promise<unknown> = Promise.resolve();
	private prepareQueue: Promise<unknown> = Promise.resolve();
	private abortController = new AbortController();
	private disposed = false;
	private frameHandle: number | null = null;
	private token: object | null = null;
	private externalClock: (() => number) | null = null;

	constructor(options: RangeSpeechPlayerOptions) {
		const {
			canvas,
			bodyVideo,
			speechVideos,
			urlApi = globalThis.URL,
			imageLoader = globalThis.createImageBitmap,
			videoFactory,
			requestFrame = (callback) => globalThis.requestAnimationFrame(callback),
			cancelFrame = (handle) => globalThis.cancelAnimationFrame(handle),
			resolveAtlasUrl,
			fetchImplementation = globalThis.fetch,
		} = options;
		if (!canvas || !bodyVideo)
			throw new TypeError("canvas and bodyVideo are required");
		const context = canvas.getContext("2d", { alpha: true });
		if (!context) throw new TypeError("canvas must provide a 2D context");
		this.canvas = canvas;
		this.context = context;
		this.seedVideos = [
			bodyVideo,
			...(Array.isArray(speechVideos) ? speechVideos : []),
		].filter(Boolean);
		this.mediaContainer =
			bodyVideo.parentNode ||
			this.seedVideos.find((v) => v.parentNode)?.parentNode ||
			null;
		this.videoFactory =
			videoFactory ||
			(() => {
				const doc = bodyVideo.ownerDocument || globalThis.document;
				if (typeof doc?.createElement !== "function") return null;
				const video = doc.createElement("video");
				video.muted = true;
				video.playsInline = true;
				video.preload = "auto";
				if (video.style) video.style.display = "none";
				this.mediaContainer?.append?.(video);
				return video;
			});
		this.urlApi = urlApi;
		this.imageLoader = imageLoader;
		this.requestFrame = requestFrame;
		this.cancelFrame = cancelFrame;
		this.resolveAtlasUrl = resolveAtlasUrl;
		this.fetchImplementation = fetchImplementation;
		this.playbackState = new SpeechPlaybackState(
			() => this.state,
			(next) => {
				this.state = next as RangeSpeechPlayer["state"];
			},
		);
	}

	loadExternal(input: {
		manifest: unknown;
		assets: Map<string, Blob>;
		plan: SpeechPlan;
	}): Promise<{ quality_mode: SpeechPlan["quality_mode"]; transitions: number }> {
		return this.serializePrepare(() => this.loadExternalImpl(input));
	}

	loadAudioClock(input: {
		manifest: unknown;
		assets: Map<string, Blob>;
		plan: SpeechPlan;
	}): Promise<{ quality_mode: SpeechPlan["quality_mode"]; transitions: number }> {
		return this.serializePrepare(() => this.loadAudioClockImpl(input));
	}

	updateExternalPlan(plan: SpeechPlan): {
		quality_mode: SpeechPlan["quality_mode"];
		transitions: number;
	} {
		if (
			this.mode !== "external" ||
			(this.state !== "ready" && this.state !== "speaking")
		)
			throw new Error("SpeechPlayer is not loaded for browser TTS playback");
		if (plan?.quality_mode !== "browser-timed")
			throw new TypeError(
				"external browser clock requires a browser-timed SpeechPlan",
			);
		const planValidation = validateSpeechPlan(plan);
		if (!planValidation.ok)
			throw new TypeError(
				`invalid SpeechPlan: ${planValidation.errors.join("; ")}`,
			);
		const schedule = buildSpeechSchedule(plan, {
			availableKeys: Object.keys(this.atlasIndex?.entries ?? {}),
		});
		this.schedule = schedule;
		return {
			quality_mode: plan.quality_mode,
			transitions: schedule.transitions.length,
		};
	}

	async playExternal(clock: () => number): Promise<void> {
		if (this.mode !== "external" && this.state === "ready")
			throw new Error("SpeechPlayer is not loaded for browser TTS playback");
		return this.playWithClock(clock);
	}

	async playAudioClock(clock: () => number): Promise<void> {
		if (this.mode !== "audio-clock" && this.state === "ready")
			throw new Error("SpeechPlayer is not loaded for audio clock playback");
		return this.playWithClock(clock);
	}

	stop(outcome: "complete" | "cancel" | "error" = "cancel"): void {
		if (this.frameHandle !== null) this.cancelFrame(this.frameHandle);
		this.frameHandle = null;
		this.bodyVideo?.pause?.();
		if (this.token) this.playbackState.settle(this.token, outcome);
		this.token = null;
		this.externalClock = null;
		if (this.state === "speaking") this.state = "ready";
	}

	dispose(): void {
		if (this.disposed) return;
		this.disposed = true;
		this.abortController.abort();
		this.stop("cancel");
		this.releaseMedia();
		this.state = "disposed";
	}

	private serializePrepare<T>(operation: () => Promise<T>): Promise<T> {
		const result = this.prepareQueue.then(operation, operation);
		this.prepareQueue = result.catch(() => {});
		return result;
	}

	private async loadExternalImpl(input: {
		manifest: unknown;
		assets: Map<string, Blob>;
		plan: SpeechPlan;
	}) {
		if (this.disposed) throw new Error("SpeechPlayer is disposed");
		if (input.plan?.quality_mode !== "browser-timed")
			throw new TypeError(
				"external browser clock requires a browser-timed SpeechPlan",
			);
		await this.loadMotion(input);
		this.throwIfDisposed();
		this.mode = "external";
		this.state = "ready";
		this.draw();
		return {
			quality_mode: input.plan.quality_mode,
			transitions: this.schedule?.transitions.length ?? 0,
		};
	}

	private async loadAudioClockImpl(input: {
		manifest: unknown;
		assets: Map<string, Blob>;
		plan: SpeechPlan;
	}) {
		if (this.disposed) throw new Error("SpeechPlayer is disposed");
		if (input.plan?.quality_mode !== "aligned")
			throw new TypeError("audio clock playback requires an aligned SpeechPlan");
		await this.loadMotion(input);
		this.throwIfDisposed();
		this.mode = "audio-clock";
		this.state = "ready";
		this.draw();
		return {
			quality_mode: input.plan.quality_mode,
			transitions: this.schedule?.transitions.length ?? 0,
		};
	}

	private async loadMotion({
		manifest: rawManifest,
		assets,
		plan,
	}: {
		manifest: unknown;
		assets: Map<string, Blob>;
		plan: SpeechPlan;
	}): Promise<void> {
		this.stop("cancel");
		this.mode = null;
		this.state = "loading";
		const planValidation = validateSpeechPlan(plan);
		if (!planValidation.ok)
			throw new TypeError(
				`invalid SpeechPlan: ${planValidation.errors.join("; ")}`,
			);

		await this.transitionLoadQueue.catch(() => {});
		this.throwIfDisposed();
		this.onScreenKeys.clear();
		const manifest = rawManifest as ManifestLike;
		const sameBundle =
			this.bundleReady &&
			this.bundleManifest === rawManifest &&
			this.bundleAssets === assets;

		if (!sameBundle) {
			this.releaseMedia();
			const speech = manifest.speech_motion;
			if (!speech) throw new Error("NVA has no speech_motion extension");
			const clipFiles = [...new Set([...assets.keys(), speech.atlas])];
			const manifestValidation = validateManifest(rawManifest, { clipFiles });
			if (!manifestValidation.ok)
				throw new TypeError(
					`invalid NVA: ${manifestValidation.errors.join("; ")}`,
				);

			const derived = derive(rawManifest);
			const talking = derived.talking;
			if (!talking) throw new Error("talking animation is required");

			const representation =
				speech.representation || "factorized-difference-layer";
			let region: number[];
			if (representation === "whole-head-layer") {
				region = speech.region ?? [];
			} else {
				if (
					!Array.isArray(talking.ditto_region) ||
					talking.ditto_region.length !== 4
				)
					throw new Error("talking animation requires ditto_region");
				region = talking.ditto_region;
			}

			const { atlasIndex, atlasBytes } = await this.verifyNonAtlasBundle(
				speech,
				assets,
			);
			this.throwIfDisposed();
			const indexValidation = validateSpeechAtlasIndex(atlasIndex, atlasBytes);
			if (!indexValidation.ok)
				throw new TypeError(
					`invalid speech atlas index: ${indexValidation.errors.join("; ")}`,
				);

			const atlasUrl = await this.resolveAtlasUrl();
			this.throwIfDisposed();

			this.manifest = manifest;
			this.atlasIndex = atlasIndex;
			this.atlasSource = new SpeechAtlasSource(
				atlasUrl,
				this.fetchImplementation,
			);
			this.representation = representation;
			this.region = region;
			this.canvas.width = manifest.canvas.width;
			this.canvas.height = manifest.canvas.height;
			this.neutralHead = (await this.imageLoader.call(
				globalThis,
				requiredAsset(assets, speech.neutral_head),
			)) as { close?: () => void };
			this.throwIfDisposed();

			const bodyVideo = this.newVideo();
			const bodyUrl = this.objectUrl(requiredAsset(assets, talking.clip));
			bodyVideo.preload = "auto";
			bodyVideo.muted = true;
			bodyVideo.loop = true;
			bodyVideo.playsInline = true;
			this.bodyVideo = bodyVideo;
			bodyVideo.src = bodyUrl;
			await waitForMedia(bodyVideo, "loadeddata", this.abortController.signal);
			this.throwIfDisposed();

			const entryCount = Object.keys(atlasIndex.entries).length;
			this.speechVideoCache = new SpeechVideoCache({
				videoFactory: () => this.newVideo(),
				activateVideo: (video) => this.mediaContainer?.append?.(video),
				urlApi: this.urlApi,
				maxEntries: Math.max(1, entryCount),
				maxActiveEntries: Math.min(3, Math.max(1, entryCount)),
				isProtected: (key) => this.onScreenKeys.has(key),
			});
			this.bundleManifest = rawManifest;
			this.bundleAssets = assets;
			this.bundleReady = true;
		} else {
			this.manifest = manifest;
		}

		const atlasIndex = this.atlasIndex!;
		this.schedule = buildSpeechSchedule(plan, {
			availableKeys: Object.keys(atlasIndex.entries),
		});
		for (const range of prefetchSpeechRanges(this.schedule, atlasIndex)) {
			const index = this.schedule.transitions.findIndex(
				(item) => item.key === range.key,
			);
			if (index >= 0) await this.ensureTransition(index);
		}
	}

	private async verifyNonAtlasBundle(
		speech: SpeechMotionManifest,
		assets: Map<string, Blob>,
	): Promise<{ atlasIndex: SpeechAtlasIndex; atlasBytes: number }> {
		const receiptBlob = assets.get(speech.provenance);
		if (!(receiptBlob instanceof Blob))
			throw new Error("generation receipt is missing");
		let receipt: GenerationReceipt;
		try {
			receipt = JSON.parse(await receiptBlob.text()) as GenerationReceipt;
		} catch {
			throw new TypeError("generation receipt is invalid");
		}
		if (!Array.isArray(receipt?.assets))
			throw new TypeError("generation receipt assets missing");

		let atlasBytes = 0;
		for (const asset of receipt.assets) {
			if (asset.path === speech.atlas) {
				atlasBytes = asset.bytes;
				continue;
			}
			const blob = assets.get(asset.path);
			if (!(blob instanceof Blob) || blob.size !== asset.bytes)
				throw new Error(`generated asset size mismatch: ${asset.path}`);
			if (
				typeof globalThis.crypto?.subtle?.digest === "function" &&
				(await blobSha256(blob)) !== asset.sha256
			) {
				throw new Error(`generated asset hash mismatch: ${asset.path}`);
			}
		}
		const indexBlob = requiredAsset(assets, speech.atlas_index);
		const atlasIndex = JSON.parse(await indexBlob.text()) as SpeechAtlasIndex;
		if (!(atlasBytes > 0)) {
			atlasBytes = Object.values(atlasIndex.entries ?? {}).reduce(
				(max, entry) => Math.max(max, entry.offset + entry.length),
				0,
			);
		}
		return { atlasIndex, atlasBytes };
	}

	private async playWithClock(clock: () => number): Promise<void> {
		if (this.state !== "ready") throw new Error("SpeechPlayer is not ready");
		if (typeof clock !== "function")
			throw new TypeError("external clock function is required");
		this.externalClock = clock;
		this.token = this.playbackState.begin("speaking");
		if (this.bodyVideo) this.bodyVideo.currentTime = 0;
		try {
			await this.bodyVideo?.play();
			this.tick();
		} catch (error) {
			this.stop("error");
			throw error;
		}
	}

	private objectUrl(blob: Blob): string {
		const url = this.urlApi.createObjectURL(blob);
		this.urls.push(url);
		return url;
	}

	private releaseMedia(): void {
		for (const url of this.urls.splice(0)) this.urlApi.revokeObjectURL(url);
		this.speechVideoCache?.dispose();
		this.speechVideoCache = null;
		if (this.bodyVideo && this.usedVideos.has(this.bodyVideo)) {
			this.bodyVideo.pause?.();
			this.bodyVideo.remove?.();
		}
		this.neutralHead?.close?.();
		this.neutralHead = null;
		this.bodyVideo = null;
		this.bundleManifest = null;
		this.bundleAssets = null;
		this.bundleReady = false;
		this.manifest = null;
		this.atlasIndex = null;
		this.atlasSource = null;
		this.pending.clear();
		this.onScreenKeys.clear();
	}

	private newVideo(): HTMLVideoElement {
		while (this.seedVideos.length) {
			const video = this.seedVideos.shift()!;
			if (this.usedVideos.has(video)) continue;
			this.usedVideos.add(video);
			return video;
		}
		const video = this.videoFactory();
		if (!video || this.usedVideos.has(video))
			throw new TypeError("videoFactory must return a new video element");
		this.usedVideos.add(video);
		return video;
	}

	private async ensureTransition(
		index: number,
	): Promise<HTMLVideoElement | null> {
		const transition = this.schedule?.transitions[index];
		if (!transition || !this.speechVideoCache || !this.atlasIndex || !this.atlasSource)
			return null;
		const cached = this.speechVideoCache.get(transition.key);
		if (cached) return cached;
		if (this.pending.has(transition.key))
			return this.pending.get(transition.key)!;
		const entry = this.atlasIndex.entries[transition.key];
		const load = this.transitionLoadQueue.then(async () => {
			if (!this.speechVideoCache || !this.atlasSource) return null;
			const alreadyLoaded = this.speechVideoCache.get(transition.key);
			if (alreadyLoaded) return alreadyLoaded;
			if (!this.speechVideoCache.canLoad(transition.key)) return null;
			const blob = await this.atlasSource.read(
				entry.offset,
				entry.offset + entry.length,
			);
			this.throwIfDisposed();
			if (
				entry.sha256 &&
				typeof globalThis.crypto?.subtle?.digest === "function" &&
				(await blobSha256(blob)) !== entry.sha256
			) {
				throw new Error(`speech atlas slice hash mismatch: ${transition.key}`);
			}
			return this.speechVideoCache.load(transition.key, blob);
		});
		const promise = load.finally(() => {
			this.pending.delete(transition.key);
		});
		this.pending.set(transition.key, promise);
		this.transitionLoadQueue = promise.catch(() => {});
		return promise;
	}

	private throwIfDisposed(): void {
		if (this.disposed) throw abortError();
	}

	private tick(): void {
		if (this.state !== "speaking") return;
		this.draw();
		this.frameHandle = this.requestFrame(() => this.tick());
	}

	private draw(): void {
		if (!this.manifest || !this.bodyVideo || !this.schedule) return;
		if (this.bodyVideo.readyState < 2) return;
		const seconds = this.externalClock?.() || 0;
		const timeUs = Math.min(
			this.schedule.duration_us,
			Math.max(0, Math.round(seconds * 1_000_000)),
		);
		const resolved = resolveSpeechLayers(this.schedule, timeUs);
		this.onScreenKeys = new Set(resolved.map((layer) => layer.key));
		this.context.clearRect(0, 0, this.canvas.width, this.canvas.height);
		this.context.drawImage(
			this.bodyVideo,
			0,
			0,
			this.canvas.width,
			this.canvas.height,
		);
		const readyLayers: Array<{ image: HTMLVideoElement; opacity: number }> = [];
		for (const layer of resolved) {
			let video: HTMLVideoElement | undefined;
			try {
				video = this.speechVideoCache?.get(layer.key);
			} catch {
				this.stop("error");
				return;
			}
			if (!video) {
				void this.ensureTransition(layer.index).catch(() =>
					this.stop("error"),
				);
				continue;
			}
			const targetTime = layer.frame / 25;
			if (Math.abs((video.currentTime || 0) - targetTime) > 0.005)
				video.currentTime = targetTime;
			readyLayers.push({ image: video, opacity: layer.opacity });
		}
		if (this.representation === "whole-head-layer") {
			drawBlendedWholeHeadSpeechFrame(
				this.context,
				this.neutralHead,
				readyLayers,
				this.region,
			);
		} else {
			drawBlendedFactorizedSpeechFrame(
				this.context,
				this.neutralHead,
				readyLayers,
				this.region,
			);
		}

		const current = resolved[0]?.index;
		if (resolved.length === 1 && Number.isInteger(current)) {
			void this.ensureTransition(
				Math.min(current + 1, this.schedule.transitions.length - 1),
			).catch(() => this.stop("error"));
		}
	}
}
