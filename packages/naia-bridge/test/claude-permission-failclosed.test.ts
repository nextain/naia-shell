/**
 * alpha-bridge-cli-approval-1211-fx1 red (review findings #1/#2 [국소]):
 * - #1: the shipped default helper must be a runnable entrypoint, and the
 *   exact hook command from the generated --settings file must drive a
 *   permission prompt through approval to allow.
 * - #2: server-side re-gating ((나)/(다)) through the internal endpoint and
 *   turn-end cancellation (fail-closed) through the public API.
 */
import { spawn } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { defaultClaudePermissionHelperPath } from "../src/claude-permission.js";
import { createBridgeServer } from "../src/server.js";

type BridgeHandle = Awaited<ReturnType<typeof createBridgeServer>>;

let stateDir = "";
let handle: BridgeHandle | null = null;
let streamReader: ReadableStreamDefaultReader<Uint8Array> | null = null;

afterEach(async () => {
	if (streamReader) {
		try {
			await streamReader.cancel();
		} catch {
			// already closed
		}
		streamReader = null;
	}
	if (handle) {
		await handle.close();
		handle = null;
	}
	if (stateDir) {
		await fs.rm(stateDir, {
			recursive: true,
			force: true,
			maxRetries: 5,
			retryDelay: 100,
		});
		stateDir = "";
	}
});

async function pairAndGetToken(port: number, pairingCode: string): Promise<string> {
	const res = await fetch(`http://127.0.0.1:${port}/v1/pair/exchange`, {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify({ code: pairingCode }),
	});
	if (res.status !== 200) throw new Error(`pair failed: ${res.status}`);
	const data = (await res.json()) as { token: string };
	return data.token;
}

interface OpenTurn {
	baseUrl: string;
	token: string;
	permToken: string;
	argvPath: string;
	workspaceDir: string;
	requestId: string;
	events: Array<{ event: string; data: Record<string, unknown> }>;
}

async function openClaudeTurn(options: {
	allowExec: boolean;
	allowBrowser: boolean;
}): Promise<OpenTurn> {
	stateDir = await fs.mkdtemp(path.join(os.tmpdir(), "naia-bridge-claudeperm-"));
	const workspaceDir = path.join(stateDir, "workspace");
	await fs.mkdir(workspaceDir, { recursive: true, mode: 0o700 });
	const tokenOutPath = path.join(stateDir, "perm-token.txt");
	const argvOutPath = path.join(stateDir, "argv.json");
	const fakeClaude = path.join(stateDir, "fake-claude.mjs");
	await fs.writeFile(
		fakeClaude,
		`#!/usr/bin/env node
import fs from "node:fs";
fs.writeFileSync(${JSON.stringify(argvOutPath)}, JSON.stringify(process.argv.slice(2)));
if (process.env.NAIA_PERMISSION_TOKEN) {
  fs.writeFileSync(${JSON.stringify(tokenOutPath)}, String(process.env.NAIA_PERMISSION_TOKEN));
}
setTimeout(() => {}, 20_000);
`,
		{ mode: 0o755 },
	);
	handle = await createBridgeServer({
		host: "127.0.0.1",
		port: 0,
		stateDir,
		workspaceAllow: [workspaceDir],
		mcpEntrypoint: null,
		allowExec: options.allowExec,
		allowBrowser: options.allowBrowser,
		resolveCliBin: (id) => (id === "claude" ? fakeClaude : null),
	});
	const baseUrl = `http://127.0.0.1:${handle.port}`;
	const token = await pairAndGetToken(handle.port, handle.pairingCode);
	const requestId = `req-${Date.now()}-${Math.floor(Math.random() * 1_000_000)}`;
	const streamRes = await fetch(`${baseUrl}/v1/chat/stream`, {
		method: "POST",
		headers: {
			Authorization: `Bearer ${token}`,
			"Content-Type": "application/json",
		},
		body: JSON.stringify({ requestId, adapter: "claude", prompt: "파일 만들어 줘" }),
	});
	expect(streamRes.status).toBe(200);
	const events: Array<{ event: string; data: Record<string, unknown> }> = [];
	const reader = streamRes.body!.getReader();
	streamReader = reader;
	const decoder = new TextDecoder();
	let buf = "";
	void (async () => {
		for (;;) {
			const { done, value } = await reader.read();
			if (done) break;
			buf += decoder.decode(value, { stream: true });
			for (;;) {
				const sep = buf.indexOf("\n\n");
				if (sep === -1) break;
				const frame = buf.slice(0, sep);
				buf = buf.slice(sep + 2);
				const ev = /^event: (.*)$/m.exec(frame)?.[1]?.trim() ?? "";
				const ds = /^data: (.*)$/m.exec(frame)?.[1] ?? "{}";
				try {
					events.push({ event: ev, data: JSON.parse(ds) as Record<string, unknown> });
				} catch {
					// ignore malformed test frames
				}
				if (ev === "done" || ev === "error") {
					try {
						await reader.cancel();
					} catch {
						// ignore
					}
					return;
				}
			}
		}
	})().catch(() => {});
	let argv: string[] = [];
	for (let i = 0; i < 50 && argv.length === 0; i++) {
		await new Promise((r) => setTimeout(r, 100));
		try {
			argv = JSON.parse(await fs.readFile(argvOutPath, "utf8")) as string[];
		} catch {
			// not written yet
		}
	}
	expect(argv).toContain("--settings");
	let permToken = "";
	for (let i = 0; i < 50 && !permToken; i++) {
		await new Promise((r) => setTimeout(r, 100));
		try {
			permToken = (await fs.readFile(tokenOutPath, "utf8")).trim();
		} catch {
			// not written yet
		}
	}
	expect(permToken.length).toBeGreaterThan(16);
	return { baseUrl, token, permToken, argvPath: argvOutPath, workspaceDir, requestId, events };
}

async function readArgv(argvPath: string): Promise<string[]> {
	for (let i = 0; i < 50; i++) {
		try {
			const argv = JSON.parse(await fs.readFile(argvPath, "utf8")) as string[];
			if (argv.length > 0) return argv;
		} catch {
			// not written yet
		}
		await new Promise((r) => setTimeout(r, 100));
	}
	throw new Error("fake claude argv never appeared");
}

function runShellCommand(
	command: string,
	options: { stdin: string; env: NodeJS.ProcessEnv; timeoutMs: number },
): Promise<{ code: number | null; stdout: string; stderr: string }> {
	return new Promise((resolve, reject) => {
		const child = spawn("sh", ["-c", command], {
			env: options.env,
			stdio: ["pipe", "pipe", "pipe"],
		});
		let stdout = "";
		let stderr = "";
		const timer = setTimeout(() => {
			child.kill("SIGKILL");
			reject(new Error(`hook command timed out after ${options.timeoutMs}ms: ${stderr}`));
		}, options.timeoutMs);
		child.stdout.on("data", (chunk: Buffer) => {
			stdout += chunk.toString("utf8");
		});
		child.stderr.on("data", (chunk: Buffer) => {
			stderr += chunk.toString("utf8");
		});
		child.on("error", (err) => {
			clearTimeout(timer);
			reject(err);
		});
		child.on("close", (code) => {
			clearTimeout(timer);
			resolve({ code, stdout, stderr });
		});
		child.stdin.write(options.stdin);
		child.stdin.end();
	});
}

async function waitForApprovalEvent(
	events: OpenTurn["events"],
	timeoutMs = 10_000,
): Promise<Record<string, unknown>> {
	for (let i = 0; i < timeoutMs / 100; i++) {
		const found = events.find((e) => e.event === "approval_request");
		if (found) return found.data;
		await new Promise((r) => setTimeout(r, 100));
	}
	throw new Error("approval_request SSE event never appeared");
}

describe("default helper is a runnable entrypoint (finding #1)", () => {
	it("points at the bin entry script, not the bare dist module", async () => {
		const helperPath = defaultClaudePermissionHelperPath();
		expect(helperPath.endsWith(path.join("bin", "naia-claude-permission.mjs"))).toBe(true);
		await fs.access(helperPath);
	});

	it("the default helper answers a hook call with deny JSON (no bridge needed)", async () => {
		const helperPath = defaultClaudePermissionHelperPath();
		const result = await runShellCommand(`'${process.execPath}' '${helperPath}'`, {
			stdin: JSON.stringify({
				tool_name: "Write",
				tool_input: { file_path: "/w/a.md" },
				tool_use_id: "u1",
			}),
			env: { ...process.env, NAIA_ALLOW_EXEC: "1", NAIA_WORKSPACES: JSON.stringify(["/w"]) },
			timeoutMs: 30_000,
		});
		expect(result.code).toBe(0);
		const parsed = JSON.parse(result.stdout.trim()) as {
			hookSpecificOutput: { permissionDecision: string };
		};
		expect(parsed.hookSpecificOutput.permissionDecision).toBe("deny");
	}, 30_000);
});

describe("hook command from the generated --settings runs the approval round-trip (finding #1)", () => {
	it("runs the exact settings hook command: SSE approval_request -> approve -> allow", async () => {
		const turn = await openClaudeTurn({ allowExec: true, allowBrowser: true });
		const argv = await readArgv(turn.argvPath);
		const settingsIdx = argv.indexOf("--settings");
		expect(settingsIdx).toBeGreaterThanOrEqual(0);
		const settingsPath = argv[settingsIdx + 1];
		const settings = JSON.parse(await fs.readFile(settingsPath, "utf8")) as {
			hooks: { PreToolUse: Array<{ matcher: string; hooks: Array<{ command: string }> }> };
		};
		const hookCommand = settings.hooks.PreToolUse[0]?.hooks[0]?.command;
		expect(typeof hookCommand).toBe("string");
		// The shipped command must invoke the runnable bin entry, never the
		// bare dist module (which has no stdin entrypoint and stays silent).
		expect(hookCommand).toContain("naia-claude-permission");
		expect(hookCommand).not.toContain("dist/claude-permission-helper.js");

		const hookStdin = JSON.stringify({
			tool_name: "Write",
			tool_input: { file_path: `${turn.workspaceDir}/self-intro.md` },
			tool_use_id: "hook-u1",
		});
		const hookDone = runShellCommand(hookCommand as string, {
			stdin: hookStdin,
			env: {
				...process.env,
				NAIA_BRIDGE_URL: turn.baseUrl,
				NAIA_WORKSPACES: JSON.stringify([turn.workspaceDir]),
				NAIA_ALLOW_EXEC: "1",
				NAIA_ALLOW_BROWSER: "1",
				NAIA_PERMISSION_WAIT_MS: "15000",
			},
			timeoutMs: 30_000,
		});
		const approvalEvent = await waitForApprovalEvent(turn.events);
		expect(typeof approvalEvent["approvalId"]).toBe("string");
		expect(typeof approvalEvent["approvalCode"]).toBe("string");

		const decRes = await fetch(
			`${turn.baseUrl}/v1/approvals/${encodeURIComponent(String(approvalEvent["approvalId"]))}/decision`,
			{
				method: "POST",
				headers: {
					Authorization: `Bearer ${turn.token}`,
					"Content-Type": "application/json",
				},
				body: JSON.stringify({
					decision: "approve",
					approvalCode: approvalEvent["approvalCode"],
					scope: "once",
				}),
			},
		);
		expect(decRes.status).toBe(200);

		const hookResult = await hookDone;
		expect(hookResult.code).toBe(0);
		const parsed = JSON.parse(hookResult.stdout.trim()) as {
			hookSpecificOutput: { permissionDecision: string };
		};
		expect(parsed.hookSpecificOutput.permissionDecision).toBe("allow");
	}, 60_000);
});

describe("server re-gates every permission request (finding #2)", () => {
	it("denies exec tools with the Korean --allow-exec reason when exec is off (나)", async () => {
		const turn = await openClaudeTurn({ allowExec: false, allowBrowser: false });
		const res = await fetch(`${turn.baseUrl}/v1/internal/claude-permission/request`, {
			method: "POST",
			headers: {
				"Content-Type": "application/json",
				"X-Naia-Permission-Token": turn.permToken,
			},
			body: JSON.stringify({
				toolName: "Write",
				filePath: `${turn.workspaceDir}/a.md`,
				summary: "쓰기",
			}),
		});
		expect(res.status).toBe(200);
		const data = (await res.json()) as { denied?: boolean; reason?: string };
		expect(data.denied).toBe(true);
		expect(data.reason ?? "").toContain("--allow-exec");
	});

	it("denies browser tools with the Korean --allow-browser reason when browser is off (나)", async () => {
		const turn = await openClaudeTurn({ allowExec: false, allowBrowser: false });
		const res = await fetch(`${turn.baseUrl}/v1/internal/claude-permission/request`, {
			method: "POST",
			headers: {
				"Content-Type": "application/json",
				"X-Naia-Permission-Token": turn.permToken,
			},
			body: JSON.stringify({
				toolName: "WebFetch",
				command: "https://example.com",
				summary: "가져오기",
			}),
		});
		expect(res.status).toBe(200);
		const data = (await res.json()) as { denied?: boolean; reason?: string };
		expect(data.denied).toBe(true);
		expect(data.reason ?? "").toContain("--allow-browser");
	});

	it("denies writes outside the bridge workspace even when exec is on (다)", async () => {
		const turn = await openClaudeTurn({ allowExec: true, allowBrowser: true });
		const res = await fetch(`${turn.baseUrl}/v1/internal/claude-permission/request`, {
			method: "POST",
			headers: {
				"Content-Type": "application/json",
				"X-Naia-Permission-Token": turn.permToken,
			},
			body: JSON.stringify({
				toolName: "Write",
				filePath: "/etc/passwd",
				summary: "밖 쓰기",
			}),
		});
		expect(res.status).toBe(200);
		const data = (await res.json()) as { denied?: boolean; reason?: string };
		expect(data.denied).toBe(true);
		expect(data.reason ?? "").toContain("작업 폴더 밖");
	});

	it("denies unknown tools and rejects invalid permission tokens", async () => {
		const turn = await openClaudeTurn({ allowExec: true, allowBrowser: true });
		const unknownRes = await fetch(`${turn.baseUrl}/v1/internal/claude-permission/request`, {
			method: "POST",
			headers: {
				"Content-Type": "application/json",
				"X-Naia-Permission-Token": turn.permToken,
			},
			body: JSON.stringify({ toolName: "Read", summary: "읽기" }),
		});
		expect(unknownRes.status).toBe(200);
		const unknownData = (await unknownRes.json()) as { denied?: boolean };
		expect(unknownData.denied).toBe(true);

		const badTokenRes = await fetch(`${turn.baseUrl}/v1/internal/claude-permission/request`, {
			method: "POST",
			headers: {
				"Content-Type": "application/json",
				"X-Naia-Permission-Token": "no-such-token",
			},
			body: JSON.stringify({ toolName: "Write", summary: "쓰기" }),
		});
		expect(badTokenRes.status).toBe(401);
	});
});

describe("turn end cancels pending approvals fail-closed (finding #2)", () => {
	it("marks a pending permission approval canceled after /v1/chat/abort", async () => {
		const turn = await openClaudeTurn({ allowExec: true, allowBrowser: true });
		const reqRes = await fetch(`${turn.baseUrl}/v1/internal/claude-permission/request`, {
			method: "POST",
			headers: {
				"Content-Type": "application/json",
				"X-Naia-Permission-Token": turn.permToken,
			},
			body: JSON.stringify({
				toolName: "Write",
				filePath: `${turn.workspaceDir}/pending.md`,
				summary: "대기 쓰기",
			}),
		});
		expect(reqRes.status).toBe(200);
		const reqData = (await reqRes.json()) as { approvalId?: string; denied?: boolean };
		expect(reqData.denied).not.toBe(true);
		expect(typeof reqData.approvalId).toBe("string");
		const approvalId = String(reqData.approvalId);

		const abortRes = await fetch(`${turn.baseUrl}/v1/chat/abort`, {
			method: "POST",
			headers: {
				Authorization: `Bearer ${turn.token}`,
				"Content-Type": "application/json",
			},
			body: JSON.stringify({ requestId: turn.requestId }),
		});
		expect(abortRes.status).toBe(200);

		let status = "";
		for (let i = 0; i < 50 && status !== "canceled"; i++) {
			await new Promise((r) => setTimeout(r, 100));
			const g = await fetch(`${turn.baseUrl}/v1/approvals/${encodeURIComponent(approvalId)}`, {
				headers: { Authorization: `Bearer ${turn.token}` },
			});
			expect(g.status).toBe(200);
			status = ((await g.json()) as { status: string }).status;
		}
		expect(status).toBe("canceled");
	}, 30_000);
});
