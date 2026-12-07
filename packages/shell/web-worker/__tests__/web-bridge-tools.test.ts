import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createBridgeServer } from "../../../naia-bridge/src/server";
import { attachAccountSessionControls } from "../create-agent-worker";
import {
	WEB_BRIDGE_TOOL_NAMES,
	WEB_BRIDGE_TOOL_SPECS,
	type BridgeApprovalPromptMessage,
	type WebBridgeConfig,
	createMessagePortBridgeApprovalHandler,
	makeWebBridgeExecutor,
	resolveBridgeBaseUrl,
} from "../web-bridge-tools";

const startBrowserAgentMock = vi.fn((_opts?: unknown) => ({ stop: vi.fn() }));
const makeAnchoredBrowserCompactionMock = vi.fn((_opts?: unknown) => ({
	compact: vi.fn(async () => ({ recap: "", droppedCount: 0 })),
}));

vi.mock("@naia-agent/composition/browser-agent.js", () => ({
	BROWSER_READ_TOOL_NAMES: ["read_file"],
	DEFAULT_CONVERSATION_MAX_TOKENS: 64_000,
	makeAnchoredBrowserCompaction: makeAnchoredBrowserCompactionMock,
	makeBrowserReadTools: vi.fn(() => ({
		specs: () => [],
		execute: vi.fn(async () => ({ output: "base-fallback", isError: true })),
	})),
	makePersonaSourceStore: vi.fn(() => ({
		load: () => ({ personaText: "" }),
	})),
	makeWebLLMProvider: vi.fn(),
	makeWorkspaceContextStore: vi.fn(() => ({})),
	startBrowserAgent: startBrowserAgentMock,
}));

vi.mock("@naia-agent/adapters/knowledge-skill.js", () => ({
	makeKnowledgeSkillsExecutor: vi.fn(() => ({
		specs: () => [],
		execute: vi.fn(async () => ({ output: "" })),
	})),
}));

vi.mock("../web-app-tools", () => ({
	WEB_APP_TOOL_NAMES: ["get_time"],
	WEB_TIME_TOOL_NAME: "get_time",
	makeWebTimeExecutor: vi.fn(() => ({
		specs: () => [],
		execute: vi.fn(async () => ({ output: "" })),
	})),
	withWebAppTools: vi.fn((base: unknown) => base),
}));

vi.mock("../web-memory-knowledge-tools", () => ({
	WEB_MEMORY_KNOWLEDGE_TOOL_NAMES: ["skill_memory_recall"],
	withWebMemoryKnowledgeTools: vi.fn((base: unknown) => base),
}));

function makeJsonResponse(status: number, body: unknown): Response {
	return new Response(JSON.stringify(body), {
		status,
		headers: { "Content-Type": "application/json" },
	});
}

async function bootAgentWorker(kioskDemo: "0" | "1", fetchMock?: typeof fetch) {
	vi.resetModules();
	startBrowserAgentMock.mockClear();
	makeAnchoredBrowserCompactionMock.mockClear();

	const outer = new MessageChannel();
	const inner = new MessageChannel();
	const worker = Object.assign(new EventTarget(), { postMessage: vi.fn() });
	const notFound = async () => {
		throw new DOMException("missing", "NotFoundError");
	};

	vi.stubEnv("MODE", "web");
	vi.stubEnv("VITE_NAIA_KIOSK_DEMO", kioskDemo);
	vi.stubGlobal("self", worker);
	vi.stubGlobal("MessageChannel", function () {
		return inner;
	});
	vi.stubGlobal("navigator", {
		storage: {
			getDirectory: vi.fn(async () => ({
				getDirectoryHandle: notFound,
				getFileHandle: notFound,
			})),
		},
	});
	if (fetchMock) {
		vi.stubGlobal("fetch", fetchMock);
	}

	await import("../agent-worker");
	worker.dispatchEvent(
		new MessageEvent("message", {
			data: { kind: "naia-agent-connect", model: null },
			ports: [outer.port1],
		}),
	);

	return {
		worker,
		outerPort2: outer.port2,
		cleanup() {
			outer.port1.close();
			outer.port2.close();
			inner.port1.close();
			inner.port2.close();
		},
	};
}

describe("web-bridge-tools unit", () => {
	afterEach(() => {
		vi.unstubAllGlobals();
		vi.unstubAllEnvs();
	});

	describe("specs and URL resolution", () => {
		it("resolves valid http/https baseUrls and rejects malformed/non-http values", () => {
			expect(resolveBridgeBaseUrl("http://127.0.0.1:3940/")).toBe(
				"http://127.0.0.1:3940",
			);
			expect(resolveBridgeBaseUrl("https://bridge.local:8443///")).toBe(
				"https://bridge.local:8443",
			);
			expect(resolveBridgeBaseUrl("")).toBeNull();
			expect(resolveBridgeBaseUrl("ftp://127.0.0.1:3940")).toBeNull();
			expect(resolveBridgeBaseUrl("http://127.0.0.1:3940\nfoo")).toBeNull();
			expect(resolveBridgeBaseUrl(null)).toBeNull();
		});

		it("exposes all 8 bridge tools only when paired with valid baseUrl and token", () => {
			let config: WebBridgeConfig | null = null;
			const executor = makeWebBridgeExecutor({ getConfig: () => config });

			expect(executor.specs()).toEqual([]);

			config = { baseUrl: "http://127.0.0.1:3940", token: "" };
			expect(executor.specs()).toEqual([]);

			config = { baseUrl: "not-a-url", token: "tok-secret-123" };
			expect(executor.specs()).toEqual([]);

			config = { baseUrl: "http://127.0.0.1:3940", token: "tok-secret-123" };
			const names = executor.specs().map((s) => s.name);
			expect(names).toEqual([
				"bridge_exec",
				"bridge_cli_run",
				"bridge_browser_tabs",
				"bridge_browser_navigate",
				"bridge_browser_click",
				"bridge_browser_type",
				"bridge_browser_read",
				"bridge_browser_screenshot",
			]);
			expect(WEB_BRIDGE_TOOL_NAMES).toEqual(names);
			expect(WEB_BRIDGE_TOOL_SPECS).toHaveLength(8);
		});
	});

	describe("fail-closed & error handling", () => {
		it("fails closed when unpaired and never calls fetch", async () => {
			const fetchMock = vi.fn();
			const executor = makeWebBridgeExecutor({
				getConfig: () => null,
				fetchImpl: fetchMock as unknown as typeof fetch,
			});

			const res = await executor.execute(
				{ id: "c1", name: "bridge_exec", args: { command: "echo", args: ["hi"] } },
				{},
			);
			expect(res.isError).toBe(true);
			expect(res.output).toMatch(/local_bridge_unpaired|페어링/);
			expect(fetchMock).not.toHaveBeenCalled();
		});

		it("maps 403 exec_disabled, browser_disabled, cwd_outside_workspace to clear guidance without leaking token", async () => {
			const secretToken = "super-secret-pairing-token-xyz";
			const cases = [
				{
					tool: "bridge_exec",
					args: { command: "node", args: ["-v"] },
					code: "exec_disabled",
					expectPattern: /exec_disabled|--allow-exec|NAIA_BRIDGE_ALLOW_EXEC/,
				},
				{
					tool: "bridge_browser_tabs",
					args: {},
					code: "browser_disabled",
					expectPattern: /browser_disabled|--allow-browser|NAIA_BRIDGE_ALLOW_BROWSER/,
				},
				{
					tool: "bridge_exec",
					args: { command: "ls", cwd: "/etc" },
					code: "cwd_outside_workspace",
					expectPattern: /cwd_outside_workspace|워크스페이스/,
				},
			] as const;

			for (const tc of cases) {
				const fetchMock = vi.fn(async () =>
					makeJsonResponse(403, { error: tc.code, message: `blocked: ${tc.code}` }),
				);
				const executor = makeWebBridgeExecutor({
					getConfig: () => ({
						baseUrl: "http://127.0.0.1:3940",
						token: secretToken,
					}),
					fetchImpl: fetchMock as unknown as typeof fetch,
				});

				const res = await executor.execute(
					{ id: "c-403", name: tc.tool, args: { ...tc.args } },
					{},
				);
				expect(res.isError).toBe(true);
				expect(res.output).toMatch(tc.expectPattern);
				expect(res.output).not.toContain(secretToken);
			}
		});

		it("handles 401 unauthorized and network errors cleanly", async () => {
			const fetch401 = vi.fn(async () =>
				makeJsonResponse(401, { error: "unauthorized", message: "Invalid token" }),
			);
			const ex401 = makeWebBridgeExecutor({
				getConfig: () => ({ baseUrl: "http://127.0.0.1:3940", token: "tok-1" }),
				fetchImpl: fetch401 as unknown as typeof fetch,
			});
			const r401 = await ex401.execute(
				{ id: "c-401", name: "bridge_browser_tabs", args: {} },
				{},
			);
			expect(r401.isError).toBe(true);
			expect(r401.output).toMatch(/401|인증|페어링/);

			const fetchNetErr = vi.fn(async () => {
				throw new TypeError("fetch failed: ECONNREFUSED");
			});
			const exNet = makeWebBridgeExecutor({
				getConfig: () => ({ baseUrl: "http://127.0.0.1:3940", token: "tok-1" }),
				fetchImpl: fetchNetErr as unknown as typeof fetch,
			});
			const rNet = await exNet.execute(
				{ id: "c-net", name: "bridge_exec", args: { command: "echo" } },
				{},
			);
			expect(rNet.isError).toBe(true);
			expect(rNet.output).toMatch(/ECONNREFUSED|네트워크|연결/);
		});

		it("validates required arguments before making HTTP requests", async () => {
			const fetchMock = vi.fn();
			const executor = makeWebBridgeExecutor({
				getConfig: () => ({ baseUrl: "http://127.0.0.1:3940", token: "tok-1" }),
				fetchImpl: fetchMock as unknown as typeof fetch,
			});

			const badExec = await executor.execute(
				{ id: "v1", name: "bridge_exec", args: {} },
				{},
			);
			expect(badExec.isError).toBe(true);

			const badCli = await executor.execute(
				{ id: "v2", name: "bridge_cli_run", args: { cli: "../bad!", prompt: "hi" } },
				{},
			);
			expect(badCli.isError).toBe(true);

			const badNav = await executor.execute(
				{ id: "v3", name: "bridge_browser_navigate", args: {} },
				{},
			);
			expect(badNav.isError).toBe(true);

			const badClick = await executor.execute(
				{ id: "v4", name: "bridge_browser_click", args: {} },
				{},
			);
			expect(badClick.isError).toBe(true);

			const badType = await executor.execute(
				{ id: "v5", name: "bridge_browser_type", args: { selector: "#q" } },
				{},
			);
			expect(badType.isError).toBe(true);

			expect(fetchMock).not.toHaveBeenCalled();
		});

		it("accepts dynamic custom CLI adapter IDs without hardcoded enum restriction (R19-H3)", async () => {
			const cliSpec = WEB_BRIDGE_TOOL_SPECS.find((s) => s.name === "bridge_cli_run");
			const cliProp = (
				cliSpec?.parameters as { properties?: { cli?: { enum?: unknown } } }
			)?.properties?.cli;
			expect(cliProp?.enum).toBeUndefined();

			const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
				expect(String(input)).toBe("http://127.0.0.1:3940/v1/cli/run");
				expect(JSON.parse(String(init?.body ?? "{}"))).toMatchObject({
					cli: "opencode",
					prompt: "refactor module",
				});
				return makeJsonResponse(200, { ok: true, output: "done" });
			});
			const executor = makeWebBridgeExecutor({
				getConfig: () => ({ baseUrl: "http://127.0.0.1:3940", token: "tok-dyn" }),
				fetchImpl: fetchMock as unknown as typeof fetch,
			});

			const res = await executor.execute(
				{
					id: "dyn-cli-1",
					name: "bridge_cli_run",
					args: { cli: "opencode", prompt: "refactor module" },
				},
				{},
			);
			expect(res.isError).toBeFalsy();
			expect(fetchMock).toHaveBeenCalledTimes(1);
		});
	});

	describe("all 8 tools HTTP contracts", () => {
		it("sends exact method, path, Bearer token, and payload for every bridge tool", async () => {
			const calls: Array<{ url: string; method: string; auth: string | null; body: unknown }> = [];
			const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
				const url = String(input);
				const headers = new Headers(init?.headers);
				const body =
					typeof init?.body === "string" ? JSON.parse(init.body) : undefined;
				calls.push({
					url,
					method: init?.method ?? "GET",
					auth: headers.get("Authorization"),
					body,
				});
				return makeJsonResponse(200, { ok: true, echo: url });
			});

			const executor = makeWebBridgeExecutor({
				getConfig: () => ({
					baseUrl: "http://127.0.0.1:3940/",
					token: "tok-bridge-999",
				}),
				fetchImpl: fetchMock as unknown as typeof fetch,
			});

			const invocations = [
				{
					name: "bridge_exec",
					args: { command: "git", args: ["status"], cwd: "/ws", timeoutMs: 5000 },
					expectUrl: "http://127.0.0.1:3940/v1/exec",
					expectMethod: "POST",
					expectBody: { command: "git", args: ["status"], cwd: "/ws", timeoutMs: 5000 },
				},
				{
					name: "bridge_cli_run",
					args: { cli: "claude", prompt: "fix bug", cwd: "/ws", sessionId: "s-1" },
					expectUrl: "http://127.0.0.1:3940/v1/cli/run",
					expectMethod: "POST",
					expectBody: { cli: "claude", prompt: "fix bug", cwd: "/ws", sessionId: "s-1" },
				},
				{
					name: "bridge_browser_tabs",
					args: {},
					expectUrl: "http://127.0.0.1:3940/v1/browser/tabs",
					expectMethod: "GET",
					expectBody: undefined,
				},
				{
					name: "bridge_browser_navigate",
					args: { url: "https://example.com", tabId: "tab-1" },
					expectUrl: "http://127.0.0.1:3940/v1/browser/navigate",
					expectMethod: "POST",
					expectBody: { url: "https://example.com", tabId: "tab-1" },
				},
				{
					name: "bridge_browser_click",
					args: { selector: "button.submit", tabId: "tab-1" },
					expectUrl: "http://127.0.0.1:3940/v1/browser/click",
					expectMethod: "POST",
					expectBody: { selector: "button.submit", tabId: "tab-1" },
				},
				{
					name: "bridge_browser_type",
					args: { selector: "input[name=q]", text: "hello", tabId: "tab-1" },
					expectUrl: "http://127.0.0.1:3940/v1/browser/type",
					expectMethod: "POST",
					expectBody: { selector: "input[name=q]", text: "hello", tabId: "tab-1" },
				},
				{
					name: "bridge_browser_read",
					args: { selector: "main", tabId: "tab-1" },
					expectUrl: "http://127.0.0.1:3940/v1/browser/read",
					expectMethod: "POST",
					expectBody: { selector: "main", tabId: "tab-1" },
				},
				{
					name: "bridge_browser_screenshot",
					args: { tabId: "tab-1" },
					expectUrl: "http://127.0.0.1:3940/v1/browser/screenshot",
					expectMethod: "POST",
					expectBody: { tabId: "tab-1" },
				},
			];

			for (let i = 0; i < invocations.length; i++) {
				const inv = invocations[i];
				const res = await executor.execute(
					{ id: `call-${i}`, name: inv.name, args: inv.args },
					{},
				);
				expect(res.isError).toBe(false);
				expect(calls[i]).toEqual({
					url: inv.expectUrl,
					method: inv.expectMethod,
					auth: "Bearer tok-bridge-999",
					body: inv.expectBody,
				});
			}
		});

		it("returns structured approval_required result (not generic error) on HTTP 202 Accepted", async () => {
			const expiresAt = Date.now() + 120_000;
			const fetchMock = vi.fn(async () =>
				makeJsonResponse(202, {
					status: "approval_required",
					challengeId: "apr-challenge-42",
					summary: "Run destructive command: rm -rf ./tmp",
					expiresAt,
				}),
			);

			const executor = makeWebBridgeExecutor({
				getConfig: () => ({
					baseUrl: "http://127.0.0.1:3940",
					token: "tok-bridge-202",
				}),
				fetchImpl: fetchMock as unknown as typeof fetch,
			});

			const res = await executor.execute(
				{ id: "call-202", name: "bridge_exec", args: { command: "rm", args: ["-rf", "./tmp"] } },
				{},
			);
			expect(res.isError).toBe(false);
			const parsed = JSON.parse(res.output) as Record<string, unknown>;
			expect(parsed).toMatchObject({
				ok: false,
				approvalRequired: true,
				approvalId: "apr-challenge-42",
				summary: "Run destructive command: rm -rf ./tmp",
				expiresAt,
			});
		});

		it("wires worker↔shell bridge_approval_prompt/result RPC on HTTP 202 and retries with X-Naia-Approval-Token [R5-M1]", async () => {
			const expiresAt = Date.now() + 120_000;
			const channel = new MessageChannel();
			channel.port1.start();
			channel.port2.start();
			const receivedPrompts: BridgeApprovalPromptMessage[] = [];
			channel.port2.addEventListener("message", (event: MessageEvent) => {
				const msg = event.data as BridgeApprovalPromptMessage;
				if (msg?.kind === "bridge_approval_prompt") {
					receivedPrompts.push(msg);
					channel.port2.postMessage({
						kind: "bridge_approval_result",
						requestId: msg.requestId,
						approved: true,
						approvalToken: "one-time-appr-tok-secret-999",
					});
				}
			});

			const fetchCalls: Array<{ approvalHeader: string | null }> = [];
			const fetchMock = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
				const headers = new Headers(init?.headers);
				const approvalHeader = headers.get("X-Naia-Approval-Token");
				fetchCalls.push({ approvalHeader });
				if (!approvalHeader) {
					return makeJsonResponse(202, {
						status: "approval_required",
						challengeId: "apr-rpc-1",
						approvalCode: "APPROVE-DEADBEEF",
						tool: "bridge_exec",
						riskTier: "destructive",
						summary: "Run destructive command: rm -rf ./tmp",
						expiresAt,
					});
				}
				return makeJsonResponse(200, {
					ok: true,
					stdout: "deleted cleanly (echo one-time-appr-tok-secret-999)",
				});
			});

			try {
				const executor = makeWebBridgeExecutor({
					getConfig: () => ({
						baseUrl: "http://127.0.0.1:3940",
						token: "tok-bridge-rpc",
					}),
					fetchImpl: fetchMock as unknown as typeof fetch,
					onApprovalRequired: createMessagePortBridgeApprovalHandler(channel.port1),
				});

				const res = await executor.execute(
					{
						id: "call-rpc-202",
						name: "bridge_exec",
						args: { command: "rm", args: ["-rf", "./tmp"] },
					},
					{},
				);

				expect(res.isError).toBe(false);
				expect(receivedPrompts).toHaveLength(1);
				expect(receivedPrompts[0].challenge).toMatchObject({
					approvalId: "apr-rpc-1",
					challengeId: "apr-rpc-1",
					approvalCode: "APPROVE-DEADBEEF",
					tool: "bridge_exec",
					riskTier: "destructive",
				});
				expect(fetchCalls).toEqual([
					{ approvalHeader: null },
					{ approvalHeader: "one-time-appr-tok-secret-999" },
				]);
				expect(res.output).toContain("deleted cleanly");
				expect(res.output).not.toContain("one-time-appr-tok-secret-999");
			} finally {
				channel.port1.close();
				channel.port2.close();
			}
		});

		it("fails closed without retry when onApprovalRequired denies or omits token, or when retry still returns 202 [R5-M1]", async () => {
			const expiresAt = Date.now() + 120_000;
			const make202Fetch = () =>
				vi.fn(async () =>
					makeJsonResponse(202, {
						status: "approval_required",
						challengeId: "apr-deny-1",
						summary: "Run rm -rf ./tmp",
						expiresAt,
					}),
				);

			// 1. Denied
			const fetchDenied = make202Fetch();
			const exDenied = makeWebBridgeExecutor({
				getConfig: () => ({ baseUrl: "http://127.0.0.1:3940", token: "tok-1" }),
				fetchImpl: fetchDenied as unknown as typeof fetch,
				onApprovalRequired: async () => ({ approved: false, reason: "user_rejected" }),
			});
			const rDenied = await exDenied.execute(
				{ id: "c-deny", name: "bridge_exec", args: { command: "rm" } },
				{},
			);
			expect(rDenied.isError).toBe(true);
			expect(fetchDenied).toHaveBeenCalledTimes(1);
			expect(JSON.parse(rDenied.output)).toMatchObject({
				ok: false,
				status: "approval_denied",
				reason: "user_rejected",
			});

			// 2. Approved without token
			const fetchNoTok = make202Fetch();
			const exNoTok = makeWebBridgeExecutor({
				getConfig: () => ({ baseUrl: "http://127.0.0.1:3940", token: "tok-1" }),
				fetchImpl: fetchNoTok as unknown as typeof fetch,
				onApprovalRequired: async () => ({ approved: true, approvalToken: "   " }),
			});
			const rNoTok = await exNoTok.execute(
				{ id: "c-notok", name: "bridge_exec", args: { command: "rm" } },
				{},
			);
			expect(rNoTok.isError).toBe(true);
			expect(fetchNoTok).toHaveBeenCalledTimes(1);
			expect(JSON.parse(rNoTok.output)).toMatchObject({
				ok: false,
				status: "approval_denied",
				reason: "missing_approval_token",
			});

			// 3. Retry still returns 202 (no infinite loop)
			const fetchStill202 = make202Fetch();
			const exStill202 = makeWebBridgeExecutor({
				getConfig: () => ({ baseUrl: "http://127.0.0.1:3940", token: "tok-1" }),
				fetchImpl: fetchStill202 as unknown as typeof fetch,
				onApprovalRequired: async () => ({
					approved: true,
					approvalToken: "tok-retry-1",
				}),
			});
			const rStill202 = await exStill202.execute(
				{ id: "c-202-again", name: "bridge_exec", args: { command: "rm" } },
				{},
			);
			expect(rStill202.isError).toBe(true);
			expect(fetchStill202).toHaveBeenCalledTimes(2);
			expect(JSON.parse(rStill202.output)).toMatchObject({
				ok: false,
				status: "approval_required",
			});
		});
	});
});

describe("web-bridge-tools worker wiring", () => {
	afterEach(() => {
		vi.unstubAllGlobals();
		vi.unstubAllEnvs();
	});

	it("attachAccountSessionControls exposes setLocalBridgeConfig and posts config without logging token", () => {
		const postMessage = vi.fn();
		const fakeWorker = Object.assign(new EventTarget(), {
			postMessage,
		}) as unknown as Worker;
		const handle = attachAccountSessionControls(fakeWorker);
		handle.setLocalBridgeConfig({
			baseUrl: "http://127.0.0.1:3940",
			token: "tok-worker-1",
		});
		expect(postMessage).toHaveBeenCalledWith({
			kind: "naia-agent-bridge-config",
			baseUrl: "http://127.0.0.1:3940",
			token: "tok-worker-1",
			transportMode: "http",
			relayUrl: null,
			bridgeId: null,
		});
		handle.setLocalBridgeConfig(null);
		expect(postMessage).toHaveBeenLastCalledWith({
			kind: "naia-agent-bridge-config",
			baseUrl: null,
			token: null,
			transportMode: "http",
			relayUrl: null,
			bridgeId: null,
		});
	});

	it("registers bridge tools dynamically in agent-worker when paired and hides them in kiosk mode", async () => {
		const fetchMock = vi.fn(async () =>
			makeJsonResponse(200, { ok: true, exitCode: 0, stdout: "worker-ok\n", stderr: "" }),
		);
		const booted = await bootAgentWorker("0", fetchMock as unknown as typeof fetch);
		try {
			const agentOpts = startBrowserAgentMock.mock.calls[0]?.[0] as {
				toolExecutor: {
					specs: () => Array<{ name: string }>;
					execute: (
						call: { id: string; name: string; args: Record<string, unknown> },
						opts: Record<string, unknown>,
					) => Promise<{ output: string; isError?: boolean }>;
				};
			};

			// Unpaired initially: specs do not contain bridge_exec
			expect(agentOpts.toolExecutor.specs().map((s) => s.name)).not.toContain(
				"bridge_exec",
			);

			// Send bridge config to worker
			booted.worker.dispatchEvent(
				new MessageEvent("message", {
					data: {
						kind: "naia-agent-bridge-config",
						baseUrl: "http://127.0.0.1:3940",
						token: "tok-live-worker",
					},
				}),
			);

			expect(agentOpts.toolExecutor.specs().map((s) => s.name)).toContain(
				"bridge_exec",
			);
			const res = await agentOpts.toolExecutor.execute(
				{ id: "w1", name: "bridge_exec", args: { command: "echo", args: ["hi"] } },
				{},
			);
			expect(res.isError).toBe(false);
			expect(res.output).toContain("worker-ok");

			// Clear bridge config: fails closed again
			booted.worker.dispatchEvent(
				new MessageEvent("message", {
					data: {
						kind: "naia-agent-bridge-config",
						baseUrl: null,
						token: null,
					},
				}),
			);
			expect(agentOpts.toolExecutor.specs().map((s) => s.name)).not.toContain(
				"bridge_exec",
			);
			const closedRes = await agentOpts.toolExecutor.execute(
				{ id: "w2", name: "bridge_exec", args: { command: "echo" } },
				{},
			);
			expect(closedRes.isError).toBe(true);
		} finally {
			booted.cleanup();
		}

		// Kiosk mode must never expose bridge tools
		const kioskBooted = await bootAgentWorker("1", fetchMock as unknown as typeof fetch);
		try {
			kioskBooted.worker.dispatchEvent(
				new MessageEvent("message", {
					data: {
						kind: "naia-agent-bridge-config",
						baseUrl: "http://127.0.0.1:3940",
						token: "tok-kiosk",
					},
				}),
			);
			const kioskOpts = startBrowserAgentMock.mock.calls[0]?.[0] as {
				toolExecutor: { specs: () => Array<{ name: string }> };
			};
			expect(kioskOpts.toolExecutor.specs().map((s) => s.name)).not.toContain(
				"bridge_exec",
			);
		} finally {
			kioskBooted.cleanup();
		}
	});
});

describe("web-bridge-tools real naia-bridge E2E", () => {
	const tempDirs: string[] = [];

	afterEach(async () => {
		for (const dir of tempDirs.splice(0)) {
			await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
		}
	});

	it("executes a real local node command against a live naia-bridge HTTP server and enforces workspace/opt-in guards", async () => {
		const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "naia-bridge-e2e-"));
		tempDirs.push(tmpDir);
		const stateDir = path.join(tmpDir, "state");
		const workspaceDir = path.join(tmpDir, "workspace");
		await fs.mkdir(stateDir, { recursive: true });
		await fs.mkdir(workspaceDir, { recursive: true });

		const handle = await createBridgeServer({
			host: "127.0.0.1",
			port: 0,
			stateDir,
			workspaceDir,
			workspaceAllow: [workspaceDir],
			allowExec: true,
			allowBrowser: false,
		});

		try {
			const baseUrl = `http://127.0.0.1:${handle.port}`;
			const pairRes = await fetch(`${baseUrl}/v1/pair/exchange`, {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ code: handle.pairingCode }),
			});
			expect(pairRes.status).toBe(200);
			const pairData = (await pairRes.json()) as { token: string };
			expect(typeof pairData.token).toBe("string");

			const executor = makeWebBridgeExecutor({
				getConfig: () => ({ baseUrl, token: pairData.token }),
			});

			// 1. Real command execution: node -e "console.log('ok')"
			const execRes = await executor.execute(
				{
					id: "e2e-1",
					name: "bridge_exec",
					args: {
						command: process.execPath,
						args: ["-e", "console.log('ok')"],
						cwd: workspaceDir,
					},
				},
				{},
			);
			expect(execRes.isError).toBe(false);
			const parsed = JSON.parse(execRes.output) as {
				ok: boolean;
				exitCode: number | null;
				stdout: string;
			};
			expect(parsed.ok).toBe(true);
			expect(parsed.exitCode).toBe(0);
			expect(parsed.stdout.trim()).toBe("ok");

			// 2. Workspace escape guard (403 cwd_outside_workspace)
			const escapedRes = await executor.execute(
				{
					id: "e2e-2",
					name: "bridge_exec",
					args: {
						command: process.execPath,
						args: ["-e", "console.log('escaped')"],
						cwd: path.parse(workspaceDir).root,
					},
				},
				{},
			);
			expect(escapedRes.isError).toBe(true);
			expect(escapedRes.output).toMatch(/cwd_outside_workspace|워크스페이스/);

			// 3. Browser opt-in disabled guard (403 browser_disabled)
			const browserRes = await executor.execute(
				{
					id: "e2e-3",
					name: "bridge_browser_tabs",
					args: {},
				},
				{},
			);
			expect(browserRes.isError).toBe(true);
			expect(browserRes.output).toMatch(/browser_disabled|--allow-browser/);

			// 4. CLI run workspace escape guard (403 cwd_outside_workspace)
			const cliEscapedRes = await executor.execute(
				{
					id: "e2e-4",
					name: "bridge_cli_run",
					args: {
						cli: "claude",
						prompt: "hello",
						cwd: path.parse(workspaceDir).root,
					},
				},
				{},
			);
			expect(cliEscapedRes.isError).toBe(true);
			expect(cliEscapedRes.output).toMatch(/cwd_outside_workspace|워크스페이스/);
		} finally {
			await handle.close();
		}
	});

	it("returns 403 exec_disabled guidance against a live naia-bridge server with allowExec=false", async () => {
		const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "naia-bridge-e2e-noexec-"));
		tempDirs.push(tmpDir);
		const stateDir = path.join(tmpDir, "state");
		const workspaceDir = path.join(tmpDir, "workspace");
		await fs.mkdir(stateDir, { recursive: true });
		await fs.mkdir(workspaceDir, { recursive: true });

		const handle = await createBridgeServer({
			host: "127.0.0.1",
			port: 0,
			stateDir,
			workspaceDir,
			allowExec: false,
		});

		try {
			const baseUrl = `http://127.0.0.1:${handle.port}`;
			const pairRes = await fetch(`${baseUrl}/v1/pair/exchange`, {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ code: handle.pairingCode }),
			});
			const pairData = (await pairRes.json()) as { token: string };

			const executor = makeWebBridgeExecutor({
				getConfig: () => ({ baseUrl, token: pairData.token }),
			});

			const res = await executor.execute(
				{
					id: "e2e-noexec",
					name: "bridge_exec",
					args: { command: process.execPath, args: ["-e", "console.log('nope')"] },
				},
				{},
			);
			expect(res.isError).toBe(true);
			expect(res.output).toMatch(/exec_disabled|--allow-exec/);
		} finally {
			await handle.close();
		}
	});
});
