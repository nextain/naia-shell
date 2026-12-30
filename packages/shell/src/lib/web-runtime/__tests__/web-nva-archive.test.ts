// @vitest-environment jsdom
import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { strToU8, zipSync } from "fflate";
import { afterEach, describe, expect, it, vi } from "vitest";
import { listNaiaAssets } from "../../adk-store";
import { setWebAssetsModeForTests } from "../web-assets";
import { createMemoryWebFs, setLocalBridgeWebFs } from "../web-fs";
import {
	MAX_WEB_NVA_GOP_PROBES,
	isCandidateWebUploadedNvaModel,
	listWebNvaAssets,
	loadWebUploadedNvaArchive,
	parseWebNvaZipBytes,
	preflightWebNvaArchive,
	probeWebNvaArchiveDecodable,
	validateWebNvaArchiveIntegrity,
} from "../web-nva-archive";

function stubJsdomVideoProbe(
	outcome: "loadeddata" | "error" | "zero-dims" = "loadeddata",
) {
	const origUrl = URL;
	const revokeObjectURL = vi.fn();
	vi.stubGlobal(
		"URL",
		class extends origUrl {
			static override createObjectURL = vi.fn(() => "blob:nva-archive-test");
			static override revokeObjectURL = revokeObjectURL;
		},
	);
	const canPlaySpy = vi
		.spyOn(HTMLMediaElement.prototype, "canPlayType")
		.mockReturnValue("probably");
	const srcSpy = vi
		.spyOn(HTMLMediaElement.prototype, "src", "set")
		.mockImplementation(function (this: HTMLMediaElement) {
			if (outcome === "zero-dims") {
				Object.defineProperty(this, "readyState", {
					configurable: true,
					value: 2,
				});
				Object.defineProperty(this, "videoWidth", {
					configurable: true,
					value: 0,
				});
				Object.defineProperty(this, "videoHeight", {
					configurable: true,
					value: 0,
				});
			}
			queueMicrotask(() =>
				this.dispatchEvent(
					new Event(outcome === "error" ? "error" : "loadeddata"),
				),
			);
		});
	return { revokeObjectURL, canPlaySpy, srcSpy };
}

function sha256(bytes: Uint8Array): string {
	return createHash("sha256").update(bytes).digest("hex");
}

function encodeEbmlVint(value: number, byteLength: number): Uint8Array {
	const out = new Uint8Array(byteLength);
	let v = value;
	for (let i = byteLength - 1; i >= 0; i--) {
		out[i] = v & 0xff;
		v = Math.floor(v / 256);
	}
	out[0] |= 0x80 >> (byteLength - 1);
	return out;
}

function ebmlEl(idBytes: number[], payload: Uint8Array): Uint8Array {
	const sizeLen = payload.byteLength < 0x7f ? 1 : payload.byteLength < 0x3fff ? 2 : 4;
	const size = encodeEbmlVint(payload.byteLength, sizeLen);
	const out = new Uint8Array(idBytes.length + size.byteLength + payload.byteLength);
	out.set(idBytes, 0);
	out.set(size, idBytes.length);
	out.set(payload, idBytes.length + size.byteLength);
	return out;
}

function concatBytes(...parts: Uint8Array[]): Uint8Array {
	const total = parts.reduce((sum, p) => sum + p.byteLength, 0);
	const out = new Uint8Array(total);
	let offset = 0;
	for (const part of parts) {
		out.set(part, offset);
		offset += part.byteLength;
	}
	return out;
}

function uintBytes(value: number, len = 1): Uint8Array {
	const out = new Uint8Array(len);
	let v = value;
	for (let i = len - 1; i >= 0; i--) {
		out[i] = v & 0xff;
		v = Math.floor(v / 256);
	}
	return out;
}

function float32Bytes(value: number): Uint8Array {
	const out = new Uint8Array(4);
	new DataView(out.buffer).setFloat32(0, value, false);
	return out;
}

function makeVp9Keyframe(width: number, height: number): Uint8Array {
	// VP9 profile 0, show_existing=0, KEY_FRAME=0, show_frame=1, error_resilient=0
	// byte 0: 0b10_0_0_0_0_1_0 = 0x82
	// sync code: 0x49, 0x83, 0x42
	// color_config (profile 0): color_space(3)=0, color_range(1)=0 -> 4 bits
	// width_minus_1(16), height_minus_1(16) -> 32 bits
	const wm1 = width - 1;
	const hm1 = height - 1;
	const bits: number[] = [
		1, 0, // frame_marker
		0, 0, // profile 0
		0, // show_existing_frame
		0, // KEY_FRAME
		1, // show_frame
		0, // error_resilient
		...[0x49, 0x83, 0x42].flatMap((b) => Array.from({ length: 8 }, (_, i) => (b >> (7 - i)) & 1)),
		0, 0, 0, // color_space
		0, // color_range
		...Array.from({ length: 16 }, (_, i) => (wm1 >> (15 - i)) & 1),
		...Array.from({ length: 16 }, (_, i) => (hm1 >> (15 - i)) & 1),
	];
	const out = new Uint8Array(Math.ceil(bits.length / 8));
	for (let i = 0; i < bits.length; i++) {
		if (bits[i]) out[i >> 3] |= 1 << (7 - (i & 7));
	}
	return out;
}

function buildSyntheticWebm(options: {
	trackWidth: number;
	trackHeight: number;
	frameSizes: Array<[number, number]>;
	frameStepMs?: number;
	headerDurationMs?: number;
	truncateTo?: number;
}): Uint8Array {
	const stepMs = options.frameStepMs ?? 42;
	const headerDurMs = options.headerDurationMs ?? options.frameSizes.length * stepMs;
	const ebmlHeader = ebmlEl([0x1a, 0x45, 0xdf, 0xa3], ebmlEl([0x42, 0x82], strToU8("webm")));
	const info = ebmlEl(
		[0x15, 0x49, 0xa9, 0x66],
		concatBytes(
			ebmlEl([0x2a, 0xd7, 0xb1], uintBytes(1_000_000, 3)),
			ebmlEl([0x44, 0x89], float32Bytes(headerDurMs)),
		),
	);
	const video = ebmlEl(
		[0xe0],
		concatBytes(
			ebmlEl([0xb0], uintBytes(options.trackWidth, 2)),
			ebmlEl([0xba], uintBytes(options.trackHeight, 2)),
		),
	);
	const trackEntry = ebmlEl(
		[0xae],
		concatBytes(
			ebmlEl([0xd7], uintBytes(1, 1)),
			ebmlEl([0x83], uintBytes(1, 1)),
			ebmlEl([0x86], strToU8("V_VP9")),
			video,
		),
	);
	const tracks = ebmlEl([0x16, 0x54, 0xae, 0x6b], trackEntry);
	const blocks = options.frameSizes.map(([w, h], idx) => {
		const relTs = idx * stepMs;
		const header = new Uint8Array([0x81, (relTs >> 8) & 0xff, relTs & 0xff, 0x80]);
		return ebmlEl([0xa3], concatBytes(header, makeVp9Keyframe(w, h)));
	});
	const cluster = ebmlEl(
		[0x1f, 0x43, 0xb6, 0x75],
		concatBytes(ebmlEl([0xe7], uintBytes(0, 1)), ...blocks),
	);
	const segment = ebmlEl([0x18, 0x53, 0x80, 0x67], concatBytes(info, tracks, cluster));
	const full = concatBytes(ebmlHeader, segment);
	return options.truncateTo !== undefined ? full.subarray(0, options.truncateTo) : full;
}

function buildArchiveWithClip(options: {
	canvas?: { width: number; height: number; fps?: number };
	clipBytes: Uint8Array;
	sha256?: string;
	frames?: number;
	duration_s?: number;
}): Uint8Array {
	const canvas = options.canvas ?? { width: 720, height: 960, fps: 24 };
	const manifest = {
		nva_version: "0.2",
		canvas,
		animations: {
			idle: {
				clip: "clips/idle.webm",
				loop: true,
				can_talk: false,
				...(options.sha256 !== undefined ? { sha256: options.sha256 } : {}),
				...(options.frames !== undefined ? { frames: options.frames } : {}),
				...(options.duration_s !== undefined ? { duration_s: options.duration_s } : {}),
			},
		},
	};
	return zipSync({
		"manifest.json": strToU8(JSON.stringify(manifest)),
		"clips/idle.webm": options.clipBytes,
	});
}

function buildMinimalMp4Bytes(tag = ""): Uint8Array {
	const header = new Uint8Array([
		0x00, 0x00, 0x00, 0x18,
		0x66, 0x74, 0x79, 0x70, // ftyp
		0x69, 0x73, 0x6f, 0x6d, // isom
		0x00, 0x00, 0x02, 0x00,
		0x69, 0x73, 0x6f, 0x6d,
		0x6d, 0x70, 0x34, 0x31,
	]);
	if (!tag) return header;
	const extra = strToU8(tag);
	const out = new Uint8Array(header.byteLength + extra.byteLength);
	out.set(header, 0);
	out.set(extra, header.byteLength);
	return out;
}

function buildNvaZip(options?: {
	nestedFolder?: string;
	includeStacked?: boolean;
	entryPathOverride?: string;
}): Uint8Array {
	const prefix = options?.nestedFolder ? `${options.nestedFolder}/` : "";
	const manifest = {
		nva_version: "0.2",
		canvas: { width: 720, height: 1280 },
		animations: {
			idle: { clip: "clips/idle.webm", loop: true, can_talk: false },
			talking: { clip: "clips/talking-ko.webm", loop: true, can_talk: true },
		},
		...(options?.includeStacked
			? {
					stacked_alpha: {
						layout: "color-top-alpha-bottom",
						clips: {
							"clips/idle.webm": "clips/idle.stacked.mp4",
						},
					},
				}
			: {}),
	};
	const validClipBytes = buildSyntheticWebm({
		trackWidth: 720,
		trackHeight: 1280,
		frameSizes: [[720, 1280]],
		frameStepMs: 42,
		headerDurationMs: 42,
	});
	const entries: Record<string, Uint8Array> = {
		[`${prefix}manifest.json`]: strToU8(JSON.stringify(manifest)),
		[`${prefix}clips/idle.webm`]: validClipBytes,
		[`${prefix}clips/talking-ko.webm`]: validClipBytes,
		[`${prefix}speech/atlas.bin`]: strToU8("atlas-bytes"),
	};
	if (options?.includeStacked) {
		entries[`${prefix}clips/idle.stacked.mp4`] =
			buildMinimalMp4Bytes("stacked-idle-bytes");
	}
	if (options?.entryPathOverride) {
		entries[options.entryPathOverride] = strToU8("bad");
	}
	return zipSync(entries);
}

describe("web-nva-archive (R17 uploaded NVA bundles)", () => {
	afterEach(() => {
		setWebAssetsModeForTests(null);
		vi.unstubAllGlobals();
	});

	it("distinguishes a bridge transfer error from a missing custom NVA", async () => {
		setWebAssetsModeForTests(true);
		const fs = createMemoryWebFs();
		const read = vi.fn()
			.mockRejectedValueOnce(new Error("local_bridge_fs_http_503"))
			.mockResolvedValueOnce(null);
		setLocalBridgeWebFs({ ...fs, readBytes: read });
		try {
			await expect(loadWebUploadedNvaArchive("알파.nva")).rejects.toThrow("nva_bridge_read_failed");
			await expect(loadWebUploadedNvaArchive("알파.nva")).resolves.toBeNull();
			expect(read).toHaveBeenCalledTimes(2);
		} finally {
			setLocalBridgeWebFs(null);
		}
	});

	it("parses flat and single-folder .nva ZIP archives, resolves stacked/webm clips, and rejects traversal", async () => {
		const flat = parseWebNvaZipBytes(
			buildNvaZip({ includeStacked: true }),
			"opfs://naia-adk/naia-settings/nva-files/custom.nva",
		);
		expect(flat.manifest.canvas).toEqual({ width: 720, height: 1280 });
		await expect(flat.resolveAssetUrl("clips/idle.webm", true)).resolves.toBe(
			"opfs://naia-adk/naia-settings/nva-files/custom.nva/clips/idle.stacked.mp4",
		);
		await expect(flat.resolveAssetUrl("clips/idle.webm", false)).resolves.toBe(
			"opfs://naia-adk/naia-settings/nva-files/custom.nva/clips/idle.webm",
		);
		const stackedBlob = await flat.loadAssetBlob("clips/idle.webm", true);
		expect(stackedBlob.type).toBe("video/mp4");
		expect(
			new TextDecoder().decode(await stackedBlob.arrayBuffer()),
		).toContain("stacked-idle-bytes");

		const nested = parseWebNvaZipBytes(
			buildNvaZip({ nestedFolder: "내 아바타" }),
			"opfs://naia-adk/naia-settings/nva-files/내 아바타.nva",
		);
		const idleBlob = await nested.loadAssetBlob("clips/idle.webm", true);
		expect(idleBlob.type).toBe("video/webm");

		expect(() =>
			parseWebNvaZipBytes(
				buildNvaZip({ entryPathOverride: "../escape.txt" }),
				"opfs://naia-adk/naia-settings/nva-files/bad.nva",
			),
		).toThrow("nva_invalid_entry_path");
		expect(() =>
			parseWebNvaZipBytes(
				strToU8("not a zip"),
				"opfs://naia-adk/naia-settings/nva-files/corrupt.nva",
			),
		).toThrow("nva_invalid_zip");
	});

	it("lists OPFS uploaded .nva files alongside built-ins via listNaiaAssets('nva-files') and loads them from OPFS", async () => {
		setWebAssetsModeForTests(true);
		const zipBytes = buildNvaZip({ includeStacked: true });
		const nvaFile = new File([zipBytes as BlobPart], "내 아바타.nva", {
			type: "application/zip",
		});
		const nvaFilesDir = {
			kind: "directory",
			name: "nva-files",
			async *values() {
				yield { kind: "file", name: "내 아바타.nva" };
				yield { kind: "file", name: "ignore.txt" };
			},
			async getFileHandle(name: string) {
				if (name === "내 아바타.nva") {
					return { getFile: async () => nvaFile };
				}
				throw new DOMException("Missing", "NotFoundError");
			},
		};
		const settingsDir = {
			async getDirectoryHandle(name: string) {
				if (name === "nva-files") return nvaFilesDir;
				throw new DOMException("Missing", "NotFoundError");
			},
		};
		const adkDir = {
			async getDirectoryHandle(name: string) {
				if (name === "naia-settings") return settingsDir;
				throw new DOMException("Missing", "NotFoundError");
			},
		};
		vi.stubGlobal("navigator", {
			storage: {
				getDirectory: async () => ({
					getDirectoryHandle: async (name: string) => {
						if (name === "naia-adk") return adkDir;
						throw new DOMException("Missing", "NotFoundError");
					},
				}),
			},
		});

		expect(isCandidateWebUploadedNvaModel("naia")).toBe(false);
		expect(isCandidateWebUploadedNvaModel("내 아바타.nva")).toBe(true);

		const allNvas = await listWebNvaAssets();
		expect(allNvas).toContain("naia");
		expect(allNvas).toContain("내 아바타.nva");
		expect(allNvas).not.toContain("ignore.txt");
		await expect(listNaiaAssets("nva-files")).resolves.toEqual(allNvas);

		const origUrl = URL;
		const blobTypes = new Map<string, string>();
		let blobSeq = 0;
		vi.stubGlobal(
			"URL",
			class extends origUrl {
				static override createObjectURL = vi.fn((blob: Blob) => {
					const u = `blob:nva-list-${++blobSeq}`;
					blobTypes.set(u, blob.type);
					return u;
				});
				static override revokeObjectURL = vi.fn();
			},
		);
		vi.spyOn(HTMLMediaElement.prototype, "canPlayType").mockReturnValue("probably");
		const origPlay = Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, "play");
		const origPause = Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, "pause");
		const origLoad = Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, "load");
		Object.defineProperty(HTMLMediaElement.prototype, "pause", {
			configurable: true,
			value: () => {},
		});
		Object.defineProperty(HTMLMediaElement.prototype, "load", {
			configurable: true,
			value: () => {},
		});
		Object.defineProperty(HTMLMediaElement.prototype, "play", {
			configurable: true,
			value: function (this: HTMLMediaElement) {
				queueMicrotask(() => this.dispatchEvent(new Event("ended")));
				return Promise.resolve();
			},
		});
		const srcSpy = vi
			.spyOn(HTMLMediaElement.prototype, "src", "set")
			.mockImplementation(function (this: HTMLMediaElement, val: string) {
				const isMp4 = blobTypes.get(val) === "video/mp4";
				Object.defineProperty(this, "readyState", { configurable: true, value: 4 });
				Object.defineProperty(this, "videoWidth", { configurable: true, value: 720 });
				Object.defineProperty(this, "videoHeight", {
					configurable: true,
					value: isMp4 ? 2560 : 1280,
				});
				Object.defineProperty(this, "duration", { configurable: true, value: 0.042 });
				Object.defineProperty(this, "currentTime", { configurable: true, value: 0.042 });
				queueMicrotask(() => this.dispatchEvent(new Event("loadeddata")));
			});
		try {
			const loaded = await loadWebUploadedNvaArchive("내 아바타.nva");
			expect(loaded).not.toBeNull();
			expect(loaded?.bundleDir).toBe(
				"opfs://naia-adk/naia-settings/nva-files/내 아바타.nva",
			);
			await expect(loadWebUploadedNvaArchive("naia")).resolves.toBeNull();
		} finally {
			srcSpy.mockRestore();
			if (origPlay) Object.defineProperty(HTMLMediaElement.prototype, "play", origPlay);
			if (origPause) Object.defineProperty(HTMLMediaElement.prototype, "pause", origPause);
			if (origLoad) Object.defineProperty(HTMLMediaElement.prototype, "load", origLoad);
		}
	});

	it("rejects stale digest, truncated (tailmeta), mixed-dimension (mixedmeta), and short frame/duration coverage", async () => {
		const valid3x4 = buildSyntheticWebm({
			trackWidth: 720,
			trackHeight: 960,
			frameSizes: Array.from({ length: 12 }, () => [720, 960]),
			frameStepMs: 42,
			headerDurationMs: 500,
		});
		const validArchive = parseWebNvaZipBytes(
			buildArchiveWithClip({
				clipBytes: valid3x4,
				sha256: sha256(valid3x4),
				frames: 12,
				duration_s: 0.5,
			}),
			"opfs://naia-adk/naia-settings/nva-files/valid-3x4.nva",
		);
		await expect(validateWebNvaArchiveIntegrity(validArchive)).resolves.toBeUndefined();

		const staleArchive = parseWebNvaZipBytes(
			buildArchiveWithClip({
				clipBytes: valid3x4,
				sha256: "0".repeat(64),
				frames: 12,
				duration_s: 0.5,
			}),
			"opfs://naia-adk/naia-settings/nva-files/stale.nva",
		);
		await expect(validateWebNvaArchiveIntegrity(staleArchive)).rejects.toThrow(
			"nva_clip_hash_mismatch:clips/idle.webm",
		);

		const tailMetaBytes = buildSyntheticWebm({
			trackWidth: 720,
			trackHeight: 960,
			frameSizes: Array.from({ length: 12 }, () => [720, 960]),
			frameStepMs: 42,
			headerDurationMs: 500,
			truncateTo: Math.floor(valid3x4.byteLength * 0.65),
		});
		const tailMetaArchive = parseWebNvaZipBytes(
			buildArchiveWithClip({
				clipBytes: tailMetaBytes,
				sha256: sha256(tailMetaBytes),
				frames: 12,
				duration_s: 0.5,
			}),
			"opfs://naia-adk/naia-settings/nva-files/tailmeta.nva",
		);
		await expect(validateWebNvaArchiveIntegrity(tailMetaArchive)).rejects.toThrow(
			"nva_clip_truncated:clips/idle.webm",
		);

		const mixedMetaBytes = buildSyntheticWebm({
			trackWidth: 720,
			trackHeight: 960,
			frameSizes: [
				[720, 960],
				[720, 960],
				[720, 1280],
			],
			frameStepMs: 42,
			headerDurationMs: 126,
		});
		const mixedMetaArchive = parseWebNvaZipBytes(
			buildArchiveWithClip({
				clipBytes: mixedMetaBytes,
				sha256: sha256(mixedMetaBytes),
			}),
			"opfs://naia-adk/naia-settings/nva-files/mixedmeta.nva",
		);
		await expect(validateWebNvaArchiveIntegrity(mixedMetaArchive)).rejects.toThrow(
			"nva_clip_dimensions_mismatch:clips/idle.webm",
		);

		const shortFramesArchive = parseWebNvaZipBytes(
			buildArchiveWithClip({
				clipBytes: valid3x4,
				sha256: sha256(valid3x4),
				frames: 24,
			}),
			"opfs://naia-adk/naia-settings/nva-files/short-frames.nva",
		);
		await expect(validateWebNvaArchiveIntegrity(shortFramesArchive)).rejects.toThrow(
			"nva_clip_frame_count_mismatch:clips/idle.webm",
		);

		const shortDurationArchive = parseWebNvaZipBytes(
			buildArchiveWithClip({
				clipBytes: valid3x4,
				sha256: sha256(valid3x4),
				duration_s: 2.0,
			}),
			"opfs://naia-adk/naia-settings/nva-files/short-duration.nva",
		);
		await expect(validateWebNvaArchiveIntegrity(shortDurationArchive)).rejects.toThrow(
			"nva_clip_duration_mismatch:clips/idle.webm",
		);

		const badHeaderDurationBytes = buildSyntheticWebm({
			trackWidth: 720,
			trackHeight: 960,
			frameSizes: Array.from({ length: 12 }, () => [720, 960]),
			frameStepMs: 42,
			headerDurationMs: 4000,
		});
		const badHeaderDurationArchive = parseWebNvaZipBytes(
			buildArchiveWithClip({
				clipBytes: badHeaderDurationBytes,
				sha256: sha256(badHeaderDurationBytes),
			}),
			"opfs://naia-adk/naia-settings/nva-files/bad-header-duration.nva",
		);
		await expect(validateWebNvaArchiveIntegrity(badHeaderDurationArchive)).rejects.toThrow(
			"nva_clip_duration_mismatch:clips/idle.webm",
		);

		const invalidDigestArchive = parseWebNvaZipBytes(
			buildArchiveWithClip({
				clipBytes: valid3x4,
				sha256: "not-a-sha256",
			}),
			"opfs://naia-adk/naia-settings/nva-files/invalid-digest.nva",
		);
		await expect(probeWebNvaArchiveDecodable(invalidDigestArchive)).rejects.toThrow(
			"nva_clip_digest_invalid:clips/idle.webm",
		);
	});

	it("rejects non-EBML webm, non-BMFF mp4, unknown container extensions, and zeroed VP9 payloads even with matching digest", async () => {
		const garbage = strToU8("this is not a valid webm or mp4 container payload");
		const corruptWebmArchive = parseWebNvaZipBytes(
			buildArchiveWithClip({
				clipBytes: garbage,
				sha256: sha256(garbage),
				frames: 12,
				duration_s: 0.5,
			}),
			"opfs://naia-adk/naia-settings/nva-files/corruptmeta.nva",
		);
		await expect(validateWebNvaArchiveIntegrity(corruptWebmArchive)).rejects.toThrow(
			"nva_clip_unplayable:clips/idle.webm",
		);
		await expect(probeWebNvaArchiveDecodable(corruptWebmArchive)).rejects.toThrow(
			"nva_clip_unplayable:clips/idle.webm",
		);

		const corruptMp4Archive = parseWebNvaZipBytes(
			zipSync({
				"manifest.json": strToU8(
					JSON.stringify({
						nva_version: "0.2",
						canvas: { width: 720, height: 960, fps: 24 },
						animations: {
							idle: { clip: "clips/idle.mp4", loop: true, can_talk: false, sha256: sha256(garbage) },
						},
					}),
				),
				"clips/idle.mp4": garbage,
			}),
			"opfs://naia-adk/naia-settings/nva-files/corrupt-mp4.nva",
		);
		await expect(validateWebNvaArchiveIntegrity(corruptMp4Archive)).rejects.toThrow(
			"nva_clip_unplayable:clips/idle.mp4",
		);

		const unknownExtArchive = parseWebNvaZipBytes(
			zipSync({
				"manifest.json": strToU8(
					JSON.stringify({
						nva_version: "0.2",
						canvas: { width: 720, height: 960, fps: 24 },
						animations: {
							idle: { clip: "clips/idle.mkv", loop: true, can_talk: false, sha256: sha256(garbage) },
						},
					}),
				),
				"clips/idle.mkv": garbage,
			}),
			"opfs://naia-adk/naia-settings/nva-files/unknown.nva",
		);
		await expect(validateWebNvaArchiveIntegrity(unknownExtArchive)).rejects.toThrow(
			"nva_clip_unplayable:clips/idle.mkv",
		);

		// Build a 4-frame WebM where the last 2 VP9 packet payloads are zeroed
		// while EBML block headers, duration, frame count, and SHA-256 all match.
		const valid4 = buildSyntheticWebm({
			trackWidth: 720,
			trackHeight: 960,
			frameSizes: Array.from({ length: 4 }, () => [720, 960]),
			frameStepMs: 42,
			headerDurationMs: 168,
		});
		const damaged = new Uint8Array(valid4);
		const kfLen = makeVp9Keyframe(720, 960).byteLength;
		const blockHeader = new Uint8Array([0xa3, 0x80 | (kfLen + 4), 0x81]);
		let seen = 0;
		for (let i = 0; i < damaged.byteLength - 6; i++) {
			if (
				damaged[i] === blockHeader[0] &&
				damaged[i + 1] === blockHeader[1] &&
				damaged[i + 2] === blockHeader[2]
			) {
				seen += 1;
				if (seen >= 3) {
					damaged.fill(0, i + 6, i + 6 + kfLen);
				}
			}
		}
		expect(seen).toBe(4);
		const damagedArchive = parseWebNvaZipBytes(
			buildArchiveWithClip({
				clipBytes: damaged,
				sha256: sha256(damaged),
				frames: 4,
				duration_s: 0.168,
			}),
			"opfs://naia-adk/naia-settings/nva-files/damaged.nva",
		);
		await expect(validateWebNvaArchiveIntegrity(damagedArchive)).rejects.toThrow(
			"nva_clip_unplayable:clips/idle.webm",
		);
	});

	it("verifies full packet decodability via WebCodecs VideoDecoder when available", async () => {
		const valid4 = buildSyntheticWebm({
			trackWidth: 720,
			trackHeight: 960,
			frameSizes: Array.from({ length: 4 }, () => [720, 960]),
			frameStepMs: 42,
			headerDurationMs: 168,
		});
		const archive = parseWebNvaZipBytes(
			buildArchiveWithClip({
				clipBytes: valid4,
				sha256: sha256(valid4),
				frames: 4,
				duration_s: 0.168,
			}),
			"opfs://naia-adk/naia-settings/nva-files/webcodecs.nva",
		);

		let emittedFrames = 0;
		let closedFrames = 0;
		let decoderClosed = false;
		let mode: "ok" | "short" | "error" = "ok";

		class FakeChunk {
			constructor(public init: EncodedVideoChunkInit) {}
		}
		class FakeVideoDecoder {
			static isConfigSupported = vi.fn(async (cfg: VideoDecoderConfig) => ({
				supported: true,
				config: cfg,
			}));
			state: CodecState = "unconfigured";
			private out: VideoFrameOutputCallback;
			private err: WebCodecsErrorCallback;
			private count = 0;
			constructor(init: VideoDecoderInit) {
				this.out = init.output;
				this.err = init.error;
			}
			configure() {
				this.state = "configured";
			}
			decode() {
				this.count += 1;
				if (mode === "error" && this.count === 3) {
					this.err(new DOMException("corrupt bitstream", "EncodingError"));
					return;
				}
				if (mode === "short" && this.count > 2) return;
				emittedFrames += 1;
				this.out({
					displayWidth: 720,
					displayHeight: 960,
					close: () => {
						closedFrames += 1;
					},
				} as unknown as VideoFrame);
			}
			async flush() {}
			close() {
				this.state = "closed";
				decoderClosed = true;
			}
		}

		vi.stubGlobal("EncodedVideoChunk", FakeChunk);
		vi.stubGlobal("VideoDecoder", FakeVideoDecoder);

		await expect(validateWebNvaArchiveIntegrity(archive)).resolves.toBeUndefined();
		expect(emittedFrames).toBe(4);
		expect(closedFrames).toBe(4);
		expect(decoderClosed).toBe(true);

		mode = "short";
		await expect(validateWebNvaArchiveIntegrity(archive)).rejects.toThrow(
			"nva_clip_frame_count_mismatch:clips/idle.webm",
		);

		mode = "error";
		await expect(validateWebNvaArchiveIntegrity(archive)).rejects.toThrow(
			"nva_clip_unplayable:clips/idle.webm",
		);
	});

	it("rejects malformed EBML headers, unsupported codec IDs, and missing decodable frames even with matching digest", async () => {
		const valid4 = buildSyntheticWebm({
			trackWidth: 720,
			trackHeight: 960,
			frameSizes: Array.from({ length: 4 }, () => [720, 960]),
			frameStepMs: 42,
			headerDurationMs: 168,
		});

		// 1. Bad EBML DocType ("xxxx" instead of "webm")
		const badDocType = new Uint8Array(valid4);
		const docIdx = Buffer.from(badDocType).indexOf(Buffer.from([0x42, 0x82, 0x84, 0x77, 0x65, 0x62, 0x6d]));
		expect(docIdx).toBeGreaterThanOrEqual(0);
		badDocType.set(strToU8("xxxx"), docIdx + 3);
		const badDocArchive = parseWebNvaZipBytes(
			buildArchiveWithClip({ clipBytes: badDocType, sha256: sha256(badDocType), frames: 4, duration_s: 0.168 }),
			"opfs://naia-adk/naia-settings/nva-files/bad-doctype.nva",
		);
		await expect(validateWebNvaArchiveIntegrity(badDocArchive)).rejects.toThrow("nva_clip_unplayable:clips/idle.webm");
		await expect(preflightWebNvaArchive(badDocArchive)).rejects.toThrow("nva_clip_unplayable:clips/idle.webm");

		// 2. Malformed EBML header child VINT (keeps 1A 45 DF A3 magic)
		const badHdrChild = new Uint8Array(valid4);
		badHdrChild[5] = 0x00;
		const badHdrArchive = parseWebNvaZipBytes(
			buildArchiveWithClip({ clipBytes: badHdrChild, sha256: sha256(badHdrChild), frames: 4, duration_s: 0.168 }),
			"opfs://naia-adk/naia-settings/nva-files/bad-hdr.nva",
		);
		await expect(validateWebNvaArchiveIntegrity(badHdrArchive)).rejects.toThrow("nva_clip_unplayable:clips/idle.webm");

		// 3. Unsupported video codec ID ("V_FOO" instead of "V_VP9")
		const badCodec = new Uint8Array(valid4);
		const codecIdx = Buffer.from(badCodec).indexOf(Buffer.from([0x86, 0x85, 0x56, 0x5f, 0x56, 0x50, 0x39]));
		expect(codecIdx).toBeGreaterThanOrEqual(0);
		badCodec.set(strToU8("V_FOO"), codecIdx + 2);
		const badCodecArchive = parseWebNvaZipBytes(
			buildArchiveWithClip({ clipBytes: badCodec, sha256: sha256(badCodec), frames: 4, duration_s: 0.168 }),
			"opfs://naia-adk/naia-settings/nva-files/bad-codec.nva",
		);
		await expect(validateWebNvaArchiveIntegrity(badCodecArchive)).rejects.toThrow("nva_clip_unplayable:clips/idle.webm");
		await expect(preflightWebNvaArchive(badCodecArchive)).rejects.toThrow("nva_clip_unplayable:clips/idle.webm");

		// 4. Empty Cluster (zero video blocks, valid Segment size)
		const emptyClusterWebm = (() => {
			const hdrEnd = valid4.indexOf(0x18); // Segment ID starts with 0x18 0x53 0x80 0x67
			const segIdx = Buffer.from(valid4).indexOf(Buffer.from([0x18, 0x53, 0x80, 0x67]), Math.max(0, hdrEnd));
			const clusterIdx = Buffer.from(valid4).indexOf(Buffer.from([0x1f, 0x43, 0xb6, 0x75]));
			expect(segIdx).toBeGreaterThan(0);
			expect(clusterIdx).toBeGreaterThan(segIdx);
			// Find end of Segment size VINT (4-byte ID + VINT)
			const szByte = valid4[segIdx + 4];
			let szLen = 1;
			let mask = 0x80;
			while (szLen <= 8 && (szByte & mask) === 0) {
				mask >>= 1;
				szLen += 1;
			}
			const infoAndTracks = valid4.slice(segIdx + 4 + szLen, clusterIdx);
			const emptyCluster = new Uint8Array([0x1f, 0x43, 0xb6, 0x75, 0x83, 0xe7, 0x81, 0x00]);
			const segBody = new Uint8Array(infoAndTracks.byteLength + emptyCluster.byteLength);
			segBody.set(infoAndTracks, 0);
			segBody.set(emptyCluster, infoAndTracks.byteLength);
			const seg = new Uint8Array(4 + 8 + segBody.byteLength);
			seg.set([0x18, 0x53, 0x80, 0x67], 0);
			seg.set(encodeEbmlVint(segBody.byteLength, 8), 4);
			seg.set(segBody, 12);
			const out = new Uint8Array(segIdx + seg.byteLength);
			out.set(valid4.slice(0, segIdx), 0);
			out.set(seg, segIdx);
			return out;
		})();
		const noFrameArchive = parseWebNvaZipBytes(
			buildArchiveWithClip({ clipBytes: emptyClusterWebm, sha256: sha256(emptyClusterWebm) }),
			"opfs://naia-adk/naia-settings/nva-files/empty-cluster.nva",
		);
		await expect(validateWebNvaArchiveIntegrity(noFrameArchive)).rejects.toThrow("nva_clip_unplayable:clips/idle.webm");

		// 5. Browser probe reports loadeddata with readyState>=2 and zero video dimensions
		const validArchive = parseWebNvaZipBytes(
			buildArchiveWithClip({ clipBytes: valid4, sha256: sha256(valid4), frames: 4, duration_s: 0.168 }),
			"opfs://naia-adk/naia-settings/nva-files/zero-dims.nva",
		);
		stubJsdomVideoProbe("zero-dims");
		await expect(preflightWebNvaArchive(validArchive)).rejects.toThrow("nva_clip_unplayable:clips/idle.webm");
	});

	it("runs the shared playback probe on loadWebUploadedNvaArchive and supports AbortSignal cancellation", async () => {
		const valid4 = buildSyntheticWebm({
			trackWidth: 720,
			trackHeight: 960,
			frameSizes: Array.from({ length: 4 }, () => [720, 960]),
			frameStepMs: 42,
			headerDurationMs: 168,
		});
		const zipBytes = buildArchiveWithClip({
			clipBytes: valid4,
			sha256: sha256(valid4),
			frames: 4,
			duration_s: 0.168,
		});
		const nvaFile = new File([zipBytes as BlobPart], "shared.nva", { type: "application/zip" });
		const nvaFilesDir = {
			getFileHandle: async (name: string) => {
				if (name === "shared.nva") return { getFile: async () => nvaFile };
				throw new DOMException("Missing", "NotFoundError");
			},
		};
		const settingsDir = {
			getDirectoryHandle: async (name: string) => {
				if (name === "nva-files") return nvaFilesDir;
				throw new DOMException("Missing", "NotFoundError");
			},
		};
		const adkDir = {
			getDirectoryHandle: async (name: string) => {
				if (name === "naia-settings") return settingsDir;
				throw new DOMException("Missing", "NotFoundError");
			},
		};
		vi.stubGlobal("navigator", {
			storage: {
				getDirectory: async () => ({
					getDirectoryHandle: async (name: string) => {
						if (name === "naia-adk") return adkDir;
						throw new DOMException("Missing", "NotFoundError");
					},
				}),
			},
		});

		// Rejects when browser <video> probe fails even if container bytes are structurally valid
		stubJsdomVideoProbe("error");
		await expect(loadWebUploadedNvaArchive("shared.nva")).rejects.toThrow(
			"nva_clip_unplayable:clips/idle.webm",
		);
		vi.restoreAllMocks();

		// Pre-aborted signal rejects with AbortError without succeeding
		const ac = new AbortController();
		ac.abort();
		await expect(
			loadWebUploadedNvaArchive("shared.nva", { signal: ac.signal }),
		).rejects.toMatchObject({ name: "AbortError" });
	});

	it("rejects corrupted VP9 sync codes on middle keyframes, corrupted VP9 alpha BlockAdditions, and mid-GOP seek failures", async () => {
		const buildAlphaWebm = (options: {
			alphaFrames: Uint8Array[];
			corruptColorIdx?: number;
			stepMs?: number;
		}): Uint8Array => {
			const stepMs = options.stepMs ?? 42;
			const frameCount = options.alphaFrames.length;
			const ebmlHeader = ebmlEl([0x1a, 0x45, 0xdf, 0xa3], ebmlEl([0x42, 0x82], strToU8("webm")));
			const info = ebmlEl(
				[0x15, 0x49, 0xa9, 0x66],
				concatBytes(
					ebmlEl([0x2a, 0xd7, 0xb1], uintBytes(1_000_000, 3)),
					ebmlEl([0x44, 0x89], float32Bytes(frameCount * stepMs)),
				),
			);
			const video = ebmlEl(
				[0xe0],
				concatBytes(
					ebmlEl([0xb0], uintBytes(720, 2)),
					ebmlEl([0xba], uintBytes(960, 2)),
					ebmlEl([0x53, 0xc0], uintBytes(1, 1)),
				),
			);
			const trackEntry = ebmlEl(
				[0xae],
				concatBytes(
					ebmlEl([0xd7], uintBytes(1, 1)),
					ebmlEl([0x83], uintBytes(1, 1)),
					ebmlEl([0x86], strToU8("V_VP9")),
					video,
				),
			);
			const tracks = ebmlEl([0x16, 0x54, 0xae, 0x6b], trackEntry);
			const groups = options.alphaFrames.map((alphaPayload, idx) => {
				const relTs = idx * stepMs;
				const color = makeVp9Keyframe(720, 960);
				if (options.corruptColorIdx === idx) color[1] = 0x00; // break 0x49 sync byte
				const blk = ebmlEl(
					[0xa1],
					concatBytes(new Uint8Array([0x81, (relTs >> 8) & 0xff, relTs & 0xff, 0x00]), color),
				);
				const blockMore = ebmlEl(
					[0xa6],
					concatBytes(
						ebmlEl([0xee], uintBytes(1, 1)),
						ebmlEl([0xa5], alphaPayload),
					),
				);
				const blockAdditions = ebmlEl([0x75, 0xa1], blockMore);
				return ebmlEl([0xa0], concatBytes(blk, blockAdditions));
			});
			const cluster = ebmlEl(
				[0x1f, 0x43, 0xb6, 0x75],
				concatBytes(ebmlEl([0xe7], uintBytes(0, 1)), ...groups),
			);
			return concatBytes(ebmlHeader, ebmlEl([0x18, 0x53, 0x80, 0x67], concatBytes(info, tracks, cluster)));
		};

		// 1. Middle keyframe sync-code corruption (valid marker 0x82, broken 0x49 -> 0x00)
		const badMidMarker = buildAlphaWebm({
			alphaFrames: [makeVp9Keyframe(720, 960), makeVp9Keyframe(720, 960), makeVp9Keyframe(720, 960)],
			corruptColorIdx: 1,
		});
		const badMidMarkerArchive = parseWebNvaZipBytes(
			buildArchiveWithClip({
				clipBytes: badMidMarker,
				sha256: sha256(badMidMarker),
				frames: 3,
				duration_s: 0.126,
			}),
			"opfs://naia-adk/naia-settings/nva-files/midmarker.nva",
		);
		vi.stubGlobal("VideoDecoder", undefined);
		await expect(validateWebNvaArchiveIntegrity(badMidMarkerArchive)).rejects.toThrow(
			"nva_clip_unplayable:clips/idle.webm",
		);

		// 2. Corrupt VP9 alpha BlockAdditional marker on a middle frame (with matching SHA-256)
		const badAlphaPayload = makeVp9Keyframe(720, 960);
		badAlphaPayload[0] = 0x00;
		const badAlphaWebm = buildAlphaWebm({
			alphaFrames: [makeVp9Keyframe(720, 960), badAlphaPayload, makeVp9Keyframe(720, 960)],
		});
		const badAlphaArchive = parseWebNvaZipBytes(
			buildArchiveWithClip({
				clipBytes: badAlphaWebm,
				sha256: sha256(badAlphaWebm),
				frames: 3,
				duration_s: 0.126,
			}),
			"opfs://naia-adk/naia-settings/nva-files/bad-alpha.nva",
		);
		await expect(validateWebNvaArchiveIntegrity(badAlphaArchive)).rejects.toThrow(
			"nva_clip_unplayable:clips/idle.webm",
		);

		// 3. Valid alpha VP9 headers with WebCodecs decoding both color and alpha streams
		const validAlphaWebm = buildAlphaWebm({
			alphaFrames: [makeVp9Keyframe(720, 960), makeVp9Keyframe(720, 960), makeVp9Keyframe(720, 960)],
		});
		const validAlphaArchive = parseWebNvaZipBytes(
			buildArchiveWithClip({
				clipBytes: validAlphaWebm,
				sha256: sha256(validAlphaWebm),
				frames: 3,
				duration_s: 0.126,
			}),
			"opfs://naia-adk/naia-settings/nva-files/valid-alpha.nva",
		);
		let decoderInstances = 0;
		let failSecondDecoder = false;
		class AlphaFakeChunk {
			constructor(public init: EncodedVideoChunkInit) {}
		}
		class AlphaFakeVideoDecoder {
			static isConfigSupported = vi.fn(async (cfg: VideoDecoderConfig) => ({
				supported: true,
				config: cfg,
			}));
			state: CodecState = "unconfigured";
			decodeQueueSize = 0;
			private out: VideoFrameOutputCallback;
			private err: WebCodecsErrorCallback;
			private instanceNum: number;
			private count = 0;
			constructor(init: VideoDecoderInit) {
				decoderInstances += 1;
				this.instanceNum = decoderInstances;
				this.out = init.output;
				this.err = init.error;
			}
			configure() {
				this.state = "configured";
			}
			decode() {
				this.count += 1;
				if (failSecondDecoder && this.instanceNum === 2 && this.count === 2) {
					this.err(new DOMException("corrupt alpha entropy", "EncodingError"));
					return;
				}
				this.out({
					displayWidth: 720,
					displayHeight: 960,
					close: () => {},
				} as unknown as VideoFrame);
			}
			async flush() {}
			close() {
				this.state = "closed";
			}
		}
		vi.stubGlobal("EncodedVideoChunk", AlphaFakeChunk);
		vi.stubGlobal("VideoDecoder", AlphaFakeVideoDecoder);
		await expect(validateWebNvaArchiveIntegrity(validAlphaArchive)).resolves.toBeUndefined();
		expect(decoderInstances).toBe(2);

		decoderInstances = 0;
		failSecondDecoder = true;
		await expect(validateWebNvaArchiveIntegrity(validAlphaArchive)).rejects.toThrow(
			"nva_clip_unplayable:clips/idle.webm",
		);
		expect(decoderInstances).toBe(2);

		// 4. WebCodecs disabled: multi-GOP <video> probe seeks each GOP sequentially and rejects on middle GOP error
		vi.stubGlobal("VideoDecoder", undefined);
		const multiGopWebm = buildSyntheticWebm({
			trackWidth: 720,
			trackHeight: 960,
			frameSizes: Array.from({ length: 4 }, () => [720, 960]),
			frameStepMs: 1000,
			headerDurationMs: 4000,
		});
		const multiGopArchive = parseWebNvaZipBytes(
			buildArchiveWithClip({
				clipBytes: multiGopWebm,
				sha256: sha256(multiGopWebm),
				frames: 4,
				duration_s: 4.0,
			}),
			"opfs://naia-adk/naia-settings/nva-files/multi-gop.nva",
		);
		const seekTargets: number[] = [];
		const origUrl = URL;
		vi.stubGlobal(
			"URL",
			class extends origUrl {
				static override createObjectURL = vi.fn(() => "blob:nva-gop-test");
				static override revokeObjectURL = vi.fn();
			},
		);
		vi.spyOn(HTMLMediaElement.prototype, "canPlayType").mockReturnValue("probably");
		const origCurrentTime = Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, "currentTime");
		let currentTimeVal = 0;
		let failAtSeek = false;
		Object.defineProperty(HTMLMediaElement.prototype, "currentTime", {
			configurable: true,
			get: () => currentTimeVal,
			set(val: number) {
				currentTimeVal = val;
				seekTargets.push(val);
				queueMicrotask(() => {
					if (failAtSeek && seekTargets.length === 2) {
						this.dispatchEvent(new Event("error"));
					} else {
						this.dispatchEvent(new Event("seeked"));
					}
				});
			},
		});
		vi.spyOn(HTMLMediaElement.prototype, "src", "set").mockImplementation(function (this: HTMLMediaElement) {
			Object.defineProperty(this, "duration", { configurable: true, value: 4.0 });
			Object.defineProperty(this, "readyState", { configurable: true, value: 4 });
			Object.defineProperty(this, "videoWidth", { configurable: true, value: 720 });
			Object.defineProperty(this, "videoHeight", { configurable: true, value: 960 });
			currentTimeVal = 0;
			queueMicrotask(() => this.dispatchEvent(new Event("loadeddata")));
		});
		try {
			await expect(preflightWebNvaArchive(multiGopArchive)).resolves.toBeUndefined();
			expect(seekTargets.length).toBeGreaterThanOrEqual(3);

			seekTargets.length = 0;
			failAtSeek = true;
			await expect(preflightWebNvaArchive(multiGopArchive)).rejects.toThrow(
				"nva_clip_unplayable:clips/idle.webm",
			);
			expect(seekTargets.length).toBe(2);
		} finally {
			if (origCurrentTime) {
				Object.defineProperty(HTMLMediaElement.prototype, "currentTime", origCurrentTime);
			}
		}
	});

	it("probes actual GOP timestamps when video.duration is Infinity or truncated, handles final-frame edge and abort, and fails closed when unreachable", async () => {
		const buildNoDurationWebm = (frameCount: number, stepMs: number): Uint8Array => {
			const ebmlHeader = ebmlEl([0x1a, 0x45, 0xdf, 0xa3], ebmlEl([0x42, 0x82], strToU8("webm")));
			const info = ebmlEl(
				[0x15, 0x49, 0xa9, 0x66],
				ebmlEl([0x2a, 0xd7, 0xb1], uintBytes(1_000_000, 3)),
			);
			const video = ebmlEl(
				[0xe0],
				concatBytes(ebmlEl([0xb0], uintBytes(720, 2)), ebmlEl([0xba], uintBytes(960, 2))),
			);
			const trackEntry = ebmlEl(
				[0xae],
				concatBytes(
					ebmlEl([0xd7], uintBytes(1, 1)),
					ebmlEl([0x83], uintBytes(1, 1)),
					ebmlEl([0x86], strToU8("V_VP9")),
					video,
				),
			);
			const tracks = ebmlEl([0x16, 0x54, 0xae, 0x6b], trackEntry);
			const blocks = Array.from({ length: frameCount }, (_, idx) => {
				const relTs = idx * stepMs;
				const header = new Uint8Array([0x81, (relTs >> 8) & 0xff, relTs & 0xff, 0x80]);
				return ebmlEl([0xa3], concatBytes(header, makeVp9Keyframe(720, 960)));
			});
			const cluster = ebmlEl(
				[0x1f, 0x43, 0xb6, 0x75],
				concatBytes(ebmlEl([0xe7], uintBytes(0, 1)), ...blocks),
			);
			return concatBytes(ebmlHeader, ebmlEl([0x18, 0x53, 0x80, 0x67], concatBytes(info, tracks, cluster)));
		};

		vi.stubGlobal("VideoDecoder", undefined);
		const origUrl = URL;
		vi.stubGlobal(
			"URL",
			class extends origUrl {
				static override createObjectURL = vi.fn(() => "blob:nva-duration-test");
				static override revokeObjectURL = vi.fn();
			},
		);
		vi.spyOn(HTMLMediaElement.prototype, "canPlayType").mockReturnValue("probably");
		const origCurrentTime = Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, "currentTime");
		const origSrc = Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, "src");

		let currentTimeVal = 0;
		let durationVal = Infinity;
		let requestedTargets: number[] = [];
		let onSeekBehavior: (el: HTMLMediaElement, target: number) => "seeked" | "error" | "manual" = () => "seeked";

		Object.defineProperty(HTMLMediaElement.prototype, "currentTime", {
			configurable: true,
			get: () => currentTimeVal,
			set(val: number) {
				requestedTargets.push(val);
				const outcome = onSeekBehavior(this, val);
				if (outcome === "manual") return;
				if (outcome === "seeked") {
					currentTimeVal = val;
				}
				queueMicrotask(() => {
					this.dispatchEvent(new Event(outcome === "error" ? "error" : "seeked"));
				});
			},
		});
		Object.defineProperty(HTMLMediaElement.prototype, "src", {
			configurable: true,
			get: () => "",
			set() {
				Object.defineProperty(this, "duration", { configurable: true, get: () => durationVal });
				Object.defineProperty(this, "readyState", { configurable: true, value: 4 });
				Object.defineProperty(this, "videoWidth", { configurable: true, value: 720 });
				Object.defineProperty(this, "videoHeight", { configurable: true, value: 960 });
				currentTimeVal = 0;
				queueMicrotask(() => this.dispatchEvent(new Event("loadeddata")));
			},
		});

		try {
			// 1. Missing Duration (Infinity): still seeks every GOP target and catches mid-GOP error
			const noDurWebm = buildNoDurationWebm(4, 1000);
			const noDurArchive = parseWebNvaZipBytes(
				buildArchiveWithClip({ clipBytes: noDurWebm, sha256: sha256(noDurWebm), frames: 4, duration_s: 4.0 }),
				"opfs://naia-adk/naia-settings/nva-files/nodur.nva",
			);
			durationVal = Infinity;
			requestedTargets = [];
			onSeekBehavior = () => "seeked";
			await expect(preflightWebNvaArchive(noDurArchive)).resolves.toBeUndefined();
			expect(requestedTargets.length).toBe(3);
			expect(requestedTargets[0]).toBeCloseTo(0.999, 2);
			expect(requestedTargets[1]).toBeCloseTo(1.999, 2);
			expect(requestedTargets[2]).toBeCloseTo(3.0005, 2);

			requestedTargets = [];
			onSeekBehavior = (_el, target) => (target >= 1.9 ? "error" : "seeked");
			await expect(preflightWebNvaArchive(noDurArchive)).rejects.toThrow("nva_clip_unplayable:clips/idle.webm");
			expect(requestedTargets.length).toBe(2);

			// 2. Truncated Duration (1.5s on a 4s clip without manifest duration_s):
			//    never clamps targets; progressively retries while duration expands
			const shortWebm = buildSyntheticWebm({
				trackWidth: 720,
				trackHeight: 960,
				frameSizes: Array.from({ length: 4 }, () => [720, 960]),
				frameStepMs: 1000,
				headerDurationMs: 1500,
			});
			const shortArchive = parseWebNvaZipBytes(
				buildArchiveWithClip({ clipBytes: shortWebm, sha256: sha256(shortWebm), frames: 4 }),
				"opfs://naia-adk/naia-settings/nva-files/short.nva",
			);
			durationVal = 1.5;
			requestedTargets = [];
			onSeekBehavior = (el, target) => {
				if (target > durationVal) {
					const clamped = durationVal;
					durationVal = Math.min(4.0, durationVal + 0.8);
					currentTimeVal = clamped;
					queueMicrotask(() => el.dispatchEvent(new Event("seeked")));
					return "manual";
				}
				return "seeked";
			};
			await expect(preflightWebNvaArchive(shortArchive)).resolves.toBeUndefined();
			expect(requestedTargets.some((t) => t > 2.9)).toBe(true);
			expect(durationVal).toBeGreaterThanOrEqual(3.0);

			// 3. Unreachable target (clamped at 1.5s with no forward progress): fails closed
			durationVal = 1.5;
			requestedTargets = [];
			onSeekBehavior = (el, target) => {
				currentTimeVal = Math.min(target, 1.5);
				queueMicrotask(() => el.dispatchEvent(new Event("seeked")));
				return "manual";
			};
			await expect(preflightWebNvaArchive(shortArchive)).rejects.toThrow("nva_clip_unplayable:clips/idle.webm");

			// 4. Final-frame edge: 2-frame clip at 24fps (t = 0, 0.042s) must probe frame 1
			const twoFrameWebm = buildNoDurationWebm(2, 42);
			const twoFrameArchive = parseWebNvaZipBytes(
				buildArchiveWithClip({ clipBytes: twoFrameWebm, sha256: sha256(twoFrameWebm), frames: 2 }),
				"opfs://naia-adk/naia-settings/nva-files/two-frame.nva",
			);
			durationVal = Infinity;
			requestedTargets = [];
			onSeekBehavior = () => "error";
			await expect(preflightWebNvaArchive(twoFrameArchive)).rejects.toThrow("nva_clip_unplayable:clips/idle.webm");
			expect(requestedTargets.length).toBe(1);
			expect(requestedTargets[0]).toBeCloseTo(0.0425, 3);

			// 5. AbortSignal cancellation during progressive re-seek rejects with AbortError
			const ac = new AbortController();
			durationVal = 1.5;
			requestedTargets = [];
			onSeekBehavior = (el, target) => {
				if (target > durationVal) {
					currentTimeVal = durationVal;
					durationVal = Math.min(4.0, durationVal + 0.5);
					ac.abort();
					queueMicrotask(() => el.dispatchEvent(new Event("seeked")));
					return "manual";
				}
				return "seeked";
			};
			await expect(preflightWebNvaArchive(shortArchive, { signal: ac.signal })).rejects.toMatchObject({
				name: "AbortError",
			});

			// 6. Non-finite duration with no GOP seek targets (unknown frame count MP4): fails closed
			const mp4Bytes = new Uint8Array(16);
			mp4Bytes.set(strToU8("ftypisom"), 4);
			const mp4Manifest = {
				nva_version: "0.2",
				canvas: { width: 720, height: 960, fps: 24 },
				animations: {
					idle: { clip: "clips/idle.mp4", loop: true, can_talk: false },
				},
			};
			const mp4Archive = parseWebNvaZipBytes(
				zipSync({
					"manifest.json": strToU8(JSON.stringify(mp4Manifest)),
					"clips/idle.mp4": mp4Bytes,
				}),
				"opfs://naia-adk/naia-settings/nva-files/nodur-mp4.nva",
			);
			durationVal = Infinity;
			await expect(preflightWebNvaArchive(mp4Archive)).rejects.toThrow("nva_clip_unplayable:clips/idle.mp4");
		} finally {
			if (origCurrentTime) {
				Object.defineProperty(HTMLMediaElement.prototype, "currentTime", origCurrentTime);
			}
			if (origSrc) {
				Object.defineProperty(HTMLMediaElement.prototype, "src", origSrc);
			}
			vi.restoreAllMocks();
		}
	});

	it("fails closed when GOP fallback exceeds MAX_WEB_NVA_GOP_PROBES or cannot represent targets, and never trusts manifest.frames for single-frame shortcuts", async () => {
		const buildKeyframedWebm = (timestampsMs: number[], opts?: { superframe?: boolean }): Uint8Array => {
			const ebmlHeader = ebmlEl([0x1a, 0x45, 0xdf, 0xa3], ebmlEl([0x42, 0x82], strToU8("webm")));
			const info = ebmlEl(
				[0x15, 0x49, 0xa9, 0x66],
				ebmlEl([0x2a, 0xd7, 0xb1], uintBytes(1_000_000, 3)),
			);
			const video = ebmlEl(
				[0xe0],
				concatBytes(ebmlEl([0xb0], uintBytes(720, 2)), ebmlEl([0xba], uintBytes(960, 2))),
			);
			const trackEntry = ebmlEl(
				[0xae],
				concatBytes(
					ebmlEl([0xd7], uintBytes(1, 1)),
					ebmlEl([0x83], uintBytes(1, 1)),
					ebmlEl([0x86], strToU8("V_VP9")),
					video,
				),
			);
			const tracks = ebmlEl([0x16, 0x54, 0xae, 0x6b], trackEntry);
			const clusters = timestampsMs.map((tsMs) => {
				const frame = opts?.superframe
					? concatBytes(makeVp9Keyframe(720, 960), new Uint8Array([0xd8]))
					: makeVp9Keyframe(720, 960);
				const header = new Uint8Array([0x81, 0x00, 0x00, 0x80]);
				return ebmlEl(
					[0x1f, 0x43, 0xb6, 0x75],
					concatBytes(ebmlEl([0xe7], uintBytes(tsMs, 4)), ebmlEl([0xa3], concatBytes(header, frame))),
				);
			});
			return concatBytes(ebmlHeader, ebmlEl([0x18, 0x53, 0x80, 0x67], concatBytes(info, tracks, ...clusters)));
		};

		vi.stubGlobal("VideoDecoder", undefined);
		const origUrl = URL;
		vi.stubGlobal(
			"URL",
			class extends origUrl {
				static override createObjectURL = vi.fn(() => "blob:nva-coverage-test");
				static override revokeObjectURL = vi.fn();
			},
		);
		vi.spyOn(HTMLMediaElement.prototype, "canPlayType").mockReturnValue("probably");
		const origCurrentTime = Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, "currentTime");
		const origSrc = Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, "src");

		let currentTimeVal = 0;
		let durationVal = Infinity;
		let requestedTargets: number[] = [];
		let onSeekBehavior: (el: HTMLMediaElement, target: number) => "seeked" | "error" = () => "seeked";
		let loadedCount = 0;

		Object.defineProperty(HTMLMediaElement.prototype, "currentTime", {
			configurable: true,
			get: () => currentTimeVal,
			set(val: number) {
				requestedTargets.push(val);
				const outcome = onSeekBehavior(this, val);
				if (outcome === "seeked") currentTimeVal = val;
				queueMicrotask(() => {
					this.dispatchEvent(new Event(outcome === "error" ? "error" : "seeked"));
				});
			},
		});
		Object.defineProperty(HTMLMediaElement.prototype, "src", {
			configurable: true,
			get: () => "",
			set() {
				loadedCount += 1;
				Object.defineProperty(this, "duration", { configurable: true, get: () => durationVal });
				Object.defineProperty(this, "readyState", { configurable: true, value: 4 });
				Object.defineProperty(this, "videoWidth", { configurable: true, value: 720 });
				Object.defineProperty(this, "videoHeight", { configurable: true, value: 960 });
				currentTimeVal = 0;
				queueMicrotask(() => this.dispatchEvent(new Event("loadeddata")));
			},
		});

		try {
			// 1. Exactly MAX_WEB_NVA_GOP_PROBES targets (frame 0 decoded at loadeddata + 256 seek targets):
			//    validates every single target without skipping
			const exactTs = Array.from({ length: MAX_WEB_NVA_GOP_PROBES + 1 }, (_, i) => i * 50);
			const exactWebm = buildKeyframedWebm(exactTs);
			const exactArchive = parseWebNvaZipBytes(
				buildArchiveWithClip({ clipBytes: exactWebm, sha256: sha256(exactWebm), frames: exactTs.length }),
				"opfs://naia-adk/naia-settings/nva-files/exact-gop.nva",
			);
			durationVal = Infinity;
			requestedTargets = [];
			onSeekBehavior = () => "seeked";
			await expect(preflightWebNvaArchive(exactArchive)).resolves.toBeUndefined();
			expect(requestedTargets.length).toBe(MAX_WEB_NVA_GOP_PROBES);

			// 2. MAX_WEB_NVA_GOP_PROBES + 1 targets: without sequential playback,
			//    fails closed without skipping GOPs or issuing partial seeks.
			const overTs = Array.from({ length: MAX_WEB_NVA_GOP_PROBES + 2 }, (_, i) => i * 50);
			const overWebm = buildKeyframedWebm(overTs);
			const overArchive = parseWebNvaZipBytes(
				buildArchiveWithClip({ clipBytes: overWebm, sha256: sha256(overWebm), frames: overTs.length }),
				"opfs://naia-adk/naia-settings/nva-files/over-gop.nva",
			);
			loadedCount = 0;
			requestedTargets = [];
			await expect(preflightWebNvaArchive(overArchive)).rejects.toThrow("nva_clip_unplayable:clips/idle.webm");
			expect(loadedCount).toBe(1);
			expect(requestedTargets.length).toBe(0);

			// 3. Pre-aborted signal on >256-GOP clip still rejects with AbortError
			const ac = new AbortController();
			ac.abort();
			await expect(preflightWebNvaArchive(overArchive, { signal: ac.signal })).rejects.toMatchObject({
				name: "AbortError",
			});

			// 4. WebCodecs whole-stream decode still accepts >256-GOP clips when every packet decodes
			class FakeVideoDecoder {
				static isConfigSupported = vi.fn(async () => ({ supported: true }));
				state: CodecState = "configured";
				decodeQueueSize = 0;
				private readonly onOutput: (frame: VideoFrame) => void;
				constructor(init: { output: (frame: VideoFrame) => void }) {
					this.onOutput = init.output;
				}
				configure() {}
				decode() {
					this.onOutput({
						displayWidth: 720,
						displayHeight: 960,
						close: vi.fn(),
					} as unknown as VideoFrame);
				}
				async flush() {}
				close() {
					this.state = "closed";
				}
			}
			class FakeEncodedVideoChunk {
				constructor(public init: EncodedVideoChunkInit) {}
			}
			vi.stubGlobal("VideoDecoder", FakeVideoDecoder);
			vi.stubGlobal("EncodedVideoChunk", FakeEncodedVideoChunk);
			loadedCount = 0;
			await expect(preflightWebNvaArchive(overArchive)).resolves.toBeUndefined();
			expect(loadedCount).toBe(1);
			vi.stubGlobal("VideoDecoder", undefined);
			vi.stubGlobal("EncodedVideoChunk", undefined);

			// 5. Unrepresentable target (2 frames at 0ms and 3ms): fails closed in fallback mode
			const subFloorWebm = buildKeyframedWebm([0, 3]);
			const subFloorArchive = parseWebNvaZipBytes(
				buildArchiveWithClip({ clipBytes: subFloorWebm, sha256: sha256(subFloorWebm), frames: 2 }),
				"opfs://naia-adk/naia-settings/nva-files/subfloor.nva",
			);
			await expect(preflightWebNvaArchive(subFloorArchive)).rejects.toThrow("nva_clip_unplayable:clips/idle.webm");

			// 6. Duplicate keyframe timestamps: fails closed in fallback mode
			const dupTsWebm = buildKeyframedWebm([100, 100]);
			const dupTsArchive = parseWebNvaZipBytes(
				buildArchiveWithClip({ clipBytes: dupTsWebm, sha256: sha256(dupTsWebm), frames: 2 }),
				"opfs://naia-adk/naia-settings/nva-files/dup-ts.nva",
			);
			await expect(preflightWebNvaArchive(dupTsArchive)).rejects.toThrow("nva_clip_unplayable:clips/idle.webm");

			// 7. MP4 with forged manifest.frames=1 MUST NOT take the single-frame shortcut
			const mp4Bytes = new Uint8Array(16);
			mp4Bytes.set(strToU8("ftypisom"), 4);
			const mp4ForgedManifest = {
				nva_version: "0.2",
				canvas: { width: 720, height: 960, fps: 24 },
				animations: {
					idle: { clip: "clips/idle.mp4", loop: true, can_talk: false, frames: 1 },
				},
			};
			const mp4ForgedArchive = parseWebNvaZipBytes(
				zipSync({
					"manifest.json": strToU8(JSON.stringify(mp4ForgedManifest)),
					"clips/idle.mp4": mp4Bytes,
				}),
				"opfs://naia-adk/naia-settings/nva-files/mp4-forged-1.nva",
			);
			// Finite duration without sequential playback: never trusts a tail-only MP4 seek
			durationVal = 4.0;
			requestedTargets = [];
			onSeekBehavior = () => "error";
			await expect(preflightWebNvaArchive(mp4ForgedArchive)).rejects.toThrow("nva_clip_unplayable:clips/idle.mp4");
			expect(requestedTargets.length).toBe(0);
			// Non-finite duration: fails closed despite manifest.frames=1
			durationVal = Infinity;
			requestedTargets = [];
			await expect(preflightWebNvaArchive(mp4ForgedArchive)).rejects.toThrow("nva_clip_unplayable:clips/idle.mp4");
			expect(requestedTargets.length).toBe(0);

			// 8. Single-block VP9 superframe WebM with manifest.frames=1 and Infinity duration fails closed
			const sfWebm = buildKeyframedWebm([0], { superframe: true });
			const sfArchive = parseWebNvaZipBytes(
				buildArchiveWithClip({ clipBytes: sfWebm, sha256: sha256(sfWebm), frames: 1 }),
				"opfs://naia-adk/naia-settings/nva-files/single-superframe.nva",
			);
			durationVal = Infinity;
			await expect(preflightWebNvaArchive(sfArchive)).rejects.toThrow("nva_clip_unplayable:clips/idle.webm");

			// 9. Genuine unlaced, non-superframe single-frame WebM with Infinity duration still passes
			const singleWebm = buildKeyframedWebm([0]);
			const singleArchive = parseWebNvaZipBytes(
				buildArchiveWithClip({ clipBytes: singleWebm, sha256: sha256(singleWebm), frames: 1 }),
				"opfs://naia-adk/naia-settings/nva-files/single-ok.nva",
			);
			durationVal = Infinity;
			await expect(preflightWebNvaArchive(singleArchive)).resolves.toBeUndefined();
		} finally {
			if (origCurrentTime) {
				Object.defineProperty(HTMLMediaElement.prototype, "currentTime", origCurrentTime);
			}
			if (origSrc) {
				Object.defineProperty(HTMLMediaElement.prototype, "src", origSrc);
			}
			vi.restoreAllMocks();
		}
	});

	it("validates full streams via sequential playback and never skips close GOP targets on fallback", async () => {
		const buildKeyframedWebm = (timestampsMs: number[]): Uint8Array => {
			const ebmlHeader = ebmlEl([0x1a, 0x45, 0xdf, 0xa3], ebmlEl([0x42, 0x82], strToU8("webm")));
			const info = ebmlEl(
				[0x15, 0x49, 0xa9, 0x66],
				ebmlEl([0x2a, 0xd7, 0xb1], uintBytes(1_000_000, 3)),
			);
			const video = ebmlEl(
				[0xe0],
				concatBytes(ebmlEl([0xb0], uintBytes(720, 2)), ebmlEl([0xba], uintBytes(960, 2))),
			);
			const trackEntry = ebmlEl(
				[0xae],
				concatBytes(
					ebmlEl([0xd7], uintBytes(1, 1)),
					ebmlEl([0x83], uintBytes(1, 1)),
					ebmlEl([0x86], strToU8("V_VP9")),
					video,
				),
			);
			const tracks = ebmlEl([0x16, 0x54, 0xae, 0x6b], trackEntry);
			const clusters = timestampsMs.map((tsMs) => {
				const header = new Uint8Array([0x81, 0x00, 0x00, 0x80]);
				return ebmlEl(
					[0x1f, 0x43, 0xb6, 0x75],
					concatBytes(
						ebmlEl([0xe7], uintBytes(tsMs, 4)),
						ebmlEl([0xa3], concatBytes(header, makeVp9Keyframe(720, 960))),
					),
				);
			});
			return concatBytes(ebmlHeader, ebmlEl([0x18, 0x53, 0x80, 0x67], concatBytes(info, tracks, ...clusters)));
		};

		vi.stubGlobal("VideoDecoder", undefined);
		const origUrl = URL;
		vi.stubGlobal(
			"URL",
			class extends origUrl {
				static override createObjectURL = vi.fn(() => "blob:nva-seq-test");
				static override revokeObjectURL = vi.fn();
			},
		);
		vi.spyOn(HTMLMediaElement.prototype, "canPlayType").mockReturnValue("probably");
		const origCurrentTime = Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, "currentTime");
		const origSrc = Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, "src");
		const origPlay = Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, "play");
		const origPause = Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, "pause");
		const origLoad = Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, "load");

		let currentTimeVal = 0;
		let durationVal = 4.0;
		let totalFramesVal = 96;
		let requestedTargets: number[] = [];
		let onPlay: (el: HTMLMediaElement) => Promise<void> = async () => {};
		let onSeek: (el: HTMLMediaElement, target: number) => void = (el, target) => {
			currentTimeVal = target;
			queueMicrotask(() => el.dispatchEvent(new Event("seeked")));
		};
		let pauseCalls = 0;
		let lastPlaybackRate = 1;
		let lastMuted = false;

		Object.defineProperty(HTMLMediaElement.prototype, "currentTime", {
			configurable: true,
			get: () => currentTimeVal,
			set(val: number) {
				requestedTargets.push(val);
				onSeek(this, val);
			},
		});
		Object.defineProperty(HTMLMediaElement.prototype, "play", {
			configurable: true,
			value(this: HTMLMediaElement) {
				lastPlaybackRate = this.playbackRate;
				lastMuted = this.muted;
				return onPlay(this);
			},
		});
		Object.defineProperty(HTMLMediaElement.prototype, "pause", {
			configurable: true,
			value() {
				pauseCalls += 1;
			},
		});
		Object.defineProperty(HTMLMediaElement.prototype, "load", {
			configurable: true,
			value() {},
		});
		Object.defineProperty(HTMLMediaElement.prototype, "src", {
			configurable: true,
			get: () => "",
			set() {
				Object.defineProperty(this, "duration", { configurable: true, get: () => durationVal });
				Object.defineProperty(this, "readyState", { configurable: true, value: 4 });
				Object.defineProperty(this, "videoWidth", { configurable: true, value: 720 });
				Object.defineProperty(this, "videoHeight", { configurable: true, value: 960 });
				Object.defineProperty(this, "getVideoPlaybackQuality", {
					configurable: true,
					value: () => ({ totalVideoFrames: totalFramesVal }),
				});
				currentTimeVal = 0;
				queueMicrotask(() => this.dispatchEvent(new Event("loadeddata")));
			},
		});

		try {
			// 1. Sequential playback validates MP4 even when manifest.canvas.fps=0.25 and frames=1
			const mp4Bytes = new Uint8Array(16);
			mp4Bytes.set(strToU8("ftypisom"), 4);
			const mp4LowFpsArchive = parseWebNvaZipBytes(
				zipSync({
					"manifest.json": strToU8(
						JSON.stringify({
							nva_version: "0.2",
							canvas: { width: 720, height: 960, fps: 0.25 },
							animations: {
								idle: { clip: "clips/idle.mp4", loop: true, can_talk: false, frames: 1, duration_s: 4.0 },
							},
						}),
					),
					"clips/idle.mp4": mp4Bytes,
				}),
				"opfs://naia-adk/naia-settings/nva-files/mp4-lowfps.nva",
			);
			durationVal = 4.0;
			totalFramesVal = 96;
			onPlay = async (el) => {
				queueMicrotask(() => {
					currentTimeVal = 4.0;
					el.dispatchEvent(new Event("ended"));
				});
			};
			await expect(preflightWebNvaArchive(mp4LowFpsArchive)).resolves.toBeUndefined();
			expect(lastMuted).toBe(true);
			expect(lastPlaybackRate).toBe(16);

			// 2. Mid-clip decode error during sequential playback rejects low-fps MP4
			onPlay = async (el) => {
				queueMicrotask(() => {
					currentTimeVal = 2.0;
					el.dispatchEvent(new Event("error"));
				});
			};
			await expect(preflightWebNvaArchive(mp4LowFpsArchive)).rejects.toThrow(
				"nva_clip_unplayable:clips/idle.mp4",
			);

			// 3. Premature ended or zero decoded frames fails closed
			totalFramesVal = 96;
			onPlay = async (el) => {
				queueMicrotask(() => {
					currentTimeVal = 1.5;
					el.dispatchEvent(new Event("ended"));
				});
			};
			await expect(preflightWebNvaArchive(mp4LowFpsArchive)).rejects.toThrow(
				"nva_clip_unplayable:clips/idle.mp4",
			);
			totalFramesVal = 0;
			onPlay = async (el) => {
				queueMicrotask(() => {
					currentTimeVal = 4.0;
					el.dispatchEvent(new Event("ended"));
				});
			};
			await expect(preflightWebNvaArchive(mp4LowFpsArchive)).rejects.toThrow(
				"nva_clip_unplayable:clips/idle.mp4",
			);

			// 4. Truncated header duration expanding to real duration by ended passes;
			//    truly short actual duration fails with nva_clip_duration_mismatch
			totalFramesVal = 96;
			durationVal = 1.5;
			onPlay = async (el) => {
				queueMicrotask(() => {
					durationVal = 4.0;
					currentTimeVal = 4.0;
					el.dispatchEvent(new Event("ended"));
				});
			};
			await expect(preflightWebNvaArchive(mp4LowFpsArchive)).resolves.toBeUndefined();
			durationVal = 1.5;
			onPlay = async (el) => {
				queueMicrotask(() => {
					currentTimeVal = 1.5;
					el.dispatchEvent(new Event("ended"));
				});
			};
			await expect(preflightWebNvaArchive(mp4LowFpsArchive)).rejects.toThrow(
				"nva_clip_duration_mismatch:clips/idle.mp4",
			);

			// 5. AbortSignal cancels sequential playback immediately and pauses video
			const ac = new AbortController();
			durationVal = 4.0;
			pauseCalls = 0;
			onPlay = async () => {
				queueMicrotask(() => ac.abort());
			};
			await expect(
				preflightWebNvaArchive(mp4LowFpsArchive, { signal: ac.signal }),
			).rejects.toMatchObject({ name: "AbortError" });
			expect(pauseCalls).toBeGreaterThanOrEqual(1);

			// 5b. play() rejecting with AbortError when a short clip hits EOF before
			//     play() settles (caller did NOT abort) passes once ended verifies it
			durationVal = 4.0;
			totalFramesVal = 1;
			let endedFlag = false;
			const origEndedDesc = Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, "ended");
			Object.defineProperty(HTMLMediaElement.prototype, "ended", {
				configurable: true,
				get: () => endedFlag,
			});
			try {
				onPlay = async () => {
					endedFlag = true;
					currentTimeVal = 4.0;
					throw new DOMException(
						"The play() request was interrupted by end of playback.",
						"AbortError",
					);
				};
				await expect(preflightWebNvaArchive(mp4LowFpsArchive)).resolves.toBeUndefined();
			} finally {
				endedFlag = false;
				if (origEndedDesc) {
					Object.defineProperty(HTMLMediaElement.prototype, "ended", origEndedDesc);
				} else {
					delete (HTMLMediaElement.prototype as { ended?: boolean }).ended;
				}
			}

			// 6. Autoplay block (NotAllowedError) on MP4 fails closed without tail-only seek
			requestedTargets = [];
			onPlay = async () => {
				throw new DOMException("blocked", "NotAllowedError");
			};
			await expect(preflightWebNvaArchive(mp4LowFpsArchive)).rejects.toThrow(
				"nva_clip_unplayable:clips/idle.mp4",
			);
			expect(requestedTargets.length).toBe(0);

			// 7. Autoplay block on WebM with GOPs 14 ms apart (5.3335s and 5.3475s):
			//    exact GOP-seek fallback NEVER skips 5.3475s and catches corruption there
			const closeGopWebm = buildKeyframedWebm([0, 5333, 5347, 5361]);
			const closeGopArchive = parseWebNvaZipBytes(
				buildArchiveWithClip({ clipBytes: closeGopWebm, sha256: sha256(closeGopWebm), frames: 4 }),
				"opfs://naia-adk/naia-settings/nva-files/close-gop.nva",
			);
			durationVal = Infinity;
			requestedTargets = [];
			onPlay = async () => {
				throw new DOMException("blocked", "NotAllowedError");
			};
			onSeek = (el, target) => {
				currentTimeVal = target;
				queueMicrotask(() => {
					if (target >= 5.347) {
						el.dispatchEvent(new Event("error"));
					} else {
						el.dispatchEvent(new Event("seeked"));
					}
				});
			};
			await expect(preflightWebNvaArchive(closeGopArchive)).rejects.toThrow(
				"nva_clip_unplayable:clips/idle.webm",
			);
			expect(requestedTargets.some((t) => t >= 5.347 && t < 5.35)).toBe(true);

			// 7b. Exact GOP-seek fallback rejects if seek clamps 14 ms short of target
			requestedTargets = [];
			onSeek = (el, target) => {
				currentTimeVal = Math.min(target, 5.3335);
				queueMicrotask(() => el.dispatchEvent(new Event("seeked")));
			};
			await expect(preflightWebNvaArchive(closeGopArchive)).rejects.toThrow(
				"nva_clip_unplayable:clips/idle.webm",
			);

			// 8. Healthy >256-GOP WebM passes via sequential playback without speculative GOP cap
			const overTs = Array.from({ length: MAX_WEB_NVA_GOP_PROBES + 2 }, (_, i) => i * 50);
			const overWebm = buildKeyframedWebm(overTs);
			const overArchive = parseWebNvaZipBytes(
				buildArchiveWithClip({ clipBytes: overWebm, sha256: sha256(overWebm), frames: overTs.length }),
				"opfs://naia-adk/naia-settings/nva-files/over-gop-seq.nva",
			);
			durationVal = overTs[overTs.length - 1] / 1000;
			totalFramesVal = overTs.length;
			onPlay = async (el) => {
				queueMicrotask(() => {
					currentTimeVal = durationVal;
					el.dispatchEvent(new Event("ended"));
				});
			};
			await expect(preflightWebNvaArchive(overArchive)).resolves.toBeUndefined();

			// 9. Stalled sequential playback triggers bounded nva_clip_timeout
			vi.useFakeTimers();
			try {
				durationVal = 4.0;
				totalFramesVal = 96;
				onPlay = async () => {};
				const pending = preflightWebNvaArchive(mp4LowFpsArchive);
				const assertion = expect(pending).rejects.toThrow("nva_clip_timeout");
				await vi.advanceTimersByTimeAsync(9_000);
				await assertion;
			} finally {
				vi.useRealTimers();
			}
		} finally {
			if (origCurrentTime) {
				Object.defineProperty(HTMLMediaElement.prototype, "currentTime", origCurrentTime);
			}
			if (origSrc) {
				Object.defineProperty(HTMLMediaElement.prototype, "src", origSrc);
			}
			if (origPlay) {
				Object.defineProperty(HTMLMediaElement.prototype, "play", origPlay);
			}
			if (origPause) {
				Object.defineProperty(HTMLMediaElement.prototype, "pause", origPause);
			}
			if (origLoad) {
				Object.defineProperty(HTMLMediaElement.prototype, "load", origLoad);
			}
			vi.restoreAllMocks();
		}
	});

	it("accepts all built-in public 9:16 NVA bundles including legacy metadata-free manifests", async () => {
		const nvaRoot = resolve(__dirname, "../../../../public/nva");
		for (const bundle of readdirSync(nvaRoot).sort()) {
			const dir = join(nvaRoot, bundle);
			const manifestText = readFileSync(join(dir, "manifest.json"), "utf8");
			const manifest = JSON.parse(manifestText) as {
				animations?: Record<string, { clip?: string }>;
				stacked_alpha?: { clips?: Record<string, string> };
			};
			const entries: Record<string, Uint8Array> = {
				"manifest.json": strToU8(manifestText),
			};
			for (const anim of Object.values(manifest.animations ?? {})) {
				if (anim.clip) {
					entries[anim.clip] = new Uint8Array(readFileSync(join(dir, anim.clip)));
				}
			}
			for (const clipKey of Object.keys(manifest.stacked_alpha?.clips ?? {})) {
				if (!entries[clipKey]) {
					entries[clipKey] = new Uint8Array(readFileSync(join(dir, clipKey)));
				}
			}
			const archive = parseWebNvaZipBytes(
				zipSync(entries),
				`opfs://naia-adk/naia-settings/nva-files/${bundle}.nva`,
			);
			await expect(validateWebNvaArchiveIntegrity(archive), bundle).resolves.toBeUndefined();
		}
	});

	it("matches rendered clip priority for stacked_alpha MP4 alternates and rejects corrupt alternates", async () => {
		const validWebm = buildSyntheticWebm({
			trackWidth: 720,
			trackHeight: 1280,
			frameSizes: [[720, 1280]],
			frameStepMs: 42,
			headerDurationMs: 42,
		});
		const validMp4 = buildMinimalMp4Bytes("ok");
		const makeStackedArchive = (opts?: {
			stackedBytes?: Uint8Array;
			includeSpeechClip?: boolean;
			durationS?: number;
		}) => {
			const manifest = {
				nva_version: "0.2",
				canvas: { width: 720, height: 1280, fps: 24 },
				animations: {
					idle: {
						clip: "clips/idle.webm",
						loop: true,
						can_talk: false,
						sha256: sha256(validWebm),
						frames: 1,
						...(opts?.durationS !== undefined ? { duration_s: opts.durationS } : {}),
					},
				},
				...(opts?.includeSpeechClip
					? {
							speech_clips: {
								hello: {
									clip: "clips/speech.webm",
									locale: "ko-KR",
									text: "안녕",
								},
							},
						}
					: {}),
				stacked_alpha: {
					layout: "color-top-alpha-bottom",
					clips: {
						"clips/idle.webm": "clips/idle.stacked.mp4",
						...(opts?.includeSpeechClip
							? { "clips/speech.webm": "clips/speech.stacked.mp4" }
							: {}),
					},
				},
			};
			const entries: Record<string, Uint8Array> = {
				"manifest.json": strToU8(JSON.stringify(manifest)),
				"clips/idle.webm": validWebm,
				"clips/idle.stacked.mp4": opts?.stackedBytes ?? validMp4,
			};
			if (opts?.includeSpeechClip) {
				entries["clips/speech.webm"] = validWebm;
				entries["clips/speech.stacked.mp4"] = opts?.stackedBytes ?? validMp4;
			}
			return parseWebNvaZipBytes(
				zipSync(entries),
				"opfs://naia-adk/naia-settings/nva-files/stacked.nva",
			);
		};

		// 1. Corrupt non-ISOBMFF stacked alternate fails integrity validation when stacked alpha is enabled
		const badMagicArchive = makeStackedArchive({ stackedBytes: strToU8("not-mp4") });
		await expect(
			validateWebNvaArchiveIntegrity(badMagicArchive, { useStackedAlpha: true }),
		).rejects.toThrow("nva_clip_unplayable:clips/idle.stacked.mp4");
		// Default WebM-first mode (non-Apple UA) and explicit useStackedAlpha=false skip unused stacked alternate
		await expect(
			validateWebNvaArchiveIntegrity(badMagicArchive),
		).resolves.toBeUndefined();
		await expect(
			validateWebNvaArchiveIntegrity(badMagicArchive, { useStackedAlpha: false }),
		).resolves.toBeUndefined();

		const origUrl = URL;
		const origPlay = Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, "play");
		const origPause = Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, "pause");
		const origLoad = Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, "load");
		const blobMap = new Map<string, string>();
		let seq = 0;
		const probeOrder: string[] = [];
		let stackedHeight = 2560;
		let stackedDuration = 4.0;
		let stackedCurrentTime = 4.0;
		let stackedOutcome: "ended" | "error" = "ended";
		let canPlayMp4: CanPlayTypeResult = "probably";

		vi.stubGlobal(
			"URL",
			class extends origUrl {
				static override createObjectURL = vi.fn((blob: Blob) => {
					const u = `blob:stacked-${++seq}`;
					blobMap.set(u, blob.type);
					return u;
				});
				static override revokeObjectURL = vi.fn();
			},
		);
		const canPlaySpy = vi
			.spyOn(HTMLMediaElement.prototype, "canPlayType")
			.mockImplementation((mime: string) =>
				mime === "video/mp4" ? canPlayMp4 : mime === "video/webm" ? "probably" : "",
			);
		Object.defineProperty(HTMLMediaElement.prototype, "pause", {
			configurable: true,
			value: () => {},
		});
		Object.defineProperty(HTMLMediaElement.prototype, "load", {
			configurable: true,
			value: () => {},
		});
		Object.defineProperty(HTMLMediaElement.prototype, "play", {
			configurable: true,
			value: function (this: HTMLMediaElement) {
				const isMp4 = this.dataset.__probeMime === "video/mp4";
				const event = isMp4 ? stackedOutcome : "ended";
				queueMicrotask(() => this.dispatchEvent(new Event(event)));
				return Promise.resolve();
			},
		});
		const srcSpy = vi
			.spyOn(HTMLMediaElement.prototype, "src", "set")
			.mockImplementation(function (this: HTMLMediaElement, val: string) {
				const mime = blobMap.get(val) ?? "";
				this.dataset.__probeMime = mime;
				probeOrder.push(mime);
				const isMp4 = mime === "video/mp4";
				Object.defineProperty(this, "readyState", { configurable: true, value: 4 });
				Object.defineProperty(this, "videoWidth", { configurable: true, value: 720 });
				Object.defineProperty(this, "videoHeight", {
					configurable: true,
					value: isMp4 ? stackedHeight : 1280,
				});
				Object.defineProperty(this, "duration", {
					configurable: true,
					value: isMp4 ? stackedDuration : 0.042,
				});
				Object.defineProperty(this, "currentTime", {
					configurable: true,
					value: isMp4 ? stackedCurrentTime : 0.042,
				});
				queueMicrotask(() => this.dispatchEvent(new Event("loadeddata")));
			});

		try {
			// 2a. Default WebM-first preflight on non-Apple UA probes WebM first and skips .stacked.mp4
			const goodArchive = makeStackedArchive();
			probeOrder.length = 0;
			await expect(preflightWebNvaArchive(goodArchive)).resolves.toBeUndefined();
			expect(probeOrder[0]).toBe("video/webm");
			expect(probeOrder).not.toContain("video/mp4");

			// 2b. With useStackedAlpha: true (Apple WebKit / ?nva_alpha=stacked), stacked MP4 is probed FIRST with 720x2560 dims and passes even with base sha256/frames
			probeOrder.length = 0;
			await expect(
				preflightWebNvaArchive(goodArchive, { useStackedAlpha: true }),
			).resolves.toBeUndefined();
			expect(probeOrder[0]).toBe("video/mp4");

			// 3. Mid-stream decode error in stacked MP4 rejects even though base WebM is healthy
			stackedOutcome = "error";
			await expect(
				preflightWebNvaArchive(goodArchive, { useStackedAlpha: true }),
			).rejects.toThrow("nva_clip_unplayable:clips/idle.stacked.mp4");

			// 4. Corrupt speech_clips stacked alternate is also rejected
			const speechArchive = makeStackedArchive({ includeSpeechClip: true });
			await expect(
				preflightWebNvaArchive(speechArchive, { useStackedAlpha: true }),
			).rejects.toThrow("nva_clip_unplayable:clips/idle.stacked.mp4");

			// 5. Wrong (non-stacked) height on stacked MP4 is rejected
			stackedOutcome = "ended";
			stackedHeight = 1280;
			await expect(
				preflightWebNvaArchive(goodArchive, { useStackedAlpha: true }),
			).rejects.toThrow("nva_clip_dimensions_mismatch:clips/idle.stacked.mp4");

			// 6. Premature ended on stacked MP4 is rejected
			stackedHeight = 2560;
			stackedDuration = 4.0;
			stackedCurrentTime = 1.5;
			await expect(
				preflightWebNvaArchive(goodArchive, { useStackedAlpha: true }),
			).rejects.toThrow("nva_clip_unplayable:clips/idle.stacked.mp4");

			// 7. Short duration relative to base manifest duration_s is rejected
			const fourSecWebm = buildSyntheticWebm({
				trackWidth: 720,
				trackHeight: 1280,
				frameSizes: [
					[720, 1280],
					[720, 1280],
				],
				frameStepMs: 4000,
				headerDurationMs: 4000,
			});
			const durManifest = {
				nva_version: "0.2",
				canvas: { width: 720, height: 1280, fps: 24 },
				animations: {
					idle: {
						clip: "clips/idle.webm",
						loop: true,
						can_talk: false,
						sha256: sha256(fourSecWebm),
						frames: 2,
						duration_s: 4.0,
					},
				},
				stacked_alpha: {
					layout: "color-top-alpha-bottom",
					clips: { "clips/idle.webm": "clips/idle.stacked.mp4" },
				},
			};
			const durArchive = parseWebNvaZipBytes(
				zipSync({
					"manifest.json": strToU8(JSON.stringify(durManifest)),
					"clips/idle.webm": fourSecWebm,
					"clips/idle.stacked.mp4": validMp4,
				}),
				"opfs://naia-adk/naia-settings/nva-files/stacked-dur.nva",
			);
			stackedCurrentTime = 2.0;
			stackedDuration = 2.0;
			await expect(
				preflightWebNvaArchive(durArchive, { useStackedAlpha: true }),
			).rejects.toThrow("nva_clip_duration_mismatch:clips/idle.stacked.mp4");

			// 8. WebM-only browser skips stacked MP4 in BOTH asset selection and preflight
			canPlayMp4 = "";
			stackedOutcome = "error";
			probeOrder.length = 0;
			await expect(
				badMagicArchive.resolveAssetUrl("clips/idle.webm", true),
			).resolves.toBe(
				"opfs://naia-adk/naia-settings/nva-files/stacked.nva/clips/idle.webm",
			);
			await expect(
				preflightWebNvaArchive(badMagicArchive, { useStackedAlpha: true }),
			).resolves.toBeUndefined();
			expect(probeOrder).not.toContain("video/mp4");
		} finally {
			srcSpy.mockRestore();
			canPlaySpy.mockRestore();
			if (origPlay) Object.defineProperty(HTMLMediaElement.prototype, "play", origPlay);
			if (origPause) Object.defineProperty(HTMLMediaElement.prototype, "pause", origPause);
			if (origLoad) Object.defineProperty(HTMLMediaElement.prototype, "load", origLoad);
		}
	});

	it("validates stacked_alpha alternates in the stacked role even when also referenced as a base clip", async () => {
		const validMp4 = buildMinimalMp4Bytes("shared-mp4");
		const baseMp4 = buildMinimalMp4Bytes("base-mp4");
		const makeSharedArchive = (opts: {
			altPath?: string;
			altBytes?: Uint8Array;
			waveSha256?: string;
			selfMap?: boolean;
			idleDurationS?: number;
		}) => {
			const altPath = opts.altPath ?? "clips/idle.stacked.mp4";
			const altBytes = opts.altBytes ?? validMp4;
			const manifest = {
				nva_version: "0.2",
				canvas: { width: 144, height: 192, fps: 24 },
				animations: {
					idle: {
						clip: "clips/idle.mp4",
						loop: true,
						can_talk: false,
						sha256: sha256(baseMp4),
						...(opts.idleDurationS !== undefined
							? { duration_s: opts.idleDurationS }
							: {}),
					},
					...(opts.selfMap
						? {}
						: {
								wave: {
									clip: altPath,
									loop: false,
									can_talk: false,
									...(opts.waveSha256 ? { sha256: opts.waveSha256 } : {}),
								},
							}),
				},
				stacked_alpha: {
					layout: "color-top-alpha-bottom",
					clips: {
						"clips/idle.mp4": opts.selfMap ? "clips/idle.mp4" : altPath,
					},
				},
			};
			const entries: Record<string, Uint8Array> = {
				"manifest.json": strToU8(JSON.stringify(manifest)),
				"clips/idle.mp4": baseMp4,
			};
			if (!opts.selfMap) {
				entries[altPath] = altBytes;
			}
			return parseWebNvaZipBytes(
				zipSync(entries),
				"opfs://naia-adk/naia-settings/nva-files/shared.nva",
			);
		};

		const origUrl = URL;
		const origPlay = Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, "play");
		const origPause = Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, "pause");
		const origLoad = Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, "load");
		const blobBytes = new Map<string, Uint8Array>();
		let seq = 0;
		let heightByContent = new Map<Uint8Array, number>([
			[baseMp4, 192],
			[validMp4, 192],
		]);
		const probeLog: Array<{ height: number }> = [];

		vi.stubGlobal(
			"URL",
			class extends origUrl {
				static override createObjectURL = vi.fn((blob: Blob) => {
					const u = `blob:shared-${++seq}`;
					// Match by size/content tag stored in minimal mp4 header
					const bytes = (blob as unknown as { __testBytes?: Uint8Array }).__testBytes;
					if (bytes) blobBytes.set(u, bytes);
					return u;
				});
				static override revokeObjectURL = vi.fn();
			},
		);
		const OrigBlob = Blob;
		vi.stubGlobal(
			"Blob",
			class extends OrigBlob {
				__testBytes?: Uint8Array;
				constructor(parts?: BlobPart[], options?: BlobPropertyBag) {
					super(parts, options);
					if (parts?.[0] instanceof Uint8Array) this.__testBytes = parts[0];
				}
			},
		);
		const canPlaySpy = vi
			.spyOn(HTMLMediaElement.prototype, "canPlayType")
			.mockReturnValue("probably");
		Object.defineProperty(HTMLMediaElement.prototype, "pause", {
			configurable: true,
			value: () => {},
		});
		Object.defineProperty(HTMLMediaElement.prototype, "load", {
			configurable: true,
			value: () => {},
		});
		Object.defineProperty(HTMLMediaElement.prototype, "play", {
			configurable: true,
			value: function (this: HTMLMediaElement) {
				queueMicrotask(() => this.dispatchEvent(new Event("ended")));
				return Promise.resolve();
			},
		});
		const srcSpy = vi
			.spyOn(HTMLMediaElement.prototype, "src", "set")
			.mockImplementation(function (this: HTMLMediaElement, val: string) {
				const b = blobBytes.get(val);
				let h = 192;
				if (b) {
					for (const [candidate, candidateH] of heightByContent.entries()) {
						if (
							candidate.byteLength === b.byteLength &&
							candidate.every((v, idx) => v === b[idx])
						) {
							h = candidateH;
							break;
						}
					}
				}
				probeLog.push({ height: h });
				Object.defineProperty(this, "readyState", { configurable: true, value: 4 });
				Object.defineProperty(this, "videoWidth", { configurable: true, value: 144 });
				Object.defineProperty(this, "videoHeight", { configurable: true, value: h });
				Object.defineProperty(this, "duration", { configurable: true, value: 1.0 });
				Object.defineProperty(this, "currentTime", { configurable: true, value: 1.0 });
				queueMicrotask(() => this.dispatchEvent(new Event("loadeddata")));
			});

		try {
			// 1. Shared .stacked.mp4 alternate that is only 144x192 MUST be rejected
			const badShared = makeSharedArchive({});
			await expect(
				preflightWebNvaArchive(badShared, { useStackedAlpha: true }),
			).rejects.toThrow("nva_clip_dimensions_mismatch:clips/idle.stacked.mp4");

			// 2. Shared .stacked.mp4 that IS genuinely 144x384 passes (and checks wave sha256)
			heightByContent = new Map([
				[baseMp4, 192],
				[validMp4, 384],
			]);
			const goodShared = makeSharedArchive({ waveSha256: sha256(validMp4) });
			probeLog.length = 0;
			await expect(
				preflightWebNvaArchive(goodShared, { useStackedAlpha: true }),
			).resolves.toBeUndefined();
			expect(probeLog[0]).toEqual({ height: 384 });
			const badWaveHash = makeSharedArchive({ waveSha256: "0".repeat(64) });
			await expect(
				preflightWebNvaArchive(badWaveHash, { useStackedAlpha: true }),
			).rejects.toThrow("nva_clip_hash_mismatch:clips/idle.stacked.mp4");

			// 3. Non-.stacked.mp4 alias referenced as BOTH stacked alternate and base clip fails closed
			const aliasShared = makeSharedArchive({ altPath: "clips/alias.mp4" });
			await expect(
				preflightWebNvaArchive(aliasShared, { useStackedAlpha: true }),
			).rejects.toThrow("nva_clip_dimensions_mismatch:clips/alias.mp4");

			// 4. Self-mapped stacked_alpha entry fails closed on non-stacked height
			const selfMapped = makeSharedArchive({ selfMap: true });
			await expect(
				preflightWebNvaArchive(selfMapped, { useStackedAlpha: true }),
			).rejects.toThrow("nva_clip_dimensions_mismatch:clips/idle.mp4");

			// 5. Healthy base MP4 fallback still passes when useStackedAlpha=false (and by default on WebM-first UA)
			heightByContent = new Map([
				[baseMp4, 192],
				[validMp4, 192],
			]);
			const aliasHealthyBase = makeSharedArchive({ altPath: "clips/alias.mp4" });
			await expect(
				preflightWebNvaArchive(aliasHealthyBase),
			).resolves.toBeUndefined();
			await expect(
				preflightWebNvaArchive(aliasHealthyBase, { useStackedAlpha: false }),
			).resolves.toBeUndefined();
		} finally {
			srcSpy.mockRestore();
			canPlaySpy.mockRestore();
			vi.stubGlobal("Blob", OrigBlob);
			if (origPlay) Object.defineProperty(HTMLMediaElement.prototype, "play", origPlay);
			if (origPause) Object.defineProperty(HTMLMediaElement.prototype, "pause", origPause);
			if (origLoad) Object.defineProperty(HTMLMediaElement.prototype, "load", origLoad);
		}
	});

	it("rejects invalid canvas dimensions and conflicting normalized stacked_alpha keys at parse and preflight", async () => {
		const mp4 = buildMinimalMp4Bytes("alias-mp4");
		const makeZip = (manifest: Record<string, unknown>) =>
			zipSync({
				"manifest.json": strToU8(JSON.stringify(manifest)),
				"clips/idle.mp4": mp4,
				"clips/idle.stacked.mp4": mp4,
			});

		expect(() =>
			parseWebNvaZipBytes(
				makeZip({
					nva_version: "0.2",
					canvas: { width: "144", height: 192, fps: 24 },
					animations: { idle: { clip: "clips/idle.mp4", loop: true, can_talk: false } },
					stacked_alpha: { clips: { "clips/idle.mp4": "clips/idle.stacked.mp4" } },
				}),
				"opfs://naia-adk/naia-settings/nva-files/width-string.nva",
			),
		).toThrow(/canvas dimensions must be positive integers/);

		expect(() =>
			parseWebNvaZipBytes(
				makeZip({
					nva_version: "0.2",
					canvas: { height: 192, fps: 24 },
					animations: { idle: { clip: "clips/idle.mp4", loop: true, can_talk: false } },
					stacked_alpha: { clips: { "clips/idle.mp4": "clips/idle.stacked.mp4" } },
				}),
				"opfs://naia-adk/naia-settings/nva-files/width-absent.nva",
			),
		).toThrow(/canvas dimensions must be positive integers/);

		expect(() =>
			parseWebNvaZipBytes(
				makeZip({
					nva_version: "0.2",
					canvas: { width: 144, height: 192, fps: 24 },
					animations: { idle: { clip: "./clips/idle.mp4", loop: true, can_talk: false } },
					stacked_alpha: {
						clips: {
							"/clips/idle.mp4": "clips/missing.stacked.mp4",
							"./clips/idle.mp4": "clips/idle.stacked.mp4",
						},
					},
				}),
				"opfs://naia-adk/naia-settings/nva-files/aliases.nva",
			),
		).toThrow("Invalid NVA manifest: conflicting stacked_alpha key clips/idle.mp4");

		// Even when bypassing parseNvaManifest, preflight MUST fail closed on invalid canvas and conflicting keys.
		const validArchive = parseWebNvaZipBytes(
			makeZip({
				nva_version: "0.2",
				canvas: { width: 144, height: 192, fps: 24 },
				animations: { idle: { clip: "./clips/idle.mp4", loop: true, can_talk: false } },
				stacked_alpha: {
					clips: { "./clips/idle.mp4": "./clips/idle.stacked.mp4" },
				},
			}),
			"opfs://naia-adk/naia-settings/nva-files/single-alias.nva",
		);
		await expect(
			validArchive.resolveAssetUrl("./clips/idle.mp4", true),
		).resolves.toBe(
			"opfs://naia-adk/naia-settings/nva-files/single-alias.nva/clips/idle.stacked.mp4",
		);
		await expect(
			validArchive.resolveAssetUrl("clips/idle.mp4", true),
		).resolves.toBe(
			"opfs://naia-adk/naia-settings/nva-files/single-alias.nva/clips/idle.stacked.mp4",
		);

		const badCanvasArchive = {
			...validArchive,
			manifest: {
				...validArchive.manifest,
				canvas: { width: "144" as unknown as number, height: 192, fps: 24 },
			},
		};
		await expect(
			validateWebNvaArchiveIntegrity(badCanvasArchive),
		).rejects.toThrow(/canvas dimensions must be positive integers/);

		const conflictingArchive = {
			...validArchive,
			manifest: {
				...validArchive.manifest,
				stacked_alpha: {
					clips: {
						"/clips/idle.mp4": "clips/missing.stacked.mp4",
						"./clips/idle.mp4": "clips/idle.stacked.mp4",
					},
				},
			},
		};
		await expect(
			validateWebNvaArchiveIntegrity(conflictingArchive, {
				useStackedAlpha: false,
			}),
		).rejects.toThrow(
			"Invalid NVA manifest: conflicting stacked_alpha key clips/idle.mp4",
		);
	});
});
