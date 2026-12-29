import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(__dirname, "../..");
const SCRIPT_PATH = join(REPO_ROOT, "scripts/oss-readiness.mjs");

function runScanner(targetDir) {
  return spawnSync(process.execPath, [SCRIPT_PATH, targetDir], {
    encoding: "utf8",
  });
}

function withTempGitRepo(files, fn) {
  const dir = mkdtempSync(join(tmpdir(), "oss-readiness-test-"));
  try {
    execFileSync("git", ["init", "-q"], { cwd: dir });
    execFileSync("git", ["config", "user.email", "test@example.com"], { cwd: dir });
    execFileSync("git", ["config", "user.name", "Test"], { cwd: dir });
    for (const [relPath, content] of Object.entries(files)) {
      const fullPath = join(dir, relPath);
      mkdirSync(dirname(fullPath), { recursive: true });
      writeFileSync(fullPath, content, "utf8");
    }
    execFileSync("git", ["add", "."], { cwd: dir });
    return fn(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

describe("scripts/oss-readiness.mjs", () => {
  it("passes the repository itself with 0 hard-gate findings and 7/7 onboarding score", () => {
    const res = runScanner(REPO_ROOT);
    assert.equal(res.status, 0, `expected exit 0, got ${res.status}:\n${res.stdout}\n${res.stderr}`);
    assert.match(res.stdout, /하드게이트:\s*PASS/);
    assert.match(res.stdout, /품질:\s*7\/7/);
    assert.match(res.stdout, /판정:\s*공개 가능\(품질 양호\)/);
  });

  describe("adversarial negative leak cases (must FAIL with exit 1 even inside test files)", () => {
    const leakCases = [
      {
        name: "real maintainer unix home path inside sample.test.ts",
        file: "src/__tests__/sample.test.ts",
        content: `const p = "${["/home", "nextain", "work", "secret"].join("/")}";\n`,
        expectPattern: /personal-path.*1건/,
      },
      {
        name: "Google API key inside sample.test.ts",
        file: "src/__tests__/sample.test.ts",
        content: `const k = "${["AI", "zaSyA1B2C3D4E5F6G7H8I9J0K1L2M3N4O5P6Q"].join("")}";\n`,
        expectPattern: /\[google-api-key\]/,
      },
      {
        name: "GitHub token (ghp_...) inside sample.test.ts",
        file: "src/__tests__/sample.test.ts",
        content: `const t = "${["gh", "p_", "A1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6Q7r8"].join("")}";\n`,
        expectPattern: /\[github-token\]/,
      },
      {
        name: "Cloud Run URL (*.run.app) inside sample.test.ts",
        file: "src/__tests__/sample.test.ts",
        content: `const u = "${["https://svc.a", "run.app"].join(".")}";\n`,
        expectPattern: /internal-leak.*1건/,
      },
      {
        name: "GCP cloud IP (34.x) inside sample.test.ts",
        file: "src/__tests__/sample.test.ts",
        content: `const ip = "${["34", "120", "55", "12"].join(".")}";\n`,
        expectPattern: /internal-leak.*1건/,
      },
      {
        name: "internal project slug inside sample.test.ts",
        file: "src/__tests__/sample.test.ts",
        content: `const proj = "${["cafe", "lua-prod"].join("")}";\n`,
        expectPattern: /internal-leak.*1건/,
      },
      {
        name: "real Tailscale hostname inside sample.test.ts",
        file: "src/__tests__/sample.test.ts",
        content: `const host = "${["box", "tail9f8a7b", "ts", "net"].join(".")}";\n`,
        expectPattern: /internal-leak.*1건/,
      },
      {
        name: "high-entropy non-fixture sk-proj key inside sample.test.ts",
        file: "src/__tests__/sample.test.ts",
        content: `const key = "${["sk-proj-", "K9mP4xQ7vR2wZ8nB5tY1c", "F6hJ3kL0pS9dG4uV7aE2qW"].join("")}";\n`,
        expectPattern: /\[openai\/anthropic key\]/,
      },
      {
        name: "real multi-line PEM private key block inside sample.test.ts",
        file: "src/__tests__/sample.test.ts",
        content: [
          `const pem = \``,
          ["-----BEGIN ", "RSA PRIVATE KEY-----"].join(""),
          ["MIIEpAIBAAKCAQEA7x9mK2pQ4vR8wZ", "1nB5tY3cF6hJ0kL9pS2dG4uV7aE2qW"].join(""),
          ["-----END ", "RSA PRIVATE KEY-----"].join(""),
          "`;\n",
        ].join("\n"),
        expectPattern: /secret\(키\/토큰\):/,
      },
      {
        name: "synthetic alice path still blocked in production source",
        file: "src/app.ts",
        content: `export const dir = "${["/home", "alice", "work"].join("/")}";\n`,
        expectPattern: /personal-path.*1건/,
      },
    ];

    for (const tc of leakCases) {
      it(`fails on ${tc.name}`, () => {
        withTempGitRepo({ [tc.file]: tc.content }, (dir) => {
          const res = runScanner(dir);
          assert.equal(res.status, 1, `expected exit 1 for ${tc.name}, got ${res.status}:\n${res.stdout}`);
          assert.match(res.stdout, tc.expectPattern);
        });
      });
    }
  });

  describe("false-positive regressions (must PASS with exit 0)", () => {
    it("allows SVG path decimal coordinates like 7.34.31.07.72", () => {
      withTempGitRepo(
        {
          "src/icon.tsx": `<svg><path d="M12 3.5C6.75 3.5 2.5 6.84 2.5 10.95c0 3.68 3.35 6.76 7.88 7.34.31.07.72" /></svg>\n`,
        },
        (dir) => {
          const res = runScanner(dir);
          assert.equal(res.status, 0, `expected exit 0, got ${res.status}:\n${res.stdout}`);
        },
      );
    });

    it("allows canonical RFC1918 CIDR documentation notations (10.0.0.0/8, 172.16.0.0/12, 192.168.0.0/16)", () => {
      withTempGitRepo(
        {
          "src/net.ts": [
            "// RFC1918 ranges: 10.0.0.0/8, 172.16.0.0/12, 192.168.0.0/16",
            "export const isLan = true;",
          ].join("\n"),
        },
        (dir) => {
          const res = runScanner(dir);
          assert.equal(res.status, 0, `expected exit 0, got ${res.status}:\n${res.stdout}`);
        },
      );
    });
  });
});
