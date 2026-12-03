#!/usr/bin/env node
/**
 * Stage the workspace `naia-bridge` sidecar (`packages/naia-bridge`) for Tauri
 * desktop installers (`<install_dir>/naia-bridge/bin/naia-bridge.mjs`).
 */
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
const DEFAULT_STAGE = resolve(SHELL, "src-tauri/naia-bridge");

const REQUIRED_STAGED_FILES = [
	"bin/naia-bridge.mjs",
	"dist/index.js",
	"package.json",
];

/**
 * Build and stage `packages/naia-bridge` into `stageDir`.
 * Pure path parameters allow unit tests to stage into a temporary directory.
 */
export function stageNaiaBridge({
	sourceDir = DEFAULT_SOURCE,
	stageDir = DEFAULT_STAGE,
	repoRoot = REPO_ROOT,
	skipBuild = false,
} = {}) {
	if (!existsSync(sourceDir)) {
		throw new Error(`[stage-naia-bridge] package 없음: ${sourceDir}`);
	}

	const pkgJsonPath = resolve(sourceDir, "package.json");
	if (!existsSync(pkgJsonPath)) {
		throw new Error(`[stage-naia-bridge] package.json 없음: ${pkgJsonPath}`);
	}
	const manifest = JSON.parse(readFileSync(pkgJsonPath, "utf8"));
	const hasRuntimeDeps =
		manifest.dependencies && Object.keys(manifest.dependencies).length > 0;

	if (!skipBuild) {
		console.log("[stage-naia-bridge] ① build");
		runProjectPnpm(["run", "build"], sourceDir);
	}

	if (existsSync(stageDir)) {
		rmSync(stageDir, { recursive: true, force: true });
	}
	mkdirSync(stageDir, { recursive: true });

	if (hasRuntimeDeps) {
		console.log(`[stage-naia-bridge] ② deploy (prod, hoisted) → ${stageDir}`);
		const pkgName = manifest.name || "@nextain/naia-bridge";
		runProjectPnpm(
			[
				`--filter=${pkgName}`,
				"--config.node-linker=hoisted",
				"deploy",
				"--prod",
				"--legacy",
				stageDir,
			],
			repoRoot,
		);
	} else {
		console.log(
			`[stage-naia-bridge] ② stage zero-dependency runtime → ${stageDir}`,
		);
		cpSync(pkgJsonPath, resolve(stageDir, "package.json"));
	}

	// Ensure bin/ and gitignored dist/ are always present in the staged payload.
	cpSync(resolve(sourceDir, "bin"), resolve(stageDir, "bin"), {
		recursive: true,
	});
	cpSync(resolve(sourceDir, "dist"), resolve(stageDir, "dist"), {
		recursive: true,
	});

	for (const relPath of REQUIRED_STAGED_FILES) {
		if (!existsSync(resolve(stageDir, relPath))) {
			throw new Error(
				`[stage-naia-bridge] 스테이징 검증 실패 — 누락: ${relPath}`,
			);
		}
	}

	console.log(`[stage-naia-bridge] ✅ 스테이징 완료: ${stageDir}`);
	return { stageDir, requiredFiles: [...REQUIRED_STAGED_FILES] };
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
