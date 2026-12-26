import {
	existsSync,
	lstatSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	readdirSync,
	realpathSync,
	rmSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import * as nvaDisplay from "../../src/lib/nva-display";
import * as remoteAdkBridge from "../../src/lib/web-runtime/remote-adk-bridge";
import { stageNaiaBridge } from "../stage-naia-bridge.mjs";
import { generateConf } from "../stage-runtime.mjs";

const SHELL = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const REPO_ROOT = resolve(SHELL, "../..");
const SRC_TAURI = resolve(SHELL, "src-tauri");

const readJson = (absPath: string) => JSON.parse(readFileSync(absPath, "utf8"));

function parseCspDirective(csp: string, directive: string): string[] {
	const found = csp
		.split(";")
		.map((part) => part.trim())
		.find((part) => part.startsWith(`${directive} `) || part === directive);
	if (!found) return [];
	return found.split(/\s+/).slice(1);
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

function collectSymlinkIssues(rootDir: string): {
	dangling: string[];
	escaping: string[];
	mcpSymlinks: string[];
} {
	const realRoot = realpathSync(rootDir);
	const dangling: string[] = [];
	const escaping: string[] = [];
	const mcpSymlinks: string[] = [];

	const walk = (dir: string) => {
		for (const entry of readdirSync(dir)) {
			const full = resolve(dir, entry);
			const rel = relative(rootDir, full).replaceAll("\\", "/");
			const lstat = lstatSync(full);
			if (lstat.isSymbolicLink()) {
				if (rel.startsWith("node_modules/@nextain/naia-mcp")) {
					mcpSymlinks.push(rel);
				}
				if (!existsSync(full)) {
					dangling.push(rel);
					continue;
				}
				const target = realpathSync(full);
				const relTarget = relative(realRoot, target);
				if (relTarget.startsWith("..")) {
					escaping.push(rel);
				}
				continue;
			}
			if (lstat.isDirectory()) {
				walk(full);
			}
		}
	};

	walk(rootDir);
	return { dangling, escaping, mcpSymlinks };
}

describe("unified d29af6610 Windows installer staging & Remote-ADK readiness contract", () => {
	describe("1. stage-naia-bridge.mjs build ordering, physical file copy, and ui/ staging", () => {
		it("orders @nextain/naia-mcp build before @nextain/naia-bridge build and enforces physical copy & ui/ staging", () => {
			const scriptPath = resolve(SHELL, "scripts/stage-naia-bridge.mjs");
			expect(existsSync(scriptPath)).toBe(true);
			const source = readFileSync(scriptPath, "utf8");

			const fnStart = source.indexOf("export function stageNaiaBridge(");
			expect(fnStart).toBeGreaterThan(-1);
			const fnBody = source.slice(fnStart);

			const mcpBuildIdx = fnBody.indexOf(
				'runProjectPnpm(["run", "build"], resolvedMcpSourceDir)',
			);
			const bridgeStageIdx = fnBody.indexOf('label: "@nextain/naia-bridge"');
			const mcpDepCheckIdx = fnBody.indexOf(
				'resolve(stageDir, "node_modules/@nextain/naia-mcp")',
			);
			const mcpPayloadIdx = fnBody.indexOf('label: "@nextain/naia-mcp"');

			expect(mcpBuildIdx).toBeGreaterThan(-1);
			expect(bridgeStageIdx).toBeGreaterThan(mcpBuildIdx);
			expect(mcpDepCheckIdx).toBeGreaterThan(bridgeStageIdx);
			expect(mcpPayloadIdx).toBeGreaterThan(mcpDepCheckIdx);

			expect(source).toContain("--config.node-linker=hoisted");
			expect(source).toContain('"deploy"');
			expect(source).toContain('"--prod"');
			expect(source).toContain("node_modules/@nextain/naia-mcp/dist/index.js");
			expect(source).toContain('const uiSourceDir = resolve(sourceDir, "ui")');
			expect(source).toContain('resolve(sourceDir, "ui/index.html")');
		});

		it("stages physical node_modules/@nextain/naia-mcp/dist/index.js (no Windows symlink risk) and ui/ when present", () => {
			const tempRoot = mkdtempSync(
				resolve(tmpdir(), "naia-win-ci-stage-contract-"),
			);
			const stageDir = resolve(tempRoot, "naia-bridge");
			try {
				// Clean workspace dist outputs to prove clean-slate @nextain/naia-mcp -> @nextain/naia-bridge order.
				rmSync(resolve(REPO_ROOT, "packages/naia-mcp/dist"), {
					recursive: true,
					force: true,
				});
				rmSync(resolve(REPO_ROOT, "packages/naia-bridge/dist"), {
					recursive: true,
					force: true,
				});

				stageNaiaBridge({
					sourceDir: resolve(REPO_ROOT, "packages/naia-bridge"),
					stageDir,
				});

				const mcpPkgDir = resolve(stageDir, "node_modules/@nextain/naia-mcp");
				const mcpEntry = resolve(mcpPkgDir, "dist/index.js");
				expect(existsSync(mcpPkgDir)).toBe(true);
				expect(existsSync(mcpEntry)).toBe(true);

				// Physical directory and file (never symlinks that break across Windows installer packaging).
				expect(lstatSync(mcpPkgDir).isSymbolicLink()).toBe(false);
				expect(lstatSync(mcpPkgDir).isDirectory()).toBe(true);
				expect(lstatSync(mcpEntry).isSymbolicLink()).toBe(false);
				expect(lstatSync(mcpEntry).isFile()).toBe(true);
				expect(statSync(mcpEntry).size).toBeGreaterThan(0);

				const symlinkAudit = collectSymlinkIssues(stageDir);
				expect(symlinkAudit.mcpSymlinks).toEqual([]);
				expect(symlinkAudit.dangling).toEqual([]);
				expect(symlinkAudit.escaping).toEqual([]);

				// ui/ is present in packages/naia-bridge and must be staged as physical files.
				expect(existsSync(resolve(REPO_ROOT, "packages/naia-bridge/ui"))).toBe(
					true,
				);
				for (const uiRel of ["ui/index.html", "ui/app.js", "ui/app.css"]) {
					const stagedUiFile = resolve(stageDir, uiRel);
					expect(existsSync(stagedUiFile)).toBe(true);
					expect(lstatSync(stagedUiFile).isSymbolicLink()).toBe(false);
					expect(lstatSync(stagedUiFile).isFile()).toBe(true);
				}
			} finally {
				rmSync(tempRoot, { recursive: true, force: true });
			}
		});

		it("handles optional ui/ cleanly when absent in a minimal bridge source fixture", () => {
			const tempRoot = mkdtempSync(
				resolve(tmpdir(), "naia-win-ci-stage-noui-"),
			);
			const fakeBridge = resolve(tempRoot, "fake-bridge");
			const fakeMcp = resolve(tempRoot, "fake-mcp");
			const stageDir = resolve(tempRoot, "staged-bridge");
			try {
				mkdirSync(resolve(fakeBridge, "bin"), { recursive: true });
				mkdirSync(resolve(fakeBridge, "dist"), { recursive: true });
				writeFileSync(
					resolve(fakeBridge, "package.json"),
					JSON.stringify({ name: "@nextain/naia-bridge", version: "2.0.0" }),
				);
				writeFileSync(
					resolve(fakeBridge, "bin/naia-bridge.mjs"),
					"export {};\n",
				);
				writeFileSync(resolve(fakeBridge, "dist/index.js"), "export {};\n");

				mkdirSync(resolve(fakeMcp, "bin"), { recursive: true });
				mkdirSync(resolve(fakeMcp, "dist"), { recursive: true });
				writeFileSync(
					resolve(fakeMcp, "package.json"),
					JSON.stringify({ name: "@nextain/naia-mcp", version: "1.0.0" }),
				);
				writeFileSync(resolve(fakeMcp, "bin/naia-mcp.mjs"), "export {};\n");
				writeFileSync(resolve(fakeMcp, "dist/index.js"), "export {};\n");

				stageNaiaBridge({
					sourceDir: fakeBridge,
					mcpSourceDir: fakeMcp,
					stageDir,
					skipBuild: true,
				});

				expect(existsSync(resolve(stageDir, "bin/naia-bridge.mjs"))).toBe(true);
				expect(existsSync(resolve(stageDir, "naia-mcp/dist/index.js"))).toBe(
					true,
				);
				expect(existsSync(resolve(stageDir, "ui"))).toBe(false);
			} finally {
				rmSync(tempRoot, { recursive: true, force: true });
			}
		});
	});

	describe("2. .github/workflows/build-installers.yml CI contract", () => {
		const workflow = readFileSync(
			resolve(REPO_ROOT, ".github/workflows/build-installers.yml"),
			"utf8",
		);

		it("defines windows-2025 win32/x64 matrix target and runs stage-naia-bridge.mjs before tauri bundle", () => {
			const buildStart = workflow.indexOf("\n  build:\n");
			const macosUniversalStart = workflow.indexOf("\n  macos-universal:\n");
			expect(buildStart).toBeGreaterThan(-1);
			expect(macosUniversalStart).toBeGreaterThan(buildStart);

			const buildJob = workflow.slice(buildStart, macosUniversalStart);
			expect(buildJob).toMatch(
				/os:\s*windows-2025\s+platform:\s*win32\s+arch:\s*x64\s+artifact:\s*win32/,
			);

			const stageBridgeIdx = buildJob.indexOf(
				"node packages/shell/scripts/stage-naia-bridge.mjs",
			);
			const bundleIdx = buildJob.indexOf(
				"pnpm -C packages/shell run tauri:build:bundle",
			);
			expect(stageBridgeIdx).toBeGreaterThan(-1);
			expect(bundleIdx).toBeGreaterThan(stageBridgeIdx);

			// MSIX job also runs on windows-2025 and stages naia-bridge before bundling.
			const msixStart = workflow.indexOf("\n  msix:\n");
			expect(msixStart).toBeGreaterThan(-1);
			const msixJob = workflow.slice(msixStart);
			expect(msixJob).toMatch(/runs-on:\s*windows-2025/);
			const msixStageIdx = msixJob.indexOf(
				"node packages/shell/scripts/stage-naia-bridge.mjs",
			);
			const msixBundleIdx = msixJob.indexOf(
				"node packages/shell/scripts/stage-runtime.mjs --store msix",
			);
			expect(msixStageIdx).toBeGreaterThan(-1);
			expect(msixBundleIdx).toBeGreaterThan(msixStageIdx);
		});

		it("pre-builds @nextain/naia-mcp before @nextain/naia-bridge and MAS bundle in the mas job", () => {
			const masStart = workflow.indexOf("\n  mas:\n");
			const msixStart = workflow.indexOf("\n  msix:\n");
			expect(masStart).toBeGreaterThan(-1);
			expect(msixStart).toBeGreaterThan(masStart);

			const masJob = workflow.slice(masStart, msixStart);
			const installIdx = masJob.indexOf("pnpm install --frozen-lockfile");
			const mcpBuildIdx = masJob.indexOf(
				"pnpm --filter @nextain/naia-mcp build",
			);
			const bridgeBuildIdx = masJob.indexOf(
				"pnpm --filter @nextain/naia-bridge build",
			);
			const masStageIdx = masJob.indexOf(
				"node packages/shell/scripts/stage-runtime.mjs --store mas",
			);

			expect(installIdx).toBeGreaterThan(-1);
			expect(mcpBuildIdx).toBeGreaterThan(installIdx);
			expect(bridgeBuildIdx).toBeGreaterThan(mcpBuildIdx);
			expect(masStageIdx).toBeGreaterThan(bridgeBuildIdx);
		});
	});

	describe("3. tauri.conf.json & Windows sidecar bundling + strict CSP contract", () => {
		it("maintains strict CSP connect-src without bare http:/https:/ws:/wss: wildcards in tauri.conf.json", () => {
			const baseConf = readJson(resolve(SRC_TAURI, "tauri.conf.json"));
			expect(baseConf.bundle?.active).toBe(true);

			const csp: string = baseConf.app?.security?.csp ?? "";
			const connectTokens = parseCspDirective(csp, "connect-src");
			expect(connectTokens.length).toBeGreaterThan(0);

			for (const forbidden of ["http:", "https:", "ws:", "wss:", "*"]) {
				expect(connectTokens).not.toContain(forbidden);
			}
			for (const requiredOrigin of [
				"'self'",
				"http://127.0.0.1:*",
				"http://localhost:*",
				"http://[::1]:*",
				"https://www.naia.land",
				"https://api.naia.land",
				"wss://api.naia.land",
			]) {
				expect(connectTokens).toContain(requiredOrigin);
			}
		});

		it("bundles naia-bridge sidecar resources cleanly for Windows NSIS/MSI and store overlays merged onto tauri.conf.json", () => {
			const baseConf = readJson(resolve(SRC_TAURI, "tauri.conf.json"));
			const matrix = readJson(resolve(SRC_TAURI, "platform-matrix.json"));

			const expectedBridgeResources = {
				"naia-bridge/bin": "naia-bridge/bin",
				"naia-bridge/dist": "naia-bridge/dist",
				"naia-bridge/package.json": "naia-bridge/package.json",
				"naia-bridge/naia-mcp": "naia-bridge/naia-mcp",
				"naia-bridge/node_modules": "naia-bridge/node_modules",
			};

			// Direct Windows (NSIS + MSI) generated config merged onto base tauri.conf.json.
			const winDirectOverlay = generateConf(matrix, "win32", {
				cascadeLoaderPresent: false,
			});
			const winDirectMerged = mergePatch(baseConf, winDirectOverlay) as Record<
				string,
				any
			>;
			expect(winDirectMerged.bundle.targets).toEqual(["nsis", "msi"]);
			for (const [src, dst] of Object.entries(expectedBridgeResources)) {
				expect(winDirectMerged.bundle.resources[src]).toBe(dst);
			}
			// Base CSP remains intact after Windows merge.
			const mergedConnectTokens = parseCspDirective(
				winDirectMerged.app?.security?.csp ?? "",
				"connect-src",
			);
			expect(mergedConnectTokens).not.toContain("http:");
			expect(mergedConnectTokens).not.toContain("https:");

			// Windows store overlays (MSIX & Steam) also bundle naia-bridge sidecar cleanly.
			for (const overlayName of [
				"tauri.conf.msix.json",
				"tauri.conf.steam.json",
			] as const) {
				const storeOverlay = readJson(resolve(SRC_TAURI, overlayName));
				const storeMerged = mergePatch(baseConf, storeOverlay) as Record<
					string,
					any
				>;
				for (const [src, dst] of Object.entries(expectedBridgeResources)) {
					expect(storeMerged.bundle.resources[src]).toBe(dst);
				}
			}

			// Windows Steam portable depot requires the physical @nextain/naia-mcp package.
			expect(matrix.os.win32.steamDepot.requiredFiles).toContain(
				"naia-bridge/bin/naia-bridge.mjs",
			);
			expect(matrix.os.win32.steamDepot.requiredFiles).toContain(
				"naia-bridge/node_modules/@nextain/naia-mcp/package.json",
			);
		});
	});

	describe("4. unified runtime modules public contract (remote-adk-bridge & nva-display)", () => {
		it("exports the complete remote-adk-bridge.ts public contract and enforces loopback & secret-key guards", () => {
			const modulePath = resolve(
				SHELL,
				"src/lib/web-runtime/remote-adk-bridge.ts",
			);
			expect(existsSync(modulePath)).toBe(true);

			expect(typeof remoteAdkBridge.DESKTOP_REMOTE_ADK_FLAG_KEY).toBe("string");
			for (const exportName of [
				"isLoopbackBridgeUrl",
				"setDesktopRemoteBridgeAdkEnabled",
				"isDesktopRemoteBridgeAdkExplicitlyEnabled",
				"setActiveRemoteBridgeTargetHint",
				"isRemoteBridgeAdkActive",
				"useWebOrRemoteBridgeAdkFs",
				"normalizeRemoteBridgeAssetPath",
				"isRemoteBridgeSecretKey",
				"assertNoRemoteBridgeSecretKeys",
				"stripRemoteBridgeSecretKeys",
				"readRemoteBridgeJsonFile",
				"writeRemoteBridgeJsonFile",
				"applyCharacterThemeAndPersonaToRemoteAdk",
			] as const) {
				expect(typeof remoteAdkBridge[exportName]).toBe("function");
			}

			// Behavioral smoke on pure helpers.
			expect(remoteAdkBridge.isLoopbackBridgeUrl("http://127.0.0.1:3940")).toBe(
				true,
			);
			expect(
				remoteAdkBridge.isLoopbackBridgeUrl("http://100.91.187.24:3940"),
			).toBe(false);
			expect(
				remoteAdkBridge.normalizeRemoteBridgeAssetPath(
					"naia-settings/nva-files/custom.nva",
				),
			).toBe("opfs://naia-adk/naia-settings/nva-files/custom.nva");
			expect(
				remoteAdkBridge.normalizeRemoteBridgeAssetPath(
					"naia-settings/../secret.json",
				),
			).toBeNull();
			expect(remoteAdkBridge.isRemoteBridgeSecretKey("openaiApiKey")).toBe(
				true,
			);
			expect(remoteAdkBridge.isRemoteBridgeSecretKey("agentName")).toBe(false);
			expect(() =>
				remoteAdkBridge.assertNoRemoteBridgeSecretKeys({
					nested: { apiKey: "sk-test" },
				}),
			).toThrow(/remote_adk_secret_key_forbidden/);
			expect(
				remoteAdkBridge.stripRemoteBridgeSecretKeys({
					agentName: "Naia",
					apiKey: "sk-test",
				}),
			).toEqual({ agentName: "Naia" });
		});

		it("exports the complete nva-display.ts public contract and deduplicates/sanitizes versioned NVA entries", () => {
			const modulePath = resolve(SHELL, "src/lib/nva-display.ts");
			expect(existsSync(modulePath)).toBe(true);

			for (const exportName of [
				"getNvaLeafName",
				"isVersionedNvaEntry",
				"stripNvaExtensionAndVersion",
				"getNvaLogicalBaseKey",
				"extractManifestDisplayName",
				"resolveNvaDisplayEntries",
				"resolveNvaDisplayLabel",
			] as const) {
				expect(typeof nvaDisplay[exportName]).toBe("function");
			}

			// Behavioral smoke on pure helpers.
			const versioned =
				"shw-theme-official--4b35192d3fc78df5___v75728dcfa1149b14fe6ab4cdd4ced91c.nva";
			const unversioned = "shw-theme-official--4b35192d3fc78df5.nva";
			expect(nvaDisplay.isVersionedNvaEntry(versioned)).toBe(true);
			expect(nvaDisplay.isVersionedNvaEntry(unversioned)).toBe(false);
			expect(nvaDisplay.getNvaLogicalBaseKey(versioned)).toBe(
				nvaDisplay.getNvaLogicalBaseKey(unversioned),
			);

			const entries = nvaDisplay.resolveNvaDisplayEntries(
				["naia", versioned, unversioned],
				{ selectedNvaModel: "naia" },
			);
			expect(entries).toHaveLength(2);
			for (const entry of entries) {
				expect(entry.label).not.toMatch(/\.nva|___v[0-9a-f]+/i);
			}
			expect(
				nvaDisplay.extractManifestDisplayName(
					{ meta: { displayName: { en: "Aurora", ko: "오로라" } } },
					"ko",
				),
			).toBe("오로라");
		});
	});
});
