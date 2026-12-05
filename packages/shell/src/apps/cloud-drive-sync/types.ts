export type CloudDriveProviderId = "google-drive" | "onedrive";

export type SyncDirection = "bidirectional" | "upload" | "download";

export type InitialSyncStrategy =
	| "cloud-canonical"
	| "local-canonical"
	| "merge";

export interface RemoteFileEntry {
	id: string;
	path: string;
	size: number;
	modifiedTime: string;
	sha256?: string;
	etag?: string;
	mimeType?: string;
}

export interface LocalFileEntry {
	path: string;
	size: number;
	sha256: string;
}

export interface SyncBaselineEntry {
	path: string;
	sha256: string;
	remoteId?: string;
	remoteModifiedTime?: string;
	remoteEtag?: string;
	syncedAt: string;
}

export interface SyncBaselineState {
	version: 1;
	provider: CloudDriveProviderId;
	remoteFolder?: string;
	updatedAt: string;
	entries: Record<string, SyncBaselineEntry>;
}

export type SyncAction =
	| "upload"
	| "download"
	| "delete-local"
	| "delete-remote"
	| "conflict"
	| "noop";

export interface SyncPlanItem {
	path: string;
	action: SyncAction;
	reason: string;
	local?: LocalFileEntry;
	remote?: RemoteFileEntry;
	baseline?: SyncBaselineEntry;
}

export interface SyncPlan {
	provider: CloudDriveProviderId;
	direction: SyncDirection;
	rootDirs: string[];
	items: SyncPlanItem[];
	counts: Record<SyncAction, number>;
	massDeleteBlocked: boolean;
	massDeleteReason?: string;
	skippedCount: number;
	initialSyncDetected?: boolean;
	appliedInitialStrategy?: InitialSyncStrategy;
	existingRemoteCount?: number;
}

export interface SyncProgress {
	phase: "scanning" | "planning" | "syncing" | "saving" | "done" | "aborted";
	completed: number;
	total: number;
	currentPath?: string;
}

export interface SyncConflict {
	path: string;
	conflictCopyPath: string;
	localSha256: string;
	remoteSha256?: string;
	detectedAt: string;
}

export interface SyncLogEntry {
	id: string;
	timestamp: string;
	level: "info" | "warn" | "error";
	message: string;
	path?: string;
}

export interface SyncResult {
	provider: CloudDriveProviderId;
	direction: SyncDirection;
	uploaded: number;
	downloaded: number;
	deletedLocal: number;
	deletedRemote: number;
	conflicts: SyncConflict[];
	skipped: number;
	aborted: boolean;
	startedAt: string;
	finishedAt: string;
	errors: Array<{ path: string; message: string }>;
}

export class AuthExpiredError extends Error {
	readonly provider: CloudDriveProviderId;
	readonly status = 401;

	constructor(provider: CloudDriveProviderId, message?: string) {
		super(
			message ??
				`Cloud drive authentication expired for provider: ${provider}`,
		);
		this.name = "AuthExpiredError";
		this.provider = provider;
	}
}

export interface UploadFileOptions {
	sha256?: string;
	existingId?: string;
	signal?: AbortSignal;
}

export interface CloudDriveAdapter {
	readonly id: CloudDriveProviderId;
	listFiles(signal?: AbortSignal): Promise<RemoteFileEntry[]>;
	downloadFile(remoteId: string, signal?: AbortSignal): Promise<Uint8Array>;
	uploadFile(
		path: string,
		data: Uint8Array,
		options?: UploadFileOptions,
	): Promise<RemoteFileEntry>;
	deleteFile(remoteId: string, signal?: AbortSignal): Promise<void>;
	ensureFolder(relativeFolderPath: string, signal?: AbortSignal): Promise<string>;
}
