import { type WebFs, getWebFs } from "./web-fs";

const MEMORY_FACTS_PATH = "naia-adk/naia-settings/memory-facts.json";
const MAX_MEMORY_FACTS = 500;
const MAX_FACT_BYTES = 8 * 1024;

export interface WebMemoryFact {
	id: string;
	content: string;
	category: string;
	source: string;
	createdAt: string;
	updatedAt: string;
}

export interface SaveWebMemoryFactInput {
	content: string;
	category?: string;
	source?: string;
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
	const rand = Math.random().toString(36).slice(2, 10);
	return `mem-${Date.now()}-${factSeq}-${rand}`;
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
	return {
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
		createdAt,
		updatedAt,
	};
}

async function readFacts(fs?: WebFs): Promise<WebMemoryFact[]> {
	const webFs = fs ?? getWebFs();
	let raw: string | null = null;
	try {
		raw = await webFs.readText(MEMORY_FACTS_PATH);
	} catch {
		return [];
	}
	if (!raw) return [];
	try {
		const parsed: unknown = JSON.parse(raw);
		if (!Array.isArray(parsed)) return [];
		const facts: WebMemoryFact[] = [];
		for (const item of parsed) {
			const fact = normalizeFact(item);
			if (fact) facts.push(fact);
		}
		return facts.slice(0, MAX_MEMORY_FACTS);
	} catch {
		return [];
	}
}

async function writeFacts(facts: WebMemoryFact[], fs?: WebFs): Promise<void> {
	const webFs = fs ?? getWebFs();
	const bounded = facts.slice(-MAX_MEMORY_FACTS);
	await webFs.writeBytes(MEMORY_FACTS_PATH, JSON.stringify(bounded, null, 2));
}

export async function listWebMemoryFacts(fs?: WebFs): Promise<WebMemoryFact[]> {
	return readFacts(fs);
}

export async function saveWebMemoryFact(
	input: SaveWebMemoryFactInput,
	fs?: WebFs,
): Promise<WebMemoryFact> {
	const content = typeof input?.content === "string" ? input.content.trim() : "";
	if (!content) {
		throw new Error("memory_fact_empty");
	}
	if (new TextEncoder().encode(content).byteLength > MAX_FACT_BYTES) {
		throw new Error("memory_fact_too_large");
	}
	const category =
		typeof input.category === "string" && input.category.trim()
			? input.category.trim().slice(0, 64)
			: "general";
	const source =
		typeof input.source === "string" && input.source.trim()
			? input.source.trim().slice(0, 64)
			: "web";
	const nowIso = new Date().toISOString();
	const fact: WebMemoryFact = {
		id: generateFactId(),
		content,
		category,
		source,
		createdAt: nowIso,
		updatedAt: nowIso,
	};
	const webFs = fs ?? getWebFs();
	return withMemoryStoreLock(webFs, async () => {
		const existing = await readFacts(webFs);
		existing.push(fact);
		await writeFacts(existing, webFs);
		return fact;
	});
}

export async function searchWebMemoryFacts(
	query: string,
	limit = 20,
	fs?: WebFs,
): Promise<Array<WebMemoryFact & { score: number }>> {
	const tokens = (typeof query === "string" ? query : "")
		.toLowerCase()
		.split(/\s+/)
		.map((t) => t.trim())
		.filter((t) => t.length > 0);
	if (tokens.length === 0) return [];
	const maxResults = Math.max(1, Math.min(100, Math.floor(limit || 20)));
	const facts = await readFacts(fs);
	const scored: Array<WebMemoryFact & { score: number }> = [];
	for (const fact of facts) {
		const contentLower = fact.content.toLowerCase();
		const categoryLower = fact.category.toLowerCase();
		let score = 0;
		for (const token of tokens) {
			if (contentLower.includes(token)) score += 2;
			if (categoryLower.includes(token)) score += 1;
		}
		if (score > 0) {
			scored.push({ ...fact, score });
		}
	}
	scored.sort((a, b) => {
		if (b.score !== a.score) return b.score - a.score;
		return b.updatedAt.localeCompare(a.updatedAt);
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
		const existing = await readFacts(webFs);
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
): string {
	const limit = Math.max(1, Math.min(50, Math.floor(maxFacts || 15)));
	if (!Array.isArray(facts) || facts.length === 0) return "";
	const ordered = [...facts]
		.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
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
	return `[Naia Memory Facts]\n${lines.join("\n")}`;
}
