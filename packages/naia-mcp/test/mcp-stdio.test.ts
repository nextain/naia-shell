import { spawn } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import readline from "node:readline";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const BIN_PATH = path.resolve(__dirname, "..", "bin", "naia-mcp.mjs");

const tempDirs: string[] = [];

async function makeTempDir(): Promise<string> {
	const dir = await fs.mkdtemp(path.join(os.tmpdir(), "naia-mcp-stdio-"));
	tempDirs.push(dir);
	return dir;
}

afterEach(async () => {
	while (tempDirs.length > 0) {
		const dir = tempDirs.pop();
		if (dir) {
			await fs.rm(dir, { recursive: true, force: true });
		}
	}
});

interface RpcResponse {
	jsonrpc: "2.0";
	id: number | string | null;
	result?: Record<string, unknown>;
	error?: { code: number; message: string };
}

class McpTestClient {
	private readonly proc: ReturnType<typeof spawn>;
	private readonly pending = new Map<number | string, (res: RpcResponse) => void>();
	private nextId = 1;
	readonly exitPromise: Promise<number | null>;

	constructor(args: string[]) {
		this.proc = spawn(process.execPath, [BIN_PATH, ...args], {
			stdio: ["pipe", "pipe", "pipe"],
		});

		const rl = readline.createInterface({ input: this.proc.stdout! });
		rl.on("line", (line) => {
			const trimmed = line.trim();
			if (!trimmed) return;
			const msg = JSON.parse(trimmed) as RpcResponse;
			if (msg.id !== null && msg.id !== undefined) {
				const resolver = this.pending.get(msg.id);
				if (resolver) {
					this.pending.delete(msg.id);
					resolver(msg);
				}
			}
		});

		this.exitPromise = new Promise((resolve) => {
			this.proc.on("exit", (code) => resolve(code));
		});
	}

	request(method: string, params?: Record<string, unknown>): Promise<RpcResponse> {
		const id = this.nextId++;
		return new Promise((resolve, reject) => {
			const timer = setTimeout(() => {
				this.pending.delete(id);
				reject(new Error(`RPC timeout for ${method}`));
			}, 5000);
			this.pending.set(id, (res) => {
				clearTimeout(timer);
				resolve(res);
			});
			const payload = JSON.stringify({ jsonrpc: "2.0", id, method, params });
			this.proc.stdin!.write(`${payload}\n`);
		});
	}

	notify(method: string, params?: Record<string, unknown>): void {
		const payload = JSON.stringify({ jsonrpc: "2.0", method, params });
		this.proc.stdin!.write(`${payload}\n`);
	}

	async closeAndWaitExit(): Promise<number | null> {
		this.proc.stdin!.end();
		return this.exitPromise;
	}
}

describe("naia-mcp real stdio process", () => {
	it("handles initialize, tools/list (8 tools), memory persistence across restart, skill_ax_* CRUD, and clean EOF exit", async () => {
		const root = await makeTempDir();
		const stateDir = path.join(root, "state");
		const wsDir = path.join(root, "ws");
		await fs.mkdir(wsDir, { recursive: true });
		await fs.writeFile(
			path.join(wsDir, "readme.md"),
			"# Project Notes\n\nStdio MCP integration test document.\n",
			"utf8",
		);

		const args = [
			"--state-dir",
			stateDir,
			"--workspace-allow",
			wsDir,
			"--default-namespace",
			"org:nextain",
		];

		// Process 1: initialize -> tools/list -> memory_save -> skill_ax_work_upsert -> EOF
		const client1 = new McpTestClient(args);
		const initRes = await client1.request("initialize", {
			protocolVersion: "2024-11-05",
			capabilities: {},
			clientInfo: { name: "test-client", version: "1.0.0" },
		});
		expect(initRes.error).toBeUndefined();
		expect(initRes.result?.serverInfo).toEqual({ name: "naia-mcp", version: "0.2.0-dev.5" });
		client1.notify("notifications/initialized");

		const pingRes = await client1.request("ping");
		expect(pingRes.result).toEqual({});

		const listRes = await client1.request("tools/list");
		const tools = (listRes.result?.tools as Array<{ name: string }>) ?? [];
		const toolNames = tools.map((t) => t.name).sort();
		expect(toolNames).toEqual([
			"kb_compile",
			"kb_search",
			"memory_save",
			"memory_search",
			"skill_ax_schedule_list",
			"skill_ax_schedule_upsert",
			"skill_ax_work_list",
			"skill_ax_work_upsert",
		]);

		const saveRes = await client1.request("tools/call", {
			name: "memory_save",
			arguments: {
				content: "Remember: stdio MCP server persists org memory across restarts",
				namespace: "org:nextain",
			},
		});
		expect(saveRes.result?.isError).toBe(false);

		const workUpsertRes = await client1.request("tools/call", {
			name: "skill_ax_work_upsert",
			arguments: {
				id: "work-1",
				title: "Ship Phase 2b MCP",
				status: "in_progress",
			},
		});
		expect(workUpsertRes.result?.isError).toBe(false);

		const unknownRes = await client1.request("nonexistent/method");
		expect(unknownRes.error?.code).toBe(-32601);

		const exitCode1 = await client1.closeAndWaitExit();
		expect(exitCode1).toBe(0);

		// Process 2 (fresh restart): recall memory & list AX work & search KB
		const client2 = new McpTestClient(args);
		await client2.request("initialize", { protocolVersion: "2025-03-26" });

		const searchRes = await client2.request("tools/call", {
			name: "memory_search",
			arguments: {
				query: "persists org memory",
				namespace: "org:nextain",
			},
		});
		expect(searchRes.result?.isError).toBe(false);
		const searchContent = (searchRes.result?.content as Array<{ text: string }>)[0].text;
		expect(searchContent).toContain("persists org memory across restarts");

		const workListRes = await client2.request("tools/call", {
			name: "skill_ax_work_list",
			arguments: {},
		});
		expect(workListRes.result?.isError).toBe(false);
		const workListText = (workListRes.result?.content as Array<{ text: string }>)[0].text;
		expect(workListText).toContain("Ship Phase 2b MCP");

		const kbRes = await client2.request("tools/call", {
			name: "kb_search",
			arguments: { query: "Stdio MCP integration" },
		});
		expect(kbRes.result?.isError).toBe(false);
		const kbText = (kbRes.result?.content as Array<{ text: string }>)[0].text;
		expect(kbText).toContain("readme.md");

		const exitCode2 = await client2.closeAndWaitExit();
		expect(exitCode2).toBe(0);
	});
});
