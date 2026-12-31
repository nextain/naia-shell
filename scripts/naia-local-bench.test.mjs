import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import {
	BENCH_SCHEMA_VERSION,
	computeStats,
	formatMarkdownReport,
	isZipBombLimitError,
	parseCliArgs,
	runLocalHarnessBench,
} from "./naia-local-bench.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const CLI_PATH = path.join(__dirname, "naia-local-bench.mjs");

describe("parseCliArgs", () => {
	it("returns defaults in mock mode", () => {
		const cfg = parseCliArgs([]);
		assert.equal(cfg.help, false);
		assert.equal(cfg.mode, "mock");
		assert.equal(cfg.model, "local-mock-model");
		assert.equal(cfg.iterations, 10);
		assert.equal(cfg.skillCount, 32);
		assert.equal(cfg.format, "markdown");
		assert.equal(cfg.localLlmUrl, undefined);
	});

	it("parses --local-llm, --model, --iterations, --skill-count, --format, and output paths", () => {
		const cfg = parseCliArgs([
			"--local-llm",
			"http://127.0.0.1:11434/",
			"--model",
			"qwen2.5:7b",
			"--iterations",
			"5",
			"--skill-count",
			"48",
			"--format",
			"both",
			"--json",
			"out/report.json",
			"--markdown",
			"out/report.md",
		]);
		assert.equal(cfg.mode, "local-llm");
		assert.equal(cfg.localLlmUrl, "http://127.0.0.1:11434");
		assert.equal(cfg.model, "qwen2.5:7b");
		assert.equal(cfg.iterations, 5);
		assert.equal(cfg.skillCount, 48);
		assert.equal(cfg.format, "both");
		assert.equal(cfg.jsonOutPath, "out/report.json");
		assert.equal(cfg.markdownOutPath, "out/report.md");
	});

	it("defaults --model to llama3.2:3b in --local-llm mode when omitted", () => {
		const cfg = parseCliArgs(["--local-llm", "http://127.0.0.1:8080"]);
		assert.equal(cfg.mode, "local-llm");
		assert.equal(cfg.model, "llama3.2:3b");
	});

	it("supports --help, -h, and pnpm standalone -- arg separator", () => {
		assert.equal(parseCliArgs(["--help"]).help, true);
		assert.equal(parseCliArgs(["-h"]).help, true);
		const passthrough = parseCliArgs(["--", "--mock", "--iterations", "5"]);
		assert.equal(passthrough.mode, "mock");
		assert.equal(passthrough.iterations, 5);
	});

	it("rejects invalid iterations, skill-count, format, URL, and unknown flags", () => {
		assert.throws(() => parseCliArgs(["--iterations", "0"]), /Out-of-range/);
		assert.throws(() => parseCliArgs(["--iterations", "101"]), /Out-of-range/);
		assert.throws(() => parseCliArgs(["--iterations", "abc"]), /Invalid value/);
		assert.throws(() => parseCliArgs(["--iterations", "3.5"]), /Invalid value/);
		assert.throws(() => parseCliArgs(["--skill-count", "4"]), /Out-of-range/);
		assert.throws(() => parseCliArgs(["--skill-count", "300"]), /Out-of-range/);
		assert.throws(() => parseCliArgs(["--skill-count", "NaN"]), /Invalid value/);
		assert.throws(() => parseCliArgs(["--format", "yaml"]), /Invalid value/);
		assert.throws(() => parseCliArgs(["--local-llm", "ftp://127.0.0.1:8080"]), /Unsupported protocol/);
		assert.throws(() => parseCliArgs(["--local-llm", "not-a-url"]), /Invalid URL/);
		assert.throws(() => parseCliArgs(["--unknown-flag"]), /Unknown CLI argument/);
		assert.throws(() => parseCliArgs(["--iterations"]), /Missing value/);
	});
});

describe("computeStats", () => {
	it("computes deterministic min, p50, p95, max, and avg rounded to 2 decimals", () => {
		const stats = computeStats([10, 2, 8, 4, 6]);
		assert.deepEqual(stats, {
			count: 5,
			minMs: 2,
			p50Ms: 6,
			p95Ms: 10,
			maxMs: 10,
			avgMs: 6,
		});

		const empty = computeStats([]);
		assert.deepEqual(empty, {
			count: 0,
			minMs: 0,
			p50Ms: 0,
			p95Ms: 0,
			maxMs: 0,
			avgMs: 0,
		});
	});
});

describe("isZipBombLimitError", () => {
	it("matches only the 2 MiB uncompressed-limit error and rejects arbitrary failures", () => {
		assert.equal(
			isZipBombLimitError(new Error("ZIP XML content exceeds 2 MiB uncompressed limit")),
			true,
		);
		assert.equal(isZipBombLimitError(new Error("ZIP entry CRC-32 mismatch")), false);
		assert.equal(isZipBombLimitError(new Error("invalid stored block lengths")), false);
		assert.equal(isZipBombLimitError(new Error("ENOENT: no such file or directory")), false);
	});
});

describe("runLocalHarnessBench (mock mode integration)", () => {
	it("runs all 4 suites with real bridge + mcp modules and satisfies all invariants", async () => {
		const report = await runLocalHarnessBench({
			mode: "mock",
			iterations: 3,
			skillCount: 16,
		});

		assert.equal(report.schemaVersion, BENCH_SCHEMA_VERSION);
		assert.equal(report.schemaVersion, "naia-local-bench/v1");
		assert.equal(report.mode, "mock");
		assert.equal(report.summary.allPassed, true);
		assert.equal(report.summary.passedSuites, 4);
		assert.equal(report.summary.totalSuites, 4);
		assert.ok(report.summary.totalDurationMs > 0);

		const bridge = report.suites.bridge_control_plane;
		assert.equal(bridge.passed, true);
		assert.equal(bridge.healthSuccessCount, 3);
		assert.equal(bridge.pairOk, true);

		const skills = report.suites.mcp_skill_router;
		assert.equal(skills.passed, true);
		assert.equal(skills.indexedSkillCount, 16);
		assert.equal(skills.top1AccuracyPct, 100);
		assert.ok(skills.promptBytesSavedPct >= 50, `expected >=50% savings, got ${skills.promptBytesSavedPct}%`);
		assert.equal(skills.externalTrustGatePass, true);

		const kb = report.suites.mcp_local_kb_memory;
		assert.equal(kb.passed, true);
		assert.equal(kb.mdOk, true);
		assert.equal(kb.docxOk, true);
		assert.equal(kb.hwpxOk, true);
		assert.equal(kb.zipBombBlocked, true);
		assert.match(kb.zipBombError ?? "", /exceeds\s+2\s*MiB\s+uncompressed\s+limit/i);
		assert.equal(kb.memoryCrudPass, true);

		const edge = report.suites.edge_clock_and_local_llm;
		assert.equal(edge.passed, true);
		assert.equal(edge.edgeScopeIsolationPass, true);
		assert.ok(edge.payloadBytesMax > 0 && edge.payloadBytesMax <= 512);
		assert.equal(edge.tagStripClean, true);
		assert.equal(edge.syncSuccessCount, 3);
		assert.equal(edge.turnSuccessCount, 3);

		const md = formatMarkdownReport(report);
		assert.match(md, /# Naia Local-Harness Benchmark Report/);
		assert.match(md, /bridge_control_plane/);
		assert.match(md, /mcp_skill_router/);
		assert.match(md, /mcp_local_kb_memory/);
		assert.match(md, /edge_clock_and_local_llm/);
		assert.match(md, /ALL PASSED/);
	});
});

describe("CLI subprocess execution", () => {
	it("writes JSON and Markdown output files and exits 0 in --mock mode", async () => {
		const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "naia-bench-cli-test-"));
		const outJson = path.join(tmpDir, "report.json");
		const outMd = path.join(tmpDir, "report.md");

		try {
			const res = spawnSync(
				process.execPath,
				[
					CLI_PATH,
					"--mock",
					"--iterations",
					"2",
					"--skill-count",
					"12",
					"--format",
					"json",
					"--json",
					outJson,
					"--markdown",
					outMd,
				],
				{ encoding: "utf8" },
			);

			assert.equal(res.status, 0, `stderr: ${res.stderr}`);
			const stdoutParsed = JSON.parse(res.stdout);
			assert.equal(stdoutParsed.schemaVersion, "naia-local-bench/v1");
			assert.equal(stdoutParsed.summary.allPassed, true);

			const fileJson = JSON.parse(await fs.readFile(outJson, "utf8"));
			assert.equal(fileJson.summary.passedSuites, 4);

			const fileMd = await fs.readFile(outMd, "utf8");
			assert.ok(fileMd.includes("# Naia Local-Harness Benchmark Report"));
			assert.ok(fileMd.includes("Prompt-Byte Savings"));
		} finally {
			await fs.rm(tmpDir, { recursive: true, force: true });
		}
	});

	it("exits 0 on --help and exits 2 on invalid flags", () => {
		const helpRes = spawnSync(process.execPath, [CLI_PATH, "--help"], { encoding: "utf8" });
		assert.equal(helpRes.status, 0);
		assert.match(helpRes.stdout, /Usage: node scripts\/naia-local-bench\.mjs/);

		const badRes = spawnSync(process.execPath, [CLI_PATH, "--bogus-flag"], { encoding: "utf8" });
		assert.equal(badRes.status, 2);
		assert.match(badRes.stderr, /Unknown CLI argument/);
	});
});
