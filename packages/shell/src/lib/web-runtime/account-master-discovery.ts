/**
 * Zero-Config Account Master Bridge Auto-Discovery Client (Wave 3 Slice R2).
 *
 * Speaks the Slice R1 account registry HTTP contract:
 * - `GET  /v1/account/master-bridge`
 * - `POST /v1/account/master-bridge/promote`
 * - `GET  /v1/account/bridges`
 *
 * Security & Zero-Config invariants:
 * - Built-in public WSS relay URLs (`wss://api.naia.land` / `wss://api-dev.naia.land`),
 *   validated via `validateWssRelayUrl`.
 * - Fail-closed response validation: rejects non-`wss:` remote relay URLs and
 *   malformed snapshots.
 * - Never leaks account tokens or bearer credentials in errors, logs, or UI strings.
 * - Mobile (`isMobileNative === true`) ALWAYS resolves to public WSS relay auto-connect
 *   and never attempts `127.0.0.1` loopback or insecure LAN URLs.
 */

import { validateWssRelayUrl } from "../wss-relay-transport";

export type AccountRelayInstance = "prod" | "dev";

export const DEFAULT_PROD_PUBLIC_RELAY_URL = "wss://api.naia.land";
export const DEFAULT_DEV_PUBLIC_RELAY_URL = "wss://api-dev.naia.land";

export const DEFAULT_PROD_ACCOUNT_API_BASE_URL = "https://api.naia.land";
export const DEFAULT_DEV_ACCOUNT_API_BASE_URL = "https://api-dev.naia.land";

export type AccountBridgeRole = "master" | "standby";

export interface AccountBridgeSummary {
	bridgeId: string;
	deviceName: string;
	platform: string;
	role: AccountBridgeRole;
	online: boolean;
	lastSeenAt?: string | number | null;
}

export interface AccountMasterSnapshot {
	accountId: string;
	masterBridgeId: string | null;
	masterEpoch: number;
	leaseUntil: number | null;
	relayUrl: string;
	bridges: AccountBridgeSummary[];
}

export interface PromoteAccountMasterResult extends AccountMasterSnapshot {
	ok: true;
}

export type AccountMasterDiscoveryErrorCode =
	| "unauthorized"
	| "forbidden"
	| "not_found"
	| "invalid_config"
	| "invalid_relay_url"
	| "invalid_response"
	| "network_error"
	| "http_error";

export class AccountMasterDiscoveryError extends Error {
	readonly code: AccountMasterDiscoveryErrorCode;
	readonly status?: number;

	constructor(
		code: AccountMasterDiscoveryErrorCode,
		message: string,
		opts?: { status?: number; cause?: unknown },
	) {
		super(message);
		this.name = "AccountMasterDiscoveryError";
		this.code = code;
		this.status = opts?.status;
		if (opts?.cause !== undefined) {
			(this as { cause?: unknown }).cause = opts.cause;
		}
	}
}

export interface AccountMasterDiscoveryClientOptions {
	fetchImpl?: typeof fetch;
	defaultBaseUrl?: string;
	instance?: AccountRelayInstance;
}

export interface FetchAccountMasterParams {
	accountToken: string;
	baseUrl?: string;
	signal?: AbortSignal;
}

export interface PromotePcAsMasterParams {
	accountToken: string;
	baseUrl?: string;
	bridgeId: string;
	signal?: AbortSignal;
}

export interface ResolveZeroConfigBridgeTargetParams {
	snapshot: AccountMasterSnapshot;
	localBridgeId?: string | null;
	isMobileNative: boolean;
	allowLanFastPath?: boolean;
	preferredLanUrl?: string | null;
}

export type ZeroConfigBridgeTarget =
	| {
			mode: "relay";
			relayUrl: string;
			bridgeId: string;
			masterEpoch: number;
			reason: "mobile_auto_relay" | "account_auto_relay";
	  }
	| {
			mode: "http_local";
			bridgeId: string;
			masterEpoch: number;
			reason: "pc_local_master";
	  }
	| {
			mode: "http_lan_fastpath";
			directUrl: string;
			fallbackRelayUrl: string;
			bridgeId: string;
			masterEpoch: number;
			reason: "pc_lan_fastpath";
	  }
	| {
			mode: "no_master";
			reason: "no_master_registered";
	  };

const BRIDGE_ID_RE = /^[a-zA-Z0-9_-]{3,128}$/;

function isPlainObject(value: unknown): value is Record<string, unknown> {
	return value !== null && typeof value === "object" && !Array.isArray(value);
}

function isLoopbackHost(hostname: string): boolean {
	const normalized = hostname.trim().toLowerCase().replace(/^\[|\]$/g, "");
	return (
		normalized === "127.0.0.1" ||
		normalized === "localhost" ||
		normalized === "::1" ||
		normalized === "0.0.0.0"
	);
}

/**
 * Scrubs any secret-looking token strings before placing text into errors or UI metadata.
 */
function redactPotentialSecrets(raw: string, exactToken?: string): string {
	let cleaned = raw;
	if (exactToken && exactToken.trim().length > 0) {
		cleaned = cleaned.split(exactToken.trim()).join("[REDACTED]");
	}
	cleaned = cleaned
		.replace(/\bBearer\s+[A-Za-z0-9._~+/=-]+/gi, "Bearer [REDACTED]")
		.replace(/\bsk-(?:proj-|ant-|live-|test-)?[A-Za-z0-9_-]{8,}/g, "[REDACTED]")
		.replace(/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{4,}/g, "[REDACTED]");
	return cleaned;
}

function sanitizeDisplayField(value: unknown, fallback: string): string {
	if (typeof value !== "string") return fallback;
	const trimmed = value.trim();
	if (!trimmed) return fallback;
	const redacted = redactPotentialSecrets(trimmed);
	if (redacted !== trimmed) return fallback;
	return trimmed;
}

/**
 * Returns the built-in public WSS relay URL for the given instance (`prod` or `dev`),
 * validated fail-closed via `validateWssRelayUrl`.
 */
export function resolveDefaultPublicRelayUrl(
	instance: AccountRelayInstance = "prod",
): string {
	const candidate =
		instance === "dev"
			? DEFAULT_DEV_PUBLIC_RELAY_URL
			: DEFAULT_PROD_PUBLIC_RELAY_URL;
	const check = validateWssRelayUrl(candidate);
	if (!check.ok || check.url.protocol !== "wss:") {
		throw new AccountMasterDiscoveryError(
			"invalid_relay_url",
			"Built-in public relay URL failed WSS validation",
		);
	}
	return candidate;
}

export function resolveDefaultAccountApiBaseUrl(
	instance: AccountRelayInstance = "prod",
): string {
	return instance === "dev"
		? DEFAULT_DEV_ACCOUNT_API_BASE_URL
		: DEFAULT_PROD_ACCOUNT_API_BASE_URL;
}

/**
 * Validates a relay URL returned by the Account Registry API.
 * Rejects non-`wss:` remote URLs and embedded credentials fail-closed.
 * When `requireRemoteWss` is true (e.g. mobile native), loopback URLs are also rejected.
 */
export function validateAccountRelayUrl(
	rawUrl: unknown,
	opts?: { requireRemoteWss?: boolean },
): { ok: true; url: string } | { ok: false; reason: string } {
	if (typeof rawUrl !== "string" || rawUrl.trim().length === 0) {
		return { ok: false, reason: "Missing relayUrl in account master response" };
	}
	const trimmed = rawUrl.trim();
	const check = validateWssRelayUrl(trimmed);
	if (!check.ok) {
		return { ok: false, reason: check.reason };
	}
	if (opts?.requireRemoteWss) {
		if (check.url.protocol !== "wss:") {
			return {
				ok: false,
				reason: `Mobile requires wss:// relay URL (got ${check.url.protocol})`,
			};
		}
		if (isLoopbackHost(check.url.hostname)) {
			return {
				ok: false,
				reason: "Mobile relay URL must not target a loopback host",
			};
		}
	}
	return { ok: true, url: trimmed };
}

/**
 * Validates an optional power-user LAN / Tailscale direct URL for PC fast-path.
 * Accepts explicit `http://` or `https://` LAN/Tailscale hosts; rejects loopback,
 * embedded credentials, and non-HTTP(S) schemes.
 */
export function validateLanFastPathUrl(
	rawUrl: string | null | undefined,
): { ok: true; url: string } | { ok: false; reason: string } {
	if (typeof rawUrl !== "string" || rawUrl.trim().length === 0) {
		return { ok: false, reason: "Missing LAN/Tailscale URL" };
	}
	let parsed: URL;
	try {
		parsed = new URL(rawUrl.trim());
	} catch {
		return { ok: false, reason: "Malformed LAN/Tailscale URL" };
	}
	if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
		return {
			ok: false,
			reason: `Unsupported LAN/Tailscale URL scheme: ${parsed.protocol}`,
		};
	}
	if (!parsed.hostname || parsed.username || parsed.password) {
		return {
			ok: false,
			reason: "LAN/Tailscale URL must specify a host without credentials",
		};
	}
	if (isLoopbackHost(parsed.hostname)) {
		return {
			ok: false,
			reason: "LAN/Tailscale fast-path URL cannot be a loopback address",
		};
	}
	const normalized = `${parsed.origin}${parsed.pathname.replace(/\/+$/, "")}`;
	return { ok: true, url: normalized };
}

function normalizeAccountApiBaseUrl(rawBaseUrl: string): string {
	let parsed: URL;
	try {
		parsed = new URL(rawBaseUrl.trim());
	} catch {
		throw new AccountMasterDiscoveryError(
			"invalid_config",
			"Invalid account API baseUrl",
		);
	}
	if (parsed.username || parsed.password) {
		throw new AccountMasterDiscoveryError(
			"invalid_config",
			"Credentials in account API baseUrl are forbidden",
		);
	}
	if (
		parsed.protocol !== "https:" &&
		!(parsed.protocol === "http:" && isLoopbackHost(parsed.hostname))
	) {
		throw new AccountMasterDiscoveryError(
			"invalid_config",
			`Account API baseUrl must use https:// (got ${parsed.protocol})`,
		);
	}
	return `${parsed.origin}${parsed.pathname.replace(/\/+$/, "")}`;
}

function parseBridgeSummaryList(rawList: unknown): AccountBridgeSummary[] {
	if (!Array.isArray(rawList)) {
		throw new AccountMasterDiscoveryError(
			"invalid_response",
			"Account master response is missing a valid bridges array",
		);
	}
	const result: AccountBridgeSummary[] = [];
	for (const entry of rawList) {
		if (!isPlainObject(entry)) {
			throw new AccountMasterDiscoveryError(
				"invalid_response",
				"Invalid bridge summary item in account master response",
			);
		}
		if (typeof entry.bridgeId !== "string" || entry.bridgeId.trim().length === 0) {
			throw new AccountMasterDiscoveryError(
				"invalid_response",
				"Bridge summary item is missing bridgeId",
			);
		}
		const bridgeId = entry.bridgeId.trim();
		const role: AccountBridgeRole =
			entry.role === "master" ? "master" : "standby";
		const online = typeof entry.online === "boolean" ? entry.online : false;
		const lastSeenAt =
			typeof entry.lastSeenAt === "string" ||
			typeof entry.lastSeenAt === "number" ||
			entry.lastSeenAt === null
				? entry.lastSeenAt
				: undefined;
		result.push({
			bridgeId,
			deviceName: sanitizeDisplayField(entry.deviceName, bridgeId),
			platform: sanitizeDisplayField(entry.platform, "unknown"),
			role,
			online,
			...(lastSeenAt !== undefined ? { lastSeenAt } : {}),
		});
	}
	return result;
}

function parseAccountMasterSnapshot(body: unknown): AccountMasterSnapshot {
	if (!isPlainObject(body)) {
		throw new AccountMasterDiscoveryError(
			"invalid_response",
			"Account master response must be a JSON object",
		);
	}
	if (typeof body.accountId !== "string" || body.accountId.trim().length === 0) {
		throw new AccountMasterDiscoveryError(
			"invalid_response",
			"Account master response is missing accountId",
		);
	}
	let masterBridgeId: string | null;
	if (body.masterBridgeId === null) {
		masterBridgeId = null;
	} else if (
		typeof body.masterBridgeId === "string" &&
		body.masterBridgeId.trim().length > 0
	) {
		masterBridgeId = body.masterBridgeId.trim();
	} else {
		throw new AccountMasterDiscoveryError(
			"invalid_response",
			"Account master response has invalid masterBridgeId",
		);
	}
	if (
		typeof body.masterEpoch !== "number" ||
		!Number.isInteger(body.masterEpoch) ||
		body.masterEpoch < 0
	) {
		throw new AccountMasterDiscoveryError(
			"invalid_response",
			"Account master response has invalid masterEpoch",
		);
	}
	let leaseUntil: number | null;
	if (body.leaseUntil === null || body.leaseUntil === undefined) {
		leaseUntil = null;
	} else if (
		typeof body.leaseUntil === "number" &&
		Number.isFinite(body.leaseUntil)
	) {
		leaseUntil = body.leaseUntil;
	} else {
		throw new AccountMasterDiscoveryError(
			"invalid_response",
			"Account master response has invalid leaseUntil",
		);
	}

	const relayCheck = validateAccountRelayUrl(body.relayUrl);
	if (!relayCheck.ok) {
		throw new AccountMasterDiscoveryError("invalid_relay_url", relayCheck.reason);
	}

	const bridges = parseBridgeSummaryList(body.bridges);

	return {
		accountId: body.accountId.trim(),
		masterBridgeId,
		masterEpoch: body.masterEpoch,
		leaseUntil,
		relayUrl: relayCheck.url,
		bridges,
	};
}

function extractSafeErrorMessage(
	body: unknown,
	fallback: string,
	accountToken: string,
): string {
	if (isPlainObject(body)) {
		const raw =
			typeof body.message === "string" && body.message.trim().length > 0
				? body.message.trim()
				: typeof body.error === "string" && body.error.trim().length > 0
					? body.error.trim()
					: "";
		if (raw) {
			return redactPotentialSecrets(raw, accountToken);
		}
	}
	return fallback;
}

export class AccountMasterDiscoveryClient {
	private readonly fetchImpl: typeof fetch;
	private readonly defaultBaseUrl: string;

	constructor(options?: AccountMasterDiscoveryClientOptions) {
		this.fetchImpl = options?.fetchImpl ?? fetch;
		this.defaultBaseUrl =
			options?.defaultBaseUrl ??
			resolveDefaultAccountApiBaseUrl(options?.instance ?? "prod");
	}

	/**
	 * Queries `GET /v1/account/master-bridge` and validates the account master snapshot fail-closed.
	 */
	async fetchAccountMaster(
		params: FetchAccountMasterParams,
	): Promise<AccountMasterSnapshot> {
		const token = params.accountToken?.trim() ?? "";
		if (!token) {
			throw new AccountMasterDiscoveryError(
				"unauthorized",
				"Account authentication token is required",
				{ status: 401 },
			);
		}
		const baseUrl = normalizeAccountApiBaseUrl(
			params.baseUrl ?? this.defaultBaseUrl,
		);
		const body = await this.requestJson({
			method: "GET",
			url: `${baseUrl}/v1/account/master-bridge`,
			accountToken: token,
			signal: params.signal,
		});
		return parseAccountMasterSnapshot(body);
	}

	/**
	 * Promotes a registered PC bridge to active Master via `POST /v1/account/master-bridge/promote`.
	 */
	async promotePcAsMaster(
		params: PromotePcAsMasterParams,
	): Promise<PromoteAccountMasterResult> {
		const token = params.accountToken?.trim() ?? "";
		if (!token) {
			throw new AccountMasterDiscoveryError(
				"unauthorized",
				"Account authentication token is required",
				{ status: 401 },
			);
		}
		const bridgeId = params.bridgeId?.trim() ?? "";
		if (!bridgeId || !BRIDGE_ID_RE.test(bridgeId)) {
			throw new AccountMasterDiscoveryError(
				"invalid_config",
				"A valid bridgeId is required to promote a Master Bridge",
			);
		}
		const baseUrl = normalizeAccountApiBaseUrl(
			params.baseUrl ?? this.defaultBaseUrl,
		);
		const body = await this.requestJson({
			method: "POST",
			url: `${baseUrl}/v1/account/master-bridge/promote`,
			accountToken: token,
			body: { bridgeId },
			signal: params.signal,
		});
		if (isPlainObject(body) && body.ok === false) {
			throw new AccountMasterDiscoveryError(
				"http_error",
				extractSafeErrorMessage(
					body,
					"Failed to promote Master Bridge",
					token,
				),
			);
		}
		const snapshot = parseAccountMasterSnapshot(body);
		return {
			ok: true,
			...snapshot,
		};
	}

	/**
	 * Lists bridges registered under the authenticated account (`GET /v1/account/bridges`).
	 */
	async listAccountBridges(
		params: FetchAccountMasterParams,
	): Promise<AccountBridgeSummary[]> {
		const token = params.accountToken?.trim() ?? "";
		if (!token) {
			throw new AccountMasterDiscoveryError(
				"unauthorized",
				"Account authentication token is required",
				{ status: 401 },
			);
		}
		const baseUrl = normalizeAccountApiBaseUrl(
			params.baseUrl ?? this.defaultBaseUrl,
		);
		const body = await this.requestJson({
			method: "GET",
			url: `${baseUrl}/v1/account/bridges`,
			accountToken: token,
			signal: params.signal,
		});
		const rawList = Array.isArray(body)
			? body
			: isPlainObject(body)
				? body.bridges
				: null;
		return parseBridgeSummaryList(rawList);
	}

	private async requestJson(opts: {
		method: "GET" | "POST";
		url: string;
		accountToken: string;
		body?: Record<string, unknown>;
		signal?: AbortSignal;
	}): Promise<unknown> {
		let res: Response;
		try {
			const headers: Record<string, string> = {
				Accept: "application/json",
				Authorization: `Bearer ${opts.accountToken}`,
			};
			if (opts.body !== undefined) {
				headers["Content-Type"] = "application/json";
			}
			res = await this.fetchImpl(opts.url, {
				method: opts.method,
				headers,
				...(opts.body !== undefined ? { body: JSON.stringify(opts.body) } : {}),
				signal: opts.signal,
			});
		} catch (err) {
			const safeMsg = redactPotentialSecrets(
				err instanceof Error ? err.message : "Network request failed",
				opts.accountToken,
			);
			throw new AccountMasterDiscoveryError("network_error", safeMsg, {
				cause: err,
			});
		}

		const parsedBody = await res.json().catch(() => undefined);

		if (res.status === 401) {
			throw new AccountMasterDiscoveryError(
				"unauthorized",
				extractSafeErrorMessage(
					parsedBody,
					"Account authentication required (401)",
					opts.accountToken,
				),
				{ status: 401 },
			);
		}
		if (res.status === 403) {
			throw new AccountMasterDiscoveryError(
				"forbidden",
				extractSafeErrorMessage(
					parsedBody,
					"Bridge does not belong to this account (403)",
					opts.accountToken,
				),
				{ status: 403 },
			);
		}
		if (res.status === 404) {
			throw new AccountMasterDiscoveryError(
				"not_found",
				extractSafeErrorMessage(
					parsedBody,
					"Account master bridge not found (404)",
					opts.accountToken,
				),
				{ status: 404 },
			);
		}
		if (res.status < 200 || res.status >= 300) {
			throw new AccountMasterDiscoveryError(
				"http_error",
				extractSafeErrorMessage(
					parsedBody,
					`Account master discovery failed (HTTP ${res.status})`,
					opts.accountToken,
				),
				{ status: res.status },
			);
		}

		return parsedBody;
	}
}

/**
 * Pure zero-config routing resolver for PC and Mobile clients.
 *
 * - No registered master (`masterBridgeId === null`): returns `no_master`.
 * - Mobile (`isMobileNative === true`): ALWAYS resolves to `relay` (`mobile_auto_relay`)
 *   using a validated remote `wss://` relay URL; blocks loopback (`127.0.0.1`) and
 *   insecure LAN overrides.
 * - PC that IS the Master (`localBridgeId === masterBridgeId`): returns `http_local`.
 * - PC when another PC is Master:
 *   - If `allowLanFastPath === true` and `preferredLanUrl` is a valid LAN/Tailscale URL:
 *     returns `http_lan_fastpath` with `fallbackRelayUrl`.
 *   - Otherwise (zero-config default): returns `relay` (`account_auto_relay`).
 */
export function resolveZeroConfigBridgeTarget(
	params: ResolveZeroConfigBridgeTargetParams,
): ZeroConfigBridgeTarget {
	const {
		snapshot,
		localBridgeId,
		isMobileNative,
		allowLanFastPath = false,
		preferredLanUrl,
	} = params;

	const masterBridgeId =
		typeof snapshot.masterBridgeId === "string"
			? snapshot.masterBridgeId.trim()
			: null;
	if (!masterBridgeId) {
		return {
			mode: "no_master",
			reason: "no_master_registered",
		};
	}

	const relayCheck = validateAccountRelayUrl(snapshot.relayUrl, {
		requireRemoteWss: isMobileNative,
	});
	if (!relayCheck.ok) {
		throw new AccountMasterDiscoveryError("invalid_relay_url", relayCheck.reason);
	}

	if (isMobileNative) {
		return {
			mode: "relay",
			relayUrl: relayCheck.url,
			bridgeId: masterBridgeId,
			masterEpoch: snapshot.masterEpoch,
			reason: "mobile_auto_relay",
		};
	}

	const normalizedLocalId = localBridgeId?.trim() ?? "";
	if (normalizedLocalId && normalizedLocalId === masterBridgeId) {
		return {
			mode: "http_local",
			bridgeId: masterBridgeId,
			masterEpoch: snapshot.masterEpoch,
			reason: "pc_local_master",
		};
	}

	if (allowLanFastPath) {
		const lanCheck = validateLanFastPathUrl(preferredLanUrl);
		if (lanCheck.ok) {
			return {
				mode: "http_lan_fastpath",
				directUrl: lanCheck.url,
				fallbackRelayUrl: relayCheck.url,
				bridgeId: masterBridgeId,
				masterEpoch: snapshot.masterEpoch,
				reason: "pc_lan_fastpath",
			};
		}
	}

	return {
		mode: "relay",
		relayUrl: relayCheck.url,
		bridgeId: masterBridgeId,
		masterEpoch: snapshot.masterEpoch,
		reason: "account_auto_relay",
	};
}
