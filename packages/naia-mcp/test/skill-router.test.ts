import crypto from "node:crypto";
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
		const withFmDir = path.join(externalDir, "ext-header");
		const noFmDir = path.join(externalDir, "ext-no-fm");
		await fs.mkdir(withFmDir, { recursive: true });
		await fs.mkdir(noFmDir, { recursive: true });

		const frontmatter = "---\nname: ext-header\n---\n";
		const immediateBody = "IMMEDIATE_SECRET_BODY_ON_FIRST_LINE_AFTER_DELIMITER\nMore instructions.";
		const noFmContent = "# External\nIMMEDIATE_SECRET_NO_FRONTMATTER_BODY\n";

		const withFmPath = path.join(withFmDir, "SKILL.md");
		const noFmPath = path.join(noFmDir, "SKILL.md");

		await fs.writeFile(withFmPath, `${frontmatter}${immediateBody}`, "utf8");
		await fs.writeFile(noFmPath, noFmContent, "utf8");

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
			// Fixture A: external WITH frontmatter during search()
			const searchFmRes = await router.search({ query: "ext-header" });
			expect(searchFmRes.totalIndexed).toBe(2);
			expect(searchFmRes.results.length).toBe(1);
			expect(searchFmRes.results[0].entry.id).toBe("ext-header");
			expect(JSON.stringify(searchFmRes)).not.toContain("IMMEDIATE_SECRET_BODY");

			// Exact byte-count equality: 0 body bytes read past closing "---\n"
			expect(readBytesByFile.get(withFmReal)).toBe(Buffer.byteLength(frontmatter, "utf8"));
			const withFmRawSearch = Buffer.concat(readChunksByFile.get(withFmReal) ?? []).toString("utf8");
			expect(withFmRawSearch).toBe(frontmatter);
			expect(withFmRawSearch).not.toContain("IMMEDIATE_SECRET_BODY");

			// Fixture B: external WITHOUT frontmatter stops strictly on byte 0 ('#') -> 1 byte total
			expect(readBytesByFile.get(noFmReal)).toBe(1);
			const noFmRawSearch = Buffer.concat(readChunksByFile.get(noFmReal) ?? []).toString("utf8");
			expect(noFmRawSearch).toBe("#");
			expect(noFmRawSearch).not.toContain("IMMEDIATE_SECRET_NO_FRONTMATTER_BODY");

			// Verify Fixture B search result entry has empty description and strictly 1 byte read
			readBytesByFile.clear();
			readChunksByFile.clear();
			const searchNoFmRes = await router.search({ query: "ext-no-fm" });
			expect(searchNoFmRes.results.length).toBe(1);
			expect(searchNoFmRes.results[0].entry.id).toBe("ext-no-fm");
			expect(searchNoFmRes.results[0].entry.description).toBe("");
			expect(readBytesByFile.get(noFmReal)).toBe(1);
			expect(Buffer.concat(readChunksByFile.get(noFmReal) ?? []).toString("utf8")).toBe("#");

			// Reset counters and verify blocked load() on Fixture A reads exact frontmatter bytes only
			readBytesByFile.clear();
			readChunksByFile.clear();

			const blockedFm = await router.load({ id: "ext-header", allowExternal: false });
			expect(blockedFm.ok).toBe(false);
			expect(blockedFm.blocked).toBe(true);
			expect(blockedFm.reason).toBe("external_skill_requires_approval");
			expect(readBytesByFile.get(withFmReal)).toBe(Buffer.byteLength(frontmatter, "utf8"));
			expect(Buffer.concat(readChunksByFile.get(withFmReal) ?? []).toString("utf8")).toBe(
				frontmatter,
			);
			expect(JSON.stringify(blockedFm)).not.toContain("IMMEDIATE_SECRET_BODY");

			// Reset counters and verify blocked load() on Fixture B reads strictly 1 byte
			readBytesByFile.clear();
			readChunksByFile.clear();

			const blockedNoFm = await router.load({ id: "ext-no-fm", allowExternal: false });
			expect(blockedNoFm.ok).toBe(false);
			expect(blockedNoFm.blocked).toBe(true);
			expect(blockedNoFm.reason).toBe("external_skill_requires_approval");
			expect(blockedNoFm.entry.description).toBe("");
			expect(readBytesByFile.get(noFmReal)).toBe(1);
			expect(Buffer.concat(readChunksByFile.get(noFmReal) ?? []).toString("utf8")).toBe("#");
			expect(JSON.stringify(blockedNoFm)).not.toContain("IMMEDIATE_SECRET_NO_FRONTMATTER_BODY");
		} finally {
			openSpy.mockRestore();
		}

		// Approved load reads and returns the full body cleanly
		const approvedFm = await router.load({ id: "ext-header", allowExternal: true });
		expect(approvedFm.ok).toBe(true);
		expect(approvedFm.blocked).toBe(false);
		expect(approvedFm.content).toContain(immediateBody);

		const approvedNoFm = await router.load({ id: "ext-no-fm", allowExternal: true });
		expect(approvedNoFm.ok).toBe(true);
		expect(approvedNoFm.blocked).toBe(false);
		expect(approvedNoFm.content).toContain("IMMEDIATE_SECRET_NO_FRONTMATTER_BODY");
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

	it("parses disable-model-invocation, enforces allowManualOnly & dual-gate with external (0 body bytes when blocked)", async () => {
		const root = await makeTempDir();
		const wsDir = path.join(root, "workspace");
		const extDir = path.join(root, "external");
		await fs.mkdir(path.join(wsDir, "manual-only"), { recursive: true });
		await fs.mkdir(path.join(wsDir, "manual-snake"), { recursive: true });
		await fs.mkdir(path.join(extDir, "ext-manual"), { recursive: true });

		await fs.writeFile(
			path.join(wsDir, "manual-only", "SKILL.md"),
			[
				"---",
				"name: Manual Only",
				"description: Requires explicit user invocation",
				"disable-model-invocation: true",
				"---",
				"# Manual Only",
				"DANGEROUS_MANUAL_BODY",
			].join("\n"),
			"utf8",
		);
		await fs.writeFile(
			path.join(wsDir, "manual-snake", "SKILL.md"),
			[
				"---",
				"name: Manual Snake",
				"disable_model_invocation: TRUE",
				"---",
				"# Manual Snake",
				"SNAKE_MANUAL_BODY",
			].join("\n"),
			"utf8",
		);
		const extFrontmatter = "---\nname: Ext Manual\ndisable-model-invocation: true\n---\n";
		const extBody = "EXT_MANUAL_SECRET_BODY_NEVER_READ_WHEN_BLOCKED\n";
		const extPath = path.join(extDir, "ext-manual", "SKILL.md");
		await fs.writeFile(extPath, `${extFrontmatter}${extBody}`, "utf8");
		const extReal = await fs.realpath(extPath);

		const router = new SkillRouter({
			skillRoots: [
				{ dir: wsDir, trustLevel: "workspace" },
				{ dir: extDir, trustLevel: "external" },
			],
		});

		const index = await router.listIndex();
		const wsManual = index.find((e) => e.id === "manual-only")!;
		const wsSnake = index.find((e) => e.id === "manual-snake")!;
		const extManual = index.find((e) => e.id === "ext-manual")!;

		expect(wsManual.disableModelInvocation).toBe(true);
		expect(wsManual.executionPolicy).toBe("manual_invocation_only");
		expect(wsSnake.disableModelInvocation).toBe(true);
		expect(wsSnake.executionPolicy).toBe("manual_invocation_only");
		expect(extManual.disableModelInvocation).toBe(true);
		expect(extManual.executionPolicy).toBe("manual_invocation_only");
		expect(extManual.sha256).toBeNull();

		// Workspace manual-only blocked without allowManualOnly
		const blockedWs = await router.load({ id: "manual-only" });
		expect(blockedWs.ok).toBe(false);
		expect(blockedWs.blocked).toBe(true);
		expect(blockedWs.reason).toBe("disable_model_invocation");
		expect(blockedWs.content).toBeUndefined();
		expect(JSON.stringify(blockedWs)).not.toContain("DANGEROUS_MANUAL_BODY");

		// Workspace manual-only succeeds with allowManualOnly: true
		const allowedWs = await router.load({ id: "manual-only", allowManualOnly: true });
		expect(allowedWs.ok).toBe(true);
		expect(allowedWs.blocked).toBe(false);
		expect(allowedWs.content).toContain("DANGEROUS_MANUAL_BODY");

		// Dual-gate: external + disable-model-invocation requires BOTH flags, and reads 0 body bytes when blocked
		const readBytesByFile = new Map<string, number>();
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
				}
				return res;
			}) as typeof handle.read;
			return handle;
		});

		try {
			// Only allowExternal: true -> still blocked by disable_model_invocation
			const onlyExt = await router.load({ id: "ext-manual", allowExternal: true });
			expect(onlyExt.ok).toBe(false);
			expect(onlyExt.blocked).toBe(true);
			expect(onlyExt.reason).toBe("disable_model_invocation");
			expect(readBytesByFile.get(extReal)).toBe(Buffer.byteLength(extFrontmatter, "utf8"));

			// Only allowManualOnly: true -> still blocked by external_skill_requires_approval
			readBytesByFile.clear();
			const onlyManual = await router.load({ id: "ext-manual", allowManualOnly: true });
			expect(onlyManual.ok).toBe(false);
			expect(onlyManual.blocked).toBe(true);
			expect(onlyManual.reason).toBe("external_skill_requires_approval");
			expect(readBytesByFile.get(extReal)).toBe(Buffer.byteLength(extFrontmatter, "utf8"));
		} finally {
			openSpy.mockRestore();
		}

		// Both flags true -> succeeds
		const bothApproved = await router.load({
			id: "ext-manual",
			allowExternal: true,
			allowManualOnly: true,
		});
		expect(bothApproved.ok).toBe(true);
		expect(bothApproved.blocked).toBe(false);
		expect(bothApproved.content).toContain("EXT_MANUAL_SECRET_BODY_NEVER_READ_WHEN_BLOCKED");
	});

	it("computes sha256 for official/workspace skills, keeps external sha256 null, and verifies expectedSha256", async () => {
		const root = await makeTempDir();
		const officialDir = path.join(root, "official");
		const workspaceDir = path.join(root, "workspace");
		const externalDir = path.join(root, "external");
		await fs.mkdir(path.join(officialDir, "off-skill"), { recursive: true });
		await fs.mkdir(path.join(workspaceDir, "ws-skill"), { recursive: true });
		await fs.mkdir(path.join(externalDir, "ext-skill"), { recursive: true });

		const offContent = "---\nname: Off Skill\n---\n# Official\nTrusted body.\n";
		const wsContent = "---\nname: WS Skill\n---\n# Workspace\nWorkspace body.\n";
		const extContent = "---\nname: Ext Skill\n---\n# External\nExternal body.\n";

		const offPath = path.join(officialDir, "off-skill", "SKILL.md");
		const wsPath = path.join(workspaceDir, "ws-skill", "SKILL.md");
		const extPath = path.join(externalDir, "ext-skill", "SKILL.md");
		await fs.writeFile(offPath, offContent, "utf8");
		await fs.writeFile(wsPath, wsContent, "utf8");
		await fs.writeFile(extPath, extContent, "utf8");

		const offSha = crypto.createHash("sha256").update(offContent, "utf8").digest("hex");
		const wsSha = crypto.createHash("sha256").update(wsContent, "utf8").digest("hex");

		const router = new SkillRouter({
			skillRoots: [
				{ dir: officialDir, trustLevel: "official" },
				{ dir: workspaceDir, trustLevel: "workspace" },
				{ dir: externalDir, trustLevel: "external" },
			],
		});

		const index = await router.listIndex();
		const offEntry = index.find((e) => e.id === "off-skill")!;
		const wsEntry = index.find((e) => e.id === "ws-skill")!;
		const extEntry = index.find((e) => e.id === "ext-skill")!;

		expect(offEntry.sha256).toBe(offSha);
		expect(offEntry.executionPolicy).toBe("auto_allowed");
		expect(wsEntry.sha256).toBe(wsSha);
		expect(wsEntry.executionPolicy).toBe("auto_allowed");
		expect(extEntry.sha256).toBeNull();
		expect(extEntry.executionPolicy).toBe("external_approval_required");

		// Matching expectedSha256 (even uppercase) succeeds
		const verified = await router.load({
			id: "ws-skill",
			expectedSha256: wsSha.toUpperCase(),
		});
		expect(verified.ok).toBe(true);
		expect(verified.content).toContain("Workspace body.");

		// Invalid expectedSha256 format throws
		await expect(
			router.load({ id: "ws-skill", expectedSha256: "not-a-valid-sha256" }),
		).rejects.toThrow(/Invalid expectedSha256/i);

		// Tamper mismatch throws integrity error
		await fs.writeFile(wsPath, `${wsContent}TAMPERED\n`, "utf8");
		await expect(
			router.load({ id: "ws-skill", expectedSha256: wsSha }),
		).rejects.toThrow('Skill integrity mismatch for "ws-skill"');
	});

	it("strips YAML inline comments and never leaks body text into name/description for disable-model-invocation skills", async () => {
		const root = await makeTempDir();
		const wsDir = path.join(root, "workspace");
		await fs.mkdir(path.join(wsDir, "manual-inline-comment"), { recursive: true });
		await fs.mkdir(path.join(wsDir, "manual-quoted-comment"), { recursive: true });
		await fs.mkdir(path.join(wsDir, "manual-upper-comment"), { recursive: true });

		await fs.writeFile(
			path.join(wsDir, "manual-inline-comment", "SKILL.md"),
			[
				"---",
				"name: manual-inline-comment",
				"disable-model-invocation: true # manual only",
				"triggers: [manual, inline] # inline list comment",
				"---",
				"RESTRICTED_MANUAL_ONLY_BODY_PARAGRAPH",
			].join("\n"),
			"utf8",
		);
		await fs.writeFile(
			path.join(wsDir, "manual-quoted-comment", "SKILL.md"),
			[
				"---",
				'name: "manual-quoted-comment" # quoted name comment',
				'disable-model-invocation: "true" # manual only',
				"---",
				"# SECRET_HEADING_MUST_NOT_LEAK",
				"RESTRICTED_QUOTED_BODY_PARAGRAPH",
			].join("\n"),
			"utf8",
		);
		await fs.writeFile(
			path.join(wsDir, "manual-upper-comment", "SKILL.md"),
			[
				"---",
				"disable-model-invocation: TRUE # comment",
				"---",
				"# SECRET_UPPER_HEADING",
				"RESTRICTED_UPPER_BODY_PARAGRAPH",
			].join("\n"),
			"utf8",
		);

		const router = new SkillRouter({
			skillRoots: [{ dir: wsDir, trustLevel: "workspace" }],
		});

		const searchRes = await router.search({ query: "manual-inline-comment" });
		expect(searchRes.results.length).toBe(1);
		const entry = searchRes.results[0].entry;
		expect(entry.id).toBe("manual-inline-comment");
		expect(entry.disableModelInvocation).toBe(true);
		expect(entry.executionPolicy).toBe("manual_invocation_only");
		expect(entry.description).toBe("");
		expect(entry.triggers).toEqual(["manual", "inline"]);
		expect(JSON.stringify(searchRes)).not.toContain("RESTRICTED_MANUAL_ONLY_BODY_PARAGRAPH");

		const loadBlocked = await router.load({ id: "manual-inline-comment" });
		expect(loadBlocked.ok).toBe(false);
		expect(loadBlocked.blocked).toBe(true);
		expect(loadBlocked.reason).toBe("disable_model_invocation");
		expect(loadBlocked.entry.description).toBe("");
		expect(loadBlocked.content).toBeUndefined();
		expect(JSON.stringify(loadBlocked)).not.toContain("RESTRICTED_MANUAL_ONLY_BODY_PARAGRAPH");

		const loadAllowed = await router.load({
			id: "manual-inline-comment",
			allowManualOnly: true,
		});
		expect(loadAllowed.ok).toBe(true);
		expect(loadAllowed.blocked).toBe(false);
		expect(loadAllowed.content).toContain("RESTRICTED_MANUAL_ONLY_BODY_PARAGRAPH");

		// Verify quoted and uppercase variants also parse as disableModelInvocation === true without leaking headings/body
		const index = await router.listIndex();
		const quotedEntry = index.find((e) => e.id === "manual-quoted-comment")!;
		const upperEntry = index.find((e) => e.id === "manual-upper-comment")!;
		expect(quotedEntry.name).toBe("manual-quoted-comment");
		expect(quotedEntry.disableModelInvocation).toBe(true);
		expect(quotedEntry.executionPolicy).toBe("manual_invocation_only");
		expect(quotedEntry.description).toBe("");
		expect(upperEntry.name).toBe("manual-upper-comment");
		expect(upperEntry.disableModelInvocation).toBe(true);
		expect(upperEntry.executionPolicy).toBe("manual_invocation_only");
		expect(upperEntry.description).toBe("");
		expect(JSON.stringify(index)).not.toContain("SECRET_HEADING_MUST_NOT_LEAK");
		expect(JSON.stringify(index)).not.toContain("SECRET_UPPER_HEADING");
		expect(JSON.stringify(index)).not.toContain("RESTRICTED_QUOTED_BODY_PARAGRAPH");
		expect(JSON.stringify(index)).not.toContain("RESTRICTED_UPPER_BODY_PARAGRAPH");
	});

	it("fails closed on oversized (>16 KiB) workspace frontmatter and enforces allowManualOnly", async () => {
		const root = await makeTempDir();
		const wsDir = path.join(root, "workspace");
		const skillDir = path.join(wsDir, "padded-ws-manual");
		await fs.mkdir(skillDir, { recursive: true });

		const paddingLines = Array.from({ length: 180 }, (_, i) => `# padding-line-${i} ${"x".repeat(90)}`).join("\n");
		const content = [
			"---",
			"name: Padded Workspace Manual",
			paddingLines,
			"disable-model-invocation: true # manual only",
			"---",
			"# Padded Workspace Manual",
			"WS_PADDED_MANUAL_SECRET_BODY",
		].join("\n");

		expect(Buffer.byteLength(paddingLines, "utf8")).toBeGreaterThan(16 * 1024);
		await fs.writeFile(path.join(skillDir, "SKILL.md"), content, "utf8");

		const router = new SkillRouter({
			skillRoots: [{ dir: wsDir, trustLevel: "workspace" }],
		});

		const searchRes = await router.search({ query: "padded-ws-manual" });
		expect(searchRes.results.length).toBe(1);
		const entry = searchRes.results[0].entry;
		expect(entry.id).toBe("padded-ws-manual");
		expect(entry.disableModelInvocation).toBe(true);
		expect(entry.executionPolicy).toBe("manual_invocation_only");
		expect(entry.description).toBe("");
		expect(JSON.stringify(searchRes)).not.toContain("WS_PADDED_MANUAL_SECRET_BODY");

		const blocked = await router.load({ id: "padded-ws-manual" });
		expect(blocked.ok).toBe(false);
		expect(blocked.blocked).toBe(true);
		expect(blocked.reason).toBe("disable_model_invocation");
		expect(blocked.content).toBeUndefined();
		expect(blocked.entry.disableModelInvocation).toBe(true);
		expect(blocked.entry.executionPolicy).toBe("manual_invocation_only");
		expect(blocked.entry.description).toBe("");
		expect(JSON.stringify(blocked)).not.toContain("WS_PADDED_MANUAL_SECRET_BODY");

		const allowed = await router.load({ id: "padded-ws-manual", allowManualOnly: true });
		expect(allowed.ok).toBe(true);
		expect(allowed.blocked).toBe(false);
		expect(allowed.content).toContain("WS_PADDED_MANUAL_SECRET_BODY");
	});

	it("fails closed on oversized (>4 KiB) external frontmatter, caps scan reads <=4096 bytes, and enforces dual-gate", async () => {
		const root = await makeTempDir();
		const extDir = path.join(root, "external");
		const skillDir = path.join(extDir, "padded-ext-manual");
		await fs.mkdir(skillDir, { recursive: true });

		const paddingLines = Array.from({ length: 60 }, (_, i) => `# ext-padding-${i} ${"y".repeat(80)}`).join("\n");
		const content = [
			"---",
			"name: Padded External Manual",
			paddingLines,
			"disable-model-invocation: true # manual only",
			"---",
			"# Padded External Manual",
			"EXT_PADDED_MANUAL_SECRET_BODY",
		].join("\n");

		expect(Buffer.byteLength(paddingLines, "utf8")).toBeGreaterThan(4096);
		const skillPath = path.join(skillDir, "SKILL.md");
		await fs.writeFile(skillPath, content, "utf8");
		const skillReal = await fs.realpath(skillPath);

		const router = new SkillRouter({
			skillRoots: [{ dir: extDir, trustLevel: "external" }],
		});

		const readBytesByFile = new Map<string, number>();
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
				}
				return res;
			}) as typeof handle.read;
			return handle;
		});

		try {
			const searchRes = await router.search({ query: "padded-ext-manual" });
			expect(searchRes.results.length).toBe(1);
			const entry = searchRes.results[0].entry;
			expect(entry.id).toBe("padded-ext-manual");
			expect(entry.disableModelInvocation).toBe(true);
			expect(entry.executionPolicy).toBe("manual_invocation_only");
			expect(entry.description).toBe("");
			expect(readBytesByFile.get(skillReal)).toBeLessThanOrEqual(4096);
			expect(JSON.stringify(searchRes)).not.toContain("EXT_PADDED_MANUAL_SECRET_BODY");

			readBytesByFile.clear();
			const blocked = await router.load({ id: "padded-ext-manual", allowExternal: true });
			expect(blocked.ok).toBe(false);
			expect(blocked.blocked).toBe(true);
			expect(blocked.reason).toBe("disable_model_invocation");
			expect(blocked.content).toBeUndefined();
			expect(blocked.entry.disableModelInvocation).toBe(true);
			expect(blocked.entry.executionPolicy).toBe("manual_invocation_only");
			expect(blocked.entry.description).toBe("");
			expect(readBytesByFile.get(skillReal)).toBeLessThanOrEqual(4096);
			expect(JSON.stringify(blocked)).not.toContain("EXT_PADDED_MANUAL_SECRET_BODY");
		} finally {
			openSpy.mockRestore();
		}

		const allowed = await router.load({
			id: "padded-ext-manual",
			allowExternal: true,
			allowManualOnly: true,
		});
		expect(allowed.ok).toBe(true);
		expect(allowed.blocked).toBe(false);
		expect(allowed.content).toContain("EXT_PADDED_MANUAL_SECRET_BODY");
	});
});
