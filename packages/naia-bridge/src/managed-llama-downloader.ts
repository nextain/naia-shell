import { execFile } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import { Readable } from "node:stream";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

export const ALLOWED_DOWNLOAD_HOSTS = [
	"huggingface.co",
	"*.hf.co",
	"github.com",
	"objects.githubusercontent.com",
	"release-assets.githubusercontent.com",
] as const;

export const DISK_SPACE_SAFETY_MARGIN_BYTES = 512 * 1024 * 1024; // 512 MiB
const MAX_REDIRECT_HOPS = 8;
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

export type ManagedDownloadErrorCode =
	| "invalid_download_url"
	| "disallowed_download_host"
	| "too_many_redirects"
	| "insufficient_disk_space"
	| "http_error"
	| "incomplete_download"
	| "sha256_mismatch"
	| "download_aborted"
	| "archive_extract_failed";

export class ManagedDownloadError extends Error {
	readonly code: ManagedDownloadErrorCode;
	readonly status?: number;

	constructor(code: ManagedDownloadErrorCode, message: string, status?: number) {
		super(message);
		this.name = "ManagedDownloadError";
		this.code = code;
		this.status = status;
	}
}

export function isAllowedDownloadHost(hostname: string): boolean {
	const normalized = hostname.trim().toLowerCase();
	if (!normalized) return false;
	for (const pattern of ALLOWED_DOWNLOAD_HOSTS) {
		if (pattern.startsWith("*.")) {
			const suffix = pattern.slice(1); // ".hf.co"
			if (normalized.endsWith(suffix) && normalized.length > suffix.length) {
				return true;
			}
		} else if (normalized === pattern) {
			return true;
		}
	}
	return false;
}

export function validateDownloadUrl(rawUrl: string): URL {
	let parsed: URL;
	try {
		parsed = new URL(rawUrl);
	} catch {
		throw new ManagedDownloadError("invalid_download_url", `Invalid download URL: ${rawUrl}`);
	}
	if (parsed.protocol !== "https:") {
		throw new ManagedDownloadError(
			"invalid_download_url",
			`Only HTTPS download URLs are allowed (got ${parsed.protocol})`,
		);
	}
	if (parsed.username !== "" || parsed.password !== "") {
		throw new ManagedDownloadError(
			"invalid_download_url",
			"Credentials in download URL are forbidden",
		);
	}
	if (!isAllowedDownloadHost(parsed.hostname)) {
		throw new ManagedDownloadError(
			"disallowed_download_host",
			`Download host is not in allowlist: ${parsed.hostname}`,
		);
	}
	return parsed;
}

export interface DownloadProgress {
	filename: string;
	downloadedBytes: number;
	totalBytes: number | null;
	percent: number | null;
	bytesPerSec: number;
	etaSec: number | null;
}

export type StatfsFn = (
	targetPath: string,
) => Promise<{ bavail: number | bigint; bsize: number | bigint }>;

export interface DownloadFileOptions {
	url: string;
	destPath: string;
	expectedBytes?: number;
	sha256?: string;
	signal?: AbortSignal;
	deletePartialOnCancel?: boolean;
	progressIntervalMs?: number;
	onProgress?: (progress: DownloadProgress) => void;
	fetchImpl?: typeof fetch;
	statfsImpl?: StatfsFn;
	now?: () => number;
}

export interface DownloadFileResult {
	destPath: string;
	downloadedBytes: number;
	resumedFromBytes: number;
	sha256?: string;
}

function parseContentRangeTotal(headerValue: string | null): number | null {
	if (!headerValue) return null;
	const match = /\/\s*(\d+)\s*$/i.exec(headerValue.trim());
	if (!match) return null;
	const total = Number.parseInt(match[1], 10);
	return Number.isFinite(total) && total >= 0 ? total : null;
}

async function checkFreeDiskSpace(
	dirPath: string,
	requiredRemainingBytes: number,
	statfsImpl: StatfsFn,
): Promise<void> {
	if (requiredRemainingBytes <= 0) return;
	const st = await statfsImpl(dirPath);
	const freeBytes = Number(st.bavail) * Number(st.bsize);
	const neededWithMargin = requiredRemainingBytes + DISK_SPACE_SAFETY_MARGIN_BYTES;
	if (Number.isFinite(freeBytes) && freeBytes < neededWithMargin) {
		throw new ManagedDownloadError(
			"insufficient_disk_space",
			`Insufficient disk space in ${dirPath}: free=${freeBytes} bytes, required=${neededWithMargin} bytes (includes 512 MiB safety margin)`,
		);
	}
}

async function fetchWithValidatedRedirects(
	initialUrl: string,
	headers: Record<string, string>,
	signal: AbortSignal | undefined,
	fetchImpl: typeof fetch,
): Promise<Response> {
	let currentUrl = validateDownloadUrl(initialUrl).toString();
	let requestHeaders = { ...headers };

	for (let hop = 0; hop <= MAX_REDIRECT_HOPS; hop++) {
		const response = await fetchImpl(currentUrl, {
			method: "GET",
			headers: requestHeaders,
			redirect: "manual",
			signal,
		});

		if (REDIRECT_STATUSES.has(response.status)) {
			try {
				await response.body?.cancel();
			} catch {
				// ignore body cancel errors on redirects
			}
			const location = response.headers.get("location");
			if (!location) {
				throw new ManagedDownloadError(
					"http_error",
					`Redirect (${response.status}) missing Location header`,
					response.status,
				);
			}
			const nextUrl = new URL(location, currentUrl).toString();
			currentUrl = validateDownloadUrl(nextUrl).toString();
			// Preserve Range header across CDN redirects
			continue;
		}

		return response;
	}

	throw new ManagedDownloadError(
		"too_many_redirects",
		`Exceeded maximum redirect hops (${MAX_REDIRECT_HOPS})`,
	);
}

async function computeFileSha256(filePath: string): Promise<string> {
	return await new Promise<string>((resolve, reject) => {
		const hash = crypto.createHash("sha256");
		const stream = fs.createReadStream(filePath);
		stream.on("data", (chunk) => hash.update(chunk));
		stream.on("error", reject);
		stream.on("end", () => resolve(hash.digest("hex")));
	});
}

export async function downloadFileResumable(
	opts: DownloadFileOptions,
): Promise<DownloadFileResult> {
	const fetchImpl = opts.fetchImpl ?? fetch;
	const statfsImpl = opts.statfsImpl ?? fsp.statfs;
	const now = opts.now ?? (() => Date.now());
	const progressIntervalMs = opts.progressIntervalMs ?? 250;

	validateDownloadUrl(opts.url);

	if (opts.signal?.aborted) {
		throw new ManagedDownloadError("download_aborted", "Download aborted before start");
	}

	const destPath = path.resolve(opts.destPath);
	const destDir = path.dirname(destPath);
	const partPath = `${destPath}.part`;
	const filename = path.basename(destPath);

	await fsp.mkdir(destDir, { recursive: true });

	let existingPartBytes = 0;
	try {
		const stat = await fsp.stat(partPath);
		if (stat.isFile() && stat.size > 0) {
			existingPartBytes = stat.size;
		}
	} catch {
		existingPartBytes = 0;
	}

	if (opts.expectedBytes && opts.expectedBytes > 0) {
		const remainingEstimate = Math.max(0, opts.expectedBytes - existingPartBytes);
		await checkFreeDiskSpace(destDir, remainingEstimate, statfsImpl);
	}

	const headers: Record<string, string> = {};
	if (existingPartBytes > 0) {
		headers.Range = `bytes=${existingPartBytes}-`;
	}

	let response: Response;
	try {
		response = await fetchWithValidatedRedirects(opts.url, headers, opts.signal, fetchImpl);
	} catch (err) {
		if (opts.signal?.aborted || (err instanceof Error && err.name === "AbortError")) {
			if (opts.deletePartialOnCancel) {
				await fsp.rm(partPath, { force: true });
			}
			throw new ManagedDownloadError("download_aborted", "Download aborted");
		}
		throw err;
	}

	let appendMode = false;
	let startOffset = 0;
	let totalBytes: number | null = opts.expectedBytes ?? null;

	if (response.status === 206 && existingPartBytes > 0) {
		appendMode = true;
		startOffset = existingPartBytes;
		const contentRangeTotal = parseContentRangeTotal(response.headers.get("content-range"));
		const contentLength = Number.parseInt(response.headers.get("content-length") ?? "", 10);
		if (contentRangeTotal !== null) {
			totalBytes = contentRangeTotal;
		} else if (Number.isFinite(contentLength) && contentLength >= 0) {
			totalBytes = existingPartBytes + contentLength;
		}
	} else if (response.status === 200) {
		appendMode = false;
		startOffset = 0;
		const contentLength = Number.parseInt(response.headers.get("content-length") ?? "", 10);
		if (Number.isFinite(contentLength) && contentLength >= 0) {
			totalBytes = contentLength;
		}
	} else if (response.status === 416 && existingPartBytes > 0) {
		const contentRangeTotal = parseContentRangeTotal(response.headers.get("content-range"));
		try {
			await response.body?.cancel();
		} catch {
			// ignore
		}
		if (
			(contentRangeTotal !== null && existingPartBytes === contentRangeTotal) ||
			(contentRangeTotal === null &&
				opts.expectedBytes !== undefined &&
				existingPartBytes === opts.expectedBytes)
		) {
			// Already complete in .part
			if (opts.sha256) {
				const actualSha = await computeFileSha256(partPath);
				if (actualSha.toLowerCase() !== opts.sha256.toLowerCase()) {
					await fsp.rm(partPath, { force: true });
					throw new ManagedDownloadError(
						"sha256_mismatch",
						`SHA-256 mismatch for ${filename}: expected ${opts.sha256}, got ${actualSha}`,
					);
				}
			}
			await fsp.rename(partPath, destPath);
			return {
				destPath,
				downloadedBytes: existingPartBytes,
				resumedFromBytes: existingPartBytes,
				sha256: opts.sha256,
			};
		}
		// Partial size mismatch; restart cleanly without Range
		await fsp.rm(partPath, { force: true });
		return downloadFileResumable({ ...opts });
	} else {
		try {
			await response.body?.cancel();
		} catch {
			// ignore
		}
		throw new ManagedDownloadError(
			"http_error",
			`Download failed with HTTP ${response.status} for ${filename}`,
			response.status,
		);
	}

	if (totalBytes !== null) {
		const remaining = Math.max(0, totalBytes - startOffset);
		try {
			await checkFreeDiskSpace(destDir, remaining, statfsImpl);
		} catch (err) {
			await response.body?.cancel().catch(() => {});
			throw err;
		}
	}

	if (!response.body) {
		throw new ManagedDownloadError("http_error", `Empty response body for ${filename}`);
	}

	const writeStream = fs.createWriteStream(partPath, {
		flags: appendMode ? "a" : "w",
		mode: 0o644,
	});

	let downloadedBytes = startOffset;
	const startMs = now();
	let lastEmitMs = 0;

	const emitProgress = (force: boolean) => {
		if (!opts.onProgress) return;
		const currentMs = now();
		if (!force && currentMs - lastEmitMs < progressIntervalMs) return;
		lastEmitMs = currentMs;
		const elapsedSec = Math.max(0.001, (currentMs - startMs) / 1000);
		const sessionBytes = Math.max(0, downloadedBytes - startOffset);
		const bytesPerSec = Math.round(sessionBytes / elapsedSec);
		const percent =
			totalBytes && totalBytes > 0
				? Math.min(100, Math.round((downloadedBytes / totalBytes) * 1000) / 10)
				: null;
		const etaSec =
			totalBytes && totalBytes > downloadedBytes && bytesPerSec > 0
				? Math.ceil((totalBytes - downloadedBytes) / bytesPerSec)
				: null;
		opts.onProgress({
			filename,
			downloadedBytes,
			totalBytes,
			percent,
			bytesPerSec,
			etaSec,
		});
	};

	const nodeReadable = Readable.fromWeb(
		response.body as unknown as import("node:stream/web").ReadableStream<Uint8Array>,
	);

	try {
		await new Promise<void>((resolve, reject) => {
			let settled = false;
			const finish = (err?: Error) => {
				if (settled) return;
				settled = true;
				opts.signal?.removeEventListener("abort", onAbort);
				if (err) reject(err);
				else resolve();
			};

			const onAbort = () => {
				nodeReadable.destroy();
				writeStream.destroy();
				finish(new ManagedDownloadError("download_aborted", "Download aborted"));
			};

			if (opts.signal?.aborted) {
				onAbort();
				return;
			}
			opts.signal?.addEventListener("abort", onAbort, { once: true });

			nodeReadable.on("data", (chunk: Buffer) => {
				downloadedBytes += chunk.length;
				emitProgress(false);
				if (!writeStream.write(chunk)) {
					nodeReadable.pause();
					writeStream.once("drain", () => nodeReadable.resume());
				}
			});

			nodeReadable.on("error", (err) => {
				writeStream.destroy();
				if (opts.signal?.aborted) {
					finish(new ManagedDownloadError("download_aborted", "Download aborted"));
				} else {
					finish(err instanceof Error ? err : new Error(String(err)));
				}
			});

			writeStream.on("error", (err) => {
				nodeReadable.destroy();
				finish(err instanceof Error ? err : new Error(String(err)));
			});

			nodeReadable.on("end", () => {
				writeStream.end(() => {
					emitProgress(true);
					finish();
				});
			});
		});
	} catch (err) {
		if (
			err instanceof ManagedDownloadError &&
			err.code === "download_aborted" &&
			opts.deletePartialOnCancel
		) {
			await fsp.rm(partPath, { force: true });
		}
		throw err;
	}

	if (totalBytes !== null && totalBytes > 0 && downloadedBytes < totalBytes) {
		throw new ManagedDownloadError(
			"incomplete_download",
			`incomplete_download: expected ${totalBytes} bytes, got ${downloadedBytes}`,
		);
	}

	if (opts.sha256) {
		const actualSha = await computeFileSha256(partPath);
		if (actualSha.toLowerCase() !== opts.sha256.toLowerCase()) {
			await fsp.rm(partPath, { force: true });
			throw new ManagedDownloadError(
				"sha256_mismatch",
				`SHA-256 mismatch for ${filename}: expected ${opts.sha256}, got ${actualSha}`,
			);
		}
	}

	await fsp.rename(partPath, destPath);

	return {
		destPath,
		downloadedBytes,
		resumedFromBytes: startOffset,
		sha256: opts.sha256,
	};
}

export async function extractLlamaArchive(
	archivePath: string,
	destDir: string,
	platform: NodeJS.Platform = process.platform,
): Promise<void> {
	await fsp.mkdir(destDir, { recursive: true });
	const lower = archivePath.toLowerCase();
	try {
		if (lower.endsWith(".tar.gz") || lower.endsWith(".tgz")) {
			await execFileAsync("tar", ["-xzf", archivePath, "-C", destDir], {
				windowsHide: true,
			});
			return;
		}
		if (lower.endsWith(".zip")) {
			if (platform === "win32") {
				await execFileAsync(
					"powershell",
					[
						"-NoProfile",
						"-NonInteractive",
						"-Command",
						`Expand-Archive -Path '${archivePath.replace(/'/g, "''")}' -DestinationPath '${destDir.replace(/'/g, "''")}' -Force`,
					],
					{ windowsHide: true },
				);
			} else {
				await execFileAsync("unzip", ["-o", archivePath, "-d", destDir], {
					windowsHide: true,
				});
			}
			return;
		}
		throw new ManagedDownloadError(
			"archive_extract_failed",
			`Unsupported archive format: ${path.basename(archivePath)}`,
		);
	} catch (err) {
		if (err instanceof ManagedDownloadError) throw err;
		throw new ManagedDownloadError(
			"archive_extract_failed",
			`Failed to extract ${path.basename(archivePath)}: ${err instanceof Error ? err.message : String(err)}`,
		);
	}
}
