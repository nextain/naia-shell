import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { CliAdapterRegistry, extractMuseSessionId } from "../src/adapter-registry.js";
import {
	buildCliArgv,
	createGrokJsonlLineParser,
	createMuseJsonlLineParser,
	ExecutionManager,
	listAdapterModels,
	parseMuseModelsOutput,
} from "../src/adapters.js";
import { GROK_FALLBACK_MODELS, MUSE_FALLBACK_MODELS } from "../src/model-defaults.js";
import { type BridgeServerHandle, createBridgeServer } from "../src/server.js";

const MUSE_SESSION = "0d3f6c2a-1b4e-4c7d-9a8f-5e6b7c8d9e0f";

function museRecord(payloadType: string, payload: Record<string, unknown>, stream?: unknown) {
	return JSON.stringify({
		schema_version: 1,
		id: "rec_1",
		stream: stream ?? { kind: "session", id: MUSE_SESSION },
		sequence: 1,
		record_type: "event",
		payload_type: payloadType,
		payload,
	});
}

function collect() {
	const deltas: string[] = [];
	const statuses: Array<[string, string]> = [];
	return {
		deltas,
		statuses,
		callbacks: {
			onDelta: (value: string) => deltas.push(value),
			onStatus: (stage: string, summary: string) => statuses.push([stage, summary]),
		},
	};
}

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

describe("grok and muse builtin presets", () => {
	it("registers both as builtin CLI adapters with a prompt-file flag", () => {
		const registry = new CliAdapterRegistry();
		for (const [id, label] of [
			["grok", "Grok CLI"],
			["muse", "Muse CLI"],
		] as const) {
			const preset = registry.get(id);
			expect(preset).toBeDefined();
			expect(preset?.label).toBe(label);
			expect(preset?.command).toBe(id);
			expect(preset?.builtin).toBe(true);
			expect(preset?.outputFormat).toBe("jsonl");
			expect(preset?.stdinMode).toBe("none");
			expect(preset?.promptFileFlag).toBe("--prompt-file");
			expect(registry.has(id)).toBe(true);
		}
	});

	it("never puts prompt text on stdin or in argv", () => {
		const registry = new CliAdapterRegistry();
		for (const id of ["grok", "muse"]) {
			const preset = registry.get(id);
			expect(preset?.encodeStdin("--yolo\nsecond line")).toBe("");
			expect(preset?.buildInvocation({})).not.toContain("--yolo\nsecond line");
		}
	});

	it("builds muse argv from flags verified in `muse exec --help`", () => {
		const muse = new CliAdapterRegistry().get("muse");
		expect(muse?.buildInvocation({})).toEqual([
			"exec",
			"--json",
			"--disable-request-user-input",
		]);
		expect(
			muse?.buildInvocation({ model: "muse-spark-1.3", sessionId: MUSE_SESSION }),
		).toEqual([
			"exec",
			"--json",
			"--disable-request-user-input",
			"--session-id",
			MUSE_SESSION,
			"--model",
			"muse-spark-1.3",
		]);
		expect(buildCliArgv("muse", { model: "muse-ember-1.1" })).toEqual([
			"exec",
			"--json",
			"--disable-request-user-input",
			"--model",
			"muse-ember-1.1",
		]);
	});

	it("leaves out a muse session id that is not a UUID", () => {
		const muse = new CliAdapterRegistry().get("muse");
		for (const sessionId of ["conv_agy_55", "thr-1", "0d3f6c2a1b4e4c7d9a8f5e6b7c8d9e0f"]) {
			expect(muse?.buildInvocation({ sessionId })).toEqual([
				"exec",
				"--json",
				"--disable-request-user-input",
			]);
		}
	});

	it("builds grok argv with resume and model", () => {
		const grok = new CliAdapterRegistry().get("grok");
		expect(grok?.buildInvocation({})).toEqual(["--output-format", "streaming-json"]);
		expect(grok?.buildInvocation({ model: "grok-4.6", sessionId: "sess_grok_1" })).toEqual([
			"--output-format",
			"streaming-json",
			"--resume",
			"sess_grok_1",
			"--model",
			"grok-4.6",
		]);
		expect(buildCliArgv("grok", { sessionId: "sess_grok_1" })).toEqual([
			"--output-format",
			"streaming-json",
			"--resume",
			"sess_grok_1",
		]);
	});

	it("adds an auto-approve flag only when the request and the bridge both allow it", () => {
		const registry = new CliAdapterRegistry();
		const cases = [
			["grok", "--always-approve"],
			["muse", "--disable-approval"],
		] as const;
		for (const [id, flag] of cases) {
			const preset = registry.get(id);
			expect(preset?.buildInvocation({ autoApprove: true })).not.toContain(flag);
			expect(
				preset?.buildInvocation({ autoApprove: true }, { allowAutoApprove: false }),
			).not.toContain(flag);
			expect(
				preset?.buildInvocation({ autoApprove: false }, { allowAutoApprove: true }),
			).not.toContain(flag);
			expect(preset?.buildInvocation({}, { allowAutoApprove: true })).not.toContain(flag);
			expect(
				preset?.buildInvocation({ autoApprove: true }, { allowAutoApprove: true }),
			).toContain(flag);
		}
		// No other permission-bypass flags are ever emitted.
		for (const id of ["grok", "muse"]) {
			const argv = registry
				.get(id)
				?.buildInvocation({ autoApprove: true }, { allowAutoApprove: true });
			for (const banned of ["--yolo", "--disable-sandbox", "--trust-workspace"]) {
				expect(argv).not.toContain(banned);
			}
		}
	});
});

describe("grok and muse session id extraction", () => {
	it("reads the muse session from the top-level session stream only", () => {
		const muse = new CliAdapterRegistry().get("muse");
		expect(
			muse?.extractSessionId(museRecord("run.output.delta", { kind: "run_output_delta", text: "a" })),
		).toBe(MUSE_SESSION);
		expect(
			extractMuseSessionId(
				museRecord("run.usage", { kind: "run_usage" }, { kind: "exec.usage", id: "usage-1" }),
			),
		).toBeNull();
		expect(
			extractMuseSessionId(
				JSON.stringify({
					payload_type: "run.output.delta",
					payload: { run_stream: { id: "run-9", kind: "run" }, text: "a" },
				}),
			),
		).toBeNull();
		expect(extractMuseSessionId("not json")).toBeNull();
		expect(extractMuseSessionId("{broken")).toBeNull();
		expect(
			extractMuseSessionId(museRecord("x", {}, { kind: "session", id: "-rf bad id" })),
		).toBeNull();
	});

	it("falls back to the standard session fields for muse", () => {
		expect(extractMuseSessionId(JSON.stringify({ session_id: "sess_std_1" }))).toBe("sess_std_1");
	});

	it("reads grok session ids from the documented and fallback fields", () => {
		const grok = new CliAdapterRegistry().get("grok");
		expect(
			grok?.extractSessionId(JSON.stringify({ type: "end", stopReason: "end_turn", sessionId: "g_1" })),
		).toBe("g_1");
		expect(grok?.extractSessionId(JSON.stringify({ session_id: "g_2" }))).toBe("g_2");
		expect(grok?.extractSessionId(JSON.stringify({ conversation_id: "g_3" }))).toBe("g_3");
		expect(grok?.extractSessionId(JSON.stringify({ session: { id: "g_4" } }))).toBe("g_4");
		expect(grok?.extractSessionId(JSON.stringify({ type: "text", data: "hi" }))).toBeNull();
		expect(grok?.extractSessionId(JSON.stringify({ sessionId: "--model" }))).toBeNull();
	});
});

describe("muse JSONL output", () => {
	it("streams deltas and does not repeat them from the completed record", () => {
		const { deltas, callbacks } = collect();
		const parser = createMuseJsonlLineParser(callbacks);
		parser.feedLine(museRecord("run.started", { kind: "run_started" }), true);
		parser.feedLine(museRecord("run.output.delta", { kind: "run_output_delta", text: "Hel" }), true);
		parser.feedLine(museRecord("run.output.delta", { kind: "run_output_delta", text: "lo" }), true);
		parser.feedLine(
			museRecord("run.terminal.completed", {
				kind: "run_terminal",
				reason: null,
				terminal: "completed",
				text: "Hello",
			}),
			true,
		);
		expect(deltas).toEqual(["Hel", "lo"]);
		expect(parser.getError?.()).toBeNull();
	});

	it("accepts a delta identified only by payload.kind", () => {
		const { deltas, callbacks } = collect();
		const parser = createMuseJsonlLineParser(callbacks);
		parser.feedLine(JSON.stringify({ payload: { kind: "run_output_delta", text: "kind-only" } }), true);
		expect(deltas).toEqual(["kind-only"]);
	});

	it("emits the completed text when nothing was streamed", () => {
		const { deltas, callbacks } = collect();
		const parser = createMuseJsonlLineParser(callbacks);
		parser.feedLine(
			museRecord("run.terminal.completed", {
				kind: "run_terminal",
				terminal: "completed",
				text: "whole answer",
			}),
			true,
		);
		parser.feedLine(
			museRecord("run.terminal.completed", {
				kind: "run_terminal",
				terminal: "completed",
				text: "whole answer",
			}),
			true,
		);
		expect(deltas).toEqual(["whole answer"]);
	});

	it("reports a failed run as a protocol error without emitting text", () => {
		const { deltas, callbacks } = collect();
		const parser = createMuseJsonlLineParser(callbacks);
		parser.feedLine(
			museRecord("run.terminal.failed", {
				kind: "run_terminal",
				terminal: "failed",
				reason: "model request failed: 401",
				text: "",
			}),
			true,
		);
		expect(deltas).toEqual([]);
		expect(parser.getError?.()).toBe("model request failed: 401");
	});

	it("names the terminal state when a failed run carries no reason", () => {
		const { callbacks } = collect();
		const parser = createMuseJsonlLineParser(callbacks);
		parser.feedLine(museRecord("run.terminal.cancelled", { kind: "run_terminal", reason: null }), true);
		expect(parser.getError?.()).toBe("Muse run ended: cancelled");
	});

	it("ignores usage, non-tool tasks, plain text and broken JSON", () => {
		const { deltas, statuses, callbacks } = collect();
		const parser = createMuseJsonlLineParser(callbacks);
		parser.feedLine(museRecord("run.usage", { kind: "run_usage", text: "not an answer" }), true);
		parser.feedLine(
			museRecord("task.lifecycle.proposed", {
				event: { kind: "proposed", task_id: "t1", task_kind: "model.meta.response" },
			}),
			true,
		);
		parser.feedLine("", true);
		parser.feedLine("warming up", true);
		parser.feedLine("{partial", false);
		parser.feedLine("[1,2]", true);
		expect(deltas).toEqual([]);
		expect(statuses).toEqual([
			["parse_warning", "CLI 비-JSON 출력 무시"],
			["parse_warning", "불완전한 CLI JSON 출력 무시"],
			["parse_warning", "CLI 비-JSON 출력 무시"],
		]);
		expect(parser.getError?.()).toBeNull();
	});

	it("reports tool activity as status, not answer text", () => {
		const { deltas, statuses, callbacks } = collect();
		const parser = createMuseJsonlLineParser(callbacks);
		parser.feedLine(
			museRecord("task.lifecycle.proposed", {
				event: { kind: "proposed", task_id: "t2", task_kind: "tool.bash" },
			}),
			true,
		);
		parser.feedLine(
			museRecord("tool.result", {
				kind: "tool_result",
				call_id: "c1",
				correlation_facts: { outcome: "ok", tool_name: "bash" },
				text: "tool stdout must not reach the answer",
			}),
			true,
		);
		expect(deltas).toEqual([]);
		expect(statuses).toEqual([
			["tool", "도구 실행: bash"],
			["tool_done", "도구 완료: bash"],
		]);
	});
});

describe("grok streaming JSON output", () => {
	it("streams documented text events and ignores bookkeeping events", () => {
		const { deltas, statuses, callbacks } = collect();
		const parser = createGrokJsonlLineParser(callbacks);
		parser.feedLine(JSON.stringify({ type: "available_commands", commands: [] }), true);
		parser.feedLine(JSON.stringify({ type: "thought", data: "hidden reasoning" }), true);
		parser.feedLine(JSON.stringify({ type: "thought", data: "more reasoning" }), true);
		parser.feedLine(JSON.stringify({ type: "text", data: "Gro" }), true);
		parser.feedLine(JSON.stringify({ type: "text", data: "k answer" }), true);
		parser.feedLine(JSON.stringify({ type: "usage", inputTokens: 3, outputTokens: 2 }), true);
		parser.feedLine(JSON.stringify({ type: "plan", entries: [] }), true);
		parser.feedLine(
			JSON.stringify({ type: "end", stopReason: "end_turn", sessionId: "g_1", num_turns: 1 }),
			true,
		);
		expect(deltas).toEqual(["Gro", "k answer"]);
		expect(statuses).toEqual([["thinking", "생각 중..."]]);
		expect(parser.getError?.()).toBeNull();
	});

	it("accepts delta, content and text shaped frames", () => {
		const { deltas, callbacks } = collect();
		const parser = createGrokJsonlLineParser(callbacks);
		parser.feedLine(JSON.stringify({ type: "delta", delta: "a" }), true);
		parser.feedLine(JSON.stringify({ type: "content", content: "b" }), true);
		parser.feedLine(JSON.stringify({ type: "text", text: "c" }), true);
		parser.feedLine(JSON.stringify({ delta: "d" }), true);
		expect(deltas).toEqual(["a", "b", "c", "d"]);
	});

	it("does not emit the whole message or result again after deltas", () => {
		const { deltas, callbacks } = collect();
		const parser = createGrokJsonlLineParser(callbacks);
		parser.feedLine(JSON.stringify({ type: "text", data: "streamed" }), true);
		parser.feedLine(
			JSON.stringify({ type: "message", message: { role: "assistant", content: "streamed" } }),
			true,
		);
		parser.feedLine(JSON.stringify({ type: "result", result: "streamed" }), true);
		parser.feedLine(JSON.stringify({ type: "end", text: "streamed" }), true);
		expect(deltas).toEqual(["streamed"]);
	});

	it("emits message.content once when no delta was streamed", () => {
		const { deltas, callbacks } = collect();
		const parser = createGrokJsonlLineParser(callbacks);
		parser.feedLine(
			JSON.stringify({ type: "message", message: { role: "user", content: "the prompt" } }),
			true,
		);
		parser.feedLine(
			JSON.stringify({
				type: "assistant",
				message: {
					role: "assistant",
					content: [
						{ type: "text", text: "part one" },
						{ type: "tool_use", name: "bash" },
						{ type: "text", text: " part two" },
					],
				},
			}),
			true,
		);
		parser.feedLine(JSON.stringify({ type: "result", result: "part one part two" }), true);
		expect(deltas).toEqual(["part one part two"]);
	});

	it("emits the final result when it is the only answer text", () => {
		const { deltas, callbacks } = collect();
		const parser = createGrokJsonlLineParser(callbacks);
		parser.feedLine(JSON.stringify({ type: "result", result: "only result" }), true);
		parser.feedLine(JSON.stringify({ type: "end", text: "only result" }), true);
		expect(deltas).toEqual(["only result"]);
	});

	it("reports error events as protocol errors", () => {
		const { deltas, callbacks } = collect();
		const parser = createGrokJsonlLineParser(callbacks);
		parser.feedLine(JSON.stringify({ type: "error", message: "rate limit exceeded" }), true);
		expect(deltas).toEqual([]);
		expect(parser.getError?.()).toBe("rate limit exceeded");

		const second = createGrokJsonlLineParser(collect().callbacks);
		second.feedLine(JSON.stringify({ type: "error", error: { message: "nested failure" } }), true);
		expect(second.getError?.()).toBe("nested failure");

		const third = createGrokJsonlLineParser(collect().callbacks);
		third.feedLine(JSON.stringify({ type: "error" }), true);
		expect(third.getError?.()).toBe("Grok CLI error");

		const fourth = createGrokJsonlLineParser(collect().callbacks);
		fourth.feedLine(JSON.stringify({ type: "result", is_error: true, result: "turn failed" }), true);
		expect(fourth.getError?.()).toBe("turn failed");
	});

	it("reports tool calls as status and warns on non-JSON output", () => {
		const { deltas, statuses, callbacks } = collect();
		const parser = createGrokJsonlLineParser(callbacks);
		parser.feedLine(
			JSON.stringify({
				type: "tool_call",
				toolCallId: "tc1",
				title: "Run ls",
				toolName: "bash",
				rawInput: { command: "ls" },
			}),
			true,
		);
		parser.feedLine(JSON.stringify({ type: "tool_call_update", toolCallId: "tc1", status: "done" }), true);
		parser.feedLine("plain noise", true);
		parser.feedLine("{partial", false);
		expect(deltas).toEqual([]);
		expect(statuses).toEqual([
			["tool", "도구 실행: bash"],
			["parse_warning", "CLI 비-JSON 출력 무시"],
			["parse_warning", "불완전한 CLI JSON 출력 무시"],
		]);
	});
});

describe("grok and muse model listing", () => {
	let binDir: string;

	beforeEach(async () => {
		binDir = await fs.mkdtemp(path.join(os.tmpdir(), "naia-bridge-gm-models-"));
	});

	afterEach(async () => {
		await fs.rm(binDir, { recursive: true, force: true });
	});

	it("parses one model id per line and drops noise", () => {
		const raw = [
			"\u001b[32mmuse-ember-1.1\u001b[0m",
			"  muse-spark-1.3  ",
			"muse-ember-1.1",
			"",
			"Available models:",
			"--model",
			"-rf",
			"bad id with spaces",
			"progress\rmuse-spark-1.2",
			"x".repeat(200),
		].join("\n");
		expect(parseMuseModelsOutput(raw)).toEqual([
			{ id: "muse-ember-1.1", label: "Muse Ember 1.1" },
			{ id: "muse-spark-1.3", label: "Muse Spark 1.3" },
			{ id: "muse-spark-1.2", label: "Muse Spark 1.2" },
		]);
		expect(parseMuseModelsOutput("")).toEqual([]);
	});

	it("caps the number of listed models", () => {
		const raw = Array.from({ length: 200 }, (_, i) => `muse-model-${i}`).join("\n");
		expect(parseMuseModelsOutput(raw)).toHaveLength(64);
	});

	it("lists live muse models through `exec --list-models`", async () => {
		const argvLog = path.join(binDir, "argv.json");
		const fakeMuse = path.join(binDir, "muse");
		await fs.writeFile(
			fakeMuse,
			`#!/usr/bin/env node
require("node:fs").writeFileSync(${JSON.stringify(argvLog)}, JSON.stringify(process.argv.slice(2)));
process.stderr.write("loading catalog\\n");
process.stdout.write("muse-ember-2.0\\nmuse-spark-1.3\\n");
`,
			{ mode: 0o755 },
		);
		const result = await listAdapterModels({ adapter: "muse", resolveCliBin: () => fakeMuse });
		expect(result).toEqual({
			source: "live",
			models: [
				{ id: "muse-ember-2.0", label: "Muse Ember 2.0" },
				{ id: "muse-spark-1.3", label: "Muse Spark 1.3" },
			],
		});
		expect(JSON.parse(await fs.readFile(argvLog, "utf8"))).toEqual(["exec", "--list-models"]);
	});

	it("falls back to the static muse catalog when the CLI is missing or prints nothing usable", async () => {
		const fallback = { source: "fallback", models: [...MUSE_FALLBACK_MODELS] };
		expect(await listAdapterModels({ adapter: "muse", resolveCliBin: () => null })).toEqual(fallback);

		const silentMuse = path.join(binDir, "muse-silent");
		await fs.writeFile(
			silentMuse,
			'#!/usr/bin/env node\nprocess.stdout.write("error: not signed in\\n");\nprocess.exit(1);\n',
			{ mode: 0o755 },
		);
		expect(
			await listAdapterModels({ adapter: "muse", resolveCliBin: () => silentMuse }),
		).toEqual(fallback);

		expect(
			await listAdapterModels({
				adapter: "muse",
				resolveCliBin: () => path.join(binDir, "does-not-exist"),
			}),
		).toEqual(fallback);
	});

	it("falls back when the muse model listing hangs past the timeout", async () => {
		const hangingMuse = path.join(binDir, "muse-hang");
		await fs.writeFile(hangingMuse, "#!/usr/bin/env node\nsetInterval(() => {}, 1000);\n", {
			mode: 0o755,
		});
		const started = Date.now();
		const result = await listAdapterModels({
			adapter: "muse",
			resolveCliBin: () => hangingMuse,
			timeoutMs: 300,
		});
		expect(result).toEqual({ source: "fallback", models: [...MUSE_FALLBACK_MODELS] });
		expect(Date.now() - started).toBeLessThan(5000);
	});

	it("returns the static grok catalog without spawning the CLI", async () => {
		let resolved = 0;
		const result = await listAdapterModels({
			adapter: "grok",
			resolveCliBin: () => {
				resolved += 1;
				return "/nonexistent/grok";
			},
		});
		expect(result).toEqual({ source: "fallback", models: [...GROK_FALLBACK_MODELS] });
		expect(resolved).toBe(0);
	});
});

describe("grok and muse turns deliver the prompt through a private prompt file", () => {
	let binDir: string;
	let workspaceDir: string;
	let stateDir: string;
	let handle: BridgeServerHandle | null = null;

	beforeEach(async () => {
		binDir = await fs.mkdtemp(path.join(os.tmpdir(), "naia-bridge-gm-bin-"));
		workspaceDir = await fs.mkdtemp(path.join(os.tmpdir(), "naia-bridge-gm-ws-"));
		stateDir = await fs.mkdtemp(path.join(os.tmpdir(), "naia-bridge-gm-state-"));
	});

	afterEach(async () => {
		if (handle) {
			await handle.close();
			handle = null;
		}
		await fs.rm(binDir, { recursive: true, force: true });
		await fs.rm(workspaceDir, { recursive: true, force: true });
		await fs.rm(stateDir, { recursive: true, force: true });
	});

	/**
	 * Fake CLI: records argv, the prompt file path/content/mode and stdin into
	 * `<name>.record.json`, then prints the JSONL lines given as `outputLines`.
	 */
	async function writeFakeCli(name: string, outputLines: string[], exitCode = 0): Promise<{
		bin: string;
		record: string;
	}> {
		const bin = path.join(binDir, name);
		const record = path.join(binDir, `${name}.record.json`);
		await fs.writeFile(
			bin,
			`#!/usr/bin/env node
const fs = require("node:fs");
const args = process.argv.slice(2);
const idx = args.indexOf("--prompt-file");
const promptPath = idx >= 0 ? args[idx + 1] : null;
let stdin = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (c) => { stdin += c; });
process.stdin.on("end", () => {
  const stat = promptPath ? fs.statSync(promptPath) : null;
  fs.writeFileSync(${JSON.stringify(record)}, JSON.stringify({
    args,
    promptPath,
    prompt: promptPath ? fs.readFileSync(promptPath, "utf8") : null,
    mode: stat ? (stat.mode & 0o777) : null,
    stdin,
  }));
  for (const line of ${JSON.stringify(outputLines)}) process.stdout.write(line + "\\n");
  process.exit(${exitCode});
});
`,
			{ mode: 0o755 },
		);
		return { bin, record };
	}

	interface FakeCliRecord {
		args: string[];
		promptPath: string;
		prompt: string;
		mode: number;
		stdin: string;
	}

	async function runTurn(
		manager: ExecutionManager,
		req: Record<string, unknown>,
	): Promise<{ text: string; errors: Array<[string, string]>; sessionIds: string[]; done: number }> {
		const out = { text: "", errors: [] as Array<[string, string]>, sessionIds: [] as string[], done: 0 };
		await manager.runChatTurn(
			{ requestId: `req-${Math.random().toString(36).slice(2)}`, cwd: workspaceDir, ...req } as never,
			{
				onDelta: (t) => {
					out.text += t;
				},
				onDone: () => {
					out.done += 1;
				},
				onError: (code, message) => {
					out.errors.push([code, message]);
				},
				onSessionId: (sid) => {
					out.sessionIds.push(sid);
				},
			},
		);
		return out;
	}

	const HOSTILE_PROMPT = "--yolo --disable-sandbox\n-rf /\n$(touch pwned) `id`\n마지막 줄 \"quoted\"";

	it("muse: multiline leading-dash prompt reaches the CLI only through a 0600 file that is removed", async () => {
		const fake = await writeFakeCli("muse", [
			museRecord("run.output.delta", { kind: "run_output_delta", text: "muse " }),
			museRecord("run.output.delta", { kind: "run_output_delta", text: "says hi" }),
			museRecord("run.terminal.completed", {
				kind: "run_terminal",
				terminal: "completed",
				text: "muse says hi",
			}),
		]);
		const manager = new ExecutionManager({
			workspaceAllow: [workspaceDir],
			mcpEntrypoint: null,
			resolveCliBin: (id) => (id === "muse" ? fake.bin : null),
		});

		const result = await runTurn(manager, {
			adapter: "muse",
			prompt: HOSTILE_PROMPT,
			model: "muse-spark-1.3",
			sessionId: MUSE_SESSION,
			autoApprove: true,
		});
		expect(result.errors).toEqual([]);
		expect(result.text).toBe("muse says hi");
		expect(result.done).toBe(1);
		expect(result.sessionIds).toContain(MUSE_SESSION);

		const rec = JSON.parse(await fs.readFile(fake.record, "utf8")) as FakeCliRecord;
		expect(rec.args).toEqual([
			"exec",
			"--json",
			"--disable-request-user-input",
			"--session-id",
			MUSE_SESSION,
			"--model",
			"muse-spark-1.3",
			"--prompt-file",
			rec.promptPath,
		]);
		// autoApprove without the bridge-level allow never adds a bypass flag.
		expect(rec.args).not.toContain("--disable-approval");
		expect(rec.prompt).toBe(HOSTILE_PROMPT);
		expect(rec.stdin).toBe("");
		expect(rec.mode).toBe(0o600);
		expect(path.dirname(rec.promptPath)).toBe(os.tmpdir());
		expect(path.basename(rec.promptPath)).toMatch(/^naia-prompt-\d+-[0-9a-f-]{36}\.txt$/);
		for (const arg of rec.args) {
			expect(arg).not.toContain("--yolo");
			expect(arg).not.toContain("pwned");
		}
		await expect(fs.access(rec.promptPath)).rejects.toThrow();
		await expect(fs.access(path.join(workspaceDir, "pwned"))).rejects.toThrow();
	});

	it("muse: bridge-level auto-approve adds only the verified --disable-approval flag", async () => {
		const fake = await writeFakeCli("muse", [
			museRecord("run.output.delta", { kind: "run_output_delta", text: "ok" }),
		]);
		const manager = new ExecutionManager({
			workspaceAllow: [workspaceDir],
			mcpEntrypoint: null,
			allowAutoApprove: true,
			resolveCliBin: (id) => (id === "muse" ? fake.bin : null),
		});

		await runTurn(manager, { adapter: "muse", prompt: "go", autoApprove: true });
		const approved = JSON.parse(await fs.readFile(fake.record, "utf8")) as FakeCliRecord;
		expect(approved.args.slice(0, 4)).toEqual([
			"exec",
			"--json",
			"--disable-request-user-input",
			"--disable-approval",
		]);

		await runTurn(manager, { adapter: "muse", prompt: "go" });
		const plain = JSON.parse(await fs.readFile(fake.record, "utf8")) as FakeCliRecord;
		expect(plain.args).not.toContain("--disable-approval");
	});

	it("muse: a failed run surfaces as an error and still removes the prompt file", async () => {
		const fake = await writeFakeCli(
			"muse",
			[
				museRecord("run.terminal.failed", {
					kind: "run_terminal",
					terminal: "failed",
					reason: "upstream model unavailable",
					text: "",
				}),
			],
			1,
		);
		const manager = new ExecutionManager({
			workspaceAllow: [workspaceDir],
			mcpEntrypoint: null,
			resolveCliBin: (id) => (id === "muse" ? fake.bin : null),
		});

		const result = await runTurn(manager, { adapter: "muse", prompt: "-fail please" });
		expect(result.text).toBe("");
		expect(result.done).toBe(0);
		expect(result.errors).toHaveLength(1);
		const rec = JSON.parse(await fs.readFile(fake.record, "utf8")) as FakeCliRecord;
		expect(rec.prompt).toBe("-fail please");
		await expect(fs.access(rec.promptPath)).rejects.toThrow();
	});

	it("muse: a protocol failure with exit code 0 is still reported as an error", async () => {
		const fake = await writeFakeCli("muse", [
			museRecord("run.terminal.failed", {
				kind: "run_terminal",
				terminal: "failed",
				reason: "upstream model unavailable",
				text: "",
			}),
		]);
		const manager = new ExecutionManager({
			workspaceAllow: [workspaceDir],
			mcpEntrypoint: null,
			resolveCliBin: (id) => (id === "muse" ? fake.bin : null),
		});

		const result = await runTurn(manager, { adapter: "muse", prompt: "hi" });
		expect(result.done).toBe(0);
		expect(result.errors).toHaveLength(1);
		expect(result.errors[0][0]).toBe("cli_error");
		expect(result.errors[0][1]).toContain("upstream model unavailable");
	});

	it("grok: prompt file delivery, resume/model flags, streamed text and session id", async () => {
		const fake = await writeFakeCli("grok", [
			JSON.stringify({ type: "thought", data: "thinking" }),
			JSON.stringify({ type: "text", data: "grok " }),
			JSON.stringify({ type: "text", data: "says hi" }),
			JSON.stringify({ type: "end", stopReason: "end_turn", sessionId: "grok_sess_9" }),
		]);
		const manager = new ExecutionManager({
			workspaceAllow: [workspaceDir],
			mcpEntrypoint: null,
			allowAutoApprove: true,
			resolveCliBin: (id) => (id === "grok" ? fake.bin : null),
		});

		const result = await runTurn(manager, {
			adapter: "grok",
			prompt: HOSTILE_PROMPT,
			model: "grok-4.6",
			sessionId: "grok_sess_8",
			autoApprove: true,
		});
		expect(result.errors).toEqual([]);
		expect(result.text).toBe("grok says hi");
		expect(result.sessionIds).toContain("grok_sess_9");

		const rec = JSON.parse(await fs.readFile(fake.record, "utf8")) as FakeCliRecord;
		expect(rec.args).toEqual([
			"--output-format",
			"streaming-json",
			"--always-approve",
			"--resume",
			"grok_sess_8",
			"--model",
			"grok-4.6",
			"--prompt-file",
			rec.promptPath,
		]);
		expect(rec.prompt).toBe(HOSTILE_PROMPT);
		expect(rec.stdin).toBe("");
		expect(rec.mode).toBe(0o600);
		await expect(fs.access(rec.promptPath)).rejects.toThrow();

		const noApprove = await runTurn(manager, { adapter: "grok", prompt: "plain" });
		expect(noApprove.errors).toEqual([]);
		const plain = JSON.parse(await fs.readFile(fake.record, "utf8")) as FakeCliRecord;
		expect(plain.args).not.toContain("--always-approve");
		expect(plain.args).not.toContain("--resume");
	});

	it("grok: an error event surfaces as an error and the prompt file is removed", async () => {
		const fake = await writeFakeCli("grok", [
			JSON.stringify({ type: "error", message: "model overloaded" }),
		]);
		const manager = new ExecutionManager({
			workspaceAllow: [workspaceDir],
			mcpEntrypoint: null,
			resolveCliBin: (id) => (id === "grok" ? fake.bin : null),
		});

		const result = await runTurn(manager, { adapter: "grok", prompt: "--help" });
		expect(result.done).toBe(0);
		expect(result.errors).toHaveLength(1);
		expect(result.errors[0][0]).toBe("cli_error");
		expect(result.errors[0][1]).toContain("model overloaded");
		const rec = JSON.parse(await fs.readFile(fake.record, "utf8")) as FakeCliRecord;
		expect(rec.prompt).toBe("--help");
		await expect(fs.access(rec.promptPath)).rejects.toThrow();
	});

	it("leaves no prompt file behind when the CLI binary cannot be spawned", async () => {
		const before = (await fs.readdir(os.tmpdir())).filter((n) =>
			n.startsWith(`naia-prompt-${process.pid}-`),
		);
		const manager = new ExecutionManager({
			workspaceAllow: [workspaceDir],
			mcpEntrypoint: null,
			resolveCliBin: (id) => (id === "muse" ? path.join(binDir, "missing-muse") : null),
		});
		const result = await runTurn(manager, { adapter: "muse", prompt: "hi" });
		expect(result.done).toBe(0);
		expect(result.errors.length).toBeGreaterThan(0);
		const after = (await fs.readdir(os.tmpdir())).filter((n) =>
			n.startsWith(`naia-prompt-${process.pid}-`),
		);
		expect(after).toEqual(before);
	});

	it("serves both adapters over the HTTP API: detection, models and a chat turn", async () => {
		const fakeMuse = await writeFakeCli("muse", [
			museRecord("run.output.delta", { kind: "run_output_delta", text: "http muse answer" }),
			museRecord("run.terminal.completed", {
				kind: "run_terminal",
				terminal: "completed",
				text: "http muse answer",
			}),
		]);
		const fakeGrok = await writeFakeCli("grok", [
			JSON.stringify({ type: "text", data: "http grok answer" }),
			JSON.stringify({ type: "end", sessionId: "grok_http_1" }),
		]);
		handle = await createBridgeServer({
			host: "127.0.0.1",
			port: 0,
			stateDir,
			workspaceAllow: [workspaceDir],
			resolveCliBin: (id) => {
				if (id === "muse") return fakeMuse.bin;
				if (id === "grok") return fakeGrok.bin;
				return null;
			},
		});
		const token = await pairAndGetToken(handle.port, handle.pairingCode);
		const auth = { Authorization: `Bearer ${token}` };
		const base = `http://127.0.0.1:${handle.port}`;

		const adaptersRes = await fetch(`${base}/v1/adapters`, { headers: auth });
		expect(adaptersRes.status).toBe(200);
		const adaptersJson = (await adaptersRes.json()) as {
			adapters: Array<{ id: string; label?: string; available: boolean; builtin?: boolean }>;
		};
		for (const [id, label] of [
			["grok", "Grok CLI"],
			["muse", "Muse CLI"],
		]) {
			const found = adaptersJson.adapters.find((a) => a.id === id);
			expect(found).toMatchObject({ id, label, available: true, builtin: true });
		}

		const grokModels = await fetch(`${base}/v1/models?adapter=grok`, { headers: auth });
		expect(grokModels.status).toBe(200);
		expect(await grokModels.json()).toMatchObject({
			source: "fallback",
			models: [...GROK_FALLBACK_MODELS],
		});

		// The fake muse prints JSONL (no bare model ids) for `exec --list-models`.
		const museModels = await fetch(`${base}/v1/models?adapter=muse`, { headers: auth });
		expect(museModels.status).toBe(200);
		expect(await museModels.json()).toMatchObject({
			source: "fallback",
			models: [...MUSE_FALLBACK_MODELS],
		});

		for (const [adapter, answer, sessionId] of [
			["muse", "http muse answer", MUSE_SESSION],
			["grok", "http grok answer", "grok_http_1"],
		]) {
			const chatRes = await fetch(`${base}/v1/chat/stream`, {
				method: "POST",
				headers: { ...auth, "Content-Type": "application/json" },
				body: JSON.stringify({
					requestId: `req-http-${adapter}`,
					adapter,
					prompt: "-hello over http",
					cwd: workspaceDir,
				}),
			});
			expect(chatRes.status).toBe(200);
			const sse = await chatRes.text();
			expect(sse).toContain(answer);
			expect(sse).toContain("event: done");
			expect(sse).toContain(`"sessionId":"${sessionId}"`);
			expect(sse.split(answer).length - 1).toBe(1);
		}

		const museRec = JSON.parse(await fs.readFile(fakeMuse.record, "utf8")) as FakeCliRecord;
		expect(museRec.prompt).toBe("-hello over http");
		await expect(fs.access(museRec.promptPath)).rejects.toThrow();
	});
});
