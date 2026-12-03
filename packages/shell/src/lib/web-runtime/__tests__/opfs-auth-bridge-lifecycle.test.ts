// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	type WorkerLike,
	createAgentBridge,
	lockAgentWorkerAccountSession,
	resetAgentWorkerAccountSessionForTests,
	syncAgentWorkerAccountSession,
	wipeAgentWorkerAccountSession,
} from "../agent-bridge";
import { completeWebNaiaLogin, logoutWebSession } from "../web-auth";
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
		resetAgentWorkerAccountSessionForTests();
		vi.unstubAllEnvs();
	});

	afterEach(() => {
		resetAgentWorkerAccountSessionForTests();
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
});
