import dns from "node:dns/promises";
import fs from "node:fs";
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

export function isLoopbackBindHost(bindHost: string): boolean {
	const normalized = bindHost.trim().toLowerCase();
	return (
		normalized === "127.0.0.1" ||
		normalized === "localhost" ||
		normalized === "::1" ||
		normalized === "[::1]"
	);
}

export function isLoopbackRemoteAddress(addr: string | undefined): boolean {
	if (!addr) return false;
	const normalized = addr.trim().toLowerCase();
	return (
		normalized === "127.0.0.1" ||
		normalized === "::1" ||
		normalized === "::ffff:127.0.0.1"
	);
}

const HOSTNAME_LABEL_RE = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i;

/**
 * Validates and canonicalizes a single `--allow-host` / `NAIA_BRIDGE_ALLOWED_HOSTS` entry.
 * Accepts IPv4, IPv6 (bare or bracketed), or valid DNS hostname.
 * Rejects wildcards (`*`), schemes, paths, ports, whitespace/CRLF, control chars,
 * and unspecified wildcard bind addresses (`0.0.0.0`, `::`).
 */
export function normalizeAllowedHost(raw: string): string | null {
	if (typeof raw !== "string" || raw.length === 0) return null;
	if (/[\s\x00-\x1f\x7f*\/?#\\@]/.test(raw)) return null;

	if (raw.startsWith("[") || raw.endsWith("]")) {
		if (!raw.startsWith("[") || !raw.endsWith("]")) return null;
		const inner = raw.slice(1, -1);
		if (!inner || net.isIP(inner) !== 6) return null;
		const lower = inner.toLowerCase();
		if (lower === "::" || lower === "0:0:0:0:0:0:0:0") return null;
		return `[${lower}]`;
	}

	if (raw.includes(":")) {
		if (net.isIP(raw) !== 6) return null;
		const lower = raw.toLowerCase();
		if (lower === "::" || lower === "0:0:0:0:0:0:0:0") return null;
		return `[${lower}]`;
	}

	if (net.isIP(raw) === 4) {
		if (raw === "0.0.0.0") return null;
		return raw;
	}

	if (raw.length > 253 || raw.startsWith(".") || raw.endsWith(".")) return null;
	const labels = raw.split(".");
	if (labels.some((label) => !HOSTNAME_LABEL_RE.test(label))) return null;
	if (/^\d+$/.test(labels[labels.length - 1])) return null;
	return raw.toLowerCase();
}

export function parseAllowedHostsEnv(raw: string | undefined): string[] {
	if (raw === undefined || raw === "") return [];
	if (typeof raw !== "string") {
		throw new Error("Invalid NAIA_BRIDGE_ALLOWED_HOSTS value");
	}
	if (/[\r\n\t\x00-\x1f\x7f]/.test(raw)) {
		throw new Error("Invalid NAIA_BRIDGE_ALLOWED_HOSTS value: control characters are forbidden");
	}
	const result: string[] = [];
	const seen = new Set<string>();
	for (const part of raw.split(",")) {
		const candidate = part.replace(/^ +| +$/g, "");
		if (!candidate) continue;
		const normalized = normalizeAllowedHost(candidate);
		if (!normalized) {
			throw new Error(`Invalid NAIA_BRIDGE_ALLOWED_HOSTS entry: ${candidate}`);
		}
		if (!seen.has(normalized)) {
			seen.add(normalized);
			result.push(normalized);
		}
	}
	return result;
}

/**
 * [H1] Strict Host header check to defeat DNS rebinding.
 */
export function validateHostHeader(
	hostHeader: string | undefined,
	bindHost: string,
	actualPort: number,
	allowedHosts: readonly string[] = [],
): boolean {
	if (!hostHeader || typeof hostHeader !== "string") return false;
	if (/[\s\x00-\x1f\x7f]/.test(hostHeader)) return false;
	if (!Number.isInteger(actualPort) || actualPort < 1 || actualPort > 65535) return false;
	const portStr = String(actualPort);
	const loopbackRe = new RegExp(
		`^(127\\.0\\.0\\.1|localhost|\\[::1\\]):${escapeRegex(portStr)}$`,
		"i",
	);
	if (loopbackRe.test(hostHeader)) return true;

	const normalizedHostHeader = hostHeader.toLowerCase();

	if (!isLoopbackBindHost(bindHost)) {
		const canonicalBind = normalizeAllowedHost(bindHost.trim());
		if (canonicalBind && normalizedHostHeader === `${canonicalBind}:${portStr}`) {
			return true;
		}
	}

	if (Array.isArray(allowedHosts) && allowedHosts.length > 0) {
		for (const rawAllowed of allowedHosts) {
			const canonical = normalizeAllowedHost(rawAllowed);
			if (!canonical) continue;
			if (normalizedHostHeader === `${canonical}:${portStr}`) {
				return true;
			}
		}
	}
	return false;
}

const EXACT_ALLOWED_ORIGINS = new Set<string>([
	"tauri://localhost",
	"http://tauri.localhost",
	"https://tauri.localhost",
	"https://localhost",
	"https://www.naia.land",
	"https://dev.naia.land",
]);

function collectExtraAllowedOrigins(extraAllowedOrigins: string[]): string[] {
	const fromEnv = (process.env.NAIA_BRIDGE_ALLOWED_ORIGINS ?? "")
		.split(",")
		.map((s) => s.trim())
		.filter(Boolean);
	return [...extraAllowedOrigins.map((s) => s.trim()).filter(Boolean), ...fromEnv];
}

/**
 * [H1] Strict Origin validation (raw exact-match first for non-standard schemes like
 * `tauri://localhost` where WHATWG `new URL(...).origin === "null"`, then strict
 * `new URL()` protocol + hostname matching). Prefix matches such as
 * `http://localhost.evil.com` are rejected fail-closed.
 */
export function validateOriginHeader(
	originHeader: string | undefined,
	extraAllowedOrigins: string[] = [],
): { allowed: boolean; origin: string | null } {
	if (originHeader === undefined) {
		return { allowed: true, origin: null };
	}
	if (typeof originHeader !== "string" || originHeader.length === 0 || originHeader === "null") {
		return { allowed: false, origin: null };
	}

	// Pre-check exact-match allowlist BEFORE new URL() to defeat WHATWG
	// new URL("tauri://localhost").origin === "null" and enforce exact portless https://localhost
	if (EXACT_ALLOWED_ORIGINS.has(originHeader)) {
		return { allowed: true, origin: originHeader };
	}

	const allExtra = collectExtraAllowedOrigins(extraAllowedOrigins);
	if (allExtra.includes(originHeader)) {
		return { allowed: true, origin: originHeader };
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

	if (
		proto === "http:" &&
		(host === "localhost" || host === "127.0.0.1" || host === "[::1]")
	) {
		return { allowed: true, origin: parsed.origin };
	}

	for (const rawAllowed of allExtra) {
		try {
			const allowedUrl = new URL(rawAllowed);
			if (allowedUrl.origin === "null") continue;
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
		res.setHeader(
			"Access-Control-Allow-Methods",
			"GET, POST, PUT, PATCH, DELETE, OPTIONS",
		);
		res.setHeader(
			"Access-Control-Allow-Headers",
			"Content-Type, Authorization, X-Naia-Approval-Token, X-Naia-User-Action, Idempotency-Key, X-Naia-Protocol-Version, X-Chunk-Sha256, If-Match, If-None-Match, X-Attachment-Filename, X-Master-Epoch, X-Device-Id, Range",
		);
		res.setHeader(
			"Access-Control-Expose-Headers",
			"ETag, X-Chunk-Sha256, X-Sync-Total-Size, X-Sync-Eof, X-Sync-Workspace-Rev, Content-Disposition, Content-Range, Accept-Ranges, X-Naia-File-Size, X-Naia-Slice-Offset",
		);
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

	let candidate = rawUrl.trim();
	if (!candidate) {
		return { ok: false, reason: "Missing local-openai endpoint URL" };
	}
	if (
		!candidate.includes("://") &&
		/^(?:127\.\d+\.\d+\.\d+|localhost|\[::1\])(?::\d+)?(?:\/.*)?$/i.test(candidate)
	) {
		candidate = `http://${candidate}`;
	}

	let parsed: URL;
	try {
		parsed = new URL(candidate);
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

function resolveRealPathWithMissingTail(targetPath: string): string | null {
	const resolved = path.resolve(targetPath);
	const tailSegments: string[] = [];
	let probe = resolved;
	while (true) {
		try {
			const realProbe = fs.realpathSync(probe);
			return tailSegments.length > 0
				? path.resolve(realProbe, ...tailSegments.reverse())
				: realProbe;
		} catch (err: unknown) {
			const code = (err as NodeJS.ErrnoException)?.code;
			if (code !== "ENOENT" && code !== "ENOTDIR") {
				return null;
			}
			const parent = path.dirname(probe);
			if (parent === probe) return null;
			tailSegments.push(path.basename(probe));
			probe = parent;
		}
	}
}

/**
 * [H4] Workspace cwd validation against --workspace-allow roots using fs.realpathSync
 * to prevent symlink escapes outside allowed roots.
 */
export function validateWorkspaceCwd(cwd: string, workspaceAllow: string[]): string | null {
	if (typeof cwd !== "string" || cwd.trim().length === 0) return null;
	if (workspaceAllow.length === 0) return null;
	const realCwd = resolveRealPathWithMissingTail(cwd);
	if (!realCwd) return null;
	for (const root of workspaceAllow) {
		if (typeof root !== "string" || root.trim().length === 0) continue;
		const realRoot = resolveRealPathWithMissingTail(root);
		if (!realRoot) continue;
		const rel = path.relative(realRoot, realCwd);
		if (rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel))) {
			return realCwd;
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
