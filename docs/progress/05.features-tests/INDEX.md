# 05. 기능 테스트 Registry (TEST-F) — V모델 05

<!--
스키마: 이 한 파일 registry. SPEC(04)을 검증하는 통합/계약/유닛 테스트.
추적: 모든 SPEC는 ≥1 TEST-F로 닫힌다. TEST-F는 ≥1 SPEC을 가리킨다(역추적, orphan 0).
컬럼 = | ID | 검증 SPEC | 테스트 요약 | test_ref | 상태 |
실제 테스트 코드 = src/test(vitest). 이 registry = 의도·추적. 코드 유닛테스트는 @spec SPEC-### 태그로 결속.
-->

> **이식 backfill (2026-06-15)**: `src/test/*.{contract,test}.ts`(core 계약·단위·통합 테스트)를 SPEC 별로 정리.
> 상태 = repo-root `npx vitest run src/test` 실행 기준(191 cases pass, 2026-06-15 확인).

## 기능 테스트

| ID | 검증 SPEC | 테스트 요약 | test_ref | 상태 |
|---|---|---|---|---|
| TEST-F-001 | SPEC-001 | F0 control-plane 계약(decideBoot 분류·persist secret strip) + graft smoke | `src/test/f0-control-plane.contract.test.ts`, `f0-graft-smoke.test.ts` | Pass |
| TEST-F-002 | SPEC-002 | F1 자기상태/진단 계약 + live-adapter(old 명령 parity) | `src/test/f1-self-status-approval.contract.test.ts`, `f1-live-adapter.test.ts` | Pass |
| TEST-F-003 | SPEC-003 | 승인 게이트 계약(부재·거부·만료·중복·승인후변경, 소유주 대조) | `src/test/f1-self-status-approval.contract.test.ts` | Pass |
| TEST-F-004 | SPEC-004 | F2 관측 계약(PermissionDenied contain·drift) + live-adapter(old 명령 parity) | `src/test/f2-observe.contract.test.ts`, `f2-live-adapter.test.ts` | Pass |
| TEST-F-005 | SPEC-005 | F3 조작 계약(arg-casing·exec 보안) + live-adapter + reafference 통합 | `src/test/f3-mutate.contract.test.ts`, `f3-live-adapter.test.ts`, `integration-reafference.test.ts` | Pass |
| TEST-F-006 | SPEC-006 | UC1 chat/bridge/shell-compat/chunk-fields/child-stdio/trace 계약·통합 | `src/test/uc1-chat.contract.test.ts`, `uc1-bridge.contract.test.ts`, `uc1-shell-compat.contract.test.ts`, `uc1-chunk-fields.test.ts`, `uc1-child-stdio.contract.test.ts`, `uc1-trace.integration.test.ts` | Pass |
| TEST-F-007 | SPEC-007 | UC12 OnboardingController 계약(stale키 strip·completeWith·complete 가드) | `src/test/uc12-onboarding-controller.contract.test.ts`, `uc12-onboarding.contract.test.ts` | Pass |
| TEST-F-008 | SPEC-008 | V2 voice 도메인(startup-lazy) + live-adapter(parity) | `src/test/v2-voice-domain.test.ts`, `v2-live-adapter.test.ts` | Pass |
| TEST-F-009 | SPEC-009 | 연결/채널 UI 상태·격리, CSP/IPC, native 자격증명·manifest generation/CAS·authority/revoke/child reap, graceful RPC exit와 RPC 실패/hang 1회 force fallback, Agent 쌍방 wire 계약 | `packages/shell/src/components/__tests__/ConnectionsSettingsTab.test.tsx`, `ChannelsTab.test.tsx`; `packages/shell/src/lib/__tests__/discord-api.test.ts`, `csp-no-discord.test.ts`; `packages/shell/src-tauri/src/lib.rs`, `shutdown_lifecycle_tests.rs`; `src/test/uc-wire-v1-paired-proto.contract.test.ts` | Pass |
| TEST-F-010 | SPEC-010 | Gateway·entry wiring·ingress policy·trusted state·messages·inbox·durable dedupe·runtime lifecycle 계약/통합 | `naia-agent:src/test/discord-gateway.contract.test.ts`, `discord-entry-wiring.contract.test.ts`, `discord-ingress-policy.contract.test.ts`, `discord-trusted-state.contract.test.ts`, `discord-messages.contract.test.ts`, `discord-inbox-store.contract.test.ts`, `discord-dedupe.contract.test.ts`, `discord-runtime.integration.test.ts` | Pass |
| TEST-F-011 | SPEC-011 | parser·session/profile generation·yield/control/stop은 계약 테스트. 실제 Tauri는 DJ BGM/첫 text와 전시 greeting, stop만; TTS·live barge-in은 미검증 | `packages/shell/src/lib/__tests__/speech-profile-commands.test.ts`, `packages/shell/e2e-tauri/specs/71-proactive-speech-profiles.spec.ts` | Partial |
| TEST-F-012 | SPEC-012 | Codex provider option·role config roundtrip·keyless chat service와 stage-agent/stage-runtime/tauri/build.rs의 동일 Agent commit 및 proto SHA 고정, 실제 native Shell→Agent→Codex 응답을 검증 | `packages/shell/src/components/__tests__/SettingsTab.test.tsx`, `packages/shell/src/lib/__tests__/adk-store.test.ts`, `chat-service.test.ts`, `src/test/uc-wire-v1-paired-proto.contract.test.ts`, `packages/shell/e2e-tauri/specs/90-codex-live-chat.spec.ts`, `.agents/reviews/codex-shell-live-e2e-2026-07-21.json` | Pass |
| TEST-F-013 | SPEC-013 | Windows/비-Windows Codex CLI 명령 구성·설치/로그인/오류 상태 정규화와 두뇌 설정의 상태 표시·재시도 검증 | `packages/shell/src-tauri/src/lib.rs` 테스트, `packages/shell/src/components/__tests__/SettingsTab.test.tsx`, `packages/shell/e2e/jeonju-course-codex-readiness.spec.ts` | Pass |

## 비고
- Pass = `npx vitest run src/test` 191 cases pass(2026-06-15). `.mjs` 가드 파일 17개는 vitest `process.exit` 아티팩트로 파일레벨 RED 처럼 보이나 케이스 전부 통과(`feedback_test_exit_code_not_pass_count`).
- 셸 소비자 테스트(packages/shell/src/**/__tests__)는 셸 스위트(`pnpm test` 827 pass)에서 별도 — graft seam 통합(onboarding-core.test.ts)은 03(TEST-S-012)에 등재.
- Discord 기능은 최종 고정 스냅샷에서 Shell UI 1304 pass/13 skip, Rust 172/172, Agent 1247 pass/9 skip, paired wire 10/10으로 재검증했다(2026-07-21).
- 유닛테스트 깊이: 마크다운은 TEST-F(통합/계약 의도)까지. 그 아래 개별 유닛은 코드(`src/test`), `@spec SPEC-###` 태그로 추적(후속: 태그 backfill).

## 2026-08-06 Windows NVA/Voice/Media feature tests

| ID | SPEC | Test contract | test_ref | Status |
|---|---|---|---|---|
| TEST-F-014 | SPEC-014 | bundle parser/state transitions/cancellation/config migration/default ADK asset identity와 실제 frame playback 계약 | NVA unit/component tests + focused Playwright/native capture | Planned |
| TEST-F-015 | SPEC-015 | VRAM parser/gate, explicit start/ready/timeout/stop, orphan cleanup, reference voice APIs, no-login and restart roundtrip | settings/lib/Rust lifecycle tests + focused native voice E2E | Planned |
| TEST-F-016 | SPEC-016 | authority reducer와 cold-boot negative, structured skill radio gate, ended transition scope, observed pause toggle | BGM/Radio/Proactive unit + focused Playwright | Planned |
| TEST-F-017 | SPEC-017 | onboarding image capture/fallback, name placeholder, layout migration, icon tooltip/keyboard/ARIA, Windows Discord isolated runner and exit bounds | component/Playwright/Discord integration tests | Planned |
| TEST-F-018 | SPEC-018 | 벤더 매니페스트·설치 테스트, ABI 적합성과 전송 실패 모드, 중계 행렬 각 셀, 격리·무간섭·취소·lease 실브라우저 테스트, 실제 어댑터 계약 테스트(경주·동시 멱등·deadline·재연결·stale ref·캡처 파일), Playwright 도구·승인 e2e, e2e-tauri 생명주기 | node:test + vitest + Playwright + e2e-tauri | Pass (linux, 2026-09-10) |
| TEST-F-019 | PRD-NAIA-BRIDGE-20261130 / win-integrated-app-plan-20261203 | Windows/Desktop 설치본 `naia-bridge` 사이드카 리소스 스테이징·3 OS 리소스 매핑, `naia_bridge_sidecar.rs` 번들 `node(.exe)`·엔트리 경로 해석, NSIS/WiX 구 디렉터리 정리, MSIX/Steam 오버레이 정합, 실제 `node` `--print-ready-json`·stdin EOF 런타임 스모크 및 CI 게이트 계약 | `packages/shell/scripts/__tests__/stage-naia-bridge.test.ts`, `packages/shell/scripts/__tests__/store-packaging-contract.test.ts`, `packages/shell/scripts/__tests__/platform-matrix.test.ts`, `packages/shell/src-tauri/src/naia_bridge_sidecar.rs` | Pass (2026-12-03) |
