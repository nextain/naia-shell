import type { IncomingMessage } from "node:http";
import type { VerifiedAccountRequest } from "./relay-server.js";

export const ACCOUNT_VERIFY_TIMEOUT_MS = 5_000;
export const MAX_BEARER_TOKEN_BYTES = 4_096;
export const MAX_ACCOUNT_ID_LEN = 128;
export const MAX_VERIFY_RESPONSE_BYTES = 64 * 1024;

// Single ASCII space after "Bearer", printable non-whitespace ASCII token bounded to MAX_BEARER_TOKEN_BYTES.
const STRICT_BEARER_HEADER_RE = /^Bearer ([\x21-\x7e]{1,4096})$/i;
// biome-ignore lint/suspicious/noControlCharactersInRegex: reject whitespace and ASCII control characters in account IDs
const DISALLOWED_ACCOUNT_ID_CHARS_RE = /[\s\x00-\x1f\x7f]/;

export interface AccountRequestVerifierOptions {
	timeoutMs?: number;
	fetchImpl?: typeof fetch;
}

function isStrictLoopbackHost(hostname: string): boolean {
	const normalized = hostname.trim().toLowerCase().replace(/^\[|\]$/g, "");
	return normalized === "127.0.0.1" || normalized === "::1" || normalized === "localhost";
}

/**
 * Validate the upstream account verification URL fail-closed.
 * Requires https:// except for strict loopback hosts (127.0.0.1, ::1, localhost).
 * Rejects embedded credentials, fragments, and non-HTTP(S) schemes.
 */
export function validateAccountVerifyUrl(rawUrl: string): string {
	if (typeof rawUrl !== "string" || rawUrl.trim().length === 0) {
		throw new Error("Invalid --account-verify-url: URL must be a non-empty string");
	}
	const trimmed = rawUrl.trim();
	let parsed: URL;
	try {
		parsed = new URL(trimmed);
	} catch {
		throw new Error("Invalid --account-verify-url: malformed URL");
	}
	if (parsed.username || parsed.password) {
		throw new Error("Invalid --account-verify-url: credentials in URL are forbidden");
	}
	if (parsed.hash) {
		throw new Error("Invalid --account-verify-url: URL fragment is forbidden");
	}
	if (!parsed.hostname) {
		throw new Error("Invalid --account-verify-url: missing host");
	}
	if (parsed.protocol === "https:") {
		return parsed.toString();
	}
	if (parsed.protocol === "http:") {
		if (isStrictLoopbackHost(parsed.hostname)) {
			return parsed.toString();
		}
		throw new Error(
			"Invalid --account-verify-url: plain http:// is only allowed for loopback hosts (127.0.0.1, ::1, localhost); use https://",
		);
	}
	throw new Error(
		`Invalid --account-verify-url: unsupported scheme '${parsed.protocol}'; use https://`,
	);
}

/**
 * Validate the public relay WebSocket URL fail-closed.
 * Requires wss:// for non-loopback hosts; ws:// is allowed only for strict loopback hosts.
 * Rejects embedded credentials, query strings, fragments, and non-WS(S) schemes.
 */
export function validatePublicRelayUrl(rawUrl: string): string {
	if (typeof rawUrl !== "string" || rawUrl.trim().length === 0) {
		throw new Error("Invalid --public-relay-url: URL must be a non-empty string");
	}
	const trimmed = rawUrl.trim();
	let parsed: URL;
	try {
		parsed = new URL(trimmed);
	} catch {
		throw new Error("Invalid --public-relay-url: malformed URL");
	}
	if (parsed.username || parsed.password) {
		throw new Error("Invalid --public-relay-url: credentials in URL are forbidden");
	}
	if (parsed.hash) {
		throw new Error("Invalid --public-relay-url: URL fragment is forbidden");
	}
	if (parsed.search) {
		throw new Error("Invalid --public-relay-url: query string is forbidden");
	}
	if (!parsed.hostname) {
		throw new Error("Invalid --public-relay-url: missing host");
	}
	if (parsed.protocol === "wss:") {
		return parsed.toString().replace(/\/+$/, "");
	}
	if (parsed.protocol === "ws:") {
		if (isStrictLoopbackHost(parsed.hostname)) {
			return parsed.toString().replace(/\/+$/, "");
		}
		throw new Error(
			"Invalid --public-relay-url: plain ws:// is only allowed for loopback hosts (127.0.0.1, ::1, localhost); use wss://",
		);
	}
	throw new Error(
		`Invalid --public-relay-url: unsupported scheme '${parsed.protocol}'; use wss://`,
	);
}

/**
 * Extract and strictly validate a caller's Authorization Bearer token locally
 * before making any upstream verification request.
 */
export function extractBearerToken(req: IncomingMessage): string | null {
	const raw = req.headers.authorization;
	if (typeof raw !== "string") {
		return null;
	}
	const match = STRICT_BEARER_HEADER_RE.exec(raw);
	if (!match) {
		return null;
	}
	const token = match[1];
	if (token.length === 0 || token.length > MAX_BEARER_TOKEN_BYTES) {
		return null;
	}
	return token;
}

function pickOwnAccountIdField(obj: Record<string, unknown>): unknown {
	if (Object.hasOwn(obj, "id") && obj.id !== undefined) {
		return obj.id;
	}
	if (Object.hasOwn(obj, "user_id") && obj.user_id !== undefined) {
		return obj.user_id;
	}
	if (Object.hasOwn(obj, "accountId") && obj.accountId !== undefined) {
		return obj.accountId;
	}
	return undefined;
}

/**
 * Extract a validated account ID from an upstream JSON verification response.
 * Supports top-level fields (`id`, `user_id`, `accountId`) as well as wrapped
 * `{ data: { id | user_id | accountId } }` and `{ user: { id | user_id | accountId } }`
 * envelopes (e.g. Gateway `/v1/auth/me` `{ success: true, data: { id } }`).
 * Fails closed (`null`) if `success === false`.
 */
export function extractVerifiedAccountId(payload: unknown): string | null {
	if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
		return null;
	}
	const obj = payload as Record<string, unknown>;
	if (Object.hasOwn(obj, "success") && obj.success === false) {
		return null;
	}
	let raw = pickOwnAccountIdField(obj);
	if (
		raw === undefined &&
		Object.hasOwn(obj, "data") &&
		obj.data &&
		typeof obj.data === "object" &&
		!Array.isArray(obj.data)
	) {
		raw = pickOwnAccountIdField(obj.data as Record<string, unknown>);
	}
	if (
		raw === undefined &&
		Object.hasOwn(obj, "user") &&
		obj.user &&
		typeof obj.user === "object" &&
		!Array.isArray(obj.user)
	) {
		raw = pickOwnAccountIdField(obj.user as Record<string, unknown>);
	}
	if (typeof raw !== "string") {
		return null;
	}
	const trimmed = raw.trim();
	if (trimmed.length === 0 || trimmed.length > MAX_ACCOUNT_ID_LEN) {
		return null;
	}
	if (DISALLOWED_ACCOUNT_ID_CHARS_RE.test(trimmed)) {
		return null;
	}
	return trimmed;
}

async function readBoundedResponseText(res: Response, maxBytes: number): Promise<string | null> {
	if (!res.body) {
		const text = await res.text();
		return Buffer.byteLength(text, "utf8") <= maxBytes ? text : null;
	}
	const reader = res.body.getReader();
	const chunks: Uint8Array[] = [];
	let totalBytes = 0;
	try {
		while (true) {
			const { done, value } = await reader.read();
			if (done) break;
			if (!value) continue;
			totalBytes += value.byteLength;
			if (totalBytes > maxBytes) {
				await reader.cancel().catch(() => {});
				return null;
			}
			chunks.push(value);
		}
	} finally {
		reader.releaseLock();
	}
	return Buffer.concat(chunks, totalBytes).toString("utf8");
}

/**
 * Build a fail-closed RelayServerOptions.verifyAccountRequest function backed by
 * an HTTP(S) GET verification endpoint (e.g. https://api-dev.naia.land/v1/auth/me).
 *
 * Security invariants:
 * - Rejects missing or non-Bearer Authorization headers locally without contacting upstream.
 * - Forwards ONLY the caller's validated Authorization: Bearer <token> header.
 * - Uses redirect: "error" to prevent SSRF redirect following.
 * - Enforces strict AbortSignal.timeout(5000) by default.
 * - Accepts ONLY HTTP 200 with valid JSON containing a safe string account ID.
 * - Never logs Bearer tokens.
 */
export function createAccountRequestVerifier(
	verifyUrl: string,
	options: AccountRequestVerifierOptions = {},
): (req: IncomingMessage) => Promise<VerifiedAccountRequest | null> {
	const normalizedUrl = validateAccountVerifyUrl(verifyUrl);
	const timeoutMs = options.timeoutMs ?? ACCOUNT_VERIFY_TIMEOUT_MS;
	if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
		throw new Error("Invalid account verifier timeoutMs");
	}
	const fetchImpl = options.fetchImpl ?? fetch;

	return async (req: IncomingMessage): Promise<VerifiedAccountRequest | null> => {
		const token = extractBearerToken(req);
		if (!token) {
			return null;
		}
		try {
			const res = await fetchImpl(normalizedUrl, {
				method: "GET",
				headers: {
					authorization: `Bearer ${token}`,
					accept: "application/json",
				},
				redirect: "error",
				signal: AbortSignal.timeout(timeoutMs),
			});
			if (res.status !== 200) {
				await res.body?.cancel().catch(() => {});
				return null;
			}
			const rawText = await readBoundedResponseText(res, MAX_VERIFY_RESPONSE_BYTES);
			if (rawText === null) {
				return null;
			}
			const parsed: unknown = JSON.parse(rawText);
			const accountId = extractVerifiedAccountId(parsed);
			return accountId ? { accountId } : null;
		} catch {
			return null;
		}
	};
}