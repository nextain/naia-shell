// The manifest is the source for native code generation and CI checkouts.
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const ROOT = resolve(__dirname, "..", "..");
const pairing = JSON.parse(
  readFileSync(resolve(ROOT, "packages", "shell", "agent-pairing.json"), "utf8"),
) as {
  agentCommit: string;
  webAgentCommit: string;
  protoSha256: string;
  memoryCommit: string;
  memoryVersion: string;
};
const buildRs = readFileSync(resolve(ROOT, "packages", "shell", "src-tauri", "build.rs"), "utf8");

function activeWorkflowLines(source: string): string[] {
  return source
    .split(/\r?\n/)
    .filter((line) => !/^\s*#/.test(line))
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
}

function stripJsComments(source: string): string {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .split(/\r?\n/)
    .filter((line) => !/^\s*\/\//.test(line))
    .join("\n");
}

function countActiveFetchCheckoutPairs(
  lines: string[],
  fetchLine: string,
  checkoutLine: string,
): number {
  let pairs = 0;
  for (let i = 0; i < lines.length; i += 1) {
    if (lines[i] === fetchLine) {
      expect(lines[i + 1]).toBe(checkoutLine);
      pairs += 1;
    }
  }
  return pairs;
}

const AGENT_FETCH_CMD =
  'git -C ../naia-agent fetch --depth 1 origin "$(node -p \'require("./packages/shell/agent-pairing.json").agentCommit\')"';
const AGENT_CHECKOUT_CMD = "git -C ../naia-agent checkout --detach FETCH_HEAD";
const WEB_AGENT_FETCH_CMD =
  'git -C ../naia-agent-web fetch --depth 1 origin "$(node -p \'require("./packages/shell/agent-pairing.json").webAgentCommit\')"';
const WEB_AGENT_CHECKOUT_CMD = "git -C ../naia-agent-web checkout --detach FETCH_HEAD";

describe("페어링 핀이 두 곳에서 갈라지지 않는다", () => {
  it("Rust reads both pins from the manifest", () => {
    expect(buildRs).toContain('join("../agent-pairing.json")');
    expect(buildRs).toContain('manifest["agentCommit"]');
    expect(buildRs).toContain('manifest["protoSha256"]');
    expect(buildRs).toContain('agent_commit != required_agent_commit');
    expect(buildRs).toContain('proto_sha256 != required_proto_sha256');
  });

  it("CI actively fetches and checks out pinned agent and webAgent commits from the manifest", () => {
    const wf = readFileSync(resolve(ROOT, ".github", "workflows", "build-installers.yml"), "utf8");
    const lines = activeWorkflowLines(wf);
    expect(countActiveFetchCheckoutPairs(lines, AGENT_FETCH_CMD, AGENT_CHECKOUT_CMD)).toBe(3);
    expect(countActiveFetchCheckoutPairs(lines, WEB_AGENT_FETCH_CMD, WEB_AGENT_CHECKOUT_CMD)).toBe(3);
  });

  it("핀이 실제 커밋 해시 형태이며 desktop·web agent 핀이 단일 원천으로 일치한다", () => {
    expect(pairing.agentCommit).toMatch(/^[0-9a-f]{40}$/);
    expect(pairing.webAgentCommit).toMatch(/^[0-9a-f]{40}$/);
    expect(pairing.agentCommit).toBe(pairing.webAgentCommit);
    expect(pairing.protoSha256).toMatch(/^[0-9a-f]{64}$/);
    expect(pairing.memoryCommit).toMatch(/^[0-9a-f]{40}$/);
    expect(pairing.memoryVersion).toMatch(/^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$/);
  });

  it("self-trust CI also actively checks out the paired agent", () => {
    const workflow = readFileSync(resolve(ROOT, ".github", "workflows", "self-trust-gates.yml"), "utf8");
    const lines = activeWorkflowLines(workflow);
    expect(countActiveFetchCheckoutPairs(lines, AGENT_FETCH_CMD, AGENT_CHECKOUT_CMD)).toBe(1);
  });

  it("memory 핀이 manifest에서 읽혀 staging의 commit·clean·package gate와 CI 빌드에 연결된다", () => {
    const pairingModule = stripJsComments(
      readFileSync(resolve(ROOT, "packages", "shell", "scripts", "agent-pairing.mjs"), "utf8"),
    );
    expect(pairingModule).toContain('resolve(shellDir, "agent-pairing.json")');
    expect(pairingModule).toContain("export const REQUIRED_MEMORY_COMMIT = manifest.memoryCommit;");
    expect(pairingModule).toContain("export const REQUIRED_MEMORY_VERSION = manifest.memoryVersion;");

    const stage = stripJsComments(
      readFileSync(resolve(ROOT, "packages", "shell", "scripts", "stage-agent.mjs"), "utf8"),
    );
    expect(stage).toContain('from "./agent-pairing.mjs"');
    expect(stage).toContain("REQUIRED_MEMORY_COMMIT");
    expect(stage).toContain("REQUIRED_MEMORY_VERSION");
    expect(stage).toContain("validateMemoryCheckout");
    expect(stage).toContain('assertPairedMemoryCheckout("before build")');
    expect(stage).toContain('assertPairedMemoryCheckout("after install/build")');

    const shellPkg = JSON.parse(
      readFileSync(resolve(ROOT, "packages", "shell", "package.json"), "utf8"),
    ) as { scripts: Record<string, string> };
    expect(shellPkg.scripts["tauri:build:bundle"]).toBe("node scripts/stage-runtime.mjs");

    const stageRuntime = stripJsComments(
      readFileSync(resolve(ROOT, "packages", "shell", "scripts", "stage-runtime.mjs"), "utf8"),
    );
    expect(stageRuntime).toContain('script: "scripts/stage-agent.mjs"');

    const wfLines = activeWorkflowLines(
      readFileSync(resolve(ROOT, ".github", "workflows", "build-installers.yml"), "utf8"),
    );
    expect(wfLines).toContain("run: pnpm -C packages/shell run tauri:build:bundle");
    expect(wfLines).toContain("run: node packages/shell/scripts/stage-runtime.mjs --store mas");
    expect(wfLines).toContain("run: node packages/shell/scripts/stage-runtime.mjs --store msix");
  });
});
