#!/usr/bin/env node
/**
 * Reusable single-source static bundle verifier for naia-shell.
 *
 * Verifies a built `dist/` or `dist-web/` directory before desktop/mobile
 * packaging:
 *   1. `index.html` and `bundle-manifest.json` exist and pass full v1 schema validation.
 *   2. Zero host absolute paths appear anywhere inside `bundle-manifest.json`.
 *   3. SHA-256 of `index.html` matches `manifest.indexSha256`.
 *   4. Recursive static asset count (excluding `bundle-manifest.json`) matches `manifest.assetCount`.
 *   5. `packages/shell/package.json` (and optional `pnpm-lock.yaml`) contains zero `@capacitor/*` deps.
 *   6. Optional `--check-capacitor` validates dry-run Capacitor plans (`--plan-only`)
 *      for both Android and iOS targets without mutating repository files.
 */
import { createHash } from "node:crypto";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
	BUNDLE_MANIFEST_FILENAME,
	VALID_TARGETS,
	validateReleaseTag,
} from "./generate-bundle-manifest.mjs";
import {
	stageCapacitorApp,
	validateStagedManifest,
} from "./stage-capacitor-app.mjs";

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url));
const DEFAULT_SHELL_PACKAGE_JSON = resolve(SCRIPT_DIR, "../package.json");
const DEFAULT_LOCKFILE_PATH = resolve(SCRIPT_DIR, "../../../pnpm-lock.yaml");

const HOST_PATH_RE =
	/(?:^|[\s"'=:])(?:\/(?:home|tmp|Users|var|etc|opt|root)\/|[A-Za-z]:\\|file:\/\/\/)/i;
const CAPACITOR_DEP_RE = /^@capacitor(?:\/|$)/;
const LOCKFILE_CAPACITOR_RE = /['"]?(@capacitor\/[A-Za-z0-9._-]+)['"]?/g;

const PACKAGE_DEP_SECTIONS = Object.freeze([
	"dependencies",
	"devDependencies",
	"optionalDependencies",
	"peerDependencies",
	"peerDependenciesMeta",
	"bundledDependencies",
	"bundleDependencies",
	"overrides",
]);

export function countStaticAssetsRecursive(dirPath, rootDir = dirPath) {
	let count = 0;
	const entries = readdirSync(dirPath, { withFileTypes: true });
	for (const entry of entries) {
		const fullPath = join(dirPath, entry.name);
		if (entry.isDirectory()) {
			count += countStaticAssetsRecursive(fullPath, rootDir);
		} else if (entry.isFile()) {
			const isRootManifest =
				dirPath === rootDir && entry.name === BUNDLE_MANIFEST_FILENAME;
			if (!isRootManifest) {
				count += 1;
			}
		}
	}
	return count;
}

export function findHostPathLeaks(value, pathPrefix = "") {
	const leaks = [];
	if (typeof value === "string") {
		if (HOST_PATH_RE.test(value)) {
			leaks.push(pathPrefix || "<root>");
		}
		return leaks;
	}
	if (Array.isArray(value)) {
		for (let i = 0; i < value.length; i += 1) {
			leaks.push(...findHostPathLeaks(value[i], `${pathPrefix}[${i}]`));
		}
		return leaks;
	}
	if (value !== null && typeof value === "object") {
		for (const [key, entryValue] of Object.entries(value)) {
			const nextPath = pathPrefix ? `${pathPrefix}.${key}` : key;
			if (HOST_PATH_RE.test(key)) {
				leaks.push(nextPath);
			}
			leaks.push(...findHostPathLeaks(entryValue, nextPath));
		}
	}
	return leaks;
}

export function findCapacitorDepsInPackageJson(packageJsonPath) {
	const resolvedPath = resolve(packageJsonPath);
	if (!existsSync(resolvedPath) || !statSync(resolvedPath).isFile()) {
		return {
			ok: false,
			errors: [`package.json not found: ${packageJsonPath}`],
			offenders: [],
		};
	}

	let parsed;
	try {
		parsed = JSON.parse(readFileSync(resolvedPath, "utf8"));
	} catch {
		return {
			ok: false,
			errors: [`Malformed JSON in package.json: ${packageJsonPath}`],
			offenders: [],
		};
	}

	if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
		return {
			ok: false,
			errors: [`Invalid package.json root object: ${packageJsonPath}`],
			offenders: [],
		};
	}

	const offenders = [];
	const inspectSection = (sectionName, sectionValue) => {
		if (Array.isArray(sectionValue)) {
			for (const depName of sectionValue) {
				if (typeof depName === "string" && CAPACITOR_DEP_RE.test(depName)) {
					offenders.push(`${sectionName}:${depName}`);
				}
			}
			return;
		}
		if (sectionValue && typeof sectionValue === "object") {
			for (const depName of Object.keys(sectionValue)) {
				if (CAPACITOR_DEP_RE.test(depName)) {
					offenders.push(`${sectionName}:${depName}`);
				}
			}
		}
	};

	for (const section of PACKAGE_DEP_SECTIONS) {
		inspectSection(section, parsed[section]);
	}
	if (parsed.pnpm && typeof parsed.pnpm === "object") {
		inspectSection("pnpm.overrides", parsed.pnpm.overrides);
	}

	return {
		ok: offenders.length === 0,
		errors:
			offenders.length > 0
				? [
						`Forbidden @capacitor/* dependency detected in package.json: ${offenders.join(", ")}`,
					]
				: [],
		offenders,
	};
}

export function findCapacitorDepsInLockfile(lockfilePath) {
	const resolvedPath = resolve(lockfilePath);
	if (!existsSync(resolvedPath) || !statSync(resolvedPath).isFile()) {
		return {
			ok: false,
			errors: [`pnpm-lock.yaml not found: ${lockfilePath}`],
			offenders: [],
		};
	}

	const content = readFileSync(resolvedPath, "utf8");
	const offenders = new Set();
	for (const match of content.matchAll(LOCKFILE_CAPACITOR_RE)) {
		offenders.add(match[1]);
	}
	const list = [...offenders].sort();
	return {
		ok: list.length === 0,
		errors:
			list.length > 0
				? [
						`Forbidden @capacitor/* entry detected in pnpm-lock.yaml: ${list.join(", ")}`,
					]
				: [],
		offenders: list,
	};
}

export function verifySingleSourceBundle(options) {
	const {
		outDir,
		expectedTarget,
		releaseTag,
		instance = "dev",
		checkCapacitor = false,
		shellPackageJsonPath = DEFAULT_SHELL_PACKAGE_JSON,
		lockfilePath,
		stageDir,
	} = options ?? {};

	const errors = [];
	let manifest = null;
	let actualIndexSha256 = null;
	let actualAssetCount = null;
	let capacitorAndroidPlanOk = checkCapacitor ? false : null;
	let capacitorIosPlanOk = checkCapacitor ? false : null;

	// 1. Validate outDir
	let resolvedOutDir = null;
	if (typeof outDir !== "string" || outDir.trim().length === 0) {
		errors.push("Missing required --out-dir directory path");
	} else {
		resolvedOutDir = resolve(outDir);
		if (
			!existsSync(resolvedOutDir) ||
			!statSync(resolvedOutDir).isDirectory()
		) {
			errors.push(`outDir does not exist or is not a directory: ${outDir}`);
			resolvedOutDir = null;
		}
	}

	if (expectedTarget !== undefined && !VALID_TARGETS.includes(expectedTarget)) {
		errors.push(
			`Invalid expected target "${String(expectedTarget)}": expected one of ${VALID_TARGETS.join(", ")}`,
		);
	}

	if (releaseTag !== undefined) {
		try {
			validateReleaseTag(releaseTag);
		} catch (error) {
			errors.push(error instanceof Error ? error.message : String(error));
		}
	}

	// 2. Verify index.html & bundle-manifest.json
	if (resolvedOutDir) {
		const indexPath = join(resolvedOutDir, "index.html");
		if (!existsSync(indexPath) || !statSync(indexPath).isFile()) {
			errors.push(`Missing required index.html in ${outDir}`);
		} else {
			actualIndexSha256 = createHash("sha256")
				.update(readFileSync(indexPath))
				.digest("hex");
		}

		actualAssetCount = countStaticAssetsRecursive(
			resolvedOutDir,
			resolvedOutDir,
		);

		const manifestPath = join(resolvedOutDir, BUNDLE_MANIFEST_FILENAME);
		if (!existsSync(manifestPath) || !statSync(manifestPath).isFile()) {
			errors.push(`Missing required ${BUNDLE_MANIFEST_FILENAME} in ${outDir}`);
		} else {
			let rawManifest = null;
			try {
				rawManifest = JSON.parse(readFileSync(manifestPath, "utf8"));
			} catch {
				errors.push(`Malformed JSON in ${BUNDLE_MANIFEST_FILENAME}`);
			}

			if (rawManifest !== null) {
				const hostPathLeaks = findHostPathLeaks(rawManifest);
				if (hostPathLeaks.length > 0) {
					errors.push(
						`Host absolute path leaked into ${BUNDLE_MANIFEST_FILENAME} fields: ${hostPathLeaks.join(", ")}`,
					);
				}

				try {
					manifest = validateStagedManifest(rawManifest);
				} catch (error) {
					errors.push(error instanceof Error ? error.message : String(error));
				}
			}
		}

		if (manifest) {
			if (expectedTarget !== undefined && manifest.target !== expectedTarget) {
				errors.push(
					`Manifest target mismatch: expected "${expectedTarget}", got "${manifest.target}"`,
				);
			}
			if (releaseTag !== undefined && manifest.releaseTag !== releaseTag) {
				errors.push(
					`Manifest releaseTag mismatch: expected "${releaseTag}", got "${manifest.releaseTag}"`,
				);
			}
			if (
				actualIndexSha256 !== null &&
				actualIndexSha256 !== manifest.indexSha256
			) {
				errors.push(
					`index.html SHA-256 mismatch: manifest expects ${manifest.indexSha256}, actual is ${actualIndexSha256}`,
				);
			}
			if (
				actualAssetCount !== null &&
				actualAssetCount !== manifest.assetCount
			) {
				errors.push(
					`Static asset count drift: manifest expects ${manifest.assetCount}, actual directory contains ${actualAssetCount} static assets`,
				);
			}
		}
	}

	// 3. Verify zero @capacitor/* dependencies in package.json and optional pnpm-lock.yaml
	if (shellPackageJsonPath !== null && shellPackageJsonPath !== false) {
		const pkgCheck = findCapacitorDepsInPackageJson(shellPackageJsonPath);
		errors.push(...pkgCheck.errors);
	}

	if (lockfilePath !== null && lockfilePath !== false) {
		const effectiveLockfile =
			lockfilePath !== undefined
				? lockfilePath
				: existsSync(DEFAULT_LOCKFILE_PATH)
					? DEFAULT_LOCKFILE_PATH
					: null;
		if (effectiveLockfile !== null) {
			const lockCheck = findCapacitorDepsInLockfile(effectiveLockfile);
			errors.push(...lockCheck.errors);
		}
	}

	// 4. Optional Capacitor Android & iOS dry-run plan validation
	if (checkCapacitor) {
		if (!resolvedOutDir) {
			errors.push("Cannot run Capacitor plan checks without a valid outDir");
		} else {
			const baseStageDir =
				stageDir ?? join(tmpdir(), "naia-verify-single-source-capacitor-plan");
			const runPlatformPlan = (platform) => {
				try {
					const result = stageCapacitorApp({
						platform,
						distDir: resolvedOutDir,
						stageDir: join(baseStageDir, platform),
						releaseTag,
						instance,
						planOnly: true,
					});
					if (result.applied !== false) {
						throw new Error(
							`Expected --plan-only dry-run for ${platform}, got applied=true`,
						);
					}
					if (result.plan?.preservesShellPackageJson !== true) {
						throw new Error(
							`Capacitor ${platform} plan did not confirm preservesShellPackageJson=true`,
						);
					}
					if (result.plan?.capacitorConfig?.webDir !== "dist-web") {
						throw new Error(
							`Capacitor ${platform} plan expected webDir="dist-web", got ${JSON.stringify(result.plan?.capacitorConfig?.webDir)}`,
						);
					}
					if (
						platform === "android" &&
						result.plan?.capacitorConfig?.server?.androidScheme !== "https"
					) {
						throw new Error(
							`Capacitor android plan expected server.androidScheme="https"`,
						);
					}
					if (
						platform === "ios" &&
						result.plan?.capacitorConfig?.server?.iosScheme !== "capacitor"
					) {
						throw new Error(
							`Capacitor ios plan expected server.iosScheme="capacitor"`,
						);
					}
					return true;
				} catch (error) {
					errors.push(
						`Capacitor ${platform} plan check failed: ${error instanceof Error ? error.message : String(error)}`,
					);
					return false;
				}
			};

			capacitorAndroidPlanOk = runPlatformPlan("android");
			capacitorIosPlanOk = runPlatformPlan("ios");
		}
	}

	return {
		ok: errors.length === 0,
		target: manifest?.target ?? null,
		releaseTag: manifest?.releaseTag ?? null,
		shellVersion: manifest?.shellVersion ?? null,
		gitSha: manifest?.gitSha ?? null,
		assetCount: actualAssetCount,
		indexSha256: actualIndexSha256,
		capacitorAndroidPlanOk,
		capacitorIosPlanOk,
		errors,
	};
}

export function parseCliArgs(argv) {
	const parsed = { checkCapacitor: false };
	for (let i = 0; i < argv.length; i += 1) {
		const arg = argv[i];
		if (arg === "--check-capacitor") {
			parsed.checkCapacitor = true;
			continue;
		}
		if (arg === "--no-lockfile") {
			parsed.lockfilePath = null;
			continue;
		}
		if (!arg.startsWith("--")) {
			throw new Error(`Unexpected positional argument: ${arg}`);
		}
		const key = arg.slice(2);
		const value = argv[i + 1];
		if (value === undefined || value.startsWith("--")) {
			throw new Error(`Missing value for option --${key}`);
		}
		i += 1;
		switch (key) {
			case "out-dir":
				parsed.outDir = value;
				break;
			case "target":
			case "expected-target":
				parsed.expectedTarget = value;
				break;
			case "release-tag":
				parsed.releaseTag = value;
				break;
			case "instance":
				parsed.instance = value;
				break;
			case "shell-package-json":
				parsed.shellPackageJsonPath = value;
				break;
			case "lockfile":
				parsed.lockfilePath = value;
				break;
			case "stage-dir":
				parsed.stageDir = value;
				break;
			default:
				throw new Error(`Unknown option: --${key}`);
		}
	}
	return parsed;
}

export function formatVerificationSummary(result) {
	const summary = {
		ok: result.ok,
		target: result.target,
		releaseTag: result.releaseTag,
		shellVersion: result.shellVersion,
		gitSha: result.gitSha,
		assetCount: result.assetCount,
		indexSha256: result.indexSha256,
		capacitorAndroidPlanOk: result.capacitorAndroidPlanOk,
		capacitorIosPlanOk: result.capacitorIosPlanOk,
	};
	if (!result.ok) {
		summary.errors = result.errors;
	}
	return summary;
}

const isCliEntry =
	typeof process.argv[1] === "string" &&
	import.meta.url === pathToFileURL(resolve(process.argv[1])).href;

if (isCliEntry) {
	try {
		const options = parseCliArgs(process.argv.slice(2));
		const result = verifySingleSourceBundle(options);
		const summary = formatVerificationSummary(result);
		console.log(JSON.stringify(summary, null, 2));
		if (!result.ok) {
			process.exit(1);
		}
	} catch (error) {
		const message = error instanceof Error ? error.message : String(error);
		console.error(
			JSON.stringify(
				{
					ok: false,
					errors: [message],
				},
				null,
				2,
			),
		);
		process.exit(1);
	}
}
