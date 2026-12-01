import fs from "node:fs/promises";
import path from "node:path";

const BLOCKED_PATH_SEGMENTS = new Set(["data-private", ".ssh", "keys"]);
const SKIP_WALK_DIRS = new Set(["node_modules", ".git", "dist"]);

export interface KbStoreOptions {
	workspaceAllow: string[];
}

export interface KbSearchResult {
	path: string;
	title: string;
	snippet: string;
	score: number;
}

export interface KbCompileResult {
	sources: string[];
	summary: string;
}

function hasBlockedSegment(filePath: string): boolean {
	const normalized = filePath.replaceAll("\\", "/");
	const segments = normalized.split("/").filter(Boolean);
	return segments.some((seg) => BLOCKED_PATH_SEGMENTS.has(seg.toLowerCase()));
}

function isWithinRoot(targetRealPath: string, rootRealPath: string): boolean {
	const rel = path.relative(rootRealPath, targetRealPath);
	return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
}

function tokenize(text: string): string[] {
	return text
		.toLowerCase()
		.split(/[^\p{L}\p{N}_-]+/u)
		.filter((t) => t.length > 0);
}

function extractTitle(content: string, fallbackPath: string): string {
	const lines = content.split(/\r?\n/);
	for (const line of lines) {
		const trimmed = line.trim();
		if (trimmed.startsWith("#")) {
			return trimmed.replace(/^#+\s*/, "").trim();
		}
	}
	return path.basename(fallbackPath);
}

function extractSnippet(content: string, query: string): string {
	const clean = content.replace(/\r?\n/g, " ").replace(/\s+/g, " ").trim();
	if (!query) return clean.slice(0, 240);
	const idx = clean.toLowerCase().indexOf(query.toLowerCase());
	if (idx < 0) return clean.slice(0, 240);
	const start = Math.max(0, idx - 60);
	return clean.slice(start, start + 240);
}

export class KbStore {
	private readonly workspaceAllow: string[];

	constructor(options: KbStoreOptions) {
		this.workspaceAllow = options.workspaceAllow ?? [];
	}

	private async resolveAllowedRoots(): Promise<string[]> {
		const roots: string[] = [];
		for (const root of this.workspaceAllow) {
			try {
				const real = await fs.realpath(root);
				roots.push(real);
			} catch {
				// Ignore non-existent allow root
			}
		}
		return roots;
	}

	async assertAllowedMarkdownPath(targetPath: string, cachedRoots?: string[]): Promise<string> {
		if (!targetPath || typeof targetPath !== "string") {
			throw new Error("Invalid markdown path");
		}
		if (hasBlockedSegment(targetPath)) {
			throw new Error(`Access blocked for sensitive path: ${targetPath}`);
		}
		const roots = cachedRoots ?? (await this.resolveAllowedRoots());
		if (roots.length === 0) {
			throw new Error("No allowed workspace roots configured");
		}

		const realTarget = await fs.realpath(targetPath);
		if (hasBlockedSegment(realTarget)) {
			throw new Error(`Access blocked for sensitive resolved path: ${realTarget}`);
		}
		if (!realTarget.toLowerCase().endsWith(".md")) {
			throw new Error(`Only .md documents are allowed: ${realTarget}`);
		}

		const allowed = roots.some((root) => isWithinRoot(realTarget, root));
		if (!allowed) {
			throw new Error(`Path escapes allowed workspace roots: ${targetPath}`);
		}
		return realTarget;
	}

	private async collectAllowedMarkdownFiles(): Promise<string[]> {
		const roots = await this.resolveAllowedRoots();
		const results: string[] = [];
		const visitedDirs = new Set<string>();

		const walk = async (dir: string): Promise<void> => {
			if (hasBlockedSegment(dir)) return;
			let realDir: string;
			try {
				realDir = await fs.realpath(dir);
			} catch {
				return;
			}
			if (hasBlockedSegment(realDir)) return;
			if (!roots.some((root) => isWithinRoot(realDir, root))) return;
			if (visitedDirs.has(realDir)) return;
			visitedDirs.add(realDir);

			let entries;
			try {
				entries = await fs.readdir(realDir, { withFileTypes: true });
			} catch {
				return;
			}

			for (const entry of entries) {
				const nameLower = entry.name.toLowerCase();
				if (BLOCKED_PATH_SEGMENTS.has(nameLower) || SKIP_WALK_DIRS.has(nameLower)) {
					continue;
				}
				const fullPath = path.join(realDir, entry.name);
				if (entry.isDirectory()) {
					await walk(fullPath);
				} else if (entry.isFile() || entry.isSymbolicLink()) {
					if (!nameLower.endsWith(".md")) continue;
					try {
						const safeReal = await this.assertAllowedMarkdownPath(fullPath, roots);
						if (!results.includes(safeReal)) {
							results.push(safeReal);
						}
					} catch {
						// Blocked or escaped symlink; skip silently during discovery
					}
				}
			}
		};

		for (const root of roots) {
			await walk(root);
		}
		return results;
	}

	async search(input: { query: string; limit?: number }): Promise<KbSearchResult[]> {
		const query = (input.query ?? "").trim();
		const limit = Math.max(1, Math.min(50, input.limit ?? 10));
		const files = await this.collectAllowedMarkdownFiles();
		const queryLower = query.toLowerCase();
		const queryTokens = tokenize(query);

		const results: KbSearchResult[] = [];
		for (const filePath of files) {
			let content: string;
			try {
				content = await fs.readFile(filePath, "utf8");
			} catch {
				continue;
			}
			const lower = content.toLowerCase();
			let score = 0;
			if (queryTokens.length === 0) {
				score = 1;
			} else {
				if (lower.includes(queryLower)) score += 3;
				const docTokens = new Set(tokenize(content));
				for (const qt of queryTokens) {
					if (docTokens.has(qt)) score += 2;
					else if (lower.includes(qt)) score += 1;
				}
			}

			if (score > 0) {
				results.push({
					path: filePath,
					title: extractTitle(content, filePath),
					snippet: extractSnippet(content, query),
					score,
				});
			}
		}

		results.sort((a, b) => b.score - a.score || a.path.localeCompare(b.path));
		return results.slice(0, limit);
	}

	async compile(input: { query?: string; paths?: string[]; limit?: number }): Promise<KbCompileResult> {
		const roots = await this.resolveAllowedRoots();
		const targetPaths: string[] = [];

		if (Array.isArray(input.paths) && input.paths.length > 0) {
			for (const p of input.paths) {
				const safeReal = await this.assertAllowedMarkdownPath(p, roots);
				targetPaths.push(safeReal);
			}
		} else {
			const hits = await this.search({
				query: input.query ?? "",
				limit: input.limit ?? 5,
			});
			for (const h of hits) {
				targetPaths.push(h.path);
			}
		}

		const sections: string[] = [];
		for (const filePath of targetPaths) {
			const content = await fs.readFile(filePath, "utf8");
			const title = extractTitle(content, filePath);
			const bullets = content
				.split(/\r?\n/)
				.map((l) => l.trim())
				.filter((l) => l.length > 0 && !l.startsWith("#"))
				.slice(0, 6);
			sections.push(`## ${title}\nSource: ${filePath}\n${bullets.join("\n")}`);
		}

		return {
			sources: targetPaths,
			summary: sections.join("\n\n"),
		};
	}
}
