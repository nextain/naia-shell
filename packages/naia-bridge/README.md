# @nextain/naia-bridge (`2.0.0`)

Local bridge daemon for `naia-shell` — **embedded locally in the Naia Native
Desktop App** (Windows / macOS / Linux, 100% offline out of the box with zero
separate Node.js or cloud login required) and also available as a standalone
CLI package. Relays subscription CLI agents (`claude`, `codex`, `agy`, `grok`,
`muse`, `gemini`), proxies local LLM runtimes (Ollama, vLLM, llama.cpp,
LM Studio), supports account-based **one-Master PC auto-discovery** (`standby`
+ explicit Master promotion with `masterEpoch` fencing and outbound encrypted
`wss://` relay), and exposes opt-in local workspace filesystem (`/v1/fs/*`),
terminal (`/v1/exec`), and browser CDP (`/v1/browser/*`) APIs to a paired
`naia-shell` over loopback HTTP or relay.

## Install (Standalone CLI)

The Naia Native Desktop App bundles `naia-bridge` automatically. To run
standalone on a headless PC or server:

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
in `naia-shell` (Web App or Native Desktop App). Pairing tokens are stored in
the OS keychain when available, otherwise in the state directory.

For multi-PC setups on the same Naia account, additional PCs join in `standby`
mode automatically and can be promoted explicitly (**"Set this PC as Master"**)
with `masterEpoch` fencing over the outbound encrypted `wss://` relay — no
manual IP configuration or port forwarding needed.

Useful flags:

- `--workspace-allow <dir>` (repeatable): workspace roots the bridge may serve.
- `--allow-exec`: opt in to `POST /v1/exec` (local terminal, off by default).
- `--allow-browser`: opt in to `/v1/browser/*` (local CDP control, off by default).
- `--state-dir <dir>`: daemon state (default: platform app-data dir).
- `--relay`: connect through the WSS relay instead of loopback HTTP.

See `naia-bridge --help` for the full flag list.

## API

- `GET /health` — `{ ok: true, version }`.
- `GET /v1/capabilities` — adapter, LLM, exec, and browser capability snapshot.
- `POST /v1/chat/completions` — OpenAI-compatible chat relay.
- `GET /v1/llm/providers`, `POST /v1/llm/chat/completions` — local LLM discovery and proxy.
- `GET /v1/fs/read`, `POST /v1/fs/write` — workspace files (JSON or raw octet-stream).
- `POST /v1/exec`, `GET /v1/exec/status` — opt-in terminal execution.
- `GET /v1/browser/status`, `/v1/browser/targets`, `POST /v1/browser/navigate|snapshot|screenshot` — opt-in browser control.

## License

Apache-2.0
