import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { gunzipSync } from "node:zlib";
import { describe, expect, it } from "vitest";
// @ts-expect-error Pure JS ES module in public/
import { MAX_VOICE_PACK_JSON_BYTES, parseOnnxVoicePackMetadata, resolveVoicePackAgainstProbedCount } from "../../../../public/tts/pulip/voice-pack-meta.js";

const PULIP_PUBLIC_DIR = resolve(__dirname, "../../../../public/tts/pulip");

function encodeVarint(value: number | bigint): number[] {
	let v = BigInt(value);
	const out: number[] = [];
	while (v >= 0x80n) {
		out.push(Number((v & 0x7fn) | 0x80n));
		v >>= 7n;
	}
	out.push(Number(v));
	return out;
}

function encodeTag(fieldNumber: number, wireType: number): number[] {
	return encodeVarint((BigInt(fieldNumber) << 3n) | BigInt(wireType));
}

function encodeLengthDelimited(fieldNumber: number, payload: Uint8Array): number[] {
	return [
		...encodeTag(fieldNumber, 2),
		...encodeVarint(payload.byteLength),
		...payload,
	];
}

function encodeStringField(fieldNumber: number, text: string): number[] {
	return encodeLengthDelimited(fieldNumber, new TextEncoder().encode(text));
}

function encodeMetadataEntry(key: string, value: string): number[] {
	const entryBytes = new Uint8Array([
		...encodeStringField(1, key),
		...encodeStringField(2, value),
	]);
	return encodeLengthDelimited(14, entryBytes);
}

function buildSyntheticOnnxModel(
	metadataEntries: Array<[string, string]>,
	opts?: { includeExtraWireTypes?: boolean },
): Uint8Array {
	const bytes: number[] = [];
	// Field 1: ir_version (wire type 0 varint = 8)
	bytes.push(...encodeTag(1, 0), ...encodeVarint(8));
	// Field 2: producer_name (wire type 2 string)
	bytes.push(...encodeStringField(2, "naia-test-exporter"));
	if (opts?.includeExtraWireTypes) {
		// Synthetic wire type 1 (64-bit) on field 20
		bytes.push(...encodeTag(20, 1), 1, 2, 3, 4, 5, 6, 7, 8);
		// Synthetic wire type 5 (32-bit) on field 21
		bytes.push(...encodeTag(21, 5), 1, 2, 3, 4);
	}
	// Field 7: graph (wire type 2 dummy payload)
	bytes.push(...encodeLengthDelimited(7, new Uint8Array([0x0a, 0x04, 0x74, 0x65, 0x73, 0x74])));
	// Field 14: metadata_props
	for (const [k, v] of metadataEntries) {
		bytes.push(...encodeMetadataEntry(k, v));
	}
	return new Uint8Array(bytes);
}

describe("voice-pack-meta ONNX protobuf metadata_props scanner", () => {
	it("parses a 1-speaker solo naia.voice_pack entry cleanly", () => {
		const model = buildSyntheticOnnxModel([
			[
				"naia.voice_pack",
				JSON.stringify({
					version: 1,
					packName: "Solo Voice Pack",
					defaultSpeaker: 0,
					speakers: [{ id: 0, name: "Solo Speaker" }],
					emotions: ["neutral", "joy", "anger", "sadness", "fear"],
				}),
			],
		]);

		const parsed = parseOnnxVoicePackMetadata(model);
		expect(parsed).toEqual({
			version: 1,
			packName: "Solo Voice Pack",
			defaultSpeaker: 0,
			speakers: [{ id: 0, name: "Solo Speaker" }],
			emotions: ["neutral", "joy", "anger", "sadness", "fear"],
		});
	});

	it("skips wire types 0/1/2/5 and unrelated metadata_props to parse a 4-speaker voice set", () => {
		const model = buildSyntheticOnnxModel(
			[
				["author", "test"],
				["license", "Apache-2.0"],
				[
					"naia.voice_pack",
					JSON.stringify({
						version: 1,
						packName: "Studio Quartet",
						defaultSpeaker: 2,
						speakers: [
							{ id: 3, name: "Speaker D" },
							{ id: 0, name: "Speaker A" },
							{ id: 2, name: "Speaker C" },
							{ id: 1, name: "Speaker B" },
							{ id: 2, name: "Duplicate Ignored" },
						],
						emotions: ["neutral", "joy", "unknown-emotion", "joy"],
					}),
				],
			],
			{ includeExtraWireTypes: true },
		);

		const parsed = parseOnnxVoicePackMetadata(model);
		expect(parsed).toEqual({
			version: 1,
			packName: "Studio Quartet",
			defaultSpeaker: 2,
			speakers: [
				{ id: 0, name: "Speaker A" },
				{ id: 1, name: "Speaker B" },
				{ id: 2, name: "Speaker C" },
				{ id: 3, name: "Speaker D" },
			],
			emotions: ["neutral", "joy"],
		});
	});

	it("sanitizes ASCII control & Unicode bidi chars, caps lengths, and drops out-of-range speaker IDs", () => {
		const longPackName = `  \u0007\u202E${"A".repeat(100)}\u2066  `;
		const longSpeakerName = `\u001F\u200F${"B".repeat(90)}\u007F`;
		const model = buildSyntheticOnnxModel([
			[
				"naia.voice_pack",
				JSON.stringify({
					version: 1,
					packName: longPackName,
					defaultSpeaker: 99,
					speakers: [
						{ id: -1, name: "Negative" },
						{ id: 64, name: "TooHigh" },
						{ id: 1.5, name: "Float" },
						{ id: 0, name: "\u0000\u202E" }, // empty after sanitize -> dropped
						{ id: 1, name: longSpeakerName },
					],
				}),
			],
		]);

		const parsed = parseOnnxVoicePackMetadata(model);
		expect(parsed).not.toBeNull();
		expect(parsed.packName).toBe("A".repeat(80));
		expect(parsed.defaultSpeaker).toBeUndefined();
		expect(parsed.speakers).toEqual([{ id: 1, name: "B".repeat(64) }]);
	});

	it("returns null without throwing on malformed, truncated, oversized, or invalid-version inputs", () => {
		// Empty / non-buffer
		expect(parseOnnxVoicePackMetadata(new Uint8Array(0))).toBeNull();
		expect(parseOnnxVoicePackMetadata(null)).toBeNull();

		// Truncated varint / length-delimited
		expect(parseOnnxVoicePackMetadata(new Uint8Array([0x80, 0x80]))).toBeNull();
		expect(parseOnnxVoicePackMetadata(new Uint8Array([0x72, 0x10, 0x01, 0x02]))).toBeNull();

		// Invalid wire type (3 = deprecated start group)
		expect(parseOnnxVoicePackMetadata(new Uint8Array([0x0b, 0x00]))).toBeNull();

		// Malformed JSON
		expect(
			parseOnnxVoicePackMetadata(buildSyntheticOnnxModel([["naia.voice_pack", "{bad json"]])),
		).toBeNull();

		// Invalid version
		expect(
			parseOnnxVoicePackMetadata(
				buildSyntheticOnnxModel([["naia.voice_pack", JSON.stringify({ version: 2, packName: "V2" })]]),
			),
		).toBeNull();

		// Oversized JSON (> 64 KiB)
		const hugeJson = JSON.stringify({
			version: 1,
			packName: "Big",
			padding: "x".repeat(MAX_VOICE_PACK_JSON_BYTES + 1024),
		});
		expect(
			parseOnnxVoicePackMetadata(buildSyntheticOnnxModel([["naia.voice_pack", hugeJson]])),
		).toBeNull();
	});

	it("reconciles voice pack metadata cleanly against probed speaker count", () => {
		// Out-of-range speaker filtered out; defaultSpeaker clamped to first valid speaker
		const resolved = resolveVoicePackAgainstProbedCount(
			{
				version: 1,
				packName: "Filtered Pack",
				defaultSpeaker: 3,
				speakers: [
					{ id: 0, name: "First" },
					{ id: 1, name: "Second" },
					{ id: 3, name: "MissingInModel" },
				],
				emotions: ["neutral", "joy"],
			},
			2,
			true,
		);
		expect(resolved).toEqual({
			packName: "Filtered Pack",
			speakers: [
				{ id: 0, name: "First" },
				{ id: 1, name: "Second" },
			],
			emotions: ["neutral", "joy"],
			voiceCount: 2,
			defaultSpeakerIndex: 0,
		});

		// Without metadata: 4-speaker emotion model defaults to last speaker (3)
		expect(resolveVoicePackAgainstProbedCount(null, 4, true)).toEqual({
			packName: undefined,
			speakers: undefined,
			emotions: undefined,
			voiceCount: 4,
			defaultSpeakerIndex: 3,
		});

		// Without metadata: 1-speaker solo emotion model defaults to 0
		expect(resolveVoicePackAgainstProbedCount(null, 1, true)).toEqual({
			packName: undefined,
			speakers: undefined,
			emotions: undefined,
			voiceCount: 1,
			defaultSpeakerIndex: 0,
		});
	});

	it("contains zero hardcoded internal names in pulip-worker.js and voice-pack-meta.js", () => {
		const workerSrc = readFileSync(resolve(PULIP_PUBLIC_DIR, "pulip-worker.js"), "utf8");
		const metaSrc = readFileSync(resolve(PULIP_PUBLIC_DIR, "voice-pack-meta.js"), "utf8");
		for (const src of [workerSrc, metaSrc]) {
			expect(src).not.toMatch(/lowerName\.includes/i);
			expect(src).not.toMatch(/\b(alpha|luke)\b/i);
		}
	});

	const fixturePath = process.env.NAIA_LOCAL_VOICE_PACK_FIXTURE;
	it.skipIf(!fixturePath)("parses real ONNX voice pack fixture from NAIA_LOCAL_VOICE_PACK_FIXTURE", () => {
		const raw = readFileSync(fixturePath!);
		const modelBytes = raw.length >= 2 && raw[0] === 0x1f && raw[1] === 0x8b ? gunzipSync(raw) : raw;
		const parsed = parseOnnxVoicePackMetadata(modelBytes);
		expect(parsed).not.toBeNull();
		expect(parsed.version).toBe(1);
		expect(parsed.speakers).toHaveLength(1);
		expect(parsed.defaultSpeaker).toBe(0);
		expect(parsed.emotions).toHaveLength(5);
		expect(typeof parsed.packName).toBe("string");
		expect(parsed.packName.length).toBeGreaterThan(0);
		expect(parsed.speakers[0].name.length).toBeGreaterThan(0);
	});
});
