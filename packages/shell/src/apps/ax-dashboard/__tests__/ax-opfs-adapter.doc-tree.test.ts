import { describe, expect, it } from "vitest";
import { buildDocTreeFromEntries } from "../ax-opfs-adapter";
import type { AxDocEntry } from "../ax-store";

function makeEntry(path: string, size = 128): AxDocEntry {
	const name = path.split("/").pop() ?? path;
	return {
		path,
		name,
		scope: "docs",
		size,
		preview: "",
	};
}

describe("buildDocTreeFromEntries", () => {
	it("places files directly under work/ cleanly under a single work/ directory without work/docs/work double-nesting", () => {
		const tree = buildDocTreeFromEntries([
			makeEntry("work/docs/welcome.md", 512),
			makeEntry("work/docs/sub/a.md", 64),
			makeEntry("work/career-notice-original.hwp", 4096),
			makeEntry("work/reports/q1.md", 256),
		]);

		// work/docs/welcome.md stays at root
		const welcomeNode = tree.find(
			(n) => n.type === "file" && n.name === "welcome.md",
		);
		expect(welcomeNode).toBeDefined();
		expect(welcomeNode?.path).toBe("work/docs/welcome.md");

		// Top-level work directory exists once
		const workDirs = tree.filter(
			(n) => n.type === "directory" && n.name === "work",
		);
		expect(workDirs).toHaveLength(1);
		const workDir = workDirs[0];
		expect(workDir.path).toBe("work");

		// work/career-notice-original.hwp is a direct child of work/ (1 directory level, zero docs/work nesting)
		const hwpNode = workDir.children?.find(
			(n) => n.type === "file" && n.name === "career-notice-original.hwp",
		);
		expect(hwpNode).toBeDefined();
		expect(hwpNode?.path).toBe("work/career-notice-original.hwp");

		// Nested subdir under work/ (not work/docs/) is work/reports -> q1.md
		const reportsDir = workDir.children?.find(
			(n) => n.type === "directory" && n.name === "reports",
		);
		expect(reportsDir).toBeDefined();
		expect(reportsDir?.path).toBe("work/reports");
		expect(reportsDir?.children?.map((c) => c.path)).toEqual([
			"work/reports/q1.md",
		]);

		// work/docs/sub/a.md remains under work/docs/sub, with NO docs/work node anywhere
		const docsDir = workDir.children?.find(
			(n) => n.type === "directory" && n.name === "docs",
		);
		expect(docsDir).toBeDefined();
		expect(docsDir?.path).toBe("work/docs");
		expect(
			docsDir?.children?.some(
				(n) => n.type === "directory" && n.name === "work",
			),
		).toBe(false);
		const subDir = docsDir?.children?.find(
			(n) => n.type === "directory" && n.name === "sub",
		);
		expect(subDir).toBeDefined();
		expect(subDir?.path).toBe("work/docs/sub");
		expect(subDir?.children?.map((c) => c.path)).toEqual([
			"work/docs/sub/a.md",
		]);
	});
});
