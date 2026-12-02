# `naia-shell` Conversation-Scoped Codex Thread Lifecycle (`+` New Conversation Reset)

## Background
In the web runtime (`vivari-codex-engine.ts`), a Codex `threadId` was previously cached for the lifetime of the app-server instance and only reset on auth/session teardown or instruction changes. When a user started a new conversation (`useChatStore.getState().newConversation()`, e.g., clicking `+` 새 대화 in `ChatArea.tsx`), the UI cleared messages and rotated `localSessionId`, but `vivari-codex-engine.ts` reused the previous `threadId` and accumulated `vivari-session-monitor.ts` `turnCount` across conversations.

## Lifecycle Contract
1. **Conversation identity binding (`VivariCodexEngineDeps.getConversationId`)**:
   - `createVivariCodexEngine` accepts an optional `getConversationId?: () => string | null | undefined` dependency and tracks `threadConversationId: string | null` alongside `threadId`.
   - `installVivariCodexEngine` in `vivari-codex-wiring.ts` wires `getConversationId` to `() => useChatStore.getState().localSessionId`.
   - Before starting a turn (`startChat` / `runTurn`), if `threadId` is set and the resolved conversation ID differs from `threadConversationId` (or a deferred reset is pending), the engine resets `threadId`, `threadConversationId`, `threadBaseInstructions`, and `threadDeveloperInstructions` so `thread/start` creates a clean Codex thread for the new conversation.
   - `threadConversationId` is recorded when `thread/start` succeeds and cleared in `teardown()` and `ensureServer()` server replacement.
2. **Explicit new-conversation reset (`handleNewConversation` / `clear_session` / `naia-web-new-conversation`)**:
   - `VivariCodexEngine.handleNewConversation()`, the `clear_session` bridge command, and the `naia-web-new-conversation` window event (dispatched by `ChatArea.tsx` on `handleNewConversation` and bound in `bindVivariCodexAuthLifecycle`) reset the cached thread immediately when idle.
   - If a turn is currently in-flight (`active !== null`), in-flight turn state and workspace locks are left intact; a deferred `pendingThreadReset` flag guarantees the next turn starts a fresh `thread/start`.
3. **Session monitor accuracy (`vivari-session-monitor.ts`)**:
   - `resetVivariSessionForNewConversation()` resets the primary `naia-agent` monitor session (`status: "idle"`, `turnCount: 0`, `startedAt: null`, `activeRequestId: null`, `events: []`) when an idle new-conversation reset occurs or when a conversation switch is detected at `startChat`, keeping `turns` accurate per conversation.

## Regression Tests & Verification
- Test suite:
  - `packages/shell/src/lib/web-runtime/__tests__/vivari-codex-engine.test.ts` (`conversation-scoped thread reset (new conversation)` — 4 regression tests covering same-conversation reuse, conversation switch & switch-back fresh `thread/start` + monitor `turnCount` reset, active-turn-safe `naia-web-new-conversation` / `clear_session`, and `installVivariCodexEngine` -> `useChatStore.localSessionId` wiring)
  - `packages/shell/src/lib/web-runtime/__tests__/vivari-codex-account.test.ts`
  - `packages/shell/src/lib/web-runtime/__tests__/vivari-session-monitor.test.ts`
- Verification command:
  ```bash
  cd packages/shell && ./node_modules/.bin/vitest run \
    src/lib/web-runtime/__tests__/vivari-codex-engine.test.ts \
    src/lib/web-runtime/__tests__/vivari-codex-account.test.ts \
    src/lib/web-runtime/__tests__/vivari-session-monitor.test.ts
  ```
