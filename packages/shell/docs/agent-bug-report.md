# Agent Bug Report Contract (`submit_bug_report`)

- **Owner**: `naia-shell` (`packages/shell`)
- **Gateway Endpoint**: `POST ${gatewayUrl}/v1/diagnostics/bug-reports`
- **Core Modules**:
  - `src/lib/diagnostics/bug-report.ts` — collection, 1st-stage redaction, 512 KiB trimming, fail-closed submission
  - `src/lib/diagnostics/bug-report-bus.ts` — consent event bus and `requestBugReportWithConsent` orchestration
  - `src/components/BugReportConsentModal.tsx` — explicit inline-style approval modal & `BugReportConsentHost` (mounted lazily in `App.tsx`)

## 1. Tool Invocation Contract

`submit_bug_report` is exposed to the agent via:
1. **Model-facing allowlist**: `MODEL_FACING_TOOL_KEEP_LIST` in `src/lib/model-facing-tools.ts`.
2. **Shell tool dispatch**: `ChatArea.tsx` handles `req.toolName === "submit_bug_report"` and forwards `{ summary }` to `requestBugReportWithConsent`.
3. **Web Workspace RPC**: `vivari-workspace-rpc.ts` handles `{"operation":"submit_bug_report","summary":"..."}`.

### Request Payload (`POST /v1/diagnostics/bug-reports`)
```json
{
  "summary": "Brief description (1..500 chars, redacted)",
  "user_consent": true,
  "conversation_excerpt": [
    { "role": "user", "content": "...", "timestamp": "2026-12-04T04:00:00Z" }
  ],
  "agent_logs": ["[INFO] ..."],
  "app_logs": ["[WARN] ..."],
  "client_meta": {
    "app_version": "0.2.6",
    "sw_version": "dev",
    "platform": "Linux",
    "url": "https://naia.land/",
    "user_agent": "..."
  }
}
```

### Response Receipt
- On approval and HTTP 2xx: `{ ok: true, reportId, receivedAt, redactionCount }` (normalized from gateway `report_id`, `received_at`, `redaction_count`).
- On user cancel or unmounted consent UI: `{ ok: false, cancelled: true }`.

## 2. 1st-Stage Client-Side Redaction & Size Guard

Before showing the preview modal AND again before transmission, `redactSensitiveText` / `buildBugReportPayload` applies:
- **Secrets masked with `[REDACTED]`**:
  - OpenAI-style keys (`sk-...`)
  - NAIA tokens (`naia_...`)
  - Gateway keys (`gw-...`)
  - Bearer tokens (`Bearer <token>`)
  - JWTs (`eyJ... . eyJ... . ...`)
  - Cookies (`cookie=...` / `Cookie: ...`)
  - `Authorization:` headers
  - Query/KV secrets (`api_key=`, `access_token=`, `auth_token=`)
- **Conversation cap**: At most **30** most recent turns (`MAX_CONVERSATION_TURNS = 30`).
- **Payload byte budget**: Total UTF-8 JSON size capped to **512 KiB** (`MAX_BUG_REPORT_BYTES = 524288`). When oversized, oldest entries are trimmed in order: `app_logs` -> `agent_logs` -> `conversation_excerpt` -> `summary` truncation.

## 3. Fail-Closed User Consent Contract

- `submitBugReport(payload, { userConsent, ... })` **MUST** reject immediately with an `Error` and execute **0 network calls** whenever `userConsent !== true`.
- `requestBugReportWithConsent(...)` **MUST** return `{ ok: false, cancelled: true }` with **0 network calls** when:
  1. No `BugReportConsentHost` listener is mounted on the consent bus, OR
  2. The user clicks **"취소"** (Cancel) in `BugReportConsentModal`.
- Only clicking **"승인 및 전송"** in `BugReportConsentModal` transmits the user-filtered, redacted payload with `user_consent: true`.
- `BugReportConsentModal` uses explicit inline `style` objects only (no Tailwind dependency) so it renders reliably across Web and Tauri builds.
