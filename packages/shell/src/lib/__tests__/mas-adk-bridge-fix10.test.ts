// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createElement } from "react";
import {
	cleanup,
	fireEvent,
	render,
	screen,
	waitFor,
} from "@testing-library/react";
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

describe("B-FIX-10B: [C3] local-bridge-fs 202 approval fail-closed & [C5] MAS binary base64 IPC, delete, creds replay, in-memory KB compile", () => {
	beforeEach(() => {
		invokeMock.mockReset();
		invokeMock.mockResolvedValue(null);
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

	it("[C3] local-bridge-fs routes 202 approval challenges on mutating calls and fails closed on deny or unresolved 202", async () => {
		const { createLocalBridgeWebFs } = await import(
			"../web-runtime/local-bridge-fs"
		);
		const { LocalBridgeApprovalRequiredError } = await import(
			"../web-runtime/local-bridge-client"
		);

		// 1. Approved 202 -> retries with X-Naia-Approval-Token and succeeds on 200
		const calls: Array<{ url: string; headers: Headers }> = [];
		let writeAttempt = 0;
		const approvedFetch: typeof fetch = vi.fn(async (input, init) => {
			const headers = new Headers(init?.headers);
			calls.push({ url: String(input), headers });
			writeAttempt += 1;
			if (writeAttempt === 1) {
				return new Response(
					JSON.stringify({
						approvalId: "appr-fs-1",
						status: "pending",
						tool: "fs_write",
						summary: "Write work/doc.md",
						expiresAt: Date.now() + 60_000,
					}),
					{ status: 202, headers: { "Content-Type": "application/json" } },
				);
			}
			return new Response(JSON.stringify({ ok: true }), {
				status: 200,
				headers: { "Content-Type": "application/json" },
			});
		});

		const onApprovalApproved = vi.fn(async (challenge) => {
			expect(challenge.approvalId).toBe("appr-fs-1");
			return { approved: true, approvalToken: "tok-appr-ok" };
		});

		const fsApproved = createLocalBridgeWebFs({
			baseUrl: () => "http://127.0.0.1:3940",
			getToken: () => "bridge-tok",
			fetchImpl: approvedFetch,
			onApprovalRequired: onApprovalApproved,
		});

		await fsApproved.writeBytes("naia-adk/work/doc.md", "hello");
		expect(onApprovalApproved).toHaveBeenCalledTimes(1);
		expect(calls).toHaveLength(2);
		expect(calls[1].headers.get("X-Naia-Approval-Token")).toBe("tok-appr-ok");

		// 2. Denied 202 -> MUST fail closed (never treat 202 as res.ok)
		const deniedFetch: typeof fetch = vi.fn(
			async () =>
				new Response(
					JSON.stringify({
						approvalId: "appr-fs-deny",
						status: "pending",
						summary: "Remove dir work/tmp",
						expiresAt: Date.now() + 60_000,
					}),
					{ status: 202, headers: { "Content-Type": "application/json" } },
				),
		);
		const onApprovalDenied = vi.fn(async () => ({ approved: false }));
		const fsDenied = createLocalBridgeWebFs({
			baseUrl: () => "http://127.0.0.1:3940",
			getToken: () => "bridge-tok",
			fetchImpl: deniedFetch,
			onApprovalRequired: onApprovalDenied,
		});

		await expect(fsDenied.removeDir!("naia-adk/work/tmp")).rejects.toThrow(
			LocalBridgeApprovalRequiredError,
		);
		expect(onApprovalDenied).toHaveBeenCalledTimes(1);

		// 3. Unresolved 202 (retry also returns 202) -> MUST fail closed
		const always202Fetch: typeof fetch = vi.fn(
			async () =>
				new Response(
					JSON.stringify({
						approvalId: "appr-fs-unresolved",
						status: "pending",
						summary: "Remove file work/a.txt",
						expiresAt: Date.now() + 60_000,
					}),
					{ status: 202, headers: { "Content-Type": "application/json" } },
				),
		);
		const fsUnresolved = createLocalBridgeWebFs({
			baseUrl: () => "http://127.0.0.1:3940",
			getToken: () => "bridge-tok",
			fetchImpl: always202Fetch,
			onApprovalRequired: async () => ({
				approved: true,
				approvalToken: "tok-stale",
			}),
		});

		await expect(fsUnresolved.removeFile!("naia-adk/work/a.txt")).rejects.toThrow(
			LocalBridgeApprovalRequiredError,
		);

		// 4. GET returning 202 -> explicitly fails closed (never treats 202 as res.ok)
		const get202Fetch: typeof fetch = vi.fn(
			async () =>
				new Response(JSON.stringify({ status: "pending" }), {
					status: 202,
					headers: { "Content-Type": "application/json" },
				}),
		);
		const fsGet202 = createLocalBridgeWebFs({
			baseUrl: () => "http://127.0.0.1:3940",
			getToken: () => "bridge-tok",
			fetchImpl: get202Fetch,
		});
		await expect(fsGet202.readText("naia-adk/work/a.txt")).rejects.toThrow(
			"local_bridge_fs_approval_required",
		);
	});

	it("[C5] createMasAdkWebFs roundtrips binary bytes via base64 IPC without UTF-8 corruption and wires removeFile/removeDir", async () => {
		const { createMasAdkWebFs } = await import("../web-runtime/web-fs");

		const binStore = new Map<string, string>();
		const removedFiles: string[] = [];
		const removedDirs: string[] = [];

		const fs = createMasAdkWebFs({
			getAdkPath: () => "/Users/test/naia-adk",
			invoke: (async (cmd: string, args?: Record<string, unknown>) => {
				expect(args?.adkPath).toBe("/Users/test/naia-adk");
				if (cmd === "adk_write_file_base64") {
					binStore.set(String(args?.relPath), String(args?.dataBase64));
					return String(args?.relPath);
				}
				if (cmd === "adk_read_file_base64") {
					return binStore.get(String(args?.relPath)) ?? null;
				}
				if (cmd === "adk_remove_file") {
					removedFiles.push(String(args?.relPath));
					binStore.delete(String(args?.relPath));
					return true;
				}
				if (cmd === "adk_remove_dir") {
					removedDirs.push(String(args?.relPath));
					return true;
				}
				throw new Error(`unexpected cmd: ${cmd}`);
			}) as never,
		});

		// ZIP/XLSX/HWPX magic + invalid UTF-8 sequences (0xff, 0xfe, 0x00, 0x80, 0x9f, 0xc0)
		const binaryPayload = new Uint8Array([
			0x50, 0x4b, 0x03, 0x04, 0xff, 0xfe, 0x00, 0x80, 0x9f, 0xc0, 0x14, 0x00,
		]);
		await fs.writeBytes("naia-adk/work/report.xlsx", binaryPayload);
		expect(binStore.has("work/report.xlsx")).toBe(true);

		const readBack = await fs.readBytes!("naia-adk/work/report.xlsx");
		expect(readBack).not.toBeNull();
		expect(Array.from(readBack!)).toEqual(Array.from(binaryPayload));

		await fs.removeFile!("naia-adk/work/report.xlsx");
		expect(removedFiles).toEqual(["work/report.xlsx"]);
		expect(await fs.readBytes!("naia-adk/work/report.xlsx")).toBeNull();

		await fs.removeDir!("naia-adk/work/tmp");
		expect(removedDirs).toEqual(["work/tmp"]);
	});

	it("[C5] agent-bridge allows binary base64 & remove MAS RPCs and enforces adkPath", async () => {
		const { createAgentBridge } = await import("../web-runtime/agent-bridge");

		invokeMock.mockImplementation(
			async (cmd: string, args?: Record<string, unknown>) => {
				if (cmd === "adk_write_file_base64") return args?.relPath;
				if (cmd === "adk_read_file_base64") return "UEsDBP/+AICf";
				if (cmd === "adk_remove_file") return true;
				if (cmd === "adk_remove_dir") return true;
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

		const wRes = await sendRpc("f10-1", "adk_write_file_base64", {
			relPath: "work/slides.pptx",
			dataBase64: "UEsDBP/+AICf",
			adkPath: "/evil/escape",
		});
		expect(wRes.ok).toBe(true);
		expect(invokeMock).toHaveBeenCalledWith("adk_write_file_base64", {
			relPath: "work/slides.pptx",
			dataBase64: "UEsDBP/+AICf",
			adkPath: "/Users/test/naia-adk",
		});

		const rRes = await sendRpc("f10-2", "adk_read_file_base64", {
			relPath: "work/slides.pptx",
		});
		expect(rRes).toEqual({
			kind: "mas_adk_rpc_res",
			requestId: "f10-2",
			ok: true,
			result: "UEsDBP/+AICf",
		});

		const rmFileRes = await sendRpc("f10-3", "adk_remove_file", {
			relPath: "work/slides.pptx",
		});
		expect(rmFileRes.ok).toBe(true);

		const rmDirRes = await sendRpc("f10-4", "adk_remove_dir", {
			relPath: "work/temp",
		});
		expect(rmDirRes.ok).toBe(true);

		workerPort!.close();
	});

	it("[C5] agent-worker.ts wires base64 binary IPC and removeEntry RPCs in makeMasAdkDirectoryHandle", () => {
		const workerPath = resolve(
			__dirname,
			"../../../web-worker/agent-worker.ts",
		);
		const src = readFileSync(workerPath, "utf8");
		expect(src).toContain('"adk_read_file_base64"');
		expect(src).toContain('"adk_write_file_base64"');
		expect(src).toContain('"adk_remove_file"');
		expect(src).toContain('"adk_remove_dir"');
	});

	it("[C5] agent-bridge caches creds_update per provider and replays latest keys across restart()", async () => {
		const { createAgentBridge } = await import("../web-runtime/agent-bridge");
		const { WEB_LLM_MODEL_ID } = await import("../web-runtime/webllm-model");

		const receivedByWorker: string[][] = [];
		const workerPorts: MessagePort[] = [];

		const bridge = createAgentBridge({
			createWorker: () => {
				const bucket: string[] = [];
				receivedByWorker.push(bucket);
				return {
					postMessage(_msg: unknown, transfer?: Transferable[]) {
						const port = transfer?.[0] as MessagePort | undefined;
						if (port) {
							workerPorts.push(port);
							port.onmessage = (ev: MessageEvent) => {
								if (typeof ev.data === "string") {
									bucket.push(ev.data);
								}
							};
							port.start?.();
						}
					},
					addEventListener: vi.fn(),
					terminate: vi.fn(),
				};
			},
			emit: vi.fn(),
		});

		bridge.start({ model: null });

		const openaiOld = JSON.stringify({
			type: "creds_update",
			provider: "openai",
			apiKey: "sk-old",
		});
		const openaiNew = JSON.stringify({
			type: "creds_update",
			provider: "openai",
			apiKey: "sk-new-openai",
		});
		const anthropic = JSON.stringify({
			type: "creds_update",
			provider: "anthropic",
			apiKey: "sk-ant-123",
		});

		bridge.sendLine(openaiOld);
		bridge.sendLine(openaiNew);
		bridge.sendLine(anthropic);

		await waitFor(() => {
			expect(receivedByWorker[0]).toEqual([openaiOld, openaiNew, anthropic]);
		});

		// Restart worker -> new worker MUST receive latest cached creds_update per provider
		bridge.restart({ model: WEB_LLM_MODEL_ID });

		await waitFor(() => {
			expect(receivedByWorker[1]).toEqual([openaiNew, anthropic]);
		});

		for (const p of workerPorts) p.close();
	});

	it("[C5] KnowledgeSettingsTab compiles MAS KB in-memory via adk_read_file + write_naia_knowledge_kb without copying to knowledge/external/", async () => {
		const { KnowledgeSettingsTab } = await import(
			"../../components/KnowledgeSettingsTab"
		);
		const { createMemoryWebFs, setWebFsForTests } = await import(
			"../web-runtime/web-fs"
		);

		const sentinelWebFs = createMemoryWebFs();
		const writeSpy = vi.spyOn(sentinelWebFs, "writeBytes");
		setWebFsForTests(sentinelWebFs);

		let savedKbContent = "";
		invokeMock.mockImplementation(
			async (cmd: string, args?: Record<string, unknown>) => {
				if (cmd === "read_naia_knowledge_config") {
					return JSON.stringify({
						version: 1,
						scope: "workspace",
						sources: [{ path: "/Users/test/ExternalDocs" }],
					});
				}
				if (cmd === "read_naia_knowledge_kb") {
					return savedKbContent;
				}
				if (cmd === "knowledge_read_sources") {
					return [
						"/Users/test/ExternalDocs/architecture.md",
						"knowledge/local-guide.md",
					];
				}
				if (cmd === "adk_read_file") {
					if (args?.relPath === "/Users/test/ExternalDocs/architecture.md") {
						return "# External Architecture\n\nZero-copy MAS KB compilation.";
					}
					if (args?.relPath === "knowledge/local-guide.md") {
						return "# Local Guide\n\nStored in native ADK knowledge folder.";
					}
					return null;
				}
				if (cmd === "write_naia_knowledge_kb") {
					savedKbContent = String(args?.content ?? "");
					return `naia-settings/knowledge/${String(args?.scope)}/kb.json`;
				}
				return null;
			},
		);

		render(createElement(KnowledgeSettingsTab));
		await waitFor(() =>
			expect(screen.getByTestId("knowledge-scope").textContent).toBe(
				"workspace",
			),
		);

		fireEvent.click(screen.getByTestId("knowledge-compile"));

		await waitFor(() => {
			expect(invokeMock).toHaveBeenCalledWith(
				"write_naia_knowledge_kb",
				expect.objectContaining({
					adkPath: "/Users/test/naia-adk",
					scope: "workspace",
				}),
			);
		});

		// MUST NOT copy external/source files to disk via getWebFs() or adk_write_file
		expect(writeSpy).not.toHaveBeenCalled();
		expect(invokeMock).not.toHaveBeenCalledWith(
			"adk_write_file",
			expect.anything(),
		);
		expect(invokeMock).not.toHaveBeenCalledWith(
			"adk_write_file_base64",
			expect.anything(),
		);

		const parsedKb = JSON.parse(savedKbContent) as {
			version: number;
			scope: string;
			kb: { cards: Array<{ title: string; sourceUris: string[] }> };
		};
		expect(parsedKb.version).toBe(1);
		expect(parsedKb.scope).toBe("workspace");
		expect(parsedKb.kb.cards.length).toBeGreaterThanOrEqual(2);
		const allUris = parsedKb.kb.cards.flatMap((c) => c.sourceUris);
		expect(allUris).toContain("/Users/test/ExternalDocs/architecture.md");
		expect(allUris).toContain("knowledge/local-guide.md");
		expect(allUris.some((u) => u.includes("knowledge/external"))).toBe(false);
	});

	it("[R19-H1] agent-worker routes skill_memory_search, skill_kb_compile, and skill_kb_search through MAS native IPCs when masNativeAdk is true", async () => {
		const workerSrc = readFileSync(
			resolve(__dirname, "../../../web-worker/agent-worker.ts"),
			"utf8",
		);
		expect(workerSrc).toContain("MAS_EXTRA_MEMORY_KNOWLEDGE_TOOL_NAMES");
		expect(workerSrc).toContain('"skill_memory_search"');
		expect(workerSrc).toContain('"skill_kb_compile"');
		expect(workerSrc).toContain('"skill_kb_search"');
		expect(workerSrc).toContain("MAS_MEMORY_KNOWLEDGE_TOOL_NAME_SET.has(call.name)");
		expect(workerSrc).toContain('if (call.name === "skill_memory_search")');
		expect(workerSrc).toContain('if (call.name === "skill_kb_compile")');
		expect(workerSrc).toContain('if (call.name === "skill_kb_search")');

		// Verify agent-bridge handles all MAS native RPCs required by these 3 tools
		const { createAgentBridge } = await import("../web-runtime/agent-bridge");
		invokeMock.mockImplementation(
			async (cmd: string, args?: Record<string, unknown>) => {
				expect(args?.adkPath).toBe("/Users/test/naia-adk");
				if (cmd === "memory_search_facts") {
					return [
						{
							id: "fact-1",
							namespace: args?.namespace ?? "personal",
							content: "Prefer concise status reports",
							tags: ["style"],
							updatedAt: 1700000000000,
						},
					];
				}
				if (cmd === "knowledge_read_sources") {
					return ["knowledge/guide.md"];
				}
				if (cmd === "adk_read_file") {
					if (args?.relPath === "knowledge/guide.md") {
						return "# Guide\n\nMAS native KB search and compile test.";
					}
					return null;
				}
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

		const memRes = await sendRpc("r19h1-mem", "memory_search_facts", {
			query: "status",
			limit: 10,
		});
		expect(memRes.ok).toBe(true);
		expect(Array.isArray(memRes.result)).toBe(true);

		const srcRes = await sendRpc("r19h1-src", "knowledge_read_sources", {});
		expect(srcRes.ok).toBe(true);
		expect(srcRes.result).toEqual(["knowledge/guide.md"]);

		const kbRes = await sendRpc("r19h1-kb", "write_naia_knowledge_kb", {
			scope: "workspace",
			content: JSON.stringify({ version: 1, scope: "workspace", kb: { cards: [] } }),
		});
		expect(kbRes.ok).toBe(true);
		expect(kbRes.result).toBe("naia-settings/knowledge/workspace/kb.json");
	});
});
