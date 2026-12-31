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
	it("handles initialize (0.3.0), tools/list (12 tools), memory CRUD, skills, resources, and clean EOF exit", async () => {
		const root = await makeTempDir();
		const stateDir = path.join(root, "state");
		const wsDir = path.join(root, "ws");
		const officialSkillsDir = path.join(root, "skills-official");
		const externalSkillsDir = path.join(root, "skills-external");
		await fs.mkdir(wsDir, { recursive: true });
		await fs.mkdir(path.join(officialSkillsDir, "release-notes"), { recursive: true });
		await fs.mkdir(path.join(externalSkillsDir, "ext-helper"), { recursive: true });
		await fs.writeFile(
			path.join(wsDir, "readme.md"),
			"# Project Notes\n\nStdio MCP integration test document.\n",
			"utf8",
		);
		await fs.writeFile(
			path.join(officialSkillsDir, "release-notes", "SKILL.md"),
			[
				"---",
				"name: Release Notes",
				"description: Draft concise release summaries",
				"triggers: [changelog, release]",
				"tags: [docs, release]",
				"---",
				"# Release Notes",
				"Use bullet points for user-facing changes.",
			].join("\n"),
			"utf8",
		);
		await fs.writeFile(
			path.join(externalSkillsDir, "ext-helper", "SKILL.md"),
			[
				"---",
				"name: External Helper",
				"description: Third-party helper skill",
				"triggers: [external]",
				"---",
				"# External Helper",
				"External body instructions.",
			].join("\n"),
			"utf8",
		);

		const args = [
			"--state-dir",
			stateDir,
			"--workspace-allow",
			wsDir,
			"--official-skill-dir",
			officialSkillsDir,
			"--external-skill-dir",
			externalSkillsDir,
			"--default-namespace",
			"org:nextain",
		];

		// Process 1: initialize -> tools/list -> memory_save -> skill_ax_work_upsert -> skills/resources -> EOF
		const client1 = new McpTestClient(args);
		const initRes = await client1.request("initialize", {
			protocolVersion: "2024-11-05",
			capabilities: {},
			clientInfo: { name: "test-client", version: "1.0.0" },
		});
		expect(initRes.error).toBeUndefined();
		expect(initRes.result?.serverInfo).toEqual({ name: "naia-mcp", version: "0.3.0" });
		expect(initRes.result?.capabilities).toEqual({ tools: {}, resources: {} });
		client1.notify("notifications/initialized");

		const pingRes = await client1.request("ping");
		expect(pingRes.result).toEqual({});

		const listRes = await client1.request("tools/list");
		const tools = (listRes.result?.tools as Array<{ name: string }>) ?? [];
		const toolNames = tools.map((t) => t.name).sort();
		expect(toolNames).toEqual([
			"kb_compile",
			"kb_read_doc",
			"kb_search",
			"memory_delete",
			"memory_save",
			"memory_search",
			"skill_ax_schedule_list",
			"skill_ax_schedule_upsert",
			"skill_ax_work_list",
			"skill_ax_work_upsert",
			"skill_load",
			"skill_search",
		]);

		const saveRes = await client1.request("tools/call", {
			name: "memory_save",
			arguments: {
				id: "mem-keep",
				content: "Remember: stdio MCP server persists org memory across restarts",
				namespace: "org:nextain",
			},
		});
		expect(saveRes.result?.isError).toBe(false);

		const saveTempRes = await client1.request("tools/call", {
			name: "memory_save",
			arguments: {
				id: "mem-temp",
				content: "Temporary entry to be deleted",
				namespace: "org:nextain",
			},
		});
		expect(saveTempRes.result?.isError).toBe(false);

		const deleteRes = await client1.request("tools/call", {
			name: "memory_delete",
			arguments: {
				id: "mem-temp",
				namespace: "org:nextain",
			},
		});
		expect(deleteRes.result?.isError).toBe(false);
		const deletePayload = JSON.parse(
			(deleteRes.result?.content as Array<{ text: string }>)[0].text,
		) as { deleted: boolean; remaining: number };
		expect(deletePayload.deleted).toBe(true);
		expect(deletePayload.remaining).toBe(1);

		const skillSearchRes = await client1.request("tools/call", {
			name: "skill_search",
			arguments: { query: "release changelog" },
		});
		expect(skillSearchRes.result?.isError).toBe(false);
		const skillSearchPayload = JSON.parse(
			(skillSearchRes.result?.content as Array<{ text: string }>)[0].text,
		) as { results: Array<{ entry: { id: string } }> };
		expect(skillSearchPayload.results[0]?.entry.id).toBe("release-notes");

		const skillLoadBlocked = await client1.request("tools/call", {
			name: "skill_load",
			arguments: { id: "ext-helper" },
		});
		expect(skillLoadBlocked.result?.isError).toBe(false);
		const blockedPayload = JSON.parse(
			(skillLoadBlocked.result?.content as Array<{ text: string }>)[0].text,
		) as { ok: boolean; blocked: boolean; reason: string };
		expect(blockedPayload.ok).toBe(false);
		expect(blockedPayload.blocked).toBe(true);
		expect(blockedPayload.reason).toBe("external_skill_requires_approval");

		const skillLoadOfficial = await client1.request("tools/call", {
			name: "skill_load",
			arguments: { id: "release-notes" },
		});
		expect(skillLoadOfficial.result?.isError).toBe(false);
		const officialPayload = JSON.parse(
			(skillLoadOfficial.result?.content as Array<{ text: string }>)[0].text,
		) as { ok: boolean; content: string };
		expect(officialPayload.ok).toBe(true);
		expect(officialPayload.content).toContain("Use bullet points");

		const resList = await client1.request("resources/list");
		const resUris = ((resList.result?.resources as Array<{ uri: string }>) ?? []).map((r) => r.uri);
		expect(resUris).toContain("naia://memory/org:nextain");
		expect(resUris).toContain("naia://skills/index");
		expect(resUris).toContain("naia://kb/0/readme.md");

		const readKbRes = await client1.request("resources/read", {
			uri: "naia://kb/0/readme.md",
		});
		expect(readKbRes.error).toBeUndefined();
		const kbContents = readKbRes.result?.contents as Array<{ text: string }>;
		expect(kbContents[0]?.text).toContain("Stdio MCP integration test document.");

		const badRes = await client1.request("resources/read", {
			uri: "naia://kb/0/../secret.md",
		});
		expect(badRes.error?.code).toBe(-32602);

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
		expect(searchContent).not.toContain("Temporary entry to be deleted");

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

	it("supports --skills-dir CLI alias, snake_case tool arguments, and naia://skills/<id> resource reads", async () => {
		const root = await makeTempDir();
		const stateDir = path.join(root, "state");
		const wsSkillsDir = path.join(root, "ws-skills");
		const extSkillsDir = path.join(root, "ext-skills");
		await fs.mkdir(path.join(wsSkillsDir, "auto-guide"), { recursive: true });
		await fs.mkdir(path.join(wsSkillsDir, "manual-ops"), { recursive: true });
		await fs.mkdir(path.join(wsSkillsDir, "manual-inline-comment"), { recursive: true });
		await fs.mkdir(path.join(extSkillsDir, "ext-plugin"), { recursive: true });

		await fs.writeFile(
			path.join(wsSkillsDir, "auto-guide", "SKILL.md"),
			[
				"---",
				"name: Auto Guide",
				"description: Automated workspace guide",
				"triggers: [guide]",
				"---",
				"# Auto Guide",
				"Auto guide markdown body.",
			].join("\n"),
			"utf8",
		);
		await fs.writeFile(
			path.join(wsSkillsDir, "manual-ops", "SKILL.md"),
			[
				"---",
				"name: Manual Ops",
				"description: Manual-only operations runbook",
				"disable-model-invocation: true",
				"triggers: [ops]",
				"---",
				"# Manual Ops",
				"SECRET_MANUAL_RUNBOOK_BODY",
			].join("\n"),
			"utf8",
		);
		await fs.writeFile(
			path.join(wsSkillsDir, "manual-inline-comment", "SKILL.md"),
			[
				"---",
				"name: manual-inline-comment",
				"disable-model-invocation: true # manual only",
				"---",
				"RESTRICTED_MANUAL_ONLY_BODY_PARAGRAPH",
			].join("\n"),
			"utf8",
		);
		await fs.writeFile(
			path.join(extSkillsDir, "ext-plugin", "SKILL.md"),
			[
				"---",
				"name: External Plugin",
				"description: Untrusted plugin",
				"triggers: [plugin]",
				"---",
				"# External Plugin",
				"SECRET_EXTERNAL_PLUGIN_BODY",
			].join("\n"),
			"utf8",
		);

		const client = new McpTestClient([
			"--state-dir",
			stateDir,
			"--skills-dir",
			wsSkillsDir,
			"--external-skill-dir",
			extSkillsDir,
		]);

		await client.request("initialize", { protocolVersion: "2024-11-05" });

		// snake_case skill_search: top_k & trust_levels ("internal-signed" -> "workspace")
		const searchRes = await client.request("tools/call", {
			name: "skill_search",
			arguments: {
				query: "guide",
				top_k: 1,
				trust_levels: ["internal-signed"],
			},
		});
		expect(searchRes.result?.isError).toBe(false);
		const searchPayload = JSON.parse(
			(searchRes.result?.content as Array<{ text: string }>)[0].text,
		) as {
			results: Array<{
				entry: {
					id: string;
					trustLevel: string;
					executionPolicy: string;
					sha256: string | null;
				};
			}>;
		};
		expect(searchPayload.results.length).toBe(1);
		expect(searchPayload.results[0].entry.id).toBe("auto-guide");
		expect(searchPayload.results[0].entry.trustLevel).toBe("workspace");
		expect(searchPayload.results[0].entry.executionPolicy).toBe("auto_allowed");
		expect(searchPayload.results[0].entry.sha256).toMatch(/^[0-9a-f]{64}$/);
		const autoGuideSha = searchPayload.results[0].entry.sha256!;

		// snake_case skill_load with expected_sha256
		const loadAuto = await client.request("tools/call", {
			name: "skill_load",
			arguments: {
				skill_id: "auto-guide",
				expected_sha256: autoGuideSha,
			},
		});
		expect(loadAuto.result?.isError).toBe(false);
		const loadAutoPayload = JSON.parse(
			(loadAuto.result?.content as Array<{ text: string }>)[0].text,
		) as { ok: boolean; content: string };
		expect(loadAutoPayload.ok).toBe(true);
		expect(loadAutoPayload.content).toContain("Auto guide markdown body.");

		// snake_case skill_load blocked then approved with allow_manual_only
		const loadManualBlocked = await client.request("tools/call", {
			name: "skill_load",
			arguments: { skill_id: "manual-ops" },
		});
		expect(loadManualBlocked.result?.isError).toBe(false);
		const manualBlockedPayload = JSON.parse(
			(loadManualBlocked.result?.content as Array<{ text: string }>)[0].text,
		) as { ok: boolean; blocked: boolean; reason: string };
		expect(manualBlockedPayload.ok).toBe(false);
		expect(manualBlockedPayload.blocked).toBe(true);
		expect(manualBlockedPayload.reason).toBe("disable_model_invocation");

		const loadManualAllowed = await client.request("tools/call", {
			name: "skill_load",
			arguments: { skill_id: "manual-ops", allow_manual_only: true },
		});
		expect(loadManualAllowed.result?.isError).toBe(false);
		const manualAllowedPayload = JSON.parse(
			(loadManualAllowed.result?.content as Array<{ text: string }>)[0].text,
		) as { ok: boolean; content: string };
		expect(manualAllowedPayload.ok).toBe(true);
		expect(manualAllowedPayload.content).toContain("SECRET_MANUAL_RUNBOOK_BODY");

		// resources/read: naia://skills/<id> auto-allowed -> text/markdown
		const readAutoRes = await client.request("resources/read", {
			uri: "naia://skills/auto-guide",
		});
		expect(readAutoRes.error).toBeUndefined();
		const autoContents = readAutoRes.result?.contents as Array<{
			uri: string;
			mimeType: string;
			text: string;
		}>;
		expect(autoContents[0]?.mimeType).toBe("text/markdown");
		expect(autoContents[0]?.text).toContain("Auto guide markdown body.");

		// resources/read: naia://skills/<id> manual-only -> JSON preview only, ZERO body content
		const readManualRes = await client.request("resources/read", {
			uri: "naia://skills/manual-ops",
		});
		expect(readManualRes.error).toBeUndefined();
		const manualContents = readManualRes.result?.contents as Array<{
			uri: string;
			mimeType: string;
			text: string;
		}>;
		expect(manualContents[0]?.mimeType).toBe("application/json");
		expect(manualContents[0]?.text).not.toContain("SECRET_MANUAL_RUNBOOK_BODY");
		const manualPreview = JSON.parse(manualContents[0].text) as {
			blocked: boolean;
			reason: string;
			entry: { id: string; disableModelInvocation: boolean };
		};
		expect(manualPreview.blocked).toBe(true);
		expect(manualPreview.reason).toBe("disable_model_invocation");
		expect(manualPreview.entry.id).toBe("manual-ops");
		expect(manualPreview.entry.disableModelInvocation).toBe(true);

		// resources/read: naia://skills/<manual-inline-comment> with inline comment & no frontmatter description -> ZERO body leak
		const readManualInlineRes = await client.request("resources/read", {
			uri: "naia://skills/manual-inline-comment",
		});
		expect(readManualInlineRes.error).toBeUndefined();
		const manualInlineContents = readManualInlineRes.result?.contents as Array<{
			uri: string;
			mimeType: string;
			text: string;
		}>;
		expect(manualInlineContents[0]?.mimeType).toBe("application/json");
		expect(manualInlineContents[0]?.text).not.toContain("RESTRICTED_MANUAL_ONLY_BODY_PARAGRAPH");
		const manualInlinePreview = JSON.parse(manualInlineContents[0].text) as {
			blocked: boolean;
			reason: string;
			entry: { id: string; description: string; disableModelInvocation: boolean };
		};
		expect(manualInlinePreview.blocked).toBe(true);
		expect(manualInlinePreview.reason).toBe("disable_model_invocation");
		expect(manualInlinePreview.entry.id).toBe("manual-inline-comment");
		expect(manualInlinePreview.entry.description).toBe("");
		expect(manualInlinePreview.entry.disableModelInvocation).toBe(true);

		// resources/read: naia://skills/<id> external -> JSON preview only, ZERO body content
		const readExtRes = await client.request("resources/read", {
			uri: "naia://skills/ext-plugin",
		});
		expect(readExtRes.error).toBeUndefined();
		const extContents = readExtRes.result?.contents as Array<{
			uri: string;
			mimeType: string;
			text: string;
		}>;
		expect(extContents[0]?.mimeType).toBe("application/json");
		expect(extContents[0]?.text).not.toContain("SECRET_EXTERNAL_PLUGIN_BODY");
		const extPreview = JSON.parse(extContents[0].text) as {
			blocked: boolean;
			reason: string;
			entry: { id: string; sha256: string | null };
		};
		expect(extPreview.blocked).toBe(true);
		expect(extPreview.reason).toBe("external_skill_requires_approval");
		expect(extPreview.entry.sha256).toBeNull();

		// resources/read: missing skill id -> JSON-RPC -32602
		const readMissingRes = await client.request("resources/read", {
			uri: "naia://skills/does-not-exist",
		});
		expect(readMissingRes.error?.code).toBe(-32602);

		const exitCode = await client.closeAndWaitExit();
		expect(exitCode).toBe(0);
	});
});
