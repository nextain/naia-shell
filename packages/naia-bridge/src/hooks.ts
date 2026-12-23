import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import type { ChatMessage } from "./adapters.js";

const DEFAULT_MAX_INJECT_CHARS = 1_200;
const DATA_PRIVATE_RE = /(^|\/)data-private(\/|$)/i;
const EXTRACT_LINE_RE =
	/(?:^|\b)(?:decision|decided|prefer|preference|promise|agreed|commit|commitment|결정|선호|약속|합의|원칙)(?:\b|[:：])/i;

const MODEL_IDENTITY_QUESTION_RE =
	/(?:무슨\s*모델|어떤\s*모델|모델명|모델이\s*뭐|무슨\s*ai|어떤\s*ai|넌\s*누구|너는\s*누구|정체가\s*뭐|what\s+model\s+are\s+you|which\s+model\s+are\s+you|what\s+llm|your\s+model\s+name|who\s+are\s+you|who\s+made\s+you|who\s+created\s+you)/i;

const MODEL_IDENTITY_CLAIM_RE =
	/(?:저는\s*\*{0,2}(?:qwen|gemma|muse|claude|gpt|gemini|llama|chatgpt|deepseek|mistral)|i(?:\s*am|'m)\s*\*{0,2}(?:qwen|gemma|muse|claude|gpt|gemini|llama|chatgpt|deepseek|mistral)\b|(?:알리바바|alibaba|google|구글|meta|메타|openai|anthropic)\s*(?:그룹|에서|ai)?.*(?:개발한|만든|developed|created).*(?:언어\s*모델|language\s*model|ai|어시스턴트|assistant))/i;

/**
 * Returns true if the text is a model/creator self-identification question or
 * an assistant model/vendor identity claim that must not leak across model switches.
 */
export function isModelIdentityMemoryText(text: string): boolean {
	if (!text) return false;
	return MODEL_IDENTITY_QUESTION_RE.test(text) || MODEL_IDENTITY_CLAIM_RE.test(text);
}

/**
 * Returns true if either the user prompt or assistant reply involves model/creator identity.
 */
export function isModelIdentityTurn(userText: string, assistantText: string): boolean {
	return isModelIdentityMemoryText(userText) || isModelIdentityMemoryText(assistantText);
}

export interface MemoryStoreRecordLike {
	id: string;
	namespace: string;
	content: string;
	tags: string[];
	sourcePath?: string;
	createdAt: number;
	updatedAt: number;
}

export interface MemoryStoreLike {
	searchMemory(input: {
		query: string;
		namespace?: string;
		limit?: number;
	}): Promise<Array<MemoryStoreRecordLike & { score?: number }>>;
	saveMemory(input: {
		namespace?: string;
		content: string;
		tags?: string[];
		sourcePath?: string;
	}): Promise<MemoryStoreRecordLike>;
}

export interface TurnMemoryHooksOptions {
	memoryStore: MemoryStoreLike;
	maxInjectChars?: number;
	defaultNamespace?: string;
	searchLimit?: number;
}

export interface BeforeTurnInput {
	messages?: ChatMessage[];
	prompt?: string;
	namespace?: string;
}

export interface BeforeTurnResult {
	messages: ChatMessage[];
	prompt?: string;
	injectedBlock: string | null;
}

export interface AfterTurnInput {
	userText: string;
	assistantText: string;
	namespace?: string;
	sourcePath?: string;
}

export interface TurnMemoryHooks {
	beforeTurn(input: BeforeTurnInput): Promise<BeforeTurnResult>;
	afterTurn(input: AfterTurnInput): Promise<MemoryStoreRecordLike | null>;
}

function maskSecrets(text: string): string {
	let masked = text;
	masked = masked.replace(
		/-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g,
		"[REDACTED]",
	);
	masked = masked.replace(/BEGIN [A-Z0-9 ]*PRIVATE KEY/g, "[REDACTED]");
	masked = masked.replace(/\bsk-[A-Za-z0-9_-]{8,}\b/g, "[REDACTED]");
	masked = masked.replace(/\bAIza[A-Za-z0-9_-]{8,}\b/g, "[REDACTED]");
	masked = masked.replace(/\bghp_[A-Za-z0-9_-]{8,}\b/g, "[REDACTED]");
	masked = masked.replace(/\bBearer\s+[A-Za-z0-9._~+/=-]{6,}/gi, "Bearer [REDACTED]");
	return masked;
}

function isPrivateSourcePath(sourcePath?: string): boolean {
	if (!sourcePath) return false;
	return DATA_PRIVATE_RE.test(sourcePath.replaceAll("\\", "/"));
}

function findLastUserText(messages?: ChatMessage[], prompt?: string): string {
	if (Array.isArray(messages)) {
		for (let i = messages.length - 1; i >= 0; i--) {
			const msg = messages[i];
			if (msg && msg.role === "user" && typeof msg.content === "string" && msg.content.trim()) {
				return msg.content.trim();
			}
		}
	}
	return typeof prompt === "string" ? prompt.trim() : "";
}

function buildInjectedBlock(items: Array<{ content: string }>, maxChars: number): string | null {
	if (items.length === 0 || maxChars <= 0) return null;
	const header = "[naia-memory]\n";
	if (maxChars <= header.length) {
		return header.slice(0, maxChars);
	}

	let block = header;
	for (const item of items) {
		const line = `- ${item.content.replace(/\s+/g, " ").trim()}\n`;
		if (block.length + line.length <= maxChars) {
			block += line;
		} else {
			const remaining = maxChars - block.length;
			if (remaining > 4) {
				block += `${line.slice(0, remaining - 3)}...`;
			}
			break;
		}
	}
	return block.trimEnd().slice(0, maxChars);
}

function extractTurnSummary(userText: string, assistantText: string): string | null {
	const userLines = userText
		.split(/\r?\n/)
		.map((l) => l.trim())
		.filter((l) => l.length > 0);
	const hasExplicitUserLine = userLines.some((line) => EXTRACT_LINE_RE.test(line));

	if (isModelIdentityTurn(userText, assistantText) && !hasExplicitUserLine) {
		return null;
	}

	const combinedLines = `${userText}\n${assistantText}`
		.split(/\r?\n/)
		.map((l) => l.trim())
		.filter((l) => l.length > 0);

	const explicit = combinedLines.filter((line) => EXTRACT_LINE_RE.test(line));
	if (explicit.length > 0) {
		return explicit.slice(0, 4).join(" | ").slice(0, 800);
	}

	const u = userText.trim();
	const a = assistantText.trim();
	if (!u && !a) return null;
	return `Q: ${u.slice(0, 200)} / A: ${a.slice(0, 300)}`.trim();
}

export interface FileMemoryStoreOptions {
	stateDir: string;
	defaultNamespace?: string;
	now?: () => number;
}

interface PersistedMemoryFile {
	version: 1;
	namespace: string;
	entries: MemoryStoreRecordLike[];
}

function sanitizeNamespaceFile(namespace: string): string {
	const cleaned = namespace.replace(/[^a-zA-Z0-9_-]/g, "_");
	return cleaned || "personal";
}

function tokenizeText(text: string): string[] {
	return text
		.toLowerCase()
		.split(/[^\p{L}\p{N}_-]+/u)
		.filter((t) => t.length > 0);
}

async function atomicWriteMemoryJson(filePath: string, payload: PersistedMemoryFile): Promise<void> {
	const dir = path.dirname(filePath);
	await fs.mkdir(dir, { recursive: true, mode: 0o700 });
	const tmpPath = `${filePath}.${crypto.randomBytes(6).toString("hex")}.tmp`;
	await fs.writeFile(tmpPath, `${JSON.stringify(payload, null, 2)}\n`, {
		encoding: "utf8",
		mode: 0o600,
	});
	await fs.chmod(tmpPath, 0o600);
	await fs.rename(tmpPath, filePath);
}

export function createFileMemoryStore(options: FileMemoryStoreOptions): MemoryStoreLike {
	const memoryDir = path.join(options.stateDir, "memory");
	const defaultNamespace = options.defaultNamespace ?? "personal";
	const nowFn = options.now ?? (() => Date.now());
	const namespaceLocks = new Map<string, Promise<void>>();

	const withNamespaceLock = async <T>(ns: string, fn: () => Promise<T>): Promise<T> => {
		const lockKey = sanitizeNamespaceFile(ns);
		const previous = namespaceLocks.get(lockKey) ?? Promise.resolve();
		let release!: () => void;
		const current = new Promise<void>((resolve) => {
			release = resolve;
		});
		const tail = previous.then(() => current);
		namespaceLocks.set(lockKey, tail);

		await previous;
		try {
			return await fn();
		} finally {
			release();
			if (namespaceLocks.get(lockKey) === tail) {
				namespaceLocks.delete(lockKey);
			}
		}
	};

	const fileForNamespace = (ns: string) =>
		path.join(memoryDir, `${sanitizeNamespaceFile(ns)}.json`);

	const loadEntries = async (ns: string): Promise<MemoryStoreRecordLike[]> => {
		try {
			const raw = await fs.readFile(fileForNamespace(ns), "utf8");
			const parsed = JSON.parse(raw) as Partial<PersistedMemoryFile>;
			if (parsed && parsed.version === 1 && Array.isArray(parsed.entries)) {
				return parsed.entries;
			}
			return [];
		} catch {
			return [];
		}
	};

	return {
		async saveMemory(input) {
			const namespace = input.namespace ?? defaultNamespace;
			return withNamespaceLock(namespace, async () => {
				const entries = await loadEntries(namespace);
				const now = nowFn();
				const record: MemoryStoreRecordLike = {
					id: `mem-${crypto.randomBytes(8).toString("hex")}`,
					namespace,
					content: input.content,
					tags: input.tags ?? [],
					...(input.sourcePath ? { sourcePath: input.sourcePath } : {}),
					createdAt: now,
					updatedAt: now,
				};
				entries.push(record);
				await atomicWriteMemoryJson(fileForNamespace(namespace), {
					version: 1,
					namespace,
					entries,
				});
				return record;
			});
		},

		async searchMemory(input) {
			const namespace = input.namespace ?? defaultNamespace;
			const limit = input.limit ?? 5;
			const entries = await loadEntries(namespace);
			const queryTokens = tokenizeText(input.query);
			if (queryTokens.length === 0 || entries.length === 0) {
				return [];
			}

			const scored: Array<MemoryStoreRecordLike & { score: number }> = [];
			for (const entry of entries) {
				const haystack = `${entry.content} ${entry.tags.join(" ")}`.toLowerCase();
				let matches = 0;
				for (const tok of queryTokens) {
					if (haystack.includes(tok)) {
						matches += 1;
					}
				}
				if (matches > 0) {
					scored.push({
						...entry,
						score: matches / queryTokens.length,
					});
				}
			}
			scored.sort((a, b) => b.score - a.score || b.updatedAt - a.updatedAt);
			return scored.slice(0, limit);
		},
	};
}

export function createTurnMemoryHooks(options: TurnMemoryHooksOptions): TurnMemoryHooks {
	const maxInjectChars = options.maxInjectChars ?? DEFAULT_MAX_INJECT_CHARS;
	const defaultNamespace = options.defaultNamespace ?? "personal";
	const searchLimit = options.searchLimit ?? 5;

	return {
		async beforeTurn(input: BeforeTurnInput): Promise<BeforeTurnResult> {
			const messages = Array.isArray(input.messages)
				? input.messages.map((m) => ({ ...m }))
				: [];
			const query = findLastUserText(messages, input.prompt);
			if (!query) {
				return { messages, prompt: input.prompt, injectedBlock: null };
			}

			const namespace = input.namespace ?? defaultNamespace;
			const rawHits = await options.memoryStore.searchMemory({
				query,
				namespace,
				limit: searchLimit,
			});
			const hits = rawHits.filter((hit) => {
				const isAutoTurn =
					(Array.isArray(hit.tags) && hit.tags.includes("auto-turn")) ||
					hit.content.trimStart().startsWith("Q:");
				return !(isAutoTurn && isModelIdentityMemoryText(hit.content));
			});
			const injectedBlock = buildInjectedBlock(hits, maxInjectChars);
			if (!injectedBlock) {
				return { messages, prompt: input.prompt, injectedBlock: null };
			}

			if (messages.length > 0 && messages[0].role === "system") {
				const combined = `${injectedBlock}\n\n${messages[0].content}`;
				messages[0] = { role: "system", content: combined };
			} else {
				messages.unshift({ role: "system", content: injectedBlock });
			}

			const nextPrompt =
				input.prompt !== undefined && input.messages === undefined
					? `${injectedBlock}\n\n${input.prompt}`
					: input.prompt;

			return {
				messages,
				prompt: nextPrompt,
				injectedBlock,
			};
		},

		async afterTurn(input: AfterTurnInput): Promise<MemoryStoreRecordLike | null> {
			const rawSummary = extractTurnSummary(input.userText, input.assistantText);
			if (!rawSummary) return null;

			const maskedSummary = maskSecrets(rawSummary);
			// Enforce PRD §6.1: data-private/ sources are ALWAYS isolated in personal namespace
			const targetNamespace = isPrivateSourcePath(input.sourcePath)
				? "personal"
				: (input.namespace ?? defaultNamespace);

			return options.memoryStore.saveMemory({
				namespace: targetNamespace,
				content: maskedSummary,
				sourcePath: input.sourcePath,
				tags: ["auto-turn"],
			});
		},
	};
}
