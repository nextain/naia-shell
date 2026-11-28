import { getWebBasePath } from "./web-assets";
import type { VivariGuestLike } from "./vivari-codex-engine";
import {
	installVivariCodexEngine,
	type VivariCodexAssets,
} from "./vivari-codex-wiring";

/**
 * 제품 번들에 실리는 Codex WASM 하네스 경로.
 * `codex-rs/wasm-harness` 의 `scripts/build-browser-demo.sh` 로 빌드한
 * `browser-app-server.js` 를 정적 자산 `codex-wasm/` 아래에 둔다.
 * 번들이 없으면 설치는 `vivari_codex_assets_missing` 으로 실패하고
 * 엔진 선택기는 대역으로 폴백하지 않고 같은 오류를 낸다.
 */
export const VIVARI_CODEX_WASM_BUNDLE_PATH =
	"codex-wasm/browser-app-server.js";

export function resolveVivariCodexWasmUrl(baseOverride?: string): string {
	return `${getWebBasePath(baseOverride)}${VIVARI_CODEX_WASM_BUNDLE_PATH}`;
}

export interface VivariCodexWasmModule {
	createBrowserAppServer?: (token: string) => import("./vivari-codex-engine").CodexAppServerLike;
}

export type VivariCodexWasmImporter = (url: string) => Promise<unknown>;

let cachedWasmModule: VivariCodexWasmModule | null = null;

function defaultWasmImporter(url: string): Promise<unknown> {
	return import(/* @vite-ignore */ url);
}

/** WASM 번들을 한 번만 읽어 둔다. 없거나 공장 함수가 없으면 자산을 없다고 한다. */
export async function preloadVivariCodexWasmModule(
	importer: VivariCodexWasmImporter = defaultWasmImporter,
): Promise<VivariCodexWasmModule> {
	if (cachedWasmModule) return cachedWasmModule;
	let loaded: unknown;
	try {
		loaded = await importer(resolveVivariCodexWasmUrl());
	} catch {
		throw new Error("vivari_codex_assets_missing");
	}
	const module = loaded as VivariCodexWasmModule | null;
	if (!module || typeof module.createBrowserAppServer !== "function") {
		throw new Error("vivari_codex_assets_missing");
	}
	cachedWasmModule = module;
	return module;
}

/** 단위 시험이 모듈 캐시를 비울 때만 쓴다. */
export function resetVivariCodexWasmModuleForTests(): void {
	cachedWasmModule = null;
}

declare global {
	interface Window {
		__naiaVivariGuest?: VivariGuestLike;
	}
}

/**
 * 제품 자산 묶음: 미리 읽은 WASM 모듈 + 호스트가 꽂은 Vivari 손님 갈고리.
 * 손님 갈고리가 없으면 읽을 때 `vivari_codex_assets_missing` 을 던진다.
 */
export function createProductionVivariCodexAssets(deps?: {
	getGuest?: () => VivariGuestLike | null | undefined;
}): VivariCodexAssets {
	return {
		createWasmAppServer: (token: string) => {
			if (!cachedWasmModule?.createBrowserAppServer) {
				throw new Error("vivari_codex_assets_missing");
			}
			return cachedWasmModule.createBrowserAppServer(token);
		},
		loadGuest: async () => {
			const fromArg = deps?.getGuest?.() ?? null;
			const fromWindow =
				typeof window !== "undefined" ? (window.__naiaVivariGuest ?? null) : null;
			const guest = fromArg ?? fromWindow;
			if (!guest) throw new Error("vivari_codex_assets_missing");
			return guest;
		},
	};
}

/**
 * 빌드 번들로 엔진을 설치한다. 번들·손님이 없으면 설치하지 않고
 * `vivari_codex_assets_missing` 으로 실패한다(대역 대체 없음).
 */
export async function installVivariCodexEngineFromBuild(deps?: {
	importer?: VivariCodexWasmImporter;
	getGuest?: () => VivariGuestLike | null | undefined;
	target?: Window & typeof globalThis;
}): Promise<ReturnType<typeof installVivariCodexEngine>> {
	await preloadVivariCodexWasmModule(deps?.importer);
	return installVivariCodexEngine(
		createProductionVivariCodexAssets({ getGuest: deps?.getGuest }),
		deps?.target,
	);
}
