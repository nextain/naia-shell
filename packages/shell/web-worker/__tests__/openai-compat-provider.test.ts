import { describe, expect, it, vi } from "vitest";
import {
	buildPromptCacheShard,
	makeOpenAICompatProvider,
} from "../openai-compat-provider";

function bodyOf(text: string) {
	return new ReadableStream<Uint8Array>({
		start(controller) {
			if (text) controller.enqueue(new TextEncoder().encode(text));
			controller.close();
		},
	});
}

describe("browser gateway provider", () => {
	it.each(["gpt-6.1-terra", "gpt-5.6-luna"])("sends high (gateway-accepted, not xhigh) for %s", async (model) => {
		const fetcher = vi.fn().mockResolvedValue({
			ok: true,
			body: bodyOf('data: {"choices":[{"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n'),
		});
		const provider = makeOpenAICompatProvider({ baseUrl: "https://gateway.test/v1", apiKey: "test-key", auth: "x-anyllm", supportsThinkingLevel: true, fetch: fetcher });
		for await (const _ of provider.chat({ provider: "nextain", model }, [], {})) { /* consume */ }
		expect(JSON.parse(fetcher.mock.calls[0][1].body).reasoning_effort).toBe("high");
	});
	it.each([
		["gpt-6-luna", "low", "low"],
		["gpt-6-luna", "high", "high"],
		["gpt-6-luna", "max", "max"],
		["gpt-6-luna", "xhigh", undefined],
		["deepseek-v4.1-flash", "max", undefined],
	] as const)("sends the supported gateway effort for %s %s", async (model, thinkingLevel, effort) => {
		const fetcher = vi.fn().mockResolvedValue({
			ok: true,
			body: bodyOf('data: {"choices":[{"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n'),
		});
		const provider = makeOpenAICompatProvider({
			baseUrl: "https://gateway.test/v1",
			apiKey: "test-key",
			auth: "x-anyllm",
			supportsThinkingLevel: true,
			fetch: fetcher,
		});
		for await (const _ of provider.chat({ provider: "nextain", model, thinkingLevel }, [], {})) {
			/* consume */
		}
		expect(JSON.parse(fetcher.mock.calls[0][1].body).reasoning_effort).toBe(effort);
	});

	it("sends authenticated server model requests and streams text without a local engine", async () => {
		const stream = new ReadableStream({
			start(controller) {
				controller.enqueue(
					new TextEncoder().encode(
						'data: {"choices":[{"delta":{"content":"hello"}}]}\n\ndata: {"choices":[{"finish_reason":"stop","delta":{}}],"usage":{"prompt_tokens":4,"completion_tokens":2}}\n\ndata: [DONE]\n\n',
					),
				);
				controller.close();
			},
		});
		const fetcher = vi.fn().mockResolvedValue({ ok: true, body: stream });
		const provider = makeOpenAICompatProvider({
			baseUrl: "https://gateway.test/v1",
			apiKey: "test-key",
			auth: "x-anyllm",
			fetch: fetcher,
		});
		const chunks = [];
		for await (const chunk of provider.chat(
			{ provider: "nextain", model: "deepseek-test" },
			[{ role: "user", content: "hi" }],
			{},
		))
			chunks.push(chunk);
		expect(fetcher).toHaveBeenCalledWith(
			"https://gateway.test/v1/chat/completions",
			expect.objectContaining({
				headers: expect.objectContaining({ "X-AnyLLM-Key": "Bearer test-key" }),
				body: expect.stringContaining('"model":"deepseek-test"'),
			}),
		);
		expect(chunks).toContainEqual({ kind: "text", text: "hello" });
		expect(chunks).toContainEqual({
			kind: "usage",
			inputTokens: 4,
			outputTokens: 2,
		});
		expect(chunks.at(-1)).toEqual({ kind: "finish" });
	});
	it("reports authentication failure instead of falling back to a local model", async () => {
		const provider = makeOpenAICompatProvider({
			baseUrl: "https://gateway.test/v1",
			apiKey: "invalid",
			auth: "x-anyllm",
			fetch: vi
				.fn()
				.mockResolvedValue({
					ok: false,
					status: 401,
					statusText: "Unauthorized",
					body: null,
				}),
		});
		await expect(async () => {
			for await (const _ of provider.chat(
				{ provider: "nextain", model: "deepseek-test" },
				[],
				{},
			)) {
			}
		}).rejects.toThrow("401");
	});
	const terraProvider = (body: ReadableStream<Uint8Array> | null) =>
		makeOpenAICompatProvider({
			baseUrl: "https://gateway.test/v1",
			apiKey: "test-key",
			auth: "x-anyllm",
			supportsThinkingLevel: true,
			echoReasoningContent: true,
			fetch: vi.fn().mockResolvedValue({ ok: true, status: 200, body }),
		});
	it("R47 ignores a decoded NaN cost and retains token usage", async () => {
		// JSON has no NaN literal. Inject it only for this decoded usage event.
		const payload = '{"usage":{"prompt_tokens":4,"completion_tokens":2,"cost":null}}';
		const decode = JSON.parse;
		const parse = vi.spyOn(JSON, "parse").mockImplementation((raw, reviver) => {
			const event = decode(raw, reviver);
			if (raw === payload) event.usage.cost = Number.NaN;
			return event;
		});
		try {
			const chunks = [];
			for await (const chunk of terraProvider(bodyOf(`data: ${payload}\n\ndata: [DONE]\n\n`)).chat(
				{ provider: "nextain", model: "gpt-6.1-terra" }, [], {},
			)) chunks.push(chunk);
			expect(chunks).toStrictEqual([
				{ kind: "usage", inputTokens: 4, outputTokens: 2 },
				{ kind: "finish" },
			]);
		} finally {
			parse.mockRestore();
		}
	});
	it.each([
		["a 0-byte body", ""],
		["only blank lines", "\n\n\n"],
		["only the end marker", "data: [DONE]\n\n"],
		["a missing body", null],
	] as const)("R33 treats a 200 stream with %s as a provider error", async (_label, text) => {
		await expect(async () => {
			for await (const _ of terraProvider(text === null ? null : bodyOf(text)).chat(
				{ provider: "nextain", model: "gpt-6.1-terra" },
				[{ role: "user", content: "안녕" }],
				{},
			)) {
			}
		}).rejects.toThrow("without sending any answer");
	});
	it("R33 still streams terra reasoning plus a final answer (gateway reasoning.content shape)", async () => {
		const chunks = [];
		for await (const c of terraProvider(
			bodyOf(
				'data: {"choices":[{"delta":{"reasoning":{"content":"thinking"}}}]}\n\n' +
					'data: {"choices":[{"delta":{"content":"안녕하세요"}}]}\n\n' +
					'data: {"choices":[{"finish_reason":"stop","delta":{}}]}\n\n',
			),
		).chat({ provider: "nextain", model: "gpt-6.1-terra" }, [{ role: "user", content: "안녕" }], {}))
			chunks.push(c);
		expect(chunks).toContainEqual({ kind: "thinking", text: "thinking" });
		expect(chunks).toContainEqual({ kind: "text", text: "안녕하세요" });
		expect(chunks.at(-1)).toEqual({ kind: "finish" });
	});
	it("accumulates solar-pro4 tool_calls continuation deltas with null type, id, and name", async () => {
		const sse =
			'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"call_solar_1","type":"function","function":{"name":"skill_ax_schedule_list","arguments":""}}]}}]}\n\n' +
			'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":null,"type":null,"function":{"name":null,"arguments":"{\\"scope\\":\\"all\\"}"}}]}}]}\n\n' +
			'data: {"choices":[{"finish_reason":"tool_calls","delta":{}}]}\n\n' +
			"data: [DONE]\n\n";
		const provider = makeOpenAICompatProvider({
			baseUrl: "https://gateway.test/v1",
			apiKey: "test-key",
			auth: "x-anyllm",
			fetch: vi.fn().mockResolvedValue({ ok: true, status: 200, body: bodyOf(sse) }),
		});
		const chunks = [];
		for await (const c of provider.chat(
			{ provider: "nextain", model: "solar-pro4" },
			[{ role: "user", content: "list schedules" }],
			{},
		)) {
			chunks.push(c);
		}
		expect(chunks).toContainEqual({
			kind: "toolUse",
			id: "call_solar_1",
			name: "skill_ax_schedule_list",
			args: { scope: "all" },
		});
		expect(chunks.at(-1)).toEqual({ kind: "finish" });
	});
	it("still excludes tool_calls with non-null unsupported type", async () => {
		const sse =
			'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"call_custom_1","type":"custom","function":{"name":"custom_tool","arguments":"{}"}}]}}]}\n\n' +
			'data: {"choices":[{"finish_reason":"tool_calls","delta":{}}]}\n\n' +
			"data: [DONE]\n\n";
		const provider = makeOpenAICompatProvider({
			baseUrl: "https://gateway.test/v1",
			apiKey: "test-key",
			auth: "x-anyllm",
			fetch: vi.fn().mockResolvedValue({ ok: true, status: 200, body: bodyOf(sse) }),
		});
		const chunks = [];
		for await (const c of provider.chat(
			{ provider: "nextain", model: "solar-pro4" },
			[{ role: "user", content: "run custom" }],
			{},
		)) {
			chunks.push(c);
		}
		expect(chunks.filter((c) => c.kind === "toolUse")).toEqual([]);
		expect(chunks.at(-1)).toEqual({ kind: "finish" });
	});

	it("P0-3a buildPromptCacheShard incorporates an optional stable session seed and sends prompt_cache_key", async () => {
		const k1 = await buildPromptCacheShard("deepseek-v4.1-flash", "sys", "seed-a");
		const k2 = await buildPromptCacheShard("deepseek-v4.1-flash", "sys", "seed-a");
		const k3 = await buildPromptCacheShard("deepseek-v4.1-flash", "sys", "seed-b");
		expect(k1).toBe(k2);
		expect(k1).not.toBe(k3);
		expect(k1).toMatch(/^agent-[a-f0-9]{64}$/);

		const sse = 'data: {"choices":[{"delta":{"content":"ok"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n';
		const fetcher = vi.fn().mockImplementation(async () => ({
			ok: true,
			status: 200,
			body: bodyOf(sse),
		}));
		const provider = makeOpenAICompatProvider({
			baseUrl: "https://gateway.test/v1",
			apiKey: "test-key",
			auth: "x-anyllm",
			promptCacheShard: true,
			promptCacheSeed: "session-fixed-seed",
			fetch: fetcher,
		});
		for await (const _ of provider.chat(
			{ provider: "nextain", model: "deepseek-v4.1-flash" },
			[{ role: "user", content: "turn 1" }],
			{ systemPrompt: "stable-prefix" },
		)) {
			// drain
		}
		for await (const _ of provider.chat(
			{ provider: "nextain", model: "deepseek-v4.1-flash" },
			[{ role: "user", content: "turn 2" }],
			{ systemPrompt: "stable-prefix" },
		)) {
			// drain
		}
		const body1 = JSON.parse(fetcher.mock.calls[0][1].body as string);
		const body2 = JSON.parse(fetcher.mock.calls[1][1].body as string);
		expect(body1.prompt_cache_key).toMatch(/^agent-[a-f0-9]{64}$/);
		expect(body1.prompt_cache_key).toBe(body2.prompt_cache_key);
	});
});
