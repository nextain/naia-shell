import { spawnSync } from "node:child_process";
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, describe, expect, it } from "vitest";

const REPO_ROOT = resolve(import.meta.dirname, "../../../../../..");
const SHELL_ROOT = resolve(REPO_ROOT, "packages/shell");
const MANIFEST_SCRIPT = resolve(
	SHELL_ROOT,
	"scripts/generate-bundle-manifest.mjs",
);
const VERIFY_SCRIPT = resolve(
	SHELL_ROOT,
	"scripts/verify-single-source-bundle.mjs",
);

interface VerifyResult {
	ok: boolean;
	target: string | null;
	releaseTag: string | null;
	shellVersion: string | null;
	gitSha: string | null;
	assetCount: number | null;
	indexSha256: string | null;
	capacitorAndroidPlanOk: boolean | null;
	capacitorIosPlanOk: boolean | null;
	errors: string[];
}

interface VerifyModule {
	verifySingleSourceBundle: (options: {
		outDir: string;
		expectedTarget?: string;
		releaseTag?: string;
		instance?: string;
		checkCapacitor?: boolean;
		shellPackageJsonPath?: string | null;
		lockfilePath?: string | null;
		stageDir?: string;
	}) => VerifyResult;
	parseCliArgs: (argv: string[]) => Record<string, unknown>;
}

interface ManifestModule {
	generateBundleManifest: (options: {
		outDir: string;
		target: string;
		releaseTag?: string;
		gitSha?: string;
		shellVersion?: string;
	}) => {
		manifest: Record<string, unknown>;
		manifestPath: string;
	};
}

const tempDirs: string[] = [];

function createTempDir(prefix: string): string {
	const dir = mkdtempSync(join(tmpdir(), prefix));
	tempDirs.push(dir);
	return dir;
}

function populateDistFixture(
	distDir: string,
	indexHtml = "<!doctype html><html><head><title>Naia</title></head><body><div id='root'></div></body></html>",
): void {
	mkdirSync(join(distDir, "assets"), { recursive: true });
	writeFileSync(join(distDir, "index.html"), indexHtml, "utf8");
	writeFileSync(
		join(distDir, "assets", "main-abc12345.js"),
		"export const ok = true;\n",
		"utf8",
	);
	writeFileSync(
		join(distDir, "assets", "main-abc12345.css"),
		"body { margin: 0; }\n",
		"utf8",
	);
}

async function loadModules(): Promise<{
	manifestMod: ManifestModule;
	verifyMod: VerifyModule;
}> {
	const manifestMod = (await import(
		pathToFileURL(MANIFEST_SCRIPT).href
	)) as ManifestModule;
	const verifyMod = (await import(
		pathToFileURL(VERIFY_SCRIPT).href
	)) as VerifyModule;
	return { manifestMod, verifyMod };
}

afterEach(() => {
	while (tempDirs.length > 0) {
		const dir = tempDirs.pop();
		if (dir && existsSync(dir)) {
			rmSync(dir, { recursive: true, force: true });
		}
	}
});

describe("Wave 6 P2: verify-single-source-bundle.mjs", () => {
	it("passes on a valid built fixture including --check-capacitor Android & iOS plan checks (API + CLI)", async () => {
		const { manifestMod, verifyMod } = await loadModules();
		const distDir = createTempDir("naia-verify-valid-");
		populateDistFixture(distDir);

		const { manifest } = manifestMod.generateBundleManifest({
			outDir: distDir,
			target: "mobile",
			shellVersion: "0.2.6",
			releaseTag: "web-v0.2.6",
			gitSha: "a265b3dbe",
		});

		const result = verifyMod.verifySingleSourceBundle({
			outDir: distDir,
			checkCapacitor: true,
		});

		expect(result.ok).toBe(true);
		expect(result.errors).toEqual([]);
		expect(result.target).toBe("mobile");
		expect(result.releaseTag).toBe("web-v0.2.6");
		expect(result.shellVersion).toBe("0.2.6");
		expect(result.gitSha).toBe("a265b3dbe");
		expect(result.assetCount).toBe(3);
		expect(result.indexSha256).toBe(manifest.indexSha256);
		expect(result.capacitorAndroidPlanOk).toBe(true);
		expect(result.capacitorIosPlanOk).toBe(true);

		const cli = spawnSync(
			process.execPath,
			[VERIFY_SCRIPT, "--out-dir", distDir, "--check-capacitor"],
			{ encoding: "utf8" },
		);
		expect(cli.status).toBe(0);
		const summary = JSON.parse(cli.stdout) as Record<string, unknown>;
		expect(summary).toEqual({
			ok: true,
			target: "mobile",
			releaseTag: "web-v0.2.6",
			shellVersion: "0.2.6",
			gitSha: "a265b3dbe",
			assetCount: 3,
			indexSha256: manifest.indexSha256,
			capacitorAndroidPlanOk: true,
			capacitorIosPlanOk: true,
		});
	});

	it("fails closed when index.html is tampered after manifest generation (SHA-256 mismatch)", async () => {
		const { manifestMod, verifyMod } = await loadModules();
		const distDir = createTempDir("naia-verify-tampered-index-");
		populateDistFixture(distDir);

		manifestMod.generateBundleManifest({
			outDir: distDir,
			target: "mobile",
			shellVersion: "0.2.6",
			gitSha: "a265b3dbe",
		});

		// Tamper with index.html after manifest generation
		writeFileSync(
			join(distDir, "index.html"),
			"<!doctype html><html><body><script>evil()</script></body></html>",
			"utf8",
		);

		const result = verifyMod.verifySingleSourceBundle({
			outDir: distDir,
			checkCapacitor: true,
		});

		expect(result.ok).toBe(false);
		expect(
			result.errors.some((err) => err.includes("index.html SHA-256 mismatch")),
		).toBe(true);
		expect(result.capacitorAndroidPlanOk).toBe(false);
		expect(result.capacitorIosPlanOk).toBe(false);

		const cli = spawnSync(
			process.execPath,
			[VERIFY_SCRIPT, "--out-dir", distDir],
			{ encoding: "utf8" },
		);
		expect(cli.status).toBe(1);
		const summary = JSON.parse(cli.stdout) as { ok: boolean; errors: string[] };
		expect(summary.ok).toBe(false);
		expect(
			summary.errors.some((err) => err.includes("index.html SHA-256 mismatch")),
		).toBe(true);
	});

	it("fails closed when static asset count drifts after manifest generation", async () => {
		const { manifestMod, verifyMod } = await loadModules();
		const distDir = createTempDir("naia-verify-asset-drift-");
		populateDistFixture(distDir);

		manifestMod.generateBundleManifest({
			outDir: distDir,
			target: "mobile",
			shellVersion: "0.2.6",
			gitSha: "a265b3dbe",
		});

		// Add an extra static asset after manifest generation
		writeFileSync(
			join(distDir, "assets", "untracked-chunk.js"),
			"export const drift = true;\n",
			"utf8",
		);

		const result = verifyMod.verifySingleSourceBundle({
			outDir: distDir,
		});

		expect(result.ok).toBe(false);
		expect(result.assetCount).toBe(4);
		expect(
			result.errors.some((err) => err.includes("Static asset count drift")),
		).toBe(true);
	});

	it("fails closed when a host absolute path is leaked into bundle-manifest.json", async () => {
		const { manifestMod, verifyMod } = await loadModules();
		const distDir = createTempDir("naia-verify-host-leak-");
		populateDistFixture(distDir);

		const { manifestPath } = manifestMod.generateBundleManifest({
			outDir: distDir,
			target: "mobile",
			shellVersion: "0.2.6",
			gitSha: "a265b3dbe",
		});

		const leaked = JSON.parse(readFileSync(manifestPath, "utf8")) as Record<
			string,
			unknown
		>;
		leaked.buildRoot = "/home/nextain/work/naia-shell/packages/shell";
		writeFileSync(manifestPath, `${JSON.stringify(leaked, null, 2)}\n`, "utf8");

		const result = verifyMod.verifySingleSourceBundle({
			outDir: distDir,
		});

		expect(result.ok).toBe(false);
		expect(
			result.errors.some(
				(err) =>
					err.includes("Host absolute path leaked") &&
					err.includes("buildRoot"),
			),
		).toBe(true);
	});

	it("fails closed when @capacitor/* dependency is injected into mock package.json or pnpm-lock.yaml", async () => {
		const { manifestMod, verifyMod } = await loadModules();
		const distDir = createTempDir("naia-verify-capacitor-dep-");
		populateDistFixture(distDir);

		manifestMod.generateBundleManifest({
			outDir: distDir,
			target: "mobile",
			shellVersion: "0.2.6",
			gitSha: "a265b3dbe",
		});

		const mockPkgDir = createTempDir("naia-verify-mock-pkg-");
		const mockPkgPath = join(mockPkgDir, "package.json");
		writeFileSync(
			mockPkgPath,
			JSON.stringify(
				{
					name: "naia-shell",
					version: "0.2.6",
					dependencies: {
						react: "^18.3.1",
						"@capacitor/core": "^6.0.0",
					},
				},
				null,
				2,
			),
			"utf8",
		);

		const pkgResult = verifyMod.verifySingleSourceBundle({
			outDir: distDir,
			shellPackageJsonPath: mockPkgPath,
			lockfilePath: null,
		});

		expect(pkgResult.ok).toBe(false);
		expect(
			pkgResult.errors.some(
				(err) =>
					err.includes("Forbidden @capacitor/* dependency") &&
					err.includes("@capacitor/core"),
			),
		).toBe(true);

		// Also verify mock pnpm-lock.yaml detection
		const cleanPkgPath = join(mockPkgDir, "package.clean.json");
		writeFileSync(
			cleanPkgPath,
			JSON.stringify({
				name: "naia-shell",
				dependencies: { react: "^18.3.1" },
			}),
			"utf8",
		);
		const dirtyLockPath = join(mockPkgDir, "pnpm-lock.yaml");
		writeFileSync(
			dirtyLockPath,
			"lockfileVersion: '9.0'\npackages:\n  '@capacitor/android@6.2.0': {}\n",
			"utf8",
		);

		const lockResult = verifyMod.verifySingleSourceBundle({
			outDir: distDir,
			shellPackageJsonPath: cleanPkgPath,
			lockfilePath: dirtyLockPath,
		});

		expect(lockResult.ok).toBe(false);
		expect(
			lockResult.errors.some(
				(err) =>
					err.includes("Forbidden @capacitor/* entry") &&
					err.includes("@capacitor/android"),
			),
		).toBe(true);
	});
});
