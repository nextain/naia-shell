import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import {
	type IncomingMessage,
	type Server,
	type ServerResponse,
	createServer,
} from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import capacitorConfig from "../../../../capacitor.config";
import {
	MasterAttachmentError,
	MasterAttachmentsClient,
} from "../../web-runtime/master-attachments-client";
import {
	type KeyValueStorage,
	MasterBridgeSyncClient,
	type MasterStateDomain,
	createLocalBridgeMasterSyncTransport,
} from "../../web-runtime/master-bridge-sync";
import {
	EMBEDDED_BUNDLE_MANIFEST_URL,
	getLastEmbeddedBootPlan,
	initOfflineFirstBoot,
	loadEmbeddedBundleManifest,
	resetEmbeddedBootPlan,
} from "../embedded-boot";
import {
	type BridgeHealthSnapshot,
	type BundleManifestV1,
	validateBundleManifest,
} from "../offline-bundle-guard";

const REPO_ROOT = resolve(import.meta.dirname, "../../../../../..");
const SHELL_ROOT = resolve(REPO_ROOT, "packages/shell");
const MANIFEST_SCRIPT = resolve(
	SHELL_ROOT,
	"scripts/generate-bundle-manifest.mjs",
);
const STAGE_SCRIPT = resolve(SHELL_ROOT, "scripts/stage-capacitor-app.mjs");

const tempDirs: string[] = [];
const activeServers: Server[] = [];

function createTempDir(prefix: string): string {
	const dir = mkdtempSync(join(tmpdir(), prefix));
	tempDirs.push(dir);
	return dir;
}

function populateDistFixture(
	distDir: string,
	indexHtml = "<!doctype html><html><head><title>Naia</title></head><body><div id='root'></div></body></html>",
): void {
	mkdirSync(join(distDir, "assets"), { recursive: true });
	writeFileSync(join(distDir, "index.html"), indexHtml, "utf8");
	writeFileSync(
		join(distDir, "assets", "main-abc12345.js"),
		"export const ok = true;\n",
		"utf8",
	);
	writeFileSync(
		join(distDir, "assets", "main-abc12345.css"),
		"body { margin: 0; }\n",
		"utf8",
	);
}

function createMemoryStorage(): KeyValueStorage {
	const map = new Map<string, string>();
	return {
		getItem: (key) => map.get(key) ?? null,
		setItem: (key, value) => {
			map.set(key, value);
		},
		removeItem: (key) => {
			map.delete(key);
		},
	};
}

function makeManifestFetch(manifest: unknown, status = 200): typeof fetch {
	return vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
		expect(String(input)).toBe(EMBEDDED_BUNDLE_MANIFEST_URL);
		expect(init?.cache).toBe("no-store");
		return new Response(JSON.stringify(manifest), {
			status,
			headers: { "Content-Type": "application/json" },
		});
	}) as unknown as typeof fetch;
}

function makeSampleManifest(
	overrides: Partial<BundleManifestV1> = {},
): BundleManifestV1 {
	return {
		manifestVersion: 1,
		shellVersion: "0.2.6",
		releaseTag: "web-v0.2.6",
		gitSha: "b32de65b",
		builtAt: "2026-12-25T09:00:00.000Z",
		target: "mobile",
		bridgeProtocolVersion: 1,
		minBridgeVersion: "2.0.0",
		stateSchemaVersion: 1,
		offlineCapable: true,
		indexSha256: "b".repeat(64),
		assetCount: 3,
		...overrides,
	};
}

function readRequestBody(req: IncomingMessage): Promise<Buffer> {
	return new Promise((resolveBody, rejectBody) => {
		const chunks: Buffer[] = [];
		req.on("data", (chunk: Buffer) => chunks.push(chunk));
		req.on("end", () => resolveBody(Buffer.concat(chunks)));
		req.on("error", rejectBody);
	});
}

function parseMultipartSingleFile(
	contentType: string | undefined,
	raw: Buffer,
): {
	fieldName: string;
	filename: string;
	partContentType: string;
	bytes: Buffer;
} | null {
	if (!contentType) return null;
	const match = /^multipart\/form-data;\s*boundary=([^\s;]+)$/i.exec(
		contentType.trim(),
	);
	if (!match) return null;
	const boundary = match[1];
	const startDelim = Buffer.from(`--${boundary}\r\n`, "utf8");
	const headerSep = Buffer.from("\r\n\r\n", "utf8");
	const endDelim = Buffer.from(`\r\n--${boundary}--\r\n`, "utf8");

	if (!raw.subarray(0, startDelim.length).equals(startDelim)) return null;
	const headerEnd = raw.indexOf(headerSep, startDelim.length);
	if (headerEnd < 0) return null;
	const headerText = raw
		.subarray(startDelim.length, headerEnd)
		.toString("utf8");
	const payloadStart = headerEnd + headerSep.length;
	const payloadEnd = raw.indexOf(endDelim, payloadStart);
	if (payloadEnd < 0 || payloadEnd + endDelim.length !== raw.length)
		return null;

	const dispMatch =
		/^Content-Disposition:\s*form-data;\s*name="([^"]+)";\s*filename="([^"]+)"$/im.exec(
			headerText,
		);
	if (!dispMatch) return null;
	const partCtMatch = /^Content-Type:\s*(.+)$/im.exec(headerText);
	return {
		fieldName: dispMatch[1],
		filename: dispMatch[2],
		partContentType: partCtMatch
			? partCtMatch[1].trim()
			: "application/octet-stream",
		bytes: raw.subarray(payloadStart, payloadEnd),
	};
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
	const text = JSON.stringify(body);
	res.writeHead(status, {
		"Content-Type": "application/json; charset=utf-8",
		"Content-Length": Buffer.byteLength(text),
	});
	res.end(text);
}

afterEach(async () => {
	resetEmbeddedBootPlan();
	vi.restoreAllMocks();
	while (activeServers.length > 0) {
		const srv = activeServers.pop();
		if (srv) {
			await new Promise<void>((resolveClose) =>
				srv.close(() => resolveClose()),
			);
		}
	}
	while (tempDirs.length > 0) {
		const dir = tempDirs.pop();
		if (dir && existsSync(dir)) {
			rmSync(dir, { recursive: true, force: true });
		}
	}
});

describe("Wave 2 A2: bundle manifest auto-resolution, Tauri/Capacitor pairing & staging plan", () => {
	it("auto-resolves shellVersion, gitSha, and releaseTag when omitted for desktop and mobile targets, and pairs with stage-capacitor-app --plan-only (android & ios)", async () => {
		const pkg = JSON.parse(
			readFileSync(resolve(SHELL_ROOT, "package.json"), "utf8"),
		) as { version: string };
		const headSha = execFileSync("git", ["rev-parse", "HEAD"], {
			cwd: REPO_ROOT,
			encoding: "utf8",
		}).trim();

		// 1. Desktop auto-resolution
		const desktopDist = createTempDir("naia-desktop-dist-");
		populateDistFixture(desktopDist);
		execFileSync(
			process.execPath,
			[MANIFEST_SCRIPT, "--out-dir", desktopDist, "--target", "desktop"],
			{ encoding: "utf8" },
		);
		const desktopManifest = validateBundleManifest(
			JSON.parse(
				readFileSync(join(desktopDist, "bundle-manifest.json"), "utf8"),
			),
		);
		expect(desktopManifest).not.toBeNull();
		expect(desktopManifest?.target).toBe("desktop");
		expect(desktopManifest?.shellVersion).toBe(pkg.version);
		expect(desktopManifest?.releaseTag).toBe(`web-v${pkg.version}`);
		expect(desktopManifest?.gitSha).toBe(headSha);
		expect(desktopManifest?.offlineCapable).toBe(true);
		expect(desktopManifest?.assetCount).toBe(3);

		// 2. Outside-git fallback safely resolves gitSha = "unknown" while invalid explicit values still fail closed
		const manifestMod = (await import(pathToFileURL(MANIFEST_SCRIPT).href)) as {
			generateBundleManifest: (opts: Record<string, unknown>) => {
				manifest: BundleManifestV1;
			};
			readDefaultGitSha: (cwd?: string) => string;
		};
		const outsideGitDir = createTempDir("naia-no-git-");
		expect(manifestMod.readDefaultGitSha(outsideGitDir)).toBe("unknown");
		const fallbackDist = createTempDir("naia-fallback-dist-");
		populateDistFixture(fallbackDist);
		const { manifest: fallbackManifest } = manifestMod.generateBundleManifest({
			outDir: fallbackDist,
			target: "desktop",
			gitCwd: outsideGitDir,
		});
		expect(fallbackManifest.gitSha).toBe("unknown");
		expect(fallbackManifest.releaseTag).toBe(`web-v${pkg.version}`);

		// Explicit empty/bad releaseTag or shellVersion still fails closed
		expect(() =>
			manifestMod.generateBundleManifest({
				outDir: fallbackDist,
				target: "desktop",
				releaseTag: "",
			}),
		).toThrow(/releaseTag/i);
		expect(() =>
			manifestMod.generateBundleManifest({
				outDir: fallbackDist,
				target: "desktop",
				shellVersion: "bad-version",
			}),
		).toThrow(/shellVersion/i);

		// 3. Mobile dist-web auto-resolution + stage-capacitor-app.mjs --plan-only for Android & iOS
		const mobileDist = createTempDir("naia-mobile-dist-web-");
		const stageDir = join(createTempDir("naia-cap-plan-"), "stage");
		populateDistFixture(mobileDist);
		execFileSync(
			process.execPath,
			[MANIFEST_SCRIPT, "--out-dir", mobileDist, "--target", "mobile"],
			{ encoding: "utf8" },
		);
		const mobileManifest = validateBundleManifest(
			JSON.parse(
				readFileSync(join(mobileDist, "bundle-manifest.json"), "utf8"),
			),
		);
		expect(mobileManifest?.target).toBe("mobile");
		expect(mobileManifest?.releaseTag).toBe(`web-v${pkg.version}`);

		for (const platform of ["android", "ios"] as const) {
			const stdout = execFileSync(
				process.execPath,
				[
					STAGE_SCRIPT,
					"--plan-only",
					"--platform",
					platform,
					"--dist-dir",
					mobileDist,
					"--stage-dir",
					stageDir,
				],
				{ encoding: "utf8" },
			);
			const result = JSON.parse(stdout) as {
				applied: boolean;
				plan: {
					platform: string;
					releaseTag: string;
					manifest: BundleManifestV1;
					capacitorConfig: {
						appId: string;
						webDir: string;
						server: { androidScheme?: string; iosScheme?: string };
					};
					deepLink: { url: string; CFBundleURLSchemes?: string[] };
					preservesShellPackageJson: boolean;
				};
			};
			expect(result.applied).toBe(false);
			expect(result.plan.platform).toBe(platform);
			expect(result.plan.releaseTag).toBe(`web-v${pkg.version}`);
			expect(result.plan.manifest.indexSha256).toBe(
				mobileManifest?.indexSha256,
			);
			expect(result.plan.capacitorConfig.appId).toBe("land.naia.app");
			expect(result.plan.capacitorConfig.webDir).toBe("dist-web");
			expect(result.plan.deepLink.url).toBe("land.naia.app://auth/callback");
			expect(result.plan.preservesShellPackageJson).toBe(true);
			if (platform === "android") {
				expect(result.plan.capacitorConfig.server.androidScheme).toBe("https");
			} else {
				expect(result.plan.capacitorConfig.server.iosScheme).toBe("capacitor");
				expect(result.plan.deepLink.CFBundleURLSchemes).toEqual([
					"land.naia.app",
				]);
			}
			expect(existsSync(stageDir)).toBe(false);
		}
	});

	it("verifies Tauri frontendDist, Capacitor webDir, and package.json manifest scripts pair cleanly without breaking desktop config", () => {
		const tauriConf = JSON.parse(
			readFileSync(resolve(SHELL_ROOT, "src-tauri/tauri.conf.json"), "utf8"),
		) as {
			build: {
				frontendDist: string;
				beforeBuildCommand: string;
			};
			app: {
				security: { csp: string };
			};
		};
		const shellPkg = JSON.parse(
			readFileSync(resolve(SHELL_ROOT, "package.json"), "utf8"),
		) as {
			scripts: Record<string, string>;
		};

		// Desktop Tauri config remains intact and points to packages/shell/dist
		expect(tauriConf.build.frontendDist).toBe("../dist");
		expect(tauriConf.build.beforeBuildCommand).toBe("pnpm build");
		expect(tauriConf.app.security.csp).toContain("default-src 'self'");
		expect(resolve(SHELL_ROOT, "src-tauri", tauriConf.build.frontendDist)).toBe(
			resolve(SHELL_ROOT, "dist"),
		);

		// Mobile Capacitor config points to packages/shell/dist-web
		expect(capacitorConfig.webDir).toBe("dist-web");
		expect(resolve(SHELL_ROOT, capacitorConfig.webDir)).toBe(
			resolve(SHELL_ROOT, "dist-web"),
		);

		// Package scripts wire desktop & mobile manifest generation and staging plan
		expect(shellPkg.scripts["manifest:desktop"]).toBe(
			"node scripts/generate-bundle-manifest.mjs --out-dir dist --target desktop",
		);
		expect(shellPkg.scripts["manifest:mobile"]).toBe(
			"node scripts/generate-bundle-manifest.mjs --out-dir dist-web --target mobile",
		);
		expect(shellPkg.scripts["stage:mobile:plan"]).toBe(
			"node scripts/stage-capacitor-app.mjs --plan-only --dist-dir dist-web --stage-dir /tmp/naia-capacitor-plan",
		);
		expect(shellPkg.scripts.build).toContain("check-bundle-budget.mjs");
		expect(shellPkg.scripts.build).toContain(
			"generate-bundle-manifest.mjs --out-dir dist --target desktop",
		);
		expect(shellPkg.scripts["build:web"]).toContain("--outDir dist-web");
		expect(shellPkg.scripts["build:web"]).toContain(
			"generate-bundle-manifest.mjs --out-dir dist-web --target mobile",
		);
	});
});

describe("Wave 2 A2: offline-first embedded-boot.ts & main.tsx wiring", () => {
	it("loadEmbeddedBundleManifest handles valid manifests and degrades safely to null on 404, HTML fallback, malformed JSON, or network error", async () => {
		const valid = makeSampleManifest();
		const loaded = await loadEmbeddedBundleManifest(makeManifestFetch(valid));
		expect(loaded).toEqual(valid);

		// 404 in dev mode -> null without throwing
		expect(
			await loadEmbeddedBundleManifest(
				makeManifestFetch({ error: "not_found" }, 404),
			),
		).toBeNull();

		// Vite SPA fallback returning HTML -> null without throwing
		const htmlFetch = vi.fn(
			async () =>
				new Response("<!doctype html><html></html>", {
					status: 200,
					headers: { "Content-Type": "text/html" },
				}),
		) as unknown as typeof fetch;
		expect(await loadEmbeddedBundleManifest(htmlFetch)).toBeNull();

		// Schema-invalid manifest -> null
		expect(
			await loadEmbeddedBundleManifest(
				makeManifestFetch({ manifestVersion: 99, offlineCapable: false }),
			),
		).toBeNull();

		// Fetch rejection -> null
		const failingFetch = vi.fn(async () => {
			throw new Error("offline");
		}) as unknown as typeof fetch;
		expect(await loadEmbeddedBundleManifest(failingFetch)).toBeNull();
	});

	it("initOfflineFirstBoot resolves offline_embedded when offline and classifies compatible, protocol_mismatch, and bridge_upgrade_required", async () => {
		const manifest = makeSampleManifest();

		// 1. Offline boot: never requires network or bridge health probe
		const probeSpy = vi.fn(
			async (): Promise<BridgeHealthSnapshot | null> => ({
				version: "2.0.0",
				stateProtocolVersion: 1,
				stateSchemaVersion: 1,
			}),
		);
		const receivedPlans: string[] = [];

		const offlinePlan = await initOfflineFirstBoot({
			fetchImpl: makeManifestFetch(manifest),
			isOnline: false,
			probeBridgeHealth: probeSpy,
			onBootPlan: (plan) => receivedPlans.push(plan.compatibility.status),
		});
		expect(offlinePlan).not.toBeNull();
		expect(offlinePlan?.source).toBe("embedded_bundle");
		expect(offlinePlan?.networkRequiredForBoot).toBe(false);
		expect(offlinePlan?.online).toBe(false);
		expect(offlinePlan?.compatibility).toEqual({
			status: "offline_embedded",
			canBootOffline: true,
			canSyncMaster: false,
			reason: "bridge_unreachable",
		});
		expect(probeSpy).not.toHaveBeenCalled();
		expect(getLastEmbeddedBootPlan()).toEqual(offlinePlan);

		// 2. Online + compatible /v1/health
		const compatiblePlan = await initOfflineFirstBoot({
			fetchImpl: makeManifestFetch(manifest),
			isOnline: () => true,
			probeBridgeHealth: async () => ({
				version: "2.0.0",
				stateProtocolVersion: 1,
				stateSchemaVersion: 1,
			}),
			onBootPlan: (plan) => receivedPlans.push(plan.compatibility.status),
		});
		expect(compatiblePlan?.compatibility).toEqual({
			status: "compatible",
			canBootOffline: true,
			canSyncMaster: true,
		});
		expect(getLastEmbeddedBootPlan()).toEqual(compatiblePlan);

		// 3. Online + protocol mismatch
		const mismatchPlan = await initOfflineFirstBoot({
			fetchImpl: makeManifestFetch(manifest),
			isOnline: true,
			probeBridgeHealth: async () => ({
				version: "2.1.0",
				stateProtocolVersion: 2,
				stateSchemaVersion: 1,
			}),
			onBootPlan: (plan) => receivedPlans.push(plan.compatibility.status),
		});
		expect(mismatchPlan?.compatibility.status).toBe("protocol_mismatch");
		expect(mismatchPlan?.compatibility.canBootOffline).toBe(true);
		expect(mismatchPlan?.compatibility.canSyncMaster).toBe(false);
		expect(getLastEmbeddedBootPlan()).toEqual(mismatchPlan);

		// 4. Online + bridge upgrade required
		const upgradePlan = await initOfflineFirstBoot({
			fetchImpl: makeManifestFetch(manifest),
			isOnline: true,
			probeBridgeHealth: async () => ({
				version: "1.9.9",
				stateProtocolVersion: 1,
				stateSchemaVersion: 1,
			}),
			onBootPlan: (plan) => receivedPlans.push(plan.compatibility.status),
		});
		expect(upgradePlan?.compatibility.status).toBe("bridge_upgrade_required");
		expect(upgradePlan?.compatibility.canBootOffline).toBe(true);
		expect(upgradePlan?.compatibility.canSyncMaster).toBe(false);
		expect(getLastEmbeddedBootPlan()).toEqual(upgradePlan);

		// 5. Probe failure degrades safely to offline_embedded
		const degradedPlan = await initOfflineFirstBoot({
			fetchImpl: makeManifestFetch(manifest),
			isOnline: true,
			probeBridgeHealth: async () => {
				throw new Error("ECONNREFUSED");
			},
			onBootPlan: () => {
				throw new Error("listener error must not break boot");
			},
		});
		expect(degradedPlan?.compatibility.status).toBe("offline_embedded");
		expect(degradedPlan?.compatibility.canBootOffline).toBe(true);
		expect(receivedPlans).toEqual([
			"offline_embedded",
			"compatible",
			"protocol_mismatch",
			"bridge_upgrade_required",
		]);

		// 6. Missing manifest (dev mode) clears cached plan cleanly
		const missingPlan = await initOfflineFirstBoot({
			fetchImpl: makeManifestFetch({ error: "not_found" }, 404),
		});
		expect(missingPlan).toBeNull();
		expect(getLastEmbeddedBootPlan()).toBeNull();
	});

	it("keeps embedded-boot.ts browser/WebView-safe (zero node imports, standard Logger) and wires it non-blockingly in main.tsx", () => {
		const embeddedBootSrc = readFileSync(
			resolve(SHELL_ROOT, "src/lib/mobile/embedded-boot.ts"),
			"utf8",
		);
		expect(embeddedBootSrc).not.toMatch(/from\s+["']node:/);
		expect(embeddedBootSrc).not.toMatch(
			/\bconsole\.(log|debug|info|warn|error)\s*\(/,
		);
		expect(embeddedBootSrc).toContain('from "../logger"');

		const mainSrc = readFileSync(resolve(SHELL_ROOT, "src/main.tsx"), "utf8");
		expect(mainSrc).toContain('import("./lib/mobile/embedded-boot")');
		expect(mainSrc).toContain("initOfflineFirstBoot()");
		// Must stay non-blocking inside afterRender (not awaited before renderApp)
		expect(mainSrc).not.toMatch(
			/await\s+import\(["']\.\/lib\/mobile\/embedded-boot["']\)/,
		);
	});
});

describe("Wave 2 A2: live in-process HTTP M1/B1 wire contract smoke", () => {
	it("integrates initOfflineFirstBoot + MasterBridgeSyncClient + MasterAttachmentsClient against a live M1/B1 HTTP server", async () => {
		const BEARER_TOKEN = "live-smoke-bearer-token-1225";
		const BRIDGE_ID = "br_live_master_01";
		const MASTER_EPOCH = 3;
		let stateRev = 1;
		const domainState: Record<MasterStateDomain, unknown> = {
			settings: { locale: "ko", theme: "dark" },
			memory: [{ id: "m1", content: "initial-memory", tags: ["smoke"] }],
			conversations: [],
			apps: [{ appId: "notes", pinnedOrder: 1 }],
		};
		const domainMeta: Record<
			MasterStateDomain,
			{ rev: number; updatedAt: string }
		> = {
			settings: { rev: 1, updatedAt: "2026-12-25T09:00:00.000Z" },
			memory: { rev: 1, updatedAt: "2026-12-25T09:00:00.000Z" },
			conversations: { rev: 0, updatedAt: "2026-12-25T09:00:00.000Z" },
			apps: { rev: 1, updatedAt: "2026-12-25T09:00:00.000Z" },
		};
		const attachments = new Map<
			string,
			{
				id: string;
				name: string;
				mime: string;
				size: number;
				sha256: string;
				kind: "image";
				createdAt: string;
				url: string;
				bytes: Buffer;
			}
		>();
		const observedPatches: Array<Record<string, unknown>> = [];

		const server = createServer(async (req, res) => {
			const url = new URL(req.url ?? "/", "http://127.0.0.1");
			const method = (req.method ?? "GET").toUpperCase();

			// Public health endpoint (B1 contract)
			if (method === "GET" && url.pathname === "/v1/health") {
				sendJson(res, 200, {
					ok: true,
					version: "2.0.0",
					stateProtocolVersion: 1,
					stateSchemaVersion: 1,
				});
				return;
			}

			// Authenticated endpoints require Bearer token
			if (req.headers.authorization !== `Bearer ${BEARER_TOKEN}`) {
				sendJson(res, 403, {
					error: "device_revoked",
					message: "Unauthorized",
				});
				return;
			}

			if (method === "GET" && url.pathname === "/v1/master-state/meta") {
				sendJson(res, 200, {
					protocolVersion: 1,
					schemaVersion: 1,
					bridgeId: BRIDGE_ID,
					role: "master",
					masterEpoch: MASTER_EPOCH,
					stateRev,
					domains: domainMeta,
					updatedAt: "2026-12-25T09:10:00.000Z",
				});
				return;
			}

			if (method === "GET" && url.pathname === "/v1/master-state/snapshot") {
				const sinceRev = Number(url.searchParams.get("sinceRev") ?? "0");
				const requested = (url.searchParams.get("domains") ?? "")
					.split(",")
					.filter(Boolean) as MasterStateDomain[];
				if (sinceRev === stateRev) {
					sendJson(res, 200, {
						protocolVersion: 1,
						schemaVersion: 1,
						bridgeId: BRIDGE_ID,
						masterEpoch: MASTER_EPOCH,
						stateRev,
						unchanged: true,
						data: {},
						updatedAt: "2026-12-25T09:10:00.000Z",
					});
					return;
				}
				const data: Partial<Record<MasterStateDomain, unknown>> = {};
				for (const d of requested) {
					if (d in domainState) {
						data[d] = domainState[d];
					}
				}
				sendJson(res, 200, {
					protocolVersion: 1,
					schemaVersion: 1,
					bridgeId: BRIDGE_ID,
					masterEpoch: MASTER_EPOCH,
					stateRev,
					unchanged: false,
					data,
					updatedAt: "2026-12-25T09:10:00.000Z",
				});
				return;
			}

			if (method === "POST" && url.pathname === "/v1/master-state/patch") {
				const raw = await readRequestBody(req);
				const body = JSON.parse(raw.toString("utf8")) as {
					baseRev: number;
					masterEpoch: number;
					deviceId: string;
					domain: MasterStateDomain;
					payload: Record<string, unknown>;
					conflictPolicy?: string;
				};
				observedPatches.push(body);

				// Fail-closed server secret guard (B1 contract)
				const serialized = JSON.stringify(body.payload ?? {});
				if (/"apiKey"|sk-proj-|AIza/i.test(serialized)) {
					sendJson(res, 400, {
						error: "secret_field_forbidden",
						message: "Forbidden secret in patch payload",
					});
					return;
				}
				if (body.masterEpoch !== MASTER_EPOCH) {
					sendJson(res, 409, {
						error: "stale_master_epoch",
						currentRev: stateRev,
						currentMasterEpoch: MASTER_EPOCH,
					});
					return;
				}
				if (body.baseRev !== stateRev) {
					sendJson(res, 409, {
						error: "state_conflict",
						currentRev: stateRev,
						currentMasterEpoch: MASTER_EPOCH,
						currentPayload: domainState[body.domain],
					});
					return;
				}
				stateRev += 1;
				const updatedAt = "2026-12-25T09:15:00.000Z";
				domainState[body.domain] = body.payload;
				domainMeta[body.domain] = { rev: stateRev, updatedAt };
				sendJson(res, 200, {
					bridgeId: BRIDGE_ID,
					stateRev,
					masterEpoch: MASTER_EPOCH,
					updatedAt,
				});
				return;
			}

			if (method === "POST" && url.pathname === "/v1/attachments") {
				const epochHeader = req.headers["x-master-epoch"];
				if (Number(epochHeader) !== MASTER_EPOCH) {
					sendJson(res, 409, {
						error: "stale_master_epoch",
						message: "Stale master epoch header",
					});
					return;
				}
				const raw = await readRequestBody(req);
				const parsed = parseMultipartSingleFile(
					req.headers["content-type"],
					raw,
				);
				if (!parsed || parsed.fieldName !== "file") {
					sendJson(res, 400, { error: "invalid_multipart" });
					return;
				}
				// PNG magic byte sniffing (M1 contract)
				const pngMagic = Buffer.from([0x89, 0x50, 0x4e, 0x47]);
				if (
					parsed.bytes.length < 4 ||
					!parsed.bytes.subarray(0, 4).equals(pngMagic)
				) {
					sendJson(res, 400, { error: "unsupported_magic_bytes" });
					return;
				}
				const id = `att_${attachments.size + 1}`;
				const sha256 = createHash("sha256").update(parsed.bytes).digest("hex");
				const record = {
					id,
					name: parsed.filename,
					mime: "image/png",
					size: parsed.bytes.byteLength,
					sha256,
					kind: "image" as const,
					createdAt: "2026-12-25T09:20:00.000Z",
					url: `/v1/attachments/${id}`,
					bytes: Buffer.from(parsed.bytes),
				};
				attachments.set(id, record);
				const { bytes: _omit, ...meta } = record;
				sendJson(res, 201, meta);
				return;
			}

			if (method === "GET" && url.pathname === "/v1/attachments") {
				sendJson(res, 200, {
					attachments: [...attachments.values()].map(
						({ bytes: _omit, ...meta }) => meta,
					),
				});
				return;
			}

			if (method === "GET" && url.pathname.startsWith("/v1/attachments/")) {
				const id = decodeURIComponent(
					url.pathname.slice("/v1/attachments/".length),
				);
				const record = attachments.get(id);
				if (!record) {
					sendJson(res, 404, { error: "not_found" });
					return;
				}
				res.writeHead(200, {
					"Content-Type": record.mime,
					"Content-Disposition": "inline",
					"Accept-Ranges": "bytes",
					"Content-Length": record.bytes.byteLength,
				});
				res.end(record.bytes);
				return;
			}

			if (method === "DELETE" && url.pathname.startsWith("/v1/attachments/")) {
				const epochHeader = req.headers["x-master-epoch"];
				if (Number(epochHeader) !== MASTER_EPOCH) {
					sendJson(res, 409, {
						error: "stale_master_epoch",
						message: "Stale master epoch header",
					});
					return;
				}
				const id = decodeURIComponent(
					url.pathname.slice("/v1/attachments/".length),
				);
				const existed = attachments.delete(id);
				if (!existed) {
					sendJson(res, 404, { error: "not_found" });
					return;
				}
				sendJson(res, 200, { ok: true, id, deleted: true });
				return;
			}

			sendJson(res, 404, { error: "not_found" });
		});

		await new Promise<void>((resolveListen) => {
			server.listen(0, "127.0.0.1", () => resolveListen());
		});
		activeServers.push(server);
		const { port } = server.address() as AddressInfo;
		const baseUrl = `http://127.0.0.1:${port}`;

		// Step 1: Generate a real bundle-manifest.json and run initOfflineFirstBoot against live /v1/health
		const distDir = createTempDir("naia-live-boot-dist-");
		populateDistFixture(distDir);
		execFileSync(
			process.execPath,
			[MANIFEST_SCRIPT, "--out-dir", distDir, "--target", "desktop"],
			{ encoding: "utf8" },
		);
		const generatedManifest = JSON.parse(
			readFileSync(join(distDir, "bundle-manifest.json"), "utf8"),
		) as BundleManifestV1;

		const bootPlan = await initOfflineFirstBoot({
			fetchImpl: makeManifestFetch(generatedManifest),
			isOnline: true,
			probeBridgeHealth: async () => {
				const res = await fetch(`${baseUrl}/v1/health`);
				expect(res.status).toBe(200);
				return (await res.json()) as BridgeHealthSnapshot;
			},
		});
		expect(bootPlan).not.toBeNull();
		expect(bootPlan?.source).toBe("embedded_bundle");
		expect(bootPlan?.networkRequiredForBoot).toBe(false);
		expect(bootPlan?.compatibility).toEqual({
			status: "compatible",
			canBootOffline: true,
			canSyncMaster: true,
		});
		expect(getLastEmbeddedBootPlan()).toEqual(bootPlan);

		// Step 2: Shared HTTP transport wired into both MasterBridgeSyncClient & MasterAttachmentsClient
		const transport = createLocalBridgeMasterSyncTransport({
			config: {
				baseUrl,
				adapter: "agy",
				persistToken: true,
				transportMode: "http",
			},
			token: BEARER_TOKEN,
			fetchImpl: fetch,
			mobilePolicy: {
				allowLocalLoopbackSidecar: true,
				requireRemoteRelay: false,
			},
		});

		const syncClient = new MasterBridgeSyncClient({
			transport,
			bridgeId: BRIDGE_ID,
			deviceId: "dev-desktop-smoke-1",
			storage: createMemoryStorage(),
		});

		const compat = await syncClient.checkCompatibility();
		expect(compat.compatible).toBe(true);
		expect(compat.meta.bridgeId).toBe(BRIDGE_ID);
		expect(compat.meta.masterEpoch).toBe(MASTER_EPOCH);
		expect(compat.meta.stateRev).toBe(1);

		const snap1 = await syncClient.pullSnapshot(["settings", "memory"]);
		expect(snap1.status).toBe("synced");
		expect(snap1.unchanged).toBe(false);
		expect(snap1.stateRev).toBe(1);
		expect(snap1.domains.settings).toEqual({ locale: "ko", theme: "dark" });

		// Second pull sends sinceRev=1 and receives unchanged:true
		const snap2 = await syncClient.pullSnapshot(["settings", "memory"]);
		expect(snap2.status).toBe("synced");
		expect(snap2.unchanged).toBe(true);
		expect(snap2.fromCache).toBe(true);

		// Patch strips secret client-side before hitting live server (which also enforces fail-closed 400)
		const patchOk = await syncClient.pushDomainPatch("settings", {
			locale: "ko",
			theme: "dark",
			visionProvider: "vllm",
			visionModel: "muse-glimmer-1.5-30b",
			apiKey: "sk-proj-secret-must-never-reach-bridge",
		});
		expect(patchOk).toMatchObject({
			ok: true,
			status: "synced",
			domain: "settings",
			stateRev: 2,
			masterEpoch: MASTER_EPOCH,
		});
		expect(observedPatches).toHaveLength(1);
		expect(observedPatches[0].payload).toEqual({
			locale: "ko",
			theme: "dark",
			visionProvider: "vllm",
			visionModel: "muse-glimmer-1.5-30b",
		});

		// Stale baseRev returns 409 state_conflict and recovers via resolveConflictByRepull
		const conflict = await syncClient.pushDomainPatch(
			"settings",
			{ locale: "en" },
			{ baseRev: 1, masterEpoch: MASTER_EPOCH },
		);
		expect(conflict).toMatchObject({
			ok: false,
			status: "conflict",
			errorCode: "state_conflict",
			currentRev: 2,
		});
		const recovered = await syncClient.resolveConflictByRepull({
			domains: ["settings"],
			preserveLocalBackup: true,
		});
		expect(recovered.snapshot.stateRev).toBe(2);
		expect(recovered.localBackup?.payload).toEqual({ locale: "en" });

		// Step 3: Multimodal attachments roundtrip (multipart/form-data Korean filename + x-master-epoch)
		const attachmentsClient = new MasterAttachmentsClient({
			transport,
			baseUrl,
		});
		const pngBytes = new Uint8Array([
			0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d,
			0x49, 0x48, 0x44, 0x52,
		]);
		const koreanName = "사진-통합검증.png";
		const expectedSha256 = createHash("sha256").update(pngBytes).digest("hex");

		const uploaded = await attachmentsClient.uploadAttachment({
			name: koreanName,
			bytes: pngBytes,
			masterEpoch: MASTER_EPOCH,
		});
		expect(uploaded).toMatchObject({
			id: "att_1",
			name: koreanName,
			mime: "image/png",
			size: pngBytes.byteLength,
			sha256: expectedSha256,
			kind: "image",
			url: "/v1/attachments/att_1",
		});

		const listed = await attachmentsClient.listAttachments();
		expect(listed).toHaveLength(1);
		expect(listed[0].name).toBe(koreanName);

		const downloadRes = await fetch(
			attachmentsClient.getAttachmentDownloadUrl(uploaded.id),
			{ headers: { Authorization: `Bearer ${BEARER_TOKEN}` } },
		);
		expect(downloadRes.status).toBe(200);
		expect(downloadRes.headers.get("content-disposition")).toBe("inline");
		expect(new Uint8Array(await downloadRes.arrayBuffer())).toEqual(pngBytes);

		// Stale masterEpoch on DELETE is rejected fail-closed with 409 stale_master_epoch
		await expect(
			attachmentsClient.deleteAttachment(uploaded.id, { masterEpoch: 999 }),
		).rejects.toSatisfy(
			(err: unknown) =>
				err instanceof MasterAttachmentError &&
				err.code === "stale_master_epoch" &&
				err.status === 409,
		);

		// Matching masterEpoch deletes cleanly
		const deleted = await attachmentsClient.deleteAttachment(uploaded.id, {
			masterEpoch: MASTER_EPOCH,
		});
		expect(deleted).toEqual({ ok: true, id: uploaded.id, deleted: true });
		expect(await attachmentsClient.listAttachments()).toEqual([]);
	});
});

describe("Wave 2 A2: zero @capacitor/* dependency isolation guard", () => {
	it("keeps packages/shell/package.json and root pnpm-lock.yaml 100% free of @capacitor/* dependencies", () => {
		const shellPkg = JSON.parse(
			readFileSync(resolve(SHELL_ROOT, "package.json"), "utf8"),
		) as {
			dependencies?: Record<string, string>;
			devDependencies?: Record<string, string>;
			optionalDependencies?: Record<string, string>;
			peerDependencies?: Record<string, string>;
		};
		const allDepNames = [
			...Object.keys(shellPkg.dependencies ?? {}),
			...Object.keys(shellPkg.devDependencies ?? {}),
			...Object.keys(shellPkg.optionalDependencies ?? {}),
			...Object.keys(shellPkg.peerDependencies ?? {}),
		];
		expect(allDepNames.filter((dep) => dep.startsWith("@capacitor/"))).toEqual(
			[],
		);

		const lockfile = readFileSync(resolve(REPO_ROOT, "pnpm-lock.yaml"), "utf8");
		expect(lockfile).not.toMatch(/@capacitor\//);
	});
});
