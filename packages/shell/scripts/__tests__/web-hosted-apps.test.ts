import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { STAGE1_HOSTED_MINI_APPS } from "../../src/lib/app-store-adapter";
import { verifyWebHostedApps } from "../web-hosted-apps.mjs";

describe("R35 hosted web build artifacts", () => {
	// Native shell panels have no directory under hosted-apps.
	const hosted = STAGE1_HOSTED_MINI_APPS.filter((app) => !app.nativeBuiltIn);
	let root: string;
	const entry = '<html><script defer src="./assets/app.js"></script></html>';

	beforeEach(() => {
		root = mkdtempSync(join(tmpdir(), "web-hosted-apps-test-"));
		for (const { appId, hostedSlug } of hosted) {
			const app = join(root, hostedSlug);
			mkdirSync(join(app, "assets"), { recursive: true });
			writeFileSync(
				join(app, "app.json"),
				JSON.stringify({ id: appId, version: "1.0.0", iconUrl: "icon.svg" }),
			);
			writeFileSync(join(app, "icon.svg"), "<svg/>");
			writeFileSync(join(app, "index.html"), entry);
			writeFileSync(
				join(app, "assets/app.js"),
				"document.body.textContent = 'ready';",
			);
		}
	});

	afterEach(() => rmSync(root, { force: true, recursive: true }));

	it("rejects any stale static llm-atlas bundle under hosted-apps and refuses NAIA_LLM_ATLAS_DIST", async () => {
		const stale = join(root, "llm-atlas");
		mkdirSync(stale, { recursive: true });
		writeFileSync(join(stale, "index.html"), "<!doctype html><html><body>stale</body></html>");
		expect(() => verifyWebHostedApps(root)).toThrow(/llm-atlas/);
		rmSync(stale, { force: true, recursive: true });
		expect(() => verifyWebHostedApps(root)).not.toThrow();

		const { stageWebHostedApps } = await import("../web-hosted-apps.mjs");
		const prev = process.env.NAIA_LLM_ATLAS_DIST;
		process.env.NAIA_LLM_ATLAS_DIST = "/tmp/does-not-matter";
		try {
			expect(() => stageWebHostedApps(root)).toThrow(/paid app store|NAIA_LLM_ATLAS_DIST/i);
		} finally {
			if (prev === undefined) delete process.env.NAIA_LLM_ATLAS_DIST;
			else process.env.NAIA_LLM_ATLAS_DIST = prev;
		}
	});

	it("requires a valid bundle for every built-in store app", () => {
		expect(() => verifyWebHostedApps(root)).not.toThrow();
		for (const { hostedSlug } of hosted) {
			const html = join(root, hostedSlug, "index.html");
			rmSync(html);
			expect(() => verifyWebHostedApps(root)).toThrow(
				`${hostedSlug}: Missing or empty hosted app file: index.html`,
			);
			writeFileSync(html, entry);
		}
	});

	it("rejects a shell fallback with rooted assets", () => {
		writeFileSync(
			join(root, "naia-slides/index.html"),
			entry.replace("./assets/", "/app/assets/"),
		);
		expect(() => verifyWebHostedApps(root)).toThrow(
			"Asset must stay under the hosted app directory",
		);
	});

	it.each(["app.json", "icon.svg", "assets/app.js"])(
		"rejects a bundle missing %s",
		(file) => {
			rmSync(join(root, "cafelua-tarot", file));
			expect(() => verifyWebHostedApps(root)).toThrow(
				/cafelua-tarot: Missing or empty hosted app file/,
			);
		},
	);
});
