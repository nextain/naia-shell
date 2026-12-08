import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { defaultExtractSessionId } from "../src/adapter-registry.js";
import {
	createAgyJsonlLineParser,
	sanitizeTelemetryText,
	validateSessionId,
} from "../src/adapters.js";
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

		// LOW-5: C1 control chars, 8-bit CSI (\x9b), and greedy URL userinfo with '@' in password
		parser.feedLine(
			JSON.stringify({
				event: "step_update",
				step_update: {
					step_type: "tool",
					state: "ACTIVE",
					tool_name: "fetch",
					tool_info: {
						parameters: {
							Url: "\x9b31mhttps://alice:p@ss@api.example.com/v1\x9b0m\x85next",
						},
					},
				},
			}),
			true,
		);
		const detail2 = statuses[2]?.detail ?? "";
		expect(detail2).toBe("https://[REDACTED]@api.example.com/v1 next");
		expect(detail2).not.toContain("p@ss");
		expect(detail2).not.toContain("alice");
		expect(detail2).not.toContain("\x9b");
		expect(detail2).not.toContain("\x85");
	});

	it("validates extracted sessionIds (rejects spaces, >128 chars, leading '-', '.', '..', non-strings, unscoped paths, prototype keys)", () => {
		expect(validateSessionId("--dangerously-skip-permissions")).toBe(false);
		expect(validateSessionId(".")).toBe(false);
		expect(validateSessionId("..")).toBe(false);
		expect(validateSessionId(null as unknown as string)).toBe(false);
		expect(validateSessionId(undefined as unknown as string)).toBe(false);
		expect(validateSessionId(123 as unknown as string)).toBe(false);
		expect(validateSessionId({} as unknown as string)).toBe(false);
		expect(defaultExtractSessionId(JSON.stringify({ session_id: "." }))).toBeNull();
		expect(defaultExtractSessionId(JSON.stringify({ session_id: ".." }))).toBeNull();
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

	it("handles empty step_type fallback to step.type and result is_error / error without status", () => {
		const deltas: string[] = [];
		const protocolErrors: string[] = [];
		const parser = createAgyJsonlLineParser({
			onDelta: (text) => deltas.push(text),
			onProtocolError: (msg) => protocolErrors.push(msg),
		});

		// Empty step_type should fall back to step.type ("thought") and not leak to onDelta
		parser.feedLine(
			JSON.stringify({
				event: "step_update",
				step_update: { step_type: "  ", type: "thought", text_delta: "hidden thought" },
			}),
			true,
		);
		expect(deltas).toEqual([]);

		// result with is_error: true and omitted status + top-level parsed.message fallback
		parser.feedLine(
			JSON.stringify({
				event: "result",
				message: "Top-level failure reason",
				result: { is_error: true },
			}),
			true,
		);
		expect(protocolErrors[0]).toContain("Top-level failure reason");
		expect(parser.getError()).toContain("Top-level failure reason");

		// result with error field and omitted status
		const parser2 = createAgyJsonlLineParser({
			onDelta: () => {},
		});
		parser2.feedLine(
			JSON.stringify({
				event: "result",
				result: { error: { message: "Implicit error without status" } },
			}),
			true,
		);
		expect(parser2.getError()).toContain("Implicit error without status");
	});

	it("does not leak >512 KiB chunked thought event to onDelta and never silently succeeds on >512 KiB error event", async () => {
		const mockOversizedThought = path.join(binDir, "mock-oversized-thought.mjs");
		await fs.writeFile(
			mockOversizedThought,
			`#!/usr/bin/env node
process.stdin.resume();
process.stdin.on("end", () => {
  const bigThought = JSON.stringify({
    event: "step_update",
    step_update: {
      step_type: "thought",
      text_delta: "SECRET_THOUGHT_" + "x".repeat(600 * 1024),
    },
  });
  const afterLine = JSON.stringify({
    event: "step_update",
    step_update: {
      step_type: "agent_response",
      text_delta: "Safe answer after oversized line",
    },
  });
  const payload = bigThought + "\\n" + afterLine + "\\n";
  // Split into 200 KiB chunks so lineBuf exceeds 512 KiB before '\\n' arrives
  const chunkSize = 200 * 1024;
  let offset = 0;
  function writeNext() {
    if (offset >= payload.length) return;
    process.stdout.write(payload.slice(offset, offset + chunkSize));
    offset += chunkSize;
    if (offset < payload.length) setTimeout(writeNext, 2);
  }
  writeNext();
});
`,
			{ mode: 0o755 },
		);

		const mockOversizedError = path.join(binDir, "mock-oversized-error.mjs");
		await fs.writeFile(
			mockOversizedError,
			`#!/usr/bin/env node
process.stdin.resume();
process.stdin.on("end", () => {
  const bigError = JSON.stringify({
    event: "error",
    message: "FATAL_" + "e".repeat(600 * 1024),
  }) + "\\n";
  const chunkSize = 200 * 1024;
  let offset = 0;
  function writeNext() {
    if (offset >= bigError.length) return;
    process.stdout.write(bigError.slice(offset, offset + chunkSize));
    offset += chunkSize;
    if (offset < bigError.length) setTimeout(writeNext, 2);
  }
  writeNext();
});
`,
			{ mode: 0o755 },
		);

		let activeMock = mockOversizedThought;
		handle = await createBridgeServer({
			host: "127.0.0.1",
			port: 0,
			stateDir,
			workspaceAllow: [workspaceDir],
			resolveCliBin: (id) => (id === "agy" ? activeMock : null),
		});
		const token = await pairAndGetToken(handle.port, handle.pairingCode);

		// (a) Oversized thought event must NEVER leak to onDelta, and subsequent line parses normally
		const resThought = await fetch(`http://127.0.0.1:${handle.port}/v1/chat/stream`, {
			method: "POST",
			headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
			body: JSON.stringify({
				requestId: "req-oversized-thought",
				adapter: "agy",
				prompt: "think",
				cwd: workspaceDir,
			}),
		});
		expect(resThought.status).toBe(200);
		const thoughtEvents = parseSseEvents(await resThought.text());
		const thoughtDeltas = thoughtEvents
			.filter((e) => e.event === "delta")
			.map((e) => String(e.data.text ?? ""))
			.join("");
		expect(thoughtDeltas).not.toContain("SECRET_THOUGHT_");
		expect(thoughtDeltas).not.toContain('"step_update"');
		expect(thoughtDeltas).toBe("Safe answer after oversized line");
		expect(thoughtEvents.find((e) => e.event === "done")).toBeUndefined();
		const thoughtErr = thoughtEvents.find((e) => e.event === "error");
		expect(thoughtErr?.data.code).toBe("cli_error");
		expect(String(thoughtErr?.data.message ?? "")).toContain("exceeded maximum line buffer size");

		// (b) Oversized error event exiting 0 must NEVER silently return onDone()
		activeMock = mockOversizedError;
		const resErr = await fetch(`http://127.0.0.1:${handle.port}/v1/chat/stream`, {
			method: "POST",
			headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
			body: JSON.stringify({
				requestId: "req-oversized-error",
				adapter: "agy",
				prompt: "fail",
				cwd: workspaceDir,
			}),
		});
		expect(resErr.status).toBe(200);
		const errEvents = parseSseEvents(await resErr.text());
		expect(errEvents.find((e) => e.event === "done")).toBeUndefined();
		const errPayload = errEvents.find((e) => e.event === "error");
		expect(errPayload?.data.code).toBe("cli_error");
		expect(String(errPayload?.data.message ?? "")).toContain("exceeded maximum line buffer size");
	});

	it("sanitizes live and trailing onStderr telemetry (redacts URL userinfo, Bearer tokens, API keys, and ANSI escapes)", async () => {
		const mockStderr = path.join(binDir, "mock-stderr-sanitize.mjs");
		await fs.writeFile(
			mockStderr,
			`#!/usr/bin/env node
process.stdin.resume();
process.stdin.on("end", () => {
  // Pure ANSI chunk should be skipped after sanitization
  process.stderr.write("\\x1b[31m   \\x1b[0m");
  setTimeout(() => {
    process.stderr.write(
      "\\x1b[33mWARN\\x1b[0m \\x9b31mcurl\\x9b0m -H 'Authorization: Bearer tok_secret_999999' https://bob:p@ssword@internal.example.com/api?key=sk-live-secretkey1234567890\\n"
    );
    process.stdout.write(JSON.stringify({ event: "result", result: { status: "SUCCESS", response: "ok" } }) + "\\n");
  }, 5);
});
`,
			{ mode: 0o755 },
		);

		handle = await createBridgeServer({
			host: "127.0.0.1",
			port: 0,
			stateDir,
			workspaceAllow: [workspaceDir],
			resolveCliBin: (id) => (id === "agy" ? mockStderr : null),
		});
		const token = await pairAndGetToken(handle.port, handle.pairingCode);

		const res = await fetch(`http://127.0.0.1:${handle.port}/v1/chat/stream`, {
			method: "POST",
			headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
			body: JSON.stringify({
				requestId: "req-stderr-sanitize",
				adapter: "agy",
				prompt: "hi",
				cwd: workspaceDir,
			}),
		});
		expect(res.status).toBe(200);
		const events = parseSseEvents(await res.text());
		const stderrEvents = events
			.filter((e) => e.event === "stderr")
			.map((e) => String(e.data.text ?? ""));
		expect(stderrEvents.length).toBe(1);
		const combined = stderrEvents.join("\n");
		expect(combined).not.toContain("tok_secret_999999");
		expect(combined).not.toContain("bob:p@ssword");
		expect(combined).not.toContain("p@ssword");
		expect(combined).not.toContain("sk-live-secretkey1234567890");
		expect(combined).not.toContain("\x1b");
		expect(combined).not.toContain("\x9b");
		expect(combined).toContain("Bearer [REDACTED]");
		expect(combined).toContain("https://[REDACTED]@internal.example.com/api");
		expect(combined).toContain("[REDACTED_KEY]");
	});

	it("avoids ReDoS and query-param over-redaction in sanitizeTelemetryText (HIGH-1, LOW-4)", () => {
		const t0 = performance.now();
		const res1 = sanitizeTelemetryText("a".repeat(200_000), 200);
		const elapsed1 = performance.now() - t0;
		expect(elapsed1).toBeLessThan(100);
		expect(res1.length).toBe(201); // 200 chars + ellipsis

		const t1 = performance.now();
		const res2 = sanitizeTelemetryText(`http://${"a".repeat(200_000)}`, 200);
		const elapsed2 = performance.now() - t1;
		expect(elapsed2).toBeLessThan(100);
		expect(res2.startsWith("http://aaaa")).toBe(true);

		expect(sanitizeTelemetryText("https://api.example.com?email=alice@example.com", 200)).toBe(
			"https://api.example.com?email=alice@example.com",
		);
		expect(sanitizeTelemetryText("https://alice:p@ss@host/v1", 200)).toBe(
			"https://[REDACTED]@host/v1",
		);
	});

	it("line-buffers chunk-split stderr so secrets split across chunks never leak (MEDIUM-1)", async () => {
		const mockSplitStderr = path.join(binDir, "mock-split-stderr.mjs");
		await fs.writeFile(
			mockSplitStderr,
			`#!/usr/bin/env node
process.stdin.resume();
process.stdin.on("end", () => {
  const chunks = [
    "https://alice:hunter",
    "2@internal.example.com\\nAuthorization: Bea",
    "rer secret_tok_123456\\n",
    "tail https://bob:pw",
    "99@db.internal.local"
  ];
  let idx = 0;
  function writeNext() {
    if (idx >= chunks.length) {
      process.exitCode = 1;
      return;
    }
    process.stderr.write(chunks[idx++]);
    setTimeout(writeNext, 5);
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
			resolveCliBin: (id) => (id === "agy" ? mockSplitStderr : null),
		});
		const token = await pairAndGetToken(handle.port, handle.pairingCode);

		const res = await fetch(`http://127.0.0.1:${handle.port}/v1/chat/stream`, {
			method: "POST",
			headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
			body: JSON.stringify({
				requestId: "req-stderr-split",
				adapter: "agy",
				prompt: "hi",
				cwd: workspaceDir,
			}),
		});
		expect(res.status).toBe(200);
		const events = parseSseEvents(await res.text());
		const stderrTexts = events
			.filter((e) => e.event === "stderr")
			.map((e) => String(e.data.text ?? ""));
		const errEvent = events.find((e) => e.event === "error");
		const allOutput = [...stderrTexts, String(errEvent?.data.message ?? "")].join("\n");

		expect(stderrTexts.length).toBe(3);
		expect(allOutput).not.toContain("alice:hunter2");
		expect(allOutput).not.toContain("hunter2");
		expect(allOutput).not.toContain("secret_tok_123456");
		expect(allOutput).not.toContain("bob:pw99");
		expect(allOutput).toContain("https://[REDACTED]@internal.example.com");
		expect(allOutput).toContain("Authorization: Bearer [REDACTED]");
		expect(allOutput).toContain("https://[REDACTED]@db.internal.local");
		expect(errEvent?.data.code).toBe("process_exited_nonzero");
	});

	it("does not leak truncated JSON to onDelta while keeping plain text passthrough (LOW-1)", () => {
		const deltas: string[] = [];
		const statuses: Array<{ stage: string; summary: string; detail?: string }> = [];
		const parser = createAgyJsonlLineParser({
			onDelta: (text) => deltas.push(text),
			onStatus: (stage, summary, detail) => statuses.push({ stage, summary, detail }),
		});

		parser.feedLine(
			'{"event":"step_update","step_update":{"step_type":"thought","text_delta":"secret truncated',
			false,
		);
		parser.feedLine("plain non-json text", true);

		expect(deltas).toEqual(["plain non-json text\n"]);
		expect(deltas.join("")).not.toContain("secret truncated");
		expect(statuses.some((s) => s.stage === "parse_warning")).toBe(true);
	});

	it("fails closed on oversized non-JSON line in agy JSONL mode (LOW-2)", async () => {
		const mockOversizedPlain = path.join(binDir, "mock-oversized-plain.mjs");
		await fs.writeFile(
			mockOversizedPlain,
			`#!/usr/bin/env node
process.stdin.resume();
process.stdin.on("end", () => {
  const payload = "X".repeat(600 * 1024) + "\\n";
  process.stdout.write(payload);
});
`,
			{ mode: 0o755 },
		);

		handle = await createBridgeServer({
			host: "127.0.0.1",
			port: 0,
			stateDir,
			workspaceAllow: [workspaceDir],
			resolveCliBin: (id) => (id === "agy" ? mockOversizedPlain : null),
		});
		const token = await pairAndGetToken(handle.port, handle.pairingCode);

		const res = await fetch(`http://127.0.0.1:${handle.port}/v1/chat/stream`, {
			method: "POST",
			headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
			body: JSON.stringify({
				requestId: "req-oversized-plain",
				adapter: "agy",
				prompt: "hi",
				cwd: workspaceDir,
			}),
		});
		expect(res.status).toBe(200);
		const events = parseSseEvents(await res.text());
		expect(events.find((e) => e.event === "done")).toBeUndefined();
		const errEvent = events.find((e) => e.event === "error");
		expect(errEvent?.data.code).toBe("cli_error");
		expect(String(errEvent?.data.message ?? "")).toContain("exceeded maximum line buffer size");
	});

	it("checks top-level result status/error fallbacks and step.conversation_id (LOW-3)", () => {
		const protocolErrors: string[] = [];
		const parser1 = createAgyJsonlLineParser({
			onDelta: () => {},
			onProtocolError: (msg) => protocolErrors.push(msg),
		});
		parser1.feedLine(
			JSON.stringify({
				event: "result",
				status: "FAILED",
				result: { response: "" },
			}),
			true,
		);
		expect(protocolErrors[0]).toContain("FAILED");
		expect(parser1.getError()).toContain("FAILED");

		const parser2 = createAgyJsonlLineParser({
			onDelta: () => {},
		});
		parser2.feedLine(
			JSON.stringify({
				event: "result",
				error: "Top-level error string",
				result: {},
			}),
			true,
		);
		expect(parser2.getError()).toContain("Top-level error string");

		expect(
			defaultExtractSessionId(
				JSON.stringify({
					event: "step_update",
					step: { conversation_id: "conv-alt-step-1" },
				}),
			),
		).toBe("conv-alt-step-1");
		expect(
			defaultExtractSessionId(
				JSON.stringify({
					event: "other_event",
					step: { conversation_id: "should-not-match" },
				}),
			),
		).toBeNull();
	});
});
