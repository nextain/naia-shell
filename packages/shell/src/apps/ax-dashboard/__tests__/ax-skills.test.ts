import { describe, expect, it } from "vitest";
import { AX_DASHBOARD_DESCRIPTOR } from "../index";
import { isWebWorkspaceImportDirectory } from "../../../lib/web-runtime/web-workspace-files";
import {
	BUNDLED_AX_SKILLS,
	buildWebSkillsPromptBlock,
	discoverWebProjectSkills,
	parseSkillMarkdown,
} from "../ax-skills";

describe("ax-skills: bundled hangul-documents discovery", () => {
	it("ships hangul-documents/SKILL.md in the default bundled web skills", () => {
		const hangul = BUNDLED_AX_SKILLS.find((s) => s.name === "hangul-documents");
		expect(hangul).toBeDefined();
		expect(hangul?.modelInvocable).toBe(true);
		expect(hangul?.description).toContain("HWP");
		expect(hangul?.description).toContain("HWPX");
		expect(hangul?.body).toContain("skill_ax_doc_list");
		expect(hangul?.body).toContain("skill_ax_hwp_read");
		expect(hangul?.body).toContain("skill_ax_doc_read");
		expect(hangul?.body).toContain("skill_ax_doc_write");
		expect(hangul?.body).toContain("skill_ax_hwpx_fill");
		expect(hangul?.body).toContain("확장자만 바꿔");
		expect(hangul?.body).toContain("노트북 한글");
	});

	it("discovers hangul-documents with no OPFS hidden folder and merges extra OPFS skills", () => {
		const defaultOnly = discoverWebProjectSkills([]);
		expect(defaultOnly.map((s) => s.name)).toContain("hangul-documents");

		const merged = discoverWebProjectSkills([
			{
				path: ".agents/skills/hangul-documents/SKILL.md",
				content: "---\nname: hangul-documents\ndescription: duplicate\n---\noverride",
			},
			{
				path: ".agents/skills/custom-notes/SKILL.md",
				content: "---\nname: custom-notes\ndescription: Custom note helper\n---\nUse skill_ax_doc_read.",
			},
			{
				path: ".agents/skills/disabled-admin/SKILL.md",
				content:
					"---\nname: disabled-admin\ndescription: Admin only\ndisable-model-invocation: true\n---\nDo not auto-run.",
			},
			{
				path: ".agents/skills/broken/SKILL.md",
				content: "missing frontmatter",
			},
		]);

		expect(merged.map((s) => s.name)).toEqual(["hangul-documents", "custom-notes"]);
		expect(merged[0]?.body).toContain("skill_ax_hwp_read");
		expect(merged[1]?.description).toBe("Custom note helper");
	});

	it("builds a fenced system prompt block containing hangul-documents and registered tools", () => {
		const block = buildWebSkillsPromptBlock(discoverWebProjectSkills([]));
		expect(block).toContain("hangul-documents");
		expect(block).toContain("skill_ax_hwp_read");
		expect(block).toContain("skill_ax_hwpx_fill");
		expect(block).toContain("참고 절차");
	});

	it("parses frontmatter with CRLF and ignores missing required fields", () => {
		const parsed = parseSkillMarkdown(
			"---\r\nname: sample-doc\r\ndescription: Sample desc\r\n---\r\nBody line 1\r\nBody line 2",
		);
		expect(parsed).toEqual({
			name: "sample-doc",
			description: "Sample desc",
			body: "Body line 1\nBody line 2",
			modelInvocable: true,
			tools: [],
		});
		expect(parseSkillMarkdown("---\nname: only-name\n---\nbody")).toBeNull();
	});

	it("preserves student file import boundary by keeping dot-prefixed paths blocked", () => {
		expect(isWebWorkspaceImportDirectory("opfs://naia-adk/work/docs")).toBe(true);
		expect(isWebWorkspaceImportDirectory("opfs://naia-adk/.agents")).toBe(false);
		expect(isWebWorkspaceImportDirectory("opfs://naia-adk/.agents/skills")).toBe(false);
		expect(isWebWorkspaceImportDirectory("opfs://naia-adk/work/.hidden")).toBe(false);
	});

	it("uses the board emoji 📋 for AX_DASHBOARD_DESCRIPTOR.icon", () => {
		expect(AX_DASHBOARD_DESCRIPTOR.id).toBe("ax-dashboard");
		expect(AX_DASHBOARD_DESCRIPTOR.icon).toBe("📋");
	});

	it("caps buildWebSkillsPromptBlock at <= 4,000 chars and omits OPFS skill bodies even with 80 x ~3.8KB (~300KB) OPFS skills", () => {
		const largeBodyMarker = "UNIQUE_OPFS_BODY_PAYLOAD_DO_NOT_DUMP_";
		const opfsSkills = Array.from({ length: 80 }, (_, index) => {
			const name = `opfs-skill-${String(index + 1).padStart(2, "0")}`;
			const body = `${largeBodyMarker}${index + 1}\n${"상세 절차 본문 텍스트입니다. ".repeat(180)}`;
			return {
				path: `.agents/skills/${name}/SKILL.md`,
				content: `---\nname: ${name}\ndescription: Skill ${index + 1} summary for mobile prompt trim regression\ntools:\n  - read_file\n---\n${body}`,
			};
		});

		const totalRawBytes = opfsSkills.reduce(
			(sum, entry) => sum + Buffer.byteLength(entry.content, "utf8"),
			0,
		);
		expect(totalRawBytes).toBeGreaterThan(280_000);

		const discovered = discoverWebProjectSkills(opfsSkills);
		expect(discovered.length).toBe(81);

		const block = buildWebSkillsPromptBlock(discovered);
		expect(block.length).toBeLessThanOrEqual(4_000);
		// Bundled hangul-documents skill must be preserved
		expect(block).toContain("hangul-documents");
		expect(block).toContain("skill_ax_hwp_read");
		// OPFS skills must appear as compact catalog entries with read_file guidance, never raw body
		expect(block).toContain("read_file");
		expect(block).toContain("SKILL.md");
		expect(block).toContain(".agents/skills/opfs-skill-01/SKILL.md");
		expect(block).not.toContain(largeBodyMarker);
		// Metadata preserved on discovered skills
		expect(discovered[0]?.source).toBe("bundled");
		expect(discovered[1]?.source).toBe("opfs");
		expect(discovered[1]?.path).toBe(".agents/skills/opfs-skill-01/SKILL.md");
	});

	it("truncates multi-line OPFS skill descriptions to a single line <= 140 chars in the catalog", () => {
		const longDesc = `${"아주 긴 설명 문장입니다. ".repeat(20)}`;
		const discovered = discoverWebProjectSkills([
			{
				path: ".agents/skills/long-desc/SKILL.md",
				content: `---\nname: long-desc\ndescription: |\n  ${longDesc}\n  둘째 줄 설명\n---\nSECRET_BODY_DO_NOT_INCLUDE`,
			},
		]);
		const block = buildWebSkillsPromptBlock(discovered);
		const catalogLine = block
			.split("\n")
			.find((line) => line.startsWith("- long-desc "));
		expect(catalogLine).toBeDefined();
		const descPart = catalogLine!.split("): ")[1] ?? "";
		expect(descPart.length).toBeLessThanOrEqual(140);
		expect(descPart.endsWith("…")).toBe(true);
		expect(block).not.toContain("SECRET_BODY_DO_NOT_INCLUDE");
	});
});
