import { StrictMode, Suspense, lazy } from "react";
import { createRoot } from "react-dom/client";
import { setCodingWorkersAdapterFactory } from "./apps/workspace/coding-workers-adapter";
import { tauriCodingWorkersAdapter } from "./apps/workspace/coding-workers-tauri";
import { bootstrapAdkPath } from "./lib/adk-store";
import { UsageConsentGate } from "./components/UsageConsentGate";
import { runPhasedBootstrap } from "./lib/bootstrap-shell";
import { initializeI18n } from "./lib/i18n";
import { isKioskDemo } from "./lib/kiosk-demo/flag";
import { Logger } from "./lib/logger";
import {
	getWebBasePath,
	isDesktopWebCore,
	isNarrowPortraitScreen,
	isWebMode,
	syncWebModeRootAttribute,
	usesWebAgentCore,
} from "./lib/web-runtime/web-assets";
import {
	getPulipAudioDebugState,
	installPulipFirstGestureUnlock,
} from "./lib/tts/pulip-audio-bootstrap";
import { useCascadeAvatarStore } from "./stores/cascade-avatar";
import { bootstrapLocalBridgeHashDiscovery } from "./lib/web-runtime/local-bridge-hash";
import { readVisualAgentSlugFromLocation } from "./lib/web-runtime/visual-agent-slug";
import "./styles/global.css";
import "./styles/web-mode.css";
import "./styles/web-controls.css";

const LazyKioskDemoGate = lazy(() =>
	import("./components/KioskDemoGate").then((m) => ({
		default: m.KioskDemoGate,
	})),
);

syncWebModeRootAttribute();
// Apply the same controls to the shell and dialogs portaled to document.body.
if (usesWebAgentCore() && !isKioskDemo()) {
	document.documentElement.dataset.naiaControls = "touch";
}
if (usesWebAgentCore()) {
	installPulipFirstGestureUnlock();
}
if (typeof window !== "undefined") {
	(
		window as unknown as {
			__NAIA_RUNTIME_DIAG__?: {
				getPulipAudioState: () => ReturnType<typeof getPulipAudioDebugState>;
				getAvatarRendererState: () => {
					isNarrowPortrait: boolean;
					canPlaySpeechPlans: boolean;
					hasSpeechStage: boolean;
					mode: "prebaked" | "vrm" | "none";
				};
			};
		}
	).__NAIA_RUNTIME_DIAG__ = Object.freeze({
		getPulipAudioState: () => getPulipAudioDebugState(),
		getAvatarRendererState: () => {
			const renderer = useCascadeAvatarStore.getState().renderer as
				| (NonNullable<ReturnType<typeof useCascadeAvatarStore.getState>["renderer"]> & {
						hasSpeechStage?: () => boolean;
				  })
				| null;
			const mode: "prebaked" | "vrm" | "none" = renderer
				? "prebaked"
				: document.querySelector(".vrm-canvas, canvas[data-vrm]")
					? "vrm"
					: "none";
			return {
				isNarrowPortrait: isNarrowPortraitScreen(),
				canPlaySpeechPlans: Boolean(renderer?.canPlaySpeechPlans?.()),
				hasSpeechStage: Boolean(renderer?.hasSpeechStage?.()),
				mode,
			};
		},
	});
}
// [R19-M1 / R18-M2] Scrub #relay/#bridge/#code= from location.hash before any network requests or worker boot.
bootstrapLocalBridgeHashDiscovery();

if (import.meta.env.MODE === "web") {
	const slug = readVisualAgentSlugFromLocation(window.location);
	if (slug) {
		document.title = `${document.title} · ${slug}`;
		Logger.debug("Main", "opened a visual agent address");
	}
}

if (import.meta.env.MODE === "web" && "serviceWorker" in navigator) {
	const swBasePath = getWebBasePath();
	const normalizedSwBase = swBasePath.endsWith("/") ? swBasePath : `${swBasePath}/`;
	const escapedSwBase = normalizedSwBase.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
	const swAssetPathRe = new RegExp(
		`^${escapedSwBase}assets\\/[A-Za-z0-9_.-]+-[A-Za-z0-9_-]{8,}\\.(?:js|mjs|css|woff2?)$`,
	);
	void navigator.serviceWorker
		.register(`${swBasePath}sw.js`, {
			scope: swBasePath,
			updateViaCache: "none",
		})
		.then(async (reg) => {
			await reg.update().catch(() => {});
			await navigator.serviceWorker.ready;
			const sentAssetUrls = new Set<string>();
			const cacheAssets = (entries: PerformanceEntry[]) => {
				if (reg.installing || reg.waiting) return;
				const worker = navigator.serviceWorker.controller;
				if (!worker || worker.state !== "activated") return;
				const newUrls: string[] = [];
				for (const entry of entries) {
					try {
						const parsed = new URL(entry.name, window.location.origin);
						if (parsed.origin !== window.location.origin) continue;
						if (parsed.search) continue;
						if (!swAssetPathRe.test(parsed.pathname)) continue;
						if (sentAssetUrls.has(parsed.href)) continue;
						sentAssetUrls.add(parsed.href);
						newUrls.push(parsed.href);
					} catch {
						// Ignore malformed resource entry names.
					}
				}
				if (newUrls.length === 0) return;
				worker.postMessage({
					type: "CACHE_PUBLIC_ASSETS",
					urls: newUrls,
				});
			};
			const flushEntries = () =>
				cacheAssets(performance.getEntriesByType("resource"));
			flushEntries();
			navigator.serviceWorker.addEventListener("controllerchange", () => {
				sentAssetUrls.clear();
				flushEntries();
			});
			if (typeof PerformanceObserver !== "undefined") {
				new PerformanceObserver((list) => cacheAssets(list.getEntries())).observe({ type: "resource" });
			}
		})
		.catch((error: unknown) => {
			Logger.warn("PWA", "Service worker registration failed", { error: String(error) });
		});
}

if (
	import.meta.env.DEV &&
	new URLSearchParams(window.location.search).has("reset")
) {
	localStorage.clear();
}

// The browser test surface deliberately keeps the unavailable adapter. Only a
// real Tauri window may call the paired Agent coding-job RPCs.
if (!isWebMode() && "__TAURI_INTERNALS__" in window) {
	setCodingWorkersAdapterFactory(() => tauriCodingWorkersAdapter);
}

async function bootstrap() {
	let webAutoInstall: typeof import("./lib/web-runtime/auto-install") | null = null;
	await runPhasedBootstrap({
		prepareRuntime: async () => {
			// Phase A: complete localStorage/config normalization before App or i18n reads naia-config.
			if (!isWebMode() && "__TAURI_INTERNALS__" in window) {
				await bootstrapAdkPath();
			}
			if (isWebMode() && !isKioskDemo()) {
				const [autoInstall, { installWebRuntime }, { registerMobileAppUrlOpenHandler }, { consumeWebAuthCallbackFromUrl }] =
					await Promise.all([
						import("./lib/web-runtime/auto-install"),
						import("./lib/web-runtime/install"),
						import("./lib/mobile/capacitor-runtime"),
						import("./lib/web-runtime/web-auth"),
					]);
				webAutoInstall = autoInstall;
				registerMobileAppUrlOpenHandler((url) => {
					void consumeWebAuthCallbackFromUrl(url);
				});
				installWebRuntime();
			} else if (isDesktopWebCore() && !isKioskDemo()) {
				const [autoInstall, { registerMobileAppUrlOpenHandler }, { consumeWebAuthCallbackFromUrl }] =
					await Promise.all([
						import("./lib/web-runtime/auto-install"),
						import("./lib/mobile/capacitor-runtime"),
						import("./lib/web-runtime/web-auth"),
					]);
				webAutoInstall = autoInstall;
				registerMobileAppUrlOpenHandler((url) => {
					void consumeWebAuthCallbackFromUrl(url);
				});
			}
		},
		bootRuntimeAsync: async () => {
			if (isWebMode() && !isKioskDemo() && webAutoInstall) {
				await webAutoInstall.bootWebRuntimeAndModel({
					installRuntime: () => {},
				});
			} else if (isDesktopWebCore() && !isKioskDemo() && webAutoInstall) {
				await webAutoInstall.ensureMasAgentWorkerStarted();
			}
		},
		loadApp: () => import("./App").then((m) => m.App),
		initializeI18n,
		renderApp: (App) => {
			// biome-ignore lint/style/noNonNullAssertion: root element always exists
			createRoot(document.getElementById("root")!).render(
				<StrictMode>
					<UsageConsentGate>
						{isKioskDemo() ? (
							<Suspense fallback={null}>
								<LazyKioskDemoGate>
									<App />
								</LazyKioskDemoGate>
							</Suspense>
						) : (
							<App />
						)}
					</UsageConsentGate>
				</StrictMode>,
			);
		},
		afterRender: () => {
			void import("./studio-nva-apply-root");
			void import("./lib/mobile/embedded-boot")
				.then(({ initOfflineFirstBoot }) => initOfflineFirstBoot())
				.catch((error: unknown) => {
					Logger.warn(
						"EmbeddedBoot",
						"Offline-first embedded boot plan failed",
						{ error: String(error) },
					);
				});
			// UI를 먼저 그린 뒤 부팅 진단을 실행해 capability probe가 첫 화면을 막지 않게 한다.
			requestAnimationFrame(() => {
				void import("./lib/avatar/nva-capability")
					.then(({ probeNvaCapabilities }) => {
						const nvaCaps = probeNvaCapabilities();
						Logger.info("NvaCapability", "레이어드 플레이어 능력 프로브", {
							...nvaCaps,
							reasons: nvaCaps.reasons.join(",") || "-",
						});
					})
					.catch((error: unknown) =>
						Logger.warn("NvaCapability", "능력 프로브 실패", {
							error: String(error),
						}),
					);
			});
		},
		registerProjectApp: () =>
			isKioskDemo() ? Promise.resolve(null) : import("./apps/projects/index"),
		onProjectRegistrationFailure: (error) => {
			Logger.error("Main", "Built-in app registration failed", {
				error: String(error),
			});
		},
	});
}

void bootstrap().catch((error: unknown) => {
	Logger.error("Main", "Workspace bootstrap failed", { error: String(error) });
	const root = document.getElementById("root");
	if (!root) return;
	const alert = document.createElement("p");
	alert.setAttribute("role", "alert");
	alert.textContent =
		"Cannot read workspace selection. Check data home permissions and restart. / 작업 경로를 읽을 수 없습니다. 데이터 홈 권한을 확인하고 다시 시작하세요.";
	root.replaceChildren(alert);
});
