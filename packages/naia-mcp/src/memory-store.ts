import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";

const ORG_NAMESPACE_RE = /^org:([a-z0-9_-]{1,48})$/;
const DATA_PRIVATE_RE = /(^|\/)data-private(\/|$)/i;

export interface MemoryEntry {
	id: string;
	namespace: string;
	content: string;
	tags: string[];
	sourcePath?: string;
	createdAt: number;
	updatedAt: number;
}

export interface MemorySearchResult extends MemoryEntry {
	score: number;
}

export interface SaveMemoryInput {
	id?: string;
	namespace?: string;
	content: string;
	tags?: string[];
	sourcePath?: string;
}

export interface SearchMemoryInput {
	query: string;
	namespace?: string;
	limit?: number;
}

export interface DeleteMemoryInput {
	id: string;
	namespace?: string;
}

export interface DeleteMemoryResult {
	deleted: boolean;
	id: string;
	namespace: string;
	remaining: number;
}

export interface OrgSyncBundle {
	version: 1;
	namespace: string;
	exportedAt: number;
	entries: MemoryEntry[];
}

export interface ImportBundleResult {
	namespace: string;
	imported: number;
	skipped: number;
	total: number;
}

export interface MemoryStoreOptions {
	stateDir: string;
	defaultNamespace?: string;
	now?: () => number;
}

interface PersistedMemoryFile {
	version: 1;
	namespace: string;
	entries: MemoryEntry[];
}

export function isPrivateSourcePath(sourcePath?: string): boolean {
	if (!sourcePath) return false;
	const normalized = sourcePath.replaceAll("\\", "/");
	return DATA_PRIVATE_RE.test(normalized);
}

export function maskSecrets(text: string): string {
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

export function validateNamespace(namespace: string): { kind: "personal" } | { kind: "org"; orgId: string } {
	if (namespace === "personal") {
		return { kind: "personal" };
	}
	const match = ORG_NAMESPACE_RE.exec(namespace);
	if (!match) {
		throw new Error(
			`Invalid memory namespace "${namespace}": expected "personal" or "org:<id>" (^[a-z0-9_-]{1,48}$)`,
		);
	}
	return { kind: "org", orgId: match[1] };
}

function tokenize(text: string): string[] {
	return text
		.toLowerCase()
		.split(/[^\p{L}\p{N}_-]+/u)
		.filter((t) => t.length > 0);
}

async function atomicWriteJson(filePath: string, payload: unknown): Promise<void> {
	const dir = path.dirname(filePath);
	await fs.mkdir(dir, { recursive: true, mode: 0o700 });
	const tmpPath = `${filePath}.${crypto.randomBytes(6).toString("hex")}.tmp`;
	const serialized = `${JSON.stringify(payload, null, 2)}\n`;
	await fs.writeFile(tmpPath, serialized, { encoding: "utf8", mode: 0o600 });
	await fs.chmod(tmpPath, 0o600);
	await fs.rename(tmpPath, filePath);
}

export class MemoryStore {
	private readonly stateDir: string;
	private readonly defaultNamespace: string;
	private readonly now: () => number;
	private readonly namespaceLocks = new Map<string, Promise<void>>();

	private constructor(options: MemoryStoreOptions) {
		this.stateDir = options.stateDir;
		this.defaultNamespace = options.defaultNamespace ?? "personal";
		validateNamespace(this.defaultNamespace);
		this.now = options.now ?? (() => Date.now());
	}

	private async withNamespaceLock<T>(namespace: string, fn: () => Promise<T>): Promise<T> {
		const previous = this.namespaceLocks.get(namespace) ?? Promise.resolve();
		let release!: () => void;
		const current = new Promise<void>((resolve) => {
			release = resolve;
		});
		const tail = previous.then(() => current);
		this.namespaceLocks.set(namespace, tail);

		await previous;
		try {
			return await fn();
		} finally {
			release();
			if (this.namespaceLocks.get(namespace) === tail) {
				this.namespaceLocks.delete(namespace);
			}
		}
	}

	static async create(options: MemoryStoreOptions): Promise<MemoryStore> {
		await fs.mkdir(options.stateDir, { recursive: true, mode: 0o700 });
		return new MemoryStore(options);
	}

	private filePathForNamespace(namespace: string): string {
		const parsed = validateNamespace(namespace);
		if (parsed.kind === "personal") {
			return path.join(this.stateDir, "memory-personal.json");
		}
		return path.join(this.stateDir, `memory-org-${parsed.orgId}.json`);
	}

	private async loadNamespaceEntries(namespace: string): Promise<MemoryEntry[]> {
		const filePath = this.filePathForNamespace(namespace);
		try {
			const raw = await fs.readFile(filePath, "utf8");
			const parsed = JSON.parse(raw) as Partial<PersistedMemoryFile>;
			if (parsed && parsed.version === 1 && Array.isArray(parsed.entries)) {
				return parsed.entries.filter(
					(e): e is MemoryEntry =>
						typeof e === "object" &&
						e !== null &&
						typeof e.id === "string" &&
						typeof e.namespace === "string" &&
						typeof e.content === "string" &&
						typeof e.createdAt === "number" &&
						typeof e.updatedAt === "number",
				);
			}
			return [];
		} catch {
			return [];
		}
	}

	private async persistNamespaceEntries(namespace: string, entries: MemoryEntry[]): Promise<void> {
		const filePath = this.filePathForNamespace(namespace);
		const payload: PersistedMemoryFile = {
			version: 1,
			namespace,
			entries,
		};
		await atomicWriteJson(filePath, payload);
	}

	async saveMemory(input: SaveMemoryInput): Promise<MemoryEntry> {
		const namespace = input.namespace ?? this.defaultNamespace;
		validateNamespace(namespace);
		if (typeof input.content !== "string" || input.content.trim().length === 0) {
			throw new Error("Memory content must be a non-empty string");
		}

		const maskedContent = maskSecrets(input.content.trim());
		const tags = Array.isArray(input.tags)
			? input.tags.filter((t): t is string => typeof t === "string" && t.trim().length > 0)
			: [];
		const id = input.id?.trim() || crypto.randomUUID();

		return this.withNamespaceLock(namespace, async () => {
			const timestamp = this.now();
			const entries = await this.loadNamespaceEntries(namespace);
			const existingIdx = entries.findIndex((e) => e.id === id);

			const entry: MemoryEntry = {
				id,
				namespace,
				content: maskedContent,
				tags,
				...(input.sourcePath ? { sourcePath: input.sourcePath } : {}),
				createdAt: existingIdx >= 0 ? entries[existingIdx].createdAt : timestamp,
				updatedAt: timestamp,
			};

			if (existingIdx >= 0) {
				entries[existingIdx] = entry;
			} else {
				entries.push(entry);
			}

			await this.persistNamespaceEntries(namespace, entries);
			return entry;
		});
	}

	async searchMemory(input: SearchMemoryInput): Promise<MemorySearchResult[]> {
		const namespace = input.namespace ?? this.defaultNamespace;
		validateNamespace(namespace);
		const limit = Math.max(1, Math.min(100, input.limit ?? 10));
		const entries = await this.loadNamespaceEntries(namespace);
		const query = (input.query ?? "").trim();
		const queryLower = query.toLowerCase();
		const queryTokens = tokenize(query);

		if (queryTokens.length === 0) {
			return entries
				.slice()
				.sort((a, b) => b.updatedAt - a.updatedAt)
				.slice(0, limit)
				.map((e) => ({ ...e, score: 1 }));
		}

		const scored: MemorySearchResult[] = [];
		for (const entry of entries) {
			const contentLower = entry.content.toLowerCase();
			const tagLower = entry.tags.join(" ").toLowerCase();
			const contentTokens = new Set(tokenize(`${entry.content} ${entry.tags.join(" ")}`));

			let score = 0;
			if (contentLower.includes(queryLower)) {
				score += 3;
			}
			for (const qt of queryTokens) {
				if (contentTokens.has(qt)) {
					score += 2;
				} else if (contentLower.includes(qt) || tagLower.includes(qt)) {
					score += 1;
				}
			}

			if (score > 0) {
				scored.push({ ...entry, score });
			}
		}

		scored.sort((a, b) => {
			if (b.score !== a.score) return b.score - a.score;
			return b.updatedAt - a.updatedAt;
		});

		return scored.slice(0, limit);
	}

	async deleteMemory(input: DeleteMemoryInput): Promise<DeleteMemoryResult> {
		const namespace = input.namespace ?? this.defaultNamespace;
		validateNamespace(namespace);
		const id = typeof input.id === "string" ? input.id.trim() : "";
		if (id.length === 0) {
			throw new Error("Memory id must be a non-empty string");
		}

		return this.withNamespaceLock(namespace, async () => {
			const entries = await this.loadNamespaceEntries(namespace);
			const nextEntries = entries.filter((entry) => entry.id !== id);
			const deleted = nextEntries.length !== entries.length;
			if (deleted) {
				await this.persistNamespaceEntries(namespace, nextEntries);
			}

			return {
				deleted,
				id,
				namespace,
				remaining: nextEntries.length,
			};
		});
	}

	async hasNamespace(namespace: string): Promise<boolean> {
		validateNamespace(namespace);
		if (namespace === this.defaultNamespace) {
			return true;
		}
		const filePath = this.filePathForNamespace(namespace);
		try {
			await fs.access(filePath);
			return true;
		} catch (err) {
			if ((err as NodeJS.ErrnoException)?.code === "ENOENT") {
				return false;
			}
			throw err;
		}
	}

	async listEntries(namespace?: string): Promise<MemoryEntry[]> {
		const targetNamespace = namespace ?? this.defaultNamespace;
		validateNamespace(targetNamespace);
		const entries = await this.loadNamespaceEntries(targetNamespace);
		return entries
			.slice()
			.sort((a, b) => b.updatedAt - a.updatedAt)
			.map((entry) => ({
				...entry,
				content: maskSecrets(entry.content),
			}));
	}

	async listNamespaces(): Promise<string[]> {
		const namespaces = new Set<string>([this.defaultNamespace]);
		let fileNames: string[];
		try {
			fileNames = await fs.readdir(this.stateDir);
		} catch {
			return Array.from(namespaces).sort((a, b) => a.localeCompare(b));
		}

		for (const fileName of fileNames) {
			if (fileName === "memory-personal.json") {
				namespaces.add("personal");
				continue;
			}
			const orgMatch = /^memory-org-([a-z0-9_-]{1,48})\.json$/.exec(fileName);
			if (orgMatch) {
				const candidate = `org:${orgMatch[1]}`;
				validateNamespace(candidate);
				namespaces.add(candidate);
			}
		}

		return Array.from(namespaces).sort((a, b) => a.localeCompare(b));
	}

	async exportOrgSyncBundle(orgNamespace: string): Promise<OrgSyncBundle> {
		const parsed = validateNamespace(orgNamespace);
		if (parsed.kind !== "org") {
			throw new Error(`Cannot export non-org namespace "${orgNamespace}"`);
		}

		const rawEntries = await this.loadNamespaceEntries(orgNamespace);
		const safeEntries = rawEntries
			.filter(
				(entry) =>
					entry.namespace === orgNamespace &&
					entry.namespace !== "personal" &&
					!isPrivateSourcePath(entry.sourcePath),
			)
			.map((entry) => ({
				...entry,
				content: maskSecrets(entry.content),
			}));

		// Post-filter invariant assertion (PRD §6.1 D3 A안)
		for (const entry of safeEntries) {
			if (entry.namespace !== orgNamespace || isPrivateSourcePath(entry.sourcePath)) {
				throw new Error("Sync boundary violation detected during org bundle export");
			}
		}

		return {
			version: 1,
			namespace: orgNamespace,
			exportedAt: this.now(),
			entries: safeEntries,
		};
	}

	async importOrgSyncBundle(bundle: OrgSyncBundle): Promise<ImportBundleResult> {
		const parsed = validateNamespace(bundle.namespace);
		if (parsed.kind !== "org") {
			throw new Error(`Cannot import non-org namespace "${bundle.namespace}"`);
		}

		return this.withNamespaceLock(bundle.namespace, async () => {
			const existing = await this.loadNamespaceEntries(bundle.namespace);
			const byId = new Map<string, MemoryEntry>();
			for (const item of existing) {
				byId.set(item.id, item);
			}

			let imported = 0;
			let skipped = 0;

			for (const incoming of bundle.entries) {
				if (
					!incoming ||
					incoming.namespace !== bundle.namespace ||
					isPrivateSourcePath(incoming.sourcePath)
				) {
					skipped += 1;
					continue;
				}

				const current = byId.get(incoming.id);
				if (current && current.updatedAt >= incoming.updatedAt) {
					skipped += 1;
					continue;
				}

				byId.set(incoming.id, {
					...incoming,
					content: maskSecrets(incoming.content),
					tags: Array.isArray(incoming.tags) ? incoming.tags : [],
				});
				imported += 1;
			}

			const merged = Array.from(byId.values());
			await this.persistNamespaceEntries(bundle.namespace, merged);

			return {
				namespace: bundle.namespace,
				imported,
				skipped,
				total: merged.length,
			};
		});
	}
}
