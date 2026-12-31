import { describe, expect, it } from "vitest";
import {
	ExecutionManager,
	createAgyJsonlLineParser,
	createClaudeStreamJsonLineParser,
	createCodexJsonlLineParser,
	createOpencodeJsonlLineParser,
} from "../src/adapters.js";
import {
	SHELL_TOOLS_PROTOCOL_VERSION,
	computeEffectiveShellToolRisk,
	type ShellToolDescriptor,
} from "../src/shell-tools-contract.js";

function desc(name: string, tier: 0 | 1 | 2 = 1): ShellToolDescriptor {
	return {
		name,
		description: `desc for ${name}`,
		appId: "ax-dashboard",
		source: "builtin",
		tier,
		riskTier: "none",
		parameters: { type: "object" },
	};
}

function makeSseResponse(chunks: string[]): Response {
	const encoder = new TextEncoder();
	const stream = new ReadableStream<Uint8Array>({
		start(controller) {
			for (const chunk of chunks) {
				controller.enqueue(encoder.encode(chunk));
			}
			controller.close();
		},
	});
	return new Response(stream, {
		status: 200,
		headers: { "Content-Type": "text/event-stream" },
	});
}

describe("Plan A live beta hotfixes — naia-bridge", () => {
	describe("BUG-1: non-destructive built-in AX tools riskTier policy", () => {
		it("resolves the 6 non-destructive personal AX tools to riskTier none", () => {
			const nonDestructive = [
				"skill_ax_schedule_upsert",
				"skill_ax_schedule_complete",
				"skill_ax_doc_write",
				"skill_ax_hwpx_fill",
				"skill_ax_xlsx_write",
				"skill_ax_pptx_write",
			];
			for (const name of nonDestructive) {
				expect(computeEffectiveShellToolRisk(desc(name, 1), {})).toEqual({
					riskTier: "none",
					scope: "session_exact",
				});
			}
		});

		it("keeps destructive/delete/publish/workspace-exec/appstore tools gated", () => {
			for (const name of [
				"skill_ax_doc_delete",
				"skill_ax_schedule_delete",
				"skill_workspace_edit_open_file",
				"skill_workspace_terminal_exec",
			]) {
				expect(computeEffectiveShellToolRisk(desc(name, 1), {})).toEqual({
					riskTier: "standard",
					scope: "session_exact",
				});
			}
			expect(
				computeEffectiveShellToolRisk(desc("skill_ax_page_publish", 1), {
					visibility: "private",
				}),
			).toEqual({ riskTier: "standard", scope: "session_exact" });
			expect(
				computeEffectiveShellToolRisk(desc("skill_ax_page_publish", 1), {
					visibility: "public",
				}),
			).toEqual({ riskTier: "destructive", scope: "once" });
			for (const name of ["skill_appstore_install", "skill_appstore_uninstall"]) {
				expect(computeEffectiveShellToolRisk(desc(name, 2), {})).toEqual({
					riskTier: "destructive",
					scope: "once",
				});
			}
		});
	});

	describe("BUG-3: LocalOpenAiAdapter duplicate & multi-round guards", () => {
		it("suppresses a cumulative final chunk repeating the full accumulated reply", async () => {
			const fullReply = "내일 14시에 플랜A 베타 점검 일정을 등록했어요.";
			const runner = new ExecutionManager({
				fetchImpl: async () =>
					makeSseResponse([
						`data: ${JSON.stringify({ choices: [{ delta: { content: "내일 14시에 " } }] })}\n\n`,
						`data: ${JSON.stringify({ choices: [{ delta: { content: "플랜A 베타 점검 일정을 등록했어요." } }] })}\n\n`,
						`data: ${JSON.stringify({ choices: [{ delta: { content: fullReply }, finish_reason: "stop" }] })}\n\n`,
						"data: [DONE]\n\n",
					]),
			});
			const deltas: string[] = [];
			let done = false;
			await runner.runChatTurn(
				{
					requestId: "req-plan-a-cumul",
					adapter: "local-openai",
					endpoint: "http://127.0.0.1:11434",
					model: "alpha-test",
					messages: [{ role: "user", content: "일정 등록해줘" }],
				},
				{
					onDelta: (t) => deltas.push(t),
					onDone: () => {
						done = true;
					},
					onError: (_c, m) => {
						throw new Error(m);
					},
				},
			);
			expect(done).toBe(true);
			expect(deltas.join("")).toBe(fullReply);
		});

		it("preserves consecutive identical active streaming chunks >= 16 chars while still suppressing trailing finish_reason stop replay", async () => {
			const repeatedLine = "repeated-active-line-1234\n";
			const expectedFull = `${repeatedLine}${repeatedLine}`;
			const runner = new ExecutionManager({
				fetchImpl: async () =>
					makeSseResponse([
						`data: ${JSON.stringify({ choices: [{ delta: { content: repeatedLine }, finish_reason: null }] })}\n\n`,
						`data: ${JSON.stringify({ choices: [{ delta: { content: repeatedLine }, finish_reason: null }] })}\n\n`,
						`data: ${JSON.stringify({ choices: [{ delta: { content: expectedFull }, finish_reason: "stop" }] })}\n\n`,
						"data: [DONE]\n\n",
					]),
			});
			const deltas: string[] = [];
			let done = false;
			await runner.runChatTurn(
				{
					requestId: "req-plan-a-identical-active",
					adapter: "local-openai",
					endpoint: "http://127.0.0.1:11434",
					model: "alpha-test",
					messages: [{ role: "user", content: "반복 줄 출력" }],
				},
				{
					onDelta: (t) => deltas.push(t),
					onDone: () => {
						done = true;
					},
					onError: (_c, m) => {
						throw new Error(m);
					},
				},
			);
			expect(done).toBe(true);
			expect(deltas).toEqual([repeatedLine, repeatedLine]);
			expect(deltas.join("")).toBe(expectedFull);
		});

		it("suppresses verbatim duplicate replay across tool-calling rounds and inserts clean boundary for distinct replies", async () => {
			let callCount = 0;
			const runner1 = new ExecutionManager({
				fetchImpl: async () => {
					const idx = callCount++;
					if (idx === 0) {
						return makeSseResponse([
							`data: ${JSON.stringify({
								choices: [
									{
										delta: {
											content: "플랜A 베타 점검 일정을 등록하고 있습니다.",
											tool_calls: [
												{
													index: 0,
													id: "tc_1",
													type: "function",
													function: {
														name: "skill_ax_schedule_upsert",
														arguments: '{"title":"플랜A 베타 점검","start":"2026-12-30T14:00"}',
													},
												},
											],
										},
										finish_reason: "tool_calls",
									},
								],
							})}\n\n`,
							"data: [DONE]\n\n",
						]);
					}
					return makeSseResponse([
						`data: ${JSON.stringify({
							choices: [
								{
									delta: { content: "플랜A 베타 점검 일정을 등록하고 있습니다." },
									finish_reason: "stop",
								},
							],
						})}\n\n`,
						"data: [DONE]\n\n",
					]);
				},
			});

			const deltasDup: string[] = [];
			await runner1.runChatTurn(
				{
					requestId: "req-plan-a-round-dup",
					adapter: "local-openai",
					endpoint: "http://127.0.0.1:11434",
					model: "alpha-test",
					messages: [{ role: "user", content: "일정 등록" }],
					shellToolBridge: {
						getCatalog: () => ({
							protocolVersion: SHELL_TOOLS_PROTOCOL_VERSION,
							revision: 1,
							clientSessionId: "sess-1",
							generatedAt: 1,
							tools: [desc("skill_ax_schedule_upsert", 1)],
						}),
						invoke: async () => ({
							protocolVersion: SHELL_TOOLS_PROTOCOL_VERSION,
							callId: "stc_1",
							tool: "skill_ax_schedule_upsert",
							ok: true,
							isError: false,
							output: '{"ok":true}',
							durationMs: 1,
						}),
					},
				},
				{
					onDelta: (t) => deltasDup.push(t),
					onDone: () => {},
					onError: (_c, m) => {
						throw new Error(m);
					},
				},
			);
			expect(deltasDup.join("")).toBe("플랜A 베타 점검 일정을 등록하고 있습니다.");

			// Distinct round 0 + round 1 text gets a clean \n\n separator
			let callCount2 = 0;
			const runner2 = new ExecutionManager({
				fetchImpl: async () => {
					const idx = callCount2++;
					if (idx === 0) {
						return makeSseResponse([
							`data: ${JSON.stringify({
								choices: [
									{
										delta: {
											content: "일정을 확인할게요.",
											tool_calls: [
												{
													index: 0,
													id: "tc_2",
													type: "function",
													function: {
														name: "skill_ax_schedule_upsert",
														arguments: '{"title":"A","start":"2026-12-30T14:00"}',
													},
												},
											],
										},
									},
								],
							})}\n\n`,
							"data: [DONE]\n\n",
						]);
					}
					return makeSseResponse([
						`data: ${JSON.stringify({
							choices: [{ delta: { content: "일정을 등록 완료했어요." } }],
						})}\n\n`,
						"data: [DONE]\n\n",
					]);
				},
			});
			const deltasSep: string[] = [];
			await runner2.runChatTurn(
				{
					requestId: "req-plan-a-round-sep",
					adapter: "local-openai",
					endpoint: "http://127.0.0.1:11434",
					model: "alpha-test",
					messages: [{ role: "user", content: "일정 등록" }],
					shellToolBridge: {
						getCatalog: () => ({
							protocolVersion: SHELL_TOOLS_PROTOCOL_VERSION,
							revision: 1,
							clientSessionId: "sess-2",
							generatedAt: 1,
							tools: [desc("skill_ax_schedule_upsert", 1)],
						}),
						invoke: async () => ({
							protocolVersion: SHELL_TOOLS_PROTOCOL_VERSION,
							callId: "stc_2",
							tool: "skill_ax_schedule_upsert",
							ok: true,
							isError: false,
							output: '{"ok":true}',
							durationMs: 1,
						}),
					},
				},
				{
					onDelta: (t) => deltasSep.push(t),
					onDone: () => {},
					onError: (_c, m) => {
						throw new Error(m);
					},
				},
			);
			expect(deltasSep.join("")).toBe("일정을 확인할게요.\n\n일정을 등록 완료했어요.");
		});
	});

	describe("BUG-3: CLI JSONL parser duplicate guards", () => {
		it("deduplicates OpenCode trailing text frame after text-delta while preserving text-then-delta", () => {
			const out1: string[] = [];
			const p1 = createOpencodeJsonlLineParser({ onDelta: (t) => out1.push(t) });
			p1.feedLine(JSON.stringify({ type: "text-delta", delta: "안녕 " }), true);
			p1.feedLine(JSON.stringify({ type: "text-delta", delta: "하세요" }), true);
			p1.feedLine(JSON.stringify({ type: "text", text: "안녕 하세요" }), true);
			expect(out1.join("")).toBe("안녕 하세요");

			const out2: string[] = [];
			const p2 = createOpencodeJsonlLineParser({ onDelta: (t) => out2.push(t) });
			p2.feedLine(JSON.stringify({ type: "text", text: "먼저 " }), true);
			p2.feedLine(JSON.stringify({ type: "text-delta", delta: "이어서" }), true);
			expect(out2.join("")).toBe("먼저 이어서");
		});

		it("resets OpenCode streamedDeltaText across multiple delta/final segments and non-text boundaries", () => {
			const out1: string[] = [];
			const p1 = createOpencodeJsonlLineParser({ onDelta: (t) => out1.push(t) });
			p1.feedLine(JSON.stringify({ type: "text-delta", delta: "Hello" }), true);
			p1.feedLine(JSON.stringify({ type: "text", text: "Hello" }), true);
			p1.feedLine(JSON.stringify({ type: "text-delta", delta: "Goodbye" }), true);
			p1.feedLine(JSON.stringify({ type: "text", text: "Goodbye" }), true);
			expect(out1.join("")).toBe("HelloGoodbye");

			// Non-text boundary resets streamedDeltaText so a subsequent text frame with same content is emitted
			const out2: string[] = [];
			const p2 = createOpencodeJsonlLineParser({ onDelta: (t) => out2.push(t) });
			p2.feedLine(JSON.stringify({ type: "text-delta", delta: "OK" }), true);
			p2.feedLine(JSON.stringify({ type: "tool_call", name: "read_file" }), true);
			p2.feedLine(JSON.stringify({ type: "text", text: "OK" }), true);
			expect(out2.join("")).toBe("OKOK");
		});

		it("deduplicates Codex repeated item.id and consecutive identical ID-less agent_message text", () => {
			const outId: string[] = [];
			const parserId = createCodexJsonlLineParser({ onDelta: (t) => outId.push(t) });
			parserId.feedLine(
				JSON.stringify({
					type: "item.completed",
					item: { id: "msg_1", type: "agent_message", text: "완료했습니다." },
				}),
				true,
			);
			parserId.feedLine(
				JSON.stringify({
					type: "item.completed",
					item: { id: "msg_1", type: "agent_message", text: "완료했습니다." },
				}),
				true,
			);
			expect(outId).toEqual(["완료했습니다."]);

			const outIdless: string[] = [];
			const parserIdless = createCodexJsonlLineParser({ onDelta: (t) => outIdless.push(t) });
			parserIdless.feedLine(
				JSON.stringify({
					type: "item.completed",
					item: { type: "agent_message", text: "완료했습니다." },
				}),
				true,
			);
			parserIdless.feedLine(
				JSON.stringify({
					type: "item.completed",
					item: { type: "agent_message", text: "완료했습니다." },
				}),
				true,
			);
			expect(outIdless).toEqual(["완료했습니다."]);
		});

		it("preserves distinct Codex item.id messages with identical text across command boundaries while suppressing replayed ids", () => {
			const out: string[] = [];
			const parser = createCodexJsonlLineParser({ onDelta: (t) => out.push(t) });
			parser.feedLine(
				JSON.stringify({
					type: "item.completed",
					item: { id: "msg_1", type: "agent_message", text: "Done." },
				}),
				true,
			);
			parser.feedLine(
				JSON.stringify({
					type: "item.completed",
					item: { id: "cmd_1", type: "command_execution", command: "ls" },
				}),
				true,
			);
			parser.feedLine(
				JSON.stringify({
					type: "item.completed",
					item: { id: "msg_2", type: "agent_message", text: "Done." },
				}),
				true,
			);
			expect(out).toEqual(["Done.", "Done."]);

			// Replaying msg_1 emits nothing further
			parser.feedLine(
				JSON.stringify({
					type: "item.completed",
					item: { id: "msg_1", type: "agent_message", text: "Done." },
				}),
				true,
			);
			expect(out).toEqual(["Done.", "Done."]);
		});

		it("deduplicates Claude repeated assistant frames sharing message.id (exact and cumulative)", () => {
			const out: string[] = [];
			const parser = createClaudeStreamJsonLineParser({ onDelta: (t) => out.push(t) });
			parser.feedLine(
				JSON.stringify({
					type: "assistant",
					message: { id: "m_1", content: [{ type: "text", text: "첫 번째 " }] },
				}),
				true,
			);
			// Exact duplicate
			parser.feedLine(
				JSON.stringify({
					type: "assistant",
					message: { id: "m_1", content: [{ type: "text", text: "첫 번째 " }] },
				}),
				true,
			);
			// Cumulative growth emits only suffix
			parser.feedLine(
				JSON.stringify({
					type: "assistant",
					message: { id: "m_1", content: [{ type: "text", text: "첫 번째 두 번째" }] },
				}),
				true,
			);
			expect(out.join("")).toBe("첫 번째 두 번째");
		});

		it("deduplicates Agy cumulative step_update DONE replay while preserving repeated active deltas like ha+ha", () => {
			const out1: string[] = [];
			const parser1 = createAgyJsonlLineParser({ onDelta: (t) => out1.push(t) });
			parser1.feedLine(
				JSON.stringify({
					event: "step_update",
					step_update: { step_type: "text", state: "ACTIVE", text_delta: "일정을 " },
				}),
				true,
			);
			parser1.feedLine(
				JSON.stringify({
					event: "step_update",
					step_update: { step_type: "text", state: "ACTIVE", text_delta: "저장했어요." },
				}),
				true,
			);
			parser1.feedLine(
				JSON.stringify({
					event: "step_update",
					step_update: { step_type: "text", state: "DONE", text_delta: "일정을 저장했어요." },
				}),
				true,
			);
			expect(out1.join("")).toBe("일정을 저장했어요.");

			// Repeated active streaming deltas ("ha" + "ha") must emit "haha",
			// while a trailing DONE cumulative replay ("haha") is suppressed.
			const out2: string[] = [];
			const parser2 = createAgyJsonlLineParser({ onDelta: (t) => out2.push(t) });
			parser2.feedLine(
				JSON.stringify({
					event: "step_update",
					step_update: { step_type: "text", state: "ACTIVE", text_delta: "ha" },
				}),
				true,
			);
			parser2.feedLine(
				JSON.stringify({
					event: "step_update",
					step_update: { step_type: "text", state: "ACTIVE", text_delta: "ha" },
				}),
				true,
			);
			parser2.feedLine(
				JSON.stringify({
					event: "step_update",
					step_update: { step_type: "text", state: "DONE", text_delta: "haha" },
				}),
				true,
			);
			expect(out2.join("")).toBe("haha");

			// Thought/tool boundary resets accumulatedStepText so a subsequent step is independent
			const out3: string[] = [];
			const parser3 = createAgyJsonlLineParser({ onDelta: (t) => out3.push(t) });
			parser3.feedLine(
				JSON.stringify({
					event: "step_update",
					step_update: { step_type: "text", state: "ACTIVE", text_delta: "OK" },
				}),
				true,
			);
			parser3.feedLine(
				JSON.stringify({
					event: "step_update",
					step_update: { step_type: "tool", state: "DONE", tool_name: "read_file" },
				}),
				true,
			);
			parser3.feedLine(
				JSON.stringify({
					event: "step_update",
					step_update: { step_type: "text", state: "DONE", text_delta: "OK" },
				}),
				true,
			);
			expect(out3.join("")).toBe("OKOK");
		});
	});
});
