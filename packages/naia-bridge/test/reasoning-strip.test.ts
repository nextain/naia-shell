import fs from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
	ReasoningStreamState,
	stripReasoningFromCompletionPayload,
	stripReasoningFromSseChunk,
	stripReasoningTags,
} from "../src/reasoning-strip.js";
import { type BridgeServerHandle, createBridgeServer } from "../src/server.js";

const CANARY = "CANARY_SECRET_TOKEN_9f3c7e2a";

async function pairAndGetToken(port: number, pairingCode: string): Promise<string> {
	const res = await fetch(`http://127.0.0.1:${port}/v1/pair/exchange`, {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify({ code: pairingCode }),
	});
	expect(res.status).toBe(200);
	const data = (await res.json()) as { token: string };
	return data.token;
}

describe("reasoning-strip unit tests", () => {
	it("strips <think>, <|thought|>, case-insensitive, and unclosed trailing blocks while preserving normal text and JSON", () => {
		expect(stripReasoningTags(`<think>${CANARY}</think>Visible answer`)).toBe("Visible answer");
		expect(stripReasoningTags(`<THINK>${CANARY}</tHiNk>Visible`)).toBe("Visible");
		expect(
			stripReasoningTags(`<|thought|>${CANARY}<|/thought|>{"ok":true,"value":42}`),
		).toBe('{"ok":true,"value":42}');
		expect(
			stripReasoningTags(`Before <|ThOuGhT|>${CANARY}<|/ThOuGhT|> After`),
		).toBe("Before  After");
		expect(stripReasoningTags(`Safe prefix<think>${CANARY} unclosed tail`)).toBe("Safe prefix");
		expect(stripReasoningTags(`Safe prefix<|thought|>${CANARY} unclosed`)).toBe("Safe prefix");
		expect(
			stripReasoningTags(`A<think>one</think>B<|thought|>two<|/thought|>C<think>${CANARY}`),
		).toBe("ABC");
		// Preserves non-tag angle brackets and Turkish dotted I (UTF-16 length safety)
		expect(stripReasoningTags(`İ<think>${CANARY}</think>İ < 5`)).toBe("İİ < 5");
		expect(stripReasoningTags("a < b && c > d")).toBe("a < b && c > d");
		expect(stripReasoningTags("plain text without tags")).toBe("plain text without tags");
	});

	it("runs in linear O(n) time without ReDoS on pathological angle-bracket inputs", () => {
		const pathological = `${"<think".repeat(20_000)}<think>${CANARY}`;
		const started = performance.now();
		const stripped = stripReasoningTags(pathological);
		const elapsedMs = performance.now() - started;
		expect(stripped).not.toContain(CANARY);
		expect(stripped).toBe("<think".repeat(20_000));
		expect(elapsedMs).toBeLessThan(200);
	});

	it("strips reasoning_content and reasoning recursively from completion payloads while leaving tool_calls untouched", () => {
		const input = {
			id: "chatcmpl-1",
			reasoning: `${CANARY}-top`,
			reasoning_content: `${CANARY}-top-rc`,
			choices: [
				{
					index: 0,
					reasoning: `${CANARY}-choice`,
					message: {
						role: "assistant",
						reasoning_content: `${CANARY}-msg-rc`,
						reasoning: `${CANARY}-msg-r`,
						content: `<think>${CANARY}-tag</think>Hello <|thought|>${CANARY}-thought<|/thought|>world<think>${CANARY}-unclosed`,
						tool_calls: [
							{
								id: "call_1",
								type: "function",
								function: {
									name: "write_file",
									arguments: JSON.stringify({ content: "<think>literal user doc</think>" }),
								},
							},
						],
					},
					finish_reason: "tool_calls",
				},
			],
		};

		const snapshotBefore = JSON.stringify(input);
		const cleaned = stripReasoningFromCompletionPayload(input) as Record<string, unknown>;
		// Pure: input object not mutated
		expect(JSON.stringify(input)).toBe(snapshotBefore);

		const serialized = JSON.stringify(cleaned);
		expect(serialized).not.toContain(CANARY);
		expect(cleaned).not.toHaveProperty("reasoning");
		expect(cleaned).not.toHaveProperty("reasoning_content");

		const choice = (cleaned.choices as Array<Record<string, unknown>>)[0];
		expect(choice).not.toHaveProperty("reasoning");
		const message = choice.message as Record<string, unknown>;
		expect(message).not.toHaveProperty("reasoning_content");
		expect(message).not.toHaveProperty("reasoning");
		expect(message.content).toBe("Hello world");
		// tool_calls left completely untouched
		expect(message.tool_calls).toEqual(input.choices[0].message.tool_calls);
	});

	it("strips reasoning from SSE chunks including cross-chunk <think> tags, passes [DONE]/non-JSON, and fails closed on malformed reasoning JSON", () => {
		const streamState = new ReasoningStreamState();

		expect(stripReasoningFromSseChunk("data: [DONE]", streamState)).toBe("data: [DONE]");
		expect(stripReasoningFromSseChunk(": keep-alive", streamState)).toBe(": keep-alive");
		expect(stripReasoningFromSseChunk("", streamState)).toBe("");
		expect(stripReasoningFromSseChunk("data: plain-non-json-note", streamState)).toBe(
			"data: plain-non-json-note",
		);

		// Fail closed on unparseable JSON containing reasoning_content or <think>
		expect(
			stripReasoningFromSseChunk(
				`data: {"choices":[{"delta":{"reasoning_content":"${CANARY}"`,
				streamState,
			),
		).toBeNull();
		expect(
			stripReasoningFromSseChunk(
				`data: {"choices":[{"delta":{"content":"<think>${CANARY}"`,
				streamState,
			),
		).toBeNull();

		// Cross-chunk <think> split across tag boundaries + delta.reasoning_content
		const rawChunks = [
			`data: ${JSON.stringify({ choices: [{ index: 0, delta: { reasoning_content: `${CANARY}-1`, content: "Hi <thi" } }] })}`,
			`data: ${JSON.stringify({ choices: [{ index: 0, delta: { reasoning: `${CANARY}-2`, content: `nk>${CANARY}-3</th` } }] })}`,
			`data: ${JSON.stringify({ choices: [{ index: 0, delta: { content: "ink>there <|thought|>" } }] })}`,
			`data: ${JSON.stringify({ choices: [{ index: 0, delta: { content: `${CANARY}-4<|/thought|>!` } }] })}`,
			`data: ${JSON.stringify({ choices: [{ index: 0, delta: { content: `<think>${CANARY}-5` }, finish_reason: "stop" }] })}`,
		];

		let assembled = "";
		for (const line of rawChunks) {
			const cleaned = stripReasoningFromSseChunk(line, streamState);
			expect(cleaned).not.toBeNull();
			expect(cleaned).not.toContain(CANARY);
			expect(cleaned).not.toContain("reasoning_content");
			const parsed = JSON.parse(cleaned!.slice(6)) as {
				choices: Array<{ delta: { content?: string } }>;
			};
			assembled += parsed.choices[0]?.delta.content ?? "";
		}
		expect(assembled).toBe("Hi there !");
	});
});

describe("naia-bridge HTTP local-LLM proxy reasoning strip & reasoning_effort integration", () => {
	let stateDir: string;
	let handle: BridgeServerHandle | null = null;
	let mockLlm: http.Server | null = null;
	let mockLlmPort = 0;
	let receivedUpstreamBodies: Array<Record<string, unknown>> = [];

	beforeEach(async () => {
		stateDir = await fs.mkdtemp(path.join(os.tmpdir(), "naia-bridge-rstrip-"));
		receivedUpstreamBodies = [];
		mockLlm = http.createServer((req, res) => {
			if (req.url === "/v1/chat/completions" && req.method === "POST") {
				let raw = "";
				req.on("data", (chunk) => {
					raw += chunk.toString("utf8");
				});
				req.on("end", () => {
					const parsed = JSON.parse(raw) as Record<string, unknown>;
					receivedUpstreamBodies.push(parsed);

					if (parsed.stream === true) {
						res.writeHead(200, { "Content-Type": "text/event-stream; charset=utf-8" });
						res.write(
							`data: ${JSON.stringify({
								id: "cmpl-sse-1",
								choices: [
									{
										index: 0,
										delta: { reasoning_content: `${CANARY}-sse-rc`, content: "Hello <thi" },
										finish_reason: null,
									},
								],
							})}\n\n`,
						);
						res.write(
							`data: ${JSON.stringify({
								id: "cmpl-sse-1",
								choices: [
									{
										index: 0,
										delta: { reasoning: `${CANARY}-sse-r`, content: `nk>${CANARY}-sse-tag</th` },
										finish_reason: null,
									},
								],
							})}\n\n`,
						);
						// Malformed SSE chunk containing reasoning_content (must fail closed!)
						res.write(`data: {"choices":[{"delta":{"reasoning_content":"${CANARY}-broken"\n\n`);
						res.write(
							`data: ${JSON.stringify({
								id: "cmpl-sse-1",
								choices: [
									{
										index: 0,
										delta: { content: `ink>world!<think>${CANARY}-unclosed` },
										finish_reason: "stop",
									},
								],
							})}\n\n`,
						);
						res.write("data: [DONE]\n\n");
						res.end();
						return;
					}

					const payload = {
						id: "cmpl-json-1",
						model: parsed.model,
						reasoning_content: `${CANARY}-top`,
						choices: [
							{
								index: 0,
								message: {
									role: "assistant",
									reasoning_content: `${CANARY}-msg`,
									reasoning: `${CANARY}-reason`,
									content: `<think>${CANARY}-inline</think>Clean answer<|thought|>${CANARY}-thought<|/thought|>`,
									tool_calls: [
										{
											id: "call_ok",
											type: "function",
											function: { name: "get_status", arguments: '{"ok":true}' },
										},
									],
								},
								finish_reason: "stop",
							},
						],
					};
					res.writeHead(200, { "Content-Type": "application/json" });
					res.end(JSON.stringify(payload));
				});
				return;
			}
			res.writeHead(404);
			res.end();
		});
		await new Promise<void>((resolve) => {
			mockLlm!.listen(0, "127.0.0.1", () => {
				const addr = mockLlm!.address();
				if (addr && typeof addr === "object") mockLlmPort = addr.port;
				resolve();
			});
		});
	});

	afterEach(async () => {
		if (handle) {
			await handle.close();
			handle = null;
		}
		if (mockLlm) {
			await new Promise<void>((resolve) => mockLlm!.close(() => resolve()));
			mockLlm = null;
		}
		await fs.rm(stateDir, { recursive: true, force: true });
	});

	it("never leaks reasoning_content or <think> canary over /v1/llm/chat/completions (JSON + SSE) or /v1/chat/stream", async () => {
		handle = await createBridgeServer({
			host: "127.0.0.1",
			port: 0,
			stateDir,
			env: {
				...process.env,
				NAIA_BRIDGE_LLAMACPP_URL: `http://127.0.0.1:${mockLlmPort}`,
			},
		});
		const token = await pairAndGetToken(handle.port, handle.pairingCode);

		// 1. Non-stream JSON proxy
		const jsonRes = await fetch(`http://127.0.0.1:${handle.port}/v1/llm/chat/completions`, {
			method: "POST",
			headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
			body: JSON.stringify({
				provider: "llama.cpp",
				model: "alpha-glimmer",
				messages: [{ role: "user", content: "hello" }],
				stream: false,
			}),
		});
		expect(jsonRes.status).toBe(200);
		const jsonRaw = await jsonRes.text();
		expect(jsonRaw).not.toContain(CANARY);
		expect(jsonRaw).not.toContain("reasoning_content");
		expect(jsonRaw).not.toContain('"reasoning"');
		const jsonBody = JSON.parse(jsonRaw) as {
			choices: Array<{
				message: { content: string; tool_calls: Array<{ function: { name: string } }> };
			}>;
		};
		expect(jsonBody.choices[0]?.message.content).toBe("Clean answer");
		expect(jsonBody.choices[0]?.message.tool_calls[0]?.function.name).toBe("get_status");

		// 2. Streaming SSE proxy
		const sseRes = await fetch(`http://127.0.0.1:${handle.port}/v1/llm/chat/completions`, {
			method: "POST",
			headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
			body: JSON.stringify({
				provider: "llama.cpp",
				model: "alpha-glimmer",
				messages: [{ role: "user", content: "stream" }],
				stream: true,
			}),
		});
		expect(sseRes.status).toBe(200);
		const sseRaw = await sseRes.text();
		expect(sseRaw).not.toContain(CANARY);
		expect(sseRaw).not.toContain("reasoning_content");
		expect(sseRaw).toContain("Hello ");
		expect(sseRaw).toContain("world!");
		expect(sseRaw).toContain("data: [DONE]");

		// 3. /v1/chat/stream (local-openai adapter path)
		const chatRes = await fetch(`http://127.0.0.1:${handle.port}/v1/chat/stream`, {
			method: "POST",
			headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
			body: JSON.stringify({
				requestId: "req-strip-chat-1",
				adapter: "local-openai",
				endpoint: `http://127.0.0.1:${mockLlmPort}`,
				model: "alpha-glimmer",
				messages: [{ role: "user", content: "stream via chat" }],
			}),
		});
		expect(chatRes.status).toBe(200);
		const chatSse = await chatRes.text();
		expect(chatSse).not.toContain(CANARY);
		expect(chatSse).not.toContain("reasoning_content");
		expect(chatSse).toContain("Hello ");
		expect(chatSse).toContain("world!");
		expect(chatSse).toContain("event: done");
	});

	it("injects reasoning_effort: 'low' by default for llama.cpp and preserves caller-supplied 'high'", async () => {
		handle = await createBridgeServer({
			host: "127.0.0.1",
			port: 0,
			stateDir,
			localLlmProviders: [
				{ id: "llama.cpp", name: "llama.cpp", endpoint: `http://127.0.0.1:${mockLlmPort}` },
				{ id: "ollama", name: "Ollama", endpoint: `http://127.0.0.1:${mockLlmPort}` },
			],
		});
		const token = await pairAndGetToken(handle.port, handle.pairingCode);

		// 1. Omitted reasoning_effort on provider: llama.cpp -> defaults to "low"
		const r1 = await fetch(`http://127.0.0.1:${handle.port}/v1/llm/chat/completions`, {
			method: "POST",
			headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
			body: JSON.stringify({
				provider: "llama.cpp",
				model: "alpha-glimmer",
				messages: [{ role: "user", content: "default effort" }],
			}),
		});
		expect(r1.status).toBe(200);
		await r1.text();
		expect(receivedUpstreamBodies.at(-1)?.reasoning_effort).toBe("low");

		// 2. Caller-supplied reasoning_effort: "high" -> preserved untouched
		const r2 = await fetch(`http://127.0.0.1:${handle.port}/v1/llm/chat/completions`, {
			method: "POST",
			headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
			body: JSON.stringify({
				provider: "llama.cpp",
				model: "alpha-glimmer",
				messages: [{ role: "user", content: "high effort" }],
				reasoning_effort: "high",
			}),
		});
		expect(r2.status).toBe(200);
		await r2.text();
		expect(receivedUpstreamBodies.at(-1)?.reasoning_effort).toBe("high");

		// 3. Non-llama.cpp provider without reasoning_effort -> not injected
		const r3 = await fetch(`http://127.0.0.1:${handle.port}/v1/llm/chat/completions`, {
			method: "POST",
			headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
			body: JSON.stringify({
				provider: "ollama",
				model: "qwen3:4b",
				messages: [{ role: "user", content: "ollama call" }],
			}),
		});
		expect(r3.status).toBe(200);
		await r3.text();
		expect(receivedUpstreamBodies.at(-1)?.reasoning_effort).toBeUndefined();

		// 4. Direct endpoint matching llama.cpp config (no provider field) -> defaults to "low"
		const r4 = await fetch(`http://127.0.0.1:${handle.port}/v1/llm/chat/completions`, {
			method: "POST",
			headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
			body: JSON.stringify({
				endpoint: `http://127.0.0.1:${mockLlmPort}`,
				model: "alpha-glimmer",
				messages: [{ role: "user", content: "direct llama endpoint" }],
			}),
		});
		expect(r4.status).toBe(200);
		await r4.text();
		expect(receivedUpstreamBodies.at(-1)?.reasoning_effort).toBe("low");

		// 5. /v1/chat/stream (local-openai) targeting llama.cpp -> default "low", caller "high" preserved
		const r5 = await fetch(`http://127.0.0.1:${handle.port}/v1/chat/stream`, {
			method: "POST",
			headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
			body: JSON.stringify({
				requestId: "req-effort-default",
				adapter: "local-openai",
				endpoint: `http://127.0.0.1:${mockLlmPort}`,
				model: "alpha-glimmer",
				messages: [{ role: "user", content: "stream default effort" }],
			}),
		});
		expect(r5.status).toBe(200);
		await r5.text();
		expect(receivedUpstreamBodies.at(-1)?.reasoning_effort).toBe("low");

		const r6 = await fetch(`http://127.0.0.1:${handle.port}/v1/chat/stream`, {
			method: "POST",
			headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
			body: JSON.stringify({
				requestId: "req-effort-high",
				adapter: "local-openai",
				endpoint: `http://127.0.0.1:${mockLlmPort}`,
				model: "alpha-glimmer",
				reasoning_effort: "high",
				messages: [{ role: "user", content: "stream high effort" }],
			}),
		});
		expect(r6.status).toBe(200);
		await r6.text();
		expect(receivedUpstreamBodies.at(-1)?.reasoning_effort).toBe("high");
	});
});
