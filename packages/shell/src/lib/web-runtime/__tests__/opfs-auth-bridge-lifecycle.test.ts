// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	type WorkerLike,
	createAgentBridge,
	lockAgentWorkerAccountSession,
	resetAgentWorkerAccountSessionForTests,
	syncAgentWorkerAccountSession,
	wipeAgentWorkerAccountSession,
} from "../agent-bridge";
import {
	dispatchOpfsAccountSessionLock,
	dispatchOpfsAccountSessionSync,
	registerOpfsAccountSessionHandler,
} from "../opfs-account-session-bus";
import {
	WEB_REMOTE_KEY_STORAGE_KEY,
	WEB_REMOTE_USER_ID_STORAGE_KEY,
	completeWebNaiaLogin,
	logoutWebSession,
	resetPortalSyncGuardForTests,
	syncWebAuthFromPortalSession,
} from "../web-auth";
import { resetWebModelStatusForTests } from "../web-model-status";

class FakeAccountSessionWorker implements WorkerLike {
	posted: { message: unknown; transfer?: Transferable[] }[] = [];
	listeners: Record<string, ((ev: unknown) => void)[]> = {};
	terminated = false;

	openAccountSession = vi.fn(
		async (_accountId: string, _secret: string) => ({
			kind: "account-session-ready" as const,
			action: "open" as const,
			ok: true,
		}),
	);

	lockAccountSession = vi.fn(async (_accountId?: string) => ({
		kind: "account-session-ready" as const,
		action: "lock" as const,
		ok: true,
	}));

	wipeAccountSession = vi.fn(async (_accountId: string) => ({
		kind: "account-session-ready" as const,
		action: "wipe" as const,
		ok: true,
		wiped: true,
	}));

	terminate(): void {
		this.terminated = true;
	}

	postMessage(message: unknown, transfer?: Transferable[]): void {
		this.posted.push({ message, transfer });
	}

	addEventListener(type: string, listener: (ev: unknown) => void): void {
		if (!this.listeners[type]) {
			this.listeners[type] = [];
		}
		this.listeners[type].push(listener);
	}
}

describe("opfs auth <-> agent-bridge account session lifecycle", () => {
	beforeEach(() => {
		localStorage.clear();
		sessionStorage.clear();
		resetWebModelStatusForTests();
		resetPortalSyncGuardForTests();
		resetAgentWorkerAccountSessionForTests();
		vi.unstubAllEnvs();
	});

	afterEach(() => {
		resetAgentWorkerAccountSessionForTests();
		resetPortalSyncGuardForTests();
		localStorage.clear();
		sessionStorage.clear();
		vi.unstubAllEnvs();
		vi.restoreAllMocks();
	});

	it("calls worker.openAccountSession immediately when a worker is already active", async () => {
		const worker = new FakeAccountSessionWorker();
		const bridge = createAgentBridge({
			createWorker: () => worker,
			emit: () => {},
		});
		bridge.start({ model: null });

		await syncAgentWorkerAccountSession(
			"alice@example.com",
			"gw-live-secret-alice-12345",
		);

		expect(worker.openAccountSession).toHaveBeenCalledTimes(1);
		expect(worker.openAccountSession).toHaveBeenCalledWith(
			"alice@example.com",
			"gw-live-secret-alice-12345",
		);
	});

	it("automatically replays pending account session when worker starts lazily after sync", async () => {
		const worker = new FakeAccountSessionWorker();
		const bridge = createAgentBridge({
			createWorker: () => worker,
			emit: () => {},
		});

		await syncAgentWorkerAccountSession(
			"alice@example.com",
			"gw-lazy-secret-alice-67890",
		);
		expect(worker.openAccountSession).not.toHaveBeenCalled();

		bridge.start({ model: null });
		await Promise.resolve();

		expect(worker.openAccountSession).toHaveBeenCalledTimes(1);
		expect(worker.openAccountSession).toHaveBeenCalledWith(
			"alice@example.com",
			"gw-lazy-secret-alice-67890",
		);
	});

	it("wires completeWebNaiaLogin to syncAccountSession (excluding kiosk) and logoutWebSession to lockAccountSession + clear pending", async () => {
		vi.stubGlobal(
			"fetch",
			vi.fn(async () => new Response(JSON.stringify({ models: [] }), { status: 200 })),
		);

		const workers: FakeAccountSessionWorker[] = [];
		const bridge1 = createAgentBridge({
			createWorker: () => {
				const w = new FakeAccountSessionWorker();
				workers.push(w);
				return w;
			},
			emit: () => {},
		});
		bridge1.start({ model: null });

		await completeWebNaiaLogin("gw-valid-auth-key-alice-0001", "user-alice-1");
		expect(workers[0].openAccountSession).toHaveBeenCalledWith(
			"user-alice-1",
			"gw-valid-auth-key-alice-0001",
		);

		// Synchronous void signature preserved
		const logoutReturn = logoutWebSession();
		expect(logoutReturn).toBeUndefined();
		expect(workers[0].lockAccountSession).toHaveBeenCalledTimes(1);

		// Starting a new worker after logout must NOT re-inject the old account session
		const bridge2 = createAgentBridge({
			createWorker: () => {
				const w = new FakeAccountSessionWorker();
				workers.push(w);
				return w;
			},
			emit: () => {},
		});
		bridge2.start({ model: null });
		await Promise.resolve();
		expect(workers[1].openAccountSession).not.toHaveBeenCalled();

		// Kiosk demo mode must NOT sync account session
		vi.stubEnv("MODE", "web");
		vi.stubEnv("VITE_NAIA_KIOSK_DEMO", "1");
		await completeWebNaiaLogin("gw-valid-kiosk-key-0002", "user-kiosk-2");
		expect(workers[1].openAccountSession).not.toHaveBeenCalled();
	});

	it("calls worker.wipeAccountSession, returns wiped boolean, clears matching pending session, and returns false without active worker", async () => {
		// No active worker yet -> returns false and clears matching pending session
		await syncAgentWorkerAccountSession(
			"alice@example.com",
			"gw-wipe-secret-11111",
		);
		const wipedWithoutWorker =
			await wipeAgentWorkerAccountSession("alice@example.com");
		expect(wipedWithoutWorker).toBe(false);

		const worker = new FakeAccountSessionWorker();
		const bridge = createAgentBridge({
			createWorker: () => worker,
			emit: () => {},
		});
		bridge.start({ model: null });
		await Promise.resolve();
		expect(worker.openAccountSession).not.toHaveBeenCalled();

		// Active worker -> delegates wipeAccountSession and returns true
		const wiped = await wipeAgentWorkerAccountSession("alice@example.com");
		expect(wiped).toBe(true);
		expect(worker.wipeAccountSession).toHaveBeenCalledTimes(1);
		expect(worker.wipeAccountSession).toHaveBeenCalledWith("alice@example.com");
	});

	it("never writes the raw secret to localStorage or sessionStorage and handles worker errors best-effort", async () => {
		const rawSecret = "gw-top-secret-never-persist-99999";
		const worker = new FakeAccountSessionWorker();
		worker.openAccountSession.mockRejectedValueOnce(
			new Error(`failed with ${rawSecret}`),
		);
		worker.lockAccountSession.mockRejectedValueOnce(new Error("lock failed"));

		const bridge = createAgentBridge({
			createWorker: () => worker,
			emit: () => {},
		});
		bridge.start({ model: null });

		await expect(
			syncAgentWorkerAccountSession("alice@example.com", rawSecret),
		).resolves.toBeUndefined();

		const dumpStorage = (storage: Storage) => {
			const values: string[] = [];
			for (let i = 0; i < storage.length; i += 1) {
				const k = storage.key(i);
				if (k !== null) {
					values.push(`${k}=${storage.getItem(k) ?? ""}`);
				}
			}
			return values.join("\n");
		};

		expect(dumpStorage(localStorage)).not.toContain(rawSecret);
		expect(dumpStorage(sessionStorage)).not.toContain(rawSecret);

		await expect(lockAgentWorkerAccountSession()).resolves.toBeUndefined();
		expect(dumpStorage(localStorage)).not.toContain(rawSecret);
		expect(dumpStorage(sessionStorage)).not.toContain(rawSecret);
	});

	it("hydrates persisted login credentials on reload/new-tab when start() runs or syncWebAuthFromPortalSession returns already_authenticated (excluding kiosk)", async () => {
		// Case A: persisted credentials + syncWebAuthFromPortalSession -> already_authenticated -> bridge.start()
		localStorage.setItem(
			WEB_REMOTE_KEY_STORAGE_KEY,
			"gw-persisted-reload-key-0001",
		);
		localStorage.setItem(WEB_REMOTE_USER_ID_STORAGE_KEY, "user-reload-1");

		const syncResult = await syncWebAuthFromPortalSession();
		expect(syncResult).toEqual({ ok: true, status: "already_authenticated" });

		const worker1 = new FakeAccountSessionWorker();
		const bridge1 = createAgentBridge({
			createWorker: () => worker1,
			emit: () => {},
		});
		bridge1.start({ model: null });
		await Promise.resolve();

		expect(worker1.openAccountSession).toHaveBeenCalledTimes(1);
		expect(worker1.openAccountSession).toHaveBeenCalledWith(
			"user-reload-1",
			"gw-persisted-reload-key-0001",
		);

		// Case B: persisted credentials -> bridge.start() directly without calling syncWebAuthFromPortalSession
		resetAgentWorkerAccountSessionForTests();
		const worker2 = new FakeAccountSessionWorker();
		const bridge2 = createAgentBridge({
			createWorker: () => worker2,
			emit: () => {},
		});
		bridge2.start({ model: null });
		await Promise.resolve();

		expect(worker2.openAccountSession).toHaveBeenCalledTimes(1);
		expect(worker2.openAccountSession).toHaveBeenCalledWith(
			"user-reload-1",
			"gw-persisted-reload-key-0001",
		);

		// Case C: kiosk demo mode must NOT hydrate persisted credentials into worker
		resetAgentWorkerAccountSessionForTests();
		resetPortalSyncGuardForTests();
		vi.stubEnv("MODE", "web");
		vi.stubEnv("VITE_NAIA_KIOSK_DEMO", "1");

		const kioskSync = await syncWebAuthFromPortalSession();
		expect(kioskSync).toEqual({ ok: true, status: "already_authenticated" });

		const worker3 = new FakeAccountSessionWorker();
		const bridge3 = createAgentBridge({
			createWorker: () => worker3,
			emit: () => {},
		});
		bridge3.start({ model: null });
		await Promise.resolve();

		expect(worker3.openAccountSession).not.toHaveBeenCalled();
	});

	it("replays pending session on restart(), detaches terminated worker even if recreate throws, and locks all active bridges", async () => {
		const workers: FakeAccountSessionWorker[] = [];
		const bridge = createAgentBridge({
			createWorker: () => {
				const w = new FakeAccountSessionWorker();
				workers.push(w);
				return w;
			},
			emit: () => {},
		});
		bridge.start({ model: null });

		await syncAgentWorkerAccountSession(
			"alice@example.com",
			"gw-restart-secret-0001",
		);
		expect(workers[0].openAccountSession).toHaveBeenCalledTimes(1);

		bridge.restart({ model: "gemma3-1b-it-q4f16_1-MLC" });
		await Promise.resolve();

		expect(workers[0].terminated).toBe(true);
		expect(workers[1].openAccountSession).toHaveBeenCalledTimes(1);
		expect(workers[1].openAccountSession).toHaveBeenCalledWith(
			"alice@example.com",
			"gw-restart-secret-0001",
		);

		await lockAgentWorkerAccountSession();
		expect(workers[0].lockAccountSession).not.toHaveBeenCalled();
		expect(workers[1].lockAccountSession).toHaveBeenCalledTimes(1);

		// If createWorker throws during restart(), the terminated worker must still be detached
		resetAgentWorkerAccountSessionForTests();
		const oldWorker = new FakeAccountSessionWorker();
		let attempt = 0;
		const flakyBridge = createAgentBridge({
			createWorker: () => {
				attempt += 1;
				if (attempt === 1) return oldWorker;
				throw new Error("worker spawn failed");
			},
			emit: () => {},
		});
		flakyBridge.start({ model: null });
		expect(() =>
			flakyBridge.restart({ model: "gemma3-1b-it-q4f16_1-MLC" }),
		).toThrow(
			"worker spawn failed",
		);
		await lockAgentWorkerAccountSession();
		expect(oldWorker.lockAccountSession).not.toHaveBeenCalled();

		// Multiple concurrent bridges all receive lockAccountSession
		resetAgentWorkerAccountSessionForTests();
		const multiW1 = new FakeAccountSessionWorker();
		const multiW2 = new FakeAccountSessionWorker();
		const multiBridge1 = createAgentBridge({
			createWorker: () => multiW1,
			emit: () => {},
		});
		const multiBridge2 = createAgentBridge({
			createWorker: () => multiW2,
			emit: () => {},
		});
		multiBridge1.start({ model: null });
		multiBridge2.start({ model: null });
		await lockAgentWorkerAccountSession();
		expect(multiW1.lockAccountSession).toHaveBeenCalledTimes(1);
		expect(multiW2.lockAccountSession).toHaveBeenCalledTimes(1);
	});

	it("locks previous account on account switch and clears pending session on user-less login", async () => {
		vi.stubGlobal(
			"fetch",
			vi.fn(async () => new Response(JSON.stringify({ models: [] }), { status: 200 })),
		);

		const worker = new FakeAccountSessionWorker();
		const bridge = createAgentBridge({
			createWorker: () => worker,
			emit: () => {},
		});
		bridge.start({ model: null });

		await syncAgentWorkerAccountSession(
			"alice@example.com",
			"gw-switch-alice-0001",
		);
		await syncAgentWorkerAccountSession(
			"bob@example.com",
			"gw-switch-bob-0002",
		);

		expect(worker.lockAccountSession).toHaveBeenCalledTimes(1);
		expect(worker.lockAccountSession).toHaveBeenCalledWith("alice@example.com");
		expect(worker.openAccountSession).toHaveBeenCalledTimes(2);
		expect(worker.openAccountSession).toHaveBeenLastCalledWith(
			"bob@example.com",
			"gw-switch-bob-0002",
		);

		// User-less login must lock previous session and clear pending so a new worker does not re-inject bob
		await completeWebNaiaLogin("gw-valid-userless-key-0003", undefined);
		expect(worker.lockAccountSession).toHaveBeenCalledTimes(2);

		const nextWorker = new FakeAccountSessionWorker();
		const nextBridge = createAgentBridge({
			createWorker: () => nextWorker,
			emit: () => {},
		});
		nextBridge.start({ model: null });
		await Promise.resolve();
		expect(nextWorker.openAccountSession).not.toHaveBeenCalled();
	});

	it("keeps web-auth.ts decoupled from agent-bridge and virtual:naia-agent-worker for standalone builds like naia-slides", () => {
		const testDir = dirname(fileURLToPath(import.meta.url));
		const webRuntimeDir = resolve(testDir, "..");
		const webAuthPath = resolve(webRuntimeDir, "web-auth.ts");
		const source = readFileSync(webAuthPath, "utf8");

		// web-auth.ts must never statically or dynamically import agent-bridge or virtual:naia-agent-worker
		expect(source).not.toMatch(
			/(?:from\s+["'][^"']*agent-bridge[^"']*["']|import\s*\(\s*["'][^"']*agent-bridge[^"']*["']\s*\))/,
		);
		expect(source).not.toMatch(/virtual:naia-agent-worker/);

		// Also verify no local module imported by web-auth.ts transitively pulls in agent-bridge or virtual:naia-agent-worker
		const visited = new Set<string>();
		const queue = [webAuthPath];
		const importRe =
			/(?:import\s+(?:[\s\S]*?\s+from\s+)?|export\s+[\s\S]*?\s+from\s+|import\s*\(\s*)["']([^"']+)["']/g;

		while (queue.length > 0) {
			const current = queue.shift()!;
			if (visited.has(current)) continue;
			visited.add(current);
			const content = readFileSync(current, "utf8");
			for (const match of content.matchAll(importRe)) {
				const spec = match[1];
				expect(spec).not.toBe("virtual:naia-agent-worker");
				expect(spec).not.toMatch(/(?:^|\/)agent-bridge(?:\.ts)?$/);
				if (spec.startsWith("./")) {
					const candidate = resolve(dirname(current), `${spec}.ts`);
					if (candidate.startsWith(webRuntimeDir)) {
						try {
							readFileSync(candidate, "utf8");
							queue.push(candidate);
						} catch {
							// ignore non-.ts or barrel imports outside direct .ts files
						}
					}
				}
			}
		}
	});

	it("isolates throwing/rejecting bus handlers and supports clean unsubscribe without affecting agent-bridge delivery", () => {
		const throwingHandler = {
			sync: vi.fn(() => {
				throw new Error("sync boom");
			}),
			lock: vi.fn(() => {
				throw new Error("lock boom");
			}),
		};
		const healthyHandler = {
			sync: vi.fn(),
			lock: vi.fn(),
		};

		const unsubThrowing = registerOpfsAccountSessionHandler(throwingHandler);
		const unsubHealthy = registerOpfsAccountSessionHandler(healthyHandler);
		try {
			expect(() =>
				dispatchOpfsAccountSessionSync("bus-user", "gw-bus-secret-0001"),
			).not.toThrow();
			expect(() => dispatchOpfsAccountSessionLock("bus-user")).not.toThrow();
			expect(healthyHandler.sync).toHaveBeenCalledWith(
				"bus-user",
				"gw-bus-secret-0001",
			);
			expect(healthyHandler.lock).toHaveBeenCalledWith("bus-user");

			unsubHealthy();
			dispatchOpfsAccountSessionSync("bus-user-2", "gw-bus-secret-0002");
			expect(healthyHandler.sync).toHaveBeenCalledTimes(1);
		} finally {
			unsubThrowing();
			unsubHealthy();
		}
	});
});
