/**
 * Bounded per-requestId in-memory staging store for multimodal inline images
 * inside `agent-worker.ts`.
 *
 * Keeps `chat_request` JSON wire messages free of raw base64 (preserving
 * `AttachmentRef` purity), while hydrating `ChatMessage.inlineImages` right
 * before `openai-compat-provider.ts` builds `{ type: "image_url" }` parts.
 */

import type { ChatMessage, InlineImage } from "@naia-agent/domain/chat.js";

export interface StagedTurnAttachmentItem {
	readonly localRef: string;
	readonly mimeType: "image/png" | "image/jpeg" | "image/webp";
	readonly dataBase64: string;
	readonly name?: string;
}

export interface StagedTurnAttachmentStoreOptions {
	/** Entry TTL in milliseconds (default: 5 minutes). */
	ttlMs?: number;
	/** Maximum number of concurrent requestId buckets kept in memory (default: 32). */
	maxTurns?: number;
	/** Maximum number of staged images accepted per requestId (default: 16). */
	maxImagesPerTurn?: number;
	/** Injectable clock for deterministic unit tests. */
	now?: () => number;
}

interface StagedTurnBucket {
	readonly createdAt: number;
	readonly byLocalRef: Map<string, InlineImage>;
	readonly ordered: InlineImage[];
}

const VALID_IMAGE_MIMES = new Set(["image/png", "image/jpeg", "image/webp"]);

export const DEFAULT_STAGED_ATTACHMENT_TTL_MS = 5 * 60_000;
export const DEFAULT_MAX_STAGED_TURNS = 32;
export const DEFAULT_MAX_IMAGES_PER_TURN = 16;

export interface StagedTurnAttachmentStore {
	stage(requestId: string, items: readonly StagedTurnAttachmentItem[]): number;
	clear(requestId: string): void;
	pruneExpired(): void;
	hydrateMessages(
		messages: readonly ChatMessage[],
		activeRequestId?: string | null,
	): readonly ChatMessage[];
	size(): number;
}

export function createStagedTurnAttachmentStore(
	opts: StagedTurnAttachmentStoreOptions = {},
): StagedTurnAttachmentStore {
	const ttlMs = opts.ttlMs ?? DEFAULT_STAGED_ATTACHMENT_TTL_MS;
	const maxTurns = opts.maxTurns ?? DEFAULT_MAX_STAGED_TURNS;
	const maxImagesPerTurn = opts.maxImagesPerTurn ?? DEFAULT_MAX_IMAGES_PER_TURN;
	const now = opts.now ?? Date.now;

	const buckets = new Map<string, StagedTurnBucket>();

	const pruneExpired = (): void => {
		const cutoff = now() - ttlMs;
		for (const [reqId, bucket] of buckets.entries()) {
			if (bucket.createdAt <= cutoff) {
				buckets.delete(reqId);
			}
		}
	};

	const stage = (
		requestId: string,
		items: readonly StagedTurnAttachmentItem[],
	): number => {
		const normalizedId = typeof requestId === "string" ? requestId.trim() : "";
		if (!normalizedId || !Array.isArray(items) || items.length === 0) {
			return 0;
		}
		pruneExpired();
		const byLocalRef = new Map<string, InlineImage>();
		const ordered: InlineImage[] = [];
		for (const raw of items) {
			if (ordered.length >= maxImagesPerTurn) break;
			if (!raw || typeof raw !== "object") continue;
			const localRef =
				typeof raw.localRef === "string" ? raw.localRef.trim() : "";
			const mimeType =
				typeof raw.mimeType === "string" ? raw.mimeType.trim() : "";
			const data =
				typeof raw.dataBase64 === "string" ? raw.dataBase64.trim() : "";
			if (!localRef || !data || !VALID_IMAGE_MIMES.has(mimeType)) {
				continue;
			}
			const img: InlineImage = {
				mimeType: mimeType as InlineImage["mimeType"],
				data,
			};
			if (!byLocalRef.has(localRef)) {
				byLocalRef.set(localRef, img);
				ordered.push(img);
			}
		}
		if (ordered.length === 0) return 0;

		// Refresh insertion order if re-staged for the same requestId.
		buckets.delete(normalizedId);
		buckets.set(normalizedId, {
			createdAt: now(),
			byLocalRef,
			ordered,
		});

		// FIFO eviction when exceeding maxTurns.
		while (buckets.size > maxTurns) {
			const oldestKey = buckets.keys().next().value;
			if (oldestKey === undefined) break;
			buckets.delete(oldestKey);
		}
		return ordered.length;
	};

	const clear = (requestId: string): void => {
		const normalizedId = typeof requestId === "string" ? requestId.trim() : "";
		if (!normalizedId) return;
		buckets.delete(normalizedId);
	};

	const lookupByLocalRef = (
		localRef: string,
		preferredRequestId?: string | null,
	): InlineImage | undefined => {
		if (preferredRequestId) {
			const preferred = buckets.get(preferredRequestId);
			const hit = preferred?.byLocalRef.get(localRef);
			if (hit) return hit;
		}
		for (const bucket of buckets.values()) {
			const hit = bucket.byLocalRef.get(localRef);
			if (hit) return hit;
		}
		return undefined;
	};

	const hydrateMessages = (
		messages: readonly ChatMessage[],
		activeRequestId?: string | null,
	): readonly ChatMessage[] => {
		pruneExpired();
		if (buckets.size === 0 || messages.length === 0) {
			return messages;
		}

		let changed = false;
		let anyMatchedByRef = false;
		const hydrated: ChatMessage[] = messages.map((msg) => {
			if (
				msg.role !== "user" ||
				!msg.attachments ||
				msg.attachments.length === 0
			) {
				return msg;
			}
			const resolved: InlineImage[] = [];
			for (const att of msg.attachments) {
				if (!att || typeof att.localRef !== "string") continue;
				const img = lookupByLocalRef(att.localRef, activeRequestId);
				if (img) {
					resolved.push(img);
				}
			}
			if (resolved.length === 0) return msg;
			anyMatchedByRef = true;
			changed = true;
			const existing = msg.inlineImages ?? [];
			return {
				...msg,
				inlineImages: [...existing, ...resolved],
			};
		});

		// Fallback by activeRequestId if the last user message had no matching localRef
		// (e.g. if an intermediary stripped `attachments` from the user message).
		if (!anyMatchedByRef && activeRequestId) {
			const bucket = buckets.get(activeRequestId);
			if (bucket && bucket.ordered.length > 0) {
				for (let i = hydrated.length - 1; i >= 0; i--) {
					const candidate = hydrated[i];
					if (candidate.role === "user" && !candidate.synthetic) {
						const existing = candidate.inlineImages ?? [];
						if (existing.length === 0) {
							hydrated[i] = {
								...candidate,
								inlineImages: [...bucket.ordered],
							};
							changed = true;
						}
						break;
					}
				}
			}
		}

		return changed ? hydrated : messages;
	};

	return {
		stage,
		clear,
		pruneExpired,
		hydrateMessages,
		size: () => buckets.size,
	};
}
