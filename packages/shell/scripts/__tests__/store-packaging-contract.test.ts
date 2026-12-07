import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
	generateConf,
	mergeCspDirectives,
	mergeInstallerInstanceConf,
	resolveStoreTarget,
	shouldSkipVoxcpm2RuntimeForStore,
	stripUpdaterPluginForStore,
} from "../stage-runtime.mjs";

const SHELL = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const SRC_TAURI = resolve(SHELL, "src-tauri");

const readJson = (relPath: string) =>
	JSON.parse(readFileSync(resolve(SRC_TAURI, relPath), "utf8"));

function parseCspDirective(csp: string, directive: string): string[] {
	const found = csp
		.split(";")
		.map((part) => part.trim())
		.find((part) => part.startsWith(`${directive} `) || part === directive);
	if (!found) return [];
	return found.split(/\s+/).slice(1);
}

function hasNullValue(value: unknown): boolean {
	if (value === null) return true;
	if (Array.isArray(value)) return value.some(hasNullValue);
	if (value && typeof value === "object") {
		return Object.values(value as Record<string, unknown>).some(hasNullValue);
	}
	return false;
}

/** RFC 7386 JSON Merge Patch matching Tauri v2 `--config` merge semantics. */
function mergePatch(target: unknown, patch: unknown): unknown {
	if (patch === null || typeof patch !== "object" || Array.isArray(patch)) {
		return structuredClone(patch);
	}
	const result: Record<string, unknown> =
		target !== null && typeof target === "object" && !Array.isArray(target)
			? structuredClone(target as Record<string, unknown>)
			: {};
	for (const [key, value] of Object.entries(patch as Record<string, unknown>)) {
		if (value === null) {
			delete result[key];
		} else {
			result[key] = mergePatch(result[key], value);
		}
	}
	return result;
}

describe("Phase 2a H6 security hardening in tauri.conf.json", () => {
	it("removes overly broad $HOME/** from assetProtocol.scope.allow while preserving scoped paths", () => {
		const conf = readJson("tauri.conf.json");
		const allow: string[] =
			conf.app?.security?.assetProtocol?.scope?.allow ?? [];
		expect(allow).not.toContain("$HOME/**");
		for (const required of [
			"$RESOURCE/**",
			"$APPDATA/**",
			"$APPCONFIG/**",
			"$APPLOCALDATA/**",
			"$HOME/.naia/apps/**",
			"/tmp/naia-*/**",
		]) {
			expect(allow).toContain(required);
		}
	});

	it("removes bare http:/https:/ws:/wss: wildcards from CSP connect-src and allows explicit loopback origins", () => {
		const conf = readJson("tauri.conf.json");
		const csp: string = conf.app?.security?.csp ?? "";
		const connectTokens = parseCspDirective(csp, "connect-src");
		expect(connectTokens.length).toBeGreaterThan(0);
		for (const forbidden of ["http:", "https:", "ws:", "wss:"]) {
			expect(connectTokens).not.toContain(forbidden);
		}
		for (const requiredLoopback of [
			"http://127.0.0.1:*",
			"http://localhost:*",
			"http://[::1]:*",
		]) {
			expect(connectTokens).toContain(requiredLoopback);
		}
		// Existing explicit product origins remain allowed
		expect(connectTokens).toContain("https://www.naia.land");
		expect(connectTokens).toContain("https://api.naia.land");
	});
});

describe("3-store Tauri v2 overlays (MSIX, Steam, MAS)", () => {
	const storeFiles = [
		"tauri.conf.msix.json",
		"tauri.conf.steam.json",
		"tauri.conf.mas.json",
	] as const;

	it("provides valid JSON overlays with createUpdaterArtifacts=false and no null-deletion keys", () => {
		for (const file of storeFiles) {
			const fullPath = resolve(SRC_TAURI, file);
			expect(existsSync(fullPath)).toBe(true);
			const overlay = readJson(file);
			expect(overlay.bundle?.createUpdaterArtifacts).toBe(false);
			expect(hasNullValue(overlay)).toBe(false);
		}
	});

	it("configures MSIX overlay with valid Tauri Windows bundle targets and staged naia-bridge sidecar resources [R13-H1]", () => {
		const msix = readJson("tauri.conf.msix.json");
		expect(msix.bundle?.createUpdaterArtifacts).toBe(false);
		expect(msix.bundle?.targets).toEqual(["msi"]);
		expect(msix.bundle?.resources).toEqual({
			"naia-bridge/package.json": "naia-bridge/package.json",
			"naia-bridge/bin": "naia-bridge/bin",
			"naia-bridge/dist": "naia-bridge/dist",
			"naia-bridge/naia-mcp": "naia-bridge/naia-mcp",
			"naia-bridge/node_modules": "naia-bridge/node_modules",
		});

		const tauriSchema = JSON.parse(
			readFileSync(
				resolve(SHELL, "node_modules/@tauri-apps/cli/config.schema.json"),
				"utf8",
			),
		);
		const allowedBundleTargets = new Set<string>(
			(tauriSchema.definitions?.BundleType?.oneOf ?? []).flatMap(
				(entry: { enum?: string[] }) => entry.enum ?? [],
			),
		);
		expect(allowedBundleTargets.size).toBeGreaterThan(0);
		for (const target of msix.bundle?.targets ?? []) {
			expect(allowedBundleTargets.has(target)).toBe(true);
		}
	});

	it("configures Steam overlay with staged naia-bridge sidecar resources and disabled updater artifacts", () => {
		const steam = readJson("tauri.conf.steam.json");
		expect(steam.bundle?.createUpdaterArtifacts).toBe(false);
		expect(steam.bundle?.resources).toEqual({
			"naia-bridge/package.json": "naia-bridge/package.json",
			"naia-bridge/bin": "naia-bridge/bin",
			"naia-bridge/dist": "naia-bridge/dist",
			"naia-bridge/naia-mcp": "naia-bridge/naia-mcp",
			"naia-bridge/node_modules": "naia-bridge/node_modules",
		});
	});

	it("configures MAS overlay with entitlements.mas.plist and Info.plist", () => {
		const mas = readJson("tauri.conf.mas.json");
		expect(mas.bundle?.createUpdaterArtifacts).toBe(false);
		expect(mas.bundle?.macOS?.entitlements).toBe("entitlements.mas.plist");
		expect(mas.bundle?.macOS?.infoPlist).toBe("Info.plist");
	});
});

describe("MAS entitlements.mas.plist & Info.plist local networking [H6]", () => {
	it("defines App Sandbox, network.client, audio-input, user-selected files and excludes JIT", () => {
		const plistPath = resolve(SRC_TAURI, "entitlements.mas.plist");
		expect(existsSync(plistPath)).toBe(true);
		const content = readFileSync(plistPath, "utf8");
		expect(content).toMatch(
			/<key>com\.apple\.security\.app-sandbox<\/key>\s*<true\/>/,
		);
		expect(content).toMatch(
			/<key>com\.apple\.security\.network\.client<\/key>\s*<true\/>/,
		);
		expect(content).toMatch(
			/<key>com\.apple\.security\.device\.audio-input<\/key>\s*<true\/>/,
		);
		expect(content).toMatch(
			/<key>com\.apple\.security\.files\.user-selected\.read-write<\/key>\s*<true\/>/,
		);
		expect(content).toMatch(
			/<key>com\.apple\.security\.files\.bookmarks\.app-scope<\/key>\s*<true\/>/,
		);
		expect(content).not.toContain("com.apple.security.network.server");
		expect(content).not.toContain("com.apple.security.cs.allow-jit");
		expect(content).not.toContain(
			"com.apple.security.cs.allow-unsigned-executable-memory",
		);
	});

	it("enables NSAllowsLocalNetworking and NSSpeechRecognitionUsageDescription in Info.plist", () => {
		const infoPlist = readFileSync(resolve(SRC_TAURI, "Info.plist"), "utf8");
		expect(infoPlist).toContain("<key>NSAppTransportSecurity</key>");
		expect(infoPlist).toMatch(/<key>NSAllowsLocalNetworking<\/key>\s*<true\/>/);
		expect(infoPlist).toMatch(
			/<key>NSSpeechRecognitionUsageDescription<\/key>\s*<string>[^<]+<\/string>/,
		);
	});
});

describe("B-P2-1 MAS WebLLM CSP directive merge and deep installer instance merge [R8-H1, R12-H4]", () => {
	it("merges WebLLM CSP tokens per directive without clobbering base tauri.conf.json directives", () => {
		const baseConf = readJson("tauri.conf.json");
		const baseCsp: string = baseConf.app?.security?.csp ?? "";
		const matrix = readJson("platform-matrix.json");

		const masConf = generateConf(matrix, "darwin", {
			store: "mas",
			herdrPresent: true,
		});
		const masCsp: string = masConf.app?.security?.csp ?? "";
		expect(masCsp.length).toBeGreaterThan(0);

		const scriptTokens = parseCspDirective(masCsp, "script-src");
		expect(scriptTokens).toContain("'self'");
		expect(scriptTokens).toContain("'unsafe-inline'");
		expect(scriptTokens).toContain("'wasm-unsafe-eval'");

		const connectTokens = parseCspDirective(masCsp, "connect-src");
		for (const preserved of [
			"http://127.0.0.1:*",
			"https://www.naia.land",
			"wss://api.naia.land",
		]) {
			expect(connectTokens).toContain(preserved);
		}
		for (const added of [
			"https://raw.githubusercontent.com",
			"https://huggingface.co",
			"https://*.huggingface.co",
			"https://*.hf.co",
		]) {
			expect(connectTokens).toContain(added);
		}

		// Other directives from base tauri.conf.json must remain intact
		expect(parseCspDirective(masCsp, "default-src")).toEqual(
			parseCspDirective(baseCsp, "default-src"),
		);
		expect(parseCspDirective(masCsp, "frame-src")).toEqual(
			parseCspDirective(baseCsp, "frame-src"),
		);
		expect(parseCspDirective(masCsp, "media-src")).toEqual(
			parseCspDirective(baseCsp, "media-src"),
		);
	});

	it("deduplicates tokens in mergeCspDirectives and preserves app.security.csp across dev installerInstanceConf", () => {
		const merged = mergeCspDirectives(
			"default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; connect-src 'self'",
			{
				"script-src": ["'wasm-unsafe-eval'"],
				"connect-src": ["https://huggingface.co"],
			},
		);
		const scriptTokens = parseCspDirective(merged, "script-src");
		expect(scriptTokens.filter((t) => t === "'wasm-unsafe-eval'")).toHaveLength(
			1,
		);
		expect(parseCspDirective(merged, "connect-src")).toContain(
			"https://huggingface.co",
		);

		const confWithSecurity = {
			bundle: { createUpdaterArtifacts: false },
			app: {
				security: {
					csp: merged,
				},
			},
		};
		const devInstanceConf = {
			productName: "Naia-dev",
			app: {
				windows: [{ title: "Naia-dev" }],
			},
		};
		const combined = mergeInstallerInstanceConf(
			confWithSecurity,
			devInstanceConf,
		);
		expect(combined.productName).toBe("Naia-dev");
		expect(combined.app.windows).toEqual([{ title: "Naia-dev" }]);
		expect(combined.app.security.csp).toBe(merged);
	});

	it("guards MAS App Sandbox in lib.rs: skips OAuth loopback server, embedded agent/BGM spawn, and security CLI [R16-H3, R20-H1]", () => {
		const libRs = readFileSync(resolve(SRC_TAURI, "src/lib.rs"), "utf8");
		const distRs = readFileSync(
			resolve(SRC_TAURI, "src/distribution.rs"),
			"utf8",
		);
		expect(distRs).toContain("pub fn allows_oauth_loopback_server");
		expect(distRs).toContain("pub fn allows_embedded_agent_and_bgm");
		expect(distRs).toContain("pub fn allows_keychain_cli_spawn");
		expect(libRs).toContain("allows_oauth_loopback_server()");
		expect(libRs).toContain("allows_embedded_agent_and_bgm()");
		expect(libRs).toContain("allows_keychain_cli_spawn()");
	});
});

describe("platform-matrix.json stores & stage-runtime.mjs --store support", () => {
	it("declares msix, steam, and mas store profiles with updater disabled and Herdr excluded", () => {
		const matrix = readJson("platform-matrix.json");
		expect(matrix.stores).toBeTruthy();
		for (const store of ["msix", "steam", "mas"] as const) {
			const profile = matrix.stores[store];
			expect(profile).toBeTruthy();
			expect(profile.createUpdaterArtifacts).toBe(false);
			expect(profile.disableBuiltinUpdater).toBe(true);
			expect(profile.includeHerdr).toBe(false);
			expect(profile.includeNaiaBridge).toBe(true);
		}
		expect(matrix.stores.msix.naiaBridgeMode).toBe("sidecar");
		expect(matrix.stores.msix.targets).toEqual(["msi"]);
		expect(matrix.stores.msix.includeVoxcpm2Runtime).toBe(false);
		expect(matrix.stores.steam.naiaBridgeMode).toBe("sidecar");
		expect(matrix.stores.mas.naiaBridgeMode).toBe("external-loopback");
	});

	it("skips required voxcpm2Runtime TRT archive for msix when sibling dir is not provided and emits schema-valid bundle.targets [R13-H1]", () => {
		const matrix = readJson("platform-matrix.json");
		expect(
			shouldSkipVoxcpm2RuntimeForStore("msix", matrix.stores.msix, ""),
		).toBe(true);
		expect(
			shouldSkipVoxcpm2RuntimeForStore(
				"msix",
				matrix.stores.msix,
				"/opt/voxcpm2-trt",
			),
		).toBe(false);
		expect(
			shouldSkipVoxcpm2RuntimeForStore("mas", matrix.stores.mas, "/opt/voxcpm2-trt"),
		).toBe(true);
		expect(shouldSkipVoxcpm2RuntimeForStore(null, null, "")).toBe(false);

		const tauriSchema = JSON.parse(
			readFileSync(
				resolve(SHELL, "node_modules/@tauri-apps/cli/config.schema.json"),
				"utf8",
			),
		);
		const allowedBundleTargets = new Set<string>(
			(tauriSchema.definitions?.BundleType?.oneOf ?? []).flatMap(
				(entry: { enum?: string[] }) => entry.enum ?? [],
			),
		);
		const msixConf = generateConf(matrix, "win32", {
			store: "msix",
			herdrPresent: true,
		});
		expect(msixConf.bundle.targets).toEqual(["msi"]);
		for (const target of msixConf.bundle.targets) {
			expect(allowedBundleTargets.has(target)).toBe(true);
		}
	});

	it("parses --store CLI flag and NAIA_STORE_TARGET env var and rejects unknown targets", () => {
		expect(resolveStoreTarget(["--store", "msix"], {})).toBe("msix");
		expect(resolveStoreTarget(["--store=steam"], {})).toBe("steam");
		expect(resolveStoreTarget([], { NAIA_STORE_TARGET: "mas" })).toBe("mas");
		expect(resolveStoreTarget([], {})).toBeNull();
		expect(() => resolveStoreTarget(["--store", "invalid"], {})).toThrow(
			/invalid/,
		);
	});

	it("applies store overlay in generateConf: disables updater artifacts, excludes Herdr, includes naia-bridge", () => {
		const matrix = readJson("platform-matrix.json");
		const msixConf = generateConf(matrix, "win32", {
			store: "msix",
			herdrPresent: true,
		});
		expect(msixConf.bundle.createUpdaterArtifacts).toBe(false);
		expect(msixConf.bundle.resources["resources/herdr"]).toBeUndefined();
		expect(msixConf.bundle.resources["naia-bridge/package.json"]).toBe(
			"naia-bridge/package.json",
		);
		expect(msixConf.bundle.resources["naia-bridge/bin"]).toBe(
			"naia-bridge/bin",
		);
		expect(msixConf.bundle.resources["naia-bridge/dist"]).toBe(
			"naia-bridge/dist",
		);

		const steamConf = generateConf(matrix, "win32", {
			store: "steam",
			herdrPresent: true,
		});
		expect(steamConf.bundle.createUpdaterArtifacts).toBe(false);
		expect(steamConf.bundle.resources["resources/herdr"]).toBeUndefined();
		expect(steamConf.bundle.resources["naia-bridge/package.json"]).toBe(
			"naia-bridge/package.json",
		);
		expect(steamConf.bundle.resources["naia-bridge/bin"]).toBe(
			"naia-bridge/bin",
		);
		expect(steamConf.bundle.resources["naia-bridge/dist"]).toBe(
			"naia-bridge/dist",
		);

		const masConf = generateConf(matrix, "darwin", {
			store: "mas",
			herdrPresent: true,
		});
		expect(masConf.bundle.createUpdaterArtifacts).toBe(false);
		expect(masConf.bundle.resources["resources/herdr"]).toBeUndefined();
		expect(masConf.bundle.macOS?.entitlements).toBe("entitlements.mas.plist");
	});

	it("keeps plugins.updater out of base tauri.conf.json and prevents RFC 7386 merge leaks for MAS/MSIX/Steam [R6-C5, R6-M5]", () => {
		const base = readJson("tauri.conf.json");
		const matrix = readJson("platform-matrix.json");
		const masOverlay = readJson("tauri.conf.mas.json");

		// Base config must not carry plugins.updater so store configs never inherit it
		expect(base.plugins?.updater).toBeUndefined();
		expect(base.plugins?.["deep-link"]).toBeTruthy();

		// stripUpdaterPluginForStore still removes plugins.updater cleanly if present
		const syntheticWithUpdater = {
			...structuredClone(base),
			plugins: {
				...structuredClone(base.plugins),
				updater: { endpoints: ["https://example.com/latest.json"], pubkey: "abc" },
			},
		};
		const stripped = stripUpdaterPluginForStore(syntheticWithUpdater, true);
		expect(stripped.plugins?.updater).toBeUndefined();
		expect(stripped.plugins?.["deep-link"]).toEqual(base.plugins["deep-link"]);
		expect(hasNullValue(stripped)).toBe(false);

		// MAS: RFC 7386 merge with base has ZERO ego-host resources and ZERO plugins.updater
		const masConf = generateConf(matrix, "darwin", {
			store: "mas",
			herdrPresent: true,
		});
		const masMerged = mergePatch(base, masConf) as Record<string, any>;
		expect(masMerged.bundle.resources).toEqual([]);
		expect(JSON.stringify(masMerged.bundle.resources)).not.toContain("ego-host");
		expect(masMerged.plugins?.updater).toBeUndefined();
		expect(masMerged.plugins?.["deep-link"]).toEqual(base.plugins["deep-link"]);

		const masOverlayMerged = mergePatch(base, masOverlay) as Record<string, any>;
		expect(masOverlayMerged.bundle.resources).toEqual([]);
		expect(JSON.stringify(masOverlayMerged.bundle.resources)).not.toContain(
			"ego-host",
		);
		expect(masOverlayMerged.plugins?.updater).toBeUndefined();

		// MSIX & Steam: RFC 7386 merge with base has ZERO plugins.updater
		for (const [platform, store] of [
			["win32", "msix"],
			["win32", "steam"],
		] as const) {
			const storeConf = generateConf(matrix, platform, {
				store,
				herdrPresent: true,
			});
			const storeMerged = mergePatch(base, storeConf) as Record<string, any>;
			expect(storeMerged.plugins?.updater).toBeUndefined();
			expect(storeMerged.plugins?.["deep-link"]).toEqual(
				base.plugins["deep-link"],
			);
		}

		// Direct build: RFC 7386 merge includes plugins.updater AND preserves base ego-host resources
		const directConf = generateConf(matrix, "win32", {
			store: null,
			herdrPresent: true,
		});
		const directMerged = mergePatch(base, directConf) as Record<string, any>;
		expect(directMerged.plugins?.updater?.endpoints?.length).toBeGreaterThan(0);
		expect(directMerged.plugins?.updater?.pubkey).toBeTruthy();
		expect(directMerged.bundle.resources["../../ego-host/package.json"]).toBe(
			"ego-host/package.json",
		);
	});
});

describe("cli-descriptors/agy.json schema parity", () => {
	it("matches claude.json / codex.json required descriptor keys", () => {
		const agyPath = resolve(SRC_TAURI, "cli-descriptors/agy.json");
		expect(existsSync(agyPath)).toBe(true);
		const agy = readJson("cli-descriptors/agy.json");
		const claude = readJson("cli-descriptors/claude.json");
		const codex = readJson("cli-descriptors/codex.json");

		for (const key of [
			"id",
			"displayName",
			"executables",
			"version",
			"readiness",
			"login",
		]) {
			expect(claude).toHaveProperty(key);
			expect(codex).toHaveProperty(key);
			expect(agy).toHaveProperty(key);
		}
		expect(agy.id).toBe("agy");
		expect(agy.displayName).toBe("Antigravity (agy)");
		expect(agy.executables.linux).toContain("agy");
		expect(agy.executables.macos).toContain("agy");
		expect(
			agy.executables.windows.some((bin: string) =>
				bin.toLowerCase().includes("agy"),
			),
		).toBe(true);
		expect(agy.version.args).toEqual(["--version"]);
		expect(Array.isArray(agy.readiness.classify)).toBe(true);
		expect(agy.login.openInTerminal).toBe(true);
	});
});
