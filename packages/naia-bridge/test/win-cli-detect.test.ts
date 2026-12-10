import { type ChildProcess, spawn } from "node:child_process";
import { EventEmitter } from "node:events";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
	buildSpawnInvocation,
	detectAdapters,
	ExecutionManager,
	findExecutableInPath,
} from "../src/index.js";
import { TEXT_RUNNER_ADAPTER_ID, createRegistryWithTextRunner } from "./text-runner-adapter.js";

describe("findExecutableInPath & detectAdapters Windows PATHEXT / fallback detection", () => {
	let tmpRoot: string;

	beforeEach(async () => {
		tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), "naia-bridge-win-cli-"));
	});

	afterEach(async () => {
		await fs.rm(tmpRoot, { recursive: true, force: true });
	});

	it("detects claude.exe, agy.cmd, and codex.cmd in PATH on win32 using default PATHEXT", async () => {
		const binDir = path.join(tmpRoot, "bin");
		await fs.mkdir(binDir, { recursive: true });
		const claudeExe = path.join(binDir, "claude.exe");
		const agyCmd = path.join(binDir, "agy.cmd");
		const codexCmd = path.join(binDir, "codex.cmd");
		await fs.writeFile(claudeExe, "binary", { mode: 0o644 });
		await fs.writeFile(agyCmd, "@echo off\r\n", { mode: 0o644 });
		await fs.writeFile(codexCmd, "@echo off\r\n", { mode: 0o644 });

		const env: NodeJS.ProcessEnv = { PATH: binDir };

		expect(await findExecutableInPath("claude", { platform: "win32", env })).toBe(claudeExe);
		expect(await findExecutableInPath("agy", { platform: "win32", env })).toBe(agyCmd);
		expect(await findExecutableInPath("codex", { platform: "win32", env })).toBe(codexCmd);
	});

	it("respects custom PATHEXT order and also matches extensionless files on win32", async () => {
		const binDir = path.join(tmpRoot, "custom-bin");
		await fs.mkdir(binDir, { recursive: true });
		const toolBat = path.join(binDir, "tool.bat");
		const toolCmd = path.join(binDir, "tool.cmd");
		const bareTool = path.join(binDir, "baretool");
		await fs.writeFile(toolBat, "@echo off\r\n", { mode: 0o644 });
		await fs.writeFile(toolCmd, "@echo off\r\n", { mode: 0o644 });
		await fs.writeFile(bareTool, "stub", { mode: 0o644 });

		const env: NodeJS.ProcessEnv = {
			PATH: binDir,
			PATHEXT: ".BAT;.CMD",
		};

		expect(await findExecutableInPath("tool", { platform: "win32", env })).toBe(toolBat);
		expect(await findExecutableInPath("baretool", { platform: "win32", env })).toBe(bareTool);
	});

	it("falls back to %USERPROFILE%\\.local\\bin and %APPDATA%\\npm when absent from PATH on win32", async () => {
		const userProfile = path.join(tmpRoot, "user-home");
		const appData = path.join(tmpRoot, "app-data");
		const localBin = path.join(userProfile, ".local", "bin");
		const npmBin = path.join(appData, "npm");
		await fs.mkdir(localBin, { recursive: true });
		await fs.mkdir(npmBin, { recursive: true });

		const claudeExe = path.join(localBin, "claude.exe");
		const codexCmd = path.join(npmBin, "codex.cmd");
		await fs.writeFile(claudeExe, "binary", { mode: 0o644 });
		await fs.writeFile(codexCmd, "@echo off\r\n", { mode: 0o644 });

		const env: NodeJS.ProcessEnv = {
			PATH: path.join(tmpRoot, "empty-dir"),
			USERPROFILE: userProfile,
			APPDATA: appData,
		};

		expect(await findExecutableInPath("claude", { platform: "win32", env })).toBe(claudeExe);
		expect(await findExecutableInPath("codex", { platform: "win32", env })).toBe(codexCmd);
	});

	it("ignores directories with matching names or extensions on win32 (no false positives)", async () => {
		const dir1 = path.join(tmpRoot, "dir1");
		const dir2 = path.join(tmpRoot, "dir2");
		await fs.mkdir(path.join(dir1, "claude"), { recursive: true });
		await fs.mkdir(path.join(dir1, "claude.exe"), { recursive: true });
		await fs.mkdir(path.join(dir1, "ghost"), { recursive: true });
		await fs.mkdir(dir2, { recursive: true });

		const realClaude = path.join(dir2, "claude.exe");
		await fs.writeFile(realClaude, "binary", { mode: 0o644 });

		const env: NodeJS.ProcessEnv = {
			PATH: `${dir1};${dir2}`,
		};

		expect(await findExecutableInPath("claude", { platform: "win32", env })).toBe(realClaude);
		expect(await findExecutableInPath("ghost", { platform: "win32", env })).toBeNull();
	});

	it("handles case-insensitive env keys and quoted PATH segments on win32", async () => {
		const binDir = path.join(tmpRoot, "quoted dir");
		const userProfile = path.join(tmpRoot, "home");
		const localBin = path.join(userProfile, ".local", "bin");
		await fs.mkdir(binDir, { recursive: true });
		await fs.mkdir(localBin, { recursive: true });

		const agyCmd = path.join(binDir, "agy.cmd");
		const claudeExe = path.join(localBin, "claude.exe");
		await fs.writeFile(agyCmd, "@echo off\r\n", { mode: 0o644 });
		await fs.writeFile(claudeExe, "binary", { mode: 0o644 });

		const env: NodeJS.ProcessEnv = {
			Path: `"${binDir}"`,
			PathExt: ".CMD;.EXE",
			UserProfile: userProfile,
		};

		expect(await findExecutableInPath("agy", { platform: "win32", env })).toBe(agyCmd);
		expect(await findExecutableInPath("claude", { platform: "win32", env })).toBe(claudeExe);
	});

	it("reports claude, agy, and codex available in detectAdapters on win32", async () => {
		const pathBin = path.join(tmpRoot, "path-bin");
		const userProfile = path.join(tmpRoot, "win-user");
		const appData = path.join(tmpRoot, "win-appdata");
		const localBin = path.join(userProfile, ".local", "bin");
		const npmBin = path.join(appData, "npm");
		await fs.mkdir(pathBin, { recursive: true });
		await fs.mkdir(localBin, { recursive: true });
		await fs.mkdir(npmBin, { recursive: true });

		await fs.writeFile(path.join(localBin, "claude.exe"), "bin", { mode: 0o644 });
		await fs.writeFile(path.join(pathBin, "agy.cmd"), "@echo off\r\n", { mode: 0o644 });
		await fs.writeFile(path.join(npmBin, "codex.cmd"), "@echo off\r\n", { mode: 0o644 });

		const adapters = await detectAdapters({
			platform: "win32",
			env: {
				PATH: pathBin,
				USERPROFILE: userProfile,
				APPDATA: appData,
			},
		});

		const byId = Object.fromEntries(adapters.map((a) => [a.id, a.available]));
		expect(byId.claude).toBe(true);
		expect(byId.agy).toBe(true);
		expect(byId.codex).toBe(true);
	});

	it("preserves X_OK executable check and rejects directories on non-Windows platforms", async () => {
		const binDir = path.join(tmpRoot, "posix-bin");
		await fs.mkdir(binDir, { recursive: true });
		await fs.mkdir(path.join(binDir, "adir"), { mode: 0o755 });

		const execBin = path.join(binDir, "claude");
		const nonExecBin = path.join(binDir, "codex");
		const winOnlyBin = path.join(binDir, "agy.exe");
		await fs.writeFile(execBin, "#!/bin/sh\n", { mode: 0o755 });
		await fs.writeFile(nonExecBin, "#!/bin/sh\n", { mode: 0o644 });
		await fs.writeFile(winOnlyBin, "binary", { mode: 0o755 });

		const env: NodeJS.ProcessEnv = { PATH: binDir };

		expect(await findExecutableInPath("claude", { platform: "linux", env })).toBe(execBin);
		expect(await findExecutableInPath("codex", { platform: "linux", env })).toBeNull();
		expect(await findExecutableInPath("agy", { platform: "linux", env })).toBeNull();
		expect(await findExecutableInPath("adir", { platform: "linux", env })).toBeNull();
	});

	it("resolves default CLI binary via win32 fallback path inside ExecutionManager.runChatTurn", async () => {
		const userProfile = path.join(tmpRoot, "exec-user");
		const localBin = path.join(userProfile, ".local", "bin");
		await fs.mkdir(localBin, { recursive: true });
		const claudeExe = path.join(localBin, "claude.exe");
		await fs.writeFile(
			claudeExe,
			`#!/bin/sh
cat
`,
			{ mode: 0o755 },
		);

		const mgr = new ExecutionManager({
			workspaceAllow: [tmpRoot],
			platform: "win32",
			adapterRegistry: createRegistryWithTextRunner(),
			env: {
				PATH: path.join(tmpRoot, "empty"),
				USERPROFILE: userProfile,
			},
		});

		let output = "";
		let done = false;
		let errCode: string | null = null;
		await mgr.runChatTurn(
			{
				requestId: "req-win-fallback-1",
				adapter: TEXT_RUNNER_ADAPTER_ID,
				prompt: "hello-win",
			},
			{
				onDelta: (text) => {
					output += text;
				},
				onDone: () => {
					done = true;
				},
				onError: (code) => {
					errCode = code;
				},
			},
		);

		expect(errCode).toBeNull();
		expect(done).toBe(true);
		expect(output.trim()).toBe("hello-win");
	});

	it("wraps .cmd and .bat shims with ComSpec /d /s /c and windowsVerbatimArguments on win32", () => {
		const cmdInv = buildSpawnInvocation(
			"C:\\Program Files\\nodejs\\agy.cmd",
			["--model", "gemini-2.5-pro"],
			{
				platform: "win32",
				env: { ComSpec: "C:\\Windows\\System32\\cmd.exe" },
			},
		);
		expect(cmdInv).toEqual({
			command: "C:\\Windows\\System32\\cmd.exe",
			args: [
				"/d",
				"/s",
				"/c",
				'""C:\\Program Files\\nodejs\\agy.cmd" "--model" "gemini-2.5-pro""',
			],
			windowsVerbatimArguments: true,
		});

		const batInv = buildSpawnInvocation("C:\\tools\\codex.BAT", [], {
			platform: "win32",
			env: {},
		});
		expect(batInv).toEqual({
			command: "cmd.exe",
			args: ["/d", "/s", "/c", '""C:\\tools\\codex.BAT""'],
			windowsVerbatimArguments: true,
		});
	});

	it("does not wrap .exe on win32 or .cmd on non-Windows platforms", () => {
		const winExe = buildSpawnInvocation("C:\\Users\\dev\\.local\\bin\\claude.exe", ["--model", "sonnet"], {
			platform: "win32",
			env: { ComSpec: "C:\\Windows\\System32\\cmd.exe" },
		});
		expect(winExe).toEqual({
			command: "C:\\Users\\dev\\.local\\bin\\claude.exe",
			args: ["--model", "sonnet"],
		});

		const linuxCmd = buildSpawnInvocation("/usr/local/bin/agy.cmd", ["--model", "pro"], {
			platform: "linux",
			env: {},
		});
		expect(linuxCmd).toEqual({
			command: "/usr/local/bin/agy.cmd",
			args: ["--model", "pro"],
		});
	});

	it("spawns agy.cmd via cmd.exe /d /s /c in ExecutionManager.runChatTurn on win32 (avoids CVE-2024-27980 EINVAL)", async () => {
		const binDir = path.join(tmpRoot, "win bin");
		await fs.mkdir(binDir, { recursive: true });
		const agyCmd = path.join(binDir, "agy.cmd");
		await fs.writeFile(agyCmd, "@echo off\r\n", { mode: 0o644 });

		const spawnCalls: Array<{
			command: string;
			args: readonly string[];
			shell: boolean | string | undefined;
			windowsVerbatimArguments: boolean | undefined;
		}> = [];

		// Simulate Windows Node >=20.12.2 / v22 CVE-2024-27980 behavior:
		// spawning .cmd/.bat directly with shell:false fails with EINVAL.
		const winSimSpawn = ((
			command: string,
			args: readonly string[] = [],
			options: Record<string, unknown> = {},
		) => {
			spawnCalls.push({
				command,
				args,
				shell: options.shell as boolean | string | undefined,
				windowsVerbatimArguments: options.windowsVerbatimArguments as boolean | undefined,
			});

			if (/\.(cmd|bat)$/i.test(command) && !options.shell) {
				const fakeChild = new EventEmitter() as ChildProcess;
				queueMicrotask(() => {
					fakeChild.emit("error", new Error("spawn EINVAL"));
				});
				return fakeChild;
			}

			// When properly wrapped with cmd.exe /d /s /c, delegate to /bin/cat to verify stdin->stdout streaming.
			return spawn("/bin/cat", [], {
				shell: false,
				stdio: ["pipe", "pipe", "pipe"],
			});
		}) as unknown as typeof spawn;

		const mgr = new ExecutionManager({
			workspaceAllow: [tmpRoot],
			platform: "win32",
			env: {
				PATH: binDir,
				ComSpec: "C:\\Windows\\System32\\cmd.exe",
			},
			mcpEntrypoint: null,
			spawnImpl: winSimSpawn,
		});

		let output = "";
		let done = false;
		let errCode: string | null = null;
		let errMsg: string | null = null;

		await mgr.runChatTurn(
			{
				requestId: "req-win-cmd-1",
				adapter: "agy",
				model: "gemini-2.5-pro",
				prompt: "hello-agy-cmd",
			},
			{
				onDelta: (text) => {
					output += text;
				},
				onDone: () => {
					done = true;
				},
				onError: (code, message) => {
					errCode = code;
					errMsg = message;
				},
			},
		);

		expect(errCode, `unexpected error: ${errCode}: ${errMsg}`).toBeNull();
		expect(done).toBe(true);
		expect(JSON.parse(output.trim())).toEqual({
			event: "user",
			message: { content: "hello-agy-cmd" },
		});
		expect(spawnCalls).toHaveLength(1);
		expect(spawnCalls[0]).toEqual({
			command: "C:\\Windows\\System32\\cmd.exe",
			args: [
				"/d",
				"/s",
				"/c",
				`""${agyCmd}" "--input-format" "stream-json" "--output-format" "stream-json" "--model" "gemini-2.5-pro""`,
			],
			shell: false,
			windowsVerbatimArguments: true,
		});
	});

	it("handles case-insensitive ComSpec, blank ComSpec fallback, and embedded double-quote escaping on win32", () => {
		const lowerComspec = buildSpawnInvocation("C:\\tools\\agy.cmd", ["--tag", 'a"b'], {
			platform: "win32",
			env: { comspec: "  D:\\Custom\\cmd.exe  " },
		});
		expect(lowerComspec).toEqual({
			command: "D:\\Custom\\cmd.exe",
			args: ["/d", "/s", "/c", '""C:\\tools\\agy.cmd" "--tag" "a""b""'],
			windowsVerbatimArguments: true,
		});

		const blankComspec = buildSpawnInvocation("C:\\tools\\codex.bat", [], {
			platform: "win32",
			env: { ComSpec: "   " },
		});
		expect(blankComspec).toEqual({
			command: "cmd.exe",
			args: ["/d", "/s", "/c", '""C:\\tools\\codex.bat""'],
			windowsVerbatimArguments: true,
		});
	});

	it("passes detached:false on win32 and detached:true on linux via index.ts exports", async () => {
		const binDir = path.join(tmpRoot, "detached-bin");
		await fs.mkdir(binDir, { recursive: true });
		await fs.writeFile(path.join(binDir, "agy.cmd"), "@echo off\r\n", { mode: 0o644 });
		await fs.writeFile(path.join(binDir, "agy"), "#!/bin/sh\n", { mode: 0o755 });

		const captured: Array<{
			platform: NodeJS.Platform;
			detached: boolean | undefined;
			windowsVerbatimArguments: boolean | undefined;
		}> = [];

		const runForPlatform = async (platform: NodeJS.Platform) => {
			const mgr = new ExecutionManager({
				workspaceAllow: [tmpRoot],
				platform,
				env: { PATH: binDir },
				spawnImpl: ((
					_command: string,
					_args: readonly string[] = [],
					options: Record<string, unknown> = {},
				) => {
					captured.push({
						platform,
						detached: options.detached as boolean | undefined,
						windowsVerbatimArguments: options.windowsVerbatimArguments as boolean | undefined,
					});
					return spawn("/bin/cat", [], {
						shell: false,
						stdio: ["pipe", "pipe", "pipe"],
					});
				}) as unknown as typeof spawn,
			});

			let done = false;
			let errCode: string | null = null;
			await mgr.runChatTurn(
				{ requestId: `req-detached-${platform}`, adapter: "agy", prompt: "ping" },
				{
					onDelta: () => {},
					onDone: () => {
						done = true;
					},
					onError: (code) => {
						errCode = code;
					},
				},
			);
			expect(errCode).toBeNull();
			expect(done).toBe(true);
		};

		await runForPlatform("win32");
		await runForPlatform("linux");

		expect(captured).toEqual([
			{ platform: "win32", detached: false, windowsVerbatimArguments: true },
			{ platform: "linux", detached: true, windowsVerbatimArguments: undefined },
		]);
	});
});
