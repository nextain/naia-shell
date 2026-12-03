import { describe, expect, it } from "vitest";
import {
	detectFormatLanguage,
	formatCode,
	isFormattableFile,
} from "../code-formatter";

describe("vibe code-formatter", () => {
	it("detects formattable languages accurately", () => {
		expect(detectFormatLanguage("work/vibe/index.html")).toBe("html");
		expect(detectFormatLanguage("page.HTM")).toBe("html");
		expect(detectFormatLanguage("styles.css")).toBe("css");
		expect(detectFormatLanguage("theme.scss")).toBe("css");
		expect(detectFormatLanguage("app.js")).toBe("javascript");
		expect(detectFormatLanguage("app.tsx")).toBe("javascript");
		expect(detectFormatLanguage("data.json")).toBe("json");
		expect(detectFormatLanguage("README.md")).toBe("plaintext");
		expect(detectFormatLanguage("notes.txt")).toBe("plaintext");

		expect(isFormattableFile("index.html")).toBe(true);
		expect(isFormattableFile("styles.css")).toBe(true);
		expect(isFormattableFile("main.ts")).toBe(true);
		expect(isFormattableFile("config.json")).toBe(true);
		expect(isFormattableFile("README.md")).toBe(false);
	});

	it("formats minified single-line HTML with inline style/script, void tags, comments, and preserves <pre>", () => {
		const minified =
			'<!DOCTYPE html><html><head><meta charset="utf-8"><title>Demo</title><style>body{margin:0;color:#fff;}@media (min-width:600px){.box{padding:8px;}}</style></head><body><!-- hero --><div class="card"><img src="a.png" alt="a"><br><p>Hello <strong>world</strong></p><pre>  keep   spaces\n    indent</pre></div><script>const msg="a;b{c}";function greet(name){for(let i=0;i<2;i++){console.log(`${msg}:${name}`);}}</script></body></html>';

		const first = formatCode(minified, "work/vibe/demo.html");
		expect(first.language).toBe("html");
		expect(first.changed).toBe(true);
		expect(first.formatted).toContain("\n");
		expect(first.formatted).toContain("<!DOCTYPE html>");
		expect(first.formatted).toContain("<!-- hero -->");
		expect(first.formatted).toContain('<img src="a.png" alt="a">');
		expect(first.formatted).toContain("<br>");
		// Preserves <pre> inner whitespace verbatim
		expect(first.formatted).toContain("<pre>  keep   spaces\n    indent</pre>");
		// Formats inline <style>
		expect(first.formatted).toContain("margin: 0;");
		expect(first.formatted).toContain("padding: 8px;");
		// Formats inline <script> while protecting string literal and for-loop header
		expect(first.formatted).toContain('const msg="a;b{c}";');
		expect(first.formatted).toContain("for(let i=0;i<2;i++)");

		// Strict idempotency
		const second = formatCode(first.formatted, "work/vibe/demo.html");
		expect(second.formatted).toBe(first.formatted);
		expect(second.changed).toBe(false);
	});

	it("formats minified CSS while preserving url(data:...), strings, comments, and nested @media", () => {
		const minified =
			'/* header; {not a block} */.hero{background:url("data:image/svg+xml;utf8,<svg></svg>");content:"a;b{c}";color:red;}@media (max-width:768px){.hero{padding:12px;margin:0;}}';

		const first = formatCode(minified, "work/vibe/app.css");
		expect(first.language).toBe("css");
		expect(first.changed).toBe(true);
		expect(first.formatted).toContain("/* header; {not a block} */");
		expect(first.formatted).toContain(
			'background: url("data:image/svg+xml;utf8,<svg></svg>");',
		);
		expect(first.formatted).toContain('content: "a;b{c}";');
		expect(first.formatted).toContain("@media (max-width:768px) {");
		expect(first.formatted).toContain("  .hero {");
		expect(first.formatted).toContain("    padding: 12px;");

		const second = formatCode(first.formatted, "work/vibe/app.css");
		expect(second.formatted).toBe(first.formatted);
		expect(second.changed).toBe(false);
	});

	it("formats minified JS while protecting strings, template literals, comments, and for-loops", () => {
		const minified =
			'/* keep; {comment} */const a="x;y{z}";const b=`tpl;${1+2}`;function run(list){for(let i=0;i<list.length;i++){console.log(a,b,list[i]);}}// tail;comment';

		const first = formatCode(minified, "work/vibe/app.js");
		expect(first.language).toBe("javascript");
		expect(first.changed).toBe(true);
		expect(first.formatted).toContain("/* keep; {comment} */");
		expect(first.formatted).toContain('const a="x;y{z}";');
		expect(first.formatted).toContain("const b=`tpl;${1+2}`;");
		expect(first.formatted).toContain("for(let i=0;i<list.length;i++) {");
		expect(first.formatted).toContain("    console.log(a,b,list[i]);");
		expect(first.formatted).toContain("// tail;comment");

		const second = formatCode(first.formatted, "work/vibe/app.js");
		expect(second.formatted).toBe(first.formatted);
		expect(second.changed).toBe(false);
	});

	it("formats minified JSON and safely preserves broken JSON without crashing", () => {
		const minified = '{"name":"naia","items":[1,2,3],"nested":{"ok":true}}';
		const first = formatCode(minified, "work/vibe/data.json");
		expect(first.language).toBe("json");
		expect(first.changed).toBe(true);
		expect(first.formatted).toBe(
			JSON.stringify(JSON.parse(minified), null, 2),
		);

		const second = formatCode(first.formatted, "work/vibe/data.json");
		expect(second.formatted).toBe(first.formatted);
		expect(second.changed).toBe(false);

		const broken = '{"name": "naia", broken}';
		const brokenRes = formatCode(broken, "work/vibe/broken.json");
		expect(brokenRes.language).toBe("json");
		expect(brokenRes.changed).toBe(false);
		expect(brokenRes.formatted).toBe(broken);
	});

	it("preserves <code>, <textarea>, and non-inline <script> blocks without mangling", () => {
		const html =
			'<div><code>  const   x = 1;  </code><textarea>  line1\n    line2</textarea><script type="application/json">{"raw":1}</script><script src="bundle.js"></script></div>';
		const first = formatCode(html, "work/vibe/raw.html");
		expect(first.formatted).toContain("<code>  const   x = 1;  </code>");
		expect(first.formatted).toContain(
			"<textarea>  line1\n    line2</textarea>",
		);
		expect(first.formatted).toContain(
			'<script type="application/json">{"raw":1}</script>',
		);
		expect(first.formatted).toContain('<script src="bundle.js"></script>');
		expect(formatCode(first.formatted, "work/vibe/raw.html").formatted).toBe(
			first.formatted,
		);
	});

	it("returns non-formattable files unchanged", () => {
		const md = "# Title\n\nParagraph text.";
		const res = formatCode(md, "work/vibe/README.md");
		expect(res.language).toBe("plaintext");
		expect(res.changed).toBe(false);
		expect(res.formatted).toBe(md);
	});

	it("preserves JS regex literals containing ;, {, } without corrupting syntax and keeps division intact", () => {
		const minified =
			'const re=/[;{}]/g;const a=1;function check(s){return /foo;bar{1,2}/i.test(s);}const ratio=10/2;const next=20/4;';
		const first = formatCode(minified, "work/vibe/regex.js");
		expect(first.language).toBe("javascript");
		expect(first.formatted).toContain("const re=/[;{}]/g;");
		expect(first.formatted).toContain("return /foo;bar{1,2}/i.test(s);");
		expect(first.formatted).toContain("const ratio=10/2;");
		expect(first.formatted).toContain("const next=20/4;");
		// Must parse as valid JavaScript (no newline injected inside regex literal)
		expect(() => new Function(first.formatted)).not.toThrow();

		const second = formatCode(first.formatted, "work/vibe/regex.js");
		expect(second.formatted).toBe(first.formatted);
		expect(second.changed).toBe(false);
	});

	it("does not misparse comparison operators like '< b && c >' as HTML tags", () => {
		const html = "<div><p>a < b && c > d</p><br>x < 10 && y > 5</div>";
		const first = formatCode(html, "work/vibe/expr.html");
		expect(first.formatted).toBe(
			["<div>", "  <p>a < b && c > d</p>", "  <br>", "  x < 10 && y > 5", "</div>"].join("\n"),
		);

		const second = formatCode(first.formatted, "work/vibe/expr.html");
		expect(second.formatted).toBe(first.formatted);
		expect(second.changed).toBe(false);
	});
});
