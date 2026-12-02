import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const JINA_CLIPS_DIR = resolve(
	__dirname,
	"../../../../public/nva/jina/clips",
);

const EXPECTED_WEBM_SHA256: Record<string, string> = {
	"greeting.webm":
		"a434061e1aba6fac186a61013755a36b321d2062ec9658bb0f37c2b2f329ac7c",
	"guidance.webm":
		"fb0fd96acddd64732c9b77e5bdecdcbf4e3b641340b6ee4c690d694bd67a0adc",
	"idea.webm":
		"e992a813a743a9b74f8a7fca2d1d62d39cb67c4f6a3a0dd5c08ff11afa7db118",
};

describe("Jina realistic NVA clips integrity (2026-12-01 hair-fix)", () => {
	for (const [filename, expectedSha256] of Object.entries(
		EXPECTED_WEBM_SHA256,
	)) {
		const clipBase = filename.replace(/\.webm$/, "");
		it(`${filename} matches 2026-12-01 hair-fix SHA-256 and has valid ${clipBase}.stacked.mp4`, () => {
			const webmPath = resolve(JINA_CLIPS_DIR, filename);
			expect(existsSync(webmPath), `Missing ${webmPath}`).toBe(true);
			const webmBytes = readFileSync(webmPath);
			const actualSha256 = createHash("sha256")
				.update(webmBytes)
				.digest("hex");
			expect(actualSha256).toBe(expectedSha256);

			const mp4Path = resolve(JINA_CLIPS_DIR, `${clipBase}.stacked.mp4`);
			expect(existsSync(mp4Path), `Missing ${mp4Path}`).toBe(true);
			const mp4Bytes = readFileSync(mp4Path);
			expect(mp4Bytes.byteLength).toBeGreaterThan(1024);
			expect(mp4Bytes.subarray(4, 8).toString("ascii")).toBe("ftyp");
		});
	}
});
