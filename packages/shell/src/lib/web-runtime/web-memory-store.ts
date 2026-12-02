import { type WebFs, getWebFs } from "./web-fs";

const MEMORY_FACTS_PATH = "naia-adk/naia-settings/memory-facts.json";
const MAX_MEMORY_FACTS = 500;
const MAX_FACT_BYTES = 8 * 1024;
const MAX_MEMORY_TAGS = 20;
const MAX_MEMORY_TAG_LENGTH = 64;
const MAX_SOURCE_PATH_LENGTH = 512;
export const DEFAULT_MEMORY_NAMESPACE = "personal";
export const DEFAULT_MEMORY_CONTEXT_MAX_CHARS = 1200;

const MEMORY_NAMESPACE_RE = /^(?:personal|org:[a-z0-9][a-z0-9._-]{0,63})$/i;
const SENSITIVE_PATH_SEGMENTS = new Set(["data-private", ".ssh", "keys"]);

export interface WebMemoryFact {
	id: string;
	content: string;
	category: string;
	source: string;
	namespace: string;
	tags?: string[];
	sourcePath?: string;
	createdAt: string;
	updatedAt: string;
}

export interface SaveWebMemoryFactInput {
	content: string;
	category?: string;
	source?: string;
	namespace?: string;
	tags?: string[];
	sourcePath?: string;
}

export interface ListWebMemoryFactsOptions {
	namespace?: string;
	fs?: WebFs;
}

export interface SearchWebMemoryFactsOptions {
	namespace?: string;
	tags?: string[];
	sourcePath?: string;
}

export function isSensitiveMemoryPath(rawPath: string): boolean {
	const normalized = rawPath.replace(/\\/g, "/").trim().toLowerCase();
	if (!normalized) return false;
	const segments = normalized.split("/").filter(Boolean);
	return segments.some((seg) => SENSITIVE_PATH_SEGMENTS.has(seg));
}

export function normalizeMemoryNamespace(raw?: unknown): string {
	if (raw === undefined || raw === null) return DEFAULT_MEMORY_NAMESPACE;
	if (typeof raw !== "string") {
		throw new Error("invalid_memory_namespace");
	}
	const trimmed = raw.trim();
	if (!trimmed) return DEFAULT_MEMORY_NAMESPACE;
	if (!MEMORY_NAMESPACE_RE.test(trimmed)) {
		throw new Error("invalid_memory_namespace");
	}
	return trimmed;
}

function normalizeMemoryTags(raw?: unknown): string[] | undefined {
	if (!Array.isArray(raw)) return undefined;
	const seen = new Set<string>();
	const out: string[] = [];
	for (const item of raw) {
		if (typeof item !== "string") continue;
		const tag = item.trim().slice(0, MAX_MEMORY_TAG_LENGTH);
		if (!tag || seen.has(tag)) continue;
		seen.add(tag);
		out.push(tag);
		if (out.length >= MAX_MEMORY_TAGS) break;
	}
	return out.length > 0 ? out : undefined;
}

function normalizeMemorySourcePath(
	raw?: unknown,
	strict = false,
): string | undefined {
	if (typeof raw !== "string") return undefined;
	const trimmed = raw.trim().slice(0, MAX_SOURCE_PATH_LENGTH);
	if (!trimmed) return undefined;
	if (isSensitiveMemoryPath(trimmed)) {
		if (strict) {
			throw new Error("memory_sensitive_path_blocked");
		}
		return undefined;
	}
	return trimmed;
}

let factSeq = 0;

const memoryStoreLocks = new WeakMap<WebFs, Promise<unknown>>();

function withMemoryStoreLock<T>(
	webFs: WebFs,
	job: () => Promise<T>,
): Promise<T> {
	const previous = memoryStoreLocks.get(webFs) ?? Promise.resolve();
	const next = previous.catch(() => undefined).then(job);
	const settled = next.then(
		() => undefined,
		() => undefined,
	);
	memoryStoreLocks.set(webFs, settled);
	return next;
}

function generateFactId(): string {
	factSeq += 1;
	const seq = String(factSeq).padStart(6, "0");
	const rand = Math.random().toString(36).slice(2, 10);
	return `mem-${Date.now()}-${seq}-${rand}`;
}

function normalizeFact(raw: unknown): WebMemoryFact | null {
	if (!raw || typeof raw !== "object") return null;
	const rec = raw as Record<string, unknown>;
	if (typeof rec.id !== "string" || !rec.id.trim()) return null;
	if (typeof rec.content !== "string" || !rec.content.trim()) return null;
	const nowIso = new Date().toISOString();
	const createdAt =
		typeof rec.createdAt === "string" && rec.createdAt.trim()
			? rec.createdAt
			: nowIso;
	const updatedAt =
		typeof rec.updatedAt === "string" && rec.updatedAt.trim()
			? rec.updatedAt
			: createdAt;
	let namespace = DEFAULT_MEMORY_NAMESPACE;
	try {
		namespace = normalizeMemoryNamespace(rec.namespace);
	} catch {
		namespace = DEFAULT_MEMORY_NAMESPACE;
	}
	const tags = normalizeMemoryTags(rec.tags);
	const sourcePath = normalizeMemorySourcePath(rec.sourcePath, false);
	const fact: WebMemoryFact = {
		id: rec.id.trim(),
		content: rec.content.trim(),
		category:
			typeof rec.category === "string" && rec.category.trim()
				? rec.category.trim()
				: "general",
		source:
			typeof rec.source === "string" && rec.source.trim()
				? rec.source.trim()
				: "web",
		namespace,
		createdAt,
		updatedAt,
	};
	if (tags) fact.tags = tags;
	if (sourcePath) fact.sourcePath = sourcePath;
	return fact;
}

async function readFacts(
	fs?: WebFs,
	options?: { throwOnCorrupt?: boolean },
): Promise<WebMemoryFact[]> {
	const webFs = fs ?? getWebFs();
	let raw: string | null = null;
	try {
		raw = await webFs.readText(MEMORY_FACTS_PATH);
	} catch {
		return [];
	}
	if (!raw || !raw.trim()) return [];
	try {
		const parsed: unknown = JSON.parse(raw);
		if (!Array.isArray(parsed)) {
			if (options?.throwOnCorrupt) {
				throw new Error("memory_store_corrupt");
			}
			return [];
		}
		const facts: WebMemoryFact[] = [];
		for (const item of parsed) {
			const fact = normalizeFact(item);
			if (fact) facts.push(fact);
		}
		return facts.slice(0, MAX_MEMORY_FACTS);
	} catch (error) {
		if (options?.throwOnCorrupt) {
			if (error instanceof Error && error.message === "memory_store_corrupt") {
				throw error;
			}
			throw new Error("memory_store_corrupt");
		}
		return [];
	}
}

async function writeFacts(facts: WebMemoryFact[], fs?: WebFs): Promise<void> {
	const webFs = fs ?? getWebFs();
	const bounded = facts.slice(-MAX_MEMORY_FACTS);
	await webFs.writeBytes(MEMORY_FACTS_PATH, JSON.stringify(bounded, null, 2));
}

export async function listWebMemoryFacts(
	options?: ListWebMemoryFactsOptions,
): Promise<WebMemoryFact[]>;
export async function listWebMemoryFacts(
	fs?: WebFs,
	options?: { namespace?: string },
): Promise<WebMemoryFact[]>;
export async function listWebMemoryFacts(
	fsOrOptions?: WebFs | ListWebMemoryFactsOptions,
	maybeOptions?: { namespace?: string },
): Promise<WebMemoryFact[]> {
	const isWebFs =
		fsOrOptions !== null &&
		typeof fsOrOptions === "object" &&
		typeof (fsOrOptions as WebFs).readText === "function";
	const fs = isWebFs
		? (fsOrOptions as WebFs)
		: (fsOrOptions as ListWebMemoryFactsOptions | undefined)?.fs;
	const options = isWebFs
		? maybeOptions
		: (fsOrOptions as ListWebMemoryFactsOptions | undefined);
	const activeNamespace = normalizeMemoryNamespace(options?.namespace);
	const facts = await readFacts(fs);
	return facts.filter(
		(fact) => (fact.namespace ?? DEFAULT_MEMORY_NAMESPACE) === activeNamespace,
	);
}

export async function saveWebMemoryFact(
	input: SaveWebMemoryFactInput,
	fs?: WebFs,
): Promise<WebMemoryFact> {
	const rawContent =
		typeof input?.content === "string" ? input.content.trim() : "";
	if (!rawContent) {
		throw new Error("memory_fact_empty");
	}
	const content = maskMemorySecret(rawContent);
	if (new TextEncoder().encode(content).byteLength > MAX_FACT_BYTES) {
		throw new Error("memory_fact_too_large");
	}
	const namespace = normalizeMemoryNamespace(input.namespace);
	const sourcePath = normalizeMemorySourcePath(input.sourcePath, true);
	const tags = normalizeMemoryTags(input.tags);
	const category =
		typeof input.category === "string" && input.category.trim()
			? input.category.trim().slice(0, 64)
			: "general";
	const source =
		typeof input.source === "string" && input.source.trim()
			? input.source.trim().slice(0, 64)
			: "web";
	if (isSensitiveMemoryPath(source)) {
		throw new Error("memory_sensitive_path_blocked");
	}
	const nowIso = new Date().toISOString();
	const fact: WebMemoryFact = {
		id: generateFactId(),
		content,
		category,
		source,
		namespace,
		createdAt: nowIso,
		updatedAt: nowIso,
	};
	if (tags) fact.tags = tags;
	if (sourcePath) fact.sourcePath = sourcePath;
	const webFs = fs ?? getWebFs();
	return withMemoryStoreLock(webFs, async () => {
		const existing = await readFacts(webFs, { throwOnCorrupt: true });
		existing.push(fact);
		await writeFacts(existing, webFs);
		return fact;
	});
}

export async function searchWebMemoryFacts(
	query: string,
	limit = 20,
	fs?: WebFs,
	options?: SearchWebMemoryFactsOptions,
): Promise<Array<WebMemoryFact & { score: number }>> {
	const tokens = (typeof query === "string" ? query : "")
		.toLowerCase()
		.split(/\s+/)
		.map((t) => t.trim())
		.filter((t) => t.length > 0);
	if (tokens.length === 0) return [];
	const maxResults = Math.max(1, Math.min(100, Math.floor(limit || 20)));
	const targetNamespace = normalizeMemoryNamespace(options?.namespace);
	const targetTags = normalizeMemoryTags(options?.tags)?.map((t) =>
		t.toLowerCase(),
	);
	const targetSourcePath =
		typeof options?.sourcePath === "string" && options.sourcePath.trim()
			? options.sourcePath.trim()
			: undefined;
	const facts = await readFacts(fs);
	const scored: Array<WebMemoryFact & { score: number }> = [];
	for (const fact of facts) {
		if ((fact.namespace ?? DEFAULT_MEMORY_NAMESPACE) !== targetNamespace)
			continue;
		if (targetSourcePath && fact.sourcePath !== targetSourcePath) continue;
		if (targetTags && targetTags.length > 0) {
			const factTagsLower = (fact.tags ?? []).map((t) => t.toLowerCase());
			if (!targetTags.some((t) => factTagsLower.includes(t))) continue;
		}
		const contentLower = fact.content.toLowerCase();
		const categoryLower = fact.category.toLowerCase();
		const tagsLower = (fact.tags ?? []).map((t) => t.toLowerCase());
		let score = 0;
		for (const token of tokens) {
			if (contentLower.includes(token)) score += 2;
			if (categoryLower.includes(token)) score += 1;
			if (tagsLower.some((tag) => tag.includes(token))) score += 1;
		}
		if (score > 0) {
			scored.push({ ...fact, score });
		}
	}
	scored.sort((a, b) => {
		if (b.score !== a.score) return b.score - a.score;
		return b.updatedAt.localeCompare(a.updatedAt) || b.id.localeCompare(a.id);
	});
	return scored.slice(0, maxResults);
}

export async function deleteWebMemoryFact(
	id: string,
	fs?: WebFs,
): Promise<boolean> {
	const target = typeof id === "string" ? id.trim() : "";
	if (!target) return false;
	const webFs = fs ?? getWebFs();
	return withMemoryStoreLock(webFs, async () => {
		const existing = await readFacts(webFs, { throwOnCorrupt: true });
		const next = existing.filter((fact) => fact.id !== target);
		if (next.length === existing.length) return false;
		await writeFacts(next, webFs);
		return true;
	});
}

export async function countWebMemoryFacts(fs?: WebFs): Promise<number> {
	const existing = await readFacts(fs);
	return existing.length;
}

const MEMORY_SECRET_PATTERNS: readonly RegExp[] = [
	/\bsk-(?:ant-|proj-|live-|test-)?[A-Za-z0-9_-]{16,}\b/g,
	/\bAIza[0-9A-Za-z_-]{20,}\b/g,
	/\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}\b/g,
	/\bgithub_pat_[A-Za-z0-9_]{20,}\b/g,
	/\bxox[bpas]-[A-Za-z0-9-]{12,}\b/g,
	/\bBearer\s+[A-Za-z0-9._~+/-]{8,}=*/gi,
	/\b(?:api[_-]?key|secret|token|password|passwd|access[_-]?token)\s*[:=]\s*["']?[^\s"',;]{6,}["']?/gi,
	/-----BEGIN [A-Z0-9 ]+ PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]+ PRIVATE KEY-----/g,
];

export function maskMemorySecret(text: string): string {
	let masked = text;
	for (const pattern of MEMORY_SECRET_PATTERNS) {
		masked = masked.replace(pattern, "[REDACTED]");
	}
	return masked;
}

export function formatWebMemoryFactsContext(
	facts: readonly WebMemoryFact[],
	maxFacts = 15,
	maxChars = DEFAULT_MEMORY_CONTEXT_MAX_CHARS,
): string {
	const limit = Math.max(1, Math.min(50, Math.floor(maxFacts || 15)));
	const charLimit = Math.max(
		32,
		Math.floor(maxChars || DEFAULT_MEMORY_CONTEXT_MAX_CHARS),
	);
	if (!Array.isArray(facts) || facts.length === 0) return "";
	const ordered = [...facts]
		.sort(
			(a, b) =>
				b.updatedAt.localeCompare(a.updatedAt) || b.id.localeCompare(a.id),
		)
		.slice(0, limit);
	const lines = ordered
		.map((fact) => {
			const cleanContent = maskMemorySecret(fact.content)
				.replace(/\s+/g, " ")
				.trim();
			if (!cleanContent) return null;
			const category = fact.category?.trim() || "general";
			return `- [${category}] ${cleanContent}`;
		})
		.filter((line): line is string => line !== null);
	if (lines.length === 0) return "";
	const full = `[Naia Memory Facts]\n${lines.join("\n")}`;
	if (full.length <= charLimit) return full;
	return `${full.slice(0, Math.max(0, charLimit - 3)).trimEnd()}...`;
}
