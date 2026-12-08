import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { CliAdapterRegistry } from "../src/adapter-registry.js";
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

describe("B-P0-1 CliAgentAdapter, CliAdapterRegistry, /v1/adapters, /v1/cli/run & /v1/cli/cancel", () => {
	let stateDir: string;
	let binDir: string;
	let workspaceDir: string;
	let handle: BridgeServerHandle | null = null;

	beforeEach(async () => {
		stateDir = await fs.mkdtemp(path.join(os.tmpdir(), "naia-bridge-reg-state-"));
		binDir = await fs.mkdtemp(path.join(os.tmpdir(), "naia-bridge-reg-bin-"));
		workspaceDir = await fs.mkdtemp(path.join(os.tmpdir(), "naia-bridge-reg-ws-"));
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

	it("supports empty registry (zero hardcoded CLI dependency), dynamic registration, and loading --state-dir/cli-adapters.json", async () => {
		const emptyReg = new CliAdapterRegistry({ includeBuiltins: false });
		expect(emptyReg.list()).toHaveLength(0);

		const customBin = path.join(binDir, "custom-echo.mjs");
		await fs.writeFile(
			customBin,
			`#!/usr/bin/env node
process.stdin.resume();
process.stdout.write("ok\\n");
`,
			{ mode: 0o755 },
		);

		const adaptersFile = path.join(stateDir, "cli-adapters.json");
		await fs.writeFile(
			adaptersFile,
			JSON.stringify({
				adapters: [
					{
						id: "my-custom-cli",
						label: "My Custom CLI",
						command: customBin,
						args: ["--mode", "pipe"],
						stdinMode: "text",
						outputFormat: "text",
						envAllow: ["MY_CUSTOM_FLAG"],
					},
				],
			}),
		);

		const loadResult = await emptyReg.loadFromFile(adaptersFile);
		expect(loadResult.loaded).toEqual(["my-custom-cli"]);
		expect(loadResult.errors).toEqual([]);

		const adapter = emptyReg.get("my-custom-cli");
		expect(adapter?.label).toBe("My Custom CLI");
		expect(adapter?.command).toBe(customBin);
		expect(adapter?.stdinMode).toBe("text");
		expect(adapter?.outputFormat).toBe("text");
		expect(adapter?.envAllow).toEqual(["MY_CUSTOM_FLAG"]);

		const detected = await emptyReg.detectAll();
		expect(detected).toEqual([
			expect.objectContaining({
				id: "my-custom-cli",
				label: "My Custom CLI",
				kind: "cli",
				available: true,
			}),
		]);
	});

	it("serves dynamic GET /v1/adapters from --state-dir/cli-adapters.json, streams /v1/cli/run via stdin, and cancels via /v1/cli/cancel", async () => {
		const customCli = path.join(binDir, "custom-agent.mjs");
		await fs.writeFile(
			customCli,
			`#!/usr/bin/env node
const args = process.argv.slice(2);
if (args.some((a) => a.includes("--evil-flag"))) {
  process.stderr.write("ARGV_INJECTION");
  process.exit(3);
}
let stdin = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (c) => { stdin += c; });
process.stdin.on("end", () => {
  process.stdout.write("CUSTOM_OUT:" + stdin.trim() + "\\n");
});
`,
			{ mode: 0o755 },
		);

		const slowCli = path.join(binDir, "slow-agent.mjs");
		await fs.writeFile(
			slowCli,
			`#!/usr/bin/env node
process.stdout.write("STARTED\\n");
setInterval(() => { process.stdout.write("tick\\n"); }, 50);
`,
			{ mode: 0o755 },
		);

		await fs.writeFile(
			path.join(stateDir, "cli-adapters.json"),
			JSON.stringify({
				adapters: [
					{
						id: "acme-cli",
						label: "Acme CLI",
						command: customCli,
						args: ["--safe"],
						stdinMode: "text",
						outputFormat: "text",
					},
					{
						id: "slow-cli",
						label: "Slow CLI",
						command: slowCli,
						args: [],
						stdinMode: "text",
						outputFormat: "text",
					},
				],
			}),
		);

		handle = await createBridgeServer({
			host: "127.0.0.1",
			port: 0,
			stateDir,
			workspaceAllow: [workspaceDir],
		});
		const token = await pairAndGetToken(handle.port, handle.pairingCode);

		// 1. GET /v1/adapters returns dynamically loaded acme-cli & slow-cli
		const adaptersRes = await fetch(`http://127.0.0.1:${handle.port}/v1/adapters`, {
			headers: { Authorization: `Bearer ${token}` },
		});
		expect(adaptersRes.status).toBe(200);
		const adaptersJson = (await adaptersRes.json()) as {
			adapters: Array<{ id: string; available: boolean }>;
		};
		expect(adaptersJson.adapters).toEqual(
			expect.arrayContaining([
				expect.objectContaining({ id: "acme-cli", available: true }),
				expect.objectContaining({ id: "slow-cli", available: true }),
			]),
		);

		// 2. POST /v1/cli/run with dash-leading prompt delivered via stdin (SSE streaming)
		const sseRes = await fetch(`http://127.0.0.1:${handle.port}/v1/cli/run`, {
			method: "POST",
			headers: {
				Authorization: `Bearer ${token}`,
				"Content-Type": "application/json",
				Accept: "text/event-stream",
			},
			body: JSON.stringify({
				cli: "acme-cli",
				prompt: "--evil-flag=1 hello from stdin",
				cwd: workspaceDir,
			}),
		});
		expect(sseRes.status).toBe(200);
		expect(sseRes.headers.get("content-type")).toContain("text/event-stream");
		const sseBody = await sseRes.text();
		expect(sseBody).toContain("event: status");
		expect(sseBody).toContain("CUSTOM_OUT:--evil-flag=1 hello from stdin");
		expect(sseBody).toContain("event: done");

		// 3. POST /v1/cli/run with NDJSON streaming
		const ndjsonRes = await fetch(`http://127.0.0.1:${handle.port}/v1/cli/run`, {
			method: "POST",
			headers: {
				Authorization: `Bearer ${token}`,
				"Content-Type": "application/json",
				Accept: "application/x-ndjson",
			},
			body: JSON.stringify({
				cli: "acme-cli",
				prompt: "ndjson-check",
				cwd: workspaceDir,
			}),
		});
		expect(ndjsonRes.status).toBe(200);
		expect(ndjsonRes.headers.get("content-type")).toContain("application/x-ndjson");
		const ndjsonLines = (await ndjsonRes.text())
			.trim()
			.split("\n")
			.map((l) => JSON.parse(l) as { event: string; data: { text?: string } });
		expect(ndjsonLines.some((l) => l.event === "delta" && l.data.text?.includes("CUSTOM_OUT:ndjson-check"))).toBe(true);
		expect(ndjsonLines.some((l) => l.event === "done")).toBe(true);

		// 4. POST /v1/cli/cancel terminates a running CLI invocation
		const runId = "run-cancel-test-1";
		const slowPromise = fetch(`http://127.0.0.1:${handle.port}/v1/cli/run`, {
			method: "POST",
			headers: {
				Authorization: `Bearer ${token}`,
				"Content-Type": "application/json",
				Accept: "text/event-stream",
			},
			body: JSON.stringify({
				runId,
				cli: "slow-cli",
				prompt: "wait",
				cwd: workspaceDir,
			}),
		}).then((r) => r.text());

		for (let i = 0; i < 30 && handle.executionManager.activeCount() === 0; i++) {
			await new Promise((r) => setTimeout(r, 25));
		}

		const cancelRes = await fetch(`http://127.0.0.1:${handle.port}/v1/cli/cancel`, {
			method: "POST",
			headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
			body: JSON.stringify({ runId }),
		});
		expect(cancelRes.status).toBe(200);
		const cancelJson = (await cancelRes.json()) as { ok: boolean; canceled: boolean };
		expect(cancelJson.ok).toBe(true);
		expect(cancelJson.canceled).toBe(true);

		const slowText = await slowPromise;
		expect(slowText).toContain("event: error");
		expect(slowText).toContain("aborted");
	});

	it("[R7-M1] supports --adapters-config CLI flag and explicit adaptersConfigPath override", async () => {
		const { parseArgs } = await import("../bin/naia-bridge.mjs");
		const parsed = parseArgs([
			"start",
			"--state-dir",
			stateDir,
			"--adapters-config",
			"/tmp/custom-adapters.json",
		]);
		expect(parsed.adaptersConfig).toBe("/tmp/custom-adapters.json");

		const customCli = path.join(binDir, "explicit-cli.mjs");
		await fs.writeFile(
			customCli,
			"#!/usr/bin/env node\nprocess.stdout.write('ok\\n');\n",
			{ mode: 0o755 },
		);
		const explicitFile = path.join(workspaceDir, "my-adapters.json");
		await fs.writeFile(
			explicitFile,
			JSON.stringify({
				adapters: [
					{
						id: "explicit-flag-cli",
						label: "Explicit Flag CLI",
						command: customCli,
						args: [],
						stdinMode: "text",
						outputFormat: "text",
					},
				],
			}),
		);
		// Put a different adapter in stateDir/cli-adapters.json to verify explicit flag wins.
		await fs.writeFile(
			path.join(stateDir, "cli-adapters.json"),
			JSON.stringify({
				adapters: [
					{
						id: "state-dir-cli",
						label: "State Dir CLI",
						command: customCli,
						args: [],
						stdinMode: "text",
						outputFormat: "text",
					},
				],
			}),
		);

		handle = await createBridgeServer({
			host: "127.0.0.1",
			port: 0,
			stateDir,
			adaptersConfigPath: explicitFile,
			workspaceAllow: [workspaceDir],
		});
		const token = await pairAndGetToken(handle.port, handle.pairingCode);
		const res = await fetch(`http://127.0.0.1:${handle.port}/v1/adapters`, {
			headers: { Authorization: `Bearer ${token}` },
		});
		expect(res.status).toBe(200);
		const json = (await res.json()) as {
			adapters: Array<{ id: string; available: boolean }>;
		};
		expect(json.adapters).toEqual(
			expect.arrayContaining([
				expect.objectContaining({ id: "explicit-flag-cli", available: true }),
			]),
		);
		expect(json.adapters.some((a) => a.id === "state-dir-cli")).toBe(false);
	});

	it("[R7-M1] falls back to ~/.naia/adapters.json when neither adaptersConfigPath nor stateDir/cli-adapters.json exists", async () => {
		const fakeHome = await fs.mkdtemp(path.join(os.tmpdir(), "naia-bridge-home-"));
		try {
			const fallbackCli = path.join(binDir, "home-fallback-cli.mjs");
			await fs.writeFile(
				fallbackCli,
				"#!/usr/bin/env node\nprocess.stdout.write('ok\\n');\n",
				{ mode: 0o755 },
			);
			const naiaDir = path.join(fakeHome, ".naia");
			await fs.mkdir(naiaDir, { recursive: true });
			await fs.writeFile(
				path.join(naiaDir, "adapters.json"),
				JSON.stringify({
					adapters: [
						{
							id: "home-fallback-cli",
							label: "Home Fallback CLI",
							command: fallbackCli,
							args: [],
							stdinMode: "text",
							outputFormat: "text",
						},
					],
				}),
			);

			handle = await createBridgeServer({
				host: "127.0.0.1",
				port: 0,
				stateDir,
				workspaceAllow: [workspaceDir],
				env: { ...process.env, HOME: fakeHome },
			});
			const token = await pairAndGetToken(handle.port, handle.pairingCode);
			const res = await fetch(`http://127.0.0.1:${handle.port}/v1/adapters`, {
				headers: { Authorization: `Bearer ${token}` },
			});
			expect(res.status).toBe(200);
			const json = (await res.json()) as {
				adapters: Array<{ id: string; available: boolean }>;
			};
			expect(json.adapters).toEqual(
				expect.arrayContaining([
					expect.objectContaining({ id: "home-fallback-cli", available: true }),
				]),
			);
		} finally {
			await fs.rm(fakeHome, { recursive: true, force: true });
		}
	});

	it("codex buildInvocation does not combine mutually exclusive -s/--sandbox with --approve-for-me", () => {
		const registry = new CliAdapterRegistry();
		const codex = registry.get("codex");
		expect(codex).toBeDefined();

		const argvNoApprove = codex!.buildInvocation(
			{ autoApprove: false },
			{ allowAutoApprove: true },
		);
		expect(argvNoApprove).toContain("-s");
		expect(argvNoApprove).toContain("workspace-write");
		expect(argvNoApprove).not.toContain("--approve-for-me");

		const argvAutoApprove = codex!.buildInvocation(
			{ autoApprove: true },
			{ allowAutoApprove: true },
		);
		expect(argvAutoApprove).toContain("--approve-for-me");
		expect(argvAutoApprove).not.toContain("-s");
		expect(argvAutoApprove).not.toContain("--sandbox");
		expect(argvAutoApprove).not.toContain("workspace-write");
	});
});
