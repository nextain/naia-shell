# Benchmarking the Naia Local Harness (`naia-local-bench`)

`scripts/naia-local-bench.mjs` is a zero-external-dependency CLI benchmark suite for measuring the local execution harness (`@nextain/naia-bridge`, `@nextain/naia-mcp`, and `edge-clock/v1`) reproducibly on any developer machine or CI runner.

## What It Measures

Local agent harnesses are bounded by more than raw model tokens/sec. `naia-local-bench` executes real compiled workspace packages over ephemeral loopback sockets (`127.0.0.1:0`) and temporary directories across 4 suites:

1. **`bridge_control_plane`**
   - Measures `createBridgeServer` cold-start time (`coldStartMs`).
   - Measures `GET /v1/health` latency (`min`, `p50`, `p95`, `max`, `avg`).
   - Measures `POST /v1/pair/exchange` round-trip latency and verifies bearer token issuance.
2. **`mcp_skill_router`**
   - Indexes a synthetic multi-tier `SKILL.md` corpus (`official`, `workspace`, `external`) with configurable `--skill-count`.
   - Measures cold `listIndex()` latency, `search()` latency, `load()` latency, and top-1 query accuracy (`%`).
   - Computes dynamic prompt-byte savings (`promptBytesSavedPct`) comparing metadata + top-1 skill loading against full-corpus prompt injection.
   - Verifies the fail-closed `external` trust gate (`allowExternal: false` must block with `external_skill_requires_approval` and return no content).
3. **`mcp_local_kb_memory`**
   - Measures native `KbStore.readDocument` latency across `.md`, compressed `.docx`, and compressed `.hwpx` fixtures.
   - Verifies ZIP-bomb rejection when an archive entry inflates beyond the 2 MiB uncompressed XML safety cap (`zipBombBlocked`, with the exact enforced error string captured in `zipBombError`).
   - Measures `MemoryStore` end-to-end `saveMemory` -> `searchMemory` -> `deleteMemory` CRUD cycle latency and deletion integrity.
4. **`edge_clock_and_local_llm`**
   - Pairs an `edge` client (`edge:clock` scope) and verifies scope isolation (`POST /v1/exec` and `GET /v1/browser/status` must return HTTP `403`).
   - Measures `GET /v1/edge/clock/sync` and `POST /v1/edge/clock/turn` latency against either an ephemeral loopback mock OpenAI server (`--mock`) or a live local OpenAI-compatible runtime (`--local-llm`).
   - Verifies compact JSON response payload budget (`<= 512` bytes) and clean tag stripping (no raw `<think>` or `[[gesture:...]]` leaks in `caption`).

## Prerequisites

- **Node.js `>= 22.0.0`**
- Compiled workspace packages:

```bash
pnpm --filter @nextain/naia-mcp build && pnpm --filter @nextain/naia-bridge build
```

## Quickstart

### 1. Deterministic Offline / CI Mode (`--mock`)

Runs the full 4-suite benchmark without requiring a GPU, local model weights, or network access:

```bash
# Via pnpm script
pnpm run bench:local -- --mock --iterations 10 --skill-count 32 --format markdown

# Or directly with Node
node scripts/naia-local-bench.mjs --mock --iterations 10 --skill-count 32 --format markdown
```

### 2. Live Local LLM Mode (`--local-llm`)

Measure real end-to-end `edge-clock/v1` turn latency against any local OpenAI-compatible server (Ollama, `llama-server`, vLLM, or LM Studio):

```bash
# Ollama (default port 11434)
node scripts/naia-local-bench.mjs \
  --local-llm http://127.0.0.1:11434 \
  --model llama3.2:3b \
  --iterations 5

# llama.cpp llama-server (default port 8080)
node scripts/naia-local-bench.mjs \
  --local-llm http://127.0.0.1:8080 \
  --model qwen2.5-3b-instruct \
  --iterations 5
```

### 3. Exporting JSON and Markdown Reports

```bash
node scripts/naia-local-bench.mjs \
  --mock \
  --iterations 10 \
  --skill-count 64 \
  --format both \
  --json ./bench-report.json \
  --markdown ./bench-report.md
```

### 4. Running Automated Tests

```bash
# Via pnpm script
pnpm run test:bench

# Or directly with Node
node --test scripts/naia-local-bench.test.mjs
```

## CLI Flags

| Flag | Default | Description |
| --- | --- | --- |
| `--mock` | enabled | Deterministic offline mode using an ephemeral loopback OpenAI mock server |
| `--local-llm <url>` | — | Target a local `http://` or `https://` OpenAI-compatible server |
| `--model <name>` | `local-mock-model` / `llama3.2:3b` | Model identifier sent in `/v1/edge/clock/turn` requests |
| `--iterations <n>` | `10` | Iterations per suite (integer `1..100`) |
| `--skill-count <n>` | `32` | Synthetic `SKILL.md` corpus size for `mcp_skill_router` (integer `8..256`) |
| `--format <mode>` | `markdown` | Stdout format: `markdown`, `json`, or `both` |
| `--json <path>` | — | Write JSON report (`naia-local-bench/v1`) to disk |
| `--markdown <path>` | — | Write Markdown report to disk |
| `-h`, `--help` | — | Print CLI usage and exit `0` |

## Output Schema (`naia-local-bench/v1`)

```json
{
  "schemaVersion": "naia-local-bench/v1",
  "timestamp": "2026-12-31T18:00:00.000Z",
  "mode": "mock",
  "config": {
    "iterations": 10,
    "skillCount": 32,
    "model": "local-mock-model"
  },
  "environment": {
    "nodeVersion": "v22.x.x",
    "platform": "linux",
    "arch": "x64",
    "cpuCount": 8
  },
  "suites": {
    "bridge_control_plane": { "passed": true, "coldStartMs": 0, "healthLatency": { "p50Ms": 0, "p95Ms": 0 } },
    "mcp_skill_router": { "passed": true, "top1AccuracyPct": 100, "promptBytesSavedPct": 90.0, "externalTrustGatePass": true },
    "mcp_local_kb_memory": {
      "passed": true,
      "zipBombBlocked": true,
      "zipBombError": "ZIP XML content exceeds 2 MiB uncompressed limit",
      "memoryCrudPass": true
    },
    "edge_clock_and_local_llm": { "passed": true, "edgeScopeIsolationPass": true, "payloadBytesMax": 220, "tagStripClean": true }
  },
  "summary": {
    "allPassed": true,
    "passedSuites": 4,
    "totalSuites": 4,
    "totalDurationMs": 0
  }
}
```

## Scope Note

This benchmark measures the public local execution harness (`naia-bridge`, `naia-mcp`, and `edge-clock/v1`) reproducibly on local hardware. All temporary workspaces, state directories, and loopback sockets are torn down automatically when the benchmark finishes.
