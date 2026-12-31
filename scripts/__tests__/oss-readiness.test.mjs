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

function normalizeRepoSlug(url) {
  if (typeof url !== "string") return "";
  const trimmed = url.trim();
  if (!trimmed) return "";
  const scpMatch = trimmed.match(/^(?:[^@\s]+@)?([^:/\s]+):([^/\s].*)$/);
  if (scpMatch && !trimmed.includes("://")) {
    const host = scpMatch[1].toLowerCase();
    const pathPart = scpMatch[2].replace(/\/+$/, "").replace(/\.git$/i, "").replace(/^\/+/, "");
    return `${host}/${pathPart}`.toLowerCase();
  }
  const isSshScheme = /^ssh:\/\//i.test(trimmed);
  let normalized = trimmed.replace(/^(?:https?|ssh):\/\/(?:[^@/\s]+@)?/i, "");
  if (isSshScheme) {
    normalized = normalized.replace(/^([^:/\s]+):22(?=\/)/i, "$1");
  }
  return normalized
    .replace(/\/+$/, "")
    .replace(/\.git$/i, "")
    .toLowerCase();
}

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
  it("passes the repository itself with 0 hard-gate findings and >= 6/7 onboarding score (7/7 on canonical origin)", () => {
    const res = runScanner(REPO_ROOT);
    assert.equal(res.status, 0, `expected exit 0, got ${res.status}:\n${res.stdout}\n${res.stderr}`);
    assert.match(res.stdout, /하드게이트:\s*PASS/);
    const scoreMatch = res.stdout.match(/품질:\s*(\d+)\/7/);
    assert.ok(scoreMatch, `expected quality score in output:\n${res.stdout}`);
    const score = Number.parseInt(scoreMatch[1], 10);
    assert.ok(score >= 6, `expected onboarding score >= 6/7, got ${score}/7:\n${res.stdout}`);
    let originUrl = "";
    try {
      originUrl = execFileSync("git", ["remote", "get-url", "origin"], {
        cwd: REPO_ROOT,
        encoding: "utf8",
      }).trim();
    } catch {
      originUrl = "";
    }
    if (normalizeRepoSlug(originUrl) === "github.com/nextain/naia-shell") {
      assert.equal(score, 7, `expected exact 7/7 on canonical nextain/naia-shell origin:\n${res.stdout}`);
    }
    assert.match(res.stdout, /판정:\s*공개 가능\(품질 양호\)/);
  });

  for (const tc of [
    {
      name: "canonical HTTPS origin",
      originUrl: "https://github.com/nextain/naia-shell.git",
      expectedScore: 7,
    },
    {
      name: "canonical SSH origin",
      originUrl: "git@github.com:nextain/naia-shell.git",
      expectedScore: 7,
    },
    {
      name: "fork HTTPS origin",
      originUrl: "https://github.com/example-fork/naia-shell.git",
      expectedScore: 6,
    },
    {
      name: "lookalike owner suffix fork HTTPS origin",
      originUrl: "https://github.com/example-nextain/naia-shell.git",
      expectedScore: 6,
    },
    {
      name: "canonical ssh:// origin",
      originUrl: "ssh://git@github.com/nextain/naia-shell.git",
      expectedScore: 7,
    },
    {
      name: "canonical ssh:// origin with explicit :22 port",
      originUrl: "ssh://git@github.com:22/nextain/naia-shell.git",
      expectedScore: 7,
    },
    {
      name: "lookalike owner suffix fork ssh:// origin",
      originUrl: "ssh://git@github.com/example-nextain/naia-shell.git",
      expectedScore: 6,
    },
  ]) {
    it(`scores ${tc.expectedScore}/7 on an isolated fixture with ${tc.name} (${tc.originUrl})`, () => {
      withTempGitRepo(
        {
          LICENSE: "Apache-2.0\n",
          "README.md": "# Fixture Repo\n",
          "CONTRIBUTING.md": "Clone via:\n```sh\ngit clone https://github.com/nextain/naia-shell.git\n```\n",
          "package.json": JSON.stringify({ name: "fixture", engines: { node: ">=22" } }, null, 2),
          ".github/workflows/ci.yml": "name: CI\non: [push]\njobs:\n  test:\n    runs-on: ubuntu-latest\n    steps:\n      - run: pnpm test\n",
          ".env.example": "NAIA_ENV=development\n",
          "src/index.ts": "export const ready = true;\n",
        },
        (dir) => {
          execFileSync("git", ["remote", "add", "origin", tc.originUrl], {
            cwd: dir,
          });
          const res = runScanner(dir);
          assert.equal(res.status, 0, `expected exit 0, got ${res.status}:\n${res.stdout}\n${res.stderr}`);
          assert.match(res.stdout, /하드게이트:\s*PASS/);
          assert.match(res.stdout, new RegExp(`품질:\\s*${tc.expectedScore}\\/7`));
          assert.match(res.stdout, /판정:\s*공개 가능\(품질 양호\)/);
        },
      );
    });
  }

  describe("adversarial negative leak cases (must FAIL with exit 1 even inside test files)", () => {
    const leakCases = [
      {
        name: "real maintainer unix home path inside sample.test.ts",
        file: "src/__tests__/sample.test.ts",
        content: `const p = "${["/home", "nextain", "work", "secret"].join("/")}";\n`,
        expectPattern: /\[unix-home\]/,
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
        expectPattern: /\[cloud-run-url\]/,
      },
      {
        name: "GCP cloud IP (34.x) inside sample.test.ts",
        file: "src/__tests__/sample.test.ts",
        content: `const ip = "${["34", "120", "55", "12"].join(".")}";\n`,
        expectPattern: /\[private\/cloud-ip\]/,
      },
      {
        name: "internal project slug inside sample.test.ts",
        file: "src/__tests__/sample.test.ts",
        content: `const proj = "${["cafe", "lua-prod"].join("")}";\n`,
        expectPattern: /\[internal-project-slug\]/,
      },
      {
        name: "real Tailscale hostname inside sample.test.ts",
        file: "src/__tests__/sample.test.ts",
        content: `const host = "${["box", "tail9f8a7b", "ts", "net"].join(".")}";\n`,
        expectPattern: /\[tailscale-host\]/,
      },
      {
        name: "high-entropy non-fixture sk-proj key inside sample.test.ts",
        file: "src/__tests__/sample.test.ts",
        content: `const key = "${["sk-proj-", "K9mP4xQ7vR2wZ8nB5tY1c", "F6hJ3kL0pS9dG4uV7aE2qW"].join("")}";\n`,
        expectPattern: /\[openai\/anthropic key\]/,
      },
      {
        name: "synthetic alice path still blocked in production source",
        file: "src/app.ts",
        content: `export const dir = "${["/home", "alice", "work"].join("/")}";\n`,
        expectPattern: /\[unix-home\]/,
      },
      {
        name: "Google API key on a line mentioning public_key (no isPubkey bypass)",
        file: "src/app.ts",
        content: `const k = "${["AI", "zaSyA1B2C3D4E5F6G7H8I9J0K1L2M3N4O5P6Q"].join("")}"; // public_key\n`,
        expectPattern: /\[google-api-key\]/,
      },
      {
        name: "mixed-case macOS home path",
        file: "src/app.ts",
        content: `export const p = "${["/Users", "Luke", "work", "secret"].join("/")}";\n`,
        expectPattern: /\[macos-home\]/,
      },
      {
        name: "forward-slash Windows home path",
        file: "src/app.ts",
        content: `export const p = "${["C:", "Users", "Luke", "work", "secret"].join("/")}";\n`,
        expectPattern: /\[windows-home\]/,
      },
      {
        name: "numeric-leading Windows username path",
        file: "src/app.ts",
        content: `export const p = ${JSON.stringify(["C:", "Users", "2070", "Documents"].join("\\"))};\n`,
        expectPattern: /\[windows-home\]/,
      },
      {
        name: "forward-slash Windows tester home path in non-test JSON file",
        file: ".agents/context/status.json",
        content: `{"path": "${["C:", "Users", "tester", "AppData", "Local"].join("/")}"}\n`,
        expectPattern: /\[windows-home\]/,
      },
      {
        name: "truncated Cloud Run URL with ellipsis (...run.app)",
        file: "src/app.ts",
        content: `export const u = "${["https://example-gateway-000000000000", "run.app"].join("...")}";\n`,
        expectPattern: /\[cloud-run-url\]/,
      },
      {
        name: "internal ax portal URL",
        file: "src/app.ts",
        content: `export const u = "${["https://ax", "nextain", "io/d/000000"].join(".")}";\n`,
        expectPattern: /\[internal-ax-portal\]/,
      },
      {
        name: "Tailscale CGNAT IP in production code",
        file: "src/app.ts",
        content: `export const ip = "${["100", "88", "12", "34"].join(".")}";\n`,
        expectPattern: /\[private\/cloud-ip\]/,
      },
      {
        name: "standalone CGNAT upper bound (100.127.255.255) without CIDR range in production code",
        file: "src/app.ts",
        content: `export const ip = "${["100", "127", "255", "255"].join(".")}";\n`,
        expectPattern: /\[private\/cloud-ip\]/,
      },
      {
        name: "standalone CGNAT lower bound (100.64.0.0) without CIDR range in production code",
        file: "src/app.ts",
        content: `export const ip = "${["100", "64", "0", "0"].join(".")}";\n`,
        expectPattern: /\[private\/cloud-ip\]/,
      },
      {
        name: "bare unix home path without trailing slash",
        file: "src/app.ts",
        content: `export const home = "${["/home", "luke"].join("/")}";\n`,
        expectPattern: /\[unix-home\]/,
      },
      {
        name: "bare macOS home path without trailing slash",
        file: "src/app.ts",
        content: `export const home = "${["/Users", "Luke"].join("/")}";\n`,
        expectPattern: /\[macos-home\]/,
      },
      {
        name: "lowercase Windows drive home path",
        file: "src/app.ts",
        content: `export const p = "${["c:", "Users", "Luke", "foo"].join("\\\\")}";\n`,
        expectPattern: /\[windows-home\]/,
      },
      {
        name: "escaped Windows internal alpha-adk workspace path inside test file",
        file: "src/__tests__/sample.test.ts",
        content: `export const ws = "${["D:", "alpha-adk"].join("\\\\")}";\n`,
        expectPattern: /\[internal-workspace-drive\]/,
      },
      {
        name: "forward-slash Windows internal alpha-adk workspace path",
        file: "src/app.ts",
        content: `export const ws = "${["D:", "alpha-adk", "projects"].join("/")}";\n`,
        expectPattern: /\[internal-workspace-drive\]/,
      },
      {
        name: "Unicode (Korean) tracked filename containing a leak (no git ls-files C-quoting skip)",
        file: "src/한글.ts",
        content: `export const ws = "${["D:", "alpha-adk"].join("\\\\")}";\n`,
        expectPattern: /\[internal-workspace-drive\]/,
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

    it("fails closed on non-git directory and empty git repository", () => {
      const nonGitDir = mkdtempSync(join(tmpdir(), "oss-readiness-nongit-"));
      try {
        writeFileSync(join(nonGitDir, "index.ts"), "export const ok = 1;\n", "utf8");
        const res = runScanner(nonGitDir);
        assert.notEqual(res.status, 0, `expected non-zero exit for non-git dir, got ${res.status}:\n${res.stdout}\n${res.stderr}`);
        assert.match(res.stderr, /failed to read tracked git inventory/i);
      } finally {
        rmSync(nonGitDir, { recursive: true, force: true });
      }

      const emptyGitDir = mkdtempSync(join(tmpdir(), "oss-readiness-emptygit-"));
      try {
        execFileSync("git", ["init", "-q"], { cwd: emptyGitDir });
        const res = runScanner(emptyGitDir);
        assert.notEqual(res.status, 0, `expected non-zero exit for empty git repo, got ${res.status}:\n${res.stdout}\n${res.stderr}`);
        assert.match(res.stderr, /inventory is empty/i);
      } finally {
        rmSync(emptyGitDir, { recursive: true, force: true });
      }
    });

    it("scans .ts files containing literal NUL bytes instead of skipping them", () => {
      const nul = String.fromCharCode(0);
      const content = [
        `export const pad = "a${nul}b";`,
        `export const k = "${["AI", "zaSyA1B2C3D4E5F6G7H8I9J0K1L2M3N4O5P6Q"].join("")}";`,
        `export const p = "${["/home", "luke", "secret"].join("/")}";`,
        "",
      ].join("\n");
      withTempGitRepo({ "src/nul-payload.ts": content }, (dir) => {
        const res = runScanner(dir);
        assert.equal(res.status, 1, `expected exit 1 for NUL-containing .ts file, got ${res.status}:\n${res.stdout}`);
        assert.match(res.stdout, /\[google-api-key\]/);
        assert.match(res.stdout, /\[unix-home\]/);
      });
    });

    it("reports only windows-home (0 duplicate macos-home matches) for forward-slash Windows drive path", () => {
      const content = `export const p = "${["C:", "Users", "Luke", "work"].join("/")}";\n`;
      withTempGitRepo({ "src/win-path.ts": content }, (dir) => {
        const res = runScanner(dir);
        assert.equal(res.status, 1, `expected exit 1 for forward-slash Windows home path, got ${res.status}:\n${res.stdout}`);
        assert.match(res.stdout, /\[windows-home\]/);
        assert.doesNotMatch(res.stdout, /\[macos-home\]/);
        assert.match(res.stdout, /personal-path\(개인 절대경로\):\s*1건/);
      });
    });

    it("fails specifically on [private-key-block] for multiline PEM with low-entropy body (and passes without PEM header)", () => {
      const lowEntropyBody = [
        "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA",
        "BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB",
        "CCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCC",
      ];
      const withHeader = [
        "const pem = `",
        ["-----BEGIN ", "RSA PRIVATE KEY-----"].join(""),
        ...lowEntropyBody,
        ["-----END ", "RSA PRIVATE KEY-----"].join(""),
        "`;\n",
      ].join("\n");
      const withoutHeader = [
        "const pem = `",
        ...lowEntropyBody,
        "`;\n",
      ].join("\n");

      withTempGitRepo({ "src/__tests__/sample.test.ts": withHeader }, (dir) => {
        const res = runScanner(dir);
        assert.equal(res.status, 1, `expected exit 1 for multiline PEM, got ${res.status}:\n${res.stdout}`);
        assert.ok(
          res.stdout.includes("[private-key-block]"),
          `expected [private-key-block] in output:\n${res.stdout}`,
        );
      });

      withTempGitRepo({ "src/__tests__/sample.test.ts": withoutHeader }, (dir) => {
        const res = runScanner(dir);
        assert.equal(
          res.status,
          0,
          `expected exit 0 when PEM header is removed (body must not trigger high-entropy), got ${res.status}:\n${res.stdout}`,
        );
      });
    });
  });

  describe("Rust #[cfg(test)] item boundary regressions", () => {
    it("fails on production leak after single-line #[cfg(test)] use item", () => {
      const rs = [
        "#[cfg(test)] use crate::fixture;",
        `fn prod() { let ip = "${["192", "168", "1", "99"].join(".")}"; }`,
        "",
      ].join("\n");
      withTempGitRepo({ "src/lib.rs": rs }, (dir) => {
        const res = runScanner(dir);
        assert.equal(res.status, 1, `expected exit 1 for prod leak after #[cfg(test)] use, got ${res.status}:\n${res.stdout}`);
        assert.ok(
          res.stdout.includes("[private/cloud-ip]"),
          `expected [private/cloud-ip] in output:\n${res.stdout}`,
        );
      });
    });

    it("fails on production leak after multi-line #[cfg(test)] use group", () => {
      const rs = [
        "#[cfg(test)]",
        "use crate::{",
        "    a,",
        "    b,",
        "};",
        `fn prod() { let ip = "${["192", "168", "1", "99"].join(".")}"; }`,
        "",
      ].join("\n");
      withTempGitRepo({ "src/lib.rs": rs }, (dir) => {
        const res = runScanner(dir);
        assert.equal(res.status, 1, `expected exit 1 for prod leak after multi-line #[cfg(test)] use, got ${res.status}:\n${res.stdout}`);
        assert.ok(
          res.stdout.includes("[private/cloud-ip]"),
          `expected [private/cloud-ip] in output:\n${res.stdout}`,
        );
      });
    });

    it("allows private IP inside #[cfg(test)] mod tests alone, but fails on prod_after following it", () => {
      const testOnlyRs = [
        "#[cfg(test)]",
        "mod tests {",
        `  fn helper() { let ip = "${["192", "168", "1", "99"].join(".")}"; }`,
        "}",
        "",
      ].join("\n");
      const withProdAfterRs = [
        testOnlyRs.trimEnd(),
        `fn prod_after() { let ip = "${["192", "168", "1", "88"].join(".")}"; }`,
        "",
      ].join("\n");

      withTempGitRepo({ "src/lib.rs": testOnlyRs }, (dir) => {
        const res = runScanner(dir);
        assert.equal(res.status, 0, `expected exit 0 for #[cfg(test)] mod tests alone, got ${res.status}:\n${res.stdout}`);
      });

      withTempGitRepo({ "src/lib.rs": withProdAfterRs }, (dir) => {
        const res = runScanner(dir);
        assert.equal(res.status, 1, `expected exit 1 for prod_after leak, got ${res.status}:\n${res.stdout}`);
        assert.ok(
          res.stdout.includes("[private/cloud-ip]"),
          `expected [private/cloud-ip] in output:\n${res.stdout}`,
        );
        assert.ok(
          res.stdout.includes("src/lib.rs:5"),
          `expected finding on line 5 (prod_after):\n${res.stdout}`,
        );
      });
    });

    it("fails on production leak after multiline normal string containing '{' inside #[cfg(test)] mod", () => {
      const rs = [
        "#[cfg(test)]",
        "mod tests {",
        '  const S: &str = "line one {',
        'line two";',
        "}",
        `fn prod() { let ip = "${["192", "168", "1", "99"].join(".")}"; }`,
        "",
      ].join("\n");
      withTempGitRepo({ "src/lib.rs": rs }, (dir) => {
        const res = runScanner(dir);
        assert.equal(res.status, 1, `expected exit 1 after multiline string with '{', got ${res.status}:\n${res.stdout}`);
        assert.ok(
          res.stdout.includes("[private/cloud-ip]"),
          `expected [private/cloud-ip] in output:\n${res.stdout}`,
        );
      });
    });

    it("fails on production leak after multiline raw string containing '{' inside #[cfg(test)] mod", () => {
      const rs = [
        "#[cfg(test)]",
        "mod tests {",
        '  const S: &str = r#"raw line one {',
        'raw line two"#;',
        "}",
        `fn prod() { let ip = "${["192", "168", "1", "99"].join(".")}"; }`,
        "",
      ].join("\n");
      withTempGitRepo({ "src/lib.rs": rs }, (dir) => {
        const res = runScanner(dir);
        assert.equal(res.status, 1, `expected exit 1 after multiline raw string with '{', got ${res.status}:\n${res.stdout}`);
        assert.ok(
          res.stdout.includes("[private/cloud-ip]"),
          `expected [private/cloud-ip] in output:\n${res.stdout}`,
        );
      });
    });

    it("fails on same-line trailing production code after #[cfg(test)] use item", () => {
      const rs = `#[cfg(test)] use crate::fixture; fn prod() { let ip = "${["192", "168", "1", "99"].join(".")}"; }\n`;
      withTempGitRepo({ "src/lib.rs": rs }, (dir) => {
        const res = runScanner(dir);
        assert.equal(res.status, 1, `expected exit 1 for same-line trailing prod after #[cfg(test)] use, got ${res.status}:\n${res.stdout}`);
        assert.ok(
          res.stdout.includes("[private/cloud-ip]"),
          `expected [private/cloud-ip] in output:\n${res.stdout}`,
        );
      });
    });

    it("fails on same-line trailing production code after #[cfg(test)] mod block containing allowed test IP", () => {
      const rs = `#[cfg(test)] mod t { const A: &str = "${["192", "168", "1", "10"].join(".")}"; } fn prod() { const B: &str = "${["192", "168", "1", "99"].join(".")}"; }\n`;
      withTempGitRepo({ "src/lib.rs": rs }, (dir) => {
        const res = runScanner(dir);
        assert.equal(res.status, 1, `expected exit 1 for same-line trailing prod after #[cfg(test)] mod, got ${res.status}:\n${res.stdout}`);
        assert.ok(
          res.stdout.includes("[private/cloud-ip]"),
          `expected [private/cloud-ip] in output:\n${res.stdout}`,
        );
      });
    });

    it("fails on same-line trailing production code after #[cfg(test)] use group", () => {
      const rs = `#[cfg(test)] use crate::{a, b}; fn prod() { let ip = "${["192", "168", "1", "99"].join(".")}"; }\n`;
      withTempGitRepo({ "src/lib.rs": rs }, (dir) => {
        const res = runScanner(dir);
        assert.equal(res.status, 1, `expected exit 1 for same-line trailing prod after #[cfg(test)] use group, got ${res.status}:\n${res.stdout}`);
        assert.ok(
          res.stdout.includes("[private/cloud-ip]"),
          `expected [private/cloud-ip] in output:\n${res.stdout}`,
        );
      });
    });

    it("requires explicit #[cfg(test)] spans for .rs files even under test-named directories like src/tests/service.rs", () => {
      const unannotatedRs = `fn prod() { let ip = "${["192", "168", "1", "99"].join(".")}"; }\n`;
      const annotatedRs = [
        "#[cfg(test)]",
        "mod tests {",
        `  fn prod() { let ip = "${["192", "168", "1", "99"].join(".")}"; }`,
        "}",
        "",
      ].join("\n");

      withTempGitRepo({ "src/tests/service.rs": unannotatedRs }, (dir) => {
        const res = runScanner(dir);
        assert.equal(res.status, 1, `expected exit 1 for unannotated src/tests/service.rs, got ${res.status}:\n${res.stdout}`);
        assert.ok(
          res.stdout.includes("[private/cloud-ip]"),
          `expected [private/cloud-ip] in output:\n${res.stdout}`,
        );
      });

      withTempGitRepo({ "src/tests/service.rs": annotatedRs }, (dir) => {
        const res = runScanner(dir);
        assert.equal(res.status, 0, `expected exit 0 for #[cfg(test)]-wrapped src/tests/service.rs, got ${res.status}:\n${res.stdout}`);
      });
    });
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

    it("allows canonical RFC1918 and CGNAT CIDR docs and RFC 6598 example IP (100.64.0.0/10, 100.64.0.10)", () => {
      withTempGitRepo(
        {
          "src/net.ts": [
            "// RFC1918 ranges: 10.0.0.0/8, 172.16.0.0/12, 192.168.0.0/16, 100.64.0.0/10",
            "// CGNAT 100.64.0.0/10 (100.64.0.0 – 100.127.255.255)",
            "// Example Tailscale CGNAT doc IP: 100.64.0.10",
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
