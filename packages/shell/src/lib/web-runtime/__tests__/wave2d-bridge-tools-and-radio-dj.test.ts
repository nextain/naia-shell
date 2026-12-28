// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { validateShellToolCatalogSnapshot } from "../../../../../naia-bridge/src/shell-tools-contract";
import { appRegistry } from "../../app-registry";
import { WssRelayTransport } from "../../wss-relay-transport";
import { createAgentBridge } from "../agent-bridge";
import {
	buildLocalBridgeSystemPrompt,
	createLocalBridgeAgent,
	saveLocalBridgeConfig,
	setLocalBridgeToken,
} from "../local-bridge-client";
import {
	buildLocalBridgeShellToolsCatalog,
	executeLocalBridgeShellToolCall,
} from "../local-bridge-shell-tools";
import { createMemoryWebFs } from "../web-fs";
import {
	createWebRadioDj,
	WEB_DJ_OPENING_GRACE_MS,
} from "../web-radio-dj";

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

describe("Wave 2D: shell-tools/v1 catalog, SSE tool_call execution, and Radio DJ periodic chatter", () => {
	beforeEach(() => {
		localStorage.clear();
		sessionStorage.clear();
	});

	afterEach(() => {
		localStorage.clear();
		sessionStorage.clear();
		appRegistry.unregister("wave2d-test-app");
		vi.restoreAllMocks();
	});

	it("buildLocalBridgeShellToolsCatalog passes bridge validateShellToolCatalogSnapshot and includes AX, AppStore, and registered app tools", () => {
		appRegistry.register({
			id: "wave2d-test-app",
			name: "Wave 2D Test App",
			icon: "W",
			center: () => null,
			tools: [
				{
					name: "skill_wave2d_ping",
					description: "Ping test app",
					parameters: { type: "object", properties: {}, required: [] },
					tier: 0,
				},
			],
		});

		const catalog = buildLocalBridgeShellToolsCatalog({
			clientSessionId: "sess-catalog-1",
			revision: 3,
		});
		const validated = validateShellToolCatalogSnapshot(catalog);
		const names = validated.tools.map((t) => t.name);
		expect(names).toContain("skill_ax_schedule_list");
		expect(names).toContain("skill_ax_schedule_upsert");
		expect(names).toContain("skill_ax_doc_list");
		expect(names).toContain("skill_appstore_list");
		expect(names).toContain("skill_wave2d_ping");

		// System prompt allows factual base model disclosure & guides tool use
		const prompt = buildLocalBridgeSystemPrompt({});
		expect(prompt).toContain("[Runtime Info]");
		expect(prompt).toContain("Built-in Naia apps");
	});

	it("local-bridge-client attaches shellTools, executes skill_ax_schedule_list against WebFs, and posts result over Direct HTTP and Relay", async () => {
		const fs = createMemoryWebFs();
		await fs.writeBytes(
			"naia-adk/ax/schedule.json",
			JSON.stringify({
				version: 1,
				items: [
					{
						id: "sched-1",
						title: "Wave 2D 통합 점검",
						kind: "schedule",
						status: "todo",
						start: "2026-12-28T14:00",
						createdAt: 1,
						updatedAt: 1,
					},
				],
			}),
		);

		// 1) Direct HTTP path
		saveLocalBridgeConfig({
			baseUrl: "http://127.0.0.1:3940",
			adapter: "local-openai",
			model: "alpha-glimmer-v5",
			persistToken: true,
		});
		setLocalBridgeToken("tok-w2d-direct");

		const directStreamBodies: Array<Record<string, unknown>> = [];
		const directCallbackBodies: Array<Record<string, unknown>> = [];
		let directCallbackUrl = "";

		const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
			const url = String(input);
			if (url.endsWith("/v1/chat/stream")) {
				directStreamBodies.push(
					JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>,
				);
				return sseResponse([
					{
						event: "tool_call",
						data: {
							protocolVersion: "shell-tools/v1",
							requestId: "req-direct-tool",
							callId: "stc_direct_1",
							callNonce: "nonce_direct_1",
							tool: "skill_ax_schedule_list",
							appId: "ax-dashboard",
							args: { scope: "all" },
							deadlineMs: Date.now() + 20_000,
							stream: false,
						},
					},
					{ event: "delta", data: { text: "일정을 확인했어요." } },
					{ event: "done", data: {} },
				]);
			}
			if (url.includes("/v1/shell-tools/stc_direct_1/result")) {
				directCallbackUrl = url;
				directCallbackBodies.push(
					JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>,
				);
				return new Response(JSON.stringify({ ok: true }), {
					status: 200,
					headers: { "Content-Type": "application/json" },
				});
			}
			return new Response(JSON.stringify({ ok: true }), { status: 404 });
		});

		const emitted: Array<Record<string, unknown>> = [];
		const directAgent = createLocalBridgeAgent({
			fetchImpl: fetchMock as typeof fetch,
			getFs: () => fs,
			emit: (_event, payload) => {
				emitted.push(JSON.parse(payload) as Record<string, unknown>);
			},
		});

		await directAgent.sendLine(
			JSON.stringify({
				type: "chat_request",
				requestId: "req-direct-tool",
				messages: [{ role: "user", content: "오늘 일정 있어?" }],
			}),
		);

		await vi.waitFor(() => {
			expect(directCallbackBodies.length).toBeGreaterThan(0);
			expect(emitted.some((e) => e.type === "finish")).toBe(true);
		});

		const directStreamBody = directStreamBodies[0];
		const directCallbackBody = directCallbackBodies[0];
		expect(directStreamBody.shellTools).toBeDefined();
		expect(directCallbackUrl).toContain("/v1/shell-tools/stc_direct_1/result");
		expect(directCallbackBody.protocolVersion).toBe("shell-tools/v1");
		expect(directCallbackBody.callId).toBe("stc_direct_1");
		expect(directCallbackBody.callNonce).toBe("nonce_direct_1");
		expect(directCallbackBody.ok).toBe(true);
		expect(String(directCallbackBody.output)).toContain("Wave 2D 통합 점검");

		// 2) Relay transport path
		saveLocalBridgeConfig({
			baseUrl: "http://127.0.0.1:3940",
			transportMode: "relay",
			relayUrl: "wss://relay.naia.land",
			bridgeId: "br_w2d_relay",
			adapter: "local-openai",
			model: "alpha-glimmer-v5",
			persistToken: true,
		});
		setLocalBridgeToken("tok-w2d-relay");

		vi.spyOn(WssRelayTransport.prototype, "connect").mockResolvedValue();
		vi.spyOn(WssRelayTransport.prototype, "getState").mockReturnValue("connected");

		const relayStreamBodies: Array<Record<string, unknown>> = [];
		const relayCallbackReqs: Array<{ path?: string; body?: unknown }> = [];
		vi.spyOn(WssRelayTransport.prototype, "request").mockImplementation(async (req) => {
			if (req.path.includes("/v1/shell-tools/")) {
				relayCallbackReqs.push({ path: req.path, body: req.body });
			}
			return {
				requestId: "rpc-cb",
				status: 200,
				headers: { "content-type": "application/json" },
				bodyBytes: new Uint8Array(),
				bodyJson: { ok: true },
			};
		});
		vi.spyOn(WssRelayTransport.prototype, "requestStream").mockImplementation(
			async (req, handlers) => {
				relayStreamBodies.push(req.body as Record<string, unknown>);
				handlers.onEvent("tool_call", {
					protocolVersion: "shell-tools/v1",
					requestId: "req-relay-tool",
					callId: "stc_relay_1",
					callNonce: "nonce_relay_1",
					tool: "skill_ax_schedule_list",
					appId: "ax-dashboard",
					args: { scope: "all" },
					deadlineMs: Date.now() + 20_000,
					stream: false,
				});
				handlers.onEvent("delta", { text: "릴레이 일정 응답" });
				handlers.onEvent("done", {});
				return {
					requestId: "rpc-stream",
					status: 200,
					headers: {},
					bodyBytes: new Uint8Array(),
					bodyJson: { ok: true },
				};
			},
		);

		const relayEmitted: Array<Record<string, unknown>> = [];
		const relayAgent = createLocalBridgeAgent({
			getFs: () => fs,
			emit: (_event, payload) => {
				relayEmitted.push(JSON.parse(payload) as Record<string, unknown>);
			},
		});

		await relayAgent.sendLine(
			JSON.stringify({
				type: "chat_request",
				requestId: "req-relay-tool",
				messages: [{ role: "user", content: "일정 알려줘" }],
			}),
		);

		await vi.waitFor(() => {
			expect(relayCallbackReqs.length).toBeGreaterThan(0);
			expect(relayEmitted.some((e) => e.type === "finish")).toBe(true);
		});

		const relayStreamBody = relayStreamBodies[0];
		const relayCallbackReq = relayCallbackReqs[0];
		expect(relayStreamBody.shellTools).toBeDefined();
		expect(relayCallbackReq.path).toBe("/v1/shell-tools/stc_relay_1/result");
		const relayCbBody = relayCallbackReq.body as Record<string, unknown>;
		expect(relayCbBody.ok).toBe(true);
		expect(String(relayCbBody.output)).toContain("Wave 2D 통합 점검");
	});

	it("local-bridge-client skips conversation persistence and shellTools when ephemeral or __radio_dj_ephemeral__", async () => {
		saveLocalBridgeConfig({
			baseUrl: "http://127.0.0.1:3940",
			adapter: "local-openai",
			model: "alpha-glimmer-v5",
			persistToken: true,
		});
		setLocalBridgeToken("tok-w2d-eph");

		const sentBodies: Array<Record<string, unknown>> = [];
		const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
			if (String(input).endsWith("/v1/chat/stream")) {
				sentBodies.push(JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>);
				return sseResponse([
					{ event: "delta", data: { text: "라디오 멘트입니다." } },
					{ event: "done", data: {} },
				]);
			}
			return new Response("{}", { status: 404 });
		});

		const appendSpy = vi.fn(async () => {});
		const emitted: Array<Record<string, unknown>> = [];
		const agent = createLocalBridgeAgent({
			fetchImpl: fetchMock as typeof fetch,
			appendConversationMessages: appendSpy,
			emit: (_event, payload) => {
				emitted.push(JSON.parse(payload) as Record<string, unknown>);
			},
		});

		await agent.sendLine(
			JSON.stringify({
				type: "chat_request",
				requestId: "req-eph-1",
				sessionId: "__radio_dj_ephemeral__",
				ephemeral: true,
				messages: [{ role: "user", content: "DJ 멘트해줘" }],
			}),
		);

		await vi.waitFor(() => {
			expect(emitted.some((e) => e.type === "finish")).toBe(true);
		});

		expect(appendSpy).not.toHaveBeenCalled();
		expect(sentBodies).toHaveLength(1);
		expect(sentBodies[0].shellTools).toBeUndefined();
	});

	it("web-radio-dj fires periodic chatter on idleMs/intervalMs, resets on isChatBusy, and agent-bridge forwards idleMs/djIntervalMs", async () => {
		let nowMs = 1_000_000;
		let chatBusy = false;
		const emitted: Array<Record<string, unknown>> = [];
		const dj = createWebRadioDj({
			emit: (_ev, payload) => {
				emitted.push(JSON.parse(payload) as Record<string, unknown>);
			},
			getPlayback: () => null,
			generate: async (prompt) =>
				prompt.includes("라디오 DJ를 시작")
					? "오프닝 멘트입니다."
					: `주기 멘트 @${nowMs}`,
			isChatBusy: () => chatBusy,
			now: () => nowMs,
			setTimer: () => 1,
			clearTimer: () => {},
		});

		dj.start({ subscriptionEpoch: 1, idleMs: 12_000, intervalMs: 20_000 });

		// Opening fires at +8s
		nowMs += WEB_DJ_OPENING_GRACE_MS;
		dj.tick();
		await vi.waitFor(() => expect(emitted).toHaveLength(1));
		expect(emitted[0].text).toBe("오프닝 멘트입니다.");

		// While chat is busy, idle timer resets and no chatter fires
		chatBusy = true;
		nowMs += 25_000;
		dj.tick();
		await new Promise((r) => setTimeout(r, 10));
		expect(emitted).toHaveLength(1);

		// Chat becomes idle; 10s later still below intervalMs (20s)
		chatBusy = false;
		nowMs += 10_000;
		dj.tick();
		await new Promise((r) => setTimeout(r, 10));
		expect(emitted).toHaveLength(1);

		// 10s more (20s since idle) -> periodic chatter fires!
		nowMs += 10_000;
		dj.tick();
		await vi.waitFor(() => expect(emitted).toHaveLength(2));
		expect(String(emitted[1].text)).toContain("주기 멘트");

		// 20s later -> second periodic chatter fires
		nowMs += 20_000;
		dj.tick();
		await vi.waitFor(() => expect(emitted).toHaveLength(3));

		dj.stop();

		// Verify agent-bridge forwards idleMs and djIntervalMs from configure_speech_profile
		const startSpy = vi.fn();
		const stopSpy = vi.fn();
		const bridge = createAgentBridge({
			createWorker: () => ({
				postMessage: () => {},
				addEventListener: () => {},
				removeEventListener: () => {},
				terminate: () => {},
			}),
			emit: () => {},
			createRadioDj: () => ({
				start: startSpy,
				stop: stopSpy,
				tick: () => {},
				get running() {
					return true;
				},
			}),
		});
		bridge.sendLine(
			JSON.stringify({
				type: "configure_speech_profile",
				requestId: "sp-1",
				profile: {
					profile: "personal_radio_dj",
					idleMs: 15_000,
					djIntervalMs: 45_000,
				},
			}),
		);
		expect(startSpy).toHaveBeenCalledWith({
			subscriptionEpoch: 1,
			idleMs: 15_000,
			intervalMs: 45_000,
		});
		// Also verify top-level wire shape sent by chat-service.ts configureSpeechProfile
		bridge.sendLine(
			JSON.stringify({
				type: "configure_speech_profile",
				requestId: "sp-2",
				profile: "personal_radio_dj",
				idleMs: 10_000,
				djIntervalMs: 15_000,
			}),
		);
		expect(startSpy).toHaveBeenCalledWith({
			subscriptionEpoch: 2,
			idleMs: 10_000,
			intervalMs: 15_000,
		});
	});

	it("executeLocalBridgeShellToolCall returns structured error envelope on unknown tool", async () => {
		const res = await executeLocalBridgeShellToolCall({
			protocolVersion: "shell-tools/v1",
			requestId: "req-err",
			callId: "stc_unknown",
			callNonce: "nonce_unknown",
			tool: "skill_nonexistent_tool",
			appId: "missing-app",
			args: {},
			deadlineMs: Date.now() + 10_000,
			stream: false,
		});
		expect(res.ok).toBe(false);
		expect(res.isError).toBe(true);
		expect(res.error?.code).toBe("shell_unavailable");
		expect(res.callId).toBe("stc_unknown");
		expect(res.callNonce).toBe("nonce_unknown");
	});
});
