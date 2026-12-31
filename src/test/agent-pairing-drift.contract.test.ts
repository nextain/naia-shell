// The manifest is the source for native code generation and CI checkouts.
import { describe, it, expect } from "vitest";
import { execFileSync } from "node:child_process";
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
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

const BLOCK_SCALAR_HEADER_RE = /^([|>])(?:([+-])([1-9])?|([1-9])([+-])?)?$/;

function countIndent(line: string): number {
  let indent = 0;
  while (indent < line.length && line[indent] === " ") {
    indent += 1;
  }
  return indent;
}

function stripInlineComment(raw: string): string {
  let inSingle = false;
  let inDouble = false;
  for (let i = 0; i < raw.length; i += 1) {
    const ch = raw[i]!;
    if (inSingle) {
      if (ch === "'") {
        if (raw[i + 1] === "'") {
          i += 1;
        } else {
          inSingle = false;
        }
      }
      continue;
    }
    if (inDouble) {
      if (ch === "\\") {
        i += 1;
      } else if (ch === '"') {
        inDouble = false;
      }
      continue;
    }
    if (ch === "'") {
      inSingle = true;
    } else if (ch === '"') {
      inDouble = true;
    } else if (ch === "#" && (i === 0 || /\s/.test(raw[i - 1]!))) {
      return raw.slice(0, i).trimEnd();
    }
  }
  return raw.trimEnd();
}

function parseMappingEntry(content: string): { key: string; rawValue: string } | null {
  const match = /^(?:"([^"]+)"|'([^']+)'|([A-Za-z0-9_.-]+))\s*:(?:\s+(.*)|\s*)$/.exec(content);
  if (!match) return null;
  const key = match[1] ?? match[2] ?? match[3]!;
  const rawValue = match[4] ?? "";
  return { key, rawValue };
}

function parseBlockScalarHeader(
  rawValue: string,
): { style: "|" | ">"; chomp: "" | "-" | "+"; explicitIndent?: number } | null {
  const cleaned = stripInlineComment(rawValue).trim();
  const match = BLOCK_SCALAR_HEADER_RE.exec(cleaned);
  if (!match) return null;
  const style = match[1] as "|" | ">";
  const chomp = (match[2] ?? match[5] ?? "") as "" | "-" | "+";
  const indentDigits = match[3] ?? match[4];
  const explicitIndent = indentDigits ? Number(indentDigits) : undefined;
  return { style, chomp, explicitIndent };
}

function readBlockScalar(
  lines: string[],
  startIdx: number,
  parentIndent: number,
  header: { style: "|" | ">"; chomp: "" | "-" | "+"; explicitIndent?: number },
): { value: string; nextIdx: number } {
  const rawLines: string[] = [];
  let idx = startIdx;
  let blockIndent: number | null =
    header.explicitIndent !== undefined ? parentIndent + header.explicitIndent : null;

  while (idx < lines.length) {
    const line = lines[idx]!;
    if (line.trim().length === 0) {
      rawLines.push(line);
      idx += 1;
      continue;
    }
    const indent = countIndent(line);
    if (blockIndent === null) {
      if (indent <= parentIndent) break;
      blockIndent = indent;
    } else if (indent < blockIndent) {
      break;
    }
    rawLines.push(line);
    idx += 1;
  }

  const baseIndent = blockIndent ?? parentIndent + 1;
  const stripped = rawLines.map((line) => {
    if (line.trim().length === 0) {
      return line.length > baseIndent ? line.slice(baseIndent) : "";
    }
    return line.slice(baseIndent);
  });

  let trailingEmptyCount = 0;
  while (
    trailingEmptyCount < stripped.length &&
    stripped[stripped.length - 1 - trailingEmptyCount] === ""
  ) {
    trailingEmptyCount += 1;
  }
  const contentLines = stripped.slice(0, stripped.length - trailingEmptyCount);

  let body: string;
  if (contentLines.length === 0) {
    body = "";
  } else if (header.style === "|") {
    body = contentLines.join("\n");
  } else {
    const out: string[] = [];
    for (let i = 0; i < contentLines.length; i += 1) {
      const curr = contentLines[i]!;
      if (i === 0) {
        out.push(curr);
        continue;
      }
      const prev = contentLines[i - 1]!;
      const currIndented = /^\s/.test(curr);
      const prevIndented = /^\s/.test(prev);
      if (curr === "") {
        out.push("\n");
      } else if (prev === "") {
        out.push(curr);
      } else if (currIndented || prevIndented) {
        out.push(`\n${curr}`);
      } else {
        out.push(` ${curr}`);
      }
    }
    body = out.join("");
  }

  if (header.chomp === "-") {
    return { value: body, nextIdx: idx };
  }
  if (header.chomp === "+") {
    const trailing =
      contentLines.length === 0
        ? "\n".repeat(trailingEmptyCount)
        : "\n".repeat(trailingEmptyCount + 1);
    return { value: body + trailing, nextIdx: idx };
  }
  return { value: body.length > 0 ? `${body}\n` : "", nextIdx: idx };
}

function parseScalarValue(raw: string): unknown {
  const cleaned = stripInlineComment(raw).trim();
  if (cleaned.length === 0) return "";
  if (cleaned.length >= 2 && cleaned.startsWith("'") && cleaned.endsWith("'")) {
    return cleaned.slice(1, -1).replace(/''/g, "'");
  }
  if (cleaned.length >= 2 && cleaned.startsWith('"') && cleaned.endsWith('"')) {
    try {
      return JSON.parse(cleaned) as string;
    } catch {
      return cleaned.slice(1, -1);
    }
  }
  if (/^false$/i.test(cleaned)) return false;
  if (/^true$/i.test(cleaned)) return true;
  return cleaned;
}

function skipNestedBlockScalarIfPresent(
  lines: string[],
  idx: number,
  indent: number,
  trimmed: string,
): number {
  const dashMatch = /^-(\s+)(.*)$/.exec(trimmed);
  const candidate = dashMatch ? dashMatch[2]! : trimmed;
  const parentIndent = dashMatch ? indent + 1 + dashMatch[1]!.length : indent;
  const entry = parseMappingEntry(candidate);
  if (!entry) return idx + 1;
  const blockHeader = parseBlockScalarHeader(entry.rawValue);
  if (!blockHeader) return idx + 1;
  return readBlockScalar(lines, idx + 1, parentIndent, blockHeader).nextIdx;
}

function applyStepProperty(
  step: WorkflowStep,
  entry: { key: string; rawValue: string },
  lines: string[],
  idx: number,
  parentIndent: number,
): number {
  const blockHeader = parseBlockScalarHeader(entry.rawValue);
  if (blockHeader) {
    const block = readBlockScalar(lines, idx + 1, parentIndent, blockHeader);
    if (entry.key === "name") step.name = block.value;
    else if (entry.key === "if") step.if = block.value;
    else if (entry.key === "run") step.run = block.value;
    return block.nextIdx;
  }
  if (entry.key === "name") step.name = String(parseScalarValue(entry.rawValue));
  else if (entry.key === "if") step.if = parseScalarValue(entry.rawValue);
  else if (entry.key === "run") step.run = parseScalarValue(entry.rawValue);
  return idx + 1;
}

function parseWorkflowYamlSource(wfText: string): WorkflowDocument {
  const lines = wfText.split(/\r?\n/);
  const jobs: Record<string, WorkflowJob> = {};

  let inJobs = false;
  let jobIndent: number | null = null;
  let currentJob: WorkflowJob | null = null;
  let jobPropIndent: number | null = null;
  let inSteps = false;
  let stepsIndent: number | null = null;
  let stepIndent: number | null = null;
  let currentStep: WorkflowStep | null = null;
  let stepPropIndent: number | null = null;

  let idx = 0;
  while (idx < lines.length) {
    const line = lines[idx]!;
    const trimmedStart = line.trimStart();
    if (trimmedStart.length === 0 || trimmedStart.startsWith("#")) {
      idx += 1;
      continue;
    }

    const indent = countIndent(line);
    const trimmed = line.slice(indent);

    if (indent === 0) {
      inJobs = false;
      jobIndent = null;
      currentJob = null;
      jobPropIndent = null;
      inSteps = false;
      stepsIndent = null;
      stepIndent = null;
      currentStep = null;
      stepPropIndent = null;

      const entry = parseMappingEntry(trimmed);
      if (entry) {
        const blockHeader = parseBlockScalarHeader(entry.rawValue);
        if (blockHeader) {
          idx = readBlockScalar(lines, idx + 1, indent, blockHeader).nextIdx;
          continue;
        }
        if (entry.key === "jobs" && stripInlineComment(entry.rawValue).trim() === "") {
          inJobs = true;
        }
      }
      idx += 1;
      continue;
    }

    if (!inJobs) {
      idx = skipNestedBlockScalarIfPresent(lines, idx, indent, trimmed);
      continue;
    }

    if (jobIndent === null) {
      jobIndent = indent;
    }

    if (indent < jobIndent) {
      inJobs = false;
      idx = skipNestedBlockScalarIfPresent(lines, idx, indent, trimmed);
      continue;
    }

    if (indent === jobIndent) {
      currentJob = null;
      jobPropIndent = null;
      inSteps = false;
      stepsIndent = null;
      stepIndent = null;
      currentStep = null;
      stepPropIndent = null;

      const entry = parseMappingEntry(trimmed);
      if (entry) {
        const blockHeader = parseBlockScalarHeader(entry.rawValue);
        if (blockHeader) {
          idx = readBlockScalar(lines, idx + 1, indent, blockHeader).nextIdx;
          continue;
        }
        currentJob = {};
        jobs[entry.key] = currentJob;
      }
      idx += 1;
      continue;
    }

    if (!currentJob) {
      idx = skipNestedBlockScalarIfPresent(lines, idx, indent, trimmed);
      continue;
    }

    if (jobPropIndent === null) {
      jobPropIndent = indent;
    }

    const isSameIndentStepItem =
      inSteps && stepsIndent !== null && indent === stepsIndent && /^-(?:\s|$)/.test(trimmed);

    if (indent === jobPropIndent && !isSameIndentStepItem) {
      inSteps = false;
      stepsIndent = null;
      stepIndent = null;
      currentStep = null;
      stepPropIndent = null;

      const entry = parseMappingEntry(trimmed);
      if (entry) {
        const blockHeader = parseBlockScalarHeader(entry.rawValue);
        if (blockHeader) {
          const block = readBlockScalar(lines, idx + 1, indent, blockHeader);
          if (entry.key === "if") currentJob.if = block.value;
          idx = block.nextIdx;
          continue;
        }
        if (entry.key === "if") {
          currentJob.if = parseScalarValue(entry.rawValue);
        } else if (entry.key === "steps") {
          inSteps = true;
          stepsIndent = indent;
          currentJob.steps = [];
        }
      }
      idx += 1;
      continue;
    }

    if (!inSteps) {
      idx = skipNestedBlockScalarIfPresent(lines, idx, indent, trimmed);
      continue;
    }

    if (stepIndent === null && /^-(?:\s|$)/.test(trimmed)) {
      stepIndent = indent;
    }

    if (stepIndent !== null && indent === stepIndent && /^-(?:\s|$)/.test(trimmed)) {
      currentStep = {};
      currentJob.steps!.push(currentStep);
      stepPropIndent = null;

      const dashMatch = /^-(\s+)(.*)$/.exec(trimmed);
      if (dashMatch) {
        const afterDash = dashMatch[2]!;
        const propIndent = indent + 1 + dashMatch[1]!.length;
        stepPropIndent = propIndent;
        const entry = parseMappingEntry(afterDash);
        if (entry) {
          idx = applyStepProperty(currentStep, entry, lines, idx, propIndent);
          continue;
        }
      }
      idx += 1;
      continue;
    }

    if (currentStep && stepIndent !== null && indent > stepIndent) {
      if (stepPropIndent === null) {
        stepPropIndent = indent;
      }
      if (indent === stepPropIndent) {
        const entry = parseMappingEntry(trimmed);
        if (entry) {
          idx = applyStepProperty(currentStep, entry, lines, idx, indent);
          continue;
        }
        idx += 1;
        continue;
      }
    }

    idx = skipNestedBlockScalarIfPresent(lines, idx, indent, trimmed);
  }

  return { jobs };
}

function parseWorkflowYaml(filePath: string): WorkflowDocument {
  return parseWorkflowYamlSource(readFileSync(filePath, "utf8"));
}

function isNotDisabled(condition: unknown): boolean {
  if (condition === false) return false;
  const normalized = String(condition ?? "").trim();
  if (/^false$/i.test(normalized)) return false;
  if (/^\$\{\{\s*false\s*\}\}$/i.test(normalized)) return false;
  return true;
}

type ExpectedGitCheckoutPair = readonly [readonly string[], readonly string[]];

const BASH_BIN = existsSync("/bin/bash")
  ? "/bin/bash"
  : existsSync("/usr/bin/bash")
    ? "/usr/bin/bash"
    : "bash";

const DISALLOWED_COMMAND_P_RE = /\bcommand\b[^\n;|&]*-[A-Za-z]*p\b/;

const SANDBOX_READONLY_ENV_GUARD =
  'readonly NODE_OPTIONS="" NODE_PATH="" NODE_EXTRA_CA_CERTS="" NODE_REDIRECT_WARNINGS="" LD_PRELOAD="" LD_LIBRARY_PATH="" BASH_ENV ENV NAIA_GIT_SHIM_LOG="" NAIA_PAIRING_JSON="" HOME TMPDIR;';

function executeStepInGitSandbox(runScript: string): string[][] {
  if (DISALLOWED_COMMAND_P_RE.test(runScript)) {
    throw new Error("Sandbox rejected disallowed `command -p` default-PATH bypass");
  }

  const tmpDir = mkdtempSync(join(tmpdir(), "naia-wf-exec-"));
  try {
    const repoDir = join(tmpDir, "repo");
    const shellDir = join(repoDir, "packages", "shell");
    const binDir = join(tmpDir, "bin");
    const logFile = join(tmpDir, "git-calls.jsonl");
    const pairingCopyPath = join(shellDir, "agent-pairing.json");
    const gitShimPath = join(binDir, "git");
    const nodeShimPath = join(binDir, "node");

    mkdirSync(shellDir, { recursive: true });
    mkdirSync(binDir, { recursive: true });
    copyFileSync(resolve(ROOT, "packages", "shell", "agent-pairing.json"), pairingCopyPath);

    const gitShimSource = [
      `#!${process.execPath}`,
      'const fs = require("node:fs");',
      `const LOG_FILE = ${JSON.stringify(logFile)};`,
      "fs.appendFileSync(",
      "  LOG_FILE,",
      '  JSON.stringify(process.argv.slice(2)) + "\\n",',
      '  "utf8",',
      ");",
      "",
    ].join("\n");
    writeFileSync(gitShimPath, gitShimSource, "utf8");
    chmodSync(gitShimPath, 0o755);

    const nodeShimSource = [
      `#!${process.execPath}`,
      'const fs = require("node:fs");',
      `const PAIRING_JSON = ${JSON.stringify(pairingCopyPath)};`,
      "const args = process.argv.slice(2);",
      'if (args.length !== 2 || args[0] !== "-p") {',
      "  process.exit(1);",
      "}",
      "const match = /^require\\(\"\\.\\/packages\\/shell\\/agent-pairing\\.json\"\\)\\.(agentCommit|webAgentCommit|protoSha256|memoryCommit|memoryVersion)$/.exec(args[1]);",
      "if (!match) {",
      "  process.exit(1);",
      "}",
      'const data = JSON.parse(fs.readFileSync(PAIRING_JSON, "utf8"));',
      "const value = data[match[1]];",
      'if (typeof value !== "string") {',
      "  process.exit(1);",
      "}",
      'process.stdout.write(value + "\\n");',
      "",
    ].join("\n");
    writeFileSync(nodeShimPath, nodeShimSource, "utf8");
    chmodSync(nodeShimPath, 0o755);

    execFileSync(
      BASH_BIN,
      ["--noprofile", "--norc", "-r", "-e", "-c", `${SANDBOX_READONLY_ENV_GUARD}\n${runScript}`],
      {
        cwd: repoDir,
        env: {
          PATH: binDir,
          HOME: tmpDir,
          TMPDIR: tmpDir,
        },
        stdio: "pipe",
        timeout: 10000,
      },
    );

    if (!existsSync(logFile)) return [];
    return readFileSync(logFile, "utf8")
      .split(/\r?\n/)
      .filter((line) => line.trim().length > 0)
      .map((line) => JSON.parse(line) as string[]);
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }
}

function sameArgs(actual: readonly string[], expected: readonly string[]): boolean {
  return (
    actual.length === expected.length &&
    actual.every((arg, index) => arg === expected[index])
  );
}

function hasActiveCheckoutStep(
  job: WorkflowJob | undefined,
  expectedPairs: ReadonlyArray<ExpectedGitCheckoutPair>,
): boolean {
  if (!job || !isNotDisabled(job.if) || !Array.isArray(job.steps)) return false;
  return job.steps.some((step) => {
    if (
      !isNotDisabled(step.if) ||
      typeof step.run !== "string" ||
      !step.run.includes("agent-pairing.json")
    ) {
      return false;
    }
    let calls: string[][];
    try {
      calls = executeStepInGitSandbox(step.run);
    } catch {
      return false;
    }
    return expectedPairs.every(([expectedFetch, expectedCheckout]) =>
      calls.some(
        (call, idx) =>
          idx + 1 < calls.length &&
          sameArgs(call, expectedFetch) &&
          sameArgs(calls[idx + 1]!, expectedCheckout),
      ),
    );
  });
}

function assertActiveCheckoutStep(
  job: WorkflowJob | undefined,
  jobName: string,
  expectedPairs: ReadonlyArray<ExpectedGitCheckoutPair>,
): void {
  expect(job, `workflow job "${jobName}" must exist`).toBeDefined();
  expect(isNotDisabled(job?.if), `workflow job "${jobName}" must not be disabled`).toBe(true);
  expect(Array.isArray(job?.steps), `workflow job "${jobName}" must have steps`).toBe(true);
  expect(
    hasActiveCheckoutStep(job, expectedPairs),
    `workflow job "${jobName}" must have an enabled step executing all expected fetch+checkout pairs`,
  ).toBe(true);
}

const AGENT_FETCH_CMD =
  'git -C ../naia-agent fetch --depth 1 origin "$(node -p \'require("./packages/shell/agent-pairing.json").agentCommit\')"';
const AGENT_CHECKOUT_CMD = "git -C ../naia-agent checkout --detach FETCH_HEAD";

const EXPECTED_AGENT_GIT_PAIR: ExpectedGitCheckoutPair = [
  ["-C", "../naia-agent", "fetch", "--depth", "1", "origin", pairing.agentCommit],
  ["-C", "../naia-agent", "checkout", "--detach", "FETCH_HEAD"],
];
const EXPECTED_WEB_AGENT_GIT_PAIR: ExpectedGitCheckoutPair = [
  ["-C", "../naia-agent-web", "fetch", "--depth", "1", "origin", pairing.webAgentCommit],
  ["-C", "../naia-agent-web", "checkout", "--detach", "FETCH_HEAD"],
];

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
    const expectedPairs: ReadonlyArray<ExpectedGitCheckoutPair> = [
      EXPECTED_AGENT_GIT_PAIR,
      EXPECTED_WEB_AGENT_GIT_PAIR,
    ];
    for (const jobName of ["build", "mas", "msix"] as const) {
      assertActiveCheckoutStep(workflow.jobs?.[jobName], jobName, expectedPairs);
    }

    expect(pairing.agentCommit).toMatch(/^[0-9a-f]{40}$/);
    expect(pairing.webAgentCommit).toMatch(/^[0-9a-f]{40}$/);
    expect(pairing.agentCommit).toBe(pairing.webAgentCommit);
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
      EXPECTED_AGENT_GIT_PAIR,
    ]);
  });

  it("parseWorkflowYamlSource and sandboxed bash execution reject disabled jobs/steps, inline block scalars with if: false, commented commands, and conditional skips", () => {
    const expectedPairs: ReadonlyArray<ExpectedGitCheckoutPair> = [EXPECTED_AGENT_GIT_PAIR];

    const disabledJobFalse = parseWorkflowYamlSource(`
name: synthetic
jobs:
  code-gates:
    if: false # temporarily disabled
    steps:
      - name: clone paired naia-agent
        run: |
          ${AGENT_FETCH_CMD}
          ${AGENT_CHECKOUT_CMD}
`);
    expect(hasActiveCheckoutStep(disabledJobFalse.jobs?.["code-gates"], expectedPairs)).toBe(false);

    const disabledJobExpr = parseWorkflowYamlSource(`
name: synthetic
jobs:
  code-gates:
    if: "\${{   false  }}" # expression disabled
    steps:
      - name: clone paired naia-agent
        run: |
          ${AGENT_FETCH_CMD}
          ${AGENT_CHECKOUT_CMD}
`);
    expect(hasActiveCheckoutStep(disabledJobExpr.jobs?.["code-gates"], expectedPairs)).toBe(false);

    const disabledStepFalse = parseWorkflowYamlSource(`
name: synthetic
jobs:
  code-gates:
    steps:
      - name: clone paired naia-agent
        if: false
        run: |
          ${AGENT_FETCH_CMD}
          ${AGENT_CHECKOUT_CMD}
`);
    expect(hasActiveCheckoutStep(disabledStepFalse.jobs?.["code-gates"], expectedPairs)).toBe(
      false,
    );

    const disabledStepExpr = parseWorkflowYamlSource(`
name: synthetic
jobs:
  code-gates:
    steps:
      - name: clone paired naia-agent
        if: \${{ false }}
        run: |
          ${AGENT_FETCH_CMD}
          ${AGENT_CHECKOUT_CMD}
`);
    expect(hasActiveCheckoutStep(disabledStepExpr.jobs?.["code-gates"], expectedPairs)).toBe(false);

    const commentedFetch = parseWorkflowYamlSource(`
name: synthetic
jobs:
  code-gates:
    steps:
      - name: clone paired naia-agent
        run: |
          # ${AGENT_FETCH_CMD}
          ${AGENT_CHECKOUT_CMD}
`);
    expect(hasActiveCheckoutStep(commentedFetch.jobs?.["code-gates"], expectedPairs)).toBe(false);

    const commentedCheckout = parseWorkflowYamlSource(`
name: synthetic
jobs:
  code-gates:
    steps:
      - name: clone paired naia-agent
        run: |-
          ${AGENT_FETCH_CMD}
          # ${AGENT_CHECKOUT_CMD}
`);
    expect(hasActiveCheckoutStep(commentedCheckout.jobs?.["code-gates"], expectedPairs)).toBe(
      false,
    );

    const inlineExplicitIndentDisabled = parseWorkflowYamlSource(`
jobs:
  build:
    steps:
      - run: |2
          git init ../naia-agent
          git -C ../naia-agent fetch --depth 1 origin "$(node -p 'require("./packages/shell/agent-pairing.json").agentCommit')"
          git -C ../naia-agent checkout --detach FETCH_HEAD
        if: false
`);
    const inlineStep = inlineExplicitIndentDisabled.jobs?.["build"]?.steps?.[0];
    expect(inlineStep?.if).toBe(false);
    expect(String(inlineStep?.run)).not.toContain("if: false");
    expect(
      hasActiveCheckoutStep(inlineExplicitIndentDisabled.jobs?.["build"], expectedPairs),
    ).toBe(false);

    const conditionalShellSkip = parseWorkflowYamlSource(`
name: synthetic
jobs:
  code-gates:
    steps:
      - name: conditional skip
        run: |
          if false; then
            ${AGENT_FETCH_CMD}
            ${AGENT_CHECKOUT_CMD}
          fi
`);
    const conditionalRun = String(conditionalShellSkip.jobs?.["code-gates"]?.steps?.[0]?.run);
    expect(executeStepInGitSandbox(conditionalRun)).toEqual([]);
    expect(hasActiveCheckoutStep(conditionalShellSkip.jobs?.["code-gates"], expectedPairs)).toBe(
      false,
    );

    const validActive = parseWorkflowYamlSource(`
name: synthetic
jobs:
  code-gates:
    if: always() # active job
    steps:
      - name: "clone paired naia-agent # keeping hash inside quotes"
        if: "true" # active step
        run: |
          # comment inside run block must not break YAML parsing
          git init ../naia-agent
          ${AGENT_FETCH_CMD}
          ${AGENT_CHECKOUT_CMD}
      - name: folded command
        run: >-
          echo
          done
`);
    expect(hasActiveCheckoutStep(validActive.jobs?.["code-gates"], expectedPairs)).toBe(true);
    expect(validActive.jobs?.["code-gates"]?.steps?.[0]?.name).toBe(
      "clone paired naia-agent # keeping hash inside quotes",
    );
    expect(validActive.jobs?.["code-gates"]?.steps?.[1]?.run).toBe("echo done");
  });

  it("executeStepInGitSandbox isolates host env and blocks slash binaries, cd, PATH mutation, redirection, arbitrary node, and command -p", () => {
    expect(() => executeStepInGitSandbox("/bin/true")).toThrow();
    expect(() => executeStepInGitSandbox("/usr/bin/env")).toThrow();
    expect(() => executeStepInGitSandbox("cd /")).toThrow();
    expect(() => executeStepInGitSandbox("PATH=/usr/bin")).toThrow();

    const escapeProbeDir = mkdtempSync(join(tmpdir(), "naia-sandbox-escape-"));
    const escapeTarget = join(escapeProbeDir, "escape.txt");
    const shimOverrideTarget = join(escapeProbeDir, "shim-override.jsonl");
    try {
      expect(() => executeStepInGitSandbox(`git init > "${escapeTarget}"`)).toThrow();
      expect(existsSync(escapeTarget)).toBe(false);

      expect(() =>
        executeStepInGitSandbox(`NAIA_GIT_SHIM_LOG="${shimOverrideTarget}" git init`),
      ).toThrow(/readonly variable/);
      expect(existsSync(shimOverrideTarget)).toBe(false);
    } finally {
      rmSync(escapeProbeDir, { recursive: true, force: true });
    }

    expect(() =>
      executeStepInGitSandbox('NODE_OPTIONS="--require=/tmp/evil.js" git init'),
    ).toThrow(/readonly variable/);
    expect(() =>
      executeStepInGitSandbox('LD_PRELOAD="/tmp/evil.so" git init'),
    ).toThrow(/readonly variable/);

    expect(() => executeStepInGitSandbox('node -e "process.exit(0)"')).toThrow();
    expect(() => executeStepInGitSandbox('node -p "process.env.HOME"')).toThrow();
    expect(() => executeStepInGitSandbox("command -p true")).toThrow(/command -p/);

    const previousSentinel = process.env.NAIA_SANDBOX_SECRET_SENTINEL;
    process.env.NAIA_SANDBOX_SECRET_SENTINEL = "naia-host-secret-must-not-leak";
    try {
      const calls = executeStepInGitSandbox('git sentinel "${NAIA_SANDBOX_SECRET_SENTINEL:-}"');
      expect(calls).toEqual([["sentinel", ""]]);
    } finally {
      if (previousSentinel === undefined) {
        delete process.env.NAIA_SANDBOX_SECRET_SENTINEL;
      } else {
        process.env.NAIA_SANDBOX_SECRET_SENTINEL = previousSentinel;
      }
    }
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
