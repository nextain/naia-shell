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
			stageNaiaBridge({
				sourceDir: resolve(REPO_ROOT, "packages/naia-bridge"),
				stageDir,
			});

			for (const rel of [
				"bin/naia-bridge.mjs",
				"dist/index.js",
				"package.json",
			]) {
				expect(existsSync(resolve(stageDir, rel))).toBe(true);
			}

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

	it("keeps default_entry_script() in naia_bridge_sidecar.rs aligned with staged naia-bridge/bin/naia-bridge.mjs", () => {
		const rs = readFileSync(
			resolve(SRC_TAURI, "src/naia_bridge_sidecar.rs"),
			"utf8",
		);
		expect(rs).toContain(
			'dir.join("naia-bridge").join("bin").join("naia-bridge.mjs")',
		);
	});
});
