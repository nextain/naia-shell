#!/usr/bin/env node
/**
 * Deterministic static bundle manifest generator for naia-shell.
 *
 * Inspects a built static output directory (`dist/` or `dist-web/`), verifies
 * `index.html`, computes its SHA-256 digest and recursive static asset count,
 * and atomically writes `<out-dir>/bundle-manifest.json` with zero absolute
 * host paths.
 */
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
	existsSync,
	readdirSync,
	readFileSync,
	renameSync,
	statSync,
	unlinkSync,
	writeFileSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

export const BUNDLE_MANIFEST_FILENAME = "bundle-manifest.json";
export const VALID_TARGETS = Object.freeze(["desktop", "mobile", "web"]);
export const DEFAULT_BRIDGE_PROTOCOL_VERSION = 1;
export const DEFAULT_STATE_SCHEMA_VERSION = 1;
export const DEFAULT_MIN_BRIDGE_VERSION = "2.0.0";

const SEMVER_RE =
	/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-((?:0|[1-9]\d*|\d*[A-Za-z-][0-9A-Za-z-]*)(?:\.(?:0|[1-9]\d*|\d*[A-Za-z-][0-9A-Za-z-]*))*))?(?:\+([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?$/;
const SAFE_RELEASE_TAG_RE = /^[A-Za-z0-9][A-Za-z0-9._/-]{0,127}$/;
const SAFE_GIT_SHA_RE = /^[A-Za-z0-9._-]{1,64}$/;
const HOST_PATH_RE = /(?:^|[\s"'=])(?:\/(?:home|tmp|Users|var|etc|opt|root)\/|[A-Za-z]:\\)/;

export function isValidSemver(value) {
	return typeof value === "string" && SEMVER_RE.test(value);
}

export function validateReleaseTag(tag) {
	if (typeof tag !== "string" || tag.length === 0) {
		throw new Error("Invalid releaseTag: non-empty string is required");
	}
	if (
		/\s/.test(tag) ||
		!SAFE_RELEASE_TAG_RE.test(tag) ||
		tag.includes("..") ||
		tag.includes("//") ||
		tag.includes("@{") ||
		tag.endsWith(".") ||
		tag.endsWith("/") ||
		tag.endsWith(".lock") ||
		tag.includes(".lock/")
	) {
		throw new Error(
			"Invalid releaseTag: contains disallowed whitespace, path traversal, or invalid git ref characters",
		);
	}
	if (HOST_PATH_RE.test(tag)) {
		throw new Error("Invalid releaseTag: absolute host paths are not allowed");
	}
	return tag;
}

export function validateGitSha(sha) {
	if (typeof sha !== "string" || !SAFE_GIT_SHA_RE.test(sha)) {
		throw new Error("Invalid gitSha: expected 1-64 safe identifier characters");
	}
	return sha;
}

export function validateTarget(target) {
	if (typeof target !== "string" || !VALID_TARGETS.includes(target)) {
		throw new Error(
			`Invalid target: expected one of ${VALID_TARGETS.join(", ")}`,
		);
	}
	return target;
}

function readDefaultShellVersion() {
	try {
		const scriptDir = dirname(fileURLToPath(import.meta.url));
		const pkgPath = resolve(scriptDir, "../package.json");
		const pkg = JSON.parse(readFileSync(pkgPath, "utf8"));
		if (isValidSemver(pkg.version)) {
			return pkg.version;
		}
	} catch {
		// Fall through to explicit validation error if caller did not pass shellVersion.
	}
	return null;
}

export function readDefaultGitSha(
	cwd = dirname(fileURLToPath(import.meta.url)),
) {
	try {
		const sha = execFileSync("git", ["rev-parse", "HEAD"], {
			cwd,
			encoding: "utf8",
			stdio: ["ignore", "pipe", "ignore"],
		}).trim();
		if (SAFE_GIT_SHA_RE.test(sha)) {
			return sha;
		}
	} catch {
		// Outside git repository or git unavailable — fall back safely.
	}
	return "unknown";
}

function countStaticAssetsRecursive(dirPath, rootDir) {
	let count = 0;
	const entries = readdirSync(dirPath, { withFileTypes: true });
	for (const entry of entries) {
		const fullPath = join(dirPath, entry.name);
		if (entry.isDirectory()) {
			count += countStaticAssetsRecursive(fullPath, rootDir);
		} else if (entry.isFile()) {
			const isRootManifest =
				dirPath === rootDir &&
				(entry.name === BUNDLE_MANIFEST_FILENAME ||
					entry.name.startsWith(`.${BUNDLE_MANIFEST_FILENAME}.`));
			if (!isRootManifest) {
				count += 1;
			}
		}
	}
	return count;
}

function assertNoHostPaths(manifest) {
	for (const [key, value] of Object.entries(manifest)) {
		if (typeof value === "string" && HOST_PATH_RE.test(value)) {
			throw new Error(
				`Refusing to write manifest field "${key}" containing a host path`,
			);
		}
	}
}

export function generateBundleManifest(options) {
	const {
		outDir,
		target,
		releaseTag,
		gitSha,
		shellVersion,
		minBridgeVersion = DEFAULT_MIN_BRIDGE_VERSION,
		bridgeProtocolVersion = DEFAULT_BRIDGE_PROTOCOL_VERSION,
		stateSchemaVersion = DEFAULT_STATE_SCHEMA_VERSION,
		builtAt = new Date().toISOString(),
		gitCwd,
	} = options ?? {};

	if (typeof outDir !== "string" || outDir.trim().length === 0) {
		throw new Error("Invalid outDir: directory path is required");
	}
	const resolvedOutDir = resolve(outDir);
	if (!existsSync(resolvedOutDir) || !statSync(resolvedOutDir).isDirectory()) {
		throw new Error(`outDir does not exist or is not a directory: ${outDir}`);
	}

	const indexPath = join(resolvedOutDir, "index.html");
	if (!existsSync(indexPath) || !statSync(indexPath).isFile()) {
		throw new Error(`Required index.html is missing inside outDir`);
	}

	const resolvedShellVersion =
		shellVersion === undefined ? readDefaultShellVersion() : shellVersion;
	if (!isValidSemver(resolvedShellVersion)) {
		throw new Error("Invalid shellVersion: expected semver X.Y.Z[-prerelease]");
	}

	const resolvedReleaseTag =
		releaseTag === undefined ? `web-v${resolvedShellVersion}` : releaseTag;
	const resolvedGitSha =
		gitSha === undefined ? readDefaultGitSha(gitCwd) : gitSha;

	const validatedTarget = validateTarget(target);
	const validatedReleaseTag = validateReleaseTag(resolvedReleaseTag);
	const validatedGitSha = validateGitSha(resolvedGitSha);

	if (!isValidSemver(minBridgeVersion)) {
		throw new Error(
			"Invalid minBridgeVersion: expected semver X.Y.Z[-prerelease]",
		);
	}
	if (!Number.isInteger(bridgeProtocolVersion) || bridgeProtocolVersion < 1) {
		throw new Error(
			"Invalid bridgeProtocolVersion: positive integer required",
		);
	}
	if (!Number.isInteger(stateSchemaVersion) || stateSchemaVersion < 1) {
		throw new Error("Invalid stateSchemaVersion: positive integer required");
	}
	if (typeof builtAt !== "string" || Number.isNaN(Date.parse(builtAt))) {
		throw new Error("Invalid builtAt: ISO-8601 timestamp string required");
	}

	const indexBytes = readFileSync(indexPath);
	const indexSha256 = createHash("sha256").update(indexBytes).digest("hex");
	const assetCount = countStaticAssetsRecursive(resolvedOutDir, resolvedOutDir);

	const manifest = {
		manifestVersion: 1,
		shellVersion: resolvedShellVersion,
		releaseTag: validatedReleaseTag,
		gitSha: validatedGitSha,
		builtAt,
		target: validatedTarget,
		bridgeProtocolVersion,
		minBridgeVersion,
		stateSchemaVersion,
		offlineCapable: true,
		indexSha256,
		assetCount,
	};

	assertNoHostPaths(manifest);

	const manifestPath = join(resolvedOutDir, BUNDLE_MANIFEST_FILENAME);
	const tempPath = join(
		resolvedOutDir,
		`.${BUNDLE_MANIFEST_FILENAME}.${process.pid}.${Date.now()}.tmp`,
	);
	const serialized = `${JSON.stringify(manifest, null, 2)}\n`;

	try {
		writeFileSync(tempPath, serialized, "utf8");
		renameSync(tempPath, manifestPath);
	} catch (error) {
		try {
			if (existsSync(tempPath)) {
				unlinkSync(tempPath);
			}
		} catch {
			// Ignore best-effort cleanup failure.
		}
		throw error;
	}

	return { manifest, manifestPath };
}

export function parseCliArgs(argv) {
	const parsed = {};
	for (let i = 0; i < argv.length; i += 1) {
		const arg = argv[i];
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
				parsed.target = value;
				break;
			case "release-tag":
				parsed.releaseTag = value;
				break;
			case "git-sha":
				parsed.gitSha = value;
				break;
			case "shell-version":
				parsed.shellVersion = value;
				break;
			case "min-bridge-version":
				parsed.minBridgeVersion = value;
				break;
			case "built-at":
				parsed.builtAt = value;
				break;
			default:
				throw new Error(`Unknown option: --${key}`);
		}
	}
	return parsed;
}

const isCliEntry =
	typeof process.argv[1] === "string" &&
	import.meta.url === pathToFileURL(resolve(process.argv[1])).href;

if (isCliEntry) {
	try {
		const options = parseCliArgs(process.argv.slice(2));
		const { manifest } = generateBundleManifest(options);
		console.log(
			`[generate-bundle-manifest] target=${manifest.target} releaseTag=${manifest.releaseTag} assets=${manifest.assetCount} indexSha256=${manifest.indexSha256.slice(0, 12)}`,
		);
	} catch (error) {
		console.error(
			`[generate-bundle-manifest] ${error instanceof Error ? error.message : String(error)}`,
		);
		process.exit(1);
	}
}
