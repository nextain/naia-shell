/**
 * Item 3 follow-up (review findings #2 [구조]): with --allow-browser the
 * claude CLI invocation must let `mcp__naia__browser_open` through Claude's
 * own `-p` permission flow (single bridge approval gate stays inside
 * naia-mcp) and must tell the model to prefer `browser_open` over a Bash
 * headless-Chrome workaround. With the flag off both must be absent.
 */
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { CliAdapterRegistry } from "../src/adapter-registry.js";
import { createBridgeServer } from "../src/server.js";

type BridgeHandle = Awaited<ReturnType<typeof createBridgeServer>>;

const BROWSER_TOOL = "mcp__naia__browser_open";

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
		await fs.rm(stateDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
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

async function captureClaudeArgv(allowBrowser: boolean): Promise<string[]> {
	stateDir = await fs.mkdtemp(path.join(os.tmpdir(), "naia-bridge-claudebrowser-"));
	const workspaceDir = path.join(stateDir, "workspace");
	await fs.mkdir(workspaceDir, { recursive: true, mode: 0o700 });
	const argvOutPath = path.join(stateDir, "argv.json");
	const fakeClaude = path.join(stateDir, "fake-claude.mjs");
	await fs.writeFile(
		fakeClaude,
		`#!/usr/bin/env node
import fs from "node:fs";
fs.writeFileSync(${JSON.stringify(argvOutPath)}, JSON.stringify(process.argv.slice(2)));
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
		allowExec: false,
		allowBrowser,
		resolveCliBin: (id) => (id === "claude" ? fakeClaude : null),
	});
	const token = await pairAndGetToken(handle.port, handle.pairingCode);
	const requestId = `req-browser-invoke-${allowBrowser ? "on" : "off"}`;
	const streamRes = await fetch(`http://127.0.0.1:${handle.port}/v1/chat/stream`, {
		method: "POST",
		headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
		body: JSON.stringify({ requestId, adapter: "claude", prompt: "show the homepage" }),
	});
	expect(streamRes.status).toBe(200);
	streamReader = streamRes.body!.getReader();
	void (async () => {
		for (;;) {
			const { done } = await streamReader!.read();
			if (done) break;
		}
	})().catch(() => {});
	for (let i = 0; i < 50; i++) {
		try {
			const argv = JSON.parse(await fs.readFile(argvOutPath, "utf8")) as string[];
			if (argv.length > 0) return argv;
		} catch {
			// not written yet
		}
		await new Promise((r) => setTimeout(r, 100));
	}
	throw new Error("fake claude argv never appeared");
}

describe("claude --allow-browser invocation (review #2 [구조])", () => {
	it("unit: passes --allowedTools mcp__naia__browser_open when allowBrowser is on", () => {
		const registry = new CliAdapterRegistry();
		const claude = registry.get("claude");
		expect(claude).toBeDefined();
		const argv = claude!.buildInvocation({}, { allowBrowser: true });
		const toolIdx = argv.indexOf("--allowedTools");
		expect(toolIdx).toBeGreaterThanOrEqual(0);
		expect(argv[toolIdx + 1]).toBe(BROWSER_TOOL);
	});

	it("unit: adds --append-system-prompt browser guidance when allowBrowser is on", () => {
		const registry = new CliAdapterRegistry();
		const claude = registry.get("claude");
		expect(claude).toBeDefined();
		const argv = claude!.buildInvocation({}, { allowBrowser: true });
		const promptIdx = argv.indexOf("--append-system-prompt");
		expect(promptIdx).toBeGreaterThanOrEqual(0);
		expect(argv[promptIdx + 1] ?? "").toContain("browser_open");
	});

	it("unit: omits both flags when allowBrowser is off", () => {
		const registry = new CliAdapterRegistry();
		const claude = registry.get("claude");
		expect(claude).toBeDefined();
		for (const opts of [{}, { allowBrowser: false }] as const) {
			const argv = claude!.buildInvocation({}, opts);
			expect(argv).not.toContain("--allowedTools");
			expect(argv).not.toContain("--append-system-prompt");
		}
	});

	it("e2e: claude turn argv carries the flags only with --allow-browser", async () => {
		const onArgv = await captureClaudeArgv(true);
		expect(onArgv).toContain("--allowedTools");
		expect(onArgv).toContain(BROWSER_TOOL);
		expect(onArgv).toContain("--append-system-prompt");
		const promptText = onArgv[onArgv.indexOf("--append-system-prompt") + 1] ?? "";
		expect(promptText).toContain("browser_open");
	}, 60_000);

	it("e2e: claude turn argv omits the flags with --allow-browser off", async () => {
		const offArgv = await captureClaudeArgv(false);
		expect(offArgv).not.toContain("--allowedTools");
		expect(offArgv).not.toContain(BROWSER_TOOL);
		expect(offArgv).not.toContain("--append-system-prompt");
	}, 60_000);
});
