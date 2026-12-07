// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MANUAL_BRIDGE_RUN_CMD } from "../../components/LocalBridgeSettingsSection";
import {
	WEB_SUPPORTED_LLM_PROVIDER_IDS,
	listLlmProviders,
} from "../llm/registry";
import {
	setMasWebCoreForTests,
	setWebAssetsModeForTests,
	usesWebAgentCore,
} from "../web-runtime/web-assets";
import {
	forgetInstalledChatEngineForTests,
	selectWebChatEngine,
	syncWebChatEngineWithAuth,
	syncWebChatEngineWithStoredChoice,
} from "../web-runtime/web-chat-engine-choice";
import {
	getWebChatEngine,
	setLocalBridgeAgent,
	setVivariCodexBridge,
	setWebChatEngine,
} from "../web-runtime/web-engine-select";

const SHELL_SRC_DIR = resolve(__dirname, "../..");

function resetEngineState(): void {
	localStorage.clear();
	sessionStorage.clear();
	setLocalBridgeAgent(null);
	setVivariCodexBridge(null);
	forgetInstalledChatEngineForTests();
	setWebAssetsModeForTests(null);
	setMasWebCoreForTests(null);
	delete (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__;
}

describe("B-FIX-9B regressions ([R7-H3], [R7-H4], [R7-H5], [R7-M2], [R7-L1])", () => {
	beforeEach(() => {
		resetEngineState();
	});

	afterEach(() => {
		cleanup();
		vi.unstubAllEnvs();
		vi.restoreAllMocks();
		resetEngineState();
	});

	describe("[R7-H3] non-MAS Desktop local-bridge hydration without persisted token", () => {
		it("attempts sidecar auto-start & pairing instead of immediately wiping local-bridge to direct", async () => {
			setWebChatEngine("local-bridge");
			setWebAssetsModeForTests(false);
			setMasWebCoreForTests(false);
			(window as unknown as Record<string, unknown>).__TAURI_INTERNALS__ = {
				invoke: vi.fn(),
			};

			const autoStartDesktopBridge = vi.fn(async () => ({
				ok: true,
				baseUrl: "http://127.0.0.1:3940",
			}));
			const activateLocalBridge = vi.fn();

			const status = await syncWebChatEngineWithStoredChoice({
				hasLocalBridgeToken: () => false,
				autoStartDesktopBridge,
				activateLocalBridge,
			});

			expect(status).toBe("ready");
			expect(getWebChatEngine()).toBe("local-bridge");
			expect(autoStartDesktopBridge).toHaveBeenCalledTimes(1);
			expect(activateLocalBridge).toHaveBeenCalledWith({
				baseUrl: "http://127.0.0.1:3940",
			});
		});

		it("falls back to direct only when desktop sidecar auto-start/pair actually fails", async () => {
			setWebChatEngine("local-bridge");
			setWebAssetsModeForTests(false);
			setMasWebCoreForTests(false);
			(window as unknown as Record<string, unknown>).__TAURI_INTERNALS__ = {
				invoke: vi.fn(),
			};

			const autoStartDesktopBridge = vi.fn(async () => ({
				ok: false,
			}));
			const activateLocalBridge = vi.fn();

			const status = await syncWebChatEngineWithStoredChoice({
				hasLocalBridgeToken: () => false,
				autoStartDesktopBridge,
				activateLocalBridge,
			});

			expect(status).toBe("direct");
			expect(getWebChatEngine()).toBe("direct");
			expect(autoStartDesktopBridge).toHaveBeenCalledTimes(1);
			expect(activateLocalBridge).not.toHaveBeenCalled();
		});

		it("preserves local-bridge in syncWebChatEngineWithAuth on non-MAS Desktop via sidecar auto-start", async () => {
			setWebChatEngine("local-bridge");
			setWebAssetsModeForTests(false);
			setMasWebCoreForTests(false);
			(window as unknown as Record<string, unknown>).__TAURI_INTERNALS__ = {
				invoke: vi.fn(),
			};

			const autoStartDesktopBridge = vi.fn(async () => ({
				ok: true,
				baseUrl: "http://127.0.0.1:4123",
			}));
			const activateLocalBridge = vi.fn();
			const install = vi.fn(async () => ({ dispose: vi.fn() }));

			const status = await syncWebChatEngineWithAuth({
				install,
				resolveEngine: () => "direct",
				hasLocalBridgeToken: () => false,
				autoStartDesktopBridge,
				activateLocalBridge,
			});

			expect(status).toBe("ready");
			expect(getWebChatEngine()).toBe("local-bridge");
			expect(autoStartDesktopBridge).toHaveBeenCalledTimes(1);
			expect(activateLocalBridge).toHaveBeenCalledWith({
				baseUrl: "http://127.0.0.1:4123",
			});
			expect(install).not.toHaveBeenCalled();
		});

		it("does NOT attempt desktop sidecar auto-start in MAS or Web mode when token is missing", async () => {
			for (const mode of ["mas", "web"] as const) {
				resetEngineState();
				setWebChatEngine("local-bridge");
				(window as unknown as Record<string, unknown>).__TAURI_INTERNALS__ = {
					invoke: vi.fn(),
				};
				if (mode === "mas") {
					setWebAssetsModeForTests(false);
					setMasWebCoreForTests(true);
				} else {
					setWebAssetsModeForTests(true);
					setMasWebCoreForTests(false);
				}

				const autoStartDesktopBridge = vi.fn(async () => ({
					ok: true,
					baseUrl: "http://127.0.0.1:3940",
				}));

				const status = await syncWebChatEngineWithStoredChoice({
					hasLocalBridgeToken: () => false,
					autoStartDesktopBridge,
				});

				expect(status).toBe("direct");
				expect(getWebChatEngine()).toBe("direct");
				expect(autoStartDesktopBridge).not.toHaveBeenCalled();
			}
		});

		it("deduplicates concurrent auto-start calls and respects mid-flight switch to direct", async () => {
			setWebChatEngine("local-bridge");
			setWebAssetsModeForTests(false);
			setMasWebCoreForTests(false);
			(window as unknown as Record<string, unknown>).__TAURI_INTERNALS__ = {
				invoke: vi.fn(),
			};

			let resolveStart!: (val: { ok: boolean; baseUrl?: string }) => void;
			const autoStartDesktopBridge = vi.fn(
				() =>
					new Promise<{ ok: boolean; baseUrl?: string }>((resolvePromise) => {
						resolveStart = resolvePromise;
					}),
			);
			const activateLocalBridge = vi.fn();

			const p1 = syncWebChatEngineWithStoredChoice({
				hasLocalBridgeToken: () => false,
				autoStartDesktopBridge,
				activateLocalBridge,
			});
			const p2 = syncWebChatEngineWithAuth({
				resolveEngine: () => "direct",
				hasLocalBridgeToken: () => false,
				autoStartDesktopBridge,
				activateLocalBridge,
			});

			expect(autoStartDesktopBridge).toHaveBeenCalledTimes(1);
			// Engine stays local-bridge while pending
			expect(getWebChatEngine()).toBe("local-bridge");

			// User explicitly switches to direct while auto-start is in-flight
			await selectWebChatEngine("direct");
			expect(getWebChatEngine()).toBe("direct");

			resolveStart({ ok: true, baseUrl: "http://127.0.0.1:3940" });
			await Promise.all([p1, p2]);

			expect(activateLocalBridge).not.toHaveBeenCalled();
			expect(getWebChatEngine()).toBe("direct");
		});
	});

	describe("[R7-H4] MAS usesWebAgentCore() in registry, WebModelStatusBar, and SettingsTab", () => {
		it("filters listLlmProviders() to web-agent-core providers in MAS mode", () => {
			setWebAssetsModeForTests(false);
			setMasWebCoreForTests(false);
			const desktopIds = listLlmProviders().map((p) => p.id);
			expect(desktopIds).toContain("ollama");

			setMasWebCoreForTests(true);
			expect(usesWebAgentCore()).toBe(true);
			const masIds = listLlmProviders().map((p) => p.id);
			expect(masIds.length).toBeGreaterThan(0);
			for (const id of masIds) {
				expect(
					(WEB_SUPPORTED_LLM_PROVIDER_IDS as readonly string[]).includes(id),
				).toBe(true);
			}
			expect(masIds).not.toContain("ollama");
			expect(masIds).not.toContain("vllm");
			expect(masIds).not.toContain("codex");
			expect(masIds).not.toContain("claude-code-cli");
		});

		it("tracks live web-model-status in MAS production mode via useWebModelStatus", async () => {
			vi.stubEnv("MODE", "production");
			vi.stubEnv("VITE_NAIA_MAS_WEB_CORE", "1");
			vi.resetModules();

			const { useWebModelStatus } = await import(
				"../../components/WebModelStatusBar"
			);
			const { resetWebModelStatusForTests, setWebModelStatus } = await import(
				"../web-runtime/web-model-status"
			);
			resetWebModelStatusForTests();

			const { result } = renderHook(() => useWebModelStatus());
			expect(result.current.phase).toBe("checking");

			act(() => {
				setWebModelStatus({ phase: "loading", progress: 0.42 });
			});
			expect(result.current.phase).toBe("loading");
			expect(result.current.progress).toBe(0.42);
		});

		it("uses usesWebAgentCore() for applyWebMainModel gates in SettingsTab.tsx", () => {
			const src = readFileSync(
				resolve(SHELL_SRC_DIR, "components/SettingsTab.tsx"),
				"utf8",
			);
			expect(src).toMatch(
				/usesWebAgentCore\(\)\s*&&\s*id\s*!==\s*provider\s*&&\s*\(id\s*===\s*"webllm"\s*\|\|\s*provider\s*===\s*"webllm"\)/,
			);
			expect(src).toMatch(
				/if\s*\(usesWebAgentCore\(\)\s*&&\s*provider\s*===\s*"webllm"\s*&&\s*isWebLlmModelId\(nextModel\)\)/,
			);
			expect(src).not.toMatch(
				/if\s*\(isWebMode\(\)\s*&&\s*provider\s*===\s*"webllm"\s*&&\s*isWebLlmModelId\(nextModel\)\)/,
			);
		});
	});

	describe("[R7-H5] MAS browser app & host tool guard uses usesWebAgentCore()", () => {
		it("skips browser app startup skill registration under usesWebAgentCore() in App.tsx", () => {
			const appSrc = readFileSync(resolve(SHELL_SRC_DIR, "App.tsx"), "utf8");
			expect(appSrc).toContain(
				'if (usesWebAgentCore() && descriptor.id === "browser") continue;',
			);
			expect(appSrc).not.toContain(
				'if (isWebMode() && descriptor.id === "browser") continue;',
			);
		});

		it("blocks skill_browser_* and browser host tools under usesWebAgentCore() in ChatArea.tsx", () => {
			const chatSrc = readFileSync(
				resolve(SHELL_SRC_DIR, "components/ChatArea.tsx"),
				"utf8",
			);
			expect(chatSrc).toMatch(
				/usesWebAgentCore\(\)\s*&&\s*\(req\.toolName\.startsWith\("skill_browser_"\)/,
			);
			expect(chatSrc).not.toMatch(
				/isWebMode\(\)\s*&&\s*\(req\.toolName\.startsWith\("skill_browser_"\)/,
			);
		});
	});

	describe("[R7-M2] BgmPlayer uses usesWebAgentCore() instead of import.meta.env.MODE === 'web'", () => {
		it("has no import.meta.env.MODE === 'web' checks left in BgmPlayer.tsx", () => {
			const bgmSrc = readFileSync(
				resolve(SHELL_SRC_DIR, "components/BgmPlayer.tsx"),
				"utf8",
			);
			expect(bgmSrc).not.toContain('import.meta.env.MODE === "web"');
			expect(bgmSrc).toContain("if (usesWebAgentCore()) {");
			expect(bgmSrc).toMatch(
				/usesWebAgentCore\(\)\s*\?\s*searchWebYoutubeCatalog\(video\.id\)\[0\]/,
			);
		});
	});

	describe("[R7-L1] MANUAL_BRIDGE_RUN_CMD matches published npx command", () => {
		it("uses npx @nextain/naia-bridge instead of git clone + npm run build", () => {
			expect(MANUAL_BRIDGE_RUN_CMD).toBe("npx @nextain/naia-bridge");
			expect(MANUAL_BRIDGE_RUN_CMD).not.toContain("git clone");
			expect(MANUAL_BRIDGE_RUN_CMD).not.toContain("npm run build");
		});
	});
});
