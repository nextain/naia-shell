import { afterEach, describe, expect, it, vi } from "vitest";
import { createMemoryWebFs } from "../web-fs";
import {
	WEB_KB_UPDATED_EVENT,
	compileWorkspaceKb,
	flushWorkspaceKbAutoCompile,
	importWebKnowledgeFiles,
	isKbIndexablePath,
	listWorkspaceKbSources,
	notifyWorkspaceKbMutation,
	searchWorkspaceKb,
} from "../web-kb-bridge";

describe("web-kb-bridge", () => {
	it("scans OPFS knowledge/ and work/docs/ while skipping hidden entries", async () => {
		const fs = createMemoryWebFs();
		await fs.writeBytes(
			"naia-adk/knowledge/architecture.md",
			"# Architecture\nZero-Fork Codex runs inside browser Vivari.",
		);
		await fs.writeBytes(
			"naia-adk/work/docs/notes.txt",
			"Project timeline for Q4 release.",
		);
		await fs.writeBytes("naia-adk/knowledge/.hidden.md", "Should be skipped");
		await fs.writeBytes("naia-adk/work/docs/image.png", Uint8Array.of(1, 2, 3));

		const sources = await listWorkspaceKbSources(fs);
		expect(sources.map((s) => s.path)).toEqual([
			"knowledge/architecture.md",
			"work/docs/notes.txt",
		]);
		expect(sources.every((s) => s.bytes > 0)).toBe(true);
	});

	it("compiles OPFS markdown sources with kb-compiler, persists kb.json, and searches via BM25", async () => {
		const fs = createMemoryWebFs();
		await fs.writeBytes(
			"naia-adk/knowledge/vivari.md",
			[
				"# Vivari Web Runtime",
				"Vivari provides a sandboxed Linux runtime with OPFS workspace mounts.",
				"",
				"## Approval Policy",
				"All host writes require explicit user approval via the modal.",
			].join("\n"),
		);
		await fs.writeBytes(
			"naia-adk/work/docs/deploy.md",
			[
				"# Deployment Checklist",
				"Build both dev and prod web bundles with cross-origin isolation headers.",
			].join("\n"),
		);

		const compiled = await compileWorkspaceKb({ scope: "workspace" }, fs);
		expect(compiled.scope).toBe("workspace");
		expect(compiled.sources).toBe(2);
		expect(compiled.cards).toBeGreaterThan(0);

		const persisted = await fs.readText(
			"naia-adk/naia-settings/knowledge/workspace/kb.json",
		);
		expect(persisted).toBeTruthy();

		const result = await searchWorkspaceKb(
			{ query: "cross-origin isolation bundles", scope: "workspace", limit: 5 },
			fs,
		);
		expect(result.scope).toBe("workspace");
		expect(result.totalCards).toBe(compiled.cards);
		expect(result.hits.length).toBeGreaterThan(0);
		expect(result.hits[0]?.sourceUris.some((u) => u.includes("deploy.md"))).toBe(
			true,
		);
	});

	it("auto-compiles on search when kb.json is missing and rejects invalid scope", async () => {
		const fs = createMemoryWebFs();
		await fs.writeBytes(
			"naia-adk/knowledge/onboarding.md",
			"# Onboarding\nNew members read AGENTS.md first.",
		);

		const res = await searchWorkspaceKb({ query: "AGENTS onboarding" }, fs);
		expect(res.scope).toBe("workspace");
		expect(res.hits.length).toBeGreaterThan(0);

		await expect(
			compileWorkspaceKb({ scope: "../escape" }, fs),
		).rejects.toThrow();
	});

	it("blocks sensitive directories (data-private/, .ssh/, keys/) from scanning and masks secrets on compile", async () => {
		const fs = createMemoryWebFs();
		await fs.writeBytes(
			"naia-adk/work/data-private/private-note.md",
			"# Private\nConfidential data",
		);
		await fs.writeBytes(
			"naia-adk/work/.ssh/config.txt",
			"Host internal",
		);
		await fs.writeBytes(
			"naia-adk/knowledge/keys/service.json",
			JSON.stringify({ secret: "raw" }),
		);
		await fs.writeBytes(
			"naia-adk/work/safe-note.md",
			"# Safe Note\nUse api_key=sk-test-secret-999999 carefully.",
		);

		const sources = await listWorkspaceKbSources(fs);
		expect(sources.map((s) => s.path)).toEqual(["work/safe-note.md"]);

		await compileWorkspaceKb({ scope: "sec-test" }, fs);
		const persisted = await fs.readText(
			"naia-adk/naia-settings/knowledge/sec-test/kb.json",
		);
		expect(persisted).toBeTruthy();
		expect(persisted).not.toContain("sk-test-secret-999999");
		expect(persisted).toContain("[REDACTED]");
	});

	afterEach(async () => {
		await flushWorkspaceKbAutoCompile();
		vi.restoreAllMocks();
	});

	it("isKbIndexablePath validates work/ and knowledge/ doc paths while blocking hidden, settings, binary, and sensitive paths", () => {
		expect(isKbIndexablePath("naia-adk/work/docs/guide.md")).toBe(true);
		expect(isKbIndexablePath("opfs://naia-adk/work/notes.txt")).toBe(true);
		expect(isKbIndexablePath("naia-adk/knowledge/faq.CSV")).toBe(true);
		expect(isKbIndexablePath("opfs://naia-adk/knowledge/nested/data.json")).toBe(
			true,
		);

		expect(
			isKbIndexablePath("naia-adk/naia-settings/knowledge/workspace/kb.json"),
		).toBe(false);
		expect(isKbIndexablePath("naia-adk/work/docs/.hidden.md")).toBe(false);
		expect(isKbIndexablePath("naia-adk/work/.secret/doc.md")).toBe(false);
		expect(isKbIndexablePath("naia-adk/work/docs/photo.png")).toBe(false);
		expect(isKbIndexablePath("naia-adk/work/data-private/memo.md")).toBe(false);
		expect(isKbIndexablePath("naia-adk/work/.ssh/config.txt")).toBe(false);
		expect(isKbIndexablePath("naia-adk/knowledge/keys/api.json")).toBe(false);
		expect(isKbIndexablePath("naia-adk/work/../escape.md")).toBe(false);
		expect(isKbIndexablePath("naia-adk/work")).toBe(false);
	});

	it("debounces and coalesces auto-compile on write/delete, ignores naia-settings and sensitive paths, and emits naia:kb-updated", async () => {
		const fs = createMemoryWebFs();
		const events: Array<{ scope: string; sources: number; cards: number }> = [];
		const fakeWindow = {
			dispatchEvent: vi.fn((ev: Event) => {
				const custom = ev as CustomEvent<{
					scope: string;
					sources: number;
					cards: number;
				}>;
				if (custom.type === WEB_KB_UPDATED_EVENT && custom.detail) {
					events.push(custom.detail);
				}
				return true;
			}),
		};
		vi.stubGlobal("window", fakeWindow);
		try {
			await fs.writeBytes(
				"naia-adk/work/docs/first.md",
				"# First Doc\nAlpha release architecture notes.",
			);
			await fs.writeBytes(
				"naia-adk/work/docs/second.md",
				"# Second Doc\nBeta rollout verification steps.",
			);
			notifyWorkspaceKbMutation("naia-adk/work/docs/first.md", {
				delayMs: 50,
				fs,
			});
			notifyWorkspaceKbMutation("naia-adk/work/docs/second.md", {
				delayMs: 50,
				fs,
			});

			await flushWorkspaceKbAutoCompile();
			expect(events.length).toBe(1);
			expect(events[0]?.sources).toBe(2);
			expect(events[0]?.cards).toBeGreaterThan(0);

			// Ignored paths must not trigger another compilation
			notifyWorkspaceKbMutation(
				"naia-adk/naia-settings/knowledge/workspace/kb.json",
				{ delayMs: 10, fs },
			);
			notifyWorkspaceKbMutation("naia-adk/work/data-private/secret.md", {
				delayMs: 10,
				fs,
			});
			await flushWorkspaceKbAutoCompile();
			expect(events.length).toBe(1);

			// Deleting a document triggers recompile and updates source count
			await fs.removeFile?.("naia-adk/work/docs/second.md");
			notifyWorkspaceKbMutation("naia-adk/work/docs/second.md", {
				delayMs: 20,
				fs,
			});
			await flushWorkspaceKbAutoCompile();
			expect(events.length).toBe(2);
			expect(events[1]?.sources).toBe(1);
		} finally {
			vi.unstubAllGlobals();
		}
	});

	it("importWebKnowledgeFiles validates extension/size/traversal, writes to work/docs, compiles, and emits event", async () => {
		const fs = createMemoryWebFs();
		const dispatched: string[] = [];
		vi.stubGlobal("window", {
			dispatchEvent: vi.fn((ev: Event) => {
				dispatched.push(ev.type);
				return true;
			}),
		});
		try {
			const validMd = new File(
				["# Company Handbook\nAll docs in work/docs are auto-indexed."],
				"handbook.md",
				{ type: "text/markdown" },
			);
			const invalidExt = new File(["binary"], "diagram.png", {
				type: "image/png",
			});
			const emptyFile = new File([""], "empty.txt", { type: "text/plain" });
			const oversizeFile = new File(
				["a".repeat(512 * 1024 + 10)],
				"huge.md",
				{ type: "text/markdown" },
			);
			const traversalFile = new File(["# Evil"], "../escape.md", {
				type: "text/markdown",
			});
			const hiddenFile = new File(["# Hidden"], ".env.md", {
				type: "text/markdown",
			});

			const res = await importWebKnowledgeFiles(
				[
					validMd,
					invalidExt,
					emptyFile,
					oversizeFile,
					traversalFile,
					hiddenFile,
				],
				fs,
			);

			expect(res.imported).toEqual(["work/docs/handbook.md"]);
			expect(res.skipped.map((s) => s.name)).toEqual([
				"diagram.png",
				"empty.txt",
				"huge.md",
				"../escape.md",
				".env.md",
			]);
			expect(res.compiled.sources).toBe(1);
			expect(res.compiled.cards).toBeGreaterThan(0);
			expect(await fs.readText("naia-adk/work/docs/handbook.md")).toContain(
				"Company Handbook",
			);
			expect(dispatched).toContain(WEB_KB_UPDATED_EVENT);
		} finally {
			vi.unstubAllGlobals();
		}
	});

	it("automatically triggers debounced compile on WebFs writeBytes/removeDir and serializes overlapping compilations", async () => {
		const fs = createMemoryWebFs();
		const events: Array<{ scope: string; sources: number; cards: number }> = [];
		vi.stubGlobal("window", {
			dispatchEvent: vi.fn((ev: Event) => {
				const custom = ev as CustomEvent<{
					scope: string;
					sources: number;
					cards: number;
				}>;
				if (custom.type === WEB_KB_UPDATED_EVENT && custom.detail) {
					events.push(custom.detail);
				}
				return true;
			}),
		});
		try {
			// Direct WebFs write automatically schedules auto-compile without manual notify call
			await fs.writeBytes(
				"naia-adk/work/docs/auto.md",
				"# Auto Indexed\nWritten directly through WebFs.",
			);
			await flushWorkspaceKbAutoCompile();
			expect(events.length).toBe(1);
			expect(events[0]?.sources).toBe(1);

			// Directory removal under work/ triggers recompile to 0 sources
			await fs.removeDir?.("naia-adk/work/docs");
			await flushWorkspaceKbAutoCompile();
			expect(events.length).toBe(2);
			expect(events[1]?.sources).toBe(0);

			// Overlapping mutation during in-flight compilation runs exactly one trailing recompile
			let releaseFirstRead: (() => void) | null = null;
			let blockedOnce = false;
			const origReadText = fs.readText.bind(fs);
			const slowFs = {
				...fs,
				async readText(path: string) {
					if (!blockedOnce && path.endsWith("one.md")) {
						blockedOnce = true;
						await new Promise<void>((resolve) => {
							releaseFirstRead = resolve;
						});
					}
					return origReadText(path);
				},
			};
			await fs.writeBytes("naia-adk/work/docs/one.md", "# One\nFirst doc.");
			await flushWorkspaceKbAutoCompile();
			const beforeOverlap = events.length;

			notifyWorkspaceKbMutation("naia-adk/work/docs/one.md", {
				delayMs: 0,
				fs: slowFs,
			});
			const flushPromise = flushWorkspaceKbAutoCompile();
			// Wait a tick for the in-flight compile to hit the blocked readText
			await new Promise((r) => setTimeout(r, 15));
			await fs.writeBytes("naia-adk/work/docs/two.md", "# Two\nSecond doc.");
			notifyWorkspaceKbMutation("naia-adk/work/docs/two.md", {
				delayMs: 0,
				fs: slowFs,
			});
			(releaseFirstRead as (() => void) | null)?.();
			await flushPromise;

			// First compile + 1 trailing compile = 2 events, final compile sees both docs
			expect(events.length - beforeOverlap).toBe(2);
			expect(events[events.length - 1]?.sources).toBe(2);
		} finally {
			vi.unstubAllGlobals();
		}
	});
});
