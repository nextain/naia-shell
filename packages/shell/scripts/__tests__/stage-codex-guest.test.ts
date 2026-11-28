import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
	rewriteVivariAssetUrls,
	stageCodexGuest,
} from "../stage-codex-guest.mjs";

const sha = (bytes: Buffer | string) =>
	createHash("sha256").update(bytes).digest("hex");

let root: string;
let inputs: {
	guestJs: string;
	harnessJs: string;
	harnessWasm: string;
	vivariDist: string;
};

beforeEach(() => {
	root = fs.mkdtempSync(path.join(os.tmpdir(), "stage-codex-guest-"));
	const distAssets = path.join(root, "dist/assets");
	fs.mkdirSync(distAssets, { recursive: true });
	fs.writeFileSync(
		path.join(root, "dist/index.js"),
		'new URL(\n"/assets/kernel-worker-AAA.js",\n"" + import.meta.url)',
	);
	fs.writeFileSync(
		path.join(distAssets, "kernel-worker-AAA.js"),
		'a("/assets/fs-worker-BBB.js");b("/assets/process-worker-CCC.js")',
	);
	fs.writeFileSync(path.join(distAssets, "fs-worker-BBB.js"), "fs");
	fs.writeFileSync(path.join(distAssets, "process-worker-CCC.js"), "proc");
	fs.writeFileSync(path.join(distAssets, "sw.js"), "sw");
	fs.writeFileSync(path.join(root, "guest.mjs"), "guest");
	fs.writeFileSync(path.join(root, "h.js"), "harness");
	fs.writeFileSync(path.join(root, "h.wasm"), Buffer.from([0, 97, 115, 109]));
	inputs = {
		guestJs: path.join(root, "guest.mjs"),
		harnessJs: path.join(root, "h.js"),
		harnessWasm: path.join(root, "h.wasm"),
		vivariDist: path.join(root, "dist"),
	};
});

afterEach(() => {
	fs.rmSync(root, { recursive: true, force: true });
});

describe("stage-codex-guest", () => {
	it("rewrites root-absolute Vivari worker URLs under the product base", () => {
		const out = rewriteVivariAssetUrls('x("/assets/a.js");y("/other/b.js")', "/app/");
		expect(out).toBe('x("/app/codex-guest/vivari/assets/a.js");y("/other/b.js")');
		expect(out).not.toContain('"/assets/');
	});

	it("stages the guest files and writes a fingerprint manifest", () => {
		const outDir = path.join(root, "out");
		const manifest = stageCodexGuest({ ...inputs, outDir, base: "/app/" });
		const byPath = new Map(manifest.files.map((file) => [file.path, file]));
		expect(byPath.get("guest.mjs")).toMatchObject({
			role: "guest",
			bytes: 5,
			sha256: sha("guest"),
			url: "/app/codex-guest/guest.mjs",
		});
		expect(byPath.get("codex_wasm_harness_bg.wasm")?.role).toBe("harness-wasm");
		expect(byPath.get("codex_wasm_harness.js")?.role).toBe("harness-js");
		const index = byPath.get("vivari/index.js");
		expect(index?.role).toBe("vivari-index");
		expect(index?.sourceSha256).toBe(
			sha('new URL(\n"/assets/kernel-worker-AAA.js",\n"" + import.meta.url)'),
		);
		expect(byPath.has("vivari/assets/kernel-worker-AAA.js")).toBe(true);
		expect(byPath.has("vivari/assets/sw.js")).toBe(false);
		const stagedKernel = fs.readFileSync(
			path.join(outDir, "vivari/assets/kernel-worker-AAA.js"),
			"utf8",
		);
		expect(stagedKernel).toContain('"/app/codex-guest/vivari/assets/fs-worker-BBB.js"');
		expect(stagedKernel).not.toContain('"/assets/');
		const written = JSON.parse(
			fs.readFileSync(path.join(outDir, "manifest.json"), "utf8"),
		);
		expect(written.version).toBe(1);
		expect(written.base).toBe("/app/");
		for (const file of written.files) {
			const bytes = fs.readFileSync(path.join(outDir, file.path));
			expect(bytes.length).toBe(file.bytes);
			expect(sha(bytes)).toBe(file.sha256);
		}
	});

	it("fails with vivari_codex_assets_missing when an input is absent", () => {
		fs.rmSync(inputs.harnessWasm);
		expect(() =>
			stageCodexGuest({ ...inputs, outDir: path.join(root, "out"), base: "/app/" }),
		).toThrow(/vivari_codex_assets_missing/);
		expect(fs.existsSync(path.join(root, "out/manifest.json"))).toBe(false);
	});

	it("refuses a Vivari dist without the kernel worker", () => {
		fs.rmSync(path.join(root, "dist/assets/kernel-worker-AAA.js"));
		expect(() =>
			stageCodexGuest({ ...inputs, outDir: path.join(root, "out"), base: "/app/" }),
		).toThrow(/vivari_codex_assets_missing/);
	});
});
