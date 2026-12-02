import {
	inflateSync,
	strFromU8,
	strToU8,
	unzipSync,
	zipSync,
	type Zippable,
} from "fflate";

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

export interface AxHwpxReplacement {
	find: string;
	replace: string;
}

export interface AxHwpxPatchResult {
	bytes: Uint8Array;
	replacements: number;
	matchedFinds: string[];
	unmatchedFinds: string[];
}

const HWP5_SIGNATURE = "HWP Document File";
const HWPX_MIMETYPE = "application/hwp+zip";
const MAX_HWP_EXPANDED_BYTES = 32 * 1024 * 1024;
const MAX_HWPX_ENTRIES = 1024;

// HWP5 on-disk record tags (HWPTAG_BEGIN 0x10 + spec tag number).
const HWP5_PARA_HEADER = 66;
const HWP5_PARA_TEXT = 67;
const HWP5_TABLE = 77;
const HWP5_LIST_HEADER = 72;
const HWP5_CTRL_HEADER = 71;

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
	return text.replace(
		/&(lt|gt|quot|apos|amp|#x[\da-fA-F]+|#\d+);/g,
		(_, entity: string) => {
			if (entity.startsWith("#")) {
				const encoded = entity.slice(1);
				const codePoint = encoded.startsWith("x")
					? Number.parseInt(encoded.slice(1), 16)
					: Number(encoded);
				if (
					codePoint <= 0 ||
					codePoint > 0x10ffff ||
					(codePoint >= 0xd800 && codePoint <= 0xdfff)
				) {
					failUnsupported("hwpx contains an invalid character reference");
				}
				return String.fromCodePoint(codePoint);
			}
			return { lt: "<", gt: ">", quot: '"', apos: "'", amp: "&" }[entity] ?? "";
		},
	);
}

function escapeXmlText(text: string): string {
	return text
		.replaceAll("&", "&amp;")
		.replaceAll("<", "&lt;")
		.replaceAll(">", "&gt;")
		.replaceAll('"', "&quot;");
}

interface XmlBlock {
	start: number;
	end: number;
	text: string;
}

/** Locate the outermost elements of the given name within one XML fragment. */
function scanXmlBlocks(xml: string, tag: string): XmlBlock[] {
	const blocks: XmlBlock[] = [];
	const tags = new RegExp(
		`<!--[\\s\\S]*?-->|<!\\[CDATA\\[[\\s\\S]*?\\]\\]>|<(/?)${tag}(?=[\\s/>])(?:[^"'<>]|"[^"]*"|'[^']*')*>`,
		"g",
	);
	let depth = 0;
	let start = 0;
	for (const match of xml.matchAll(tags)) {
		if (match[1] === undefined) continue;
		if (match[1]) {
			if (depth === 0) failUnsupported(`hwpx unexpected </${tag}>`);
			depth -= 1;
		} else {
			if (depth === 0) start = match.index;
			if (!match[0].endsWith("/>")) depth += 1;
		}
		if (depth === 0) {
			const end = match.index + match[0].length;
			blocks.push({ start, end, text: xml.slice(start, end) });
		}
	}
	if (depth !== 0) failUnsupported(`hwpx unclosed <${tag}>`);
	return blocks;
}

function replaceXmlBlocks(xml: string, edits: XmlBlock[]): string {
	const parts: string[] = [];
	let offset = 0;
	for (const { start, end, text } of edits.sort((a, b) => a.start - b.start)) {
		parts.push(xml.slice(offset, start), text);
		offset = end;
	}
	parts.push(xml.slice(offset));
	return parts.join("");
}

/** Concatenate every `<hp:t>...</hp:t>` (or self-closing `<hp:t/>`) inside a fragment. */
function collectHpText(fragment: string): string {
	return scanXmlBlocks(fragment, "hp:t")
		.map(({ text }) => {
			if (text.endsWith("/>")) return "";
			const content = text.slice(text.indexOf(">") + 1, text.lastIndexOf("<"));
			return unescapeXmlEntities(
				content
					.replace(/<hp:lineBreak\s*\/>|<hp:tab\b[^>]*\/>/g, " ")
					.replace(/<[^>]*>/g, ""),
			);
		})
		.join("");
}

function markdownTableRow(cells: string[], kind?: AxHwpKind): string {
	// A pair of numeric ranges in a plain HWP5 cell can be parsed as GFM strikethrough.
	const escapes = kind === "hwp5" ? /[\\|~]/g : /[\\|]/g;
	return `| ${cells.map((cell) => cell.replace(escapes, "\\$&")).join(" | ")} |`;
}

/** Render paragraphs + tables as Markdown. The first paragraph is the title. */
export function axHwpToMarkdown(
	paragraphs: string[],
	tables: string[][][],
	kind?: AxHwpKind,
): string {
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
			lines.push(markdownTableRow(padded, kind));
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
function parseHwpxSection(xml: string): {
	paragraphs: string[];
	tables: string[][][];
} {
	const paragraphs: string[] = [];
	const tables: string[][][] = [];
	for (const block of scanXmlBlocks(xml, "hp:p")) {
		const text = collectHpText(removeXmlTables(block.text));
		if (text) paragraphs.push(text);
	}
	for (const tbl of scanXmlBlocks(xml, "hp:tbl")) {
		const rows: string[][] = [];
		for (const tr of scanXmlBlocks(tbl.text, "hp:tr")) {
			const cells: string[] = [];
			for (const tc of scanXmlBlocks(tr.text, "hp:tc")) {
				cells.push(collectHpText(tc.text));
			}
			if (cells.length > 0) rows.push(cells);
		}
		if (rows.length > 0) tables.push(rows);
	}
	return { paragraphs, tables };
}

function removeXmlTables(xml: string): string {
	return replaceXmlBlocks(
		xml,
		scanXmlBlocks(xml, "hp:tbl").map((table) => ({ ...table, text: "" })),
	);
}

function decodeHwpxText(bytes: Uint8Array, name: string): string {
	try {
		return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(
			bytes,
		);
	} catch {
		failUnsupported(`hwpx part is not UTF-8: ${name}`);
	}
}

const OPF_NS = "http://www.idpf.org/2007/opf/";
const HWPX_HEAD_NS = "http://www.hancom.co.kr/hwpml/2011/head";
const HWPX_SECTION_NS = "http://www.hancom.co.kr/hwpml/2011/section";
const XML_NS = "http://www.w3.org/XML/1998/namespace";
const XMLNS_NS = "http://www.w3.org/2000/xmlns/";

const XML_NCNAME =
	/^[A-Za-z_\u00C0-\u00D6\u00D8-\u00F6\u00F8-\u02FF\u0370-\u037D\u037F-\u1FFF\u200C-\u200D\u2070-\u218F\u2C00-\u2FEF\u3001-\uD7FF\uF900-\uFDCF\uFDF0-\uFFFD][A-Za-z0-9._\-\u00B7\u00C0-\u00D6\u00D8-\u00F6\u00F8-\u02FF\u0300-\u036F\u0370-\u037D\u037F-\u1FFF\u200C-\u200D\u203F-\u2040\u2070-\u218F\u2C00-\u2FEF\u3001-\uD7FF\uF900-\uFDCF\uFDF0-\uFFFD]*$/;

interface XmlAttribute {
	namespaceUri: string;
	localName: string;
	value: string;
}

interface XmlOpenElement {
	qname: string;
	namespaceUri: string;
	localName: string;
	attributes: XmlAttribute[];
	depth: number;
}

function isXmlSpace(code: number): boolean {
	return code === 0x20 || code === 0x09 || code === 0x0a || code === 0x0d;
}

function splitXmlQName(
	qname: string,
	reason: string,
): { prefix: string | null; localName: string } {
	const colon = qname.indexOf(":");
	if (colon === -1) {
		if (!XML_NCNAME.test(qname)) failUnsupported(reason);
		return { prefix: null, localName: qname };
	}
	if (qname.indexOf(":", colon + 1) !== -1) failUnsupported(reason);
	const prefix = qname.slice(0, colon);
	const localName = qname.slice(colon + 1);
	if (!XML_NCNAME.test(prefix) || !XML_NCNAME.test(localName)) {
		failUnsupported(reason);
	}
	return { prefix, localName };
}

/**
 * Worker-safe, namespace-aware XML 1.0 walker.
 * Validates prolog/epilog, comments, CDATA, balanced tags, attribute syntax,
 * namespace bindings, and duplicate expanded attribute names without DOMParser.
 */
function walkXml(
	xml: string,
	reason: string,
	handlers: {
		onOpen?: (element: XmlOpenElement) => void;
		onClose?: (depth: number) => void;
	},
): void {
	const length = xml.length;
	let pos = 0;
	let rootCount = 0;
	const baseNamespaces = new Map<string, string>([
		["", ""],
		["xml", XML_NS],
		["xmlns", XMLNS_NS],
	]);
	const stack: Array<{ qname: string; namespaces: Map<string, string> }> = [];

	const skipSpace = () => {
		while (pos < length && isXmlSpace(xml.charCodeAt(pos))) pos += 1;
	};

	const readQName = (): string => {
		const start = pos;
		while (pos < length) {
			const ch = xml.charCodeAt(pos);
			if (
				isXmlSpace(ch) ||
				ch === 0x3e || // >
				ch === 0x2f || // /
				ch === 0x3d || // =
				ch === 0x3c // <
			) {
				break;
			}
			pos += 1;
		}
		if (pos === start) failUnsupported(reason);
		return xml.slice(start, pos);
	};

	while (pos < length) {
		if (xml.charCodeAt(pos) !== 0x3c) {
			const nextLt = xml.indexOf("<", pos);
			const end = nextLt === -1 ? length : nextLt;
			if (stack.length === 0) {
				for (let i = pos; i < end; i++) {
					if (!isXmlSpace(xml.charCodeAt(i))) failUnsupported(reason);
				}
			}
			pos = end;
			continue;
		}

		if (xml.startsWith("<!--", pos)) {
			const end = xml.indexOf("-->", pos + 4);
			if (end === -1 || xml.slice(pos + 4, end).includes("--")) {
				failUnsupported(reason);
			}
			pos = end + 3;
			continue;
		}

		if (xml.startsWith("<![CDATA[", pos)) {
			if (stack.length === 0) failUnsupported(reason);
			const end = xml.indexOf("]]>", pos + 9);
			if (end === -1) failUnsupported(reason);
			pos = end + 3;
			continue;
		}

		if (xml.startsWith("<?", pos)) {
			const end = xml.indexOf("?>", pos + 2);
			if (end === -1) failUnsupported(reason);
			const piBody = xml.slice(pos + 2, end);
			const targetMatch = /^([^\s?]+)/.exec(piBody);
			if (!targetMatch || !XML_NCNAME.test(targetMatch[1])) {
				failUnsupported(reason);
			}
			if (targetMatch[1].toLowerCase() === "xml" && pos !== 0) {
				failUnsupported(reason);
			}
			pos = end + 2;
			continue;
		}

		if (xml.startsWith("<!", pos)) {
			failUnsupported(reason);
		}

		if (xml.startsWith("</", pos)) {
			pos += 2;
			const qname = readQName();
			skipSpace();
			if (pos >= length || xml.charCodeAt(pos) !== 0x3e) {
				failUnsupported(reason);
			}
			pos += 1;
			const top = stack.pop();
			if (!top || top.qname !== qname) failUnsupported(reason);
			handlers.onClose?.(stack.length);
			continue;
		}

		if (stack.length === 0) {
			rootCount += 1;
			if (rootCount > 1) failUnsupported(reason);
		}

		pos += 1;
		const qname = readQName();
		const { prefix, localName } = splitXmlQName(qname, reason);
		const rawAttrs: Array<{ qname: string; value: string }> = [];
		const seenRawAttrs = new Set<string>();
		let selfClosing = false;

		while (pos < length) {
			const beforeSpace = pos;
			skipSpace();
			if (pos >= length) failUnsupported(reason);
			const ch = xml.charCodeAt(pos);
			if (ch === 0x3e) {
				pos += 1;
				break;
			}
			if (ch === 0x2f && xml.charCodeAt(pos + 1) === 0x3e) {
				selfClosing = true;
				pos += 2;
				break;
			}
			if (pos === beforeSpace) failUnsupported(reason);
			const attrQName = readQName();
			if (seenRawAttrs.has(attrQName)) failUnsupported(reason);
			seenRawAttrs.add(attrQName);
			skipSpace();
			if (pos >= length || xml.charCodeAt(pos) !== 0x3d) {
				failUnsupported(reason);
			}
			pos += 1;
			skipSpace();
			if (pos >= length) failUnsupported(reason);
			const quote = xml.charCodeAt(pos);
			if (quote !== 0x22 && quote !== 0x27) failUnsupported(reason);
			pos += 1;
			const valStart = pos;
			const valEnd = xml.indexOf(quote === 0x22 ? '"' : "'", valStart);
			if (valEnd === -1) failUnsupported(reason);
			const rawValue = xml.slice(valStart, valEnd);
			if (rawValue.includes("<")) failUnsupported(reason);
			pos = valEnd + 1;
			rawAttrs.push({ qname: attrQName, value: unescapeXmlEntities(rawValue) });
		}

		const parentNamespaces =
			stack.length > 0
				? stack[stack.length - 1].namespaces
				: baseNamespaces;
		let namespaces = parentNamespaces;
		const ensureOwnNamespaces = () => {
			if (namespaces === parentNamespaces) {
				namespaces = new Map(parentNamespaces);
			}
			return namespaces;
		};

		for (const attr of rawAttrs) {
			if (attr.qname === "xmlns") {
				if (attr.value === XML_NS || attr.value === XMLNS_NS) {
					failUnsupported(reason);
				}
				ensureOwnNamespaces().set("", attr.value);
			} else if (attr.qname.startsWith("xmlns:")) {
				const nsPrefix = attr.qname.slice(6);
				if (
					!XML_NCNAME.test(nsPrefix) ||
					nsPrefix === "xmlns" ||
					attr.value === "" ||
					attr.value === XMLNS_NS ||
					(nsPrefix === "xml" && attr.value !== XML_NS) ||
					(nsPrefix !== "xml" && attr.value === XML_NS)
				) {
					failUnsupported(reason);
				}
				ensureOwnNamespaces().set(nsPrefix, attr.value);
			}
		}

		let namespaceUri: string;
		if (prefix === null) {
			namespaceUri = namespaces.get("") ?? "";
		} else {
			const bound = namespaces.get(prefix);
			if (!bound || prefix === "xmlns") failUnsupported(reason);
			namespaceUri = bound;
		}

		const attributes: XmlAttribute[] = [];
		const seenExpandedAttrs = new Set<string>();
		for (const attr of rawAttrs) {
			if (attr.qname === "xmlns" || attr.qname.startsWith("xmlns:")) continue;
			const attrParts = splitXmlQName(attr.qname, reason);
			let attrNs = "";
			if (attrParts.prefix !== null) {
				const bound = namespaces.get(attrParts.prefix);
				if (!bound || attrParts.prefix === "xmlns") failUnsupported(reason);
				attrNs = bound;
			}
			const expandedKey = `${attrNs}\0${attrParts.localName}`;
			if (seenExpandedAttrs.has(expandedKey)) failUnsupported(reason);
			seenExpandedAttrs.add(expandedKey);
			attributes.push({
				namespaceUri: attrNs,
				localName: attrParts.localName,
				value: attr.value,
			});
		}

		const depth = stack.length;
		handlers.onOpen?.({
			qname,
			namespaceUri,
			localName,
			attributes,
			depth,
		});
		if (selfClosing) {
			handlers.onClose?.(depth);
		} else {
			stack.push({ qname, namespaces });
		}
	}

	if (stack.length > 0 || rootCount !== 1) {
		failUnsupported(reason);
	}
}

function getUnqualifiedAttr(
	attributes: ReadonlyArray<XmlAttribute>,
	localName: string,
): string | undefined {
	return attributes.find(
		(attr) => attr.namespaceUri === "" && attr.localName === localName,
	)?.value;
}

/** Read the manifest id→href map and the ordered spine idrefs of content.hpf. */
function parseHpfReferences(hpf: string): {
	manifest: Map<string, string>;
	spine: string[];
} {
	const manifest = new Map<string, string>();
	const spine: string[] = [];
	const path: Array<{ namespaceUri: string; localName: string }> = [];
	let manifestCount = 0;
	let spineCount = 0;

	walkXml(hpf, "hwpx content.hpf is malformed", {
		onOpen(element) {
			if (element.depth === 0) {
				if (
					element.namespaceUri !== OPF_NS ||
					element.localName !== "package"
				) {
					failUnsupported("hwpx content.hpf has no package root");
				}
			} else if (
				element.depth === 1 &&
				element.namespaceUri === OPF_NS &&
				element.localName === "manifest"
			) {
				manifestCount += 1;
			} else if (
				element.depth === 1 &&
				element.namespaceUri === OPF_NS &&
				element.localName === "spine"
			) {
				spineCount += 1;
			} else if (
				element.depth === 2 &&
				path[0]?.namespaceUri === OPF_NS &&
				path[0]?.localName === "package" &&
				path[1]?.namespaceUri === OPF_NS &&
				path[1]?.localName === "manifest" &&
				element.namespaceUri === OPF_NS &&
				element.localName === "item"
			) {
				const id = getUnqualifiedAttr(element.attributes, "id");
				const href = getUnqualifiedAttr(element.attributes, "href");
				if (!id || !href || manifest.has(id)) {
					failUnsupported("hwpx content.hpf manifest item is invalid");
				}
				manifest.set(id, href);
			} else if (
				element.depth === 2 &&
				path[0]?.namespaceUri === OPF_NS &&
				path[0]?.localName === "package" &&
				path[1]?.namespaceUri === OPF_NS &&
				path[1]?.localName === "spine" &&
				element.namespaceUri === OPF_NS &&
				element.localName === "itemref"
			) {
				const idref = getUnqualifiedAttr(element.attributes, "idref");
				if (!idref) failUnsupported("hwpx content.hpf spine item is invalid");
				spine.push(idref);
			}
			path.push({
				namespaceUri: element.namespaceUri,
				localName: element.localName,
			});
		},
		onClose() {
			path.pop();
		},
	});

	if (manifestCount !== 1 || spineCount !== 1) {
		failUnsupported("hwpx content.hpf needs one manifest and one spine");
	}
	return { manifest, spine };
}

function isUnsafePackagePath(path: string): boolean {
	return (
		path.startsWith("/") ||
		// biome-ignore lint/suspicious/noControlCharactersInRegex: reject control characters in entry names
		/[\u0000-\u001f\\]/.test(path) ||
		path.split("/").some((segment) => ["", ".", ".."].includes(segment))
	);
}

/** Validate a manifest href as a literal package-root zip entry name. */
function resolveHpfHref(href: string): string {
	if (
		/[?#\\]/.test(href) ||
		/^[a-z][a-z\d+.-]*:/i.test(href) ||
		isUnsafePackagePath(href)
	) {
		failUnsupported(`hwpx manifest href is not a package path: ${href}`);
	}
	if (href.includes("%")) {
		let decoded: string;
		try {
			decoded = decodeURIComponent(href);
		} catch {
			failUnsupported(`hwpx manifest href is not a package path: ${href}`);
		}
		if (isUnsafePackagePath(decoded)) {
			failUnsupported(`hwpx manifest href is not a package path: ${href}`);
		}
	}
	return href;
}

function inspectHwpxPartRoot(
	xml: string,
	name: string,
): { namespaceUri: string; localName: string } {
	let root: { namespaceUri: string; localName: string } | null = null;
	walkXml(xml, `hwpx invalid section XML: ${name}`, {
		onOpen(element) {
			if (element.depth === 0) {
				root = {
					namespaceUri: element.namespaceUri,
					localName: element.localName,
				};
			}
		},
	});
	if (!root) failUnsupported(`hwpx invalid section XML: ${name}`);
	return root;
}

/** Body sections in the order content.hpf declares them in its spine. */
function readHwpxSpineSections(
	entries: Record<string, Uint8Array>,
): Array<{ name: string; xml: string }> {
	const { manifest, spine } = parseHpfReferences(
		decodeHwpxText(entries["Contents/content.hpf"], "Contents/content.hpf"),
	);
	const sections: Array<{ name: string; xml: string }> = [];
	const seenIds = new Set<string>();
	const seenNames = new Set<string>();
	for (const idref of spine) {
		if (seenIds.has(idref)) {
			failUnsupported(`hwpx spine repeats a part: ${idref}`);
		}
		seenIds.add(idref);
		const href = manifest.get(idref);
		if (href === undefined) {
			failUnsupported(`hwpx spine references an unknown manifest id: ${idref}`);
		}
		const name = resolveHpfHref(href);
		if (!Object.prototype.hasOwnProperty.call(entries, name)) {
			failUnsupported(`hwpx manifest part is missing: ${name}`);
		}
		if (seenNames.has(name)) {
			failUnsupported(`hwpx spine lists a part twice: ${name}`);
		}
		seenNames.add(name);
		const xml = decodeHwpxText(entries[name], name);
		const root = inspectHwpxPartRoot(xml, name);
		if (root.namespaceUri === HWPX_HEAD_NS && root.localName === "head") {
			continue;
		}
		if (root.namespaceUri !== HWPX_SECTION_NS || root.localName !== "sec") {
			failUnsupported(`hwpx invalid section XML: ${name}`);
		}
		sections.push({ name, xml });
	}
	if (sections.length === 0)
		failUnsupported("hwpx spine lists no body section");
	return sections;
}

function readHwpxPackage(bytes: Uint8Array) {
	if (bytes.length > MAX_HWP_EXPANDED_BYTES)
		failUnsupported("hwpx file exceeds the size limit");
	let total = 0;
	const declaredSizes = new Map<string, number>();
	let entries: Record<string, Uint8Array>;
	try {
		entries = unzipSync(bytes, {
			filter: ({ name, originalSize, size, compression }) => {
				total += originalSize;
				if (
					declaredSizes.size >= MAX_HWPX_ENTRIES ||
					total > MAX_HWP_EXPANDED_BYTES
				) {
					failUnsupported("hwpx package exceeds the expansion limit");
				}
				if (
					declaredSizes.has(name) ||
					name === "__proto__" ||
					(compression === 0 && size !== originalSize)
				) {
					failUnsupported("hwpx invalid or duplicate zip entry");
				}
				declaredSizes.set(name, originalSize);
				return true;
			},
		});
	} catch (err) {
		if (err instanceof Error && err.message.startsWith("ax_hwp_unsupported:"))
			throw err;
		failUnsupported("hwpx zip entries unreadable");
	}
	for (const [name, size] of declaredSizes) {
		if (entries[name]?.byteLength !== size)
			failUnsupported(`hwpx zip entry size mismatch: ${name}`);
	}
	const mimetype = entries.mimetype;
	if (!mimetype || strFromU8(mimetype) !== HWPX_MIMETYPE) {
		failUnsupported("hwpx mimetype entry missing or wrong");
	}
	if (
		!entries["Contents/content.hpf"]?.length ||
		!entries["Contents/header.xml"]?.length
	) {
		failUnsupported("hwpx package lacks the document manifest or header");
	}
	const sections = readHwpxSpineSections(entries);
	return { entries, sections, mimetype };
}

/** Extract body paragraphs + tables from HWPX (ZIP) bytes. */
function extractHwpx(bytes: Uint8Array): AxHwpDocument {
	const { sections } = readHwpxPackage(bytes);
	const paragraphs: string[] = [];
	const tables: string[][][] = [];
	for (const { xml } of sections) {
		const { paragraphs: paras, tables: tbls } = parseHwpxSection(xml);
		paragraphs.push(...paras);
		tables.push(...tbls);
	}
	return {
		kind: "hwpx",
		paragraphs,
		tables,
		markdown: axHwpToMarkdown(paragraphs, tables),
	};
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

const CFB_END_OF_CHAIN = -2;

function* walkCfbChain(
	start: number,
	fat: number[],
	sectorCount: number,
): Generator<number> {
	const seen = new Set<number>();
	for (let sector = start; sector !== CFB_END_OF_CHAIN; sector = fat[sector]) {
		if (
			!Number.isInteger(sector) ||
			sector < 0 ||
			sector >= sectorCount ||
			sector >= fat.length ||
			seen.has(sector)
		) {
			failUnsupported("invalid or cyclic HWP5 sector chain");
		}
		seen.add(sector);
		yield sector;
	}
}

function readCfbChain(
	source: Uint8Array,
	sectorSize: number,
	fat: number[],
	start: number,
	size: number,
): Uint8Array {
	if (size > source.length)
		failUnsupported("hwp5 stream size exceeds its storage");
	if (size === 0) return new Uint8Array();
	const out = new Uint8Array(size);
	let written = 0;
	for (const sector of walkCfbChain(
		start,
		fat,
		Math.floor(source.length / sectorSize),
	)) {
		if (written === size)
			failUnsupported("hwp5 sector chain exceeds stream size");
		const bytes = Math.min(sectorSize, size - written);
		out.set(
			source.subarray(sector * sectorSize, sector * sectorSize + bytes),
			written,
		);
		written += bytes;
	}
	if (written !== size) failUnsupported("truncated hwp5 stream");
	return out;
}

function readI32LE(view: DataView, offset: number): number {
	return view.getInt32(offset, true);
}

function readU32LE(view: DataView, offset: number): number {
	return view.getUint32(offset, true);
}

function decodeEntryName(
	bytes: Uint8Array,
	offset: number,
	charCount: number,
): string {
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
	const major = view.getUint16(26, true);
	const sectorShift = view.getUint16(30, true);
	if (
		view.getUint16(28, true) !== 0xfffe ||
		view.getUint16(32, true) !== 6 ||
		!((major === 3 && sectorShift === 9) || (major === 4 && sectorShift === 12))
	) {
		failUnsupported("invalid hwp5 compound file header");
	}
	const sectorSize = 1 << sectorShift;
	const miniSectorSize = 64;
	if (file.length < sectorSize * 2 || file.length % sectorSize !== 0) {
		failUnsupported("truncated hwp5 compound file");
	}
	const sectorCount = file.length / sectorSize - 1;
	const fatCount = readU32LE(view, 44);
	const firstDirSector = readI32LE(view, 48);
	const miniCutoff = readU32LE(view, 56);
	const firstMiniFatSector = readI32LE(view, 60);
	const miniFatCount = readU32LE(view, 64);
	const firstDiFatSector = readI32LE(view, 68);
	const diFatCount = readU32LE(view, 72);
	if (
		miniCutoff !== 4096 ||
		fatCount === 0 ||
		fatCount > sectorCount ||
		miniFatCount > sectorCount ||
		diFatCount > sectorCount
	) {
		failUnsupported("invalid hwp5 compound file sector counts");
	}

	const fatSectorIds: number[] = [];
	for (let i = 0; i < 109; i++) {
		const id = readI32LE(view, 76 + i * 4);
		if (id >= 0) fatSectorIds.push(id);
	}
	let diFatSector = firstDiFatSector;
	const diFatSeen = new Set<number>();
	for (let n = 0; n < diFatCount; n++) {
		if (
			diFatSector < 0 ||
			diFatSector >= sectorCount ||
			diFatSeen.has(diFatSector)
		) {
			failUnsupported("invalid or cyclic HWP5 DIFAT chain");
		}
		diFatSeen.add(diFatSector);
		const offset = (1 + diFatSector) * sectorSize;
		const words = sectorSize / 4;
		for (let i = 0; i < words - 1; i++) {
			const id = readI32LE(view, offset + i * 4);
			if (id >= 0) fatSectorIds.push(id);
		}
		diFatSector = readI32LE(view, offset + (words - 1) * 4);
	}
	if (
		fatSectorIds.length !== fatCount ||
		new Set(fatSectorIds).size !== fatCount ||
		fatSectorIds.some((id) => id >= sectorCount || diFatSeen.has(id))
	) {
		failUnsupported("invalid hwp5 FAT sectors");
	}

	const fat: number[] = [];
	for (const id of fatSectorIds) {
		const offset = (1 + id) * sectorSize;
		for (let i = 0; i < sectorSize / 4; i++) {
			fat.push(readI32LE(view, offset + i * 4));
		}
	}

	const sectors = file.subarray(sectorSize);
	const miniFat: number[] = [];
	const miniFatBytes = readCfbChain(
		sectors,
		sectorSize,
		fat,
		firstMiniFatSector,
		miniFatCount * sectorSize,
	);
	const miniFatView = new DataView(miniFatBytes.buffer);
	for (let i = 0; i < miniFatBytes.length; i += 4) {
		miniFat.push(miniFatView.getInt32(i, true));
	}

	const entries: CfbDirEntry[] = [];
	for (const sector of walkCfbChain(firstDirSector, fat, sectorCount)) {
		const start = (sector + 1) * sectorSize;
		for (let offset = start; offset < start + sectorSize; offset += 128) {
			const entryView = new DataView(
				file.buffer,
				file.byteOffset + offset,
				128,
			);
			const nameLen = entryView.getUint16(64, true);
			const type = entryView.getUint8(66);
			if (
				type !== 0 &&
				(nameLen < 2 ||
					nameLen > 64 ||
					nameLen % 2 !== 0 ||
					(major === 4 && entryView.getUint32(124, true) !== 0))
			) {
				failUnsupported("invalid hwp5 directory entry");
			}
			entries.push({
				name: decodeEntryName(file, offset, Math.max(0, nameLen / 2 - 1)),
				type,
				left: entryView.getInt32(68, true),
				right: entryView.getInt32(72, true),
				child: entryView.getInt32(76, true),
				start: entryView.getInt32(116, true),
				size: entryView.getUint32(120, true),
			});
		}
	}

	const root = entries[0];
	if (root?.type !== 5) failUnsupported("hwp5 root directory entry missing");
	const miniStream = readCfbChain(
		sectors,
		sectorSize,
		fat,
		root.start,
		root.size,
	);

	return {
		sectorSize,
		miniSectorSize,
		miniCutoff,
		fat,
		miniFat,
		miniStream,
		entries,
	};
}

/**
 * Find a stream by path (e.g. ["BodyText", "Section0"]) using the red-black
 * tree links (left/right/child) of each directory storage.
 */
function cfbChildren(
	volume: CfbVolume,
	storage: CfbDirEntry,
): Map<string, CfbDirEntry> {
	const children = new Map<string, CfbDirEntry>();
	const stack = [storage.child];
	const seen = new Set<number>();
	while (stack.length > 0) {
		const id = stack.pop()!;
		if (id === -1) continue;
		const entry = volume.entries[id];
		if (!entry || seen.has(id) || (entry.type !== 1 && entry.type !== 2)) {
			failUnsupported("invalid or cyclic HWP5 directory links");
		}
		seen.add(id);
		const name = entry.name.toLowerCase();
		if (children.has(name)) failUnsupported("duplicate HWP5 directory name");
		children.set(name, entry);
		stack.push(entry.left, entry.right);
	}
	return children;
}

/** Read a full stream following the FAT chain (or the miniFAT chain). */
function readCfbStream(
	file: Uint8Array,
	volume: CfbVolume,
	entry: CfbDirEntry,
): Uint8Array {
	if (entry.size < volume.miniCutoff) {
		return readCfbChain(
			volume.miniStream,
			volume.miniSectorSize,
			volume.miniFat,
			entry.start,
			entry.size,
		);
	}
	return readCfbChain(
		file.subarray(volume.sectorSize),
		volume.sectorSize,
		volume.fat,
		entry.start,
		entry.size,
	);
}

interface Hwp5Record {
	tag: number;
	level: number;
	payload: Uint8Array;
}

function* walkHwp5Records(section: Uint8Array): Generator<Hwp5Record> {
	const view = new DataView(section.buffer, section.byteOffset, section.length);
	let offset = 0;
	while (offset < section.length) {
		if (offset + 4 > section.length)
			failUnsupported("truncated hwp5 record header");
		const header = view.getUint32(offset, true);
		offset += 4;
		const tag = header & 0x3ff;
		const level = (header >> 10) & 0x3ff;
		let size = header >>> 20;
		if (size === 0xfff) {
			if (offset + 4 > section.length)
				failUnsupported("truncated hwp5 extended record header");
			size = view.getUint32(offset, true);
			offset += 4;
		}
		const payload = section.subarray(offset, offset + size);
		if (payload.length < size) failUnsupported("truncated hwp5 record payload");
		offset += size;
		yield { tag, level, payload };
	}
}

/** Decode one ParaText payload into plain text (control codes skipped). */
function decodeHwp5ParaText(payload: Uint8Array): string {
	if (payload.length % 2 !== 0)
		failUnsupported("truncated hwp5 paragraph character");
	const view = new DataView(payload.buffer, payload.byteOffset, payload.length);
	const unitCount = Math.floor(payload.length / 2);
	let out = "";
	let i = 0;
	while (i < unitCount) {
		const code = view.getUint16(i * 2, true);
		if (code <= 0x1f) {
			if (HWP5_SINGLE_UNIT_CONTROLS.has(code)) {
				if (code === 0x0a || code === 0x1e || code === 0x1f) out += " ";
				if (code === 0x18) out += "-";
				i += 1;
			} else {
				if (i + 8 > unitCount)
					failUnsupported("truncated hwp5 paragraph control");
				if (code === 0x09) out += " ";
				i += 8;
			}
			continue;
		}
		out += String.fromCharCode(code);
		i += 1;
	}
	return out.trim();
}

interface Hwp5TableState {
	level: number;
	grid: string[][];
	occupied: Set<number>;
	cell?: {
		row: number;
		col: number;
		texts: string[];
		paragraphs: number;
		seen: number;
	};
}

function finishHwp5Cell(table: Hwp5TableState) {
	const cell = table.cell;
	if (!cell) return;
	if (cell.paragraphs !== cell.seen)
		failUnsupported("incomplete hwp5 table cell paragraphs");
	table.grid[cell.row][cell.col] = cell.texts.join(" ").trim();
	table.cell = undefined;
}

function readHwp5Section(
	section: Uint8Array,
	paragraphs: string[],
	tables: string[][][],
) {
	const stack: Hwp5TableState[] = [];
	const tableControls: boolean[] = [];
	const closeTable = () => {
		const table = stack.pop()!;
		finishHwp5Cell(table);
		if (table.occupied.size !== table.grid.length * table.grid[0].length)
			failUnsupported("incomplete hwp5 table");
	};

	for (const { tag, level, payload } of walkHwp5Records(section)) {
		while (stack.length && level < stack[stack.length - 1].level) closeTable();
		const table = stack[stack.length - 1];
		tableControls.length = level;
		tableControls.push(
			tag === HWP5_CTRL_HEADER &&
				strFromU8(payload.subarray(0, 4), true) === " lbt",
		);
		if (tag === HWP5_TABLE) {
			if (
				!tableControls[level - 1] ||
				(table ? !table.cell || level !== table.level + 2 : level !== 2)
			)
				failUnsupported("hwp5 table outside a supported table control");
			const view = new DataView(
				payload.buffer,
				payload.byteOffset,
				payload.length,
			);
			const rows = payload.length >= 8 ? view.getUint16(4, true) : 0;
			const cols = payload.length >= 8 ? view.getUint16(6, true) : 0;
			if (rows === 0 || cols === 0 || rows > 256 || cols > 64)
				failUnsupported("unsupported hwp5 table dimensions");
			const grid = Array.from({ length: rows }, () =>
				new Array<string>(cols).fill(""),
			);
			// Register in document order. Nested tables have their own coordinates.
			tables.push(grid);
			stack.push({ level, grid, occupied: new Set() });
		} else if (tag === HWP5_LIST_HEADER && table && level === table.level) {
			finishHwp5Cell(table);
			if (payload.length < 16) failUnsupported("truncated hwp5 table cell");
			const view = new DataView(
				payload.buffer,
				payload.byteOffset,
				payload.length,
			);
			const col = view.getUint16(8, true);
			const row = view.getUint16(10, true);
			const width = view.getUint16(12, true);
			const height = view.getUint16(14, true);
			const cols = table.grid[0].length;
			if (
				!width ||
				!height ||
				col + width > cols ||
				row + height > table.grid.length
			)
				failUnsupported("invalid hwp5 table cell span");
			// Only the top-left cell holds text; covered slots stay empty in Markdown.
			for (let y = row; y < row + height; y++) {
				for (let x = col; x < col + width; x++) {
					const position = y * cols + x;
					if (table.occupied.has(position))
						failUnsupported("overlapping hwp5 table cells");
					table.occupied.add(position);
				}
			}
			table.cell = {
				row,
				col,
				texts: [],
				paragraphs: view.getUint16(0, true),
				seen: 0,
			};
		} else if (
			tag === HWP5_PARA_HEADER &&
			table?.cell &&
			level === table.level
		) {
			table.cell.seen++;
		} else if (tag === HWP5_PARA_TEXT) {
			const text = decodeHwp5ParaText(payload);
			if (text && table?.cell && level === table.level + 1)
				table.cell.texts.push(text);
			else if (text && !table && level === 1) paragraphs.push(text);
		}
	}
	while (stack.length) closeTable();
}

/** Extract body paragraphs + tables from HWP5 (OLE) bytes. */
function extractHwp5(bytes: Uint8Array): AxHwpDocument {
	if (bytes.length < 512) failUnsupported("hwp5 file too small for OLE header");
	if (bytes.length > MAX_HWP_EXPANDED_BYTES)
		failUnsupported("hwp5 file exceeds the size limit");
	const volume = parseCfbVolume(bytes);
	const children = cfbChildren(volume, volume.entries[0]);

	const fileHeader = children.get("fileheader");
	if (fileHeader?.type !== 2) failUnsupported("hwp5 FileHeader stream missing");
	const fileHeaderBytes = readCfbStream(bytes, volume, fileHeader);
	if (
		fileHeaderBytes.length < 40 ||
		fileHeaderBytes[35] !== 5 ||
		!strFromU8(fileHeaderBytes.subarray(0, 32)).startsWith(HWP5_SIGNATURE)
	) {
		failUnsupported("hwp5 signature mismatch");
	}
	const flags = new DataView(fileHeaderBytes.buffer).getUint32(36, true);
	// Password, distribution, DRM, certificate encryption and certificate DRM.
	if ((flags & 0x516) !== 0)
		failUnsupported("protected or distribution HWP5 document");
	const compressed = (flags & 1) !== 0;

	const bodyStorage = children.get("bodytext");
	if (bodyStorage?.type !== 1) failUnsupported("hwp5 BodyText storage missing");
	const sections = [...cfbChildren(volume, bodyStorage)]
		.filter(([name]) => /^section\d+$/.test(name))
		.sort(([a], [b]) => a.localeCompare(b, "en", { numeric: true }));
	if (
		sections.length === 0 ||
		sections.some(
			([name, entry], index) => name !== `section${index}` || entry.type !== 2,
		)
	) {
		failUnsupported("hwp5 has missing or invalid BodyText sections");
	}

	const paragraphs: string[] = [];
	const tables: string[][][] = [];
	let remaining = MAX_HWP_EXPANDED_BYTES;
	for (const [index, [, entry]] of sections.entries()) {
		let section = readCfbStream(bytes, volume, entry);
		if (compressed) {
			try {
				// fflate truncates to the supplied size. The extra byte detects overflow.
				section = inflateSync(section, { out: new Uint8Array(remaining + 1) });
			} catch {
				failUnsupported(`hwp5 section ${index} deflate failed`);
			}
		}
		remaining -= section.length;
		if (remaining < 0)
			failUnsupported("hwp5 sections exceed the expansion limit");
		if (section.length === 0) failUnsupported("hwp5 empty BodyText section");
		readHwp5Section(section, paragraphs, tables);
	}
	return {
		kind: "hwp5",
		paragraphs,
		tables,
		markdown: axHwpToMarkdown(paragraphs, tables, "hwp5"),
	};
}

/** Extract a Hangul document from raw bytes by magic-byte detection. */
export function extractAxHwpDocument(bytes: Uint8Array): AxHwpDocument {
	const kind = detectAxHwpKind(bytes);
	if (kind === "hwp5") return extractHwp5(bytes);
	if (kind === "hwpx") return extractHwpx(bytes);
	failUnsupported("not a Hangul (HWP/HWPX) document");
}

// ─── Submission HWPX fill from approved Markdown ─────────────────────────────

function parseMarkdownRow(line: string): string[] {
	const contents = line.slice(1, line.endsWith("|") ? -1 : undefined);
	const cells: string[] = [];
	let cell = "";
	for (let i = 0; i < contents.length; i++) {
		const char = contents[i];
		if (
			char === "\\" &&
			(contents[i + 1] === "|" ||
				contents[i + 1] === "\\" ||
				contents[i + 1] === "~")
		) {
			cell += contents[++i];
		} else if (char === "|") {
			cells.push(cell.trim());
			cell = "";
		} else {
			cell += char;
		}
	}
	cells.push(cell.trim());
	return cells;
}

function parseApprovedMarkdown(markdown: string): {
	paragraphs: string[];
	tables: string[][][];
} {
	const paragraphs: string[] = [];
	const tables: string[][][] = [];
	let table: string[][] | null = null;
	for (const line of markdown.split(/\r?\n/).map((line) => line.trim())) {
		if (!line.startsWith("|")) {
			if (table) {
				tables.push(table);
				table = null;
			}
			if (line)
				paragraphs.push(
					paragraphs.length === 0 ? line.replace(/^#\s+/, "") : line,
				);
			continue;
		}
		(table ??= []).push(parseMarkdownRow(line));
	}
	if (table) tables.push(table);

	for (const rows of tables) {
		const separator = rows[1];
		if (
			!separator ||
			separator.length !== rows[0].length ||
			!separator.every((cell) => /^:?-{3,}:?$/.test(cell))
		) {
			failUnsupported(
				"approved Markdown table needs a column separator below its header",
			);
		}
		rows.splice(1, 1);
	}
	return { paragraphs, tables };
}

function assertXmlSafe(text: string): void {
	// biome-ignore lint/suspicious/noControlCharactersInRegex: XML 1.0 forbids these characters
	if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/.test(text)) {
		failUnsupported("approved field contains characters forbidden in XML");
	}
}

function replaceFieldText(block: string, value: string): string {
	assertXmlSafe(value);
	const textElements = scanXmlBlocks(block, "hp:t");
	if (
		textElements.length === 0 ||
		textElements.some(
			({ text }) =>
				!/^<hp:t(?:\s[^>]*)?\/>$|^<hp:t(?:\s[^>]*)?>[^<]*<\/hp:t>$/.test(text),
		)
	) {
		failUnsupported("hwpx field has no writable plain text runs");
	}

	// Preserve run styling and let the final run hold any additional text.
	const characters = Array.from(value);
	let offset = 0;
	const edits = textElements.map((element, index) => {
		const oldLength = Array.from(collectHpText(element.text)).length;
		const end =
			index === textElements.length - 1
				? characters.length
				: offset + oldLength;
		const chunk = characters.slice(offset, end).join("");
		offset = end;
		const opening = element.text
			.slice(0, element.text.indexOf(">") + 1)
			.replace(/\/>$/, ">");
		return { ...element, text: opening + escapeXmlText(chunk) + "</hp:t>" };
	});
	return replaceXmlBlocks(block, edits);
}

function xmlIntAttribute(element: string, name: string): number {
	return Number(
		element.match(new RegExp("\\s" + name + "=[\"'](\\d+)[\"']"))?.[1],
	);
}

function fillHwpxTable(
	table: string,
	approved: string[][],
): { text: string; replacements: number } {
	const rows = scanXmlBlocks(table, "hp:tr");
	const opening = table.slice(0, table.indexOf(">") + 1);
	const rowCount = xmlIntAttribute(opening, "rowCnt");
	const colCount = xmlIntAttribute(opening, "colCnt");
	if (
		scanXmlBlocks(
			table.slice(opening.length, table.lastIndexOf("</hp:tbl")),
			"hp:tbl",
		).length > 0 ||
		rows.length !== approved.length ||
		rows.length !== rowCount ||
		!(colCount >= 2)
	) {
		failUnsupported("approved table rows do not match a supported HWPX table");
	}

	let replacements = 0;
	const labels = new Set<string>();
	const edits = rows.map((row, rowIndex) => {
		const cells = scanXmlBlocks(row.text, "hp:tc");
		const wanted = approved[rowIndex];
		const current = cells.map(({ text }) => collectHpText(text));
		if (
			cells.length !== wanted.length ||
			cells.length !== colCount ||
			cells.some(({ text }, colIndex) => {
				const address = scanXmlBlocks(text, "hp:cellAddr")[0]?.text ?? "";
				const span = scanXmlBlocks(text, "hp:cellSpan")[0]?.text ?? "";
				return (
					xmlIntAttribute(address, "colAddr") !== colIndex ||
					xmlIntAttribute(address, "rowAddr") !== rowIndex ||
					xmlIntAttribute(span, "colSpan") !== 1 ||
					xmlIntAttribute(span, "rowSpan") !== 1
				);
			})
		) {
			failUnsupported(
				"approved table columns do not match a rectangular HWPX row",
			);
		}
		if (!wanted[0] || current[0] !== wanted[0] || labels.has(wanted[0])) {
			failUnsupported(
				"approved table row label is missing, duplicate, or unmatched",
			);
		}
		labels.add(wanted[0]);
		if (
			rowIndex === 0 &&
			current.some((value, index) => value !== wanted[index])
		) {
			failUnsupported("approved table headers must match the HWPX template");
		}
		const cellEdits: XmlBlock[] = [];
		cells.forEach((cell, index) => {
			if (current[index] === wanted[index]) return;
			if (
				xmlIntAttribute(
					cell.text.slice(0, cell.text.indexOf(">") + 1),
					"protect",
				) === 1
			) {
				failUnsupported("hwpx field is protected");
			}
			cellEdits.push({
				...cell,
				text: replaceFieldText(cell.text, wanted[index]),
			});
			replacements += 1;
		});
		return { ...row, text: replaceXmlBlocks(row.text, cellEdits) };
	});
	return { text: replaceXmlBlocks(table, edits), replacements };
}

/**
 * Apply approved text to the corresponding template paragraphs and value
 * cells. Paragraphs, tables and labeled rows follow the template order.
 * Headers, row labels, geometry and other package entries are kept intact.
 * Totals are values supplied in the approved Markdown.
 */
export function fillAxHwpxFromMarkdown(
	templateBytes: Uint8Array,
	markdown: string,
): AxHwpxFillResult {
	if (detectAxHwpKind(templateBytes) !== "hwpx") {
		failUnsupported("submission template is not an HWPX document");
	}
	const { entries, sections, mimetype } = readHwpxPackage(templateBytes);
	const approved = parseApprovedMarkdown(markdown);
	let paragraphIndex = 0;
	let tableIndex = 0;
	let replacements = 0;
	for (const { name, xml } of sections) {
		const edits: XmlBlock[] = [];
		for (const paragraph of scanXmlBlocks(xml, "hp:p")) {
			const outsideTable = removeXmlTables(paragraph.text);
			const current = collectHpText(outsideTable);
			if (!current) continue;
			const wanted = approved.paragraphs[paragraphIndex++];
			if (wanted === undefined)
				failUnsupported("approved body paragraph is missing");
			if (current === wanted) continue;
			if (outsideTable !== paragraph.text)
				failUnsupported("hwpx paragraph embeds a table");
			edits.push({
				...paragraph,
				text: replaceFieldText(paragraph.text, wanted),
			});
			replacements += 1;
		}
		for (const table of scanXmlBlocks(xml, "hp:tbl")) {
			const wanted = approved.tables[tableIndex++];
			if (!wanted)
				failUnsupported("approved Markdown is missing an HWPX table");
			const filled = fillHwpxTable(table.text, wanted);
			if (filled.replacements > 0) edits.push({ ...table, text: filled.text });
			replacements += filled.replacements;
		}
		if (edits.length > 0) entries[name] = strToU8(replaceXmlBlocks(xml, edits));
	}
	if (
		paragraphIndex !== approved.paragraphs.length ||
		tableIndex !== approved.tables.length ||
		paragraphIndex + tableIndex === 0
	) {
		failUnsupported("approved Markdown fields do not match the HWPX template");
	}
	if (replacements === 0) return { bytes: templateBytes, replacements };

	const ordered: Zippable = { mimetype: [mimetype, { level: 0 }] };
	for (const [name, data] of Object.entries(entries)) {
		if (name !== "mimetype") ordered[name] = data;
	}
	return { bytes: zipSync(ordered), replacements };
}

/** Validate an HWPX ZIP package strictly (fail-closed on malformed/broken forms). */
export function validateHwpxPackage(bytes: Uint8Array): void {
	readHwpxPackage(bytes);
}

function replaceParagraphTextPreservingStyle(
	block: string,
	value: string,
): string {
	assertXmlSafe(value);
	const textElements = scanXmlBlocks(block, "hp:t");
	if (textElements.length === 0) {
		failUnsupported("hwpx field has no writable plain text runs");
	}
	const isPlainTextRuns = textElements.every(({ text }) =>
		/^<hp:t(?:\s[^>]*)?\/>$|^<hp:t(?:\s[^>]*)?>[^<]*<\/hp:t>$/.test(text),
	);
	if (isPlainTextRuns) {
		return replaceFieldText(block, value);
	}
	// Fallback when an <hp:t> contains inline tags such as <hp:lineBreak/> or <hp:tab/>:
	// write the escaped replacement into the first <hp:t> and clear subsequent <hp:t>s,
	// preserving <hp:p> paraPrIDRef/styleIDRef and <hp:run> charPrIDRef.
	const edits = textElements.map((element, index) => {
		const opening = element.text
			.slice(0, element.text.indexOf(">") + 1)
			.replace(/\/>$/, ">");
		return {
			...element,
			text:
				index === 0
					? `${opening}${escapeXmlText(value)}</hp:t>`
					: `${opening}</hp:t>`,
		};
	});
	return replaceXmlBlocks(block, edits);
}

/**
 * Remove optional OWPML `<hp:linesegarray>` layout caches (both paired and
 * self-closing) so Hancom Hangul recalculates line breaks cleanly after text
 * length changes, preventing out-of-bounds `textpos` document corruption errors.
 */
function stripLineSegArrays(xml: string): string {
	const blocks = scanXmlBlocks(xml, "hp:linesegarray");
	if (blocks.length === 0) return xml;
	return replaceXmlBlocks(
		xml,
		blocks.map((block) => ({ ...block, text: "" })),
	);
}

/**
 * Patch matching paragraphs and table cells inside an existing `.hwpx` template
 * while preserving 100% of the original ZIP package (`Contents/header.xml`,
 * `settings.xml`, `version.xml`, `META-INF/*`, `mimetype` uncompressed level 0,
 * paragraph/character style references, bullets, and table borders).
 */
export function patchHwpxTemplate(
	templateBytes: Uint8Array,
	replacements: ReadonlyArray<AxHwpxReplacement>,
): AxHwpxPatchResult {
	if (detectAxHwpKind(templateBytes) !== "hwpx") {
		failUnsupported("submission template is not an HWPX document");
	}
	if (!Array.isArray(replacements) || replacements.length === 0) {
		failUnsupported("hwpx replacements must be a non-empty array");
	}
	for (const item of replacements) {
		if (
			!item ||
			typeof item.find !== "string" ||
			item.find.length === 0 ||
			typeof item.replace !== "string"
		) {
			failUnsupported(
				"hwpx replacement requires non-empty find and string replace",
			);
		}
		assertXmlSafe(item.replace);
	}

	const { entries, sections, mimetype } = readHwpxPackage(templateBytes);
	const matchedSet = new Set<string>();
	let totalReplacements = 0;

	const patchLeafParagraph = (pXml: string): string => {
		const current = collectHpText(pXml);
		if (!current) return pXml;
		let updated = current;
		let hits = 0;
		for (const { find, replace } of replacements) {
			if (!updated.includes(find)) continue;
			const parts = updated.split(find);
			const count = parts.length - 1;
			if (count > 0) {
				updated = parts.join(replace);
				hits += count;
				totalReplacements += count;
				matchedSet.add(find);
			}
		}
		if (hits === 0 || updated === current) return pXml;
		return replaceParagraphTextPreservingStyle(pXml, updated);
	};

	const patchParagraphsInXml = (xml: string): string => {
		const pBlocks = scanXmlBlocks(xml, "hp:p");
		const edits: XmlBlock[] = [];
		for (const pBlock of pBlocks) {
			const openEnd = pBlock.text.indexOf(">") + 1;
			const closeStart = pBlock.text.lastIndexOf("</hp:p>");
			if (openEnd <= 0 || closeStart < openEnd) continue;
			const inner = pBlock.text.slice(openEnd, closeStart);
			const nestedP = scanXmlBlocks(inner, "hp:p");
			if (nestedP.length > 0) {
				const patchedInner = patchParagraphsInXml(inner);
				if (patchedInner !== inner) {
					edits.push({
						...pBlock,
						text:
							pBlock.text.slice(0, openEnd) +
							patchedInner +
							pBlock.text.slice(closeStart),
					});
				}
				continue;
			}
			const patched = patchLeafParagraph(pBlock.text);
			if (patched !== pBlock.text) {
				edits.push({ ...pBlock, text: patched });
			}
		}
		return edits.length > 0 ? replaceXmlBlocks(xml, edits) : xml;
	};

	for (const { name, xml } of sections) {
		const patched = patchParagraphsInXml(xml);
		if (patched !== xml) {
			entries[name] = strToU8(stripLineSegArrays(patched));
		}
	}

	if (totalReplacements === 0) {
		throw new Error(
			`hwpx_replace_no_match: none of the ${replacements.length} replacement find strings matched any text in the template`,
		);
	}

	const matchedFinds: string[] = [];
	const unmatchedFinds: string[] = [];
	const seenFinds = new Set<string>();
	for (const { find } of replacements) {
		if (seenFinds.has(find)) continue;
		seenFinds.add(find);
		if (matchedSet.has(find)) {
			matchedFinds.push(find);
		} else {
			unmatchedFinds.push(find);
		}
	}

	const ordered: Zippable = { mimetype: [mimetype, { level: 0 }] };
	for (const [name, data] of Object.entries(entries)) {
		if (name !== "mimetype") ordered[name] = data;
	}
	const outBytes = zipSync(ordered);
	validateHwpxPackage(outBytes);
	return {
		bytes: outBytes,
		replacements: totalReplacements,
		matchedFinds,
		unmatchedFinds,
	};
}

/**
 * Generate a clean, standards-compliant OWPML `.hwpx` ZIP directly from
 * approved Markdown (paragraphs + optional GFM tables) without requiring an
 * existing `.hwpx` template.
 */
export function createHwpxFromMarkdown(markdown: string): AxHwpxFillResult {
	const approved = parseApprovedMarkdown(markdown);
	if (approved.paragraphs.length === 0 && approved.tables.length === 0) {
		failUnsupported("approved Markdown has no content");
	}
	for (const p of approved.paragraphs) assertXmlSafe(p);
	for (const tbl of approved.tables) {
		for (const row of tbl) {
			for (const cell of row) assertXmlSafe(cell);
		}
	}

	const title = approved.paragraphs[0] ?? "Document";
	const bodyParts: string[] = [];
	let paraId = 0;
	let replacements = 0;

	const secPrXml =
		'<hp:secPr id="" textDirection="HORIZONTAL" spaceColumns="1134" tabStop="8000" tabStopVal="4000" tabStopUnit="HWPUNIT" outlineShapeIDRef="0" memoShapeIDRef="0" textVerticalWidthHead="0" masterPageCnt="0"><hp:grid lineGrid="0" charGrid="0" wonggojiFormat="0"/><hp:startNum pageStartsOn="BOTH" page="0" pic="0" tbl="0" equation="0"/><hp:visibility hideFirstHeader="0" hideFirstFooter="0" hideFirstMasterPage="0" border="SHOW_ALL" fill="SHOW_ALL" hideFirstPageNum="0" hideFirstEmptyLine="0" showLineNumber="0"/><hp:lineNumberShape restartType="0" countBy="0" distance="0" startNumber="0"/><hp:pagePr landscape="WIDELY" width="59528" height="84188" gutterType="LEFT_ONLY"><hp:margin header="4252" footer="4252" gutter="0" left="8504" right="8504" top="5668" bottom="4252"/></hp:pagePr><hp:footNotePr><hp:autoNumFormat type="DIGIT" userChar="" prefixChar="" suffixChar=")" supscript="0"/><hp:noteLine length="-1" type="SOLID" width="0.12 mm" color="#000000"/><hp:noteSpacing betweenNotes="283" belowLine="567" aboveLine="850"/><hp:numbering type="CONTINUOUS" newNum="1"/><hp:placement place="EACH_COLUMN" beneathText="0"/></hp:footNotePr><hp:endNotePr><hp:autoNumFormat type="DIGIT" userChar="" prefixChar="" suffixChar=")" supscript="0"/><hp:noteLine length="14692344" type="SOLID" width="0.12 mm" color="#000000"/><hp:noteSpacing betweenNotes="0" belowLine="567" aboveLine="850"/><hp:numbering type="CONTINUOUS" newNum="1"/><hp:placement place="END_OF_DOCUMENT" beneathText="0"/></hp:endNotePr><hp:pageBorderFill type="BOTH" borderFillIDRef="1" textBorder="PAPER" headerInside="0" footerInside="0" fillArea="PAPER"><hp:offset left="1417" right="1417" top="1417" bottom="1417"/></hp:pageBorderFill><hp:pageBorderFill type="EVEN" borderFillIDRef="1" textBorder="PAPER" headerInside="0" footerInside="0" fillArea="PAPER"><hp:offset left="1417" right="1417" top="1417" bottom="1417"/></hp:pageBorderFill><hp:pageBorderFill type="ODD" borderFillIDRef="1" textBorder="PAPER" headerInside="0" footerInside="0" fillArea="PAPER"><hp:offset left="1417" right="1417" top="1417" bottom="1417"/></hp:pageBorderFill></hp:secPr><hp:ctrl><hp:colPr id="" type="NEWSPAPER" layout="LEFT" colCount="1" sameSz="1" sameGap="0"/></hp:ctrl>';
	bodyParts.push(
		`<hp:p id="${paraId++}" paraPrIDRef="0" styleIDRef="0" pageBreak="0" columnBreak="0" merged="0"><hp:run charPrIDRef="0">${secPrXml}</hp:run><hp:run charPrIDRef="0"><hp:t/></hp:run></hp:p>`,
	);

	for (const paragraph of approved.paragraphs) {
		bodyParts.push(
			`<hp:p id="${paraId++}" paraPrIDRef="0" styleIDRef="0" pageBreak="0" columnBreak="0" merged="0"><hp:run charPrIDRef="0"><hp:t>${escapeXmlText(paragraph)}</hp:t></hp:run></hp:p>`,
		);
		replacements += 1;
	}

	let tableId = 1;
	const contentWidth = 42520;
	const cellHeight = 2400;
	for (const table of approved.tables) {
		if (table.length === 0) continue;
		const colCnt = Math.max(...table.map((row) => row.length));
		if (colCnt === 0) continue;
		const baseCellWidth = Math.max(1000, Math.floor(contentWidth / colCnt));
		const colWidths = Array.from({ length: colCnt }, (_, index) =>
			colCnt * 1000 > contentWidth
				? 1000
				: index === colCnt - 1
					? contentWidth - baseCellWidth * (colCnt - 1)
					: baseCellWidth,
		);
		const tableWidth = colWidths.reduce((sum, width) => sum + width, 0);
		const tableHeight = table.length * cellHeight;
		const rowXml = table
			.map((row, rowIndex) => {
				const padded = [...row];
				while (padded.length < colCnt) padded.push("");
				const cellsXml = padded
					.map((cell, colIndex) => {
						replacements += 1;
						return `<hp:tc name="" header="${rowIndex === 0 ? 1 : 0}" hasMargin="0" protect="0" editable="0" dirty="0" borderFillIDRef="2"><hp:subList id="" textDirection="HORIZONTAL" lineWrap="BREAK" vertAlign="CENTER" linkListIDRef="0" linkListNextIDRef="0" textWidth="0" textHeight="0" hasTextRef="0" hasNumRef="0"><hp:p id="0" paraPrIDRef="0" styleIDRef="0" pageBreak="0" columnBreak="0" merged="0"><hp:run charPrIDRef="0"><hp:t>${escapeXmlText(cell)}</hp:t></hp:run></hp:p></hp:subList><hp:cellAddr colAddr="${colIndex}" rowAddr="${rowIndex}"/><hp:cellSpan colSpan="1" rowSpan="1"/><hp:cellSz width="${colWidths[colIndex]}" height="${cellHeight}"/><hp:cellMargin left="510" right="510" top="141" bottom="141"/></hp:tc>`;
					})
					.join("");
				return `<hp:tr>${cellsXml}</hp:tr>`;
			})
			.join("");
		bodyParts.push(
			`<hp:p id="${paraId++}" paraPrIDRef="0" styleIDRef="0" pageBreak="0" columnBreak="0" merged="0"><hp:run charPrIDRef="0"><hp:tbl id="${tableId++}" zOrder="0" numberingType="TABLE" textWrap="TOP_AND_BOTTOM" textFlow="BOTH_SIDES" lock="0" dropcapstyle="None" pageBreak="CELL" repeatHeader="1" rowCnt="${table.length}" colCnt="${colCnt}" cellSpacing="0" borderFillIDRef="2" noAdjust="0"><hp:sz width="${tableWidth}" widthRelTo="ABSOLUTE" height="${tableHeight}" heightRelTo="ABSOLUTE" protect="0"/><hp:pos treatAsChar="1" affectLSpacing="0" flowWithText="1" allowOverlap="0" holdAnchorAndSO="0" vertRelTo="PARA" horzRelTo="COLUMN" vertAlign="TOP" horzAlign="LEFT" vertOffset="0" horzOffset="0"/><hp:outMargin left="0" right="0" top="0" bottom="0"/><hp:inMargin left="510" right="510" top="141" bottom="141"/>${rowXml}</hp:tbl></hp:run></hp:p>`,
		);
	}

	const fontLangs = [
		"HANGUL",
		"LATIN",
		"HANJA",
		"JAPANESE",
		"OTHER",
		"SYMBOL",
		"USER",
	] as const;
	const fontfacesXml = fontLangs
		.map(
			(lang) =>
				`<hh:fontface lang="${lang}" fontCnt="2"><hh:font id="0" face="함초롬돋움" type="TTF" isEmbedded="0"><hh:typeInfo familyType="FCAT_GOTHIC" weight="6" proportion="4" contrast="0" strokeVariation="1" armStyle="1" letterform="1" midline="1" xHeight="1"/></hh:font><hh:font id="1" face="함초롬바탕" type="TTF" isEmbedded="0"><hh:typeInfo familyType="FCAT_GOTHIC" weight="6" proportion="4" contrast="0" strokeVariation="1" armStyle="1" letterform="1" midline="1" xHeight="1"/></hh:font></hh:fontface>`,
		)
		.join("");

	const versionXml =
		'<?xml version="1.0" encoding="UTF-8" standalone="yes" ?><hv:HCFVersion xmlns:hv="http://www.hancom.co.kr/hwpml/2011/version" tagetApplication="WORDPROCESSOR" major="5" minor="0" micro="5" buildNumber="0" os="1" xmlVersion="1.4" application="Hancom Office Hangul" appVersion="11, 0, 0, 2129"/>';
	const containerXml =
		'<?xml version="1.0" encoding="UTF-8" standalone="yes" ?><ocf:container xmlns:ocf="urn:oasis:names:tc:opendocument:xmlns:container" xmlns:hpf="http://www.hancom.co.kr/schema/2011/hpf"><ocf:rootfiles><ocf:rootfile full-path="Contents/content.hpf" media-type="application/hwpml-package+xml"/></ocf:rootfiles></ocf:container>';
	const contentHpf = `<?xml version="1.0" encoding="UTF-8" standalone="yes" ?><opf:package xmlns:opf="http://www.idpf.org/2007/opf/" version="" unique-identifier="" id=""><opf:metadata><opf:title>${escapeXmlText(title)}</opf:title><opf:language>ko</opf:language></opf:metadata><opf:manifest><opf:item id="header" href="Contents/header.xml" media-type="application/xml"/><opf:item id="section0" href="Contents/section0.xml" media-type="application/xml"/></opf:manifest><opf:spine><opf:itemref idref="header" linear="yes"/><opf:itemref idref="section0" linear="yes"/></opf:spine></opf:package>`;
	const headerXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes" ?><hh:head xmlns:hh="http://www.hancom.co.kr/hwpml/2011/head" xmlns:hc="http://www.hancom.co.kr/hwpml/2011/core" xmlns:hp="http://www.hancom.co.kr/hwpml/2011/paragraph" version="1.5" secCnt="1"><hh:beginNum page="1" footnote="1" endnote="1" pic="1" tbl="1" equation="1"/><hh:refList><hh:fontfaces itemCnt="7">${fontfacesXml}</hh:fontfaces><hh:borderFills itemCnt="2"><hh:borderFill id="1" threeD="0" shadow="0" centerLine="NONE" breakCellSeparateLine="0"><hh:slash type="NONE" Crooked="0" isCounter="0"/><hh:backSlash type="NONE" Crooked="0" isCounter="0"/><hh:leftBorder type="NONE" width="0.1 mm" color="#000000"/><hh:rightBorder type="NONE" width="0.1 mm" color="#000000"/><hh:topBorder type="NONE" width="0.1 mm" color="#000000"/><hh:bottomBorder type="NONE" width="0.1 mm" color="#000000"/><hh:diagonal type="SOLID" width="0.1 mm" color="#000000"/></hh:borderFill><hh:borderFill id="2" threeD="0" shadow="0" centerLine="NONE" breakCellSeparateLine="0"><hh:slash type="NONE" Crooked="0" isCounter="0"/><hh:backSlash type="NONE" Crooked="0" isCounter="0"/><hh:leftBorder type="SOLID" width="0.12 mm" color="#000000"/><hh:rightBorder type="SOLID" width="0.12 mm" color="#000000"/><hh:topBorder type="SOLID" width="0.12 mm" color="#000000"/><hh:bottomBorder type="SOLID" width="0.12 mm" color="#000000"/><hh:diagonal type="SOLID" width="0.1 mm" color="#000000"/></hh:borderFill></hh:borderFills><hh:charProperties itemCnt="1"><hh:charPr id="0" height="1000" textColor="#000000" shadeColor="none" useFontSpace="0" useKerning="0" symMark="NONE" borderFillIDRef="1"><hh:fontRef hangul="0" latin="0" hanja="0" japanese="0" other="0" symbol="0" user="0"/><hh:ratio hangul="100" latin="100" hanja="100" japanese="100" other="100" symbol="100" user="100"/><hh:spacing hangul="0" latin="0" hanja="0" japanese="0" other="0" symbol="0" user="0"/><hh:relSz hangul="100" latin="100" hanja="100" japanese="100" other="100" symbol="100" user="100"/><hh:offset hangul="0" latin="0" hanja="0" japanese="0" other="0" symbol="0" user="0"/><hh:underline type="NONE" shape="SOLID" color="#000000"/><hh:strikeout shape="NONE" color="#000000"/><hh:outline type="NONE"/><hh:shadow type="NONE" color="#C0C0C0" offsetX="10" offsetY="10"/></hh:charPr></hh:charProperties><hh:tabProperties itemCnt="1"><hh:tabPr id="0" autoTabLeft="0" autoTabRight="0"/></hh:tabProperties><hh:paraProperties itemCnt="1"><hh:paraPr id="0" tabPrIDRef="0" condense="0" fontLineHeight="0" snapToGrid="1" suppressLineNumbers="0" checked="0" textDir="LTR"><hh:align horizontal="JUSTIFY" vertical="BASELINE"/><hh:heading type="NONE" idRef="0" level="0"/><hh:breakSetting breakLatinWord="KEEP_WORD" breakNonLatinWord="BREAK_WORD" widowOrphan="0" keepWithNext="0" keepLines="0" pageBreakBefore="0" lineWrap="BREAK"/><hh:autoSpacing eAsianEng="0" eAsianNum="0"/><hh:margin><hc:intent value="0" unit="HWPUNIT"/><hc:left value="0" unit="HWPUNIT"/><hc:right value="0" unit="HWPUNIT"/><hc:prev value="0" unit="HWPUNIT"/><hc:next value="0" unit="HWPUNIT"/></hh:margin><hh:lineSpacing type="PERCENT" value="160" unit="HWPUNIT"/><hh:border borderFillIDRef="1" offsetLeft="0" offsetRight="0" offsetTop="0" offsetBottom="0" connect="0" ignoreMargin="0"/></hh:paraPr></hh:paraProperties><hh:styles itemCnt="1"><hh:style id="0" type="PARA" name="바탕글" engName="Normal" paraPrIDRef="0" charPrIDRef="0" nextStyleIDRef="0" langID="1042" lockForm="0"/></hh:styles></hh:refList><hh:compatibleDocument targetProgram="HWP201X"><hh:layoutCompatibility/></hh:compatibleDocument></hh:head>`;
	const sectionXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes" ?><hs:sec xmlns:hs="http://www.hancom.co.kr/hwpml/2011/section" xmlns:hp="http://www.hancom.co.kr/hwpml/2011/paragraph" xmlns:hc="http://www.hancom.co.kr/hwpml/2011/core">${bodyParts.join("")}</hs:sec>`;

	const ordered: Zippable = {
		mimetype: [strToU8(HWPX_MIMETYPE), { level: 0 }],
		"version.xml": strToU8(versionXml),
		"META-INF/container.xml": strToU8(containerXml),
		"Contents/content.hpf": strToU8(contentHpf),
		"Contents/header.xml": strToU8(headerXml),
		"Contents/section0.xml": strToU8(sectionXml),
	};
	return { bytes: zipSync(ordered), replacements };
}
