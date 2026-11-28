import { inflateSync, strFromU8, strToU8, unzipSync, zipSync } from "fflate";

/**
 * HWP5/HWPX reading path for the personal AX dashboard.
 *
 * Students select a real HWP5 original in the browser; its bytes are stored
 * verbatim in personal OPFS (`uploadAxFile`) and re-read with
 * `readAxFileBytes`. This module turns those preserved bytes into reviewable
 * Markdown (body paragraphs + attachment table rows) for the Naia document
 * tools, and fills an approved Markdown file back into a submission HWPX
 * form saved as a separate `.hwpx` file.
 *
 * Binary formats are parsed record by record (HWP5) or entry by entry
 * (HWPX). Raw bytes are never decoded as text and no expected strings are
 * hard-coded: every returned string comes from the parsed document.
 */

export type AxHwpKind = "hwp5" | "hwpx";

export interface AxHwpDocument {
	kind: AxHwpKind;
	paragraphs: string[];
	tables: string[][][];
	markdown: string;
}

export interface AxHwpxFillResult {
	bytes: Uint8Array;
	replacements: number;
}

const HWP5_SIGNATURE = "HWP Document File";
const HWPX_MIMETYPE = "application/hwp+zip";

// HWP5 on-disk record tags (HWPTAG_BEGIN 0x10 + spec tag number).
const HWP5_PARA_HEADER = 66;
const HWP5_PARA_TEXT = 67;
const HWP5_TABLE = 77;
const HWP5_LIST_HEADER = 72;

// ParaText control characters occupying a single WCHAR unit.
const HWP5_SINGLE_UNIT_CONTROLS = new Set([0x00, 0x0a, 0x0d, 0x18, 0x1e, 0x1f]);

const OLE_SIGNATURE = [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1];

/** Detect the Hangul format from magic bytes only, never from the filename. */
export function detectAxHwpKind(bytes: Uint8Array): AxHwpKind | "unknown" {
	if (
		bytes.length >= 8 &&
		OLE_SIGNATURE.every((expected, index) => (bytes[index] ?? -1) === expected)
	) {
		// OLE compound file (HWP5 starts with the OLE header; the
		// "HWP Document File" signature is verified inside FileHeader).
		return "hwp5";
	}
	if (
		bytes.length >= 4 &&
		bytes[0] === 0x50 &&
		bytes[1] === 0x4b &&
		bytes[2] === 0x03 &&
		bytes[3] === 0x04
	) {
		return "hwpx";
	}
	return "unknown";
}

function failUnsupported(reason: string): never {
	throw new Error(`ax_hwp_unsupported: ${reason}`);
}

function unescapeXmlEntities(text: string): string {
	return text
		.replaceAll("&lt;", "<")
		.replaceAll("&gt;", ">")
		.replaceAll("&quot;", '"')
		.replaceAll("&apos;", "'")
		.replaceAll("&amp;", "&");
}

function escapeXmlText(text: string): string {
	return text
		.replaceAll("&", "&amp;")
		.replaceAll("<", "&lt;")
		.replaceAll(">", "&gt;")
		.replaceAll('"', "&quot;");
}

/**
 * Scan a well-formed XML string for top-level `<tag ...>...</tag>` blocks,
 * counting nested blocks of the same tag so nested paragraphs inside table
 * cells do not split a body paragraph.
 */
function scanTopLevelBlocks(xml: string, tag: string): string[] {
	const blocks: string[] = [];
	const openRe = new RegExp(`<${tag}(?=[\\s/>])`, "g");
	const closeTag = `</${tag}>`;
	let match: RegExpExecArray | null;
	const opens: number[] = [];
	openRe.lastIndex = 0;
	while ((match = openRe.exec(xml)) !== null) {
		opens.push(match.index);
	}
	if (opens.length === 0) return blocks;
	const ranked = opens.slice().sort((a, b) => a - b);
	const consumed = new Array<boolean>(ranked.length).fill(false);
	for (let i = 0; i < ranked.length; i++) {
		if (consumed[i]) continue;
		const start = ranked[i] ?? 0;
		const gt = xml.indexOf(">", start);
		if (gt < 0) break;
		if (xml[gt - 1] === "/") {
			consumed[i] = true;
			continue;
		}
		let depth = 1;
		let cursor = gt + 1;
		const strictOpen = new RegExp(`<${tag}(?=[\\s/>])`, "g");
		while (depth > 0) {
			strictOpen.lastIndex = cursor;
			const openHit = strictOpen.exec(xml);
			const nextOpen = openHit ? openHit.index : -1;
			const nextClose = xml.indexOf(closeTag, cursor);
			if (nextClose < 0) {
				cursor = xml.length;
				break;
			}
			if (nextOpen >= 0 && nextOpen < nextClose) {
				const openEnd = xml.indexOf(">", nextOpen);
				if (openEnd >= 0 && xml[openEnd - 1] !== "/") depth += 1;
				cursor = openEnd + 1;
			} else {
				depth -= 1;
				cursor = nextClose + closeTag.length;
			}
		}
		for (let j = i + 1; j < ranked.length; j++) {
			if ((ranked[j] ?? Infinity) < cursor) consumed[j] = true;
		}
		blocks.push(xml.slice(start, cursor));
	}
	return blocks;
}

/** Concatenate every `<hp:t>...</hp:t>` (or self-closing `<hp:t/>`) inside a fragment. */
function collectHpText(fragment: string): string {
	let out = "";
	const re = /<hp:t(?:\s[^>]*)?\/>|<hp:t(?:\s[^>]*)?>([^<]*)<\/hp:t>/g;
	let match: RegExpExecArray | null;
	while ((match = re.exec(fragment)) !== null) {
		if (match[1] !== undefined) out += unescapeXmlEntities(match[1]);
	}
	return out;
}

function markdownTableRow(cells: string[]): string {
	return `| ${cells.join(" | ")} |`;
}

/** Render paragraphs + tables as Markdown. The first paragraph is the title. */
export function axHwpToMarkdown(paragraphs: string[], tables: string[][][]): string {
	const lines: string[] = [];
	if (paragraphs.length > 0) {
		lines.push(`# ${paragraphs[0]}`);
		lines.push("");
		for (const rest of paragraphs.slice(1)) {
			lines.push(rest);
			lines.push("");
		}
	}
	for (const table of tables) {
		if (table.length === 0) continue;
		const width = Math.max(...table.map((row) => row.length));
		table.forEach((row, index) => {
			const padded = [...row];
			while (padded.length < width) padded.push("");
			lines.push(markdownTableRow(padded));
			if (index === 0) {
				lines.push(markdownTableRow(new Array<string>(width).fill("---")));
			}
		});
		lines.push("");
	}
	while (lines.length > 0 && lines[lines.length - 1] === "") lines.pop();
	return `${lines.join("\n")}\n`;
}

/** Parse one HWPX section XML into body paragraphs and tables. */
function parseHwpxSection(xml: string): { paragraphs: string[]; tables: string[][][] } {
	const paragraphs: string[] = [];
	const tables: string[][][] = [];
	for (const block of scanTopLevelBlocks(xml, "hp:p")) {
		if (block.includes("<hp:tbl")) continue;
		const text = collectHpText(block);
		if (text) paragraphs.push(text);
	}
	for (const tbl of scanTopLevelBlocks(xml, "hp:tbl")) {
		const rows: string[][] = [];
		for (const tr of scanTopLevelBlocks(tbl, "hp:tr")) {
			const cells: string[] = [];
			for (const tc of scanTopLevelBlocks(tr, "hp:tc")) {
				cells.push(collectHpText(tc));
			}
			if (cells.length > 0) rows.push(cells);
		}
		if (rows.length > 0) tables.push(rows);
	}
	return { paragraphs, tables };
}

/** Extract body paragraphs + tables from HWPX (ZIP) bytes. */
function extractHwpx(bytes: Uint8Array): AxHwpDocument {
	let entries: Record<string, Uint8Array>;
	try {
		entries = unzipSync(bytes);
	} catch {
		failUnsupported("hwpx zip entries unreadable");
	}
	const names = Object.keys(entries ?? {});
	const mimetype = entries?.["mimetype"];
	if (!mimetype || strFromU8(mimetype) !== HWPX_MIMETYPE) {
		failUnsupported("hwpx mimetype entry missing or wrong");
	}
	const sectionNames = names
		.filter((name) => /^Contents\/section\d+\.xml$/.test(name))
		.sort();
	if (sectionNames.length === 0) {
		failUnsupported("hwpx has no Contents/sectionN.xml");
	}
	const paragraphs: string[] = [];
	const tables: string[][][] = [];
	for (const name of sectionNames) {
		const sectionBytes = entries?.[name];
		if (!sectionBytes) continue;
		const { paragraphs: paras, tables: tbls } = parseHwpxSection(
			strFromU8(sectionBytes),
		);
		paragraphs.push(...paras);
		tables.push(...tbls);
	}
	return { kind: "hwpx", paragraphs, tables, markdown: axHwpToMarkdown(paragraphs, tables) };
}

// ─── HWP5 (OLE compound file) reading ────────────────────────────────────────

interface CfbDirEntry {
	name: string;
	type: number;
	left: number;
	right: number;
	child: number;
	start: number;
	size: number;
}

interface CfbVolume {
	sectorSize: number;
	miniSectorSize: number;
	miniCutoff: number;
	fat: number[];
	miniFat: number[];
	miniStream: Uint8Array;
	entries: CfbDirEntry[];
}

function readI32LE(view: DataView, offset: number): number {
	return view.getInt32(offset, true);
}

function readU32LE(view: DataView, offset: number): number {
	return view.getUint32(offset, true);
}

function decodeEntryName(bytes: Uint8Array, offset: number, charCount: number): string {
	let out = "";
	const limit = Math.min(charCount, 32);
	for (let i = 0; i < limit; i++) {
		const lo = bytes[offset + i * 2] ?? 0;
		const hi = bytes[offset + i * 2 + 1] ?? 0;
		const code = lo | (hi << 8);
		if (code === 0) break;
		out += String.fromCharCode(code);
	}
	return out;
}

/** Parse the OLE header, FAT, miniFAT, mini stream and directory. */
function parseCfbVolume(file: Uint8Array): CfbVolume {
	const view = new DataView(file.buffer, file.byteOffset, file.length);
	const sectorSize = 1 << view.getUint16(30, true);
	const miniSectorSize = 1 << view.getUint16(32, true);
	const firstDirSector = readI32LE(view, 48);
	const miniCutoff = readU32LE(view, 56);
	const firstMiniFatSector = readI32LE(view, 60);
	const firstDiFatSector = readI32LE(view, 68);
	const diFatCount = readU32LE(view, 72);

	const fatSectorIds: number[] = [];
	for (let i = 0; i < 109; i++) {
		const id = readI32LE(view, 76 + i * 4);
		if (id >= 0) fatSectorIds.push(id);
	}
	let diFatSector = firstDiFatSector;
	for (let n = 0; n < diFatCount && diFatSector >= 0; n++) {
		const offset = 512 + diFatSector * sectorSize;
		const words = sectorSize / 4;
		for (let i = 0; i < words - 1; i++) {
			const id = readI32LE(view, offset + i * 4);
			if (id >= 0) fatSectorIds.push(id);
		}
		diFatSector = readI32LE(view, offset + (words - 1) * 4);
	}

	const fat: number[] = [];
	for (const id of fatSectorIds) {
		const offset = 512 + id * sectorSize;
		for (let i = 0; i < sectorSize / 4; i++) {
			fat.push(readI32LE(view, offset + i * 4));
		}
	}

	const readFatChain = (start: number): Uint8Array[] => {
		const parts: Uint8Array[] = [];
		let sector = start;
		while (sector >= 0) {
			const offset = 512 + sector * sectorSize;
			parts.push(file.subarray(offset, offset + sectorSize));
			sector = fat[sector] ?? -2;
		}
		return parts;
	};

	const miniFat: number[] = [];
	if (firstMiniFatSector >= 0) {
		for (const part of readFatChain(firstMiniFatSector)) {
			const partView = new DataView(part.buffer, part.byteOffset, part.length);
			for (let i = 0; i + 4 <= part.length; i += 4) {
				miniFat.push(partView.getInt32(i, true));
			}
		}
	}

	const dirBytes = (() => {
		const parts = readFatChain(firstDirSector);
		const total = parts.reduce((sum, part) => sum + part.length, 0);
		const merged = new Uint8Array(total);
		let at = 0;
		for (const part of parts) {
			merged.set(part, at);
			at += part.length;
		}
		return merged;
	})();

	const entries: CfbDirEntry[] = [];
	for (let offset = 0; offset + 128 <= dirBytes.length; offset += 128) {
		const entryView = new DataView(dirBytes.buffer, dirBytes.byteOffset + offset, 128);
		const nameLen = entryView.getUint16(64, true);
		entries.push({
			name: decodeEntryName(dirBytes, offset, Math.max(0, Math.floor(nameLen / 2) - 1)),
			type: dirBytes[offset + 66] ?? 0,
			left: entryView.getInt32(68, true),
			right: entryView.getInt32(72, true),
			child: entryView.getInt32(76, true),
			start: entryView.getInt32(116, true),
			size: entryView.getUint32(120, true),
		});
	}

	const root = entries[0];
	const miniStream = (() => {
		if (!root || root.start < 0 || root.size <= 0) return new Uint8Array(0);
		const out = new Uint8Array(root.size);
		let written = 0;
		let sector = root.start;
		while (sector >= 0 && written < root.size) {
			const offset = 512 + sector * sectorSize;
			const chunk = Math.min(sectorSize, root.size - written);
			out.set(file.subarray(offset, offset + chunk), written);
			written += chunk;
			sector = fat[sector] ?? -2;
		}
		return out;
	})();

	return { sectorSize, miniSectorSize, miniCutoff, fat, miniFat, miniStream, entries };
}

/**
 * Find a stream by path (e.g. ["BodyText", "Section0"]) using the red-black
 * tree links (left/right/child) of each directory storage.
 */
function findCfbStream(volume: CfbVolume, pathParts: string[]): CfbDirEntry | null {
	let storageChild = volume.entries[0]?.child ?? -1;
	for (let depth = 0; depth < pathParts.length; depth++) {
		const want = (pathParts[depth] ?? "").toLowerCase();
		const stack: number[] = [storageChild];
		const seen = new Set<number>();
		let found = -1;
		while (stack.length > 0) {
			const id = stack.pop() ?? -1;
			if (id < 0 || seen.has(id)) continue;
			seen.add(id);
			const entry = volume.entries[id];
			if (!entry) continue;
			if (entry.name.toLowerCase() === want) {
				found = id;
				break;
			}
			if (entry.left >= 0) stack.push(entry.left);
			if (entry.right >= 0) stack.push(entry.right);
		}
		if (found < 0) return null;
		const entry = volume.entries[found];
		if (!entry) return null;
		if (depth === pathParts.length - 1) {
			return entry.type === 2 ? entry : null;
		}
		if (entry.type !== 1) return null;
		storageChild = entry.child;
	}
	return null;
}

/** Read a full stream following the FAT chain (or the miniFAT chain). */
function readCfbStream(file: Uint8Array, volume: CfbVolume, entry: CfbDirEntry): Uint8Array {
	const out = new Uint8Array(entry.size);
	let written = 0;
	if (entry.size < volume.miniCutoff) {
		let sector = entry.start;
		while (sector >= 0 && written < entry.size) {
			const offset = sector * volume.miniSectorSize;
			const chunk = Math.min(volume.miniSectorSize, entry.size - written);
			out.set(volume.miniStream.subarray(offset, offset + chunk), written);
			written += chunk;
			sector = volume.miniFat[sector] ?? -2;
		}
		return out;
	}
	let sector = entry.start;
	while (sector >= 0 && written < entry.size) {
		const offset = 512 + sector * volume.sectorSize;
		const chunk = Math.min(volume.sectorSize, entry.size - written);
		out.set(file.subarray(offset, offset + chunk), written);
		written += chunk;
		sector = volume.fat[sector] ?? -2;
	}
	return out;
}

interface Hwp5Record {
	tag: number;
	level: number;
	payload: Uint8Array;
}

function walkHwp5Records(section: Uint8Array): Hwp5Record[] {
	const records: Hwp5Record[] = [];
	const view = new DataView(section.buffer, section.byteOffset, section.length);
	let offset = 0;
	while (offset + 4 <= section.length) {
		const header = view.getUint32(offset, true);
		offset += 4;
		const tag = header & 0x3ff;
		const level = (header >> 10) & 0x3ff;
		let size = header >>> 20;
		if (size === 0xfff) {
			if (offset + 4 > section.length) break;
			size = view.getUint32(offset, true);
			offset += 4;
		}
		const payload = section.subarray(offset, offset + size);
		if (payload.length < size) break;
		offset += size;
		records.push({ tag, level, payload });
	}
	return records;
}

/** Decode one ParaText payload into plain text (control codes skipped). */
function decodeHwp5ParaText(payload: Uint8Array): string {
	const view = new DataView(payload.buffer, payload.byteOffset, payload.length);
	const unitCount = Math.floor(payload.length / 2);
	let out = "";
	let i = 0;
	while (i < unitCount) {
		const code = view.getUint16(i * 2, true);
		if (code <= 0x1f) {
			if (HWP5_SINGLE_UNIT_CONTROLS.has(code)) {
				if (code === 0x0a) out += "\n";
				i += 1;
			} else {
				i += 8;
			}
			continue;
		}
		out += String.fromCharCode(code);
		i += 1;
	}
	return out.replaceAll("\n", " ").trim();
}

/** Extract body paragraphs + tables from HWP5 (OLE) bytes. */
function extractHwp5(bytes: Uint8Array): AxHwpDocument {
	if (bytes.length < 512) failUnsupported("hwp5 file too small for OLE header");
	const volume = parseCfbVolume(bytes);

	const fileHeader = findCfbStream(volume, ["FileHeader"]);
	if (!fileHeader) failUnsupported("hwp5 FileHeader stream missing");
	const fileHeaderBytes = readCfbStream(bytes, volume, fileHeader);
	if (!strFromU8(fileHeaderBytes.subarray(0, 32)).startsWith(HWP5_SIGNATURE)) {
		failUnsupported("hwp5 signature mismatch");
	}
	const compressed = fileHeaderBytes.length >= 40 && (fileHeaderBytes[36] ?? 0) === 1;

	const bodyStorage = (() => {
		let storageChild = volume.entries[0]?.child ?? -1;
		const stack: number[] = [storageChild];
		const seen = new Set<number>();
		while (stack.length > 0) {
			const id = stack.pop() ?? -1;
			if (id < 0 || seen.has(id)) continue;
			seen.add(id);
			const entry = volume.entries[id];
			if (!entry) continue;
			if (entry.type === 1 && entry.name.toLowerCase() === "bodytext") return entry;
			if (entry.left >= 0) stack.push(entry.left);
			if (entry.right >= 0) stack.push(entry.right);
		}
		return null;
	})();
	if (!bodyStorage) failUnsupported("hwp5 BodyText storage missing");

	const sections: Uint8Array[] = [];
	for (let index = 0; ; index++) {
		const ref = findCfbStream(volume, ["BodyText", `Section${index}`]);
		if (!ref) break;
		let data = readCfbStream(bytes, volume, ref);
		if (compressed) {
			try {
				data = inflateSync(data);
			} catch {
				failUnsupported(`hwp5 section ${index} deflate failed`);
			}
		}
		sections.push(data);
	}
	if (sections.length === 0) failUnsupported("hwp5 has no BodyText sections");

	const paragraphs: string[] = [];
	const tables: string[][][] = [];
	let openTable: { rows: number; cols: number; grid: string[][] } | null = null;
	let openCell: { row: number; col: number; texts: string[] } | null = null;

	const flushCell = () => {
		if (openTable && openCell) {
			const text = openCell.texts.join(" ").trim();
			if (
				openCell.row < openTable.rows &&
				openCell.col < openTable.cols &&
				openTable.grid[openCell.row]?.[openCell.col] === ""
			) {
				const row = openTable.grid[openCell.row];
				if (row) row[openCell.col] = text;
			}
		}
		openCell = null;
	};
	const flushTable = () => {
		flushCell();
		if (openTable) {
			tables.push(openTable.grid);
			openTable = null;
		}
	};

	for (const section of sections) {
		for (const record of walkHwp5Records(section)) {
			if (record.tag === HWP5_PARA_HEADER && record.level === 0) {
				flushTable();
				continue;
			}
			if (record.tag === HWP5_TABLE && record.level === 2) {
				flushTable();
				const payloadView = new DataView(
					record.payload.buffer,
					record.payload.byteOffset,
					record.payload.length,
				);
				const rows = record.payload.length >= 6 ? payloadView.getUint16(4, true) : 0;
				const cols = record.payload.length >= 8 ? payloadView.getUint16(6, true) : 0;
				if (rows > 0 && cols > 0 && rows <= 256 && cols <= 64) {
					openTable = {
						rows,
						cols,
						grid: Array.from({ length: rows }, () => new Array<string>(cols).fill("")),
					};
				}
				continue;
			}
			if (record.tag === HWP5_LIST_HEADER && record.level === 2 && openTable) {
				flushCell();
				const payloadView = new DataView(
					record.payload.buffer,
					record.payload.byteOffset,
					record.payload.length,
				);
				const col = record.payload.length >= 10 ? payloadView.getUint16(8, true) : 0;
				const row = record.payload.length >= 12 ? payloadView.getUint16(10, true) : 0;
				openCell = { row, col, texts: [] };
				continue;
			}
			if (record.tag === HWP5_PARA_TEXT) {
				const text = decodeHwp5ParaText(record.payload);
				if (record.level === 3 && openCell) {
					if (text) openCell.texts.push(text);
				} else if (record.level === 1 && !openTable) {
					if (text) paragraphs.push(text);
				}
			}
		}
		flushTable();
	}
	return { kind: "hwp5", paragraphs, tables, markdown: axHwpToMarkdown(paragraphs, tables) };
}

/** Extract a Hangul document from raw bytes by magic-byte detection. */
export function extractAxHwpDocument(bytes: Uint8Array): AxHwpDocument {
	const kind = detectAxHwpKind(bytes);
	if (kind === "hwp5") return extractHwp5(bytes);
	if (kind === "hwpx") return extractHwpx(bytes);
	failUnsupported("not a Hangul (HWP/HWPX) document");
}

// ─── Submission HWPX fill from approved Markdown ─────────────────────────────

/** Parse Markdown `| key | value |` tables into key→value rows (header skipped). */
export function parseAxMarkdownTableRows(markdown: string): string[][] {
	const body: string[][] = [];
	let firstInBlock = true;
	for (const line of markdown.split(/\r?\n/)) {
		const trimmed = line.trim();
		if (!trimmed.startsWith("|")) {
			firstInBlock = true;
			continue;
		}
		const cells = trimmed
			.replace(/^\||\|$/g, "")
			.split("|")
			.map((cell) => cell.trim());
		if (cells.every((cell) => /^:?-+:?$/.test(cell))) continue;
		if (firstInBlock) {
			firstInBlock = false;
			continue;
		}
		if (cells.length >= 2) body.push(cells);
	}
	return body;
}

function replaceCellText(tcBlock: string, value: string): string {
	const escaped = escapeXmlText(value);
	let used = false;
	return tcBlock.replace(/<hp:t(?:\s[^>]*)?\/>|<hp:t(?:\s[^>]*)?>([^<]*)<\/hp:t>/g, (match) => {
		const openEnd = match.indexOf(">");
		const openRaw = match.slice(0, openEnd);
		const open = openRaw.endsWith("/") ? `${openRaw.slice(0, -1)}>` : `${openRaw}>`;
		if (!used) {
			used = true;
			return `${open}${escaped}</hp:t>`;
		}
		return `${open}</hp:t>`;
	});
}

/**
 * Fill a submission HWPX template with values from an approved Markdown
 * file. Rows are matched by their first cell (item key); only cells whose
 * value differs are rewritten. Template rows, columns, Korean text and all
 * other bytes stay untouched. Returns the new `.hwpx` bytes plus the number
 * of rewritten cells.
 */
export function fillAxHwpxFromMarkdown(
	templateBytes: Uint8Array,
	markdown: string,
): AxHwpxFillResult {
	if (detectAxHwpKind(templateBytes) !== "hwpx") {
		failUnsupported("submission template is not an HWPX document");
	}
	const values = new Map<string, string>();
	for (const row of parseAxMarkdownTableRows(markdown)) {
		const key = row[0] ?? "";
		const value = row.slice(1).join(" | ");
		if (key && !values.has(key)) values.set(key, value);
	}
	let entries: Record<string, Uint8Array>;
	try {
		entries = unzipSync(templateBytes);
	} catch {
		failUnsupported("hwpx template zip entries unreadable");
	}
	const names = Object.keys(entries ?? {});
	let replacements = 0;
	const updated: Record<string, Uint8Array> = {};
	for (const name of names) {
		const data = entries?.[name];
		if (!data) continue;
		if (!/^Contents\/section\d+\.xml$/.test(name)) {
			updated[name] = data;
			continue;
		}
		let xml = strFromU8(data);
		for (const tbl of scanTopLevelBlocks(xml, "hp:tbl")) {
			let newTbl = tbl;
			for (const tr of scanTopLevelBlocks(tbl, "hp:tr")) {
				const cells = scanTopLevelBlocks(tr, "hp:tc");
				if (cells.length < 2) continue;
				const key = collectHpText(cells[0] ?? "");
				const current = collectHpText(cells[1] ?? "");
				const wanted = values.get(key);
				if (wanted === undefined || wanted === current) continue;
				const replaced = replaceCellText(cells[1] ?? "", wanted);
				newTbl = newTbl.replace(cells[1] ?? "", replaced);
				replacements += 1;
			}
			if (newTbl !== tbl) {
				xml = xml.replace(tbl, newTbl);
			}
		}
		updated[name] = strToU8(xml);
	}
	const ordered: Record<string, Uint8Array | [Uint8Array, { level: number }]> = {};
	for (const name of names) {
		const data = updated[name];
		if (!data) continue;
		ordered[name] = name === "mimetype" ? [data, { level: 0 }] : data;
	}
	return { bytes: zipSync(ordered), replacements };
}



