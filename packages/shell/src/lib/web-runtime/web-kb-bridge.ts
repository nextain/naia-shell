import {
	parseKnowledgeConfig,
	serializeKnowledgeConfig,
} from "../knowledge-config";
import { MarkdownExtractAdapter } from "../kiosk-demo/kb-compiler/adapters/extract/markdown";
import { IngestAdapter } from "../kiosk-demo/kb-compiler/adapters/ingest/text";
import { Bm25RetrievalAdapter } from "../kiosk-demo/kb-compiler/adapters/retrieval/bm25";
import { MemoryStoreAdapter } from "../kiosk-demo/kb-compiler/adapters/store/memory";
import { compile } from "../kiosk-demo/kb-compiler/core/compile";
import { KnowledgeService } from "../kiosk-demo/kb-compiler/core/serve";
import type { Kb, SourceInput } from "../kiosk-demo/kb-compiler/domain/types";
import { Logger } from "../logger";
import {
	type WebFs,
	getWebFs,
	registerWebFsMutationListener,
} from "./web-fs";
import { isSensitiveMemoryPath, maskMemorySecret } from "./web-memory-store";

export const WEB_KB_UPDATED_EVENT = "naia:kb-updated";

const ADK_ROOT = "naia-adk";
const DEFAULT_KB_SCOPE = "workspace";
const KB_SCOPE_RE = /^[a-z0-9_-]{1,48}$/i;
const MAX_KB_FILES = 100;
const MAX_KB_FILE_BYTES = 512 * 1024;
const MAX_SCAN_DEPTH = 8;
const DEFAULT_AUTO_COMPILE_DELAY_MS = 800;
const UNSAFE_FILENAME_RE = /[<>:"|?*\x00-\x1f\x7f]/;
const SOURCE_ROOTS = ["knowledge", "work"] as const;
export const WEB_KNOWLEDGE_CONFIG_PATH =
	`${ADK_ROOT}/naia-settings/knowledge-config.json`;

const DEFAULT_WEB_KNOWLEDGE_SOURCES = [
	{ path: `opfs://${ADK_ROOT}/knowledge`, label: "knowledge" },
	{ path: `opfs://${ADK_ROOT}/work`, label: "work" },
] as const;

export interface WorkspaceKbSource {
	path: string;
	bytes: number;
}

export interface WorkspaceKbHit {
	id: string;
	title: string;
	snippet: string;
	score: number;
	sourceUris: string[];
}

function validateScope(scope?: string): string {
	const normalized = (scope ?? DEFAULT_KB_SCOPE).trim();
	if (!KB_SCOPE_RE.test(normalized)) {
		throw new Error("invalid_kb_scope");
	}
	return normalized;
}

function kbStoragePath(scope: string): string {
	return `${ADK_ROOT}/naia-settings/knowledge/${scope}/kb.json`;
}

function isSupportedDocFile(name: string): boolean {
	const lower = name.toLowerCase();
	return (
		lower.endsWith(".md") ||
		lower.endsWith(".txt") ||
		lower.endsWith(".csv") ||
		lower.endsWith(".json")
	);
}

function normalizeKbOpfsSegments(opfsPath: string): string[] | null {
	if (!opfsPath || typeof opfsPath !== "string") return null;
	if (opfsPath.includes("\\") || /[\x00-\x1f\x7f]/.test(opfsPath)) {
		return null;
	}
	const stripped = opfsPath
		.trim()
		.replace(/^opfs:\/\//i, "")
		.replace(/^\/+|\/+$/g, "");
	if (!stripped) return null;
	const segs = stripped.split("/");
	for (const seg of segs) {
		if (!seg || seg === "." || seg === ".." || seg.startsWith(".")) {
			return null;
		}
	}
	return segs;
}

export function isKbIndexablePath(opfsPath: string): boolean {
	const segs = normalizeKbOpfsSegments(opfsPath);
	if (!segs || segs.length < 3) return false;
	if (segs[0] !== ADK_ROOT) return false;
	if (segs[1] !== "work" && segs[1] !== "knowledge") return false;
	const relPath = segs.slice(1).join("/");
	if (isSensitiveMemoryPath(relPath)) return false;
	const basename = segs[segs.length - 1];
	return isSupportedDocFile(basename);
}

function isKbIndexableDirPath(opfsPath: string): boolean {
	const segs = normalizeKbOpfsSegments(opfsPath);
	if (!segs || segs.length < 2) return false;
	if (segs[0] !== ADK_ROOT) return false;
	if (segs[1] !== "work" && segs[1] !== "knowledge") return false;
	const relPath = segs.slice(1).join("/");
	return !isSensitiveMemoryPath(relPath);
}

function hasFileExtension(opfsPath: string): boolean {
	const stripped = opfsPath.trim().replace(/\/+$/, "");
	const last = stripped.split("/").pop() ?? "";
	return last.includes(".");
}

function emitKbUpdated(detail: {
	scope: string;
	sources: number;
	cards: number;
}): void {
	const g = globalThis as {
		window?: { dispatchEvent?: (ev: Event) => boolean };
		dispatchEvent?: (ev: Event) => boolean;
	};
	if (g.window && typeof g.window.dispatchEvent === "function") {
		g.window.dispatchEvent(new CustomEvent(WEB_KB_UPDATED_EVENT, { detail }));
		return;
	}
	if (typeof g.dispatchEvent === "function") {
		g.dispatchEvent(new CustomEvent(WEB_KB_UPDATED_EVENT, { detail }));
	}
}

let autoCompileTimer: ReturnType<typeof setTimeout> | null = null;
let autoCompilePending = false;
let autoCompileInFlight: Promise<void> | null = null;
let autoCompileTrailing = false;
let autoCompileTargetFs: WebFs | undefined;

async function resolveDefaultScope(webFs: WebFs): Promise<string> {
	try {
		const cfg = parseKnowledgeConfig(await readWebKnowledgeConfig(webFs));
		return cfg.scope || DEFAULT_KB_SCOPE;
	} catch {
		return DEFAULT_KB_SCOPE;
	}
}

function runAutoCompileLoop(): Promise<void> {
	if (autoCompileInFlight) {
		autoCompileTrailing = true;
		return autoCompileInFlight;
	}
	autoCompileInFlight = (async () => {
		try {
			do {
				autoCompileTrailing = false;
				const webFs = autoCompileTargetFs ?? getWebFs();
				const scope = await resolveDefaultScope(webFs);
				const result = await compileWorkspaceKb({ scope }, webFs);
				emitKbUpdated(result);
			} while (autoCompileTrailing);
		} catch (err) {
			Logger.warn("WebKbBridge", "Auto-compile workspace KB failed", {
				error: err instanceof Error ? err.message : String(err),
			});
		} finally {
			autoCompileInFlight = null;
		}
	})();
	return autoCompileInFlight;
}

export function notifyWorkspaceKbMutation(
	opfsPath: string,
	options?: { delayMs?: number; fs?: WebFs; isDir?: boolean },
): void {
	const isFileMatch = isKbIndexablePath(opfsPath);
	const isDirMatch =
		!isFileMatch &&
		isKbIndexableDirPath(opfsPath) &&
		(options?.isDir === true ||
			(options?.isDir !== false && !hasFileExtension(opfsPath)));
	if (!isFileMatch && !isDirMatch) return;

	autoCompileTargetFs = options?.fs;

	if (autoCompileInFlight) {
		autoCompileTrailing = true;
		return;
	}

	if (autoCompileTimer !== null) {
		clearTimeout(autoCompileTimer);
		autoCompileTimer = null;
	}
	autoCompilePending = true;
	const delay = Math.max(0, options?.delayMs ?? DEFAULT_AUTO_COMPILE_DELAY_MS);
	autoCompileTimer = setTimeout(() => {
		autoCompileTimer = null;
		autoCompilePending = false;
		void runAutoCompileLoop();
	}, delay);
}

export async function flushWorkspaceKbAutoCompile(): Promise<void> {
	while (
		autoCompileTimer !== null ||
		autoCompilePending ||
		autoCompileInFlight !== null
	) {
		if (autoCompileTimer !== null) {
			clearTimeout(autoCompileTimer);
			autoCompileTimer = null;
		}
		if (autoCompilePending) {
			autoCompilePending = false;
			await runAutoCompileLoop();
		} else if (autoCompileInFlight) {
			await autoCompileInFlight;
		}
	}
}

function clearPendingAutoCompileDebounce(): void {
	if (autoCompileTimer !== null) {
		clearTimeout(autoCompileTimer);
		autoCompileTimer = null;
	}
	autoCompilePending = false;
}

async function readUploadFileText(file: File): Promise<string> {
	if (typeof file.text === "function") {
		return file.text();
	}
	if (typeof file.arrayBuffer === "function") {
		return new TextDecoder().decode(await file.arrayBuffer());
	}
	return new Promise<string>((resolve, reject) => {
		const reader = new FileReader();
		reader.onload = () => resolve(String(reader.result ?? ""));
		reader.onerror = () => reject(reader.error ?? new Error("file_read_failed"));
		reader.readAsText(file);
	});
}

function sanitizeUploadFilename(rawName: string): string | null {
	if (!rawName || typeof rawName !== "string") return null;
	if (rawName.includes("..") || UNSAFE_FILENAME_RE.test(rawName)) {
		return null;
	}
	const base = rawName.split(/[\\/]/).pop()?.trim() ?? "";
	if (
		!base ||
		base === "." ||
		base === ".." ||
		base.startsWith(".") ||
		UNSAFE_FILENAME_RE.test(base)
	) {
		return null;
	}
	return base;
}

export async function importWebKnowledgeFiles(
	files: readonly File[],
	fs?: WebFs,
): Promise<{
	imported: string[];
	skipped: Array<{ name: string; reason: string }>;
	compiled: { scope: string; sources: number; cards: number };
}> {
	const webFs = fs ?? getWebFs();
	const imported: string[] = [];
	const skipped: Array<{ name: string; reason: string }> = [];

	for (const file of files) {
		const rawName = typeof file?.name === "string" ? file.name : "";
		const safeName = sanitizeUploadFilename(rawName);
		if (!safeName) {
			skipped.push({ name: rawName || "(unnamed)", reason: "invalid_name" });
			continue;
		}
		if (!isSupportedDocFile(safeName)) {
			skipped.push({ name: rawName, reason: "unsupported_extension" });
			continue;
		}
		if (file.size <= 0) {
			skipped.push({ name: rawName, reason: "empty_file" });
			continue;
		}
		if (file.size > MAX_KB_FILE_BYTES) {
			skipped.push({ name: rawName, reason: "file_too_large" });
			continue;
		}
		const relPath = `work/docs/${safeName}`;
		if (isSensitiveMemoryPath(relPath)) {
			skipped.push({ name: rawName, reason: "sensitive_path" });
			continue;
		}
		let text: string;
		try {
			text = await readUploadFileText(file);
		} catch {
			skipped.push({ name: rawName, reason: "read_failed" });
			continue;
		}
		const encoded = new TextEncoder().encode(text);
		if (encoded.byteLength <= 0) {
			skipped.push({ name: rawName, reason: "empty_file" });
			continue;
		}
		if (encoded.byteLength > MAX_KB_FILE_BYTES) {
			skipped.push({ name: rawName, reason: "file_too_large" });
			continue;
		}
		await webFs.writeBytes(`${ADK_ROOT}/${relPath}`, encoded);
		imported.push(relPath);
	}

	clearPendingAutoCompileDebounce();
	const scope = await resolveDefaultScope(webFs);
	const compiled = await compileWorkspaceKb({ scope }, webFs);
	emitKbUpdated(compiled);

	return { imported, skipped, compiled };
}

registerWebFsMutationListener((opfsPath, kind, fs) => {
	notifyWorkspaceKbMutation(opfsPath, {
		fs,
		isDir: kind === "remove_dir",
	});
});

async function scanDirectory(
	webFs: WebFs,
	relDir: string,
	depth: number,
	out: WorkspaceKbSource[],
): Promise<void> {
	if (
		depth > MAX_SCAN_DEPTH ||
		out.length >= MAX_KB_FILES ||
		isSensitiveMemoryPath(relDir)
	) {
		return;
	}
	let entries: string[];
	try {
		entries = (await webFs.listEntries?.(`${ADK_ROOT}/${relDir}`)) ?? [];
	} catch {
		return;
	}
	for (const entry of [...entries].sort()) {
		if (out.length >= MAX_KB_FILES) break;
		if (!entry || entry.startsWith(".")) continue;
		const relPath = `${relDir}/${entry}`;
		if (isSensitiveMemoryPath(relPath)) continue;
		const fullPath = `${ADK_ROOT}/${relPath}`;
		let bytes: Uint8Array | null = null;
		if (typeof webFs.readBytes === "function") {
			try {
				bytes = await webFs.readBytes(fullPath);
			} catch {
				bytes = null;
			}
		} else {
			try {
				const text = await webFs.readText(fullPath);
				bytes = text === null ? null : new TextEncoder().encode(text);
			} catch {
				bytes = null;
			}
		}
		if (bytes !== null) {
			if (isSupportedDocFile(entry) && bytes.byteLength <= MAX_KB_FILE_BYTES) {
				out.push({ path: relPath, bytes: bytes.byteLength });
			}
			continue;
		}
		await scanDirectory(webFs, relPath, depth + 1, out);
	}
}

export async function listWorkspaceKbSources(
	fs?: WebFs,
): Promise<WorkspaceKbSource[]> {
	const webFs = fs ?? getWebFs();
	const sources: WorkspaceKbSource[] = [];
	for (const root of SOURCE_ROOTS) {
		if (sources.length >= MAX_KB_FILES) break;
		await scanDirectory(webFs, root, 0, sources);
	}
	return sources;
}

function parsePersistedKb(raw: string): Kb | null {
	try {
		const parsed = JSON.parse(raw) as {
			version?: unknown;
			kb?: Partial<Kb>;
		};
		if (
			parsed?.version === 1 &&
			Array.isArray(parsed.kb?.cards) &&
			Array.isArray(parsed.kb?.entities) &&
			Array.isArray(parsed.kb?.relations)
		) {
			return parsed.kb as Kb;
		}
		return null;
	} catch {
		return null;
	}
}

export async function compileWorkspaceKb(
	options?: { scope?: string },
	fs?: WebFs,
): Promise<{ scope: string; sources: number; cards: number }> {
	const scope = validateScope(options?.scope);
	const webFs = fs ?? getWebFs();
	const scanned = await listWorkspaceKbSources(webFs);
	const inputs: SourceInput[] = [];
	for (const item of scanned) {
		if (isSensitiveMemoryPath(item.path)) continue;
		const rawText = await webFs.readText(`${ADK_ROOT}/${item.path}`);
		if (rawText === null || !rawText.trim()) continue;
		const text = maskMemorySecret(rawText);
		const title =
			text.match(/^#\s+(.+)/m)?.[1]?.trim() ||
			item.path.split("/").pop() ||
			item.path;
		inputs.push({
			kind: "text",
			uri: `opfs://${ADK_ROOT}/${item.path}`,
			title,
			text,
		});
	}

	const result = await compile(
		{ sources: inputs },
		{
			ingest: new IngestAdapter(),
			extract: new MarkdownExtractAdapter(),
			retrieval: new Bm25RetrievalAdapter(),
			store: new MemoryStoreAdapter(),
		},
	);

	await webFs.writeBytes(
		kbStoragePath(scope),
		JSON.stringify(
			{
				version: 1,
				scope,
				compiledAt: new Date().toISOString(),
				kb: result.kb,
			},
			null,
			2,
		),
	);

	return {
		scope,
		sources: inputs.length,
		cards: result.kb.cards.length,
	};
}

export async function searchWorkspaceKb(
	options: { query: string; scope?: string; limit?: number },
	fs?: WebFs,
): Promise<{ scope: string; totalCards: number; hits: WorkspaceKbHit[] }> {
	const scope = validateScope(options.scope);
	const query = typeof options.query === "string" ? options.query.trim() : "";
	const limit = Math.max(1, Math.min(50, Math.floor(options.limit ?? 8)));
	const webFs = fs ?? getWebFs();

	let raw = await webFs.readText(kbStoragePath(scope));
	let kb = raw ? parsePersistedKb(raw) : null;
	if (!kb) {
		await compileWorkspaceKb({ scope }, webFs);
		raw = await webFs.readText(kbStoragePath(scope));
		kb = raw ? parsePersistedKb(raw) : null;
	}
	if (!kb || !query) {
		return {
			scope,
			totalCards: kb?.cards.length ?? 0,
			hits: [],
		};
	}

	const service = await KnowledgeService.create(
		kb,
		new Bm25RetrievalAdapter(),
	);
	const rawHits = await service.search(query, limit);
	const hits: WorkspaceKbHit[] = rawHits.map((hit, idx) => {
		const matchedCard = kb.cards.find(
			(card) =>
				card.title === hit.title &&
				card.sourceUris.length === hit.sourceUris.length &&
				card.sourceUris.every((u, i) => u === hit.sourceUris[i]),
		);
		return {
			id: matchedCard?.id ?? `card-${idx}`,
			title: hit.title,
			snippet: hit.snippet,
			score: hit.score,
			sourceUris: hit.sourceUris,
		};
	});

	return {
		scope,
		totalCards: kb.cards.length,
		hits,
	};
}

export async function readWebKnowledgeConfig(fs?: WebFs): Promise<string> {
	const webFs = fs ?? getWebFs();
	const raw = await webFs.readText(WEB_KNOWLEDGE_CONFIG_PATH);
	if (raw && raw.trim()) {
		return raw;
	}
	return serializeKnowledgeConfig({
		version: 1,
		scope: DEFAULT_KB_SCOPE,
		sources: DEFAULT_WEB_KNOWLEDGE_SOURCES.map((s) => ({ ...s })),
	});
}

export async function writeWebKnowledgeConfig(
	json: string,
	fs?: WebFs,
): Promise<null> {
	if (typeof json !== "string" || !json.trim()) {
		throw new Error("invalid_knowledge_config");
	}
	let parsed: unknown;
	try {
		parsed = JSON.parse(json);
	} catch {
		throw new Error("invalid_knowledge_config");
	}
	if (
		!parsed ||
		typeof parsed !== "object" ||
		(parsed as { version?: unknown }).version !== 1 ||
		typeof (parsed as { scope?: unknown }).scope !== "string" ||
		!Array.isArray((parsed as { sources?: unknown }).sources)
	) {
		throw new Error("invalid_knowledge_config");
	}
	const config = parseKnowledgeConfig(json);
	validateScope(config.scope);
	const webFs = fs ?? getWebFs();
	await webFs.writeBytes(
		WEB_KNOWLEDGE_CONFIG_PATH,
		serializeKnowledgeConfig(config),
	);
	return null;
}

export async function readWebKnowledgeKb(
	scope?: string,
	fs?: WebFs,
): Promise<string> {
	const webFs = fs ?? getWebFs();
	let resolvedScope = scope;
	if (!resolvedScope) {
		const cfg = parseKnowledgeConfig(await readWebKnowledgeConfig(webFs));
		resolvedScope = cfg.scope || DEFAULT_KB_SCOPE;
	}
	const safe = validateScope(resolvedScope);
	return (await webFs.readText(kbStoragePath(safe))) ?? "";
}

export async function handleWebKnowledgeCommand(
	cmd: string,
	args: unknown,
	fs?: WebFs,
): Promise<unknown> {
	const webFs = fs ?? getWebFs();
	const data = (args ?? {}) as { json?: unknown; scope?: unknown };
	if (cmd === "read_naia_knowledge_config") {
		return readWebKnowledgeConfig(webFs);
	}
	if (cmd === "write_naia_knowledge_config") {
		if (typeof data.json !== "string") {
			throw new Error("invalid_knowledge_config");
		}
		return writeWebKnowledgeConfig(data.json, webFs);
	}
	if (cmd === "read_naia_knowledge_kb") {
		const scope =
			typeof data.scope === "string" && data.scope.trim()
				? data.scope.trim()
				: undefined;
		return readWebKnowledgeKb(scope, webFs);
	}
	if (cmd === "compile_knowledge") {
		let scope =
			typeof data.scope === "string" && data.scope.trim()
				? data.scope.trim()
				: undefined;
		if (!scope) {
			const cfg = parseKnowledgeConfig(await readWebKnowledgeConfig(webFs));
			scope = cfg.scope || DEFAULT_KB_SCOPE;
		}
		const result = await compileWorkspaceKb({ scope }, webFs);
		emitKbUpdated(result);
		return { ok: true, ...result };
	}
	throw new Error(`desktop_only:${cmd}`);
}
