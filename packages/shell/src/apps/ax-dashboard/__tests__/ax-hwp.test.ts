import { readFileSync } from "node:fs";
import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createMemoryWebFs, setWebFsForTests } from "../../../lib/web-runtime/web-fs";
import {
	createHwpxFromMarkdown,
	detectAxHwpKind,
	extractAxHwpDocument,
	fillAxHwpxFromMarkdown,
	patchHwpxTemplate,
	validateHwpxPackage,
} from "../ax-hwp";
import { AX_DASHBOARD_TOOLS, executeAxTool } from "../ax-tools";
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

interface SpineSection {
	href: string;
	label: string;
	id?: string;
}

const HPF = "Contents/content.hpf";
const DATE_PREFIX = "2026-12-07";

function sectionBody(label: string): string {
	const original = strFromU8(
		unzipSync(fixture("career-notice-original.hwpx"))["Contents/section0.xml"],
	);
	return original.replace(TITLE, `제목 ${label}`).replace(DATE_PREFIX, `2026-12-${label}`);
}

function manifestItem(id: string, href: string): string {
	return `<opf:item id="${id}" href="${href}" media-type="application/xml"/>`;
}

function hpfWith(manifest: string[], spine: string[]): string {
	const original = strFromU8(unzipSync(fixture("career-notice-original.hwpx"))[HPF]);
	return original
		.replace(/<opf:manifest>[\s\S]*<\/opf:manifest>/, `<opf:manifest>${manifest.join("")}</opf:manifest>`)
		.replace(
			/<opf:spine>[\s\S]*<\/opf:spine>/,
			`<opf:spine>${spine.map((idref) => `<opf:itemref idref="${idref}" linear="yes"/>`).join("")}</opf:spine>`,
		);
}

function spinePackage(
	sections: SpineSection[],
	spineIds: string[],
	extra: (entries: Record<string, Uint8Array>) => void = () => {},
): Uint8Array {
	const entries = unzipSync(fixture("career-notice-original.hwpx"));
	delete entries["Contents/section0.xml"];
	const manifest = [manifestItem("header", "Contents/header.xml")];
	for (const [index, section] of sections.entries()) {
		const id = section.id ?? `sec-${index}`;
		manifest.push(manifestItem(id, section.href));
		entries[section.href] = strToU8(sectionBody(section.label));
	}
	entries[HPF] = strToU8(hpfWith(manifest, spineIds));
	extra(entries);
	return zipSync(entries);
}

function withHpf(edit: (hpf: string) => string): Uint8Array {
	const entries = unzipSync(fixture("career-notice-original.hwpx"));
	entries[HPF] = strToU8(edit(strFromU8(entries[HPF])));
	return zipSync(entries);
}

function approvedFor(labels: string[]): string {
	const parts = labels.map(
		(label) =>
			`제목 ${label}\n\n| 항목 | 안내 |\n| --- | --- |\n| 대상 | 중학생 |\n| 신청 마감 | 2026-12-${label} |\n| 비용 | 무료 |\n`,
	);
	return parts.join("\n");
}

const BROKEN_FORMS: Array<[string, () => Uint8Array]> = [
	["spine idref without a manifest item", () => withHpf((hpf) => hpf.replace('idref="section0"', 'idref="section7"'))],
	[
		"manifest href pointing at a missing entry",
		() => withHpf((hpf) => hpf.replace('href="Contents/section0.xml"', 'href="Contents/section5.xml"')),
	],
	[
		"the same body section listed twice in the spine",
		() => withHpf((hpf) => hpf.replace("</opf:spine>", '<opf:itemref idref="section0" linear="yes"/></opf:spine>')),
	],
	["no spine element", () => withHpf((hpf) => hpf.replace(/<opf:spine>[\s\S]*<\/opf:spine>/, ""))],
	[
		"a spine listing no body section",
		() => withHpf((hpf) => hpf.replace('<opf:itemref idref="section0" linear="yes"/>', "")),
	],
	["malformed content.hpf", () => withHpf((hpf) => hpf.slice(0, hpf.indexOf("<opf:manifest>")))],
	[
		"parent traversal href",
		() => withHpf((hpf) => hpf.replace('href="Contents/section0.xml"', 'href="Contents/../Contents/section0.xml"')),
	],
	[
		"absolute href",
		() => withHpf((hpf) => hpf.replace('href="Contents/section0.xml"', 'href="/Contents/section0.xml"')),
	],
	[
		"percent-encoded traversal href",
		() => withHpf((hpf) => hpf.replace('href="Contents/section0.xml"', 'href="Contents/%2e%2e/Contents/section0.xml"')),
	],
	[
		"duplicate manifest id",
		() =>
			withHpf((hpf) =>
				hpf.replace("</opf:manifest>", `${manifestItem("section0", "Contents/header.xml")}</opf:manifest>`),
			),
	],
	[
		"manifest item in a foreign namespace",
		() =>
			withHpf((hpf) =>
				hpf.replace(/<opf:item(\s[^>]*id="section0"[^>]*)\/>/, "<dc:item$1/>"),
			),
	],
	[
		"prefixed manifest id attribute",
		() =>
			withHpf((hpf) =>
				hpf.replace('id="section0"', 'dc:id="section0"'),
			),
	],
	[
		"section root in a foreign namespace",
		() => {
			const entries = unzipSync(fixture("career-notice-original.hwpx"));
			const section = strFromU8(entries["Contents/section0.xml"]).replace(
				'xmlns:hs="http://www.hancom.co.kr/hwpml/2011/section"',
				'xmlns:hs="http://example.com/foreign-section"',
			);
			entries["Contents/section0.xml"] = strToU8(section);
			return zipSync(entries);
		},
	],
	[
		"manifest href only matching a percent-decoded entry",
		() => {
			const entries = unzipSync(fixture("career-notice-original.hwpx"));
			entries["Contents/section 0.xml"] = entries["Contents/section0.xml"];
			delete entries["Contents/section0.xml"];
			entries[HPF] = strToU8(
				strFromU8(entries[HPF]).replace(
					'href="Contents/section0.xml"',
					'href="Contents/section%200.xml"',
				),
			);
			return zipSync(entries);
		},
	],
];

describe("ax-hwpx content.hpf manifest and spine", () => {
	it("reads the normal education form through its declared spine", () => {
		const doc = extractAxHwpDocument(fixture("career-notice-original.hwpx"));
		expect(doc.paragraphs).toEqual([TITLE]);
		expect(doc.tables).toEqual([expectedRows("07")]);
		expect(doc.markdown).toBe(fixtureText("career-notice-original.md"));
	});

	it("reads multiple body sections in the declared spine order, not numeric file order", () => {
		const bytes = spinePackage(
			[
				{ href: "Contents/section0.xml", label: "10", id: "a" },
				{ href: "Contents/section1.xml", label: "11", id: "b" },
				{ href: "Contents/section2.xml", label: "12", id: "c" },
			],
			["header", "c", "a", "b"],
		);
		const doc = extractAxHwpDocument(bytes);
		expect(doc.paragraphs).toEqual(["제목 12", "제목 10", "제목 11"]);
		expect(doc.tables.map((rows) => rows[2][1])).toEqual(["2026-12-12", "2026-12-10", "2026-12-11"]);
	});

	it("takes section files from manifest hrefs by exact package path without percent-decoding", () => {
		const bytes = spinePackage(
			[
				{ href: "Contents/body-b.xml", label: "21", id: "b" },
				{ href: "Contents/section0.xml", label: "20", id: "a" },
				{ href: "Contents/part%201.xml", label: "22", id: "c" },
			],
			["header", "b", "c", "a"],
		);
		expect(extractAxHwpDocument(bytes).paragraphs).toEqual(["제목 21", "제목 22", "제목 20"]);
	});

	it("reads and fills the literal percent-escaped href even when a decoded sibling entry exists", () => {
		const decoy = strToU8(sectionBody("11"));
		const bytes = spinePackage(
			[{ href: "Contents/section%200.xml", label: "07", id: "section0" }],
			["header", "section0"],
			(entries) => {
				entries["Contents/section 0.xml"] = decoy;
			},
		);
		const doc = extractAxHwpDocument(bytes);
		expect(doc.paragraphs).toEqual(["제목 07"]);
		expect(doc.tables[0][2][1]).toBe("2026-12-07");

		const filled = fillAxHwpxFromMarkdown(bytes, approvedFor(["09"]));
		expect(filled.replacements).toBe(2);
		const outEntries = unzipSync(filled.bytes);
		expect(strFromU8(outEntries["Contents/section%200.xml"])).toContain("2026-12-09");
		expect(outEntries["Contents/section 0.xml"]).toEqual(decoy);
	});

	it("reads and fills a normal form whose header and section have XML prolog comments", () => {
		const entries = unzipSync(fixture("career-notice-original.hwpx"));
		entries["Contents/header.xml"] = strToU8(
			strFromU8(entries["Contents/header.xml"]).replace(
				"<hh:head",
				"<!-- normal header comment -->\n<hh:head",
			),
		);
		entries["Contents/section0.xml"] = strToU8(
			strFromU8(entries["Contents/section0.xml"]).replace(
				"<hs:sec",
				"<!-- normal section comment -->\n<hs:sec",
			),
		);
		const commented = zipSync(entries);
		const doc = extractAxHwpDocument(commented);
		expect(doc.paragraphs).toEqual([TITLE]);
		expect(doc.tables).toEqual([expectedRows("07")]);

		const filled = fillAxHwpxFromMarkdown(commented, fixtureText("career-notice-review-copy.md"));
		expect(filled.replacements).toBe(1);
		expect(extractAxHwpDocument(filled.bytes).tables[0]).toEqual(expectedRows("09"));
	});

	it("ignores section files that are not in the manifest and spine", () => {
		const bytes = spinePackage(
			[{ href: "Contents/section0.xml", label: "10", id: "a" }],
			["header", "a"],
			(entries) => {
				entries["Contents/section9.xml"] = strToU8(sectionBody("99"));
				entries["Contents/section1.xml"] = strToU8(sectionBody("98"));
			},
		);
		const doc = extractAxHwpDocument(bytes);
		expect(doc.paragraphs).toEqual(["제목 10"]);
		expect(doc.tables).toHaveLength(1);
	});

	it("ignores manifest section items that the spine does not list", () => {
		const entries = unzipSync(fixture("career-notice-original.hwpx"));
		entries["Contents/section1.xml"] = strToU8(sectionBody("55"));
		entries[HPF] = strToU8(
			hpfWith(
				[
					manifestItem("header", "Contents/header.xml"),
					manifestItem("section0", "Contents/section0.xml"),
					manifestItem("section1", "Contents/section1.xml"),
				],
				["header", "section0"],
			),
		);
		expect(extractAxHwpDocument(zipSync(entries)).paragraphs).toEqual([TITLE]);
	});

	it("fills multiple sections in the declared spine order and keeps unreferenced entries", () => {
		const stray = strToU8(sectionBody("99"));
		const bytes = spinePackage(
			[
				{ href: "Contents/section0.xml", label: "10", id: "a" },
				{ href: "Contents/section1.xml", label: "11", id: "b" },
			],
			["header", "b", "a"],
			(entries) => {
				entries["Contents/section9.xml"] = stray;
			},
		);
		const filled = fillAxHwpxFromMarkdown(bytes, approvedFor(["31", "30"]));
		expect(filled.replacements).toBe(4);
		const doc = extractAxHwpDocument(filled.bytes);
		expect(doc.paragraphs).toEqual(["제목 31", "제목 30"]);
		const entries = unzipSync(filled.bytes);
		expect(strFromU8(entries["Contents/section1.xml"])).toContain("제목 31");
		expect(strFromU8(entries["Contents/section0.xml"])).toContain("제목 30");
		expect(entries["Contents/section9.xml"]).toEqual(stray);
		expect(() => fillAxHwpxFromMarkdown(bytes, approvedFor(["30", "31"])).bytes).not.toThrow();
		expect(fillAxHwpxFromMarkdown(bytes, approvedFor(["30", "31"])).replacements).toBe(4);
	});

	it.each(BROKEN_FORMS)("reports a broken body reference as unsupported: %s", (_name, build) => {
		const broken = build();
		expect(() => extractAxHwpDocument(broken)).toThrow(/ax_hwp_unsupported/);
		expect(() => fillAxHwpxFromMarkdown(broken, fixtureText("career-notice-review-copy.md"))).toThrow(
			/ax_hwp_unsupported/,
		);
	});
});

describe("ax-hwpx broken body reference through the general tool path", () => {
	let fs: ReturnType<typeof createMemoryWebFs>;

	beforeEach(() => {
		fs = createMemoryWebFs();
		setWebFsForTests(fs);
	});

	afterEach(() => {
		setWebFsForTests(null);
	});

	it.each(BROKEN_FORMS)("fails the fill, creates no submission and keeps stored files: %s", async (_name, build) => {
		const broken = build();
		const template = await uploadAxFile("끊긴양식.hwpx", broken, "docs", undefined, fs);
		const good = await uploadAxFile("정상양식.hwpx", fixture("career-notice-original.hwpx"), "docs", undefined, fs);
		await writeAxDoc("work/docs/승인본.md", fixtureText("career-notice-review-copy.md"), fs);
		const first = await executeAxTool(
			"skill_ax_hwpx_fill",
			{ templatePath: good.path, markdownPath: "work/docs/승인본.md", outputPath: "work/docs/기존제출.hwpx" },
			{ fs },
		);
		expect(first.isError).toBeUndefined();
		const keptBefore = (await readAxFileBytes("work/docs/기존제출.hwpx", fs))?.bytes;
		const filesBefore = Object.keys(fs.snapshot()).sort();

		const res = await executeAxTool(
			"skill_ax_hwpx_fill",
			{ templatePath: template.path, markdownPath: "work/docs/승인본.md", outputPath: "work/docs/제출본.hwpx" },
			{ fs },
		);
		expect(res.isError).toBe(true);
		expect(res.output).toMatch(/ax_hwp_unsupported/);
		expect(await readAxFileBytes("work/docs/제출본.hwpx", fs)).toBeNull();
		expect(Object.keys(fs.snapshot()).sort()).toEqual(filesBefore);
		expect((await readAxFileBytes(template.path, fs))?.bytes).toEqual(broken);
		expect((await readAxFileBytes("work/docs/기존제출.hwpx", fs))?.bytes).toEqual(keptBefore);

		const overExisting = await executeAxTool(
			"skill_ax_hwpx_fill",
			{ templatePath: template.path, markdownPath: "work/docs/승인본.md", outputPath: "work/docs/기존제출.hwpx" },
			{ fs },
		);
		expect(overExisting.isError).toBe(true);
		expect((await readAxFileBytes("work/docs/기존제출.hwpx", fs))?.bytes).toEqual(keptBefore);
	});

	it.each(BROKEN_FORMS)("reports the read tools as failed for a broken form: %s", async (_name, build) => {
		const template = await uploadAxFile("끊긴양식.hwpx", build(), "docs", undefined, fs);
		for (const tool of ["skill_ax_hwp_read", "skill_ax_doc_read"]) {
			const res = await executeAxTool(tool, { path: template.path }, { fs });
			expect(res.isError).toBe(true);
			expect(res.output).toMatch(/ax_hwp_unsupported/);
		}
	});
});

describe("ax-hwp E2E wiring: unified work/ paths & template-optional OWPML HWPX generation", () => {
	let fs: ReturnType<typeof createMemoryWebFs>;

	beforeEach(() => {
		fs = createMemoryWebFs();
		setWebFsForTests(fs);
	});

	afterEach(() => {
		setWebFsForTests(null);
	});

	it("exposes work/<file>.hwp in listAxFiles, skill_ax_hwp_read, skill_ax_doc_read, and rejects dotfiles/traversal", async () => {
		const storeMod = (await import("../ax-store")) as typeof import("../ax-store") & {
			AX_WORK_DIR?: string;
		};
		expect(storeMod.AX_WORK_DIR).toBe("work");

		const { webAdkOpfsPath } = await import(
			"../../../lib/web-runtime/web-adk-path"
		);
		await fs.writeBytes(
			webAdkOpfsPath("work/career-notice-original.hwp"),
			fixture("career-notice-original.hwp"),
		);
		await storeMod.writeAxDoc("work/docs/memo.md", "# 메모\n내용", fs);
		await storeMod.writeAxDoc("work/vibe/demo.html", "<h1>demo</h1>", fs);

		const docsOnly = await storeMod.listAxFiles("docs", undefined, fs);
		const docPaths = docsOnly.map((e) => e.path);
		expect(docPaths).toContain("work/career-notice-original.hwp");
		expect(docPaths).toContain("work/docs/memo.md");
		expect(docPaths).not.toContain("work/vibe/demo.html");
		expect(new Set(docPaths).size).toBe(docPaths.length);

		const allFiles = await storeMod.listAxFiles("all", undefined, fs);
		const allPaths = allFiles.map((e) => e.path);
		expect(allPaths).toContain("work/career-notice-original.hwp");
		expect(allPaths).toContain("work/docs/memo.md");
		expect(allPaths).toContain("work/vibe/demo.html");
		expect(new Set(allPaths).size).toBe(allPaths.length);

		const hwpRead = await executeAxTool(
			"skill_ax_hwp_read",
			{ path: "work/career-notice-original.hwp" },
			{ fs },
		);
		expect(hwpRead.isError).toBeUndefined();
		const parsed = JSON.parse(hwpRead.output) as { kind: string; markdown: string };
		expect(parsed.kind).toBe("hwp5");
		expect(parsed.markdown).toBe(fixtureText("career-notice-original.md"));

		const docRead = await executeAxTool(
			"skill_ax_doc_read",
			{ path: "work/career-notice-original.hwp" },
			{ fs },
		);
		expect(docRead.isError).toBeUndefined();
		expect(docRead.output).toBe(fixtureText("career-notice-original.md"));

		// Still blocks traversal / dotfiles / paths outside work/, projects/, ax/
		await expect(storeMod.readAxDoc("work/.env", fs)).rejects.toThrow(/ax_invalid_path/);
		await expect(storeMod.readAxDoc("../secret.md", fs)).rejects.toThrow(/ax_invalid_path/);
		await expect(storeMod.readAxDoc("/etc/passwd", fs)).rejects.toThrow(/ax_invalid_path/);
		await expect(storeMod.readAxDoc("secrets/token.txt", fs)).rejects.toThrow(/ax_invalid_path/);
	});

	it("generates valid OWPML .hwpx from Markdown via createHwpxFromMarkdown and skill_ax_hwpx_fill without template or with .hwp source", async () => {
		const hwpMod = (await import("../ax-hwp")) as typeof import("../ax-hwp") & {
			createHwpxFromMarkdown?: (markdown: string) => { bytes: Uint8Array; replacements: number };
		};
		expect(typeof hwpMod.createHwpxFromMarkdown).toBe("function");

		const md = [
			"# 2026 진로 체험 안내문",
			"",
			"승인된 본문 첫 번째 문단입니다.",
			"",
			"승인된 본문 두 번째 문단입니다.",
			"",
			"| 항목 | 내용 | 비고 |",
			"| --- | --- | --- |",
			"| 대상 | 전교생 | 필수 |",
			"| 마감일 | 2026-12-20 | 변경됨 |",
		].join("\n");

		const generated = hwpMod.createHwpxFromMarkdown!(md);
		const roundTrip = extractAxHwpDocument(generated.bytes);
		expect(roundTrip.kind).toBe("hwpx");
		expect(roundTrip.paragraphs).toEqual([
			"2026 진로 체험 안내문",
			"승인된 본문 첫 번째 문단입니다.",
			"승인된 본문 두 번째 문단입니다.",
		]);
		expect(roundTrip.tables[0]).toEqual([
			["항목", "내용", "비고"],
			["대상", "전교생", "필수"],
			["마감일", "2026-12-20", "변경됨"],
		]);

		// skill_ax_hwpx_fill WITHOUT templatePath
		await writeAxDoc("work/docs/new-doc.md", md, fs);
		const noTplRes = await executeAxTool(
			"skill_ax_hwpx_fill",
			{
				markdownPath: "work/docs/new-doc.md",
				outputPath: "work/docs/new-doc.hwpx",
			},
			{ fs },
		);
		expect(noTplRes.isError).toBeUndefined();
		const noTplBytes = (await readAxFileBytes("work/docs/new-doc.hwpx", fs))?.bytes;
		expect(noTplBytes).toBeDefined();
		expect(extractAxHwpDocument(noTplBytes!).paragraphs).toContain("2026 진로 체험 안내문");

		// skill_ax_hwpx_fill WITH .hwp original in work/ as templatePath
		const { webAdkOpfsPath } = await import(
			"../../../lib/web-runtime/web-adk-path"
		);
		await fs.writeBytes(
			webAdkOpfsPath("work/career-notice-original.hwp"),
			fixture("career-notice-original.hwp"),
		);
		const fromHwpRes = await executeAxTool(
			"skill_ax_hwpx_fill",
			{
				templatePath: "work/career-notice-original.hwp",
				markdownPath: "work/docs/new-doc.md",
				outputPath: "work/career-notice-final.hwpx",
			},
			{ fs },
		);
		expect(fromHwpRes.isError).toBeUndefined();
		const fromHwpBytes = (await readAxFileBytes("work/career-notice-final.hwpx", fs))?.bytes;
		expect(fromHwpBytes).toBeDefined();
		expect(extractAxHwpDocument(fromHwpBytes!).tables[0]).toEqual([
			["항목", "내용", "비고"],
			["대상", "전교생", "필수"],
			["마감일", "2026-12-20", "변경됨"],
		]);

		// skill_ax_hwpx_fill WITH valid .hwpx template but different paragraph/table count falls back cleanly
		await uploadAxFile("form.hwpx", fixture("career-notice-original.hwpx"), "docs", undefined, fs);
		const fallbackRes = await executeAxTool(
			"skill_ax_hwpx_fill",
			{
				templatePath: "work/docs/form.hwpx",
				markdownPath: "work/docs/new-doc.md",
				outputPath: "work/docs/fallback-out.hwpx",
			},
			{ fs },
		);
		expect(fallbackRes.isError).toBeUndefined();
		const fallbackBytes = (await readAxFileBytes("work/docs/fallback-out.hwpx", fs))?.bytes;
		expect(extractAxHwpDocument(fallbackBytes!).paragraphs).toEqual([
			"2026 진로 체험 안내문",
			"승인된 본문 첫 번째 문단입니다.",
			"승인된 본문 두 번째 문단입니다.",
		]);

		// Still fails closed on unknown binary template
		await fs.writeBytes(webAdkOpfsPath("work/docs/not-hwp.bin"), strToU8("random-bytes"));
		const badRes = await executeAxTool(
			"skill_ax_hwpx_fill",
			{
				templatePath: "work/docs/not-hwp.bin",
				markdownPath: "work/docs/new-doc.md",
				outputPath: "work/docs/should-not-exist.hwpx",
			},
			{ fs },
		);
		expect(badRes.isError).toBe(true);
		expect(badRes.output).toMatch(/ax_hwp_unsupported/);
		expect(await readAxFileBytes("work/docs/should-not-exist.hwpx", fs)).toBeNull();
	});

	it("emits Hancom Hangul compliant header.xml and section0.xml (no 0% text shrink) with round-trip fill compatibility", () => {
		const md = [
			"# 독서토론동아리 운영계획서",
			"",
			"확정된 대안 A 예산안 기준 계획서입니다.",
			"",
			"| 항목 | 산출근거 | 금액 |",
			"| --- | --- | --- |",
			"| 도서구입비 | 10권 x 15,000원 | 150,000원 |",
			"| 다과비 | 5회 x 20,000원 | 100,000원 |",
		].join("\n");

		const generated = createHwpxFromMarkdown(md);
		const entries = unzipSync(generated.bytes);
		const headerXml = strFromU8(entries["Contents/header.xml"]);
		const sectionXml = strFromU8(entries["Contents/section0.xml"]);

		// 1. All 7 OWPML fontface languages registered
		expect(headerXml).toContain('<hh:fontfaces itemCnt="7">');
		for (const lang of [
			"HANGUL",
			"LATIN",
			"HANJA",
			"JAPANESE",
			"OTHER",
			"SYMBOL",
			"USER",
		]) {
			expect(headerXml).toMatch(new RegExp(`<hh:fontface\\s+lang="${lang}"`));
		}

		// 2. charPr id="0" must NOT be self-closing and must include fontRef/ratio/spacing/relSz/offset
		const charPrMatch = headerXml.match(
			/<hh:charPr\b[^>]*\bid="0"[^>]*>([\s\S]*?)<\/hh:charPr>/,
		);
		expect(charPrMatch).not.toBeNull();
		const charPrBody = charPrMatch![1];
		expect(charPrBody).toContain(
			'<hh:fontRef hangul="0" latin="0" hanja="0" japanese="0" other="0" symbol="0" user="0"/>',
		);
		expect(charPrBody).toContain(
			'<hh:ratio hangul="100" latin="100" hanja="100" japanese="100" other="100" symbol="100" user="100"/>',
		);
		expect(charPrBody).toContain(
			'<hh:spacing hangul="0" latin="0" hanja="0" japanese="0" other="0" symbol="0" user="0"/>',
		);
		expect(charPrBody).toContain(
			'<hh:relSz hangul="100" latin="100" hanja="100" japanese="100" other="100" symbol="100" user="100"/>',
		);
		expect(charPrBody).toContain(
			'<hh:offset hangul="0" latin="0" hanja="0" japanese="0" other="0" symbol="0" user="0"/>',
		);

		// 3. paraPr id="0" must include align, lineSpacing 160%, and margin
		const paraPrMatch = headerXml.match(
			/<hh:paraPr\b[^>]*\bid="0"[^>]*>([\s\S]*?)<\/hh:paraPr>/,
		);
		expect(paraPrMatch).not.toBeNull();
		const paraPrBody = paraPrMatch![1];
		expect(paraPrBody).toContain(
			'<hh:align horizontal="JUSTIFY" vertical="BASELINE"/>',
		);
		expect(paraPrBody).toContain(
			'<hh:lineSpacing type="PERCENT" value="160" unit="HWPUNIT"/>',
		);
		expect(paraPrBody).toMatch(/<hh:margin>[\s\S]*?<\/hh:margin>/);

		// 4. borderFill id="1" (default none) and id="2" (0.12 mm solid table border)
		expect(headerXml).toContain('<hh:borderFills itemCnt="2">');
		const bf1Match = headerXml.match(
			/<hh:borderFill\b[^>]*\bid="1"[^>]*>([\s\S]*?)<\/hh:borderFill>/,
		);
		const bf2Match = headerXml.match(
			/<hh:borderFill\b[^>]*\bid="2"[^>]*>([\s\S]*?)<\/hh:borderFill>/,
		);
		expect(bf1Match).not.toBeNull();
		expect(bf2Match).not.toBeNull();
		expect(bf1Match![1]).toContain('<hh:leftBorder type="NONE"');
		for (const side of [
			"leftBorder",
			"rightBorder",
			"topBorder",
			"bottomBorder",
		]) {
			expect(bf2Match![1]).toContain(
				`<hh:${side} type="SOLID" width="0.12 mm" color="#000000"/>`,
			);
		}

		// 5. section0.xml first paragraph has secPr with A4 width="59528" height="84188" & margins
		const firstParaMatch = sectionXml.match(/<hp:p\b[^>]*>([\s\S]*?)<\/hp:p>/);
		expect(firstParaMatch).not.toBeNull();
		expect(firstParaMatch![1]).toContain("<hp:secPr");
		expect(firstParaMatch![1]).toMatch(
			/<hp:pagePr\b[^>]*\bwidth="59528"[^>]*\bheight="84188"/,
		);
		expect(firstParaMatch![1]).toMatch(
			/<hp:margin\b[^>]*\bleft="\d+"[^>]*\bright="\d+"[^>]*\btop="\d+"[^>]*\bbottom="\d+"/,
		);

		// 6. Table and cells reference borderFillIDRef="2" and cellSz sums match tbl sz
		expect(sectionXml).toMatch(/<hp:tbl\b[^>]*\bborderFillIDRef="2"/);
		const cellRefs = [...sectionXml.matchAll(/<hp:tc\b[^>]*\bborderFillIDRef="(\d+)"/g)].map(
			(m) => m[1],
		);
		expect(cellRefs.length).toBe(9);
		expect(cellRefs.every((id) => id === "2")).toBe(true);

		const tblSzMatch = sectionXml.match(
			/<hp:sz\b[^>]*\bwidth="(\d+)"[^>]*\bheight="(\d+)"/,
		);
		expect(tblSzMatch).not.toBeNull();
		const tblWidth = Number(tblSzMatch![1]);
		const tblHeight = Number(tblSzMatch![2]);
		const firstRowMatch = sectionXml.match(/<hp:tr>([\s\S]*?)<\/hp:tr>/);
		expect(firstRowMatch).not.toBeNull();
		const rowCellWidths = [
			...firstRowMatch![1].matchAll(/<hp:cellSz\s+width="(\d+)"\s+height="(\d+)"\/>/g),
		].map((m) => ({ w: Number(m[1]), h: Number(m[2]) }));
		expect(rowCellWidths.length).toBe(3);
		expect(rowCellWidths.reduce((sum, c) => sum + c.w, 0)).toBe(tblWidth);
		expect(rowCellWidths[0].h * 3).toBe(tblHeight);

		// 7. Round-trip extraction and template fill preserve content and XML structure
		const extracted = extractAxHwpDocument(generated.bytes);
		expect(extracted.paragraphs).toEqual([
			"독서토론동아리 운영계획서",
			"확정된 대안 A 예산안 기준 계획서입니다.",
		]);
		expect(extracted.tables[0]).toEqual([
			["항목", "산출근거", "금액"],
			["도서구입비", "10권 x 15,000원", "150,000원"],
			["다과비", "5회 x 20,000원", "100,000원"],
		]);

		const updatedMd = md.replace("150,000원", "180,000원");
		const refilled = fillAxHwpxFromMarkdown(generated.bytes, updatedMd);
		expect(refilled.replacements).toBe(1);
		expect(extractAxHwpDocument(refilled.bytes).tables[0][1][2]).toBe("180,000원");
	});

	it("emits Hangul 2018-2022 compatible version.xml (OWPML 1.4 / major 5.0.5 / appVersion 11)", () => {
		const generated = createHwpxFromMarkdown("# 버전 호환 테스트\n\n본문입니다.");
		const entries = unzipSync(generated.bytes);
		const versionXml = strFromU8(entries["version.xml"]);
		expect(versionXml).toContain('major="5"');
		expect(versionXml).toContain('minor="0"');
		expect(versionXml).toContain('micro="5"');
		expect(versionXml).toContain('buildNumber="0"');
		expect(versionXml).toContain('os="1"');
		expect(versionXml).toContain('xmlVersion="1.4"');
		expect(versionXml).toContain('application="Hancom Office Hangul"');
		expect(versionXml).toContain('appVersion="11, 0, 0, 2129"');
	});

	describe("patchHwpxTemplate & skill_ax_hwpx_fill replacements mode", () => {
		it("patches body paragraphs and table cells while preserving header.xml and style refs 100%", () => {
			const original = fixture("career-notice-original.hwpx");
			const origEntries = unzipSync(original);
			const origSection = strFromU8(origEntries["Contents/section0.xml"]);

			const patched = patchHwpxTemplate(original, [
				{ find: "(실습용)", replace: "(확정)" },
				{ find: "2026-12-07", replace: "2026-12-25" },
				{ find: "무료", replace: "무료 (간식 & 교재 포함 <확정>)" },
				{ find: "존재하지-않는-문자열", replace: "무시됨" },
			]);

			expect(patched.replacements).toBe(3);
			expect(patched.matchedFinds).toEqual(["(실습용)", "2026-12-07", "무료"]);
			expect(patched.unmatchedFinds).toEqual(["존재하지-않는-문자열"]);

			// Output must pass strict package validation
			expect(() => validateHwpxPackage(patched.bytes)).not.toThrow();

			// header.xml must be 100% byte-for-byte identical
			const outEntries = unzipSync(patched.bytes);
			expect(Buffer.from(outEntries["Contents/header.xml"]).equals(Buffer.from(origEntries["Contents/header.xml"]))).toBe(true);
			expect(strFromU8(outEntries.mimetype)).toBe("application/hwp+zip");

			// Style attributes (paraPrIDRef / charPrIDRef / borderFillIDRef) must be preserved
			const outSection = strFromU8(outEntries["Contents/section0.xml"]);
			const origParaRefs = [...origSection.matchAll(/paraPrIDRef="(\d+)"/g)].map((m) => m[1]);
			const outParaRefs = [...outSection.matchAll(/paraPrIDRef="(\d+)"/g)].map((m) => m[1]);
			expect(outParaRefs).toEqual(origParaRefs);

			const origCharRefs = [...origSection.matchAll(/charPrIDRef="(\d+)"/g)].map((m) => m[1]);
			const outCharRefs = [...outSection.matchAll(/charPrIDRef="(\d+)"/g)].map((m) => m[1]);
			expect(outCharRefs).toEqual(origCharRefs);

			// Extracted text reflects patched values including XML-escaped characters
			const extracted = extractAxHwpDocument(patched.bytes);
			expect(extracted.paragraphs[0]).toBe("지역 진로체험 프로그램 공지 (확정)");
			expect(extracted.tables[0][2][1]).toBe("2026-12-25");
			expect(extracted.tables[0][3][1]).toBe("무료 (간식 & 교재 포함 <확정>)");
		});

		it("throws hwpx_replace_no_match when no replacement matches instead of silently copying", () => {
			const original = fixture("career-notice-original.hwpx");
			expect(() =>
				patchHwpxTemplate(original, [
					{ find: "절대-없는-텍스트-XYZ", replace: "변경값" },
				]),
			).toThrow(/hwpx_replace_no_match/);
		});

		it("rejects empty replacements, empty find, and XML-forbidden control characters", () => {
			const original = fixture("career-notice-original.hwpx");
			expect(() => patchHwpxTemplate(original, [])).toThrow(/ax_hwp_unsupported/);
			expect(() =>
				patchHwpxTemplate(original, [{ find: "", replace: "abc" }]),
			).toThrow(/ax_hwp_unsupported/);
			expect(() =>
				patchHwpxTemplate(original, [{ find: "무료", replace: "bad\u0000char" }]),
			).toThrow(/ax_hwp_unsupported/);
		});

		it("exposes replacements schema in skill_ax_hwpx_fill and executes template_patch mode via executeAxTool", async () => {
			const spec = AX_DASHBOARD_TOOLS.find((t) => t.name === "skill_ax_hwpx_fill");
			expect(spec).toBeDefined();
			expect(spec?.parameters.required).toEqual(["outputPath"]);
			expect(spec?.parameters.properties).toHaveProperty("replacements");
			expect(spec?.description).toContain("replacements");

			const memFs = createMemoryWebFs();
			setWebFsForTests(memFs);
			const original = fixture("career-notice-original.hwpx");
			await uploadAxFile("template.hwpx", original, "docs", undefined, memFs);

			const res = await executeAxTool(
				"skill_ax_hwpx_fill",
				{
					templatePath: "work/docs/template.hwpx",
					outputPath: "work/docs/patched.hwpx",
					replacements: [
						{ find: "2026-12-07", replace: "2026-12-31" },
						{ find: "없는항목", replace: "x" },
					],
				},
				{ fs: memFs },
			);
			expect(res.isError).toBeFalsy();
			const payload = JSON.parse(res.output);
			expect(payload.ok).toBe(true);
			expect(payload.mode).toBe("template_patch");
			expect(payload.path).toBe("work/docs/patched.hwpx");
			expect(payload.replacements).toBe(1);
			expect(payload.matchedFinds).toEqual(["2026-12-07"]);
			expect(payload.unmatchedFinds).toEqual(["없는항목"]);

			const saved = await readAxFileBytes("work/docs/patched.hwpx", memFs);
			expect(saved).not.toBeNull();
			expect(extractAxHwpDocument(saved!.bytes).tables[0][2][1]).toBe("2026-12-31");

			// Original header.xml preserved byte-for-byte
			const origHeader = unzipSync(original)["Contents/header.xml"];
			const savedHeader = unzipSync(saved!.bytes)["Contents/header.xml"];
			expect(Buffer.from(savedHeader).equals(Buffer.from(origHeader))).toBe(true);

			// Missing templatePath with replacements must error
			const missingTpl = await executeAxTool(
				"skill_ax_hwpx_fill",
				{
					outputPath: "work/docs/patched2.hwpx",
					replacements: [{ find: "무료", replace: "유료" }],
				},
				{ fs: memFs },
			);
			expect(missingTpl.isError).toBe(true);
		});

		it("accepts parameter aliases (sourcePath/output/edits, inputPath/targetPath/changes, template/destPath/replaceMap, JSON-stringified replacements)", async () => {
			const memFs = createMemoryWebFs();
			setWebFsForTests(memFs);
			const original = fixture("career-notice-original.hwpx");
			await uploadAxFile("template.hwpx", original, "docs", undefined, memFs);

			// 1. sourcePath + output + edits with { from, to } (and numeric value)
			const r1 = await executeAxTool(
				"skill_ax_hwpx_fill",
				{
					sourcePath: "work/docs/template.hwpx",
					output: "work/docs/alias-edits.hwpx",
					edits: [
						{ from: "2026-12-07", to: "2026-12-20" },
						{ from: "무료", to: 5000 },
					],
				},
				{ fs: memFs },
			);
			expect(r1.isError).toBeFalsy();
			const p1 = JSON.parse(r1.output);
			expect(p1.mode).toBe("template_patch");
			expect(p1.replacements).toBe(2);
			const saved1 = await readAxFileBytes("work/docs/alias-edits.hwpx", memFs);
			expect(extractAxHwpDocument(saved1!.bytes).tables[0][2][1]).toBe("2026-12-20");
			expect(extractAxHwpDocument(saved1!.bytes).tables[0][3][1]).toBe("5000");

			// 2. inputPath + targetPath + changes with { old, new }, { search, replace }, { target, replacement }, { before, after }
			const r2 = await executeAxTool(
				"skill_ax_hwpx_fill",
				{
					inputPath: "work/docs/template.hwpx",
					targetPath: "work/docs/alias-changes.hwpx",
					changes: [
						{ old: "(실습용)", new: "(최종)" },
						{ search: "2026-12-07", replace: "2026-12-21" },
						{ target: "무료", replacement: "10,000원" },
						{ before: "존재하지않음", after: "무시" },
					],
				},
				{ fs: memFs },
			);
			expect(r2.isError).toBeFalsy();
			const p2 = JSON.parse(r2.output);
			expect(p2.replacements).toBe(3);
			const saved2 = await readAxFileBytes("work/docs/alias-changes.hwpx", memFs);
			const ext2 = extractAxHwpDocument(saved2!.bytes);
			expect(ext2.paragraphs[0]).toBe("지역 진로체험 프로그램 공지 (최종)");
			expect(ext2.tables[0][2][1]).toBe("2026-12-21");
			expect(ext2.tables[0][3][1]).toBe("10,000원");

			// 3. template + destPath + replaceMap plain object map (empty key ignored, number allowed)
			const r3 = await executeAxTool(
				"skill_ax_hwpx_fill",
				{
					template: "work/docs/template.hwpx",
					destPath: "work/docs/alias-map.hwpx",
					replaceMap: {
						"": "ignored",
						"2026-12-07": "2026-12-22",
						"무료": 0,
					},
				},
				{ fs: memFs },
			);
			expect(r3.isError).toBeFalsy();
			const saved3 = await readAxFileBytes("work/docs/alias-map.hwpx", memFs);
			expect(extractAxHwpDocument(saved3!.bytes).tables[0][2][1]).toBe("2026-12-22");
			expect(extractAxHwpDocument(saved3!.bytes).tables[0][3][1]).toBe("0");

			// 4. originalPath + outputPath + JSON-stringified replacements array
			const r4 = await executeAxTool(
				"skill_ax_hwpx_fill",
				{
					originalPath: "work/docs/template.hwpx",
					outputPath: "work/docs/alias-json-str.hwpx",
					replacements: JSON.stringify([{ find: "2026-12-07", replace: "2026-12-23" }]),
				},
				{ fs: memFs },
			);
			expect(r4.isError).toBeFalsy();
			const saved4 = await readAxFileBytes("work/docs/alias-json-str.hwpx", memFs);
			expect(extractAxHwpDocument(saved4!.bytes).tables[0][2][1]).toBe("2026-12-23");

			// 5. JSON-stringified object map
			const r5 = await executeAxTool(
				"skill_ax_hwpx_fill",
				{
					templatePath: "work/docs/template.hwpx",
					outputPath: "work/docs/alias-json-map.hwpx",
					replacements: JSON.stringify({ "2026-12-07": "2026-12-24" }),
				},
				{ fs: memFs },
			);
			expect(r5.isError).toBeFalsy();
			const saved5 = await readAxFileBytes("work/docs/alias-json-map.hwpx", memFs);
			expect(extractAxHwpDocument(saved5!.bytes).tables[0][2][1]).toBe("2026-12-24");
		});

		it("rejects non-.hwpx templatePath (e.g. .xlsx/.md) with actionable JSON example and preserves overwrite/path guards", async () => {
			const memFs = createMemoryWebFs();
			setWebFsForTests(memFs);
			const original = fixture("career-notice-original.hwpx");
			await uploadAxFile("template.hwpx", original, "docs", undefined, memFs);

			// .xlsx passed as templatePath
			const xlsxRes = await executeAxTool(
				"skill_ax_hwpx_fill",
				{
					templatePath: "work/docs/budget.xlsx",
					outputPath: "work/docs/out.hwpx",
					replacements: [{ find: "A", replace: "B" }],
				},
				{ fs: memFs },
			);
			expect(xlsxRes.isError).toBe(true);
			expect(xlsxRes.output).toContain(".hwpx");
			expect(xlsxRes.output).toContain('"templatePath"');
			expect(xlsxRes.output).toContain('"replacements"');

			// .md passed as templatePath
			const mdRes = await executeAxTool(
				"skill_ax_hwpx_fill",
				{
					templatePath: "work/docs/draft.md",
					outputPath: "work/docs/out2.hwpx",
					replacements: [{ find: "A", replace: "B" }],
				},
				{ fs: memFs },
			);
			expect(mdRes.isError).toBe(true);
			expect(mdRes.output).toContain(".hwpx");
			expect(mdRes.output).toContain('"templatePath"');

			// Missing outputPath / bad replacements / missing markdownPath include JSON example
			const noOut = await executeAxTool("skill_ax_hwpx_fill", {}, { fs: memFs });
			expect(noOut.isError).toBe(true);
			expect(noOut.output).toContain('"outputPath"');

			const badRep = await executeAxTool(
				"skill_ax_hwpx_fill",
				{
					templatePath: "work/docs/template.hwpx",
					outputPath: "work/docs/out3.hwpx",
					replacements: "not-valid-json",
				},
				{ fs: memFs },
			);
			expect(badRep.isError).toBe(true);
			expect(badRep.output).toContain('"find"');
			expect(badRep.output).toContain('"replace"');

			const noMode = await executeAxTool(
				"skill_ax_hwpx_fill",
				{ outputPath: "work/docs/out4.hwpx" },
				{ fs: memFs },
			);
			expect(noMode.isError).toBe(true);
			expect(noMode.output).toContain('"markdownPath"');
			expect(noMode.output).toContain('"replacements"');

			// Overwrite protection (ax_hwpx_output_exists) still enforced
			const overwriteRes = await executeAxTool(
				"skill_ax_hwpx_fill",
				{
					templatePath: "work/docs/template.hwpx",
					outputPath: "work/docs/template.hwpx",
					replacements: [{ find: "무료", replace: "유료" }],
				},
				{ fs: memFs },
			);
			expect(overwriteRes.isError).toBe(true);
			expect(overwriteRes.output).toContain("ax_hwpx_output_exists");

			// Path traversal still rejected by validateAxRelativePath
			const traversalRes = await executeAxTool(
				"skill_ax_hwpx_fill",
				{
					templatePath: "work/docs/../../etc/passwd.hwpx",
					outputPath: "work/docs/out5.hwpx",
					replacements: [{ find: "무료", replace: "유료" }],
				},
				{ fs: memFs },
			);
			expect(traversalRes.isError).toBe(true);
		});

		it("strips stale <hp:linesegarray> when shortening a paragraph so no out-of-bounds textpos remains", () => {
			const longText =
				"4. 구성 인원: 학부모회 회원 35명 (1~6학년 학부모 희망자 전원 참여, 회장 1명·총무 1명·리더 6명 포함)";
			const shortText = "4. 구성 인원: 학부모회 회원 16명";
			const staleLineSegArray =
				'<hp:linesegarray><hp:lineseg textpos="0" vertpos="22400" vertsize="1000" textheight="1000" baseline="850" spacing="600" horzpos="0" horzsize="42520" flags="393216"/><hp:lineseg textpos="57" vertpos="24000" vertsize="1000" textheight="1000" baseline="850" spacing="600" horzpos="0" horzsize="42520" flags="393216"/></hp:linesegarray>';

			const templateWithLineSeg = changeSection((xml) =>
				xml
					.replace(
						`<hp:t>${TITLE}</hp:t></hp:run></hp:p>`,
						`<hp:t>${longText}</hp:t></hp:run>${staleLineSegArray}</hp:p>`,
					)
					.replace(
						"<hp:t>무료</hp:t></hp:run></hp:p>",
						"<hp:t>무료</hp:t></hp:run><hp:linesegarray/></hp:p>",
					),
			);
			const origEntries = unzipSync(templateWithLineSeg);
			const origSection = strFromU8(origEntries["Contents/section0.xml"]);
			expect(origSection).toContain('textpos="57"');
			expect(origSection).toContain("<hp:linesegarray/>");

			const patched = patchHwpxTemplate(templateWithLineSeg, [
				{ find: longText, replace: shortText },
			]);
			expect(patched.replacements).toBe(1);
			expect(() => validateHwpxPackage(patched.bytes)).not.toThrow();

			const outEntries = unzipSync(patched.bytes);
			const outSection = strFromU8(outEntries["Contents/section0.xml"]);

			// Stale paired and self-closing <hp:linesegarray> must be removed
			expect(outSection).not.toMatch(/<hp:linesegarray\b/);

			// Zero out-of-bounds textpos across every leaf <hp:p>
			const leafParagraphs = [
				...outSection.matchAll(/<hp:p\b[^>]*>((?:(?!<\/?hp:p\b)[\s\S])*?)<\/hp:p>/g),
			];
			let outOfBoundsCount = 0;
			for (const [, inner] of leafParagraphs) {
				const text = [...inner.matchAll(/<hp:t[^>]*>([\s\S]*?)<\/hp:t>/g)]
					.map((m) => m[1])
					.join("");
				for (const tpMatch of inner.matchAll(/<hp:lineseg\b[^>]*\btextpos="(\d+)"/g)) {
					if (Number(tpMatch[1]) > text.length) outOfBoundsCount += 1;
				}
			}
			expect(outOfBoundsCount).toBe(0);

			// Tables and header.xml must remain intact
			expect((outSection.match(/<hp:tbl\b/g) ?? []).length).toBe(
				(origSection.match(/<hp:tbl\b/g) ?? []).length,
			);
			expect(
				Buffer.from(outEntries["Contents/header.xml"]).equals(
					Buffer.from(origEntries["Contents/header.xml"]),
				),
			).toBe(true);
			expect(extractAxHwpDocument(patched.bytes).paragraphs[0]).toBe(shortText);
		});
	});
});
