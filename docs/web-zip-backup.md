# Naia Shell Web Mode — Local OPFS ZIP Backup & Safe Logout Cleanup

## Overview
Browser-only (zero server dependency) local OPFS workspace ZIP backup, restore, and safe logout cleanup for `naia-shell` web mode using `fflate`.

## Architecture & Module Contract
- **Core Module**: `packages/shell/src/lib/web-runtime/web-opfs-zip-backup.ts`
  - `hasUserOpfsFiles(fs?)`: detects user-created/modified files under `naia-adk/work/`, `naia-adk/knowledge/`, `naia-adk/memory-personal.json`, or `naia-adk/naia-settings/memory/`, ignoring untouched default seed `work/index.md`.
  - `exportOpfsWorkspaceZip(fs?)`: collects allowed user OPFS files (excluding hidden `.` entries, `isSensitiveMemoryPath` segments, and derived `naia-settings/knowledge/*/kb.json` caches), enforces 500 files / 50 MiB limits, packs with `fflate.zipSync` + `naia-backup-manifest.json` (`version: 1`, `exportedAt`, `fileCount`), and returns `{ blob, filename: "naia-workspace-backup-YYYYMMDD-HHMMSS.zip", fileCount, totalBytes }`.
  - `importOpfsWorkspaceZip(zipBytes, fs?)`: unzips with `fflate.unzipSync`, enforces atomic pre-write validation against Zip-Slip (`..`, `/`, `\`), hidden segments, sensitive paths, allowlist violations, and zip-bomb limits (500 files / 50 MiB), restores to `naia-adk/<relPath>`, recompiles workspace KB via `compileWorkspaceKb`, and dispatches `WEB_KB_UPDATED_EVENT`.
  - `clearOpfsWorkspaceAfterLogout(fs?)`: removes `work/`, `knowledge/`, `memory-personal.json`, `naia-settings/memory/`, and `naia-settings/knowledge/`, and dispatches `WEB_KB_UPDATED_EVENT`.
  - `triggerZipDownload(blob, filename)`: downloads via `<a download>` + `URL.createObjectURL`/`URL.revokeObjectURL`.

## UI Integration
- **Settings > General > Data & Backup** (`packages/shell/src/components/WebWorkspaceZipBackupSection.tsx`, mounted in `SettingsTab.tsx` when `isWebMode() && !isKioskDemo()`):
  - `web-zip-backup-export`: exports OPFS workspace to `.zip` and downloads it.
  - `web-zip-backup-import-btn` / `web-zip-backup-import-input`: imports `.zip` backup, restores OPFS, and recompiles Knowledge.
- **Web Logout Confirmation Modal** (`packages/shell/src/components/WebLogoutBackupModal.tsx`, triggered from `SettingsTab.tsx` Profile tab logout when `isWebMode() && !isKioskDemo()` and `hasUserOpfsFiles()` is true):
  - `web-logout-backup-and-clear`: exports & downloads ZIP → clears OPFS → completes logout (fail-closed: aborts without deleting OPFS or logging out if export fails).
  - `web-logout-clear-only`: clears OPFS → completes logout.
  - `web-logout-cancel`: closes modal without deleting or logging out.
  - When no user OPFS files exist, proceeds directly to the existing logout flow.
  - Desktop (`!isWebMode()`) and Kiosk Demo (`isKioskDemo()`) remain unchanged.

## Regression Test Inventory
- `packages/shell/src/lib/web-runtime/__tests__/web-opfs-zip-backup.test.ts` (17 tests): `hasUserOpfsFiles`, export/clear/import round-trip + KB recompile + `WEB_KB_UPDATED_EVENT`, Zip-Slip/sensitive/disallowed path atomic rejection, zip-bomb file count & byte limits, `triggerZipDownload`.
- `packages/shell/src/components/__tests__/WebWorkspaceZipBackup.test.tsx` (9 tests): Settings ZIP export/import/empty states, `WebLogoutBackupModal` backup+clear+logout ordering, fail-closed abort on export error, clear-only logout, cancel, Desktop hiding, and `SettingsTab` web logout modal gating.
