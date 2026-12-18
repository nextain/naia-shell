import { spawn } from "node:child_process";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { formatHelpText, formatHostForUrl, parseArgs } from "../bin/naia-bridge.mjs";

describe("naia-bridge CLI parseArgs", () => {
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

	it("--dev defaults the Connect URL to dev.naia.land and uses a separate state dir", () => {
		const prod = parseArgs([], {});
		expect(prod.dev).toBe(false);
		expect(prod.appUrl).toBe("https://www.naia.land/app");
		expect(path.basename(prod.stateDir)).toBe("naia-bridge");

		const dev = parseArgs(["--dev"], {});
		expect(dev.dev).toBe(true);
		expect(dev.appUrl).toBe("https://dev.naia.land/app");
		expect(path.basename(dev.stateDir)).toBe("naia-bridge-dev");
		expect(parseArgs(["start", "--allow-exec", "--dev"], {}).appUrl).toBe(
			"https://dev.naia.land/app",
		);
		expect(formatHelpText()).toContain("--dev");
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

	it("rejects unknown arguments including non-leading 'start'", () => {
		expect(() => parseArgs(["--unknown-flag"])).toThrow(/Unknown argument/);
		expect(() => parseArgs(["--port", "0", "start"])).toThrow(/Unknown argument: start/);
	});
});
