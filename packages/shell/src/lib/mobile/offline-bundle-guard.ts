/**
 * Offline-first embedded bundle & store-boundary guard for naia-shell.
 *
 * Pure browser/WebView-safe TypeScript (zero Node.js imports) shared across
 * Desktop (Tauri), Mobile (Capacitor Android/iOS), and Web runtimes.
 */

export type BundleTarget = "desktop" | "mobile" | "web";

export interface BundleManifestV1 {
	manifestVersion: 1;
	shellVersion: string;
	releaseTag: string;
	gitSha: string;
	builtAt: string;
	target: BundleTarget;
	bridgeProtocolVersion: number;
	minBridgeVersion: string;
	stateSchemaVersion: number;
	offlineCapable: true;
	indexSha256: string;
	assetCount: number;
}

export interface BridgeHealthSnapshot {
	version?: string;
	stateProtocolVersion?: number;
	stateSchemaVersion?: number;
}

export type BridgeCompatibilityStatus =
	| "compatible"
	| "offline_embedded"
	| "protocol_mismatch"
	| "bridge_upgrade_required";

export interface BridgeCompatibilityResult {
	status: BridgeCompatibilityStatus;
	canBootOffline: true;
	canSyncMaster: boolean;
	reason?: string;
}

export type RemoteAssetKind =
	| "data_sync"
	| "signed_naia_asset"
	| "core_shell_code";

export interface StoreSafeAssetOptions {
	/**
	 * Allow `http://127.0.0.1` / `http://localhost` / `http://[::1]` only for
	 * non-Capacitor desktop local sidecars. Defaults to `false`.
	 */
	allowDesktopLoopback?: boolean;
}

export interface EmbeddedBootPlanInput {
	manifest: BundleManifestV1;
	online: boolean;
	bridgeHealth: BridgeHealthSnapshot | null;
}

export interface EmbeddedBootPlan {
	source: "embedded_bundle";
	networkRequiredForBoot: false;
	online: boolean;
	manifest: BundleManifestV1;
	compatibility: BridgeCompatibilityResult;
}

const VALID_TARGETS: ReadonlySet<string> = new Set([
	"desktop",
	"mobile",
	"web",
]);
const SEMVER_RE =
	/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-((?:0|[1-9]\d*|\d*[A-Za-z-][0-9A-Za-z-]*)(?:\.(?:0|[1-9]\d*|\d*[A-Za-z-][0-9A-Za-z-]*))*))?(?:\+([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?$/;
const DIGITS_ONLY_RE = /^\d+$/;
const SHA256_HEX_RE = /^[0-9a-f]{64}$/;
const SAFE_TAG_RE = /^[A-Za-z0-9][A-Za-z0-9._/-]{0,127}$/;
const SAFE_GIT_SHA_RE = /^[A-Za-z0-9._-]{1,64}$/;
const LOOPBACK_HOSTS: ReadonlySet<string> = new Set([
	"127.0.0.1",
	"localhost",
	"[::1]",
]);

interface ParsedSemver {
	major: number;
	minor: number;
	patch: number;
	prerelease: string[];
}

function parseSemver(version: string): ParsedSemver {
	if (typeof version !== "string") {
		throw new Error("Invalid semver: string expected");
	}
	const match = SEMVER_RE.exec(version.trim());
	if (!match) {
		throw new Error(`Invalid semver format: "${version}"`);
	}
	return {
		major: Number.parseInt(match[1], 10),
		minor: Number.parseInt(match[2], 10),
		patch: Number.parseInt(match[3], 10),
		prerelease: match[4] ? match[4].split(".") : [],
	};
}

function comparePrereleaseIdentifier(a: string, b: string): -1 | 0 | 1 {
	if (a === b) return 0;
	const aIsNum = DIGITS_ONLY_RE.test(a);
	const bIsNum = DIGITS_ONLY_RE.test(b);
	if (aIsNum && bIsNum) {
		if (a.length !== b.length) return a.length < b.length ? -1 : 1;
		return a < b ? -1 : 1;
	}
	if (aIsNum) return -1;
	if (bIsNum) return 1;
	return a < b ? -1 : 1;
}

function isValidSemver(value: unknown): value is string {
	return typeof value === "string" && SEMVER_RE.test(value);
}

function isValidReleaseTag(value: unknown): value is string {
	if (typeof value !== "string" || !SAFE_TAG_RE.test(value)) {
		return false;
	}
	if (
		value.includes("..") ||
		value.includes("//") ||
		value.includes("@{") ||
		value.endsWith(".") ||
		value.endsWith("/") ||
		value.endsWith(".lock") ||
		value.includes(".lock/")
	) {
		return false;
	}
	return true;
}

/**
 * Compares two SemVer 2.0.0 strings (with optional prerelease identifiers).
 * Build metadata (`+...`) is ignored for precedence per SemVer 2.0.0 §10.
 * Returns `-1` if `a < b`, `0` if `a === b`, or `1` if `a > b`.
 */
export function compareSemver(a: string, b: string): -1 | 0 | 1 {
	const parsedA = parseSemver(a);
	const parsedB = parseSemver(b);
	if (parsedA.major !== parsedB.major) {
		return parsedA.major < parsedB.major ? -1 : 1;
	}
	if (parsedA.minor !== parsedB.minor) {
		return parsedA.minor < parsedB.minor ? -1 : 1;
	}
	if (parsedA.patch !== parsedB.patch) {
		return parsedA.patch < parsedB.patch ? -1 : 1;
	}

	const aPre = parsedA.prerelease;
	const bPre = parsedB.prerelease;
	if (aPre.length === 0 && bPre.length === 0) return 0;
	if (aPre.length === 0) return 1;
	if (bPre.length === 0) return -1;

	const minLen = Math.min(aPre.length, bPre.length);
	for (let i = 0; i < minLen; i += 1) {
		const cmp = comparePrereleaseIdentifier(aPre[i], bPre[i]);
		if (cmp !== 0) return cmp;
	}
	if (aPre.length !== bPre.length) {
		return aPre.length < bPre.length ? -1 : 1;
	}
	return 0;
}

/**
 * Strictly validates an untrusted `bundle-manifest.json` payload.
 * Returns a normalized `BundleManifestV1` object or `null` if any check fails.
 */
export function validateBundleManifest(raw: unknown): BundleManifestV1 | null {
	if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
		return null;
	}
	const record = raw as Record<string, unknown>;

	if (record.manifestVersion !== 1) return null;
	if (!isValidSemver(record.shellVersion)) return null;
	if (!isValidSemver(record.minBridgeVersion)) return null;
	if (!isValidReleaseTag(record.releaseTag)) {
		return null;
	}
	if (
		typeof record.gitSha !== "string" ||
		!SAFE_GIT_SHA_RE.test(record.gitSha)
	) {
		return null;
	}
	if (
		typeof record.builtAt !== "string" ||
		record.builtAt.trim().length === 0 ||
		Number.isNaN(Date.parse(record.builtAt))
	) {
		return null;
	}
	if (typeof record.target !== "string" || !VALID_TARGETS.has(record.target)) {
		return null;
	}
	if (
		typeof record.bridgeProtocolVersion !== "number" ||
		!Number.isInteger(record.bridgeProtocolVersion) ||
		record.bridgeProtocolVersion < 1
	) {
		return null;
	}
	if (
		typeof record.stateSchemaVersion !== "number" ||
		!Number.isInteger(record.stateSchemaVersion) ||
		record.stateSchemaVersion < 1
	) {
		return null;
	}
	if (record.offlineCapable !== true) return null;
	if (
		typeof record.indexSha256 !== "string" ||
		!SHA256_HEX_RE.test(record.indexSha256)
	) {
		return null;
	}
	if (
		typeof record.assetCount !== "number" ||
		!Number.isInteger(record.assetCount) ||
		record.assetCount < 1
	) {
		return null;
	}

	return {
		manifestVersion: 1,
		shellVersion: record.shellVersion,
		releaseTag: record.releaseTag,
		gitSha: record.gitSha,
		builtAt: record.builtAt,
		target: record.target as BundleTarget,
		bridgeProtocolVersion: record.bridgeProtocolVersion,
		minBridgeVersion: record.minBridgeVersion,
		stateSchemaVersion: record.stateSchemaVersion,
		offlineCapable: true,
		indexSha256: record.indexSha256,
		assetCount: record.assetCount,
	};
}

/**
 * Evaluates whether the embedded shell bundle can sync with a Master Bridge.
 * Offline boot from the embedded bundle is always permitted (`canBootOffline: true`).
 */
export function evaluateBridgeCompatibility(
	manifest: BundleManifestV1,
	bridgeHealth: BridgeHealthSnapshot | null,
): BridgeCompatibilityResult {
	if (bridgeHealth === null || bridgeHealth === undefined) {
		return {
			status: "offline_embedded",
			canBootOffline: true,
			canSyncMaster: false,
			reason: "bridge_unreachable",
		};
	}

	if (bridgeHealth.stateProtocolVersion !== manifest.bridgeProtocolVersion) {
		return {
			status: "protocol_mismatch",
			canBootOffline: true,
			canSyncMaster: false,
			reason: `bridge_protocol_mismatch:expected_${manifest.bridgeProtocolVersion}_got_${String(bridgeHealth.stateProtocolVersion ?? "missing")}`,
		};
	}

	if (bridgeHealth.stateSchemaVersion !== manifest.stateSchemaVersion) {
		return {
			status: "protocol_mismatch",
			canBootOffline: true,
			canSyncMaster: false,
			reason: `state_schema_mismatch:expected_${manifest.stateSchemaVersion}_got_${String(bridgeHealth.stateSchemaVersion ?? "missing")}`,
		};
	}

	if (
		!isValidSemver(bridgeHealth.version) ||
		compareSemver(bridgeHealth.version, manifest.minBridgeVersion) < 0
	) {
		return {
			status: "bridge_upgrade_required",
			canBootOffline: true,
			canSyncMaster: false,
			reason: `bridge_version_too_old:min_${manifest.minBridgeVersion}_got_${String(bridgeHealth.version ?? "missing")}`,
		};
	}

	return {
		status: "compatible",
		canBootOffline: true,
		canSyncMaster: true,
	};
}

/**
 * Enforces App Store / Play Store remote asset boundaries fail-closed.
 *
 * - Blocks `"core_shell_code"` unconditionally (no remote JS/HTML hot-swap).
 * - Requires `https:` without embedded credentials for `"data_sync"` and
 *   `"signed_naia_asset"` (with optional desktop-only loopback `http:` escape hatch).
 */
export function assertStoreSafeRemoteAsset(
	assetUrl: string,
	kind: RemoteAssetKind,
	options?: StoreSafeAssetOptions,
): string {
	if (kind === "core_shell_code") {
		throw new Error(
			"Blocked remote core_shell_code fetch: core shell updates must ship through signed store packages",
		);
	}
	if (kind !== "data_sync" && kind !== "signed_naia_asset") {
		throw new Error(`Blocked unsupported remote asset kind: ${String(kind)}`);
	}
	if (typeof assetUrl !== "string" || assetUrl.trim().length === 0) {
		throw new Error("Invalid remote asset URL: non-empty string required");
	}

	let parsed: URL;
	try {
		parsed = new URL(assetUrl.trim());
	} catch {
		throw new Error("Invalid remote asset URL: malformed URL");
	}

	if (parsed.username || parsed.password) {
		throw new Error(
			"Blocked remote asset URL: embedded credentials are forbidden",
		);
	}
	if (!parsed.hostname) {
		throw new Error("Invalid remote asset URL: hostname is required");
	}

	const isHttps = parsed.protocol === "https:";
	const isAllowedDesktopLoopback =
		options?.allowDesktopLoopback === true &&
		parsed.protocol === "http:" &&
		LOOPBACK_HOSTS.has(parsed.hostname);

	if (!isHttps && !isAllowedDesktopLoopback) {
		throw new Error(
			`Blocked non-HTTPS remote asset URL scheme: ${parsed.protocol}`,
		);
	}

	return parsed.toString();
}

/**
 * Resolves the deterministic boot plan for the embedded static bundle.
 * Network connectivity is never required to boot the embedded shell.
 */
export function resolveEmbeddedBootPlan({
	manifest,
	online,
	bridgeHealth,
}: EmbeddedBootPlanInput): EmbeddedBootPlan {
	const effectiveHealth = online ? bridgeHealth : null;
	return {
		source: "embedded_bundle",
		networkRequiredForBoot: false,
		online,
		manifest,
		compatibility: evaluateBridgeCompatibility(manifest, effectiveHealth),
	};
}
