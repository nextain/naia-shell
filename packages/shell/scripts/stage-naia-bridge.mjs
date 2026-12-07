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

	// Ensure bin/ and gitignored dist/ are always present in the staged payload.
	cpSync(resolve(sourceDir, "bin"), resolve(targetDir, "bin"), {
		recursive: true,
	});
	cpSync(resolve(sourceDir, "dist"), resolve(targetDir, "dist"), {
		recursive: true,
	});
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
	if (existsSync(stageDir)) {
		rmSync(stageDir, { recursive: true, force: true });
	}

	stagePackagePayload({
		sourceDir,
		targetDir: stageDir,
		repoRoot,
		label: "@nextain/naia-bridge",
		skipBuild,
	});

	const mcpStageDir = resolve(stageDir, "naia-mcp");
	stagePackagePayload({
		sourceDir: resolvedMcpSourceDir,
		targetDir: mcpStageDir,
		repoRoot,
		label: "@nextain/naia-mcp",
		skipBuild,
	});

	for (const relPath of REQUIRED_STAGED_FILES) {
		if (!existsSync(resolve(stageDir, relPath))) {
			throw new Error(
				`[stage-naia-bridge] 스테이징 검증 실패 — 누락: ${relPath}`,
			);
		}
	}

	console.log(`[stage-naia-bridge] ✅ 스테이징 완료: ${stageDir}`);
	return { stageDir, mcpStageDir, requiredFiles: [...REQUIRED_STAGED_FILES] };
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
		stageNaiaBridge();
	} catch (error) {
		console.error(error instanceof Error ? error.message : error);
		process.exit(1);
	}
}
