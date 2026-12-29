import { redactSecretString } from "./audit-log.js";
import type {
	AccountMasterLeaseManager,
	MasterChangedFrame,
	MasterFencedFrame,
	MasterPromoteResult,
} from "./master-lease.js";

export type AccountBridgePlatform = "windows" | "macos" | "linux" | "unknown";
export type AccountBridgeRole = "master" | "standby";
export type RequestedBridgeRole = AccountBridgeRole | "auto";

export interface AccountBridgeRecord {
	bridgeId: string;
	accountId: string;
	deviceName: string;
	platform: AccountBridgePlatform;
	role: AccountBridgeRole;
	online: boolean;
	lastSeenAt: string;
	localUrls?: string[];
}

export interface AccountMasterSnapshot {
	accountId: string;
	masterBridgeId: string | null;
	masterEpoch: number;
	leaseUntil: number | null;
	relayUrl: string;
	bridges: AccountBridgeRecord[];
}

export interface RegisterAccountBridgeInput {
	accountId: string;
	bridgeId: string;
	deviceName?: string;
	platform?: string;
	localUrls?: string[];
	requestedRole?: RequestedBridgeRole;
	takeover?: boolean;
	takeoverProof?: string;
	lastEpoch?: number;
	heartbeatSeq?: number;
	leaseManager: AccountMasterLeaseManager;
}

export type RegisterAccountBridgeResult =
	| {
			ok: true;
			record: AccountBridgeRecord;
			leaseResult: Extract<ReturnType<AccountMasterLeaseManager["register"]>, { ok: true }>;
	  }
	| {
			ok: false;
			leaseResult: Extract<ReturnType<AccountMasterLeaseManager["register"]>, { ok: false }>;
	  };

export interface PromoteAccountBridgeInput {
	accountId: string;
	bridgeId: string;
	leaseManager: AccountMasterLeaseManager;
	relayUrl?: string;
	heartbeatSeq?: number;
}

export type PromoteAccountBridgeResult =
	| {
			ok: true;
			snapshot: AccountMasterSnapshot;
			previousBridgeId: string | undefined;
			fencedFrame?: MasterFencedFrame;
			changedFrame: MasterChangedFrame;
			registeredFrame: MasterPromoteResult["registeredFrame"];
			masterEpoch: number;
	  }
	| {
			ok: false;
			status: 404;
			code: "bridge_not_found";
			message: string;
	  };

export interface AccountMasterRegistryOptions {
	now?: () => number;
}

const MAX_DEVICE_NAME_LEN = 128;
const MAX_LOCAL_URLS = 8;
const MAX_LOCAL_URL_LEN = 256;
const PRIVATE_KEY_MARKER_RE = /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/i;
const BEARER_TOKEN_RE = /\bBearer\s+\S+/i;
const API_KEY_TOKEN_RE = /\bsk-[A-Za-z0-9_-]{8,}/;
const JWT_TOKEN_RE = /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/;
const WINDOWS_ABS_PATH_RE = /^[a-zA-Z]:[\\/]/;
const UNIX_SENSITIVE_PATH_RE = /^\/(?:home|Users|root|etc|var|tmp|private|opt|srv|mnt)\//i;

function escapeRegExp(value: string): string {
	return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export function normalizeBridgePlatform(raw: string | undefined): AccountBridgePlatform {
	if (typeof raw !== "string") return "unknown";
	const normalized = raw.trim().toLowerCase();
	if (normalized === "windows" || normalized === "win32" || normalized === "win") {
		return "windows";
	}
	if (
		normalized === "macos" ||
		normalized === "darwin" ||
		normalized === "osx" ||
		normalized === "mac"
	) {
		return "macos";
	}
	if (normalized === "linux") {
		return "linux";
	}
	return "unknown";
}

export function sanitizeDeviceName(
	raw: string | undefined,
	fallback: string,
	identifier?: string,
): string {
	if (typeof raw !== "string") return fallback;
	const normalizedWhitespace = raw.replace(/[\t\r\n]+/g, " ");
	// biome-ignore lint/suspicious/noControlCharactersInRegex: strip remaining non-printable ASCII control characters
	const stripped = normalizedWhitespace.replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, "").trim();
	if (!stripped) return fallback;
	if (
		PRIVATE_KEY_MARKER_RE.test(raw) ||
		PRIVATE_KEY_MARKER_RE.test(stripped) ||
		BEARER_TOKEN_RE.test(raw) ||
		BEARER_TOKEN_RE.test(stripped) ||
		API_KEY_TOKEN_RE.test(raw) ||
		API_KEY_TOKEN_RE.test(stripped) ||
		JWT_TOKEN_RE.test(raw) ||
		JWT_TOKEN_RE.test(stripped) ||
		WINDOWS_ABS_PATH_RE.test(stripped) ||
		UNIX_SENSITIVE_PATH_RE.test(stripped)
	) {
		return fallback;
	}
	const trimmedId = (identifier ?? "").trim();
	if (trimmedId && stripped.toLowerCase() === trimmedId.toLowerCase()) {
		return fallback;
	}
	const escapedId = trimmedId ? escapeRegExp(trimmedId) : "";
	let redacted = redactSecretString(stripped);
	redacted = redacted
		.replace(/\b(?:https?|wss?):\/\/[^\s)\]]+/gi, " ")
		.replace(/\[[0-9a-fA-F]*:[0-9a-fA-F:]+\](?::\d{1,5})?/g, " ")
		.replace(/\b(?:\d{1,3}\.){3}\d{1,3}(?::\d{1,5})?\b/g, " ")
		.replace(/\blocalhost(?::\d{1,5})?\b/gi, " ")
		.replace(
			/\b[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+:\d{1,5}\b/gi,
			" ",
		)
		.replace(/(?<!\d):\d{2,5}\b/g, " ")
		.replace(/\(\s*br_[A-Za-z0-9_-]+\s*\)/gi, " ")
		.replace(/\[\s*br_[A-Za-z0-9_-]+\s*\]/gi, " ");
	if (escapedId) {
		redacted = redacted
			.replace(new RegExp(`\\(\\s*${escapedId}\\s*\\)`, "gi"), " ")
			.replace(new RegExp(`\\[\\s*${escapedId}\\s*\\]`, "gi"), " ");
	}
	redacted = redacted.replace(/(?<![A-Za-z0-9])br_[A-Za-z0-9_-]+(?![A-Za-z0-9_-])/gi, " ");
	if (escapedId) {
		redacted = redacted.replace(
			new RegExp(`(?<![A-Za-z0-9])${escapedId}(?![A-Za-z0-9])`, "gi"),
			" ",
		);
	}
	redacted = redacted
		.replace(/\(\s*[\s\-–—:|/·,_.;!?]*\)/g, " ")
		.replace(/\[\s*[\s\-–—:|/·,_.;!?]*\]/g, " ")
		.replace(/\s{2,}/g, " ")
		.replace(/^[\s\-–—:|/·,_.;!?]+|[\s\-–—:|/·,_.;!?]+$/g, "")
		.trim();
	if (!redacted || (trimmedId && redacted.toLowerCase() === trimmedId.toLowerCase())) {
		return fallback;
	}
	return redacted.slice(0, MAX_DEVICE_NAME_LEN);
}

export function sanitizeLocalUrls(raw: unknown): string[] | undefined {
	if (!Array.isArray(raw)) return undefined;
	const seen = new Set<string>();
	const urls: string[] = [];
	for (const entry of raw) {
		if (urls.length >= MAX_LOCAL_URLS) break;
		if (typeof entry !== "string") continue;
		const trimmed = entry.trim();
		if (!trimmed || trimmed.length > MAX_LOCAL_URL_LEN) continue;
		let parsed: URL;
		try {
			parsed = new URL(trimmed);
		} catch {
			continue;
		}
		if (parsed.protocol !== "http:" && parsed.protocol !== "https:") continue;
		if (parsed.username || parsed.password) continue;
		if (!parsed.hostname) continue;
		// Strip path, query parameters, and fragments so tokens or host paths can never leak.
		const origin = parsed.origin;
		if (origin === "null" || seen.has(origin)) continue;
		seen.add(origin);
		urls.push(origin);
	}
	return urls.length > 0 ? urls : undefined;
}

function cloneRecord(record: AccountBridgeRecord): AccountBridgeRecord {
	return {
		bridgeId: record.bridgeId,
		accountId: record.accountId,
		deviceName: record.deviceName,
		platform: record.platform,
		role: record.role,
		online: record.online,
		lastSeenAt: record.lastSeenAt,
		...(record.localUrls && record.localUrls.length > 0
			? { localUrls: [...record.localUrls] }
			: {}),
	};
}

function compareBridgeRecords(a: AccountBridgeRecord, b: AccountBridgeRecord): number {
	const rank = (r: AccountBridgeRecord): number => {
		if (r.role === "master") return 0;
		if (r.online) return 1;
		return 2;
	};
	const rankDiff = rank(a) - rank(b);
	if (rankDiff !== 0) return rankDiff;
	if (a.lastSeenAt !== b.lastSeenAt) {
		return b.lastSeenAt.localeCompare(a.lastSeenAt);
	}
	return a.bridgeId.localeCompare(b.bridgeId);
}

export class AccountMasterRegistry {
	private readonly accounts = new Map<string, Map<string, AccountBridgeRecord>>();
	private readonly bridgeToAccount = new Map<string, string>();
	private readonly now: () => number;

	constructor(options: AccountMasterRegistryOptions = {}) {
		this.now = options.now ?? (() => Date.now());
	}

	private getOrCreateAccountMap(accountId: string): Map<string, AccountBridgeRecord> {
		let map = this.accounts.get(accountId);
		if (!map) {
			map = new Map<string, AccountBridgeRecord>();
			this.accounts.set(accountId, map);
		}
		return map;
	}

	private upsertRecord(params: {
		accountId: string;
		bridgeId: string;
		deviceName?: string;
		platform?: string;
		localUrls?: string[];
		role: AccountBridgeRole;
		online: boolean;
		leaseManager?: AccountMasterLeaseManager;
	}): AccountBridgeRecord {
		const prevAccount = this.bridgeToAccount.get(params.bridgeId);
		if (prevAccount && prevAccount !== params.accountId) {
			if (params.leaseManager) {
				const prevLease = params.leaseManager.getLease(prevAccount);
				if (prevLease && prevLease.activeBridgeId === params.bridgeId) {
					params.leaseManager.release({
						accountId: prevAccount,
						bridgeId: params.bridgeId,
						masterEpoch: prevLease.masterEpoch,
					});
				}
			}
			this.accounts.get(prevAccount)?.delete(params.bridgeId);
		}
		const accountMap = this.getOrCreateAccountMap(params.accountId);
		const existing = accountMap.get(params.bridgeId);
		const lastSeenAt = new Date(this.now()).toISOString();

		const deviceName =
			params.deviceName !== undefined
				? sanitizeDeviceName(
						params.deviceName,
						existing?.deviceName ?? params.bridgeId,
						params.bridgeId,
					)
				: (existing?.deviceName ?? params.bridgeId);
		const platform =
			params.platform !== undefined
				? normalizeBridgePlatform(params.platform)
				: (existing?.platform ?? "unknown");
		const localUrls =
			params.localUrls !== undefined
				? sanitizeLocalUrls(params.localUrls)
				: existing?.localUrls;

		if (params.role === "master") {
			for (const other of accountMap.values()) {
				if (other.bridgeId !== params.bridgeId && other.role === "master") {
					other.role = "standby";
				}
			}
		}

		const record: AccountBridgeRecord = {
			bridgeId: params.bridgeId,
			accountId: params.accountId,
			deviceName,
			platform,
			role: params.role,
			online: params.online,
			lastSeenAt,
			...(localUrls && localUrls.length > 0 ? { localUrls } : {}),
		};
		accountMap.set(params.bridgeId, record);
		this.bridgeToAccount.set(params.bridgeId, params.accountId);
		return cloneRecord(record);
	}

	registerBridge(input: RegisterAccountBridgeInput): RegisterAccountBridgeResult {
		const {
			accountId,
			bridgeId,
			deviceName,
			platform,
			localUrls,
			requestedRole = "auto",
			takeover,
			takeoverProof,
			lastEpoch,
			heartbeatSeq,
			leaseManager,
		} = input;

		if (requestedRole === "standby") {
			const leaseResult = leaseManager.register({
				accountId,
				bridgeId,
				role: "standby",
				heartbeatSeq,
			});
			if (!leaseResult.ok) {
				return { ok: false, leaseResult };
			}
			const record = this.upsertRecord({
				accountId,
				bridgeId,
				deviceName,
				platform,
				localUrls,
				role: "standby",
				online: true,
				leaseManager,
			});
			return { ok: true, record, leaseResult };
		}

		const activeLease = leaseManager.getLease(accountId);
		if (activeLease && activeLease.activeBridgeId !== bridgeId) {
			const leaseResult = leaseManager.register({
				accountId,
				bridgeId,
				role: "standby",
				heartbeatSeq,
			});
			if (!leaseResult.ok) {
				return { ok: false, leaseResult };
			}
			const record = this.upsertRecord({
				accountId,
				bridgeId,
				deviceName,
				platform,
				localUrls,
				role: "standby",
				online: true,
				leaseManager,
			});
			return { ok: true, record, leaseResult };
		}

		const leaseResult = leaseManager.register({
			accountId,
			bridgeId,
			role: "master",
			takeover,
			takeoverProof,
			lastEpoch,
			heartbeatSeq,
		});
		if (!leaseResult.ok) {
			return { ok: false, leaseResult };
		}
		const record = this.upsertRecord({
			accountId,
			bridgeId,
			deviceName,
			platform,
			localUrls,
			role: "master",
			online: true,
			leaseManager,
		});
		return { ok: true, record, leaseResult };
	}

	recordRegisteredBridge(params: {
		accountId: string;
		bridgeId: string;
		deviceName?: string;
		platform?: string;
		localUrls?: string[];
		role: AccountBridgeRole;
		leaseManager?: AccountMasterLeaseManager;
	}): AccountBridgeRecord {
		return this.upsertRecord({
			...params,
			online: true,
		});
	}

	touchBridge(accountId: string, bridgeId: string, role?: AccountBridgeRole): void {
		const record = this.accounts.get(accountId)?.get(bridgeId);
		if (!record) return;
		record.online = true;
		record.lastSeenAt = new Date(this.now()).toISOString();
		if (role !== undefined) {
			record.role = role;
		}
	}

	markOffline(accountId: string, bridgeId: string): void {
		const record = this.accounts.get(accountId)?.get(bridgeId);
		if (!record) return;
		record.online = false;
		record.lastSeenAt = new Date(this.now()).toISOString();
	}

	getAccountIdForBridge(bridgeId: string): string | undefined {
		return this.bridgeToAccount.get(bridgeId);
	}

	hasBridge(accountId: string, bridgeId: string): boolean {
		return this.accounts.get(accountId)?.has(bridgeId) ?? false;
	}

	promoteBridge(input: PromoteAccountBridgeInput): PromoteAccountBridgeResult {
		const { accountId, bridgeId, leaseManager, relayUrl = "", heartbeatSeq } = input;
		const accountMap = this.accounts.get(accountId);
		const target = accountMap?.get(bridgeId);
		if (!accountMap || !target) {
			return {
				ok: false,
				status: 404,
				code: "bridge_not_found",
				message: "Bridge is not registered under this account",
			};
		}

		const promoted = leaseManager.promote({ accountId, bridgeId, heartbeatSeq });
		const nowIso = new Date(this.now()).toISOString();
		for (const entry of accountMap.values()) {
			entry.role = entry.bridgeId === bridgeId ? "master" : "standby";
		}
		target.lastSeenAt = nowIso;

		const snapshot = this.getAccountMasterSnapshot(accountId, leaseManager, relayUrl);
		return {
			ok: true,
			snapshot,
			previousBridgeId: promoted.previousBridgeId,
			fencedFrame: promoted.fencedFrame,
			changedFrame: promoted.changedFrame,
			registeredFrame: promoted.registeredFrame,
			masterEpoch: promoted.lease.masterEpoch,
		};
	}

	getAccountMasterSnapshot(
		accountId: string,
		leaseManager: AccountMasterLeaseManager,
		relayUrl: string,
	): AccountMasterSnapshot {
		const activeLease = leaseManager.getLease(accountId);
		const masterBridgeId = activeLease ? activeLease.activeBridgeId : null;
		const masterEpoch = activeLease
			? activeLease.masterEpoch
			: leaseManager.getEpoch(accountId);
		const leaseUntil = activeLease
			? Math.floor(this.now() + activeLease.remainingMs)
			: null;

		const accountMap = this.accounts.get(accountId);
		const bridges: AccountBridgeRecord[] = [];
		if (accountMap) {
			for (const entry of accountMap.values()) {
				const effectiveRole: AccountBridgeRole =
					masterBridgeId !== null && entry.bridgeId === masterBridgeId
						? "master"
						: "standby";
				entry.role = effectiveRole;
				bridges.push(cloneRecord(entry));
			}
			bridges.sort(compareBridgeRecords);
		}

		return {
			accountId,
			masterBridgeId,
			masterEpoch,
			leaseUntil,
			relayUrl,
			bridges,
		};
	}
}
