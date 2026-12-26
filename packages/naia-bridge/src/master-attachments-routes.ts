import type { IncomingMessage, ServerResponse } from "node:http";
import type { AuditLogger } from "./audit-log.js";
import type { MasterAttachmentsStore } from "./master-attachments-store.js";
import {
	BridgeAttachmentError,
	formatContentDisposition,
	isValidBridgeAttachmentId,
	MAX_BRIDGE_ATTACHMENT_BYTES,
	MAX_BRIDGE_MULTIPART_OVERHEAD_BYTES,
	normalizeServedMime,
	parseMultipartAttachment,
	parseSingleByteRange,
} from "./master-attachments-validation.js";
import { hasPairingScope, type PairingStore } from "./pairing.js";
import type { PairingTokenScope } from "./shell-tools-contract.js";

const sendJson = (res: ServerResponse, status: number, data: unknown): void => {
	res.writeHead(status, { "content-type": "application/json" });
	res.end(JSON.stringify(data));
};

async function readBoundedBody(
	req: IncomingMessage,
	limit: number,
): Promise<Buffer> {
	const rawContentLength = req.headers["content-length"];
	if (rawContentLength !== undefined) {
		const declared = Number(rawContentLength);
		if (Number.isFinite(declared) && declared > limit) {
			req.pause();
			throw new BridgeAttachmentError(
				413,
				"attachment_too_large",
				false,
				{ maxBytes: MAX_BRIDGE_ATTACHMENT_BYTES },
				"Attachment exceeds 25 MB",
			);
		}
	}
	return new Promise((resolve, reject) => {
		const chunks: Buffer[] = [];
		let size = 0;
		let done = false;
		req.on("data", (part: Buffer) => {
			if (done) return;
			size += part.length;
			if (size > limit) {
				done = true;
				chunks.length = 0;
				req.pause();
				reject(
					new BridgeAttachmentError(
						413,
						"attachment_too_large",
						false,
						{ maxBytes: MAX_BRIDGE_ATTACHMENT_BYTES },
						"Attachment exceeds 25 MB",
					),
				);
				return;
			}
			chunks.push(part);
		});
		req.once("end", () => {
			if (!done) {
				done = true;
				resolve(Buffer.concat(chunks, size));
			}
		});
		req.once("error", (error) => {
			if (!done) {
				done = true;
				reject(error);
			}
		});
		req.once("aborted", () => {
			if (!done) {
				done = true;
				reject(new Error("request_aborted"));
			}
		});
	});
}

function hasAttachmentsAccess(
	scopes: readonly PairingTokenScope[] | undefined,
): boolean {
	return (
		hasPairingScope(scopes, "workspace:sync") ||
		hasPairingScope(scopes, "chat:stream")
	);
}

function parseOptionalMasterEpochHeader(
	header: string | string[] | undefined,
): number | undefined {
	if (header === undefined) return undefined;
	if (Array.isArray(header)) {
		throw new BridgeAttachmentError(400, "invalid_master_epoch");
	}
	const trimmed = header.trim();
	if (!/^(0|[1-9]\d*)$/.test(trimmed) || !Number.isSafeInteger(Number(trimmed))) {
		throw new BridgeAttachmentError(400, "invalid_master_epoch");
	}
	return Number(trimmed);
}

function parseOptionalDeviceIdHeader(
	header: string | string[] | undefined,
	fallback: string,
): string {
	if (header === undefined) return fallback;
	if (Array.isArray(header)) {
		throw new BridgeAttachmentError(400, "invalid_device_id");
	}
	const trimmed = header.trim();
	if (
		trimmed.length === 0 ||
		trimmed.length > 128 ||
		// biome-ignore lint/suspicious/noControlCharactersInRegex: reject control chars
		/[\x00-\x1f\x7f]/.test(trimmed)
	) {
		throw new BridgeAttachmentError(400, "invalid_device_id");
	}
	return trimmed;
}

export interface MasterAttachmentsLeaseProvider {
	masterEpoch: number;
	role?: string;
	assertActiveMasterLease(): void;
}

export interface CreateMasterAttachmentsRoutesDeps {
	store: MasterAttachmentsStore;
	pairingStore: PairingStore;
	audit: AuditLogger;
	master?: () => MasterAttachmentsLeaseProvider | null;
	accountScoped?: boolean;
}

export function createMasterAttachmentsRoutes(
	deps: CreateMasterAttachmentsRoutesDeps,
) {
	return async (
		req: IncomingMessage,
		res: ServerResponse,
		url: URL,
		auth: { tokenId: string; scopes?: PairingTokenScope[]; bearer: string },
	): Promise<void> => {
		const method = (req.method ?? "GET").toUpperCase();
		const rawSegments = url.pathname.split("/").slice(3); // after /v1/attachments
		const isCollection =
			rawSegments.length === 0 ||
			(rawSegments.length === 1 && rawSegments[0] === "");
		const isItem = rawSegments.length === 1 && rawSegments[0].length > 0;

		let status = 200;
		let attachmentId: string | undefined;
		let auditKind: string | undefined;
		let auditSize: number | undefined;

		const assertMutationAllowed = (expectedMasterEpoch?: number): number => {
			if (!deps.pairingStore.verifyToken(auth.bearer).valid) {
				throw new BridgeAttachmentError(
					403,
					"device_revoked",
					false,
					undefined,
					"Device token has been revoked",
				);
			}
			const currentLease = deps.master?.() ?? null;
			if (deps.accountScoped || currentLease) {
				if (!currentLease) {
					throw new BridgeAttachmentError(
						503,
						"master_lease_expired",
						true,
						undefined,
						"Master lease expired or fenced",
					);
				}
				try {
					currentLease.assertActiveMasterLease();
				} catch {
					throw new BridgeAttachmentError(
						503,
						"master_lease_expired",
						true,
						undefined,
						"Master lease expired or fenced",
					);
				}
				if (
					expectedMasterEpoch !== undefined &&
					currentLease.masterEpoch !== expectedMasterEpoch
				) {
					throw new BridgeAttachmentError(
						409,
						"stale_master_epoch",
						false,
						{ currentMasterEpoch: currentLease.masterEpoch },
						"Master epoch mismatch",
					);
				}
				return currentLease.masterEpoch;
			}
			return expectedMasterEpoch ?? 0;
		};

		try {
			if (!hasAttachmentsAccess(auth.scopes)) {
				throw new BridgeAttachmentError(403, "forbidden_scope");
			}

			// POST /v1/attachments
			if (method === "POST" && isCollection) {
				const expectedMasterEpoch = parseOptionalMasterEpochHeader(
					req.headers["x-master-epoch"],
				);
				const deviceId = parseOptionalDeviceIdHeader(
					req.headers["x-device-id"],
					auth.tokenId,
				);

				// Fail fast before buffering large payloads if lease/epoch/token invalid
				const initialMasterEpoch = assertMutationAllowed(expectedMasterEpoch);

				const rawContentType = req.headers["content-type"];
				const contentType =
					typeof rawContentType === "string" ? rawContentType : "";
				const mediaType = contentType.split(";", 1)[0].trim().toLowerCase();

				let fileName: string;
				let fileBytes: Buffer;

				if (mediaType === "multipart/form-data") {
					const payload = await readBoundedBody(
						req,
						MAX_BRIDGE_ATTACHMENT_BYTES + MAX_BRIDGE_MULTIPART_OVERHEAD_BYTES,
					);
					const parsed = parseMultipartAttachment(contentType, payload);
					fileName = parsed.name;
					fileBytes = parsed.data;
				} else if (mediaType === "application/octet-stream") {
					const headerFilename = req.headers["x-attachment-filename"];
					if (
						typeof headerFilename !== "string" ||
						headerFilename.length === 0
					) {
						throw new BridgeAttachmentError(
							400,
							"invalid_attachment_filename",
							false,
							undefined,
							"x-attachment-filename header is required",
						);
					}
					fileName = headerFilename;
					fileBytes = await readBoundedBody(req, MAX_BRIDGE_ATTACHMENT_BYTES);
				} else {
					throw new BridgeAttachmentError(
						415,
						"unsupported_media_type",
						false,
						undefined,
						"Expected multipart/form-data or application/octet-stream",
					);
				}

				const meta = await deps.store.saveAttachment({
					name: fileName,
					data: fileBytes,
					deviceId,
					masterEpoch: initialMasterEpoch,
					assertCommitAllowed: () => {
						assertMutationAllowed(expectedMasterEpoch);
					},
				});

				attachmentId = meta.id;
				auditKind = meta.kind;
				auditSize = meta.size;
				status = 201;
				sendJson(res, 201, meta);
				return;
			}

			// GET /v1/attachments
			if (method === "GET" && isCollection) {
				const attachments = await deps.store.listAttachments();
				sendJson(res, 200, { attachments });
				return;
			}

			// Item routes: /v1/attachments/:id
			if (isItem) {
				try {
					attachmentId = decodeURIComponent(rawSegments[0]);
				} catch {
					throw new BridgeAttachmentError(400, "invalid_attachment_id");
				}

				// GET or HEAD /v1/attachments/:id
				if (method === "GET" || method === "HEAD") {
					const { meta, totalSize } =
						await deps.store.statAttachmentBlob(attachmentId);
					auditKind = meta.kind;
					auditSize = totalSize;

					const rawRange = req.headers.range;
					let parsedRange: { start: number; end: number } | undefined;
					if (rawRange !== undefined) {
						if (Array.isArray(rawRange)) {
							throw new BridgeAttachmentError(416, "range_not_satisfiable", false, {
								totalSize,
							});
						}
						parsedRange = parseSingleByteRange(rawRange, totalSize);
					}

					const servedMime = normalizeServedMime(meta.mime, meta.name);
					const disposition = formatContentDisposition(meta.mime, meta.name);
					const commonHeaders: Record<string, string> = {
						"content-type": servedMime,
						"content-disposition": disposition,
						"x-content-type-options": "nosniff",
						"accept-ranges": "bytes",
						etag: `"${meta.sha256}"`,
						"cache-control": "private, no-cache",
					};

					if (method === "HEAD") {
						if (parsedRange) {
							status = 206;
							res.writeHead(206, {
								...commonHeaders,
								"content-range": `bytes ${parsedRange.start}-${parsedRange.end}/${totalSize}`,
								"content-length": String(parsedRange.end - parsedRange.start + 1),
							});
						} else {
							status = 200;
							res.writeHead(200, {
								...commonHeaders,
								"content-length": String(totalSize),
							});
						}
						res.end();
						return;
					}

					const opened = await deps.store.openAttachmentStream(
						attachmentId,
						parsedRange,
					);

					if (opened.partial) {
						status = 206;
						res.writeHead(206, {
							...commonHeaders,
							"content-range": `bytes ${opened.start}-${opened.end}/${opened.totalSize}`,
							"content-length": String(opened.end - opened.start + 1),
						});
					} else {
						status = 200;
						res.writeHead(200, {
							...commonHeaders,
							"content-length": String(opened.totalSize),
						});
					}

					if (opened.totalSize === 0) {
						opened.stream.destroy();
						res.end();
						return;
					}

					await new Promise<void>((resolve, reject) => {
						let settled = false;
						const finish = (err?: Error) => {
							if (settled) return;
							settled = true;
							if (err) reject(err);
							else resolve();
						};
						opened.stream.once("error", (err) => {
							if (!res.writableEnded) res.destroy();
							finish(err);
						});
						res.once("close", () => {
							if (!opened.stream.destroyed) opened.stream.destroy();
							finish();
						});
						res.once("finish", () => finish());
						opened.stream.pipe(res);
					});
					return;
				}

				// DELETE /v1/attachments/:id
				if (method === "DELETE") {
					const expectedMasterEpoch = parseOptionalMasterEpochHeader(
						req.headers["x-master-epoch"],
					);
					assertMutationAllowed(expectedMasterEpoch);
					const result = await deps.store.deleteAttachment(attachmentId, {
						assertCommitAllowed: () => {
							assertMutationAllowed(expectedMasterEpoch);
						},
					});
					sendJson(res, 200, result);
					return;
				}
			}

			throw new BridgeAttachmentError(404, "not_found");
		} catch (error) {
			const err =
				error instanceof BridgeAttachmentError
					? error
					: new BridgeAttachmentError(500, "internal_error");
			status = err.status;
			if (!res.headersSent) {
				if (err.status === 413) {
					res.setHeader("connection", "close");
				}
				if (
					err.status === 416 &&
					err.details &&
					typeof err.details.totalSize === "number"
				) {
					res.setHeader("content-range", `bytes */${err.details.totalSize}`);
				}
				sendJson(res, err.status, {
					error: err.error,
					...(err.retryable ? { retryable: true } : {}),
					...(err.details ?? {}),
					...(err.message && err.message !== err.error
						? { message: err.message }
						: {}),
				});
			}
		} finally {
			const safeAuditId = isValidBridgeAttachmentId(attachmentId)
				? attachmentId
				: undefined;
			void deps.audit
				.record({
					event: "master_attachments",
					method,
					path: isItem ? "/v1/attachments/:id" : "/v1/attachments",
					status,
					detail: {
						tokenId: auth.tokenId,
						...(safeAuditId ? { attachmentId: safeAuditId } : {}),
						...(auditKind ? { kind: auditKind } : {}),
						...(auditSize !== undefined ? { size: auditSize } : {}),
					},
				})
				.catch(() => {});
		}
	};
}
