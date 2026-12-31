import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
	buildBridgeConnectUrl,
	openUrlInBrowser,
	resolveChromeAppCommand,
	validateHttpUrl,
} from "../src/open-browser.js";
import { parseArgs } from "../bin/naia-bridge.mjs";

describe("open-browser pure module", () => {
	it("validates http(s) URLs and strips fragments", () => {
		expect(validateHttpUrl("https://www.naia.land/app")).toBe("https://www.naia.land/app");
		expect(validateHttpUrl("http://127.0.0.1:3940/")).toBe("http://127.0.0.1:3940/");
		expect(validateHttpUrl("https://example.com/a#frag")).toBe("https://example.com/a");
		expect(() => validateHttpUrl("javascript:alert(1)")).toThrow();
		expect(() => validateHttpUrl("file:///etc/passwd")).toThrow();
		expect(() => validateHttpUrl("https://example.com/a b")).toThrow();
	});

	it("builds local connect URLs and normalizes wildcard bind hosts", () => {
		expect(
			buildBridgeConnectUrl({
				appUrl: "https://www.naia.land/app",
				baseUrl: "http://127.0.0.1:3940",
				pairingCode: "123456",
			}),
		).toBe("https://www.naia.land/app#naia-bridge?url=http%3A%2F%2F127.0.0.1%3A3940%2F&code=123456");
		expect(
			buildBridgeConnectUrl({
				appUrl: "https://www.naia.land/app",
				baseUrl: "http://0.0.0.0:3940",
				pairingCode: "123456",
			}),
		).toContain("url=http%3A%2F%2F127.0.0.1%3A3940");
		expect(
			buildBridgeConnectUrl({
				appUrl: "https://www.naia.land/app",
				baseUrl: "http://[::]:3940",
				pairingCode: "123456",
			}),
		).toContain("url=http%3A%2F%2F%5B%3A%3A1%5D%3A3940");
		expect(() =>
			buildBridgeConnectUrl({
				appUrl: "https://www.naia.land/app",
				baseUrl: "http://127.0.0.1:3940",
				pairingCode: "12",
			}),
		).toThrow();
	});

	it("builds relay connect URLs", () => {
		const url = buildBridgeConnectUrl({
			appUrl: "https://www.naia.land/app",
			relayUrl: "wss://relay.example/r",
			bridgeId: "b-1",
			pairingCode: "654321",
		});
		expect(url).toContain("#naia-bridge?relay=");
		expect(url).toContain("bridge=b-1");
		expect(url).toContain("code=654321");
		expect(() =>
			buildBridgeConnectUrl({
				appUrl: "https://www.naia.land/app",
				relayUrl: "wss://relay.example/r",
				bridgeId: "",
				pairingCode: "654321",
			}),
		).toThrow();
	});

	it("spawns the platform opener with argv arrays and rejects non-http(s)", () => {
		const calls: Array<{ command: string; args: string[] }> = [];
		const fakeSpawn = (command: string, args: string[]) => {
			calls.push({ command, args });
			return { on: () => {}, unref: () => {} };
		};
		openUrlInBrowser("http://127.0.0.1:3940/", { platform: "darwin", spawnImpl: fakeSpawn });
		expect(calls[0]).toEqual({ command: "open", args: ["http://127.0.0.1:3940/"] });
		calls.length = 0;
		openUrlInBrowser("http://127.0.0.1:3940/", { platform: "win32", spawnImpl: fakeSpawn });
		expect(calls[0]).toEqual({
			command: "rundll32.exe",
			args: ["url.dll,FileProtocolHandler", "http://127.0.0.1:3940/"],
		});
		calls.length = 0;
		openUrlInBrowser("http://127.0.0.1:3940/", { platform: "linux", spawnImpl: fakeSpawn });
		expect(calls[0]).toEqual({ command: "xdg-open", args: ["http://127.0.0.1:3940/"] });
		expect(() =>
			openUrlInBrowser("javascript:alert(1)", { platform: "linux", spawnImpl: fakeSpawn }),
		).toThrow();
	});

	it("never throws when the opener spawn fails (headless)", () => {
		const failing = () => {
			throw new Error("spawn ENOENT");
		};
		expect(() =>
			openUrlInBrowser("http://127.0.0.1:3940/", { platform: "linux", spawnImpl: failing }),
		).not.toThrow();
	});

	it("resolves Chrome --app commands across darwin, win32, and linux with graceful fallback", () => {
		const deepLink =
			"https://www.naia.land/app#naia-bridge?url=http%3A%2F%2F127.0.0.1%3A3940%2F&code=123456";

		// darwin: system Chrome exists
		expect(
			resolveChromeAppCommand(deepLink, {
				platform: "darwin",
				existsSyncImpl: (p) =>
					p === "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
			}),
		).toEqual({
			command: "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
			args: [`--app=${deepLink}`],
			usedAppMode: true,
		});

		// darwin: user-level Chrome via HOME
		expect(
			resolveChromeAppCommand(deepLink, {
				platform: "darwin",
				env: { HOME: "/Users/alice" },
				existsSyncImpl: (p) =>
					p ===
					"/Users/alice/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
			}),
		).toEqual({
			command:
				"/Users/alice/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
			args: [`--app=${deepLink}`],
			usedAppMode: true,
		});

		// darwin: fallback to open when missing
		expect(
			resolveChromeAppCommand(deepLink, {
				platform: "darwin",
				existsSyncImpl: () => false,
			}),
		).toEqual({
			command: "open",
			args: [deepLink],
			usedAppMode: false,
		});

		// win32: Edge/Chrome via LOCALAPPDATA
		expect(
			resolveChromeAppCommand(deepLink, {
				platform: "win32",
				env: { LOCALAPPDATA: "C:\\Users\\alice\\AppData\\Local" },
				existsSyncImpl: (p) =>
					p ===
					"C:\\Users\\alice\\AppData\\Local\\Google\\Chrome\\Application\\chrome.exe",
			}),
		).toEqual({
			command:
				"C:\\Users\\alice\\AppData\\Local\\Google\\Chrome\\Application\\chrome.exe",
			args: [`--app=${deepLink}`],
			usedAppMode: true,
		});

		// win32: fallback to rundll32.exe when missing
		expect(
			resolveChromeAppCommand(deepLink, {
				platform: "win32",
				existsSyncImpl: () => false,
			}),
		).toEqual({
			command: "rundll32.exe",
			args: ["url.dll,FileProtocolHandler", deepLink],
			usedAppMode: false,
		});

		// linux: google-chrome-stable exists
		expect(
			resolveChromeAppCommand(deepLink, {
				platform: "linux",
				existsSyncImpl: (p) => p === "/usr/bin/google-chrome-stable",
			}),
		).toEqual({
			command: "/usr/bin/google-chrome-stable",
			args: [`--app=${deepLink}`],
			usedAppMode: true,
		});

		// linux: fallback to xdg-open when missing
		expect(
			resolveChromeAppCommand(deepLink, {
				platform: "linux",
				existsSyncImpl: () => false,
			}),
		).toEqual({
			command: "xdg-open",
			args: [deepLink],
			usedAppMode: false,
		});

		// custom chromePath takes precedence and rejects control chars
		expect(
			resolveChromeAppCommand(deepLink, {
				platform: "linux",
				chromePath: "/opt/custom/chrome",
				existsSyncImpl: (p) => p === "/opt/custom/chrome",
			}),
		).toEqual({
			command: "/opt/custom/chrome",
			args: [`--app=${deepLink}`],
			usedAppMode: true,
		});
		expect(
			resolveChromeAppCommand(deepLink, {
				platform: "linux",
				chromePath: "/opt/bad\nchrome",
				existsSyncImpl: (p) => p === "/opt/bad\nchrome",
			}),
		).toEqual({
			command: "xdg-open",
			args: [deepLink],
			usedAppMode: false,
		});
	});

	it("preserves #fragment in openUrlInBrowser appMode and rejects whitespace/control/non-http(s)", () => {
		const calls: Array<{ command: string; args: string[] }> = [];
		const fakeSpawn = (command: string, args: string[]) => {
			calls.push({ command, args });
			return { on: () => {}, unref: () => {} };
		};
		const deepLink =
			"https://www.naia.land/app#naia-bridge?url=http%3A%2F%2F127.0.0.1%3A3940%2F&code=123456";
		openUrlInBrowser(deepLink, {
			platform: "darwin",
			appMode: true,
			existsSyncImpl: (p) =>
				p === "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
			spawnImpl: fakeSpawn,
		});
		expect(calls[0]).toEqual({
			command: "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
			args: [`--app=${deepLink}`],
		});

		expect(() =>
			resolveChromeAppCommand("https://www.naia.land/app --bad", {
				platform: "linux",
				existsSyncImpl: () => true,
			}),
		).toThrow();
		expect(() =>
			resolveChromeAppCommand("https://www.naia.land/app\n", {
				platform: "linux",
				existsSyncImpl: () => true,
			}),
		).toThrow();
		expect(() =>
			resolveChromeAppCommand("file:///etc/passwd", {
				platform: "linux",
				existsSyncImpl: () => true,
			}),
		).toThrow();
		expect(() =>
			openUrlInBrowser("https://www.naia.land/app\r\n", {
				platform: "linux",
				appMode: true,
				spawnImpl: fakeSpawn,
			}),
		).toThrow();
	});

	it("preserves buildBridgeConnectUrl #naia-bridge?url=...&code=... inside --app=... across darwin, win32, and linux", () => {
		const connectUrl = buildBridgeConnectUrl({
			appUrl: "https://www.naia.land/app",
			baseUrl: "http://127.0.0.1:43940",
			pairingCode: "654321",
		});
		expect(connectUrl).toBe(
			"https://www.naia.land/app#naia-bridge?url=http%3A%2F%2F127.0.0.1%3A43940%2F&code=654321",
		);

		const cases = [
			{
				platform: "darwin" as const,
				expectedCommand:
					"/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
			},
			{
				platform: "win32" as const,
				expectedCommand:
					"C:\\Users\\alice\\AppData\\Local\\Google\\Chrome\\Application\\chrome.exe",
				env: { LOCALAPPDATA: "C:\\Users\\alice\\AppData\\Local" },
			},
			{
				platform: "linux" as const,
				expectedCommand: "/usr/bin/google-chrome-stable",
			},
		];

		for (const c of cases) {
			const resolved = resolveChromeAppCommand(connectUrl, {
				platform: c.platform,
				env: c.env,
				existsSyncImpl: (p) => p === c.expectedCommand,
			});
			expect(resolved.usedAppMode).toBe(true);
			expect(resolved.command).toBe(c.expectedCommand);
			expect(resolved.args).toEqual([`--app=${connectUrl}`]);
			expect(resolved.args[0]).toContain(
				"#naia-bridge?url=http%3A%2F%2F127.0.0.1%3A43940%2F&code=654321",
			);
		}
	});

	it("falls back to standard platform opener in openUrlInBrowser when appMode chromePath does not exist on disk", () => {
		const deepLink =
			"https://www.naia.land/app#naia-bridge?url=http%3A%2F%2F127.0.0.1%3A3940%2F&code=123456";
		const cases = [
			{
				platform: "darwin" as const,
				expectedCommand: "open",
				expectedArgs: [deepLink],
			},
			{
				platform: "win32" as const,
				expectedCommand: "rundll32.exe",
				expectedArgs: ["url.dll,FileProtocolHandler", deepLink],
			},
			{
				platform: "linux" as const,
				expectedCommand: "xdg-open",
				expectedArgs: [deepLink],
			},
		];

		for (const c of cases) {
			const calls: Array<{ command: string; args: string[] }> = [];
			const fakeSpawn = (command: string, args: string[]) => {
				calls.push({ command, args });
				return { on: () => {}, unref: () => {} };
			};
			openUrlInBrowser(deepLink, {
				platform: c.platform,
				appMode: true,
				chromePath: "/nonexistent/path/to/chrome-binary",
				existsSyncImpl: () => false,
				spawnImpl: fakeSpawn,
			});
			expect(calls).toEqual([
				{ command: c.expectedCommand, args: c.expectedArgs },
			]);
		}
	});
});

describe("naia-bridge CLI connect URL options", () => {
	it("parses --app-url/--open/--no-open/--app/--no-app with safe defaults", () => {
		const defaults = parseArgs([], {});
		expect(defaults.appUrl).toBe("https://www.naia.land/app");
		expect(defaults.open).toBeUndefined();
		expect(defaults.appMode).toBe(false);
		expect(parseArgs(["--open"], {}).open).toBe(true);
		expect(parseArgs(["--no-open", "--open"], {}).open).toBe(true);
		expect(parseArgs(["--open", "--no-open"], {}).open).toBe(false);
		expect(parseArgs(["--app"], {}).appMode).toBe(true);
		expect(parseArgs(["--no-app"], {}).appMode).toBe(false);
		expect(parseArgs(["--app", "--no-app"], {}).appMode).toBe(false);
		expect(parseArgs(["--no-app", "--app"], {}).appMode).toBe(true);
		expect(parseArgs([], { NAIA_BRIDGE_OPEN_APP: "1" }).appMode).toBe(true);
		expect(parseArgs(["--no-app"], { NAIA_BRIDGE_OPEN_APP: "1" }).appMode).toBe(false);
		const openApp = parseArgs(["open", "--app"], {});
		expect(openApp.subcommand).toBe("open");
		expect(openApp.appMode).toBe(true);
		expect(parseArgs(["--app-url", "https://app.example/w"], {}).appUrl).toBe(
			"https://app.example/w",
		);
		expect(() => parseArgs(["--app-url", "notaurl"], {})).toThrow();
	});

	it("emits Connect URL immediately before the Pairing code line", async () => {
		const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), "naia-bridge-conn-"));
		const binPath = path.resolve(import.meta.dirname, "../bin/naia-bridge.mjs");
		try {
			const stderrText = await new Promise<string>((resolve, reject) => {
				const child = spawn(
					process.execPath,
					[
						binPath,
						"--port",
						"0",
						"--state-dir",
						stateDir,
						"--workspace-allow",
						stateDir,
						"--no-open",
						"--no-relay",
					],
					{ stdio: ["pipe", "pipe", "pipe"] },
				);
				let stderr = "";
				const timer = setTimeout(() => {
					child.kill("SIGKILL");
					reject(new Error(`Timed out waiting for startup log. stderr=${stderr}`));
				}, 10000);
				child.stderr.setEncoding("utf8");
				child.stderr.on("data", (chunk: string) => {
					stderr += chunk;
					if (stderr.includes("Pairing code")) {
						clearTimeout(timer);
						child.stdin.end();
						child.on("close", () => resolve(stderr));
					}
				});
				child.on("error", (err) => {
					clearTimeout(timer);
					reject(err);
				});
			});
			expect(stderrText).toContain("Connect URL: ");
			expect(stderrText).toContain("#naia-bridge?url=");
			const connectIdx = stderrText.indexOf("Connect URL: ");
			const pairingIdx = stderrText.indexOf("Pairing code");
			expect(connectIdx).toBeGreaterThanOrEqual(0);
			expect(pairingIdx).toBeGreaterThanOrEqual(0);
			expect(connectIdx).toBeLessThan(pairingIdx);
		} finally {
			fs.rmSync(stateDir, { recursive: true, force: true });
		}
	});

	it("includes connectUrl in --print-ready-json", async () => {
		const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), "naia-bridge-ready-"));
		const binPath = path.resolve(import.meta.dirname, "../bin/naia-bridge.mjs");
		try {
			const stdoutText = await new Promise<string>((resolve, reject) => {
				const child = spawn(
					process.execPath,
					[
						binPath,
						"--port",
						"0",
						"--state-dir",
						stateDir,
						"--workspace-allow",
						stateDir,
						"--print-ready-json",
						"--no-relay",
					],
					{ stdio: ["pipe", "pipe", "pipe"] },
				);
				let stdout = "";
				const timer = setTimeout(() => {
					child.kill("SIGKILL");
					reject(new Error(`Timed out waiting for ready JSON. stdout=${stdout}`));
				}, 10000);
				child.stdout.setEncoding("utf8");
				child.stdout.on("data", (chunk: string) => {
					stdout += chunk;
					if (stdout.includes("\n")) {
						clearTimeout(timer);
						child.stdin.end();
						child.on("close", () => resolve(stdout));
					}
				});
				child.on("error", (err) => {
					clearTimeout(timer);
					reject(err);
				});
			});
			const ready = JSON.parse(stdoutText.trim()) as { connectUrl?: string; version?: string };
			expect(ready.version).toBe("2.0.0");
			expect(typeof ready.connectUrl).toBe("string");
			expect(ready.connectUrl).toContain("#naia-bridge?url=");
		} finally {
			fs.rmSync(stateDir, { recursive: true, force: true });
		}
	});
});
