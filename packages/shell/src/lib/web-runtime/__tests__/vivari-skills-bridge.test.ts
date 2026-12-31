import { afterEach, describe, expect, it, vi } from "vitest";
import { getBridgeForApp } from "../../active-bridge";
import { SKILL_OPEN_APP } from "../../app-launcher-skill";
import { ActiveAppBridge, appRegistry } from "../../app-registry";
import { SKILL_YOUTUBE_BGM } from "../../bgm-skill";
import { buildVivariCodexDeveloperInstructions } from "../vivari-adk-skills";
import {
	buildVivariAppAndBgmInstructions,
	createVivariCodexEngine,
	formatRegisteredAppToolsForInstructions,
} from "../vivari-codex-engine";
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

	it("instructs Codex to pass replace: true when switching YouTube BGM tracks", () => {
		const instructions = buildVivariAppAndBgmInstructions({ list: () => [] });
		expect(instructions).toContain("skill_youtube_bgm");
		expect(instructions).toContain('"replace": true');
		expect(instructions).toContain(
			'{"action":"play","query":"...","replace":true}',
		);
		expect(instructions).toContain(SKILL_OPEN_APP.name);
		expect(instructions).toContain("land.naia.word");
	});

	it("dispatches skill_open_app via app_tool and ax_tool and forwards active land.naia.word tools", async () => {
		const fs = createMemoryWebFs();
		const authorizeWrite = vi.fn(async () => false);
		const executeOpenApp = vi.fn(async (args: Record<string, unknown>) => {
			if (args.appId === "land.naia.word") {
				return JSON.stringify({
					ok: true,
					appId: "land.naia.word",
					active: true,
					toolsRegistered: ["skill_word_get_outline"],
				});
			}
			return JSON.stringify({ ok: false, error: "Unknown app" });
		});

		const dispatch = createVivariWorkspaceDispatcher({
			fs,
			authorizeWrite,
			executeOpenApp,
		});

		const openRes = await dispatch({
			method: "guest/workspace",
			params: {
				id: "workspace-10",
				request: {
					operation: "app_tool",
					tool: SKILL_OPEN_APP.name,
					args: { appId: "land.naia.word", filePath: "docs/sample.hwpx" },
				},
			},
		});
		expect(openRes).toEqual({
			method: "guest/workspaceResult",
			params: {
				id: "workspace-10",
				result: {
					output: JSON.stringify({
						ok: true,
						appId: "land.naia.word",
						active: true,
						toolsRegistered: ["skill_word_get_outline"],
					}),
					isError: false,
				},
			},
		});
		expect(executeOpenApp).toHaveBeenCalledWith({
			appId: "land.naia.word",
			filePath: "docs/sample.hwpx",
		});
		expect(authorizeWrite).not.toHaveBeenCalled();

		const failOpenRes = await dispatch({
			method: "guest/workspace",
			params: {
				id: "workspace-11",
				request: {
					operation: "ax_tool",
					tool: SKILL_OPEN_APP.name,
					args: { appId: "settings" },
				},
			},
		});
		expect(failOpenRes).toEqual({
			method: "guest/workspaceResult",
			params: {
				id: "workspace-11",
				result: {
					output: JSON.stringify({ ok: false, error: "Unknown app" }),
					isError: true,
				},
			},
		});

		// Verify active land.naia.word tools are advertised and dispatched once registered
		const wordOutlineHandler = vi.fn(async () =>
			JSON.stringify({ ok: true, headings: ["1. Intro"] }),
		);
		appRegistry.register({
			id: "land.naia.word",
			name: "Naia Word",
			source: "installed",
			storeSignatureVerified: true,
			center: DummyCenter,
			tools: [
				{
					name: "skill_word_get_outline",
					description: "Read document outline",
					parameters: { type: "object", properties: {} },
					tier: 0,
				},
			],
		});
		const unsub = getBridgeForApp("land.naia.word").onToolCall(
			"skill_word_get_outline",
			wordOutlineHandler,
		);
		try {
			const instructions = buildVivariAppAndBgmInstructions(appRegistry);
			expect(instructions).toContain("skill_word_get_outline");
			const handle = createVivariWorkspaceHandler({
				fs,
				authorizeWrite,
				getActiveApp: () => "land.naia.word",
			});
			const wordRes = await handle({
				operation: "app_tool",
				tool: "skill_word_get_outline",
				args: {},
			});
			expect(wordRes).toEqual({
				output: JSON.stringify({ ok: true, headings: ["1. Intro"] }),
				isError: false,
			});
			expect(wordOutlineHandler).toHaveBeenCalledWith({});
		} finally {
			unsub();
			appRegistry.unregister("land.naia.word");
		}
	});

	it("preserves parameter enum values, short parameter descriptions, and tool descriptions up to 280 chars", () => {
		const longDesc =
			"타로 리더 세션을 제어한다. start로 새 스프레드를 시작하고 draw로 카드를 뽑으며 reveal로 숨겨진 카드를 공개한다. " +
			"사용자가 연애운·직업운·오늘의 운세를 물으면 반드시 이 도구를 단계별로 호출해 실제 카드를 뽑고 해석해야 하며, 텍스트만으로 임의의 카드를 지어내지 않는다. [END_280_MARKER]";
		expect(longDesc.length).toBeGreaterThan(150);
		expect(longDesc.length).toBeLessThanOrEqual(280);

		const summary = formatRegisteredAppToolsForInstructions({
			list: () => [
				{
					id: "test-tarot-bridge",
					name: "타로",
					source: "installed",
					storeSignatureVerified: true,
					center: DummyCenter,
					tools: [
						{
							name: "skill_tarot_action",
							description: longDesc,
							parameters: {
								type: "object",
								properties: {
									action: {
										type: "string",
										enum: ["start", "draw", "reveal"],
										description: "실행할 타로 액션",
									},
									count: {
										type: "number",
										description: "뽑을 카드 개수",
									},
								},
								required: ["action"],
							},
							tier: 0,
						},
					],
				},
			],
		});

		expect(summary).toContain("action:string(enum:start|draw|reveal)");
		expect(summary).toContain("실행할 타로 액션");
		expect(summary).toContain("count?:number");
		expect(summary).toContain("뽑을 카드 개수");
		expect(summary).toContain("[END_280_MARKER]");
	});

	it("times out unresponsive app tools instead of hanging indefinitely", async () => {
		const bridge = new ActiveAppBridge("test-tarot-bridge");
		bridge.onToolCall(
			"skill_tarot_hang",
			() => new Promise<string>(() => {}),
		);
		await expect(
			bridge.callTool("skill_tarot_hang", {}, { timeoutMs: 30 }),
		).rejects.toThrow(/timed out/i);

		appRegistry.register({
			id: "test-tarot-bridge",
			name: "타로",
			source: "installed",
			storeSignatureVerified: true,
			center: DummyCenter,
			tools: [
				{
					name: "skill_tarot_hang",
					description: "Never resolves",
					tier: 0,
				},
			],
		});

		const fs = createMemoryWebFs();
		const handle = createVivariWorkspaceHandler({
			fs,
			appToolTimeoutMs: 30,
			dispatchAppTool: () => new Promise<string>(() => {}),
		});

		const res = await handle({
			operation: "app_tool",
			tool: "skill_tarot_hang",
			args: {},
		});
		expect(res).toMatchObject({
			isError: true,
			output: expect.stringMatching(/timed out/i),
		});
	});
});
