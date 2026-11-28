import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const GUEST_JS_ENV = "NAIA_CODEX_GUEST_JS";
export const HARNESS_JS_ENV = "NAIA_CODEX_HARNESS_JS";
export const HARNESS_WASM_ENV = "NAIA_CODEX_HARNESS_WASM";
export const VIVARI_DIST_ENV = "NAIA_VIVARI_DIST";

const MISSING = "vivari_codex_assets_missing";
const STAGE_DIR = "codex-guest";
const EXCLUDED_WORKER = /^(sw|debugger-.*)\.js$/;

const shellDir = path.resolve(
	path.dirname(fileURLToPath(import.meta.url)),
	"..",
);
export const DEFAULT_STAGE_OUT_DIR = path.join(shellDir, "public", STAGE_DIR);

function sha256(bytes) {
	return createHash("sha256").update(bytes).digest("hex");
}

function normalizeBase(base) {
	const withLead = base.startsWith("/") ? base : `/${base}`;
	return withLead.endsWith("/") ? withLead : `${withLead}/`;
}

export function rewriteVivariAssetUrls(source, base) {
	return source.replaceAll(
		'"/assets/',
		`"${normalizeBase(base)}${STAGE_DIR}/vivari/assets/`,
	);
}

function requireFile(file) {
	if (!file || !fs.existsSync(file) || !fs.statSync(file).isFile()) {
		throw new Error(`${MISSING}: ${file ?? "(unset)"}`);
	}
	return file;
}

export function stageCodexGuest({
	guestJs,
	harnessJs,
	harnessWasm,
	vivariDist,
	outDir,
	base,
}) {
	const normalizedBase = normalizeBase(base);
	requireFile(guestJs);
	requireFile(harnessJs);
	requireFile(harnessWasm);
	const indexSource = requireFile(path.join(vivariDist ?? "", "index.js"));
	const assetsDir = path.join(vivariDist, "assets");
	if (!fs.existsSync(assetsDir)) throw new Error(`${MISSING}: ${assetsDir}`);
	const workerNames = fs
		.readdirSync(assetsDir)
		.filter((name) => name.endsWith(".js") && !EXCLUDED_WORKER.test(name))
		.sort();
	if (!workerNames.some((name) => name.startsWith("kernel-worker-"))) {
		throw new Error(`${MISSING}: kernel-worker`);
	}

	const entries = [
		{ role: "guest", path: "guest.mjs", bytes: fs.readFileSync(guestJs) },
		{
			role: "harness-js",
			path: "codex_wasm_harness.js",
			bytes: fs.readFileSync(harnessJs),
		},
		{
			role: "harness-wasm",
			path: "codex_wasm_harness_bg.wasm",
			bytes: fs.readFileSync(harnessWasm),
		},
	];
	const indexBytes = fs.readFileSync(indexSource);
	entries.push({
		role: "vivari-index",
		path: "vivari/index.js",
		bytes: Buffer.from(
			rewriteVivariAssetUrls(indexBytes.toString("utf8"), normalizedBase),
		),
		sourceSha256: sha256(indexBytes),
	});
	for (const name of workerNames) {
		const original = fs.readFileSync(path.join(assetsDir, name));
		entries.push({
			role: "vivari-worker",
			path: `vivari/assets/${name}`,
			bytes: Buffer.from(
				rewriteVivariAssetUrls(original.toString("utf8"), normalizedBase),
			),
			sourceSha256: sha256(original),
		});
	}

	fs.rmSync(outDir, { recursive: true, force: true });
	const files = [];
	for (const entry of entries) {
		const target = path.join(outDir, entry.path);
		fs.mkdirSync(path.dirname(target), { recursive: true });
		fs.writeFileSync(target, entry.bytes);
		const record = {
			role: entry.role,
			path: entry.path,
			url: `${normalizedBase}${STAGE_DIR}/${entry.path}`,
			bytes: entry.bytes.length,
			sha256: sha256(entry.bytes),
		};
		if (entry.sourceSha256) record.sourceSha256 = entry.sourceSha256;
		files.push(record);
	}
	const manifest = { version: 1, base: normalizedBase, files };
	fs.writeFileSync(
		path.join(outDir, "manifest.json"),
		`${JSON.stringify(manifest, null, 2)}\n`,
	);
	return manifest;
}

export function stageCodexGuestFromEnv(env = process.env, outDir = DEFAULT_STAGE_OUT_DIR) {
	const guestJs = env[GUEST_JS_ENV];
	const harnessJs = env[HARNESS_JS_ENV];
	const harnessWasm = env[HARNESS_WASM_ENV];
	const vivariDist = env[VIVARI_DIST_ENV];
	if (!guestJs && !harnessJs && !harnessWasm && !vivariDist) return null;
	return stageCodexGuest({
		guestJs,
		harnessJs,
		harnessWasm,
		vivariDist,
		outDir,
		base: env.NAIA_WEB_BASE ?? "/app/",
	});
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
	try {
		const manifest = stageCodexGuestFromEnv();
		if (!manifest) {
			console.log("stage-codex-guest: no inputs set, skipped");
		} else {
			console.log(`stage-codex-guest: staged ${manifest.files.length} files`);
		}
	} catch (error) {
		console.error(error instanceof Error ? error.message : String(error));
		process.exit(1);
	}
}
