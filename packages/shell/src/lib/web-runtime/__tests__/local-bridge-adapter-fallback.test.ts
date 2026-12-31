// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	BUILTIN_ADAPTER_IDS,
	LOCAL_BRIDGE_ADAPTER_FALLBACK_ORDER,
	LOCAL_BRIDGE_CONFIG_KEY,
	LOCAL_BRIDGE_TOKEN_KEY,
	LOCAL_BRIDGE_TOKEN_TARGET_KEY,
	type LocalBridgeAdapterInfo,
	createLocalBridgeAgent,
	ensureAvailableLocalBridgeAdapter,
	getLocalBridgeTargetKey,
	hasSavedLocalBridgeConfig,
	isLocalBridgeAdapterMissingError,
	loadLocalBridgeConfig,
	resolveAvailableLocalBridgeAdapter,
	saveLocalBridgeConfig,
	setLocalBridgeToken,
} from "../local-bridge-client";
import { syncWebChatEngineWithAuth } from "../web-chat-engine-choice";

const BASE_URL = "http://127.0.0.1:3940";

/** `/v1/adapters` rows: every listed id is registered, `available` only if named. */
function adapterList(
	available: string[],
	unavailable: string[] = [],
): LocalBridgeAdapterInfo[] {
	return [
		...available.map((id) => ({ id, available: true })),
		...unavailable.map((id) => ({ id, available: false })),
	];
}

function jsonResponse(payload: unknown, status = 200): Response {
	return new Response(JSON.stringify(payload), {
		status,
		headers: { "Content-Type": "application/json" },
	});
}

function sseResponse(frames: string): Response {
	const encoder = new TextEncoder();
	const stream = new ReadableStream<Uint8Array>({
		start(controller) {
			controller.enqueue(encoder.encode(frames));
			controller.close();
		},
	});
	return new Response(stream, {
		status: 200,
		headers: { "Content-Type": "text/event-stream" },
	});
}

function chatLine(requestId: string): string {
	return JSON.stringify({
		type: "chat_request",
		requestId,
		messages: [{ role: "user", content: "hello local" }],
	});
}

beforeEach(() => {
	localStorage.clear();
	sessionStorage.clear();
});

afterEach(() => {
	localStorage.clear();
	sessionStorage.clear();
	vi.restoreAllMocks();
});

describe("LOCAL_BRIDGE_ADAPTER_FALLBACK_ORDER", () => {
	it("is the market-share order claude > codex > agy > grok > muse > gemini > opencode > local-openai", () => {
		expect([...LOCAL_BRIDGE_ADAPTER_FALLBACK_ORDER]).toEqual([
			"claude",
			"codex",
			"agy",
			"grok",
			"muse",
			"gemini",
			"opencode",
			"local-openai",
		]);
	});
});

describe("resolveAvailableLocalBridgeAdapter", () => {
	it("falls back to claude when agy is missing and claude + codex are installed", () => {
		expect(
			resolveAvailableLocalBridgeAdapter("agy", adapterList(["codex", "claude"], ["agy"])),
		).toEqual({ adapter: "claude", changed: true, from: "agy" });
	});

	it("falls back to codex when agy and claude are missing", () => {
		expect(
			resolveAvailableLocalBridgeAdapter(
				"agy",
				adapterList(["codex", "opencode"], ["agy", "claude"]),
			),
		).toEqual({ adapter: "codex", changed: true, from: "agy" });
	});

	it("falls back to grok when grok is the only installed CLI", () => {
		expect(
			resolveAvailableLocalBridgeAdapter(
				"agy",
				adapterList(["grok"], ["agy", "claude", "codex", "opencode"]),
			),
		).toEqual({ adapter: "grok", changed: true, from: "agy" });
	});

	it("falls back to muse when muse is the only installed CLI", () => {
		expect(
			resolveAvailableLocalBridgeAdapter(
				"agy",
				adapterList(["muse"], ["agy", "claude", "codex", "opencode"]),
			),
		).toEqual({ adapter: "muse", changed: true, from: "agy" });
	});

	it("lists grok and muse as builtin adapters, right after codex", () => {
		expect([...BUILTIN_ADAPTER_IDS]).toEqual([
			"agy",
			"claude",
			"codex",
			"grok",
			"muse",
			"opencode",
			"local-openai",
			"ssh",
		]);
		expect([...LOCAL_BRIDGE_ADAPTER_FALLBACK_ORDER]).toEqual([
			"claude",
			"codex",
			"agy",
			"grok",
			"muse",
			"gemini",
			"opencode",
			"local-openai",
		]);
	});

	it("prefers grok over muse, and both over gemini and opencode", () => {
		expect(
			resolveAvailableLocalBridgeAdapter(
				"agy",
				adapterList(["opencode", "gemini", "muse", "grok"], ["agy", "claude", "codex"]),
			),
		).toEqual({ adapter: "grok", changed: true, from: "agy" });
		expect(
			resolveAvailableLocalBridgeAdapter(
				"agy",
				adapterList(["opencode", "gemini", "muse"], ["agy", "claude", "codex", "grok"]),
			),
		).toEqual({ adapter: "muse", changed: true, from: "agy" });
	});

	it("keeps a selected grok or muse adapter that is installed", () => {
		for (const id of ["grok", "muse"]) {
			expect(
				resolveAvailableLocalBridgeAdapter(id, adapterList(["claude", "codex", "grok", "muse"])),
			).toEqual({ adapter: id, changed: false });
		}
	});

	it("prefers every fixed CLI over local-openai, whatever the server order", () => {
		expect(
			resolveAvailableLocalBridgeAdapter(
				"agy",
				adapterList(["local-openai", "opencode", "gemini"], ["agy"]),
			),
		).toEqual({ adapter: "gemini", changed: true, from: "agy" });
	});

	it("places unknown CLIs after the fixed order and before local-openai", () => {
		expect(
			resolveAvailableLocalBridgeAdapter(
				"agy",
				adapterList(["local-openai", "my-cli"], ["agy", "claude"]),
			),
		).toEqual({ adapter: "my-cli", changed: true, from: "agy" });
		expect(
			resolveAvailableLocalBridgeAdapter(
				"agy",
				adapterList(["my-cli", "opencode"], ["agy"]),
			),
		).toEqual({ adapter: "opencode", changed: true, from: "agy" });
	});

	it("never auto-switches to the unprobed local-openai when no CLI is installed", () => {
		expect(
			resolveAvailableLocalBridgeAdapter(
				"agy",
				adapterList(["local-openai"], ["agy", "claude", "codex", "opencode"]),
			),
		).toBeNull();
		expect(
			resolveAvailableLocalBridgeAdapter(
				"agy",
				adapterList(["local-openai"], ["agy", "claude"]),
				{ preferPriorityOrder: true },
			),
		).toBeNull();
	});

	it("keeps an explicitly chosen adapter that is installed", () => {
		expect(
			resolveAvailableLocalBridgeAdapter("agy", adapterList(["claude", "codex", "agy"])),
		).toEqual({ adapter: "agy", changed: false });
		expect(
			resolveAvailableLocalBridgeAdapter("local-openai", adapterList(["claude", "local-openai"])),
		).toEqual({ adapter: "local-openai", changed: false });
	});

	it("uses the priority order on first pairing even though the default agy is installed", () => {
		expect(
			resolveAvailableLocalBridgeAdapter("agy", adapterList(["agy", "claude", "codex"]), {
				preferPriorityOrder: true,
			}),
		).toEqual({ adapter: "claude", changed: true, from: "agy" });
		expect(
			resolveAvailableLocalBridgeAdapter("agy", adapterList(["agy", "opencode"]), {
				preferPriorityOrder: true,
			}),
		).toEqual({ adapter: "agy", changed: false });
	});

	it("never overrides remote SSH execution", () => {
		expect(
			resolveAvailableLocalBridgeAdapter("ssh", adapterList(["claude", "codex"], ["ssh"])),
		).toBeNull();
		expect(
			resolveAvailableLocalBridgeAdapter("ssh", adapterList(["claude"]), {
				preferPriorityOrder: true,
			}),
		).toBeNull();
	});

	it("never picks ssh as a fallback target", () => {
		expect(
			resolveAvailableLocalBridgeAdapter("agy", adapterList(["ssh"], ["agy", "claude"])),
		).toBeNull();
	});

	it("returns null for an empty list or when nothing is installed", () => {
		expect(resolveAvailableLocalBridgeAdapter("agy", [])).toBeNull();
		expect(
			resolveAvailableLocalBridgeAdapter("agy", adapterList([], ["agy", "claude"])),
		).toBeNull();
	});
});

describe("isLocalBridgeAdapterMissingError", () => {
	it("matches adapter-missing codes and spawn_failed ENOENT only", () => {
		expect(isLocalBridgeAdapterMissingError("adapter_unavailable")).toBe(true);
		expect(isLocalBridgeAdapterMissingError("invalid_adapter")).toBe(true);
		expect(
			isLocalBridgeAdapterMissingError(
				"spawn_failed",
				"Failed to start process: spawn agy ENOENT",
			),
		).toBe(true);
		expect(isLocalBridgeAdapterMissingError("spawn_failed", "EACCES")).toBe(false);
		expect(isLocalBridgeAdapterMissingError("cli_error", "spawn agy ENOENT")).toBe(false);
		expect(
			isLocalBridgeAdapterMissingError("process_exited_nonzero", "spawn rg ENOENT"),
		).toBe(false);
		expect(isLocalBridgeAdapterMissingError("cli_error", "exit code 1")).toBe(false);
		expect(isLocalBridgeAdapterMissingError("workspace_not_configured")).toBe(false);
		expect(isLocalBridgeAdapterMissingError("local_bridge_unauthorized")).toBe(false);
	});
});

describe("ensureAvailableLocalBridgeAdapter", () => {
	function adaptersFetch(payload: unknown, status = 200) {
		return vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
			expect(String(input)).toBe(`${BASE_URL}/v1/adapters`);
			expect(init?.headers).toMatchObject({ Authorization: "Bearer tok-ensure" });
			return jsonResponse(payload, status);
		});
	}

	beforeEach(() => {
		sessionStorage.setItem(LOCAL_BRIDGE_TOKEN_KEY, "tok-ensure");
	});

	it("saves the fallback adapter and clears the stale model", async () => {
		saveLocalBridgeConfig({
			baseUrl: BASE_URL,
			adapter: "agy",
			model: "gemini-3-pro",
			endpoint: "http://127.0.0.1:11434/v1",
			persistToken: false,
		});
		const fetchMock = adaptersFetch({
			adapters: adapterList(["claude", "codex"], ["agy"]),
		});
		const result = await ensureAvailableLocalBridgeAdapter({
			fetchImpl: fetchMock as typeof fetch,
		});
		expect(result).toEqual({ adapter: "claude", changed: true, from: "agy" });
		const saved = JSON.parse(localStorage.getItem(LOCAL_BRIDGE_CONFIG_KEY) ?? "{}");
		expect(saved.adapter).toBe("claude");
		expect(saved.model).toBeUndefined();
		// Unrelated fields survive the switch.
		expect(saved.endpoint).toBe("http://127.0.0.1:11434/v1");
		expect(saved.baseUrl).toBe(BASE_URL);
	});

	it("keeps the model when the chosen adapter is installed", async () => {
		saveLocalBridgeConfig({
			baseUrl: BASE_URL,
			adapter: "agy",
			model: "gemini-3-pro",
			persistToken: false,
		});
		const fetchMock = adaptersFetch({ adapters: adapterList(["claude", "agy"]) });
		const result = await ensureAvailableLocalBridgeAdapter({
			fetchImpl: fetchMock as typeof fetch,
		});
		expect(result).toEqual({ adapter: "agy", changed: false });
		const cfg = loadLocalBridgeConfig();
		expect(cfg.adapter).toBe("agy");
		expect(cfg.model).toBe("gemini-3-pro");
	});

	it("leaves the config untouched when /v1/adapters fails", async () => {
		saveLocalBridgeConfig({
			baseUrl: BASE_URL,
			adapter: "agy",
			model: "gemini-3-pro",
			persistToken: false,
		});
		const before = localStorage.getItem(LOCAL_BRIDGE_CONFIG_KEY);

		const http500 = adaptersFetch({ error: "boom" }, 500);
		expect(
			await ensureAvailableLocalBridgeAdapter({ fetchImpl: http500 as typeof fetch }),
		).toBeNull();
		expect(localStorage.getItem(LOCAL_BRIDGE_CONFIG_KEY)).toBe(before);

		const offline = vi.fn(async () => {
			throw new TypeError("Failed to fetch");
		});
		expect(
			await ensureAvailableLocalBridgeAdapter({
				fetchImpl: offline as unknown as typeof fetch,
			}),
		).toBeNull();
		expect(localStorage.getItem(LOCAL_BRIDGE_CONFIG_KEY)).toBe(before);
	});

	it("leaves the config untouched on an empty adapter list", async () => {
		saveLocalBridgeConfig({
			baseUrl: BASE_URL,
			adapter: "agy",
			model: "gemini-3-pro",
			persistToken: false,
		});
		const before = localStorage.getItem(LOCAL_BRIDGE_CONFIG_KEY);
		const fetchMock = adaptersFetch({ adapters: [] });
		expect(
			await ensureAvailableLocalBridgeAdapter({ fetchImpl: fetchMock as typeof fetch }),
		).toBeNull();
		expect(localStorage.getItem(LOCAL_BRIDGE_CONFIG_KEY)).toBe(before);
	});

	it("does not write a config when none was saved and nothing changes", async () => {
		const fetchMock = adaptersFetch({ adapters: adapterList(["agy", "opencode"]) });
		expect(
			await ensureAvailableLocalBridgeAdapter({ fetchImpl: fetchMock as typeof fetch }),
		).toEqual({ adapter: "agy", changed: false });
		expect(hasSavedLocalBridgeConfig()).toBe(false);
	});

	it("never overrides remote SSH execution (and does not even probe)", async () => {
		saveLocalBridgeConfig({
			baseUrl: BASE_URL,
			adapter: "ssh",
			target: "dev-box",
			persistToken: false,
		});
		const before = localStorage.getItem(LOCAL_BRIDGE_CONFIG_KEY);
		const fetchMock = vi.fn(async () =>
			jsonResponse({ adapters: adapterList(["claude", "codex"], ["ssh"]) }),
		);
		expect(
			await ensureAvailableLocalBridgeAdapter({
				fetchImpl: fetchMock as unknown as typeof fetch,
				preferPriorityOrder: true,
			}),
		).toBeNull();
		expect(fetchMock).not.toHaveBeenCalled();
		expect(localStorage.getItem(LOCAL_BRIDGE_CONFIG_KEY)).toBe(before);
	});

	it("returns null without a pairing token", async () => {
		sessionStorage.clear();
		const fetchMock = vi.fn(async () => jsonResponse({ adapters: adapterList(["claude"]) }));
		expect(
			await ensureAvailableLocalBridgeAdapter({
				fetchImpl: fetchMock as unknown as typeof fetch,
			}),
		).toBeNull();
		expect(fetchMock).not.toHaveBeenCalled();
	});
});

describe("chat turn adapter fallback (safety net)", () => {
	interface StreamCall {
		adapter?: string;
		model?: string;
	}

	function makeAgent(fetchMock: ReturnType<typeof vi.fn>) {
		const emitted: Array<Record<string, unknown>> = [];
		const agent = createLocalBridgeAgent({
			emit: (_event, payload) => {
				emitted.push(JSON.parse(payload) as Record<string, unknown>);
			},
			fetchImpl: fetchMock as unknown as typeof fetch,
		});
		return { agent, emitted };
	}

	async function waitForTerminal(emitted: Array<Record<string, unknown>>) {
		await vi.waitFor(() => {
			expect(emitted.some((e) => e.type === "finish" || e.type === "error")).toBe(true);
		});
	}

	beforeEach(() => {
		sessionStorage.setItem(LOCAL_BRIDGE_TOKEN_KEY, "tok-turn");
		saveLocalBridgeConfig({
			baseUrl: BASE_URL,
			adapter: "agy",
			model: "gemini-3-pro",
			persistToken: false,
		});
	});

	it("retries the turn once on the fallback adapter after HTTP 424 adapter_unavailable", async () => {
		const streamCalls: StreamCall[] = [];
		const urls: string[] = [];
		const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
			const url = String(input);
			urls.push(url);
			if (url.endsWith("/v1/chat/stream")) {
				const body = JSON.parse(String(init?.body ?? "{}")) as StreamCall;
				streamCalls.push({ adapter: body.adapter, model: body.model });
				if (body.adapter === "agy") {
					return jsonResponse(
						{
							error: "adapter_unavailable",
							message: "CLI adapter 'agy' is not installed on this device",
						},
						424,
					);
				}
				return sseResponse(
					`event: delta\ndata: ${JSON.stringify({ text: "from claude" })}\n\n` +
						"event: done\ndata: {}\n\n",
				);
			}
			if (url.endsWith("/v1/adapters")) {
				return jsonResponse({
					adapters: adapterList(["codex", "claude"], ["agy", "opencode"]),
				});
			}
			return new Response("not found", { status: 404 });
		});
		const { agent, emitted } = makeAgent(fetchMock);

		agent.sendLine(chatLine("req-fb-1"));
		await waitForTerminal(emitted);

		expect(emitted).toEqual([
			{ type: "text", requestId: "req-fb-1", text: "from claude" },
			{ type: "finish", requestId: "req-fb-1" },
		]);
		expect(streamCalls).toEqual([
			{ adapter: "agy", model: "gemini-3-pro" },
			{ adapter: "claude", model: undefined },
		]);
		expect(urls.filter((u) => u.endsWith("/v1/adapters")).length).toBe(1);
		const cfg = loadLocalBridgeConfig();
		expect(cfg.adapter).toBe("claude");
		expect(cfg.model).toBeUndefined();
	});

	it("falls back when the SSE stream reports the CLI binary as missing", async () => {
		const streamCalls: StreamCall[] = [];
		const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
			const url = String(input);
			if (url.endsWith("/v1/chat/stream")) {
				const body = JSON.parse(String(init?.body ?? "{}")) as StreamCall;
				streamCalls.push({ adapter: body.adapter, model: body.model });
				if (body.adapter === "agy") {
					return sseResponse(
						`event: error\ndata: ${JSON.stringify({
							code: "adapter_unavailable",
							message: "CLI binary 'agy' not found",
						})}\n\n`,
					);
				}
				return sseResponse(
					`event: delta\ndata: ${JSON.stringify({ text: "from codex" })}\n\n` +
						"event: done\ndata: {}\n\n",
				);
			}
			if (url.endsWith("/v1/adapters")) {
				// The bridge still lists agy as available: the run-time failure wins.
				return jsonResponse({ adapters: adapterList(["agy", "codex"], ["claude"]) });
			}
			return new Response("not found", { status: 404 });
		});
		const { agent, emitted } = makeAgent(fetchMock);

		agent.sendLine(chatLine("req-fb-sse"));
		await waitForTerminal(emitted);

		expect(emitted).toEqual([
			{ type: "text", requestId: "req-fb-sse", text: "from codex" },
			{ type: "finish", requestId: "req-fb-sse" },
		]);
		expect(streamCalls.map((c) => c.adapter)).toEqual(["agy", "codex"]);
		expect(loadLocalBridgeConfig().adapter).toBe("codex");
	});

	it("retries at most once: a failing fallback surfaces a single error", async () => {
		const streamAdapters: string[] = [];
		let adapterProbes = 0;
		const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
			const url = String(input);
			if (url.endsWith("/v1/chat/stream")) {
				const body = JSON.parse(String(init?.body ?? "{}")) as StreamCall;
				streamAdapters.push(String(body.adapter));
				return jsonResponse(
					{
						error: "adapter_unavailable",
						message: `CLI adapter '${body.adapter}' is not installed on this device`,
					},
					424,
				);
			}
			if (url.endsWith("/v1/adapters")) {
				adapterProbes += 1;
				return jsonResponse({ adapters: adapterList(["claude", "codex"], ["agy"]) });
			}
			return new Response("not found", { status: 404 });
		});
		const { agent, emitted } = makeAgent(fetchMock);

		agent.sendLine(chatLine("req-fb-once"));
		await waitForTerminal(emitted);
		await new Promise((resolve) => setTimeout(resolve, 30));

		expect(streamAdapters).toEqual(["agy", "claude"]);
		expect(adapterProbes).toBe(1);
		const terminal = emitted.filter((e) => e.type === "error" || e.type === "finish");
		expect(terminal.length).toBe(1);
		expect(terminal[0]).toMatchObject({
			type: "error",
			requestId: "req-fb-once",
			code: "adapter_unavailable",
		});
		// The fallback was missing too: the pre-switch adapter and model return.
		const cfg = loadLocalBridgeConfig();
		expect(cfg.adapter).toBe("agy");
		expect(cfg.model).toBe("gemini-3-pro");
	});

	it("does not flip-flop adapters when every spawn fails with ENOENT (missing cwd)", async () => {
		const streamAdapters: string[] = [];
		const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
			const url = String(input);
			if (url.endsWith("/v1/chat/stream")) {
				const body = JSON.parse(String(init?.body ?? "{}")) as StreamCall;
				streamAdapters.push(String(body.adapter));
				return sseResponse(
					`event: error\ndata: ${JSON.stringify({
						code: "spawn_failed",
						message: `Failed to start process: spawn ${body.adapter} ENOENT`,
					})}\n\n`,
				);
			}
			if (url.endsWith("/v1/adapters")) {
				return jsonResponse({ adapters: adapterList(["agy", "claude", "codex"]) });
			}
			return new Response("not found", { status: 404 });
		});
		const { agent, emitted } = makeAgent(fetchMock);

		for (const requestId of ["req-cwd-1", "req-cwd-2"]) {
			emitted.length = 0;
			agent.sendLine(chatLine(requestId));
			await waitForTerminal(emitted);
			await new Promise((resolve) => setTimeout(resolve, 30));
			expect(emitted.filter((e) => e.type === "error").length).toBe(1);
			const cfg = loadLocalBridgeConfig();
			expect(cfg.adapter).toBe("agy");
			expect(cfg.model).toBe("gemini-3-pro");
		}
		// Each turn starts from the saved adapter again instead of drifting.
		expect(streamAdapters).toEqual(["agy", "claude", "agy", "claude"]);
	});

	it("emits the original error when no other adapter is installed", async () => {
		const before = localStorage.getItem(LOCAL_BRIDGE_CONFIG_KEY);
		const streamAdapters: string[] = [];
		const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
			const url = String(input);
			if (url.endsWith("/v1/chat/stream")) {
				const body = JSON.parse(String(init?.body ?? "{}")) as StreamCall;
				streamAdapters.push(String(body.adapter));
				return jsonResponse(
					{
						error: "adapter_unavailable",
						message: "CLI adapter 'agy' is not installed on this device",
					},
					424,
				);
			}
			if (url.endsWith("/v1/adapters")) {
				return jsonResponse({ adapters: adapterList([], ["agy", "claude", "codex"]) });
			}
			return new Response("not found", { status: 404 });
		});
		const { agent, emitted } = makeAgent(fetchMock);

		agent.sendLine(chatLine("req-fb-none"));
		await waitForTerminal(emitted);

		expect(streamAdapters).toEqual(["agy"]);
		expect(emitted.length).toBe(1);
		expect(emitted[0]).toMatchObject({
			type: "error",
			requestId: "req-fb-none",
			code: "adapter_unavailable",
		});
		expect(String(emitted[0]?.message)).toContain(
			"CLI adapter 'agy' is not installed on this device",
		);
		expect(localStorage.getItem(LOCAL_BRIDGE_CONFIG_KEY)).toBe(before);
	});

	it("does not probe /v1/adapters on a normal turn or on unrelated errors", async () => {
		const urls: string[] = [];
		let failNext = false;
		const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
			const url = String(input);
			urls.push(url);
			if (url.endsWith("/v1/chat/stream")) {
				if (failNext) {
					return jsonResponse(
						{ error: "workspace_not_configured", message: "workspace_not_configured" },
						403,
					);
				}
				return sseResponse(
					`event: delta\ndata: ${JSON.stringify({ text: "ok" })}\n\n` +
						"event: done\ndata: {}\n\n",
				);
			}
			return new Response("not found", { status: 404 });
		});
		const { agent, emitted } = makeAgent(fetchMock);

		agent.sendLine(chatLine("req-normal"));
		await waitForTerminal(emitted);
		expect(emitted.at(-1)).toEqual({ type: "finish", requestId: "req-normal" });

		failNext = true;
		emitted.length = 0;
		agent.sendLine(chatLine("req-other-error"));
		await waitForTerminal(emitted);
		expect(emitted.at(-1)).toMatchObject({
			type: "error",
			code: "workspace_not_configured",
		});

		expect(urls.some((u) => u.endsWith("/v1/adapters"))).toBe(false);
		expect(loadLocalBridgeConfig().adapter).toBe("agy");
	});

	it("never falls back away from remote SSH execution", async () => {
		saveLocalBridgeConfig({
			baseUrl: BASE_URL,
			adapter: "ssh",
			target: "dev-box",
			persistToken: false,
		});
		const urls: string[] = [];
		const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
			const url = String(input);
			urls.push(url);
			if (url.endsWith("/v1/chat/stream")) {
				return jsonResponse(
					{ error: "adapter_unavailable", message: "ssh client is not installed" },
					424,
				);
			}
			return jsonResponse({ adapters: adapterList(["claude"], ["ssh"]) });
		});
		const { agent, emitted } = makeAgent(fetchMock);

		agent.sendLine(chatLine("req-ssh"));
		await waitForTerminal(emitted);

		expect(emitted.at(-1)).toMatchObject({ type: "error", code: "adapter_unavailable" });
		expect(urls.some((u) => u.endsWith("/v1/adapters"))).toBe(false);
		expect(loadLocalBridgeConfig().adapter).toBe("ssh");
	});

	it("R12 B2: delayed pre-chat Master snapshot and delayed ensureAvailableLocalBridgeAdapter do not overwrite a newer bridge target/config", async () => {
		const cfgA = {
			baseUrl: "http://127.0.0.1:4101",
			adapter: "agy" as const,
			model: "model-a",
			persistToken: true,
			transportMode: "http" as const,
		};
		const cfgB = {
			baseUrl: "http://127.0.0.1:4202",
			adapter: "codex" as const,
			model: "model-b",
			persistToken: true,
			transportMode: "http" as const,
		};
		saveLocalBridgeConfig(cfgA);
		sessionStorage.clear();
		localStorage.setItem(LOCAL_BRIDGE_TOKEN_KEY, "tok-bridge-a");

		// 1. Delayed pre-chat /v1/master-state/snapshot
		let resolveSnap!: (res: Response) => void;
		const snapGate = new Promise<Response>((resolve) => {
			resolveSnap = resolve;
		});
		const streamUrls: string[] = [];
		const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
			const url = String(input);
			if (url.includes("/v1/master-state/snapshot")) {
				return snapGate;
			}
			streamUrls.push(url);
			return sseResponse("event: done\ndata: {}\n\n");
		});
		const emitted: Record<string, unknown>[] = [];
		const agent = createLocalBridgeAgent({
			emit: (_event, payload) => {
				emitted.push(JSON.parse(payload) as Record<string, unknown>);
			},
			fetchImpl: fetchMock as typeof fetch,
		});

		agent.sendLine(chatLine("req-b2-snap"));
		await vi.waitFor(() => {
			expect(fetchMock).toHaveBeenCalledTimes(1);
		});

		// Switch to Bridge B while Bridge A's pre-chat snapshot is still in flight
		saveLocalBridgeConfig(cfgB);
		localStorage.setItem(LOCAL_BRIDGE_TOKEN_KEY, "tok-bridge-b");

		resolveSnap(
			jsonResponse({
				data: {
					settings: {
						bridgeAdapter: "claude",
						bridgeModel: "claude-stale-from-a",
					},
				},
			}),
		);
		await waitForTerminal(emitted);

		expect(emitted.at(-1)).toMatchObject({
			type: "error",
			requestId: "req-b2-snap",
			code: "local_bridge_unpaired",
		});
		expect(streamUrls).toEqual([]);
		// Bridge B's config must remain intact
		expect(loadLocalBridgeConfig().baseUrl).toBe(cfgB.baseUrl);
		expect(loadLocalBridgeConfig().adapter).toBe("codex");
		expect(loadLocalBridgeConfig().model).toBe("model-b");

		// 2. Delayed ensureAvailableLocalBridgeAdapter while switching back to Bridge C
		let resolveAdapters!: (res: Response) => void;
		const adaptersGate = new Promise<Response>((resolve) => {
			resolveAdapters = resolve;
		});
		const adaptersFetch = vi.fn(async () => adaptersGate);
		const ensurePromise = ensureAvailableLocalBridgeAdapter({
			baseUrl: cfgB.baseUrl,
			token: "tok-bridge-b",
			fetchImpl: adaptersFetch as typeof fetch,
		});
		await vi.waitFor(() => {
			expect(adaptersFetch).toHaveBeenCalledTimes(1);
		});

		const cfgC = {
			baseUrl: "http://127.0.0.1:4303",
			adapter: "agy" as const,
			model: "model-c",
			persistToken: true,
			transportMode: "http" as const,
		};
		saveLocalBridgeConfig(cfgC);

		resolveAdapters(
			jsonResponse({
				adapters: adapterList(["claude"], ["codex", "agy"]),
			}),
		);
		expect(await ensurePromise).toBeNull();
		expect(loadLocalBridgeConfig().baseUrl).toBe(cfgC.baseUrl);
		expect(loadLocalBridgeConfig().adapter).toBe("agy");
		expect(loadLocalBridgeConfig().model).toBe("model-c");
	});

	it("R12 r1 Blocker #1: delayed 424 adapter_unavailable from Bridge A after switching to Bridge B emits local_bridge_unpaired and does not probe or retry on Bridge B", async () => {
		const cfgA = {
			baseUrl: "http://127.0.0.1:4101",
			adapter: "agy" as const,
			model: "model-a",
			persistToken: true,
			transportMode: "http" as const,
		};
		const cfgB = {
			baseUrl: "http://127.0.0.1:4202",
			adapter: "codex" as const,
			model: "model-b",
			persistToken: true,
			transportMode: "http" as const,
		};
		saveLocalBridgeConfig(cfgA);
		sessionStorage.clear();
		setLocalBridgeToken("tok-bridge-a", true, getLocalBridgeTargetKey(cfgA));

		let resolveStreamA!: (res: Response) => void;
		const streamGateA = new Promise<Response>((resolve) => {
			resolveStreamA = resolve;
		});
		const calledUrls: string[] = [];
		const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
			const url = String(input);
			calledUrls.push(url);
			if (url.includes("/v1/master-state/snapshot")) {
				return jsonResponse({ data: { settings: {} } }, 200);
			}
			if (url === `${cfgA.baseUrl}/v1/chat/stream`) {
				return streamGateA;
			}
			if (url.endsWith("/v1/adapters")) {
				return jsonResponse({
					adapters: adapterList(["claude"], ["agy"]),
				});
			}
			return sseResponse(
				`event: delta\ndata: ${JSON.stringify({ text: "leaked to B" })}\n\n` +
					"event: done\ndata: {}\n\n",
			);
		});

		const { agent, emitted } = makeAgent(fetchMock);
		agent.sendLine(chatLine("req-r1-delayed-424"));

		await vi.waitFor(() => {
			expect(calledUrls).toContain(`${cfgA.baseUrl}/v1/chat/stream`);
		});

		// Switch active session to Bridge B while Bridge A's /v1/chat/stream is still in flight
		saveLocalBridgeConfig(cfgB);
		setLocalBridgeToken("tok-bridge-b", true, getLocalBridgeTargetKey(cfgB));

		// Now Bridge A responds with a delayed 424 adapter_unavailable
		resolveStreamA(
			jsonResponse(
				{
					error: "adapter_unavailable",
					message: "CLI adapter 'agy' is not installed on this device",
				},
				424,
			),
		);

		await waitForTerminal(emitted);
		await new Promise((resolve) => setTimeout(resolve, 30));

		expect(emitted.at(-1)).toMatchObject({
			type: "error",
			requestId: "req-r1-delayed-424",
			code: "local_bridge_unpaired",
		});
		expect(calledUrls.some((u) => u.endsWith("/v1/adapters"))).toBe(false);
		expect(calledUrls.some((u) => u.startsWith(cfgB.baseUrl))).toBe(false);
		expect(loadLocalBridgeConfig().baseUrl).toBe(cfgB.baseUrl);
		expect(loadLocalBridgeConfig().adapter).toBe("codex");
		expect(loadLocalBridgeConfig().model).toBe("model-b");
	});

	it("R14 N3: Capacitor native mobile fast token lookup agrees with getMobileBridgeTransportPolicy and skips HTTP restore", async () => {
		localStorage.clear();
		sessionStorage.clear();
		const win = window as unknown as {
			Capacitor?: { isNativePlatform?: () => boolean; getPlatform?: () => string };
		};
		const prevCap = win.Capacitor;
		win.Capacitor = {
			isNativePlatform: () => true,
			getPlatform: () => "android",
		};
		try {
			localStorage.setItem(
				LOCAL_BRIDGE_CONFIG_KEY,
				JSON.stringify({
					baseUrl: "http://127.0.0.1:3940",
					adapter: "agy",
					persistToken: true,
					transportMode: "http",
				}),
			);
			localStorage.setItem(LOCAL_BRIDGE_TOKEN_KEY, "tok_legacy_http");
			localStorage.setItem(
				LOCAL_BRIDGE_TOKEN_TARGET_KEY,
				"http|http://127.0.0.1:3940",
			);

			const restoreMock = vi.fn(async () => true);
			const stored: string[] = ["local-bridge"];
			const status = await syncWebChatEngineWithAuth({
				readStored: () => stored[stored.length - 1] as "local-bridge" | "direct",
				store: (next) => stored.push(next),
				resolveEngine: () => "direct",
				canAutoStartDesktopBridge: () => false,
				restoreLocalBridge: restoreMock,
			});

			expect(status).toBe("direct");
			expect(restoreMock).not.toHaveBeenCalled();
		} finally {
			if (prevCap === undefined) {
				delete win.Capacitor;
			} else {
				win.Capacitor = prevCap;
			}
		}
	});
});
