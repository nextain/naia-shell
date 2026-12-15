/**
 * Lesson preview isolation policy.
 *
 * The shell keeps its own strict `WEB_CSP` (no `unsafe-inline`), which a
 * `srcdoc` frame inherits — so lesson inline scripts cannot run in the
 * production web build. Instead the preview panel renders each document as
 * an opaque-origin `blob:` URL or service-worker subframe inside
 * `sandbox="allow-scripts allow-forms allow-popups"` (no `allow-same-origin`
 * on the lesson frame, so the lesson cannot touch the parent frame) and
 * injects this document-local policy, which allows inline lesson JS/CSS plus
 * read-only `https:` assets (CDN, map tiles, fonts) while keeping active
 * channels (`frame`/`object`/`base-uri`/`form-action`) blocked. Plain `http:`
 * stays blocked; `frame-src`/`object-src`/`base-uri`/`form-action` stay
 * `'none'`. Must stay byte-identical to `AX_PREVIEW_CSP` in `public/sw.js`.
 */
export const PREVIEW_CSP =
	"default-src 'none'; script-src 'unsafe-inline' https:; style-src 'unsafe-inline' https:; " +
	"img-src https: data: blob:; media-src https: data: blob:; font-src https: data:; " +
	"connect-src https:; frame-src 'none'; child-src 'none'; " +
	"object-src 'none'; base-uri 'none'; form-action 'none'";

const CSP_META = `<meta http-equiv="Content-Security-Policy" content="${PREVIEW_CSP}">`;
export const PREVIEW_STORAGE_SHIM_ATTR = "data-naia-preview-storage-shim";
export const PREVIEW_STORAGE_SHIM_JS =
	"(function(){" +
	"function c(){" +
	"var m=new Map();" +
	"return{" +
	"get length(){return m.size;}," +
	"key:function(i){var k=Array.from(m.keys());return i>=0&&i<k.length?k[i]:null;}," +
	"getItem:function(k){var s=String(k);return m.has(s)?m.get(s):null;}," +
	"setItem:function(k,v){m.set(String(k),String(v));}," +
	"removeItem:function(k){m.delete(String(k));}," +
	"clear:function(){m.clear();}" +
	"};" +
	"}" +
	'["localStorage","sessionStorage"].forEach(function(n){' +
	"var d=false;" +
	"try{" +
	"var s=window[n];" +
	'if(!s||typeof s.getItem!=="function")d=true;' +
	'else s.getItem("__naia_storage_probe__");' +
	"}catch(_e){d=true;}" +
	"if(d){" +
	"try{Object.defineProperty(window,n,{value:c(),configurable:true});}catch(_e){}" +
	"}" +
	"});" +
	"})();";
const STORAGE_SHIM_SCRIPT = `<script ${PREVIEW_STORAGE_SHIM_ATTR}>${PREVIEW_STORAGE_SHIM_JS}</script>`;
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

function injectHeadElementWithDom(
	html: string,
	createNode: (doc: Document) => HTMLElement,
): string {
	const doc = new DOMParser().parseFromString(html, "text/html");
	let head = doc.head;
	if (!head) {
		head = doc.createElement("head");
		doc.documentElement.insertBefore(head, doc.documentElement.firstChild);
	}
	head.insertBefore(createNode(doc), head.firstChild);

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

function injectHeadSnippetWithoutDom(html: string, snippet: string): string {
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
			return `${html.slice(0, tagEnd)}${snippet}${html.slice(tagEnd)}`;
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
		return `${html.slice(0, htmlTagEnd)}<head>${snippet}</head>${html.slice(htmlTagEnd)}`;
	}
	return `${html.slice(0, doctypeEnd)}<head>${snippet}</head>${html.slice(doctypeEnd)}`;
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
		return injectHeadElementWithDom(html, (doc) => {
			const meta = doc.createElement("meta");
			meta.setAttribute("http-equiv", "Content-Security-Policy");
			meta.setAttribute("content", PREVIEW_CSP);
			return meta;
		});
	}
	return injectHeadSnippetWithoutDom(html, CSP_META);
}

/**
 * Inject a safe in-memory `localStorage`/`sessionStorage` shim into `<head>`
 * for opaque-origin `sandbox="allow-scripts"` preview iframes. Only activates
 * when accessing the native storage throws (e.g. `SecurityError`); working
 * non-sandboxed storage is left untouched.
 */
export function injectPreviewStorageShim(html: string): string {
	if (html.includes(PREVIEW_STORAGE_SHIM_ATTR)) return html;
	if (typeof DOMParser !== "undefined") {
		return injectHeadElementWithDom(html, (doc) => {
			const script = doc.createElement("script");
			script.setAttribute(PREVIEW_STORAGE_SHIM_ATTR, "");
			script.textContent = PREVIEW_STORAGE_SHIM_JS;
			return script;
		});
	}
	return injectHeadSnippetWithoutDom(html, STORAGE_SHIM_SCRIPT);
}

/**
 * Prepare lesson preview HTML with both the isolating CSP meta (first in
 * `<head>`) and the safe in-memory storage shim (immediately after CSP, before
 * any author `<script>`).
 */
export function preparePreviewHtml(html: string): string {
	return injectPreviewCsp(injectPreviewStorageShim(html));
}
