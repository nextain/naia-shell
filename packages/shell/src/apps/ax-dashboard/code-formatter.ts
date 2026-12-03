export type FormatLanguage =
	| "html"
	| "css"
	| "javascript"
	| "json"
	| "plaintext";

export interface FormatCodeResult {
	formatted: string;
	changed: boolean;
	language: FormatLanguage;
	error?: string;
}

const INDENT_UNIT = "  ";

const HTML_VOID_TAGS = new Set([
	"area",
	"base",
	"br",
	"col",
	"embed",
	"hr",
	"img",
	"input",
	"link",
	"meta",
	"param",
	"source",
	"track",
	"wbr",
]);

const HTML_RAW_PRESERVE_TAGS = new Set(["pre", "code", "textarea"]);
const HTML_EMBED_TAGS = new Set(["style", "script"]);
const HTML_INLINE_TAGS = new Set([
	"a",
	"abbr",
	"b",
	"bdi",
	"bdo",
	"cite",
	"data",
	"del",
	"dfn",
	"em",
	"i",
	"ins",
	"kbd",
	"mark",
	"q",
	"s",
	"samp",
	"small",
	"span",
	"strong",
	"sub",
	"sup",
	"time",
	"u",
	"var",
]);

export function detectFormatLanguage(filePath: string): FormatLanguage {
	const name = filePath.split(/[\\/]/).pop() ?? filePath;
	const dot = name.lastIndexOf(".");
	if (dot < 0) return "plaintext";
	const ext = name.slice(dot + 1).toLowerCase();
	if (ext === "json") return "json";
	if (ext === "html" || ext === "htm") return "html";
	if (ext === "css" || ext === "scss" || ext === "less") return "css";
	if (
		ext === "js" ||
		ext === "mjs" ||
		ext === "cjs" ||
		ext === "jsx" ||
		ext === "ts" ||
		ext === "tsx"
	) {
		return "javascript";
	}
	return "plaintext";
}

export function isFormattableFile(filePath: string): boolean {
	return detectFormatLanguage(filePath) !== "plaintext";
}

function formatJson(content: string): FormatCodeResult {
	try {
		const parsed: unknown = JSON.parse(content);
		const formatted = JSON.stringify(parsed, null, 2);
		return {
			formatted,
			changed: formatted !== content,
			language: "json",
		};
	} catch (err) {
		return {
			formatted: content,
			changed: false,
			language: "json",
			error: err instanceof Error ? err.message : String(err),
		};
	}
}

function normalizeCssDeclaration(line: string): string {
	if (line.startsWith("@")) return line;
	let inQuote: string | null = null;
	let parenDepth = 0;
	for (let i = 0; i < line.length; i++) {
		const ch = line[i];
		if (inQuote) {
			if (ch === "\\" && i + 1 < line.length) {
				i += 1;
				continue;
			}
			if (ch === inQuote) inQuote = null;
			continue;
		}
		if (ch === '"' || ch === "'") {
			inQuote = ch;
		} else if (ch === "(") {
			parenDepth += 1;
		} else if (ch === ")") {
			parenDepth = Math.max(0, parenDepth - 1);
		} else if (ch === ":" && parenDepth === 0) {
			const prop = line.slice(0, i).trimEnd();
			const val = line.slice(i + 1).trimStart();
			return `${prop}: ${val}`;
		}
	}
	return line;
}

export function formatCss(content: string): string {
	const src = content.replace(/\r\n?/g, "\n");
	const lines: string[] = [];
	let indent = 0;
	let buf = "";

	const flushDeclaration = () => {
		const trimmed = buf.trim();
		if (trimmed) {
			lines.push(
				INDENT_UNIT.repeat(indent) + normalizeCssDeclaration(trimmed),
			);
		}
		buf = "";
	};

	const flushRaw = () => {
		const trimmed = buf.trim();
		if (trimmed) {
			lines.push(INDENT_UNIT.repeat(indent) + trimmed);
		}
		buf = "";
	};

	let i = 0;
	while (i < src.length) {
		const ch = src[i];
		const next = src[i + 1];

		// Block comment /* ... */
		if (ch === "/" && next === "*") {
			const end = src.indexOf("*/", i + 2);
			const comment = end === -1 ? src.slice(i) : src.slice(i, end + 2);
			i = end === -1 ? src.length : end + 2;
			if (!buf.trim()) {
				lines.push(INDENT_UNIT.repeat(indent) + comment);
				buf = "";
			} else {
				buf = `${buf.trimEnd()} ${comment}`;
			}
			continue;
		}

		// Regex literal /pattern/flags
		if (ch === "/" && canStartRegexLiteral(buf, lines)) {
			const end = readRegexLiteral(src, i);
			if (end !== -1) {
				buf += src.slice(i, end);
				i = end;
				continue;
			}
		}

		// Line comment // ... (SCSS/Less)
		if (ch === "/" && next === "/") {
			const end = src.indexOf("\n", i + 2);
			const comment = end === -1 ? src.slice(i) : src.slice(i, end);
			i = end === -1 ? src.length : end + 1;
			if (!buf.trim()) {
				lines.push(INDENT_UNIT.repeat(indent) + comment.trimEnd());
				buf = "";
			} else {
				buf = `${buf.trimEnd()} ${comment.trimEnd()}`;
				flushRaw();
			}
			continue;
		}

		// String literal
		if (ch === '"' || ch === "'") {
			const quote = ch;
			let j = i + 1;
			while (j < src.length) {
				if (src[j] === "\\" && j + 1 < src.length) {
					j += 2;
					continue;
				}
				if (src[j] === quote) {
					j += 1;
					break;
				}
				j += 1;
			}
			buf += src.slice(i, j);
			i = j;
			continue;
		}

		// url(...)
		if (
			(ch === "u" || ch === "U") &&
			src.slice(i, i + 4).toLowerCase() === "url("
		) {
			let j = i + 4;
			let quote: string | null = null;
			let depth = 1;
			while (j < src.length && depth > 0) {
				const c = src[j];
				if (quote) {
					if (c === "\\" && j + 1 < src.length) {
						j += 2;
						continue;
					}
					if (c === quote) quote = null;
				} else if (c === '"' || c === "'") {
					quote = c;
				} else if (c === "(") {
					depth += 1;
				} else if (c === ")") {
					depth -= 1;
				}
				j += 1;
			}
			buf += src.slice(i, j);
			i = j;
			continue;
		}

		if (ch === "{") {
			const head = buf.trim();
			lines.push(INDENT_UNIT.repeat(indent) + (head ? `${head} {` : "{"));
			buf = "";
			indent += 1;
			i += 1;
			continue;
		}

		if (ch === "}") {
			flushDeclaration();
			indent = Math.max(0, indent - 1);
			lines.push(`${INDENT_UNIT.repeat(indent)}}`);
			i += 1;
			continue;
		}

		if (ch === ";") {
			buf = `${buf.trimEnd()};`;
			flushDeclaration();
			i += 1;
			continue;
		}

		if (/\s/.test(ch)) {
			if (buf.length > 0 && !buf.endsWith(" ") && !buf.endsWith("(")) {
				buf += " ";
			}
			i += 1;
			continue;
		}

		buf += ch;
		i += 1;
	}

	flushRaw();
	return lines.join("\n");
}

function readTemplateLiteral(src: string, start: number): number {
	let i = start + 1;
	while (i < src.length) {
		const ch = src[i];
		if (ch === "\\" && i + 1 < src.length) {
			i += 2;
			continue;
		}
		if (ch === "`") {
			return i + 1;
		}
		if (ch === "$" && src[i + 1] === "{") {
			i += 2;
			let depth = 1;
			while (i < src.length && depth > 0) {
				const c = src[i];
				if (c === '"' || c === "'") {
					const q = c;
					i += 1;
					while (i < src.length) {
						if (src[i] === "\\" && i + 1 < src.length) {
							i += 2;
							continue;
						}
						if (src[i] === q) {
							i += 1;
							break;
						}
						i += 1;
					}
					continue;
				}
				if (c === "`") {
					i = readTemplateLiteral(src, i);
					continue;
				}
				if (c === "{") depth += 1;
				else if (c === "}") depth -= 1;
				i += 1;
			}
			continue;
		}
		i += 1;
	}
	return src.length;
}

const JS_REGEX_PRECEDING_KEYWORDS = new Set([
	"return",
	"case",
	"throw",
	"in",
	"of",
	"typeof",
	"void",
	"delete",
	"new",
	"yield",
	"await",
	"else",
	"do",
]);

function canStartRegexLiteral(buf: string, lines: string[]): boolean {
	let prev = buf.trimEnd();
	if (!prev) {
		for (let k = lines.length - 1; k >= 0; k--) {
			const trimmed = lines[k].trimEnd();
			if (trimmed) {
				prev = trimmed;
				break;
			}
		}
	}
	if (!prev) return true;
	const lastCh = prev[prev.length - 1];
	if (/[([,{};:?=!&|^~+\-*%<>]/.test(lastCh)) {
		return true;
	}
	const wordMatch = /(?:^|[^A-Za-z0-9_$])([A-Za-z_$][\w$]*)$/.exec(prev);
	if (wordMatch) {
		return JS_REGEX_PRECEDING_KEYWORDS.has(wordMatch[1]);
	}
	return false;
}

function readRegexLiteral(src: string, start: number): number {
	let i = start + 1;
	let inCharClass = false;
	while (i < src.length) {
		const ch = src[i];
		if (ch === "\\" && i + 1 < src.length) {
			if (src[i + 1] === "\n") return -1;
			i += 2;
			continue;
		}
		if (ch === "\n") return -1;
		if (ch === "[") {
			inCharClass = true;
		} else if (ch === "]") {
			inCharClass = false;
		} else if (ch === "/" && !inCharClass) {
			let j = i + 1;
			while (j < src.length && /[a-zA-Z]/.test(src[j])) {
				j += 1;
			}
			return j;
		}
		i += 1;
	}
	return -1;
}

export function formatJs(content: string): string {
	const src = content.replace(/\r\n?/g, "\n");
	const lines: string[] = [];
	let indent = 0;
	let parenDepth = 0;
	let buf = "";

	const flush = () => {
		const trimmed = buf.trim();
		if (trimmed) {
			lines.push(INDENT_UNIT.repeat(indent) + trimmed);
		}
		buf = "";
	};

	let i = 0;
	while (i < src.length) {
		const ch = src[i];
		const next = src[i + 1];

		// Line comment // ...
		if (ch === "/" && next === "/") {
			const end = src.indexOf("\n", i + 2);
			const comment = end === -1 ? src.slice(i) : src.slice(i, end);
			i = end === -1 ? src.length : end + 1;
			if (!buf.trim()) {
				lines.push(INDENT_UNIT.repeat(indent) + comment.trimEnd());
				buf = "";
			} else {
				buf = `${buf.trimEnd()} ${comment.trimEnd()}`;
				flush();
			}
			continue;
		}

		// Block comment /* ... */
		if (ch === "/" && next === "*") {
			const end = src.indexOf("*/", i + 2);
			const comment = end === -1 ? src.slice(i) : src.slice(i, end + 2);
			i = end === -1 ? src.length : end + 2;
			if (!buf.trim()) {
				lines.push(INDENT_UNIT.repeat(indent) + comment);
				buf = "";
			} else {
				buf = `${buf.trimEnd()} ${comment}`;
			}
			continue;
		}

		// Regex literal /pattern/flags
		if (ch === "/" && canStartRegexLiteral(buf, lines)) {
			const end = readRegexLiteral(src, i);
			if (end !== -1) {
				buf += src.slice(i, end);
				i = end;
				continue;
			}
		}

		// String literals
		if (ch === '"' || ch === "'") {
			const quote = ch;
			let j = i + 1;
			while (j < src.length) {
				if (src[j] === "\\" && j + 1 < src.length) {
					j += 2;
					continue;
				}
				if (src[j] === quote) {
					j += 1;
					break;
				}
				j += 1;
			}
			buf += src.slice(i, j);
			i = j;
			continue;
		}

		// Template literal
		if (ch === "`") {
			const end = readTemplateLiteral(src, i);
			buf += src.slice(i, end);
			i = end;
			continue;
		}

		if (ch === "(") {
			parenDepth += 1;
			buf += ch;
			i += 1;
			continue;
		}

		if (ch === ")") {
			parenDepth = Math.max(0, parenDepth - 1);
			buf += ch;
			i += 1;
			continue;
		}

		if (ch === "{" && parenDepth === 0) {
			const head = buf.trim();
			lines.push(INDENT_UNIT.repeat(indent) + (head ? `${head} {` : "{"));
			buf = "";
			indent += 1;
			i += 1;
			continue;
		}

		if (ch === "}" && parenDepth === 0) {
			flush();
			indent = Math.max(0, indent - 1);
			let j = i + 1;
			while (j < src.length && (src[j] === " " || src[j] === "\t")) j += 1;
			if (src[j] === ";") {
				lines.push(`${INDENT_UNIT.repeat(indent)}};`);
				i = j + 1;
			} else {
				lines.push(`${INDENT_UNIT.repeat(indent)}}`);
				i += 1;
			}
			continue;
		}

		if (ch === ";" && parenDepth === 0) {
			buf = `${buf.trimEnd()};`;
			flush();
			i += 1;
			continue;
		}

		if (ch === "\n") {
			if (parenDepth === 0) {
				flush();
			} else if (buf.length > 0 && !buf.endsWith(" ")) {
				buf += " ";
			}
			i += 1;
			continue;
		}

		if (ch === " " || ch === "\t") {
			if (buf.length > 0 && !buf.endsWith(" ")) {
				buf += " ";
			}
			i += 1;
			continue;
		}

		buf += ch;
		i += 1;
	}

	flush();
	return lines.join("\n");
}

type HtmlToken =
	| { type: "doctype"; raw: string }
	| { type: "comment"; raw: string }
	| {
			type: "rawBlock";
			tagName: string;
			openTag: string;
			inner: string;
			closeTag: string;
	  }
	| { type: "openTag"; tagName: string; raw: string; selfClosing: boolean }
	| { type: "closeTag"; tagName: string; raw: string }
	| { type: "text"; raw: string };

function findTagEnd(src: string, start: number): number {
	let i = start + 1;
	let quote: string | null = null;
	while (i < src.length) {
		const ch = src[i];
		if (quote) {
			if (ch === quote) quote = null;
		} else if (ch === '"' || ch === "'") {
			quote = ch;
		} else if (ch === ">") {
			return i;
		}
		i += 1;
	}
	return -1;
}

function tokenizeHtml(src: string): HtmlToken[] {
	const tokens: HtmlToken[] = [];
	let i = 0;

	const pushText = (raw: string) => {
		if (!raw) return;
		const prev = tokens[tokens.length - 1];
		if (prev && prev.type === "text") {
			prev.raw += raw;
		} else {
			tokens.push({ type: "text", raw });
		}
	};

	while (i < src.length) {
		const lt = src.indexOf("<", i);
		if (lt === -1) {
			pushText(src.slice(i));
			break;
		}
		if (lt > i) {
			pushText(src.slice(i, lt));
		}

		// Only treat '<' as a potential tag/comment/doctype if followed by [a-zA-Z/!]
		const nextCh = src[lt + 1];
		if (!nextCh || !/[a-zA-Z/!]/.test(nextCh)) {
			pushText("<");
			i = lt + 1;
			continue;
		}

		// Comment <!-- ... -->
		if (src.startsWith("<!--", lt)) {
			const end = src.indexOf("-->", lt + 4);
			const closeIdx = end === -1 ? src.length : end + 3;
			tokens.push({ type: "comment", raw: src.slice(lt, closeIdx) });
			i = closeIdx;
			continue;
		}

		// Doctype <!DOCTYPE ...>
		if (src.slice(lt, lt + 9).toLowerCase() === "<!doctype") {
			const gt = findTagEnd(src, lt);
			const closeIdx = gt === -1 ? src.length : gt + 1;
			tokens.push({ type: "doctype", raw: src.slice(lt, closeIdx) });
			i = closeIdx;
			continue;
		}

		const gt = findTagEnd(src, lt);
		if (gt === -1) {
			pushText(src.slice(lt));
			break;
		}

		const rawTag = src.slice(lt, gt + 1);

		// Closing tag </tag>
		const closeMatch = /^<\/\s*([a-zA-Z][\w:-]*)\s*>$/.exec(rawTag);
		if (closeMatch) {
			tokens.push({
				type: "closeTag",
				tagName: closeMatch[1].toLowerCase(),
				raw: rawTag,
			});
			i = gt + 1;
			continue;
		}

		// Opening tag <tag ...>
		const openMatch = /^<([a-zA-Z][\w:-]*)/.exec(rawTag);
		if (openMatch) {
			const tagName = openMatch[1].toLowerCase();
			const selfClosing = /\/\s*>$/.test(rawTag);

			if (
				!selfClosing &&
				(HTML_RAW_PRESERVE_TAGS.has(tagName) || HTML_EMBED_TAGS.has(tagName))
			) {
				const closeRe = new RegExp(`<\\/\\s*${tagName}\\s*>`, "i");
				const rest = src.slice(gt + 1);
				const m = closeRe.exec(rest);
				if (m) {
					const inner = rest.slice(0, m.index);
					const closeTag = m[0];
					tokens.push({
						type: "rawBlock",
						tagName,
						openTag: rawTag,
						inner,
						closeTag,
					});
					i = gt + 1 + m.index + closeTag.length;
					continue;
				}
			}

			tokens.push({
				type: "openTag",
				tagName,
				raw: rawTag,
				selfClosing,
			});
			i = gt + 1;
			continue;
		}

		// Fallback literal '<'
		pushText(rawTag);
		i = gt + 1;
	}

	return tokens;
}

function isInlineJsScriptTag(openTag: string): boolean {
	if (/\bsrc\s*=/i.test(openTag)) return false;
	const typeMatch = /\btype\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i.exec(
		openTag,
	);
	if (!typeMatch) return true;
	const typeVal = (
		typeMatch[1] ??
		typeMatch[2] ??
		typeMatch[3] ??
		""
	)
		.trim()
		.toLowerCase();
	if (!typeVal) return true;
	return (
		typeVal === "module" ||
		typeVal === "text/javascript" ||
		typeVal === "application/javascript" ||
		typeVal === "application/ecmascript" ||
		typeVal === "text/ecmascript"
	);
}

function tryConsumeInlineElement(
	tokens: HtmlToken[],
	startIndex: number,
): { rendered: string; nextIndex: number } | null {
	const open = tokens[startIndex];
	if (open.type !== "openTag") return null;

	const targetTag = open.tagName;
	let depth = 0;
	let inner = "";

	for (let j = startIndex + 1; j < tokens.length; j++) {
		const tok = tokens[j];
		if (tok.type === "closeTag") {
			if (depth === 0 && tok.tagName === targetTag) {
				const collapsed = inner.replace(/\s+/g, " ").trim();
				return {
					rendered: `${open.raw}${collapsed}${tok.raw}`,
					nextIndex: j + 1,
				};
			}
			if (depth > 0 && HTML_INLINE_TAGS.has(tok.tagName)) {
				depth -= 1;
				inner += tok.raw;
				continue;
			}
			return null;
		}
		if (tok.type === "text") {
			if (tok.raw.includes("\n")) return null;
			inner += tok.raw;
			continue;
		}
		if (
			tok.type === "openTag" &&
			HTML_INLINE_TAGS.has(tok.tagName) &&
			!tok.selfClosing
		) {
			depth += 1;
			inner += tok.raw;
			continue;
		}
		return null;
	}
	return null;
}

export function formatHtml(content: string): string {
	const src = content.replace(/\r\n?/g, "\n");
	const tokens = tokenizeHtml(src);
	const lines: string[] = [];
	let indent = 0;

	let i = 0;
	while (i < tokens.length) {
		const tok = tokens[i];

		if (tok.type === "doctype" || tok.type === "comment") {
			lines.push(INDENT_UNIT.repeat(indent) + tok.raw.trim());
			i += 1;
			continue;
		}

		if (tok.type === "rawBlock") {
			if (HTML_RAW_PRESERVE_TAGS.has(tok.tagName)) {
				lines.push(
					`${INDENT_UNIT.repeat(indent)}${tok.openTag}${tok.inner}${tok.closeTag}`,
				);
			} else if (tok.tagName === "style") {
				const trimmed = tok.inner.trim();
				if (!trimmed) {
					lines.push(
						`${INDENT_UNIT.repeat(indent)}${tok.openTag}${tok.closeTag}`,
					);
				} else {
					const formattedCss = formatCss(trimmed);
					lines.push(`${INDENT_UNIT.repeat(indent)}${tok.openTag}`);
					for (const line of formattedCss.split("\n")) {
						lines.push(
							line.trim()
								? `${INDENT_UNIT.repeat(indent + 1)}${line}`
								: "",
						);
					}
					lines.push(`${INDENT_UNIT.repeat(indent)}${tok.closeTag}`);
				}
			} else if (tok.tagName === "script") {
				const trimmed = tok.inner.trim();
				if (!trimmed) {
					lines.push(
						`${INDENT_UNIT.repeat(indent)}${tok.openTag}${tok.closeTag}`,
					);
				} else if (isInlineJsScriptTag(tok.openTag)) {
					const formattedJs = formatJs(trimmed);
					lines.push(`${INDENT_UNIT.repeat(indent)}${tok.openTag}`);
					for (const line of formattedJs.split("\n")) {
						lines.push(
							line.trim()
								? `${INDENT_UNIT.repeat(indent + 1)}${line}`
								: "",
						);
					}
					lines.push(`${INDENT_UNIT.repeat(indent)}${tok.closeTag}`);
				} else {
					lines.push(
						`${INDENT_UNIT.repeat(indent)}${tok.openTag}${tok.inner}${tok.closeTag}`,
					);
				}
			}
			i += 1;
			continue;
		}

		if (tok.type === "openTag") {
			if (tok.selfClosing || HTML_VOID_TAGS.has(tok.tagName)) {
				lines.push(INDENT_UNIT.repeat(indent) + tok.raw);
				i += 1;
				continue;
			}

			const inline = tryConsumeInlineElement(tokens, i);
			if (inline) {
				lines.push(INDENT_UNIT.repeat(indent) + inline.rendered);
				i = inline.nextIndex;
				continue;
			}

			lines.push(INDENT_UNIT.repeat(indent) + tok.raw);
			indent += 1;
			i += 1;
			continue;
		}

		if (tok.type === "closeTag") {
			indent = Math.max(0, indent - 1);
			lines.push(INDENT_UNIT.repeat(indent) + tok.raw);
			i += 1;
			continue;
		}

		// Text node
		const trimmed = tok.raw.trim();
		if (trimmed) {
			lines.push(INDENT_UNIT.repeat(indent) + trimmed);
		}
		i += 1;
	}

	return lines.join("\n");
}

export function formatCode(
	content: string,
	filePath: string,
): FormatCodeResult {
	const language = detectFormatLanguage(filePath);
	if (language === "plaintext") {
		return { formatted: content, changed: false, language };
	}
	if (language === "json") {
		return formatJson(content);
	}
	try {
		const formatted =
			language === "html"
				? formatHtml(content)
				: language === "css"
					? formatCss(content)
					: formatJs(content);
		return {
			formatted,
			changed: formatted !== content,
			language,
		};
	} catch (err) {
		return {
			formatted: content,
			changed: false,
			language,
			error: err instanceof Error ? err.message : String(err),
		};
	}
}
