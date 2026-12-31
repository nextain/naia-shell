#!/usr/bin/env node
/**
 * naia-local-bench — Public local-harness benchmark CLI for Naia.
 *
 * Measures 4 reproducible suites against real compiled @nextain/naia-bridge and
 * @nextain/naia-mcp artifacts using only Node >=22.0.0 built-ins:
 *   1. bridge_control_plane     — cold start, /v1/health latency, /v1/pair/exchange
 *   2. mcp_skill_router         — index/search/load latency, top-1 accuracy,
 *                                 prompt-byte savings, fail-closed external gate
 *   3. mcp_local_kb_memory      — .md/.docx/.hwpx read latency, ZIP-bomb blocking,
 *                                 MemoryStore save/search/delete CRUD cycle
 *   4. edge_clock_and_local_llm — edge scope isolation (403), /v1/edge/clock/sync,
 *                                 /v1/edge/clock/turn payload budget (<=512B) & tag strip
 */

import { realpathSync } from "node:fs";
import fs from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { performance } from "node:perf_hooks";
import { fileURLToPath } from "node:url";
import zlib from "node:zlib";
import { createBridgeServer } from "../packages/naia-bridge/dist/index.js";
import { KbStore, MemoryStore, SkillRouter } from "../packages/naia-mcp/dist/index.js";

export const BENCH_SCHEMA_VERSION = "naia-local-bench/v1";

const DEFAULT_ITERATIONS = 10;
const MIN_ITERATIONS = 1;
const MAX_ITERATIONS = 100;

const DEFAULT_SKILL_COUNT = 32;
const MIN_SKILL_COUNT = 8;
const MAX_SKILL_COUNT = 256;

const DEFAULT_MOCK_MODEL = "local-mock-model";
const DEFAULT_LOCAL_LLM_MODEL = "llama3.2:3b";
const VALID_FORMATS = new Set(["markdown", "json", "both"]);

const EDGE_PAYLOAD_BUDGET_BYTES = 512;
const ZIP_BOMB_UNCOMPRESSED_BYTES = 3 * 1024 * 1024;

// Pure-JS IEEE 802.3 CRC-32 table (compatible with Node >=22.0.0)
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

function crc32Buffer(buf) {
	let crc = 0xffffffff;
	for (let i = 0; i < buf.length; i++) {
		crc = CRC32_TABLE[(crc ^ buf[i]) & 0xff] ^ (crc >>> 8);
	}
	return (crc ^ 0xffffffff) >>> 0;
}

function buildMinimalZip(entries) {
	const localParts = [];
	const centralParts = [];
	let offset = 0;

	for (const entry of entries) {
		const nameBuf = Buffer.from(entry.name, "utf8");
		const rawData = Buffer.isBuffer(entry.data) ? entry.data : Buffer.from(entry.data, "utf8");
		const crc = crc32Buffer(rawData);
		const useDeflate = entry.compress !== false;
		const method = useDeflate ? 8 : 0;
		const payload = useDeflate ? zlib.deflateRawSync(rawData) : rawData;

		const localHeader = Buffer.alloc(30);
		localHeader.writeUInt32LE(0x04034b50, 0);
		localHeader.writeUInt16LE(20, 4);
		localHeader.writeUInt16LE(0, 6);
		localHeader.writeUInt16LE(method, 8);
		localHeader.writeUInt16LE(0, 10);
		localHeader.writeUInt16LE(0, 12);
		localHeader.writeUInt32LE(crc, 14);
		localHeader.writeUInt32LE(payload.length, 18);
		localHeader.writeUInt32LE(rawData.length, 22);
		localHeader.writeUInt16LE(nameBuf.length, 26);
		localHeader.writeUInt16LE(0, 28);

		localParts.push(localHeader, nameBuf, payload);

		const centralHeader = Buffer.alloc(46);
		centralHeader.writeUInt32LE(0x02014b50, 0);
		centralHeader.writeUInt16LE(20, 4);
		centralHeader.writeUInt16LE(20, 6);
		centralHeader.writeUInt16LE(0, 8);
		centralHeader.writeUInt16LE(method, 10);
		centralHeader.writeUInt16LE(0, 12);
		centralHeader.writeUInt16LE(0, 14);
		centralHeader.writeUInt32LE(crc, 16);
		centralHeader.writeUInt32LE(payload.length, 20);
		centralHeader.writeUInt32LE(rawData.length, 24);
		centralHeader.writeUInt16LE(nameBuf.length, 28);
		centralHeader.writeUInt16LE(0, 30);
		centralHeader.writeUInt16LE(0, 32);
		centralHeader.writeUInt16LE(0, 34);
		centralHeader.writeUInt16LE(0, 36);
		centralHeader.writeUInt32LE(0, 38);
		centralHeader.writeUInt32LE(offset, 42);

		centralParts.push(centralHeader, nameBuf);
		offset += localHeader.length + nameBuf.length + payload.length;
	}

	const centralDir = Buffer.concat(centralParts);
	const eocd = Buffer.alloc(22);
	eocd.writeUInt32LE(0x06054b50, 0);
	eocd.writeUInt16LE(0, 4);
	eocd.writeUInt16LE(0, 6);
	eocd.writeUInt16LE(entries.length, 8);
	eocd.writeUInt16LE(entries.length, 10);
	eocd.writeUInt32LE(centralDir.length, 12);
	eocd.writeUInt32LE(offset, 16);
	eocd.writeUInt16LE(0, 20);

	return Buffer.concat([...localParts, centralDir, eocd]);
}

function round2(value) {
	return Math.round(value * 100) / 100;
}

export function isZipBombLimitError(err) {
	const msg = err instanceof Error ? err.message : String(err ?? "");
	return /exceeds\s+2\s*MiB\s+uncompressed\s+limit/i.test(msg);
}

export function computeStats(samplesMs) {
	if (!Array.isArray(samplesMs) || samplesMs.length === 0) {
		return { count: 0, minMs: 0, p50Ms: 0, p95Ms: 0, maxMs: 0, avgMs: 0 };
	}
	const sorted = samplesMs.slice().sort((a, b) => a - b);
	const n = sorted.length;
	const sum = sorted.reduce((acc, v) => acc + v, 0);
	const pct = (p) => sorted[Math.min(n - 1, Math.max(0, Math.ceil(p * n) - 1))];
	return {
		count: n,
		minMs: round2(sorted[0]),
		p50Ms: round2(pct(0.5)),
		p95Ms: round2(pct(0.95)),
		maxMs: round2(sorted[n - 1]),
		avgMs: round2(sum / n),
	};
}

function parseBoundedInt(raw, flagName, min, max) {
	if (raw === undefined || raw === "" || !/^-?\d+$/.test(raw)) {
		throw new Error(`Invalid value for ${flagName}: expected integer between ${min} and ${max}, got "${raw ?? ""}"`);
	}
	const value = Number.parseInt(raw, 10);
	if (!Number.isInteger(value) || value < min || value > max) {
		throw new Error(`Out-of-range value for ${flagName}: expected integer between ${min} and ${max}, got ${raw}`);
	}
	return value;
}

function validateHttpUrl(raw, flagName) {
	if (!raw || typeof raw !== "string") {
		throw new Error(`Missing value for ${flagName}: expected http:// or https:// URL`);
	}
	let parsed;
	try {
		parsed = new URL(raw);
	} catch {
		throw new Error(`Invalid URL for ${flagName}: "${raw}"`);
	}
	if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
		throw new Error(`Unsupported protocol for ${flagName}: expected http:// or https://, got "${parsed.protocol}"`);
	}
	return parsed.toString().replace(/\/+$/, "");
}

export function formatUsage() {
	return [
		"Usage: node scripts/naia-local-bench.mjs [options]",
		"",
		"Options:",
		"  --mock                      Run in deterministic offline mock mode (default)",
		"  --local-llm <url>           Run edge-clock turns against a local OpenAI-compatible URL",
		`  --model <name>              Model name (default: "${DEFAULT_MOCK_MODEL}" in mock, "${DEFAULT_LOCAL_LLM_MODEL}" in local-llm)`,
		`  --iterations <n>            Iterations per suite (${MIN_ITERATIONS}..${MAX_ITERATIONS}, default: ${DEFAULT_ITERATIONS})`,
		`  --skill-count <n>           Synthetic SKILL.md corpus size (${MIN_SKILL_COUNT}..${MAX_SKILL_COUNT}, default: ${DEFAULT_SKILL_COUNT})`,
		"  --format <markdown|json|both> Output format for stdout (default: markdown)",
		"  --json <path>               Write JSON report to file",
		"  --markdown <path>           Write Markdown report to file",
		"  -h, --help                  Show this help text",
	].join("\n");
}

export function parseCliArgs(argv = []) {
	let mode = "mock";
	let localLlmUrl;
	let model;
	let iterations = DEFAULT_ITERATIONS;
	let skillCount = DEFAULT_SKILL_COUNT;
	let format = "markdown";
	let jsonOutPath;
	let markdownOutPath;
	let help = false;

	const requireValue = (args, index, flag) => {
		const next = args[index + 1];
		if (next === undefined || next.startsWith("-")) {
			throw new Error(`Missing value for flag ${flag}`);
		}
		return next;
	};

	for (let i = 0; i < argv.length; i++) {
		const arg = argv[i];
		switch (arg) {
			case "--":
				break;
			case "--help":
			case "-h":
				help = true;
				break;
			case "--mock":
				mode = "mock";
				localLlmUrl = undefined;
				break;
			case "--local-llm": {
				const rawUrl = requireValue(argv, i, "--local-llm");
				localLlmUrl = validateHttpUrl(rawUrl, "--local-llm");
				mode = "local-llm";
				i += 1;
				break;
			}
			case "--model": {
				const val = requireValue(argv, i, "--model").trim();
				if (!val) {
					throw new Error("Invalid value for --model: must be a non-empty string");
				}
				model = val;
				i += 1;
				break;
			}
			case "--iterations": {
				const val = requireValue(argv, i, "--iterations");
				iterations = parseBoundedInt(val, "--iterations", MIN_ITERATIONS, MAX_ITERATIONS);
				i += 1;
				break;
			}
			case "--skill-count": {
				const val = requireValue(argv, i, "--skill-count");
				skillCount = parseBoundedInt(val, "--skill-count", MIN_SKILL_COUNT, MAX_SKILL_COUNT);
				i += 1;
				break;
			}
			case "--format": {
				const val = requireValue(argv, i, "--format").trim().toLowerCase();
				if (!VALID_FORMATS.has(val)) {
					throw new Error(`Invalid value for --format: expected markdown|json|both, got "${val}"`);
				}
				format = val;
				i += 1;
				break;
			}
			case "--json": {
				jsonOutPath = requireValue(argv, i, "--json");
				i += 1;
				break;
			}
			case "--markdown": {
				markdownOutPath = requireValue(argv, i, "--markdown");
				i += 1;
				break;
			}
			default:
				throw new Error(`Unknown CLI argument: ${arg}`);
		}
	}

	const resolvedModel = model ?? (mode === "local-llm" ? DEFAULT_LOCAL_LLM_MODEL : DEFAULT_MOCK_MODEL);

	return {
		help,
		mode,
		localLlmUrl,
		model: resolvedModel,
		iterations,
		skillCount,
		format,
		jsonOutPath,
		markdownOutPath,
	};
}

async function runBridgeControlPlaneSuite(iterations) {
	const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), "naia-bench-bridge-"));
	const stateDir = path.join(tmpRoot, "state");
	const workspaceDir = path.join(tmpRoot, "workspace");
	await fs.mkdir(stateDir, { recursive: true });
	await fs.mkdir(workspaceDir, { recursive: true });

	let srv = null;
	try {
		const tStart = performance.now();
		srv = await createBridgeServer({
			host: "127.0.0.1",
			port: 0,
			stateDir,
			workspaceDir,
			workspaceAllow: [workspaceDir],
			voiceEnabled: false,
		});
		const coldStartMs = round2(performance.now() - tStart);
		const baseUrl = `http://127.0.0.1:${srv.port}`;

		// Warmup request
		await fetch(`${baseUrl}/v1/health`);

		const healthSamples = [];
		let healthSuccessCount = 0;
		for (let i = 0; i < iterations; i++) {
			const t0 = performance.now();
			const res = await fetch(`${baseUrl}/v1/health`);
			const elapsed = performance.now() - t0;
			if (res.status === 200) {
				await res.text();
				healthSuccessCount += 1;
			}
			healthSamples.push(elapsed);
		}

		const tPair = performance.now();
		const pairRes = await fetch(`${baseUrl}/v1/pair/exchange`, {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({
				code: srv.pairingCode,
				platform: "desktop",
				deviceName: "bench-desktop",
			}),
		});
		const pairExchangeMs = round2(performance.now() - tPair);
		let pairOk = false;
		if (pairRes.status === 200) {
			const pairJson = await pairRes.json();
			pairOk = typeof pairJson?.token === "string" && pairJson.token.length > 0;
		}

		const healthLatency = computeStats(healthSamples);
		return {
			passed: healthSuccessCount === iterations && pairOk,
			coldStartMs,
			healthSuccessCount,
			healthLatency,
			pairExchangeMs,
			pairOk,
		};
	} finally {
		if (srv) {
			await srv.close();
		}
		await fs.rm(tmpRoot, { recursive: true, force: true });
	}
}

function buildSkillMarkdown({ name, description, triggers, tags, domainNotes }) {
	const fillerSection = [
		"## Execution Checklist",
		"1. Validate local workspace boundaries and confirm all input parameters before running tools.",
		"2. Prefer deterministic, bounded reads and avoid loading unrelated files into context.",
		"3. Record structured step outcomes so downstream verification can inspect each invariant.",
		"4. Surface clear error codes and recovery guidance whenever preconditions fail.",
		"",
		"## Operational Guidelines",
		`${domainNotes} `.repeat(12).trim(),
		"",
		"## Verification Criteria",
		`${domainNotes} `.repeat(10).trim(),
		"",
		"## Edge Cases & Guardrails",
		"Always enforce least-privilege access, redact credentials before persistence, and preserve UTF-8 safety across truncation boundaries. ".repeat(8).trim(),
		"",
	].join("\n");

	return [
		"---",
		`name: "${name}"`,
		`description: "${description}"`,
		`triggers: [${triggers.map((t) => `"${t}"`).join(", ")}]`,
		`tags: [${tags.map((t) => `"${t}"`).join(", ")}]`,
		"---",
		"",
		`# ${name}`,
		"",
		description,
		"",
		fillerSection,
	].join("\n");
}

async function runMcpSkillRouterSuite(iterations, skillCount) {
	const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), "naia-bench-skills-"));
	const officialDir = path.join(tmpRoot, "official");
	const workspaceDir = path.join(tmpRoot, "workspace");
	const externalDir = path.join(tmpRoot, "external");

	try {
		await fs.mkdir(officialDir, { recursive: true });
		await fs.mkdir(workspaceDir, { recursive: true });
		await fs.mkdir(externalDir, { recursive: true });

		const catalog = [
			{
				root: officialDir,
				slug: "calendar-sync",
				name: "Calendar Sync",
				description: "Synchronize local meeting schedules and recurring calendar events offline.",
				triggers: ["calendar sync", "meeting schedule", "agenda"],
				tags: ["calendar", "schedule", "productivity"],
				domainNotes: "Calendar synchronization handles recurrence rules, timezone offsets, and local ICS caching cleanly.",
			},
			{
				root: officialDir,
				slug: "hwpx-reader",
				name: "HWPX Document Reader",
				description: "Extract structured Korean and English plain text from local HWPX archives safely.",
				triggers: ["hwpx reader", "korean document", "section xml"],
				tags: ["hwpx", "documents", "korean"],
				domainNotes: "HWPX parsing inspects Contents/section0.xml inside validated ZIP containers with strict decompression caps.",
			},
			{
				root: officialDir,
				slug: "edge-clock-sync",
				name: "Edge Clock Sync",
				description: "Coordinate ESP32 desk clock heartbeats, compact captions, and expression codes.",
				triggers: ["edge clock", "esp32 sync", "desk clock"],
				tags: ["edge", "esp32", "clock"],
				domainNotes: "Edge clock synchronization keeps JSON payloads under 512 bytes for constrained microcontroller RAM budgets.",
			},
			{
				root: workspaceDir,
				slug: "git-release-notes",
				name: "Git Release Notes",
				description: "Generate structured release changelogs from conventional git commit history.",
				triggers: ["git release notes", "changelog", "release summary"],
				tags: ["git", "release", "changelog"],
				domainNotes: "Release note generation groups commits by type, scope, and breaking change markers deterministically.",
			},
			{
				root: workspaceDir,
				slug: "local-rag-search",
				name: "Local RAG Search",
				description: "Search and compile local markdown knowledge bases with lexical ranking.",
				triggers: ["local rag", "markdown search", "kb compile"],
				tags: ["rag", "markdown", "knowledge"],
				domainNotes: "Local knowledge search ranks workspace markdown files without uploading private documents to remote APIs.",
			},
			{
				root: workspaceDir,
				slug: "audio-transcribe",
				name: "Audio Transcribe",
				description: "Transcribe local WAV recordings into timestamped meeting notes using offline models.",
				triggers: ["audio transcribe", "speech to text", "wav notes"],
				tags: ["audio", "stt", "voice"],
				domainNotes: "Offline audio transcription segments WAV frames and aligns timestamps without external cloud dependencies.",
			},
			{
				root: externalDir,
				slug: "community-weather",
				name: "Community Weather Forecast",
				description: "Third-party community weather forecast plugin requiring explicit user approval.",
				triggers: ["weather forecast", "temperature", "rain"],
				tags: ["weather", "community", "external"],
				domainNotes: "Community weather plugins remain fail-closed until the user grants explicit external skill approval.",
			},
			{
				root: externalDir,
				slug: "community-rss-digest",
				name: "Community RSS Digest",
				description: "Third-party RSS feed summarizer requiring explicit approval before execution.",
				triggers: ["rss digest", "feed summary", "atom"],
				tags: ["rss", "community", "external"],
				domainNotes: "External RSS plugins must never inject untrusted body instructions prior to explicit user consent.",
			},
		];

		const padCount = Math.max(0, skillCount - catalog.length);
		for (let i = 1; i <= padCount; i++) {
			const num = String(i).padStart(3, "0");
			catalog.push({
				root: workspaceDir,
				slug: `synthetic-module-${num}`,
				name: `Synthetic Module ${num}`,
				description: `Specialized utility helper number ${num} for benchmark corpus sizing.`,
				triggers: [`module-${num}`, `helper-${num}`],
				tags: [`mod${num}`, "utility"],
				domainNotes: `Utility module ${num} provides deterministic benchmark instructions to emulate a realistic multi-skill catalog.`,
			});
		}

		for (const item of catalog) {
			const dir = path.join(item.root, item.slug);
			await fs.mkdir(dir, { recursive: true });
			const content = buildSkillMarkdown(item);
			await fs.writeFile(path.join(dir, "SKILL.md"), content, "utf8");
		}

		const router = new SkillRouter({
			skillRoots: [
				{ dir: officialDir, trustLevel: "official" },
				{ dir: workspaceDir, trustLevel: "workspace" },
				{ dir: externalDir, trustLevel: "external" },
			],
		});

		const tIndex = performance.now();
		const indexed = await router.listIndex();
		const indexMs = round2(performance.now() - tIndex);

		const queries = [
			{ query: "calendar sync meeting schedule", expectedId: "calendar-sync" },
			{ query: "hwpx document reader korean", expectedId: "hwpx-reader" },
			{ query: "edge clock sync esp32", expectedId: "edge-clock-sync" },
			{ query: "git release notes changelog", expectedId: "git-release-notes" },
			{ query: "local rag search markdown", expectedId: "local-rag-search" },
		];

		const searchSamples = [];
		const loadSamples = [];
		let totalQueries = 0;
		let top1Hits = 0;
		let fullCorpusPromptBytes = 0;
		let dynamicBytesSum = 0;

		for (let iter = 0; iter < iterations; iter++) {
			for (const q of queries) {
				const tSearch = performance.now();
				const searchRes = await router.search({ query: q.query, topK: 5 });
				searchSamples.push(performance.now() - tSearch);

				totalQueries += 1;
				fullCorpusPromptBytes = searchRes.totalBodyBytes;
				const top1 = searchRes.results[0]?.entry;
				if (top1 && top1.id === q.expectedId) {
					top1Hits += 1;
				}

				const targetId = top1?.id ?? q.expectedId;
				const tLoad = performance.now();
				const loaded = await router.load({ id: targetId });
				loadSamples.push(performance.now() - tLoad);

				const loadedBodyBytes = loaded.ok && typeof loaded.content === "string"
					? Buffer.byteLength(loaded.content, "utf8")
					: 0;
				dynamicBytesSum += searchRes.returnedMetadataBytes + loadedBodyBytes;
			}
		}

		const top1AccuracyPct = totalQueries > 0 ? round2((top1Hits / totalQueries) * 100) : 0;
		const dynamicPromptBytes = totalQueries > 0 ? Math.round(dynamicBytesSum / totalQueries) : 0;
		const promptBytesSavedPct =
			fullCorpusPromptBytes > 0
				? round2((1 - dynamicPromptBytes / fullCorpusPromptBytes) * 100)
				: 0;

		const extCheck = await router.load({ id: "community-weather", allowExternal: false });
		const externalTrustGatePass =
			extCheck.ok === false &&
			extCheck.blocked === true &&
			extCheck.reason === "external_skill_requires_approval" &&
			extCheck.content === undefined;

		return {
			passed: top1AccuracyPct === 100 && promptBytesSavedPct >= 50 && externalTrustGatePass,
			indexedSkillCount: indexed.length,
			indexMs,
			searchLatency: computeStats(searchSamples),
			loadLatency: computeStats(loadSamples),
			top1AccuracyPct,
			fullCorpusPromptBytes,
			dynamicPromptBytes,
			promptBytesSavedPct,
			externalTrustGatePass,
		};
	} finally {
		await fs.rm(tmpRoot, { recursive: true, force: true });
	}
}

async function runMcpLocalKbMemorySuite(iterations) {
	const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), "naia-bench-kb-"));
	const kbDir = path.join(tmpRoot, "kb");
	const memDir = path.join(tmpRoot, "memory");

	try {
		await fs.mkdir(kbDir, { recursive: true });
		await fs.mkdir(memDir, { recursive: true });

		const mdSentinel = "NAIA_BENCH_MD_SENTINEL";
		const docxSentinel = "NAIA_BENCH_DOCX_SENTINEL";
		const hwpxSentinel = "NAIA_BENCH_HWPX_SENTINEL";

		const mdPath = path.join(kbDir, "sample.md");
		const docxPath = path.join(kbDir, "sample.docx");
		const hwpxPath = path.join(kbDir, "sample.hwpx");
		const bombPath = path.join(kbDir, "bomb.docx");

		const mdBody = [
			"# Naia Local Benchmark Document",
			"",
			`Sentinel: ${mdSentinel}`,
			"",
			"Local markdown documents are indexed and read directly from allowlisted workspace roots. ".repeat(24).trim(),
		].join("\n");
		await fs.writeFile(mdPath, mdBody, "utf8");

		const docxXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>Naia DOCX benchmark fixture ${docxSentinel}</w:t></w:r></w:p></w:body></w:document>`;
		await fs.writeFile(docxPath, buildMinimalZip([{ name: "word/document.xml", data: docxXml }]));

		const hwpxXml = `<?xml version="1.0" encoding="UTF-8"?><hs:sec xmlns:hs="http://www.hancom.co.kr/hwpml/2011/section" xmlns:hp="http://www.hancom.co.kr/hwpml/2011/paragraph"><hp:p><hp:run><hp:t>나이아 HWPX 벤치마크 문서 ${hwpxSentinel}</hp:t></hp:run></hp:p></hs:sec>`;
		await fs.writeFile(hwpxPath, buildMinimalZip([{ name: "Contents/section0.xml", data: hwpxXml }]));

		const bombPayload = Buffer.alloc(ZIP_BOMB_UNCOMPRESSED_BYTES, 0x41);
		await fs.writeFile(bombPath, buildMinimalZip([{ name: "word/document.xml", data: bombPayload }]));

		const kbStore = new KbStore({ workspaceAllow: [kbDir] });

		const mdSamples = [];
		const docxSamples = [];
		const hwpxSamples = [];
		let mdOk = true;
		let docxOk = true;
		let hwpxOk = true;

		for (let i = 0; i < iterations; i++) {
			const tMd = performance.now();
			const mdRes = await kbStore.readDocument(mdPath);
			mdSamples.push(performance.now() - tMd);
			if (!mdRes.content.includes(mdSentinel)) mdOk = false;

			const tDocx = performance.now();
			const docxRes = await kbStore.readDocument(docxPath);
			docxSamples.push(performance.now() - tDocx);
			if (!docxRes.content.includes(docxSentinel)) docxOk = false;

			const tHwpx = performance.now();
			const hwpxRes = await kbStore.readDocument(hwpxPath);
			hwpxSamples.push(performance.now() - tHwpx);
			if (!hwpxRes.content.includes(hwpxSentinel)) hwpxOk = false;
		}

		let zipBombBlocked = false;
		let zipBombError = null;
		try {
			await kbStore.readDocument(bombPath);
		} catch (err) {
			zipBombError = err instanceof Error ? err.message : String(err);
			zipBombBlocked = isZipBombLimitError(err);
		}

		const memoryStore = await MemoryStore.create({ stateDir: memDir });
		const memorySamples = [];
		let memoryCrudPass = true;

		for (let i = 0; i < iterations; i++) {
			const uniqueTag = `bench_cycle_${i}`;
			const tMem = performance.now();
			const saved = await memoryStore.saveMemory({
				content: `Local harness benchmark memory note ${uniqueTag}`,
				tags: ["bench", uniqueTag],
			});
			const found = await memoryStore.searchMemory({ query: uniqueTag, limit: 5 });
			const deleted = await memoryStore.deleteMemory({ id: saved.id });
			const afterDelete = await memoryStore.searchMemory({ query: uniqueTag, limit: 5 });
			memorySamples.push(performance.now() - tMem);

			const foundMatch = found.some((item) => item.id === saved.id);
			const absentAfterDelete = !afterDelete.some((item) => item.id === saved.id);
			if (!foundMatch || !deleted.deleted || !absentAfterDelete) {
				memoryCrudPass = false;
			}
		}

		return {
			passed: mdOk && docxOk && hwpxOk && zipBombBlocked && memoryCrudPass,
			mdOk,
			docxOk,
			hwpxOk,
			mdLatency: computeStats(mdSamples),
			docxLatency: computeStats(docxSamples),
			hwpxLatency: computeStats(hwpxSamples),
			zipBombBlocked,
			zipBombError,
			memoryCrudPass,
			memoryCrudLatency: computeStats(memorySamples),
		};
	} finally {
		await fs.rm(tmpRoot, { recursive: true, force: true });
	}
}

async function startMockOpenAiServer(modelName) {
	const server = http.createServer((req, res) => {
		if (req.method === "POST" && req.url === "/v1/chat/completions") {
			const chunks = [];
			req.on("data", (chunk) => chunks.push(chunk));
			req.on("end", () => {
				const body = JSON.stringify({
					id: "chatcmpl-bench-local",
					object: "chat.completion",
					created: Math.floor(Date.now() / 1000),
					model: modelName,
					choices: [
						{
							index: 0,
							message: {
								role: "assistant",
								content: "<think>plan</think>[[gesture:cheer]] Local harness ready for today.",
							},
							finish_reason: "stop",
						},
					],
					usage: {
						prompt_tokens: 28,
						completion_tokens: 14,
						total_tokens: 42,
					},
				});
				res.writeHead(200, {
					"Content-Type": "application/json",
					"Content-Length": Buffer.byteLength(body, "utf8"),
				});
				res.end(body);
			});
			return;
		}
		res.writeHead(404, { "Content-Type": "application/json" });
		res.end(JSON.stringify({ error: "not_found" }));
	});

	await new Promise((resolve, reject) => {
		server.once("error", reject);
		server.listen(0, "127.0.0.1", () => resolve());
	});
	const addr = server.address();
	const port = typeof addr === "object" && addr ? addr.port : 0;
	return {
		server,
		baseUrl: `http://127.0.0.1:${port}`,
		close: async () => {
			server.closeAllConnections?.();
			await new Promise((resolve) => server.close(() => resolve()));
		},
	};
}

async function runEdgeClockAndLocalLlmSuite({ mode, localLlmUrl, model, iterations }) {
	const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), "naia-bench-edge-"));
	const stateDir = path.join(tmpRoot, "state");
	const workspaceDir = path.join(tmpRoot, "workspace");
	await fs.mkdir(stateDir, { recursive: true });
	await fs.mkdir(workspaceDir, { recursive: true });

	let mockLlm = null;
	let srv = null;

	try {
		let llmEndpoint;
		if (mode === "local-llm") {
			if (!localLlmUrl) {
				throw new Error("localLlmUrl is required when mode is 'local-llm'");
			}
			llmEndpoint = localLlmUrl.replace(/\/+$/, "");
		} else {
			mockLlm = await startMockOpenAiServer(model);
			llmEndpoint = mockLlm.baseUrl;
		}

		srv = await createBridgeServer({
			host: "127.0.0.1",
			port: 0,
			stateDir,
			workspaceDir,
			workspaceAllow: [workspaceDir],
			voiceEnabled: false,
			initialSelectedModel: model,
			localLlmProviders: [
				{
					id: "llama.cpp",
					name: mode === "local-llm" ? "Local LLM Benchmark Target" : "Loopback Mock OpenAI",
					endpoint: llmEndpoint,
				},
			],
		});

		const baseUrl = `http://127.0.0.1:${srv.port}`;

		const pairRes = await fetch(`${baseUrl}/v1/pair/exchange`, {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({
				code: srv.pairingCode,
				platform: "edge",
				deviceName: "bench-edge-clock",
			}),
		});
		if (pairRes.status !== 200) {
			throw new Error(`Edge pairing failed with HTTP ${pairRes.status}`);
		}
		const pairData = await pairRes.json();
		const token = pairData.token;
		const authHeaders = {
			Authorization: `Bearer ${token}`,
			"Content-Type": "application/json",
		};

		// Edge scope isolation: non-edge routes must return 403
		const execRes = await fetch(`${baseUrl}/v1/exec`, {
			method: "POST",
			headers: authHeaders,
			body: JSON.stringify({ command: "echo", args: ["bench"] }),
		});
		await execRes.text();
		const browserRes = await fetch(`${baseUrl}/v1/browser/status`, {
			method: "GET",
			headers: { Authorization: `Bearer ${token}` },
		});
		await browserRes.text();
		const edgeScopeIsolationPass = execRes.status === 403 && browserRes.status === 403;

		const syncSamples = [];
		let syncSuccessCount = 0;
		for (let i = 0; i < iterations; i++) {
			const t0 = performance.now();
			const res = await fetch(`${baseUrl}/v1/edge/clock/sync`, {
				method: "GET",
				headers: { Authorization: `Bearer ${token}` },
			});
			const elapsed = performance.now() - t0;
			if (res.status === 200) {
				await res.text();
				syncSuccessCount += 1;
			}
			syncSamples.push(elapsed);
		}

		const turnSamples = [];
		let turnSuccessCount = 0;
		let payloadBytesMax = 0;
		let tagStripClean = true;

		for (let i = 0; i < iterations; i++) {
			const t0 = performance.now();
			const res = await fetch(`${baseUrl}/v1/edge/clock/turn`, {
				method: "POST",
				headers: authHeaders,
				body: JSON.stringify({
					text: "Give a short status update for the desk clock.",
					model,
					maxCaptionChars: 96,
				}),
			});
			const rawBody = await res.text();
			const elapsed = performance.now() - t0;
			turnSamples.push(elapsed);

			if (res.status !== 200) {
				continue;
			}
			const byteLen = Buffer.byteLength(rawBody, "utf8");
			if (byteLen > payloadBytesMax) {
				payloadBytesMax = byteLen;
			}

			const parsed = JSON.parse(rawBody);
			const caption = typeof parsed?.caption === "string" ? parsed.caption : "";
			const hasValidExpr = typeof parsed?.expressionCode === "number";
			const hasTagLeak =
				caption.includes("<think>") ||
				caption.includes("</think>") ||
				caption.includes("[[gesture:") ||
				caption.includes("[[g:") ||
				caption.includes("[bg:");

			if (hasTagLeak) {
				tagStripClean = false;
			}
			if (hasValidExpr && caption.length > 0) {
				turnSuccessCount += 1;
			}
		}

		const passed =
			edgeScopeIsolationPass &&
			payloadBytesMax > 0 &&
			payloadBytesMax <= EDGE_PAYLOAD_BUDGET_BYTES &&
			tagStripClean &&
			syncSuccessCount === iterations &&
			turnSuccessCount === iterations;

		return {
			passed,
			mode,
			model,
			edgeScopeIsolationPass,
			syncSuccessCount,
			syncLatency: computeStats(syncSamples),
			turnSuccessCount,
			turnLatency: computeStats(turnSamples),
			payloadBytesMax,
			payloadBudgetBytes: EDGE_PAYLOAD_BUDGET_BYTES,
			tagStripClean,
		};
	} finally {
		if (srv) {
			await srv.close();
		}
		if (mockLlm) {
			await mockLlm.close();
		}
		await fs.rm(tmpRoot, { recursive: true, force: true });
	}
}

export async function runLocalHarnessBench(options = {}) {
	const mode = options.mode === "local-llm" ? "local-llm" : "mock";
	const iterations = options.iterations ?? DEFAULT_ITERATIONS;
	const skillCount = options.skillCount ?? DEFAULT_SKILL_COUNT;
	const model =
		options.model ?? (mode === "local-llm" ? DEFAULT_LOCAL_LLM_MODEL : DEFAULT_MOCK_MODEL);
	const localLlmUrl = options.localLlmUrl;

	if (!Number.isInteger(iterations) || iterations < MIN_ITERATIONS || iterations > MAX_ITERATIONS) {
		throw new Error(`iterations must be an integer between ${MIN_ITERATIONS} and ${MAX_ITERATIONS}`);
	}
	if (!Number.isInteger(skillCount) || skillCount < MIN_SKILL_COUNT || skillCount > MAX_SKILL_COUNT) {
		throw new Error(`skillCount must be an integer between ${MIN_SKILL_COUNT} and ${MAX_SKILL_COUNT}`);
	}

	const totalStart = performance.now();

	const bridgeControlPlane = await runBridgeControlPlaneSuite(iterations);
	const mcpSkillRouter = await runMcpSkillRouterSuite(iterations, skillCount);
	const mcpLocalKbMemory = await runMcpLocalKbMemorySuite(iterations);
	const edgeClockAndLocalLlm = await runEdgeClockAndLocalLlmSuite({
		mode,
		localLlmUrl,
		model,
		iterations,
	});

	const totalDurationMs = round2(performance.now() - totalStart);
	const suites = {
		bridge_control_plane: bridgeControlPlane,
		mcp_skill_router: mcpSkillRouter,
		mcp_local_kb_memory: mcpLocalKbMemory,
		edge_clock_and_local_llm: edgeClockAndLocalLlm,
	};

	const suiteValues = Object.values(suites);
	const passedSuites = suiteValues.filter((s) => s.passed).length;

	return {
		schemaVersion: BENCH_SCHEMA_VERSION,
		timestamp: new Date().toISOString(),
		mode,
		config: {
			iterations,
			skillCount,
			model,
		},
		environment: {
			nodeVersion: process.version,
			platform: process.platform,
			arch: process.arch,
			cpuCount: os.cpus().length,
		},
		suites,
		summary: {
			allPassed: passedSuites === suiteValues.length,
			passedSuites,
			totalSuites: suiteValues.length,
			totalDurationMs,
		},
	};
}

export function formatMarkdownReport(report) {
	const b = report.suites.bridge_control_plane;
	const s = report.suites.mcp_skill_router;
	const k = report.suites.mcp_local_kb_memory;
	const e = report.suites.edge_clock_and_local_llm;
	const statusIcon = (ok) => (ok ? "PASS" : "FAIL");

	return [
		"# Naia Local-Harness Benchmark Report",
		"",
		`- **Schema**: \`${report.schemaVersion}\``,
		`- **Mode**: \`${report.mode}\` (\`${report.config.model}\`)`,
		`- **Config**: iterations=\`${report.config.iterations}\`, skillCount=\`${report.config.skillCount}\``,
		`- **Environment**: Node \`${report.environment.nodeVersion}\` · \`${report.environment.platform}/${report.environment.arch}\` · \`${report.environment.cpuCount}\` CPUs`,
		`- **Result**: **${report.summary.allPassed ? "ALL PASSED" : "FAILED"}** (${report.summary.passedSuites}/${report.summary.totalSuites} suites, ${report.summary.totalDurationMs} ms)`,
		"",
		"## Suite Summary",
		"",
		"| Suite | Status | Key Metrics |",
		"| --- | --- | --- |",
		`| \`bridge_control_plane\` | ${statusIcon(b.passed)} | coldStart=${b.coldStartMs}ms, health p50=${b.healthLatency.p50Ms}ms / p95=${b.healthLatency.p95Ms}ms, pair=${b.pairExchangeMs}ms |`,
		`| \`mcp_skill_router\` | ${statusIcon(s.passed)} | index=${s.indexMs}ms, search p50=${s.searchLatency.p50Ms}ms, load p50=${s.loadLatency.p50Ms}ms, top1=${s.top1AccuracyPct}%, saved=${s.promptBytesSavedPct}%, extGate=${s.externalTrustGatePass} |`,
		`| \`mcp_local_kb_memory\` | ${statusIcon(k.passed)} | md p50=${k.mdLatency.p50Ms}ms, docx p50=${k.docxLatency.p50Ms}ms, hwpx p50=${k.hwpxLatency.p50Ms}ms, zipBombBlocked=${k.zipBombBlocked}, memCrud p50=${k.memoryCrudLatency.p50Ms}ms |`,
		`| \`edge_clock_and_local_llm\` | ${statusIcon(e.passed)} | sync p50=${e.syncLatency.p50Ms}ms, turn p50=${e.turnLatency.p50Ms}ms / p95=${e.turnLatency.p95Ms}ms, maxPayload=${e.payloadBytesMax}B/${e.payloadBudgetBytes}B, scope403=${e.edgeScopeIsolationPass}, tagClean=${e.tagStripClean} |`,
		"",
		"## Prompt-Byte Savings (`mcp_skill_router`)",
		"",
		`- Full corpus prompt bytes (${s.indexedSkillCount} skills): **${s.fullCorpusPromptBytes} B**`,
		`- Dynamic search metadata + top-1 skill bytes: **${s.dynamicPromptBytes} B**`,
		`- Prompt bytes saved: **${s.promptBytesSavedPct}%**`,
		"",
	].join("\n");
}

async function main() {
	let parsed;
	try {
		parsed = parseCliArgs(process.argv.slice(2));
	} catch (err) {
		console.error(`Error: ${err instanceof Error ? err.message : String(err)}`);
		console.error("");
		console.error(formatUsage());
		process.exitCode = 2;
		return;
	}

	if (parsed.help) {
		console.log(formatUsage());
		process.exitCode = 0;
		return;
	}

	const report = await runLocalHarnessBench({
		mode: parsed.mode,
		localLlmUrl: parsed.localLlmUrl,
		model: parsed.model,
		iterations: parsed.iterations,
		skillCount: parsed.skillCount,
	});

	const jsonText = `${JSON.stringify(report, null, 2)}\n`;
	const mdText = `${formatMarkdownReport(report)}\n`;

	if (parsed.jsonOutPath) {
		await fs.mkdir(path.dirname(path.resolve(parsed.jsonOutPath)), { recursive: true });
		await fs.writeFile(parsed.jsonOutPath, jsonText, "utf8");
	}
	if (parsed.markdownOutPath) {
		await fs.mkdir(path.dirname(path.resolve(parsed.markdownOutPath)), { recursive: true });
		await fs.writeFile(parsed.markdownOutPath, mdText, "utf8");
	}

	if (parsed.format === "json") {
		process.stdout.write(jsonText);
	} else if (parsed.format === "both") {
		process.stdout.write(mdText);
		process.stdout.write("\n");
		process.stdout.write(jsonText);
	} else {
		process.stdout.write(mdText);
	}

	process.exitCode = report.summary.allPassed ? 0 : 1;
}

const isDirectExecution = (() => {
	try {
		if (!process.argv[1]) return false;
		return realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url));
	} catch {
		return false;
	}
})();

if (isDirectExecution) {
	main().catch((err) => {
		console.error(`Benchmark failed: ${err instanceof Error ? err.message : String(err)}`);
		process.exitCode = 1;
	});
}
