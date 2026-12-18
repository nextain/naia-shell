# @nextain/naia-bridge

Local bridge daemon for naia-shell: relays subscription CLI agents
(`claude`, `codex`, `agy`, `grok`, `muse`, `gemini`), proxies local LLM runtimes
(Ollama, vLLM, llama.cpp, LM Studio), and exposes an opt-in local
workspace filesystem (`/v1/fs/*`), terminal (`/v1/exec`), and browser
CDP (`/v1/browser/*`) API to a paired naia-shell over loopback HTTP.

## Install

```sh
npm install -g @nextain/naia-bridge
```

Requires Node.js >= 22.

## Run

```sh
naia-bridge --port 3940 --workspace-allow ~/Naia
```

On first start the daemon prints a 6-digit pairing code. Enter it in
naia-shell (Settings > Local bridge) to pair. Pairing tokens are stored
in the OS keychain when available, otherwise in the state directory.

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
