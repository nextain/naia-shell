// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createElement } from "react";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const invokeMock = vi.fn();
const openDialogMock = vi.fn();

vi.mock("@tauri-apps/api/core", () => ({
	invoke: (...args: unknown[]) => invokeMock(...args),
	convertFileSrc: (p: string) => p,
}));

vi.mock("@tauri-apps/plugin-dialog", () => ({
	open: (...args: unknown[]) => openDialogMock(...args),
}));

vi.mock("@tauri-apps/api/event", () => ({
	listen: vi.fn().mockResolvedValue(() => {}),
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

const getAdkPathMock = vi.fn<() => string | null>(() => "/Users/test/naia-adk");
vi.mock("../adk-store", async (importOriginal) => {
	const actual = await importOriginal<typeof import("../adk-store")>();
	return {
		...actual,
		getAdkPath: () => getAdkPathMock(),
	};
});

describe("B-FIX-9A: [R7-C1] relay bridge config, [R7-H1] MAS ADK WebFs/worker split-brain, [R7-H2] MAS KB persistence & bookmarks", () => {
	beforeEach(() => {
		invokeMock.mockReset();
		openDialogMock.mockReset();
		isMasWebCoreMock.mockReturnValue(true);
		isWebModeMock.mockReturnValue(false);
		getAdkPathMock.mockReturnValue("/Users/test/naia-adk");
	});

	afterEach(async () => {
		cleanup();
		const { setLocalBridgeWebFs, setWebFsForTests } = await import(
			"../web-runtime/web-fs"
		);
		setLocalBridgeWebFs(null);
		setWebFsForTests(null);
		vi.restoreAllMocks();
	});

	it("[R7-C1] createAgentWorker/attachAccountSessionControls setLocalBridgeConfig preserves transportMode, relayUrl, and bridgeId", async () => {
		const { attachAccountSessionControls, createAgentWorker } = await import(
			"../../../web-worker/create-agent-worker"
		);

		const posted: unknown[] = [];
		const fakeRawWorker = {
			postMessage: vi.fn((msg: unknown) => {
				posted.push(msg);
			}),
			addEventListener: vi.fn(),
			removeEventListener: vi.fn(),
			terminate: vi.fn(),
		} as unknown as Worker;

		const originalWorker = globalThis.Worker;
		const WorkerSpy = vi.fn(function WorkerCtor() {
			return fakeRawWorker;
		}) as unknown as typeof Worker;
		globalThis.Worker = WorkerSpy;

		try {
			const worker = createAgentWorker();
			worker.setLocalBridgeConfig({
				baseUrl: "http://127.0.0.1:3940",
				token: "tok-relay-secret",
				transportMode: "relay",
				relayUrl: "wss://relay.naia.land/ws",
				bridgeId: "bridge-mac-01",
			});

			expect(posted).toHaveLength(1);
			expect(posted[0]).toEqual({
				kind: "naia-agent-bridge-config",
				baseUrl: "http://127.0.0.1:3940",
				token: "tok-relay-secret",
				transportMode: "relay",
				relayUrl: "wss://relay.naia.land/ws",
				bridgeId: "bridge-mac-01",
			});

			worker.setLocalBridgeConfig(null);
			expect(posted[1]).toEqual({
				kind: "naia-agent-bridge-config",
				baseUrl: null,
				token: null,
				transportMode: "http",
				relayUrl: null,
				bridgeId: null,
			});
		} finally {
			globalThis.Worker = originalWorker;
		}

		// Also verify attachAccountSessionControls directly preserves defaults
		const directPosted: unknown[] = [];
		const direct = attachAccountSessionControls({
			postMessage: (msg: unknown) => directPosted.push(msg),
			addEventListener: vi.fn(),
			removeEventListener: vi.fn(),
		} as unknown as Worker);
		direct.setLocalBridgeConfig({
			baseUrl: "http://127.0.0.1:3940",
			token: "tok-http",
		});
		expect(directPosted[0]).toEqual({
			kind: "naia-agent-bridge-config",
			baseUrl: "http://127.0.0.1:3940",
			token: "tok-http",
			transportMode: "http",
			relayUrl: null,
			bridgeId: null,
		});
	});

	it("[R7-H1] getWebFs() on MAS without localBridgeFs backs read/write/list with mas_adk_ipc", async () => {
		// Importing agent-bridge registers the MAS WebFs runtime predicate & getAdkPath.
		await import("../web-runtime/agent-bridge");
		const { createMemoryWebFs, getWebFs, setLocalBridgeWebFs } = await import(
			"../web-runtime/web-fs"
		);

		const nativeFiles = new Map<string, string>([
			["work/report.md", "# Native Report"],
		]);
		invokeMock.mockImplementation(
			async (cmd: string, args?: Record<string, unknown>) => {
				expect(args?.adkPath).toBe("/Users/test/naia-adk");
				if (cmd === "adk_read_file") {
					return nativeFiles.get(String(args?.relPath)) ?? null;
				}
				if (cmd === "adk_write_file") {
					nativeFiles.set(String(args?.relPath), String(args?.content));
					return String(args?.relPath);
				}
				if (cmd === "adk_list_dir") {
					const prefix = args?.relPath ? `${String(args.relPath)}/` : "";
					const names = new Set<string>();
					for (const key of nativeFiles.keys()) {
						if (key.startsWith(prefix)) {
							const seg = key.slice(prefix.length).split("/")[0];
							if (seg) names.add(seg);
						}
					}
					return [...names].sort();
				}
				return null;
			},
		);

		const fs = getWebFs();
		expect(await fs.readText("naia-adk/work/report.md")).toBe("# Native Report");
		await fs.writeBytes("naia-adk/work/out.md", "# Written Native");
		expect(nativeFiles.get("work/out.md")).toBe("# Written Native");
		expect(await fs.listEntries?.("naia-adk/work")).toEqual([
			"out.md",
			"report.md",
		]);
		expect(await fs.exists("naia-adk/work/out.md")).toBe(true);

		// When localBridgeFs is set, localBridgeFs still takes precedence over MAS ADK WebFs.
		const bridgeFs = createMemoryWebFs();
		await bridgeFs.writeBytes("naia-adk/work/report.md", "# Bridge Report");
		setLocalBridgeWebFs(bridgeFs);
		expect(await getWebFs().readText("naia-adk/work/report.md")).toBe(
			"# Bridge Report",
		);
	});

	it("[R7-H1][R7-H2] agent-bridge allows adk_write_file and write_naia_knowledge_kb RPCs with enforced adkPath", async () => {
		const { createAgentBridge } = await import("../web-runtime/agent-bridge");

		invokeMock.mockImplementation(
			async (cmd: string, args?: Record<string, unknown>) => {
				if (cmd === "adk_write_file") return args?.relPath;
				if (cmd === "write_naia_knowledge_kb") {
					return `naia-settings/knowledge/${String(args?.scope)}/kb.json`;
				}
				return null;
			},
		);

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

		const writeRes = await sendRpc("fix9-w1", "adk_write_file", {
			relPath: ".naia/compaction-state.json",
			content: '{"version":1}',
			adkPath: "/evil/override",
		});
		expect(writeRes).toEqual({
			kind: "mas_adk_rpc_res",
			requestId: "fix9-w1",
			ok: true,
			result: ".naia/compaction-state.json",
		});
		expect(invokeMock).toHaveBeenCalledWith("adk_write_file", {
			relPath: ".naia/compaction-state.json",
			content: '{"version":1}',
			adkPath: "/Users/test/naia-adk",
		});

		const kbRes = await sendRpc("fix9-kb1", "write_naia_knowledge_kb", {
			scope: "default",
			content: '{"version":1,"kb":{"cards":[],"entities":[],"relations":[]}}',
		});
		expect(kbRes).toEqual({
			kind: "mas_adk_rpc_res",
			requestId: "fix9-kb1",
			ok: true,
			result: "naia-settings/knowledge/default/kb.json",
		});

		workerPort!.close();
	});

	it("[R7-H1][R7-H2] agent-worker wires MAS RPC for browserReadTools, withWebAppTools, compaction, and kb.json persistence", () => {
		const workerPath = resolve(
			__dirname,
			"../../../web-worker/agent-worker.ts",
		);
		const src = readFileSync(workerPath, "utf8");
		expect(src).toContain("masReadFs");
		expect(src).toContain("makeMasAdkDirectoryHandle");
		expect(src).toContain("masCompactionStateRelPath");
		expect(src).toContain("write_naia_knowledge_kb");
		expect(src).toContain("adk_write_file");
	});

	it("[R7-H2] KnowledgeSettingsTab handleAddFolder invokes save_mas_adk_bookmark on MAS", async () => {
		const { KnowledgeSettingsTab } = await import(
			"../../components/KnowledgeSettingsTab"
		);

		invokeMock.mockImplementation(async (cmd: string) => {
			if (cmd === "read_naia_knowledge_config") return "";
			if (cmd === "read_naia_knowledge_kb") return "";
			if (cmd === "save_mas_adk_bookmark") return true;
			return undefined;
		});
		openDialogMock.mockResolvedValue("/Users/test/ExternalKB");

		render(createElement(KnowledgeSettingsTab));
		await waitFor(() =>
			expect(screen.getByTestId("knowledge-scope").textContent).toBe("default"),
		);

		fireEvent.click(screen.getByTestId("knowledge-add-folder"));

		await waitFor(() => {
			expect(invokeMock).toHaveBeenCalledWith("save_mas_adk_bookmark", {
				adkPath: "/Users/test/ExternalKB",
			});
		});
		expect(invokeMock).toHaveBeenCalledWith(
			"write_naia_knowledge_config",
			expect.objectContaining({
				adkPath: "/Users/test/naia-adk",
				json: expect.stringContaining("/Users/test/ExternalKB"),
			}),
		);
	});
});
