// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import { PREVIEW_CSP, injectPreviewCsp } from "../preview-csp";

function parseHtml(html: string): Document {
	return new DOMParser().parseFromString(html, "text/html");
}

function getHeadCspMetas(doc: Document): HTMLMetaElement[] {
	return Array.from(
		doc.head.querySelectorAll('meta[http-equiv="Content-Security-Policy"]'),
	);
}

describe("preview-csp (lesson preview isolation)", () => {
	it("allows read-only https: assets while keeping dangerous channels blocked", () => {
		expect(PREVIEW_CSP).toContain("script-src 'unsafe-inline' https:");
		expect(PREVIEW_CSP).toContain("style-src 'unsafe-inline' https:");
		expect(PREVIEW_CSP).toContain("img-src https: data: blob:");
		expect(PREVIEW_CSP).toContain("media-src https: data: blob:");
		expect(PREVIEW_CSP).toContain("font-src https: data:");
		expect(PREVIEW_CSP).toContain("connect-src https:");
		expect(PREVIEW_CSP).not.toContain("http:");
		expect(PREVIEW_CSP).not.toContain("allow-same-origin");
		for (const directive of [
			"frame-src 'none'",
			"child-src 'none'",
			"object-src 'none'",
			"base-uri 'none'",
			"form-action 'none'",
		]) {
			expect(PREVIEW_CSP).toContain(directive);
		}
	});

	it("injects the preview policy meta into a full HTML document", () => {
		const out = injectPreviewCsp(
			'<!doctype html><html lang="ko"><head><title>t</title></head><body><script>window.__ran=1</script><p>ok</p></body></html>',
		);
		expect(out).toContain('http-equiv="Content-Security-Policy"');
		expect(out).toContain(PREVIEW_CSP);
		const headIndex = out.toLowerCase().indexOf("<head>");
		const metaIndex = out.indexOf("Content-Security-Policy");
		expect(metaIndex).toBeGreaterThan(headIndex);

		const doc = parseHtml(out);
		expect(doc.doctype?.name).toBe("html");
		expect(doc.documentElement.getAttribute("lang")).toBe("ko");
		const metas = getHeadCspMetas(doc);
		expect(metas).toHaveLength(1);
		expect(metas[0]?.getAttribute("content")).toBe(PREVIEW_CSP);
		expect(doc.head.firstElementChild).toBe(metas[0]);
		expect(doc.title).toBe("t");
		expect(doc.body.querySelector("script")?.textContent).toBe("window.__ran=1");
		expect(doc.body.querySelector("p")?.textContent).toBe("ok");
	});

	it("prepends the policy when the document has no head element", () => {
		const out = injectPreviewCsp("<h1>hello</h1><p>lesson</p>");
		expect(out.indexOf("Content-Security-Policy")).toBeLessThan(
			out.indexOf("<h1>"),
		);
		expect(out).toContain("<h1>hello</h1>");

		const doc = parseHtml(out);
		const metas = getHeadCspMetas(doc);
		expect(metas).toHaveLength(1);
		expect(metas[0]?.getAttribute("content")).toBe(PREVIEW_CSP);
		expect(
			doc.body.querySelector('meta[http-equiv="Content-Security-Policy"]'),
		).toBeNull();
		expect(doc.body.querySelector("h1")?.textContent).toBe("hello");
		expect(doc.body.querySelector("p")?.textContent).toBe("lesson");
	});

	it("does not mistake a body header element for the head element", () => {
		const out = injectPreviewCsp(
			"<html><body><header><h1>t</h1></header><p>x</p></body></html>",
		);
		expect(out).toContain("<head>");
		const headIndex = out.toLowerCase().indexOf("<head>");
		const headerIndex = out.toLowerCase().indexOf("<header>");
		const metaIndex = out.indexOf("Content-Security-Policy");
		expect(metaIndex).toBeGreaterThan(headIndex);
		expect(metaIndex).toBeLessThan(headerIndex);

		const doc = parseHtml(out);
		const metas = getHeadCspMetas(doc);
		expect(metas).toHaveLength(1);
		expect(metas[0]?.getAttribute("content")).toBe(PREVIEW_CSP);
		expect(doc.body.querySelector("header h1")?.textContent).toBe("t");
		expect(doc.body.querySelector("p")?.textContent).toBe("x");
	});

	it("injects after a head tag with attributes", () => {
		const out = injectPreviewCsp(
			'<html><head profile="x"><title>t</title></head><body></body></html>',
		);
		const headIndex = out.toLowerCase().indexOf("<head");
		const metaIndex = out.indexOf("Content-Security-Policy");
		expect(metaIndex).toBeGreaterThan(headIndex);
		expect(out).toContain("<title>t</title>");

		const doc = parseHtml(out);
		const metas = getHeadCspMetas(doc);
		expect(metas).toHaveLength(1);
		expect(metas[0]?.getAttribute("content")).toBe(PREVIEW_CSP);
		expect(doc.head.getAttribute("profile")).toBe("x");
		expect(doc.title).toBe("t");
	});

	it("places the policy in the parsed head when head/html attributes contain quoted '>'", () => {
		const doubleQuoted =
			'<!doctype html><html><head data-caption="a > b"><title>quoted</title></head><body><p>kept</p></body></html>';
		const doc1 = parseHtml(injectPreviewCsp(doubleQuoted));
		expect(getHeadCspMetas(doc1)[0]?.getAttribute("content")).toBe(PREVIEW_CSP);
		expect(doc1.head.getAttribute("data-caption")).toBe("a > b");
		expect(doc1.title).toBe("quoted");
		expect(doc1.body.querySelector("p")?.textContent).toBe("kept");

		const singleQuoted =
			"<!doctype html><html data-note='x > y'><head data-expr='1 > 0'><title>single</title></head><body><main>ok</main></body></html>";
		const doc2 = parseHtml(injectPreviewCsp(singleQuoted));
		expect(getHeadCspMetas(doc2)[0]?.getAttribute("content")).toBe(PREVIEW_CSP);
		expect(doc2.documentElement.getAttribute("data-note")).toBe("x > y");
		expect(doc2.head.getAttribute("data-expr")).toBe("1 > 0");
		expect(doc2.title).toBe("single");
		expect(doc2.body.querySelector("main")?.textContent).toBe("ok");

		const htmlOnlyQuoted =
			'<!doctype html><html data-note="a > b"><body><h1>no head</h1></body></html>';
		const doc3 = parseHtml(injectPreviewCsp(htmlOnlyQuoted));
		expect(getHeadCspMetas(doc3)[0]?.getAttribute("content")).toBe(PREVIEW_CSP);
		expect(doc3.documentElement.getAttribute("data-note")).toBe("a > b");
		expect(doc3.body.querySelector("h1")?.textContent).toBe("no head");
	});

	it("ignores head and html tags inside HTML comments", () => {
		const commentedHead =
			"<!-- <head><title>fake</title></head> --><!doctype html><html><head><title>real</title></head><body><p>body text</p></body></html>";
		const out1 = injectPreviewCsp(commentedHead);
		const doc1 = parseHtml(out1);
		expect(getHeadCspMetas(doc1)[0]?.getAttribute("content")).toBe(PREVIEW_CSP);
		expect(doc1.title).toBe("real");
		expect(doc1.body.querySelector("p")?.textContent).toBe("body text");

		const commentedInHtml =
			"<html><!-- <head> --><body><p>only body</p></body></html>";
		const doc2 = parseHtml(injectPreviewCsp(commentedInHtml));
		expect(getHeadCspMetas(doc2)[0]?.getAttribute("content")).toBe(PREVIEW_CSP);
		expect(doc2.body.querySelector("p")?.textContent).toBe("only body");

		const commentedFragment = "<!-- <html> --><div>fragment</div>";
		const doc3 = parseHtml(injectPreviewCsp(commentedFragment));
		expect(getHeadCspMetas(doc3)[0]?.getAttribute("content")).toBe(PREVIEW_CSP);
		expect(doc3.body.querySelector("div")?.textContent).toBe("fragment");
	});

	it("ignores head and html tags inside inline script string literals", () => {
		const withScript =
			'<script>const tpl = "<html><head><title>x</title></head></html>";</script><section><h1>lesson</h1></section>';
		const doc = parseHtml(injectPreviewCsp(withScript));
		const metas = getHeadCspMetas(doc);
		expect(metas).toHaveLength(1);
		expect(metas[0]?.getAttribute("content")).toBe(PREVIEW_CSP);
		expect(doc.querySelector("script")?.textContent).toBe(
			'const tpl = "<html><head><title>x</title></head></html>";',
		);
		expect(doc.body.querySelector("section h1")?.textContent).toBe("lesson");
	});

	it("preserves an existing author CSP meta so policies intersect", () => {
		const existing =
			'<!doctype html><html><head><meta http-equiv="Content-Security-Policy" content="img-src \'none\'"><title>t</title></head><body><p>p</p></body></html>';
		const doc = parseHtml(injectPreviewCsp(existing));
		const metas = getHeadCspMetas(doc);
		expect(metas).toHaveLength(2);
		expect(metas[0]?.getAttribute("content")).toBe(PREVIEW_CSP);
		expect(metas[1]?.getAttribute("content")).toBe("img-src 'none'");
	});

	it("keeps head placement safe even when DOMParser is unavailable", () => {
		const RealDOMParser = globalThis.DOMParser;
		vi.stubGlobal("DOMParser", undefined);
		try {
			const cases = [
				'<!doctype html><html><head data-caption="a > b"><title>q</title></head><body><p>ok</p></body></html>',
				"<!-- <head> --><!doctype html><html><head><title>c</title></head><body><p>ok</p></body></html>",
				'<script>const s = "<head>";</script><p>ok</p>',
				"<h1>headless</h1>",
			];
			for (const html of cases) {
				const out = injectPreviewCsp(html);
				const doc = new RealDOMParser().parseFromString(out, "text/html");
				expect(getHeadCspMetas(doc)[0]?.getAttribute("content")).toBe(
					PREVIEW_CSP,
				);
			}
		} finally {
			vi.unstubAllGlobals();
		}
	});
});
