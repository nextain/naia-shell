import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { defaultExtractSessionId } from "../src/adapter-registry.js";
import { createAgyJsonlLineParser, validateSessionId } from "../src/adapters.js";
import { type BridgeServerHandle, createBridgeServer } from "../src/server.js";

// Real `agy --input-format stream-json --output-format stream-json` NDJSON fixture
// captured from E2E scenario1-sse.log
const REAL_AGY_NDJSON_LINES = [
	JSON.stringify({
		event: "init",
		conversation_id: "e6c4d83d-72da-4d90-a9b2-a05c223fb52d",
		init: {
			cwd: "/data/tmp/naia-bridge-real-e2e/sandbox-ws",
			tools: ["read_file", "edit_file", "run_command"],
			permission_mode: "always-proceed",
		},
	}),
	JSON.stringify({
		event: "step_update",
		step_update: {
			conversation_id: "e6c4d83d-72da-4d90-a9b2-a05c223fb52d",
			step_index: 0,
			state: "DONE",
			step_type: "user_input",
		},
	}),
	JSON.stringify({
		event: "step_update",
		step_update: {
			conversation_id: "e6c4d83d-72da-4d90-a9b2-a05c223fb52d",
			step_index: 1,
			state: "DONE",
			step_type: "agent_response",
			duration_seconds: 3.573690189,
			usage: { input_tokens: 9225, output_tokens: 135, total_tokens: 9360 },
		},
	}),
	JSON.stringify({
		event: "step_update",
		step_update: {
			conversation_id: "e6c4d83d-72da-4d90-a9b2-a05c223fb52d",
			step_index: 2,
			state: "ACTIVE",
			step_type: "tool",
			tool_name: "read_file",
			tool_info: {
				name: "read_file",
				parameters: { Path: "/data/tmp/naia-bridge-real-e2e/sandbox-ws/math.mjs" },
			},
		},
	}),
	JSON.stringify({
		event: "step_update",
		step_update: {
			conversation_id: "e6c4d83d-72da-4d90-a9b2-a05c223fb52d",
			step_index: 2,
			state: "DONE",
			step_type: "tool",
			tool_name: "read_file",
			duration_seconds: 0.545331204,
			tool_info: {
				name: "read_file",
				parameters: { Path: "/data/tmp/naia-bridge-real-e2e/sandbox-ws/math.mjs" },
				output: "7 lines, 98 bytes",
			},
		},
	}),
	JSON.stringify({
		event: "step_update",
		step_update: {
			conversation_id: "e6c4d83d-72da-4d90-a9b2-a05c223fb52d",
			step_index: 7,
			state: "ACTIVE",
			step_type: "tool",
			tool_name: "run_command",
			tool_info: {
				name: "run_command",
				parameters: { CommandLine: "node --test math.test.mjs" },
			},
		},
	}),
	JSON.stringify({
		event: "step_update",
		step_update: {
			conversation_id: "e6c4d83d-72da-4d90-a9b2-a05c223fb52d",
			step_index: 7,
			state: "DONE",
			step_type: "tool",
			tool_name: "run_command",
			duration_seconds: 0.378037798,
			tool_info: {
				name: "run_command",
				parameters: { CommandLine: "node --test math.test.mjs" },
				output: "Command exited with code 0.",
			},
		},
	}),
	JSON.stringify({
		event: "step_update",
		step_update: {
			conversation_id: "e6c4d83d-72da-4d90-a9b2-a05c223fb52d",
			step_index: 8,
			state: "ACTIVE",
			step_type: "agent_response",
			text_delta: "Fixed the `add` function",
		},
	}),
	JSON.stringify({
		event: "step_update",
		step_update: {
			conversation_id: "e6c4d83d-72da-4d90-a9b2-a05c223fb52d",
			step_index: 8,
			state: "ACTIVE",
			step_type: "agent_response",
			text_delta: " in math.mjs to return `a + b`.",
		},
	}),
	JSON.stringify({
		event: "step_update",
		step_update: {
			conversation_id: "e6c4d83d-72da-4d90-a9b2-a05c223fb52d",
			step_index: 8,
			state: "DONE",
			step_type: "agent_response",
			text_delta: "\n",
			duration_seconds: 3.455714689,
		},
	}),
	JSON.stringify({
		event: "result",
		result: {
			conversation_id: "e6c4d83d-72da-4d90-a9b2-a05c223fb52d",
			status: "SUCCESS",
			response: "Fixed the `add` function in math.mjs to return `a + b`.\n",
			duration_seconds: 15.214055707,
			num_turns: 1,
		},
	}),
];

async function pairAndGetToken(port: number, pairingCode: string): Promise<string> {
	const res = await fetch(`http://127.0.0.1:${port}/v1/pair/exchange`, {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify({ code: pairingCode }),
	});
	expect(res.status).toBe(200);
	const data = (await res.json()) as { token: string };
	return data.token;
}

function parseSseEvents(raw: string): Array<{ event: string; data: Record<string, unknown> }> {
	const events: Array<{ event: string; data: Record<string, unknown> }> = [];
	let currentEvent = "message";
	for (const line of raw.split(/\r?\n/)) {
		if (line === "") {
			currentEvent = "message";
			continue;
		}
		if (line.startsWith("event:")) {
			currentEvent = line.slice(6).trim();
		} else if (line.startsWith("data:")) {
			events.push({
				event: currentEvent,
				data: JSON.parse(line.slice(5).trim()) as Record<string, unknown>,
			});
		}
	}
	return events;
}

describe("agy JSONL stream-json delta & status extraction", () => {
	let stateDir: string;
	let binDir: string;
	let workspaceDir: string;
	let handle: BridgeServerHandle | null = null;

	beforeEach(async () => {
		stateDir = await fs.mkdtemp(path.join(os.tmpdir(), "naia-bridge-agy-state-"));
		binDir = await fs.mkdtemp(path.join(os.tmpdir(), "naia-bridge-agy-bin-"));
		workspaceDir = await fs.mkdtemp(path.join(os.tmpdir(), "naia-bridge-agy-ws-"));
	});

	afterEach(async () => {
		if (handle) {
			await handle.close();
			handle = null;
		}
		await fs.rm(stateDir, { recursive: true, force: true });
		await fs.rm(binDir, { recursive: true, force: true });
		await fs.rm(workspaceDir, { recursive: true, force: true });
	});

	it("extracts clean text_delta without duplicating result.response and routes tool/init events to onStatus", () => {
		const deltas: string[] = [];
		const statuses: Array<{ stage: string; summary: string; detail?: string }> = [];
		const parser = createAgyJsonlLineParser({
			onDelta: (text) => deltas.push(text),
			onStatus: (stage, summary, detail) => statuses.push({ stage, summary, detail }),
		});

		for (const line of REAL_AGY_NDJSON_LINES) {
			parser.feedLine(line, true);
		}

		expect(deltas).toEqual([
			"Fixed the `add` function",
			" in math.mjs to return `a + b`.",
			"\n",
		]);
		expect(deltas.join("")).toBe("Fixed the `add` function in math.mjs to return `a + b`.\n");
		expect(deltas.join("")).not.toContain('"event"');
		expect(statuses).toEqual([
			{
				stage: "init",
				summary: "세션 초기화 (agy)",
				detail: "/data/tmp/naia-bridge-real-e2e/sandbox-ws",
			},
			{
				stage: "tool",
				summary: "도구 실행: read_file",
				detail: "/data/tmp/naia-bridge-real-e2e/sandbox-ws/math.mjs",
			},
			{
				stage: "tool_done",
				summary: "도구 완료: read_file (0.5s)",
				detail: "/data/tmp/naia-bridge-real-e2e/sandbox-ws/math.mjs",
			},
			{
				stage: "tool",
				summary: "도구 실행: run_command",
				detail: "node --test math.test.mjs",
			},
			{
				stage: "tool_done",
				summary: "도구 완료: run_command (0.4s)",
				detail: "node --test math.test.mjs",
			},
		]);
	});

	it("falls back to result.response when no step_update text_delta was streamed", () => {
		const deltas: string[] = [];
		const parser = createAgyJsonlLineParser({
			onDelta: (text) => deltas.push(text),
		});

		parser.feedLine(
			JSON.stringify({ event: "init", conversation_id: "conv-fallback-1", init: { cwd: "/ws" } }),
			true,
		);
		parser.feedLine(
			JSON.stringify({
				event: "result",
				result: { status: "SUCCESS", response: "Only final response text" },
			}),
			true,
		);

		expect(deltas).toEqual(["Only final response text"]);
	});

	it("streams clean SSE deltas, tool statuses, and sessionId end-to-end with chunked real agy NDJSON", async () => {
		const mockAgy = path.join(binDir, "mock-real-agy.mjs");
		const fixturePayload = `${REAL_AGY_NDJSON_LINES.join("\n")}\n`;
		await fs.writeFile(
			mockAgy,
			`#!/usr/bin/env node
const payload = ${JSON.stringify(fixturePayload)};
let stdin = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (c) => { stdin += c; });
process.stdin.on("end", () => {
  // Emit in awkward chunk boundaries (splitting across and combining multiple JSON lines)
  const chunkSizes = [77, 512, 133, 99999];
  let offset = 0;
  let i = 0;
  function writeNext() {
    if (offset >= payload.length) return;
    const size = chunkSizes[i % chunkSizes.length];
    i += 1;
    process.stdout.write(payload.slice(offset, offset + size));
    offset += size;
    if (offset < payload.length) {
      setTimeout(writeNext, 5);
    }
  }
  writeNext();
});
`,
			{ mode: 0o755 },
		);

		handle = await createBridgeServer({
			host: "127.0.0.1",
			port: 0,
			stateDir,
			workspaceAllow: [workspaceDir],
			resolveCliBin: (id) => (id === "agy" ? mockAgy : null),
		});
		const token = await pairAndGetToken(handle.port, handle.pairingCode);

		const res = await fetch(`http://127.0.0.1:${handle.port}/v1/chat/stream`, {
			method: "POST",
			headers: {
				Authorization: `Bearer ${token}`,
				"Content-Type": "application/json",
			},
			body: JSON.stringify({
				requestId: "req-agy-real-fixture-1",
				adapter: "agy",
				prompt: "fix add in math.mjs",
				cwd: workspaceDir,
			}),
		});
		expect(res.status).toBe(200);
		const sseRaw = await res.text();
		const events = parseSseEvents(sseRaw);

		const deltaText = events
			.filter((e) => e.event === "delta")
			.map((e) => String(e.data.text ?? ""))
			.join("");
		expect(deltaText).toBe("Fixed the `add` function in math.mjs to return `a + b`.\n");

		const statusStages = events
			.filter((e) => e.event === "status")
			.map((e) => String(e.data.stage ?? ""));
		expect(statusStages).toContain("init");
		expect(statusStages).toContain("tool");
		expect(statusStages).toContain("tool_done");
		expect(statusStages).toContain("exit");

		const doneEvent = events.find((e) => e.event === "done");
		expect(doneEvent?.data.sessionId).toBe("e6c4d83d-72da-4d90-a9b2-a05c223fb52d");
	});

	it("preserves multi-byte Korean UTF-8 ('한글 응답') split mid-character across stdout chunks", async () => {
		const mockAgy = path.join(binDir, "mock-korean-split-agy.mjs");
		const lines = [
			JSON.stringify({ event: "init", conversation_id: "conv-ko-1", init: { cwd: "/ws" } }),
			JSON.stringify({
				event: "step_update",
				step_update: {
					step_type: "agent_response",
					text_delta: "한글 응답 테스트 🚀",
				},
			}),
			JSON.stringify({
				event: "result",
				result: { status: "SUCCESS", response: "한글 응답 테스트 🚀" },
			}),
		];
		const rawBytes = Buffer.from(`${lines.join("\n")}\n`, "utf8");
		// Find byte index inside the 3-byte UTF-8 sequence for '한' (0xED 0x95 0x9C)
		const hanBuf = Buffer.from("한글 응답", "utf8");
		const hanOffset = rawBytes.indexOf(hanBuf);
		expect(hanOffset).toBeGreaterThan(0);

		await fs.writeFile(
			mockAgy,
			`#!/usr/bin/env node
const buf = Buffer.from(${JSON.stringify(rawBytes.toString("base64"))}, "base64");
const splitPoints = [${hanOffset + 1}, ${hanOffset + 2}, ${hanOffset + 4}, ${hanOffset + 8}, buf.length];
process.stdin.resume();
process.stdin.on("end", () => {
  let prev = 0;
  let idx = 0;
  function next() {
    if (idx >= splitPoints.length) return;
    const end = splitPoints[idx++];
    process.stdout.write(buf.subarray(prev, end));
    prev = end;
    if (idx < splitPoints.length) setTimeout(next, 5);
  }
  next();
});
`,
			{ mode: 0o755 },
		);

		handle = await createBridgeServer({
			host: "127.0.0.1",
			port: 0,
			stateDir,
			workspaceAllow: [workspaceDir],
			resolveCliBin: (id) => (id === "agy" ? mockAgy : null),
		});
		const token = await pairAndGetToken(handle.port, handle.pairingCode);

		const res = await fetch(`http://127.0.0.1:${handle.port}/v1/chat/stream`, {
			method: "POST",
			headers: {
				Authorization: `Bearer ${token}`,
				"Content-Type": "application/json",
			},
			body: JSON.stringify({
				requestId: "req-agy-utf8-split",
				adapter: "agy",
				prompt: "korean",
				cwd: workspaceDir,
			}),
		});
		expect(res.status).toBe(200);
		const events = parseSseEvents(await res.text());
		const deltaText = events
			.filter((e) => e.event === "delta")
			.map((e) => String(e.data.text ?? ""))
			.join("");
		expect(deltaText).toBe("한글 응답 테스트 🚀");
		expect(deltaText).not.toContain("\uFFFD");
		expect(events.find((e) => e.event === "done")?.data.sessionId).toBe("conv-ko-1");
	});

	it("flushes trailing EOF JSONL line without newline on both code === 0 and code !== 0", async () => {
		// Case 1: code === 0 without trailing newline
		const mockOk = path.join(binDir, "mock-eof-ok.mjs");
		const okLine = JSON.stringify({
			event: "result",
			result: {
				conversation_id: "conv-eof-ok-1",
				status: "SUCCESS",
				response: "Final without newline",
			},
		});
		await fs.writeFile(
			mockOk,
			`#!/usr/bin/env node
process.stdin.resume();
process.stdin.on("end", () => {
  process.stdout.write(${JSON.stringify(okLine)});
});
`,
			{ mode: 0o755 },
		);

		// Case 2: code !== 0 without trailing newline and empty stderr
		const mockFail = path.join(binDir, "mock-eof-fail.mjs");
		const failLine = JSON.stringify({
			event: "error",
			conversation_id: "conv-eof-fail-1",
			error: { message: "Quota exceeded at EOF" },
		});
		await fs.writeFile(
			mockFail,
			`#!/usr/bin/env node
process.stdin.resume();
process.stdin.on("end", () => {
  process.stdout.write(${JSON.stringify(failLine)});
  process.exitCode = 1;
});
`,
			{ mode: 0o755 },
		);

		let activeMock = mockOk;
		handle = await createBridgeServer({
			host: "127.0.0.1",
			port: 0,
			stateDir,
			workspaceAllow: [workspaceDir],
			resolveCliBin: (id) => (id === "agy" ? activeMock : null),
		});
		const token = await pairAndGetToken(handle.port, handle.pairingCode);

		const resOk = await fetch(`http://127.0.0.1:${handle.port}/v1/chat/stream`, {
			method: "POST",
			headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
			body: JSON.stringify({
				requestId: "req-eof-ok",
				adapter: "agy",
				prompt: "hi",
				cwd: workspaceDir,
			}),
		});
		const eventsOk = parseSseEvents(await resOk.text());
		expect(
			eventsOk
				.filter((e) => e.event === "delta")
				.map((e) => String(e.data.text ?? ""))
				.join(""),
		).toBe("Final without newline");
		expect(eventsOk.find((e) => e.event === "done")?.data.sessionId).toBe("conv-eof-ok-1");

		activeMock = mockFail;
		const resFail = await fetch(`http://127.0.0.1:${handle.port}/v1/chat/stream`, {
			method: "POST",
			headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
			body: JSON.stringify({
				requestId: "req-eof-fail",
				adapter: "agy",
				prompt: "hi",
				cwd: workspaceDir,
			}),
		});
		const eventsFail = parseSseEvents(await resFail.text());
		const errEvent = eventsFail.find((e) => e.event === "error");
		expect(errEvent?.data.code).toBe("process_exited_nonzero");
		expect(String(errEvent?.data.message ?? "")).toContain("Quota exceeded at EOF");
	});

	it("emits cli_error instead of done when agy exits 0 after event:error or non-SUCCESS result (string or object error)", async () => {
		const mockObjResultErr = path.join(binDir, "mock-result-obj-err.mjs");
		const resultErrPayload = `${JSON.stringify({
			event: "result",
			result: {
				status: "FAILED",
				error: { message: "Tool permission denied" },
			},
		})}\n`;
		await fs.writeFile(
			mockObjResultErr,
			`#!/usr/bin/env node
process.stdin.resume();
process.stdin.on("end", () => {
  process.stdout.write(${JSON.stringify(resultErrPayload)});
});
`,
			{ mode: 0o755 },
		);

		const mockErrorEvent = path.join(binDir, "mock-error-event.mjs");
		const errEventPayload = `${JSON.stringify({
			event: "error",
			message: "Model unavailable",
		})}\n`;
		await fs.writeFile(
			mockErrorEvent,
			`#!/usr/bin/env node
process.stdin.resume();
process.stdin.on("end", () => {
  process.stdout.write(${JSON.stringify(errEventPayload)});
});
`,
			{ mode: 0o755 },
		);

		let activeMock = mockObjResultErr;
		handle = await createBridgeServer({
			host: "127.0.0.1",
			port: 0,
			stateDir,
			workspaceAllow: [workspaceDir],
			resolveCliBin: (id) => (id === "agy" ? activeMock : null),
		});
		const token = await pairAndGetToken(handle.port, handle.pairingCode);

		const res1 = await fetch(`http://127.0.0.1:${handle.port}/v1/chat/stream`, {
			method: "POST",
			headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
			body: JSON.stringify({
				requestId: "req-agy-result-err",
				adapter: "agy",
				prompt: "run",
				cwd: workspaceDir,
			}),
		});
		const events1 = parseSseEvents(await res1.text());
		expect(events1.find((e) => e.event === "done")).toBeUndefined();
		const err1 = events1.find((e) => e.event === "error");
		expect(err1?.data.code).toBe("cli_error");
		expect(String(err1?.data.message ?? "")).toContain("Tool permission denied");

		activeMock = mockErrorEvent;
		const res2 = await fetch(`http://127.0.0.1:${handle.port}/v1/chat/stream`, {
			method: "POST",
			headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
			body: JSON.stringify({
				requestId: "req-agy-error-event",
				adapter: "agy",
				prompt: "run",
				cwd: workspaceDir,
			}),
		});
		const events2 = parseSseEvents(await res2.text());
		expect(events2.find((e) => e.event === "done")).toBeUndefined();
		const err2 = events2.find((e) => e.event === "error");
		expect(err2?.data.code).toBe("cli_error");
		expect(String(err2?.data.message ?? "")).toContain("Model unavailable");
	});

	it("does not leak thought/thinking/reasoning step_type text_delta to onDelta and preserves result.response fallback", () => {
		const deltas: string[] = [];
		const statuses: Array<{ stage: string; summary: string; detail?: string }> = [];
		const parser = createAgyJsonlLineParser({
			onDelta: (text) => deltas.push(text),
			onStatus: (stage, summary, detail) => statuses.push({ stage, summary, detail }),
		});

		parser.feedLine(
			JSON.stringify({
				event: "step_update",
				step_update: { step_type: "thought", text_delta: "secret chain of thought" },
			}),
			true,
		);
		parser.feedLine(
			JSON.stringify({
				event: "step_update",
				step_update: { step_type: "thinking", text_delta: "more internal thinking" },
			}),
			true,
		);
		parser.feedLine(
			JSON.stringify({
				event: "step_update",
				step_update: { step_type: "reasoning", text_delta: "internal reasoning" },
			}),
			true,
		);
		parser.feedLine(
			JSON.stringify({
				event: "result",
				result: { status: "SUCCESS", response: "Public final answer" },
			}),
			true,
		);

		expect(deltas).toEqual(["Public final answer"]);
		expect(deltas.join("")).not.toContain("secret chain of thought");
		expect(statuses.some((s) => s.stage === "thinking")).toBe(true);
	});

	it("redacts secrets, masks URL userinfo, and strips ANSI/control chars in telemetry", () => {
		const statuses: Array<{ stage: string; summary: string; detail?: string }> = [];
		const parser = createAgyJsonlLineParser({
			onDelta: () => {},
			onStatus: (stage, summary, detail) => statuses.push({ stage, summary, detail }),
		});

		parser.feedLine(
			JSON.stringify({
				event: "init",
				init: { cwd: "/ws/\x1b[31mred\x1b[0m\nline2" },
			}),
			true,
		);
		parser.feedLine(
			JSON.stringify({
				event: "step_update",
				step_update: {
					step_type: "tool",
					state: "ACTIVE",
					tool_name: "run_command\r\nfake",
					tool_info: {
						parameters: {
							CommandLine:
								"curl -H 'Authorization: Bearer secret_tok_123456' https://alice:hunter2@api.example.com/v1?key=sk-live-abcdef1234567890\n\x1b[32mok\x1b[0m",
						},
					},
				},
			}),
			true,
		);

		expect(statuses[0]?.detail).toBe("/ws/red line2");
		expect(statuses[1]?.summary).toBe("도구 실행: run_command fake");
		const detail = statuses[1]?.detail ?? "";
		expect(detail).not.toContain("secret_tok_123456");
		expect(detail).not.toContain("alice:hunter2");
		expect(detail).not.toContain("sk-live-abcdef1234567890");
		expect(detail).not.toContain("\x1b");
		expect(detail).not.toContain("\n");
		expect(detail).toContain("Bearer [REDACTED]");
		expect(detail).toContain("https://[REDACTED]@api.example.com");
		expect(detail).toContain("[REDACTED_KEY]");
	});

	it("validates extracted sessionIds (rejects spaces, >128 chars, leading '-', unscoped paths, prototype keys)", () => {
		expect(validateSessionId("--dangerously-skip-permissions")).toBe(false);
		expect(defaultExtractSessionId(JSON.stringify({ session_id: "valid-sess_01.ok" }))).toBe(
			"valid-sess_01.ok",
		);
		expect(
			defaultExtractSessionId(JSON.stringify({ session_id: "--dangerously-skip-permissions" })),
		).toBeNull();
		expect(
			defaultExtractSessionId(JSON.stringify({ session_id: "bad id with spaces" })),
		).toBeNull();
		expect(defaultExtractSessionId(JSON.stringify({ session_id: "a".repeat(129) }))).toBeNull();
		// Scoped step_update / result paths
		expect(
			defaultExtractSessionId(
				JSON.stringify({
					event: "step_update",
					step_update: { conversation_id: "conv-step-1" },
				}),
			),
		).toBe("conv-step-1");
		expect(
			defaultExtractSessionId(
				JSON.stringify({
					event: "other_event",
					step_update: { conversation_id: "should-not-match" },
				}),
			),
		).toBeNull();
		expect(
			defaultExtractSessionId(
				JSON.stringify({
					event: "result",
					result: { conversation_id: "conv-res-1" },
				}),
			),
		).toBe("conv-res-1");
		expect(
			defaultExtractSessionId(
				JSON.stringify({
					event: "other_event",
					result: { conversation_id: "should-not-match" },
				}),
			),
		).toBeNull();
		// Prototype properties must not be read
		expect(defaultExtractSessionId(JSON.stringify({}), ["toString", "constructor"])).toBeNull();
	});
});
