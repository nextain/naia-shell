import { deflateRawSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import {
	MAX_NCT_ENTRIES,
	MAX_NCT_STORE_COMPRESSED_BYTES,
	MAX_NCT_STORE_EMBEDDED_AVATAR_BYTES,
	MAX_NCT_STORE_UNCOMPRESSED_BYTES,
	NCT_FORMAT_VERSION,
	type NctAudioPreset,
	type NctManifestV1,
	inspectNctPackageBytes,
	validateNctManifest,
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

interface ZipTestEntry {
	name: string;
	data: Uint8Array;
	method?: number;
	flags?: number;
	declaredUncompressedSize?: number;
	declaredCompressedSize?: number;
	overrideCrc32?: number;
}

function buildZip(
	entries: ZipTestEntry[],
	options?: {
		zip64Sentinel?: boolean;
		overrideTotalEntries?: number;
	},
): Uint8Array {
	const localChunks: Uint8Array[] = [];
	const cdChunks: Uint8Array[] = [];
	let localOffset = 0;

	for (const entry of entries) {
		const nameBytes = utf8(entry.name);
		const method = entry.method ?? 0;
		const flags = entry.flags ?? 0;
		const payload =
			method === 8 ? new Uint8Array(deflateRawSync(entry.data)) : entry.data;
		const entryCrc = entry.overrideCrc32 ?? crc32(entry.data);
		const compSize = entry.declaredCompressedSize ?? payload.byteLength;
		const uncompSize = entry.declaredUncompressedSize ?? entry.data.byteLength;

		const lh = new Uint8Array(30 + nameBytes.byteLength);
		const lhView = new DataView(lh.buffer);
		lhView.setUint32(0, 0x04034b50, true);
		lhView.setUint16(4, 20, true);
		lhView.setUint16(6, flags, true);
		lhView.setUint16(8, method, true);
		lhView.setUint32(14, entryCrc, true);
		lhView.setUint32(18, compSize, true);
		lhView.setUint32(22, uncompSize, true);
		lhView.setUint16(26, nameBytes.byteLength, true);
		lhView.setUint16(28, 0, true);
		lh.set(nameBytes, 30);

		localChunks.push(lh, payload);

		const cdh = new Uint8Array(46 + nameBytes.byteLength);
		const cdhView = new DataView(cdh.buffer);
		cdhView.setUint32(0, 0x02014b50, true);
		cdhView.setUint16(4, 20, true);
		cdhView.setUint16(6, 20, true);
		cdhView.setUint16(8, flags, true);
		cdhView.setUint16(10, method, true);
		cdhView.setUint32(16, entryCrc, true);
		cdhView.setUint32(20, compSize, true);
		cdhView.setUint32(24, uncompSize, true);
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
	const totalEntries = options?.overrideTotalEntries ?? entries.length;
	eocdView.setUint32(0, 0x06054b50, true);
	eocdView.setUint16(4, 0, true);
	eocdView.setUint16(6, 0, true);
	eocdView.setUint16(
		8,
		options?.zip64Sentinel ? 0xffff : totalEntries,
		true,
	);
	eocdView.setUint16(
		10,
		options?.zip64Sentinel ? 0xffff : totalEntries,
		true,
	);
	eocdView.setUint32(
		12,
		options?.zip64Sentinel ? 0xffffffff : cdAll.byteLength,
		true,
	);
	eocdView.setUint32(
		16,
		options?.zip64Sentinel ? 0xffffffff : localOffset,
		true,
	);
	eocdView.setUint16(20, 0, true);

	return concatBytes([...localChunks, cdAll, eocd]);
}

const VALID_SHA256 =
	"0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";

function makeBaseManifest(
	overrides: Partial<NctManifestV1> = {},
): NctManifestV1 {
	return {
		format_version: NCT_FORMAT_VERSION,
		id: "naia-theme-sample",
		name: "Sample Character Theme",
		version: "1.0.0",
		author: "Nextain",
		description: "Sample .nct theme bundle",
		entry_card: "card.json",
		preview: "preview.png",
		avatar: {
			path: "avatar.nva",
			speech_tier: "light",
		},
		default_background: "backgrounds/default.webp",
		audio_preset: "audio/audio-preset.json",
		scenes: [
			{
				id: "cafe",
				name: "Cafe Scene",
				background: "backgrounds/default.webp",
				bgm: "audio/bgm.ogg",
				trigger_keywords: ["cafe", "coffee"],
			},
		],
		...overrides,
	};
}

function makeSampleCard(): Record<string, unknown> {
	return {
		spec: "chara_card_v2",
		spec_version: "2.0",
		data: {
			name: "Naia Sample",
			description: "A friendly AI companion.",
		},
	};
}

function makeSampleAudioPreset(
	overrides: Partial<NctAudioPreset> = {},
): NctAudioPreset {
	return {
		voice_id: "ko-KR-light-01",
		speech_rate: 1.0,
		pitch: 0,
		bgm_path: "audio/bgm.ogg",
		bgm_volume: 0.4,
		bgm_loop: true,
		...overrides,
	};
}

describe("nct-package", () => {
	describe("validateNctManifest", () => {
		it("accepts a valid v0.1 manifest and applies default entry_card/scenes", () => {
			const res = validateNctManifest({
				format_version: "0.1",
				id: "minimal-theme",
				name: "Minimal",
				version: "0.1.0",
				avatar: { path: "avatar.nva", speech_tier: "light" },
			});
			expect(res.ok).toBe(true);
			if (res.ok) {
				expect(res.manifest.entry_card).toBe("card.json");
				expect(res.manifest.scenes).toEqual([]);
			}
		});

		it("rejects unsupported format_version and missing required metadata", () => {
			expect(
				validateNctManifest({
					format_version: "0.2",
					id: "x",
					name: "X",
					version: "1.0.0",
					avatar: { path: "avatar.nva", speech_tier: "light" },
				}),
			).toMatchObject({ ok: false, code: "NCT_INVALID_MANIFEST" });

			expect(
				validateNctManifest({
					format_version: "0.1",
					id: "",
					name: "X",
					version: "1.0.0",
					avatar: { path: "avatar.nva", speech_tier: "light" },
				}),
			).toMatchObject({ ok: false, code: "NCT_INVALID_MANIFEST" });
		});

		it("rejects manifest missing both avatar and avatar_ref", () => {
			const res = validateNctManifest({
				format_version: "0.1",
				id: "no-avatar",
				name: "No Avatar",
				version: "1.0.0",
			});
			expect(res).toMatchObject({ ok: false, code: "NCT_MISSING_AVATAR" });
		});
	});

	describe("inspectNctPackageBytes — happy paths & distribution modes", () => {
		it("parses and validates a normal store-mode .nct with embedded Light avatar, scenes, and audio preset (Deflate + Store)", async () => {
			const manifest = makeBaseManifest();
			const audioPreset = makeSampleAudioPreset();
			const zip = buildZip([
				{ name: "manifest.json", data: jsonBytes(manifest), method: 8 },
				{ name: "card.json", data: jsonBytes(makeSampleCard()), method: 8 },
				{ name: "avatar.nva", data: new Uint8Array([1, 2, 3, 4]), method: 0 },
				{
					name: "backgrounds/default.webp",
					data: new Uint8Array([82, 73, 70, 70]),
					method: 0,
				},
				{
					name: "audio/audio-preset.json",
					data: jsonBytes(audioPreset),
					method: 8,
				},
				{
					name: "audio/bgm.ogg",
					data: new Uint8Array([79, 103, 103, 83]),
					method: 0,
				},
				{
					name: "preview.png",
					data: new Uint8Array([137, 80, 78, 71]),
					method: 0,
				},
			]);

			const result = await inspectNctPackageBytes(zip, { mode: "store" });
			expect(result.ok).toBe(true);
			if (result.ok) {
				expect(result.pkg.mode).toBe("store");
				expect(result.pkg.manifest.id).toBe("naia-theme-sample");
				expect(result.pkg.cardRawJson.spec).toBe("chara_card_v2");
				expect(result.pkg.audioPreset).toEqual(audioPreset);
				expect(result.pkg.hasEmbeddedAvatar).toBe(true);
				expect(result.pkg.requiresRemoteAvatarDownload).toBe(false);
				expect(result.pkg.entries).toHaveLength(7);
				expect(result.pkg.totalCompressedBytes).toBe(zip.byteLength);
			}
		});

		it("accepts a store-mode .nct with remote Full avatar_ref (https + 64-hex sha256)", async () => {
			const manifest = makeBaseManifest({
				avatar: undefined,
				avatar_ref: {
					url: "https://cdn.example.com/avatars/naia-full.nva",
					sha256: VALID_SHA256,
					speech_tier: "full",
					size_bytes: 180 * 1024 * 1024,
				},
				audio_preset: undefined,
				preview: undefined,
				default_background: undefined,
				scenes: [],
			});
			const zip = buildZip([
				{ name: "manifest.json", data: jsonBytes(manifest) },
				{ name: "card.json", data: jsonBytes(makeSampleCard()) },
			]);

			const result = await inspectNctPackageBytes(zip, { mode: "store" });
			expect(result.ok).toBe(true);
			if (result.ok) {
				expect(result.pkg.hasEmbeddedAvatar).toBe(false);
				expect(result.pkg.requiresRemoteAvatarDownload).toBe(true);
				expect(result.pkg.manifest.avatar_ref?.sha256).toBe(VALID_SHA256);
			}
		});

		it("rejects embedded Full avatar without avatar_ref in store mode, but accepts the exact same package in local mode", async () => {
			const manifest = makeBaseManifest({
				avatar: { path: "avatar.nva", speech_tier: "full" },
				avatar_ref: undefined,
				audio_preset: undefined,
				preview: undefined,
				default_background: undefined,
				scenes: [],
			});
			const zip = buildZip([
				{ name: "manifest.json", data: jsonBytes(manifest) },
				{ name: "card.json", data: jsonBytes(makeSampleCard()) },
				{ name: "avatar.nva", data: new Uint8Array([9, 8, 7, 6]) },
			]);

			const storeRes = await inspectNctPackageBytes(zip, { mode: "store" });
			expect(storeRes).toMatchObject({
				ok: false,
				code: "NCT_STORE_FULL_AVATAR_REQUIRES_REF",
			});

			const localRes = await inspectNctPackageBytes(zip, { mode: "local" });
			expect(localRes.ok).toBe(true);
			if (localRes.ok) {
				expect(localRes.pkg.mode).toBe("local");
				expect(localRes.pkg.hasEmbeddedAvatar).toBe(true);
				expect(localRes.pkg.requiresRemoteAvatarDownload).toBe(false);
			}
		});

		it("rejects store-mode embedded Light avatar exceeding 45 MiB threshold", async () => {
			const manifest = makeBaseManifest({
				avatar: { path: "avatar.nva", speech_tier: "light" },
				audio_preset: undefined,
				preview: undefined,
				default_background: undefined,
				scenes: [],
			});
			const zip = buildZip([
				{ name: "manifest.json", data: jsonBytes(manifest) },
				{ name: "card.json", data: jsonBytes(makeSampleCard()) },
				{
					name: "avatar.nva",
					data: new Uint8Array([1, 2, 3]),
					method: 8,
					declaredUncompressedSize: MAX_NCT_STORE_EMBEDDED_AVATAR_BYTES + 1,
				},
			]);

			const res = await inspectNctPackageBytes(zip, { mode: "store" });
			expect(res).toMatchObject({
				ok: false,
				code: "NCT_STORE_FULL_AVATAR_REQUIRES_REF",
			});
		});
	});

	describe("inspectNctPackageBytes — security boundaries", () => {
		it("rejects path traversal, leading slash, backslash, and duplicate paths with NCT_UNSAFE_PATH", async () => {
			const manifest = makeBaseManifest({
				avatar_ref: {
					url: "https://cdn.example.com/a.nva",
					sha256: VALID_SHA256,
					speech_tier: "light",
				},
				avatar: undefined,
				audio_preset: undefined,
				preview: undefined,
				default_background: undefined,
				scenes: [],
			});

			for (const badPath of [
				"../evil.json",
				"/etc/passwd.json",
				"backgrounds\\evil.png",
				"C:evil.png",
			]) {
				const zip = buildZip([
					{ name: "manifest.json", data: jsonBytes(manifest) },
					{ name: "card.json", data: jsonBytes(makeSampleCard()) },
					{ name: badPath, data: new Uint8Array([1]) },
				]);
				const res = await inspectNctPackageBytes(zip);
				expect(res).toMatchObject({ ok: false, code: "NCT_UNSAFE_PATH" });
			}

			const dupZip = buildZip([
				{ name: "manifest.json", data: jsonBytes(manifest) },
				{ name: "card.json", data: jsonBytes(makeSampleCard()) },
				{ name: "card.json", data: jsonBytes(makeSampleCard()) },
			]);
			expect(await inspectNctPackageBytes(dupZip)).toMatchObject({
				ok: false,
				code: "NCT_UNSAFE_PATH",
			});
		});

		it("rejects disallowed file extensions (.js, .html, .svg, .wasm, .lua) with NCT_DISALLOWED_FILE_TYPE", async () => {
			const manifest = makeBaseManifest({
				avatar_ref: {
					url: "https://cdn.example.com/a.nva",
					sha256: VALID_SHA256,
					speech_tier: "light",
				},
				avatar: undefined,
				audio_preset: undefined,
				preview: undefined,
				default_background: undefined,
				scenes: [],
			});

			for (const badFile of [
				"scripts/exploit.js",
				"index.html",
				"backgrounds/xss.svg",
				"native/mod.wasm",
				"hooks/trigger.lua",
			]) {
				const zip = buildZip([
					{ name: "manifest.json", data: jsonBytes(manifest) },
					{ name: "card.json", data: jsonBytes(makeSampleCard()) },
					{ name: badFile, data: utf8("malicious") },
				]);
				const res = await inspectNctPackageBytes(zip);
				expect(res).toMatchObject({
					ok: false,
					code: "NCT_DISALLOWED_FILE_TYPE",
				});
			}
		});

		it("rejects non-HTTPS avatar_ref URLs and malformed sha256 with NCT_INVALID_AVATAR_REF", async () => {
			const badRefs = [
				{
					url: "http://insecure.example.com/avatar.nva",
					sha256: VALID_SHA256,
					speech_tier: "full" as const,
				},
				{
					url: "javascript:alert(1)",
					sha256: VALID_SHA256,
					speech_tier: "full" as const,
				},
				{
					url: "data:application/octet-stream;base64,AA==",
					sha256: VALID_SHA256,
					speech_tier: "full" as const,
				},
				{
					url: "https://cdn.example.com/avatar.nva",
					sha256: "not-a-valid-sha256",
					speech_tier: "full" as const,
				},
				{
					url: "https://cdn.example.com/avatar.nva",
					sha256: `${VALID_SHA256.slice(0, 63)}g`,
					speech_tier: "full" as const,
				},
			];

			for (const badRef of badRefs) {
				const manifest = makeBaseManifest({
					avatar: undefined,
					avatar_ref: badRef,
					audio_preset: undefined,
					preview: undefined,
					default_background: undefined,
					scenes: [],
				});
				const zip = buildZip([
					{ name: "manifest.json", data: jsonBytes(manifest) },
					{ name: "card.json", data: jsonBytes(makeSampleCard()) },
				]);
				const res = await inspectNctPackageBytes(zip);
				expect(res).toMatchObject({
					ok: false,
					code: "NCT_INVALID_AVATAR_REF",
				});
			}
		});
	});

	describe("inspectNctPackageBytes — ZIP bombs, limits, and integrity", () => {
		it("rejects declared uncompressed size exceeding 200 MiB in store mode with NCT_DECOMPRESSION_BOMB", async () => {
			const manifest = makeBaseManifest({
				avatar: { path: "avatar.nva", speech_tier: "light" },
				audio_preset: undefined,
				preview: undefined,
				default_background: "backgrounds/huge.webp",
				scenes: [],
			});
			const zip = buildZip([
				{ name: "manifest.json", data: jsonBytes(manifest) },
				{ name: "card.json", data: jsonBytes(makeSampleCard()) },
				{ name: "avatar.nva", data: new Uint8Array([1, 2]) },
				{
					name: "backgrounds/huge.webp",
					data: new Uint8Array([1, 2, 3]),
					method: 8,
					declaredUncompressedSize: MAX_NCT_STORE_UNCOMPRESSED_BYTES + 1,
				},
			]);

			const res = await inspectNctPackageBytes(zip, { mode: "store" });
			expect(res).toMatchObject({
				ok: false,
				code: "NCT_DECOMPRESSION_BOMB",
			});
		});

		it("rejects compressed archive exceeding 50 MiB in store mode with NCT_FILE_TOO_LARGE", async () => {
			const oversized = new Uint8Array(MAX_NCT_STORE_COMPRESSED_BYTES + 1);
			const res = await inspectNctPackageBytes(oversized, { mode: "store" });
			expect(res).toMatchObject({ ok: false, code: "NCT_FILE_TOO_LARGE" });
		});

		it("rejects encrypted ZIP, ZIP64 sentinel, and >2000 entries", async () => {
			const manifest = makeBaseManifest({
				avatar: undefined,
				avatar_ref: {
					url: "https://cdn.example.com/a.nva",
					sha256: VALID_SHA256,
					speech_tier: "light",
				},
				audio_preset: undefined,
				preview: undefined,
				default_background: undefined,
				scenes: [],
			});

			const encryptedZip = buildZip([
				{ name: "manifest.json", data: jsonBytes(manifest), flags: 0x0001 },
				{ name: "card.json", data: jsonBytes(makeSampleCard()) },
			]);
			expect(await inspectNctPackageBytes(encryptedZip)).toMatchObject({
				ok: false,
				code: "NCT_ENCRYPTED_ZIP",
			});

			const zip64 = buildZip(
				[{ name: "manifest.json", data: jsonBytes(manifest) }],
				{ zip64Sentinel: true },
			);
			expect(await inspectNctPackageBytes(zip64)).toMatchObject({
				ok: false,
				code: "NCT_ZIP64_NOT_SUPPORTED",
			});

			const tooManyZip = buildZip(
				[{ name: "manifest.json", data: jsonBytes(manifest) }],
				{ overrideTotalEntries: MAX_NCT_ENTRIES + 1 },
			);
			expect(await inspectNctPackageBytes(tooManyZip)).toMatchObject({
				ok: false,
				code: "NCT_TOO_MANY_ENTRIES",
			});
		});

		it("rejects CRC32 tampering with NCT_CORRUPT_ZIP", async () => {
			const manifest = makeBaseManifest({
				avatar: undefined,
				avatar_ref: {
					url: "https://cdn.example.com/a.nva",
					sha256: VALID_SHA256,
					speech_tier: "light",
				},
				audio_preset: undefined,
				preview: undefined,
				default_background: undefined,
				scenes: [],
			});
			const zip = buildZip([
				{
					name: "manifest.json",
					data: jsonBytes(manifest),
					overrideCrc32: 0xdeadbeef,
				},
				{ name: "card.json", data: jsonBytes(makeSampleCard()) },
			]);

			const res = await inspectNctPackageBytes(zip);
			expect(res).toMatchObject({ ok: false, code: "NCT_CORRUPT_ZIP" });
		});

		it("rejects missing referenced background or audio preset BGM with NCT_MISSING_REFERENCED_ENTRY", async () => {
			const manifestMissingBg = makeBaseManifest({
				avatar: { path: "avatar.nva", speech_tier: "light" },
				default_background: "backgrounds/missing.webp",
				audio_preset: undefined,
				preview: undefined,
				scenes: [],
			});
			const zipMissingBg = buildZip([
				{ name: "manifest.json", data: jsonBytes(manifestMissingBg) },
				{ name: "card.json", data: jsonBytes(makeSampleCard()) },
				{ name: "avatar.nva", data: new Uint8Array([1, 2, 3]) },
			]);
			expect(await inspectNctPackageBytes(zipMissingBg)).toMatchObject({
				ok: false,
				code: "NCT_MISSING_REFERENCED_ENTRY",
			});

			const manifestWithPreset = makeBaseManifest({
				avatar: { path: "avatar.nva", speech_tier: "light" },
				default_background: undefined,
				preview: undefined,
				audio_preset: "audio/audio-preset.json",
				scenes: [],
			});
			const zipMissingBgm = buildZip([
				{ name: "manifest.json", data: jsonBytes(manifestWithPreset) },
				{ name: "card.json", data: jsonBytes(makeSampleCard()) },
				{ name: "avatar.nva", data: new Uint8Array([1, 2, 3]) },
				{
					name: "audio/audio-preset.json",
					data: jsonBytes(
						makeSampleAudioPreset({ bgm_path: "audio/nonexistent.mp3" }),
					),
				},
			]);
			expect(await inspectNctPackageBytes(zipMissingBgm)).toMatchObject({
				ok: false,
				code: "NCT_MISSING_REFERENCED_ENTRY",
			});
		});

		it("rejects invalid audio_preset values (speech_rate / bgm_volume out of range)", async () => {
			const manifest = makeBaseManifest({
				avatar: { path: "avatar.nva", speech_tier: "light" },
				default_background: undefined,
				preview: undefined,
				audio_preset: "audio/audio-preset.json",
				scenes: [],
			});
			const zipBadRate = buildZip([
				{ name: "manifest.json", data: jsonBytes(manifest) },
				{ name: "card.json", data: jsonBytes(makeSampleCard()) },
				{ name: "avatar.nva", data: new Uint8Array([1, 2, 3]) },
				{
					name: "audio/audio-preset.json",
					data: jsonBytes({ speech_rate: 5.0, bgm_volume: 0.5 }),
				},
			]);
			expect(await inspectNctPackageBytes(zipBadRate)).toMatchObject({
				ok: false,
				code: "NCT_INVALID_AUDIO_PRESET",
			});

			const zipBadVol = buildZip([
				{ name: "manifest.json", data: jsonBytes(manifest) },
				{ name: "card.json", data: jsonBytes(makeSampleCard()) },
				{ name: "avatar.nva", data: new Uint8Array([1, 2, 3]) },
				{
					name: "audio/audio-preset.json",
					data: jsonBytes({ speech_rate: 1.0, bgm_volume: 1.5 }),
				},
			]);
			expect(await inspectNctPackageBytes(zipBadVol)).toMatchObject({
				ok: false,
				code: "NCT_INVALID_AUDIO_PRESET",
			});
		});
	});
});
