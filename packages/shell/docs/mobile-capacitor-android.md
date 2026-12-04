# Naia Mobile App — Capacitor Android (Stage 1 Contract)

## Architecture Overview

`naia-shell` packages its existing web build (`packages/shell/dist-web`) into an Android WebView container using Capacitor, without modifying or interfering with the desktop Tauri (`packages/shell/src-tauri`) build or workspace lockfile (`pnpm-lock.yaml`).

- **App ID**: `land.naia.app`
- **App Name**: `Naia`
- **Web Asset Directory**: `dist-web` (`packages/shell/capacitor.config.ts`)
- **WebView Scheme**: `https` (`server.androidScheme: "https"`, `android.allowMixedContent: false`)
- **Allowed Navigation Origins**:
  - `www.naia.land`
  - `dev.naia.land`
  - `api.naia.land`
  - `api-dev.naia.land`

To avoid pulling native mobile packages into desktop/web CI, `@capacitor/*` packages are **not** added to `packages/shell/package.json` or `pnpm-lock.yaml`. Instead, `.github/workflows/build-mobile.yml` installs the Capacitor CLI and Android platform in an isolated temporary staging directory during APK builds.

## Mobile Runtime Bridge (`packages/shell/src/lib/mobile/capacitor-runtime.ts`)

| Export | Behavior |
| --- | --- |
| `isCapacitorNativeRuntime(win?)` | Checks `window.Capacitor?.isNativePlatform?.() === true`. Returns `false` safely without throwing in web, desktop Tauri, or SSR environments. |
| `getMobileBridgeTransportPolicy(win?)` | In Capacitor native runtime, returns `{ allowLocalLoopbackSidecar: false, requireRemoteRelay: true }` so mobile never attempts to spawn a local `127.0.0.1` sidecar and always uses remote `naia-bridge` WSS relay pairing. Desktop/web returns `{ allowLocalLoopbackSidecar: true, requireRemoteRelay: false }`. |
| `resolveMobileOAuthRedirectUrl(origin, isNative)` | Returns `land.naia.app://auth/callback` when `isNative` is `true`. When `isNative` is `false`, requires a valid `https:` origin without embedded credentials and returns `${origin}/auth/callback`; blocks `http:`, `javascript:`, `data:`, `file:`, and arbitrary schemes fail-closed. |
| `registerMobileBackButtonHandler(onBack, win?)` | Subscribes to Capacitor `App` plugin `backButton` events when available and returns a cleanup function; safe no-op outside native runtimes. |

## Remote `naia-bridge` WSS Relay-Only Policy

Android devices do not run a desktop `127.0.0.1` local sidecar process. When `isCapacitorNativeRuntime()` is `true`, `getMobileBridgeTransportPolicy()` enforces:

- `allowLocalLoopbackSidecar: false`
- `requireRemoteRelay: true`

All PC control and bridge operations on mobile route through the remote `naia-bridge` WSS relay pairing flow.

## Building the Test APK (`.github/workflows/build-mobile.yml`)

1. Open GitHub Actions → **build mobile (android)** (`.github/workflows/build-mobile.yml`).
2. Trigger **Run workflow** (`workflow_dispatch`) and choose `instance`:
   - `dev` (default)
   - `prod`
3. The workflow runs on `ubuntu-latest` with Java 21, Android SDK, Node 22, and pnpm:
   - Builds `packages/shell/dist-web` (`pnpm run build:web`)
   - Installs Capacitor CLI/Android in an isolated staging directory and applies `packages/shell/capacitor.config.ts`
   - Runs `npx cap add android` → `npx cap sync android` → registers `land.naia.app://auth/callback` deep-link intent filter
   - Runs `./gradlew assembleDebug`
   - Verifies APK size (`> 100 KB`), `AndroidManifest.xml`, and `assets/public/index.html`
   - Uploads artifact `Naia-mobile-<instance>-debug.apk`

## Regression Tests

- `packages/shell/src/lib/mobile/__tests__/capacitor-runtime.test.ts` covers runtime detection, remote WSS relay-only transport policy, OAuth redirect fail-closed validation, hardware back-button listener lifecycle, `capacitor.config.ts` contract, `package.json` isolation, and `.github/workflows/build-mobile.yml` required gates.
