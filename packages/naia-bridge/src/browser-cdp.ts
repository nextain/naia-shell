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
	cdpUrl?: string;
	env?: NodeJS.ProcessEnv;
	fetchImpl?: typeof fetch;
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

export function validateNavigationUrl(rawUrl: string): string {
	let parsed: URL;
	try {
		parsed = new URL(rawUrl);
	} catch {
		throw new BrowserCdpError(400, "invalid_url", "Invalid navigation URL");
	}
	if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
		throw new BrowserCdpError(400, "disallowed_protocol", "Only http:// and https:// URLs are allowed");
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
	if (wsParsed.hostname !== "127.0.0.1" && wsParsed.hostname !== "localhost" && wsParsed.hostname !== "::1") {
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
	const safeUrl = validateNavigationUrl(rawUrl);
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
	options: BrowserCdpOptions & { targetId?: string; selector?: string } = {},
): Promise<{ ok: true; targetId: string; title: string; url: string; text: string }> {
	assertBrowserEnabled(options);
	const { target, wsUrl } = await resolveTargetWsUrl(options, options.targetId);
	const selectorExpr =
		typeof options.selector === "string" && options.selector.trim()
			? `(() => { const el = document.querySelector(${JSON.stringify(options.selector.trim())}); return JSON.stringify({ found: Boolean(el), title: document.title || '', url: location.href || '', text: (el ? (el.textContent || '') : '').slice(0, 16000) }); })()`
			: "JSON.stringify({ found: true, title: document.title || '', url: location.href || '', text: (document.body?.innerText || '').slice(0, 16000) })";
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
	options: BrowserCdpOptions & { targetId?: string; fullPage?: boolean } = {},
): Promise<{ ok: true; targetId: string; format: "png"; dataBase64: string }> {
	assertBrowserEnabled(options);
	const { target, wsUrl } = await resolveTargetWsUrl(options, options.targetId);
	const result = await sendCdpCommand(wsUrl, "Page.captureScreenshot", {
		format: "png",
		captureBeyondViewport: options.fullPage === true,
	});
	const data = typeof result.data === "string" ? result.data : "";
	if (!data) {
		throw new BrowserCdpError(502, "cdp_empty_screenshot", "CDP returned empty screenshot data");
	}
	return {
		ok: true,
		targetId: target.id,
		format: "png",
		dataBase64: data,
	};
}
