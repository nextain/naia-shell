/**
 * Capacitor Android mobile runtime bridge for naia-shell.
 *
 * Kept dependency-free (no `@capacitor/*` imports) so desktop Tauri and web
 * builds never pull native mobile packages into `packages/shell/package.json`
 * or `pnpm-lock.yaml`.
 */

export const MOBILE_OAUTH_REDIRECT_URL = "land.naia.app://auth/callback";

export interface CapacitorBackButtonEvent {
	canGoBack?: boolean;
}

export interface CapacitorListenerHandle {
	remove: () => void | Promise<void>;
}

export interface CapacitorAppPlugin {
	addListener?: (
		eventName: "backButton",
		listener: (event: CapacitorBackButtonEvent) => void,
	) => CapacitorListenerHandle | Promise<CapacitorListenerHandle>;
}

export interface CapacitorGlobal {
	isNativePlatform?: () => unknown;
	getPlatform?: () => unknown;
	Plugins?: {
		App?: CapacitorAppPlugin;
	};
}

export type CapacitorWindowLike =
	| {
			Capacitor?: CapacitorGlobal;
	  }
	| null
	| undefined;

export interface MobileBridgeTransportPolicy {
	/** Whether spawning a local 127.0.0.1 naia-bridge sidecar is permitted. */
	allowLocalLoopbackSidecar: boolean;
	/** Whether remote WSS relay pairing is strictly required. */
	requireRemoteRelay: boolean;
}

const UNSET_WINDOW = Symbol("unset-window");

function resolveTargetWindow(
	win: CapacitorWindowLike | typeof UNSET_WINDOW,
): CapacitorWindowLike {
	if (win !== UNSET_WINDOW) {
		return win;
	}
	return typeof window !== "undefined"
		? (window as unknown as CapacitorWindowLike)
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
 * Returns the naia-bridge transport policy for the active runtime.
 *
 * In Capacitor native mobile runtimes, spawning a local loopback (`127.0.0.1`)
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
 * Resolves the OAuth redirect callback URL with fail-closed origin validation.
 *
 * - Native Capacitor runtime: returns `land.naia.app://auth/callback`.
 * - Non-native runtime: requires a valid `https:` origin without embedded
 *   credentials and returns `${parsed.origin}/auth/callback`. Non-HTTPS or
 *   arbitrary schemes throw fail-closed.
 */
export function resolveMobileOAuthRedirectUrl(
	origin: string,
	isNative: boolean,
): string {
	if (isNative) {
		return MOBILE_OAUTH_REDIRECT_URL;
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
