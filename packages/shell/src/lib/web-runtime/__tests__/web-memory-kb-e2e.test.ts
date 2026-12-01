import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	AX_DASHBOARD_TOOLS,
	AX_TOOL_NAMES,
} from "../../../apps/ax-dashboard/ax-tool-specs";
import { executeAxTool } from "../../../apps/ax-dashboard/ax-tools";
import {
	buildEnvironmentSegments,
	shouldSuppressAxDashboardAutoSwitch,
} from "../../../components/chat-runtime-utils";
import { parseKbStats, parseKnowledgeConfig } from "../../knowledge-config";
import { graphFromKbJson } from "../../knowledge-result";
import { isModelFacingToolAllowed } from "../../model-facing-tools";
import { routeCommand } from "../router";
import { createMemoryWebFs, setWebFsForTests } from "../web-fs";
import {
	formatWebMemoryFactsContext,
	saveWebMemoryFact,
} from "../web-memory-store";

describe("web-memory-kb-e2e (general web mode !isKioskDemo)", () => {
	beforeEach(() => {
		vi.stubEnv("MODE", "web");
		vi.stubEnv("VITE_NAIA_KIOSK_DEMO", "0");
	});

	afterEach(() => {
		setWebFsForTests(null);
		vi.unstubAllEnvs();
	});

	it("opens compile_knowledge, read_naia_knowledge_kb, and read/write_naia_knowledge_config in general web mode", async () => {
		const fs = createMemoryWebFs();
		setWebFsForTests(fs);

		await fs.writeBytes(
			"naia-adk/knowledge/architecture.md",
			"# WebGPU Runtime\nNaia Web runs local BM25 KB compiler over OPFS.\n\n## Components\nKnowledgeGraphOverlay visualizes compiled entities.",
		);
		await fs.writeBytes(
			"naia-adk/work/notes.txt",
			"Quarterly release checklist for WebGPU memory integration.",
		);
		await fs.writeBytes(
			"naia-adk/work/metrics.csv",
			"metric,value\nlatency_ms,42\ncache_hit_rate,0.96\n",
		);
		await fs.writeBytes(
			"naia-adk/work/settings-sample.json",
			JSON.stringify({ project: "naia-webgpu", feature: "kb-compiler" }),
		);

		// Default config should be readable and have non-empty sources so KnowledgeSettingsTab compile button is enabled
		const initialConfigRaw = (await routeCommand(
			"read_naia_knowledge_config",
		)) as string;
		const initialConfig = parseKnowledgeConfig(initialConfigRaw);
		expect(initialConfig.scope).toBe("workspace");
		expect(initialConfig.sources.length).toBeGreaterThan(0);

		// Write custom config and verify OPFS persistence at knowledge-config.json
		const customConfig = JSON.stringify({
			version: 1,
			scope: "project-alpha",
			sources: [
				{ path: "opfs://naia-adk/knowledge", label: "knowledge" },
				{ path: "opfs://naia-adk/work", label: "work" },
			],
		});
		await routeCommand("write_naia_knowledge_config", { json: customConfig });
		const persistedConfig = await fs.readText(
			"naia-adk/naia-settings/knowledge-config.json",
		);
		expect(persistedConfig).toBeTruthy();
		expect(parseKnowledgeConfig(persistedConfig).scope).toBe("project-alpha");

		const readBackConfig = (await routeCommand(
			"read_naia_knowledge_config",
		)) as string;
		expect(parseKnowledgeConfig(readBackConfig).scope).toBe("project-alpha");

		// Compile knowledge across work/ (.txt/.csv/.json) and knowledge/ (.md)
		const compiled = (await routeCommand("compile_knowledge", {
			scope: "project-alpha",
		})) as { ok: boolean; scope: string; sources: number; cards: number };
		expect(compiled.ok).toBe(true);
		expect(compiled.scope).toBe("project-alpha");
		expect(compiled.sources).toBe(4);
		expect(compiled.cards).toBeGreaterThan(0);

		// Read compiled KB JSON and verify stats + graph compatibility
		const kbRaw = (await routeCommand("read_naia_knowledge_kb", {
			scope: "project-alpha",
		})) as string;
		expect(kbRaw).toBeTruthy();
		const stats = parseKbStats(kbRaw);
		expect(stats).not.toBeNull();
		expect(stats?.cards).toBe(compiled.cards);
		const graph = graphFromKbJson(kbRaw);
		// graphFromKbJson returns null only when there are 0 entities; cards/entities check ensures envelope validity
		expect(graph === null || Array.isArray(graph.nodes)).toBe(true);
	});

	it("round-trips memory_save_fact -> memory_search_facts -> memory_get_all_facts -> memory_delete_fact via router", async () => {
		const fs = createMemoryWebFs();
		setWebFsForTests(fs);

		const saved = (await routeCommand("memory_save_fact", {
			content: "User prefers Korean concise summaries for weekly reports",
			category: "preferences",
			source: "chat",
		})) as { id: string; content: string; category: string };
		expect(saved.id).toBeTruthy();
		expect(saved.content).toContain("Korean concise summaries");
		expect(saved.category).toBe("preferences");

		const hits = (await routeCommand("memory_search_facts", {
			query: "Korean weekly",
			limit: 5,
		})) as Array<{ id: string; content: string; score: number }>;
		expect(hits.length).toBe(1);
		expect(hits[0]?.id).toBe(saved.id);
		expect(hits[0]?.score).toBeGreaterThan(0);

		const all = (await routeCommand("memory_get_all_facts")) as Array<{
			id: string;
			content: string;
		}>;
		expect(all).toHaveLength(1);
		expect(all[0]?.id).toBe(saved.id);

		const deleted = await routeCommand("memory_delete_fact", {
			factId: saved.id,
		});
		expect(deleted).toBe(true);
		expect(await routeCommand("memory_get_all_facts")).toEqual([]);
	});

	it("injects [Naia Memory Facts] into buildEnvironmentSegments (max 15, masked) and omits when empty", async () => {
		const fs = createMemoryWebFs();
		for (let i = 1; i <= 18; i += 1) {
			await saveWebMemoryFact(
				{
					content:
						i === 18
							? "API key sk-1234567890abcdef123456 and Bearer secret_tok_999999 should be masked"
							: `Remembered fact #${i}`,
					category: "work",
				},
				fs,
			);
		}
		const allFacts = await (
			await import("../web-memory-store")
		).listWebMemoryFacts(fs);
		const block = formatWebMemoryFactsContext(allFacts, 15);
		expect(block).toContain("[Naia Memory Facts]");
		expect(block).not.toContain("sk-1234567890abcdef123456");
		expect(block).not.toContain("secret_tok_999999");
		expect(block).toContain("[REDACTED]");
		const bulletLines = block
			.split("\n")
			.filter((line) => line.startsWith("- "));
		expect(bulletLines).toHaveLength(15);

		const withMemory = buildEnvironmentSegments({ memoryFacts: block });
		const memSegment = withMemory.find(
			(seg) =>
				seg.kind === "app" &&
				seg.entries.some((entry) => entry.type === "[Naia Memory Facts]"),
		);
		expect(memSegment).toBeDefined();

		const withoutMemory = buildEnvironmentSegments({});
		const absentSegment = withoutMemory.find(
			(seg) =>
				seg.kind === "app" &&
				seg.entries.some((entry) => entry.type === "[Naia Memory Facts]"),
		);
		expect(absentSegment).toBeUndefined();
		expect(formatWebMemoryFactsContext([], 15)).toBe("");
	});

	it("exposes and executes skill_memory_save, skill_memory_search, skill_kb_compile, skill_kb_search without ax-dashboard auto-switch", async () => {
		const fs = createMemoryWebFs();
		setWebFsForTests(fs);

		const expectedTools = [
			"skill_memory_save",
			"skill_memory_search",
			"skill_kb_compile",
			"skill_kb_search",
		] as const;

		for (const toolName of expectedTools) {
			expect(AX_TOOL_NAMES).toContain(toolName);
			expect(AX_DASHBOARD_TOOLS.some((t) => t.name === toolName)).toBe(true);
			expect(isModelFacingToolAllowed(toolName)).toBe(true);
			expect(
				shouldSuppressAxDashboardAutoSwitch(
					{ id: "ax-dashboard", source: "code" },
					toolName,
				),
			).toBe(true);
		}

		// Memory tools round-trip
		const saveRes = await executeAxTool(
			"skill_memory_save",
			{
				content: "Deploy target uses /app/ base path",
				category: "devops",
			},
			{ fs },
		);
		expect(saveRes.isError).toBeUndefined();
		const saveParsed = JSON.parse(saveRes.output) as {
			ok: boolean;
			fact: { id: string };
		};
		expect(saveParsed.ok).toBe(true);
		expect(saveParsed.fact.id).toBeTruthy();

		const searchMemRes = await executeAxTool(
			"skill_memory_search",
			{ query: "base path", limit: 5 },
			{ fs },
		);
		expect(searchMemRes.isError).toBeUndefined();
		const searchMemParsed = JSON.parse(searchMemRes.output) as {
			count: number;
			hits: Array<{ id: string }>;
		};
		expect(searchMemParsed.count).toBe(1);
		expect(searchMemParsed.hits[0]?.id).toBe(saveParsed.fact.id);

		// KB tools round-trip across work/ (.csv) and knowledge/ (.md)
		await fs.writeBytes(
			"naia-adk/knowledge/kb-guide.md",
			"# KB Compiler Guide\nBM25 indexes workspace markdown and csv documents.",
		);
		await fs.writeBytes(
			"naia-adk/work/budget.csv",
			"item,budget\nwebgpu_server,1200\n",
		);

		const compileRes = await executeAxTool(
			"skill_kb_compile",
			{ scope: "workspace" },
			{ fs },
		);
		expect(compileRes.isError).toBeUndefined();
		const compileParsed = JSON.parse(compileRes.output) as {
			ok: boolean;
			scope: string;
			sources: number;
			cards: number;
		};
		expect(compileParsed.ok).toBe(true);
		expect(compileParsed.sources).toBe(2);
		expect(compileParsed.cards).toBeGreaterThan(0);

		const searchKbRes = await executeAxTool(
			"skill_kb_search",
			{ query: "BM25 markdown csv", scope: "workspace", limit: 5 },
			{ fs },
		);
		expect(searchKbRes.isError).toBeUndefined();
		const searchKbParsed = JSON.parse(searchKbRes.output) as {
			scope: string;
			totalCards: number;
			hits: Array<{ title: string }>;
		};
		expect(searchKbParsed.scope).toBe("workspace");
		expect(searchKbParsed.hits.length).toBeGreaterThan(0);
	});
});
