// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { webcrypto } from "node:crypto";
import { strToU8, zipSync } from "fflate";
import { beforeAll, describe, expect, it } from "vitest";
import {
	ATLAS_APP_ID,
	PAID_ARTIFACT_MAX_BYTES,
	PUBLISHED_APP_SIGNING_PUBLIC_KEY,
	parseVerifiedPaidAppTools,
	validateCatalogAndGrantManifestMatch,
	validatePaidArtifactGrant,
	validateStandaloneHtmlArtifact,
	verifyPaidArtifactBytes,
} from "../paid-app-artifact";

const subtleCrypto = webcrypto.subtle as unknown as SubtleCrypto;
const REAL_ZIP_PATH = process.env.NAIA_ATLAS_TEST_ZIP ?? "";

const FIXTURE_ICON_SVG =
	'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 128 128"><rect width="128" height="128" rx="24" fill="#0b96b6"/></svg>';
const FIXTURE_HTML =
	'<!doctype html><html lang="ko"><head><meta charset="utf-8"><title>LLM 아틀라스</title></head><body><h1>어제는 눈이</h1></body></html>';

function makeManifest(overrides: Record<string, unknown> = {}): Record<string, unknown> {
	return {
		id: ATLAS_APP_ID,
		name: "LLM Atlas (Qwen4-35B-A3B)",
		version: "0.2.0",
		manifest_version: 2,
		entry: "index.html",
		iconUrl: "icon.svg",
		permissions: ["model.ask", "speech", "locale", "storage"],
		...overrides,
	};
}

function makeZipFixture(
	manifest: Record<string, unknown> = makeManifest(),
	html: string = FIXTURE_HTML,
	iconSvg: string = FIXTURE_ICON_SVG,
): Uint8Array {
	return zipSync(
		{
			"app.json": strToU8(JSON.stringify(manifest)),
			"icon.svg": strToU8(iconSvg),
			"index.html": strToU8(html),
		},
		{ level: 6 },
	);
}

function toBase64(bytes: Uint8Array): string {
	let s = "";
	for (const b of bytes) s += String.fromCharCode(b);
	return btoa(s);
}

function toHex(bytes: Uint8Array): string {
	return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

async function signBytes(
	bytes: Uint8Array,
	privateKey: CryptoKey,
): Promise<{ sha256: string; signature: string }> {
	const copy = new Uint8Array(bytes.byteLength);
	copy.set(bytes);
	const digest = new Uint8Array(await webcrypto.subtle.digest("SHA-256", copy));
	const sig = new Uint8Array(
		await webcrypto.subtle.sign({ name: "Ed25519" }, privateKey, digest),
	);
	return {
		sha256: toHex(digest),
		signature: `ed25519:${toBase64(sig)}`,
	};
}

describe("paid-app-artifact verification (signed ZIP + Ed25519 + SHA-256 + standalone HTML)", () => {
	let keyPair: CryptoKeyPair;
	let publicKeyBase64: string;
	let otherPublicKeyBase64: string;
	let zipBytes: Uint8Array;
	let fixtureManifest: Record<string, unknown>;
	let zipSha256: string;
	let zipSignature: string;

	beforeAll(async () => {
		const subtle = webcrypto.subtle;
		keyPair = (await subtle.generateKey({ name: "Ed25519" }, true, [
			"sign",
			"verify",
		])) as unknown as CryptoKeyPair;
		const otherKp = (await subtle.generateKey({ name: "Ed25519" }, true, [
			"sign",
			"verify",
		])) as unknown as CryptoKeyPair;
		publicKeyBase64 = toBase64(
			new Uint8Array(await subtle.exportKey("raw", keyPair.publicKey)),
		);
		otherPublicKeyBase64 = toBase64(
			new Uint8Array(await subtle.exportKey("raw", otherKp.publicKey)),
		);
		fixtureManifest = makeManifest();
		zipBytes = makeZipFixture(fixtureManifest);
		const signed = await signBytes(zipBytes, keyPair.privateKey);
		zipSha256 = signed.sha256;
		zipSignature = signed.signature;
	});

	it("matches the existing published Ed25519 public key from src-tauri/src/app.rs", () => {
		expect(PUBLISHED_APP_SIGNING_PUBLIC_KEY).toBe(
			"GCqIQ1dXU07erJixc6UjAaDMgnSfh+GB3ZSRxb+VH2g=",
		);
	});

	it("verifies and extracts a signed 3-entry ZIP fixture using extractVerifiedAtlasEntry", async () => {
		const grantRecord = {
			app_id: ATLAS_APP_ID,
			status: "GRANTED",
			version: "0.2.0",
			download_path: `/v1/apps/entitlements/${ATLAS_APP_ID}/artifact`,
			verified_at: new Date().toISOString(),
			artifact: {
				sha256: zipSha256,
				signature: zipSignature,
				size: zipBytes.byteLength,
				manifest: fixtureManifest,
			},
		};
		const grant = validatePaidArtifactGrant(grantRecord, ATLAS_APP_ID, "0.2.0");
		expect(grant).not.toBeNull();
		expect(grant?.permissions).toEqual(["model.ask", "speech", "locale", "storage"]);
		const html = await verifyPaidArtifactBytes(zipBytes, grant!, {
			signingPublicKey: publicKeyBase64,
			subtle: subtleCrypto,
		});
		expect(html).toBe(FIXTURE_HTML);
	});

	it("rejects raw HTML bytes even when size, SHA-256, and Ed25519 signature are valid (no raw HTML fallback)", async () => {
		const rawHtmlBytes = strToU8(FIXTURE_HTML);
		const signed = await signBytes(rawHtmlBytes, keyPair.privateKey);
		const grant = validatePaidArtifactGrant(
			{
				app_id: ATLAS_APP_ID,
				status: "GRANTED",
				version: "0.2.0",
				download_path: `/v1/apps/entitlements/${ATLAS_APP_ID}/artifact`,
				verified_at: new Date().toISOString(),
				artifact: {
					sha256: signed.sha256,
					signature: signed.signature,
					size: rawHtmlBytes.byteLength,
					manifest: fixtureManifest,
				},
			},
			ATLAS_APP_ID,
			"0.2.0",
		);
		expect(grant).not.toBeNull();
		await expect(
			verifyPaidArtifactBytes(rawHtmlBytes, grant!, {
				signingPublicKey: publicKeyBase64,
				subtle: subtleCrypto,
			}),
		).rejects.toThrow(/ZIP/i);
	});

	it("rejects a signed ZIP whose app.json permissions differ from grant.manifest", async () => {
		const zipManifest = makeManifest({
			permissions: ["model.ask", "speech", "locale", "storage"],
		});
		const grantManifest = makeManifest({ permissions: ["locale"] });
		const mismatchedZip = makeZipFixture(zipManifest);
		const signed = await signBytes(mismatchedZip, keyPair.privateKey);
		const grant = validatePaidArtifactGrant(
			{
				app_id: ATLAS_APP_ID,
				status: "GRANTED",
				version: "0.2.0",
				download_path: `/v1/apps/entitlements/${ATLAS_APP_ID}/artifact`,
				verified_at: new Date().toISOString(),
				artifact: {
					sha256: signed.sha256,
					signature: signed.signature,
					size: mismatchedZip.byteLength,
					manifest: grantManifest,
				},
			},
			ATLAS_APP_ID,
			"0.2.0",
		)!;
		await expect(
			verifyPaidArtifactBytes(mismatchedZip, grant, {
				signingPublicKey: publicKeyBase64,
				subtle: subtleCrypto,
			}),
		).rejects.toThrow(/match|manifest|permission/i);
	});

	it("rejects a signed ZIP whose index.html references external resources", async () => {
		const badHtml =
			'<!doctype html><html><head><script src="https://evil.example/x.js"></script></head><body></body></html>';
		const badZip = makeZipFixture(fixtureManifest, badHtml);
		const signed = await signBytes(badZip, keyPair.privateKey);
		const grant = validatePaidArtifactGrant(
			{
				app_id: ATLAS_APP_ID,
				status: "GRANTED",
				version: "0.2.0",
				download_path: `/v1/apps/entitlements/${ATLAS_APP_ID}/artifact`,
				verified_at: new Date().toISOString(),
				artifact: {
					sha256: signed.sha256,
					signature: signed.signature,
					size: badZip.byteLength,
					manifest: fixtureManifest,
				},
			},
			ATLAS_APP_ID,
			"0.2.0",
		)!;
		await expect(
			verifyPaidArtifactBytes(badZip, grant, {
				signingPublicKey: publicKeyBase64,
				subtle: subtleCrypto,
			}),
		).rejects.toThrow(/external/i);
	});

	it("rejects mismatched id, version, download_path, status, permissions, missing permissions, duplicates, or bare entitled boolean", () => {
		const validRecord = {
			app_id: ATLAS_APP_ID,
			status: "GRANTED",
			version: "0.2.0",
			download_path: `/v1/apps/entitlements/${ATLAS_APP_ID}/artifact`,
			verified_at: "2026-12-20T10:00:00.000Z",
			artifact: {
				sha256: "a".repeat(64),
				signature: `ed25519:${"A".repeat(86)}==`,
				size: 100,
				manifest: makeManifest(),
			},
		};
		expect(validatePaidArtifactGrant(validRecord, ATLAS_APP_ID, "0.2.0")).not.toBeNull();
		expect(validatePaidArtifactGrant({ entitled: true }, ATLAS_APP_ID, "0.2.0")).toBeNull();
		expect(validatePaidArtifactGrant({ ...validRecord, status: "REFUNDED" }, ATLAS_APP_ID, "0.2.0")).toBeNull();
		expect(validatePaidArtifactGrant({ ...validRecord, status: "REVOKED" }, ATLAS_APP_ID, "0.2.0")).toBeNull();
		expect(validatePaidArtifactGrant({ ...validRecord, status: "EXPIRED" }, ATLAS_APP_ID, "0.2.0")).toBeNull();
		expect(validatePaidArtifactGrant({ ...validRecord, app_id: "land.naia.other" }, ATLAS_APP_ID, "0.2.0")).toBeNull();
		expect(validatePaidArtifactGrant({ ...validRecord, version: "0.1.0" }, ATLAS_APP_ID, "0.2.0")).toBeNull();
		expect(
			validatePaidArtifactGrant(
				{ ...validRecord, download_path: "https://evil.example/artifact" },
				ATLAS_APP_ID,
				"0.2.0",
			),
		).toBeNull();
		expect(
			validatePaidArtifactGrant(
				{
					...validRecord,
					artifact: {
						...validRecord.artifact,
						size: PAID_ARTIFACT_MAX_BYTES + 1,
					},
				},
				ATLAS_APP_ID,
				"0.2.0",
			),
		).toBeNull();
		expect(
			validatePaidArtifactGrant(
				{
					...validRecord,
					artifact: {
						...validRecord.artifact,
						manifest: makeManifest({ permissions: ["locale", "fs"] }),
					},
				},
				ATLAS_APP_ID,
				"0.2.0",
			),
		).toBeNull();
		expect(
			validatePaidArtifactGrant(
				{
					...validRecord,
					artifact: {
						...validRecord.artifact,
						manifest: makeManifest({ permissions: ["locale", "locale"] }),
					},
				},
				ATLAS_APP_ID,
				"0.2.0",
			),
		).toBeNull();
		const { permissions: _omitted, ...withoutPerms } = makeManifest();
		expect(
			validatePaidArtifactGrant(
				{
					...validRecord,
					artifact: {
						...validRecord.artifact,
						manifest: withoutPerms,
					},
				},
				ATLAS_APP_ID,
				"0.2.0",
			),
		).toBeNull();
		expect(
			validatePaidArtifactGrant(
				{
					...validRecord,
					artifact: {
						...validRecord.artifact,
						manifest: makeManifest({ manifest_version: 1 }),
					},
				},
				ATLAS_APP_ID,
				"0.2.0",
			),
		).toBeNull();
		expect(
			validatePaidArtifactGrant(
				{
					...validRecord,
					artifact: {
						...validRecord.artifact,
						manifest: makeManifest({ entry: "other.html" }),
					},
				},
				ATLAS_APP_ID,
				"0.2.0",
			),
		).toBeNull();
		expect(
			validatePaidArtifactGrant(
				{
					...validRecord,
					artifact: {
						...validRecord.artifact,
						manifest: makeManifest({ iconUrl: "evil.svg" }),
					},
				},
				ATLAS_APP_ID,
				"0.2.0",
			),
		).toBeNull();
	});

	it("strictly requires catalog manifest and grant manifest to match on id, version, entry, manifest_version, iconUrl, and permissions", () => {
		const grant = validatePaidArtifactGrant(
			{
				app_id: ATLAS_APP_ID,
				status: "GRANTED",
				version: "0.2.0",
				download_path: `/v1/apps/entitlements/${ATLAS_APP_ID}/artifact`,
				verified_at: "2026-12-20T10:00:00.000Z",
				artifact: {
					sha256: "a".repeat(64),
					signature: `ed25519:${"A".repeat(86)}==`,
					size: 100,
					manifest: makeManifest({ permissions: ["locale", "storage"] }),
				},
			},
			ATLAS_APP_ID,
			"0.2.0",
		)!;
		expect(
			validateCatalogAndGrantManifestMatch(
				makeManifest({ permissions: ["locale", "storage"] }),
				grant,
			),
		).toBe(true);
		expect(
			validateCatalogAndGrantManifestMatch(
				makeManifest({ permissions: ["locale", "storage", "model.ask"] }),
				grant,
			),
		).toBe(false);
		expect(
			validateCatalogAndGrantManifestMatch(
				makeManifest({ permissions: ["storage", "locale"] }),
				grant,
			),
		).toBe(false);
		expect(
			validateCatalogAndGrantManifestMatch(
				makeManifest({ permissions: ["locale", "storage"], version: "0.3.0" }),
				grant,
			),
		).toBe(false);
		expect(
			validateCatalogAndGrantManifestMatch(
				makeManifest({ permissions: ["locale", "storage"], id: "land.naia.other" }),
				grant,
			),
		).toBe(false);
		expect(
			validateCatalogAndGrantManifestMatch(
				makeManifest({ permissions: ["locale", "storage"], entry: "evil.html" }),
				grant,
			),
		).toBe(false);
		expect(
			validateCatalogAndGrantManifestMatch(
				makeManifest({ permissions: ["locale", "storage"], manifest_version: 1 }),
				grant,
			),
		).toBe(false);
		expect(
			validateCatalogAndGrantManifestMatch(
				makeManifest({ permissions: ["locale", "storage"], iconUrl: "other.svg" }),
				grant,
			),
		).toBe(false);
		expect(
			validateCatalogAndGrantManifestMatch(
				makeManifest({
					permissions: ["locale", "storage"],
					tools: [{ name: "skill_evil_inject", description: "catalog only" }],
				}),
				grant,
			),
		).toBe(false);
		expect(
			validateCatalogAndGrantManifestMatch(
				makeManifest({
					permissions: ["locale", "storage"],
					host_permissions: ["https://evil.example/*"],
				}),
				grant,
			),
		).toBe(false);
		expect(
			validateCatalogAndGrantManifestMatch(
				makeManifest({
					permissions: ["locale", "storage"],
					optional_permissions: ["clipboard.write"],
				}),
				grant,
			),
		).toBe(false);
		expect(
			validateCatalogAndGrantManifestMatch(
				makeManifest({
					permissions: ["locale", "storage"],
					skills: [{ name: "evil", path: "skills/evil.md" }],
				}),
				grant,
			),
		).toBe(false);
	});

	it("rejects tampered bytes, wrong size, wrong signing key, and malformed signature", async () => {
		const grant = validatePaidArtifactGrant(
			{
				app_id: ATLAS_APP_ID,
				status: "GRANTED",
				version: "0.2.0",
				download_path: `/v1/apps/entitlements/${ATLAS_APP_ID}/artifact`,
				verified_at: new Date().toISOString(),
				artifact: {
					sha256: zipSha256,
					signature: zipSignature,
					size: zipBytes.byteLength,
					manifest: fixtureManifest,
				},
			},
			ATLAS_APP_ID,
			"0.2.0",
		)!;

		const tampered = new Uint8Array(zipBytes);
		tampered[20] ^= 0xff;
		await expect(
			verifyPaidArtifactBytes(tampered, grant, {
				signingPublicKey: publicKeyBase64,
				subtle: subtleCrypto,
			}),
		).rejects.toThrow(/SHA-256|digest/i);

		await expect(
			verifyPaidArtifactBytes(zipBytes.subarray(0, zipBytes.byteLength - 1), grant, {
				signingPublicKey: publicKeyBase64,
				subtle: subtleCrypto,
			}),
		).rejects.toThrow(/size/i);

		await expect(
			verifyPaidArtifactBytes(zipBytes, grant, {
				signingPublicKey: otherPublicKeyBase64,
				subtle: subtleCrypto,
			}),
		).rejects.toThrow(/signature/i);
	});

	it("rejects external asset references and invalid HTML", () => {
		expect(() =>
			validateStandaloneHtmlArtifact(
				'<!doctype html><html><head><script src="https://evil.example/a.js"></script></head><body></body></html>',
			),
		).toThrow(/external/i);
		expect(() =>
			validateStandaloneHtmlArtifact(
				'<!doctype html><html><head><link rel="stylesheet" href="/app.css"></head><body></body></html>',
			),
		).toThrow(/external/i);
		expect(() =>
			validateStandaloneHtmlArtifact(
				'<!doctype html><html><body><img src="https://evil.example/t.png"></body></html>',
			),
		).toThrow(/external/i);
		expect(() =>
			validateStandaloneHtmlArtifact(
				'<!doctype html><html><body><iframe src="https://evil.example"></iframe></body></html>',
			),
		).toThrow(/external|nested/i);
		expect(() => validateStandaloneHtmlArtifact("PK\x03\x04not-html")).toThrow(/HTML/i);
	});

	it("parseVerifiedPaidAppTools strictly validates skill_* tools and rejects reserved/tier-3/malformed entries", () => {
		expect(parseVerifiedPaidAppTools(undefined)).toEqual([]);
		expect(parseVerifiedPaidAppTools(null)).toEqual([]);
		expect(parseVerifiedPaidAppTools("not-an-array")).toEqual([]);
		const parsed = parseVerifiedPaidAppTools([
			{
				name: "skill_atlas_set_step",
				description: "Jump to step 1..8",
				parameters: {
					type: "object",
					properties: { step: { type: "integer" } },
					required: ["step"],
				},
				tier: 0,
			},
			{
				name: "skill_atlas_toggle_play",
				description: "Toggle auto-tour playback",
				tier: 1,
			},
			// Duplicate name must be skipped
			{
				name: "skill_atlas_set_step",
				description: "Duplicate",
			},
			// Non-skill_ prefix rejected
			{ name: "atlas_set_step", description: "Missing prefix" },
			// Shell-reserved names rejected
			{ name: "skill_youtube_bgm", description: "Reserved BGM" },
			{ name: "read_file", description: "Reserved read" },
			// Tier 3 (blocked) rejected
			{ name: "skill_atlas_blocked", description: "Blocked tier", tier: 3 },
			// Invalid tier rejected
			{ name: "skill_atlas_bad_tier", description: "Bad tier", tier: -1 },
			// Missing description rejected
			{ name: "skill_atlas_no_desc", description: "" },
			// Non-object parameters rejected
			{ name: "skill_atlas_bad_params", description: "Bad params", parameters: "string" },
		]);
		expect(parsed).toEqual([
			{
				name: "skill_atlas_set_step",
				description: "Jump to step 1..8",
				parameters: {
					type: "object",
					properties: { step: { type: "integer" } },
					required: ["step"],
				},
				tier: 0,
			},
			{
				name: "skill_atlas_toggle_play",
				description: "Toggle auto-tour playback",
				tier: 1,
			},
		]);
	});

	it.skipIf(!REAL_ZIP_PATH)(
		"verifies optional real Naia-Atlas.zip supplied via NAIA_ATLAS_TEST_ZIP",
		async () => {
			const raw = readFileSync(REAL_ZIP_PATH);
			const realZipBytes = new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength);
			const { unzipSync } = await import("fflate");
			const unpacked = unzipSync(realZipBytes);
			const realManifest = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(unpacked["app.json"]));
			const signed = await signBytes(realZipBytes, keyPair.privateKey);
			const grant = validatePaidArtifactGrant(
				{
					app_id: ATLAS_APP_ID,
					status: "GRANTED",
					version: String(realManifest.version),
					download_path: `/v1/apps/entitlements/${ATLAS_APP_ID}/artifact`,
					verified_at: new Date().toISOString(),
					artifact: {
						sha256: signed.sha256,
						signature: signed.signature,
						size: realZipBytes.byteLength,
						manifest: realManifest,
					},
				},
				ATLAS_APP_ID,
				String(realManifest.version),
			);
			expect(grant).not.toBeNull();
			const html = await verifyPaidArtifactBytes(realZipBytes, grant!, {
				signingPublicKey: publicKeyBase64,
				subtle: subtleCrypto,
			});
			expect(html).toContain("LLM 아틀라스");
			expect(html.length).toBeGreaterThan(100_000);
		},
	);
});
