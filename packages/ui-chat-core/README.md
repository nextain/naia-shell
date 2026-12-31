# @naia-shell/ui-chat-core

Shared host-agnostic chat core contract, 3-tier approval UX adapter, DLP guard policy, and streaming turn state machine for:

- `land.naia.app` (`naia-shell`)
- `land.naia.word` (`naia-word`)
- `io.naia.team` (`naia-team-mobile`)

All transport, auth, DLP, and telemetry hooks are injected via `ChatCoreProps` with zero product-specific singletons.

## Modules

- `src/types.ts` — v1.1 contract types (`ChatDlpMode`, `ChatTurnAttachment`, `ChatStreamTransport`, `ChatStreamEvent`, `ChatApprovalRequest`, `ChatCoreProps`, `ChatMessageItem`, `ChatToolCallState`, `ChatTurnState`).
- `src/approval-policy.ts` — 3-tier approval classification (`auto` / `confirm` / `explicit_code`) and `buildApprovalCardViewModel()` (hides raw `APPROVE-...` codes on `confirm` tier).
- `src/dlp-policy.ts` — Pure DLP guard evaluation across `none` / `mode-a` / `mode-b` / `mode-c` with non-bypassable `voiceEnabled` and clipboard/link gating.
- `src/stream-state.ts` — Immutable streaming turn state machine and `runChatTurnWithTransport()` runner with clean `AbortSignal` / `cancelTurn` handling.

## Build & Test

```sh
pnpm run build
pnpm test
```

## License

Apache-2.0
