import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { STAGE1_HOSTED_MINI_APPS } from "../../src/lib/app-store-adapter";
import {
	DEV_BREAKWATER_APP,
	DEV_BREAKWATER_ENV,
	resolveDevBreakwaterBundle,
	verifyWebHostedApps,
} from "../web-hosted-apps.mjs";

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

	describe("DEV-only naia-breakwater (Callsign N) staging and validation", () => {
		const validManifest = {
			id: "land.naia.breakwater",
			version: "0.1.3",
			name: "Callsign N",
			names: { ko: "Callsign N", en: "Callsign N" },
			description:
				"제7부두 호위전의 화면 6종과 두 가지 구성을 비교하고 나이아 셸의 무전 연동을 시험합니다.",
			iconUrl: "icon.svg",
			manifest_version: 2,
			permissions: ["model.ask", "speech", "locale", "storage"],
			keepAlive: true,
		};
		const validHtml = [
			"<!doctype html>",
			'<html lang="ko"><head>',
			'<link rel="icon" href="./icon.svg">',
			'<link rel="stylesheet" href="./style.css">',
			'<script defer src="./app.js"></script>',
			"</head><body>",
			'<img src="./icon.svg" alt="">',
			'<img src="./operator.png" alt="">',
			"</body></html>",
		].join("");

		function createBreakwaterBundle(dir: string) {
			mkdirSync(dir, { recursive: true });
			writeFileSync(join(dir, "app.json"), JSON.stringify(validManifest));
			writeFileSync(join(dir, "icon.svg"), "<svg xmlns='http://www.w3.org/2000/svg'/>");
			writeFileSync(join(dir, "style.css"), "body { color: #fff; }");
			writeFileSync(join(dir, "app.js"), "console.log('callsign-n');");
			writeFileSync(join(dir, "operator.png"), "PNGDATA");
			writeFileSync(join(dir, "index.html"), validHtml);
		}

		it("returns null when NAIA_BREAKWATER_DIST is unset or empty", () => {
			expect(resolveDevBreakwaterBundle({})).toBeNull();
			expect(resolveDevBreakwaterBundle({ [DEV_BREAKWATER_ENV]: "   " })).toBeNull();
		});

		it("PROD rejects any stale hosted-apps/naia-breakwater directory", () => {
			const bwDir = join(root, DEV_BREAKWATER_APP.slug);
			createBreakwaterBundle(bwDir);
			expect(() => verifyWebHostedApps(root)).toThrow(/naia-breakwater.*forbidden/i);
			expect(() =>
				verifyWebHostedApps(root, { includeDevBreakwater: false }),
			).toThrow(/naia-breakwater.*forbidden/i);
		});

		it("DEV accepts a valid Callsign N bundle via resolveDevBreakwaterBundle and verifyWebHostedApps", () => {
			const bwDir = join(root, DEV_BREAKWATER_APP.slug);
			createBreakwaterBundle(bwDir);
			const resolved = resolveDevBreakwaterBundle({
				[DEV_BREAKWATER_ENV]: bwDir,
			});
			expect(resolved).toMatchObject({
				sourceDir: bwDir,
				id: "land.naia.breakwater",
				slug: "naia-breakwater",
				version: "0.1.3",
				name: "Callsign N",
				names: { ko: "Callsign N", en: "Callsign N" },
				permissions: ["model.ask", "speech", "locale", "storage"],
				keepAlive: true,
			});
			expect(() =>
				verifyWebHostedApps(root, { includeDevBreakwater: true }),
			).not.toThrow();
		});

		it("fails closed on missing directory, symlink, wrong id, disallowed permission, or missing/rooted assets", () => {
			expect(() =>
				resolveDevBreakwaterBundle({
					[DEV_BREAKWATER_ENV]: join(root, "does-not-exist"),
				}),
			).toThrow(/does not exist/i);

			const bwDir = join(root, "bw-invalid");
			createBreakwaterBundle(bwDir);

			// Symlink anywhere in tree
			const linkPath = join(bwDir, "evil-link.txt");
			symlinkSync(join(bwDir, "app.js"), linkPath);
			expect(() =>
				resolveDevBreakwaterBundle({ [DEV_BREAKWATER_ENV]: bwDir }),
			).toThrow(/symlink/i);
			rmSync(linkPath);

			// Wrong app.json id
			writeFileSync(
				join(bwDir, "app.json"),
				JSON.stringify({ ...validManifest, id: "land.naia.other" }),
			);
			expect(() =>
				resolveDevBreakwaterBundle({ [DEV_BREAKWATER_ENV]: bwDir }),
			).toThrow(/land\.naia\.breakwater/);

			// Disallowed permission
			writeFileSync(
				join(bwDir, "app.json"),
				JSON.stringify({
					...validManifest,
					permissions: ["model.ask", "fs.write"],
				}),
			);
			expect(() =>
				resolveDevBreakwaterBundle({ [DEV_BREAKWATER_ENV]: bwDir }),
			).toThrow(/Disallowed permission/i);

			// Restore valid manifest, break assets
			writeFileSync(join(bwDir, "app.json"), JSON.stringify(validManifest));

			// Rooted script asset
			writeFileSync(
				join(bwDir, "index.html"),
				validHtml.replace("./app.js", "/app/app.js"),
			);
			expect(() =>
				resolveDevBreakwaterBundle({ [DEV_BREAKWATER_ENV]: bwDir }),
			).toThrow(/Asset must stay under the hosted app directory/);

			// Missing stylesheet
			writeFileSync(join(bwDir, "index.html"), validHtml);
			rmSync(join(bwDir, "style.css"));
			expect(() =>
				resolveDevBreakwaterBundle({ [DEV_BREAKWATER_ENV]: bwDir }),
			).toThrow(/Missing or empty hosted app file: \.\/style\.css/);
			writeFileSync(join(bwDir, "style.css"), "body{}");

			// Missing img asset
			rmSync(join(bwDir, "operator.png"));
			expect(() =>
				resolveDevBreakwaterBundle({ [DEV_BREAKWATER_ENV]: bwDir }),
			).toThrow(/Missing or empty hosted app file: \.\/operator\.png/);
			writeFileSync(join(bwDir, "operator.png"), "PNGDATA");

			// Missing icon.svg
			rmSync(join(bwDir, "icon.svg"));
			expect(() =>
				resolveDevBreakwaterBundle({ [DEV_BREAKWATER_ENV]: bwDir }),
			).toThrow(/Missing or empty hosted app file: icon\.svg/);
		});
	});
});
