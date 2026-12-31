import { unzipSync } from "fflate";

export const ATLAS_PACK_APP_ID = "land.naia.llm-atlas";

export const PAID_ATLAS_ZIP_MAX_BYTES = 50 * 1024 * 1024;
export const PAID_ATLAS_MANIFEST_MAX_BYTES = 64 * 1024;
export const PAID_ATLAS_ICON_MAX_BYTES = 4 * 1024;
export const PAID_ATLAS_HTML_MAX_BYTES = 16 * 1024 * 1024;
export const PAID_ATLAS_MAX_UNZIPPED_BYTES =
	PAID_ATLAS_MANIFEST_MAX_BYTES +
	PAID_ATLAS_ICON_MAX_BYTES +
	PAID_ATLAS_HTML_MAX_BYTES;

export const PAID_ATLAS_REQUIRED_ENTRIES = [
	"app.json",
	"icon.svg",
	"index.html",
] as const;

type AtlasEntryName = (typeof PAID_ATLAS_REQUIRED_ENTRIES)[number];

const ENTRY_MAX_BYTES: Readonly<Record<AtlasEntryName, number>> = {
	"app.json": PAID_ATLAS_MANIFEST_MAX_BYTES,
	"icon.svg": PAID_ATLAS_ICON_MAX_BYTES,
	"index.html": PAID_ATLAS_HTML_MAX_BYTES,
};

const ATLAS_ALLOWED_PERMISSIONS = new Set([
	"locale",
	"model.ask",
	"speech",
	"storage",
]);

const LFH_SIG = 0x04034b50;
const CD_SIG = 0x02014b50;
const EOCD_SIG = 0x06054b50;
const EOCD_MIN_BYTES = 22;
const MAX_EOCD_COMMENT_BYTES = 0xffff;
const ALLOWED_GPBF_MASK = 0x0806; // UTF-8 flag (0x0800) + optional deflate level bits (0x0006)
const UNIX_MADE_BY_OS = 3;
const UNIX_FILE_TYPE_MASK = 0o170000;
const UNIX_REGULAR_FILE = 0o100000;
const DOS_DIR_ATTR = 0x10;
const DOS_REPARSE_ATTR = 0x400;

const REQUIRED_ENTRY_SET = new Set<string>(PAID_ATLAS_REQUIRED_ENTRIES);
const UNSAFE_NAME_CHAR_RE = /[/\\\0-\x1f\x7f\s]/;

const SVG_FORBIDDEN_TAGS = new Set([
	"script",
	"foreignobject",
	"iframe",
	"frame",
	"object",
	"embed",
	"link",
]);
const SVG_URL_ATTRS = new Set(["href", "xlink:href", "src", "poster", "action"]);
const CSS_URL_RE = /url\(\s*(['"]?)([^'")]+)\1\s*\)/gi;

const utf8Decoder = new TextDecoder("utf-8", { fatal: true });

interface ParsedCentralEntry {
	name: AtlasEntryName;
	gpbf: number;
	method: number;
	crc32: number;
	compSize: number;
	uncompSize: number;
	lfhOffset: number;
	dataEnd: number;
}

const CRC32_TABLE = (() => {
	const table = new Uint32Array(256);
	for (let i = 0; i < 256; i += 1) {
		let c = i;
		for (let b = 0; b < 8; b += 1) {
			c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
		}
		table[i] = c >>> 0;
	}
	return table;
})();

function computeCrc32(bytes: Uint8Array): number {
	let crc = 0xffffffff;
	for (let i = 0; i < bytes.byteLength; i += 1) {
		crc = CRC32_TABLE[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
	}
	return (crc ^ 0xffffffff) >>> 0;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
	return value !== null && typeof value === "object" && !Array.isArray(value);
}

function bytesEqual(a: Uint8Array, b: Uint8Array): boolean {
	if (a.byteLength !== b.byteLength) return false;
	for (let i = 0; i < a.byteLength; i += 1) {
		if (a[i] !== b[i]) return false;
	}
	return true;
}

function decodeUtf8Strict(bytes: Uint8Array, label: string): string {
	try {
		return utf8Decoder.decode(bytes);
	} catch {
		throw new Error(`Paid app ZIP entry is not valid UTF-8: ${label}`);
	}
}

function deepCanonicalEqual(a: unknown, b: unknown): boolean {
	if (Object.is(a, b)) return true;
	if (typeof a !== typeof b || a === null || b === null) return false;
	if (Array.isArray(a) || Array.isArray(b)) {
		if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) {
			return false;
		}
		for (let i = 0; i < a.length; i += 1) {
			if (!deepCanonicalEqual(a[i], b[i])) return false;
		}
		return true;
	}
	if (!isPlainObject(a) || !isPlainObject(b)) return false;
	const aKeys = Object.keys(a);
	const bKeys = Object.keys(b);
	if (aKeys.length !== bKeys.length) return false;
	for (const key of aKeys) {
		if (!Object.prototype.hasOwnProperty.call(b, key)) return false;
		if (!deepCanonicalEqual(a[key], b[key])) return false;
	}
	return true;
}

function validateManifestFields(
	manifest: unknown,
	label: string,
): Record<string, unknown> {
	if (!isPlainObject(manifest)) {
		throw new Error(`Paid app ${label} must be a JSON object`);
	}
	if (manifest.id !== ATLAS_PACK_APP_ID) {
		throw new Error(`Paid app ${label} id does not match ${ATLAS_PACK_APP_ID}`);
	}
	if (typeof manifest.version !== "string" || !manifest.version.trim()) {
		throw new Error(`Paid app ${label} version is invalid`);
	}
	if (manifest.manifest_version !== 2) {
		throw new Error(`Paid app ${label} manifest_version must be 2`);
	}
	if (manifest.entry !== "index.html") {
		throw new Error(`Paid app ${label} entry must be index.html`);
	}
	if (manifest.iconUrl !== undefined && manifest.iconUrl !== "icon.svg") {
		throw new Error(`Paid app ${label} iconUrl must be icon.svg`);
	}
	if (!Array.isArray(manifest.permissions)) {
		throw new Error(`Paid app ${label} permissions must be an array`);
	}
	const seen = new Set<string>();
	for (const perm of manifest.permissions) {
		if (typeof perm !== "string" || !ATLAS_ALLOWED_PERMISSIONS.has(perm)) {
			throw new Error(`Paid app ${label} contains disallowed permission`);
		}
		if (seen.has(perm)) {
			throw new Error(`Paid app ${label} contains duplicate permission`);
		}
		seen.add(perm);
	}
	return manifest;
}

function isAllowedInlineUri(value: string): boolean {
	const trimmed = value.trim().toLowerCase();
	if (!trimmed || trimmed.startsWith("#")) return true;
	return trimmed.startsWith("data:");
}

function assertSafeCssText(cssText: string): void {
	if (/@import\b/i.test(cssText)) {
		throw new Error("Paid app icon.svg must not use CSS @import");
	}
	CSS_URL_RE.lastIndex = 0;
	let match: RegExpExecArray | null = CSS_URL_RE.exec(cssText);
	while (match !== null) {
		if (!isAllowedInlineUri(match[2])) {
			throw new Error("Paid app icon.svg must not reference external CSS url()");
		}
		match = CSS_URL_RE.exec(cssText);
	}
}

function validateIconSvg(svgText: string): void {
	if (!/<svg\b/i.test(svgText)) {
		throw new Error("Paid app icon.svg is not a valid SVG document");
	}
	const strippedNamespaces = svgText.replace(
		/\bxmlns(?::xlink)?\s*=\s*(?:"http:\/\/www\.(?:w3\.org\/2000\/svg|w3\.org\/1999\/xlink)"|'http:\/\/www\.(?:w3\.org\/2000\/svg|w3\.org\/1999\/xlink)')/gi,
		"",
	);
	if (/<(?:script|foreignobject|iframe|frame|object|embed|link)\b/i.test(strippedNamespaces)) {
		throw new Error("Paid app icon.svg contains forbidden element");
	}
	if (/\son[a-z]+\s*=/i.test(strippedNamespaces)) {
		throw new Error("Paid app icon.svg must not contain inline event handlers");
	}
	if (/\b(?:https?:|javascript:)/i.test(strippedNamespaces)) {
		throw new Error("Paid app icon.svg must not contain external or script URLs");
	}
	assertSafeCssText(strippedNamespaces);

	if (typeof DOMParser !== "undefined") {
		const parser = new DOMParser();
		const doc = parser.parseFromString(svgText, "image/svg+xml");
		const root = doc.documentElement;
		if (!root || root.localName.toLowerCase() !== "svg") {
			throw new Error("Paid app icon.svg root element must be <svg>");
		}
		for (const el of doc.querySelectorAll("*")) {
			const tag = el.localName.toLowerCase();
			if (tag === "parsererror" || SVG_FORBIDDEN_TAGS.has(tag)) {
				throw new Error(`Paid app icon.svg contains invalid element <${tag}>`);
			}
			if (tag === "style") {
				assertSafeCssText(el.textContent ?? "");
			}
			for (const attr of Array.from(el.attributes)) {
				const attrName = attr.name.toLowerCase();
				if (attrName.startsWith("on")) {
					throw new Error("Paid app icon.svg must not contain inline event handlers");
				}
				if (attrName === "style") {
					assertSafeCssText(attr.value);
				}
				if (SVG_URL_ATTRS.has(attrName) && !isAllowedInlineUri(attr.value)) {
					throw new Error("Paid app icon.svg must not reference external URLs");
				}
			}
		}
	}
}

function findEocdOffset(bytes: Uint8Array, view: DataView): number {
	const minOffset = Math.max(0, bytes.byteLength - EOCD_MIN_BYTES - MAX_EOCD_COMMENT_BYTES);
	for (let offset = bytes.byteLength - EOCD_MIN_BYTES; offset >= minOffset; offset -= 1) {
		if (view.getUint32(offset, true) === EOCD_SIG) {
			const commentLength = view.getUint16(offset + 20, true);
			if (offset + EOCD_MIN_BYTES + commentLength === bytes.byteLength) {
				return offset;
			}
		}
	}
	throw new Error("Paid app artifact is not a valid ZIP archive");
}

function validateRegularEntryAttributes(madeBy: number, extAttr: number, name: string): void {
	const osCode = madeBy >>> 8;
	const unixModeType = (extAttr >>> 16) & UNIX_FILE_TYPE_MASK;
	if (osCode === UNIX_MADE_BY_OS) {
		if (unixModeType !== UNIX_REGULAR_FILE) {
			throw new Error(`Paid app ZIP entry is not a regular file: ${name}`);
		}
		return;
	}
	if ((extAttr & DOS_DIR_ATTR) !== 0 || (extAttr & DOS_REPARSE_ATTR) !== 0) {
		throw new Error(`Paid app ZIP entry is not a regular file: ${name}`);
	}
	if (unixModeType !== 0 && unixModeType !== UNIX_REGULAR_FILE) {
		throw new Error(`Paid app ZIP entry is not a regular file: ${name}`);
	}
}

function inspectZipStructure(bytes: Uint8Array): Map<AtlasEntryName, ParsedCentralEntry> {
	if (bytes.byteLength < EOCD_MIN_BYTES + 4) {
		throw new Error("Paid app artifact is not a valid ZIP archive");
	}
	const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
	if (view.getUint32(0, true) !== LFH_SIG) {
		throw new Error("Paid app artifact does not start with a valid ZIP header");
	}

	const eocdOffset = findEocdOffset(bytes, view);
	const diskNumber = view.getUint16(eocdOffset + 4, true);
	const cdStartDisk = view.getUint16(eocdOffset + 6, true);
	const entriesOnDisk = view.getUint16(eocdOffset + 8, true);
	const totalEntries = view.getUint16(eocdOffset + 10, true);
	const cdSize = view.getUint32(eocdOffset + 12, true);
	const cdOffset = view.getUint32(eocdOffset + 16, true);

	if (
		diskNumber !== 0 ||
		cdStartDisk !== 0 ||
		entriesOnDisk !== totalEntries ||
		totalEntries === 0xffff ||
		cdSize === 0xffffffff ||
		cdOffset === 0xffffffff
	) {
		throw new Error("Paid app ZIP multi-disk or ZIP64 archives are not allowed");
	}
	if (totalEntries !== PAID_ATLAS_REQUIRED_ENTRIES.length) {
		throw new Error(
			`Paid app ZIP must contain exactly ${PAID_ATLAS_REQUIRED_ENTRIES.length} entries`,
		);
	}
	if (cdOffset === 0 || cdSize === 0 || cdOffset + cdSize !== eocdOffset) {
		throw new Error("Paid app ZIP central directory bounds are invalid");
	}

	const entries = new Map<AtlasEntryName, ParsedCentralEntry>();
	let cursor = cdOffset;
	let totalDeclaredUncomp = 0;

	for (let i = 0; i < totalEntries; i += 1) {
		if (cursor + 46 > eocdOffset || view.getUint32(cursor, true) !== CD_SIG) {
			throw new Error("Paid app ZIP central directory entry is corrupted");
		}
		const madeBy = view.getUint16(cursor + 4, true);
		const gpbf = view.getUint16(cursor + 8, true);
		const method = view.getUint16(cursor + 10, true);
		const crc = view.getUint32(cursor + 16, true);
		const compSize = view.getUint32(cursor + 20, true);
		const uncompSize = view.getUint32(cursor + 24, true);
		const nameLen = view.getUint16(cursor + 28, true);
		const extraLen = view.getUint16(cursor + 30, true);
		const commentLen = view.getUint16(cursor + 32, true);
		const diskStart = view.getUint16(cursor + 34, true);
		const extAttr = view.getUint32(cursor + 38, true);
		const lfhOffset = view.getUint32(cursor + 42, true);

		const nextCursor = cursor + 46 + nameLen + extraLen + commentLen;
		if (nextCursor > eocdOffset) {
			throw new Error("Paid app ZIP central directory entry exceeds bounds");
		}

		if (
			diskStart !== 0 ||
			compSize === 0xffffffff ||
			uncompSize === 0xffffffff ||
			lfhOffset === 0xffffffff
		) {
			throw new Error("Paid app ZIP64 or multi-disk entry is not allowed");
		}
		if ((gpbf & ~ALLOWED_GPBF_MASK) !== 0) {
			throw new Error("Paid app ZIP entry uses unsupported or encrypted flags");
		}
		if (method !== 0 && method !== 8) {
			throw new Error(`Paid app ZIP entry uses unsupported compression method: ${method}`);
		}

		const cdNameBytes = bytes.subarray(cursor + 46, cursor + 46 + nameLen);
		const name = decodeUtf8Strict(cdNameBytes, "entry-name");
		if (UNSAFE_NAME_CHAR_RE.test(name) || !REQUIRED_ENTRY_SET.has(name)) {
			throw new Error(`Paid app ZIP contains unexpected or unsafe entry: ${name}`);
		}
		const typedName = name as AtlasEntryName;
		if (entries.has(typedName)) {
			throw new Error(`Paid app ZIP contains duplicate entry: ${typedName}`);
		}
		validateRegularEntryAttributes(madeBy, extAttr, typedName);

		const maxEntryBytes = ENTRY_MAX_BYTES[typedName];
		if (uncompSize <= 0 || uncompSize > maxEntryBytes) {
			throw new Error(`Paid app ZIP entry size out of bounds: ${typedName}`);
		}
		totalDeclaredUncomp += uncompSize;
		if (totalDeclaredUncomp > PAID_ATLAS_MAX_UNZIPPED_BYTES) {
			throw new Error("Paid app ZIP total uncompressed size exceeds limit");
		}

		if (lfhOffset + 30 > cdOffset || view.getUint32(lfhOffset, true) !== LFH_SIG) {
			throw new Error(`Paid app ZIP local header is invalid: ${typedName}`);
		}
		const lfhGpbf = view.getUint16(lfhOffset + 6, true);
		const lfhMethod = view.getUint16(lfhOffset + 8, true);
		const lfhCrc = view.getUint32(lfhOffset + 14, true);
		const lfhCompSize = view.getUint32(lfhOffset + 18, true);
		const lfhUncompSize = view.getUint32(lfhOffset + 22, true);
		const lfhNameLen = view.getUint16(lfhOffset + 26, true);
		const lfhExtraLen = view.getUint16(lfhOffset + 28, true);
		const lfhDataStart = lfhOffset + 30 + lfhNameLen + lfhExtraLen;
		const lfhDataEnd = lfhDataStart + lfhCompSize;

		if (lfhDataEnd > cdOffset || lfhDataStart > cdOffset) {
			throw new Error(`Paid app ZIP local entry exceeds bounds: ${typedName}`);
		}
		const lfhNameBytes = bytes.subarray(lfhOffset + 30, lfhOffset + 30 + lfhNameLen);
		if (
			lfhGpbf !== gpbf ||
			lfhMethod !== method ||
			lfhCrc !== crc ||
			lfhCompSize !== compSize ||
			lfhUncompSize !== uncompSize ||
			!bytesEqual(lfhNameBytes, cdNameBytes)
		) {
			throw new Error(`Paid app ZIP header mismatch for entry: ${typedName}`);
		}

		entries.set(typedName, {
			name: typedName,
			gpbf,
			method,
			crc32: crc >>> 0,
			compSize,
			uncompSize,
			lfhOffset,
			dataEnd: lfhDataEnd,
		});
		cursor = nextCursor;
	}

	if (cursor !== eocdOffset) {
		throw new Error("Paid app ZIP central directory trailing bytes detected");
	}
	if (entries.size !== PAID_ATLAS_REQUIRED_ENTRIES.length) {
		throw new Error("Paid app ZIP is missing required entries");
	}

	const byOffset = Array.from(entries.values()).sort((a, b) => a.lfhOffset - b.lfhOffset);
	for (let i = 1; i < byOffset.length; i += 1) {
		if (byOffset[i].lfhOffset < byOffset[i - 1].dataEnd) {
			throw new Error("Paid app ZIP contains overlapping entry ranges");
		}
	}

	return entries;
}

/**
 * Extract and strictly validate the standalone `index.html` entry from a paid
 * `land.naia.llm-atlas` store ZIP archive.
 *
 * MUST be called AFTER outer size, SHA-256 digest, and Ed25519 signature
 * verification against the authenticated gateway entitlement grant in
 * `paid-app-artifact.ts`. The existing consumer then passes the returned HTML
 * string to `validateStandaloneHtmlArtifact` before mounting in a sandbox.
 */
export function extractVerifiedAtlasEntry(
	bytes: Uint8Array,
	grantManifest: Record<string, unknown>,
): string {
	if (!(bytes instanceof Uint8Array)) {
		throw new Error("Paid app artifact bytes must be a Uint8Array");
	}
	if (bytes.byteLength === 0 || bytes.byteLength > PAID_ATLAS_ZIP_MAX_BYTES) {
		throw new Error("Paid app ZIP archive size out of bounds");
	}
	const validatedGrant = validateManifestFields(grantManifest, "grant manifest");
	const expectedEntries = inspectZipStructure(bytes);

	const acceptedNames = new Set<string>();
	let unpacked: Record<string, Uint8Array>;
	try {
		unpacked = unzipSync(bytes, {
			filter(file) {
				if (!REQUIRED_ENTRY_SET.has(file.name) || acceptedNames.has(file.name)) {
					throw new Error(`Paid app ZIP contains unexpected entry: ${file.name}`);
				}
				const expected = expectedEntries.get(file.name as AtlasEntryName);
				if (!expected) {
					throw new Error(`Paid app ZIP contains unindexed entry: ${file.name}`);
				}
				const limit = ENTRY_MAX_BYTES[expected.name];
				if (
					file.originalSize === undefined ||
					file.originalSize !== expected.uncompSize ||
					file.originalSize > limit
				) {
					throw new Error(`Paid app ZIP entry size mismatch: ${expected.name}`);
				}
				acceptedNames.add(file.name);
				return true;
			},
		});
	} catch (err) {
		if (err instanceof Error && err.message.startsWith("Paid app ZIP")) {
			throw err;
		}
		throw new Error(
			`Paid app ZIP extraction failed: ${err instanceof Error ? err.message : String(err)}`,
		);
	}

	const extractedKeys = Object.keys(unpacked);
	if (
		extractedKeys.length !== PAID_ATLAS_REQUIRED_ENTRIES.length ||
		PAID_ATLAS_REQUIRED_ENTRIES.some((name) => !Object.prototype.hasOwnProperty.call(unpacked, name))
	) {
		throw new Error("Paid app ZIP extracted entries do not match required set");
	}

	const decoded = {} as Record<AtlasEntryName, string>;
	for (const name of PAID_ATLAS_REQUIRED_ENTRIES) {
		const entryBytes = unpacked[name];
		const expected = expectedEntries.get(name)!;
		if (
			entryBytes.byteLength !== expected.uncompSize ||
			entryBytes.byteLength <= 0 ||
			entryBytes.byteLength > ENTRY_MAX_BYTES[name]
		) {
			throw new Error(`Paid app ZIP decompressed size mismatch: ${name}`);
		}
		if (computeCrc32(entryBytes) !== expected.crc32) {
			throw new Error(`Paid app ZIP CRC-32 verification failed: ${name}`);
		}
		decoded[name] = decodeUtf8Strict(entryBytes, name);
	}

	let parsedManifest: unknown;
	try {
		parsedManifest = JSON.parse(decoded["app.json"]);
	} catch {
		throw new Error("Paid app app.json is not valid JSON");
	}
	const appManifest = validateManifestFields(parsedManifest, "app.json");
	if (!deepCanonicalEqual(appManifest, validatedGrant)) {
		throw new Error("Paid app app.json does not match authenticated grant manifest");
	}

	validateIconSvg(decoded["icon.svg"]);

	const html = decoded["index.html"];
	if (!/<!doctype\s+html\b/i.test(html) && !/<html\b/i.test(html)) {
		throw new Error("Paid app index.html is not a valid HTML document");
	}
	return html;
}
