// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getAgentBridge, setAgentBridgeForTests } from "../agent-bridge";
import {
	createWebChatEngineRouter,
	getWebChatEngine,
	setVivariCodexBridge,
	setWebChatEngine,
} from "../web-engine-select";

function chatLine(requestId: string): string {
	return JSON.stringify({
		type: "chat_request",
		requestId,
		messages: [{ role: "user", content: "hi" }],
	});
}

function makeBridge() {
	const lines: string[] = [];
	return { lines, sendLine: (line: string) => void lines.push(line) };
}

describe("web chat engine selection", () => {
	beforeEach(() => {
		localStorage.clear();
		setAgentBridgeForTests(null);
		setVivariCodexBridge(null);
	});
	afterEach(() => {
		localStorage.clear();
		setVivariCodexBridge(null);
	});

	it("defaults to the direct engine and persists a selection", () => {
		expect(getWebChatEngine()).toBe("direct");
		setWebChatEngine("vivari-codex");
		expect(getWebChatEngine()).toBe("vivari-codex");
		setWebChatEngine("direct");
		expect(getWebChatEngine()).toBe("direct");
	});

	it("ignores unknown engine ids", () => {
		localStorage.setItem("naia-web-chat-engine", "bogus");
		expect(getWebChatEngine()).toBe("direct");
	});

	it("routes chat to the selected vivari engine and not to direct chat", () => {
		const direct = makeBridge();
		const vivari = makeBridge();
		const emitted: string[] = [];
		const router = createWebChatEngineRouter({
			direct,
			getVivari: () => vivari,
			getEngine: () => "vivari-codex",
			emit: (_event, payload) => void emitted.push(payload),
		});
		router.sendLine(chatLine("r1"));
		expect(vivari.lines).toEqual([chatLine("r1")]);
		expect(direct.lines).toEqual([]);
		expect(emitted).toEqual([]);
	});

	it("routes selected local-bridge chat to the active local agent without a Vivari error", async () => {
		const { activateLocalBridgeEngine } = await import("../local-bridge-lifecycle");
		const { getLocalBridgeAgent } = await import("../web-engine-select");
		const calls: string[] = [];
		const fetchImpl = vi.fn(async (input: RequestInfo | URL) => {
			calls.push(String(input));
			if (String(input).endsWith("/v1/chat/stream")) {
				return new Response("data: [DONE]\n\n", { status: 200 });
			}
			return new Response(JSON.stringify({ ok: true }), { status: 200 });
		});
		localStorage.setItem("naia-local-bridge-token", "paired-token");
		activateLocalBridgeEngine({ fetchImpl: fetchImpl as unknown as typeof fetch });
		const local = getLocalBridgeAgent();
		expect(local).not.toBeNull();
		const direct = makeBridge();
		const emitted: string[] = [];
		const router = createWebChatEngineRouter({
			direct,
			getVivari: () => null,
			getLocalBridge: getLocalBridgeAgent,
			getEngine: getWebChatEngine,
			emit: (_event, payload) => emitted.push(payload),
		});
		router.sendLine(chatLine("paired-turn"));
		await vi.waitFor(() =>
			expect(
				calls.some((url) => url.endsWith("/v1/chat/stream")),
			).toBe(true),
		);
		expect(direct.lines).toEqual([]);
		expect(emitted.join("\n")).not.toContain("Vivari Codex engine is not available");
	});

	it("never falls back to direct chat when the vivari engine is unavailable", () => {
		const direct = makeBridge();
		const emitted: string[] = [];
		const router = createWebChatEngineRouter({
			direct,
			getVivari: () => null,
			getEngine: () => "vivari-codex",
			emit: (_event, payload) => void emitted.push(payload),
		});
		router.sendLine(chatLine("r2"));
		expect(direct.lines).toEqual([]);
		const chunk = JSON.parse(emitted[0] ?? "{}");
		expect(chunk).toMatchObject({
			type: "error",
			requestId: "r2",
			code: "vivari_codex_unavailable",
		});
	});

	it("keeps direct engine behaviour when direct is selected", () => {
		const direct = makeBridge();
		const vivari = makeBridge();
		const router = createWebChatEngineRouter({
			direct,
			getVivari: () => vivari,
			getEngine: () => "direct",
			emit: () => {},
		});
		router.sendLine(chatLine("r3"));
		expect(direct.lines).toEqual([chatLine("r3")]);
		expect(vivari.lines).toEqual([]);
	});

	it("sends cancel to the engine that took the request even after a switch", () => {
		const direct = makeBridge();
		const vivari = makeBridge();
		let engine: "direct" | "vivari-codex" = "vivari-codex";
		const router = createWebChatEngineRouter({
			direct,
			getVivari: () => vivari,
			getEngine: () => engine,
			emit: () => {},
		});
		router.sendLine(chatLine("r4"));
		engine = "direct";
		const cancel = JSON.stringify({ type: "cancel_stream", requestId: "r4" });
		router.sendLine(cancel);
		expect(vivari.lines).toEqual([chatLine("r4"), cancel]);
		expect(direct.lines).toEqual([]);
	});

	it("returns approval decisions to the engine that owns the chat request", () => {
		const direct = makeBridge();
		const vivari = makeBridge();
		let engine: "direct" | "vivari-codex" = "vivari-codex";
		const router = createWebChatEngineRouter({
			direct,
			getVivari: () => vivari,
			getEngine: () => engine,
			emit: () => {},
		});
		const approval = (requestId: string) =>
			JSON.stringify({
				type: "approval_response",
				requestId,
				toolCallId: "call-1",
				decision: "approve",
			});

		router.sendLine(chatLine("vivari-turn"));
		engine = "direct";
		router.sendLine(approval("vivari-turn"));
		router.sendLine(chatLine("direct-turn"));
		engine = "vivari-codex";
		router.sendLine(approval("direct-turn"));

		expect(vivari.lines).toEqual([
			chatLine("vivari-turn"),
			approval("vivari-turn"),
		]);
		expect(direct.lines).toEqual([
			chatLine("direct-turn"),
			approval("direct-turn"),
		]);
	});

	it("keeps non-chat control lines on the direct bridge", () => {
		const direct = makeBridge();
		const vivari = makeBridge();
		const router = createWebChatEngineRouter({
			direct,
			getVivari: () => vivari,
			getEngine: () => "vivari-codex",
			emit: () => {},
		});
		const line = JSON.stringify({
			type: "configure_speech_profile",
			requestId: "s1",
		});
		router.sendLine(line);
		expect(direct.lines).toEqual([line]);
		expect(vivari.lines).toEqual([]);
	});

	it("is the bridge the normal product entry path (getAgentBridge) uses", () => {
		const vivari = makeBridge();
		setVivariCodexBridge(vivari);
		setWebChatEngine("vivari-codex");
		getAgentBridge().sendLine(chatLine("r5"));
		expect(vivari.lines).toEqual([chatLine("r5")]);
	});

	it("resolveAutoWebChatEngine unifies authenticated cloud isolated web chat on vivari-codex and falls back to direct otherwise", async () => {
		const mod = await import("../web-engine-select");
		expect(typeof mod.resolveAutoWebChatEngine).toBe("function");
		expect(
			mod.resolveAutoWebChatEngine({
				isAuthenticated: () => true,
				getProvider: () => "nextain",
				isIsolated: () => true,
			}),
		).toBe("vivari-codex");
		expect(
			mod.resolveAutoWebChatEngine({
				isAuthenticated: () => true,
				getProvider: () => undefined,
				isIsolated: () => true,
			}),
		).toBe("vivari-codex");
		expect(
			mod.resolveAutoWebChatEngine({
				isAuthenticated: () => false,
				getProvider: () => "nextain",
				isIsolated: () => true,
			}),
		).toBe("direct");
		expect(
			mod.resolveAutoWebChatEngine({
				isAuthenticated: () => true,
				getProvider: () => "webllm",
				isIsolated: () => true,
			}),
		).toBe("direct");
		expect(
			mod.resolveAutoWebChatEngine({
				isAuthenticated: () => true,
				getProvider: () => "nextain",
				isIsolated: () => false,
			}),
		).toBe("direct");
	});

	it("returns direct on mobile runtimes even when authenticated, cloud, and crossOriginIsolated", async () => {
		const mod = await import("../web-engine-select");
		expect(
			mod.resolveAutoWebChatEngine({
				isAuthenticated: () => true,
				getProvider: () => "nextain",
				isIsolated: () => true,
				isMobile: () => true,
			}),
		).toBe("direct");
		expect(
			mod.resolveAutoWebChatEngine({
				isAuthenticated: () => true,
				getProvider: () => "nextain",
				isIsolated: () => true,
				isMobile: () => false,
			}),
		).toBe("vivari-codex");
	});

	it("detects mobile runtimes via data-naia-mobile, userAgent, or coarse small screen", async () => {
		const mod = await import("../web-engine-select");
		expect(typeof mod.isMobileBrowserRuntime).toBe("function");
		document.documentElement.removeAttribute("data-naia-mobile");
		expect(mod.isMobileBrowserRuntime()).toBe(false);

		document.documentElement.setAttribute("data-naia-mobile", "true");
		expect(mod.isMobileBrowserRuntime()).toBe(true);
		document.documentElement.removeAttribute("data-naia-mobile");

		const uaDesc = Object.getOwnPropertyDescriptor(
			window.navigator,
			"userAgent",
		);
		try {
			Object.defineProperty(window.navigator, "userAgent", {
				value:
					"Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 Chrome/128.0.0.0 Mobile Safari/537.36",
				configurable: true,
			});
			expect(mod.isMobileBrowserRuntime()).toBe(true);
		} finally {
			if (uaDesc) {
				Object.defineProperty(window.navigator, "userAgent", uaDesc);
			} else {
				delete (window.navigator as { userAgent?: string }).userAgent;
			}
		}
	});
});
