// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	clearLocalBridgeToken,
	createLocalBridgeAgent,
	saveLocalBridgeConfig,
	LOCAL_BRIDGE_TOKEN_KEY,
} from "../local-bridge-client";

function chatLine(requestId: string): string {
	return JSON.stringify({
		type: "chat_request",
		requestId,
		messages: [{ role: "user", content: "자기소개 파일 만들어줘" }],
	});
}

describe("local-bridge direct-HTTP turn deadline (3-3 hang: next request must not block)", () => {
	beforeEach(() => {
		localStorage.clear();
		sessionStorage.clear();
		vi.restoreAllMocks();
	});

	afterEach(() => {
		localStorage.clear();
		sessionStorage.clear();
		vi.restoreAllMocks();
	});

	it("ends a never-ending SSE stream with a turn_timeout error (finish or error always arrives)", async () => {
		saveLocalBridgeConfig({
			baseUrl: "http://127.0.0.1:3940",
			adapter: "claude",
			persistToken: false,
		});
		sessionStorage.setItem(LOCAL_BRIDGE_TOKEN_KEY, "tok-deadline");

		// Bridge emits hook-style status then stalls forever (3-3 shape: no delta, no done).
		const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
			const url = String(input);
			if (url.endsWith("/v1/chat/stream")) {
				const stream = new ReadableStream<Uint8Array>({
					start(controller) {
						controller.enqueue(
							new TextEncoder().encode(
								`event: status\ndata: {"stage":"spawn","summary":"CLI started"}\n\n`,
							),
						);
						// Never enqueues done/error and never closes: hung turn.
					},
				});
				return new Response(stream, {
					status: 200,
					headers: { "Content-Type": "text/event-stream" },
				});
			}
			if (url.endsWith("/v1/chat/abort")) {
				return new Response(JSON.stringify({ ok: true, aborted: true }), { status: 200 });
			}
			return new Response("not found", { status: 404 });
		});

		const emitted: Array<Record<string, unknown>> = [];
		const agent = createLocalBridgeAgent({
			emit: (_event, payload) => {
				emitted.push(JSON.parse(payload) as Record<string, unknown>);
			},
			fetchImpl: fetchMock as typeof fetch,
			streamTimeoutMs: 300,
		});

		agent.sendLine(chatLine("req-hang-1"));
		await vi.waitFor(
			() => {
				expect(
					emitted.some((e) => e.type === "finish" || e.type === "error"),
				).toBe(true);
			},
			{ timeout: 5_000, interval: 50 },
		);

		const terminal = emitted.filter((e) => e.type === "finish" || e.type === "error");
		expect(terminal.length).toBe(1);
		if (terminal[0]?.type === "error") {
			expect(terminal[0]).toMatchObject({ requestId: "req-hang-1", code: "turn_timeout" });
			expect(String(terminal[0]?.message ?? "")).not.toContain('"type"');
		}
	}, 15_000);
});
