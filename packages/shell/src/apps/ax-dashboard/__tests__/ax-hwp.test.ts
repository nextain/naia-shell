import { readFileSync } from "node:fs";
import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createMemoryWebFs, setWebFsForTests } from "../../../lib/web-runtime/web-fs";
import {
	detectAxHwpKind,
	extractAxHwpDocument,
	fillAxHwpxFromMarkdown,
} from "../ax-hwp";
import { executeAxTool } from "../ax-tools";
import {
	isBinaryAxFileName,
	readAxFileBytes,
	saveAxHwpxSubmission,
	uploadAxFile,
	writeAxDoc,
} from "../ax-store";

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

function changeSection(edit: (xml: string) => string): Uint8Array {
	const entries = unzipSync(fixture("career-notice-original.hwpx"));
	const section = "Contents/section0.xml";
	entries[section] = strToU8(edit(strFromU8(entries[section])));
	return zipSync(entries);
}

function changeHwpHeader(edit: (fileHeader: DataView) => void): Uint8Array {
	const bytes = fixture("career-notice-original.hwp");
	const signature = Buffer.from(bytes).indexOf("HWP Document File");
	edit(new DataView(bytes.buffer, bytes.byteOffset + signature));
	return bytes;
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

	it("keeps Korean merged labels, dates and amounts in their source cells across a nested table", () => {
		const doc = extractAxHwpDocument(fixture("merged-schedule.hwp"));
		expect(doc.tables).toEqual([
			[
				["지원 구분", "마감과 금액", "", "구간 12~18명, 19~24명"],
				["", "2031-05-09", "72,500원", "접수"],
				["별도 일정", "", "", "18,200원"],
			],
			[["내부 검토", "2031-05-07"]],
		]);
		expect(doc.markdown).toContain("|  | 2031-05-09 | 72,500원 | 접수 |");
		expect(doc.markdown).toContain("| 내부 검토 | 2031-05-07 |");
	});

	it("renders adjacent numeric ranges as literal HWP5 cell text", () => {
		const doc = extractAxHwpDocument(fixture("merged-schedule.hwp"));
		const html = renderToStaticMarkup(
			createElement(ReactMarkdown, { remarkPlugins: [remarkGfm] }, doc.markdown),
		);
		expect(html).toContain("구간 12~18명, 19~24명");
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

	it("reads literal range signs in approved Markdown cells", () => {
		const approved = fixtureText("career-notice-original.md")
			.replace("중학생", "12\\~18명, 19\\~24명");
		const filled = fillAxHwpxFromMarkdown(fixture("career-notice-original.hwpx"), approved);
		expect(extractAxHwpDocument(filled.bytes).tables[0][1][1]).toBe("12~18명, 19~24명");
	});

	it("rejects an invalid HWPX package and incomplete approved field mappings", () => {
		const template = fixture("career-notice-original.hwpx");
		const approved = fixtureText("career-notice-review-copy.md");
		expect(() => fillAxHwpxFromMarkdown(zipSync({ "plain.txt": strToU8("plain") }), approved)).toThrow(/mimetype/);
		expect(() => fillAxHwpxFromMarkdown(template, approved.replace("신청 마감", "모르는 항목"))).toThrow(/row|field/i);
		expect(() => fillAxHwpxFromMarkdown(template, approved.replace("| 비용 | 무료 |\n", ""))).toThrow(/row|field/i);
		expect(() => fillAxHwpxFromMarkdown(template, approved.replace("신청 마감", "대상"))).toThrow(/row|field/i);
		expect(() => fillAxHwpxFromMarkdown(changeSection((xml) => xml.replace("<hp:t>2026-12-07</hp:t>", "<hp:lineBreak/>")), approved)).toThrow(/text|field/i);
	});

	it("fills each budget column and total and writes literal text in table values and paragraphs", () => {
		const template = changeSection((xml) => {
			let row = -1;
			const thirdColumn = ["비고", "안내", "마감", "무료"];
			return xml.replace(/<hp:tr>.*?<\/hp:tr>/gs, (tr) => {
				const second = [...tr.matchAll(/<hp:tc(?=\s)[\s\S]*?<\/hp:tc>/g)][1]?.[0];
				if (!second) throw new Error("fixture row has no second cell");
				const third = second
					.replace('colAddr="1"', 'colAddr="2"')
					.replace(/<hp:t>[^<]*<\/hp:t>/, () => `<hp:t>${thirdColumn[++row]}</hp:t>`);
				return tr.replace("</hp:tr>", () => `${third}</hp:tr>`);
			}).replace('colCnt="2"', 'colCnt="3"').replace("비용", "합계");
		});
		const approved = [
			"# 수정한 안내 $&",
			"",
			"| 항목 | 안내 | 비고 |",
			"| --- | --- | --- |",
			"| 대상 | 중학생 | 안내 |",
			"| 신청 마감 | 2026-12-09 | 마감 |",
			"| 합계 | 12000원 | $& $$ \\| 합계 |",
		].join("\n");
		const filled = fillAxHwpxFromMarkdown(template, approved);
		expect(filled.replacements).toBe(4);
		const result = extractAxHwpDocument(filled.bytes);
		expect(result.paragraphs).toEqual(["수정한 안내 $&"]);
		expect(result.tables[0]).toEqual([
			["항목", "안내", "비고"],
			["대상", "중학생", "안내"],
			["신청 마감", "2026-12-09", "마감"],
			["합계", "12000원", "$& $$ | 합계"],
		]);
		expect(result.markdown).toContain("$& $$ \\| 합계");
	});

	it("uses HWP5 compression as one flag and rejects protected or malformed containers", () => {
		const withScript = changeHwpHeader((header) => header.setUint32(36, 0b1001, true));
		expect(extractAxHwpDocument(withScript).tables[0]).toEqual(expectedRows("07"));
		for (const flags of [0b11, 0b101, 0x101]) {
			const protectedHwp = changeHwpHeader((header) => header.setUint32(36, flags, true));
			expect(() => extractAxHwpDocument(protectedHwp)).toThrow(/protected|encrypted|distribution/);
		}
		const malformed = fixture("career-notice-original.hwp");
		new DataView(malformed.buffer).setUint16(30, 16, true);
		expect(() => extractAxHwpDocument(malformed)).toThrow(/ax_hwp_unsupported/);
		expect(() => extractAxHwpDocument(fixture("career-notice-original.hwp").subarray(0, -1))).toThrow(/ax_hwp_unsupported/);
	});

	it("bounds HWPX package entry expansion before reading embedded data", () => {
		const entries = unzipSync(fixture("career-notice-original.hwpx"));
		entries["BinData/large.bin"] = new Uint8Array(33 * 1024 * 1024);
		const oversized = zipSync(entries);
		expect(() => extractAxHwpDocument(oversized)).toThrow(/limit/);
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

	it("reads the preserved .hwp5 through the general document tool and refuses text writes over it", async () => {
		const original = fixture("career-notice-original.hwp");
		const { path } = await uploadAxFile("원본.HWP5", original, "docs", undefined, fs);
		expect(isBinaryAxFileName(path)).toBe(true);
		const read = await executeAxTool("skill_ax_doc_read", { path }, { fs });
		expect(read).toEqual({ output: fixtureText("career-notice-original.md") });
		const write = await executeAxTool("skill_ax_doc_write", { path, content: "# 수정" }, { fs });
		expect(write.isError).toBe(true);
		expect((await readAxFileBytes(path, fs))?.bytes).toEqual(original);
	});

	it("refuses a normalized template alias and atomically keeps the first submission", async () => {
		const template = fixture("career-notice-original.hwpx");
		const { path } = await uploadAxFile("양식.hwpx", template, "docs", undefined, fs);
		const approved = "work/docs/승인.md";
		const output = "work/docs/제출.hwpx";
		await writeAxDoc(approved, fixtureText("career-notice-review-copy.md"), fs);
		await expect(saveAxHwpxSubmission(path, approved, ` ${path} `, fs)).rejects.toThrow(/ax_hwpx_output_exists/);
		expect((await readAxFileBytes(path, fs))?.bytes).toEqual(template);
		const calls = await Promise.allSettled([
			saveAxHwpxSubmission(path, approved, output, fs),
			saveAxHwpxSubmission(path, approved, output, fs),
		]);
		expect(calls.map((call) => call.status)).toEqual(["fulfilled", "rejected"]);
		const first = await readAxFileBytes(output, fs);
		await writeAxDoc(approved, fixtureText("career-notice-original.md"), fs);
		await expect(saveAxHwpxSubmission(path, approved, output, fs)).rejects.toThrow(/ax_hwpx_output_exists/);
		expect((await readAxFileBytes(output, fs))?.bytes).toEqual(first?.bytes);
		expect((await readAxFileBytes(path, fs))?.bytes).toEqual(template);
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
