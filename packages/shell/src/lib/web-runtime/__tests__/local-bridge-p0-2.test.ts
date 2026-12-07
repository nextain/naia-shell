// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	getAgentBridge,
	setAgentBridgeForTests,
	syncAgentWorkerBridgeConfig,
} from "../agent-bridge";
import * as localBridgeClient from "../local-bridge-client";
import { runLocalBridgeExec } from "../local-bridge-capabilities";
import { autoStartAndPairDesktopBridge } from "../local-bridge-desktop-ipc";
import {
	forgetInstalledChatEngineForTests,
	selectWebChatEngine,
	syncWebChatEngineWithAuth,
	syncWebChatEngineWithStoredChoice,
} from "../web-chat-engine-choice";
import {
	getWebChatEngine,
	setLocalBridgeAgent,
	setWebChatEngine,
} from "../web-engine-select";
import { setLocalBridgeWebFs } from "../web-fs";

function jsonResponse(body: unknown, status = 200): Response {
	return new Response(JSON.stringify(body), {
		status,
		headers: { "Content-Type": "application/json" },
	});
}

describe("B-P0-2 shell client contract regressions", () => {
	beforeEach(() => {
		localStorage.clear();
		sessionStorage.clear();
		localBridgeClient.clearLocalBridgeToken();
		setLocalBridgeAgent(null);
		setLocalBridgeWebFs(null);
		setAgentBridgeForTests(null);
		setWebChatEngine("direct");
		forgetInstalledChatEngineForTests();
	});

	afterEach(() => {
		localStorage.clear();
		sessionStorage.clear();
		localBridgeClient.clearLocalBridgeToken();
		setLocalBridgeAgent(null);
		setLocalBridgeWebFs(null);
		setAgentBridgeForTests(null);
		setWebChatEngine("direct");
		forgetInstalledChatEngineForTests();
		vi.restoreAllMocks();
	});

	describe("1. Dynamic /v1/adapters support", () => {
		it("preserves custom dynamic adapter IDs in load/saveLocalBridgeConfig and rejects invalid syntax", () => {
			localBridgeClient.saveLocalBridgeConfig({
				baseUrl: "http://127.0.0.1:3940",
				adapter: "opencode",
				persistToken: false,
			});
			expect(localBridgeClient.loadLocalBridgeConfig().adapter).toBe("opencode");

			// Invalid syntax falls back to default "agy"
			localStorage.setItem(
				localBridgeClient.LOCAL_BRIDGE_CONFIG_KEY,
				JSON.stringify({
					baseUrl: "http://127.0.0.1:3940",
					adapter: "../evil!",
					persistToken: false,
				}),
			);
			expect(localBridgeClient.loadLocalBridgeConfig().adapter).toBe("agy");
		});

		it("fetches dynamic adapter list from GET /v1/adapters", async () => {
			const fetchLocalBridgeAdapters = (
				localBridgeClient as Record<string, unknown>
			).fetchLocalBridgeAdapters as (
				baseUrl: string,
				opts?: { token?: string | null; fetchImpl?: typeof fetch },
			) => Promise<{
				ok: boolean;
				adapters: Array<{
					id: string;
					available: boolean;
					displayName?: string;
				}>;
			}>;
			expect(typeof fetchLocalBridgeAdapters).toBe("function");

			const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
				expect(String(input)).toBe("http://127.0.0.1:3940/v1/adapters");
				expect((init?.headers as Record<string, string>)?.Authorization).toBe(
					"Bearer tok-dyn",
				);
				return jsonResponse({
					adapters: [
						{ id: "agy", available: true, displayName: "Antigravity" },
						{ id: "opencode", available: true, displayName: "OpenCode" },
						{ id: "aider", available: false, displayName: "Aider" },
					],
				});
			}) as unknown as typeof fetch;

			const res = await fetchLocalBridgeAdapters("http://127.0.0.1:3940", {
				token: "tok-dyn",
				fetchImpl: fetchMock,
			});
			expect(res.ok).toBe(true);
			expect(res.adapters.map((a) => a.id)).toEqual(["agy", "opencode", "aider"]);
			expect(res.adapters[1]?.displayName).toBe("OpenCode");
		});

		it("forwards dynamic custom adapter ID in createLocalBridgeAgent /v1/chat/stream request", async () => {
			let sentBody: Record<string, unknown> | null = null;
			const fetchMock = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
				sentBody = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
				const encoder = new TextEncoder();
				const stream = new ReadableStream<Uint8Array>({
					start(controller) {
						controller.enqueue(encoder.encode("event: done\ndata: {}\n\n"));
						controller.close();
					},
				});
				return new Response(stream, {
					status: 200,
					headers: { "Content-Type": "text/event-stream" },
				});
			}) as unknown as typeof fetch;

			const emitted: Array<Record<string, unknown>> = [];
			const agent = localBridgeClient.createLocalBridgeAgent({
				emit: (_ev, payload) => emitted.push(JSON.parse(payload) as Record<string, unknown>),
				getConfig: () => ({
					baseUrl: "http://127.0.0.1:3940",
					adapter: "opencode",
					persistToken: false,
				}),
				getToken: () => "tok-custom",
				fetchImpl: fetchMock,
			});

			agent.sendLine(
				JSON.stringify({
					type: "chat_request",
					requestId: "req-dyn-1",
					adapter: "aider",
					prompt: "hi",
				}),
			);
			await vi.waitFor(() => {
				expect(emitted.some((e) => e.type === "finish")).toBe(true);
			});
			expect(sentBody?.adapter).toBe("aider");
		});
	});

	describe("2. 202 Accepted approval polling, decision, cancel, and token retry", () => {
		it("polls GET /v1/approvals/:id until resolved and supports decision + cancel helpers", async () => {
			const mod = localBridgeClient as Record<string, unknown>;
			const pollApproval = mod.pollLocalBridgeApproval as (
				approvalId: string,
				opts?: {
					baseUrl?: string;
					token?: string;
					fetchImpl?: typeof fetch;
					intervalMs?: number;
					timeoutMs?: number;
				},
			) => Promise<{ approvalId: string; status: string }>;
			const decideApproval = mod.decideLocalBridgeApproval as (
				approvalId: string,
				req: { decision: "approve" | "deny"; scope?: "once" | "session_exact" },
				opts?: { baseUrl?: string; token?: string; fetchImpl?: typeof fetch },
			) => Promise<{ ok: boolean; approved: boolean; approvalToken?: string }>;
			const cancelApproval = mod.cancelLocalBridgeApproval as (
				approvalId: string,
				opts?: { baseUrl?: string; token?: string; fetchImpl?: typeof fetch },
			) => Promise<{ ok: boolean; status: string }>;

			expect(typeof pollApproval).toBe("function");
			expect(typeof decideApproval).toBe("function");
			expect(typeof cancelApproval).toBe("function");

			let pollCount = 0;
			const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
				const url = String(input);
				if (url.endsWith("/v1/approvals/apr-1") && (init?.method ?? "GET") === "GET") {
					pollCount += 1;
					return jsonResponse({
						approvalId: "apr-1",
						status: pollCount < 2 ? "pending" : "approved",
						expiresAt: Date.now() + 60_000,
					});
				}
				if (url.endsWith("/v1/approvals/apr-1/decision") && init?.method === "POST") {
					return jsonResponse({
						ok: true,
						approvalId: "apr-1",
						status: "approved",
						approved: true,
						approvalToken: "aprtok-xyz",
					});
				}
				if (url.endsWith("/v1/approvals/apr-2/cancel") && init?.method === "POST") {
					return jsonResponse({
						ok: true,
						approvalId: "apr-2",
						status: "cancelled",
					});
				}
				return jsonResponse({ error: "not_found" }, 404);
			}) as unknown as typeof fetch;

			const polled = await pollApproval("apr-1", {
				baseUrl: "http://127.0.0.1:3940",
				token: "tok-1",
				fetchImpl: fetchMock,
				intervalMs: 1,
				timeoutMs: 2000,
			});
			expect(polled.status).toBe("approved");
			expect(pollCount).toBe(2);

			const decided = await decideApproval(
				"apr-1",
				{ decision: "approve", scope: "once" },
				{ baseUrl: "http://127.0.0.1:3940", token: "tok-1", fetchImpl: fetchMock },
			);
			expect(decided.ok).toBe(true);
			expect(decided.approved).toBe(true);
			expect(decided.approvalToken).toBe("aprtok-xyz");

			const cancelled = await cancelApproval("apr-2", {
				baseUrl: "http://127.0.0.1:3940",
				token: "tok-1",
				fetchImpl: fetchMock,
			});
			expect(cancelled.ok).toBe(true);
			expect(cancelled.status).toBe("cancelled");
		});

		it("handles 202 Accepted in runLocalBridgeExec: rejects without handler and retries with X-Naia-Approval-Token when approved", async () => {
			const challengeBody = {
				approvalId: "apr-exec-1",
				status: "pending",
				summary: "Execute rm (-rf build)",
				expiresAt: Date.now() + 60_000,
			};

			// Without handler: 202 must NOT be treated as 200 ok!
			const fetch202Only = vi.fn(async () =>
				jsonResponse(challengeBody, 202),
			) as unknown as typeof fetch;

			await expect(
				runLocalBridgeExec(
					{ command: "rm", args: ["-rf", "build"] },
					{
						baseUrl: "http://127.0.0.1:3940",
						token: "tok-1",
						fetchImpl: fetch202Only,
					},
				),
			).rejects.toThrow(/approval/i);

			// With handler: resolves decision and retries with X-Naia-Approval-Token
			let execAttempts = 0;
			const fetchRetry = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
				const url = String(input);
				const headers = new Headers(init?.headers);
				if (url.endsWith("/v1/exec")) {
					execAttempts += 1;
					if (headers.get("X-Naia-Approval-Token") === "aprtok-999") {
						return jsonResponse({
							ok: true,
							exitCode: 0,
							signal: null,
							timedOut: false,
							stdout: "cleaned",
							stderr: "",
							truncated: false,
							durationMs: 5,
							cwd: "/ws",
						});
					}
					return jsonResponse(challengeBody, 202);
				}
				return jsonResponse({ error: "not_found" }, 404);
			}) as unknown as typeof fetch;

			const res = await runLocalBridgeExec(
				{ command: "rm", args: ["-rf", "build"] },
				{
					baseUrl: "http://127.0.0.1:3940",
					token: "tok-1",
					fetchImpl: fetchRetry,
					onApprovalRequired: async (challenge) => {
						expect(challenge.approvalId).toBe("apr-exec-1");
						expect(challenge.summary).toBe("Execute rm (-rf build)");
						return { approved: true, approvalToken: "aprtok-999" };
					},
				} as Record<string, unknown>,
			);
			expect(execAttempts).toBe(2);
			expect(res.ok).toBe(true);
			expect(res.stdout).toBe("cleaned");
		});
	});

	describe("3. Engine sync, token cleanup, and --port 0 persistence (BG-C5, R6-H1, R13-H1)", () => {
		it("preserves local-bridge in selectWebChatEngine and on mobile when token exists", async () => {
			const status = await selectWebChatEngine("local-bridge");
			expect(status).toBe("ready");
			expect(getWebChatEngine()).toBe("local-bridge");

			localBridgeClient.setLocalBridgeToken("tok-mobile-1", false);
			const restoreLocalBridge = vi.fn(async () => {});
			const storedStatus = await syncWebChatEngineWithStoredChoice({
				isMobile: () => true,
				restoreLocalBridge,
			} as Record<string, unknown>);
			expect(storedStatus).toBe("ready");
			expect(getWebChatEngine()).toBe("local-bridge");

			const authStatus = await syncWebChatEngineWithAuth({
				isMobile: () => true,
				hasLocalBridgeToken: () => true,
				restoreLocalBridge,
			});
			expect(authStatus).toBe("ready");
			expect(getWebChatEngine()).toBe("local-bridge");
		});

		it("syncs bridge config to worker even in direct engine mode and clears worker token on revoke", async () => {
			localBridgeClient.saveLocalBridgeConfig({
				baseUrl: "http://127.0.0.1:4567",
				adapter: "agy",
				persistToken: false,
			});
			localBridgeClient.setLocalBridgeToken("tok-direct-sync", false);
			setWebChatEngine("direct");

			// Clear any previous pending config first
			syncAgentWorkerBridgeConfig(null);

			// Calling getAgentBridge() in "direct" mode must sync stored bridge config
			getAgentBridge();
			const mod = await import("../agent-bridge");
			const getPending = (mod as Record<string, unknown>)
				.getPendingWorkerBridgeConfigForTests as
				| (() => { baseUrl: string; token: string } | null)
				| undefined;
			expect(typeof getPending).toBe("function");
			expect(getPending?.()).toEqual({
				baseUrl: "http://127.0.0.1:4567",
				token: "tok-direct-sync",
			});

			// Revoking must clear both storage tokens AND worker bridge config
			const fetchMock = vi.fn(async () => jsonResponse({ ok: true })) as unknown as typeof fetch;
			await localBridgeClient.revokeLocalBridge(
				"http://127.0.0.1:4567",
				undefined,
				fetchMock,
			);
			expect(localBridgeClient.getLocalBridgeToken()).toBeNull();
			expect(getPending?.()).toBeNull();
		});

		it("persists ephemeral --port 0 baseUrl in LocalBridgeConfig during autoStartAndPairDesktopBridge", async () => {
			localBridgeClient.saveLocalBridgeConfig({
				baseUrl: "http://127.0.0.1:3940",
				adapter: "agy",
				persistToken: false,
			});

			const invokeFn = vi.fn(async (cmd: string) => {
				if (cmd === "naia_bridge_sidecar_start") {
					return {
						running: true,
						mode: "embedded",
						host: "127.0.0.1",
						port: 51234,
						pairingCode: "654321",
						error: null,
					};
				}
				return null;
			});
			const fetchImpl = vi.fn(async () =>
				jsonResponse({ token: "ephemeral-tok", tokenId: "t-eph" }),
			) as unknown as typeof fetch;

			const res = await autoStartAndPairDesktopBridge({
				invokeFn,
				fetchImpl,
				persistToken: false,
			});
			expect(res.ok).toBe(true);
			expect(localBridgeClient.loadLocalBridgeConfig().baseUrl).toBe(
				"http://127.0.0.1:51234",
			);
		});
	});
});
