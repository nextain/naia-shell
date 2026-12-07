import { describe, expect, it, vi } from "vitest";
import {
	chatLocalBridgeLlm,
	fetchLocalBridgeBrowserStatus,
	fetchLocalBridgeBrowserTargets,
	fetchLocalBridgeExecStatus,
	fetchLocalBridgeLlmProviders,
	navigateLocalBridgeBrowser,
	probeLocalBridgeCapabilities,
	runLocalBridgeExec,
	screenshotLocalBridgeBrowser,
	snapshotLocalBridgeBrowser,
} from "../local-bridge-capabilities";

function jsonResponse(body: unknown, status = 200): Response {
	return new Response(JSON.stringify(body), {
		status,
		headers: { "Content-Type": "application/json" },
	});
}

describe("local-bridge-capabilities (Phase 1-3 client)", () => {
	const baseOpts = {
		baseUrl: "http://127.0.0.1:4318/",
		token: "test-bearer-token",
	};

	it("probes exec, local LLM providers, and browser CDP status in parallel", async () => {
		const fetchImpl = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
			const url = String(input);
			expect((init?.headers as Record<string, string>)?.Authorization).toBe(
				"Bearer test-bearer-token",
			);
			if (url.endsWith("/v1/exec/status")) {
				return jsonResponse({
					enabled: true,
					workspaceRoot: "/workspace",
					defaultTimeoutMs: 60000,
					maxTimeoutMs: 600000,
					recentCount: 2,
				});
			}
			if (url.endsWith("/v1/llm/providers")) {
				return jsonResponse({
					providers: [
						{
							id: "ollama",
							name: "Ollama",
							endpoint: "http://127.0.0.1:11434/v1",
							reachable: true,
							models: ["qwen3:8b"],
						},
					],
				});
			}
			if (url.endsWith("/v1/browser/status")) {
				return jsonResponse({
					enabled: true,
					cdpUrl: "http://127.0.0.1:9222",
					reachable: true,
					browser: "Chrome/135.0",
				});
			}
			return jsonResponse({ error: "not_found" }, 404);
		}) as unknown as typeof fetch;

		const snap = await probeLocalBridgeCapabilities({ ...baseOpts, fetchImpl });
		expect(snap.exec?.enabled).toBe(true);
		expect(snap.exec?.workspaceRoot).toBe("/workspace");
		expect(snap.llmProviders).toHaveLength(1);
		expect(snap.llmProviders[0]?.id).toBe("ollama");
		expect(snap.browser?.reachable).toBe(true);
	});

	it("degrades gracefully when bridge is unpaired or endpoints return 404", async () => {
		const fetchImpl = vi.fn(async () => jsonResponse({ error: "not_found" }, 404)) as unknown as typeof fetch;
		const unpaired = await probeLocalBridgeCapabilities({
			baseUrl: "http://127.0.0.1:4318",
			token: null,
			fetchImpl,
		});
		expect(unpaired).toEqual({ exec: null, llmProviders: [], browser: null });
		expect(fetchImpl).not.toHaveBeenCalled();

		const olderBridge = await probeLocalBridgeCapabilities({ ...baseOpts, fetchImpl });
		expect(olderBridge).toEqual({ exec: null, llmProviders: [], browser: null });
	});

	it("runs POST /v1/exec and propagates error codes on 403/400", async () => {
		const fetchImpl = vi.fn(async (_url: RequestInfo | URL, init?: RequestInit) => {
			const payload = JSON.parse(String(init?.body)) as { command: string };
			if (payload.command === "blocked") {
				return jsonResponse({ error: "exec_disabled" }, 403);
			}
			return jsonResponse({
				ok: true,
				exitCode: 0,
				signal: null,
				timedOut: false,
				stdout: "hello\n",
				stderr: "",
				truncated: false,
				durationMs: 12,
				cwd: "/workspace",
			});
		}) as unknown as typeof fetch;

		const okRes = await runLocalBridgeExec(
			{ command: "echo", args: ["hello"] },
			{ ...baseOpts, fetchImpl },
		);
		expect(okRes.ok).toBe(true);
		expect(okRes.stdout).toBe("hello\n");

		await expect(
			runLocalBridgeExec({ command: "blocked" }, { ...baseOpts, fetchImpl }),
		).rejects.toThrow("exec_disabled");
	});

	it("proxies POST /v1/llm/chat/completions with tool_calls", async () => {
		const fetchImpl = vi.fn(async () =>
			jsonResponse({
				id: "chatcmpl-1",
				choices: [
					{
						message: {
							role: "assistant",
							content: null,
							tool_calls: [{ id: "call_1", function: { name: "read_file", arguments: "{}" } }],
						},
					},
				],
			}),
		) as unknown as typeof fetch;

		const res = await chatLocalBridgeLlm(
			{
				model: "qwen3:8b",
				messages: [{ role: "user", content: "hi" }],
				tools: [{ type: "function", function: { name: "read_file" } }],
			},
			{ ...baseOpts, fetchImpl },
		);
		expect(res.id).toBe("chatcmpl-1");

		await expect(
			chatLocalBridgeLlm(
				{
					model: "qwen3:8b",
					messages: [{ role: "user", content: "hi" }],
					stream: true,
				},
				{ ...baseOpts, fetchImpl },
			),
		).rejects.toThrow(/stream: true/);
	});

	it("calls browser targets, navigate, snapshot, and screenshot endpoints", async () => {
		const fetchImpl = vi.fn(async (input: RequestInfo | URL) => {
			const url = String(input);
			if (url.endsWith("/v1/browser/targets")) {
				return jsonResponse({
					targets: [{ id: "t1", type: "page", title: "NAIA", url: "https://naia.land" }],
				});
			}
			if (url.endsWith("/v1/browser/navigate")) {
				return jsonResponse({ ok: true, url: "https://example.com", targetId: "t1" });
			}
			if (url.endsWith("/v1/browser/snapshot")) {
				return jsonResponse({ title: "Example", url: "https://example.com", text: "Hello DOM" });
			}
			if (url.endsWith("/v1/browser/screenshot")) {
				return jsonResponse({ mimeType: "image/png", dataBase64: "iVBORw0KGgo=" });
			}
			return jsonResponse({}, 404);
		}) as unknown as typeof fetch;

		const targets = await fetchLocalBridgeBrowserTargets({ ...baseOpts, fetchImpl });
		expect(targets[0]?.id).toBe("t1");
		const nav = await navigateLocalBridgeBrowser({ url: "https://example.com" }, { ...baseOpts, fetchImpl });
		expect(nav.ok).toBe(true);
		const snap = await snapshotLocalBridgeBrowser({ targetId: "t1" }, { ...baseOpts, fetchImpl });
		expect(snap.text).toBe("Hello DOM");
		const shot = await screenshotLocalBridgeBrowser({ targetId: "t1" }, { ...baseOpts, fetchImpl });
		expect(shot.mimeType).toBe("image/png");
		expect(shot.dataBase64).toBe("iVBORw0KGgo=");
	});

	it("handles individual status helpers cleanly", async () => {
		const fetchImpl = vi.fn(async () => {
			throw new Error("ECONNREFUSED");
		}) as unknown as typeof fetch;
		expect(await fetchLocalBridgeExecStatus({ ...baseOpts, fetchImpl })).toBeNull();
		expect(await fetchLocalBridgeLlmProviders({ ...baseOpts, fetchImpl })).toEqual([]);
		expect(await fetchLocalBridgeBrowserStatus({ ...baseOpts, fetchImpl })).toBeNull();
	});

	it("[R17-M1] forwards gpuIndex in chatLocalBridgeLlm payload when defined and omits when undefined", async () => {
		const capturedBodies: Array<Record<string, unknown>> = [];
		const fetchImpl = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
			capturedBodies.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
			return jsonResponse({ id: "chatcmpl-gpu", choices: [] });
		}) as unknown as typeof fetch;

		await chatLocalBridgeLlm(
			{
				model: "qwen3:8b",
				messages: [{ role: "user", content: "hi" }],
				gpuIndex: 1,
			},
			{ ...baseOpts, fetchImpl },
		);
		await chatLocalBridgeLlm(
			{
				model: "qwen3:8b",
				messages: [{ role: "user", content: "hi" }],
			},
			{ ...baseOpts, fetchImpl },
		);

		expect(capturedBodies[0]?.gpuIndex).toBe(1);
		expect("gpuIndex" in (capturedBodies[1] ?? {})).toBe(false);
	});
});
