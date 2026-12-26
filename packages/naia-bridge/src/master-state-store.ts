import { randomUUID } from "node:crypto";
import { mkdir, open, readFile, rename, rm } from "node:fs/promises";
import path from "node:path";
import {
	assertNoSecretsInMasterState,
	BRIDGE_STATE_PROTOCOL_VERSION,
	BRIDGE_STATE_SCHEMA_VERSION,
	isMasterStateDomain,
	isValidMasterStateDeviceId,
	MASTER_STATE_DOMAINS,
	type MasterStateConflictPolicy,
	type MasterStateDomain,
	MasterStateError,
	type MasterStateMetaResponse,
	type MasterStatePatchResponse,
	type MasterStateSnapshotResponse,
} from "./master-state-contract.js";

export interface MasterStateStoreOptions {
	stateDir: string;
	now?: () => number;
}

interface StoredDomainState {
	rev: number;
	updatedAt: string;
	payload: unknown;
}

interface PersistedMasterStateFile {
	protocolVersion: typeof BRIDGE_STATE_PROTOCOL_VERSION;
	schemaVersion: typeof BRIDGE_STATE_SCHEMA_VERSION;
	stateRev: number;
	updatedAt: string;
	domains: Record<MasterStateDomain, StoredDomainState>;
}

export interface GetMasterStateMetaInput {
	bridgeId: string;
	role: string;
	masterEpoch: number;
}

export interface GetMasterStateSnapshotInput {
	bridgeId: string;
	masterEpoch: number;
	domains?: readonly MasterStateDomain[];
	sinceRev?: number;
}

export interface ApplyMasterStatePatchInput {
	baseRev: number;
	masterEpoch: number;
	deviceId: string;
	domain: MasterStateDomain;
	payload: unknown;
	conflictPolicy?: MasterStateConflictPolicy;
	assertCommitAllowed?: () => void | Promise<void>;
}

async function atomicWriteFile(filePath: string, data: string): Promise<void> {
	await mkdir(path.dirname(filePath), { recursive: true, mode: 0o700 });
	const tmpPath = `${filePath}.${process.pid}.${randomUUID()}.tmp`;
	try {
		const handle = await open(tmpPath, "wx", 0o600);
		try {
			await handle.writeFile(data, "utf8");
			await handle.sync();
		} finally {
			await handle.close();
		}
		await rename(tmpPath, filePath);
	} finally {
		await rm(tmpPath, { force: true });
	}
}

function defaultDomainPayload(domain: MasterStateDomain): unknown {
	return domain === "settings" ? {} : [];
}

function createEmptyState(nowIso: string): PersistedMasterStateFile {
	return {
		protocolVersion: BRIDGE_STATE_PROTOCOL_VERSION,
		schemaVersion: BRIDGE_STATE_SCHEMA_VERSION,
		stateRev: 0,
		updatedAt: nowIso,
		domains: {
			settings: { rev: 0, updatedAt: nowIso, payload: {} },
			memory: { rev: 0, updatedAt: nowIso, payload: [] },
			conversations: { rev: 0, updatedAt: nowIso, payload: [] },
			apps: { rev: 0, updatedAt: nowIso, payload: [] },
		},
	};
}

function formatUtcStampForFilename(ms: number): string {
	return new Date(ms).toISOString().replace(/[:.]/g, "-");
}

function isValidStoredDomain(value: unknown): value is StoredDomainState {
	if (!value || typeof value !== "object" || Array.isArray(value)) return false;
	const rec = value as Record<string, unknown>;
	return (
		typeof rec.rev === "number" &&
		Number.isSafeInteger(rec.rev) &&
		rec.rev >= 0 &&
		typeof rec.updatedAt === "string" &&
		rec.payload !== undefined
	);
}

export class MasterStateStore {
	readonly masterStateDir: string;
	readonly stateFilePath: string;
	readonly conflictsDir: string;

	private readonly now: () => number;
	private state: PersistedMasterStateFile | null = null;
	private mutex: Promise<void> = Promise.resolve();

	constructor(options: MasterStateStoreOptions) {
		this.masterStateDir = path.join(path.resolve(options.stateDir), "master-state");
		this.stateFilePath = path.join(this.masterStateDir, "state.json");
		this.conflictsDir = path.join(this.masterStateDir, ".conflicts");
		this.now = options.now ?? (() => Date.now());
	}

	private withMutex<T>(fn: () => Promise<T>): Promise<T> {
		const prev = this.mutex;
		let release!: () => void;
		this.mutex = new Promise<void>((resolve) => {
			release = resolve;
		});
		return prev.then(async () => {
			try {
				return await fn();
			} finally {
				release();
			}
		});
	}

	private async ensureLoaded(): Promise<PersistedMasterStateFile> {
		if (this.state) return this.state;
		const nowIso = new Date(this.now()).toISOString();
		try {
			const raw = await readFile(this.stateFilePath, "utf8");
			const parsed = JSON.parse(raw) as Partial<PersistedMasterStateFile> | null;
			if (
				parsed &&
				typeof parsed === "object" &&
				parsed.protocolVersion === BRIDGE_STATE_PROTOCOL_VERSION &&
				parsed.schemaVersion === BRIDGE_STATE_SCHEMA_VERSION &&
				typeof parsed.stateRev === "number" &&
				Number.isSafeInteger(parsed.stateRev) &&
				parsed.stateRev >= 0 &&
				typeof parsed.updatedAt === "string" &&
				parsed.domains &&
				typeof parsed.domains === "object"
			) {
				const domains = {} as Record<MasterStateDomain, StoredDomainState>;
				for (const domain of MASTER_STATE_DOMAINS) {
					const rawDomain = (parsed.domains as Record<string, unknown>)[domain];
					if (isValidStoredDomain(rawDomain)) {
						domains[domain] = {
							rev: rawDomain.rev,
							updatedAt: rawDomain.updatedAt,
							payload: rawDomain.payload,
						};
					} else {
						domains[domain] = {
							rev: 0,
							updatedAt: parsed.updatedAt,
							payload: defaultDomainPayload(domain),
						};
					}
				}
				this.state = {
					protocolVersion: BRIDGE_STATE_PROTOCOL_VERSION,
					schemaVersion: BRIDGE_STATE_SCHEMA_VERSION,
					stateRev: parsed.stateRev,
					updatedAt: parsed.updatedAt,
					domains,
				};
				return this.state;
			}
			throw new MasterStateError(
				500,
				"corrupt_master_state",
				false,
				undefined,
				"Persisted master state file is invalid",
			);
		} catch (error) {
			if ((error as NodeJS.ErrnoException)?.code === "ENOENT") {
				this.state = createEmptyState(nowIso);
				return this.state;
			}
			throw error;
		}
	}

	async getMeta(input: GetMasterStateMetaInput): Promise<MasterStateMetaResponse> {
		return this.withMutex(async () => {
			const state = await this.ensureLoaded();
			return {
				protocolVersion: BRIDGE_STATE_PROTOCOL_VERSION,
				schemaVersion: BRIDGE_STATE_SCHEMA_VERSION,
				bridgeId: input.bridgeId,
				role: input.role,
				masterEpoch: input.masterEpoch,
				stateRev: state.stateRev,
				domains: {
					settings: {
						rev: state.domains.settings.rev,
						updatedAt: state.domains.settings.updatedAt,
					},
					memory: {
						rev: state.domains.memory.rev,
						updatedAt: state.domains.memory.updatedAt,
					},
					conversations: {
						rev: state.domains.conversations.rev,
						updatedAt: state.domains.conversations.updatedAt,
					},
					apps: {
						rev: state.domains.apps.rev,
						updatedAt: state.domains.apps.updatedAt,
					},
				},
				updatedAt: state.updatedAt,
			};
		});
	}

	async getSnapshot(
		input: GetMasterStateSnapshotInput,
	): Promise<MasterStateSnapshotResponse> {
		if (
			input.sinceRev !== undefined &&
			(!Number.isSafeInteger(input.sinceRev) || input.sinceRev < 0)
		) {
			throw new MasterStateError(400, "invalid_query");
		}
		const selectedDomains: MasterStateDomain[] =
			input.domains !== undefined
				? input.domains.map((domain) => {
						if (!isMasterStateDomain(domain)) {
							throw new MasterStateError(400, "invalid_domain");
						}
						return domain;
					})
				: [...MASTER_STATE_DOMAINS];

		return this.withMutex(async () => {
			const state = await this.ensureLoaded();
			if (input.sinceRev !== undefined && input.sinceRev >= state.stateRev) {
				return {
					protocolVersion: BRIDGE_STATE_PROTOCOL_VERSION,
					schemaVersion: BRIDGE_STATE_SCHEMA_VERSION,
					bridgeId: input.bridgeId,
					masterEpoch: input.masterEpoch,
					stateRev: state.stateRev,
					unchanged: true,
					data: {},
					updatedAt: state.updatedAt,
				};
			}

			const data: Partial<Record<MasterStateDomain, unknown>> = {};
			for (const domain of selectedDomains) {
				data[domain] = structuredClone(state.domains[domain].payload);
			}

			return {
				protocolVersion: BRIDGE_STATE_PROTOCOL_VERSION,
				schemaVersion: BRIDGE_STATE_SCHEMA_VERSION,
				bridgeId: input.bridgeId,
				masterEpoch: input.masterEpoch,
				stateRev: state.stateRev,
				unchanged: false,
				data,
				updatedAt: state.updatedAt,
			};
		});
	}

	async applyPatch(
		input: ApplyMasterStatePatchInput,
	): Promise<MasterStatePatchResponse> {
		if (!isMasterStateDomain(input.domain)) {
			throw new MasterStateError(400, "invalid_domain");
		}
		if (!Number.isSafeInteger(input.baseRev) || input.baseRev < 0) {
			throw new MasterStateError(400, "invalid_base_rev");
		}
		if (!Number.isSafeInteger(input.masterEpoch) || input.masterEpoch < 0) {
			throw new MasterStateError(400, "invalid_master_epoch");
		}
		if (!isValidMasterStateDeviceId(input.deviceId)) {
			throw new MasterStateError(400, "invalid_device_id");
		}
		const conflictPolicy: MasterStateConflictPolicy =
			input.conflictPolicy ?? "reject";
		if (conflictPolicy !== "reject" && conflictPolicy !== "conflict_copy") {
			throw new MasterStateError(400, "invalid_conflict_policy");
		}
		if (typeof input.payload !== "object" || input.payload === null) {
			throw new MasterStateError(
				400,
				"invalid_payload",
				false,
				undefined,
				"Payload must be a JSON object or array",
			);
		}

		// Fail-closed secret & prototype-pollution validation before serialization
		assertNoSecretsInMasterState(input.payload);

		let normalizedPayload: unknown;
		try {
			normalizedPayload = JSON.parse(JSON.stringify(input.payload));
		} catch {
			throw new MasterStateError(
				400,
				"invalid_payload",
				false,
				undefined,
				"Payload must be JSON-serializable",
			);
		}

		return this.withMutex(async () => {
			const state = await this.ensureLoaded();
			if (input.assertCommitAllowed) {
				await input.assertCommitAllowed();
			}

			const nowMs = this.now();
			const updatedAt = new Date(nowMs).toISOString();
			let conflictBackupPath: string | undefined;

			if (input.baseRev !== state.stateRev) {
				if (conflictPolicy === "reject") {
					throw new MasterStateError(409, "state_conflict", false, {
						currentRev: state.stateRev,
						currentMasterEpoch: input.masterEpoch,
						currentPayload: structuredClone(state.domains[input.domain].payload),
					});
				}

				const safeDeviceId = input.deviceId.replace(/[^A-Za-z0-9._-]/g, "_");
				const stamp = formatUtcStampForFilename(nowMs);
				const backupFileName = `${stamp}-${safeDeviceId}-${input.domain}.json`;
				const backupAbsPath = path.join(this.conflictsDir, backupFileName);
				const backupRecord = {
					domain: input.domain,
					deviceId: input.deviceId,
					baseRev: input.baseRev,
					serverRev: state.stateRev,
					masterEpoch: input.masterEpoch,
					backedUpAt: updatedAt,
					payload: state.domains[input.domain].payload,
				};
				await atomicWriteFile(
					backupAbsPath,
					`${JSON.stringify(backupRecord, null, 2)}\n`,
				);
				conflictBackupPath = `.conflicts/${backupFileName}`;
			}

			const nextStateRev = state.stateRev + 1;
			const nextDomainRev = state.domains[input.domain].rev + 1;
			const nextState: PersistedMasterStateFile = {
				protocolVersion: BRIDGE_STATE_PROTOCOL_VERSION,
				schemaVersion: BRIDGE_STATE_SCHEMA_VERSION,
				stateRev: nextStateRev,
				updatedAt,
				domains: {
					...state.domains,
					[input.domain]: {
						rev: nextDomainRev,
						updatedAt,
						payload: normalizedPayload,
					},
				},
			};

			await atomicWriteFile(
				this.stateFilePath,
				`${JSON.stringify(nextState, null, 2)}\n`,
			);
			this.state = nextState;

			return {
				ok: true,
				stateRev: nextStateRev,
				domainRev: nextDomainRev,
				masterEpoch: input.masterEpoch,
				domain: input.domain,
				updatedAt,
				...(conflictBackupPath ? { conflictBackupPath } : {}),
			};
		});
	}
}
