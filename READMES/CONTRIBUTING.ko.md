[English](../.github/CONTRIBUTING.md) | **한국어**
<!-- SPDX-License-Identifier: CC-BY-SA-4.0 -->

# `naia-shell`에 기여하기

> `naia-shell`은 Nextain과 커뮤니티가 함께 만들어 가는 오픈소스 비주얼 에이전트
> 셸이자 로컬 우선 작업 공간입니다. 이 문서는 외부 기여자가 빠르고 안전하게
> 참여할 수 있는 방법을 안내합니다.

## 처음이라면 — 가장 빠른 첫 기여 (15분)

이 문서의 개발 절차 게이트(P01~P05)와 구조 규칙은 **새 기능이나 동작을 바꾸는
코드 변경**에 적용됩니다. **오타 수정·문서 개선·번역·작은 UI 문구 수정은
P01~P05 게이트를 거치지 않으며**, 네이티브 Tauri 데스크톱 앱을 빌드할 필요도
없습니다(아래 [5장](#5-개발-환경-준비) 참고).

AI 코딩 도구(Cursor, Claude Code, Codex, Gemini CLI 등)를 사용한다면 이 저장소를
연 뒤 아래처럼 물어보세요:

> 이 저장소의 `.github/CONTRIBUTING.md`, `README.md`, `.agents/context/agents-rules.json`을 읽고,
> 내가 30분 안에 끝낼 수 있는 'good first issue' 후보 3개를, 각각 어떤 파일을 고치면 되는지와
> P01~P05 게이트가 필요한 변경인지까지 함께 알려줘.

막히면 [Discord](https://discord.gg/FGYJN7auty)에 운영체제(Windows/macOS/Linux)와
실행 결과를 함께 공유해 주세요.

## 1. 저장소 클론 및 탐색

```bash
git clone https://github.com/nextain/naia-shell.git
cd naia-shell
```

저장소의 [`.agents/`](../.agents/) 디렉토리에는 프로젝트의 아키텍처·규칙·컨벤션이
정리돼 있습니다. AI 코딩 도구가 이를 읽고 원하는 언어로 코드베이스를 설명해
줍니다.

## 2. 어떤 언어로 참여해도 됩니다

- **이슈, 풀 리퀘스트(PR), 토론** — 편한 언어로 작성해도 됩니다. 메인테이너가
  번역 도구를 활용해 확인합니다.
- **코드 주석, 커밋 메시지, [`.agents/`](../.agents/) 컨텍스트 파일** — 영어를
  권장하지만, 리뷰 과정에서 메인테이너가 영어 표현을 함께 다듬어 드립니다.

## 3. 스스로 점검하는 구조 (하네스)

사람과 AI 코딩 도구가 함께 기여하는 `naia-shell`에서는 **문서화된 절차와 자동
점검 스크립트(하네스)**로 품질을 유지합니다:

- **개발 절차 게이트 (P01~P05)** — 새 기능은 코드를 쓰기 전에 사용자 시나리오·
  테스트 계획·요구사항을 먼저 작성합니다([6장](#6-코드-기여-절차) 참고).
- **루트 구조 규칙 (F12·F13)** — 저장소 최상위 루트에는 미리 등록된 파일·
  디렉토리만 둘 수 있습니다.
- **헌장(charter) 문서** — [`AGENTS.md`](../AGENTS.md),
  [`agents-rules.json`](../.agents/context/agents-rules.json),
  [`project-structure.md`](../docs/project-structure.md) 같은 핵심 규칙 문서는
  메인테이너의 명시적 승인이 있어야 수정할 수 있습니다.
- **OSS 공개 준비 게이트 (`scripts/oss-readiness.mjs`)** — 시크릿·개인 절대경로·
  제3자 PII·내부 정보 유출 및 온보딩 품질을 결정론적으로 검증합니다.

> 추천 읽기 순서: [`READMES/README.ko.md`](README.ko.md) → [`AGENTS.md`](../AGENTS.md) → [`docs/ARCHITECTURE.md`](../docs/ARCHITECTURE.md) → [`docs/DEVELOPMENT.md`](../docs/DEVELOPMENT.md).

## 4. 기여하는 방법

| 기여 유형 | 난이도 | 시작 위치 |
|---|---|---|
| 문서 개선·번역 | 낮음 | [`README.md`](../README.md), [`READMES/`](../READMES/), [`docs/`](../docs/) |
| 버그 리포트 | 낮음 | [GitHub Issues](https://github.com/nextain/naia-shell/issues)에 재현 절차와 함께 등록 |
| 사용 후기·테스트 | 낮음 | 웹/데스크톱 앱을 사용해 보고 [Issues](https://github.com/nextain/naia-shell/issues) 또는 [Discord](https://discord.gg/FGYJN7auty)에 피드백 공유 |
| 코드 / PR | 중간~높음 | 아래 [6장](#6-코드-기여-절차) 참고 |
| AI 컨텍스트 개선 | 중간 | [`.agents/`](../.agents/)의 규칙·가이드 다듬기 |

> **보안 취약점**은 공개 이슈에 올리지 말고, [보안 정책](../.github/SECURITY.md)에
> 따라 `security@nextain.io`로 비공개 제보해 주세요.

## 5. 개발 환경 준비

### 전제 조건

- [Node.js](https://nodejs.org/) 22 이상, [pnpm](https://pnpm.io/) 9 이상 (`node -v`, `pnpm -v`).
- **Tauri 데스크톱 앱을 직접 빌드할 때만**: [Rust](https://rustup.rs/) stable
  (`rustc --version`) 및 [Tauri 공식 전제 조건](https://tauri.app/start/prerequisites/):
  - **Windows** — [Visual Studio C++ Build Tools](https://visualstudio.microsoft.com/visual-cpp-build-tools/)(C++ 워크로드) + [WebView2 런타임](https://developer.microsoft.com/microsoft-edge/webview2/)(Windows 11 기본 포함).
  - **macOS** — `xcode-select --install`.
  - **Linux (Ubuntu)** — `sudo apt install libwebkit2gtk-4.1-dev build-essential libssl-dev libayatana-appindicator3-dev librsvg2-dev` (Fedora: `webkit2gtk4.1-devel libappindicator-gtk3-devel librsvg2-devel`).

### 설치·실행·테스트

```bash
# 의존성 설치 (저장소 루트에서)
pnpm install --frozen-lockfile

# 루트 TypeScript 코어를 먼저 빌드 (클린 체크아웃에서 @nextain/naia-os-core/shell-compat 해석에 필요)
pnpm run build

# 단독 패키지 빌드·테스트 (@nextain/naia-mcp를 @nextain/naia-bridge보다 먼저 빌드, 형제 레포 불필요)
pnpm -C packages/naia-mcp run build && pnpm -C packages/naia-mcp test
pnpm -C packages/naia-bridge run build && pnpm -C packages/naia-bridge test
node --test scripts/__tests__/oss-readiness.test.mjs

# 범위 지정 shell 단위 테스트 (Rust 빌드 불필요)
pnpm -C packages/shell exec vitest run src/components/__tests__/LocalBridgeSettingsSection.test.tsx

# 클래식 셸 개발 서버 실행
pnpm -C packages/shell run dev
```

#### 네이티브 Tauri 데스크톱 앱 실행 (형제 `naia-agent` 체크아웃 필요)

네이티브 Tauri 데스크톱 앱(`cd packages/shell && pnpm tauri:dev`)은 단독
체크아웃만으로 실행되지 않으며, Rust·OS 전제 조건과 함께 `naia-shell` 옆의
형제 [`naia-agent`](https://github.com/nextain/naia-agent) 체크아웃 및
[`docs/DEVELOPMENT.md`](../docs/DEVELOPMENT.md)에 정리된 의존성 준비 절차가
필요합니다:

```bash
# docs/DEVELOPMENT.md 절차대로 형제 naia-agent 체크아웃 및 의존성 준비를 마친 뒤 실행
cd packages/shell && pnpm tauri:dev
```

> 참고: 루트 `pnpm test`는 형제 `naia-agent` 체크아웃이 필요한 와이어 드리프트
> 계약 테스트를 포함하며 `benchmark/.attest/` 라이브 증명 파일을 갱신합니다.
> 단독 기여 시에는 위의 워크스페이스 단위 테스트 명령을 사용하세요.

통합 웹 빌드(`dev:web` / `build:web`) 설정은
[`README.ko.md`](./README.ko.md#1분-만에-로컬-실행-기여자-퀵스타트)를
참고하세요. Playwright E2E 테스트(`pnpm -C packages/shell test:e2e`)와 전체
데스크톱 패키징 경로는 [`docs/DEVELOPMENT.md`](../docs/DEVELOPMENT.md)를
참고하세요.

### PR 전 구조 및 OSS 공개 준비 점검

PR을 열기 전에 저장소 루트에서 아래 점검을 실행하세요:

```bash
./scripts/enforce-root-structure.sh        # 루트 구조 규칙 확인 (읽기 전용)
node scripts/check-assembly-coverage.mjs   # 시나리오/어셈블리 커버리지 확인
node scripts/oss-readiness.mjs .           # 하드게이트 점검 (시크릿/경로/PII/유출 = 0)
```

> ⚠️ `enforce-root-structure.sh --fix`는 규칙에 등록되지 않은 루트 파일·폴더를
> **삭제**합니다. 커밋하지 않은 변경이 있을 때는 `--fix`를 사용하지 마세요.

## 6. 코드 기여 절차

동작을 변경하는 코드 PR은 다음 **P01~P05** 순서를 따릅니다:

| 단계 | 할 일 | 산출물 |
|---|---|---|
| 0 | 작업할 이슈를 고르거나 새로 등록 | [GitHub Issues](https://github.com/nextain/naia-shell/issues) |
| P01 | 사용자 시나리오(누가·무엇을·왜) 작성 | [`docs/user-scenarios.md`](../docs/user-scenarios.md) |
| P02 | 테스트 커버리지 매핑(Test Coverage Map) | [`docs/user-scenarios.md`](../docs/user-scenarios.md) |
| P03 | 기능 요구사항(FR)·비기능 요구사항(NFR) 작성 | [`docs/requirements.md`](../docs/requirements.md) |
| 구현 | 코드 작성 (F12·F13 루트 구조 규칙 준수) | 소스 파일 |
| P04 | 테스트 작성·실행 (Vitest / Playwright / Tauri E2E) | 테스트 파일 |
| P05 | 요구사항 상태를 Done으로 갱신 | [`docs/requirements.md`](../docs/requirements.md), [`process-status.json`](../.agents/context/process-status.json) |
| PR | 풀 리퀘스트 제출 | 제목 형식 `type(scope): 설명` |

**PR 체크리스트**

- [ ] 새 기능·동작 변경 시 P01~P03을 먼저 작성했다
- [ ] 관련 단위·통합 테스트를 추가했고 통과한다 (`pnpm -C packages/naia-mcp test`, `pnpm -C packages/naia-bridge test`, `node --test scripts/__tests__/oss-readiness.test.mjs`, 범위 지정 `packages/shell` 테스트 등)
- [ ] `node scripts/oss-readiness.mjs .`가 하드게이트 0건으로 통과한다
- [ ] `./scripts/enforce-root-structure.sh` 위반이 없다
- [ ] 헌장 문서를 무단 수정하지 않았다
- [ ] 커밋 메시지가 Conventional Commits(`type(scope): 요약`) 형식을 따른다

## 7. AI 도구 사용

AI 도구를 활용한 기여를 환영합니다. AI 도구를 사용했다면 커밋 메시지 끝에
아래처럼 표기해 주시면 좋습니다(선택 사항):

```text
feat(history): persist conversation history

Assisted-by: Claude Code
```

## 8. 더 깊은 주제

- **제공자(provider)** — STT, TTS, LLM 런타임을 연결하는 모듈
- **AI 스킬** — 에이전트가 반복 작업을 수행할 때 따르는 절차·도구 묶음
- **아키텍처** — 뇌·몸·환경 분리 설계 ([`docs/brain-body-environment.md`](../docs/brain-body-environment.md))

큰 구조 변경을 제안하려면 [GitHub Issues](https://github.com/nextain/naia-shell/issues)에
이슈를 열거나 [Discord](https://discord.gg/FGYJN7auty)에서 먼저 논의해 주세요.

## 9. 라이선스

- **소스 코드** — [Apache License 2.0](../LICENSE)
- **AI 컨텍스트** (`.agents/`, `.users/`, `AGENTS.md` 등) — [CC-BY-SA 4.0](../CONTEXT-LICENSE)

기여하시면 위 라이선스 조건에 동의하는 것으로 간주합니다.
