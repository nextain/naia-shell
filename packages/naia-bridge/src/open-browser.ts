import { spawn } from "node:child_process";
import { existsSync } from "node:fs";

export interface OpenBrowserSpawn {
	spawnImpl?: (
		command: string,
		args: string[],
		options: { detached: boolean; stdio: "ignore" },
	) => { on(event: "error", listener: (err: Error) => void): void; unref(): void };
	platform?: NodeJS.Platform;
	appMode?: boolean;
	chromePath?: string;
	existsSyncImpl?: (p: string) => boolean;
	env?: Record<string, string | undefined>;
}

export interface BridgeConnectUrlOptions {
	appUrl: string;
	baseUrl?: string;
	pairingCode?: string;
	relayUrl?: string;
	bridgeId?: string;
}

/** Validates an http(s) URL, preserving `#fragment` for browser launch deep links. */
function validateLaunchHttpUrl(raw: string): string {
	if (typeof raw !== "string") throw new Error("invalid_url: URL must be a string");
	if (/[\s\x00-\x1f\x7f]/.test(raw)) {
		throw new Error("invalid_url: whitespace/control characters are forbidden");
	}
	const parsed = new URL(raw);
	if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
		throw new Error("invalid_url: only http: and https: are allowed");
	}
	return parsed.toString();
}

/** Validates an http(s) URL, strips any `#fragment`, and returns the canonical form. */
export function validateHttpUrl(raw: string): string {
	if (typeof raw !== "string") throw new Error("invalid_url: URL must be a string");
	if (/[\s\x00-\x1f\x7f]/.test(raw)) throw new Error("invalid_url: whitespace/control characters are forbidden");
	const parsed = new URL(raw);
	if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
		throw new Error("invalid_url: only http: and https: are allowed");
	}
	parsed.hash = "";
	return parsed.toString();
}

/**
 * Builds a `#naia-bridge?...` deep-link connect URL.
 * Local HTTP mode: `#naia-bridge?url=<baseUrl>&code=<pairingCode>`.
 * Relay mode: `#naia-bridge?relay=<relayUrl>&bridge=<bridgeId>&code=<pairingCode>`.
 */
export function buildBridgeConnectUrl(opts: BridgeConnectUrlOptions): string {
	const cleanAppUrl = validateHttpUrl(opts.appUrl);
	const base = cleanAppUrl.endsWith("#") ? cleanAppUrl.slice(0, -1) : cleanAppUrl;
	if (opts.relayUrl) {
		if (typeof opts.relayUrl !== "string" || /[\s\x00-\x1f\x7f]/.test(opts.relayUrl)) {
			throw new Error("invalid_url: whitespace/control characters are forbidden");
		}
		const relayParsed = new URL(opts.relayUrl);
		if (relayParsed.protocol !== "ws:" && relayParsed.protocol !== "wss:") {
			throw new Error("invalid_url: relay URL must use ws: or wss:");
		}
		if (relayParsed.username || relayParsed.password) {
			throw new Error("invalid_url: credentials in relay URL are forbidden");
		}
		relayParsed.hash = "";
		const relay = relayParsed.toString();
		const bridgeId = (opts.bridgeId ?? "").trim();
		if (!bridgeId) throw new Error("invalid_bridge_id: relay mode requires bridgeId");
		if (!/^\d{6}$/.test((opts.pairingCode ?? "").trim())) {
			throw new Error("invalid_code: relay mode requires a 6-digit pairing code");
		}
		return `${base}#naia-bridge?relay=${encodeURIComponent(relay)}&bridge=${encodeURIComponent(bridgeId)}&code=${encodeURIComponent(opts.pairingCode!.trim())}`;
	}
	if (!opts.baseUrl) throw new Error("invalid_url: baseUrl is required for local mode");
	const parsed = new URL(validateHttpUrl(opts.baseUrl));
	// Normalize wildcard bind hosts to loopback so the link opens on this machine.
	if (parsed.hostname === "0.0.0.0") {
		parsed.hostname = "127.0.0.1";
	} else if (parsed.hostname === "[::]" || parsed.hostname === "::") {
		parsed.hostname = "[::1]";
	}
	const connectBaseUrl = parsed.toString();
	if (!/^\d{6}$/.test((opts.pairingCode ?? "").trim())) {
		throw new Error("invalid_code: local mode requires a 6-digit pairing code");
	}
	return `${base}#naia-bridge?url=${encodeURIComponent(connectBaseUrl)}&code=${encodeURIComponent(opts.pairingCode!.trim())}`;
}

export interface ResolvedBrowserCommand {
	command: string;
	args: string[];
	usedAppMode: boolean;
}

function resolveStandardOpenerCommand(
	validatedUrl: string,
	platform: NodeJS.Platform,
): { command: string; args: string[] } {
	if (platform === "darwin") {
		return { command: "open", args: [validatedUrl] };
	}
	if (platform === "win32") {
		return {
			command: "rundll32.exe",
			args: ["url.dll,FileProtocolHandler", validatedUrl],
		};
	}
	return { command: "xdg-open", args: [validatedUrl] };
}

/**
 * Resolves a Chrome/Chromium/Edge `--app=<url>` command for the current platform,
 * gracefully falling back to the standard OS browser opener if none is installed.
 */
export function resolveChromeAppCommand(
	url: string,
	opts: Pick<
		OpenBrowserSpawn,
		"platform" | "chromePath" | "existsSyncImpl" | "env"
	> = {},
): ResolvedBrowserCommand {
	const validatedUrl = validateLaunchHttpUrl(url);
	const platform = opts.platform ?? process.platform;
	const exists = opts.existsSyncImpl ?? existsSync;
	const env = opts.env ?? process.env;

	const candidates: string[] = [];
	if (typeof opts.chromePath === "string") {
		const trimmed = opts.chromePath.trim();
		if (trimmed && !/[\x00-\x1f\x7f]/.test(trimmed)) {
			candidates.push(trimmed);
		}
	}

	if (platform === "darwin") {
		candidates.push(
			"/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
		);
		const home = env.HOME?.trim();
		if (home) {
			candidates.push(
				`${home.replace(/\/+$/, "")}/Applications/Google Chrome.app/Contents/MacOS/Google Chrome`,
			);
		}
		candidates.push("/Applications/Chromium.app/Contents/MacOS/Chromium");
	} else if (platform === "win32") {
		candidates.push(
			"C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
			"C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe",
		);
		const localAppData = env.LOCALAPPDATA?.trim();
		if (localAppData) {
			candidates.push(
				`${localAppData.replace(/[\\/]+$/, "")}\\Google\\Chrome\\Application\\chrome.exe`,
			);
		}
		candidates.push(
			"C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
			"C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe",
		);
	} else {
		candidates.push(
			"/usr/bin/google-chrome-stable",
			"/usr/bin/google-chrome",
			"/usr/bin/chromium",
			"/usr/bin/chromium-browser",
		);
	}

	for (const candidate of candidates) {
		try {
			if (exists(candidate)) {
				return {
					command: candidate,
					args: [`--app=${validatedUrl}`],
					usedAppMode: true,
				};
			}
		} catch {
			// Ignore filesystem probe errors and try next candidate
		}
	}

	const fallback = resolveStandardOpenerCommand(validatedUrl, platform);
	return { ...fallback, usedAppMode: false };
}

/**
 * Opens a URL in the platform browser without a shell (`shell: false` equivalent —
 * argv array only, no command interpolation).
 */
export function openUrlInBrowser(
	url: string,
	opts: OpenBrowserSpawn = {},
): void {
	const validatedUrl = validateLaunchHttpUrl(url);
	const platform = opts.platform ?? process.platform;
	const spawnFn =
		opts.spawnImpl ??
		((command: string, args: string[], options: { detached: boolean; stdio: "ignore" }) => {
			const child = spawn(command, args, { ...options, shell: false });
			return {
				on: (event: "error", listener: (err: Error) => void) => {
					child.on(event, listener);
				},
				unref: () => child.unref(),
			};
		});
	const { command, args } =
		opts.appMode === true
			? resolveChromeAppCommand(validatedUrl, opts)
			: resolveStandardOpenerCommand(validatedUrl, platform);
	try {
		const child = spawnFn(command, args, { detached: true, stdio: "ignore" });
		child.on("error", () => {
			// Headless environments without a browser must never crash the daemon.
		});
		child.unref();
	} catch {
		// ignore — opening the browser is best-effort
	}
}
