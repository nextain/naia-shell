import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import { describe, expect, it, vi } from "vitest";
import { buildVivariCodexDeveloperInstructions } from "../../../lib/web-runtime/vivari-adk-skills";
import { createVivariWorkspaceDispatcher } from "../../../lib/web-runtime/vivari-workspace-rpc";
import { createMemoryWebFs } from "../../../lib/web-runtime/web-fs";
import {
	buildPptxFromSlides,
	buildXlsxFromSheets,
	parseDocxToMarkdown,
	parseMarkdownTablesToSheets,
	parseMarkdownToSlides,
	parsePptxToMarkdown,
	parseXlsxToMarkdown,
} from "../ax-office";
import { AX_TOOL_NAMES, AX_TOOL_SPECS } from "../ax-tool-specs";
import { executeAxTool } from "../ax-tools";

describe("ax-office pure-browser OOXML (.xlsx / .pptx)", () => {
	it("round-trips .xlsx with Korean sheet names, headers, numbers, empty cells, and special XML chars", () => {
		const bytes = buildXlsxFromSheets([
			{
				name: "2026 예산집행",
				rows: [
					["항목", "비고", "금액", "검토"],
					["인건비 & 수당", "", 1500000, "<승인>"],
					["운영비", "A > B 기준", 250000.5, null],
				],
			},
			{
				name: "요약시트",
				rows: [
					["구분", "합계"],
					["총계", 1750000.5],
				],
			},
		]);

		// ZIP magic bytes PK\x03\x04
		expect(bytes[0]).toBe(0x50);
		expect(bytes[1]).toBe(0x4b);
		expect(bytes[2]).toBe(0x03);
		expect(bytes[3]).toBe(0x04);

		const parsed = parseXlsxToMarkdown(bytes);
		expect(parsed.sheets).toHaveLength(2);
		expect(parsed.sheets[0].name).toBe("2026 예산집행");
		expect(parsed.sheets[0].rows).toEqual([
			["항목", "비고", "금액", "검토"],
			["인건비 & 수당", "", "1500000", "<승인>"],
			["운영비", "A > B 기준", "250000.5", ""],
		]);
		expect(parsed.sheets[1].name).toBe("요약시트");
		expect(parsed.sheets[1].rows).toEqual([
			["구분", "합계"],
			["총계", "1750000.5"],
		]);
		expect(parsed.markdown).toContain("## 2026 예산집행");
		expect(parsed.markdown).toContain("| 항목 | 비고 | 금액 | 검토 |");
		expect(parsed.markdown).toContain("| 인건비 & 수당 |  | 1500000 | <승인> |");
		expect(parsed.markdown).toContain("## 요약시트");
	});

	it("decodes sharedStrings, booleans, formulas cached <v>, and AA column indices without collapsing empty cells", () => {
		const xlsxBytes = zipSync({
			"xl/workbook.xml": strToU8(
				`<?xml version="1.0" encoding="UTF-8"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <sheets><sheet name="공유문자열" sheetId="1" r:id="rId1"/></sheets>
</workbook>`,
			),
			"xl/_rels/workbook.xml.rels": strToU8(
				`<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>
</Relationships>`,
			),
			"xl/sharedStrings.xml": strToU8(
				`<?xml version="1.0" encoding="UTF-8"?>
<sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" count="2" uniqueCount="2">
  <si><t>부서명</t></si>
  <si><r><t>기획</t></r><r><t>&amp;조정</t></r></si>
</sst>`,
			),
			"xl/worksheets/sheet1.xml": strToU8(
				`<?xml version="1.0" encoding="UTF-8"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <sheetData>
    <row r="1">
      <c r="A1" t="s"><v>0</v></c>
      <c r="C1" t="b"><v>1</v></c>
      <c r="D1"><f>SUM(1,2)</f><v>3</v></c>
      <c r="AA1" t="s"><v>1</v></c>
    </row>
  </sheetData>
</worksheet>`,
			),
		});

		const parsed = parseXlsxToMarkdown(xlsxBytes);
		expect(parsed.sheets).toHaveLength(1);
		expect(parsed.sheets[0].name).toBe("공유문자열");
		const row = parsed.sheets[0].rows[0];
		expect(row[0]).toBe("부서명");
		expect(row[1]).toBe("");
		expect(row[2]).toBe("TRUE");
		expect(row[3]).toBe("3");
		expect(row[26]).toBe("기획&조정");
	});

	it("round-trips .xlsx from approved Markdown via executeAxTool in OPFS", async () => {
		const fs = createMemoryWebFs();
		const approvedMd = [
			"## 분기별 실적",
			"",
			"| 분기 | 건수 | 비고 |",
			"| --- | --- | --- |",
			"| 1분기 | 42 | 정상 |",
			"| 2분기 | 58 |  |",
			"",
			"## 부서별",
			"",
			"| 부서 | 예산 |",
			"| --- | --- |",
			"| 총무과 | 1200000 |",
		].join("\n");

		const parsedSheets = parseMarkdownTablesToSheets(approvedMd);
		expect(parsedSheets).toHaveLength(2);
		expect(parsedSheets[0].rows[1][1]).toBe(42);

		const writeRes = await executeAxTool(
			"skill_ax_xlsx_write",
			{
				outputPath: "work/docs/quarterly-report.xlsx",
				markdown: approvedMd,
			},
			{ fs },
		);
		expect(writeRes.isError).toBeFalsy();
		const writePayload = JSON.parse(writeRes.output);
		expect(writePayload.ok).toBe(true);
		expect(writePayload.path).toBe("work/docs/quarterly-report.xlsx");
		expect(writePayload.bytes).toBeGreaterThan(100);

		const readRes = await executeAxTool(
			"skill_ax_xlsx_read",
			{ path: "work/docs/quarterly-report.xlsx" },
			{ fs },
		);
		expect(readRes.isError).toBeFalsy();
		const readPayload = JSON.parse(readRes.output);
		expect(readPayload.sheets).toHaveLength(2);
		expect(readPayload.sheets[0].name).toBe("분기별 실적");
		expect(readPayload.sheets[0].rows[1]).toEqual(["1분기", "42", "정상"]);
		expect(readPayload.sheets[0].rows[2]).toEqual(["2분기", "58", ""]);
		expect(readPayload.markdown).toContain("## 분기별 실적");
		expect(readPayload.markdown).toContain("## 부서별");
	});

	it("round-trips .pptx with Korean slide titles, bullets, and notes in numeric order", () => {
		const slides = Array.from({ length: 10 }, (_, idx) => ({
			title: `정책 보고 ${idx + 1}단계`,
			bullets: [`핵심 추진과제 ${idx + 1}-A & 검토`, `예산 <${(idx + 1) * 100}만원>`],
			notes: idx === 0 ? "첫 번째 슬라이드 발표자 메모" : undefined,
		}));

		const bytes = buildPptxFromSlides(slides);
		expect(bytes[0]).toBe(0x50);
		expect(bytes[1]).toBe(0x4b);

		const parsed = parsePptxToMarkdown(bytes);
		expect(parsed.slides).toHaveLength(10);
		// Verify numeric ordering (slide1..slide10, NOT slide1, slide10, slide2...)
		expect(parsed.slides.map((s) => s.index)).toEqual([
			1, 2, 3, 4, 5, 6, 7, 8, 9, 10,
		]);
		expect(parsed.slides[0].title).toBe("정책 보고 1단계");
		expect(parsed.slides[0].bullets).toEqual([
			"핵심 추진과제 1-A & 검토",
			"예산 <100만원>",
		]);
		expect(parsed.slides[0].notes).toBe("첫 번째 슬라이드 발표자 메모");
		expect(parsed.slides[9].title).toBe("정책 보고 10단계");
		expect(parsed.markdown).toContain("## 슬라이드 1: 정책 보고 1단계");
		expect(parsed.markdown).toContain("## 슬라이드 10: 정책 보고 10단계");
		expect(parsed.markdown).toContain("첫 번째 슬라이드 발표자 메모");
	});

	it("round-trips .pptx via executeAxTool in OPFS from Markdown", async () => {
		const fs = createMemoryWebFs();
		const deckMd = [
			"## 업무 추진계획",
			"- 민원 처리 기간 단축",
			"- 디지털 행정 전환",
			"",
			"## 기대 효과",
			"- 처리 속도 30% 향상",
			"> 발표자 노트: 질의응답 준비",
		].join("\n");

		const parsedInput = parseMarkdownToSlides(deckMd);
		expect(parsedInput).toHaveLength(2);

		const writeRes = await executeAxTool(
			"skill_ax_pptx_write",
			{
				outputPath: "work/docs/policy-brief.pptx",
				markdown: deckMd,
			},
			{ fs },
		);
		expect(writeRes.isError).toBeFalsy();
		const writePayload = JSON.parse(writeRes.output);
		expect(writePayload.ok).toBe(true);
		expect(writePayload.path).toBe("work/docs/policy-brief.pptx");
		expect(writePayload.bytes).toBeGreaterThan(200);

		const readRes = await executeAxTool(
			"skill_ax_pptx_read",
			{ path: "work/docs/policy-brief.pptx" },
			{ fs },
		);
		expect(readRes.isError).toBeFalsy();
		const readPayload = JSON.parse(readRes.output);
		expect(readPayload.slides).toHaveLength(2);
		expect(readPayload.slides[0].title).toBe("업무 추진계획");
		expect(readPayload.slides[0].bullets).toEqual([
			"민원 처리 기간 단축",
			"디지털 행정 전환",
		]);
		expect(readPayload.slides[1].title).toBe("기대 효과");
		expect(readPayload.slides[1].notes).toBe("질의응답 준비");
	});

	it("rejects path traversal, invalid extensions, missing workbook, and corrupt ZIP bytes cleanly", async () => {
		const fs = createMemoryWebFs();

		// Path traversal on read/write
		for (const tool of ["skill_ax_xlsx_read", "skill_ax_pptx_read"]) {
			const res = await executeAxTool(tool, { path: "../evil.xlsx" }, { fs });
			expect(res.isError).toBe(true);
		}
		for (const [tool, ext] of [
			["skill_ax_xlsx_write", ".xlsx"],
			["skill_ax_pptx_write", ".pptx"],
		] as const) {
			const traversal = await executeAxTool(
				tool,
				{ outputPath: `../evil${ext}`, markdown: "## test\n- a" },
				{ fs },
			);
			expect(traversal.isError).toBe(true);

			const badExt = await executeAxTool(
				tool,
				{ outputPath: "work/docs/wrong.txt", markdown: "## test\n- a" },
				{ fs },
			);
			expect(badExt.isError).toBe(true);
		}

		// Corrupt ZIP bytes
		await fs.writeBytes(
			"naia-adk/work/docs/corrupt.xlsx",
			new Uint8Array([0x00, 0x01, 0x02, 0x03, 0xff]),
		);
		const corruptXlsx = await executeAxTool(
			"skill_ax_xlsx_read",
			{ path: "work/docs/corrupt.xlsx" },
			{ fs },
		);
		expect(corruptXlsx.isError).toBe(true);

		await fs.writeBytes(
			"naia-adk/work/docs/corrupt.pptx",
			new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0xde, 0xad]),
		);
		const corruptPptx = await executeAxTool(
			"skill_ax_pptx_read",
			{ path: "work/docs/corrupt.pptx" },
			{ fs },
		);
		expect(corruptPptx.isError).toBe(true);

		// Valid ZIP missing xl/workbook.xml
		const noWorkbookZip = zipSync({ "hello.txt": strToU8("not an xlsx") });
		expect(() => parseXlsxToMarkdown(noWorkbookZip)).toThrow();

		// ZIP with path traversal entry
		const traversalZip = zipSync({
			"../evil.xml": strToU8("<evil/>"),
			"xl/workbook.xml": strToU8("<workbook/>"),
		});
		expect(() => parseXlsxToMarkdown(traversalZip)).toThrow();
	});

	it("registers all 4 tools and dispatches them via vivari-workspace-rpc with write approval", async () => {
		for (const name of [
			"skill_ax_xlsx_read",
			"skill_ax_xlsx_write",
			"skill_ax_pptx_read",
			"skill_ax_pptx_write",
		]) {
			expect(AX_TOOL_NAMES).toContain(name);
			expect(AX_TOOL_SPECS.some((s) => s.name === name)).toBe(true);
		}

		const fs = createMemoryWebFs();
		const denyDispatch = createVivariWorkspaceDispatcher({ fs });

		// Write tools fail closed without authorizeWrite
		const deniedXlsx = await denyDispatch({
			method: "guest/workspace",
			params: {
				id: "workspace-1",
				request: {
					operation: "ax_tool",
					tool: "skill_ax_xlsx_write",
					args: {
						outputPath: "work/docs/rpc.xlsx",
						sheets: [{ name: "Sheet1", rows: [["A"], [1]] }],
					},
				},
			},
		});
		expect(deniedXlsx).toEqual({
			method: "guest/workspaceResult",
			params: { id: "workspace-1", error: "vivari_workspace_write_denied" },
		});

		const deniedPptx = await denyDispatch({
			method: "guest/workspace",
			params: {
				id: "workspace-2",
				request: {
					operation: "ax_tool",
					tool: "skill_ax_pptx_write",
					args: {
						outputPath: "work/docs/rpc.pptx",
						slides: [{ title: "Slide 1", bullets: ["One"] }],
					},
				},
			},
		});
		expect(deniedPptx).toEqual({
			method: "guest/workspaceResult",
			params: { id: "workspace-2", error: "vivari_workspace_write_denied" },
		});

		// With approval, write + read all 4 tools via RPC
		const authorizeWrite = vi.fn(async () => true);
		const allowDispatch = createVivariWorkspaceDispatcher({
			fs,
			authorizeWrite,
		});

		const okXlsxWrite = await allowDispatch({
			method: "guest/workspace",
			params: {
				id: "workspace-3",
				request: {
					operation: "ax_tool",
					tool: "skill_ax_xlsx_write",
					args: {
						outputPath: "work/docs/rpc.xlsx",
						sheets: [{ name: "보고", rows: [["항목", "수량"], ["사과", 10]] }],
					},
				},
			},
		});
		expect(okXlsxWrite).toMatchObject({
			method: "guest/workspaceResult",
			params: { id: "workspace-3", result: { isError: false } },
		});

		const okPptxWrite = await allowDispatch({
			method: "guest/workspace",
			params: {
				id: "workspace-4",
				request: {
					operation: "ax_tool",
					tool: "skill_ax_pptx_write",
					args: {
						outputPath: "work/docs/rpc.pptx",
						slides: [{ title: "RPC 테스트", bullets: ["항목 1"] }],
					},
				},
			},
		});
		expect(okPptxWrite).toMatchObject({
			method: "guest/workspaceResult",
			params: { id: "workspace-4", result: { isError: false } },
		});
		expect(authorizeWrite).toHaveBeenCalledTimes(2);

		// Read tools succeed without authorizeWrite
		const okXlsxRead = await denyDispatch({
			method: "guest/workspace",
			params: {
				id: "workspace-5",
				request: {
					operation: "ax_tool",
					tool: "skill_ax_xlsx_read",
					args: { path: "work/docs/rpc.xlsx" },
				},
			},
		});
		expect(okXlsxRead).toMatchObject({
			method: "guest/workspaceResult",
			params: { id: "workspace-5", result: { isError: false } },
		});

		const okPptxRead = await denyDispatch({
			method: "guest/workspace",
			params: {
				id: "workspace-6",
				request: {
					operation: "ax_tool",
					tool: "skill_ax_pptx_read",
					args: { path: "work/docs/rpc.pptx" },
				},
			},
		});
		expect(okPptxRead).toMatchObject({
			method: "guest/workspaceResult",
			params: { id: "workspace-6", result: { isError: false } },
		});

		// Developer instructions mention the office workflow and new tools
		const instructions = await buildVivariCodexDeveloperInstructions(fs);
		expect(instructions).toContain("skill_ax_xlsx_read");
		expect(instructions).toContain("skill_ax_xlsx_write");
		expect(instructions).toContain("skill_ax_pptx_read");
		expect(instructions).toContain("skill_ax_pptx_write");
		expect(instructions).toContain(".xlsx");
		expect(instructions).toContain(".pptx");
	});

	it("parses .docx headings, paragraphs, and tables to clean Markdown and rejects invalid docx", () => {
		const docxBytes = zipSync({
			"word/document.xml": strToU8(`<?xml version="1.0" encoding="UTF-8"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:body>
    <w:p>
      <w:pPr><w:pStyle w:val="Heading1"/></w:pPr>
      <w:r><w:t>분기 계획 &amp; 예산</w:t></w:r>
    </w:p>
    <w:p><w:r><w:t>주요 추진 항목입니다.</w:t></w:r></w:p>
    <w:tbl>
      <w:tr>
        <w:tc><w:p><w:r><w:t>부서</w:t></w:r></w:p></w:tc>
        <w:tc><w:p><w:r><w:t>예산</w:t></w:r></w:p></w:tc>
      </w:tr>
      <w:tr>
        <w:tc><w:p><w:r><w:t>개발팀</w:t></w:r></w:p></w:tc>
        <w:tc><w:p><w:r><w:t>5000</w:t></w:r></w:p></w:tc>
      </w:tr>
    </w:tbl>
  </w:body>
</w:document>`),
		});

		const parsed = parseDocxToMarkdown(docxBytes);
		expect(parsed.paragraphs).toEqual(["분기 계획 & 예산", "주요 추진 항목입니다."]);
		expect(parsed.tables).toEqual([
			[
				["부서", "예산"],
				["개발팀", "5000"],
			],
		]);
		expect(parsed.markdown).toContain("# 분기 계획 & 예산");
		expect(parsed.markdown).toContain("주요 추진 항목입니다.");
		expect(parsed.markdown).toContain("| 부서 | 예산 |");
		expect(parsed.markdown).toContain("| 개발팀 | 5000 |");

		const missingDocXml = zipSync({ "hello.txt": strToU8("no doc xml") });
		expect(() => parseDocxToMarkdown(missingDocXml)).toThrow(
			/ax_office_invalid_docx/,
		);
	});

	it("emits modern theme OOXML background, accent bar, content card, text colors, cover slide, and slide numbers while preserving round-trip", () => {
		const bytes = buildPptxFromSlides([
			{
				title: "2026 디지털 행정 혁신",
				subtitle: "AX 기반 업무 자동화 추진 보고",
				bullets: ["핵심 목표 요약"],
			},
			{
				title: "추진 과제",
				bullets: ["민원 자동 분류", "보고서 초안 생성"],
			},
		]);

		const entries = unzipSync(bytes);
		const slide1Xml = strFromU8(entries["ppt/slides/slide1.xml"]);
		const slide2Xml = strFromU8(entries["ppt/slides/slide2.xml"]);

		// Slide 1 (cover) & Slide 2 (content) both have explicit OOXML background fill
		expect(slide1Xml).toMatch(/<p:bg>\s*<p:bgPr>\s*<a:solidFill>\s*<a:srgbClr val="[0-9A-F]{6}"\/>/);
		expect(slide2Xml).toMatch(/<p:bg>\s*<p:bgPr>\s*<a:solidFill>\s*<a:srgbClr val="[0-9A-F]{6}"\/>/);
		// Cover slide background differs from content slide background
		const bg1 = /<p:bg>[\s\S]*?<a:srgbClr val="([0-9A-F]{6})"\/>/.exec(slide1Xml)?.[1];
		const bg2 = /<p:bg>[\s\S]*?<a:srgbClr val="([0-9A-F]{6})"\/>/.exec(slide2Xml)?.[1];
		expect(bg1).toBeTruthy();
		expect(bg2).toBeTruthy();
		expect(bg1).not.toBe(bg2);

		// Top accent bar rect and content card shape
		expect(slide1Xml).toContain('prst="rect"');
		expect(slide2Xml).toContain('prst="rect"');
		expect(slide2Xml).toContain('prst="roundRect"');

		// Title and body text runs include explicit srgbClr
		expect(slide1Xml).toMatch(/<a:rPr[^>]*>[\s\S]*?<a:solidFill><a:srgbClr val="[0-9A-F]{6}"\/><\/a:solidFill><\/a:rPr>/);
		expect(slide2Xml).toMatch(/<a:rPr[^>]*>[\s\S]*?<a:solidFill><a:srgbClr val="[0-9A-F]{6}"\/><\/a:solidFill><\/a:rPr>/);

		// Subtitle rendered on cover slide
		expect(slide1Xml).toContain("AX 기반 업무 자동화 추진 보고");

		// Bottom-right slide number placeholder (sldNum) so parser ignores it
		expect(slide1Xml).toContain('type="sldNum"');
		expect(slide1Xml).toContain("1 / 2");
		expect(slide2Xml).toContain('type="sldNum"');
		expect(slide2Xml).toContain("2 / 2");

		// Round-trip must NOT leak slide numbers into bullets
		const parsed = parsePptxToMarkdown(bytes);
		expect(parsed.slides).toHaveLength(2);
		expect(parsed.slides[1].title).toBe("추진 과제");
		expect(parsed.slides[1].bullets).toEqual(["민원 자동 분류", "보고서 초안 생성"]);
	});

	it("applies custom theme and HEX colors via skill_ax_pptx_write and exposes style params in AX_TOOL_SPECS", async () => {
		const pptxSpec = AX_TOOL_SPECS.find((s) => s.name === "skill_ax_pptx_write");
		expect(pptxSpec).toBeDefined();
		const props = pptxSpec?.parameters?.properties ?? {};
		for (const key of [
			"theme",
			"backgroundColor",
			"accentColor",
			"titleColor",
			"textColor",
			"subtitle",
		]) {
			expect(props).toHaveProperty(key);
		}

		const fs = createMemoryWebFs();
		const res = await executeAxTool(
			"skill_ax_pptx_write",
			{
				outputPath: "work/docs/styled-deck.pptx",
				theme: "forest",
				backgroundColor: "#102a43",
				accentColor: "e12d39",
				titleColor: "#f0f4f8",
				textColor: "#d9e2ec",
				subtitle: "맞춤 테마 부제",
				slides: [
					{
						title: "커스텀 표지",
						bullets: ["항목 A"],
					},
					{
						title: "개별 슬라이드 오버라이드",
						bullets: ["항목 B"],
						backgroundColor: "not-a-hex",
						cardColor: "#fff8e7",
					},
				],
			},
			{ fs },
		);
		expect(res.isError).toBeFalsy();

		const bytes = await fs.readBytes?.("naia-adk/work/docs/styled-deck.pptx");
		expect(bytes).toBeInstanceOf(Uint8Array);
		if (!bytes) throw new Error("expected styled-deck.pptx bytes");
		const entries = unzipSync(bytes);
		const slide1Xml = strFromU8(entries["ppt/slides/slide1.xml"]);
		const slide2Xml = strFromU8(entries["ppt/slides/slide2.xml"]);

		expect(slide1Xml).toContain('<a:srgbClr val="102A43"/>');
		expect(slide1Xml).toContain('<a:srgbClr val="E12D39"/>');
		expect(slide1Xml).toContain('<a:srgbClr val="F0F4F8"/>');
		expect(slide1Xml).toContain('<a:srgbClr val="D9E2EC"/>');
		expect(slide1Xml).toContain("맞춤 테마 부제");

		// Invalid per-slide backgroundColor falls back to deck backgroundColor ("102A43"), and valid cardColor is applied
		expect(slide2Xml).toContain('<a:srgbClr val="102A43"/>');
		expect(slide2Xml).toContain('<a:srgbClr val="FFF8E7"/>');
	});
});
