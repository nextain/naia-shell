// Single-source resolution of the dashboard embed shell (`@naia-adk/dashboard/embed`).
// The embed TSX/CSS live in the ADK repo (NAIA_WEB_ADK_REPO) and are consumed
// read-only: nothing is copied into this package and no lockfile is touched.
import { createRequire } from "node:module";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";

export const EMBED_SPECIFIER = "@naia-adk/dashboard/embed";
export const EMBED_CSS_VIRTUAL_ID = "virtual:ax-embed-css";

export const EMBED_FALLBACK_MODULE = [
	'import { createElement } from "react";',
	'export const EMBED_TABS = ["docs", "work", "schedule", "decisions"];',
	'export function AxDashboardEmbed({ className = "" } = {}) {',
	'  return createElement(',
	'    "div",',
	'    { className: `ax-embed ${className}`.trim(), "data-testid": "ax-embed-unavailable" },',
	'    "AX dashboard embed is unavailable in this standalone desktop build (built without NAIA_WEB_ADK_REPO)."',
	'  );',
	'}',
].join("\n");

export function resolveAdkRepo(env = process.env, repoRoot = process.cwd()) {
	const configured = env.NAIA_WEB_ADK_REPO?.trim();
	return path.resolve(configured || path.join(repoRoot, "..", "naia-adk"));
}

export function resolveEmbedPaths(adkRepo) {
	const dir = path.join(adkRepo, "packages", "dashboard", "app", "embed");
	return {
		adkRepo,
		dir,
		entry: path.join(dir, "index.ts"),
		css: path.join(dir, "embed.css"),
		dashboardPackageJson: path.join(adkRepo, "packages", "dashboard", "package.json"),
	};
}

/**
 * Decide whether the shell build/test should use the built-in AX embed fallback.
 * - Real embed files present -> false (always use single-source embed).
 * - Vitest with missing embed -> true (unit tests that do not need naia-adk).
 * - Web builds (`--mode web`) -> false (fail-closed: web deploys must ship the real embed).
 * - Explicit `NAIA_WEB_ADK_REPO` with missing files -> false (fail-closed on misconfiguration).
 * - Standalone desktop builds (`!isWeb`) with `NAIA_WEB_ADK_REPO` unset and sibling `../naia-adk`
 *   absent (e.g. installer CI, self-trust-gates) -> true.
 */
export function shouldUseEmbedFallback({
	isWeb = false,
	isVitest = false,
	env = process.env,
	embedPaths,
}) {
	const embedAvailable =
		existsSync(embedPaths.entry) && existsSync(embedPaths.css);
	if (embedAvailable) return false;
	if (isVitest) return true;
	if (isWeb) return false;
	if (env?.NAIA_WEB_ADK_REPO?.trim()) return false;
	return true;
}

/** Hoist `@layer` blocks so utilities are not demoted below a host's unlayered CSS. */
export function unlayerPlugin() {
	return {
		postcssPlugin: "ax-embed-unlayer",
		Once(root) {
			root.walkAtRules("layer", (rule) => {
				if (rule.nodes?.length) rule.replaceWith(rule.nodes);
				else rule.remove();
			});
		},
	};
}

/**
 * Compile embed.css with the ADK's own `@tailwindcss/postcss` (Tailwind v4, no preflight).
 * `extraSources` are host files whose class names (host slot UI) must also be generated.
 */
export async function compileEmbedCss(paths, extraSources = []) {
	if (!existsSync(paths.css)) {
		throw new Error(`[ax-embed] missing ${paths.css}; set NAIA_WEB_ADK_REPO to a checkout with the embed shell`);
	}
	const req = createRequire(paths.dashboardPackageJson);
	const tailwind = req("@tailwindcss/postcss");
	// postcss is a dependency of @tailwindcss/postcss; resolve it from there when the
	// dashboard package itself does not link it (pnpm strict layout).
	const viaTailwind = createRequire(req.resolve("@tailwindcss/postcss"));
	let postcss;
	try {
		postcss = req("postcss");
	} catch {
		postcss = viaTailwind("postcss");
	}
	const input = [
		readFileSync(paths.css, "utf8"),
		...extraSources.map((source) => `@source ${JSON.stringify(source)};`),
	].join("\n");
	const result = await postcss([tailwind(), unlayerPlugin()]).process(input, {
		from: paths.css,
	});
	return result.css;
}
