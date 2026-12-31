export const BRIDGE_STATE_PROTOCOL_VERSION = 1 as const;
export const BRIDGE_STATE_SCHEMA_VERSION = 1 as const;

export const MASTER_STATE_DOMAINS = [
	"settings",
	"memory",
	"conversations",
	"apps",
] as const;

export type MasterStateDomain = (typeof MASTER_STATE_DOMAINS)[number];
export type MasterStateConflictPolicy = "reject" | "conflict_copy";

export const VALID_REASONING_EFFORTS = ["low", "medium", "high", "xhigh"] as const;
export type ReasoningEffort = (typeof VALID_REASONING_EFFORTS)[number];

export function normalizeReasoningEffort(raw: unknown): ReasoningEffort | undefined {
	if (typeof raw !== "string") return undefined;
	const trimmed = raw.trim().toLowerCase();
	return (VALID_REASONING_EFFORTS as readonly string[]).includes(trimmed)
		? (trimmed as ReasoningEffort)
		: undefined;
}

/**
 * Non-secret shared brain routing tuple stored in the Master Bridge `settings` domain
 * so all paired devices (PC / mobile / web) converge on the active adapter, model,
 * and reasoning effort.
 */
export interface MasterBrainRouting {
	bridgeAdapter?: string;
	bridgeModel?: string;
	bridgeReasoningEffort?: ReasoningEffort;
	bridgeLocalOpenAiModel?: string;
	bridgeEndpoint?: string;
	bridgeRoutingUpdatedAt?: number;
}

export function extractMasterBrainRouting(settingsPayload: unknown): MasterBrainRouting | null {
	if (!settingsPayload || typeof settingsPayload !== "object" || Array.isArray(settingsPayload)) {
		return null;
	}
	const rec = settingsPayload as Record<string, unknown>;
	const bridgeAdapter =
		typeof rec.bridgeAdapter === "string" && rec.bridgeAdapter.trim().length > 0
			? rec.bridgeAdapter.trim()
			: undefined;
	const bridgeModel =
		typeof rec.bridgeModel === "string" && rec.bridgeModel.trim().length > 0
			? rec.bridgeModel.trim()
			: undefined;
	const bridgeReasoningEffort = normalizeReasoningEffort(rec.bridgeReasoningEffort);
	const bridgeLocalOpenAiModel =
		typeof rec.bridgeLocalOpenAiModel === "string" && rec.bridgeLocalOpenAiModel.trim().length > 0
			? rec.bridgeLocalOpenAiModel.trim()
			: undefined;
	const bridgeEndpoint =
		typeof rec.bridgeEndpoint === "string" && rec.bridgeEndpoint.trim().length > 0
			? rec.bridgeEndpoint.trim()
			: undefined;
	const bridgeRoutingUpdatedAt =
		typeof rec.bridgeRoutingUpdatedAt === "number" &&
		Number.isFinite(rec.bridgeRoutingUpdatedAt) &&
		rec.bridgeRoutingUpdatedAt > 0
			? rec.bridgeRoutingUpdatedAt
			: undefined;

	if (
		!bridgeAdapter &&
		!bridgeModel &&
		!bridgeReasoningEffort &&
		!bridgeLocalOpenAiModel &&
		!bridgeEndpoint &&
		bridgeRoutingUpdatedAt === undefined
	) {
		return null;
	}
	return {
		...(bridgeAdapter ? { bridgeAdapter } : {}),
		...(bridgeModel ? { bridgeModel } : {}),
		...(bridgeReasoningEffort ? { bridgeReasoningEffort } : {}),
		...(bridgeLocalOpenAiModel ? { bridgeLocalOpenAiModel } : {}),
		...(bridgeEndpoint ? { bridgeEndpoint } : {}),
		...(bridgeRoutingUpdatedAt !== undefined ? { bridgeRoutingUpdatedAt } : {}),
	};
}

export interface MasterPersonaFields {
	personality: string;
	tone: string;
	rules: string;
	greeting: string;
	direct: string;
}

/**
 * Non-secret persona settings stored under `personaSync` in the Master Bridge
 * `settings` domain so all paired devices (PC / mobile / external web) converge
 * on the same agent persona without leaking secrets.
 */
export interface MasterPersonaSettings {
	agentName?: string;
	userName?: string;
	honorific?: string;
	speechStyle?: string;
	persona?: string;
	personaDisabled?: boolean;
	personaFields?: MasterPersonaFields;
	userPersona?: string;
	activeCardId?: string | null;
	personaUpdatedAt: number;
}

export function extractMasterPersonaSettings(
	settingsPayload: unknown,
): MasterPersonaSettings | null {
	if (
		!settingsPayload ||
		typeof settingsPayload !== "object" ||
		Array.isArray(settingsPayload)
	) {
		return null;
	}
	const root = settingsPayload as Record<string, unknown>;
	const raw =
		root.personaSync &&
		typeof root.personaSync === "object" &&
		!Array.isArray(root.personaSync)
			? (root.personaSync as Record<string, unknown>)
			: root;

	const personaUpdatedAt =
		typeof raw.personaUpdatedAt === "number" &&
		Number.isFinite(raw.personaUpdatedAt) &&
		raw.personaUpdatedAt > 0
			? raw.personaUpdatedAt
			: undefined;
	if (personaUpdatedAt === undefined) {
		return null;
	}

	const out: MasterPersonaSettings = { personaUpdatedAt };
	if (typeof raw.agentName === "string") {
		out.agentName = raw.agentName.trim();
	}
	if (typeof raw.userName === "string") {
		out.userName = raw.userName.trim();
	}
	if (typeof raw.honorific === "string") {
		out.honorific = raw.honorific.trim();
	}
	if (typeof raw.speechStyle === "string" && raw.speechStyle.trim().length > 0) {
		out.speechStyle = raw.speechStyle.trim();
	}
	if (typeof raw.persona === "string") {
		out.persona = raw.persona;
	}
	if (typeof raw.personaDisabled === "boolean") {
		out.personaDisabled = raw.personaDisabled;
	}
	if (
		raw.personaFields &&
		typeof raw.personaFields === "object" &&
		!Array.isArray(raw.personaFields)
	) {
		const f = raw.personaFields as Record<string, unknown>;
		out.personaFields = {
			personality: typeof f.personality === "string" ? f.personality : "",
			tone: typeof f.tone === "string" ? f.tone : "",
			rules: typeof f.rules === "string" ? f.rules : "",
			greeting: typeof f.greeting === "string" ? f.greeting : "",
			direct: typeof f.direct === "string" ? f.direct : "",
		};
	}
	if (typeof raw.userPersona === "string") {
		out.userPersona = raw.userPersona;
	}
	if (raw.activeCardId === null) {
		out.activeCardId = null;
	} else if (
		typeof raw.activeCardId === "string" &&
		raw.activeCardId.trim().length > 0
	) {
		out.activeCardId = raw.activeCardId.trim();
	}
	return out;
}

export const MAX_MASTER_STATE_PATCH_BYTES = 4 * 1024 * 1024; // 4 MiB
export const MASTER_STATE_DEVICE_ID_RE = /^[A-Za-z0-9._-]{1,128}$/;

const MAX_TRAVERSAL_DEPTH = 64;

const PROTOTYPE_POLLUTION_KEYS = new Set([
	"__proto__",
	"constructor",
	"prototype",
]);

/**
 * Matches secret key names (exact or snake/kebab/dot-separated suffix, case-insensitive).
 */
const SECRET_KEY_SEP_SUFFIX_RE =
	/(?:^|[_.\-\s])(api_?key|secret|token|password|passwd|private_?key|refresh_?token|access_?token|client_?secret|authorization|cookie|credential|oauth_?secret)$/i;

/**
 * Matches camelCase / PascalCase secret key suffixes (e.g. openaiApiKey, myRefreshToken, appOAuthSecret).
 */
const SECRET_KEY_CAMEL_SUFFIX_RE =
	/[a-z0-9](?:ApiKey|APIKey|Secret|Token|Password|Passwd|PrivateKey|RefreshToken|AccessToken|ClientSecret|Authorization|Cookie|Credential|OauthSecret|OAuthSecret)$/;

const SECRET_VALUE_PATTERNS: readonly RegExp[] = [
	/^sk-[A-Za-z0-9_-]{16,}/,
	/^AIza[0-9A-Za-z_-]{20,}/,
	/^gh[po]_[A-Za-z0-9]{20,}/,
	/-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/,
	/^Bearer\s+\S{12,}/i,
];

export class MasterStateError extends Error {
	constructor(
		public readonly status: number,
		public readonly error: string,
		public readonly retryable = false,
		public readonly details?: Record<string, unknown>,
		message = error,
	) {
		super(message);
		this.name = "MasterStateError";
	}
}

export function isMasterStateDomain(value: unknown): value is MasterStateDomain {
	return (
		typeof value === "string" &&
		(MASTER_STATE_DOMAINS as readonly string[]).includes(value)
	);
}

export function isValidMasterStateDeviceId(value: unknown): value is string {
	return (
		typeof value === "string" &&
		value !== "." &&
		value !== ".." &&
		MASTER_STATE_DEVICE_ID_RE.test(value)
	);
}

function isSecretKeyName(key: string): boolean {
	return SECRET_KEY_SEP_SUFFIX_RE.test(key) || SECRET_KEY_CAMEL_SUFFIX_RE.test(key);
}

function isSecretStringValue(value: string): boolean {
	const trimmed = value.trim();
	if (trimmed.length === 0) return false;
	for (const pattern of SECRET_VALUE_PATTERNS) {
		if (pattern.test(trimmed)) return true;
	}
	return false;
}

function sanitizeKeySegment(key: string): string {
	const cleaned = key.replace(/[^A-Za-z0-9_.-]/g, "_");
	return cleaned.length > 64 ? `${cleaned.slice(0, 64)}...` : cleaned;
}

/**
 * Fail-closed recursive guard that rejects prototype-pollution keys and any
 * secret key names or credential-like string values in master state payloads.
 * Never includes offending secret values in error messages or details.
 */
export function assertNoSecretsInMasterState(payload: unknown): void {
	const seen = new WeakSet<object>();

	const visit = (value: unknown, keyPath: string, depth: number): void => {
		if (depth > MAX_TRAVERSAL_DEPTH) {
			throw new MasterStateError(
				400,
				"invalid_payload",
				false,
				{ path: keyPath },
				"Payload exceeds maximum nesting depth",
			);
		}

		if (value === null || value === undefined) return;

		if (typeof value === "string") {
			if (isSecretStringValue(value)) {
				throw new MasterStateError(
					400,
					"secret_field_forbidden",
					false,
					{ path: keyPath },
					`Secret value is forbidden in master state at ${keyPath}`,
				);
			}
			return;
		}

		if (typeof value === "number") {
			if (!Number.isFinite(value)) {
				throw new MasterStateError(
					400,
					"invalid_payload",
					false,
					{ path: keyPath },
					"Non-finite number is not allowed in master state",
				);
			}
			return;
		}

		if (typeof value === "boolean") return;

		if (typeof value !== "object") {
			throw new MasterStateError(
				400,
				"invalid_payload",
				false,
				{ path: keyPath },
				"Payload must be JSON-serializable",
			);
		}

		if (seen.has(value)) {
			throw new MasterStateError(
				400,
				"invalid_payload",
				false,
				{ path: keyPath },
				"Circular reference is not allowed in master state",
			);
		}
		seen.add(value);

		try {
			if (Array.isArray(value)) {
				for (let i = 0; i < value.length; i++) {
					visit(value[i], `${keyPath}[${i}]`, depth + 1);
				}
				return;
			}

			for (const key of Object.getOwnPropertyNames(value)) {
				const childPath = `${keyPath}.${sanitizeKeySegment(key)}`;
				if (PROTOTYPE_POLLUTION_KEYS.has(key)) {
					throw new MasterStateError(
						400,
						"invalid_payload",
						false,
						{ path: childPath },
						`Disallowed object key at ${childPath}`,
					);
				}
				if (isSecretKeyName(key)) {
					throw new MasterStateError(
						400,
						"secret_field_forbidden",
						false,
						{ path: childPath },
						`Secret field is forbidden in master state at ${childPath}`,
					);
				}
				visit((value as Record<string, unknown>)[key], childPath, depth + 1);
			}
		} finally {
			seen.delete(value);
		}
	};

	visit(payload, "$", 0);
}

export interface MasterStateDomainMeta {
	rev: number;
	updatedAt: string;
}

export interface MasterStateMetaResponse {
	protocolVersion: typeof BRIDGE_STATE_PROTOCOL_VERSION;
	schemaVersion: typeof BRIDGE_STATE_SCHEMA_VERSION;
	bridgeId: string;
	role: string;
	masterEpoch: number;
	stateRev: number;
	domains: Record<MasterStateDomain, MasterStateDomainMeta>;
	updatedAt: string;
}

export interface MasterStateSnapshotResponse {
	protocolVersion: typeof BRIDGE_STATE_PROTOCOL_VERSION;
	schemaVersion: typeof BRIDGE_STATE_SCHEMA_VERSION;
	bridgeId: string;
	masterEpoch: number;
	stateRev: number;
	unchanged: boolean;
	data: Partial<Record<MasterStateDomain, unknown>>;
	updatedAt: string;
}

export interface MasterStatePatchRequest {
	baseRev: number;
	masterEpoch: number;
	deviceId: string;
	domain: MasterStateDomain;
	payload: unknown;
	conflictPolicy?: MasterStateConflictPolicy;
}

export interface MasterStatePatchResponse {
	ok: true;
	stateRev: number;
	domainRev: number;
	masterEpoch: number;
	domain: MasterStateDomain;
	updatedAt: string;
	conflictBackupPath?: string;
}
