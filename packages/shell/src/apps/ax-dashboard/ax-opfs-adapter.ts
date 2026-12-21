import { webAdkOpfsPath } from "../../lib/web-runtime/web-adk-path";
import { type WebFs, getWebFs } from "../../lib/web-runtime/web-fs";
import {
	AX_DOCS_DIR,
	AX_WORK_DIR,
	type AxDocEntry,
	addAxDocNote,
	notifyAxWorkspaceChanged,
	validateAxRelativePath,
	withAxWriteLock,
} from "./ax-store";
import type {
	AxDecisionRecord,
	AxDecisionsStore,
} from "./decisions/decisions";
import { type DocNoteItem, inferKindFromPath } from "./docs/kinds";
import type { DocTreeNode } from "./docs/markdown";
import type {
	LedgerCardItem,
	LedgerResultLink,
	LedgerStatus,
} from "./work/work-ledger-view";

export const AX_WORK_LEDGER_REL_PATH = ".ax/work-ledger.json";
export const LEGACY_AX_WORK_LEDGER_REL_PATH = "ax/work-ledger.json";
export const AX_DECISIONS_REL_PATH = ".ax/decisions.json";
export const LEGACY_AX_DECISIONS_REL_PATH = "ax/decisions.json";
export const AX_DOC_NOTES_REL_PATH = ".ax/doc-notes.json";
export const LEGACY_AX_DOC_NOTES_REL_PATH = "ax/doc-notes.json";

async function readAdapterTextWithLegacyFallback(
	fs: WebFs,
	primaryRelPath: string,
	legacyRelPath: string,
): Promise<string | null> {
	const primary = await fs.readText(webAdkOpfsPath(primaryRelPath));
	if (primary !== null) return primary;
	return fs.readText(webAdkOpfsPath(legacyRelPath));
}

export interface AxWorkLedgerStore {
	version: 1;
	updatedAt: string;
	items: LedgerCardItem[];
}

export interface AxWorkCardUpsertInput {
	id?: string;
	title: string;
	role?: string;
	status?: LedgerStatus;
	due?: string | null;
	note?: string;
	quote?: string;
	resultDocPath?: string | null;
	resultLinks?: LedgerResultLink[];
	workerName?: string | null;
}

export interface AxDocNotesStore {
	version: 1;
	updatedAt: string;
	byDocPath: Record<string, DocNoteItem[]>;
}

function generateId(prefix: string): string {
	if (
		typeof crypto !== "undefined" &&
		typeof crypto.randomUUID === "function"
	) {
		return `${prefix}-${crypto.randomUUID().slice(0, 8)}`;
	}
	return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
}

function buildResultLinksFromDocPath(
	docPath?: string | null,
): LedgerResultLink[] {
	if (!docPath || !docPath.trim()) return [];
	const normalized = validateAxRelativePath(docPath, {
		allowedPrefixes: ["work", "projects", "ax"],
	});
	const name = normalized.split("/").pop() ?? normalized;
	return [
		{
			kind: "doc",
			label: name,
			displayPath: normalized,
			href: null,
			source: "opfs",
			path: normalized,
		},
	];
}

function normalizeLedgerCard(
	raw: Partial<LedgerCardItem>,
	nowMs = Date.now(),
): LedgerCardItem {
	const status: LedgerStatus =
		raw.status === "open" ||
		raw.status === "waiting_human" ||
		raw.status === "escalated_human" ||
		raw.status === "done" ||
		raw.status === "dropped"
			? raw.status
			: "open";
	const due = typeof raw.due === "string" && raw.due.trim() ? raw.due.trim() : null;
	const dueDate = due ? due.slice(0, 10) : null;
	const dueMs = due ? Date.parse(due) : Number.NaN;
	const isTodo =
		status === "open" || status === "waiting_human" || status === "escalated_human";
	const overdue = isTodo && Number.isFinite(dueMs) && dueMs < nowMs;
	return {
		id: typeof raw.id === "string" && raw.id.trim() ? raw.id.trim() : generateId("work"),
		role: typeof raw.role === "string" && raw.role.trim() ? raw.role.trim() : "naia",
		title: typeof raw.title === "string" ? raw.title.trim() : "(제목 없음)",
		status,
		due,
		dueDate,
		overdue,
		isTodo,
		createdAt:
			typeof raw.createdAt === "string" ? raw.createdAt : new Date(nowMs).toISOString(),
		checkedAt: typeof raw.checkedAt === "string" ? raw.checkedAt : null,
		note: typeof raw.note === "string" ? raw.note : "",
		channel: typeof raw.channel === "string" ? raw.channel : "local",
		msgId: typeof raw.msgId === "string" ? raw.msgId : "",
		quote: typeof raw.quote === "string" ? raw.quote : "",
		sourceUrl: typeof raw.sourceUrl === "string" ? raw.sourceUrl : null,
		resultLinks: Array.isArray(raw.resultLinks) ? raw.resultLinks : [],
		workerName: typeof raw.workerName === "string" ? raw.workerName : null,
		hasDrive: Boolean(raw.hasDrive),
	};
}

// ─── Work Ledger (`opfs://naia-adk/ax/work-ledger.json`) ─────────────────────

function parseWorkLedgerStoreText(raw: string | null): AxWorkLedgerStore {
	if (!raw) {
		return { version: 1, updatedAt: new Date().toISOString(), items: [] };
	}
	try {
		const parsed = JSON.parse(raw) as Partial<AxWorkLedgerStore> | LedgerCardItem[];
		const items = Array.isArray(parsed)
			? parsed
			: Array.isArray(parsed.items)
				? parsed.items
				: [];
		return {
			version: 1,
			updatedAt:
				!Array.isArray(parsed) && typeof parsed.updatedAt === "string"
					? parsed.updatedAt
					: new Date().toISOString(),
			items: items.map((item) => normalizeLedgerCard(item)),
		};
	} catch {
		return { version: 1, updatedAt: new Date().toISOString(), items: [] };
	}
}

export async function readWorkLedgerStore(
	fsArg?: WebFs,
): Promise<AxWorkLedgerStore> {
	const fs = fsArg ?? getWebFs();
	const raw = await readAdapterTextWithLegacyFallback(
		fs,
		AX_WORK_LEDGER_REL_PATH,
		LEGACY_AX_WORK_LEDGER_REL_PATH,
	);
	return parseWorkLedgerStoreText(raw);
}

export async function readWorkLedgerStoreWithEtag(
	fsArg?: WebFs,
): Promise<{ store: AxWorkLedgerStore; etag: string | null }> {
	const fs = fsArg ?? getWebFs();
	if (typeof fs.readTextWithEtag === "function") {
		const primary = await fs.readTextWithEtag(
			webAdkOpfsPath(AX_WORK_LEDGER_REL_PATH),
		);
		if (primary.text !== null) {
			return {
				store: parseWorkLedgerStoreText(primary.text),
				etag: primary.etag,
			};
		}
		const legacy = await fs.readText(
			webAdkOpfsPath(LEGACY_AX_WORK_LEDGER_REL_PATH),
		);
		return {
			store: parseWorkLedgerStoreText(legacy),
			etag: "absent",
		};
	}
	return {
		store: await readWorkLedgerStore(fs),
		etag: null,
	};
}

async function writeWorkLedgerStoreUnlocked(
	store: AxWorkLedgerStore,
	fs: WebFs,
	expectedEtag?: string | null,
): Promise<void> {
	const payload = JSON.stringify(store, null, 2);
	if (expectedEtag === "absent") {
		await fs.writeBytes(webAdkOpfsPath(AX_WORK_LEDGER_REL_PATH), payload, {
			ifNoneMatch: "*",
		});
		return;
	}
	if (typeof expectedEtag === "string" && expectedEtag.length > 0) {
		await fs.writeBytes(webAdkOpfsPath(AX_WORK_LEDGER_REL_PATH), payload, {
			expectedEtag,
		});
		return;
	}
	await fs.writeBytes(webAdkOpfsPath(AX_WORK_LEDGER_REL_PATH), payload);
}

export async function listWorkLedgerCards(
	fsArg?: WebFs,
): Promise<LedgerCardItem[]> {
	const store = await readWorkLedgerStore(fsArg);
	return store.items;
}

export async function upsertWorkLedgerCard(
	input: AxWorkCardUpsertInput,
	fsArg?: WebFs,
): Promise<LedgerCardItem> {
	const fs = fsArg ?? getWebFs();
	const title = input.title.trim();
	if (!title) {
		throw new Error("ax_work_invalid: title is required");
	}
	const links =
		input.resultLinks !== undefined
			? input.resultLinks
			: input.resultDocPath !== undefined
				? buildResultLinksFromDocPath(input.resultDocPath)
				: undefined;

	return withAxWriteLock(async () => {
		const { store, etag } = await readWorkLedgerStoreWithEtag(fs);
		const nowIso = new Date().toISOString();
		const existingIndex = input.id
			? store.items.findIndex((i) => i.id === input.id)
			: -1;
		const existing = existingIndex >= 0 ? store.items[existingIndex] : undefined;

		const nextCard = normalizeLedgerCard({
			...existing,
			id: input.id?.trim() || existing?.id || generateId("work"),
			title,
			role: input.role ?? existing?.role ?? "naia",
			status: input.status ?? existing?.status ?? "open",
			due: input.due !== undefined ? input.due : (existing?.due ?? null),
			note: input.note !== undefined ? input.note : (existing?.note ?? ""),
			quote: input.quote !== undefined ? input.quote : (existing?.quote ?? ""),
			workerName:
				input.workerName !== undefined
					? input.workerName
					: (existing?.workerName ?? null),
			resultLinks: links ?? existing?.resultLinks ?? [],
			createdAt: existing?.createdAt ?? nowIso,
			checkedAt:
				(input.status === "done" || input.status === "dropped")
					? nowIso
					: (existing?.checkedAt ?? null),
		});

		const nextItems = [...store.items];
		if (existingIndex >= 0) {
			nextItems[existingIndex] = nextCard;
		} else {
			nextItems.unshift(nextCard);
		}
		const nextStore: AxWorkLedgerStore = {
			version: 1,
			updatedAt: nowIso,
			items: nextItems,
		};
		await writeWorkLedgerStoreUnlocked(nextStore, fs, etag);
		notifyAxWorkspaceChanged({
			scope: "work",
			path: AX_WORK_LEDGER_REL_PATH,
			action: "upsert",
		});
		return nextCard;
	});
}

export async function updateWorkLedgerCardStatus(
	id: string,
	status: LedgerStatus,
	fsArg?: WebFs,
): Promise<LedgerCardItem | null> {
	const fs = fsArg ?? getWebFs();
	return withAxWriteLock(async () => {
		const { store, etag } = await readWorkLedgerStoreWithEtag(fs);
		const idx = store.items.findIndex((item) => item.id === id);
		if (idx < 0) return null;
		const nowIso = new Date().toISOString();
		const updated = normalizeLedgerCard({
			...store.items[idx],
			status,
			checkedAt: status === "done" || status === "dropped" ? nowIso : null,
		});
		const nextItems = [...store.items];
		nextItems[idx] = updated;
		await writeWorkLedgerStoreUnlocked(
			{ version: 1, updatedAt: nowIso, items: nextItems },
			fs,
			etag,
		);
		notifyAxWorkspaceChanged({
			scope: "work",
			path: AX_WORK_LEDGER_REL_PATH,
			action: "upsert",
		});
		return updated;
	});
}

export async function deleteWorkLedgerCard(
	id: string,
	fsArg?: WebFs,
): Promise<boolean> {
	const fs = fsArg ?? getWebFs();
	return withAxWriteLock(async () => {
		const { store, etag } = await readWorkLedgerStoreWithEtag(fs);
		const nextItems = store.items.filter((item) => item.id !== id);
		if (nextItems.length === store.items.length) return false;
		await writeWorkLedgerStoreUnlocked(
			{
				version: 1,
				updatedAt: new Date().toISOString(),
				items: nextItems,
			},
			fs,
			etag,
		);
		notifyAxWorkspaceChanged({
			scope: "work",
			path: AX_WORK_LEDGER_REL_PATH,
			action: "delete",
		});
		return true;
	});
}

// ─── Decisions (`opfs://naia-adk/ax/decisions.json`) ─────────────────────────

function normalizeDecisionRecord(
	raw: Partial<AxDecisionRecord>,
): AxDecisionRecord {
	return {
		id: typeof raw.id === "string" && raw.id.trim() ? raw.id.trim() : generateId("dec"),
		code: typeof raw.code === "string" ? raw.code.trim() : "",
		toolName: typeof raw.toolName === "string" ? raw.toolName.trim() : "",
		target: typeof raw.target === "string" ? raw.target.trim() : "",
		payloadHash: typeof raw.payloadHash === "string" ? raw.payloadHash.trim() : "",
		verdict: typeof raw.verdict === "string" && raw.verdict.trim() ? raw.verdict.trim() : "pending",
		decidedAt:
			typeof raw.decidedAt === "string" && raw.decidedAt.trim()
				? raw.decidedAt.trim()
				: new Date().toISOString(),
		note: typeof raw.note === "string" ? raw.note : undefined,
		docPath: typeof raw.docPath === "string" ? raw.docPath : undefined,
	};
}

export async function listDecisionRecords(
	fsArg?: WebFs,
): Promise<AxDecisionRecord[]> {
	const fs = fsArg ?? getWebFs();
	const raw = await readAdapterTextWithLegacyFallback(
		fs,
		AX_DECISIONS_REL_PATH,
		LEGACY_AX_DECISIONS_REL_PATH,
	);
	if (!raw) return [];
	try {
		const parsed = JSON.parse(raw) as Partial<AxDecisionsStore> | AxDecisionRecord[];
		const items = Array.isArray(parsed)
			? parsed
			: Array.isArray(parsed.items)
				? parsed.items
				: [];
		return items
			.map((item) => normalizeDecisionRecord(item))
			.sort((a, b) => b.decidedAt.localeCompare(a.decidedAt));
	} catch {
		return [];
	}
}

export async function appendDecisionRecord(
	input: Omit<AxDecisionRecord, "id" | "decidedAt"> & {
		id?: string;
		decidedAt?: string;
	},
	fsArg?: WebFs,
): Promise<AxDecisionRecord> {
	const fs = fsArg ?? getWebFs();
	if (input.docPath) {
		validateAxRelativePath(input.docPath);
	}
	return withAxWriteLock(async () => {
		const existing = await listDecisionRecords(fs);
		const record = normalizeDecisionRecord(input);
		const deduped = existing.filter((item) => item.id !== record.id);
		const nextItems = [record, ...deduped];
		const store: AxDecisionsStore = {
			version: 1,
			updatedAt: new Date().toISOString(),
			items: nextItems,
		};
		await fs.writeBytes(
			webAdkOpfsPath(AX_DECISIONS_REL_PATH),
			JSON.stringify(store, null, 2),
		);
		notifyAxWorkspaceChanged({
			scope: "decisions",
			path: AX_DECISIONS_REL_PATH,
			action: "write",
		});
		return record;
	});
}

// ─── Document Notes (`opfs://naia-adk/ax/doc-notes.json`) ────────────────────

export async function listDocNotes(
	docPath: string,
	fsArg?: WebFs,
): Promise<DocNoteItem[]> {
	const fs = fsArg ?? getWebFs();
	const raw = await readAdapterTextWithLegacyFallback(
		fs,
		AX_DOC_NOTES_REL_PATH,
		LEGACY_AX_DOC_NOTES_REL_PATH,
	);
	if (!raw) return [];
	try {
		const parsed = JSON.parse(raw) as Partial<AxDocNotesStore>;
		const list = parsed.byDocPath?.[docPath];
		return Array.isArray(list) ? list : [];
	} catch {
		return [];
	}
}

export async function addDocNote(
	docPath: string,
	input: {
		quote?: string;
		text: string;
		author?: "user" | "ai" | string;
		reply?: string | null;
	},
	fsArg?: WebFs,
): Promise<DocNoteItem> {
	return addAxDocNote(docPath, input, fsArg);
}

export async function toggleDocNoteDone(
	docPath: string,
	noteId: string,
	fsArg?: WebFs,
): Promise<void> {
	const fs = fsArg ?? getWebFs();
	const normalizedPath = validateAxRelativePath(docPath);
	await withAxWriteLock(async () => {
		const raw = await readAdapterTextWithLegacyFallback(
			fs,
			AX_DOC_NOTES_REL_PATH,
			LEGACY_AX_DOC_NOTES_REL_PATH,
		);
		if (!raw) return;
		try {
			const parsed = JSON.parse(raw) as Partial<AxDocNotesStore>;
			const byDocPath = { ...(parsed.byDocPath ?? {}) };
			const list = byDocPath[normalizedPath];
			if (!Array.isArray(list)) return;
			const nowIso = new Date().toISOString();
			byDocPath[normalizedPath] = list.map((n) =>
				n.id === noteId
					? {
							...n,
							status: n.status === "resolved" ? "open" : "resolved",
							updatedAt: nowIso,
							resolvedAt: n.status === "resolved" ? null : nowIso,
						}
					: n,
			);
			await fs.writeBytes(
				webAdkOpfsPath(AX_DOC_NOTES_REL_PATH),
				JSON.stringify(
					{
						version: 1,
						updatedAt: new Date().toISOString(),
						byDocPath,
					} satisfies AxDocNotesStore,
					null,
					2,
				),
			);
			notifyAxWorkspaceChanged({
				scope: "notes",
				path: AX_DOC_NOTES_REL_PATH,
				action: "upsert",
			});
		} catch {
			// ignore malformed store
		}
	});
}

// ─── Docs Tree Builder (`opfs://naia-adk/work/docs/`) ────────────────────────

export function buildDocTreeFromEntries(entries: readonly AxDocEntry[]): DocTreeNode[] {
	const root: DocTreeNode[] = [];
	const dirMap = new Map<string, DocTreeNode>();

	const ensureDir = (dirPath: string): DocTreeNode => {
		const existing = dirMap.get(dirPath);
		if (existing) return existing;
		const parts = dirPath.split("/");
		const name = parts[parts.length - 1] ?? dirPath;
		const node: DocTreeNode = {
			name,
			path: dirPath,
			type: "directory",
			children: [],
		};
		dirMap.set(dirPath, node);
		if (parts.length > 1) {
			const parent = ensureDir(parts.slice(0, -1).join("/"));
			parent.children?.push(node);
		} else {
			root.push(node);
		}
		return node;
	};

	for (const entry of entries) {
		const fileNode: DocTreeNode = {
			name: entry.name,
			path: entry.path,
			type: "file",
			kind: inferKindFromPath(entry.path),
			size: entry.size,
		};
		if (entry.path.startsWith(`${AX_DOCS_DIR}/`)) {
			const rel = entry.path.slice(AX_DOCS_DIR.length + 1);
			const parts = rel.split("/").filter(Boolean);
			if (parts.length > 1) {
				const parentRel = parts.slice(0, -1).join("/");
				const parent = ensureDir(`${AX_DOCS_DIR}/${parentRel}`);
				parent.children?.push(fileNode);
			} else {
				root.push(fileNode);
			}
		} else if (entry.path.startsWith(`${AX_WORK_DIR}/`)) {
			const parts = entry.path.split("/").filter(Boolean);
			if (parts.length > 1) {
				const parentPath = parts.slice(0, -1).join("/");
				const parent = ensureDir(parentPath);
				parent.children?.push(fileNode);
			} else {
				root.push(fileNode);
			}
		} else {
			const parts = entry.path.split("/").filter(Boolean);
			if (parts.length > 1) {
				const parentPath = parts.slice(0, -1).join("/");
				const parent = ensureDir(parentPath);
				parent.children?.push(fileNode);
			} else {
				root.push(fileNode);
			}
		}
	}

	return root;
}
