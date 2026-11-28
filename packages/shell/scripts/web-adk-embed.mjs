// Single-source resolution of the dashboard embed shell (`@naia-adk/dashboard/embed`).
// The embed TSX/CSS live in the ADK repo (NAIA_WEB_ADK_REPO) and are consumed
// read-only: nothing is copied into this package and no lockfile is touched.
import { createRequire } from "node:module";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";

export const EMBED_SPECIFIER = "@naia-adk/dashboard/embed";
export const EMBED_CSS_VIRTUAL_ID = "virtual:ax-embed-css";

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

/** Compile embed.css with the ADK's own `@tailwindcss/postcss` (Tailwind v4, no preflight). */
export async function compileEmbedCss(paths) {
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
	const result = await postcss([tailwind()]).process(readFileSync(paths.css, "utf8"), {
		from: paths.css,
	});
	return result.css;
}
