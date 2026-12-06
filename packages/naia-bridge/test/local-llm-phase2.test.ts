import fs from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { type BridgeServerHandle, createBridgeServer } from "../src/server.js";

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

describe("NAIA Bridge Phase 2: Local LLM discovery (/v1/llm/providers) & OpenAI proxy (/v1/llm/chat/completions)", () => {
	let stateDir: string;
	let handle: BridgeServerHandle | null = null;
	let mockLlm: http.Server | null = null;
	let mockLlmPort = 0;

	beforeEach(async () => {
		stateDir = await fs.mkdtemp(path.join(os.tmpdir(), "naia-bridge-p2-"));
		mockLlm = http.createServer((req, res) => {
			if (req.url === "/v1/models" && req.method === "GET") {
				const body = JSON.stringify({
					object: "list",
					data: [{ id: "qwen4-35b-a3b-heretic" }, { id: "gemma-4-26b" }],
				});
				res.writeHead(200, { "Content-Type": "application/json" });
				res.end(body);
				return;
			}
			if (req.url === "/v1/chat/completions" && req.method === "POST") {
				let raw = "";
				req.on("data", (c) => {
					raw += c.toString("utf8");
				});
				req.on("end", () => {
					const parsed = JSON.parse(raw) as { stream?: boolean; tools?: unknown[]; model?: string };
					if (parsed.stream) {
						res.writeHead(200, { "Content-Type": "text/event-stream; charset=utf-8" });
						res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: "hello " } }] })}\n\n`);
						res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: "local" } }] })}\n\n`);
						res.write("data: [DONE]\n\n");
						res.end();
						return;
					}
					const payload = {
						id: "chatcmpl-local-1",
						model: parsed.model,
						choices: [
							{
								index: 0,
								message: {
									role: "assistant",
									content: null,
									tool_calls: Array.isArray(parsed.tools)
										? [{ id: "call_1", type: "function", function: { name: "read_file", arguments: '{"path":"README.md"}' } }]
										: [],
								},
								finish_reason: "tool_calls",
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

	it("discovers running local LLM providers and returns model lists via GET /v1/llm/providers", async () => {
		handle = await createBridgeServer({
			host: "127.0.0.1",
			port: 0,
			stateDir,
			localLlmProviders: [
				{ id: "llama.cpp", name: "llama.cpp", endpoint: `http://127.0.0.1:${mockLlmPort}` },
				{ id: "vllm", name: "vLLM", endpoint: "http://127.0.0.1:1" },
			],
		});
		const token = await pairAndGetToken(handle.port, handle.pairingCode);

		const res = await fetch(`http://127.0.0.1:${handle.port}/v1/llm/providers`, {
			headers: { Authorization: `Bearer ${token}` },
		});
		expect(res.status).toBe(200);
		const body = (await res.json()) as {
			ok: boolean;
			providers: Array<{ id: string; available: boolean; models: string[] }>;
		};
		expect(body.ok).toBe(true);
		const llama = body.providers.find((p) => p.id === "llama.cpp");
		expect(llama?.available).toBe(true);
		expect(llama?.models).toEqual(["qwen4-35b-a3b-heretic", "gemma-4-26b"]);
		const vllm = body.providers.find((p) => p.id === "vllm");
		expect(vllm?.available).toBe(false);
	});

	it("proxies tool-calling JSON and streaming SSE via POST /v1/llm/chat/completions and blocks SSRF", async () => {
		handle = await createBridgeServer({
			host: "127.0.0.1",
			port: 0,
			stateDir,
			localLlmProviders: [
				{ id: "llama.cpp", name: "llama.cpp", endpoint: `http://127.0.0.1:${mockLlmPort}` },
			],
		});
		const token = await pairAndGetToken(handle.port, handle.pairingCode);

		// 1. Non-streaming tool call forwarding
		const jsonRes = await fetch(`http://127.0.0.1:${handle.port}/v1/llm/chat/completions`, {
			method: "POST",
			headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
			body: JSON.stringify({
				provider: "llama.cpp",
				model: "qwen4-35b-a3b-heretic",
				messages: [{ role: "user", content: "Read README.md" }],
				tools: [{ type: "function", function: { name: "read_file", parameters: { type: "object" } } }],
				stream: false,
			}),
		});
		expect(jsonRes.status).toBe(200);
		const jsonBody = (await jsonRes.json()) as {
			choices: Array<{ message: { tool_calls: Array<{ function: { name: string } }> } }>;
		};
		expect(jsonBody.choices[0]?.message.tool_calls[0]?.function.name).toBe("read_file");

		// 2. Streaming SSE passthrough
		const sseRes = await fetch(`http://127.0.0.1:${handle.port}/v1/llm/chat/completions`, {
			method: "POST",
			headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
			body: JSON.stringify({
				provider: "llama.cpp",
				model: "qwen4-35b-a3b-heretic",
				messages: [{ role: "user", content: "hi" }],
				stream: true,
			}),
		});
		expect(sseRes.status).toBe(200);
		const sseText = await sseRes.text();
		expect(sseText).toContain("hello ");
		expect(sseText).toContain("local");
		expect(sseText).toContain("[DONE]");

		// 3. SSRF guard blocks cloud metadata IP
		const ssrfRes = await fetch(`http://127.0.0.1:${handle.port}/v1/llm/chat/completions`, {
			method: "POST",
			headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
			body: JSON.stringify({
				endpoint: "http://169.254.169.254",
				model: "any",
				messages: [{ role: "user", content: "hi" }],
			}),
		});
		expect(ssrfRes.status).toBe(403);
		expect(((await ssrfRes.json()) as { error: string }).error).toBe("ssrf_blocked");
	});
});
