import { describe, expect, it } from "vitest";
import { createMemoryWebFs } from "../web-fs";
import {
	compileWorkspaceKb,
	listWorkspaceKbSources,
	searchWorkspaceKb,
} from "../web-kb-bridge";

describe("web-kb-bridge", () => {
	it("scans OPFS knowledge/ and work/docs/ while skipping hidden entries", async () => {
		const fs = createMemoryWebFs();
		await fs.writeBytes(
			"naia-adk/knowledge/architecture.md",
			"# Architecture\nZero-Fork Codex runs inside browser Vivari.",
		);
		await fs.writeBytes(
			"naia-adk/work/docs/notes.txt",
			"Project timeline for Q4 release.",
		);
		await fs.writeBytes("naia-adk/knowledge/.hidden.md", "Should be skipped");
		await fs.writeBytes("naia-adk/work/docs/image.png", Uint8Array.of(1, 2, 3));

		const sources = await listWorkspaceKbSources(fs);
		expect(sources.map((s) => s.path)).toEqual([
			"knowledge/architecture.md",
			"work/docs/notes.txt",
		]);
		expect(sources.every((s) => s.bytes > 0)).toBe(true);
	});

	it("compiles OPFS markdown sources with kb-compiler, persists kb.json, and searches via BM25", async () => {
		const fs = createMemoryWebFs();
		await fs.writeBytes(
			"naia-adk/knowledge/vivari.md",
			[
				"# Vivari Web Runtime",
				"Vivari provides a sandboxed Linux runtime with OPFS workspace mounts.",
				"",
				"## Approval Policy",
				"All host writes require explicit user approval via the modal.",
			].join("\n"),
		);
		await fs.writeBytes(
			"naia-adk/work/docs/deploy.md",
			[
				"# Deployment Checklist",
				"Build both dev and prod web bundles with cross-origin isolation headers.",
			].join("\n"),
		);

		const compiled = await compileWorkspaceKb({ scope: "workspace" }, fs);
		expect(compiled.scope).toBe("workspace");
		expect(compiled.sources).toBe(2);
		expect(compiled.cards).toBeGreaterThan(0);

		const persisted = await fs.readText(
			"naia-adk/naia-settings/knowledge/workspace/kb.json",
		);
		expect(persisted).toBeTruthy();

		const result = await searchWorkspaceKb(
			{ query: "cross-origin isolation bundles", scope: "workspace", limit: 5 },
			fs,
		);
		expect(result.scope).toBe("workspace");
		expect(result.totalCards).toBe(compiled.cards);
		expect(result.hits.length).toBeGreaterThan(0);
		expect(result.hits[0]?.sourceUris.some((u) => u.includes("deploy.md"))).toBe(
			true,
		);
	});

	it("auto-compiles on search when kb.json is missing and rejects invalid scope", async () => {
		const fs = createMemoryWebFs();
		await fs.writeBytes(
			"naia-adk/knowledge/onboarding.md",
			"# Onboarding\nNew members read AGENTS.md first.",
		);

		const res = await searchWorkspaceKb({ query: "AGENTS onboarding" }, fs);
		expect(res.scope).toBe("workspace");
		expect(res.hits.length).toBeGreaterThan(0);

		await expect(
			compileWorkspaceKb({ scope: "../escape" }, fs),
		).rejects.toThrow();
	});

	it("blocks sensitive directories (data-private/, .ssh/, keys/) from scanning and masks secrets on compile", async () => {
		const fs = createMemoryWebFs();
		await fs.writeBytes(
			"naia-adk/work/data-private/private-note.md",
			"# Private\nConfidential data",
		);
		await fs.writeBytes(
			"naia-adk/work/.ssh/config.txt",
			"Host internal",
		);
		await fs.writeBytes(
			"naia-adk/knowledge/keys/service.json",
			JSON.stringify({ secret: "raw" }),
		);
		await fs.writeBytes(
			"naia-adk/work/safe-note.md",
			"# Safe Note\nUse api_key=sk-test-secret-999999 carefully.",
		);

		const sources = await listWorkspaceKbSources(fs);
		expect(sources.map((s) => s.path)).toEqual(["work/safe-note.md"]);

		await compileWorkspaceKb({ scope: "sec-test" }, fs);
		const persisted = await fs.readText(
			"naia-adk/naia-settings/knowledge/sec-test/kb.json",
		);
		expect(persisted).toBeTruthy();
		expect(persisted).not.toContain("sk-test-secret-999999");
		expect(persisted).toContain("[REDACTED]");
	});
});
