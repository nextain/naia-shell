# `naia-shell` Local Bridge 설정 UX 계약 (설치·PIN 안내 및 실행 위치/AI 엔진 2계층 분리)

- **작성일**: 2026-12-02
- **대상 제품**: `naia-shell` / `naia-web` (`설정 > 두뇌` — `LocalBridgeSettingsSection`)
- **대상 파일**:
  - `packages/shell/src/components/LocalBridgeSettingsSection.tsx`
  - `packages/shell/src/components/__tests__/LocalBridgeSettingsSection.test.tsx`
  - `packages/shell/src/components/__tests__/LocalBridgeDesktopIpc.test.tsx`

## 1. 배경
기존 `LocalBridgeSettingsSection` UI에는 세 가지 사용성·구조 문제가 있었다.
1. 웹 브라우저에서 `naia-bridge`를 어떻게 설치·실행하는지 안내가 없고, 내부 개발용 문구(`Phase 1 HTTP loopback...`)만 노출되었다.
2. 6자리 페어링 PIN 코드를 어디서 얻는지 설명이 빠져 있었다.
3. `Adapter` 단일 드롭다운에 **AI 두뇌 엔진(LLM/CLI)**(`agy`, `claude`, `codex`, `local-openai`)과 **전송/실행 위치 계층**(`ssh`)이 같은 레벨로 혼재되어 있었다.

## 2. 변경 계약

### 2.1 설치 및 실행 안내 카드 (`data-testid="local-bridge-install-guide"`)
- 빠른 실행 명령(`npx @naia/bridge start`)과 전역 설치 후 실행 명령(`npm install -g @naia/bridge && naia-bridge start`)을 각각 원클릭 복사 버튼(`local-bridge-copy-npx-btn`, `local-bridge-copy-npm-btn`)과 함께 제공한다.
- 복사 성공 시 버튼 텍스트를 `복사됨`으로 2초간 표시하며, `navigator.clipboard.writeText`가 없거나 실패해도 예외를 던지지 않고 안내 메시지로 안전하게 폴백한다.
- 웹 환경(`!desktopAvailable`)에서는 자동 페어링 내장 브리지가 포함된 데스크톱 Naia 앱 다운로드 안내(`local-bridge-desktop-download-note`)를 표시하고, 데스크톱 IPC 환경에서는 숨긴다.
- 기존 테스트 호환을 위해 `data-testid="local-bridge-browser-notice"`를 유지하되, 사용자 친화적 한국어 브라우저 권장 안내(Chromium/Firefox)로 교체한다.

### 2.2 6자리 PIN 페어링 안내 (`data-testid="local-bridge-pair-help"`)
- `local-bridge-pair-code` 입력 아래에 다음 안내를 명시한다:
  - `"터미널에서 naia-bridge를 실행하면 출력되는 6자리 PIN 코드를 입력하세요. (데스크톱 앱은 위 '내장 브리지 시작'으로 자동 페어링됩니다)"`

### 2.3 실행 위치(로컬 vs 원격 SSH)와 AI 두뇌 엔진 2계층 분리
- **1계층 — 실행 위치 / 연결 방식 (`data-testid="local-bridge-execution-mode"`)**:
  - `local`: `로컬 PC (이 컴퓨터)`
  - `remote-ssh`: `원격 서버 (SSH)` — 선택 시 `SSH 대상 (user@host)` 입력(`local-bridge-ssh-target`)을 표시하고, 와이어 설정 `config.adapter`를 `"ssh"`로 저장한다.
- **2계층 — AI 에이전트 / 두뇌 엔진 (`data-testid="local-bridge-adapter"`)**:
  - 실행 위치가 `local`일 때만 표시되며, LLM/CLI 엔진 4종(`agy`, `claude`, `codex`, `local-openai`)만 나열한다(`ssh`는 절대 포함하지 않는다).
  - `local-openai` 선택 시 `Local OpenAI Endpoint`(`local-bridge-endpoint`)와 `Model Name`(`local-bridge-model`) 입력을 표시한다.
- **상태 복원 및 역호환**:
  - `local`에서 선택한 마지막 AI 엔진을 기억했다가 `remote-ssh` → `local` 복귀 시 복원한다.
  - 저장된 `LocalBridgeConfig`가 `adapter: "ssh"`인 경우 초기 실행 위치를 `remote-ssh`로 복원하며, `local` 전환 시 기본값 `agy`로 전환한다.
  - `LocalBridgeConfig` 와이어 스키마(`adapter: "agy" | "claude" | "codex" | "local-openai" | "ssh"`), 기존 `data-testid`, Phase 2d 데스크톱 사이드카 IPC 및 MAS 샌드박스 분기를 100% 유지한다.

## 3. 회귀 테스트 및 검증 명령
- `packages/shell/src/components/__tests__/LocalBridgeSettingsSection.test.tsx` (7건):
  - 헬스 프로브 및 브라우저 안내, 6자리 페어링 및 `sessionStorage` 기본 저장, 실행 위치/AI 엔진 2계층 분리 및 `ssh` 배제·복원, 저장된 `adapter="ssh"` 초기 복원, 설치/실행 안내·복사 버튼·PIN 안내, `navigator.clipboard` 미지원 폴백, 엔진 활성화/해제.
- `packages/shell/src/components/__tests__/LocalBridgeDesktopIpc.test.tsx` (7건):
  - Phase 2d 데스크톱 내장 브리지 자동 시작/페어링/중지/MAS 샌드박스 분기 및 데스크톱 모드에서 웹 전용 다운로드 안내 숨김·2계층 UI 공존 검증.
- 실행 명령:
  ```bash
  cd packages/shell && ./node_modules/.bin/vitest run \
    src/components/__tests__/LocalBridgeSettingsSection.test.tsx \
    src/components/__tests__/LocalBridgeDesktopIpc.test.tsx
  ```
