import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const invokeMock = vi.fn();
const listenMock = vi.fn().mockResolvedValue(() => {});

vi.mock("@tauri-apps/api/core", () => ({
	invoke: (...args: unknown[]) => invokeMock(...args),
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
vi.mock("../web-runtime/web-assets", async (importOriginal) => {
	const actual =
		await importOriginal<typeof import("../web-runtime/web-assets")>();
	return {
		...actual,
		isMasWebCore: () => isMasWebCoreMock(),
		isDesktopWebCore: () => isMasWebCoreMock(),
		usesWebAgentCore: () => isMasWebCoreMock() || actual.usesWebAgentCore(),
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

const loadConfigMock = vi.fn(() => ({ provider: "nextain", model: "gpt-6-luna" }));
vi.mock("../config", async (importOriginal) => {
	const actual = await importOriginal<typeof import("../config")>();
	return {
		...actual,
		loadConfig: () => loadConfigMock(),
	};
});

describe("B-FIX-7A: MAS ADK single-source, relay streaming & auth error codes", () => {
	beforeEach(() => {
		invokeMock.mockReset();
		listenMock.mockClear();
		isMasWebCoreMock.mockReturnValue(true);
		getAdkPathMock.mockReturnValue("/Users/test/naia-adk");
		loadConfigMock.mockReturnValue({ provider: "nextain", model: "gpt-6-luna" });
	});

	afterEach(() => {
		vi.restoreAllMocks();
	});

	it("mas_adk_ipc.rs uses object schema for associations and traverses knowledge.json sources + nested files", () => {
		const ipcPath = resolve(
			__dirname,
			"../../../src-tauri/src/mas_adk_ipc.rs",
		);
		const src = readFileSync(ipcPath, "utf8");
		expect(src).toContain('"associations": {}');
		expect(src).not.toContain('"associations": []');
		expect(src).toContain('obj.get("associations").map(Value::is_object)');
		expect(src).toContain("naia-settings/knowledge.json");
		expect(src).toContain("collect_knowledge_files_recursive");
	});

	it("openai-compat-provider throws PROVIDER_AUTH_EXPIRED on HTTP 401", async () => {
		const providerModulePath = "../../../web-worker/openai-compat-provider";
		const { makeOpenAICompatProvider } = (await import(
			/* @vite-ignore */ providerModulePath
		)) as {
			makeOpenAICompatProvider: (deps: Record<string, unknown>) => {
				chat: (
					cfg: Record<string, unknown>,
					msgs: unknown[],
					opts: Record<string, unknown>,
				) => AsyncIterable<unknown>;
			};
		};
		const provider = makeOpenAICompatProvider({
			baseUrl: "https://gateway.test/v1",
			apiKey: "expired-key",
			auth: "x-anyllm",
			fetch: vi.fn().mockResolvedValue({
				ok: false,
				status: 401,
				statusText: "Unauthorized",
				body: null,
			}),
		});
		let caught: (Error & { code?: string; status?: number }) | null = null;
		try {
			for await (const _ of provider.chat(
				{ provider: "nextain", model: "gpt-6-luna" },
				[],
				{},
			)) {
				// consume
			}
		} catch (err) {
			caught = err as Error & { code?: string; status?: number };
		}
		expect(caught).not.toBeNull();
		expect(caught?.code).toBe("PROVIDER_AUTH_EXPIRED");
		expect(caught?.status).toBe(401);
		expect(caught?.message).toContain("PROVIDER_AUTH_EXPIRED");
		expect(caught?.message).toContain("401");
	});

	it("agent-worker.ts supports naia-agent-adk-snapshot, SSE requestStream with cached transport, and PROVIDER_LOGIN_REQUIRED", () => {
		const workerPath = resolve(
			__dirname,
			"../../../web-worker/agent-worker.ts",
		);
		const src = readFileSync(workerPath, "utf8");
		expect(src).toContain('data.kind === "naia-agent-adk-snapshot"');
		expect(src).toContain("pushedSnapshot");
		expect(src).toContain("getOrCreateRelayTransport");
		expect(src).toContain(".requestStream(");
		expect(src).toContain("PROVIDER_LOGIN_REQUIRED");
	});

	it("agent-bridge pushes native ADK snapshot on MAS boot and persists conversations via append_conversation_messages IPC", async () => {
		const {
			createAgentBridge,
			resetPendingAdkSnapshotForTests,
			syncMasAdkSnapshotToWorker,
		} = await import("../web-runtime/agent-bridge");
		resetPendingAdkSnapshotForTests();

		invokeMock.mockImplementation(async (cmd: string, args?: Record<string, unknown>) => {
			if (cmd === "adk_read_file") {
				const relPath = args?.relPath;
				if (relPath === "naia-settings/config.json") {
					return JSON.stringify({ provider: "nextain", model: "gpt-6-luna" });
				}
				if (relPath === "AGENTS.md") return "# Native AGENTS";
				if (relPath === "rules/response-rules.md") return "# Native Rules";
				return null;
			}
			if (cmd === "adk_list_dir") {
				if (args?.relPath === "projects") return ["demo-proj"];
				return [];
			}
			if (cmd === "append_conversation_messages") {
				return 2;
			}
			return null;
		});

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

		const emitted: Array<{ event: string; payload: unknown }> = [];
		const bridge = createAgentBridge({
			createWorker: () => fakeWorker,
			emit: (event, payload) => emitted.push({ event, payload }),
		});

		bridge.start({ model: null });
		const snap = await syncMasAdkSnapshotToWorker();
		expect(snap?.agentsText).toBe("# Native AGENTS");
		expect(snap?.rulesText).toBe("# Native Rules");
		expect(snap?.rootFiles).toContain("AGENTS.md");
		expect(
			postedToWorker.some(
				(m) =>
					typeof m === "object" &&
					m !== null &&
					(m as { kind?: string }).kind === "naia-agent-adk-snapshot",
			),
		).toBe(true);

		// Simulate a complete chat turn and verify native IPC persistence
		bridge.sendLine(
			JSON.stringify({
				type: "chat_request",
				requestId: "req-mas-1",
				sessionId: "sess-mas-1",
				messages: [{ role: "user", content: "hello mas" }],
			}),
		);
		expect(workerPort).not.toBeNull();
		workerPort!.postMessage(
			JSON.stringify({
				type: "text",
				requestId: "req-mas-1",
				text: "hi from native mas",
			}),
		);
		workerPort!.postMessage(
			JSON.stringify({
				type: "finish",
				requestId: "req-mas-1",
			}),
		);

		await vi.waitFor(() => {
			expect(invokeMock).toHaveBeenCalledWith(
				"append_conversation_messages",
				expect.objectContaining({
					adkPath: "/Users/test/naia-adk",
					sessionId: "sess-mas-1",
					lines: expect.arrayContaining([
						expect.stringContaining("hello mas"),
						expect.stringContaining("hi from native mas"),
					]),
				}),
			);
		});
	});

	it("ensureMasAgentWorkerStarted re-syncs native ADK snapshot after onboarding sets adkPath", async () => {
		const {
			ensureMasAgentWorkerStarted,
			resetMasAgentWorkerStartedForTests,
		} = await import("../web-runtime/auto-install");
		const { resetPendingAdkSnapshotForTests, getPendingAdkSnapshotForTests } =
			await import("../web-runtime/agent-bridge");

		resetMasAgentWorkerStartedForTests();
		resetPendingAdkSnapshotForTests();

		// Boot before onboarding: adkPath is null
		getAdkPathMock.mockReturnValue(null);
		await ensureMasAgentWorkerStarted();
		expect(getPendingAdkSnapshotForTests()).toBeNull();

		// Onboarding sets adkPath and calls ensureMasAgentWorkerStarted again
		getAdkPathMock.mockReturnValue("/Users/test/onboarded-adk");
		invokeMock.mockImplementation(async (cmd: string, args?: Record<string, unknown>) => {
			if (cmd === "adk_read_file" && args?.relPath === "AGENTS.md") {
				return "# Post-onboarding AGENTS";
			}
			if (cmd === "adk_list_dir") return [];
			return null;
		});

		await ensureMasAgentWorkerStarted();
		expect(getPendingAdkSnapshotForTests()?.agentsText).toBe(
			"# Post-onboarding AGENTS",
		);
	});

	it("chat-service handles reloadAgentSettings, activateNaiaLlm, and sendAppSkills(awaitAck) cleanly on MAS", async () => {
		const {
			activateNaiaLlm,
			reloadAgentSettings,
			sendAppSkills,
			sendAppSkillsClear,
		} = await import("../chat-service");
		const { setAgentBridgeForTests } = await import(
			"../web-runtime/agent-bridge"
		);

		const sentLines: string[] = [];
		setAgentBridgeForTests({
			sendLine: (line: string) => sentLines.push(line),
		});

		invokeMock.mockImplementation(async (cmd: string) => {
			if (cmd === "adk_list_dir") return [];
			return null;
		});

		try {
			await reloadAgentSettings();
			expect(invokeMock).not.toHaveBeenCalledWith("reload_agent_settings");

			const activated = await activateNaiaLlm(
				"naia-live-key",
				"nextain",
				"gpt-6-luna",
			);
			expect(activated).toEqual({
				available: true,
				loaded: true,
				provider: "nextain",
				model: "gpt-6-luna",
				llm: "naia",
			});
			expect(invokeMock).not.toHaveBeenCalledWith(
				"activate_naia_llm",
				expect.anything(),
			);

			await expect(
				activateNaiaLlm("   ", "nextain", "gpt-6-luna"),
			).rejects.toThrow("PROVIDER_LOGIN_REQUIRED");

			const t0 = Date.now();
			const okAdd = await sendAppSkills(
				"demo-app",
				[
					{
						name: "skill_demo",
						description: "demo",
						parameters: { type: "object", properties: {} },
					},
				],
				{ awaitAck: true, timeoutMs: 5_000 },
			);
			const okClear = await sendAppSkillsClear("demo-app", {
				awaitAck: true,
				timeoutMs: 5_000,
			});
			expect(okAdd).toBe(true);
			expect(okClear).toBe(true);
			expect(Date.now() - t0).toBeLessThan(1_000);
			expect(sentLines.some((l) => l.includes("app_skills"))).toBe(true);
			expect(sentLines.some((l) => l.includes("app_skills_clear"))).toBe(true);
		} finally {
			setAgentBridgeForTests(null);
		}
	});
});
