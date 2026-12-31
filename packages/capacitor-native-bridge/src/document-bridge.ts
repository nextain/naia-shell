import { resolveTargetWindow, UNSET_WINDOW } from "./runtime.js";
import type {
	CapacitorDocumentHostBridge,
	CapacitorWindowLike,
	DraftSyncCandidate,
	HostBridgeFilePayload,
	HostDocumentKey,
	SaveCopyRequest,
	SaveCopyResult,
	ShareFileRequest,
} from "./types.js";

const DISALLOWED_CONTROL_CHARS_RE = /[\u0000-\u001f\u007f]/;

/**
 * Validates raw UTF-8 `HostDocumentKey` without applying `.normalize("NFC")`.
 *
 * Accepted formats:
 * - `host:<rawPathSha256>:<baseSha256>`
 * - `local:<baseSha256>:<docSessionUuid>`
 * - `new:<docSessionUuid>`
 *
 * Preserves exact raw UTF-8 code units so NFC and NFD keys never collide.
 */
export function validateHostDocumentKey(key: string): key is HostDocumentKey {
	if (typeof key !== "string" || key.length === 0) {
		return false;
	}
	if (DISALLOWED_CONTROL_CHARS_RE.test(key)) {
		return false;
	}
	const parts = key.split(":");
	const prefix = parts[0];
	if (prefix === "host" || prefix === "local") {
		if (parts.length !== 3) return false;
		const seg1 = parts[1];
		const seg2 = parts[2];
		return (
			seg1.length > 0 &&
			seg2.length > 0 &&
			seg1.trim().length > 0 &&
			seg2.trim().length > 0
		);
	}
	if (prefix === "new") {
		if (parts.length !== 2) return false;
		const seg1 = parts[1];
		return seg1.length > 0 && seg1.trim().length > 0;
	}
	return false;
}

const BASE64_PATTERN = /^[A-Za-z0-9+/]*={0,2}$/;

/**
 * Decodes standard base64 into a `Uint8Array` using Web-standard `atob`
 * (browser/WebView-safe with zero Node-only globals).
 * Throws an `Error` on malformed base64 input.
 */
function decodeBase64ToBytes(bytesBase64: string): Uint8Array<ArrayBuffer> {
	if (typeof bytesBase64 !== "string") {
		throw new Error("Invalid base64 input: expected string");
	}
	const normalized = bytesBase64.replace(/\s+/g, "");
	if (normalized.length === 0) {
		return new Uint8Array(new ArrayBuffer(0));
	}
	if (normalized.length % 4 !== 0 || !BASE64_PATTERN.test(normalized)) {
		throw new Error("Invalid base64 input: malformed encoding");
	}
	const atobFn = globalThis.atob;
	if (typeof atobFn !== "function") {
		throw new Error("Web API atob is unavailable in this runtime");
	}
	const binary = atobFn(normalized);
	const buffer = new ArrayBuffer(binary.length);
	const bytes = new Uint8Array(buffer);
	for (let i = 0; i < binary.length; i += 1) {
		bytes[i] = binary.charCodeAt(i);
	}
	return bytes;
}

async function sha256Hex(bytes: Uint8Array<ArrayBuffer>): Promise<string> {
	const subtle = globalThis.crypto?.subtle;
	if (!subtle || typeof subtle.digest !== "function") {
		throw new Error("WebCrypto crypto.subtle.digest is unavailable in this runtime");
	}
	const digest = await subtle.digest("SHA-256", bytes);
	const view = new Uint8Array(digest);
	let hex = "";
	for (let i = 0; i < view.length; i += 1) {
		hex += view[i].toString(16).padStart(2, "0");
	}
	return hex;
}

/**
 * Creates a CapacitorDocumentHostBridge that delegates to
 * `window.Capacitor?.Plugins?.NaiaDocumentHost` when available, and fails
 * closed with `{ supported: false }` / `{ ok: false, error: "document_host_unavailable" }`
 * when absent.
 */
export function createCapacitorDocumentHostBridge(
	win: CapacitorWindowLike | typeof UNSET_WINDOW = UNSET_WINDOW,
): CapacitorDocumentHostBridge {
	const getPlugin = () => {
		const target = resolveTargetWindow(win);
		return target?.Capacitor?.Plugins?.NaiaDocumentHost;
	};

	return {
		async openFile(opts) {
			const plugin = getPlugin();
			if (typeof plugin?.openFile !== "function") {
				return null;
			}
			return plugin.openFile(opts);
		},

		async saveCopy(req: SaveCopyRequest): Promise<SaveCopyResult> {
			if (!validateHostDocumentKey(req.docKey)) {
				return { ok: false, confirmed: false, error: "invalid_doc_key" };
			}
			const plugin = getPlugin();
			if (typeof plugin?.saveCopy !== "function") {
				return {
					ok: false,
					confirmed: false,
					error: "document_host_unavailable",
				};
			}
			return plugin.saveCopy(req);
		},

		async shareFile(req: ShareFileRequest) {
			if (!validateHostDocumentKey(req.docKey)) {
				return { ok: false, error: "invalid_doc_key" };
			}
			const plugin = getPlugin();
			if (typeof plugin?.shareFile !== "function") {
				return { ok: false, error: "document_host_unavailable" };
			}
			return plugin.shareFile(req);
		},

		draftSync: {
			async probe() {
				const plugin = getPlugin();
				if (typeof plugin?.draftSyncProbe !== "function") {
					return { supported: false };
				}
				return plugin.draftSyncProbe();
			},

			async list(opts) {
				const plugin = getPlugin();
				if (typeof plugin?.draftSyncList !== "function") {
					return [];
				}
				const res = await plugin.draftSyncList(opts);
				if (Array.isArray(res)) {
					return res;
				}
				if (
					res &&
					typeof res === "object" &&
					"candidates" in res &&
					Array.isArray(res.candidates)
				) {
					return res.candidates;
				}
				return [];
			},

			async get(docKey) {
				if (!validateHostDocumentKey(docKey)) {
					return null;
				}
				const plugin = getPlugin();
				if (typeof plugin?.draftSyncGet !== "function") {
					return null;
				}
				return plugin.draftSyncGet({ docKey });
			},

			async put(entry) {
				if (!validateHostDocumentKey(entry.docKey)) {
					return { ok: false };
				}
				const plugin = getPlugin();
				if (typeof plugin?.draftSyncPut !== "function") {
					return { ok: false };
				}
				return plugin.draftSyncPut(entry);
			},

			async discard(docKey) {
				if (!validateHostDocumentKey(docKey)) {
					return { ok: false };
				}
				const plugin = getPlugin();
				if (typeof plugin?.draftSyncDiscard !== "function") {
					return { ok: false };
				}
				return plugin.draftSyncDiscard({ docKey });
			},
		},
	};
}

export interface InMemoryDocumentHostBridgeOptions {
	maxBytes?: number;
	initialFiles?: readonly HostBridgeFilePayload[];
	/**
	 * Determines whether a `saveCopy` request is confirmed by the host OS picker.
	 * Defaults to `true`. Return `false` to simulate picker cancel / unconfirmed download.
	 */
	confirmSave?: (req: SaveCopyRequest) => boolean | Promise<boolean>;
	/** Optional override for savedUri format when `confirmed === true`. */
	buildSavedUri?: (req: SaveCopyRequest, docRevision: number) => string;
}

interface StoredDraftEntry {
	payload: HostBridgeFilePayload;
	draftSha256: string;
	docRevision: number;
	matchesOriginal: boolean;
}

/**
 * Deterministic in-memory reference implementation of `CapacitorDocumentHostBridge`
 * obeying all v1.1 contract invariants:
 * - Preserves exact raw UTF-8 `docKey` without NFC normalization.
 * - `draftSync.list()` always returns all stored drafts including `matchesOriginal: true`.
 * - `draftSync.put()` monotonically tracks `docRevision` and computes `matchesOriginal`.
 * - `draftSync.discard(docKey)` deletes only exact `docKey`.
 * - Unconfirmed `saveCopy()` (`confirmed === false`) retains temp draft untouched;
 *   confirmed `saveCopy()` increments `docRevision` and clears only that exact `docKey` draft.
 */
export function createInMemoryDocumentHostBridge(
	opts: InMemoryDocumentHostBridgeOptions = {},
): CapacitorDocumentHostBridge {
	const maxBytes = opts.maxBytes ?? 50 * 1024 * 1024;
	const filesQueue: HostBridgeFilePayload[] = [...(opts.initialFiles ?? [])];
	const drafts = new Map<string, StoredDraftEntry>();
	const revisions = new Map<string, number>();

	return {
		async openFile(openOpts) {
			const accept = openOpts?.acceptMimeTypes;
			if (!accept || accept.length === 0) {
				const next = filesQueue.shift();
				return next ? { ...next } : null;
			}
			const idx = filesQueue.findIndex((f) => accept.includes(f.mimeType));
			if (idx === -1) return null;
			const [matched] = filesQueue.splice(idx, 1);
			return matched ? { ...matched } : null;
		},

		async saveCopy(req: SaveCopyRequest): Promise<SaveCopyResult> {
			if (!validateHostDocumentKey(req.docKey)) {
				return { ok: false, confirmed: false, error: "invalid_doc_key" };
			}
			let savedBytes: Uint8Array<ArrayBuffer>;
			try {
				savedBytes = decodeBase64ToBytes(req.bytesBase64);
			} catch {
				return { ok: false, confirmed: false, error: "invalid_base64" };
			}
			const savedBytesSha256 = await sha256Hex(savedBytes);

			// Capture the exact draft snapshot/revision before awaiting async OS save confirmation
			// so a concurrent newer draft written during confirmation is never deleted.
			const preSaveDraft = drafts.get(req.docKey);
			const preSaveRevision = preSaveDraft?.docRevision;

			const confirmed = opts.confirmSave
				? Boolean(await opts.confirmSave(req))
				: true;

			if (!confirmed) {
				// Unconfirmed download or cancelled picker: preserve existing temp draft untouched.
				return {
					ok: false,
					confirmed: false,
					error: "save_unconfirmed",
				};
			}

			const latestDraft = drafts.get(req.docKey);
			const prevRev = Math.max(
				revisions.get(req.docKey) ?? 0,
				latestDraft?.docRevision ?? 0,
				req.docRevision ?? 0,
			);
			const nextRev = prevRev + 1;
			revisions.set(req.docKey, nextRev);

			// Clear the draft ONLY IF it is still the exact snapshot/revision that was saved.
			if (
				latestDraft !== undefined &&
				(latestDraft === preSaveDraft ||
					(preSaveRevision !== undefined &&
						latestDraft.docRevision === preSaveRevision &&
						latestDraft.draftSha256 === savedBytesSha256))
			) {
				drafts.delete(req.docKey);
			}

			const savedUri = opts.buildSavedUri
				? opts.buildSavedUri(req, nextRev)
				: `memory://saved/${encodeURIComponent(req.fileName)}?rev=${nextRev}`;

			return {
				ok: true,
				confirmed: true,
				savedUri,
				docRevision: nextRev,
			};
		},

		async shareFile(req: ShareFileRequest) {
			if (!validateHostDocumentKey(req.docKey)) {
				return { ok: false, error: "invalid_doc_key" };
			}
			return { ok: true };
		},

		draftSync: {
			async probe() {
				return { supported: true, maxBytes };
			},

			async list(listOpts) {
				const prefix = listOpts?.keyPrefix;
				const results: DraftSyncCandidate[] = [];
				for (const [key, entry] of drafts.entries()) {
					if (prefix !== undefined && !key.startsWith(prefix)) {
						continue;
					}
					results.push({
						docKey: entry.payload.docKey,
						fileName: entry.payload.fileName,
						baseSha256: entry.payload.baseSha256,
						draftSha256: entry.draftSha256,
						updatedAtIso: entry.payload.updatedAtIso,
						matchesOriginal: entry.matchesOriginal,
					});
				}
				return results;
			},

			async get(docKey) {
				if (!validateHostDocumentKey(docKey)) {
					return null;
				}
				const entry = drafts.get(docKey);
				return entry ? { ...entry.payload } : null;
			},

			async put(entry) {
				if (!validateHostDocumentKey(entry.docKey)) {
					return { ok: false };
				}
				let decodedBytes: Uint8Array<ArrayBuffer>;
				try {
					decodedBytes = decodeBase64ToBytes(entry.bytesBase64);
				} catch {
					return { ok: false };
				}
				if (decodedBytes.byteLength > maxBytes) {
					return { ok: false };
				}
				const draftSha256 = await sha256Hex(decodedBytes);
				const prevRev = Math.max(
					revisions.get(entry.docKey) ?? 0,
					drafts.get(entry.docKey)?.docRevision ?? 0,
				);
				const nextRev = Math.max(
					prevRev + 1,
					typeof entry.docRevision === "number" &&
						Number.isInteger(entry.docRevision) &&
						entry.docRevision > prevRev
						? entry.docRevision
						: prevRev + 1,
				);
				revisions.set(entry.docKey, nextRev);
				const payload: HostBridgeFilePayload = {
					docKey: entry.docKey,
					fileName: entry.fileName,
					mimeType: entry.mimeType,
					bytesBase64: entry.bytesBase64,
					baseSha256: entry.baseSha256,
					...(entry.rawPathSha256 !== undefined
						? { rawPathSha256: entry.rawPathSha256 }
						: {}),
					updatedAtIso: entry.updatedAtIso,
				};
				drafts.set(entry.docKey, {
					payload,
					draftSha256,
					docRevision: nextRev,
					matchesOriginal: draftSha256 === entry.baseSha256,
				});
				return { ok: true, docRevision: nextRev };
			},

			async discard(docKey) {
				if (!validateHostDocumentKey(docKey)) {
					return { ok: false };
				}
				const existed = drafts.delete(docKey);
				return { ok: existed };
			},
		},
	};
}
