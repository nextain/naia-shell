// The manifest is the source for native code generation and CI checkouts.
import { describe, it, expect } from "vitest";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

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

type WorkflowStep = {
  name?: string;
  if?: unknown;
  run?: unknown;
};

type WorkflowJob = {
  if?: unknown;
  steps?: WorkflowStep[];
};

type WorkflowDocument = {
  jobs?: Record<string, WorkflowJob | undefined>;
};

function parseWorkflowYaml(filePath: string): WorkflowDocument {
  const wf = readFileSync(filePath, "utf8");
  const json = execFileSync(
    "python3",
    ["-c", "import json, sys, yaml; print(json.dumps(yaml.safe_load(sys.stdin.read())))"],
    { input: wf, encoding: "utf8" },
  );
  return JSON.parse(json) as WorkflowDocument;
}

function isNotDisabled(condition: unknown): boolean {
  return condition !== false && String(condition ?? "").trim().toLowerCase() !== "false";
}

function activeShellLines(runScript: string): string[] {
  return runScript
    .split(/\r?\n/)
    .filter((line) => !/^\s*#/.test(line))
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
}

function assertActiveCheckoutStep(
  job: WorkflowJob | undefined,
  jobName: string,
  expectedPairs: ReadonlyArray<readonly [string, string]>,
): void {
  expect(job, `workflow job "${jobName}" must exist`).toBeDefined();
  expect(isNotDisabled(job?.if), `workflow job "${jobName}" must not be disabled`).toBe(true);
  expect(Array.isArray(job?.steps), `workflow job "${jobName}" must have steps`).toBe(true);

  const hasMatchingStep = (job?.steps ?? []).some((step) => {
    if (!isNotDisabled(step.if) || typeof step.run !== "string") return false;
    const lines = activeShellLines(step.run);
    return expectedPairs.every(([fetchCmd, checkoutCmd]) =>
      lines.some((line, i) => line === fetchCmd && lines[i + 1] === checkoutCmd),
    );
  });
  expect(
    hasMatchingStep,
    `workflow job "${jobName}" must have an enabled step executing all expected fetch+checkout pairs`,
  ).toBe(true);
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
    const workflow = parseWorkflowYaml(
      resolve(ROOT, ".github", "workflows", "build-installers.yml"),
    );
    const expectedPairs: ReadonlyArray<readonly [string, string]> = [
      [AGENT_FETCH_CMD, AGENT_CHECKOUT_CMD],
      [WEB_AGENT_FETCH_CMD, WEB_AGENT_CHECKOUT_CMD],
    ];
    for (const jobName of ["build", "mas", "msix"] as const) {
      assertActiveCheckoutStep(workflow.jobs?.[jobName], jobName, expectedPairs);
    }

    const evaluatedAgentCommit = execFileSync(
      process.execPath,
      ["-p", 'require("./packages/shell/agent-pairing.json").agentCommit'],
      { cwd: ROOT, encoding: "utf8" },
    ).trim();
    const evaluatedWebAgentCommit = execFileSync(
      process.execPath,
      ["-p", 'require("./packages/shell/agent-pairing.json").webAgentCommit'],
      { cwd: ROOT, encoding: "utf8" },
    ).trim();
    expect(evaluatedAgentCommit).toMatch(/^[0-9a-f]{40}$/);
    expect(evaluatedWebAgentCommit).toMatch(/^[0-9a-f]{40}$/);
    expect(evaluatedAgentCommit).toBe(pairing.agentCommit);
    expect(evaluatedWebAgentCommit).toBe(pairing.webAgentCommit);
    expect(evaluatedAgentCommit).toBe(evaluatedWebAgentCommit);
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
    const workflow = parseWorkflowYaml(
      resolve(ROOT, ".github", "workflows", "self-trust-gates.yml"),
    );
    assertActiveCheckoutStep(workflow.jobs?.["code-gates"], "code-gates", [
      [AGENT_FETCH_CMD, AGENT_CHECKOUT_CMD],
    ]);
  });

  it("memory 핀이 manifest에서 읽혀 네이티브 사이드카 staging(stage-agent.mjs)의 commit·clean·package gate에 연결된다", async () => {
    const agentPairingMod = (await import(
      /* @vite-ignore */ pathToFileURL(
        resolve(ROOT, "packages", "shell", "scripts", "agent-pairing.mjs"),
      ).href
    )) as {
      REQUIRED_AGENT_COMMIT: string;
      REQUIRED_PROTO_SHA256: string;
      REQUIRED_MEMORY_COMMIT: string;
      REQUIRED_MEMORY_VERSION: string;
    };
    expect(agentPairingMod.REQUIRED_AGENT_COMMIT).toBe(pairing.agentCommit);
    expect(agentPairingMod.REQUIRED_PROTO_SHA256).toBe(pairing.protoSha256);
    expect(agentPairingMod.REQUIRED_MEMORY_COMMIT).toBe(pairing.memoryCommit);
    expect(agentPairingMod.REQUIRED_MEMORY_VERSION).toBe(pairing.memoryVersion);

    const stageAgentMod = (await import(
      /* @vite-ignore */ pathToFileURL(
        resolve(ROOT, "packages", "shell", "scripts", "stage-agent.mjs"),
      ).href
    )) as {
      verifyPairedMemoryCheckout: (
        memoryDir: string,
        stage: string,
        options?: { gitOutput?: (dir: string, args: string[]) => string | null },
      ) => void;
    };

    const tmpDir = mkdtempSync(join(tmpdir(), "naia-memory-gate-"));
    try {
      const writePkg = (name: string, version: string) =>
        writeFileSync(
          resolve(tmpDir, "package.json"),
          JSON.stringify({ name, version }),
          "utf8",
        );

      const makeGitOutput = (head: string, porcelain: string) => (_dir: string, args: string[]) => {
        if (args[0] === "rev-parse" && args[1] === "--show-toplevel") return tmpDir;
        if (args[0] === "rev-parse" && args[1] === "HEAD") return head;
        if (args[0] === "status" && args[1] === "--porcelain") return porcelain;
        return null;
      };

      writePkg("@nextain/naia-memory", agentPairingMod.REQUIRED_MEMORY_VERSION);
      expect(() =>
        stageAgentMod.verifyPairedMemoryCheckout(tmpDir, "before build", {
          gitOutput: makeGitOutput(agentPairingMod.REQUIRED_MEMORY_COMMIT, ""),
        }),
      ).not.toThrow();

      expect(() =>
        stageAgentMod.verifyPairedMemoryCheckout(tmpDir, "before build", {
          gitOutput: makeGitOutput("0".repeat(40), ""),
        }),
      ).toThrow(/paired naia-memory checkout commit mismatch \(before build\)/);

      expect(() =>
        stageAgentMod.verifyPairedMemoryCheckout(tmpDir, "before build", {
          gitOutput: makeGitOutput(agentPairingMod.REQUIRED_MEMORY_COMMIT, " M package.json"),
        }),
      ).toThrow(/paired naia-memory checkout must be clean/);

      writePkg("@nextain/naia-memory", "0.0.0-mismatch");
      expect(() =>
        stageAgentMod.verifyPairedMemoryCheckout(tmpDir, "after install/build", {
          gitOutput: makeGitOutput(agentPairingMod.REQUIRED_MEMORY_COMMIT, ""),
        }),
      ).toThrow(/paired naia-memory package identity mismatch \(after install\/build\)/);
    } finally {
      rmSync(tmpDir, { recursive: true, force: true });
    }

    const shellPkg = JSON.parse(
      readFileSync(resolve(ROOT, "packages", "shell", "package.json"), "utf8"),
    ) as { scripts: Record<string, string> };
    expect(shellPkg.scripts["tauri:build:bundle"]).toBe("node scripts/stage-runtime.mjs");

    const stageRuntimeMod = (await import(
      /* @vite-ignore */ pathToFileURL(
        resolve(ROOT, "packages", "shell", "scripts", "stage-runtime.mjs"),
      ).href
    )) as {
      createCoreStagingUnits: (
        pairedAgentRoot: string | null,
      ) => Array<{ key: string; script: string; sibling: string | null }>;
      shouldSkipStagingUnit: (
        unitKey: string,
        opts: { store: string | null; desktopWebCore: boolean },
      ) => boolean;
    };

    const units = stageRuntimeMod.createCoreStagingUnits("/tmp/fake-agent");
    const agentUnit = units.find((unit) => unit.key === "agent");
    expect(agentUnit).toBeDefined();
    expect(agentUnit?.script).toBe("scripts/stage-agent.mjs");
    expect(agentUnit?.sibling).toBe("/tmp/fake-agent");

    expect(
      stageRuntimeMod.shouldSkipStagingUnit("agent", {
        store: "direct",
        desktopWebCore: false,
      }),
    ).toBe(false);
    expect(
      stageRuntimeMod.shouldSkipStagingUnit("agent", {
        store: "mas",
        desktopWebCore: false,
      }),
    ).toBe(true);
    expect(
      stageRuntimeMod.shouldSkipStagingUnit("agent", {
        store: "direct",
        desktopWebCore: true,
      }),
    ).toBe(true);
  });
});
