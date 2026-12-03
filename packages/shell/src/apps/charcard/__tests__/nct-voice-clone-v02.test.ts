import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
	DEFAULT_NCT_VOICE_REF_PATH,
	MAX_NCT_VOICE_REF_BYTES,
	NCT_FORMAT_VERSION,
	type NctAudioPreset,
	type NctExportEntry,
	type NctManifestV1,
	inspectNctPackageBytes,
	inspectVoiceRefWavBytes,
	prepareNctExportEntries,
} from "../nct-package";

const CRC32_TABLE = (() => {
	const table = new Uint32Array(256);
	for (let i = 0; i < 256; i++) {
		let c = i;
		for (let k = 0; k < 8; k++) {
			c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
		}
		table[i] = c >>> 0;
	}
	return table;
})();

function crc32(bytes: Uint8Array): number {
	let crc = 0xffffffff;
	for (let i = 0; i < bytes.byteLength; i++) {
		crc = CRC32_TABLE[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
	}
	return (crc ^ 0xffffffff) >>> 0;
}

function utf8(text: string): Uint8Array {
	return new TextEncoder().encode(text);
}

function jsonBytes(obj: unknown): Uint8Array {
	return utf8(JSON.stringify(obj));
}

function sha256Hex(bytes: Uint8Array): string {
	return createHash("sha256").update(bytes).digest("hex");
}

function concatBytes(parts: Uint8Array[]): Uint8Array {
	const total = parts.reduce((sum, p) => sum + p.byteLength, 0);
	const out = new Uint8Array(total);
	let offset = 0;
	for (const p of parts) {
		out.set(p, offset);
		offset += p.byteLength;
	}
	return out;
}

function buildZip(entries: Array<{ name: string; data: Uint8Array }>): Uint8Array {
	const localChunks: Uint8Array[] = [];
	const cdChunks: Uint8Array[] = [];
	let localOffset = 0;

	for (const entry of entries) {
		const nameBytes = utf8(entry.name);
		const payload = entry.data;
		const entryCrc = crc32(payload);

		const lh = new Uint8Array(30 + nameBytes.byteLength);
		const lhView = new DataView(lh.buffer);
		lhView.setUint32(0, 0x04034b50, true);
		lhView.setUint16(4, 20, true);
		lhView.setUint16(6, 0, true);
		lhView.setUint16(8, 0, true);
		lhView.setUint32(14, entryCrc, true);
		lhView.setUint32(18, payload.byteLength, true);
		lhView.setUint32(22, payload.byteLength, true);
		lhView.setUint16(26, nameBytes.byteLength, true);
		lhView.setUint16(28, 0, true);
		lh.set(nameBytes, 30);
		localChunks.push(lh, payload);

		const cdh = new Uint8Array(46 + nameBytes.byteLength);
		const cdhView = new DataView(cdh.buffer);
		cdhView.setUint32(0, 0x02014b50, true);
		cdhView.setUint16(4, 20, true);
		cdhView.setUint16(6, 20, true);
		cdhView.setUint16(8, 0, true);
		cdhView.setUint16(10, 0, true);
		cdhView.setUint32(16, entryCrc, true);
		cdhView.setUint32(20, payload.byteLength, true);
		cdhView.setUint32(24, payload.byteLength, true);
		cdhView.setUint16(28, nameBytes.byteLength, true);
		cdhView.setUint16(30, 0, true);
		cdhView.setUint16(32, 0, true);
		cdhView.setUint32(42, localOffset, true);
		cdh.set(nameBytes, 46);
		cdChunks.push(cdh);

		localOffset += lh.byteLength + payload.byteLength;
	}

	const cdAll = concatBytes(cdChunks);
	const eocd = new Uint8Array(22);
	const eocdView = new DataView(eocd.buffer);
	eocdView.setUint32(0, 0x06054b50, true);
	eocdView.setUint16(4, 0, true);
	eocdView.setUint16(6, 0, true);
	eocdView.setUint16(8, entries.length, true);
	eocdView.setUint16(10, entries.length, true);
	eocdView.setUint32(12, cdAll.byteLength, true);
	eocdView.setUint32(16, localOffset, true);
	eocdView.setUint16(20, 0, true);

	return concatBytes([...localChunks, cdAll, eocd]);
}

function buildPcmWav(options?: {
	sampleRate?: number;
	channels?: number;
	bitsPerSample?: number;
	durationSec?: number;
	audioFormat?: number;
	extraDataBytes?: number;
}): Uint8Array {
	const sampleRate = options?.sampleRate ?? 24_000;
	const channels = options?.channels ?? 1;
	const bitsPerSample = options?.bitsPerSample ?? 16;
	const durationSec = options?.durationSec ?? 5;
	const audioFormat = options?.audioFormat ?? 1;
	const bytesPerSample = bitsPerSample / 8;
	const blockAlign = channels * bytesPerSample;
	const byteRate = sampleRate * blockAlign;
	const dataSize =
		Math.round(sampleRate * durationSec) * blockAlign +
		(options?.extraDataBytes ?? 0);

	const buf = new Uint8Array(44 + dataSize);
	const view = new DataView(buf.buffer);
	// "RIFF"
	buf.set([0x52, 0x49, 0x46, 0x46], 0);
	view.setUint32(4, 36 + dataSize, true);
	// "WAVE"
	buf.set([0x57, 0x41, 0x56, 0x45], 8);
	// "fmt "
	buf.set([0x66, 0x6d, 0x74, 0x20], 12);
	view.setUint32(16, 16, true);
	view.setUint16(20, audioFormat, true);
	view.setUint16(22, channels, true);
	view.setUint32(24, sampleRate, true);
	view.setUint32(28, byteRate, true);
	view.setUint16(32, blockAlign, true);
	view.setUint16(34, bitsPerSample, true);
	// "data"
	buf.set([0x64, 0x61, 0x74, 0x61], 36);
	view.setUint32(40, dataSize, true);
	return buf;
}

function makeManifest(): NctManifestV1 {
	return {
		format_version: NCT_FORMAT_VERSION,
		id: "naia-voice-v02-test",
		name: "Voice Clone Test Theme",
		version: "1.0.0",
		entry_card: "card.json",
		avatar: { path: "avatar.nva", speech_tier: "light" },
		audio_preset: "audio/audio-preset.json",
		scenes: [],
	};
}

function makeCard(): Record<string, unknown> {
	return {
		spec: "chara_card_v2",
		spec_version: "2.0",
		data: { name: "Naia Voice", description: "Voice clone test" },
	};
}

function makeNctZip(
	audioPreset: Record<string, unknown>,
	extraEntries: Array<{ name: string; data: Uint8Array }> = [],
): Uint8Array {
	return buildZip([
		{ name: "manifest.json", data: jsonBytes(makeManifest()) },
		{ name: "card.json", data: jsonBytes(makeCard()) },
		{ name: "avatar.nva", data: new Uint8Array([1, 2, 3, 4]) },
		{ name: "audio/audio-preset.json", data: jsonBytes(audioPreset) },
		...extraEntries,
	]);
}

describe("nct-package v0.2 zero-shot voice cloning", () => {
	it("preserves v0.1 backward compatibility and resolves omitted tts_mode as cloud_preset", async () => {
		const zip = makeNctZip({
			voice_id: "ko-KR-light-01",
			speech_rate: 1.0,
		});
		const res = await inspectNctPackageBytes(zip);
		expect(res.ok).toBe(true);
		if (res.ok) {
			expect(res.pkg.voiceClone).toEqual({
				ttsMode: "cloud_preset",
				hasEmbeddedVoiceRef: false,
				effectiveTtsMode: "cloud_preset",
			});
		}
	});

	it("accepts a valid zero_shot_clone .nct with 24kHz mono 5s PCM WAV, matching ref_sha256, consent, and fallback_voice", async () => {
		const wav = buildPcmWav({ durationSec: 5 });
		const hash = sha256Hex(wav);
		const zip = makeNctZip(
			{
				tts_mode: "zero_shot_clone",
				ref_sha256: hash,
				fallback_voice: "ko-KR-dragonhd-01",
				consent_at: "2026-12-04T01:00:00Z",
				consent_scope: "self_voice",
			},
			[{ name: "audio/voice-ref.wav", data: wav }],
		);

		const res = await inspectNctPackageBytes(zip);
		expect(res.ok).toBe(true);
		if (res.ok) {
			expect(res.pkg.voiceClone).toMatchObject({
				ttsMode: "zero_shot_clone",
				hasEmbeddedVoiceRef: true,
				effectiveTtsMode: "zero_shot_clone",
				voiceRefPath: DEFAULT_NCT_VOICE_REF_PATH,
				refSha256: hash,
				fallbackVoice: "ko-KR-dragonhd-01",
				durationSec: 5,
			});
		}
	});

	it("auto-falls back to cloud_preset_fallback when zero_shot_clone .nct omits voice-ref.wav (external share recipient)", async () => {
		const zip = makeNctZip({
			tts_mode: "zero_shot_clone",
			fallback_voice: "ko-KR-dragonhd-01",
		});

		const res = await inspectNctPackageBytes(zip);
		expect(res.ok).toBe(true);
		if (res.ok) {
			expect(res.pkg.voiceClone).toEqual({
				ttsMode: "zero_shot_clone",
				hasEmbeddedVoiceRef: false,
				effectiveTtsMode: "cloud_preset_fallback",
				fallbackVoice: "ko-KR-dragonhd-01",
			});
		}
	});

	it("rejects embedded voice-ref.wav exceeding 2 MiB with NCT_VOICE_REF_TOO_LARGE", async () => {
		const oversizedWav = new Uint8Array(2 * 1024 * 1024 + 1);
		oversizedWav.set(buildPcmWav({ durationSec: 5 }).subarray(0, 44), 0);
		const zip = makeNctZip(
			{
				tts_mode: "zero_shot_clone",
				ref_sha256: sha256Hex(oversizedWav),
				fallback_voice: "ko-KR-dragonhd-01",
				consent_at: "2026-12-04T01:00:00Z",
				consent_scope: "self_voice",
			},
			[{ name: "audio/voice-ref.wav", data: oversizedWav }],
		);

		const res = await inspectNctPackageBytes(zip);
		expect(res).toMatchObject({
			ok: false,
			code: "NCT_VOICE_REF_TOO_LARGE",
		});
	});

	it("rejects invalid voice-ref WAV audio (non-24kHz, stereo, 2s, 20s, non-PCM) with NCT_INVALID_VOICE_REF_AUDIO", async () => {
		const badWavs = [
			buildPcmWav({ sampleRate: 44_100, durationSec: 5 }),
			buildPcmWav({ channels: 2, durationSec: 5 }),
			buildPcmWav({ durationSec: 2 }),
			buildPcmWav({ durationSec: 20 }),
			buildPcmWav({ audioFormat: 3, durationSec: 5 }),
			utf8("not-a-valid-wav-file"),
		];

		for (const badWav of badWavs) {
			const zip = makeNctZip(
				{
					tts_mode: "zero_shot_clone",
					ref_sha256: sha256Hex(badWav),
					fallback_voice: "ko-KR-dragonhd-01",
					consent_at: "2026-12-04T01:00:00Z",
					consent_scope: "self_voice",
				},
				[{ name: "audio/voice-ref.wav", data: badWav }],
			);
			const res = await inspectNctPackageBytes(zip);
			expect(res).toMatchObject({
				ok: false,
				code: "NCT_INVALID_VOICE_REF_AUDIO",
			});
		}
	});

	it("rejects tampered or missing ref_sha256 with NCT_VOICE_REF_HASH_MISMATCH", async () => {
		const wav = buildPcmWav({ durationSec: 5 });
		const tamperedHash = "0".repeat(64);
		const zipTampered = makeNctZip(
			{
				tts_mode: "zero_shot_clone",
				ref_sha256: tamperedHash,
				fallback_voice: "ko-KR-dragonhd-01",
				consent_at: "2026-12-04T01:00:00Z",
				consent_scope: "self_voice",
			},
			[{ name: "audio/voice-ref.wav", data: wav }],
		);
		expect(await inspectNctPackageBytes(zipTampered)).toMatchObject({
			ok: false,
			code: "NCT_VOICE_REF_HASH_MISMATCH",
		});

		const zipMissingHash = makeNctZip(
			{
				tts_mode: "zero_shot_clone",
				fallback_voice: "ko-KR-dragonhd-01",
				consent_at: "2026-12-04T01:00:00Z",
				consent_scope: "self_voice",
			},
			[{ name: "audio/voice-ref.wav", data: wav }],
		);
		expect(await inspectNctPackageBytes(zipMissingHash)).toMatchObject({
			ok: false,
			code: "NCT_VOICE_REF_HASH_MISMATCH",
		});
	});

	it("rejects missing or invalid consent metadata when voice-ref.wav is embedded with NCT_VOICE_REF_MISSING_CONSENT", async () => {
		const wav = buildPcmWav({ durationSec: 5 });
		const hash = sha256Hex(wav);
		const badConsentPresets = [
			{
				tts_mode: "zero_shot_clone",
				ref_sha256: hash,
				fallback_voice: "ko-KR-dragonhd-01",
			},
			{
				tts_mode: "zero_shot_clone",
				ref_sha256: hash,
				fallback_voice: "ko-KR-dragonhd-01",
				consent_at: "not-an-iso-date",
				consent_scope: "self_voice",
			},
			{
				tts_mode: "zero_shot_clone",
				ref_sha256: hash,
				fallback_voice: "ko-KR-dragonhd-01",
				consent_at: "2026-12-04T01:00:00Z",
				consent_scope: "unknown_scope",
			},
		];

		for (const preset of badConsentPresets) {
			const zip = makeNctZip(preset, [{ name: "audio/voice-ref.wav", data: wav }]);
			expect(await inspectNctPackageBytes(zip)).toMatchObject({
				ok: false,
				code: "NCT_VOICE_REF_MISSING_CONSENT",
			});
		}
	});

	it("rejects zero_shot_clone without fallback_voice with NCT_INVALID_AUDIO_PRESET", async () => {
		const zip = makeNctZip({
			tts_mode: "zero_shot_clone",
		});
		expect(await inspectNctPackageBytes(zip)).toMatchObject({
			ok: false,
			code: "NCT_INVALID_AUDIO_PRESET",
		});
	});

	it("prepareNctExportEntries excludes voice-ref.wav and ref_sha256 by default without mutating inputs, and enforces consent on opt-in", () => {
		const wav = buildPcmWav({ durationSec: 5 });
		const hash = sha256Hex(wav);
		const originalEntries: NctExportEntry[] = [
			{ path: "manifest.json", bytes: utf8("{}") },
			{ path: DEFAULT_NCT_VOICE_REF_PATH, bytes: wav },
			{ path: "audio/bgm.ogg", bytes: new Uint8Array([1, 2, 3]) },
		];
		const originalPreset: NctAudioPreset = {
			tts_mode: "zero_shot_clone",
			voice_ref_path: DEFAULT_NCT_VOICE_REF_PATH,
			ref_sha256: hash,
			fallback_voice: "ko-KR-dragonhd-01",
			consent_at: "2026-12-04T01:00:00Z",
			consent_scope: "authorized_third_party",
		};

		// Default: excluded
		const defaultRes = prepareNctExportEntries(originalEntries, originalPreset);
		expect(defaultRes.ok).toBe(true);
		if (defaultRes.ok) {
			expect(defaultRes.excludedVoiceRef).toBe(true);
			expect(defaultRes.entries.map((e) => e.path)).toEqual([
				"manifest.json",
				"audio/bgm.ogg",
			]);
			expect(defaultRes.audioPreset.ref_sha256).toBeUndefined();
			expect(defaultRes.audioPreset.voice_ref_path).toBeUndefined();
			expect(defaultRes.audioPreset.tts_mode).toBe("zero_shot_clone");
			expect(defaultRes.audioPreset.fallback_voice).toBe("ko-KR-dragonhd-01");
		}
		// Original inputs remain unmutated
		expect(originalEntries).toHaveLength(3);
		expect(originalPreset.ref_sha256).toBe(hash);
		expect(originalPreset.voice_ref_path).toBe(DEFAULT_NCT_VOICE_REF_PATH);

		// Opt-in with valid consent: included
		const optInRes = prepareNctExportEntries(originalEntries, originalPreset, {
			includeVoiceRef: true,
		});
		expect(optInRes.ok).toBe(true);
		if (optInRes.ok) {
			expect(optInRes.excludedVoiceRef).toBe(false);
			expect(optInRes.entries.map((e) => e.path)).toContain(
				DEFAULT_NCT_VOICE_REF_PATH,
			);
			expect(optInRes.audioPreset.ref_sha256).toBe(hash);
		}

		// Opt-in without consent: fail-closed
		const noConsentRes = prepareNctExportEntries(
			originalEntries,
			{
				tts_mode: "zero_shot_clone",
				ref_sha256: hash,
				fallback_voice: "ko-KR-dragonhd-01",
			},
			{ includeVoiceRef: true },
		);
		expect(noConsentRes).toMatchObject({
			ok: false,
			code: "NCT_VOICE_REF_MISSING_CONSENT",
		});
	});

	it("inspectVoiceRefWavBytes validates 3s~15s duration bounds and size cap directly, and rejects unsafe voice_ref_path", async () => {
		expect(inspectVoiceRefWavBytes(buildPcmWav({ durationSec: 3 }))).toMatchObject(
			{ ok: true, info: { sampleRate: 24_000, channels: 1, durationSec: 3 } },
		);
		expect(inspectVoiceRefWavBytes(buildPcmWav({ durationSec: 15 }))).toMatchObject(
			{ ok: true, info: { sampleRate: 24_000, channels: 1, durationSec: 15 } },
		);
		expect(
			inspectVoiceRefWavBytes(new Uint8Array(MAX_NCT_VOICE_REF_BYTES + 1)),
		).toMatchObject({ ok: false, code: "NCT_VOICE_REF_TOO_LARGE" });

		const unsafeZip = makeNctZip({
			tts_mode: "zero_shot_clone",
			voice_ref_path: "../escape.wav",
			fallback_voice: "ko-KR-dragonhd-01",
		});
		expect(await inspectNctPackageBytes(unsafeZip)).toMatchObject({
			ok: false,
			code: "NCT_UNSAFE_PATH",
		});

		const badModeZip = makeNctZip({
			tts_mode: "invalid_mode",
			fallback_voice: "ko-KR-dragonhd-01",
		});
		expect(await inspectNctPackageBytes(badModeZip)).toMatchObject({
			ok: false,
			code: "NCT_INVALID_AUDIO_PRESET",
		});
	});
});
