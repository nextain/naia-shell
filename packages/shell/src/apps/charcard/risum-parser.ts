import { Logger } from "../../lib/logger";
import type { NormalizedLorebookEntry } from "./card-parser";

const TAG = "RisumParser";

export const MAX_RISUM_FILE_BYTES = 512 * 1024 * 1024;
export const MAX_RISUM_JSON_BYTES = 8 * 1024 * 1024;
export const MAX_RISUM_LOREBOOK_ENTRIES = 1000;
export const MAX_RISUM_ASSETS = 500;
export const MAX_RISUM_SINGLE_ASSET_BYTES = 10 * 1024 * 1024;

export type RisumParseErrorCode =
	| "RISUM_FILE_TOO_LARGE"
	| "RISUM_INVALID_HEADER"
	| "RISUM_UNSUPPORTED_VERSION"
	| "RISUM_TRUNCATED"
	| "RISUM_JSON_TOO_LARGE"
	| "RISUM_INVALID_JSON"
	| "RISUM_INVALID_MODULE"
	| "RISUM_TOO_MANY_LOREBOOK_ENTRIES"
	| "RISUM_TOO_MANY_ASSETS"
	| "RISUM_ASSET_TOO_LARGE";

export interface StrippedExecutableField {
	field: string;
	count: number;
}

export interface RisumAssetDescriptor {
	index: number;
	name: string;
	ext: string;
	mimeType: string;
	byteLength: number;
}

export interface RisumSkippedAsset {
	index: number;
	name: string;
	byteLength: number;
}

export interface ParsedRisumModule {
	id: string;
	name: string;
	description: string;
	namespace: string;
	lowLevelAccessRequested: boolean;
	lorebook: NormalizedLorebookEntry[];
	assets: RisumAssetDescriptor[];
	skippedOversizedAssets: RisumSkippedAsset[];
	strippedExecutableFields: StrippedExecutableField[];
}

export interface ParseRisumOptions {
	decodeMainPayload?: (raw: Uint8Array) => Uint8Array;
}

export type RisumParseResult =
	| { ok: true; module: ParsedRisumModule }
	| { ok: false; code: RisumParseErrorCode; detail?: string };

const RISUM_BINARY_MAGIC = 0x6f;
const RISUM_SUPPORTED_VERSION = 0x00;
const RISUM_MARKER_EOF = 0x00;
const RISUM_MARKER_ASSET = 0x01;

const EXECUTABLE_FIELD_CANONICAL: Record<string, string> = {
	regex: "regex",
	triggerscript: "triggerscript",
	customscripts: "customScripts",
	lua: "lua",
	cjs: "cjs",
	backgroundembedding: "backgroundEmbedding",
	script: "script",
	scripts: "scripts",
	externalimports: "externalImports",
};

const EXT_TO_MIME: Record<string, string> = {
	png: "image/png",
	jpg: "image/jpeg",
	jpeg: "image/jpeg",
	webp: "image/webp",
	gif: "image/gif",
	avif: "image/avif",
	svg: "image/svg+xml",
	mp3: "audio/mpeg",
	ogg: "audio/ogg",
	wav: "audio/wav",
	flac: "audio/flac",
	m4a: "audio/mp4",
	mp4: "video/mp4",
	webm: "video/webm",
};

function isPlainRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function asString(value: unknown): string {
	return typeof value === "string" ? value : "";
}

function asNumber(value: unknown, fallback: number): number {
	return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

function asBoolean(value: unknown, fallback: boolean): boolean {
	return typeof value === "boolean" ? value : fallback;
}

function parseKeywords(value: unknown): string[] {
	if (Array.isArray(value)) {
		const out: string[] = [];
		for (const item of value) {
			if (typeof item === "string") {
				const trimmed = item.trim();
				if (trimmed.length > 0) out.push(trimmed);
			}
		}
		return out;
	}
	if (typeof value === "string") {
		return value
			.split(",")
			.map((part) => part.trim())
			.filter((part) => part.length > 0);
	}
	return [];
}

function countExecutableValue(value: unknown): number {
	if (Array.isArray(value)) {
		return value.length;
	}
	if (typeof value === "string") {
		return value.trim().length > 0 ? 1 : 0;
	}
	if (isPlainRecord(value)) {
		return Object.keys(value).length > 0 ? 1 : 0;
	}
	return 0;
}

/**
 * Traverses an untrusted parsed JSON tree and reports any executable/script-like
 * fields without ever evaluating, compiling, or copying their contents.
 */
export function collectStrippedExecutableFields(
	root: unknown,
): StrippedExecutableField[] {
	const counts = new Map<string, number>();
	const seen = new Set<object>();

	const visit = (node: unknown): void => {
		if (typeof node !== "object" || node === null) return;
		if (seen.has(node)) return;
		seen.add(node);

		if (Array.isArray(node)) {
			for (const item of node) {
				visit(item);
			}
			return;
		}

		for (const [key, value] of Object.entries(
			node as Record<string, unknown>,
		)) {
			const canonical = EXECUTABLE_FIELD_CANONICAL[key.toLowerCase()];
			if (canonical !== undefined) {
				const count = countExecutableValue(value);
				if (count > 0) {
					counts.set(canonical, (counts.get(canonical) ?? 0) + count);
				}
				// Do not descend into stripped executable field values.
				continue;
			}
			visit(value);
		}
	};

	visit(root);

	const result: StrippedExecutableField[] = [];
	for (const [field, count] of counts.entries()) {
		result.push({ field, count });
	}
	return result;
}

function normalizeExt(rawExt: string, fallbackName: string): string {
	let ext = rawExt.trim().toLowerCase();
	if (ext.startsWith(".")) ext = ext.slice(1);
	if (!ext && fallbackName.includes(".")) {
		const idx = fallbackName.lastIndexOf(".");
		if (idx >= 0 && idx < fallbackName.length - 1) {
			ext = fallbackName
				.slice(idx + 1)
				.trim()
				.toLowerCase();
		}
	}
	return ext;
}

function mimeFromExt(ext: string, explicitMime?: string): string {
	const trimmedMime = explicitMime?.trim().toLowerCase() ?? "";
	if (trimmedMime.length > 0) return trimmedMime;
	return EXT_TO_MIME[ext] ?? "application/octet-stream";
}

function normalizeRisumLorebook(
	rawLorebook: unknown,
):
	| { ok: true; entries: NormalizedLorebookEntry[] }
	| { ok: false; code: "RISUM_TOO_MANY_LOREBOOK_ENTRIES" } {
	const rawEntries = Array.isArray(rawLorebook)
		? rawLorebook
		: isPlainRecord(rawLorebook)
			? Object.values(rawLorebook)
			: [];

	if (rawEntries.length > MAX_RISUM_LOREBOOK_ENTRIES) {
		return { ok: false, code: "RISUM_TOO_MANY_LOREBOOK_ENTRIES" };
	}

	const entries: NormalizedLorebookEntry[] = [];
	for (let i = 0; i < rawEntries.length; i++) {
		const item = rawEntries[i];
		if (!isPlainRecord(item)) continue;

		const keys = parseKeywords(item.keys ?? item.key);
		const secondaryKeys = parseKeywords(
			item.secondary_keys ?? item.keysecondary ?? item.secondkey,
		);
		const content = asString(item.content);
		const disabledFallback =
			typeof item.disable === "boolean"
				? !item.disable
				: typeof item.disabled === "boolean"
					? !item.disabled
					: true;
		const enabled = asBoolean(item.enabled, disabledFallback);
		const constant = asBoolean(
			item.constant,
			asBoolean(item.alwaysActive, false),
		);
		const insertionOrder = asNumber(
			item.insertion_order ?? item.insertorder ?? item.order,
			100,
		);
		const priority = asNumber(item.priority, 10);
		const name = asString(item.name);
		const comment = asString(item.comment);
		const id =
			typeof item.id === "string" || typeof item.id === "number"
				? String(item.id)
				: `entry-${i + 1}`;

		entries.push({
			id,
			name,
			comment,
			keys,
			secondary_keys: secondaryKeys,
			content,
			enabled,
			constant,
			insertion_order: insertionOrder,
			priority,
		});
	}

	return { ok: true, entries };
}

function normalizeRisumAssets(
	rawAssets: unknown,
	binaryAssetLengths: number[],
):
	| {
			ok: true;
			assets: RisumAssetDescriptor[];
			skippedOversizedAssets: RisumSkippedAsset[];
	  }
	| { ok: false; code: "RISUM_TOO_MANY_ASSETS" } {
	const metaList = Array.isArray(rawAssets) ? rawAssets : [];
	const totalCount = Math.max(metaList.length, binaryAssetLengths.length);

	if (totalCount > MAX_RISUM_ASSETS) {
		return { ok: false, code: "RISUM_TOO_MANY_ASSETS" };
	}

	const assets: RisumAssetDescriptor[] = [];
	const skippedOversizedAssets: RisumSkippedAsset[] = [];
	for (let i = 0; i < totalCount; i++) {
		const rawMeta = metaList[i];
		let name = `asset-${i}`;
		let ext = "";
		let explicitMime = "";
		let declaredByteLength = binaryAssetLengths[i] ?? 0;

		if (Array.isArray(rawMeta)) {
			const tupleName = asString(rawMeta[0]).trim();
			if (tupleName) name = tupleName;
			ext = normalizeExt(asString(rawMeta[2]), name);
		} else if (isPlainRecord(rawMeta)) {
			const objName = asString(rawMeta.name).trim();
			if (objName) name = objName;
			ext = normalizeExt(asString(rawMeta.ext), name);
			explicitMime = asString(rawMeta.mimeType ?? rawMeta.mime_type);
			if (
				binaryAssetLengths[i] === undefined &&
				typeof rawMeta.byteLength === "number" &&
				Number.isFinite(rawMeta.byteLength) &&
				rawMeta.byteLength >= 0
			) {
				declaredByteLength = Math.floor(rawMeta.byteLength);
			}
		}

		if (declaredByteLength > MAX_RISUM_SINGLE_ASSET_BYTES) {
			Logger.warn(TAG, "skipping oversized .risum asset", {
				index: i,
				name,
				byteLength: declaredByteLength,
				limit: MAX_RISUM_SINGLE_ASSET_BYTES,
			});
			skippedOversizedAssets.push({
				index: i,
				name,
				byteLength: declaredByteLength,
			});
			continue;
		}

		assets.push({
			index: i,
			name,
			ext,
			mimeType: mimeFromExt(ext, explicitMime),
			byteLength: declaredByteLength,
		});
	}

	return { ok: true, assets, skippedOversizedAssets };
}

function stripUtf8BomAndLeadingWhitespace(bytes: Uint8Array): Uint8Array {
	let start = 0;
	if (
		bytes.byteLength >= 3 &&
		bytes[0] === 0xef &&
		bytes[1] === 0xbb &&
		bytes[2] === 0xbf
	) {
		start = 3;
	}
	while (start < bytes.byteLength) {
		const b = bytes[start];
		if (b === 0x20 || b === 0x09 || b === 0x0a || b === 0x0d) {
			start++;
		} else {
			break;
		}
	}
	return start === 0 ? bytes : bytes.subarray(start);
}

export function parseRisumBytes(
	bytes: Uint8Array,
	options?: ParseRisumOptions,
): RisumParseResult {
	if (bytes.byteLength > MAX_RISUM_FILE_BYTES) {
		return {
			ok: false,
			code: "RISUM_FILE_TOO_LARGE",
			detail: `byteLength ${bytes.byteLength} exceeds ${MAX_RISUM_FILE_BYTES}`,
		};
	}
	if (bytes.byteLength === 0) {
		return { ok: false, code: "RISUM_INVALID_HEADER" };
	}

	let jsonPayloadBytes: Uint8Array;
	const binaryAssetLengths: number[] = [];

	if (bytes[0] === RISUM_BINARY_MAGIC) {
		if (bytes.byteLength < 2) {
			return { ok: false, code: "RISUM_TRUNCATED", detail: "missing version" };
		}
		if (bytes[1] !== RISUM_SUPPORTED_VERSION) {
			return {
				ok: false,
				code: "RISUM_UNSUPPORTED_VERSION",
				detail: `unsupported version byte 0x${bytes[1].toString(16)}`,
			};
		}
		if (bytes.byteLength < 6) {
			return {
				ok: false,
				code: "RISUM_TRUNCATED",
				detail: "missing main payload length",
			};
		}

		const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
		const mainLen = view.getUint32(2, true);
		if (mainLen > MAX_RISUM_JSON_BYTES) {
			return {
				ok: false,
				code: "RISUM_JSON_TOO_LARGE",
				detail: `mainLen ${mainLen} exceeds ${MAX_RISUM_JSON_BYTES}`,
			};
		}
		if (6 + mainLen > bytes.byteLength) {
			return {
				ok: false,
				code: "RISUM_TRUNCATED",
				detail: "main payload truncated",
			};
		}

		const rawMain = bytes.subarray(6, 6 + mainLen);
		if (options?.decodeMainPayload) {
			try {
				jsonPayloadBytes = options.decodeMainPayload(rawMain);
			} catch (err) {
				return {
					ok: false,
					code: "RISUM_INVALID_JSON",
					detail: err instanceof Error ? err.message : String(err),
				};
			}
			if (jsonPayloadBytes.byteLength > MAX_RISUM_JSON_BYTES) {
				return {
					ok: false,
					code: "RISUM_JSON_TOO_LARGE",
					detail: `decoded payload ${jsonPayloadBytes.byteLength} exceeds ${MAX_RISUM_JSON_BYTES}`,
				};
			}
		} else {
			jsonPayloadBytes = rawMain;
		}

		let offset = 6 + mainLen;
		let sawEof = false;
		while (offset < bytes.byteLength) {
			const marker = bytes[offset++];
			if (marker === RISUM_MARKER_EOF) {
				sawEof = true;
				break;
			}
			if (marker === RISUM_MARKER_ASSET) {
				if (binaryAssetLengths.length >= MAX_RISUM_ASSETS) {
					return {
						ok: false,
						code: "RISUM_TOO_MANY_ASSETS",
						detail: `asset count exceeds ${MAX_RISUM_ASSETS}`,
					};
				}
				if (offset + 4 > bytes.byteLength) {
					return {
						ok: false,
						code: "RISUM_TRUNCATED",
						detail: "missing asset length",
					};
				}
				const assetLen = view.getUint32(offset, true);
				offset += 4;
				if (offset + assetLen > bytes.byteLength) {
					return {
						ok: false,
						code: "RISUM_TRUNCATED",
						detail: "asset payload truncated",
					};
				}
				binaryAssetLengths.push(assetLen);
				offset += assetLen;
				continue;
			}
			return {
				ok: false,
				code: "RISUM_INVALID_HEADER",
				detail: `unexpected block marker 0x${marker.toString(16)}`,
			};
		}

		if (!sawEof) {
			return {
				ok: false,
				code: "RISUM_TRUNCATED",
				detail: "missing 0x00 EOF marker",
			};
		}
	} else {
		if (bytes.byteLength > MAX_RISUM_JSON_BYTES) {
			return {
				ok: false,
				code: "RISUM_JSON_TOO_LARGE",
				detail: `JSON byteLength ${bytes.byteLength} exceeds ${MAX_RISUM_JSON_BYTES}`,
			};
		}
		const trimmed = stripUtf8BomAndLeadingWhitespace(bytes);
		if (trimmed.byteLength === 0 || trimmed[0] !== 0x7b) {
			return {
				ok: false,
				code: "RISUM_INVALID_HEADER",
				detail: "expected binary 0x6f magic or UTF-8 JSON object",
			};
		}
		jsonPayloadBytes = trimmed;
	}

	let jsonText: string;
	try {
		jsonText = new TextDecoder("utf-8", { fatal: true }).decode(
			stripUtf8BomAndLeadingWhitespace(jsonPayloadBytes),
		);
	} catch (err) {
		return {
			ok: false,
			code: "RISUM_INVALID_JSON",
			detail: err instanceof Error ? err.message : String(err),
		};
	}

	let parsedRoot: unknown;
	try {
		parsedRoot = JSON.parse(jsonText);
	} catch (err) {
		return {
			ok: false,
			code: "RISUM_INVALID_JSON",
			detail: err instanceof Error ? err.message : String(err),
		};
	}

	if (!isPlainRecord(parsedRoot)) {
		return {
			ok: false,
			code: "RISUM_INVALID_MODULE",
			detail: "root payload must be a JSON object",
		};
	}

	let moduleObj: Record<string, unknown>;
	if (parsedRoot.type === "risuModule") {
		if (!isPlainRecord(parsedRoot.module)) {
			return {
				ok: false,
				code: "RISUM_INVALID_MODULE",
				detail: "risuModule wrapper missing module object",
			};
		}
		moduleObj = parsedRoot.module;
	} else {
		moduleObj = parsedRoot;
	}

	const name = asString(moduleObj.name).trim();
	if (!name) {
		return {
			ok: false,
			code: "RISUM_INVALID_MODULE",
			detail: "module.name is required",
		};
	}

	const lorebookCheck = normalizeRisumLorebook(moduleObj.lorebook);
	if (!lorebookCheck.ok) {
		return { ok: false, code: lorebookCheck.code };
	}

	const assetsCheck = normalizeRisumAssets(
		moduleObj.assets,
		binaryAssetLengths,
	);
	if (!assetsCheck.ok) {
		return { ok: false, code: assetsCheck.code };
	}

	const strippedExecutableFields = collectStrippedExecutableFields(parsedRoot);

	return {
		ok: true,
		module: {
			id: asString(moduleObj.id).trim(),
			name,
			description: asString(moduleObj.description),
			namespace: asString(moduleObj.namespace),
			lowLevelAccessRequested: moduleObj.lowLevelAccess === true,
			lorebook: lorebookCheck.entries,
			assets: assetsCheck.assets,
			skippedOversizedAssets: assetsCheck.skippedOversizedAssets,
			strippedExecutableFields,
		},
	};
}
