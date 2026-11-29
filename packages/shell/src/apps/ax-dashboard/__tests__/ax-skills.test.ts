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
});
