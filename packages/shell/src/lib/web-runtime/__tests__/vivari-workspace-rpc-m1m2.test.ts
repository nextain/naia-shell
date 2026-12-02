import { describe, expect, it, vi } from "vitest";
import { buildVivariCodexDeveloperInstructions } from "../vivari-adk-skills";
import { createVivariCodexEngine } from "../vivari-codex-engine";
import {
	createVivariWorkspaceDispatcher,
	createVivariWorkspaceHandler,
} from "../vivari-workspace-rpc";
import { createMemoryWebFs } from "../web-fs";

describe("vivari-workspace-rpc M1+M2 operations", () => {
	it("handles skill_list and skill_read and denies traversal", async () => {
		const fs = createMemoryWebFs();
		await fs.writeBytes(
			"naia-adk/.agents/skills/report/SKILL.md",
			"---\nname: report\ndescription: Build reports\n---\n# Report",
		);
		const dispatch = createVivariWorkspaceDispatcher({ fs });

		const listRes = await dispatch({
			method: "guest/workspace",
			params: { id: "workspace-1", request: { operation: "skill_list" } },
		});
		expect(listRes).toEqual({
			method: "guest/workspaceResult",
			params: {
				id: "workspace-1",
				result: {
					skills: [
						{
							name: "report",
							description: "Build reports",
							path: ".agents/skills/report/SKILL.md",
						},
					],
				},
			},
		});

		const readRes = await dispatch({
			method: "guest/workspace",
			params: {
				id: "workspace-2",
				request: { operation: "skill_read", name: "report" },
			},
		});
		expect(readRes).toMatchObject({
			method: "guest/workspaceResult",
			params: {
				id: "workspace-2",
				result: { skill: { name: "report" } },
			},
		});

		const denied = await dispatch({
			method: "guest/workspace",
			params: {
				id: "workspace-3",
				request: { operation: "skill_read", path: "../secret.md" },
			},
		});
		expect(denied).toEqual({
			method: "guest/workspaceResult",
			params: { id: "workspace-3", error: "vivari_mount_denied" },
		});
	});

	it("runs read ax_tool directly and enforces authorizeWrite for write ax_tool", async () => {
		const fs = createMemoryWebFs();
		const denyDispatch = createVivariWorkspaceDispatcher({ fs });

		// Read AX tool works without authorizeWrite
		const readRes = await denyDispatch({
			method: "guest/workspace",
			params: {
				id: "workspace-1",
				request: {
					operation: "ax_tool",
					tool: "skill_ax_schedule_list",
					args: { scope: "all" },
				},
			},
		});
		expect(readRes).toMatchObject({
			method: "guest/workspaceResult",
			params: {
				id: "workspace-1",
				result: { isError: false },
			},
		});

		// Write AX tool fails closed without approval
		const deniedWrite = await denyDispatch({
			method: "guest/workspace",
			params: {
				id: "workspace-2",
				request: {
					operation: "ax_tool",
					tool: "skill_ax_doc_write",
					args: { path: "work/docs/plan.md", content: "# Plan" },
				},
			},
		});
		expect(deniedWrite).toEqual({
			method: "guest/workspaceResult",
			params: { id: "workspace-2", error: "vivari_workspace_write_denied" },
		});
		expect(await fs.readText("naia-adk/work/docs/plan.md")).toBeNull();

		// Write AX tool succeeds with approval
		const authorizeWrite = vi.fn(async () => true);
		const allowDispatch = createVivariWorkspaceDispatcher({
			fs,
			authorizeWrite,
		});
		const okWrite = await allowDispatch({
			method: "guest/workspace",
			params: {
				id: "workspace-3",
				request: {
					operation: "ax_tool",
					tool: "skill_ax_doc_write",
					args: { path: "work/docs/plan.md", content: "# Plan" },
				},
			},
		});
		expect(okWrite).toMatchObject({
			method: "guest/workspaceResult",
			params: {
				id: "workspace-3",
				result: { isError: false },
			},
		});
		expect(authorizeWrite).toHaveBeenCalledOnce();
		expect(await fs.readText("naia-adk/work/docs/plan.md")).toBe("# Plan");
	});

	it("enforces write approval on memory_save/delete and kb_compile while allowing reads", async () => {
		const fs = createMemoryWebFs();
		await fs.writeBytes(
			"naia-adk/knowledge/spec.md",
			"# Spec\nZero-fork Codex architecture.",
		);

		const denyDispatch = createVivariWorkspaceDispatcher({ fs });
		expect(
			await denyDispatch({
				method: "guest/workspace",
				params: {
					id: "workspace-1",
					request: { operation: "memory_save", content: "secret fact" },
				},
			}),
		).toEqual({
			method: "guest/workspaceResult",
			params: { id: "workspace-1", error: "vivari_workspace_write_denied" },
		});
		expect(
			await denyDispatch({
				method: "guest/workspace",
				params: {
					id: "workspace-2",
					request: { operation: "kb_compile", scope: "workspace" },
				},
			}),
		).toEqual({
			method: "guest/workspaceResult",
			params: { id: "workspace-2", error: "vivari_workspace_write_denied" },
		});

		const authorizeWrite = vi.fn(async () => true);
		const allowDispatch = createVivariWorkspaceDispatcher({
			fs,
			authorizeWrite,
		});
		const savedRes = (await allowDispatch({
			method: "guest/workspace",
			params: {
				id: "workspace-3",
				request: {
					operation: "memory_save",
					content: "User likes concise summaries",
					category: "style",
				},
			},
		})) as { params: { result: { fact: { id: string } } } };
		const factId = savedRes.params.result.fact.id;
		expect(factId).toBeTruthy();

		const searchRes = await allowDispatch({
			method: "guest/workspace",
			params: {
				id: "workspace-4",
				request: { operation: "memory_search", query: "concise" },
			},
		});
		expect(searchRes).toMatchObject({
			method: "guest/workspaceResult",
			params: { id: "workspace-4", result: { facts: [{ id: factId }] } },
		});

		const delDenied = await denyDispatch({
			method: "guest/workspace",
			params: {
				id: "workspace-5",
				request: { operation: "memory_delete", id: factId },
			},
		});
		expect(delDenied).toEqual({
			method: "guest/workspaceResult",
			params: { id: "workspace-5", error: "vivari_workspace_write_denied" },
		});

		const compileRes = await allowDispatch({
			method: "guest/workspace",
			params: {
				id: "workspace-6",
				request: { operation: "kb_compile", scope: "workspace" },
			},
		});
		expect(compileRes).toMatchObject({
			method: "guest/workspaceResult",
			params: { id: "workspace-6", result: { scope: "workspace", sources: 1 } },
		});

		const kbSearchRes = await denyDispatch({
			method: "guest/workspace",
			params: {
				id: "workspace-7",
				request: {
					operation: "kb_search",
					query: "Zero-fork Codex",
					scope: "workspace",
				},
			},
		});
		expect(kbSearchRes).toMatchObject({
			method: "guest/workspaceResult",
			params: { id: "workspace-7", result: { scope: "workspace" } },
		});
	});

	it("passes dynamic developer instructions from buildInstructions into CodexAppServer before thread/start", async () => {
		const seenOptions: unknown[] = [];
		const engine = createVivariCodexEngine({
			origin: "test-double",
			getSession: () => ({ token: "tok-1" }),
			emit: () => {},
			buildInstructions: async () => "ENRICHED_DEV_INSTRUCTIONS",
			createAppServer: () => ({
				async request(req) {
					if (req.method === "thread/start") return { thread: { id: "th1" } };
					if (req.method === "turn/start") return { turn: { id: "tu1" } };
					return {};
				},
				setEventHandler() {},
				setSessionOptions(opts) {
					seenOptions.push(opts);
				},
				set_code_executor() {},
				free() {},
			}),
		});

		engine.sendLine(
			JSON.stringify({
				type: "chat_request",
				requestId: "r1",
				messages: [{ role: "user", content: "hello" }],
			}),
		);
		await new Promise((r) => setTimeout(r, 20));
		expect(
			seenOptions.some(
				(o) =>
					(o as { instructions?: { developer?: string } })?.instructions
						?.developer === "ENRICHED_DEV_INSTRUCTIONS",
			),
		).toBe(true);
		engine.dispose();
	});

	it("requires authorizeWrite for skill_ax_hwpx_fill and returns distinct domain error codes", async () => {
		const fs = createMemoryWebFs();
		const denyDispatch = createVivariWorkspaceDispatcher({ fs });

		const hwpxDenied = await denyDispatch({
			method: "guest/workspace",
			params: {
				id: "workspace-10",
				request: {
					operation: "ax_tool",
					tool: "skill_ax_hwpx_fill",
					args: {
						markdownPath: "work/docs/plan.md",
						outputPath: "work/docs/plan.hwpx",
					},
				},
			},
		});
		expect(hwpxDenied).toEqual({
			method: "guest/workspaceResult",
			params: { id: "workspace-10", error: "vivari_workspace_write_denied" },
		});

		const allowDispatch = createVivariWorkspaceDispatcher({
			fs,
			authorizeWrite: async () => true,
		});

		const emptyFact = await allowDispatch({
			method: "guest/workspace",
			params: {
				id: "workspace-11",
				request: { operation: "memory_save", content: "   " },
			},
		});
		expect(emptyFact).toEqual({
			method: "guest/workspaceResult",
			params: { id: "workspace-11", error: "memory_fact_empty" },
		});

		const hugeFact = await allowDispatch({
			method: "guest/workspace",
			params: {
				id: "workspace-12",
				request: { operation: "memory_save", content: "x".repeat(9000) },
			},
		});
		expect(hugeFact).toEqual({
			method: "guest/workspaceResult",
			params: { id: "workspace-12", error: "memory_fact_too_large" },
		});

		const badScope = await allowDispatch({
			method: "guest/workspace",
			params: {
				id: "workspace-13",
				request: {
					operation: "kb_search",
					query: "test",
					scope: "../bad",
				},
			},
		});
		expect(badScope).toEqual({
			method: "guest/workspaceResult",
			params: { id: "workspace-13", error: "invalid_kb_scope" },
		});
	});

	it("builds persona baseInstructions, omits when personaDisabled, and resets threadId when persona changes", async () => {
		const wiring = (await import("../vivari-codex-wiring")) as {
			buildVivariCodexBaseInstructions?: (config?: Record<string, unknown> | null) => string | null;
		};
		expect(typeof wiring.buildVivariCodexBaseInstructions).toBe("function");

		const activeConfig = {
			agentName: "나이아",
			userName: "루크",
			honorific: "대표님",
			speechStyle: "formal",
			persona: "활발하고 상냥함",
			locale: "ko",
			personaDisabled: false,
		};
		const basePrompt = wiring.buildVivariCodexBaseInstructions?.(activeConfig);
		expect(basePrompt).toBeTruthy();
		expect(basePrompt).toContain("나이아");
		expect(basePrompt).toContain("루크");
		expect(basePrompt).toContain("대표님");
		expect(basePrompt).toContain("활발하고 상냥함");
		expect(basePrompt).toMatch(/never.*codex|not.*codex/i);

		expect(
			wiring.buildVivariCodexBaseInstructions?.({
				...activeConfig,
				personaDisabled: true,
			}),
		).toBeNull();

		const threadStarts: Array<{ base?: unknown; developer?: unknown }> = [];
		let currentBase: string | null = basePrompt ?? null;
		let lastOptions: { instructions?: { base?: unknown; developer?: unknown } } = {};
		let threadCounter = 0;
		let eventHandler: ((event: { method: string; params: Record<string, unknown> }) => void) | null = null;

		const engine = createVivariCodexEngine({
			origin: "test-double",
			getSession: () => ({ token: "tok-persona" }),
			emit: () => {},
			buildInstructions: async () => "DEV_INST",
			...({
				buildBaseInstructions: () => currentBase,
			} as Record<string, unknown>),
			createAppServer: () => ({
				async request(req) {
					if (req.method === "thread/start") {
						threadCounter += 1;
						threadStarts.push({
							base: lastOptions.instructions?.base,
							developer: lastOptions.instructions?.developer,
						});
						return { thread: { id: `th-${threadCounter}` } };
					}
					if (req.method === "turn/start") {
						const tid = String((req.params as { threadId?: string })?.threadId ?? "");
						queueMicrotask(() => {
							eventHandler?.({
								method: "turn/completed",
								params: { threadId: tid, turn: { id: `tu-${threadCounter}`, status: "completed" } },
							});
						});
						return { turn: { id: `tu-${threadCounter}` } };
					}
					return {};
				},
				setEventHandler(fn) {
					eventHandler = fn;
				},
				setSessionOptions(opts) {
					lastOptions = opts as { instructions?: { base?: unknown; developer?: unknown } };
				},
				set_code_executor() {},
				free() {},
			}),
		});

		engine.sendLine(
			JSON.stringify({
				type: "chat_request",
				requestId: "r-p1",
				messages: [{ role: "user", content: "자기소개 줄래?" }],
			}),
		);
		await new Promise((r) => setTimeout(r, 25));
		expect(threadStarts).toHaveLength(1);
		expect(threadStarts[0]?.base).toBe(basePrompt);

		// Same persona on turn 2 reuses the existing thread
		engine.sendLine(
			JSON.stringify({
				type: "chat_request",
				requestId: "r-p2",
				messages: [{ role: "user", content: "또 안녕" }],
			}),
		);
		await new Promise((r) => setTimeout(r, 25));
		expect(threadStarts).toHaveLength(1);

		// Persona change resets threadId so turn 3 starts a new thread with updated baseInstructions
		currentBase = wiring.buildVivariCodexBaseInstructions?.({
			...activeConfig,
			agentName: "지나",
			persona: "차분한 비서",
		}) ?? null;
		engine.sendLine(
			JSON.stringify({
				type: "chat_request",
				requestId: "r-p3",
				messages: [{ role: "user", content: "다시 자기소개해줘" }],
			}),
		);
		await new Promise((r) => setTimeout(r, 25));
		expect(threadStarts).toHaveLength(2);
		expect(String(threadStarts[1]?.base ?? "")).toContain("지나");
		expect(String(threadStarts[1]?.base ?? "")).toContain("차분한 비서");

		// Disabling persona resets threadId and clears baseInstructions
		currentBase = null;
		engine.sendLine(
			JSON.stringify({
				type: "chat_request",
				requestId: "r-p4",
				messages: [{ role: "user", content: "페르소나 끔" }],
			}),
		);
		await new Promise((r) => setTimeout(r, 25));
		expect(threadStarts).toHaveLength(3);
		expect(threadStarts[2]?.base).toBeNull();
		engine.dispose();
	});

	it("supports listing /workspace root, reading expanded mounts, system_info, web_search, and AX memo vs memory developer instructions", async () => {
		const fs = createMemoryWebFs();
		await fs.writeBytes("naia-adk/AGENTS.md", "# AGENTS");
		await fs.writeBytes("naia-adk/work/docs/plan.md", "plan");
		await fs.writeBytes("naia-adk/ax/docs/memo.md", "# Memo");
		await fs.writeBytes("naia-adk/conversations/default.jsonl", "{}\n");
		await fs.writeBytes("naia-adk/.users/secret.json", "{}");

		const mockFetch = vi.fn(async () => ({
			ok: true,
			status: 200,
			json: async () => ({
				results: [{ title: "서울 날씨", url: "https://example.com/weather", snippet: "맑음 18도" }],
			}),
		}));

		const handle = createVivariWorkspaceHandler({
			fs,
			authorizeWrite: async () => true,
			fetch: mockFetch as unknown as typeof fetch,
			apiKey: "test-m1m2-key",
		});

		const rootList = (await handle({
			operation: "list",
			path: "/workspace",
		})) as { entries?: string[] };
		expect(rootList.entries).toContain("AGENTS.md");
		expect(rootList.entries).toContain("work");
		expect(rootList.entries).toContain("ax");
		expect(rootList.entries).toContain("conversations");
		expect(rootList.entries).not.toContain(".users");

		const agentsRead = (await handle({
			operation: "read",
			path: "/workspace/AGENTS.md",
			encoding: "utf8",
		})) as { text?: string | null };
		expect(agentsRead.text).toBe("# AGENTS");

		const axRead = (await handle({
			operation: "read",
			path: "/workspace/ax/docs/memo.md",
			encoding: "utf8",
		})) as { text?: string | null };
		expect(axRead.text).toBe("# Memo");

		const sysInfo = (await handle({ operation: "system_info" })) as {
			platform?: string;
			storage?: { usageBytes: number | null; quotaBytes: number | null; availableBytes: number | null; persisted: boolean | null };
			conversationsDir?: string;
		};
		expect(typeof sysInfo.platform).toBe("string");
		expect(sysInfo.storage).toBeDefined();
		expect(sysInfo.conversationsDir).toContain("conversations");

		const searchRes = (await handle({
			operation: "web_search",
			query: "서울 날씨",
			limit: 3,
		})) as { results?: Array<{ title: string; url: string; snippet?: string }>; source?: string };
		expect(mockFetch).toHaveBeenCalledOnce();
		expect(mockFetch).toHaveBeenCalledWith(
			expect.stringContaining("/v1/web-search?q="),
			expect.objectContaining({
				method: "GET",
				headers: expect.objectContaining({
					Accept: "application/json",
					Authorization: "Bearer test-m1m2-key",
				}),
			}),
		);
		expect(searchRes.results?.[0]?.title).toBe("서울 날씨");
		expect(typeof searchRes.source).toBe("string");

		const instructions = await buildVivariCodexDeveloperInstructions(fs);
		expect(instructions).toContain("system_info");
		expect(instructions).toContain("web_search");
		expect(instructions).toContain("/workspace");
		expect(instructions).toContain("skill_ax_doc_write");
		expect(instructions).toContain("memory_save");
		expect(instructions).toContain("AX Dashboard");
		expect(instructions).toContain("conversations/");
	});
});
