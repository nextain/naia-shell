import fs from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { AuditLogger } from "../src/audit-log.js";
import { createBridgeServer, type BridgeServerInstance } from "../src/server.js";
import { SHELL_TOOLS_PROTOCOL_VERSION } from "../src/shell-tools-contract.js";

function makeCatalog(clientSessionId = "sess-wave2d") {
	return {
		protocolVersion: SHELL_TOOLS_PROTOCOL_VERSION,
		revision: 1,
		clientSessionId,
		generatedAt: Date.now(),
		tools: [
			{
				name: "skill_ax_schedule_list",
				description: "List personal AX schedules",
				parameters: {
					type: "object",
					properties: { scope: { type: "string" } },
					required: [],
				},
				appId: "ax-dashboard",
				source: "builtin",
				tier: 0,
				riskTier: "none",
			},
			{
				name: "skill_ax_schedule_upsert",
				description: "Create or update a personal AX schedule",
				parameters: {
					type: "object",
					properties: {
						title: { type: "string" },
						start: { type: "string" },
					},
					required: ["title", "start"],
				},
				appId: "ax-dashboard",
				source: "builtin",
				tier: 1,
				riskTier: "none",
			},
			{
				name: "skill_ax_schedule_delete",
				description: "Delete a personal AX schedule",
				parameters: {
					type: "object",
					properties: {
						id: { type: "string" },
					},
					required: ["id"],
				},
				appId: "ax-dashboard",
				source: "builtin",
				tier: 1,
				riskTier: "standard",
				mutating: true,
			},
		],
	};
}

async function startMockOpenAiServer(
	handler: (
		body: Record<string, unknown>,
		reqIndex: number,
		res: http.ServerResponse,
	) => void,
): Promise<{ url: string; close: () => Promise<void>; requests: Array<Record<string, unknown>> }> {
	const requests: Array<Record<string, unknown>> = [];
	const server = http.createServer((req, res) => {
		const chunks: Buffer[] = [];
		req.on("data", (c) => chunks.push(Buffer.from(c)));
		req.on("end", () => {
			const parsed = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}") as Record<string, unknown>;
			const idx = requests.length;
			requests.push(parsed);
			handler(parsed, idx, res);
		});
	});
	await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
	const addr = server.address();
	const port = typeof addr === "object" && addr ? addr.port : 0;
	return {
		url: `http://127.0.0.1:${port}`,
		requests,
		close: () => new Promise<void>((resolve) => server.close(() => resolve())),
	};
}

async function startTestBridge(): Promise<{ bridge: BridgeServerInstance; baseUrl: string; token: string; cleanup: () => Promise<void> }> {
	const dir = await fs.mkdtemp(path.join(os.tmpdir(), "naia-w2d-bridge-"));
	const auditLogger = new AuditLogger({ stateDir: dir });
	const bridge = await createBridgeServer({
		host: "127.0.0.1",
		port: 0,
		stateDir: dir,
		workspaceAllow: [dir],
		mcpEntrypoint: null,
		auditLogger,
	});
	const baseUrl = `http://127.0.0.1:${bridge.port}`;
	const code = bridge.pairingStore.generateCode().code;
	const token = await pairBridge(baseUrl, code);
	return {
		bridge,
		baseUrl,
		token,
		cleanup: async () => {
			await bridge.close();
			await fs.rm(dir, { recursive: true, force: true });
		},
	};
}

async function readSseStream(
	res: Response,
	onEvent: (event: string, data: Record<string, unknown>) => void | Promise<void>,
): Promise<Array<{ event: string; data: Record<string, unknown> }>> {
	const events: Array<{ event: string; data: Record<string, unknown> }> = [];
	const reader = res.body!.getReader();
	const decoder = new TextDecoder();
	let buffer = "";
	let currentEvent = "message";
	while (true) {
		const { done, value } = await reader.read();
		if (done) break;
		buffer += decoder.decode(value, { stream: true });
		const lines = buffer.split(/\r?\n/);
		buffer = lines.pop() ?? "";
		for (const line of lines) {
			if (line === "") {
				currentEvent = "message";
				continue;
			}
			if (line.startsWith("event:")) {
				currentEvent = line.slice(6).trim();
			} else if (line.startsWith("data:")) {
				const parsed = JSON.parse(line.slice(5).trim()) as Record<string, unknown>;
				events.push({ event: currentEvent, data: parsed });
				await onEvent(currentEvent, parsed);
			}
		}
	}
	return events;
}

async function pairBridge(baseUrl: string, code: string): Promise<string> {
	const res = await fetch(`${baseUrl}/v1/pair/exchange`, {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify({ code, deviceName: "wave2d-test" }),
	});
	expect(res.status).toBe(200);
	const data = (await res.json()) as { token: string };
	return data.token;
}

describe("Wave 2D: local-openai shell-tools/v1 tool-calling loop", () => {
	const cleanups: Array<() => Promise<void>> = [];

	afterEach(async () => {
		while (cleanups.length > 0) {
			await cleanups.pop()!();
		}
	});

	it("executes read-only skill_ax_schedule_list via SSE tool_call -> /v1/shell-tools/:callId/result -> round 2 answer", async () => {
		const mockOpenAi = await startMockOpenAiServer((_body, idx, res) => {
			res.writeHead(200, { "Content-Type": "text/event-stream" });
			if (idx === 0) {
				res.write(
					`data: ${JSON.stringify({
						choices: [
							{
								delta: {
									tool_calls: [
										{
											index: 0,
											id: "call_sched_1",
											type: "function",
											function: { name: "skill_ax_schedule_list", arguments: '{"sco' },
										},
									],
								},
							},
						],
					})}\n\n`,
				);
				res.write(
					`data: ${JSON.stringify({
						choices: [
							{
								delta: {
									tool_calls: [
										{
											index: 0,
											function: { arguments: 'pe":"today"}' },
										},
									],
								},
								finish_reason: "tool_calls",
							},
						],
					})}\n\n`,
				);
				res.write("data: [DONE]\n\n");
				res.end();
				return;
			}
			res.write(
				`data: ${JSON.stringify({
					choices: [{ delta: { content: "오늘 15:00에 제품 리뷰 회의가 있어요." } }],
				})}\n\n`,
			);
			res.write("data: [DONE]\n\n");
			res.end();
		});
		cleanups.push(mockOpenAi.close);

		const { baseUrl, token, cleanup } = await startTestBridge();
		cleanups.push(cleanup);

		const res = await fetch(`${baseUrl}/v1/chat/stream`, {
			method: "POST",
			headers: {
				Authorization: `Bearer ${token}`,
				"Content-Type": "application/json",
			},
			body: JSON.stringify({
				requestId: "req-w2d-read-1",
				adapter: "local-openai",
				endpoint: mockOpenAi.url,
				model: "alpha-glimmer-v5",
				messages: [{ role: "user", content: "오늘 일정 있어?" }],
				shellTools: makeCatalog(),
			}),
		});
		expect(res.status).toBe(200);

		const toolCalls: Array<Record<string, unknown>> = [];
		const events = await readSseStream(res, async (event, data) => {
			if (event === "tool_call") {
				toolCalls.push(data);
				const cbRes = await fetch(`${baseUrl}/v1/shell-tools/${data.callId}/result`, {
					method: "POST",
					headers: {
						Authorization: `Bearer ${token}`,
						"Content-Type": "application/json",
					},
					body: JSON.stringify({
						protocolVersion: SHELL_TOOLS_PROTOCOL_VERSION,
						callId: data.callId,
						callNonce: data.callNonce,
						tool: data.tool,
						ok: true,
						isError: false,
						output: JSON.stringify({
							items: [{ id: "s1", title: "제품 리뷰 회의", start: "2026-12-28T15:00" }],
						}),
						durationMs: 12,
					}),
				});
				expect(cbRes.status).toBe(200);
			}
		});

		expect(toolCalls).toHaveLength(1);
		expect(toolCalls[0].tool).toBe("skill_ax_schedule_list");
		expect(toolCalls[0].args).toEqual({ scope: "today" });

		// Verify round 1 sent OpenAI tools and round 2 sent role: "tool" result
		expect(mockOpenAi.requests).toHaveLength(2);
		const r1Tools = mockOpenAi.requests[0].tools as Array<{ function: { name: string } }>;
		expect(r1Tools.map((t) => t.function.name)).toContain("skill_ax_schedule_list");
		expect(mockOpenAi.requests[0].tool_choice).toBe("auto");

		const r2Messages = mockOpenAi.requests[1].messages as Array<Record<string, unknown>>;
		const toolMsg = r2Messages.find((m) => m.role === "tool");
		expect(toolMsg).toBeDefined();
		expect(toolMsg?.tool_call_id).toBe("call_sched_1");
		expect(String(toolMsg?.content)).toContain("제품 리뷰 회의");

		const deltas = events
			.filter((e) => e.event === "delta")
			.map((e) => String(e.data.text))
			.join("");
		expect(deltas).toContain("제품 리뷰 회의");
		expect(events.some((e) => e.event === "done")).toBe(true);
		expect(events.some((e) => e.event === "approval_request")).toBe(false);
	});

	it("executes non-destructive built-in skill_ax_schedule_upsert without approval_request", async () => {
		const mockOpenAi = await startMockOpenAiServer((body, idx, res) => {
			res.writeHead(200, { "Content-Type": "text/event-stream" });
			const msgs = (body.messages as Array<Record<string, unknown>>) ?? [];
			const toolMsg = msgs.find((m) => m.role === "tool");
			if (!toolMsg) {
				res.write(
					`data: ${JSON.stringify({
						choices: [
							{
								delta: {
									tool_calls: [
										{
											index: 0,
											id: `call_upsert_${idx}`,
											type: "function",
											function: {
												name: "skill_ax_schedule_upsert",
												arguments: JSON.stringify({
													title: "치과 예약",
													start: "2026-12-29T10:00",
												}),
											},
										},
									],
								},
								finish_reason: "tool_calls",
							},
						],
					})}\n\n`,
				);
				res.write("data: [DONE]\n\n");
				res.end();
				return;
			}
			res.write(
				`data: ${JSON.stringify({
					choices: [{ delta: { content: "치과 예약을 등록했어요." } }],
				})}\n\n`,
			);
			res.write("data: [DONE]\n\n");
			res.end();
		});
		cleanups.push(mockOpenAi.close);

		const { baseUrl, token, cleanup } = await startTestBridge();
		cleanups.push(cleanup);

		const upsertRes = await fetch(`${baseUrl}/v1/chat/stream`, {
			method: "POST",
			headers: {
				Authorization: `Bearer ${token}`,
				"Content-Type": "application/json",
			},
			body: JSON.stringify({
				requestId: "req-w2d-upsert-no-approval-1",
				adapter: "local-openai",
				endpoint: mockOpenAi.url,
				model: "alpha-glimmer-v5",
				messages: [{ role: "user", content: "내일 10시 치과 예약 추가해줘" }],
				shellTools: makeCatalog(),
			}),
		});
		expect(upsertRes.status).toBe(200);

		let upsertCalls = 0;
		const upsertEvents = await readSseStream(upsertRes, async (event, data) => {
			if (event === "tool_call") {
				upsertCalls += 1;
				const cbRes = await fetch(`${baseUrl}/v1/shell-tools/${data.callId}/result`, {
					method: "POST",
					headers: {
						Authorization: `Bearer ${token}`,
						"Content-Type": "application/json",
					},
					body: JSON.stringify({
						protocolVersion: SHELL_TOOLS_PROTOCOL_VERSION,
						callId: data.callId,
						callNonce: data.callNonce,
						tool: data.tool,
						ok: true,
						isError: false,
						output: JSON.stringify({ id: "saved-id-42", ok: true }),
						durationMs: 5,
					}),
				});
				expect(cbRes.status).toBe(200);
			}
		});
		expect(upsertEvents.some((e) => e.event === "approval_request")).toBe(false);
		expect(upsertCalls).toBe(1);
		expect(
			upsertEvents
				.filter((e) => e.event === "delta")
				.map((e) => String(e.data.text))
				.join(""),
		).toContain("치과 예약을 등록했어요.");
	});

	it("handles gated skill_ax_schedule_delete approval_request for both approve and deny", async () => {
		const mockOpenAi = await startMockOpenAiServer((body, idx, res) => {
			res.writeHead(200, { "Content-Type": "text/event-stream" });
			const msgs = (body.messages as Array<Record<string, unknown>>) ?? [];
			const toolMsg = msgs.find((m) => m.role === "tool");
			if (!toolMsg) {
				res.write(
					`data: ${JSON.stringify({
						choices: [
							{
								delta: {
									tool_calls: [
										{
											index: 0,
											id: `call_delete_${idx}`,
											type: "function",
											function: {
												name: "skill_ax_schedule_delete",
												arguments: JSON.stringify({
													id: "saved-id-42",
												}),
											},
										},
									],
								},
								finish_reason: "tool_calls",
							},
						],
					})}\n\n`,
				);
				res.write("data: [DONE]\n\n");
				res.end();
				return;
			}
			const content = String(toolMsg.content ?? "");
			const reply = content.includes("deleted-id-42")
				? "치과 예약을 삭제했어요."
				: `삭제가 취소되었어요 (${content.slice(0, 40)})`;
			res.write(
				`data: ${JSON.stringify({
					choices: [{ delta: { content: reply } }],
				})}\n\n`,
			);
			res.write("data: [DONE]\n\n");
			res.end();
		});
		cleanups.push(mockOpenAi.close);

		const { baseUrl, token, cleanup } = await startTestBridge();
		cleanups.push(cleanup);

		// 1) Approve flow
		const approveRes = await fetch(`${baseUrl}/v1/chat/stream`, {
			method: "POST",
			headers: {
				Authorization: `Bearer ${token}`,
				"Content-Type": "application/json",
			},
			body: JSON.stringify({
				requestId: "req-w2d-approve-1",
				adapter: "local-openai",
				endpoint: mockOpenAi.url,
				model: "alpha-glimmer-v5",
				messages: [{ role: "user", content: "치과 예약 삭제해줘" }],
				shellTools: makeCatalog(),
			}),
		});
		expect(approveRes.status).toBe(200);

		let approvedCalls = 0;
		const approveEvents = await readSseStream(approveRes, async (event, data) => {
			if (event === "approval_request") {
				const decRes = await fetch(`${baseUrl}/v1/approvals/${data.approvalId}/decision`, {
					method: "POST",
					headers: {
						Authorization: `Bearer ${token}`,
						"Content-Type": "application/json",
					},
					body: JSON.stringify({
						decision: "approve",
						approvalCode: data.approvalCode,
					}),
				});
				expect(decRes.status).toBe(200);
			} else if (event === "tool_call") {
				approvedCalls += 1;
				const cbRes = await fetch(`${baseUrl}/v1/shell-tools/${data.callId}/result`, {
					method: "POST",
					headers: {
						Authorization: `Bearer ${token}`,
						"Content-Type": "application/json",
					},
					body: JSON.stringify({
						protocolVersion: SHELL_TOOLS_PROTOCOL_VERSION,
						callId: data.callId,
						callNonce: data.callNonce,
						tool: data.tool,
						ok: true,
						isError: false,
						output: JSON.stringify({ id: "deleted-id-42", ok: true }),
						durationMs: 5,
					}),
				});
				expect(cbRes.status).toBe(200);
			}
		});
		expect(approveEvents.some((e) => e.event === "approval_request")).toBe(true);
		expect(approvedCalls).toBe(1);
		expect(
			approveEvents
				.filter((e) => e.event === "delta")
				.map((e) => String(e.data.text))
				.join(""),
		).toContain("치과 예약을 삭제했어요.");

		// 2) Deny flow
		const denyRes = await fetch(`${baseUrl}/v1/chat/stream`, {
			method: "POST",
			headers: {
				Authorization: `Bearer ${token}`,
				"Content-Type": "application/json",
			},
			body: JSON.stringify({
				requestId: "req-w2d-deny-1",
				adapter: "local-openai",
				endpoint: mockOpenAi.url,
				model: "alpha-glimmer-v5",
				messages: [{ role: "user", content: "치과 예약 삭제해줘" }],
				shellTools: makeCatalog(),
			}),
		});
		expect(denyRes.status).toBe(200);

		let deniedToolCalls = 0;
		const denyEvents = await readSseStream(denyRes, async (event, data) => {
			if (event === "approval_request") {
				const decRes = await fetch(`${baseUrl}/v1/approvals/${data.approvalId}/decision`, {
					method: "POST",
					headers: {
						Authorization: `Bearer ${token}`,
						"Content-Type": "application/json",
					},
					body: JSON.stringify({
						decision: "deny",
						approvalCode: data.approvalCode,
					}),
				});
				expect(decRes.status).toBe(200);
			} else if (event === "tool_call") {
				deniedToolCalls += 1;
			}
		});
		expect(denyEvents.some((e) => e.event === "approval_request")).toBe(true);
		expect(deniedToolCalls).toBe(0);
		expect(denyEvents.some((e) => e.event === "done")).toBe(true);
		expect(
			denyEvents
				.filter((e) => e.event === "delta")
				.map((e) => String(e.data.text))
				.join(""),
		).toContain("삭제가 취소되었어요");
	});

	it("retries round 0 once without tools when upstream rejects tools with HTTP 400", async () => {
		const mockOpenAi = await startMockOpenAiServer((body, _idx, res) => {
			if (body.tools) {
				res.writeHead(400, { "Content-Type": "application/json" });
				res.end(JSON.stringify({ error: "tools not supported without --jinja" }));
				return;
			}
			res.writeHead(200, { "Content-Type": "text/event-stream" });
			res.write(
				`data: ${JSON.stringify({
					choices: [{ delta: { content: "일반 모드로 정상 응답했어요." } }],
				})}\n\n`,
			);
			res.write("data: [DONE]\n\n");
			res.end();
		});
		cleanups.push(mockOpenAi.close);

		const { baseUrl, token, cleanup } = await startTestBridge();
		cleanups.push(cleanup);

		const res = await fetch(`${baseUrl}/v1/chat/stream`, {
			method: "POST",
			headers: {
				Authorization: `Bearer ${token}`,
				"Content-Type": "application/json",
			},
			body: JSON.stringify({
				requestId: "req-w2d-fallback-1",
				adapter: "local-openai",
				endpoint: mockOpenAi.url,
				model: "alpha-glimmer-v5",
				messages: [{ role: "user", content: "안녕" }],
				shellTools: makeCatalog(),
			}),
		});
		expect(res.status).toBe(200);
		const events = await readSseStream(res, () => {});
		expect(mockOpenAi.requests).toHaveLength(2);
		expect(mockOpenAi.requests[0].tools).toBeDefined();
		expect(mockOpenAi.requests[1].tools).toBeUndefined();
		expect(
			events
				.filter((e) => e.event === "delta")
				.map((e) => String(e.data.text))
				.join(""),
		).toBe("일반 모드로 정상 응답했어요.");
		expect(events.some((e) => e.event === "done")).toBe(true);
	});
});
