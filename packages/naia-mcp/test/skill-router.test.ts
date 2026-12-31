import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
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

	it("never reads external skill body bytes during search() or blocked load()", async () => {
		const root = await makeTempDir();
		const externalDir = path.join(root, "external");
		const withFmDir = path.join(externalDir, "ext-with-fm");
		const noFmDir = path.join(externalDir, "ext-no-fm");
		await fs.mkdir(withFmDir, { recursive: true });
		await fs.mkdir(noFmDir, { recursive: true });

		const bodySentinelFm = "BODY_SENTINEL_WITH_FRONTMATTER_NEVER_READ";
		const bodySentinelNoFm = "BODY_SENTINEL_NO_FRONTMATTER_NEVER_READ";
		const withFmPath = path.join(withFmDir, "SKILL.md");
		const noFmPath = path.join(noFmDir, "SKILL.md");

		await fs.writeFile(
			withFmPath,
			[
				"---",
				"name: External With FM",
				"description: Safe frontmatter metadata",
				"triggers: [extfm]",
				"---",
				"# External With FM",
				"P".repeat(5000),
				bodySentinelFm,
			].join("\n"),
			"utf8",
		);

		await fs.writeFile(
			noFmPath,
			["# External No FM", bodySentinelNoFm, "Q".repeat(5000)].join("\n"),
			"utf8",
		);

		const withFmReal = await fs.realpath(withFmPath);
		const noFmReal = await fs.realpath(noFmPath);

		const router = new SkillRouter({
			skillRoots: [{ dir: externalDir, trustLevel: "external" }],
		});

		const readBytesByFile = new Map<string, number>();
		const readChunksByFile = new Map<string, Buffer[]>();
		const originalOpen = fs.open.bind(fs);

		const openSpy = vi.spyOn(fs, "open").mockImplementation(async (filePath, flags, mode) => {
			const handle = await originalOpen(filePath, flags, mode);
			const key = String(filePath);
			const origRead = handle.read.bind(handle);
			handle.read = (async (
				buffer: NodeJS.ArrayBufferView,
				offset?: number,
				length?: number,
				position?: number | null,
			) => {
				const res = await origRead(buffer, offset, length, position);
				if (res.bytesRead > 0) {
					readBytesByFile.set(key, (readBytesByFile.get(key) ?? 0) + res.bytesRead);
					const bufSlice = Buffer.from(
						buffer.buffer,
						buffer.byteOffset + (offset ?? 0),
						res.bytesRead,
					);
					const existing = readChunksByFile.get(key) ?? [];
					existing.push(Buffer.from(bufSlice));
					readChunksByFile.set(key, existing);
				}
				return res;
			}) as typeof handle.read;
			return handle;
		});

		try {
			const searchRes = await router.search({ query: "ext" });
			expect(searchRes.totalIndexed).toBe(2);
			expect(JSON.stringify(searchRes)).not.toContain(bodySentinelFm);
			expect(JSON.stringify(searchRes)).not.toContain(bodySentinelNoFm);

			// No-frontmatter external skill: strictly <= 5 bytes read
			expect(readBytesByFile.get(noFmReal)).toBeLessThanOrEqual(5);
			const noFmRaw = Buffer.concat(readChunksByFile.get(noFmReal) ?? []).toString("utf8");
			expect(noFmRaw).not.toContain(bodySentinelNoFm);

			// With-frontmatter external skill: bounded by frontmatter header (<< 4096), never reaches body sentinel
			expect(readBytesByFile.get(withFmReal)).toBeLessThanOrEqual(5 + 256);
			const withFmRaw = Buffer.concat(readChunksByFile.get(withFmReal) ?? []).toString("utf8");
			expect(withFmRaw).not.toContain(bodySentinelFm);

			// Reset counters and verify blocked load() also never reads body bytes
			readBytesByFile.clear();
			readChunksByFile.clear();

			const blockedFm = await router.load({ id: "ext-with-fm", allowExternal: false });
			expect(blockedFm.ok).toBe(false);
			expect(blockedFm.blocked).toBe(true);
			expect(blockedFm.reason).toBe("external_skill_requires_approval");
			expect(readBytesByFile.get(withFmReal)).toBeLessThanOrEqual(5 + 256);
			expect(readBytesByFile.get(noFmReal)).toBeLessThanOrEqual(5);
			expect(
				Buffer.concat(readChunksByFile.get(withFmReal) ?? []).toString("utf8"),
			).not.toContain(bodySentinelFm);

			readBytesByFile.clear();
			readChunksByFile.clear();

			const blockedNoFm = await router.load({ id: "ext-no-fm", allowExternal: false });
			expect(blockedNoFm.ok).toBe(false);
			expect(blockedNoFm.blocked).toBe(true);
			expect(blockedNoFm.reason).toBe("external_skill_requires_approval");
			expect(readBytesByFile.get(noFmReal)).toBeLessThanOrEqual(5);
			expect(
				Buffer.concat(readChunksByFile.get(noFmReal) ?? []).toString("utf8"),
			).not.toContain(bodySentinelNoFm);
		} finally {
			openSpy.mockRestore();
		}

		// Approved load reads and returns the full body cleanly
		const approvedFm = await router.load({ id: "ext-with-fm", allowExternal: true });
		expect(approvedFm.ok).toBe(true);
		expect(approvedFm.blocked).toBe(false);
		expect(approvedFm.content).toContain(bodySentinelFm);

		const approvedNoFm = await router.load({ id: "ext-no-fm", allowExternal: true });
		expect(approvedNoFm.ok).toBe(true);
		expect(approvedNoFm.blocked).toBe(false);
		expect(approvedNoFm.content).toContain(bodySentinelNoFm);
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
