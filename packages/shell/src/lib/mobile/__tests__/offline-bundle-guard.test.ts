import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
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
import {
	assertStoreSafeRemoteAsset,
	type BundleManifestV1,
	compareSemver,
	evaluateBridgeCompatibility,
	resolveEmbeddedBootPlan,
	validateBundleManifest,
} from "../offline-bundle-guard";

const REPO_ROOT = resolve(import.meta.dirname, "../../../../../..");
const SHELL_ROOT = resolve(REPO_ROOT, "packages/shell");
const MANIFEST_SCRIPT = resolve(
	SHELL_ROOT,
	"scripts/generate-bundle-manifest.mjs",
);
const STAGE_SCRIPT = resolve(SHELL_ROOT, "scripts/stage-capacitor-app.mjs");

const tempDirs: string[] = [];

function createTempDir(prefix: string): string {
	const dir = mkdtempSync(join(tmpdir(), prefix));
	tempDirs.push(dir);
	return dir;
}

function populateDistDir(distDir: string, indexHtml = "<!doctype html><title>Naia</title>") {
	mkdirSync(join(distDir, "assets"), { recursive: true });
	writeFileSync(join(distDir, "index.html"), indexHtml, "utf8");
	writeFileSync(join(distDir, "assets", "app.js"), "console.log('naia');", "utf8");
	writeFileSync(join(distDir, "assets", "style.css"), "body{}", "utf8");
}

function makeValidManifest(overrides: Partial<BundleManifestV1> = {}): BundleManifestV1 {
	return {
		manifestVersion: 1,
		shellVersion: "0.2.6",
		releaseTag: "web-v0.2.6",
		gitSha: "1d05db85",
		builtAt: "2026-12-25T00:00:00.000Z",
		target: "mobile",
		bridgeProtocolVersion: 1,
		minBridgeVersion: "2.0.0",
		stateSchemaVersion: 1,
		offlineCapable: true,
		indexSha256: "a".repeat(64),
		assetCount: 12,
		...overrides,
	};
}

afterEach(() => {
	while (tempDirs.length > 0) {
		const dir = tempDirs.pop();
		if (dir && existsSync(dir)) {
			rmSync(dir, { recursive: true, force: true });
		}
	}
});

describe("generate-bundle-manifest.mjs", () => {
	it("generates a deterministic bundle-manifest.json with exact schema and zero host paths", () => {
		const distDir = createTempDir("naia-manifest-ok-");
		const html = "<!doctype html><html><body>Naia Shell</body></html>";
		populateDistDir(distDir, html);

		const expectedSha = createHash("sha256").update(html, "utf8").digest("hex");

		execFileSync(
			process.execPath,
			[
				MANIFEST_SCRIPT,
				"--out-dir",
				distDir,
				"--target",
				"mobile",
				"--release-tag",
				"web-v0.2.6",
				"--git-sha",
				"1d05db85",
				"--shell-version",
				"0.2.6",
				"--min-bridge-version",
				"2.0.0",
				"--built-at",
				"2026-12-25T00:00:00.000Z",
			],
			{ encoding: "utf8" },
		);

		const manifestPath = join(distDir, "bundle-manifest.json");
		expect(existsSync(manifestPath)).toBe(true);
		const rawText = readFileSync(manifestPath, "utf8");
		expect(rawText).not.toMatch(/\/(?:home|tmp|Users|var)\//);

		const parsed = JSON.parse(rawText) as unknown;
		const validated = validateBundleManifest(parsed);
		expect(validated).toEqual({
			manifestVersion: 1,
			shellVersion: "0.2.6",
			releaseTag: "web-v0.2.6",
			gitSha: "1d05db85",
			builtAt: "2026-12-25T00:00:00.000Z",
			target: "mobile",
			bridgeProtocolVersion: 1,
			minBridgeVersion: "2.0.0",
			stateSchemaVersion: 1,
			offlineCapable: true,
			indexSha256: expectedSha,
			assetCount: 3,
		});

		// Re-running must remain deterministic and never count bundle-manifest.json itself.
		execFileSync(
			process.execPath,
			[
				MANIFEST_SCRIPT,
				"--out-dir",
				distDir,
				"--target",
				"mobile",
				"--release-tag",
				"web-v0.2.6",
				"--git-sha",
				"1d05db85",
				"--shell-version",
				"0.2.6",
				"--min-bridge-version",
				"2.0.0",
				"--built-at",
				"2026-12-25T00:00:00.000Z",
			],
			{ encoding: "utf8" },
		);
		expect(readFileSync(manifestPath, "utf8")).toBe(rawText);
	});

	it("fails closed when index.html is missing", () => {
		const distDir = createTempDir("naia-manifest-noindex-");
		writeFileSync(join(distDir, "app.js"), "console.log(1);", "utf8");

		expect(() =>
			execFileSync(
				process.execPath,
				[
					MANIFEST_SCRIPT,
					"--out-dir",
					distDir,
					"--target",
					"desktop",
					"--release-tag",
					"web-v0.2.6",
					"--git-sha",
					"1d05db85",
					"--shell-version",
					"0.2.6",
					"--min-bridge-version",
					"2.0.0",
				],
				{ stdio: "pipe" },
			),
		).toThrow();
	});

	it.each([
		"web v0.2.6",
		"web-v0.2.6;rm -rf /",
		"$(whoami)",
		"web`id`",
		"../escape",
		"-leading-dash",
		"refs:tags/web-v0.2.6",
		"web-v0.2.6..1",
		"refs//tags/web-v0.2.6",
		"main@{0}",
		"web-v0.2.6.",
		"web-v0.2.6/",
		"web-v0.2.6.lock",
		"refs/tags/a.lock/b",
	])("rejects unsafe releaseTag %j", (badTag) => {
		const distDir = createTempDir("naia-manifest-badtag-");
		populateDistDir(distDir);

		expect(() =>
			execFileSync(
				process.execPath,
				[
					MANIFEST_SCRIPT,
					"--out-dir",
					distDir,
					"--target",
					"mobile",
					"--release-tag",
					badTag,
					"--git-sha",
					"1d05db85",
					"--shell-version",
					"0.2.6",
					"--min-bridge-version",
					"2.0.0",
				],
				{ stdio: "pipe" },
			),
		).toThrow();
	});

	it("rejects invalid target and non-semver minBridgeVersion", () => {
		const distDir = createTempDir("naia-manifest-badopts-");
		populateDistDir(distDir);

		expect(() =>
			execFileSync(
				process.execPath,
				[
					MANIFEST_SCRIPT,
					"--out-dir",
					distDir,
					"--target",
					"tvos",
					"--release-tag",
					"web-v0.2.6",
					"--git-sha",
					"1d05db85",
					"--shell-version",
					"0.2.6",
					"--min-bridge-version",
					"2.0.0",
				],
				{ stdio: "pipe" },
			),
		).toThrow();

		expect(() =>
			execFileSync(
				process.execPath,
				[
					MANIFEST_SCRIPT,
					"--out-dir",
					distDir,
					"--target",
					"mobile",
					"--release-tag",
					"web-v0.2.6",
					"--git-sha",
					"1d05db85",
					"--shell-version",
					"0.2.6",
					"--min-bridge-version",
					"2.0",
				],
				{ stdio: "pipe" },
			),
		).toThrow();
	});
});

describe("offline-bundle-guard", () => {
	describe("validateBundleManifest", () => {
		it("accepts a valid v1 manifest and rejects malformed payloads", () => {
			const valid = makeValidManifest();
			expect(validateBundleManifest(valid)).toEqual(valid);

			expect(validateBundleManifest(null)).toBeNull();
			expect(validateBundleManifest([])).toBeNull();
			expect(validateBundleManifest({ ...valid, manifestVersion: 2 })).toBeNull();
			expect(validateBundleManifest({ ...valid, offlineCapable: false })).toBeNull();
			expect(validateBundleManifest({ ...valid, shellVersion: "0.2" })).toBeNull();
			expect(validateBundleManifest({ ...valid, minBridgeVersion: "v2.0.0" })).toBeNull();
			expect(validateBundleManifest({ ...valid, indexSha256: "xyz" })).toBeNull();
			expect(validateBundleManifest({ ...valid, target: "unknown" })).toBeNull();
			expect(validateBundleManifest({ ...valid, assetCount: 0 })).toBeNull();
			expect(validateBundleManifest({ ...valid, releaseTag: "foo:bar" })).toBeNull();
			expect(validateBundleManifest({ ...valid, releaseTag: "a..b" })).toBeNull();
			expect(validateBundleManifest({ ...valid, releaseTag: "a//b" })).toBeNull();
			expect(validateBundleManifest({ ...valid, releaseTag: "v1." })).toBeNull();
			expect(validateBundleManifest({ ...valid, releaseTag: "v1/" })).toBeNull();
			expect(validateBundleManifest({ ...valid, releaseTag: "v1.lock" })).toBeNull();

			const prereleaseManifest = makeValidManifest({
				shellVersion: "0.2.6-rc.1",
				minBridgeVersion: "2.0.0-dev.5",
			});
			expect(validateBundleManifest(prereleaseManifest)).toEqual(
				prereleaseManifest,
			);
		});
	});

	describe("compareSemver", () => {
		it("compares major, minor, and patch numerically", () => {
			expect(compareSemver("2.0.0", "2.0.0")).toBe(0);
			expect(compareSemver("1.9.9", "2.0.0")).toBe(-1);
			expect(compareSemver("2.0.1", "2.0.0")).toBe(1);
			expect(compareSemver("2.10.0", "2.2.0")).toBe(1);
			expect(() => compareSemver("2.0", "2.0.0")).toThrow();
		});

		it("implements SemVer 2.0.0 prerelease precedence accurately", () => {
			expect(compareSemver("2.0.0", "2.0.0-dev.5")).toBe(1);
			expect(compareSemver("2.0.0-dev.5", "2.0.0")).toBe(-1);
			expect(compareSemver("2.0.0-dev.5", "2.0.0-dev.4")).toBe(1);
			expect(compareSemver("2.0.0-dev.4", "2.0.0-dev.5")).toBe(-1);
			expect(compareSemver("2.0.0-dev.10", "2.0.0-dev.2")).toBe(1);
			expect(compareSemver("2.1.0-dev.1", "2.0.0")).toBe(1);
			expect(compareSemver("2.0.0-beta.1", "2.0.0-alpha.9")).toBe(1);
			expect(compareSemver("2.0.0+build.1", "2.0.0+build.99")).toBe(0);

			// Canonical SemVer 2.0.0 §11 ordering chain
			const ordered = [
				"1.0.0-alpha",
				"1.0.0-alpha.1",
				"1.0.0-alpha.beta",
				"1.0.0-beta",
				"1.0.0-beta.2",
				"1.0.0-beta.11",
				"1.0.0-rc.1",
				"1.0.0",
			];
			for (let i = 0; i < ordered.length - 1; i += 1) {
				expect(compareSemver(ordered[i], ordered[i + 1])).toBe(-1);
				expect(compareSemver(ordered[i + 1], ordered[i])).toBe(1);
				expect(compareSemver(ordered[i], ordered[i])).toBe(0);
			}

			expect(() => compareSemver("2.0.0-", "2.0.0")).toThrow();
			expect(() => compareSemver("2.0.0-dev..1", "2.0.0")).toThrow();
			expect(() => compareSemver("2.0.0-01", "2.0.0")).toThrow();
		});
	});

	describe("evaluateBridgeCompatibility & resolveEmbeddedBootPlan", () => {
		const manifest = makeValidManifest();

		it("boots offline from embedded bundle when network or bridge is unavailable", () => {
			const offlinePlan = resolveEmbeddedBootPlan({
				manifest,
				online: false,
				bridgeHealth: null,
			});
			expect(offlinePlan).toEqual({
				source: "embedded_bundle",
				networkRequiredForBoot: false,
				online: false,
				manifest,
				compatibility: {
					status: "offline_embedded",
					canBootOffline: true,
					canSyncMaster: false,
					reason: "bridge_unreachable",
				},
			});

			const unreachableOnlinePlan = resolveEmbeddedBootPlan({
				manifest,
				online: true,
				bridgeHealth: null,
			});
			expect(unreachableOnlinePlan.networkRequiredForBoot).toBe(false);
			expect(unreachableOnlinePlan.compatibility).toEqual({
				status: "offline_embedded",
				canBootOffline: true,
				canSyncMaster: false,
				reason: "bridge_unreachable",
			});
		});

		it("enables master sync when bridge health is compatible", () => {
			const plan = resolveEmbeddedBootPlan({
				manifest,
				online: true,
				bridgeHealth: {
					version: "2.0.0",
					stateProtocolVersion: 1,
					stateSchemaVersion: 1,
				},
			});
			expect(plan.source).toBe("embedded_bundle");
			expect(plan.networkRequiredForBoot).toBe(false);
			expect(plan.compatibility).toEqual({
				status: "compatible",
				canBootOffline: true,
				canSyncMaster: true,
			});
		});

		it("blocks master sync cleanly on protocol, schema, or bridge version mismatch while allowing offline boot", () => {
			const protoMismatch = evaluateBridgeCompatibility(manifest, {
				version: "2.1.0",
				stateProtocolVersion: 2,
				stateSchemaVersion: 1,
			});
			expect(protoMismatch.status).toBe("protocol_mismatch");
			expect(protoMismatch.canBootOffline).toBe(true);
			expect(protoMismatch.canSyncMaster).toBe(false);

			const schemaMismatch = evaluateBridgeCompatibility(manifest, {
				version: "2.1.0",
				stateProtocolVersion: 1,
				stateSchemaVersion: 99,
			});
			expect(schemaMismatch.status).toBe("protocol_mismatch");
			expect(schemaMismatch.canBootOffline).toBe(true);
			expect(schemaMismatch.canSyncMaster).toBe(false);

			const oldBridge = evaluateBridgeCompatibility(manifest, {
				version: "1.9.9",
				stateProtocolVersion: 1,
				stateSchemaVersion: 1,
			});
			expect(oldBridge.status).toBe("bridge_upgrade_required");
			expect(oldBridge.canBootOffline).toBe(true);
			expect(oldBridge.canSyncMaster).toBe(false);
		});

		it("handles prerelease bridge versions according to SemVer 2.0.0 precedence", () => {
			const pre200 = evaluateBridgeCompatibility(manifest, {
				version: "2.0.0-dev.5",
				stateProtocolVersion: 1,
				stateSchemaVersion: 1,
			});
			expect(pre200.status).toBe("bridge_upgrade_required");
			expect(pre200.canBootOffline).toBe(true);
			expect(pre200.canSyncMaster).toBe(false);

			const beta200 = evaluateBridgeCompatibility(manifest, {
				version: "2.0.0-beta.1",
				stateProtocolVersion: 1,
				stateSchemaVersion: 1,
			});
			expect(beta200.status).toBe("bridge_upgrade_required");
			expect(beta200.canSyncMaster).toBe(false);

			const pre210 = evaluateBridgeCompatibility(manifest, {
				version: "2.1.0-dev.1",
				stateProtocolVersion: 1,
				stateSchemaVersion: 1,
			});
			expect(pre210).toEqual({
				status: "compatible",
				canBootOffline: true,
				canSyncMaster: true,
			});

			const prereleaseMinManifest = makeValidManifest({
				minBridgeVersion: "2.0.0-dev.4",
			});
			expect(
				evaluateBridgeCompatibility(prereleaseMinManifest, {
					version: "2.0.0-dev.5",
					stateProtocolVersion: 1,
					stateSchemaVersion: 1,
				}).status,
			).toBe("compatible");
			expect(
				evaluateBridgeCompatibility(prereleaseMinManifest, {
					version: "2.0.0-dev.3",
					stateProtocolVersion: 1,
					stateSchemaVersion: 1,
				}).status,
			).toBe("bridge_upgrade_required");
		});
	});

	describe("assertStoreSafeRemoteAsset", () => {
		it("blocks core_shell_code unconditionally to comply with store rules", () => {
			expect(() =>
				assertStoreSafeRemoteAsset(
					"https://www.naia.land/assets/main.js",
					"core_shell_code",
				),
			).toThrow(/core_shell_code/);
		});

		it("allows valid HTTPS data_sync and signed_naia_asset URLs", () => {
			expect(
				assertStoreSafeRemoteAsset(
					"https://api.naia.land/v1/master-state/snapshot",
					"data_sync",
				),
			).toBe("https://api.naia.land/v1/master-state/snapshot");

			expect(
				assertStoreSafeRemoteAsset(
					"https://www.naia.land/assets/character.vrm",
					"signed_naia_asset",
				),
			).toBe("https://www.naia.land/assets/character.vrm");
		});

		it.each([
			"javascript:alert(1)",
			"data:text/html,<script>alert(1)</script>",
			"file:///etc/passwd",
			"http://api.naia.land/v1/master-state/meta",
			"https://user:pass@api.naia.land/v1/master-state/meta",
			"http://127.0.0.1:18792/v1/master-state/meta",
			"",
			"not-a-url",
		])("blocks unsafe remote URL %j by default", (badUrl) => {
			expect(() => assertStoreSafeRemoteAsset(badUrl, "data_sync")).toThrow();
		});

		it("allows loopback http ONLY when allowDesktopLoopback is explicitly enabled", () => {
			expect(
				assertStoreSafeRemoteAsset(
					"http://127.0.0.1:18792/v1/master-state/meta",
					"data_sync",
					{ allowDesktopLoopback: true },
				),
			).toBe("http://127.0.0.1:18792/v1/master-state/meta");

			expect(
				assertStoreSafeRemoteAsset(
					"http://localhost:18792/v1/master-state/meta",
					"data_sync",
					{ allowDesktopLoopback: true },
				),
			).toBe("http://localhost:18792/v1/master-state/meta");

			expect(() =>
				assertStoreSafeRemoteAsset(
					"http://192.168.1.10:18792/v1/master-state/meta",
					"data_sync",
					{ allowDesktopLoopback: true },
				),
			).toThrow();
		});
	});
});

describe("stage-capacitor-app.mjs", () => {
	it("produces valid Android and iOS staging plans with --plan-only without modifying disk", () => {
		const distDir = createTempDir("naia-stage-dist-");
		const stageDir = join(createTempDir("naia-stage-root-"), "isolated-stage");
		populateDistDir(distDir);

		execFileSync(
			process.execPath,
			[
				MANIFEST_SCRIPT,
				"--out-dir",
				distDir,
				"--target",
				"mobile",
				"--release-tag",
				"web-v0.2.6",
				"--git-sha",
				"1d05db85",
				"--shell-version",
				"0.2.6",
				"--min-bridge-version",
				"2.0.0",
			],
			{ encoding: "utf8" },
		);

		const androidStdout = execFileSync(
			process.execPath,
			[
				STAGE_SCRIPT,
				"--platform",
				"android",
				"--dist-dir",
				distDir,
				"--stage-dir",
				stageDir,
				"--release-tag",
				"web-v0.2.6",
				"--instance",
				"prod",
				"--plan-only",
			],
			{ encoding: "utf8" },
		);
		const androidResult = JSON.parse(androidStdout) as {
			applied: boolean;
			plan: {
				platform: string;
				instance: string;
				releaseTag: string;
				capacitorConfig: {
					appId: string;
					server: { androidScheme: string };
					android: { allowMixedContent: boolean };
				};
				deepLink: { url: string };
				preservesShellPackageJson: boolean;
			};
		};
		expect(androidResult.applied).toBe(false);
		expect(androidResult.plan.platform).toBe("android");
		expect(androidResult.plan.instance).toBe("prod");
		expect(androidResult.plan.releaseTag).toBe("web-v0.2.6");
		expect(androidResult.plan.capacitorConfig.appId).toBe("land.naia.app");
		expect(androidResult.plan.capacitorConfig.server.androidScheme).toBe("https");
		expect(androidResult.plan.capacitorConfig.android.allowMixedContent).toBe(false);
		expect(androidResult.plan.deepLink.url).toBe("land.naia.app://auth/callback");
		expect(androidResult.plan.preservesShellPackageJson).toBe(true);
		expect(existsSync(stageDir)).toBe(false);

		const iosStdout = execFileSync(
			process.execPath,
			[
				STAGE_SCRIPT,
				"--platform",
				"ios",
				"--dist-dir",
				distDir,
				"--stage-dir",
				stageDir,
				"--release-tag",
				"web-v0.2.6",
				"--instance",
				"dev",
				"--plan-only",
			],
			{ encoding: "utf8" },
		);
		const iosResult = JSON.parse(iosStdout) as {
			applied: boolean;
			plan: {
				platform: string;
				capacitorConfig: {
					appId: string;
					server: { iosScheme: string };
				};
				deepLink: { CFBundleURLSchemes: string[]; url: string };
			};
		};
		expect(iosResult.applied).toBe(false);
		expect(iosResult.plan.platform).toBe("ios");
		expect(iosResult.plan.capacitorConfig.appId).toBe("land.naia.app");
		expect(iosResult.plan.capacitorConfig.server.iosScheme).toBe("capacitor");
		expect(iosResult.plan.deepLink.CFBundleURLSchemes).toEqual(["land.naia.app"]);
		expect(iosResult.plan.deepLink.url).toBe("land.naia.app://auth/callback");
		expect(existsSync(stageDir)).toBe(false);
	});

	it("fails closed when bundle-manifest.json is missing or release-tag mismatches", () => {
		const distDir = createTempDir("naia-stage-nomanifest-");
		const stageDir = join(createTempDir("naia-stage-root2-"), "isolated-stage");
		populateDistDir(distDir);

		expect(() =>
			execFileSync(
				process.execPath,
				[
					STAGE_SCRIPT,
					"--platform",
					"android",
					"--dist-dir",
					distDir,
					"--stage-dir",
					stageDir,
					"--plan-only",
				],
				{ stdio: "pipe" },
			),
		).toThrow();

		execFileSync(
			process.execPath,
			[
				MANIFEST_SCRIPT,
				"--out-dir",
				distDir,
				"--target",
				"mobile",
				"--release-tag",
				"web-v0.2.6",
				"--git-sha",
				"1d05db85",
				"--shell-version",
				"0.2.6",
				"--min-bridge-version",
				"2.0.0",
			],
			{ encoding: "utf8" },
		);

		expect(() =>
			execFileSync(
				process.execPath,
				[
					STAGE_SCRIPT,
					"--platform",
					"ios",
					"--dist-dir",
					distDir,
					"--stage-dir",
					stageDir,
					"--release-tag",
					"web-v9.9.9",
					"--plan-only",
				],
				{ stdio: "pipe" },
			),
		).toThrow();
	});

	it("rejects tampered index.html whose SHA-256 differs from manifest.indexSha256", () => {
		const distDir = createTempDir("naia-stage-tamper-");
		const stageDir = join(createTempDir("naia-stage-tamper-out-"), "stage");
		populateDistDir(distDir, "<!doctype html><title>Original</title>");

		execFileSync(
			process.execPath,
			[
				MANIFEST_SCRIPT,
				"--out-dir",
				distDir,
				"--target",
				"mobile",
				"--release-tag",
				"web-v0.2.6",
				"--git-sha",
				"ae515d58",
				"--shell-version",
				"0.2.6",
				"--min-bridge-version",
				"2.0.0",
			],
			{ encoding: "utf8" },
		);

		// Tamper index.html after manifest generation
		writeFileSync(
			join(distDir, "index.html"),
			"<!doctype html><title>Tampered</title>",
			"utf8",
		);

		expect(() =>
			execFileSync(
				process.execPath,
				[
					STAGE_SCRIPT,
					"--platform",
					"android",
					"--dist-dir",
					distDir,
					"--stage-dir",
					stageDir,
					"--plan-only",
				],
				{ stdio: "pipe" },
			),
		).toThrow();

		expect(() =>
			execFileSync(
				process.execPath,
				[
					STAGE_SCRIPT,
					"--platform",
					"ios",
					"--dist-dir",
					distDir,
					"--stage-dir",
					stageDir,
				],
				{ stdio: "pipe" },
			),
		).toThrow();
		expect(existsSync(stageDir)).toBe(false);
	});

	it.each(["gitSha", "builtAt", "bridgeProtocolVersion", "stateSchemaVersion"] as const)(
		"rejects bundle-manifest.json missing required field %s",
		(omittedField) => {
			const distDir = createTempDir(`naia-stage-missing-${omittedField}-`);
			const stageDir = join(createTempDir("naia-stage-missing-out-"), "stage");
			const html = "<!doctype html><title>Naia</title>";
			populateDistDir(distDir, html);

			const manifest = makeValidManifest({
				indexSha256: createHash("sha256").update(html, "utf8").digest("hex"),
				assetCount: 3,
			}) as unknown as Record<string, unknown>;
			delete manifest[omittedField];
			writeFileSync(
				join(distDir, "bundle-manifest.json"),
				JSON.stringify(manifest, null, 2),
				"utf8",
			);

			expect(() =>
				execFileSync(
					process.execPath,
					[
						STAGE_SCRIPT,
						"--platform",
						"android",
						"--dist-dir",
						distDir,
						"--stage-dir",
						stageDir,
						"--plan-only",
					],
					{ stdio: "pipe" },
				),
			).toThrow();
		},
	);

	it("patchIosInfoPlistOAuth scopes CFBundleURLTypes/CFBundleURLSchemes properly without duplicate keys", async () => {
		const stageMod = (await import(pathToFileURL(STAGE_SCRIPT).href)) as {
			patchIosInfoPlistOAuth: (xml: string) => string;
		};

		// Case 1: CFBundleIdentifier is hardcoded to land.naia.app, no CFBundleURLTypes yet
		const plistWithHardcodedBundleId = [
			'<?xml version="1.0" encoding="UTF-8"?>',
			'<plist version="1.0">',
			"<dict>",
			"\t<key>CFBundleIdentifier</key>",
			"\t<string>land.naia.app</string>",
			"</dict>",
			"</plist>",
		].join("\n");

		const patched1 = stageMod.patchIosInfoPlistOAuth(plistWithHardcodedBundleId);
		expect(patched1).toContain("<key>CFBundleURLTypes</key>");
		expect(patched1).toContain("<key>CFBundleURLSchemes</key>");
		expect(patched1.match(/<key>CFBundleURLTypes<\/key>/g)).toHaveLength(1);
		// Idempotent on second pass
		expect(stageMod.patchIosInfoPlistOAuth(patched1)).toBe(patched1);

		// Case 2: Existing CFBundleURLTypes with a different scheme (and even CFBundleURLName=land.naia.app)
		const plistWithExistingUrlTypes = [
			'<?xml version="1.0" encoding="UTF-8"?>',
			'<plist version="1.0">',
			"<dict>",
			"\t<key>CFBundleIdentifier</key>",
			"\t<string>land.naia.app</string>",
			"\t<key>CFBundleURLTypes</key>",
			"\t<array>",
			"\t\t<dict>",
			"\t\t\t<key>CFBundleURLName</key>",
			"\t\t\t<string>land.naia.app</string>",
			"\t\t\t<key>CFBundleURLSchemes</key>",
			"\t\t\t<array>",
			"\t\t\t\t<string>other.scheme</string>",
			"\t\t\t</array>",
			"\t\t</dict>",
			"\t</array>",
			"</dict>",
			"</plist>",
		].join("\n");

		const patched2 = stageMod.patchIosInfoPlistOAuth(plistWithExistingUrlTypes);
		// Must NOT create duplicate CFBundleURLTypes key
		expect(patched2.match(/<key>CFBundleURLTypes<\/key>/g)).toHaveLength(1);
		// Must preserve existing scheme and add land.naia.app scheme inside the existing array
		expect(patched2).toContain("<string>other.scheme</string>");
		expect(patched2).toMatch(
			/<key>CFBundleURLSchemes<\/key>\s*<array>\s*<string>land\.naia\.app<\/string>\s*<\/array>/,
		);
		// Idempotent on second pass
		expect(stageMod.patchIosInfoPlistOAuth(patched2)).toBe(patched2);

		// Case 3: Self-closing <key>CFBundleURLTypes</key><array/>
		const plistWithSelfClosingArray = [
			'<?xml version="1.0" encoding="UTF-8"?>',
			'<plist version="1.0">',
			"<dict>",
			"\t<key>CFBundleURLTypes</key>",
			"\t<array/>",
			"</dict>",
			"</plist>",
		].join("\n");
		const patched3 = stageMod.patchIosInfoPlistOAuth(plistWithSelfClosingArray);
		expect(patched3.match(/<key>CFBundleURLTypes<\/key>/g)).toHaveLength(1);
		expect(patched3).toMatch(
			/<key>CFBundleURLSchemes<\/key>\s*<array>\s*<string>land\.naia\.app<\/string>\s*<\/array>/,
		);
		expect(stageMod.patchIosInfoPlistOAuth(patched3)).toBe(patched3);
	});

	it("updates .github/workflows/build-mobile.yml with checked-out git rev-parse HEAD, tightened ref regex, and manifest checks", () => {
		const workflow = readFileSync(
			resolve(REPO_ROOT, ".github/workflows/build-mobile.yml"),
			"utf8",
		);
		expect(workflow).toMatch(/release_ref:/);
		expect(workflow).toMatch(/generate-bundle-manifest\.mjs/);
		expect(workflow).toMatch(/assets\/public\/bundle-manifest\.json/);
		// BLOCKER regression: must resolve checked-out HEAD SHA, never ${{ github.sha }}
		expect(workflow).toMatch(/COMMIT_SHA="\$\(git rev-parse HEAD\)"/);
		expect(workflow).not.toContain("github.sha");
		expect(workflow).toMatch(/--built-at "\$BUILT_AT"/);

		// Extract and execute the actual bash ref-validation block from build-mobile.yml
		const validateStepMatch =
			/name: Validate optional release_ref input[\s\S]*?run: \|\n([\s\S]*?)\n\s*- uses: actions\/checkout/.exec(
				workflow,
			);
		expect(validateStepMatch).not.toBeNull();
		const bashScript = validateStepMatch![1].replace(/^ {10}/gm, "");

		for (const goodRef of [
			"",
			"web-v0.2.6",
			"refs/tags/web-v0.2.6",
			"feat/jun-shell-pinned-bundle-1225",
			"ae515d58",
		]) {
			expect(() =>
				execFileSync("bash", ["-c", bashScript], {
					env: { ...process.env, INPUT_RELEASE_REF: goodRef },
					stdio: "pipe",
				}),
			).not.toThrow();
		}

		for (const badRef of [
			"foo:bar",
			"web-v0.2.6..1",
			"../escape",
			"refs//tags/v1",
			"main@{0}",
			"web-v0.2.6.",
			"web-v0.2.6/",
			"web-v0.2.6.lock",
			"refs/tags/a.lock/b",
			"web+v1",
			"-leading-dash",
		]) {
			expect(() =>
				execFileSync("bash", ["-c", bashScript], {
					env: { ...process.env, INPUT_RELEASE_REF: badRef },
					stdio: "pipe",
				}),
			).toThrow();
		}
	});
});
