import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { SkillRouter } from "../src/skill-router.js";

const tempDirs: string[] = [];

async function makeTempDir(): Promise<string> {
	const dir = await fs.mkdtemp(path.join(os.tmpdir(), "naia-mcp-skill-"));
	tempDirs.push(dir);
	return dir;
}

afterEach(async () => {
	while (tempDirs.length > 0) {
		const dir = tempDirs.pop();
		if (dir) {
			await fs.rm(dir, { recursive: true, force: true });
		}
	}
});

describe("SkillRouter", () => {
	it("ranks matches by weighted fields, boosts trust priority, and saves prompt bytes", async () => {
		const root = await makeTempDir();
		const officialDir = path.join(root, "official");
		const workspaceDir = path.join(root, "workspace");
		const externalDir = path.join(root, "external");

		await fs.mkdir(path.join(officialDir, "deploy-check"), { recursive: true });
		await fs.mkdir(path.join(workspaceDir, "deploy-check"), { recursive: true });
		await fs.mkdir(path.join(externalDir, "deploy-notes"), { recursive: true });

		const largeBody = "Detailed step-by-step checklist for safe rollouts.\n".repeat(120);

		await fs.writeFile(
			path.join(officialDir, "deploy-check", "SKILL.md"),
			[
				"---",
				"name: Deploy Check",
				"description: Verify release readiness before deployment",
				"triggers: [deploy, rollout]",
				"tags: [ops, release]",
				"---",
				"# Deploy Check",
				largeBody,
			].join("\n"),
			"utf8",
		);
		await fs.writeFile(
			path.join(workspaceDir, "deploy-check", "SKILL.md"),
			[
				"---",
				"name: Deploy Check",
				"description: Verify release readiness before deployment",
				"triggers: [deploy, rollout]",
				"tags: [ops, release]",
				"---",
				"# Deploy Check",
				largeBody,
			].join("\n"),
			"utf8",
		);
		await fs.writeFile(
			path.join(externalDir, "deploy-notes", "SKILL.md"),
			[
				"# Deploy Notes",
				"Community deployment tips and release checklist.",
				"",
				largeBody,
			].join("\n"),
			"utf8",
		);

		const router = new SkillRouter({
			skillRoots: [
				{ dir: externalDir, trustLevel: "external" },
				{ dir: workspaceDir, trustLevel: "workspace" },
				{ dir: officialDir, trustLevel: "official" },
			],
		});

		const res = await router.search({ query: "deploy rollout", topK: 5 });
		expect(res.totalIndexed).toBe(3);
		expect(res.results.length).toBe(3);
		// Official beats workspace on identical text and claims base slug id
		expect(res.results[0].entry.id).toBe("deploy-check");
		expect(res.results[0].entry.trustLevel).toBe("official");
		expect(res.results[1].entry.id).toBe("deploy-check-2");
		expect(res.results[1].entry.trustLevel).toBe("workspace");
		expect(res.results[2].entry.trustLevel).toBe("external");

		// Prompt-byte savings: metadata only, never raw host paths or full body
		expect(res.totalBodyBytes).toBeGreaterThan(res.returnedMetadataBytes);
		expect(res.estimatedBodyBytesSaved).toBeGreaterThan(0);
		const serialized = JSON.stringify(res);
		expect(serialized).not.toContain(root);
		expect(serialized).not.toContain("Detailed step-by-step checklist");
	});

	it("enforces fail-closed trust boundary for external skills and never leaks body text in metadata", async () => {
		const root = await makeTempDir();
		const externalDir = path.join(root, "external");
		await fs.mkdir(path.join(externalDir, "community-tool"), { recursive: true });
		await fs.writeFile(
			path.join(externalDir, "community-tool", "SKILL.md"),
			[
				"---",
				"name: Community Tool",
				"---",
				"# Community Tool",
				"",
				"Secret external instructions.",
			].join("\n"),
			"utf8",
		);

		const router = new SkillRouter({
			skillRoots: [{ dir: externalDir, trustLevel: "external" }],
		});

		const searchRes = await router.search({ query: "community" });
		expect(searchRes.results.length).toBe(1);
		expect(searchRes.results[0].entry.id).toBe("community-tool");
		expect(searchRes.results[0].entry.description).toBe("");
		expect(JSON.stringify(searchRes)).not.toContain("Secret external instructions.");

		const blocked = await router.load({ id: "community-tool", allowExternal: false });
		expect(blocked.ok).toBe(false);
		expect(blocked.blocked).toBe(true);
		expect(blocked.reason).toBe("external_skill_requires_approval");
		expect(blocked.content).toBeUndefined();
		expect(blocked.entry.description).toBe("");
		expect(JSON.stringify(blocked)).not.toContain("Secret external instructions.");

		const approved = await router.load({ id: "community-tool", allowExternal: true });
		expect(approved.ok).toBe(true);
		expect(approved.blocked).toBe(false);
		expect(approved.content).toContain("Secret external instructions.");
	});

	it("skips symlink escapes and sensitive directories", async () => {
		const root = await makeTempDir();
		const wsSkills = path.join(root, "skills");
		const outside = path.join(root, "outside");
		await fs.mkdir(path.join(wsSkills, "safe-skill"), { recursive: true });
		await fs.mkdir(path.join(wsSkills, "data-private", "hidden-skill"), { recursive: true });
		await fs.mkdir(path.join(wsSkills, ".ssh", "ssh-skill"), { recursive: true });
		await fs.mkdir(outside, { recursive: true });

		await fs.writeFile(
			path.join(wsSkills, "safe-skill", "SKILL.md"),
			"# Safe Skill\n\nAllowed skill body.\n",
			"utf8",
		);
		await fs.writeFile(
			path.join(wsSkills, "data-private", "hidden-skill", "SKILL.md"),
			"# Hidden\n\nMust never be indexed.\n",
			"utf8",
		);
		await fs.writeFile(
			path.join(wsSkills, ".ssh", "ssh-skill", "SKILL.md"),
			"# SSH\n\nMust never be indexed.\n",
			"utf8",
		);
		await fs.writeFile(
			path.join(outside, "SKILL.md"),
			"# Escaped\n\nOutside root.\n",
			"utf8",
		);
		await fs.symlink(outside, path.join(wsSkills, "escaped-link"));

		const router = new SkillRouter({
			skillRoots: [{ dir: wsSkills, trustLevel: "workspace" }],
		});

		const index = await router.listIndex();
		expect(index.map((e) => e.id)).toEqual(["safe-skill"]);
	});

	it("truncates oversized skill bodies cleanly on Unicode boundaries and masks secrets", async () => {
		const root = await makeTempDir();
		const wsSkills = path.join(root, "skills");
		await fs.mkdir(path.join(wsSkills, "big-skill"), { recursive: true });

		const body = `# Big Skill\n\nToken sk-test_fake_1234567890\n${"가나다라마바사".repeat(100)}`;
		await fs.writeFile(path.join(wsSkills, "big-skill", "SKILL.md"), body, "utf8");

		const router = new SkillRouter({
			skillRoots: [{ dir: wsSkills, trustLevel: "workspace" }],
			maxBodyBytes: 300,
		});

		const loaded = await router.load({ id: "big-skill" });
		expect(loaded.ok).toBe(true);
		expect(loaded.truncated).toBe(true);
		expect(loaded.content).toContain("[REDACTED]");
		expect(loaded.content).not.toContain("sk-test_fake_1234567890");
		expect(Buffer.byteLength(loaded.content ?? "", "utf8")).toBeLessThanOrEqual(300);
		expect(loaded.content).not.toContain("\uFFFD");
	});
});
