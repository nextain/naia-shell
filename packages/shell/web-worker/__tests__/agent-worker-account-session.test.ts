import { afterEach, describe, expect, it, vi } from "vitest";
import type { EncryptedAccountOpfsStore } from "../../src/lib/web-runtime/opfs-encrypted-store";
import type { AccountOpfsSessionManager } from "../../src/lib/web-runtime/opfs-session-key";

const startBrowserAgentMock = vi.fn((_opts?: unknown) => ({ stop: vi.fn() }));
const makeAnchoredBrowserCompactionMock = vi.fn((opts?: unknown) => ({
	__mockCompaction: true,
	opts,
	compact: vi.fn(async () => ({ recap: "", droppedCount: 0 })),
}));

vi.mock("@naia-agent/composition/browser-agent.js", () => ({
	BROWSER_READ_TOOL_NAMES: ["read_file"],
	DEFAULT_CONVERSATION_MAX_TOKENS: 64_000,
	makeAnchoredBrowserCompaction: makeAnchoredBrowserCompactionMock,
	makeBrowserReadTools: vi.fn(() => ({
		specs: () => [],
		execute: vi.fn(async () => ({ output: "" })),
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

const withWebAppToolsMock = vi.fn((base: unknown) => base);
const withWebMemoryKnowledgeToolsMock = vi.fn(
	(
		base: unknown,
		_opts?: {
			getRoot: () => Promise<unknown>;
			getEncryptedStore?: () => Promise<EncryptedAccountOpfsStore | null>;
		},
	) => base,
);
const makeOpfsCompactionStateStoreMock = vi.fn(
	(
		_getRoot: () => Promise<unknown>,
		_opts?: {
			getEncryptedStore?: () => Promise<EncryptedAccountOpfsStore | null>;
		},
	) => ({
		loadState: vi.fn(async () => undefined),
		saveState: vi.fn(async () => {}),
	}),
);

let nextOpenStore: EncryptedAccountOpfsStore | null = null;
let openAccountStoreError: Error | null = null;
let wipeAccountResult = true;

const openAccountStoreMock = vi.fn(
	async (
		_accountId: string | null | undefined,
		_secret: string,
	): Promise<EncryptedAccountOpfsStore> => {
		if (openAccountStoreError) {
			throw openAccountStoreError;
		}
		if (!nextOpenStore) {
			throw new Error("test store not configured");
		}
		return nextOpenStore;
	},
);
const lockAccountMock = vi.fn(async (_accountId?: string | null) => {});
const lockAllMock = vi.fn(() => {});
const wipeAccountMock = vi.fn(async (_accountId?: string | null) => {
	return wipeAccountResult;
});

const makeAccountOpfsSessionManagerMock = vi.fn(
	(_opts: {
		getRoot: () => Promise<FileSystemDirectoryHandle>;
		autoMigratePlaintext?: boolean;
	}): AccountOpfsSessionManager => ({
		openAccountStore: openAccountStoreMock,
		lockAccount: lockAccountMock,
		lockAll: lockAllMock,
		wipeAccount: wipeAccountMock,
	}),
);

vi.mock("../web-app-tools", () => ({
	WEB_APP_TOOL_NAMES: ["get_time"],
	WEB_TIME_TOOL_NAME: "get_time",
	makeWebTimeExecutor: vi.fn(() => ({
		specs: () => [],
		execute: vi.fn(async () => ({ output: "" })),
	})),
	withWebAppTools: withWebAppToolsMock,
}));

vi.mock("../web-memory-knowledge-tools", () => ({
	WEB_MEMORY_KNOWLEDGE_TOOL_NAMES: [
		"skill_memory_recall",
		"skill_memory_save",
		"skill_knowledge_search",
		"skill_knowledge_ask",
		"skill_knowledge_scope",
		"skill_knowledge_graph",
		"skill_knowledge_store",
	],
	withWebMemoryKnowledgeTools: withWebMemoryKnowledgeToolsMock,
}));

vi.mock("../opfs-compaction-state", () => ({
	makeOpfsCompactionStateStore: makeOpfsCompactionStateStoreMock,
}));

vi.mock("../../src/lib/web-runtime/opfs-session-key", () => ({
	makeAccountOpfsSessionManager: makeAccountOpfsSessionManagerMock,
}));

function makeFakeEncryptedStore(tag: string): EncryptedAccountOpfsStore {
	return {
		scopeKey: `acct_${tag}`,
		writeBytes: vi.fn(async () => {}),
		writeText: vi.fn(async () => {}),
		readBytes: vi.fn(async () => null),
		readText: vi.fn(async () => null),
		exists: vi.fn(async () => false),
		deleteFile: vi.fn(async () => false),
		clearAccount: vi.fn(async () => true),
	} as unknown as EncryptedAccountOpfsStore;
}

async function waitForPostedMessage(
	postMessageSpy: ReturnType<typeof vi.fn>,
	predicate: (msg: Record<string, unknown>) => boolean,
	timeoutMs = 1_000,
): Promise<Record<string, unknown>> {
	const start = Date.now();
	while (Date.now() - start < timeoutMs) {
		for (const call of postMessageSpy.mock.calls) {
			const msg = call[0];
			if (msg && typeof msg === "object" && predicate(msg as Record<string, unknown>)) {
				return msg as Record<string, unknown>;
			}
		}
		await new Promise((r) => setTimeout(r, 5));
	}
	throw new Error(
		`Timed out waiting for worker message. Posted: ${JSON.stringify(postMessageSpy.mock.calls.map((c) => c[0]))}`,
	);
}

async function bootAgentWorker(kioskDemo: "0" | "1") {
	vi.resetModules();
	startBrowserAgentMock.mockClear();
	makeAnchoredBrowserCompactionMock.mockClear();
	withWebAppToolsMock.mockClear();
	withWebMemoryKnowledgeToolsMock.mockClear();
	makeOpfsCompactionStateStoreMock.mockClear();
	makeAccountOpfsSessionManagerMock.mockClear();
	openAccountStoreMock.mockClear();
	lockAccountMock.mockClear();
	lockAllMock.mockClear();
	wipeAccountMock.mockClear();
	nextOpenStore = makeFakeEncryptedStore("default");
	openAccountStoreError = null;
	wipeAccountResult = true;

	const outer = new MessageChannel();
	const inner = new MessageChannel();
	const postMessageSpy = vi.fn();
	const worker = Object.assign(new EventTarget(), {
		postMessage: postMessageSpy,
	});
	const notFound = async () => {
		throw new DOMException("missing", "NotFoundError");
	};

	vi.stubEnv("MODE", "web");
	vi.stubEnv("VITE_NAIA_KIOSK_DEMO", kioskDemo);
	vi.stubGlobal("self", worker);
	vi.stubGlobal(
		"MessageChannel",
		function () {
			return inner;
		},
	);
	vi.stubGlobal("navigator", {
		storage: {
			getDirectory: vi.fn(async () => ({
				getDirectoryHandle: notFound,
				getFileHandle: notFound,
			})),
		},
	});

	await import("../agent-worker");
	worker.dispatchEvent(
		new MessageEvent("message", {
			data: { kind: "naia-agent-connect", model: null },
			ports: [outer.port1],
		}),
	);

	return {
		worker,
		postMessageSpy,
		cleanup() {
			outer.port1.close();
			outer.port2.close();
			inner.port1.close();
			inner.port2.close();
		},
	};
}

describe("agent-worker naia-agent-account-session control", () => {
	afterEach(() => {
		vi.unstubAllGlobals();
		vi.unstubAllEnvs();
	});

	it("opens an account session and exposes the active encrypted store to compaction and memory/knowledge tools", async () => {
		const env = await bootAgentWorker("0");
		try {
			expect(makeAccountOpfsSessionManagerMock).toHaveBeenCalledTimes(1);
			expect(makeAccountOpfsSessionManagerMock.mock.calls[0]?.[0]).toMatchObject({
				autoMigratePlaintext: true,
			});

			const compactionGetStore =
				makeOpfsCompactionStateStoreMock.mock.calls[0]?.[1]?.getEncryptedStore;
			const memoryGetStore =
				withWebMemoryKnowledgeToolsMock.mock.calls[0]?.[1]?.getEncryptedStore;
			expect(typeof compactionGetStore).toBe("function");
			expect(typeof memoryGetStore).toBe("function");

			// Before open, getEncryptedStore returns null (100% backward compatible).
			await expect(compactionGetStore!()).resolves.toBeNull();
			await expect(memoryGetStore!()).resolves.toBeNull();

			const aliceStore = makeFakeEncryptedStore("alice");
			nextOpenStore = aliceStore;

			env.worker.dispatchEvent(
				new MessageEvent("message", {
					data: {
						kind: "naia-agent-account-session",
						action: "open",
						accountId: "alice@example.com",
						secret: "alice-secret-pass-01",
						requestId: "req-open-1",
					},
				}),
			);

			const reply = await waitForPostedMessage(
				env.postMessageSpy,
				(m) => m.kind === "account-session-ready" && m.requestId === "req-open-1",
			);
			expect(reply).toEqual({
				kind: "account-session-ready",
				action: "open",
				requestId: "req-open-1",
				ok: true,
			});
			expect(openAccountStoreMock).toHaveBeenCalledWith(
				"alice@example.com",
				"alice-secret-pass-01",
			);

			await expect(compactionGetStore!()).resolves.toBe(aliceStore);
			await expect(memoryGetStore!()).resolves.toBe(aliceStore);
		} finally {
			env.cleanup();
		}
	});

	it("locks an account (or all accounts) and resets getEncryptedStore() back to null", async () => {
		const env = await bootAgentWorker("0");
		try {
			const compactionGetStore =
				makeOpfsCompactionStateStoreMock.mock.calls[0]?.[1]?.getEncryptedStore;
			const memoryGetStore =
				withWebMemoryKnowledgeToolsMock.mock.calls[0]?.[1]?.getEncryptedStore;
			const aliceStore = makeFakeEncryptedStore("alice");
			nextOpenStore = aliceStore;

			env.worker.dispatchEvent(
				new MessageEvent("message", {
					data: {
						kind: "naia-agent-account-session",
						action: "open",
						accountId: "alice@example.com",
						secret: "alice-secret-pass-02",
						requestId: "req-open-2",
					},
				}),
			);
			await waitForPostedMessage(
				env.postMessageSpy,
				(m) => m.kind === "account-session-ready" && m.requestId === "req-open-2",
			);
			await expect(compactionGetStore!()).resolves.toBe(aliceStore);

			// Lock specific account.
			env.worker.dispatchEvent(
				new MessageEvent("message", {
					data: {
						kind: "naia-agent-account-session",
						action: "lock",
						accountId: "alice@example.com",
						requestId: "req-lock-1",
					},
				}),
			);
			const lockReply = await waitForPostedMessage(
				env.postMessageSpy,
				(m) => m.kind === "account-session-ready" && m.requestId === "req-lock-1",
			);
			expect(lockReply).toEqual({
				kind: "account-session-ready",
				action: "lock",
				requestId: "req-lock-1",
				ok: true,
			});
			expect(lockAccountMock).toHaveBeenCalledWith("alice@example.com");
			await expect(compactionGetStore!()).resolves.toBeNull();
			await expect(memoryGetStore!()).resolves.toBeNull();

			// Re-open, then lockAll (no accountId).
			env.worker.dispatchEvent(
				new MessageEvent("message", {
					data: {
						kind: "naia-agent-account-session",
						action: "open",
						accountId: "alice@example.com",
						secret: "alice-secret-pass-02",
						requestId: "req-open-3",
					},
				}),
			);
			await waitForPostedMessage(
				env.postMessageSpy,
				(m) => m.kind === "account-session-ready" && m.requestId === "req-open-3",
			);

			env.worker.dispatchEvent(
				new MessageEvent("message", {
					data: {
						kind: "naia-agent-account-session",
						action: "lock",
						requestId: "req-lock-all",
					},
				}),
			);
			const lockAllReply = await waitForPostedMessage(
				env.postMessageSpy,
				(m) => m.kind === "account-session-ready" && m.requestId === "req-lock-all",
			);
			expect(lockAllReply).toEqual({
				kind: "account-session-ready",
				action: "lock",
				requestId: "req-lock-all",
				ok: true,
			});
			expect(lockAllMock).toHaveBeenCalledTimes(1);
			await expect(compactionGetStore!()).resolves.toBeNull();
			await expect(memoryGetStore!()).resolves.toBeNull();
		} finally {
			env.cleanup();
		}
	});

	it("wipes an account, resets active store to null, and responds with wiped: true", async () => {
		const env = await bootAgentWorker("0");
		try {
			const compactionGetStore =
				makeOpfsCompactionStateStoreMock.mock.calls[0]?.[1]?.getEncryptedStore;
			const aliceStore = makeFakeEncryptedStore("alice");
			nextOpenStore = aliceStore;
			wipeAccountResult = true;

			env.worker.dispatchEvent(
				new MessageEvent("message", {
					data: {
						kind: "naia-agent-account-session",
						action: "open",
						accountId: "alice@example.com",
						secret: "alice-secret-pass-03",
						requestId: "req-open-wipe",
					},
				}),
			);
			await waitForPostedMessage(
				env.postMessageSpy,
				(m) => m.kind === "account-session-ready" && m.requestId === "req-open-wipe",
			);

			env.worker.dispatchEvent(
				new MessageEvent("message", {
					data: {
						kind: "naia-agent-account-session",
						action: "wipe",
						accountId: "alice@example.com",
						requestId: "req-wipe-1",
					},
				}),
			);
			const wipeReply = await waitForPostedMessage(
				env.postMessageSpy,
				(m) => m.kind === "account-session-ready" && m.requestId === "req-wipe-1",
			);
			expect(wipeReply).toEqual({
				kind: "account-session-ready",
				action: "wipe",
				requestId: "req-wipe-1",
				ok: true,
				wiped: true,
			});
			expect(wipeAccountMock).toHaveBeenCalledWith("alice@example.com");
			await expect(compactionGetStore!()).resolves.toBeNull();
		} finally {
			env.cleanup();
		}
	});

	it("blocks naia-agent-account-session with ok: false in kiosk demo mode", async () => {
		const env = await bootAgentWorker("1");
		try {
			expect(makeAccountOpfsSessionManagerMock).not.toHaveBeenCalled();

			const kioskSecret = "KIOSK-SUPER-SECRET-NEVER-LEAK";
			env.worker.dispatchEvent(
				new MessageEvent("message", {
					data: {
						kind: "naia-agent-account-session",
						action: "open",
						accountId: "alice@example.com",
						secret: kioskSecret,
						requestId: "req-kiosk-1",
					},
				}),
			);
			const reply = await waitForPostedMessage(
				env.postMessageSpy,
				(m) => m.kind === "account-session-ready" && m.requestId === "req-kiosk-1",
			);
			expect(reply).toEqual({
				kind: "account-session-ready",
				action: "open",
				requestId: "req-kiosk-1",
				ok: false,
			});
			expect(openAccountStoreMock).not.toHaveBeenCalled();

			const serializedAll = JSON.stringify(
				env.postMessageSpy.mock.calls.map((c) => c[0]),
			);
			expect(serializedAll).not.toContain(kioskSecret);
		} finally {
			env.cleanup();
		}
	});

	it("never exposes secret plaintext in responses or diagnostic logs when open fails", async () => {
		const env = await bootAgentWorker("0");
		try {
			const compactionGetStore =
				makeOpfsCompactionStateStoreMock.mock.calls[0]?.[1]?.getEncryptedStore;
			const secretValue = "ULTRA-SENSITIVE-SECRET-998877";
			openAccountStoreError = new Error(
				`PBKDF2 failed for secret=${secretValue}`,
			);

			env.worker.dispatchEvent(
				new MessageEvent("message", {
					data: {
						kind: "naia-agent-account-session",
						action: "open",
						accountId: "alice@example.com",
						secret: secretValue,
						requestId: "req-err-1",
					},
				}),
			);

			const reply = await waitForPostedMessage(
				env.postMessageSpy,
				(m) => m.kind === "account-session-ready" && m.requestId === "req-err-1",
			);
			expect(reply).toEqual({
				kind: "account-session-ready",
				action: "open",
				requestId: "req-err-1",
				ok: false,
			});
			await expect(compactionGetStore!()).resolves.toBeNull();

			const serializedAll = JSON.stringify(
				env.postMessageSpy.mock.calls.map((c) => c[0]),
			);
			expect(serializedAll).not.toContain(secretValue);
		} finally {
			env.cleanup();
		}
	});
});

describe("createAgentWorker account session control methods", () => {
	afterEach(() => {
		vi.unstubAllGlobals();
	});

	it("exposes openAccountSession, lockAccountSession, and wipeAccountSession on the returned Worker handle", async () => {
		const posted: unknown[] = [];

		class FakeWorker extends EventTarget {
			postMessage(msg: unknown) {
				posted.push(msg);
				const data = msg as {
					kind?: string;
					action?: string;
					requestId?: string;
				};
				if (data?.kind === "naia-agent-account-session") {
					queueMicrotask(() => {
						this.dispatchEvent(
							new MessageEvent("message", {
								data: {
									kind: "account-session-ready",
									action: data.action,
									requestId: data.requestId,
									ok: true,
									...(data.action === "wipe" ? { wiped: true } : {}),
								},
							}),
						);
					});
				}
			}
			terminate() {}
		}

		vi.stubGlobal("Worker", FakeWorker);
		const { createAgentWorker } = await import("../create-agent-worker");
		const handle = createAgentWorker();

		expect(handle).toBeInstanceOf(FakeWorker);
		expect(typeof handle.openAccountSession).toBe("function");
		expect(typeof handle.lockAccountSession).toBe("function");
		expect(typeof handle.wipeAccountSession).toBe("function");

		const openRes = await handle.openAccountSession(
			"alice@example.com",
			"pw-123",
		);
		expect(openRes.ok).toBe(true);
		expect(openRes.action).toBe("open");
		expect(posted[0]).toMatchObject({
			kind: "naia-agent-account-session",
			action: "open",
			accountId: "alice@example.com",
			secret: "pw-123",
		});

		const lockOneRes = await handle.lockAccountSession("alice@example.com");
		expect(lockOneRes.ok).toBe(true);
		expect(lockOneRes.action).toBe("lock");
		expect(posted[1]).toMatchObject({
			kind: "naia-agent-account-session",
			action: "lock",
			accountId: "alice@example.com",
		});

		const lockAllRes = await handle.lockAccountSession();
		expect(lockAllRes.ok).toBe(true);
		expect(lockAllRes.action).toBe("lock");
		expect(posted[2]).toMatchObject({
			kind: "naia-agent-account-session",
			action: "lock",
		});
		expect((posted[2] as Record<string, unknown>).accountId).toBeUndefined();

		const wipeRes = await handle.wipeAccountSession("alice@example.com");
		expect(wipeRes.ok).toBe(true);
		expect(wipeRes.action).toBe("wipe");
		expect(wipeRes.wiped).toBe(true);
		expect(posted[3]).toMatchObject({
			kind: "naia-agent-account-session",
			action: "wipe",
			accountId: "alice@example.com",
		});
	});
});
