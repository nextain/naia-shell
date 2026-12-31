// @vitest-environment jsdom
import { strToU8, zipSync } from "fflate";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
	clearAvatarThumbnailCache,
	extractNvaThumbnailFromBytes,
	extractVrmThumbnailFromBytes,
	getCachedAvatarThumbnail,
	isValidVrmGlbHeader,
	primeAvatarThumbnail,
	pruneAvatarThumbnails,
	revokeAvatarThumbnail,
	sniffAvatarImageMime,
} from "../avatar-thumbnails";
import {
	getBundledVrmThumbnailUrl,
	getWebNvaThumbnailCandidates,
} from "../web-runtime/web-assets";

/** Minimal valid 1x1 PNG. */
function makePngBytes(): Uint8Array {
	return new Uint8Array([
		0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d,
		0x49, 0x48, 0x44, 0x52, 0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01,
		0x08, 0x06, 0x00, 0x00, 0x00, 0x1f, 0x15, 0xc4, 0x89, 0x00, 0x00, 0x00,
		0x0d, 0x49, 0x44, 0x41, 0x54, 0x78, 0xda, 0x63, 0xfc, 0xcf, 0xc0, 0x50,
		0x0f, 0x00, 0x04, 0x85, 0x01, 0x80, 0x84, 0xa9, 0x8c, 0x21, 0x00, 0x00,
		0x00, 0x00, 0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82,
	]);
}

function makeJpegBytes(): Uint8Array {
	return new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0xff, 0xd9]);
}

function makeWebpBytes(): Uint8Array {
	return new Uint8Array([
		0x52, 0x49, 0x46, 0x46, 0x14, 0x00, 0x00, 0x00,
		0x57, 0x45, 0x42, 0x50, 0x56, 0x50, 0x38, 0x20,
	]);
}

function pad4(bytes: Uint8Array, padByte: number): Uint8Array {
	const rem = bytes.byteLength % 4;
	if (rem === 0) return bytes;
	const out = new Uint8Array(bytes.byteLength + (4 - rem));
	out.set(bytes, 0);
	out.fill(padByte, bytes.byteLength);
	return out;
}

function buildGlb(json: Record<string, unknown>, binPayload?: Uint8Array): Uint8Array {
	const jsonBytes = pad4(new TextEncoder().encode(JSON.stringify(json)), 0x20);
	const binBytes = binPayload ? pad4(binPayload, 0x00) : null;
	const totalLength =
		12 + 8 + jsonBytes.byteLength + (binBytes ? 8 + binBytes.byteLength : 0);
	const out = new Uint8Array(totalLength);
	const view = new DataView(out.buffer);
	view.setUint32(0, 0x46546c67, true); // "glTF"
	view.setUint32(4, 2, true);
	view.setUint32(8, totalLength, true);
	let offset = 12;
	view.setUint32(offset, jsonBytes.byteLength, true);
	view.setUint32(offset + 4, 0x4e4f534a, true); // "JSON"
	out.set(jsonBytes, offset + 8);
	offset += 8 + jsonBytes.byteLength;
	if (binBytes) {
		view.setUint32(offset, binBytes.byteLength, true);
		view.setUint32(offset + 4, 0x004e4942, true); // "BIN\0"
		out.set(binBytes, offset + 8);
	}
	return out;
}

function bytesToBase64(bytes: Uint8Array): string {
	let bin = "";
	for (let i = 0; i < bytes.byteLength; i++) {
		bin += String.fromCharCode(bytes[i]);
	}
	return btoa(bin);
}

afterEach(() => {
	clearAvatarThumbnailCache();
	vi.restoreAllMocks();
});

describe("VRM GLB header validation & thumbnail extraction", () => {
	it("validates GLB v2 headers and rejects non-GLB payloads", () => {
		const valid = buildGlb({ asset: { version: "2.0" } });
		expect(isValidVrmGlbHeader(valid)).toBe(true);
		expect(isValidVrmGlbHeader(new Uint8Array([0, 1, 2]))).toBe(false);
		expect(isValidVrmGlbHeader(strToU8("not-a-glb-file-at-all"))).toBe(false);

		const badVersion = valid.slice();
		new DataView(badVersion.buffer).setUint32(4, 1, true);
		expect(isValidVrmGlbHeader(badVersion)).toBe(false);
	});

	it("extracts VRM 1.0 bufferView PNG/JPEG/WebP thumbnails as standalone copies", () => {
		for (const [imgBytes, expectedMime] of [
			[makePngBytes(), "image/png"],
			[makeJpegBytes(), "image/jpeg"],
			[makeWebpBytes(), "image/webp"],
		] as const) {
			const glb = buildGlb(
				{
					asset: { version: "2.0" },
					extensions: { VRMC_vrm: { meta: { thumbnailImage: 0 } } },
					images: [{ bufferView: 0 }],
					bufferViews: [{ buffer: 0, byteOffset: 0, byteLength: imgBytes.byteLength }],
				},
				imgBytes,
			);
			const extracted = extractVrmThumbnailFromBytes(glb);
			expect(extracted).not.toBeNull();
			expect(extracted?.mimeType).toBe(expectedMime);
			expect(Array.from(extracted!.bytes)).toEqual(Array.from(imgBytes));
			// Must not retain the parent GLB ArrayBuffer
			expect(extracted!.bytes.buffer).not.toBe(glb.buffer);
		}
	});

	it("extracts VRM 0.x texture -> source thumbnail", () => {
		const png = makePngBytes();
		const glb = buildGlb(
			{
				asset: { version: "2.0" },
				extensions: { VRM: { meta: { texture: 1 } } },
				textures: [{ source: 0 }, { source: 1 }],
				images: [{ bufferView: 0 }, { bufferView: 1 }],
				bufferViews: [
					{ buffer: 0, byteOffset: 0, byteLength: 4 },
					{ buffer: 0, byteOffset: 4, byteLength: png.byteLength },
				],
			},
			new Uint8Array([1, 2, 3, 4, ...png]),
		);
		const extracted = extractVrmThumbnailFromBytes(glb);
		expect(extracted?.mimeType).toBe("image/png");
		expect(Array.from(extracted!.bytes)).toEqual(Array.from(png));
	});

	it("extracts VRM data:image/png;base64 URI and rejects SVG/external URIs", () => {
		const png = makePngBytes();
		const glbDataUri = buildGlb({
			asset: { version: "2.0" },
			extensions: { VRMC_vrm: { meta: { thumbnailImage: 0 } } },
			images: [{ uri: `data:image/png;base64,${bytesToBase64(png)}` }],
		});
		const extracted = extractVrmThumbnailFromBytes(glbDataUri);
		expect(extracted?.mimeType).toBe("image/png");
		expect(Array.from(extracted!.bytes)).toEqual(Array.from(png));

		// SVG data URI must be rejected fail-closed
		const svgGlb = buildGlb({
			asset: { version: "2.0" },
			extensions: { VRMC_vrm: { meta: { thumbnailImage: 0 } } },
			images: [{ uri: `data:image/svg+xml;base64,${btoa("<svg/>")}` }],
		});
		expect(extractVrmThumbnailFromBytes(svgGlb)).toBeNull();

		// External URI must be rejected fail-closed
		const extGlb = buildGlb({
			asset: { version: "2.0" },
			extensions: { VRMC_vrm: { meta: { thumbnailImage: 0 } } },
			images: [{ uri: "https://evil.example/thumb.png" }],
		});
		expect(extractVrmThumbnailFromBytes(extGlb)).toBeNull();
	});

	it("rejects truncated, out-of-bounds, and non-raster payloads fail-closed", () => {
		const png = makePngBytes();
		const validGlb = buildGlb(
			{
				asset: { version: "2.0" },
				extensions: { VRMC_vrm: { meta: { thumbnailImage: 0 } } },
				images: [{ bufferView: 0 }],
				bufferViews: [{ buffer: 0, byteOffset: 0, byteLength: png.byteLength }],
			},
			png,
		);
		// Truncated
		expect(extractVrmThumbnailFromBytes(validGlb.slice(0, validGlb.byteLength - 4))).toBeNull();

		// OOB bufferView
		const oobGlb = buildGlb(
			{
				asset: { version: "2.0" },
				extensions: { VRMC_vrm: { meta: { thumbnailImage: 0 } } },
				images: [{ bufferView: 0 }],
				bufferViews: [{ buffer: 0, byteOffset: 0, byteLength: 99999 }],
			},
			png,
		);
		expect(extractVrmThumbnailFromBytes(oobGlb)).toBeNull();

		// SVG bytes masquerading inside bufferView
		const svgBytes = strToU8("<svg xmlns='http://www.w3.org/2000/svg'/>");
		const spoofedGlb = buildGlb(
			{
				asset: { version: "2.0" },
				extensions: { VRMC_vrm: { meta: { thumbnailImage: 0 } } },
				images: [{ bufferView: 0, mimeType: "image/png" }],
				bufferViews: [{ buffer: 0, byteOffset: 0, byteLength: svgBytes.byteLength }],
			},
			svgBytes,
		);
		expect(extractVrmThumbnailFromBytes(spoofedGlb)).toBeNull();
		expect(sniffAvatarImageMime(svgBytes)).toBeNull();
	});
});

describe("NVA ZIP thumbnail extraction", () => {
	it("prefers manifest-declared thumbnail path over canonical fallbacks", () => {
		const png = makePngBytes();
		const jpg = makeJpegBytes();
		const zip = new Uint8Array(
			zipSync({
				"manifest.json": strToU8(
					JSON.stringify({ meta: { thumbnail: "custom/portrait.jpg" } }),
				),
				"custom/portrait.jpg": jpg,
				"thumbnail.png": png,
			}),
		);
		const extracted = extractNvaThumbnailFromBytes(zip);
		expect(extracted?.mimeType).toBe("image/jpeg");
		expect(Array.from(extracted!.bytes)).toEqual(Array.from(jpg));
	});

	it("falls back to canonical paths including single wrapper directory", () => {
		const png = makePngBytes();
		const zip = new Uint8Array(
			zipSync({
				"my-avatar/manifest.json": strToU8(JSON.stringify({ nva_version: "0.2" })),
				"my-avatar/speech/neutral-head.png": png,
			}),
		);
		const extracted = extractNvaThumbnailFromBytes(zip);
		expect(extracted?.mimeType).toBe("image/png");
		expect(Array.from(extracted!.bytes)).toEqual(Array.from(png));
	});

	it("rejects path traversal and non-image bytes fail-closed", () => {
		const zip = new Uint8Array(
			zipSync({
				"manifest.json": strToU8(
					JSON.stringify({ meta: { thumbnail: "../escape.png" } }),
				),
				"thumbnail.png": strToU8("<html>not an image</html>"),
			}),
		);
		expect(extractNvaThumbnailFromBytes(zip)).toBeNull();
	});
});

describe("avatar thumbnail LRU cache & bundled helpers", () => {
	it("revokes blob URLs on overwrite, revoke, prune, and LRU eviction", () => {
		const revokeSpy = vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
		primeAvatarThumbnail("k1", "blob:thumb-1");
		expect(getCachedAvatarThumbnail("k1")).toBe("blob:thumb-1");

		// Overwrite revokes previous URL
		primeAvatarThumbnail("k1", "blob:thumb-1b");
		expect(revokeSpy).toHaveBeenCalledWith("blob:thumb-1");

		// Shared URL across two keys is only revoked when both are gone
		primeAvatarThumbnail("k2", "blob:shared");
		primeAvatarThumbnail("k3", "blob:shared");
		revokeAvatarThumbnail("k2");
		expect(revokeSpy).not.toHaveBeenCalledWith("blob:shared");
		pruneAvatarThumbnails(["k1"]);
		expect(revokeSpy).toHaveBeenCalledWith("blob:shared");

		// Exceeding 64 entries evicts oldest
		for (let i = 0; i < 70; i++) {
			primeAvatarThumbnail(`item-${i}`, `blob:item-${i}`);
		}
		expect(revokeSpy).toHaveBeenCalledWith("blob:thumb-1b");
		clearAvatarThumbnailCache();
		expect(getCachedAvatarThumbnail("item-69")).toBeUndefined();
	});

	it("resolves bundled NVA candidates and bundled VRM thumbnails safely", () => {
		const naiaCandidates = getWebNvaThumbnailCandidates("naia", "/app/");
		expect(naiaCandidates).toEqual([
			"/app/nva/naia/thumbnail.png",
			"/app/nva/naia/speech/neutral-head.png",
			"/app/nva/naia/assets/reference.png",
		]);
		const minhoAnimeCandidates = getWebNvaThumbnailCandidates("minho-anime", "/");
		expect(minhoAnimeCandidates).toEqual([
			"/nva/minho-anime/thumbnail.png",
			"/nva/minho-anime/speech/neutral-head.png",
			"/nva/minho-anime/idle.webp",
			"/nva/minho-anime/assets/reference.png",
		]);
		expect(getWebNvaThumbnailCandidates("custom-user.nva")).toEqual([]);

		expect(getBundledVrmThumbnailUrl("/avatars/03-OL_Woman.vrm", "/app/")).toBe(
			"/app/avatars/03-OL_Woman.webp",
		);
		expect(getBundledVrmThumbnailUrl("opfs://naia-adk/naia-settings/vrm-files/mine.vrm")).toBeNull();
		expect(getBundledVrmThumbnailUrl("/home/user/custom.vrm")).toBeNull();
	});
});
