# naia-shell Development Guide

This document holds the internal developer and harness details that used to live
in the main `README.md`. Nothing here was deleted — it was moved so the main
README can introduce the product first. Contributor entrypoint order:
`README.md` → `AGENTS.md` → this file.

## Workspace layout (required for the desktop shell)

> naia-shell builds and spawns the **naia-agent** (brain) automatically at
> runtime. Release builds also need the agent's local production dependencies,
> `naia-kb-compiler` and `naia-memory`, built from the workspace root first.
> `naia-memory` accepts only the exact clean checkout recorded in
> `packages/shell/agent-pairing.json`. Keep the directory names below exactly
> as shown.

```bash
# 1) Standard workspace layout (do not rename directories)
mkdir projects
cd projects
git clone https://github.com/nextain/naia-shell.git
git clone https://github.com/nextain/naia-agent.git
git clone https://github.com/nextain/naia-kb-compiler.git
git clone https://github.com/nextain/naia-memory.git
# agent-pairing.json pins the exact source revisions used by the shell.
git -C naia-agent fetch --depth 1 origin bfa2aa956fc356b50f853c03316faf1b773d0f9e
git -C naia-agent checkout --detach bfa2aa956fc356b50f853c03316faf1b773d0f9e
git -C naia-kb-compiler fetch --depth 1 origin 24f52c14ea906c250304f39d48866c7a47e1b596
git -C naia-kb-compiler checkout --detach 24f52c14ea906c250304f39d48866c7a47e1b596
git -C naia-memory fetch --depth 1 origin ab1f8002d31bffacf4779760eda727cc57a658a8
git -C naia-memory checkout --detach ab1f8002d31bffacf4779760eda727cc57a658a8
#  workspace/
#  ├── projects/
#  │   ├── naia-shell/  ← run the commands below here
#  │   └── naia-agent/  ← auto-built and spawned
#  │   ├── naia-kb-compiler/
#  │   └── naia-memory/

cd naia-shell
pnpm install --frozen-lockfile    # root dependencies
# naia-agent is a sibling outside the shell workspace and is not covered by the root install.
pnpm -C ../naia-kb-compiler install --frozen-lockfile
pnpm -C ../naia-kb-compiler run build
pnpm -C ../naia-memory install --frozen-lockfile
pnpm -C ../naia-memory run build
pnpm -C ../naia-agent install --frozen-lockfile

# 2) Core unit and contract tests (repo root)
pnpm test                          # vitest run (src/test — pure logic and UC contracts)

# 3) Run the desktop shell (Tauri) — builds and spawns the agent automatically
pnpm -C packages/shell run tauri:dev

# 4) Release installer build — one entry point for all 3 OSes (#377)
#    platform-matrix.json (SoT) auto-detects the OS: downloads the node runtime
#    with SHA256, adds the MSVC redist on Windows, stages the agent, generates
#    the conf, then runs tauri build. Output: packages/shell/src-tauri/target/release/bundle/
#    (win → NSIS+MSI · linux → deb/rpm/appimage · mac → app/dmg)
#    Do NOT build with a plain `tauri build` (default conf) — the base conf is
#    neutralized and produces an installer missing agent/node resources.
pnpm -C packages/shell run tauri:build:bundle

# Floor size + SHA256 check (results in bundle/artifacts.sha256)
node packages/shell/scripts/verify-artifacts.mjs

# 5) Verification (P04 — GUI/Rust covered headless). test:e2e / test:e2e:tauri live only in packages/shell:
cd packages/shell
pnpm test                          # vitest (shell unit)
pnpm test:e2e                      # Playwright e2e (real UI, mocked Tauri IPC)
xvfb-run pnpm test:e2e:tauri       # real Tauri binary full-stack (wdio+tauri-driver, Linux)
```

Even though `tauri:dev` auto-builds and spawns the paired agent, it does not
install sibling dependencies or produce `dist/` for the KB compiler and memory.
On a fresh clone, do the exact-commit checkout and the sibling install/build
steps above first; if any step is missing or a checkout is not clean, the
`agent-pairing.json` check fails closed. The agent proto pin is
`6fb0b1f9b249e41fc16c7a0f673bbb2a82f52cb7c0977773bf03e9e297e2b175` and the
memory package version is `0.1.4`.

The installer CI ([build-installers.yml](../.github/workflows/build-installers.yml))
runs the same matrix entry point on Windows, Ubuntu, and macOS. Ubuntu verifies
the agent handshake and real bundled-node usage after deb install, and checks
that a run with the bundled node removed fails as expected.

> **Prerequisites**: Node 22+ · pnpm · Rust (rustup) · WebView2 (Windows) /
> webkit2gtk (Linux) · C++ build tools. See
> [`.github/CONTRIBUTING.md`](../.github/CONTRIBUTING.md) for per-OS setup.

## Desktop bundle signing and notarization

> Windows Authenticode code signing for the installer is still out of scope.
> macOS CI signs the app and builds the DMG when a Developer ID certificate
> secret is present, and notarizes + staples the app and DMG when an App Store
> Connect key is present. Without notarization keys it signs only; internal
> unsigned builds skip signing and notarization. Windows auto-update artifacts
> are signed with the Tauri updater key, and releases must always ship `.sig`
> plus `latest.json` together. macOS CI validates per-architecture apps
> (Intel · Apple Silicon) and a Universal app containing both. Unnotarized
> macOS artifacts need explicit approval via Finder "Open". The Windows flow
> follows
> [`docs/progress/windows-release-process.md`](progress/windows-release-process.md).

## Development process (V-model, contract-first)

**Contract first + V-model** — scenarios, requirements, and tests come before a
single line of code.

| Gate | Artifact |
|------|----------|
| P01 user scenarios | `docs/user-scenarios.md` UC |
| P02 test scenarios | Test Coverage Map mapping |
| P03 requirements | `docs/requirements.md` FR/NFR |
| P04 integration tests | vitest + Playwright e2e (UI/Rust changes include real verification) |
| P05 done | requirement status → Done |

New-UC recipe (fill slots, no inference): [`docs/ARCHITECTURE.md`](ARCHITECTURE.md) §6.
Every AI tool's entrypoint and rules: **[`AGENTS.md`](../AGENTS.md)** — read this
README next if you are new here. Fast first-contribution path (15 minutes):
[`.github/CONTRIBUTING.md`](../.github/CONTRIBUTING.md).

Accurate tracking: `docs/user-scenarios.md` (UC SoT) and `docs/requirements.md`.
Windows RTX 6GB voice-only: [`docs/windows-6gb-voice.md`](windows-6gb-voice.md);
8GB NVA: [`docs/windows-8gb-nva.md`](windows-8gb-nva.md). Real Tauri verification
so far covers profile save/restore, DJ real-YouTube BGM first-result + stop, and
exhibition greeting + stop. Audible TTS, live question barge-in, all controls,
and long-session/on-site quality are not yet claimed as natively verified.

## Project structure

```text
naia-shell/
├── AGENTS.md / CLAUDE.md / GEMINI.md / OPENCODE.md / CODEX.md   # AI entrypoints (charter) — AGENTS.md is SoT, the rest are auto mirrors
├── .agents/        # AI context (rules · status · hooks) — edited by humans
│   └── context/    #   agents-rules.json (rules SoT) · process-status.json (progress)
├── .users/         # human-readable markdown mirror of .agents/
├── src/
│   ├── main/       # core — domain / app / ports / adapters / composition
│   └── test/       # core tests
├── packages/
│   ├── shell/      # Tauri desktop shell (UI · avatar · voice I/O · e2e)
│   └── bgm-sidecar/# environment sidecar (BGM)
├── scripts/        # enforce-root-structure.sh (structure gate) · sync-harness-mirrors.sh etc.
└── docs/           # ARCHITECTURE · brain-body-environment · user-scenarios · requirements · glossary · progress
```

## Root-structure rule (F12/F13)

New root files or directories must be registered in `agents-rules.json`
(F12/F13) first. If unregistered,
`scripts/enforce-root-structure.sh --fix` **deletes** them. `READMES/` is a
registered root directory; the Korean translation lives at
`READMES/README.ko.md` (a root-level `README.ko.md` is NOT registered and
would be removed by `--fix`).
