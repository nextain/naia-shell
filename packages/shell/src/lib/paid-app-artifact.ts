import { ATLAS_APP_ID } from "./app-catalog-ids";
import type { NaiaTool } from "./app-registry";
import { SHELL_RESERVED_TOOL_NAMES } from "./model-facing-tools";
import { extractVerifiedAtlasEntry } from "./paid-app-zip";

export { ATLAS_APP_ID };

/**
 * Same Ed25519 verification key embedded in `packages/shell/src-tauri/src/app.rs`.
 * Rotate at build time with `VITE_NAIA_APP_SIGNING_PUBLIC_KEY` (mirrors
 * `option_env!("NAIA_APP_SIGNING_PUBLIC_KEY")` in Rust).
 */
export const PUBLISHED_APP_SIGNING_PUBLIC_KEY =
	"GCqIQ1dXU07erJixc6UjAaDMgnSfh+GB3ZSRxb+VH2g=";

export const PAID_ARTIFACT_MAX_BYTES = 50 * 1024 * 1024;
export const PAID_APP_FRAME_FILENAME = "paid-app-frame.html";

const SHA256_HEX_RE = /^[0-9a-f]{64}$/;
const ED25519_SIG_RE = /^ed25519:[A-Za-z0-9+/]{86}==$/;
export const ATLAS_ALLOWED_PERMISSIONS: ReadonlySet<string> = new Set([
	"locale",
	"model.ask",
	"speech",
	"storage",
]);

export interface PaidArtifactGrant {
	appId: string;
	version: string;
	downloadPath: string;
	verifiedAt: string;
	size: number;
	sha256: string;
	signature: string;
	permissions: string[];
	manifest: Record<string, unknown>;
}

export interface LoadedPaidAppArtifact {
	appId: string;
	version: string;
	html: string;
	permissions: string[];
	tools: NaiaTool[];
}

/**
 * Strictly validate and copy `manifest.tools` from a cryptographically verified
 * paid-app ZIP artifact. Rejects non-`skill_` names, shell-reserved names,
 * tier 3 (blocked) or invalid tiers, and malformed entries.
 */
export function parseVerifiedPaidAppTools(rawTools: unknown): NaiaTool[] {
	if (rawTools === undefined || rawTools === null) return [];
	if (!Array.isArray(rawTools)) return [];
	const out: NaiaTool[] = [];
	const seen = new Set<string>();
	for (const entry of rawTools) {
		const rec = asRecord(entry);
		if (!rec) continue;
		const name = typeof rec.name === "string" ? rec.name.trim() : "";
		if (
			!name ||
			!name.startsWith("skill_") ||
			SHELL_RESERVED_TOOL_NAMES.has(name) ||
			seen.has(name)
		) {
			continue;
		}
		const description =
			typeof rec.description === "string" ? rec.description.trim() : "";
		if (!description) continue;

		let parameters: NaiaTool["parameters"];
		if (rec.parameters !== undefined) {
			const paramsRec = asRecord(rec.parameters);
			if (!paramsRec) continue;
			if (paramsRec.type !== undefined && paramsRec.type !== "object") continue;
			const props =
				paramsRec.properties !== undefined
					? asRecord(paramsRec.properties)
					: undefined;
			if (paramsRec.properties !== undefined && !props) continue;
			const req = paramsRec.required;
			if (
				req !== undefined &&
				(!Array.isArray(req) || !req.every((r) => typeof r === "string"))
			) {
				continue;
			}
			parameters = {
				type: "object",
				...(props ? { properties: { ...props } } : {}),
				...(Array.isArray(req) ? { required: [...req] } : {}),
			};
		}

		let tier: number | undefined;
		if (rec.tier !== undefined) {
			if (
				typeof rec.tier !== "number" ||
				!Number.isInteger(rec.tier) ||
				(rec.tier !== 0 && rec.tier !== 1 && rec.tier !== 2)
			) {
				continue;
			}
			tier = rec.tier;
		}

		seen.add(name);
		out.push({
			name,
			description,
			...(parameters !== undefined ? { parameters } : {}),
			...(tier !== undefined ? { tier } : {}),
			...(typeof rec.exported === "boolean" ? { exported: rec.exported } : {}),
		});
	}
	return out;
}

export interface VerifyPaidArtifactOptions {
	signingPublicKey?: string;
	subtle?: SubtleCrypto;
}

export function resolveWebAppSigningPublicKey(overrideKey?: string): string {
	const explicit = overrideKey?.trim();
	if (explicit) return explicit;
	const envKey = (
		import.meta.env?.VITE_NAIA_APP_SIGNING_PUBLIC_KEY as string | undefined
	)?.trim();
	return envKey || PUBLISHED_APP_SIGNING_PUBLIC_KEY;
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
	return value && typeof value === "object" && !Array.isArray(value)
		? (value as Record<string, unknown>)
		: undefined;
}

function decodeBase64Strict(encoded: string): Uint8Array | null {
	try {
		const binary = atob(encoded);
		const out = new Uint8Array(binary.length);
		for (let i = 0; i < binary.length; i += 1) {
			out[i] = binary.charCodeAt(i);
		}
		return out;
	} catch {
		return null;
	}
}

function bytesToHex(bytes: Uint8Array): string {
	let out = "";
	for (let i = 0; i < bytes.length; i += 1) {
		out += bytes[i].toString(16).padStart(2, "0");
	}
	return out;
}

function parseStrictPaidPermissions(
	rawPermissions: unknown,
	appId: string,
	requirePresent: boolean,
): string[] | null {
	if (rawPermissions === undefined) {
		return requirePresent ? null : [];
	}
	if (
		!Array.isArray(rawPermissions) ||
		!rawPermissions.every((p) => typeof p === "string")
	) {
		return null;
	}
	const seen = new Set<string>();
	for (const perm of rawPermissions) {
		if (seen.has(perm)) return null;
		if (appId === ATLAS_APP_ID && !ATLAS_ALLOWED_PERMISSIONS.has(perm)) {
			return null;
		}
		seen.add(perm);
	}
	return [...rawPermissions];
}

function stringArraysEqual(a: readonly string[], b: readonly string[]): boolean {
	if (a.length !== b.length) return false;
	for (let i = 0; i < a.length; i += 1) {
		if (a[i] !== b[i]) return false;
	}
	return true;
}

function deepCanonicalEqual(a: unknown, b: unknown): boolean {
	if (Object.is(a, b)) return true;
	if (typeof a !== typeof b || a === null || b === null) return false;
	if (Array.isArray(a) || Array.isArray(b)) {
		if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) {
			return false;
		}
		for (let i = 0; i < a.length; i += 1) {
			if (!deepCanonicalEqual(a[i], b[i])) return false;
		}
		return true;
	}
	const recA = asRecord(a);
	const recB = asRecord(b);
	if (!recA || !recB) return false;
	const aKeys = Object.keys(recA);
	const bKeys = Object.keys(recB);
	if (aKeys.length !== bKeys.length) return false;
	for (const key of aKeys) {
		if (!Object.prototype.hasOwnProperty.call(recB, key)) return false;
		if (!deepCanonicalEqual(recA[key], recB[key])) return false;
	}
	return true;
}

/**
 * Validate a gateway `GET /v1/apps/entitlements/{appId}` response strictly for
 * paid store-only artifacts. Bare `{ entitled: true }` booleans, mismatched
 * IDs/versions, non-GRANTED statuses, invalid download paths, oversized sizes,
 * missing/duplicate/unexpected permissions, and invalid manifest fields all
 * fail closed (`null`).
 */
export function validatePaidArtifactGrant(
	raw: unknown,
	expectedAppId: string,
	expectedVersion: string,
): PaidArtifactGrant | null {
	const payload = asRecord(raw);
	const record = asRecord(payload?.data ?? payload);
	if (!record) return null;

	const expectedPath = `/v1/apps/entitlements/${expectedAppId}/artifact`;
	if (
		record.status !== "GRANTED" ||
		record.app_id !== expectedAppId ||
		typeof record.version !== "string" ||
		!record.version.trim() ||
		record.version !== expectedVersion ||
		record.download_path !== expectedPath ||
		typeof record.verified_at !== "string" ||
		!Number.isFinite(Date.parse(record.verified_at))
	) {
		return null;
	}

	const artifact = asRecord(record.artifact);
	const manifest = asRecord(artifact?.manifest);
	if (!artifact || !manifest) return null;

	if (
		manifest.id !== expectedAppId ||
		manifest.version !== expectedVersion
	) {
		return null;
	}

	if (expectedAppId === ATLAS_APP_ID) {
		if (manifest.manifest_version !== 2) return null;
		if (manifest.entry !== "index.html") return null;
		if (manifest.iconUrl !== undefined && manifest.iconUrl !== "icon.svg") {
			return null;
		}
	}

	const permissions = parseStrictPaidPermissions(
		manifest.permissions,
		expectedAppId,
		expectedAppId === ATLAS_APP_ID,
	);
	if (!permissions) return null;

	const sha256 =
		typeof artifact.sha256 === "string" ? artifact.sha256.toLowerCase() : "";
	const signature =
		typeof artifact.signature === "string" ? artifact.signature : "";
	const size = artifact.size;

	if (
		!SHA256_HEX_RE.test(sha256) ||
		!ED25519_SIG_RE.test(signature) ||
		typeof size !== "number" ||
		!Number.isSafeInteger(size) ||
		size <= 0 ||
		size > PAID_ARTIFACT_MAX_BYTES
	) {
		return null;
	}

	return {
		appId: expectedAppId,
		version: expectedVersion,
		downloadPath: expectedPath,
		verifiedAt: record.verified_at,
		size,
		sha256,
		signature,
		permissions,
		manifest,
	};
}

/**
 * Enforce strict equality between the gateway catalog manifest and the
 * authenticated entitlement grant manifest before trusting or mounting a paid
 * app. Any mismatch in id, version, manifest_version, entry, iconUrl, or
 * permissions (exact ordered list) fails closed.
 */
export function validateCatalogAndGrantManifestMatch(
	catalogManifest: unknown,
	grant: PaidArtifactGrant,
): boolean {
	const catalog = asRecord(catalogManifest);
	if (!catalog) return false;
	if (catalog.id !== grant.appId) return false;
	if (catalog.version !== grant.version) return false;
	if (catalog.manifest_version !== grant.manifest.manifest_version) return false;
	if (catalog.entry !== grant.manifest.entry) return false;
	if (catalog.iconUrl !== grant.manifest.iconUrl) return false;
	const catalogPermissions = parseStrictPaidPermissions(
		catalog.permissions,
		grant.appId,
		grant.appId === ATLAS_APP_ID,
	);
	if (!catalogPermissions) return false;
	if (!stringArraysEqual(catalogPermissions, grant.permissions)) return false;
	if (!deepCanonicalEqual(catalog.tools, grant.manifest.tools)) return false;
	if (!deepCanonicalEqual(catalog.host_permissions, grant.manifest.host_permissions)) {
		return false;
	}
	if (!deepCanonicalEqual(catalog.hostPermissions, grant.manifest.hostPermissions)) {
		return false;
	}
	if (
		!deepCanonicalEqual(
			catalog.optional_permissions,
			grant.manifest.optional_permissions,
		)
	) {
		return false;
	}
	if (
		!deepCanonicalEqual(
			catalog.optionalPermissions,
			grant.manifest.optionalPermissions,
		)
	) {
		return false;
	}
	if (!deepCanonicalEqual(catalog.skills, grant.manifest.skills)) return false;
	return true;
}

function isAllowedInlineUri(value: string): boolean {
	const trimmed = value.trim().toLowerCase();
	if (!trimmed || trimmed.startsWith("#")) return true;
	return trimmed.startsWith("data:");
}

/**
 * Validate that decoded bytes represent a self-contained single HTML document
 * with no external resource references. Uses `DOMParser` (inert, executes no
 * scripts and loads no subresources).
 */
export function validateStandaloneHtmlArtifact(html: string): string {
	if (!/<!doctype\s+html\b/i.test(html) && !/<html\b/i.test(html)) {
		throw new Error("Paid artifact is not a valid HTML document");
	}
	const parser = new DOMParser();
	const doc = parser.parseFromString(html, "text/html");
	if (!doc.documentElement || doc.documentElement.tagName !== "HTML") {
		throw new Error("Paid artifact HTML root element is missing");
	}

	for (const el of doc.querySelectorAll("base[href]")) {
		throw new Error(`Paid artifact must not declare external base: ${el.getAttribute("href") ?? ""}`);
	}
	for (const el of doc.querySelectorAll("iframe, frame, object, embed")) {
		throw new Error(`Paid artifact must not contain nested frame/embed element: <${el.tagName.toLowerCase()}>`);
	}
	for (const el of doc.querySelectorAll("script[src]")) {
		throw new Error(`Paid artifact must not reference external script: ${el.getAttribute("src") ?? ""}`);
	}
	for (const el of doc.querySelectorAll("link[href]")) {
		const href = el.getAttribute("href") ?? "";
		if (!isAllowedInlineUri(href)) {
			throw new Error(`Paid artifact must not reference external link: ${href}`);
		}
	}
	for (const el of doc.querySelectorAll("img[src], source[src], video[src], audio[src], video[poster]")) {
		const attr = el.hasAttribute("poster") && el.tagName === "VIDEO" ? "poster" : "src";
		const value = el.getAttribute(attr) ?? "";
		if (!isAllowedInlineUri(value)) {
			throw new Error(`Paid artifact must not reference external media: ${value}`);
		}
	}
	return html;
}

/**
 * Verify exact ZIP byte size, SHA-256 digest, Ed25519 signature over the raw
 * 32-byte digest (matching gateway `apps.py` and Rust `src-tauri/src/app.rs`),
 * extract `index.html` exclusively via `extractVerifiedAtlasEntry` against the
 * authenticated `grant.manifest` (no raw HTML fallback), and validate
 * standalone HTML structure before returning it for opaque sandbox mounting.
 */
export async function verifyPaidArtifactBytes(
	bytes: Uint8Array,
	grant: PaidArtifactGrant,
	options: VerifyPaidArtifactOptions = {},
): Promise<string> {
	if (
		grant.size <= 0 ||
		grant.size > PAID_ARTIFACT_MAX_BYTES ||
		bytes.byteLength !== grant.size
	) {
		throw new Error("Paid artifact size verification failed");
	}

	const subtle = options.subtle ?? globalThis.crypto?.subtle;
	if (!subtle) {
		throw new Error("Web Crypto SubtleCrypto is required to verify paid artifact");
	}

	const normalizedBytes = new Uint8Array(bytes.byteLength);
	normalizedBytes.set(bytes);
	const digestBuffer = await subtle.digest("SHA-256", normalizedBytes);
	const digestBytes = new Uint8Array(digestBuffer);
	const digestHex = bytesToHex(digestBytes);
	if (digestHex !== grant.sha256.toLowerCase()) {
		throw new Error("Paid artifact SHA-256 digest verification failed");
	}

	const keyEncoded = resolveWebAppSigningPublicKey(options.signingPublicKey);
	const keyBytes = decodeBase64Strict(keyEncoded);
	if (!keyBytes || keyBytes.byteLength !== 32) {
		throw new Error("Invalid app signing public key");
	}
	const sigBytes = decodeBase64Strict(grant.signature.slice("ed25519:".length));
	if (!sigBytes || sigBytes.byteLength !== 64) {
		throw new Error("Invalid artifact Ed25519 signature encoding");
	}

	let valid = false;
	try {
		const rawKey = new Uint8Array(keyBytes.byteLength);
		rawKey.set(keyBytes);
		const rawSig = new Uint8Array(sigBytes.byteLength);
		rawSig.set(sigBytes);
		const publicKey = await subtle.importKey(
			"raw",
			rawKey,
			{ name: "Ed25519" },
			false,
			["verify"],
		);
		valid = await subtle.verify(
			{ name: "Ed25519" },
			publicKey,
			rawSig,
			digestBytes,
		);
	} catch (err) {
		throw new Error(
			`Paid artifact signature verification unavailable: ${err instanceof Error ? err.message : String(err)}`,
		);
	}
	if (!valid) {
		throw new Error("Paid artifact Ed25519 signature verification failed");
	}

	const html = extractVerifiedAtlasEntry(normalizedBytes, grant.manifest);
	return validateStandaloneHtmlArtifact(html);
}
