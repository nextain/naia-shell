// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import { CONFIG_STORAGE_KEY } from "../../config";
import { WEB_REMOTE_KEY_STORAGE_KEY } from "../web-auth";
import {
	getVivariCodexBridge,
	setVivariCodexBridge,
} from "../web-engine-select";
import {
	getWebLoginSession,
	installVivariCodexEngine,
} from "../vivari-codex-wiring";
import type {
	CodexAppServerLike,
	VivariGuestLike,
} from "../vivari-codex-engine";

function clearAuth(): void {
	localStorage.removeItem(WEB_REMOTE_KEY_STORAGE_KEY);
	localStorage.removeItem(CONFIG_STORAGE_KEY);
	setVivariCodexBridge(null);
}

function makeServer() {
	const requests: { method: string; params?: Record<string, unknown> }[] = [];
	let handler: ((event: { method: string; params: Record<string, unknown> }) => void) | null = null;
	let executor: ((json: string) => Promise<string>) | null = null;
	const server: CodexAppServerLike = {
		async request(req) {
			requests.push(req);
			if (req.method === "thread/start") return { thread: { id: "th1" } };
			if (req.method === "turn/start") return { turn: { id: "tu1" } };
			return {};
		},
		setEventHandler(fn) {
			handler = fn;
		},
		setSessionOptions() {},
		set_code_executor(fn) {
			executor = fn;
		},
		free() {},
	};
	return { server, requests, handler: () => handler, executor: () => executor };
}

function makeGuest(): VivariGuestLike & { writes: string[] } {
	const writes: string[] = [];
	return {
		writes,
		async writeFile(path) {
			writes.push(path);
		},
		async spawnNode() {
			return { exitCode: 0, stdout: "ok", stderr: "" };
		},
	};
}

async function flush(): Promise<void> {
	for (let i = 0; i < 8; i++) await Promise.resolve();
}

describe("web login session for the vivari codex engine", () => {
	it("reads the stored login key", () => {
		clearAuth();
		localStorage.setItem(WEB_REMOTE_KEY_STORAGE_KEY, "  key-1234567890  ");
		expect(getWebLoginSession()).toEqual({ token: "key-1234567890" });
		clearAuth();
	});

	it("returns null for a blank stored key", () => {
		clearAuth();
		localStorage.setItem(WEB_REMOTE_KEY_STORAGE_KEY, "   ");
		expect(getWebLoginSession()).toBeNull();
		clearAuth();
	});

	it("falls back to the configured key when storage has none", () => {
		clearAuth();
		localStorage.setItem(
			CONFIG_STORAGE_KEY,
			JSON.stringify({ provider: "nextain", naiaKey: "cfg-key-1234567890" }),
		);
		expect(getWebLoginSession()).toEqual({ token: "cfg-key-1234567890" });
		clearAuth();
	});

	it("returns null when neither storage nor config has a key", () => {
		clearAuth();
		expect(getWebLoginSession()).toBeNull();
	});
});

describe("installVivariCodexEngine", () => {
	it("throws vivari_codex_assets_missing without loaders", () => {
		clearAuth();
		expect(() => installVivariCodexEngine({})).toThrow(
			/vivari_codex_assets_missing/,
		);
		expect(() =>
			installVivariCodexEngine({
				createWasmAppServer: () => makeServer().server,
			}),
		).toThrow(/vivari_codex_assets_missing/);
	});

	it("installs a wasm-origin engine on the shared bridge and passes the login token", async () => {
		clearAuth();
		localStorage.setItem(WEB_REMOTE_KEY_STORAGE_KEY, "login-key-1234567890");
		const { server, requests } = makeServer();
		const tokens: string[] = [];
		const guest = makeGuest();
		const loadGuest = vi.fn(async () => guest);
		const { engine, dispose } = installVivariCodexEngine({
			createWasmAppServer: (token: string) => {
				tokens.push(token);
				return server;
			},
			loadGuest,
		});
		try {
			expect(getVivariCodexBridge()).toBe(engine);
			engine.sendLine(
				JSON.stringify({
					type: "chat_request",
					requestId: "w1",
					messages: [{ role: "user", content: "hello" }],
				}),
			);
			await flush();
			expect(tokens).toEqual(["login-key-1234567890"]);
			expect(requests.map((r) => r.method)).toEqual([
				"thread/start",
				"turn/start",
			]);
		} finally {
			dispose();
			clearAuth();
		}
	});

	it("loads the guest lazily and only once across code-mode runs", async () => {
		clearAuth();
		localStorage.setItem(WEB_REMOTE_KEY_STORAGE_KEY, "login-key-1234567890");
		const { server, executor } = makeServer();
		const guest = makeGuest();
		const loadGuest = vi.fn(async () => guest);
		const { engine, dispose } = installVivariCodexEngine({
			createWasmAppServer: () => server,
			loadGuest,
		});
		try {
			expect(loadGuest).not.toHaveBeenCalled();
			engine.sendLine(
				JSON.stringify({
					type: "chat_request",
					requestId: "w-lazy",
					messages: [{ role: "user", content: "hi" }],
				}),
			);
			await flush();
			const run = executor();
			expect(run).toBeTypeOf("function");
			expect(loadGuest).not.toHaveBeenCalled();
			await run?.('{"source":"console.log(1)"}');
			expect(loadGuest).toHaveBeenCalledTimes(1);
			await executor()?.('{"source":"console.log(2)"}');
			expect(loadGuest).toHaveBeenCalledTimes(1);
			expect(guest.writes).toHaveLength(2);
		} finally {
			dispose();
			clearAuth();
		}
	});

	it("clears cached guest promise on loadGuest rejection so subsequent code-mode runs retry", async () => {
		clearAuth();
		localStorage.setItem(WEB_REMOTE_KEY_STORAGE_KEY, "login-key-1234567890");
		const { server, executor } = makeServer();
		const guest = makeGuest();
		const loadGuest = vi
			.fn<() => Promise<VivariGuestLike>>()
			.mockRejectedValueOnce(new Error("transient guest load failure"))
			.mockResolvedValueOnce(guest);
		const { engine, dispose } = installVivariCodexEngine({
			createWasmAppServer: () => server,
			loadGuest,
		});
		try {
			engine.sendLine(
				JSON.stringify({
					type: "chat_request",
					requestId: "w-retry",
					messages: [{ role: "user", content: "hi" }],
				}),
			);
			await flush();
			const run = executor();
			expect(run).toBeTypeOf("function");
			await expect(run!('{"source":"console.log(1)"}')).rejects.toThrow(
				/transient guest load failure/,
			);
			expect(loadGuest).toHaveBeenCalledTimes(1);
			await expect(run!('{"source":"console.log(2)"}')).resolves.toContain(
				'"output":"ok"',
			);
			expect(loadGuest).toHaveBeenCalledTimes(2);
			expect(guest.writes).toHaveLength(1);
		} finally {
			dispose();
			clearAuth();
		}
	});

	it("dispose clears the bridge and unbinds the auth lifecycle", async () => {
		clearAuth();
		localStorage.setItem(WEB_REMOTE_KEY_STORAGE_KEY, "login-key-1234567890");
		const { server } = makeServer();
		const { engine, dispose } = installVivariCodexEngine({
			createWasmAppServer: () => server,
			loadGuest: async () => makeGuest(),
		});
		engine.sendLine(
			JSON.stringify({
				type: "chat_request",
				requestId: "w2",
				messages: [{ role: "user", content: "hi" }],
			}),
		);
		await flush();
		dispose();
		expect(getVivariCodexBridge()).toBeNull();
		window.dispatchEvent(new CustomEvent("naia-web-auth-changed"));
		await flush();
		clearAuth();
	});
});
