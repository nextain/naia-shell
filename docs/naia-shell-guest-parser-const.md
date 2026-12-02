# `naia-shell` Codex Guest Zero-Eval Parser — Static Bindings & Actionable Errors

## Overview

After `7abdd15d` replaced `new Function` in `packages/shell/scripts/codex-guest/guest.mjs` with a zero-eval recursive-descent literal parser (`parseWorkspaceSource`), LLMs writing multi-line interactive HTML/Markdown files via `exec` (`text(await workspace({...}))`) frequently hit generic parse rejections when using harmless zero-side-effect JS patterns:

1. Top-level static bindings before the single `workspace(...)` call (`const html = \`...\`; text(await workspace({ operation: "write", path: "...", text: html }));`)
2. Passing a statically bound plain request object (`const req = { ... }; text(await workspace(req));`)
3. Shorthand object properties referencing static bindings (`{ operation: "write", path, text }`)
4. Static string array `.join(sep)` (`const html = ["<h1>Hi</h1>", "<p>Body</p>"].join("\\n");`) and static string `+` concatenation (`head + body`)
5. Generic `executeWorkspace` catch-all error hiding the exact failure reason (such as unescaped `${...}` inside `<script>` backtick templates).

## Changes

- **`packages/shell/scripts/codex-guest/guest.mjs`**:
  - Extended `parseWorkspaceSource(source)` to parse top-level `const` / `let` / `var` static literal declarations preceding the single `workspace(...)` call into a null-prototype map (`Object.create(null)`).
  - Supported static string literals, `+` concatenation of string literals and static string bindings, static string array `.join(sep)` (default `","`), numbers, booleans, `null`, arrays, plain objects, shorthand properties referencing static bindings, and passing a statically bound plain object to `workspace(req)`.
  - Added `formatWorkspaceParseError(error)` and updated `executeWorkspace` to preserve `"Use text(await workspace({...})) with a single JSON/object request."` while appending the sanitized parse error reason.
  - Updated unescaped `${...}` template interpolation errors to include an actionable `\${...}` escape hint.
- **`packages/shell/src/lib/web-runtime/vivari-adk-skills.ts`** & **`packages/shell/src/lib/web-runtime/vivari-guest-app-server.ts`**:
  - Added concise developer instruction guidance for writing long HTML/MD files under `work/...` (prefer `skill_ax_doc_write` or bind a static literal first, escaping `\${` inside `<script>` backtick strings).
- **`packages/shell/src/lib/web-runtime/__tests__/codex-guest-workspace.test.ts`**:
  - Expanded regression coverage to 28 tests covering all new static patterns, negative security invariants, error formatting, and zero-eval standalone constraints.

## Zero-Eval Security Invariants

- **Zero dynamic evaluation**: `guest.mjs` contains zero `eval(`, `new Function`, `Function(`, or `node:vm` references, and remains standalone (`node:fs` static import only).
- **Strict identifier & call blocking**: Undeclared identifiers, arbitrary function/method calls (`fn()`, `fetch(...)`, `[1].map(...)`, `[1, 2].join(",")`), and arbitrary top-level statements before `workspace(...)` throw.
- **Prototype & binding safety**: Null-prototype binding map (`Object.create(null)`), forbidden keys/binding names (`__proto__`, `constructor`, `prototype`, JS reserved keywords), duplicate bindings, reassignments, circular references, and nesting depth > `MAX_PARSE_DEPTH` (32) all throw.
- **Template interpolation blocked**: Unescaped `${...}` inside backtick template literals still throws with an actionable `\${...}` escape hint.

## Verification

```bash
pnpm --filter naia-shell test -- \
  src/lib/web-runtime/__tests__/codex-guest-workspace.test.ts \
  scripts/__tests__/stage-codex-guest.test.ts \
  src/lib/web-runtime/__tests__/vivari-workspace-tools-regression.test.ts \
  src/lib/web-runtime/__tests__/vivari-guest-app-server.test.ts
```
