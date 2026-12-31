import type {
	CapacitorWindowLike,
	LanBridgeRequestOptions,
	NaiaLanBridgePlugin,
} from "./types.js";

const STRICT_IPV4_RE =
	/^(0|[1-9]\d{0,2})\.(0|[1-9]\d{0,2})\.(0|[1-9]\d{0,2})\.(0|[1-9]\d{0,2})$/;

const MDNS_LOCAL_HOST_RE =
	/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*\.local$/;

const CONTROL_CHARS_RE = /[\x00-\x1f\x7f]/;

/**
 * Returns true ONLY for loopback (`localhost`, `::1`, `127.0.0.0/8`),
 * RFC1918 private LAN IPv4 (`10.0.0.0/8`, `172.16.0.0/12`, `192.168.0.0/16`),
 * and RFC 6762 `.local` mDNS hostnames.
 *
 * Strictly rejects public hosts, link-local / cloud metadata (`169.254.x.x`,
 * `fe80::/10`), `0.0.0.0`, CGNAT (`100.64.x.x`), IPv4-mapped IPv6, and
 * octal/hex/integer IPv4 encodings.
 */
export function isPrivateLanHostname(hostname: string): boolean {
	if (typeof hostname !== "string") return false;
	if (hostname.length === 0 || CONTROL_CHARS_RE.test(hostname) || /\s/.test(hostname)) {
		return false;
	}

	const lower = hostname.toLowerCase();
	const bare =
		lower.startsWith("[") && lower.endsWith("]")
			? lower.slice(1, -1)
			: lower;

	if (bare === "localhost" || bare === "::1") {
		return true;
	}

	const ipv4Match = STRICT_IPV4_RE.exec(bare);
	if (ipv4Match) {
		const a = Number(ipv4Match[1]);
		const b = Number(ipv4Match[2]);
		const c = Number(ipv4Match[3]);
		const d = Number(ipv4Match[4]);
		if (
			!Number.isInteger(a) ||
			!Number.isInteger(b) ||
			!Number.isInteger(c) ||
			!Number.isInteger(d) ||
			a > 255 ||
			b > 255 ||
			c > 255 ||
			d > 255
		) {
			return false;
		}
		// Loopback 127.0.0.0/8
		if (a === 127) return true;
		// RFC1918 10.0.0.0/8
		if (a === 10) return true;
		// RFC1918 172.16.0.0/12
		if (a === 172 && b >= 16 && b <= 31) return true;
		// RFC1918 192.168.0.0/16
		if (a === 192 && b === 168) return true;
		return false;
	}

	if (bare.length <= 253 && MDNS_LOCAL_HOST_RE.test(bare)) {
		return true;
	}

	return false;
}

/**
 * Extracts the raw authority host from an http(s) URL string BEFORE WHATWG
 * `new URL()` canonicalizes octal (`0177.0.0.1`), hex (`0x7f000001`), or
 * decimal integer (`2130706433`) IPv4 literals.
 */
function extractRawAuthorityHost(rawUrl: string): string | null {
	const schemeMatch = /^https?:\/\//i.exec(rawUrl);
	if (!schemeMatch) return null;
	const afterScheme = rawUrl.slice(schemeMatch[0].length);
	let authorityEnd = afterScheme.length;
	for (let i = 0; i < afterScheme.length; i += 1) {
		const ch = afterScheme[i];
		if (ch === "/" || ch === "?" || ch === "#") {
			authorityEnd = i;
			break;
		}
		if (ch === "\\") {
			return null;
		}
	}
	const authority = afterScheme.slice(0, authorityEnd);
	if (!authority || authority.includes("@") || /\s/.test(authority)) {
		return null;
	}

	if (authority.startsWith("[")) {
		const closeIdx = authority.indexOf("]");
		if (closeIdx < 2) return null;
		const rest = authority.slice(closeIdx + 1);
		if (rest.length > 0) {
			if (!/^:\d{1,5}$/.test(rest)) return null;
			const port = Number(rest.slice(1));
			if (!Number.isInteger(port) || port < 1 || port > 65535) return null;
		}
		return authority.slice(0, closeIdx + 1);
	}

	const colonIdx = authority.indexOf(":");
	if (colonIdx >= 0) {
		// Reject multiple colons outside brackets
		if (authority.indexOf(":", colonIdx + 1) >= 0) return null;
		const portStr = authority.slice(colonIdx + 1);
		if (!/^\d{1,5}$/.test(portStr)) return null;
		const port = Number(portStr);
		if (!Number.isInteger(port) || port < 1 || port > 65535) return null;
		return authority.slice(0, colonIdx);
	}

	return authority;
}

/**
 * Validates that `rawUrl` is an `http:` or `https:` URL pointing strictly to
 * loopback, RFC1918 private LAN, or `.local` mDNS without credentials or
 * non-canonical IPv4 encodings.
 */
export function validatePrivateLanBridgeUrl(rawUrl: string): URL {
	if (typeof rawUrl !== "string") {
		throw new Error("Invalid private LAN bridge URL: expected string");
	}
	if (CONTROL_CHARS_RE.test(rawUrl)) {
		throw new Error(
			"Invalid private LAN bridge URL: control characters are forbidden",
		);
	}
	const trimmed = rawUrl.trim();
	if (!trimmed) {
		throw new Error("Invalid private LAN bridge URL: empty URL");
	}

	const rawHost = extractRawAuthorityHost(trimmed);
	if (!rawHost) {
		throw new Error(
			"Invalid private LAN bridge URL: malformed authority or credentials forbidden",
		);
	}
	if (!isPrivateLanHostname(rawHost)) {
		throw new Error(
			`Blocked private LAN bridge host: "${rawHost}" is not an allowed loopback, RFC1918, or .local address`,
		);
	}

	let parsed: URL;
	try {
		parsed = new URL(trimmed);
	} catch {
		throw new Error("Invalid private LAN bridge URL: failed to parse URL");
	}

	if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
		throw new Error(
			`Invalid private LAN bridge URL: unsupported protocol "${parsed.protocol}"`,
		);
	}
	if (parsed.username || parsed.password) {
		throw new Error(
			"Invalid private LAN bridge URL: credentials are forbidden",
		);
	}
	if (!isPrivateLanHostname(parsed.hostname)) {
		throw new Error(
			`Blocked private LAN bridge host: "${parsed.hostname}" is not an allowed loopback, RFC1918, or .local address`,
		);
	}

	return parsed;
}

function resolveDefaultWindow(win?: CapacitorWindowLike): CapacitorWindowLike {
	if (win !== undefined) return win;
	if (typeof globalThis !== "undefined" && "window" in globalThis) {
		return (globalThis as unknown as { window?: CapacitorWindowLike }).window;
	}
	return undefined;
}

function headersToRecord(headersInit?: HeadersInit): Record<string, string> {
	const result: Record<string, string> = {};
	if (!headersInit) return result;
	if (typeof Headers !== "undefined" && headersInit instanceof Headers) {
		headersInit.forEach((value, key) => {
			result[key] = value;
		});
		return result;
	}
	if (Array.isArray(headersInit)) {
		for (const [key, value] of headersInit) {
			result[key] = value;
		}
		return result;
	}
	for (const [key, value] of Object.entries(headersInit)) {
		if (value !== undefined) {
			result[key] = String(value);
		}
	}
	return result;
}

function mergeHeadersToRecord(
	baseHeaders?: Headers,
	overrideInit?: HeadersInit,
): Record<string, string> {
	if (!baseHeaders) {
		return headersToRecord(overrideInit);
	}
	const result = headersToRecord(baseHeaders);
	if (!overrideInit) {
		return result;
	}
	const overrides = headersToRecord(overrideInit);
	for (const [key, value] of Object.entries(overrides)) {
		const lowerKey = key.toLowerCase();
		for (const existingKey of Object.keys(result)) {
			if (existingKey.toLowerCase() === lowerKey && existingKey !== key) {
				delete result[existingKey];
			}
		}
		result[key] = value;
	}
	return result;
}

function mergeHeadersInstance(
	baseHeaders: Headers,
	overrideInit?: HeadersInit,
): Headers {
	const merged = new Headers(baseHeaders);
	if (overrideInit !== undefined) {
		const overrides = new Headers(overrideInit);
		overrides.forEach((value, key) => {
			merged.set(key, value);
		});
	}
	return merged;
}

export interface CreatePrivateLanFetchOptions {
	fetchImpl?: typeof fetch;
	timeoutMs?: number;
	plugin?: NaiaLanBridgePlugin;
	win?: CapacitorWindowLike;
}

/**
 * Creates a `fetch`-compatible function that strictly enforces private-LAN
 * URL validation on every call. On Capacitor native builds where
 * `window.Capacitor.Plugins.NaiaLanBridge.request` is present, it delegates to
 * the native private-LAN HTTP bridge so WebView can keep `androidScheme: "https"`
 * and `allowMixedContent: false`. Otherwise it falls back to `fetchImpl ?? fetch`
 * with `redirect: "error"`.
 */
export function createPrivateLanFetch(
	options: CreatePrivateLanFetchOptions = {},
): typeof fetch {
	return async (
		input: RequestInfo | URL,
		init?: RequestInit,
	): Promise<Response> => {
		const rawUrl =
			typeof input === "string"
				? input
				: input instanceof URL
					? input.toString()
					: input.url;

		const validatedUrl = validatePrivateLanBridgeUrl(rawUrl);

		const isRequestInput =
			typeof Request !== "undefined" && input instanceof Request;
		const method = (
			init?.method ??
			(isRequestInput ? input.method : "GET")
		).toUpperCase();

		const plugin =
			options.plugin ??
			resolveDefaultWindow(options.win)?.Capacitor?.Plugins?.NaiaLanBridge;

		if (typeof plugin?.request === "function") {
			const headers = mergeHeadersToRecord(
				isRequestInput ? input.headers : undefined,
				init?.headers,
			);

			let body: string | undefined;
			if (init?.body !== undefined) {
				if (typeof init.body === "string") {
					body = init.body;
				} else if (init.body !== null) {
					throw new Error(
						"NaiaLanBridge native request currently supports string bodies only",
					);
				}
			} else if (
				isRequestInput &&
				method !== "GET" &&
				method !== "HEAD" &&
				input.body !== null
			) {
				body = await input.clone().text();
			}

			const requestOpts: LanBridgeRequestOptions = {
				url: validatedUrl.toString(),
				method,
				headers,
				...(body !== undefined ? { body } : {}),
				...(options.timeoutMs !== undefined
					? { timeoutMs: options.timeoutMs }
					: {}),
			};

			const payload = await plugin.request(requestOpts);
			const isNullBodyStatus =
				payload.status === 204 ||
				payload.status === 205 ||
				payload.status === 304;
			return new Response(isNullBodyStatus ? null : (payload.body ?? ""), {
				status: payload.status,
				headers: payload.headers ?? {},
			});
		}

		const fetchImpl = options.fetchImpl ?? globalThis.fetch;
		if (typeof fetchImpl !== "function") {
			throw new Error("No fetch implementation available");
		}
		if (isRequestInput) {
			const mergedHeaders = mergeHeadersInstance(input.headers, init?.headers);
			const fallbackBody =
				init?.body !== undefined
					? init.body
					: method !== "GET" && method !== "HEAD" && input.body !== null
						? await input.clone().arrayBuffer()
						: undefined;
			return fetchImpl(validatedUrl.toString(), {
				...init,
				method,
				headers: mergedHeaders,
				signal: init?.signal ?? input.signal,
				...(fallbackBody !== undefined ? { body: fallbackBody } : {}),
				redirect: "error",
			});
		}
		return fetchImpl(validatedUrl.toString(), {
			...init,
			redirect: "error",
		});
	};
}
