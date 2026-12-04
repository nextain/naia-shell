import { createHash } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { DEFAULT_NCT_VOICE_REF_PATH } from "../../../apps/charcard/nct-package";
import { synthesizeTts } from "../../tts/synthesize";
import {
	DEFAULT_LOCAL_VOXCPM2_BASE_URL,
	DEFAULT_ZERO_SHOT_FALLBACK_VOICE,
	VOXCPM2_SPEECH_ENDPOINT_PATH,
	analyzeVoiceRefPcmQuality,
	buildStudioVoiceRefDraft,
	clearActiveStudioVoiceRefDraft,
	getActiveStudioVoiceRefPreset,
	isAllowedLoopbackVoxCpm2Url,
	normalizeVoiceRefAudioToWav24kMono,
	resolveZeroShotTtsRoute,
	setActiveStudioVoiceRefDraft,
	synthesizeZeroShotSpeech,
} from "../zero-shot-clone-router";

function buildPcmWav(options?: {
	sampleRate?: number;
	channels?: number;
	bitsPerSample?: number;
	durationSec?: number;
	audioFormat?: number;
	amplitude?: number;
}): Uint8Array {
	const sampleRate = options?.sampleRate ?? 24_000;
	const channels = options?.channels ?? 1;
	const bitsPerSample = options?.bitsPerSample ?? 16;
	const durationSec = options?.durationSec ?? 5;
	const audioFormat = options?.audioFormat ?? 1;
	const amplitude = options?.amplitude ?? 0.25;
	const bytesPerSample = bitsPerSample / 8;
	const blockAlign = channels * bytesPerSample;
	const byteRate = sampleRate * blockAlign;
	const frameCount = Math.round(sampleRate * durationSec);
	const dataSize = frameCount * blockAlign;

	const buf = new Uint8Array(44 + dataSize);
	const view = new DataView(buf.buffer);
	buf.set([0x52, 0x49, 0x46, 0x46], 0); // RIFF
	view.setUint32(4, 36 + dataSize, true);
	buf.set([0x57, 0x41, 0x56, 0x45], 8); // WAVE
	buf.set([0x66, 0x6d, 0x74, 0x20], 12); // fmt
	view.setUint32(16, 16, true);
	view.setUint16(20, audioFormat, true);
	view.setUint16(22, channels, true);
	view.setUint32(24, sampleRate, true);
	view.setUint32(28, byteRate, true);
	view.setUint16(32, blockAlign, true);
	view.setUint16(34, bitsPerSample, true);
	buf.set([0x64, 0x61, 0x74, 0x61], 36); // data
	view.setUint32(40, dataSize, true);
	if (bitsPerSample === 16 && amplitude > 0) {
		for (let i = 0; i < frameCount; i++) {
			const sample = Math.max(
				-1,
				Math.min(1, Math.sin((2 * Math.PI * 440 * i) / sampleRate) * amplitude),
			);
			const int16 = sample < 0 ? sample * 0x8000 : sample * 0x7fff;
			for (let ch = 0; ch < channels; ch++) {
				view.setInt16(44 + (i * channels + ch) * 2, int16, true);
			}
		}
	}
	return buf;
}

function sha256Hex(bytes: Uint8Array): string {
	return createHash("sha256").update(bytes).digest("hex");
}

describe("isAllowedLoopbackVoxCpm2Url", () => {
	it("accepts loopback HTTP URLs only", () => {
		expect(isAllowedLoopbackVoxCpm2Url("http://127.0.0.1:22620")).toBe(true);
		expect(isAllowedLoopbackVoxCpm2Url("http://127.0.0.1:22620/")).toBe(true);
		expect(isAllowedLoopbackVoxCpm2Url("http://localhost:22620")).toBe(true);
		expect(isAllowedLoopbackVoxCpm2Url("http://[::1]:22620")).toBe(true);
	});

	it("rejects non-loopback hosts, non-http schemes, credentials, and malformed URLs", () => {
		const rejected = [
			"https://127.0.0.1:22620",
			"http://192.168.1.10:22620",
			"http://0.0.0.0:22620",
			"http://evil.example:22620",
			"http://127.0.0.1.evil.example:22620",
			"http://user:pass@127.0.0.1:22620",
			"http://127.0.0.1:22620/v1?x=1",
			"file:///etc/passwd",
			"not-a-url",
			"",
		];
		for (const url of rejected) {
			expect(isAllowedLoopbackVoxCpm2Url(url)).toBe(false);
		}
	});
});

describe("resolveZeroShotTtsRoute", () => {
	it("routes directly to cloud_preset without probing local VoxCPM2 when tts_mode is not zero_shot_clone", async () => {
		const checkLocalHealth = vi.fn().mockResolvedValue(true);
		const decision = await resolveZeroShotTtsRoute(
			{
				tts_mode: "cloud_preset",
				voice_id: "ko-KR-Hyunsu:DragonHDLatestNeural",
			},
			{ checkLocalHealth },
		);

		expect(decision).toEqual({
			target: "cloud_preset",
			reason: "preset_cloud_mode",
			voice: "ko-KR-Hyunsu:DragonHDLatestNeural",
		});
		expect(checkLocalHealth).not.toHaveBeenCalled();
	});

	it("routes directly to cloud_preset using fallback_voice when effectiveTtsMode is cloud_preset_fallback", async () => {
		const checkLocalHealth = vi.fn().mockResolvedValue(true);
		const decision = await resolveZeroShotTtsRoute(
			{
				tts_mode: "zero_shot_clone",
				effectiveTtsMode: "cloud_preset_fallback",
				fallback_voice: "ko-KR-SunHi:DragonHDLatestNeural",
			},
			{ checkLocalHealth },
		);

		expect(decision).toEqual({
			target: "cloud_preset",
			reason: "missing_embedded_voice_ref",
			voice: "ko-KR-SunHi:DragonHDLatestNeural",
		});
		expect(checkLocalHealth).not.toHaveBeenCalled();
	});

	it("routes directly to cloud_preset when hasEmbeddedVoiceRef is false", async () => {
		const checkLocalHealth = vi.fn().mockResolvedValue(true);
		const decision = await resolveZeroShotTtsRoute(
			{
				tts_mode: "zero_shot_clone",
				hasEmbeddedVoiceRef: false,
				fallback_voice: "en-US-Ava:DragonHDLatestNeural",
			},
			{ checkLocalHealth },
		);

		expect(decision).toEqual({
			target: "cloud_preset",
			reason: "missing_embedded_voice_ref",
			voice: "en-US-Ava:DragonHDLatestNeural",
		});
		expect(checkLocalHealth).not.toHaveBeenCalled();
	});

	it("selects local_voxcpm2 when default 127.0.0.1:22620 health probe succeeds", async () => {
		const fetchImpl = vi.fn().mockResolvedValue({ ok: true, status: 200 });
		const decision = await resolveZeroShotTtsRoute(
			{
				tts_mode: "zero_shot_clone",
				hasEmbeddedVoiceRef: true,
				ref_sha256: "a".repeat(64),
				fallback_voice: "ko-KR-SunHi:DragonHDLatestNeural",
			},
			{ fetchImpl: fetchImpl as unknown as typeof fetch },
		);

		expect(fetchImpl).toHaveBeenCalledWith(
			`${DEFAULT_LOCAL_VOXCPM2_BASE_URL}/health`,
			expect.objectContaining({ method: "GET" }),
		);
		expect(decision).toEqual({
			target: "local_voxcpm2",
			reason: "local_voxcpm2_healthy",
			baseUrl: DEFAULT_LOCAL_VOXCPM2_BASE_URL,
			speechEndpoint: `${DEFAULT_LOCAL_VOXCPM2_BASE_URL}${VOXCPM2_SPEECH_ENDPOINT_PATH}`,
			fallbackVoice: "ko-KR-SunHi:DragonHDLatestNeural",
			refSha256: "a".repeat(64),
		});
	});

	it("fails closed to cloud_fallback without calling probe when localBaseUrl is non-loopback", async () => {
		const checkLocalHealth = vi.fn().mockResolvedValue(true);
		const decision = await resolveZeroShotTtsRoute(
			{
				tts_mode: "zero_shot_clone",
				hasEmbeddedVoiceRef: true,
				fallback_voice: "ko-KR-SunHi:DragonHDLatestNeural",
			},
			{
				localBaseUrl: "http://192.168.0.50:22620",
				checkLocalHealth,
			},
		);

		expect(checkLocalHealth).not.toHaveBeenCalled();
		expect(decision).toMatchObject({
			target: "cloud_fallback",
			reason: "non_loopback_url_rejected",
			voice: "ko-KR-SunHi:DragonHDLatestNeural",
		});
	});

	it("fails closed to cloud_preset when tts_mode is zero_shot_clone but no voice-ref metadata is present (Finding 4)", async () => {
		const checkLocalHealth = vi.fn().mockResolvedValue(true);
		const decision = await resolveZeroShotTtsRoute(
			{
				tts_mode: "zero_shot_clone",
				fallback_voice: "ko-KR-SunHi:DragonHDLatestNeural",
			},
			{ checkLocalHealth },
		);

		expect(decision).toEqual({
			target: "cloud_preset",
			reason: "missing_embedded_voice_ref",
			voice: "ko-KR-SunHi:DragonHDLatestNeural",
		});
		expect(checkLocalHealth).not.toHaveBeenCalled();
	});

	it("falls back to cloud_fallback on unhealthy status, network error, or timeout (never silent)", async () => {
		const unhealthy = await resolveZeroShotTtsRoute(
			{
				tts_mode: "zero_shot_clone",
				hasEmbeddedVoiceRef: true,
				fallback_voice: "ko-KR-SunHi:DragonHDLatestNeural",
			},
			{ checkLocalHealth: () => false },
		);
		expect(unhealthy).toEqual({
			target: "cloud_fallback",
			reason: "local_voxcpm2_unhealthy",
			voice: "ko-KR-SunHi:DragonHDLatestNeural",
		});

		const errored = await resolveZeroShotTtsRoute(
			{
				tts_mode: "zero_shot_clone",
				hasEmbeddedVoiceRef: true,
			},
			{
				checkLocalHealth: async () => {
					throw new Error("ECONNREFUSED");
				},
			},
		);
		expect(errored).toMatchObject({
			target: "cloud_fallback",
			reason: "local_voxcpm2_error",
			voice: DEFAULT_ZERO_SHOT_FALLBACK_VOICE,
		});

		const timedOut = await resolveZeroShotTtsRoute(
			{
				tts_mode: "zero_shot_clone",
				hasEmbeddedVoiceRef: true,
				fallback_voice: "ja-JP-Nanami:DragonHDLatestNeural",
			},
			{
				timeoutMs: 20,
				checkLocalHealth: (_url, signal) =>
					new Promise<boolean>((_resolve, reject) => {
						signal.addEventListener("abort", () => {
							const err = new Error("Aborted");
							err.name = "AbortError";
							reject(err);
						});
					}),
			},
		);
		expect(timedOut).toMatchObject({
			target: "cloud_fallback",
			reason: "local_voxcpm2_timeout",
			voice: "ja-JP-Nanami:DragonHDLatestNeural",
		});
	});
});

describe("synthesizeZeroShotSpeech & synthesizeTts wiring (Finding 2)", () => {
	it("posts reference_audio_base64 and reference_sha256 to local POST /v1/audio/speech when healthy", async () => {
		const wavBytes = new Uint8Array([0x52, 0x49, 0x46, 0x46, 0x01, 0x02]);
		const refBytes = Buffer.from("AAAA", "base64");
		const refSha = sha256Hex(refBytes);
		const fetchImpl = vi.fn(async (url: string | URL, init?: RequestInit) => {
			if (String(url).endsWith("/health")) {
				return new Response("ok", { status: 200 });
			}
			expect(String(url)).toBe(
				`${DEFAULT_LOCAL_VOXCPM2_BASE_URL}${VOXCPM2_SPEECH_ENDPOINT_PATH}`,
			);
			expect(init?.method).toBe("POST");
			const body = JSON.parse(String(init?.body));
			expect(body).toMatchObject({
				model: "voxcpm2",
				input: "안녕하세요",
				reference_audio_base64: "AAAA",
				reference_sha256: refSha,
			});
			return new Response(wavBytes, {
				status: 200,
				headers: { "Content-Type": "audio/wav" },
			});
		});
		const synthesizeCloudFallback = vi.fn();

		const result = await synthesizeZeroShotSpeech(
			{
				text: "안녕하세요",
				referenceAudioBase64: "AAAA",
				preset: {
					tts_mode: "zero_shot_clone",
					hasEmbeddedVoiceRef: true,
					ref_sha256: refSha,
					fallback_voice: "ko-KR-SunHi:DragonHDLatestNeural",
				},
			},
			{
				fetchImpl: fetchImpl as unknown as typeof fetch,
				synthesizeCloudFallback,
			},
		);

		expect(result.usedTarget).toBe("local_voxcpm2");
		expect(result.audioBase64).toBe(Buffer.from(wavBytes).toString("base64"));
		expect(synthesizeCloudFallback).not.toHaveBeenCalled();
	});

	it("automatically falls back to cloud when /health is OK but POST /v1/audio/speech fails", async () => {
		const refSha = sha256Hex(Buffer.from("AAAA", "base64"));
		const fetchImpl = vi.fn(async (url: string | URL) => {
			if (String(url).endsWith("/health")) {
				return new Response("ok", { status: 200 });
			}
			return new Response("CUDA OOM", { status: 500 });
		});
		const synthesizeCloudFallback = vi.fn().mockResolvedValue({
			audioBase64: "Q0xPVUQ=",
			mimeType: "audio/mpeg",
		});

		const result = await synthesizeZeroShotSpeech(
			{
				text: "폴백 테스트",
				referenceAudioBase64: "AAAA",
				preset: {
					tts_mode: "zero_shot_clone",
					hasEmbeddedVoiceRef: true,
					ref_sha256: refSha,
					fallback_voice: "ko-KR-SunHi:DragonHDLatestNeural",
				},
			},
			{
				fetchImpl: fetchImpl as unknown as typeof fetch,
				synthesizeCloudFallback,
			},
		);

		expect(result.usedTarget).toBe("cloud_fallback");
		expect(result.route).toMatchObject({
			target: "cloud_fallback",
			reason: "local_voxcpm2_speech_failed",
			voice: "ko-KR-SunHi:DragonHDLatestNeural",
		});
		expect(result.audioBase64).toBe("Q0xPVUQ=");
		expect(synthesizeCloudFallback).toHaveBeenCalledWith(
			"ko-KR-SunHi:DragonHDLatestNeural",
			"폴백 테스트",
			undefined,
		);
	});

	it("routes synthesizeTts through zero-shot local VoxCPM2 when zeroShotPreset is provided", async () => {
		const wavBytes = new Uint8Array([0x52, 0x49, 0x46, 0x46, 0x09, 0x08]);
		const refSha = sha256Hex(Buffer.from("QkJC", "base64"));
		const fetchImpl = vi.fn(async (url: string | URL) => {
			if (String(url).endsWith("/health")) {
				return new Response("ok", { status: 200 });
			}
			return new Response(wavBytes, {
				status: 200,
				headers: { "Content-Type": "audio/wav" },
			});
		});

		const res = await synthesizeTts({
			provider: "nextain",
			text: "셸 TTS 연동 테스트",
			zeroShotPreset: {
				tts_mode: "zero_shot_clone",
				hasEmbeddedVoiceRef: true,
				ref_sha256: refSha,
				referenceAudioBase64: "QkJC",
				fallback_voice: "ko-KR-SunHi:DragonHDLatestNeural",
				fetchImpl: fetchImpl as unknown as typeof fetch,
			},
		});

		expect(res.audioBase64).toBe(Buffer.from(wavBytes).toString("base64"));
		expect(fetchImpl).toHaveBeenCalledTimes(2);
	});

	it("fails closed to cloud_fallback when referenceAudioBase64 is missing or empty (Round 2 Finding 2)", async () => {
		const speechCalls: string[] = [];
		const fetchImpl = vi.fn(async (url: string | URL) => {
			const s = String(url);
			if (s.endsWith("/health")) {
				return new Response("ok", { status: 200 });
			}
			speechCalls.push(s);
			return new Response(new Uint8Array([1, 2, 3]), { status: 200 });
		});
		const synthesizeCloudFallback = vi.fn().mockResolvedValue({
			audioBase64: "Q0xPVURfRkFMTEJBQ0s=",
			mimeType: "audio/mpeg",
		});

		const result = await synthesizeZeroShotSpeech(
			{
				text: "레퍼런스 누락 테스트",
				preset: {
					tts_mode: "zero_shot_clone",
					hasEmbeddedVoiceRef: true,
					ref_sha256: "a".repeat(64),
					fallback_voice: "ko-KR-SunHi:DragonHDLatestNeural",
				},
			},
			{
				fetchImpl: fetchImpl as unknown as typeof fetch,
				synthesizeCloudFallback,
			},
		);

		expect(result.usedTarget).toBe("cloud_fallback");
		expect(result.route).toMatchObject({
			target: "cloud_fallback",
			reason: "missing_reference_audio",
			voice: "ko-KR-SunHi:DragonHDLatestNeural",
		});
		expect(speechCalls).toHaveLength(0);
		expect(synthesizeCloudFallback).toHaveBeenCalledTimes(1);
	});

	it("fails closed to cloud_fallback when referenceAudioBase64 SHA-256 mismatches preset.ref_sha256 (Round 2 Finding 3)", async () => {
		const speechCalls: string[] = [];
		const fetchImpl = vi.fn(async (url: string | URL) => {
			const s = String(url);
			if (s.endsWith("/health")) {
				return new Response("ok", { status: 200 });
			}
			speechCalls.push(s);
			return new Response(new Uint8Array([1, 2, 3]), { status: 200 });
		});
		const synthesizeCloudFallback = vi.fn().mockResolvedValue({
			audioBase64: "Q0xPVURfTUlTTUFUQ0g=",
			mimeType: "audio/mpeg",
		});

		const result = await synthesizeZeroShotSpeech(
			{
				text: "해시 불일치 테스트",
				referenceAudioBase64: "QUJD",
				preset: {
					tts_mode: "zero_shot_clone",
					hasEmbeddedVoiceRef: true,
					ref_sha256: "a".repeat(64),
					fallback_voice: "ko-KR-SunHi:DragonHDLatestNeural",
				},
			},
			{
				fetchImpl: fetchImpl as unknown as typeof fetch,
				synthesizeCloudFallback,
			},
		);

		expect(result.usedTarget).toBe("cloud_fallback");
		expect(result.route).toMatchObject({
			target: "cloud_fallback",
			reason: "reference_audio_sha256_mismatch",
			voice: "ko-KR-SunHi:DragonHDLatestNeural",
		});
		expect(speechCalls).toHaveLength(0);
		expect(synthesizeCloudFallback).toHaveBeenCalledTimes(1);
	});

	it("persists and restores active studio voice-ref draft preset for production TTS callers (Round 2 Finding 1)", async () => {
		clearActiveStudioVoiceRefDraft();
		const wav = buildPcmWav({ durationSec: 5 });
		const built = await buildStudioVoiceRefDraft(wav, {
			consentConfirmed: true,
			consentScope: "self_voice",
			consentAt: "2026-12-04T02:00:00Z",
			fallbackVoice: "ko-KR-SunHi:DragonHDLatestNeural",
		});
		expect(built.ok).toBe(true);
		if (!built.ok) return;

		const persisted = setActiveStudioVoiceRefDraft(built.draft);
		expect(persisted).not.toBeNull();
		expect(persisted?.tts_mode).toBe("zero_shot_clone");
		expect(persisted?.ref_sha256).toBe(built.draft.refSha256);
		expect(persisted?.referenceAudioBase64).toBe(
			Buffer.from(wav).toString("base64"),
		);

		const loaded = getActiveStudioVoiceRefPreset();
		expect(loaded).toMatchObject({
			tts_mode: "zero_shot_clone",
			hasEmbeddedVoiceRef: true,
			ref_sha256: built.draft.refSha256,
			fallback_voice: "ko-KR-SunHi:DragonHDLatestNeural",
			referenceAudioBase64: Buffer.from(wav).toString("base64"),
		});

		clearActiveStudioVoiceRefDraft();
		expect(getActiveStudioVoiceRefPreset()).toBeNull();
	});

	it("routes persisted studio voice-ref draft end-to-end to local VoxCPM2 with verified ref_sha256 and fails closed if payload is tampered", async () => {
		clearActiveStudioVoiceRefDraft();
		const wav = buildPcmWav({ durationSec: 5 });
		const built = await buildStudioVoiceRefDraft(wav, {
			consentConfirmed: true,
			consentScope: "self_voice",
			consentAt: "2026-12-04T02:00:00Z",
			fallbackVoice: "ko-KR-SunHi:DragonHDLatestNeural",
		});
		expect(built.ok).toBe(true);
		if (!built.ok) return;

		setActiveStudioVoiceRefDraft(built.draft);
		const preset = getActiveStudioVoiceRefPreset();
		expect(preset).not.toBeNull();
		if (!preset) return;

		const speechBodies: Array<Record<string, unknown>> = [];
		const fetchImpl = vi.fn(async (url: string | URL, init?: RequestInit) => {
			const s = String(url);
			if (s.endsWith("/health")) {
				return new Response("ok", { status: 200 });
			}
			if (s.endsWith("/v1/audio/speech")) {
				speechBodies.push(JSON.parse(String(init?.body ?? "{}")));
				return new Response(new Uint8Array([82, 73, 70, 70]), {
					status: 200,
					headers: { "Content-Type": "audio/wav" },
				});
			}
			throw new Error(`unexpected url ${s}`);
		});
		const synthesizeCloudFallback = vi.fn().mockResolvedValue({
			audioBase64: "Q0xPVURfRkFMTEJBQ0s=",
			mimeType: "audio/mpeg",
		});

		const localResult = await synthesizeZeroShotSpeech(
			{
				text: "최종 정합 로컬 발화",
				referenceAudioBase64: preset.referenceAudioBase64,
				preset,
			},
			{
				fetchImpl: fetchImpl as unknown as typeof fetch,
				synthesizeCloudFallback,
			},
		);

		expect(localResult.usedTarget).toBe("local_voxcpm2");
		expect(speechBodies).toHaveLength(1);
		expect(speechBodies[0]).toMatchObject({
			input: "최종 정합 로컬 발화",
			reference_audio_base64: preset.referenceAudioBase64,
			reference_sha256: built.draft.refSha256,
		});
		expect(synthesizeCloudFallback).not.toHaveBeenCalled();

		const tamperedResult = await synthesizeZeroShotSpeech(
			{
				text: "변조 차단 확인",
				referenceAudioBase64: "QUJD",
				preset,
			},
			{
				fetchImpl: fetchImpl as unknown as typeof fetch,
				synthesizeCloudFallback,
			},
		);

		expect(tamperedResult.usedTarget).toBe("cloud_fallback");
		expect(tamperedResult.route).toMatchObject({
			target: "cloud_fallback",
			reason: "reference_audio_sha256_mismatch",
			voice: "ko-KR-SunHi:DragonHDLatestNeural",
		});
		expect(speechBodies).toHaveLength(1);
		expect(synthesizeCloudFallback).toHaveBeenCalledTimes(1);

		clearActiveStudioVoiceRefDraft();
	});
});

describe("normalizeVoiceRefAudioToWav24kMono & silence/clipping quality checks (Finding 3)", () => {
	it("rejects excessive silence and peak clipping", () => {
		const silent = new Float32Array(24_000 * 4);
		expect(analyzeVoiceRefPcmQuality(silent)).toMatchObject({
			ok: false,
			code: "NCT_VOICE_REF_SILENT",
		});

		const clipped = new Float32Array(24_000 * 4).fill(1.0);
		expect(analyzeVoiceRefPcmQuality(clipped)).toMatchObject({
			ok: false,
			code: "NCT_VOICE_REF_CLIPPING",
		});

		const clean = new Float32Array(24_000 * 4);
		for (let i = 0; i < clean.length; i++) {
			clean[i] = Math.sin((2 * Math.PI * 440 * i) / 24_000) * 0.25;
		}
		expect(analyzeVoiceRefPcmQuality(clean)).toMatchObject({ ok: true });
	});

	it("normalizes decoded non-24kHz stereo/mp3 audio to 24kHz mono PCM WAV", async () => {
		const srcRate = 48_000;
		const srcFrames = srcRate * 5;
		const left = new Float32Array(srcFrames);
		const right = new Float32Array(srcFrames);
		for (let i = 0; i < srcFrames; i++) {
			const val = Math.sin((2 * Math.PI * 440 * i) / srcRate) * 0.3;
			left[i] = val;
			right[i] = val;
		}
		const fakeAudioBuffer = {
			sampleRate: srcRate,
			numberOfChannels: 2,
			length: srcFrames,
			duration: 5,
			getChannelData: (ch: number) => (ch === 0 ? left : right),
		} as unknown as AudioBuffer;

		const res = await normalizeVoiceRefAudioToWav24kMono(
			new Uint8Array([0x49, 0x44, 0x33, 0x03]), // MP3 ID3 header bytes
			{
				decodeAudioData: async () => fakeAudioBuffer,
			},
		);

		expect(res.ok).toBe(true);
		if (res.ok) {
			expect(res.normalized).toBe(true);
			expect(res.wavInfo.sampleRate).toBe(24_000);
			expect(res.wavInfo.channels).toBe(1);
			expect(res.wavInfo.durationSec).toBeCloseTo(5, 1);
			expect(res.quality.ok).toBe(true);
		}
	});
});

describe("buildStudioVoiceRefDraft", () => {
	it("validates 24kHz mono 3~15s WAV, computes SHA-256, and defaults includeVoiceRef to false", async () => {
		const wav = buildPcmWav({ durationSec: 6 });
		const expectedHash = sha256Hex(wav);

		const res = await buildStudioVoiceRefDraft(wav, {
			consentConfirmed: true,
			consentScope: "self_voice",
			consentAt: "2026-12-04T02:00:00Z",
			fallbackVoice: "ko-KR-SunHi:DragonHDLatestNeural",
		});

		expect(res.ok).toBe(true);
		if (res.ok) {
			expect(res.draft.refSha256).toBe(expectedHash);
			expect(res.draft.wavInfo).toMatchObject({
				sampleRate: 24_000,
				channels: 1,
				durationSec: 6,
			});
			expect(res.draft.includeVoiceRef).toBe(false);
			expect(res.draft.audioPreset).toEqual({
				tts_mode: "zero_shot_clone",
				voice_ref_path: DEFAULT_NCT_VOICE_REF_PATH,
				ref_sha256: expectedHash,
				fallback_voice: "ko-KR-SunHi:DragonHDLatestNeural",
				consent_at: "2026-12-04T02:00:00Z",
				consent_scope: "self_voice",
			});
			expect(res.draft.exportPreview.excludedVoiceRef).toBe(true);
			expect(res.draft.exportPreview.audioPreset.ref_sha256).toBeUndefined();
			expect(
				res.draft.exportPreview.audioPreset.voice_ref_path,
			).toBeUndefined();
		}
	});

	it("includes voice-ref in exportPreview only when includeVoiceRef is explicitly true with valid consent", async () => {
		const wav = buildPcmWav({ durationSec: 5 });
		const expectedHash = sha256Hex(wav);

		const res = await buildStudioVoiceRefDraft(wav, {
			consentConfirmed: true,
			consentScope: "authorized_third_party",
			consentAt: "2026-12-04T02:00:00Z",
			includeVoiceRef: true,
		});

		expect(res.ok).toBe(true);
		if (res.ok) {
			expect(res.draft.includeVoiceRef).toBe(true);
			expect(res.draft.exportPreview.excludedVoiceRef).toBe(false);
			expect(res.draft.exportPreview.audioPreset.ref_sha256).toBe(expectedHash);
		}
	});

	it("fails closed when consent is not checked or consent_scope / consent_at is invalid", async () => {
		const wav = buildPcmWav({ durationSec: 5 });

		expect(
			await buildStudioVoiceRefDraft(wav, {
				consentConfirmed: false,
				consentScope: "self_voice",
				consentAt: "2026-12-04T02:00:00Z",
			}),
		).toMatchObject({
			ok: false,
			code: "NCT_VOICE_REF_MISSING_CONSENT",
		});

		expect(
			await buildStudioVoiceRefDraft(wav, {
				consentConfirmed: true,
				consentAt: "2026-12-04T02:00:00Z",
			}),
		).toMatchObject({
			ok: false,
			code: "NCT_VOICE_REF_MISSING_CONSENT",
		});

		expect(
			await buildStudioVoiceRefDraft(wav, {
				consentConfirmed: true,
				consentScope: "self_voice",
				consentAt: "invalid-timestamp",
			}),
		).toMatchObject({
			ok: false,
			code: "NCT_VOICE_REF_MISSING_CONSENT",
		});
	});

	it("rejects invalid WAV specs and oversized files via inspectVoiceRefWavBytes", async () => {
		expect(
			await buildStudioVoiceRefDraft(
				buildPcmWav({ sampleRate: 44_100, durationSec: 5 }),
				{
					consentConfirmed: true,
					consentScope: "self_voice",
					consentAt: "2026-12-04T02:00:00Z",
				},
			),
		).toMatchObject({
			ok: false,
			code: "NCT_INVALID_VOICE_REF_AUDIO",
		});

		expect(
			await buildStudioVoiceRefDraft(buildPcmWav({ durationSec: 2 }), {
				consentConfirmed: true,
				consentScope: "self_voice",
				consentAt: "2026-12-04T02:00:00Z",
			}),
		).toMatchObject({
			ok: false,
			code: "NCT_INVALID_VOICE_REF_AUDIO",
		});

		expect(
			await buildStudioVoiceRefDraft(new Uint8Array(2 * 1024 * 1024 + 1), {
				consentConfirmed: true,
				consentScope: "self_voice",
				consentAt: "2026-12-04T02:00:00Z",
			}),
		).toMatchObject({
			ok: false,
			code: "NCT_VOICE_REF_TOO_LARGE",
		});
	});
});
