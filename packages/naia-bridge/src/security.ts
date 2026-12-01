import dns from "node:dns/promises";
import type { ServerResponse } from "node:http";
import net from "node:net";
import path from "node:path";

export type DnsLookupFn = (
	hostname: string,
) => Promise<Array<{ address: string; family: number }>>;

export interface OpenAiValidationOptions {
	allowLanOpenAi?: boolean;
	dnsLookup?: DnsLookupFn;
}

const MODEL_NAME_RE = /^[a-zA-Z0-9._:/-]{1,128}$/;
const SSH_TARGET_RE = /^[a-zA-Z0-9._-]+@[a-zA-Z0-9.-]+$/;

function escapeRegex(value: string): string {
	return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function isLoopbackBindHost(bindHost: string): boolean {
	const normalized = bindHost.trim().toLowerCase();
	return (
		normalized === "127.0.0.1" ||
		normalized === "localhost" ||
		normalized === "::1" ||
		normalized === "[::1]"
	);
}

/**
 * [H1] Strict Host header check to defeat DNS rebinding.
 */
export function validateHostHeader(
	hostHeader: string | undefined,
	bindHost: string,
	actualPort: number,
): boolean {
	if (!hostHeader || typeof hostHeader !== "string") return false;
	const portStr = String(actualPort);
	const loopbackRe = new RegExp(
		`^(127\\.0\\.0\\.1|localhost|\\[::1\\]):${escapeRegex(portStr)}$`,
		"i",
	);
	if (loopbackRe.test(hostHeader)) return true;

	if (!isLoopbackBindHost(bindHost)) {
		const hostPattern = bindHost.includes(":") && !bindHost.startsWith("[")
			? `\\[${escapeRegex(bindHost)}\\]`
			: escapeRegex(bindHost);
		const explicitRe = new RegExp(`^${hostPattern}:${escapeRegex(portStr)}$`, "i");
		return explicitRe.test(hostHeader);
	}
	return false;
}

/**
 * [H1] Strict Origin parsing via `new URL()` (protocol + hostname exact match).
 * Prefix matches such as `http://localhost.evil.com` are rejected.
 */
export function validateOriginHeader(
	originHeader: string | undefined,
	extraAllowedOrigins: string[] = [],
): { allowed: boolean; origin: string | null } {
	if (originHeader === undefined) {
		return { allowed: true, origin: null };
	}
	if (typeof originHeader !== "string" || originHeader === "null") {
		return { allowed: false, origin: null };
	}

	let parsed: URL;
	try {
		parsed = new URL(originHeader);
	} catch {
		return { allowed: false, origin: null };
	}
	if (parsed.origin !== originHeader) {
		return { allowed: false, origin: null };
	}

	const proto = parsed.protocol;
	const host = parsed.hostname.toLowerCase();

	if (proto === "https:" && (host === "www.naia.land" || host === "dev.naia.land")) {
		return { allowed: true, origin: parsed.origin };
	}
	if (
		proto === "http:" &&
		(host === "localhost" || host === "127.0.0.1" || host === "[::1]")
	) {
		return { allowed: true, origin: parsed.origin };
	}

	for (const rawAllowed of extraAllowedOrigins) {
		try {
			const allowedUrl = new URL(rawAllowed);
			const portMatches = allowedUrl.port === "" || allowedUrl.port === parsed.port;
			if (
				allowedUrl.protocol === proto &&
				allowedUrl.hostname.toLowerCase() === host &&
				portMatches
			) {
				return { allowed: true, origin: parsed.origin };
			}
		} catch {
			// ignore invalid configured origin
		}
	}

	return { allowed: false, origin: null };
}

/**
 * [H2] PNA + CORP + CORS response headers for crossOriginIsolated web tabs.
 */
export function applyCorsPnaHeaders(
	res: ServerResponse,
	allowedOrigin: string | null,
): void {
	res.setHeader("Cross-Origin-Resource-Policy", "cross-origin");
	res.setHeader("Vary", "Origin, Access-Control-Request-Private-Network");
	if (allowedOrigin) {
		res.setHeader("Access-Control-Allow-Origin", allowedOrigin);
		res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
		res.setHeader("Access-Control-Allow-Headers", "Content-Type, Authorization");
		res.setHeader("Access-Control-Allow-Private-Network", "true");
	}
}

function classifyIpv4(ip: string): "blocked" | "loopback" | "private" | "public" {
	const parts = ip.split(".").map((n) => Number(n));
	if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
		return "blocked";
	}
	const [a, b] = parts;
	// Always blocked: 0.0.0.0/8, link-local 169.254.0.0/16, multicast 224.0.0.0/4, reserved 240.0.0.0/4
	if (a === 0) return "blocked";
	if (a === 169 && b === 254) return "blocked";
	if (a >= 224) return "blocked";
	// Loopback: 127.0.0.0/8
	if (a === 127) return "loopback";
	// Private RFC1918 + Tailscale CGNAT (100.64.0.0/10)
	if (a === 10) return "private";
	if (a === 172 && b >= 16 && b <= 31) return "private";
	if (a === 192 && b === 168) return "private";
	if (a === 100 && b >= 64 && b <= 127) return "private";
	return "public";
}

function classifyIp(rawAddress: string): "blocked" | "loopback" | "private" | "public" {
	const addr = rawAddress.trim().toLowerCase().replace(/^\[|\]$/g, "");
	const family = net.isIP(addr);
	if (family === 4) {
		return classifyIpv4(addr);
	}
	if (family === 6) {
		// Handle IPv4-mapped IPv6 addresses (e.g. ::ffff:169.254.169.254 or ::ffff:127.0.0.1)
		const v4Mapped = addr.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/i);
		if (v4Mapped) {
			return classifyIpv4(v4Mapped[1]);
		}
		if (addr === "::" || addr === "0:0:0:0:0:0:0:0") return "blocked";
		if (addr === "::1" || addr === "0:0:0:0:0:0:0:1") return "loopback";
		// Link-local fe80::/10 (fe80..febf)
		if (/^fe[89ab][0-9a-f]:/i.test(addr)) return "blocked";
		// Multicast ff00::/8
		if (addr.startsWith("ff")) return "blocked";
		// Unique Local Address fc00::/7 (fc00..fdff)
		if (/^f[cd][0-9a-f]{2}:/i.test(addr)) return "private";
		return "public";
	}
	return "blocked";
}

/**
 * [H5] SSRF guard for local-openai endpoints.
 */
export async function validateOpenAiEndpoint(
	rawUrl: string,
	options: OpenAiValidationOptions = {},
): Promise<{ ok: true; url: URL } | { ok: false; reason: string }> {
	if (!rawUrl || typeof rawUrl !== "string") {
		return { ok: false, reason: "Missing local-openai endpoint URL" };
	}

	let parsed: URL;
	try {
		parsed = new URL(rawUrl);
	} catch {
		return { ok: false, reason: "Invalid URL" };
	}

	if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
		return { ok: false, reason: `Unsupported URL scheme: ${parsed.protocol}` };
	}

	if (parsed.username || parsed.password) {
		return { ok: false, reason: "Credentials in endpoint URL are forbidden" };
	}

	const hostname = parsed.hostname.replace(/^\[|\]$/g, "");
	if (!hostname) {
		return { ok: false, reason: "Missing hostname" };
	}

	let resolved: Array<{ address: string; family: number }>;
	const literalFamily = net.isIP(hostname);
	if (literalFamily !== 0) {
		resolved = [{ address: hostname, family: literalFamily }];
	} else {
		const lookup =
			options.dnsLookup ??
			((host: string) => dns.lookup(host, { all: true, verbatim: true }));
		try {
			resolved = await lookup(hostname);
		} catch {
			return { ok: false, reason: `DNS lookup failed for ${hostname}` };
		}
	}

	if (!resolved || resolved.length === 0) {
		return { ok: false, reason: `No IP addresses resolved for ${hostname}` };
	}

	const allowLan = options.allowLanOpenAi === true;
	for (const entry of resolved) {
		const cls = classifyIp(entry.address);
		if (cls === "blocked") {
			return { ok: false, reason: `Blocked IP address: ${entry.address}` };
		}
		if (cls === "public") {
			return { ok: false, reason: `Public IP address forbidden for local-openai: ${entry.address}` };
		}
		if (cls === "private" && !allowLan) {
			return {
				ok: false,
				reason: `Private LAN IP ${entry.address} requires --allow-lan-openai`,
			};
		}
	}

	return { ok: true, url: parsed };
}

/**
 * [H4] Model name validation (rejects leading '-' and unsafe characters).
 */
export function validateModelName(model: string): boolean {
	if (typeof model !== "string") return false;
	if (model.startsWith("-")) return false;
	return MODEL_NAME_RE.test(model);
}

/**
 * [H4] SSH target validation against strict regex and --ssh-allow whitelist.
 */
export function validateSshTarget(target: string, sshAllow: string[]): boolean {
	if (typeof target !== "string") return false;
	if (target.startsWith("-")) return false;
	if (!SSH_TARGET_RE.test(target)) return false;
	return sshAllow.includes(target);
}

/**
 * [H4] Workspace cwd validation against --workspace-allow roots.
 */
export function validateWorkspaceCwd(cwd: string, workspaceAllow: string[]): string | null {
	if (typeof cwd !== "string" || cwd.trim().length === 0) return null;
	if (workspaceAllow.length === 0) return null;
	const resolvedCwd = path.resolve(cwd);
	for (const root of workspaceAllow) {
		const resolvedRoot = path.resolve(root);
		const rel = path.relative(resolvedRoot, resolvedCwd);
		if (rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel))) {
			return resolvedCwd;
		}
	}
	return null;
}

/**
 * [H4] Reject client-supplied bin or env overrides.
 */
export function rejectDisallowedRequestFields(body: Record<string, unknown>): string | null {
	if ("bin" in body && body.bin !== undefined) {
		return "Client-supplied 'bin' override is forbidden";
	}
	if ("env" in body && body.env !== undefined) {
		return "Client-supplied 'env' override is forbidden";
	}
	return null;
}
