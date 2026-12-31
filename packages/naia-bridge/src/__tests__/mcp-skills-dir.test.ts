import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { ExecutionManager, resolveWorkspaceSkillDirs } from "../adapters.js";

const tempDirs: string[] = [];

async function makeTempDir(prefix = "naia-bridge-skills-"): Promise<string> {
	const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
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

describe("resolveWorkspaceSkillDirs", () => {
	it("discovers <ws>/.agents/skills, skips workspaces without it, and deduplicates roots", async () => {
		const root = await makeTempDir();
		const wsWithSkills = path.join(root, "ws-with-skills");
		const wsWithoutSkills = path.join(root, "ws-without-skills");
		const missingWs = path.join(root, "ws-missing");
		const skillsDir = path.join(wsWithSkills, ".agents", "skills");

		await fs.mkdir(skillsDir, { recursive: true });
		await fs.mkdir(wsWithoutSkills, { recursive: true });

		const skillsReal = await fs.realpath(skillsDir);
		const resolved = await resolveWorkspaceSkillDirs(
			[wsWithSkills, wsWithoutSkills, missingWs, wsWithSkills],
			[skillsDir],
		);

		expect(resolved).toEqual([skillsReal]);
	});

	it("rejects symlinked .agents/skills pointing outside workspaceAllow", async () => {
		const root = await makeTempDir();
		const wsDir = path.join(root, "ws-symlink-escape");
		const outsideDir = path.join(root, "outside-skills");

		await fs.mkdir(path.join(wsDir, ".agents"), { recursive: true });
		await fs.mkdir(outsideDir, { recursive: true });
		await fs.symlink(outsideDir, path.join(wsDir, ".agents", "skills"));

		const resolved = await resolveWorkspaceSkillDirs([wsDir]);
		expect(resolved).toEqual([]);
	});

	it("rejects blocked path segments (data-private, .ssh, keys) in workspace and extra skill dirs", async () => {
		const root = await makeTempDir();
		const blockedWs = path.join(root, "data-private", "ws");
		const blockedExtra1 = path.join(root, "data-private", "extra-skills");
		const blockedExtra2 = path.join(root, ".ssh", "skills");
		const blockedExtra3 = path.join(root, "keys", "skills");
		const validExtra = path.join(root, "valid-extra-skills");

		await fs.mkdir(path.join(blockedWs, ".agents", "skills"), { recursive: true });
		await fs.mkdir(blockedExtra1, { recursive: true });
		await fs.mkdir(blockedExtra2, { recursive: true });
		await fs.mkdir(blockedExtra3, { recursive: true });
		await fs.mkdir(validExtra, { recursive: true });

		const validReal = await fs.realpath(validExtra);
		const resolved = await resolveWorkspaceSkillDirs(
			[blockedWs],
			[blockedExtra1, blockedExtra2, blockedExtra3, validExtra],
		);
		expect(resolved).toEqual([validReal]);
	});
});

describe("ExecutionManager --skills-dir auto-forwarding", () => {
	it("passes --skills-dir for resolved workspace and extra skill dirs to codex and claude MCP configs", async () => {
		const root = await makeTempDir();
		const wsDir = path.join(root, "workspace");
		const wsSkillsDir = path.join(wsDir, ".agents", "skills");
		const extraSkillsDir = path.join(root, "extra-skills");
		const binDir = path.join(root, "bin");
		await fs.mkdir(wsSkillsDir, { recursive: true });
		await fs.mkdir(extraSkillsDir, { recursive: true });
		await fs.mkdir(binDir, { recursive: true });

		const wsSkillsReal = await fs.realpath(wsSkillsDir);
		const extraSkillsReal = await fs.realpath(extraSkillsDir);

		// Mock codex CLI: prints argv as JSONL agent_message
		const mockCodex = path.join(binDir, "mock-codex.mjs");
		await fs.writeFile(
			mockCodex,
			`#!/usr/bin/env node
process.stdin.resume();
process.stdin.on("end", () => {
  const frame = {
    type: "item.completed",
    item: { id: "msg-1", type: "agent_message", text: JSON.stringify({ argv: process.argv.slice(2) }) }
  };
  process.stdout.write(JSON.stringify(frame) + "\\n");
});
`,
			{ mode: 0o755 },
		);

		// Mock claude CLI: reads --mcp-config JSON file and emits it in assistant stream-json frame
		const mockClaude = path.join(binDir, "mock-claude.mjs");
		await fs.writeFile(
			mockClaude,
			`#!/usr/bin/env node
import fs from "node:fs";
process.stdin.resume();
process.stdin.on("end", () => {
  const args = process.argv.slice(2);
  const idx = args.indexOf("--mcp-config");
  const cfg = idx >= 0 && args[idx + 1] ? JSON.parse(fs.readFileSync(args[idx + 1], "utf8")) : null;
  const frame = {
    type: "assistant",
    message: { content: [{ type: "text", text: JSON.stringify({ cfg }) }] }
  };
  process.stdout.write(JSON.stringify(frame) + "\\n");
  process.stdout.write(JSON.stringify({ type: "result", subtype: "success" }) + "\\n");
});
`,
			{ mode: 0o755 },
		);

		const mgr = new ExecutionManager({
			workspaceAllow: [wsDir],
			mcpEntrypoint: "/tmp/fake-naia-mcp.mjs",
			mcpSkillDirs: [extraSkillsDir],
			resolveCliBin: (id) => {
				if (id === "codex") return mockCodex;
				if (id === "claude") return mockClaude;
				return null;
			},
		});

		// 1. Verify codex receives --skills-dir in MCP server args
		let codexOut = "";
		let codexErr: string | null = null;
		await mgr.runChatTurn(
			{ requestId: "r-codex-skills", adapter: "codex", prompt: "probe" },
			{
				onDelta: (t) => {
					codexOut += t;
				},
				onDone: () => {},
				onError: (c) => {
					codexErr = c;
				},
			},
		);
		expect(codexErr).toBeNull();
		const codexParsed = JSON.parse(codexOut.trim()) as { argv: string[] };
		const codexArgvJoined = codexParsed.argv.join(" ");
		expect(codexArgvJoined).toContain("--skills-dir");
		expect(codexArgvJoined).toContain(wsSkillsReal);
		expect(codexArgvJoined).toContain(extraSkillsReal);

		// 2. Verify claude receives --skills-dir in generated mcpServers.naia.args
		let claudeOut = "";
		let claudeErr: string | null = null;
		await mgr.runChatTurn(
			{ requestId: "r-claude-skills", adapter: "claude", prompt: "probe" },
			{
				onDelta: (t) => {
					claudeOut += t;
				},
				onDone: () => {},
				onError: (c) => {
					claudeErr = c;
				},
			},
		);
		expect(claudeErr).toBeNull();
		const claudeParsed = JSON.parse(claudeOut.trim()) as {
			cfg: { mcpServers: { naia: { args: string[] } } };
		};
		const naiaArgs = claudeParsed.cfg.mcpServers.naia.args;
		const wsFlagIdx = naiaArgs.indexOf("--skills-dir");
		expect(wsFlagIdx).toBeGreaterThan(-1);
		expect(naiaArgs[wsFlagIdx + 1]).toBe(wsSkillsReal);
		const extraFlagIdx = naiaArgs.indexOf("--skills-dir", wsFlagIdx + 2);
		expect(extraFlagIdx).toBeGreaterThan(-1);
		expect(naiaArgs[extraFlagIdx + 1]).toBe(extraSkillsReal);
	});
});
