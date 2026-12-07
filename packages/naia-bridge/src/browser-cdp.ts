import dns from "node:dns/promises";
import net from "node:net";
import { validateOpenAiEndpoint } from "./security.js";

export const DEFAULT_CDP_URL = "http://127.0.0.1:9222";
const CDP_CALL_TIMEOUT_MS = 15_000;

export class BrowserCdpError extends Error {
	readonly status: number;
	readonly code: string;

	constructor(status: number, code: string, message: string) {
		super(message);
		this.name = "BrowserCdpError";
		this.status = status;
		this.code = code;
	}
}

export interface BrowserCdpOptions {
	allowBrowser?: boolean;
	allowLoopback?: boolean;
	allowLan?: boolean;
	allowLoopbackPorts?: number[];
	bridgePort?: number;
	lookupImpl?: NavigationDnsLookup;
	cdpUrl?: string;
	env?: NodeJS.ProcessEnv;
	fetchImpl?: typeof fetch;
}

export type NavigationDnsLookup = (
	hostname: string,
	options: { all: true },
) => Promise<Array<{ address: string; family?: number }>>;

export interface ValidateNavigationUrlOptions {
	allowLoopback?: boolean;
	allowLan?: boolean;
	allowLoopbackPorts?: number[];
	bridgePort?: number;
	lookupImpl?: NavigationDnsLookup;
}

export interface BrowserTargetInfo {
	id: string;
	type: string;
	title: string;
	url: string;
	webSocketDebuggerUrl?: string;
}

export function isBrowserEnabled(options: { allowBrowser?: boolean; env?: NodeJS.ProcessEnv }): boolean {
	if (typeof options.allowBrowser === "boolean") {
		return options.allowBrowser;
	}
	const env = options.env ?? process.env;
	return env.NAIA_BRIDGE_ALLOW_BROWSER === "1" || env.NAIA_BRIDGE_ALLOW_BROWSER === "true";
}

function resolveCdpUrl(options: BrowserCdpOptions): string {
	return (
		options.cdpUrl?.trim() ||
		(options.env ?? process.env).NAIA_BRIDGE_CDP_URL?.trim() ||
		DEFAULT_CDP_URL
	);
}

async function assertValidatedCdpBase(options: BrowserCdpOptions): Promise<URL> {
	const raw = resolveCdpUrl(options);
	const validated = await validateOpenAiEndpoint(raw, { allowLanOpenAi: false });
	if (!validated.ok) {
		throw new BrowserCdpError(403, "cdp_url_blocked", `CDP URL must be loopback: ${validated.reason}`);
	}
	return validated.url;
}

function assertBrowserEnabled(options: BrowserCdpOptions): void {
	if (!isBrowserEnabled(options)) {
		throw new BrowserCdpError(
			403,
			"browser_disabled",
			"Local browser control is disabled. Enable via allowBrowser or NAIA_BRIDGE_ALLOW_BROWSER=1.",
		);
	}
}

type IpClassification = "public" | "loopback" | "lan" | "always_blocked";

function classifyIpv4(ip: string): IpClassification {
	const parts = ip.split(".").map((n) => Number(n));
	if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
		return "always_blocked";
	}
	const [a, b] = parts;
	if (a === 0) return "always_blocked"; // 0.0.0.0/8 unspecified
	if (a === 169 && b === 254) return "always_blocked"; // 169.254.0.0/16 link-local / cloud metadata
	if (a >= 224) return "always_blocked"; // multicast & reserved
	if (a === 127) return "loopback"; // 127.0.0.0/8 loopback
	if (a === 10) return "lan"; // 10.0.0.0/8 RFC1918
	if (a === 172 && b >= 16 && b <= 31) return "lan"; // 172.16.0.0/12 RFC1918
	if (a === 192 && b === 168) return "lan"; // 192.168.0.0/16 RFC1918
	if (a === 100 && b >= 64 && b <= 127) return "lan"; // 100.64.0.0/10 CGNAT
	return "public";
}

function classifyIp(rawAddress: string): IpClassification {
	const addr = rawAddress.trim().toLowerCase().replace(/^\[|\]$/g, "");
	const family = net.isIP(addr);
	if (family === 4) {
		return classifyIpv4(addr);
	}
	if (family === 6) {
		const v4MappedDotted = addr.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/i);
		if (v4MappedDotted) {
			return classifyIpv4(v4MappedDotted[1]);
		}
		const v4MappedHex = addr.match(/^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/i);
		if (v4MappedHex) {
			const hi = Number.parseInt(v4MappedHex[1], 16);
			const lo = Number.parseInt(v4MappedHex[2], 16);
			return classifyIpv4(`${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`);
		}
		if (addr === "::" || addr === "0:0:0:0:0:0:0:0") return "always_blocked";
		if (addr === "::1" || addr === "0:0:0:0:0:0:0:1") return "loopback";
		if (/^fe[89ab][0-9a-f]:/i.test(addr)) return "always_blocked"; // fe80::/10 link-local
		if (/^f[cd][0-9a-f]{2}:/i.test(addr)) return "lan"; // fc00::/7 ULA
		if (addr.startsWith("ff")) return "always_blocked"; // ff00::/8 multicast
		return "public";
	}
	return "always_blocked";
}

function assertLoopbackPortAllowed(
	parsed: URL,
	options: ValidateNavigationUrlOptions,
): void {
	const effectivePort = parsed.port
		? Number.parseInt(parsed.port, 10)
		: parsed.protocol === "https:"
			? 443
			: 80;
	const bridgePort = options.bridgePort ?? 3940;
	if (effectivePort === bridgePort) {
		throw new BrowserCdpError(
			403,
			"ssrf_blocked",
			`Navigation to bridge port ${bridgePort} is forbidden`,
		);
	}
	if (
		Array.isArray(options.allowLoopbackPorts) &&
		options.allowLoopbackPorts.length > 0 &&
		!options.allowLoopbackPorts.includes(effectivePort)
	) {
		throw new BrowserCdpError(
			403,
			"ssrf_blocked",
			`Loopback port ${effectivePort} is not in allowLoopbackPorts`,
		);
	}
}

function assertIpAllowed(
	ip: string,
	parsed: URL,
	options: ValidateNavigationUrlOptions,
): void {
	const kind = classifyIp(ip);
	if (kind === "always_blocked") {
		throw new BrowserCdpError(403, "ssrf_blocked", `Blocked IP address: ${ip}`);
	}
	if (kind === "loopback") {
		if (!options.allowLoopback) {
			throw new BrowserCdpError(403, "ssrf_blocked", `Loopback IP address blocked: ${ip}`);
		}
		assertLoopbackPortAllowed(parsed, options);
	}
	if (kind === "lan" && !options.allowLan) {
		throw new BrowserCdpError(403, "ssrf_blocked", `Private/LAN IP address blocked: ${ip}`);
	}
}

export async function validateNavigationUrl(
	rawUrl: string,
	options: ValidateNavigationUrlOptions = {},
): Promise<string> {
	let parsed: URL;
	try {
		parsed = new URL(rawUrl);
	} catch {
		throw new BrowserCdpError(400, "invalid_url", "Invalid navigation URL");
	}
	if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
		throw new BrowserCdpError(400, "disallowed_protocol", "Only http:// and https:// URLs are allowed");
	}
	if (parsed.username || parsed.password) {
		throw new BrowserCdpError(400, "invalid_url", "Credentials in navigation URL are forbidden");
	}

	const hostname = parsed.hostname.trim().toLowerCase().replace(/^\[|\]$/g, "").replace(/\.$/, "");
	if (!hostname) {
		throw new BrowserCdpError(400, "invalid_url", "Missing navigation hostname");
	}

	if (hostname === "metadata.google.internal" || hostname === "metadata.goog") {
		throw new BrowserCdpError(403, "ssrf_blocked", `Blocked metadata hostname: ${hostname}`);
	}

	if (
		hostname === "localhost" ||
		hostname.endsWith(".localhost") ||
		hostname === "localhost.localdomain" ||
		hostname === "ip6-localhost" ||
		hostname === "ip6-loopback"
	) {
		if (!options.allowLoopback) {
			throw new BrowserCdpError(403, "ssrf_blocked", `Loopback navigation URL blocked: ${hostname}`);
		}
		assertLoopbackPortAllowed(parsed, options);
		return parsed.toString();
	}

	if (hostname.endsWith(".local")) {
		if (!options.allowLan) {
			throw new BrowserCdpError(403, "ssrf_blocked", `Local network navigation URL blocked: ${hostname}`);
		}
		return parsed.toString();
	}

	if (net.isIP(hostname) !== 0) {
		assertIpAllowed(hostname, parsed, options);
		return parsed.toString();
	}

	// Resolve hostname via DNS to prevent DNS-rebinding / CNAME SSRF bypasses (Spec §2.6).
	const lookup = options.lookupImpl ?? ((host, opts) => dns.lookup(host, opts));
	let resolved: Array<{ address: string; family?: number }>;
	try {
		resolved = await lookup(hostname, { all: true });
	} catch {
		throw new BrowserCdpError(403, "ssrf_blocked", `Failed to resolve navigation hostname: ${hostname}`);
	}
	if (!Array.isArray(resolved) || resolved.length === 0) {
		throw new BrowserCdpError(403, "ssrf_blocked", `No DNS records for navigation hostname: ${hostname}`);
	}
	for (const entry of resolved) {
		assertIpAllowed(entry.address, parsed, options);
	}

	return parsed.toString();
}

export async function getBrowserStatus(options: BrowserCdpOptions = {}): Promise<{
	enabled: boolean;
	cdpUrl: string;
	connected: boolean;
	browser?: string;
	targetCount: number;
}> {
	const enabled = isBrowserEnabled(options);
	const cdpUrl = resolveCdpUrl(options);
	if (!enabled) {
		return { enabled: false, cdpUrl, connected: false, targetCount: 0 };
	}

	const base = await assertValidatedCdpBase(options);
	const fetchImpl = options.fetchImpl ?? fetch;
	try {
		const [verRes, listRes] = await Promise.all([
			fetchImpl(new URL("/json/version", base).toString(), {
				redirect: "manual",
				signal: AbortSignal.timeout(2000),
			}),
			fetchImpl(new URL("/json/list", base).toString(), {
				redirect: "manual",
				signal: AbortSignal.timeout(2000),
			}),
		]);
		if (!verRes.ok) {
			return { enabled: true, cdpUrl, connected: false, targetCount: 0 };
		}
		const ver = (await verRes.json().catch(() => ({}))) as { Browser?: string };
		const targets = listRes.ok ? ((await listRes.json().catch(() => [])) as BrowserTargetInfo[]) : [];
		return {
			enabled: true,
			cdpUrl,
			connected: true,
			browser: ver.Browser,
			targetCount: Array.isArray(targets) ? targets.filter((t) => t.type === "page").length : 0,
		};
	} catch {
		return { enabled: true, cdpUrl, connected: false, targetCount: 0 };
	}
}

export async function listBrowserTargets(options: BrowserCdpOptions = {}): Promise<BrowserTargetInfo[]> {
	assertBrowserEnabled(options);
	const base = await assertValidatedCdpBase(options);
	const fetchImpl = options.fetchImpl ?? fetch;
	let res: Response;
	try {
		res = await fetchImpl(new URL("/json/list", base).toString(), {
			redirect: "manual",
			signal: AbortSignal.timeout(3000),
		});
	} catch (err) {
		throw new BrowserCdpError(
			502,
			"cdp_unreachable",
			err instanceof Error ? err.message : "Failed to reach local Chromium CDP",
		);
	}
	if (!res.ok) {
		throw new BrowserCdpError(502, "cdp_http_error", `CDP returned HTTP ${res.status}`);
	}
	const raw = (await res.json()) as BrowserTargetInfo[];
	return Array.isArray(raw) ? raw.filter((t) => t.type === "page") : [];
}

async function resolveTargetWsUrl(options: BrowserCdpOptions, targetId?: string): Promise<{ target: BrowserTargetInfo; wsUrl: string }> {
	const targets = await listBrowserTargets(options);
	const target = targetId ? targets.find((t) => t.id === targetId) : targets[0];
	if (!target || !target.webSocketDebuggerUrl) {
		throw new BrowserCdpError(404, "target_not_found", "No inspectable browser page target found");
	}
	const wsParsed = new URL(target.webSocketDebuggerUrl);
	if (
		wsParsed.hostname !== "127.0.0.1" &&
		wsParsed.hostname !== "localhost" &&
		wsParsed.hostname !== "::1" &&
		wsParsed.hostname !== "[::1]"
	) {
		throw new BrowserCdpError(403, "cdp_ws_blocked", "CDP WebSocket URL must be loopback");
	}
	return { target, wsUrl: target.webSocketDebuggerUrl };
}

async function sendCdpCommand(
	wsUrl: string,
	method: string,
	params: Record<string, unknown> = {},
	timeoutMs = CDP_CALL_TIMEOUT_MS,
): Promise<Record<string, unknown>> {
	return new Promise((resolve, reject) => {
		const ws = new WebSocket(wsUrl);
		const msgId = 1;
		let settled = false;

		const finish = (fn: () => void) => {
			if (settled) return;
			settled = true;
			clearTimeout(timer);
			try {
				ws.close();
			} catch {
				// ignore
			}
			fn();
		};

		const timer = setTimeout(() => {
			finish(() => reject(new BrowserCdpError(504, "cdp_timeout", `CDP command ${method} timed out`)));
		}, timeoutMs);
		timer.unref();

		ws.addEventListener("open", () => {
			ws.send(JSON.stringify({ id: msgId, method, params }));
		});

		ws.addEventListener("message", (event) => {
			try {
				const parsed = JSON.parse(String(event.data)) as {
					id?: number;
					result?: Record<string, unknown>;
					error?: { message?: string };
				};
				if (parsed.id !== msgId) return;
				if (parsed.error) {
					finish(() =>
						reject(new BrowserCdpError(502, "cdp_command_error", parsed.error?.message || "CDP error")),
					);
				} else {
					finish(() => resolve(parsed.result ?? {}));
				}
			} catch {
				// ignore non-matching frames
			}
		});

		ws.addEventListener("error", () => {
			finish(() => reject(new BrowserCdpError(502, "cdp_ws_error", "CDP WebSocket error")));
		});
	});
}

export async function browserNavigate(
	rawUrl: string,
	options: BrowserCdpOptions & { targetId?: string } = {},
): Promise<{ ok: true; targetId: string; url: string; frameId?: string }> {
	assertBrowserEnabled(options);
	const safeUrl = await validateNavigationUrl(rawUrl, {
		allowLoopback: options.allowLoopback,
		allowLan: options.allowLan,
		allowLoopbackPorts: options.allowLoopbackPorts,
		bridgePort: options.bridgePort,
		lookupImpl: options.lookupImpl,
	});
	const { target, wsUrl } = await resolveTargetWsUrl(options, options.targetId);
	const result = await sendCdpCommand(wsUrl, "Page.navigate", { url: safeUrl });
	return {
		ok: true,
		targetId: target.id,
		url: safeUrl,
		frameId: typeof result.frameId === "string" ? result.frameId : undefined,
	};
}

export async function browserSnapshot(
	options: BrowserCdpOptions & { targetId?: string; selector?: string; maxChars?: number } = {},
): Promise<{ ok: true; targetId: string; title: string; url: string; text: string }> {
	assertBrowserEnabled(options);
	const { target, wsUrl } = await resolveTargetWsUrl(options, options.targetId);
	const rawMaxChars =
		typeof options.maxChars === "number" && Number.isFinite(options.maxChars)
			? Math.floor(options.maxChars)
			: 16_000;
	const maxChars = Math.min(100_000, Math.max(500, rawMaxChars));
	const selectorExpr =
		typeof options.selector === "string" && options.selector.trim()
			? `(() => { const el = document.querySelector(${JSON.stringify(options.selector.trim())}); return JSON.stringify({ found: Boolean(el), title: document.title || '', url: location.href || '', text: (el ? (el.textContent || '') : '').slice(0, ${maxChars}) }); })()`
			: `JSON.stringify({ found: true, title: document.title || '', url: location.href || '', text: (document.body?.innerText || '').slice(0, ${maxChars}) })`;
	const result = await sendCdpCommand(wsUrl, "Runtime.evaluate", {
		expression: selectorExpr,
		returnByValue: true,
	});
	const valueStr =
		result.result && typeof result.result === "object"
			? String((result.result as { value?: unknown }).value ?? "{}")
			: "{}";
	let parsed: { found?: boolean; title?: string; url?: string; text?: string } = {};
	try {
		parsed = JSON.parse(valueStr) as { found?: boolean; title?: string; url?: string; text?: string };
	} catch {
		parsed = {};
	}
	if (options.selector?.trim() && parsed.found === false) {
		throw new BrowserCdpError(404, "selector_not_found", `Element not found for selector: ${options.selector.trim()}`);
	}
	return {
		ok: true,
		targetId: target.id,
		title: parsed.title ?? target.title,
		url: parsed.url ?? target.url,
		text: parsed.text ?? "",
	};
}

export async function browserClick(
	selector: string,
	options: BrowserCdpOptions & { targetId?: string } = {},
): Promise<{ ok: true; targetId: string; selector: string }> {
	assertBrowserEnabled(options);
	const trimmed = selector.trim();
	if (!trimmed) {
		throw new BrowserCdpError(400, "invalid_selector", "selector is required");
	}
	const { target, wsUrl } = await resolveTargetWsUrl(options, options.targetId);
	const result = await sendCdpCommand(wsUrl, "Runtime.evaluate", {
		expression: `(() => { const el = document.querySelector(${JSON.stringify(trimmed)}); if (!el) return JSON.stringify({ clicked: false }); el.click(); return JSON.stringify({ clicked: true }); })()`,
		returnByValue: true,
	});
	const valueStr =
		result.result && typeof result.result === "object"
			? String((result.result as { value?: unknown }).value ?? "{}")
			: "{}";
	let parsed: { clicked?: boolean } = {};
	try {
		parsed = JSON.parse(valueStr) as { clicked?: boolean };
	} catch {
		parsed = {};
	}
	if (!parsed.clicked) {
		throw new BrowserCdpError(404, "selector_not_found", `Element not found for selector: ${trimmed}`);
	}
	return { ok: true, targetId: target.id, selector: trimmed };
}

export async function browserType(
	selector: string,
	text: string,
	options: BrowserCdpOptions & { targetId?: string } = {},
): Promise<{ ok: true; targetId: string; selector: string; length: number }> {
	assertBrowserEnabled(options);
	const trimmed = selector.trim();
	if (!trimmed) {
		throw new BrowserCdpError(400, "invalid_selector", "selector is required");
	}
	const { target, wsUrl } = await resolveTargetWsUrl(options, options.targetId);
	const result = await sendCdpCommand(wsUrl, "Runtime.evaluate", {
		expression: `(() => { const el = document.querySelector(${JSON.stringify(trimmed)}); if (!el) return JSON.stringify({ typed: false }); el.focus(); if ('value' in el) { el.value = ${JSON.stringify(text)}; } else { el.textContent = ${JSON.stringify(text)}; } el.dispatchEvent(new Event('input', { bubbles: true })); el.dispatchEvent(new Event('change', { bubbles: true })); return JSON.stringify({ typed: true }); })()`,
		returnByValue: true,
	});
	const valueStr =
		result.result && typeof result.result === "object"
			? String((result.result as { value?: unknown }).value ?? "{}")
			: "{}";
	let parsed: { typed?: boolean } = {};
	try {
		parsed = JSON.parse(valueStr) as { typed?: boolean };
	} catch {
		parsed = {};
	}
	if (!parsed.typed) {
		throw new BrowserCdpError(404, "selector_not_found", `Element not found for selector: ${trimmed}`);
	}
	return { ok: true, targetId: target.id, selector: trimmed, length: text.length };
}

export async function browserScreenshot(
	options: BrowserCdpOptions & {
		targetId?: string;
		fullPage?: boolean;
		format?: "png" | "jpeg";
	} = {},
): Promise<{
	ok: true;
	targetId: string;
	format: "png" | "jpeg";
	mimeType: "image/png" | "image/jpeg";
	dataBase64: string;
}> {
	assertBrowserEnabled(options);
	const { target, wsUrl } = await resolveTargetWsUrl(options, options.targetId);
	const format: "png" | "jpeg" = options.format === "jpeg" ? "jpeg" : "png";
	const result = await sendCdpCommand(wsUrl, "Page.captureScreenshot", {
		format,
		captureBeyondViewport: options.fullPage === true,
	});
	const data = typeof result.data === "string" ? result.data : "";
	if (!data) {
		throw new BrowserCdpError(502, "cdp_empty_screenshot", "CDP returned empty screenshot data");
	}
	return {
		ok: true,
		targetId: target.id,
		format,
		mimeType: format === "jpeg" ? "image/jpeg" : "image/png",
		dataBase64: data,
	};
}
