// @vitest-environment jsdom
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { strToU8, unzipSync, zipSync } from "fflate";
import { describe, expect, it } from "vitest";
import {
	ATLAS_PACK_APP_ID,
	PAID_ATLAS_ICON_MAX_BYTES,
	PAID_ATLAS_MANIFEST_MAX_BYTES,
	PAID_ATLAS_ZIP_MAX_BYTES,
	extractVerifiedAtlasEntry,
} from "../paid-app-zip";

const VALID_ICON_SVG =
	'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 128 128"><rect width="128" height="128" rx="24" fill="#0b96b6"/></svg>';

const VALID_HTML =
	'<!doctype html><html lang="ko"><head><meta charset="utf-8"><title>LLM 아틀라스</title></head><body><h1>어제는 눈이</h1></body></html>';

function makeManifest(
	overrides: Record<string, unknown> = {},
): Record<string, unknown> {
	return {
		id: ATLAS_PACK_APP_ID,
		name: "LLM Atlas (Qwen4-35B-A3B)",
		version: "0.2.0",
		manifest_version: 2,
		entry: "index.html",
		icon: "🧠",
		iconUrl: "icon.svg",
		visibility: "public",
		keepAlive: true,
		locales: ["ko", "en", "ja", "zh"],
		description: "Deterministic educational simulation",
		permissions: ["model.ask", "speech", "locale", "storage"],
		publisher: "Nextain",
		...overrides,
	};
}

function sha256Hex(bytes: Uint8Array): string {
	return createHash("sha256").update(bytes).digest("hex");
}

function crc32(bytes: Uint8Array): number {
	let crc = 0xffffffff;
	for (let i = 0; i < bytes.byteLength; i += 1) {
		crc ^= bytes[i];
		for (let b = 0; b < 8; b += 1) {
			crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
		}
	}
	return (crc ^ 0xffffffff) >>> 0;
}

interface RawZipEntryInput {
	name: string | Uint8Array;
	data: Uint8Array;
	method?: number;
	gpbf?: number;
	lfhGpbf?: number;
	madeBy?: number;
	versionNeeded?: number;
	extAttr?: number;
	crc?: number;
	lfhCrc?: number;
	compSize?: number;
	lfhCompSize?: number;
	uncompSize?: number;
	lfhUncompSize?: number;
	lfhName?: string | Uint8Array;
	lfhMethod?: number;
}

function buildCustomZip(
	entries: RawZipEntryInput[],
	options: {
		prefix?: Uint8Array;
		suffix?: Uint8Array;
		diskNumber?: number;
		cdStartDisk?: number;
		entriesOnDisk?: number;
		totalEntries?: number;
		cdOffsetOverride?: number;
		overlapSecondEntry?: boolean;
	} = {},
): Uint8Array {
	const prefix = options.prefix ?? new Uint8Array(0);
	const suffix = options.suffix ?? new Uint8Array(0);
	const localParts: Uint8Array[] = [];
	const cdParts: Uint8Array[] = [];
	let offset = prefix.byteLength;

	for (let i = 0; i < entries.length; i += 1) {
		const entry = entries[i];
		const cdNameBytes =
			typeof entry.name === "string" ? strToU8(entry.name) : entry.name;
		const lfhNameBytes =
			entry.lfhName === undefined
				? cdNameBytes
				: typeof entry.lfhName === "string"
					? strToU8(entry.lfhName)
					: entry.lfhName;
		const method = entry.method ?? 0; // STORE for deterministic byte tests
		const lfhMethod = entry.lfhMethod ?? method;
		const gpbf = entry.gpbf ?? 0x0800;
		const lfhGpbf = entry.lfhGpbf ?? gpbf;
		const madeBy = entry.madeBy ?? 0x0314;
		const versionNeeded = entry.versionNeeded ?? 20;
		const extAttr = entry.extAttr ?? ((0o100644 << 16) >>> 0);
		const computedCrc = crc32(entry.data);
		const cdCrc = entry.crc ?? computedCrc;
		const lfhCrc = entry.lfhCrc ?? computedCrc;
		const cdCompSize = entry.compSize ?? entry.data.byteLength;
		const lfhCompSize = entry.lfhCompSize ?? entry.data.byteLength;
		const cdUncompSize = entry.uncompSize ?? entry.data.byteLength;
		const lfhUncompSize = entry.lfhUncompSize ?? entry.data.byteLength;

		const lfhOffset =
			options.overlapSecondEntry && i === 1 && localParts.length > 0
				? offset - 10
				: offset;

		const lfh = new Uint8Array(30 + lfhNameBytes.byteLength);
		const lfhView = new DataView(lfh.buffer);
		lfhView.setUint32(0, 0x04034b50, true);
		lfhView.setUint16(4, versionNeeded, true);
		lfhView.setUint16(6, lfhGpbf, true);
		lfhView.setUint16(8, lfhMethod, true);
		lfhView.setUint16(10, 0, true);
		lfhView.setUint16(12, 0x0021, true);
		lfhView.setUint32(14, lfhCrc >>> 0, true);
		lfhView.setUint32(18, lfhCompSize >>> 0, true);
		lfhView.setUint32(22, lfhUncompSize >>> 0, true);
		lfhView.setUint16(26, lfhNameBytes.byteLength, true);
		lfhView.setUint16(28, 0, true);
		lfh.set(lfhNameBytes, 30);

		if (options.overlapSecondEntry && i === 1 && localParts.length >= 2) {
			const prevData = localParts[localParts.length - 1];
			localParts[localParts.length - 1] = prevData.subarray(
				0,
				Math.max(0, prevData.byteLength - 10),
			);
			offset -= 10;
		}
		localParts.push(lfh, entry.data);
		offset += lfh.byteLength + entry.data.byteLength;

		const cd = new Uint8Array(46 + cdNameBytes.byteLength);
		const cdView = new DataView(cd.buffer);
		cdView.setUint32(0, 0x02014b50, true);
		cdView.setUint16(4, madeBy, true);
		cdView.setUint16(6, versionNeeded, true);
		cdView.setUint16(8, gpbf, true);
		cdView.setUint16(10, method, true);
		cdView.setUint16(12, 0, true);
		cdView.setUint16(14, 0x0021, true);
		cdView.setUint32(16, cdCrc >>> 0, true);
		cdView.setUint32(20, cdCompSize >>> 0, true);
		cdView.setUint32(24, cdUncompSize >>> 0, true);
		cdView.setUint16(28, cdNameBytes.byteLength, true);
		cdView.setUint16(30, 0, true);
		cdView.setUint16(32, 0, true);
		cdView.setUint16(34, 0, true);
		cdView.setUint16(36, 0, true);
		cdView.setUint32(38, extAttr >>> 0, true);
		cdView.setUint32(42, lfhOffset >>> 0, true);
		cd.set(cdNameBytes, 46);
		cdParts.push(cd);
	}

	const cdOffset = options.cdOffsetOverride ?? offset;
	const cdSize = cdParts.reduce((sum, p) => sum + p.byteLength, 0);
	const eocd = new Uint8Array(22);
	const eocdView = new DataView(eocd.buffer);
	eocdView.setUint32(0, 0x06054b50, true);
	eocdView.setUint16(4, options.diskNumber ?? 0, true);
	eocdView.setUint16(6, options.cdStartDisk ?? 0, true);
	eocdView.setUint16(8, options.entriesOnDisk ?? entries.length, true);
	eocdView.setUint16(10, options.totalEntries ?? entries.length, true);
	eocdView.setUint32(12, cdSize >>> 0, true);
	eocdView.setUint32(16, cdOffset >>> 0, true);
	eocdView.setUint16(20, 0, true);

	const totalLen =
		prefix.byteLength +
		localParts.reduce((sum, p) => sum + p.byteLength, 0) +
		cdSize +
		eocd.byteLength +
		suffix.byteLength;
	const out = new Uint8Array(totalLen);
	let cursor = 0;
	out.set(prefix, cursor);
	cursor += prefix.byteLength;
	for (const p of localParts) {
		out.set(p, cursor);
		cursor += p.byteLength;
	}
	for (const p of cdParts) {
		out.set(p, cursor);
		cursor += p.byteLength;
	}
	out.set(eocd, cursor);
	cursor += eocd.byteLength;
	out.set(suffix, cursor);
	return out;
}

function makeStandardEntries(
	overrides: Partial<{
		appJson: Uint8Array;
		iconSvg: Uint8Array;
		indexHtml: Uint8Array;
	}> = {},
	manifest: Record<string, unknown> = makeManifest(),
): RawZipEntryInput[] {
	return [
		{
			name: "app.json",
			data: overrides.appJson ?? strToU8(JSON.stringify(manifest)),
		},
		{
			name: "icon.svg",
			data: overrides.iconSvg ?? strToU8(VALID_ICON_SVG),
		},
		{
			name: "index.html",
			data: overrides.indexHtml ?? strToU8(VALID_HTML),
		},
	];
}

function reorderObjectKeys(obj: Record<string, unknown>): Record<string, unknown> {
	const reversed: Record<string, unknown> = {};
	for (const key of Object.keys(obj).reverse()) {
		reversed[key] = obj[key];
	}
	return reversed;
}

const REAL_ZIP_PATH = process.env.NAIA_ATLAS_TEST_ZIP ?? "";

describe("paid-app-zip extractVerifiedAtlasEntry", () => {
	it.skipIf(!REAL_ZIP_PATH)(
		"extracts byte-exact index.html (781767 bytes, e019ac7d...) from the real Naia-Atlas.zip artifact",
		() => {
			const raw = readFileSync(REAL_ZIP_PATH);
			const zipBytes = new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength);
			expect(zipBytes.byteLength).toBe(222761);
			expect(sha256Hex(zipBytes)).toBe(
				"0b3f941a673911e769e83cd25b13f503f337ec06a997144e652db6aee7221818",
			);

			const unpacked = unzipSync(zipBytes);
			const grantManifest = JSON.parse(
				new TextDecoder("utf-8", { fatal: true }).decode(unpacked["app.json"]),
			) as Record<string, unknown>;

			const html = extractVerifiedAtlasEntry(zipBytes, grantManifest);
			const reencoded = new TextEncoder().encode(html);
			expect(reencoded.byteLength).toBe(781767);
			expect(sha256Hex(reencoded)).toBe(
				"e019ac7d3bac4992aafd2ac7430e91f3bb2fe2191e863c4f107942927f5abc71",
			);
			expect(html).toContain("어제는 눈이");
		},
	);

	it("accepts a valid 3-entry DEFLATE archive built by fflate.zipSync and ignores manifest object key order", () => {
		const manifest = makeManifest();
		const zipBytes = zipSync(
			{
				"app.json": strToU8(JSON.stringify(manifest)),
				"icon.svg": strToU8(VALID_ICON_SVG),
				"index.html": strToU8(VALID_HTML),
			},
			{ level: 9 },
		);

		const html = extractVerifiedAtlasEntry(zipBytes, reorderObjectKeys(manifest));
		expect(html).toBe(VALID_HTML);
	});

	it("accepts a valid 3-entry STORE archive with Unix regular file mode and UTF-8 GPBF", () => {
		const manifest = makeManifest();
		const zipBytes = buildCustomZip(makeStandardEntries({}, manifest));
		const html = extractVerifiedAtlasEntry(zipBytes, manifest);
		expect(html).toBe(VALID_HTML);
	});

	it("works in environments without DOMParser (pure Node fallback for icon.svg checks)", () => {
		const manifest = makeManifest();
		const zipBytes = buildCustomZip(makeStandardEntries({}, manifest));
		const originalDomParser = globalThis.DOMParser;
		// @ts-expect-error testing missing DOMParser runtime
		globalThis.DOMParser = undefined;
		try {
			expect(extractVerifiedAtlasEntry(zipBytes, manifest)).toBe(VALID_HTML);
		} finally {
			globalThis.DOMParser = originalDomParser;
		}
	});

	it("rejects empty input, raw HTML, raw JSON, truncated ZIP, prefix junk, and trailing junk", () => {
		const manifest = makeManifest();
		const validZip = buildCustomZip(makeStandardEntries({}, manifest));

		expect(() => extractVerifiedAtlasEntry(new Uint8Array(0), manifest)).toThrow();
		expect(() => extractVerifiedAtlasEntry(strToU8(VALID_HTML), manifest)).toThrow();
		expect(() =>
			extractVerifiedAtlasEntry(strToU8(JSON.stringify(manifest)), manifest),
		).toThrow();
		expect(() =>
			extractVerifiedAtlasEntry(validZip.subarray(0, validZip.byteLength - 10), manifest),
		).toThrow();
		expect(() =>
			extractVerifiedAtlasEntry(
				buildCustomZip(makeStandardEntries({}, manifest), {
					prefix: strToU8("POLYGLOT"),
				}),
				manifest,
			),
		).toThrow();
		expect(() =>
			extractVerifiedAtlasEntry(
				buildCustomZip(makeStandardEntries({}, manifest), {
					suffix: strToU8("TRAIL"),
				}),
				manifest,
			),
		).toThrow();
	});

	it("rejects oversized outer archive above PAID_ATLAS_ZIP_MAX_BYTES", () => {
		const manifest = makeManifest();
		const fakeLarge = new Uint8Array(PAID_ATLAS_ZIP_MAX_BYTES + 1);
		fakeLarge[0] = 0x50;
		fakeLarge[1] = 0x4b;
		fakeLarge[2] = 0x03;
		fakeLarge[3] = 0x04;
		expect(() => extractVerifiedAtlasEntry(fakeLarge, manifest)).toThrow(/size|large/i);
	});

	it("rejects multi-disk, ZIP64 sentinel, encrypted, data-descriptor, and unsupported method ZIPs", () => {
		const manifest = makeManifest();
		expect(() =>
			extractVerifiedAtlasEntry(
				buildCustomZip(makeStandardEntries({}, manifest), { diskNumber: 1 }),
				manifest,
			),
		).toThrow();
		expect(() =>
			extractVerifiedAtlasEntry(
				buildCustomZip(makeStandardEntries({}, manifest), { totalEntries: 0xffff }),
				manifest,
			),
		).toThrow();
		expect(() =>
			extractVerifiedAtlasEntry(
				buildCustomZip(makeStandardEntries({}, manifest), {
					cdOffsetOverride: 0xffffffff,
				}),
				manifest,
			),
		).toThrow();

		const encrypted = makeStandardEntries({}, manifest);
		encrypted[2].gpbf = 0x0801;
		encrypted[2].lfhGpbf = 0x0801;
		expect(() =>
			extractVerifiedAtlasEntry(buildCustomZip(encrypted), manifest),
		).toThrow();

		const dataDesc = makeStandardEntries({}, manifest);
		dataDesc[2].gpbf = 0x0808;
		dataDesc[2].lfhGpbf = 0x0808;
		expect(() =>
			extractVerifiedAtlasEntry(buildCustomZip(dataDesc), manifest),
		).toThrow();

		const badMethod = makeStandardEntries({}, manifest);
		badMethod[2].method = 12;
		badMethod[2].lfhMethod = 12;
		expect(() =>
			extractVerifiedAtlasEntry(buildCustomZip(badMethod), manifest),
		).toThrow();
	});

	it("rejects missing entries, extra entries, directory entries, and duplicate entries", () => {
		const manifest = makeManifest();
		const base = makeStandardEntries({}, manifest);

		// Missing icon.svg (2 entries)
		expect(() =>
			extractVerifiedAtlasEntry(buildCustomZip([base[0], base[2]]), manifest),
		).toThrow();

		// Extra 4th entry
		expect(() =>
			extractVerifiedAtlasEntry(
				buildCustomZip([...base, { name: "extra.txt", data: strToU8("x") }]),
				manifest,
			),
		).toThrow();

		// Duplicate index.html (replacing icon.svg so count is still 3, AND 4-entry duplicate)
		expect(() =>
			extractVerifiedAtlasEntry(
				buildCustomZip([
					base[0],
					base[2],
					{ name: "index.html", data: strToU8(VALID_HTML) },
				]),
				manifest,
			),
		).toThrow();
		expect(() =>
			extractVerifiedAtlasEntry(
				buildCustomZip([...base, { name: "index.html", data: strToU8("<!doctype html><html>evil</html>") }]),
				manifest,
			),
		).toThrow();

		// Directory entry
		expect(() =>
			extractVerifiedAtlasEntry(
				buildCustomZip([
					base[0],
					base[1],
					{ name: "assets/", data: new Uint8Array(0) },
				]),
				manifest,
			),
		).toThrow();
	});

	it("rejects unsafe entry paths including traversal, leading slash, dot-slash, backslash, subdir, and control chars", () => {
		const manifest = makeManifest();
		const unsafeNames = [
			"../index.html",
			"/index.html",
			"./index.html",
			"sub/index.html",
			"dir\\index.html",
			"index.html\0",
			"index.html\n",
			" index.html",
		];
		for (const badName of unsafeNames) {
			const entries = makeStandardEntries({}, manifest);
			entries[2].name = badName;
			expect(() =>
				extractVerifiedAtlasEntry(buildCustomZip(entries), manifest),
			).toThrow();
		}
	});

	it("rejects symlinks, directories, missing Unix file type, and DOS dir/reparse attributes", () => {
		const manifest = makeManifest();

		const symlink = makeStandardEntries({}, manifest);
		symlink[2].madeBy = 0x0314;
		symlink[2].extAttr = (0o120777 << 16) >>> 0;
		expect(() =>
			extractVerifiedAtlasEntry(buildCustomZip(symlink), manifest),
		).toThrow(/regular/i);

		const unixDir = makeStandardEntries({}, manifest);
		unixDir[2].madeBy = 0x0314;
		unixDir[2].extAttr = (0o040755 << 16) >>> 0;
		expect(() =>
			extractVerifiedAtlasEntry(buildCustomZip(unixDir), manifest),
		).toThrow(/regular/i);

		const unixZeroType = makeStandardEntries({}, manifest);
		unixZeroType[2].madeBy = 0x0314;
		unixZeroType[2].extAttr = (0o000644 << 16) >>> 0;
		expect(() =>
			extractVerifiedAtlasEntry(buildCustomZip(unixZeroType), manifest),
		).toThrow(/regular/i);

		const dosDir = makeStandardEntries({}, manifest);
		dosDir[2].madeBy = 0x0014;
		dosDir[2].extAttr = 0x10;
		expect(() =>
			extractVerifiedAtlasEntry(buildCustomZip(dosDir), manifest),
		).toThrow(/regular/i);

		const dosReparse = makeStandardEntries({}, manifest);
		dosReparse[2].madeBy = 0x0014;
		dosReparse[2].extAttr = 0x400;
		expect(() =>
			extractVerifiedAtlasEntry(buildCustomZip(dosReparse), manifest),
		).toThrow(/regular/i);
	});

	it("rejects CD vs LFH header mismatches, overlapping ranges, tampered CRC-32, and tampered uncompressed size", () => {
		const manifest = makeManifest();

		const nameMismatch = makeStandardEntries({}, manifest);
		nameMismatch[2].lfhName = "evil.html";
		expect(() =>
			extractVerifiedAtlasEntry(buildCustomZip(nameMismatch), manifest),
		).toThrow();

		const methodMismatch = makeStandardEntries({}, manifest);
		methodMismatch[2].lfhMethod = 8;
		expect(() =>
			extractVerifiedAtlasEntry(buildCustomZip(methodMismatch), manifest),
		).toThrow();

		const badBothCrc = makeStandardEntries({}, manifest);
		const forgedCrc = (crc32(badBothCrc[2].data) ^ 0xff) >>> 0;
		badBothCrc[2].crc = forgedCrc;
		badBothCrc[2].lfhCrc = forgedCrc;
		expect(() =>
			extractVerifiedAtlasEntry(buildCustomZip(badBothCrc), manifest),
		).toThrow(/crc/i);

		const badLfhCrc = makeStandardEntries({}, manifest);
		badLfhCrc[2].lfhCrc = (crc32(badLfhCrc[2].data) ^ 0xff) >>> 0;
		expect(() =>
			extractVerifiedAtlasEntry(buildCustomZip(badLfhCrc), manifest),
		).toThrow();

		const badUncompSize = makeStandardEntries({}, manifest);
		badUncompSize[2].uncompSize = badUncompSize[2].data.byteLength + 1;
		badUncompSize[2].lfhUncompSize = badUncompSize[2].data.byteLength + 1;
		expect(() =>
			extractVerifiedAtlasEntry(buildCustomZip(badUncompSize), manifest),
		).toThrow(/size/i);

		expect(() =>
			extractVerifiedAtlasEntry(
				buildCustomZip(makeStandardEntries({}, manifest), {
					overlapSecondEntry: true,
				}),
				manifest,
			),
		).toThrow(/overlap/i);
	});

	it("rejects per-entry oversized app.json or icon.svg", () => {
		const manifest = makeManifest();
		const bigIcon = `<svg xmlns="http://www.w3.org/2000/svg">${"a".repeat(PAID_ATLAS_ICON_MAX_BYTES)}</svg>`;
		expect(() =>
			extractVerifiedAtlasEntry(
				buildCustomZip(makeStandardEntries({ iconSvg: strToU8(bigIcon) }, manifest)),
				manifest,
			),
		).toThrow(/icon\.svg|size/i);

		const bigManifest = makeManifest({
			description: "x".repeat(PAID_ATLAS_MANIFEST_MAX_BYTES),
		});
		expect(() =>
			extractVerifiedAtlasEntry(
				buildCustomZip(makeStandardEntries({}, bigManifest)),
				bigManifest,
			),
		).toThrow(/app\.json|size/i);
	});

	it("rejects invalid UTF-8 bytes in entry names, app.json, icon.svg, and index.html", () => {
		const manifest = makeManifest();

		const badName = makeStandardEntries({}, manifest);
		badName[2].name = new Uint8Array([0xff, 0xfe, 0x61]);
		badName[2].lfhName = badName[2].name;
		expect(() =>
			extractVerifiedAtlasEntry(buildCustomZip(badName), manifest),
		).toThrow();

		const invalidUtf8 = new Uint8Array([0xc3, 0x28]);
		expect(() =>
			extractVerifiedAtlasEntry(
				buildCustomZip(makeStandardEntries({ appJson: invalidUtf8 }, manifest)),
				manifest,
			),
		).toThrow(/utf-8/i);
		expect(() =>
			extractVerifiedAtlasEntry(
				buildCustomZip(makeStandardEntries({ iconSvg: invalidUtf8 }, manifest)),
				manifest,
			),
		).toThrow(/utf-8/i);
		expect(() =>
			extractVerifiedAtlasEntry(
				buildCustomZip(makeStandardEntries({ indexHtml: invalidUtf8 }, manifest)),
				manifest,
			),
		).toThrow(/utf-8/i);
	});

	it("rejects unsafe or invalid icon.svg and non-HTML index.html content", () => {
		const manifest = makeManifest();
		const badIcons = [
			"not-svg",
			'<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>',
			'<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"></svg>',
			'<svg xmlns="http://www.w3.org/2000/svg"><foreignObject><div>x</div></foreignObject></svg>',
			'<svg xmlns="http://www.w3.org/2000/svg"><image href="https://evil.example/a.png"/></svg>',
			'<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink"><use xlink:href="https://evil.example/a.svg#x"/></svg>',
			'<svg xmlns="http://www.w3.org/2000/svg"><rect fill="url(https://evil.example/x)"/></svg>',
		];
		for (const svg of badIcons) {
			expect(() =>
				extractVerifiedAtlasEntry(
					buildCustomZip(makeStandardEntries({ iconSvg: strToU8(svg) }, manifest)),
					manifest,
				),
			).toThrow(/icon\.svg/i);
		}

		expect(() =>
			extractVerifiedAtlasEntry(
				buildCustomZip(
					makeStandardEntries({ indexHtml: strToU8('{"not":"html"}') }, manifest),
				),
				manifest,
			),
		).toThrow(/html/i);

		expect(() =>
			extractVerifiedAtlasEntry(
				buildCustomZip(
					makeStandardEntries({ appJson: strToU8("{bad-json") }, manifest),
				),
				manifest,
			),
		).toThrow(/json/i);
	});

	it("rejects mismatched id, version, entry, manifest_version, iconUrl, permissions, and extra/mutated manifest fields", () => {
		const baseManifest = makeManifest();

		// Non-Atlas ID
		const wrongId = makeManifest({ id: "land.naia.other" });
		expect(() =>
			extractVerifiedAtlasEntry(
				buildCustomZip(makeStandardEntries({}, wrongId)),
				wrongId,
			),
		).toThrow(/id/i);

		// Mismatched version
		expect(() =>
			extractVerifiedAtlasEntry(
				buildCustomZip(makeStandardEntries({}, makeManifest({ version: "0.2.1" }))),
				baseManifest,
			),
		).toThrow(/match|manifest/i);

		// Wrong entry
		const wrongEntry = makeManifest({ entry: "other.html" });
		expect(() =>
			extractVerifiedAtlasEntry(
				buildCustomZip(makeStandardEntries({}, wrongEntry)),
				wrongEntry,
			),
		).toThrow(/entry/i);

		// Wrong manifest_version
		const wrongMv = makeManifest({ manifest_version: 1 });
		expect(() =>
			extractVerifiedAtlasEntry(
				buildCustomZip(makeStandardEntries({}, wrongMv)),
				wrongMv,
			),
		).toThrow(/manifest_version/i);

		// Wrong iconUrl
		const wrongIconUrl = makeManifest({ iconUrl: "https://evil.example/i.svg" });
		expect(() =>
			extractVerifiedAtlasEntry(
				buildCustomZip(makeStandardEntries({}, wrongIconUrl)),
				wrongIconUrl,
			),
		).toThrow(/iconUrl/i);

		// Disallowed permission
		const badPerm = makeManifest({
			permissions: ["model.ask", "speech", "locale", "shell.command"],
		});
		expect(() =>
			extractVerifiedAtlasEntry(
				buildCustomZip(makeStandardEntries({}, badPerm)),
				badPerm,
			),
		).toThrow(/permission/i);

		// Duplicate permission
		const dupPerm = makeManifest({
			permissions: ["model.ask", "model.ask"],
		});
		expect(() =>
			extractVerifiedAtlasEntry(
				buildCustomZip(makeStandardEntries({}, dupPerm)),
				dupPerm,
			),
		).toThrow(/permission/i);

		// Permission mismatch vs grant
		expect(() =>
			extractVerifiedAtlasEntry(
				buildCustomZip(
					makeStandardEntries(
						{},
						makeManifest({ permissions: ["model.ask", "speech", "locale", "storage"] }),
					),
				),
				makeManifest({ permissions: ["model.ask", "speech", "locale"] }),
			),
		).toThrow(/match|permission|manifest/i);

		// Extra field in ZIP app.json not in grant
		expect(() =>
			extractVerifiedAtlasEntry(
				buildCustomZip(makeStandardEntries({}, makeManifest({ extra: "sneaky" }))),
				baseManifest,
			),
		).toThrow(/match|manifest/i);

		// Mutated description in ZIP app.json
		expect(() =>
			extractVerifiedAtlasEntry(
				buildCustomZip(
					makeStandardEntries({}, makeManifest({ description: "tampered" })),
				),
				baseManifest,
			),
		).toThrow(/match|manifest/i);

		// Invalid grantManifest shapes
		expect(() =>
			extractVerifiedAtlasEntry(
				buildCustomZip(makeStandardEntries({}, baseManifest)),
				null as unknown as Record<string, unknown>,
			),
		).toThrow();
		expect(() =>
			extractVerifiedAtlasEntry(
				buildCustomZip(makeStandardEntries({}, baseManifest)),
				[] as unknown as Record<string, unknown>,
			),
		).toThrow();
		expect(() =>
			extractVerifiedAtlasEntry(
				buildCustomZip(makeStandardEntries({}, baseManifest)),
				{ id: ATLAS_PACK_APP_ID, version: "0.2.0" },
			),
		).toThrow();
	});
});
