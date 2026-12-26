// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CONFIG_STORAGE_KEY } from "../../config";
import { WssRelayTransport } from "../../wss-relay-transport";
import {
	buildLocalBridgeSystemPrompt,
	createLocalBridgeAgent,
	injectLocalOpenAiSystemPrompt,
	saveLocalBridgeConfig,
	setLocalBridgeToken,
} from "../local-bridge-client";

function sseResponse(events: Array<{ event: string; data: unknown }>): Response {
	const encoder = new TextEncoder();
	const payload = events
		.map((ev) => `event: ${ev.event}\ndata: ${JSON.stringify(ev.data)}\n\n`)
		.join("");
	const stream = new ReadableStream<Uint8Array>({
		start(controller) {
			controller.enqueue(encoder.encode(payload));
			controller.close();
		},
	});
	return new Response(stream, {
		status: 200,
		headers: { "Content-Type": "text/event-stream" },
	});
}

describe("local-bridge-client persona system prompt injection", () => {
	beforeEach(() => {
		localStorage.clear();
		sessionStorage.clear();
	});

	afterEach(() => {
		localStorage.clear();
		sessionStorage.clear();
		vi.restoreAllMocks();
	});

	it("uses default agentName '나이아' and base-model identity guard on empty config", () => {
		const prompt = buildLocalBridgeSystemPrompt({});
		expect(prompt).not.toBeNull();
		expect(prompt).toContain("You are 나이아, the user's personal AI assistant.");
		expect(prompt).toContain("Always respond in character as 나이아.");
		expect(prompt).toContain(
			"Never introduce or identify yourself as the underlying base model (such as Qwen, Gemma, Llama, Muse, DeepSeek, or any generic LLM).",
		);
	});

	it("applies custom agentName, userName, persona, honorific, speechStyle, and active character card", () => {
		const prompt = buildLocalBridgeSystemPrompt({
			agentName: "루나",
			userName: "민호",
			persona: "차분한 연구원",
			honorific: "대표님",
			speechStyle: "polite",
			locale: "ko",
			uiPreferences: {
				b2cActiveCardId: "muse",
				b2cCardPersona: "밤하늘을 좋아하는 뮤즈 카드 페르소나",
				b2cCardPersonaCardId: "muse",
				b2cCardLibrary: [
					{
						version: 1,
						id: "muse",
						name: "뮤즈",
						greeting: "안녕!",
						sourceBase64: "",
						rawJson: {
							spec: "chara_card_v3",
							spec_version: "3.0",
							data: { name: "뮤즈", description: "별빛 친구" },
						},
					},
				],
			},
		});
		expect(prompt).not.toBeNull();
		expect(prompt).toContain("You are 루나, the user's personal AI assistant.");
		expect(prompt).toContain("Always respond in character as 루나.");
		expect(prompt).toContain("밤하늘을 좋아하는 뮤즈 카드 페르소나");
		expect(prompt).toContain("민호");
		expect(prompt).toContain("대표님");
	});

	it("omits persona when personaDisabled is true while honoring explicit systemPrompt", () => {
		expect(buildLocalBridgeSystemPrompt({ personaDisabled: true })).toBeNull();
		expect(
			buildLocalBridgeSystemPrompt(
				{ agentName: "루나", persona: "차분한 연구원", personaDisabled: true },
				"Explicit override prompt",
			),
		).toBe("Explicit override prompt");
	});

	it("injectLocalOpenAiSystemPrompt prepends system message, skips duplicate, and wraps prompt-only", () => {
		const sys = "You are 나이아.";
		expect(
			injectLocalOpenAiSystemPrompt(
				[{ role: "user", content: "안녕" }],
				undefined,
				sys,
			),
		).toEqual([
			{ role: "system", content: sys },
			{ role: "user", content: "안녕" },
		]);

		const alreadyWithSystem = [
			{ role: "system", content: "caller system" },
			{ role: "user", content: "안녕" },
		];
		expect(
			injectLocalOpenAiSystemPrompt(alreadyWithSystem, undefined, sys),
		).toBe(alreadyWithSystem);

		expect(injectLocalOpenAiSystemPrompt(undefined, "안녕", sys)).toEqual([
			{ role: "system", content: sys },
			{ role: "user", content: "안녕" },
		]);
	});

	it("injects system message on local-openai direct HTTP and relay /v1/chat/stream", async () => {
		localStorage.setItem(
			CONFIG_STORAGE_KEY,
			JSON.stringify({
				agentName: "루나",
				userName: "민호",
				persona: "따뜻한 조력자",
				locale: "ko",
			}),
		);
		saveLocalBridgeConfig({
			baseUrl: "http://127.0.0.1:3940",
			adapter: "local-openai",
			model: "qwen2.5-7b",
			persistToken: true,
		});
		setLocalBridgeToken("tok-direct");

		const directBodies: Array<Record<string, unknown>> = [];
		const fetchMock = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
			if (typeof init?.body === "string") {
				directBodies.push(JSON.parse(init.body) as Record<string, unknown>);
			}
			return sseResponse([
				{ event: "delta", data: { text: "안녕!" } },
				{ event: "done", data: {} },
			]);
		});

		const emittedDirect: Array<Record<string, unknown>> = [];
		const directAgent = createLocalBridgeAgent({
			fetchImpl: fetchMock as typeof fetch,
			emit: (_event, payload) => {
				emittedDirect.push(JSON.parse(payload) as Record<string, unknown>);
			},
		});

		// 1. messages without system
		await directAgent.sendLine(
			JSON.stringify({
				type: "chat_request",
				requestId: "req-direct-1",
				messages: [{ role: "user", content: "너 누구야?" }],
			}),
		);
		// 2. messages already starting with system
		await directAgent.sendLine(
			JSON.stringify({
				type: "chat_request",
				requestId: "req-direct-2",
				messages: [
					{ role: "system", content: "custom system" },
					{ role: "user", content: "너 누구야?" },
				],
			}),
		);
		// 3. prompt-only without messages
		await directAgent.sendLine(
			JSON.stringify({
				type: "chat_request",
				requestId: "req-direct-3",
				prompt: "프롬프트만",
			}),
		);

		await vi.waitFor(() => {
			expect(
				emittedDirect.filter((e) => e.type === "finish"),
			).toHaveLength(3);
		});

		expect(directBodies).toHaveLength(3);
		const msgs1 = directBodies[0].messages as Array<{ role: string; content: string }>;
		expect(msgs1).toHaveLength(2);
		expect(msgs1[0].role).toBe("system");
		expect(msgs1[0].content).toContain("You are 루나, the user's personal AI assistant.");
		expect(msgs1[1]).toEqual({ role: "user", content: "너 누구야?" });

		const msgs2 = directBodies[1].messages as Array<{ role: string; content: string }>;
		expect(msgs2).toEqual([
			{ role: "system", content: "custom system" },
			{ role: "user", content: "너 누구야?" },
		]);

		const msgs3 = directBodies[2].messages as Array<{ role: string; content: string }>;
		expect(msgs3).toHaveLength(2);
		expect(msgs3[0].role).toBe("system");
		expect(msgs3[0].content).toContain("You are 루나, the user's personal AI assistant.");
		expect(msgs3[1]).toEqual({ role: "user", content: "프롬프트만" });

		// Relay mode
		saveLocalBridgeConfig({
			baseUrl: "http://127.0.0.1:3940",
			transportMode: "relay",
			relayUrl: "wss://relay.naia.land",
			bridgeId: "br_persona_1",
			adapter: "local-openai",
			model: "qwen2.5-7b",
			persistToken: true,
		});
		setLocalBridgeToken("tok-relay");

		vi.spyOn(WssRelayTransport.prototype, "connect").mockResolvedValue();
		vi.spyOn(WssRelayTransport.prototype, "getState").mockReturnValue("connected");
		const relayBodies: Array<Record<string, unknown>> = [];
		vi.spyOn(WssRelayTransport.prototype, "requestStream").mockImplementation(
			async (req, handlers) => {
				relayBodies.push(req.body as Record<string, unknown>);
				handlers.onEvent("delta", { text: "릴레이 응답" });
				handlers.onEvent("done", {});
				return {
					requestId: "rpc-relay-1",
					status: 200,
					headers: {},
					bodyBytes: new Uint8Array(),
					bodyJson: { ok: true },
				};
			},
		);

		const emittedRelay: Array<Record<string, unknown>> = [];
		const relayAgent = createLocalBridgeAgent({
			emit: (_event, payload) => {
				emittedRelay.push(JSON.parse(payload) as Record<string, unknown>);
			},
		});
		await relayAgent.sendLine(
			JSON.stringify({
				type: "chat_request",
				requestId: "req-relay-1",
				messages: [{ role: "user", content: "반가워" }],
			}),
		);
		await vi.waitFor(() => {
			expect(emittedRelay.some((e) => e.type === "finish")).toBe(true);
		});

		expect(relayBodies).toHaveLength(1);
		const relayMsgs = relayBodies[0].messages as Array<{
			role: string;
			content: string;
		}>;
		expect(relayMsgs).toHaveLength(2);
		expect(relayMsgs[0].role).toBe("system");
		expect(relayMsgs[0].content).toContain("You are 루나, the user's personal AI assistant.");
		expect(relayMsgs[1]).toEqual({ role: "user", content: "반가워" });
	});

	it("does NOT inject system message for CLI adapters (claude, agy)", async () => {
		localStorage.setItem(
			CONFIG_STORAGE_KEY,
			JSON.stringify({ agentName: "루나", persona: "따뜻한 조력자" }),
		);
		setLocalBridgeToken("tok-cli");

		for (const adapter of ["claude", "agy"] as const) {
			saveLocalBridgeConfig({
				baseUrl: "http://127.0.0.1:3940",
				adapter,
				persistToken: true,
			});
			const bodies: Array<Record<string, unknown>> = [];
			const fetchMock = vi.fn(
				async (_input: RequestInfo | URL, init?: RequestInit) => {
					if (typeof init?.body === "string") {
						bodies.push(JSON.parse(init.body) as Record<string, unknown>);
					}
					return sseResponse([
						{ event: "delta", data: { text: "ok" } },
						{ event: "done", data: {} },
					]);
				},
			);
			const emitted: Array<Record<string, unknown>> = [];
			const agent = createLocalBridgeAgent({
				fetchImpl: fetchMock as typeof fetch,
				emit: (_event, payload) => {
					emitted.push(JSON.parse(payload) as Record<string, unknown>);
				},
			});
			await agent.sendLine(
				JSON.stringify({
					type: "chat_request",
					requestId: `req-${adapter}`,
					messages: [{ role: "user", content: "hello" }],
				}),
			);
			await vi.waitFor(() => {
				expect(emitted.some((e) => e.type === "finish")).toBe(true);
			});
			expect(bodies).toHaveLength(1);
			expect(bodies[0].messages).toEqual([{ role: "user", content: "hello" }]);
		}
	});
});
