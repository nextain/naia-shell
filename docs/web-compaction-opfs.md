# Web Worker OPFS `CompactionPort` 연결 계약 (`naia-shell`)

`naia-shell` 브라우저 Web Worker(`packages/shell/web-worker/agent-worker.ts`)가 `@naia-agent/composition/browser-agent.js`의 `startBrowserAgent`에 결정론적 앵커 압축(`makeAnchoredBrowserCompaction`)과 OPFS 영속 저장소(`makeOpfsCompactionStateStore`)를 연결하는 계약 문서입니다.

## 1. 연결 구조

```
Browser UI ──MessagePort──▶ agent-worker.ts
                                 │
                                 ├─ startBrowserAgent({
                                 │    compaction,
                                 │    compactThresholdTokens: 44_800, // 64K * 70%
                                 │    ...
                                 │  })
                                 │
                                 ├─ 일반 모드 (!isKioskDemo())
                                 │    └─ makeAnchoredBrowserCompaction(
                                 │         makeOpfsCompactionStateStore(() => navigator.storage.getDirectory())
                                 │       )
                                 │         └─ OPFS: .naia/compaction-state.json
                                 │
                                 └─ 키오스크 데모 모드 (isKioskDemo())
                                      └─ makeAnchoredBrowserCompaction() (인메모리 전용, OPFS 미저장)
```

- **모듈 위치**:
  - OPFS 저장소: `packages/shell/web-worker/opfs-compaction-state.ts`
  - 워커 조립 루트: `packages/shell/web-worker/agent-worker.ts`
- **압축 트리거 임계치**:
  - `DEFAULT_CONVERSATION_MAX_TOKENS` (`64,000`)의 70% 소프트 트리거(`44,800` 토큰)를 `compactThresholdTokens`로 전달합니다.
  - 대화 추정 토큰이 임계치를 초과하면 `naia-agent`의 `ChatTurnHandler`가 `compaction.compact()`를 호출하여 앵커 요약(`recap`)을 생성하고 `compacted` 이벤트를 발행합니다.

## 2. OPFS 영속 경로 및 직렬화 계약

- **저장 경로**: `<OPFS root>/.naia/compaction-state.json`
  - 상수: `COMPACTION_STATE_DIR = ".naia"`, `COMPACTION_STATE_FILE = "compaction-state.json"`
- **저장 스키마**: `AnchoredCompactionState` (`version: 1`)
  - 필수 검증 필드: `version === 1`, `sections` (`goal` 및 문자열 배열 `decisions`, `constraints`, `filesModified`, `numbersAndDates`, `openItems`, `supersededValues`), `lastRecap`, `compactedCount >= 0`, `updatedAt`.
  - 선택 검증 필드: `sessionId`, `baseSections`, `lastHandoff`, `baseCompactedCount`, `headOriginSig`, `lastHeadLength`, `lastHeadEndSig`, `tailSigs`, `overrideMap`.
- **쓰기 직렬화 및 안전 종료**:
  - `saveState`는 내부 Promise 체인(`writeChain`)으로 직렬화하여 동시 쓰기 경합을 방지합니다.
  - `createWritable()` → `write(JSON.stringify(state))` → `close()` 순서로 기록하며, 쓰기/닫기 중 실패 시 `writable.abort?.()`를 best-effort로 호출해 반쪽 기록을 정리합니다.

## 3. 키오스크 및 오류 폴백 정책 (Best-Effort)

- **키오스크 데모 모드 (`isKioskDemo() === true`)**:
  - `makeAnchoredBrowserCompaction()`을 저장소 콜백 없이 생성해 인메모리 압축만 수행하며 OPFS에 쓰지 않습니다.
- **오류 내성 (`loadState` / `saveState`)**:
  - 파일/디렉터리 부재(`NotFoundError`), 손상된 JSON, 스키마 불일치(`version !== 1`, 타입 불일치, 음수 카운트 등), `getRoot` 동기/비동기 예외, OPFS 권한 오류(`SecurityError`), 용량 초과(`QuotaExceededError`), `createWritable` 미지원 환경 모두 예외를 전파하지 않습니다.
  - `loadState()`는 `undefined`를 반환하고, `saveState()`는 no-op으로 완료하여 대화 및 압축 흐름을 중단시키지 않습니다.

## 4. 회귀 테스트 목록

- **`packages/shell/web-worker/__tests__/opfs-compaction-state.test.ts`**:
  1. `.naia/compaction-state.json` 정상 `saveState` → `loadState` 왕복 일치(`sessionId`, `supersededValues`, `tailSigs` 보존).
  2. 파일 부재(`NotFoundError`) 시 예외 없이 `undefined` 반환.
  3. 손상 JSON 시 예외 없이 `undefined` 반환.
  4. 스키마 불일치 6종(`version`, 루트 배열, `sections` 누락, `supersededValues`/`tailSigs` 비문자열, 음수 `compactedCount`) 시 예외 없이 `undefined` 반환.
  5. `getRoot` 동기/비동기 실패, 디렉터리/파일 핸들 오류, `createWritable`/`write`/`close` 실패(용량 초과·`abort` 호출 포함), `createWritable` 미지원 시 예외 삼킴(best-effort).
  6. (`--mode web` + `NAIA_WEB_AGENT_DIR`) `makeAnchoredBrowserCompaction` 실결합: 1차 압축(`saveState`) → 새 어댑터 인스턴스(워커 재시작 시뮬레이션) → 2차 압축(`loadState` 복원, 이전 제약 유지, 번복 신값 반영, 번복 구값 차단).
- **`packages/shell/web-worker/__tests__/agent-worker-compaction.test.ts`**:
  1. 일반 모드(`VITE_NAIA_KIOSK_DEMO=0`): `startBrowserAgent`에 OPFS 저장소가 연결된 `compaction`과 `compactThresholdTokens=44800` 전달 검증.
  2. 일반 모드(`VITE_NAIA_KIOSK_DEMO=0`): OPFS `CompactionPort` 연결과 함께 `main`의 `WEB_SHELL_DELEGATED_AX_TOOLS`(`skill_ax_doc_write`) 셸 위임(`app_tool_call` / `app_tool_result`)이 공존·보존됨을 검증.
  3. 키오스크 데모 모드(`VITE_NAIA_KIOSK_DEMO=1`): `startBrowserAgent`에 OPFS 미저장 인메모리 `compaction`과 `compactThresholdTokens=44800` 전달 검증.
