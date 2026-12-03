import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
	EMBED_FALLBACK_MODULE,
	resolveEmbedPaths,
	shouldUseEmbedFallback,
} from "../web-adk-embed.mjs";
import { extractKioskToolFiles } from "../../src/components/kiosk-tool-files";

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
	const dir = mkdtempSync(path.join(os.tmpdir(), prefix));
	tempDirs.push(dir);
	return dir;
}

afterEach(() => {
	while (tempDirs.length > 0) {
		const dir = tempDirs.pop();
		if (dir) rmSync(dir, { recursive: true, force: true });
	}
});

describe("web-adk-embed fallback policy", () => {
	it("enables fallback for standalone desktop builds when NAIA_WEB_ADK_REPO is unset and sibling naia-adk is absent", () => {
		const missingRepo = path.join(makeTempDir("adk-embed-missing-"), "naia-adk");
		const embedPaths = resolveEmbedPaths(missingRepo);
		expect(
			shouldUseEmbedFallback({
				isWeb: false,
				isVitest: false,
				env: {},
				embedPaths,
			}),
		).toBe(true);
	});

	it("fails closed for desktop builds when NAIA_WEB_ADK_REPO is explicitly set to a missing path", () => {
		const missingRepo = path.join(makeTempDir("adk-embed-explicit-"), "naia-adk");
		const embedPaths = resolveEmbedPaths(missingRepo);
		expect(
			shouldUseEmbedFallback({
				isWeb: false,
				isVitest: false,
				env: { NAIA_WEB_ADK_REPO: missingRepo },
				embedPaths,
			}),
		).toBe(false);
	});

	it("fails closed for web builds even when NAIA_WEB_ADK_REPO is unset", () => {
		const missingRepo = path.join(makeTempDir("adk-embed-web-"), "naia-adk");
		const embedPaths = resolveEmbedPaths(missingRepo);
		expect(
			shouldUseEmbedFallback({
				isWeb: true,
				isVitest: false,
				env: {},
				embedPaths,
			}),
		).toBe(false);
	});

	it("disables fallback when embed entry and css both exist", () => {
		const adkRepo = makeTempDir("adk-embed-present-");
		const embedPaths = resolveEmbedPaths(adkRepo);
		mkdirSync(embedPaths.dir, { recursive: true });
		writeFileSync(embedPaths.entry, "export const EMBED_TABS = [];\n");
		writeFileSync(embedPaths.css, ".ax-embed {}\n");
		expect(
			shouldUseEmbedFallback({
				isWeb: false,
				isVitest: false,
				env: {},
				embedPaths,
			}),
		).toBe(false);
	});

	it("enables fallback under Vitest when embed files are absent", () => {
		const missingRepo = path.join(makeTempDir("adk-embed-vitest-"), "naia-adk");
		const embedPaths = resolveEmbedPaths(missingRepo);
		expect(
			shouldUseEmbedFallback({
				isWeb: true,
				isVitest: true,
				env: { NAIA_WEB_ADK_REPO: missingRepo },
				embedPaths,
			}),
		).toBe(true);
	});

	it("exports EMBED_FALLBACK_MODULE with EMBED_TABS and AxDashboardEmbed", () => {
		expect(EMBED_FALLBACK_MODULE).toContain("export const EMBED_TABS");
		expect(EMBED_FALLBACK_MODULE).toContain("export function AxDashboardEmbed");
		expect(EMBED_FALLBACK_MODULE).toContain("ax-embed-unavailable");
	});
});

describe("kiosk-tool-files deferred bundle boundary", () => {
	it("extracts normalized kiosk evidence paths without pulling ToolActivity into chat-presentation", () => {
		const chatPresentationSrc = readFileSync(
			path.resolve(__dirname, "../../src/components/chat-presentation.tsx"),
			"utf8",
		);
		expect(chatPresentationSrc).not.toMatch(/from\s+["']\.\/ToolActivity["']/);
		const mainSrc = readFileSync(
			path.resolve(__dirname, "../../src/main.tsx"),
			"utf8",
		);
		expect(mainSrc).not.toMatch(/from\s+["']\.\/lib\/web-runtime\/auto-install["']/);
		expect(
			extractKioskToolFiles({
				toolCallId: "t1",
				toolName: "read_file",
				status: "success",
				args: { path: "knowledge/intro.md" },
				output: "Read AGENTS.md and nextain-ir-public.md",
			}),
		).toEqual(["AGENTS.md", "slides/nextain-ir-public.md", "knowledge/intro.md"]);
	});
});
