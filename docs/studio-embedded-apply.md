# Naia Studio Built-in App (`land.naia.studio`) & Embedded Apply Bridge

This document defines the Stage-1 contract for embedding Naia Studio inside `naia-shell` and applying generated `.nva` avatar bundles across Desktop (Tauri) and Web runtimes.

## 1. Built-in App Registration & Mounting
- **App ID**: `land.naia.studio`
- **Catalog**: Registered in `STAGE1_HOSTED_MINI_APPS` (`packages/shell/src/lib/app-catalog.ts`) with `nativeBuiltIn: true`, `defaultPriceCredits: 0`, `freeWithoutLogin: false`, `keepAlive: true`.
- **Shell Registration**: `packages/shell/src/apps/studio/index.tsx` registers `NAIA_STUDIO_DESCRIPTOR` (`source: "code"`, `keepAlive: true`, `deferMountUntilActive: true`, `center: StudioCenterArea`) in `appRegistry`.
  - Loaded on shell boot via `import "./apps/studio/index"` in `packages/shell/src/App.tsx`.
  - Also synced on App Store entitlement unlock via `WebAppStoreAdapter` (`packages/shell/src/lib/app-store-adapter.ts`).
- **UI Wrapper**: `packages/shell/src/components/StudioApp.tsx` renders a sandboxed `<iframe>` (`allow-scripts allow-same-origin allow-forms allow-popups allow-downloads`) pointing to `<origin>/<locale>/studio?embed=shell` plus a semantic `<output role="status" aria-live="polite">` banner.
  - Callback/dependency refs are kept stable across parent re-renders so in-flight web downloads complete without losing status updates or `onApplied` notifications.

## 2. `postMessage` Contract & Origin Allowlist
Only messages whose `event.origin` matches `isAllowedStudioOrigin(origin)` are accepted; all other origins are ignored.

### Allowed Studio Origins
- `https://www.naia.land`
- `https://dev.naia.land`
- `https://naia.land`
- Local development HTTP loopback (`http://localhost:<port>`, `http://127.0.0.1:<port>`)

### Message Types
1. **`naia-studio:apply-nva`**
   - `avatarId` (required, safe identifier `/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/`, no `..`)
   - `requestId` (optional string, auto-generated if omitted)
   - `environment` (`"production" | "development"`, inferred from origin if omitted)
   - `downloadUrl` (required for web runtime; optional for desktop)
   - `displayName` (optional display label, truncated to 120 chars)
   - `sizeBytes` (optional positive finite number)
2. **`naia-studio:export-nct`** (reserved for Track 3/4 `.nct` integration)
   - `bundleId` (required safe identifier)
   - `avatarId`, `downloadUrl`, `displayName`, `sizeBytes` (optional)

## 3. `.nva` Download Security Boundary & Size Caps
Validated by `validateStudioNvaDownloadUrl` and `dispatchStudioEmbeddedApply` (`packages/shell/src/lib/studio-embedded-apply.ts`):
- **Protocol**: `https:` only; URL credentials (`user:pass@`) are rejected.
- **Allowed Download Hosts**: `www.naia.land`, `dev.naia.land`, `naia.land`, `api.naia.land`, `api-dev.naia.land`, `studio.naia.land`, `cdn.naia.land`.
- **Path Traversal Blocking**: Rejects `..`, `%2e%2e`, `\`, `%5c`, `%00`, and encoded path separators.
- **Redirect Revalidation**: Final `response.url` is re-validated against `validateStudioNvaDownloadUrl` before reading the body.
- **Size Caps**:
  - Web runtime: **200 MiB** (`MAX_WEB_STUDIO_NVA_BYTES`), enforced on `sizeBytes`, `Content-Length` header (before reading body), and streaming cumulative chunk size (cancels reader immediately on overflow).
  - Desktop/local runtime: **400 MiB** (`MAX_LOCAL_STUDIO_NVA_BYTES`).
- **Archive Integrity**: Verifies ZIP local file header magic bytes (`PK\x03\x04`) via `hasValidZipHeader` before writing to OPFS.

## 4. Runtime Dispatch
- **Desktop (`!isWebMode()`)**: Normalizes to `StudioNvaApplyRequest` and dispatches `STUDIO_EMBEDDED_DESKTOP_APPLY_EVENT` to `StudioNvaApplyHost` (`packages/shell/src/components/StudioNvaApplyHost.tsx`), reusing the existing desktop apply queue without deep-link roundtrips.
- **Web (`isWebMode()`)**: Downloads and validates the `.nva` archive, writes it to OPFS at `naia-adk/naia-settings/nva-files/<avatarId>.nva`, updates shell config (`avatarProvider: "naia-video-avatar"`, `nvaModel: "<avatarId>.nva"`), and emits `WEB_SETTINGS_ASSETS_CHANGED_EVENT` and `naia-config-changed`.

## 5. Regression Test Inventory
- `packages/shell/src/apps/studio/__tests__/studio-registration.test.tsx`
- `packages/shell/src/components/__tests__/StudioApp.test.tsx`
- `packages/shell/src/lib/__tests__/studio-embedded-apply.test.ts`
- `packages/shell/src/lib/__tests__/app-catalog.test.ts`
- `packages/shell/src/lib/__tests__/app-store-adapter.test.ts`

> Note: Central inventory updates in `/opt/nextain-ax-data/repo/docs/developer/product/test-inventory-master.md` should be recorded upon merge to `main`.
