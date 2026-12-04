import { validateSyncRelativePath } from "./sync-engine";
import type { CloudDriveAdapter, RemoteFileEntry } from "./types";

export const DEFAULT_SYNC_PROFILE_ID = "default";
export const SYNC_PROFILE_ROOT_PREFIX = "Apps/Naia/profiles";
export const SYNC_PROFILE_BACKUPS_DIR = ".backups";

const SYNC_PROFILE_ID_RE = /^[a-z0-9_-]{1,32}$/;

const PROFILE_SCOPE_META = Symbol("cloud-drive-sync.profile-scope");

interface ProfileScopedAdapterMeta {
	profileId: string;
}

type MaybeScopedAdapter = CloudDriveAdapter & {
	[PROFILE_SCOPE_META]?: ProfileScopedAdapterMeta;
};

/**
 * Validate and normalize a sync profile ID.
 * - `undefined`, `null`, or `""` defaults to `"default"`.
 * - Otherwise only 1..32 chars of `[a-z0-9_-]` are accepted (fail-closed on `..`, `/`, `\`, spaces, uppercase, control chars).
 */
export function sanitizeSyncProfileId(raw?: string | null): string {
	if (raw === undefined || raw === null || raw === "") {
		return DEFAULT_SYNC_PROFILE_ID;
	}
	if (typeof raw !== "string" || !SYNC_PROFILE_ID_RE.test(raw)) {
		throw new Error(`sync_invalid_profile_id:${String(raw)}`);
	}
	return raw;
}

function validateProfileRelativePath(relativePath: string): string {
	if (
		!relativePath ||
		typeof relativePath !== "string" ||
		relativePath.includes("\\")
	) {
		throw new Error(
			`sync_invalid_profile_relative_path:${String(relativePath)}`,
		);
	}
	return validateSyncRelativePath(relativePath);
}

/**
 * Build a remote path scoped to `Apps/Naia/profiles/<profileId>/<relativePath>`.
 * Rejects invalid profile IDs and path traversal / backslash / control-char payloads.
 */
export function buildProfileRemotePath(
	profileId: string | undefined | null,
	relativePath: string,
): string {
	const safeProfileId = sanitizeSyncProfileId(profileId);
	const safeRelativePath = validateProfileRelativePath(relativePath);
	return `${SYNC_PROFILE_ROOT_PREFIX}/${safeProfileId}/${safeRelativePath}`;
}

export function formatProfileBackupTimestamp(now: Date = new Date()): string {
	const pad = (n: number) => String(n).padStart(2, "0");
	return (
		`${now.getUTCFullYear()}${pad(now.getUTCMonth() + 1)}${pad(now.getUTCDate())}` +
		`T${pad(now.getUTCHours())}${pad(now.getUTCMinutes())}${pad(now.getUTCSeconds())}Z`
	);
}

/**
 * Build a loser-snapshot backup path under `Apps/Naia/profiles/<profileId>/.backups/<ts>-<name>`.
 */
export function buildProfileBackupPath(
	profileId: string | undefined | null,
	relativePath: string,
	now: Date = new Date(),
): string {
	const safeProfileId = sanitizeSyncProfileId(profileId);
	const safeRelativePath = validateProfileRelativePath(relativePath);
	const segments = safeRelativePath.split("/");
	const fileName = segments[segments.length - 1];
	if (!fileName || fileName === "." || fileName === "..") {
		throw new Error(`sync_invalid_backup_filename:${relativePath}`);
	}
	const stamp = formatProfileBackupTimestamp(now);
	return `${SYNC_PROFILE_ROOT_PREFIX}/${safeProfileId}/${SYNC_PROFILE_BACKUPS_DIR}/${stamp}-${fileName}`;
}

export interface ProfileSyncConflictEntry {
	path: string;
	updatedAt: string | number | Date;
	profileId?: string;
	sha256?: string;
	size?: number;
}

export interface ResolveProfileSyncConflictOptions {
	profileId?: string | null;
	now?: Date;
}

export interface ProfileSyncConflictResolution {
	winner: "local" | "remote";
	loser: "local" | "remote";
	winnerEntry: ProfileSyncConflictEntry;
	loserEntry: ProfileSyncConflictEntry;
	profileId: string;
	remotePath: string;
	backupRemotePath: string;
	resolvedAt: string;
}

function parseUpdatedAtMs(
	value: string | number | Date,
	label: string,
): number {
	const ms =
		value instanceof Date
			? value.getTime()
			: typeof value === "number"
				? value
				: Date.parse(value);
	if (!Number.isFinite(ms)) {
		throw new Error(`sync_invalid_updated_at:${label}`);
	}
	return ms;
}

/**
 * Resolve a local vs. remote conflict using Last-Write-Wins (latest `updatedAt`).
 * Ties resolve deterministically to `local`. Always returns a loser snapshot backup path
 * under `Apps/Naia/profiles/<profileId>/.backups/<ts>-<name>`.
 */
export function resolveProfileSyncConflict(
	localEntry: ProfileSyncConflictEntry,
	remoteEntry: ProfileSyncConflictEntry,
	options?: ResolveProfileSyncConflictOptions,
): ProfileSyncConflictResolution {
	const profileId = sanitizeSyncProfileId(
		options?.profileId ?? localEntry.profileId ?? remoteEntry.profileId,
	);
	const localMs = parseUpdatedAtMs(localEntry.updatedAt, "local");
	const remoteMs = parseUpdatedAtMs(remoteEntry.updatedAt, "remote");
	const now = options?.now ?? new Date();

	const localWins = localMs >= remoteMs;
	const winner: "local" | "remote" = localWins ? "local" : "remote";
	const loser: "local" | "remote" = localWins ? "remote" : "local";
	const winnerEntry = localWins ? localEntry : remoteEntry;
	const loserEntry = localWins ? remoteEntry : localEntry;

	const remotePath = buildProfileRemotePath(profileId, winnerEntry.path);
	const backupRemotePath = buildProfileBackupPath(
		profileId,
		loserEntry.path,
		now,
	);

	return {
		winner,
		loser,
		winnerEntry,
		loserEntry,
		profileId,
		remotePath,
		backupRemotePath,
		resolvedAt: now.toISOString(),
	};
}

/**
 * Wrap any `CloudDriveAdapter` so all file listings, uploads, and folder creations
 * are isolated under `Apps/Naia/profiles/<profileId>/`.
 */
export function createProfileScopedAdapter(
	adapter: CloudDriveAdapter,
	profileId?: string | null,
): CloudDriveAdapter {
	const safeProfileId = sanitizeSyncProfileId(profileId);
	const existingMeta = (adapter as MaybeScopedAdapter)[PROFILE_SCOPE_META];
	if (existingMeta) {
		if (existingMeta.profileId === safeProfileId) {
			return adapter;
		}
		throw new Error(
			`sync_profile_adapter_mismatch:${existingMeta.profileId}:${safeProfileId}`,
		);
	}

	const prefix = `${SYNC_PROFILE_ROOT_PREFIX}/${safeProfileId}/`;
	const backupsPrefix = `${prefix}${SYNC_PROFILE_BACKUPS_DIR}/`;

	const scoped: MaybeScopedAdapter = {
		id: adapter.id,
		[PROFILE_SCOPE_META]: { profileId: safeProfileId },
		async listFiles(signal?: AbortSignal): Promise<RemoteFileEntry[]> {
			const entries = await adapter.listFiles(signal);
			const filtered: RemoteFileEntry[] = [];
			for (const entry of entries) {
				if (!entry.path.startsWith(prefix)) continue;
				if (entry.path.startsWith(backupsPrefix)) continue;
				const relPath = entry.path.slice(prefix.length);
				if (!relPath) continue;
				filtered.push({
					...entry,
					path: relPath,
				});
			}
			return filtered;
		},
		downloadFile(remoteId: string, signal?: AbortSignal): Promise<Uint8Array> {
			return adapter.downloadFile(remoteId, signal);
		},
		async uploadFile(path, data, options) {
			const remotePath = buildProfileRemotePath(safeProfileId, path);
			const uploaded = await adapter.uploadFile(remotePath, data, options);
			const normalizedRel = uploaded.path.startsWith(prefix)
				? uploaded.path.slice(prefix.length)
				: validateProfileRelativePath(path);
			return {
				...uploaded,
				path: normalizedRel,
			};
		},
		deleteFile(remoteId: string, signal?: AbortSignal): Promise<void> {
			return adapter.deleteFile(remoteId, signal);
		},
		ensureFolder(
			relativeFolderPath: string,
			signal?: AbortSignal,
		): Promise<string> {
			const remoteFolder = buildProfileRemotePath(
				safeProfileId,
				relativeFolderPath,
			);
			return adapter.ensureFolder(remoteFolder, signal);
		},
	};

	return scoped;
}
