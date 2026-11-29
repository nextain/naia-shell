import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type WorkerLike, createAgentBridge } from "../agent-bridge";
import {
	getVivariSessionSnapshot,
	resetVivariSessionMonitorForTests,
} from "../vivari-session-monitor";
import { createMemoryWebFs } from "../web-fs";

function makeFakeWorker() {
	let port: MessagePort | null = null;
	const worker: WorkerLike = {
		postMessage(message: unknown, transfer?: Transferable[]) {
			const msg = message as { kind?: string };
			if (msg?.kind === "naia-agent-connect" && transfer?.[0]) {
				port = transfer[0] as MessagePort;
				port.start?.();
			}
		},
		addEventListener() {},
	};
	return {
		worker,
		emitFromWorker(chunk: Record<string, unknown>) {
			if (!port) throw new Error("worker port not ready");
			port.postMessage(JSON.stringify(chunk));
		},
	};
}

describe("agent-bridge -> vivari-session-monitor live feed (Fix 5)", () => {
	beforeEach(() => {
		resetVivariSessionMonitorForTests();
	});

	afterEach(() => {
		resetVivariSessionMonitorForTests();
	});

	it("feeds turn_started, tool_call, tool_result, and finish into session monitor without leaking secrets", async () => {
		const fake = makeFakeWorker();
		const emitted: unknown[] = [];
		const bridge = createAgentBridge({
			createWorker: () => fake.worker,
			emit: (event, payload) => emitted.push({ event, payload }),
			getFs: () => createMemoryWebFs(),
		});
		bridge.start({ model: null });

		bridge.sendLine(
			JSON.stringify({
				type: "chat_request",
				requestId: "req-live-1",
				messages: [
					{
						role: "user",
						content: "Check docs with key sk-secret1234567890",
					},
				],
			}),
		);

		let snap = getVivariSessionSnapshot();
		expect(snap.status).toBe("running");
		expect(snap.activeRequestId).toBe("req-live-1");
		const startEvt = snap.events.find((e) => e.kind === "turn_started");
		expect(startEvt).toBeDefined();
		expect(startEvt?.summary).not.toContain("sk-secret1234567890");

		fake.emitFromWorker({
			type: "tool_call",
			requestId: "req-live-1",
			toolName: "skill_ax_write_doc",
			args: { apiKey: "naia_super_secret" },
		});
		fake.emitFromWorker({
			type: "tool_result",
			requestId: "req-live-1",
			toolName: "skill_ax_write_doc",
			result: "Bearer topsecret_token",
		});
		fake.emitFromWorker({
			type: "finish",
			requestId: "req-live-1",
		});

		await vi.waitFor(() => {
			const s = getVivariSessionSnapshot();
			expect(s.status).toBe("idle");
			expect(s.turnCount).toBe(1);
		});

		snap = getVivariSessionSnapshot();
		expect(snap.activeRequestId).toBeNull();
		const toolCallEvt = snap.events.find((e) => e.kind === "tool_call");
		const toolResEvt = snap.events.find((e) => e.kind === "tool_result");
		const completeEvt = snap.events.find((e) => e.kind === "turn_complete");
		expect(toolCallEvt?.summary).toContain("skill_ax_write_doc");
		expect(toolCallEvt?.summary).not.toContain("naia_super_secret");
		expect(toolResEvt?.summary).toContain("skill_ax_write_doc");
		expect(toolResEvt?.summary).not.toContain("topsecret_token");
		expect(completeEvt).toBeDefined();
	});

	it("transitions monitor to error on non-401 error chunk", async () => {
		const fake = makeFakeWorker();
		const bridge = createAgentBridge({
			createWorker: () => fake.worker,
			emit: () => {},
			getFs: () => createMemoryWebFs(),
		});
		bridge.start({ model: null });

		bridge.sendLine(
			JSON.stringify({
				type: "chat_request",
				requestId: "req-err-1",
				messages: [{ role: "user", content: "hi" }],
			}),
		);

		fake.emitFromWorker({
			type: "error",
			requestId: "req-err-1",
			message: "upstream 500 failure",
		});

		await vi.waitFor(() => {
			const s = getVivariSessionSnapshot();
			expect(s.status).toBe("error");
			expect(s.activeRequestId).toBeNull();
		});
		const errEvt = getVivariSessionSnapshot().events.find(
			(e) => e.kind === "error",
		);
		expect(errEvt?.summary).toContain("500");
	});

	it("keeps monitor status running with remaining requestId when overlapping turns finish/cancel/error", async () => {
		const fake = makeFakeWorker();
		const bridge = createAgentBridge({
			createWorker: () => fake.worker,
			emit: () => {},
			getFs: () => createMemoryWebFs(),
		});
		bridge.start({ model: null });

		bridge.sendLine(
			JSON.stringify({
				type: "chat_request",
				requestId: "req-overlap-1",
				messages: [{ role: "user", content: "first" }],
			}),
		);
		bridge.sendLine(
			JSON.stringify({
				type: "chat_request",
				requestId: "req-overlap-2",
				messages: [{ role: "user", content: "second" }],
			}),
		);

		// Finish first while second is still active -> must remain running with req-overlap-2
		fake.emitFromWorker({ type: "finish", requestId: "req-overlap-1" });
		await vi.waitFor(() => {
			const s = getVivariSessionSnapshot();
			expect(s.status).toBe("running");
			expect(s.activeRequestId).toBe("req-overlap-2");
		});

		// Finish second -> now idle
		fake.emitFromWorker({ type: "finish", requestId: "req-overlap-2" });
		await vi.waitFor(() => {
			const s = getVivariSessionSnapshot();
			expect(s.status).toBe("idle");
			expect(s.activeRequestId).toBeNull();
		});
	});
});
