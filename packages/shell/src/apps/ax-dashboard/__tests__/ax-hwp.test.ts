import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createMemoryWebFs, setWebFsForTests } from "../../../lib/web-runtime/web-fs";
import {
	detectAxHwpKind,
	extractAxHwpDocument,
	fillAxHwpxFromMarkdown,
} from "../ax-hwp";
import { executeAxTool } from "../ax-tools";
import { readAxFileBytes, uploadAxFile } from "../ax-store";

const FIXTURES = new URL("./fixtures/career-notice/", import.meta.url);
const TITLE = "지역 진로체험 프로그램 공지 (실습용)";

function fixture(name: string): Uint8Array {
	return new Uint8Array(readFileSync(new URL(name, FIXTURES)));
}

function fixtureText(name: string): string {
	return readFileSync(new URL(name, FIXTURES), "utf-8");
}

function expectedRows(day: string): string[][] {
	return [
		["항목", "안내"],
		["대상", "중학생"],
		["신청 마감", `2026-12-${day}`],
		["비용", "무료"],
	];
}

describe("ax-hwp hwp5/hwpx reading path", () => {
	let fs: ReturnType<typeof createMemoryWebFs>;

	beforeEach(() => {
		fs = createMemoryWebFs();
		setWebFsForTests(fs);
	});

	afterEach(() => {
		setWebFsForTests(null);
	});

	it("detects HWP5 vs HWPX by magic bytes, never by filename", () => {
		expect(detectAxHwpKind(fixture("career-notice-original.hwp"))).toBe("hwp5");
		expect(detectAxHwpKind(fixture("career-notice-original.hwpx"))).toBe("hwpx");
		expect(detectAxHwpKind(new Uint8Array([0x89, 0x50, 0x4e, 0x47]))).toBe(
			"unknown",
		);
		expect(detectAxHwpKind(new Uint8Array([1, 2, 3]))).toBe("unknown");
	});

	it("keeps HWP5 original bytes identical through OPFS upload and reopen", async () => {
		const original = fixture("career-notice-original.hwp");
		const uploaded = await uploadAxFile("career-notice-original.hwp", original, "docs", undefined, fs);
		expect(uploaded.fileName).toBe("career-notice-original.hwp");

		const first = await readAxFileBytes(uploaded.path, fs);
		const second = await readAxFileBytes(uploaded.path, fs);
		expect(first).not.toBeNull();
		expect(Array.from(first?.bytes ?? [])).toEqual(Array.from(original));
		expect(Array.from(second?.bytes ?? [])).toEqual(Array.from(original));
		expect(extractAxHwpDocument(first?.bytes ?? new Uint8Array()).markdown).toBe(
			extractAxHwpDocument(second?.bytes ?? new Uint8Array()).markdown,
		);
	});

	it("extracts HWP5 body and table into the approved markdown", () => {
		for (const [name, day] of [
			["career-notice-original.hwp", "07"],
			["career-notice-review-copy.hwp", "09"],
		] as const) {
			const doc = extractAxHwpDocument(fixture(name));
			expect(doc.kind).toBe("hwp5");
			expect(doc.paragraphs).toEqual([TITLE]);
			expect(doc.tables).toHaveLength(1);
			expect(doc.tables[0]).toEqual(expectedRows(day));
			expect(doc.markdown).toBe(fixtureText(name.replace(".hwp", ".md")));
		}
	});

	it("extracts HWPX body and table into the approved markdown", () => {
		for (const [name, day] of [
			["career-notice-original.hwpx", "07"],
			["career-notice-review-copy.hwpx", "09"],
		] as const) {
			const doc = extractAxHwpDocument(fixture(name));
			expect(doc.kind).toBe("hwpx");
			expect(doc.paragraphs).toEqual([TITLE]);
			expect(doc.tables).toHaveLength(1);
			expect(doc.tables[0]).toEqual(expectedRows(day));
			expect(doc.markdown).toBe(fixtureText(name.replace(".hwpx", ".md")));
		}
	});

	it("refuses to decode non-hwp binaries as text", () => {
		expect(() => extractAxHwpDocument(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a]))).toThrow(
			/ax_hwp_unsupported/,
		);
		expect(() => extractAxHwpDocument(new Uint8Array([104, 105]))).toThrow(
			/ax_hwp_unsupported/,
		);
	});

	it("fills the submission HWPX from approved markdown preserving template shape", () => {
		const template = fixture("career-notice-original.hwpx");
		const filled = fillAxHwpxFromMarkdown(template, fixtureText("career-notice-review-copy.md"));
		expect(filled.replacements).toBe(1);

		const doc = extractAxHwpDocument(filled.bytes);
		expect(doc.kind).toBe("hwpx");
		expect(doc.paragraphs).toEqual([TITLE]);
		expect(doc.tables).toHaveLength(1);
		expect(doc.tables[0]).toEqual(expectedRows("09"));
		expect(doc.tables[0].length).toBe(4);
		expect(doc.tables[0][0].length).toBe(2);

		const noop = fillAxHwpxFromMarkdown(template, fixtureText("career-notice-original.md"));
		expect(noop.replacements).toBe(0);
		expect(extractAxHwpDocument(noop.bytes).tables[0]).toEqual(expectedRows("07"));
	});
});

describe("ax-hwp naia document tools", () => {
	let fs: ReturnType<typeof createMemoryWebFs>;

	beforeEach(() => {
		fs = createMemoryWebFs();
		setWebFsForTests(fs);
	});

	afterEach(() => {
		setWebFsForTests(null);
	});

	it("reads the uploaded HWP5 original through skill_ax_hwp_read", async () => {
		const uploaded = await uploadAxFile(
			"career-notice-original.hwp",
			fixture("career-notice-original.hwp"),
			"docs",
			undefined,
			fs,
		);
		const res = await executeAxTool("skill_ax_hwp_read", { path: uploaded.path }, { fs });
		expect(res.isError).toBeUndefined();
		const parsed = JSON.parse(res.output) as { kind: string; markdown: string };
		expect(parsed.kind).toBe("hwp5");
		expect(parsed.markdown).toBe(fixtureText("career-notice-original.md"));

		const missing = await executeAxTool("skill_ax_hwp_read", { path: "work/docs/없음.hwp" }, { fs });
		expect(missing.isError).toBe(true);
	});

	it("writes a separate submission HWPX through skill_ax_hwpx_fill", async () => {
		await uploadAxFile("제출양식.hwpx", fixture("career-notice-original.hwpx"), "docs", undefined, fs);
		const { writeAxDoc } = await import("../ax-store");
		await writeAxDoc("work/docs/승인본.md", fixtureText("career-notice-review-copy.md"), fs);

		const res = await executeAxTool(
			"skill_ax_hwpx_fill",
			{
				templatePath: "work/docs/제출양식.hwpx",
				markdownPath: "work/docs/승인본.md",
				outputPath: "work/docs/제출본.hwpx",
			},
			{ fs },
		);
		expect(res.isError).toBeUndefined();
		const parsed = JSON.parse(res.output) as { path: string; replacements: number };
		expect(parsed.path).toBe("work/docs/제출본.hwpx");
		expect(parsed.replacements).toBe(1);

		const saved = await readAxFileBytes("work/docs/제출본.hwpx", fs);
		expect(saved).not.toBeNull();
		expect(extractAxHwpDocument(saved?.bytes ?? new Uint8Array()).tables[0]).toEqual(
			expectedRows("09"),
		);
	});
});
