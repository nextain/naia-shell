import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { beforeAll, describe, expect, it } from "vitest";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const guestPath = path.resolve(
	__dirname,
	"../../../../scripts/codex-guest/guest.mjs",
);

type ParseWorkspaceSource = (source: unknown) => Record<string, unknown>;
type FormatWorkspaceParseError = (error: unknown) => string;

let parseWorkspaceSource: ParseWorkspaceSource;
let formatWorkspaceParseError: FormatWorkspaceParseError | undefined;

beforeAll(async () => {
	process.env.NAIA_CODEX_GUEST_IMPORT_ONLY = "1";
	const mod = (await import(guestPath)) as {
		parseWorkspaceSource?: ParseWorkspaceSource;
		formatWorkspaceParseError?: FormatWorkspaceParseError;
	};
	if (typeof mod.parseWorkspaceSource !== "function") {
		throw new Error("parseWorkspaceSource is not exported from guest.mjs");
	}
	parseWorkspaceSource = mod.parseWorkspaceSource;
	formatWorkspaceParseError = mod.formatWorkspaceParseError;
});

describe("codex-guest parseWorkspaceSource — positive cases", () => {
	it("parses canonical JSON text(await workspace({...}))", () => {
		const res = parseWorkspaceSource(
			'text(await workspace({"operation":"read","path":"work/plan.md"}))',
		);
		expect(res).toEqual({ operation: "read", path: "work/plan.md" });
	});

	it("parses solar-pro4 variable assignment + text(JSON.stringify(r))", () => {
		const src = `
			const r = await workspace({ operation: "write", path: "work/a.md", content: "# 제목\\n본문" });
			text(JSON.stringify(r));
		`;
		expect(parseWorkspaceSource(src)).toEqual({
			operation: "write",
			path: "work/a.md",
			content: "# 제목\n본문",
		});
	});

	it("parses let assignment + return text(res) wrapper", () => {
		const src = `
			let res = await workspace({ operation: 'list', path: 'work/' });
			return text(res);
		`;
		expect(parseWorkspaceSource(src)).toEqual({
			operation: "list",
			path: "work/",
		});
	});

	it("parses bare await workspace({...}); without text()", () => {
		const src = `await workspace({ operation: "read", path: "README.md" });`;
		expect(parseWorkspaceSource(src)).toEqual({
			operation: "read",
			path: "README.md",
		});
	});

	it("supports unquoted JS identifier keys, single quotes, and trailing commas", () => {
		const src = `
			text(await workspace({
				operation: 'write',
				path: 'work/notes.txt',
				$meta: { _flag: true, count: 3, },
				tags: ['a', 'b',],
			}))
		`;
		expect(parseWorkspaceSource(src)).toEqual({
			operation: "write",
			path: "work/notes.txt",
			$meta: { _flag: true, count: 3 },
			tags: ["a", "b"],
		});
	});

	it("supports multiline backtick template literals with Korean content and escaped ${", () => {
		const src = `
			const r = await workspace({
				operation: "write",
				path: "work/report.md",
				content: \`# 양평 프로젝트 보고서
- 1교시 완료
- 리터럴: \\\${notInterpolated}
- 백틱: \\\`code\\\`
\`,
			});
			text(JSON.stringify(r));
		`;
		expect(parseWorkspaceSource(src)).toEqual({
			operation: "write",
			path: "work/report.md",
			content:
				"# 양평 프로젝트 보고서\n- 1교시 완료\n- 리터럴: ${notInterpolated}\n- 백틱: `code`\n",
		});
	});

	it("ignores workspace(...) inside line comments, block comments, and string literals", () => {
		const src = `
			// workspace({ operation: "read", path: "fake1" })
			/* workspace({ operation: "read", path: "fake2" }) */
			const note = "workspace({ operation: 'read', path: 'fake3' })";
			const note2 = 'workspace({ operation: "read", path: "fake4" })';
			const note3 = \`workspace({ operation: "read", path: "fake5" })\`;
			const r = await workspace({
				/* inline comment */
				operation: "write", // trailing comment
				path: "work/real.md",
				content: "ok",
			});
			text(JSON.stringify(r));
		`;
		expect(parseWorkspaceSource(src)).toEqual({
			operation: "write",
			path: "work/real.md",
			content: "ok",
		});
	});

	it("decodes standard JS string escapes and line continuations", () => {
		const src = `text(await workspace({
			operation: "write",
			path: "work/esc.txt",
			content: "a\\nb\\rc\\td\\be\\ff\\\\g\\"h\\'i\\/j\\0k\\x41l\\u0042m\\u{1F600}n\\\ncontinued",
		}))`;
		expect(parseWorkspaceSource(src)).toEqual({
			operation: "write",
			path: "work/esc.txt",
			content: "a\nb\rc\td\be\ff\\g\"h'i/j\0kAlBm😀ncontinued",
		});
	});

	it("supports plain string literal + concatenation", () => {
		const src = `text(await workspace({
			operation: "write",
			path: "work/" + 'concat.md',
			content: "line1\\n" + 'line2\\n' + \`line3\`,
		}))`;
		expect(parseWorkspaceSource(src)).toEqual({
			operation: "write",
			path: "work/concat.md",
			content: "line1\nline2\nline3",
		});
	});

	it("parses numbers, booleans, null, nested objects and arrays", () => {
		const src = `await workspace({
			operation: "write",
			path: "work/data.json",
			meta: {
				intVal: 42,
				negVal: -7,
				floatVal: 3.14,
				expVal: -1.5e-2,
				ok: true,
				bad: false,
				empty: null,
				nested: [{ a: [1, 2, { b: "x" }] }],
			},
		})`;
		expect(parseWorkspaceSource(src)).toEqual({
			operation: "write",
			path: "work/data.json",
			meta: {
				intVal: 42,
				negVal: -7,
				floatVal: 3.14,
				expVal: -0.015,
				ok: true,
				bad: false,
				empty: null,
				nested: [{ a: [1, 2, { b: "x" }] }],
			},
		});
	});

	it("supports static top-level const HTML template binding referenced as property value", () => {
		const src = `
			const html = \`<!DOCTYPE html>
<html lang="ko">
<body><h1>공모전 계획</h1><script>const msg = \\\`hello \\\${name}\\\`;</script></body>
</html>\`;
			text(await workspace({ operation: "write", path: "/workspace/work/pages/gongmo-plan/index.html", text: html }));
		`;
		expect(parseWorkspaceSource(src)).toEqual({
			operation: "write",
			path: "/workspace/work/pages/gongmo-plan/index.html",
			text: '<!DOCTYPE html>\n<html lang="ko">\n<body><h1>공모전 계획</h1><script>const msg = `hello ${name}`;</script></body>\n</html>',
		});
	});

	it("supports shorthand object properties referencing static bindings", () => {
		const src = `
			const path = "/workspace/work/pages/gongmo-plan/index.html";
			let text = "<h1>Shorthand</h1>";
			text(await workspace({ operation: "write", path, text }));
		`;
		expect(parseWorkspaceSource(src)).toEqual({
			operation: "write",
			path: "/workspace/work/pages/gongmo-plan/index.html",
			text: "<h1>Shorthand</h1>",
		});
	});

	it("supports passing a statically bound plain request object to workspace(req)", () => {
		const src = `
			const html = "<h1>Bound Req</h1>";
			const req = { operation: "write", path: "/workspace/work/a.html", text: html };
			text(await workspace(req));
		`;
		expect(parseWorkspaceSource(src)).toEqual({
			operation: "write",
			path: "/workspace/work/a.html",
			text: "<h1>Bound Req</h1>",
		});
	});

	it("supports static string array .join(sep) in bindings and inline values", () => {
		const src = `
			const html = ["<h1>Hi</h1>", "<p>Body</p>"].join("\\n");
			text(await workspace({ operation: "write", path: "/workspace/work/a.html", text: html }));
		`;
		expect(parseWorkspaceSource(src)).toEqual({
			operation: "write",
			path: "/workspace/work/a.html",
			text: "<h1>Hi</h1>\n<p>Body</p>",
		});

		const inlineSrc = `
			const title = "<h1>Inline</h1>";
			text(await workspace({
				operation: "write",
				path: "/workspace/work/b.html",
				text: [title, "<p>Two</p>"].join("\\n"),
				csv: ["x", "y"].join(),
			}));
		`;
		expect(parseWorkspaceSource(inlineSrc)).toEqual({
			operation: "write",
			path: "/workspace/work/b.html",
			text: "<h1>Inline</h1>\n<p>Two</p>",
			csv: "x,y",
		});
	});

	it("supports + concatenation of static const string bindings", () => {
		const src = `
			const head = "<!doctype html>\\n<html>";
			const body = "<body>OK</body>";
			text(await workspace({
				operation: "write",
				path: "/workspace/work/c.html",
				text: head + body + "</html>",
			}));
		`;
		expect(parseWorkspaceSource(src)).toEqual({
			operation: "write",
			path: "/workspace/work/c.html",
			text: "<!doctype html>\n<html><body>OK</body></html>",
		});
	});
});

describe("codex-guest parseWorkspaceSource — negative & security cases", () => {
	it("rejects non-string or empty input (0 calls)", () => {
		expect(() => parseWorkspaceSource("")).toThrow();
		expect(() => parseWorkspaceSource("const x = 1; text(x);")).toThrow();
		expect(() => parseWorkspaceSource(null)).toThrow();
		expect(() => parseWorkspaceSource(123)).toThrow();
	});

	it("rejects multiple workspace() calls", () => {
		const src = `
			await workspace({ operation: "read", path: "a.txt" });
			await workspace({ operation: "read", path: "b.txt" });
		`;
		expect(() => parseWorkspaceSource(src)).toThrow();
	});

	it("rejects member property calls like foo.workspace({...}) or foo?.workspace({...})", () => {
		expect(() =>
			parseWorkspaceSource('await foo.workspace({ operation: "read", path: "a" })'),
		).toThrow();
		expect(() =>
			parseWorkspaceSource('await foo?.workspace({ operation: "read", path: "a" })'),
		).toThrow();
	});

	it("rejects dynamic variable values", () => {
		expect(() =>
			parseWorkspaceSource('await workspace({ operation: "read", path: targetPath })'),
		).toThrow();
		expect(() =>
			parseWorkspaceSource('await workspace({ operation: "write", path: "a" + suffix })'),
		).toThrow();
	});

	it("rejects function call values", () => {
		expect(() =>
			parseWorkspaceSource('await workspace({ operation: "write", path: "a.txt", content: fn() })'),
		).toThrow();
	});

	it("rejects unescaped template interpolation ${...} with actionable \\${ hint", () => {
		expect(() =>
			parseWorkspaceSource(
				'await workspace({ operation: "write", path: "a.txt", content: `hello ${name}` })',
			),
		).toThrow(/\\\$\{/);
		expect(() =>
			parseWorkspaceSource(
				'await workspace({ operation: "write", path: "a.txt", content: `${1 + 1}` })',
			),
		).toThrow(/\\\$\{/);
		expect(() =>
			parseWorkspaceSource(
				'const html = `<script>const s = \\`${x}\\`;</script>`; await workspace({ operation: "write", path: "a.html", text: html })',
			),
		).toThrow(/\\\$\{/);
	});

	it("rejects unsafe static binding patterns (fn calls, forbidden names, non-join methods, duplicates, reassignments, circular refs, non-object req)", () => {
		expect(() =>
			parseWorkspaceSource(
				'const x = fn(); await workspace({ operation: "write", path: "a.txt", text: x })',
			),
		).toThrow();
		expect(() =>
			parseWorkspaceSource(
				'const __proto__ = "bad"; await workspace({ operation: "read", path: "a.txt" })',
			),
		).toThrow();
		expect(() =>
			parseWorkspaceSource(
				'const constructor = "bad"; await workspace({ operation: "read", path: "a.txt" })',
			),
		).toThrow();
		expect(() =>
			parseWorkspaceSource(
				'const prototype = "bad"; await workspace({ operation: "read", path: "a.txt" })',
			),
		).toThrow();
		expect(() =>
			parseWorkspaceSource(
				'const x = [1].map(String); await workspace({ operation: "write", path: "a.txt", text: x })',
			),
		).toThrow();
		expect(() =>
			parseWorkspaceSource(
				'await workspace({ operation: "write", path: "a.txt", text: [1, 2].join(",") })',
			),
		).toThrow();
		expect(() =>
			parseWorkspaceSource(
				'const a = "1"; const a = "2"; await workspace({ operation: "write", path: "a.txt", text: a })',
			),
		).toThrow();
		expect(() =>
			parseWorkspaceSource(
				'let a = "1"; a = "2"; await workspace({ operation: "write", path: "a.txt", text: a })',
			),
		).toThrow();
		expect(() =>
			parseWorkspaceSource(
				'const a = a; await workspace({ operation: "write", path: "a.txt", text: a })',
			),
		).toThrow();
		expect(() =>
			parseWorkspaceSource(
				'const req = "not-an-object"; await workspace(req)',
			),
		).toThrow();
		expect(() =>
			parseWorkspaceSource(
				'await workspace({ operation: "write", path: "a.txt", undeclaredShorthand })',
			),
		).toThrow();
	});

	it("formats executeWorkspace parse errors with base instruction and sanitized reason", () => {
		expect(typeof formatWorkspaceParseError).toBe("function");
		const msg = formatWorkspaceParseError!(
			new Error("Template interpolation (${...}) is not allowed; escape \\${...}\nsecond line"),
		);
		expect(msg).toContain(
			"Use text(await workspace({...})) with a single JSON/object request.",
		);
		expect(msg).toContain("\\${...}");
		expect(msg).not.toContain("\n");
	});

	it("rejects prototype pollution keys (__proto__, constructor, prototype)", () => {
		expect(() =>
			parseWorkspaceSource('await workspace({ "__proto__": { polluted: true } })'),
		).toThrow();
		expect(() =>
			parseWorkspaceSource('await workspace({ __proto__: { polluted: true } })'),
		).toThrow();
		expect(() =>
			parseWorkspaceSource('await workspace({ constructor: "bad" })'),
		).toThrow();
		expect(() =>
			parseWorkspaceSource('await workspace({ nested: { prototype: "bad" } })'),
		).toThrow();
	});

	it("rejects unclosed strings, template literals, comments, and braces", () => {
		expect(() =>
			parseWorkspaceSource('await workspace({ operation: "read", path: "unclosed })'),
		).toThrow();
		expect(() =>
			parseWorkspaceSource('await workspace({ operation: "read", content: `unclosed })'),
		).toThrow();
		expect(() =>
			parseWorkspaceSource('/* unclosed comment await workspace({ operation: "read" })'),
		).toThrow();
		expect(() =>
			parseWorkspaceSource('await workspace({ operation: "read"'),
		).toThrow();
	});

	it("rejects non-object arguments and trailing unexpected tokens", () => {
		expect(() => parseWorkspaceSource('await workspace("read")')).toThrow();
		expect(() => parseWorkspaceSource('await workspace(["read"])')).toThrow();
		expect(() => parseWorkspaceSource("await workspace(123)")).toThrow();
		expect(() => parseWorkspaceSource("await workspace()")).toThrow();
		expect(() =>
			parseWorkspaceSource('await workspace({ operation: "read" }, { extra: true })'),
		).toThrow();
		expect(() =>
			parseWorkspaceSource('await workspace({ operation: "read" } extra)'),
		).toThrow();
	});

	it("rejects excessive nesting depth", () => {
		const deep = `${'{"a":'.repeat(40)}1${"}".repeat(40)}`;
		expect(() => parseWorkspaceSource(`await workspace(${deep})`)).toThrow();
	});
});

describe("codex-guest guest.mjs static security & standalone constraints", () => {
	it("contains zero eval(, new Function, or node:vm references and stays standalone", () => {
		const source = fs.readFileSync(guestPath, "utf8");
		expect(source).not.toMatch(/\beval\s*\(/);
		expect(source).not.toMatch(/\bnew\s+Function\b/);
		expect(source).not.toMatch(/\bFunction\s*\(/);
		expect(source).not.toMatch(/node:vm/);
		expect(source).not.toMatch(/["']vm["']/);
		// Must only import node:fs statically and ./codex_wasm_harness.js dynamically
		const staticImports = [...source.matchAll(/^\s*import\s+.+?from\s+["']([^"']+)["']/gm)].map(
			(m) => m[1],
		);
		expect(staticImports).toEqual(["node:fs"]);
		expect(source).toContain('import("./codex_wasm_harness.js")');
		expect(source).toContain('process.env.NAIA_CODEX_GUEST_IMPORT_ONLY !== "1"');
	});
});
