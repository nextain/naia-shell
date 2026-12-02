// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import {
	buildPreviewUrl,
	deletePreviewDoc,
	isTauriPreviewHost,
	onPreviewWorkerChange,
	putPreviewDoc,
	putPreviewDocResult,
} from "../preview-sw";

describe("preview-sw (lesson handoff to the service worker)", () => {
	afterEach(() => {
		vi.unstubAllGlobals();
	});

	it("returns false when no service worker controls the page", async () => {
		vi.stubGlobal("navigator", {});
		await expect(putPreviewDoc("t1", "<h1>x</h1>", "web")).resolves.toBe(
			false,
		);
		await expect(deletePreviewDoc("t1", "web")).resolves.toBeUndefined();
		await expect(putPreviewDoc("t1", "<h1>x</h1>", "development")).resolves.toBe(
			false,
		);
	});

	it("puts the document and resolves true on ack", async () => {
		const posted: unknown[] = [];
		const controller = {
			postMessage: (msg: unknown, transfer: unknown[]) => {
				posted.push(msg);
				const port = (transfer as { postMessage: (m: unknown) => void }[])[0];
				port.postMessage({ ok: true });
			},
		};
		vi.stubGlobal("navigator", {
			serviceWorker: {
				ready: Promise.resolve(),
				controller,
				addEventListener: () => {},
				removeEventListener: () => {},
			},
		});
			await expect(putPreviewDoc("tok-1", "<h1>lesson</h1>", "web")).resolves.toBe(
			true,
		);
		expect(posted).toHaveLength(1);
		expect(posted[0]).toMatchObject({
			type: "AX_PREVIEW_PUT",
			token: "tok-1",
		});
	});

	it("builds same-base preview URLs", () => {
		expect(buildPreviewUrl("/app/", "tok-1")).toBe(
			"/app/__ax_preview/tok-1",
		);
	});

	it("does not hang when service worker registration never settles", async () => {
		vi.stubGlobal("navigator", {
			serviceWorker: {
				ready: new Promise(() => {}),
				controller: null,
				addEventListener: () => {},
				removeEventListener: () => {},
			},
		});
		await expect(
			putPreviewDoc("tok-hang", "<h1>lesson</h1>", "web", {
				readyTimeoutMs: 20,
				roundtripMs: 20,
			}),
		).resolves.toBe(false);
	});

	it("reports a bounded status instead of hanging on registration failure", async () => {
		vi.stubGlobal("navigator", {
			serviceWorker: {
				ready: new Promise(() => {}),
				controller: null,
				addEventListener: () => {},
				removeEventListener: () => {},
			},
		});
		await expect(
			putPreviewDocResult("tok-hang", "<h1>lesson</h1>", "web", {
				readyTimeoutMs: 20,
				roundtripMs: 20,
			}),
		).resolves.toMatchObject({ ok: false, reason: "register-timeout" });
	});

	it("reports ack failures instead of resolving true", async () => {
		vi.stubGlobal("navigator", {
			serviceWorker: {
				ready: Promise.resolve(),
				controller: null,
				addEventListener: () => {},
				removeEventListener: () => {},
			},
		});
		await expect(
			putPreviewDocResult("tok-nocontroller", "<h1>lesson</h1>", "web", {
				readyTimeoutMs: 20,
				roundtripMs: 20,
			}),
		).resolves.toMatchObject({ ok: false });
	});

	it("notifies worker replacement listeners and unsubscribes", async () => {
		const seen: unknown[] = [];
		const listeners = new Map<string, (event: unknown) => void>();
		vi.stubGlobal("navigator", {
			serviceWorker: {
				ready: Promise.resolve(),
				controller: {},
				addEventListener: (type: string, fn: (event: unknown) => void) => {
					listeners.set(type, fn);
				},
				removeEventListener: (type: string) => {
					listeners.delete(type);
				},
			},
		});
		const stop = onPreviewWorkerChange(() => seen.push("changed"));
		listeners.get("controllerchange")?.({});
		expect(seen).toEqual(["changed"]);
		stop();
		listeners.get("controllerchange")?.({});
		expect(seen).toHaveLength(1);
	});

	it("detects the Tauri desktop host", () => {
		expect(isTauriPreviewHost()).toBe(false);
		vi.stubGlobal("__TAURI_INTERNALS__", { invoke: () => {} });
		expect(isTauriPreviewHost()).toBe(true);
	});

	it("awaits serviceWorker.ready once and shares one deadline across handoff stages", async () => {
		let readyReads = 0;
		vi.stubGlobal("navigator", {
			serviceWorker: {
				get ready() {
					readyReads += 1;
					return new Promise((resolve) => setTimeout(() => resolve({}), 30));
				},
				controller: null,
				addEventListener: () => {},
				removeEventListener: () => {},
			},
		});
		const startedAt = Date.now();
		const result = await putPreviewDocResult("tok-budget", "<h1>lesson</h1>", "web", {
			readyTimeoutMs: 60,
			roundtripMs: 60,
		});
		const elapsedMs = Date.now() - startedAt;
		expect(readyReads).toBe(1);
		expect(result).toEqual({ ok: false, reason: "no-controller" });
		// Shared deadline: ready (30ms) + controller wait shares the 60ms budget
		// rather than stacking ready + ready + controller + ack.
		expect(elapsedMs).toBeLessThan(110);
	});

	it("closes MessageChannel ports on ack, timeout, and postMessage failure", async () => {
		const created: Array<{
			port1: {
				onmessage: ((event: MessageEvent) => void) | null;
				onmessageerror: (() => void) | null;
				close: ReturnType<typeof vi.fn>;
			};
			port2: {
				postMessage: (data: unknown) => void;
				close: ReturnType<typeof vi.fn>;
			};
		}> = [];

		class FakeMessageChannel {
			port1 = {
				onmessage: null as ((event: MessageEvent) => void) | null,
				onmessageerror: null as (() => void) | null,
				close: vi.fn(),
			};
			port2 = {
				postMessage: (data: unknown) => {
					this.port1.onmessage?.({ data } as MessageEvent);
				},
				close: vi.fn(),
			};
			constructor() {
				created.push(this);
			}
		}

		vi.stubGlobal("MessageChannel", FakeMessageChannel);

		// 1) Successful ACK closes port1 and clears handler
		vi.stubGlobal("navigator", {
			serviceWorker: {
				ready: Promise.resolve({}),
				controller: {
					postMessage: (_msg: unknown, transfer: unknown[]) => {
						const port = (transfer as { postMessage: (m: unknown) => void }[])[0];
						port.postMessage({ ok: true });
					},
				},
				addEventListener: () => {},
				removeEventListener: () => {},
			},
		});
		await expect(
			putPreviewDocResult("tok-ok", "<h1>ok</h1>", "web", {
				readyTimeoutMs: 50,
				roundtripMs: 50,
			}),
		).resolves.toEqual({ ok: true });
		expect(created[0].port1.close).toHaveBeenCalledTimes(1);
		expect(created[0].port1.onmessage).toBeNull();

		// 2) ACK timeout closes port1 and clears handler
		vi.stubGlobal("navigator", {
			serviceWorker: {
				ready: Promise.resolve({}),
				controller: {
					postMessage: () => {},
				},
				addEventListener: () => {},
				removeEventListener: () => {},
			},
		});
		await expect(
			putPreviewDocResult("tok-timeout", "<h1>slow</h1>", "web", {
				readyTimeoutMs: 50,
				roundtripMs: 25,
			}),
		).resolves.toEqual({ ok: false, reason: "ack-timeout" });
		expect(created[1].port1.close).toHaveBeenCalledTimes(1);
		expect(created[1].port1.onmessage).toBeNull();

		// 3) postMessage throw closes both port1 and port2
		vi.stubGlobal("navigator", {
			serviceWorker: {
				ready: Promise.resolve({}),
				controller: {
					postMessage: () => {
						throw new Error("worker dead");
					},
				},
				addEventListener: () => {},
				removeEventListener: () => {},
			},
		});
		await expect(
			putPreviewDocResult("tok-throw", "<h1>err</h1>", "web", {
				readyTimeoutMs: 50,
				roundtripMs: 50,
			}),
		).resolves.toEqual({ ok: false, reason: "error" });
		expect(created[2].port1.close).toHaveBeenCalledTimes(1);
		expect(created[2].port2.close).toHaveBeenCalledTimes(1);
		expect(created[2].port1.onmessage).toBeNull();
	});

	it("resolves active worker via getRegistration('/app/') when controller is null on bare /app", async () => {
		const posted: unknown[] = [];
		const activeWorker = {
			state: "activated",
			postMessage: (msg: unknown, transfer: unknown[]) => {
				posted.push(msg);
				const port = (transfer as { postMessage: (m: unknown) => void }[])[0];
				port.postMessage({ ok: true });
			},
		};
		const getRegistration = vi.fn(async (scope?: string) =>
			scope === "/app/" ? { active: activeWorker } : undefined,
		);
		vi.stubGlobal("navigator", {
			serviceWorker: {
				// On bare /app (no trailing slash), ready never settles and controller is null.
				ready: new Promise(() => {}),
				controller: null,
				getRegistration,
				addEventListener: () => {},
				removeEventListener: () => {},
			},
		});

		const result = await putPreviewDocResult(
			"tok-bare-app",
			"<h1>budget</h1>",
			"web",
			{
				basePath: "/app/",
				readyTimeoutMs: 50,
				roundtripMs: 50,
			},
		);
		expect(result).toEqual({ ok: true });
		expect(getRegistration).toHaveBeenCalledWith("/app/");
		expect(posted).toHaveLength(1);
		expect(posted[0]).toMatchObject({
			type: "AX_PREVIEW_PUT",
			token: "tok-bare-app",
		});
	});

	it("waits for installing worker from getRegistration('/app/') to activate on bare /app", async () => {
		const posted: unknown[] = [];
		const stateListeners = new Set<() => void>();
		const installingWorker = {
			state: "installing",
			addEventListener: (type: string, fn: () => void) => {
				if (type === "statechange") stateListeners.add(fn);
			},
			removeEventListener: (type: string, fn: () => void) => {
				if (type === "statechange") stateListeners.delete(fn);
			},
			postMessage: (msg: unknown, transfer: unknown[]) => {
				posted.push(msg);
				const port = (transfer as { postMessage: (m: unknown) => void }[])[0];
				port.postMessage({ ok: true });
			},
		};
		const reg: {
			active: typeof installingWorker | null;
			waiting: null;
			installing: typeof installingWorker | null;
		} = {
			active: null,
			waiting: null,
			installing: installingWorker,
		};
		setTimeout(() => {
			installingWorker.state = "activated";
			reg.active = installingWorker;
			reg.installing = null;
			for (const fn of stateListeners) fn();
		}, 15);
		vi.stubGlobal("navigator", {
			serviceWorker: {
				ready: new Promise(() => {}),
				controller: null,
				getRegistration: vi.fn(async (scope?: string) =>
					scope === "/app/" ? reg : undefined,
				),
				addEventListener: () => {},
				removeEventListener: () => {},
			},
		});

		const result = await putPreviewDocResult(
			"tok-installing",
			"<h1>activating</h1>",
			"web",
			{
				basePath: "/app/",
				readyTimeoutMs: 100,
				roundtripMs: 100,
			},
		);
		expect(result).toEqual({ ok: true });
		expect(posted).toHaveLength(1);
		expect(stateListeners.size).toBe(0);
	});

	it("fails with bounded timeout when getRegistration returns undefined and ready never settles", async () => {
		vi.stubGlobal("navigator", {
			serviceWorker: {
				ready: new Promise(() => {}),
				controller: null,
				getRegistration: vi.fn(async () => undefined),
				addEventListener: () => {},
				removeEventListener: () => {},
			},
		});
		const startedAt = Date.now();
		const result = await putPreviewDocResult(
			"tok-no-reg",
			"<h1>missing</h1>",
			"web",
			{
				basePath: "/app/",
				readyTimeoutMs: 30,
				roundtripMs: 30,
			},
		);
		expect(result).toEqual({ ok: false, reason: "register-timeout" });
		expect(Date.now() - startedAt).toBeLessThan(150);
	});

	it("auto-resolves /app/ scope via getRegistration without options.basePath on /visual-agent/<slug> when BASE_URL is /", async () => {
		const prevPath = window.location.pathname;
		const posted: unknown[] = [];
		const activeWorker = {
			state: "activated",
			postMessage: (msg: unknown, transfer: unknown[]) => {
				posted.push(msg);
				const port = (transfer as { postMessage: (m: unknown) => void }[])[0];
				port.postMessage({ ok: true });
			},
		};
		const getRegistration = vi.fn(async (scope?: string) =>
			scope === "/app/" ? { active: activeWorker } : undefined,
		);
		vi.stubGlobal("navigator", {
			serviceWorker: {
				ready: new Promise(() => {}),
				controller: null,
				getRegistration,
				addEventListener: () => {},
				removeEventListener: () => {},
			},
		});
		try {
			window.history.replaceState({}, "", "/visual-agent/qa3");
			expect(import.meta.env.BASE_URL).toBe("/");
			const result = await putPreviewDocResult(
				"tok-visual-agent",
				"<h1>visual agent preview</h1>",
				"web",
				{
					readyTimeoutMs: 50,
					roundtripMs: 50,
				},
			);
			expect(result).toEqual({ ok: true });
			expect(getRegistration).toHaveBeenCalledWith("/app/");
			expect(posted).toHaveLength(1);
			expect(posted[0]).toMatchObject({
				type: "AX_PREVIEW_PUT",
				token: "tok-visual-agent",
			});
		} finally {
			window.history.replaceState({}, "", prevPath || "/");
		}
	});

	it("auto-resolves /app/ scope via getRegistration without options.basePath on bare /app", async () => {
		const prevPath = window.location.pathname;
		const posted: unknown[] = [];
		const activeWorker = {
			state: "activated",
			postMessage: (msg: unknown, transfer: unknown[]) => {
				posted.push(msg);
				const port = (transfer as { postMessage: (m: unknown) => void }[])[0];
				port.postMessage({ ok: true });
			},
		};
		const getRegistration = vi.fn(async (scope?: string) =>
			scope === "/app/" ? { active: activeWorker } : undefined,
		);
		vi.stubGlobal("navigator", {
			serviceWorker: {
				ready: new Promise(() => {}),
				controller: null,
				getRegistration,
				addEventListener: () => {},
				removeEventListener: () => {},
			},
		});
		try {
			window.history.replaceState({}, "", "/app");
			const result = await putPreviewDocResult(
				"tok-bare-app-default-base",
				"<h1>bare app preview</h1>",
				"web",
				{
					readyTimeoutMs: 50,
					roundtripMs: 50,
				},
			);
			expect(result).toEqual({ ok: true });
			expect(getRegistration).toHaveBeenCalledWith("/app/");
			expect(posted).toHaveLength(1);
			expect(posted[0]).toMatchObject({
				type: "AX_PREVIEW_PUT",
				token: "tok-bare-app-default-base",
			});
		} finally {
			window.history.replaceState({}, "", prevPath || "/");
		}
	});
});
