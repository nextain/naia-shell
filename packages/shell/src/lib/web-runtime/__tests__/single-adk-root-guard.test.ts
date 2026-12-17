import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const SRC_DIR = path.resolve(__dirname, "..", "..", "..");
/**
 * Single-ADK-root allow-list (§2.2): the only files that may grab the raw
 * OPFS root or pin the OPFS backend.
 * - `lib/web-runtime/web-fs.ts`: defines `getOpfsWebFs()` itself.
 * - `lib/tts/webgpu-voxcpm2.ts`: TTS voice-model cache (outside the ADK root).
 * - `apps/cloud-drive-sync/CloudDriveSyncApp.tsx`: explicit per-file fallback.
 */
const ALLOWED_FILES = new Set([
	"lib/web-runtime/web-fs.ts",
	"lib/tts/webgpu-voxcpm2.ts",
	"apps/cloud-drive-sync/CloudDriveSyncApp.tsx",
]);

function collectSources(dir: string, out: string[] = []): string[] {
	for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
		const full = path.join(dir, entry.name);
		if (entry.isDirectory()) {
			if (entry.name === "__tests__" || entry.name === "node_modules") continue;
			collectSources(full, out);
			continue;
		}
		if (/\.(ts|tsx)$/.test(entry.name)) out.push(full);
	}
	return out;
}

function usesDirectOpfsRoot(body: string): boolean {
	return body.includes("navigator.storage.getDirectory(");
}

function usesOpfsWebFs(body: string): boolean {
	return /(^|[^A-Za-z0-9_$])getOpfsWebFs\(/.test(body);
}

/**
 * Single-ADK-root static regression guard (§2.2): every direct OPFS root grab
 * or `getOpfsWebFs(` pin outside the allow-list above is a single-path
 * bypass that breaks bridge/MAS reads. Extend the allow-list only with an
 * explicit single-root justification.
 */
describe("single-adk-root static guard", () => {
	it("has zero direct OPFS root grabs outside the allow-list", () => {
		const offenders = collectSources(SRC_DIR)
			.map((full) => path.relative(SRC_DIR, full))
			.filter((rel) => !ALLOWED_FILES.has(rel))
			.filter((rel) => usesDirectOpfsRoot(fs.readFileSync(path.join(SRC_DIR, rel), "utf8")));
		expect(offenders).toEqual([]);
	});

	it("has zero getOpfsWebFs pins outside the allow-list", () => {
		const offenders = collectSources(SRC_DIR)
			.map((full) => path.relative(SRC_DIR, full))
			.filter((rel) => !ALLOWED_FILES.has(rel))
			.filter((rel) => usesOpfsWebFs(fs.readFileSync(path.join(SRC_DIR, rel), "utf8")));
		expect(offenders).toEqual([]);
	});
});
