import { sha256Hex } from "../../lib/web-runtime/opfs-cloud-backup";
import { webAdkOpfsPath } from "../../lib/web-runtime/web-adk-path";
import {
	type WebFs,
	type WebFsWriteOptions,
	getWebFs,
	isCanonicalAxPath,
	validateAndSplitPath,
} from "../../lib/web-runtime/web-fs";
import type {
	CloudDriveAdapter,
	CloudDriveProviderId,
	InitialSyncStrategy,
	LocalFileEntry,
	RemoteFileEntry,
	SyncAction,
	SyncBaselineState,
	SyncConflict,
	SyncDirection,
	SyncPlan,
	SyncPlanItem,
	SyncProgress,
	SyncResult,
} from "./types";

export const MAX_SYNC_FILE_BYTES = 100 * 1024 * 1024; // 100 MiB
export const MASS_DELETE_COUNT_THRESHOLD = 10;
export const MASS_DELETE_RATIO_THRESHOLD = 0.2;
export const SYNC_STATE_DIR = ".naia-sync";

export const DEFAULT_SYNC_ROOTS = [
	"work",
	"personal/work",
	"memory-personal.json",
] as const;

export const OPTIONAL_SYNC_ROOTS = ["naia-settings", "knowledge"] as const;

export const PERSONAL_SYNC_ALLOWLIST = [
	...DEFAULT_SYNC_ROOTS,
	...OPTIONAL_SYNC_ROOTS,
] as const;

export const SELECTABLE_SYNC_ROOTS = PERSONAL_SYNC_ALLOWLIST;

export type PersonalSyncAllowlistEntry =
	(typeof PERSONAL_SYNC_ALLOWLIST)[number];

const PERSONAL_SYNC_ALLOWLIST_SET = new Set<string>(PERSONAL_SYNC_ALLOWLIST);
const PERSONAL_SYNC_FILE_ROOTS = new Set<string>(["memory-personal.json"]);

const FORBIDDEN_SYNC_SEGMENTS = new Set([
	".keys",
	"orgs",
	"data-private",
	"conversations",
	".ssh",
	"keys",
	"secrets",
]);

const SENSITIVE_DIR_SEGMENTS = new Set([".keys", "keys", "secrets", ".ssh"]);

const SENSITIVE_EXACT_FILENAMES = new Set([
	".env",
	"auth.json",
	"credentials.json",
	"tokens.json",
	"oauth.json",
	"oauth-tokens.json",
]);

const SENSITIVE_EXTENSIONS = [
	".dpapi",
	".key",
	".pem",
	".p12",
	".pfx",
	".jwk",
] as const;

const SENSITIVE_NAME_SUBSTRINGS = [
	"secret",
	"apikey",
	"api-key",
	"api_key",
	"credential",
	"private-key",
	"private_key",
] as const;

const SANITIZED_SETTINGS_JSON_PATHS = new Set([
	"naia-settings/config.json",
	"naia-settings/llm.json",
]);

export function isSensitiveSyncPath(relativePath: string): boolean {
	const segments = relativePath
		.replace(/\\/g, "/")
		.split("/")
		.filter(Boolean);
	if (segments.length === 0) return false;
	for (const seg of segments) {
		if (SENSITIVE_DIR_SEGMENTS.has(seg.toLowerCase())) {
			return true;
		}
	}
	const base = segments[segments.length - 1].toLowerCase();
	if (SENSITIVE_EXACT_FILENAMES.has(base)) return true;
	if (base.startsWith(".env.")) return true;
	if (base.startsWith("oauth") && base.endsWith(".json")) return true;
	if (base.startsWith("id_rsa") || base.startsWith("id_ed25519")) return true;
	for (const ext of SENSITIVE_EXTENSIONS) {
		if (base.endsWith(ext)) return true;
	}
	for (const sub of SENSITIVE_NAME_SUBSTRINGS) {
		if (base.includes(sub)) return true;
	}
	return false;
}

function isSensitiveSettingsJsonKey(key: string): boolean {
	const compact = key.toLowerCase().replace(/[-_]/g, "");
	if (
		compact.includes("apikey") ||
		compact.includes("secret") ||
		compact.includes("password") ||
		compact.includes("privatekey")
	) {
		return true;
	}
	if (compact.includes("token")) {
		if (
			/(tokens|tokenlimit|tokenbudget|tokencount|tokenwindow)$/.test(compact)
		) {
			return false;
		}
		return true;
	}
	return false;
}

function stripSensitiveJsonKeys(value: unknown): unknown {
	if (Array.isArray(value)) {
		return value.map((item) => stripSensitiveJsonKeys(item));
	}
	if (value !== null && typeof value === "object") {
		const out: Record<string, unknown> = {};
		for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
			if (isSensitiveSettingsJsonKey(k)) continue;
			out[k] = stripSensitiveJsonKeys(v);
		}
		return out;
	}
	return value;
}

export function sanitizeSettingsJsonForUpload(
	relativePath: string,
	bytes: Uint8Array,
): Uint8Array | null {
	const normalized = relativePath
		.replace(/\\/g, "/")
		.replace(/^\/+/, "")
		.toLowerCase();
	if (!SANITIZED_SETTINGS_JSON_PATHS.has(normalized)) {
		return bytes;
	}
	try {
		const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
		const parsed: unknown = JSON.parse(text);
		if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
			return null;
		}
		const sanitized = stripSensitiveJsonKeys(parsed);
		return new TextEncoder().encode(JSON.stringify(sanitized, null, 2));
	} catch {
		return null;
	}
}

function hasForbiddenSyncSegment(segments: readonly string[]): boolean {
	for (const seg of segments) {
		const lower = seg.toLowerCase();
		if (FORBIDDEN_SYNC_SEGMENTS.has(lower)) return true;
		if (lower.startsWith("org:")) return true;
	}
	return false;
}

export function matchesSyncRoot(relativePath: string, root: string): boolean {
	if (PERSONAL_SYNC_FILE_ROOTS.has(root)) {
		return relativePath === root;
	}
	return relativePath === root || relativePath.startsWith(`${root}/`);
}

export function isAllowedPersonalSyncPath(relativePath: string): boolean {
	let normalized: string;
	try {
		normalized = validateSyncRelativePath(relativePath);
	} catch {
		return false;
	}
	const segments = normalized.split("/");
	if (hasForbiddenSyncSegment(segments)) return false;
	if (isSensitiveSyncPath(normalized)) return false;
	return PERSONAL_SYNC_ALLOWLIST.some((root) =>
		matchesSyncRoot(normalized, root),
	);
}

export function validateAllowedSyncRoots(
	rootDirs?: readonly string[],
): string[] {
	const roots = rootDirs ? [...rootDirs] : [...DEFAULT_SYNC_ROOTS];
	const validated: string[] = [];
	for (const rawRoot of roots) {
		const trimmed = rawRoot.replace(/\/+$/, "");
		let normalized: string;
		try {
			normalized = validateSyncRelativePath(trimmed);
		} catch {
			throw new Error(`sync_disallowed_root:${rawRoot}`);
		}
		const segments = normalized.split("/");
		if (
			hasForbiddenSyncSegment(segments) ||
			!PERSONAL_SYNC_ALLOWLIST_SET.has(normalized)
		) {
			throw new Error(`sync_disallowed_root:${rawRoot}`);
		}
		validated.push(normalized);
	}
	return validated;
}

const EXCLUDED_SEGMENTS = new Set([
	".git",
	"node_modules",
	".naia-sync",
	".DS_Store",
	"Thumbs.db",
]);

export function isExcludedSyncPath(relativePath: string): boolean {
	if (isSensitiveSyncPath(relativePath)) return true;
	const segments = relativePath.split("/").filter(Boolean);
	for (const seg of segments) {
		if (EXCLUDED_SEGMENTS.has(seg)) return true;
		if (seg.endsWith(".tmp")) return true;
		if (seg.includes(".conflict-")) return true;
	}
	return false;
}

export function validateSyncRelativePath(relativePath: string): string {
	// biome-ignore lint/suspicious/noControlCharactersInRegex: intentional control char guard
	if (/[\x00-\x1f\x7f]/.test(relativePath)) {
		throw new Error(`sync_invalid_path_control_char:${relativePath}`);
	}
	const segs = validateAndSplitPath(relativePath);
	return segs.join("/");
}

export function formatConflictCopyPath(
	relativePath: string,
	now: Date = new Date(),
): string {
	const pad = (n: number) => String(n).padStart(2, "0");
	const stamp =
		`${now.getUTCFullYear()}${pad(now.getUTCMonth() + 1)}${pad(now.getUTCDate())}` +
		`-${pad(now.getUTCHours())}${pad(now.getUTCMinutes())}${pad(now.getUTCSeconds())}`;

	const slashIdx = relativePath.lastIndexOf("/");
	const dir = slashIdx >= 0 ? relativePath.slice(0, slashIdx + 1) : "";
	const fileName = slashIdx >= 0 ? relativePath.slice(slashIdx + 1) : relativePath;
	const dotIdx = fileName.lastIndexOf(".");
	if (dotIdx > 0) {
		const stem = fileName.slice(0, dotIdx);
		const ext = fileName.slice(dotIdx);
		return `${dir}${stem}.conflict-${stamp}${ext}`;
	}
	return `${dir}${fileName}.conflict-${stamp}`;
}

function baselineOpfsPath(provider: CloudDriveProviderId): string {
	return webAdkOpfsPath(`${SYNC_STATE_DIR}/state-${provider}.json`);
}

export async function loadSyncBaseline(
	webFs: WebFs,
	provider: CloudDriveProviderId,
): Promise<SyncBaselineState> {
	const raw = await webFs.readText(baselineOpfsPath(provider));
	if (!raw) {
		return {
			version: 1,
			provider,
			updatedAt: new Date(0).toISOString(),
			entries: {},
		};
	}
	try {
		const parsed = JSON.parse(raw) as SyncBaselineState;
		if (parsed && parsed.version === 1 && parsed.entries) {
			return parsed;
		}
	} catch {
		// fall back to empty baseline
	}
	return {
		version: 1,
		provider,
		updatedAt: new Date(0).toISOString(),
		entries: {},
	};
}

export async function saveSyncBaseline(
	webFs: WebFs,
	state: SyncBaselineState,
): Promise<void> {
	await webFs.writeBytes(
		baselineOpfsPath(state.provider),
		JSON.stringify(state, null, 2),
	);
}

export async function scanLocalFiles(
	webFs: WebFs,
	rootDirs: readonly string[] = DEFAULT_SYNC_ROOTS,
	signal?: AbortSignal,
): Promise<{ files: LocalFileEntry[]; skippedCount: number }> {
	const validatedRoots = validateAllowedSyncRoots(rootDirs);
	const files: LocalFileEntry[] = [];
	let skippedCount = 0;

	async function readFileBytes(opfsPath: string): Promise<Uint8Array | null> {
		return webFs.readBytes
			? await webFs.readBytes(opfsPath)
			: await webFs
					.readText(opfsPath)
					.then((t) => (t === null ? null : new TextEncoder().encode(t)));
	}

	async function walk(relDir: string): Promise<void> {
		if (signal?.aborted) return;
		if (isExcludedSyncPath(relDir) || !isAllowedPersonalSyncPath(relDir)) {
			skippedCount++;
			return;
		}
		const opfsDir = webAdkOpfsPath(relDir);
		const entries = webFs.listEntries ? await webFs.listEntries(opfsDir) : [];
		for (const name of entries) {
			if (signal?.aborted) return;
			const childRel = `${relDir}/${name}`;
			if (isExcludedSyncPath(childRel) || !isAllowedPersonalSyncPath(childRel)) {
				skippedCount++;
				continue;
			}
			const childOpfs = webAdkOpfsPath(childRel);
			const bytes = await readFileBytes(childOpfs);
			if (bytes !== null) {
				if (bytes.byteLength > MAX_SYNC_FILE_BYTES) {
					skippedCount++;
					continue;
				}
				const safePath = validateSyncRelativePath(childRel);
				const effectiveBytes = sanitizeSettingsJsonForUpload(safePath, bytes);
				if (effectiveBytes === null) {
					console.warn(
						`[cloud-drive-sync] Skipping malformed settings JSON during scan (fail-closed): ${safePath}`,
					);
					skippedCount++;
					continue;
				}
				const sha256 = await sha256Hex(effectiveBytes);
				files.push({
					path: safePath,
					size: effectiveBytes.byteLength,
					sha256,
				});
			} else {
				await walk(childRel);
			}
		}
	}

	for (const root of validatedRoots) {
		if (signal?.aborted) break;
		const rootOpfs = webAdkOpfsPath(root);
		const exists = await webFs.exists(rootOpfs);
		if (!exists) continue;
		const rootBytes = await readFileBytes(rootOpfs);
		if (rootBytes !== null) {
			if (
				rootBytes.byteLength > MAX_SYNC_FILE_BYTES ||
				isExcludedSyncPath(root) ||
				!isAllowedPersonalSyncPath(root)
			) {
				skippedCount++;
				continue;
			}
			const safePath = validateSyncRelativePath(root);
			const sha256 = await sha256Hex(rootBytes);
			files.push({
				path: safePath,
				size: rootBytes.byteLength,
				sha256,
			});
		} else {
			await walk(root);
		}
	}

	return { files, skippedCount };
}

export function planSync(params: {
	provider: CloudDriveProviderId;
	direction: SyncDirection;
	localFiles: LocalFileEntry[];
	remoteFiles: RemoteFileEntry[];
	baseline: SyncBaselineState;
	rootDirs?: readonly string[];
	propagateDeletes?: boolean;
	allowMassDelete?: boolean;
	initialSyncStrategy?: InitialSyncStrategy;
	remoteFolder?: string;
}): SyncPlan {
	const rootDirs = validateAllowedSyncRoots(params.rootDirs);
	const propagateDeletes = params.propagateDeletes ?? false;
	const allowMassDelete = params.allowMassDelete ?? false;
	const initialSyncStrategy: InitialSyncStrategy =
		params.initialSyncStrategy ?? "merge";
	const matchesSelectedRoots = (p: string) =>
		rootDirs.some((r) => matchesSyncRoot(p, r));

	const folderSwitched =
		Boolean(params.remoteFolder) &&
		Boolean(params.baseline.remoteFolder) &&
		params.baseline.remoteFolder !== params.remoteFolder;
	const effectiveBaselineEntries = folderSwitched
		? {}
		: params.baseline.entries;

	const localMap = new Map<string, LocalFileEntry>();
	let skippedCount = 0;
	for (const lf of params.localFiles) {
		if (isExcludedSyncPath(lf.path) || lf.size > MAX_SYNC_FILE_BYTES) {
			skippedCount++;
			continue;
		}
		const safe = validateSyncRelativePath(lf.path);
		if (!isAllowedPersonalSyncPath(safe) || !matchesSelectedRoots(safe)) {
			skippedCount++;
			continue;
		}
		localMap.set(safe, { ...lf, path: safe });
	}

	const remoteMap = new Map<string, RemoteFileEntry>();
	for (const rf of params.remoteFiles) {
		if (isExcludedSyncPath(rf.path) || rf.size > MAX_SYNC_FILE_BYTES) {
			skippedCount++;
			continue;
		}
		const safe = validateSyncRelativePath(rf.path);
		if (!isAllowedPersonalSyncPath(safe) || !matchesSelectedRoots(safe)) {
			skippedCount++;
			continue;
		}
		remoteMap.set(safe, { ...rf, path: safe });
	}

	const allPaths = new Set<string>([
		...localMap.keys(),
		...remoteMap.keys(),
		...Object.keys(effectiveBaselineEntries).filter(
			(p) => isAllowedPersonalSyncPath(p) && matchesSelectedRoots(p),
		),
	]);

	const hasBaseline = Object.keys(effectiveBaselineEntries).length > 0;
	const existingRemoteCount = remoteMap.size;
	const initialSyncDetected = !hasBaseline && existingRemoteCount > 0;
	const appliedInitialStrategy: InitialSyncStrategy | undefined =
		initialSyncDetected && params.direction === "bidirectional"
			? initialSyncStrategy
			: undefined;

	const items: SyncPlanItem[] = [];
	const counts: Record<SyncAction, number> = {
		upload: 0,
		download: 0,
		"delete-local": 0,
		"delete-remote": 0,
		conflict: 0,
		noop: 0,
	};

	for (const path of Array.from(allPaths).sort()) {
		const local = localMap.get(path);
		const remote = remoteMap.get(path);
		const base = effectiveBaselineEntries[path];

		let action: SyncAction = "noop";
		let reason = "in_sync";

		if (appliedInitialStrategy === "cloud-canonical") {
			// Initial connection to an existing Cloud ADK folder: treat Cloud as canonical.
			// Overwrite fresh default OPFS with Cloud files and do not upload local-only seed files.
			if (local && remote) {
				if (remote.sha256 && local.sha256 === remote.sha256) {
					action = "noop";
					reason = "same_hash";
				} else {
					action = "download";
					reason = "initial_cloud_canonical";
				}
			} else if (!local && remote) {
				action = "download";
				reason = "remote_new";
			} else if (local && !remote) {
				action = "noop";
				reason = "initial_cloud_canonical_skip_local";
			}
		} else if (appliedInitialStrategy === "local-canonical") {
			// Initial connection where user explicitly prefers local OPFS over remote.
			if (local && remote) {
				if (remote.sha256 && local.sha256 === remote.sha256) {
					action = "noop";
					reason = "same_hash";
				} else {
					action = "upload";
					reason = "initial_local_canonical";
				}
			} else if (local && !remote) {
				action = "upload";
				reason = "local_new";
			} else if (!local && remote) {
				action = "noop";
				reason = "initial_local_canonical_skip_remote";
			}
		} else if (params.direction === "upload") {
			if (local && !remote) {
				action = "upload";
				reason = "local_new";
			} else if (local && remote) {
				if (remote.sha256 && local.sha256 === remote.sha256) {
					action = "noop";
					reason = "same_hash";
				} else if (!base || local.sha256 !== base.sha256) {
					action = "upload";
					reason = "local_modified";
				}
			} else if (!local && remote && base && propagateDeletes) {
				action = "delete-remote";
				reason = "local_deleted";
			}
		} else if (params.direction === "download") {
			if (remote && !local) {
				action = "download";
				reason = "remote_new";
			} else if (remote && local) {
				if (remote.sha256 && local.sha256 === remote.sha256) {
					action = "noop";
					reason = "same_hash";
				} else if (
					!base ||
					(remote.sha256 && remote.sha256 !== base.sha256) ||
					(!remote.sha256 && remote.modifiedTime !== base.remoteModifiedTime)
				) {
					action = "download";
					reason = "remote_modified";
				}
			} else if (local && !remote && base && propagateDeletes) {
				action = "delete-local";
				reason = "remote_deleted";
			}
		} else {
			// bidirectional 3-way diff
			if (local && remote) {
				if (remote.sha256 && local.sha256 === remote.sha256) {
					action = "noop";
					reason = "same_hash";
				} else if (!base) {
					action = "conflict";
					reason = "both_created_different";
				} else {
					const localChanged = local.sha256 !== base.sha256;
					const remoteChanged = remote.sha256
						? remote.sha256 !== base.sha256
						: remote.modifiedTime !== base.remoteModifiedTime ||
							(Boolean(remote.etag) && remote.etag !== base.remoteEtag);
					if (localChanged && remoteChanged) {
						action = "conflict";
						reason = "both_modified";
					} else if (localChanged) {
						action = "upload";
						reason = "local_modified";
					} else if (remoteChanged) {
						action = "download";
						reason = "remote_modified";
					}
				}
			} else if (local && !remote) {
				if (base && propagateDeletes) {
					action = "delete-local";
					reason = "remote_deleted";
				} else {
					action = "upload";
					reason = base ? "local_preserved" : "local_new";
				}
			} else if (!local && remote) {
				if (base && propagateDeletes) {
					action = "delete-remote";
					reason = "local_deleted";
				} else {
					action = "download";
					reason = base ? "remote_preserved" : "remote_new";
				}
			}
		}

		counts[action]++;
		items.push({ path, action, reason, local, remote, baseline: base });
	}

	const deleteCount = counts["delete-local"] + counts["delete-remote"];
	const totalTracked = Math.max(1, allPaths.size);
	const deleteRatio = deleteCount / totalTracked;
	const massDeleteTriggered =
		deleteCount > 0 &&
		(deleteCount > MASS_DELETE_COUNT_THRESHOLD ||
			deleteRatio > MASS_DELETE_RATIO_THRESHOLD);
	const massDeleteBlocked = massDeleteTriggered && !allowMassDelete;

	return {
		provider: params.provider,
		direction: params.direction,
		rootDirs,
		items,
		counts,
		massDeleteBlocked,
		massDeleteReason: massDeleteBlocked
			? `MASS_DELETE_GUARD: ${deleteCount} deletions (${Math.round(deleteRatio * 100)}%) blocked; set allowMassDelete=true to proceed.`
			: undefined,
		skippedCount,
		initialSyncDetected,
		appliedInitialStrategy,
		existingRemoteCount,
	};
}

export function resolveSyncDownloadWriteOptions(
	opfsPath: string,
	localSha256?: string | null,
): WebFsWriteOptions | undefined {
	if (!isCanonicalAxPath(opfsPath)) {
		return undefined;
	}
	if (typeof localSha256 === "string" && localSha256.trim().length > 0) {
		return { expectedEtag: localSha256 };
	}
	return { ifNoneMatch: "*" };
}

export async function writeSyncedDownloadFile(
	webFs: WebFs,
	opfsPath: string,
	bytes: Uint8Array,
	localSha256?: string | null,
): Promise<void> {
	const writeOpts = resolveSyncDownloadWriteOptions(opfsPath, localSha256);
	if (writeOpts) {
		await webFs.writeBytes(opfsPath, bytes, writeOpts);
	} else {
		await webFs.writeBytes(opfsPath, bytes);
	}
}

export async function executeSync(params: {
	adapter: CloudDriveAdapter;
	webFs?: WebFs;
	direction: SyncDirection;
	rootDirs?: readonly string[];
	propagateDeletes?: boolean;
	allowMassDelete?: boolean;
	initialSyncStrategy?: InitialSyncStrategy;
	remoteFolder?: string;
	signal?: AbortSignal;
	onProgress?: (progress: SyncProgress) => void;
	now?: () => Date;
}): Promise<SyncResult> {
	const webFs = params.webFs ?? getWebFs();
	const nowFn = params.now ?? (() => new Date());
	const startedAt = nowFn().toISOString();
	const rootDirs = validateAllowedSyncRoots(params.rootDirs);

	const result: SyncResult = {
		provider: params.adapter.id,
		direction: params.direction,
		uploaded: 0,
		downloaded: 0,
		deletedLocal: 0,
		deletedRemote: 0,
		conflicts: [],
		skipped: 0,
		aborted: false,
		startedAt,
		finishedAt: startedAt,
		errors: [],
	};

	if (params.signal?.aborted) {
		result.aborted = true;
		result.finishedAt = nowFn().toISOString();
		params.onProgress?.({ phase: "aborted", completed: 0, total: 0 });
		return result;
	}

	params.onProgress?.({ phase: "scanning", completed: 0, total: 0 });
	const [scanRes, remoteFiles, baseline] = await Promise.all([
		scanLocalFiles(webFs, rootDirs, params.signal),
		params.adapter.listFiles(params.signal),
		loadSyncBaseline(webFs, params.adapter.id),
	]);
	result.skipped += scanRes.skippedCount;

	if (params.signal?.aborted) {
		result.aborted = true;
		result.finishedAt = nowFn().toISOString();
		params.onProgress?.({ phase: "aborted", completed: 0, total: 0 });
		return result;
	}

	params.onProgress?.({ phase: "planning", completed: 0, total: 0 });
	const plan = planSync({
		provider: params.adapter.id,
		direction: params.direction,
		localFiles: scanRes.files,
		remoteFiles,
		baseline,
		rootDirs,
		propagateDeletes: params.propagateDeletes,
		allowMassDelete: params.allowMassDelete,
		initialSyncStrategy: params.initialSyncStrategy,
		remoteFolder: params.remoteFolder,
	});
	result.skipped += plan.skippedCount;

	if (plan.massDeleteBlocked) {
		throw new Error(plan.massDeleteReason ?? "MASS_DELETE_GUARD");
	}

	const folderSwitched =
		Boolean(params.remoteFolder) &&
		Boolean(baseline.remoteFolder) &&
		baseline.remoteFolder !== params.remoteFolder;
	const nextEntries = folderSwitched ? {} : { ...baseline.entries };
	const actionable = plan.items.filter((i) => i.action !== "noop");
	let completed = 0;

	// Update baseline for noop items that have matching local & remote
	for (const item of plan.items) {
		if (item.action === "noop" && item.local && item.remote) {
			nextEntries[item.path] = {
				path: item.path,
				sha256: item.local.sha256,
				remoteId: item.remote.id,
				remoteModifiedTime: item.remote.modifiedTime,
				remoteEtag: item.remote.etag,
				syncedAt: nowFn().toISOString(),
			};
		}
	}

	for (const item of actionable) {
		if (params.signal?.aborted) {
			result.aborted = true;
			break;
		}
		params.onProgress?.({
			phase: "syncing",
			completed,
			total: actionable.length,
			currentPath: item.path,
		});

		try {
			if (!isAllowedPersonalSyncPath(item.path)) {
				throw new Error(`sync_disallowed_path:${item.path}`);
			}
			const opfsPath = webAdkOpfsPath(item.path);
			if (item.action === "upload" && item.local) {
				const bytes = webFs.readBytes
					? await webFs.readBytes(opfsPath)
					: await webFs
							.readText(opfsPath)
							.then((t) => (t === null ? null : new TextEncoder().encode(t)));
				if (bytes) {
					const uploadBytes = sanitizeSettingsJsonForUpload(item.path, bytes);
					if (uploadBytes === null) {
						console.warn(
							`[cloud-drive-sync] Skipping malformed settings JSON during upload (fail-closed): ${item.path}`,
						);
						result.skipped++;
					} else {
						const uploadSha =
							uploadBytes === bytes
								? item.local.sha256
								: await sha256Hex(uploadBytes);
						const uploaded = await params.adapter.uploadFile(
							item.path,
							uploadBytes,
							{
								sha256: uploadSha,
								existingId: item.remote?.id,
								signal: params.signal,
							},
						);
						nextEntries[item.path] = {
							path: item.path,
							sha256: uploadSha,
							remoteId: uploaded.id,
							remoteModifiedTime: uploaded.modifiedTime,
							remoteEtag: uploaded.etag,
							syncedAt: nowFn().toISOString(),
						};
						result.uploaded++;
					}
				}
			} else if (item.action === "download" && item.remote) {
				const bytes = await params.adapter.downloadFile(
					item.remote.id,
					params.signal,
				);
				const sha = await sha256Hex(bytes);
				await writeSyncedDownloadFile(
					webFs,
					opfsPath,
					bytes,
					item.local?.sha256,
				);
				nextEntries[item.path] = {
					path: item.path,
					sha256: sha,
					remoteId: item.remote.id,
					remoteModifiedTime: item.remote.modifiedTime,
					remoteEtag: item.remote.etag,
					syncedAt: nowFn().toISOString(),
				};
				result.downloaded++;
			} else if (item.action === "conflict" && item.local && item.remote) {
				const remoteBytes = await params.adapter.downloadFile(
					item.remote.id,
					params.signal,
				);
				const remoteSha = await sha256Hex(remoteBytes);
				const conflictCopyPath = formatConflictCopyPath(item.path, nowFn());
				await webFs.writeBytes(webAdkOpfsPath(conflictCopyPath), remoteBytes);
				const conflict: SyncConflict = {
					path: item.path,
					conflictCopyPath,
					localSha256: item.local.sha256,
					remoteSha256: remoteSha,
					detectedAt: nowFn().toISOString(),
				};
				result.conflicts.push(conflict);
			} else if (item.action === "delete-local") {
				if (webFs.removeFile) {
					await webFs.removeFile(opfsPath);
				}
				delete nextEntries[item.path];
				result.deletedLocal++;
			} else if (item.action === "delete-remote" && item.remote) {
				await params.adapter.deleteFile(item.remote.id, params.signal);
				delete nextEntries[item.path];
				result.deletedRemote++;
			}
		} catch (err) {
			if (params.signal?.aborted) {
				result.aborted = true;
				break;
			}
			result.errors.push({
				path: item.path,
				message: err instanceof Error ? err.message : String(err),
			});
		}
		completed++;
	}

	params.onProgress?.({
		phase: "saving",
		completed,
		total: actionable.length,
	});
	await saveSyncBaseline(webFs, {
		version: 1,
		provider: params.adapter.id,
		remoteFolder: params.remoteFolder ?? baseline.remoteFolder,
		updatedAt: nowFn().toISOString(),
		entries: nextEntries,
	});

	result.finishedAt = nowFn().toISOString();
	params.onProgress?.({
		phase: result.aborted ? "aborted" : "done",
		completed,
		total: actionable.length,
	});
	return result;
}
