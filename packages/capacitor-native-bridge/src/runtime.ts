import type {
	CapacitorBackButtonEvent,
	CapacitorListenerHandle,
	CapacitorPlatform,
	CapacitorWindowLike,
	MobileBridgeTransportPolicy,
} from "./types.js";

export const DEFAULT_MOBILE_OAUTH_CALLBACK_URL =
	"land.naia.app://auth/callback" as const;

const OAUTH_CALLBACK_URL_RE = /^[a-z][a-z0-9+.-]*:\/\/auth\/callback$/;

export const UNSET_WINDOW = Symbol("unset-window");

export function resolveTargetWindow(
	win: CapacitorWindowLike | typeof UNSET_WINDOW,
): CapacitorWindowLike {
	if (win !== UNSET_WINDOW) {
		return win;
	}
	const maybeGlobal = globalThis as { window?: CapacitorWindowLike };
	return typeof maybeGlobal.window !== "undefined"
		? maybeGlobal.window
		: undefined;
}

/**
 * Safely detects whether code is executing inside a Capacitor native WebView.
 * Never throws in web, desktop Tauri, or SSR environments.
 */
export function isCapacitorNativeRuntime(
	win: CapacitorWindowLike | typeof UNSET_WINDOW = UNSET_WINDOW,
): boolean {
	const target = resolveTargetWindow(win);
	const isNativePlatform = target?.Capacitor?.isNativePlatform;
	if (typeof isNativePlatform !== "function") {
		return false;
	}
	try {
		return isNativePlatform.call(target?.Capacitor) === true;
	} catch {
		return false;
	}
}

/**
 * Returns the normalized Capacitor platform ("android" | "ios" | "web").
 * Never throws; defaults to "web" outside native Capacitor runtimes.
 */
export function getCapacitorPlatform(
	win: CapacitorWindowLike | typeof UNSET_WINDOW = UNSET_WINDOW,
): CapacitorPlatform {
	const target = resolveTargetWindow(win);
	const getPlatform = target?.Capacitor?.getPlatform;
	if (typeof getPlatform !== "function") {
		return "web";
	}
	try {
		const raw = getPlatform.call(target?.Capacitor);
		if (raw === "android" || raw === "ios" || raw === "web") {
			return raw;
		}
		return "web";
	} catch {
		return "web";
	}
}

/**
 * Returns the naia-bridge transport policy for the active runtime.
 *
 * In Capacitor native mobile runtimes, spawning a local loopback (127.0.0.1)
 * sidecar is disabled and remote WSS relay pairing is required. Desktop/web
 * runtimes preserve existing local loopback behavior.
 */
export function getMobileBridgeTransportPolicy(
	win: CapacitorWindowLike | typeof UNSET_WINDOW = UNSET_WINDOW,
): MobileBridgeTransportPolicy {
	if (isCapacitorNativeRuntime(win)) {
		return {
			allowLocalLoopbackSidecar: false,
			requireRemoteRelay: true,
		};
	}
	return {
		allowLocalLoopbackSidecar: true,
		requireRemoteRelay: false,
	};
}

/**
 * Validates custom native OAuth callback URL format (`<scheme>://auth/callback`).
 */
export function validateOAuthCallbackUrl(oauthCallbackUrl: string): string {
	if (typeof oauthCallbackUrl !== "string") {
		throw new Error(
			"Invalid OAuth callback URL: expected <scheme>://auth/callback",
		);
	}
	const trimmed = oauthCallbackUrl.trim();
	if (!OAUTH_CALLBACK_URL_RE.test(trimmed)) {
		throw new Error(
			`Invalid OAuth callback URL "${oauthCallbackUrl}": must match ^[a-z][a-z0-9+.-]*://auth/callback$`,
		);
	}
	return trimmed;
}

/**
 * Resolves the OAuth redirect callback URL with fail-closed validation.
 *
 * - Native Capacitor runtime: validates `oauthCallbackUrl` (defaulting to
 *   `land.naia.app://auth/callback`) against `^[a-z][a-z0-9+.-]*://auth/callback$`.
 * - Non-native runtime: requires a valid `https:` origin without embedded
 *   credentials and returns `${parsed.origin}/auth/callback`. Non-HTTPS or
 *   arbitrary schemes throw fail-closed.
 */
export function resolveMobileOAuthRedirectUrl(
	origin: string,
	isNative: boolean,
	oauthCallbackUrl?: string,
): string {
	if (oauthCallbackUrl !== undefined) {
		validateOAuthCallbackUrl(oauthCallbackUrl);
	}
	if (isNative) {
		return validateOAuthCallbackUrl(
			oauthCallbackUrl ?? DEFAULT_MOBILE_OAUTH_CALLBACK_URL,
		);
	}
	if (typeof origin !== "string" || origin.trim().length === 0) {
		throw new Error("Invalid OAuth redirect origin: HTTPS origin is required");
	}
	let parsed: URL;
	try {
		parsed = new URL(origin.trim());
	} catch {
		throw new Error("Invalid OAuth redirect origin: malformed URL");
	}
	if (parsed.protocol !== "https:") {
		throw new Error(
			`Blocked non-HTTPS OAuth redirect origin scheme: ${parsed.protocol}`,
		);
	}
	if (!parsed.hostname || parsed.username || parsed.password) {
		throw new Error(
			"Invalid OAuth redirect origin: hostname required without credentials",
		);
	}
	return `${parsed.origin}/auth/callback`;
}

/**
 * Registers an Android hardware back-button handler via the Capacitor App
 * plugin when available. Returns a safe no-op cleanup outside native runtimes.
 */
export function registerMobileBackButtonHandler(
	onBack: (event: CapacitorBackButtonEvent) => void,
	win: CapacitorWindowLike | typeof UNSET_WINDOW = UNSET_WINDOW,
): () => void {
	const target = resolveTargetWindow(win);
	if (!isCapacitorNativeRuntime(target)) {
		return () => {};
	}
	const appPlugin = target?.Capacitor?.Plugins?.App;
	if (typeof appPlugin?.addListener !== "function") {
		return () => {};
	}

	let disposed = false;
	let resolvedHandle: CapacitorListenerHandle | null = null;

	try {
		const maybeHandle = appPlugin.addListener("backButton", onBack);
		if (
			maybeHandle &&
			typeof (maybeHandle as Promise<CapacitorListenerHandle>).then ===
				"function"
		) {
			void (maybeHandle as Promise<CapacitorListenerHandle>).then((handle) => {
				if (disposed) {
					void handle?.remove?.();
				} else {
					resolvedHandle = handle;
				}
			});
		} else if (maybeHandle) {
			resolvedHandle = maybeHandle as CapacitorListenerHandle;
		}
	} catch {
		return () => {};
	}

	return () => {
		disposed = true;
		try {
			void resolvedHandle?.remove?.();
		} catch {
			// Ignore cleanup failures during WebView teardown.
		}
	};
}

/**
 * Registers a Capacitor `appUrlOpen` deep-link handler (and checks initial
 * `getLaunchUrl()` for cold starts) when running inside a native Capacitor
 * runtime. Returns a safe no-op cleanup outside native runtimes.
 */
export function registerMobileDeepLinkHandler(
	onUrlOpen: (url: string) => void,
	win: CapacitorWindowLike | typeof UNSET_WINDOW = UNSET_WINDOW,
): () => void {
	const target = resolveTargetWindow(win);
	if (!isCapacitorNativeRuntime(target)) {
		return () => {};
	}
	const appPlugin = target?.Capacitor?.Plugins?.App;
	if (typeof appPlugin?.addListener !== "function") {
		return () => {};
	}

	let disposed = false;
	let resolvedHandle: CapacitorListenerHandle | null = null;
	let lastHandledUrl = "";

	const dispatchOnce = (rawUrl: unknown) => {
		if (disposed || typeof rawUrl !== "string") return;
		const trimmed = rawUrl.trim();
		if (!trimmed || trimmed === lastHandledUrl) return;
		lastHandledUrl = trimmed;
		onUrlOpen(trimmed);
	};

	try {
		const maybeHandle = appPlugin.addListener("appUrlOpen", (event) => {
			dispatchOnce(event?.url);
		});
		if (
			maybeHandle &&
			typeof (maybeHandle as Promise<CapacitorListenerHandle>).then ===
				"function"
		) {
			void (maybeHandle as Promise<CapacitorListenerHandle>).then((handle) => {
				if (disposed) {
					void handle?.remove?.();
				} else {
					resolvedHandle = handle;
				}
			});
		} else if (maybeHandle) {
			resolvedHandle = maybeHandle as CapacitorListenerHandle;
		}
		if (typeof appPlugin.getLaunchUrl === "function") {
			void appPlugin
				.getLaunchUrl()
				.then((launch) => dispatchOnce(launch?.url))
				.catch(() => {});
		}
	} catch {
		return () => {};
	}

	return () => {
		disposed = true;
		try {
			void resolvedHandle?.remove?.();
		} catch {
			// Ignore cleanup failures during WebView teardown.
		}
	};
}
