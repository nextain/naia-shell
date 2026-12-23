import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createFileMemoryStore, createTurnMemoryHooks, type MemoryStoreLike } from "../src/hooks.js";
import { LeaseManager } from "../src/lease.js";
import { createBridgeServer } from "../src/server.js";

const tempDirs: string[] = [];

async function makeTempDir(): Promise<string> {
	const dir = await fs.mkdtemp(path.join(os.tmpdir(), "naia-bridge-hl-"));
	tempDirs.push(dir);
	return dir;
}

afterEach(async () => {
	while (tempDirs.length > 0) {
		const dir = tempDirs.pop();
		if (dir) {
			await fs.rm(dir, { recursive: true, force: true });
		}
	}
});

function createInMemoryStore(): MemoryStoreLike & {
	records: Array<{ namespace: string; content: string; sourcePath?: string }>;
} {
	const records: Array<{ namespace: string; content: string; sourcePath?: string }> = [];
	return {
		records,
		async saveMemory(input) {
			const record = {
				id: `mem-${records.length + 1}`,
				namespace: input.namespace ?? "personal",
				content: input.content,
				sourcePath: input.sourcePath,
				tags: input.tags ?? [],
				createdAt: Date.now(),
				updatedAt: Date.now(),
			};
			records.push({
				namespace: record.namespace,
				content: record.content,
				sourcePath: record.sourcePath,
			});
			return record;
		},
		async searchMemory(input) {
			const q = input.query.toLowerCase();
			return records
				.filter((r) => !input.namespace || r.namespace === input.namespace)
				.filter((r) => r.content.toLowerCase().includes(q) || q.length > 0)
				.slice(0, input.limit ?? 5)
				.map((r, idx) => ({
					id: `mem-${idx + 1}`,
					namespace: r.namespace,
					content: r.content,
					sourcePath: r.sourcePath,
					tags: [],
					createdAt: Date.now(),
					updatedAt: Date.now(),
					score: 1,
				}));
		},
	};
}

describe("TurnMemoryHooks (PRD §5.1)", () => {
	it("beforeTurn injects [naia-memory] context into leading system message within maxInjectChars", async () => {
		const memStore = createInMemoryStore();
		await memStore.saveMemory({
			namespace: "org:nextain",
			content: `Decision: ${"A".repeat(400)}`,
		});
		await memStore.saveMemory({
			namespace: "org:nextain",
			content: `Preference: ${"B".repeat(400)}`,
		});

		const hooks = createTurnMemoryHooks({
			memoryStore: memStore,
			maxInjectChars: 220,
			defaultNamespace: "org:nextain",
		});

		const result = await hooks.beforeTurn({
			messages: [{ role: "user", content: "What was our decision?" }],
		});

		expect(result.messages[0].role).toBe("system");
		expect(result.messages[0].content).toContain("[naia-memory]");
		expect(result.messages[0].content.length).toBeLessThanOrEqual(220);
		expect(result.messages[1]).toEqual({ role: "user", content: "What was our decision?" });
	});

	it("afterTurn masks secrets and forces personal namespace for data-private/ sources", async () => {
		const memStore = createInMemoryStore();
		const hooks = createTurnMemoryHooks({
			memoryStore: memStore,
			defaultNamespace: "org:nextain",
		});

		const fakeSecret = `${"sk"}-liveFakeSecret999988887777`;
		await hooks.afterTurn({
			userText: "결정: 개인 메모 정리",
			assistantText: `약속: 토큰 ${fakeSecret} 은 저장하지 않습니다.`,
			namespace: "org:nextain",
			sourcePath: "/home/user/luke-adk/data-private/finance.md",
		});

		expect(memStore.records).toHaveLength(1);
		expect(memStore.records[0].namespace).toBe("personal");
		expect(memStore.records[0].content).not.toContain("liveFakeSecret");
		expect(memStore.records[0].content).toContain("[REDACTED]");
	});

	it("afterTurn skips model-identity Q&A (Korean and English) while still saving explicit user preferences", async () => {
		const memStore = createInMemoryStore();
		const hooks = createTurnMemoryHooks({
			memoryStore: memStore,
			defaultNamespace: "personal",
		});

		const koSkipped = await hooks.afterTurn({
			userText: "넌 무슨 모델이야 ?",
			assistantText: "저는 **Qwen**입니다. 알리바바 그룹에서 개발한 대규모 언어 모델이에요.",
		});
		expect(koSkipped).toBeNull();
		expect(memStore.records).toHaveLength(0);

		const enSkipped = await hooks.afterTurn({
			userText: "What model are you?",
			assistantText: "I am Qwen, a large language model created by Alibaba.",
		});
		expect(enSkipped).toBeNull();
		expect(memStore.records).toHaveLength(0);

		const saved = await hooks.afterTurn({
			userText: "앞으로 한국어로 답해줘. 선호: 간결한 답변",
			assistantText: "네, 앞으로 간결하게 한국어로 답변하겠습니다.",
		});
		expect(saved).not.toBeNull();
		expect(memStore.records).toHaveLength(1);
		expect(memStore.records[0].content).toContain("선호: 간결한 답변");
	});

	it("beforeTurn filters out legacy poisoned auto-turn model-identity records from memory/personal.json while preserving legitimate memories", async () => {
		const stateDir = await makeTempDir();
		const fileStore = createFileMemoryStore({ stateDir, defaultNamespace: "personal" });

		await fileStore.saveMemory({
			namespace: "personal",
			content: "Q: 넌 무슨 모델이야 ? / A: 저는 **Qwen**입니다. 알리바바 그룹에서 개발한 대규모 언어 모델이에요.",
			tags: ["auto-turn"],
		});
		await fileStore.saveMemory({
			namespace: "personal",
			content: "선호: 간결한 답변",
			tags: ["auto-turn"],
		});

		const hooks = createTurnMemoryHooks({
			memoryStore: fileStore,
			defaultNamespace: "personal",
		});

		const result = await hooks.beforeTurn({
			messages: [{ role: "user", content: "넌 무슨 모델이야? 간결한 답변 부탁해" }],
		});

		expect(result.injectedBlock).not.toBeNull();
		expect(result.injectedBlock).toContain("[naia-memory]");
		expect(result.injectedBlock).toContain("선호: 간결한 답변");
		expect(result.injectedBlock).not.toContain("Qwen");
		expect(result.injectedBlock).not.toContain("알리바바");
	});
});

describe("LeaseManager (PRD §6.2 D2 A안)", () => {
	it("enforces single-active ownership, 5m TTL expiry takeover, explicit release takeover, and 0o600 persistence", async () => {
		const stateDir = await makeTempDir();
		let nowMs = 1_700_000_000_000;
		const leaseMgr = await LeaseManager.create({ stateDir, now: () => nowMs });

		// Local PC acquires lease
		const localAcq = await leaseMgr.acquireLease({
			ownerId: "local-pc-alpha",
			role: "local",
		});
		expect(localAcq.acquired).toBe(true);
		expect(localAcq.mode).toBe("active");

		// File mode 0o600
		const stat = await fs.stat(path.join(stateDir, "alpha-lease.json"));
		expect(stat.mode & 0o777).toBe(0o600);

		// Server alpha tries to acquire -> rejected (standby)
		const serverTry = await leaseMgr.acquireLease({
			ownerId: "server-alpha",
			role: "server",
		});
		expect(serverTry.acquired).toBe(false);
		expect(serverTry.mode).toBe("standby");
		expect(serverTry.holder?.ownerId).toBe("local-pc-alpha");

		// Status check for server-alpha -> standby
		const serverStatus = leaseMgr.getLeaseStatus({ selfOwnerId: "server-alpha" });
		expect(serverStatus.mode).toBe("standby");
		expect(serverStatus.expired).toBe(false);

		// Advance clock past default 5-minute TTL (300_000ms)
		nowMs += 300_001;
		const statusAfterExpiry = leaseMgr.getLeaseStatus({ selfOwnerId: "server-alpha" });
		expect(statusAfterExpiry.expired).toBe(true);
		expect(statusAfterExpiry.mode).toBe("active");

		// Server alpha automatically takes over
		const serverTakeover = await leaseMgr.acquireLease({
			ownerId: "server-alpha",
			role: "server",
		});
		expect(serverTakeover.acquired).toBe(true);
		expect(serverTakeover.mode).toBe("active");

		// Explicit release allows immediate takeover by local PC
		const rel = await leaseMgr.releaseLease({ ownerId: "server-alpha" });
		expect(rel.released).toBe(true);

		const localReacq = await leaseMgr.acquireLease({
			ownerId: "local-pc-alpha",
			role: "local",
		});
		expect(localReacq.acquired).toBe(true);
		expect(localReacq.mode).toBe("active");
	});
});

describe("BridgeServer /v1/lease/* HTTP routes & auth/Origin guards", () => {
	it("requires Bearer auth and Host/Origin guards, and returns 200/409 for lease lifecycle", async () => {
		const stateDir = await makeTempDir();
		let nowMs = 1_700_000_000_000;
		const leaseManager = await LeaseManager.create({ stateDir, now: () => nowMs });
		const handle = await createBridgeServer({
			host: "127.0.0.1",
			port: 0,
			stateDir,
			leaseManager,
			now: () => nowMs,
		});

		try {
			const baseUrl = `http://127.0.0.1:${handle.port}`;

			// 1. Unauthenticated request -> 401
			const unauth = await fetch(`${baseUrl}/v1/lease?ownerId=local-pc`);
			expect(unauth.status).toBe(401);

			// 2. Forbidden origin -> 403
			const badOrigin = await fetch(`${baseUrl}/v1/lease?ownerId=local-pc`, {
				headers: { Origin: "http://localhost.evil.com" },
			});
			expect(badOrigin.status).toBe(403);

			// 3. Pair and get Bearer token
			const pairRes = await fetch(`${baseUrl}/v1/pair/exchange`, {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ code: handle.pairingCode }),
			});
			expect(pairRes.status).toBe(200);
			const { token } = (await pairRes.json()) as { token: string };
			const authHeaders = {
				"Content-Type": "application/json",
				Authorization: `Bearer ${token}`,
				Origin: "https://www.naia.land",
			};

			// 4. Local acquires -> 200
			const acq1 = await fetch(`${baseUrl}/v1/lease/acquire`, {
				method: "POST",
				headers: authHeaders,
				body: JSON.stringify({ ownerId: "local-pc", role: "local" }),
			});
			expect(acq1.status).toBe(200);

			// 5. Server acquire while local active -> 409
			const acq2 = await fetch(`${baseUrl}/v1/lease/acquire`, {
				method: "POST",
				headers: authHeaders,
				body: JSON.stringify({ ownerId: "server-alpha", role: "server" }),
			});
			expect(acq2.status).toBe(409);

			// 6. Local renew -> 200; server renew -> 409
			const renewLocal = await fetch(`${baseUrl}/v1/lease/renew`, {
				method: "POST",
				headers: authHeaders,
				body: JSON.stringify({ ownerId: "local-pc" }),
			});
			expect(renewLocal.status).toBe(200);

			const renewServer = await fetch(`${baseUrl}/v1/lease/renew`, {
				method: "POST",
				headers: authHeaders,
				body: JSON.stringify({ ownerId: "server-alpha" }),
			});
			expect(renewServer.status).toBe(409);

			// 7. GET /v1/lease?ownerId=server-alpha -> standby
			const getStatus = await fetch(`${baseUrl}/v1/lease?ownerId=server-alpha`, {
				headers: { Authorization: `Bearer ${token}` },
			});
			expect(getStatus.status).toBe(200);
			const statusJson = (await getStatus.json()) as { mode: string };
			expect(statusJson.mode).toBe("standby");

			// 8. Local release -> 200; server acquire -> 200
			const relLocal = await fetch(`${baseUrl}/v1/lease/release`, {
				method: "POST",
				headers: authHeaders,
				body: JSON.stringify({ ownerId: "local-pc" }),
			});
			expect(relLocal.status).toBe(200);

			const acq3 = await fetch(`${baseUrl}/v1/lease/acquire`, {
				method: "POST",
				headers: authHeaders,
				body: JSON.stringify({ ownerId: "server-alpha", role: "server" }),
			});
			expect(acq3.status).toBe(200);
		} finally {
			await handle.close();
		}
	});

	it("POST /v1/chat/stream isolates turnHooks failures without breaking SSE stream and logs errors", async () => {
		const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
		const stateDir = await makeTempDir();
		const handle = await createBridgeServer({
			host: "127.0.0.1",
			port: 0,
			stateDir,
			turnHooks: {
				async beforeTurn() {
					throw new Error("simulated pre-turn hook failure");
				},
				async afterTurn() {
					throw new Error("simulated post-turn hook failure");
				},
			},
			fetchImpl: async () =>
				new Response(
					'data: {"choices":[{"delta":{"content":"hello-safe"}}]}\n\ndata: [DONE]\n\n',
					{ status: 200, headers: { "Content-Type": "text/event-stream" } },
				),
		});

		try {
			const baseUrl = `http://127.0.0.1:${handle.port}`;
			const pairRes = await fetch(`${baseUrl}/v1/pair/exchange`, {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ code: handle.pairingCode }),
			});
			const { token } = (await pairRes.json()) as { token: string };

			const streamRes = await fetch(`${baseUrl}/v1/chat/stream`, {
				method: "POST",
				headers: {
					"Content-Type": "application/json",
					Authorization: `Bearer ${token}`,
				},
				body: JSON.stringify({
					adapter: "local-openai",
					endpoint: "http://127.0.0.1:11434",
					model: "llama3",
					messages: [{ role: "user", content: "hi" }],
				}),
			});
			expect(streamRes.status).toBe(200);
			const text = await streamRes.text();
			expect(text).toContain("hello-safe");
			expect(text).toContain("event: done");

			await new Promise((r) => setTimeout(r, 20));
			const hookErrorCalls = errorSpy.mock.calls.filter(
				(args) => args[0] === "[naia-bridge] turnHook failed:",
			);
			expect(hookErrorCalls.length).toBeGreaterThanOrEqual(2);
		} finally {
			errorSpy.mockRestore();
			await handle.close();
		}
	});
});
