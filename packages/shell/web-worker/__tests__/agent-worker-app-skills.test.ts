import { describe, expect, it, vi } from "vitest";

function sseToolCallResponse(toolCallId: string, name: string, args: Record<string, unknown>) {
	return new Response(
		`data: ${JSON.stringify({
			choices: [
				{
					delta: {
						tool_calls: [
							{
								index: 0,
								id: toolCallId,
								type: "function",
								function: { name, arguments: JSON.stringify(args) },
							},
						],
					},
					finish_reason: "tool_calls",
				},
			],
		})}\n\n` + "data: [DONE]\n\n",
	);
}

function sseTextResponse(text: string) {
	return new Response(
		`data: ${JSON.stringify({
			choices: [{ delta: { content: text }, finish_reason: "stop" }],
		})}\n\n` + "data: [DONE]\n\n",
	);
}

// The real browser agent imports resolve only with --mode web and NAIA_WEB_AGENT_DIR.
describe.skipIf(import.meta.env.MODE !== "web")("agent-worker dynamic app_skills + ACK", () => {
	it("registers dynamic skill_atlas_* tools, replies app_skills_result ok, delegates via app_tool_call/result, and clears on app_skills_clear", async () => {
		const outer = new MessageChannel();
		const inner = new MessageChannel();
		const worker = Object.assign(new EventTarget(), { postMessage: vi.fn() });
		const notFound = async () => {
			throw new DOMException("missing", "NotFoundError");
		};
		let chatCallCount = 0;
		const fetcher = vi.fn<typeof fetch>(async (url) => {
			if (!String(url).includes("/chat/completions")) {
				return new Response("not found", { status: 404 });
			}
			chatCallCount += 1;
			if (chatCallCount === 1) {
				return sseToolCallResponse("tc-atlas-1", "skill_atlas_set_step", { step: 4 });
			}
			return sseTextResponse("4단계로 이동했습니다.");
		});

		vi.resetModules();
		vi.stubEnv("VITE_NAIA_KIOSK_DEMO", "0");
		vi.stubGlobal("self", worker);
		vi.stubGlobal("MessageChannel", function () {
			return inner;
		});
		vi.stubGlobal("navigator", {
			storage: {
				getDirectory: async () => ({
					getDirectoryHandle: notFound,
					getFileHandle: notFound,
				}),
			},
		});
		vi.stubGlobal("fetch", fetcher);

		try {
			await import("../agent-worker");
			const messages: Array<Record<string, unknown>> = [];
			outer.port2.onmessage = ({ data }) => {
				if (typeof data !== "string") return;
				const parsed = JSON.parse(data) as Record<string, unknown>;
				messages.push(parsed);
				// Auto-respond to app_tool_call from the worker
				if (parsed.type === "app_tool_call" && parsed.toolName === "skill_atlas_set_step") {
					outer.port2.postMessage(
						JSON.stringify({
							type: "app_tool_result",
							toolCallId: parsed.toolCallId,
							result: JSON.stringify({ ok: true, step: 4 }),
							success: true,
						}),
					);
				}
			};

			worker.dispatchEvent(
				new MessageEvent("message", {
					data: { kind: "naia-agent-connect", model: null },
					ports: [outer.port1],
				}),
			);

			// 1. Register dynamic app_skills and expect immediate app_skills_result ACK
			outer.port2.postMessage(
				JSON.stringify({
					type: "app_skills",
					requestId: "req-reg-1",
					appId: "land.naia.llm-atlas",
					tools: [
						{
							name: "skill_atlas_set_step",
							description: "Move LLM Atlas to step 1..8",
							parameters: {
								type: "object",
								properties: { step: { type: "integer" } },
								required: ["step"],
							},
						},
						// Non-skill_ name must be ignored
						{ name: "invalid_tool", description: "Should be ignored" },
					],
				}),
			);
			await vi.waitFor(() =>
				expect(messages).toContainEqual({
					type: "app_skills_result",
					requestId: "req-reg-1",
					ok: true,
				}),
			);

			// 2. Verify skill_list_response includes skill_atlas_set_step (and not invalid_tool)
			outer.port2.postMessage(
				JSON.stringify({ type: "skill_list", requestId: "req-list-1" }),
			);
			await vi.waitFor(() =>
				expect(
					messages.some(
						(m) => m.type === "skill_list_response" && m.requestId === "req-list-1",
					),
				).toBe(true),
			);
			const listMsg1 = messages.find(
				(m) => m.type === "skill_list_response" && m.requestId === "req-list-1",
			) as { tools: Array<{ name: string }> };
			expect(listMsg1.tools.some((t) => t.name === "skill_atlas_set_step")).toBe(true);
			expect(listMsg1.tools.some((t) => t.name === "invalid_tool")).toBe(false);

			// 3. Execute a chat turn that invokes skill_atlas_set_step via app_tool_call -> app_tool_result
			outer.port2.postMessage(
				JSON.stringify({
					type: "chat_request",
					requestId: "req-chat-1",
					provider: {
						provider: "nextain",
						model: "gpt-4o-mini",
						naiaKey: "test-key",
						labGatewayUrl: "https://gateway.test",
					},
					messages: [{ role: "user", content: "4단계로 이동해줘" }],
				}),
			);
			await vi.waitFor(() =>
				expect(
					messages.some((m) => m.requestId === "req-chat-1" && m.type === "finish"),
				).toBe(true),
			);
			expect(messages).toContainEqual(
				expect.objectContaining({
					type: "app_tool_call",
					requestId: "req-chat-1",
					toolCallId: "tc-atlas-1",
					toolName: "skill_atlas_set_step",
					args: { step: 4 },
				}),
			);
			expect(messages).toContainEqual(
				expect.objectContaining({
					type: "tool_result",
					requestId: "req-chat-1",
					success: true,
				}),
			);

			// 4. Clear app skills and verify ACK + removal from skill_list_response
			outer.port2.postMessage(
				JSON.stringify({
					type: "app_skills_clear",
					requestId: "req-clr-1",
					appId: "land.naia.llm-atlas",
				}),
			);
			await vi.waitFor(() =>
				expect(messages).toContainEqual({
					type: "app_skills_result",
					requestId: "req-clr-1",
					ok: true,
				}),
			);

			outer.port2.postMessage(
				JSON.stringify({ type: "skill_list", requestId: "req-list-2" }),
			);
			await vi.waitFor(() =>
				expect(
					messages.some(
						(m) => m.type === "skill_list_response" && m.requestId === "req-list-2",
					),
				).toBe(true),
			);
			const listMsg2 = messages.find(
				(m) => m.type === "skill_list_response" && m.requestId === "req-list-2",
			) as { tools: Array<{ name: string }> };
			expect(listMsg2.tools.some((t) => t.name === "skill_atlas_set_step")).toBe(false);
		} finally {
			outer.port1.close();
			outer.port2.close();
			inner.port1.close();
			inner.port2.close();
			vi.unstubAllGlobals();
			vi.unstubAllEnvs();
		}
	});
});
