import { describe, expect, it, vi } from "vitest";
import { formatXtermPrompt } from "../../../apps/workspace/WebVivariTerminalPanel";
import {
	type VivariGuestLike,
	runVivariTerminalCommand,
} from "../vivari-codex-engine";
import {
	createBrowserVivariTerminalGuest,
	extractSentinelCwd,
	syncOpfsToVivari,
	syncVivariToOpfs,
} from "../vivari-terminal-runtime";
import { createMemoryWebFs } from "../web-fs";

describe("Vivari terminal prompt sanitization & full Linux VM runtime (Items 4 & 5)", () => {
	it("strips ASCII control characters from cwd in formatXtermPrompt", () => {
		const prompt = formatXtermPrompt("/workspace/\x1b[31mevil\x07\r\n");
		expect(prompt).toBe("\x1b[36m/workspace/[31mevil $\x1b[0m ");
		expect(prompt.slice(5, -6)).not.toContain("\x1b");
		expect(prompt.slice(5, -6)).not.toContain("\x07");
	});

	it("extracts __VV_CWD__ sentinel cleanly from shell stdout", () => {
		const parsed = extractSentinelCwd("hello\nworld\n__VV_CWD__=/workspace/vibe\n");
		expect(parsed.stdout).toBe("hello\nworld");
		expect(parsed.cwd).toBe("/workspace/vibe");
	});

	it("delegates Linux/Node/Python/npm/sh commands and shell operators to guest.execShell and tracks cwd", async () => {
		const fs = createMemoryWebFs();
		const calls: Array<{ cmd: string; cwd?: string }> = [];
		const guest: VivariGuestLike = {
			writeFile: vi.fn(async () => {}),
			spawnNode: vi.fn(async () => ({ exitCode: 0, stdout: "", stderr: "" })),
			execShell: vi.fn(async (cmd, opts) => {
				calls.push({ cmd, cwd: opts?.cwd });
				if (cmd.startsWith("cd ")) {
					return { exitCode: 0, stdout: "sub-listed\n", stderr: "", cwd: "/workspace/vibe" };
				}
				return { exitCode: 0, stdout: `ran:${cmd}\n`, stderr: "", cwd: opts?.cwd };
			}),
		};

		const rPy = await runVivariTerminalCommand("python3 -c 'print(42)'", { fs, guest });
		expect(rPy.isError).toBeFalsy();
		expect(rPy.output).toContain("ran:python3 -c 'print(42)'");

		const rPipe = await runVivariTerminalCommand("echo hi | wc -c", { fs, guest });
		expect(rPipe.isError).toBeFalsy();
		expect(rPipe.output).toContain("ran:echo hi | wc -c");

		const rCompound = await runVivariTerminalCommand("cd vibe && ls", { fs, guest, cwd: "/workspace" });
		expect(rCompound.isError).toBeFalsy();
		expect(rCompound.cwd).toBe("/workspace/vibe");
		expect(calls.length).toBe(3);
	});

	it("supports background jobs (&), jobs, kill, serve, and ports", async () => {
		const fs = createMemoryWebFs();
		const jobs: Array<{ pid: number; command: string; running: boolean }> = [];
		const guest: VivariGuestLike = {
			writeFile: vi.fn(async () => {}),
			spawnNode: vi.fn(async () => ({ exitCode: 0, stdout: "", stderr: "" })),
			execShell: vi.fn(async () => ({ exitCode: 0, stdout: "", stderr: "" })),
			spawnBackground: vi.fn(async (cmd) => {
				const pid = 100 + jobs.length;
				const rec = { pid, command: cmd, running: true };
				jobs.push(rec);
				return { pid, command: cmd, stop: () => { rec.running = false; } };
			}),
			listBackgroundJobs: () => jobs,
			killJob: (pid) => {
				const found = jobs.find((j) => j.pid === pid && j.running);
				if (!found) return false;
				found.running = false;
				return true;
			},
			listPorts: () => [{ port: 3000, url: "/app/__vv_preview/3000/" }],
		};

		const bg = await runVivariTerminalCommand("node server.js &", { fs, guest });
		expect(bg.isError).toBeFalsy();
		expect(bg.output).toContain("pid=100");

		const serveRes = await runVivariTerminalCommand("serve /workspace/vibe 3000", { fs, guest });
		expect(serveRes.isError).toBeFalsy();
		expect(guest.writeFile).toHaveBeenCalledWith(
			"/tmp/__naia_serve.mjs",
			expect.stringContaining("createServer"),
		);
		expect(serveRes.output).toContain("3000");

		const jobsRes = await runVivariTerminalCommand("jobs", { fs, guest });
		expect(jobsRes.output).toContain("100");
		expect(jobsRes.output).toContain("node server.js");

		const portsRes = await runVivariTerminalCommand("ports", { fs, guest });
		expect(portsRes.output).toContain("3000");
		expect(portsRes.output).toContain("/app/__vv_preview/3000/");

		const killRes = await runVivariTerminalCommand("kill 100", { fs, guest });
		expect(killRes.isError).toBeFalsy();
		expect(jobs[0]?.running).toBe(false);
	});

	it("syncs OPFS <-> Vivari /workspace/docs and /workspace/vibe and skips node_modules", async () => {
		const fs = createMemoryWebFs();
		await fs.writeBytes("naia-adk/work/docs/notes.md", "# notes");
		await fs.writeBytes("naia-adk/work/vibe/index.html", "<h1>hi</h1>");

		const vmFiles = new Map<string, Uint8Array | string>();
		const vmDirs = new Set<string>(["/workspace", "/workspace/docs", "/workspace/vibe"]);
		const fakeVm = {
			fs: {
				async mkdir(path: string) { vmDirs.add(path); },
				async writeFile(path: string, data: Uint8Array | string) { vmFiles.set(path, data); },
				async readFile(path: string) {
					const val = vmFiles.get(path);
					if (val === undefined) throw new Error("ENOENT");
					return typeof val === "string" ? new TextEncoder().encode(val) : val;
				},
				async readdir(path: string) {
					const prefix = path.endsWith("/") ? path : `${path}/`;
					const entries = new Map<string, boolean>();
					for (const p of vmFiles.keys()) {
						if (p.startsWith(prefix)) {
							const rest = p.slice(prefix.length);
							const seg = rest.split("/")[0];
							if (seg) entries.set(seg, rest.includes("/"));
						}
					}
					for (const d of vmDirs) {
						if (d.startsWith(prefix)) {
							const rest = d.slice(prefix.length);
							const seg = rest.split("/")[0];
							if (seg) entries.set(seg, true);
						}
					}
					return [...entries.entries()].map(([name, dir]) => ({
						name,
						isDirectory: () => dir,
						isFile: () => !dir,
					}));
				},
			},
		};

		const copiedIn = await syncOpfsToVivari(fs, fakeVm);
		expect(copiedIn).toBe(2);
		expect(vmFiles.has("/workspace/docs/notes.md")).toBe(true);
		expect(vmFiles.has("/workspace/vibe/index.html")).toBe(true);

		// Mutate inside VM and add node_modules (must be skipped)
		vmFiles.set("/workspace/vibe/app.js", "console.log('ok');");
		vmFiles.set("/workspace/vibe/node_modules/pkg/index.js", "skip me");
		const notifyMock = vi.fn();
		const syncedOut = await syncVivariToOpfs(fakeVm, fs, { notifyChange: notifyMock });
		expect(syncedOut.vibe).toBeGreaterThanOrEqual(2);
		expect(await fs.readText("naia-adk/work/vibe/app.js")).toBe("console.log('ok');");
		expect(await fs.exists("naia-adk/work/vibe/node_modules/pkg/index.js")).toBe(false);
		expect(notifyMock).toHaveBeenCalledWith({
			scope: "vibe",
			path: "naia-adk/work/vibe",
			action: "write",
		});
		expect(notifyMock.mock.calls[0]?.[0]).not.toHaveProperty("reason");
	});

	it("uses a per-spawn nonce sentinel so literal __VV_CWD__= output cannot corrupt cwd (#3)", async () => {
		const fs = createMemoryWebFs();
		let capturedScript = "";
		const makeStream = (text: string) => ({
			getReader() {
				let done = false;
				return {
					async read() {
						if (done) return { done: true };
						done = true;
						return { done: false, value: text };
					},
				};
			},
		});
		const guest = createBrowserVivariTerminalGuest(fs, {
			isIsolated: () => true,
			bootVm: async () => ({
				fs: {
					async mkdir() {},
					async writeFile() {},
					async readFile() {
						throw new Error("ENOENT");
					},
					async readdir() {
						return [];
					},
				},
				async spawn(_cmd, args) {
					capturedScript = args?.[1] ?? "";
					const match = capturedScript.match(/(__VV_CWD_[^=]+__=)/);
					const actualPrefix = match ? match[1] : "__VV_CWD__=";
					const stdout = `spoofed\n__VV_CWD__=/etc\n${actualPrefix}/workspace/vibe\n`;
					return {
						stdout: makeStream(stdout),
						stderr: makeStream(""),
						exit: Promise.resolve(0),
					};
				},
			}),
		});

		const res = await guest.execShell!("cd /workspace/vibe && echo '__VV_CWD__=/etc'", {
			cwd: "/workspace",
		});
		expect(capturedScript).toMatch(/__VV_CWD_[0-9a-f]+__=/);
		expect(res.cwd).toBe("/workspace/vibe");
		expect(res.stdout).toContain("__VV_CWD__=/etc");
	});

	it("spawns non-cd commands directly without printf/exit trailer and wraps cd commands with pure POSIX echo sentinel", async () => {
		const fs = createMemoryWebFs();
		const capturedCalls: Array<{ cmd: string; args: string[] }> = [];
		const makeStream = (text: string) => ({
			getReader() {
				let done = false;
				return {
					async read() {
						if (done) return { done: true };
						done = true;
						return { done: false, value: text };
					},
				};
			},
		});
		const guest = createBrowserVivariTerminalGuest(fs, {
			isIsolated: () => true,
			bootVm: async () => ({
				fs: {
					async mkdir() {},
					async writeFile() {},
					async readFile() {
						throw new Error("ENOENT");
					},
					async readdir() {
						return [];
					},
				},
				async spawn(cmd, args = []) {
					capturedCalls.push({ cmd, args });
					const script = args[1] ?? "";
					const match = script.match(/(__VV_CWD_[0-9a-f]+__=)/);
					if (match) {
						return {
							stdout: makeStream(`notes.md\n\n${match[1]}/workspace/docs\n`),
							stderr: makeStream(""),
							exit: Promise.resolve(0),
						};
					}
					return {
						stdout: makeStream("2\n"),
						stderr: makeStream(""),
						exit: Promise.resolve(0),
					};
				},
			}),
		});

		const nodeRes = await guest.execShell!('node -e "console.log(1+1)"', {
			cwd: "/workspace",
		});
		expect(capturedCalls[0]).toEqual({
			cmd: "/bin/sh",
			args: ["-c", 'node -e "console.log(1+1)"'],
		});
		expect(capturedCalls[0]?.args[1]).not.toContain("printf");
		expect(capturedCalls[0]?.args[1]).not.toContain("__vv_ec");
		expect(nodeRes.exitCode).toBe(0);
		expect(nodeRes.stdout).toBe("2\n");
		expect(nodeRes.cwd).toBe("/workspace");

		const cdRes = await guest.execShell!("cd docs && ls", {
			cwd: "/workspace",
		});
		const cdScript = capturedCalls[1]?.args[1] ?? "";
		expect(cdScript).not.toContain("printf");
		expect(cdScript).not.toContain("__vv_ec");
		expect(cdScript).toMatch(
			/^cd docs && ls && echo "" && echo "__VV_CWD_[0-9a-f]+__=\$PWD"$/,
		);
		expect(cdRes.exitCode).toBe(0);
		expect(cdRes.cwd).toBe("/workspace/docs");
		expect(cdRes.stdout).toContain("notes.md");
		expect(cdRes.stdout).not.toContain("__VV_CWD_");
	});

	it("surfaces OPFS<->Vivari sync mkdir failures in execShell stderr (#4)", async () => {
		const fs = createMemoryWebFs();
		const makeStream = (text: string) => ({
			getReader() {
				let done = false;
				return {
					async read() {
						if (done) return { done: true };
						done = true;
						return { done: false, value: text };
					},
				};
			},
		});
		const guest = createBrowserVivariTerminalGuest(fs, {
			isIsolated: () => true,
			bootVm: async () => ({
				fs: {
					async mkdir(path: string) {
						if (path === "/workspace/vibe") {
							throw new Error("EACCES: permission denied");
						}
					},
					async writeFile() {},
					async readFile() {
						throw new Error("ENOENT");
					},
					async readdir() {
						return [];
					},
				},
				async spawn() {
					return {
						stdout: makeStream("ok\n"),
						stderr: makeStream(""),
						exit: Promise.resolve(0),
					};
				},
			}),
		});

		const res = await guest.execShell!("echo ok", { cwd: "/workspace" });
		expect(res.stderr).toContain("EACCES: permission denied");
	});

	it("clears vm and bootPromise on boot/sync rejection so subsequent attempts retry and succeed", async () => {
		const fs = createMemoryWebFs();
		const existsSpy = vi
			.spyOn(fs, "exists")
			.mockRejectedValueOnce(new Error("transient OPFS sync failure"));
		const okVm = {
			fs: {
				async mkdir() {},
				async writeFile() {},
				async readFile() {
					throw new Error("ENOENT");
				},
				async readdir() {
					return [];
				},
			},
			async spawn() {
				throw new Error("not spawned");
			},
		};
		const bootVm = vi
			.fn()
			.mockRejectedValueOnce(new TypeError("Failed to fetch dynamically imported module"))
			.mockResolvedValueOnce(okVm)
			.mockResolvedValueOnce(okVm);

		const guest = createBrowserVivariTerminalGuest(fs, {
			isIsolated: () => true,
			bootVm,
		});

		// 1st attempt: bootVm rejects -> bootPromise cleared
		await expect(guest.ensureReady!()).rejects.toThrow(/Failed to fetch/);
		expect(guest.getStatus!()).toBe("error");
		expect(bootVm).toHaveBeenCalledTimes(1);

		// 2nd attempt: bootVm resolves (sets vm), then syncOpfsToVivari fails -> vm & bootPromise cleared
		await expect(guest.ensureReady!()).rejects.toThrow(/transient OPFS sync failure/);
		expect(guest.getStatus!()).toBe("error");
		expect(bootVm).toHaveBeenCalledTimes(2);

		// 3rd attempt: must re-boot (not reuse broken vm) and succeed
		await expect(guest.ensureReady!()).resolves.toBeUndefined();
		expect(guest.getStatus!()).toBe("ready");
		expect(bootVm).toHaveBeenCalledTimes(3);
		existsSpy.mockRestore();
	});
});
