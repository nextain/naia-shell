#!/usr/bin/env node
/**
 * Stage the workspace `naia-bridge` sidecar (`packages/naia-bridge`) for Tauri
 * desktop installers (`<install_dir>/naia-bridge/bin/naia-bridge.mjs`).
 */
import { spawnSync } from "node:child_process";
import {
	cpSync,
	existsSync,
	mkdirSync,
	readFileSync,
	realpathSync,
	rmSync,
} from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { runProjectPnpm } from "./package-manager.mjs";

const SHELL = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const REPO_ROOT = resolve(SHELL, "../..");
const DEFAULT_SOURCE = resolve(REPO_ROOT, "packages/naia-bridge");
const DEFAULT_MCP_SOURCE = resolve(REPO_ROOT, "packages/naia-mcp");
const DEFAULT_STAGE = resolve(SHELL, "src-tauri/naia-bridge");

const REQUIRED_STAGED_FILES = [
	"bin/naia-bridge.mjs",
	"dist/index.js",
	"package.json",
	"naia-mcp/bin/naia-mcp.mjs",
	"naia-mcp/dist/index.js",
	"naia-mcp/package.json",
];

function stagePackagePayload({ sourceDir, targetDir, repoRoot, label, skipBuild }) {
	if (!existsSync(sourceDir)) {
		throw new Error(`[stage-naia-bridge] ${label} package 없음: ${sourceDir}`);
	}

	const pkgJsonPath = resolve(sourceDir, "package.json");
	if (!existsSync(pkgJsonPath)) {
		throw new Error(`[stage-naia-bridge] ${label} package.json 없음: ${pkgJsonPath}`);
	}
	const manifest = JSON.parse(readFileSync(pkgJsonPath, "utf8"));
	const hasRuntimeDeps =
		manifest.dependencies && Object.keys(manifest.dependencies).length > 0;

	if (!skipBuild) {
		console.log(`[stage-naia-bridge] ① build ${label}`);
		runProjectPnpm(["run", "build"], sourceDir);
	}

	mkdirSync(targetDir, { recursive: true });

	if (hasRuntimeDeps) {
		console.log(`[stage-naia-bridge] ② deploy ${label} (prod, hoisted) → ${targetDir}`);
		const pkgName = manifest.name || label;
		const pnpmVerRes = spawnSync("pnpm", ["--version"], {
			cwd: repoRoot,
			encoding: "utf8",
			shell: process.platform === "win32",
		});
		const pnpmMajor = Number.parseInt(
			String(pnpmVerRes.stdout ?? "").trim().split(".")[0] ?? "0",
			10,
		);
		const deployArgs = [
			`--filter=${pkgName}`,
			"--config.node-linker=hoisted",
			"deploy",
			"--prod",
		];
		if (Number.isFinite(pnpmMajor) && pnpmMajor >= 10) {
			deployArgs.push("--legacy");
		}
		deployArgs.push(targetDir);
		runProjectPnpm(deployArgs, repoRoot);
	} else {
		console.log(
			`[stage-naia-bridge] ② stage zero-dependency ${label} runtime → ${targetDir}`,
		);
		cpSync(pkgJsonPath, resolve(targetDir, "package.json"));
	}

	// Ensure bin/, gitignored dist/, and optional ui/ are always present in the staged payload.
	cpSync(resolve(sourceDir, "bin"), resolve(targetDir, "bin"), {
		recursive: true,
	});
	cpSync(resolve(sourceDir, "dist"), resolve(targetDir, "dist"), {
		recursive: true,
	});
	const uiSourceDir = resolve(sourceDir, "ui");
	if (existsSync(uiSourceDir)) {
		cpSync(uiSourceDir, resolve(targetDir, "ui"), {
			recursive: true,
		});
	}

	return manifest;
}

/**
 * Build and stage `packages/naia-bridge` and `packages/naia-mcp` into `stageDir`.
 * Pure path parameters allow unit tests to stage into a temporary directory.
 */
export function stageNaiaBridge({
	sourceDir = DEFAULT_SOURCE,
	mcpSourceDir,
	stageDir = DEFAULT_STAGE,
	repoRoot = REPO_ROOT,
	skipBuild = false,
} = {}) {
	const resolvedMcpSourceDir = mcpSourceDir ?? resolve(repoRoot, "packages/naia-mcp");
	if (!existsSync(resolvedMcpSourceDir)) {
		throw new Error(
			`[stage-naia-bridge] @nextain/naia-mcp package 없음: ${resolvedMcpSourceDir}`,
		);
	}
	if (!existsSync(resolve(resolvedMcpSourceDir, "package.json"))) {
		throw new Error(
			`[stage-naia-bridge] @nextain/naia-mcp package.json 없음: ${resolve(resolvedMcpSourceDir, "package.json")}`,
		);
	}

	if (existsSync(stageDir)) {
		rmSync(stageDir, { recursive: true, force: true });
	}

	// Build @nextain/naia-mcp FIRST so @nextain/naia-bridge type-checks and deploys
	// with up-to-date declarations and dist/ output on clean CI runners.
	if (!skipBuild) {
		console.log("[stage-naia-bridge] ① build @nextain/naia-mcp");
		runProjectPnpm(["run", "build"], resolvedMcpSourceDir);
	}

	const bridgeManifest = stagePackagePayload({
		sourceDir,
		targetDir: stageDir,
		repoRoot,
		label: "@nextain/naia-bridge",
		skipBuild,
	});

	if (bridgeManifest.dependencies?.["@nextain/naia-mcp"]) {
		const stagedMcpDepDir = resolve(stageDir, "node_modules/@nextain/naia-mcp");
		const stagedMcpDepEntry = resolve(stagedMcpDepDir, "dist/index.js");
		if (
			!existsSync(stagedMcpDepEntry) &&
			existsSync(resolve(resolvedMcpSourceDir, "dist"))
		) {
			mkdirSync(stagedMcpDepDir, { recursive: true });
			if (!existsSync(resolve(stagedMcpDepDir, "package.json"))) {
				cpSync(
					resolve(resolvedMcpSourceDir, "package.json"),
					resolve(stagedMcpDepDir, "package.json"),
				);
			}
			if (
				!existsSync(resolve(stagedMcpDepDir, "bin")) &&
				existsSync(resolve(resolvedMcpSourceDir, "bin"))
			) {
				cpSync(
					resolve(resolvedMcpSourceDir, "bin"),
					resolve(stagedMcpDepDir, "bin"),
					{ recursive: true },
				);
			}
			cpSync(
				resolve(resolvedMcpSourceDir, "dist"),
				resolve(stagedMcpDepDir, "dist"),
				{ recursive: true },
			);
		}
		if (!existsSync(stagedMcpDepEntry)) {
			throw new Error(
				"[stage-naia-bridge] 스테이징 검증 실패 — 누락: node_modules/@nextain/naia-mcp/dist/index.js",
			);
		}
	}

	const mcpStageDir = resolve(stageDir, "naia-mcp");
	stagePackagePayload({
		sourceDir: resolvedMcpSourceDir,
		targetDir: mcpStageDir,
		repoRoot,
		label: "@nextain/naia-mcp",
		skipBuild: true,
	});

	for (const relPath of REQUIRED_STAGED_FILES) {
		if (!existsSync(resolve(stageDir, relPath))) {
			throw new Error(
				`[stage-naia-bridge] 스테이징 검증 실패 — 누락: ${relPath}`,
			);
		}
	}

	if (
		existsSync(resolve(sourceDir, "ui/index.html")) &&
		!existsSync(resolve(stageDir, "ui/index.html"))
	) {
		throw new Error(
			"[stage-naia-bridge] 스테이징 검증 실패 — 누락: ui/index.html",
		);
	}

	console.log(`[stage-naia-bridge] ✅ 스테이징 완료: ${stageDir}`);
	return { stageDir, mcpStageDir, requiredFiles: [...REQUIRED_STAGED_FILES] };
}

function parseCliArgs(argv) {
	const opts = {};
	for (let i = 0; i < argv.length; i += 1) {
		const arg = argv[i];
		if (arg === "--stage" || arg === "--stage-dir") {
			const next = argv[i + 1];
			if (!next) {
				throw new Error(`[stage-naia-bridge] ${arg} requires a path`);
			}
			opts.stageDir = resolve(next);
			i += 1;
		} else if (arg === "--skip-build") {
			opts.skipBuild = true;
		} else {
			throw new Error(`[stage-naia-bridge] unknown argument: ${arg}`);
		}
	}
	return opts;
}

function safeRealpath(p) {
	try {
		return realpathSync(p);
	} catch {
		return p;
	}
}

const invoked = process.argv[1]
	? pathToFileURL(safeRealpath(resolve(process.argv[1]))).href
	: "";
if (invoked === import.meta.url) {
	try {
		stageNaiaBridge(parseCliArgs(process.argv.slice(2)));
	} catch (error) {
		console.error(error instanceof Error ? error.message : error);
		process.exit(1);
	}
}
