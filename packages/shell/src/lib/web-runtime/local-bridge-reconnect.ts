import { isKioskDemo } from "../kiosk-demo/flag";
import { getMobileBridgeTransportPolicy } from "../mobile/capacitor-runtime";
import { emitWebEvent } from "./event-bus";
import {
	clearLocalBridgeTokenIfCurrent,
	ensureAvailableLocalBridgeAdapter,
	getLocalBridgeTargetKey,
	getLocalBridgeToken,
	getLocalBridgeTokenGeneration,
	isRemoteWssRelayTargetKey,
	loadLocalBridgeConfig,
	probeLocalBridge,
} from "./local-bridge-client";
import {
	hydrateLocalBridgeRuntime,
	isLocalBridgeExplicitlyDeactivated,
} from "./agent-bridge";
import { getLocalBridgeAgent } from "./web-engine-select";
import { isLocalBridgeWebFsActive } from "./web-fs";

export interface ReconnectPersistedLocalBridgeOptions {
	fetchImpl?: typeof fetch;
	/** Local HTTP probe timeout (default 1500ms). */
	timeoutMs?: number;
}

const BOOT_RECONNECT_TIMEOUT_MS = 1_500;

let reconnectPromise: Promise<boolean> | null = null;

/**
 * Offline-safe boot reconnection for a persisted local bridge token.
 * - No token / kiosk / explicitly deactivated → `false` with zero network calls.
 * - Local HTTP mode: `/health` + authenticated `GET /v1/fs/list?path=` probe
 *   behind a 1500ms timeout. `401` clears the dead token; network errors,
 *   timeouts and 5xx keep the token and OPFS so Cloud/WebLLM boot is unaffected.
 * - Relay mode keeps the previous behavior (never force-offline).
 */
export function reconnectPersistedLocalBridgeOnBoot(
	opts: ReconnectPersistedLocalBridgeOptions = {},
): Promise<boolean> {
	if (reconnectPromise) return reconnectPromise;
	reconnectPromise = (async (): Promise<boolean> => {
		try {
			return await reconnectPersistedLocalBridgeOnce(opts);
		} finally {
			reconnectPromise = null;
		}
	})();
	return reconnectPromise;
}

async function reconnectPersistedLocalBridgeOnce(
	opts: ReconnectPersistedLocalBridgeOptions,
): Promise<boolean> {
	if (isKioskDemo()) return false;
	if (isLocalBridgeExplicitlyDeactivated()) return false;
	const cfg = loadLocalBridgeConfig();
	const startTargetKey = getLocalBridgeTargetKey(cfg);
	if (
		getMobileBridgeTransportPolicy().requireRemoteRelay &&
		!isRemoteWssRelayTargetKey(startTargetKey)
	) {
		return false;
	}
	const startTokenGen = getLocalBridgeTokenGeneration();
	const token = getLocalBridgeToken(startTargetKey);
	if (!token) return false;
	if (isLocalBridgeWebFsActive() && getLocalBridgeAgent()) return true;

	if (startTargetKey.startsWith("relay|")) {
		hydrateLocalBridgeRuntime(emitWebEvent);
		return true;
	}

	const isStillCurrent = (): boolean =>
		!isLocalBridgeExplicitlyDeactivated() &&
		getLocalBridgeTokenGeneration() === startTokenGen &&
		getLocalBridgeTargetKey(loadLocalBridgeConfig()) === startTargetKey &&
		getLocalBridgeToken(startTargetKey) === token;

	const fetchImpl = opts.fetchImpl ?? fetch;
	const timeoutMs = opts.timeoutMs ?? BOOT_RECONNECT_TIMEOUT_MS;
	const controller = new AbortController();
	const timer = setTimeout(() => controller.abort(), timeoutMs);
	try {
		const health = await probeLocalBridge(cfg.baseUrl, fetchImpl, {
			signal: controller.signal,
		});
		if (health?.ok !== true || !isStillCurrent()) return false;
		const root = cfg.baseUrl.trim().replace(/\/+$/, "");
		const res = await fetchImpl(`${root}/v1/fs/list?path=`, {
			method: "GET",
			headers: {
				Authorization: `Bearer ${token}`,
				Accept: "application/json",
			},
			signal: controller.signal,
		});
		if (res.status === 401) {
			if (isStillCurrent()) {
				clearLocalBridgeTokenIfCurrent({
					targetKey: startTargetKey,
					generation: startTokenGen,
					token,
				});
			}
			return false;
		}
		if (!res.ok || !isStillCurrent()) return false;
		hydrateLocalBridgeRuntime(emitWebEvent);
		// Fire-and-forget: switch away from an adapter that is no longer
		// installed on this device. Never blocks or fails boot.
		void ensureAvailableLocalBridgeAdapter({
			baseUrl: cfg.baseUrl,
			token,
			fetchImpl,
			shouldCommit: isStillCurrent,
		}).catch(() => {});
		return true;
	} catch {
		return false;
	} finally {
		clearTimeout(timer);
	}
}

/** 단위 시험이 single-flight 잠금을 버릴 때만 쓴다. */
export function resetLocalBridgeReconnectForTests(): void {
	reconnectPromise = null;
}
