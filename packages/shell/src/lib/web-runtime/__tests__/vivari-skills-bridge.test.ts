import { afterEach, describe, expect, it, vi } from "vitest";
import { getBridgeForApp } from "../../active-bridge";
import { appRegistry } from "../../app-registry";
import { SKILL_YOUTUBE_BGM } from "../../bgm-skill";
import { buildVivariCodexDeveloperInstructions } from "../vivari-adk-skills";
import { createVivariCodexEngine } from "../vivari-codex-engine";
import {
	createVivariWorkspaceDispatcher,
	createVivariWorkspaceHandler,
} from "../vivari-workspace-rpc";
import { createMemoryWebFs } from "../web-fs";

const TEST_APP_IDS = [
	"test-tarot-bridge",
	"test-tier2-bridge",
	"test-unsigned-bridge",
];

const DummyCenter = () => null;

afterEach(() => {
	for (const id of TEST_APP_IDS) {
		appRegistry.unregister(id);
	}
});

describe("Vivari Codex skills bridge (BGM + appRegistry tools)", () => {
	it("executes skill_youtube_bgm via ax_tool and app_tool without write approval popup", async () => {
		const fs = createMemoryWebFs();
		const authorizeWrite = vi.fn(async () => false);
		const executeBgm = vi.fn(async (args: Record<string, unknown>) => {
			if (args.action === "play") {
				return JSON.stringify({
					ok: true,
					action: "play",
					query: args.query,
					title: "Chiikawa Jazz Piano",
				});
			}
			if (args.action === "pause") {
				return JSON.stringify({ ok: true, action: "pause" });
			}
			return JSON.stringify({ ok: false, error: "no_next_track" });
		});

		const dispatch = createVivariWorkspaceDispatcher({
			fs,
			authorizeWrite,
			executeBgm,
		});

		const playRes = await dispatch({
			method: "guest/workspace",
			params: {
				id: "workspace-1",
				request: {
					operation: "ax_tool",
					tool: SKILL_YOUTUBE_BGM.name,
					args: { action: "play", query: "치이카와 재즈" },
				},
			},
		});

		expect(playRes).toEqual({
			method: "guest/workspaceResult",
			params: {
				id: "workspace-1",
				result: {
					output: JSON.stringify({
						ok: true,
						action: "play",
						query: "치이카와 재즈",
						title: "Chiikawa Jazz Piano",
					}),
					isError: false,
				},
			},
		});
		expect(executeBgm).toHaveBeenCalledWith({
			action: "play",
			query: "치이카와 재즈",
		});
		expect(authorizeWrite).not.toHaveBeenCalled();

		const pauseRes = await dispatch({
			method: "guest/workspace",
			params: {
				id: "workspace-2",
				request: {
					operation: "app_tool",
					tool: SKILL_YOUTUBE_BGM.name,
					args: { action: "pause" },
				},
			},
		});

		expect(pauseRes).toEqual({
			method: "guest/workspaceResult",
			params: {
				id: "workspace-2",
				result: {
					output: JSON.stringify({ ok: true, action: "pause" }),
					isError: false,
				},
			},
		});
		expect(authorizeWrite).not.toHaveBeenCalled();

		const failRes = await dispatch({
			method: "guest/workspace",
			params: {
				id: "workspace-3",
				request: {
					operation: "app_tool",
					tool: SKILL_YOUTUBE_BGM.name,
					args: { action: "next" },
				},
			},
		});
		expect(failRes).toEqual({
			method: "guest/workspaceResult",
			params: {
				id: "workspace-3",
				result: {
					output: JSON.stringify({ ok: false, error: "no_next_track" }),
					isError: true,
				},
			},
		});
	});

	it("dispatches registered appRegistry tools (e.g. tarot_*) to the app bridge without write approval for tier 0/1", async () => {
		const tarotHandler = vi.fn(async (args: Record<string, unknown>) =>
			JSON.stringify({
				spread: args.spread ?? "three-card",
				cards: ["The Fool", "The Star", "The Sun"].slice(
					0,
					Number(args.count ?? 3),
				),
			}),
		);
		appRegistry.register({
			id: "test-tarot-bridge",
			name: "타로",
			source: "installed",
			storeSignatureVerified: true,
			center: DummyCenter,
			tools: [
				{
					name: "skill_tarot_draw",
					description: "타로 카드를 뽑아 현재 스프레드에 배치한다.",
					parameters: {
						type: "object",
						properties: {
							count: { type: "number", description: "뽑을 카드 수" },
							spread: { type: "string", description: "스프레드 종류" },
						},
						required: ["count"],
					},
					tier: 0,
				},
			],
		});
		const unsub = getBridgeForApp("test-tarot-bridge").onToolCall(
			"skill_tarot_draw",
			tarotHandler,
		);

		try {
			const fs = createMemoryWebFs();
			const authorizeWrite = vi.fn(async () => false);
			const setActiveApp = vi.fn();
			const handle = createVivariWorkspaceHandler({
				fs,
				authorizeWrite,
				getActiveApp: () => "ax-dashboard",
				setActiveApp,
			});

			const res = await handle({
				operation: "ax_tool",
				tool: "skill_tarot_draw",
				args: { count: 3, spread: "past-present-future" },
			});

			expect(res).toEqual({
				output: JSON.stringify({
					spread: "past-present-future",
					cards: ["The Fool", "The Star", "The Sun"],
				}),
				isError: false,
			});
			expect(tarotHandler).toHaveBeenCalledWith({
				count: 3,
				spread: "past-present-future",
			});
			expect(setActiveApp).toHaveBeenCalledWith("test-tarot-bridge");
			expect(authorizeWrite).not.toHaveBeenCalled();

			// Also works via app_tool operation
			const res2 = await handle({
				operation: "app_tool",
				tool: "skill_tarot_draw",
				args: { count: 1 },
			});
			expect(res2).toEqual({
				output: JSON.stringify({
					spread: "three-card",
					cards: ["The Fool"],
				}),
				isError: false,
			});

			// Rejects invalid parameter types cleanly without running the handler
			tarotHandler.mockClear();
			const invalidRes = await handle({
				operation: "app_tool",
				tool: "skill_tarot_draw",
				args: { count: "three" },
			});
			expect(invalidRes).toMatchObject({
				isError: true,
				output: expect.stringContaining("Invalid type"),
			});
			expect(tarotHandler).not.toHaveBeenCalled();
		} finally {
			unsub();
		}
	});

	it("enforces write approval for tier 2 app tools and blocks unverified installed apps", async () => {
		const tier2Handler = vi.fn(async () => "mutated");
		appRegistry.register({
			id: "test-tier2-bridge",
			name: "Tier2 App",
			center: DummyCenter,
			tools: [
				{
					name: "skill_test_tier2_write",
					description: "Sensitive state mutation",
					tier: 2,
				},
			],
		});
		appRegistry.register({
			id: "test-unsigned-bridge",
			name: "Unsigned App",
			source: "installed",
			storeSignatureVerified: false,
			center: DummyCenter,
			tools: [
				{
					name: "skill_test_unsigned_tool",
					description: "Should not run",
					tier: 0,
				},
			],
		});
		const unsub = getBridgeForApp("test-tier2-bridge").onToolCall(
			"skill_test_tier2_write",
			tier2Handler,
		);

		try {
			const fs = createMemoryWebFs();
			const denyDispatch = createVivariWorkspaceDispatcher({ fs });
			expect(
				await denyDispatch({
					method: "guest/workspace",
					params: {
						id: "workspace-10",
						request: {
							operation: "app_tool",
							tool: "skill_test_tier2_write",
							args: {},
						},
					},
				}),
			).toEqual({
				method: "guest/workspaceResult",
				params: {
					id: "workspace-10",
					error: "vivari_workspace_write_denied",
				},
			});
			expect(tier2Handler).not.toHaveBeenCalled();

			const authorizeWrite = vi.fn(async () => true);
			const allowDispatch = createVivariWorkspaceDispatcher({
				fs,
				authorizeWrite,
			});
			expect(
				await allowDispatch({
					method: "guest/workspace",
					params: {
						id: "workspace-11",
						request: {
							operation: "app_tool",
							tool: "skill_test_tier2_write",
							args: {},
						},
					},
				}),
			).toEqual({
				method: "guest/workspaceResult",
				params: {
					id: "workspace-11",
					result: { output: "mutated", isError: false },
				},
			});
			expect(authorizeWrite).toHaveBeenCalledOnce();

			expect(
				await allowDispatch({
					method: "guest/workspace",
					params: {
						id: "workspace-12",
						request: {
							operation: "app_tool",
							tool: "skill_test_unsigned_tool",
							args: {},
						},
					},
				}),
			).toEqual({
				method: "guest/workspaceResult",
				params: {
					id: "workspace-12",
					error: "vivari_workspace_invalid_request",
				},
			});
		} finally {
			unsub();
		}
	});

	it("injects skill_youtube_bgm and dynamic appRegistry tool summaries into Codex developer instructions and refreshes thread on change", async () => {
		const fs = createMemoryWebFs();
		appRegistry.register({
			id: "test-tarot-bridge",
			name: "타로",
			source: "installed",
			storeSignatureVerified: true,
			center: DummyCenter,
			tools: [
				{
					name: "skill_tarot_draw",
					description: "타로 카드를 뽑아 스프레드에 배치한다.",
					parameters: {
						type: "object",
						properties: {
							count: { type: "number" },
							spread: { type: "string" },
						},
						required: ["count"],
					},
					tier: 0,
				},
			],
		});

		const instructions = await buildVivariCodexDeveloperInstructions(fs);
		expect(instructions).toContain("skill_youtube_bgm");
		expect(instructions).toContain("app_tool");
		expect(instructions).toContain("skill_tarot_draw");
		expect(instructions).toContain("타로 카드를 뽑아");
		expect(instructions).toContain("count:number");
		expect(instructions).toContain("spread?:string");

		// Verify VivariCodexEngine starts a new thread when buildInstructions output changes (e.g. app installed)
		let devText = "DEV_V1";
		let threadCount = 0;
		const seenDevelopers: unknown[] = [];
		let lastOpts: { instructions?: { developer?: unknown } } = {};
		let eventHandler:
			| ((event: { method: string; params: Record<string, unknown> }) => void)
			| null = null;

		const engine = createVivariCodexEngine({
			origin: "test-double",
			getSession: () => ({ token: "tok-dev-refresh" }),
			emit: () => {},
			buildInstructions: async () => devText,
			createAppServer: () => ({
				async request(req) {
					if (req.method === "thread/start") {
						threadCount += 1;
						seenDevelopers.push(lastOpts.instructions?.developer);
						return { thread: { id: `th-${threadCount}` } };
					}
					if (req.method === "turn/start") {
						const tid = String(
							(req.params as { threadId?: string })?.threadId ?? "",
						);
						queueMicrotask(() => {
							eventHandler?.({
								method: "turn/completed",
								params: {
									threadId: tid,
									turn: { id: `tu-${threadCount}`, status: "completed" },
								},
							});
						});
						return { turn: { id: `tu-${threadCount}` } };
					}
					return {};
				},
				setEventHandler(fn) {
					eventHandler = fn;
				},
				setSessionOptions(opts) {
					lastOpts = opts as { instructions?: { developer?: unknown } };
				},
				set_code_executor() {},
				free() {},
			}),
		});

		engine.sendLine(
			JSON.stringify({
				type: "chat_request",
				requestId: "r-d1",
				messages: [{ role: "user", content: "안녕" }],
			}),
		);
		await new Promise((r) => setTimeout(r, 25));
		expect(threadCount).toBe(1);
		expect(seenDevelopers).toEqual(["DEV_V1"]);

		// Same instructions -> reuses thread
		engine.sendLine(
			JSON.stringify({
				type: "chat_request",
				requestId: "r-d2",
				messages: [{ role: "user", content: "그냥 대화" }],
			}),
		);
		await new Promise((r) => setTimeout(r, 25));
		expect(threadCount).toBe(1);

		// Updated instructions (e.g. new app installed) -> starts fresh thread with new developer instructions
		devText = "DEV_V2_WITH_TAROT";
		engine.sendLine(
			JSON.stringify({
				type: "chat_request",
				requestId: "r-d3",
				messages: [{ role: "user", content: "타로 뽑아줘" }],
			}),
		);
		await new Promise((r) => setTimeout(r, 25));
		expect(threadCount).toBe(2);
		expect(seenDevelopers).toEqual(["DEV_V1", "DEV_V2_WITH_TAROT"]);
		engine.dispose();
	});
});
