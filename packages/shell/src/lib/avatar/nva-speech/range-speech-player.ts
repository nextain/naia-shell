/**
 * Web-mode URL Range speech player for CanonicalSpeechStage (P0-4).
 *
 * Subclasses the byte-identical vendored `SpeechPlayer` so all playback,
 * scheduling, prefetching, caching, compositing, audio/external/audio-clock
 * modes, `stop()`, and `dispose()` execute canonical vendored code.
 *
 * Only bundle verification & atlas source creation are specialized for web
 * mode: instead of downloading and hashing the full 144 MB `speech/atlas.bin`
 * into a Blob, `verifyNonAtlasSpeechBundle` runs vendored
 * `speechMotionFromGenerationResult` (full `validateGenerationResult` +
 * receipt-binding of all `speech_motion` fields + mandatory SHA-256 of all
 * non-atlas assets) and attaches `VerifiedRangeAtlasSource` (extending
 * vendored `SpeechAtlasSource`) which enforces mandatory per-slice SHA-256 on
 * every HTTP 206 Range read.
 */
import { derive, validateManifest } from "./vendor/nva-core.js";
import {
	type SpeechAtlasIndex,
	validateSpeechAtlasIndex,
} from "./vendor/speech-atlas-index.js";
import { SpeechAtlasSource } from "./vendor/speech-atlas-source.js";
import { SpeechVideoCache } from "./vendor/speech-browser-runtime.js";
import {
	type SpeechMotionManifest,
	speechMotionFromGenerationResult,
} from "./vendor/speech-bundle.js";
import { validateSpeechPlan } from "./vendor/speech-plan.js";
import {
	type SpeechLoadInput,
	type SpeechLoadResult,
	SpeechPlayer,
	type SpeechPlayerOptions,
} from "./vendor/speech-player.js";

const SHA256_RE = /^[a-f0-9]{64}$/;

/** True only for HTTP(S) or relative URLs that support browser fetch() HTTP 206 Range requests. */
export function isHttpRangeAtlasUrl(url: string): boolean {
	const trimmed = url.trim();
	if (!trimmed) return false;
	if (/^https?:\/\//i.test(trimmed)) return true;
	// Reject explicit non-HTTP(S) URI schemes (e.g. opfs://, file://, blob:, data:, asset://).
	if (/^[a-z][a-z0-9+.-]*:/i.test(trimmed)) return false;
	return true;
}

export interface RangeSpeechPlayerOptions extends SpeechPlayerOptions {
	/** Resolves the HTTP URL of `speech/atlas.bin` for HTTP 206 Range slicing. */
	resolveAtlasUrl: () => Promise<string>;
	/** Optional fetch implementation override (test seam). */
	fetchImplementation?: typeof globalThis.fetch;
}

interface ReceiptAsset {
	role: string;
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

/** Public instance fields on vendored `SpeechPlayer` used to seed bundle state. */
interface SpeechPlayerInternals {
	canvas: HTMLCanvasElement;
	bodyVideo: HTMLVideoElement | null;
	seedVideos: HTMLVideoElement[];
	usedVideos: WeakSet<HTMLVideoElement>;
	mediaContainer: ParentNode | null;
	videoFactory: () => HTMLVideoElement | null;
	urlApi: {
		createObjectURL(blob: Blob): string;
		revokeObjectURL(url: string): void;
	};
	imageLoader: (blob: Blob) => Promise<unknown>;
	speechVideoCache: SpeechVideoCache | null;
	urls: string[];
	bundleManifest: unknown;
	bundleAssets: Map<string, Blob> | null;
	bundleReady: boolean;
	manifest: unknown;
	assets: Map<string, Blob> | null;
	atlasIndex: SpeechAtlasIndex | null;
	atlasSource: SpeechAtlasSource | null;
	representation: string;
	region: number[];
	neutralHead: { close?: () => void } | null;
	pending: Map<string, Promise<unknown>>;
	onScreenKeys: Set<string>;
	transitionLoadQueue: Promise<unknown>;
	abortController: AbortController;
	disposed: boolean;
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

/**
 * Vendored `SpeechAtlasSource` wrapper that enforces mandatory per-slice
 * SHA-256 verification on every HTTP 206 Range read (fail-closed).
 */
export class VerifiedRangeAtlasSource extends SpeechAtlasSource {
	private readonly sliceHashes = new Map<
		string,
		{ key: string; sha256: string }
	>();

	constructor(
		atlasUrl: string,
		atlasIndex: SpeechAtlasIndex,
		fetchImplementation: typeof globalThis.fetch = globalThis.fetch,
	) {
		super(atlasUrl, fetchImplementation);
		if (!atlasIndex?.entries || typeof atlasIndex.entries !== "object") {
			throw new TypeError("valid speech atlas index entries are required");
		}
		for (const [key, entry] of Object.entries(atlasIndex.entries)) {
			if (typeof entry?.sha256 !== "string" || !SHA256_RE.test(entry.sha256)) {
				throw new TypeError(`missing or invalid sha256 for atlas entry: ${key}`);
			}
			this.sliceHashes.set(`${entry.offset}:${entry.offset + entry.length}`, {
				key,
				sha256: entry.sha256,
			});
		}
	}

	override async read(start: number, end: number): Promise<Blob> {
		const expected = this.sliceHashes.get(`${start}:${end}`);
		if (!expected || !SHA256_RE.test(expected.sha256)) {
			throw new Error(`missing atlas slice sha256 for range ${start}-${end}`);
		}
		const blob = await super.read(start, end);
		const actual = await blobSha256(blob);
		if (actual !== expected.sha256) {
			throw new Error(`speech atlas slice hash mismatch: ${expected.key}`);
		}
		return blob;
	}
}

/**
 * Receipt-bound integrity check for Range mode: runs vendored
 * `speechMotionFromGenerationResult` (which calls `validateGenerationResult`),
 * binds every `speech_motion` field to the receipt, verifies size + SHA-256
 * of every non-atlas asset, and validates `atlasIndex` against the receipt's
 * declared `speech_atlas` byte length. Individual atlas slices are verified
 * on-demand by `VerifiedRangeAtlasSource.read()`.
 */
export async function verifyNonAtlasSpeechBundle(
	speechMotion: SpeechMotionManifest,
	assets: Map<string, Blob>,
): Promise<{
	result: GenerationReceipt;
	atlasIndex: SpeechAtlasIndex;
	atlasBytes: number;
}> {
	if (!speechMotion || typeof speechMotion !== "object")
		throw new TypeError("speech_motion is required");
	if (!assets || typeof assets.get !== "function")
		throw new TypeError("bundle asset map is required");
	const receiptBlob = assets.get(speechMotion.provenance);
	if (!(receiptBlob instanceof Blob))
		throw new Error("generation receipt is missing");
	let result: GenerationReceipt;
	try {
		result = JSON.parse(await receiptBlob.text()) as GenerationReceipt;
	} catch (error) {
		const err = new TypeError("generation receipt is invalid") as TypeError & {
			cause?: unknown;
		};
		err.cause = error;
		throw err;
	}
	const expected = speechMotionFromGenerationResult(result);
	for (const field of [
		"version",
		"representation",
		"inventory_version",
		"neutral_head",
		"atlas",
		"atlas_index",
		"validation_report",
		"quality_report",
		"provenance",
	] as const) {
		if (speechMotion[field] !== expected[field]) {
			throw new Error(`speech_motion ${field} is not receipt-bound`);
		}
	}
	if (expected.representation === "whole-head-layer") {
		if (
			!Array.isArray(speechMotion.region) ||
			!Array.isArray(expected.region) ||
			speechMotion.region.length !== expected.region.length ||
			speechMotion.region.some((val, index) => val !== expected.region![index])
		) {
			throw new Error("speech_motion region is not receipt-bound");
		}
	}
	if (
		!Array.isArray(speechMotion.inventory) ||
		!Array.isArray(expected.inventory) ||
		speechMotion.inventory.length !== expected.inventory.length ||
		speechMotion.inventory.some(
			(unit, index) => unit !== expected.inventory![index],
		)
	) {
		throw new Error("speech_motion inventory is not receipt-bound");
	}

	let atlasBytes = 0;
	for (const asset of result.assets) {
		if (asset.path === expected.atlas) {
			atlasBytes = asset.bytes;
			continue;
		}
		const blob = assets.get(asset.path);
		if (!(blob instanceof Blob) || blob.size !== asset.bytes) {
			throw new Error(`generated asset size mismatch: ${asset.path}`);
		}
		if ((await blobSha256(blob)) !== asset.sha256) {
			throw new Error(`generated asset hash mismatch: ${asset.path}`);
		}
	}
	if (!Number.isSafeInteger(atlasBytes) || atlasBytes <= 0) {
		throw new Error(`generated asset size mismatch: ${expected.atlas}`);
	}

	const indexBlob = requiredAsset(assets, expected.atlas_index);
	const atlasIndex = JSON.parse(await indexBlob.text()) as SpeechAtlasIndex;
	const indexValidation = validateSpeechAtlasIndex(atlasIndex, atlasBytes);
	if (!indexValidation.ok) {
		throw new TypeError(
			`invalid speech atlas index: ${indexValidation.errors.join("; ")}`,
		);
	}
	return { result, atlasIndex, atlasBytes };
}

export class RangeSpeechPlayer extends SpeechPlayer {
	private readonly resolveAtlasUrl: () => Promise<string>;
	private readonly fetchImplementation: typeof globalThis.fetch;
	private rangePrepareQueue: Promise<unknown> = Promise.resolve();

	constructor(options: RangeSpeechPlayerOptions) {
		super(options);
		this.resolveAtlasUrl = options.resolveAtlasUrl;
		this.fetchImplementation = options.fetchImplementation ?? globalThis.fetch;
	}

	private get internals(): SpeechPlayerInternals {
		return this as unknown as SpeechPlayerInternals;
	}

	private serializeRangePrepare<T>(operation: () => Promise<T>): Promise<T> {
		const result = this.rangePrepareQueue.then(operation, operation);
		this.rangePrepareQueue = result.catch(() => {});
		return result;
	}

	override load(
		input: SpeechLoadInput & { audioBlob: Blob },
	): Promise<SpeechLoadResult> {
		return this.serializeRangePrepare(async () => {
			if (this.internals.disposed) throw new Error("SpeechPlayer is disposed");
			if (input.plan?.quality_mode !== "aligned")
				throw new TypeError("audio playback requires an aligned SpeechPlan");
			if (!(input.audioBlob instanceof Blob) || input.audioBlob.size === 0)
				throw new TypeError("non-empty audio Blob is required");
			await this.ensureRangeBundle(input);
			return super.load(input);
		});
	}

	override loadExternal(input: SpeechLoadInput): Promise<SpeechLoadResult> {
		return this.serializeRangePrepare(async () => {
			if (this.internals.disposed) throw new Error("SpeechPlayer is disposed");
			if (input.plan?.quality_mode !== "browser-timed")
				throw new TypeError(
					"external browser clock requires a browser-timed SpeechPlan",
				);
			await this.ensureRangeBundle(input);
			return super.loadExternal(input);
		});
	}

	override loadAudioClock(input: SpeechLoadInput): Promise<SpeechLoadResult> {
		return this.serializeRangePrepare(async () => {
			if (this.internals.disposed) throw new Error("SpeechPlayer is disposed");
			if (input.plan?.quality_mode !== "aligned")
				throw new TypeError(
					"audio clock playback requires an aligned SpeechPlan",
				);
			await this.ensureRangeBundle(input);
			return super.loadAudioClock(input);
		});
	}

	private async ensureRangeBundle({
		manifest: rawManifest,
		assets,
		plan,
	}: SpeechLoadInput): Promise<void> {
		const planValidation = validateSpeechPlan(plan);
		if (!planValidation.ok) {
			throw new TypeError(
				`invalid SpeechPlan: ${planValidation.errors.join("; ")}`,
			);
		}
		const self = this.internals;
		if (
			self.bundleReady &&
			self.bundleManifest === rawManifest &&
			self.bundleAssets === assets
		) {
			return;
		}

		this.stop("cancel");
		await self.transitionLoadQueue.catch(() => {});
		this.throwIfDisposed();
		self.onScreenKeys.clear();
		this.releasePreviousBundleMedia();

		const manifest = rawManifest as ManifestLike;
		const speech = manifest?.speech_motion;
		if (!speech) throw new Error("NVA has no speech_motion extension");
		// If the caller already supplied the atlas Blob (e.g. OPFS archive fallback),
		// let vendored SpeechPlayer verify the full bundle and read from the local Blob.
		if (assets.get(speech.atlas) instanceof Blob) {
			return;
		}
		const clipFiles = [...new Set([...assets.keys(), speech.atlas])];
		const manifestValidation = validateManifest(rawManifest, { clipFiles });
		if (!manifestValidation.ok) {
			throw new TypeError(
				`invalid NVA: ${manifestValidation.errors.join("; ")}`,
			);
		}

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
			) {
				throw new Error("talking animation requires ditto_region");
			}
			region = talking.ditto_region;
		}

		const { atlasIndex } = await verifyNonAtlasSpeechBundle(speech, assets);
		this.throwIfDisposed();

		const atlasUrl = await this.resolveAtlasUrl();
		this.throwIfDisposed();
		if (typeof atlasUrl !== "string" || !isHttpRangeAtlasUrl(atlasUrl)) {
			throw new TypeError(
				"speech atlas URL must be HTTP(S) or relative for Range reads",
			);
		}

		const atlasSource = new VerifiedRangeAtlasSource(
			atlasUrl,
			atlasIndex,
			this.fetchImplementation,
		);

		self.manifest = rawManifest;
		self.assets = assets;
		self.atlasIndex = atlasIndex;
		self.atlasSource = atlasSource;
		self.representation = representation;
		self.region = region;
		self.canvas.width = manifest.canvas.width;
		self.canvas.height = manifest.canvas.height;

		const neutralHead = (await self.imageLoader.call(
			globalThis,
			requiredAsset(assets, speech.neutral_head),
		)) as { close?: () => void };
		this.throwIfDisposed();
		self.neutralHead = neutralHead;

		const bodyVideo = this.allocateVideo();
		const bodyUrl = this.trackObjectUrl(requiredAsset(assets, talking.clip));
		bodyVideo.preload = "auto";
		bodyVideo.muted = true;
		bodyVideo.loop = true;
		bodyVideo.playsInline = true;
		self.bodyVideo = bodyVideo;
		bodyVideo.src = bodyUrl;
		await waitForMedia(bodyVideo, "loadeddata", self.abortController.signal);
		this.throwIfDisposed();

		const entryCount = Object.keys(atlasIndex.entries).length;
		self.speechVideoCache = new SpeechVideoCache({
			videoFactory: () => this.allocateVideo(),
			activateVideo: (video) => self.mediaContainer?.append?.(video),
			urlApi: self.urlApi,
			maxEntries: Math.max(1, entryCount),
			maxActiveEntries: Math.min(3, Math.max(1, entryCount)),
			isProtected: (key) => self.onScreenKeys.has(key),
		});
		self.bundleManifest = rawManifest;
		self.bundleAssets = assets;
		self.bundleReady = true;
	}

	private throwIfDisposed(): void {
		if (this.internals.disposed) throw abortError();
	}

	private trackObjectUrl(blob: Blob): string {
		const url = this.internals.urlApi.createObjectURL(blob);
		this.internals.urls.push(url);
		return url;
	}

	private allocateVideo(): HTMLVideoElement {
		const self = this.internals;
		while (self.seedVideos.length) {
			const video = self.seedVideos.shift()!;
			if (self.usedVideos.has(video)) continue;
			self.usedVideos.add(video);
			return video;
		}
		const video = self.videoFactory();
		if (!video || self.usedVideos.has(video)) {
			throw new TypeError("videoFactory must return a new video element");
		}
		self.usedVideos.add(video);
		return video;
	}

	private releasePreviousBundleMedia(): void {
		const self = this.internals;
		for (const url of self.urls.splice(0)) self.urlApi.revokeObjectURL(url);
		self.speechVideoCache?.dispose();
		self.speechVideoCache = null;
		if (self.bodyVideo && self.usedVideos.has(self.bodyVideo)) {
			self.bodyVideo.pause?.();
			self.bodyVideo.remove?.();
		}
		self.neutralHead?.close?.();
		self.neutralHead = null;
		self.bodyVideo = null;
		self.bundleManifest = null;
		self.bundleAssets = null;
		self.bundleReady = false;
		self.manifest = null;
		self.assets = null;
		self.atlasIndex = null;
		self.atlasSource = null;
		self.pending.clear();
		self.onScreenKeys.clear();
	}
}
