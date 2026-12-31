import fs from "node:fs/promises";
import path from "node:path";
import zlib from "node:zlib";
import { maskSecrets } from "./memory-store.js";

const BLOCKED_PATH_SEGMENTS = new Set(["data-private", ".ssh", "keys"]);
const SKIP_WALK_DIRS = new Set(["node_modules", ".git", "dist"]);
const DEFAULT_MAX_FILE_BYTES = 10 * 1024 * 1024;
const DEFAULT_MAX_CHARS = 16_000;
const MIN_MAX_CHARS = 256;
const MAX_MAX_CHARS = 32_000;
const MAX_ZIP_ENTRIES = 256;
const MAX_ZIP_UNCOMPRESSED_XML_BYTES = 2 * 1024 * 1024;

const CRC32_TABLE = (() => {
	const table = new Uint32Array(256);
	for (let i = 0; i < 256; i++) {
		let c = i;
		for (let k = 0; k < 8; k++) {
			c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
		}
		table[i] = c >>> 0;
	}
	return table;
})();

export function computeCrc32(buf: Buffer): number {
	let crc = 0xffffffff;
	for (let i = 0; i < buf.length; i++) {
		crc = CRC32_TABLE[(crc ^ buf[i]) & 0xff] ^ (crc >>> 8);
	}
	return (crc ^ 0xffffffff) >>> 0;
}

export const SUPPORTED_DOC_EXTENSIONS = [
	".md",
	".txt",
	".json",
	".csv",
	".yaml",
	".yml",
	".docx",
	".hwpx",
] as const;

export type SupportedDocExtension = (typeof SUPPORTED_DOC_EXTENSIONS)[number];

const SUPPORTED_DOC_EXTENSION_SET = new Set<string>(SUPPORTED_DOC_EXTENSIONS);

export interface KbStoreOptions {
	workspaceAllow: string[];
}

export interface KbSearchResult {
	path: string;
	title: string;
	snippet: string;
	score: number;
}

export interface KbCompileResult {
	sources: string[];
	summary: string;
}

export interface AllowedDocumentDescriptor {
	rootIndex: number;
	relPath: string;
	ext: SupportedDocExtension;
	sizeBytes: number;
}

export interface KbReadDocOptions {
	maxChars?: number;
	maxFileBytes?: number;
}

export interface KbReadDocResult {
	path: string;
	format: string;
	content: string;
	totalChars: number;
	truncated: boolean;
}

function hasBlockedSegment(filePath: string): boolean {
	const normalized = filePath.replaceAll("\\", "/");
	const segments = normalized.split("/").filter(Boolean);
	return segments.some((seg) => BLOCKED_PATH_SEGMENTS.has(seg.toLowerCase()));
}

function isWithinRoot(targetRealPath: string, rootRealPath: string): boolean {
	const rel = path.relative(rootRealPath, targetRealPath);
	return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
}

function tokenize(text: string): string[] {
	return text
		.toLowerCase()
		.split(/[^\p{L}\p{N}_-]+/u)
		.filter((t) => t.length > 0);
}

function extractTitle(content: string, fallbackPath: string): string {
	const lines = content.split(/\r?\n/);
	for (const line of lines) {
		const trimmed = line.trim();
		if (trimmed.startsWith("#")) {
			return trimmed.replace(/^#+\s*/, "").trim();
		}
	}
	return path.basename(fallbackPath);
}

function extractSnippet(content: string, query: string): string {
	const clean = content.replace(/\r?\n/g, " ").replace(/\s+/g, " ").trim();
	if (!query) return clean.slice(0, 240);
	const idx = clean.toLowerCase().indexOf(query.toLowerCase());
	if (idx < 0) return clean.slice(0, 240);
	const start = Math.max(0, idx - 60);
	return clean.slice(start, start + 240);
}

interface ZipCentralEntry {
	name: string;
	flags: number;
	compressionMethod: number;
	crc32: number;
	compressedSize: number;
	uncompressedSize: number;
	localHeaderOffset: number;
}

function isUnsafeZipEntryName(name: string): boolean {
	if (!name || name.includes("\0") || name.includes("\\") || name.startsWith("/")) {
		return true;
	}
	const segments = name.split("/");
	return segments.some((seg) => seg === "..");
}

function parseZipCentralDirectory(buf: Buffer): ZipCentralEntry[] {
	if (buf.length < 22) {
		throw new Error("Invalid ZIP archive: file too small");
	}
	const minOffset = Math.max(0, buf.length - 22 - 65535);
	let eocdOffset = -1;
	for (let pos = buf.length - 22; pos >= minOffset; pos--) {
		if (buf.readUInt32LE(pos) === 0x06054b50) {
			const commentLen = buf.readUInt16LE(pos + 20);
			if (pos + 22 + commentLen === buf.length) {
				eocdOffset = pos;
				break;
			}
		}
	}
	if (eocdOffset < 0) {
		throw new Error("Invalid ZIP archive: EOCD record not found");
	}

	const diskNum = buf.readUInt16LE(eocdOffset + 4);
	const cdDisk = buf.readUInt16LE(eocdOffset + 6);
	const entryCount = buf.readUInt16LE(eocdOffset + 10);
	const cdSize = buf.readUInt32LE(eocdOffset + 12);
	const cdOffset = buf.readUInt32LE(eocdOffset + 16);

	if (
		diskNum === 0xffff ||
		cdDisk === 0xffff ||
		entryCount === 0xffff ||
		cdSize === 0xffffffff ||
		cdOffset === 0xffffffff
	) {
		throw new Error("Unsupported ZIP64 archive");
	}
	if (diskNum !== 0 || cdDisk !== 0) {
		throw new Error("Unsupported multi-disk ZIP archive");
	}
	if (entryCount > MAX_ZIP_ENTRIES) {
		throw new Error(`ZIP archive exceeds maximum entry limit (${MAX_ZIP_ENTRIES})`);
	}
	if (cdOffset + cdSize > eocdOffset) {
		throw new Error("Invalid ZIP archive: central directory out of bounds");
	}

	const entries: ZipCentralEntry[] = [];
	const cdEnd = cdOffset + cdSize;
	let offset = cdOffset;

	for (let i = 0; i < entryCount; i++) {
		if (offset + 46 > cdEnd) {
			throw new Error("Invalid ZIP archive: truncated central directory entry");
		}
		if (buf.readUInt32LE(offset) !== 0x02014b50) {
			throw new Error("Invalid ZIP archive: bad central directory signature");
		}
		const flags = buf.readUInt16LE(offset + 8);
		if ((flags & 0x01) !== 0) {
			throw new Error("Encrypted ZIP entries are not supported");
		}
		const compressionMethod = buf.readUInt16LE(offset + 10);
		const crc32 = buf.readUInt32LE(offset + 16);
		const compressedSize = buf.readUInt32LE(offset + 20);
		const uncompressedSize = buf.readUInt32LE(offset + 24);
		const fileNameLen = buf.readUInt16LE(offset + 28);
		const extraLen = buf.readUInt16LE(offset + 30);
		const commentLen = buf.readUInt16LE(offset + 32);
		const localHeaderOffset = buf.readUInt32LE(offset + 42);

		const nameStart = offset + 46;
		const nameEnd = nameStart + fileNameLen;
		if (nameEnd + extraLen + commentLen > cdEnd) {
			throw new Error("Invalid ZIP archive: central directory entry overflows bounds");
		}
		const name = buf.subarray(nameStart, nameEnd).toString("utf8");
		if (isUnsafeZipEntryName(name)) {
			throw new Error(`Unsafe ZIP entry path rejected: ${name}`);
		}

		entries.push({
			name,
			flags,
			compressionMethod,
			crc32,
			compressedSize,
			uncompressedSize,
			localHeaderOffset,
		});
		offset = nameEnd + extraLen + commentLen;
	}

	return entries;
}

function extractZipEntriesText(buf: Buffer, targetEntries: ZipCentralEntry[]): string[] {
	let remainingBudget = MAX_ZIP_UNCOMPRESSED_XML_BYTES;
	const texts: string[] = [];

	for (const entry of targetEntries) {
		if (entry.localHeaderOffset + 30 > buf.length) {
			throw new Error("Invalid ZIP archive: local file header out of bounds");
		}
		if (buf.readUInt32LE(entry.localHeaderOffset) !== 0x04034b50) {
			throw new Error("Invalid ZIP archive: bad local file header signature");
		}
		const localFlags = buf.readUInt16LE(entry.localHeaderOffset + 6);
		if ((localFlags & 0x01) !== 0) {
			throw new Error("Encrypted ZIP entries are not supported");
		}
		const localNameLen = buf.readUInt16LE(entry.localHeaderOffset + 26);
		const localExtraLen = buf.readUInt16LE(entry.localHeaderOffset + 28);
		const dataStart = entry.localHeaderOffset + 30 + localNameLen + localExtraLen;
		const dataEnd = dataStart + entry.compressedSize;
		if (dataEnd > buf.length) {
			throw new Error("Invalid ZIP archive: entry payload out of bounds");
		}

		const compressed = buf.subarray(dataStart, dataEnd);
		let uncompressed: Buffer;
		if (entry.compressionMethod === 0) {
			if (compressed.length > remainingBudget) {
				throw new Error("ZIP XML content exceeds 2 MiB uncompressed limit");
			}
			uncompressed = compressed;
		} else if (entry.compressionMethod === 8) {
			try {
				uncompressed = zlib.inflateRawSync(compressed, { maxOutputLength: remainingBudget });
			} catch (err) {
				const code = (err as NodeJS.ErrnoException)?.code;
				if (code === "ERR_BUFFER_TOO_LARGE") {
					throw new Error("ZIP XML content exceeds 2 MiB uncompressed limit");
				}
				throw new Error(
					`Failed to decompress ZIP entry "${entry.name}": ${err instanceof Error ? err.message : String(err)}`,
				);
			}
		} else {
			throw new Error(`Unsupported ZIP compression method: ${entry.compressionMethod}`);
		}

		const actualCrc32 = computeCrc32(uncompressed);
		if (actualCrc32 !== entry.crc32) {
			throw new Error(
				`ZIP entry "${entry.name}" failed CRC-32 integrity check (expected 0x${entry.crc32.toString(16).padStart(8, "0")}, got 0x${actualCrc32.toString(16).padStart(8, "0")})`,
			);
		}

		remainingBudget -= uncompressed.length;
		texts.push(uncompressed.toString("utf8"));
	}

	return texts;
}

function decodeXmlEntities(text: string): string {
	return text
		.replace(/&#x([0-9a-fA-F]+);/g, (full, hex: string) => {
			const cp = Number.parseInt(hex, 16);
			if (!Number.isInteger(cp) || cp < 0 || cp > 0x10ffff) return full;
			try {
				return String.fromCodePoint(cp);
			} catch {
				return full;
			}
		})
		.replace(/&#(\d+);/g, (full, dec: string) => {
			const cp = Number.parseInt(dec, 10);
			if (!Number.isInteger(cp) || cp < 0 || cp > 0x10ffff) return full;
			try {
				return String.fromCodePoint(cp);
			} catch {
				return full;
			}
		})
		.replace(/&lt;/g, "<")
		.replace(/&gt;/g, ">")
		.replace(/&quot;/g, '"')
		.replace(/&apos;/g, "'")
		.replace(/&amp;/g, "&");
}

function xmlToPlainText(xml: string): string {
	const withBreaks = xml
		.replace(/(<\/w:p>|<\/hp:p>|<\/p>|<w:br\s*\/?>|<hp:lineBreak\s*\/?>)/gi, "\n")
		.replace(/<w:tab\s*\/?>/gi, "\t")
		.replace(/<[^>]+>/g, "");
	const decoded = decodeXmlEntities(withBreaks);
	return decoded
		.replace(/\r\n/g, "\n")
		.split("\n")
		.map((line) => line.replace(/[ \t]+$/g, ""))
		.join("\n")
		.replace(/\n{3,}/g, "\n\n")
		.trim();
}

function extractDocxText(buf: Buffer): string {
	const entries = parseZipCentralDirectory(buf);
	const docEntry = entries.find((e) => e.name === "word/document.xml");
	if (!docEntry) {
		throw new Error("Invalid .docx archive: word/document.xml not found");
	}
	const [xml] = extractZipEntriesText(buf, [docEntry]);
	return xmlToPlainText(xml);
}

function extractHwpxText(buf: Buffer): string {
	const entries = parseZipCentralDirectory(buf);
	const sectionEntries = entries
		.filter((e) => /^Contents\/section\d+\.xml$/i.test(e.name))
		.sort((a, b) => {
			const numA = Number.parseInt(/section(\d+)\.xml$/i.exec(a.name)?.[1] ?? "0", 10);
			const numB = Number.parseInt(/section(\d+)\.xml$/i.exec(b.name)?.[1] ?? "0", 10);
			return numA - numB || a.name.localeCompare(b.name);
		});
	if (sectionEntries.length === 0) {
		throw new Error("Invalid .hwpx archive: Contents/section*.xml not found");
	}
	const xmlParts = extractZipEntriesText(buf, sectionEntries);
	return xmlParts
		.map((xml) => xmlToPlainText(xml))
		.filter((part) => part.length > 0)
		.join("\n\n");
}

export class KbStore {
	private readonly workspaceAllow: string[];

	constructor(options: KbStoreOptions) {
		this.workspaceAllow = options.workspaceAllow ?? [];
	}

	private async resolveAllowedRoots(): Promise<string[]> {
		const roots: string[] = [];
		for (const root of this.workspaceAllow) {
			try {
				const real = await fs.realpath(root);
				roots.push(real);
			} catch {
				// Ignore non-existent allow root
			}
		}
		return roots;
	}

	async assertAllowedMarkdownPath(targetPath: string, cachedRoots?: string[]): Promise<string> {
		if (!targetPath || typeof targetPath !== "string") {
			throw new Error("Invalid markdown path");
		}
		if (hasBlockedSegment(targetPath)) {
			throw new Error(`Access blocked for sensitive path: ${targetPath}`);
		}
		const roots = cachedRoots ?? (await this.resolveAllowedRoots());
		if (roots.length === 0) {
			throw new Error("No allowed workspace roots configured");
		}

		const realTarget = await fs.realpath(targetPath);
		if (hasBlockedSegment(realTarget)) {
			throw new Error(`Access blocked for sensitive resolved path: ${realTarget}`);
		}
		if (!realTarget.toLowerCase().endsWith(".md")) {
			throw new Error(`Only .md documents are allowed: ${realTarget}`);
		}

		const allowed = roots.some((root) => isWithinRoot(realTarget, root));
		if (!allowed) {
			throw new Error(`Path escapes allowed workspace roots: ${targetPath}`);
		}
		return realTarget;
	}

	async assertAllowedDocPath(targetPath: string, cachedRoots?: string[]): Promise<string> {
		if (!targetPath || typeof targetPath !== "string") {
			throw new Error("Invalid document path");
		}
		if (hasBlockedSegment(targetPath)) {
			throw new Error(`Access blocked for sensitive path: ${targetPath}`);
		}
		const roots = cachedRoots ?? (await this.resolveAllowedRoots());
		if (roots.length === 0) {
			throw new Error("No allowed workspace roots configured");
		}

		const realTarget = await fs.realpath(targetPath);
		if (hasBlockedSegment(realTarget)) {
			throw new Error(`Access blocked for sensitive resolved path: ${realTarget}`);
		}
		const ext = path.extname(realTarget).toLowerCase();
		if (!SUPPORTED_DOC_EXTENSION_SET.has(ext)) {
			throw new Error(
				`Unsupported document extension "${ext}": allowed ${SUPPORTED_DOC_EXTENSIONS.join(", ")}`,
			);
		}

		const allowed = roots.some((root) => isWithinRoot(realTarget, root));
		if (!allowed) {
			throw new Error(`Path escapes allowed workspace roots: ${targetPath}`);
		}
		return realTarget;
	}

	async resolveAllowedDocByRelative(rootIndex: number, relPath: string): Promise<string> {
		if (!Number.isInteger(rootIndex) || rootIndex < 0) {
			throw new Error(`Invalid KB root index: ${rootIndex}`);
		}
		if (
			typeof relPath !== "string" ||
			relPath.length === 0 ||
			relPath.includes("\0") ||
			relPath.startsWith("/") ||
			relPath.startsWith("\\")
		) {
			throw new Error("Invalid KB relative path");
		}
		const normalizedRel = relPath.replaceAll("\\", "/");
		if (normalizedRel.split("/").some((seg) => seg === ".." || seg === "")) {
			throw new Error(`Unsafe KB relative path: ${relPath}`);
		}
		if (hasBlockedSegment(normalizedRel)) {
			throw new Error(`Access blocked for sensitive path: ${relPath}`);
		}

		const roots = await this.resolveAllowedRoots();
		if (rootIndex >= roots.length) {
			throw new Error(`KB root index out of range: ${rootIndex}`);
		}
		const root = roots[rootIndex];
		const candidate = path.resolve(root, normalizedRel);
		return this.assertAllowedDocPath(candidate, [root]);
	}

	async listAllowedDocuments(limit = 50): Promise<AllowedDocumentDescriptor[]> {
		const clampedLimit = Math.max(1, Math.min(200, Math.floor(limit)));
		const roots = await this.resolveAllowedRoots();
		const descriptors: AllowedDocumentDescriptor[] = [];
		const seenFiles = new Set<string>();

		for (let rootIndex = 0; rootIndex < roots.length; rootIndex++) {
			if (descriptors.length >= clampedLimit) break;
			const root = roots[rootIndex];
			const visitedDirs = new Set<string>();

			const walk = async (dir: string): Promise<void> => {
				if (descriptors.length >= clampedLimit) return;
				if (hasBlockedSegment(dir)) return;
				let realDir: string;
				try {
					realDir = await fs.realpath(dir);
				} catch {
					return;
				}
				if (hasBlockedSegment(realDir) || !isWithinRoot(realDir, root)) return;
				if (visitedDirs.has(realDir)) return;
				visitedDirs.add(realDir);

				let entries;
				try {
					entries = await fs.readdir(realDir, { withFileTypes: true });
				} catch {
					return;
				}
				entries.sort((a, b) => a.name.localeCompare(b.name));

				for (const entry of entries) {
					if (descriptors.length >= clampedLimit) return;
					const nameLower = entry.name.toLowerCase();
					if (BLOCKED_PATH_SEGMENTS.has(nameLower) || SKIP_WALK_DIRS.has(nameLower)) {
						continue;
					}
					const fullPath = path.join(realDir, entry.name);
					if (entry.isDirectory()) {
						await walk(fullPath);
					} else if (entry.isFile() || entry.isSymbolicLink()) {
						const ext = path.extname(nameLower);
						if (!SUPPORTED_DOC_EXTENSION_SET.has(ext)) continue;
						try {
							const safeReal = await this.assertAllowedDocPath(fullPath, [root]);
							if (seenFiles.has(safeReal)) continue;
							const stat = await fs.stat(safeReal);
							if (!stat.isFile()) continue;
							seenFiles.add(safeReal);
							descriptors.push({
								rootIndex,
								relPath: path.relative(root, safeReal).replaceAll("\\", "/"),
								ext: ext as SupportedDocExtension,
								sizeBytes: stat.size,
							});
						} catch {
							// Blocked or escaped symlink; skip silently during discovery
						}
					}
				}
			};

			await walk(root);
		}

		descriptors.sort((a, b) => a.rootIndex - b.rootIndex || a.relPath.localeCompare(b.relPath));
		return descriptors.slice(0, clampedLimit);
	}

	async readDocument(targetPath: string, options: KbReadDocOptions = {}): Promise<KbReadDocResult> {
		const safeReal = await this.assertAllowedDocPath(targetPath);
		const ext = path.extname(safeReal).toLowerCase() as SupportedDocExtension;
		const maxFileBytes =
			typeof options.maxFileBytes === "number" && Number.isFinite(options.maxFileBytes)
				? Math.max(1, Math.floor(options.maxFileBytes))
				: DEFAULT_MAX_FILE_BYTES;
		const maxChars = Math.max(
			MIN_MAX_CHARS,
			Math.min(MAX_MAX_CHARS, Math.floor(options.maxChars ?? DEFAULT_MAX_CHARS)),
		);

		const stat = await fs.stat(safeReal);
		if (!stat.isFile()) {
			throw new Error(`Target path is not a regular file: ${safeReal}`);
		}
		if (stat.size > maxFileBytes) {
			throw new Error(
				`Document exceeds maximum allowed file size (${stat.size} > ${maxFileBytes} bytes)`,
			);
		}

		let rawText: string;
		if (ext === ".docx") {
			const buf = await fs.readFile(safeReal);
			rawText = extractDocxText(buf);
		} else if (ext === ".hwpx") {
			const buf = await fs.readFile(safeReal);
			rawText = extractHwpxText(buf);
		} else {
			rawText = await fs.readFile(safeReal, "utf8");
		}

		const masked = maskSecrets(rawText);
		const codePoints = Array.from(masked);
		const totalChars = codePoints.length;
		const truncated = totalChars > maxChars;
		const content = truncated ? codePoints.slice(0, maxChars).join("") : masked;

		return {
			path: safeReal,
			format: ext.slice(1),
			content,
			totalChars,
			truncated,
		};
	}

	private async collectAllowedMarkdownFiles(): Promise<string[]> {
		const roots = await this.resolveAllowedRoots();
		const results: string[] = [];
		const visitedDirs = new Set<string>();

		const walk = async (dir: string): Promise<void> => {
			if (hasBlockedSegment(dir)) return;
			let realDir: string;
			try {
				realDir = await fs.realpath(dir);
			} catch {
				return;
			}
			if (hasBlockedSegment(realDir)) return;
			if (!roots.some((root) => isWithinRoot(realDir, root))) return;
			if (visitedDirs.has(realDir)) return;
			visitedDirs.add(realDir);

			let entries;
			try {
				entries = await fs.readdir(realDir, { withFileTypes: true });
			} catch {
				return;
			}

			for (const entry of entries) {
				const nameLower = entry.name.toLowerCase();
				if (BLOCKED_PATH_SEGMENTS.has(nameLower) || SKIP_WALK_DIRS.has(nameLower)) {
					continue;
				}
				const fullPath = path.join(realDir, entry.name);
				if (entry.isDirectory()) {
					await walk(fullPath);
				} else if (entry.isFile() || entry.isSymbolicLink()) {
					if (!nameLower.endsWith(".md")) continue;
					try {
						const safeReal = await this.assertAllowedMarkdownPath(fullPath, roots);
						if (!results.includes(safeReal)) {
							results.push(safeReal);
						}
					} catch {
						// Blocked or escaped symlink; skip silently during discovery
					}
				}
			}
		};

		for (const root of roots) {
			await walk(root);
		}
		return results;
	}

	async search(input: { query: string; limit?: number }): Promise<KbSearchResult[]> {
		const query = (input.query ?? "").trim();
		const limit = Math.max(1, Math.min(50, input.limit ?? 10));
		const files = await this.collectAllowedMarkdownFiles();
		const queryLower = query.toLowerCase();
		const queryTokens = tokenize(query);

		const results: KbSearchResult[] = [];
		for (const filePath of files) {
			let content: string;
			try {
				content = await fs.readFile(filePath, "utf8");
			} catch {
				continue;
			}
			const lower = content.toLowerCase();
			let score = 0;
			if (queryTokens.length === 0) {
				score = 1;
			} else {
				if (lower.includes(queryLower)) score += 3;
				const docTokens = new Set(tokenize(content));
				for (const qt of queryTokens) {
					if (docTokens.has(qt)) score += 2;
					else if (lower.includes(qt)) score += 1;
				}
			}

			if (score > 0) {
				results.push({
					path: filePath,
					title: extractTitle(content, filePath),
					snippet: extractSnippet(content, query),
					score,
				});
			}
		}

		results.sort((a, b) => b.score - a.score || a.path.localeCompare(b.path));
		return results.slice(0, limit);
	}

	async compile(input: { query?: string; paths?: string[]; limit?: number }): Promise<KbCompileResult> {
		const roots = await this.resolveAllowedRoots();
		const targetPaths: string[] = [];

		if (Array.isArray(input.paths) && input.paths.length > 0) {
			for (const p of input.paths) {
				const safeReal = await this.assertAllowedMarkdownPath(p, roots);
				targetPaths.push(safeReal);
			}
		} else {
			const hits = await this.search({
				query: input.query ?? "",
				limit: input.limit ?? 5,
			});
			for (const h of hits) {
				targetPaths.push(h.path);
			}
		}

		const sections: string[] = [];
		for (const filePath of targetPaths) {
			const content = await fs.readFile(filePath, "utf8");
			const title = extractTitle(content, filePath);
			const bullets = content
				.split(/\r?\n/)
				.map((l) => l.trim())
				.filter((l) => l.length > 0 && !l.startsWith("#"))
				.slice(0, 6);
			sections.push(`## ${title}\nSource: ${filePath}\n${bullets.join("\n")}`);
		}

		return {
			sources: targetPaths,
			summary: sections.join("\n\n"),
		};
	}
}
