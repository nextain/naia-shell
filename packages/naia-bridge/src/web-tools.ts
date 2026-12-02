import dns from "node:dns/promises";
import net from "node:net";

const DEFAULT_TIMEOUT_MS = 10_000;
const DEFAULT_SEARCH_LIMIT = 5;
const MAX_SEARCH_LIMIT = 10;
const DEFAULT_MAX_CHARS = 12_000;
const MAX_ALLOWED_CHARS = 30_000;
const MAX_REDIRECT_HOPS = 3;
const MAX_BODY_BYTES = 1 * 1024 * 1024; // 1 MiB

const DEFAULT_USER_AGENT = "Mozilla/5.0 (compatible; naia-bridge/0.1)";

export interface WebSearchHit {
	title: string;
	url: string;
	snippet: string;
}

export interface LocalWebSearchOptions {
	limit?: number;
	fetchImpl?: typeof fetch;
	timeoutMs?: number;
}

export interface LocalWebSearchResult {
	results: WebSearchHit[];
	source: "local-bridge:ddg";
}

export type WebDnsLookupFn = (host: string) => Promise<string[]>;

export interface LocalWebFetchOptions {
	maxChars?: number;
	fetchImpl?: typeof fetch;
	lookupImpl?: WebDnsLookupFn;
	timeoutMs?: number;
}

export interface LocalWebFetchResult {
	url: string;
	finalUrl: string;
	status: number;
	contentType: string;
	title: string;
	text: string;
	truncated: boolean;
}

export class WebToolError extends Error {
	readonly code: string;
	readonly status: number;

	constructor(code: string, message: string, status = 400) {
		super(message);
		this.name = "WebToolError";
		this.code = code;
		this.status = status;
	}
}

function clampInt(value: number | undefined, fallback: number, min: number, max: number): number {
	if (typeof value !== "number" || !Number.isFinite(value)) return fallback;
	return Math.min(max, Math.max(min, Math.floor(value)));
}

function decodeHtmlEntities(input: string): string {
	return input
		.replace(/&amp;/gi, "&")
		.replace(/&lt;/gi, "<")
		.replace(/&gt;/gi, ">")
		.replace(/&quot;/gi, '"')
		.replace(/&#39;|&apos;|&#x27;/gi, "'")
		.replace(/&nbsp;/gi, " ")
		.replace(/&#(\d+);/g, (_m, dec: string) => {
			const code = Number.parseInt(dec, 10);
			return Number.isFinite(code) && code > 0 && code <= 0x10ffff
				? String.fromCodePoint(code)
				: "";
		})
		.replace(/&#x([0-9a-f]+);/gi, (_m, hex: string) => {
			const code = Number.parseInt(hex, 16);
			return Number.isFinite(code) && code > 0 && code <= 0x10ffff
				? String.fromCodePoint(code)
				: "";
		});
}

function stripTagsAndNormalize(html: string): string {
	const withoutTags = html.replace(/<[^>]+>/g, " ");
	return decodeHtmlEntities(withoutTags).replace(/\s+/g, " ").trim();
}

async function readResponseTextCapped(
	res: Response,
	maxBytes: number,
): Promise<{ text: string; exceededCap: boolean }> {
	if (res.body && typeof res.body.getReader === "function") {
		const reader = res.body.getReader();
		const chunks: Uint8Array[] = [];
		let total = 0;
		let exceededCap = false;
		try {
			while (true) {
				const { done, value } = await reader.read();
				if (done) break;
				if (!value || value.byteLength === 0) continue;
				const remaining = maxBytes - total;
				if (value.byteLength > remaining) {
					if (remaining > 0) {
						chunks.push(value.subarray(0, remaining));
						total += remaining;
					}
					exceededCap = true;
					await reader.cancel().catch(() => {});
					break;
				}
				chunks.push(value);
				total += value.byteLength;
			}
		} finally {
			reader.releaseLock();
		}
		const merged = Buffer.concat(chunks, total);
		return { text: merged.toString("utf8"), exceededCap };
	}

	const rawBuf = Buffer.from(await res.arrayBuffer());
	if (rawBuf.byteLength > maxBytes) {
		return { text: rawBuf.subarray(0, maxBytes).toString("utf8"), exceededCap: true };
	}
	return { text: rawBuf.toString("utf8"), exceededCap: false };
}

function decodeDuckDuckGoHref(rawHref: string): string | null {
	const unescaped = decodeHtmlEntities(rawHref).trim();
	if (!unescaped) return null;

	const normalized = unescaped.startsWith("//")
		? `https:${unescaped}`
		: unescaped.startsWith("/")
			? `https://duckduckgo.com${unescaped}`
			: unescaped;

	let parsed: URL;
	try {
		parsed = new URL(normalized);
	} catch {
		return null;
	}

	const host = parsed.hostname.toLowerCase();
	if ((host === "duckduckgo.com" || host.endsWith(".duckduckgo.com")) && parsed.searchParams.has("uddg")) {
		const target = parsed.searchParams.get("uddg");
		if (!target) return null;
		try {
			const decodedTarget = new URL(target);
			if (decodedTarget.protocol === "http:" || decodedTarget.protocol === "https:") {
				return decodedTarget.toString();
			}
		} catch {
			return null;
		}
		return null;
	}

	if (parsed.protocol === "http:" || parsed.protocol === "https:") {
		return parsed.toString();
	}
	return null;
}

function parseDuckDuckGoHtml(html: string, limit: number): WebSearchHit[] {
	const results: WebSearchHit[] = [];
	const linkRe =
		/<a\b[^>]*\bclass=["'][^"']*\bresult__a\b[^"']*["'][^>]*>([\s\S]*?)<\/a>/gi;

	const matches: Array<{ index: number; end: number; tag: string; innerHtml: string }> = [];
	let match: RegExpExecArray | null;
	while ((match = linkRe.exec(html)) !== null) {
		matches.push({
			index: match.index,
			end: match.index + match[0].length,
			tag: match[0],
			innerHtml: match[1] ?? "",
		});
	}

	for (let i = 0; i < matches.length && results.length < limit; i++) {
		const current = matches[i];
		const hrefMatch = current.tag.match(/\bhref=["']([^"']+)["']/i);
		if (!hrefMatch) continue;

		const url = decodeDuckDuckGoHref(hrefMatch[1]);
		if (!url) continue;

		const title = stripTagsAndNormalize(current.innerHtml);
		if (!title) continue;

		const sliceEnd = i + 1 < matches.length ? matches[i + 1].index : html.length;
		const segment = html.slice(current.end, sliceEnd);
		const snippetMatch = segment.match(
			/<(a|div|span)\b[^>]*\bclass=["'][^"']*\bresult__snippet\b[^"']*["'][^>]*>([\s\S]*?)<\/\1>/i,
		);
		const snippet = snippetMatch ? stripTagsAndNormalize(snippetMatch[2] ?? "") : "";

		results.push({ title, url, snippet });
	}

	return results;
}

function isBlockedIpv4(ip: string): boolean {
	const parts = ip.split(".").map((n) => Number(n));
	if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
		return true;
	}
	const [a, b] = parts;
	if (a === 0) return true; // 0.0.0.0/8
	if (a === 127) return true; // 127.0.0.0/8 loopback
	if (a === 169 && b === 254) return true; // 169.254.0.0/16 link-local / cloud metadata
	if (a === 10) return true; // 10.0.0.0/8 RFC1918
	if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12 RFC1918
	if (a === 192 && b === 168) return true; // 192.168.0.0/16 RFC1918
	if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 CGNAT
	if (a >= 224) return true; // multicast & reserved
	return false;
}

function isBlockedIp(rawAddress: string): boolean {
	const addr = rawAddress.trim().toLowerCase().replace(/^\[|\]$/g, "");
	const family = net.isIP(addr);
	if (family === 4) {
		return isBlockedIpv4(addr);
	}
	if (family === 6) {
		// Dotted IPv4-mapped IPv6 (e.g. ::ffff:127.0.0.1)
		const v4MappedDotted = addr.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/i);
		if (v4MappedDotted) {
			return isBlockedIpv4(v4MappedDotted[1]);
		}
		// Hex IPv4-mapped IPv6 (Node URL parser normalizes [::ffff:127.0.0.1] to ::ffff:7f00:1)
		const v4MappedHex = addr.match(/^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/i);
		if (v4MappedHex) {
			const hi = Number.parseInt(v4MappedHex[1], 16);
			const lo = Number.parseInt(v4MappedHex[2], 16);
			const ipv4 = `${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`;
			return isBlockedIpv4(ipv4);
		}
		if (addr === "::" || addr === "0:0:0:0:0:0:0:0") return true;
		if (addr === "::1" || addr === "0:0:0:0:0:0:0:1") return true;
		// Link-local fe80::/10 (fe80..febf)
		if (/^fe[89ab][0-9a-f]:/i.test(addr)) return true;
		// Unique-local fc00::/7 (fc00..fdff)
		if (/^f[cd][0-9a-f]{2}:/i.test(addr)) return true;
		// Multicast ff00::/8
		if (addr.startsWith("ff")) return true;
		return false;
	}
	return true;
}

function isBlockedHostname(hostname: string): boolean {
	const lower = hostname.trim().toLowerCase().replace(/\.$/, "");
	if (!lower) return true;
	if (
		lower === "localhost" ||
		lower.endsWith(".localhost") ||
		lower === "localhost.localdomain" ||
		lower.endsWith(".local") ||
		lower === "ip6-localhost" ||
		lower === "ip6-loopback"
	) {
		return true;
	}
	return false;
}

async function defaultDnsLookup(host: string): Promise<string[]> {
	const rows = await dns.lookup(host, { all: true, verbatim: true });
	return rows.map((row) => row.address);
}

async function validateFetchUrl(rawUrl: string, lookupImpl: WebDnsLookupFn): Promise<URL> {
	if (typeof rawUrl !== "string" || rawUrl.trim().length === 0) {
		throw new WebToolError("invalid_url", "URL must be a non-empty string", 400);
	}

	let parsed: URL;
	try {
		parsed = new URL(rawUrl.trim());
	} catch {
		throw new WebToolError("invalid_url", "Malformed URL", 400);
	}

	if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
		throw new WebToolError(
			"unsupported_scheme",
			`Unsupported URL scheme: ${parsed.protocol}`,
			400,
		);
	}

	if (parsed.username || parsed.password) {
		throw new WebToolError("invalid_url", "Credentials in URL are forbidden", 400);
	}

	const hostname = parsed.hostname.replace(/^\[|\]$/g, "");
	if (isBlockedHostname(hostname)) {
		throw new WebToolError("ssrf_blocked", `Blocked hostname: ${hostname}`, 400);
	}

	if (net.isIP(hostname) !== 0) {
		if (isBlockedIp(hostname)) {
			throw new WebToolError("ssrf_blocked", `Blocked IP address: ${hostname}`, 400);
		}
		return parsed;
	}

	let resolved: string[];
	try {
		resolved = await lookupImpl(hostname);
	} catch {
		throw new WebToolError("dns_lookup_failed", `DNS lookup failed for ${hostname}`, 400);
	}

	if (!Array.isArray(resolved) || resolved.length === 0) {
		throw new WebToolError("dns_lookup_failed", `No IP addresses resolved for ${hostname}`, 400);
	}

	for (const ip of resolved) {
		if (isBlockedIp(ip)) {
			throw new WebToolError("ssrf_blocked", `Blocked resolved IP address: ${ip}`, 400);
		}
	}

	return parsed;
}

function extractTitleAndText(
	rawBody: string,
	contentType: string,
): { title: string; text: string } {
	const isHtml =
		/html|xhtml/i.test(contentType) ||
		contentType === "" ||
		/^\s*<!doctype\s+html/i.test(rawBody) ||
		/^\s*<html[\s>]/i.test(rawBody);

	if (!isHtml) {
		return {
			title: "",
			text: rawBody.replace(/\r\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim(),
		};
	}

	const titleMatch = rawBody.match(/<title\b[^>]*>([\s\S]*?)<\/title>/i);
	const title = titleMatch ? stripTagsAndNormalize(titleMatch[1] ?? "") : "";

	const stripped = rawBody
		.replace(/<!--[\s\S]*?-->/g, " ")
		.replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, " ")
		.replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, " ")
		.replace(/<noscript\b[^>]*>[\s\S]*?<\/noscript>/gi, " ")
		.replace(/<\/?(?:p|div|section|article|header|footer|main|aside|nav|h[1-6]|li|tr|br|hr)\b[^>]*>/gi, "\n")
		.replace(/<[^>]+>/g, " ");

	const decoded = decodeHtmlEntities(stripped);
	const normalizedLines = decoded
		.replace(/\r\n/g, "\n")
		.split("\n")
		.map((line) => line.replace(/[ \t]+/g, " ").trim())
		.filter((line) => line.length > 0);

	return {
		title,
		text: normalizedLines.join("\n"),
	};
}

function isAbortError(err: unknown): boolean {
	return (
		err instanceof Error &&
		(err.name === "AbortError" || err.name === "TimeoutError" || /abort|timeout/i.test(err.message))
	);
}

export async function localWebSearch(
	query: string,
	opts: LocalWebSearchOptions = {},
): Promise<LocalWebSearchResult> {
	if (typeof query !== "string" || query.trim().length === 0) {
		throw new WebToolError("empty_query", "Search query must not be empty", 400);
	}

	const trimmedQuery = query.trim();
	const limit = clampInt(opts.limit, DEFAULT_SEARCH_LIMIT, 1, MAX_SEARCH_LIMIT);
	const timeoutMs =
		typeof opts.timeoutMs === "number" && Number.isFinite(opts.timeoutMs) && opts.timeoutMs > 0
			? Math.floor(opts.timeoutMs)
			: DEFAULT_TIMEOUT_MS;
	const fetchImpl = opts.fetchImpl ?? fetch;

	const endpoint = `https://html.duckduckgo.com/html/?q=${encodeURIComponent(trimmedQuery)}`;
	const controller = new AbortController();
	const timer = setTimeout(() => controller.abort("timeout"), timeoutMs);

	try {
		let res: Response;
		try {
			res = await fetchImpl(endpoint, {
				method: "GET",
				headers: {
					"User-Agent": DEFAULT_USER_AGENT,
					Accept: "text/html,application/xhtml+xml",
				},
				signal: controller.signal,
			});
		} catch (err) {
			if (controller.signal.aborted || isAbortError(err)) {
				throw new WebToolError("timeout", "Web search timeout", 504);
			}
			throw new WebToolError("fetch_failed", "Web search request failed", 502);
		}

		if (!res.ok) {
			throw new WebToolError("upstream_error", `Search upstream returned HTTP ${res.status}`, 502);
		}

		const { text: html } = await readResponseTextCapped(res, MAX_BODY_BYTES);
		const results = parseDuckDuckGoHtml(html, limit);
		return {
			results,
			source: "local-bridge:ddg",
		};
	} finally {
		clearTimeout(timer);
	}
}

export async function localWebFetch(
	rawUrl: string,
	opts: LocalWebFetchOptions = {},
): Promise<LocalWebFetchResult> {
	const maxChars = clampInt(opts.maxChars, DEFAULT_MAX_CHARS, 1, MAX_ALLOWED_CHARS);
	const timeoutMs =
		typeof opts.timeoutMs === "number" && Number.isFinite(opts.timeoutMs) && opts.timeoutMs > 0
			? Math.floor(opts.timeoutMs)
			: DEFAULT_TIMEOUT_MS;
	const fetchImpl = opts.fetchImpl ?? fetch;
	const lookupImpl = opts.lookupImpl ?? defaultDnsLookup;

	const controller = new AbortController();
	const timer = setTimeout(() => controller.abort("timeout"), timeoutMs);

	try {
		let currentUrl = rawUrl;
		let finalUrl = rawUrl;
		let finalResponse: Response | null = null;

		for (let hop = 0; hop <= MAX_REDIRECT_HOPS; hop++) {
			const validated = await validateFetchUrl(currentUrl, lookupImpl);
			finalUrl = validated.toString();

			let res: Response;
			try {
				res = await fetchImpl(finalUrl, {
					method: "GET",
					redirect: "manual",
					headers: {
						"User-Agent": DEFAULT_USER_AGENT,
						Accept: "text/html,application/xhtml+xml,text/plain;q=0.9,*/*;q=0.5",
					},
					signal: controller.signal,
				});
			} catch (err) {
				if (controller.signal.aborted || isAbortError(err)) {
					throw new WebToolError("timeout", "Web fetch timeout", 504);
				}
				throw new WebToolError("fetch_failed", "Web fetch request failed", 502);
			}

			if (
				res.status === 301 ||
				res.status === 302 ||
				res.status === 303 ||
				res.status === 307 ||
				res.status === 308
			) {
				await res.body?.cancel?.().catch(() => {});
				if (hop === MAX_REDIRECT_HOPS) {
					throw new WebToolError(
						"too_many_redirects",
						`Too many redirects (max ${MAX_REDIRECT_HOPS})`,
						400,
					);
				}
				const location = res.headers.get("location");
				if (!location) {
					throw new WebToolError("invalid_redirect", "Redirect missing Location header", 502);
				}
				try {
					currentUrl = new URL(location, validated).toString();
				} catch {
					throw new WebToolError("invalid_redirect", "Malformed redirect Location header", 502);
				}
				continue;
			}

			finalResponse = res;
			break;
		}

		if (!finalResponse) {
			throw new WebToolError("fetch_failed", "No response received", 502);
		}

		const contentType = finalResponse.headers.get("content-type") ?? "";
		const { text: rawBody, exceededCap } = await readResponseTextCapped(
			finalResponse,
			MAX_BODY_BYTES,
		);
		const extracted = extractTitleAndText(rawBody, contentType);
		const textTruncated = extracted.text.length > maxChars;
		const text = textTruncated ? extracted.text.slice(0, maxChars) : extracted.text;

		return {
			url: rawUrl,
			finalUrl,
			status: finalResponse.status,
			contentType,
			title: extracted.title,
			text,
			truncated: textTruncated || exceededCap,
		};
	} finally {
		clearTimeout(timer);
	}
}
