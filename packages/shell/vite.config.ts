import { cpSync, existsSync, lstatSync, readFileSync, realpathSync, rmSync, statSync } from "node:fs";
import packageJson from "./package.json";
import { shouldIncludeDesktopPublicAsset } from "./src/lib/avatar/desktop-public-assets";

export { shouldIncludeDesktopPublicAsset };
import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import react from "@vitejs/plugin-react";
import { defineConfig, type Plugin, searchForWorkspaceRoot } from "vite";
import { resolveWebAgentDir } from "./scripts/web-agent-dir.mjs";
import { buildWebAdkBundle } from "./scripts/web-adk-bundle.mjs";
import {
	PRIVATE_SLIDES_SOURCE_ENV,
	ensureWebKioskPrivateSlides,
} from "./scripts/web-kiosk-private-slides.mjs";
import { stampBuiltServiceWorker } from "./scripts/web-sw-version.mjs";
import {
	assertNoStaticAtlasStaging,
	resolveDevBreakwaterBundle,
	stageWebHostedApps,
} from "./scripts/web-hosted-apps.mjs";
import {
	EMBED_CSS_VIRTUAL_ID,
	EMBED_FALLBACK_MODULE,
	EMBED_SPECIFIER,
	compileEmbedCss,
	resolveAdkRepo,
	resolveEmbedPaths,
	shouldUseEmbedFallback,
} from "./scripts/web-adk-embed.mjs";
import { WEB_CSP, createGuestCspMiddleware } from "./src/lib/web-runtime/csp";
import { injectNaiaClarityMeta } from "./src/lib/web-runtime/clarity";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const require = createRequire(import.meta.url);
const ortWebGpuExternWasmEntry = path.join(
	path.dirname(require.resolve("onnxruntime-web/webgpu")),
	"ort.webgpu.min.mjs",
);
const workerPath = path.resolve(__dirname, "web-worker/create-agent-worker.ts");

// 회사 소개 슬라이드 그림은 비밀번호를 거치는 시연판에서만 내보낸다. 일반 웹판 산출물에서는 지운다.
function kioskSlidesAssetsPlugin(): Plugin {
	let outputDirectory = "";
	return {
		name: "kiosk-slides-assets",
		apply: "build",
		configResolved(config) {
			outputDirectory = path.resolve(config.root, config.build.outDir);
		},
		closeBundle() {
			if (process.env.VITE_NAIA_KIOSK_DEMO === "1") return;
			rmSync(path.join(outputDirectory, "kiosk-slides"), {
				recursive: true,
				force: true,
			});
		},
	};
}

// 숫자가 든 비공개 장의 원고는 저장소 밖에 있다. 시연판 웹 빌드에서만 기록(sha256)과 맞는 원고를
// 덱에 합치고, 없으면 빌드를 멈춘다. 그 밖의 빌드와 시험에는 빈 목록을 준다.
function kioskPrivateSlidesPlugin(mode: string, command: string): Plugin {
	const virtualId = "virtual:kiosk-private-slides";
	const resolvedVirtualId = `\0${virtualId}`;
	return {
		name: "kiosk-private-slides",
		resolveId(id: string) {
			if (id === virtualId) return resolvedVirtualId;
		},
		load(id: string) {
			if (id !== resolvedVirtualId) return;
			let deck: { slides: unknown[] } = { slides: [] };
			if (mode === "web" && process.env.VITE_NAIA_KIOSK_DEMO === "1") {
				try {
					deck = ensureWebKioskPrivateSlides({
						source: process.env[PRIVATE_SLIDES_SOURCE_ENV],
					});
				} catch (error) {
					if (command === "build") throw error;
					// 개발 서버는 공개 장만으로 띄운다.
					console.warn(`[kiosk-private-slides] ${(error as Error).message}`);
				}
			}
			return `export default ${JSON.stringify(deck)};`;
		},
	};
}

// `@naia-adk/dashboard/embed` (from NAIA_WEB_ADK_REPO) is the single source of the AX dashboard UI. Its
// scoped (.ax-embed, no preflight) Tailwind v4 CSS is compiled at build time and
// exposed as a string module so only the lazy AxDashboardApp chunk carries it.
function axEmbedCssPlugin(
	embedPaths: { entry: string; css: string },
	hostSources: string[],
	useEmbedFallback: boolean,
): Plugin {
	const resolvedId = `\0${EMBED_CSS_VIRTUAL_ID}`;
	const resolvedEmbedStubId = `\0${EMBED_SPECIFIER}`;
	let compiled: Promise<string> | null = null;
	return {
		name: "ax-embed-css",
		resolveId(id: string) {
			if (id === EMBED_CSS_VIRTUAL_ID) return resolvedId;
			if (useEmbedFallback && id === EMBED_SPECIFIER) return resolvedEmbedStubId;
		},
		async load(id: string) {
			if (id === resolvedEmbedStubId) {
				return EMBED_FALLBACK_MODULE;
			}
			if (id !== resolvedId) return;
			if (useEmbedFallback) {
				return 'export default "";';
			}
			compiled ??= compileEmbedCss(embedPaths as never, hostSources);
			return `export default ${JSON.stringify(await compiled)};`;
		},
	};
}

function webAdkPlugin(): Plugin {
	let bundleJson: string | null = null;
	let commit: string | null = null;

	function getBundleData() {
		if (bundleJson && commit) return { bundleJson, commit };
		// 시연판은 공개 번들 중 허용 목록(.agents/context, .users, 참고 원본)만 싣는다. 걸러내기는 빌드에서 한다.
		const bundle = buildWebAdkBundle({
			kiosk: process.env.VITE_NAIA_KIOSK_DEMO === "1",
		});
		if (process.env.VITE_NAIA_KIOSK_DEMO === "1") {
			bundle.dirs = ["knowledge", "conversations"];
		}
		commit = bundle.commit;
		bundleJson = JSON.stringify(bundle);
		return { bundleJson, commit };
	}

	return {
		name: "web-adk-bundle",
		generateBundle() {
			const { bundleJson, commit } = getBundleData();
			this.emitFile({
				type: "asset",
				fileName: `web-adk/${commit}.json`,
				source: bundleJson,
			});
		},
		configureServer(server) {
			server.middlewares.use((req, res, next) => {
				const { bundleJson, commit } = getBundleData();
				const pathname = req.url
					? new URL(req.url, "http://localhost").pathname
					: "";
				const base = server.config.base || "/";
				const normalizedBase = base.endsWith("/") ? base : `${base}/`;
				const expectedUrl = `${normalizedBase}web-adk/${commit}.json`;
				const fallbackUrl = `/web-adk/${commit}.json`;

				if (pathname === expectedUrl || pathname === fallbackUrl) {
					res.setHeader("Content-Type", "application/json");
					res.end(bundleJson);
					return;
				}
				next();
			});
		},
	};
}


function virtualAgentWorkerPlugin(useWebAgentCore: boolean): Plugin {
	const virtualId = "virtual:naia-agent-worker";
	const resolvedVirtualId = `\0${virtualId}`;

	return {
		name: "virtual-naia-agent-worker",
		resolveId(id: string) {
			if (id === virtualId) {
				if (useWebAgentCore) {
					return workerPath;
				}
				return resolvedVirtualId;
			}
		},
		load(id: string) {
			if (id === resolvedVirtualId) {
				return 'export function createAgentWorker() { throw new Error("desktop_only:agent-worker"); }';
			}
		},
	};
}

function webCspPlugin(): Plugin {
	return {
		name: "web-csp",
		apply: "build",
		transformIndexHtml(html: string) {
			const meta = `<meta http-equiv="Content-Security-Policy" content="${WEB_CSP}">`;
			const withCsp = html.replace("<head>", `<head>\n    ${meta}`);
			return injectNaiaClarityMeta(withCsp, process.env);
		},
	};
}

function webGuestCspPlugin(): Plugin {
	return {
		name: "web-guest-csp",
		configurePreviewServer(server) {
			server.middlewares.use(createGuestCspMiddleware(server.config.base));
		},
	};
}

function webServiceWorkerPlugin(revision: string): Plugin {
	let outputDirectory = "";
	return {
		name: "web-service-worker",
		apply: "build",
		configResolved(config) {
			outputDirectory = path.resolve(config.root, config.build.outDir);
		},
		writeBundle() {
			stampBuiltServiceWorker({
				outDir: outputDirectory,
				revision,
			});
		},
	};
}

const BREAKWATER_MIME_TYPES: Record<string, string> = {
	".html": "text/html; charset=utf-8",
	".js": "application/javascript; charset=utf-8",
	".mjs": "application/javascript; charset=utf-8",
	".css": "text/css; charset=utf-8",
	".json": "application/json; charset=utf-8",
	".svg": "image/svg+xml",
	".png": "image/png",
	".jpg": "image/jpeg",
	".jpeg": "image/jpeg",
	".webp": "image/webp",
	".ico": "image/x-icon",
};

function resolveSafeStaticFile(rootDir: string, relPath: string): string | null {
	if (!relPath || relPath.includes("\0") || relPath.includes("\\") || relPath.startsWith("/")) {
		return null;
	}
	const segments = relPath.split("/").filter(Boolean);
	if (segments.length === 0 || segments.some((seg) => seg === "." || seg === "..")) {
		return null;
	}
	const rootResolved = path.resolve(rootDir);
	let current = rootResolved;
	const rootStat = lstatSync(rootResolved, { throwIfNoEntry: false });
	if (!rootStat || rootStat.isSymbolicLink() || !rootStat.isDirectory()) {
		return null;
	}
	for (const seg of segments) {
		current = path.join(current, seg);
		if (!current.startsWith(`${rootResolved}${path.sep}`)) {
			return null;
		}
		const st = lstatSync(current, { throwIfNoEntry: false });
		if (!st || st.isSymbolicLink()) {
			return null;
		}
	}
	const finalStat = lstatSync(current, { throwIfNoEntry: false });
	if (!finalStat || finalStat.isSymbolicLink() || !finalStat.isFile()) {
		return null;
	}
	return current;
}

function webHostedAppsPlugin(
	devBreakwater: { sourceDir: string } | null = null,
): Plugin {
	let outputDirectory = "";
	return {
		name: "web-hosted-apps",
		configureServer(server) {
			const base = server.config.base;
			const charcardPrefix = `${base}hosted-apps/naia-charcard/`;
			const breakwaterPrefix = `${base}hosted-apps/naia-breakwater/`;
			server.middlewares.use((req, res, next) => {
				const url = new URL(req.url ?? "/", "http://localhost");
				if (url.pathname === `${charcardPrefix}index.html`) {
					req.url = `${base}charcard.html${url.search}`;
					next();
					return;
				}
				if (devBreakwater && url.pathname.startsWith(breakwaterPrefix)) {
					let rel: string;
					try {
						rel = decodeURIComponent(url.pathname.slice(breakwaterPrefix.length));
					} catch {
						res.statusCode = 400;
						res.end("Bad Request");
						return;
					}
					if (!rel) rel = "index.html";
					const filePath = resolveSafeStaticFile(devBreakwater.sourceDir, rel);
					if (!filePath) {
						res.statusCode = 404;
						res.end("Not Found");
						return;
					}
					const ext = path.extname(filePath).toLowerCase();
					res.setHeader(
						"Content-Type",
						BREAKWATER_MIME_TYPES[ext] ?? "application/octet-stream",
					);
					res.setHeader("Access-Control-Allow-Origin", "*");
					res.setHeader("Cross-Origin-Resource-Policy", "cross-origin");
					res.setHeader("Cross-Origin-Embedder-Policy", "credentialless");
					res.end(readFileSync(filePath));
					return;
				}
				next();
			});
		},
		configResolved(config) {
			outputDirectory = path.resolve(config.root, config.build.outDir);
		},
		writeBundle() {
			stageWebHostedApps(outputDirectory);
		},
		configurePreviewServer(server) {
			const prefix = `${server.config.base}hosted-apps/`;
			server.middlewares.use((req, res, next) => {
				if (req.url?.startsWith(prefix)) {
					// The public app assets can be loaded by an iframe whose origin is null.
					res.setHeader("Access-Control-Allow-Origin", "*");
					res.setHeader("Cross-Origin-Resource-Policy", "cross-origin");
					res.setHeader("Cross-Origin-Embedder-Policy", "credentialless");
				}
				next();
			});
		},
	};
}

function readPositiveIntegerEnv(
	name: string,
	fallback: number,
	options: { max?: number } = {},
): number {
	const rawValue = process.env[name];
	if (rawValue === undefined || rawValue === "") {
		return fallback;
	}

	const value = Number(rawValue);
	if (
		!Number.isInteger(value) ||
		value <= 0 ||
		(options.max !== undefined && value > options.max)
	) {
		throw new Error(
			`${name} must be a positive integer${options.max !== undefined ? ` <= ${options.max}` : ""}`,
		);
	}

	return value;
}

export function desktopPublicAssetsPlugin(
	includeWebBackgrounds = false,
): Plugin {
	let outputDirectory = "";
	const publicDirectory = path.resolve(__dirname, "public");
	return {
		name: "desktop-public-assets",
		apply: "build",
		configResolved(config) {
			outputDirectory = path.resolve(config.root, config.build.outDir);
		},
		writeBundle() {
			if (!existsSync(publicDirectory)) return;
			cpSync(publicDirectory, outputDirectory, {
				recursive: true,
				filter: (source) => {
					const rel = path.relative(publicDirectory, source);
					if (!rel) return true;
					let isDir = false;
					try {
						isDir = statSync(source).isDirectory();
					} catch {
						isDir = false;
					}
					return shouldIncludeDesktopPublicAsset(rel, isDir, {
						includeWebBackgrounds,
					});
				},
			});
		},
	};
}

const host = process.env.TAURI_DEV_HOST || process.env.PLAYWRIGHT_HOST;
const port = readPositiveIntegerEnv("PLAYWRIGHT_PORT", 1420, { max: 65534 });

export default defineConfig(async ({ mode, command }) => {
	const isWeb = mode === "web";
	if (isWeb && command === "build") {
		assertNoStaticAtlasStaging();
	}
	const devBreakwater = isWeb ? resolveDevBreakwaterBundle(process.env) : null;
	const isMasWebCore =
		process.env.VITE_NAIA_MAS_WEB_CORE === "1" ||
		process.env.VITE_NAIA_MAS_WEB_CORE === "true";
	const isDesktopWebCore =
		process.env.VITE_NAIA_DESKTOP_WEB_CORE === "1" ||
		process.env.VITE_NAIA_DESKTOP_WEB_CORE === "true";
	const useWebAgentCore = isWeb || isMasWebCore || isDesktopWebCore;
	let revision = "unknown";
	try {
		revision = execFileSync("git", ["rev-parse", "--short=8", "HEAD"], { cwd: __dirname, encoding: "utf8" }).trim();
	} catch { /* source archives may not include git metadata */ }
	if (useWebAgentCore && !process.env.VITE_NAIA_WEB_LLM) {
		process.env.VITE_NAIA_WEB_LLM = "webllm";
	}
	const agentDir = useWebAgentCore ? resolveWebAgentDir(process.env) : null;
	const workspaceRoot = searchForWorkspaceRoot(process.cwd());
	const fsAllow = [workspaceRoot];
	try {
		fsAllow.push(realpathSync(path.resolve(workspaceRoot, "node_modules")));
	} catch {
		/* ignore when node_modules is absent */
	}
	if (agentDir) {
		fsAllow.push(agentDir);
	}
	const embedPaths = resolveEmbedPaths(resolveAdkRepo(process.env, workspaceRoot));
	const useEmbedFallback = shouldUseEmbedFallback({
		isWeb,
		isVitest: Boolean(process.env.VITEST),
		env: process.env,
		embedPaths,
	});
	fsAllow.push(embedPaths.adkRepo);

	return {
		publicDir: command === "build" && !isWeb ? false : "public",
		plugins: [
			react(),
			...(command === "build" && !isWeb
				? [desktopPublicAssetsPlugin(useWebAgentCore)]
				: []),
			virtualAgentWorkerPlugin(useWebAgentCore),
			axEmbedCssPlugin(
				embedPaths,
				[path.resolve(__dirname, "src/apps/ax-dashboard/*.tsx")],
				useEmbedFallback,
			),
			kioskPrivateSlidesPlugin(mode, command),
			...(isWeb ? [
				webCspPlugin(),
				webGuestCspPlugin(),
				webAdkPlugin(),
				kioskSlidesAssetsPlugin(),
				webServiceWorkerPlugin(revision),
				webHostedAppsPlugin(devBreakwater),
			] : []),
		],
		build: {
			// Bundle-budget verification uses this graph to prove that large optional
			// surfaces stay behind dynamic imports instead of merely producing a
			// similarly named output file.
			manifest: true,
			rollupOptions: {
				output: {
					manualChunks(id) {
						if (!id.includes("node_modules")) return;
						if (
							id.includes("/node_modules/react/") ||
							id.includes("/node_modules/react-dom/") ||
							id.includes("/node_modules/scheduler/") ||
							id.includes("/node_modules/zustand/")
						) {
							return "vendor-react";
						}
					},
				},
			},
		},
		define: {
			__USAGE_VERSION__: JSON.stringify(packageJson.version),
			__WEB_VERSION__: JSON.stringify(`0.2.5-dev (${revision})`),
			__BUILD_ID__: JSON.stringify(
				new Date().toISOString().replace(/[-:]/g, "").slice(0, 15),
			),
			...(!process.env.VITEST
				? {
						"import.meta.env.VITE_ENABLE_DEV_BREAKWATER": JSON.stringify(
							isWeb && devBreakwater ? "1" : "",
						),
						...(isWeb && devBreakwater
							? {
									"import.meta.env.VITE_DEV_BREAKWATER_VERSION": JSON.stringify(
										devBreakwater.version,
									),
									"import.meta.env.VITE_DEV_BREAKWATER_NAME": JSON.stringify(
										devBreakwater.name,
									),
									"import.meta.env.VITE_DEV_BREAKWATER_NAMES": JSON.stringify(
										JSON.stringify(devBreakwater.names ?? {}),
									),
									"import.meta.env.VITE_DEV_BREAKWATER_DESCRIPTION":
										JSON.stringify(devBreakwater.description ?? ""),
								}
							: {}),
					}
				: {}),
		},
		test: {
			exclude: [
				"e2e/**",
				"e2e-tauri/**",
				"node_modules/**",
				// src-tauri 전체 제외: Rust 테스트는 cargo test, 스테이징된 agent(src-tauri/agent,
				// stage-agent.mjs 산출물)는 자체 vitest 스위트로 검증. 여기 나열하면 agent 의
				// 620+ 테스트(naia-memory sqlite 등)가 셸 스코프로 새어들어 P04 신호를 오염시킨다.
				"src-tauri/**",
			],
			setupFiles: ["./vitest.setup.ts"],
			// Run test files sequentially. Several panel suites time out or leak shared
			// state when many files run in parallel under load (they pass individually
			// and with --no-file-parallelism); sequential keeps the suite green.
			fileParallelism: false,
			testTimeout: 15000,
		},
		clearScreen: false,
		server: {
			port,
			strictPort: true,
			// Prefer explicit TAURI/PLAYWRIGHT host; otherwise bind all interfaces for Tailscale.
			host: host || true,
			// Vite 6 blocks unknown Host headers (Tailscale MagicDNS → 403) unless allowed.
			// ".ts.net" admits any MagicDNS name without naming a private tailnet here.
			allowedHosts: ["localhost", "127.0.0.1", ".ts.net"],
			hmr: host
				? {
						protocol: "ws",
						host,
						port: port + 1,
					}
				: undefined,
			watch: {
				ignored: ["**/src-tauri/**"],
			},
			fs: {
				allow: fsAllow,
			},
		},
		resolve: {
			// The embed lives outside this package: keep a single React/markdown copy.
			dedupe: ["react", "react-dom", "react-markdown", "remark-gfm"],
			alias: {
				"@": "/src",
				// Use the external-wasm WebGPU build (~70 KB) instead of the default
				// bundle that embeds a `new URL("ort-wasm-simd-threaded.asyncify.wasm",
				// import.meta.url)` reference, which would otherwise emit a 28.7 MB
				// .wasm asset into dist/ (blowing bundle-budget.json) and dist-web/.
				// The JS glue is served from 'self' via ?url and the .wasm binary is
				// fetched lazily when the user enables browser-native voice synthesis.
				"onnxruntime-web/webgpu": ortWebGpuExternWasmEntry,
				...(!useEmbedFallback
					? { [EMBED_SPECIFIER]: embedPaths.entry }
					: {}),
				...(useWebAgentCore && agentDir
					? {
							"@naia-agent": path.join(agentDir, "src/main"),
						}
					: {}),
			},
		},
		...(useWebAgentCore
			? {
					worker: {
						format: "es" as const,
					},
					...(isWeb
						? {
								preview: {
									headers: {
										"Content-Security-Policy": WEB_CSP,
									},
								},
							}
						: {}),
				}
			: {}),
	};
});
