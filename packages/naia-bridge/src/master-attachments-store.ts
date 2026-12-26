import { randomUUID } from "node:crypto";
import type { ReadStream } from "node:fs";
import { mkdir, open, readFile, rename, rm, stat } from "node:fs/promises";
import path from "node:path";
import {
	BridgeAttachmentError,
	type BridgeAttachmentKind,
	type ByteRange,
	DEFAULT_BRIDGE_ATTACHMENT_QUOTA_BYTES,
	isValidBridgeAttachmentId,
	validateBridgeAttachment,
} from "./master-attachments-validation.js";

export interface MasterAttachmentsStoreOptions {
	stateDir: string;
	quotaBytes?: number;
	now?: () => number;
}

export interface BridgeAttachmentMeta {
	id: string;
	name: string;
	mime: string;
	size: number;
	sha256: string;
	kind: BridgeAttachmentKind;
	deviceId: string;
	masterEpoch: number;
	createdAt: string;
	url: string;
}

interface PersistedAttachmentsIndex {
	version: 1;
	attachments: BridgeAttachmentMeta[];
}

export interface SaveBridgeAttachmentInput {
	name: string;
	data: Buffer;
	deviceId: string;
	masterEpoch: number;
	assertCommitAllowed?: () => void | Promise<void>;
}

export interface DeleteBridgeAttachmentOptions {
	assertCommitAllowed?: () => void | Promise<void>;
}

export interface AttachmentStreamResult {
	meta: BridgeAttachmentMeta;
	stream: ReadStream;
	totalSize: number;
	start: number;
	end: number;
	partial: boolean;
}

export interface AttachmentRangeReadResult {
	meta: BridgeAttachmentMeta;
	data: Buffer;
	totalSize: number;
	start: number;
	end: number;
	partial: boolean;
}

async function atomicWriteBytes(filePath: string, data: Buffer | string): Promise<void> {
	await mkdir(path.dirname(filePath), { recursive: true, mode: 0o700 });
	const tmpPath = `${filePath}.${process.pid}.${randomUUID()}.tmp`;
	try {
		const handle = await open(tmpPath, "wx", 0o600);
		try {
			if (typeof data === "string") {
				await handle.writeFile(data, "utf8");
			} else {
				await handle.writeFile(data);
			}
			await handle.sync();
		} finally {
			await handle.close();
		}
		await rename(tmpPath, filePath);
	} finally {
		await rm(tmpPath, { force: true });
	}
}

function isValidStoredAttachmentMeta(value: unknown): value is BridgeAttachmentMeta {
	if (!value || typeof value !== "object" || Array.isArray(value)) return false;
	const rec = value as Record<string, unknown>;
	return (
		isValidBridgeAttachmentId(rec.id) &&
		typeof rec.name === "string" &&
		rec.name.length > 0 &&
		typeof rec.mime === "string" &&
		rec.mime.length > 0 &&
		typeof rec.size === "number" &&
		Number.isSafeInteger(rec.size) &&
		rec.size >= 0 &&
		typeof rec.sha256 === "string" &&
		/^[a-f0-9]{64}$/i.test(rec.sha256) &&
		(rec.kind === "image" ||
			rec.kind === "video" ||
			rec.kind === "audio" ||
			rec.kind === "file") &&
		typeof rec.deviceId === "string" &&
		typeof rec.masterEpoch === "number" &&
		Number.isSafeInteger(rec.masterEpoch) &&
		rec.masterEpoch >= 0 &&
		typeof rec.createdAt === "string" &&
		typeof rec.url === "string"
	);
}

function cloneMeta(meta: BridgeAttachmentMeta): BridgeAttachmentMeta {
	return {
		id: meta.id,
		name: meta.name,
		mime: meta.mime,
		size: meta.size,
		sha256: meta.sha256,
		kind: meta.kind,
		deviceId: meta.deviceId,
		masterEpoch: meta.masterEpoch,
		createdAt: meta.createdAt,
		url: meta.url,
	};
}

export class MasterAttachmentsStore {
	readonly attachmentsDir: string;
	readonly indexFilePath: string;
	readonly blobsDir: string;
	readonly quotaBytes: number;

	private readonly now: () => number;
	private index: PersistedAttachmentsIndex | null = null;
	private mutex: Promise<void> = Promise.resolve();

	constructor(options: MasterAttachmentsStoreOptions) {
		this.attachmentsDir = path.join(
			path.resolve(options.stateDir),
			"master-attachments",
		);
		this.indexFilePath = path.join(this.attachmentsDir, "index.json");
		this.blobsDir = path.join(this.attachmentsDir, "blobs");
		this.quotaBytes =
			options.quotaBytes ?? DEFAULT_BRIDGE_ATTACHMENT_QUOTA_BYTES;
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

	private resolveBlobPath(id: string): string {
		if (!isValidBridgeAttachmentId(id)) {
			throw new BridgeAttachmentError(
				400,
				"invalid_attachment_id",
				false,
				undefined,
				"Invalid attachment id",
			);
		}
		const resolved = path.resolve(this.blobsDir, id);
		const expectedPrefix = `${this.blobsDir}${path.sep}`;
		if (!resolved.startsWith(expectedPrefix)) {
			throw new BridgeAttachmentError(
				400,
				"invalid_attachment_id",
				false,
				undefined,
				"Invalid attachment id",
			);
		}
		return resolved;
	}

	private async ensureLoaded(): Promise<PersistedAttachmentsIndex> {
		if (this.index) return this.index;
		try {
			const raw = await readFile(this.indexFilePath, "utf8");
			const parsed = JSON.parse(raw) as Partial<PersistedAttachmentsIndex> | null;
			if (
				parsed &&
				typeof parsed === "object" &&
				parsed.version === 1 &&
				Array.isArray(parsed.attachments)
			) {
				const attachments = parsed.attachments
					.filter(isValidStoredAttachmentMeta)
					.map((entry) => ({
						...cloneMeta(entry),
						url: `/v1/attachments/${entry.id}`,
					}));
				this.index = { version: 1, attachments };
				return this.index;
			}
			throw new BridgeAttachmentError(
				500,
				"corrupt_attachments_index",
				false,
				undefined,
				"Persisted attachments index is invalid",
			);
		} catch (error) {
			if ((error as NodeJS.ErrnoException)?.code === "ENOENT") {
				this.index = { version: 1, attachments: [] };
				return this.index;
			}
			throw error;
		}
	}

	async saveAttachment(
		input: SaveBridgeAttachmentInput,
	): Promise<BridgeAttachmentMeta> {
		if (
			typeof input.deviceId !== "string" ||
			input.deviceId.trim().length === 0 ||
			input.deviceId.length > 128 ||
			// biome-ignore lint/suspicious/noControlCharactersInRegex: reject control chars
			/[\x00-\x1f\x7f]/.test(input.deviceId)
		) {
			throw new BridgeAttachmentError(400, "invalid_device_id");
		}
		if (!Number.isSafeInteger(input.masterEpoch) || input.masterEpoch < 0) {
			throw new BridgeAttachmentError(400, "invalid_master_epoch");
		}

		// Fail-closed filename + size + magic-byte validation BEFORE acquiring disk
		const validated = validateBridgeAttachment(input.name, input.data);

		return this.withMutex(async () => {
			const index = await this.ensureLoaded();
			if (input.assertCommitAllowed) {
				await input.assertCommitAllowed();
			}

			const usedBytes = index.attachments.reduce((acc, item) => acc + item.size, 0);
			if (usedBytes + validated.size > this.quotaBytes) {
				throw new BridgeAttachmentError(
					413,
					"attachment_quota_exceeded",
					false,
					{
						quotaBytes: this.quotaBytes,
						usedBytes,
						requestedBytes: validated.size,
					},
					"Attachment storage quota exceeded",
				);
			}

			const id = randomUUID();
			const blobPath = this.resolveBlobPath(id);
			const createdAt = new Date(this.now()).toISOString();
			const meta: BridgeAttachmentMeta = {
				id,
				name: input.name,
				mime: validated.mime,
				size: validated.size,
				sha256: validated.sha256,
				kind: validated.kind,
				deviceId: input.deviceId.trim(),
				masterEpoch: input.masterEpoch,
				createdAt,
				url: `/v1/attachments/${id}`,
			};

			await atomicWriteBytes(blobPath, input.data);
			const nextAttachments = [meta, ...index.attachments];
			const nextIndex: PersistedAttachmentsIndex = {
				version: 1,
				attachments: nextAttachments,
			};
			try {
				await atomicWriteBytes(
					this.indexFilePath,
					`${JSON.stringify(nextIndex, null, 2)}\n`,
				);
			} catch (error) {
				await rm(blobPath, { force: true }).catch(() => {});
				throw error;
			}
			this.index = nextIndex;
			return cloneMeta(meta);
		});
	}

	async listAttachments(): Promise<BridgeAttachmentMeta[]> {
		return this.withMutex(async () => {
			const index = await this.ensureLoaded();
			return [...index.attachments]
				.sort((a, b) => {
					const diff = Date.parse(b.createdAt) - Date.parse(a.createdAt);
					return Number.isNaN(diff) ? 0 : diff;
				})
				.map(cloneMeta);
		});
	}

	async getAttachmentMeta(id: string): Promise<BridgeAttachmentMeta | null> {
		if (!isValidBridgeAttachmentId(id)) {
			throw new BridgeAttachmentError(
				400,
				"invalid_attachment_id",
				false,
				undefined,
				"Invalid attachment id",
			);
		}
		return this.withMutex(async () => {
			const index = await this.ensureLoaded();
			const found = index.attachments.find((item) => item.id === id);
			return found ? cloneMeta(found) : null;
		});
	}

	async statAttachmentBlob(
		id: string,
	): Promise<{ meta: BridgeAttachmentMeta; totalSize: number }> {
		const meta = await this.getAttachmentMeta(id);
		if (!meta) {
			throw new BridgeAttachmentError(
				404,
				"attachment_not_found",
				false,
				undefined,
				"Attachment not found",
			);
		}
		const blobPath = this.resolveBlobPath(id);
		try {
			const st = await stat(blobPath);
			if (!st.isFile()) {
				throw new BridgeAttachmentError(
					404,
					"attachment_not_found",
					false,
					undefined,
					"Attachment not found",
				);
			}
			return { meta, totalSize: st.size };
		} catch (error) {
			if (error instanceof BridgeAttachmentError) throw error;
			if ((error as NodeJS.ErrnoException)?.code === "ENOENT") {
				throw new BridgeAttachmentError(
					404,
					"attachment_not_found",
					false,
					undefined,
					"Attachment not found",
				);
			}
			throw new BridgeAttachmentError(500, "internal_error");
		}
	}

	async openAttachmentStream(
		id: string,
		range?: ByteRange,
	): Promise<AttachmentStreamResult> {
		const meta = await this.getAttachmentMeta(id);
		if (!meta) {
			throw new BridgeAttachmentError(
				404,
				"attachment_not_found",
				false,
				undefined,
				"Attachment not found",
			);
		}
		const blobPath = this.resolveBlobPath(id);
		let handle: Awaited<ReturnType<typeof open>>;
		try {
			handle = await open(blobPath, "r");
		} catch (error) {
			if ((error as NodeJS.ErrnoException)?.code === "ENOENT") {
				throw new BridgeAttachmentError(
					404,
					"attachment_not_found",
					false,
					undefined,
					"Attachment not found",
				);
			}
			throw new BridgeAttachmentError(500, "internal_error");
		}

		try {
			const st = await handle.stat();
			const totalSize = st.size;
			if (range) {
				if (
					totalSize === 0 ||
					range.start < 0 ||
					range.end < range.start ||
					range.end >= totalSize
				) {
					await handle.close();
					throw new BridgeAttachmentError(
						416,
						"range_not_satisfiable",
						false,
						{ totalSize },
						"Requested range not satisfiable",
					);
				}
				const stream = handle.createReadStream({
					start: range.start,
					end: range.end,
					autoClose: true,
				});
				return {
					meta,
					stream,
					totalSize,
					start: range.start,
					end: range.end,
					partial: true,
				};
			}

			const stream = handle.createReadStream({ autoClose: true });
			return {
				meta,
				stream,
				totalSize,
				start: 0,
				end: totalSize > 0 ? totalSize - 1 : 0,
				partial: false,
			};
		} catch (error) {
			await handle.close().catch(() => {});
			if (error instanceof BridgeAttachmentError) throw error;
			throw new BridgeAttachmentError(500, "internal_error");
		}
	}

	async readAttachmentRange(
		id: string,
		range?: ByteRange,
	): Promise<AttachmentRangeReadResult> {
		const meta = await this.getAttachmentMeta(id);
		if (!meta) {
			throw new BridgeAttachmentError(
				404,
				"attachment_not_found",
				false,
				undefined,
				"Attachment not found",
			);
		}
		const blobPath = this.resolveBlobPath(id);
		let handle: Awaited<ReturnType<typeof open>>;
		try {
			handle = await open(blobPath, "r");
		} catch (error) {
			if ((error as NodeJS.ErrnoException)?.code === "ENOENT") {
				throw new BridgeAttachmentError(
					404,
					"attachment_not_found",
					false,
					undefined,
					"Attachment not found",
				);
			}
			throw new BridgeAttachmentError(500, "internal_error");
		}

		try {
			const st = await handle.stat();
			const totalSize = st.size;
			if (range) {
				if (
					totalSize === 0 ||
					range.start < 0 ||
					range.end < range.start ||
					range.end >= totalSize
				) {
					throw new BridgeAttachmentError(
						416,
						"range_not_satisfiable",
						false,
						{ totalSize },
						"Requested range not satisfiable",
					);
				}
				const length = range.end - range.start + 1;
				const buf = Buffer.allocUnsafe(length);
				let bytesRead = 0;
				while (bytesRead < length) {
					const res = await handle.read(
						buf,
						bytesRead,
						length - bytesRead,
						range.start + bytesRead,
					);
					if (res.bytesRead === 0) break;
					bytesRead += res.bytesRead;
				}
				return {
					meta,
					data: buf.subarray(0, bytesRead),
					totalSize,
					start: range.start,
					end: range.end,
					partial: true,
				};
			}

			const data = await handle.readFile();
			return {
				meta,
				data,
				totalSize,
				start: 0,
				end: totalSize > 0 ? totalSize - 1 : 0,
				partial: false,
			};
		} finally {
			await handle.close().catch(() => {});
		}
	}

	async deleteAttachment(
		id: string,
		options?: DeleteBridgeAttachmentOptions,
	): Promise<{ ok: true; id: string }> {
		const blobPath = this.resolveBlobPath(id);
		return this.withMutex(async () => {
			const index = await this.ensureLoaded();
			if (options?.assertCommitAllowed) {
				await options.assertCommitAllowed();
			}

			const idx = index.attachments.findIndex((item) => item.id === id);
			if (idx < 0) {
				throw new BridgeAttachmentError(
					404,
					"attachment_not_found",
					false,
					undefined,
					"Attachment not found",
				);
			}

			const nextAttachments = [
				...index.attachments.slice(0, idx),
				...index.attachments.slice(idx + 1),
			];
			const nextIndex: PersistedAttachmentsIndex = {
				version: 1,
				attachments: nextAttachments,
			};

			await atomicWriteBytes(
				this.indexFilePath,
				`${JSON.stringify(nextIndex, null, 2)}\n`,
			);
			this.index = nextIndex;
			await rm(blobPath, { force: true });
			return { ok: true, id };
		});
	}

	async getUsage(): Promise<{
		count: number;
		usedBytes: number;
		quotaBytes: number;
	}> {
		return this.withMutex(async () => {
			const index = await this.ensureLoaded();
			const usedBytes = index.attachments.reduce((acc, item) => acc + item.size, 0);
			return {
				count: index.attachments.length,
				usedBytes,
				quotaBytes: this.quotaBytes,
			};
		});
	}
}
