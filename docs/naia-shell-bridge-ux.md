# `naia-shell` Local Bridge 설정 UX 계약 (설치·PIN 안내 및 실행 위치/AI 엔진 2계층 분리)

- **작성일**: 2026-12-03
- **대상 제품**: `naia-shell` / `naia-web` (`설정 > 두뇌` — `LocalBridgeSettingsSection`)
- **대상 파일**:
  - `packages/shell/src/components/LocalBridgeSettingsSection.tsx`
  - `packages/shell/src/styles/global.css`
  - `packages/shell/src/components/__tests__/LocalBridgeSettingsSection.test.tsx`
  - `packages/shell/src/components/__tests__/LocalBridgeDesktopIpc.test.tsx`
  - `packages/naia-bridge/bin/naia-bridge.mjs`
  - `packages/naia-bridge/test/cli-args.test.ts`

## 1. 배경
기존 `LocalBridgeSettingsSection` UI에는 다음 사용성·구조 문제가 있었다.
1. npm에 미배포된 허위 패키지 명령(`npx @naia/bridge start`, `npm install -g @naia/bridge && naia-bridge start`)이 검증 없이 노출되어 `E404 Not Found`를 유발했다.
2. 설치 안내 영역이 스타일 없는 인라인 `<code>` 줄로 나열되어 있었고, 섹션 내 영문 라벨(`Bridge URL`, `Check Connection`, `6-Digit Pairing Code`, `Pair`, `Disconnect`)과 한국어 설정 UI가 혼재되어 있었다.
3. `packages/naia-bridge/bin/naia-bridge.mjs`는 첫 인자로 `start`를 전달하면 `Unknown argument: start`로 종료되었다.

## 2. 변경 계약

### 2.1 1단계 · 브리지 실행 안내 카드 (`data-testid="local-bridge-install-guide"`)
- 미배포 `@naia/bridge` 명령을 전면 제거하고, Windows PowerShell 5.1/7·CMD·macOS zsh·Linux bash 어디서나 복사·붙여넣기로 바로 실행할 수 있도록 `&&` 없이 줄 단위로 분리된 소스 실행 명령만 제공한다:
  ```bash
  git clone --depth 1 https://github.com/nextain/naia-shell.git
  cd naia-shell/packages/naia-bridge
  npm install
  npm run build
  node ./bin/naia-bridge.mjs
  ```
- 웹 환경(`!desktopAvailable`)에서는 데스크톱 Naia 앱 내장 브리지(자동 페어링)를 우선 안내 카드(`local-bridge-desktop-download-note`)로 강조하고, 수동 터미널 실행은 접기/펼치기 패널(`local-bridge-manual-toggle` / `local-bridge-manual-panel`) 내부의 멀티라인 코드 블록(`<pre><code data-testid="local-bridge-manual-cmd">`) + 우상단 원클릭 복사 버튼(`local-bridge-copy-manual-btn`)으로 제공한다.
- 복사 성공 시 버튼 텍스트를 `복사됨`으로 2초간 표시하며, `navigator.clipboard.writeText`가 없거나 실패해도 예외를 던지지 않고 안내 메시지로 안전하게 폴백한다.
- 전용 CSS(`.local-bridge-install-guide`, `.local-bridge-code-block`, `.local-bridge-code-pre` 등)로 다크/라이트 테마 대비와 375px 모바일 폭 가로 스크롤 안전성을 보장한다.
- 기존 테스트 호환을 위해 `data-testid="local-bridge-browser-notice"`를 유지하며 한국어 브라우저 권장 안내(Chromium/Firefox)를 표시한다.
- macOS·Linux 전역 설치 권한 오류(EACCES) 대응: 수동 패널에 `data-testid="local-bridge-npm-permission-note"` 로 sudo 없는 대안을 안내한다(`npm i -g --prefix ~/.local <tgz>` + `export PATH="$HOME/.local/bin:$PATH"`, 2026-12-10 맥 실물 검증: 내려받기 sha256 일치·설치 종료값 0·`--help` 0·`start --print-ready-json` ready 확인 후 임시 파일 정리). Windows 안내는 그대로 둔다.

### 2.2 2단계 · 연결 및 페어링 & 한국어 라벨 통일 (`data-testid="local-bridge-step-2"`)
- 영문 라벨(`Bridge URL`, `Check Connection`, `6-Digit Pairing Code`, `Pair`, `Disconnect`, `Connected`/`Disconnected`, `Use Local Bridge Engine`)을 한국어(`브리지 주소`, `연결 확인`, `6자리 페어링 코드`, `연결`, `연결 해제`, `연결됨`/`연결되지 않음`, `로컬 브리지 엔진 사용`)로 일관 정리한다(기존 `data-testid` 100% 유지).
- `local-bridge-pair-code` 입력 아래(`data-testid="local-bridge-pair-help"`)에 `node ./bin/naia-bridge.mjs` 실행 시 출력되는 6자리 `Pairing code` 입력 안내와 데스크톱 내장 브리지 자동 페어링 안내를 명시한다.

### 2.3 3단계 · 실행 위치(로컬 vs 원격 SSH)와 AI 두뇌 엔진 2계층 분리 (`data-testid="local-bridge-step-3"`)
- **1계층 — 실행 위치 / 연결 방식 (`data-testid="local-bridge-execution-mode"`)**:
  - `local`: `로컬 PC (이 컴퓨터)`
  - `remote-ssh`: `원격 서버 (SSH)` — 선택 시 `SSH 대상 (user@host)` 입력(`local-bridge-ssh-target`)을 표시하고, 와이어 설정 `config.adapter`를 `"ssh"`로 저장한다.
- **2계층 — AI 에이전트 / 두뇌 엔진 (`data-testid="local-bridge-adapter"`)**:
  - 실행 위치가 `local`일 때만 표시되며, LLM/CLI 엔진 4종(`agy`, `claude`, `codex`, `local-openai`)만 나열한다(`ssh`는 절대 포함하지 않는다).
  - `local-openai` 선택 시 `로컬 OpenAI 엔드포인트`(`local-bridge-endpoint`)와 `모델 이름`(`local-bridge-model`) 입력을 표시한다.
- **상태 복원 및 역호환**:
  - `local`에서 선택한 마지막 AI 엔진을 기억했다가 `remote-ssh` → `local` 복귀 시 복원한다.
  - 저장된 `LocalBridgeConfig`가 `adapter: "ssh"`인 경우 초기 실행 위치를 `remote-ssh`로 복원하며, `local` 전환 시 기본값 `agy`로 전환한다.
  - `LocalBridgeConfig` 와이어 스키마(`adapter: "agy" | "claude" | "codex" | "local-openai" | "ssh"`), 기존 `data-testid`, Phase 2d 데스크톱 사이드카 IPC 및 MAS 샌드박스 분기를 100% 유지한다.

### 2.4 `naia-bridge` CLI `start` 호환 (`packages/naia-bridge/bin/naia-bridge.mjs`)
- `parseArgs(argv)`는 첫 번째 인자가 `"start"`인 경우 오류 없이 무시하고 나머지 플래그를 정상 파싱한다(UI에는 실제 검증된 명령만 표시).

### 2.5 MAS App Sandbox 격리 및 Web+Bridge 런타임 계약 (`B-P2-1`)
- **App Sandbox 권한·프로세스 격리**:
  - `entitlements.mas.plist`에 `com.apple.security.files.bookmarks.app-scope = true`를 선언하고 `com.apple.security.network.server`는 포함하지 않는다.
  - `Info.plist`에 `NSSpeechRecognitionUsageDescription`을 선언한다.
  - `Channel::MacAppStore`에서는 `spawn_oauth_callback_server()`(`127.0.0.1:18792`), `spawn_agent_core()`, `spawn_youtube_bgm_server()`, `write_agent_key`/`remove_agent_key`의 외부 키체인 CLI(`security`) 스폰을 스킵한다.
  - `AdkSetupScreen`/`OnboardingWizard`/`SettingsTab`은 `buildDesktopOAuthLoginParams()`를 통해 `isMasWebCore()` 시 `redirect_uri`를 생략해 `naia://auth?...` 딥링크로 복귀한다.
- **`isMasWebCore()` / `usesWebAgentCore()` 및 NVA 립싱크·TTS 폴백**:
  - `resolveEffectiveTtsProvider()`는 MAS에서 `"edge"` 폴백을 금지하고 `"naia-local-bridge"` → `"nextain"` → `"browser"` 순으로 결정한다.
  - `sentence-pipeline.ts`는 `usesWebAgentCore()`로 MAS NVA 아바타가 `"browser"` 및 `"naia-local-bridge"` 전체 오디오에서 정상 립싱크되도록 보장한다.
- **WebLLM CSP 지시어 병합**:
  - `stage-runtime.mjs` `mergeCspDirectives()`가 기본 `tauri.conf.json` CSP를 보존한 채 `script-src`에 `'wasm-unsafe-eval'`, `connect-src`에 `https://raw.githubusercontent.com https://huggingface.co https://*.huggingface.co https://*.hf.co`를 추가하고, `mergeInstallerInstanceConf()`로 `app.security` 덮어쓰기를 방지한다.

### 2.6 Claude stream-json 프레임 처리 · 턴 종료 · 음성 읽기 범위 (브리지–셸)

- **근거**: `claude` 어댑터 실행 인자(`-p --output-format stream-json --verbose`, `packages/naia-bridge/src/adapter-registry.ts`)와 dev 웹 시험 3-2·3-3·3-4(원문 JSON 말풍선 노출·내부 경로 평문·게이트웨이 TTS 원문 낭독 과금·`hook_started` 뒤 턴 미종료).
- **프레임 종류별 해석** (`packages/naia-bridge/src/adapters.ts` `createClaudeStreamJsonLineParser`, claude는 `assistant` 텍스트만 말풍선에 내보내고 나머지는 상태나 기록만 남긴다 — 73행 약속과 일치):
  - 사용자에게 보이는 글(말풍선·TTS 입력)은 `assistant` 프레임 `message.content[]`의 `text` 블록뿐이다.
  - `system`(`hook_started`·`hook_response`·`init` 등) 프레임은 말풍선 글로 내보내지 않는다. `init`은 내부 경로(`cwd`·`memory_paths` 등) 없이 `init` 상태 표시만, `hook_started`는 훅 이름만의 짧은 `hook` 상태 표시만 낸다.
  - `tool_use`·`tool_result` 블록 원문은 말풍선 글로 내보내지 않는다. `TurnCallbacks`에 CLI 도구·승인 이벤트 채널이 없으므로 도구 호출은 `tool`·`tool_done` 짧은 상태 표시로만 둔다(도구 인자·경로 미포함).
  - `result` 프레임의 비용 칸(`total_cost_usd` 등)·`usage`는 말풍선 글로 내보내지 않는다. `is_error: true`면 프로토콜 오류로 기록하고 `adapter_auth_required` 판별에 쓴다.
  - `result` 프레임이 오면 턴이 끝난 것으로 본다. 그 뒤의 `assistant` 델타는 버리고, 자식이 결과 뒤에도 종료하지 않으면 10초 유예(`RESULT_LINGER_GRACE_MS`) 후 회수한다. 그래도 끝나지 않으면 기존 턴 상한(`turnTimeoutMs`, 기본 5분)이 턴을 `turn_timeout` 실패로 끝내고 안내를 보내 다음 요청이 막히지 않게 한다.
  - JSON으로 해석되지 않는 줄(일반 prose)과 깨진 JSON 조각, 타입 없는 JSON, 처리하지 않는 종류의 타입 프레임(`user`/`tool_result`, `rate_limit_event`, `stream_event` 등)은 모두 말풍선에 내보내지 않고 버린 뒤 `parse_warning` 상태 기록만 남긴다. `tool_result` 내용과 경로는 상태에도 넣지 않는다. 미처리 타입 프레임의 상태 문구에는 알려진 종류(`user`·`tool_result`·`rate_limit_event`·`stream_event`) 또는 `[a-z_]{1,32}`에 맞는 종류 이름만 넣고, 그 밖은 `unknown`으로 적는다. 다른 어댑터(`agy` 등)의 통과 규칙은 바꾸지 않으며, 기존 prose 에코 시험(`bridge-b-fix-10a/11a`·`win-cli-detect`)은 `text-runner` 어댑터(일반 러너 경로, `packages/naia-bridge/test/text-runner-adapter.ts`)로 옮겨 원래 검사 내용을 그대로 지킨다.
- **셸 음성 읽기 범위**:
  - 브리지 턴의 음성 읽기는 말풍선 글(= 위 규칙의 `assistant` 텍스트)만 읽는다. 원문 JSON·상태 표시·오류 문구는 읽지 않는다(오류는 `#572` 규칙대로 말풍선에도 올리지 않는다).
  - 직접 HTTP SSE 턴에도 상한을 둔다(`CreateLocalBridgeAgentDeps.streamTimeoutMs`, 기본 300초). 상한이 지나면 SSE 리더를 직접 취소하고 서버 측 중단을 요청한 뒤 `turn_timeout` 오류(`localBridge.guidance.turnTimeout`)를 내보내 스트리밍 상태를 확정 종료한다. 중계(relay) 경로는 기존 `requestStream` 300초 타임아웃이 종료를 보장한다.
  - 브리지 대화의 음성 읽기가 게이트웨이 TTS로 처리되어 크레딧이 차감될 수 있다는 점을 설정의 로컬 브리지 칸(`data-testid="local-bridge-tts-cost-note"`, 2.3과 같은 그룹)에 한 줄 알린다.

## 3. 회귀 테스트 및 검증 명령
- `packages/shell/scripts/__tests__/store-packaging-contract.test.ts` (16건):
  - `entitlements.mas.plist` security-scoped bookmark 및 `network.server` 부재, `Info.plist` `NSSpeechRecognitionUsageDescription`, `stage-runtime.mjs` MAS WebLLM CSP 지시어 병합·`mergeInstallerInstanceConf` 깊은 병합, `distribution.rs`/`lib.rs` MAS App Sandbox 가드 검증.
- `packages/shell/src/lib/tts/__tests__/mas-runtime-isolation.test.ts` (5건):
  - `isMasWebCore()`/`usesWebAgentCore()` 판별, `buildDesktopOAuthLoginParams()` MAS `redirect_uri` 생략, MAS TTS 폴백 순서(`naia-local-bridge` → `nextain` → `browser`, `edge` 금지), MAS `"browser"` 및 `"naia-local-bridge"` NVA 립싱크 검증.
- `packages/shell/src/components/__tests__/LocalBridgeSettingsSection.test.tsx` (8건):
  - 헬스 프로브 및 브라우저 안내, 6자리 페어링 및 `sessionStorage` 기본 저장, 실행 위치/AI 엔진 2계층 분리 및 `ssh` 배제·복원, 저장된 `adapter="ssh"` 초기 복원, 미배포 `@naia/bridge` 문자열 부재·접기/펼치기·검증된 명령 복사·한국어 라벨·PIN 안내, `&&` 미포함 및 `npm install`/`npm run build` 별도 줄 분리 회귀 검증(Windows PowerShell 5.1 호환), `navigator.clipboard` 미지원 폴백, 엔진 활성화/해제.
- `packages/shell/src/components/__tests__/LocalBridgeDesktopIpc.test.tsx` (7건):
  - Phase 2d 데스크톱 내장 브리지 자동 시작/페어링/중지/MAS 샌드박스 분기 및 데스크톱 모드에서 웹 전용 다운로드 안내 숨김·2계층 UI 공존 검증.
- `packages/naia-bridge/test/cli-args.test.ts` (3건):
  - `parseArgs` 기본값, 선두 `start` 인자 호환, 알 수 없는 인자/비선두 `start` 거부 검증.
- `packages/naia-bridge/test/claude-stream-json.test.ts` (13건, 기존 6건 + 7건):
  - `assistant` 텍스트만 델타로(`hook_started`·`total_cost_usd`·내부 경로·원문 JSON이 말풍선에 없음), 도구 호출은 짧은 상태 표시로, 깨진 JSON·비-JSON prose·타입 없는 JSON은 버리고 `parse_warning` 기록, `result is_error` 프로토콜 오류, `result` 뒤 델타 억제(턴 종료), 가짜 claude 바이너리 SSE 종단 검증, `hook_started` 뒤 정체 턴의 `turn_timeout` 종료, 미처리 종류 프레임(`user`/`tool_result` 가짜 내부 경로 포함·`rate_limit_event`·`stream_event`)과 prose 경고 줄의 말풍선 델타 0건(기존 4건), 타입 없는 JSON·문자열이 아닌 타입 JSON의 델타 0건, 경로 형태 종류 문자열의 `unknown` 상태 표기(신규 3건). 상태 누출 검사는 객체 배열을 `join`하지 않고 전체 글(`JSON.stringify`)로 확인한다.
- `packages/naia-bridge/test/text-runner-adapter.ts` (신규 헬퍼, 일반 러너 경로):
  - `text-runner` 어댑터(`claude` 형상 복사·`outputFormat: "text"`, 파서 미부착으로 원문 그대로 통과). 기존 prose 에코 시험(`bridge-b-fix-10a` [C1]·[H1]·[H2], `bridge-b-fix-11a` 라운드트립·[R9-H3], `win-cli-detect` win32 폴백)을 `claude`에서 옮겨 원래 검사 내용(argv·stdin·세션·승인·감사·cwd)을 그대로 지킨다.
- `packages/shell/src/lib/web-runtime/__tests__/local-bridge-turn-timeout.test.ts` (1건):
  - 끝나지 않는 직접 HTTP SSE 스트림이 상한에 `turn_timeout` 오류로 확정 종료(다음 요청 차단 없음).
- `packages/shell/src/components/__tests__/LocalBridgeSettingsSection.test.tsx` (19건, 기존 18건 + 1건):
  - 브리지 대화 음성 읽기 크레딧 차감 안내(`local-bridge-tts-cost-note`) 1건 추가.
- 실행 명령:
  ```bash
  cd packages/shell && ./node_modules/.bin/vitest run \
    src/components/__tests__/LocalBridgeSettingsSection.test.tsx \
    src/components/__tests__/LocalBridgeDesktopIpc.test.tsx
  cd packages/naia-bridge && npm run build && ./node_modules/.bin/vitest run
  ```

## 기본 작업 폴더 · 인증 실패 · 어댑터 사전 확인 (브리지)

- `--workspace-allow` 가 없으면 브리지가 기본 작업 폴더를 만들어 허용 목록에 넣는다. Windows 는 OS 가 알려 주는 문서 폴더 아래 `Naia`(OneDrive 이동 포함), macOS·Linux 는 `~/Documents/Naia`(권한 0700). 옵션을 주면 그 값만 쓴다. 심링크 탈출 검사(realpath)는 기본 폴더에도 같다.
- ready JSON 의 `workspace {count, first, source}` 와 `/v1/health` 의 `workspaceAllow {count, first}`, `ready`, `reasons` 로 현재 작업 폴더를 보인다. 작업 폴더가 없으면 `capabilities` 에서 `workspace_fs` 를 뺀다.
- CLI 어댑터가 로그인 만료·미로그인·401 로 끝나면 `adapter_auth_required` (한국어·영어 안내, 비밀 값 미포함)를 돌려준다. `/v1/adapters` 의 `auth` 는 `ok|expired|unknown`.
- 인증 실패 판별은 stderr·JSONL 오류 프레임·구조화된 stdout 오류 프레임(`is_error`/`error`형 JSONL만 추출, 원문 prose 제외)만 보고 stdout 모델 출력은 보지 않으며, 낱말 경계(`\b`)를 둬 `max_tokens` 안의 `token`·단독 `access`·`session`·`auth` 에는 걸리지 않고 인증 낱말(auth/oauth/api key/credential/login/`authentication_error`·`authentication_failed`/`failed to authenticate`·`oauth … expired`/401·로그인)과 실패 낱말(invalid/expired/required/unauthorized/만료)이 같이 있을 때만 인정한다. `run/use … /login … authenticate`·`Please run /login`·`claude|codex|gemini login` 같은 CLI 로그인 안내는 참으로 보되, `npm/docker login` 같은 다른 도구 문장과 단독 `session … expired/required`(`session` 은 `X token … expired/invalid/revoked` 형태일 때만 인정)는 제외한다. 인증 실패가 아니면 종료값과 stderr 마지막 줄·구조화 stdout 오류 요약을 자세한 내용에 함께 보인다.
- CLI 실행 파일이 없으면 승인 요청 전에 `adapter_unavailable` 로 바로 돌려준다(HTTP 424, relay 는 `chat_error`).
- 셸 실패 카드는 `localBridgeErrorGuidance` 로 위 코드를 한국어·영어 안내로 보인다.

## 인증 실패 턴의 말풍선·음성 읽기 (브리지+셸)

- 만료 때 CLI 가 오류 글을 `assistant` 프레임으로 내보내도, 그 프레임에 프로토콜 오류 표시(`error` 필드·`is_error`·`is_api_error_message`)가 있으면 파서가 답 글 델타로 내보내지 않고 버린다. 문구(영어 원문) 일치는 쓰지 않으며, 턴의 종료 판정은 `result` 프레임의 오류 표시가 그대로 맡는다.
- 셸은 `adapter_auth_required`·`adapter_unavailable` 로 끝난 턴에서 이미 흘러나온 오류 글을 말풍선 본문에 남기지 않고(자세한 내용에만 원래 실패 카드 문구가 보인다) 음성 읽기(TTS)로 보내지 않는다. 미설치 경로와 같은 카드-only·0회 읽기 동작이다. 그 밖의 오류는 부분 본문 보존(#572) 규칙을 그대로 둔다.
- 회귀 시험: `packages/naia-bridge/test/claude-auth-error-bubble.test.ts` (4건: 오류 assistant 프레임 델타 0건·오류 result 뒤 델타 0건·SSE 영어 델타 0건·정상 턴 통과), `packages/shell/src/components/__tests__/ChatArea.bridge-auth-error.test.tsx` (3건: 말풍선 본문 한국어·영어 원문은 자세한 내용에만·실패 턴 TTS 0건·정상 턴 답변+읽기).

## 모델 미확정 턴의 안내 (셸)

- 저장된 모델이 없고 공급자 기본 모델도 비어 있으면, 셸은 하드코딩된 최후 모델 이름으로 요청을 보내지 않고 턴을 끝낸다. `ChatArea.tsx` 전송 경로의 두 최후 폴백을 삭제하고, `resolvedModel` 이 비면 요청 전에 안내 말풍선(번역 키 `chat.noModel`, 14개 로케일 표에 같은 키)을 띄우고 끝낸다. 공급자 기본 모델이 있는 보통 경로는 그대로 그 모델로 보낸다.
- 이 안내는 음성으로 읽지 않는다. 로그인 필요 안내와 같은 조기 종료 방식에 인증 실패 턴의 문장 청커 우회를 더해 TTS에 넘기지 않는다(브리지 auth-terminal TTS 계약).
- 회귀 시험: `packages/shell/src/components/__tests__/ChatArea.no-model-fallback.test.tsx` (3건: 미확정 시 무요청+안내+TTS 0건·저장된 모델 그대로 전송·공급자 기본 모델로 전송).

## error 조각 code 타입 계약 (셸)

- `AgentResponseChunk` error 조각의 `code` 는 `WireErrorCode | (string & {})` 이다(`packages/shell/src/lib/types.ts`). 브리지가 실제로 넣는 값 — `adapter_auth_required`·`adapter_unavailable`·`turn_timeout`·`local_bridge_unpaired` 등 고정 코드와 서버 HTTP error 본문·SSE `data.code` 에서 온 임의 문자열(`serverCode`) — 이 그대로 도착하기 때문이다. emit 측은 `Record<string, unknown>` 으로 보내므로 닫힌 합집합은 다음 새 코드에 다시 깨진다.
- `WIRE_ERROR_CODES`·`KEYS` 번역 표는 바꾸지 않는다. 브리지 코드는 `isWireErrorCode` 에서 거짓이므로 `wireErrorMessage` 는 기존 `legacyMessage` 폴백을 그대로 탄다.
- 회귀 시험: `packages/shell/src/lib/__tests__/agent-error-chunk-code.test.ts` (3건: 실제 브리지 코드 11종 대입·`WireErrorCode` 24종 대입·비-와이어 판정+폴백). `packages/shell` `tsc -b --force` 가 타입 판정을 강제하므로, 새 코드가 닫힌 합집합으로 회귀하면 이 시험 파일이 컴파일 단계에서 먼저 깨진다.

## 웹 승인 흐름 (브리지 승인 요청 → 승인 카드)

- **원인 확정** (dev web e2e run (cases 3-3/3-4), dev 웹 9544e4b4): 로컬 브리지 턴에서 파일 쓰기·브라우저 조작이 CLI 내부 권한으로 거부되어 300초 뒤 실패했다. 브리지 채팅 SSE는 `status`·`stderr`·`delta`·`done`·`error`만 내보내고(`packages/naia-bridge/src/server.ts` 채팅 스트림), CLI 실행(`ExecutionManager.runCli`, `packages/naia-bridge/src/adapters.ts`)에는 셸로 권한 요청을 올리는 채널이 없다. 따라서 `approval_request` 조각도 202 승인도 오지 않아 어떤 승인 UI도 뜰 수 없었다. 셸 `approval_request` 처리의 데스크톱 분기(`packages/shell/src/components/ChatArea.tsx` `setPendingApproval` → 데스크톱 전용 `PermissionModal`)는 웹(`usesWebAgentCore() === true`)에서 닿지 않는 가지이며, 웹 분기는 승인 관리자로 간다(아래).
- **웹 승인 경로** (이미 연결되어 있으며, 새 승인 창을 만들지 않는다):
  - 에이전트 조각 `approval_request`·`gateway_approval_request` → 웹 분기에서 공유 승인 관리자(`getSharedChatCodeApprovalManager`) `requestApproval` → `ChatApprovalCard`(`data-testid="chat-approval-card"`, 코드 직접 입력 방식). 허용은 `verifyBeforeExecute` 검증 뒤 `sendApprovalResponse(..., "once")`, 거부·만료는 `"reject"`.
  - 브리지 직접 HTTP 202 승인(`fetchWithLocalBridgeApproval`·`createDefaultBridgeApprovalHandler`, `packages/shell/src/lib/web-runtime/local-bridge-client.ts`)과 MAS 워커 `bridge_approval_prompt`(`packages/shell/src/lib/web-runtime/agent-bridge.ts`) → 세션 `LOCAL_BRIDGE_APPROVAL_SESSION_ID`(`"local-bridge"`)로 같은 카드에 오른다. 허용은 `POST /v1/approvals/:id/decision`(`decision: "approve"`, `scope: "once"`, 승인 코드 포함) 뒤 발급된 `approvalToken`으로 1회 재시도하고, 거부·만료는 `decision: "deny"` 로 끝난다(카드에 머무르지 않고 실패로 닫힌다).
  - `"세션 모두 허용"`(`approveAllInSession`)은 로컬 브리지 세션에서 보이지 않게 둔다(`isSessionAutoApprovalForbidden` + 카드 `onAllowSession` 미노출). 데스크톱 비-브리지 승인은 기존처럼 `PermissionModal`이 맡는다.
- **수동 실행 안내**: 수동 패널(`data-testid="local-bridge-manual-panel"`)에 `data-testid="local-bridge-manual-approval-note"` 로 `--allow-exec`(로컬 명령 실행)·`--allow-browser`(로컬 브라우저 제어) 두 선택과 뜻을 알린다(한·영 번역 키 `localBridge.manualApprovalNote`, `packages/shell/src/lib/locales/ko.ts`·`en.ts`). 데스크톱 체크박스(`localBridge.desktopAllowExec`·`desktopAllowBrowser`) 문구 방식을 따른다.
- **턴 진행 중 후속 글**: 스트리밍·TTS 중에도 `↑` 전송 버튼을 유지하고 `■` 취소 버튼을 함께 둔다(`ChatArea.tsx` 전송/취소 블록). 버튼이 사라져 클릭이 허사로 끝나고 입력이 다음 `fill`에 덮여 사라지던 손실을 막고, 진행 중 글은 기존 대기열(`messageQueue`, `scheduleNextQueuedMessage`)로 차례대로 보낸다. Enter 키 경로는 그대로 둔다.
- **회귀 시험**:
  - `packages/shell/src/components/__tests__/ChatArea.bridge-web-approval.test.tsx` (5건): 웹에서 승인 카드 표시·도구/대상/코드, 코드 입력 승인(`once`), `거부+코드` 거부(`reject`), 데스크톱 `PermissionModal` 표시·카드 미표시·`pendingApproval` 설정, 로컬 브리지 세션의 세션-전체-허용 미노출.
  - `packages/shell/src/components/__tests__/ChatArea.bridge-midturn-send.test.tsx` (2건): 스트리밍 중 `↑` 유지·취소 병존, 후속 글 대기열 적재 및 앞 턴 종료 뒤 전송.
  - `packages/shell/src/lib/web-runtime/__tests__/local-bridge-web-approval.test.ts` (3건): 202 → 카드 세션(`local-bridge`) → 승인 시 `decision: "approve"`+`approvalToken` 재시도, `취소` 시 `decision: "deny"`, 만료 시 거부로 닫힘.
  - `packages/shell/src/components/__tests__/LocalBridgeSettingsSection.exec-browser-note.test.tsx` (2건): 수동 패널의 `--allow-exec`·`--allow-browser` 안내(한·영).
- **CLI 권한 위임 → 카드 다리** (alpha-bridge-cli-approval-1211에서 연결): 설치된 Claude Code(2.1.310)에는 `--permission-prompt-tool` 플래그가 없어(`claude --help` 313줄에 없음) 문서화된 PreToolUse 훅 채널로 위임한다. 브리지는 claude 실행에만 `--settings <턴별 임시파일>` 을 붙이고(우회 플래그·codex 인자는 손대지 않음), 훅 명령(동봉 헬퍼)이 루프백+실행별 새 토큰으로 승인 건을 만든다. 진행 중 채팅 SSE에 셸이 이미 아는 `approval_request` 조각을 내보내 카드가 뜨고, 결정이 돌아오면 훅이 허용/거부를 claude에 돌려준다. `--allow-exec` 미설정 시 쓰기·명령, `--allow-browser` 미설정 시 웹 가져오기는 묻지 않고 즉시 거부되며 거부 사유의 `--allow-exec`·`--allow-browser` 한국어 안내는 `permissionDecisionReason`으로 모델에 돌아가 셸 채팅의 모델 답변으로 보인다(실패 말풍선의 "자세한 내용" 필드가 아니다). 쓰기는 작업 폴더 안만 승인 대상이고 밖은 거부한다. 헬퍼가 관측하는 시간 초과·셸 끊김·턴 취소는 거부(fail-closed)이며, 턴 종료 시 미결정 건은 브리지가 취소한다. 훅 자식 시작 실패·Claude 측 훅 타임아웃은 Claude Code에서 non-blocking이라 헬퍼 출력 없이 claude 기본 `-p` 권한 흐름(위임 없던 기존과 같은 거부)으로 돌아간다. claude argv는 `--permission-mode`를 붙이지 않아(회귀시험 고정) 이 폴백이 허용으로 바뀌지 않는다. `"세션 모두 허용"`은 로컬 브리지 세션에 계속 미노출이다.
- **회귀 시험**:
  - `packages/naia-bridge/test/claude-permission-prompt.test.ts` (10건): claude argv `--settings` 포함·우회 플래그 부재·`--permission-mode` 미설정 고정·codex 불변, 훅 설정 모양, 도구 분류, 미설정 시 즉시 거부+한국어 안내, 작업 폴더 밖 거부·안 쓰기 승인 후보, 훅 호출→SSE `approval_request`→승인 결정 확인.
  - `packages/naia-bridge/test/claude-permission-helper.test.ts` (11건): 헬퍼 fail-closed — 승인 시 허용, 거부·만료·취소·시간 초과·연결 끊김·서버 재게이트 거부·설정 누락·비정상 입력은 거부, 비대상 도구는 침묵.
  - `packages/naia-bridge/test/claude-permission-failclosed.test.ts` (8건): 기본 헬퍼가 실행 가능한 `bin` 진입점임·`--settings`의 실제 훅 명령으로 SSE→승인→허용 왕복, 서버 재게이트((나)·(다)·미지 도구·무효 토큰), 턴 종료 시 미결정 건 취소.
  - `packages/shell/src/lib/web-runtime/__tests__/local-bridge-cli-permission-sse.test.ts` (2건): 턴 중 `approval_request` SSE→승인 체인 호출·턴 유지, 비정상 조각 무시·턴 유지.
