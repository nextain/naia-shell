import { makeCompositeToolExecutor } from "@naia-agent/adapters/composite-tool-executor.js";
import {
	type KnowledgeAskResult,
	type KnowledgeBackend,
	type KnowledgeGraphData,
	type KnowledgeGraphEdge,
	type KnowledgeGraphNode,
	type KnowledgeScopeInfo,
	type KnowledgeSearchHit,
	type KnowledgeStoreResult,
	makeKnowledgeSkillsExecutor,
} from "@naia-agent/adapters/knowledge-skill.js";
import type { ToolCall, ToolSpec } from "@naia-agent/domain/chat.js";
import type { ToolExecutorPort } from "@naia-agent/ports/uc1.js";
import type { EncryptedAccountOpfsStore } from "../src/lib/web-runtime/opfs-encrypted-store";
import { WEB_ADK_OPFS_DIR } from "../src/lib/web-runtime/web-adk-path";

export const WEB_MEMORY_FILE = ".naia/web-memory.json";
export const WEB_KNOWLEDGE_STORE_FILE = ".naia/web-knowledge-store.json";
export const DEFAULT_MEMORY_NAMESPACE = "personal";

export const WEB_MEMORY_TOOL_NAMES = [
	"skill_memory_recall",
	"skill_memory_save",
] as const;

export const WEB_KNOWLEDGE_TOOL_NAMES = [
	"skill_knowledge_search",
	"skill_knowledge_ask",
	"skill_knowledge_scope",
	"skill_knowledge_graph",
	"skill_knowledge_store",
] as const;

export const WEB_MEMORY_KNOWLEDGE_TOOL_NAMES = [
	...WEB_MEMORY_TOOL_NAMES,
	...WEB_KNOWLEDGE_TOOL_NAMES,
] as const;

const OWNED_TOOL_NAMES: ReadonlySet<string> = new Set(
	WEB_MEMORY_KNOWLEDGE_TOOL_NAMES,
);

export interface OpfsWritableLike {
	write(data: string | Blob): Promise<void>;
	close(): Promise<void>;
}

export interface OpfsWebFileHandleLike {
	readonly kind?: "file";
	readonly name?: string;
	getFile(): Promise<{ readonly size?: number; text(): Promise<string> }>;
	createWritable?: () => Promise<OpfsWritableLike>;
}

export interface OpfsWebEntryLike {
	readonly kind: "file" | "directory";
	readonly name: string;
}

export interface OpfsWebDirectoryHandleLike {
	readonly kind?: "directory";
	readonly name?: string;
	getDirectoryHandle(
		name: string,
		opts?: { create?: boolean },
	): Promise<OpfsWebDirectoryHandleLike>;
	getFileHandle(
		name: string,
		opts?: { create?: boolean },
	): Promise<OpfsWebFileHandleLike>;
	values?: () =>
		| AsyncIterable<OpfsWebEntryLike>
		| Iterable<OpfsWebEntryLike>;
	keys?: () => AsyncIterable<string> | Iterable<string>;
	entries?: () =>
		| AsyncIterable<[string, unknown]>
		| Iterable<[string, unknown]>;
}

export interface WebMemoryRecord {
	readonly id: string;
	readonly namespace: string;
	readonly text: string;
	readonly tags: readonly string[];
	readonly updatedAt: number;
}

export interface WebKnowledgeEntry {
	readonly id: string;
	readonly title: string;
	readonly content: string;
	readonly sourcePath: string;
	readonly sourceUri: string;
	readonly updatedAt: number;
}

interface UnifiedKnowledgeDoc {
	readonly id: string;
	readonly title: string;
	readonly content: string;
	readonly sourcePath: string;
	readonly sourceUri: string;
	readonly updatedAt: number;
}

const MEMORY_TOOL_SPECS: readonly ToolSpec[] = [
	{
		name: "skill_memory_recall",
		description:
			"OPFS 장기기억에서 관련 기억을 검색합니다(읽기 전용, 기본 네임스페이스 personal). 인자: {query, namespace?, limit?}",
		parameters: {
			type: "object",
			properties: {
				query: { type: "string", description: "검색할 질의어 (한·영 지원)" },
				namespace: {
					type: "string",
					description: '기억 네임스페이스 (생략 시 "personal")',
				},
				limit: {
					type: "number",
					description: "반환할 최대 기억 개수 (기본 5)",
				},
			},
			required: ["query"],
		},
	},
	{
		name: "skill_memory_save",
		description:
			"OPFS 장기기억에 사용자 선호·사실을 저장합니다(기본 네임스페이스 personal). 인자: {text, namespace?, tags?}",
		parameters: {
			type: "object",
			properties: {
				text: { type: "string", description: "저장할 기억 내용" },
				namespace: {
					type: "string",
					description: '기억 네임스페이스 (생략 시 "personal")',
				},
				tags: {
					type: "array",
					items: { type: "string" },
					description: "선택 태그 목록",
				},
			},
			required: ["text"],
		},
	},
];

function isPlainObject(v: unknown): v is Record<string, unknown> {
	return v !== null && typeof v === "object" && !Array.isArray(v);
}

function normalizeText(s: string): string {
	return s.toLowerCase().trim();
}

function tokenize(s: string): string[] {
	const matches = normalizeText(s).match(/[\p{L}\p{N}]+/gu);
	if (!matches) return [];
	const seen = new Set<string>();
	const out: string[] = [];
	for (const tok of matches) {
		if (!seen.has(tok)) {
			seen.add(tok);
			out.push(tok);
		}
	}
	return out;
}

/**
 * Korean & English token + substring relevance score.
 * Returns 0 when nothing matches.
 */
function scoreMatch(query: string, haystack: string): number {
	const normQuery = normalizeText(query);
	const normHay = normalizeText(haystack);
	if (!normQuery || !normHay) return 0;

	let score = 0;
	if (normHay.includes(normQuery)) {
		score += 10;
	}

	const qTokens = tokenize(normQuery);
	if (qTokens.length === 0) return score;

	const hTokens = tokenize(normHay);
	const hTokenSet = new Set(hTokens);

	let matched = 0;
	for (const qTok of qTokens) {
		if (hTokenSet.has(qTok)) {
			score += 4;
			matched += 1;
		} else if (normHay.includes(qTok)) {
			// Supports Korean agglutinative substrings (e.g. "아메리카노" in "아메리카노를")
			score += 2.5;
			matched += 1;
		} else if (
			qTok.length >= 2 &&
			hTokens.some((hTok) => hTok.length >= 2 && qTok.includes(hTok))
		) {
			score += 1.5;
			matched += 1;
		}
	}

	if (matched === 0 && score === 0) return 0;
	return Math.round((score + matched / qTokens.length) * 100) / 100;
}

function extractSnippet(content: string, query: string, maxLen = 300): string {
	const lines = content
		.split(/\r?\n|(?<=[.!?。])\s+/)
		.map((l) => l.trim())
		.filter((l) => l.length > 0 && !/^#{1,6}\s/.test(l));

	if (lines.length === 0) {
		return content.trim().slice(0, maxLen);
	}

	let best = lines[0];
	let bestScore = -1;
	for (const line of lines) {
		const s = scoreMatch(query, line);
		if (s > bestScore) {
			bestScore = s;
			best = line;
		}
	}
	return best.slice(0, maxLen);
}

async function resolveEncryptedStore(
	getEncryptedStore?: () => Promise<EncryptedAccountOpfsStore | null>,
): Promise<
	{ ok: true; store: EncryptedAccountOpfsStore | null } | { ok: false }
> {
	if (!getEncryptedStore) {
		return { ok: true, store: null };
	}
	try {
		const store = await getEncryptedStore();
		return { ok: true, store: store ?? null };
	} catch {
		return { ok: false };
	}
}

async function readOpfsText(
	getRoot: () => Promise<OpfsWebDirectoryHandleLike>,
	relPath: string,
	encryptedStore?: EncryptedAccountOpfsStore | null,
): Promise<string | null> {
	try {
		if (encryptedStore) {
			return await encryptedStore.readText(relPath);
		}
		const parts = relPath.split("/").filter(Boolean);
		if (parts.length === 0) return null;
		let dir = await getRoot();
		for (let i = 0; i < parts.length - 1; i++) {
			dir = await dir.getDirectoryHandle(parts[i], { create: false });
		}
		const handle = await dir.getFileHandle(parts[parts.length - 1], {
			create: false,
		});
		const file = await handle.getFile();
		return await file.text();
	} catch {
		return null;
	}
}

async function writeOpfsJson(
	getRoot: () => Promise<OpfsWebDirectoryHandleLike>,
	relPath: string,
	payload: unknown,
	encryptedStore?: EncryptedAccountOpfsStore | null,
): Promise<void> {
	if (encryptedStore) {
		await encryptedStore.writeText(relPath, JSON.stringify(payload, null, 2));
		return;
	}
	const parts = relPath.split("/").filter(Boolean);
	if (parts.length === 0) return;
	let dir = await getRoot();
	for (let i = 0; i < parts.length - 1; i++) {
		dir = await dir.getDirectoryHandle(parts[i], { create: true });
	}
	const handle = await dir.getFileHandle(parts[parts.length - 1], {
		create: true,
	});
	if (!handle.createWritable) return;
	const writable = await handle.createWritable();
	await writable.write(JSON.stringify(payload, null, 2));
	await writable.close();
}

async function listDirMarkdownFiles(
	dir: OpfsWebDirectoryHandleLike,
): Promise<string[]> {
	const names: string[] = [];
	try {
		if (typeof dir.values === "function") {
			for await (const entry of dir.values()) {
				if (entry.kind === "file" && entry.name.endsWith(".md")) {
					names.push(entry.name);
				}
			}
		} else if (typeof dir.keys === "function") {
			for await (const name of dir.keys()) {
				if (name.endsWith(".md")) {
					names.push(name);
				}
			}
		} else if (typeof dir.entries === "function") {
			for await (const [name] of dir.entries()) {
				if (name.endsWith(".md")) {
					names.push(name);
				}
			}
		}
	} catch {
		// best-effort directory listing
	}
	return names.sort();
}

async function readOpfsKnowledgeMarkdownDocs(
	getRoot: () => Promise<OpfsWebDirectoryHandleLike>,
): Promise<UnifiedKnowledgeDoc[]> {
	const docs: UnifiedKnowledgeDoc[] = [];
	const seenUris = new Set<string>();
	const candidates: readonly { segments: readonly string[]; sourcePath: string }[] =
		[
			{
				segments: [WEB_ADK_OPFS_DIR, "knowledge"],
				sourcePath: `opfs://${WEB_ADK_OPFS_DIR}/knowledge`,
			},
			{
				segments: ["knowledge"],
				sourcePath: "opfs://knowledge",
			},
		];

	let root: OpfsWebDirectoryHandleLike;
	try {
		root = await getRoot();
	} catch {
		return docs;
	}

	for (const candidate of candidates) {
		try {
			let dir = root;
			for (const seg of candidate.segments) {
				dir = await dir.getDirectoryHandle(seg, { create: false });
			}
			const mdFiles = await listDirMarkdownFiles(dir);
			for (const fileName of mdFiles) {
				const sourceUri = `${candidate.sourcePath}/${fileName}`;
				if (seenUris.has(sourceUri)) continue;
				try {
					const fh = await dir.getFileHandle(fileName, { create: false });
					const text = await (await fh.getFile()).text();
					const trimmed = text.trim();
					if (!trimmed) continue;
					const heading = trimmed.match(/^#\s+(.+)/m)?.[1]?.trim();
					const title = heading || fileName.replace(/\.md$/i, "");
					seenUris.add(sourceUri);
					docs.push({
						id: `opfs:${sourceUri}`,
						title,
						content: trimmed,
						sourcePath: candidate.sourcePath,
						sourceUri,
						updatedAt: 0,
					});
				} catch {
					// ignore unreadable file
				}
			}
		} catch {
			// directory absent
		}
	}
	return docs;
}

function parseMemoryRecords(raw: string | null): WebMemoryRecord[] {
	if (!raw) return [];
	try {
		const parsed: unknown = JSON.parse(raw);
		const arr = Array.isArray(parsed)
			? parsed
			: isPlainObject(parsed) && Array.isArray(parsed.records)
				? parsed.records
				: null;
		if (!arr) return [];
		const out: WebMemoryRecord[] = [];
		for (const item of arr) {
			if (!isPlainObject(item)) continue;
			if (typeof item.text !== "string" || !item.text.trim()) continue;
			const id =
				typeof item.id === "string" && item.id.trim()
					? item.id
					: `mem-${out.length + 1}`;
			const namespace =
				typeof item.namespace === "string" && item.namespace.trim()
					? item.namespace.trim()
					: DEFAULT_MEMORY_NAMESPACE;
			const tags = Array.isArray(item.tags)
				? item.tags
						.filter((t): t is string => typeof t === "string" && t.trim() !== "")
						.map((t) => t.trim())
				: [];
			const updatedAt =
				typeof item.updatedAt === "number" && Number.isFinite(item.updatedAt)
					? item.updatedAt
					: 0;
			out.push({
				id,
				namespace,
				text: item.text.trim(),
				tags,
				updatedAt,
			});
		}
		return out;
	} catch {
		return [];
	}
}

function parseKnowledgeEntries(raw: string | null): WebKnowledgeEntry[] {
	if (!raw) return [];
	try {
		const parsed: unknown = JSON.parse(raw);
		const arr = Array.isArray(parsed)
			? parsed
			: isPlainObject(parsed) && Array.isArray(parsed.entries)
				? parsed.entries
				: null;
		if (!arr) return [];
		const out: WebKnowledgeEntry[] = [];
		for (const item of arr) {
			if (!isPlainObject(item)) continue;
			if (typeof item.content !== "string" || !item.content.trim()) continue;
			const id =
				typeof item.id === "string" && item.id.trim()
					? item.id
					: `kb-${out.length + 1}`;
			const content = item.content.trim();
			const title =
				typeof item.title === "string" && item.title.trim()
					? item.title.trim()
					: content.slice(0, 40);
			const sourcePath =
				typeof item.sourcePath === "string" && item.sourcePath.trim()
					? item.sourcePath.trim()
					: WEB_KNOWLEDGE_STORE_FILE;
			const sourceUri =
				typeof item.sourceUri === "string" && item.sourceUri.trim()
					? item.sourceUri.trim()
					: `opfs://${WEB_KNOWLEDGE_STORE_FILE}#${id}`;
			const updatedAt =
				typeof item.updatedAt === "number" && Number.isFinite(item.updatedAt)
					? item.updatedAt
					: 0;
			out.push({ id, title, content, sourcePath, sourceUri, updatedAt });
		}
		return out;
	} catch {
		return [];
	}
}

function makeWebMemoryExecutor(opts: {
	getRoot: () => Promise<OpfsWebDirectoryHandleLike>;
	getEncryptedStore?: () => Promise<EncryptedAccountOpfsStore | null>;
	now: () => number;
}): ToolExecutorPort {
	let records: WebMemoryRecord[] = [];
	let loaded = false;
	let loadedStore: EncryptedAccountOpfsStore | null = null;
	let seq = 0;
	let writeChain: Promise<void> = Promise.resolve();

	async function ensureLoaded(): Promise<
		EncryptedAccountOpfsStore | null | undefined
	> {
		const resolved = await resolveEncryptedStore(opts.getEncryptedStore);
		if (!resolved.ok) {
			records = [];
			loaded = false;
			loadedStore = null;
			return undefined;
		}
		if (loaded && loadedStore === resolved.store) {
			return resolved.store;
		}
		const raw = await readOpfsText(
			opts.getRoot,
			WEB_MEMORY_FILE,
			resolved.store,
		);
		records = parseMemoryRecords(raw);
		loaded = true;
		loadedStore = resolved.store;
		return resolved.store;
	}

	function persistRecords(
		snapshot: readonly WebMemoryRecord[],
		encryptedStore: EncryptedAccountOpfsStore | null | undefined,
	): Promise<void> {
		if (encryptedStore === undefined) {
			return writeChain;
		}
		writeChain = writeChain
			.then(() =>
				writeOpfsJson(
					opts.getRoot,
					WEB_MEMORY_FILE,
					{
						version: 1,
						records: snapshot,
					},
					encryptedStore,
				),
			)
			.catch(() => {
				// Best-effort OPFS persistence
			});
		return writeChain;
	}

	return {
		specs: () => MEMORY_TOOL_SPECS,
		async execute(
			call: ToolCall,
		): Promise<{ output: string; isError?: boolean }> {
			try {
				if (call.name === "skill_memory_save") {
					if (!isPlainObject(call.args)) {
						return { output: "args must be object", isError: true };
					}
					const rawText =
						typeof call.args.text === "string"
							? call.args.text
							: typeof call.args.fact === "string"
								? call.args.fact
								: "";
					const text = rawText.trim();
					if (!text) {
						return {
							output: "text must be a non-empty string",
							isError: true,
						};
					}
					const namespace =
						typeof call.args.namespace === "string" &&
						call.args.namespace.trim()
							? call.args.namespace.trim()
							: DEFAULT_MEMORY_NAMESPACE;
					const tags = Array.isArray(call.args.tags)
						? call.args.tags
								.filter(
									(t): t is string => typeof t === "string" && t.trim() !== "",
								)
								.map((t) => t.trim())
						: [];

					const activeStore = await ensureLoaded();
					const updatedAt = opts.now();
					seq += 1;
					const record: WebMemoryRecord = {
						id: `mem-${updatedAt}-${seq}`,
						namespace,
						text,
						tags,
						updatedAt,
					};
					records = [...records, record];
					await persistRecords(records, activeStore);

					return {
						output: JSON.stringify({
							ok: true,
							id: record.id,
							namespace: record.namespace,
							text: record.text,
							tags: record.tags,
							updatedAt: record.updatedAt,
						}),
					};
				}

				if (call.name === "skill_memory_recall") {
					if (!isPlainObject(call.args)) {
						return { output: "args must be object", isError: true };
					}
					const rawQuery = call.args.query;
					if (typeof rawQuery !== "string" || !rawQuery.trim()) {
						return {
							output: "query must be a non-empty string",
							isError: true,
						};
					}
					const query = rawQuery.trim();
					const namespace =
						typeof call.args.namespace === "string" &&
						call.args.namespace.trim()
							? call.args.namespace.trim()
							: DEFAULT_MEMORY_NAMESPACE;

					const rawLimit = call.args.limit ?? call.args.k;
					let limit = 5;
					if (rawLimit !== undefined) {
						if (
							typeof rawLimit !== "number" ||
							!Number.isInteger(rawLimit) ||
							rawLimit <= 0
						) {
							return {
								output: "limit must be a positive integer",
								isError: true,
							};
						}
						limit = Math.min(rawLimit, 50);
					}

					await ensureLoaded();
					const scoped = records.filter((r) => r.namespace === namespace);
					const scored = scoped
						.map((r) => ({
							record: r,
							score: scoreMatch(query, `${r.text} ${r.tags.join(" ")}`),
						}))
						.filter((item) => item.score > 0)
						.sort((a, b) => {
							if (b.score !== a.score) return b.score - a.score;
							return b.record.updatedAt - a.record.updatedAt;
						})
						.slice(0, limit)
						.map((item) => ({
							id: item.record.id,
							namespace: item.record.namespace,
							text: item.record.text,
							tags: item.record.tags,
							updatedAt: item.record.updatedAt,
							score: item.score,
						}));

					const empty = scored.length === 0;
					return {
						output: JSON.stringify({
							namespace,
							hits: scored,
							empty,
							...(empty ? { message: "No memories matched." } : {}),
						}),
					};
				}

				return { output: `unknown tool: ${call.name}`, isError: true };
			} catch (err) {
				const msg = err instanceof Error ? err.message : String(err);
				return { output: msg, isError: true };
			}
		},
	};
}

function makeWebKnowledgeBackend(opts: {
	getRoot: () => Promise<OpfsWebDirectoryHandleLike>;
	getEncryptedStore?: () => Promise<EncryptedAccountOpfsStore | null>;
	now: () => number;
}): KnowledgeBackend {
	let storedEntries: WebKnowledgeEntry[] = [];
	let loaded = false;
	let loadedStore: EncryptedAccountOpfsStore | null = null;
	let seq = 0;
	let writeChain: Promise<void> = Promise.resolve();

	async function ensureLoaded(): Promise<
		EncryptedAccountOpfsStore | null | undefined
	> {
		const resolved = await resolveEncryptedStore(opts.getEncryptedStore);
		if (!resolved.ok) {
			storedEntries = [];
			loaded = false;
			loadedStore = null;
			return undefined;
		}
		if (loaded && loadedStore === resolved.store) {
			return resolved.store;
		}
		const raw = await readOpfsText(
			opts.getRoot,
			WEB_KNOWLEDGE_STORE_FILE,
			resolved.store,
		);
		storedEntries = parseKnowledgeEntries(raw);
		loaded = true;
		loadedStore = resolved.store;
		return resolved.store;
	}

	function persistEntries(
		snapshot: readonly WebKnowledgeEntry[],
		encryptedStore: EncryptedAccountOpfsStore | null | undefined,
	): Promise<void> {
		if (encryptedStore === undefined) {
			return writeChain;
		}
		writeChain = writeChain
			.then(() =>
				writeOpfsJson(
					opts.getRoot,
					WEB_KNOWLEDGE_STORE_FILE,
					{
						version: 1,
						entries: snapshot,
					},
					encryptedStore,
				),
			)
			.catch(() => {
				// Best-effort OPFS persistence
			});
		return writeChain;
	}

	async function collectUnifiedDocs(): Promise<UnifiedKnowledgeDoc[]> {
		await ensureLoaded();
		const opfsDocs = await readOpfsKnowledgeMarkdownDocs(opts.getRoot);
		return [...opfsDocs, ...storedEntries];
	}

	async function search(
		query: string,
		k = 5,
	): Promise<KnowledgeSearchHit[]> {
		const docs = await collectUnifiedDocs();
		const scored = docs
			.map((doc) => ({
				doc,
				score: scoreMatch(query, `${doc.title}\n${doc.content}`),
			}))
			.filter((item) => item.score > 0)
			.sort((a, b) => {
				if (b.score !== a.score) return b.score - a.score;
				return b.doc.updatedAt - a.doc.updatedAt;
			})
			.slice(0, k);

		return scored.map(({ doc, score }) => ({
			title: doc.title,
			snippet: extractSnippet(doc.content, query),
			score,
			sourceUris: [doc.sourceUri],
		}));
	}

	async function ask(query: string): Promise<KnowledgeAskResult> {
		const hits = await search(query, 5);
		if (hits.length === 0) {
			return {
				abstained: true,
				answer: "관련 지식 근거를 찾지 못했습니다.",
				sources: [],
			};
		}
		return {
			abstained: false,
			answer: hits[0].snippet,
			sources: hits.slice(0, 3).map((h) => ({
				title: h.title,
				sourceUris: h.sourceUris,
			})),
		};
	}

	async function scope(): Promise<KnowledgeScopeInfo> {
		const docs = await collectUnifiedDocs();
		const counts = new Map<string, number>();
		for (const doc of docs) {
			counts.set(doc.sourcePath, (counts.get(doc.sourcePath) ?? 0) + 1);
		}
		const sources = [...counts.entries()].map(([path, cardCount]) => ({
			path,
			cardCount,
		}));
		return {
			scope: "web-opfs",
			sources,
			totalCards: docs.length,
			otherCards: 0,
		};
	}

	async function graph(): Promise<KnowledgeGraphData> {
		const docs = await collectUnifiedDocs();
		if (docs.length === 0) {
			return { nodes: [], edges: [], communityCount: 0 };
		}
		const sourceCommunities = new Map<string, number>();
		const docTokens = new Map<string, Set<string>>();

		for (const doc of docs) {
			if (!sourceCommunities.has(doc.sourcePath)) {
				sourceCommunities.set(doc.sourcePath, sourceCommunities.size);
			}
			docTokens.set(
				doc.id,
				new Set(
					tokenize(`${doc.title} ${doc.content}`).filter((t) => t.length >= 2),
				),
			);
		}

		const edges: KnowledgeGraphEdge[] = [];
		const degMap = new Map<string, number>();
		for (let i = 0; i < docs.length; i++) {
			for (let j = i + 1; j < docs.length; j++) {
				const a = docs[i];
				const b = docs[j];
				const toksA = docTokens.get(a.id);
				const toksB = docTokens.get(b.id);
				let shared = 0;
				if (toksA && toksB) {
					for (const t of toksA) {
						if (toksB.has(t)) shared += 1;
					}
				}
				if (shared > 0 || a.sourcePath === b.sourcePath) {
					edges.push({
						from: a.id,
						to: b.id,
						type: a.sourcePath === b.sourcePath ? "same_source" : "related",
						weight: Math.max(1, shared),
					});
					degMap.set(a.id, (degMap.get(a.id) ?? 0) + 1);
					degMap.set(b.id, (degMap.get(b.id) ?? 0) + 1);
				}
			}
		}

		const nodes: KnowledgeGraphNode[] = docs.map((doc) => ({
			id: doc.id,
			label: doc.title,
			type: "document",
			deg: degMap.get(doc.id) ?? 0,
			community: sourceCommunities.get(doc.sourcePath) ?? 0,
		}));

		return {
			nodes,
			edges,
			communityCount: sourceCommunities.size,
		};
	}

	async function store(input: {
		content: string;
		title?: string;
		sourcePath?: string;
	}): Promise<KnowledgeStoreResult> {
		const content = input.content.trim();
		if (!content) {
			return { ok: false, error: "content must be non-empty string" };
		}
		const activeStore = await ensureLoaded();
		const updatedAt = opts.now();
		seq += 1;
		const id = `kb-${updatedAt}-${seq}`;
		const heading = content.match(/^#\s+(.+)/m)?.[1]?.trim();
		const title =
			input.title?.trim() || heading || content.slice(0, 40) || id;
		const sourcePath = input.sourcePath?.trim() || WEB_KNOWLEDGE_STORE_FILE;
		const entry: WebKnowledgeEntry = {
			id,
			title,
			content,
			sourcePath,
			sourceUri: `opfs://${WEB_KNOWLEDGE_STORE_FILE}#${id}`,
			updatedAt,
		};
		storedEntries = [...storedEntries, entry];
		await persistEntries(storedEntries, activeStore);

		const allDocs = await collectUnifiedDocs();
		const sourceSet = new Set(allDocs.map((d) => d.sourcePath));
		return {
			ok: true,
			file: WEB_KNOWLEDGE_STORE_FILE,
			cardCount: allDocs.length,
			sourceCount: sourceSet.size,
		};
	}

	return { search, ask, scope, graph, store };
}

/**
 * Wrap `base` with the 7 OPFS-backed web memory & knowledge skills:
 * - skill_memory_recall, skill_memory_save
 * - skill_knowledge_search, skill_knowledge_ask, skill_knowledge_scope,
 *   skill_knowledge_graph, skill_knowledge_store
 * For general web mode (`!isKioskDemo()`). Kiosk stays read-only.
 */
export function withWebMemoryKnowledgeTools(
	base: ToolExecutorPort,
	opts: {
		getRoot: () => Promise<OpfsWebDirectoryHandleLike>;
		getEncryptedStore?: () => Promise<EncryptedAccountOpfsStore | null>;
		now?: () => number;
	},
): ToolExecutorPort {
	const now = opts.now ?? (() => Date.now());
	const memoryExecutor = makeWebMemoryExecutor({
		getRoot: opts.getRoot,
		getEncryptedStore: opts.getEncryptedStore,
		now,
	});
	const knowledgeExecutor = makeKnowledgeSkillsExecutor({
		backend: makeWebKnowledgeBackend({
			getRoot: opts.getRoot,
			getEncryptedStore: opts.getEncryptedStore,
			now,
		}),
	});
	const composite = makeCompositeToolExecutor([
		base,
		memoryExecutor,
		knowledgeExecutor,
	]);

	return {
		specs: () => composite.specs(),
		execute: (call, execOpts) =>
			OWNED_TOOL_NAMES.has(call.name)
				? composite.execute(call, execOpts)
				: base.execute(call, execOpts),
	};
}
