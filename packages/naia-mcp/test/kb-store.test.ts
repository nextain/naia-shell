import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { KbStore } from "../src/kb-store.js";

const tempDirs: string[] = [];

async function makeTempDir(): Promise<string> {
	const dir = await fs.mkdtemp(path.join(os.tmpdir(), "naia-mcp-kb-"));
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

describe("KbStore", () => {
	it("searches and compiles allowed workspace .md files while blocking data-private/, .ssh/, keys/, and symlink escapes", async () => {
		const root = await makeTempDir();
		const allowedWs = path.join(root, "workspace");
		const outsideDir = path.join(root, "outside");

		await fs.mkdir(path.join(allowedWs, "docs"), { recursive: true });
		await fs.mkdir(path.join(allowedWs, "data-private"), { recursive: true });
		await fs.mkdir(path.join(allowedWs, ".ssh"), { recursive: true });
		await fs.mkdir(path.join(allowedWs, "keys"), { recursive: true });
		await fs.mkdir(outsideDir, { recursive: true });

		await fs.writeFile(
			path.join(allowedWs, "docs", "bridge-guide.md"),
			"# NAIA Bridge Architecture\n\nUses MCP stdio and single active lease handoff.\n- Key point: namespace separation\n",
			"utf8",
		);
		await fs.writeFile(
			path.join(allowedWs, "data-private", "secret-plan.md"),
			"# Private Plan\n\nMCP stdio private diary entry\n",
			"utf8",
		);
		await fs.writeFile(
			path.join(allowedWs, ".ssh", "config.md"),
			"# SSH Config\n\nMCP stdio ssh secret\n",
			"utf8",
		);
		await fs.writeFile(
			path.join(allowedWs, "keys", "api-keys.md"),
			"# API Keys\n\nMCP stdio keys secret\n",
			"utf8",
		);
		await fs.writeFile(
			path.join(outsideDir, "escaped.md"),
			"# Escaped\n\nMCP stdio outside workspace\n",
			"utf8",
		);

		// Symlink inside allowed workspace pointing outside
		await fs.symlink(
			path.join(outsideDir, "escaped.md"),
			path.join(allowedWs, "docs", "symlink-escape.md"),
		);

		const kb = new KbStore({ workspaceAllow: [allowedWs] });

		const hits = await kb.search({ query: "MCP stdio" });
		expect(hits).toHaveLength(1);
		expect(hits[0].path).toContain("bridge-guide.md");
		expect(hits[0].path).not.toContain("data-private");
		expect(hits[0].path).not.toContain(".ssh");
		expect(hits[0].path).not.toContain("keys");
		expect(hits[0].path).not.toContain("escaped.md");

		const compiled = await kb.compile({ query: "MCP stdio" });
		expect(compiled.sources).toHaveLength(1);
		expect(compiled.summary).toContain("NAIA Bridge Architecture");
		expect(compiled.summary).not.toContain("Private Plan");

		// Explicit path traversal & blocked directory attempts
		await expect(
			kb.compile({ paths: [path.join(allowedWs, "docs", "..", "..", "outside", "escaped.md")] }),
		).rejects.toThrow();
		await expect(
			kb.compile({ paths: [path.join(allowedWs, "data-private", "secret-plan.md")] }),
		).rejects.toThrow();
		await expect(
			kb.compile({ paths: [path.join(allowedWs, ".ssh", "config.md")] }),
		).rejects.toThrow();
		await expect(
			kb.compile({ paths: [path.join(allowedWs, "keys", "api-keys.md")] }),
		).rejects.toThrow();
		await expect(
			kb.compile({ paths: [path.join(allowedWs, "docs", "symlink-escape.md")] }),
		).rejects.toThrow();
	});
});
