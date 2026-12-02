import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	AX_DASHBOARD_TOOLS,
	AX_TOOL_NAMES,
} from "../../../apps/ax-dashboard/ax-tool-specs";
import { executeAxTool } from "../../../apps/ax-dashboard/ax-tools";
import {
	buildEnvironmentSegments,
	buildMemoryContext,
	shouldSuppressAxDashboardAutoSwitch,
} from "../../../components/chat-runtime-utils";
import { parseKbStats, parseKnowledgeConfig } from "../../knowledge-config";
import { graphFromKbJson } from "../../knowledge-result";
import { isModelFacingToolAllowed } from "../../model-facing-tools";
import { routeCommand } from "../router";
import { createVivariWorkspaceHandler } from "../vivari-workspace-rpc";
import { setWebChatEngine } from "../web-engine-select";
import { createMemoryWebFs, setWebFsForTests } from "../web-fs";
import {
	formatWebMemoryFactsContext,
	listWebMemoryFacts,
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

	it("injects [Naia Memory Facts] into buildEnvironmentSegments (max 15, deterministic same-ms, masked, maxChars=1200) and omits when empty", async () => {
		const fs = createMemoryWebFs();
		vi.useFakeTimers();
		try {
			vi.setSystemTime(new Date("2026-12-01T12:00:00.000Z"));
			for (let i = 1; i <= 18; i += 1) {
				await saveWebMemoryFact(
					{
						content:
							i === 18
								? "Credential api_key=sk-test-secret-999999 and Bearer secret_tok_999999 must be masked"
								: `Remembered fact #${i}`,
						category: "work",
					},
					fs,
				);
			}
		} finally {
			vi.useRealTimers();
		}
		const allFacts = await listWebMemoryFacts(fs);
		expect(allFacts).toHaveLength(18);
		expect(allFacts.every((f) => /^mem-\d+-\d{6}-[a-z0-9]+$/.test(f.id))).toBe(
			true,
		);

		const block = formatWebMemoryFactsContext(allFacts, 15);
		expect(block).toContain("[Naia Memory Facts]");
		expect(block).toContain("[REDACTED]");
		expect(block).not.toContain("sk-test-secret-999999");
		expect(block).not.toContain("secret_tok_999999");
		const bulletLines = block
			.split("\n")
			.filter((line) => line.startsWith("- "));
		expect(bulletLines).toHaveLength(15);
		// Deterministic same-millisecond order: newest (#18) first, oldest (#1..#3) evicted
		expect(bulletLines[0]).toContain("[REDACTED]");
		expect(bulletLines[1]).toBe("- [work] Remembered fact #17");
		expect(bulletLines[14]).toBe("- [work] Remembered fact #4");
		expect(block).not.toContain("Remembered fact #3");

		// Verify maxChars=1200 cap with ellipsis truncation
		const longFacts = Array.from({ length: 15 }, (_, idx) => ({
			id: `mem-1700000000000-${String(idx + 1).padStart(6, "0")}-long`,
			content: `Long memory entry #${idx + 1}: ${"x".repeat(120)}`,
			category: "work",
			source: "web",
			namespace: "personal",
			createdAt: "2026-12-01T12:00:00.000Z",
			updatedAt: "2026-12-01T12:00:00.000Z",
		}));
		const capped = formatWebMemoryFactsContext(longFacts, 15);
		expect(capped.length).toBeLessThanOrEqual(1200);
		expect(capped.endsWith("...")).toBe(true);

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

	it("injects web memory in buildMemoryContext only for web direct engine turns (skips bridge engine)", async () => {
		const storage = new Map<string, string>();
		vi.stubGlobal("localStorage", {
			getItem: (key: string) => storage.get(key) ?? null,
			setItem: (key: string, value: string) => {
				storage.set(key, value);
			},
			removeItem: (key: string) => {
				storage.delete(key);
			},
			clear: () => {
				storage.clear();
			},
		});
		try {
			const fs = createMemoryWebFs();
			setWebFsForTests(fs);
			await saveWebMemoryFact(
				{ content: "Direct engine memory fact", category: "prefs" },
				fs,
			);

			setWebChatEngine("direct");
			const directCtx = await buildMemoryContext();
			expect(directCtx.memoryFacts).toContain("[Naia Memory Facts]");
			expect(directCtx.memoryFacts).toContain("Direct engine memory fact");

			setWebChatEngine("vivari-codex");
			const bridgeCtx = await buildMemoryContext();
			expect(bridgeCtx.memoryFacts).toBeUndefined();
		} finally {
			vi.unstubAllGlobals();
		}
	});

	it("isolates org:* facts from buildMemoryContext and vivari-workspace-rpc default memory operations", async () => {
		const storage = new Map<string, string>();
		vi.stubGlobal("localStorage", {
			getItem: (key: string) => storage.get(key) ?? null,
			setItem: (key: string, value: string) => {
				storage.set(key, value);
			},
			removeItem: (key: string) => {
				storage.delete(key);
			},
			clear: () => {
				storage.clear();
			},
		});
		try {
			const fs = createMemoryWebFs();
			setWebFsForTests(fs);
			const personal = await saveWebMemoryFact(
				{
					content: "Shared roadmap personal note",
					category: "prefs",
					namespace: "personal",
				},
				fs,
			);
			const orgAcme = await saveWebMemoryFact(
				{
					content: "Shared roadmap org:acme confidential",
					category: "work",
					namespace: "org:acme",
				},
				fs,
			);

			setWebChatEngine("direct");
			const directCtx = await buildMemoryContext();
			expect(directCtx.memoryFacts).toContain("Shared roadmap personal note");
			expect(directCtx.memoryFacts).not.toContain(
				"Shared roadmap org:acme confidential",
			);

			const handle = createVivariWorkspaceHandler({ fs });
			const defaultList = (await handle({ operation: "memory_list" })) as {
				facts: Array<{ id: string }>;
			};
			expect(defaultList.facts.map((f) => f.id)).toEqual([personal.id]);

			const orgList = (await handle({
				operation: "memory_list",
				namespace: "org:acme",
			})) as { facts: Array<{ id: string }> };
			expect(orgList.facts.map((f) => f.id)).toEqual([orgAcme.id]);

			const defaultSearch = (await handle({
				operation: "memory_search",
				query: "Shared roadmap",
			})) as { facts: Array<{ id: string }> };
			expect(defaultSearch.facts.map((f) => f.id)).toEqual([personal.id]);

			const orgSearch = (await handle({
				operation: "memory_search",
				query: "Shared roadmap",
				namespace: "org:acme",
			})) as { facts: Array<{ id: string }> };
			expect(orgSearch.facts.map((f) => f.id)).toEqual([orgAcme.id]);
		} finally {
			vi.unstubAllGlobals();
		}
	});

	it("supports naia-bridge contract: namespace/tags/sourcePath filtering and sensitive path + secret guards", async () => {
		const fs = createMemoryWebFs();
		setWebFsForTests(fs);

		// Router: default namespace = "personal", org:<id> allowed, tags & sourcePath preserved
		const personalFact = (await routeCommand("memory_save_fact", {
			content: "Personal release checklist api_key=sk-test-secret-999999",
			category: "ops",
			tags: ["release", "web"],
			sourcePath: "work/checklist.md",
		})) as {
			id: string;
			content: string;
			namespace: string;
			tags?: string[];
			sourcePath?: string;
		};
		expect(personalFact.namespace).toBe("personal");
		expect(personalFact.tags).toEqual(["release", "web"]);
		expect(personalFact.sourcePath).toBe("work/checklist.md");
		expect(personalFact.content).toContain("[REDACTED]");
		expect(personalFact.content).not.toContain("sk-test-secret-999999");

		const orgFact = (await routeCommand("memory_save_fact", {
			content: "Org release checklist for team alpha",
			namespace: "org:nextain",
			tags: ["release", "org"],
			sourcePath: "knowledge/org-guide.md",
		})) as {
			id: string;
			namespace: string;
			tags?: string[];
			sourcePath?: string;
		};
		expect(orgFact.namespace).toBe("org:nextain");

		// Namespace filtering via router
		const orgHits = (await routeCommand("memory_search_facts", {
			query: "release checklist",
			namespace: "org:nextain",
		})) as Array<{ id: string; namespace: string }>;
		expect(orgHits.map((h) => h.id)).toEqual([orgFact.id]);

		const personalHits = (await routeCommand("memory_search_facts", {
			query: "release checklist",
			namespace: "personal",
		})) as Array<{ id: string; namespace: string }>;
		expect(personalHits.map((h) => h.id)).toEqual([personalFact.id]);

		// Namespace & tags & sourcePath via ax-tools
		const toolSave = await executeAxTool(
			"skill_memory_save",
			{
				content: "Org sprint cadence is bi-weekly",
				namespace: "org:nextain",
				tags: ["sprint"],
				sourcePath: "work/sprint.md",
			},
			{ fs },
		);
		expect(toolSave.isError).toBeUndefined();
		const toolSearch = await executeAxTool(
			"skill_memory_search",
			{ query: "sprint", namespace: "org:nextain", limit: 5 },
			{ fs },
		);
		expect(toolSearch.isError).toBeUndefined();
		const parsedSearch = JSON.parse(toolSearch.output) as {
			count: number;
			hits: Array<{ namespace: string; tags?: string[]; sourcePath?: string }>;
		};
		expect(parsedSearch.count).toBe(1);
		expect(parsedSearch.hits[0]?.namespace).toBe("org:nextain");
		expect(parsedSearch.hits[0]?.tags).toEqual(["sprint"]);
		expect(parsedSearch.hits[0]?.sourcePath).toBe("work/sprint.md");

		// Sensitive path blocking on memory_save_fact
		for (const blockedPath of [
			"data-private/secrets.md",
			".ssh/id_ed25519",
			"keys/prod.pem",
			"work/data-private/notes.md",
		]) {
			await expect(
				routeCommand("memory_save_fact", {
					content: "Should be blocked",
					sourcePath: blockedPath,
				}),
			).rejects.toThrow("memory_sensitive_path_blocked");
		}

		// Sensitive path blocking & secret masking on KB scan/compile
		await fs.writeBytes(
			"naia-adk/work/data-private/secret.md",
			"# Private\nShould never be indexed",
		);
		await fs.writeBytes(
			"naia-adk/work/.ssh/config.txt",
			"Host prod\nIdentityFile id_rsa",
		);
		await fs.writeBytes(
			"naia-adk/knowledge/keys/api.json",
			JSON.stringify({ key: "top-secret" }),
		);
		await fs.writeBytes(
			"naia-adk/knowledge/public.md",
			"# Public Doc\nContains api_key=sk-test-secret-999999 in docs.",
		);

		const compiled = (await routeCommand("compile_knowledge", {
			scope: "guard-test",
		})) as { ok: boolean; sources: number };
		expect(compiled.ok).toBe(true);
		expect(compiled.sources).toBe(1);
		const kbRaw = (await routeCommand("read_naia_knowledge_kb", {
			scope: "guard-test",
		})) as string;
		expect(kbRaw).not.toContain("Should never be indexed");
		expect(kbRaw).not.toContain("IdentityFile");
		expect(kbRaw).not.toContain("top-secret");
		expect(kbRaw).not.toContain("sk-test-secret-999999");
		expect(kbRaw).toContain("[REDACTED]");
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
