import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { CliAdapterRegistry } from "../src/adapter-registry.js";
import { buildCliArgv } from "../src/adapters.js";
import { type BridgeServerHandle, createBridgeServer } from "../src/server.js";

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

describe("B-P1-2 §2.5 Builtin CLI Presets (agy/claude/codex/gemini/opencode) & sessionId extraction", () => {
	let stateDir: string;
	let binDir: string;
	let workspaceDir: string;
	let handle: BridgeServerHandle | null = null;

	beforeEach(async () => {
		stateDir = await fs.mkdtemp(path.join(os.tmpdir(), "naia-bridge-v25-state-"));
		binDir = await fs.mkdtemp(path.join(os.tmpdir(), "naia-bridge-v25-bin-"));
		workspaceDir = await fs.mkdtemp(path.join(os.tmpdir(), "naia-bridge-v25-ws-"));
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

	it("aligns agy, claude, codex, gemini, and opencode builtin presets with §2.5 flags and NDJSON stdin", () => {
		const registry = new CliAdapterRegistry();

		// agy (1.5.25): stream-json input/output + NDJSON user event stdin
		const agy = registry.get("agy");
		expect(agy).toBeDefined();
		expect(agy?.stdinMode).toBe("ndjson");
		expect(agy?.outputFormat).toBe("jsonl");
		expect(agy?.buildInvocation({})).toEqual([
			"--input-format",
			"stream-json",
			"--output-format",
			"stream-json",
		]);
		expect(
			agy?.buildInvocation(
				{ model: "gemini-2.5-pro", sessionId: "agy-sess-1", autoApprove: true },
				{ allowAutoApprove: true },
			),
		).toEqual([
			"--input-format",
			"stream-json",
			"--output-format",
			"stream-json",
			"--dangerously-skip-permissions",
			"--resume",
			"agy-sess-1",
			"--model",
			"gemini-2.5-pro",
		]);
		expect(agy?.encodeStdin("hello agy")).toBe(
			`${JSON.stringify({ event: "user", message: { content: "hello agy" } })}\n`,
		);

		// claude (2.1.310): -p --output-format stream-json --verbose
		const claude = registry.get("claude");
		expect(claude).toBeDefined();
		expect(claude?.stdinMode).toBe("text");
		expect(claude?.outputFormat).toBe("jsonl");
		expect(claude?.buildInvocation({})).toEqual([
			"-p",
			"--output-format",
			"stream-json",
			"--verbose",
		]);
		expect(
			claude?.buildInvocation(
				{ model: "sonnet", sessionId: "claude-sess-1", autoApprove: true },
				{ allowAutoApprove: true },
			),
		).toEqual([
			"-p",
			"--output-format",
			"stream-json",
			"--verbose",
			"--dangerously-skip-permissions",
			"--resume",
			"claude-sess-1",
			"--model",
			"sonnet",
		]);

		// codex (0.170.0): new session vs resume session (never --full-auto, no -s on resume)
		const codex = registry.get("codex");
		expect(codex).toBeDefined();
		expect(codex?.stdinMode).toBe("text");
		expect(codex?.outputFormat).toBe("jsonl");
		expect(codex?.buildInvocation({})).toEqual([
			"exec",
			"--json",
			"--skip-git-repo-check",
			"-s",
			"workspace-write",
			"-",
		]);
		const codexNewApprove = codex?.buildInvocation(
			{ model: "gpt-5", autoApprove: true },
			{ allowAutoApprove: true },
		);
		expect(codexNewApprove).toEqual([
			"exec",
			"--json",
			"--skip-git-repo-check",
			"--approve-for-me",
			"-m",
			"gpt-5",
			"-",
		]);
		expect(codexNewApprove).not.toContain("-s");
		expect(codexNewApprove).not.toContain("--sandbox");
		expect(codexNewApprove).not.toContain("--full-auto");

		const codexResume = codex?.buildInvocation(
			{ sessionId: "thr_abc123", model: "gpt-5", autoApprove: true },
			{ allowAutoApprove: true },
		);
		expect(codexResume).toEqual([
			"exec",
			"resume",
			"--json",
			"--skip-git-repo-check",
			"-c",
			'approval_policy="never"',
			"-m",
			"gpt-5",
			"thr_abc123",
			"-",
		]);
		expect(codexResume).not.toContain("-s");
		expect(codexResume).not.toContain("--full-auto");

		// gemini (opt-in): -p "" --output-format stream-json + --resume + --model
		const gemini = registry.get("gemini");
		expect(gemini).toBeDefined();
		expect(gemini?.stdinMode).toBe("text");
		expect(gemini?.outputFormat).toBe("jsonl");
		expect(
			gemini?.buildInvocation({ model: "gemini-2.5", sessionId: "gem-sess-1" }),
		).toEqual([
			"-p",
			"",
			"--output-format",
			"stream-json",
			"--resume",
			"gem-sess-1",
			"--model",
			"gemini-2.5",
		]);

		// opencode builtin preset
		const opencode = registry.get("opencode");
		expect(opencode).toBeDefined();
		expect(opencode?.builtin).toBe(true);
		expect(opencode?.stdinMode).toBe("text");
		expect(opencode?.outputFormat).toBe("jsonl");
		expect(
			opencode?.buildInvocation({ model: "anthropic/claude-sonnet", sessionId: "oc-sess-1" }),
		).toEqual([
			"run",
			"--format",
			"json",
			"--session",
			"oc-sess-1",
			"--model",
			"anthropic/claude-sonnet",
		]);
		expect(opencode?.extractSessionId?.('{"type":"step","sessionID":"oc_999"}')).toBe("oc_999");

		// buildCliArgv stays consistent with builtin presets
		expect(buildCliArgv("agy", { model: "m1" })).toEqual(agy?.buildInvocation({ model: "m1" }));
		expect(buildCliArgv("claude", { model: "m1" })).toEqual(claude?.buildInvocation({ model: "m1" }));
		expect(buildCliArgv("codex", { sessionId: "thr_1" })).toEqual(
			codex?.buildInvocation({ sessionId: "thr_1" }),
		);
		expect(buildCliArgv("gemini", { sessionId: "g_1" })).toEqual(
			gemini?.buildInvocation({ sessionId: "g_1" }),
		);
		expect(buildCliArgv("opencode", { sessionId: "oc_1" })).toEqual(
			opencode?.buildInvocation({ sessionId: "oc_1" }),
		);
	});

	it("supports declarative resumeArgsTemplate and sessionIdJsonPath in cli-adapters.json", async () => {
		const registry = new CliAdapterRegistry({ includeBuiltins: false });
		const filePath = path.join(stateDir, "cli-adapters.json");
		await fs.writeFile(
			filePath,
			JSON.stringify({
				adapters: [
					{
						id: "aider-custom",
						displayName: "Aider Custom",
						binary: "/usr/bin/env",
						argsTemplate: ["--model", "{{model}}"],
						resumeArgsTemplate: ["--resume", "{{sessionId}}", "--model", "{{model}}"],
						inputMode: "stdin-ndjson",
						outputMode: "jsonl",
						sessionIdJsonPath: "meta.session.id",
					},
				],
			}),
		);
		const result = await registry.loadFromFile(filePath);
		expect(result).toEqual({ loaded: ["aider-custom"], errors: [] });
		const adapter = registry.get("aider-custom");
		expect(adapter?.stdinMode).toBe("ndjson");
		expect(adapter?.outputFormat).toBe("jsonl");
		expect(adapter?.buildInvocation({ model: "m", sessionId: "s-42" })).toEqual([
			"--resume",
			"s-42",
			"--model",
			"m",
		]);
		expect(
			adapter?.extractSessionId?.('{"meta":{"session":{"id":"nested_sid_77"}}}'),
		).toBe("nested_sid_77");
	});

	it("extracts sessionId from JSONL stdout on both /v1/cli/run and /v1/chat/stream SSE done events", async () => {
		const mockCodex = path.join(binDir, "mock-codex.mjs");
		await fs.writeFile(
			mockCodex,
			`#!/usr/bin/env node
let stdin = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (c) => { stdin += c; });
process.stdin.on("end", () => {
  process.stdout.write(JSON.stringify({ type: "thread.started", thread_id: "thr_live_88" }) + "\\n");
  process.stdout.write(JSON.stringify({ type: "message", text: "ARGS:" + JSON.stringify(process.argv.slice(2)) + " STDIN:" + stdin.trim() }));
});
`,
			{ mode: 0o755 },
		);

		const mockAgy = path.join(binDir, "mock-agy-ndjson.mjs");
		await fs.writeFile(
			mockAgy,
			`#!/usr/bin/env node
let stdin = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (c) => { stdin += c; });
process.stdin.on("end", () => {
  const payload = JSON.parse(stdin.trim());
  process.stdout.write(JSON.stringify({ event: "done", conversation_id: "conv_agy_55", echo: payload.message.content }));
});
`,
			{ mode: 0o755 },
		);

		handle = await createBridgeServer({
			host: "127.0.0.1",
			port: 0,
			stateDir,
			workspaceAllow: [workspaceDir],
			resolveCliBin: (id) => {
				if (id === "codex") return mockCodex;
				if (id === "agy") return mockAgy;
				return null;
			},
		});
		const token = await pairAndGetToken(handle.port, handle.pairingCode);

		// 1. /v1/cli/run JSON returns extracted thread_id as sessionId
		const cliRunRes = await fetch(`http://127.0.0.1:${handle.port}/v1/cli/run`, {
			method: "POST",
			headers: {
				Authorization: `Bearer ${token}`,
				"Content-Type": "application/json",
			},
			body: JSON.stringify({
				cli: "codex",
				prompt: "check codex flags",
				cwd: workspaceDir,
			}),
		});
		expect(cliRunRes.status).toBe(200);
		const cliRunJson = (await cliRunRes.json()) as {
			ok: boolean;
			sessionId?: string;
			output: string;
		};
		expect(cliRunJson.ok).toBe(true);
		expect(cliRunJson.sessionId).toBe("thr_live_88");
		expect(cliRunJson.output).toContain("--skip-git-repo-check");

		// 2. /v1/chat/stream SSE done event includes extracted conversation_id (even without trailing newline)
		const chatRes = await fetch(`http://127.0.0.1:${handle.port}/v1/chat/stream`, {
			method: "POST",
			headers: {
				Authorization: `Bearer ${token}`,
				"Content-Type": "application/json",
			},
			body: JSON.stringify({
				requestId: "req-agy-sid-1",
				adapter: "agy",
				prompt: "hello stream-json",
				cwd: workspaceDir,
			}),
		});
		expect(chatRes.status).toBe(200);
		const sseText = await chatRes.text();
		expect(sseText).toContain("hello stream-json");
		expect(sseText).toContain("event: done");
		expect(sseText).toContain('"sessionId":"conv_agy_55"');
	});
});
