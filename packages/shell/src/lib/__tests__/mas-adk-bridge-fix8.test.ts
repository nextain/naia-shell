import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const invokeMock = vi.fn();
const listenMock = vi.fn().mockResolvedValue(() => {});

vi.mock("@tauri-apps/api/core", () => ({
	invoke: (...args: unknown[]) => invokeMock(...args),
	convertFileSrc: (p: string) => p,
}));

vi.mock("@tauri-apps/api/event", () => ({
	listen: (...args: unknown[]) => listenMock(...args),
}));

vi.mock("virtual:naia-agent-worker", () => ({
	createAgentWorker: vi.fn(() => ({
		postMessage: vi.fn(),
		addEventListener: vi.fn(),
		terminate: vi.fn(),
	})),
}));

const isMasWebCoreMock = vi.fn(() => true);
const isWebModeMock = vi.fn(() => false);
vi.mock("../web-runtime/web-assets", async (importOriginal) => {
	const actual =
		await importOriginal<typeof import("../web-runtime/web-assets")>();
	return {
		...actual,
		isMasWebCore: () => isMasWebCoreMock(),
		isDesktopWebCore: () => isMasWebCoreMock(),
		isWebMode: () => isWebModeMock(),
		usesWebAgentCore: () => isMasWebCoreMock() || isWebModeMock(),
	};
});

const getWebChatEngineMock = vi.fn<() => "direct" | "local-bridge" | "vivari-codex">(() => "direct");
vi.mock("../web-runtime/web-engine-select", async (importOriginal) => {
	const actual =
		await importOriginal<typeof import("../web-runtime/web-engine-select")>();
	return {
		...actual,
		getWebChatEngine: () => getWebChatEngineMock(),
	};
});

const getAdkPathMock = vi.fn<() => string | null>(() => "/Users/test/naia-adk");
vi.mock("../adk-store", async (importOriginal) => {
	const actual = await importOriginal<typeof import("../adk-store")>();
	return {
		...actual,
		getAdkPath: () => getAdkPathMock(),
	};
});

const decideLocalBridgeApprovalMock = vi.fn();
vi.mock("../web-runtime/local-bridge-client", async (importOriginal) => {
	const actual =
		await importOriginal<typeof import("../web-runtime/local-bridge-client")>();
	return {
		...actual,
		decideLocalBridgeApproval: (...args: unknown[]) =>
			decideLocalBridgeApprovalMock(...args),
	};
});

describe("B-FIX-8B: MAS native ADK RPC, auth wire codes, approval RPC, desktop local-bridge routing, reloadAgentSettings", () => {
	beforeEach(() => {
		invokeMock.mockReset();
		listenMock.mockClear();
		decideLocalBridgeApprovalMock.mockReset();
		isMasWebCoreMock.mockReturnValue(true);
		isWebModeMock.mockReturnValue(false);
		getWebChatEngineMock.mockReturnValue("direct");
		getAdkPathMock.mockReturnValue("/Users/test/naia-adk");
	});

	afterEach(async () => {
		const { getSharedChatCodeApprovalManager } = await import(
			"../web-runtime/chat-code-approval"
		);
		await getSharedChatCodeApprovalManager().cancelPending("cancelled");
		vi.restoreAllMocks();
	});

	it("[R6-C2] agent-bridge sends masNativeAdk:true and handles mas_adk_rpc_req for all 6 native commands", async () => {
		const { createAgentBridge } = await import("../web-runtime/agent-bridge");

		invokeMock.mockImplementation(
			async (cmd: string, args?: Record<string, unknown>) => {
				if (cmd === "memory_save_fact") {
					return {
						id: "fact-1",
						content: args?.content,
						namespace: args?.namespace ?? "personal",
						tags: args?.tags ?? [],
						updatedAt: 1234,
					};
				}
				if (cmd === "memory_search_facts") {
					return [{ id: "fact-1", content: "likes espresso", namespace: "personal" }];
				}
				if (cmd === "knowledge_store_markdown") {
					return args?.relPath;
				}
				if (cmd === "knowledge_read_sources") {
					return ["knowledge/guide.md", "docs/external.md"];
				}
				if (cmd === "adk_read_file") {
					return `# Content of ${String(args?.relPath)}`;
				}
				if (cmd === "adk_list_dir") {
					return ["guide.md"];
				}
				return null;
			},
		);

		const postedToWorker: unknown[] = [];
		let workerPort: MessagePort | null = null;
		const fakeWorker = {
			postMessage(msg: unknown, transfer?: Transferable[]) {
				postedToWorker.push(msg);
				if (transfer?.[0]) {
					workerPort = transfer[0] as MessagePort;
				}
			},
			addEventListener: vi.fn(),
			terminate: vi.fn(),
		};

		const bridge = createAgentBridge({
			createWorker: () => fakeWorker,
			emit: vi.fn(),
		});
		bridge.start({ model: null });

		expect(
			postedToWorker.some(
				(m) =>
					typeof m === "object" &&
					m !== null &&
					(m as { kind?: string; masNativeAdk?: boolean }).kind ===
						"naia-agent-connect" &&
					(m as { masNativeAdk?: boolean }).masNativeAdk === true,
			),
		).toBe(true);
		expect(workerPort).not.toBeNull();

		const sendRpc = (
			requestId: string,
			method: string,
			params: Record<string, unknown>,
		) =>
			new Promise<Record<string, unknown>>((resolvePromise) => {
				const onMsg = (ev: MessageEvent) => {
					const data = ev.data as Record<string, unknown>;
					if (data?.kind === "mas_adk_rpc_res" && data.requestId === requestId) {
						workerPort!.removeEventListener("message", onMsg);
						resolvePromise(data);
					}
				};
				workerPort!.addEventListener("message", onMsg);
				workerPort!.start?.();
				workerPort!.postMessage({
					kind: "mas_adk_rpc_req",
					requestId,
					method,
					params,
				});
			});

		const saveRes = await sendRpc("rpc-1", "memory_save_fact", {
			content: "likes espresso",
			namespace: "personal",
			adkPath: "/evil/override",
		});
		expect(saveRes.ok).toBe(true);
		expect(invokeMock).toHaveBeenCalledWith("memory_save_fact", {
			content: "likes espresso",
			namespace: "personal",
			adkPath: "/Users/test/naia-adk",
		});

		const searchRes = await sendRpc("rpc-2", "memory_search_facts", {
			query: "espresso",
			limit: 5,
		});
		expect(searchRes.ok).toBe(true);
		expect(Array.isArray(searchRes.result)).toBe(true);

		const storeRes = await sendRpc("rpc-3", "knowledge_store_markdown", {
			relPath: "knowledge/note.md",
			markdown: "# Note",
		});
		expect(storeRes).toEqual({
			kind: "mas_adk_rpc_res",
			requestId: "rpc-3",
			ok: true,
			result: "knowledge/note.md",
		});

		const sourcesRes = await sendRpc("rpc-4", "knowledge_read_sources", {});
		expect(sourcesRes.ok).toBe(true);
		expect(sourcesRes.result).toEqual(["knowledge/guide.md", "docs/external.md"]);

		const readRes = await sendRpc("rpc-5", "adk_read_file", {
			relPath: "knowledge/guide.md",
		});
		expect(readRes.ok).toBe(true);

		const listRes = await sendRpc("rpc-6", "adk_list_dir", {
			relPath: "knowledge",
		});
		expect(listRes.ok).toBe(true);

		const blockedRes = await sendRpc("rpc-7", "exec_shell_command", {});
		expect(blockedRes.ok).toBe(false);
		expect(String(blockedRes.error)).toContain("unsupported");

		workerPort!.close();
	});

	it("[R6-C2][R6-C3][R6-H1] agent-worker.ts wires masNativeAdk RPC, patchAuthErrorWireCode, and createMessagePortBridgeApprovalHandler", () => {
		const workerPath = resolve(
			__dirname,
			"../../../web-worker/agent-worker.ts",
		);
		const src = readFileSync(workerPath, "utf8");
		expect(src).toContain("mas_adk_rpc_req");
		expect(src).toContain("mas_adk_rpc_res");
		expect(src).toContain("executeMasMemoryKnowledgeTool");
		expect(src).toContain("patchAuthErrorWireCode");
		expect(src).toContain("PROVIDER_LOGIN_REQUIRED");
		expect(src).toContain("PROVIDER_AUTH_EXPIRED");
		expect(src).toContain("createMessagePortBridgeApprovalHandler(port)");
	});

	it("[R6-C3] chat-service sendAuthUpdateStrict uses creds_update(provider=nextain) on MAS", async () => {
		const { sendAuthUpdateStrict } = await import("../chat-service");
		const { setAgentBridgeForTests } = await import(
			"../web-runtime/agent-bridge"
		);

		const sentLines: string[] = [];
		setAgentBridgeForTests({
			sendLine: (line: string) => sentLines.push(line),
		});
		try {
			await sendAuthUpdateStrict("naia-fresh-key");
			expect(sentLines.length).toBeGreaterThan(0);
			const parsed = JSON.parse(sentLines[0]) as Record<string, unknown>;
			expect(parsed.type).toBe("creds_update");
			expect(parsed.provider).toBe("nextain");
			expect(parsed.naiaKey).toBe("naia-fresh-key");
		} finally {
			setAgentBridgeForTests(null);
		}
	});

	it("[R6-H1] agent-bridge handles bridge_approval_prompt via chatApprovalManager with LOCAL_BRIDGE_APPROVAL_SESSION_ID", async () => {
		const { createAgentBridge } = await import("../web-runtime/agent-bridge");
		const {
			LOCAL_BRIDGE_APPROVAL_SESSION_ID,
			getSharedChatCodeApprovalManager,
		} = await import("../web-runtime/chat-code-approval");

		decideLocalBridgeApprovalMock.mockResolvedValue({
			ok: true,
			approved: true,
			approvalToken: "tok-approved-123",
		});

		let workerPort: MessagePort | null = null;
		const fakeWorker = {
			postMessage(_msg: unknown, transfer?: Transferable[]) {
				if (transfer?.[0]) {
					workerPort = transfer[0] as MessagePort;
				}
			},
			addEventListener: vi.fn(),
			terminate: vi.fn(),
		};

		const bridge = createAgentBridge({
			createWorker: () => fakeWorker,
			emit: vi.fn(),
		});
		bridge.start({ model: null });
		expect(workerPort).not.toBeNull();

		const resultPromise = new Promise<Record<string, unknown>>((resolvePromise) => {
			const onMsg = (ev: MessageEvent) => {
				const data = ev.data as Record<string, unknown>;
				if (
					data?.kind === "bridge_approval_result" &&
					data.requestId === "appr-req-1"
				) {
					workerPort!.removeEventListener("message", onMsg);
					resolvePromise(data);
				}
			};
			workerPort!.addEventListener("message", onMsg);
			workerPort!.start?.();
		});

		workerPort!.postMessage({
			kind: "bridge_approval_prompt",
			requestId: "appr-req-1",
			challenge: {
				approvalId: "appr-42",
				challengeId: "chal-42",
				approvalCode: "123456",
				tool: "bridge_exec",
				summary: "Run git status",
				riskTier: "standard",
				expiresAt: Date.now() + 60_000,
			},
		});

		const manager = getSharedChatCodeApprovalManager();
		await vi.waitFor(() => {
			expect(manager.getActivePending()).not.toBeNull();
		});
		const pending = manager.getActivePending()!;
		expect(pending.sessionId).toBe(LOCAL_BRIDGE_APPROVAL_SESSION_ID);

		const res = await manager.submitChatTurn({
			role: "user",
			text: pending.code,
		});
		expect(res.handled).toBe(true);

		const reply = await resultPromise;
		expect(reply).toEqual({
			kind: "bridge_approval_result",
			requestId: "appr-req-1",
			approved: true,
			approvalToken: "tok-approved-123",
		});
		expect(decideLocalBridgeApprovalMock).toHaveBeenCalledWith("appr-42", {
			decision: "approve",
			approvalCode: "123456",
			scope: "once",
		});

		workerPort!.close();
	});

	it("[R6-H2] Desktop local-bridge engine routes chat-service through getAgentBridge instead of native Tauri IPC", async () => {
		isMasWebCoreMock.mockReturnValue(false);
		isWebModeMock.mockReturnValue(false);
		getWebChatEngineMock.mockReturnValue("local-bridge");

		const {
			cancelChat,
			isNewCore,
			sendAppSkills,
			sendAppToolResult,
			sendChatMessage,
			usesBridgeChatCore,
		} = await import("../chat-service");
		const { setAgentBridgeForTests } = await import(
			"../web-runtime/agent-bridge"
		);
		const { emitWebEvent } = await import("../web-runtime/event-bus");

		expect(usesBridgeChatCore()).toBe(true);
		expect(isNewCore()).toBe(true);

		const sentLines: string[] = [];
		setAgentBridgeForTests({
			sendLine: (line: string) => {
				sentLines.push(line);
				const parsed = JSON.parse(line) as { type?: string; requestId?: string };
				if (
					parsed.type === "chat_request" &&
					parsed.requestId === "desktop-lb-1"
				) {
					queueMicrotask(() => {
						emitWebEvent(
							"agent_response",
							JSON.stringify({
								type: "text",
								requestId: parsed.requestId,
								content: "hello from local bridge",
							}),
						);
						emitWebEvent(
							"agent_response",
							JSON.stringify({
								type: "finish",
								requestId: parsed.requestId,
							}),
						);
					});
				}
			},
		});

		try {
			const chunks: unknown[] = [];
			await sendChatMessage({
				message: "hi bridge",
				provider: { provider: "nextain", model: "gpt-6-luna", apiKey: "" },
				history: [],
				requestId: "desktop-lb-1",
				onChunk: (c) => chunks.push(c),
			});
			expect(
				sentLines.some(
					(l) => l.includes("chat_request") && l.includes("desktop-lb-1"),
				),
			).toBe(true);

			// Start an in-flight turn and cancel it while active
			void sendChatMessage({
				message: "cancel me",
				provider: { provider: "nextain", model: "gpt-6-luna", apiKey: "" },
				history: [],
				requestId: "desktop-lb-cancel-1",
				onChunk: () => {},
			});
			await vi.waitFor(() => {
				expect(
					sentLines.some(
						(l) =>
							l.includes("chat_request") && l.includes("desktop-lb-cancel-1"),
					),
				).toBe(true);
			});
			await cancelChat("desktop-lb-cancel-1");
			expect(
				sentLines.some(
					(l) =>
						l.includes("cancel_stream") && l.includes("desktop-lb-cancel-1"),
				),
			).toBe(true);

			const skillsOk = await sendAppSkills(
				"demo-app",
				[
					{
						name: "skill_demo",
						description: "demo",
						parameters: { type: "object", properties: {} },
					},
				],
				{ awaitAck: true, timeoutMs: 2_000 },
			);
			expect(skillsOk).toBe(true);
			expect(sentLines.some((l) => l.includes("app_skills"))).toBe(true);

			await sendAppToolResult("desktop-lb-1", "tc-1", "done", true);
			expect(sentLines.some((l) => l.includes("app_tool_result"))).toBe(true);

			expect(invokeMock).not.toHaveBeenCalledWith(
				"send_to_agent_command",
				expect.anything(),
			);
			expect(invokeMock).not.toHaveBeenCalledWith(
				"cancel_stream",
				expect.anything(),
			);
		} finally {
			setAgentBridgeForTests(null);
		}
	});

	it("[R6-H3] adk-store reloadAgentSettings syncs native snapshot on MAS without calling invoke('reload_agent_settings')", async () => {
		const { reloadAgentSettings } = await import("../adk-store");
		invokeMock.mockImplementation(async (cmd: string) => {
			if (cmd === "adk_list_dir") return [];
			return null;
		});

		await reloadAgentSettings();
		expect(invokeMock).not.toHaveBeenCalledWith("reload_agent_settings");
		expect(invokeMock).toHaveBeenCalledWith(
			"adk_read_file",
			expect.objectContaining({ adkPath: "/Users/test/naia-adk" }),
		);
	});
});
