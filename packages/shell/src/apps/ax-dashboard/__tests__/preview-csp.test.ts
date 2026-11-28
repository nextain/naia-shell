// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { PREVIEW_CSP, injectPreviewCsp } from "../preview-csp";

describe("preview-csp (lesson preview isolation)", () => {
	it("allows inline lesson scripts but blocks every network channel", () => {
		expect(PREVIEW_CSP).toContain("script-src 'unsafe-inline'");
		expect(PREVIEW_CSP).not.toContain("http");
		for (const directive of [
			"connect-src 'none'",
			"frame-src 'none'",
			"object-src 'none'",
		]) {
			expect(PREVIEW_CSP).toContain(directive);
		}
	});

	it("injects the preview policy meta into a full HTML document", () => {
		const out = injectPreviewCsp(
			"<!doctype html><html><head><title>t</title></head><body><script>window.__ran=1</script></body></html>",
		);
		expect(out).toContain('http-equiv="Content-Security-Policy"');
		expect(out).toContain(PREVIEW_CSP);
		const headIndex = out.toLowerCase().indexOf("<head>");
		const metaIndex = out.indexOf("Content-Security-Policy");
		expect(metaIndex).toBeGreaterThan(headIndex);
	});

	it("prepends the policy when the document has no head element", () => {
		const out = injectPreviewCsp("<h1>hello</h1>");
		expect(out.indexOf("Content-Security-Policy")).toBeLessThan(
			out.indexOf("<h1>"),
		);
		expect(out).toContain("<h1>hello</h1>");
	});
});
