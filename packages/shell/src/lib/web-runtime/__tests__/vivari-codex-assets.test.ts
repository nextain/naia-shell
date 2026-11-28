// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import {
	VIVARI_CODEX_WASM_BUNDLE_PATH,
	createProductionVivariCodexAssets,
	installVivariCodexEngineFromBuild,
	preloadVivariCodexWasmModule,
	resetVivariCodexWasmModuleForTests,
	resolveVivariCodexWasmUrl,
} from "../vivari-codex-assets";
import { getVivariCodexBridge, setVivariCodexBridge } from "../web-engine-select";
import { WEB_REMOTE_KEY_STORAGE_KEY } from "../web-auth";
import type { CodexAppServerLike } from "../vivari-codex-engine";

function makeServer(): CodexAppServerLike {
	return {
		async request(req) {
			if (req.method === "thread/start") return { thread: { id: "th1" } };
			if (req.method === "turn/start") return { turn: { id: "tu1" } };
			return {};
		},
		setEventHandler() {},
		setSessionOptions() {},
		set_code_executor() {},
		free() {},
	};
}

describe("vivari codex production assets", () => {
	it("points at the documented wasm harness bundle path", () => {
		expect(VIVARI_CODEX_WASM_BUNDLE_PATH).toBe(
			"codex-wasm/browser-app-server.js",
		);
		expect(resolveVivariCodexWasmUrl("/")).toBe(
			"/codex-wasm/browser-app-server.js",
		);
		expect(resolveVivariCodexWasmUrl("/app/")).toBe(
			"/app/codex-wasm/browser-app-server.js",
		);
	});

	it("preloads the wasm module once and reuses it", async () => {
		resetVivariCodexWasmModuleForTests();
		const importer = vi.fn(async () => ({
			createBrowserAppServer: () => makeServer(),
		}));
		await preloadVivariCodexWasmModule(importer);
		await preloadVivariCodexWasmModule(importer);
		expect(importer).toHaveBeenCalledTimes(1);
		resetVivariCodexWasmModuleForTests();
	});

	it("reports missing assets when the bundle cannot load", async () => {
		resetVivariCodexWasmModuleForTests();
		await expect(
			preloadVivariCodexWasmModule(async () => {
				throw new Error("404");
			}),
		).rejects.toThrow(/vivari_codex_assets_missing/);
		resetVivariCodexWasmModuleForTests();
	});

	it("reports missing assets when the bundle lacks the factory", async () => {
		resetVivariCodexWasmModuleForTests();
		await expect(preloadVivariCodexWasmModule(async () => ({}))).rejects.toThrow(
			/vivari_codex_assets_missing/,
		);
		resetVivariCodexWasmModuleForTests();
	});

	it("builds assets from the preloaded module and the host guest hook", async () => {
		resetVivariCodexWasmModuleForTests();
		const tokens: string[] = [];
		await preloadVivariCodexWasmModule(async () => ({
			createBrowserAppServer: (token: string) => {
				tokens.push(token);
				return makeServer();
			},
		}));
		const guestHook = {
			writeFile: async () => {},
			spawnNode: async () => ({ exitCode: 0, stdout: "", stderr: "" }),
		};
		const assets = createProductionVivariCodexAssets({
			getGuest: () => guestHook,
		});
		assets.createWasmAppServer?.("tok-9");
		expect(tokens).toEqual(["tok-9"]);
		await expect(assets.loadGuest?.()).resolves.toBe(guestHook);
		resetVivariCodexWasmModuleForTests();
	});

	it("throws missing assets when the host guest hook is absent", async () => {
		resetVivariCodexWasmModuleForTests();
		await preloadVivariCodexWasmModule(async () => ({
			createBrowserAppServer: () => makeServer(),
		}));
		const assets = createProductionVivariCodexAssets({
			getGuest: () => null,
		});
		await expect(assets.loadGuest?.()).rejects.toThrow(
			/vivari_codex_assets_missing/,
		);
		resetVivariCodexWasmModuleForTests();
	});

	it("installs the engine from the build bundle and cleans up", async () => {
		resetVivariCodexWasmModuleForTests();
		setVivariCodexBridge(null);
		localStorage.setItem(WEB_REMOTE_KEY_STORAGE_KEY, "login-key-1234567890");
		const guestHook = {
			writeFile: async () => {},
			spawnNode: async () => ({ exitCode: 0, stdout: "", stderr: "" }),
		};
		try {
			const installed = await installVivariCodexEngineFromBuild({
				importer: async () => ({
					createBrowserAppServer: () => makeServer(),
				}),
				getGuest: () => guestHook,
			});
			expect(getVivariCodexBridge()).toBe(installed.engine);
			installed.dispose();
			expect(getVivariCodexBridge()).toBeNull();
		} finally {
			localStorage.removeItem(WEB_REMOTE_KEY_STORAGE_KEY);
			setVivariCodexBridge(null);
			resetVivariCodexWasmModuleForTests();
		}
	});

	it("rejects install-from-build when the bundle is absent", async () => {
		resetVivariCodexWasmModuleForTests();
		await expect(
			installVivariCodexEngineFromBuild({
				importer: async () => {
					throw new Error("404");
				},
				getGuest: () => null,
			}),
		).rejects.toThrow(/vivari_codex_assets_missing/);
		resetVivariCodexWasmModuleForTests();
	});
});
