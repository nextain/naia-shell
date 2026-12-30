#!/usr/bin/env node
// oss-readiness — deterministic OSS quality gate (content-based, not semantic).
// Hard gates (secrets/PII/personal-paths/internal-leak = must be 0) + onboarding checklist (score).
// usage: node oss-readiness.mjs <repo-path>
// Scans only tracked files (git ls-files) — i.e. what is actually public.
import { execSync } from "node:child_process";
import { existsSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { isCodeIdentifierShape } from "./lib/oss-token-shape.mjs";
import { keywordIn, skipBalanced, tokenizeRust } from "./lib/rust-tokens.mjs";

const repo = process.argv[2];
if (!repo) { console.error("usage: node oss-readiness.mjs <repo-path>"); process.exit(2); }

const sh = (cmd) => { try { return execSync(cmd, { cwd: repo, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }); } catch { return ""; } };
let trackedRaw = "";
try {
  trackedRaw = execSync("git ls-files -z", { cwd: repo, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
} catch (err) {
  const detail = err?.stderr ? String(err.stderr).trim() : (err?.message ?? String(err));
  console.error(`ERROR: failed to read tracked git inventory or inventory is empty (${detail})`);
  process.exit(1);
}
const tracked = trackedRaw.split("\0").filter(Boolean);
if (tracked.length === 0) {
  console.error("ERROR: failed to read tracked git inventory or inventory is empty (0 tracked files)");
  process.exit(1);
}

const SKIP_EXT = /\.(png|jpg|jpeg|gif|webp|ico|pdf|woff2?|ttf|eot|mp[34]|wav|zip|gz|wasm|node|lock)$/i;
const TEXT_SOURCE_EXT = /\.(?:[cm]?[jt]sx?|rs|json|md|ya?ml|sh|py|toml|css|html?|txt|env)$/i;
const SKIP_FILE = /(pnpm-lock\.yaml|package-lock\.json|Cargo\.lock|yarn\.lock|oss-readiness\.mjs|\.gitignore)$/;
const TEST_FILE = /(^|\/)(test|tests|__tests__|fixtures|mocks)\/|\.(test|spec)\.[cm]?[jt]sx?$/;
const DUMMY = /(example|dummy|placeholder|sample|your[-_]|<[A-Z_]+>|x{6,}|0{6,}|redacted|changeme|test[-_]|fake|REPLACE|deadbeef)/i;
const NUL = String.fromCharCode(0);

// Strictly synthetic test-only fixtures (NEVER applied to production source).
const TEST_SYNTHETIC_USERS = new Set([
  "alice", "bob", "charlie", "test", "secret", "demo", "example", "dev", "user", "ubuntu", "runner", "other",
]);
const ALLOWED_GENERIC_HOME_USERS = new Set(["runner", "user", "node", "ubuntu", "web_user", "default"]);
const ALLOWED_MACOS_HOME_USERS = new Set(["runner", "shared"]);
const PUBKEY_SKIPPABLE_RULES = new Set(["high-entropy-token(40+)", "quoted-long-hex(token)"]);
const RFC1918_CIDR_DOC = /^(?:10\.0\.0\.0\/8|172\.16\.0\.0\/12|192\.168\.0\.0\/16|100\.64\.0\.0\/10)(?!\d)/;
const RFC1918_PRIVATE_IP = /^(?:10\.\d{1,3}|172\.(?:1[6-9]|2\d|3[01])|192\.168)\.\d{1,3}\.\d{1,3}$/;
const CGNAT_PRIVATE_IP = /^100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.\d{1,3}\.\d{1,3}$/;
const CGNAT_DOC_EXAMPLES = new Set(["100.64.0.10"]);
const CGNAT_RANGE_BOUNDS = new Set(["100.64.0.0", "100.127.255.255"]);
const CGNAT_CIDR_DOC = /(?<![.\d])100\.64\.0\.0\/10(?!\d)/;
const TEST_PLACEHOLDER_TAILSCALE = /^[a-z0-9-]+\.(?:tailnet[a-z0-9]*|tail1234)\.ts\.net$/i;
const CANONICAL_TEST_VECTORS = new Set([
  // RFC 7636 Appendix B PKCE test vectors
  "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk",
  "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM",
  // ASN.1 PKCS#8 RSA header prefix (no key material)
  "MIIEvQIBADANBgkqhkiG9w0BAQEFAASCBKcwggSj",
  "nMIIEvQIBADANBgkqhkiG9w0BAQEFAASCBKcwggSj",
]);
const TEST_SEQUENTIAL_HEX = /(?:0123456789abcdef|f0e1d2c3b4a59687|1234567890|987654321|abcdef123456)/i;
const TEST_SYNTHETIC_KEY_MARKER = /(?:secret|must[-_]not|must[-_]never|never[-_]reach|local[-_]only|naia[-_]test|test[-_]key)/i;
const TEST_SYNTHETIC_ASSIGNED_MARKER = /(?:secret|token|tok[-_]|password|passwd|smoke|e2e|probe|never[-_]|must[-_]not|leak|persist|default[-_]base|alice|bob|123456|987654|abcdef|xyz|999|4444|8822|5544|9911|1225)/i;

const SECRET_RULES = [
  ["gateway-key(hex32.token)", /\b[a-f0-9]{32}\.[A-Za-z0-9_-]{12,}\b/g, false],
  ["openai/anthropic key", /\bsk-(?:proj-|ant-)?[A-Za-z0-9_-]{20,}\b/g, false],
  ["google-api-key", /\bAIza[0-9A-Za-z_-]{35}\b/g, false],
  ["github-token", /\bgh[pousr]_[A-Za-z0-9]{36,}\b/g, false],
  ["aws-access-key", /\bAKIA[0-9A-Z]{16}\b/g, false],
  ["jwt", /\beyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g, false],
  ["slack-token", /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/g, false],
  ["private-key-block", /-----BEGIN (?:RSA |EC |OPENSSH |PGP )?PRIVATE KEY-----/g, false],
  ["assigned-secret", /(?:api[_-]?key|secret|token|passwd|password|bearer|gwkey|gw_?key)["'\s:=]{1,4}["']([A-Za-z0-9_\-.\/+=]{24,})["']/gi, "ctx"],
  ["quoted-long-hex(token)", /["']([a-f0-9]{44,})["']/g, "ctx"], // 점없는 순수hex 토큰(고엔트로피 룰 사각 — 크로스리뷰 발견)
  ["high-entropy-token(40+)", /\b[A-Za-z0-9_-]{40,}\b/g, "entropy"],
];
const PATH_RULES = [
  ["unix-home", /(?<![A-Za-z0-9_.-])\/(?:var\/)?home\/([A-Za-z][A-Za-z0-9_-]{1,})(?:\/|(?=["'`\s,)\]}]|$))/g],
  ["macos-home", /(?<![A-Za-z0-9_.:-])\/Users\/([A-Za-z][A-Za-z0-9_-]{1,})(?:\/|(?=["'`\s,)\]}]|$))/g],
  ["windows-home", /[A-Za-z]:(?:\\\\|\\|\/)Users(?:\\\\|\\|\/)(?!Public\b|Default\b)([A-Za-z0-9][A-Za-z0-9_ -]{1,})/g],
];
const LEAK_RULES = [
  ["cloud-run-url", /\bhttps?:\/\/[^\s"'`<>]*\.run\.app\b/gi],
  ["internal-ax-portal", /\bax\.nextain\.io\b/gi],
  ["gcp-project-num", /\bprojects\/\d{9,}\b/g],
  ["biz-reg-no(KR)", /\b\d{3}-\d{2}-\d{5}\b/g],
  ["private/cloud-ip", /(?<![.\d])(?:10\.\d{1,3}|172\.(?:1[6-9]|2\d|3[01])|192\.168|34\.\d{1,3}|35\.\d{1,3}|100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7]))\.\d{1,3}\.\d{1,3}(?!\.\d)\b/g],
  ["tailscale-host", /\b[a-z0-9-]+\.tail[a-z0-9]+\.ts\.net\b/g],
  ["internal-project-slug", /\bcafelua(?:-prod|-dev|-db)?\b(?!-tarot\b)/g], // 메인테이너 내부 GCP 프로젝트 슬러그(bare — 크로스리뷰 발견; 공개 스토어 제품 슬러그 cafelua-tarot 제외)
  ["internal-workspace-drive", /[A-Za-z]:[/\\]+alpha-adk\b/gi],
];

function entropy(s) {
  const m = {}; for (const c of s) m[c] = (m[c] || 0) + 1;
  return -Object.values(m).reduce((a, n) => a + (n / s.length) * Math.log2(n / s.length), 0);
}
function decodesToText(tok) {
  // base64 → 출력가능 ASCII 텍스트(공백/단어 포함)면 인코딩된 텍스트/공개키 → 시크릿 아님.
  try {
    if (!/^[A-Za-z0-9+/]+=*$/.test(tok) || tok.length % 4 !== 0) return false;
    const d = Buffer.from(tok, "base64").toString("latin1");
    if (d.length < 6) return false;
    const printable = [...d].filter((c) => c >= " " && c <= "~").length / d.length;
    return printable > 0.85 && /[a-z]{3,}/i.test(d); // 단어 같은 게 보이면 텍스트
  } catch { return false; }
}
function looksSecret(tok) {
  if (DUMMY.test(tok)) return false;
  if (tok.includes("/")) return false;                 // 경로
  if ((tok.match(/-/g) || []).length >= 3) return false; // kebab 식별자(FR-COMPACT-...)
  if (decodesToText(tok)) return false;                // minisign/공개키·인코딩 텍스트
  if (isCodeIdentifierShape(tok)) return false;
  const hasU = /[A-Z]/.test(tok), hasL = /[a-z]/.test(tok), hasD = /\d/.test(tok);
  if (!(hasU && hasL && hasD)) return false; // exclude pure-hex SHA / lowercase IDs
  return entropy(tok) >= 4.2;
}
function isSyntheticTestSecret(name, val, line) {
  if (name === "jwt") {
    return val.includes(".eyJzdWIiOiIxMjM0NTY3ODkwIn0.");
  }
  if (name === "private-key-block") {
    return /-----BEGIN (?:RSA |EC |OPENSSH |PGP )?PRIVATE KEY-----\\nMIIE\.\.\.\\n-----END /.test(line);
  }
  if (name === "openai/anthropic key") {
    return DUMMY.test(val) || TEST_SEQUENTIAL_HEX.test(val) || TEST_SYNTHETIC_KEY_MARKER.test(val);
  }
  if (name === "assigned-secret") {
    if (CANONICAL_TEST_VECTORS.has(val) || TEST_SEQUENTIAL_HEX.test(val)) return true;
    return TEST_SYNTHETIC_ASSIGNED_MARKER.test(val) && !looksSecret(val);
  }
  if (name === "high-entropy-token(40+)") {
    if (CANONICAL_TEST_VECTORS.has(val)) return true;
    if (val === "dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U" && line.includes("eyJzdWIiOiIxMjM0NTY3ODkwIn0")) return true;
    return false;
  }
  return false;
}
const RUST_BLOCK_ITEM_KEYWORDS = new Set([
  "mod", "fn", "struct", "enum", "trait", "impl", "union", "macro_rules",
]);
const RUST_SEMI_ITEM_KEYWORDS = new Set([
  "use", "const", "static", "type", "let",
]);

function isCfgTestOuterAttr(tokens, i) {
  if (tokens[i]?.kind !== "punct" || tokens[i].text !== "#") return -1;
  if (tokens[i + 1]?.kind !== "punct" || tokens[i + 1].text !== "[") return -1;
  const attrEnd = skipBalanced(tokens, i + 1, "[", "]");
  if (attrEnd !== i + 7) return -1;
  if (
    tokens[i + 2]?.kind === "ident" && !tokens[i + 2].raw && tokens[i + 2].text === "cfg" &&
    tokens[i + 3]?.kind === "punct" && tokens[i + 3].text === "(" &&
    tokens[i + 4]?.kind === "ident" && !tokens[i + 4].raw && tokens[i + 4].text === "test" &&
    tokens[i + 5]?.kind === "punct" && tokens[i + 5].text === ")"
  ) {
    return attrEnd;
  }
  return -1;
}

function collectRustCfgTestSpans(source) {
  const tokens = tokenizeRust(source);
  const spans = [];

  for (let i = 0; i < tokens.length; i++) {
    const attrEnd = isCfgTestOuterAttr(tokens, i);
    if (attrEnd === -1) continue;

    // Advance past #[cfg(test)] and any immediately following stacked outer attributes #[...].
    let k = attrEnd;
    while (
      tokens[k]?.kind === "punct" &&
      tokens[k].text === "#" &&
      tokens[k + 1]?.kind === "punct" &&
      tokens[k + 1].text === "["
    ) {
      k = skipBalanced(tokens, k + 1, "[", "]");
    }
    if (k >= tokens.length) break;

    const itemStart = tokens[k].start;
    let sawBlockItem = false;
    let sawSemiItem = false;
    let inHeader = true;
    let j = k;

    while (j < tokens.length) {
      const t = tokens[j];
      if (t.kind === "punct") {
        if (t.text === "(") {
          j = skipBalanced(tokens, j, "(", ")");
          continue;
        }
        if (t.text === "[") {
          j = skipBalanced(tokens, j, "[", "]");
          continue;
        }
        if (t.text === ";") {
          spans.push([itemStart, t.end]);
          i = j;
          break;
        }
        if (t.text === "{") {
          const after = skipBalanced(tokens, j, "{", "}");
          if (sawSemiItem && !sawBlockItem) {
            j = after;
            continue;
          }
          if (tokens[after]?.kind === "punct" && tokens[after].text === ";") {
            spans.push([itemStart, tokens[after].end]);
            i = after;
          } else {
            spans.push([itemStart, tokens[after - 1].end]);
            i = after - 1;
          }
          break;
        }
        if (t.text === "=") {
          inHeader = false;
        } else if (t.text === ":") {
          if (tokens[j + 1]?.kind === "punct" && tokens[j + 1].text === ":") {
            j += 2;
            continue;
          }
          inHeader = false;
        }
      } else if (inHeader) {
        if (keywordIn(t, RUST_BLOCK_ITEM_KEYWORDS)) sawBlockItem = true;
        else if (keywordIn(t, RUST_SEMI_ITEM_KEYWORDS)) sawSemiItem = true;
      }
      j += 1;
    }

    if (j >= tokens.length) break;
  }

  return spans;
}

function isOffsetInSpans(spans, start, end) {
  let lo = 0;
  let hi = spans.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const [spanStart, spanEnd] = spans[mid];
    if (start < spanStart) {
      hi = mid - 1;
    } else if (start >= spanEnd) {
      lo = mid + 1;
    } else {
      return end <= spanEnd;
    }
  }
  return false;
}
const DUMMY_BIZ = new Set(["123-45-67890", "000-00-00000", "111-11-11111", "123-45-67891"]);

const findings = { secrets: [], paths: [], leaks: [] };
const emailByFile = {};
const EMAIL = /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g;

for (const f of tracked) {
  if (SKIP_EXT.test(f) || SKIP_FILE.test(f)) continue;
  const p = join(repo, f);
  let body; try { if (statSync(p).size > 2_000_000) continue; body = readFileSync(p, "utf8"); } catch { continue; }
  if (body.indexOf(NUL) !== -1) {
    if (!TEXT_SOURCE_EXT.test(f)) continue; // binary (nul byte)
    body = body.replaceAll(NUL, " ");
  }
  const lines = body.split("\n");
  const isRustFile = f.endsWith(".rs");
  const isTestFile = !isRustFile && TEST_FILE.test(f);
  const rustTestSpans = isRustFile ? collectRustCfgTestSpans(body) : null;
  let lineOffset = 0;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const currentLineOffset = lineOffset;
    lineOffset += line.length + 1;
    const isMatchInTest = (matchIndex, matchLength) => {
      if (isTestFile) return true;
      if (!rustTestSpans) return false;
      const start = currentLineOffset + matchIndex;
      return isOffsetInSpans(rustTestSpans, start, start + matchLength);
    };
    const isPubkey = /pub(lic)?[_-]?key/i.test(line); // 공개키 라인: 엔트로피/순수hex 규칙만 면제 (결정론적 시크릿 규칙은 우회 금지)
    for (const [name, re, mode] of SECRET_RULES) {
      if (isPubkey && PUBKEY_SKIPPABLE_RULES.has(name)) continue;
      re.lastIndex = 0; let m;
      while ((m = re.exec(line))) {
        const val = m[1] ?? m[0];
        if (mode === "entropy" && !looksSecret(val)) continue;
        if (mode === "ctx" && DUMMY.test(val)) continue;
        // quoted-long-hex: 표준 해시(SHA-1=40, SHA-256=64) 또는 해시 컨텍스트 = 시크릿 아님(탐지용 다이제스트).
        if (name === "quoted-long-hex(token)" && (val.length === 40 || val.length === 64 || /sha-?\d|hash|digest|checksum|fingerprint|integrity/i.test(line))) continue;
        if (isMatchInTest(m.index, m[0].length) && isSyntheticTestSecret(name, val, line)) continue;
        findings.secrets.push({ file: f, line: i + 1, rule: name, val: val.slice(0, 10) + "..." });
        break;
      }
    }
    for (const [name, re] of PATH_RULES) {
      re.lastIndex = 0; let m;
      while ((m = re.exec(line))) {
        const user = (m[1] ?? "").trim().toLowerCase();
        if (name === "unix-home" && ALLOWED_GENERIC_HOME_USERS.has(user)) continue;
        if (name === "macos-home" && ALLOWED_MACOS_HOME_USERS.has(user)) continue;
        if (isMatchInTest(m.index, m[0].length) && TEST_SYNTHETIC_USERS.has(user)) continue;
        findings.paths.push({ file: f, line: i + 1, rule: name, val: line.trim().slice(0, 60) });
        break;
      }
    }
    for (const [name, re] of LEAK_RULES) {
      re.lastIndex = 0; let m;
      while ((m = re.exec(line))) {
        const val = m[0];
        if (name === "biz-reg-no(KR)" && DUMMY_BIZ.has(val)) continue;
        const inTest = isMatchInTest(m.index, val.length);
        if (name === "private/cloud-ip") {
          if (RFC1918_CIDR_DOC.test(line.slice(m.index))) continue;
          if (CGNAT_DOC_EXAMPLES.has(val)) continue;
          if (CGNAT_RANGE_BOUNDS.has(val) && CGNAT_CIDR_DOC.test(line)) continue;
          if (inTest && (RFC1918_PRIVATE_IP.test(val) || CGNAT_PRIVATE_IP.test(val))) continue;
        }
        if (name === "tailscale-host") {
          if (val.toLowerCase() === "my-pc.tailnet.ts.net") continue;
          if (inTest && TEST_PLACEHOLDER_TAILSCALE.test(val)) continue;
        }
        findings.leaks.push({ file: f, line: i + 1, rule: name, val: val.slice(0, 48) });
        break;
      }
    }
  }
  const emails = [...new Set((body.match(EMAIL) || []).filter((e) => !/(example|test|noreply|your|sample)\./i.test(e)))];
  if (emails.length) emailByFile[f] = emails;
}
const piiFiles = Object.entries(emailByFile).filter(([, e]) => e.length >= 4);

const has = (rel) => existsSync(join(repo, rel));
const pkg = (() => { try { return JSON.parse(readFileSync(join(repo, "package.json"), "utf8")); } catch { return null; } })();
const wf = sh("git ls-files -z .github/workflows").split("\0").filter(Boolean);
const wfBody = wf.map((w) => { try { return readFileSync(join(repo, w), "utf8"); } catch { return ""; } }).join("\n");
const remote = sh("git remote get-url origin").trim();
const contribPath = has("CONTRIBUTING.md") ? "CONTRIBUTING.md" : has(".github/CONTRIBUTING.md") ? ".github/CONTRIBUTING.md" : null;
const contrib = contribPath ? readFileSync(join(repo, contribPath), "utf8") : "";
const cloneUrl = (contrib.match(/git clone\s+(\S+)/) || [])[1];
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
const remoteSlug = normalizeRepoSlug(remote);
const cloneSlug = normalizeRepoSlug(cloneUrl);
const checklist = [
  ["LICENSE 존재", has("LICENSE") || has("LICENSE.md")],
  ["README 존재", has("README.md")],
  ["CONTRIBUTING 존재", !!contribPath],
  ["전제조건 고정(engines/.nvmrc/toolchain)", !!(pkg?.engines || has(".nvmrc") || has(".node-version") || has("rust-toolchain.toml"))],
  ["CI가 테스트 실행", /(pnpm (run )?test|vitest|npm test|cargo test|playwright test)\b/.test(wfBody)],
  [".env.example 존재", has(".env.example") || has(".env.sample")],
  ["clone URL = remote 일치", !cloneUrl || (Boolean(remoteSlug) && remoteSlug === cloneSlug)],
];

const hard = {
  "secret(키/토큰)": findings.secrets,
  "personal-path(개인 절대경로)": findings.paths,
  "3rd-party-PII(이메일 명단)": piiFiles.map(([f, e]) => ({ file: f, line: 0, rule: e.length + " emails", val: e.slice(0, 2).join(",") })),
  "internal-leak(URL/IP/proj/biz/tailscale)": findings.leaks,
};
const repoName = remote.split("/").pop()?.replace(/\.git$/, "") || repo;
console.log("\n====== OSS-READINESS: " + repoName + " ======");
let hardFail = 0;
console.log("\n[HARD GATE — 전부 0 이어야 공개 가능]");
for (const [k, arr] of Object.entries(hard)) {
  if (arr.length) hardFail += arr.length;
  console.log("  " + (arr.length === 0 ? "PASS " : "FAIL ") + k + ": " + arr.length + "건");
  arr.slice(0, 6).forEach((x) => console.log("       - " + x.file + (x.line ? ":" + x.line : "") + " [" + x.rule + "] " + x.val));
  if (arr.length > 6) console.log("       ... +" + (arr.length - 6) + "건");
}
console.log("\n[온보딩 체크리스트 — 품질]");
let pass = 0;
for (const [k, ok] of checklist) { if (ok) pass++; console.log("  " + (ok ? "[x] " : "[ ] ") + k); }
console.log("\n  품질: " + pass + "/" + checklist.length + "  |  하드게이트: " + (hardFail === 0 ? "PASS" : "FAIL(" + hardFail + ")"));
console.log("  판정: " + (hardFail > 0 ? "공개 불가(하드게이트 미달)" : pass >= 6 ? "공개 가능(품질 양호)" : "공개 가능하나 품질 보완") + "\n");
process.exit(hardFail > 0 ? 1 : 0);
