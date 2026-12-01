import { type Zippable, strFromU8, strToU8, unzipSync, zipSync } from "fflate";

/**
 * Pure-browser OOXML (.xlsx / .pptx) reader and writer using `fflate`.
 *
 * Supports the CEO document workflow:
 *   Input (.xlsx / .pptx) -> parse to reviewable Markdown -> export final (.xlsx / .pptx).
 * Zero external dependencies beyond `fflate`.
 */

const MAX_OFFICE_UNCOMPRESSED_BYTES = 10 * 1024 * 1024;
const MAX_OFFICE_ENTRIES = 2048;

export interface AxXlsxSheet {
	name: string;
	rows: string[][];
}

export interface AxXlsxSheetInput {
	name: string;
	rows: (string | number | null)[][];
}

export interface AxXlsxParsedDocument {
	sheets: AxXlsxSheet[];
	markdown: string;
}

export interface AxPptxSlide {
	index: number;
	title: string;
	bullets: string[];
	notes: string;
}

export type AxPptxThemeName = "navy" | "forest" | "warm" | "slate" | "minimal";

export interface AxPptxSlideInput {
	title: string;
	bullets: string[];
	notes?: string;
	subtitle?: string;
	layout?: "cover" | "content" | "cards" | string;
	theme?: string;
	backgroundColor?: string;
	titleColor?: string;
	textColor?: string;
	accentColor?: string;
	cardColor?: string;
}

export interface AxPptxBuildOptions {
	theme?: string;
	backgroundColor?: string;
	titleColor?: string;
	textColor?: string;
	accentColor?: string;
	cardColor?: string;
	layout?: string;
}

export interface AxPptxParsedDocument {
	slides: AxPptxSlide[];
	markdown: string;
}

// ─── ZIP & XML Helpers ───────────────────────────────────────────────────────

function assertZipMagic(bytes: Uint8Array): void {
	if (
		!(bytes instanceof Uint8Array) ||
		bytes.byteLength < 22 ||
		bytes[0] !== 0x50 ||
		bytes[1] !== 0x4b ||
		bytes[2] !== 0x03 ||
		bytes[3] !== 0x04
	) {
		throw new Error("ax_office_invalid_zip: input is not a valid ZIP archive");
	}
}

function assertSafeZipEntryName(name: string): void {
	if (
		!name ||
		name.startsWith("/") ||
		name.includes("\\") ||
		// biome-ignore lint/suspicious/noControlCharactersInRegex: reject control characters in ZIP entry names
		/[\u0000-\u001f\u007f]/.test(name)
	) {
		throw new Error(`ax_office_unsafe_zip_entry: "${name}"`);
	}
	const segments = name.split("/");
	for (const seg of segments) {
		if (seg === "..") {
			throw new Error(`ax_office_unsafe_zip_entry: path traversal in "${name}"`);
		}
	}
}

function safeUnzipOffice(bytes: Uint8Array): Record<string, Uint8Array> {
	assertZipMagic(bytes);
	let declaredTotal = 0;
	let entryCount = 0;
	let entries: Record<string, Uint8Array>;
	try {
		entries = unzipSync(bytes, {
			filter(file) {
				entryCount += 1;
				if (entryCount > MAX_OFFICE_ENTRIES) {
					throw new Error("ax_office_zip_too_many_entries");
				}
				assertSafeZipEntryName(file.name);
				if (
					file.originalSize > MAX_OFFICE_UNCOMPRESSED_BYTES ||
					declaredTotal + file.originalSize > MAX_OFFICE_UNCOMPRESSED_BYTES
				) {
					throw new Error("ax_office_zip_bomb: uncompressed size exceeds 10MB limit");
				}
				declaredTotal += file.originalSize;
				return true;
			},
		});
	} catch (err) {
		if (err instanceof Error && err.message.startsWith("ax_office_")) {
			throw err;
		}
		throw new Error(
			`ax_office_invalid_zip: ${err instanceof Error ? err.message : String(err)}`,
		);
	}

	let actualTotal = 0;
	for (const [name, data] of Object.entries(entries)) {
		assertSafeZipEntryName(name);
		actualTotal += data.byteLength;
		if (actualTotal > MAX_OFFICE_UNCOMPRESSED_BYTES) {
			throw new Error("ax_office_zip_bomb: uncompressed size exceeds 10MB limit");
		}
	}
	return entries;
}

function escapeXml(text: string): string {
	// Strip illegal XML 1.0 control chars except tab, LF, CR
	// biome-ignore lint/suspicious/noControlCharactersInRegex: strip illegal XML 1.0 control chars
	const cleaned = text.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, "");
	return cleaned
		.replaceAll("&", "&amp;")
		.replaceAll("<", "&lt;")
		.replaceAll(">", "&gt;")
		.replaceAll('"', "&quot;")
		.replaceAll("'", "&apos;");
}

function unescapeXml(text: string): string {
	return text.replace(
		/&(lt|gt|quot|apos|amp|#x[\da-fA-F]+|#\d+);/g,
		(full, entity: string) => {
			if (entity.startsWith("#")) {
				const body = entity.slice(1);
				const cp = body.startsWith("x") || body.startsWith("X")
					? Number.parseInt(body.slice(1), 16)
					: Number.parseInt(body, 10);
				if (!Number.isFinite(cp) || cp <= 0 || cp > 0x10ffff) return full;
				try {
					return String.fromCodePoint(cp);
				} catch {
					return full;
				}
			}
			switch (entity) {
				case "lt":
					return "<";
				case "gt":
					return ">";
				case "quot":
					return '"';
				case "apos":
					return "'";
				case "amp":
					return "&";
				default:
					return full;
			}
		},
	);
}

function parseXmlAttrs(openTag: string): Record<string, string> {
	const attrs: Record<string, string> = {};
	const attrRe = /([\w:.-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
	for (const match of openTag.matchAll(attrRe)) {
		const key = match[1];
		const val = match[2] ?? match[3] ?? "";
		attrs[key] = unescapeXml(val);
	}
	return attrs;
}

function resolveZipTarget(baseDir: string, target: string): string {
	const trimmed = target.trim();
	if (trimmed.startsWith("/")) {
		return trimmed.replace(/^\/+/, "");
	}
	const parts = baseDir ? baseDir.split("/").filter(Boolean) : [];
	for (const seg of trimmed.split("/")) {
		if (!seg || seg === ".") continue;
		if (seg === "..") {
			parts.pop();
		} else {
			parts.push(seg);
		}
	}
	return parts.join("/");
}

function columnLettersToIndex(letters: string): number {
	let idx = 0;
	const upper = letters.toUpperCase();
	for (let i = 0; i < upper.length; i += 1) {
		const code = upper.charCodeAt(i);
		if (code < 65 || code > 90) return -1;
		idx = idx * 26 + (code - 64);
	}
	return idx - 1;
}

function colIndexToLetters(index: number): string {
	let n = index + 1;
	let out = "";
	while (n > 0) {
		const rem = (n - 1) % 26;
		out = String.fromCharCode(65 + rem) + out;
		n = Math.floor((n - 1) / 26);
	}
	return out;
}

function escapeMarkdownCell(cell: string): string {
	return cell
		.replace(/\r?\n/g, "<br>")
		.replaceAll("|", "\\|");
}

function sanitizeSheetName(raw: string, fallbackIndex: number, used: Set<string>): string {
	const cleaned = raw
		.replace(/[:\\/?*[\]]/g, " ")
		.replace(/\s+/g, " ")
		.trim()
		.slice(0, 31);
	let base = cleaned || `Sheet${fallbackIndex}`;
	if (!used.has(base)) {
		used.add(base);
		return base;
	}
	let counter = 2;
	while (counter < 1000) {
		const suffix = `_${counter}`;
		const candidate = `${base.slice(0, 31 - suffix.length)}${suffix}`;
		if (!used.has(candidate)) {
			used.add(candidate);
			return candidate;
		}
		counter += 1;
	}
	base = `Sheet${fallbackIndex}_${Date.now() % 1000}`;
	used.add(base);
	return base;
}

// ─── XLSX Parsing & Generation ───────────────────────────────────────────────

function parseSharedStrings(xml: string): string[] {
	const result: string[] = [];
	const siRe = /<si(?:\s[^>]*)?>([\s\S]*?)<\/si>/g;
	const tRe = /<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g;
	for (const siMatch of xml.matchAll(siRe)) {
		const inner = siMatch[1] ?? "";
		let text = "";
		for (const tMatch of inner.matchAll(tRe)) {
			text += unescapeXml(tMatch[1] ?? "");
		}
		result.push(text);
	}
	return result;
}

function parseWorksheetRows(xml: string, sharedStrings: string[]): string[][] {
	const rows: string[][] = [];
	let maxCols = 0;

	const rowRe = /<row\b([^>]*)>([\s\S]*?)<\/row>/g;
	const cellRe = /<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g;
	const tRe = /<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g;

	for (const rowMatch of xml.matchAll(rowRe)) {
		const rowBody = rowMatch[2] ?? "";
		const rowCells: string[] = [];
		let nextCol = 0;

		for (const cellMatch of rowBody.matchAll(cellRe)) {
			const attrs = parseXmlAttrs(cellMatch[1] ?? "");
			const cellInner = cellMatch[2] ?? "";
			const ref = attrs.r ?? "";
			const colMatch = /^([A-Za-z]+)\d+$/.exec(ref);
			const colIdx = colMatch ? columnLettersToIndex(colMatch[1]) : nextCol;
			if (colIdx < 0) continue;

			while (rowCells.length < colIdx) {
				rowCells.push("");
			}
			nextCol = colIdx + 1;

			const cellType = attrs.t ?? "";
			let value = "";
			if (cellType === "inlineStr") {
				const isMatch = /<is(?:\s[^>]*)?>([\s\S]*?)<\/is>/.exec(cellInner);
				const isBody = isMatch ? isMatch[1] : cellInner;
				for (const tMatch of isBody.matchAll(tRe)) {
					value += unescapeXml(tMatch[1] ?? "");
				}
			} else {
				const vMatch = /<v(?:\s[^>]*)?>([\s\S]*?)<\/v>/.exec(cellInner);
				const rawV = vMatch ? vMatch[1] : "";
				if (cellType === "s") {
					const idx = Number.parseInt(rawV.trim(), 10);
					value = Number.isFinite(idx) ? (sharedStrings[idx] ?? "") : "";
				} else if (cellType === "b") {
					value = rawV.trim() === "1" ? "TRUE" : rawV.trim() === "0" ? "FALSE" : "";
				} else if (cellType === "str" || cellType === "e") {
					value = unescapeXml(rawV);
				} else {
					value = unescapeXml(rawV.trim());
				}
			}

			rowCells[colIdx] = value;
		}

		if (rowCells.length > maxCols) {
			maxCols = rowCells.length;
		}
		if (rowCells.length > 0) {
			rows.push(rowCells);
		}
	}

	// Pad all rows to consistent column width so empty trailing cells are never collapsed
	if (maxCols > 0) {
		for (const row of rows) {
			while (row.length < maxCols) {
				row.push("");
			}
		}
	}

	return rows;
}

function renderSheetsToMarkdown(sheets: AxXlsxSheet[]): string {
	const sections: string[] = [];
	for (const sheet of sheets) {
		const lines: string[] = [`## ${sheet.name}`, ""];
		if (sheet.rows.length === 0) {
			lines.push("(빈 시트)");
		} else {
			const width = Math.max(...sheet.rows.map((r) => r.length), 1);
			const normalizeRow = (r: string[]) =>
				Array.from({ length: width }, (_, i) => escapeMarkdownCell(r[i] ?? ""));
			const header = normalizeRow(sheet.rows[0]);
			lines.push(`| ${header.join(" | ")} |`);
			lines.push(`| ${Array.from({ length: width }, () => "---").join(" | ")} |`);
			for (let i = 1; i < sheet.rows.length; i += 1) {
				const cells = normalizeRow(sheet.rows[i]);
				lines.push(`| ${cells.join(" | ")} |`);
			}
		}
		sections.push(lines.join("\n"));
	}
	return sections.join("\n\n");
}

export function parseXlsxToMarkdown(bytes: Uint8Array): AxXlsxParsedDocument {
	const entries = safeUnzipOffice(bytes);
	const workbookBytes = entries["xl/workbook.xml"];
	if (!workbookBytes) {
		throw new Error("ax_office_invalid_xlsx: missing xl/workbook.xml");
	}
	const workbookXml = strFromU8(workbookBytes);

	// Parse relationships from xl/_rels/workbook.xml.rels
	const relMap = new Map<string, string>();
	const relsBytes = entries["xl/_rels/workbook.xml.rels"];
	if (relsBytes) {
		const relsXml = strFromU8(relsBytes);
		const relRe = /<Relationship\b([^>]*?)\/?>/g;
		for (const m of relsXml.matchAll(relRe)) {
			const attrs = parseXmlAttrs(m[1] ?? "");
			if (attrs.Id && attrs.Target) {
				relMap.set(attrs.Id, resolveZipTarget("xl", attrs.Target));
			}
		}
	}

	// Parse shared strings if present
	const sharedStringsBytes = entries["xl/sharedStrings.xml"];
	const sharedStrings = sharedStringsBytes
		? parseSharedStrings(strFromU8(sharedStringsBytes))
		: [];

	// Parse sheets in workbook order
	const sheets: AxXlsxSheet[] = [];
	const sheetTagRe = /<sheet\b([^>]*?)\/?>/g;
	let sheetIndex = 0;
	for (const m of workbookXml.matchAll(sheetTagRe)) {
		sheetIndex += 1;
		const attrs = parseXmlAttrs(m[1] ?? "");
		const name = attrs.name || `Sheet${sheetIndex}`;
		const relId = attrs["r:id"] || attrs.id || "";
		const targetPath =
			(relId ? relMap.get(relId) : undefined) ??
			`xl/worksheets/sheet${sheetIndex}.xml`;
		const sheetBytes = entries[targetPath];
		const rows = sheetBytes
			? parseWorksheetRows(strFromU8(sheetBytes), sharedStrings)
			: [];
		sheets.push({ name, rows });
	}

	if (sheets.length === 0) {
		throw new Error("ax_office_invalid_xlsx: no worksheets found in xl/workbook.xml");
	}

	return {
		sheets,
		markdown: renderSheetsToMarkdown(sheets),
	};
}

function buildWorksheetXml(rows: (string | number | null)[][]): string {
	const rowXmlParts: string[] = [];
	for (let rIdx = 0; rIdx < rows.length; rIdx += 1) {
		const row = rows[rIdx] ?? [];
		const rowNum = rIdx + 1;
		const cellParts: string[] = [];
		for (let cIdx = 0; cIdx < row.length; cIdx += 1) {
			const val = row[cIdx];
			if (val === null || val === undefined || val === "") continue;
			const ref = `${colIndexToLetters(cIdx)}${rowNum}`;
			if (typeof val === "number" && Number.isFinite(val)) {
				cellParts.push(`<c r="${ref}"><v>${val}</v></c>`);
			} else {
				const strVal = String(val);
				cellParts.push(
					`<c r="${ref}" t="inlineStr"><is><t xml:space="preserve">${escapeXml(strVal)}</t></is></c>`,
				);
			}
		}
		if (cellParts.length > 0) {
			rowXmlParts.push(`<row r="${rowNum}">${cellParts.join("")}</row>`);
		}
	}

	return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <sheetData>${rowXmlParts.join("")}</sheetData>
</worksheet>`;
}

export function buildXlsxFromSheets(sheets: AxXlsxSheetInput[]): Uint8Array {
	if (!Array.isArray(sheets) || sheets.length === 0) {
		throw new Error("ax_office_empty_sheets: at least one sheet is required");
	}

	const usedNames = new Set<string>();
	const normalizedSheets = sheets.map((sheet, idx) => ({
		name: sanitizeSheetName(sheet.name ?? "", idx + 1, usedNames),
		rows: Array.isArray(sheet.rows) ? sheet.rows : [],
	}));

	const contentTypeOverrides = [
		'<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>',
		'<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>',
		...normalizedSheets.map(
			(_, idx) =>
				`<Override PartName="/xl/worksheets/sheet${idx + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`,
		),
	].join("\n  ");

	const contentTypesXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  ${contentTypeOverrides}
</Types>`;

	const rootRelsXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>
</Relationships>`;

	const workbookSheetsXml = normalizedSheets
		.map(
			(s, idx) =>
				`<sheet name="${escapeXml(s.name)}" sheetId="${idx + 1}" r:id="rId${idx + 1}"/>`,
		)
		.join("\n    ");

	const workbookXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <sheets>
    ${workbookSheetsXml}
  </sheets>
</workbook>`;

	const workbookRelsXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  ${normalizedSheets
		.map(
			(_, idx) =>
				`<Relationship Id="rId${idx + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${idx + 1}.xml"/>`,
		)
		.join("\n  ")}
  <Relationship Id="rId${normalizedSheets.length + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>
</Relationships>`;

	const stylesXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <fonts count="1"><font><sz val="11"/><name val="Calibri"/></font></fonts>
  <fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills>
  <borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>
  <cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>
  <cellXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/></cellXfs>
</styleSheet>`;

	const files: Zippable = {
		"[Content_Types].xml": strToU8(contentTypesXml),
		"_rels/.rels": strToU8(rootRelsXml),
		"xl/workbook.xml": strToU8(workbookXml),
		"xl/_rels/workbook.xml.rels": strToU8(workbookRelsXml),
		"xl/styles.xml": strToU8(stylesXml),
	};

	for (let i = 0; i < normalizedSheets.length; i += 1) {
		files[`xl/worksheets/sheet${i + 1}.xml`] = strToU8(
			buildWorksheetXml(normalizedSheets[i].rows),
		);
	}

	return zipSync(files, { level: 6 });
}

function splitMarkdownTableRow(line: string): string[] {
	let trimmed = line.trim();
	if (trimmed.startsWith("|")) trimmed = trimmed.slice(1);
	if (trimmed.endsWith("|") && !trimmed.endsWith("\\|")) {
		trimmed = trimmed.slice(0, -1);
	}
	const cells: string[] = [];
	let current = "";
	for (let i = 0; i < trimmed.length; i += 1) {
		const ch = trimmed[i];
		if (ch === "\\" && trimmed[i + 1] === "|") {
			current += "|";
			i += 1;
		} else if (ch === "|") {
			cells.push(current.trim().replaceAll("<br>", "\n"));
			current = "";
		} else {
			current += ch;
		}
	}
	cells.push(current.trim().replaceAll("<br>", "\n"));
	return cells;
}

function isMarkdownTableSeparator(line: string): boolean {
	const trimmed = line.trim();
	if (!trimmed.includes("-")) return false;
	return /^\|?[\s:-]+(?:\|[\s:-]+)*\|?$/.test(trimmed);
}

function coerceMarkdownCellValue(raw: string, isHeader: boolean): string | number {
	if (isHeader || !raw) return raw;
	// Preserve leading-zero identifiers like "001" or phone numbers
	if (/^-?(?:0|[1-9]\d*)(?:\.\d+)?$/.test(raw)) {
		const num = Number(raw);
		if (Number.isFinite(num)) return num;
	}
	return raw;
}

export function parseMarkdownTablesToSheets(markdown: string): AxXlsxSheetInput[] {
	const lines = markdown.split(/\r?\n/);
	const sheets: AxXlsxSheetInput[] = [];
	let currentHeading = "";
	let i = 0;

	while (i < lines.length) {
		const trimmed = lines[i].trim();
		const headingMatch = /^#{1,3}\s+(.+)$/.exec(trimmed);
		if (headingMatch) {
			currentHeading = headingMatch[1].trim();
			i += 1;
			continue;
		}

		if (
			trimmed.includes("|") &&
			i + 1 < lines.length &&
			isMarkdownTableSeparator(lines[i + 1])
		) {
			const headerCells = splitMarkdownTableRow(lines[i]);
			const rows: (string | number | null)[][] = [
				headerCells.map((c) => coerceMarkdownCellValue(c, true)),
			];
			i += 2;
			while (i < lines.length) {
				const rowLine = lines[i].trim();
				if (!rowLine || !rowLine.includes("|") || /^#{1,3}\s+/.test(rowLine)) {
					break;
				}
				const cells = splitMarkdownTableRow(rowLine);
				rows.push(cells.map((c) => coerceMarkdownCellValue(c, false)));
				i += 1;
			}
			const sheetName = currentHeading || `Sheet${sheets.length + 1}`;
			sheets.push({ name: sheetName, rows });
			currentHeading = "";
			continue;
		}
		i += 1;
	}

	return sheets;
}

// ─── PPTX Parsing & Generation ───────────────────────────────────────────────

function extractParagraphsFromXml(xml: string): string[] {
	const paragraphs: string[] = [];
	const pRe = /<a:p(?:\s[^>]*)?>([\s\S]*?)<\/a:p>/g;
	const tRe = /<a:t(?:\s[^>]*)?>([\s\S]*?)<\/a:t>/g;
	for (const pMatch of xml.matchAll(pRe)) {
		const pInner = pMatch[1] ?? "";
		let text = "";
		for (const tMatch of pInner.matchAll(tRe)) {
			text += unescapeXml(tMatch[1] ?? "");
		}
		const trimmed = text.trim();
		if (trimmed) {
			paragraphs.push(trimmed);
		}
	}
	return paragraphs;
}

function parseSingleSlideXml(xml: string): { title: string; bullets: string[] } {
	const spRe = /<p:sp(?:\s[^>]*)?>([\s\S]*?)<\/p:sp>/g;
	let title = "";
	const bullets: string[] = [];
	const allParagraphs: string[] = [];
	let foundTitlePh = false;

	for (const spMatch of xml.matchAll(spRe)) {
		const spInner = spMatch[1] ?? "";
		const isSlideNum = /<p:ph\b[^>]*type="sldNum"/.test(spInner);
		if (isSlideNum) continue;
		const isTitle = /<p:ph\b[^>]*type="(?:title|ctrTitle)"/.test(spInner);
		const paras = extractParagraphsFromXml(spInner);
		if (paras.length === 0) continue;

		allParagraphs.push(...paras);
		if (isTitle && !foundTitlePh) {
			foundTitlePh = true;
			title = paras.join(" ");
		} else {
			bullets.push(...paras);
		}
	}

	if (!foundTitlePh) {
		const fallbackParas =
			allParagraphs.length > 0 ? allParagraphs : extractParagraphsFromXml(xml);
		if (fallbackParas.length > 0) {
			title = fallbackParas[0];
			return { title, bullets: fallbackParas.slice(1) };
		}
	}

	return { title, bullets };
}

function parseNotesSlideXml(xml: string): string {
	const spRe = /<p:sp(?:\s[^>]*)?>([\s\S]*?)<\/p:sp>/g;
	const noteLines: string[] = [];
	for (const spMatch of xml.matchAll(spRe)) {
		const spInner = spMatch[1] ?? "";
		if (/<p:ph\b[^>]*type="sldNum"/.test(spInner)) continue;
		const paras = extractParagraphsFromXml(spInner);
		noteLines.push(...paras);
	}
	if (noteLines.length > 0) {
		return noteLines.join("\n");
	}
	return extractParagraphsFromXml(xml).join("\n");
}

function renderSlidesToMarkdown(slides: AxPptxSlide[]): string {
	const sections: string[] = [];
	for (const slide of slides) {
		const heading = slide.title
			? `## 슬라이드 ${slide.index}: ${slide.title}`
			: `## 슬라이드 ${slide.index}`;
		const lines: string[] = [heading];
		if (slide.bullets.length > 0) {
			lines.push("");
			for (const b of slide.bullets) {
				lines.push(`- ${b}`);
			}
		}
		if (slide.notes) {
			lines.push("");
			lines.push(`> 발표자 노트: ${slide.notes}`);
		}
		sections.push(lines.join("\n"));
	}
	return sections.join("\n\n");
}

export function parsePptxToMarkdown(bytes: Uint8Array): AxPptxParsedDocument {
	const entries = safeUnzipOffice(bytes);
	const slideEntries: { index: number; path: string }[] = [];
	for (const name of Object.keys(entries)) {
		const m = /^ppt\/slides\/slide(\d+)\.xml$/.exec(name);
		if (m) {
			slideEntries.push({ index: Number.parseInt(m[1], 10), path: name });
		}
	}

	if (!entries["ppt/presentation.xml"] && slideEntries.length === 0) {
		throw new Error("ax_office_invalid_pptx: missing ppt/presentation.xml and slides");
	}

	slideEntries.sort((a, b) => a.index - b.index);

	const slides: AxPptxSlide[] = slideEntries.map((entry) => {
		const slideXml = strFromU8(entries[entry.path]);
		const { title, bullets } = parseSingleSlideXml(slideXml);

		// Look up matching notes slide via rels first, then conventional path
		let notesPath: string | undefined;
		const relsPath = `ppt/slides/_rels/slide${entry.index}.xml.rels`;
		const relsBytes = entries[relsPath];
		if (relsBytes) {
			const relsXml = strFromU8(relsBytes);
			const relRe = /<Relationship\b([^>]*?)\/?>/g;
			for (const m of relsXml.matchAll(relRe)) {
				const attrs = parseXmlAttrs(m[1] ?? "");
				if (attrs.Type?.includes("notesSlide") && attrs.Target) {
					notesPath = resolveZipTarget("ppt/slides", attrs.Target);
					break;
				}
			}
		}
		if (!notesPath) {
			notesPath = `ppt/notesSlides/notesSlide${entry.index}.xml`;
		}
		const notesBytes = entries[notesPath];
		const notes = notesBytes ? parseNotesSlideXml(strFromU8(notesBytes)) : "";

		return {
			index: entry.index,
			title,
			bullets,
			notes,
		};
	});

	return {
		slides,
		markdown: renderSlidesToMarkdown(slides),
	};
}

interface AxPptxThemePalette {
	backgroundColor: string;
	coverBackgroundColor: string;
	coverTitleColor: string;
	coverTextColor: string;
	titleColor: string;
	textColor: string;
	accentColor: string;
	cardColor: string;
	cardBorderColor: string;
	mutedColor: string;
}

const AX_PPTX_THEMES: Record<AxPptxThemeName, AxPptxThemePalette> = {
	navy: {
		backgroundColor: "F4F7FB",
		coverBackgroundColor: "1B365D",
		coverTitleColor: "FFFFFF",
		coverTextColor: "DCE6F2",
		titleColor: "1B365D",
		textColor: "243447",
		accentColor: "2B6CB0",
		cardColor: "FFFFFF",
		cardBorderColor: "D6E0EE",
		mutedColor: "64748B",
	},
	forest: {
		backgroundColor: "F4F8F5",
		coverBackgroundColor: "1B4332",
		coverTitleColor: "FFFFFF",
		coverTextColor: "D8F3DC",
		titleColor: "1B4332",
		textColor: "22332B",
		accentColor: "2D6A4F",
		cardColor: "FFFFFF",
		cardBorderColor: "D3E5D8",
		mutedColor: "52796F",
	},
	warm: {
		backgroundColor: "FDF8F3",
		coverBackgroundColor: "7C2D12",
		coverTitleColor: "FFFFFF",
		coverTextColor: "FFEDD5",
		titleColor: "7C2D12",
		textColor: "3B2F2F",
		accentColor: "D97706",
		cardColor: "FFFFFF",
		cardBorderColor: "F3DFC8",
		mutedColor: "9A6B4C",
	},
	slate: {
		backgroundColor: "F8FAFC",
		coverBackgroundColor: "1E293B",
		coverTitleColor: "FFFFFF",
		coverTextColor: "CBD5E1",
		titleColor: "0F172A",
		textColor: "334155",
		accentColor: "475569",
		cardColor: "FFFFFF",
		cardBorderColor: "E2E8F0",
		mutedColor: "64748B",
	},
	minimal: {
		backgroundColor: "FFFFFF",
		coverBackgroundColor: "111827",
		coverTitleColor: "FFFFFF",
		coverTextColor: "E5E7EB",
		titleColor: "111827",
		textColor: "374151",
		accentColor: "2563EB",
		cardColor: "F9FAFB",
		cardBorderColor: "E5E7EB",
		mutedColor: "6B7280",
	},
};

function resolveThemePalette(theme?: string): AxPptxThemePalette {
	if (typeof theme === "string") {
		const key = theme.trim().toLowerCase() as AxPptxThemeName;
		if (key in AX_PPTX_THEMES) {
			return AX_PPTX_THEMES[key];
		}
	}
	return AX_PPTX_THEMES.navy;
}

function normalizeHexColor(raw: unknown): string | null {
	if (typeof raw !== "string") return null;
	const cleaned = raw.trim().replace(/^#/, "");
	if (/^[0-9A-Fa-f]{6}$/.test(cleaned)) {
		return cleaned.toUpperCase();
	}
	if (/^[0-9A-Fa-f]{3}$/.test(cleaned)) {
		const [r, g, b] = cleaned.toUpperCase().split("");
		return `${r}${r}${g}${g}${b}${b}`;
	}
	return null;
}

function pickColor(
	slideVal: unknown,
	defaultVal: unknown,
	fallback: string,
): string {
	return (
		normalizeHexColor(slideVal) ??
		normalizeHexColor(defaultVal) ??
		fallback
	);
}

function buildSlideXml(
	slide: AxPptxSlideInput,
	index: number,
	total: number,
	defaults?: AxPptxBuildOptions,
): string {
	const palette = resolveThemePalette(slide.theme ?? defaults?.theme);
	const layout = (slide.layout ?? defaults?.layout ?? "").trim().toLowerCase();
	const isCover =
		layout === "cover" ||
		(index === 0 && layout !== "content" && layout !== "cards");

	const bgColor = pickColor(
		slide.backgroundColor,
		defaults?.backgroundColor,
		isCover ? palette.coverBackgroundColor : palette.backgroundColor,
	);
	const titleColor = pickColor(
		slide.titleColor,
		defaults?.titleColor,
		isCover ? palette.coverTitleColor : palette.titleColor,
	);
	const textColor = pickColor(
		slide.textColor,
		defaults?.textColor,
		isCover ? palette.coverTextColor : palette.textColor,
	);
	const accentColor = pickColor(
		slide.accentColor,
		defaults?.accentColor,
		palette.accentColor,
	);
	const cardColor = pickColor(
		slide.cardColor,
		defaults?.cardColor,
		palette.cardColor,
	);
	const pageNumColor = isCover ? textColor : palette.mutedColor;

	const titleText = escapeXml(slide.title ?? "");
	const subtitleText =
		typeof slide.subtitle === "string" && slide.subtitle.trim().length > 0
			? escapeXml(slide.subtitle.trim())
			: "";

	const bulletParagraphs = (slide.bullets ?? [])
		.map(
			(b) =>
				`<a:p><a:pPr marL="228600" indent="-228600"><a:spcBef><a:spcPts val="600"/></a:spcBef><a:buClr><a:srgbClr val="${accentColor}"/></a:buClr><a:buChar char="•"/></a:pPr><a:r><a:rPr lang="ko-KR" sz="1800" dirty="0"><a:solidFill><a:srgbClr val="${textColor}"/></a:solidFill></a:rPr><a:t>${escapeXml(b)}</a:t></a:r></a:p>`,
		)
		.join("");

	const bodyTxBody =
		bulletParagraphs ||
		`<a:p><a:endParaRPr lang="ko-KR"><a:solidFill><a:srgbClr val="${textColor}"/></a:solidFill></a:endParaRPr></a:p>`;

	const decorativeShapes = isCover
		? `      <p:sp>
        <p:nvSpPr><p:cNvPr id="10" name="Top Accent Bar"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr>
        <p:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="9144000" cy="180000"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom><a:solidFill><a:srgbClr val="${accentColor}"/></a:solidFill><a:ln><a:noFill/></a:ln></p:spPr>
      </p:sp>
      <p:sp>
        <p:nvSpPr><p:cNvPr id="11" name="Cover Divider"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr>
        <p:spPr><a:xfrm><a:off x="685800" y="2980000"/><a:ext cx="1828800" cy="55000"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom><a:solidFill><a:srgbClr val="${accentColor}"/></a:solidFill><a:ln><a:noFill/></a:ln></p:spPr>
      </p:sp>`
		: `      <p:sp>
        <p:nvSpPr><p:cNvPr id="10" name="Top Accent Bar"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr>
        <p:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="9144000" cy="140000"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom><a:solidFill><a:srgbClr val="${accentColor}"/></a:solidFill><a:ln><a:noFill/></a:ln></p:spPr>
      </p:sp>
      <p:sp>
        <p:nvSpPr><p:cNvPr id="12" name="Content Card"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr>
        <p:spPr><a:xfrm><a:off x="457200" y="1520000"/><a:ext cx="8229600" cy="4620000"/></a:xfrm><a:prstGeom prst="roundRect"><a:avLst><a:gd name="adj" fmla="val 3500"/></a:avLst></a:prstGeom><a:solidFill><a:srgbClr val="${cardColor}"/></a:solidFill><a:ln w="12700"><a:solidFill><a:srgbClr val="${palette.cardBorderColor}"/></a:solidFill></a:ln></p:spPr>
      </p:sp>`;

	const titleXfrm = isCover
		? '<a:off x="685800" y="1650000"/><a:ext cx="7772400" cy="1200000"/>'
		: '<a:off x="520000" y="340000"/><a:ext cx="8100000" cy="1000000"/>';
	const titleFontSize = isCover ? "4000" : "3000";
	const titlePhType = isCover ? "ctrTitle" : "title";

	const subtitleShape = subtitleText
		? `\n      <p:sp>
        <p:nvSpPr><p:cNvPr id="4" name="Subtitle"/><p:cNvSpPr><a:spLocks noGrp="1"/></p:cNvSpPr><p:nvPr><p:ph type="subTitle"/></p:nvPr></p:nvSpPr>
        <p:spPr><a:xfrm>${isCover ? '<a:off x="685800" y="3160000"/><a:ext cx="7772400" cy="600000"/>' : '<a:off x="520000" y="1140000"/><a:ext cx="8100000" cy="340000"/>'}</a:xfrm></p:spPr>
        <p:txBody><a:bodyPr/><a:lstStyle/><a:p><a:r><a:rPr lang="ko-KR" sz="${isCover ? "2200" : "1500"}" dirty="0"><a:solidFill><a:srgbClr val="${isCover ? textColor : palette.mutedColor}"/></a:solidFill></a:rPr><a:t>${subtitleText}</a:t></a:r></a:p></p:txBody>
      </p:sp>`
		: "";

	const bodyXfrm = isCover
		? '<a:off x="685800" y="3920000"/><a:ext cx="7772400" cy="2100000"/>'
		: '<a:off x="685800" y="1760000"/><a:ext cx="7772400" cy="4140000"/>';

	const pageNumberLabel = `${index + 1} / ${total}`;

	return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:sld xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">
  <p:cSld>
    <p:bg>
      <p:bgPr>
        <a:solidFill><a:srgbClr val="${bgColor}"/></a:solidFill>
        <a:effectLst/>
      </p:bgPr>
    </p:bg>
    <p:spTree>
      <p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr>
      <p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/><a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr>
${decorativeShapes}
      <p:sp>
        <p:nvSpPr><p:cNvPr id="2" name="Title 1"/><p:cNvSpPr><a:spLocks noGrp="1"/></p:cNvSpPr><p:nvPr><p:ph type="${titlePhType}"/></p:nvPr></p:nvSpPr>
        <p:spPr><a:xfrm>${titleXfrm}</a:xfrm></p:spPr>
        <p:txBody><a:bodyPr anchor="ctr"/><a:lstStyle/><a:p><a:r><a:rPr lang="ko-KR" sz="${titleFontSize}" b="1" dirty="0"><a:solidFill><a:srgbClr val="${titleColor}"/></a:solidFill></a:rPr><a:t>${titleText}</a:t></a:r></a:p></p:txBody>
      </p:sp>${subtitleShape}
      <p:sp>
        <p:nvSpPr><p:cNvPr id="3" name="Content Placeholder 2"/><p:cNvSpPr><a:spLocks noGrp="1"/></p:cNvSpPr><p:nvPr><p:ph type="body" idx="1"/></p:nvPr></p:nvSpPr>
        <p:spPr><a:xfrm>${bodyXfrm}</a:xfrm></p:spPr>
        <p:txBody><a:bodyPr lIns="91440" tIns="91440" rIns="91440" bIns="91440"/><a:lstStyle/>${bodyTxBody}</p:txBody>
      </p:sp>
      <p:sp>
        <p:nvSpPr><p:cNvPr id="20" name="Slide Number"/><p:cNvSpPr><a:spLocks noGrp="1"/></p:cNvSpPr><p:nvPr><p:ph type="sldNum"/></p:nvPr></p:nvSpPr>
        <p:spPr><a:xfrm><a:off x="7580000" y="6320000"/><a:ext cx="1100000" cy="360000"/></a:xfrm></p:spPr>
        <p:txBody><a:bodyPr/><a:lstStyle/><a:p><a:pPr algn="r"/><a:r><a:rPr lang="ko-KR" sz="1200" dirty="0"><a:solidFill><a:srgbClr val="${pageNumColor}"/></a:solidFill></a:rPr><a:t>${pageNumberLabel}</a:t></a:r></a:p></p:txBody>
      </p:sp>
    </p:spTree>
  </p:cSld>
  <p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr>
</p:sld>`;
}

function buildNotesSlideXml(notes: string): string {
	const paras = notes
		.split(/\r?\n/)
		.filter((l) => l.trim().length > 0)
		.map(
			(l) =>
				`<a:p><a:r><a:rPr lang="ko-KR" dirty="0"/><a:t>${escapeXml(l)}</a:t></a:r></a:p>`,
		)
		.join("");

	return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:notes xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">
  <p:cSld>
    <p:spTree>
      <p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr>
      <p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/><a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr>
      <p:sp>
        <p:nvSpPr><p:cNvPr id="2" name="Notes Placeholder 1"/><p:cNvSpPr><a:spLocks noGrp="1"/></p:cNvSpPr><p:nvPr><p:ph type="body" idx="1"/></p:nvPr></p:nvSpPr>
        <p:spPr/>
        <p:txBody><a:bodyPr/><a:lstStyle/>${paras}</p:txBody>
      </p:sp>
    </p:spTree>
  </p:cSld>
  <p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr>
</p:notes>`;
}

export function buildPptxFromSlides(
	slides: AxPptxSlideInput[],
	opts?: AxPptxBuildOptions,
): Uint8Array {
	if (!Array.isArray(slides) || slides.length === 0) {
		throw new Error("ax_office_empty_slides: at least one slide is required");
	}
	const deckPalette = resolveThemePalette(opts?.theme);
	const themeDk2 = pickColor(undefined, opts?.titleColor, deckPalette.titleColor);
	const themeAccent1 = pickColor(
		undefined,
		opts?.accentColor,
		deckPalette.accentColor,
	);

	const overrides: string[] = [
		'<Override PartName="/ppt/presentation.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml"/>',
		'<Override PartName="/ppt/slideMasters/slideMaster1.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slideMaster+xml"/>',
		'<Override PartName="/ppt/slideLayouts/slideLayout1.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slideLayout+xml"/>',
		'<Override PartName="/ppt/theme/theme1.xml" ContentType="application/vnd.openxmlformats-officedocument.theme+xml"/>',
	];

	const sldIdEntries: string[] = [];
	const presRelEntries: string[] = [
		'<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideMaster" Target="slideMasters/slideMaster1.xml"/>',
	];

	const files: Zippable = {};

	for (let i = 0; i < slides.length; i += 1) {
		const slideNum = i + 1;
		const rId = `rId${i + 2}`;
		const sldId = 256 + i;
		const slide = slides[i];
		const hasNotes = typeof slide.notes === "string" && slide.notes.trim().length > 0;

		overrides.push(
			`<Override PartName="/ppt/slides/slide${slideNum}.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slide+xml"/>`,
		);
		sldIdEntries.push(`<p:sldId id="${sldId}" r:id="${rId}"/>`);
		presRelEntries.push(
			`<Relationship Id="${rId}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide${slideNum}.xml"/>`,
		);

		files[`ppt/slides/slide${slideNum}.xml`] = strToU8(
			buildSlideXml(slide, i, slides.length, opts),
		);

		const slideRels: string[] = [
			'<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideLayout" Target="../slideLayouts/slideLayout1.xml"/>',
		];
		if (hasNotes && slide.notes) {
			overrides.push(
				`<Override PartName="/ppt/notesSlides/notesSlide${slideNum}.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.notesSlide+xml"/>`,
			);
			slideRels.push(
				`<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/notesSlide" Target="../notesSlides/notesSlide${slideNum}.xml"/>`,
			);
			files[`ppt/notesSlides/notesSlide${slideNum}.xml`] = strToU8(
				buildNotesSlideXml(slide.notes.trim()),
			);
			files[`ppt/notesSlides/_rels/notesSlide${slideNum}.xml.rels`] = strToU8(
				`<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="../slides/slide${slideNum}.xml"/>
</Relationships>`,
			);
		}
		files[`ppt/slides/_rels/slide${slideNum}.xml.rels`] = strToU8(
			`<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  ${slideRels.join("\n  ")}
</Relationships>`,
		);
	}

	files["[Content_Types].xml"] = strToU8(
		`<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  ${overrides.join("\n  ")}
</Types>`,
	);

	files["_rels/.rels"] = strToU8(
		`<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="ppt/presentation.xml"/>
</Relationships>`,
	);

	files["ppt/presentation.xml"] = strToU8(
		`<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:presentation xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">
  <p:sldMasterIdLst><p:sldMasterId id="2147483648" r:id="rId1"/></p:sldMasterIdLst>
  <p:sldIdLst>${sldIdEntries.join("")}</p:sldIdLst>
  <p:sldSz cx="9144000" cy="6858000" type="screen4x3"/>
  <p:notesSz cx="6858000" cy="9144000"/>
</p:presentation>`,
	);

	files["ppt/_rels/presentation.xml.rels"] = strToU8(
		`<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  ${presRelEntries.join("\n  ")}
</Relationships>`,
	);

	files["ppt/slideMasters/slideMaster1.xml"] = strToU8(
		`<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:sldMaster xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">
  <p:cSld>
    <p:spTree>
      <p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr>
      <p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/><a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr>
    </p:spTree>
  </p:cSld>
  <p:clrMap bg1="lt1" tx1="dk1" bg2="lt2" tx2="dk2" accent1="accent1" accent2="accent2" accent3="accent3" accent4="accent4" accent5="accent5" accent6="accent6" hlink="hlink" folHlink="folHlink"/>
  <p:sldLayoutIdLst><p:sldLayoutId id="2147483649" r:id="rId1"/></p:sldLayoutIdLst>
</p:sldMaster>`,
	);

	files["ppt/slideMasters/_rels/slideMaster1.xml.rels"] = strToU8(
		`<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideLayout" Target="../slideLayouts/slideLayout1.xml"/>
  <Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/theme" Target="../theme/theme1.xml"/>
</Relationships>`,
	);

	files["ppt/slideLayouts/slideLayout1.xml"] = strToU8(
		`<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:sldLayout xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" type="obj" preserve="1">
  <p:cSld name="Title and Content">
    <p:spTree>
      <p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr>
      <p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/><a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr>
    </p:spTree>
  </p:cSld>
  <p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr>
</p:sldLayout>`,
	);

	files["ppt/slideLayouts/_rels/slideLayout1.xml.rels"] = strToU8(
		`<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideMaster" Target="../slideMasters/slideMaster1.xml"/>
</Relationships>`,
	);

	files["ppt/theme/theme1.xml"] = strToU8(
		`<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<a:theme xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" name="Office Theme">
  <a:themeElements>
    <a:clrScheme name="Office">
      <a:dk1><a:sysClr val="windowText" lastClr="000000"/></a:dk1>
      <a:lt1><a:sysClr val="window" lastClr="FFFFFF"/></a:lt1>
      <a:dk2><a:srgbClr val="${themeDk2}"/></a:dk2>
      <a:lt2><a:srgbClr val="EEECE1"/></a:lt2>
      <a:accent1><a:srgbClr val="${themeAccent1}"/></a:accent1>
      <a:accent2><a:srgbClr val="C0504D"/></a:accent2>
      <a:accent3><a:srgbClr val="9BBB59"/></a:accent3>
      <a:accent4><a:srgbClr val="8064A2"/></a:accent4>
      <a:accent5><a:srgbClr val="4BACC6"/></a:accent5>
      <a:accent6><a:srgbClr val="F79646"/></a:accent6>
      <a:hlink><a:srgbClr val="0000FF"/></a:hlink>
      <a:folHlink><a:srgbClr val="800080"/></a:folHlink>
    </a:clrScheme>
    <a:fontScheme name="Office">
      <a:majorFont><a:latin typeface="Calibri"/><a:ea typeface="Malgun Gothic"/><a:cs typeface=""/></a:majorFont>
      <a:minorFont><a:latin typeface="Calibri"/><a:ea typeface="Malgun Gothic"/><a:cs typeface=""/></a:minorFont>
    </a:fontScheme>
    <a:fmtScheme name="Office">
      <a:fillStyleLst><a:solidFill><a:schemeClr val="phClr"/></a:solidFill><a:solidFill><a:schemeClr val="phClr"/></a:solidFill><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:fillStyleLst>
      <a:lnStyleLst><a:ln w="9525"><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:ln><a:ln w="25400"><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:ln><a:ln w="38100"><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:ln></a:lnStyleLst>
      <a:effectStyleLst><a:effectStyle><a:effectLst/></a:effectStyle><a:effectStyle><a:effectLst/></a:effectStyle><a:effectStyle><a:effectLst/></a:effectStyle></a:effectStyleLst>
      <a:bgFillStyleLst><a:solidFill><a:schemeClr val="phClr"/></a:solidFill><a:solidFill><a:schemeClr val="phClr"/></a:solidFill><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:bgFillStyleLst>
    </a:fmtScheme>
  </a:themeElements>
</a:theme>`,
	);

	return zipSync(files, { level: 6 });
}

export function parseMarkdownToSlides(markdown: string): AxPptxSlideInput[] {
	const lines = markdown.split(/\r?\n/);
	const slides: AxPptxSlideInput[] = [];
	let current: AxPptxSlideInput | null = null;

	const flush = () => {
		if (current) {
			slides.push(current);
			current = null;
		}
	};

	for (const rawLine of lines) {
		const line = rawLine.trim();
		if (!line) continue;

		const h2Match = /^##\s+(.+)$/.exec(line);
		if (h2Match) {
			flush();
			const rawTitle = h2Match[1].trim();
			const cleanedTitle = rawTitle.replace(/^슬라이드\s*\d+\s*[:：]\s*/, "").trim();
			current = { title: cleanedTitle || rawTitle, bullets: [] };
			continue;
		}

		const h1Match = /^#\s+(.+)$/.exec(line);
		if (h1Match && !current) {
			current = { title: h1Match[1].trim(), bullets: [] };
			continue;
		}

		if (!current) {
			current = { title: `슬라이드 ${slides.length + 1}`, bullets: [] };
		}

		const noteMatch = /^>\s*(?:발표자\s*노트|Notes?)\s*[:：]\s*(.+)$/i.exec(line);
		if (noteMatch) {
			const noteText = noteMatch[1].trim();
			current.notes = current.notes ? `${current.notes}\n${noteText}` : noteText;
			continue;
		}

		const bulletMatch = /^(?:[-*+]|\d+\.)\s+(.+)$/.exec(line);
		if (bulletMatch) {
			current.bullets.push(bulletMatch[1].trim());
			continue;
		}

		current.bullets.push(line);
	}

	flush();
	return slides;
}

// ─── DOCX Reader ─────────────────────────────────────────────────────────────

export interface AxDocxParsedDocument {
	paragraphs: string[];
	tables: string[][][];
	markdown: string;
}

function extractDocxParagraphText(paragraphXml: string): string {
	const parts: string[] = [];
	const tokenRe =
		/<(?:[A-Za-z0-9_]+:)?t(?:\s[^>]*)?>([\s\S]*?)<\/(?:[A-Za-z0-9_]+:)?t>|<(?:[A-Za-z0-9_]+:)?tab\b[^>]*\/>|<(?:[A-Za-z0-9_]+:)?(?:br|cr)\b[^>]*\/>/g;
	for (const m of paragraphXml.matchAll(tokenRe)) {
		if (m[1] !== undefined) {
			parts.push(unescapeXml(m[1]));
		} else if (/tab\b/.test(m[0])) {
			parts.push("\t");
		} else {
			parts.push("\n");
		}
	}
	return parts.join("").trim();
}

function detectDocxHeadingLevel(paragraphXml: string): number {
	const styleMatch = /<(?:[A-Za-z0-9_]+:)?pStyle\b([^>]*?)\/?>/.exec(
		paragraphXml,
	);
	if (!styleMatch) return 0;
	const attrs = parseXmlAttrs(styleMatch[1] ?? "");
	const val = (attrs["w:val"] ?? attrs.val ?? "").trim();
	if (/^Title$/i.test(val)) return 1;
	const headingMatch = /^(?:Heading|제목)\s*([1-6])$/i.exec(val);
	if (headingMatch) {
		return Number.parseInt(headingMatch[1], 10);
	}
	return 0;
}

function parseDocxTable(tableXml: string): string[][] {
	const rows: string[][] = [];
	const rowRe = /<(?:[A-Za-z0-9_]+:)?tr\b[^>]*>([\s\S]*?)<\/(?:[A-Za-z0-9_]+:)?tr>/g;
	const cellRe = /<(?:[A-Za-z0-9_]+:)?tc\b[^>]*>([\s\S]*?)<\/(?:[A-Za-z0-9_]+:)?tc>/g;
	const paraRe = /<(?:[A-Za-z0-9_]+:)?p\b[^>]*>([\s\S]*?)<\/(?:[A-Za-z0-9_]+:)?p>/g;

	for (const rowMatch of tableXml.matchAll(rowRe)) {
		const cells: string[] = [];
		for (const cellMatch of (rowMatch[1] ?? "").matchAll(cellRe)) {
			const paraTexts: string[] = [];
			for (const pMatch of (cellMatch[1] ?? "").matchAll(paraRe)) {
				const text = extractDocxParagraphText(pMatch[1] ?? "");
				if (text) paraTexts.push(text);
			}
			cells.push(paraTexts.join("\n"));
		}
		if (cells.length > 0) {
			rows.push(cells);
		}
	}
	return rows;
}

function renderDocxTableMarkdown(rows: string[][]): string {
	if (rows.length === 0) return "";
	const colCount = Math.max(1, ...rows.map((r) => r.length));
	const pad = (row: string[]): string[] => {
		const out = new Array<string>(colCount);
		for (let i = 0; i < colCount; i += 1) {
			out[i] = escapeMarkdownCell(row[i] ?? "");
		}
		return out;
	};
	const lines: string[] = [];
	lines.push(`| ${pad(rows[0]).join(" | ")} |`);
	lines.push(`| ${new Array<string>(colCount).fill("---").join(" | ")} |`);
	for (let i = 1; i < rows.length; i += 1) {
		lines.push(`| ${pad(rows[i]).join(" | ")} |`);
	}
	return lines.join("\n");
}

export function parseDocxToMarkdown(bytes: Uint8Array): AxDocxParsedDocument {
	const entries = safeUnzipOffice(bytes);
	const documentBytes = entries["word/document.xml"];
	if (!documentBytes) {
		throw new Error("ax_office_invalid_docx: missing word/document.xml");
	}
	const documentXml = strFromU8(documentBytes);
	const bodyMatch =
		/<(?:[A-Za-z0-9_]+:)?body\b[^>]*>([\s\S]*?)<\/(?:[A-Za-z0-9_]+:)?body>/.exec(
			documentXml,
		);
	const bodyXml = bodyMatch ? bodyMatch[1] : documentXml;

	const paragraphs: string[] = [];
	const tables: string[][][] = [];
	const blocks: string[] = [];

	// Scan top-level <w:tbl> and <w:p> in document order (tables first so nested <w:p> are not double-counted)
	const blockRe =
		/<(?:[A-Za-z0-9_]+:)?tbl\b[^>]*>[\s\S]*?<\/(?:[A-Za-z0-9_]+:)?tbl>|<(?:[A-Za-z0-9_]+:)?p\b[^>]*>[\s\S]*?<\/(?:[A-Za-z0-9_]+:)?p>/g;
	for (const match of bodyXml.matchAll(blockRe)) {
		const chunk = match[0];
		if (/^<(?:[A-Za-z0-9_]+:)?tbl\b/.test(chunk)) {
			const rows = parseDocxTable(chunk);
			if (rows.length > 0) {
				tables.push(rows);
				blocks.push(renderDocxTableMarkdown(rows));
			}
		} else {
			const text = extractDocxParagraphText(chunk);
			if (!text) continue;
			paragraphs.push(text);
			const headingLevel = detectDocxHeadingLevel(chunk);
			if (headingLevel > 0) {
				blocks.push(`${"#".repeat(headingLevel)} ${text}`);
			} else {
				blocks.push(text);
			}
		}
	}

	return {
		paragraphs,
		tables,
		markdown: blocks.join("\n\n"),
	};
}
