# `naia-shell` `.risum` Declarative Parser & `NaiaCharacterCard` v1 Schema Contract

## 1. Overview

This document defines the declarative `.risum` parser and the unified `NaiaCharacterCard` v1 normalization schema implemented in `packages/shell/src/apps/charcard/`.

- **End-to-end UI integration**: Connected to `packages/shell/src/apps/charcard/card-parser.ts`, `CharCardApp.tsx`, and `locales/messages.ts` (100% backward-compatible for existing `.png`/`.json`/`.charx` callers).
- **Modules**:
  - `packages/shell/src/apps/charcard/risum-parser.ts` — Clean-room binary and JSON `.risum` module parser.
  - `packages/shell/src/apps/charcard/naia-card-schema.ts` — Unified `NaiaCharacterCard` v1 schema, external card normalizers, and scene mapping.
- **Regression test suites**:
  - `packages/shell/src/apps/charcard/__tests__/risum-and-naia-card.test.ts`
  - `packages/shell/src/apps/charcard/__tests__/charcard-risum-nct-integration.test.ts`

---

## 2. Security & Legal Boundaries

1. **Zero Execution / Zero Evaluation**:
   - Executable or script-bearing fields (`regex`, `triggerscript`, `customScripts`, `lua`, `cjs`, `backgroundEmbedding`, `script`, `scripts`, `externalImports`, matched case-insensitively) are **never** evaluated (`eval`, `new Function`, `new RegExp`) or copied into output models.
   - All stripped fields are transparently reported in `strippedExecutableFields` / `safety.stripped_executable_fields` as `{ field, count }`.
   - `lowLevelAccess` in `.risum` modules is recorded solely as a boolean flag (`lowLevelAccessRequested`) and never grants privileges.
2. **Clean-Room Implementation**:
   - Implemented from scratch without copying or translating AGPL/GPL third-party source code.
3. **Local-Only Processing**:
   - No network requests (`fetch`), crawling, or remote loading. Only caller-provided bytes or JSON objects are processed.
4. **Fail-Closed Resource Limits**:
   - `MAX_RISUM_FILE_BYTES`: 512 MiB (`536,870,912` bytes, aligned with `MAX_CHARX_FILE_BYTES`)
   - `MAX_RISUM_JSON_BYTES`: 8 MiB (`8,388,608` bytes)
   - `MAX_RISUM_LOREBOOK_ENTRIES`: `1,000`
   - `MAX_RISUM_ASSETS`: `500`
   - `MAX_RISUM_SINGLE_ASSET_BYTES`: 10 MiB (`10,485,760` bytes; binary/declared assets exceeding this threshold are safely skipped with a warning and recorded in `skippedOversizedAssets` rather than aborting module import, while truncated/out-of-bounds asset ranges still fail closed with `RISUM_TRUNCATED`)
5. **Path Traversal Defense**:
   - Relative asset paths (`background_ref`, `bgm_ref`, `portrait.relative_path`, `extra_media[].relative_path`) containing `..`, leading `/` or `~`, `\`, `:`, empty/`.` segments, or ASCII control characters are rejected and omitted.

---

## 3. `.risum` Parser Contract (`risum-parser.ts`)

### Entry Point

```ts
parseRisumBytes(bytes: Uint8Array, options?: ParseRisumOptions): RisumParseResult
```

### Container Formats

1. **Binary `.risum`**:
   - Header: `0x6f` (magic) + `0x00` (version; other values fail with `RISUM_UNSUPPORTED_VERSION`) + `uint32LE mainLen` + `mainLen` payload bytes.
   - Optional `options.decodeMainPayload(raw)` hook transforms `mainPayload` before UTF-8 JSON decoding (default: identity). Decoded output is also bounded by `MAX_RISUM_JSON_BYTES`.
   - Trailing blocks: loop of `0x01` + `uint32LE assetLen` + `assetLen` bytes (measured and bounded by `MAX_RISUM_ASSETS`; assets larger than `MAX_RISUM_SINGLE_ASSET_BYTES` have their byte range safely skipped and recorded in `skippedOversizedAssets` while metadata, lorebook, and remaining normal assets are preserved), terminated by `0x00` EOF. Unexpected markers fail with `RISUM_INVALID_HEADER`; missing bytes (`offset + assetLen > bytes.byteLength`) or missing EOF fail with `RISUM_TRUNCATED`.
2. **JSON `.risum`**:
   - UTF-8 JSON object (optional UTF-8 BOM and leading whitespace allowed), bounded by `MAX_RISUM_JSON_BYTES`.
   - Accepts either `{ type: "risuModule", module: { ... } }` wrapper or a direct module object `{ name, lorebook, ... }`.
   - Non-empty `name` is required (`RISUM_INVALID_MODULE` otherwise).

### Error Codes

`RISUM_FILE_TOO_LARGE`, `RISUM_INVALID_HEADER`, `RISUM_UNSUPPORTED_VERSION`, `RISUM_TRUNCATED`, `RISUM_JSON_TOO_LARGE`, `RISUM_INVALID_JSON`, `RISUM_INVALID_MODULE`, `RISUM_TOO_MANY_LOREBOOK_ENTRIES`, `RISUM_TOO_MANY_ASSETS`, `RISUM_ASSET_TOO_LARGE`.

---

## 4. `NaiaCharacterCard` v1 & Scene Mapping (`naia-card-schema.ts`)

### Schema Version & Source Formats

- `NAIA_CARD_SCHEMA_VERSION = "1.0"`
- `NaiaCardSourceFormat`: `"ccv2" | "ccv3" | "charx" | "risum" | "agnai" | "janitor" | "cai_export"`

### Normalizers

1. **`normalizeFromCharacterCard(card, opts)`**:
   - Maps `NormalizedCharacterCard` (`card-parser.ts` output) into `NaiaCharacterCard` v1 (`charx` / `ccv3` / `ccv2`).
   - Extracts scenes from `data.extensions.naia.scenes`, `extensions.naia.scenes`, `data.scenes`, or `scenes`; falls back to a default scene `{ id: "default", name: "Default", description: scenario, trigger_keywords: [] }` when `scenario` is non-empty and no explicit scenes exist.
   - Sanitizes all scene/portrait/media relative paths and reports stripped executable fields found in `card.rawJson`.
2. **`normalizeFromRisumModule(mod)`**:
   - Maps `ParsedRisumModule` to `NaiaCharacterCard` (`source_format: "risum"`), propagating `lorebook`, safe `extra_media`, and `safety.stripped_executable_fields`.
3. **`normalizeExternalCardJson(rawJson, hint)`**:
   - Supports local manual import JSON for:
     - **JanitorAI**: `char_name`, `char_persona`, `world_scenario`, `char_greeting`, `example_dialogue`, `personality`, `system_prompt`, `tags`.
     - **Agnai (v2 variant)**: `name`, `description`, `personality`, `scenario`, `first_mes`, `mes_example`, `system_prompt`, `tags`.
     - **Character.AI Official Export**: `character` wrapper or root object with `participant__name` / `name` / `title`, `definition`, `greeting`, `description`, `short_description`.
   - Strips and reports executable fields; returns structured errors (`INVALID_JSON`, `UNSUPPORTED_FORMAT`, `MISSING_NAME`) on invalid inputs.

---

## 5. End-to-End Shell UI Import Wiring (`card-parser.ts` · `CharCardApp.tsx`)

1. **`parseCharacterCardBytes(bytes, fileName)`**:
   - Routes `.risum` extension or `0x6f 0x00` binary magic to `parseRisumBytes(bytes)`.
   - On failure, returns `{ ok: false, code: "RISUM_PARSE_FAILED", detail: res.code }`.
   - On success, produces a `NormalizedCharacterCard` (`sourceFormat: "risum"`, `specVersion: "v3"`, sanitized `rawJson` containing no raw script text) together with `naiaCard` (`normalizeFromRisumModule`) and `strippedExecutableFields`.
   - Automatically attaches `naiaCard: normalizeFromCharacterCard(parsed.card)` to successful `.png`, `.json`, and `.charx` parse results.
2. **`CharCardApp.tsx` & `locales/messages.ts`**:
   - File input `accept` includes `.risum` and `.nct`.
   - `CHARCARD_ENGLISH_MESSAGES` and `CHARCARD_KOREAN_MESSAGES` advertise `.risum`/`RISUM` and `.nct`/`NCT` alongside `.png`, `.json`, and `.charx` across all 5 user-facing guidance and format-error keys (`charcard.subtitle`, `charcard.subtitleMemoryOnly`, `charcard.importDropHint`, `charcard.emptyList`, `charcard.error.NOT_PNG_OR_JSON`).
   - `handleFileImport` enforces `MAX_RISUM_FILE_BYTES` (`512 MiB`) for `.risum` files, and `charcard.error.FILE_TOO_LARGE` reports per-format size limits (`PNG/JSON 20MB · CHARX/RISUM 512MB · NCT 300MB`).
   - Displays a non-intrusive notice banner (`data-testid="charcard-import-notice"`) reporting isolated executable field counts when `strippedExecutableFields.length > 0`, and localized Korean/English error text for `RISUM_PARSE_FAILED`.
