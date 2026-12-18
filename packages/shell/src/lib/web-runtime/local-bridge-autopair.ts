import { isKioskDemo } from "../kiosk-demo/flag";
import {
	activateLocalBridgeEngine,
	type ActivateLocalBridgeOptions,
} from "./local-bridge-lifecycle";
import {
	ensureAvailableLocalBridgeAdapter,
	hasSavedLocalBridgeConfig,
	loadLocalBridgeConfig,
	pairLocalBridge,
	saveLocalBridgeConfig,
} from "./local-bridge-client";
import {
	consumeLocalBridgeHashDiscovery,
	peekPendingLocalBridgeHashDiscovery,
} from "./local-bridge-hash";

export interface PendingLocalBridgeAutoPairOptions {
	fetchImpl?: typeof fetch;
	activateOptions?: Omit<ActivateLocalBridgeOptions, "baseUrl">;
}

let autoPairPromise: Promise<boolean> | null = null;

/**
 * Boot-time loopback-HTTP deep-link auto pairing (`#naia-bridge?url=...&code=...`).
 * Module-level single-flight: React 18 `<StrictMode>` double-invocation consumes
 * the one-shot pairing code exactly once. Relay deep-links are never consumed
 * here (settings-screen prefill only) to block remote-bridge hijacking.
 */
export function runPendingLocalBridgeAutoPair(
	opts: PendingLocalBridgeAutoPairOptions = {},
): Promise<boolean> {
	if (autoPairPromise) return autoPairPromise;
	autoPairPromise = (async (): Promise<boolean> => {
		try {
			return await runPendingLocalBridgeAutoPairOnce(opts);
		} finally {
			autoPairPromise = null;
		}
	})();
	return autoPairPromise;
}

async function runPendingLocalBridgeAutoPairOnce(
	opts: PendingLocalBridgeAutoPairOptions,
): Promise<boolean> {
	if (isKioskDemo()) return false;
	const peeked = peekPendingLocalBridgeHashDiscovery();
	if (
		!peeked?.baseUrl ||
		!peeked.pairingCode ||
		!/^\d{6}$/.test(peeked.pairingCode) ||
		peeked.relayUrl
	) {
		return false;
	}
	const discovered = consumeLocalBridgeHashDiscovery();
	if (
		!discovered?.baseUrl ||
		!discovered.pairingCode ||
		!/^\d{6}$/.test(discovered.pairingCode) ||
		discovered.relayUrl
	) {
		return false;
	}
	const { baseUrl, pairingCode } = discovered;
	let res: Awaited<ReturnType<typeof pairLocalBridge>>;
	try {
		res = await pairLocalBridge(baseUrl, pairingCode, {
			persistToken: true,
			transportMode: "http",
			...(opts.fetchImpl ? { fetchImpl: opts.fetchImpl } : {}),
		});
	} catch {
		return false;
	}
	// Never clobber a working config with an expired/forged link.
	if (res.ok !== true) return false;
	// No saved config = first pairing: the adapter is still the built-in
	// default, not a user choice, so the market-share order may replace it.
	const hadSavedConfig = hasSavedLocalBridgeConfig();
	saveLocalBridgeConfig({
		...loadLocalBridgeConfig(),
		transportMode: "http",
		baseUrl,
		persistToken: true,
	});
	try {
		// Saves the fallback adapter itself; a failed probe never breaks pairing.
		await ensureAvailableLocalBridgeAdapter({
			baseUrl,
			...(opts.fetchImpl ? { fetchImpl: opts.fetchImpl } : {}),
			preferPriorityOrder: !hadSavedConfig,
		});
	} catch {
		// keep the paired config as is
	}
	activateLocalBridgeEngine({ ...opts.activateOptions, baseUrl });
	return true;
}

/** 단위 시험이 single-flight 잠금을 버릴 때만 쓴다. */
export function resetLocalBridgeAutoPairForTests(): void {
	autoPairPromise = null;
}
