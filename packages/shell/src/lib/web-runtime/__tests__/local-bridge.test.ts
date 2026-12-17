// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	getVivariSessionSnapshot,
	resetVivariSessionMonitorForTests,
} from "../vivari-session-monitor";
import {
	getPendingWorkerBridgeConfigForTests,
	hydrateLocalBridgeRuntime,
	syncAgentWorkerBridgeConfig,
} from "../agent-bridge";
import {
	bootstrapLocalBridgeHashDiscovery,
	clearLocalBridgeToken,
	consumeLocalBridgeHashDiscovery,
	createLocalBridgeAgent,
	getLocalBridgeToken,
	LOCAL_BRIDGE_CONFIG_KEY,
	LOCAL_BRIDGE_TOKEN_KEY,
	loadLocalBridgeConfig,
	pairLocalBridge,
	probeLocalBridge,
	revokeLocalBridge,
	saveLocalBridgeConfig,
	setLocalBridgeToken,
	takePendingLocalBridgeHashDiscovery,
} from "../local-bridge-client";
import {
	createWebChatEngineRouter,
	getLocalBridgeAgent,
	getWebChatEngine,
	setLocalBridgeAgent,
	setWebChatEngine,
} from "../web-engine-select";
import { setLocalBridgeWebFs } from "../web-fs";

function makeBridge() {
	const lines: string[] = [];
	return { lines, sendLine: (line: string) => void lines.push(line) };
}

function chatLine(requestId: string): string {
	return JSON.stringify({
		type: "chat_request",
		requestId,
		messages: [{ role: "user", content: "hello local" }],
	});
}

describe("local-bridge-client & web-engine-select integration [H2, H3, M9, L10]", () => {
	beforeEach(() => {
		localStorage.clear();
		sessionStorage.clear();
		setLocalBridgeAgent(null);
	});

	afterEach(() => {
		localStorage.clear();
		sessionStorage.clear();
		setLocalBridgeAgent(null);
		vi.restoreAllMocks();
	});

	it("recovers safely from corrupted localStorage JSON [L10]", () => {
		localStorage.setItem(LOCAL_BRIDGE_CONFIG_KEY, "{not-valid-json");
		const cfg = loadLocalBridgeConfig();
		expect(cfg.baseUrl).toBe("http://127.0.0.1:3940");
		expect(cfg.adapter).toBe("agy");
		expect(cfg.persistToken).toBe(true);
	});

	it("stores bearer token in sessionStorage on explicit opt-out and clears both storages on revoke/logout [H3]", async () => {
		const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
			const url = String(input);
			if (url.endsWith("/health")) {
				return new Response(JSON.stringify({ ok: true, version: "0.1.0" }), {
					status: 200,
					headers: { "Content-Type": "application/json" },
				});
			}
			if (url.endsWith("/v1/pair/exchange")) {
				return new Response(
					JSON.stringify({ token: "secret-session-tok", tokenId: "t1", expiresAt: Date.now() + 60_000 }),
					{ status: 200, headers: { "Content-Type": "application/json" } },
				);
			}
			if (url.endsWith("/v1/pair/revoke")) {
				expect((init?.headers as Record<string, string>)?.Authorization).toBe(
					"Bearer secret-session-tok",
				);
				return new Response(JSON.stringify({ ok: true }), { status: 200 });
			}
			return new Response("not found", { status: 404 });
		});

		const health = await probeLocalBridge("http://127.0.0.1:3940", fetchMock as typeof fetch);
		expect(health.ok).toBe(true);

		const paired = await pairLocalBridge("http://127.0.0.1:3940", "123456", {
			persistToken: false,
			fetchImpl: fetchMock as typeof fetch,
		});
		expect(paired.ok).toBe(true);
		expect(sessionStorage.getItem(LOCAL_BRIDGE_TOKEN_KEY)).toBe("secret-session-tok");
		expect(localStorage.getItem(LOCAL_BRIDGE_TOKEN_KEY)).toBeNull();
		expect(getLocalBridgeToken()).toBe("secret-session-tok");

		// Even if localStorage also had a stale token, revoke clears both
		localStorage.setItem(LOCAL_BRIDGE_TOKEN_KEY, "stale-tok");
		await revokeLocalBridge("http://127.0.0.1:3940", undefined, fetchMock as typeof fetch);
		expect(sessionStorage.getItem(LOCAL_BRIDGE_TOKEN_KEY)).toBeNull();
		expect(localStorage.getItem(LOCAL_BRIDGE_TOKEN_KEY)).toBeNull();
		clearLocalBridgeToken();
	});

	it("streams SSE deltas via fetch + Authorization Bearer and supports cancel_stream abort [H2]", async () => {
		saveLocalBridgeConfig({
			baseUrl: "http://127.0.0.1:3940",
			adapter: "agy",
			persistToken: false,
		});
		sessionStorage.setItem(LOCAL_BRIDGE_TOKEN_KEY, "tok-abc");

		const abortCalls: string[] = [];
		const encoder = new TextEncoder();
		const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
			const url = String(input);
			if (url.endsWith("/v1/chat/stream")) {
				const headers = init?.headers as Record<string, string>;
				expect(headers.Authorization).toBe("Bearer tok-abc");
				expect(url).not.toContain("token=");
				const stream = new ReadableStream<Uint8Array>({
					start(controller) {
						controller.enqueue(
							encoder.encode(
								`event: delta\ndata: ${JSON.stringify({ text: "Hi " })}\n\n` +
									`event: delta\ndata: ${JSON.stringify({ text: "Local" })}\n\n` +
									`event: done\ndata: {}\n\n`,
							),
						);
						controller.close();
					},
				});
				return new Response(stream, {
					status: 200,
					headers: { "Content-Type": "text/event-stream" },
				});
			}
			if (url.endsWith("/v1/chat/abort")) {
				abortCalls.push(String(init?.body ?? ""));
				return new Response(JSON.stringify({ ok: true, aborted: true }), { status: 200 });
			}
			return new Response("not found", { status: 404 });
		});

		const emitted: Array<{ event: string; payload: Record<string, unknown> }> = [];
		const agent = createLocalBridgeAgent({
			emit: (event, payload) => {
				emitted.push({ event, payload: JSON.parse(payload) as Record<string, unknown> });
			},
			fetchImpl: fetchMock as typeof fetch,
		});

		agent.sendLine(chatLine("req-lb-1"));
		await vi.waitFor(() => {
			expect(emitted.some((e) => e.payload.type === "finish")).toBe(true);
		});

		expect(emitted.map((e) => e.payload)).toEqual([
			{ type: "text", requestId: "req-lb-1", text: "Hi " },
			{ type: "text", requestId: "req-lb-1", text: "Local" },
			{ type: "finish", requestId: "req-lb-1" },
		]);

		agent.sendLine(JSON.stringify({ type: "cancel_stream", requestId: "req-lb-2" }));
		await vi.waitFor(() => {
			expect(abortCalls.length).toBe(1);
		});
		expect(JSON.parse(abortCalls[0])).toEqual({ requestId: "req-lb-2" });
	});

	it("routes local-bridge engine explicitly and NEVER silently falls back to direct [M9]", () => {
		setWebChatEngine("local-bridge");
		expect(getWebChatEngine()).toBe("local-bridge");

		const direct = makeBridge();
		const localBridge = makeBridge();
		const emitted: string[] = [];

		// 1) When unavailable -> emits local_bridge_unavailable, direct NOT called
		const routerUnavailable = createWebChatEngineRouter({
			direct,
			getVivari: () => null,
			getLocalBridge: () => null,
			getEngine: () => "local-bridge",
			emit: (_event, payload) => void emitted.push(payload),
		});
		routerUnavailable.sendLine(chatLine("lb-unavail"));
		expect(direct.lines).toEqual([]);
		expect(JSON.parse(emitted[0] ?? "{}")).toMatchObject({
			type: "error",
			requestId: "lb-unavail",
			code: "local_bridge_unavailable",
		});

		// 2) When available -> routes chat to localBridge, control lines to direct
		setLocalBridgeAgent(localBridge);
		expect(getLocalBridgeAgent()).toBe(localBridge);
		const routerReady = createWebChatEngineRouter({
			direct,
			getVivari: () => null,
			getLocalBridge: getLocalBridgeAgent,
			getEngine: () => "local-bridge",
			emit: () => {},
		});
		routerReady.sendLine(chatLine("lb-ok"));
		expect(localBridge.lines).toEqual([chatLine("lb-ok")]);
		expect(direct.lines).toEqual([]);

		const speechLine = JSON.stringify({
			type: "configure_speech_profile",
			requestId: "sp-1",
		});
		routerReady.sendLine(speechLine);
		expect(direct.lines).toEqual([speechLine]);
		expect(localBridge.lines).toEqual([chatLine("lb-ok")]);
	});

	it("records live status, stderr, TTFT, and completion events in vivari-session-monitor", async () => {
		resetVivariSessionMonitorForTests();
		const sseChunks = [
			'event: status\ndata: {"stage":"accepted","summary":"요청 접수 (claude · sonnet)"}\n\n',
			'event: stderr\ndata: {"text":"warming up cli"}\n\n',
			'event: delta\ndata: {"text":"안녕"}\n\n',
			'event: done\ndata: {}\n\n',
		];
		const fetchMock = vi.fn().mockResolvedValue(
			new Response(
				new ReadableStream({
					start(controller) {
						const enc = new TextEncoder();
						for (const c of sseChunks) controller.enqueue(enc.encode(c));
						controller.close();
					},
				}),
				{ status: 200, headers: { "Content-Type": "text/event-stream" } },
			),
		);

		const agent = createLocalBridgeAgent({
			emit: () => {},
			fetchImpl: fetchMock as unknown as typeof fetch,
			getToken: () => "tok-live",
			getConfig: () => ({
				baseUrl: "http://127.0.0.1:3940",
				adapter: "claude",
				model: "sonnet",
				persistToken: false,
			}),
		});

		agent.sendLine(chatLine("vis-1"));
		await vi.waitFor(() => {
			expect(getVivariSessionSnapshot().status).toBe("idle");
			expect(
				getVivariSessionSnapshot().events.some(
					(e) => e.kind === "turn_complete",
				),
			).toBe(true);
		});

		const kinds = getVivariSessionSnapshot().events.map((e) => e.kind);
		expect(kinds).toContain("turn_start");
		expect(kinds).toContain("gateway_request");
		expect(kinds).toContain("command");
		expect(kinds).toContain("stderr");
		expect(kinds).toContain("reasoning");
		expect(kinds).toContain("turn_complete");
	});

	it("re-hydrates local bridge agent & web-fs across page navigation when token remains in storage", () => {
		setLocalBridgeAgent(null);
		setLocalBridgeWebFs(null);
		saveLocalBridgeConfig({
			baseUrl: "http://127.0.0.1:3940",
			adapter: "claude",
			model: "claude-opus-5-5",
			persistToken: false,
		});
		setLocalBridgeToken("tok-survives-nav", false);

		expect(getLocalBridgeAgent()).toBeNull();
		const hydrated = hydrateLocalBridgeRuntime(() => {});
		expect(hydrated).toBe(true);
		expect(getLocalBridgeAgent()).not.toBeNull();

		setLocalBridgeAgent(null);
		setLocalBridgeWebFs(null);
	});

	it("[R17-M1] threads llmGpuIndex through hydrateLocalBridgeRuntime and syncAgentWorkerBridgeConfig", () => {
		setLocalBridgeAgent(null);
		setLocalBridgeWebFs(null);
		saveLocalBridgeConfig({
			baseUrl: "http://127.0.0.1:3940",
			adapter: "local-openai",
			persistToken: false,
			llmGpuIndex: 2,
			transportMode: "relay",
			relayUrl: "wss://relay.naia.land",
			bridgeId: "br_gpu",
		});
		setLocalBridgeToken("tok-gpu-1", false);

		expect(hydrateLocalBridgeRuntime(() => {})).toBe(true);
		expect(getPendingWorkerBridgeConfigForTests()).toMatchObject({
			baseUrl: "http://127.0.0.1:3940",
			token: "tok-gpu-1",
			transportMode: "relay",
			relayUrl: "wss://relay.naia.land",
			bridgeId: "br_gpu",
			llmGpuIndex: 2,
		});

		syncAgentWorkerBridgeConfig({
			baseUrl: "http://127.0.0.1:3940",
			token: "tok-gpu-2",
			llmGpuIndex: 0,
		});
		expect(getPendingWorkerBridgeConfigForTests()).toMatchObject({
			baseUrl: "http://127.0.0.1:3940",
			token: "tok-gpu-2",
			llmGpuIndex: 0,
		});

		syncAgentWorkerBridgeConfig(null);
		setLocalBridgeAgent(null);
		setLocalBridgeWebFs(null);
	});

	it("[R17-M3] consumeLocalBridgeHashDiscovery parses #relay/#bridge/#code and scrubs hash via history.replaceState", () => {
		const replaceState = vi.fn();
		const fakeWin = {
			location: {
				pathname: "/app",
				search: "?tab=settings",
				hash: "#relay=wss%3A%2F%2Frelay.naia.land&bridge=br_abc123&code=987654",
			},
			history: { replaceState },
		} as unknown as Window;

		const discovered = consumeLocalBridgeHashDiscovery(fakeWin);
		expect(discovered).toEqual({
			relayUrl: "wss://relay.naia.land",
			bridgeId: "br_abc123",
			pairingCode: "987654",
		});
		expect(replaceState).toHaveBeenCalledTimes(1);
		expect(replaceState).toHaveBeenCalledWith(null, "", "/app?tab=settings");

		// Supports #naia-bridge?relay=... format
		const replaceState2 = vi.fn();
		const fakeWin2 = {
			location: {
				pathname: "/ko/studio",
				search: "",
				hash: "#naia-bridge?relay=ws://127.0.0.1:8787&bridge=br_local&code=112233",
			},
			history: { replaceState: replaceState2 },
		} as unknown as Window;

		expect(consumeLocalBridgeHashDiscovery(fakeWin2)).toEqual({
			relayUrl: "ws://127.0.0.1:8787",
			bridgeId: "br_local",
			pairingCode: "112233",
		});
		expect(replaceState2).toHaveBeenCalledWith(null, "", "/ko/studio");

		// Ignores unrelated hashes and invalid relay schemes without calling replaceState
		const replaceState3 = vi.fn();
		const fakeWin3 = {
			location: {
				pathname: "/app",
				search: "",
				hash: "#section-general",
			},
			history: { replaceState: replaceState3 },
		} as unknown as Window;
		expect(consumeLocalBridgeHashDiscovery(fakeWin3)).toBeNull();
		expect(replaceState3).not.toHaveBeenCalled();

		const replaceState4 = vi.fn();
		const fakeWin4 = {
			location: {
				pathname: "/app",
				search: "",
				hash: "#relay=javascript:alert(1)",
			},
			history: { replaceState: replaceState4 },
		} as unknown as Window;
		expect(consumeLocalBridgeHashDiscovery(fakeWin4)).toBeNull();
		expect(replaceState4).not.toHaveBeenCalled();
	});

	it("[R19-M1 / R18-M2] bootstrapLocalBridgeHashDiscovery scrubs #code= at boot and lets Settings consume it later from memory", () => {
		// Ensure clean state
		takePendingLocalBridgeHashDiscovery();

		const replaceState = vi.fn();
		const bootWin = {
			location: {
				pathname: "/app",
				search: "",
				hash: "#relay=wss%3A%2F%2Frelay.naia.land&bridge=br_boot01&code=654321",
			},
			history: { replaceState },
		} as unknown as Window;

		const bootDiscovered = bootstrapLocalBridgeHashDiscovery(bootWin);
		expect(bootDiscovered).toEqual({
			relayUrl: "wss://relay.naia.land",
			bridgeId: "br_boot01",
			pairingCode: "654321",
		});
		// Scrubbed immediately at boot via history.replaceState
		expect(replaceState).toHaveBeenCalledTimes(1);
		expect(replaceState).toHaveBeenCalledWith(null, "", "/app");
		// Never persisted to localStorage or sessionStorage
		expect(localStorage.length).toBe(0);
		expect(sessionStorage.length).toBe(0);

		// Later, when Settings mounts, window.location.hash is already empty
		const laterWin = {
			location: {
				pathname: "/app",
				search: "",
				hash: "",
			},
			history: { replaceState: vi.fn() },
		} as unknown as Window;

		expect(consumeLocalBridgeHashDiscovery(laterWin)).toEqual({
			relayUrl: "wss://relay.naia.land",
			bridgeId: "br_boot01",
			pairingCode: "654321",
		});
		// Drained once; subsequent call returns null
		expect(consumeLocalBridgeHashDiscovery(laterWin)).toBeNull();

		// Verify main.tsx invokes bootstrapLocalBridgeHashDiscovery() before network/worker boot
		const mainSrc = readFileSync(
			resolve(__dirname, "../../../main.tsx"),
			"utf8",
		);
		const bootCallIdx = mainSrc.indexOf("bootstrapLocalBridgeHashDiscovery()");
		// main.tsx invokes it as webAutoInstall.bootWebRuntimeAndModel({ ... }).
		const webRuntimeIdx = mainSrc.indexOf("bootWebRuntimeAndModel(");
		const masWorkerIdx = mainSrc.indexOf("ensureMasAgentWorkerStarted()");
		expect(bootCallIdx).toBeGreaterThan(-1);
		expect(webRuntimeIdx).toBeGreaterThan(bootCallIdx);
		expect(masWorkerIdx).toBeGreaterThan(bootCallIdx);
	});
});
