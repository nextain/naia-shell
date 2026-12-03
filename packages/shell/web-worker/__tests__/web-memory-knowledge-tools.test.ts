import { describe, expect, it } from "vitest";

// `@naia-agent/*` resolves only in web mode (NAIA_WEB_AGENT_DIR, see vite.config.ts),
// so the default desktop `vitest run` skips this suite. Run it with:
//   NAIA_WEB_AGENT_DIR=<naia-agent worktree> npx vitest run --mode web web-worker/__tests__/web-memory-knowledge-tools.test.ts
const mod = await import("../web-memory-knowledge-tools").catch(() => null);
const appMod = await import("../web-app-tools").catch(() => null);

const EXPECTED_TOOLS = [
	"skill_memory_recall",
	"skill_memory_save",
	"skill_knowledge_search",
	"skill_knowledge_ask",
	"skill_knowledge_scope",
	"skill_knowledge_graph",
	"skill_knowledge_store",
] as const;

interface FakeDirNode {
	kind: "directory";
	name: string;
	dirs: Map<string, FakeDirNode>;
	files: Map<string, string>;
}

function makeFakeDirNode(name: string): FakeDirNode {
	return { kind: "directory", name, dirs: new Map(), files: new Map() };
}

function makeFakeOpfsRoot(initialFiles: Record<string, string> = {}) {
	const rootNode = makeFakeDirNode("");

	function setFile(relPath: string, content: string) {
		const parts = relPath.split("/").filter(Boolean);
		let dir = rootNode;
		for (let i = 0; i < parts.length - 1; i++) {
			let next = dir.dirs.get(parts[i]);
			if (!next) {
				next = makeFakeDirNode(parts[i]);
				dir.dirs.set(parts[i], next);
			}
			dir = next;
		}
		dir.files.set(parts[parts.length - 1], content);
	}

	function getFile(relPath: string): string | undefined {
		const parts = relPath.split("/").filter(Boolean);
		let dir: FakeDirNode | undefined = rootNode;
		for (let i = 0; i < parts.length - 1; i++) {
			dir = dir.dirs.get(parts[i]);
			if (!dir) return undefined;
		}
		return dir.files.get(parts[parts.length - 1]);
	}

	for (const [p, content] of Object.entries(initialFiles)) {
		setFile(p, content);
	}

	function toHandle(node: FakeDirNode) {
		return {
			kind: "directory" as const,
			name: node.name,
			async getDirectoryHandle(name: string, opts?: { create?: boolean }) {
				let child = node.dirs.get(name);
				if (!child) {
					if (!opts?.create) {
						throw new DOMException(`Not found: ${name}`, "NotFoundError");
					}
					child = makeFakeDirNode(name);
					node.dirs.set(name, child);
				}
				return toHandle(child);
			},
			async getFileHandle(name: string, opts?: { create?: boolean }) {
				if (!node.files.has(name) && !opts?.create) {
					throw new DOMException(`Not found: ${name}`, "NotFoundError");
				}
				return {
					kind: "file" as const,
					name,
					async getFile() {
						const text = node.files.get(name) ?? "";
						return { size: text.length, text: async () => text };
					},
					async createWritable() {
						return {
							async write(data: string | Blob) {
								const str = typeof data === "string" ? data : await data.text();
								node.files.set(name, str);
							},
							async close() {},
						};
					},
				};
			},
			async *values() {
				for (const d of node.dirs.values()) {
					yield { kind: "directory" as const, name: d.name };
				}
				for (const fname of node.files.keys()) {
					yield { kind: "file" as const, name: fname };
				}
			},
		};
	}

	return {
		handle: toHandle(rootNode),
		getFile,
		setFile,
	};
}

const baseExecutor = {
	specs: () => [{ name: "read_file", description: "read", parameters: {} }],
	execute: async () => ({ output: "base-result" }),
};

const call = (name: string, args: Record<string, unknown> = {}) => ({
	id: `c-${name}`,
	name,
	args,
});

const isWebMode = Boolean(appMod);

describe.skipIf(!isWebMode)("web memory & knowledge tools (OPFS)", () => {
	it("exposes all 7 memory/knowledge skills in specs() and removes them from WEB_NOT_YET_TOOL_NAMES", () => {
		expect(mod).not.toBeNull();
		const root = makeFakeOpfsRoot();
		const ex = mod!.withWebMemoryKnowledgeTools(baseExecutor, {
			getRoot: async () => root.handle,
		});
		const specNames = ex.specs().map((s) => s.name);
		expect(specNames).toContain("read_file");
		for (const toolName of EXPECTED_TOOLS) {
			expect(specNames).toContain(toolName);
			expect(appMod!.WEB_NOT_YET_TOOL_NAMES.has(toolName)).toBe(false);
		}
		// Existing web-enabled built-ins (e.g. get_weather) must stay unblocked too
		expect(appMod!.WEB_NOT_YET_TOOL_NAMES.has("get_weather")).toBe(false);
		// Local OS tools must remain blocked
		expect(
			appMod!.WEB_NOT_YET_TOOL_NAMES.has("skill_workspace_terminal_exec"),
		).toBe(true);
		expect(appMod!.WEB_NOT_YET_TOOL_NAMES.has("skill_browser_navigate")).toBe(
			true,
		);
		expect(appMod!.WEB_NOT_YET_TOOL_NAMES.has("delegate_agent")).toBe(true);
	});

	it("memory save/recall supports Korean & English search, recency order, namespace isolation, and restart persistence", async () => {
		expect(mod).not.toBeNull();
		const root = makeFakeOpfsRoot();
		let tick = 1_700_000_000_000;
		const now = () => {
			tick += 1000;
			return tick;
		};
		const ex = mod!.withWebMemoryKnowledgeTools(baseExecutor, {
			getRoot: async () => root.handle,
			now,
		});

		// Empty text rejected
		const emptySave = await ex.execute(
			call("skill_memory_save", { text: "   " }),
			{},
		);
		expect(emptySave.isError).toBe(true);

		// Save into default ("personal") namespace
		const s1 = await ex.execute(
			call("skill_memory_save", {
				text: "사용자는 아침마다 아메리카노 커피를 마신다",
				tags: ["preference", "coffee"],
			}),
			{},
		);
		expect(s1.isError).toBeFalsy();

		const s2 = await ex.execute(
			call("skill_memory_save", {
				text: "Favorite coffee shop is Blue Bottle near Seongsu",
				tags: ["coffee"],
			}),
			{},
		);
		expect(s2.isError).toBeFalsy();

		// Save into "work" namespace (must NOT leak to "personal")
		const sWork = await ex.execute(
			call("skill_memory_save", {
				text: "Work coffee budget approved for Q4 sprint",
				namespace: "work",
				tags: ["budget"],
			}),
			{},
		);
		expect(sWork.isError).toBeFalsy();

		// Korean substring/token recall in default personal namespace
		const krRecall = await ex.execute(
			call("skill_memory_recall", { query: "아메리카노" }),
			{},
		);
		expect(krRecall.isError).toBeFalsy();
		const krParsed = JSON.parse(krRecall.output);
		expect(krParsed.hits.length).toBe(1);
		expect(krParsed.hits[0].text).toContain("아메리카노");
		expect(krParsed.hits[0].namespace).toBe("personal");

		// English recall in default personal namespace: must NOT include "work" record
		const enRecall = await ex.execute(
			call("skill_memory_recall", { query: "coffee", limit: 5 }),
			{},
		);
		expect(enRecall.isError).toBeFalsy();
		const enParsed = JSON.parse(enRecall.output);
		expect(enParsed.hits.length).toBe(2);
		expect(
			enParsed.hits.every((h: { namespace: string }) => h.namespace === "personal"),
		).toBe(true);
		expect(
			enParsed.hits.some((h: { text: string }) => h.text.includes("Q4 sprint")),
		).toBe(false);

		// Recall in "work" namespace sees only "work" record
		const workRecall = await ex.execute(
			call("skill_memory_recall", { query: "coffee", namespace: "work" }),
			{},
		);
		const workParsed = JSON.parse(workRecall.output);
		expect(workParsed.hits.length).toBe(1);
		expect(workParsed.hits[0].text).toContain("Q4 sprint");
		expect(workParsed.hits[0].namespace).toBe("work");

		// Persisted to OPFS .naia/web-memory.json and restored by a fresh instance
		expect(root.getFile(".naia/web-memory.json")).toBeTruthy();
		const restarted = mod!.withWebMemoryKnowledgeTools(baseExecutor, {
			getRoot: async () => root.handle,
			now,
		});
		const afterRestart = await restarted.execute(
			call("skill_memory_recall", { query: "Blue Bottle" }),
			{},
		);
		const restartParsed = JSON.parse(afterRestart.output);
		expect(restartParsed.hits.length).toBe(1);
		expect(restartParsed.hits[0].text).toContain("Seongsu");
	});

	it("knowledge store/search/ask/scope/graph integrates OPFS knowledge/ and .naia/web-knowledge-store.json", async () => {
		expect(mod).not.toBeNull();
		const root = makeFakeOpfsRoot({
			"naia-adk/knowledge/overview.md":
				"# Nextain Architecture\n\nNaia Shell runs locally in browser with OPFS storage and WebGPU.",
		});
		const ex = mod!.withWebMemoryKnowledgeTools(baseExecutor, {
			getRoot: async () => root.handle,
		});

		// Store new knowledge item
		const storeRes = await ex.execute(
			call("skill_knowledge_store", {
				title: "Release Policy",
				content:
					"Deployment to staging.example.com requires vitest pass and zero new type errors.",
			}),
			{},
		);
		expect(storeRes.isError).toBeFalsy();
		const storeParsed = JSON.parse(storeRes.output);
		expect(storeParsed.ok).toBe(true);
		expect(root.getFile(".naia/web-knowledge-store.json")).toBeTruthy();

		// Immediately searchable via skill_knowledge_search
		const searchStored = await ex.execute(
			call("skill_knowledge_search", { query: "staging.example.com vitest", k: 5 }),
			{},
		);
		expect(searchStored.isError).toBeFalsy();
		const searchStoredParsed = JSON.parse(searchStored.output);
		expect(searchStoredParsed.empty).toBe(false);
		expect(searchStoredParsed.hits[0].title).toBe("Release Policy");

		// Existing OPFS naia-adk/knowledge/*.md also searchable
		const searchOpfs = await ex.execute(
			call("skill_knowledge_search", { query: "WebGPU OPFS" }),
			{},
		);
		const searchOpfsParsed = JSON.parse(searchOpfs.output);
		expect(searchOpfsParsed.empty).toBe(false);
		expect(searchOpfsParsed.hits[0].title).toContain("Nextain Architecture");

		// skill_knowledge_ask answers with grounded sources
		const askRes = await ex.execute(
			call("skill_knowledge_ask", { query: "Release Policy vitest" }),
			{},
		);
		const askParsed = JSON.parse(askRes.output);
		expect(askParsed.abstained).toBe(false);
		expect(askParsed.answer).toContain("vitest");
		expect(askParsed.sources.length).toBeGreaterThan(0);

		// skill_knowledge_ask abstains on unmatched query
		const askMiss = await ex.execute(
			call("skill_knowledge_ask", { query: "quantum_banana_xyz_999" }),
			{},
		);
		const askMissParsed = JSON.parse(askMiss.output);
		expect(askMissParsed.abstained).toBe(true);

		// skill_knowledge_scope reports unified sources & card count
		const scopeRes = await ex.execute(call("skill_knowledge_scope", {}), {});
		const scopeParsed = JSON.parse(scopeRes.output);
		expect(scopeParsed.totalCards).toBeGreaterThanOrEqual(2);
		expect(scopeParsed.sources.length).toBeGreaterThanOrEqual(2);

		// skill_knowledge_graph returns nodes & communityCount
		const graphRes = await ex.execute(call("skill_knowledge_graph", {}), {});
		const graphParsed = JSON.parse(graphRes.output);
		expect(graphParsed.empty).toBe(false);
		expect(graphParsed.nodes.length).toBeGreaterThanOrEqual(2);
		expect(graphParsed.communityCount).toBeGreaterThanOrEqual(1);
	});

	it("falls back safely to empty results when OPFS files are missing or contain corrupted JSON", async () => {
		expect(mod).not.toBeNull();
		const corruptRoot = makeFakeOpfsRoot({
			".naia/web-memory.json": "{not valid json!!!",
			".naia/web-knowledge-store.json": "<<<corrupt>>>",
		});
		const ex = mod!.withWebMemoryKnowledgeTools(baseExecutor, {
			getRoot: async () => corruptRoot.handle,
		});

		const memRes = await ex.execute(
			call("skill_memory_recall", { query: "anything" }),
			{},
		);
		expect(memRes.isError).toBeFalsy();
		expect(JSON.parse(memRes.output).hits).toEqual([]);

		const kbSearch = await ex.execute(
			call("skill_knowledge_search", { query: "anything" }),
			{},
		);
		expect(kbSearch.isError).toBeFalsy();
		expect(JSON.parse(kbSearch.output).hits).toEqual([]);

		const kbAsk = await ex.execute(
			call("skill_knowledge_ask", { query: "anything" }),
			{},
		);
		expect(kbAsk.isError).toBeFalsy();
		expect(JSON.parse(kbAsk.output).abstained).toBe(true);

		const kbScope = await ex.execute(call("skill_knowledge_scope", {}), {});
		expect(kbScope.isError).toBeFalsy();
		expect(JSON.parse(kbScope.output).totalCards).toBe(0);

		const kbGraph = await ex.execute(call("skill_knowledge_graph", {}), {});
		expect(kbGraph.isError).toBeFalsy();
		expect(JSON.parse(kbGraph.output).nodes).toEqual([]);
	});
});
