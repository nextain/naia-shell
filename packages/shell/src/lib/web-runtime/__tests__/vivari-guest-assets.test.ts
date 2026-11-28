import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
	loadGuestAssetManifest,
	loadVerifiedGuestAssets,
	type GuestAssetFetch,
} from "../vivari-guest-assets";

const sha = (bytes: Uint8Array) =>
	createHash("sha256").update(bytes).digest("hex");

const GUEST = new TextEncoder().encode("guest");
const HARNESS = new TextEncoder().encode("harness");
const WASM = new Uint8Array([0, 97, 115, 109]);
const INDEX = new TextEncoder().encode("export const Vivari = {};");

function manifestFor(overrides: Record<string, Partial<{ sha256: string; bytes: number }>> = {}) {
	const entries = [
		["guest", "guest.mjs", GUEST],
		["harness-js", "codex_wasm_harness.js", HARNESS],
		["harness-wasm", "codex_wasm_harness_bg.wasm", WASM],
		["vivari-index", "vivari/index.js", INDEX],
	] as const;
	return {
		version: 1,
		base: "/app/",
		files: entries.map(([role, path, bytes]) => ({
			role,
			path,
			url: `/app/codex-guest/${path}`,
			bytes: bytes.length,
			sha256: sha(bytes),
			...overrides[path],
		})),
	};
}

function fakeFetch(
	manifest: unknown,
	bodies: Record<string, Uint8Array>,
): GuestAssetFetch {
	return async (url) => {
		if (url.endsWith("manifest.json")) {
			if (manifest === null) return { ok: false, status: 404 } as Response;
			return new Response(JSON.stringify(manifest));
		}
		const body = bodies[url];
		if (!body) return { ok: false, status: 404 } as Response;
		return new Response(body as BodyInit);
	};
}

const BODIES: Record<string, Uint8Array> = {
	"/app/codex-guest/guest.mjs": GUEST,
	"/app/codex-guest/codex_wasm_harness.js": HARNESS,
	"/app/codex-guest/codex_wasm_harness_bg.wasm": WASM,
	"/app/codex-guest/vivari/index.js": INDEX,
};

describe("vivari guest assets", () => {
	it("loads the manifest from the base path and verifies fingerprints", async () => {
		const requested: string[] = [];
		const fetchAsset: GuestAssetFetch = async (url) => {
			requested.push(url);
			return fakeFetch(manifestFor(), BODIES)(url);
		};
		const assets = await loadVerifiedGuestAssets({ fetchAsset, base: "/app/" });
		expect(requested[0]).toBe("/app/codex-guest/manifest.json");
		expect(assets.manifest.files).toHaveLength(4);
		expect(assets.guest.length).toBe(GUEST.length);
		expect(assets.harnessWasm.length).toBe(WASM.length);
		expect(assets.vivariIndexUrl).toBe("/app/codex-guest/vivari/index.js");
	});

	it("reports missing assets when the manifest is absent", async () => {
		await expect(
			loadVerifiedGuestAssets({ fetchAsset: fakeFetch(null, {}), base: "/app/" }),
		).rejects.toThrow(/vivari_codex_assets_missing/);
	});

	it("reports missing assets for a malformed manifest", async () => {
		await expect(
			loadGuestAssetManifest({ fetchAsset: fakeFetch({ version: 2 }, {}), base: "/app/" }),
		).rejects.toThrow(/vivari_codex_assets_missing/);
	});

	it("reports missing assets when a role is absent from the manifest", async () => {
		const manifest = manifestFor();
		manifest.files = manifest.files.filter((file) => file.role !== "guest");
		await expect(
			loadVerifiedGuestAssets({ fetchAsset: fakeFetch(manifest, BODIES), base: "/app/" }),
		).rejects.toThrow(/vivari_codex_assets_missing/);
	});

	it("rejects a size mismatch", async () => {
		const manifest = manifestFor({ "guest.mjs": { bytes: 99 } });
		await expect(
			loadVerifiedGuestAssets({ fetchAsset: fakeFetch(manifest, BODIES), base: "/app/" }),
		).rejects.toThrow(/vivari_codex_assets_missing/);
	});

	it("rejects a fingerprint mismatch", async () => {
		const bodies = { ...BODIES, "/app/codex-guest/codex_wasm_harness_bg.wasm": new Uint8Array([1, 2, 3, 4]) };
		await expect(
			loadVerifiedGuestAssets({ fetchAsset: fakeFetch(manifestFor(), bodies), base: "/app/" }),
		).rejects.toThrow(/vivari_codex_assets_missing/);
	});

	it("rejects a missing asset body", async () => {
		const { "/app/codex-guest/vivari/index.js": _removed, ...bodies } = BODIES;
		await expect(
			loadVerifiedGuestAssets({ fetchAsset: fakeFetch(manifestFor(), bodies), base: "/app/" }),
		).rejects.toThrow(/vivari_codex_assets_missing/);
	});
});
