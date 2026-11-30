import { LAB_GATEWAY_URL } from "../config";
import { Logger } from "../logger";
import type { VivariGuestLike } from "./vivari-codex-engine";
import type { VivariWorkspaceWriteApproval } from "./vivari-workspace-rpc";
import {
	createVivariGuestAppServer,
	type GuestVmLike,
} from "./vivari-guest-app-server";
import {
	loadVerifiedGuestAssets,
	type GuestAssetFetch,
} from "./vivari-guest-assets";
import { installVivariCodexEngine } from "./vivari-codex-wiring";

export interface VivariBootInput {
	indexUrl: string;
}

export type VivariBoot = (input: VivariBootInput) => Promise<GuestVmLike>;

export interface VivariSdkModule {
	Vivari?: {
		boot(options: {
			serviceWorkerUrl: false;
			compress: false;
		}): Promise<GuestVmLike>;
	};
}

export async function importVivariSdkWithRetry(
	indexUrl: string,
	importer: (url: string) => Promise<unknown> = (url) =>
		import(/* @vite-ignore */ url),
	now: () => number = Date.now,
): Promise<VivariSdkModule> {
	try {
		return (await importer(indexUrl)) as VivariSdkModule;
	} catch (firstErr) {
		const sep = indexUrl.includes("?") ? "&" : "?";
		const retryUrl = `${indexUrl}${sep}retry=${now()}`;
		Logger.debug("VivariCodex", "Retrying dynamic module import with cache-busted URL", {
			indexUrl,
			retryUrl,
			error: String(firstErr),
		});
		try {
			return (await importer(retryUrl)) as VivariSdkModule;
		} catch (retryErr) {
			throw Object.assign(
				new Error(
					`Failed to import Vivari SDK (${indexUrl}): ${retryErr instanceof Error ? retryErr.message : String(retryErr)}`,
				),
				{ cause: { firstErr, retryErr } },
			);
		}
	}
}

async function defaultBoot(input: VivariBootInput): Promise<GuestVmLike> {
	const sdk = await importVivariSdkWithRetry(input.indexUrl);
	if (!sdk.Vivari) throw new Error("vivari_codex_assets_missing");
	return sdk.Vivari.boot({ serviceWorkerUrl: false, compress: false });
}

function defaultIsolated(): boolean {
	return typeof crossOriginIsolated !== "undefined" && crossOriginIsolated;
}

async function readAll(stream: {
	getReader(): { read(): Promise<{ done: boolean; value?: string }> };
}): Promise<string> {
	const reader = stream.getReader();
	let text = "";
	for (;;) {
		const chunk = await reader.read();
		if (chunk.done) return text;
		text += chunk.value ?? "";
	}
}

function createVmGuest(getVm: () => Promise<GuestVmLike>): VivariGuestLike {
	return {
		async writeFile(path, data) {
			await (await getVm()).fs.writeFile(path, data);
		},
		async spawnNode(file) {
			const proc = await (await getVm()).spawn("node", [file]);
			const [stdout, exitCode] = await Promise.all([
				readAll(proc.stdout),
				proc.exit,
			]);
			return { exitCode, stdout, stderr: "" };
		},
	};
}

export interface InstallFromBuildDeps {
	fetchAsset?: GuestAssetFetch;
	base?: string;
	boot?: VivariBoot;
	isolated?: () => boolean;
	gateway?: string;
	authorizeWorkspaceWrite?: VivariWorkspaceWriteApproval;
	onGuestReady?: (pid: number) => void;
	target?: Window & typeof globalThis;
}

/**
 * 빌드에 실린 게스트 자산을 지문까지 검증한 뒤 엔진을 설치한다.
 * 자산 누락·지문 불일치, 교차 출처 격리 없음, 응답 경로 미설정이면 설치하지
 * 않고 각각 `vivari_codex_assets_missing`·`vivari_codex_isolation_required`·
 * `vivari_codex_responses_unconfigured` 로 실패한다(대역 대체 없음).
 * Vivari 는 설치가 아니라 첫 요청 때 기동한다.
 */
export async function installVivariCodexEngineFromBuild(
	deps?: InstallFromBuildDeps,
): Promise<ReturnType<typeof installVivariCodexEngine>> {
	const fetchAsset: GuestAssetFetch =
		deps?.fetchAsset ?? ((url) => fetch(url));
	const assets = await loadVerifiedGuestAssets({
		fetchAsset,
		base: deps?.base,
	});
	const isolated = deps?.isolated ?? defaultIsolated;
	if (!isolated()) throw new Error("vivari_codex_isolation_required");
	const gateway = (deps?.gateway ?? LAB_GATEWAY_URL).trim();
	if (!gateway) throw new Error("vivari_codex_responses_unconfigured");
	const boot = deps?.boot ?? defaultBoot;
	const bootVm = () => boot({ indexUrl: assets.vivariIndexUrl });
	let sharedVm: Promise<GuestVmLike> | null = null;
	const sharedGuestVm = () => {
		sharedVm ??= bootVm().catch((err) => {
			sharedVm = null;
			throw err;
		});
		return sharedVm;
	};
	return installVivariCodexEngine(
		{
			createWasmAppServer: (token) =>
				createVivariGuestAppServer({
					token,
					assets,
					getVm: bootVm,
					isolated,
					gateway,
					authorizeWorkspaceWrite: deps?.authorizeWorkspaceWrite,
					onGuestReady: deps?.onGuestReady,
				}),
			loadGuest: async () => createVmGuest(sharedGuestVm),
		},
		deps?.target,
	);
}
