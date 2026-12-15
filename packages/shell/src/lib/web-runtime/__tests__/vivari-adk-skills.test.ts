import { describe, expect, it } from "vitest";
import {
	buildVivariCodexDeveloperInstructions,
	listAdkSkills,
	readAdkSkill,
} from "../vivari-adk-skills";
import { VIVARI_DEVELOPER_INSTRUCTIONS } from "../vivari-codex-engine";
import { createMemoryWebFs } from "../web-fs";

describe("vivari-adk-skills", () => {
	it("lists skills from naia-adk/.agents/skills/*/SKILL.md with frontmatter parsing and fallback", async () => {
		const fs = createMemoryWebFs();
		await fs.writeBytes(
			"naia-adk/.agents/skills/proposal-writing/SKILL.md",
			[
				"---",
				'name: "proposal-writing"',
				"description: Draft structured project proposals",
				"---",
				"# Proposal Writing",
				"Body text",
			].join("\n"),
		);
		await fs.writeBytes(
			"naia-adk/.agents/skills/plain-skill/SKILL.md",
			"# Plain Skill\nNo frontmatter here.",
		);
		await fs.ensureDir("naia-adk/.agents/skills/empty-folder");

		const skills = await listAdkSkills(fs);
		expect(skills).toEqual([
			{
				name: "plain-skill",
				description: "",
				path: ".agents/skills/plain-skill/SKILL.md",
			},
			{
				name: "proposal-writing",
				description: "Draft structured project proposals",
				path: ".agents/skills/proposal-writing/SKILL.md",
			},
		]);
	});

	it("reads AGENTS.md, rules/*.md, skills-index.yaml, and SKILL.md by name or path", async () => {
		const fs = createMemoryWebFs();
		await fs.writeBytes("naia-adk/AGENTS.md", "# Agent Guide\nBe helpful.");
		await fs.writeBytes(
			"naia-adk/rules/response-rules.md",
			"# Rules\nAlways cite sources.",
		);
		await fs.writeBytes(
			"naia-adk/.agents/context/skills-index.yaml",
			"skills:\n  - proposal-writing\n",
		);
		await fs.writeBytes(
			"naia-adk/.agents/skills/proposal-writing/SKILL.md",
			"# Proposal Skill",
		);

		await expect(readAdkSkill("AGENTS.md", fs)).resolves.toEqual({
			name: "AGENTS.md",
			path: "AGENTS.md",
			content: "# Agent Guide\nBe helpful.",
		});
		await expect(readAdkSkill("rules/response-rules.md", fs)).resolves.toEqual({
			name: "response-rules.md",
			path: "rules/response-rules.md",
			content: "# Rules\nAlways cite sources.",
		});
		await expect(
			readAdkSkill(".agents/context/skills-index.yaml", fs),
		).resolves.toEqual({
			name: "skills-index.yaml",
			path: ".agents/context/skills-index.yaml",
			content: "skills:\n  - proposal-writing\n",
		});
		await expect(readAdkSkill("proposal-writing", fs)).resolves.toEqual({
			name: "proposal-writing",
			path: ".agents/skills/proposal-writing/SKILL.md",
			content: "# Proposal Skill",
		});
		await expect(
			readAdkSkill(".agents/skills/proposal-writing/SKILL.md", fs),
		).resolves.toEqual({
			name: "proposal-writing",
			path: ".agents/skills/proposal-writing/SKILL.md",
			content: "# Proposal Skill",
		});
		await expect(readAdkSkill("missing-skill", fs)).resolves.toBeNull();
	});

	it("rejects traversal, control chars, and out-of-scope paths with vivari_mount_denied", async () => {
		const fs = createMemoryWebFs();
		for (const target of [
			"../secrets.md",
			"rules/../AGENTS.md",
			"rules/sub/file.md",
			"rules/not-markdown.txt",
			"/etc/passwd",
			"rules/a\\b.md",
			"proposal\nwriting",
			".agents/skills/../config.json",
			".agents/skills/foo/other.md",
			"naia-settings/config.json",
			"",
		]) {
			await expect(readAdkSkill(target, fs)).rejects.toThrow(
				"vivari_mount_denied",
			);
		}
	});

	it("builds enriched developer instructions with protocol docs, AGENTS.md excerpt, and skill catalog", async () => {
		const fs = createMemoryWebFs();
		await fs.writeBytes("naia-adk/AGENTS.md", "Core instruction: " + "A".repeat(4500));
		await fs.writeBytes(
			"naia-adk/.agents/skills/doc-writer/SKILL.md",
			"---\nname: doc-writer\ndescription: Writes polished docs\n---\nBody",
		);

		const instructions = await buildVivariCodexDeveloperInstructions(fs);
		expect(instructions.startsWith(VIVARI_DEVELOPER_INSTRUCTIONS)).toBe(true);
		expect(instructions).toContain("skill_list");
		expect(instructions).toContain("skill_read");
		expect(instructions).toContain("ax_tool");
		expect(instructions).toContain("skill_ax_schedule_list");
		expect(instructions).toContain("memory_save");
		expect(instructions).toContain("kb_search");
		expect(instructions).toContain("- doc-writer: Writes polished docs");
		expect(instructions).toContain("Core instruction:");
		// AGENTS.md excerpt is capped at 4000 chars; the prompt budget was
		// raised 9000 -> 9500 for the required 1215 publish guidance
		// (relative-path + single-file + skill_ax_page_publish rules), which
		// alone adds ~400 chars to the base developer instructions.
		expect(instructions.length).toBeLessThan(9500);
	});

	it("is safe on empty OPFS", async () => {
		const fs = createMemoryWebFs();
		const instructions = await buildVivariCodexDeveloperInstructions(fs);
		expect(instructions.startsWith(VIVARI_DEVELOPER_INSTRUCTIONS)).toBe(true);
	});

	it("documents exact skill_ax_hwpx_fill JSON args (templatePath, outputPath, replacements, markdownPath) and warns against .xlsx/.md templatePath", async () => {
		const fs = createMemoryWebFs();
		const instructions = await buildVivariCodexDeveloperInstructions(fs);
		expect(instructions).toContain('"tool":"skill_ax_hwpx_fill"');
		expect(instructions).toContain('"templatePath"');
		expect(instructions).toContain('"outputPath"');
		expect(instructions).toContain('"replacements"');
		expect(instructions).toContain('"find"');
		expect(instructions).toContain('"replace"');
		expect(instructions).toContain(".xlsx");
		expect(instructions).toContain('"markdownPath"');
	});
});
