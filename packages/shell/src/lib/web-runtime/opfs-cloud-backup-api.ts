import { LAB_GATEWAY_URL } from "../config";
import {
	OPFS_BACKUP_MAX_BYTES,
	OpfsBackupError,
	createEncryptedOpfsBackup,
	restoreEncryptedOpfsBackup,
	sha256Hex,
} from "./opfs-cloud-backup";
import { getWebAuthKey } from "./web-auth";
import { type WebFs, getWebFs } from "./web-fs";

export interface OpfsBackupMeta {
	exists: boolean;
	size_bytes: number;
	sha256: string | null;
	updated_at: string | null;
	quota_bytes: number;
	est_monthly_credits: number;
	est_daily_credits: number;
	est_restore_credits: number;
	grace_expires_at: string | null;
}

export interface OpfsBackupUploadUrlResponse {
	upload_id: string;
	upload_url: string;
	expires_at: string;
}

export interface OpfsBackupDownloadUrlResponse {
	download_url: string;
	size_bytes: number;
	sha256: string;
	charged_credits: number;
}

export interface OpfsBackupProgress {
	loaded: number;
	total: number;
}

export interface OpfsBackupApiDeps {
	baseUrl?: string;
	authToken?: string;
	fetchImpl?: typeof fetch;
}

export type OpfsBackupApiErrorCode =
	| "UNAUTHORIZED"
	| "INSUFFICIENT_CREDITS"
	| "PAYLOAD_TOO_LARGE"
	| "NOT_FOUND"
	| "HASH_MISMATCH"
	| "NETWORK_ERROR"
	| "SERVER_ERROR";

export class OpfsBackupApiError extends Error {
	readonly status: number;
	readonly code: OpfsBackupApiErrorCode;

	constructor(status: number, code: OpfsBackupApiErrorCode, message: string) {
		super(message);
		this.name = "OpfsBackupApiError";
		this.status = status;
		this.code = code;
	}
}

function resolveBaseUrl(deps?: OpfsBackupApiDeps): string {
	return (deps?.baseUrl ?? LAB_GATEWAY_URL).replace(/\/+$/, "");
}

function resolveAuthToken(deps?: OpfsBackupApiDeps): string {
	const token = deps?.authToken ?? getWebAuthKey();
	if (!token || !token.trim()) {
		throw new OpfsBackupApiError(
			401,
			"UNAUTHORIZED",
			"로그인이 필요하거나 인증이 만료되었습니다. 다시 로그인해 주세요. (Unauthorized)",
		);
	}
	return token.trim();
}

function resolveFetch(deps?: OpfsBackupApiDeps): typeof fetch {
	return deps?.fetchImpl ?? fetch;
}

async function parseErrorResponse(res: Response): Promise<OpfsBackupApiError> {
	let detail = "";
	try {
		const text = await res.text();
		if (text) {
			try {
				const parsed = JSON.parse(text) as { detail?: unknown; message?: unknown };
				if (typeof parsed.detail === "string") detail = parsed.detail;
				else if (typeof parsed.message === "string") detail = parsed.message;
			} catch {
				detail = text.slice(0, 200);
			}
		}
	} catch {
		// ignore body read error
	}

	if (res.status === 401) {
		return new OpfsBackupApiError(
			401,
			"UNAUTHORIZED",
			"로그인이 필요하거나 인증이 만료되었습니다. 다시 로그인해 주세요. (Unauthorized)",
		);
	}
	if (res.status === 402) {
		return new OpfsBackupApiError(
			402,
			"INSUFFICIENT_CREDITS",
			"크레딧 잔액이 부족합니다. 크레딧을 충전한 뒤 다시 시도해 주세요. (Insufficient credits)",
		);
	}
	if (res.status === 413) {
		return new OpfsBackupApiError(
			413,
			"PAYLOAD_TOO_LARGE",
			"백업 크기가 최대 한도(5 GiB)를 초과했습니다. (Backup exceeds 5 GiB limit)",
		);
	}
	if (res.status === 404) {
		return new OpfsBackupApiError(
			404,
			"NOT_FOUND",
			"저장된 클라우드 백업을 찾을 수 없습니다. (Backup not found)",
		);
	}
	return new OpfsBackupApiError(
		res.status,
		"SERVER_ERROR",
		detail
			? `클라우드 백업 요청 실패 (${res.status}): ${detail}`
			: `클라우드 백업 요청에 실패했습니다 (HTTP ${res.status}).`,
	);
}

async function gatewayJsonRequest<T>(
	path: string,
	init: { method: "GET" | "POST" | "DELETE"; body?: unknown },
	deps?: OpfsBackupApiDeps,
): Promise<T> {
	const baseUrl = resolveBaseUrl(deps);
	const token = resolveAuthToken(deps);
	const fetchFn = resolveFetch(deps);

	const headers: Record<string, string> = {
		Authorization: `Bearer ${token}`,
	};
	let body: string | undefined;
	if (init.body !== undefined) {
		headers["Content-Type"] = "application/json";
		body = JSON.stringify(init.body);
	}

	let res: Response;
	try {
		res = await fetchFn(`${baseUrl}${path}`, {
			method: init.method,
			headers,
			body,
		});
	} catch (err) {
		throw new OpfsBackupApiError(
			0,
			"NETWORK_ERROR",
			`네트워크 오류로 클라우드 백업 서버에 연결할 수 없습니다: ${err instanceof Error ? err.message : String(err)}`,
		);
	}

	if (!res.ok) {
		throw await parseErrorResponse(res);
	}
	if (res.status === 204) {
		return undefined as T;
	}
	return (await res.json()) as T;
}

export async function getOpfsBackupMeta(
	deps?: OpfsBackupApiDeps,
): Promise<OpfsBackupMeta> {
	return gatewayJsonRequest<OpfsBackupMeta>(
		"/v1/opfs-backup/meta",
		{ method: "GET" },
		deps,
	);
}

export async function requestOpfsUploadUrl(
	params: { size_bytes: number; sha256: string },
	deps?: OpfsBackupApiDeps,
): Promise<OpfsBackupUploadUrlResponse> {
	if (params.size_bytes > OPFS_BACKUP_MAX_BYTES) {
		throw new OpfsBackupError(
			"SIZE_LIMIT_EXCEEDED",
			"백업 크기가 최대 한도(5 GiB)를 초과했습니다.",
		);
	}
	return gatewayJsonRequest<OpfsBackupUploadUrlResponse>(
		"/v1/opfs-backup/upload-url",
		{ method: "POST", body: params },
		deps,
	);
}

export async function uploadBlobToSasUrl(
	uploadUrl: string,
	bytes: Uint8Array,
	onProgress?: (progress: OpfsBackupProgress) => void,
	deps?: OpfsBackupApiDeps,
): Promise<void> {
	const fetchFn = resolveFetch(deps);
	const total = bytes.byteLength;
	onProgress?.({ loaded: 0, total });

	const bodyCopy = new Uint8Array(bytes.byteLength);
	bodyCopy.set(bytes);

	let res: Response;
	try {
		res = await fetchFn(uploadUrl, {
			method: "PUT",
			headers: {
				"x-ms-blob-type": "BlockBlob",
				"Content-Type": "application/octet-stream",
			},
			body: bodyCopy,
		});
	} catch (err) {
		throw new OpfsBackupApiError(
			0,
			"NETWORK_ERROR",
			`클라우드 스토리지 업로드 중 네트워크 오류가 발생했습니다: ${err instanceof Error ? err.message : String(err)}`,
		);
	}

	if (!res.ok) {
		throw await parseErrorResponse(res);
	}

	onProgress?.({ loaded: total, total });
}

export async function commitOpfsBackup(
	params: { upload_id: string; sha256: string },
	deps?: OpfsBackupApiDeps,
): Promise<OpfsBackupMeta> {
	return gatewayJsonRequest<OpfsBackupMeta>(
		"/v1/opfs-backup/commit",
		{ method: "POST", body: params },
		deps,
	);
}

export async function requestOpfsDownloadUrl(
	deps?: OpfsBackupApiDeps,
): Promise<OpfsBackupDownloadUrlResponse> {
	return gatewayJsonRequest<OpfsBackupDownloadUrlResponse>(
		"/v1/opfs-backup/download-url",
		{ method: "POST" },
		deps,
	);
}

export async function downloadBlobFromSasUrl(
	downloadUrl: string,
	expectedSha256?: string,
	onProgress?: (progress: OpfsBackupProgress) => void,
	deps?: OpfsBackupApiDeps,
): Promise<Uint8Array> {
	const fetchFn = resolveFetch(deps);
	let res: Response;
	try {
		res = await fetchFn(downloadUrl, { method: "GET" });
	} catch (err) {
		throw new OpfsBackupApiError(
			0,
			"NETWORK_ERROR",
			`클라우드 스토리지 다운로드 중 네트워크 오류가 발생했습니다: ${err instanceof Error ? err.message : String(err)}`,
		);
	}

	if (!res.ok) {
		throw await parseErrorResponse(res);
	}

	const bytes = new Uint8Array(await res.arrayBuffer());
	onProgress?.({ loaded: bytes.byteLength, total: bytes.byteLength });

	if (expectedSha256) {
		const actual = await sha256Hex(bytes);
		if (actual.toLowerCase() !== expectedSha256.trim().toLowerCase()) {
			throw new OpfsBackupApiError(
				0,
				"HASH_MISMATCH",
				"다운로드된 백업 파일의 SHA-256 해시가 일치하지 않습니다. 복원을 중단했습니다.",
			);
		}
	}

	return bytes;
}

export async function deleteOpfsBackup(deps?: OpfsBackupApiDeps): Promise<void> {
	await gatewayJsonRequest<void>(
		"/v1/opfs-backup",
		{ method: "DELETE" },
		deps,
	);
}

export async function uploadEncryptedOpfsBackup(
	passphrase: string,
	opts?: {
		fs?: WebFs;
		deps?: OpfsBackupApiDeps;
		onProgress?: (progress: OpfsBackupProgress) => void;
		maxBytes?: number;
		pbkdf2Iterations?: number;
	},
): Promise<{
	meta: OpfsBackupMeta;
	fileCount: number;
	sizeBytes: number;
	sha256: string;
}> {
	const backup = await createEncryptedOpfsBackup(passphrase, {
		fs: opts?.fs ?? getWebFs(),
		maxBytes: opts?.maxBytes,
		pbkdf2Iterations: opts?.pbkdf2Iterations,
	});

	const uploadInfo = await requestOpfsUploadUrl(
		{ size_bytes: backup.sizeBytes, sha256: backup.sha256 },
		opts?.deps,
	);

	await uploadBlobToSasUrl(
		uploadInfo.upload_url,
		backup.envelope,
		opts?.onProgress,
		opts?.deps,
	);

	const meta = await commitOpfsBackup(
		{ upload_id: uploadInfo.upload_id, sha256: backup.sha256 },
		opts?.deps,
	);

	return {
		meta,
		fileCount: backup.fileCount,
		sizeBytes: backup.sizeBytes,
		sha256: backup.sha256,
	};
}

export async function downloadAndRestoreOpfsBackup(
	passphrase: string,
	opts?: {
		fs?: WebFs;
		deps?: OpfsBackupApiDeps;
		onProgress?: (progress: OpfsBackupProgress) => void;
	},
): Promise<{
	fileCount: number;
	restoredBytes: number;
	chargedCredits: number;
	createdAt: string;
}> {
	if (typeof passphrase !== "string" || passphrase.trim().length === 0) {
		throw new OpfsBackupError(
			"EMPTY_PASSPHRASE",
			"복구 패스프레이즈를 입력해 주세요. (Recovery passphrase is required)",
		);
	}

	const dl = await requestOpfsDownloadUrl(opts?.deps);
	const envelope = await downloadBlobFromSasUrl(
		dl.download_url,
		dl.sha256,
		opts?.onProgress,
		opts?.deps,
	);
	const restored = await restoreEncryptedOpfsBackup(envelope, passphrase, {
		fs: opts?.fs ?? getWebFs(),
		expectedSha256: dl.sha256,
	});

	return {
		fileCount: restored.fileCount,
		restoredBytes: restored.restoredBytes,
		chargedCredits: dl.charged_credits,
		createdAt: restored.createdAt,
	};
}
