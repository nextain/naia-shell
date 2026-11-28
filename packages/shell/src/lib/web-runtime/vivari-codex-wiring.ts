import { loadConfig } from "../config";
import { emitWebEvent } from "./event-bus";
import {
	type CodexAppServerLike,
	type VivariCodexEngine,
	type VivariGuestLike,
	type VivariLoginSession,
	bindVivariCodexAuthLifecycle,
	createVivariCodexEngine,
	createVivariGuestExecutor,
} from "./vivari-codex-engine";
import { setVivariCodexBridge } from "./web-engine-select";
import { WEB_REMOTE_KEY_STORAGE_KEY } from "./web-auth";

export interface VivariCodexAssets {
	createWasmAppServer?: (token: string) => CodexAppServerLike;
	loadGuest?: () => Promise<VivariGuestLike>;
}

export function getWebLoginSession(): VivariLoginSession | null {
	if (typeof localStorage !== "undefined") {
		const token = localStorage.getItem(WEB_REMOTE_KEY_STORAGE_KEY)?.trim();
		if (token) return { token };
	}
	const configured = loadConfig()?.naiaKey?.trim();
	return configured ? { token: configured } : null;
}

export function installVivariCodexEngine(
	assets: VivariCodexAssets,
	target: Parameters<typeof bindVivariCodexAuthLifecycle>[1] = window,
): { engine: VivariCodexEngine; dispose: () => void } {
	const { createWasmAppServer, loadGuest } = assets;
	if (!createWasmAppServer || !loadGuest) {
		throw new Error("vivari_codex_assets_missing");
	}
	let guest: Promise<VivariGuestLike> | null = null;
	const engine = createVivariCodexEngine({
		origin: "wasm",
		createAppServer: createWasmAppServer,
		getSession: getWebLoginSession,
		emit: (event, payload) => emitWebEvent(event, payload),
		codeExecutor: async (requestJson) => {
			guest ??= loadGuest();
			return createVivariGuestExecutor({ guest: await guest })(requestJson);
		},
	});
	setVivariCodexBridge(engine);
	const unbind = bindVivariCodexAuthLifecycle(engine, target);
	return {
		engine,
		dispose: () => {
			unbind();
			setVivariCodexBridge(null);
		},
	};
}
