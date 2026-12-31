// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	resetLocalBridgeAutoPairForTests,
	runPendingLocalBridgeAutoPair,
} from "../local-bridge-autopair";
import {
	bootstrapLocalBridgeHashDiscovery,
	isTrustedAutoPairRelayUrl,
	resetPendingLocalBridgeHashDiscoveryForTests,
} from "../local-bridge-hash";
import {
	clearLocalBridgeToken,
	createLocalBridgeAgent,
	loadLocalBridgeConfig,
	saveLocalBridgeConfig,
	setLocalBridgeToken,
} from "../local-bridge-client";
import { createLocalBridgeWebFs } from "../local-bridge-fs";
import {
	pullAndApplyMasterBrainRouting,
	pushMasterBrainRouting,
} from "../master-bridge-sync";

function jsonResp(body: unknown, status = 200): Response {
	return new Response(JSON.stringify(body), {
		status,
		headers: { "Content-Type": "application/json" },
	});
}

describe("Wave 1A Shell: trusted relay autopair, Master brain routing sync, and Explorer user-action header (#2,#4,#5,#7)", () => {
	beforeEach(() => {
		localStorage.clear();
		sessionStorage.clear();
		clearLocalBridgeToken();
		resetLocalBridgeAutoPairForTests();
		resetPendingLocalBridgeHashDiscoveryForTests();
	});

	afterEach(() => {
		vi.restoreAllMocks();
	});

	it("#2: allows trusted official Naia relay URLs and rejects untrusted third-party relay hosts", () => {
		expect(isTrustedAutoPairRelayUrl("wss://api.naia.land/relay")).toBe(true);
		expect(isTrustedAutoPairRelayUrl("wss://api-dev.naia.land/relay")).toBe(
			true,
		);
		expect(isTrustedAutoPairRelayUrl("ws://127.0.0.1:4100/relay")).toBe(true);
		expect(isTrustedAutoPairRelayUrl("ws://localhost:4100/relay")).toBe(true);

		expect(isTrustedAutoPairRelayUrl("wss://evil.example/relay")).toBe(false);
		expect(isTrustedAutoPairRelayUrl("wss://api.naia.land.evil.com/relay")).toBe(
			false,
		);
		expect(isTrustedAutoPairRelayUrl("ws://api.naia.land/relay")).toBe(false);
		expect(
			isTrustedAutoPairRelayUrl("wss://user:pass@api.naia.land/relay"),
		).toBe(false);
	});

	it("#2: auto-pairs loopback deep-link AND auto-binds authenticated account", async () => {
		const fakeWin = {
			location: {
				hash: "#naia-bridge?url=http%3A%2F%2F127.0.0.1%3A3940&code=654321",
				pathname: "/app",
				search: "",
			},
			history: { replaceState: vi.fn() },
		} as unknown as Window;
		bootstrapLocalBridgeHashDiscovery(fakeWin);

		const calledPaths: string[] = [];
		const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
			const url = String(input);
			calledPaths.push(new URL(url).pathname);
			if (url.endsWith("/v1/pair/exchange")) {
				return jsonResp({ token: "paired-tok-1", tokenId: "t1" });
			}
			if (url.endsWith("/v1/account/bind")) {
				return jsonResp({ ok: true, bound: true, bridgeId: "br_pc_1" });
			}
			if (url.endsWith("/v1/adapters")) {
				return jsonResp({
					adapters: [{ id: "agy", available: true }],
				});
			}
			return jsonResp({});
		});

		const paired = await runPendingLocalBridgeAutoPair({
			fetchImpl: fetchMock as unknown as typeof fetch,
			accountTokenOverride: "naia-account-jwt-test",
		});
		expect(paired).toBe(true);
		expect(calledPaths).toContain("/v1/pair/exchange");
		expect(calledPaths).toContain("/v1/account/bind");
	});

	it("#4: pushMasterBrainRouting and pullAndApplyMasterBrainRouting sync agy -> codex -> local-openai qwen4 across devices", async () => {
		setLocalBridgeToken("tok-sync", true);
		let serverRev = 0;
		let serverSettings: Record<string, unknown> = {};

		const fetchMock = vi.fn(
			async (input: RequestInfo | URL, init?: RequestInit) => {
				const url = String(input);
				if (url.includes("/v1/master-state/snapshot")) {
					return jsonResp({
						protocolVersion: 1,
						schemaVersion: 1,
						bridgeId: "br_master",
						masterEpoch: 1,
						stateRev: serverRev,
						unchanged: false,
						data: { settings: serverSettings },
						updatedAt: new Date().toISOString(),
					});
				}
				if (url.includes("/v1/master-state/patch")) {
					const body = JSON.parse(String(init?.body ?? "{}")) as {
						payload: Record<string, unknown>;
					};
					serverRev += 1;
					serverSettings = body.payload;
					return jsonResp({
						ok: true,
						stateRev: serverRev,
						domainRev: serverRev,
						masterEpoch: 1,
						domain: "settings",
						updatedAt: new Date().toISOString(),
					});
				}
				return jsonResp({}, 404);
			},
		);

		// Device A switches to codex + gpt-6.2-sol + xhigh
		const pushed1 = await pushMasterBrainRouting(
			{
				baseUrl: "http://127.0.0.1:3940",
				adapter: "codex",
				model: "gpt-6.2-sol",
				reasoningEffort: "xhigh",
				persistToken: true,
			},
			{ fetchImpl: fetchMock as unknown as typeof fetch },
		);
		expect(pushed1).toBe(true);

		// Device B (stale localStorage = agy) pulls and converges to codex
		saveLocalBridgeConfig({
			baseUrl: "http://127.0.0.1:3940",
			adapter: "agy",
			persistToken: true,
		});
		const synced1 = await pullAndApplyMasterBrainRouting({
			fetchImpl: fetchMock as unknown as typeof fetch,
		});
		expect(synced1?.adapter).toBe("codex");
		expect(synced1?.model).toBe("gpt-6.2-sol");
		expect(synced1?.reasoningEffort).toBe("xhigh");
		expect(loadLocalBridgeConfig().adapter).toBe("codex");

		// Device A switches to local-openai qwen4
		const pushed2 = await pushMasterBrainRouting(
			{
				baseUrl: "http://127.0.0.1:3940",
				adapter: "local-openai",
				model: "qwen4",
				reasoningEffort: "medium",
				endpoint: "http://127.0.0.1:11434",
				persistToken: true,
			},
			{ fetchImpl: fetchMock as unknown as typeof fetch },
		);
		expect(pushed2).toBe(true);

		// Device B dispatches a chat turn via createLocalBridgeAgent -> pulls Master routing before /v1/chat/stream!
		const capturedChatBodies: Array<Record<string, unknown>> = [];
		const agentFetch = vi.fn(
			async (input: RequestInfo | URL, init?: RequestInit) => {
				const url = String(input);
				if (url.includes("/v1/master-state/snapshot")) {
					return fetchMock(input, init);
				}
				if (url.endsWith("/v1/chat/stream")) {
					capturedChatBodies.push(
						JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>,
					);
					return new Response(
						'event: delta\ndata: {"text":"qwen4"}\n\nevent: done\ndata: {}\n\n',
						{
							status: 200,
							headers: { "Content-Type": "text/event-stream" },
						},
					);
				}
				return jsonResp({}, 404);
			},
		);

		const emitted: string[] = [];
		const agent = createLocalBridgeAgent({
			emit: (_ev, line) => emitted.push(line),
			fetchImpl: agentFetch as unknown as typeof fetch,
			getToken: () => "tok-sync",
		});
		agent.sendLine(
			JSON.stringify({
				type: "chat_request",
				requestId: "r-sync-1",
				messages: [{ role: "user", content: "무슨 모델이야?" }],
			}),
		);

		await vi.waitFor(() => {
			expect(capturedChatBodies.length).toBeGreaterThan(0);
		});
		const capturedChatBody = capturedChatBodies[0];
		expect(capturedChatBody?.adapter).toBe("local-openai");
		expect(capturedChatBody?.model).toBe("qwen4");
		expect(capturedChatBody?.reasoning_effort).toBe("medium");
	});

	it("#7: createLocalBridgeWebFs sends X-Naia-User-Action: 1 ONLY when userInitiated: true", async () => {
		const seenHeaders: Array<{ url: string; userAction: string | null }> = [];
		const fetchMock = vi.fn(
			async (input: RequestInfo | URL, init?: RequestInit) => {
				const h = new Headers(init?.headers);
				seenHeaders.push({
					url: String(input),
					userAction: h.get("X-Naia-User-Action"),
				});
				return jsonResp({ ok: true });
			},
		);

		const webFs = createLocalBridgeWebFs({
			baseUrl: () => "http://127.0.0.1:3940",
			getToken: () => "tok-fs",
			fetchImpl: fetchMock as unknown as typeof fetch,
		});

		await webFs.writeBytes("work/from-explorer.md", "hi", {
			userInitiated: true,
		});
		await webFs.writeBytes("work/from-background.md", "hi");
		await webFs.removeFile?.("work/from-explorer.md", { userInitiated: true });

		expect(seenHeaders[0]?.userAction).toBe("1");
		expect(seenHeaders[1]?.userAction).toBeNull();
		expect(seenHeaders[2]?.userAction).toBe("1");
	});
});
