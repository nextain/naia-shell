import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import net from "node:net";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
	finalizeEffectiveBridgeConfig,
	formatHelpText,
	formatHostForUrl,
	parseArgs,
} from "../bin/naia-bridge.mjs";
import { resolveEffectiveConfig, validateBridgeConfig } from "../src/config.js";

describe("naia-bridge CLI parseArgs", () => {
	it("parses daemon lifecycle commands and options with bounded log lines", () => {
		for (const subcommand of ["start", "stop", "status", "restart", "logs"]) expect(parseArgs([subcommand], {}).subcommand).toBe(subcommand);
		expect(parseArgs(["restart", "--daemon-worker", "--service-mode", "--background", "--force", "--timeout-ms", "2000", "--json", "--follow", "--lines", "2"], {})).toMatchObject({ daemonWorker: true, serviceMode: true, background: true, force: true, timeoutMs: 2000, json: true, follow: true, lines: 2 });
		expect(parseArgs(["--timeout-ms=3000"], {}).timeoutMs).toBe(3000);
		expect(parseArgs(["--timeout-ms=2500"], {})).toMatchObject({ timeoutMs: 2500, hasExplicitRuntimeFlags: true });
		expect(parseArgs([], {}).lines).toBe(50);
		expect(parseArgs(["--lines", "0"], {}).lines).toBe(1);
		expect(parseArgs(["--lines", "1001"], {}).lines).toBe(1000);
		expect(() => parseArgs(["--timeout-ms=bad"], {})).toThrow();
	});
	it("parses default options without arguments (requireApproval defaults to true [C2], allowAutoApprove to false)", () => {
		const opts = parseArgs([], {});
		expect(opts.host).toBe("127.0.0.1");
		expect(opts.port).toBe(3940);
		expect(opts.printReadyJson).toBe(false);
		expect(opts.requireApproval).toBe(true);
		expect(opts.allowAutoApprove).toBe(false);
		expect(opts.help).toBe(false);
	});

	it("supports --allow-auto-approve flag and NAIA_BRIDGE_ALLOW_AUTO_APPROVE env var", () => {
		expect(parseArgs(["--allow-auto-approve"], {}).allowAutoApprove).toBe(true);
		expect(parseArgs([], { NAIA_BRIDGE_ALLOW_AUTO_APPROVE: "1" }).allowAutoApprove).toBe(true);
		expect(parseArgs([], { NAIA_BRIDGE_ALLOW_AUTO_APPROVE: "true" }).allowAutoApprove).toBe(true);
		expect(parseArgs([], { NAIA_BRIDGE_ALLOW_AUTO_APPROVE: "0" }).allowAutoApprove).toBe(false);
		expect(parseArgs([], { NAIA_BRIDGE_ALLOW_AUTO_APPROVE: "false" }).allowAutoApprove).toBe(false);
	});

	it("supports --help and -h and documents --allow-auto-approve + env var", async () => {
		expect(parseArgs(["--help"], {}).help).toBe(true);
		expect(parseArgs(["-h"], {}).help).toBe(true);
		const help = formatHelpText();
		expect(help).toContain("--allow-auto-approve");
		expect(help).toContain("NAIA_BRIDGE_ALLOW_AUTO_APPROVE=1");

		const binPath = path.resolve(import.meta.dirname, "../bin/naia-bridge.mjs");
		const result = await new Promise<{ code: number | null; stdout: string }>((resolve, reject) => {
			const child = spawn(process.execPath, [binPath, "--help"], {
				stdio: ["ignore", "pipe", "pipe"],
			});
			let stdout = "";
			child.stdout.setEncoding("utf8");
			child.stdout.on("data", (chunk: string) => {
				stdout += chunk;
			});
			child.on("error", reject);
			child.on("close", (code) => resolve({ code, stdout }));
		});
		expect(result.code).toBe(0);
		expect(result.stdout).toContain("--allow-auto-approve");
		expect(result.stdout).toContain("NAIA_BRIDGE_ALLOW_AUTO_APPROVE=1");
	});

	it("supports --no-require-approval explicit opt-out and --require-approval re-enable [C2]", () => {
		expect(parseArgs(["--no-require-approval"]).requireApproval).toBe(false);
		expect(parseArgs(["--no-require-approval", "--require-approval"]).requireApproval).toBe(true);
	});

	it("brackets IPv6 hosts for URL formatting while preserving IPv4 and already-bracketed hosts [M2]", () => {
		expect(formatHostForUrl("::1")).toBe("[::1]");
		expect(formatHostForUrl("[::1]")).toBe("[::1]");
		expect(formatHostForUrl("127.0.0.1")).toBe("127.0.0.1");
		expect(formatHostForUrl("localhost")).toBe("localhost");
	});

	it("ignores a leading 'start' subcommand for compatibility", () => {
		const optsOnlyStart = parseArgs(["start"]);
		expect(optsOnlyStart.host).toBe("127.0.0.1");
		expect(optsOnlyStart.port).toBe(3940);

		const optsWithFlags = parseArgs([
			"start",
			"--port",
			"0",
			"--print-ready-json",
			"--allow-auto-approve",
			"--workspace-allow",
			"/tmp/demo",
		]);
		expect(optsWithFlags.port).toBe(0);
		expect(optsWithFlags.printReadyJson).toBe(true);
		expect(optsWithFlags.allowAutoApprove).toBe(true);
		expect(optsWithFlags.workspaceAllow).toEqual(["/tmp/demo"]);
	});

	it("--dev defaults the Connect URL to dev.naia.land and uses a separate state dir", async () => {
		const prod = parseArgs([], {});
		expect(prod.dev).toBe(false);
		expect(prod.appUrl).toBe("https://www.naia.land/app");
		expect(prod.relayEnabled).toBe(true);
		expect(prod.relayUrl).toBe("wss://api.naia.land");
		expect(path.basename(prod.stateDir)).toBe("naia-bridge");

		const dev = parseArgs(["--dev"], {});
		expect(dev.dev).toBe(true);
		expect(dev.appUrl).toBe("https://dev.naia.land/app");
		expect(dev.relayEnabled).toBe(true);
		expect(dev.relayUrl).toBe("wss://api-dev.naia.land");
		expect(path.basename(dev.stateDir)).toBe("naia-bridge-dev");
		expect(parseArgs(["start", "--allow-exec", "--dev"], {}).appUrl).toBe(
			"https://dev.naia.land/app",
		);
		expect(parseArgs(["--no-relay"], {})).toMatchObject({ relayEnabled: false, relayUrl: "" });
		expect(parseArgs([], { NAIA_BRIDGE_NO_RELAY: "1" })).toMatchObject({ relayEnabled: false, relayUrl: "" });
		const noRelayWithFlag = parseArgs(
			["--relay-url", "wss://relay.example.test"],
			{ NAIA_BRIDGE_NO_RELAY: "1" },
		);
		expect(noRelayWithFlag).toMatchObject({
			relayEnabled: false,
			relayUrl: "",
			envOverrides: { relayEnabled: false },
		});
		expect(noRelayWithFlag.envOverrides.relayUrl).toBeUndefined();
		expect(noRelayWithFlag.explicitFlags.relayEnabled).toBeUndefined();
		expect(noRelayWithFlag.explicitFlags.relayUrl).toBeUndefined();

		const baseSavedConfig = {
			version: 1 as const,
			host: "127.0.0.1",
			port: 3940,
			allowNonLoopbackBind: false,
			workspaceAllow: [os.tmpdir()],
			sshAllow: [],
			originAllow: [],
			requireApproval: true,
			allowAutoApprove: false,
			allowExec: false,
			allowBrowser: false,
			allowBrowserLoopbackPorts: [],
			allowLanOpenAi: false,
			voiceEnabled: true,
			allowLanVoice: false,
			relayEnabled: true,
			relayUrl: "wss://api.naia.land",
			appUrl: "https://www.naia.land/app",
			autoOpenBrowser: false,
			updatedAt: "2026-12-29T00:00:00.000Z",
		};
		const effectiveEnvNoRelay = finalizeEffectiveBridgeConfig(
			resolveEffectiveConfig({
				mode: "console",
				cliOverrides: noRelayWithFlag.explicitFlags,
				envOverrides: noRelayWithFlag.envOverrides,
				savedConfig: baseSavedConfig,
				defaults: {
					...baseSavedConfig,
					relayEnabled: noRelayWithFlag.relayEnabled,
					relayUrl: undefined,
				},
			}),
		);
		expect(effectiveEnvNoRelay.relayEnabled).toBe(false);
		expect(effectiveEnvNoRelay.relayUrl).toBeUndefined();
		const validatedEnv = await validateBridgeConfig(effectiveEnvNoRelay);
		expect(validatedEnv.relayEnabled).toBe(false);
		expect(validatedEnv.relayUrl).toBeUndefined();

		const cliNoRelayNoOpen = parseArgs(["--no-relay", "--no-open"], {});
		expect(cliNoRelayNoOpen.relayEnabled).toBe(false);
		expect(cliNoRelayNoOpen.relayUrl).toBe("");
		expect(cliNoRelayNoOpen.explicitFlags.relayEnabled).toBe(false);
		expect(cliNoRelayNoOpen.explicitFlags.relayUrl).toBeUndefined();
		const effectiveCliNoRelay = finalizeEffectiveBridgeConfig(
			resolveEffectiveConfig({
				mode: "console",
				cliOverrides: cliNoRelayNoOpen.explicitFlags,
				envOverrides: cliNoRelayNoOpen.envOverrides,
				savedConfig: baseSavedConfig,
				defaults: {
					...baseSavedConfig,
					relayEnabled: cliNoRelayNoOpen.relayEnabled,
					relayUrl: undefined,
				},
			}),
		);
		expect(effectiveCliNoRelay.relayEnabled).toBe(false);
		expect(effectiveCliNoRelay.relayUrl).toBeUndefined();
		const validatedCli = await validateBridgeConfig(effectiveCliNoRelay);
		expect(validatedCli.relayEnabled).toBe(false);
		expect(validatedCli.relayUrl).toBeUndefined();
		expect(parseArgs(["--account-token", "tok-123", "--device-name", "AI-PC"], {})).toMatchObject({
			accountToken: "tok-123",
			deviceName: "AI-PC",
		});
		expect(parseArgs([], { NAIA_BRIDGE_ACCOUNT_TOKEN: "env-tok" }).accountToken).toBe("env-tok");
		expect(formatHelpText()).toContain("--dev");
		expect(formatHelpText()).toContain("--no-relay");
	});

	it("--app-url and --state-dir override the --dev defaults in either order", () => {
		for (const argv of [
			["--dev", "--app-url", "http://localhost:5173/app"],
			["--app-url", "http://localhost:5173/app", "--dev"],
		]) {
			const opts = parseArgs(argv, {});
			expect(opts.appUrl).toBe("http://localhost:5173/app");
			expect(path.basename(opts.stateDir)).toBe("naia-bridge-dev");
		}
		for (const argv of [
			["--dev", "--state-dir", "/tmp/custom-state"],
			["--state-dir", "/tmp/custom-state", "--dev"],
		]) {
			const opts = parseArgs(argv, {});
			expect(opts.stateDir).toBe("/tmp/custom-state");
			expect(opts.appUrl).toBe("https://dev.naia.land/app");
		}
	});

	it("supports repeatable --allow-host and NAIA_BRIDGE_ALLOWED_HOSTS and rejects wildcards/CRLF/schemes", () => {
		const repeatable = parseArgs(
			[
				"--host",
				"0.0.0.0",
				"--allow-non-loopback-bind",
				"--allow-host",
				"100.64.0.10",
				"--allow-host",
				"my-pc.tailnet.ts.net",
				"--allow-host",
				"fd7a:115c:a1e0::1",
			],
			{},
		);
		expect(repeatable.allowedHosts).toEqual([
			"100.64.0.10",
			"my-pc.tailnet.ts.net",
			"[fd7a:115c:a1e0::1]",
		]);
		expect(repeatable.explicitFlags.allowedHosts).toEqual([
			"100.64.0.10",
			"my-pc.tailnet.ts.net",
			"[fd7a:115c:a1e0::1]",
		]);

		const fromEnv = parseArgs([], {
			NAIA_BRIDGE_ALLOWED_HOSTS: "100.64.0.10, my-pc.example.ts.net",
		});
		expect(fromEnv.allowedHosts).toEqual(["100.64.0.10", "my-pc.example.ts.net"]);
		expect(fromEnv.envOverrides.allowedHosts).toEqual(["100.64.0.10", "my-pc.example.ts.net"]);

		for (const bad of ["*", "*.ts.net", "http://100.64.0.10", "100.64.0.10/health", "100.64.0.10\r\nX: 1", " 100.64.0.10"]) {
			expect(() => parseArgs(["--allow-host", bad], {})).toThrow(/Invalid --allow-host/);
		}
		expect(() => parseArgs(["--allow-host"], {})).toThrow(/Missing --allow-host/);
		expect(() => parseArgs([], { NAIA_BRIDGE_ALLOWED_HOSTS: "*" })).toThrow();
		expect(() => parseArgs([], { NAIA_BRIDGE_ALLOWED_HOSTS: "100.64.0.10\r\n" })).toThrow();
		expect(formatHelpText()).toContain("--allow-host <host>");
		expect(formatHelpText()).toContain("NAIA_BRIDGE_ALLOWED_HOSTS");
	});

	it("rejects unknown arguments including non-leading 'start'", () => {
		expect(() => parseArgs(["--unknown-flag"])).toThrow(/Unknown argument/);
		expect(() => parseArgs(["--port", "0", "start"])).toThrow(/Unknown argument: start/);
	});
});

describe("interactive launcher and isolated configuration", () => {
	it("parses modes, explicit overrides and documents the new options", () => {
		expect(parseArgs(["setup"], {}).subcommand).toBe("setup");
		expect(parseArgs(["--interactive", "--config", "settings.json"], {})).toMatchObject({ explicitInteractive: true, configPath: "settings.json", hasExplicitRuntimeFlags: false });
		expect(parseArgs(["--no-interactive", "--port", "0"], {})).toMatchObject({ explicitNoInteractive: true, hasExplicitRuntimeFlags: true, explicitFlags: { port: 0 } });
		expect(parseArgs([], { NAIA_BRIDGE_ALLOW_AUTO_APPROVE: "false" }).envOverrides).toEqual({ allowAutoApprove: false });
		for (const args of [["setup", "start"], ["start", "setup"], ["--port", "0", "setup"]]) expect(() => parseArgs(args, {})).toThrow(/Unknown argument/);
		expect(() => parseArgs(["--config"], {})).toThrow(/Missing --config/);
		expect(() => parseArgs(["--config", "--port"], {})).toThrow(/Missing --config/);
		for (const word of ["setup", "--interactive", "--no-interactive", "--config <path>"]) expect(formatHelpText()).toContain(word);
	});

	const bin = path.resolve(import.meta.dirname, "../bin/naia-bridge.mjs");
	const temp = () => fs.mkdtempSync(path.join(os.tmpdir(), "bridge-cli-"));
	async function run(args: string[], root: string, ready = false, inspect?: (ready: { port: number; pairingCode: string }) => Promise<void>) {
		return await new Promise<{ code: number | null; stdout: string; stderr: string }>((resolve, reject) => {
			const child = spawn(process.execPath, [bin, ...args], { env: { ...process.env, CI: "1", XDG_CONFIG_HOME: root, XDG_STATE_HOME: path.join(root, "state"), HOME: root }, stdio: ["pipe", "pipe", "pipe"] });
			let stdout = "", stderr = "";
			const timer = setTimeout(() => { child.kill("SIGKILL"); reject(new Error(`CLI timed out: ${stderr}`)); }, 15000);
			let checking = false;
			const check = () => {
				if (!ready || checking || !((stdout.includes('"type":"ready"') && stdout.includes("\n")) || (!inspect && stderr.includes(" listening on ")))) return;
				checking = true;
				Promise.resolve().then(async () => { if (inspect) await inspect(JSON.parse(stdout.trim())); }).then(() => child.stdin.end(), (error) => { child.kill("SIGKILL"); reject(error); });
			};
			child.stdout.on("data", (data) => { stdout += data; check(); });
			child.stderr.on("data", (data) => { stderr += data; check(); });
			child.on("error", reject);
			child.on("close", (code) => { clearTimeout(timer); resolve({ code, stdout, stderr }); });
		});
	}
	it("never reads or changes malformed ambient config in legacy modes", async () => {
		const root = temp();
		try {
			const file = path.join(root, "naia-bridge", "config.json");
			fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, "{broken", { mode: 0o644 }); fs.chmodSync(file, 0o644);
			for (const args of [["--print-ready-json", "--port", "0", "--no-relay"], ["--no-interactive", "--port", "0", "--no-relay"], ["--port", "0", "--no-relay"]]) {
				const result = await run(args, root, true);
				expect(result.code).toBe(0); expect(result.stderr).not.toMatch(/config|permission|invalid json/i);
				expect(result.stdout + result.stderr).toMatch(/"type":"ready"|listening on/);
				expect(fs.statSync(file).mode & 0o777).toBe(0o644); expect(fs.readFileSync(file, "utf8")).toBe("{broken");
			}
		} finally { fs.rmSync(root, { recursive: true, force: true }); }
	});
	it("rejects missing or malformed explicit config without modifying it", async () => {
		const root = temp();
		try {
			const file = path.join(root, "config.json");
			expect((await run(["--config", file], root)).stderr).toContain("Config file not found");
			fs.writeFileSync(file, "{broken", { mode: 0o644 }); fs.chmodSync(file, 0o644);
			const result = await run(["--config", file], root);
			expect(result.code).not.toBe(0); expect(result.stderr).toContain("Invalid JSON"); expect(fs.readFileSync(file, "utf8")).toBe("{broken"); expect(fs.statSync(file).mode & 0o777).toBe(0o644);
		} finally { fs.rmSync(root, { recursive: true, force: true }); }
	});
	it("uses explicit config and lets CLI port override it", async () => {
		const root = temp();
		try {
			const port = await new Promise<number>((resolve, reject) => { const s = net.createServer(); s.listen(0, "127.0.0.1", () => { const p = (s.address() as net.AddressInfo).port; s.close(() => resolve(p)); }); s.on("error", reject); });
			const file = path.join(root, "config.json");
			fs.writeFileSync(file, JSON.stringify({ version: 1, host: "127.0.0.1", port, allowNonLoopbackBind: false, workspaceAllow: [root], sshAllow: [], originAllow: [], requireApproval: true, allowAutoApprove: false, allowExec: true, allowBrowser: false, allowBrowserLoopbackPorts: [], allowLanOpenAi: false, voiceEnabled: true, allowLanVoice: false, relayEnabled: false, appUrl: "https://www.naia.land/app", autoOpenBrowser: false, updatedAt: "2026-12-20T00:00:00Z" }), { mode: 0o600 });
			const first = await run(["--config", file, "--print-ready-json"], root, true, async ({ port: actualPort, pairingCode }) => {
				const base = `http://127.0.0.1:${actualPort}`;
				const pair = await fetch(`${base}/v1/pair/exchange`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ code: pairingCode }) });
				expect(pair.status).toBe(200);
				const { token } = await pair.json() as { token: string };
				const status = await fetch(`${base}/v1/exec/status`, { headers: { Authorization: `Bearer ${token}` } });
				expect(await status.json()).toMatchObject({ enabled: true });
			});
			expect(first.code).toBe(0); expect(JSON.parse(first.stdout).port).toBe(port);
			const second = await run(["--config", file, "--port", "0", "--print-ready-json"], root, true);
			expect(second.code).toBe(0); expect(JSON.parse(second.stdout).port).not.toBe(port);
		} finally { fs.rmSync(root, { recursive: true, force: true }); }
	});
	it("rejects interactive requests without a TTY", async () => {
		const root = temp();
		try {
			for (const [arg, message] of [["setup", "Interactive setup requires a TTY."], ["--interactive", "--interactive requires a TTY."]]) {
				const result = await run([arg], root); expect(result.code).not.toBe(0); expect(result.stderr).toContain(message);
			}
		} finally { fs.rmSync(root, { recursive: true, force: true }); }
	});
});
