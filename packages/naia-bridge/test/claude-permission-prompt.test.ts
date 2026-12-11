/**
 * alpha-bridge-cli-approval-1211 RED (2): claude CLI permission prompt bridge.
 *
 * Background (dev web e2e run, cases 3-3/3-4): `claude -p` runs with no permission
 * delegation, so Write/WebFetch die silently inside the CLI and the shell
 * never sees an approval request. Installed CLI is Claude Code 2.1.310, whose
 * `claude --help` (313 lines) has NO `--permission-prompt-tool` flag
 * (only `--permission-prompts host|none` + a mention of the tool in its help
 * text), so argv delegation must use the documented PreToolUse hook channel:
 * `--settings <tmpfile>` with `hooks.PreToolUse` matchers invoking a bridge
 * helper that creates an approval, emits an SSE `approval_request` chunk the
 * shell already renders as a card, waits for the decision, and prints
 * allow/deny JSON back to claude. Fail-closed on timeout/disconnect/cancel.
 * codex argv must stay untouched.
 */
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createBuiltinCliPresets } from "../src/adapter-registry.js";
import {
	buildClaudePermissionHelperCommand,
	buildClaudePermissionSettings,
	classifyClaudeHookTool,
	decideClaudeHookAction,
} from "../src/claude-permission.js";
import { createBridgeServer } from "../src/server.js";

const presets = new Map(createBuiltinCliPresets().map((p) => [p.id, p]));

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

describe("claude argv carries the permission-prompt hook settings (라)", () => {
	it("appends --settings <path> and never bypasses permissions", () => {
		const claude = presets.get("claude");
		if (!claude) throw new Error("claude preset missing");
		const argv = claude.buildInvocation(
			{ requestId: "r1", adapter: "claude", prompt: "hi" },
			{ permissionSettingsPath: "/tmp/naia-perm-1.json" },
		);
		expect(argv).toContain("--settings");
		expect(argv[argv.indexOf("--settings") + 1]).toBe("/tmp/naia-perm-1.json");
		expect(argv).not.toContain("--dangerously-skip-permissions");
		expect(argv.join(" ")).not.toContain("bypassPermissions");
		// Fail-closed pin (finding #4): never loosen the default -p permission
		// mode, so a silent/missing hook can only fall back to deny, not allow.
		expect(argv.join(" ")).not.toContain("--permission-mode");
		expect(argv.join(" ")).not.toContain("acceptEdits");
	});

	it("leaves codex argv untouched (no --settings)", () => {
		const codex = presets.get("codex");
		if (!codex) throw new Error("codex preset missing");
		const argv = codex.buildInvocation({ requestId: "r1", adapter: "codex", prompt: "hi" });
		expect(argv).not.toContain("--settings");
		expect(argv).toContain("exec");
		// Default deny posture for codex without auto-approve stays as-is.
		expect(argv).toContain("-s");
	});
});

describe("hook settings + gating decide without asking when disabled (나·다)", () => {
	it("builds a PreToolUse hook config routing exec/browser tools to the helper", () => {
		const settings = buildClaudePermissionSettings({
			helperCommand: buildClaudePermissionHelperCommand({
				nodePath: "node",
				helperPath: "/opt/naia/dist/claude-permission-helper.js",
				permissionToken: "perm-tok-1",
			}),
			hookTimeoutSec: 180,
		});
		const preToolUse = (
			settings as {
				hooks: { PreToolUse: Array<{ matcher: string; hooks: unknown[] }> };
			}
		).hooks.PreToolUse;
		expect(Array.isArray(preToolUse)).toBe(true);
		const matchers = preToolUse.map((e) => e.matcher).join("|");
		for (const tool of ["Write", "Edit", "Bash", "WebFetch", "WebSearch"]) {
			expect(matchers).toContain(tool);
		}
		expect(JSON.stringify(settings)).toContain("perm-tok-1");
		// Explicit decisions only; claude must not silently allow gated tools.
		expect(JSON.stringify(settings)).not.toContain("--dangerously-skip-permissions");
		expect(JSON.stringify(settings)).not.toContain("--permission-mode");
	});

	it("classifies hook tool names into exec/browser/other", () => {
		expect(classifyClaudeHookTool("Write")).toBe("exec");
		expect(classifyClaudeHookTool("Edit")).toBe("exec");
		expect(classifyClaudeHookTool("Bash")).toBe("exec");
		expect(classifyClaudeHookTool("WebFetch")).toBe("browser");
		expect(classifyClaudeHookTool("WebSearch")).toBe("browser");
		expect(classifyClaudeHookTool("Read")).toBe("other");
	});

	it("denies exec tools immediately with Korean guidance when --allow-exec is off", () => {
		const action = decideClaudeHookAction(
			{ toolName: "Bash", toolInput: { command: "ls" } },
			{ allowExec: false, allowBrowser: false, workspaceAllow: ["/w"] },
		);
		expect(action.verdict).toBe("deny");
		expect(action.reason ?? "").toContain("--allow-exec");
	});

	it("denies browser tools immediately with Korean guidance when --allow-browser is off", () => {
		const action = decideClaudeHookAction(
			{ toolName: "WebFetch", toolInput: { url: "https://example.com" } },
			{ allowExec: true, allowBrowser: false, workspaceAllow: ["/w"] },
		);
		expect(action.verdict).toBe("deny");
		expect(action.reason ?? "").toContain("--allow-browser");
	});

	it("denies writes outside the bridge workspace without asking", () => {
		const action = decideClaudeHookAction(
			{ toolName: "Write", toolInput: { file_path: "/etc/passwd" } },
			{ allowExec: true, allowBrowser: true, workspaceAllow: ["/w"] },
		);
		expect(action.verdict).toBe("deny");
	});

	it("asks the shell (via SSE approval) for in-workspace writes when exec is on", () => {
		const action = decideClaudeHookAction(
			{
				toolName: "Write",
				toolInput: { file_path: "/w/my-ai-lab/self-intro.md" },
			},
			{ allowExec: true, allowBrowser: true, workspaceAllow: ["/w"] },
		);
		expect(action.verdict).toBe("ask");
	});

	it("leaves non-gated tools to the normal permission flow", () => {
		const action = decideClaudeHookAction(
			{ toolName: "Read", toolInput: { file_path: "/w/a.md" } },
			{ allowExec: true, allowBrowser: true, workspaceAllow: ["/w"] },
		);
		expect(action.verdict).toBe("ignore");
	});
});

describe("bridge permission round-trip: hook call -> SSE approval_request -> decision (가)", () => {
	let stateDir = "";
	let handle: Awaited<ReturnType<typeof createBridgeServer>> | null = null;

	afterEach(async () => {
		if (handle) {
			await handle.close();
			handle = null;
		}
		if (stateDir) {
			// Retry: under suite load the fake-claude child may still hold
			// the directory briefly after handle.close() (finding #3).
			await fs.rm(stateDir, {
				recursive: true,
				force: true,
				maxRetries: 5,
				retryDelay: 100,
			});
			stateDir = "";
		}
	});

	it("emits approval_request on the open chat SSE and resolves approve", async () => {
		stateDir = await fs.mkdtemp(path.join(os.tmpdir(), "naia-bridge-claudeperm-"));
		const workspaceDir = path.join(stateDir, "workspace");
		await fs.mkdir(workspaceDir, { recursive: true, mode: 0o700 });

		// Fake claude: records argv, leaks its per-turn permission token for the
		// test, then sleeps so the chat SSE stream stays open.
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
			allowExec: true,
			allowBrowser: true,
			resolveCliBin: (id) => (id === "claude" ? fakeClaude : null),
		});
		const baseUrl = `http://127.0.0.1:${handle.port}`;
		const token = await pairAndGetToken(handle.port, handle.pairingCode);

		// Open a chat turn (fake claude sleeps; stream stays open).
		const streamRes = await fetch(`${baseUrl}/v1/chat/stream`, {
			method: "POST",
			headers: {
				Authorization: `Bearer ${token}`,
				"Content-Type": "application/json",
			},
			body: JSON.stringify({
				requestId: "req-perm-1",
				adapter: "claude",
				prompt: "my-ai-lab에 파일 만들어 줘",
			}),
		});
		expect(streamRes.status).toBe(200);
		const events: Array<{ event: string; data: Record<string, unknown> }> = [];
		const reader = streamRes.body!.getReader();
		const decoder = new TextDecoder();
		let buf = "";
		let streamDone = false;
		const pump = (async () => {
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
						streamDone = true;
						try {
							await reader.cancel();
						} catch {
							// ignore
						}
						return;
					}
				}
			}
		})();
		const pumpGuard = pump.catch(() => {});

		// Fake claude must have received the hook settings flag (라, live).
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

		// Read the per-turn permission token the bridge gave its CLI child.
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

		// (가) permission prompt tool call -> SSE approval_request.
		const reqRes = await fetch(`${baseUrl}/v1/internal/claude-permission/request`, {
			method: "POST",
			headers: {
				"Content-Type": "application/json",
				"X-Naia-Permission-Token": permToken,
			},
			body: JSON.stringify({
				toolName: "Write",
				filePath: `${workspaceDir}/my-ai-lab/self-intro.md`,
				summary: "my-ai-lab/self-intro.md 쓰기",
			}),
		});
		expect(reqRes.status).toBe(200);
		const reqData = (await reqRes.json()) as {
			approvalId: string;
			approvalCode: string;
		};
		expect(typeof reqData.approvalId).toBe("string");

		let approvalEvent: Record<string, unknown> | null = null;
		for (let i = 0; i < 50 && !approvalEvent; i++) {
			await new Promise((r) => setTimeout(r, 100));
			approvalEvent =
				events.find((e) => e.event === "approval_request")?.data ?? null;
		}
		expect(approvalEvent).not.toBeNull();
		expect(approvalEvent?.["approvalId"]).toBe(reqData.approvalId);

		// Shell approves on the card -> bridge decision -> helper would see approved.
		const decRes = await fetch(
			`${baseUrl}/v1/approvals/${encodeURIComponent(reqData.approvalId)}/decision`,
			{
				method: "POST",
				headers: {
					Authorization: `Bearer ${token}`,
					"Content-Type": "application/json",
				},
				body: JSON.stringify({
					decision: "approve",
					approvalCode: reqData.approvalCode,
					scope: "once",
				}),
			},
		);
		expect(decRes.status).toBe(200);

		let status = "";
		for (let i = 0; i < 50 && status !== "approved"; i++) {
			await new Promise((r) => setTimeout(r, 100));
			const g = await fetch(`${baseUrl}/v1/approvals/${encodeURIComponent(reqData.approvalId)}`, {
				headers: { Authorization: `Bearer ${token}` },
			});
			status = ((await g.json()) as { status: string }).status;
		}
		expect(status).toBe("approved");
		expect(streamDone).toBe(false);

		try {
			await reader.cancel();
		} catch {
			// ignore
		}
		await pumpGuard;
	}, 30_000);
});
