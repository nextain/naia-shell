/**
 * FR-VOICE.16 Phase 2b (#420): the per-sentence TTS orchestration, extracted
 * from ChatArea. The pipeline owns the request lifecycle (active-request set,
 * AbortControllers, recent-utterance ring, once-per-session local-voice
 * notice) and enforces the single-owner synthesis contract:
 *
 *  - Every sentence passes through `ttsTextFilter` before synthesis.
 *  - A sentence is synthesized at most once. An NVA `PrebakedAvatarRenderer`
 *    authored clip is the one exception: it carries its own recorded voice for
 *    an exact known phrase, so playing it replaces synthesis instead of racing
 *    it. The renderer only ever reacts to real playback via setSpeakingVisual.
 *  - NVA mouth motion (naia-shell#760, SoT 8) uses the canonical player.
 *    Shell TTS sentences get an "aligned" plan (or gateway/G2P browser-timed
 *    plan in web/kiosk mode) driven by that sentence's audio clock; browser
 *    speech gets a "browser-timed" plan driven by time since onstart and
 *    revised on boundary events. Plan sources are ports (speech-timing.ts);
 *    with no source the NVA stays idle. Web VRM uses the queued speech clock
 *    and audio signal, or browser speech timing for a system utterance.
 *  - Client-side providers speak through the browser's speechSynthesis.
 *  - Every other provider is synthesized in the Shell (the new-core agent has
 *    no TTS); the 6GB local path is admitted through LocalVoiceScheduler.
 *  - Local voice engines (naia-local-voice, vllm) never fall back to browser
 *    TTS when not in kiosk mode; they reveal text and emit a once-per-session
 *    system notice instead.
 *
 * ChatArea wires its stateful callbacks (reveal mask, cascade job counter,
 * output stage, stores, renderer, queue, config, i18n, IPC) through
 * SentenceTtsPipelineDeps and calls the public interface only.
 */
import {
	buildAudioTimedSpeechPlanFromWords,
	createAudioTimedBrowserSpeechPlan,
	createGatewayBrowserTimedSpeech,
	synthesizePronunciationWordsFromText,
} from "../avatar/nva-speech/browser-speech-plan";
import { createGatewayAlignedPlanSource } from "../avatar/nva-speech/gateway-aligned-plan";
import {
	type AlignedSpeechPlanSource,
	type AudioPlaybackClock,
	type AvatarSpeechTiming,
	type BrowserSpeechPlanSource,
	type PreparedSpeech,
	type SpeechEmotionOptions,
	type SpeechPlan,
	getAlignedSpeechPlanSource,
	getBrowserSpeechPlanSource,
	isAlignedPlan,
	isBrowserTimedPlan,
} from "../avatar/nva-speech/speech-timing";
import {
	SPEECH_UNITS,
	normalizeShortSpeechEvents,
	validateSpeechPlan,
} from "../avatar/nva-speech/vendor/speech-plan.js";
import type { TtsProviderId } from "../config";
import { getLocale } from "../i18n";
import { isKioskDemo } from "../kiosk-demo/flag";
import { Logger } from "../logger";
import { PcmStreamSource, wavDurationSeconds } from "../voice/audio-queue";
import {
	type ZeroShotTtsRoutePreset,
	getActiveStudioVoiceRefPreset,
} from "../voice/zero-shot-clone-router";
import type { EmotionName } from "../vrm/expression";
import {
	type VrmLipSyncSource,
	createAudioVrmLipSync,
	createBrowserVrmLipSync,
} from "../vrm/lip-sync";
import { usesWebAgentCore } from "../web-runtime/mas-web-core";
import { estimateTtsCost } from "./cost";
import { getTtsProviderMeta } from "./index";
import { runKioskVoiceSlot } from "./kiosk-voice-gate";
import type { LocalVoiceScheduler } from "./local-voice-scheduler";
import {
	cancelPulipTts,
	isPulipRuntimeSupported,
	shouldUsePulipForBrowserTts,
	speakWithPulipTts,
} from "./pulip-tts";
import { resolveEffectiveTtsProvider } from "./resolve-web-tts-provider";
import { resolveUtteranceSpeechEmotion } from "./speech-emotion";
import { type TtsVisemeEvent, synthesizeTts } from "./synthesize";
import { ttsTextFilter } from "./text-filter";
import { isVoiceWarmingHold } from "./warming-hold";

const TAG = "tts-pipeline";

function scaleSpeechPlanDuration(
	plan: SpeechPlan,
	durationSeconds: number,
): SpeechPlan {
	if (!Number.isFinite(durationSeconds) || durationSeconds <= 0) {
		return plan;
	}
	const targetUs = Math.max(100_000, Math.round(durationSeconds * 1_000_000));
	const sourceUs = plan.audio?.duration_us ?? 0;
	if (sourceUs <= 0 || Math.abs(targetUs - sourceUs) < 10_000) {
		return plan;
	}
	const scale = targetUs / sourceUs;
	const events = plan.events.map((event, index) => {
		const isFirst = index === 0 && event.start_us === 0;
		const isLast = index === plan.events.length - 1;
		const scaledStart = isFirst ? 0 : Math.round(event.start_us * scale);
		const scaledEnd = isLast
			? targetUs
			: Math.max(scaledStart + 1, Math.round(event.end_us * scale));
		return {
			...event,
			start_us: scaledStart,
			end_us: scaledEnd,
		};
	});
	for (let i = 1; i < events.length; i += 1) {
		const prev = events[i - 1]!;
		const curr = events[i]!;
		if (curr.start_us < prev.end_us) {
			curr.start_us = prev.end_us;
		}
		if (curr.end_us <= curr.start_us) {
			curr.end_us = Math.min(targetUs, curr.start_us + 1);
		}
	}
	return {
		...plan,
		audio: {
			...plan.audio,
			duration_us: targetUs,
		},
		events,
	};
}

/**
 * Longest a sentence's sound waits for its aligned plan to load before it
 * plays anyway (idle mouth, never a late or guessed start). Later
 * sentences usually have their plan ready while the previous one plays.
 */
export const ALIGNED_PLAN_WAIT_MS = 3000;

export interface PipelineVoiceConfig {
	voice?: string;
	ttsProvider?: string;
	localVoiceEnabled?: boolean;
	ttsApiKey?: string;
	naiaKey?: string;
	gatewayUrl?: string;
	vllmHost?: string;
	vllmTtsHost?: string;
}

export interface TtsSynthesisResult {
	reqId: string;
	seq: number;
	text: string;
	provider: string;
	voice?: string;
	audioBase64: string;
	elapsedMs: number;
	audioDurationSeconds: number | null;
	localReferenceAudioPresent: boolean;
	vllmTtsHost?: string;
}

export interface CascadeSpeechRenderer {
	hasAuthoredClip(text: string): boolean;
	playAuthoredClip(
		text: string,
		callbacks: { onPlaybackReady: () => void; onPlaybackFailure: () => void },
	): Promise<unknown>;
	setSpeakingVisual(on: boolean): void;
	/** Canonical NVA player entry (optional: non-NVA renderers omit it). */
	playSpeechTiming?(timing: AvatarSpeechTiming): Promise<boolean>;
	/** Load an aligned plan before its sound starts (sound waits for it). */
	prepareSpeechTiming?(
		plan: SpeechPlan,
		options?: SpeechEmotionOptions,
	): Promise<PreparedSpeech | null>;
	prefetchSpeechTiming?(
		plan: SpeechPlan,
		options?: SpeechEmotionOptions,
	): Promise<PreparedSpeech | null>;
	cancelPrefetchedSpeechTiming?(): void;
	/** True when the loaded avatar carries the canonical speech set. */
	canPlaySpeechPlans?(): boolean;
	updateSpeechPlan?(plan: SpeechPlan): boolean;
	warmSpeechAssets?(): Promise<void>;
	/** Optional emotion expression setter (no-op on legacy renderers). */
	setEmotion?(emotion: EmotionName, intensity?: number): void;
}

export interface OrderedTtsQueue {
	reserveSeq(): number;
	enqueueOrderedStream?(
		seq: number,
		stream: PcmStreamSource,
		callbacks: {
			onPlaybackStart: (playback?: AudioPlaybackClock) => void;
			onPlaybackUnavailable: () => void;
			onPlaybackFailure?: () => void;
			onPlaybackEnd?: () => void;
		},
	): void;
	enqueueOrdered(
		seq: number,
		audioBase64: string,
		callbacks: {
			onPlaybackStart: (playback?: AudioPlaybackClock) => void;
			onPlaybackUnavailable: () => void;
			onPlaybackFailure?: () => void;
			onPlaybackEnd?: () => void;
			beforePlayback?: () => Promise<unknown>;
		},
	): void;
	skipOrdered(seq: number): void;
}

export interface TtsCostEntry {
	inputTokens: number;
	outputTokens: number;
	cost: number;
	provider: string;
	model: string;
}

export interface SentenceTtsPipelineDeps {
	getVoiceConfig(): PipelineVoiceConfig | null;
	getRenderer(): CascadeSpeechRenderer | null | undefined;
	getVrmLipSyncSink?(): ((source: VrmLipSyncSource | null) => void) | null;
	getQueue(): OrderedTtsQueue | null;
	getScheduler(): LocalVoiceScheduler | null;
	generateRequestId(): string;
	/**
	 * Reserve a slot in the progressive-reveal mask for the raw sentence (before
	 * TTS text filtering) and return its idempotent reveal callback. Calling the
	 * returned callback unmasks the sentence and settles any held avatar
	 * expression when no other TTS work remains active.
	 */
	reserveReveal(rawSentence: string): () => void;
	/** Increment the active authored-clip counter; returned fn decrements it. */
	beginCascadeJob(): () => void;
	setOutputStage(stage: "tts" | "render"): void;
	/** Current turn generation; browser utterance callbacks ignore stale turns. */
	getBrowserTurnGeneration(): number;
	/** Current global avatar emotion (fallback when a sentence has no inline tag). */
	getCurrentEmotion?(): EmotionName;
	/** Update/reset global avatar emotion when an active utterance settles. */
	setCurrentEmotion?(emotion: EmotionName): void;
	/** Composite speaking state (playing ref + React state + avatar store). */
	setSpeaking(on: boolean): void;
	/** Called when one real speech source begins playback. */
	onPlaybackStart?(): void;
	getLocalRefAudioB64(): string | null;
	addCostEntry(entry: TtsCostEntry): void;
	/** Receives an accepted, non-stale synthesis result for local diagnostics. */
	onSynthesisResult?(result: TtsSynthesisResult): void | Promise<void>;
	onPlaybackFailure?(): void;
	/**
	 * Perform the actual local-voice-unavailable notification (probe + system
	 * localized message). The once-per-session guard lives in the pipeline.
	 */
	notifyLocalVoiceUnavailable(): Promise<void>;
	/** Aligned plan port for Shell TTS audio (defaults to the speech-timing registry). */
	getAlignedSpeechPlanSource?(): AlignedSpeechPlanSource | null;
	/** Browser-timed plan port for speechSynthesis (defaults to the registry). */
	getBrowserSpeechPlanSource?(): BrowserSpeechPlanSource | null;
	/** Active `.nct` v0.2 zero-shot voice clone preset (defaults to Studio active preset). */
	getZeroShotPreset?():
		| (ZeroShotTtsRoutePreset & {
				referenceAudioBase64?: string;
				localVoxCpm2BaseUrl?: string;
				fetchImpl?: typeof fetch;
		  })
		| null;
}

export interface SentenceTtsPipeline {
	sendSentence(
		sentence: string,
		options?: {
			prefetchId?: string;
			reservedSeq?: number;
			skipSpeechPlan?: boolean;
			emotion?: EmotionName;
			intensity?: number;
			/**
			 * Held with the ready sound just before it plays (one-shot visuals that
			 * must precede the mouth). `speechPlanReady` tells whether a mouth plan
			 * will play; a rejection or a never-ready plan never blocks the sound.
			 */
			beforePlayback?: (info: {
				speechPlanReady: Promise<boolean>;
			}) => Promise<unknown>;
			onSentenceSettled?: (outcome: SentenceTtsOutcome) => void;
			onPlaybackStarted?: () => void;
		},
	): void;
	/** Synthesize one future sentence through the normal TTS/plan path without playing it. */
	prefetchSentence(
		sentence: string,
		options: {
			prefetchId: string;
			prefetchGroupId?: string;
			prepareAvatar?: boolean;
			emotion?: EmotionName;
			intensity?: number;
		},
	): Promise<void>;
	/** Prepare a prefetched sentence's standby avatar stage after its predecessor starts. */
	preparePrefetchedSpeechTiming(prefetchId: string): Promise<void>;
	/** Discard the one prefetched page and any staged canonical plan it owns. */
	cancelPrefetch(prefetchGroupId?: string): void;
	/** Barge-in/new turn: drop pending requests and cancel in-flight synthesis. */
	interrupt(options?: { preservePrefetchId?: string }): void;
	/** Session teardown: interrupt + clear the recent-utterance ring. */
	dispose(): void;
	/** Re-arm the one-time local-voice-unavailable notice (new session/turn). */
	rearmLocalVoiceNotice(): void;
	hasActiveRequests(): boolean;
	/** Recent filtered sentences spoken by Naia (echo-cancellation ring, max 6). */
	recentTexts(): readonly string[];
}

export type SentenceTtsOutcome =
	| "played"
	| "unavailable"
	| "failed"
	| "cancelled";

interface AlignedPlanResolution {
	plan: SpeechPlan | null;
	sha: string;
	arrivalMs: number | null;
	arrivedAt: string | null;
}

interface PrefetchVoiceConfig {
	provider: string;
	voice?: string;
	naiaKey?: string;
	gatewayUrl?: string;
	vllmHost?: string;
	vllmTtsHost?: string;
	localRefAudioBase64: string | null;
	zeroShotRefSha256: string | null;
}

interface PrefetchedSpeech {
	audioBase64: string;
	costUsd?: number;
	elapsedMs: number;
	audioDurationSeconds: number | null;
	provider: string;
	voice?: string;
	localReferenceAudioPresent: boolean;
	vllmTtsHost?: string;
	config: PrefetchVoiceConfig;
	planResult: Promise<AlignedPlanResolution | null> | null;
	prepared: Promise<PreparedSpeech | null> | null;
	renderer: CascadeSpeechRenderer | null | undefined;
	speechEmotion: SpeechEmotionOptions;
}

interface PrefetchEntry {
	groupId: string;
	text: string;
	consumed: boolean;
	controller: AbortController;
	promise: Promise<PrefetchedSpeech | null>;
}

interface AlignedStageCandidate {
	seq: number;
	epoch: number;
	stageOwnerId?: string;
	renderer: CascadeSpeechRenderer;
	planResult: Promise<AlignedPlanResolution | null>;
	prepared: Promise<PreparedSpeech | null> | null;
	speechEmotion?: SpeechEmotionOptions;
	started: boolean;
	cancelled: boolean;
}

interface PrefetchedStageOwner {
	id: string;
	consumed: boolean;
}

const FROZEN_SPEECH_UNIT_SET = new Set<string>(SPEECH_UNITS);
const INLINE_VISEME_ZERO_SHA256 = "0".repeat(64);
const INLINE_VISEME_TAIL_US = 120_000;

/**
 * Convert Azure Dragon inline viseme timestamps into a canonical NVA
 * `SpeechPlan` (0-RTT, avoiding POST `/v1/studio/speech-plan?wait=true`).
 */
export function buildSpeechPlanFromVisemes(options: {
	text: string;
	visemes?: readonly TtsVisemeEvent[];
	speechPlan?: SpeechPlan;
	durationSeconds?: number | null;
}): SpeechPlan | null {
	if (options.speechPlan && validateSpeechPlan(options.speechPlan).ok) {
		return options.speechPlan;
	}
	const raw = options.visemes;
	if (!Array.isArray(raw) || raw.length === 0) return null;

	const deduped = new Map<number, string>();
	for (const item of raw) {
		if (
			!item ||
			typeof item.audio_offset_us !== "number" ||
			!Number.isFinite(item.audio_offset_us) ||
			item.audio_offset_us < 0
		) {
			continue;
		}
		const startUs = Math.round(item.audio_offset_us);
		const unit = FROZEN_SPEECH_UNIT_SET.has(item.unit) ? item.unit : "sil";
		deduped.set(startUs, unit);
	}
	if (deduped.size === 0) return null;

	const sorted = Array.from(deduped.entries())
		.sort((a, b) => a[0] - b[0])
		.map(([start_us, unit]) => ({ start_us, unit }));
	const lastStart = sorted[sorted.length - 1].start_us;
	const knownDurationUs =
		options.durationSeconds != null &&
		Number.isFinite(options.durationSeconds) &&
		options.durationSeconds > 0
			? Math.round(options.durationSeconds * 1_000_000)
			: null;
	const durationUs = Math.max(
		knownDurationUs ?? lastStart + INLINE_VISEME_TAIL_US,
		lastStart + 80_000,
	);

	const events: Array<{ unit: string; start_us: number; end_us: number }> = [];
	if (sorted[0].start_us > 0) {
		events.push({ unit: "sil", start_us: 0, end_us: sorted[0].start_us });
	}
	for (let i = 0; i < sorted.length; i++) {
		const start_us = sorted[i].start_us;
		const end_us = i + 1 < sorted.length ? sorted[i + 1].start_us : durationUs;
		if (end_us > start_us) {
			events.push({ unit: sorted[i].unit, start_us, end_us });
		}
	}
	if (events.length === 0) return null;
	const normalized = normalizeShortSpeechEvents(events);
	const plan: SpeechPlan = {
		version: "1",
		text: options.text,
		quality_mode: "aligned",
		audio: {
			sha256: INLINE_VISEME_ZERO_SHA256,
			duration_us: durationUs,
		},
		aligner: {
			provider: "azure-viseme",
			version: "1",
			model_sha256: INLINE_VISEME_ZERO_SHA256,
		},
		events: normalized as SpeechPlan["events"],
	};
	return validateSpeechPlan(plan).ok ? plan : null;
}

function shouldRequestInlineVisemes(
	provider: string,
	renderer: CascadeSpeechRenderer | null | undefined,
	skipSpeechPlan: boolean,
): boolean {
	return (
		provider === "nextain" &&
		!skipSpeechPlan &&
		Boolean(renderer?.playSpeechTiming) &&
		renderer?.canPlaySpeechPlans?.() !== false
	);
}

export function createSentenceTtsPipeline(
	deps: SentenceTtsPipelineDeps,
): SentenceTtsPipeline {
	const activeRequests = new Set<string>();
	const abortControllers = new Map<string, AbortController>();
	const prefetched = new Map<string, PrefetchEntry>();
	const alignedStageCandidates = new Map<number, AlignedStageCandidate>();
	const activeSentenceSettlements = new Set<
		(outcome: SentenceTtsOutcome) => void
	>();
	let prefetchedStageOwner: PrefetchedStageOwner | null = null;
	const recentTexts: string[] = [];
	let localVoiceUnavailableNoticed = false;
	let prefetchTail: Promise<void> = Promise.resolve();
	let activePrefetchGroup: string | null = null;
	/** Bumped by interrupt(): late plans from a superseded turn never start. */
	let speechEpoch = 0;
	let lastStartedSpeechSeq: number | null = null;
	let nextUtteranceId = 0;
	let activePlaybackUtteranceId: number | null = null;

	function activateUtteranceEmotion(
		utteranceId: number,
		speechEmotion: SpeechEmotionOptions,
		renderer?: CascadeSpeechRenderer | null,
	): void {
		activePlaybackUtteranceId = utteranceId;
		const targetRenderer = renderer ?? deps.getRenderer();
		targetRenderer?.setEmotion?.(
			speechEmotion.emotion ?? "neutral",
			speechEmotion.intensity ?? 0,
		);
	}

	function releaseUtteranceEmotion(
		utteranceId: number,
		renderer?: CascadeSpeechRenderer | null,
	): void {
		if (activePlaybackUtteranceId !== utteranceId) return;
		activePlaybackUtteranceId = null;
		const targetRenderer = renderer ?? deps.getRenderer();
		targetRenderer?.setEmotion?.("neutral", 0);
		deps.setCurrentEmotion?.("neutral");
	}

	function resetActiveUtteranceEmotion(): void {
		if (activePlaybackUtteranceId === null) return;
		activePlaybackUtteranceId = null;
		deps.getRenderer()?.setEmotion?.("neutral", 0);
		deps.setCurrentEmotion?.("neutral");
	}

	function createSentenceSettler(
		onSettled?: (outcome: SentenceTtsOutcome) => void,
	): (outcome: SentenceTtsOutcome) => void {
		let settled = false;
		const settle = (outcome: SentenceTtsOutcome) => {
			if (settled) return;
			settled = true;
			activeSentenceSettlements.delete(settle);
			onSettled?.(outcome);
		};
		if (onSettled) activeSentenceSettlements.add(settle);
		return settle;
	}

	function beginAlignedStagePrefetch(
		candidate: AlignedStageCandidate,
	): Promise<PreparedSpeech | null> | null {
		if (candidate.started || candidate.cancelled) return candidate.prepared;
		candidate.started = true;
		candidate.prepared = candidate.planResult.then(async (resolution) => {
			if (
				candidate.cancelled ||
				candidate.epoch !== speechEpoch ||
				!resolution?.plan
			)
				return null;
			const startedAt = Date.now();
			Logger.debug(TAG, "aligned speech standby prepare start", {
				seq: candidate.seq,
				at: new Date(startedAt).toISOString(),
				sha: resolution.sha,
			});
			const owner = candidate.stageOwnerId
				? {
						id: candidate.stageOwnerId,
						consumed: prefetched.get(candidate.stageOwnerId)?.consumed ?? true,
					}
				: null;
			prefetchedStageOwner = owner;
			try {
				const prepared =
					(await candidate.renderer.prefetchSpeechTiming?.(
						resolution.plan,
						candidate.speechEmotion,
					)) ?? null;
				if (candidate.cancelled || prefetchedStageOwner !== owner) return null;
				if (!prepared) prefetchedStageOwner = null;
				Logger.debug(TAG, "aligned speech standby prepare end", {
					seq: candidate.seq,
					elapsedMs: Date.now() - startedAt,
					ready: Boolean(prepared),
					sha: resolution.sha,
				});
				return candidate.epoch === speechEpoch ? prepared : null;
			} catch (error) {
				if (prefetchedStageOwner === owner) prefetchedStageOwner = null;
				Logger.warn(TAG, "aligned speech standby prepare failed", {
					seq: candidate.seq,
					sha: resolution.sha,
					error: error instanceof Error ? error.name : "unknown",
				});
				return null;
			}
		});
		return candidate.prepared;
	}

	function registerAlignedStageCandidate(
		seq: number | string,
		renderer: CascadeSpeechRenderer,
		planResult: Promise<AlignedPlanResolution | null>,
		stageOwnerId?: string,
		seededPrepared?: Promise<PreparedSpeech | null> | null,
		speechEmotion?: SpeechEmotionOptions,
	): AlignedStageCandidate | null {
		if (
			typeof seq !== "number" ||
			!Number.isSafeInteger(seq) ||
			!renderer.prefetchSpeechTiming
		)
			return null;
		const candidate: AlignedStageCandidate = {
			seq,
			epoch: speechEpoch,
			stageOwnerId,
			renderer,
			planResult,
			prepared: seededPrepared ?? null,
			speechEmotion,
			started: Boolean(seededPrepared),
			cancelled: false,
		};
		alignedStageCandidates.set(seq, candidate);
		if (lastStartedSpeechSeq === seq - 1) beginAlignedStagePrefetch(candidate);
		return candidate;
	}

	function markSpeechSequenceStarted(seq: number | string): void {
		if (typeof seq !== "number" || !Number.isSafeInteger(seq)) return;
		lastStartedSpeechSeq = seq;
		alignedStageCandidates.delete(seq);
		const next = alignedStageCandidates.get(seq + 1);
		if (next) beginAlignedStagePrefetch(next);
	}

	function cancelRendererPrefetchedStage(): void {
		deps.getRenderer()?.cancelPrefetchedSpeechTiming?.();
		prefetchedStageOwner = null;
	}

	// Default aligned source: the gateway shell_audio route, using the same
	// login key and gateway URL as Naia TTS. In web/kiosk mode, when the
	// shell_audio route is unavailable, falls back to Studio's
	// /v1/studio/speech-plan/units + Hangul/Latin pronunciation timing.
	const gatewayAlignedSource = createGatewayAlignedPlanSource({
		getConfig: () => deps.getVoiceConfig(),
	});
	const defaultGatewayWithUnitsSource: AlignedSpeechPlanSource = async (
		request,
	) => {
		const aligned = await gatewayAlignedSource(request);
		if (aligned) return aligned;
		if (
			(!usesWebAgentCore() && !isKioskDemo()) ||
			request.audio.kind !== "whole"
		) {
			return null;
		}
		const cfg = deps.getVoiceConfig();
		return createAudioTimedBrowserSpeechPlan(
			{
				text: request.text,
				locale: request.lang || getLocale() || "ko-KR",
				audioBase64: request.audio.audioBase64,
				durationSeconds: request.audio.durationSeconds ?? undefined,
			},
			{
				getConfig: () => ({
					gatewayUrl: cfg?.gatewayUrl,
					locale: request.lang || getLocale() || "ko-KR",
				}),
				getNaiaKey: async () => cfg?.naiaKey,
			},
		);
	};

	const defaultWebBrowserSource: BrowserSpeechPlanSource = ({ text, lang }) => {
		const cfg = deps.getVoiceConfig();
		const ctrlPromise = createGatewayBrowserTimedSpeech(
			text,
			lang || getLocale() || "ko-KR",
			{
				getConfig: () => ({
					gatewayUrl: cfg?.gatewayUrl,
					locale: lang || getLocale() || "ko-KR",
				}),
				getNaiaKey: async () => cfg?.naiaKey,
			},
		);
		let activeCtrl: Awaited<typeof ctrlPromise> = null;
		return {
			ready: ctrlPromise.then((ctrl) => {
				activeCtrl = ctrl;
				ctrl?.markStarted();
				return ctrl?.initialPlan ?? null;
			}),
			boundary(charIndex, elapsedMicros) {
				if (!activeCtrl) return null;
				const elapsedSec =
					typeof elapsedMicros === "number" && Number.isFinite(elapsedMicros)
						? elapsedMicros / 1_000_000
						: undefined;
				return activeCtrl.updateForBoundary(charIndex, elapsedSec);
			},
			end() {
				return null;
			},
		};
	};

	const hasExplicitAlignedSource = () =>
		Boolean(deps.getAlignedSpeechPlanSource || getAlignedSpeechPlanSource());

	const alignedSource = () =>
		deps.getAlignedSpeechPlanSource
			? deps.getAlignedSpeechPlanSource()
			: (getAlignedSpeechPlanSource() ??
				(deps.getVoiceConfig()?.naiaKey ||
				usesWebAgentCore() ||
				isKioskDemo()
					? defaultGatewayWithUnitsSource
					: null));
	const browserSource = () =>
		deps.getBrowserSpeechPlanSource
			? deps.getBrowserSpeechPlanSource()
			: (getBrowserSpeechPlanSource() ??
				(usesWebAgentCore() || isKioskDemo()
					? defaultWebBrowserSource
					: null));

	// Strict single-audio-engine mutual exclusion between AudioQueue (cloud/DragonHD)
	// and browser speechSynthesis: at most ONE engine may produce audio at any instant.
	const activeQueueSeqs = new Set<number>();
	const pendingQueueSeqs = new Set<number>();
	let queueIdleWaiters: Array<() => void> = [];
	let browserSpeechPromise: Promise<void> | null = null;
	let resolveBrowserSpeech: (() => void) | null = null;

	const notifyQueueIdle = () => {
		if (
			activeQueueSeqs.size > 0 ||
			pendingQueueSeqs.size > 0 ||
			queueIdleWaiters.length === 0
		) {
			return;
		}
		const waiters = queueIdleWaiters;
		queueIdleWaiters = [];
		for (const resolve of waiters) resolve();
	};

	const markQueuePending = (seq: number) => {
		pendingQueueSeqs.add(seq);
	};

	const markQueuePendingCleared = (seq: number) => {
		if (pendingQueueSeqs.delete(seq)) {
			notifyQueueIdle();
		}
	};

	const markQueuePlaybackStarted = (seq: number) => {
		pendingQueueSeqs.delete(seq);
		activeQueueSeqs.add(seq);
	};

	const markQueuePlaybackFinished = (seq: number) => {
		const removedActive = activeQueueSeqs.delete(seq);
		const removedPending = pendingQueueSeqs.delete(seq);
		if (removedActive || removedPending) {
			notifyQueueIdle();
		}
	};

	const beginBrowserSpeech = () => {
		if (resolveBrowserSpeech) {
			const prev = resolveBrowserSpeech;
			resolveBrowserSpeech = null;
			browserSpeechPromise = null;
			prev();
		}
		browserSpeechPromise = new Promise<void>((resolve) => {
			resolveBrowserSpeech = resolve;
		});
		const currentPromise = browserSpeechPromise;
		return () => {
			if (browserSpeechPromise === currentPromise) {
				const finish = resolveBrowserSpeech;
				resolveBrowserSpeech = null;
				browserSpeechPromise = null;
				finish?.();
			}
		};
	};

	const releaseAllAudioEngineGates = () => {
		activeQueueSeqs.clear();
		pendingQueueSeqs.clear();
		notifyQueueIdle();
		if (resolveBrowserSpeech) {
			const finish = resolveBrowserSpeech;
			resolveBrowserSpeech = null;
			browserSpeechPromise = null;
			finish();
		}
	};

	const waitForAudioEnginesIdle = async (epoch: number) => {
		while (
			epoch === speechEpoch &&
			(activeQueueSeqs.size > 0 ||
				pendingQueueSeqs.size > 0 ||
				browserSpeechPromise !== null)
		) {
			if (activeQueueSeqs.size > 0 || pendingQueueSeqs.size > 0) {
				await new Promise<void>((resolve) => queueIdleWaiters.push(resolve));
			} else if (browserSpeechPromise) {
				await browserSpeechPromise;
			}
		}
	};

	const waitForBrowserSpeechIdle = async (epoch: number) => {
		while (epoch === speechEpoch && browserSpeechPromise !== null) {
			await browserSpeechPromise;
		}
	};

	function trackVrmAudio(
		text: string,
		lang: string,
		playback?: AudioPlaybackClock,
	) {
		const setSource = deps.getVrmLipSyncSink?.();
		if (setSource) {
			setSource(playback ? createAudioVrmLipSync(text, lang, playback) : null);
		}
	}

	function isPrefetchInGroup(prefetchId: string, groupId: string): boolean {
		return prefetchId === groupId || prefetchId.startsWith(`${groupId}/`);
	}

	function cancelPrefetch(
		prefetchGroupId?: string,
		includeConsumed = true,
	): void {
		let cancelled = false;
		for (const [id, entry] of prefetched) {
			if (prefetchGroupId && !isPrefetchInGroup(id, prefetchGroupId)) continue;
			if (!includeConsumed && entry.consumed) continue;
			cancelled = true;
			entry.controller.abort();
			prefetched.delete(id);
		}
		if (!prefetchGroupId || activePrefetchGroup === prefetchGroupId)
			activePrefetchGroup = null;
		// Starting the following page's prefetch also retires the previous
		// group's bookkeeping. Entries already consumed by sendSentence still
		// own their prepared canonical stage until that sentence's play callback
		// promotes it; do not cancel it just because the new group is starting.
		const owner = prefetchedStageOwner;
		const ownsPreparedStage =
			!prefetchGroupId ||
			Boolean(
				owner &&
					isPrefetchInGroup(owner.id, prefetchGroupId) &&
					(includeConsumed || !owner.consumed),
			);
		if (ownsPreparedStage && (cancelled || includeConsumed))
			cancelRendererPrefetchedStage();
	}

	function clearPrefetchesExcept(preservePrefetchId?: string): void {
		const keepPreparedStage = Boolean(
			preservePrefetchId &&
				prefetchedStageOwner &&
				isPrefetchInGroup(prefetchedStageOwner.id, preservePrefetchId),
		);
		for (const [id, entry] of prefetched) {
			if (preservePrefetchId && isPrefetchInGroup(id, preservePrefetchId))
				continue;
			entry.controller.abort();
			prefetched.delete(id);
		}
		if (preservePrefetchId) activePrefetchGroup = preservePrefetchId;
		else activePrefetchGroup = null;
		if (!keepPreparedStage) cancelRendererPrefetchedStage();
	}

	function resolveActiveZeroShotPreset() {
		const candidate = deps.getZeroShotPreset
			? deps.getZeroShotPreset()
			: getActiveStudioVoiceRefPreset();
		return candidate?.tts_mode === "zero_shot_clone" ? candidate : undefined;
	}

	function shouldAttachLocalRefAudio(provider: string): boolean {
		// VoxCPM2 local/bridge TTS is retired from service routing.
		// Never attach local VoxCPM2 ref audio for "nextain" (or retired local providers).
		void provider;
		return false;
	}

	function snapshotPrefetchConfig(
		voiceCfg: PipelineVoiceConfig | null,
		provider: string,
	): PrefetchVoiceConfig {
		const zeroShot = resolveActiveZeroShotPreset();
		return {
			provider,
			voice: voiceCfg?.voice,
			naiaKey: voiceCfg?.naiaKey,
			gatewayUrl: voiceCfg?.gatewayUrl,
			vllmHost: voiceCfg?.vllmHost,
			vllmTtsHost: voiceCfg?.vllmTtsHost,
			localRefAudioBase64: shouldAttachLocalRefAudio(provider)
				? deps.getLocalRefAudioB64()
				: null,
			zeroShotRefSha256: zeroShot?.ref_sha256 ?? null,
		};
	}

	function samePrefetchConfig(
		prepared: PrefetchVoiceConfig,
		voiceCfg: PipelineVoiceConfig | null,
	): boolean {
		const current = snapshotPrefetchConfig(
			voiceCfg,
			voiceCfg?.ttsProvider ?? "edge",
		);
		return (
			prepared.provider === current.provider &&
			prepared.voice === current.voice &&
			prepared.naiaKey === current.naiaKey &&
			prepared.gatewayUrl === current.gatewayUrl &&
			prepared.vllmHost === current.vllmHost &&
			prepared.vllmTtsHost === current.vllmTtsHost &&
			prepared.localRefAudioBase64 === current.localRefAudioBase64 &&
			prepared.zeroShotRefSha256 === current.zeroShotRefSha256
		);
	}

	function requestAlignedPlanResult(
		renderer: CascadeSpeechRenderer | null | undefined,
		request: Parameters<AlignedSpeechPlanSource>[0],
		seq: number | string,
	): Promise<AlignedPlanResolution | null> | null {
		const source = alignedSource();
		if (
			!renderer?.playSpeechTiming ||
			renderer.canPlaySpeechPlans?.() === false ||
			!source
		)
			return null;
		const explicitOnlyAligned = hasExplicitAlignedSource();
		const requestedAt = Date.now();
		return source(request)
			.catch((error) => {
				Logger.warn(TAG, "aligned speech plan failed", {
					seq,
					error: error instanceof Error ? error.name : "unknown",
				});
				return null;
			})
			.then((resolved) => {
				const arrivalMs = Date.now() - requestedAt;
				const sha = resolved?.audio?.sha256?.slice(0, 8) ?? "unavailable";
				const arrivedAt = new Date().toISOString();
				Logger.debug(TAG, "aligned speech plan arrived", {
					seq,
					at: arrivedAt,
					elapsedMs: arrivalMs,
					available: Boolean(resolved),
					sha,
					textLength: request.text.length,
				});
				if (resolved) {
					const accepted = explicitOnlyAligned
						? isAlignedPlan(resolved)
						: isAlignedPlan(resolved) || isBrowserTimedPlan(resolved);
					if (!accepted) {
						Logger.warn(TAG, "aligned port returned a non-aligned plan", {
							quality_mode: resolved.quality_mode,
						});
						return { plan: null, sha, arrivalMs, arrivedAt };
					}
				}
				return { plan: resolved, sha, arrivalMs, arrivedAt };
			});
	}

	/**
	 * Ask the aligned plan port for this exact sound. `beforePlayback` (whole
	 * sound only) holds the sound until the plan is loaded into the player, so
	 * mouth and sound start together; `start` then plays it on the sound's own
	 * clock. Without a plan in time the avatar stays idle (no late start).
	 */
	function requestAlignedPlan(
		renderer: CascadeSpeechRenderer | null | undefined,
		request: Parameters<AlignedSpeechPlanSource>[0],
		seq: number | string,
		prefetchedPlan?: Promise<AlignedPlanResolution | null> | null,
		prefetchedPrepared?: Promise<PreparedSpeech | null> | null,
		stageOwnerId?: string,
		speechEmotion?: SpeechEmotionOptions,
	): {
		beforePlayback?: () => Promise<unknown>;
		start: (playback?: AudioPlaybackClock, onPromoted?: () => void) => void;
	} | null {
		if (
			!renderer?.playSpeechTiming ||
			renderer.canPlaySpeechPlans?.() === false
		)
			return null;
		const planResult =
			prefetchedPlan ?? requestAlignedPlanResult(renderer, request, seq);
		if (!planResult) return null;
		const epoch = speechEpoch;
		let planSha = "unavailable";
		let planArrivalMs: number | null = null;
		const plan = planResult.then((resolution) => {
			planArrivalMs = resolution?.arrivalMs ?? null;
			planSha = resolution?.sha ?? "unavailable";
			return resolution?.plan ?? null;
		});

		const prepareSpeech = renderer.prepareSpeechTiming?.bind(renderer);
		if (prepareSpeech && request.audio.kind === "whole") {
			const stageCandidate = registerAlignedStageCandidate(
				seq,
				renderer,
				planResult,
				stageOwnerId,
				prefetchedPrepared,
				speechEmotion,
			);
			let prepared: Promise<PreparedSpeech | null> | null = null;
			let timedOut = false;
			const prepare = () => {
				if (!prepared) {
					const waitStartedAt = Date.now();
					const loadSpeech = planResult.then(async (resolution) => {
						const resolved = resolution?.plan ?? null;
						if (epoch !== speechEpoch || !resolved || timedOut) return null;
						const prepareStartedAt = Date.now();
						Logger.debug(TAG, "aligned speech prepare start", {
							seq,
							at: new Date(prepareStartedAt).toISOString(),
							planArrivalAt: resolution?.arrivedAt ?? null,
							sha: planSha,
						});
						let result: PreparedSpeech | null = null;
						try {
							result =
								(await stageCandidate?.prepared) ??
								(await prefetchedPrepared) ??
								null;
							if (epoch !== speechEpoch || timedOut) return null;
							if (!result)
								result = await prepareSpeech(resolved, speechEmotion);
						} catch (error) {
							Logger.warn(TAG, "aligned speech prepare failed", {
								seq,
								sha: planSha,
								error: error instanceof Error ? error.name : "unknown",
							});
						}
						Logger.debug(TAG, "aligned speech prepare end", {
							seq,
							elapsedMs: Date.now() - prepareStartedAt,
							ready: Boolean(result),
							sha: planSha,
						});
						return result;
					});
					let timeout: ReturnType<typeof setTimeout> | undefined;
					const limited = new Promise<null>((resolve) => {
						timeout = setTimeout(() => {
							timedOut = true;
							if (stageCandidate) stageCandidate.cancelled = true;
							cancelRendererPrefetchedStage();
							Logger.debug(TAG, "aligned speech prepare limit reached", {
								seq,
								limitMs: ALIGNED_PLAN_WAIT_MS,
								elapsedMs: Date.now() - waitStartedAt,
								planArrived: planArrivalMs !== null,
								sha: planSha,
							});
							resolve(null);
						}, ALIGNED_PLAN_WAIT_MS);
					});
					prepared = Promise.race([loadSpeech, limited]).finally(() => {
						if (timeout !== undefined) clearTimeout(timeout);
					});
				}
				return prepared;
			};
			return {
				beforePlayback: prepare,
				start: (playback, onPromoted) => {
					const finishStart = () => {
						if (epoch !== speechEpoch) return;
						if (stageOwnerId && prefetchedStageOwner?.id === stageOwnerId)
							prefetchedStageOwner = null;
						markSpeechSequenceStarted(seq);
						onPromoted?.();
					};
					if (!playback) {
						Logger.debug(TAG, "aligned speech play skipped", {
							seq,
							reason: "missing_playback_clock",
							playCalled: false,
							sha: planSha,
						});
						finishStart();
						return;
					}
					void prepare().then((ready) => {
						if (epoch !== speechEpoch) return;
						if (!ready) {
							Logger.debug(TAG, "aligned speech play skipped", {
								seq,
								reason: timedOut ? "prepare_limit" : "prepare_unavailable",
								playCalled: false,
								sha: planSha,
							});
							finishStart();
							return;
						}
						Logger.debug(TAG, "aligned speech play called", {
							seq,
							at: new Date().toISOString(),
							playCalled: true,
							sha: planSha,
						});
						try {
							const playing = ready.play(playback.clock);
							finishStart();
							void playing.then(
								(played) => {
									Logger.debug(TAG, "aligned speech play settled", {
										seq,
										played,
										sha: planSha,
									});
								},
								(error) =>
									Logger.warn(TAG, "aligned speech play failed", {
										seq,
										sha: planSha,
										error: error instanceof Error ? error.name : "unknown",
									}),
							);
						} catch (error) {
							Logger.warn(TAG, "aligned speech play failed", {
								seq,
								sha: planSha,
								error: error instanceof Error ? error.name : "unknown",
							});
							finishStart();
						}
					});
				},
			};
		}

		return {
			start: (playback, onPromoted) => {
				const finishStart = () => {
					if (epoch !== speechEpoch) return;
					if (stageOwnerId && prefetchedStageOwner?.id === stageOwnerId)
						prefetchedStageOwner = null;
					markSpeechSequenceStarted(seq);
					onPromoted?.();
				};
				if (!playback) {
					finishStart();
					return;
				}
				void plan.then((resolved) => {
					if (epoch !== speechEpoch) return;
					if (!resolved) {
						finishStart();
						return;
					}
					const playing = renderer.playSpeechTiming?.({
						plan: resolved,
						clock: playback.clock,
						...speechEmotion,
					});
					finishStart();
					void playing?.catch((error) =>
						Logger.warn(TAG, "aligned speech play failed", {
							seq,
							sha: planSha,
							error: error instanceof Error ? error.name : "unknown",
						}),
					);
				});
			},
		};
	}

	function preparePrefetchedStage(
		id: string,
		entry: PrefetchEntry,
	): Promise<void> {
		return entry.promise.then(async (cached) => {
			if (
				!cached ||
				entry.controller.signal.aborted ||
				prefetched.get(id) !== entry
			)
				return;
			if (cached.prepared) {
				await cached.prepared;
				return;
			}
			const renderer = cached.renderer;
			if (!renderer?.prefetchSpeechTiming || !cached.planResult) return;
			cached.prepared = cached.planResult.then(async (resolution) => {
				if (
					entry.controller.signal.aborted ||
					prefetched.get(id) !== entry ||
					!resolution?.plan
				)
					return null;
				const owner: PrefetchedStageOwner = {
					id,
					consumed: entry.consumed,
				};
				prefetchedStageOwner = owner;
				try {
					const prepared =
						(await renderer.prefetchSpeechTiming?.(
							resolution.plan,
							cached.speechEmotion,
						)) ?? null;
					if (prefetchedStageOwner !== owner) return null;
					if (!prepared) prefetchedStageOwner = null;
					return prepared;
				} catch (error) {
					if (prefetchedStageOwner === owner) prefetchedStageOwner = null;
					Logger.warn(TAG, "aligned speech prefetch prepare failed", {
						prefetchId: id,
						error: error instanceof Error ? error.name : "unknown",
					});
					return null;
				}
			});
			await cached.prepared;
		});
	}

	function prefetchSentence(
		sentence: string,
		options: {
			prefetchId: string;
			prefetchGroupId?: string;
			prepareAvatar?: boolean;
			emotion?: EmotionName;
			intensity?: number;
		},
	): Promise<void> {
		const id = options.prefetchId.trim();
		const groupId = options.prefetchGroupId ?? id.split("/")[0] ?? id;
		if (!id || !groupId) return Promise.resolve();
		const lockedPrefetchEmotion = resolveUtteranceSpeechEmotion(
			sentence,
			options.emotion ?? deps.getCurrentEmotion?.(),
			options.intensity,
		);
		const prefetchSpeechEmotion: SpeechEmotionOptions = {
			emotion: lockedPrefetchEmotion.emotion,
			intensity: lockedPrefetchEmotion.intensity,
		};
		const voiceCfg = deps.getVoiceConfig();
		const clean = ttsTextFilter.filter(
			sentence,
			voiceCfg?.voice ||
				(typeof document !== "undefined"
					? document.documentElement.lang
					: undefined),
		);
		const provider = voiceCfg?.ttsProvider ?? "edge";
		const renderer = deps.getRenderer();
		if (
			!clean ||
			getTtsProviderMeta(provider)?.isClientSide ||
			renderer?.hasAuthoredClip(clean)
		)
			return Promise.resolve();
		const existing = prefetched.get(id);
		if (existing)
			return options.prepareAvatar
				? preparePrefetchedStage(id, existing)
				: existing.promise.then(() => undefined);
		if (activePrefetchGroup && activePrefetchGroup !== groupId)
			cancelPrefetch(activePrefetchGroup, false);
		activePrefetchGroup = groupId;

		const controller = new AbortController();
		const entry: PrefetchEntry = {
			groupId,
			text: clean,
			consumed: false,
			controller,
			promise: Promise.resolve(null),
		};
		prefetched.set(id, entry);
		const isCurrent = () =>
			prefetched.get(id) === entry && !controller.signal.aborted;
		const work = prefetchTail.then(
			async (): Promise<PrefetchedSpeech | null> => {
				if (!isCurrent()) return null;
				const latestVoiceCfg = deps.getVoiceConfig();
				const latestProvider = latestVoiceCfg?.ttsProvider ?? "edge";
				const config = snapshotPrefetchConfig(latestVoiceCfg, latestProvider);
				const startedAt = performance.now();
				const speechRendererForPrefetch = deps.getRenderer();
				const wantsInlineVisemes = shouldRequestInlineVisemes(
					latestProvider,
					speechRendererForPrefetch,
					false,
				);
				const zeroShotPreset = resolveActiveZeroShotPreset();
				const prefetchReq = {
					text: clean,
					voice: latestVoiceCfg?.voice,
					provider: latestProvider as TtsProviderId,
					naiaKey: latestVoiceCfg?.naiaKey,
					gatewayUrl: latestVoiceCfg?.gatewayUrl,
					vllmHost: latestVoiceCfg?.vllmHost,
					vllmTtsHost: latestVoiceCfg?.vllmTtsHost,
					localRefAudioBase64: shouldAttachLocalRefAudio(latestProvider)
						? (config.localRefAudioBase64 ?? undefined)
						: undefined,
					...(zeroShotPreset ? { zeroShotPreset } : {}),
					signal: controller.signal,
					streamPcm: false,
					...(wantsInlineVisemes ? { includeVisemes: true } : {}),
				};
				const synthesize = () => synthesizeTts(prefetchReq);
				const localScheduler = deps.getScheduler();
				const { audioBase64, costUsd, visemes, speechPlan } =
					latestProvider === "naia-local-voice" && localScheduler
						? await localScheduler.schedule(synthesize)
						: isKioskDemo() && latestProvider === "nextain"
							? await runKioskVoiceSlot(synthesize, controller.signal)
							: await synthesize();
				if (!isCurrent()) return null;
				const elapsedMs = Math.max(
					0,
					Math.round(performance.now() - startedAt),
				);
				const audioDurationSeconds = wavDurationSeconds(audioBase64);
				const speechRenderer = deps.getRenderer();
				const speechLang =
					typeof document !== "undefined" ? document.documentElement.lang : "";
				const inlinePlan = buildSpeechPlanFromVisemes({
					text: clean,
					visemes,
					speechPlan,
					durationSeconds: audioDurationSeconds,
				});
				const planRequest = {
					text: clean,
					lang: speechLang,
					audio: {
						kind: "whole" as const,
						audioBase64,
						durationSeconds: audioDurationSeconds,
					},
					signal: controller.signal,
				};
				const planResult = inlinePlan
					? Promise.resolve<AlignedPlanResolution>({
							plan: inlinePlan,
							sha: inlinePlan.audio.sha256?.slice(0, 8) ?? "visemes",
							arrivalMs: 0,
							arrivedAt: new Date().toISOString(),
						})
					: requestAlignedPlanResult(
							speechRenderer,
							planRequest,
							`prefetch:${id}`,
						);
				if (!isCurrent()) return null;

				const ttsCost =
					costUsd != null
						? costUsd
						: estimateTtsCost(
								latestProvider,
								clean.length,
								latestVoiceCfg?.voice,
							);
				if (ttsCost > 0) {
					const isNaiaTts = latestProvider === "nextain";
					deps.addCostEntry({
						inputTokens: 0,
						outputTokens: 0,
						cost: ttsCost,
						provider: latestProvider,
						model: isNaiaTts ? "tts:nextain" : `tts:${latestProvider}`,
					});
				}
				Logger.info(TAG, "slide narration prefetch audio ready", {
					prefetchId: id,
					elapsedMs,
					planRequested: Boolean(planResult),
					avatarRequested: options.prepareAvatar === true,
				});
				return {
					audioBase64,
					costUsd,
					elapsedMs,
					audioDurationSeconds,
					provider: latestProvider,
					voice: latestVoiceCfg?.voice,
					localReferenceAudioPresent:
						latestProvider === "naia-local-voice" &&
						Boolean(config.localRefAudioBase64),
					vllmTtsHost: latestVoiceCfg?.vllmTtsHost,
					config,
					planResult,
					prepared: null,
					renderer: speechRenderer,
					speechEmotion: prefetchSpeechEmotion,
				} satisfies PrefetchedSpeech;
			},
		);
		entry.promise = work.catch((error) => {
			if (isCurrent()) {
				Logger.warn(TAG, "slide narration prefetch failed", {
					prefetchId: id,
					error: error instanceof Error ? error.name : "unknown",
				});
			}
			return null;
		});
		const readiness = entry.promise.then(async (cached) => {
			if (!cached) return;
			if (cached.planResult) await cached.planResult;
			if (options.prepareAvatar) await preparePrefetchedStage(id, entry);
		});
		prefetchTail = readiness.then(
			() => undefined,
			() => undefined,
		);
		return readiness;
	}

	function sendPrefetchedSentence(
		sentence: string,
		clean: string,
		prefetchId: string,
		entry: PrefetchEntry,
		seq: number,
		reqId: string,
		utteranceId: number,
		speechEmotion: SpeechEmotionOptions,
		reserved: () => void,
		revealText: () => void,
		settleSentence: (outcome: SentenceTtsOutcome) => void,
		onPlaybackStarted?: () => void,
	): void {
		deps.setOutputStage("tts");
		activeRequests.add(reqId);
		void entry.promise.then((prepared) => {
			if (!activeRequests.has(reqId)) {
				prefetched.delete(prefetchId);
				settleSentence("cancelled");
				return;
			}
			if (entry.controller.signal.aborted) {
				prefetched.delete(prefetchId);
				activeRequests.delete(reqId);
				deps.getQueue()?.skipOrdered(seq);
				settleSentence("cancelled");
				return;
			}
			if (
				!prepared ||
				!samePrefetchConfig(prepared.config, deps.getVoiceConfig())
			) {
				prefetched.delete(prefetchId);
				activeRequests.delete(reqId);
				if (entry.controller.signal.aborted) {
					deps.getQueue()?.skipOrdered(seq);
					settleSentence("cancelled");
					return;
				}
				sendSentence(
					sentence,
					{
						reservedSeq: seq,
						reservedReveal: reserved,
						emotion: speechEmotion.emotion,
						intensity: speechEmotion.intensity,
						onPlaybackStarted,
					},
					settleSentence,
				);
				return;
			}
			const result: TtsSynthesisResult = {
				reqId,
				seq,
				text: clean,
				provider: prepared.provider,
				voice: prepared.voice,
				audioBase64: prepared.audioBase64,
				elapsedMs: prepared.elapsedMs,
				audioDurationSeconds: prepared.audioDurationSeconds,
				localReferenceAudioPresent: prepared.localReferenceAudioPresent,
				vllmTtsHost: prepared.vllmTtsHost,
			};
			void Promise.resolve(deps.onSynthesisResult?.(result)).catch((error) =>
				Logger.warn(TAG, "TTS diagnostic capture failed", {
					reqId,
					error: String(error),
				}),
			);
			activeRequests.delete(reqId);
			prefetched.delete(prefetchId);
			const queue = deps.getQueue();
			if (!queue || !prepared.audioBase64) {
				queue?.skipOrdered(seq);
				markSpeechSequenceStarted(seq);
				settleSentence("unavailable");
				return;
			}
			const renderer = deps.getRenderer();
			const sameEmotion =
				prepared.speechEmotion.emotion === speechEmotion.emotion &&
				prepared.speechEmotion.intensity === speechEmotion.intensity;
			const alignedPlan = requestAlignedPlan(
				renderer,
				{
					text: clean,
					lang:
						typeof document !== "undefined"
							? document.documentElement.lang
							: "",
					audio: {
						kind: "whole",
						audioBase64: prepared.audioBase64,
						durationSeconds: prepared.audioDurationSeconds,
					},
				},
				seq,
				prepared.planResult,
				prepared.renderer === renderer && sameEmotion
					? prepared.prepared
					: null,
				prefetchId,
				speechEmotion,
			);
			const prefetchEpoch = speechEpoch;
			queue.enqueueOrdered(seq, prepared.audioBase64, {
				onPlaybackStart: (playback) => {
					markQueuePlaybackStarted(seq);
					activateUtteranceEmotion(utteranceId, speechEmotion, renderer);
					trackVrmAudio(clean, getLocale(), playback);
					revealText();
					deps.onPlaybackStart?.();
					if (alignedPlan) {
						alignedPlan.start(playback, onPlaybackStarted);
					} else {
						markSpeechSequenceStarted(seq);
						onPlaybackStarted?.();
					}
				},
				onPlaybackUnavailable: () => {
					markQueuePlaybackFinished(seq);
					releaseUtteranceEmotion(utteranceId, renderer);
					revealText();
					markSpeechSequenceStarted(seq);
					settleSentence("unavailable");
				},
				onPlaybackFailure: () => {
					markQueuePlaybackFinished(seq);
					releaseUtteranceEmotion(utteranceId, renderer);
					settleSentence("failed");
				},
				onPlaybackEnd: () => {
					markQueuePlaybackFinished(seq);
					releaseUtteranceEmotion(utteranceId, renderer);
					settleSentence("played");
				},
				beforePlayback: async () => {
					await waitForBrowserSpeechIdle(prefetchEpoch);
					if (alignedPlan?.beforePlayback) {
						return alignedPlan.beforePlayback();
					}
					return undefined;
				},
			});
		});
	}

	function sendSentence(
		sentence: string,
		options: {
			prefetchId?: string;
			reservedSeq?: number;
			reservedReveal?: () => void;
			skipSpeechPlan?: boolean;
			emotion?: EmotionName;
			intensity?: number;
			beforePlayback?: (info: {
				speechPlanReady: Promise<boolean>;
			}) => Promise<unknown>;
			onSentenceSettled?: (outcome: SentenceTtsOutcome) => void;
			onPlaybackStarted?: () => void;
		} = {},
		inheritedSettlement?: (outcome: SentenceTtsOutcome) => void,
	): void {
		// Preserve the original Markdown in chat, but send only natural speech
		// text to the selected voice engine.
		const voiceCfg = deps.getVoiceConfig();
		const clean = ttsTextFilter.filter(
			sentence,
			voiceCfg?.voice ||
				(typeof document !== "undefined"
					? document.documentElement.lang
					: undefined),
		);
		if (!clean) {
			(inheritedSettlement ?? options.onSentenceSettled)?.("unavailable");
			return;
		}
		const lockedEmotion = resolveUtteranceSpeechEmotion(
			sentence,
			options.emotion ?? deps.getCurrentEmotion?.(),
			options.intensity,
		);
		const speechEmotion: SpeechEmotionOptions = {
			emotion: lockedEmotion.emotion,
			intensity: lockedEmotion.intensity,
		};
		const utteranceId = ++nextUtteranceId;
		const reqId = deps.generateRequestId();
		const settleSentence =
			inheritedSettlement ?? createSentenceSettler(options.onSentenceSettled);
		const reserved = options.reservedReveal ?? deps.reserveReveal(sentence);
		let revealed = false;
		const revealText = () => {
			if (revealed) return;
			revealed = true;
			reserved();
		};
		const cascadeAvatar = deps.getRenderer();
		const skipSpeechPlan = options.skipSpeechPlan === true;
		// Caller hold (options.beforePlayback) joined with the plan's own gate;
		// both run together and neither can keep the sound from playing.
		const holdPlayback = (speechPlanReady: Promise<boolean>) =>
			Promise.resolve()
				.then(() => options.beforePlayback?.({ speechPlanReady }))
				.catch(() => undefined);
		const gateEpoch = speechEpoch;
		const playbackGate = (planGate?: () => Promise<unknown>) => {
			return async () => {
				await waitForBrowserSpeechIdle(gateEpoch);
				if (!options.beforePlayback) {
					return planGate ? planGate() : undefined;
				}
				const speechPlanReady = planGate
					? planGate().then(Boolean, () => false)
					: Promise.resolve(false);
				return Promise.all([speechPlanReady, holdPlayback(speechPlanReady)]);
			};
		};

		// 자기발화 텍스트 필터용 — 이 턴에 말한 문장을 기록 (최근 6문장 링버퍼).
		recentTexts.push(clean);
		if (recentTexts.length > 6) recentTexts.shift();

		// Pre-baked NVA authored clip: when the avatar bundle carries a recorded
		// clip for this exact phrase, play that clip and skip Shell TTS so its
		// own audio does not collide with synthesized speech.
		if (cascadeAvatar?.hasAuthoredClip(clean)) {
			deps.setOutputStage("render");
			const endCascadeJob = deps.beginCascadeJob();
			void cascadeAvatar
				.playAuthoredClip(clean, {
					onPlaybackReady: () => {
						activateUtteranceEmotion(utteranceId, speechEmotion, cascadeAvatar);
						revealText();
						deps.onPlaybackStart?.();
						options.onPlaybackStarted?.();
					},
					onPlaybackFailure: () => {
						releaseUtteranceEmotion(utteranceId, cascadeAvatar);
						revealText();
						deps.onPlaybackFailure?.();
						settleSentence("unavailable");
					},
				})
				.then(
					() => {
						releaseUtteranceEmotion(utteranceId, cascadeAvatar);
						settleSentence("played");
					},
					() => {
						releaseUtteranceEmotion(utteranceId, cascadeAvatar);
						settleSentence("failed");
					},
				)
				.finally(endCascadeJob);
			return;
		}

		// Reserve sequence number BEFORE async request to guarantee order.
		const seq = options.reservedSeq ?? deps.getQueue()?.reserveSeq() ?? 0;
		if (options.prefetchId) {
			const entry = prefetched.get(options.prefetchId);
			if (entry && entry.text === clean && !entry.consumed) {
				entry.consumed = true;
				if (prefetchedStageOwner?.id === options.prefetchId)
					prefetchedStageOwner.consumed = true;
				sendPrefetchedSentence(
					sentence,
					clean,
					options.prefetchId,
					entry,
					seq,
					reqId,
					utteranceId,
					speechEmotion,
					reserved,
					revealText,
					settleSentence,
					options.onPlaybackStarted,
				);
				return;
			}
			if (entry) {
				cancelPrefetch(entry.groupId);
			}
		}
		// (2026-08-18) The 2-sentence local-voice cap is GONE. It shielded the
		// mixed-precision TRT engine whose runaway generation made one sentence
		// take 30-100s; the pure-FP32 engine measures 2-6s/sentence (0/36
		// runaway), so full replies stream fine and the cap only truncated
		// speech ("첫 문장만 나와" — user report).
		activeRequests.add(reqId);
		const ttsProviderForCost = voiceCfg?.ttsProvider ?? "edge";
		const localVoiceScheduler = deps.getScheduler();
		const localVoiceGeneration = localVoiceScheduler?.generation ?? 0;
		if (ttsProviderForCost === "naia-local-voice") {
			localVoiceScheduler?.noteSentence(seq);
			const capReveal = () => {
				if (isVoiceWarmingHold()) {
					setTimeout(capReveal, 1_000);
					return;
				}
				revealText();
			};
			setTimeout(capReveal, 5_000);
		}
		if (
			voiceCfg?.localVoiceEnabled &&
			ttsProviderForCost !== "naia-local-voice"
		) {
			Logger.warn(
				TAG,
				"voice identity mismatch — local engine enabled but speaking via other provider",
				{
					provider: ttsProviderForCost,
					voice: voiceCfg?.voice,
				},
			);
		}

		// Helper: speak text via browser's built-in speechSynthesis (free, no key).
		const speakViaSpeechSynthesis = () => {
			if (
				typeof window !== "undefined" &&
				"speechSynthesis" in window &&
				typeof SpeechSynthesisUtterance !== "undefined"
			) {
				const browserGeneration = deps.getBrowserTurnGeneration();
				const isCurrentBrowserTurn = () =>
					browserGeneration === deps.getBrowserTurnGeneration();
				const utter = new SpeechSynthesisUtterance(clean);
				if (usesWebAgentCore()) {
					const requestedVoice = voiceCfg?.voice?.trim();
					const voices =
						typeof window.speechSynthesis.getVoices === "function"
							? window.speechSynthesis.getVoices()
							: [];
					const locale = getLocale();
					const matchedVoice =
						(requestedVoice
							? voices.find(
									(v) =>
										v.voiceURI === requestedVoice || v.name === requestedVoice,
								)
							: undefined) ??
						voices.find(
							(v) => v.lang?.toLowerCase() === locale.toLowerCase(),
						) ??
						voices.find(
							(v) =>
								v.lang?.toLowerCase().split("-")[0] ===
								locale.toLowerCase().split("-")[0],
						);
					if (matchedVoice) {
						utter.voice = matchedVoice;
						utter.lang =
							matchedVoice.lang || document.documentElement.lang || "ko-KR";
					} else {
						utter.lang = locale;
					}
				} else {
					utter.lang =
						voiceCfg?.voice || document.documentElement.lang || "ko-KR";
				}
				const planSource = skipSpeechPlan ? null : browserSource();
				const activeRenderer = deps.getRenderer() ?? cascadeAvatar;
				const vrmTiming =
					!skipSpeechPlan && deps.getVrmLipSyncSink?.()
						? createBrowserVrmLipSync(clean, utter.lang)
						: null;
				const session =
					activeRenderer?.playSpeechTiming && planSource
						? planSource({ text: clean, lang: utter.lang })
						: null;
				const localWords = !skipSpeechPlan
					? synthesizePronunciationWordsFromText(clean)
					: [];
				let playedImmediatePlan = false;
				const epoch = speechEpoch;
				let startedAt = 0;
				// browser-timed only: speechSynthesis exposes no readable sound,
				// so its clock is time since onstart, corrected by boundaries.
				const elapsedSeconds = () =>
					startedAt > 0 ? (performance.now() - startedAt) / 1000 : 0;
				const revise = (plan: SpeechPlan | null) => {
					if (plan && isBrowserTimedPlan(plan))
						(deps.getRenderer() ?? cascadeAvatar)?.updateSpeechPlan?.(plan);
				};
				utter.onstart = () => {
					if (!isCurrentBrowserTurn()) return;
					startedAt = performance.now();
					const rendererNow = deps.getRenderer() ?? cascadeAvatar;
					activateUtteranceEmotion(
						utteranceId,
						speechEmotion,
						rendererNow,
					);
					revealText();
					deps.onPlaybackStart?.();
					markSpeechSequenceStarted(seq);
					options.onPlaybackStarted?.();
					deps.setSpeaking(true);
					if (vrmTiming) deps.getVrmLipSyncSink?.()?.(vrmTiming.start());
					rendererNow?.setSpeakingVisual(true);
					const playLocalFallbackPlan = () => {
						if (
							skipSpeechPlan ||
							playedImmediatePlan ||
							localWords.length === 0
						) {
							return;
						}
						const targetRenderer = deps.getRenderer() ?? cascadeAvatar;
						if (!targetRenderer?.playSpeechTiming) return;
						const immediatePlan = buildAudioTimedSpeechPlanFromWords({
							text: clean,
							locale: utter.lang,
							words: localWords,
						});
						if (immediatePlan && isBrowserTimedPlan(immediatePlan)) {
							playedImmediatePlan = true;
							void targetRenderer.playSpeechTiming({
								plan: immediatePlan,
								clock: elapsedSeconds,
								...speechEmotion,
							});
						}
					};
					// 0-RTT lip-sync: start local G2P SpeechPlan immediately on utter.onstart
					// so a slow or unresolved gateway session.ready never delays mouth movement.
					playLocalFallbackPlan();
					if (session) {
						void session.ready
							.then((plan) => {
								if (epoch !== speechEpoch || !isCurrentBrowserTurn()) return;
								if (!plan || !isBrowserTimedPlan(plan)) return;
								const targetRenderer = deps.getRenderer() ?? cascadeAvatar;
								if (playedImmediatePlan && targetRenderer?.updateSpeechPlan) {
									targetRenderer.updateSpeechPlan(plan);
								} else if (!playedImmediatePlan) {
									void targetRenderer?.playSpeechTiming?.({
										plan,
										clock: elapsedSeconds,
										...speechEmotion,
									});
								}
							})
							.catch(() => {
								// 0-RTT local plan is already running; ignore gateway refinement failures.
							});
					}
				};
				utter.onboundary = (event) => {
					if (!isCurrentBrowserTurn()) return;
					vrmTiming?.boundary(event.charIndex, event.elapsedTime);
					if (session) {
						revise(
							session.boundary(
								event.charIndex,
								Math.round(elapsedSeconds() * 1_000_000),
							),
						);
					}
				};
				const endBrowserSpeech = beginBrowserSpeech();
				utter.onend = () => {
					endBrowserSpeech();
					releaseUtteranceEmotion(
						utteranceId,
						deps.getRenderer() ?? cascadeAvatar,
					);
					if (!isCurrentBrowserTurn()) return;
					if (session)
						revise(session.end(Math.round(elapsedSeconds() * 1_000_000)));
					// Settle hooks behind setSpeaking(false) consult hasActiveRequests —
					// this request must not count itself as still active (#423).
					activeRequests.delete(reqId);
					settleSentence("played");
					deps.setSpeaking(false);
					(deps.getRenderer() ?? cascadeAvatar)?.setSpeakingVisual(false);
				};
				utter.onerror = () => {
					endBrowserSpeech();
					releaseUtteranceEmotion(
						utteranceId,
						deps.getRenderer() ?? cascadeAvatar,
					);
					if (!isCurrentBrowserTurn()) return;
					activeRequests.delete(reqId);
					deps.onPlaybackFailure?.();
					revealText();
					settleSentence("failed");
					markSpeechSequenceStarted(seq);
					deps.setSpeaking(false);
					(deps.getRenderer() ?? cascadeAvatar)?.setSpeakingVisual(false);
				};
				try {
					if (
						window.speechSynthesis.speaking ||
						window.speechSynthesis.pending
					) {
						try {
							window.speechSynthesis.cancel();
						} catch {
							// best-effort cancel of stale utterance
						}
					}
					window.speechSynthesis.speak(utter);
				} catch (error) {
					endBrowserSpeech();
					releaseUtteranceEmotion(
						utteranceId,
						deps.getRenderer() ?? cascadeAvatar,
					);
					activeRequests.delete(reqId);
					revealText();
					settleSentence("failed");
					markSpeechSequenceStarted(seq);
					deps.setSpeaking(false);
					(deps.getRenderer() ?? cascadeAvatar)?.setSpeakingVisual(false);
					Logger.warn(TAG, "Browser TTS could not start", {
						seq,
						error: error instanceof Error ? error.name : "unknown",
					});
				}
			} else {
				Logger.warn(TAG, "Browser TTS not available");
				activeRequests.delete(reqId);
				deps.onPlaybackFailure?.();
				revealText();
				settleSentence("unavailable");
				markSpeechSequenceStarted(seq);
			}
		};

		// PulipTTS (Apache-2.0 ONNX WASM) + custom uploaded browser voice models
		// route through speakWithPulipTts with 0-RTT NVA/VRM lip-sync and instant
		// fallback to window.speechSynthesis on unsupported runtimes, non-Korean
		// text without a custom model, download/network failure, timeout, or worker errors.
		const speakViaBrowser = () => {
			const activeLocale =
				getLocale() ||
				(typeof document !== "undefined" ? document.documentElement.lang : "") ||
				"";
			const activeProvider = voiceCfg?.ttsProvider ?? "browser";
			if (
				shouldUsePulipForBrowserTts({
					provider: activeProvider,
					locale: activeLocale,
					text: clean,
					voice: voiceCfg?.voice,
				}) &&
				isPulipRuntimeSupported()
			) {
				const browserGeneration = deps.getBrowserTurnGeneration();
				const isCurrentBrowserTurn = () =>
					browserGeneration === deps.getBrowserTurnGeneration();
				const epoch = speechEpoch;
				const endBrowserSpeech = beginBrowserSpeech();
				const speechLocale = activeLocale || "ko-KR";
				const localWords = synthesizePronunciationWordsFromText(clean);
				let started = false;
				let finished = false;
				let playedInitialPlan = false;
				let playTimingReady = false;
				let pendingDurationSec: number | null = null;
				let gatewayRefined = false;
				let gatewayRefinedPlan: SpeechPlan | null = null;
				let lastDurationSec = 0;

				const flushPendingPlanUpdate = () => {
					if (
						finished ||
						epoch !== speechEpoch ||
						!isCurrentBrowserTurn() ||
						skipSpeechPlan
					) {
						return;
					}
					const nextDuration = pendingDurationSec;
					pendingDurationSec = null;
					const hasNewDuration =
						nextDuration !== null && nextDuration > lastDurationSec;
					if (hasNewDuration) {
						lastDurationSec = nextDuration;
					}
					const rendererNow = deps.getRenderer() ?? cascadeAvatar;
					if (gatewayRefined && gatewayRefinedPlan) {
						const planToApply =
							lastDurationSec > 0
								? scaleSpeechPlanDuration(gatewayRefinedPlan, lastDurationSec)
								: gatewayRefinedPlan;
						if (isBrowserTimedPlan(planToApply)) {
							rendererNow?.updateSpeechPlan?.(planToApply);
						}
						return;
					}
					if (!hasNewDuration || localWords.length === 0) return;
					const updatedPlan = buildAudioTimedSpeechPlanFromWords({
						text: clean,
						locale: speechLocale,
						words: localWords,
						durationSeconds: lastDurationSec,
					});
					if (updatedPlan && isBrowserTimedPlan(updatedPlan)) {
						rendererNow?.updateSpeechPlan?.(updatedPlan);
					}
				};

				const clearSpeakingState = () => {
					trackVrmAudio(clean, speechLocale, undefined);
					deps.setSpeaking(false);
					(deps.getRenderer() ?? cascadeAvatar)?.setSpeakingVisual(false);
				};

				void speakWithPulipTts({
					text: clean,
					voice: voiceCfg?.voice,
					emotion: lockedEmotion.pulipVector,
					onPlaybackStart: (playback) => {
						if (finished || epoch !== speechEpoch || !isCurrentBrowserTurn()) {
							return;
						}
						started = true;
						const activeRenderer = deps.getRenderer() ?? cascadeAvatar;
						activateUtteranceEmotion(
							utteranceId,
							speechEmotion,
							activeRenderer,
						);
						revealText();
						deps.onPlaybackStart?.();
						markSpeechSequenceStarted(seq);
						options.onPlaybackStarted?.();
						deps.setSpeaking(true);

						const initialDuration = playback.duration?.();
						if (
							typeof initialDuration === "number" &&
							Number.isFinite(initialDuration) &&
							initialDuration > 0
						) {
							lastDurationSec = initialDuration;
						}

						if (!skipSpeechPlan && activeRenderer?.playSpeechTiming) {
							const initialPlan =
								localWords.length > 0
									? buildAudioTimedSpeechPlanFromWords({
											text: clean,
											locale: speechLocale,
											words: localWords,
											durationSeconds:
												lastDurationSec > 0 ? lastDurationSec : undefined,
										})
									: null;
							if (initialPlan && isBrowserTimedPlan(initialPlan)) {
								playedInitialPlan = true;
								void Promise.resolve(
									activeRenderer.playSpeechTiming({
										plan: initialPlan,
										clock: playback.clock,
										...speechEmotion,
									}),
								).then(() => {
									playTimingReady = true;
									flushPendingPlanUpdate();
								});
							}
							if (browserSource()) {
								const cfg = deps.getVoiceConfig();
								void createAudioTimedBrowserSpeechPlan(
									{
										text: clean,
										locale: speechLocale,
										durationSeconds:
											lastDurationSec > 0 ? lastDurationSec : undefined,
									},
									{
										getConfig: () => ({
											gatewayUrl: cfg?.gatewayUrl,
											locale: speechLocale,
										}),
										getNaiaKey: async () => cfg?.naiaKey,
									},
								)
									.then((refinedPlan) => {
										if (
											finished ||
											epoch !== speechEpoch ||
											!isCurrentBrowserTurn() ||
											!refinedPlan ||
											!isBrowserTimedPlan(refinedPlan)
										) {
											return;
										}
										gatewayRefined = true;
										gatewayRefinedPlan = refinedPlan;
										const targetDuration =
											pendingDurationSec !== null &&
											pendingDurationSec > lastDurationSec
												? pendingDurationSec
												: lastDurationSec;
										const planToApply =
											targetDuration > 0
												? scaleSpeechPlanDuration(refinedPlan, targetDuration)
												: refinedPlan;
										const rendererNow = deps.getRenderer() ?? cascadeAvatar;
										if (playedInitialPlan) {
											if (playTimingReady) {
												if (targetDuration > lastDurationSec) {
													lastDurationSec = targetDuration;
													pendingDurationSec = null;
												}
												rendererNow?.updateSpeechPlan?.(planToApply);
											}
										} else if (rendererNow?.playSpeechTiming) {
											playedInitialPlan = true;
											void Promise.resolve(
												rendererNow.playSpeechTiming({
													plan: planToApply,
													clock: playback.clock,
													...speechEmotion,
												}),
											).then(() => {
												playTimingReady = true;
												flushPendingPlanUpdate();
											});
										}
									})
									.catch(() => {});
							}
						}

						trackVrmAudio(
							clean,
							speechLocale,
							skipSpeechPlan ? undefined : playback,
						);
						activeRenderer?.setSpeakingVisual(true);
					},
					onDurationChange: (nextDuration) => {
						if (
							finished ||
							epoch !== speechEpoch ||
							!isCurrentBrowserTurn() ||
							skipSpeechPlan
						) {
							return;
						}
						if (!Number.isFinite(nextDuration) || nextDuration <= 0) return;
						if (!playTimingReady) {
							if (
								pendingDurationSec === null ||
								nextDuration > pendingDurationSec
							) {
								pendingDurationSec = nextDuration;
							}
							return;
						}
						if (nextDuration <= lastDurationSec) return;
						lastDurationSec = nextDuration;
						const rendererNow = deps.getRenderer() ?? cascadeAvatar;
						if (gatewayRefined) {
							if (gatewayRefinedPlan) {
								const scaledPlan = scaleSpeechPlanDuration(
									gatewayRefinedPlan,
									nextDuration,
								);
								if (isBrowserTimedPlan(scaledPlan)) {
									rendererNow?.updateSpeechPlan?.(scaledPlan);
								}
							}
							return;
						}
						if (localWords.length === 0) return;
						const updatedPlan = buildAudioTimedSpeechPlanFromWords({
							text: clean,
							locale: speechLocale,
							words: localWords,
							durationSeconds: nextDuration,
						});
						if (updatedPlan && isBrowserTimedPlan(updatedPlan)) {
							rendererNow?.updateSpeechPlan?.(updatedPlan);
						}
					},
				})
					.then((result) => {
						finished = true;
						endBrowserSpeech();
						if (epoch !== speechEpoch || !isCurrentBrowserTurn()) {
							releaseUtteranceEmotion(
								utteranceId,
								deps.getRenderer() ?? cascadeAvatar,
							);
							trackVrmAudio(clean, speechLocale, undefined);
							return;
						}
						if (result.cancelled) {
							releaseUtteranceEmotion(
								utteranceId,
								deps.getRenderer() ?? cascadeAvatar,
							);
							activeRequests.delete(reqId);
							settleSentence("cancelled");
							clearSpeakingState();
							return;
						}
						if (!result.played && !started) {
							Logger.warn(
								TAG,
								"PulipTTS produced no audio; falling back to speechSynthesis",
								{ seq },
							);
							speakViaSpeechSynthesis();
							return;
						}
						releaseUtteranceEmotion(
							utteranceId,
							deps.getRenderer() ?? cascadeAvatar,
						);
						activeRequests.delete(reqId);
						settleSentence("played");
						clearSpeakingState();
					})
					.catch((err) => {
						finished = true;
						endBrowserSpeech();
						if (
							epoch !== speechEpoch ||
							!isCurrentBrowserTurn() ||
							!activeRequests.has(reqId)
						) {
							releaseUtteranceEmotion(
								utteranceId,
								deps.getRenderer() ?? cascadeAvatar,
							);
							trackVrmAudio(clean, speechLocale, undefined);
							return;
						}
						Logger.warn(
							TAG,
							"PulipTTS unavailable; falling back to speechSynthesis",
							{
								seq,
								error: err instanceof Error ? err.message : String(err),
							},
						);
						if (!started) {
							speakViaSpeechSynthesis();
							return;
						}
						releaseUtteranceEmotion(
							utteranceId,
							deps.getRenderer() ?? cascadeAvatar,
						);
						activeRequests.delete(reqId);
						deps.onPlaybackFailure?.();
						revealText();
						settleSentence("failed");
						markSpeechSequenceStarted(seq);
						clearSpeakingState();
					});
				return;
			}
			speakViaSpeechSynthesis();
		};

		// Browser speech honours the caller hold too; a browser-timed plan cuts
		// a running gesture, so the hold is told a plan will play.
		const speakViaBrowserAfterHold = () => {
			const needsWait =
				Boolean(options.beforePlayback) ||
				activeQueueSeqs.size > 0 ||
				pendingQueueSeqs.size > 0 ||
				browserSpeechPromise !== null;
			if (!needsWait) {
				speakViaBrowser();
				return;
			}
			const epoch = speechEpoch;
			const activeLocale =
				getLocale() ||
				(typeof document !== "undefined" ? document.documentElement.lang : "") ||
				"";
			const willUsePulip =
				shouldUsePulipForBrowserTts({
					provider: voiceCfg?.ttsProvider ?? "browser",
					locale: activeLocale,
					text: clean,
					voice: voiceCfg?.voice,
				}) && isPulipRuntimeSupported();
			const planned = Boolean(
				!skipSpeechPlan &&
					(willUsePulip || browserSource()) &&
					(deps.getRenderer() ?? cascadeAvatar)?.playSpeechTiming,
			);
			const hold = options.beforePlayback
				? holdPlayback(Promise.resolve(planned))
				: Promise.resolve();
			void hold
				.then(() => waitForAudioEnginesIdle(epoch))
				.then(() => {
					if (epoch !== speechEpoch || !activeRequests.has(reqId)) return;
					speakViaBrowser();
				});
		};

		// Client-side providers (e.g. "browser") don't go to the backend.
		const providerMeta = getTtsProviderMeta(voiceCfg?.ttsProvider ?? "edge");
		if (providerMeta?.isClientSide) {
			deps.getQueue()?.skipOrdered(seq);
			speakViaBrowserAfterHold();
			return;
		}

		// Shell-side TTS synthesis (new-core agent has no TTS capability).
		markQueuePending(seq);
		const abort = new AbortController();
		abortControllers.set(reqId, abort);
		const localRefAudioBase64 = shouldAttachLocalRefAudio(ttsProviderForCost)
			? (deps.getLocalRefAudioB64() ?? undefined)
			: undefined;
		let synthesisStartedAt = 0;
		const streamQueue = deps.getQueue();
		// An aligned plan needs the whole sound before it plays (MFA aligns the
		// finished bytes), so while an NVA speech avatar and a plan source are
		// active the local voice is fetched whole instead of streamed.
		const planBeforeSound = Boolean(
			!skipSpeechPlan &&
				cascadeAvatar?.prepareSpeechTiming &&
				cascadeAvatar.canPlaySpeechPlans?.() &&
				alignedSource(),
		);
		const pcmStream =
			ttsProviderForCost === "naia-local-voice" &&
			streamQueue?.enqueueOrderedStream &&
			!planBeforeSound
				? new PcmStreamSource(24000)
				: null;
		const speechLang =
			typeof document !== "undefined" ? document.documentElement.lang : "";
		if (pcmStream && streamQueue?.enqueueOrderedStream) {
			const alignedPlan = skipSpeechPlan
				? null
				: requestAlignedPlan(
						cascadeAvatar,
						{
							text: clean,
							lang: speechLang,
							audio: { kind: "pcm-stream", stream: pcmStream },
							signal: abort.signal,
						},
						seq,
						undefined,
						undefined,
						undefined,
						speechEmotion,
					);
			streamQueue.enqueueOrderedStream(seq, pcmStream, {
				onPlaybackStart: (playback) => {
					markQueuePlaybackStarted(seq);
					activateUtteranceEmotion(
						utteranceId,
						speechEmotion,
						deps.getRenderer() ?? cascadeAvatar,
					);
					trackVrmAudio(
						clean,
						speechLang,
						skipSpeechPlan ? undefined : playback,
					);
					revealText();
					deps.onPlaybackStart?.();
					if (alignedPlan) {
						alignedPlan.start(playback, options.onPlaybackStarted);
					} else {
						markSpeechSequenceStarted(seq);
						options.onPlaybackStarted?.();
					}
				},
				onPlaybackUnavailable: () => {
					markQueuePlaybackFinished(seq);
					releaseUtteranceEmotion(
						utteranceId,
						deps.getRenderer() ?? cascadeAvatar,
					);
					revealText();
					markSpeechSequenceStarted(seq);
					deps.onPlaybackFailure?.();
					settleSentence("unavailable");
				},
				onPlaybackFailure: () => {
					markQueuePlaybackFinished(seq);
					releaseUtteranceEmotion(
						utteranceId,
						deps.getRenderer() ?? cascadeAvatar,
					);
					deps.onPlaybackFailure?.();
					settleSentence("failed");
				},
				onPlaybackEnd: () => {
					markQueuePlaybackFinished(seq);
					releaseUtteranceEmotion(
						utteranceId,
						deps.getRenderer() ?? cascadeAvatar,
					);
					settleSentence("played");
				},
			});
		}
		const synthesize = () => {
			if (!activeRequests.has(reqId)) {
				return Promise.reject(
					new DOMException("TTS request superseded", "AbortError"),
				);
			}
			if (!revealed) deps.setOutputStage("tts");
			synthesisStartedAt = performance.now();
			Logger.debug(TAG, "synthesize:start", {
				reqId,
				seq,
				provider: ttsProviderForCost,
				voice: voiceCfg?.voice,
				textLen: clean.length,
				textPreview: clean.slice(0, 30),
				streaming: Boolean(pcmStream),
			});
			const wantsInlineVisemes = shouldRequestInlineVisemes(
				ttsProviderForCost,
				deps.getRenderer() ?? cascadeAvatar,
				skipSpeechPlan,
			);
			const zeroShotPreset = resolveActiveZeroShotPreset();
			const baseSynthPromise = synthesizeTts({
				text: clean,
				voice: voiceCfg?.voice,
				provider: ttsProviderForCost as TtsProviderId,
				naiaKey: voiceCfg?.naiaKey,
				gatewayUrl: voiceCfg?.gatewayUrl,
				vllmHost: voiceCfg?.vllmHost,
				vllmTtsHost: voiceCfg?.vllmTtsHost,
				localRefAudioBase64,
				...(zeroShotPreset ? { zeroShotPreset } : {}),
				signal: abort.signal,
				streamPcm: Boolean(pcmStream),
				...(wantsInlineVisemes ? { includeVisemes: true } : {}),
				onPcmChunk: pcmStream
					? (chunk, rate) => {
							if (!activeRequests.has(reqId)) return;
							pcmStream.sampleRate = rate;
							const firstChunk = pcmStream.chunks.length === 0;
							pcmStream.push(chunk);
							if (firstChunk) {
								const elapsed =
									Math.max(0, performance.now() - synthesisStartedAt) / 1000;
								localVoiceScheduler?.onFirstChunk(
									localVoiceGeneration,
									elapsed,
								);
							}
						}
					: undefined,
			});
			if (ttsProviderForCost !== "naia-local-bridge") {
				return baseSynthPromise;
			}
			return baseSynthPromise.catch((bridgeErr) => {
				if (abort.signal.aborted || !activeRequests.has(reqId) || isVoiceWarmingHold()) {
					throw bridgeErr;
				}
				const fallbackProvider = resolveEffectiveTtsProvider(
					{ ttsProvider: voiceCfg?.ttsProvider as TtsProviderId | undefined },
					voiceCfg?.naiaKey,
					{ ignoreBridge: true },
				);
				if (
					fallbackProvider === "naia-local-bridge" ||
					getTtsProviderMeta(fallbackProvider)?.isClientSide
				) {
					// Client-side ("browser") fallback is handled directly by .catch -> speakViaBrowserAfterHold()
					throw bridgeErr;
				}
				Logger.warn(
					TAG,
					"naia-local-bridge TTS failed; falling back to non-bridge provider",
					{
						fallbackProvider,
						error: String(bridgeErr),
					},
				);
				return synthesizeTts({
					text: clean,
					voice: voiceCfg?.voice,
					provider: fallbackProvider,
					naiaKey: voiceCfg?.naiaKey,
					gatewayUrl: voiceCfg?.gatewayUrl,
					vllmHost: voiceCfg?.vllmHost,
					vllmTtsHost: voiceCfg?.vllmTtsHost,
					localRefAudioBase64,
					signal: abort.signal,
					skipBridgeVoice: true,
					...(shouldRequestInlineVisemes(
						fallbackProvider,
						deps.getRenderer() ?? cascadeAvatar,
						skipSpeechPlan,
					)
						? { includeVisemes: true }
						: {}),
				});
			});
		};
		// 6GB GPU: serialize local voice requests through the admission scheduler
		// and bound queue depth so slow turns cannot pile up behind LLM activity.
		const synthPromise =
			ttsProviderForCost === "naia-local-voice" && localVoiceScheduler
				? localVoiceScheduler.schedule(() => synthesize())
				: isKioskDemo() && ttsProviderForCost === "nextain"
					? runKioskVoiceSlot(() => synthesize(), abort.signal)
					: synthesize();
		synthPromise
			.then(({ audioBase64, costUsd, visemes, speechPlan }) => {
				abortControllers.delete(reqId);
				if (!activeRequests.has(reqId)) {
					pcmStream?.fail();
					return;
				}
				const elapsedMs = Math.max(
					0,
					Math.round(performance.now() - synthesisStartedAt),
				);
				const audioDurationSeconds = wavDurationSeconds(audioBase64);
				const rtf =
					audioDurationSeconds && audioDurationSeconds > 0
						? Number((elapsedMs / 1000 / audioDurationSeconds).toFixed(2))
						: null;
				Logger.info(TAG, "synthesize:ok", {
					reqId,
					seq,
					provider: ttsProviderForCost,
					voice: voiceCfg?.voice ?? null,
					elapsedMs,
					audioDurationSeconds:
						audioDurationSeconds !== null
							? Number(audioDurationSeconds.toFixed(2))
							: null,
					rtf,
					audioB64Len: audioBase64.length,
					localRefPresent: Boolean(localRefAudioBase64),
				});
				const result: TtsSynthesisResult = {
					reqId,
					seq,
					text: clean,
					provider: ttsProviderForCost,
					voice: voiceCfg?.voice,
					audioBase64,
					elapsedMs,
					audioDurationSeconds,
					localReferenceAudioPresent: Boolean(localRefAudioBase64),
					vllmTtsHost: voiceCfg?.vllmTtsHost,
				};
				void Promise.resolve()
					.then(() => deps.onSynthesisResult?.(result))
					.catch((error) =>
						Logger.warn(TAG, "TTS diagnostic capture failed", {
							reqId,
							error: String(error),
						}),
					);
				if (ttsProviderForCost === "naia-local-voice" && localVoiceScheduler) {
					const elapsed =
						Math.max(0, performance.now() - synthesisStartedAt) / 1000;
					localVoiceScheduler.onSentenceResult(localVoiceGeneration, {
						elapsedSeconds: elapsed,
						durationSeconds: audioDurationSeconds ?? null,
					});
				}
				activeRequests.delete(reqId);
				if (pcmStream) {
					if (pcmStream.chunks.length === 0 && audioBase64) {
						pcmStream.endWithAudio(audioBase64);
					} else {
						pcmStream.end();
					}
				} else {
					const queue = deps.getQueue();
					if (!queue || !audioBase64) {
						markQueuePendingCleared(seq);
						queue?.skipOrdered(seq);
						if (ttsProviderForCost === "naia-local-voice") {
							localVoiceScheduler?.onEnqueued(localVoiceGeneration, seq);
						}
						markSpeechSequenceStarted(seq);
						deps.onPlaybackFailure?.();
						settleSentence("unavailable");
						return;
					}
					const activeRenderer = deps.getRenderer() ?? cascadeAvatar;
					const inlinePlan = skipSpeechPlan
						? null
						: buildSpeechPlanFromVisemes({
								text: clean,
								visemes,
								speechPlan,
								durationSeconds: audioDurationSeconds,
							});
					const alignedPlan = skipSpeechPlan
						? null
						: requestAlignedPlan(
								activeRenderer,
								{
									text: clean,
									lang: speechLang,
									audio: {
										kind: "whole",
										audioBase64,
										durationSeconds: audioDurationSeconds,
									},
								},
								seq,
								inlinePlan
									? Promise.resolve<AlignedPlanResolution>({
											plan: inlinePlan,
											sha: inlinePlan.audio.sha256?.slice(0, 8) ?? "visemes",
											arrivalMs: 0,
											arrivedAt: new Date().toISOString(),
										})
									: undefined,
								undefined,
								undefined,
								speechEmotion,
							);
					queue.enqueueOrdered(seq, audioBase64, {
						onPlaybackStart: (playback) => {
							markQueuePlaybackStarted(seq);
							activateUtteranceEmotion(
								utteranceId,
								speechEmotion,
								activeRenderer,
							);
							trackVrmAudio(
								clean,
								speechLang,
								skipSpeechPlan ? undefined : playback,
							);
							revealText();
							deps.onPlaybackStart?.();
							if (alignedPlan) {
								alignedPlan.start(playback, options.onPlaybackStarted);
							} else {
								markSpeechSequenceStarted(seq);
								options.onPlaybackStarted?.();
							}
						},
						onPlaybackUnavailable: () => {
							markQueuePlaybackFinished(seq);
							releaseUtteranceEmotion(utteranceId, activeRenderer);
							revealText();
							markSpeechSequenceStarted(seq);
							deps.onPlaybackFailure?.();
							settleSentence("unavailable");
						},
						onPlaybackFailure: () => {
							markQueuePlaybackFinished(seq);
							releaseUtteranceEmotion(utteranceId, activeRenderer);
							deps.onPlaybackFailure?.();
							settleSentence("failed");
						},
						onPlaybackEnd: () => {
							markQueuePlaybackFinished(seq);
							releaseUtteranceEmotion(utteranceId, activeRenderer);
							settleSentence("played");
						},
						beforePlayback: playbackGate(alignedPlan?.beforePlayback),
					});
				}
				if (ttsProviderForCost === "naia-local-voice") {
					localVoiceUnavailableNoticed = false;
					localVoiceScheduler?.onEnqueued(localVoiceGeneration, seq);
				}
				const ttsCost =
					costUsd != null
						? costUsd
						: estimateTtsCost(
								ttsProviderForCost,
								clean.length,
								voiceCfg?.voice,
							);
				if (ttsCost > 0) {
					const isNaiaTts = ttsProviderForCost === "nextain";
					deps.addCostEntry({
						inputTokens: 0,
						outputTokens: 0,
						cost: ttsCost,
						provider: ttsProviderForCost,
						model: isNaiaTts ? "tts:nextain" : `tts:${ttsProviderForCost}`,
					});
				}
			})
			.catch(async (err) => {
				abortControllers.delete(reqId);
				markQueuePendingCleared(seq);
				pcmStream?.fail();
				if (!activeRequests.has(reqId)) return;
				if (!pcmStream) deps.getQueue()?.skipOrdered(seq);
				if (ttsProviderForCost === "naia-local-voice") {
					localVoiceScheduler?.releaseOnFailure(localVoiceGeneration);
				}

				if (isVoiceWarmingHold()) {
					activeRequests.delete(reqId);
					revealText();
					settleSentence("unavailable");
					markSpeechSequenceStarted(seq);
					Logger.info(
						TAG,
						"Voice warming hold — text-only for this sentence (#534)",
						{ reqId, seq, provider: ttsProviderForCost },
					);
					return;
				}

				const isLocalVoiceProvider =
					ttsProviderForCost === "naia-local-voice" ||
					ttsProviderForCost === "vllm";
				if (isLocalVoiceProvider && !isKioskDemo()) {
					activeRequests.delete(reqId);
					deps.onPlaybackFailure?.();
					revealText();
					settleSentence("failed");
					markSpeechSequenceStarted(seq);
					Logger.warn(
						TAG,
						"Local voice engine unavailable — no free fallback",
						{
							provider: ttsProviderForCost,
							error: String(err),
						},
					);
					if (!localVoiceUnavailableNoticed) {
						localVoiceUnavailableNoticed = true;
						await deps.notifyLocalVoiceUnavailable();
					}
					return;
				}

				Logger.warn(TAG, "Shell TTS failed, falling back to browser TTS", {
					provider: ttsProviderForCost,
					error: String(err),
				});
				speakViaBrowserAfterHold();
			});
	}

	function clearRequests(): void {
		activeRequests.clear();
		for (const ac of abortControllers.values()) ac.abort();
		abortControllers.clear();
		for (const settle of [...activeSentenceSettlements]) settle("cancelled");
		alignedStageCandidates.clear();
		lastStartedSpeechSeq = null;
		resetActiveUtteranceEmotion();
		releaseAllAudioEngineGates();
	}

	function interrupt(options: { preservePrefetchId?: string } = {}): void {
		speechEpoch++;
		clearRequests();
		clearPrefetchesExcept(options.preservePrefetchId);
		cancelPulipTts();
		// The pipeline created any live browser utterance (speakViaBrowser), so
		// cancelling it on barge-in is its lifecycle too — AudioQueue.clear()
		// cannot stop client-side speech (FR-VOICE.16 Phase 3).
		if (typeof window !== "undefined" && "speechSynthesis" in window) {
			try {
				window.speechSynthesis.cancel();
			} catch {
				// best-effort — some webviews throw if no utterance is active
			}
		}
	}

	return {
		sendSentence,
		prefetchSentence,
		preparePrefetchedSpeechTiming(prefetchId: string): Promise<void> {
			const id = prefetchId.trim();
			const entry = prefetched.get(id);
			return entry ? preparePrefetchedStage(id, entry) : Promise.resolve();
		},
		cancelPrefetch,
		interrupt,
		dispose(): void {
			clearRequests();
			clearPrefetchesExcept();
			cancelPulipTts();
			recentTexts.length = 0;
		},
		rearmLocalVoiceNotice(): void {
			localVoiceUnavailableNoticed = false;
		},
		hasActiveRequests(): boolean {
			return activeRequests.size > 0;
		},
		recentTexts(): readonly string[] {
			return recentTexts;
		},
	};
}
