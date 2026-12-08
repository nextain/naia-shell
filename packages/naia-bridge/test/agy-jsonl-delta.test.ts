import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createAgyJsonlLineParser } from "../src/adapters.js";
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
});
