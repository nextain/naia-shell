import {
	DEFAULT_NCT_VOICE_REF_PATH,
	type InspectedVoiceRefWav,
	NCT_VOICE_REF_SAMPLE_RATE,
	type NctAudioPreset,
	type NctTtsMode,
	type NctVoiceCloneResolution,
	type NctVoiceConsentScope,
	inspectVoiceRefWavBytes,
	prepareNctExportEntries,
} from "../../apps/charcard/nct-package";
import { getDefaultDragonVoiceForLocale } from "../tts/dragon-voice-defaults";
import { VOXCPM2_TTS_MODEL_ID } from "../llm/model-defaults";
import { encodeWav } from "./ref-audio";

export const DEFAULT_LOCAL_VOXCPM2_BASE_URL = "http://127.0.0.1:22620";
export const DEFAULT_ZERO_SHOT_HEALTH_TIMEOUT_MS = 1_500;
export const DEFAULT_ZERO_SHOT_SPEECH_TIMEOUT_MS = 15_000;
export const DEFAULT_ZERO_SHOT_FALLBACK_VOICE =
	"ko-KR-SunHi:DragonHDLatestNeural";
export const VOXCPM2_HEALTH_ENDPOINT_PATH = "/health";
export const VOXCPM2_SPEECH_ENDPOINT_PATH = "/v1/audio/speech";

const SILENCE_SAMPLE_THRESHOLD = 0.005;
const MIN_VOICE_RMS = 0.005;
const MAX_SILENCE_RATIO = 0.85;
const CLIPPING_SAMPLE_THRESHOLD = 0.995;
const MAX_CLIPPED_RATIO = 0.01;

const LOOPBACK_HOSTS: ReadonlySet<string> = new Set([
	"127.0.0.1",
	"localhost",
	"[::1]",
	"::1",
]);

const ISO_8601_TIMESTAMP_RE =
	/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|[+-]\d{2}:\d{2})$/;

export interface ZeroShotTtsRoutePreset {
	tts_mode?: NctTtsMode;
	effectiveTtsMode?: NctVoiceCloneResolution["effectiveTtsMode"];
	hasEmbeddedVoiceRef?: boolean;
	voice_id?: string;
	voice_ref_path?: string;
	ref_sha256?: string;
	fallback_voice?: string;
	locale?: string;
}

export interface ZeroShotTtsRouteProbes {
	/** Override loopback VoxCPM2 base URL (defaults to http://127.0.0.1:22620). Non-loopback URLs are rejected fail-closed. */
	localBaseUrl?: string;
	/** Health probe timeout in milliseconds (default 1500ms). */
	timeoutMs?: number;
	/** Optional injected health probe callback. */
	checkLocalHealth?: (
		baseUrl: string,
		signal: AbortSignal,
	) => Promise<boolean> | boolean;
	/** Optional injected fetch implementation for default GET /health probe. */
	fetchImpl?: typeof fetch;
}

export type ZeroShotTtsRouteDecision =
	| {
			target: "local_voxcpm2";
			reason: "local_voxcpm2_healthy";
			baseUrl: string;
			speechEndpoint: string;
			fallbackVoice: string;
			refSha256?: string;
	  }
	| {
			target: "cloud_preset";
			reason: "preset_cloud_mode" | "missing_embedded_voice_ref";
			voice: string;
	  }
	| {
			target: "cloud_fallback";
			reason:
				| "non_loopback_url_rejected"
				| "local_voxcpm2_unhealthy"
				| "local_voxcpm2_timeout"
				| "local_voxcpm2_error"
				| "local_voxcpm2_speech_failed"
				| "missing_reference_audio"
				| "reference_audio_sha256_mismatch";
			voice: string;
			detail?: string;
	  };

export interface StudioVoiceRefDraftOptions {
	/** Rights confirmation checkbox state. Must be true to create a draft. */
	consentConfirmed: boolean;
	/** Rights consent scope ("self_voice" | "authorized_third_party"). */
	consentScope?: NctVoiceConsentScope;
	/** ISO-8601 consent timestamp (defaults to current UTC ISO timestamp). */
	consentAt?: string;
	/** Cloud fallback voice when local VoxCPM2 or voice-ref is unavailable. */
	fallbackVoice?: string;
	/** External .nct sharing opt-in. Defaults to false (excluded by default). */
	includeVoiceRef?: boolean;
	/** Target relative path inside .nct archive (defaults to audio/voice-ref.wav). */
	voiceRefPath?: string;
}

export interface StudioVoiceRefDraft {
	wavBytes: Uint8Array;
	wavInfo: InspectedVoiceRefWav;
	refSha256: string;
	includeVoiceRef: boolean;
	audioPreset: NctAudioPreset;
	exportPreview: {
		excludedVoiceRef: boolean;
		audioPreset: NctAudioPreset;
	};
}

export type StudioVoiceRefDraftErrorCode =
	| "NCT_VOICE_REF_TOO_LARGE"
	| "NCT_INVALID_VOICE_REF_AUDIO"
	| "NCT_VOICE_REF_MISSING_CONSENT"
	| "NCT_INVALID_AUDIO_PRESET"
	| "NCT_VOICE_REF_SILENT"
	| "NCT_VOICE_REF_CLIPPING";

export interface VoiceRefQualityReport {
	ok: boolean;
	code?: "NCT_VOICE_REF_SILENT" | "NCT_VOICE_REF_CLIPPING";
	detail?: string;
	rms: number;
	peak: number;
	silenceRatio: number;
	clippedRatio: number;
}

export interface NormalizeVoiceRefOptions {
	decodeAudioData?: (ab: ArrayBuffer) => Promise<AudioBuffer>;
	resampleTo24k?: (
		samples: Float32Array,
		srcRate: number,
	) => Promise<Float32Array>;
}

export type NormalizeVoiceRefResult =
	| {
			ok: true;
			wavBytes: Uint8Array;
			wavInfo: InspectedVoiceRefWav;
			quality: VoiceRefQualityReport;
			normalized: boolean;
	  }
	| {
			ok: false;
			code: StudioVoiceRefDraftErrorCode;
			detail: string;
	  };

export interface ZeroShotSpeechRequest {
	text: string;
	preset: ZeroShotTtsRoutePreset;
	referenceAudioBase64?: string;
	signal?: AbortSignal;
	speechTimeoutMs?: number;
}

export interface ZeroShotCloudFallbackBase {
	audioBase64: string;
	mimeType?: string;
}

export interface ZeroShotSpeechDeps<
	TCloud extends ZeroShotCloudFallbackBase = ZeroShotCloudFallbackBase,
> {
	probes?: ZeroShotTtsRouteProbes;
	fetchImpl?: typeof fetch;
	synthesizeCloudFallback: (
		voice: string,
		text: string,
		signal?: AbortSignal,
	) => Promise<TCloud>;
}

export interface ZeroShotSpeechResult<
	TCloud extends ZeroShotCloudFallbackBase = ZeroShotCloudFallbackBase,
> {
	audioBase64: string;
	mimeType: string;
	route: ZeroShotTtsRouteDecision;
	usedTarget: "local_voxcpm2" | "cloud_preset" | "cloud_fallback";
	/** Full result returned by `synthesizeCloudFallback` when a cloud path was used. */
	cloudResult?: TCloud;
}

export type StudioVoiceRefDraftResult =
	| { ok: true; draft: StudioVoiceRefDraft }
	| { ok: false; code: StudioVoiceRefDraftErrorCode; detail: string };

function nonEmptyString(value: unknown): string | undefined {
	if (typeof value !== "string") return undefined;
	const trimmed = value.trim();
	return trimmed.length > 0 ? trimmed : undefined;
}

function isVoiceConsentScope(value: unknown): value is NctVoiceConsentScope {
	return value === "self_voice" || value === "authorized_third_party";
}

function isValidIso8601Timestamp(value: unknown): value is string {
	if (typeof value !== "string" || !ISO_8601_TIMESTAMP_RE.test(value)) {
		return false;
	}
	return Number.isFinite(Date.parse(value));
}

/**
 * Fail-closed validator for local naia-bridge / VoxCPM2 base URLs.
 * Only plain HTTP loopback origins (`127.0.0.1`, `localhost`, `[::1]`) with no
 * embedded credentials, query string, fragment, or extra path are accepted.
 */
export function isAllowedLoopbackVoxCpm2Url(rawUrl: string): boolean {
	if (typeof rawUrl !== "string") return false;
	const trimmed = rawUrl.trim();
	if (trimmed.length === 0) return false;
	try {
		const url = new URL(trimmed);
		if (url.protocol !== "http:") return false;
		if (url.username !== "" || url.password !== "") return false;
		if (!LOOPBACK_HOSTS.has(url.hostname.toLowerCase())) return false;
		if (url.search !== "" || url.hash !== "") return false;
		if (url.pathname !== "" && url.pathname !== "/") return false;
		return true;
	} catch {
		return false;
	}
}

function normalizeLoopbackBaseUrl(rawUrl: string): string | null {
	if (!isAllowedLoopbackVoxCpm2Url(rawUrl)) return null;
	return new URL(rawUrl.trim()).origin;
}

export async function computeVoiceRefSha256Hex(
	bytes: Uint8Array,
): Promise<string> {
	const digest = await globalThis.crypto.subtle.digest(
		"SHA-256",
		new Uint8Array(bytes),
	);
	const out = new Uint8Array(digest);
	let hex = "";
	for (let i = 0; i < out.byteLength; i++) {
		hex += out[i].toString(16).padStart(2, "0");
	}
	return hex;
}

function resolveGuaranteedFallbackVoice(
	preset: ZeroShotTtsRoutePreset,
): string {
	return (
		nonEmptyString(preset.fallback_voice) ??
		nonEmptyString(preset.voice_id) ??
		(preset.locale
			? getDefaultDragonVoiceForLocale(preset.locale)
			: DEFAULT_ZERO_SHOT_FALLBACK_VOICE)
	);
}

/**
 * Resolves the TTS route for an `.nct` audio preset:
 * - Non-`zero_shot_clone` or missing embedded voice-ref (`cloud_preset_fallback`) -> `cloud_preset`
 * - Loopback VoxCPM2 (`127.0.0.1:22620` or injected loopback URL) healthy -> `local_voxcpm2`
 * - Non-loopback URL, unhealthy status, timeout, or network error -> `cloud_fallback` (never silent)
 */
export async function resolveZeroShotTtsRoute(
	preset: ZeroShotTtsRoutePreset,
	probes: ZeroShotTtsRouteProbes = {},
): Promise<ZeroShotTtsRouteDecision> {
	const fallbackVoice = resolveGuaranteedFallbackVoice(preset);

	if (preset.tts_mode !== "zero_shot_clone") {
		return {
			target: "cloud_preset",
			reason: "preset_cloud_mode",
			voice: nonEmptyString(preset.voice_id) ?? fallbackVoice,
		};
	}

	const hasVoiceRefEvidence =
		preset.hasEmbeddedVoiceRef === true ||
		nonEmptyString(preset.voice_ref_path) !== undefined ||
		nonEmptyString(preset.ref_sha256) !== undefined;

	if (
		preset.effectiveTtsMode === "cloud_preset_fallback" ||
		preset.hasEmbeddedVoiceRef === false ||
		!hasVoiceRefEvidence
	) {
		return {
			target: "cloud_preset",
			reason: "missing_embedded_voice_ref",
			voice: fallbackVoice,
		};
	}

	const rawBaseUrl = probes.localBaseUrl ?? DEFAULT_LOCAL_VOXCPM2_BASE_URL;
	const baseUrl = normalizeLoopbackBaseUrl(rawBaseUrl);
	if (!baseUrl) {
		return {
			target: "cloud_fallback",
			reason: "non_loopback_url_rejected",
			voice: fallbackVoice,
			detail:
				"Only loopback HTTP URLs (127.0.0.1, localhost, [::1]) are permitted for local VoxCPM2",
		};
	}

	const timeoutMs =
		typeof probes.timeoutMs === "number" &&
		Number.isFinite(probes.timeoutMs) &&
		probes.timeoutMs > 0
			? probes.timeoutMs
			: DEFAULT_ZERO_SHOT_HEALTH_TIMEOUT_MS;

	const controller = new AbortController();
	let timedOut = false;
	let timer: ReturnType<typeof setTimeout> | undefined;

	const runProbe = async (): Promise<boolean> => {
		if (probes.checkLocalHealth) {
			return Boolean(await probes.checkLocalHealth(baseUrl, controller.signal));
		}
		const fetchFn = probes.fetchImpl ?? globalThis.fetch;
		if (typeof fetchFn !== "function") {
			throw new Error("fetch is unavailable for local VoxCPM2 health probe");
		}
		const response = await fetchFn(
			`${baseUrl}${VOXCPM2_HEALTH_ENDPOINT_PATH}`,
			{
				method: "GET",
				signal: controller.signal,
			},
		);
		return Boolean(response?.ok);
	};

	const timeoutPromise = new Promise<never>((_resolve, reject) => {
		timer = setTimeout(() => {
			timedOut = true;
			controller.abort();
			const err = new Error(
				`Local VoxCPM2 health probe timed out (${timeoutMs}ms)`,
			);
			err.name = "AbortError";
			reject(err);
		}, timeoutMs);
	});

	try {
		const healthy = await Promise.race([runProbe(), timeoutPromise]);
		if (healthy) {
			const refSha256 = nonEmptyString(preset.ref_sha256);
			return {
				target: "local_voxcpm2",
				reason: "local_voxcpm2_healthy",
				baseUrl,
				speechEndpoint: `${baseUrl}${VOXCPM2_SPEECH_ENDPOINT_PATH}`,
				fallbackVoice,
				...(refSha256 ? { refSha256 } : {}),
			};
		}
		return {
			target: "cloud_fallback",
			reason: "local_voxcpm2_unhealthy",
			voice: fallbackVoice,
		};
	} catch (err) {
		const isAbort =
			timedOut || (err instanceof Error && err.name === "AbortError");
		return {
			target: "cloud_fallback",
			reason: isAbort ? "local_voxcpm2_timeout" : "local_voxcpm2_error",
			voice: fallbackVoice,
			detail: err instanceof Error ? err.message : String(err),
		};
	} finally {
		if (timer !== undefined) {
			clearTimeout(timer);
		}
	}
}

/**
 * Validates a studio reference WAV (24kHz mono PCM, 3~15s, <=2MiB via
 * `inspectVoiceRefWavBytes`), computes its SHA-256 digest, enforces explicit
 * rights consent (`consent_at` + `consent_scope`), and defaults external `.nct`
 * sharing to `includeVoiceRef: false`.
 */
export async function buildStudioVoiceRefDraft(
	wavBytes: Uint8Array,
	options: StudioVoiceRefDraftOptions,
): Promise<StudioVoiceRefDraftResult> {
	const inspected = inspectVoiceRefWavBytes(wavBytes);
	if (!inspected.ok) {
		return {
			ok: false,
			code: inspected.code,
			detail: inspected.detail ?? inspected.code,
		};
	}

	if (options.consentConfirmed !== true) {
		return {
			ok: false,
			code: "NCT_VOICE_REF_MISSING_CONSENT",
			detail:
				"Rights confirmation checkbox must be checked before registering voice-ref",
		};
	}

	if (!isVoiceConsentScope(options.consentScope)) {
		return {
			ok: false,
			code: "NCT_VOICE_REF_MISSING_CONSENT",
			detail: "consent_scope must be 'self_voice' or 'authorized_third_party'",
		};
	}

	const consentAt = options.consentAt ?? new Date().toISOString();
	if (!isValidIso8601Timestamp(consentAt)) {
		return {
			ok: false,
			code: "NCT_VOICE_REF_MISSING_CONSENT",
			detail: "consent_at must be a valid ISO-8601 timestamp",
		};
	}

	if (
		options.fallbackVoice !== undefined &&
		nonEmptyString(options.fallbackVoice) === undefined
	) {
		return {
			ok: false,
			code: "NCT_INVALID_AUDIO_PRESET",
			detail: "fallback_voice must be a non-empty string when provided",
		};
	}

	const fallbackVoice =
		nonEmptyString(options.fallbackVoice) ?? DEFAULT_ZERO_SHOT_FALLBACK_VOICE;
	const voiceRefPath =
		nonEmptyString(options.voiceRefPath) ?? DEFAULT_NCT_VOICE_REF_PATH;
	const includeVoiceRef = options.includeVoiceRef === true;
	const refSha256 = await computeVoiceRefSha256Hex(wavBytes);

	const audioPreset: NctAudioPreset = {
		tts_mode: "zero_shot_clone",
		voice_ref_path: voiceRefPath,
		ref_sha256: refSha256,
		fallback_voice: fallbackVoice,
		consent_at: consentAt,
		consent_scope: options.consentScope,
	};

	const copiedWavBytes = new Uint8Array(wavBytes);
	const exportPrep = prepareNctExportEntries(
		[{ path: voiceRefPath, bytes: copiedWavBytes }],
		audioPreset,
		{ includeVoiceRef },
	);
	if (!exportPrep.ok) {
		return {
			ok: false,
			code: exportPrep.code,
			detail: exportPrep.detail ?? exportPrep.code,
		};
	}

	return {
		ok: true,
		draft: {
			wavBytes: copiedWavBytes,
			wavInfo: inspected.info,
			refSha256,
			includeVoiceRef,
			audioPreset,
			exportPreview: {
				excludedVoiceRef: exportPrep.excludedVoiceRef,
				audioPreset: exportPrep.audioPreset,
			},
		},
	};
}

export function uint8ToBase64(bytes: Uint8Array): string {
	let bin = "";
	const chunk = 0x8000;
	for (let i = 0; i < bytes.length; i += chunk) {
		bin += String.fromCharCode(
			...bytes.subarray(i, Math.min(i + chunk, bytes.length)),
		);
	}
	return btoa(bin);
}

/**
 * Checks normalized mono PCM samples (range -1..1) for excessive silence or peak clipping.
 */
export function analyzeVoiceRefPcmQuality(
	samples: Float32Array,
): VoiceRefQualityReport {
	if (samples.length === 0) {
		return {
			ok: false,
			code: "NCT_VOICE_REF_SILENT",
			detail: "오디오 데이터가 비어 있거나 무음입니다.",
			rms: 0,
			peak: 0,
			silenceRatio: 1,
			clippedRatio: 0,
		};
	}
	let sumSq = 0;
	let peak = 0;
	let silentCount = 0;
	let clippedCount = 0;
	for (let i = 0; i < samples.length; i++) {
		const abs = Math.abs(samples[i]);
		sumSq += samples[i] * samples[i];
		if (abs > peak) peak = abs;
		if (abs < SILENCE_SAMPLE_THRESHOLD) silentCount++;
		if (abs >= CLIPPING_SAMPLE_THRESHOLD) clippedCount++;
	}
	const rms = Math.sqrt(sumSq / samples.length);
	const silenceRatio = silentCount / samples.length;
	const clippedRatio = clippedCount / samples.length;

	if (rms < MIN_VOICE_RMS || silenceRatio > MAX_SILENCE_RATIO) {
		return {
			ok: false,
			code: "NCT_VOICE_REF_SILENT",
			detail: `무음 구간이 과다하거나 음량이 너무 낮습니다 (무음 비율 ${Math.round(silenceRatio * 100)}%, RMS ${rms.toFixed(4)}).`,
			rms,
			peak,
			silenceRatio,
			clippedRatio,
		};
	}
	if (clippedRatio > MAX_CLIPPED_RATIO) {
		return {
			ok: false,
			code: "NCT_VOICE_REF_CLIPPING",
			detail: `오디오 클리핑(피크 포화)이 감지되었습니다 (클리핑 비율 ${(clippedRatio * 100).toFixed(1)}%). 입력 음량을 낮춰 다시 녹음하세요.`,
			rms,
			peak,
			silenceRatio,
			clippedRatio,
		};
	}
	return {
		ok: true,
		rms,
		peak,
		silenceRatio,
		clippedRatio,
	};
}

export function extractPcm16MonoSamplesFromWav(
	wavBytes: Uint8Array,
): Float32Array | null {
	if (wavBytes.byteLength < 44) return null;
	const view = new DataView(
		wavBytes.buffer,
		wavBytes.byteOffset,
		wavBytes.byteLength,
	);
	let offset = 12;
	while (offset + 8 <= wavBytes.byteLength) {
		const id = String.fromCharCode(
			wavBytes[offset],
			wavBytes[offset + 1],
			wavBytes[offset + 2],
			wavBytes[offset + 3],
		);
		const size = view.getUint32(offset + 4, true);
		const dataStart = offset + 8;
		if (id === "data") {
			const available = Math.min(size, wavBytes.byteLength - dataStart);
			const sampleCount = Math.floor(available / 2);
			const samples = new Float32Array(sampleCount);
			for (let i = 0; i < sampleCount; i++) {
				const s = view.getInt16(dataStart + i * 2, true);
				samples[i] = s < 0 ? s / 0x8000 : s / 0x7fff;
			}
			return samples;
		}
		offset = dataStart + size + (size % 2);
	}
	return null;
}

export function analyzeVoiceRefWavQuality(
	wavBytes: Uint8Array,
): VoiceRefQualityReport {
	const samples = extractPcm16MonoSamplesFromWav(wavBytes);
	if (!samples) {
		return {
			ok: false,
			code: "NCT_VOICE_REF_SILENT",
			detail: "WAV PCM 데이터를 해석할 수 없습니다.",
			rms: 0,
			peak: 0,
			silenceRatio: 1,
			clippedRatio: 0,
		};
	}
	return analyzeVoiceRefPcmQuality(samples);
}

function downmixAudioBufferToMono(buffer: AudioBuffer): Float32Array {
	if (buffer.numberOfChannels <= 1) {
		return buffer.getChannelData(0).slice();
	}
	const out = new Float32Array(buffer.length);
	const channels = buffer.numberOfChannels;
	for (let ch = 0; ch < channels; ch++) {
		const data = buffer.getChannelData(ch);
		for (let i = 0; i < buffer.length; i++) {
			out[i] += data[i] / channels;
		}
	}
	return out;
}

function linearResample(
	samples: Float32Array,
	srcRate: number,
	dstRate: number,
): Float32Array {
	if (srcRate === dstRate) return samples;
	const outLen = Math.max(1, Math.round((samples.length * dstRate) / srcRate));
	const out = new Float32Array(outLen);
	const ratio = srcRate / dstRate;
	for (let i = 0; i < outLen; i++) {
		const srcIdx = i * ratio;
		const i0 = Math.floor(srcIdx);
		const i1 = Math.min(samples.length - 1, i0 + 1);
		const frac = srcIdx - i0;
		out[i] = samples[i0] * (1 - frac) + samples[i1] * frac;
	}
	return out;
}

async function resampleSamplesTo24k(
	samples: Float32Array,
	srcRate: number,
	customResample?: NormalizeVoiceRefOptions["resampleTo24k"],
): Promise<Float32Array> {
	if (srcRate === NCT_VOICE_REF_SAMPLE_RATE) return samples;
	if (customResample) {
		return customResample(samples, srcRate);
	}
	const Offline =
		(
			globalThis as unknown as {
				OfflineAudioContext?: typeof OfflineAudioContext;
				webkitOfflineAudioContext?: typeof OfflineAudioContext;
			}
		).OfflineAudioContext ??
		(
			globalThis as unknown as {
				webkitOfflineAudioContext?: typeof OfflineAudioContext;
			}
		).webkitOfflineAudioContext;
	if (!Offline) {
		return linearResample(samples, srcRate, NCT_VOICE_REF_SAMPLE_RATE);
	}
	const length = Math.ceil(
		(samples.length * NCT_VOICE_REF_SAMPLE_RATE) / srcRate,
	);
	const ctx = new Offline(1, length, NCT_VOICE_REF_SAMPLE_RATE);
	const src = ctx.createBufferSource();
	const buf = ctx.createBuffer(1, samples.length, srcRate);
	buf.getChannelData(0).set(samples);
	src.buffer = buf;
	src.connect(ctx.destination);
	src.start();
	const rendered = await ctx.startRendering();
	return rendered.getChannelData(0).slice();
}

async function decodeWithWebAudio(ab: ArrayBuffer): Promise<AudioBuffer> {
	const Ctx =
		(
			globalThis as unknown as {
				AudioContext?: typeof AudioContext;
				webkitAudioContext?: typeof AudioContext;
			}
		).AudioContext ??
		(
			globalThis as unknown as {
				webkitAudioContext?: typeof AudioContext;
			}
		).webkitAudioContext;
	if (!Ctx) {
		throw new Error("AudioContext unavailable");
	}
	const ctx = new Ctx();
	try {
		return await ctx.decodeAudioData(ab.slice(0));
	} finally {
		void ctx.close().catch(() => {});
	}
}

/**
 * Normalizes `.wav`, `.mp3`, or recorded audio blobs to 24kHz mono 16-bit PCM WAV,
 * enforces 3~15s duration & <=2MiB via `inspectVoiceRefWavBytes`, and rejects
 * excessive silence or peak clipping.
 */
export async function normalizeVoiceRefAudioToWav24kMono(
	input: Uint8Array | ArrayBuffer | Blob,
	options: NormalizeVoiceRefOptions = {},
): Promise<NormalizeVoiceRefResult> {
	const rawBytes =
		input instanceof Uint8Array
			? input
			: input instanceof Blob
				? new Uint8Array(await input.arrayBuffer())
				: new Uint8Array(input);

	// Fast path: already a valid 24kHz mono 16-bit PCM WAV within 3~15s and <=2MiB
	const directInspect = inspectVoiceRefWavBytes(rawBytes);
	if (directInspect.ok && directInspect.info.bitsPerSample === 16) {
		const quality = analyzeVoiceRefWavQuality(rawBytes);
		if (!quality.ok && quality.code) {
			return {
				ok: false,
				code: quality.code,
				detail: quality.detail ?? quality.code,
			};
		}
		return {
			ok: true,
			wavBytes: new Uint8Array(rawBytes),
			wavInfo: directInspect.info,
			quality,
			normalized: false,
		};
	}

	// Decode & normalize (.mp3, stereo/non-24kHz .wav, or native-rate mic recording)
	const decodeFn = options.decodeAudioData ?? decodeWithWebAudio;
	let decoded: AudioBuffer;
	try {
		const ab = rawBytes.buffer.slice(
			rawBytes.byteOffset,
			rawBytes.byteOffset + rawBytes.byteLength,
		) as ArrayBuffer;
		decoded = await decodeFn(ab);
	} catch (err) {
		if (!directInspect.ok && directInspect.detail) {
			return {
				ok: false,
				code: directInspect.code,
				detail: directInspect.detail,
			};
		}
		return {
			ok: false,
			code: "NCT_INVALID_VOICE_REF_AUDIO",
			detail: `오디오 디코딩/정규화 실패 (24000 Hz mono PCM WAV 필요): ${err instanceof Error ? err.message : String(err)}`,
		};
	}

	const mono = downmixAudioBufferToMono(decoded);
	const resampled = await resampleSamplesTo24k(
		mono,
		decoded.sampleRate,
		options.resampleTo24k,
	);
	const quality = analyzeVoiceRefPcmQuality(resampled);
	if (!quality.ok && quality.code) {
		return {
			ok: false,
			code: quality.code,
			detail: quality.detail ?? quality.code,
		};
	}

	const wavBytes = encodeWav(resampled, NCT_VOICE_REF_SAMPLE_RATE);
	const inspected = inspectVoiceRefWavBytes(wavBytes);
	if (!inspected.ok) {
		return {
			ok: false,
			code: inspected.code,
			detail: inspected.detail ?? inspected.code,
		};
	}

	return {
		ok: true,
		wavBytes,
		wavInfo: inspected.info,
		quality,
		normalized: true,
	};
}

export interface ActiveZeroShotVoicePreset extends ZeroShotTtsRoutePreset {
	tts_mode: "zero_shot_clone";
	hasEmbeddedVoiceRef: true;
	ref_sha256: string;
	fallback_voice: string;
	referenceAudioBase64: string;
	audioPreset: NctAudioPreset;
	includeVoiceRef: boolean;
	exportPreview: StudioVoiceRefDraft["exportPreview"];
}

const ACTIVE_STUDIO_ZERO_SHOT_STORAGE_KEY = "naia.studioZeroShotPreset.v1";

let activeStudioZeroShotPreset: ActiveZeroShotVoicePreset | null = null;

function base64ToUint8(b64: string): Uint8Array | null {
	const cleaned = b64.trim();
	if (!cleaned) return null;
	try {
		if (typeof atob === "function") {
			const binary = atob(cleaned);
			const out = new Uint8Array(binary.length);
			for (let i = 0; i < binary.length; i++) {
				out[i] = binary.charCodeAt(i);
			}
			return out;
		}
		if (typeof Buffer !== "undefined") {
			const buf = Buffer.from(cleaned, "base64");
			return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
		}
	} catch {
		return null;
	}
	return null;
}

/**
 * Persists (or clears) the active Studio zero-shot voice-clone draft so
 * production TTS callers (`sentence-pipeline` -> `synthesizeTts`) and `.nct`
 * export flows can consume it without dropping the validated WAV/SHA/consent.
 */
export function setActiveStudioVoiceRefDraft(
	draft: StudioVoiceRefDraft | null,
): ActiveZeroShotVoicePreset | null {
	if (!draft) {
		activeStudioZeroShotPreset = null;
		try {
			if (typeof localStorage !== "undefined") {
				localStorage.removeItem(ACTIVE_STUDIO_ZERO_SHOT_STORAGE_KEY);
			}
		} catch {
			// localStorage unavailable — non-fatal.
		}
		return null;
	}

	const fallbackVoice =
		nonEmptyString(draft.audioPreset.fallback_voice) ??
		DEFAULT_ZERO_SHOT_FALLBACK_VOICE;
	const preset: ActiveZeroShotVoicePreset = {
		tts_mode: "zero_shot_clone",
		hasEmbeddedVoiceRef: true,
		voice_ref_path:
			nonEmptyString(draft.audioPreset.voice_ref_path) ??
			DEFAULT_NCT_VOICE_REF_PATH,
		ref_sha256: draft.refSha256,
		fallback_voice: fallbackVoice,
		referenceAudioBase64: uint8ToBase64(draft.wavBytes),
		audioPreset: draft.audioPreset,
		includeVoiceRef: draft.includeVoiceRef,
		exportPreview: draft.exportPreview,
	};
	activeStudioZeroShotPreset = preset;
	try {
		if (typeof localStorage !== "undefined") {
			localStorage.setItem(
				ACTIVE_STUDIO_ZERO_SHOT_STORAGE_KEY,
				JSON.stringify(preset),
			);
		}
	} catch {
		// localStorage unavailable or quota exceeded — in-memory state remains active.
	}
	return preset;
}

/**
 * Returns the active Studio zero-shot voice-clone preset (in-memory or
 * hydrated from localStorage), or null when none is configured.
 */
export function getActiveStudioVoiceRefPreset(): ActiveZeroShotVoicePreset | null {
	if (activeStudioZeroShotPreset) return activeStudioZeroShotPreset;
	try {
		if (typeof localStorage === "undefined") return null;
		const raw = localStorage.getItem(ACTIVE_STUDIO_ZERO_SHOT_STORAGE_KEY);
		if (!raw) return null;
		const parsed = JSON.parse(raw) as Partial<ActiveZeroShotVoicePreset> | null;
		if (
			!parsed ||
			parsed.tts_mode !== "zero_shot_clone" ||
			!nonEmptyString(parsed.referenceAudioBase64) ||
			!nonEmptyString(parsed.ref_sha256)
		) {
			return null;
		}
		activeStudioZeroShotPreset = {
			...(parsed as ActiveZeroShotVoicePreset),
			tts_mode: "zero_shot_clone",
			hasEmbeddedVoiceRef: true,
			fallback_voice:
				nonEmptyString(parsed.fallback_voice) ??
				DEFAULT_ZERO_SHOT_FALLBACK_VOICE,
		};
		return activeStudioZeroShotPreset;
	} catch {
		return null;
	}
}

export function clearActiveStudioVoiceRefDraft(): void {
	setActiveStudioVoiceRefDraft(null);
}

/**
 * Executes zero-shot TTS synthesis:
 * 1. Resolves route via `resolveZeroShotTtsRoute`.
 * 2. On `local_voxcpm2`, validates non-empty `referenceAudioBase64` and verifies
 *    its SHA-256 against `preset.ref_sha256` (fail-closed to cloud on missing/mismatch),
 *    then sends `POST /v1/audio/speech` with `reference_audio_base64` and `reference_sha256`.
 * 3. If local `/v1/audio/speech` fails (even after `/health` succeeded), automatically
 *    falls back to `deps.synthesizeCloudFallback` (never silent).
 */
export async function synthesizeZeroShotSpeech<
	TCloud extends ZeroShotCloudFallbackBase = ZeroShotCloudFallbackBase,
>(
	request: ZeroShotSpeechRequest,
	deps: ZeroShotSpeechDeps<TCloud>,
): Promise<ZeroShotSpeechResult<TCloud>> {
	const fetchFn = deps.fetchImpl ?? deps.probes?.fetchImpl ?? globalThis.fetch;
	const route = await resolveZeroShotTtsRoute(request.preset, {
		...deps.probes,
		fetchImpl: fetchFn,
	});

	if (route.target !== "local_voxcpm2") {
		const cloud = await deps.synthesizeCloudFallback(
			route.voice,
			request.text,
			request.signal,
		);
		return {
			audioBase64: cloud.audioBase64,
			mimeType: cloud.mimeType ?? "audio/mpeg",
			route,
			usedTarget: route.target,
			cloudResult: cloud,
		};
	}

	const refAudioB64 = nonEmptyString(request.referenceAudioBase64);
	const decodedRefBytes = refAudioB64 ? base64ToUint8(refAudioB64) : null;
	if (!refAudioB64 || !decodedRefBytes || decodedRefBytes.byteLength === 0) {
		const fallbackRoute: ZeroShotTtsRouteDecision = {
			target: "cloud_fallback",
			reason: "missing_reference_audio",
			voice: route.fallbackVoice,
			detail: "referenceAudioBase64 is missing or invalid",
		};
		const cloud = await deps.synthesizeCloudFallback(
			route.fallbackVoice,
			request.text,
			request.signal,
		);
		return {
			audioBase64: cloud.audioBase64,
			mimeType: cloud.mimeType ?? "audio/mpeg",
			route: fallbackRoute,
			usedTarget: "cloud_fallback",
			cloudResult: cloud,
		};
	}

	const actualRefSha = await computeVoiceRefSha256Hex(decodedRefBytes);
	const expectedRefSha =
		route.refSha256 ?? nonEmptyString(request.preset.ref_sha256);
	if (
		expectedRefSha &&
		actualRefSha.toLowerCase() !== expectedRefSha.toLowerCase()
	) {
		const fallbackRoute: ZeroShotTtsRouteDecision = {
			target: "cloud_fallback",
			reason: "reference_audio_sha256_mismatch",
			voice: route.fallbackVoice,
			detail: `Reference audio SHA-256 mismatch (expected ${expectedRefSha}, got ${actualRefSha})`,
		};
		const cloud = await deps.synthesizeCloudFallback(
			route.fallbackVoice,
			request.text,
			request.signal,
		);
		return {
			audioBase64: cloud.audioBase64,
			mimeType: cloud.mimeType ?? "audio/mpeg",
			route: fallbackRoute,
			usedTarget: "cloud_fallback",
			cloudResult: cloud,
		};
	}

	const timeoutMs =
		typeof request.speechTimeoutMs === "number" &&
		Number.isFinite(request.speechTimeoutMs) &&
		request.speechTimeoutMs > 0
			? request.speechTimeoutMs
			: DEFAULT_ZERO_SHOT_SPEECH_TIMEOUT_MS;

	const controller = new AbortController();
	const onCallerAbort = () => controller.abort(request.signal?.reason);
	if (request.signal?.aborted) {
		controller.abort(request.signal.reason);
	} else {
		request.signal?.addEventListener("abort", onCallerAbort, { once: true });
	}
	const timer = setTimeout(() => controller.abort(), timeoutMs);

	try {
		if (typeof fetchFn !== "function") {
			throw new Error("fetch is unavailable for local VoxCPM2 speech request");
		}
		const payload: Record<string, unknown> = {
			model: VOXCPM2_TTS_MODEL_ID,
			input: request.text,
			response_format: "wav",
			reference_audio_base64: refAudioB64,
			reference_sha256: actualRefSha,
		};

		const response = await fetchFn(route.speechEndpoint, {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify(payload),
			signal: controller.signal,
		});
		if (!response.ok) {
			throw new Error(`Local VoxCPM2 speech HTTP ${response.status}`);
		}
		const bytes = new Uint8Array(await response.arrayBuffer());
		if (bytes.byteLength === 0) {
			throw new Error("Local VoxCPM2 returned empty audio body");
		}
		return {
			audioBase64: uint8ToBase64(bytes),
			mimeType: response.headers?.get?.("content-type") ?? "audio/wav",
			route,
			usedTarget: "local_voxcpm2",
		};
	} catch (err) {
		if (request.signal?.aborted) {
			throw err;
		}
		const detail = err instanceof Error ? err.message : String(err);
		const fallbackRoute: ZeroShotTtsRouteDecision = {
			target: "cloud_fallback",
			reason: "local_voxcpm2_speech_failed",
			voice: route.fallbackVoice,
			detail,
		};
		const cloud = await deps.synthesizeCloudFallback(
			route.fallbackVoice,
			request.text,
			request.signal,
		);
		return {
			audioBase64: cloud.audioBase64,
			mimeType: cloud.mimeType ?? "audio/mpeg",
			route: fallbackRoute,
			usedTarget: "cloud_fallback",
			cloudResult: cloud,
		};
	} finally {
		clearTimeout(timer);
		request.signal?.removeEventListener("abort", onCallerAbort);
	}
}
