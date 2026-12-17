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

The Tauri/Rust native shell draws the chat UI, voice, and avatar, and spawns
the "brain" ([naia-agent](https://github.com/nextain/naia-agent)) behind it
over gRPC. The app core is rebuilt on a hexagonal architecture, and this repo
is the flagship public surface of the Naia Visual Agent stack.

## Naia vs 3D VRM companions vs text-only agents

| | **Naia (this repo)** | 3D VRM companions (AIRI / Animama style) | Text-only agents |
|---|---|---|---|
| Avatar creation | Character Card (`.png` / `.json` / `.charx`) → `.nva` video avatar + `.naia` theme. No VRM/Live2D/Blender rigging | VRM/Live2D model + rigging workflow | None — text only |
| Lip-sync | Pre-baked speech atlas with real-time browser lip-sync playback (`.nva`) | Real-time VRM mouth morphs | None |
| Runtime | Zero-install browser PWA ([www.naia.land/app](https://www.naia.land/app)) with WebGPU/WebLLM + OPFS local files, or Tauri desktop shell | App install + GPU model | Terminal / web chat |
| Agent & workspace | Built-in file explorer, document/slide tools, static web publishing (`p.naia.land`), plus `naia-bridge` (subscription CLI / local OpenAI / SSH) and `naia-mcp` (memory & KB MCP server) | Chat + TTS overlay | Files via tools, no face or voice |

## What ships in this monorepo today (`v0.2.6`)

| Package | What it is |
|---|---|
| `packages/shell` (`naia-shell`) | Web + Tauri desktop visual shell — chat UI, avatar, voice I/O, OPFS local workspace |
| `packages/naia-bridge` (`@nextain/naia-bridge`) | Local bridge: subscription CLIs and local OpenAI-compatible endpoints, SSH relay — gives any external agent a face and voice |
| `packages/naia-mcp` (`@nextain/naia-mcp`) | Memory & knowledge-base MCP server (personal namespaces, browser-gated tools) |
| `packages/character-player` (`@naia/character-player`) | Zero-dependency browser player for Character Cards + `.nva` avatars |
| `packages/bgm-sidecar` (`@naia/bgm-sidecar`) | Environment sidecar (BGM) — survives even if the brain dies |
| `packages/ego-host` (`@nextain/naia-ego-host`) | Local ego-host runtime helpers |
| `src/main` | Hexagonal TypeScript core (domain / app / ports / adapters / composition) |

## Try in 10 seconds (zero install)

Open **https://www.naia.land/en** (Korean: **https://www.naia.land/ko**) or jump
straight into the app at **https://www.naia.land/app**. New signups get
**200 free Cr**, and the web app can run a local WebLLM right in your browser
with your files staying in local OPFS storage.

## Run locally in 1 minute (web shell)

```bash
git clone https://github.com/nextain/naia-shell.git
cd naia-shell
pnpm install --frozen-lockfile
pnpm -C packages/shell run dev:web
```

Then open the printed local URL. This is the pure web shell — no sibling repos
needed. The full Tauri desktop path (which auto-builds and spawns the
`naia-agent` brain) needs the pinned sibling checkout and is documented in
[`docs/DEVELOPMENT.md`](docs/DEVELOPMENT.md).

## Give your own agent a face (`naia-bridge` & `naia-mcp`)

Any external agent — Claude Code, Codex, OpenCode, Antigravity, OpenClaw,
Hermes, or a local OpenAI-compatible LLM — can drive the shell's face and voice
through the local bridge, with memory and knowledge tools served over MCP:

```bash
# live from npm (verified 0.1.2 / 0.1.0) — no clone needed
npx -y @nextain/naia-bridge --workspace-allow ./naia-workspace --allow-exec
# pnpm path: pnpm dlx @nextain/naia-bridge@0.1.2 --workspace-allow ./naia-workspace --allow-exec

npx -y @nextain/naia-mcp
```

**Adapter permissions & sandbox defaults (least privilege):**

- Claude Code: runs through Bridge approval cards (PreToolUse) for each action, with no extra OS sandbox. Host Bash actions run after user approval once `--allow-exec` is set.
- Codex: runs inside the `-s workspace-write` OS sandbox by default. OS process control outside the workspace (for example closing the browser) stays blocked by default.
- AGY: uses non-interactive `stream-json` execution. External permissions apply only when the user passes `--allow-auto-approve` explicitly.
- Run mode: a bare `npx @nextain/naia-bridge` run starts in safe read-only mode. Add `--workspace-allow ./naia-workspace --allow-exec` for workspace plus CLI execution.
- Roadmap (`0.1.3`): empty-folder auto-seed, pairing deep link with browser auto-open (`--no-open` opts out), default-on `persistToken` reconnect, and mobile-PC sync in preparation.

`naia-bridge` connects subscription CLIs, local OpenAI-compatible endpoints,
and SSH relays; `naia-mcp` serves memory and knowledge-base tools to any
MCP-capable agent. When connected, the web shell and your local CLI share one
unified local `naia-adk` root on your PC (web avatar, background, BGM,
settings, and history read and write the same folder). Try the open
`.naia` / `.nva` files live in your browser:
[public .naia web viewer](https://nextain.github.io/naia-video-avatar/src/main/viewer.html).
Pairing UX details:
[`docs/naia-shell-bridge-ux.md`](docs/naia-shell-bridge-ux.md). Building from
source still works (`pnpm -C packages/naia-bridge run build`, then
`node packages/naia-bridge/bin/naia-bridge.mjs --help`).

## Desktop Tauri build & architecture (Brain · Body · Environment)

Naia separates three layers (SoT: [`docs/brain-body-environment.md`](docs/brain-body-environment.md)):

```text
Brain (naia-agent) ──gRPC──▶ Body (shell: avatar · voice I/O) + Environment (sidecars: BGM · files · browser)
```

- **Brain** (cognition): what to say, which tools to use — `naia-agent`, separate process.
- **Body** (sensation): avatar and voice I/O — shell native.
- **Environment** (the world the agent works in): browser, terminal, workspace, BGM — shell-owned independent sidecars.

Tools and BGM are "environment", not "body": they survive even if the brain
dies, and the brain only sends intent. Swap the brain for another runtime and
the body, environment, and domain stay unchanged. Full architecture onboarding:
[`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md). Developer harness (V-model
P01–P05, agent pairing, signing/notarization, root-structure gate):
[`docs/DEVELOPMENT.md`](docs/DEVELOPMENT.md).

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

Contributing, conduct, and security: [`.github/`](.github/).

## Links

- **naia-agent** (brain) — [github.com/nextain/naia-agent](https://github.com/nextain/naia-agent)
- **naia-video-avatar** (open `.nva` / `.naia` format + player) — [github.com/nextain/naia-video-avatar](https://github.com/nextain/naia-video-avatar)
- **naia-memory** (long-term memory) — [github.com/nextain/naia-memory](https://github.com/nextain/naia-memory)
- **naia-kb-compiler** (knowledge compiler) — [github.com/nextain/naia-kb-compiler](https://github.com/nextain/naia-kb-compiler)
- **naia-adk** (workspace scaffold) — [github.com/nextain/naia-adk](https://github.com/nextain/naia-adk)
- **Naia live web app** — [www.naia.land](https://www.naia.land)
- **Nextain** — [nextain.io](https://nextain.io)
