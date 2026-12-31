import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { maskSecrets } from "./memory-store.js";

const BLOCKED_PATH_SEGMENTS = new Set(["data-private", ".ssh", "keys"]);
const SKIP_WALK_DIRS = new Set(["node_modules", ".git", "dist"]);
const DEFAULT_MAX_DEPTH = 6;
const DEFAULT_MAX_SKILLS = 512;
const DEFAULT_MAX_BODY_BYTES = 64 * 1024;
const MAX_SCAN_HEAD_BYTES = 16 * 1024;
const MAX_SCAN_HASH_BYTES = 1 * 1024 * 1024;
const MAX_LOAD_HASH_BYTES = 10 * 1024 * 1024;
const HASH_CHUNK_BYTES = 64 * 1024;

export type SkillTrustLevel = "official" | "workspace" | "external";

export type SkillExecutionPolicy =
	| "auto_allowed"
	| "manual_invocation_only"
	| "external_approval_required";

export interface SkillRootConfig {
	dir: string;
	trustLevel: SkillTrustLevel;
}

export interface SkillIndexEntry {
	version: 1;
	id: string;
	name: string;
	description: string;
	triggers: string[];
	tags: string[];
	trustLevel: SkillTrustLevel;
	disableModelInvocation: boolean;
	executionPolicy: SkillExecutionPolicy;
	sha256: string | null;
	relPath: string;
	bodyBytes: number;
}

export interface SkillSearchInput {
	query: string;
	topK?: number;
	trustLevels?: SkillTrustLevel[];
}

export interface SkillSearchResult {
	entry: SkillIndexEntry;
	score: number;
}

export interface SkillSearchResponse {
	results: SkillSearchResult[];
	totalIndexed: number;
	totalBodyBytes: number;
	returnedMetadataBytes: number;
	estimatedBodyBytesSaved: number;
}

export interface SkillLoadInput {
	id: string;
	allowExternal?: boolean;
	allowManualOnly?: boolean;
	expectedSha256?: string;
}

export interface SkillLoadResult {
	ok: boolean;
	blocked: boolean;
	reason?: "external_skill_requires_approval" | "disable_model_invocation";
	entry: SkillIndexEntry;
	content?: string;
	truncated?: boolean;
}

export interface SkillRouterOptions {
	skillRoots?: SkillRootConfig[];
	maxDepth?: number;
	maxSkills?: number;
	maxBodyBytes?: number;
}

interface InternalSkillRecord {
	entry: SkillIndexEntry;
	rootReal: string;
	fileReal: string;
}

const TRUST_PRIORITY: Record<SkillTrustLevel, number> = {
	official: 3,
	workspace: 2,
	external: 1,
};

const TRUST_BOOST: Record<SkillTrustLevel, number> = {
	official: 1.5,
	workspace: 0.75,
	external: 0,
};

const VALID_TRUST_LEVELS = new Set<SkillTrustLevel>(["official", "workspace", "external"]);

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

function stripYamlScalarValue(rawVal: string): string {
	const trimmed = rawVal.trim();
	if (!trimmed) return "";

	if (trimmed.startsWith('"')) {
		let out = "";
		for (let i = 1; i < trimmed.length; i += 1) {
			const ch = trimmed[i];
			if (ch === "\\" && i + 1 < trimmed.length) {
				out += trimmed[i + 1];
				i += 1;
				continue;
			}
			if (ch === '"') {
				return out.trim();
			}
			out += ch;
		}
		return out.trim();
	}

	if (trimmed.startsWith("'")) {
		let out = "";
		for (let i = 1; i < trimmed.length; i += 1) {
			const ch = trimmed[i];
			if (ch === "'") {
				if (trimmed[i + 1] === "'") {
					out += "'";
					i += 1;
					continue;
				}
				return out.trim();
			}
			out += ch;
		}
		return out.trim();
	}

	return trimmed.replace(/(?:^|\s+)#.*$/, "").trim();
}

function parseInlineList(raw: string): string[] {
	const trimmed = raw.trim();
	if (trimmed.startsWith("[")) {
		let quote: '"' | "'" | null = null;
		let closeIdx = -1;
		for (let i = 1; i < trimmed.length; i += 1) {
			const ch = trimmed[i];
			if (quote === '"') {
				if (ch === "\\" && i + 1 < trimmed.length) {
					i += 1;
					continue;
				}
				if (ch === '"') quote = null;
			} else if (quote === "'") {
				if (ch === "'") {
					if (trimmed[i + 1] === "'") {
						i += 1;
						continue;
					}
					quote = null;
				}
			} else if (ch === '"' || ch === "'") {
				quote = ch;
			} else if (ch === "]") {
				closeIdx = i;
				break;
			}
		}
		if (closeIdx !== -1) {
			const inner = trimmed.slice(1, closeIdx).trim();
			if (!inner) return [];
			return inner
				.split(",")
				.map((item) => stripYamlScalarValue(item))
				.filter((item) => item.length > 0);
		}
	}
	const single = stripYamlScalarValue(trimmed);
	return single ? [single] : [];
}

interface ParsedSkillMetadata {
	name: string;
	description: string;
	triggers: string[];
	tags: string[];
	disableModelInvocation: boolean;
}

interface ParseSkillMetadataOptions {
	truncated?: boolean;
	incompleteFrontmatter?: boolean;
}

function parseSkillMetadata(
	rawText: string,
	fallbackDirName: string,
	trustLevel: SkillTrustLevel,
	options?: ParseSkillMetadataOptions,
): ParsedSkillMetadata {
	let body = rawText;
	let fmName = "";
	let fmDescription = "";
	const fmTriggers: string[] = [];
	const fmTags: string[] = [];
	let disableModelInvocation = false;

	const startsWithFrontmatter = /^---\r?\n/.test(rawText);
	const fmMatch = /^---\r?\n(?:([\s\S]*?)\r?\n)?---(\r?\n|$)/.exec(rawText);
	const hasClosingDelimiter = Boolean(fmMatch) && !(options?.truncated && fmMatch?.[2] === "");
	const incompleteFrontmatter =
		Boolean(options?.incompleteFrontmatter) || (startsWithFrontmatter && !hasClosingDelimiter);

	// Fail-closed boundary: if a file opens YAML frontmatter ("---") whose closing delimiter
	// is missing or truncated past the scan limit, force manual-only and empty description
	// without inspecting any body lines.
	if (incompleteFrontmatter) {
		return {
			name: maskSecrets(fallbackDirName || "skill"),
			description: "",
			triggers: [],
			tags: [],
			disableModelInvocation: true,
		};
	}

	if (fmMatch) {
		const fmBlock = fmMatch[1] ?? "";
		body = rawText.slice(fmMatch[0].length);
		const lines = fmBlock.split(/\r?\n/);
		let activeListKey: "triggers" | "tags" | null = null;

		for (const line of lines) {
			const trimmed = line.trim();
			if (!trimmed || trimmed.startsWith("#")) continue;

			if (activeListKey && /^-\s+/.test(trimmed)) {
				const item = stripYamlScalarValue(trimmed.replace(/^-\s+/, ""));
				if (item) {
					if (activeListKey === "triggers") fmTriggers.push(item);
					else fmTags.push(item);
				}
				continue;
			}

			const kvMatch = /^([a-zA-Z0-9_-]+)\s*:\s*(.*)$/.exec(trimmed);
			if (!kvMatch) {
				activeListKey = null;
				continue;
			}

			const key = kvMatch[1].toLowerCase();
			const val = kvMatch[2].trim();
			if (key === "name") {
				fmName = stripYamlScalarValue(val);
				activeListKey = null;
			} else if (key === "description") {
				fmDescription = stripYamlScalarValue(val);
				activeListKey = null;
			} else if (key === "disable-model-invocation" || key === "disable_model_invocation") {
				disableModelInvocation = stripYamlScalarValue(val).toLowerCase() === "true";
				activeListKey = null;
			} else if (key === "triggers" || key === "tags") {
				const valNoLeadingComment = val.startsWith("#") ? "" : val;
				if (valNoLeadingComment.length > 0) {
					const items = parseInlineList(valNoLeadingComment);
					if (key === "triggers") fmTriggers.push(...items);
					else fmTags.push(...items);
					activeListKey = null;
				} else {
					activeListKey = key;
				}
			} else {
				activeListKey = null;
			}
		}
	}

	const triggers = Array.from(new Set(fmTriggers.map((t) => maskSecrets(t)))).filter(Boolean);
	const tags = Array.from(new Set(fmTags.map((t) => maskSecrets(t)))).filter(Boolean);

	// Fail-closed boundary: for external skills OR disable-model-invocation skills,
	// parse YAML frontmatter ONLY. Never scan or copy body headings or paragraphs
	// into name/description so search(), blocked load(), and resource previews
	// never leak restricted body text.
	if (trustLevel === "external" || disableModelInvocation) {
		const name = maskSecrets(fmName || fallbackDirName || "skill");
		const description = maskSecrets(fmDescription.trim());
		return { name, description, triggers, tags, disableModelInvocation };
	}

	const bodyLines = body.split(/\r?\n/);
	let headingName = "";
	const paragraphLines: string[] = [];
	let collectingParagraph = false;

	for (const line of bodyLines) {
		const trimmed = line.trim();
		if (!headingName && /^#\s+/.test(trimmed)) {
			headingName = trimmed.replace(/^#+\s*/, "").trim();
			continue;
		}
		if (!trimmed) {
			if (collectingParagraph) break;
			continue;
		}
		if (trimmed.startsWith("#")) {
			if (collectingParagraph) break;
			continue;
		}
		collectingParagraph = true;
		paragraphLines.push(trimmed);
	}

	const name = maskSecrets(fmName || headingName || fallbackDirName || "skill");
	const rawDesc = fmDescription || paragraphLines.join(" ").slice(0, 240);
	const description = maskSecrets(rawDesc.trim());

	return { name, description, triggers, tags, disableModelInvocation };
}

function toSkillSlug(candidate: string): string {
	let slug = candidate
		.toLowerCase()
		.replace(/[^a-z0-9_-]+/g, "-")
		.replace(/-+/g, "-")
		.replace(/^[^a-z0-9]+/, "")
		.replace(/[-_]+$/, "");

	if (!slug) {
		slug = "skill";
	}
	if (slug.length > 64) {
		slug = slug.slice(0, 64).replace(/[-_]+$/, "") || "skill";
	}
	return slug;
}

function allocateUniqueId(baseSlug: string, usedIds: Set<string>): string {
	if (!usedIds.has(baseSlug)) {
		usedIds.add(baseSlug);
		return baseSlug;
	}
	let suffix = 2;
	for (;;) {
		const suffixStr = `-${suffix}`;
		const maxPrefix = Math.max(1, 64 - suffixStr.length);
		const candidate = `${baseSlug.slice(0, maxPrefix)}${suffixStr}`;
		if (!usedIds.has(candidate)) {
			usedIds.add(candidate);
			return candidate;
		}
		suffix += 1;
	}
}

function truncateUtf8ByCodePoints(text: string, maxBytes: number): { text: string; truncated: boolean } {
	if (Buffer.byteLength(text, "utf8") <= maxBytes) {
		return { text, truncated: false };
	}
	const codePoints = Array.from(text);
	let byteCount = 0;
	let endIdx = 0;
	for (let i = 0; i < codePoints.length; i++) {
		const cpBytes = Buffer.byteLength(codePoints[i], "utf8");
		if (byteCount + cpBytes > maxBytes) break;
		byteCount += cpBytes;
		endIdx = i + 1;
	}
	return { text: codePoints.slice(0, endIdx).join(""), truncated: true };
}

function trimIncompleteTrailingUtf8(buf: Buffer): Buffer {
	if (buf.length === 0) return buf;
	let i = buf.length - 1;
	// Walk back over UTF-8 continuation bytes (10xxxxxx), at most 3 bytes
	while (i >= 0 && i >= buf.length - 4 && (buf[i] & 0xc0) === 0x80) {
		i -= 1;
	}
	if (i < 0) return buf.subarray(0, 0);
	const lead = buf[i];
	let expectedLen = 1;
	if ((lead & 0x80) === 0x00) expectedLen = 1;
	else if ((lead & 0xe0) === 0xc0) expectedLen = 2;
	else if ((lead & 0xf0) === 0xe0) expectedLen = 3;
	else if ((lead & 0xf8) === 0xf0) expectedLen = 4;
	else return buf.subarray(0, i);

	const actualLen = buf.length - i;
	return actualLen < expectedLen ? buf.subarray(0, i) : buf;
}

async function computeFileSha256(filePath: string, maxBytes: number): Promise<string | null> {
	const fh = await fs.open(filePath, "r");
	try {
		const hash = crypto.createHash("sha256");
		const chunk = Buffer.allocUnsafe(HASH_CHUNK_BYTES);
		let total = 0;
		for (;;) {
			const remaining = maxBytes - total + 1;
			if (remaining <= 0) return null;
			const toRead = Math.min(chunk.length, remaining);
			const { bytesRead } = await fh.read(chunk, 0, toRead, total);
			if (bytesRead === 0) break;
			total += bytesRead;
			if (total > maxBytes) return null;
			hash.update(chunk.subarray(0, bytesRead));
		}
		return hash.digest("hex");
	} finally {
		await fh.close();
	}
}

async function readUpToBytes(filePath: string, maxBytes: number): Promise<{ buf: Buffer; exceeded: boolean }> {
	const handle = await fs.open(filePath, "r");
	try {
		const buf = Buffer.alloc(maxBytes + 1);
		let total = 0;
		while (total < buf.length) {
			const { bytesRead } = await handle.read(buf, total, buf.length - total, total);
			if (bytesRead === 0) break;
			total += bytesRead;
		}
		const exceeded = total > maxBytes;
		const sliced = buf.subarray(0, exceeded ? maxBytes : total);
		return {
			buf: exceeded ? trimIncompleteTrailingUtf8(sliced) : sliced,
			exceeded,
		};
	} finally {
		await handle.close();
	}
}

async function readFrontmatterHeaderOnly(
	filePath: string,
	maxHeaderBytes = 4096,
): Promise<{ text: string; incompleteFrontmatter: boolean }> {
	const fh = await fs.open(filePath, "r");
	try {
		const oneByte = Buffer.allocUnsafe(1);
		let pos = 0;

		const readByte = async (): Promise<number> => {
			if (pos >= maxHeaderBytes) return -1;
			const { bytesRead } = await fh.read(oneByte, 0, 1, pos);
			if (bytesRead === 0) return -1;
			pos += 1;
			return oneByte[0];
		};

		// Step 1: Match opening delimiter line ("---\n" or "---\r\n") strictly 1 byte at a time
		const headerBytes: number[] = [];
		for (let i = 0; i < 3; i += 1) {
			const b = await readByte();
			if (b !== 0x2d) return { text: "", incompleteFrontmatter: false };
			headerBytes.push(b);
		}

		const b3 = await readByte();
		if (b3 === 0x0a) {
			headerBytes.push(b3);
		} else if (b3 === 0x0d) {
			headerBytes.push(b3);
			const b4 = await readByte();
			if (b4 !== 0x0a) return { text: "", incompleteFrontmatter: false };
			headerBytes.push(b4);
		} else {
			return { text: "", incompleteFrontmatter: false };
		}

		// Step 2: Read line-by-line until closing "---" line, stopping on its '\n' so 0 body bytes are read
		let currentLine: number[] = [];
		while (headerBytes.length < maxHeaderBytes) {
			const b = await readByte();
			if (b === -1) {
				if (Buffer.from(currentLine).toString("utf8").replace(/\r$/, "") === "---") {
					return {
						text: Buffer.from(headerBytes).toString("utf8"),
						incompleteFrontmatter: false,
					};
				}
				return { text: "", incompleteFrontmatter: true };
			}

			headerBytes.push(b);
			currentLine.push(b);

			if (b === 0x0a) {
				if (Buffer.from(currentLine).toString("utf8").replace(/\r?\n$/, "") === "---") {
					return {
						text: Buffer.from(headerBytes).toString("utf8"),
						incompleteFrontmatter: false,
					};
				}
				currentLine = [];
			}
		}

		return { text: "", incompleteFrontmatter: true };
	} finally {
		await fh.close();
	}
}

export class SkillRouter {
	private readonly skillRoots: SkillRootConfig[];
	private readonly maxDepth: number;
	private readonly maxSkills: number;
	private readonly maxBodyBytes: number;

	constructor(options: SkillRouterOptions = {}) {
		this.skillRoots = Array.isArray(options.skillRoots)
			? options.skillRoots.filter(
					(r): r is SkillRootConfig =>
						typeof r?.dir === "string" &&
						r.dir.trim().length > 0 &&
						VALID_TRUST_LEVELS.has(r.trustLevel),
				)
			: [];
		this.maxDepth = Math.max(1, Math.min(16, options.maxDepth ?? DEFAULT_MAX_DEPTH));
		this.maxSkills = Math.max(1, Math.min(2048, options.maxSkills ?? DEFAULT_MAX_SKILLS));
		this.maxBodyBytes = Math.max(256, options.maxBodyBytes ?? DEFAULT_MAX_BODY_BYTES);
	}

	private async scanIndex(): Promise<InternalSkillRecord[]> {
		const orderedRoots = this.skillRoots
			.map((root, idx) => ({ root, idx }))
			.sort((a, b) => {
				const diff = TRUST_PRIORITY[b.root.trustLevel] - TRUST_PRIORITY[a.root.trustLevel];
				return diff !== 0 ? diff : a.idx - b.idx;
			})
			.map((item) => item.root);

		const records: InternalSkillRecord[] = [];
		const usedIds = new Set<string>();
		const seenFiles = new Set<string>();

		for (const rootCfg of orderedRoots) {
			if (records.length >= this.maxSkills) break;
			if (hasBlockedSegment(rootCfg.dir)) continue;

			let rootReal: string;
			try {
				rootReal = await fs.realpath(rootCfg.dir);
				const st = await fs.stat(rootReal);
				if (!st.isDirectory()) continue;
			} catch {
				continue;
			}
			if (hasBlockedSegment(rootReal)) continue;

			const visitedDirs = new Set<string>();

			const walk = async (dir: string, depth: number): Promise<void> => {
				if (records.length >= this.maxSkills) return;
				if (depth > this.maxDepth) return;
				if (hasBlockedSegment(dir)) return;

				let realDir: string;
				try {
					realDir = await fs.realpath(dir);
				} catch {
					return;
				}
				if (hasBlockedSegment(realDir)) return;
				if (!isWithinRoot(realDir, rootReal)) return;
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
					if (records.length >= this.maxSkills) return;
					const nameLower = entry.name.toLowerCase();
					if (BLOCKED_PATH_SEGMENTS.has(nameLower) || SKIP_WALK_DIRS.has(nameLower)) {
						continue;
					}

					const fullPath = path.join(realDir, entry.name);
					if (entry.isDirectory()) {
						if (depth < this.maxDepth) {
							await walk(fullPath, depth + 1);
						}
						continue;
					}

					if (entry.isSymbolicLink()) {
						let targetReal: string;
						let targetStat;
						try {
							targetReal = await fs.realpath(fullPath);
							if (hasBlockedSegment(targetReal) || !isWithinRoot(targetReal, rootReal)) {
								continue;
							}
							targetStat = await fs.stat(targetReal);
						} catch {
							continue;
						}
						if (targetStat.isDirectory()) {
							if (depth < this.maxDepth) {
								await walk(targetReal, depth + 1);
							}
							continue;
						}
						if (!targetStat.isFile() || entry.name !== "SKILL.md") {
							continue;
						}
					} else if (!entry.isFile() || entry.name !== "SKILL.md") {
						continue;
					}

					let fileReal: string;
					let fileStat;
					try {
						fileReal = await fs.realpath(fullPath);
						if (hasBlockedSegment(fileReal) || !isWithinRoot(fileReal, rootReal)) {
							continue;
						}
						fileStat = await fs.stat(fileReal);
						if (!fileStat.isFile()) continue;
					} catch {
						continue;
					}

					if (seenFiles.has(fileReal)) continue;
					seenFiles.add(fileReal);

					let headText: string;
					let headTruncated = false;
					let incompleteFrontmatter = false;
					let sha256: string | null = null;
					try {
						if (rootCfg.trustLevel === "external") {
							const headerRes = await readFrontmatterHeaderOnly(fileReal);
							headText = headerRes.text;
							incompleteFrontmatter = headerRes.incompleteFrontmatter;
						} else {
							const { buf, exceeded } = await readUpToBytes(fileReal, MAX_SCAN_HEAD_BYTES);
							headText = buf.toString("utf8");
							headTruncated = exceeded;
							if (fileStat.size <= MAX_SCAN_HASH_BYTES) {
								sha256 = await computeFileSha256(fileReal, MAX_SCAN_HASH_BYTES);
							}
						}
					} catch {
						continue;
					}

					const parentDir = path.dirname(fileReal);
					const fallbackDirName =
						parentDir === rootReal ? path.basename(rootReal) : path.basename(parentDir);
					const parsed = parseSkillMetadata(headText, fallbackDirName, rootCfg.trustLevel, {
						truncated: headTruncated,
						incompleteFrontmatter,
					});
					const baseSlug = toSkillSlug(
						parentDir === rootReal ? parsed.name : fallbackDirName || parsed.name,
					);
					const id = allocateUniqueId(baseSlug, usedIds);
					const relPath = path.relative(rootReal, fileReal).replaceAll("\\", "/");
					const executionPolicy: SkillExecutionPolicy = parsed.disableModelInvocation
						? "manual_invocation_only"
						: rootCfg.trustLevel === "external"
							? "external_approval_required"
							: "auto_allowed";

					records.push({
						entry: {
							version: 1,
							id,
							name: parsed.name,
							description: parsed.description,
							triggers: parsed.triggers,
							tags: parsed.tags,
							trustLevel: rootCfg.trustLevel,
							disableModelInvocation: parsed.disableModelInvocation,
							executionPolicy,
							sha256,
							relPath,
							bodyBytes: fileStat.size,
						},
						rootReal,
						fileReal,
					});
				}
			};

			await walk(rootReal, 0);
		}

		return records;
	}

	async listIndex(): Promise<SkillIndexEntry[]> {
		const records = await this.scanIndex();
		return records.map((r) => r.entry);
	}

	async search(input: SkillSearchInput): Promise<SkillSearchResponse> {
		const records = await this.scanIndex();
		const totalIndexed = records.length;
		const totalBodyBytes = records.reduce((sum, r) => sum + r.entry.bodyBytes, 0);
		const topK = Math.max(1, Math.min(20, Math.floor(input.topK ?? 5)));

		const trustFilter =
			Array.isArray(input.trustLevels) && input.trustLevels.length > 0
				? new Set(input.trustLevels.filter((t): t is SkillTrustLevel => VALID_TRUST_LEVELS.has(t)))
				: null;

		const candidates = trustFilter
			? records.filter((r) => trustFilter.has(r.entry.trustLevel))
			: records;

		const query = (input.query ?? "").trim();
		const queryLower = query.toLowerCase();
		const queryTokens = tokenize(query);

		let results: SkillSearchResult[];
		if (queryTokens.length === 0) {
			results = candidates
				.slice()
				.sort((a, b) => {
					const trustDiff = TRUST_PRIORITY[b.entry.trustLevel] - TRUST_PRIORITY[a.entry.trustLevel];
					if (trustDiff !== 0) return trustDiff;
					return a.entry.id.localeCompare(b.entry.id);
				})
				.slice(0, topK)
				.map((r) => ({
					entry: r.entry,
					score: Number((1 + TRUST_BOOST[r.entry.trustLevel]).toFixed(4)),
				}));
		} else {
			const scored: SkillSearchResult[] = [];
			for (const record of candidates) {
				const { entry } = record;
				const idNameText = `${entry.id} ${entry.name}`.toLowerCase();
				const triggerTagText = `${entry.triggers.join(" ")} ${entry.tags.join(" ")}`.toLowerCase();
				const descText = entry.description.toLowerCase();

				const idNameTokens = new Set(tokenize(idNameText));
				const triggerTagTokens = new Set(tokenize(triggerTagText));
				const descTokens = new Set(tokenize(descText));

				let rawScore = 0;
				if (queryLower.length >= 2) {
					if (idNameText.includes(queryLower)) rawScore += 4;
					if (triggerTagText.includes(queryLower)) rawScore += 3;
					if (descText.includes(queryLower)) rawScore += 2;
				}

				for (const qt of queryTokens) {
					if (idNameTokens.has(qt)) rawScore += 4;
					else if (idNameText.includes(qt)) rawScore += 2;

					if (triggerTagTokens.has(qt)) rawScore += 3;
					else if (triggerTagText.includes(qt)) rawScore += 1.5;

					if (descTokens.has(qt)) rawScore += 2;
					else if (descText.includes(qt)) rawScore += 1;
				}

				if (rawScore > 0) {
					scored.push({
						entry,
						score: Number((rawScore + TRUST_BOOST[entry.trustLevel]).toFixed(4)),
					});
				}
			}

			scored.sort((a, b) => {
				if (b.score !== a.score) return b.score - a.score;
				const trustDiff = TRUST_PRIORITY[b.entry.trustLevel] - TRUST_PRIORITY[a.entry.trustLevel];
				if (trustDiff !== 0) return trustDiff;
				return a.entry.id.localeCompare(b.entry.id);
			});

			results = scored.slice(0, topK);
		}

		const returnedMetadataBytes = Buffer.byteLength(JSON.stringify(results), "utf8");
		const estimatedBodyBytesSaved = Math.max(0, totalBodyBytes - returnedMetadataBytes);

		return {
			results,
			totalIndexed,
			totalBodyBytes,
			returnedMetadataBytes,
			estimatedBodyBytesSaved,
		};
	}

	async load(input: SkillLoadInput): Promise<SkillLoadResult> {
		const id = typeof input.id === "string" ? input.id.trim() : "";
		if (!id) {
			throw new Error("Skill id must be a non-empty string");
		}

		const records = await this.scanIndex();
		const record = records.find((r) => r.entry.id === id);
		if (!record) {
			throw new Error(`Skill not found: ${id}`);
		}

		// Dual fail-closed gates: never read body bytes unless all required approvals are granted
		if (record.entry.disableModelInvocation && input.allowManualOnly !== true) {
			return {
				ok: false,
				blocked: true,
				reason: "disable_model_invocation",
				entry: record.entry,
			};
		}

		if (record.entry.trustLevel === "external" && input.allowExternal !== true) {
			return {
				ok: false,
				blocked: true,
				reason: "external_skill_requires_approval",
				entry: record.entry,
			};
		}

		const verifiedReal = await fs.realpath(record.fileReal);
		if (hasBlockedSegment(verifiedReal) || !isWithinRoot(verifiedReal, record.rootReal)) {
			throw new Error(`Skill path escapes allowed root: ${id}`);
		}

		if (input.expectedSha256 !== undefined) {
			const expected = typeof input.expectedSha256 === "string" ? input.expectedSha256.trim() : "";
			if (!/^[0-9a-f]{64}$/i.test(expected)) {
				throw new Error("Invalid expectedSha256 format: must be a 64-character hex SHA-256 digest");
			}
			const actual = await computeFileSha256(verifiedReal, MAX_LOAD_HASH_BYTES);
			if (!actual || actual !== expected.toLowerCase()) {
				throw new Error(`Skill integrity mismatch for "${id}"`);
			}
		}

		const { buf, exceeded } = await readUpToBytes(verifiedReal, this.maxBodyBytes);
		const decoded = buf.toString("utf8");

		// Defense-in-depth: re-verify frontmatter on the loaded payload before returning content
		const parentDir = path.dirname(verifiedReal);
		const fallbackDirName =
			parentDir === record.rootReal ? path.basename(record.rootReal) : path.basename(parentDir);
		const loadedMeta = parseSkillMetadata(decoded, fallbackDirName, record.entry.trustLevel, {
			truncated: exceeded,
		});
		if (loadedMeta.disableModelInvocation && input.allowManualOnly !== true) {
			return {
				ok: false,
				blocked: true,
				reason: "disable_model_invocation",
				entry: {
					...record.entry,
					disableModelInvocation: true,
					executionPolicy: "manual_invocation_only",
					description: record.entry.description,
				},
			};
		}

		const masked = maskSecrets(decoded);
		const truncatedResult = truncateUtf8ByCodePoints(masked, this.maxBodyBytes);

		return {
			ok: true,
			blocked: false,
			entry: record.entry,
			content: truncatedResult.text,
			truncated: exceeded || truncatedResult.truncated,
		};
	}
}
