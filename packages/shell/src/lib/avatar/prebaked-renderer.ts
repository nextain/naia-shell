import { ExpressiveSpeechStage } from "./nva-speech/expressive-stage";
import type { EmotionName } from "../vrm/expression";
import { Logger } from "../logger";
import {
	type NvaManifest,
	defaultClipOf,
	findPrebakedSpeech,
	normalizeNvaRelativePath,
	normalizeNvaStackedAlphaClips,
} from "../nva";
import {
	MOBILE_MIN_FRAME_INTERVAL_MS,
	avatarSmoothingQuality,
	isMobileAvatarMode,
} from "./avatar-perf";
import type {
	AvatarPlaybackOptions,
	AvatarSpeechRenderer,
} from "./avatar-renderer";
import type { NvaGestureAction } from "./camera-actions";
import { NvaChromakeyGL } from "./nva-chromakey-gl";
import { animKind } from "./nva-core";
import {
	type MotionSpec,
	drawWithMotion,
	parseMotionSpec,
	resolveChestY,
} from "./nva-procedural-motion";
import {
	CanonicalSpeechStage,
	hasCanonicalSpeechMotion,
} from "./nva-speech/canonical-speech-stage";
import {
	LightSpeechStage,
	type SpeechStageLike,
	hasLightSpeechTier,
} from "./nva-speech/light-speech-stage";
import {
	type NvaSpeechTier,
	resolveNvaSpeechTier,
} from "./nva-speech/speech-tier-schema";
import {
	type AvatarSpeechTiming,
	type PreparedSpeech,
	type SpeechEmotionOptions,
	type SpeechPlan,
	normalizeSpeechEmotion,
} from "./nva-speech/speech-timing";
import { takePrewarmedSpeechAsset } from "./nva-speech/speech-asset-prewarm";
import {
	isStackedAlphaClipUrl,
	isStackedAlphaVideoElement,
	isWebKitWithoutVp9Alpha,
	markVideoStackedAlpha,
	resolveNvaClipKeyColor,
	shouldUseStackedAlpha,
} from "./nva-stacked-alpha";
import { NvaStackedAlphaGL } from "./nva-stacked-alpha-gl";
import { isNarrowPortraitScreen, isWebMode } from "../web-runtime/web-assets";

const WEB_CLIP_RETRY_DELAY_MS = 300;
// A decoder that never starts (play() neither resolves nor rejects) must not
// hang the avatar in loading mode: fail the clip so the next source — or the
// error fallback — takes over.
const NVA_DECODER_START_TIMEOUT_MS = 8000;

export interface StackedAlphaCompositorLike {
	readonly canvas: HTMLCanvasElement;
	draw(video: HTMLVideoElement): boolean;
	dispose(): void;
}

export interface ResolvedNvaClipSource {
	url: string;
	stackedAlpha?: boolean;
	resolvedPath?: string;
}

// Store opaque identifiers only, including for arbitrary manifest keys.
function preferenceId(value: string): string {
	let hash = 14695981039346656037n;
	for (let i = 0; i < value.length; i++) {
		hash = BigInt.asUintN(
			64,
			(hash ^ BigInt(value.charCodeAt(i))) * 1099511628211n,
		);
	}
	return hash.toString(16);
}

interface Config {
	modelId?: string;
	manifest: NvaManifest;
	locale: string;
	resolveAssetUrl: (path: string) => Promise<string>;
	/**
	 * Bundle asset bytes for the canonical NVA speech player (`CanonicalSpeechStage`).
	 * On desktop, uses `createDesktopNvaAssetBlobLoader` so macOS `WKWebView`
	 * transparently resolves `.stacked.mp4` / `.mp4` fallbacks without `fetch(blob:)`.
	 */
	loadAssetBlob?: (path: string) => Promise<Blob>;
	/** Optional ordered fallback resolver (e.g. `.stacked.mp4` -> `.mp4` -> `.webm` on WKWebView). */
	resolveClipCandidates?: (path: string) => Promise<ResolvedNvaClipSource[]>;
	/** Test seam for the canonical or light speech stage. */
	createSpeechStage?: (host: HTMLVideoElement) => SpeechStageLike | null;
	onSpeaking?: (speaking: boolean) => void;
	createStackedAlpha?: () => StackedAlphaCompositorLike;
	onPlaybackFailure?: (reason: string) => void;
	/** Fired once when the initial idle clip reaches viable playback (unpaused, no error, decoded frame). */
	onInitialPlaybackReady?: () => void;
	/** When true, start() opens and plays the initial idle clip without drawing to a visible canvas or starting idle gestures until activateDisplay() is called. */
	deferDisplay?: boolean;
	/** Optional interval (ms) to periodically play non-greeting gesture clips while idle. */
	idleGestureIntervalMs?: number;
}

interface ClipPlayback {
	path: string;
	loop: boolean;
	muted: boolean;
	options?: AvatarPlaybackOptions;
	expectedGeneration?: number;
	resumePosition: boolean;
	started: boolean;
}

/** contain-fit draw rect (source aspect preserved, letterboxed within target). */
export function containRect(cw: number, ch: number, vw: number, vh: number) {
	if (vw <= 0 || vh <= 0 || cw <= 0 || ch <= 0)
		return { dx: 0, dy: 0, dw: 0, dh: 0 };
	const scale = Math.min(cw / vw, ch / vh);
	const dw = vw * scale;
	const dh = vh * scale;
	return { dx: (cw - dw) / 2, dy: (ch - dh) / 2, dw, dh };
}

/** WebM alone can carry a real (VP9 yuva420p) alpha channel; other containers cannot. */
export function canCarryAlpha(clipPath: string): boolean {
	return /\.webm$/i.test(clipPath);
}

/**
 * GPU 없는 pre-baked NVA 비디오 재생기. Shell TTS가 오디오 합성·재생의 단일
 * 소유자이며, 이 렌더러는 절대 텍스트를 스스로 합성하지 않는다(브라우저
 * speechSynthesis 자동 폴백 없음). 두 가지만 담당한다:
 *   1) 정확히 일치하는 문구의 저작 클립(자체 녹음 음성 포함) 재생
 *   2) 발화 입 모양 = 정본 SpeechPlayer(vendor) 하나뿐. Shell 음성은 aligned
 *      계획 + 그 소리의 오디오 시계, 브라우저/시스템 음성은 browser-timed 계획
 *      (playSpeechTiming/updateSpeechPlan). 계획이 없거나 실패하면 대기 클립
 *      그대로 — 말하기 반복 클립·모음 순환 같은 근사는 없다(SoT 8).
 *
 * 표시는 숨은 `<video>`(디코드 버퍼)를 매 프레임 `<canvas>`(alpha:true)에 합성한다.
 * - 상하 분리(`stacked_alpha`, `.stacked.mp4` 또는 `dataset.naiaStackedAlpha="true"`):
 *   `NvaStackedAlphaGL`(WebGL1)로 상단 RGB + 하단 그레이스케일 알파를 합성한다.
 * - WebM 알파 클립: 그대로 drawImage.
 * - 알파를 가질 수 없는 일반 컨테이너(mp4 등): `manifest.chroma_key`(또는 배경색 `background.color`)로
 *   GPU 크로마키 처리해 검은/불투명 배경이 노출되지 않게 한다.
 */
export class PrebakedAvatarRenderer implements AvatarSpeechRenderer {
	private video: HTMLVideoElement | null = null;
	/** 마운트된 숨은 디코드 요소(첫 클립이 차지). 다른 클립은 형제 요소를 만든다. */
	private mountedVideo: HTMLVideoElement | null = null;
	/** 클립 URL → 그 클립을 계속 들고 있는 <video>. 한 번 로드한 클립은 src 를 다시 대입하지 않는다. */
	private clipVideos = new Map<string, HTMLVideoElement>();
	private canvas: HTMLCanvasElement | null = null;
	private ctx: CanvasRenderingContext2D | null = null;
	private stackedAlpha: StackedAlphaCompositorLike | null = null;
	private stackedAlphaFailed = false;
	private currentClipUrl = "";
	private keyer: NvaChromakeyGL | null = null;
	private keyerFailed = false;
	private currentKeyColor: string | undefined;
	private motionSpec: MotionSpec | null;
	private offscreenCanvas: HTMLCanvasElement | null = null;
	private offscreenCtx: CanvasRenderingContext2D | null = null;
	private disposed = false;
	private mediaFailed = false;
	private displayDeferred = false;
	private initialReadyFired = false;
	private removeInitialReadyListeners: (() => void) | null = null;
	private generation = 0;
	private speakingVisual = false;
	private activeGesture = false;
	private greetingGestureActive = false;
	private cancelOneShot: (() => void) | null = null;
	private idleOverride: string | null = null;
	private cancelLoopErrorWatcher: (() => void) | null = null;
	private assetBlobCache = new Map<string, Promise<Blob>>();
	private tail = Promise.resolve();
	private raf = 0;
	private removeVisibilityListener: (() => void) | null = null;
	private removePageShowListener: (() => void) | null = null;
	private onForegroundDrawResume: (() => void) | null = null;
	/**
	 * Holds a clip/decoder failure that fired while the tab was hidden (mobile
	 * browsers release the hardware decoder in the background). The failure is
	 * deferred instead of reported, and the idle clip restarts on foreground
	 * return.
	 */
	private pendingForegroundRecovery = false;
	private running = false;
	private playbackTimers = new Map<ReturnType<typeof setTimeout>, () => void>();
	private speechStage: SpeechStageLike | null = null;
	private nextExpression: SpeechEmotionOptions = {};
	private prefetchedSpeechStage: SpeechStageLike | null = null;
	/** Owner of the current prefetch; a superseded prefetch must not cancel a newer one on a reused stage. */
	private prefetchTicket: object | null = null;
	/**
	 * A stopped stage kept for the next prefetch. A new stage builds a new
	 * SpeechPlayer that verifies and loads the whole bundle again; a reused
	 * one takes the player's same-bundle path, so standby prepare stays short.
	 */
	private spareSpeechStage: SpeechStageLike | null = null;
	private spareSpeechHost: HTMLVideoElement | null = null;
	private speechKeyColor: string | undefined;
	private readonly useWebClipBlobs = isWebMode();
	private clipBlobUrls = new Map<string, string>();
	private webClipRequest: object | null = null;
	private removeWebLoopErrorListener: (() => void) | null = null;
	private idleGestureTimer: ReturnType<typeof setInterval> | null = null;
	private idleGestureCursor = 0;
	private readonly idleStorageKey?: string;
	private idleSelection: Set<string> | null = null;
	private zoom = 1;

	setZoom(zoom: number): void {
		if (typeof zoom === "number" && Number.isFinite(zoom)) {
			this.zoom = Math.min(3, Math.max(0.5, zoom));
		}
	}

	private failMedia(reason: string): void {
		if (this.disposed || this.mediaFailed) return;
		if (typeof document !== "undefined" && document.hidden === true) {
			// Background tab: the OS may have released the hardware decoder
			// (mobile). Hold the failure and recover on foreground return
			// instead of ending the avatar permanently.
			this.pendingForegroundRecovery = true;
			if (this.displayDeferred && !this.initialReadyFired) {
				// Prevent an autoplay staging <video> from continuing to run
				// silently behind the live avatar while deferred to foreground.
				try {
					this.video?.pause();
				} catch {
					// Ignore pause errors (e.g. jsdom).
				}
			}
			Logger.warn("PrebakedAvatarRenderer", "media fallback deferred to foreground", {
				reason,
				...this.mediaDiagnostics(this.video),
			});
			return;
		}
		this.mediaFailed = true;
		Logger.warn("PrebakedAvatarRenderer", "media fallback", {
			reason,
			...this.mediaDiagnostics(this.video),
		});
		if (this.canvas && this.ctx) {
			this.ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);
		}
		this.stop(true);
		this.config.onPlaybackFailure?.(reason);
	}

	private mediaDiagnostics(video: HTMLVideoElement | null) {
		return {
			errorCode: video?.error?.code ?? null,
			errorMessage: video?.error?.message?.slice(0, 512) ?? null,
			readyState: video?.readyState,
			networkState: video?.networkState,
			currentTime: video?.currentTime,
			duration: video?.duration,
			width: video?.videoWidth,
			height: video?.videoHeight,
			bufferedRanges: video?.buffered.length,
			// Do not log local paths or object URLs.
			sourceKind: video?.src.split(":", 1)[0],
		};
	}

	constructor(private readonly config: Config) {
		const model = config.modelId?.trim().split(/[?#]/)[0]?.replace(/\/+$/, "");
		if (model) {
			this.idleStorageKey = `naia:nva:idle:${preferenceId(model)}`;
			try {
				const raw = localStorage.getItem(this.idleStorageKey);
				const ids: unknown = raw && JSON.parse(raw);
				if (
					Array.isArray(ids) &&
					ids.every(
						(id) => typeof id === "string" && /^[0-9a-f]{1,16}$/.test(id),
					)
				) {
					this.idleSelection = new Set(ids);
				}
			} catch {
				// Unavailable or malformed storage leaves the default rotation intact.
			}
		}
		this.motionSpec = parseMotionSpec(config.manifest);
		if (this.motionSpec) {
			this.motionSpec.chest_y = resolveChestY(config.manifest, this.motionSpec);
		}
	}

	get modelId(): string | undefined {
		return this.config.modelId;
	}

	get speechTier(): NvaSpeechTier {
		return resolveNvaSpeechTier(this.config.manifest);
	}

	getActiveVideo(): HTMLVideoElement | null {
		return this.video;
	}

	start(video: HTMLVideoElement, canvas: HTMLCanvasElement): void {
		this.displayDeferred = Boolean(this.config.deferDisplay);
		this.video = video;
		this.mountedVideo = video;
		this.canvas = canvas;
		this.ctx = this.displayDeferred ? null : canvas.getContext("2d", { alpha: true });
		if (this.ctx) {
			this.ctx.imageSmoothingEnabled = true;
			this.ctx.imageSmoothingQuality = avatarSmoothingQuality();
		}
		this.disposeSpareSpeechStage();
		this.speechStage = this.createSpeechStage(video);
		this.installForegroundListeners();
		void this.playIdle();
		if (!this.displayDeferred) {
			this.startDrawLoop();
			if (
				typeof this.config.idleGestureIntervalMs === "number" &&
				this.config.idleGestureIntervalMs > 0
			) {
				this.startIdleGestureLoop(this.config.idleGestureIntervalMs);
			}
		}
	}

	/** Promote a deferred (staging) renderer onto the live display canvas. */
	activateDisplay(
		canvas: HTMLCanvasElement,
		options?: { idleGestureIntervalMs?: number },
	): void {
		if (this.disposed || this.mediaFailed) return;
		this.displayDeferred = false;
		this.canvas = canvas;
		this.ctx = canvas.getContext("2d", { alpha: true });
		if (this.ctx) {
			this.ctx.imageSmoothingEnabled = true;
			this.ctx.imageSmoothingQuality = avatarSmoothingQuality();
		}
		this.startDrawLoop();
		const intervalMs =
			options?.idleGestureIntervalMs ?? this.config.idleGestureIntervalMs;
		if (typeof intervalMs === "number" && intervalMs > 0) {
			this.startIdleGestureLoop(intervalMs);
		}
	}

	private waitForInitialPlaybackReady(video: HTMLVideoElement): void {
		if (this.disposed || this.mediaFailed || this.initialReadyFired) return;
		const onReady = this.config.onInitialPlaybackReady;
		if (!onReady) {
			this.initialReadyFired = true;
			return;
		}
		this.removeInitialReadyListeners?.();
		const isViable = () =>
			!this.disposed &&
			!this.mediaFailed &&
			!video.error &&
			!video.paused &&
			video.readyState >= 2 &&
			video.videoWidth > 0 &&
			video.videoHeight > 0;
		if (isViable()) {
			this.initialReadyFired = true;
			onReady();
			return;
		}
		if (video.error) {
			this.failMedia("NVA decoder error");
			return;
		}
		let settled = false;
		const cleanup = () => {
			if (settled) return;
			settled = true;
			clearTimeout(timer);
			this.playbackTimers.delete(timer);
			video.removeEventListener("loadeddata", check);
			video.removeEventListener("canplay", check);
			video.removeEventListener("playing", check);
			video.removeEventListener("timeupdate", check);
			video.removeEventListener("error", onError);
			if (this.removeInitialReadyListeners === cleanup) {
				this.removeInitialReadyListeners = null;
			}
		};
		const check = () => {
			if (settled || this.disposed || this.mediaFailed) {
				cleanup();
				return;
			}
			if (video.error) {
				cleanup();
				this.failMedia("NVA decoder error");
				return;
			}
			if (isViable()) {
				cleanup();
				this.initialReadyFired = true;
				onReady();
			}
		};
		const onError = () => {
			cleanup();
			this.failMedia("NVA decoder error");
		};
		const timer = setTimeout(
			() => {
				cleanup();
				if (!this.disposed && !this.mediaFailed && !this.initialReadyFired) {
					this.failMedia("NVA playback start timeout");
				}
			},
			isNarrowPortraitScreen() ? 25_000 : NVA_DECODER_START_TIMEOUT_MS,
		);
		this.playbackTimers.set(timer, cleanup);
		this.removeInitialReadyListeners = cleanup;
		video.addEventListener("loadeddata", check);
		video.addEventListener("canplay", check);
		video.addEventListener("playing", check);
		video.addEventListener("timeupdate", check);
		video.addEventListener("error", onError);
	}

	async setVoice(): Promise<boolean> {
		return false;
	}

	hasAuthoredClip(text: string): boolean {
		return !!findPrebakedSpeech(this.config.manifest, text, this.config.locale)
			?.localized.clip;
	}

	async playAuthoredClip(
		text: string,
		options?: AvatarPlaybackOptions,
	): Promise<void> {
		const operation = this.tail.then(() =>
			this.playAuthoredClipNow(text, options),
		);
		this.tail = operation.catch(() => {});
		return operation;
	}

	private async playAuthoredClipNow(
		text: string,
		options?: AvatarPlaybackOptions,
	): Promise<void> {
		if (!this.video || this.disposed) return;
		const match = findPrebakedSpeech(
			this.config.manifest,
			text,
			this.config.locale,
		);
		if (!match?.localized.clip) return;
		const generation = ++this.generation;
		this.speakingVisual = true;
		this.config.onSpeaking?.(true);
		try {
			await this.playClip(
				match.localized.clip,
				false,
				options?.muted ?? false,
				options,
				generation,
				false,
			);
		} catch {
			options?.onPlaybackFailure?.();
		} finally {
			if (generation === this.generation && !this.disposed) {
				this.speakingVisual = false;
				this.config.onSpeaking?.(false);
				await this.playIdle();
			}
		}
	}

	/** Manifest gestures are the only clips exposed as manual or AI actions. */
	getGestureActions(): NvaGestureAction[] {
		return Object.entries(this.config.manifest.animations)
			.filter(([, animation]) => animKind(animation) === "gesture")
			.map(([key, animation]) => ({ key, label: animation.label || key }));
	}

	/**
	 * Return gesture actions suitable for periodic idle variation
	 * (prefers non-`greeting` clips like `idea`, `happy`; falls back to all gestures).
	 */
	getIdleGestureActions(): NvaGestureAction[] {
		const all = this.getGestureActions();
		const selected = this.idleSelection;
		if (selected)
			return all.filter((action) => selected.has(preferenceId(action.key)));
		const defaults = this.modelId === "naia"
			? all.filter((action) => action.key !== "custom-10a3fd71")
			: all;
		const nonGreeting = defaults.filter((action) => action.key !== "greeting");
		return nonGreeting.length > 0 ? nonGreeting : defaults;
	}

	/** null restores the bundle default. An empty set disables periodic gestures. */
	setIdleGestureKeys(keys: string[] | null): void {
		this.idleSelection = keys && new Set(keys.map(preferenceId));
		this.idleGestureCursor = 0;
		if (!this.idleStorageKey) return;
		try {
			if (this.idleSelection) {
				localStorage.setItem(
					this.idleStorageKey,
					JSON.stringify([...this.idleSelection]),
				);
			} else {
				localStorage.removeItem(this.idleStorageKey);
			}
		} catch {
			// Keep the live choice even when persistence is blocked.
		}
	}

	/**
	 * Play the greeting gesture clip (`greeting` if present in `manifest.animations`,
	 * otherwise the first available gesture clip). Preserved across initial greeting TTS.
	 */
	async playGreetingAction(
		options: { onEnded?: () => void } = {},
	): Promise<string | null> {
		const actions = this.getGestureActions();
		if (actions.length === 0) return null;
		const greeting =
			actions.find((action) => action.key === "greeting") ?? actions[0]!;
		const ok = await this.playActionInternal(
			greeting.key,
			true,
			options.onEnded,
		);
		return ok ? greeting.key : null;
	}

	/**
	 * Trigger the next idle variation gesture clip in round-robin order
	 * when the avatar is currently idle and not speaking.
	 */
	async triggerNextIdleGesture(): Promise<string | null> {
		if (
			!this.video ||
			this.disposed ||
			this.speakingVisual ||
			this.speechStage?.speaking ||
			this.activeGesture
		) {
			return null;
		}
		const actions = this.getIdleGestureActions();
		if (actions.length === 0) return null;
		const action = actions[this.idleGestureCursor % actions.length]!;
		this.idleGestureCursor = (this.idleGestureCursor + 1) % actions.length;
		const ok = await this.playAction(action.key);
		return ok ? action.key : null;
	}

	/**
	 * Start a periodic timer that plays idle variation gestures (`idea`, `happy`, etc.)
	 * while the avatar is idle and not speaking.
	 */
	startIdleGestureLoop(intervalMs = 18_000): void {
		this.stopIdleGestureLoop();
		if (this.disposed || intervalMs <= 0) return;
		this.idleGestureTimer = setInterval(() => {
			if (
				!this.disposed &&
				!this.speakingVisual &&
				!this.speechStage?.speaking &&
				!this.activeGesture
			) {
				void this.triggerNextIdleGesture();
			}
		}, intervalMs);
	}

	stopIdleGestureLoop(): void {
		if (this.idleGestureTimer !== null) {
			clearInterval(this.idleGestureTimer);
			this.idleGestureTimer = null;
		}
	}

	/** Play a manifest gesture once, silently. Speech visuals take priority. */
	async playAction(key: string): Promise<boolean> {
		return this.playActionInternal(key, false);
	}

	private async playActionInternal(
		key: string,
		preserveDuringSpeech: boolean,
		onEnded?: () => void,
	): Promise<boolean> {
		if (
			!this.video ||
			this.disposed ||
			this.speechStage?.speaking ||
			(this.speakingVisual && !preserveDuringSpeech)
		) {
			return false;
		}
		const resolvedKey = this.config.manifest.animations[key]
			? key
			: key === "guidance"
				? this.config.manifest.animations.greeting
					? "greeting"
					: "idea"
				: key;
		const animation = this.config.manifest.animations[resolvedKey];
		if (!animation || animKind(animation) !== "gesture") return false;
		const generation = ++this.generation;
		this.activeGesture = true;
		this.greetingGestureActive = preserveDuringSpeech;
		let resolveStarted!: (started: boolean) => void;
		let startSettled = false;
		const started = new Promise<boolean>((resolve) => {
			resolveStarted = (didStart) => {
				if (startSettled) return;
				startSettled = true;
				resolve(didStart);
			};
		});
		void this.playClip(
			animation.clip,
			false,
			true,
			{ onPlaybackReady: () => resolveStarted(true) },
			generation,
			false,
		).then(
			async () => {
				if (generation === this.generation) {
					this.activeGesture = false;
					this.greetingGestureActive = false;
				}
				resolveStarted(false);
				onEnded?.();
				if (
					generation === this.generation &&
					!this.disposed &&
					(!this.speakingVisual || preserveDuringSpeech)
				) {
					await this.playIdle();
				}
			},
			async () => {
				if (generation === this.generation) {
					this.activeGesture = false;
					this.greetingGestureActive = false;
				}
				resolveStarted(false);
				onEnded?.();
				if (generation === this.generation && !this.disposed)
					await this.playIdle();
			},
		);
		return started;
	}

	/** Use `key` (a manifest animation) as the idle loop; null = bundle default. */
	setIdleOverride(key: string | null): void {
		const next = key && this.config.manifest.animations[key]?.clip ? key : null;
		if (next === this.idleOverride) return;
		this.idleOverride = next;
		// Speech or a gesture returns to idle on its own and picks the new loop then.
		if (
			!this.video ||
			this.disposed ||
			this.speakingVisual ||
			this.cancelOneShot
		)
			return;
		++this.generation;
		void this.playIdle();
	}

	/**
	 * Speaking state only. The mouth moves solely through playSpeechTiming
	 * (canonical player); without a plan the idle clip keeps playing.
	 */
	setSpeakingVisual(active: boolean): void {
		if (!active) this.nextExpression = {};
		if (!this.video || this.disposed) return;
		this.speakingVisual = active;
		this.config.onSpeaking?.(active);
		if (this.greetingGestureActive && this.activeGesture) {
			if (!active) {
				this.speechStage?.stop();
			}
			return;
		}
		this.generation++;
		if (active) {
			const needsFallbackClip =
				Boolean(this.speechStage) &&
				this.speechStage?.assetsLoaded === false &&
				!this.speechStage.speaking &&
				Boolean(this.config.manifest.animations.talking?.clip);
			if (this.activeGesture || needsFallbackClip) {
				this.activeGesture = false;
				this.cancelOneShot?.();
				void this.playIdle();
			}
		} else {
			this.speechStage?.stop();
			void this.playIdle();
		}
	}

	/** Existing playback and already prepared sentences keep their own selection. */
	setEmotion(emotion: EmotionName, intensity?: number): void {
		this.nextExpression = { emotion, intensity };
	}

	private selectSpeechExpression(input?: SpeechEmotionOptions) {
		// A new explicit emotion never inherits the previous utterance's strength.
		return normalizeSpeechEmotion(input?.emotion !== undefined ? input : {
			emotion: this.nextExpression.emotion,
			intensity: input?.intensity ?? this.nextExpression.intensity,
		});
	}

	private prepareStage(stage: SpeechStageLike, plan: SpeechPlan, expression?: SpeechEmotionOptions) {
		if (stage instanceof ExpressiveSpeechStage) {
			return stage.prepare(plan, this.selectSpeechExpression(expression));
		}
		return stage.prepare(plan);
	}

	/** Play one aligned or browser-timed plan through the canonical player. */
	async playSpeechTiming(timing: AvatarSpeechTiming): Promise<boolean> {
		const stage = this.speechStage;
		if (!stage || this.disposed) return false;
		if (this.activeGesture) {
			this.generation++;
			this.activeGesture = false;
			this.greetingGestureActive = false;
			this.cancelOneShot?.();
			void this.playIdle();
		}
		this.speechKeyColor = this.keyColorFor(
			this.config.manifest.animations.talking?.clip ?? "",
		);
		return stage instanceof ExpressiveSpeechStage
			? stage.start({ ...timing, ...this.selectSpeechExpression(timing) })
			: stage.start(timing);
	}

	/** True when this avatar carries the canonical speech set. */
	canPlaySpeechPlans(): boolean {
		return Boolean(this.speechStage) && !this.disposed;
	}

	/** Read-only probe for whether a speech stage instance is currently attached. */
	hasSpeechStage(): boolean {
		return Boolean(this.speechStage);
	}

	/** Pre-fetch canonical speech assets (`speech/atlas.bin`, etc.) in the background after greeting. */
	async warmSpeechAssets(options?: { force?: boolean }): Promise<void> {
		if (
			(!options?.force && isNarrowPortraitScreen()) ||
			!this.speechStage ||
			this.disposed
		)
			return;
		await this.speechStage.warmAssets();
	}

	/** Load a plan ahead of its sound; play(clock) once the sound starts. */
	async prepareSpeechTiming(plan: SpeechPlan, expression?: SpeechEmotionOptions): Promise<PreparedSpeech | null> {
		const stage = this.speechStage;
		if (!stage || this.disposed) return null;
		this.speechKeyColor = this.keyColorFor(
			this.config.manifest.animations.talking?.clip ?? "",
		);
		return this.prepareStage(stage, plan, expression);
	}

	/**
	 * Load one future aligned plan on a second canonical stage. Loading a plan
	 * into the active stage stops its current plan, so the standby stage remains
	 * invisible until the matching audio starts and its PreparedSpeech is used.
	 */
	async prefetchSpeechTiming(plan: SpeechPlan, expression?: SpeechEmotionOptions): Promise<PreparedSpeech | null> {
		if (isNarrowPortraitScreen()) return null;
		const host = this.mountedVideo;
		if (!this.speechStage || !host || this.disposed) return null;
		this.cancelPrefetchedSpeechTiming();
		const stage = this.takeSpareSpeechStage(host) ?? this.createSpeechStage(host);
		if (!stage) return null;
		const ticket = {};
		this.prefetchTicket = ticket;
		this.prefetchedSpeechStage = stage;
		this.speechKeyColor = this.keyColorFor(
			this.config.manifest.animations.talking?.clip ?? "",
		);
		const ready = await this.prepareStage(stage, plan, expression);
		if (!ready || this.prefetchTicket !== ticket || this.disposed) {
			// A superseded prefetch already gave its stage back (or to a newer prefetch).
			if (this.prefetchTicket === ticket) this.cancelPrefetchedSpeechTiming();
			return null;
		}
		let used = false;
		return {
			play: async (clock) => {
				if (used || typeof clock !== "function") return false;
				used = true;
				if (this.prefetchTicket !== ticket || this.disposed) return false;
				const previous = this.speechStage;
				this.speechStage = stage;
				this.prefetchedSpeechStage = null;
				this.prefetchTicket = null;
				if (previous) this.retireSpeechStage(previous, host);
				return ready.play(clock);
			},
		};
	}

	cancelPrefetchedSpeechTiming(): void {
		const stage = this.prefetchedSpeechStage;
		this.prefetchedSpeechStage = null;
		this.prefetchTicket = null;
		if (stage && this.mountedVideo) this.retireSpeechStage(stage, this.mountedVideo);
		else stage?.dispose();
	}

	/** Stop a stage without dropping its loaded bundle; keep one as the spare. */
	private retireSpeechStage(
		stage: SpeechStageLike,
		host: HTMLVideoElement,
	): void {
		if (stage === this.spareSpeechStage) return;
		if (this.disposed || this.spareSpeechStage || host !== this.mountedVideo) {
			stage.dispose();
			return;
		}
		stage.stop();
		this.spareSpeechStage = stage;
		this.spareSpeechHost = host;
	}

	private takeSpareSpeechStage(
		host: HTMLVideoElement,
	): SpeechStageLike | null {
		const stage = this.spareSpeechStage;
		if (!stage) return null;
		if (this.spareSpeechHost !== host) {
			this.disposeSpareSpeechStage();
			return null;
		}
		this.spareSpeechStage = null;
		this.spareSpeechHost = null;
		return stage;
	}

	private disposeSpareSpeechStage(): void {
		this.spareSpeechStage?.dispose();
		this.spareSpeechStage = null;
		this.spareSpeechHost = null;
	}

	/** Revise the running browser-timed plan after a boundary event. */
	updateSpeechPlan(plan: SpeechPlan): boolean {
		return this.speechStage?.update(plan) ?? false;
	}

	private createSpeechStage(
		host: HTMLVideoElement,
	): SpeechStageLike | null {
		if (this.config.createSpeechStage)
			return this.config.createSpeechStage(host);
		const tier = resolveNvaSpeechTier(this.config.manifest);
		if (tier === "expressive_sprites") {
			try {
				return new ExpressiveSpeechStage({
					manifest: this.config.manifest,
					host,
					loadAsset: (path) => this.loadAssetBlob(path),
				});
			} catch {
				return null;
			}
		}
		if (tier === "light") {
			if (!hasLightSpeechTier(this.config.manifest)) return null;
			try {
				return new LightSpeechStage({
					manifest: this.config.manifest,
					host,
					loadAsset: (path) => this.loadAssetBlob(path),
				});
			} catch {
				return null;
			}
		}
		// D17-rev1: Full bundles NEVER fall back to LightSpeechStage.
		if (!hasCanonicalSpeechMotion(this.config.manifest)) return null;
		try {
			return new CanonicalSpeechStage({
				manifest: this.config.manifest,
				host,
				loadAsset: (path) => this.loadAssetBlob(path),
				// Only enable HTTP 206 Range atlas streaming when assets are fetched over HTTP
				// (static web bundles). Local/OPFS archives supply in-memory Blobs via loadAssetBlob.
				...(this.config.loadAssetBlob
					? {}
					: { resolveAssetUrl: (path) => this.config.resolveAssetUrl(path) }),
			});
		} catch {
			return null;
		}
	}

	async loadAssetBlob(path: string, webUrl?: string): Promise<Blob> {
		if (this.useWebClipBlobs && webUrl === undefined)
			webUrl = await this.config.resolveAssetUrl(path);
		// Playback and speech share the request even when paths resolve to the same web asset.
		const key = webUrl ?? path;
		const cached = this.assetBlobCache.get(key);
		if (cached) return cached;
		const loader = this.config.loadAssetBlob
			? this.config.loadAssetBlob(path)
			: (async () => {
					const url = webUrl ?? (await this.config.resolveAssetUrl(path));
					const prewarmed = await takePrewarmedSpeechAsset(url);
					if (prewarmed) return prewarmed;
					const response = await fetch(url);
					if (!response.ok)
						throw new Error(`NVA asset ${path} unavailable (${response.status})`);
					return response.blob();
				})();
		const tracked = loader.catch((error) => {
			this.assetBlobCache.delete(key);
			throw error;
		});
		this.assetBlobCache.set(key, tracked);
		return tracked;
	}

	private keyColorFor(path: string): string | undefined {
		return (
			this.config.manifest.chroma_key ??
			(canCarryAlpha(path) ? undefined : this.config.manifest.background?.color)
		);
	}
	private reportPlaybackFailure(reason: unknown): void {
		if (this.disposed || this.mediaFailed) return;
		this.mediaFailed = true;
		const message =
			reason instanceof Error
				? reason.message
				: String(reason || "NVA clip playback failed");
		Logger.warn("PrebakedAvatarRenderer", "NVA playback failed", {
			reason: message,
		});
		this.config.onPlaybackFailure?.(message);
	}

	private lookupStackedAlternate(
		path: string,
	): { normalizedRel: string | null; mappedStacked: string | undefined } {
		const normalizedRel = normalizeNvaRelativePath(path);
		if (!shouldUseStackedAlpha() || !normalizedRel) {
			return { normalizedRel, mappedStacked: undefined };
		}
		const mappedStacked = normalizeNvaStackedAlphaClips(
			this.config.manifest.stacked_alpha,
		).get(normalizedRel);
		return { normalizedRel, mappedStacked };
	}

	private async resolveSourcesForClip(
		path: string,
	): Promise<ResolvedNvaClipSource[]> {
		if (this.config.resolveClipCandidates) {
			const resolved = await this.config.resolveClipCandidates(path);
			if (resolved.length > 0) return resolved;
		}
		const { normalizedRel, mappedStacked } = this.lookupStackedAlternate(path);

		if (mappedStacked && mappedStacked !== normalizedRel) {
			const sources: ResolvedNvaClipSource[] = [];
			try {
				const stackedUrl = await this.config.resolveAssetUrl(mappedStacked);
				sources.push({
					url: stackedUrl,
					stackedAlpha: true,
					resolvedPath: mappedStacked,
				});
			} catch {
				// Fall through to primary clip path when stacked asset cannot be resolved.
			}
			try {
				const fallbackUrl = await this.config.resolveAssetUrl(path);
				sources.push({
					url: fallbackUrl,
					stackedAlpha: isStackedAlphaClipUrl(path),
					resolvedPath: path,
				});
			} catch (err) {
				if (sources.length === 0) throw err;
			}
			return sources;
		}

		const url = await this.config.resolveAssetUrl(path);
		return [
			{
				url,
				stackedAlpha: isStackedAlphaClipUrl(path) || isStackedAlphaClipUrl(url),
				resolvedPath: path,
			},
		];
	}

	private evictFailedPooledVideo(url: string, video: HTMLVideoElement): void {
		if (this.clipVideos.get(url) === video) {
			this.clipVideos.delete(url);
		}
		video.pause();
		if (video !== this.mountedVideo) {
			video.remove();
		} else {
			video.removeAttribute("src");
			delete video.dataset.naiaClipUrl;
			delete video.dataset.naiaStackedAlpha;
			delete video.dataset.naiaResolvedPath;
		}
	}

	private async playClip(
		path: string,
		loop: boolean,
		muted: boolean,
		options?: AvatarPlaybackOptions,
		expectedGeneration?: number,
		resumePosition = false,
	): Promise<void> {
		if (!this.video || !this.mountedVideo)
			throw new Error("NVA video is not mounted");
		if (this.useWebClipBlobs) {
			// Cancel the previous startup wait before resolving the next asset URL.
			this.clearPlaybackTimers();
			const playback = {
				path,
				loop,
				muted,
				options,
				expectedGeneration,
				resumePosition,
				started: false,
			};
	
			this.removeWebLoopErrorListener?.();
			const request = {};
			this.webClipRequest = request;
			const isCurrent = () =>
				!this.disposed &&
				this.webClipRequest === request &&
				(expectedGeneration === undefined ||
					expectedGeneration === this.generation);
			let retried = false;
			const retry = async (error: unknown) => {
				if (!isCurrent()) return;
				if (retried) throw error;
				retried = true;
				Logger.debug("PrebakedAvatarRenderer", "retrying web clip", { loop });
				await new Promise<void>((resolve) => {
					const finish = () => {
						clearTimeout(timer);
						this.playbackTimers.delete(timer);
						resolve();
					};
					const timer = setTimeout(finish, WEB_CLIP_RETRY_DELAY_MS);
					this.playbackTimers.set(timer, finish);
				});
				if (isCurrent()) await play();
			};
			const onLoopError = (error: Error) => {
				void retry(error).catch(() => {
					if (isCurrent()) this.failMedia("NVA decoder error");
				});
			};
			const play = async () => {
				try {
					const url = await this.config.resolveAssetUrl(path);
					if (!isCurrent()) return;
					Logger.debug("PrebakedAvatarRenderer", "opening web clip", {
						loop,
						retried,
					});
					const blob = await this.loadAssetBlob(path, url);
					if (!isCurrent()) return;
					let source = this.clipBlobUrls.get(url);
					if (!source) {
						source = URL.createObjectURL(blob);
						this.clipBlobUrls.set(url, source);
					}
					await this.playResolvedClip(url, source, playback, onLoopError, retried);
				} catch (error) {
					await retry(error);
				}
			};
			await play();
			return;
		}
		let sources: ResolvedNvaClipSource[];
		try {
			const { normalizedRel, mappedStacked } = this.lookupStackedAlternate(path);
			if (
				!this.config.resolveClipCandidates &&
				(!mappedStacked || mappedStacked === normalizedRel)
			) {
				const url = await this.config.resolveAssetUrl(path);
				sources = [
					{
						url,
						stackedAlpha:
							isStackedAlphaClipUrl(path) || isStackedAlphaClipUrl(url),
						resolvedPath: path,
					},
				];
			} else {
				sources = await this.resolveSourcesForClip(path);
			}
		} catch (err) {
			if (loop) this.reportPlaybackFailure(err);
			throw err;
		}
		if (this.disposed || !this.mountedVideo)
			throw new Error("NVA renderer stopped");
		if (
			expectedGeneration !== undefined &&
			expectedGeneration !== this.generation
		)
			return;

		let lastError: unknown = new Error("NVA clip playback failed");
		for (let i = 0; i < sources.length; i++) {
			const source = sources[i];
			const effectivePath = source.resolvedPath ?? path;
			const isStacked =
				source.stackedAlpha ??
				(isStackedAlphaClipUrl(effectivePath) ||
					isStackedAlphaClipUrl(source.url));
			this.currentKeyColor = resolveNvaClipKeyColor(
				this.config.manifest,
				effectivePath,
				isStacked,
			);

			const video = this.videoForPooledClip(source.url, isStacked, effectivePath);
			this.cancelOneShot?.();
			this.cancelLoopErrorWatcher?.();
			if (this.video && this.video !== video) {
				this.video.pause();
			}
			this.video = video;
			video.loop = loop;
			video.muted = muted;
			if (!resumePosition) video.currentTime = 0;

			try {
				if (loop) {
					if (isWebKitWithoutVp9Alpha()) {
						const onAsyncMediaError = () => {
							if (this.video !== video || this.disposed) return;
							const reason =
								video.error?.message || `Media decode error (${effectivePath})`;
							this.evictFailedPooledVideo(source.url, video);
							if (i + 1 < sources.length) {
								Logger.warn(
									"PrebakedAvatarRenderer",
									"async loop decode failed; trying next fallback",
									{
										failedPath: effectivePath,
										nextPath: sources[i + 1]?.resolvedPath ?? path,
										error: reason,
									},
								);
								void this.playLoopFallbackFrom(
									path,
									sources,
									i + 1,
									muted,
									expectedGeneration,
									resumePosition,
								);
								return;
							}
							this.reportPlaybackFailure(reason);
						};
						video.addEventListener("error", onAsyncMediaError, { once: true });
						this.cancelLoopErrorWatcher = () => {
							video.removeEventListener("error", onAsyncMediaError);
							this.cancelLoopErrorWatcher = null;
						};
					} else {
						// Async decode failures after loop start (released hardware
						// decoder, corrupt frames): report diagnostics and fail the
						// media like the web clip path instead of stalling silently.
						const onAsyncMediaError = () => {
							if (this.video !== video || this.disposed) return;
							Logger.warn(
								"PrebakedAvatarRenderer",
								"decoder error",
								this.mediaDiagnostics(video),
							);
							this.failMedia("NVA decoder error");
						};
						video.addEventListener("error", onAsyncMediaError, { once: true });
						this.cancelLoopErrorWatcher = () => {
							video.removeEventListener("error", onAsyncMediaError);
							this.cancelLoopErrorWatcher = null;
						};
					}
					let stallTimer: ReturnType<typeof setTimeout> | null = null;
					const stall = new Promise<never>((_, reject) => {
						const timer = setTimeout(() => {
							this.playbackTimers.delete(timer);
							stallTimer = null;
							reject(new Error("NVA playback start timeout"));
						}, NVA_DECODER_START_TIMEOUT_MS);
						stallTimer = timer;
						this.playbackTimers.set(timer, () => {
							clearTimeout(timer);
							this.playbackTimers.delete(timer);
							stallTimer = null;
						});
					});
					try {
						await Promise.race([video.play(), stall]);
					} finally {
						if (stallTimer) {
							clearTimeout(stallTimer);
							this.playbackTimers.delete(stallTimer);
							stallTimer = null;
						}
					}
					return;
				}
				await new Promise<void>((resolve, reject) => {
					const cleanup = () => {
						video.removeEventListener("playing", ready);
						video.removeEventListener("ended", ended);
						video.removeEventListener("error", failed);
						if (this.cancelOneShot === cancel) this.cancelOneShot = null;
					};
					const cancel = () => {
						cleanup();
						resolve();
					};
					let playbackStarted = false;
					const ready = () => {
						if (playbackStarted) return;
						playbackStarted = true;
						options?.onPlaybackReady?.();
					};
					const ended = () => {
						cleanup();
						resolve();
					};
					const failed = (cause?: unknown) => {
						cleanup();
						reject(
							cause instanceof Error
								? cause
								: new Error(
										video.error?.message ||
											`NVA clip playback failed (${effectivePath})`,
									),
						);
					};
					video.addEventListener("playing", ready, { once: true });
					video.addEventListener("ended", ended, { once: true });
					video.addEventListener("error", () => failed(), { once: true });
					this.cancelOneShot = cancel;
					video.play().then(ready).catch(failed);
				});
				return;
			} catch (err) {
				lastError = err;
				this.cancelLoopErrorWatcher?.();
				this.evictFailedPooledVideo(source.url, video);
				if (this.disposed) throw err;
				if (
					expectedGeneration !== undefined &&
					expectedGeneration !== this.generation
				) {
					return;
				}
				if (err instanceof DOMException && err.name === "AbortError") {
					// Pause/load raced a pending play(): the interrupting action owns
					// the surface (web path `cancel()` parity) — stay silent.
					return;
				}
				if (loop && i + 1 >= sources.length) {
					// Last loop candidate: surface the foreground contract instead
					// of a raw platform rejection so the avatar fails visibly. An
					// exhausted fallback chain keeps its terminal diagnosis, and
					// authored (non-platform) errors keep their message.
					if (
						err instanceof Error &&
						err.message === "NVA playback start timeout"
					) {
						this.failMedia("NVA playback start timeout");
					} else if (i === 0 && err instanceof DOMException) {
						this.failMedia("NVA playback rejected");
					} else if (i === 0) {
						this.failMedia(err instanceof Error ? err.message : String(err));
					}
				}
				if (i + 1 < sources.length) {
					Logger.warn(
						"PrebakedAvatarRenderer",
						"clip candidate failed; trying next fallback",
						{
							failedPath: effectivePath,
							nextPath: sources[i + 1]?.resolvedPath ?? path,
							error: String(err),
						},
					);
				}
			}
		}

		if (loop) {
			// Background tab: failMedia() already held the failure for a
			// foreground return (pendingForegroundRecovery) — reporting here
			// would fail the avatar permanently.
			if (this.pendingForegroundRecovery) {
				throw lastError instanceof Error
					? lastError
					: new Error(String(lastError));
			}
			this.reportPlaybackFailure(lastError);
		}
		throw lastError instanceof Error ? lastError : new Error(String(lastError));
	}


	private playResolvedClip(
		url: string,
		source: string,
		playback: ClipPlayback,
		onLoopError?: (error: Error) => void,
		reload = false,
	): Promise<void> | undefined {
		const { path, loop, muted, options, expectedGeneration, resumePosition } =
			playback;
		if (this.disposed || !this.mountedVideo)
			throw new Error("NVA renderer stopped");
		if (
			expectedGeneration !== undefined &&
			expectedGeneration !== this.generation
		)
			return;
		this.currentClipUrl = url;
		this.currentKeyColor = isStackedAlphaClipUrl(url)
			? undefined
			: this.keyColorFor(path);
		const existing = this.clipVideos.get(url);
		const video = this.videoForClip(url, source);
		this.cancelOneShot?.();
		if (this.video && this.video !== video) {
			this.video.pause();
			this.video = video;
		}
		video.loop = loop;
		video.muted = muted;
		if (this.useWebClipBlobs && existing && (reload || video.error))
			video.load();
		if (!resumePosition) video.currentTime = 0;
		if (loop) {
			return new Promise<void>((resolve, reject) => {
				let settled = false;
				const failed = () => {
					Logger.warn(
						"PrebakedAvatarRenderer",
						"decoder error",
						this.mediaDiagnostics(video),
					);
					removeErrorListener();
					if (settled) onLoopError?.(new Error("NVA decoder error"));
					else finish("NVA decoder error");
				};
				const removeErrorListener = () => {
					video.removeEventListener("error", failed);
					if (this.removeWebLoopErrorListener === removeErrorListener)
						this.removeWebLoopErrorListener = null;
				};
				const cleanup = () => {
					clearTimeout(timer);
					this.playbackTimers.delete(timer);
				};
				const cancel = () => {
					if (settled) return;
					settled = true;
					cleanup();
					if (onLoopError) removeErrorListener();
					resolve();
				};
				const finish = (reason?: string) => {
					if (settled) return;
					settled = true;
					cleanup();
					if (reason) {
						if (onLoopError) removeErrorListener();
						else this.failMedia(reason);
						reject(new Error(reason));
					} else resolve();
				};
				const timer = setTimeout(
					() =>
						this.video !== video ||
						(expectedGeneration !== undefined &&
							expectedGeneration !== this.generation)
							? cancel()
							: finish("NVA playback start timeout"),
					isNarrowPortraitScreen() ? 25_000 : 8000,
				);
				// The loop start is cancelled through playbackTimers, not
				// cancelOneShot: a pending loop must not defer an idle switch.
				this.playbackTimers.set(timer, cancel);
				if (onLoopError) {
					this.removeWebLoopErrorListener = removeErrorListener;
					video.addEventListener("error", failed, { once: true });
				}
				video.play().then(
					() => finish(),
					(err: unknown) => {
						const isAbort = (err as DOMException)?.name === "AbortError";
						const superseded =
							this.disposed ||
							this.video !== video ||
							(expectedGeneration !== undefined &&
								expectedGeneration !== this.generation);
						if (superseded) cancel();
						else if (isAbort && !(this.displayDeferred && !this.initialReadyFired))
							cancel();
						else finish("NVA playback rejected");
					},
				);
			});
		}
		return new Promise<void>((resolve, reject) => {
			let settled = false;
			const cleanup = () => {
				if (settled) return;
				settled = true;
				video.removeEventListener("playing", ready);
				video.removeEventListener("ended", ended);
				video.removeEventListener("error", failed);
				if (this.cancelOneShot === cancel) this.cancelOneShot = null;
				// 모바일 크롬은 720x2560 하드웨어 디코더 동시 보유 개수가 제한되므로 일회성 제스처 클립은 끝난 뒤 디코더를 반환한다.
				if (isNarrowPortraitScreen() && video !== this.mountedVideo) {
					this.clipVideos.delete(url);
					try {
						video.pause();
						video.removeAttribute("src");
						video.load();
						video.remove();
					} catch {
						// ignore decoder cleanup errors
					}
				}
			};
			const cancel = () => {
				cleanup();
				resolve();
			};
			const ready = () => {
				if (settled || playback.started) return;
				playback.started = true;
				options?.onPlaybackReady?.();
			};
			const ended = () => {
				cleanup();
				resolve();
			};
			const failed = () => {
				cleanup();
				reject(new Error("NVA clip playback failed"));
			};
			video.addEventListener("playing", ready, { once: true });
			video.addEventListener("ended", ended, { once: true });
			video.addEventListener("error", failed, { once: true });
			this.cancelOneShot = cancel;
			video.play().then(ready).catch(failed);
		});
	}

	/**
	 * Return the persistent `<video>` for `url`, creating and loading it once.
	 * The first clip re-uses the React-mounted element; each additional clip
	 * gets a hidden sibling so switching clips is pause/play, never `src =`.
	 */
	private videoForClip(url: string, source: string): HTMLVideoElement {
		const existing = this.clipVideos.get(url);
		if (existing) return existing;
		const mounted = this.mountedVideo!;
		const element =
			this.clipVideos.size === 0
				? mounted
				: (mounted.cloneNode(false) as HTMLVideoElement);
		if (element !== mounted) {
			element.playsInline = true;
			if (this.useWebClipBlobs) element.removeAttribute("src");
			mounted.parentElement?.insertBefore(element, mounted.nextSibling);
		}
		if (!this.useWebClipBlobs) {
			element.addEventListener(
				"error",
				() => {
					Logger.warn(
						"PrebakedAvatarRenderer",
						"decoder error",
						this.mediaDiagnostics(element),
					);
					if (element.loop) this.failMedia("NVA decoder error");
				},
				{ once: true },
			);
		}
		element.src = source;
		element.dataset.naiaClipUrl = url;
		this.clipVideos.set(url, element);
		return element;
	}

	private async playLoopFallbackFrom(
		path: string,
		sources: ResolvedNvaClipSource[],
		startIndex: number,
		muted: boolean,
		expectedGeneration?: number,
		resumePosition = false,
	): Promise<void> {
		let lastError: unknown = new Error("NVA clip playback failed");
		for (let i = startIndex; i < sources.length; i++) {
			if (
				this.disposed ||
				(expectedGeneration !== undefined &&
					expectedGeneration !== this.generation)
			) {
				return;
			}
			const source = sources[i];
			const effectivePath = source.resolvedPath ?? path;
			const isStacked =
				source.stackedAlpha ??
				(isStackedAlphaClipUrl(effectivePath) ||
					isStackedAlphaClipUrl(source.url));
			this.currentKeyColor = resolveNvaClipKeyColor(
				this.config.manifest,
				effectivePath,
				isStacked,
			);
			const video = this.videoForPooledClip(source.url, isStacked, effectivePath);
			this.cancelLoopErrorWatcher?.();
			if (this.video && this.video !== video) {
				this.video.pause();
			}
			this.video = video;
			video.loop = true;
			video.muted = muted;
			if (!resumePosition) video.currentTime = 0;

			try {
				const onAsyncMediaError = () => {
					if (this.video !== video || this.disposed) return;
					const reason =
						video.error?.message || `Media decode error (${effectivePath})`;
					this.evictFailedPooledVideo(source.url, video);
					if (i + 1 < sources.length) {
						void this.playLoopFallbackFrom(
							path,
							sources,
							i + 1,
							muted,
							expectedGeneration,
							resumePosition,
						);
						return;
					}
					this.reportPlaybackFailure(reason);
				};
				video.addEventListener("error", onAsyncMediaError, { once: true });
				this.cancelLoopErrorWatcher = () => {
					video.removeEventListener("error", onAsyncMediaError);
					this.cancelLoopErrorWatcher = null;
				};
				await video.play();
				return;
			} catch (err) {
				lastError = err;
				this.cancelLoopErrorWatcher?.();
				this.evictFailedPooledVideo(source.url, video);
			}
		}
		this.reportPlaybackFailure(lastError);
	}

	/**
	 * 클립마다 <video> 를 하나씩 두고 재사용한다. WebKitGTK 에서 `src=` 재대입은 이전
	 * GStreamer 파이프라인을 메인 스레드에서 동기 해체하는데, 그 파이프라인의 demuxer
	 * 스레드가 bus 동기 핸들러에서 메인 스레드를 기다리는 순간과 겹치면 서로 기다리며
	 * 웹뷰 전체가 멈춘다. 첫 클립은 마운트된 요소를 쓰고, 다른 클립은 같은
	 * 부모 아래 같은 스타일의 숨은 형제 요소를 만든다.
	 * 또한 데스크톱 `blob:` URL에서도 `stacked_alpha` 여부가 유실되지 않도록
	 * `dataset.naiaStackedAlpha`와 `dataset.naiaResolvedPath`를 기록한다.
	 */
	private videoForPooledClip(
		url: string,
		isStackedAlpha = false,
		resolvedPath?: string,
	): HTMLVideoElement {
		const mounted = this.mountedVideo;
		if (!mounted) throw new Error("NVA video is not mounted");
		const pooled = this.clipVideos.get(url);
		if (pooled) {
			markVideoStackedAlpha(pooled, isStackedAlpha, resolvedPath);
			return pooled;
		}
		let video: HTMLVideoElement;
		if (this.clipVideos.size === 0 && !mounted.dataset.naiaClipUrl) {
			video = mounted;
		} else {
			video = document.createElement("video");
			video.playsInline = true;
			video.muted = true;
			video.crossOrigin = mounted.crossOrigin;
			video.style.cssText = mounted.style.cssText;
			mounted.parentNode?.insertBefore(video, mounted.nextSibling);
		}
		video.src = url;
		video.dataset.naiaClipUrl = url;
		markVideoStackedAlpha(video, isStackedAlpha, resolvedPath);
		this.clipVideos.set(url, video);
		return video;
	}

	private async playIdle(): Promise<void> {
		if (!this.video || this.disposed) return;
		const generation = this.generation;
		const fallbackClip =
			this.speakingVisual &&
			this.speechStage?.assetsLoaded === false &&
			!this.speechStage.speaking
				? this.config.manifest.animations.talking?.clip
				: undefined;
		const override = this.idleOverride
			? this.config.manifest.animations[this.idleOverride]?.clip
			: undefined;
		await this.playClip(
			fallbackClip ?? override ?? defaultClipOf(this.config.manifest).video,
			true,
			true,
			undefined,
			generation,
			!fallbackClip,
		).then(
			() => {
				if (
					generation === this.generation &&
					!this.disposed &&
					!this.mediaFailed &&
					this.video
				) {
					this.waitForInitialPlaybackReady(this.video);
				}
			},
			() => {
				if (generation === this.generation && !this.disposed)
					this.failMedia("NVA idle playback failed");
			},
		);
	}

	private ensureOffscreen(
		width: number,
		height: number,
	): { canvas: HTMLCanvasElement; ctx: CanvasRenderingContext2D } | null {
		if (!this.offscreenCanvas) {
			this.offscreenCanvas = document.createElement("canvas");
			this.offscreenCanvas.width = width;
			this.offscreenCanvas.height = height;
			this.offscreenCtx = this.offscreenCanvas.getContext("2d", {
				alpha: true,
			});
		} else {
			if (this.offscreenCanvas.width !== width)
				this.offscreenCanvas.width = width;
			if (this.offscreenCanvas.height !== height)
				this.offscreenCanvas.height = height;
		}
		if (!this.offscreenCtx) return null;
		this.offscreenCtx.imageSmoothingEnabled = true;
		this.offscreenCtx.imageSmoothingQuality = avatarSmoothingQuality();
		return { canvas: this.offscreenCanvas, ctx: this.offscreenCtx };
	}

	/** 숨은 decode `<video>`를 매 프레임 표시 `<canvas>`에 합성(stacked_alpha / 크로마키 / 절차적 모션). */
	private startDrawLoop(): void {
		if (this.running) return;
		this.running = true;
		let lastDrawAt = 0;
		let lastVideo: HTMLVideoElement | null = null;
		let lastVideoTime = -1;
		let lastClipUrl = "";
		let lastW = 0;
		let lastH = 0;
		let lastZoom = Number.NaN;
		let lastKeyColor: string | null | undefined = null;
		let lastStackedAlphaFailed = false;

		const draw = (timestamp?: number) => {
			if (!this.running) return;
			if (typeof document !== "undefined" && document.hidden) {
				this.raf = 0;
				return;
			}
			const now =
				typeof timestamp === "number" && Number.isFinite(timestamp)
					? timestamp
					: performance.now();
			if (
				isMobileAvatarMode() &&
				lastDrawAt > 0 &&
				now - lastDrawAt < MOBILE_MIN_FRAME_INTERVAL_MS
			) {
				this.raf = requestAnimationFrame(draw);
				return;
			}
			const stage = this.speechStage?.speaking ? this.speechStage : null;
			const video = this.video;
			const source: HTMLVideoElement | HTMLCanvasElement | null = stage
				? stage.canvas
				: video;
			const canvas = this.canvas;
			const ctx = this.ctx;
			const clipUrl = stage
				? ""
				: video?.dataset.naiaClipUrl ||
					this.currentClipUrl ||
					video?.getAttribute("src") ||
					video?.src ||
					"";
			const isStacked =
				!stage &&
				Boolean(video) &&
				(video
					? isStackedAlphaVideoElement(video, clipUrl)
					: isStackedAlphaClipUrl(clipUrl));
			const sourceWidth = stage ? stage.canvas.width : (video?.videoWidth ?? 0);
			const rawHeight = stage ? stage.canvas.height : (video?.videoHeight ?? 0);
			const sourceHeight = isStacked
				? Math.max(1, Math.floor(rawHeight / 2))
				: rawHeight;
			const keyColor = stage ? this.speechKeyColor : this.currentKeyColor;
			const baseMotion = this.motionSpec;
			if (
				source &&
				canvas &&
				ctx &&
				(stage || (video?.readyState ?? 0) >= 2) &&
				sourceWidth > 0 &&
				sourceHeight > 0
			) {
				const sameStaticFrame =
					!stage &&
					!baseMotion &&
					video === lastVideo &&
					video !== null &&
					video.currentTime === lastVideoTime &&
					clipUrl === lastClipUrl &&
					canvas.width === lastW &&
					canvas.height === lastH &&
					this.zoom === lastZoom &&
					keyColor === lastKeyColor &&
					this.stackedAlphaFailed === lastStackedAlphaFailed;
				if (!sameStaticFrame) {
					const smoothingQuality = avatarSmoothingQuality();
					const rect = containRect(
						canvas.width,
						canvas.height,
						sourceWidth,
						sourceHeight,
					);
					ctx.imageSmoothingEnabled = true;
					ctx.imageSmoothingQuality = smoothingQuality;
					ctx.clearRect(0, 0, canvas.width, canvas.height);
					if (rect.dw > 0 && rect.dh > 0) {
						const motionSpec: MotionSpec | null =
							baseMotion && this.activeGesture
								? {
										...baseMotion,
										breath: baseMotion.breath,
										breath_period_s: Math.max(
											1.5,
											Math.min(baseMotion.breath_period_s, 2.2),
										),
										sway_deg: Math.min(
											2.4,
											Math.max(baseMotion.sway_deg * 1.8, 1.6),
										),
										sway_period_s: Math.max(
											2.0,
											Math.min(baseMotion.sway_period_s, 2.6),
										),
									}
								: baseMotion;
						const offscreen = motionSpec
							? this.ensureOffscreen(canvas.width, canvas.height)
							: null;
						const drawTarget = offscreen ? offscreen.ctx : ctx;
						drawTarget.imageSmoothingEnabled = true;
						drawTarget.imageSmoothingQuality = smoothingQuality;

						if (offscreen) {
							offscreen.ctx.clearRect(0, 0, canvas.width, canvas.height);
						}

						const applyDirectZoom = !offscreen && Math.abs(this.zoom - 1) > 1e-4;
						if (applyDirectZoom) {
							ctx.save?.();
							// 위 가장자리를 기준으로 키운다: 가운데 기준이면 확대할 때 머리가 캔버스 위로 잘린다(11/13).
							ctx.translate?.(canvas.width / 2, 0);
							ctx.scale?.(this.zoom, this.zoom);
							ctx.translate?.(-canvas.width / 2, 0);
						}

						let drew = false;
						if (isStacked && video) {
							if (!this.stackedAlphaFailed) {
								try {
									if (!this.stackedAlpha) {
										this.stackedAlpha = this.config.createStackedAlpha
											? this.config.createStackedAlpha()
											: new NvaStackedAlphaGL();
									}
									if (!this.stackedAlpha.draw(video)) {
										throw new Error("stacked-alpha context lost");
									}
									drawTarget.drawImage(
										this.stackedAlpha.canvas,
										rect.dx,
										rect.dy,
										rect.dw,
										rect.dh,
									);
									drew = true;
								} catch (error) {
									this.stackedAlphaFailed = true;
									lastVideoTime = -1;
									this.stackedAlpha?.dispose();
									this.stackedAlpha = null;
									Logger.warn(
										"PrebakedAvatarRenderer",
										"stacked-alpha WebGL failed; drawing top half only",
										{ error: String(error) },
									);
								}
							}
							if (!drew) {
								drawTarget.drawImage(
									video,
									0,
									0,
									sourceWidth,
									sourceHeight,
									rect.dx,
									rect.dy,
									rect.dw,
									rect.dh,
								);
								drew = true;
							}
						} else if (stage instanceof ExpressiveSpeechStage) {
							// Validated RGBA sprites already contain the final matte. WebM
							// keying or alpha repair here can fill transparent arm gaps.
							drawTarget.drawImage(source, rect.dx, rect.dy, rect.dw, rect.dh);
							drew = true;
						} else if (keyColor && !this.keyerFailed) {
							try {
								if (!this.keyer)
									this.keyer = new NvaChromakeyGL({
										mode: "chromakey",
										keyColor,
									});
								else this.keyer.setParams({ mode: "chromakey", keyColor });
								const keyed = this.keyer.process(source, sourceWidth, sourceHeight);
								drawTarget.drawImage(keyed, rect.dx, rect.dy, rect.dw, rect.dh);
								drew = true;
							} catch {
								// WebGL2 unavailable or context lost — fall back to a plain
								// (possibly opaque-backdrop) draw rather than a blank canvas.
								this.keyerFailed = true;
							}
						} else if (
							this.config.manifest.background?.type === "transparent" &&
							!this.keyerFailed
						) {
							try {
								if (!this.keyer)
									this.keyer = new NvaChromakeyGL({ mode: "alpha-repair" });
								else this.keyer.setParams({ mode: "alpha-repair" });
								const repaired = this.keyer.process(
									source,
									sourceWidth,
									sourceHeight,
								);
								drawTarget.drawImage(
									repaired,
									rect.dx,
									rect.dy,
									rect.dw,
									rect.dh,
								);
								drew = true;
							} catch {
								this.keyerFailed = true;
							}
						}
						if (!drew)
							drawTarget.drawImage(source, rect.dx, rect.dy, rect.dw, rect.dh);

						if (applyDirectZoom) {
							ctx.restore?.();
						}

						if (offscreen) {
							const applyMotionZoom = Math.abs(this.zoom - 1) > 1e-4;
							if (applyMotionZoom) {
								ctx.save?.();
								// 위 가장자리를 기준으로 키운다: 가운데 기준이면 확대할 때 머리가 캔버스 위로 잘린다(11/13).
								ctx.translate?.(canvas.width / 2, 0);
								ctx.scale?.(this.zoom, this.zoom);
								ctx.translate?.(-canvas.width / 2, 0);
							}
							drawWithMotion(
								ctx,
								offscreen.canvas,
								rect,
								motionSpec,
								performance.now(),
							);
							if (applyMotionZoom) {
								ctx.restore?.();
							}
						}
					}
					lastDrawAt = now;
					lastVideo = stage ? null : video;
					lastVideoTime = stage || !video ? -1 : video.currentTime;
					lastClipUrl = clipUrl;
					lastW = canvas.width;
					lastH = canvas.height;
					lastZoom = this.zoom;
					lastKeyColor = keyColor;
					lastStackedAlphaFailed = this.stackedAlphaFailed;
				}
			}
			this.raf = requestAnimationFrame(draw);
		};
		this.onForegroundDrawResume = () => {
			if (!this.running || this.raf || this.disposed) return;
			lastDrawAt = 0;
			lastVideoTime = -1;
			this.raf = requestAnimationFrame(draw);
		};
		this.installForegroundListeners();
		if (typeof document === "undefined" || !document.hidden) {
			this.raf = requestAnimationFrame(draw);
		}
	}

	private resumeForegroundPlayback(): void {
		if (this.disposed || this.mediaFailed) return;
		if (
			this.pendingForegroundRecovery ||
			this.video?.error ||
			this.video?.readyState === 0
		) {
			this.pendingForegroundRecovery = false;
			void this.playIdle();
		} else if (this.video && this.video.src && this.video.paused) {
			// Mobile browsers pause the <video> in the background; resume it.
			try {
				void this.video.play()?.catch(() => {});
			} catch {
				// Synchronous play() throw: the next clip cycle resumes playback.
			}
		}
	}

	private installForegroundListeners(): void {
		if (typeof document === "undefined" || this.removeVisibilityListener) {
			return;
		}
		const onVisibilityChange = () => {
			if (this.disposed || this.mediaFailed) return;
			if (document.hidden) {
				if (this.raf) {
					cancelAnimationFrame(this.raf);
					this.raf = 0;
				}
			} else {
				this.resumeForegroundPlayback();
				this.onForegroundDrawResume?.();
			}
		};
		const onPageShow = () => {
			onVisibilityChange();
		};
		document.addEventListener("visibilitychange", onVisibilityChange);
		this.removeVisibilityListener = () => {
			document.removeEventListener("visibilitychange", onVisibilityChange);
		};
		if (typeof window !== "undefined") {
			window.addEventListener("pageshow", onPageShow);
			this.removePageShowListener = () => {
				window.removeEventListener("pageshow", onPageShow);
			};
		}
	}

	private clearPlaybackTimers(): void {
		for (const cancel of this.playbackTimers.values()) cancel();
		this.playbackTimers.clear();
	}

	interrupt(): void {
		this.clearPlaybackTimers();
		this.generation++;
		this.cancelOneShot?.();
		this.activeGesture = false;
		this.greetingGestureActive = false;
		this.cancelLoopErrorWatcher?.();
		this.speakingVisual = false;
		this.speechStage?.stop();
		this.config.onSpeaking?.(false);
		void this.playIdle();
	}

	stop(preserveMedia = false): void {
		this.disposed = true;
		this.removeInitialReadyListeners?.();
		this.removeInitialReadyListeners = null;
		this.clearPlaybackTimers();
		this.removeWebLoopErrorListener?.();
		this.running = false;
		this.onForegroundDrawResume = null;
		this.removeVisibilityListener?.();
		this.removeVisibilityListener = null;
		this.removePageShowListener?.();
		this.removePageShowListener = null;
		this.stopIdleGestureLoop();
		if (this.raf) cancelAnimationFrame(this.raf);
		this.raf = 0;
		this.cancelLoopErrorWatcher?.();
		this.stackedAlpha?.dispose();
		this.stackedAlpha = null;
		this.keyer?.dispose();
		this.keyer = null;
		this.offscreenCanvas = null;
		this.offscreenCtx = null;
		this.interrupt();
		this.cancelPrefetchedSpeechTiming();
		this.disposeSpareSpeechStage();
		this.speechStage?.dispose();
		this.speechStage = null;
		for (const v of this.clipVideos.values()) {
			v.pause();
			if (this.useWebClipBlobs) {
				v.removeAttribute("src");
				if (v !== this.mountedVideo) {
					try {
						if (typeof v.load === "function") v.load();
					} catch {
						// Ignore teardown load errors (e.g. jsdom).
					}
				}
			}
			if (!preserveMedia && v !== this.mountedVideo) v.remove();
		}
		for (const url of this.clipBlobUrls.values()) URL.revokeObjectURL(url);
		this.clipBlobUrls.clear();
		if (this.useWebClipBlobs || !preserveMedia) this.assetBlobCache.clear();
		if (!preserveMedia) {
			this.clipVideos.clear();
		}
		this.clipVideos.clear();
		this.assetBlobCache.clear();
		this.video?.pause();
		this.video = null;
		if (!preserveMedia) this.mountedVideo = null;
		this.canvas = null;
		this.ctx = null;
	}
}
