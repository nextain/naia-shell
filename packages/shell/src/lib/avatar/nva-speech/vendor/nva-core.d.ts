// Types for the canonical nva-core.js (vendored bytes, see VENDOR.json).
export function derive(manifest: unknown): {
	talking?: { clip: string; ditto_region?: number[] };
};
export function validateManifest(
	manifest: unknown,
	options?: { clipFiles?: string[] },
): { ok: boolean; errors: string[] };
