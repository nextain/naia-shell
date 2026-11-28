/**
 * Lesson preview isolation policy.
 *
 * The shell keeps its own strict `WEB_CSP` (no `unsafe-inline`), which a
 * `srcdoc` frame inherits — so lesson inline scripts (e.g. the class price
 * filter) cannot run in the production web build. Instead the preview panel
 * renders each document as an opaque-origin `blob:` URL inside
 * `sandbox="allow-scripts"` (no `allow-same-origin`, so the lesson cannot
 * touch the parent frame) and injects this document-local policy, which
 * allows only inline lesson JS/CSS while cutting every network channel.
 */
export const PREVIEW_CSP =
	"default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; " +
	"img-src data: blob:; media-src data: blob:; font-src data:; " +
	"connect-src 'none'; frame-src 'none'; child-src 'none'; " +
	"object-src 'none'; base-uri 'none'; form-action 'none'";

const CSP_META = `<meta http-equiv="Content-Security-Policy" content="${PREVIEW_CSP}">`;
const RAWTEXT_TAGS = new Set([
	"script",
	"style",
	"textarea",
	"title",
	"xmp",
	"noscript",
	"iframe",
]);

function serializeDoctype(doctype: DocumentType): string {
	let out = `<!DOCTYPE ${doctype.name}`;
	if (doctype.publicId) {
		out += ` PUBLIC "${doctype.publicId}"`;
		if (doctype.systemId) out += ` "${doctype.systemId}"`;
	} else if (doctype.systemId) {
		out += ` SYSTEM "${doctype.systemId}"`;
	}
	return `${out}>`;
}

function injectPreviewCspWithDom(html: string): string {
	const doc = new DOMParser().parseFromString(html, "text/html");
	let head = doc.head;
	if (!head) {
		head = doc.createElement("head");
		doc.documentElement.insertBefore(head, doc.documentElement.firstChild);
	}
	const meta = doc.createElement("meta");
	meta.setAttribute("http-equiv", "Content-Security-Policy");
	meta.setAttribute("content", PREVIEW_CSP);
	head.insertBefore(meta, head.firstChild);

	const parts: string[] = [];
	for (const node of Array.from(doc.childNodes)) {
		if (node.nodeType === 10) {
			parts.push(serializeDoctype(node as DocumentType));
		} else if (node.nodeType === 8) {
			parts.push(`<!--${node.nodeValue ?? ""}-->`);
		} else if (node.nodeType === 1) {
			parts.push((node as Element).outerHTML);
		}
	}
	return parts.join("");
}

function findTagEnd(html: string, start: number): number {
	let quote: string | null = null;
	for (let i = start; i < html.length; i += 1) {
		const ch = html[i];
		if (quote) {
			if (ch === quote) quote = null;
			continue;
		}
		if (ch === '"' || ch === "'") {
			quote = ch;
		} else if (ch === ">") {
			return i + 1;
		}
	}
	return -1;
}

function findCommentEnd(html: string, start: number): number {
	const close = html.indexOf("-->", start);
	const altClose = html.indexOf("--!>", start);
	if (close === -1 && altClose === -1) return html.length;
	if (close !== -1 && (altClose === -1 || close < altClose)) return close + 3;
	return altClose + 4;
}

function findRawTextClose(html: string, start: number, tagName: string): number {
	const re = new RegExp(`</${tagName}(?=[\\s/>])`, "gi");
	re.lastIndex = start;
	const match = re.exec(html);
	if (!match) return html.length;
	const end = html.indexOf(">", match.index + match[0].length);
	return end === -1 ? html.length : end + 1;
}

function injectPreviewCspWithoutDom(html: string): string {
	let htmlTagEnd = -1;
	let doctypeEnd = 0;
	let i = 0;

	while (i < html.length) {
		const lt = html.indexOf("<", i);
		if (lt === -1) break;

		if (html.startsWith("<!--", lt)) {
			i = findCommentEnd(html, lt + 4);
			continue;
		}
		if (html[lt + 1] === "!" || html[lt + 1] === "?") {
			const end = html.indexOf(">", lt + 2);
			if (end === -1) break;
			if (html.slice(lt, lt + 9).toLowerCase() === "<!doctype") {
				doctypeEnd = end + 1;
			}
			i = end + 1;
			continue;
		}
		if (html[lt + 1] === "/") {
			const end = html.indexOf(">", lt + 2);
			if (end === -1) break;
			i = end + 1;
			continue;
		}

		const nameMatch = /^<([A-Za-z][A-Za-z0-9:-]*)(?=[\s/>]|$)/.exec(
			html.slice(lt),
		);
		if (!nameMatch) {
			i = lt + 1;
			continue;
		}
		const tagName = nameMatch[1].toLowerCase();
		const tagEnd = findTagEnd(html, lt + 1 + tagName.length);
		if (tagEnd === -1) break;

		if (tagName === "head") {
			return `${html.slice(0, tagEnd)}${CSP_META}${html.slice(tagEnd)}`;
		}
		if (tagName === "html" && htmlTagEnd === -1) {
			htmlTagEnd = tagEnd;
		} else if (tagName === "body") {
			break;
		}

		if (RAWTEXT_TAGS.has(tagName)) {
			i = findRawTextClose(html, tagEnd, tagName);
		} else {
			i = tagEnd;
		}
	}

	if (htmlTagEnd !== -1) {
		return `${html.slice(0, htmlTagEnd)}<head>${CSP_META}</head>${html.slice(htmlTagEnd)}`;
	}
	return `${html.slice(0, doctypeEnd)}<head>${CSP_META}</head>${html.slice(doctypeEnd)}`;
}

/**
 * Return `html` with the preview isolation policy injected into the document's
 * real `<head>`. A document that already carries its own policy keeps it
 * (policies intersect, so the stricter of the two always wins for network
 * access). Parsing via `DOMParser` (with a quote/comment/rawtext-aware scanner
 * fallback when `DOMParser` is absent) ensures comments, quoted `>` attribute
 * values, script strings, and headless fragments cannot misplace the policy.
 */
export function injectPreviewCsp(html: string): string {
	if (typeof DOMParser !== "undefined") {
		return injectPreviewCspWithDom(html);
	}
	return injectPreviewCspWithoutDom(html);
}
