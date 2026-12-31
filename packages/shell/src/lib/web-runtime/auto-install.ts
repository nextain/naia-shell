import { isKioskDemo } from "../kiosk-demo/flag";
import { loadConfig } from "../config";
import { isBrowserOnline } from "../mobile/embedded-boot";
import { isMobileOnDeviceLlmAllowed } from "../mobile/capacitor-runtime";
import { installWebRuntime } from "./install";
import { startWebModel } from "./model-start";
import { checkWebAdkStartup } from "./web-adk";
import {
	consumeWebAuthCallbackFromLocation,
	isWebAuthenticated,
	isWebLoginRequired,
	syncWebAuthFromPortalSession,
} from "./web-auth";
import { isDesktopWebCore, isWebMode } from "./web-assets";
import { registerWebLlmProvider } from "./llm-provider";
import { getWebFs, type WebFs } from "./web-fs";
import { setWebAdkStatus } from "./web-adk-status";
import { Logger } from "../logger";
import { webAdkOpfsPath } from "./web-adk-path";
import { isWebLlmModelId, WEB_LLM_MODEL_PREF_KEY } from "./webllm-model";
import { readNavigatorGpu } from "./webgpu-check";

export interface BootWebRuntimeDeps {
	installRuntime?: () => void;
	consumeAuthCallback?: () => Promise<unknown>;
	syncPortalSession?: () => Promise<unknown>;
	checkAdkStartup?: () => Promise<unknown>;
	isLoginRequired?: () => boolean;
	isAuthenticated?: () => boolean;
	startModel?: () => Promise<void>;
	subscribeAuthChanged?: (onAuthChanged: () => void) => () => void;
	isOnline?: () => boolean;
	allowOnDeviceLlm?: () => boolean;
}

/** Cleanup for the deferred offline-boot bridge `"online"` listener (re-entry safe). */
let clearDeferredOnlineBridgeListener: (() => void) | null = null;

function clearDeferredOnlineBridgeListenerForBoot(): void {
	try {
		clearDeferredOnlineBridgeListener?.();
	} catch {
		// Never block boot on listener cleanup.
	}
	clearDeferredOnlineBridgeListener = null;
}

/** Unit tests use this to drop a deferred `"online"` listener without booting. */
export function resetDeferredOnlineBridgeListenerForTests(): void {
	clearDeferredOnlineBridgeListenerForBoot();
}

/**
 * Bridge-first boot pairing / reconnect logic shared by the online-immediate
 * path and the offline-deferred `"online"` path.
 */
async function runBridgeBootPairing(): Promise<void> {
	try {
		const { hasPendingLocalBridgeHashDiscovery } = await import(
			"./local-bridge-hash"
		);
		if (hasPendingLocalBridgeHashDiscovery()) {
			const { runPendingLocalBridgeAutoPair } = await import(
				"./local-bridge-autopair"
			);
			const paired = await runPendingLocalBridgeAutoPair();
			if (paired) {
				try {
					const { useAppStore } = await import("../../stores/app");
					useAppStore.getState().openSettingsTab("brain");
				} catch {
					// Never block boot if store unavailable in isolated unit tests
				}
			} else {
				const { reconnectPersistedLocalBridgeOnBoot } = await import(
					"./local-bridge-reconnect"
				);
				await reconnectPersistedLocalBridgeOnBoot();
			}
		} else {
			const { reconnectPersistedLocalBridgeOnBoot } = await import(
				"./local-bridge-reconnect"
			);
			await reconnectPersistedLocalBridgeOnBoot();
		}
	} catch {
		// Boot must never fail because the optional bridge path failed.
	}
}

/** Workspace config is authoritative after cache loss or an interrupted hydration. */
export async function readWebBootSelection(fs: Pick<WebFs, "readText">): Promise<{ provider?: string; model?: string } | null> {
		const raw = await fs.readText(webAdkOpfsPath("naia-settings/config.json"));
		if (!raw) return null;
		const cfg = JSON.parse(raw) as { provider?: unknown; model?: unknown; llmRoles?: { main?: { provider?: unknown; model?: unknown } } };
		const role = cfg.llmRoles?.main;
		const provider = role?.provider ?? cfg.provider;
		const model = role?.model ?? cfg.model;
		if (typeof provider !== "string" || !provider.trim()) throw new Error("workspace provider missing");
		return { provider, model: typeof model === "string" ? model : undefined };
}

/**
 * 웹판 부팅 순서:
 * 1) 웹 런타임 설치 → 2) `/auth/callback` 콜백 먼저 소비 → 3) OPFS ADK 시드 확인
 * 4) 로그인 문이 켜져 있고 아직 미로그인이면 모델 시작을 보류하고, 로그인 완료 이벤트 뒤에 시작한다.
 *    로그인 문이 꺼진 빌드(`VITE_NAIA_WEB_LOGIN_REQUIRED=0`)이거나 이미 로그인 상태면 즉시 시작한다.
 */
export async function bootWebRuntimeAndModel(
	deps?: BootWebRuntimeDeps,
): Promise<{ startedImmediately: boolean }> {
	const checkOnline = deps?.isOnline ?? (() => isBrowserOnline());
	const onlineAtBoot = checkOnline();
	clearDeferredOnlineBridgeListenerForBoot();
	// Bridge-first boot: a loopback deep-link auto-pairs before any stale
	// bridge probe, otherwise a persisted token reconnects offline-safely.
	// Runs before checkAdk()/readWebBootSelection(). While offline the pending
	// discovery is preserved (zero bridge network requests) and deferred to a
	// one-shot `window` "online" listener so returning online auto-pairs.
	if (onlineAtBoot) {
		await runBridgeBootPairing();
	} else if (typeof window !== "undefined") {
		try {
			const { hasPendingLocalBridgeHashDiscovery } = await import(
				"./local-bridge-hash"
			);
			if (hasPendingLocalBridgeHashDiscovery()) {
				const onOnline = (): void => {
					window.removeEventListener("online", onOnline);
					clearDeferredOnlineBridgeListener = null;
					void runBridgeBootPairing().catch(() => {});
				};
				window.addEventListener("online", onOnline);
				clearDeferredOnlineBridgeListener = () => {
					window.removeEventListener("online", onOnline);
				};
			}
		} catch {
			// Boot must never fail because the optional bridge path failed.
		}
	}
	const install = deps?.installRuntime ?? installWebRuntime;
	const consumeCallback =
		deps?.consumeAuthCallback ?? (() => consumeWebAuthCallbackFromLocation());
	const checkAdk =
		deps?.checkAdkStartup ??
		(() =>
			checkWebAdkStartup({
				fs: getWebFs(),
				isOnline: onlineAtBoot,
			}));
	const loginRequired = deps?.isLoginRequired ?? (() => isWebLoginRequired());
	const authenticated = deps?.isAuthenticated ?? (() => isWebAuthenticated());
	const canRunOnDeviceLlm =
		deps?.allowOnDeviceLlm ?? (() => isMobileOnDeviceLlmAllowed());
	const launchModel =
		deps?.startModel ??
		(async () => {
			const selection = await readWebBootSelection(getWebFs());
			let storage: Storage | null = null;
			try {
				storage = window.localStorage;
			} catch {
				storage = null;
			}
			// 에이전트 브리지는 모델 시작 때만 필요하므로 첫 번들 밖에 둔다.
			const { getStartableAgentBridge } = await import("./agent-bridge");
			const cachedProvider = loadConfig()?.provider;
			const effectiveProvider = selection?.provider ?? cachedProvider;
			if (
				isKioskDemo() ||
				!canRunOnDeviceLlm() ||
				effectiveProvider !== "webllm" ||
				(isWebAuthenticated() && cachedProvider === "nextain")
			) {
				getStartableAgentBridge().start({ model: null });
				return Promise.resolve();
			}
			const savedModel = selection?.provider === "webllm" && isWebLlmModelId(selection.model) ? selection.model : undefined;
			return startWebModel({
				gpu: readNavigatorGpu(),
				storage: savedModel ? { getItem: (key) => key === WEB_LLM_MODEL_PREF_KEY ? savedModel : storage?.getItem(key) ?? null } : storage,
				engineKind: import.meta.env.VITE_NAIA_WEB_LLM,
				buildModel: import.meta.env.VITE_NAIA_WEB_LLM_MODEL,
				bridge: getStartableAgentBridge(),
			});
		});
	const subscribeAuth =
		deps?.subscribeAuthChanged ??
		((cb: () => void) => {
			if (typeof window === "undefined") return () => {};
			window.addEventListener("naia-web-auth-changed", cb);
			return () => window.removeEventListener("naia-web-auth-changed", cb);
		});

	if (!isDesktopWebCore()) {
		install();
	}
	await consumeCallback();
	if (!authenticated() && isWebMode() && !isKioskDemo() && checkOnline()) {
		const syncPortal =
			deps?.syncPortalSession ?? (() => syncWebAuthFromPortalSession());
		await syncPortal();
	}
	const adkCheck = isKioskDemo() ? checkAdk().then(async (result) => {
		const { seedKioskKnowledge } = await import("../kiosk-demo/knowledge");
		await seedKioskKnowledge(getWebFs());
		return result;
	}) : checkAdk();

	let modelLaunched = false;
	const tryStartModel = (): boolean => {
		if (modelLaunched) return false;
		if (!loginRequired() || authenticated()) {
			modelLaunched = true;
			void adkCheck.then(launchModel).catch((error: unknown) => {
				Logger.error("WebRuntime", "Unable to read workspace configuration", { error: String(error) });
				setWebAdkStatus({ phase: "error", reason: "workspace_config_unavailable" });
			});
			return true;
		}
		return false;
	};

	if (tryStartModel()) {
		return { startedImmediately: true };
	}

	const unsubscribe = subscribeAuth(() => {
		if (tryStartModel()) {
			unsubscribe();
		}
	});
	return { startedImmediately: false };
}

let masWorkerStarted = false;

/**
 * MAS App Sandbox (`VITE_NAIA_MAS_WEB_CORE=1`) non-hijacking agent worker boot.
 * Keeps native `window.__TAURI_INTERNALS__` completely intact (NEVER calls `installWebRuntime`)
 * and boots only the in-webview Web+Bridge agent worker (plus WebLLM registration when selected).
 */
export async function ensureMasAgentWorkerStarted(): Promise<{
	started: boolean;
}> {
	if (masWorkerStarted) {
		const { syncMasAdkSnapshotToWorker } = await import("./agent-bridge");
		await syncMasAdkSnapshotToWorker().catch(() => null);
		return { started: true };
	}
	masWorkerStarted = true;
	if (!isKioskDemo()) {
		registerWebLlmProvider();
	}
	const { getStartableAgentBridge, syncMasAdkSnapshotToWorker } = await import(
		"./agent-bridge"
	);
	const cached = loadConfig();
	const effectiveProvider = cached?.provider;
	if (isKioskDemo() || effectiveProvider !== "webllm") {
		getStartableAgentBridge().start({ model: null });
		await syncMasAdkSnapshotToWorker().catch(() => null);
		return { started: true };
	}
	let storage: Storage | null = null;
	try {
		storage = window.localStorage;
	} catch {
		storage = null;
	}
	const savedModel = isWebLlmModelId(cached?.model) ? cached?.model : undefined;
	await startWebModel({
		gpu: readNavigatorGpu(),
		storage: savedModel
			? {
					getItem: (key) =>
						key === WEB_LLM_MODEL_PREF_KEY
							? savedModel
							: (storage?.getItem(key) ?? null),
				}
			: storage,
		engineKind: import.meta.env.VITE_NAIA_WEB_LLM,
		buildModel: import.meta.env.VITE_NAIA_WEB_LLM_MODEL,
		bridge: getStartableAgentBridge(),
	});
	await syncMasAdkSnapshotToWorker().catch(() => null);
	return { started: true };
}

export function resetMasAgentWorkerStartedForTests(): void {
	masWorkerStarted = false;
}
