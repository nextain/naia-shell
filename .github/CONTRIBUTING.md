**English** | [한국어](../READMES/CONTRIBUTING.ko.md)
<!-- SPDX-License-Identifier: CC-BY-SA-4.0 -->

# Contributing to `naia-shell`

> `naia-shell` is an open-source Visual Agent Shell and local-first workspace
> built by Nextain and the community. This guide explains how external
> contributors can get started quickly and safely.

## Quickest First Contribution (15 minutes)

The development gates (P01–P05) and root-structure rules below apply to **new
features and behavioral code changes**. **Typos, documentation improvements,
translations, and small UI copy fixes do not require P01–P05 gates** and do not
require building the native Tauri desktop app (see [Section 5](#5-local-development-setup)).

If you use an AI coding assistant (Cursor, Claude Code, Codex, Gemini CLI, etc.),
open this repository and ask:

> Read `.github/CONTRIBUTING.md`, `README.md`, and `.agents/context/agents-rules.json`,
> then suggest 3 good-first-issue candidates I can finish in 30 minutes, including
> which files to edit and whether P01–P05 gates apply.

If you get stuck, share your OS (Windows / macOS / Linux) and output in
[Discord](https://discord.gg/FGYJN7auty).

## 1. Clone and Explore

```bash
git clone https://github.com/nextain/naia-shell.git
cd naia-shell
```

The [`.agents/`](../.agents/) directory documents the project's architecture,
rules, and conventions. Any AI coding tool can read it and explain the codebase
in your preferred language.

## 2. Any Language Is Welcome

- **Issues, Pull Requests, and Discussions** — write in any language you are
  comfortable with; maintainers read with translation support.
- **Code comments, commit messages, and [`.agents/`](../.agents/) context files**
  — English is preferred, though maintainers are happy to help polish wording
  during review.

## 3. Self-Checking Structure (The Harness)

Because both humans and AI coding tools contribute to `naia-shell`, quality is
enforced with **documented procedures and automated checks** (the *harness*):

- **SDLC Gates (P01–P05)** — For new features, document the user scenario,
  test plan, and requirements before writing code (see
  [Section 6](#6-code-contribution-workflow)).
- **Root-Structure Rules (F12·F13)** — Only registered files and directories are
  allowed at the repository root. Register new root entries before adding them.
- **Charter Documents** — Core governance files such as [`AGENTS.md`](../AGENTS.md),
  [`agents-rules.json`](../.agents/context/agents-rules.json), and
  [`project-structure.md`](../docs/project-structure.md) require explicit
  maintainer approval to modify.
- **OSS Readiness Gate (`scripts/oss-readiness.mjs`)** — Deterministic check for
  secrets, personal absolute paths, third-party PII, internal leaks, and
  onboarding hygiene.

> Recommended reading order: [`README.md`](../README.md) → [`AGENTS.md`](../AGENTS.md) → [`docs/ARCHITECTURE.md`](../docs/ARCHITECTURE.md) → [`docs/DEVELOPMENT.md`](../docs/DEVELOPMENT.md).

## 4. Ways to Contribute

| Type | Difficulty | Where to start |
|---|---|---|
| Documentation & translations | Low | [`README.md`](../README.md), [`READMES/`](../READMES/), [`docs/`](../docs/) |
| Bug reports | Low | Open an issue at [GitHub Issues](https://github.com/nextain/naia-shell/issues) with reproduction steps |
| Testing & feedback | Low | Try the web/desktop app and report feedback in [Issues](https://github.com/nextain/naia-shell/issues) or [Discord](https://discord.gg/FGYJN7auty) |
| Code / PR | Medium–High | Follow [Section 6](#6-code-contribution-workflow) |
| AI context improvements | Medium | Refine rules and guides under [`.agents/`](../.agents/) |

> **Security vulnerabilities**: Please do not open a public issue. Follow
> [`SECURITY.md`](SECURITY.md) and report privately to `security@nextain.io`.

## 5. Local Development Setup

### Prerequisites

- [Node.js](https://nodejs.org/) 22+ and [pnpm](https://pnpm.io/) 9+ (`node -v`, `pnpm -v`).
- **Only if building the Tauri desktop app**: [Rust](https://rustup.rs/) stable
  (`rustc --version`) plus OS prerequisites from
  [Tauri prerequisites](https://tauri.app/start/prerequisites/):
  - **Windows** — [Visual Studio C++ Build Tools](https://visualstudio.microsoft.com/visual-cpp-build-tools/) (C++ workload) + [WebView2 Runtime](https://developer.microsoft.com/microsoft-edge/webview2/) (preinstalled on Windows 11).
  - **macOS** — `xcode-select --install`.
  - **Linux (Ubuntu)** — `sudo apt install libwebkit2gtk-4.1-dev build-essential libssl-dev libayatana-appindicator3-dev librsvg2-dev` (Fedora: `webkit2gtk4.1-devel libappindicator-gtk3-devel librsvg2-devel`).

### Install, Run, and Test

```bash
# Install workspace dependencies (from repo root)
pnpm install --frozen-lockfile

# Build root TypeScript core first (required so @nextain/naia-os-core/shell-compat resolves in a clean checkout)
pnpm run build

# Build & test standalone packages (build @nextain/naia-mcp before @nextain/naia-bridge; no sibling repos needed)
pnpm -C packages/naia-mcp run build && pnpm -C packages/naia-mcp test
pnpm -C packages/naia-bridge run build && pnpm -C packages/naia-bridge test
node --test scripts/__tests__/oss-readiness.test.mjs

# Run scoped shell unit tests (no Rust build required)
pnpm -C packages/shell exec vitest run src/components/__tests__/LocalBridgeSettingsSection.test.tsx

# Run the classic shell dev server
pnpm -C packages/shell run dev
```

#### Native Tauri Desktop App (requires sibling `naia-agent` checkout)

Running the native Tauri desktop app (`cd packages/shell && pnpm tauri:dev`) is
not standalone: it requires Rust, OS prerequisites, a sibling
[`naia-agent`](https://github.com/nextain/naia-agent) checkout alongside
`naia-shell`, and the desktop dependency preparation steps documented in
[`docs/DEVELOPMENT.md`](../docs/DEVELOPMENT.md):

```bash
# After completing sibling naia-agent checkout & dependency prep per docs/DEVELOPMENT.md
cd packages/shell && pnpm tauri:dev
```

> Note: Root `pnpm test` requires a sibling `naia-agent` checkout for wire-drift
> contract tests and updates live `benchmark/.attest/` attestation files. Use
> the standalone workspace commands above for clean-checkout contributions.

For unified web builds (`dev:web` / `build:web`), see
[`README.md`](../README.md#run-locally-in-1-minute-contributor-quick-start).
For Playwright E2E tests (`pnpm -C packages/shell test:e2e`) and full desktop
packaging, see [`docs/DEVELOPMENT.md`](../docs/DEVELOPMENT.md).

### Pre-PR Structure & OSS Readiness Checks

Run these from the repository root before opening a PR:

```bash
./scripts/enforce-root-structure.sh        # Check root structure rules (read-only)
node scripts/check-assembly-coverage.mjs   # Verify scenario/assembly coverage
node scripts/oss-readiness.mjs .           # Hard-gate check (secrets/paths/PII/leaks = 0)
```

> ⚠️ Do not run `enforce-root-structure.sh --fix` with uncommitted work in the
> repository root — `--fix` deletes unregistered root files and directories.

## 6. Code Contribution Workflow

For behavioral code changes, follow the **P01–P05** workflow:

| Gate | Action | Deliverable |
|---|---|---|
| 0 | Pick or open an issue | [GitHub Issues](https://github.com/nextain/naia-shell/issues) |
| P01 | Add user scenario (who / what / why) | [`docs/user-scenarios.md`](../docs/user-scenarios.md) |
| P02 | Map test coverage (Test Coverage Map) | [`docs/user-scenarios.md`](../docs/user-scenarios.md) |
| P03 | Define functional / non-functional requirements (FR/NFR) | [`docs/requirements.md`](../docs/requirements.md) |
| Impl | Implement code (respecting F12/F13 structure rules) | Source files |
| P04 | Add and run tests (Vitest / Playwright / Tauri E2E as applicable) | Test files |
| P05 | Mark requirements Done | [`docs/requirements.md`](../docs/requirements.md), [`process-status.json`](../.agents/context/process-status.json) |
| PR | Submit Pull Request | Title format `type(scope): summary` |

**PR Checklist**

- [ ] P01–P03 documented (for new features / behavioral changes)
- [ ] Scoped unit / integration tests added and passing (e.g. `pnpm -C packages/naia-mcp test`, `pnpm -C packages/naia-bridge test`, `node --test scripts/__tests__/oss-readiness.test.mjs`, scoped `packages/shell` tests)
- [ ] `node scripts/oss-readiness.mjs .` passes with 0 hard-gate findings
- [ ] `./scripts/enforce-root-structure.sh` passes with no violations
- [ ] No unauthorized edits to charter files
- [ ] Commit messages follow Conventional Commits (`type(scope): summary`)

## 7. Using AI Tools

AI-assisted contributions are welcome. If you used an AI tool, adding an
attribution trailer to your commit message is appreciated (optional):

```text
feat(history): persist conversation history

Assisted-by: Claude Code
```

## 8. Deeper Topics

- **Providers** — Modules connecting STT, TTS, and LLM runtimes
- **AI Skills** — Reusable procedures and tool chains for agents
- **Architecture** — Brain · Body · Environment separation ([`docs/brain-body-environment.md`](../docs/brain-body-environment.md))

To propose larger architectural changes, please open an issue at
[GitHub Issues](https://github.com/nextain/naia-shell/issues) or start a
discussion in [Discord](https://discord.gg/FGYJN7auty).

## 9. License

- **Source code** — [Apache License 2.0](../LICENSE)
- **AI context** (`.agents/`, `.users/`, `AGENTS.md`, etc.) — [CC-BY-SA 4.0](../CONTEXT-LICENSE)

By contributing, you agree that your contributions will be licensed under the
applicable license above.
