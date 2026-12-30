# @nextain/naia-bridge (`2.0.0`)

Local bridge daemon for `naia-shell` — **embedded and auto-started locally in
Windows (`.exe`/`.msi`), Direct macOS (`.dmg`), and Linux Native Desktop App
builds** (launch without separate Node.js installation or cloud login and
continue working when disconnected; default startup keeps the outbound encrypted
relay enabled for optional remote access — set `NAIA_BRIDGE_NO_RELAY=1` to
disable the embedded bridge's outbound relay even when a relay URL was
previously saved, noting that `NAIA_BRIDGE_NO_RELAY=1` controls the bridge relay
only and is separate from desktop shell online checks such as announcements or
updates; for standalone CLI, pass `--no-relay --no-open` or set
`NAIA_BRIDGE_NO_RELAY=1` with `--no-open` to disable both the outbound relay and
automatic browser launch of the hosted web app `https://www.naia.land/app`) and
also available as a standalone CLI package. Note that the **Mac
App Store (MAS)** sandbox build (`packages/shell/src-tauri/tauri.conf.mas.json`,
`naia_bridge_sidecar.rs`) excludes embedded `naia-bridge` sidecar resources due
to macOS App Sandbox restrictions and connects to a separately user-launched
`naia-bridge` over local-only loopback (or an encrypted outbound relay). Relays subscription CLI agents (`claude`, `codex`, Antigravity (`agy`), `grok`,
`muse`, `gemini`), proxies local LLM runtimes (Ollama, vLLM, llama.cpp,
LM Studio), supports account-based **one-Master PC auto-discovery** (`standby`
and explicit Master promotion with `masterEpoch` fencing, where promoting a new
Master invalidates the previous Master's authority, and outbound encrypted
`wss://` relay), serves paired workspace filesystem (`/v1/fs/*`, including
writes within the active workspace scope — standalone CLI defaults to
`Documents/Naia` and embedded Desktop App defaults to `<state-dir>/workspace`
when no `--workspace-allow <dir>` is supplied — governed by approval policies),
and exposes opt-in
terminal (`/v1/exec`, `--allow-exec`, off by default) and browser CDP
(`/v1/browser/*`, `--allow-browser`, off by default) APIs to a paired
`naia-shell` over loopback HTTP or relay.

## Install (Standalone CLI)

Windows (`.exe`/`.msi`), Direct macOS (`.dmg`), and Linux Native Desktop App
builds bundle and auto-start `naia-bridge` automatically. For the Mac App Store
(MAS) sandbox build (which excludes embedded sidecar resources under App Sandbox)
or to run standalone on a headless PC or server:

```sh
npm install -g @nextain/naia-bridge
# or run directly without installing:
npx -y @nextain/naia-bridge --allow-exec
```

Requires Node.js >= 22 for standalone CLI usage.

## Run

```sh
naia-bridge --port 3940 --workspace-allow ~/Naia
```

On first start the daemon prints a 6-digit pairing code. Connect via the
built-in **`Naia Bridge`** app or standalone top-level **Settings > `Local Connection`**
in `naia-shell` (Web App or Native Desktop App). Credential and pairing storage
is separated across three boundaries:

- **Daemon paired-device hashes (`pairings.json`)**: the daemon persists hashed
  pairing tokens in `pairings.json` under its state directory.
- **Browser paired token (`localStorage` / `sessionStorage`)**: `naia-shell`
  stores the paired client token in browser `localStorage` (or `sessionStorage`
  when persistence is disabled).
- **Signed-in account credential persistence (`account-binding.json`)**: when
  bound to a Naia account for multi-PC auto-discovery, the daemon persists the
  account binding credential in `account-binding.json` under its state directory
  with restrictive file permissions (`0600` on POSIX). Remove it at any time via
  `POST /v1/account/unbind` or by deleting `account-binding.json` and restarting the
  daemon.

For multi-PC setups on the same Naia account, additional PCs join in `standby`
mode automatically and can be promoted explicitly (**"Set this PC as Master"**)
with `masterEpoch` fencing (promoting a new Master invalidates the previous
Master's authority) over the outbound encrypted `wss://` relay — no
manual IP configuration or port forwarding needed.

Useful flags:

- `--workspace-allow <dir>` (repeatable): workspace roots the bridge may serve (standalone CLI defaults to `Documents/Naia`; embedded Desktop App defaults to `<state-dir>/workspace` when no workspace is supplied).
- `--allow-exec`: opt in to `POST /v1/exec` (local terminal, off by default).
- `--allow-browser`: opt in to `/v1/browser/*` (local CDP control, off by default).
- `--state-dir <dir>`: daemon state directory (standalone CLI defaults to `$XDG_STATE_HOME/naia-bridge` or `~/.local/state/naia-bridge`, or `naia-bridge-dev` when `--dev` is passed; embedded Desktop App checks `$XDG_STATE_HOME/<naia-bridge|naia-bridge-dev>` first, then the platform-local application data directory `<local-app-data>/naia-shell/<naia-bridge|naia-bridge-dev>`, falling back to the OS temp directory — using `naia-bridge` for prod and `naia-bridge-dev` for dev).
- `--relay-url <url>`: custom outbound encrypted `wss://` relay endpoint (non-interactive CLI startup enables the outbound encrypted relay by default — disable with `--no-relay` or `NAIA_BRIDGE_NO_RELAY=1` — whereas the first-run interactive setup wizard prompts `Enable relay? [y/N]`, off by default until confirmed).
- `--no-relay`: disable the outbound encrypted relay (the bridge binds to loopback `127.0.0.1` by default; `--no-relay` does not override independently configured non-loopback listener settings such as `--host` / `allowNonLoopbackBind`, and setting `NAIA_BRIDGE_NO_RELAY=1` enforces relay disable even when `--relay-url` or a saved relay URL is present).
- `--no-open`: disable automatic browser launch of the hosted web app (`https://www.naia.land/app`); combine with `--no-relay` (`--no-relay --no-open`, or `NAIA_BRIDGE_NO_RELAY=1` with `--no-open`) for standalone CLI startup without outbound relay or browser launch, or pass `--interactive --no-relay --no-open` to launch the interactive console with explicit runtime flags.

See `naia-bridge --help` for the full flag list.

## API

- `GET /health` — health, version, and capability snapshot (adapters, LLM, exec, browser).
- `GET /v1/adapters` — detected CLI and local LLM adapters.
- `POST /v1/chat/stream` — streaming CLI/agent chat relay.
- `GET /v1/llm/providers`, `POST /v1/llm/chat/completions` — local LLM discovery and OpenAI-compatible local LLM proxy.
- `GET /v1/fs/read`, `POST /v1/fs/write` — workspace files (JSON or raw octet-stream).
- `POST /v1/exec`, `GET /v1/exec/status` — opt-in terminal execution.
- `GET /v1/browser/status`, `/v1/browser/targets`, `POST /v1/browser/navigate|snapshot|screenshot` — opt-in browser control.

## License

Apache-2.0
