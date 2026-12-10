import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createClaudeStreamJsonLineParser } from "../src/adapters.js";
import { type BridgeServerHandle, createBridgeServer } from "../src/server.js";

// Fixtures modeled on real evidence (paths/account values redacted):
// - 2070 실기기 claude 만료 출력 JSONL
//   (system hook_started/hook_response/init, assistant text+tool_use, result success w/ total_cost_usd)
// - 지나 3-2 시험 감사 기록 state-fx2c (3-2 BYO: raw hook JSON in bubble)
// - 지나 3-3 시험 감사 기록 state-fx2d (3-3: hook_started then 480s stall, no turn end)
// Internal paths (C:\Users\..., agents-rules.json) and ids are replaced with REDACTED.
// Statuses are objects: join() would give "[object Object]" and hide leaks.
// Stringify the whole record (summary + detail) before asserting absence.
function statusText(statuses: Array<{ stage: string; summary: string; detail?: string }>): string {
	return JSON.stringify(statuses);
}

const HOOK_STARTED = JSON.stringify({
	type: "system",
	subtype: "hook_started",
	hook_id: "[REDACTED]",
	hook_name: "SessionStart:startup",
	hook_event: "SessionStart",
	uuid: "[REDACTED]",
	session_id: "[REDACTED]",
});

const HOOK_RESPONSE = JSON.stringify({
	type: "system",
	subtype: "hook_response",
	hook_id: "[REDACTED]",
	hook_name: "SessionStart:startup",
	hook_event: "SessionStart",
	output: "",
	stdout: "",
	stderr: "",
	exit_code: 0,
	outcome: "success",
	uuid: "[REDACTED]",
	session_id: "[REDACTED]",
});

const INIT = JSON.stringify({
	type: "system",
	subtype: "init",
	cwd: "[REDACTED]",
	session_id: "[REDACTED]",
	tools: ["Bash", "Read", "Write"],
	mcp_servers: [],
	model: "[REDACTED]",
	permissionMode: "default",
	claude_code_version: "[REDACTED]",
	apiKeySource: "none",
	agents: ["general-purpose"],
	uuid: "[REDACTED]",
});

const ASSISTANT_TEXT = JSON.stringify({
	type: "assistant",
	message: {
		id: "msg_[REDACTED]",
		type: "message",
		role: "assistant",
		model: "[REDACTED]",
		content: [{ type: "text", text: "자기소개 파일을 만들었어요." }],
		stop_reason: "end_turn",
		usage: { input_tokens: 12, output_tokens: 9 },
	},
	session_id: "[REDACTED]",
	uuid: "[REDACTED]",
});

const ASSISTANT_TOOL_USE = JSON.stringify({
	type: "assistant",
	message: {
		id: "msg_[REDACTED]",
		type: "message",
		role: "assistant",
		model: "[REDACTED]",
		content: [
			{
				type: "tool_use",
				id: "toolu_[REDACTED]",
				name: "Write",
				input: { file_path: "[REDACTED]", content: "hello" },
			},
		],
		stop_reason: "tool_use",
		usage: { input_tokens: 30, output_tokens: 12 },
	},
	session_id: "[REDACTED]",
	uuid: "[REDACTED]",
});

const RESULT_SUCCESS = JSON.stringify({
	type: "result",
	subtype: "success",
	is_error: false,
	duration_ms: 1234,
	num_turns: 1,
	result: "자기소개 파일을 만들었어요.",
	session_id: "[REDACTED]",
	total_cost_usd: 0.0123,
	usage: { input_tokens: 42, output_tokens: 21 },
	uuid: "[REDACTED]",
});

const RESULT_ERROR = JSON.stringify({
	type: "result",
	subtype: "success",
	is_error: true,
	duration_ms: 82,
	num_turns: 1,
	result: "Failed to authenticate: login session expired",
	session_id: "[REDACTED]",
	total_cost_usd: 0,
	uuid: "[REDACTED]",
});

describe("claude stream-json frame parsing (bridge -> shell bubble)", () => {
	it("emits only assistant text as deltas; system/tool/cost frames never reach the bubble", () => {
		const deltas: string[] = [];
		const statuses: Array<{ stage: string; summary: string; detail?: string }> = [];
		const parser = createClaudeStreamJsonLineParser({
			onDelta: (text) => deltas.push(text),
			onStatus: (stage, summary, detail) => statuses.push({ stage, summary, detail }),
		});

		for (const line of [HOOK_STARTED, HOOK_RESPONSE, INIT, ASSISTANT_TEXT, ASSISTANT_TOOL_USE, RESULT_SUCCESS]) {
			parser.feedLine(line, true);
		}

		expect(deltas).toEqual(["자기소개 파일을 만들었어요."]);
		const joined = deltas.join("");
		expect(joined).not.toContain("hook_started");
		expect(joined).not.toContain("total_cost_usd");
		expect(joined).not.toContain("[REDACTED]");
		expect(joined).not.toContain('"type"');
		// tool_use becomes a short status, never bubble text
		expect(statuses.some((s) => s.stage === "tool" && s.summary.includes("Write"))).toBe(true);
		expect(statusText(statuses)).not.toContain("[REDACTED]");
		// result frame ends the turn
		expect(parser.hasCompletedResult()).toBe(true);
	});

	it("drops truncated JSON fragments and non-JSON prose with a parse warning (claude: drop + record)", () => {
		const deltas: string[] = [];
		const statuses: Array<{ stage: string; summary: string }> = [];
		const parser = createClaudeStreamJsonLineParser({
			onDelta: (text) => deltas.push(text),
			onStatus: (stage, summary) => statuses.push({ stage, summary }),
		});

		parser.feedLine('{"type": "assistant", "message":', true);
		parser.feedLine("Bare prose line from a chatty CLI wrapper", true);
		parser.feedLine(ASSISTANT_TEXT, true);

		// Prose echo turns moved to the generic text-runner adapter (which keeps
		// the passthrough rule); claude bubbles only assistant text.
		expect(deltas).toEqual(["자기소개 파일을 만들었어요."]);
		expect(statuses.some((s) => s.stage === "parse_warning")).toBe(true);
	});

	it("surfaces result is_error as a protocol error (auth-expiry shape)", () => {
		const deltas: string[] = [];
		let protocolError: string | null = null;
		const parser = createClaudeStreamJsonLineParser({
			onDelta: (text) => deltas.push(text),
			onProtocolError: (message) => {
				protocolError = message;
			},
		});

		parser.feedLine(RESULT_ERROR, true);

		expect(parser.getError()).not.toBeNull();
		expect(protocolError ?? "").toContain("Failed to authenticate");
		expect(parser.hasCompletedResult()).toBe(true);
	});

	it("suppresses assistant deltas after the result frame (result ends the turn)", () => {
		const deltas: string[] = [];
		const parser = createClaudeStreamJsonLineParser({
			onDelta: (text) => deltas.push(text),
		});

		parser.feedLine(ASSISTANT_TEXT, true);
		parser.feedLine(RESULT_SUCCESS, true);
		parser.feedLine(ASSISTANT_TEXT, true);

		expect(deltas).toEqual(["자기소개 파일을 만들었어요."]);
	});
});

describe("claude stream-json over /v1/chat/stream (fake claude binary)", () => {
	let stateDir: string;
	let binDir: string;
	let workspaceDir: string;
	let handle: BridgeServerHandle | null = null;

	beforeEach(async () => {
		stateDir = await fs.mkdtemp(path.join(os.tmpdir(), "naia-bridge-claude-state-"));
		binDir = await fs.mkdtemp(path.join(os.tmpdir(), "naia-bridge-claude-bin-"));
		workspaceDir = await fs.mkdtemp(path.join(os.tmpdir(), "naia-bridge-claude-ws-"));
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

	async function pairAndStream(
		mockClaudeSource: string,
		body: Record<string, unknown>,
		extraOptions: Record<string, unknown> = {},
	): Promise<{ status: number; events: Array<{ event: string; data: Record<string, unknown> }> }> {
		const mockClaude = path.join(binDir, "mock-claude.mjs");
		await fs.writeFile(mockClaude, mockClaudeSource, { mode: 0o755 });
		handle = await createBridgeServer({
			host: "127.0.0.1",
			port: 0,
			stateDir,
			workspaceAllow: [workspaceDir],
			resolveCliBin: (id) => (id === "claude" ? mockClaude : null),
			...extraOptions,
		});
		const pairRes = await fetch(`http://127.0.0.1:${handle.port}/v1/pair/exchange`, {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ code: handle.pairingCode }),
		});
		const { token } = (await pairRes.json()) as { token: string };
		const res = await fetch(`http://127.0.0.1:${handle.port}/v1/chat/stream`, {
			method: "POST",
			headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
			body: JSON.stringify({ requestId: "req-claude-1", adapter: "claude", prompt: "hi", cwd: workspaceDir, ...body }),
		});
		const raw = await res.text();
		const events: Array<{ event: string; data: Record<string, unknown> }> = [];
		let currentEvent = "message";
		for (const line of raw.split(/\r?\n/)) {
			if (line === "") {
				currentEvent = "message";
				continue;
			}
			if (line.startsWith("event:")) currentEvent = line.slice(6).trim();
			else if (line.startsWith("data:")) {
				events.push({ event: currentEvent, data: JSON.parse(line.slice(5).trim()) as Record<string, unknown> });
			}
		}
		return { status: res.status, events };
	}

	it("SSE deltas carry only assistant text (no hook_started/costUSD/internal paths)", async () => {
		const lines = [HOOK_STARTED, HOOK_RESPONSE, INIT, ASSISTANT_TOOL_USE, ASSISTANT_TEXT, RESULT_SUCCESS];
		const { status, events } = await pairAndStream(
			`#!/usr/bin/env node\nprocess.stdin.resume();\nprocess.stdin.on("end", () => {\n  for (const line of ${JSON.stringify(lines)}) process.stdout.write(line + "\\n");\n});\n`,
			{},
		);
		expect(status).toBe(200);
		const deltaText = events
			.filter((e) => e.event === "delta")
			.map((e) => String(e.data.text ?? ""))
			.join("");
		expect(deltaText).toBe("자기소개 파일을 만들었어요.");
		expect(deltaText).not.toContain("hook_started");
		expect(deltaText).not.toContain("cost");
		expect(events.some((e) => e.event === "done")).toBe(true);
	});

describe("claude unhandled frames never reach the bubble (fx1: drop + record only)", () => {
	function collect(lines: string[]) {
		const deltas: string[] = [];
		const statuses: Array<{ stage: string; summary: string; detail?: string }> = [];
		const parser = createClaudeStreamJsonLineParser({
			onDelta: (text) => deltas.push(text),
			onStatus: (stage, summary, detail) => statuses.push({ stage, summary, detail }),
		});
		for (const line of lines) parser.feedLine(line, true);
		return { deltas, statuses };
	}

	it("user/tool_result frame with a fake internal path emits 0 deltas and leaks no path", () => {
		const frame = JSON.stringify({
			type: "user",
			message: {
				role: "user",
				content: [
					{
						type: "tool_result",
						tool_use_id: "toolu_fx1red",
						content: "FAKE-CONTENT of /fake-home/fx1user/secret-agents-rules.json",
					},
				],
			},
			session_id: "sess_fx1red",
		});
		const { deltas, statuses } = collect([frame]);
		expect(deltas).toEqual([]);
		expect(statusText(statuses)).not.toContain("fake-home");
		expect(statusText(statuses)).not.toContain("secret-agents-rules");
	});

	it("rate_limit_event frame emits 0 deltas", () => {
		const frame = JSON.stringify({
			type: "rate_limit_event",
			rate_limit_info: { status: "allowed" },
			session_id: "sess_fx1red",
		});
		const { deltas } = collect([frame]);
		expect(deltas).toEqual([]);
	});

	it("stream_event frame emits 0 deltas", () => {
		const frame = JSON.stringify({
			type: "stream_event",
			event: { type: "content_block_delta", delta: { type: "text_delta", text: "hi" } },
		});
		const { deltas } = collect([frame]);
		expect(deltas).toEqual([]);
	});

	it("untyped JSON (no type field) emits 0 deltas", () => {
		const { deltas, statuses } = collect(['{"foo":1}']);
		expect(deltas).toEqual([]);
		expect(statuses.some((s) => s.stage === "parse_warning")).toBe(true);
	});

	it("non-string type JSON emits 0 deltas", () => {
		const { deltas, statuses } = collect(['{"type":123}']);
		expect(deltas).toEqual([]);
		expect(statuses.some((s) => s.stage === "parse_warning")).toBe(true);
	});

	it("frame-type string carrying a path is shown as unknown, never the path (probe Q2)", () => {
		const frame = JSON.stringify({ type: "/home/secret/agents-rules.json" });
		const { deltas, statuses } = collect([frame]);
		expect(deltas).toEqual([]);
		const text = statusText(statuses);
		expect(text).not.toContain("/home/secret");
		expect(text).not.toContain("agents-rules");
		expect(text).toContain("unknown");
	});

	it("non-JSON prose warning line emits 0 deltas", () => {
		const { deltas, statuses } = collect(["Warning: something internal at /fake-home/fx1user"]);
		expect(deltas).toEqual([]);
		expect(statusText(statuses)).not.toContain("fake-home");
	});
});

	it("a turn stuck after hook_started ends with turn_timeout (next request is not blocked)", async () => {
		const startedAt = Date.now();
		const { status, events } = await pairAndStream(
			`#!/usr/bin/env node\nprocess.stdin.resume();\nprocess.stdin.on("end", () => {\n  process.stdout.write(${JSON.stringify(`${HOOK_STARTED}\n`)});\n  setTimeout(() => {}, 30_000);\n});\n`,
			{},
			{ turnTimeoutMs: 400 },
		);
		const elapsed = Date.now() - startedAt;
		expect(status).toBe(200);
		expect(elapsed).toBeLessThan(15_000);
		const err = events.find((e) => e.event === "error");
		expect(err?.data.code).toBe("turn_timeout");
		expect(String(err?.data.message ?? "")).not.toContain("hook_started");
		expect(String(err?.data.message ?? "")).not.toContain('"type"');
	});
});
