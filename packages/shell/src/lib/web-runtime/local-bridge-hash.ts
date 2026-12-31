/**
 * Zero-dependency `#naia-bridge?...` deep-link hash discovery leaf module.
 * Split out of `local-bridge-client.ts` so the boot entry chunk (`main.tsx`)
 * never pulls the 67 KB bridge client into the initial bundle.
 */

export interface LocalBridgeHashDiscovery {
	relayUrl?: string;
	bridgeId?: string;
	pairingCode?: string;
	/** Strictly validated loopback HTTP base URL (`http://127.0.0.1:port`). */
	baseUrl?: string;
}

/**
 * Strictly validates a loopback HTTP `url` deep-link parameter.
 * Accepts only `http:` URLs on `127.0.0.1` / `localhost` / `[::1]` with an
 * empty path, no credentials / query / fragment, and an unset or 1..65535 port.
 */
export function parseLoopbackBridgeBaseUrl(raw: string | null | undefined): string | undefined {
	const candidate = typeof raw === "string" ? raw.trim() : "";
	if (!candidate) return undefined;
	let parsed: URL;
	try {
		parsed = new URL(candidate);
	} catch {
		return undefined;
	}
	if (parsed.protocol !== "http:") return undefined;
	const host = parsed.hostname.toLowerCase();
	if (host !== "127.0.0.1" && host !== "localhost" && host !== "[::1]") {
		return undefined;
	}
	if (parsed.username || parsed.password || parsed.search || parsed.hash) {
		return undefined;
	}
	if (parsed.pathname !== "" && parsed.pathname !== "/") return undefined;
	if (parsed.port) {
		const port = Number(parsed.port);
		if (!Number.isInteger(port) || port < 1 || port > 65535) return undefined;
	}
	return `${parsed.protocol}//${parsed.host}`;
}

const TRUSTED_OFFICIAL_RELAY_HOSTS = new Set<string>([
	"api.naia.land",
	"api-dev.naia.land",
]);

/**
 * Returns true only for trusted official Naia relay endpoints (`wss://api.naia.land`,
 * `wss://api-dev.naia.land`) or loopback `ws://127.0.0.1:*` / `ws://localhost:*`
 * used in local/automated tests. Rejects arbitrary third-party relay origins to
 * prevent remote-bridge hijacking from untrusted deep-links.
 */
export function isTrustedAutoPairRelayUrl(
	raw: string | null | undefined,
): boolean {
	const candidate = typeof raw === "string" ? raw.trim() : "";
	if (!candidate) return false;
	let parsed: URL;
	try {
		parsed = new URL(candidate);
	} catch {
		return false;
	}
	if (parsed.username || parsed.password || parsed.search || parsed.hash) {
		return false;
	}
	const host = parsed.hostname.toLowerCase();
	if (parsed.protocol === "wss:") {
		if (!TRUSTED_OFFICIAL_RELAY_HOSTS.has(host)) return false;
		if (parsed.port && parsed.port !== "443") return false;
		return true;
	}
	if (parsed.protocol === "ws:") {
		return host === "127.0.0.1" || host === "localhost" || host === "[::1]";
	}
	return false;
}

let pendingHashDiscovery: LocalBridgeHashDiscovery | null = null;

function parseAndScrubLocalBridgeHash(
	win?: Window,
): LocalBridgeHashDiscovery | null {
	const targetWin = win ?? (typeof window !== "undefined" ? window : undefined);
	if (!targetWin?.location) return null;
	const rawHash = targetWin.location.hash ?? "";
	if (!rawHash || rawHash === "#") return null;

	let paramString = rawHash.startsWith("#") ? rawHash.slice(1) : rawHash;
	if (!paramString) return null;

	const qIdx = paramString.indexOf("?");
	if (qIdx >= 0) {
		paramString = paramString.slice(qIdx + 1);
	}
	if (!paramString || !paramString.includes("=")) return null;

	const params = new URLSearchParams(paramString);
	const rawRelay = params.get("relay")?.trim();
	const rawBridge = params.get("bridge")?.trim();
	const rawCode = params.get("code")?.trim();
	const rawUrl = params.get("url")?.trim();

	const relayUrl =
		rawRelay && /^wss?:\/\//i.test(rawRelay) ? rawRelay : undefined;
	const bridgeId = rawBridge && rawBridge.length > 0 ? rawBridge : undefined;
	const pairingCode = rawCode && rawCode.length > 0 ? rawCode : undefined;
	const baseUrl = parseLoopbackBridgeBaseUrl(rawUrl);

	if (!relayUrl && !bridgeId && !pairingCode && !baseUrl) {
		return null;
	}

	try {
		targetWin.history?.replaceState?.(
			null,
			"",
			`${targetWin.location.pathname ?? ""}${targetWin.location.search ?? ""}`,
		);
	} catch {
		// ignore restricted history environments
	}

	return {
		...(relayUrl ? { relayUrl } : {}),
		...(bridgeId ? { bridgeId } : {}),
		...(pairingCode ? { pairingCode } : {}),
		...(baseUrl ? { baseUrl } : {}),
	};
}

/**
 * App bootstrap 최상단(네트워크 요청·워커 기동 이전)에 호출하여
 * `#relay`/`#bridge`/`#code=`/`#url=` 해시를 즉시 `history.replaceState`로 제거하고
 * 인메모리 슬롯에만 일시 보관한다.
 */
export function bootstrapLocalBridgeHashDiscovery(
	win?: Window,
): LocalBridgeHashDiscovery | null {
	const discovered = parseAndScrubLocalBridgeHash(win);
	if (discovered) {
		pendingHashDiscovery = discovered;
	}
	return discovered;
}

/** Boot-time captured hash discovery가 대기 중인지 확인한다(소비하지 않음). */
export function hasPendingLocalBridgeHashDiscovery(): boolean {
	return pendingHashDiscovery !== null;
}

/** 대기 중인 discovery를 소비하지 않고 들여다본다. */
export function peekPendingLocalBridgeHashDiscovery(): LocalBridgeHashDiscovery | null {
	return pendingHashDiscovery;
}

/** Boot 시 캡처된 인메모리 해시 디스커버리를 꺼내고 슬롯을 비운다. */
export function takePendingLocalBridgeHashDiscovery(): LocalBridgeHashDiscovery | null {
	const cached = pendingHashDiscovery;
	pendingHashDiscovery = null;
	return cached;
}

/**
 * URL `#fragment` 딥링크를 파싱·스크럽하며, 라이브 해시가 이미 부트 시
 * 스크럽된 경우 인메모리 대기 슬롯에서 회수한다.
 */
export function consumeLocalBridgeHashDiscovery(
	win?: Window,
): LocalBridgeHashDiscovery | null {
	const live = parseAndScrubLocalBridgeHash(win);
	if (live) {
		pendingHashDiscovery = null;
		return live;
	}
	return takePendingLocalBridgeHashDiscovery();
}

/** 단위 시험이 인메모리 슬롯을 버릴 때만 쓴다. */
export function resetPendingLocalBridgeHashDiscoveryForTests(): void {
	pendingHashDiscovery = null;
}
