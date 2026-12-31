// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import {
	forgetInstalledChatEngineForTests,
	selectWebChatEngine,
	startWebChatEngineSync,
	syncWebChatEngineWithAuth,
	syncWebChatEngineWithStoredChoice,
} from "../web-chat-engine-choice";
import {
	getLocalBridgeAgent,
	setLocalBridgeAgent,
	setVivariCodexBridge,
} from "../web-engine-select";
import { getWebChatEngine, setWebChatEngine } from "../web-engine-select";

function reset(): void {
	localStorage.clear();
	sessionStorage.clear();
	setVivariCodexBridge(null);
	setLocalBridgeAgent(null);
	forgetInstalledChatEngineForTests();
}

describe("selectWebChatEngine", () => {
	it("stores direct chat and disposes a previously installed engine", async () => {
		reset();
		const dispose = vi.fn();
		const install = vi.fn(async () => ({ dispose }));
		expect(await selectWebChatEngine("vivari-codex", { install })).toBe(
			"ready",
		);
		expect(getWebChatEngine()).toBe("vivari-codex");
		expect(await selectWebChatEngine("direct")).toBe("ready");
		expect(getWebChatEngine()).toBe("direct");
		expect(dispose).toHaveBeenCalledTimes(1);
		reset();
	});

	it("installs the vivari engine when it is chosen", async () => {
		reset();
		const dispose = vi.fn();
		const install = vi.fn(async () => ({ dispose }));
		expect(await selectWebChatEngine("vivari-codex", { install })).toBe(
			"ready",
		);
		expect(install).toHaveBeenCalledTimes(1);
		expect(getWebChatEngine()).toBe("vivari-codex");
		reset();
	});

	it("falls back to direct chat when the build assets are missing", async () => {
		reset();
		const install = vi.fn(async () => {
			throw new Error("vivari_codex_assets_missing");
		});
		expect(await selectWebChatEngine("vivari-codex", { install })).toBe(
			"unavailable",
		);
		expect(getWebChatEngine()).toBe("direct");
		reset();
	});

	it("falls back to direct on unexpected install failures", async () => {
		reset();
		const install = vi.fn(async () => {
			throw new Error("boom");
		});
		expect(await selectWebChatEngine("vivari-codex", { install })).toBe(
			"unavailable",
		);
		expect(getWebChatEngine()).toBe("direct");
		reset();
	});
});

describe("syncWebChatEngineWithStoredChoice", () => {
	it("installs the stored vivari engine when the bridge is missing", async () => {
		reset();
		setWebChatEngine("vivari-codex");
		const install = vi.fn(async () => ({ dispose: () => {} }));
		expect(await syncWebChatEngineWithStoredChoice({ install })).toBe("ready");
		expect(install).toHaveBeenCalledTimes(1);
		reset();
	});

	it("does nothing for direct chat", async () => {
		reset();
		setWebChatEngine("direct");
		const install = vi.fn(async () => ({ dispose: () => {} }));
		expect(await syncWebChatEngineWithStoredChoice({ install })).toBe("direct");
		expect(install).not.toHaveBeenCalled();
		reset();
	});

	it("does nothing when the bridge is already installed", async () => {
		reset();
		setWebChatEngine("vivari-codex");
		setVivariCodexBridge({ sendLine: () => {} });
		const install = vi.fn(async () => ({ dispose: () => {} }));
		expect(await syncWebChatEngineWithStoredChoice({ install })).toBe("ready");
		expect(install).not.toHaveBeenCalled();
		reset();
	});

	it("reverts a stale vivari choice when the assets are gone", async () => {
		reset();
		setWebChatEngine("vivari-codex");
		const install = vi.fn(async () => {
			throw new Error("vivari_codex_assets_missing");
		});
		expect(await syncWebChatEngineWithStoredChoice({ install })).toBe(
			"unavailable",
		);
		expect(getWebChatEngine()).toBe("direct");
		reset();
	});
});

describe("startWebChatEngineSync", () => {
	it("syncs once on start and again on auth changes until stopped", () => {
		reset();
		const sync = vi.fn();
		const listeners = new Map<string, Set<() => void>>();
		const target = {
			addEventListener: (type: string, fn: () => void) => {
				let set = listeners.get(type);
				if (!set) {
					set = new Set();
					listeners.set(type, set);
				}
				set.add(fn);
			},
			removeEventListener: (type: string, fn: () => void) => {
				listeners.get(type)?.delete(fn);
			},
		};
		const stop = startWebChatEngineSync({ target, sync });
		expect(sync).toHaveBeenCalledTimes(1);
		for (const fn of listeners.get("naia-web-auth-changed") ?? []) fn();
		expect(sync).toHaveBeenCalledTimes(2);
		stop();
		for (const fn of listeners.get("naia-web-auth-changed") ?? []) fn();
		expect(sync).toHaveBeenCalledTimes(2);
		reset();
	});
});

describe("web chat engine unavailable causes", () => {
	it.each([
		"vivari_codex_isolation_required",
		"vivari_codex_responses_unconfigured",
	])("falls back to direct chat for %s", async (code) => {
		reset();
		const install = vi.fn(async () => {
			throw new Error(code);
		});
		expect(await selectWebChatEngine("vivari-codex", { install })).toBe(
			"unavailable",
		);
		expect(getWebChatEngine()).toBe("direct");
		setWebChatEngine("vivari-codex");
		expect(await syncWebChatEngineWithStoredChoice({ install })).toBe(
			"unavailable",
		);
		expect(getWebChatEngine()).toBe("direct");
		reset();
	});
});

describe("syncWebChatEngineWithAuth (P1-2 auto-routing)", () => {
	it("auto-installs vivari-codex when authenticated + cloud + isolated, and disposes on logout", async () => {
		reset();
		const mod = await import("../web-chat-engine-choice");
		expect(typeof mod.syncWebChatEngineWithAuth).toBe("function");
		const dispose = vi.fn();
		const install = vi.fn(async () => ({ dispose }));

		let authenticated = true;
		const resolveEngine = () =>
			authenticated ? ("vivari-codex" as const) : ("direct" as const);

		expect(
			await mod.syncWebChatEngineWithAuth({ install, resolveEngine }),
		).toBe("ready");
		expect(install).toHaveBeenCalledTimes(1);
		expect(getWebChatEngine()).toBe("vivari-codex");

		// Logout -> disposes vivari bridge and switches back to direct
		authenticated = false;
		expect(
			await mod.syncWebChatEngineWithAuth({ install, resolveEngine }),
		).toBe("direct");
		expect(dispose).toHaveBeenCalledTimes(1);
		expect(getWebChatEngine()).toBe("direct");
		reset();
	});

	it("persists Vivari after successful auto-install from direct (B1)", async () => {
		reset();
		setWebChatEngine("direct");
		const install = vi.fn(async () => ({ dispose: vi.fn() }));
		expect(
			await syncWebChatEngineWithAuth({
				install,
				resolveEngine: () => "vivari-codex",
				isMobile: () => false,
			}),
		).toBe("ready");
		expect(getWebChatEngine()).toBe("vivari-codex");
		reset();
	});

	it("replaces stale offline local-bridge with Vivari after successful auto-install (B2)", async () => {
		reset();
		setWebChatEngine("local-bridge");
		const install = vi.fn(async () => ({ dispose: vi.fn() }));
		expect(
			await syncWebChatEngineWithAuth({
				install,
				resolveEngine: () => "vivari-codex",
				isMobile: () => false,
				hasLocalBridgeToken: () => false,
			}),
		).toBe("ready");
		expect(getLocalBridgeAgent()).toBeNull();
		expect(getWebChatEngine()).toBe("vivari-codex");
		reset();
	});

	it("keeps a newly paired local bridge when an earlier Vivari install rejects (B3)", async () => {
		reset();
		let rejectInstall!: (error: Error) => void;
		const install = vi.fn(
			() =>
				new Promise<{ dispose: () => void }>((_resolve, reject) => {
					rejectInstall = reject;
				}),
		);
		const pending = syncWebChatEngineWithAuth({
			install,
			resolveEngine: () => "vivari-codex",
			isMobile: () => false,
		});
		const { activateLocalBridgeEngine } = await import(
			"../local-bridge-lifecycle"
		);
		activateLocalBridgeEngine({
			fetchImpl: vi.fn() as unknown as typeof fetch,
		});
		const activeAgent = getLocalBridgeAgent();
		expect(activeAgent).not.toBeNull();
		rejectInstall(new Error("Failed to fetch"));
		expect(await pending).toBe("ready");
		expect(getWebChatEngine()).toBe("local-bridge");
		expect(getLocalBridgeAgent()).toBe(activeAgent);
		reset();
	});

	it("silently falls back to direct when vivari assets are missing or non-isolated", async () => {
		reset();
		const mod = await import("../web-chat-engine-choice");
		const install = vi.fn(async () => {
			throw new Error("vivari_codex_assets_missing");
		});
		expect(
			await mod.syncWebChatEngineWithAuth({
				install,
				resolveEngine: () => "vivari-codex",
			}),
		).toBe("unavailable");
		expect(getWebChatEngine()).toBe("direct");
		reset();
	});

	it("falls back to direct when automatic Vivari installation throws an arbitrary fetch error", async () => {
		reset();
		const mod = await import("../web-chat-engine-choice");
		const install = vi.fn(async () => {
			throw new Error("Failed to fetch vivari wasm");
		});
		const status = await mod.syncWebChatEngineWithAuth({
			install,
			resolveEngine: () => "vivari-codex",
			isMobile: () => false,
		});
		expect(status).toBe("unavailable");
		expect(getWebChatEngine()).toBe("direct");
		reset();
	});
});

describe("mobile vivari gate and in-flight install dedup lock", () => {
	it("blocks vivari-codex selection on mobile without calling install and keeps direct", async () => {
		reset();
		const install = vi.fn(async () => ({ dispose: vi.fn() }));
		expect(
			await selectWebChatEngine("vivari-codex", {
				install,
				isMobile: () => true,
			}),
		).toBe("unavailable");
		expect(install).not.toHaveBeenCalled();
		expect(getWebChatEngine()).toBe("direct");
		reset();
	});

	it("clears stored vivari-codex to direct on mobile without calling install", async () => {
		reset();
		setWebChatEngine("vivari-codex");
		const install = vi.fn(async () => ({ dispose: vi.fn() }));
		expect(
			await syncWebChatEngineWithStoredChoice({
				install,
				isMobile: () => true,
			}),
		).toBe("direct");
		expect(install).not.toHaveBeenCalled();
		expect(getWebChatEngine()).toBe("direct");
		reset();
	});

	it("deduplicates 10 concurrent desktop syncWebChatEngineWithAuth calls into a single install", async () => {
		reset();
		const mod = await import("../web-chat-engine-choice");
		let resolveInstall!: (value: { dispose: () => void }) => void;
		const dispose = vi.fn();
		const install = vi.fn(
			() =>
				new Promise<{ dispose: () => void }>((resolve) => {
					resolveInstall = resolve;
				}),
		);

		const calls = Array.from({ length: 10 }, () =>
			mod.syncWebChatEngineWithAuth({
				install,
				resolveEngine: () => "vivari-codex",
				isMobile: () => false,
			}),
		);

		expect(install).toHaveBeenCalledTimes(1);
		resolveInstall({ dispose });
		const statuses = await Promise.all(calls);
		expect(statuses).toEqual(Array(10).fill("ready"));
		expect(install).toHaveBeenCalledTimes(1);
		expect(dispose).not.toHaveBeenCalled();
		reset();
	});

	it("disposes a stale bridge immediately if logout happens while install is in-flight", async () => {
		reset();
		const mod = await import("../web-chat-engine-choice");
		let resolveInstall!: (value: { dispose: () => void }) => void;
		const dispose = vi.fn();
		const install = vi.fn(
			() =>
				new Promise<{ dispose: () => void }>((resolve) => {
					resolveInstall = resolve;
				}),
		);

		const inFlight = mod.syncWebChatEngineWithAuth({
			install,
			resolveEngine: () => "vivari-codex",
			isMobile: () => false,
		});
		expect(install).toHaveBeenCalledTimes(1);

		// Logout happens before the in-flight install resolves
		const logoutStatus = await mod.syncWebChatEngineWithAuth({
			install,
			resolveEngine: () => "direct",
			isMobile: () => false,
		});
		expect(logoutStatus).toBe("direct");
		expect(getWebChatEngine()).toBe("direct");

		// Now the slow in-flight install finally finishes -> must dispose immediately
		resolveInstall({ dispose });
		await inFlight;
		expect(dispose).toHaveBeenCalledTimes(1);
		expect(getWebChatEngine()).toBe("direct");
		reset();
	});

	it("preserves local-bridge across page navigation and hydrates local bridge agent when token exists", async () => {
		reset();
		const mod = await import("../web-chat-engine-choice");
		setWebChatEngine("local-bridge");
		const restoreLocalBridge = vi.fn(async () => {});
		const install = vi.fn(async () => ({ dispose: vi.fn() }));

		const status = await mod.syncWebChatEngineWithAuth({
			install,
			resolveEngine: () => "direct",
			isMobile: () => false,
			hasLocalBridgeToken: () => true,
			activateLocalBridge: () => setLocalBridgeAgent({ sendLine: () => {} }),
			restoreLocalBridge: async () => {
				await restoreLocalBridge();
				return true;
			},
		});

		expect(status).toBe("ready");
		expect(getWebChatEngine()).toBe("local-bridge");
		expect(restoreLocalBridge).toHaveBeenCalledTimes(1);
		expect(install).not.toHaveBeenCalled();
	});

	it("preserves a just-activated local bridge through immediate naia-config-changed sync", async () => {
		reset();
		const mod = await import("../web-chat-engine-choice");
		const { activateLocalBridgeEngine } = await import(
			"../local-bridge-lifecycle"
		);
		activateLocalBridgeEngine({
			fetchImpl: vi.fn() as unknown as typeof fetch,
		});
		localStorage.setItem("naia-local-bridge-token", "active-token");
		const activeAgent = getLocalBridgeAgent();
		expect(activeAgent).not.toBeNull();
		const status = await mod.syncWebChatEngineWithAuth({
			install: vi.fn(async () => ({ dispose: vi.fn() })),
			resolveEngine: () => "vivari-codex",
			isMobile: () => false,
			hasLocalBridgeToken: () => false,
		});
		expect(status).toBe("ready");
		expect(getWebChatEngine()).toBe("local-bridge");
		expect(getLocalBridgeAgent()).toBe(activeAgent);
	});

	it("falls back to direct when the persisted bridge is offline (restore false)", async () => {
		reset();
		const mod = await import("../web-chat-engine-choice");
		setWebChatEngine("local-bridge");
		const restoreLocalBridge = vi.fn(async () => false);
		const install = vi.fn(async () => ({ dispose: vi.fn() }));

		const status = await mod.syncWebChatEngineWithAuth({
			install,
			resolveEngine: () => "direct",
			isMobile: () => false,
			hasLocalBridgeToken: () => true,
			restoreLocalBridge,
		});

		expect(status).toBe("direct");
		expect(getWebChatEngine()).toBe("direct");
		expect(restoreLocalBridge).toHaveBeenCalledTimes(1);
		expect(install).not.toHaveBeenCalled();
	});

	it("falls back to direct when no token is stored (no probe)", async () => {
		reset();
		const mod = await import("../web-chat-engine-choice");
		setWebChatEngine("local-bridge");
		const restoreLocalBridge = vi.fn(async () => true);
		const install = vi.fn(async () => ({ dispose: vi.fn() }));

		const status = await mod.syncWebChatEngineWithAuth({
			install,
			resolveEngine: () => "direct",
			isMobile: () => false,
			hasLocalBridgeToken: () => false,
			restoreLocalBridge,
		});

		expect(status).toBe("direct");
		expect(restoreLocalBridge).not.toHaveBeenCalled();
		expect(install).not.toHaveBeenCalled();
	});

	it("R18 Fable NB2: incomplete relay config binds fast token check to http|<baseUrl> (never relay||) and isolates tokens on baseUrl change", async () => {
		reset();
		const mod = await import("../web-chat-engine-choice");
		setWebChatEngine("local-bridge");

		// Incomplete relay config (transportMode: "relay" with empty relayUrl/bridgeId)
		localStorage.setItem(
			"naia-local-bridge-config",
			JSON.stringify({
				transportMode: "relay",
				baseUrl: "http://127.0.0.1:45101/",
				relayUrl: "",
				bridgeId: "",
				persistToken: true,
			}),
		);
		localStorage.setItem("naia-local-bridge-token", "tok-bridge-a");
		localStorage.setItem(
			"naia-local-bridge-token-target",
			"http|http://127.0.0.1:45101",
		);

		const restoreA = vi.fn(async () => true);
		const statusA = await mod.syncWebChatEngineWithAuth({
			install: vi.fn(async () => ({ dispose: vi.fn() })),
			resolveEngine: () => "direct",
			isMobile: () => false,
			canAutoStartDesktopBridge: () => false,
			activateLocalBridge: () => setLocalBridgeAgent({ sendLine: () => {} }),
			restoreLocalBridge: restoreA,
		});
		expect(statusA).toBe("ready");
		expect(restoreA).toHaveBeenCalledTimes(1);

		// Change baseUrl -> stored token for 45101 must be isolated (not treated as matching)
		setLocalBridgeAgent(null);
		setWebChatEngine("local-bridge");
		localStorage.setItem(
			"naia-local-bridge-config",
			JSON.stringify({
				transportMode: "relay",
				baseUrl: "http://127.0.0.1:45102",
				relayUrl: "",
				bridgeId: "",
				persistToken: true,
			}),
		);
		const restoreB = vi.fn(async () => true);
		const statusB = await mod.syncWebChatEngineWithAuth({
			install: vi.fn(async () => ({ dispose: vi.fn() })),
			resolveEngine: () => "direct",
			isMobile: () => false,
			canAutoStartDesktopBridge: () => false,
			restoreLocalBridge: restoreB,
		});
		expect(statusB).toBe("direct");
		expect(restoreB).not.toHaveBeenCalled();

		// A degenerate "relay||" target key must NOT match incomplete relay config
		setWebChatEngine("local-bridge");
		localStorage.setItem("naia-local-bridge-token-target", "relay||");
		const restoreDegenerate = vi.fn(async () => true);
		const statusDegenerate = await mod.syncWebChatEngineWithAuth({
			install: vi.fn(async () => ({ dispose: vi.fn() })),
			resolveEngine: () => "direct",
			isMobile: () => false,
			canAutoStartDesktopBridge: () => false,
			restoreLocalBridge: restoreDegenerate,
		});
		expect(statusDegenerate).toBe("direct");
		expect(restoreDegenerate).not.toHaveBeenCalled();
	});

	it("R21 fix3: rejects trailing-dot FQDN loopback relay target key on mobile requireRemoteRelay (falls back to direct with zero restore calls)", async () => {
		reset();
		const win = window as unknown as {
			Capacitor?: { isNativePlatform?: () => boolean };
		};
		const prevCapacitor = win.Capacitor;
		win.Capacitor = { isNativePlatform: () => true };

		try {
			const mod = await import("../web-chat-engine-choice");
			setWebChatEngine("local-bridge");
			localStorage.setItem(
				"naia-local-bridge-config",
				JSON.stringify({
					transportMode: "relay",
					baseUrl: "http://127.0.0.1:3940",
					relayUrl: "wss://localhost.:3940",
					bridgeId: "br_1",
					persistToken: true,
				}),
			);
			localStorage.setItem("naia-local-bridge-token", "tok-bad-fqdn-relay");
			localStorage.setItem(
				"naia-local-bridge-token-target",
				"relay|wss://localhost.:3940|br_1",
			);

			const restoreLocalBridge = vi.fn(async () => true);
			const status = await mod.syncWebChatEngineWithAuth({
				install: vi.fn(async () => ({ dispose: vi.fn() })),
				resolveEngine: () => "direct",
				isMobile: () => true,
				canAutoStartDesktopBridge: () => false,
				restoreLocalBridge,
			});

			expect(status).toBe("direct");
			expect(getWebChatEngine()).toBe("direct");
			expect(restoreLocalBridge).not.toHaveBeenCalled();
		} finally {
			if (prevCapacitor === undefined) {
				delete win.Capacitor;
			} else {
				win.Capacitor = prevCapacitor;
			}
			reset();
		}
	});
});
