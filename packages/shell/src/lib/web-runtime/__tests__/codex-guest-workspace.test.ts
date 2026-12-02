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

let parseWorkspaceSource: ParseWorkspaceSource;

beforeAll(async () => {
	process.env.NAIA_CODEX_GUEST_IMPORT_ONLY = "1";
	const mod = (await import(guestPath)) as {
		parseWorkspaceSource?: ParseWorkspaceSource;
	};
	if (typeof mod.parseWorkspaceSource !== "function") {
		throw new Error("parseWorkspaceSource is not exported from guest.mjs");
	}
	parseWorkspaceSource = mod.parseWorkspaceSource;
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

	it("rejects unescaped template interpolation ${...}", () => {
		expect(() =>
			parseWorkspaceSource(
				'await workspace({ operation: "write", path: "a.txt", content: `hello ${name}` })',
			),
		).toThrow();
		expect(() =>
			parseWorkspaceSource(
				'await workspace({ operation: "write", path: "a.txt", content: `${1 + 1}` })',
			),
		).toThrow();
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
