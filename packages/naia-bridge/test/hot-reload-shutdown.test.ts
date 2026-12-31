import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createBridgeServer, type BridgeServerHandle } from "../src/server.js";

const handles: BridgeServerHandle[] = [];
const dirs: string[] = [];
async function setup(options: Partial<Parameters<typeof createBridgeServer>[0]> = {}) {
	const stateDir = await mkdtemp(path.join(os.tmpdir(), "bridge-reload-"));
	dirs.push(stateDir);
	const handle = await createBridgeServer({ host: "127.0.0.1", port: 0, stateDir, ...options });
	handles.push(handle);
	return handle;
}
afterEach(async () => {
	for (const handle of handles.splice(0)) await handle.drainAndClose({ graceMs: 0 });
	for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true });
});

describe("runtime configuration and shutdown", () => {
	it("switches proxy and stream models and toggles voice", async () => {
		const models: string[] = [];
		const upstream = vi.fn(async (_url: RequestInfo | URL, init?: RequestInit) => {
			const body = JSON.parse(String(init?.body));
			models.push(body.model);
			if (body.stream) return new Response('data: [DONE]\n\n', { headers: { "content-type": "text/event-stream" } });
			return Response.json({ choices: [] });
		});
		const voice = vi.fn(async () => new Response("audio", { headers: { "content-type": "audio/wav" } }));
		const handle = await setup({ fetchImpl: upstream as typeof fetch, localVoiceFetchImpl: voice as typeof fetch });
		const base = `http://127.0.0.1:${handle.port}`;
		const pair = await fetch(base + "/v1/pair/exchange", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ code: handle.pairingCode }) });
		const { token } = await pair.json() as { token: string };
		const post = (route: string, body: object) => fetch(base + route, { method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: JSON.stringify(body) });
		const common = { endpoint: "http://127.0.0.1:12345", messages: [{ role: "user", content: "hi" }] };
		handle.updateRuntimeConfig({ selectedModel: "one" });
		for (const model of [undefined, "", "   "]) {
			const res = await post("/v1/llm/chat/completions", { ...common, model });
			expect(res.status).toBe(200); await res.text();
			expect(models.at(-1)).toBe("one");
		}
		handle.updateRuntimeConfig({ selectedModel: "two" });
		for (const [model, expected] of [[undefined, "two"], ["explicit", "explicit"]] as const) {
			const res = await post("/v1/llm/chat/completions", { ...common, model });
			expect(res.status).toBe(200); await res.text(); expect(models.at(-1)).toBe(expected);
			const stream = await post("/v1/chat/stream", { ...common, adapter: "local-openai", model });
			expect(stream.status).toBe(200); await stream.text(); expect(models.at(-1)).toBe(expected);
		}
		for (const model of ["", "   "]) {
			const res = await post("/v1/chat/stream", { ...common, adapter: "local-openai", model });
			expect(res.status).toBe(400); expect(await res.json()).toMatchObject({ error: "invalid_model" });
		}
		handle.updateRuntimeConfig({ selectedModel: "" });
		const fallback = await post("/v1/llm/chat/completions", common);
		expect(fallback.status).toBe(200); await fallback.text(); expect(models.at(-1)).toBe("default");
		handle.updateRuntimeConfig({ voiceEnabled: false });
		const disabled = await post("/v1/voice/speech", { input: "hello" });
		expect(disabled.status).toBe(503); expect(await disabled.json()).toEqual({ error: "voice_disabled" });
		handle.updateRuntimeConfig({ voiceEnabled: true });
		const enabled = await post("/v1/voice/speech", { input: "hello" });
		expect(enabled.status).toBe(200); await enabled.text();
	});
	it("validates updates and preserves immutable snapshots", async () => {
		const handle = await setup();
		const old = handle.getRuntimeConfig();
		expect(() => handle.updateRuntimeConfig({ unknown: true } as any)).toThrow();
		for (const selectedModel of ["bad model!", "-flag"]) {
			expect(() => handle.updateRuntimeConfig({ selectedModel })).toThrow();
		}
		const current = handle.updateRuntimeConfig({ selectedModel: "model-one" });
		expect(Object.isFrozen(current)).toBe(true);
		expect(old.selectedModel).toBeUndefined();
		expect(handle.updateRuntimeConfig({ selectedModel: "" }).selectedModel).toBeUndefined();
	});

	it.each(["active", "standby"])("releases only an owned active lease (%s)", async (mode) => {
		const leaseManager = {
			getLeaseStatus: vi.fn(() => ({ mode, expired: false })),
			releaseLease: vi.fn(async () => ({})),
		};
		const handle = await setup({ leaseManager: leaseManager as any, leaseOwnerId: "bridge" });
		await handle.drainAndClose();
		if (mode === "active") expect(leaseManager.releaseLease).toHaveBeenCalledWith({ ownerId: "bridge" });
		else expect(leaseManager.releaseLease).not.toHaveBeenCalled();
	});

	it("forwards custom provider discovery into hardware recommendations", async () => {
		const upstream = vi.fn(async () => Response.json({ data: [{ id: "muse-glimmer-1.5" }] }));
		const handle = await setup({
			fetchImpl: upstream as typeof fetch,
			nvidiaSmiRunner: async () => "0, NVIDIA GeForce RTX 3090, 24576, 12000, 12576, 5\n",
			localVoiceFetchImpl: (async () => { throw new Error("offline"); }) as typeof fetch,
		});
		handle.updateRuntimeConfig({ localLlmProviders: [{ id: "vllm", name: "custom", endpoint: "http://127.0.0.1:12345" }] });
		const base = `http://127.0.0.1:${handle.port}`;
		const pair = await fetch(base + "/v1/pair/exchange", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ code: handle.pairingCode }) });
		const { token } = await pair.json() as { token: string };
		const response = await fetch(base + "/v1/hardware?include_llm=1", { headers: { authorization: `Bearer ${token}` } });
		const body = await response.json() as any;
		expect(upstream.mock.calls.some((call) => String(call[0]).includes("127.0.0.1:12345"))).toBe(true);
		expect(body.recommendedModels.installStatus.some((item: any) => item.installed)).toBe(true);
	});

	it("drains in-flight relay work and is idempotent", async () => {
		const handle = await setup();
		let count = 1;
		const relay = { inFlightCount: () => count, stopAccepting: vi.fn(), abortInFlight: vi.fn(), close: vi.fn(async () => {}) };
		const abort = vi.spyOn(handle.executionManager, "abortAll");
		setTimeout(() => { count = 0; }, 10);
		const first = handle.drainAndClose({ graceMs: 200, relayClient: relay });
		expect(handle.drainAndClose({ relayClient: relay })).toBe(first);
		expect(await first).toEqual({ forcedAbort: false });
		expect(relay.close).toHaveBeenCalledWith({ abortActive: false });
		expect(relay.abortInFlight).not.toHaveBeenCalled();
		expect(abort).not.toHaveBeenCalled();
	});

	it("aborts stalled work and still closes when cleanup rejects", async () => {
		const handle = await setup();
		let count = 1;
		const relay = {
			inFlightCount: () => count,
			stopAccepting: vi.fn(),
			abortInFlight: vi.fn(() => { count = 0; }),
			close: vi.fn(async () => { throw new Error("relay failed"); }),
		};
		vi.spyOn(handle.auditLogger, "flush").mockRejectedValue(new Error("flush failed"));
		expect(await handle.drainAndClose({ graceMs: 1, relayClient: relay })).toEqual({ forcedAbort: true });
		expect(relay.abortInFlight).toHaveBeenCalledOnce();
		expect(relay.close).toHaveBeenCalledWith({ abortActive: false });
	});

	it.each(["relay", "audit"])("handles a %s rejection after the safety deadline", async (kind) => {
		const handle = await setup();
		let rejectLate!: (error: Error) => void;
		const late = new Promise<void>((_resolve, reject) => { rejectLate = reject; });
		const relay = { inFlightCount: () => 0, stopAccepting: vi.fn(), abortInFlight: vi.fn(), close: vi.fn(() => kind === "relay" ? late : Promise.resolve()) };
		if (kind === "audit") vi.spyOn(handle.auditLogger, "flush").mockReturnValue(late);
		await handle.drainAndClose({ graceMs: 0, relayClient: relay });
		rejectLate(new Error("late rejection"));
		await new Promise((resolve) => setTimeout(resolve, 20));
	}, 10000);
});
