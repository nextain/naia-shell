import { execFileSync, spawnSync } from "node:child_process";
import {
	chmodSync,
	cpSync,
	existsSync,
	lstatSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	renameSync,
	rmSync,
	statSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const shellDir = fileURLToPath(new URL("../", import.meta.url));
const repoDir = resolve(shellDir, "../..");
const miniAppsRepo = "https://github.com/nextain/naia-shell.git";
const miniAppsCommit = "0912f5016a2ae81c028d375dfc7dbd837d9ba6bb";
const apps = [
	{ name: "charcard", slug: "naia-charcard", id: "land.naia.charcard", inShell: true },
	{ name: "slides", slug: "naia-slides", id: "land.naia.slides", inShell: true },
	{ name: "ieumoffice", slug: "ieumoffice", id: "land.naia.ieumoffice" },
	{
		name: "cafelua-tarot",
		slug: "cafelua-tarot",
		id: "land.naia.cafelua-tarot",
	},
];

function git(cwd, ...args) {
	execFileSync("git", args, {
		cwd,
		stdio: "inherit",
		env: { ...process.env, GIT_TERMINAL_PROMPT: "0" },
		timeout: 120_000,
	});
}

function extractMiniAppSources(scratchDir) {
	let sourceRepo = repoDir;
	const local = spawnSync(
		"git",
		["cat-file", "-e", `${miniAppsCommit}^{commit}`],
		{
			cwd: repoDir,
			stdio: "ignore",
		},
	);
	if (local.status !== 0) {
		console.log(`[web-hosted-apps] Fetching source commit ${miniAppsCommit}`);
		sourceRepo = join(scratchDir, "git-source");
		mkdirSync(sourceRepo);
		git(sourceRepo, "init", "--quiet");
		git(
			sourceRepo,
			"fetch",
			"--quiet",
			"--depth=1",
			"--no-tags",
			miniAppsRepo,
			miniAppsCommit,
		);
	} else {
		console.log(
			`[web-hosted-apps] Using local source commit ${miniAppsCommit}`,
		);
	}

	const archive = join(scratchDir, "mini-apps.tar");
	const files = ["src", "package.json", "tsconfig.json"];
	for (const { name } of apps.filter(({ inShell }) => !inShell)) {
		files.push(`${name}.html`, `vite.${name}.config.ts`);
	}
	git(
		sourceRepo,
		"archive",
		`--output=${archive}`,
		miniAppsCommit,
		...files.map((file) => `packages/shell/${file}`),
	);
	execFileSync("tar", ["-xf", archive, "-C", scratchDir], { stdio: "inherit" });

	const sourceDir = join(scratchDir, "packages", "shell");
	// The pinned builds use the Shell's existing, lockfile-installed Vite dependencies.
	symlinkSync(
		join(shellDir, "node_modules"),
		join(sourceDir, "node_modules"),
		"junction",
	);
	return sourceDir;
}

function requireBuiltFile(appDir, asset) {
	const base = new URL("https://example.invalid/hosted-app/");
	const url = new URL(asset, base);
	const filePath = decodeURIComponent(url.pathname.slice(base.pathname.length));
	if (
		asset.startsWith("/") ||
		/^[a-z][a-z\d+.-]*:/i.test(asset) ||
		!url.href.startsWith(base.href) ||
		isAbsolute(filePath) ||
		filePath.split(/[/\\]/).includes("..")
	) {
		throw new Error(`Asset must stay under the hosted app directory: ${asset}`);
	}
	const file = join(appDir, filePath);
	const stat = statSync(file, { throwIfNoEntry: false });
	if (!stat?.isFile() || stat.size === 0) {
		throw new Error(`Missing or empty hosted app file: ${asset}`);
	}
	return file;
}

const FORBIDDEN_STATIC_HOSTED_SLUGS = ["llm-atlas"];

export const DEV_BREAKWATER_ENV = "NAIA_BREAKWATER_DIST";
export const DEV_BREAKWATER_APP = {
	slug: "naia-breakwater",
	id: "land.naia.breakwater",
};

const DEV_BREAKWATER_VERSION_RE = /^[0-9A-Za-z._+-]{1,64}$/;
const ALLOWED_BREAKWATER_PERMISSIONS = new Set([
	"model.ask",
	"speech",
	"locale",
	"storage",
]);

function assertNoSymlinksInTree(rootDir) {
	const rootStat = lstatSync(rootDir, { throwIfNoEntry: false });
	if (!rootStat) {
		throw new Error(`Bundle directory does not exist: ${rootDir}`);
	}
	if (rootStat.isSymbolicLink()) {
		throw new Error(`Symlink is not allowed for bundle root: ${rootDir}`);
	}
	if (!rootStat.isDirectory()) {
		throw new Error(`Bundle path is not a directory: ${rootDir}`);
	}
	const walk = (dir) => {
		for (const entry of readdirSync(dir)) {
			const entryPath = join(dir, entry);
			const st = lstatSync(entryPath);
			if (st.isSymbolicLink()) {
				throw new Error(`Symlink is not allowed in hosted app bundle: ${entryPath}`);
			}
			if (st.isDirectory()) {
				walk(entryPath);
			} else if (!st.isFile()) {
				throw new Error(`Unsupported non-file entry in hosted app bundle: ${entryPath}`);
			}
		}
	};
	walk(rootDir);
}

function collectHtmlAssets(html) {
	const scripts = [
		...html.matchAll(/<script\s[^>]*\bsrc=["']([^"']+)["']/gi),
	].map((m) => m[1]);
	const links = [];
	for (const match of html.matchAll(/<link\s[^>]*>/gi)) {
		const tag = match[0];
		const relMatch = tag.match(/\brel=["']([^"']+)["']/i);
		const hrefMatch = tag.match(/\bhref=["']([^"']+)["']/i);
		if (!relMatch || !hrefMatch) continue;
		const rel = relMatch[1].trim().toLowerCase();
		if (rel === "stylesheet" || rel === "icon") {
			links.push(hrefMatch[1]);
		}
	}
	const images = [
		...html.matchAll(/<img\s[^>]*\bsrc=["']([^"']+)["']/gi),
	].map((m) => m[1]);
	return { scripts, links, images };
}

function validateBreakwaterBundleDir(appDir) {
	assertNoSymlinksInTree(appDir);
	const manifest = JSON.parse(
		readFileSync(requireBuiltFile(appDir, "app.json"), "utf8"),
	);
	if (!manifest || typeof manifest !== "object" || Array.isArray(manifest)) {
		throw new Error("Invalid app.json object");
	}
	if (manifest.id !== DEV_BREAKWATER_APP.id) {
		throw new Error(`Expected app.json id ${DEV_BREAKWATER_APP.id}`);
	}
	const version =
		typeof manifest.version === "string" ? manifest.version.trim() : "";
	if (!version || !DEV_BREAKWATER_VERSION_RE.test(version)) {
		throw new Error(`Invalid app.json version for ${DEV_BREAKWATER_APP.id}`);
	}
	const name = typeof manifest.name === "string" ? manifest.name.trim() : "";
	if (!name) {
		throw new Error(`Expected non-empty app.json name for ${DEV_BREAKWATER_APP.id}`);
	}
	if (
		typeof manifest.iconUrl !== "string" ||
		!manifest.iconUrl.endsWith(".svg")
	) {
		throw new Error("Expected a bundled SVG icon in the app manifest");
	}
	requireBuiltFile(appDir, manifest.iconUrl);
	if (manifest.manifest_version !== 2) {
		throw new Error("Expected manifest_version === 2");
	}
	let permissions;
	if (manifest.permissions !== undefined) {
		if (!Array.isArray(manifest.permissions)) {
			throw new Error("Expected permissions to be an array");
		}
		const seen = new Set();
		for (const perm of manifest.permissions) {
			if (typeof perm !== "string" || !ALLOWED_BREAKWATER_PERMISSIONS.has(perm)) {
				throw new Error(`Disallowed permission in manifest: ${String(perm)}`);
			}
			if (seen.has(perm)) {
				throw new Error(`Duplicate permission in manifest: ${perm}`);
			}
			seen.add(perm);
		}
		permissions = [...manifest.permissions];
	}

	const html = readFileSync(requireBuiltFile(appDir, "index.html"), "utf8");
	const { scripts, links, images } = collectHtmlAssets(html);
	if (!/<html[\s>]/i.test(html) || scripts.length === 0) {
		throw new Error("index.html is missing a built script entry");
	}
	for (const asset of [...scripts, ...links, ...images]) {
		requireBuiltFile(appDir, asset);
	}

	const names = {};
	if (
		manifest.names &&
		typeof manifest.names === "object" &&
		!Array.isArray(manifest.names)
	) {
		for (const [k, v] of Object.entries(manifest.names)) {
			if (typeof v === "string" && v.trim()) {
				names[k] = v.trim();
			}
		}
	}
	if (Object.keys(names).length === 0) {
		names.ko = name;
		names.en = name;
	}

	return {
		sourceDir: appDir,
		id: DEV_BREAKWATER_APP.id,
		slug: DEV_BREAKWATER_APP.slug,
		version,
		name,
		names,
		description:
			typeof manifest.description === "string" ? manifest.description.trim() : "",
		permissions,
		keepAlive: manifest.keepAlive === true,
	};
}

export function resolveDevBreakwaterBundle(env = process.env) {
	const raw = env?.[DEV_BREAKWATER_ENV]?.trim();
	if (!raw) return null;
	const sourceDir = resolve(raw);
	try {
		return validateBreakwaterBundleDir(sourceDir);
	} catch (error) {
		throw new Error(
			`[web-hosted-apps] ${DEV_BREAKWATER_ENV}: ${error.message}`,
			{ cause: error },
		);
	}
}

export function assertNoStaticAtlasStaging(env = process.env) {
	if (env?.NAIA_LLM_ATLAS_DIST?.trim()) {
		throw new Error(
			"NAIA_LLM_ATLAS_DIST static staging is disabled; land.naia.llm-atlas is served exclusively through the paid app store gateway",
		);
	}
}

export function verifyWebHostedApps(hostedDir, options = {}) {
	for (const slug of FORBIDDEN_STATIC_HOSTED_SLUGS) {
		if (existsSync(join(hostedDir, slug))) {
			throw new Error(
				`[web-hosted-apps] ${slug}: static paid app bundle is forbidden under hosted-apps`,
			);
		}
	}
	const breakwaterDir = join(hostedDir, DEV_BREAKWATER_APP.slug);
	if (options.includeDevBreakwater === true) {
		try {
			validateBreakwaterBundleDir(breakwaterDir);
		} catch (error) {
			throw new Error(
				`[web-hosted-apps] ${DEV_BREAKWATER_APP.slug}: ${error.message}`,
				{ cause: error },
			);
		}
	} else if (lstatSync(breakwaterDir, { throwIfNoEntry: false })) {
		throw new Error(
			`[web-hosted-apps] ${DEV_BREAKWATER_APP.slug}: DEV-only app bundle is forbidden under hosted-apps`,
		);
	}
	for (const { slug, id } of apps) {
		const appDir = join(hostedDir, slug);
		try {
			const manifest = JSON.parse(
				readFileSync(requireBuiltFile(appDir, "app.json"), "utf8"),
			);
			if (
				manifest.id !== id ||
				typeof manifest.version !== "string" ||
				!manifest.version.trim()
			) {
				throw new Error(`Expected a versioned manifest for ${id}`);
			}
			if (
				typeof manifest.iconUrl !== "string" ||
				!manifest.iconUrl.endsWith(".svg")
			) {
				throw new Error("Expected a bundled SVG icon in the app manifest");
			}
			requireBuiltFile(appDir, manifest.iconUrl);
			const html = readFileSync(requireBuiltFile(appDir, "index.html"), "utf8");
			const scripts = [
				...html.matchAll(/<script\s[^>]*\bsrc=["']([^"']+)["']/gi),
			];
			if (!/<html[\s>]/i.test(html) || scripts.length === 0) {
				throw new Error("index.html is missing a built script entry");
			}
			const styles = html.matchAll(
				/<link\s+rel=["']stylesheet["'][^>]*\bhref=["']([^"']+)["']/gi,
			);
			for (const [, asset] of [...scripts, ...styles])
				requireBuiltFile(appDir, asset);
		} catch (error) {
			throw new Error(`[web-hosted-apps] ${slug}: ${error.message}`, {
				cause: error,
			});
		}
	}
}

// Only the temporary web build consumes this stylesheet. The pinned source
// revision, standalone releases and the app's JS and manifest stay unchanged.
function addHostedTarotStyles(sourceDir) {
	const entry = join(sourceDir, "cafelua-tarot.html");
	const html = readFileSync(entry, "utf8");
	if (!html.includes("</head>")) throw new Error("Missing Cafe Lua HTML head");
	for (const file of ["hosted-tarot.css", "touch-targets.css"])
		cpSync(join(shellDir, "src/styles", file), join(sourceDir, file));
	writeFileSync(entry, html.replace("</head>", '<link rel="stylesheet" href="./hosted-tarot.css" /></head>'));
}

export function stageWebHostedApps(outDir, env = process.env) {
	assertNoStaticAtlasStaging(env);
	const devBreakwater = resolveDevBreakwaterBundle(env);
	const scratchDir = mkdtempSync(join(tmpdir(), "naia-web-hosted-apps-"));
	try {
		const sourceDir = extractMiniAppSources(scratchDir);
		addHostedTarotStyles(sourceDir);
		const staged = mkdtempSync(join(outDir, ".hosted-apps-"));
		const vite = join(shellDir, "node_modules/vite/bin/vite.js");
		try {
			for (const { name, slug, inShell } of apps) {
				const cwd = inShell ? shellDir : sourceDir;
				const target = join(staged, slug);
				console.log(`[web-hosted-apps] Building ${slug}`);
				execFileSync(
					process.execPath,
					[
						vite,
						"build",
						"--config",
						`vite.${name}.config.ts`,
						...(inShell ? ["--mode", "web", "--outDir", target] : []),
					],
					{ cwd, stdio: "inherit" },
				);
				if (!inShell) {
					// The pinned configs rename the HTML inside their default dist-*.
					cpSync(join(cwd, `dist-${name}`), target, { recursive: true });
				}
			}
			if (devBreakwater) {
				console.log(
					`[web-hosted-apps] Staging DEV app ${devBreakwater.slug} (${devBreakwater.version})`,
				);
				cpSync(
					devBreakwater.sourceDir,
					join(staged, DEV_BREAKWATER_APP.slug),
					{ recursive: true, dereference: false },
				);
			}
			verifyWebHostedApps(staged, {
				includeDevBreakwater: Boolean(devBreakwater),
			});
			chmodSync(staged, 0o755);
			const hostedDir = join(outDir, "hosted-apps");
			rmSync(hostedDir, { recursive: true, force: true });
			renameSync(staged, hostedDir);
			const totalStaged = apps.length + (devBreakwater ? 1 : 0);
			console.log(`[web-hosted-apps] Staged ${totalStaged} app bundles`);
		} finally {
			rmSync(staged, { recursive: true, force: true });
		}
	} finally {
		rmSync(scratchDir, { recursive: true, force: true });
	}
}
