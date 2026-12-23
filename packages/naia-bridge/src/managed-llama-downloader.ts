import { execFile } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import fsp from "node:fs/promises";
import type http from "node:http";
import https from "node:https";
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
export const DEFAULT_PARALLEL_THRESHOLD_BYTES = 32 * 1024 * 1024; // 32 MiB
export const DEFAULT_PARALLEL_CHUNK_SIZE_BYTES = 32 * 1024 * 1024; // 32 MiB
export const DEFAULT_PARALLEL_CONCURRENCY = 4;
const MAX_REDIRECT_HOPS = 8;
const MAX_CHUNK_RETRIES = 3;
const MAX_SIGNED_URL_REFRESHES = 2;
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);
const IPV4_FALLBACK_ERRNOS = new Set([
	"ENETUNREACH",
	"EAI_NONAME",
	"ENOTFOUND",
	"EHOSTUNREACH",
	"EAFNOSUPPORT",
]);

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

export type HttpsRequestFn = (
	url: string | URL,
	options: https.RequestOptions,
	callback?: (res: http.IncomingMessage) => void,
) => http.ClientRequest;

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
	httpsRequestImpl?: HttpsRequestFn;
	concurrency?: number;
	chunkSizeBytes?: number;
	parallelThresholdBytes?: number;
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

interface ParallelDownloadMeta {
	version: 1;
	url: string;
	totalBytes: number;
	chunkSizeBytes: number;
	completedChunks: number[];
	etag?: string;
}

interface ParallelProbeResult {
	finalUrl: string;
	totalBytes: number | null;
	acceptRanges: boolean;
	etag?: string;
}

function getHeaderString(
	headers: http.IncomingHttpHeaders,
	name: string,
): string | null {
	const value = headers[name.toLowerCase()];
	if (typeof value === "string") return value;
	if (Array.isArray(value) && value.length > 0) return value[0] ?? null;
	return null;
}

async function httpsRequestWithIpv4Fallback(
	url: string,
	options: https.RequestOptions & { highWaterMark?: number },
	signal: AbortSignal | undefined,
	httpsRequestImpl: HttpsRequestFn,
	inFlightRequests?: Set<http.ClientRequest>,
): Promise<{ req: http.ClientRequest; res: http.IncomingMessage }> {
	const attempt = (family: 4 | undefined) =>
		new Promise<{ req: http.ClientRequest; res: http.IncomingMessage }>(
			(resolve, reject) => {
				if (signal?.aborted) {
					reject(new ManagedDownloadError("download_aborted", "Download aborted"));
					return;
				}
				let settled = false;
				const reqOpts: https.RequestOptions & { highWaterMark?: number } = {
					...options,
					highWaterMark: options.highWaterMark ?? 1024 * 1024,
				};
				if (family !== undefined) {
					reqOpts.family = family;
				} else {
					delete reqOpts.family;
				}

				const req = httpsRequestImpl(url, reqOpts, (res) => {
					if (settled) {
						res.destroy();
						return;
					}
					settled = true;
					signal?.removeEventListener("abort", onAbort);
					resolve({ req, res });
				});

				inFlightRequests?.add(req);

				const cleanup = () => {
					signal?.removeEventListener("abort", onAbort);
					inFlightRequests?.delete(req);
				};

				const onAbort = () => {
					if (settled) return;
					settled = true;
					cleanup();
					req.destroy();
					reject(new ManagedDownloadError("download_aborted", "Download aborted"));
				};

				signal?.addEventListener("abort", onAbort, { once: true });

				req.on("error", (err) => {
					if (settled) return;
					settled = true;
					cleanup();
					if (signal?.aborted) {
						reject(new ManagedDownloadError("download_aborted", "Download aborted"));
						return;
					}
					reject(err);
				});

				req.end();
			},
		);

	try {
		return await attempt(4);
	} catch (err) {
		if (err instanceof ManagedDownloadError) throw err;
		const errCode = (err as NodeJS.ErrnoException | undefined)?.code;
		if (errCode && IPV4_FALLBACK_ERRNOS.has(errCode)) {
			return await attempt(undefined);
		}
		throw err;
	}
}

async function resolveParallelDownloadTarget(
	initialUrl: string,
	signal: AbortSignal | undefined,
	httpsRequestImpl: HttpsRequestFn,
): Promise<ParallelProbeResult> {
	const followRedirects = async (
		method: "HEAD" | "GET",
		extraHeaders: Record<string, string>,
	): Promise<{ finalUrl: string; res: http.IncomingMessage }> => {
		let currentUrl = validateDownloadUrl(initialUrl).toString();
		for (let hop = 0; hop <= MAX_REDIRECT_HOPS; hop++) {
			const { res } = await httpsRequestWithIpv4Fallback(
				currentUrl,
				{ method, headers: extraHeaders },
				signal,
				httpsRequestImpl,
			);
			const status = res.statusCode ?? 0;
			if (REDIRECT_STATUSES.has(status)) {
				const location = getHeaderString(res.headers, "location");
				res.resume();
				if (!location) {
					throw new ManagedDownloadError(
						"http_error",
						`Redirect (${status}) missing Location header`,
						status,
					);
				}
				const nextUrl = new URL(location, currentUrl).toString();
				currentUrl = validateDownloadUrl(nextUrl).toString();
				continue;
			}
			return { finalUrl: currentUrl, res };
		}
		throw new ManagedDownloadError(
			"too_many_redirects",
			`Exceeded maximum redirect hops (${MAX_REDIRECT_HOPS})`,
		);
	};

	let { finalUrl, res } = await followRedirects("HEAD", {});
	let status = res.statusCode ?? 0;
	if (status === 403 || status === 405 || status === 501) {
		res.resume();
		({ finalUrl, res } = await followRedirects("GET", { Range: "bytes=0-0" }));
		status = res.statusCode ?? 0;
	}

	const acceptRangesHeader = getHeaderString(res.headers, "accept-ranges");
	const contentRangeHeader = getHeaderString(res.headers, "content-range");
	const contentLengthHeader = getHeaderString(res.headers, "content-length");
	const etagHeader = getHeaderString(res.headers, "etag") ?? undefined;
	res.destroy();

	if (status !== 200 && status !== 206) {
		throw new ManagedDownloadError(
			"http_error",
			`Download probe failed with HTTP ${status} for ${path.basename(initialUrl)}`,
			status,
		);
	}

	let totalBytes: number | null = null;
	if (status === 206) {
		totalBytes = parseContentRangeTotal(contentRangeHeader);
	} else if (contentLengthHeader !== null) {
		const parsedLen = Number.parseInt(contentLengthHeader, 10);
		if (Number.isFinite(parsedLen) && parsedLen >= 0) {
			totalBytes = parsedLen;
		}
	}

	const acceptRanges =
		status === 206 ||
		(acceptRangesHeader !== null && acceptRangesHeader.toLowerCase().includes("bytes"));

	return {
		finalUrl,
		totalBytes,
		acceptRanges,
		etag: etagHeader,
	};
}

async function readValidParallelMeta(
	metaPath: string,
	partPath: string,
	totalBytes: number,
	chunkSizeBytes: number,
	etag: string | undefined,
): Promise<ParallelDownloadMeta | null> {
	try {
		const [partStat, raw] = await Promise.all([
			fsp.stat(partPath),
			fsp.readFile(metaPath, "utf8"),
		]);
		if (!partStat.isFile()) return null;
		const parsed = JSON.parse(raw) as Partial<ParallelDownloadMeta>;
		if (
			parsed.version !== 1 ||
			parsed.totalBytes !== totalBytes ||
			parsed.chunkSizeBytes !== chunkSizeBytes ||
			!Array.isArray(parsed.completedChunks)
		) {
			return null;
		}
		if (parsed.etag && etag && parsed.etag !== etag) {
			return null;
		}
		const numChunks = Math.ceil(totalBytes / chunkSizeBytes);
		const validChunks = Array.from(
			new Set(
				parsed.completedChunks.filter(
					(idx): idx is number =>
						typeof idx === "number" && Number.isInteger(idx) && idx >= 0 && idx < numChunks,
				),
			),
		);
		return {
			version: 1,
			url: typeof parsed.url === "string" ? parsed.url : "",
			totalBytes,
			chunkSizeBytes,
			completedChunks: validChunks,
			etag: parsed.etag ?? etag,
		};
	} catch {
		return null;
	}
}

function getChunkBounds(
	chunkIndex: number,
	chunkSizeBytes: number,
	totalBytes: number,
): { start: number; end: number; size: number } {
	const start = chunkIndex * chunkSizeBytes;
	const end = Math.min((chunkIndex + 1) * chunkSizeBytes, totalBytes) - 1;
	return { start, end, size: end - start + 1 };
}

async function downloadFileParallelHttps(params: {
	opts: DownloadFileOptions;
	probe: ParallelProbeResult;
	destPath: string;
	partPath: string;
	metaPath: string;
	statfsImpl: StatfsFn;
	httpsRequestImpl: HttpsRequestFn;
	now: () => number;
	progressIntervalMs: number;
}): Promise<DownloadFileResult> {
	const {
		opts,
		probe,
		destPath,
		partPath,
		metaPath,
		statfsImpl,
		httpsRequestImpl,
		now,
		progressIntervalMs,
	} = params;

	const totalBytes = probe.totalBytes!;
	const filename = path.basename(destPath);
	const destDir = path.dirname(destPath);
	const chunkSizeBytes = Math.max(1, opts.chunkSizeBytes ?? DEFAULT_PARALLEL_CHUNK_SIZE_BYTES);
	const concurrency = Math.max(1, opts.concurrency ?? DEFAULT_PARALLEL_CONCURRENCY);
	const numChunks = Math.ceil(totalBytes / chunkSizeBytes);

	const existingMeta = await readValidParallelMeta(
		metaPath,
		partPath,
		totalBytes,
		chunkSizeBytes,
		probe.etag,
	);
	const completedSet = new Set<number>(existingMeta?.completedChunks ?? []);
	let resumedFromBytes = 0;
	for (const idx of completedSet) {
		resumedFromBytes += getChunkBounds(idx, chunkSizeBytes, totalBytes).size;
	}

	const remainingBytes = Math.max(0, totalBytes - resumedFromBytes);
	await checkFreeDiskSpace(destDir, remainingBytes, statfsImpl);

	const pendingChunks: number[] = [];
	for (let i = 0; i < numChunks; i++) {
		if (!completedSet.has(i)) {
			pendingChunks.push(i);
		}
	}

	const meta: ParallelDownloadMeta = existingMeta ?? {
		version: 1,
		url: opts.url,
		totalBytes,
		chunkSizeBytes,
		completedChunks: [],
		etag: probe.etag,
	};

	let metaWriteChain = Promise.resolve();
	const persistMeta = () => {
		const snapshot: ParallelDownloadMeta = {
			...meta,
			completedChunks: Array.from(completedSet).sort((a, b) => a - b),
		};
		const tmpMetaPath = `${metaPath}.tmp`;
		metaWriteChain = metaWriteChain.then(async () => {
			await fsp.writeFile(tmpMetaPath, JSON.stringify(snapshot), "utf8");
			await fsp.rename(tmpMetaPath, metaPath);
		});
		return metaWriteChain;
	};

	const fh = await fsp.open(partPath, existingMeta ? "r+" : "w+", 0o644);
	const inFlightRequests = new Set<http.ClientRequest>();
	const inFlightBytes = new Map<number, number>();
	let completedBytes = resumedFromBytes;
	const startMs = now();
	let lastEmitMs = 0;

	const emitProgress = (force: boolean) => {
		if (!opts.onProgress) return;
		const currentMs = now();
		if (!force && currentMs - lastEmitMs < progressIntervalMs) return;
		lastEmitMs = currentMs;
		let activeBytes = 0;
		for (const v of inFlightBytes.values()) activeBytes += v;
		const downloadedBytes = Math.min(totalBytes, completedBytes + activeBytes);
		const elapsedSec = Math.max(0.001, (currentMs - startMs) / 1000);
		const sessionBytes = Math.max(0, downloadedBytes - resumedFromBytes);
		const bytesPerSec = Math.round(sessionBytes / elapsedSec);
		const percent =
			totalBytes > 0
				? Math.min(100, Math.round((downloadedBytes / totalBytes) * 1000) / 10)
				: null;
		const etaSec =
			totalBytes > downloadedBytes && bytesPerSec > 0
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

	let currentFinalUrl = probe.finalUrl;
	let urlRefreshCount = 0;
	let activeRefreshPromise: Promise<string> | null = null;

	const refreshSignedUrl = async (expiredUrl: string): Promise<string> => {
		if (currentFinalUrl !== expiredUrl) {
			return currentFinalUrl;
		}
		if (!activeRefreshPromise) {
			if (urlRefreshCount >= MAX_SIGNED_URL_REFRESHES) {
				throw new ManagedDownloadError(
					"http_error",
					`Signed download URL expired and exceeded refresh limit for ${filename}`,
					403,
				);
			}
			urlRefreshCount += 1;
			activeRefreshPromise = resolveParallelDownloadTarget(
				opts.url,
				opts.signal,
				httpsRequestImpl,
			)
				.then((refreshed) => {
					currentFinalUrl = refreshed.finalUrl;
					return currentFinalUrl;
				})
				.finally(() => {
					activeRefreshPromise = null;
				});
		}
		return await activeRefreshPromise;
	};

	const onAbort = () => {
		for (const req of inFlightRequests) {
			req.destroy();
		}
	};
	opts.signal?.addEventListener("abort", onAbort, { once: true });

	try {
		if (!existingMeta) {
			await persistMeta();
		}

		const downloadChunkAttempt = async (chunkIndex: number): Promise<void> => {
			const { start, end, size: expectedChunkBytes } = getChunkBounds(
				chunkIndex,
				chunkSizeBytes,
				totalBytes,
			);
			const targetUrl = currentFinalUrl;
			let requestUrl = validateDownloadUrl(targetUrl).toString();
			let req!: http.ClientRequest;
			let res!: http.IncomingMessage;
			let status = 0;

			for (let hop = 0; hop <= MAX_REDIRECT_HOPS; hop++) {
				({ req, res } = await httpsRequestWithIpv4Fallback(
					requestUrl,
					{
						method: "GET",
						headers: { Range: `bytes=${start}-${end}` },
						highWaterMark: 1024 * 1024,
					},
					opts.signal,
					httpsRequestImpl,
					inFlightRequests,
				));

				status = res.statusCode ?? 0;
				if (REDIRECT_STATUSES.has(status)) {
					const location = getHeaderString(res.headers, "location");
					res.resume();
					inFlightRequests.delete(req);
					if (!location) {
						throw new ManagedDownloadError(
							"http_error",
							`Redirect (${status}) missing Location header`,
							status,
						);
					}
					const nextUrl = new URL(location, requestUrl).toString();
					requestUrl = validateDownloadUrl(nextUrl).toString();
					continue;
				}
				break;
			}

			if (REDIRECT_STATUSES.has(status)) {
				throw new ManagedDownloadError(
					"too_many_redirects",
					`Exceeded maximum redirect hops (${MAX_REDIRECT_HOPS})`,
				);
			}
			if (status === 403 || status === 410) {
				res.resume();
				inFlightRequests.delete(req);
				await refreshSignedUrl(targetUrl);
				throw new ManagedDownloadError(
					"http_error",
					`Signed URL expired with HTTP ${status}`,
					status,
				);
			}
			if (status !== 206 && !(status === 200 && numChunks === 1)) {
				res.resume();
				inFlightRequests.delete(req);
				throw new ManagedDownloadError(
					"http_error",
					`Range request failed with HTTP ${status} for ${filename}`,
					status,
				);
			}

			let chunkBytesWritten = 0;
			inFlightBytes.set(chunkIndex, 0);

			await new Promise<void>((resolve, reject) => {
				let settled = false;
				let writeQueue = Promise.resolve();
				let ended = false;

				const finish = (err?: Error) => {
					if (settled) return;
					settled = true;
					inFlightRequests.delete(req);
					opts.signal?.removeEventListener("abort", onChunkAbort);
					if (err) reject(err);
					else resolve();
				};

				const onChunkAbort = () => {
					res.destroy();
					finish(new ManagedDownloadError("download_aborted", "Download aborted"));
				};

				if (opts.signal?.aborted) {
					onChunkAbort();
					return;
				}
				opts.signal?.addEventListener("abort", onChunkAbort, { once: true });

				res.on("data", (buf: Buffer) => {
					if (settled) return;
					if (chunkBytesWritten + buf.length > expectedChunkBytes) {
						res.destroy();
						req.destroy();
						finish(
							new ManagedDownloadError(
								"incomplete_download",
								`Chunk ${chunkIndex} overflow: received ${chunkBytesWritten + buf.length} bytes, expected ${expectedChunkBytes}`,
							),
						);
						return;
					}
					res.pause();
					const writePos = start + chunkBytesWritten;
					chunkBytesWritten += buf.length;
					writeQueue = writeQueue
						.then(async () => {
							if (settled) return;
							let written = 0;
							while (written < buf.length) {
								const result = await fh.write(
									buf,
									written,
									buf.length - written,
									writePos + written,
								);
								if (result.bytesWritten <= 0) {
									throw new Error("Short write to partial download file");
								}
								written += result.bytesWritten;
							}
							inFlightBytes.set(chunkIndex, chunkBytesWritten);
							emitProgress(false);
							if (!ended && !settled) {
								res.resume();
							}
						})
						.catch((err) => {
							res.destroy();
							finish(err instanceof Error ? err : new Error(String(err)));
						});
				});

				res.on("error", (err) => {
					if (opts.signal?.aborted) {
						finish(new ManagedDownloadError("download_aborted", "Download aborted"));
					} else {
						finish(err instanceof Error ? err : new Error(String(err)));
					}
				});

				res.on("close", () => {
					if (!ended && !settled) {
						finish(
							new ManagedDownloadError(
								"incomplete_download",
								`Chunk ${chunkIndex} stream closed prematurely`,
							),
						);
					}
				});

				res.on("end", () => {
					ended = true;
					writeQueue
						.then(() => {
							if (settled) return;
							if (opts.signal?.aborted) {
								finish(new ManagedDownloadError("download_aborted", "Download aborted"));
								return;
							}
							if (chunkBytesWritten !== expectedChunkBytes) {
								finish(
									new ManagedDownloadError(
										"incomplete_download",
										`Chunk ${chunkIndex} truncated: expected ${expectedChunkBytes} bytes, got ${chunkBytesWritten}`,
									),
								);
								return;
							}
							finish();
						})
						.catch((err) => finish(err instanceof Error ? err : new Error(String(err))));
				});
			});
		};

		const downloadChunkWithRetry = async (chunkIndex: number): Promise<void> => {
			let lastError: unknown;
			for (let attempt = 0; attempt <= MAX_CHUNK_RETRIES; attempt++) {
				if (opts.signal?.aborted) {
					throw new ManagedDownloadError("download_aborted", "Download aborted");
				}
				try {
					await downloadChunkAttempt(chunkIndex);
					const chunkSize = getChunkBounds(chunkIndex, chunkSizeBytes, totalBytes).size;
					inFlightBytes.delete(chunkIndex);
					completedBytes += chunkSize;
					completedSet.add(chunkIndex);
					await persistMeta();
					emitProgress(false);
					return;
				} catch (err) {
					inFlightBytes.delete(chunkIndex);
					lastError = err;
					if (
						opts.signal?.aborted ||
						(err instanceof ManagedDownloadError && err.code === "download_aborted")
					) {
						throw new ManagedDownloadError("download_aborted", "Download aborted");
					}
					if (
						err instanceof ManagedDownloadError &&
						(err.code === "disallowed_download_host" ||
							err.code === "invalid_download_url" ||
							err.code === "too_many_redirects")
					) {
						throw err;
					}
					if (attempt < MAX_CHUNK_RETRIES) {
						const delayMs = Math.min(2000, 100 * 2 ** attempt);
						await new Promise<void>((resolve) => {
							const timer = setTimeout(resolve, delayMs);
							const cancelWait = () => {
								clearTimeout(timer);
								resolve();
							};
							opts.signal?.addEventListener("abort", cancelWait, { once: true });
						});
					}
				}
			}
			throw lastError;
		};

		let nextQueueIdx = 0;
		const workerCount = Math.min(concurrency, pendingChunks.length);
		const workers = Array.from({ length: workerCount }, async () => {
			while (true) {
				if (opts.signal?.aborted) {
					throw new ManagedDownloadError("download_aborted", "Download aborted");
				}
				const idx = nextQueueIdx++;
				if (idx >= pendingChunks.length) return;
				await downloadChunkWithRetry(pendingChunks[idx]!);
			}
		});

		await Promise.all(workers);
		await metaWriteChain;
	} catch (err) {
		await metaWriteChain.catch(() => {});
		await fh.close().catch(() => {});
		if (
			(opts.signal?.aborted ||
				(err instanceof ManagedDownloadError && err.code === "download_aborted")) &&
			opts.deletePartialOnCancel
		) {
			await Promise.all([
				fsp.rm(partPath, { force: true }),
				fsp.rm(metaPath, { force: true }),
				fsp.rm(`${metaPath}.tmp`, { force: true }),
			]);
		}
		if (opts.signal?.aborted && !(err instanceof ManagedDownloadError && err.code === "download_aborted")) {
			throw new ManagedDownloadError("download_aborted", "Download aborted");
		}
		throw err;
	} finally {
		opts.signal?.removeEventListener("abort", onAbort);
	}

	await fh.close();

	const finalStat = await fsp.stat(partPath);
	if (finalStat.size !== totalBytes) {
		throw new ManagedDownloadError(
			"incomplete_download",
			`incomplete_download: expected ${totalBytes} bytes, got ${finalStat.size}`,
		);
	}

	if (opts.sha256) {
		const actualSha = await computeFileSha256(partPath);
		if (actualSha.toLowerCase() !== opts.sha256.toLowerCase()) {
			await Promise.all([
				fsp.rm(partPath, { force: true }),
				fsp.rm(metaPath, { force: true }),
			]);
			throw new ManagedDownloadError(
				"sha256_mismatch",
				`SHA-256 mismatch for ${filename}: expected ${opts.sha256}, got ${actualSha}`,
			);
		}
	}

	await fsp.rename(partPath, destPath);
	await Promise.all([
		fsp.rm(metaPath, { force: true }),
		fsp.rm(`${metaPath}.tmp`, { force: true }),
	]);
	emitProgress(true);

	return {
		destPath,
		downloadedBytes: totalBytes,
		resumedFromBytes,
		sha256: opts.sha256,
	};
}

export async function downloadFileResumable(
	opts: DownloadFileOptions,
): Promise<DownloadFileResult> {
	const fetchImpl = opts.fetchImpl ?? fetch;
	const httpsRequestImpl = opts.httpsRequestImpl ?? https.request;
	const statfsImpl = opts.statfsImpl ?? fsp.statfs;
	const now = opts.now ?? (() => Date.now());
	const progressIntervalMs = opts.progressIntervalMs ?? 250;
	const concurrency = opts.concurrency ?? DEFAULT_PARALLEL_CONCURRENCY;
	const parallelThresholdBytes =
		opts.parallelThresholdBytes ?? DEFAULT_PARALLEL_THRESHOLD_BYTES;

	validateDownloadUrl(opts.url);

	if (opts.signal?.aborted) {
		throw new ManagedDownloadError("download_aborted", "Download aborted before start");
	}

	const destPath = path.resolve(opts.destPath);
	const destDir = path.dirname(destPath);
	const partPath = `${destPath}.part`;
	const metaPath = `${partPath}.meta.json`;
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

	let metaExists = false;
	try {
		const metaStat = await fsp.stat(metaPath);
		metaExists = metaStat.isFile();
	} catch {
		metaExists = false;
	}

	if (opts.expectedBytes && opts.expectedBytes > 0) {
		const remainingEstimate = Math.max(0, opts.expectedBytes - existingPartBytes);
		await checkFreeDiskSpace(destDir, remainingEstimate, statfsImpl);
	}

	const isLegacySingleStreamPartial = existingPartBytes > 0 && !metaExists;
	if (
		(opts.fetchImpl === undefined || opts.fetchImpl === globalThis.fetch) &&
		concurrency > 1 &&
		!isLegacySingleStreamPartial
	) {
		let probe: ParallelProbeResult;
		try {
			probe = await resolveParallelDownloadTarget(opts.url, opts.signal, httpsRequestImpl);
		} catch (err) {
			if (
				(opts.signal?.aborted ||
					(err instanceof ManagedDownloadError && err.code === "download_aborted")) &&
				opts.deletePartialOnCancel
			) {
				await Promise.all([
					fsp.rm(partPath, { force: true }),
					fsp.rm(metaPath, { force: true }),
				]);
			}
			throw err;
		}
		if (
			probe.acceptRanges &&
			probe.totalBytes !== null &&
			probe.totalBytes >= parallelThresholdBytes
		) {
			return await downloadFileParallelHttps({
				opts,
				probe,
				destPath,
				partPath,
				metaPath,
				statfsImpl,
				httpsRequestImpl,
				now,
				progressIntervalMs,
			});
		}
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
