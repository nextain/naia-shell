import { spawnSync } from "node:child_process";
import {
	existsSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { generateConf } from "../stage-runtime.mjs";

const SHELL = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const REPO_ROOT = resolve(SHELL, "../..");
const SRC_TAURI = resolve(SHELL, "src-tauri");

const readJson = (absPath: string) => JSON.parse(readFileSync(absPath, "utf8"));

describe("naia-bridge desktop bundling & staging contract", () => {
	it("registers naiaBridge as a required common staging unit and resource mapping for all OSes", () => {
		const matrix = readJson(resolve(SRC_TAURI, "platform-matrix.json"));
		expect(matrix.common.staging.naiaBridge).toBe("required");
		expect(matrix.common.resources["naia-bridge/bin"]).toBe("naia-bridge/bin");
		expect(matrix.common.resources["naia-bridge/dist"]).toBe(
			"naia-bridge/dist",
		);
		expect(matrix.common.resources["naia-bridge/package.json"]).toBe(
			"naia-bridge/package.json",
		);

		for (const os of ["win32", "linux", "darwin"] as const) {
			const conf = generateConf(matrix, os, { cascadeLoaderPresent: false });
			expect(conf.bundle.resources["naia-bridge/bin"]).toBe("naia-bridge/bin");
			expect(conf.bundle.resources["naia-bridge/dist"]).toBe(
				"naia-bridge/dist",
			);
			expect(conf.bundle.resources["naia-bridge/package.json"]).toBe(
				"naia-bridge/package.json",
			);
		}
	});

	it("stages packages/naia-bridge into target dir and passes real node --print-ready-json smoke", async () => {
		const stageScript = resolve(SHELL, "scripts/stage-naia-bridge.mjs");
		const smokeScript = resolve(SHELL, "scripts/verify-naia-bridge-smoke.mjs");
		expect(existsSync(stageScript)).toBe(true);
		expect(existsSync(smokeScript)).toBe(true);

		const { stageNaiaBridge } = await import("../stage-naia-bridge.mjs");
		const { verifyNaiaBridgeSmoke } = await import(
			"../verify-naia-bridge-smoke.mjs"
		);

		const tempRoot = mkdtempSync(resolve(tmpdir(), "naia-bridge-stage-test-"));
		const stageDir = resolve(tempRoot, "naia-bridge");
		const stateDir = resolve(tempRoot, "state");
		try {
			// Clean-slate regression: remove workspace dist outputs before staging so
			// stageNaiaBridge must build @nextain/naia-mcp before @nextain/naia-bridge.
			rmSync(resolve(REPO_ROOT, "packages/naia-mcp/dist"), {
				recursive: true,
				force: true,
			});
			rmSync(resolve(REPO_ROOT, "packages/naia-bridge/dist"), {
				recursive: true,
				force: true,
			});

			stageNaiaBridge({
				sourceDir: resolve(REPO_ROOT, "packages/naia-bridge"),
				stageDir,
			});

			for (const rel of [
				"bin/naia-bridge.mjs",
				"dist/index.js",
				"package.json",
				"ui/index.html",
				"node_modules/@nextain/naia-mcp/dist/index.js",
				"naia-mcp/bin/naia-mcp.mjs",
				"naia-mcp/dist/index.js",
				"naia-mcp/package.json",
			]) {
				expect(existsSync(resolve(stageDir, rel))).toBe(true);
			}

			const stagedBridgePkg = readJson(resolve(stageDir, "package.json"));
			const stagedMcpPkg = readJson(resolve(stageDir, "naia-mcp/package.json"));
			expect(stagedBridgePkg.private).toBe(false);
			expect(stagedMcpPkg.private).toBe(false);

			// Real runtime execution smoke from outside the repository so Node cannot
			// accidentally resolve workspace node_modules.
			const bridgeHelp = spawnSync(
				process.execPath,
				[resolve(stageDir, "bin/naia-bridge.mjs"), "--help"],
				{ cwd: tempRoot, encoding: "utf8", timeout: 15_000 },
			);
			expect(bridgeHelp.status).toBe(0);
			expect(bridgeHelp.stdout).toContain("Usage: naia-bridge");

			const mcpHelp = spawnSync(
				process.execPath,
				[resolve(stageDir, "naia-mcp/bin/naia-mcp.mjs"), "--help"],
				{ cwd: tempRoot, encoding: "utf8", timeout: 15_000 },
			);
			expect(mcpHelp.status).toBe(0);
			expect(mcpHelp.stdout).toContain("Usage: naia-mcp");

			const result = await verifyNaiaBridgeSmoke({
				nodeBin: process.execPath,
				entryScript: resolve(stageDir, "bin/naia-bridge.mjs"),
				stateDir,
				timeoutMs: 15_000,
			});
			expect(result.ready.type).toBe("ready");
			expect(result.ready.host).toBe("127.0.0.1");
			expect(result.ready.port).toBeGreaterThan(0);
			expect(result.ready.pairingCode).toMatch(/^\d{6}$/);
			expect(result.exitCode).toBe(0);
		} finally {
			rmSync(tempRoot, { recursive: true, force: true });
		}
	});

	it("builds @nextain/naia-mcp before @nextain/naia-bridge prior to MAS bundle in build-installers.yml", () => {
		const workflow = readFileSync(
			resolve(REPO_ROOT, ".github/workflows/build-installers.yml"),
			"utf8",
		);
		const masStart = workflow.indexOf("\n  mas:\n");
		const msixStart = workflow.indexOf("\n  msix:\n");
		expect(masStart).toBeGreaterThan(-1);
		expect(msixStart).toBeGreaterThan(masStart);

		const masJob = workflow.slice(masStart, msixStart);
		const installIdx = masJob.indexOf("pnpm install --frozen-lockfile");
		const mcpBuildIdx = masJob.indexOf("pnpm --filter @nextain/naia-mcp build");
		const bridgeBuildIdx = masJob.indexOf(
			"pnpm --filter @nextain/naia-bridge build",
		);
		const masBundleIdx = masJob.indexOf(
			"node packages/shell/scripts/stage-runtime.mjs --store mas",
		);
		expect(installIdx).toBeGreaterThan(-1);
		expect(mcpBuildIdx).toBeGreaterThan(installIdx);
		expect(bridgeBuildIdx).toBeGreaterThan(mcpBuildIdx);
		expect(masBundleIdx).toBeGreaterThan(bridgeBuildIdx);

		const msixJob = workflow.slice(msixStart);
		const msixStageIdx = msixJob.indexOf(
			"node packages/shell/scripts/stage-naia-bridge.mjs",
		);
		const msixBundleIdx = msixJob.indexOf(
			"node packages/shell/scripts/stage-runtime.mjs --store msix",
		);
		expect(msixStageIdx).toBeGreaterThan(-1);
		expect(msixBundleIdx).toBeGreaterThan(msixStageIdx);
	});

	it("wires naia-bridge staging and Windows installed runtime smoke into build-installers.yml", () => {
		const workflow = readFileSync(
			resolve(REPO_ROOT, ".github/workflows/build-installers.yml"),
			"utf8",
		);
		const stageIdx = workflow.indexOf("scripts/stage-naia-bridge.mjs");
		const buildIdx = workflow.indexOf(
			"pnpm -C packages/shell run tauri:build:bundle",
		);
		expect(stageIdx).toBeGreaterThan(-1);
		expect(buildIdx).toBeGreaterThan(-1);
		expect(stageIdx).toBeLessThan(buildIdx);

		expect(workflow).toContain("naia-bridge\\bin\\naia-bridge.mjs");
		expect(workflow).toContain("verify-naia-bridge-smoke.mjs");

		const stepStart = workflow.indexOf(
			"- name: Install NSIS and prove bundled Node at runtime",
		);
		expect(stepStart).toBeGreaterThan(-1);
		const nextStepStart = workflow.indexOf("\n      - name:", stepStart + 1);
		const smokeStep = workflow.slice(
			stepStart,
			nextStepStart > -1 ? nextStepStart : undefined,
		);
		expect(smokeStep).toContain(
			'Join-Path $resourceDir "naia-bridge\\bin\\naia-bridge.mjs"',
		);
		expect(smokeStep).toContain(
			"if (-not (Test-Path -LiteralPath $bridgeEntry -PathType Leaf))",
		);
		const timeoutMatch = smokeStep.match(
			/verify-naia-bridge-smoke\.mjs[\s\S]*?--node\s+\(Join-Path\s+\$resourceDir\s+"node\.exe"\)[\s\S]*?--entry\s+\$bridgeEntry[\s\S]*?--timeout-ms\s+(\d+)/,
		);
		expect(timeoutMatch).not.toBeNull();
		expect(Number(timeoutMatch?.[1])).toBeGreaterThanOrEqual(5000);
		expect(smokeStep).toMatch(
			/verify-naia-bridge-smoke\.mjs[\s\S]*?if\s*\(\$LASTEXITCODE\s+-ne\s+0\)\s*\{\s*throw\b/,
		);
	});

	it("cleans stale naia-bridge directory in NSIS preinstall hook and matches exact store resource targets", () => {
		const nsh = readFileSync(
			resolve(SRC_TAURI, "windows/installer-hooks.nsh"),
			"utf8",
		);
		const preinstallMatch = nsh.match(
			/!macro NSIS_HOOK_PREINSTALL([\s\S]*?)!macroend/,
		);
		expect(preinstallMatch).not.toBeNull();
		expect(preinstallMatch?.[1]).toContain('RMDir /r "$INSTDIR\\naia-bridge"');

		const matrix = readJson(resolve(SRC_TAURI, "platform-matrix.json"));
		const expectedResources = {
			"naia-bridge/package.json": "naia-bridge/package.json",
			"naia-bridge/bin": "naia-bridge/bin",
			"naia-bridge/dist": "naia-bridge/dist",
			"naia-bridge/naia-mcp": "naia-bridge/naia-mcp",
			"naia-bridge/node_modules": "naia-bridge/node_modules",
		};
		expect(matrix.stores.msix.naiaBridgeResources).toEqual(expectedResources);
		expect(matrix.stores.steam.naiaBridgeResources).toEqual(expectedResources);
	});

	it("ignores staged packages/shell/src-tauri/naia-bridge/ in .gitignore", () => {
		const gitignore = readFileSync(resolve(REPO_ROOT, ".gitignore"), "utf8");
		expect(gitignore).toContain("packages/shell/src-tauri/naia-bridge/");
	});

	it("rejects non-ready or premature-exit sidecar output in verifyNaiaBridgeSmoke", async () => {
		const { verifyNaiaBridgeSmoke } = await import(
			"../verify-naia-bridge-smoke.mjs"
		);
		const tempRoot = mkdtempSync(resolve(tmpdir(), "naia-bridge-bad-smoke-"));
		const badScript = resolve(tempRoot, "bad.mjs");
		writeFileSync(
			badScript,
			'process.stdout.write(JSON.stringify({ type: "error", host: "127.0.0.1", port: 41234, pairingCode: "123456" }) + "\\n"); process.exit(0);\n',
		);
		try {
			await expect(
				verifyNaiaBridgeSmoke({
					nodeBin: process.execPath,
					entryScript: badScript,
					stateDir: resolve(tempRoot, "state"),
					timeoutMs: 5_000,
				}),
			).rejects.toThrow(/type="ready"/);
		} finally {
			rmSync(tempRoot, { recursive: true, force: true });
		}
	});

	it("keeps default_entry_script() and default_node_bin() in naia_bridge_sidecar.rs aligned with bundled install layout", () => {
		const rs = readFileSync(
			resolve(SRC_TAURI, "src/naia_bridge_sidecar.rs"),
			"utf8",
		);
		expect(rs).toContain(
			'dir.join("naia-bridge").join("bin").join("naia-bridge.mjs")',
		);
		expect(rs).toContain(
			"fn default_node_bin(resource_dir: Option<&std::path::Path>) -> String",
		);
		expect(rs).toContain(
			'const BUNDLED_NODE_FILENAME: &str = if cfg!(windows) { "node.exe" } else { "node" };',
		);
		expect(rs).toContain("fn resolve_default_node_bin_in_dir(");
		expect(rs).toContain(
			".unwrap_or_else(|| default_node_bin(resource_dir.as_deref()))",
		);
		expect(rs).not.toContain('.unwrap_or_else(|| "node".to_string())');
		expect(rs).toContain(
			"fn resolve_default_node_bin_prefers_bundled_binary_in_exe_dir()",
		);
	});
});
