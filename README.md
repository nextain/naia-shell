**English** | [한국어](READMES/README.ko.md)

<p align="center">
  <a href="https://youtube.com/shorts/Or5rUcF_eqo">
    <img src="docs/assets/naia-trailer-thumb.jpg" alt="Naia 29s launch trailer" width="720" />
  </a>
  <br />
  <a href="https://youtube.com/shorts/Or5rUcF_eqo">▶ Watch 29s Launch Trailer</a>
</p>

<p align="center">
  <a href="https://github.com/nextain/naia-shell/blob/main/LICENSE"><img alt="License: Apache-2.0" src="https://img.shields.io/badge/code-Apache--2.0-blue" /></a>
  <a href="https://github.com/nextain/naia-shell/blob/main/CONTEXT-LICENSE"><img alt=".agents: CC-BY-SA-4.0" src="https://img.shields.io/badge/.agents-CC--BY--SA--4.0-green" /></a>
  <a href="https://www.naia.land/en"><img alt="Live web app" src="https://img.shields.io/badge/live%20web%20app-www.naia.land%2Fen-2563EB" /></a>
  <a href="https://github.com/nextain/naia-video-avatar/blob/main/docs/NAIA-FORMAT-SPEC-v1.md"><img alt=".naia spec" src="https://img.shields.io/badge/format-.naia%20spec-38BDF8" /></a>
  <a href="https://x.com/Naia_Nextain"><img alt="X @Naia_Nextain" src="https://img.shields.io/badge/X-%40Naia__Nextain-black" /></a>
  <a href="https://youtube.com/shorts/Or5rUcF_eqo"><img alt="YouTube" src="https://img.shields.io/badge/YouTube-NAIA-red" /></a>
  <a href="https://discord.gg/FGYJN7auty"><img alt="Discord" src="https://img.shields.io/badge/Discord-NAIA-5865F2" /></a>
  <a href="https://www.npmjs.com/package/@nextain/naia-bridge"><img alt="npm @nextain/naia-bridge" src="https://img.shields.io/npm/v/@nextain/naia-bridge" /></a>
  <a href="https://www.npmjs.com/package/@nextain/naia-mcp"><img alt="npm @nextain/naia-mcp" src="https://img.shields.io/npm/v/@nextain/naia-mcp" /></a>
</p>

# naia-shell — Open-Source Visual Agent Shell

*Not just a talking avatar — an open-source Visual Agent Shell and local-first
workspace. Turn any Character Card into a living `.nva` avatar without 3D
rigging, run local WebLLM in your browser, work on real files, slides, and web
pages, or give your own AI agent (Claude Code, Codex, OpenCode, Antigravity,
OpenClaw, Hermes, or any local OpenAI-compatible LLM) a face and voice via
`naia-bridge` and `naia-mcp`.*

**Web App (`www.naia.land/app`) and Native Desktop App (Windows / macOS / Linux)
share one `naia-shell` frontend (1:1 single source).** **Windows (`.exe`/`.msi`),
Direct macOS (`.dmg`), and Linux** Native Desktop App builds bundle and auto-start
embedded `naia-bridge` locally so you can launch without separate Node.js
installation or cloud login and continue working when disconnected. By default
the embedded bridge keeps its outbound encrypted relay enabled for optional
remote access; setting `NAIA_BRIDGE_NO_RELAY=1` disables the embedded bridge's
outbound relay connection even when a relay URL was previously saved (note:
`NAIA_BRIDGE_NO_RELAY=1` controls the bridge relay only and is separate from
desktop shell online checks such as announcements or updates; for standalone
CLI, pass `--no-relay --no-open` or set `NAIA_BRIDGE_NO_RELAY=1` with
`--no-open` to disable both the outbound relay and automatic browser launch of
the hosted web app `https://www.naia.land/app`). The **Mac App
Store (MAS)** sandbox build (`packages/shell/src-tauri/tauri.conf.mas.json`,
`naia_bridge_sidecar.rs`) excludes embedded `naia-bridge` sidecar resources due
to macOS App Sandbox restrictions and connects to a separately user-launched
`naia-bridge` over local-only loopback (or an encrypted outbound relay). When paired with the
Tauri/Rust desktop runtime, the shell draws the chat UI, voice, and avatar, and
also supports spawning [naia-agent](https://github.com/nextain/naia-agent) over
gRPC. The app core is built on a hexagonal architecture, and this repo is the
flagship public surface of the Naia Visual Agent stack.

## Naia vs 3D VRM companions vs text-only agents

| | **Naia (this repo)** | 3D VRM companions (AIRI / Animama style) | Text-only agents |
|---|---|---|---|
| Avatar creation | Character Card (`.png` / `.json` / `.charx`) → `.nva` video avatar + `.naia` theme. No VRM/Live2D/Blender rigging | VRM/Live2D model + rigging workflow | None — text only |
| Lip-sync | Pre-baked speech atlas with real-time browser lip-sync playback (`.nva`) | Real-time VRM mouth morphs | None |
| Runtime | Unified single-source `naia-shell`: zero-install browser PWA ([www.naia.land/app](https://www.naia.land/app)) with WebGPU/WebLLM + OPFS local files, or Native Desktop App (Windows `.exe`/`.msi`, Direct macOS `.dmg`, and Linux bundle embedded `naia-bridge` to launch without separate Node.js or cloud login and keep working when disconnected — set `NAIA_BRIDGE_NO_RELAY=1` to disable the embedded bridge's outbound relay even if a relay URL was previously saved, separate from desktop shell online checks; standalone CLI uses `--no-relay --no-open` to disable both relay and hosted web app launch; Mac App Store sandbox build connects to a user-launched `naia-bridge` over local-only loopback or an encrypted outbound relay) | App install + GPU model | Terminal / web chat |
| Agent & workspace | Built-in file explorer, document/slide tools, static web publishing (`p.naia.land`), plus `naia-bridge` (subscription CLI / local OpenAI / SSH) and `naia-mcp` (memory & KB MCP server) | Chat + TTS overlay | Files via tools, no face or voice |

## What ships in this monorepo today (`v0.2.6`)

| Package | What it is |
|---|---|
| `packages/shell` (`naia-shell`) | Unified single-source Web + Native Desktop visual shell — chat UI, avatar, voice I/O, OPFS local workspace, built-in `Naia Bridge` app & standalone `Settings > Local Connection` |
| `packages/naia-bridge` (`@nextain/naia-bridge` `2.0.0`) | Local bridge (embedded in the Native Desktop App and available standalone via npm): subscription CLIs, local OpenAI-compatible endpoints, SSH relay, account-based 1-Master PC auto-discovery (`standby` + `masterEpoch` fencing, where promoting a new Master invalidates the previous Master's authority) & encrypted outbound relay |
| `packages/naia-mcp` (`@nextain/naia-mcp` `0.2.0`) | Memory & knowledge-base MCP server (personal namespaces, browser-gated tools) |
| `packages/character-player` (`@naia/character-player`) | Zero-dependency browser player for Character Cards + `.nva` avatars |
| `packages/bgm-sidecar` (`@naia/bgm-sidecar`) | Environment sidecar (BGM) — survives even if the brain dies |
| `packages/ego-host` (`@nextain/naia-ego-host`) | Background browser host for agent-driven web tasks (standalone Playwright/CDP automation) |
| `src/main` | Hexagonal TypeScript core (domain / app / ports / adapters / composition) |

## Try in 10 seconds (zero install)

Open **https://www.naia.land/en** (Korean: **https://www.naia.land/ko**) or jump
straight into the app at **https://www.naia.land/app**. New signups get
**200 free Cr**, and the web app can run a local WebLLM right in your browser
with your files staying in local OPFS storage.

## Run locally in 1 minute (contributor quick-start)

**No sibling repos needed** (standalone workspace tasks):

```bash
git clone https://github.com/nextain/naia-shell.git
cd naia-shell
pnpm install --frozen-lockfile

# Build root TypeScript core first (required so @nextain/naia-os-core/shell-compat resolves in a clean checkout)
pnpm run build

# Build & test standalone workspace packages (build @nextain/naia-mcp before @nextain/naia-bridge)
pnpm -C packages/naia-mcp run build && pnpm -C packages/naia-mcp test
pnpm -C packages/naia-bridge run build && pnpm -C packages/naia-bridge test
node --test scripts/__tests__/oss-readiness.test.mjs

# Scoped shell unit tests (no Rust build or sibling repos required)
pnpm -C packages/shell exec vitest run src/components/__tests__/LocalBridgeSettingsSection.test.tsx

# Pre-PR structure, coverage, and OSS hygiene checks
./scripts/enforce-root-structure.sh
node scripts/check-assembly-coverage.mjs
node scripts/oss-readiness.mjs .

# Classic desktop UI dev server
pnpm -C packages/shell run dev
```

> Note: Root `pnpm test` runs sibling `naia-agent` wire-drift contract suites and
> updates live `benchmark/.attest/` attestations; use the scoped workspace test
> commands above for standalone contributions.

**Unified Web App (`dev:web` / `build:web`) & Desktop-Core (`VITE_NAIA_DESKTOP_WEB_CORE=1`)**:

The unified web app and desktop-core builds bundle the in-process browser agent
worker from sibling [`naia-agent`](https://github.com/nextain/naia-agent), and
`--mode web` (`dev:web` / `build:web`) also stages default workspace/character
assets from sibling [`naia-adk`](https://github.com/nextain/naia-adk):

```bash
# Clone sibling repos alongside naia-shell
git clone https://github.com/nextain/naia-agent.git ../naia-agent
git clone https://github.com/nextain/naia-adk.git ../naia-adk

# Check out the pinned webAgentCommit from packages/shell/agent-pairing.json
# and install @naia-adk/dashboard dependencies
git -C ../naia-agent checkout "$(node -p "require('./packages/shell/agent-pairing.json').webAgentCommit")"
pnpm --dir ../naia-adk install --filter @naia-adk/dashboard... --no-frozen-lockfile

# Run the unified web shell locally (only NAIA_WEB_AGENT_DIR and NAIA_WEB_ADK_REPO are required;
# no NAIA_WEB_NVA_ATLAS_SOURCE is needed for dev:web)
NAIA_WEB_AGENT_DIR="$(pwd)/../naia-agent" \
NAIA_WEB_ADK_REPO="$(pwd)/../naia-adk" \
pnpm -C packages/shell run dev:web

# Production web build: scripts/web-nva-atlas.mjs verifies each <avatar>/speech/atlas.bin
# against the exact SHA-256 and byte length pinned in
# packages/shell/public/nva/<avatar>/speech/generation-result.json.
# Point NAIA_WEB_NVA_ATLAS_SOURCE to a local directory (or HTTP mirror) hosting the matching
# pinned speech atlas bundles.
NAIA_WEB_AGENT_DIR="$(pwd)/../naia-agent" \
NAIA_WEB_ADK_REPO="$(pwd)/../naia-adk" \
NAIA_WEB_NVA_ATLAS_SOURCE="/abs/path/to/nva-atlas-source" \
pnpm -C packages/shell run build:web

# Standalone desktop-core bundle (checks a sibling ../naia-adk checkout first when
# NAIA_WEB_ADK_REPO is unset and falls back automatically when those dashboard assets
# are unavailable; NAIA_WEB_AGENT_DIR is required for the in-process browser agent worker)
VITE_NAIA_DESKTOP_WEB_CORE=1 \
NAIA_WEB_AGENT_DIR="$(pwd)/../naia-agent" \
pnpm -C packages/shell build
```

Then open the printed local URL. Contributor onboarding and full Tauri desktop
packaging are documented in [`.github/CONTRIBUTING.md`](.github/CONTRIBUTING.md),
[`docs/DEVELOPMENT.md`](docs/DEVELOPMENT.md), and
[`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md).

## Give your own agent a face (`naia-bridge` & `naia-mcp`)

**Windows (`.exe`/`.msi`), Direct macOS (`.dmg`), and Linux** Native Desktop App
builds bundle and auto-start embedded `naia-bridge` locally so you can launch
without separate Node.js installation or cloud login and continue working when
disconnected. By default the embedded bridge keeps its outbound encrypted relay
enabled for optional remote access; setting `NAIA_BRIDGE_NO_RELAY=1` disables
the embedded bridge's outbound relay connection even when a relay URL was
previously saved (this controls the bridge relay only and is separate from
desktop shell online checks such as announcements or updates; for standalone
CLI, pass `--no-relay --no-open` or `NAIA_BRIDGE_NO_RELAY=1` with `--no-open`
to disable both the outbound relay and automatic browser launch of
`https://www.naia.land/app`). The **Mac App Store
(MAS)** sandbox build (`packages/shell/src-tauri/tauri.conf.mas.json`,
`naia_bridge_sidecar.rs`) excludes embedded `naia-bridge` sidecar resources due
to macOS App Sandbox restrictions and connects to a separately user-launched
`naia-bridge` over local-only loopback (or an encrypted outbound relay). You can also run `naia-bridge`
standalone on any headless PC or server so any external agent — Claude Code,
Codex, OpenCode, Antigravity, OpenClaw, Hermes, or a local OpenAI-compatible
LLM — drives the shell's face and voice, with memory and knowledge tools served
over MCP:

```bash
# live from npm (@nextain/naia-bridge 2.0.0 / @nextain/naia-mcp 0.2.0) — no clone needed
npx -y @nextain/naia-bridge --allow-exec
# pnpm path: pnpm dlx @nextain/naia-bridge --allow-exec

npx -y @nextain/naia-mcp
```

**Unified Bridge UI, One-Click `Connect URL` & Account-Based One-Master PC Auto-Discovery:**

- Open the built-in **`Naia Bridge`** app icon or standalone top-level **Settings > `Local Connection`** — both share one unified Bridge management UI across Web and Native Desktop.
- Connect in one click via the printed **`Connect URL`**, or pick any signed-in machine under **`My Account AI PC Bridges`**.
- Sign in on multiple PCs with the same Naia account for **one-Master PC auto-discovery**: additional PCs join safely in `standby` mode and can be explicitly promoted via **"Set this PC as Master"** with `masterEpoch` fencing (promoting a new Master invalidates the previous Master's authority), connecting over an encrypted outbound relay with no manual IP configuration or port forwarding.

**Adapter permissions & sandbox defaults (least privilege):**

- Claude Code: runs through Bridge approval cards (PreToolUse) for each action, with no extra OS sandbox. Host Bash actions run after user approval once `--allow-exec` is set.
- Codex: runs inside the `-s workspace-write` OS sandbox by default. OS process control outside the workspace (for example closing the browser) stays blocked by default.
- Antigravity (AGY): uses non-interactive `stream-json` execution. External permissions apply only when the user passes `--allow-auto-approve` explicitly.
- Run mode: a bare `npx @nextain/naia-bridge` run keeps local command execution (`--allow-exec`) and browser CDP control (`--allow-browser`) disabled by default; paired workspace file operations (including writes) are governed by the active workspace scope (default `Documents/Naia`; pass `--workspace-allow <dir>` for custom folders) and approval policies.

`naia-bridge` connects subscription CLIs, local OpenAI-compatible endpoints,
and SSH relays; `naia-mcp` serves memory and knowledge-base tools to any
MCP-capable agent. When connected, the web shell and your local CLI share one
unified local `naia-adk` root on your PC (web avatar, background, BGM,
settings, and history read and write the same folder). Try the open
`.naia` / `.nva` files live in your browser:
[public .naia web viewer](https://nextain.github.io/naia-video-avatar/src/main/viewer.html).
Pairing UX details:
[`docs/naia-shell-bridge-ux.md`](docs/naia-shell-bridge-ux.md). Building from
source still works (`pnpm -C packages/naia-mcp run build && pnpm -C packages/naia-bridge run build`, then
`node packages/naia-bridge/bin/naia-bridge.mjs --help`).

## Desktop Tauri build & architecture (Brain · Body · Environment)

Naia separates three layers (architecture reference: [`docs/brain-body-environment.md`](docs/brain-body-environment.md)):

```text
Brain (naia-agent) ──gRPC──▶ Body (shell: avatar · voice I/O) + Environment (sidecars: BGM · files · browser)
```

- **Brain** (cognition): what to say, which tools to use — `naia-agent`, separate process.
- **Body** (sensation): avatar and voice I/O — shell native.
- **Environment** (the world the agent works in): browser, terminal, workspace, BGM — shell-owned independent sidecars.

Tools and BGM are "environment", not "body": they survive even if the brain
dies, and the brain only sends intent. Swap the brain for another runtime and
the body, environment, and domain stay unchanged. Full architecture onboarding:
[`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md). Contribution workflow and
automated development checks (agent pairing, signing/notarization, and
repository verification): [`docs/DEVELOPMENT.md`](docs/DEVELOPMENT.md).

## Open source vs hosted SaaS (explicit boundary)

| | License | What |
|---|---|---|
| **Open source (this org)** | `Apache-2.0` | `naia-shell` code (web & desktop shell, `naia-bridge`, `naia-mcp`, `character-player`, `bgm-sidecar`), [naia-video-avatar](https://github.com/nextain/naia-video-avatar) (`.naia` v1.0 & `.nva` v0.3 open spec + zero-dependency browser player), [naia-agent](https://github.com/nextain/naia-agent), [naia-memory](https://github.com/nextain/naia-memory), [naia-adk](https://github.com/nextain/naia-adk) |
| AI context files (`.agents/`, `.users/`, `AGENTS.md`) | `CC-BY-SA-4.0` ([`CONTEXT-LICENSE`](CONTEXT-LICENSE)) | Forks share context changes alike with attribution to Nextain |
| **Hosted SaaS (proprietary)** | Nextain-operated | The **AI Avatar & Theme** generation pipeline, gateway, and credit/marketplace platform at [www.naia.land](https://www.naia.land) |

You can assemble and play your own `.nva` / `.naia` locally with the open tools,
or generate them from any character card on Nextain's hosted **AI Avatar &
Theme** service — your files, your choice.

## License

- **Source code**: Apache License 2.0 — [`LICENSE`](LICENSE).
- **AI context** (`.agents/` · `.users/` · `AGENTS.md`): CC-BY-SA 4.0 — [`CONTEXT-LICENSE`](CONTEXT-LICENSE). Context changes in forks stay under the same license with attribution, so the open-source contribution structure and AI collaboration principles propagate to every fork.

Contributing, conduct, and security: [`.github/CONTRIBUTING.md`](.github/CONTRIBUTING.md) ([한국어](READMES/CONTRIBUTING.ko.md)) and [`.github/`](.github/).

## Links

- **naia-agent** (brain) — [github.com/nextain/naia-agent](https://github.com/nextain/naia-agent)
- **naia-video-avatar** (open `.nva` / `.naia` format + player) — [github.com/nextain/naia-video-avatar](https://github.com/nextain/naia-video-avatar)
- **naia-memory** (long-term memory) — [github.com/nextain/naia-memory](https://github.com/nextain/naia-memory)
- **naia-kb-compiler** (knowledge compiler) — [github.com/nextain/naia-kb-compiler](https://github.com/nextain/naia-kb-compiler)
- **naia-adk** (workspace scaffold) — [github.com/nextain/naia-adk](https://github.com/nextain/naia-adk)
- **Naia live web app** — [www.naia.land](https://www.naia.land)
- **Nextain** — [nextain.io](https://nextain.io)
