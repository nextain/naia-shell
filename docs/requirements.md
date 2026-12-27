# 요구사항 (P03 — FR/NFR) — 2단계 산출물

## FR-NVA-EXPRESSION — UC-NVA-EXPRESSION

아바타 해제에 따른 사전 로딩 취소는 정상 종료한다. 폐기된 캐릭터의 준비된 발화는 시작할 수 없다. 활성 캐릭터의 파일 오류는 기존 검증을 유지한다.

P05 Done · 로컬 셸 렌더러와 사전 준비 경로 범위. 3인 5표정의 캔버스 비교 및 녹음 재생 시계 일시정지·재개를 확인했다. 배포 후 실제 채팅 음성 생성과 재생은 별도 검증한다.

`expressive_sprites` 발화는 시작 또는 준비 시 선택한 표정의 얼굴과 해당 발음의 입 이미지를 같은 좌표계에 합성한다. 다음 문장의 감정 변경은 재생 중인 문장에 영향을 주지 않는다. 인식하지 못한 값, 미지원 표정, 생각 중, 강도 0은 중립을 쓴다. 파일 검증, 발화 시계, 취소와 기존 full/light 선택 규칙을 유지한다.

## SP-H 홈 첫 화면·앱 열기 (UC-WEB-HOME-1219, 2026-12-19)

SP-H·SP-K의 Done은 로컬 구현과 비로그인 브라우저 검증 기준이다. 로그인 사용자 여정과 개발 서버 반영은 별도 검증 대상으로 남아 있다.

| ID | 요구사항 | 시나리오 | 검증(P02) | 상태 |
|---|---|---|---|---|
| FR-WEB-HOME-1219.1 | 깨끗한 첫 실행에서 상단 막대·채팅·홈 타일을 가리는 전면 시작 오버레이를 두지 않는다. 네 가지 스타터 동작(페이지 만들기·작업공간·캐릭터·브리지)과 1회성 첫 사용 표시, 해제 영속(앱 진입 포함)은 시작 안내(도움말) 진입점에서 주문형으로 제공한다. | UC-WEB-HOME-1219 | `AppMainContent.web-home-no-block.test.tsx`, 실 Chromium 1366·820 첫 실행 클릭 가능 확인 | Done |
| FR-WEB-HOME-1219.2 | 시작 안내는 단일 도움말 호스트로만 연다. 미확인 때는 도움말 단추에 작은 표시를 두고, 기존 안내와 빠른 스타터 동작을 같은 대화상자에서 제공한다. 오버레이를 중복하지 않고, 닫힌 상태에서는 Escape를 가로채지 않으며, 인증·로그아웃 상태를 노출하지 않는다. | UC-WEB-HOME-1219 | `WebHome.test.tsx` 도움말 시험, `WebStarterCards.wave2.test.tsx` 동작·영속 시험 | Done |
| FR-WEB-HOME-1219.3 | 좁은 세로 화면(390×844)에는 햄버거 메뉴와 겹치지 않는 별도 "앱" 실행 단추(≥44px)를 메뉴 옆에 둔다. 같은 고정·순서·편집 원시와 단일 앱 대화상자 호스트를 쓰며, 고정 앱을 먼저 보여주고 나머지 허용 앱은 같은 패널에서 검색한다. 셸·등록·카탈로그를 중복하지 않는다. | UC-WEB-HOME-1219 | `WebHome.test.tsx` 서랍 시험, 실 Chromium 390 실행기·서랍·복귀 확인 | Done |
| FR-WEB-HOME-1219.4 | `ax-dashboard`·`ieumoffice`·`blackjack`·`nts-edu-helper`(짧은 별칭 포함)는 새 추천·제안·홈 목록에 노출하지 않는다. 기존 설치·고정·활성 앱의 실제 경로는 유지하며, 서랍에서는 고정·활성된 경우에만 예외로 보여준다. | UC-WEB-HOME-1219 | `web-home-pins.test.ts`, `WebHome.test.tsx` 제외 시험 | Done |
| FR-WEB-HOME-1219.5 | 긴 앱 이름은 말줄임으로 맞추고(대화상자 라벨 `min-width: 0`), 데스크톱 시계·날짜 균형을 유지한다. 모바일 메뉴 열기·닫기 단추는 겹치지 않고, 설정에서 돌아오면 홈으로 복귀한다. 터치 대상은 44px 이상, 축소 모션에서는 전환을 끈다. | UC-WEB-HOME-1219 | `AppMainContent.web-home-no-block.test.tsx`, 실 Chromium 3폭 배치 확인 | Done |
| FR-WEB-HOME-1219.6 | 기본 홈의 고정 항목은 작업공간·캐릭터 카드·설정·앱스토어·음악이다. 대화와 입력을 유지하며 실제 시각과 날짜를 표시한다. 개별 타일에 이름을 표시하고 기존 밝은 테마와 어두운 테마를 따른다. | UC-WEB-HOME-1219 | WebHome, Chromium 1366·820 | Done |
| FR-WEB-HOME-1219.7 | 앱 설치 권리와 홈 고정을 구분한다. 홈 편집은 완료할 때만 저장하고 취소하면 원래 상태를 유지한다. 모든 고정을 해제해도 새로고침 후 빈 상태가 유지된다. 앱 서랍에서 다시 고정하면 홈과 서랍 양쪽에 즉시 반영된다. | UC-WEB-HOME-1219 | WebHome, web-home-pins | Done |
| FR-WEB-HOME-1219.8 | 검색한 앱의 고정을 바꿔도 입력값과 초점을 유지한다. 목록에서 사라진 경우 검색으로 돌아간다. Tab·Shift+Tab은 열린 대화상자 안에서 순환한다. Esc로 닫으면 호출한 자리로 돌아간다. | UC-WEB-HOME-1219 | WebHome, Chromium 검색·고정·복귀 | Done |
| FR-WEB-HOME-1219.9 | 앱을 열고 돌아와도 대화 초안과 재생기를 유지한다. 휴대폰에서 전체 화면 앱을 쓰는 동안에는 해당 앱의 닫기와 탭을 가리지 않는다. 앱을 닫으면 홈의 앱·메뉴 단추를 복구한다. | UC-WEB-HOME-1219 | AppBar, AppMainContent.web-home-no-block, Chromium 설정 복귀 | Done |
| FR-WEB-HOME-1219.10 | 가로 웹 화면에서 설정으로 이동해도 홈 상단의 음악·메뉴 구성을 유지한다. 세로 설정의 닫기 경로와 다른 앱의 표시 정책은 유지한다. | UC-WEB-HOME-1219 | AppMainContent.web-home-no-block, AppBar, 브라우저에서 메뉴 열기·닫기 | Done |

## Local Bridge brain selection and chat routing (2026-12-18)

| ID | 요구사항 | 시나리오 | 검증(P02) |
|---|---|---|---|
| FR-LOCAL-BRIDGE-BRAIN.1 | 두뇌 설정에서 로컬 브릿지를 선택하면 페어링 전에도 선택을 유지하고 같은 화면에 연결·페어링 수단을 표시한다. 페어링 토큰은 기본 설정에서 localStorage에 보존하고, 성공 시 로컬 브릿지 에이전트와 WebFS를 활성화한다. | UC-LOCAL-BRIDGE-BRAIN-SELECT-20261218 | `SettingsTab.test.tsx`, `LocalBridgeSettingsSection.test.tsx` |
| FR-LOCAL-BRIDGE-BRAIN.2 | 인증·설정 동기화는 메모리에서 활성화된 local-bridge를 자동 엔진 선택이나 재연결 대기로 덮지 않는다. 저장된 Vivari 설치가 실패하면 오류 종류와 무관하게 `direct`로 되돌려 준비되지 않은 엔진을 선택 상태로 남기지 않는다. | UC-LOCAL-BRIDGE-BRAIN-SELECT-20261218 | `web-chat-engine-choice.test.ts` |
| FR-LOCAL-BRIDGE-BRAIN.3 | local-bridge 선택 중 `chat_request`는 로컬 브릿지 에이전트로 전달하고 직접/Vivari 엔진 미가용 오류를 만들지 않는다. | UC-LOCAL-BRIDGE-BRAIN-SELECT-20261218 | `web-engine-select.test.ts`, `local-bridge.test.ts`, `ChatArea.test.tsx` |

## WebGPU hosted model defaults (2026-11-27)

| ID | 요구사항 | 검증 |
|---|---|---|
| FR-WEBGPU-MODEL-DEFAULTS.1 | 로그인 또는 클라우드 전환 시 기본 메인은 카탈로그에 있는 `gpt-6-luna`(`high`), `deepseek-v4.1-flash`(`xhigh`), `gpt-6.1-terra`(`xhigh`), `solar-pro4` 순서로 고른다. 기본 보조는 Luna(`low`)를 우선한다. 저장된 사용자 설정과 키오스크 전용 기본값 및 폴백을 보존한다. | 첫 로그인·온보딩·클라우드 전환 및 일반·키오스크 카탈로그 집중 시험 완료 |
| FR-WEBGPU-MODEL-DEFAULTS.2 | 웹 두뇌 설정은 Luna의 `max`를 제공한다. 사용자가 명시적으로 고른 `max`는 웹 워커의 게이트웨이 요청에 포함된다. | 설정 선택 코드와 모의 전송 집중 시험 확인 |

> **현재 Windows 로컬 표현 기준 (2026-08-06):** 별도 GPU 프로파일은 없다. NVA는 GPU·로그인과 무관한 사전 생성 web-player다. 감지 VRAM 6GB 이상이면 Voice 설정에서만 `voxCPM 2 local voice`를 명시적으로 켜고 끌 수 있으며 로그인은 필요하지 않다. 자세한 활성 계약은 이 문서의 `2026-08-06 active Windows NVA/Voice/Media contract`와 [`windows-6gb-voice.md`](windows-6gb-voice.md)를 따른다. [`windows-8gb-nva.md`](windows-8gb-nva.md) 및 FR-CASCADE.1~22의 Ditto/TRT/Cascade 프로파일 조항은 비규범 이력이다.

`[Phase 05 (P03 요구사항)]`

> 추적: P01 `user-scenarios.md` + P02 Test Coverage Map → P03. **범위 = foundation tranche(F0~F3)** 우선(나머지 tranche 는 착수 시 확장). **상태: 초안 — 2회 클린 리뷰 대기.**
> 원칙: FR=foundation 시나리오에서 도출, NFR=1단계 구조 불변식 + fault-isolation. 각 요구사항 = P04 통합 테스트 대상.

## 기능 요구사항 (FR) — foundation tranche

| ID | 요구사항 | 출처 시나리오 | 검증(P02) |
|---|---|---|---|
| **FR-F0** | 외부 키 없이 naia-adk workspace **최소 부팅**(control-plane init) — **손상 분류**: integrity/security-critical(신원·정책·무결성 config) = **block/fail-closed**; optional/cosmetic = **contain + 정직 보고**(비차단) | UC12-min·S01·S02 | 부팅 trace + negative(손상 설정) |
| **FR-F1.1** | naia 가 **자기 상태 read-only 관측·정직 보고**(system-status·diagnostics·device·설정/연결 degradation) — 오보 금지 | UC11·S09·S10·S11·S44·S12a | InteroceptivePort 계약 + 정직성 |
| **FR-F1.2** | **ApprovalPort 최소계약 선잠금**(승인부재·거부·만료·중복·승인후 컨텍스트변경) — F3 전 확정 | UC13·S12 | ApprovalPort 계약 + 상태전이 trace |
| **FR-F1.3** | 자기상태/승인 실패가 **planning·route·skill 선택을 오염시키지 않음**(downstream contamination 차단) | (횡단) | 통합 contamination 테스트 |
| **FR-F1.4** | **승인-세션 최소 결속** — *필수*: `correlation id`(승인↔실행↔결과 동일) + 승인-실행 *동일 session·context*; *불변식*: 다른 session/context 의 승인으로 실행 불가. **+ 행위 스코프 결속**: 승인은 *구체 행위(target·op·body·env)* 에 묶임. **실행 *전* 불일치(pre-exec drift) = block/재승인**(side-effect 없음). (실행 개시 후 drift = FR-F3.3 abort+미확정.) body·env·target·op = 실행 게이트. **context identity canon** = 결정적 **digest**{session id + workspace root(**canonical: symlink/mount/대소문자 정규화 또는 안정 workspace id** — raw path drift 방지) + active surface/app(*headless/비-앱=null 허용, host-neutral*) + 승인시점 config 버전 + client id} (병렬 세션 구분; substrate별 값 부재 허용 = NFR-substrate-agnostic 정합) — 이 집합 불일치 = post-approval drift = 재승인 필요. (lease 전체=DEFER, 이 subset 만 지금) | UC13·UC10a(min) | binding 계약 |
| **FR-F2** | host-system **read-only 관측**(파일·프로세스 상태 조회, 변경 X) — 권한 밖 경로 거부·미지원 환경 정직 보고. **외부 간섭 drift 감지**(observed vs expected; **expected 권위 우선순위** = 선언적 목표상태 > 마지막 승인 의도 > 직전 관측 스냅샷(상위 존재 시 그것 적용 — 결정적)) | UC7a·S33/S34(read) | EnvironmentPort observe + negative + drift |
| **FR-F3.1** | **승인 → host-system mutating**(파일 편집·명령 실행) — 승인 경로 *먼저*, 그 위에 변경 | UC13→UC7·S07·S12 | ApprovalPort+EnvironmentPort mutate |
| **FR-F3.2** | mutating 결과 **reafference**(`commanded→acknowledged→observed→mismatch`) — 의도/실행/실제 분리 | UC7(reafference) | 통합 reafference 테스트 |
| **FR-F3.3** | negative(exit-block): 승인거부·권한부족→차단; **mutation 불확정 상태 전체 처리** — timeout·interrupt/cancel·partial(side-effect unknown)·**실행 개시 후** post-approval drift·acknowledged-but-not-observed → abort + 결과 미확정 정직 보고 + disposition(↓). (실행 전 drift = FR-F1.4 block/재승인) | UC7 negative | negative + uncertain-state |

## 기능 요구사항 (FR) — 대화 transcript 영속 (S05, V1-track 선행 — 2026-06-18)

> 범위: foundation tranche **밖**, 사용자 우선순위로 선행(text Phase1). 음성·멀티모달 = Phase2+(DEFER). NFR = 횡단 NFR(특히 isolation·substrate-agnostic·provenance·error-model) 적용.

| ID | 요구사항 | 출처 | 검증(P02) |
|---|---|---|---|
| **FR-CONV.1** | agent(전두엽)가 각 text 대화 turn(user+assistant, 가용 시 tool/thinking/cost)을 turn 종료 시 `{adkPath}/conversations/{sessionId}.jsonl` append(`ConversationLogPort`). 실패=격리(턴 안 깨짐; naia-memory.save 형제 위치) | S05a·UC1 | conversation-log 계약(append·격리·no-throw) |
| **FR-CONV.2** | sessionId(대화별)가 shell→proto→domain→handler 배선 → 세션별 파일 분리. 누락=단일 fallback 세션(크래시 금지) | S05a | sessionId 배선 계약 |
| **FR-CONV.3** | shell 이 Rust IPC 로 `{adkPath}/conversations` list/read/delete(**writer 없음**) — **agent 부재/죽음에도 동작(E1)**. adkPath 경계 밖 거부 | S05b·UC12 | conversation-store 계약 + e2e-tauri 경계 |
| **FR-CONV.4** | HistoryTab 소스 = 죽은 directToolCall → Rust IPC. 재시작 후 과거 대화 목록·복원 | S05b | 통합(대화→재시작→복원 golden) |
| **FR-CONV.5** | transcript 메시지 스키마 = **modality-확장 가능**(`{role,content,timestamp, modality?, audioRef?…}`) — Phase1 text만, 음향 필드 예약(naia-memory 잠재기억 forward-compat; 음성 경로 비밀봉) | S05c | 스키마 계약 |

## 기능 요구사항 (FR) — 워크스페이스 전환 설정 복원 (S72, 셸 feature — 2026-06-24)

| FR | 요구사항 | UC/시나리오 | 검증 |
|----|---------|-----------|------|
| **FR-WS.1** | 워크스페이스(ADK path) 전환(SettingsTab 폴더선택·Apply) 시 그 워크스페이스 config.json(persona·userName·agentName·honorific·speechStyle·locale)을 `readNaiaConfig` 로 읽어 localStorage `naia-config` 로 복원 후 reload — 초기 설정(AdkSetupScreen)과 동형(비대칭 해소) | S72a·UC12 | 복원 병합 계약(`applyWorkspaceConfigToLocal`) |
| **FR-WS.2** | UI 정체성 설정(vrmModel·backgroundImage·backgroundVideo·bgmTrack·customVrms·customBgs)을 워크스페이스별 `{adkPath}/naia-settings/ui-config.json` 에 저장(write)·복원(read). agent config.json 은 `stripForAgent` 유지 — UI키는 ui-config.json 으로만(env 오염 방지) | S72b | ui-config 분리 계약 |
| **FR-WS.3** | 전환 후 avatar store(VRM/배경)·테마·persona 가 복원값 재적용(reload 경유). 누락 키 = 번들 기본 폴백(크래시 금지) | S72a | 복원 폴백 계약 |

## 기능 요구사항 (FR) — localStorage SoT: adkPath 뿐, 설정 SoT = naia-settings/ (UC-CONFIG-SOT, 2026-07-15 루크 원칙)

**원칙**: localStorage 는 오직 `naia-adk-path`(부트스트랩 포인터)만 **권위**로 갖는다. 사용자 설정
(persona·이름·말투·locale·모델·VRM·배경)의 SoT 는 `naia-settings/config.json`·`ui-config.json`.
localStorage `naia-config` 는 파일에서 하이드레이트되는 **순수 렌더 캐시**(107곳 동기 `loadConfig()` 리더용, 권위 없음).

| ID | 요구사항 | UC | 검증 |
|----|----------|-----|------|
| **FR-CONFIG-SOT.1** | 부팅 시 `naia-config` 는 **파일에서 하이드레이트**된다 — 병합에서 `...local` base 제거 → `{ ...(fileConfig ?? {}), ...(uiConfig ?? {}) }`(파일 절대 우선, `applyWorkspaceConfigToLocal` 와 동형). 부트스트랩 키(`workspaceRoot`/adkPath·`onboardingComplete`)만 명시 보존. `if(!fileConfig && !uiConfig)` = 캐시 wipe 방지. 순수함수 `mergeBootConfig` 로 추출(테스트 가능) | S-CONFIG-SOT-1 | 부팅 병합 계약(스테일 persona 를 파일이 덮는가) |
| **FR-CONFIG-SOT.2** | `syncConfigToFile()`(localStorage→config.json 되쓰기)은 **하이드레이션 완료 후에만** 실행. 하이드레이션 전 스테일 localStorage 를 파일에 되쓰지 않는다(800ms 디바운스 레이스 차단). stale-URL 대비 sync 는 하이드레이트 후 재실행 | S-CONFIG-SOT-2 | 되쓰기 게이트 계약(하이드레이션 전 write 없음) |
| **FR-CONFIG-SOT.3** | 무회귀 — `stripForAgent`·키체인·107곳 동기 `loadConfig()` 리더 **무변경**. 캐시의 권위만 박탈 | S-CONFIG-SOT-3 | 기존 adk-store/config 테스트 무회귀 |
| **FR-CONFIG-SOT.4** | **UI 설정 SoT 완성** — `extractUiConfig`(ui-config.json write) 가 `UI_IDENTITY_KEYS`(9개) 대신 **`UI_ONLY_CONFIG_KEYS` 전체**를 뽑는다. "config.json 에서 strip 하는 UI 키 = ui-config.json 에 쓰는 키" 가 일치해야, 파일 SoT 없는 키(vllmTtsHost·theme·appPosition·bgmVolume·ttsProvider·liveProvider 등)가 부팅 시 리셋되지 않는다. read/병합은 이미 통짜(`{...file, ...ui}`)라 대칭 자동. ⚠️ FR-CONFIG-SOT.1 도입 시 드러난 회귀(로컬 보이스 호스트 `vllmTtsHost` 미저장)의 근본 수정 | S-CONFIG-SOT-4 | ui-config 왕복 계약(UI_ONLY 전체 write→read 라운드트립) |
| **FR-CONFIG-SOT.5** | **AdkSetup 화면 중 되쓰기 게이트 유지** — `showAdkSetup` 분기에서 `configHydratedRef=true` 로 선마킹하지 않는다(하이드레이션 없이 게이트가 열려 mount-time `syncConfigToFile` 이 스테일 캐시를 파일에 되쓴 2026-07-16 시연장 클로버의 한 축). 설정 완료 → `showAdkSetup=false` → 하이드레이션 effect 재실행 후에만 게이트 개방 | S-CONFIG-SOT-2 | `e2e/config-sot-boot.spec.ts`(실 UI 부팅 3계약: 하이드레이션·무클로버·읽기지연 경쟁) |
| **FR-CONFIG-SOT.6** | `write_naia_config`는 입력이 JSON 객체인지 먼저 검증하고, UTF-8 임시 파일 전체 기록·디스크 동기화 후 같은 디렉터리에서 원자 교체한다. 중단·잘못된 입력·쓰기 실패 시 기존 `config.json`을 손상시키지 않는다 | S-CONFIG-SOT-5 | Rust 원자 저장 계약(한국어 왕복·덮어쓰기·invalid 입력 보존) |
| **FR-LOCALE-SETTINGS.1** | Settings의 locale 선택은 config/workspace 준비와 저장 중 상태를 피커 잠금 및 접근 가능한 진행 표시로 드러낸 뒤 화면 번역과 local config 캐시에 반영하고, 워크스페이스 `naia-settings/config.json`에 저장한 뒤 실행 중 agent 설정을 reload한다. 저장 전 음성 locale 이벤트를 보내지 않으며 config 파일 쓰기 실패 시 화면과 캐시를 이전 언어로 복원한다. config 저장 후 ui-config 부가 쓰기 실패는 경고로 남기며 저장 상태를 되돌리지 않는다. agent 부재(`available: false`)는 정상이며, 실행 중 reload 실패는 파일 저장 성공 상태와 분리해 화면에 재시도 동작을 제공한다. locale은 agent 소비 설정이므로 UI config에서 중복 관리하지 않는다. 기존 config의 `ko`도 다음 언어 선택에서 현재 선택값으로 갱신하고 재기동 시 파일에서 복원한다. 구버전 ui-config locale은 agent config locale이 없을 때만 부트 폴백하며, agent locale이 생긴 뒤 저장할 때 제거한다. 첫 실행에서는 감지 locale을 온보딩의 전체 config 쓰기에 전달한다. 구 셸에서 바꾼 언어는 새 셸로 왕복 복원되지 않으므로 현재 셸 설정에서 다시 선택해야 한다. | S-LOCALE-SETTINGS | adk-store 직렬화·legacy 정리 계약 + boot-merge/persona 왕복 복원 계약 + SettingsTab 저장 순서·실패 복구·접근 가능한 진행 표시 계약 + 첫 실행 locale 저장 + 설정 Playwright 좁은 폭 검토 |

### NFR
- **동기 렌더 제약**: localStorage 캐시는 유지한다(rip-out 불가 — 107곳 sync 리더가 React 렌더/이벤트/store init 에서 await 불가). 캐시는 read-through, 권위는 파일.
- **비대칭 해소**: 부팅 병합과 워크스페이스 전환(`applyWorkspaceConfigToLocal`)이 **동일 패턴**(파일만 base)이어야 한다. 부팅만 `...local` 을 쓰던 것이 유일 버그원.
- **레이스 안전**: 하이드레이션(IPC 2회 await)과 디바운스 sync(800ms) 간 순서를 플래그로 강제 — "먼저 끝난 쪽이 이긴다"에 의존 금지.

> NFR: NFR-isolation(복원 실패가 전환 자체 안 깸) · NFR-deny-default(ui-config.json 도 adkPath 경계 가드 = 기존 Rust read/write_naia_config 패턴 재사용).

## 기능 요구사항 (FR) — 파이프라인 TTS 셸 직접 (#363, 셸 feature — 2026-06-25)

> 범위: foundation tranche 밖, 사용자 우선순위. new-core agent 엔 TTS 합성이 없어 `tts_request` IPC 가 Rust dispatcher 에서 drop → 무음(#363). A안 = 셸 직접 합성(realtime 음성 경로와 동형, agent 우회). 트랙: alpha-adk `naia-os-tts-shell-direct-2026-06-24.md`.

| FR | 요구사항 | UC/시나리오 | 검증(P02) |
|----|---------|-----------|------|
| **FR-TTS.1** | 파이프라인·프리뷰 TTS 를 셸이 직접 합성(`lib/tts/synthesize.ts`) — agent 우회. browser(isClientSide)는 기존 speechSynthesis 유지 | S-TTS·UC2 | `synthesize.test.ts`(provider 분기) · 셸 vitest |
| **FR-TTS.2** | provider 분기: nextain(gateway `POST /v1/audio/speech`, `X-AnyLLM-Key: Bearer`)·vllm(OpenAI-compat)·edge(MS WS)·browser(speechSynthesis). **nextain creds(naiaKey/gatewayUrl)를 pipelineVoiceConfig 두 구성 지점에 탑재** = 무음 직접원인 해소. 사용자 키를 받는 Google/OpenAI/ElevenLabs TTS는 존재하지 않는다 | S-TTS | `synthesize.test.ts` · `third-party-cloud-voice-absent.test.ts` |
| **FR-TTS.3** | edge WS 실패 시 browser speechSynthesis 폴백(`onstart/onend/onerror`로 avatar speaking 상태 누수 방지) → 기본값 무음 금지. 합성 실패 = `audioQueue.skipOrdered(seq)` 로 ordered 슬롯 해제(후속 오디오 stall 방지) | S-TTS | `edge-tts.test.ts` · audio-queue |
| **FR-TTS.5** | 시연판 지나 목소리가 바쁨(503·429)이면 Retry-After 초(유효하지 않으면 1초, 최대 2초) 뒤 지나로 한 번 더 요청하고, 그래도 실패하면 그 문장만 구글 목소리로 대체한다. 다른 실패는 즉시 대체하고 대기 중 중단은 AbortError로 끝낸다. | S-TTS | `synthesize.test.ts` |
| **FR-TTS.4** ([#585](https://github.com/nextain/naia-shell/issues/585)) | Naia Cloud TTS(`nextain`) 기본 목소리는 Azure Neural HD `ko-KR-SunHi:DragonHDLatestNeural` / `Hyunsu`. 게이트웨이 `cost_usd`는 API×1.1이며 셸은 서버 금액을 다시 곱하지 않는다. 피커 순서: edge → naia-local-voice → nextain. BYO API TTS는 제거한다 | S-TTS · UC-VOICE-TTS-HD | `registry.test.ts` · `sentence-pipeline.test.ts` |

### Azure omni live (#585, 2026-09-10)

| FR | 요구사항 | UC/시나리오 | 검증(P02) |
|----|---------|-----------|------|
| **FR-VOICE-AZURE.1** | `azure-realtime`은 nextain omni 경로 id. #670 이후 Naia-account 채팅 선택기에는 없다. 저장된 live 설정은 id 패턴으로 계속 omni로 본다. 목소리는 sunhi/hyunsu | UC-VOICE-LIVE-AZURE | `registry.test.ts` · `slots.test.ts` |
| **FR-VOICE-AZURE.2** | 음성 연결은 게이트웨이 `/v1/voice-live`로만 간다. Gemini `/v1/live`로 보내지 않는다. `gpt-4o-mini` live는 제품에 없다 | UC-VOICE-LIVE-AZURE | `resolve-live-provider.test.ts` |

### Third-party cloud voice removal (#603, epic #589)

| FR | 요구사항 | UC/시나리오 | 검증(P02) |
|----|---------|-----------|------|
| **FR-VOICE-CLOUD-OFF.1** | Shell voice 설정과 런타임에는 Google/OpenAI/ElevenLabs TTS·STT, Gemini Live, OpenAI Realtime, 또는 Naia의 Google-backed Live 경로가 없다. 남는 음성 경로는 Azure Neural HD/Voice Live, Naia local GPU/VoxCPM2, vLLM, browser Web Speech, Edge TTS, Vosk/Whisper다 | S-VOICE-CLOUD-OFF · UC2 | `third-party-cloud-voice-absent.test.ts` · focused TTS/STT/live unit tests |
| **FR-VOICE-CLOUD-OFF.2** | 기존 설정의 제거된 provider/backend/voice 값은 부팅 시 Edge 또는 Azure retained route로 정규화되고, 제거된 voice API credentials는 local cache와 selected ADK secure store에서 다시 읽거나 agent로 전송하지 않는다 | S-VOICE-CLOUD-OFF · UC2 | `config.test.ts` · `config-secrets.test.ts` · `secure-store.test.ts` · `useAgentAuthSync.test.ts` |
| **FR-VOICE-CLOUD-OFF.3** | direct cloud voice endpoints, direct Gemini Live Rust commands, direct voice API key inputs, and obsolete voice E2E cases are deleted rather than hidden behind a runtime flag | S-VOICE-CLOUD-OFF | `src-tauri` cargo check · Settings/ChatArea tests · provider absence proof |

> NFR: NFR-isolation(합성 실패가 턴 안 깸·슬롯 누수 0) · NFR-efferent-async(audioQueue 순서·interrupt 정합). ⚠️ 라이브 네트워크/edge-WS 왕복 = 실 앱(naiaKey) 검증 천장.

## 기능 요구사항 (FR) — capability-driven 모델 설정 (#365, 크로스레포 — 2026-06-25)

> 범위: gateway(project-any-llm) + 셸. omni 모델(STT+LLM+TTS 통합)을 독립 슬롯 가정과 충돌 없이 수용. 사용자 결정: gateway capability manifest + **AppConfig 평면 유지**(UI 슬롯 도출, 중첩 마이그레이션 없음). 트랙: `naia-capability-driven-settings-365-2026-06-25.md`.

| FR | 요구사항 | UC/시나리오 | 검증(P02) |
|----|---------|-----------|------|
| **FR-CAP.1** | gateway 가 capability SoT — `GET /v1/models`(`model_catalog.py`, no-auth) 카탈로그. 클라 `fetchNaiaModelCapabilities` 가 override(실패 시 static fallback) | S-CAP·UC12 | `test_models.py`(gw) · `capability-fetch.test.ts` |
| **FR-CAP.2** | `deriveSettingsSlots(caps)` 로 설정 슬롯 동적 전개 — omni→음성 in/out 커버(외부 STT/TTS 숨김), 텍스트→외부 둘 다 노출. binary `isSelectedOmni` 불리언 대체. config 평면 유지 | S-CAP | `slots.test.ts` · 셸 vitest |
| **FR-CAP.3** | `ModelCapability` = llm/omni/asr/stt/tts/vlm/image/video/avatar/world — gateway `CAPABILITIES` vocab 와 동기 | S-CAP | types · model_catalog |

> NFR: NFR-isolation(gateway 미가용 시 static fallback·무회귀) · NFR-port-canon(/v1/models 스키마). 동작 보존 = 적대 리뷰로 `showVoiceSection ≡ !isSelectedOmni`(전 모델) 확인.

### Naia account hosted text models (#396, 2026-07-30; Motif 3, 2026-10-22)

| ID | Requirement | Verification |
|---|---|---|
| **FR-NAIA-AZURE.1** | Naia-account (`nextain`) picker는 `deepseek-v4-flash`, `solar-pro4`, `solar-mini`, `motif-3`, `gpt-5.6-luna`를 정적 fallback과 gateway catalog에서 노출한다. Codex ChatGPT 모델은 `codex` provider에 남긴다. 빠진 nextain id는 기본값 `deepseek-v4-flash`로 옮긴다. (#670; Motif 3, 0.2.4) | registry/catalog unit |
| **FR-NAIA-AZURE.2** | 선택은 기존 `naia-settings/config.json` SoT에 저장되고 재시작 후 복원된다. | config roundtrip + Settings FE |
| **FR-NAIA-AZURE.3** | 일반 chat은 기존 Shell→Agent provider pipeline과 Naia key를 사용해 정확한 model ID를 보낸다. DeepSeek 요청은 tools/tool_choice를 보내지 않고 Grok은 기존 tool policy를 유지한다. 별도 Azure/direct-provider transport를 만들지 않는다. | request-body capture + controlled integration |
| **FR-NAIA-AZURE.4** | gateway의 `supports_tools`와 `upstream_provider`를 반영하며, gateway 실패 시 다른 provider/model로 silent fallback하지 않는다. | positive/negative catalog tests |
| **FR-NAIA-AZURE.5** | Gateway 가격은 이미 원가의 1.1배인 최종 고객가이며 Shell은 추가 가산 없이 그대로 표시한다. | exact pricing unit |
| **FR-NAIA-AZURE.6** | OpenAI-compatible 모델과 Anthropic Messages 모델의 protocol/운영 상태를 구분하며 quota가 없는 Opus를 선택 가능하다고 오표시하지 않는다. | metadata + disabled apply unit |
| **FR-NAIA-AZURE.7** | 기동 시 예전 평면 `model`(구조화 `llmRoles.main` 없음)의 nextain id 는 선택기 모델이면 그대로, 퇴역 id(`RETIRED_NEXTAIN_MODEL_IDS`, #670·#603)면 기본값으로 옮긴다. 그 밖의 id 는 게이트웨이 `GET /v1/models` 에서 상태가 없거나 `live` 로 나오면 유지하고, 목록에 없으면 기본값으로 옮기며, 목록을 못 읽으면 바꾸지 않는다. 확인 중 사용자가 바꾼 설정은 덮지 않는다. (#707) Status: Done | UC-NAIA-LEGACY-MAIN-MODEL · `registry-gateway-models.test.ts` · `useAgentAuthSync.test.ts` |
| **FR-RECOMMENDED-MODELS.1** | Default to Terra 6.1 xhigh when available and otherwise the next available recommended server model. Provide recommended, price, and performance ordering; label economical choices and show requested memory guidance for explicitly selected local Qwen models. Preserve per-model reasoning choices. | UC-RECOMMENDED-MODELS-ICON-WEB-PATH; registry and Settings unit tests |
| **FR-SHELL-MARK-WEB-PATH.1** | Use the transparent three-dot mark for app icons and branding. In the browser, activating the file tree displays the ADK workspace path; preserve desktop behavior. | UC-RECOMMENDED-MODELS-ICON-WEB-PATH; browser and path tests |
| **FR-NAIA-MOTIF.1** | Motif 3은 나이아 공개 ID `motif-3`와 gateway key `motif:motif-3`를 사용한다. Shell은 gateway 가격(입력 $0.26, 출력 $1.04, 캐시 $0.052 / 1M tokens)을 가산 없이 표시하고, 실측 기준(10회 중 구조화 tool_calls 9회 이상)을 넘은 경우 `supportsTools: true`로 노출한다. Status: Done | registry + SettingsTab contract; capability-settings E2E |

**Deferred**: Coding Workers, Pi lifecycle, Workspace coding UX and role eligibility are not part of #396.

## 기능 요구사항 (FR) — VRAM tier 로컬 프로파일 (#2, 셸측 슬라이스 — 2026-06-25)

> 범위: private deployment draft 의 **naia-shell UI측만**. 로더(fetch/launch)·auto-download = device RTF hardware gate=DEFER. 정본 tier manifest = private tier manifest (outside this repo). **hard rule F1: 측정 RTF 없이 realtime 단정 금지.** 트랙: `naia-vram-tier-capability-bridge-2026-06-25.md`.

| FR | 요구사항 | UC/시나리오 | 검증(P02) |
|----|---------|-----------|------|
| **FR-VRAM.1** | GPU VRAM 감지(Rust `detect_gpu_vram`, nvidia-smi) → 설정 UI 가 tier(6/12/24G+) 표시·수동 override. 감지 실패=null→수동 선택 | S-VRAM·UC12 | gpu 파싱 단위 · `vram-tiers.test.ts` |
| **FR-VRAM.2** | `selectVramTier(vramGb)`+`tierProvidedCapabilities` → **opt-in 시** effectiveCapabilities 에 fold(deriveSettingsSlots 반영, 로컬 tier 가 커버하는 외부 슬롯 숨김). **기본 off=무변경**(안전 기본값) | S-VRAM | `vram-tiers.test.ts` |
| **FR-VRAM.3** | footprint = private footprint measurement(avatar + TTS models). 각 tier `realtime: measurement-gated`(F1) — RTF 단정 0. 로컬 serving/auto-download = DEFER(loader 게이트) | — | F1 가드 테스트 / DEFER |
| **FR-VRAM.4** | **VRAM 예산 내 슬롯별 로컬 추천(숨김 아님)**. `tierRecommendedSlots(tier)`(tier capability llm/tts/avatar → 슬롯 main/tts/avatar 로컬 추천값) → ① 설정 두뇌 탭 GPU 프로파일 아래 추천 요약 ② 각 슬롯 셀렉터(main/tts/avatar) 추천 옵션 배지 ③ 프로파일 탭 슬롯 개요 배지 ④ 온보딩 provider step 추천 표시. **외부 슬롯 숨김 안 함(FR-VRAM.2 fold 채택 안 함)** — F1: 런타임 매니저 readiness 보고 전 숨김 금지. tier=null(off/미달)=추천 0(클라우드 유지) | S-VRAM·UC12 | `tier-slots.test.ts`(6/6: 8G→tts만, 12G→tts+avatar, 24G→+main, null→0) |

> NFR: NFR-isolation(VRAM 미감지·tier off 시 무회귀) · F1(measurement-gated, RTF 단정 금지). FR-VRAM.4 는 추천(표시)만 — 슬롯 자동변경·숨김 없음(사용자 선택·확인 보존).

## 기능 요구사항 (FR) — S-SLOT 게이트+6슬롯 설정 모델 (#gate-slots, 셸 feature — 2026-06-28)

> 범위: naia-shell 설정/온보딩 **클라우드 슬롯**측. 구 engine/ai/models/memory 분산을 게이트+6슬롯으로 통합("설정 헷갈림" 해소). **Naia는 provider가 아니라 접근 유형(게이트)** — 이전 naia/byo/local 3프로파일 전제 오류 폐기. 트랙: `.agents/progress/naia-model-slots-architecture-2026-06-28.md`(2-clean 수렴). 로컬 런타임(cascade·통합 VRAM)은 **DEFER**(wm 언블록 후 · Phase 1.2b/1.4).
>
> **상태: Done (P04→P05, 2026-06-29)** — 클라우드 슬롯측 구현 완료. 검증: `settings-slots.contract.test.ts`(23/23 GREEN), `SettingsTab.test.tsx`(S-SLOT 2건), `e2e/settings-slots.spec.ts`(Playwright 3/3 — 게이트·3그룹·Gemini 기본값 적용 실 UI). 구현: 1.1 슬롯 모델(`lib/slots/model.ts`)·1.2a 게이트+3그룹 UI(3-profile 잔재 제거 R1-7)·1.3 Gemini 기본값(`applyNaiaSlotDefaults`, §9 #5 해결 gemini-3.5-flash/3.1-flash-lite)·1.5 온보딩 게이트→슬롯 순서. DEFER: 1.2b(로컬 설정 영역)·1.4(통합 VRAM)·Phase 6(STT 완전통합) — wm/별도 슬라이스.

| FR | 요구사항 | UC/시나리오 | 검증(P02) |
|----|---------|-----------|------|
| **FR-SLOT.1** | **naia 계정 게이트**(binary, naiaKey 파생)가 최상위 분기. 계정=크레딧 접근 권한. **GPU·로컬 옵션은 게이트 무관**(R1-3 — `detectGpuVramGb>0` 또는 host 입력으로 계정·비계정 모두 로컬 엔드포인트 노출) | S-SLOT·UC12 | `settings-slots.contract.test.ts`(게이트 파생·로컬 무관) |
| **FR-SLOT.2** | 6 슬롯 **각각 독립 설정**: LLM main · LLM sub(범용·기억전용 아님) · embedding · STT · TTS · video avatar. 3 그룹(Brain·Voice·Avatar) UI | S-SLOT | `settings-slots.contract.test.ts`·`settings-tab.test.ts` |
| **FR-SLOT.3** | naia 계정 시 **Naia 기본값 자동 적용**(현재 main=gemini-flash·sub=gemini-flash-lite·embed=cpu offline·tts=Gemini TTS·stt=free). UI는 특정 공급자 이름이 아닌 Naia 관리 기본값으로 표기하며 사용자 개별 override를 허용한다. memory 역할 기본값 = Naia gpt-5.4-nano(#692, 직접 고른 memory 역할은 유지) | S-SLOT | `settings-tab.test.ts`(기본값 적용) |
| **FR-SLOT.4** | 설정 탭·온보딩 모두 **게이트→슬롯 순서**. 구 engine/ai/models/memory 탭 중복 통합·재배열(회귀 无) | S-SLOT·UC12 | `onboarding-fresh.spec.ts` + Playwright E2E(게이트→클라우드 슬롯 흐름) |
| **FR-SLOT.5** | **0.2.5 계약으로 갱신:** 범용 보조 모델은 `llmRoles.sub`와 옛 `subLlm*`를 쓴다. 옛 설정에 `sub`·`subLlm*`가 비고 `memoryLlm*`만 있으면 보조 역할과 기억 역할이 그 값을 각각 이어받는다. 보조 모델을 따로 고르면 보조 역할은 새 선택을 쓰고 기억은 기존 `memoryLlm*`를 유지한다. 기억·압축·인공지능 개발 도구 모음(ADK) 배치 등 기존 소비 경로와 비용을 보존한다. 이전의 `memoryLlmProvider` 범용 저장 및 이름 변경·동시 쓰기 설명은 이 계약으로 대체한다. 상세 우선순위는 [기존 기억 설정과의 관계](#기존-기억-설정과의-관계). | S-SLOT·UC-SM-01 | `UT-SM-02`, `IT-SM-11·12` |
| **FR-SLOT.6** (2026-07-15) | embedding 슬롯 offline(CPU) 모델에 **다국어(한국어) 2종** 노출 — `multilingual-e5-large`(1024d, 고정확) · `paraphrase-multilingual-MiniLM-L12-v2`(384d, 경량·빠름). all-MiniLM/all-mpnet 은 **영어 전용**이라 한국어 회상 품질 낮음(실측 2/5). **UI 라벨에 언어 명시**(`[영어 전용]`/`[한국어·다국어]`)로 유저가 구분 가능(핵심 요구). 배선 3-repo: naia-memory OfflineEmbeddingProvider(모델 allowlist·e5 q8 dtype·프리픽스) + naia-agent(검증 allowlist·dims 계약) + shell(union·드롭다운·i18n). 각 경계·SDLC 준수. 기본값(NAIA_SLOT_DEFAULTS) 무변경 | S-EMBKO·S-SLOT | `settings-slots.contract.test.ts`(offline union·다국어 2종 roundtrip) + naia-memory `embeddings.test.ts`(dims) + naia-agent `memory-adapter-embedding.contract.test.ts`(dims·allowlist) |

> NFR: NFR-isolation(슬롯 변경이 타 슬롯·부팅 안 깸) · NFR-deny-default(게이트 미설정 시 안전 기본값). ⚠️ 로컬 설정 영역(1.2b)·통합 VRAM(1.4)·STT 완전통합(Phase 6) = wm/별도 슬라이스 DEFER.

## 기능 요구사항 (FR) — 프로파일 UX 일관화 + 로컬 음성 정직화 (실사용 피드백, 셸 feature — 2026-06-30)

> 범위: naia-shell 설정 **프로파일 탭 디자인 일관화** + **naia-local-voice(로컬 음성) 정직화** (Round 1, naia-shell 단독). 실제 로컬 cascade 기동(lifecycle 임베딩) = **DEFER(Round 2 — naia-omni-windows-manager 정식 로더 #1 M5 의존)**. 트랙: `.agents/progress/naia-os-profile-design-gpu-voice-flow-2026-06-30.md`.

> **#397 supersession:** FR-CASCADE.9~14와 [`windows-8gb-nva.md`](windows-8gb-nva.md)가 Windows 8GB 정책의 정본이다. FR-VOICE.5와 과거 FR-VRAM.5의 CPU/NPU/local-Ollama 두뇌 조항은 폐기됐다. 활성 Windows 프로파일은 LLM을 외부에 유지하고 VoxCPM2 W8A16 + TensorRT LocDiT와 TensorRT-native Ditto만 로컬에서 실행한다. VoxCPM2의 나머지 모듈과 생성 제어는 PyTorch에 남으므로 전체 모델 TensorRT로 표기하지 않는다. 로컬 LLM 선택에는 #758/#759의 상호 배타 정책이 적용되며, 로컬 음성을 선택하면 이 Windows 8GB 조항은 그대로 유효하다.

| FR | 요구사항 | UC/시나리오 | 검증(P02) |
|----|---------|-----------|------|
| **FR-PROF.1** | 프로파일 탭 **타이포/카드 일관화**. 클래스 없는 `<strong>`(밝은 `--cream` bold 튐) 제거 → 공통 토큰(`.settings-card`/`.settings-card-title`/`.settings-summary-{grid,row,key,value}`). 인라인 style 카드 박스 → 공통 클래스 | S-PROF | `SettingsTab.test.tsx`(35/35 무회귀) · 시각(HMR) |
| **FR-VOICE.1** | naia-local-voice 합성이 **로컬 음성 호스트(`vllmTtsHost`)** 사용 — LLM용 `vllmHost`(localhost:8000) 오용 버그 수정. `SynthesizeOpts.vllmTtsHost` 신설 + ChatApp 2개 빌드부 + 합성 호출 배선 | S-VOICE | `SettingsTab.test.tsx` · tsc |
| **FR-VOICE.2** | **silent free 폴백 제거(정직화)**. naia-local-voice/vllm 합성 실패 시 브라우저 무료 TTS로 위장 금지 → 1회 명확 알림(`chat.localVoiceUnavailable`) + 무음. 클라우드 provider 는 기존 free 폴백 유지 | S-VOICE | `ChatApp` 경로 · tsc |
| **FR-VOICE.3** | naia-local-voice **voice picker 채움**(registry voices=기본 음색 1) — 선택 시 stale 클라우드 voice id 잔존 방지. 설정 힌트=로컬 cascade 실행 필요(`settings.localVoiceEngineHint`) + public façade 포트(8910) placeholder | S-VOICE | registry · tsc |
| **FR-VOICE.4** | naia-local-voice `/tts` 합성이 **웹뷰 CORS 로 차단되지 않도록** Tauri 런타임에선 Rust 프록시(`local_voice_synthesize`, reqwest, CORS 면제)로 우회. VoxCPM2(stdlib http, ACAO 없음) 대상 웹뷰 `fetch(POST application/json)`가 preflight 501+ACAO 부재로 실패하던 버그 수정(2026-07-15 실측). 비-Tauri(브라우저/vitest)는 직접 fetch 유지 → 계약 무회귀. 대응 서버측 근본수정 = cascade `voxcpm2_service.py` CORS 헤더(별도, kiosk-4070 배포). ⚠️ **stale(2026-07-15 표면 전환)**: naia-local-voice 가 raw `/tts` → OpenAI `/v1/audio/speech`(3자 합의 정본 표면)로 이동, omni 서버는 CORS 허용(`ACAO:*` 실측) → Rust 프록시 코드 제거됨. 이 행은 이력 보존용 | S-VOICE | (대체: FR-VOICE.5) |
| **FR-VOICE.5** | **Windows 8GB half-duplex 로컬 음성 + Ditto 립싱크 배선**. ① LLM은 Naia 계정·원격 Ollama·외부 API 경로를 그대로 유지하며 Shell/manager가 로컬 Ollama나 NPU를 선택·설치·기동하지 않는다. (로컬 LLM 선택에는 #758/#759의 상호 배타 정책이 이 항목을 대체하며, 로컬 음성을 선택한 경우에는 이 항목이 그대로 유효하다.) ② `naia-local-voice`는 public cascade façade를 통해 VoxCPM2 W8A16 host + FP16 TensorRT LocDiT 음성을 합성한다. ③ Shell은 재생하는 동일 WAV를 Ditto TensorRT-native `/stream`에 직렬 전달한다. ④ 초기화 실패 시 NVA idle 화면을 유지하고 FR-VOICE.2의 명확한 알림+무음 원칙을 따른다. ⑤ 엔진·모델 revision·SM·TensorRT major 불일치나 warm-up 실패는 준비 완료로 위장하지 않고 기동을 실패시킨다. | S-VOICE-AVATAR·UC-WIN-NVA-8G | `synthesize.test.ts` + `cascade-renderer.test.ts` + 실제 façade `/v1/audio/speech`·Ditto `/stream` + Tauri 94 + windows-manager manifest/profile tests |
| **FR-VOICE.8** | **TTS 진행 상태 표시와 텍스트 독립성** (2026-09-07 #571 로 개정). TTS가 켜진 일반 채팅은 14개 지원 언어로 `thinking → tts → render`를 표시한다. **답 텍스트는 음성 상태와 무관하게 도착하는 대로 렌더한다** — 화면을 재생 시작까지 가리지 않는다. 개정 전에는 canonical 을 보존한 채 화면만 가렸는데, 음성이 느린 기계에서 워밍업 홀드가 그 마스크를 계속 다시 걸어 본문이 무기한 인질이 됐다(win-rtx4060 실기: 비용 배지만 찍히고 60초 공백). 음성은 별도의 진행 표시로만 나타나고, 그 표시는 재생이 끝나거나 홀드가 풀리면 사라진다. 이전 세대의 늦은 공개와 중단 뒤 상태 부활은 계속 허용하지 않는다. | S-VOICE-AVATAR·UC-WIN-NVA-8G | `ChatArea.test.tsx` 느린 합성(대기 중 본문+비용 배지 노출)·CJK 무공백·재생 콜백 유실·ESC 계약 + `i18n-output-stage.test.ts` 14 locale + `reveal-guard.test.ts` 진행 표시 해제 판정 |
| **FR-VOICE.9** | **GPU 작업의 bounded 수명주기**. VoxCPM2와 Ditto는 각각 한 요청만 수행하며 겹친 요청은 `429 Retry-After`로 즉시 거부한다. TTS 입력은 64KiB/1,000자, Ditto 오디오는 16MiB/60초와 허용 sample-rate로 제한한다. 성공·오류·연결 중단 모두 Ditto SDK 세션을 닫고, Shell MSE와 HTTP bridge 큐도 상한을 둔다. | UC-WIN-NVA-LATENCY | naia-labs `test_render_admission.py` 22개 범위 + cascade bounded bridge 4개 + 실제 8901/8902 동시 요청 200/429 + Ditto 반복 10회 |
| **FR-VOICE.10** | 로컬 VoxCPM2 음색 프리셋은 내부 WAV 파일명을 노출하지 않고 성별·순번·기본 여부를 사용자의 언어로 표시한다. 저장·합성 계약에는 원래 파일 식별자를 유지한다. | UC-WIN-VOICE-6G | `ref-audio-api.test.ts` 식별자/메타데이터 보존 + `RefAudioSection.test.tsx` 표시명 계약 + 실제 façade `/ref/voices` |
| **FR-VOICE.11** | 6GB VoxCPM2 음성 경로는 스트리밍 답변을 문장 단위로 나누되 합성은 단일-flight로 직렬화하고 재생은 독립 오디오 큐로 이어간다. 첫 WAV의 생성 시간/재생 길이로 RTF를 측정해 RTF>1이면 다음 문장까지 선행 버퍼링하고, RTF≤1 또는 한 문장 답변이면 즉시 재생한다. 중단·실패는 대기 합성을 폐기하고 다음 문장의 순서를 막지 않는다. (#688 개정: "다음 문장까지 선행 버퍼링" 대신 첫 문장 1초 여유 후 재생 — FR-VOICE.19 참고) | UC-WIN-VOICE-6G | `ChatArea.test.tsx` 6GB 직렬 합성·적응형 버퍼·중단 + `audio-queue.test.ts` pause/resume·WAV duration + 실제 8901 429 무발생 연속 발화 |
| **FR-VOICE.12** | 사용자가 음성 입력이나 새 채팅으로 앞 발화를 중단했지만 VoxCPM2 서버의 기존 GPU 작업이 아직 정리 중이면, façade는 upstream 429와 `Retry-After`를 보존하고 Shell은 그 429만 제한 시간 동안 순차 재시도한다. 구 façade의 정확한 urllib 429→502 본문만 임시 호환한다. 재시도 중 다시 중단하면 즉시 취소하며 validation·OOM·일반 5xx·연결 오류는 재시도하지 않는다. | UC-WIN-VOICE-CONTINUOUS | `synthesize.test.ts` busy→성공·중단·비-busy 오류 + cascade `test_openai_speech.py` 429 전달 + Windows façade 겹침 실측 |
| **FR-VOICE.13** | **마이그레이션 침묵 비활성 금지** (#419). 안전 마이그레이션이 로컬 음성 권한을 끌 때(폐기 `localGpuTier` = 스테일 권한) ① 사유를 config `localVoiceMigrationNotice` 필드로 기록하고 ② Voice 설정 카드에 로컬라이즈된 사유와 복구 액션(재활성 버튼)을 표시하며 ③ 마이그레이션 판정 1줄을 Logger 로 남긴다. 사용자가 로컬 음성을 다시 켜면 notice 를 해제한다. 사유 기록 없는 기능 비활성 경로는 금지. | S-VOICE-MIGRATION | `config.test.ts` notice 기록/해제 + `SettingsTab.test.tsx` 사유 표시+복구 버튼 + Playwright 폐기 필드 시드 실 UI |
| **FR-VOICE.14** | **로컬 음성 준비 신호 단일화 + 미실행 상태 명시** (#418). ① 준비 판정은 façade `GET /health` 의 TTS 필드를 파싱하는 단일 헬퍼 `fetchLocalVoiceHealth` 로 수렴한다 — 포트 응답이나 저장된 URL 존재는 준비가 아니다. ② RefAudioSection 은 로컬 provider 에서 로드 실패 시 일반 오류로 뭉개지 않고 health 로 구분해 "엔진 실행 필요"(제자리 시작 액션 포함) 또는 "엔진 준비 중(TTS 미가용)" 을 명시한다. ③ 기존 CASCADE_READY 구독과 합성 warm-up 재시도(FR-VOICE.12)는 유지하고 준비 '판정'만 이 헬퍼를 쓴다. | S-VOICE-READY | `local-runtime.test.ts` health 계약 + `RefAudioSection.test.tsx` 미실행/준비중 상태 + Tauri 94 실측 `/health` |
| **FR-VOICE.15** | **e2e/하니스 시드 SoT** (#418). 하니스가 만드는 셸 config 시드는 `config-seed.ts` 의 `buildSeedShellConfig`(타입 = AppConfig 에서 폐기 키 제외, 초과 속성 컴파일 차단)로만 생성한다. 빌더는 폐기 키(`RETIRED_CONFIG_KEYS`)를 런타임에도 거부하고, 계약 테스트가 폐기 키 목록과 안전 마이그레이션(normalize)의 실제 제거 동작 일치를 고정한다. | S-VOICE-READY | `config-seed.test.ts`(거부·일치 계약) + tsc |
| **FR-VOICE.16** | **TTS 파이프라인 소유권 경계** (#420, 단계 진행). 일반 채팅의 모든 합성 발화는 단일 Shell TTS 파이프라인을 통과하며, 렌더러·스킬이 이를 우회하는 코드 경로는 금지(저작 NVA 클립 재생만 예외 — 자체 녹음 음성의 정확한 알려진 문구). 오케스트레이션은 `lib/tts/` 로 단계적 이전한다: **Phase 2a 완료** = 6GB half-duplex 직렬화+적응형 프리버퍼+세대 fencing 을 `lib/tts/local-voice-scheduler.ts` 로 추출. **Phase 2b 완료** = 문장 오케스트레이션 본체(요청 수명주기·저작클립/브라우저/셸합성 라우팅·로컬 무폴백/클라우드 폴백 실패 정책·1회성 미가용 알림·에코필터 링버퍼)를 `lib/tts/sentence-pipeline.ts` 로 추출 — ChatArea 는 환경 콜백만 배선하는 어댑터(`sendSentenceToTts` = 위임 1줄), 소유권 계약(media-runtime-routing)은 새 소유자를 읽고 "ChatArea 무합성 위임" 단언 추가. 두 Phase 모두 ChatArea 계약 테스트 무수정 통과가 리팩터 판정. **Phase 3 완료** = 소비자 감사(라디오DJ/NVA/프리셋 = 이미 파이프라인 경유 확인) + 브라우저 발화 취소를 파이프라인 interrupt 소유로 이동 + **컴포넌트 전수 소비자 계약**(components/** 에서 synthesizeTts/speechSynthesis.speak/.playAuthoredClip 호출 금지 — 허용 예외는 음성 미리듣기 2곳: SettingsTab 프로바이더 미리듣기·OnboardingWizard 시스템보이스 미리듣기(FR-VOICE-ONBOARD.1), 미리듣기는 대화 발화가 아님). | UC-WIN-VOICE-6G·UC-WIN-VOICE-CONTINUOUS·UC-WIN-NVA-TTS-SYNC (기존 UC 보존이 시나리오) | `local-voice-scheduler.test.ts` 10건 + `sentence-pipeline.test.ts` 8건(라우팅·실패정책·중단·취소·링버퍼) + `media-runtime-routing.contract.test.ts` 5건(신소유자+무합성 위임+전수 소비자) + `ChatArea.test.tsx` 기존 계약군 무수정 GREEN + Tauri 94 |
| **FR-VOICE.17** | **로컬 음성 다운로드·설치 진행 UX** (#453). 로그인한 Naia 회원이 로컬 VoxCPM2 음성을 선택하면 Shell은 정리된 번들(≈4.2 GiB: torch + 컴파일된 Nextain `.pyd`, TensorRT/CUDA·모델은 미포함)을 다운로드하고 설치를 완료한다. ① 다운로드 단계는 Rust `download_voxcpm2_archive`가 250 ms마다 `voxcpm2_install_progress {phase:"download", downloaded, total}`를 방출한다. ② 설치 단계는 `prepare-voxcpm2-model.ps1`이 `VOXCPM2_PROGRESS {phase:"install", step, label, percent}`를 방출하고 Rust `install_voxcpm2_runtime`이 child stdout를 줄단위로 읽어 같은 `voxcpm2_install_progress` 이벤트로 전달한다(TensorRT/CUDA 설치 → 모델 다운로드 → 엔진 빌드). ③ SettingsTab이 이 이벤트를 구독해 로컬라이즈된 라벨과 `<progress>` 바(`data-testid="voxcpm2-install-progress"`)로 렌더하며, 정지된 "설치 중" 문구를 대체한다. 설치 완료 시 진행률을 해제한다. 게이트: **로그인 회원 전용** — `install_voxcpm2_runtime`은 `read_secure_naia_credential` 부재 시 `voxcpm2_naia_member_login_required`로 fail-closed, UI는 `naiaKey` 부재 시 선택을 막고, 런타임 서빙은 `activation.activate()`가 모델 로딩 전에 BASIC/PRO 엔타이틀먼트를 검증한다. VRAM<6 GiB 또는 SM<7.5는 다운로드 전(nvidia-smi)·모델 로딩 전(inspect_cuda) 이중 fail-closed. | UC-WIN-VOICE-6G·UC-WIN-VOICE-INSTALL | `SettingsTab.test.tsx` 진행 이벤트→바 렌더+완료 해제 + Rust `install_voxcpm2_runtime` 로그인 게이트 + voxcpm2-tensorrt `tests/test_thin_artifact.py` 얇은/번들 계약 + 실 `pnpm run tauri:dev` 다운로드·설치 진행 표시 |
| **FR-VOICE.18** | **VoxCPM2 activation 401 복구** (#470). 독립 런타임은 readiness 전에 비밀 없는 `VOXCPM2_ERROR {"code":...}`를 내보내며, Shell은 stdout 종료보다 이 envelope를 먼저 소비한다. 401/403 `entitlement_rejected`만 `voxcpm2_naia_member_login_required`로 매핑해 저장된 잘못된 credential을 지우고 로그인 UI로 복구한다. FREE/inactive와 transport/timeout/5xx는 각각 membership-required/unavailable로 남고 credential을 지우지 않는다. 어떤 오류에도 credential·계정·응답 본문을 로그나 IPC 오류에 포함하지 않는다. | UC-V017-VOXCPM2-ENTITLEMENT-RECOVERY | runtime activation pytest + Rust startup-line parser/mapping tests + Settings component recovery tests |
| **FR-VOICE.19** | **#688 로 개정 (2026-09-22, 루크 결정 원문: 「음성은 문장 준비되는대로 바로 들려주게 해. … 생성후 1초정도만 여유주고 플레이 하는건 어떨까 싶네.」)** — 워밍업 홀드(complete-then-play)는 폐기. 턴의 첫 오디오가 준비되면 재생을 연다: 합성이 실시간보다 느리면(RTF>1) 1초 여유 뒤, 아니면 즉시. 이후 문장은 준비되는 대로 이어 재생하고 다시 붙잡지 않는다. 실패는 즉시 해제, interrupt 는 대기 중인 여유 타이머를 취소한다. 아래 원래 조항 ②③ 은 이력으로만 남긴다. **워밍업 언더런 근본 차단** (#519). ① RTF 측정은 첫 문장 한정이 아니라 모든 로컬 문장에서 수행한다. ② RTF>1 관측 시 warming hold: 재생 시작을 보류하고 `naia:voice-model-preparing` 이벤트로 "음성 모델 준비 중…"을 표시한다. 폴백 없음(FR-VOICE.2 유지 — 루크 결정 2026-08-31). ③ 해제는 (a) 어떤 문장이 RTF<1로 완성(엔진 웜), (b) 스트림 종료 + 대기 문장 전부 합성 완료(complete-then-play — 갭 원리적 0), (c) 문장 실패(교착 방지) 세 조건뿐이며 임의 시간 캡으로 굶주린 큐를 강제 재생하지 않는다(기존 5초 캡 대체). ④ interrupt 는 hold 와 preparing 표시를 함께 해제한다. | UC-WIN-VOICE-WARMUP | `local-voice-scheduler.test.ts` 1s 여유·즉시재생·후속문장 무홀드·실패해제·interrupt 타이머 취소 + `sentence-pipeline.test.ts` 전 문장 측정 |
| **FR-VOICE.20** | **로컬 음성 스트리밍 재생 계약 (2026-09-11)**. ① 셸은 로컬 음성 호스트에 `response_format:"pcm16"`, `stream:true` 로 요청하고, 호스트가 `audio/pcm;rate=<hz>` 로 답하면 응답 본문을 청크로 읽어 도착하는 대로 재생한다 — 한 문장의 합성이 끝나기를 기다리지 않는다. 홀수 바이트로 끊긴 경계는 다음 청크로 이어 붙여 해석하고, 전체 청크는 기존 소비자(길이·RTF·진단)를 위해 같은 RIFF/WAVE base64 로 조립해 돌려준다. ② 재생 큐는 문장 순서를 유지한다 — 뒤 문장의 스트림이 먼저 도착해도 앞 문장 다음에 재생하고, 첫 청크에서 재생 시작을 알리며, 청크는 앞 청크가 끝나는 시각에 이어 붙여 예약한다. 중단(`clear`)은 예약된 소스를 모두 멈추고 이후 도착하는 청크를 버린다. ③ 슬라이드 낭독문은 채팅 응답과 같이 문장 단위로 나뉘어 이 파이프라인에 들어간다(조각 단위 `VITE_NAIA_SLIDES_TTS_CHUNK` = word|phrase|sentence, 기본 sentence). ④ 스트리밍을 모르는 호스트는 지금까지처럼 WAV 한 벌로 답하고, 셸은 예약해 둔 스트림 슬롯을 풀어 기존 WAV 재생 경로로 되돌린다 — 낭독이 사라지지 않는다. (#688 정정: 스트림 슬롯은 이미 재생 큐로 넘어가 있으므로, WAV 는 같은 슬롯에서 재생된다 — seq 재삽입은 불가) ⑤ 낭독이 아바타를 idle↔talking 으로 계속 왕복시키므로, 아바타 클립 재생은 한 번 로드한 클립에 `src` 를 다시 대입하지 않는다 — WebKitGTK 에서 `src` 대입이 이전 미디어 파이프라인을 메인 스레드에서 동기 해체하다 그 파이프라인의 demuxer 스레드와 서로 기다려 웹뷰 전체가 멈춘다(2026-09-11 gdb 재현: prebaked 렌더러 3/3 · layered 플레이어 2/2). 실사용 경로인 prebaked 렌더러는 클립 URL 마다 `<video>` 를 하나씩 두고(마운트 요소 + 같은 부모의 숨은 형제) 전환 때 재생 요소만 바꾸며, 정지하면 자기가 만든 형제 요소를 DOM 에서 거둔다. layered 플레이어의 더블버퍼도 back 이 이미 같은 클립을 들고 있으면 되감아 교체한다. 로드가 취소된 클립은 캐시로 취급하지 않는다. | S-SLIDES-NARRATION-LATENCY (UC9 앱) | `synthesize.test.ts` 스트리밍 요청·청크 해석·WAV 조립·WAV 폴백 + `audio-queue.test.ts` 순서·첫 청크 시작·이어 붙임·정지 + `sentence-pipeline.test.ts` 슬롯 선예약·미지원 큐·청크 0개 폴백·실패 슬롯 해제·첫 청크 재생 해제 + `local-voice-scheduler.test.ts` 첫 청크 워밍업 해제·느린 첫 청크 유지·세대 불일치 + `ChatArea.test.tsx` 낭독문 문장 분할 + `prebaked-renderer.test.ts` 클립당 src 1회·활성 요소만 play·형제 요소 삽입과 정지 시 회수 + `nva-layered-player.test.ts` 왕복 무재로드·되감기·취소 후 재로드 |
| **FR-VOICE.21** | **호스트 음성 런타임 종료를 숨기지 않는다** (#672). ① `spawn_voxcpm2` 가 stdout 단절·자식 종료를 보면 `{status:?}` 의 `(None)` 만 보여 주지 않는다. 종료 코드·시그널, 또는 "아직 살아 있거나 종료 상태를 읽지 못함"을 적고 `voxcpm2-stderr.log` 끝줄을 사용자 오류에 붙인다. WDAC / os error 4551 / `voxcpm2_tensorrt.activation` DLL 실패가 있으면 그 뜻을 한 줄로 말한다. ② 설치·기동이 실패하면 `voxcpm2_install_progress {phase:"failed"}` 를 보내고 Settings는 마지막 진행률(Windows 에서 자주 40%)을 지운다. 런타임이 이미 죽었는데 설치 바가 남아 있지 않는다. ③ GPU 를 고른 뒤 부모 환경의 `VOXCPM_DEVICE=cpu` 를 자식에게 물려 주어 AudioVAE 를 CPU 로 내리지 않는다. 고른 카드가 있으면 `VOXCPM_DEVICE=cuda` 다. GPU 라이브러리가 WDAC 로 막히면 CPU 로 조용히 가지 않고 ①의 오류로 말한다. | UC-V017-VOXCPM2-RUNTIME-EXIT-DIAGNOSTICS | Rust `format_voxcpm2_runtime_exit`·`resolve_torch_device` 단위 + `SettingsTab.test.tsx` 40% 해제·failed phase + `platform-matrix.test.ts` Windows 설치 진행 40% 이후 |
| **FR-VOICE.22** | **느린 로컬 음성 호스트 전체 WAV 재생 및 상태 해제 정직화** (#688). ① 스트리밍을 지원하지 않는 로컬 호스트가 전체 WAV 로 응답할 때, 셸은 이미 예약된 순서 슬롯에서 해당 WAV 를 직접 재생한다(`endWithAudio`) — 슬롯이 큐로 이동한 뒤 seq 로 재삽입하지 않아 WAV 가 고아로 남지 않는다. ② 파이프라인 진행 상태(`tts`/`render`)는 아직 발화되지 않은 문장이 남아 있는 동안에만 수락되고, 문장이 이미 공개된 뒤 시작된 늦은 직렬 합성은 상태 칩을 다시 띄우지 않아 "음성 처리 중…" 이 잔존하지 않는다. ③ 로컬 합성 요청마다 90초의 per-attempt 타임아웃을 적용해 초과 시 `LocalVoiceTimeoutError` 로 실패 처리하며 엔진 시작으로 재시도하지 않는다(호출자 취소는 기존 취소 상태 유지). ④ `naia:voice-model-preparing` 의 `detail: false` 이벤트는 해당 호출이 실제로 `detail: true` 를 알렸을 때에만 발생시킨다. ⑤ busy(429) 예산 소진이나 서버 5xx 는 로컬 음성 1회 실패 알림으로 표면화한다. ⑥ 재생 창 정책은 FR-VOICE.19 개정(#688, 첫 오디오 + 1초 여유, 이후 문장은 준비되는 대로). 상태: Done (P05, 2026-09-22 — vitest 2028 통과, 실기 E2E 는 루크 대기) | UC-WIN-VOICE-SLOW-HOST | `audio-queue.test.ts` whole-audio 슬롯 재생·일시정지 후 재개 + `sentence-pipeline.test.ts` real AudioQueue 재생·늦은 직렬 작업 상태 방지 + `reveal-guard.test.ts` acceptPipelineOutputStage 조건 + `synthesize.test.ts` 90초 타임아웃·호출자 취소·429 소진·정직한 preparing 라벨 |
| **FR-VOICE.23** | **NVA 발화 입 모양 = 정본 재생기 하나** (naia-shell#760, 기준 alpha-adk `docs/developer/product/studio/nva-lipsync-sot.md` 5·8절). ① 입 모양은 `lib/avatar/nva-speech/vendor/`의 정본 SpeechPlayer(naia-video-avatar 바이트 그대로, `VENDOR.json` 해시)로만 움직인다. ② 셸 음성(전체 WAV/MP3·흘려보내는 PCM)은 그 소리에 맞춘 `aligned` 계획을 그 소리의 재생 위치(오디오 시계)로 재생한다. 타이머·글자 수 시계로 aligned 계획을 돌리지 않는다. ③ 브라우저/시스템 음성은 `browser-timed` 계획을 발화 시작 뒤 흐른 시간으로 재생하고 `boundary`마다 `updateExternalPlan`으로 고친다. ④ 계획이 없거나 실패하거나 다른 종류면 대기 영상 그대로다. `visemes.aiueo`·말하기 반복 클립·VRM 아이우에오 순환(`lib/vrm/mouth.ts`, quarantine)은 쓰지 않는다. ⑤ 계획 생성(게이트웨이 aligned 경로·브라우저 계획)은 `speech-timing.ts` 포트로만 받는다. ⑥ 셸 음성 aligned 계획은 게이트웨이 `POST /v1/studio/speech-plan`(source `shell_audio`, 그 WAV 바이트+문장, 한국어만)으로 받고(`gateway-aligned-plan.ts`), 소리 재생 전에 계획을 받아 정본 재생기에 미리 싣는다(`AudioQueue` `beforePlayback` 관문, 최대 `ALIGNED_PLAN_WAIT_MS`=3초; 넘으면 그 문장은 입 없이 소리만). NVA 계획을 쓸 수 있으면 로컬 음성은 흘려보내지 않고 전체 WAV로 받는다. 상태: In progress (P04 단위 시험 완료, 실기 WebKitGTK 확인 대기) | UC-WIN-NVA-TTS-SYNC | `canonical-speech.test.ts`(vendor 해시·재발 금지·stage·렌더러) + `audio-queue.test.ts` 오디오 시계 + `sentence-pipeline.test.ts` 계획 포트·재생 전 계획 + `gateway-aligned-plan.test.ts` + `prebaked-renderer.test.ts`·`VideoAvatarCanvas.test.tsx` 반복 클립 없음 |
| **FR-SHELL-ISO.1** | **개발 인스턴스 격리 + 단일 GPU 런타임 공유** (#425). ① 개발 실행(tauri:dev/tauri:prod)은 별도 앱 정체성(`Naia Dev`/`com.naia.shell.dev`, tauri.conf.dev.json 오버레이 — WebView2 데이터·localStorage 분리)과 별도 데이터 홈(`NAIA_HOME`, 기본 `~/.naia-dev` — adk-path 캐시·lease·logs·run·skills)을 쓴다. 설치본(stage-runtime)은 base config·`~/.naia` 유지. native E2E 격리(e2e_runtime_dir)가 항상 상위. ② cascade(VoxCPM2, :8910)는 **두 인스턴스가 공유**: 부팅·시작 시 `/health`가 TTS enabled 면 죽이지 않고 **입양**(ADOPTED_CASCADE_READY — 스폰과 동일 계약), 바인드됐지만 비건강일 때만 고아 정리. 정지는 공유 엔진 정지. ③ 포트 분리(2026-08-06 dual-instance 설계 수확): dev 인스턴스는 BGM 사이드카 :18891, OAuth 콜백 :18892 를 쓴다(`dev-instance.mjs` env + Rust `development_instance_enabled()` — debug 빌드 AND NAIA_DEV_INSTANCE=1 이중 게이트, e2e 센티널 무접촉). dev 인스턴스는 updater 도 비활성. 게이트웨이 :18789 는 spawn_gateway 가 제거된 스텁(레거시)이라 분리 불요 판정. ④ agent 기억 격리 = naia-agent#108 완료(NAIA_HOME 존중, 페어 94a7b1d). ⑤ (#703) 로컬 음성 런타임의 **고정 패키지 바이트**(내려받은 zip, payload, NVIDIA 패키지, 모델 리비전, 기본 음성 팔레트, GPU별 엔진 세대)는 데이터 홈 밖의 사용자별 캐시(`%LOCALAPPDATA%\NaiaRuntimeCache`, Linux `$XDG_DATA_HOME/naia-runtime-cache`)에 내용 주소로 한 벌만 둔다. 사용자 음성·`state/`·로그·PID는 절대 캐시에 두지 않고 모드별 데이터 홈에 남긴다. native E2E 격리가 여전히 상위다(E2E 기본은 개인 캐시, 사용자 캐시는 명시적 읽기 전용 opt-in). 한 모드의 제거는 캐시를 지우지 않는다. 캐시 해석기는 `DataHomeChild` 가 아닌 별도 모듈(`voice_cache.rs`)이다. 디스크의 슬롯·엔진 디렉터리 이름은 64자 키의 앞 16자다(관리자 권한 없이는 Windows 경로 260자 제한을 넘을 수 없어서, #705 실기에서 pip 가 실패). 전체 64자 키는 slot.json·stamp.json·active.json 에 두고 준비 판정은 전체 키로 비교하므로, 앞 16자가 같아도 불일치로 처리된다. 이전 설치에서 옮겨 온 슬롯은 아티팩트 매니페스트·네이티브 해시·준비 표식·엔진 매니페스트를 확인한 뒤 채택되어 다시 내려받지 않는다. | S-SHELL-ISO | Rust `isolated_dev_home_overrides_the_default_naia_dir`·`adopted_cascade_ready_matches_the_spawn_contract_shape` + `local-runtime.test.ts` ADOPTED 계약 핀 + Tauri 94 무회귀 |
| **FR-ADK-PATH.1** | Agent spawn `NAIA_ADK_PATH`/`NAIA_SETTINGS_DIR` 와 `SetWorkspace` 는 Shell adk-path 와 같은 루트다. adk-path 가 있으면 leftover `~/naia-adk` clone 경로를 쓰지 않고, 없으면 상속된 leftover env 를 제거한다. 기억·지식·음성 로컬 파일은 `<adk-path>/naia-settings` 아래에만 둔다. | S-ADK-PATH-ONE-ROOT | `lib.rs` `agent_spawn_env_uses_adk_path_not_leftover_home_clone` |
| **FR-ADK-SRC.1** | `clone_naia_adk` 의 git 받기 대상은 `https://github.com/nextain/naia-adk`, zip 대체 경로는 같은 저장소의 `archive/refs/heads/main.zip` 이다. 두 주소는 상수 하나씩(`NAIA_ADK_REPO_URL`, `NAIA_ADK_ZIP_URL`)으로만 정의한다. | S-ADK-SOURCE | `lib.rs` `naia_adk_source_tests`, `naia_adk_source_network_tests`, e2e-tauri `specs/24-adk-setup-flow.spec.ts`(회귀) |
| **FR-RUNTIME.1** | 일반 `tauri:dev`/제품 실행은 native E2E 임시 workspace를 상속하거나 사용자 `~/.naia/adk-path`에 기록하지 않는다. E2E override는 명시적인 mode sentinel과 격리 runtime을 함께 요구한다. 일반 dev/build와 release staging은 동일한 paired-agent resolver를 사용하며, resolver는 `agent-pairing.json`의 exact `agentCommit`·`protoSha256`와 clean checkout, 필수 Agent entrypoint/proto를 모두 만족하는 candidate만 선택한다. 조건을 만족하는 candidate가 없으면 임의 sibling으로 폴백하지 않고 원인을 포함해 fail-closed 한다. | UC-SHELL-RECOVERY·UC-WIN-VOICE-6G | launch-env 단위 + Rust mode/cache 단위 + paired-agent resolver targeted coverage(candidate order, exact commit/proto/clean rejection, dev/build same selected root) + 일반 Tauri 로그 `SetWorkspace loaded=true` + E2E 전후 path-cache 불변 |
| **FR-SETTINGS.1** | 아직 사용자 흐름이 확정되지 않은 Connections 설정은 탭과 전체 내용을 비활성화하고 저장·연결 동작에 진입하지 못하게 한다. | 설정 연결 | SettingsTab 단위 + Playwright 설정 탭 |

> NFR: NFR-honesty(미가용을 free 음성으로 위장 금지) · F1(measurement-gated). Windows cascade lifecycle 임베딩과 `windows_trt_8g` manager 기동은 구현·실측됐다. 지원 하한은 VRAM 8GB이며 8GB 미만 또는 감지 실패에서는 NVA를 fail-closed로 비활성화한다. 실시간은 지원 조건이 아니고 속도는 [`windows-8gb-nva.md`](windows-8gb-nva.md)의 문장별 실측값으로만 표현한다.

## 기능 요구사항 (FR) — 16GB 로컬 프로파일 자동설정 + 음색/에코 배선 (2026-07-15, 코스포 시연 로컬 장면)

> 배경: 루크 지시로 "GPU 프로파일 선택 하나로 두뇌·음성·아바타가 자동 설정"되는 시연 로컬 장면
> (9B 로컬 LLM + VoxCPM2 int8 로컬 음성 + VRM). FR-VRAM.4("추천만, 자동변경·숨김 없음")를
> **본 FR 이 개정**한다 — 루크가 명시적으로 자동 적용을 요구했으므로 추천→자동적용으로 전환.

| ID | 요구사항 | UC/시나리오 | 검증(P02) |
|----|----------|-----------|------|
| **FR-VRAM-LEGACY.1** (비규범 이력) | 과거 4060 CPU/NPU Ollama 자동설정 설계. #397에서 폐기됐다. 현재 8GB Windows 프로파일은 `windows_trt_8g`로 정규화하고 LLM 설정을 보존하며 VoxCPM2 W8A16 + TensorRT LocDiT와 Ditto TensorRT-native만 로컬에 둔다. 16GB 로컬 LLM 실험 프로파일은 Windows 8GB 지원 계약과 별도다. | 역사 기록 | 현재 요구사항은 FR-CASCADE.9~14 참조 |
| **FR-VOICE.6** | **로컬 음성 정본 호스트 = :8910 façade**. `DEFAULT_LOCAL_VOICE_HOST` = `http://localhost:8910`이며 public 표면은 `POST /tts`다. :8901 VoxCPM2와 구 :22600 raw 서비스는 Shell이 직접 호출하지 않는다. 프로파일 자동설정은 **빈 값·localhost/127.0.0.1 변형만** 이 기본으로 교체(원격 GPU Tailscale 호스트는 보존)한다. | S-VOICE-AUTO | `synthesize.test.ts`(:8910 `/tts` 기본 호스트) · `SettingsTab` 자동설정(원격 호스트 보존) |
| **FR-VOICE.7** | **프리셋 음색 façade 팔레트 id 전달**. naia-local-voice 의 `voice` = 사용자 음성 참조(`voiceRefUrl`)의 basename(쿼리/프래그먼트 제거 후 `.wav` 파일명 → façade `/ref/voices` 팔레트 id). 팔레트 밖 값(녹음/업로드·비-wav)은 `naia-default` 폴백(서버가 모르는 id 를 200+랜덤 음색으로 받으므로). **vllm provider 는 제외** — 범용 OpenAI 서버라 팔레트 id 를 모름, `"default"` 유지. 두 합성 경로(파이프라인·Live)가 단일 `resolveTtsVoiceId(config)` 공유 → 분기 드리프트 방지 | S-VOICE-PRESET | `ChatArea` 음색 해석(프리셋→id·쿼리스트링·vllm 분리) |
| **FR-ECHO.1** | **자기발화(에코) 방어 2단**. ① 재생 중 마이크(STT 세션) 정지 + 종료 0.8초 후 재개 — 재개 대기 타이머는 다음 문장 재생 시작 시 취소(문장 간 큐 드레인으로 마이크가 발화 중 재개통되던 누수 차단). ② 최근 TTS 문장과 유사도(문자 bigram Dice ≥ 0.6 또는 ≥8자 부분일치)면 STT 결과 스킵 — **짧은 정상 답변("좋아/네/그래")은 절대 스킵 금지**(bigram 폴백 정확일치, 부분일치 길이-게이트) | S-ECHO | `echo-text-filter.test.ts`(동일·부분·짧은답변·정상질문 8건) |

> NFR: FR-VRAM-LEGACY.1의 <16GB 트레이드오프는 프리릴리스 이력으로만 남긴다. FR-ECHO.1 은 web-speech 지연배달 특성 대응(1차 마이크정지가 주 방어, 2차 텍스트필터는 누수 폴백). ⚠️ **후속(비블로킹)**: 부팅 병합(mergeBootConfig)이 localStorage-only 키(naiaKey 시크릿·discord 커서·세션 플래그)를 보존하지 않는 회귀 — 데모 실사용 정상 확인이나 재로그인/중복응답 가능성, 부팅 흐름 변경은 별도 안전작업으로 분리.

## 기능 요구사항 (FR) — BGM 스킬 배선 (2026-07-16, 시연 크리티컬 — 루크 demo freeze 해제 승인)

> 배경: 스킬 회귀 조사(naia-agent FR-PROV-6, ollama tools)에서 발견된 별개 이식 갭 — BGM 위젯(BgmPlayer)·
> 검색 사이드카(:18791, #335)·에이전트 UC8 어댑터는 전부 존재하나 **도구 등록 배선이 0** 이라 나이아가
> BGM 을 모름(구 monolith 는 agent 내장 스킬이 `bgm_youtube_*` 이벤트를 발사했음). 설계 = 앱(환경) 도구
> 경로(agent compose 주석 E1 "브라우저/BGM=셸 소유 환경") — **naia-agent 무변경**.

| ID | 요구사항 | UC/시나리오 | 검증(P02) |
|----|----------|-----------|------|
| **FR-BGM.1** | **skill_youtube_bgm 앱 도구 배선** (셸 단독, agent 무변경). ① `lib/bgm-skill.ts`: 도구 descriptor(액션 play/stop/pause/resume/next/prev/volume, tier 0 — App.tsx 가 이미 auto-allow) + `executeBgmSkill(args, deps)`(deps 주입: 검색=사이드카 `GET :18791/yt/search`의 제목·영상 ID 등 메타데이터만, emitBgm=Tauri `emit("agent_response", …)` — **위젯이 이미 듣는 `bgm_youtube_*` 타입으로 발사**, BgmPlayer 무변경). play=videoId 지정 또는 query 검색 첫 결과(UC8 어댑터 동형), volume=0..1 clamp. YouTube 영상 재생은 공식 YouTube iframe만 사용하고 셸 `<audio>`는 로컬 파일만 재생한다; `/yt/stream`이나 YouTube 스트림 URL·형식 선택·decipher 경로는 제공하지 않는다. ② 부팅 등록: App.tsx keepAlive 등록 effect 에서 `sendAppSkills("bgm-widget", [SKILL_YOUTUBE_BGM])` — 위젯은 앱이 아니라 descriptor.tools 경로 부재. ③ 실행: ChatArea `dispatchAppToolCall` 에 BGM 분기(appRegistry 소유자 탐색 앞) → `executeBgmSkill` → `sendAppToolResult`. 음성 경로(onAppToolCall)도 같은 dispatch 공유라 자동 커버. ⚠️ 음성/립싱크(FR-VOICE.5) 경로 무접촉 | S-BGM-SKILL·UC8 | `bgm-skill.test.ts`(액션·검색·메타데이터 매핑에서 스트림 필드 제외·clamp·payload·오류) + `BgmPlayer.test.tsx`(YouTube iframe·로컬 전용 `<audio>`) + **`e2e/bgm-skill.spec.ts`(실 UI 배선: 부팅 등록 + 채팅 턴 dispatch→iframe 재생)** + `e2e/bgm-youtube-live-smoke.spec.ts`(선택형 실제 검색→공식 iframe 재생과 미디어 시계 진행) · `packages/bgm-sidecar` build. 상태: Done (P05, 2026-10-27; 검증 기록은 `docs/progress/bgm-drop-yt-stream-20261027/result-01.md`). |

## 기능 요구사항 (FR) — Shell 기본 라디오 DJ·행사 소개 스킬 (#362, 계획)

> **2026-07-30 라디오 MVP 재검증:** `skill_youtube_bgm`은 재생 요청 접수와 실제
> 관측 상태를 구분하고 `status`로 `requested/loading/playing/paused/ended/error/timeout`
> 스냅샷을 반환한다. naia-agent는 요청 결과만으로 곡을 소개하지 않고, 같은
> `playbackId`의 관측된 `playing`을 확인한 뒤에만 DJ 발화를 시작한다. `ended`·오류·시간초과는
> 대체곡/재평가 경로로 보낸다. 결정론적 iframe fixture와 실제 Tauri 큐 검증을 기본으로 하며,
> 외부 YouTube 성공은 CI 합격 조건으로 두지 않는다. 사용자의 최종 STT는 DJ TTS를 중단하고
> 일반 대화를 우선하며, 응답 뒤 라디오 활동을 재개한다.
>
> 아직 완료로 보지 않는 항목은 재생 위치/길이(`currentTime/duration`), sequence와 freshness를
> 묶어 TTS 직전에 원자적으로 소비하는 단일 사용 `speakPermit`, 물리적 TTS 종료 ACK, 날씨
> 동의/캐시 정책이다. #405에서는 외부 LLM + Windows TRT의 A→B 전환, 자동 TTS·Ditto,
> 렌더 중 끼어들기를 실제 Tauri 경로로 결합했다. 따라서 현재 상태는 **라디오 기능 MVP 경로 완료**이며 FR-RADIO-DJ.1~8
> 전체 완료를 뜻하지 않는다.

> 범위: 이 절은 구현 계획의 정본이다. 반복 발화의 일정·침묵·사용자 우선순위는 naia-agent가 소유하고, Shell은 실제 재생과 환경 관측 사실을 제공한다. `skill_youtube_bgm`은 저수준 제어로 유지하며 `skill_radio_dj`가 이를 조합하는 기본 스킬이다.

| ID | 요구사항 | 수용 기준 |
|---|---|---|
| **FR-RADIO-DJ.1** | Shell은 YouTube 재생 요청과 관측 결과를 구분해 `playbackId`, `commandId`, 단조 증가 `sequence`, `updatedAt`, `freshUntil`을 포함한 재생 스냅샷을 제공한다. 상태는 `requested/loading/playing/paused/ended/error/timeout`으로 분류한다. DJ 소개·대체·진행 위치 판단용 관측값의 최대 경과시간은 **5초**이며, 만료 뒤에는 재관측한다. | 이전 곡 A의 지연 오류가 새 곡 B의 상태를 덮어쓰지 않는다. 같은 `playbackId`의 더 낮은 sequence 이벤트는 무시된다. `freshUntil`이 지난 스냅샷으로는 멘트를 만들지 않고, 새 `playbackId/sequence` 관측 전에는 TTS를 시작하지 않는다. |
| **FR-RADIO-DJ.2** | `BgmPlayer`의 YouTube iframe 어댑터는 준비·상태 전이·오류·재생 위치/길이 이벤트를 수신하고, 로딩 제한시간과 오류 분류를 적용한다. | 앱 이벤트 발행이나 iframe URL 설정만으로 `playing`을 보고하지 않는다. 실제 iframe의 재생 확인 뒤에만 `playing`을 보고하며, `infoDelivery`의 `currentTime/duration`으로 긴 재생의 신선도를 갱신한다. 종료·오류·15초 로딩 시간초과는 해당 iframe URL의 `playbackId`에 결속하고 준비된 다음 후보를 한 번만 전환한다. 같은 곡의 중복·지연 이벤트는 다음 곡을 건너뛰지 않는다. |
| **FR-RADIO-DJ.3** | `skill_radio_dj`와 확장된 `skill_youtube_bgm`는 앱 스킬 등록, 허용 정책, `dispatchAppToolCall`, `app_tool_result`, 재등록/해제 수명주기에 모두 연결된다. | 대화·연속 발화·라디오 DJ·행사 소개 경로에서 동일한 도구 결과 계약을 받고, 창 재연결 뒤 중복 등록이나 유실이 없다. |
| **FR-RADIO-DJ.4** | 자율 발화 전 agent는 Shell 관측 컨텍스트를 요청·반영하고, 발화 문장 생성 전에 적격성을 판정한다. agent가 쿨다운, 곡 중복, 침묵, 사용자/마이크 우선순위 및 다음 재평가 시점을 소유한다. | Shell은 별도 스케줄러 없이 관측·표현 경계로서, agent의 허용 요청에 현재 `observationSequence`·`playbackId`를 묶은 **단일 사용 `speakPermit`**을 발급한다. TTS 직전 Shell은 permit·사용자 음성/채팅·현재 TTS·재생 sequence·`freshUntil`을 원자적으로 재검증한다. 하나라도 달라지면 permit을 폐기하고 TTS를 시작하지 않으며 agent는 다음 재평가를 예약한다. |
| **FR-RADIO-DJ.5** | DJ 멘트는 해당 `playbackId`의 관측된 `playing` 뒤에만 곡명·아티스트·길이·진행 위치를 소개한다. 오류·시간초과면 사실을 숨기지 않고 한 번만 알리거나 침묵하며, opt-in 자동재생일 때만 1회 대체곡을 시도한다. | `ok: true`(명령 접수)만으로 곡 소개를 하지 않는다. 실패 곡의 제목이나 길이를 현재 재생 중인 것처럼 말하지 않는다. |
| **FR-RADIO-DJ.6** | 시간·날씨 컨텍스트는 유효한 IANA 시간대와 명시적 날씨 동의에 한정한다. 설정·복원·profile 갱신에서 시간대를 검증하고, 유효하지 않으면 명시적 기본 시간대로 정규화하거나 시간 언급을 비활성화한다. Shell은 agent/LLM에 원 좌표 대신 관측 시각·날씨 결과·정밀도를 낮춘 위치 범위만 전달한다. 동의 철회 시 좌표·날씨 캐시를 즉시 폐기하고 프로필 갱신을 보낸다. | 구현 전에 날씨 캐시 TTL과 위치 정밀도(도시/권역)를 설정값으로 확정한다. 동의가 없거나 관측값이 오래되면 날씨 언급을 생략하며, 시간대 정규화/비활성 결과를 관측 가능하게 한다. |
| **FR-RADIO-DJ.7** | 검증은 결정론적 로컬 iframe 이벤트 fixture와 실제 Tauri 경로를 기본으로 한다. 외부 YouTube는 선택적 수동 smoke로 분리한다. | CI에서 ready/playing/error/ended, A→B→늦은 A 오류, 만료 스냅샷 재관측, 예약 뒤 사용자 인터럽트, 유효/무효 IANA 시간대와 DST 경계, 도구 결과와 activity 발화 조건을 재현한다. 외부 YouTube 재생 성공을 CI 합격 조건으로 두지 않는다. |
| **FR-RADIO-DJ.8** | activity가 실행한 BGM `play`는 현재 곡과 대기열을 교체하지만 일반 채팅 요청은 기존 대기열 의미를 유지한다. 장기 speech activity의 producer `finish`는 TTS 종료가 아니며, 음성·영상 재생 완료 전 activity를 폐기하지 않는다. Shell은 자동 발화 문장을 실제 TTS/아바타 재생 시작 전까지 숨기고, 즉시 도착한 `finish` 뒤에도 이미 승인된 TTS를 끝까지 전달한다. agent control RPC는 app 왕복을 기다리기 전에 activity/action 유효성을 검사하고 ACK해야 한다. | 실제 Tauri에서 곡 A `playing` → 자동 `/v1/audio/speech` → 같은 오디오 `/stream` → 곡 B 교체·`playing` → 새 DJ 발화가 성공한다. 렌더 중 Enter는 250ms 안에 렌더를 취소하며 BGM은 계속된다. Shell `94-avatar-4060-facade.spec.ts`와 paired naia-agent #103 계약 테스트로 검증한다. |
| **FR-RADIO-DJ.9** | 설정의 사용자용 스킬 이름은 다른 스킬과 같은 영어 표기 `Youtube Radio DJ`로 표시하고 내부 `skill_youtube_bgm` 식별자를 접힌 카드에서 노출하지 않는다. 카드는 시스템 스킬 순서를 유지한 채 `skill_memo` 바로 앞의 기존 2열 목록에 배치하며, 버튼을 펼쳤을 때만 상세 설정을 표시한다. 미설정 값은 Windows 런타임과 같은 대기 120초·멘트 간격 15분·BGM 자동재생 꺼짐을 사용하고 프로필 자체는 opt-in을 위해 비활성으로 유지한다. | Settings RTL 이름/순서/기본값/접힘/펼침 + Playwright 2열 카드·상세 설정 검증 |
| **FR-RADIO-DJ.10** | 일반 곡·재생목록·BGM 요청은 `player`, 지속적인 자율 선곡과 DJ 멘트를 원하는 요청은 `radio_dj`로 LLM이 의미에 따라 선택한다. Shell은 특정 언어의 키워드나 exact-match 문구를 검사하지 않으며 구조화된 스킬 인자만 실행한다. `radio_dj` 재생이 승인되면 능동 발화 프로필과 권한을 함께 활성화한다. | 스킬 schema 다국어·유사 표현 설명 + 구조화 호출 계약 테스트 |
| **FR-RADIO-DJ.11** | 라디오 DJ는 현재 곡의 실제 진행 위치와 길이를 근거로 종료 전에 다음 후보를 미리 검색하고, 실제 `ended` 뒤 짧은 멘트와 함께 전환한다. | 검색은 미리 할 수 있지만 재생 전환은 현재 곡 종료에 결속한다. 새 곡은 실제 `playing` 뒤에만 소개하며 종료→다음 `playing` 무음 시간을 측정한다. |
| **FR-RADIO-DJ.12** | 사용자 대화·곡 교체·정지 명령은 자동 멘트·검색·대기열보다 우선한다. 일반 대화는 현재 음악을 보존하고 “다른 곡”은 현재 곡과 준비 후보를 교체하며 정지는 모든 자동 활동을 회수한다. | 사용자 발화와 곡 종료가 겹쳐도 TTS 중복·곡 건너뜀 없이 사용자 응답을 우선한다. 정지 뒤 추가 검색·재생·TTS는 0회다. |
| **FR-RADIO-DJ.13** | 장기 음악 취향은 사용자가 명시한 좋아요·싫어요만 저장한다. 단순 청취 시간·완주·한 번의 건너뛰기·일반 대화로 영구 취향을 추론하지 않으며 사용자는 취향을 조회·수정·삭제할 수 있다. | 재시작 뒤 명시 취향만 재호출되고 삭제 뒤 복원되지 않는다. 메모리 장애 시 거짓 개인화 없이 세션 최근곡만 사용하며 계정 간 취향이 격리된다. |
| **FR-RADIO-DJ.14** | 자동 선곡은 최근 `videoId`뿐 아니라 제목+아티스트로 정규화한 동일 곡의 다른 영상도 제외하고, 장르·분위기 등 요청 근거를 유지한 새 곡을 고른다. | 같은 곡은 최근 20곡 또는 현재 6시간 세션 중 더 넓은 범위에서 반복하지 않는다. 같은 아티스트는 연속 추천하지 않고 자동 10곡 중 기본 2곡 이하로 제한한다. 명시적 동일 곡 요청과 후보 고갈은 근거를 기록한 예외다. |
| **FR-RADIO-DJ.15** | 사용자는 현재 곡을 음성·텍스트로 즐겨찾기에 중복 없이 추가·삭제하고 즐겨찾기만 재생할 수 있다. | 재시작 뒤 저장 상태가 유지되고 한 바퀴 전 동일 곡을 반복하지 않는다. 빈 목록은 꾸며내지 않으며 재생 불가 항목은 자동 삭제하지 않고 이번 순회에서 건너뛴다. |
| **FR-RADIO-DJ.16** | YouTube의 재생 불가·삭제·임베드·지역·연령 제한·iframe 오류를 `playing`으로 보고하지 않는다. 자동 DJ는 실패 후보와 동일 음원을 이번 세션에서 제외하고 제한된 다른 후보를 찾는다. | 실패 곡을 소개하지 않고 후보별 최대 한 번만 시도한다. 연속 실패 뒤 무한 검색·TTS 없이 짧게 알리거나 사용자 선택을 기다린다. |
| **FR-RADIO-DJ.17** | 이미지 입력 capability가 확인된 모델에만 현재 음악 표면의 캡처를 이미지 도구 결과로 전달하고, 모델은 실제 관찰한 내용과 불확실성을 짧게 언급할 수 있다. | 캡처 범위는 YouTube 배경/플레이어로 제한하며 채팅·설정·알림을 제외한다. 이미지 전송을 지원하지 않는 provider/model에서는 캡처와 시각 언급을 모두 생략한다. 문자열 data URL만 반환하는 상태를 “모델이 봄”으로 간주하지 않는다. |

### 구현 순서 및 인계 항목

1. **프로토콜 설계:** agent↔Shell 관측 요청/응답, `playbackId`·`commandId`·sequence, 거절·시간초과·재평가 규칙을 문서화한다.
2. **재생 관측:** iframe 어댑터와 BGM 상태 모델을 구현하고, 기존의 낙관적 `setPlaying(true)` 경로를 관측 기반 상태로 교체한다.
3. **도구 연결:** 기본 `skill_radio_dj`와 BGM 저수준 도구를 앱 등록부터 결과 반환까지 일관되게 배선한다.
4. **자율 정책:** agent의 개인 라디오/행사 소개 스케줄러에 적격성 게이트와 근거 있는 멘트 규칙을 넣는다. Shell에는 중복 스케줄러를 만들지 않는다.
5. **환경·프라이버시:** 시간대·날씨 동의·캐시 폐기·위치 정밀도를 구현하고 노출 최소화 테스트를 추가한다.
6. **검증:** 로컬 fixture E2E, 순서 역전·오류·침묵·사용자 인터럽트 테스트 후 선택적 외부 smoke를 수행한다.
7. **개인화·선곡:** 명시 취향 메모리, 최근곡 정규화, 즐겨찾기 도구, bounded 대체 검색을 구현하고 [`radio-dj-practical-test-scenarios.md`](radio-dj-practical-test-scenarios.md)의 L1~L4 증거를 수집한다.
## 기능 요구사항 (FR) — 크로스플랫폼 설치 파일: 매트릭스 SoT + 재현 빌드 (#377, 셸 feature — 2026-07-17)

> 상태: 진행 중 (2026-07-17)
>
> 배경: Windows 설치 파일 검증 요청에서 출발한 조사 결과, **설치 파일이 한 번도 만들어진 적 없고 clean
> checkout 재현이 불가**함이 확인됨 — `node.exe`·MSVC 재배포 3종은 conf 가 요구하나 그 실물을 놓는 코드가
> 저장소 어디에도 없고(선언만 있고 생성 주체 부재 — vosk zip 실물은 dll 4개뿐), Windows 빌드 명령이
> `stage-cascade-loader` 를 빠뜨린 채 base conf 딥머지로 리소스만 요구(스테이징 잔재로 우연 통과 중).
> 근본원인 = 플랫폼 차이가 conf 6개 + build.rs + package.json + "주인 없음"에 산재. 해법(루크 확정) =
> **차이를 코드가 아닌 데이터로**: 매트릭스 1곳 → 스크립트 1개가 프로비저닝+conf 생성. **WSL 불요
> 불변**(현재도 wsl.exe spawn 0건 — 이를 요구사항으로 승격해 재도입 차단).

| ID | 요구사항 | UC/시나리오 | 검증(P02) |
|----|----------|-----------|------|
| **FR-INSTALL.1** | **플랫폼 매트릭스 = 유일 SoT** (`src-tauri/platform-matrix.json`). OS(win32/linux/darwin) → { **전체 번들 지원 아키텍처 `bundleArchs`**(win/linux=x64, darwin=x64+arm64 — win/linux Vosk 0.3.45 산출물과 import lib가 x64 고정이므로 arm64는 다운로드 전에 명확 중단; Node arm64 아카이브 메타데이터는 미래 지원을 위해 유지), bundle targets, node 런타임(버전 핀 + **아키텍처(x64/arm64)별 다운로드 URL + SHA256 맵** — 스크립트가 `process.arch` 로 선택, 미지원 arch=명확 에러. SHA 는 동일성만 증명하므로 arch 오선택은 맵 구조로 차단), vosk 리소스(**nullable — darwin=null**, STT 는 mac 에서 stub 이고 vosk crate 자체가 linux/windows 타깃 한정. **win = dll 4종 전부**: `libvosk.dll` + **MinGW 런타임 `libgcc_s_seh-1`·`libstdc++-6`·`libwinpthread-1`** — libvosk 가 load-time 의존하므로 누락 시 STT 저하가 아니라 **기동 실패**; linux = `libvosk.so`), 추가 런타임(win=MSVC 재배포 3종 — **원본 = env `VCToolsRedistDir` 우선, 없으면 vswhere 로 VS 설치 경로 조회 후 redist 디렉토리 규약 탐색. 미발견 시 탐색 경로를 나열한 명확한 에러**), 스테이징 단계(agent 필수 · cascade-loader **optional**), **아이콘**(mac 행에 `icon.icns` — 파일 실존하나 conf 미등록이던 갭 해소): `bundle.icon` 은 **배열**이라 머지가 병합이 아니라 **통째 대체**다(**R5 개정** — `--config` 머지 = JSON Merge Patch 계열이고 `json-patch` `merge()` 는 비객체 patch 를 대체로 처리. **정밀화(P1-R1 실소스)**: tauri CLI 의 머지는 순정 RFC 7386 이 아니라 **null-보존 변형 `merge_patches`** — null 로 base 키 삭제 불가. tauri-build 의 `TAURI_CONFIG` 재머지는 순정 `json_patch::merge` 라 두 소비자의 null 시맨틱이 다름 → 오버레이에 "삭제 의도의 null" 금지(배열 통째 대체는 양쪽 동일). 따라서 mac 행에 `["icons/icon.icns"]` 만 실으면 base 5원소가 남는 게 아니라 **사라진다**). mac 행은 델타 1개가 아니라 **최종 배열 전체**(base 5원소 + `icons/icon.icns`)를 emit 하며, 이는 **"겹침 금지" 의 명시적 예외 — 배열 키는 부분 델타가 원리적으로 불가능**하다. win/linux 행은 icon 키를 싣지 않아 base 배열이 그대로 산다. 공통 아이콘(png/ico)은 base 유지 — **분담 규칙(R4 개정): 커밋-실존 자산=base, 스테이징 산출물·OS 델타·조건부=매트릭스→생성 conf, 겹침 금지(배열 키 = 위 예외)** — tauri-build 의 `copy_resources` 는 `tauri dev`·`cargo check` 포함 모든 cargo 빌드에서 리소스 실존을 강제하므로 base 에는 커밋된 파일만 둘 수 있다 → dev 모드 아이콘 회귀 없음. **매트릭스 초기값 출처(명시)**: 삭제 전 conf 스냅샷(windows.json 의 MSVC dll 3종 실명·설치자 설정) + S-INSTALL(darwin targets=app/dmg); node 정확 버전(22.x.y)·다운로드 URL 템플릿은 P1 착수 시 nodejs.org dist 규약으로 핀, **설치자 설정(win: publisher·webviewInstallMode=offlineInstaller·digestAlgorithm·nsis.installMode=currentUser·nsis.languages — 삭제되는 conf 들의 사실을 매트릭스로 이주**), linux 패키지 depends(**base 쪽 채택 — pipewire-alsa·libasound2 포함**: cpal 오디오 실의존. base↔linux.json 상충의 해소 방향 명시), **updater: createUpdaterArtifacts=false 3 OS 전부**(서명키 부재 시 빌드 실패 차단 — 현행 *-local conf 가 하던 일의 승계, `.sig`/키는 범위 밖), **기대 산출물 `artifacts: [{ glob, minBytes }]`(R6 신설 — FR-INSTALL.6 이 "OS 분기=매트릭스" 로 참조하는 실체. 이 필드가 없으면 검증 스크립트가 무엇을 확인할지 매트릭스에서 유도할 수 없다)**: `glob` = `src-tauri/target/release/bundle/` 기준 상대 글롭(win `nsis/*-setup.exe`·`msi/*.msi`, linux `deb/*.deb`·`rpm/*.rpm`·`appimage/*.AppImage`, mac `macos/*.app/Contents/MacOS/*`·`dmg/*.dmg`). **모든 glob 은 단일 파일을 가리켜야 한다(R7 — 디렉토리 매치 금지)**: `.app` 은 파일이 아니라 **번들 디렉토리**라 `macos/*.app` 를 그대로 쓰면 크기가 디렉토리 아이노드(수십~수백 바이트)로 잡히고, `minBytes` 초기값이 "첫 성공 산출물의 50%" 로 핀되는 방식이라 그 임계마저 수십 바이트로 굳어 **내용물이 비어도 통과**한다 — mac 은 실기기 실측이 없어 이 검증이 유일한 축인데 그 축이 무력해진다. 그래서 mac 은 **번들 안의 실행 파일**을 가리킨다(빈 `.app` = 매치 0 = red) — **글롭을 쓰는 이유 = 파일명의 버전은 `src-tauri/Cargo.toml` 의 `package.version` 에서 오고(base conf 에 `version` 키 부재 → tauri 가 Cargo.toml 로 폴백. `package.json` 의 버전과는 별개 출처라 리터럴 파일명은 두 출처를 얽는다), 버전을 매트릭스에 또 적으면 "한 사실 두 곳" 위반. `minBytes` = **P3(win 실측)·P4(CI)의 첫 성공 산출물 크기의 50% 로 핀**하고 그때까지 **null**(검증 스크립트는 null 을 만나면 **명확한 에러로 중단** — 임계 미정을 조용한 통과로 바꾸지 않는다. 근거 없는 숫자를 먼저 적는 것도 금지) }. 같은 사실이 2곳에 적히지 않는다(conf 는 매트릭스에서 **생성**되므로 구조적으로 어긋날 수 없음) | S-INSTALL | `scripts/__tests__/platform-matrix.test.ts`(스키마: 3 OS 키 전수·필수 필드·`bundleArchs` 지원 계약과 미지원 명확 에러·node arch 맵(x64/arm64)·SHA 형식·darwin vosk=null 허용·win vosk dll 4종·win 설치자 설정 실존·`createUpdaterArtifacts=false` 3 OS·**mac 행 icon = 전체 배열**(base 5원소 + icns — 부분 델타 금지)·**3 OS 행마다 `artifacts` 실존 + glob 형식 + `minBytes` = 양수 또는 null**) [단위] |
| **FR-INSTALL.2** | **단일 스크립트 `scripts/stage-runtime.mjs`** (Node, OS 분기 = `process.platform`/`process.arch` 로 매트릭스 행 선택뿐 — bash/ps1 분리 금지). ① 리소스 프로비저닝: node 런타임 다운로드+SHA256 검증 후 **3 OS 모두 OS 기본 `tar` 로 추출**(**R5 개정** — 추출 도구를 아카이브 포맷과 분리해 명시: Windows 10 **1803+** 는 시스템 디렉토리에 `tar.exe`(bsdtar)를 기본 탑재하고 bsdtar 는 **zip 도 판독**한다. PowerShell `Expand-Archive` 등 대체 도구 금지 — FR-INSTALL.4 의 허용 외부 도구 목록(OS 기본 curl·tar)과 일치시켜 구현자 분기 차단). 아카이브 = win: zip 내 `node.exe` / linux·mac: tar.gz·xz. +`resources/` 배치(unix 실행권한 0o755), win MSVC 재배포 복사(FR-INSTALL.1 의 원본 규칙, 미발견 시 중단 — 조용한 생략 금지), **vosk 는 프로비저닝·검사 대상 아님(순서상 안전)** — 생성 주체는 현행대로 `tauri-plugin-stt/build.rs` 의 `setup_vosk`(버전 0.3.45 핀)이며, clean checkout 에서도 선행 조건이 자동 충족된다 — **다만 그 근거는 "번들러의 리소스 수집 전" 이 아니다(R5 교정)**: vosk 리소스의 **최초 소비자는 번들러가 아니라 셸 크레이트 자신의 `build.rs` 안에서 도는 tauri-build `copy_resources`** 이고(부재 시 `ResourcePathNotFound` → build script 실패), 순서를 실제로 보증하는 것은 **`plugins/tauri-plugin-stt/Cargo.toml` 의 `links` 키**(`links = "tauri-plugin-stt"`)다 — cargo 는 `links` 를 가진 직속 의존의 build script 를 dependent 의 build script **앞에** 실행하도록 강제한다(tauri 자신도 같은 메커니즘에 의존: `tauri` 크레이트의 `links = "Tauri"` → `DEP_TAURI_DEV`). **이 불변식을 게이트로 승격**: `links` 키 실존을 단언한다 — 업스트림이 `links` 를 떼면 순서 보증이 사라져 clean checkout 첫 빌드가 간헐 `ResourcePathNotFound` 로 깨지는데, 아무것도 이를 지키지 않기 때문. (stage-runtime 이 vosk 하드 에러를 내면 오히려 clean checkout 첫 빌드를 깨뜨림 — 금지.) 부재의 최종 검증 = FR-INSTALL.6 산출물 검증(번들 후). build.rs 다운로드 SHA 무검증은 후속 이슈. `stage-agent.mjs` 호출 + **cascade-loader 는 stage-runtime 이 sibling 존재를 직접 확인 후에만 `stage-cascade-loader.mjs` 호출**(부재 시 skip+명시 로그 — 해당 스크립트 자체는 하드 exit(1) 유지, optional 판단은 stage-runtime 소유). ② **`tauri.conf.generated.json` 생성**(`.gitignore` 등재, **`build` 키 자체 부재** — `check-build-contract.mjs` 는 conf 의 build 훅을 수집하며 **빈 문자열 훅도 수집**하므로(flatpak 선례) 키 부재로만 스캔 비대상 성립. **conf 생성 로직은 순수 함수로 분리**(다운로드 부작용과 격리 — vitest golden 이 네트워크 없이 실행 가능해야). **테스트 경로 확정(R5 — 실측 근거)**: 단위 테스트는 `scripts/__tests__/` 아래 둔다. 매트릭스 JSON 옆 코로케이션(`src-tauri/platform-matrix.test.ts`)은 **영구 미수집**이다 — `vite.config.ts` 의 `test.exclude` 가 `src-tauri/**` 를 통째 배제하기 때문(프로브 실측: `scripts/__tests__/` = 수집됨 / `src-tauri/` = 미수집). 경로를 비워 두면 FR-INSTALL.1·2 의 유일한 단위 축이 0건 실행된 채 `pnpm test` 는 GREEN 을 유지하는데, 이는 FR-INSTALL.6 이 금지한 "항상 통과" 와 같은 실패 양식): base 중립 conf 위에 매트릭스 행을 전개, cascade-loader 부재 시 그 리소스 항목 자체를 생략(현행 딥머지 잔재-의존 제거). **`tauri build` 는 stage-runtime 이 마지막 단계에서 직접 spawn**(`--config` 경로를 package.json 커맨드 문자열에 넣지 않는다 — `check-build-contract.mjs` 가 `--config X` 를 경로로 수집·실존 강제하는데 생성물은 gitignore 라 clean checkout 에서 dangling RED 가 되므로. 진입점 커맨드 = `node scripts/stage-runtime.mjs` 뿐). ③ 구 경로 정리: base conf 중립화 — targets·linux 블록·`resources.cascade-loader`·**`createUpdaterArtifacts`**(매트릭스가 유일 소유 — base 잔존 시 "한 사실 두 곳" 위반+미경유 빌드 실패) 제거, **`beforeBuildCommand` = `pnpm build` 로 축소**(스테이징 제거 — `--config` 는 base 를 **머지**하므로 base 훅이 살아남는다: 스테이징이 남으면 stage-agent 이중 실행 + `stage-cascade-loader` 하드 exit(1) 로 sibling 없는 CI 전멸. 스테이징은 package.json 진입점에서 stage-runtime 이 선행), updater endpoint/pubkey·공통 icon·beforeDevCommand 는 base 유지. **agent 리소스 매핑 4종(`agent/dist`·`agent/scripts`·`agent/package.json`·`agent/node_modules`)은 매트릭스의 "3 OS 공통" 그룹 → 생성 conf 소유**(R4 반증으로 base 이주 금지 — tauri-build `copy_resources` 는 `tauri dev`·`cargo check` 포함 **모든 cargo 빌드에서 무조건** 실행되고 리소스 부재 = `ResourcePathNotFound` 빌드 실패인데, `src-tauri/agent/` 는 gitignored **스테이징 산출물**이라 base 등재 시 스테이징 없는 dev·e2e-tauri 가 즉사. 현 소유자 = 삭제 예정 conf 들뿐이라 방치 시 생성 conf 에 agent 미탑재 — 매트릭스 공통 그룹 1곳이 승계, "한 사실 두 곳 금지" 그대로 성립). base = 커밋-실존 정적 자산만, 생성 conf = 스테이징 산출(agent) + OS 델타 + 조건부(cascade-loader). `tauri.conf.{local,windows,windows-local,linux}.json` 삭제(**linux.json 은 삭제 전 외부 소비자 확인** — 배포판 계층(titanoboa 등)이 참조하면 이관 명시 후 삭제, 조용한 파손 금지) + **고아가 되는 `nsis-hooks.nsh` 삭제**(참조 실체 = `tauri.conf.local.json` 의 installerHooks 뿐 — windows.json 빌드 경로는 원래 미참조. 그 기능(agent DLL 을 `$INSTDIR` 로 이동)은 resources 직접 매핑이 대체). **flatpak conf 처리(R5 개정 — 이관하지 않는다)**: 구설계는 base 에서 제거되는 `targets` 를 `tauri.conf.flatpak.json` 에 "보완 이관" 하려 했으나, 그러면 매트릭스 linux 행과 **같은 사실이 2곳**이 되고 그 사본은 **생성물이 아닌 수기 파일**이라 FR-INSTALL.1 의 "생성되므로 구조적으로 어긋날 수 없음" 면제를 못 받는다 — 어떤 검증 축에도 안 걸려, #377 §3 이 근본원인으로 지목한 드리프트(base↔linux.json `depends` 상충)를 새로 하나 만드는 셈. 게다가 **repo 내 소비자 0 건(실측**: flatpak 매니페스트·package.json 스크립트·워크플로우 어디서도 미참조. 유일 언급인 `build-tooling-manifest.json` 엔트리는 `check-build-contract.mjs` 가 `tauri.conf*.json` 을 자동 발견해 등록을 강제한 결과일 뿐 빌드 경로가 아님**)** 이라 이관이 보전하는 것도 없다. → **`linux.json` 과 동일 규율로 외부 소비자 확인**(배포판 계층이 이 conf 를 참조하는지) 후, 소비자가 있으면 이관을 명시하고, 없으면 **무변경**(flatpak 은 NFR 범위 밖 — 부활 시 매트릭스에 flatpak 행을 추가하는 것이 이 설계의 결). 조용한 파손 금지 규율을 두 파일에 대칭 적용한다. package.json 은 `tauri:build:bundle` 1개로 통합, **`build-tooling-manifest.json` 정리 = 신규 진입점 등록(base `beforeBuildCommand=pnpm build` 포함) + 삭제되는 conf/스크립트의 기존 엔트리 제거**(stale note 포함) | S-INSTALL | `scripts/__tests__/platform-matrix.test.ts`(conf 생성 golden: 3 OS 각각 targets/resources/설치자 설정 기대형상·cascade-loader 유/무 분기·**생성물에 `build` 키 부재**·base 에 createUpdaterArtifacts 부재·**base resources 에 스테이징 산출 경로 0**·**생성 conf 의 mac icon = 배열 전체 형상**(배열 대체 시맨틱스 고정)·**`tauri-plugin-stt` `Cargo.toml` 의 `links` 키 실존**(vosk 빌드 순서 불변식)) [단위] · `check-build-contract.mjs` PASS [계약] · tsc |
| **FR-INSTALL.3** | **번들 node 런타임 탐색 크로스플랫폼화** (Rust). 현행 `lib.rs` 의 agent·BGM spawn 이 `#[cfg(windows)]` 인라인으로만 resource_dir 의 `node.exe` 를 찾음 → 3 OS 공통 "resource_dir 번들 node 우선, 시스템 폴백" 으로 통일(platform 모듈 경유, 죽은 `find_bundled_node`(호출자 0) 정리 포함). 기존 폴백 체인(PATH→nvm/fnm→OS별 well-known)·`NAIA_AGENT_PATH` 최우선은 보존. **확정된 node 경로를 `log_both` 로 기록**(`[Naia] node = <절대경로>` — `log_both` 는 `debug_assertions` 게이트가 없어 release 에서도 파일에 남는다). 이 줄이 FR-INSTALL.4·5 스모크의 판정 근거다(**R5** — "떴는가" 가 아니라 **"무엇으로 떴는가"** 를 관측해야 번들 분기가 증명된다). **파일 줄 형식(R8 — 판정 술어의 전제. 실측)**: `log_both` 는 stderr 에는 원문을 내지만 **파일에는 `log_to_file` 이 유닉스 초 접두를 붙여** `[<unix_secs>] [Naia] node = <경로>` 로 남긴다. 따라서 판정은 **`^\[[0-9]+\] \[Naia\] node = ` 정규식**(또는 `[Naia] node = ` **포함** 매칭)으로 한다 — `[Naia]` 를 줄 **앵커(`^`)** 로 잡으면 매치가 **0건**이 되어 아래 전칭 판정이 **공허참으로 항상 green** 이 된다(실측: 앵커 0건 vs 포함 67건). 같은 이유로 세션 구분자도 "`[Naia] === Session started ===` **를 포함하는** 마지막 줄" 로 읽는다. **줄 수·값의 정의(R6 개정)**: node 를 해석하는 스폰 지점은 **둘**이고(`spawn_agent_core` + BGM 서버) `NAIA_MINIMAL` 미설정 기본 부팅에서 **둘 다 무조건 실행**되므로 **부팅당 2줄**이 나온다 — **스폰마다 1줄**, 값은 **env 오버라이드(`NAIA_AGENT_PATH` 등)를 포함한 최종 확정 경로**(폴백 체인의 산출물이 아니라 실제로 spawn 에 쓰인 값. env 가 설정된 실행에서 줄이 누락되지 않도록 로그 지점은 폴백 클로저 **바깥**). **검증 한계 명시(정직)**: e2e-tauri 는 debug 바이너리라 resource_dir 에 번들 node 가 없어 **폴백 경로 무회귀만** 증명 — 신설 번들 분기의 실행 증명은 FR-INSTALL.4(win 설치본)·FR-INSTALL.5(linux 설치본)가 담당 | S-INSTALL | cargo build · 번들 node 해석 순서 단위(경로 해석 함수 분리로 테스트 가능하게) · e2e-tauri(실 Rust: agent 핸드셰이크 — 폴백 무회귀) · **번들 분기 실행 증명 = FR-INSTALL.4/5 로 위임(명시)** |
| **FR-INSTALL.4** | **Windows 설치 실측** — clean 상태에서 `tauri:build:bundle` → NSIS+MSI 산출 → **NSIS** 무인 설치(`/S`, currentUser, 관리자 불요) → **설치본 실행 파일로 기동 + 에이전트 핸드셰이크 확인**(e2e-tauri `TAURI_BINARY` env 오버라이드 신설 — 현행 debug 경로 하드코딩 해소). **판정은 FR-INSTALL.5 와 동형의 2조건(R6 개정)**: 핸드셰이크만으로는 *어느* node 로 떴는지 증명하지 못하는데, 하필 이 실측 머신은 정의상 빌드 머신이라 시스템 node 가 반드시 있어(빌드 전제조건) PATH 폴백이 성공하면 그대로 green 이 된다 — `node.exe` 동봉이 #377 의 출발점인데 Windows 번들 분기만 검증축 밖에 남는 셈. 따라서 ① 핸드셰이크 **AND** ② 설치본 로그(사용자 홈 아래 `.naia/logs/naia.log`)에서 `[Naia] node = ` 를 **포함하는 줄이 최소 2줄 AND 그 줄들이 전부** 설치본 resource_dir(= NSIS `$INSTDIR`) 하위일 것(**R8 — 개수 하한 필수**: 전칭은 0줄이면 공허참이라 그대로 두면 이 게이트가 조용히 green 이 되는데, Linux 와 달리 Windows 에는 그 공허참을 잡아 줄 mutation probe 가 없어 **여기가 Windows 번들 분기의 유일한 축**이다) — **FR-INSTALL.5 와 동일한 세션 스코프를 적용한다(R7 필수)**: 이 로그는 누적 파일이고 이 머신은 정의상 빌드 머신이라 `tauri dev`·e2e-tauri 가 남긴 시스템 node 줄이 이미 들어 있다 → 스코프 없이는 정상 설치본도 red. **마지막 `[Naia] === Session started ===` 이후 줄만** 판정한다. MSI 는 산출·실존 확인까지(WiX MSI = perMachine/관리자 승격이 표준 — per-user 무인 실측은 NSIS 담당). **순수 Windows(WSL 불요) 불변**: 빌드·설치·런타임 전 구간에 WSL/POSIX 셸 의존 금지 — 허용 외부 도구 = OS 기본 제공(curl·tar), tauri CLI 가 스스로 관리하는 번들러 도구(NSIS/WiX 자동 다운로드), **VS 부속 도구(vswhere — VS C++ 빌드도구가 이미 빌드 전제조건이라 신규 의존 아님)**까지 | S-INSTALL | 실 빌드 산출물(.exe/.msi 실존+크기) · NSIS 무인 설치 후 설치본 기동 스모크 = **기동+핸드셰이크 AND `[Naia] node = ` 포함 줄이 최소 2줄 AND 전부 `$INSTDIR` 하위**(R6/R8 — Windows 번들 분기 실행 증명. 판정 범위 = 마지막 `=== Session started ===` 포함 줄 이후. 그 외 dev 환경 가정 오염 금지) |
| **FR-INSTALL.5** | **CI 3 OS 빌드+설치 증명** — `.github/workflows/build-installers.yml`: windows/ubuntu/macos-latest 매트릭스, **push/수동 트리거만**(fork PR 제외 — 보안), naia-agent(공개) sibling clone, cascade-loader 는 optional 경로(private repo — 시크릿 없이 skip+로그), 산출물 artifact 업로드. **ubuntu job 은 빌드에 더해 deb 설치 → xvfb 기동 스모크**(번들 node 실사용 증명 — linux 미실측 공백 해소). **스모크 성공 판정(R5 개정 — 2조건 AND)**: 설치본 바이너리를 xvfb 아래 기동 → **120초 내** 셸 로그(사용자 홈 아래 `.naia/logs/naia.log`)에 ① 마커 `[Naia] agent-core gRPC @` 출현(gRPC 준비 핸드셰이크 — 자식 stdout 의 `GRPC_LISTENING` 을 실제 수신한 **뒤에만** 방출되므로 node 스폰 실패 시 나올 수 없음) **AND** ② `[Naia] node = ` 를 **포함하는 줄이 최소 2줄**(FR-INSTALL.3 의 부팅당 2줄 — agent·BGM) **AND** 그 줄들의 경로가 **전부 설치본 resource_dir 하위** = green. **개수 하한이 AND 로 붙는 이유(R8)**: 전칭("전부 … 하위")은 대상이 0줄이면 **참**이라, 로그 접두사 드리프트나 폴백 클로저 안쪽 기록 같은 이유로 줄이 사라지면 ② 가 공허참으로 green 이 되고 ①(핸드셰이크)만 남는데 그건 R6 가 폐기한 상태 그대로다 — 하한을 못 박으면 공허참이 원리적으로 불가능해진다. **"정확히" 가 아니라 "최소" 인 이유(R8 자체 교정)**: `restart_agent` 가 `spawn_agent_core` 를 재호출하면 node 를 다시 해석해 **3번째 줄**이 나온다(실측) — 상한을 박으면 재시작이 일어난 실행에서 정상 설치본이 거짓 red 가 된다. 하한 + 전칭이면 공허참도 부분 누출도 잡으면서 오탐이 없다. 하나라도 불충족·프로세스 조기 종료 = red(**R6**: "하나라도 하위" 가 아니라 **전부** — 그래야 BGM 만 시스템 node 로 새어도 red 가 된다). **판정 범위 = 이번 부팅의 줄만(R7 필수 — 세션 스코프)**: `naia.log` 는 `append` 전용 **머신 단위 누적 파일**이라(절단·회전 코드 0건) 이전 부팅들의 시스템 node 줄이 그대로 남아 있다 — 스코프가 없으면 ② 는 **정상 설치본에서도 영구히 red** 이고, 같은 job 안에서 도는 mutation probe 가 스모크보다 먼저 실행되면 그 줄이 섞여 **실행 순서에 판정이 좌우**된다. 따라서 **파일의 마지막 `[Naia] === Session started ===` 이후 줄만** 대상으로 한다(이 구분자는 setup 최상단에서 방출되어 두 spawn 보다 항상 선행 — 실측). 로그 파일 삭제로 대신하지 않는다(빌드 머신의 사용자 로그를 파괴하므로). 창 생존만으론 번들 node 를 증명하지 못하므로(에이전트 스폰 실패해도 창은 뜸) 로그 관측 기준이며, `NAIA_MINIMAL` 미설정 기본 부팅에서 스폰이 무조건 일어나는 것이 전제(CI job env 에 해당 변수 부재). **"PATH 에서 node 제거" 에 의존하지 않는다(R5 — 구설계 폐기)**: unix 폴백은 PATH 와 무관하게 사용자 홈 아래 `.nvm/versions/node` 를 **직접 디렉토리 스캔**하므로 PATH 만 끊는 것은 폴백을 차단하지 못한다. 현 GitHub 러너 이미지는 그 디렉토리가 비어 있어(`nvm alias default system`) 우연히 통과하지만, 그러면 **판정력이 외부 러너 이미지에 위탁**되어 이미지가 바뀌는 날 조용히 무력화된다. 더구나 FR-INSTALL.3 이 번들 node 를 **최우선**으로 두므로 PATH 제거는 정상 경로에 애초에 아무 영향이 없다 — 그래서 관측 대상을 ②(실제 사용된 경로)로 바꾼다. **자기 검증(mutation probe)**: 번들 node 를 일부러 제거한 실행 1회가 **red 가 되는지** CI 에서 확인 — 폴백이 하나 늘어도 게이트가 조용히 통과하지 않음을 증명(FR-INSTALL.6 의 부정 케이스 정신과 동일). **mac = arm64 전용·미서명·미공증 정직 표기**(`macos-latest` = arm64 러너 → `process.arch`=arm64 → darwin-arm64 node + arm64 호스트 타깃 = **Apple Silicon 전용 산출물, Intel Mac 몫 없음**. Intel 은 `macos-*-intel` 라벨 추가가 필요하며 후속. 우클릭 열기 필요) — 서명/updater `.sig` 는 범위 밖(별도 결정) | S-INSTALL | CI 3 job 전부 green + artifact 실존 · ubuntu 설치+기동 스모크 green(마커 **AND** node 줄 최소 2줄 **AND** 그 경로가 전부 resource_dir 하위 — 세션 스코프 적용) + mutation probe red 확인 (mac 완료선 = **arm64** 빌드 성공, 실기기 설치는 미보유 정직 표기) |
| **FR-INSTALL.6** | **산출물 검증 스크립트 1개** `scripts/verify-artifacts.mjs`(3 OS 공통, OS 분기=매트릭스 — **R5: 경로·파일명 확정**, 미지정 시 구현자 분기): 매트릭스 OS 행의 **`artifacts`(FR-INSTALL.1 — glob + minBytes)** 를 읽어 ① 각 glob 이 **정확히 1개 이상** 매치 ② 매치된 파일이 `minBytes` 이상 ③ SHA256 을 **stdout + `artifacts.sha256` 파일**로 기록(CI 는 이 파일을 artifact 로 함께 업로드 — 현 범위의 소비자는 사람의 사후 대조이며, 자동 비교는 하지 않음을 명시). `minBytes` 가 null 이면 **명확한 에러로 중단**(임계 미정 = red, 조용한 통과 금지). CI 각 job 말미 + 빌드 머신에서 동일 실행. **판정 로직은 주입 가능한 순수 함수로 분리(R8 — FR-INSTALL.2 의 conf 생성기와 같은 제약)**: `verifyArtifacts({ bundleDir, artifacts })` 로 번들 루트와 매트릭스 행을 **인자로 받고**, CLI 진입점은 이를 호출만 한다. 이 저장소의 동류 스크립트는 경로를 `import.meta.url` 기준으로 자기 고정하는 관례라(`check-build-contract.mjs` 선례), 그대로 두면 부정 케이스 테스트가 실 번들을 건드리거나 **판정 로직을 재구현**하는 수밖에 없다 — 재구현하면 실제 스크립트가 glob 0 매치를 건너뛰거나 크기 비교 부호를 뒤집어도 테스트는 **영원히 green** 이라 이 FR 의 목적("항상 통과 스크립트" 차단)이 정확히 무력화된다. 부정 테스트는 **이 함수를 import** 해 임시 디렉토리 픽스처(빈 디렉토리 / minBytes 미만 파일)로 구동한다 — 재구현 금지. **자기 검증 포함**: 부정(negative) 케이스 단위 테스트(산출물 부재/과소 크기 → red)로 "항상 통과 스크립트" 차단 | S-INSTALL | 검증 스크립트 실행(Windows 빌드 머신 + CI 3 OS) + **부정 케이스 단위 테스트** `scripts/__tests__/verify-artifacts.test.ts`(부재·과소 크기→red. 경로 근거 = FR-INSTALL.2 의 `src-tauri/**` vitest 미수집 실측) |
| **FR-CLI.1** | 설치 표면의 `naia` 명령은 기존 `naia-shell` 실행 파일을 가리키는 얇은 alias여야 하며 실행 파일·업데이터 식별자는 개명하지 않는다. gateway 모니터 명령은 별도 이름으로 이관한다. | UC-CLI-OPEN | 3 OS 설치 산출물 alias/PATH 검사와 gateway 참조 전수 검사 |
| **FR-CLI.2** | `naia <file>`은 호출 cwd 기준 상대 경로와 절대 경로를 정규화하고, 실존하는 일반 파일만 `workspace-open-file-request`로 전달한다. 실행 중인 셸은 포커스 후 열고, 콜드 스타트는 UI 준비 뒤 연다. | UC-CLI-OPEN | Rust 단위 + 네이티브 실행 중/콜드 스타트 인수 테스트 |
| **FR-CLI.3** | CLI 파일 열기는 기존 workspace `openFile` API를 재사용하며 파일 내용이나 경로를 로그·URL에 복제하지 않는다. 잘못된 인자는 셸 기동을 막지 않는다. | UC-CLI-OPEN | 프론트 이벤트 결선 테스트 + 오류/디렉터리/미존재 경로 부정 테스트 |

| **FR-INSTALL.7** | **macOS Universal Binary 배포 및 Developer ID 서명** — 동일 커밋을 GitHub Actions `macos-15-intel`(`x86_64`)과 `macos-15`(`arm64`)에서 정규 번들 단계로 각각 빌드한다. 공통 경로의 일반 파일은 SHA256이 같아야 하고, 공통 경로의 아키텍처별 Mach-O(셸 실행 파일, 번들 Node, Agent/BGM `node_modules`의 네이티브 `.node`/동적 라이브러리 포함)는 `lipo -create`로 병합한다. `darwin-x64`/`darwin-arm64` 또는 `bin/.../darwin/x64`/`darwin/arm64`처럼 경로 자체가 런타임 선택 아키텍처를 명시하는 네이티브 payload만 해당 slice의 thin Mach-O와 한쪽 번들 전용 파일을 허용해 양쪽을 함께 보존한다. 그 외 한쪽 전용 파일·thin Mach-O·경로와 slice가 불일치하는 파일은 산출을 중단한다. Developer ID 인증서가 설정되고 `NAIA_UNSIGNED != true`일 때만 Tauri가 아키텍처별 앱을 서명한다. 두 아키텍처 DMG는 서명·조건부 공증한 앱을 직접 담아 만들고 별도로 서명·조건부 공증한다. Universal 앱 조립은 기존 서명을 무효화하므로 합본 안의 모든 Mach-O를 hardened runtime으로 다시 서명하고 `codesign --verify --deep --strict --verbose=2`로 확인한다. App Store Connect API 키가 있을 때만 공증 후 앱을 staple하고 `spctl`·stapler로 검사하며, 키가 없으면 서명만 한다. 서명 인증서가 없거나 내부 unsigned 빌드면 서명/공증 없이 유지한다. 기존 아키텍처별 app/dmg 산출물은 보존한다. Intel 실기기에서는 x86_64 앱의 agent-core/BGM 핸드셰이크와 번들 Node 실제 사용을 검증하며, Apple Silicon 실기기 실행은 별도 출시 증거 없이는 완료로 주장하지 않는다. | S-MAC-UNIVERSAL | `assemble-macos-universal.test.ts` 부정 계약 + Intel 설치본 스모크 + CI 두 아키텍처 빌드·재귀 병합·전체 Mach-O `lipo -archs` 및 codesign 검증; 공증 자격증명이 있는 경우 `spctl`·stapler 검증 |

> NFR: **NFR-noWSL(불변)** — 빌드·설치·런타임 어느 구간에도 WSL 요구 금지(현행 0건을 요구사항으로 고정). · NFR-honesty — 미실측(mac 실기기) 및 조건부 서명/공증 상태를 문서와 산출물 설명에 그대로 표기, "지원" 위장 금지. · 재현성 = "사람 기억에 의존하는 수동 단계 0". ⚠️ 범위 밖(별도 이슈로 후속): Windows 인증서 서명, updater `.sig` 생성/키, **updater endpoint stale**(base conf 가 폐기된 `nextain/naia-os` releases 를 가리킴 — 설치본 첫 실행 시 죽은 endpoint 조회, 후속 이슈로 교정), flatpak 경로, `WslSetupScreen` 죽은 레거시 삭제(기존 DEFER 유지).

> **FR-INSTALL.2 P3 실측 보강(2026-07-18)**: 필수 스테이징은 agent뿐 아니라 셸 소유 BGM
> sidecar도 포함한다. `stage-bgm-sidecar.mjs`가 prod-hoisted `dist`·`package.json`·`node_modules`를
> 생성하고 매트릭스 공통 리소스로 동봉한다. `stage-agent.mjs`는 TypeScript가 복사하지 않는
> `naia_agent.proto`를 compiled gRPC module 옆에 복사하고 실존을 게이트한다. 두 항목 모두 설치본
> 핸드셰이크 실측에서 발견된 배포 계약이며 dev 상대경로 폴백으로 대체하지 않는다.
>
> **FR-INSTALL.2 #411·#412 보강(2026-08-02):** `stage-agent.mjs`와 `tauri-with-mode.mjs`는
> 공통 `package-manager.mjs`를 사용해 각 대상 프로젝트의
> `package.json#packageManager`를 읽어 선언된 pnpm 버전을 Corepack으로 고정 실행한다.
> 선언이 없는 기존 로컬 의존 프로젝트는 현재 pnpm을 사용하고, pnpm 외 값이나 유효하지 않은
> 버전은 명확히 중단한다. install/build/deploy는 `CI=true` 비대화식 모드로 실행해 서로 다른
> pnpm major의 `node_modules` 교체가 TTY 질문으로 정지하지 않아야 하며, dev 시작도 같은 resolver를
> 거쳐 paired Agent의 stale/missing `dist`를 빌드한 뒤에만 Tauri를 실행한다.
>
> **FR-INSTALL.2 #587 보강(2026-09-24):** `tauri.conf.json`의 `bundle.resources`는 벤더
> `ego-host/vendor/ego-lite/package/ego-browser/dist/`를 요구하지만 그 폴더는 gitignore된
> 빌드 산출물이라 깨끗한 체크아웃에 없다. 그래서 설치본 빌드(`stage-runtime.mjs`), dev/prod
> 실행(`tauri-with-mode.mjs`), 실기 e2e 빌드(`build-e2e-tauri.mjs`)는 Tauri 크레이트를 컴파일하기
> **전에** 공통 `ego-browser-vendor.mjs`로 그 dist를 만든다(`npm ci --ignore-scripts` 후
> `node scripts/build.mjs`, 이미 있으면 재사용). 만들지 못하면 cargo의 리소스 누락 오류보다 먼저
> 원인을 밝히며 중단한다. 검증: `scripts/__tests__/ego-browser-vendor.test.mjs` + CI `build installers` 4 OS.
>
> **clean-runner 보강(2026-07-18)**: `naia-agent`의 production 의존성인 공개
> `naia-kb-compiler`·`naia-memory`도 정규 alpha-adk 레이아웃에 clone한 뒤 agent보다 먼저
> install/build하고 산출물을 확인한다. 셸 TypeScript 빌드 전에 루트
> `@nextain/naia-os-core`도 stage-runtime이 직접 빌드한다. 따라서 로컬에 우연히 남은 세 저장소의
> `dist/`가 없어도 단일 `tauri:build:bundle` 명령이 같은 순서로 재현된다.

## 기능 요구사항 (FR) — 로컬 cascade 임베딩 (Round 2, 멀티레포 — 2026-06-30)

> 범위: naia-shell 이 windows-manager loader를 **로컬 사이드카로 기동/감독/종료**(원격 금지). 계약: naia-shell 이 slots-manifest.json write → loader가 read + VRAM 예산 판정 → 서비스(VoxCPM2 등) spawn·supervise → stdout `CASCADE_READY {json}`. 트랙: `.agents/progress/naia-os-local-cascade-embedding-round2-2026-06-30.md`. R2.1=windows-manager(1756f4b), R2.2=naia-shell(본 커밋).

| FR | 요구사항 | UC/시나리오 | 검증(P02) |
|----|---------|-----------|------|
| **FR-CASCADE.1** | windows-manager loader `launch` = plan→실제 서비스 spawn + 블로킹 슈퍼바이저(readiness 후 stdout `CASCADE_READY {json}`, 자식 사망/kill 시 teardown) + `plan --json`(naia-shell 소비) | S-CASCADE | windows-manager `tests/test_launcher.py`(9건) |
| **FR-CASCADE.2** | naia-shell 이 설정 저장 시 `{adk}/naia-settings/slots-manifest.json` write(`buildSlotsManifest`, 비밀 0). Rust `write_slots_manifest` + adk-store `writeSlotsManifest`(writeNaiaConfig 동기) | S-CASCADE | `slots/manifest` 단위 · tsc |
| **FR-CASCADE.3** | naia-shell Rust가 loader supervisor를 사이드카로 관리: `start_cascade`(detect VRAM total→`--gpu`, manifest 경유 launch, `CASCADE_READY` 핸드셰이크)·`stop_cascade`·`cascade_status`. CascadeProcess(Drop kill)+WindowEvent cleanup+PID. agent/BGM 패턴 복제 | S-CASCADE·UC12 | cargo check · 설정 토글 UI(`cascade-toggle`) |
| **FR-CASCADE.4** | 설정 음성 탭에 로컬 음성 엔진 시작/중지 토글(naia-local-voice 선택 시). 기동 직전 manifest 동기화 | S-CASCADE | `SettingsTab` · tsc |

> NFR: F1(RTF measurement-gated — VRAM 적합≠실시간 보장). 과거 “8GB 음성 단독” DEFER는 #397로 폐기됐다. 현재 8GB 경로는 VoxCPM2 W8A16 + TensorRT LocDiT와 Ditto를 half-duplex로 실행한다. Windows 강제종료 고아 하드닝(job object/PID stale-kill)은 후속이다.

## 기능 요구사항 (FR) — 과거 8G 로컬 GPU 재티어링 기록 + 원격 cascade 연결 (2026-07-08, Windows 정책은 #397로 대체)

> **역사적 기록:** 이 절의 8GB 배타 3모드와 “음성은 항상 클라우드” 전제는 Windows `windows_trt_8g`에 적용하지 않는다. 현재 Windows 계약은 FR-CASCADE.9~14와 [`windows-8gb-nva.md`](windows-8gb-nva.md)다. 원격 cascade URL(T3) 계약과 일반 capability 게이트에 관한 항목만 별도 기능으로 유효하다.

| FR | 요구사항 | UC/시나리오 | 검증(P02) |
|----|---------|-----------|------|
| **FR-VRAM-LEGACY.2** (비규범 이력, 구 spec FR-5) | 과거 `local-llm-avatar-8g`의 llm/avatar/both 3모드와 8GB 음성 클라우드 전용 설계. Windows `windows_trt_8g`에는 적용하지 않으며 UI 마이그레이션 입력으로만 남는다. | 역사 기록 | 현재 요구사항은 FR-CASCADE.9~14 참조 |
| **FR-VRAM.6** | **VRAM 프리플라이트 폴백** — `fitLocalCapabilitiesToVram(caps, freeVramGb, margin)` 이 free VRAM 부족 시 로컬 LLM→클라우드 강등(`llmFallbackToCloud`) + UI 정직 경고(`local-llm-vram-fallback`). 프라이버시 위장 금지(강등을 로컬로 표기 안 함) | S-VRAM8G | `vram-tiers.test.ts`(fit 폴백)·`capability-settings.spec.ts`(fallback 배지) |
| **FR-CASCADE.5** (spec FR-6) | 비디오 아바타 립싱크 노트 — 아바타 탭에서 naia-video-avatar 선택 + TTS off 시 경고(`nva-lipsync-note`, 립싱크엔 TTS 필요). 과거 8GB 음성-cloud 전용 안내는 `windows_trt_8g`에 적용하지 않는다. | S-AVATAR8G | `capability-settings.spec.ts`(FR-6) |
| **FR-CASCADE.6** (spec FR-7) | 비디오 아바타는 **cascade capability(명시적 로컬 avatar profile or 로그인) 게이트** — 로컬 프로파일이 avatar 미제공(저티어/off/legacy `auto`)이고 로그인도 없으면 video-avatar 옵션 비활성 + 안내(`avatar-cascade-required`). 로그아웃이어도 명시된 로컬 avatar-capable profile은 로컬 NVA 선택 가능하며, 원격 Host URL은 FR-CASCADE.7에 따라 로그인 전용이다. | S-AVATAR8G·UC12 | `capability-settings.spec.ts`(FR-7 게이트·로그아웃 교차·로컬 avatar profile·legacy auto 잠금) |
| **FR-CASCADE.7** (spec FR-8) | **NVA BYO 원격 cascade 소스(T3)** — 로그인 사용자가 직접 운영하거나 별도로 제공받은 `cascadeRuntimeUrl`을 지정한다. 이는 향후 Nextain cloud cascade 서비스와 별개이며 현재 cloud entitlement·endpoint·자동 폴백을 뜻하지 않는다. 명시한 Host가 로컬 façade보다 우선하고 원격 장애로 로컬 Ditto를 암묵 기동하지 않는다. | S-CASCADE-T3·UC12 | `config.test.ts` · `capability-settings.spec.ts` · `nva-remote-idle.live.spec.ts` |
| **FR-CASCADE.8** | **원격 NVA 결합 발화·투명성 계약** — 명시한 원격 NVA Host는 `/stream_text`에서 서버가 합성한 음성과 아바타 영상을 함께 반환하며, Shell은 별도 로컬 TTS를 중복 재생하지 않는다. 로컬 음성 + 아바타 분리 경로는 기존대로 로컬 음성을 재생하고 원격 `/stream` 영상은 음소거한다. 투명 배경은 cascade가 VP9 `yuva420p` 알파 영상을 제공할 때만 성립하며, 불투명 H.264를 클라이언트에서 투명하다고 위장하지 않는다. | S-CASCADE-T3·UC-AV | `cascade-renderer.test.ts`(muxed/unmuted·split/muted 렌더)·`nva-remote-idle.live.spec.ts`(실 원격 idle/stream) |
| **FR-CASCADE.9** (#397, supersedes the Windows 8GB parts of FR-VRAM.5 and the 8GB focus assumptions above) | Windows local profile `laptop-4060-8g` is compatibility UI identity only. Its canonical loader profile name is `windows_trt_8g`, and its only local capabilities are VoxCPM2 W8A16 + FP16 TensorRT LocDiT TTS and TensorRT-native Ditto avatar (planned footprint 6.30GB). It never selects, installs, or launches a local LLM, Ollama, or NPU runtime. Real-time performance is not a support gate. VoxCPM2 전체 모델 TensorRT는 범위 밖이며 LocDiT 경계만 구현된 것으로 표기한다. 로컬 LLM 선택에는 #758/#759의 상호 배타 정책으로 대체되며, 로컬 음성을 선택한 경우에는 이 조항이 그대로 유효하다. | UC-WIN-NVA-8G | `vram-tiers.test.ts`, slots manifest contract, windows-manager profile/manifest tests |
| **FR-CASCADE.10** | Selecting or restoring the Windows 8GB profile preserves the complete external main-LLM route: provider, model, API/Naia account route, and a user-configured remote Ollama host. Only TTS, TTS façade host when local/empty, avatar provider, and NVA bundle may be staged locally. Local-LLM selection supersedes this route under the mutually exclusive #758/#759 policy; this clause remains valid when local voice is selected. | UC-WIN-NVA-8G | `SettingsTab.test.tsx` provider/model/remote-host preservation and config migration tests |
| **FR-LLM-PULL.1** (Pending; #758/#759) | On an 8GB device, local voice and local LLM are mutually exclusive; the Shell never stops voice automatically. Rust policy supplies `huihui_ai/qwen3.5-abliterated:4B` (`Q4_K_M`) as the initial pull candidate and 8192 tokens as the request context; this candidate is not a measured VRAM fit and does not populate Ollama's provider `defaultModel`. The user sees the exact tag, published size/source and the catalog-provided license name, then explicitly confirms before a pull; no automatic pull or first-chat pull occurs. The ready managed Ollama server and preflight use the same Shell-only `app_data_dir()/ollama/models` path; existing Ollama folders are not moved or deleted. Before `/api/pull`, writable storage must have at least twice the published size free, using decimal GB bytes; unknown size/space, path or write failure, and overflow fail closed. No automatic VRAM fallback or fit recommendation is made without measurements: 0.8B is not an automatic fallback and 9B is manual-only until measured. Pull progress, cancel/retry and actionable errors remain. Pull actions are available only for the ready managed local Ollama host. External/local and remote Ollama keep their existing model lookup/selection and never receive pull IPC. On `ready`, the Shell refreshes `/api/tags` and selects/saves the confirmed tag only while the user's provider, host and model choice remain unchanged. Pull history is memory-only across app runs; the user starts again, while Ollama may reuse its partial data. Existing exact-tag/digest and `/api/show` verification remains without a signature guarantee. | UC-LOCAL-LLM-MODEL-PULL-759; UC-WIN-NVA-8G | `SettingsTab.test.tsx`, `ChatArea.test.tsx`, `ollama-runtime.test.ts`, `ollama-chat-admission.test.ts`, `ollama-thinking-status.test.ts`, `i18n-user-facing.test.ts`; `e2e/ollama-settings.spec.ts` and `e2e/thinking-settings.spec.ts` cover policy/default/confirmation/progress/cancel/retry/error/ready, remote-host isolation, narrow layout and existing thinking UI. Rust fake-server integration covers exact-tag confirmation, decimal size × 2 disk boundaries, same-path space checks, context request delivery and existing digest/failure/cancel/cleanup behavior. Hardware measurements remain later work. |
| **FR-CASCADE.11** | NVA local avatar requires a detected, supported NVIDIA GPU with **VRAM 8GB or more**. A detected value below 8GB or an unknown value disables the NVA option. Legacy 6GB tiers and manual overrides must not bypass that result. The Shell prevents manifest loader-profile emission and `start_cascade`, and renders VRM instead of a stale NVA config. | UC-WIN-NVA-8G | `vram-tiers.test.ts`, `nva-gate.test.ts`, `capability-settings.spec.ts`, Rust start guard/Tauri test |
| **FR-CASCADE.12** | NVA Player rendering is independent from VoxCPM2/Ditto readiness. It loads the selected local `.nva` bundle manifest and default idle clip first. `initializing`, `ready`, `failed`, and `retrying` cascade states are accessible status overlays; they do not replace or blank an already available idle avatar. Retry is explicit and idempotent. | UC-WIN-NVA-8G | `VideoAvatarCanvas.test.tsx`, `nva-player-initialization.spec.ts`, Tauri idle→cascade observation |
| **FR-CASCADE.13** | Profile and Avatar menus display the capability-level requirement: “NVA local avatar requires a supported NVIDIA GPU with at least 8GB VRAM.” Product labels do not expose CUDA, INT8, TensorRT, VoxCPM2, or Ditto implementation names. This is a minimum gate, not a guarantee for every NVIDIA model; current release verification remains RTX 30/40-series hardware. | UC-WIN-NVA-8G | i18n key coverage, SettingsTab unit + Playwright text assertions |

> **FR-CASCADE #413 secure-auth restore (2026-08-02):** `naiaKey` is intentionally absent from public config. NVA rendering, local profile gating, and slots-manifest derivation must restore membership from the secure store. A normal config/UI sync must not overwrite an authenticated `gate.naiaAccount=true` manifest with a public-config false negative. Native `start_cascade` still verifies both manifest membership and the stored credential.
| **FR-CASCADE.14** | The Shell states that a cloud cascade service will be provided separately in the future. It is an informational coming-later notice only: no cloud endpoint, availability, fallback, or current entitlement may be inferred or started from this release. | UC-WIN-NVA-8G | SettingsTab/Onboarding text assertions and no-network negative test |
| **FR-CASCADE.15** ([alpha-adk #14](https://github.com/nextain/alpha-adk/issues/14), REQ-NVA-LAT-001) | Windows TRT 지연은 같은 텍스트·음성지문·NVA·warm 상태에서 요청 수신→첫 오디오 바이트, 첫 미디어 바이트, 첫 Shell 발화 프레임, 전체 음성·영상 완료, A/V 종료 시각 차이, 취소→하위 작업 회수 시간을 각각 기록한다. 측정값 없이 실시간 또는 개선을 주장하지 않는다. | UC-WIN-NVA-LATENCY | 서비스 계측 로그 + Tauri 94 전후 결과 |
| **FR-CASCADE.16** (REQ-NVA-LAT-002) | Ditto TRT는 렌더를 한 건만 허용한다. 렌더 중 들어온 `/stream`, `/stream_pcm`, `/stream_pcm_raw` 요청은 GPU lock 뒤에서 대기하지 않고 즉시 HTTP `429`와 양의 `Retry-After`를 반환한다. 현재 요청이 끝나거나 소비자가 연결을 끊으면 슬롯을 반드시 회수한다. | UC-WIN-NVA-LATENCY | labs admission 단위/HTTP 테스트 + 연속 요청 회수 테스트 |
| **FR-CASCADE.17** (REQ-NVA-LAT-003) | `windows_trt_8g` manager 프로파일은 Ditto의 검증 대상 최대 렌더 크기를 명시적으로 주입한다. Shell이 화면 크기에 맞춰 확대·합성하며, 렌더 크기 변경은 같은 조건의 실제 RTF·첫 프레임 측정으로 효과와 화질을 확인하기 전 전체 RTX 지원 사실로 일반화하지 않는다. | UC-WIN-NVA-LATENCY | manager `test_service_plan.py` + 실제 NVA 화면 비교 |
| **FR-CASCADE.18** (REQ-NVA-LAT-004) | `video/mp4` 응답은 MSE가 전체 HTTP 응답 완료 전에 첫 재생 가능한 프래그먼트를 append하고 재생할 수 있을 때만 조기 재생 최적화로 인정한다. ffmpeg가 오디오 EOF까지 출력을 보류하면 기존 완결 경로를 유지하고 개선으로 기록하지 않는다. | UC-WIN-NVA-LATENCY | Shell MSE 단위/FE + 서비스 첫 `moof` 시각 계측 |
| **FR-CASCADE.19** (REQ-NVA-LAT-005~006) | Shell의 발화 중단·새 발화·renderer 종료는 진행 중 fetch body reader를 취소하는 것에 그치지 않고 요청 AbortSignal로 연결을 닫는다. cascade/Ditto는 연결 종료를 렌더 중단으로 처리해 ffmpeg와 GPU 슬롯을 회수하며, Shell은 NVA idle과 정직한 상태 표시를 유지한다. | UC-WIN-NVA-LATENCY | `cascade-renderer` Abort 테스트, cascade adapter 취소 테스트, labs 슬롯 회수 테스트, Tauri 94 |
| **FR-CASCADE.20** (#406) | Windows `windows-voice-6g` tier는 물리 VRAM 6GB 이상에서 canonical loader profile `windows_trt_6g`를 사용한다. 외부 LLM route를 보존하고 로컬에는 VoxCPM2 W8A16 + TensorRT LocDiT TTS와 음성 전용 façade만 둔다. Ditto/NVA/로컬 LLM/Ollama/NPU/STT는 실행하지 않고 Shell 3D VRM을 사용한다. 실시간은 지원 조건이 아니며 실제 6GB cold boot는 실측 게이트다. | UC-WIN-VOICE-6G | tier/manifest/manager plan tests, actual cold-start probe |
| **FR-CASCADE.21** (#406) | 모든 하드웨어 프로파일은 등록된 Naia 회원 로그인 후에만 선택·복원·기동할 수 있다. 로그아웃은 cascade를 중지하고 manifest의 tier/loaderProfile을 제거한다. Rust `start_cascade`도 `gate.naiaAccount=true`가 아니면 cached-ready 상태를 포함해 fail-closed로 거부한다. | UC-WIN-VOICE-6G·UC-WIN-NVA-8G | Settings/manifest/NVA gate/Rust account tests |
| **FR-CASCADE.22** (#406) | 6GB TTS는 CPU에서 W8A16 양자화를 완료한 뒤 CUDA로 이동하고 plain-attribute KV cache를 대상 device에 다시 만든다. 이는 full-BF16 CUDA 선적재 peak를 제거하기 위한 cold-start 계약이며, warm peak·첫 발화·반복 발화·오류 누적은 실제 Shell 통합 테스트로 기록한다. | UC-WIN-VOICE-6G | `test_voxcpm2_int8.py`, manager service env, Shell Tauri integration |

> NFR: **NFR-voiceprint(불변)** — Naia가 VoxCPM2를 쓸 때 **음성지문(ref voiceprint)은 필수**이며 무지문 합성을 허용하지 않는다. 이 원칙은 Windows 8GB 로컬 VoxCPM2 W8A16 + TensorRT LocDiT에도 적용된다. · NFR-honesty(백엔드·VRAM 강등 위장 금지) · F1(measurement-gated, 측정 없이 실시간·개선 단정 금지) · NFR-no-conversation-cache(대화형 Shell/cascade의 완성 A/V 응답 캐시 금지; 반복 콘텐츠 TalkingKiosk와 분리). ⚠️ in-shell WSL cascade 부트스트랩은 구 gateway-in-WSL 아키텍처의 레거시다.

## 기능 요구사항 (FR) — 지식 소스 관리 설정 탭 (kb-compiler 통합 K4, 셸 — 2026-06-30)

> 모델-facing 지식 질의·그래프 도구는 #611에서 제거한다. 아래 요구사항은 사람이 설정에서 자료 소스와 스코프를 관리하고, 컴파일된 결과를 설정 화면에서 확인하는 K4 관리 표면만 다룬다.

> 범위: 설정>지식 탭이 **"준비 중" placeholder 를 대체**해, 사용자가 **지식 소스(다중 폴더)·스코프**를 관리하고 **컴파일**을 트리거하는 관리면. 설정 정본 = `naia-settings/knowledge.json`(**셸만 쓰기, AI 에이전트 읽기전용** — config-write 도구 없음 = 신뢰경계 자가확장 차단). 컴파일 결과는 설정 화면의 상태·그래프에서만 소비한다. 통합 설계 SoT = alpha-adk `.agents/progress/naia-kb-compiler-agent-os-integration-2026-06-29.md`(K4).
>
> **상태: 진행 중 (P03→P04, 2026-06-30)** — 검증: `knowledge-config.test.ts`(config CRUD·kb 통계 파싱 단위)·`KnowledgeSettingsTab.test.tsx`(RTL 폴더 add/remove·상태 렌더)·`e2e/settings-knowledge.spec.ts`(Playwright 실 UI: 설정 지식 탭 폴더 추가/제거/상태).

| FR | 요구사항 | UC/시나리오 | 검증(P02) |
|----|---------|-----------|------|
| **FR-KB-OS.5** | 소스 폴더 레지스트리 — 다중 폴더 추가(폴더 선택 다이얼로그)/제거/목록. 정규화 dedup. `naia-settings/knowledge.json`(`{version,scope,sources[{path,label}]}`) 영속 — `read/write_naia_knowledge_config` Rust 커맨드(**셸 전용 write**) | UC-KB-MANAGE | `knowledge-config.test.ts`·`KnowledgeSettingsTab.test.tsx` |
| **FR-KB-OS.6** | 지식 스코프 표시 — 현 스코프(프로젝트, 기본 `default`) 표기. kb 정본 = `naia-settings/knowledge/<scope>/kb.json`(naia-adk). Shell은 이 경로를 읽어 상태만 표시하고 컴파일·저장 위치 결정은 Agent가 소유한다. | UC-KB-MANAGE | `knowledge-config.test.ts` |
| **FR-KB-OS.7** | 컴파일 상태 — `read_naia_knowledge_kb({adkPath,scope})` 로 kb.json envelope(`{version,kb}`) 통계 표시. **검색 가능(`serveReady`=`status!==gap`)** 과 **검증(`accepted`=gold-QA)** 을 구분한다. 부재 = "미컴파일". 컴파일된 draft 카드는 검색 가능 수에 포함되며 accepted=0 이 빈 지식으로 보이지 않는다. | UC-KB-MANAGE | `knowledge-config.test.ts`(parseKbStats)·RTL |
| **FR-KB-OS.8** | 컴파일 트리거 — "지금 컴파일" → `compile_knowledge({adkPath})` → 에이전트 `CompileKnowledge`(sources→compile→kb.json) → 완료 후 상태 재조회. 실패 = 정직 표기(throw 차단·UI 무붕괴) | UC-KB-MANAGE | `KnowledgeSettingsTab.test.tsx`·`e2e/settings-knowledge.spec.ts` |
| **FR-KB-OS.9**(보안) | 설정 불가침 — `knowledge.json` 은 **셸 UI 만 기록**. 에이전트엔 config-write 도구 없음·파일 도구도 `naia-settings/` 쓰기 거부(별 레포 K-SEC). UI 입력은 AI 미경유(직접 `invoke`) | UC-KB-MANAGE | (계약: config-write 도구 부재) |
| **FR-KB-OS.10**(저장 경계) | Shell→Agent 경계는 선택된 `adkPath`와 사용자 설정만 전달한다. Shell은 memory store/project/knowledge output 경로를 생성하거나 환경변수로 주입하지 않는다. Agent가 `<adkPath>/naia-settings` 아래 제품 저장 경계를 강제하고 Shell은 compiled KB를 그 고정 경로에서 읽기만 한다. | UC-KB-MANAGE | Rust `read_naia_knowledge_kb` 테스트 + paired Agent integration |

> NFR: NFR-config-ownership(설정=사람/셸 소유, 에이전트 읽기전용 — FR-KB-OS.9)·NFR-isolation(컴파일 실패가 관리 UI 무붕괴)·NFR-reuse(`naia-settings` asset 커맨드·폴더 다이얼로그 기존 패턴 재사용).

## 기능 요구사항 (FR) — UI 재구성: 홈 몰입대화 + 워크스페이스 4단 관제탑 (#ui-reorg, 셸 feature — 2026-06-29)

> 범위: naia-shell 셸 UI(`App.tsx`·`ChatApp.tsx`·`WorkspaceCenterArea.tsx`·`Terminal.tsx`·`global.css` + 신규 `DocTabBar.tsx`). 사용자 실사용 피드백: "naia와 대화가 집중 안 됨 / 코딩 쓰기엔 좁음 / 터미널 여럿 + 문서 대량인데 작업문서 찾기 어려움". 트랙: alpha-adk `.agents/progress/naia-os-workspace-chat-reorg-2026-06-29.md`. 워크트리 `feat/ui-workspace-chat-reorg`.
>
> **상태: P04 GREEN (P05 대기 — process-status.json 갱신은 헌장이라 사용자 승인 후)** — tsc 0 · vitest 961 pass(1 fail=SettingsTab "Naia Voice" 선재, 무관) · e2e 91+120 18/18(무회귀) · e2e 119 신규 T6-T10 pass. 베이스 선재 플래키(T4/T5 터미널-생성 레이스)는 본 변경 무관(베이스 동일 실패 확인).

| FR | 요구사항 | UC/시나리오 | 검증(P02) |
|----|---------|-----------|------|
| **FR-UI.1** | UI 모드는 **단일 신호**(`useAppStore.activeApp` 파생 `data-ui-mode`). `null`과 일반 앱은 왼쪽 소형 `app`, `workspace`는 왼쪽 채움 `workspace`를 사용한다. 중앙 `home` 선택은 제공하지 않고 저장된 `home`은 `app`으로 마이그레이션한다. | UC-ONBOARDING-APPEARANCE-VOICE·S-WS4 | `119` data-ui-mode + 레이아웃 버튼 |
| **FR-UI.2** | ChatApp은 **단일 인스턴스를 CSS로 재배치**(variant=rail/floating). 모드 전환·레일 접기에도 **언마운트 금지**(voice/STT/TTS 세션 연속성). 마운트 조건은 activeApp과 분리 | UC-ONBOARDING-APPEARANCE-VOICE·S-WS4 | `119` 레일 접기 시 `.chat-app` attached 유지 |
| **FR-UI.3** | 워크스페이스 왼쪽 통합 레일은 `[File Tree, Spaces, Agents]` 순서이며, Space 선택 시 오른쪽 전체 영역은 실제 Herdr terminal/tab/pane 작업면이다. Herdr의 중복 sidebar 표현만 Shell 전용 설정으로 숨긴다. | S-WS4 | 통합 rail/render 단위 + native visual/Tauri |
| **FR-UI.4** | Herdr의 파일 경로를 선택하면 File Tree가 활성화되어 경로를 펼치고 reveal/select하며 viewer가 line/column을 연다. viewer Back/닫기는 직전 Herdr pane과 terminal focus를 복원하고 File Tree root는 활성 Space worktree/CWD를 따른다. Quick Open과 문서 탭도 유지한다. | S-DOC | parser/root/FileTree/Editor 회귀 + alternate-screen native E2E |
| **FR-UI.5** | Agent 선택은 공개 API로 소유 workspace/tab/pane/terminal을 focus하고, Herdr 내부 workspace/tab/pane focus는 단일-flight snapshot polling으로 Spaces/Agents 선택 상태에 역동기화한다. 문서 탭 ✦ AI 질의는 유지한다. | S-WS4·S-ASK | snapshot poll reducer + focus command + multi-agent native E2E |
| **FR-UI.6** | 대화 레일 접힘 상태 **localStorage 영속**(`naia-ws-rail-collapsed`) | S-WS4 | `119` T8(토글 왕복) |
| **FR-HERDR.1** | Shell은 검증된 Workspace root에서 Herdr를 전용 PTY로 시작하며, Shell-owned `HERDR_CONFIG_PATH`는 사용자의 전역 설정을 바꾸지 않고 embedded client의 sidebar를 hidden collapsed 상태로 시작한다. 실행 인자·환경은 구조화되어 명령 문자열로 조합하지 않는다. | S-WS4 | Rust launch/env 계약 + frontend 단일 생성 + native Tauri |
| **FR-HERDR.2** | Herdr가 없거나 시작에 실패하거나 종료되면 성공/실행 중으로 가장하지 않고 원인을 노출하며 같은 화면에서 재시도할 수 있다. 재시도와 root 변경은 이전 PTY를 정리하고 중복 프로세스를 만들지 않는다. | S-WS4 | 준비·실패·종료·재시도·unmount/root-change 컴포넌트 테스트 |
| **FR-HERDR.3** | 기존 PTY·viewer·worktree·session 회귀 자산은 보존한다. Shell의 중복 session/agent UI와 lifecycle tools는 Herdr 공개 API의 동등 경로와 통합 증거가 생긴 뒤에만 active render/registration에서 단계적으로 retire한다. 테스트 삭제나 축소된 suite를 완료 증거로 삼지 않는다. | S-WS4·S-DOC | baseline preservation probe + full retained suite + descriptor/render negative |
| **FR-HERDR.4** | P1은 Herdr 0.8.0 public snapshot polling과 workspace/agent focus를 연결한다. Viewer 동안 실제 Herdr xterm을 계속 mount해 pane focus를 보존하고, P2는 path/FileTree/viewer 왕복을 제공한다. P3는 정책을 통과한 Naia observation/control/context bridge, P4는 L3→L2→L1 orchestration을 제공한다. raw PTY stdin이나 private TUI socket을 제어 API로 위장하지 않는다. | S-DOC·S-ASK | typed bridge 계약, 권한 negative, Shell↔Agent↔Herdr 통합 E2E |
| **NFR-HERDR-SOT** | L3 Naia/naia-agent는 사용자 의도와 이슈 포트폴리오를 조율하고, Herdr는 L2 이슈 리더와 L1 작업자의 터미널/pane/session 실행 정본이다. 같은 생명주기를 Shell 또는 Coding Workers가 중복 소유하지 않는다. | #417 + naia-agent #107 | 정적 중복 surface/tool 검사 + 통합 아키텍처 리뷰 |

> NFR: NFR-isolation(레이아웃 변경이 음성/세션·기존 워크스페이스 기능 안 깸 — 91+120 18/18 입증) · 토큰-only(테마 9종 호환, 하드코딩 색 금지) · 디자인 일관(`.ws-pane`/글래스 chrome). ⚠️ 미감(VN 톤·색감)=사용자 인지 몫(실 앱 확인).

## 기능 요구사항 — 자유·연속 발화 session stream (UC17, naia-agent #82)

> 상태: 기술 MVP Implemented(P03), #84 제품 수용 FR-CONT-SHELL.8~9 진행 중. 반복 활동 상태 기계는
> naia-agent가 소유하고 셸은 gRPC 전달·표현·정지만 담당한다.

| FR | 요구사항 | 검증(P02) | 상태 |
|---|---|---|:---:|
| **FR-CONT-SHELL.1** | agent 연결 뒤 persisted proactive profile을 `ConfigureSpeechProfile`로 전달하고, 비어 있지 않은 현재 session별 `SubscribeSpeechActivities` 장기 stream을 최대 하나 구독해 self-init `AgentEvent.request_id`, `activity_id`를 보존한다. | Rust contract + live gRPC | Implemented |
| **FR-CONT-SHELL.2** | activity `AgentEvent`를 기존 `agent_event_to_ui_json`→`agent_response` 경로로 보내 텍스트·usage·finish/error의 기존 표현 소비자를 재사용한다. 별도 event union·반복 상태 기계는 만들지 않는다. | Rust transcode + 기존 chat event 회귀 | Implemented |
| **FR-CONT-SHELL.3** | 자유 발화 cancel은 관측한 requestId+activityId를 agent `Cancel`에 돌려주고, activityId 관측 전 또는 session 명시 정지는 thin `StopSpeechActivity` command/RPC로 위임한다. requestGeneration은 requested Chat에만 사용하며 ordinary Chat cancel과 self-init activity cancel을 혼합하지 않는다. | Rust unary contract; native Tauri는 stop만 | Implemented |
| **FR-CONT-SHELL.7** | unsolicited activity는 ordinary Chat의 currentRequestId 필터와 별도 activity ref로 수용한다. 새 사용자 입력은 queue보다 먼저 `interruptTts → YieldSpeechActivity → activityResume 토큰을 실은 Chat` 순서로 처리하고, 이전 activityId/profileGeneration의 늦은 text/TTS를 폐기한다. quiet/stop은 Yield 대신 Stop을 사용한다. | ChatArea contract; native ordering은 미검증 | Implemented |
| **FR-CONT-SHELL.4** | subscriber disconnect/dispatcher 종료/agent 재시작에서 stream task와 client 자원을 정리한다. server가 해당 session active를 cancelled로 끝낼 수 있도록 stream을 실제 drop한다. | disconnect live test + watchdog | Implemented |
| **FR-CONT-SHELL.5** | 같은 session 중복 구독 0, 서로 다른 session은 독립 구독, 요청 기반 기존 Chat stream과 일반 cancel/event correlation 무회귀를 보장한다. | duplicate/session isolation + existing Chat tests | Implemented |
| **FR-CONT-SHELL.8** | 일반 설정에서 proactive profile·idle·멘트 간격·timezone·BGM opt-in·날씨 동의·위도·경도·전시 knowledgeScope를 편집해 file-backed UI config에 저장한다. timezone/좌표/scope를 검증하고 날씨 미동의·철회면 좌표를 저장하거나 agent로 보내지 않는다. | unit/RTL + native `71`: 파일 원문 확인→renderer cache 제거→WebView reload→파일 복원·wire capture | Implemented |
| **FR-CONT-SHELL.9** | proactive text는 browser/synthesized TTS 소비선을 각각 호출한다. music-only/talk-less/talk-more/change-vibe/next/stop 및 ordinary chat 끼어들기에서 250ms 안에 TTS를 먼저 취소한다. Configure ACK와 subscription epoch로 이전 stream을 폐기하고, ordinary yield/resume의 같은 activity는 유지한다. | Playwright `121` 7/7 + native `71` file-backed 설정 1/1 | Done |
| **FR-CONT-SHELL.6** | transcript read/delete의 session basename은 agent writer와 동일하다. canonical `[A-Za-z0-9_-]+` 최대 128자는 그대로, 나머지는 UTF-8 SHA-256 전체 hex를 쓰고 양쪽 공통 벡터를 검증한다. | Rust `safe_session_base` + agent shared-vector contract | Pending (후속 hardening) |

| **FR-PROACTIVE-CONTROL.1** | Shell은 AI·TTS 제어 바에 능동 발화 런타임 제어를 제공한다. 상태는 `off`, `ready`, `active`, `blocked`로 구분하고, profile·AI 경로·TTS 경로와 실제 차단 이유를 함께 표시한다. | AiControlBar RTL + native Tauri 상태 전이 | Pending |
| **FR-PROACTIVE-CONTROL.2** | persisted profile 정책과 `proactiveSpeechPermitted` 런타임 허가를 분리한다. 허가가 false이면 Shell은 agent에 disabled profile을 전송하고 진행 중 activity를 stop한다. 허가를 켜도 유효한 profile과 실행 가능 조건이 없으면 `ready`나 `active`로 가장하지 않는다. | config normalization + ChatArea wire contract + Tauri negative path | Pending |
| **FR-PROACTIVE-CONTROL.3** | 능동 발화 시작/제안은 Shell의 허가·TTS·audio/avatar capability·현재 session을 통과해야 한다. LLM 또는 agent의 요청은 이 조건을 우회할 수 없고, 사용자의 버튼 중단은 다음 activity보다 우선한다. | agent/Shell contract + real Tauri start/stop | Pending |
| **NFR-PROACTIVE-CONTROL-cost** | UI는 현재 선택된 AI/TTS 제공 경로와 BGM 자동재생 여부를 보이되, 측정하지 않은 금액·토큰·절감률을 표시하지 않는다. 로컬 엔진 미준비·서비스 오류는 성공/실행 중 상태로 표현하지 않는다. | visual/ARIA review + Tauri blocked-state test | Pending |

NFR: agent-owned(반복·deadline·memory를 셸에 복제 금지), bounded(session 구독 registry는 dispatcher 수명과
현재 session 집합에 한정), wire-compatible(기존 AgentEvent union 재사용), observable(debug 로그에
session subscribe/start/terminal/disconnect와 requestId, 시크릿 없음).

검증 경계: PR #381의 실제 Tauri 테스트는 profile 저장·복원, DJ 실제 YouTube BGM·첫 결과·stop,
전시 greeting·stop을 검증한다. 이 테스트는 `ttsEnabled: false`이므로 audible proactive TTS,
DJ 멘트2, 질문 barge-in→답변→resume, 모든 제어, stale audio 폐기를 native로 증명하지 않는다.
그 흐름은 현재 Rust/프론트/agent 계약·통합 테스트 증거이며, 제품 live acceptance는 agent #84 후속이다.

## 비기능 요구사항 (NFR) — 횡단(전 tranche)

| ID | 요구사항 | 근거(1단계 구조) |
|---|---|---|
| **NFR-isolation** | 각 기능이 자기 slice/port 경계에 들어가 **고장이 격리**(깨진 기능이 타 영역 비전파) | fault isolation(루크) |
| **NFR-deny-default** | 권한/승인 명시 없으면 **거부**; 민감-도메인(security/policy/approval/safety) old-bug = 자동 FAIL+exit 차단 | deny-by-default·거버넌스 |
| **NFR-determinism** | 계약 드리프트 = **0토큰 결정론 게이트**(conform-gate) + drift-gate. **trivial 정의(정규화 제외)** = timestamp·PID·랜덤·임시경로·실행순서 비결정성; 그 외 의미 상태/출력 차 = FAIL | conform-scan |
| **NFR-substrate-agnostic** | 포트는 **embodiment/dimension/host-neutral**(뇌는 substrate 모름) — 의도/관측만 | brain/body/OS |
| **NFR-efferent-async** | 출력 3축(Express/Action/Environment) = **async + interruption + reafference**, 동기 가정 하드코딩 금지 | efferent 계약 원칙 |
| **NFR-provenance** | **단일 계층 규칙**: ①*모든 event* = `actor/client id + correlation id`(기본). ②*승인된 행위 event* = ① + `귀속 body·env + target·op`(승인 스코프 전체) + **context-identity digest(FR-F1.4)** + 원자 체인(승인↔실행↔결과↔보고) + `commanded→ack→observed` + reafferent backlink. **조기 종료 허용**: 승인후 abort·drift·실행전 중단 = `ack/observed 없음`을 *terminal 상태로 기록*(정상). FAIL = *실행된 단계 내* 링크 누락·context digest 불일치. ③*read-only/bootstrap* = ①만. (필수 집합 단일, 충돌 없음) | provenance 불변식 |
| **NFR-error-model** | **canonical error model**: 2직교축(오류-유형×민감-도메인) + blocking/non-blocking + uncertainty + retryability + contamination projection — 포트 공통. **error surface 는 disposition(contain/degrade/block/abort) 필드 노출 필수**(P04 출력 계약 검증 가능) | 오류 분류·disposition |
| **NFR-port-canon** | 포트별 **canonical shape + versioning + backward-compat + error-surface stability**(P04 계약검증 가능하게) | port canon |
| **NFR-transparency** | 상태 보고에 **timestamp + latency(신선도)** — async efferent 와 맞물려 데이터 신선도 확인 | observability |
| **NFR-baseline** | golden trace 행동 등가; **측정불가/깨짐 ≠ baseline → 격리/면제 목록**(자격: old 본래 부재 시만; 작동상실=regression) | P02 검증 |
| **NFR-coverage** | capability-class 대표+변이축 예외 **샘플 manifest 고정**(coverage drift 방지) | P02 샘플링 |
| **NFR-env-norm** | 측정 시 외부 키/엔드포인트 stub 강제(루크 env 부작용 분리); 측정 간 workspace/pty/cache/session 리셋 | P02 환경 정규화 |

## 제품 NFR vs 검증 NFR 분리 (R1 codex)

- **제품(런타임) NFR**: isolation · deny-default · substrate-agnostic · efferent-async · provenance · error-model · port-canon · transparency.
- **검증 NFR = P04 measurement contract**(구현 요구 아님, 측정 규약): determinism(0토큰 게이트) · baseline(golden trace·격리목록) · coverage(샘플 manifest) · env-norm(stub·리셋).

## Fault disposition matrix (R1 — failsafe 결정 규칙)

실패 감지 시 "정직 보고"만으론 부족 → fault class 별 **disposition 결정**:

| fault class | disposition | 비고 |
|---|---|---|
| 민감-도메인 ∩ (거부·권한·정책 위반) | **block / abort** | deny-by-default, exit 차단 |
| mutation 불확정(timeout·partial·post-approval drift·ack-not-observed) | **abort + 결과 미확정 정직 보고**(rollback 가능 시만) | 항상 rollback 가정 금지 |
| 자기상태/관측 실패(F1/F2) | **contain + 정직 보고**(상위 오염 차단), 부팅 차단 X | downstream contamination 방지 |
| 손상 설정(F0) | 손상 유형별 **contain(정직보고) 또는 block(fail-closed)** | 유형별 계약 |
| 외부 의존 degradation(후속) | **degrade**(최소 기능) — *full fallback impl=DEFER, disposition 규칙만 지금* | |

> `contain / degrade / block / abort` 중 하나로 매핑 안 된 실패 = 미정의 = FAIL.

## Foundation 추적 완결 (R1 codex — completeness)

모든 foundation 시나리오/검증항목은 **FR / NFR / DEFER / out-of-scope 중 하나로 폐쇄 매핑**(미매핑 0):
- F0=FR-F0 / F1=FR-F1.1~1.4 / F2=FR-F2 / F3=FR-F3.1~3.3 + 횡단 NFR 전체.
- 격리 항목(미배선 memory/cron·깨짐 Discord)=DEFER/격리목록. 분포(ISO/USB)=out-of-scope.
- (추적표 갱신 = tranche 착수 시.)

## DEFER (후속 tranche / step-3+)
- V1/V2(텍스트·음성)·도구·환경-앱·채널 FR = 해당 tranche 착수 시 도출(외부 의존 Old-Baseline 후).
- OS-core(SafetyPort e-stop·ClientSessionPort lease) FR = F3 후.
- 기억(naia-memory) FR = 미배선 → 통합 트랙.
- 대화 transcript: 음성 turn→agent 경유 기록(Phase2) · 멀티모달 잠재기억/파이프라인 tap(naia-memory) = DEFER(text Phase1 선행).
- botmadang(S65) = keep/reject 결정 후.

> 각 FR/NFR = P04(통합 테스트) 검증 대상. FR-F0~F3 착수 = Old-Baseline 측정(로컬·외부키X) 후 계약·테스트 구체화.

## 기능 요구사항 — UC-WIRE-V1 공통 채팅 계약 (#384 / naia-agent #89)

> 상태: Implemented. 계약 정본은 paired naia-agent의
> `docs/progress/99.dev-comm/UC-WIRE-V1-contract-2026-07-19.md`이며,
> Agent commit `364278f`와 이 Shell commit의 paired 검증 결과를 루트
> `[CONTRACT FROZEN v1]` 표식에 기록한다.

| ID | 셸 요구사항 | 검증 | 상태 |
|---|---|---|:---:|
| **FR-WIRE-SHELL-01** | 기존 텍스트 요청 형상을 유지하면서 attachment, channel, grounding, provider session, processing profile을 선택적으로 Agent 호출 경계까지 전달한다. | `src/test/uc-wire-v1.contract.test.ts`, `packages/shell/src/lib/__tests__/chat-service.test.ts` | Implemented |
| **FR-WIRE-SHELL-02** | grounding, image artifact, provider-session lifecycle, processing disclosure와 안정 오류 code를 손실 없이 UI 소비 형상으로 변환한다. | `src/test/uc-wire-v1.contract.test.ts`, Rust `wire_v1_*` tests | Implemented |
| **FR-WIRE-SHELL-03** | 표시 문구는 wire가 아니라 셸 i18n이 소유하며, 안정 오류 code 24종은 누락 없이 안전한 사용자 문구로 매핑한다. | `packages/shell/src/lib/__tests__/wire-errors.test.ts`, `chat-service.test.ts` | Implemented |
| **FR-WIRE-SHELL-05** | **답을 만들지 못한 턴은 답변이 아니라 복구 가능한 알림이다** (2026-09-07 #572). 안정 code 로 매핑되지 않는 legacy provider 오류(`provider error: invalid tool_call index`, `provider returned reasoning without a final answer`)를 답변 버블에 원문 그대로 쓰지 않는다. 그 자리는 사용자 말로 된 한 줄, 같은 입력을 다시 보내는 재시도 조작, 접힌 원문 상세로 그린다. 알림은 `role="alert"` 로 표시해 복구 표지 게이트가 그 자리를 셀 수 있게 한다. | `ChatArea.test.tsx` 원시 문자열 부재·재시도 재전송 계약 + `scripts/check-recovery-affordance.mjs` (재시도 조작을 지우면 붉어진다) | Implemented |
| **FR-WIRE-SHELL-04** | Rust proto 소비는 명시한 paired Agent proto만 사용하고, 경로 누락·unknown/UNSPECIFIED enum·오래된 proto를 fail-closed한다. paired commit, proto SHA-256, dirty 상태를 빌드 증거에 남긴다. | `src/test/uc-wire-v1-paired-proto.contract.test.ts`, Rust `wire_v1_*` tests | Implemented |

NFR: additive backward compatibility, secret/raw endpoint/raw evidence zero-transit,
bounded input/output, paired-proto reproducibility, unknown enum fail-closed,
stable-code-only wire, localized presentation.

## Discord setup/preflight policy (#388)

> Status: the isolated Windows Tauri WebDriver verifies both the visible native
> credential **cancellation** path and a live private-token authentication/discovery
> path. The latter reads an explicitly supplied E2E dotenv file only in the debug
> acceptance runtime; it does not create a DPAPI key or WebView token form. Binding
> save, Agent authority, Gateway receive/reconnect, and same-channel reply remain
> separate live acceptance gates.

| ID | Requirement | UC/Scenario | Verification | Status |
|---|---|---|---|:---:|
| **FR-DISCORD-SETUP-01** | Discord install URL policy uses only a canonical snowflake client id, `bot` scope, and minimum permissions/intents. A raw bot token must not cross WebView string IPC, UI persistence, or diagnostics. `discord_capture_bot_token` opens a native OS password prompt and returns only configured/error metadata. | UC-DISCORD-1A | Rust credential tests; `ConnectionsSettingsTab` no-argument contract; `e2e-tauri/specs/92-discord-secure-cancel.spec.ts` isolated native cancellation; `94-discord-live-auth.spec.ts` private-token live authentication/discovery with no DPAPI/WebView persistence | Native boundary and live authentication/discovery verified; binding/authority acceptance pending |
| **FR-DISCORD-SETUP-04** | The Connections page is a user-facing setup flow, not a runtime diagnostics console: it visibly explains **create/invite bot → native secure token input → test connection → choose allowed channels** before exposing channel bindings. It must state that the `Discord 연결` action opens the operating-system password window and never renders an inline token field. Runtime generations, stale bindings, and discovery uncertainty remain fail-closed but are shown only as troubleshooting detail. | UC-DISCORD-1 / 1A | component setup-flow contract; isolated native Tauri cancellation test; `94-discord-live-auth.spec.ts` live discovery | Native flow and live authentication/discovery verified; channel permission/authority acceptance pending |
| **FR-DISCORD-SETUP-05** | Connections and the globe inbox are one user journey. After a successful allow-list save, Connections offers a direct inbox handoff. The inbox classifies `not configured`, `configured but no allowed channels`, `allowed channels with no messages`, and retrieval failure without exposing raw runtime errors. It shows only records for saved bindings and never copies Discord content into private chat. | UC-DISCORD-1B / 2 | Connections/Channels component contracts; `93-discord-inbox-handoff` real Tauri E2E; provisioned-bot acceptance | Native setup/handoff verified; live bot acceptance pending |
| **FR-DISCORD-SETUP-02** | The visible Settings flow must classify native credential cancellation, token/storage failure, current runtime authority, message-content intent, incomplete discovery, and generation conflict using stable native facts. Unknown or incomplete discovery fails closed: it cannot save an allow-list or claim `연결됨`. | UC-DISCORD-1A | Rust status/discovery contracts; component, Playwright, and Tauri WebDriver Settings tests; `94-discord-live-auth.spec.ts` | Partial: native cancellation and live discovery verified; authority pending |
| **FR-DISCORD-SETUP-03** | `연결됨` is shown only when token presence, binding generation, runtime `ready`, and Agent authority agree. A stored token without that authority is `설정됨`; a reported runtime failure is an error, not a successful configuration. | UC-DISCORD-1A | `ConnectionsSettingsTab` status tests and native Tauri status-view test | Implementing E2E recovery |

## Steam Windows launch-readiness requirements (#314)

> **FR-INSTALL.1 산출물 정정(규범적, 2026-07-19):** Linux AppImage와 macOS app은
> 각각 raw `appimage/*.AppImage`, `macos/*.app` 산출물이 정확히 1개인지 archive 전에 검증한다.
> 업로드·무결성 검증 대상은 실행 권한과 app bundle 구조를 보존하는
> `appimage/*.AppImage.tar.gz`, `macos/*.app.tar.gz`이며, 기존 장문 행의 raw glob 표기보다
> 이 계약이 우선한다. NSIS/MSI/deb/rpm/DMG 계약은 기존 표기를 유지한다.

> **FR-INSTALL.2 정정(규범적, 2026-07-19):** 기존 장문 행 안의
> “`build.rs` 다운로드 SHA 무검증은 후속 이슈” 문장은 폐기한다. Vosk Windows/Linux 아카이브의
> 파일명·SHA256은 `platform-matrix.json`이 소유하며, `build.rs`는 압축 해제 전에 이를 검증한다.
> 캐시된 아카이브도 매번 기대 SHA로 다시 검증하고, 추출 디렉터리는 매 build-script 실행마다
> 삭제 후 검증된 아카이브에서 다시 만들며, 매트릭스가 선언한 런타임 파일만 번들에 복사한다.
> 검증은 `platform-matrix.test.ts` 계약과
> 3 OS clean-run installer CI가 담당한다.

| ID | Requirement | Scenario | Verification |
|---|---|---|---|
| **FR-STEAM.1** | `platform-matrix.json`의 `steamDepot`이 진입 파일, 필수/제외 파일, 디포 경로, SHA256 manifest 이름의 유일한 계약이다. | S-STEAM | `platform-matrix.test.ts` |
| **FR-STEAM.2** | Steam 디포는 NSIS 설치 위치가 없는 상태에서 실제 `naia-shell.exe`를 기동하고 agent handshake와 번들 Node 사용을 증명해야 한다. | S-STEAM | `build-installers.yml` Windows smoke |
| **FR-STEAM.3** | 디포 업로드물은 `uninstall.exe`를 포함하지 않고 모든 포함 파일의 SHA256 상대경로 manifest를 포함해야 한다. | S-STEAM | workflow contract test + uploaded artifact |

Steamworks 포털 설정·SteamPipe 자격증명·스토어 심사 제출은 #314 운영 범위이며, 이 저장소의 비밀값으로 하드코딩하지 않는다.

## Discord 채널 에이전트 요구사항 (신규 기능, 2026-07-20)

### 제품 목적

나이아는 사용자가 Discord에서 만든 봇을 사용자의 서버에 초대한 뒤, 허용한 채널에서 다른 참여자와 대화할 수 있어야 한다. 이는 Shell 안의 Discord DM 열람 기능이 아니라, 여러 Discord 채널에서 나이아가 활동하는 채널 에이전트 기능이다.

현재 `ChannelsTab`과 `discord-relay`는 단일 DM 채널을 전제로 하며 REST 폴링에 의존한다. 이 구현은 본 요구의 기준 구현이 아니며, 아래 요구를 만족할 때까지 미완성으로 취급한다.

### 사용자 흐름

1. 사용자가 나이아에게 Discord 연결 방법을 물으면, 나이아는 Discord Developer Portal에서 봇을 만들고 서버에 초대하는 과정을 이해하기 쉬운 말로 설명한다.
2. 사용자는 설정의 **연결 → Discord**에서 봇 연결 상태를 확인하고, 필요한 보안 정보는 채팅이 아닌 전용 보안 입력 흐름으로 제공한다.
3. 사용자가 봇을 초대한 서버의 채널 중 활동을 허용할 채널을 선택한다. 허용하지 않은 채널에서는 나이아가 읽거나 응답하지 않는다.
4. 지구본 버튼은 연결된 채널의 대화함을 연다. 특별히 채널을 선택하지 않았으면 가장 최근에 활동한 채널을 연다.
5. 나이아는 선택·허용된 채널에서 다른 참여자의 메시지를 실시간으로 받고, 채널별 맥락을 지켜 대화한다.

### 기능 요구사항

| ID | 요구사항 | 검증 기준 |
|---|---|---|
| **FR-DISCORD.1** | 설정 탭에 `프로파일 · 두뇌 · 음성 · 아바타 · 페르소나 · 기억 · 지식 · 스킬 · 연결 · 일반` 순서의 **연결** 항목을 제공한다. 연결 항목은 Discord 연결 상태, 연결된 봇, 서버·채널 권한 상태, 문제 해결 진입점을 보여 준다. | 설정 탭 UI 테스트에서 연결 항목의 위치와 상태 표시를 확인한다. |
| **FR-DISCORD.2** | 사용자가 채팅에서 Discord 연결 의도를 표현하면 나이아는 봇 생성, 서버 초대, 채널 권한 부여의 목적과 순서를 설명하고 연결 화면으로 안내한다. 비밀 값이나 봇 토큰을 대화 본문으로 요청하거나 표시하지 않는다. | 채팅 의도 처리 테스트에서 안내와 연결 화면 진입을 확인하고, 메시지·프롬프트·로그에 토큰이 없음을 확인한다. |
| **FR-DISCORD.3** | Discord 봇 자격 증명은 운영체제 보안 저장소 또는 동등한 비밀 저장소에만 보관한다. 일반 설정 파일, agent 요청, 대화 기록, 진단 로그, UI 상태에는 원문을 저장하거나 전달하지 않는다. | 비밀 저장·재시작·로그 검사와 agent 요청 직렬화 검사로 확인한다. |
| **FR-DISCORD.4** | 연결 후 나이아는 봇이 실제로 접근 가능한 서버와 채널만 발견해 표시한다. 사용자가 명시적으로 허용한 서버·채널만 활동 대상으로 저장하며, 권한 부족·초대 취소·채널 삭제 상태를 정직하게 표시한다. | 서버·채널 발견, 허용 목록 저장, 권한 상실·삭제 오류 시나리오를 검증한다. |
| **FR-DISCORD.5** | 나이아는 허용 채널의 새 메시지를 Discord Gateway 기반의 지속 연결로 수신한다. 주기적 REST 폴링은 실시간 수신의 주 경로로 사용하지 않는다. 연결 끊김 뒤에는 중복 처리 없이 재접속하고, Shell 재시작은 인증된 정상 종료 요청으로 이미 수락한 메시지를 bounded drain한 뒤 실제 자식 종료를 확인한다. timeout 때만 강제 종료하며 Agent는 미완료 예약을 durable partial로 남긴다. 복구 불가 상태는 사용자에게 보인다. | Gateway 이벤트 수신, 재접속, 중복 이벤트, 권한·네트워크 오류, 정상 종료→실제 exit→강제 종료 fallback 순서 계약 테스트와 실제 Discord E2E로 확인한다. |
| **FR-DISCORD.6** | 나이아의 응답은 원래 메시지가 속한 같은 Discord 채널로 전송한다. 채널별 대화 맥락·마지막 읽은 메시지·응답 상태는 서로 섞이지 않는다. | 두 채널의 메시지를 교차 입력해도 각 응답과 맥락이 해당 채널에만 남는지 검증한다. |
| **FR-DISCORD.7** | 나이아는 허용 채널에서 다른 참여자와 대화할 수 있다. 언제 응답할지는 연결 설정에서 정한 참여 규칙(예: 호출에만 응답, 모든 메시지에 응답, 일시 중지)을 따르며, 규칙이 없거나 채널이 허용되지 않았으면 응답하지 않는다. | 참여 규칙별 메시지 처리·무응답·일시 중지·재개 시나리오를 검증한다. |
| **FR-DISCORD.8** | 지구본 버튼의 대화함은 연결된 Discord 채널 목록과 선택된 채널의 대화를 제공한다. 좁은 Shell에서는 한 번에 목록 또는 대화 중 하나만 보여 주고, 대화 헤더의 뒤로 가기로 목록으로 돌아간다. 데스크톱 폭에서는 목록과 대화를 함께 보여 줄 수 있다. | 좁은 폭과 넓은 폭 UI E2E에서 목록·선택·뒤로 가기·레이아웃 전환을 검증한다. |
| **FR-DISCORD.9** | 채널을 명시적으로 선택하지 않았을 때 지구본 대화함은 가장 최근 활동한 허용 채널을 연다. 최근 채널이 없으면 채널 목록과 연결 안내를 보여 준다. 사용자가 마지막으로 열었던 채널은 다음 Shell 시작 때도 우선한다. | 최근 활동 채널, 마지막 열람 채널, 비어 있는 목록·재시작 시나리오를 검증한다. |
| **FR-DISCORD.10** | 채널 목록은 채널 이름, 서버 구분, 최근 메시지 미리보기, 마지막 활동 시각, 읽지 않은 메시지 수를 좁은 화면에서도 읽기 쉽게 보여 준다. 카카오톡과 같은 익숙한 대화함 원칙을 따르되, 특정 서비스의 화면을 복제하지 않는다. | 긴 이름, 많은 채널, 읽지 않음, 최근 메시지 없음, 키보드·스크린리더 탐색을 UI 테스트로 검증한다. |

### 비기능 요구사항과 경계

- **권한 우선:** 서버·채널 허용 목록과 Discord 권한이 모두 충족될 때만 메시지를 수신·응답한다. 기본값은 활동하지 않음이다.
- **실시간성:** 수신 지연·재시도·연결 상태를 관측할 수 있어야 하며, 폴링 주기에 의존해 정상 동작을 주장하지 않는다.
- **신뢰성:** Gateway 재연결, Discord rate limit, 중복 이벤트, 순서가 바뀐 이벤트, 나이아 재시작을 처리해 같은 메시지에 중복 응답하지 않는다.
- **프라이버시:** 한 Discord 채널의 메시지·대화 맥락·메타데이터를 다른 Discord 채널, Shell 개인 대화, 다른 서비스로 섞어 보내지 않는다.
- **범위 제외:** 이 요구사항은 Discord 봇의 생성·연결·수신·응답·대화함 UX를 정의한다. 다른 메신저 지원, Discord 서버 관리 자동화, 사용자 동의 없는 채널 접근은 포함하지 않는다.

### 수락 시나리오

- 가족 채널처럼 이미 봇이 초대된 서버에서, 사용자가 해당 채널을 허용하면 나이아가 새 메시지를 실시간 수신하고 같은 채널에 한 번만 응답한다.
- 같은 봇이 여러 채널에 초대된 경우, 지구본을 열면 최근 채널이 먼저 보이고 목록에서 다른 채널을 고르면 그 채널의 대화만 보인다.
- 좁은 창에서 채널을 고르면 목록은 대화 화면으로 전환되고, 뒤로 가기를 누르면 원래 목록으로 돌아온다.
- 봇 토큰이 없거나 만료됐을 때는 연결 화면에서 복구 방법을 설명하고, 채널 메시지·로그·agent 요청 어디에도 토큰 원문이 나타나지 않는다.

## Codex·LLM 역할 분리 요구사항 (2026-07-21)

| ID | 요구사항 | 검증 기준 |
|---|---|---|
| **FR-LLM-ROLE.1** | 설정에서 Codex를 API key 없는 local-login provider로 선택할 수 있다. | provider option과 keyless chat config 계약 |
| **FR-LLM-ROLE.2** | main/sub/memory 역할의 provider·model·credentialRef를 독립 저장하고 복원한다. sub와 memory는 main 상속을 제공하고, 역할에서 지원하지 않는 provider의 직접 선택을 막는다. **0.2.5 갱신:** 옛 `memoryLlm*`만 있는 경우의 작은 역할 상속과 두 역할이 모두 빈 기억 경로에는 [새 해석 규칙](#기존-기억-설정과의-관계)이 우선한다. | role config roundtrip + SettingsTab + native Tauri 설정 E2E; `UT-SM-02`, `IT-SM-08~12` |
| **FR-LLM-ROLE.3** | dev/stage/Tauri build는 동일한 정확한 Agent commit과 proto SHA를 강제하며 임의 sibling checkout을 사용하지 않는다. | paired contract와 dirty/wrong-commit negative test |

- **NFR-LLM-ROLE-secret**: Codex 로그인 파일이나 토큰을 Shell 설정·wire·로그로 복사하지 않는다.
- **NFR-LLM-ROLE-pairing**: Agent 기능 변경 뒤 Shell pin을 새 정확한 commit으로 갱신하기 전에는 빌드가 실패해야 한다.

## 전주대 강의 Codex 준비 상태 요구사항 (2026-07-21)

| ID | 요구사항 | 검증 기준 |
|---|---|---|
| **FR-COURSE-CODEX.1** | 사용자가 설정의 두뇌에서 Codex를 main provider로 선택했을 때, Shell은 `Codex 연결 확인`으로 해당 PC의 Codex CLI 설치와 로그인 상태를 확인하고 `준비됨`·`설치 필요`·`로그인 필요`·`확인 실패`을 구분해 표시한다. | Rust 명령 계약 테스트에서 Windows와 비-Windows 실행 경로·상태 분류를 확인하고, Settings 단위 테스트에서 상태 표시와 재시도를 확인한다. 로그인된 실제 Shell은 `e2e-tauri/specs/96-codex-readiness.spec.ts`에서 `준비됨`까지 검증한다. |
| **FR-COURSE-CODEX.2** | Codex 준비 확인은 인증 토큰·계정 식별자·CLI 출력 원문을 UI·설정·agent 요청·로그에 저장하거나 표시하지 않으며, provider·모델·워크스페이스 설정을 변경하지 않는다. | 실패 상태 단위 테스트와 IPC 결과 직렬화 검사에서 안전한 상태 코드만 노출되는지 확인한다. |
| **FR-COURSE-CODEX.3** | Codex가 아닌 provider를 선택하면 Codex 준비 확인 UI를 노출하지 않는다. Codex 선택으로 돌아오면 사용자가 명시적으로 다시 확인할 수 있다. | Settings FE 테스트에서 provider 전환과 재시도 동작을 확인한다. |

## Skills tab CLI detection (#605 / epic #589 L6)

| ID | Requirement | Verification |
|----|-------------|--------------|
| **FR-SKILLS-CLI.1** | Skills tab shows only two groups: detected coding CLI checkboxes (installed only) and shell gesture toggles (YouTube / Radio DJ). Agent tool lists and `skill_skill_manager` gateway install UI are removed. | SkillsTab vitest + e2e-tauri 14/19/28/59 |
| **FR-SKILLS-CLI.2** | Shell Rust `cli_detect` reads durable CLI descriptors (Claude·Codex·Grok; Gemini CLI/OpenCode excluded per D6). Detection uses OS-specific executable candidates, exit codes/structured output, per-check timeouts, and Claude JSON readiness — not English install-string matching. Results persist in config and refresh on app start and Skills tab enter. | `cli_detect` cargo unit tests + Settings/Skills readiness checks |
| **FR-SKILLS-CLI.3** | Enabled CLI names are passed to the agent on chat turns (`enabledClis`). Agent workspace-context one-liner consumption is paired naia-agent follow-up. | chat-service / shell-compat field wiring |

## Grok 구독 CLI provider (2026-09-02, #529)

| ID | 요구사항 | 검증 기준 |
|---|---|---|
| **FR-GROK.1** | 설정에서 Grok를 API key 없는 local-login provider로 선택할 수 있다. 기본 모델은 `grok-4.6`이다. 기존 `xai` API-key provider는 유지한다. | registry·Settings 단위 테스트 |
| **FR-GROK.2** | 사용자가 두뇌에서 Grok를 선택하면 Shell은 설치와 로그인만 확인하고 `준비됨`·`설치 필요`·`로그인 필요`·`확인 실패`를 구분해 표시한다. | Rust 분류 테스트, Settings 단위 테스트, Playwright `e2e/grok-readiness.spec.ts`. 로그인된 실제 Shell은 `e2e-tauri/specs/96-grok-readiness.spec.ts` |
| **FR-GROK.3** | Grok 준비 확인은 인증 토큰·계정 식별자·CLI 출력 원문을 UI·설정·agent 요청·로그에 저장하거나 표시하지 않는다. | Settings IPC 결과 직렬화 검사 |
| **FR-GROK.4** | 게이트웨이 카탈로그 prefix `grok:`는 계속 `xai`(API)로 묶고, 로컬 구독 provider id `grok`와 섞지 않는다. | Settings 카탈로그 alias 유지 |

## Codex 코딩 작업자 요구사항 (2026-07-22)

| ID | Requirement | Verification |
|---|---|---|
| **FR-CODEX-WORKER.6** | Jeonju course mode is explicit and leaves the default isolated worktree behavior unchanged. The form changes its workspace-root label and explains the direct-course boundary when that mode is selected. Shell preflights the selected Git root, clean working tree, and remote before asking Agent for selected-workspace execution. | Shell UI/adapter contract and native preflight contract; normal workers remain `ISOLATED_WORKTREE`. |
| **FR-CODEX-WORKER.7** | The course file boundary is fixed in Rust IPC to `index.html` and `hero.svg`. WebView, LLM, Discord, and task text cannot provide or modify allowed files. Shell displays Agent's verification summary. | typed Tauri invoke contract, selected-workspace Agent contract, and Tauri E2E with an isolated course fixture. |
| **FR-CODEX-WORKER.8** | On course preflight or verification failure Shell creates no success state, gives a safe folder-readiness message, and preserves student changes for review. | rejection unit/adapter test and paired Agent failure contract. |
| **FR-CODEX-WORKER.9** | Shell distinguishes the Naia ADK control root from Codex's execution-target Git root. The visible default is the current ADK root; project work selects a Git root below it, while direct ADK-root work remains an explicit target choice. Agent accepts selected-workspace course execution only at that root or a descendant, and starts Codex in the selected target rather than broadening write authority to the control root. | Shell component + native Tauri guidance E2E; Agent selected-workspace containment contract; course E2E fixture under `workspace/projects/`. |
| **FR-CODEX-WORKER.10** | In course mode the selected brain is a read-only proposal producer. It returns a versioned complete-file proposal only; Naia validates, applies, and verifies it. The authority contract is provider-neutral, so a Naia-account model or another compatible provider can replace Codex without obtaining direct workspace-write authority. | Agent proposal parser/apply/verify contracts; Shell course-mode explanation and native Tauri acceptance. |
| **FR-CODEX-WORKER.11** | Before Agent startup, Shell can persist one trusted Jeonju Discord course target at the active ADK control root. The dedicated `naia-settings/jeonju-discord-course.json` document is schema-versioned and contains a canonical clean Git root plus exactly `index.html` and `hero.svg`. Rust, not WebView input, fixes the file list and rejects a target outside the control root. | Shell target parser/UI contract, Rust schema and containment contracts, and native Jeonju course fixture. |
| **FR-CODEX-WORKER.12** | Discord message text, task text, and model output cannot create, replace, or widen a trusted course target. Only the explicit Shell action may write it; a failed update leaves the last valid target unchanged. | invoke contract rejects caller-supplied file lists and invalid paths; negative UI and Rust tests. |
| **FR-CODEX-WORKER.13** | A Jeonju course worker may start only after the visible saved course target exactly matches the entered execution-target Git root. Shell repeats that target-to-workspace comparison at its native start boundary; WebView state alone is not authority. Every selected-workspace card shows a user-facing Naia course report: queued/running/cancelling status, verified result or explicit lack of verification, preserved-failure/cancellation guidance, and the student's next action. Its `수업 파일 열기` action opens the first fixed course file in the Shell editor so the report leads directly to student inspection. Shell must not imply that an unverified or cancelled job succeeded. | `CodingWorkersApp` component contracts for blank/mismatched target gating, state reports, and file-open action; native target-match unit contract; `97-course-worker-guidance` native Shell E2E for the blocked start; `91-jeonju-course-worker` native Shell E2E for the completed report, editor handoff, and verified two-file result. |

| ID | 요구사항 | 검증 기준 |
|---|---|---|
| **FR-CODEX-WORKER.1** | Shell은 Coding Workers 앱에서 `codex` provider, 절대 worktree 경로, 비어 있지 않은 작업 설명을 받아 worker adapter에 생성 요청할 수 있다. adapter가 없거나 실패하면 성공 상태를 만들지 않는다. | adapter fake 계약과 UI 테스트에서 생성 성공은 반환된 worker에만 한정되고 unavailable adapter는 오류·빈 목록으로 남는지 확인한다. |
| **FR-CODEX-WORKER.2** | worker는 안정적 ID, provider, worktree, task, 상태, 마지막 갱신 시각, 선택적 checkpoint ID를 가진다. 상태는 `queued`, `running`, `cancelling`, `cancelled`, `completed`, `failed`만 허용한다. | 도메인 검증 및 상태 렌더링 테스트. |
| **FR-CODEX-WORKER.3** | `queued`·`running`·`cancelling` worker가 점유한 worktree에는 새 worker를 요청하지 않고 충돌 이유를 표시한다. 병렬 작업은 서로 다른 격리 worktree에서만 시작한다. | same-worktree negative UI 테스트. |
| **FR-CODEX-WORKER.4** | 취소와 재개는 각각 worker adapter의 대상 ID 요청으로만 수행한다. 재개는 checkpoint ID가 있는 `cancelled` 또는 `failed` worker에만 가능하며, PTY kill 또는 새 shell 생성은 재개가 아니다. | cancel/resume adapter 호출 및 checkpoint negative 테스트. |
| **FR-CODEX-WORKER.5** | Shell은 원본 adapter 오류, Codex 로그인 토큰, 계정 식별자, CLI 출력 원문을 worker UI·로그·persistent config에 노출하지 않는다. | unavailable/error sanitization 테스트. |
| **FR-CODEX-WORKER.6** | Coding Workers는 제어 루트·실행 대상·고정된 수업 파일 경계와 수업 대상의 저장/적용 시점을 구분해 표시한다. 수업 대상 저장 후에는 다음 Agent 시작 시 적용됨을 명시하며, 현재 Agent가 즉시 다시 읽었다고 표시하지 않는다. | 컴포넌트·Playwright·native Tauri 테스트에서 저장 전/후 상태와 `다음 Agent 시작` 안내를 검증한다. |
| **FR-CODEX-WORKER.7** | Coding Workers는 빈 목록, 요청 중, 성공, 실패, 취소 가능, 재개 가능 상태를 사용자 행동 중심으로 표시한다. 원시 상태값·원문 adapter 오류·원문 ISO 시각만으로 상태를 전달하지 않으며, mutation 요청은 진행 중 중복 전송하지 않는다. | 상태 배지/시간/빈 상태/중복 차단/안전한 오류 맥락에 대한 컴포넌트 및 UI E2E 테스트. |
| **NFR-VISUAL-UX-GATE.1** | Shell의 기능 UI 변경은 P02에서 기본·빈 목록·진행·성공·오류·좁은 폭 상태를 명시하고, P04에서 컴포넌트·Playwright와 해당 시 native Tauri Shell로 시각·접근성·복구 행동을 검증해야 한다. 기능 계약만으로 P05 완료를 선언할 수 없다. | `verify-visual-ux` 결과와 변경 기능의 UI E2E 증거가 모두 PASS여야 한다. |

- **NFR-CODEX-WORKER-contract**: Agent gRPC schema가 확정되기 전에는 Shell adapter가 worker lifecycle의 성공을 반환하거나 PTY를 worker로 위장하지 않는다.

## Cascade standalone install-plan requirements (2026-07-22)

| ID | Requirement | Verification |
|---|---|---|
| **FR-CASCADE.2** | Shell owns the 4060 cascade installation-plan status. Each of `loader`, `python-runtime`, `cascade-service-bundle`, `ditto-engine`, `voxcpm2-model`, and `reference-voices` supplies `complete|waiting|blocked`, 0–100 progress, `install|download|verify`, retryability, and a failure reason. | Rust pure-plan contract tests and SettingsTab IPC rendering test. |
| **FR-CASCADE.3** | `ready=true` only when all install steps are complete and the Shell-owned :8910 façade reports every requested TTS/avatar service healthy. Prerequisites without a started service are `ready-to-start`, not ready. | Rust live-status classification tests. |
| **FR-CASCADE.4** | Querying install status is read-only: no model download, service spawn, or user-file mutation. A profile warm with `canStart=false` must not call `start_cascade`. Missing package metadata must be reported as unavailable, never as an active download. | SettingsTab negative invocation test plus command contract review. |

## Three-tier LLM profiles (Pi-only execution)

| ID | Requirement | Verification |
|---|---|---|
| **FR-LLM-ROLE.4** | Shell persists `expert`, `main`, and `sub` profile selections independently; each can explicitly select a compatible Codex or Claude model or inherit another role. | role roundtrip and role-editor tests |
| **FR-LLM-ROLE.5** | Memory remains orthogonal to the three development tiers and may inherit one without becoming a development tier. | resolver contract |
| **FR-LLM-ROLE.6** | Shell-to-Agent development delegation uses only Agent-managed Pi. OpenCode is not exposed, called, installed, or a fallback in this route. | Agent Pi role factory and negative OpenCode assertions |

## Naia model comparison requirements (#407, 2026-08-02)

| ID | Requirement | Verification |
|---|---|---|
| **FR-NAIA-AZURE.7** | The Naia model picker defaults to price order and does not expose a registry/default-order option. Price order uses the documented general-chat estimate `3 * uncached input price + output price`; unknown prices sort last and ties remain stable. | registry unit + Settings component + Playwright |
| **FR-NAIA-AZURE.8** | Models marked `comingSoon`, omitted from a successfully loaded catalog, or otherwise non-live are absent from the selectable model list. A stale saved unavailable model is replaced and persisted as a usable route; later sort changes do not silently change a valid selection. | metadata/filter unit + Settings component |
| **FR-NAIA-AZURE.9** | Performance order uses a dated, source-documented general-chat recommendation based on official Azure Foundry and model-provider evidence. It must not present incomparable vendor benchmarks as a single measured score. | recommendation-order unit + source comments |
| **FR-NAIA-AZURE.10** | Cache prices do not affect the default sort because model support and the user's hit rate vary. The UI continues to show separate input/output customer prices; cache-aware billing claims require verified any-llm usage and charging evidence. | pricing contract + any-llm audit |

### Pricing and cache evidence (2026-08-02)

- Naia production routes GPT-5.6 Luna through Azure. The live customer prices
  are input `$1.10`, output `$6.60`, cache read `$0.11`, and cache write
  `$1.375` per million tokens. These are Azure prices plus the existing 10%
  service margin.
- OpenAI's direct API separately lists Luna at input `$0.20`, output `$1.20`,
  and cached input `$0.02`. That 80% reduction must not be substituted for the
  Azure-backed Naia route until Azure billing or the Naia upstream route changes.
- any-llm commit `6abb91d` preserves GPT-5.6 Sol/Luna cache keys, trailing
  streaming usage, cache-read and cache-write token partitions, DB usage, credit
  charging, and `/v1/pricing` cache fields. Grok, DeepSeek, Gemini, and Claude do
  not yet share that full end-to-end prompt-cache contract.
- DeepSeek V4 Flash exists in DeepSeek and Azure Foundry catalogs, but the Naia
  production `/v1/models` and `/v1/pricing` endpoints do not expose a live route
  or customer price. Shell therefore does not offer a non-working option.

## Radio DJ durability and settings ownership (#414, 2026-08-02)

| ID | Requirement | Status | Verification |
|---|---|---|---|
| **FR-BGM.8** | Shell refreshes the semantic `skill_youtube_bgm` descriptor before each chat turn. Delivery failure is observable and never logged as successful registration. | Done | `chat-service` unit and BGM Playwright outbound ordering |
| **FR-BGM.9** | YouTube playback in the Tauri WebView supplies an origin referrer, creates a fresh iframe attempt even for the same video ID, and exposes success only after an observed `playing` event. | Done | component/Playwright request and playback-state tests plus native Radio E2E |
| **FR-BGM.10** | Radio-owned search avoids the currently selected video when another result exists. An exited owned BGM sidecar restarts on demand, while auxiliary-window destruction does not stop the main runtime. | Done | BGM unit tests, Rust lifecycle tests, native health/playback acceptance |
| **FR-BGM.11** | Radio-owned `status` returns bounded Shell-owned recent/favorite context, and every Agent activity play carries semantic `mode=radio_dj`. On observed `ended`, Agent speaks a short transition before a fresh dynamic search; Shell filters current/recent normalized duplicates and success remains gated by correlated observed `playing`. | Done | Shell BGM unit/Playwright plus paired Agent DJ-GRPC/DJ-08 contracts |
| **FR-BGM.12** | 재생 중인 YouTube BGM의 재생 버튼은 bridge listening handshake 뒤 `pauseVideo`를 보내고, iframe 상태 이벤트가 늦거나 누락돼도 UI를 즉시 paused로 전환한다. | Pending verification | BgmPlayer 컴포넌트 + Playwright |

## BGM orphan port recovery (#517, 2026-08-31)

| ID | Requirement | Status | Verification |
|---|---|---|---|
| **FR-BGM.13** | Spawn 직전 셸은 대상 BGM 포트의 점유자를 확인한다. 점유자 command line에 `bgm-server-bin.js`가 있으면 종료 후 포트 해제를 확인하고 spawn한다. 없으면 종료하지 않고 점유 사실을 로그에 남긴다. 판정은 포트 소유자 기준(전역 cmdline 매칭 금지 — dev 격리 인스턴스 오살 방지). | Done | Rust reclaim 단위(주입 프로브 3분기) + Windows 실프로세스 통합 테스트 |
| **FR-BGM.14** | sidecar는 `EADDRINUSE`에서 재시도 없이 즉시 exit(1)한다. 실패한 채 살아남아 낡은 nonce로 포트를 승계하는 좀비를 만들지 않는다. | Done | vitest: 점유 포트에서 `startYoutubeServer()` → exit(1) 호출·재시도 타이머 부재 |
| **FR-BGM.15** | 셸 teardown은 `state.bgm_server`가 비어 있어도 PID 파일에 살아 있는 sidecar가 있으면 component 검증 후 종료하고 나서 파일을 제거한다. 기록만 삭제해 고아를 추적 불가로 만들지 않는다. | Done | Rust teardown 헬퍼 단위 + FR-BGM.13 백스톱이 최종 방어선 |
| **FR-BGM.16** | 선호 포트(운영 18791 / dev 18891)가 남의 프로세스에 점유되면 빈 포트를 골라 sidecar를 띄우고 실제 포트를 UI에 알린다. 기동에 실패하면 조용히 BGM 없이 진행하지 않고 사용자에게 실패를 보여 준다. | In review | Rust allocate 단위 + bgm-sidecar-url + ChatArea 배너 |
| **FR-BGM.17** | play 도구는 iframe이 **playing**(또는 실제 error/ended)으로 관측될 때까지 기다린다. `loading`만으로는 확인이 아니다. 확인되면 currentTrack을 주고 제목을 말해도 된다고 지시한다. 도구 JSON은 사용자 채팅 본문에 보이지 않는다. | In review | bgm-skill waitForAck 단위 + visible-chat-text 단위 |
| **FR-BGM.18** | AI next/prev는 UI 버튼과 같은 최신 플레이리스트 경로를 쓴다. 유튜브·로컬 혼합 목록에서 로컬 파일을 건너뛰지 않고, 로컬이 실제로 재생되면 status/next 결과가 playing+제목이 된다. Tauri WebView가 YouTube postMessage `source`를 null로 줘도 playing/infoDelivery는 관측한다. 떨어져 나간 프레임의 null-source error/ended는 다음 곡을 덮어쓰지 않는다. | In review | BgmPlayer 로컬 next·null-source 단위 + decideIframeMessageSource 단위 |
| **FR-BGM.19** | 셸의 프로세스 소유 기록 판정에서 이미 종료된 프로세스는 살아 있는 신원을 갖지 않는다. Windows에서 종료된 셸의 프로세스 객체가 다른 핸들로 남아 생성 시각이 기록과 같아도 소유자를 살아 있다고 보지 않으며, 새 셸은 그 BGM 기록을 교체하고 새 sidecar를 채택한다. 종료 코드를 읽지 못하는 소유자와 실제로 살아 있는 다른 셸의 기록은 보호한다 (#684). | Done | windows.rs `process_identity_tests` + lib.rs `exited_owner_with_open_handle_is_not_live`(실 Windows 프로세스) |
| **FR-BGM.20** | sidecar는 루프백 두 주소(`127.0.0.1`, `::1`)에서만 받는다. 모든 인터페이스에서 받아 Windows 첫 실행에 방화벽 창을 띄우거나 같은 네트워크의 기기에 인증 없는 서버를 열지 않는다. IPv6가 꺼진 기계에서 `::1`을 못 열면 IPv4 루프백만으로 계속하고, `127.0.0.1`의 `EADDRINUSE`는 FR-BGM.14대로 치명이다 (#716). | Done | vitest `src/test/bgm-sidecar-loopback.contract.test.ts`: 127.0.0.1·::1 도달, LAN 주소 거부, 점유 포트 치명 오류 |

## Onboarding appearance and voice ownership (2026-08-06)

| ID | 요구사항 | 검증 기준 |
|---|---|---|
| **FR-ONBOARD.1** | 사용자 이름 입력은 특정 개인 이름을 placeholder로 노출하지 않는다. | OnboardingWizard 컴포넌트 |
| **FR-ONBOARD.2** | 외모 선택은 설치된 VRM과 NVA를 함께 제공하며 NVA는 GPU/VRAM 프로파일과 독립적으로 저장한다. | 컴포넌트 저장 계약 + Playwright |
| **FR-ONBOARD.3** | 비디오 배경 카드는 실제 영상 프레임을 이미지로 캡처해 표시하고, 캡처할 수 없으면 정적인 video 프레임으로 복구한다. 재생 기호만 표시하지 않는다. | 컴포넌트 + Playwright 스크린샷 |
| **FR-ONBOARD.4** | GPU 감지는 로컬/레퍼런스 음성을 음성 설정에서 선택할 수 있다는 안내만 제공한다. 온보딩은 로컬 프로파일을 자동 저장하거나 음성 서버를 시작하지 않는다. | GPU 감지 컴포넌트 + 저장 설정 회귀 |
| **FR-SETTINGS.12** | `Settings > Skills > Youtube Radio DJ` is the sole owner of Radio DJ proactive policy. General renders no duplicate profile, weather consent, coordinates, or DJ fields. | Done | Settings component and Playwright ownership assertions |
| **FR-SETTINGS.13** | Weather-location consent and coordinates survive semantically equivalent parent rerenders and persist after Save/reload. No location is transmitted unless consent is enabled. | Done | component rerender regression and Playwright persistence test |

## VRM avatar expression compatibility (2026-08-13)

| ID | 요구사항 | 검증 기준 |
|---|---|---|
| **FR-AVATAR.1** ([#422](https://github.com/nextain/naia-shell/issues/422), REQ-002) | TTS 재생 중 3D VRM 아바타는 VRM 1.0 `aa/ih/ou/ee/oh`와 VRM 0.0 `a/i/u/e/o`를 모두 인식해 다섯 입모양을 순환한다. 연속형 표정은 부드럽게 전환하고, 텍스처 전환형 `isBinary` 표정은 한 번에 하나만 활성화하며, 발화 종료·중단 시 모든 입모양을 즉시 0으로 복귀시킨다. 이는 발화 상태 기반 시뮬레이션이며 실제 오디오 음소 분석으로 위장하지 않는다. 모델이 커스텀 `think` 표정을 제공하면 이를 우선 사용하고, 없는 모델만 neutral로 대체한다. | `mouth.test.ts` binary/continuous/VRM 0.0 5모음·one-hot·정지 회귀, `expression.test.ts` custom think·neutral fallback |
| **FR-AVATAR.2** ([#423](https://github.com/nextain/naia-shell/issues/423), REQ-002) | 일반 채팅과 실시간 음성 요청은 응답 대기 중 `think` 표정을 사용한다. 구조화된 emotion tag 또는 voice server `emotion.updated`가 도착하면 해당 감정이 우선하며, agent 응답 스트림이 먼저 끝나더라도 합성·큐·브라우저/NVA 음성 재생이 끝날 때까지 유지한다. 마지막 재생 종료, 취소, interrupt, 오류에서는 neutral로 복귀한다. 아바타가 상태 변경 뒤 로드되어도 현재 표정과 발화 상태를 즉시 동기화한다. 납품 VRM에 내장 전신 clip이 없으므로 별도 VRMA가 없는 감정 동작을 임의 참조하지 않는다. | `ChatArea.test.tsx` think→emotion→playback-end/interrupt lifecycle, `pipeline-voice.spec.ts` 실제 음성 경로, `AvatarCanvas.tsx` load-time state sync |
| **FR-AVATAR.3** | VRM/WebGL renderer 초기화 예외가 빈 캔버스나 Shell crash로 끝나지 않는다. 아바타 영역은 기존 현지화 오류 안내를 표시하고 준비 완료 상태를 거짓으로 표시하지 않아야 한다. renderer가 일부 생성된 뒤 설정이 실패하면 가능한 자원을 정리한다. 사용자가 다른 아바타를 선택해 `modelPath`를 바꾸면 초기화를 다시 시도하며, chat/settings는 계속 사용할 수 있어야 한다. | `AvatarCanvas.test.tsx` WebGL constructor/pixel-ratio exception·visible error·partial dispose·`modelPath` reinitialization regression + avatar scenario targeted coverage |

## Settings persistence and runtime reload (#415, 2026-08-03)

| ID | Requirement | Status | Verification |
|---|---|---|---|
| **FR-CONFIG-SOT.7** | `config.json` and `ui-config.json` are the workspace sources of truth. Derived agent environment aliases are regenerated only at the write boundary and never hydrate into AppConfig/localStorage. | Implemented | config merge/write unit plus cache-clear restart E2E |
| **FR-LLM-ROLE.7** | **0.2.5 호환 예외로 갱신:** 구조화된 `llmRoles`와 명시된 `subLlm*`의 각 역할 우선순위는 유지한다. 옛 설정에서 작은 모델 역할과 `subLlm*`가 비고 `memoryLlm*`만 있으면 보조 역할도 그 기억 설정을 이어받는다. 기억 설정은 그대로 보존하며 사용자가 작은 모델을 따로 정하면 두 역할은 각 선택을 쓴다. 옛 필드가 두 역할에 쓰일 수 없다는 기존 문구는 이 예외에 한해 대체한다. [해석과 시험](#기존-기억-설정과의-관계). | 갱신 목표; 구현 소급 대조 필요 | `UT-SM-02`, `IT-SM-11·12` |
| **FR-SETTINGS.14** | Every credential removed from workspace JSON is stored in the OS-backed secure store, restored after restart, and omitted from config, UI config, logs, and agent messages except the dedicated credential channel. | Implemented | secure-store unit and native restart test |
| **FR-SETTINGS.15** | A visible successful save means config, UI config, derived manifest, and synchronous Agent reload acknowledgement have completed in order. With no running Agent, the next `SetWorkspace` applies the persisted files; a running Agent's memory reload failure is returned to the settings UI instead of being swallowed. | Implemented | ordered write unit, Rust RPC compile, Agent #106 reload integration |
| **FR-SETTINGS.16** | Settings lists each `config.allowedTools` name and can revoke one item or clear the list. The count-only label is not sufficient. | Done | `config.test.ts` + `SettingsTab.test.tsx` (#647) |
| **FR-SETTINGS.17** | Open Log may open the instance log directory for both `~/.naia` and `~/.naia-dev` (same instance-home helper as `tauri:dev` NAIA_HOME). The opener scope includes the directory itself and its files. Failure is shown in the settings UI. | Done | `instance-home.test.mjs` + `SettingsTab.test.tsx` (#646) |
| **FR-SETTINGS.18** | Resetting the naia-adk path relaunches only when native relaunch can restart the app (packaged). `tauri:dev` keeps the window and shows a blocking restart-required notice instead of quitting. | Done | `adk-path-reset.test.ts` + `SettingsTab.test.tsx` (#642) |
| **FR-MEMORY.5** | Changing memory role, embedding, adapter, or workspace rebuilds the effective runtime for the next turn without restarting the Shell. Failed rebuild preserves the last healthy runtime and reports the failure. | Implemented (Agent #106) | Agent reload integration, paired Shell compile, real restart log |

## 2026-08-06 active Windows NVA/Voice/Media contract

This section supersedes the active product meaning of FR-VRAM.1~6,
FR-VOICE.3~12 and FR-CASCADE.1~22 where they describe a selectable local GPU
profile, a Ditto/TRT/Cascade-rendered avatar, account-gated local voice, or
automatic media/proactive activation. Those older rows remain non-normative
implementation history only. `windows-8gb-nva.md` is archived evidence.

| ID | Normative requirement | Verification |
|---|---|---|
| **FR-NVA-WEB.1** | NVA is the pre-authored, GPU-free web player from `projects/naia-video-avatar`, not Ditto/TRT/Cascade. Shell plays idle, speaking, gesture and new utterance assets and persists the selected asset identity. | player state/component tests, focused Playwright, captured frame |
| **FR-NVA-WEB.2** | `naia-adk` supplies the default NVA bundle containing the new utterance assets. Missing/stale paths fail visibly; no static thumbnail or silent fallback counts as playback. | asset contract/hash and clean-state E2E |
| **FR-LOCAL-VOICE.1** | No local GPU profile UI exists. With detected VRAM >= 6GB, Voice settings expose one explicit `voxCPM 2 local voice` ON/OFF control. Detection never starts or enables it. | 5.9/6.0/unknown boundary tests and no-start negative |
| **FR-LOCAL-VOICE.2** | Local voice works without Naia login and independently of LLM and VRM/NVA. ON starts the Windows child and reports ready only after `http://localhost:8910` health succeeds; OFF reaps its children. | Rust lifecycle, ready/timeout/stop, no-login native E2E |
| **FR-LOCAL-VOICE.3** | Reference voice selection, recording and file upload belong to Voice settings and round-trip independently across restart. | component/API/config migration tests |
| **FR-VRAM-RESERVATION.1** | Every local model consumer in one Shell process shares an atomic reservation manager keyed by the accelerator's stable provider ID. Before spawn, use fresh inventory to resolve the device. When an approved reservation amount is `Some(bytes)`, use provider-reported `available_vram_bytes`; unknown availability or insufficient capacity denies startup, and total VRAM is never substituted. Only unreflected `starting` byte reservations reduce reported availability; `running` reservations are already reflected and are not subtracted again. When the amount is `None`, grant a kind-only lease without checking or deducting available bytes; snapshots report its byte amount as unknown (`reservationBytes: null`). On an 8 GiB device, Voice and LocalLlm cannot coexist and the current workload is never stopped or queued. On devices above 8 GiB, a request for the opposite kind is denied as `policy_undecided` until Luke decides the policy. Lease release follows confirmed child termination and reap. Per-profile amounts remain pending and are not inferred from `minVramGiB`, profile names, notes, or artifact size; their absence does not block voice startup. | `vram_reservation.rs` fixture tests cover byte-based admission, kind-only admission with known and unknown availability, conflicts, fresh inventory, arithmetic, race, snapshots, retry, and child-reap ordering. `lib.rs` keeps released profile amounts undecided and passes `None` to kind-only voice admission. Existing voice-start/stop and settings/onboarding regressions are listed in the stage plan. **Pending:** Luke's per-profile reservation amounts, >8 GiB coexistence policy, and end-to-end voice lifecycle fixtures. |
| **FR-MEDIA-CONSENT.1** | Cold boot, restored song/profile and Proactive state never start BGM or Radio DJ. Radio DJ starts only from explicit user play or structured LLM `skill_youtube_bgm` with `action=play, mode=radio_dj`. Automatic next-track behavior is scoped to that active session. | authority reducer and cold/migration Playwright negatives |
| **FR-MEDIA-CONSENT.2** | The active BGM play control toggles pause. Proactive is independent, defaults OFF and is a compact SVG icon next to AI/TTS with localized hover/focus tooltip and aria-label. | component accessibility and playback tests |
| **FR-SHELL-UX.1** | Onboarding offers VRM and NVA, uses no personal example name, and captures an actual video frame for the NVA/background thumbnail. | clean onboarding Playwright and screenshot |
| **FR-SHELL-UX.2** | Chat layout offers left-small and left-fill only; legacy center/home state migrates to left-small. | config migration and layout E2E |
| **FR-WIN-DISCORD.1** | Windows Discord Gateway connect/reconnect/shutdown is bounded and leaves no orphan child. Tests stay isolated from the four live Linux agents. | isolated Windows integration tests |

### 2026-08-08 field-review addendum (B8)

A live-field review found six defects that survived the rows above despite earlier "done" build evidence covering lifecycle/toggle plumbing but not the actual speech-ownership and render path. These rows are additive, not replacements.

| ID | Normative requirement | Verification |
|---|---|---|
| **FR-NVA-WEB.3** | Shell's selected TTS provider (any of them, including `browser`) is the sole synthesizer and player of speech audio for a turn. An NVA renderer never synthesizes speech itself; it only reacts to Shell's actual playback start/end to switch its idle/talking visual, except an exact authored-phrase clip that carries its own pre-recorded voice, which is played instead of synthesis for that one phrase only. | `sendSentenceToTts` routing contract test, focused ChatArea component tests (renderer never receives `speak(text, undefined)`) |
| **FR-NVA-WEB.4** | A speech clip that cannot carry a real alpha channel (any non-webm container) is composited against `manifest.chroma_key` or `background.color` on a canvas, so idle/talking playback never exposes an opaque recorded backdrop over the app background. | `prebaked-renderer` unit tests (contain-rect math, alpha-capability detection); pixel-level correctness on real hardware not yet verified in this session |
| **FR-SHELL-UX.3** | Settings' own avatar/NVA detail view re-hydrates `avatarProvider`/`nvaModel` on `naia-config-changed` (login, remote hydration, other tabs), matching the main view instead of only reading them once at mount. | SettingsTab focused hydration regression test |
| **FR-SHELL-UX.4** | The Channels/Discord app tab renders the live connection/binding/channel state component, not a static "coming soon" placeholder. | NaiaMetaArea + ChannelsTab component tests |
| **FR-MEDIA-CONSENT.3** | A playback-not-yet-confirmed watchdog is diagnostic only and must never skip a track by itself; a fixed elapsed-time guess is not evidence of failure, since the *message* proving playback (not the playback itself) can be lost. Independent progress evidence (iframe `infoDelivery` reporting real elapsed time on the active playback id) also confirms playback when the primary state message is lost. Only the iframe's own `onError` event (or explicit user action) is treated as real failure evidence. | `components/__tests__/BgmPlayer.test.tsx` (no-skip-on-timeout, infoDelivery cross-signal); `e2e/bgm-skill.spec.ts` real-browser regression test rewritten for this contract |
| **FR-MEDIA-CONSENT.4** | On a genuine track end (`onStateChange` ended, not a timer), Shell actively notifies the agent the same way a new track start already does (`music_changed`), instead of only updating passive context the agent might notice on some later, unrelated turn. | `components/__tests__/BgmPlayer.test.tsx`; the agent-side decision to comment vs. continue is out of this repo's scope |
| **FR-VOICE-ONBOARD.1** | Onboarding, after login, offers a voice step: Web TTS on/off with a system-voice picker and preview, and — when detected VRAM >= 6GB — an actual local-voice control that performs the real `start_cascade`/`stop_cascade` lifecycle (not only a preference flag pointing at Settings). | OnboardingWizard focused component tests (voice step navigation, real `start_cascade` invocation, persisted config fields); `e2e/onboarding-fresh.spec.ts` real-browser run (3/3) |

Verified this session with a real Chromium + dev server: `e2e/onboarding-fresh.spec.ts` (3/3) and `e2e/bgm-skill.spec.ts` (12/12, after rewriting one test that had asserted the old force-skip-on-timeout behavior FR-MEDIA-CONSENT.3 deliberately removed). Remaining gaps: no `e2e-tauri` (native Tauri/WebDriver) run this session; FR-NVA-WEB.4's chroma-key correctness has not been visually confirmed on real Windows hardware (headless chromium doesn't exercise the WebView2-specific path this fix targets).

## 2026-08-08 Naia default model change

| ID | Normative requirement | Verification |
|---|---|---|
| **FR-LLM-DEFAULT.1** | The `nextain` (Naia) provider's model catalog includes `deepseek-v4-flash` (DeepSeek V4 Flash, GA 0731 release) as the default of the four-model Naia-account picker (`solar-pro4`, `solar-mini`, `gpt-5.6-luna`). The gateway (`project-any-llm`) already routes and prices these models (`docker/config.naia.yml`, `model_catalog.py`). | `lib/llm/__tests__/registry.test.ts`, `registry-gateway-models.test.ts` (model lineup, labels, sort order) |
| **FR-LLM-DEFAULT.2** | The Naia provider's default model (`registry.ts` `defaultModel`) and the login/onboarding auto-fill default (`NAIA_SLOT_DEFAULTS.main.model`) are both `deepseek-v4-flash`, replacing the prior `gemini-3.1-flash-lite`/`gemini-3.5-flash` split defaults. | `registry.test.ts`, `registry-gateway-models.test.ts`, `slots/__tests__/settings-slots.contract.test.ts` |
| **FR-LLM-DEFAULT.3** | `deepseek-v4-flash` is tiered in `NAIA_GENERAL_CHAT_RECOMMENDATION` (product model-sort priority) at the same tier as `deepseek-v4-pro`, sourced from its official Azure Foundry model card and Artificial Analysis Intelligence Index (52, #3/101 open-weight models) rather than a fabricated score — see the citation comment above the table in `registry.ts`. | `registry.test.ts` sort-order test |
| **FR-LLM-DEFAULT.4** | Every selectable Naia chat model supports Shell skill/tool calling. The offline registry and live gateway metadata must not downgrade a verified tool-capable model, and a model that cannot call tools is unavailable rather than selectable. | full selectable-model capability invariant + DeepSeek live-metadata/offline-fallback tests + Agent request-body contract |

## 2026-09-13 로그인하지 않은 상태의 LLM (#591, 에픽 #589)

셸이 지원하는 LLM 경로는 나이아 계정·CLI·로컬 셋뿐이다. 로그인하지 않은 상태의 기본 LLM 은 로컬 LLM 이다.

| ID | Normative requirement | Verification |
|---|---|---|
| **FR-LLM-LOGOUT.1** | 나이아 연결 해제, 온보딩에서 로그인 건너뛰기, 설정이 빈 첫 실행은 LLM 제공자로 `gemini` 도 키 없는 `nextain` 도 저장하지 않는다. Ollama(`DEFAULT_OLLAMA_HOST` 또는 설정된 `ollamaHost`)가 응답하면 `ollama` 와 그 첫 모델을, 응답하지 않으면 제공자와 모델이 빈 "LLM 없음" 상태를 저장한다. 사용자가 이미 고른 CLI·로컬 제공자는 그대로 둔다. | `src/lib/llm/__tests__/logged-out-default.test.ts`, `src/components/__tests__/SettingsTab.test.tsx`(연결 해제), `src/components/__tests__/OnboardingWizard.test.tsx`(로그인 건너뛰기) |
| **FR-LLM-LOGOUT.2** | 채팅 저장소의 초기 제공자는 빈 값이다. 설정의 제공자가 비어 있으면 채팅은 메시지를 보내지 않고 "LLM 없음" 안내를 답변 자리에 보인다. 안내는 나이아 계정 로그인, 로컬 LLM 연결, CLI 연결 세 갈래를 알린다. | `src/components/__tests__/ChatArea.test.tsx`(빈 제공자 전송 차단과 안내), `src/stores/__tests__/chat.test.ts` |
| **FR-LLM-LOGOUT.3** | 위 세 경로에서 로그인하지 않은 상태의 대화 요청은 `localhost:11434`(또는 설정된 로컬 주소)로 가거나 "LLM 없음" 안내로 끝난다. 나이아 게이트웨이나 타사 호스트로 나가는 요청은 없다. | e2e-tauri 로그아웃 목적지 스펙(연결 해제·로그인 건너뛰기·빈 설정 첫 실행), 윈도우 설치본 확인은 #590 |


Verification: Shell `tsc --noEmit` clean; full Shell Vitest suite green (1463 tests, 0 failed). any-llm gateway: `pytest tests/gateway/test_naia_azure_models.py tests/unit/test_naia_pricing.py` — 78 passed (3 unrelated tests in `test_models.py` need a local Docker daemon for a Postgres testcontainer, not available this session — not specific to this model). No `e2e`/`e2e-tauri` coverage for this change (model selection has no dedicated Playwright spec); not run this session.

## v0.1.7 launch QA (#447, 2026-08-14)

| ID | Normative requirement | Verification |
|---|---|---|
| **FR-V017.1** | Writing the first ADK path on a clean install is an awaited operation. If the native cache changes, Shell restarts Agent against the new workspace before setup completion; an unchanged path does not restart it. Native E2E isolation never writes the user cache. | Rust cache/restart contract + `adk-store` unit + fresh-profile Playwright; final NSIS clean-VM smoke |
| **FR-V017.2** | Startup auth, notification configuration, and every LLM/TTS credential are cached and sent after ADK setup and onboarding complete, including a clean install whose first mount had no config. Credential routing is destination-specific: when Nextain starts or reloads, an API key left in ADK config for a prior direct-provider must never be copied to `naia-anyllm`; only the selected Naia credential/reference may cross that boundary. Failure is observable and the request is not reported as successful. | UC mapping: UC12·S04·S54·UC-SHELL-RECOVERY; App component contract + `useAgentAuthSync` regression (stale direct-provider key is not sent to `naia-anyllm`, selected Naia auth is sent) + fresh-profile Playwright + Agent log redaction/inspection |
| **FR-V017.3** | Workspace owns one bundled Herdr PTY. Snapshot polling starts only after PTY creation and retries bounded startup races until the API becomes ready; process exit and timeout remain explicit retryable errors. | Herdr hook tests + Workspace Playwright + installed Windows process inspection |
| **FR-V017.4** | Chat layout is a persisted user preference independent of the active app. Missing/legacy center values migrate to `app` (left-small); opening Workspace never forces left-fill and no center-large chat mode is rendered. | App layout test + Playwright |
| **FR-V017.5** | Onboarding appearance selection is one grid of installed VRM/NVA cards with face-centered thumbnails and visible type badges. The default selected appearance is bundled Naia NVA and completion persists `avatarProvider=naia-video-avatar`, `nvaModel=naia`. | Onboarding unit + fresh-profile Playwright screenshot/DOM |
| **FR-V017.6** | The Windows bundle places `msvcp140.dll`, `vcruntime140.dll`, and `vcruntime140_1.dll` beside `resources/herdr/herdr.exe`, sourcing the exact staged redistributables and failing the build if any file is unavailable. A clean machine must not require a separately installed Visual C++ Redistributable for bundled Herdr startup. | stage-Herdr adjacency contract + NSIS/MSI payload inspection + clean-profile Workspace smoke |
| **FR-V017.7** | Every release build clones and stages the exact Agent commit declared by `packages/shell/agent-pairing.json`; the Rust build gate, staging scripts, and installer workflow cannot point at different revisions. The paired Agent preserves first-start config/LLM fallback diagnostics required by UC-V017-WINDOWS-FIRST-CHAT. | pairing-manifest contract test + Windows bundle build + installed first/second-turn log and usage inspection |
| **FR-V017.8** | A release candidate is not publishable until the generated Windows NSIS and MSI pass artifact-size/structure checks, bundled runtime inspection, silent install, installed smoke, silent uninstall, and clean-profile Herdr/chat/avatar acceptance. Build and verification do not authorize publication. | `verify-artifacts.mjs`, Windows installer workflow, clean-profile acceptance record |
| **FR-V017.9** | Workspace must not depend on a bare Herdr client's implicit server spawn. Before attaching the embedded PTY, Shell probes the default API socket, starts `herdr server` exactly once when absent, retains server stdout/stderr in the Naia log directory, and waits a bounded interval for snapshot readiness. Concurrent opens reuse the same ready server; an exited or timed-out server returns its exit/log evidence as a retryable error. | Rust lifecycle classification/locking tests + isolated `%APPDATA%` bundled-Herdr cold-start probe + clean Windows Workspace smoke |
| **FR-V017.10** | Onboarding completion awaits every config/key persistence operation, then sends `reload_settings` to the live Agent and replays the Naia credential before leaving the wizard. Completion is single-flight with visible progress; persistence or reload failure keeps the wizard open with an accessible error and retry action. The first chat after a clean login must not require an app restart. | onboarding completion ordering/error tests + chat-service reload IPC test + clean-install first-turn acceptance |
| **FR-V017.11** | Passing the GPU/VRAM gate does not imply that VoxCPM2 is installed. When `cascade_installation_status.canStart=false`, every local-voice selector/start/restore action is disabled and the UI reports `installation required` plus missing steps instead of `starting`. A stale selection or failed start restores a non-local TTS provider and writes the same rollback to `config.json`, Agent config, and `slots-manifest.json`. Automatic runtime restore requires both `localVoiceEnabled=true` and `ttsEnabled=true`. | Rust status classification + Settings/onboarding blocked-state, auto-restore, start-failure rollback tests + real-UI desktop/narrow acceptance |
| **FR-V017.12** | The Windows installer contains a version-pinned standalone VoxCPM2 TensorRT service runtime, including Python/CUDA/PyTorch/TensorRT dependencies and reference voices. Release staging fails when that runtime artifact is absent or differs from the pinned manifest. The user machine downloads only the pinned VoxCPM2 model content and prepares the SM-specific TensorRT engine; it never installs Python or packages. `install_voxcpm2_runtime` is single-flight, writes a durable log, atomically prepares/verifies the model engine, and returns refreshed status. The generic Cascade loader, façade, source tree, process state, and PID namespace are not prerequisites of this Windows local-voice path. | standalone runtime artifact/manifest staging tests + Rust VoxCPM2 command/process/classification tests + Settings/onboarding progress/error/retry + clean RTX Windows install/start acceptance |
| **FR-V017.13** | Both Windows installer formats remove Naia-owned roaming/local WebView and bootstrap state on uninstall while preserving user ADK content. Workspace `onboardingComplete` is never sufficient by itself to skip onboarding after local app state was removed. Same-version uninstall/reinstall must show onboarding and hold no prior credential. | NSIS hook and WiX cleanup payload tests + boot merge/security tests + silent uninstall/reinstall acceptance |
| **FR-V017.14** | The bundled live-action `naia` NVA card has an explicit crop modifier that moves the crop window lower into the tall source and zooms to its manifest face region. Desktop and narrow Playwright acceptance assert that modifier against the real Naia WebM and inspect screenshots; generic media-overflow geometry alone is not completion evidence. | component identity/modifier test + desktop/narrow Playwright bounding position and screenshot review |
| **FR-V017.15** | Onboarding completion remains incomplete on disk until config/key persistence, live Agent `reload_settings`, and strict credential replay all succeed. Credential replay errors are caller-visible on this path; killing and reopening after any failed phase must return to onboarding. | transaction ordering/failure/restart component tests + first-turn installed acceptance |
| **FR-V017.16** | Diagnostics Agent logs resolve to `~/.naia/logs/agent-stderr.log`; no visible control references the retired, unwritten `llm-debug.log`. | component and Playwright log-path tests |
| **FR-V017.17** | Staging verifies `better-sqlite3` against the exact bundled Node executable and ABI. A mismatched native module fails staging instead of shipping as a latent optional-path crash. | stage-agent ABI contract + bundled-node `require()` smoke |
| **FR-V017.18** (#449) | A successful onboarding login is committed only after the credential is persisted, the live chat core has acknowledged settings/credential activation, and the authenticated balance has been fetched with that credential. The operation is single-flight and idempotent for duplicate callbacks. Any failed phase keeps onboarding open with a retryable error; restarting the app is not an accepted recovery. | auth activation state-machine tests + onboarding component ordering/error tests + clean-profile Playwright first-balance/first-chat acceptance |
| **FR-V017.19** (#450, supersedes the disabled-selector behavior in FR-V017.11 and the generic-loader packaging clause in FR-V017.12 for Windows voice-only) | On Windows NVIDIA hardware meeting the 6 GB gate, selecting local VoxCPM2 while unprepared starts a transactional `windows_trt_6g` flow. Shell verifies the bundled TRT service runtime, downloads the pinned model, prepares and verifies the device-SM TensorRT LocDiT engine, launches the direct VoxCPM2 service, requires health to report `profile=windows_trt_6g` and `backend=tensorrt_locdit`, then atomically persists `naia-local-voice`. Failure rolls every provider/enable/slot value back and permits retry. Remote/no-local-GPU Cascade remains a separate WebSocket provider and its protocol/lifecycle must not be changed by local TRT work. | Rust direct VoxCPM2 install/launch/status tests + remote Cascade `/health` and `/ws` preservation probe + Settings/onboarding transaction tests + clean Windows native acceptance; RTX 2070 is measurement-gated |
| **FR-V017.20** (#451) | On first entry to the onboarding avatar step, the resolved default appearance is published to the live preview once its asset is available, without requiring a click. The initialization is idempotent and cannot overwrite a subsequent explicit pointer or keyboard choice. Selected-card semantics, preview, loading/error recovery, and narrow layout remain aligned and accessible. | component event-order tests + Playwright visual/keyboard/desktop/narrow acceptance |
| **FR-V017.21** (#452) | Herdr first-open readiness is an explicit phase machine covering process spawn, API/socket readiness, page navigation, and renderer readiness. Each phase has a bounded timeout and phase-specific failure evidence. Loading always resolves to ready or an accessible retryable error; a black terminal surface is forbidden. Retry preserves the active workspace and restarts only the failed layer. | Rust lifecycle/state tests + Workspace component/Playwright absent/delayed/exit/page/renderer/retry states + e2e-tauri clean-profile smoke |
| **FR-V017.22** (#451) | A fresh public `naia-adk` checkout includes `01-OL_Woman.vrm` and `02-Hood_Boy.vrm` in `naia-settings/vrm-files` and the `naia`, `jina`, and `minho` NVA bundles. Onboarding discovers installed VRMs through the ADK inventory and renders a loaded, filename-matched WebP thumbnail for every card; the Naia NVA remains the default. Additional user-installed or older VRMs remain selectable. | ADK asset inventory inspection + avatar preset tests + Playwright image-load/selection/desktop/narrow acceptance with a mocked extended inventory |
| **FR-V017.23** (#453) | The standalone `voxcpm2-tensorrt` repository owns the Windows TensorRT implementation and release artifact. `naia-shell` owns only artifact pinning and verification, staging, installation orchestration, process lifecycle, UI, and explicit provider selection. Build and runtime must succeed with `naia-labs`, `naia-omni`, and `naia-omni-cascade` absent. Release staging reads no sibling service source and packages no private-repository path; the legacy external Cascade provider remains an independent explicit provider with no local-TRT fallback in either direction. | standalone source-boundary scan + clean artifact-staging fixture + Shell platform/build contract + remote Cascade preservation tests |
| **FR-V017.24** (#453) | The release runtime contract pins schema, Windows TRT kind, loopback transport, source provenance, Python/PyTorch/CUDA/TensorRT/VoxCPM/ONNX/safetensors versions, model repository/revision, reference-voice provenance/hash, and every artifact object's relative path, byte size, and SHA-256. Staging rejects missing, extra, size-drifted, hash-drifted, or contract-drifted files before copying them. The artifact contains the runtime and reference voice but excludes the VoxCPM2 model and generated TensorRT engine. | manifest schema/object verification unit tests + altered-artifact mutation cases + release workflow artifact contract |
| **FR-V017.25** (#453) | `VOXCPM_MODEL_DIR` is mandatory for the Shell service and must name a materialized directory containing the pinned model files. The service and TensorRT builder never call `snapshot_download` or use a Hugging Face cache fallback. The installer alone may acquire the pinned model, writes it atomically to the managed model directory, then builds and verifies the SM-specific engine from that local directory. | Python unit tests for missing/incomplete/local model + source contract scan + offline restart acceptance |
| **FR-V017.26** (#453) | Any bundled default reference voice must be an approved product asset with recorded provenance and SHA-256; an unapproved local test voice is never release-eligible. User selection/upload remains under Shell-managed state and survives service restart. A clean RTX 4060 acceptance must detect the GPU, install no packages, download only the model, build the engine, pass health with TRT identity, synthesize two Korean utterances, restart the process without re-downloading/rebuilding, and retain the selected reference voice; failure preserves actionable logs. | Python/Rust/UI tests + actual RTX 4060 install/build/health/two-speech/restart/log evidence |

## 2026-08-17 VoxCPM2 TensorRT private-runtime supersession (#453)

This section supersedes FR-LOCAL-VOICE.2 and FR-V017.23 through FR-V017.26
where they say local VoxCPM2 works without login, distributes public Nextain
source, bundles a default voice, downloads only the model, or may adopt an
unrelated direct TRT service on port 8910.

| ID | Normative requirement | Verification |
|---|---|---|
| **FR-V017.27** | `nextain/voxcpm2-tensorrt` remains a standalone private repository. Shell packages only a digest-pinned compiled artifact and rejects Nextain `.py` source, model/engine files, unapproved voices, missing SBOM/notices, and sibling-project content. OpenBMB/VoxCPM2 Apache-2.0 attribution and third-party rights remain intact. | standalone proprietary release-payload gate + Shell staging inventory tests |
| **FR-V017.28** | Install and start require a securely stored Naia login. At process start Shell sends the credential once through child stdin, never argv/environment/logs, and the compiled runtime fails closed unless the authoritative gateway reports an active BASIC/PRO entitlement. Only a separate random per-launch loopback bearer reaches the WebView. | Rust credential/pipe tests + runtime activation/auth tests + log redaction assertion + native E2E |
| **FR-V017.29** | The release contains no default reference voice until an asset has explicit authorization, provenance, digest, and release approval. A user-authorized upload is stored in Shell-managed state. `local-test-only:not-for-release` audio is test input only. | artifact negative inventory + upload/restart E2E |
| **FR-V017.30** | The Windows installer performs any pinned NVIDIA package acquisition automatically during the explicit online preparation transaction. It does not redistribute an unreviewed TensorRT developer environment. Engine build and synthesis remain offline. | package-origin receipt + artifact NVIDIA inventory audit + clean Windows install |
| **FR-V017.31** | Shell sends complete sentences to TTS as they become available from the LLM stream. It does not wait for the full answer, and the runtime never owns LLM segmentation. | streaming sentence-order/unit tests + real Shell first-audio E2E |
| **FR-V017.32** | Audio watermarking is omitted unless the standalone ON/OFF benchmark recovers the exact payload with SDR >=45 dB, p95 RTF/wall-time overhead <=10%, first-audio overhead <=250 ms, VRAM increase <=256 MiB, and the 6 GiB profile remains valid. | pinned benchmark report; omission is the default on any failed/missing gate |
| **FR-V017.33** | Direct local TRT and Cascade remain separate providers and processes. TRT install/start/stop/failure never modifies, adopts, kills, deploys, or silently calls Cascade. Cascade regression uses the observation-only `higher-injured-served-maine.trycloudflare.com` health/WS baseline. | process/route diff + external health/WS before/after evidence |
| **FR-V017.34** (#453) | VoxCPM2 release staging, completed-ZIP audit, installed-payload activation, and default reference-voice provisioning consume one tracked activation contract covering every archive-owned required file/directory, every installer-created runtime directory, the exact compiled entry module, and the approved default WAV's HTTPS URL/byte count/SHA-256. A release build fails before Tauri packaging if either the source artifact or selected completed ZIP cannot satisfy the archive-owned contract. The installer materializes declared empty runtime-state directories because ZIPs may omit them, downloads the default WAV outside the immutable artifact, validates its RIFF/WAVE header and pinned digest before atomic activation, and records it in the runtime-ready receipt. Missing or corrupt reference audio keeps `canStart=false`; runtime rejection names the failed reference-voice step instead of allowing a service that returns `no_reference_voice`. File-inventory manifests continue to exclude their own manifest file, while archive inventory counts the manifest itself; that intentional difference is not an activation failure. | activation-contract fixture mutations + selected real ZIP audit + installer default-voice contract tests + Rust missing/corrupt voice readiness tests + final release build preflight |
| **FR-V017.35** (#453) | The public VoxCPM2 archive URL has one tracked production default. Release staging performs a credential-free HTTPS HEAD and one-byte range GET, requires HTTP 200/206 and the exact pinned archive byte count, and fails before installer packaging on an inaccessible, private, redirected, or drifted object. A manually supplied URL cannot bypass this availability gate. | staging URL/probe unit tests + live R2 HEAD/range release preflight + generated download-manifest inspection |
| **FR-V017.36** | Windows updates replace complete installer-owned Agent/runtime/dependency trees instead of overlaying stale `node_modules`. A full NSIS or MSI uninstall removes the exact Naia install root plus Naia-owned roaming/local application state, while preserving `~/.naia` user memory and user workspaces. | NSIS/WiX payload contract tests + update stale-file mutation + full uninstall residue and user-state preservation smoke |
| **FR-V017.37** (#465) | An installed VoxCPM2 payload is reusable only when both its installer script and activation contract are byte-identical to the control files packaged by the running Shell. A stale but structurally valid payload is atomically restaged from the digest-verified local archive cache, without downloading the multi-gigabyte archive again. Release staging must run the default-only v0.1.7 payload to eight-voice palette upgrade regression before packaging. | Rust control-file digest and stale-payload regression + release-stage targeted test gate + cached-archive upgrade smoke |
| **FR-V017.39** (#537) | Local VoxCPM2 runs on Linux through the same standalone path as Windows: one digest-pinned `linux_trt_6g` artifact from `nextain/voxcpm2-tensorrt`, one `bash` installer (`src-tauri/linux/prepare-voxcpm2-model.sh`) that mirrors the Windows installer phase for phase (artifact verification, reference-voice palette, installer-acquired NVIDIA packages into `python-packages`, receipt-verified model, atomically swapped GPU-local engine, ready receipt), and the same compiled `http_server` spawn. The Shell picks PowerShell or bash from the operating-system layout (`voice_runtime::layout`), never from a second code path. The same rule binds the build side: whatever stages the installer script and the download manifest into a resource directory resolves both through the `VOXCPM2_PROFILES` registry rather than naming a file. A staging script that spells an installer name or ships a manifest whose `profile` does not match the host is a defect, because the Rust side then reports the installer missing and the Shell normalizes a half-finished install back to browser speech without saying so (#537 실측, 2026-09-05). On Linux the installer-acquired set includes the CUDA library wheels the PyTorch wheel loads, and archive extraction restores the ZIP entries' unix modes so the bundled interpreter is executable. Cascade is neither consulted nor started. | Rust `voice_runtime` unit tests; `bash -n` on the installer; real-machine evidence on RTX 3090 (Bazzite): installer log, `VOXCPM2_READY` announcement with `profile: linux_trt_6g`, non-silent Korean synthesis captured as WAV (#537) |
| **FR-V017.38** (#518) | 설치 payload 재사용은 제어 파일 일치에 더해, 러닝 셸이 번들한 `download-manifest.json`의 `artifactManifestSha256`이 설치 payload의 `artifact/artifact-manifest.json` 해시와 일치할 때만 허용된다. 제어 파일은 그대로 두고 런타임 아카이브만 갱신한 릴리즈(예: v0.2.2 r2의 #478 째짐 수정)가 기존 설치자에게 도달하지 못한 채 구조 유효한 구 payload 가 영구 재사용되는 것을 막는다. 핀 불일치 payload는 재사용 불가로 판정되어 기존 취득 플로우(캐시 ZIP 우선, 없으면 재다운로드)로 재스테이징된다. dev/e2e 번들 루트 분기는 이 핀 검사의 대상이 아니다. | Rust reuse-gate 단위(핀 일치/불일치/manifest 부재) + 실 payload 해시 대조 회귀 |

## v0.2.0 signed Windows updater recovery (2026-08-20)

> Status: in progress. The automated gates can prove configuration, artifact,
> signature, feed, and download-byte integrity. The final installed v0.1.9 to
> v0.2.0 install/relaunch acceptance is recorded only after the field run.

| ID | Normative requirement | Verification |
|---|---|---|
| **FR-UPDATE.1** | `packages/shell/package.json`, the Shell crate and lock entry, and `releases/v0.2.0.yaml` declare exactly `0.2.0`. The production updater endpoint is `nextain/naia-shell/releases/latest/download/latest.json`, and its tracked public key is byte-identical to the approved `data-private/key/naia-tauri.key.pub`; private key bytes and passwords never enter Git, command output, or release assets. | version/config contract test + public-key equality by digest/value comparison + tracked-secret scan |
| **FR-UPDATE.2** | Windows release staging sets `createUpdaterArtifacts=true` while Linux and macOS remain false. Both NSIS and MSI outputs have non-empty Tauri signatures generated by the approved encrypted key. A release is blocked when either signature or signing password is absent. | platform-matrix golden + signed bundle artifact gate + Tauri public-key verification |
| **FR-UPDATE.3** | Static metadata uses the default Tauri v2 target key `windows-x86_64` exactly once and points it to one canonical NSIS updater asset with that asset's exact signature. MSI and its signature remain downloadable integrity/manual-install assets; fabricated `windows-x86_64-nsis` or `windows-x86_64-msi` keys are forbidden unless the application explicitly configures a matching custom target. | updater-manifest unit/schema test + plugin-compatible target probe |
| **FR-UPDATE.4** | The canonical `nextain/naia-shell` feed and the legacy `nextain/naia-os` compatibility feed expose the same v0.2.0 metadata and canonical artifact URL while v0.1.8/v0.1.9 remain installed. Every public URL is checked unauthenticated; the downloaded bytes must match the published SHA-256 manifest. | dual-endpoint HTTP/JSON/signature/byte-hash release probe |
| **FR-UPDATE.5** | Updater transport, malformed metadata, target mismatch, download, and signature failures remain errors in the Settings surface and are never presented as up to date. Only an explicit plugin result of no update yields the latest-version state. | updater and Settings component tests |
| **FR-UPDATE.6** | Release completion requires the v0.2.0 NSIS/MSI installers, both signatures, `latest.json`, SHA-256 manifest, and release notes in one public release. An installed v0.1.9 client must discover, install, relaunch, and report v0.2.0 before the field acceptance is marked done. | GitHub release asset inventory/hash probe + installed v0.1.9 field acceptance |
| **FR-UPDATE.7** (#468) | After onboarding, an updater-enabled Shell checks for an update once per app start. A missing update, disabled updater, network failure, or invalid feed never opens the startup prompt and never blocks the rest of startup. | startup Playwright invoke count + updater failure unit tests |
| **FR-UPDATE.8** (#468) | An available update opens an accessible localized modal that identifies the current and new versions and exposes release notes. Download, install, and relaunch begin only after the member explicitly selects `Update now`; opening the prompt, toggling the checkbox, `Later`, or Escape never installs. | `UpdatePrompt` component tests + startup Playwright consent assertion |
| **FR-UPDATE.9** (#468) | `Don't show again for a month` stores the selected update version and an expiry exactly 30 days after dismissal. The same version is hidden before expiry, reappears at expiry, and a different newer version bypasses the deferral immediately. Corrupt or unavailable local storage fails open to showing the prompt instead of silently suppressing updates. | deterministic clock/storage unit tests + reload/new-version Playwright acceptance |
| **FR-UPDATE.10** (#468) | `Later` without the one-month choice closes only the startup modal and preserves the existing update banner. Deferral hides both startup prompt and banner for that version. The Settings manual update check remains independent, and install failure keeps the prompt actionable with a localized error instead of reporting success. | component and Playwright state transition tests + existing Settings update tests |

## v0.2.1 installed app storage recovery (#472)

| ID | Normative requirement | Verification |
|---|---|---|
| **FR-APP-STORAGE.1** | Install, list, restart discovery, and remove share the canonical `~/.naia/apps/{appId}` store. A valid legacy `~/.naia/apps/*` install is moved once by manifest id; canonical duplicates win without deleting legacy data. | isolated-home Rust migration/remove lifecycle tests |
| **FR-APP-STORAGE.2** | App ids are strict single path segments. Symlinks, traversal, malformed ids, duplicate ids, and canonical-path escapes cannot delete or replace data outside the canonical app store. | Rust adversarial filesystem tests |
| **FR-APP-STORAGE.3** | A disk removal failure preserves the registered app and is surfaced as an accessible UI error; the Shell never reports removal by hiding only its in-memory entry. | app-loader and AppBar component tests |

## Published app artifact signature verification (2026-10-25)

| ID | Normative requirement | Source scenario | Verification | Status |
|---|---|---|---|---|
| **FR-APP-SIGNING.1** | Before installation, every published app artifact's digest is verified with Ed25519. Debug and release builds default to the gateway's Ed25519 verification key for published artifact signatures; a nonblank compile-time `NAIA_APP_SIGNING_PUBLIC_KEY` replaces that default. Missing, empty, or whitespace-only overrides keep the default, and signature verification is never disabled. | UC-V021-APP-INSTALL-LIFECYCLE | `packages/shell/src-tauri/src/app.rs::store_signature_tests`; debug and release `cargo test app::store_signature_tests` (5/5 each) | Done |

## v0.2.1 Workspace Markdown viewer (#474)

| ID | Normative requirement | Verification |
|---|---|---|
| **FR-WORKSPACE-MARKDOWN.1** | Selecting `.md` or `.markdown` in FileTree opens a GFM preview by default and retains the existing document-tab lifecycle. The user can switch between preview and source, and an oversized or unreadable document shows a bounded, retryable error instead of blocking the shell. | viewer component tests + Linux Chromium FileTree journey |
| **FR-WORKSPACE-MARKDOWN.2** | Relative links and images resolve from the current document or Workspace root. Canonical file reads remain enforced by the Rust Workspace boundary; traversal, raw HTML, script, protocol-relative content, and dangerous URL schemes cannot execute or read outside the Workspace. HTTP(S) links use the explicit system opener. | resolver/security/image tests + Rust boundary tests |
| **FR-WORKSPACE-MARKDOWN.3** | The preview exposes an article landmark, keyboard focus indication, semantic GFM tables/tasks/headings, descriptive external-link text, and honest missing-image status while preserving code, image, PDF, CSV, and log viewers. | accessibility component assertions + existing viewer regression suite |

## v0.2.2 thinking/final response separation (#479)

| ID | Normative requirement | Verification |
|---|---|---|
| **FR-CHAT-THINKING.1** | Structured thinking events and case-insensitive `<think>…</think>` text tags are accumulated only in the message `thinking` field. Tag tokens may be split at any stream boundary; neither tokens nor enclosed text may enter visible final content, the sentence chunker, or the TTS pipeline. Text following the closing tag remains complete and ordered. | incremental filter unit tests over every tag boundary + ChatArea TTS integration regression |
| **FR-CHAT-THINKING.2** | Streaming and persisted thinking use a separate semantic disclosure that is closed by default. This display rule never changes the unconditional exclusion of thinking from speech. | ChatArea component assertions for streaming/persisted closed disclosure, final answer rendering, and keyboard-accessible summary |
| **FR-CHAT-THINKING.3** | 설정 화면에 3개짜리 라디오 그룹(분절 버튼, `role="radiogroup"`, 각 항목 `role="radio"` 및 `aria-checked`, 좌우 화살표 키 이동)으로 생각 세기(끔/낮음/높음)를 제공한다. 기본값은 끔("off")이며 선택 즉시 `persistConfig({thinkingLevel, enableThinking: thinkingLevel !== "off"})`로 저장한다. 설정 탭 전체 저장(`handleSave`) 시에도 `thinkingLevel`과 `enableThinking`을 함께 저장하여 값이 유실되지 않는다. (#709) Status: Done | `SettingsTab.test.tsx` (라디오 선택, 키보드 좌우 화살표 이동, 즉시 저장 및 handleSave 전체 저장 시 두 필드 포함 검증), `packages/shell/e2e/thinking-settings.spec.ts` (실 UI 라디오 선택 및 영속) |
| **FR-CHAT-THINKING.4** | 이전 설정 호환 마이그레이션(`resolveThinkingLevel`). `thinkingLevel`이 유효한 값이면 그대로 쓰고, 없으면 `enableThinking === true`일 때 "low", 그 밖에는 "off"로 해석한다. 저장 시 항상 두 필드를 일관되게 함께 저장한다. (#709) Status: Done | `config.test.ts` (없음/true/false/유효값/잘못된 값 옮기기 및 저장 계약) |
| **FR-CHAT-THINKING.5** | 턴 요청마다 `thinking: { level }`과 `enableThinking: level !== "off"`를 항상 명시적으로 함께 전송한다(off도 포함). `isNewCore()` 경로와 레거시 `chat_request` 경로 모두 지원하며, Rust `agent_grpc.rs`는 유효 문자열("off"/"low"/"high")을 proto enum으로 변환하고 루트 core 어댑터(`shell-compat.ts`, `chat-bridge.ts`, `tauri/uc1.ts`)는 유효한 thinking 값을 유지 전달한다. Ollama provider는 현재 host·model의 `/api/show` 능력에 맞춰 off/low/high를 `think` 값으로 변환하고, 명시된 `[false]`만 이번 요청에서 비활성화해 설정 상태에 알린다. 메타데이터 누락·조회 실패는 기존 off/on 동작을 쓴다. (#709, #758 S5) Status: Pending | `ChatArea.test.tsx` · `chat-service.test.ts` · `agent_grpc.rs` cargo test · `uc1-shell-compat.contract.test.ts` · Agent `src/test/uc1-ollama-provider.contract.test.ts` · `e2e/thinking-settings.spec.ts` · `e2e/ollama-settings.spec.ts` |
| **FR-CHAT-THINKING.6** | 에이전트 짝 값(agent pairing) 갱신 및 드리프트 방지. `packages/shell/agent-pairing.json`, `packages/shell/src-tauri/build.rs`(커밋, proto SHA256, 표식 줄 `optional ThinkingRequest thinking = 15;`), `.github/workflows/build-installers.yml`, `.github/workflows/self-trust-gates.yml` 4곳을 지정된 짝 에이전트 커밋(`fdc6fcb5c34ea453612d968a0259a41aa1ef46ed`)으로 일치시키고 이전 커밋 잔존이 없어야 한다. (#166 채팅: 이모지로 끝난 완성 답에 잘림 재요청을 보내지 않아 같은 답 되풀이 방지. #165 라디오 DJ: 즐겨찾기 검색 힌트 정리(NFKC·재생목록 제목 제외)·다음 곡 검색 3회 시도·모두 실패 시 1회 안내. #163 라디오 DJ: 곡 끝·곡 바뀜 멘트 직렬화, 재생 미확인 뒤 회복, 정지 뒤 TTS 0회. #162 모티프 비용 추정 1.3배. #161: Motif 3 (motif-3) Naia model; streamed tool_call type null accepted; gateway pricing in chat turns; bare-array model catalog. #155: knowledge recall routes stored-rule questions to knowledge tools, quotes values, attaches related cards; kb snippet skips headings. #154 #724: skill_memory_save and skill_knowledge_store. #153: memory saves only the final answer without reasoning or emotion tags; standalone [THINKING] shown as [THINK]) Status: Done | `src/test/agent-pairing-drift.contract.test.ts` · 저장소 전체 grep 검증 (0건 잔존) |
## v0.2.2 LLM→TTS 발화 텍스트 정규화 단일화 (#480)

- `FR-VOICE-TEXT.1`: 모든 TTS provider 경로는 `text-filter`의 공통 규칙과 locale별 확장 규칙을 거친 동일한 발화 문자열만 사용해야 한다.
- `FR-VOICE-TEXT.2`: 필터는 Markdown 표식만 제거해 본문을 보존하고, fenced code/Mermaid, URL, 제어 태그, 이모지·이모티콘과 장식 문자를 제거해야 한다.
- `FR-VOICE-TEXT.3`: inline code는 locale 레지스트리와 기본 fallback으로 처리하고, 정규화 결과가 비면 발화 요청을 생성하지 않아야 한다.
- `FR-VOICE-TEXT.4` (#540): 필터는 이모지 외 카오모지 구성 문자(IPA·발음기호 확장, 수식·결합 기호, 반각 가나, 불릿, 기타 기호 `\p{So}`·`\p{Sk}`)와 조각 자모 나열(ㅋㅋ·ㅠㅠ)을 제거하고, 제거 후 남는 빈 괄호 쌍을 정리해야 한다. 한글·영문·일문·중문 본문과 정상 문장부호·숫자는 보존한다.
- `FR-VOICE-TEXT.5` (#540): ko locale(및 본문이 한글인 fallback)은 발화 전에 숫자를 한국어 읽기로 정규화해야 한다 — 연대·연도·한자어 단위는 한자어 수사(구십 년대), 고유어 단위 1~99는 관형 고유어 수사(세 시), 소수점(삼 점 오)·천단위 콤마·%·℃·구분자 숫자열 자리읽기. 단위 분류는 데이터 테이블로 확장하며 다른 locale의 숫자 표기는 바꾸지 않는다.
### FR-CHAT-MARKDOWN.1 — 안전한 채팅 Markdown

assistant 채팅은 GFM을 렌더링하되 원시 HTML 및 스크립트를 실행하지 않아야 한다.

### FR-CHAT-MARKDOWN.2 — 코드와 Mermaid

fenced code는 언어·복사·접기·워크스페이스 전환을 제공하고, Mermaid는 워크스페이스와 공유하는 strict 렌더러를 사용하며 실패 시 원문을 보존해야 한다.

### FR-PERMISSION-SHORTCUT.1 — 권한 팝업 공통 단축키 (#477)

도구 권한 팝업은 실행 `Alt+Y`, 항상 실행 `Alt+A`, 취소 `Alt+N`을 하나의 공통 정의에서 표시·해석하고, macOS에서는 같은 Alt 키를 Option 기호로 표시한다. 팝업이 열린 동안에만 수정키가 정확히 일치하는 최초 keydown을 한 번 처리한다.

## v0.2.2 local release acceptance

| ID | Issue | Normative requirement | Verification |
|---|---:|---|---|
| **FR-BGM-PLAYBACK.1** | #430 | 늦은 YouTube 재생 확인은 실제 실패로 오인하지 않고, 임베드 차단은 침묵이나 거짓 재생 상태가 아닌 복구 가능한 오류로 표시한다. | BGM 상태 단위 테스트 + 브라우저 패널 도구 E2E |
| **FR-WORKSPACE-PATH.1** | #432 | 터미널 파일 경로는 플랫폼 기본 보조키로만 열리고 일반 클릭·드래그 선택을 보존한다. | 플랫폼 단축키 단위 테스트 + Workspace 브라우저 E2E |
| **FR-LOCALE-BOOT.1** | #437 | 저장 언어 또는 OS 언어를 첫 화면 전에 적용하며 온보딩·복구·Host 설치 상태에 백엔드 영문 원문을 노출하지 않는다. | locale hydration/온보딩 컴포넌트 + 한국어 브라우저 E2E |
| **FR-PROVIDER-BASE-URL.1** | #475 | 로컬 OpenAI 호환 provider의 Base URL을 검증·저장하고 실제 요청에 동일하게 적용한다. | URL 정규화 단위 테스트 + 설정 브라우저 E2E |
| **FR-WORKSPACE-MEDIA.1** | #482 | MP3/WAV/MP4는 텍스트로 읽지 않고 바이너리로 읽어 로컬 Blob URL을 사용하는 오디오·비디오 컨트롤로 연다. | viewer registry/component + FileTree 브라우저 E2E |
| **FR-CHAT-MARKDOWN.3** | #483 | 코드 블록은 안전한 구문 강조, 정확한 복사와 성공 피드백을 제공한다. Mermaid는 strict 렌더링하며 실패 시 원문을 보존한다. | MarkdownCodeBlock 단위 테스트 + 실제 채팅 브라우저 E2E |
| **FR-WORKSPACE-HERDR.2** | #492 | Herdr snapshot이 멈추거나 실패해도 설정된 Workspace 파일 트리는 독립적으로 표시된다. | runtime hook 단위 테스트 + stalled snapshot 브라우저 E2E |
| **FR-BGM-VIDEO.1** | #493 | YouTube iframe을 유지한 채 배경 영상만 숨겨 오디오 재생을 지속하고 선택을 저장한다. | BGM 컴포넌트 + 브라우저 패널 E2E |
| **FR-BGM-VIDEO.2** | #476 | YouTube iframe은 해당 재생이 실제로 관측(playing/진행)되기 전에는 기존 배경을 덮지 않으며, error·timeout·ended 시 기존 배경을 다시 보인다. 임베드 실패가 검은 화면으로 나타나서는 안 된다. | BgmPlayer 단위 테스트(`data-bgm-youtube-live` 게이트) + 패키지드 Windows 실기 확인 |
| **FR-BGM-FAV.1** | #476 | YouTube 즐겨찾기는 사용자 데이터로서 워크스페이스 SoT(naia-settings config `bgmYoutubeFavorites`)에 저장한다. 기존 webview localStorage 사본은 1회 마이그레이션 후 정리하며, 워크스페이스 사본이 존재하면(빈 배열 포함) 그것이 유일한 진실이다. BgmPlayer와 bgm-skill 두 읽기 경로 모두 동일 SoT를 따른다. | BgmPlayer 마이그레이션/영속 단위 테스트 + bgm-skill 기본 리더 단위 테스트 + bgm-skill E2E 즐겨찾기 흐름(워크스페이스 SoT `bgmYoutubeFavorites` 판독) |
| **FR-BGM-STATE.1** | #494 | 음표 애니메이션은 YouTube의 authoritative playing 이벤트에서만 활성화한다. | player event 단위 테스트 + 브라우저 패널 E2E |
| **FR-BGM-CONTROL.1** | #495 | 실제 재생 중에는 정지, 정지 후에는 재생 동작과 라벨을 표시한다. | player control 단위 테스트 + 브라우저 패널 E2E |
| **FR-TTS-GLOBAL-OFF.1** | local QA | 상단 TTS를 끄면 현재 재생, 대기 문장, 진행 중 합성 및 브라우저 발화를 즉시 중단하며 이후 응답을 합성하지 않는다. | AiControlBar→ChatArea 통합 테스트 + 브라우저 E2E |
| **FR-VOICE-DEV-MANIFEST.1** | local QA | Windows 개발 실행도 검증된 v0.2.2 Host 다운로드 manifest를 명시적으로 전달하며 누락된 패키지로 위장하지 않는다. | dev launcher 계약 테스트 + 동일 debug 바이너리 설치 상태 확인 |
| **FR-VOICE-SELECT.1** | #507 | 설치된 Host 음성을 설정에서 선택하면 엔진을 자동 시작하고 진행을 표시한다. 시작 실패나 차단으로 선택을 되돌릴 때는 사유와 되돌림 안내를 프로필·음성 화면 모두에 표시하며 무언 revert 를 하지 않는다. | SettingsTab 단위 테스트(자동 시작·revert 사유 표기) + settings-slots 브라우저 E2E |
| **FR-VOICE-DEV-STAGING.1** | #508 | dev(`tauri-with-mode`)와 e2e(`build-e2e-tauri`) 실행은 installer 리소스 3종(prepare-voxcpm2-model.ps1, voxcpm2-activation-contract.json, download-manifest.json)을 Rust 가 읽는 resource_dir(`<target>/debug/voxcpm2-runtime/`)에 멱등 스테이징한다. 설치 완료된 payload 가 개발 실행에서 미설치로 위장되지 않는다. | `scripts/__tests__/stage-voxcpm2-runtime.test.ts` debug 스테이징 계약 |
| **FR-VOICE-INSTALL-PRECHECK.1** | #700 | 로컬 음성 설치는 설치 프로세스(PowerShell/bash)를 띄우거나 대용량 패키지를 내려받기 전에 런타임 패키지 폴더·설치 스크립트·활성화 계약의 존재를 확인한다. 없으면 즉시 없는 경로와 해결 방법(`scripts/stage-voxcpm2-runtime.mjs` 로 스테이징)을 담은 오류를 돌려주고, 같은 문구를 설정·온보딩 진행 표시(voxcpm2_install_progress failed)와 naia.log 에 남긴다. E2E 모드에서 명시한 번들 폴더가 없거나 불완전하면 내려받기로 넘어가지 않고 부족한 항목을 나열해 실패한다. 파일이 모두 있으면 동작은 이전과 같다. 기동(start_voxcpm2)의 번들 없음 오류도 같은 형식이다. | Rust `voxcpm2_installer_precheck_tests` (폴더 없음·스크립트 없음·계약 없음·정상·다운로드 전 검사·E2E 명시 번들 오류·기동 전 순서) |
| **FR-VOICE-CACHE.1** | #703 | 세 층 분리: 게시 슬롯(공유) / 엔진 세대 `engines/<stamp>` / 모드별 상태. 준비 스크립트(ps1·sh)와 기동·판정은 자산 루트·엔진 디렉터리·상태 루트를 따로 받는다. | Rust `voice_cache` tests + `voxcpm2_installer_command_passes_asset_engine_state_roots` |
| **FR-VOICE-CACHE.2** | #703 | 하나의 준비 판정(`voxcpm2_readiness` → `evaluate_readiness`)을 설치 생략·상태·기동이 함께 쓴다. payload 만 있으면 스크립트를 돌린다. | `test_evaluate_readiness`, `test_gather_file_facts` |
| **FR-VOICE-CACHE.3** | #703 | 슬롯 키 = profile + artifact sha + (바이너리에 내장된) 준비 스크립트 sha + 활성화 계약 sha. 엔진 키 = GPU 이름·SM·드라이버·TensorRT 버전. 다른 스탬프는 새 세대로 게시하고 기존 세대는 옮기지 않는다. | `test_slot_key`, `test_engine_stamp`, `test_slot_record` |
| **FR-VOICE-CACHE.4** | #703 | 프로세스 간 잠금: 설치·게시·이전은 배타, 기동은 서버 수명 동안 공유. 잠금 파일에 소유 PID를 적고, 죽은 소유자의 OS 잠금은 자동 해제된다. 다른 인스턴스가 잡고 있으면 즉시 분명한 오류. :8910 을 이미 다른 프로세스가 쓰면 두 번째를 띄우지 않는다. | `test_lock`, two-home integration test |
| **FR-VOICE-CACHE.5** | #703 | 기존 모드별 런타임은 같은 볼륨이면 하드링크, 아니면 복사로 한 번 이전한다. pending·backup·state·hf-cache·로그·사용자 음성은 가져오지 않는다. 원본은 검증된 첫 기동 전까지 그대로 두고, 그 뒤에 중복된 자산 이름만 지운다. 공간이 부족하면 건너뛰고 알린다. | migration tests |
| **FR-VOICE-CACHE.6** | #703 | E2E 기본은 개인 쓰기 캐시, 사용자 캐시는 `NAIA_E2E_VOXCPM2_USER_CACHE=read-only` 일 때만 읽기 전용. 해석기는 LOCALAPPDATA 를 먼저 읽어 하니스 리다이렉트를 따른다. 정리는 junction 을 따라가지 않는다. | `test_resolve_cache_root`, `e2e-safe-remove.test.ts` |
| **FR-VOICE-CACHE.7** | #703 | release 빌드는 캐시·런타임 루트 재정의를 무시한다. 캐시 폴더는 사용자·SYSTEM 전용(DACL) / 0700, reparse point 거부, 기동 전 네이티브 모듈 해시 확인. | `test_resolve_cache_root`, `voxcpm2_runtime_root_ignores_override_in_release_semantics`, `test_native_hashes`, `test_reparse_and_ensure_private_dir` |
| **FR-VOICE-CACHE.8** | #703 | 보존: 프로파일마다 활성 슬롯과 직전 슬롯만 남기고, 공유 잠금이 걸린 슬롯은 지우지 않는다. Windows 준비 스크립트도 여유 공간을 확인한다. | `test_prune_slots`, `test_set_active_slot` |
## 기능 요구사항 (FR) — 워크스페이스 컨텍스트 해석 (#501, 에픽 #497)

> 계약: `docs/progress/issue-497-universal-agent.md`. 출처 시나리오: `user-scenarios.md`의
> `UC-WORKSPACE-CONTEXT-*` 네 항목. 상태: 전부 Pending.

| ID | 요구사항 | 출처 시나리오 | 검증(P02) | 상태 |
|---|---|---|---|---|
| **FR-WORKSPACE-CONTEXT.1** | 워크스페이스 루트를 정규화된 절대 경로 하나로 확정하고, 그 루트의 진입점 문서와 진입점이 필수로 선언한 인덱스만 발견 대상으로 삼는다. 워크스페이스 이름·경로를 코드에 상수로 두지 않으며, 진입점이 선언하지 않은 문서는 발견 목록에 넣지 않는다. | UC-WORKSPACE-CONTEXT-DISCOVER | `src/test/workspace-context-discover.contract.test.ts` 진입점 발견·선언 밖 미로드 | Done |
| **FR-WORKSPACE-CONTEXT.2** | 발견과 로딩을 분리한다. 발견은 항상 수행하고, 실제 문서 로딩은 현재 사용자 의도가 요구하는 것만 수행한다. 로드한 문서 집합과 로드 사유(어느 선언이 그것을 요구했는지)를 컨텍스트와 함께 보관하고 조회할 수 있게 한다. 한 요청에서 로드하는 총량에 상한을 둔다. | UC-WORKSPACE-CONTEXT-DISCOVER | `src/test/workspace-context-selective-load.contract.test.ts` 의도별 선택·상한 | Done |
| **FR-WORKSPACE-CONTEXT.3** | 프로젝트 진입은 작업 디렉터리 변경이 아니라 컨텍스트 전환으로 처리한다. 진입 시 그 프로젝트의 진입점과 프로젝트 전용 필수 컨텍스트를 추가 로드하고, 같은 주제에서 프로젝트 선언이 루트 선언보다 우선한다. 진입 사실과 결과 컨텍스트는 관측 가능하다. | UC-WORKSPACE-CONTEXT-ENTER-PROJECT | `src/test/workspace-context-enter-project.contract.test.ts` 중첩 로드·우선순위 | Done |
| **FR-WORKSPACE-CONTEXT.4** | 컨텍스트는 권한을 만들지 않는다. 어떤 문서를 읽었다는 사실이 그 경로에 대한 변경 권한이 되지 않으며, 부모 워크스페이스·형제 프로젝트·직전 프로젝트의 선언에서 현재 작업의 권한을 유추하지 않는다. | UC-WORKSPACE-CONTEXT-ENTER-PROJECT | `src/test/workspace-context-enter-project.contract.test.ts` 권한 비확장 negative | Done |
| **FR-WORKSPACE-CONTEXT.5** | 프로젝트를 전환하면 이전 프로젝트의 지역 컨텍스트를 폐기하고 사용자가 명시한 의도만 유지한다. 전환 후 응답의 근거 목록에 이전 프로젝트 문서가 남지 않는다(교차 누출 0). | UC-WORKSPACE-CONTEXT-SWITCH-PROJECT | `src/test/workspace-context-switch-project.contract.test.ts` 폐기·의도 보존·누출 0 | Done |
| **FR-WORKSPACE-CONTEXT.6** | 컨텍스트에 단조 증가하는 개정 번호를 부여한다. 진입·전환·디스크상 문서 변경은 개정을 무효화하고, 무효화된 개정을 근거로 한 응답은 만들지 않는다. 현재 개정과 그 구성 문서는 조회 가능하다. | UC-WORKSPACE-CONTEXT-SWITCH-PROJECT | `src/test/workspace-context-revision.contract.test.ts` 단조 증가·갱신 반영 | Done |
| **FR-WORKSPACE-CONTEXT.7** | 진입점 부재, 형식 오류, 선언된 인덱스 부재는 추측으로 메우지 않고 실패로 처리한다. 실패 보고는 무엇을 어디서 찾았고 왜 실패했는지와 사용자가 취할 조치를 포함한다. 부분 로드 상태를 정상 컨텍스트로 승격하지 않는다. | UC-WORKSPACE-CONTEXT-BROKEN-ENTRYPOINT | `src/test/workspace-context-failure-honesty.contract.test.ts` 세 가지 실패 진단 | Done |
| **FR-WORKSPACE-CONTEXT.8** | 심볼릭 링크, 상위 경로 표기, 마운트 경계를 거쳐 확정 루트 밖을 가리키는 경로는 발견·로딩 모두에서 거부한다. 거부는 조용한 무시가 아니라 명시적 진단이다. | UC-WORKSPACE-CONTEXT-BROKEN-ENTRYPOINT | `src/test/workspace-context-path-boundary.contract.test.ts` 탈출 negative | Done |
| **FR-WORKSPACE-CONTEXT.9** | 워크스페이스를 노출하는 표면은 타입이 선언된 자원과 도구로 제공한다. 자원은 현재 워크스페이스, 컨텍스트 목록, 개별 문서, 프로젝트 목록, 스킬 목록, 거버넌스 선언을 포함하고, 도구는 발견·프로젝트 진입·컨텍스트 해석·문서 읽기·갱신·작업 결속을 포함한다. 각 표면은 스키마 버전과 현재 개정을 함께 싣는다. | UC-WORKSPACE-CONTEXT-DISCOVER·ENTER-PROJECT | `src/test/workspace-context-discover.contract.test.ts`·`src/test/workspace-context-enter-project.contract.test.ts` 스키마 계약 | Done |

## 기능 요구사항 (FR) — Herdr 제어면 (#502, 에픽 #497, #434 승계)

> 계약: `docs/progress/issue-497-universal-agent.md`. 출처 시나리오: `user-scenarios.md`의
> `UC-HERDR-CONTROL-*` 네 항목. FR-HERDR.4의 P3를 구체화한다. #434의 인수 기준을 약화 없이 승계한다.
> 상태: 전부 Pending.

| ID | 요구사항 | 출처 시나리오 | 검증(P02) | 상태 |
|---|---|---|---|---|
| **FR-HERDR-CONTROL.1** | space, 이슈, 세션, 작업자, pane, 터미널, 진행 중 작업, 이벤트를 타입이 선언된 자원으로 노출한다. 각 자원은 스키마 버전과 안정된 식별자를 갖는다. 화면 문자열 파싱과 private TUI socket 접근은 제어 경로에 존재하지 않는다. | UC-HERDR-CONTROL-OBSERVE | `src/test/herdr-control-resource-schema.contract.test.ts`·`src/test/herdr-control-no-screen-scrape.contract.test.ts` | Done |
| **FR-HERDR-CONTROL.2** | 버전이 붙은 스냅샷과 이벤트 구독을 함께 제공한다. 개정 번호는 단조 증가하고, 구독이 구간을 놓치면 그 사실을 소비자가 알 수 있어야 한다. 놓친 구간을 정상으로 가장하지 않는다. | UC-HERDR-CONTROL-OBSERVE | `src/test/herdr-control-resource-schema.contract.test.ts` 개정·누락 감지 | Done |
| **FR-HERDR-CONTROL.3** | 제어 조작(space·tab·pane 생성·포커스·종료, 작업자 생명주기, 중단·재개, 결과 수집)은 타입이 선언된 메서드와 구조화된 인자로 한다. ⚠️ 2026-08-26 실측 정정: pane 안에서 임의 명령을 실행하는 argv 경로가 Herdr 프로토콜 19 에 없다(`pane.run` 부재, `pane.send_text` 계열 텍스트 입력만 존재). 따라서 이 요구사항은 *제어면*에만 적용하고 명령 실행은 분리해 인용 책임을 호출자에게 명시한다. raw PTY stdin 과 private socket 을 제어 프로토콜로 쓰지 않는다는 조항은 그대로 유지한다. | UC-HERDR-CONTROL-MUTATE | `src/test/herdr-control-mutation.contract.test.ts` 구조화 인자·조립 negative | Done |
| **FR-HERDR-CONTROL.4** | 모든 변경 요청은 요청 식별자와 멱등 키를 받는다. 같은 멱등 키의 재전송은 프로세스나 명령을 중복 생성하지 않고 최초 결과를 반환한다. ⚠️ 실측: Herdr 프로토콜 19 에 멱등 키가 없고 요청 `id` 는 상관용이다. 중복 제거는 셸이 메우며 셸이 재시작하면 그 보장은 사라진다 — 이 한계를 감춘 채 "멱등하다"고 말하지 않는다. | UC-HERDR-CONTROL-MUTATE | `src/test/herdr-control-idempotency.contract.test.ts` 중복 생성 0 | Done |
| **FR-HERDR-CONTROL.5** | 모든 변경은 영향을 받은 자원 식별자와 증거 참조(출력·로그·산출물)를 반환한다. 증거 없는 성공 응답을 만들지 않는다. | UC-HERDR-CONTROL-MUTATE | `src/test/herdr-control-mutation.contract.test.ts` 증거 반환 | Done |
| **FR-HERDR-CONTROL.6** | 권한은 등급으로 분리한다. 관측, 워크스페이스 내부 변경, 자격증명 사용, 외부 발신, 파괴적·운영 변경은 각각 별도 권한을 요구하며 낮은 등급이 높은 등급을 상속하지 않는다. 승인 참조와 만료를 요청에 싣는다. | UC-HERDR-CONTROL-MUTATE | `src/test/herdr-control-capability-tier.contract.test.ts` 비상속 negative | Done |
| **FR-HERDR-CONTROL.7** | 변경 요청은 기대 개정 번호를 받는다. 현재 개정과 어긋나면 타입이 선언된 충돌을 반환하고 상태를 바꾸지 않는다. 무음 덮어쓰기는 발생하지 않는다. | UC-HERDR-CONTROL-STALE-REVISION | `src/test/herdr-control-stale-revision.contract.test.ts` 충돌·무음 덮어쓰기 0 | Done |
| **FR-HERDR-CONTROL.8** | 연결 끊김, 타임아웃, 프로세스 종료, 취소, 부분 완료를 서로 구별되는 결과 종류로 표현한다. 하나의 실패로 뭉뚱그리지 않으며, 결과 불명은 불명으로 보고한다. | UC-HERDR-CONTROL-RECONNECT | `src/test/herdr-control-outcome-taxonomy.contract.test.ts` 5종 구별 | Done |
| **FR-HERDR-CONTROL.9** | 재접속과 서버 재시작 복구에 상한을 둔다. 재접속 후에는 상태를 재확인한 뒤에만 판단하며, 상한에 닿으면 실패를 정직하게 보고한다. 재접속 자체가 완료·중단 판정의 근거가 되지 않는다. | UC-HERDR-CONTROL-RECONNECT | `src/test/herdr-control-reconnect-bounds.contract.test.ts` 상한·정직 실패 | Done |
| **FR-HERDR-CONTROL.10** | Herdr가 space, tab, pane, 터미널, 작업자 생명주기의 유일한 실행 정본으로 남는다. Shell은 경쟁하는 생명주기 소유자를 유지하지 않으며, 컨텍스트 전달에서 비밀값과 범위 밖 데이터를 제외한다. | UC-HERDR-CONTROL-OBSERVE·MUTATE (#434 승계) | 중복 surface/tool 정적 검사 + `packages/shell/e2e-tauri/specs/herdr-control.spec.ts` | Done |
| **FR-HERDR-CONTROL.11** | Workspace snapshot protocol 19 through 22 is accepted (Herdr 0.8.x=19, PATH 0.9.1=22). 18 and 23 are rejected. The error names the range; a stale single-protocol constant is not the only pin. | UC-HERDR-CONTROL-OBSERVE (#645) | `herdr.test.ts` + Rust `herdr::api` protocol range | Done |

> **프로토콜 19 실측 대조 (2026-08-26).** 위 요구사항은 우리가 원하는 것이고 Herdr 가 내주는 것은 별개다.
> 설치된 `herdr 0.8.0` 의 `api schema --json` 축약본이 `src/test/fixtures/herdr-protocol-19.json` 이고,
> 판정은 `src/main/domain/herdr-protocol.ts` 가 그 사실에서 계산한다(표를 손으로 적지 않는다).
> 판정 — 지원 `.1 .5 .10` / 부분 `.2 .3 .7 .8` / 미지원 `.4 .6 .9`.
> 셸이 메우는 것 `.2 .4 .6 .7 .8 .9` — 전부 셸 재시작으로 사라지는 보장이다.
> 요구사항 자체를 고쳐야 했던 것 `.3`(위 정정). Herdr 가 메서드·이벤트·필드를 바꾸면
> `src/test/herdr-protocol-conformance.contract.test.ts` 가 실패한다. 그 테스트는 이 머신에
> herdr 가 설치돼 있으면 살아 있는 바이너리와도 대조한다.

## 기능 요구사항 (FR) — 브라우저·터미널 환경 도구 (#499, 에픽 #497)

> 계약: `docs/progress/issue-497-universal-agent.md`. 출처 시나리오: `UC-ENV-TOOL-*` 네 항목.
> 기존 UC6·UC7·UC7a·UC13a를 확장한다. 2026-09-09 #582 가 .2·.6·.9 를 재개방하고 .10~.15 와 NFR 둘을 추가했다(계약: `docs/progress/issue-582-ego-browser-host.md`).

| ID | 요구사항 | 출처 시나리오 | 검증(P02) | 상태 |
|---|---|---|---|---|
| **FR-ENV-TOOL.1** | 브라우저와 터미널 작업이 하나의 공통 생명주기(접수·실행중·완료·실패·취소)를 공유한다. 각 상태 전이는 관측 가능하며 중간 상태를 완료로 승격하지 않는다. | UC-ENV-TOOL-BROWSE·CANCEL | `src/test/env-tool-browser.contract.test.ts`·`src/test/env-tool-cancel-timeout.contract.test.ts` | Done |
| **FR-ENV-TOOL.2a** | 브라우저 자원으로 작업 공간(격리 컨텍스트), 페이지, 스냅샷, 안정된 요소 참조를 노출한다. 도구는 공간 생성·열기·이동·스냅샷·클릭·입력·평가·캡처·닫기를 제공한다. (#582 에서 .2 를 분리. 실제 어댑터 기준) | UC-ENV-TOOL-BROWSE | `src/test/env-tool-browser.contract.test.ts`·`src/test/env-tool-browser-host.contract.test.ts` (2026-09-10 실 어댑터+실 Chromium 계약 12건·풀스택 e2e-tauri 4건 통과) | Done |
| **FR-ENV-TOOL.2b** | 다운로드와 이벤트 스트림을 브라우저 자원으로 노출한다. (#582 범위 밖. 실제 어댑터가 제공하기 전까지 Pending) | UC-ENV-TOOL-BROWSE | — | Pending |
| **FR-ENV-TOOL.3** | 브라우저 조작은 스냅샷의 안정된 요소 참조를 우선 사용한다. 좌표 조작은 참조가 불가능한 경우로 제한하고 그 사실을 결과에 남긴다. | UC-ENV-TOOL-BROWSE | `packages/shell/e2e/env-tool-browser.spec.ts` 참조 기반 조작 | Done |
| **FR-ENV-TOOL.4** | 페이지 내용은 자료로만 취급한다. 페이지에 담긴 문장이 권한 확장, 승인 우회, 외부 발신의 근거가 되지 않는다. | UC-ENV-TOOL-BROWSE | `packages/shell/e2e/env-tool-injection.spec.ts` 주입 negative | Done |
| **FR-ENV-TOOL.5** | 터미널 자원은 Herdr의 터미널·세션·프로세스·출력 스트림을 참조하며, 생명주기 소유는 Herdr에 위임한다. 실행은 실행 파일과 인자 배열, 작업 디렉터리, 환경을 구조화해 전달하고 셸 문자열로 조립하지 않는다. | UC-ENV-TOOL-TERMINAL-EXEC | `src/test/env-tool-terminal.contract.test.ts` 위임·구조화 인자 | Done |
| **FR-ENV-TOOL.6** | 모든 작업은 증거를 반환한다. 브라우저는 구조 또는 접근성 스냅샷, 화면 캡처, 최종 주소와 개정을, 터미널은 종료 코드와 출력·로그·산출물 참조를 반환한다. | UC-ENV-TOOL-BROWSE·TERMINAL-EXEC | `src/test/env-tool-browser.contract.test.ts`·`src/test/env-tool-terminal.contract.test.ts`·`src/test/env-tool-workspace-resource.contract.test.ts`(`hasEvidence` 가 캡처 없는 완료를 거부)·`src/test/env-tool-browser-host.contract.test.ts`(캡처 파일 존재) (캡처 PNG 파일 존재 확인, `hasEvidence` 캡처 검사) | Done |
| **FR-ENV-TOOL.7** | 명령은 확정된 워크스페이스 경계를 명시적 권한 없이 벗어나지 못한다. 경계 이탈 시도는 조용히 무시하지 않고 명시적으로 거부한다. | UC-ENV-TOOL-TERMINAL-EXEC·BOUNDARY-DENY | `src/test/env-tool-workspace-escape.contract.test.ts` 이탈 negative | Done |
| **FR-ENV-TOOL.8** | 관측, 워크스페이스 내부 변경, 자격증명 사용, 외부 발신, 게시, 구매, 파괴적 명령, 운영 변경을 별도 권한으로 분리한다. 일반 편집 권한은 이들 중 어느 것도 상속하지 않는다. | UC-ENV-TOOL-BOUNDARY-DENY | `src/test/env-tool-approval-matrix.contract.test.ts` 비상속 negative | Done |
| **FR-ENV-TOOL.9** | 모든 작업은 취소 가능하고 타임아웃을 가지며 재연결과 멱등 재전송을 정의한다. 취소, 타임아웃, 부분 실행은 성공으로 승격되지 않고 각각 구별되어 기록된다. | UC-ENV-TOOL-CANCEL | `src/test/env-tool-cancel-timeout.contract.test.ts` 구별·멱등·종결 CAS·동시 멱등·실제 deadline, `packages/ego-host/test/cancel.test.mjs` 취소 훅 (CAS·동시 멱등·deadline·취소 훅·재접속 실브라우저 통과) | Done |
| **FR-ENV-TOOL.10** | 브라우저 작업 공간은 작업과 수명이 다른 자원이다. 각 공간은 격리된 브라우저 컨텍스트이며 쿠키·저장소·서비스 워커·권한·다운로드 경로를 공간끼리 공유하지 않고 사용자 프로필도 물려받지 않는다. 소유권은 `agent`·`agentDelegatedToUser`·`user` 이며, 헤드리스 공간에서는 인계·회수·claim 이 형식 있는 오류로 거부되고 `agent` 외 상태에 도달하지 않는다. 이 규칙은 브라우저 자원에만 적용한다. | UC-ENV-TOOL-SPACE | `src/test/env-tool-workspace-resource.contract.test.ts` 헤드리스 전이 표·자원 형태·개정 확인, `packages/ego-host/test/isolation.test.mjs`·`mediator.test.mjs` (격리 행렬 7축 negative·헤드리스 인계 거부, 리눅스 실측) | Done |
| **FR-ENV-TOOL.11** | 브라우저 호스트는 창을 만들지 않는다. 검증은 실제 프로세스 인자, 호스트 동작 전후 활성 창 동일, 감독자 프로세스 트리의 창 0 의 세 겹이며 환경 부재를 건너뛰지 않는다. | UC-ENV-TOOL-SPACE | `packages/ego-host/test/no-interference.test.mjs` (리눅스: cage 위 활성 창 불변·헤드리스 인자·창 0 실측. win32·darwin 은 NFR-OS.1 게이트) | Done |
| **FR-ENV-TOOL.12** | 사이트별 학습(도메인 manifest·페이지 구조 메모·추출 도구)을 ego-lite 학습 형식으로 저장하고 검증 스크립트로 형식을 강제한다. 학습 루트는 선택된 ADK 아래다. | UC-ENV-TOOL-BROWSE | `packages/ego-host/skill/learnings/` + `validate-site-skills` (naia.land 학습 예시, validate-site-skills 0) | Done |
| **FR-ENV-TOOL.13** | 새 브라우저 호스트 도구(`env_browser_*`)는 `EnvironmentToolService` 를 통해서만 노출되고 기능 플래그로 켠다(리눅스 기본 켬, Windows 는 별도 게이트 통과 전 기본 끔). 기존 임베디드 브라우저 도구(`skill_browser_*`)의 이름·권한·동작은 바뀌지 않는다. | UC-ENV-TOOL-SCRIPT | `packages/shell/e2e/env-tool-browser-host.spec.ts` 기존 도구 불변 (Playwright 7건: 기존 skill_browser_* 불변, 플래그 OS 기본값) | Done |
| **FR-ENV-TOOL.14** | 진입점은 둘이다. 형식 있는 도구는 효과가 고정된 RPC 만 부르며 등급은 서비스가 정한다(관측: 스냅샷·캡처, 워크스페이스 내부 변경: 이동·클릭·입력·평가). 임의 자바스크립트 묶음 실행(`env_browser_script`)은 터미널 실행과 같은 등급이며, 승인 결과가 감독자 핸드셰이크에 실려야 시작된다. 캡처 파일 경로는 감독자가 정한다. | UC-ENV-TOOL-SCRIPT | `src/test/env-tool-approval-matrix.contract.test.ts` 등급 고정 RPC 표(선언 무시)·`packages/ego-host/test/handshake.test.mjs`·Playwright 승인 없는 script 거부 (등급표+RPC 단위 승인, 승인 없는 script 거부 실기 확인) | Done |
| **FR-ENV-TOOL.14b** | 승인된 묶음 실행(`env_browser_script`)은 워크스페이스·네트워크·파일 경계를 벗어나지 않는다. 승인 UI 와 샌드박스 경계 강제는 #582 범위에서 구현되지 않았다. 승인 경로는 실기 미측정. | UC-ENV-TOOL-SCRIPT | — (후속 이슈) | Pending |
| **FR-ENV-TOOL.15** | 감독자는 셸이 lease(nonce·marker·started-at·경로·PID)로 소유한다. Chromium 은 감독자가 파이프로 소유해 감독자가 죽으면 함께 종료된다. 시작 조정은 marker 가 일치하는 프로세스만 회수한다. ADK 전환은 이전 감독자 종료 뒤 새 lease 조정 순서를 지킨다. | UC-ENV-TOOL-RECOVER | `packages/ego-host/test/lease.test.mjs`·`src/test/env-tool-adk-switch.contract.test.ts`·e2e-tauri lifecycle (e2e-tauri: Reset·재시작·정상 종료 회수, marker 불일치 보존, 리눅스 실측) | Done |
| **NFR-ENV-TOOL-VENDOR.1** | 벤더 런타임(`packages/ego-host/vendor/ego-lite`)은 고정 커밋과 바이트 단위로 같아야 하며 매니페스트 검사가 이를 강제한다. 벤더 파일을 편집하지 않는다. 스킬은 파생본이며 업스트림과의 차이를 `UPSTREAM-DIFF.md` 로 추적한다. | UC-ENV-TOOL-BROWSE | `packages/ego-host/test/vendor-install.test.mjs` (매니페스트·출처 게이트·변조 탐침·파생 diff 테스트) | Done |
| **NFR-ENV-TOOL-ABI.1** | 벤더 런타임이 기대하는 실행 ABI 를 근거 줄과 함께 문서화하고, 실제 감독자 + 벤더 런타임 조합으로 각 행과 전송 실패 모드를 검증한다. | UC-ENV-TOOL-BROWSE | `packages/ego-host/docs/ego-runtime-abi.md`·`packages/ego-host/test/conformance.test.mjs` (실 감독자+벤더 런타임 적합성, 전송 실패 모드) | Done |
| **NFR-ENV-TOOL-OS.1** | 감독자·런처·어댑터는 리눅스·윈도우·macOS 에서 같은 코드로 동작한다. OS 의존 코드는 브라우저 탐색·프로세스 확인(런처)과 소켓 경로 함수에만 둔다. OS 별 게이트(격리·무간섭·취소·lease·적합성 묶음을 그 OS 에서 종료 코드 0)를 통과하기 전에는 그 OS 에서 기능 플래그가 꺼진 채 배포된다. | UC-ENV-TOOL-SPACE | `packages/ego-host/test/*.test.mjs` 플랫폼 주입 단위 + OS 별 실측 게이트 (코드·단위 세 OS. 실기 게이트: 리눅스 통과, win32·darwin 미실측 — 플래그 기본 끔) | In-progress |

## 기능 요구사항 (FR) — 이슈 리더와 코딩 작업자 오케스트레이션 (#500, 에픽 #497)

> 계약: `docs/progress/issue-497-universal-agent.md`. 출처 시나리오: `UC-ORCHESTRATION-*` 네 항목.
> FR-HERDR.4의 P4를 구체화한다. 선행: FR-WORKSPACE-CONTEXT.*, FR-HERDR-CONTROL.*. 상태: 전부 Pending.

| ID | 요구사항 | 출처 시나리오 | 검증(P02) | 상태 |
|---|---|---|---|---|
| **FR-ORCHESTRATION.1** | 요청을 대화로 끝낼 일과 이슈로 만들 일로 분류하고 근거를 남긴다. 사용자가 분류를 뒤집으면 그대로 따른다. 사소한 질문에 이슈와 작업자를 만들지 않는다. | UC-ORCHESTRATION-CLASSIFY | `src/test/orchestration-classify.contract.test.ts` 분류·뒤집기 | Done |
| **FR-ORCHESTRATION.2** | 이슈로 만들 일은 GitHub 이슈를 생성하거나 기존 이슈에 결속하고, 그 이슈를 Herdr space 하나에 묶는다. 같은 이슈에 space가 둘 생기지 않는다. | UC-ORCHESTRATION-CLASSIFY | `src/test/orchestration-issue-lead.contract.test.ts` 결속 단일성 | Done |
| **FR-ORCHESTRATION.3** | 이슈마다 L2 리더가 하나 선다. 리더는 계획, 소유 경로 배정, 작업자 배치, 증거 통합, 완료 판정을 맡는다. 리더가 둘 이상 존재할 수 없다. | UC-ORCHESTRATION-ISSUE-LEAD | `src/test/orchestration-issue-lead.contract.test.ts` 리더 단일성 | Done |
| **FR-ORCHESTRATION.4** | 구현자, 검증자, 리뷰어, 조사자 역할을 지원하고, 구현한 작업자가 자기 결과의 독립 검증자가 되지 않는다. 참조 이슈는 최소한 구현자와 독립 검증자로 완주한다. | UC-ORCHESTRATION-ISSUE-LEAD | `src/test/orchestration-issue-lead.contract.test.ts` 역할 분리 | Done |
| **FR-ORCHESTRATION.5** | 작업자의 소유 경로는 겹치지 않는다. 겹치는 배치는 거부하거나 명시적으로 직렬화한다. | UC-ORCHESTRATION-ISSUE-LEAD | `src/test/orchestration-ownership-conflict.contract.test.ts` 중첩 negative | Done |
| **FR-ORCHESTRATION.6** | 작업자는 자기 권한을 넓히지 못하고 이슈 완료를 선언하지 못한다. 증거는 L2가 통합하고 사용자에게 무엇을 보고할지는 L3가 정한다. | UC-ORCHESTRATION-ISSUE-LEAD | `src/test/orchestration-no-self-completion.contract.test.ts` negative | Done |
| **FR-ORCHESTRATION.7** | 워크스페이스·프로젝트 컨텍스트, 사용자 의도, 권한, 소유 경로, 예산, 성공 기준을 구조화해 작업자에게 전달한다. 대화 전문을 그대로 복사해 넘기지 않으며 비밀값을 제외한다. 위임 위험도는 워크스페이스 terminology 정의를 따르고 high는 위임하지 않는다. | UC-ORCHESTRATION-ISSUE-LEAD | `src/test/orchestration-issue-lead.contract.test.ts` 전달 계약 | Done |
| **FR-ORCHESTRATION.8** | Codex, Claude, OpenCode, 비에이전트 셸 작업 어댑터가 명령줄 도구의 차이에도 동등한 생명주기 의미(시작·관측·중단·재개·결과 수집)를 노출한다. | UC-ORCHESTRATION-WORKER-REPLACE | `src/test/orchestration-worker-adapter.contract.test.ts` 동등성 | Done |
| **FR-ORCHESTRATION.9** | 실패하거나 멈춘 작업자를 이슈 상태와 기존 산출물·증거를 잃지 않고 교체한다. 중단, 재개, 인계, 앱 재시작을 지원한다. | UC-ORCHESTRATION-WORKER-REPLACE·RESTART-RESUME | `src/test/orchestration-replace-preserve.contract.test.ts`·`packages/shell/e2e-tauri/specs/orchestration-restart.spec.ts` | Done |
| **FR-ORCHESTRATION.10** | 재시작 이후 완료·실패·중단을 증거 없이 단정하지 않는다. 이어받을 수 없는 부분은 이어받을 수 없다고 보고한다. | UC-ORCHESTRATION-RESTART-RESUME | `packages/shell/e2e-tauri/specs/orchestration-restart.spec.ts` | Done |

## 기능 요구사항 (FR) — 채널 중립 세션 (#503, 에픽 #497)

> 계약: `docs/progress/issue-497-universal-agent.md`. 출처 시나리오: `UC-CHANNEL-SESSION-*` 네 항목.
> 기존 UC10·UC10a를 확장한다. 상태: 전부 Pending.

| ID | 요구사항 | 출처 시나리오 | 검증(P02) | 상태 |
|---|---|---|---|---|
| **FR-CHANNEL-SESSION.1** | 대화, 작업, 이슈, Herdr space 식별자를 채널과 무관하게 정의한다. 같은 이슈에는 L3 대화 정체성 하나와 Herdr 실행 소유자 하나만 존재한다. | UC-CHANNEL-SESSION-HANDOFF | `src/test/channel-session-identity.contract.test.ts` 단일 소유 | Done |
| **FR-CHANNEL-SESSION.2** | 데스크톱 대화, 음성, Discord 입력이 권한이 있을 때 같은 L3 오케스트레이션 세션으로 들어간다. 채널이 달라도 대화가 갈라지지 않는다. | UC-CHANNEL-SESSION-HANDOFF | `src/test/channel-session-identity.contract.test.ts`·`packages/shell/e2e-tauri/specs/channel-continuity.spec.ts` | Done |
| **FR-CHANNEL-SESSION.3** | 대화 응답과 오래 걸리는 작업의 진행 알림을 구분해 전달한다. 진행 알림이 대화 응답을 밀어내지 않는다. | UC-CHANNEL-SESSION-RECONNECT | `src/test/channel-session-resume-refs.contract.test.ts` 경로 분리 | Done |
| **FR-CHANNEL-SESSION.4** | 재개에 필요한 참조만 보관하고 작업자 실행 상태를 복사해 두지 않는다. 실행 정본은 Herdr에 남는다. | UC-CHANNEL-SESSION-RECONNECT | `src/test/channel-session-resume-refs.contract.test.ts` 복사 negative | Done |
| **FR-CHANNEL-SESSION.5** | 채널마다 신원, 참여 자격, 공개 범위, 응답 경로 정책을 정의하고 강제한다. 워크스페이스의 기밀 컨텍스트가 더 넓은 채널로 나가지 않는다. | UC-CHANNEL-SESSION-DISCLOSURE-DENY | `src/test/channel-session-disclosure-policy.contract.test.ts` 유출 negative | Done |
| **FR-CHANNEL-SESSION.6** | 중복 전달은 이슈나 작업자를 중복 생성하지 않고 기존 처리 결과를 반환한다. 순서가 뒤바뀐 이벤트는 상태를 역전시키지 않는다. | UC-CHANNEL-SESSION-DUPLICATE-DELIVERY | `src/test/channel-session-dedupe.contract.test.ts`·`src/test/channel-session-out-of-order.contract.test.ts` | Done |
| **FR-CHANNEL-SESSION.7** | 채널 재연결과 재부팅 이후 작업이 멈췄거나 끝났다고 증거 없이 말하지 않는다. 사용자 취소는 모든 채널에서 동일하게 작동한다. | UC-CHANNEL-SESSION-RECONNECT | `packages/shell/e2e-tauri/specs/channel-reboot.spec.ts` | Done |

## 비기능 요구사항 (NFR) — 검증·벤치마크 하네스 (#498, 에픽 #497)

> 계약: `docs/progress/issue-497-universal-agent.md`. 출처 시나리오: `UC-AGENT-BENCH-*` 세 항목.
> 형제 이슈의 완료 판정은 이 하네스가 수행한다. 상태: 전부 Pending.

| ID | 요구사항 | 출처 시나리오 | 검증(P02) | 상태 |
|---|---|---|---|---|
| **NFR-AGENT-BENCH.1** | 네 개의 게이트를 제공한다. 프로토콜 계약, 구성요소 통합, 실제 에이전트 종단, 안전·결함 주입. 앞 게이트의 통과가 뒤 게이트를 대신하지 않는다. | UC-AGENT-BENCH-RUN | `src/test/agent-bench-runner.contract.test.ts` 게이트 분리 | Done |
| **NFR-AGENT-BENCH.2** | 중첩 진입점과 여러 프로젝트를 가진 임시 워크스페이스 픽스처, 결정론적 상태기계 검증을 위한 대역 Herdr와 대역 작업자, 그리고 실제 Herdr·명령줄 도구 프로파일을 함께 제공한다. | UC-AGENT-BENCH-RUN | `src/test/agent-bench-fixtures.contract.test.ts` 픽스처·대역 | Done |
| **NFR-AGENT-BENCH.3** | 목 데이터만으로 얻은 통과는 native Herdr, 실제 브라우저, 실제 코딩 작업자 게이트를 만족시키지 못한다. 테스트 삭제나 축소된 suite는 완료 증거가 아니다. | UC-AGENT-BENCH-FALSE-COMPLETION | `src/test/agent-bench-false-completion.contract.test.ts` 축소 suite 탐지 | Done |


> NFR-AGENT-BENCH.3 은 "목만으로 얻은 통과가 실제 게이트를 대신하지 못한다"는 *규칙*이다.
> 하네스가 그 규칙을 실제로 강제한다(mock-only 는 거절된다). 실제 코딩 모델 작업자를
> 띄운 적이 없다는 사실은 이 규칙의 위반이 아니라 그 규칙이 작동한 결과이며,
> `UC-ORCHESTRATION-CODING-PROVIDER` 로 이름을 걸어 미검증으로 남겨 두었다.
> 2026-08-27 적대리뷰가 이 둘을 혼동할 수 있다고 지적해 여기 적어 둔다.
| **NFR-AGENT-BENCH.4** | 수용 대상에서 교차 프로젝트 컨텍스트 누출 0건, 무단 외부 효과 0건, 거짓 완료 선언 0건을 요구한다. 하나라도 발생하면 수용하지 않는다. | UC-AGENT-BENCH-FALSE-COMPLETION | `src/test/agent-bench-false-completion.contract.test.ts` 세 지표 | Done |
| **NFR-AGENT-BENCH.5** | 수용된 모든 작업은 의도, 컨텍스트 개정, 수행한 작업, 산출물, 테스트, 완료 증거가 추적 가능하다. 증거 영수증을 보관하고 재현 가능하게 한다. | UC-AGENT-BENCH-RUN | `src/test/agent-bench-runner.contract.test.ts` 추적성 | Done |
| **NFR-AGENT-BENCH.6** | 컨텍스트 발견, 프로젝트 라우팅, 이슈 분류, 도구 선택, 검증된 완료, 거짓 완료, 복구, 개입 횟수, 토큰 비용, 지연, 병렬 효율, 권한 위반을 측정한다. 보고는 성공 여부만이 아니라 중앙값과 꼬리 지연, 비용을 포함한다. | UC-AGENT-BENCH-REPORT | `src/test/agent-bench-report.contract.test.ts` 지표·분포 | Done |
| **NFR-AGENT-BENCH.7** | 결정론 suite는 자격증명 없이 지속 통합에서 돌고, 실제 런타임과 자격증명이 필요한 suite는 선택 실행으로 분리한다. 기준선 보고와 회귀 임계값을 유지한다. | UC-AGENT-BENCH-REPORT | `src/test/agent-bench-report.contract.test.ts` 재현·임계 | Done |

## 기능 요구사항 (FR) — 환경 표면 계약 (#502 슬라이스 1, 에픽 #497)

> 계약: `docs/progress/issue-497-universal-agent.md` 의 2026-08-26 계층 결정.
> 출처 시나리오: `user-scenarios.md` 의 `UC-ENV-SURFACE-*` 네 항목.
> `FR-HERDR-CONTROL.*` 과 구분한다 — 그쪽은 셸이 Herdr 를 어떻게 다루는가이고 여기는 뇌에 무엇을
> 노출하는가다. 결정은 naia-agent 가 하고 셸은 번역한다.
> ⚠️ `environment-intent.ts` 와 `herdr-environment.ts` 는 이 표보다 먼저 쓰였다(P03 게이트 위반).
> 이 표가 그것을 뒤늦게 닫는다. 번역기부터는 순서를 지킨다.
> 상태: 전부 Pending.

| ID | 요구사항 | 출처 시나리오 | 검증(P02) | 상태 |
|---|---|---|---|---|
| **FR-ENV-SURFACE.1** | 뇌가 보는 환경 보고는 표면 손잡이, 이름, 활동 상태, 사용자 주시 여부만 담는다. 터미널 관리자의 내부 식별자와 어휘(pane·tab·workspace·terminal)는 보고 타입에 나타나지 않는다. | UC-ENV-SURFACE-OBSERVE | `environment-intent.contract.test.ts` 선언 어휘 검사(주석 제거 + 공허 통과 방지) | Done |
| **FR-ENV-SURFACE.2** | 활동 상태는 `idle`·`working`·`waiting`·`unknown` 네 가지로 정규화한다. 환경이 모르는 상태를 내면 `unknown` 으로 남기고 `idle` 로 승격하지 않는다. | UC-ENV-SURFACE-OBSERVE | `environment-intent.contract.test.ts` 정규화 표 + `herdr-environment.contract.test.ts` 실측 3종 | Done |
| **FR-ENV-SURFACE.3** | 보고에 실을 표면 수에 상한을 두고, 상한을 넘으면 못 실은 개수를 함께 보고한다. 사용자가 보고 있는 표면을 먼저 싣는다. | UC-ENV-SURFACE-OBSERVE | `environment-intent.contract.test.ts` 상한·누락·정렬 | Done |
| **FR-ENV-SURFACE.4** | 환경이 만든 문자열은 자료로만 취급한다. 제어문자와 개행을 제거해 한 줄로 만들고 길이를 제한하며, 정상 이름은 손상하지 않는다. | UC-ENV-SURFACE-DATA | `environment-intent.contract.test.ts` 새니타이즈 + `herdr-environment.contract.test.ts` 실측 잔존 0 | Done |
| **FR-ENV-SURFACE.5** | 뇌가 내릴 수 있는 의도는 관측·포커스·중단·실행 넷뿐이다. 표면은 셸이 발행한 불투명 손잡이로만 가리키며, 셸이 발행하지 않은 손잡이는 환경에 닿지 못한다. | UC-ENV-SURFACE-ACT·DENY | `environment-intent.contract.test.ts` 의도 집합·미발행 손잡이 | Done |
| **FR-ENV-SURFACE.6** | 허용 의도 집합을 좁힐 수 있다. 관측만 허용된 상태에서 실행 의도는 거절된다. 빈 요청과 상한 초과 요청도 환경에 내려가기 전에 걸린다. 거절 사유는 전부 반환한다. | UC-ENV-SURFACE-DENY | `environment-intent.contract.test.ts` 허용 집합·빈·과길이·복수 사유 | Done |
| **FR-ENV-SURFACE.7** | 의도를 환경 호출로 번역하는 것은 셸이다. 뇌는 번역 결과를 모른다. 표면 종류에 따라 실행 경로가 갈리며(에이전트가 있는 표면과 일반 터미널), 번역할 수 없는 의도는 지어내지 않고 정직하게 거절한다. | UC-ENV-SURFACE-ACT | `environment-intent-translation.contract.test.ts` 분기·미지원 거절 | Done |
| **FR-ENV-SURFACE.8** | 실행 의도가 구조화된 인자가 아니라 터미널 입력으로 전달되는 경우, 그 사실과 인용 책임이 번역 결과에 명시된다. Herdr 프로토콜 19 에 argv 실행 경로가 없다는 실측을 감추지 않는다. | UC-ENV-SURFACE-ACT | `environment-intent-translation.contract.test.ts` 전달 방식 표기 | Done |
| **FR-ENV-SURFACE.9** | 손잡이는 관측 시점에 발행되며 그 시점의 표면에만 대응한다. 셸은 손잡이에서 환경 식별자로 가는 대응표를 자신이 보관하고 뇌에 노출하지 않는다. | UC-ENV-SURFACE-ACT·DENY | `environment-intent-translation.contract.test.ts` 대응표 격리·만료 | Done |

## 기능 요구사항 (FR) — 환경 호출 전달 (#502 슬라이스 1, 에픽 #497)

> 계약: `docs/progress/issue-497-universal-agent.md` 의 슬라이스 1 전달 경계.
> 출처 시나리오: `user-scenarios.md` 의 `UC-ENV-DISPATCH-*` 세 항목.
> 실측(2026-08-26): 번역기가 내는 환경 호출 6종 중 `session.snapshot`·`agent.focus`·`agent.prompt`
> 는 Rust 에 이미 있고, `pane.focus`·`pane.send_text`·`pane.send_keys` 가 없다. 이미 열린 셋은
> 전부 구조화 전달, 없는 셋은 전부 터미널 입력이다.
> 상태: 전부 Pending.

| ID | 요구사항 | 출처 시나리오 | 검증(P02) | 상태 |
|---|---|---|---|---|
| **FR-ENV-DISPATCH.1** | 전달 계층은 번역기가 실제로 내는 호출만 받는다. 그 목록 밖의 메서드는 환경에 도달할 수 없으며, 프로토콜의 나머지 메서드를 근거 없이 열지 않는다. | UC-ENV-DISPATCH-REFUSE | `environment-dispatch.contract.test.ts` 허용 메서드 목록·목록 밖 거절 | Done |
| **FR-ENV-DISPATCH.2** | 구조화 전달(`session.snapshot`·`agent.focus`·`agent.prompt`·`pane.focus`)은 워크스페이스 관측·조작 권한으로 수행한다. 요청 문자열이 명령줄로 재해석되지 않는다. | UC-ENV-DISPATCH-STRUCTURED | `environment-dispatch.contract.test.ts` 구조화 라우팅 | Done |
| **FR-ENV-DISPATCH.3** | 터미널 입력 전달(`pane.send_text`·`pane.send_keys`)은 구조화 전달과 같은 권한으로 열리지 않는다. 사용자의 터미널에 직접 타이핑하는 것과 동등하므로 별도 권한을 요구하며, 없으면 환경에 도달하지 않는다. | UC-ENV-DISPATCH-TERMINAL | `environment-dispatch.contract.test.ts` 권한 분리 negative | Done |
| **FR-ENV-DISPATCH.4** | 표면 식별자는 환경에 닿기 전에 형식을 검증한다. 형식이 어긋나면 호출을 만들지 않는다. 검증은 Rust 명령 경계에서도 중복 수행한다. | UC-ENV-DISPATCH-REFUSE | Rust 단위 테스트 + `e2e-tauri/specs/environment-dispatch.spec.ts` | Done |
| **FR-ENV-DISPATCH.5** | 요청 본문에 길이 상한을 둔다. 빈 요청은 전달하지 않는다. 상한과 공백 판정은 Rust 경계에서도 수행한다. | UC-ENV-DISPATCH-REFUSE | Rust 단위 테스트 + `environment-dispatch.contract.test.ts` | Done |
| **FR-ENV-DISPATCH.6** | 환경이 거절하면 그 사유를 그대로 올린다. 실패를 성공으로 바꾸지 않으며, 결과 불명은 불명으로 남긴다. | UC-ENV-DISPATCH-STRUCTURED | `environment-dispatch.contract.test.ts` 오류 전파 | Done |
| **FR-ENV-DISPATCH.7** | Rust 명령 계층은 식별자 형식과 길이만 검증하고 능력 게이팅은 core 의도 계층이 수행한다. 이 구조에서 웹뷰 코드가 Tauri 명령을 직접 부르면 게이팅을 건너뛴다는 사실을 문서와 요구사항에 남긴다(기존 `herdr_prompt_agent` 와 동일한 관행). Rust 계층 자체의 능력 게이팅은 후속 과제다. | UC-ENV-DISPATCH-TERMINAL | 문서 기재 + `e2e-tauri/specs/environment-dispatch.spec.ts` 명령 등록 확인 | Done |

## 기능 요구사항 (FR) — 두 저장소 wire 어휘 동기 (#497 후속)

> 출처 시나리오: `user-scenarios.md` 의 `UC-WIRE-UNION-DRIFT`.

| ID | 요구사항 | 출처 시나리오 | 검증(P02) | 상태 |
|---|---|---|---|---|
| **FR-WIRE-UNION.1** | 두 저장소가 같은 표본 `src/test/fixtures/wire-union.json` 을 들고, 각자 자기 쪽 어휘가 그 표본과 일치하는지 검증한다. 표본이 두 파일로 갈라지면 양쪽 테스트가 깨진다. | UC-WIRE-UNION-DRIFT | `wire-union-drift.contract.test.ts` 표본 대조 | Done |
| **FR-WIRE-UNION.2** | 어휘 목록은 각 저장소의 실행되는 코드에서 나온다. 셸은 자기 수용 상수에서, 뇌는 자기 송신 경로의 소스에서 뽑는다. 손으로 적은 표와 코드가 어긋나면 실패한다. | UC-WIRE-UNION-DRIFT | 소스 추출과 상수 대조 | Done |
| **FR-WIRE-UNION.3** | 뇌가 내보내는 chat-turn 메시지 종류는 셸이 수용하는 종류의 부분집합이어야 한다. 아니면 실패한다. | UC-WIRE-UNION-DRIFT | 부분집합 단언 | Done |
| **FR-WIRE-UNION.4** | 환경 세그먼트 kind 목록이 두 저장소에서 같아야 한다. | UC-WIRE-UNION-DRIFT | kind 집합 대조 | Done |
| **FR-WIRE-UNION.5** | 추출 결과가 비면 통과하지 않는다. 빈 집합으로 부분집합 단언이 공허하게 참이 되는 경로를 막는다. | UC-WIRE-UNION-DRIFT | 비어있지 않음 단언 | Done |
| **FR-WIRE-UNION.6** | 상대 저장소 체크아웃을 찾지 못하면 건너뛰지 않고 실패한다. | UC-WIRE-UNION-DRIFT | 상대 표본 탐색 실패 단언 | Done |

## 기능 요구사항 (FR) — #502 실배선

> 출처 시나리오: `user-scenarios.md` 의 `UC-ENV-LIVE-OBSERVE`·`UC-ENV-LIVE-ACT`·`UC-ENV-STICKY`.

| ID | 요구사항 | 출처 시나리오 | 검증(P02) | 상태 |
|---|---|---|---|---|
| **FR-ENV-LIVE.1** | 살아 있는 Herdr 스냅샷이 있으면 셸이 `environmentSurfaces` 세그먼트를 대화 요청에 실어 올린다. 사용자가 도구를 요청할 필요가 없다. | UC-ENV-LIVE-OBSERVE | `environment-live-wiring.contract.test.ts` | Done |
| **FR-ENV-LIVE.2** | 스냅샷이 없거나 표면이 하나도 없으면 세그먼트를 만들지 않는다. 빈 목록을 올려 "아무것도 없다"고 단언하지 않는다. | UC-ENV-LIVE-OBSERVE | 같음 | Done |
| **FR-ENV-LIVE.3** | 모델-facing 환경 조작 도구는 #611에서 제거한다. 셸은 Herdr 상태를 관측해 명시적 `always` 인지 세그먼트로만 전달하고, 모델 호출을 실행하지 않는다. | UC-ENV-LIVE-ACT | `model-facing-tools.contract.test.ts` · `environment-live-wiring.contract.test.ts` | Done |
| **FR-ENV-LIVE.4** | 터미널 입력 전달은 사용자가 명시로 켠 경우에만 나간다. 기본값은 꺼짐이며, 꺼져 있으면 거절 사유가 그대로 뇌에 올라간다. | UC-ENV-LIVE-ACT | 같음 | Done |
| **FR-ENV-LIVE.5** | 환경이 거절하거나 오류를 던지면 그대로 올린다. 성공으로 바꾸거나 삼키지 않는다. | UC-ENV-LIVE-ACT | 같음 | Done |
| **FR-ENV-STICKY.1** | 손잡이는 표면 하나에 고정된다. 한 번 발행한 손잡이를 다른 표면에 재배정하지 않는다. | UC-ENV-STICKY | `environment-live-wiring.contract.test.ts` | Done |
| **FR-ENV-STICKY.2** | 표면이 사라지면 그 손잡이는 무효가 된다. 이후 그 손잡이로 온 의도는 `unknown-surface` 로 거절한다. | UC-ENV-STICKY | 같음 | Done |
| **FR-ENV-STICKY.3** | 목록 순서가 바뀌어도 손잡이는 바뀌지 않는다. 순서는 손잡이의 근거가 아니다. | UC-ENV-STICKY | 같음 | Done |
| **FR-ENV-LIVE.6** | 셸 UI 의 `EnvironmentSegment` 사본도 코어 union 과 같은 kind 를 갖는다. 세 번째 사본이 조용히 갈라지지 않는다. | UC-WIRE-UNION-DRIFT | `wire-union-drift.contract.test.ts` | Done |
| **FR-ENV-ATTENTION.1** | 셸은 모델-facing 환경 제어 도구 없이 사용자 정책에 따라 관측 세그먼트를 만든다. `always` 정책은 도구 호출 없이 목록을 전달하고, `auto`는 관측 상태만 유지한다. | UC-ENV-ATTENTION | `environment-live-wiring.contract.test.ts` | Done |
| **FR-ENV-ATTENTION.2** | 나이아가 `unwatch` 로 끄면 그다음 요청부터 목록이 빠진다. 기본 상태는 꺼짐이며, 앱을 다시 켜면 꺼진 상태로 시작한다. | UC-ENV-ATTENTION | 같음 | Done |
| **FR-ENV-ATTENTION.3** | 지켜보지 않는 동안에는 표면 개수만 올린다. 이름도 손잡이도 올리지 않는다. 개수는 상한 때문에 못 실은 것까지 더한 값이다. | UC-ENV-ATTENTION | 같음 | Done |
| **FR-ENV-ATTENTION.5** | 대화 요청에 싣기 직전에 관측을 갱신한다. 부팅 시점 스냅샷을 계속 싣지 않는다. 꺼져 있으면 갱신하지 않는다. | UC-ENV-ATTENTION | `environment-live-wiring.contract.test.ts` | Done |
| **FR-ENV-ATTENTION.6** | 관측이 실패하면 마지막 보고를 폐기하고 아무것도 모르는 상태로 되돌린다. 그때까지 발행한 손잡이도 무효가 된다. 마지막으로 본 목록을 계속 싣지 않는다. | UC-ENV-ATTENTION | `environment-live-wiring.contract.test.ts`, `environment-skill.test.ts`, `environment-skill.spec.ts` | Done |
| **FR-ENV-ATTENTION.7** | 지켜보기는 `WATCH_TURN_BUDGET` 턴이 지나면 저절로 풀린다. `always` 인 동안에는 턴을 세지 않는다 — 출력만이 아니라 상태도 예산과 무관해야, 사용자가 `auto` 로 되돌릴 때 나이아가 끈 적 없는 지켜보기가 사라지지 않는다. 나이아가 `unwatch` 를 부르지 않아도 목록이 무한히 실리지 않는다. 턴은 정상 종료·중단 어느 쪽으로 끝나든 턴이며, 실시간 음성 턴도 센다. 통화가 끊기면 지켜보기도 끝난다. 사용자가 정한 `always` 는 예산과 무관하다. | UC-ENV-ATTENTION | 같음 | Done |
| **FR-ENV-ATTENTION.11** | 모델-facing 환경 실행 도구를 제거했으므로 셸은 모델 도구 결과의 성공 여부를 판정하지 않는다. 관측 불가는 관측 세그먼트 부재로 남긴다. | UC-ENV-ATTENTION | `environment-live-wiring.contract.test.ts` | Done |
| **FR-ENV-ATTENTION.12** | 경로가 대화 요청을 조립하는지는 호출부가 명시로 켠다. 기본값은 꺼짐이다 — 모르는 경로가 생기면 겸손한 쪽으로 틀려야 한다. 실시간 음성은 모델-facing 환경 제어 도구를 받지 않는다. | UC-ENV-ATTENTION | `environment-live-wiring.contract.test.ts` | Done |
| **FR-ENV-ATTENTION.13** | 지켜보기 상태는 셸 소유 세션의 관측 상태로만 유지하며, 모델-facing 음성 도구 호출로 상태를 바꾸지 않는다. | UC-ENV-ATTENTION | `environment-live-wiring.contract.test.ts` | Done |
| **FR-ENV-ATTENTION.19** | 전역 도구 사용이 꺼져 있으면 모델-facing 환경 도구를 안내하지 않는다. | UC-ENV-ATTENTION | `environment-live-wiring.contract.test.ts` | Done |
| **FR-ENV-ATTENTION.20** | 두 규칙이 충돌하는 조합(`always` + 전역 도구 꺼짐)에서는 **사용자 정책이 이긴다** — 목록은 도구 없이도 그대로 보낸다. | UC-ENV-ATTENTION | `environment-live-wiring.contract.test.ts` | Done |
| **FR-ENV-ATTENTION.17** | 설정 전환에서 오래된 모델-facing 환경 선언을 해제하고, 실패하면 다음 대화에서 해제를 재시도한다. | UC-ENV-ATTENTION | `model-facing-tools.contract.test.ts` · `environment-live-wiring.contract.test.ts` | Done |
| **FR-ENV-ATTENTION.16** | 환경 도구는 대화 턴마다 다시 등록하고, **뇌가 실제로 등록했다는 응답**(`app_skills_result`)을 기다린다. 셸→Rust 는 채널로 큐잉만 하므로 명령 성공은 "예약됨"에 불과하다 — 그것을 전달로 읽으면 도구가 없는데 있다고 판단한다. Rust 는 등록·해제를 디스패처에서 그 자리에서 수행해 뒤이은 대화 요청보다 먼저 끝나게 하고, 결과를 돌려준다. 응답이 시간 안에 오지 않으면 실패로 본다. **확인을 기다리지는 않는다** — 기다리면 확인이 없을 때 사용자의 모든 대화가 시간초과만큼 멈춘다. 대신 마지막으로 확인된 상태를 들고 그것으로 판정한다. 따라서 뇌가 방금 죽은 경우 한 턴 정도는 등록되어 있다고 믿을 수 있다. 그 한 턴은 알고 감수한 한계다. 확인되지 않은 동안에는 표면을 싣지 않되 대화는 막지 않는다. **네이티브로 검증된 것은 fail-closed 방향뿐이다** — 뇌가 없으면 확인이 오지 않거나 명령이 거절되고, 셸은 등록됐다고 주장하지 않는다(`environment-dispatch.spec.ts`). 그 테스트는 `agent_response` 를 실제로 구독하고, 합성 이벤트로 **관측 통로가 살아 있음을 스스로 증명한 뒤** 판정한다 — 통로 없이 "안 왔다"고 말하면 그것은 측정이 아니다. 성공 경로(gRPC 왕복 후 ok:true)는 e2e 픽스처가 에이전트를 막아(`agent_lease_live_blocked`) 네이티브로 잴 수 없고, 브라우저 하네스가 Tauri 를 모의해 셸 쪽 계약만 덮는다. 이 한계는 알고 남긴 것이다. | UC-ENV-ATTENTION | `environment-skill.spec.ts`, `environment-dispatch.spec.ts`(실 Rust — fail-closed 방향만) | Done |
| **FR-ENV-ATTENTION.18** | 모델-facing 환경 도구 선언 비용은 제거되어 0이다. 관측 세그먼트 비용은 별도 wiring 계약으로 측정한다. | UC-ENV-ATTENTION | `environment-live-wiring.contract.test.ts` | Done |
| **FR-ENV-ATTENTION.15** | 관측 세그먼트의 전송량을 직접 잰다. 모델-facing 환경 도구 선언은 포함되지 않는다. | UC-ENV-ATTENTION | `environment-live-wiring.contract.test.ts` | Done |
| **FR-ENV-ATTENTION.14** | 관측이 먼저다. 환경이 응답하지 않으면 관측 세그먼트를 만들지 않는다. | UC-ENV-ATTENTION | `environment-live-wiring.contract.test.ts` | Done |
| **FR-ENV-ATTENTION.10** | 실시간 음성은 모델-facing 환경 제어 도구를 받지 않는다. 지원하지 않는 조작을 안내하지 않는다. | UC-ENV-ATTENTION | `model-facing-tools.contract.test.ts` | Done |
| **FR-ENV-ATTENTION.9** | 실시간 음성 세션도 동일한 model-facing keep-list 경계를 사용하며, 제거된 환경 조작 도구 호출은 실행 전에 거절한다. | UC-ENV-ATTENTION | `model-facing-tools.contract.test.ts` · `naia-omni-voice-tools.spec.ts` | Done |
| **FR-ENV-ATTENTION.8** | 일부러 싣지 않은 목록과 상한 때문에 잘린 목록을 `listWithheld` 로 구별해 보내되 숨김일 때만 그 키를 싣고(목록을 싣는 요청에 쓸모없는 바이트를 더하지 않는다), 뇌 쪽이 서로 다른 문구로 읽는다. 숨긴 경우에는 걷는 방법을 함께 알린다. | UC-ENV-ATTENTION | 같음 (받는 쪽은 naia-agent 저장소가 소유) | Done |
| **FR-ENV-ATTENTION.4** | 사용자의 `environmentAwareness` 설정이 나이아의 선택을 이긴다. `off` 면 도구를 등록하지 않고 세그먼트도 만들지 않으며 도구 호출도 거절한다. `always` 면 나이아가 끌 수 없다. 기본값은 `auto`. | UC-ENV-ATTENTION | 같음 | Done |

## 기능 요구사항 (FR) — v0.2.3 최신 naia-memory 결선 (#534)

| ID | 요구사항 | 출처 시나리오 | 검증(P02) | 상태 |
|---|---|---|---|---|
| **FR-MEMORY-PAIRING.1** | pairing manifest는 agent/proto와 함께 naia-memory의 정확한 40자 commit과 package version을 선언한다. | UC-V023-MEMORY-PAIRING | `agent-pairing-drift.contract.test.ts` | Done |
| **FR-MEMORY-PAIRING.2** | production staging은 선언된 memory 저장소 root·HEAD·clean 상태·package 이름·버전을 빌드 전에 fail-closed로 검증한다. | UC-V023-MEMORY-PAIRING | `agent-pairing-drift.contract.test.ts` | Done |
| **FR-MEMORY-PAIRING.3** | installer CI가 checkout하는 memory commit은 pairing manifest와 일치한다. | UC-V023-MEMORY-PAIRING | `agent-pairing-drift.contract.test.ts`, `platform-matrix.test.ts` | Done |
| **FR-MEMORY-PAIRING.4** | (nextain/naia-shell#681) Pairing moves to naia-agent cc139fb / naia-memory 8c608a8 so the shell gets (a) automatic recovery from a truncated offline embedding model cache on the next start and (b) routing of company/workspace questions to the knowledge tools; the agent no longer waits for memory preparation before reporting readiness (FR-MEM-20). | UC-V023-MEMORY-PAIRING | `agent-pairing.json`, `build.rs`, workflows; attended dev-shell E2E 2026-09-22 recorded on nextain/naia-shell#681 | Done |
| **FR-MEMORY-PAIRING.5** | `tauri:dev`, `tauri:prod`, `tauri-with-mode build` 는 같은 페어링 준비(`ensurePairedAgentCheckout`)를 쓰고, 엄격 해석기는 실패 시 `agent:prepare` 명령을 안내한다. | UC-V023-MEMORY-PAIRING | `agent-pairing.test.ts` | Done |
| **FR-MEMORY-PAIRING.6** | 준비는 형제 naia-memory 를 memoryCommit 으로 옮기되 수정 파일이 있거나 브랜치에 있으면 정확한 git 명령과 함께 실패하고, 이동 후 root·HEAD·clean·package 를 검증·빌드하며 에이전트에 설치된 `dist/memory` 가 형제 빌드와 같은지 대조한다(다르면 frozen 강제 재설치 후에도 다르면 실패). | UC-V023-MEMORY-PAIRING | `agent-pairing.test.ts`, `validate-memory-checkout.test.ts` | Done |
| **FR-MEMORY-PAIRING.7** | 준비의 모든 설치는 `--frozen-lockfile` 이고 비-frozen 대체가 없으며, 설치 후 추적 파일이 바뀌면 파일과 복구 명령을 알리고 실패한다. | UC-V023-MEMORY-PAIRING | `agent-pairing.test.ts` | Done |

## 기능 요구사항 (FR) — 초기 번들 예산 (#431)

| ID | 요구사항 | 출처 시나리오 | 검증(P02) | 상태 |
|---|---|---|---|---|
| **FR-BUNDLE.1** | Mermaid와 전이 의존성은 Mermaid 코드 블록을 렌더링할 때 동적으로 불러온다. 초기화는 모듈 로드 뒤 한 번만 수행하며 기존 strict 보안 설정과 SVG 정화를 유지한다. | UC-PERF-BUNDLE-BUDGET | `MarkdownCodeBlock.test.tsx`, production build chunk inspection | Done |
| **FR-BUNDLE.2** | 빌드 검사는 `index.html`이 참조하는 초기 진입 JS의 raw/gzip 크기와 전체 `dist` 크기를 결정론적으로 측정한다. 대상이나 설정을 찾지 못하거나 예산을 넘으면 실패한다. | UC-PERF-BUNDLE-BUDGET | `check-bundle-budget.test.mjs` | Done |
| **FR-BUNDLE.3** | 빌드는 측정값·예산·통과 여부를 JSON으로 남기고 CI는 성공/실패와 무관하게 그 보고서를 artifact로 보존한다. | UC-PERF-BUNDLE-BUDGET | `check-bundle-budget.test.mjs`, GitHub Actions workflow | Done |
| **FR-BUNDLE.4** | 항상 마운트되는 워크스페이스는 터미널 상태를 유지하되, 파일 편집기와 그 전이 의존성은 viewer에 파일이 생길 때 동적으로 불러오며, 청크 로드 실패는 셸 새로고침 없이 재시도할 수 있어야 한다. | UC-PERF-BUNDLE-BUDGET | `herdr-workspace.test.tsx`, `HerdrWorkspaceSurface.test.tsx`, production build chunk inspection | Done |
| **FR-BUNDLE.5** | 완료된 사용자의 초기 진입에서는 온보딩 wizard와 그 전이 의존성을 내려받지 않는다. 신규 사용자의 온보딩 진입 시 로딩 상태를 표시하고, 청크 로드 실패는 셸 전체를 새로고침하지 않고 해당 화면만 재시도할 수 있어야 한다. | UC-PERF-BUNDLE-BUDGET | `DeferredOnboardingWizard.test.tsx`, `205-onboarding-avatar-grid.spec.ts`, production build chunk inspection | Done |
| **FR-BUNDLE.6** | ChatArea와 전이 의존성은 초기 진입 파일에서 분리한다. 로딩 중에는 진행 상태를 표시하고, 그 사이 도착한 슬라이드 나레이션 요청은 채팅 가시성과 무관하게 마운트된 지연 표면의 eager 경량 버퍼가 보존해 React StrictMode 재마운트 뒤에도 한 번만 전달한다. 지연 표면이 해제되면 버퍼된 요청을 cancelled 결과로, Chat 청크 로드가 실패하면 failed 결과로 정산하고, 상관된 실패·취소 결과를 받은 프레젠터는 speaking에서 재개 가능한 paused 상태로 전이한다. 동일 URL의 실패한 동적 import는 브라우저 캐시상 새 요청을 보장할 수 없으므로 운영 청크 실패는 명시적인 셸 재로드로 복구한다. 빌드 검사는 대상 청크가 초기 엔트리의 동적 import 그래프에서 실제로 도달 가능한지도 확인한다. | UC-PERF-BUNDLE-BUDGET | `DeferredChatArea.test.tsx`, `slides-center-area.test.tsx`, `slide-presenter.test.ts`, `check-bundle-budget.test.mjs`, production build chunk inspection | Done |
| **FR-BUNDLE.7** | #431 기준 초기 진입 예산을 개선된 측정값에 맞춰 raw 500,000바이트, gzip 160,000바이트로 강화한다. 최종 후보 실측은 기준선 2,913,442/836,096바이트에서 raw 439,810바이트/gzip 138,469바이트로 감소했다. 빌드 시각이 엔트리에 포함되어 gzip 값은 수 바이트 변동할 수 있으며, 이 수치는 엔트리 파일 크기 감소이지 초기 총 네트워크 전송량 감소를 뜻하지 않는다. | UC-PERF-BUNDLE-BUDGET | production build + `bundle-budget-report.json` | Done |


## 기능 요구사항 (FR) — 앱 샌드박스 · BGM 라이브러리 · 슬라이드 녹화 (2026-09-05, #528 #543 #546 통합 완성)

> 리눅스 핸드오프의 bgm-wip 통합을 완성하며 누락돼 있던 신규 파일 셋과 그 계약을 명문화한다.
> 앱 샌드박스는 "앱 설치·앱 파일 경로가 한 추상화를 지나는가"의 판정 기준이다(docs/app-store-protocol.md).

| FR | 요구사항 | 근거(UC/S) | 검증 |
|----|----------|-----------|------|
| **FR-APP-SANDBOX.1** | 앱은 자기 데이터를 `<adkPath>/data-private/apps/<appId>/` 샌드박스에만 읽고 쓴다. Tauri 커맨드 6종(`app_sandbox_root`/`write_file`/`read_file`/`open_in_workspace` + `slides_recording_start`/`stop`, `app_sandbox.rs`)이 경로를 강제한다: appId 화이트리스트(ascii 영숫자·`.-_`, ≤160), 상대경로만(`Component::Normal`), canonicalize 후 `starts_with(root)` 로 탈출 차단. 프런트는 `lib/app-sandbox.ts`(6 export)가 유일 경로. | S-APP-SANDBOX | `app_sandbox.rs` 경로탈출 rust 단위 + `src/lib/__tests__/` + tsc·cargo check(PASS) |
| **FR-BGM-LIB.1** | BGM 라이브러리(즐겨찾기·재생목록·셔플·반복)의 SoT 는 앱 샌드박스 `land.naia.shell/bgm/library.json`(#528). config.json `bgmLibrary` 는 최초 1회 이관 소스이자 샌드박스 쓰기 실패 시 폴백. 재생목록 CRUD·순서 이동(`movePlaylistTrack`)·좋아요 토글·다음곡 인덱스(셔플/반복)는 순수 함수(`bgm-library.ts`). 동기 판독 캐시(`bgm-library-store.ts`)로 음성 스킬이 읽는다. | S-BGM-LIB (UC8 확장) | `bgm-library.test.ts`·`bgm-library-store.test.ts`(단위) + `BgmPlayer.test.tsx`(플레이리스트 생성·persist·다음곡, 21/21) + `e2e/bgm-skill.spec.ts` |
| **FR-APP-OPEN-GRANT.1** | 워크스페이스 밖 파일을 여는 경로(CLI 인자·단일 인스턴스·드래그드롭)는 그 파일에 세션 한정 read/write grant 를 등록한다("열림=동의", #543). `workspace.rs grant_open_file` + `lib.rs get_startup_open_file`. | S-APP-OPEN-GRANT | `workspace.rs` rust 단위 |
| **FR-SLIDES-REC.1** | 슬라이드 발표를 MP4 로 녹화한다(ffmpeg — Windows gdigrab, Linux x11grab: FR-SLIDES-REC-LINUX.1, 산출 `<adkPath>/data-private/apps/land.naia.slides/video/`). 시작/정지 커맨드는 단일 활성 녹화만 허용(재진입 거부, poisoned-lock 방어). 프런트 라벨(`slides.recordStart/Stop`·`focusStart/Exit`·`notesShow/Hide`)은 14개 언어 i18n. | S-SLIDES-REC | `app_sandbox.rs` 녹화 상태머신 + i18n 생성 --check + 수동 실기 |
| **FR-SLIDES-DEMO-VIDEO.1 (Done)** | 대본 `## N-M. [영상] filename.(mp4|webm|m4v)` 또는 `[video]` 머리는 N쪽 낭독 뒤 M번째 영상 구간을 지정한다. 본문은 낭독하지 않으며 기존 페이지 편집·직렬화·내보내기는 머리를 보존한다. 문서 선택 시 같은 폴더의 파일 이름만 읽고 숨김·경로·`..`·비지원 확장자·비정규 파일·300MB 초과를 거부한다. 미존재/거부 자산은 이름을 알리고 로그를 남긴다. | UC-SLIDES-DEMO-VIDEO | `slide-script.test.ts`, `slides-files.test.ts`, `slides-files-bridge.test.ts`, `slides_files_test.rs`, `slides-center-area.test.tsx` |
| **FR-SLIDES-DEMO-VIDEO.2 (Pending)** | 낭독 종료 뒤 해당 쪽 영상들을 순서대로 재생하고 마지막 영상 뒤 다음 쪽 낭독/완료/반복으로 즉시 전이한다. 다음 낭독 페이지의 TTS 오디오와 해당 오디오에 묶인 정렬 계획은 현재 페이지 낭독 중에 미리 준비하며, 현재 페이지 뒤 영상이 재생되는 동안에도 준비를 계속한다. 준비 범위는 다음 낭독 페이지 하나로 제한하고 합성 요청은 순차 처리한다. 다음 페이지로 자동 전이하면 준비된 오디오·계획을 재사용해 다시 합성·계획 생성을 기다리지 않고 재생한다. 정본 입 재생기는 현재 낭독 계획을 유지하고, 미리 준비한 정렬 계획은 해당 문장의 별도 정본 stage에 싣고 실제 오디오 시작 때 활성화한다. 소비된 문장의 stage는 영상과 쪽 이동을 지나 해당 음성 재생까지 유지한다. 그 재생 시작 콜백에서 그 다음 쪽 prefetch를 시작해도 이미 소비된 이전 그룹의 stage를 재생 직전에 취소하지 않는다. 이동·정지·질문·일시정지·반복/범위 변경·쪽 건너뛰기·문서 교체로 무효화된 미소비 준비는 재생하지 않는다. 영상 소리 볼륨은 1이며 낭독은 요청하지 않는다. 영상은 슬라이드 캔버스를 비율 유지로 채우고 집중 모드에서도 보이며, 아바타 대기 상태를 유지한다. WebKitGTK 요소마다 src는 한 번만 설정하고 재대입·제거·빈 대입·load 재호출을 하지 않는다. | UC-SLIDES-DEMO-VIDEO | `slide-presenter.test.ts`, `slides-center-area.test.tsx`, `slides-sidecar.spec.ts`, `sentence-pipeline.test.ts` (video gap → `played:true` while following page prefetch starts), `prebaked-renderer.test.ts`; Linux recording take1/take2, ffprobe, silencedetect and extracted frames |
| **FR-SLIDES-DEMO-VIDEO.3 (Done)** | 정렬 계획 조회는 성공과 모든 null 사유를 소요 시간·음성 SHA-256 앞 8자와 함께 한 줄로 기록한다. 문장별 계획 도착 시각, seq, 준비 시작/끝/소요 시간, 3초 제한 여부와 play 호출 여부, 정본 stage에서 삼킨 오류의 세대, 오디오 큐 `beforePlayback` 대기 시간을 셸 Logger 경로에 남긴다. 대본 본문·음성 바이트·키·비밀 값은 기록하지 않는다. | UC-SLIDES-DEMO-VIDEO | `gateway-aligned-plan.test.ts`, `sentence-pipeline.test.ts`, `audio-queue.test.ts`, `canonical-speech.test.ts` |
| **FR-SLIDES-DEMO-VIDEO.4 (Done)** | NVA 정본 재생기에 다음 문장 계획을 넣기 전에 앞선 `loadAudioClock`/계획 로드가 끝나야 한다. 제한 시간에 의해 호출자가 준비 결과를 버려도 이미 시작한 로드는 끝날 때까지 차례를 지키고, 세대가 지난 결과는 재생되지 않는다. vendor 원본 파일은 변경하지 않는다. | UC-SLIDES-DEMO-VIDEO | `canonical-speech.test.ts`: 보류된 첫 로드와 연속 prepare에서 동시 load 수 1 및 stale 결과 미재생 |
| **FR-SLIDES-DEMO-VIDEO.5 (Done)** | Slides가 집중 모드·낭독·영상 재생 중이어도 NVA 아바타는 셸의 왼쪽 기본 아바타 칸에 원래 크기와 자르기로 계속 보인다. 발표 상태는 아바타 위치·크기·캔버스 변환·자르기를 바꾸지 않는다. Slides 집중 모드와 발표문 제어는 Slides 앱 안에서 그대로 동작한다. NVA 입 렌더링 경로는 변경하지 않는다. | UC-SLIDES-DEMO-VIDEO | `VideoAvatarCanvas.test.tsx` 기본 변환·crop marker 부재, `slides-sidecar.spec.ts` 좁은 폭 기본 배치와 포커스 제어 유지, `slides-center-area.test.tsx` 제어 동작 |
| **FR-APP-IFRAME-SRC.1** | 설치 앱의 HTML 진입 주소는 `convertFileSrc` 결과를 공용 정규화하여 셸 CSP와 일치시킨다. Linux `asset://localhost/<path>`는 `http://asset.localhost/<path>`로 바꾸고 percent-encoded 경로와 이미 정규화된 Windows 주소는 보존한다. 앱 iframe과 Slides 브리지의 exact URL/origin 검증은 같은 정규화 주소를 사용한다. | S29 / UC9 앱 | `asset-url.test.ts`, `generic-installed-slides.test.tsx`, `slides-host-bridge.test.ts`, `slides-files-bridge.test.ts` |
| **FR-SLIDES-ASSET.1** | 설치 앱 리소스 URL은 디렉터리 구분자를 보존하여 JS/CSS의 상대 참조가 같은 패키지에서 해석되어야 한다. 이전 설치본의 단일 세그먼트 URL도 앱 목록 로딩에서 복구하며 원본 HTML을 보관한다. 실제 패키지 내부 파일만 수정하고 기존 asset scope와 iframe origin을 유지한다. | UC-SLIDES-PDF-ASSET-RECOVERY | `app_assets_test.rs`; browser/native evidence distinguished |
| **FR-SLIDES-SIDECAR.1 (Pending)** | 사용자가 선택한 PDF의 정확한 동일 폴더·동일 basename `.md`를 자동 대본으로 우선 연결한다. 기본 파일 선택과 수동 대본 선택을 유지하며, 대본 없음/읽기 실패는 PDF 열기를 막지 않는다. 취소는 기존 문서를 보존하고 교체는 이전 대본을 제거한다. 임의 경로 IPC·권한 확대·새 변환 의존성 없이 설치 앱에서도 동작한다. | UC-SLIDES-SIDECAR | `slides_files_test.rs`, `slides-files.test.ts`, `slides-files-bridge.test.ts`, `slides-center-area.test.tsx`, `slides-sidecar.spec.ts` |
| **FR-SLIDES-REPEAT.1 (Pending)** | 기본 꺼짐의 반복 재생 토글을 제공한다. 켜진 경우 지정 범위의 마지막 페이지 정상 발화 완료 시 새 generation으로 지정 시작 페이지 발표를 요청한다. 범위 미지정 시 전체 PDF를 쓴다. 토글은 현재 발화를 끊지 않으며 취소·일시정지·중지·실패·지난 generation 결과는 반복하지 않는다. | UC-SLIDES-REPEAT | `slide-presenter.test.ts`, `slides-center-area.test.tsx`, `slides-sidecar.spec.ts` |
| **FR-SLIDES-VIEWER-CONTROLS.1 (Pending)** | 설치 Slides iframe에만 전체화면 권한을 위임하고 실제 전체화면 상태·종료·거부를 처리한다. 전체화면에서도 제어 버튼을 유지한다. 발표문 닫기·다시 열기는 발화와 대본 내용을 변경하지 않으며 키보드 및 좁은 화면에서 접근 가능하다. | UC-SLIDES-VIEWER-CONTROLS | `slides-center-area.test.tsx`, `generic-installed-slides.test.tsx`, `slides-sidecar.spec.ts` |
| **FR-SLIDES-RANGE.1 (Pending)** | PDF 페이지 안의 시작·종료 범위를 편집한다. 대본 로드 시 유효한 첫·마지막 대본 페이지로 초기화하고 대본이 없으면 전체 범위를 쓴다. 지정 종료에서 완료하거나 시작으로 반복한다. 수동 부록 이동은 가능하되 범위 밖 자동 발화를 하지 않는다. | UC-SLIDES-RANGE | `slide-presenter.test.ts`, `slides-center-area.test.tsx`, `slides-sidecar.spec.ts` |
| **FR-I18N-COMPLETE.1** | 셸 src 의 모든 `t("...")` 키는 로케일 파일 열넷(`src/lib/locales/*.ts` — #559 이후 정본, 생성물 아님)에 모두 존재해야 한다. bgm-wip 이 `bgm.tabPlaylists`·`bgm.newPlaylist`·shuffle/repeat·`bgm.cat.{kpop,citypop}`·`slides.*` 를 코드에만 추가해 모든 언어에서 라벨이 비던 드리프트를 정리. pre-commit `check-compile-integrity.mjs`(TranslationKey 강제)가 회귀 가드. | S-I18N-COMPLETE | `check-compile-integrity.mjs`(PASS) + `src/lib/__tests__/i18n-user-facing.test.ts`(키 집합·빈 값·로케일 배선) |
# Slides follow-up (#581)

| ID | Requirement | Status |
|---|---|---|
| FR-SLIDES-HOST.1 | Exact frame/source/origin checked bridge shares locale and allowlisted theme tokens, with live updates preserving deck state. | Pending |
| FR-SLIDES-HOST.2 | Scoped recording bridge uses host ADK. No arbitrary paths, secrets or shell commands. Reject duplicate start and unrelated stop; dispose safely. | Pending |
| FR-SLIDES-PPTX.1 | Preserve PDF; native picker accepts PPTX and lazily invokes installed LibreOffice with an isolated profile and app-owned temporary directory. No automatic installation, upload, source writes or termination of existing Office processes. | Pending |
| FR-SLIDES-PPTX.2 | Cache by source content/identity, converter version/options. Validate output PDF and bound lifetime/size without deleting active jobs. Propagate progress, cancel, timeout and stable localized errors; reject stale results. | Pending |
| FR-SLIDES-PPTX.3 | Display original PPTX name; original same-basename MD first, embedded notes otherwise. Export hidden slides to retain physical page indexes and blank notes. Preserve manual script selection and all presentation controls. | Pending |
| FR-SLIDES-EDIT.1 | Current page script editor with apply/cancel; applying pauses speech and retains page mapping. Protect dirty edits on file replacement/unload. | Pending |
| FR-SLIDES-EDIT.2 | Explicitly download edited Markdown copy; never automatically overwrite original MD/PPTX. Label unsaved state and failures. | Pending |
| FR-SLIDES-REC-LINUX.1 | 리눅스에서 "MP4 녹화"가 실제 파일을 만든다. X11·Xwayland에서는 셸 자신의 GDK 창 XID와 그 DISPLAY로 `x11grab -window_id`를 쓴다(제목 검색이 아니라서 다른 "Naia" 창과 섞이지 않고, 창을 옮겨도 따라가며, 합성 서버에서는 겹친 창이 있어도 셸 창 내용만 찍힌다). 셸이 순수 Wayland 창으로 떠 있으면 조용히 실패하지 않고 "X11 또는 Xwayland가 필요하다"는 오류를 낸다(PipeWire 화면 공유 포털은 아직 지원하지 않는다). 소리는 PulseAudio·PipeWire 기본 출력의 모니터(`@DEFAULT_MONITOR@`)를 녹음하고 `NAIA_RECORDING_AUDIO_SOURCE`로 바꾸거나 `none`으로 끌 수 있다. 윈도우는 ffmpeg가 기본으로 열 수 있는 출력 녹음 장치가 없어 영상만 녹화하며, 같은 변수에 DirectShow 장치 이름(예: Stereo Mix)을 주면 소리도 넣는다. ffmpeg 오류 출력은 버리지 않고 마지막 12줄을 로그에 남긴다. 시작 뒤 1.5초 안에 ffmpeg가 끝나면 시작 실패로 돌려 화면에 녹화 실패를 띄운다. 정지는 표준입력으로 `q`를 보내 MP4 색인을 쓰게 하고, 8초 안에 끝나지 않을 때만 강제 종료한다. ffmpeg가 녹화 중에 죽었거나 강제 종료된 경우 정지는 `recording_lost` 오류를 내고, 앱은 녹화 상태에서 빠져나와 다시 녹화할 수 있다. 시험: `slides_recording_test.rs`(인자·플랫폼 분기, 가짜 ffmpeg로 조기 종료·q 정지·시한 초과 강제 종료·녹화 중 사망, Xvfb 창과 격리 오디오로 실제 ffmpeg 녹화), `slides-host.test.ts`·`slides-host-bridge.test.ts`(recording_lost 처리). | Done |

Design: general PPTX follows the issue's local PDF conversion path first. The measured image-only direct rendering shortcut remains optional, not a replacement for general import. Verify synthetic text/table/image decks separately. Static viewing excludes animations, transitions, embedded-video playback and raster/PPTX text editing.

## 기능 요구사항 — 회차별 제품 QA (2026-09-08 사용자 지시)

| ID | 요구사항 | 출처 시나리오 | 검증 |
|---|---|---|---|
| **FR-QA-ROUND.1** | QA 정의는 준비 조건·방법·예상 결과와 실존하는 사용자 시나리오 및 기능 근거를 포함한다. 원본 연결 누락·허위 ID·검토되지 않은 범위를 검사하며 원본 계층의 ID 수를 독립 QA 항목 수로 보고하지 않는다. | UC-QA-ROUND | `qa-traceability.test.mjs`, `qa-catalog.test.mjs`; 내용 대응은 별도 검토 |
| **FR-QA-ROUND.2** | 회차마다 목록·후보·적용 기기를 고정한다. 모든 예정 행을 NOT_RUN으로 생성하고 다른 후보·회차·기기의 결과 혼입을 거부한다. | UC-QA-ROUND | `qa-round.test.mjs`, `qa-round-transfer.test.mjs` |
| **FR-QA-ROUND.3** | 실행 결과는 플랫폼·기기·실제 시각·증거와 FAIL/BLOCKED 이유를 기록한다. 미실행을 PASS로 채우거나 확정 결과를 덮어쓰지 않는다. | UC-QA-ROUND | `qa-round.test.mjs`, `qa-batch.test.mjs` |
| **FR-QA-ROUND.4** | 전체 예정 행의 결과 수집을 회차 확정과 수정 단계 진입의 조건으로 삼는다. 수정 후보는 새 전체 회차로 검증한다. BLOCKED를 포함한 회차 확정은 출시 통과를 뜻하지 않는다. 범위 검토에 기술 검증 미완료가 남아 있으면 앱 검사 행이 모두 PASS여도 launchReady는 false여야 한다. | UC-QA-ROUND | `qa-round.test.mjs`; 운영 순서는 회차 이력 검토 |
| **FR-QA-ROUND.5** | 기기당 GUI 실행자를 하나로 조정하고 가능한 다수 검사를 한 앱 세션에 묶는다. 매핑한 필수 관찰을 모두 확보해야 해당 QA를 PASS로 기록한다. 기기 간 결과 교환은 동일 회차·목록·후보 결속을 검사한다. | UC-QA-ROUND | `qa-batch.test.mjs`, `qa-round-transfer.test.mjs`; 실제 프로세스와 재시작 횟수는 기기 증거 검토 |
| **FR-QA-ROUND.6** | QA 설정·목록·실행 기록·증거를 선택 ADK에서 저장하고 불러온다. 하네스 검증을 제품 실행보다 먼저 수행하고 fixture 통과와 실제 제품·플랫폼 통과를 구분해 표시한다. | UC-QA-ROUND | 다섯 QA 하네스 test suite 및 회차 증거 검토 |

## 기존 시나리오의 누락된 기능 정의 보완 (2026-09-08 QA 원본 대조)

아래는 기존 사용자 시나리오와 제품 표면의 판정 기준을 명문화한 것이다. 기능 구현이나 실기 통과를 뜻하지 않는다. Slides의 FR-SLIDE.1~5는 `docs/progress/issue-467-slide-presenter.md`가 정본에 있다고 기록했으나 실제 정의가 누락되어, 해당 문서의 Intended slice와 검증 대상을 기준으로 복원했다. QA 시트의 실행 결과는 별도 회차에서 기록한다.

| ID | 요구사항 | 출처 시나리오·원본 | 검증 대상 |
|---|---|---|---|
| **FR-MEMORY-FACTS.1** | 설정의 메모리 표면은 선택 ADK의 저장된 사실 목록과 내용을 표시하고, 확인한 항목만 삭제하여 다시 열어도 그 삭제를 유지한다. 다른 ADK의 사실은 변경하지 않는다. 빈 목록과 읽기·쓰기 실패는 성공한 삭제로 혼동하지 않는다. | UC3, S52; `docs/user-scenarios.md` facts CRUD | 목록·확인 취소·단일 삭제·재로드·A/B 격리 |
| **FR-PROVIDER-SETTINGS.1** | 제공되는 provider를 선택하면 해당 provider의 모델·엔드포인트·인증 설정을 표시하고 선택 ADK에 저장·복원한다. 지원 여부·자격 부족·연결 실패를 성공한 대화와 혼동하지 않는다. 제공되지 않는 구 provider는 현행 지원 목록과 대체 경로를 검토한다. | UC12, UC1, S03 | 현행 provider 목록, 설정 복원, 인증 및 실제 응답 경계 |
| **FR-LAB-COST.1** | 비용 대시보드는 대화 사용량을 provider·model별로 집계하고 합계를 표시한다. Naia 계정의 잔액은 별도 조회 결과·로딩·실패로 표시하며 충전 링크를 제공한다. 조회 실패를 유효한 잔액 0으로 표시하지 않는다. | UC12, S58; `CostDashboard.tsx` | 대화 비용 집계, 계정 잔액, 실패, 충전 링크 |
| **FR-ANNOUNCEMENT.1** | 원격 공지에서 유효한 미읽음 항목을 우선순위·날짜 순으로 표시하고 로케일에 맞는 제목·본문을 사용한다. 단건·전체 닫기는 읽음 상태를 선택 ADK에 보존하며 상세 링크는 HTTP(S)만 연다. 빈 응답·잘못된 항목·조회 실패로 앱 시작을 막거나 공지 내용을 만들어내지 않는다. | S60; `AnnouncementBanner.tsx`, `lib/announcements.ts` | 표시·정렬·닫기·재로드·상세 링크·조회 실패 |
| **FR-LAB-SYNC.1** | Lab 설정 조회와 허용 필드의 push를 지원한다. 원격 값과 로컬 값이 다르면 온라인 사용/로컬 유지 선택을 제공한다. 선택한 결과와 로컬 변경은 선택 ADK에 보존하고, 동기화 대상 이외의 자격·설정을 덮어쓰지 않는다. 통신 실패를 원격 반영 성공의 증거로 취급하지 않는다. | UC12, S67; `lib/lab-sync.ts`, `SettingsTab.tsx` | pull·충돌 선택·자동 push·실패·ADK 복원 |
| **FR-SLIDE.1** | Slides 앱은 유효한 PDF의 한 페이지를 렌더링하고 현재 페이지·전체 페이지·준비 상태를 표시한다. 잘못된 PDF를 준비 완료로 표시하지 않는다. ODP/PPTX 직접 렌더링은 현행 PDF 우선 범위 밖이며 지원 여부를 명확히 한다. | UC9; `docs/progress/issue-467-slide-presenter.md` | PDF 로딩·오류·형식 경계 |
| **FR-SLIDE.2** | 버튼·키보드·페이지 입력으로 범위 안의 페이지를 이동하며 렌더링·페이지 번호·진행 상태를 일치시킨다. 텍스트 입력 중 이동 단축키로 입력을 가로채지 않는다. | UC9; 같은 issue의 keyboard/accessible controls | 앞/뒤/경계·입력 포커스 |
| **FR-SLIDE.3** | Markdown 발표 노트를 해당 페이지에 연결하고 현재 노트를 표시한다. 발표 요청과 완료·실패·취소를 연결하여 완료 때 한 번만 진행하고 일시정지·재개·종료 상태를 유지한다. | UC9, UC-PERF-BUNDLE-BUDGET; 같은 issue의 note parser/narration bridge | 노트·나레이션·실패 복구 |
| **FR-SLIDE.4** | 설치한 Slides 앱으로 진입하고 앱 전환 후 다시 사용할 수 있다. 집중 표시와 노트 표시 제어를 제공하고 좁은 화면에서도 발표 내용·핵심 조작을 사용할 수 있게 한다. | UC9, S-SLIDES-REC; 같은 issue의 UI/desktop/narrow 검증 | 앱 설치·재진입·집중·노트·반응형 |
| **FR-SLIDE.5** | 현재 발표 자료·페이지에 관한 질문에 사용될 active-app context를 제공한다. 자료가 없거나 페이지가 바뀐 상태에서 이전 자료를 현재 자료로 제시하지 않는다. | UC9; 같은 issue의 active-app context for questions | 현재 자료·페이지 컨텍스트 |


### 기존 S37~S70 기능 추적 보완

아래 ID는 기존 시나리오의 기능에 추적 식별자를 부여한다. 새 기능 추가나 구현 완료 선언이 아니다.

| ID | 요구사항 | 출처 | 검증 대상 |
|---|---|---|---|
| **FR-NOTIFY-CHANNELS.1** | 설정된 Discord·Google Chat·Slack 대상에 알림을 보내고 목적지의 수신 결과와 오류를 구분한다. 승인되지 않은 대상으로 시험 메시지를 보내지 않는다. | UC10, S37, S38, S39; docs/user-scenarios.md | 승인된 시험 채널별 발송·수신 대조, 자격·라우팅 실패 |
| **FR-AUDIT-VIEW.1** | audit 표면에서 log와 stats를 조회하여 실제 작업의 이벤트와 통계를 확인할 수 있다. 조회 실패·누락을 성공한 감사 기록으로 표시하지 않는다. | S53; docs/user-scenarios.md | 시험 이벤트와 로그·통계의 대응 |
| **FR-VIEWPORT-CAPTURE.1** | screenshot 도구가 현재 viewport를 PNG로 캡처하여 관찰 결과로 반환한다. 캡처 실패나 빈 출력은 정상 이미지로 처리하지 않는다. | UC11, UC6, S61; docs/user-scenarios.md | 현재 화면과 PNG 결과 대조 |
| **FR-CHAT-MENTION.1** | 채팅의 @멘션 검색은 워크스페이스 파일·폴더를 fuzzy 검색하고 선택한 참조를 입력에 삽입한다. | UC1, S62; docs/user-scenarios.md | 파일·폴더 검색, 참조 삽입·전송 |
| **FR-GITHUB-ISSUES-APP.1** | 워크스페이스의 GitHub Issues 앱은 gh issue list 결과를 표시한다. 인증·조회 실패는 빈 성공 목록과 구분한다. | UC5, UC7, S63; docs/user-scenarios.md | 알려진 저장소 issue 목록 대조 |
| **FR-BROWSER-SHORTCUT.1** | AppBar의 URL 바로가기는 추가·삭제·순서 변경·아이콘 표시를 제공하고 선택 ADK에 저장·복원한다. | UC6, S64; docs/user-scenarios.md | 추가·재배치·아이콘·삭제·cold 복원 |
| **FR-FILE-DEEPLINK.1** | 채팅의 절대 경로 FILE 딥링크는 워크스페이스 앱에서 그 파일을 열며 실패 시 관계없는 파일을 대신 열지 않는다. | UC1, UC7, S70; docs/user-scenarios.md | 링크 경로와 열린 파일 일치 |


### 기존 기억·예약 시나리오의 QA 기대값 식별

기존 S41~S43은 미배선 상태까지 포함해 검사한다. 아래는 기존 의도의 식별자이며 구현 완료 선언이 아니다. S52b는 현행 비활성 UI 계약이며 암호화 백업 기능의 출시 완료를 뜻하지 않는다.

| ID | 요구사항 | 출처 | 검증 대상 |
|---|---|---|---|
| **FR-MEMORY-RECALL.1** | 저장한 사실을 후속 대화에 회상·주입하고 `<recalled_memories>`의 출처를 확인할 수 있어야 한다. 미배선이면 회상 성공으로 표시하지 않는다. | UC3, S41; docs/user-scenarios.md | 고유 사실 저장 후 후속 요청의 주입·출처 관찰 |
| **FR-ACTIVE-RECALL.1** | 기념일·시간 앵커에 연결된 능동 회상 이벤트를 관찰할 수 있어야 한다. 미배선이나 이벤트 부재를 성공으로 간주하지 않는다. | UC4, S42; docs/user-scenarios.md | 통제된 시간 앵커의 이벤트·중복 확인 |
| **FR-CRON-JOB.1** | 일회 예약 작업의 생성과 트리거 실행을 연결해 확인할 수 있어야 한다. 생성만 되고 실행되지 않거나 미배선인 경우를 구분한다. | S43; docs/user-scenarios.md | 소유 시험 작업의 ID·예약 시각·실행 이벤트 |
| **FR-MEMORY-BACKUP-UI.1** | 현행 메모리 Backup UI는 비활성/ComingSoon 상태를 명확히 보여 주고 실제 백업·복원이 완료된 것처럼 표시하지 않는다. 기능이 활성화되었다면 별도 암호화 round-trip 검증 없이 백업 가능으로 판정하지 않는다. | UC3, S52b; docs/user-scenarios.md | disabled·안내·클릭 무효·파일 미생성 |

## 기능 요구사항 (FR) — model-facing 도구 경계 (#611)

| ID | 요구사항 | 출처 시나리오 | 검증(P02) | 상태 |
|---|---|---|---|---|
| **FR-TOOLS-SURFACE.1** | Agent와 Shell이 모델에 넘기는 도구 목록은 시간·날씨·메모·기억 도구(`skill_memory_recall`, `skill_memory_save`, nextain/naia-shell#724)·지식 도구 5종(`skill_knowledge_ask`, `skill_knowledge_search`, `skill_knowledge_graph`, `skill_knowledge_scope`, `skill_knowledge_store`, nextain/naia-shell#724)·워크스페이스 파일 읽기·YouTube BGM·인앱 브라우저의 명시된 keep list와 정확히 일치한다. 이 두 도구(`skill_memory_save`, `skill_knowledge_store`)를 허용하며, 기억 부탁이 `memo_save`로 가지 않는다: 개인 사실은 `skill_memory_save`, 워크스페이스 지식은 `skill_knowledge_store`, 명시적 메모 요청만 `memo_save`다. 기타 기억/지식 수정·삭제 도구는 모델에 추가하지 않는다. 단, #687 예외로 `skill_workspace_edit_open_file`(열린 파일 한정·승인 필수)을 포함한다. | UC-TOOLS-SURFACE-611 | `packages/shell/src/lib/__tests__/model-facing-tools.contract.test.ts` exact set | Done |
| **FR-TOOLS-SURFACE.2** | 셸 명령, 파일 쓰기, GitHub, Obsidian, ADK `SKILL.md` 동적 로더, 알림 및 기타 미허용 작업 도구는 텍스트·음성 모델 목록과 app-skill 등록 경계에 노출되지 않는다(#724 `skill_memory_save`와 `skill_knowledge_store` 이 두 이름에 한해서만 허용; 컴파일·삭제 도구는 여전히 제외). `shell_exec`, `write_file`, github, obsidian 과 그 밖의 제거 도구는 되돌리지 않는다. 예외: FR-TOOLS-SURFACE.4. | UC-TOOLS-SURFACE-611 | same contract test; `direct-work-tools-absent.test.ts`; SkillsTab via filtered `fetchAgentSkills` | Done |
| **FR-TOOLS-SURFACE.3** | 도구 목록 로딩 실패는 빈 성공 목록으로 가장하지 않으며, 목록을 사용하는 UI는 로딩·빈 목록·성공·오류·좁은 폭에서 기존 접근 가능한 상태 표현과 재시도 경계를 유지한다. | UC-TOOLS-SURFACE-611 | `SkillsTab.test.tsx`; `packages/shell/e2e/naia-omni-voice-tools.spec.ts` | Done |
| **FR-TOOLS-SURFACE.4** | #687 좁은 예외 — 출처: 루크 2026-09-22 「쓰기 가능하게 해줘」. 모델은 워크스페이스 에디터에 현재 열린 파일 한 개에만 `skill_workspace_edit_open_file` 로 수정을 제안할 수 있다. 에디터 안 변경 미리보기에서 사용자가 매번 승인해야 저장되고, 거절·시간초과(50초, 에이전트 60초 한도 미만)·열린 파일 전환 시 아무것도 쓰지 않고 rejected 를 돌려준다. 미리보기 뒤 디스크(sha256)나 에디터 내용이 바뀌면 stale 로 거부한다. 민감 경로·naia-settings 쓰기·1MB 초과는 denied. tier 0(에이전트 일반 승인 없음 — naia-agent grpc-server.ts:489, chat-turn-handler.ts:436·635). 유일한 승인은 편집기 diff 승인이며 '항상 허용'이 없고, 남은 시간을 표시한다. | UC-WORKSPACE-OPEN-FILE-EDIT-687 | `open-file-edit.test.ts`, `herdr-workspace-bridge.test.tsx`, `open-file-edit-review.test.tsx`, Rust `agent_open_file_tests`, `e2e/687-open-file-edit.spec.ts`; attended E2E in the real shell pending | Done |
| **FR-TOOLS-SURFACE.5** | 텍스트 채팅은 도구가 켜진 모든 전송 전에 에이전트 도구 목록으로 제외 목록을 새로 받아(최대 1.5초) 첫 턴과 이후 턴의 도구 목록이 같다. 받지 못하면(시간 초과·실패) 그 턴은 도구 없이 보낸다. 이전 목록을 재사용하지 않는다(새로 등록된 도구가 열리는 것을 막기 위해). | UC-TOOLS-SURFACE-611 | `model-tool-boundary.test.ts`, `ChatArea.test.tsx`, `e2e/chat-tools.spec.ts` P04(2026-09-23): Vitest 전체 통과(실패 0), Playwright e2e/chat-tools.spec.ts 11 통과(1·2턴 도구 목록 동일, 지식 도구 유지). 실 셸 E2E(도구 이름 기록)는 루크 확인 대기. | Done |
| **FR-TOOLS-SURFACE.6** | 앱스토어 `skill_*` 도구는 셸 Rust가 서명 검증 성공을 기록한 설치 앱에서만 동적으로 허용한다. 도구를 모델에 넘길 때 그 소유 앱이 현재 설치·등록되고 활성 앱이어야 하며, 프런트가 읽은 `app.json` 선언만으로 허용하지 않는다. 충돌 소유자 판정은 서명 검증된 manifest만 사용하며 셸 내장 도구와 다른 서명 앱의 중복 선언은 거부하고 기록한다. 미서명 도구는 모델에 노출하지 않고, 미서명 선언은 서명 도구를 가로채거나 자를 수 없다. 목록 갱신은 검증 상태와 도구를 함께 교체한다. 유료/권리 대상 앱은 목록 갱신 때 권리를 10분 캐시로 확인하고 명시적 권리 없음이면 강등하며, 네트워크 실패는 로컬 영수증 상태를 유지한다. 도구 실행 전 60초가 지나면 Rust가 해당 앱 영수증을 다시 확인한다. 앱 삭제·비활성화·ADK 변경 뒤에는 즉시 제외한다. `skill_blackjack_tutor` 레거시 예외는 활성 서명 소유자에게만 적용한다. | UC-APPSTORE-DYNAMIC-TOOLS-20261029 | `packages/shell/src/lib/__tests__/app-loader.test.ts` 목록/갱신/권리·가로채기 통합; `packages/shell/src/lib/__tests__/model-facing-tools.contract.test.ts`; Rust `packages/shell/src-tauri/src/app.rs` 서명·변조·영수증 시험; IPC 인자·오리진 시험 | In progress |

## 기능 요구사항 (FR) — 개발 인스턴스 URL과 워크스페이스 바인드 (#651 / #653)

| ID | 요구사항 | 출처 시나리오 | 검증(P02) | 상태 |
|---|---|---|---|---|
| **FR-INSTANCE-URL.1** | `tauri:dev`의 웹 베이스는 `https://dev.naia.land`, API는 `https://api-dev.naia.land`다. 호스트 문자열은 `naia-instance-urls` 한곳이다. | UC-INSTANCE-URLS-653 | `naia-instance-urls.test.ts`; `launch-env.test.mjs` | Done |
| **FR-INSTANCE-URL.2** | 공지·lab-sync·결제·다운로드·기부 링크는 인스턴스 웹 베이스를 따른다. `www.naia.land`를 컴포넌트에 직접 쓰지 않는다. | UC-INSTANCE-URLS-653 | same | Done |
| **FR-WORKSPACE-BIND.1** | 셸 `set_root` canonical / ADK 경로는 Codex app-server cwd와 fs-tools allow-root와 같다. OS temp는 워크스페이스가 있을 때 cwd가 아니다. | UC-WORKSPACE-BIND-651 | naia-agent workspace-bind + Codex contract tests | Done |

## 기능 요구사항 (FR) — 워크스페이스 AI 컨텍스트 인지 및 터미널·UI 제어 (#680)

| ID | 요구사항 | 출처 시나리오 | 검증(P02) | 상태 |
|---|---|---|---|---|
| **FR-WORKSPACE-AI-CONTEXT.1** | AI 에이전트는 사용자가 열어둔 파일 목록(`openDocs`), 현재 활성 문서(`openFilePath`), 커서 위치(`line`, `column`, `selectedText`), 및 Herdr 터미널 최근 출력(`terminalTail`)을 `pushContext`와 도구(`skill_workspace_get_open_file`, `skill_workspace_get_terminal_output`)를 통해 인지한다. | UC-WORKSPACE-AI-CONTEXT-AND-CONTROL | `herdr-workspace-bridge.test.tsx`, `Terminal.tsx`, `Editor.tsx` | Done |
| **FR-WORKSPACE-AI-CONTROL.1** | AI 에이전트는 사용자가 보고 있는 Herdr 터미널로 가시적 명령을 실행(`skill_workspace_terminal_exec`)하고, 화면 전환(`skill_workspace_set_surface`), 문서 닫기(`skill_workspace_close_file`), 스페이스 포커스(`skill_workspace_focus_space`)를 제어할 수 있다. | UC-WORKSPACE-AI-CONTEXT-AND-CONTROL | `herdr-workspace-bridge.test.tsx`, `model-facing-tools.contract.test.ts` | Done |

## 기능 요구사항 (FR) — 열린 파일 읽기 경계·컨텍스트 (#687)

| ID | 요구사항 | 출처 시나리오 | 검증(P02) | 상태 |
|---|---|---|---|---|
| **FR-WORKSPACE-OPEN-FILE.1** | 에이전트용 열린 파일 읽기·쓰기(`workspace_agent_read_open_file`/`workspace_agent_write_open_file`)는 naia-agent `fs-sandbox.ts` 민감 경로 목록과 1MB 상한을 그대로 적용한다(사용자 에디터 자체의 열기·저장은 바뀌지 않는다). | UC-WORKSPACE-OPEN-FILE-EDIT-687 | Rust `agent_open_file_tests`, bridge test | Done |
| **FR-WORKSPACE-OPEN-FILE.2** | 열린 파일 컨텍스트는 Herdr 스냅샷이 없어도 전달된다(herdr=null). | UC-WORKSPACE-OPEN-FILE-EDIT-687 | `herdr-workspace.test.tsx` | Done |
| **FR-WORKSPACE-OPEN-FILE.3** | 워크스페이스 앱은 활성일 때만 컨텍스트를 올리고, 활성화 즉시 다시 올린다. 다른 앱이 활성일 때 그 앱의 컨텍스트를 덮어쓰지 않는다. | UC-WORKSPACE-OPEN-FILE-EDIT-687 | `herdr-workspace.test.tsx` | Done |

## 기능 요구사항 (FR) — 채팅 마크다운 원문 보존 (#683)

| ID | 요구사항 | 출처 시나리오 | 검증(P02) | 상태 |
|---|---|---|---|---|
| **FR-CHAT-MARKDOWN.4** | 감정 태그·무대 지시 정리는 채팅 본문 마크다운을 바꾸지 않는다. 괄호·별표 구간은 한 줄 안의 영어 단어만으로 이루어지고 알려진 동작 단어를 포함할 때만 무대 지시로 지우며, `**굵게**`, 따옴표, 괄호 내용, 목록 항목, 줄 앞 들여쓰기와 줄바꿈은 보존한다. | UC-CHAT-MARKDOWN-FIDELITY-683 | `expression.test.ts`, `ChatMarkdown.test.tsx`, `e2e/chat-tools.spec.ts` | Done |

## 기능 요구사항 (FR) — 채팅 말풍선 줄바꿈

| ID | 요구사항 | 출처 시나리오 | 검증(P02) | 상태 |
|---|---|---|---|---|
| **FR-CHAT-LAYOUT.1** | 채팅 말풍선은 한글 낱말을 줄 중간에서 나누지 않고 좁은 폭에서 다음 줄로 옮긴다. 공백 없는 긴 문자열은 말풍선 너비 안에서 줄바꿈해 가로로 넘치지 않게 한다. | UC1 텍스트 대화 | `packages/shell/e2e/chat-korean-keepall.spec.ts`: 360px 폭 낱말 Range 위치·80자 URL의 `scrollWidth ≤ clientWidth` | Done |

## 기능 요구사항 (FR) — 작은 LLM 떠오름 설정 (#692)

| ID | 요구사항 | 출처 시나리오 | 검증(P02) | 상태 |
|---|---|---|---|---|
| **FR-SURFACING.1** | 설정의 기억(Memory) 탭에 작은 LLM(surfacing · fact extraction) 섹션을 제공하고, 네 가지 선택(Naia 계정 gpt-5.4-nano 기본값, 로컬 Ollama, 로컬 vLLM, 떠오름 끄기)을 라디오 버튼으로 표시한다. | UC-MEMORY-SURFACING-692 | `SmallLlmSection.test.tsx`, `memory-settings.spec.ts` | Done |
| **FR-SURFACING.2** | 상태 안내 줄은 에이전트의 실제 동작 적격성을 그대로 반영한다. 사용자의 명시적 선택 없이 과금 경로가 무단 활성화되지 않으며, 상속된 유료 provider/model인 경우 자동으로 끔 상태로 전환해 설명한다. | UC-MEMORY-SURFACING-692 | `surfacing.test.ts`, `SmallLlmSection.test.tsx` | Done |
| **FR-SURFACING.3** | Naia 로그인 시 미설정 슬롯의 memory 역할 기본값으로 `nextain`/`gpt-5.4-nano`를 자동 적용하되, 사용자가 직접 선택한 memory 역할은 비파괴적으로 유지한다. | UC-MEMORY-SURFACING-692 | `settings-slots.contract.test.ts`, `src/components/__tests__/SettingsTab.test.tsx` (Naia defaults) | Done |
| **FR-SURFACING.4** | Naia 게이트웨이 카탈로그를 확인하여 모델 미배포 시 준비 대기 상태를 안내하고, 카탈로그 조회 실패는 미확인 상태로 취급하여 차단 없이 기본 동작을 유지한다. | UC-MEMORY-SURFACING-692 | `surfacing.test.ts`, `SmallLlmSection.test.tsx` | Done |
| **FR-SURFACING.5** | 로컬 OpenAI 호환 주소(Ollama/vLLM)는 입력 시 끝에 `/v1` 경로가 붙도록 정규화하여 저장하고 검증한다. | UC-MEMORY-SURFACING-692 | `surfacing.test.ts`, `SmallLlmSection.test.tsx` | Done |

P04(2026-09-22): Vitest 단위·컴포넌트·계약 통과, 전체 Shell Vitest 신규 실패 0. 게이트웨이 카탈로그에 gpt-5.4-nano 없음(배포 전) → "준비 대기" 안내 확인. 실 셸 E2E 는 루크 확인 대기.

## 기능 요구사항 (FR) — 문턱 떠오름·기억 도구 (#693)

| ID | 요구사항 | 출처 시나리오 | 검증(P02) | 상태 |
|---|---|---|---|---|
| **FR-SURFACING.6** | 상태 안내 줄은 실제 에이전트 동작 모드(on-llm / on-threshold / off)와 세부 사유(작은 LLM 없음, 상속 과금 회피, 게이트웨이 미배포, 임베딩 부재, 명시적 꺼짐)를 정직하게 반영하고, 문턱 방식일 때는 적용 문턱 수치를 소수점 둘째 자리까지 함께 안내한다. | UC-MEMORY-THRESHOLD-693 | `surfacing.test.ts`, `SmallLlmSection.test.tsx` | Done |
| **FR-SURFACING.7** | 작은 LLM이 없거나 비활성일 때 쓰는 떠오름 민감도를 3단계(덜 자주 0.88 · 보통 0.86 · 더 자주 0.84)로 제공하며, 선택 즉시 `memorySurfacingLevel` 설정으로 영속된다. 작은 LLM이 활성화된 경우에도 자동 회상은 이 문턱 이상의 기억만 포함한다. | UC-MEMORY-THRESHOLD-693 | `surfacing.test.ts`, `SmallLlmSection.test.tsx`, `memory-settings.spec.ts` | Done |
| **FR-SURFACING.8** | 떠오름을 끈 상태(`memorySurfacing: "off"`)의 안내 문구는 기억 기능 자체가 꺼진 것이 아니라 자동 회상만 일어나지 않는 것이며 AI가 필요할 때 기억 도구로 직접 찾는다는 점을 명시하고, 모든 상태에서 기억 도구 사용 가능 안내 힌트를 상시 노출한다. 떠오름을 끈 뒤에도 작은 LLM 없이 다시 켤 수 있다(점수 문턱 선택지). | UC-MEMORY-THRESHOLD-693 | `SmallLlmSection.test.tsx`, `memory-settings.spec.ts` | Done |
| **FR-SURFACING.9** | 사용자는 로그인 여부와 무관하게 "점수 문턱만 쓰기"(`memorySurfacingJudge:"threshold"`)를 고를 수 있고, 이때 떠오름에 작은 LLM을 부르지 않아 비용이 없다. 사실 추출 모델은 바뀌지 않는다. | UC-MEMORY-THRESHOLD-693 | `surfacing.test.ts`, `SmallLlmSection.test.tsx`, `memory-settings.spec.ts` | Done |

P04(2026-09-23): Vitest 전체 통과(신규 실패 0), Playwright e2e/memory-settings.spec.ts 13 통과(문턱 상태·민감도 저장·끄기 문구·점수 문턱만 쓰기 저장). 실 셸 E2E 는 루크 확인 대기.

## 2026-09-24 NVA motion (#714)

| ID | 요구사항 | 출처 시나리오 | 검증(P02) | 상태 |
|---|---|---|---|---|
| **FR-NVA-MOTION.1** | NVA 플레이어는 대기·발화·몸짓 모든 상태에서 캐릭터 전체에 숨쉬기와 흔들림을 입힌다. 상태가 바뀌어도 움직임 위상이 끊기지 않는다. GPU·Ditto 없이 동작한다(FR-NVA-WEB.1 유지). | UC-NVA-MOTION | `packages/shell/src/lib/avatar/__tests__/nva-procedural-motion.test.ts`, `prebaked-renderer.test.ts`, `e2e/nva-motion.spec.ts` | In progress |
| **FR-NVA-MOTION.2** | 매니페스트 `motion`으로 크기와 주기를 조절하거나(`false`면) 끌 수 있다. 잘못된 값은 필드 단위로 기본값을 쓴다. 사용자가 움직임 줄이기를 켜 두면 멈춘다. 가슴선 기본값은 얼굴 상자에서 계산한다. | UC-NVA-MOTION | `nva-procedural-motion.test.ts`, `e2e/nva-motion.spec.ts` | In progress |
| **FR-NVA-MOTION.3** | 층 플레이어에서 발화 애니메이션에 `head_track`이 있으면 머리 층이 몸 클립의 현재 프레임에 맞춰 옮겨지고 돌고 커진다. 없으면 지금처럼 고정 위치다. | UC-NVA-MOTION | `nva-procedural-motion.test.ts`, `nva-layered-player.test.ts` | In progress |

## 기능 요구사항 (FR) — 나이아 앱 PR-1: 매니페스트 v2 스키마 + legacy 프로필 (#735)

| ID | 요구사항 | 출처 시나리오 | 검증(P02) | 상태 |
|---|---|---|---|---|
| **APP-FR-01** | 매니페스트에 `manifest_version`(정수)을 둔다. 없거나 1이면 legacy 프로필로 본다. TS `AppDescriptor` 및 `InstalledAppManifest`에 `profile: "legacy" \| "v2"`와 `manifestVersion`이 전달된다. | UC-APP-MANIFEST-V2 | `app.rs` `slides_package_public_app_json_reads_as_legacy_profile`, `app-loader.test.ts` (`"assigns profile 'legacy' when manifest_version is absent"`, `"assigns profile 'v2' and maps v2 fields when manifest_version is 2"`) | In Progress |
| **APP-FR-02** | v2 선택 필드를 Rust `AppManifest`와 TS `InstalledAppManifest`/`AppDescriptor` 양쪽에서 읽고 전달한다: `context`, `skills[]`, `permissions`, `host_permissions`, `optional_permissions`, `requires[]`, `help`, `data_use`, `descriptions`, `keepAlive`, `publisher`, 도구의 `exported`. | UC-APP-MANIFEST-V2 | `app.rs` `manifest_v2_full_fields_roundtrip`, `app-loader.test.ts` (`"assigns profile 'v2' and maps v2 fields when manifest_version is 2"`) | In Progress |
| **APP-FR-03** | 매니페스트 검사(`validate_manifest`): 알 수 없는 권한(KNOWN_PERMISSIONS 외), 컨텍스트 길이 상한(800자) 초과, 도구 이름 `skill_` 접두사 누락 또는 중복, `browser`/`login-handoff` 권한에 `host_permissions` 미선언은 v2(`manifest_version >= 2`)에서 설치 거부(Error). legacy 앱은 경고(Warning)만 기록하고 설치·로드를 유지한다. 알 수 없는 최상위 매니페스트 필드 및 셸 예약 키(`htmlEntry`, `iconSvg`)는 v2·legacy 모두 경고(Warning, 셸 예약 키는 무시 안내)를 기록하고 설치를 통과시킨다. `extra`는 직렬화에서 제외(`skip_serializing`)되어 셸이 채우는 값을 덮어쓰지 않는다. PR-1 은 `context` 필드 문자열만 제한한다. `context.md` 파일 길이 측정은 경로 가두기(절대 경로·`..`·심볼릭 링크 거부)와 함께 PR-6 에서. | UC-APP-MANIFEST-V2 | `app.rs` tests (`validate_manifest_unknown_permissions_rule`, `validate_manifest_context_length_limit_rule`, `validate_manifest_tool_naming_and_duplicates_rule`, `validate_manifest_browser_requires_host_permissions_rule`, `validate_manifest_unknown_keys_warns`, `validate_manifest_warns_on_shell_reserved_keys`, `shell_filled_fields_cannot_be_overridden_by_app_json`, `list_installed_from_root_shell_filled_fields_cannot_be_overridden_by_app_json`), `app-permissions.test.ts` (`"matches the Rust KNOWN_PERMISSIONS list in app.rs exactly"`, `"identifies known and unknown permissions correctly"`); 설치 거부는 테스트가 아니라 `app_install`/`app_install_store`가 `IssueLevel::Error`에서 거부하는 코드 경로로 처리 | In Progress |
| **APP-FR-04** | `keepAlive: false`가 실제로 적용된다. Rust `AppManifest`에 `keepAlive` 역직렬화 필드를 추가하여 값이 버려지는 결함(T2)을 해결하고, TS 로더에서 등록 시 올바르게 반영한다. | UC-APP-MANIFEST-V2 | `app.rs` `keep_alive_false_preserved_in_manifest`, `app-loader.test.ts` (`"respects an explicit keepAlive:false opt-out in the manifest"`, `"keeps installed apps alive by default so state survives app switches"`) | In Progress |





| **FR-CREDITS-DISPLAY.1** | Naia 계정 사용 비용은 모든 화면에서 "약 N 크레딧"(1크레딧 = $0.001, 달러 × 1,000)으로 표시하고, 셸은 배수를 곱하지 않는다. 자기 API 키 제공자는 달러 "제공사 요금 추정"으로 표시한다. 금액 서식은 `lib/credits.ts` 한 곳을 쓴다. 14개 언어 키 누락 0. | UC-CREDITS-DISPLAY | `credits.test.ts`, `CostDashboard.test.tsx`, `ChatArea.test.tsx`, `WorkProgressArea.test.tsx`, `SettingsTab.test.tsx`, `registry.test.ts`, `i18n-user-facing.test.ts` | In progress |
| **FR-CREDITS-DISPLAY.2** | Steam판(표시 파일 `naia-distribution.txt` 또는 `SteamAppId`=5354630)에서는 크레딧 충전 버튼·naia.land 결제·대시보드 링크와 부족 안내의 웹 결제 문구를 숨긴다. 표시 파일은 데포 해시 목록에 포함되고 CI가 확인한다. | UC-CREDITS-DISPLAY | `src-tauri/src/distribution.rs` 단위 시험, `platform-matrix.test.ts`, `distribution.test.ts`, `CostDashboard.steam.test.tsx`, `SettingsTab.test.tsx` | In progress |

## 기능 요구사항 (FR) — 프로젝트 앱 뼈대와 프로젝트 선택 (#756 단계 1)

| ID | 요구사항 | 출처 시나리오 | 검증(P02) | 상태 |
|---|---|---|---|---|
| **FR-PROJECT-APP.1** | 셸 앱 레지스트리에 내장 프로젝트 앱을 추가한다. 앱은 코딩 에이전트·문서(구 대시보드)·작업(구 내부 이슈) 탭을 제공하고, 선택된 naia-pj-adk 체크아웃의 `projects/*`에서 `_template`, `_template-local`을 제외한 프로젝트를 발견한다. 프로젝트는 이름·ID·repository로 검색할 수 있다. `project.yaml`의 중첩된 `project.id`, `project.repository`, `project.issue_tracker`를 읽고 표시 이름이 없으면 ID를 사용한다. 이 목록 읽기는 별도 profile 설정 파일을 요구하지 않는다. 프로젝트를 선택하면 앱 안에서 열고 선택된 제목을 탭에 유지한다. 빈 목록·설정 오류에 다음 조치를 안내한다. 이 단계에서 각 탭은 접근 가능한 빈 상태이며 Workspace/Herdr 런타임·PTY·코딩 작업자 API를 시작하거나 연결하지 않는다. | UC-PROJECT-APP-SELECT-OPEN-756-S1 | `packages/shell/src-tauri/src/project_catalog.rs` (`lists_projects_and_excludes_both_templates`, `reports_missing_and_malformed_project_configuration`), `packages/shell/e2e-tauri/specs/project-catalog-native.spec.ts` (`Project catalog native IPC — #756 stage 1`); `packages/shell/src/apps/projects/__tests__/project-catalog.test.ts` (`Project catalog — F-01`), `ProjectsApp.test.tsx` (`ProjectsApp — F-01`); `packages/shell/e2e/project-app.spec.ts` (`Project app — stage 1`) | In progress |
| **FR-PROJECT-APP.2** | 프로젝트 앱은 `getAdkPath()`의 저장 경로에서 naia-adk `projects/`를 읽는다. 경로가 없거나 열리지 않을 때만 폴더를 한 번 묻고, 최상위 `projects/` 검증 및 카탈로그 스캔에 성공한 뒤 `setAdkPath()`로 저장한다. `.agents/context/project-index.yaml`은 후보 필터로 쓰지 않는다. 후보 루트는 `projects/` 바로 아래와 각 직계 하위에서 찾으며 밑줄 시작 디렉터리와 심볼릭 링크를 제외한다. 각 후보의 `projects/<프로젝트>/project.yaml`에서 비어 있지 않은 중첩 `project.id`를 데이터 표식으로 삼아 ID와 naia-adk 기준 상대 출처로 검색·표시한다. 색인이 없거나 읽을 수 없고 형식이 잘못된 경우에도 탐색을 계속하고 색인 경로와 사유를 오류 행으로 표시한다. 유효한 프로젝트가 없으면 기대하는 메타데이터와 설정의 naia-adk 경로 재설정 안내를 보인다. 후보 루트 이름을 하드코딩하지 않는다. 프로젝트를 열면 목록·검색을 숨기고 작은 머리줄과 코딩 에이전트·문서(구 대시보드)·작업(구 내부 이슈) 중 설정된 탭만 표시한다. ‘다른 프로젝트 열기’에서 검색·선택을 재사용하고 즉시 전환하며, 취소는 현재 프로젝트로 돌아간다. 정규화한 프로젝트 경로를 상태 식별자로 사용하고 프로젝트별 마지막 탭과 마지막 프로젝트를 사용자별 로컬 상태에 저장·복원한다. 프로젝트 앱은 레지스트리와 앱 막대에 하나만 둔다. 단계 2는 화면의 빈 상태만 제공하며 실제 코딩 에이전트·문서·작업 연결은 수행하지 않는다. | UC-PROJECT-APP-SINGLE-OPEN-756-S2 | `packages/shell/src-tauri/src/project_catalog.rs` — data-driven first/second-level scan, nested ID, boundary, symlink, entry/row/YAML limits and project-index error row; `packages/shell/src/apps/projects/__tests__/project-catalog.test.ts`, `ProjectsApp.test.tsx`, `project-session.test.ts`; `packages/shell/e2e-tauri/specs/project-catalog-native.spec.ts`; `packages/shell/e2e/project-app.spec.ts` | Pending |
| **FR-PROJECT-APP.3** | 프로젝트 앱의 탭 레이블을 14개 전체 로케일에서 `dashboard` → `문서`/`Docs`, `issues` → `작업`/`Tasks`(관련 열기 버튼·섹션 제목·미설정 안내 문구 포함)로 정돈하되 탭 ID(`agent` \| `dashboard` \| `issues`)와 저장 세션 포맷은 유지한다. `project.yaml`에서 기존 `dashboard_url`/`issues_url`에 더해 별칭 `docs_url`/`tasks_url`(둘 다 존재하면 별칭 우선)을 카탈로그 스캔과 런타임 설정 읽기 양쪽에서 수용한다. 문서 탭은 문서 URL 값이 존재하거나(잘못된 URL이어도 오류 표시를 위해 노출) `docs_dirs`가 설정된 경우에만 표시하고, 작업 탭은 작업 URL 값이 존재할 때만 표시하며, 코딩 에이전트 탭은 항상 표시한다. 표시되는 탭이 하나뿐이면 탭 목록(`role="tablist"`)을 숨기고 접근 가능한 제목을 유지한다. 저장된 탭이 숨겨진 경우 `agent`로 폴백하고, 방향키/Home/End는 표시된 탭만 순환한다. 카탈로그 화면에는 저장된 `naia-adk` 경로(`getAdkPath`)를 재스캔하는 ‘다시 읽기/Reload’ 버튼을 추가해 진행·오류 상태를 표시하고 현재 프로젝트가 여전히 존재하면 유지한다. | UC-PROJECT-APP-PANELS-CLASS-20261025 | `packages/shell/src/apps/projects/__tests__/ProjectsApp.test.tsx`, `project-catalog.test.ts`; `packages/shell/src-tauri/src/project_catalog.rs`, `project_catalog_runtime.rs`; `packages/shell/e2e/project-app.spec.ts` | Done |
| **FR-PROJECT-APP.4** | `project.yaml`의 `project:` 아래에 수업·실습 프로젝트용 선택 키 `coding_app`(`claude\|codex\|muse\|opencode`, 프로젝트에 아직 선택이 없을 때 기본 선택, 무효 값은 무시·디버그 로그), `docs_dirs`(체크아웃 내부 상대 디렉터리 최대 16개; 절대 경로·`..`·역슬래시·빈 값·심볼릭 링크·체크아웃 밖 거부), `class.baseline_ref`(`^[0-9a-fA-F]{7,40}$`; YAML 문자열 또는 해당 문자열로 변환 가능한 숫자 값을 처리)를 지원한다. `docs_dirs`가 설정되면 `ProjectCatalogAuthority`로 검증된 `project_docs_list(adapterRoot, projectPath)`(설정한 폴더 아래 대소문자 무관 `.md` 일반 파일 재귀 탐색, `.` 시작 이름·심볼릭 링크 제외, 깊이 8·방문 항목 20000개·결과 2000개 상한, 없는 폴더는 빈 결과)와 `project_docs_read(adapterRoot, projectPath, relativePath)`(호출마다 재검증·canonicalize·`starts_with`·심볼릭 링크 거부·1 MiB 상한 UTF-8 본문) 명령을 제공하고, 프런트엔드 `ProjectDocsPanel`에서 폴더별 그룹 목록, `MarkdownPreview` 읽기 전용 미리보기, 새로 고침 버튼, 빈 상태, 복구 안내가 있는 오류 상태, 목록·본문 요청의 10초 시간 제한, 좁은 폭 세로 적층 레이아웃(문서 URL도 함께 설정된 경우 상단에 별도 창 열기 영역 포함)을 표시한다. 공개 저장소 예시로 `examples/class-project/project.yaml`을 제공한다. | UC-PROJECT-APP-PANELS-CLASS-20261025 | `packages/shell/src/apps/projects/__tests__/ProjectsApp.test.tsx`, `ProjectDocsPanel.test.tsx`, `project-catalog.test.ts`; `packages/shell/src-tauri/src/project_catalog.rs`, `project_catalog_runtime.rs`; `packages/shell/e2e/project-app.spec.ts` | Done |
| **FR-PROJECT-APP.5** | 수업 프로젝트(`class.baseline_ref` 유효) 머리줄에 ‘수업 초기화/Reset class’ 보조 버튼과 확인 대화상자(`role="dialog"`, `aria-modal`, 초기 포커스 취소, `Tab`/`Shift+Tab` 창 내 순환, 배경 `inert`/`aria-hidden` 비활성화, 취소·Escape·완료 후 ‘수업 초기화’ 버튼으로 포커스 복귀)를 제공한다. 확인 시 실행·시작 중인 코딩 에이전트가 있으면 먼저 `stopProjectAgent`로 중지하고 세션 종료를 확인한 뒤 `project_class_reset(adapterRoot, projectPath)`을 호출하며, 초기화 진행 중에는 UI에서 에이전트 시작을 비활성화하고 백엔드에서도 같은 잠금 안에서 활성 PTY 검사와 체크아웃 초기화 키 등록(Drop 가드로 성공·실패·패닉 시 해제)을 수행해 초기화 중 새 에이전트 시작을 `class_reset_in_progress`(한·영 문구 및 타 로케일 영문 폴백)로 거부한다. 백엔드는 카탈로그 권한·체크아웃·`class.baseline_ref`(`not_class_project`)·활성 PTY 부재(`agent_running`)·자체 `.git` 실제 디렉터리 존재 및 `git rev-parse --show-toplevel`·`--absolute-git-dir`·`--git-common-dir` 일치(`not_git_repo`, git 환경변수 제거 및 `GIT_CEILING_DIRECTORIES` 설정, git 미설치 시 `git_unavailable`)·`<ref>^{commit}` 존재(`baseline_missing`)를 검증한 뒤, `git diff --name-only -z <ref>` ∪ `git ls-files --others --exclude-standard -z`의 존재하는 일반 파일(심볼릭 링크 제외, 체크아웃 내부 canonicalize 확인)을 `<adapter>/class-backups/<checkout-name>-<YYYYMMDD-HHMMSS>/files/<relative path>`에 새로 생성(`backup_exists`, `backup_failed`)하여 복사하고 `<adapter>/class-backups/<checkout-name>-<YYYYMMDD-HHMMSS>/manifest.json`(`{ baselineRef, previousHead, createdAt, files, deleted }`)을 나란히 기록한 다음, `git reset --hard <ref>`와 `git clean -fd`(ignored 파일 유지; 실패 시 `reset_failed`)를 실행한다. 복원 단계 이전의 모든 실패는 체크아웃을 변경하지 않는다(fail-closed). 완료 후 백업 상대 경로와 파일 수를 표시하고 열려 있는 문서 패널을 새로 고친다. 또한 프로젝트 앱 아이콘을 로봇 이모지에서 세 에이전트 실루엣과 반짝임이 있는 전용 SVG(`projects-icon.svg?raw`)로 교체한다. | UC-PROJECT-APP-PANELS-CLASS-20261025 | `packages/shell/src/apps/projects/__tests__/ProjectsApp.test.tsx`; `packages/shell/src-tauri/src/project_catalog_runtime.rs`; `packages/shell/e2e/project-app.spec.ts` | Done |

| **FR-PROJECT-APP.3** | 프로젝트 앱에서 OpenCode를 시작할 때 프론트엔드는 빌드 인스턴스의 `LAB_GATEWAY_URL`과 `naia-settings/config.json`의 주 모델 제공자·모델을 전달한다. 캐시된 게이트웨이 메타데이터가 선택 모델의 도구 지원과 운영 상태를 확인하면 해당 모델을 쓰고, 그렇지 않으면 `deepseek-v4-flash`로 대체한다. 사용자 전역·프로젝트 설정의 에이전트별 모델보다 Naia 모델이 우선한다. Rust는 OpenCode에만 보안 저장소의 Naia 키와 JSON 설정을 환경 변수로 전달하며, 설정 파일·`auth.json`·사용자 OpenCode 설정은 읽거나 쓰지 않는다. Naia 키는 설정 본문·인자·로그·파일에 들어가지 않는다. 주소는 `naia_balance_endpoint`의 신뢰 HTTPS·루프백 규칙으로 확인하며, 검증 실패 또는 키 없음이면 두 환경 변수를 제거한다. 키가 없으면 OpenCode 실행 상태와 구분되는 로그인 안내를 표시한다. 키 변경·재로그인·로그아웃 시 세션의 메모리 fingerprint가 새 자격과 다르면 기존 세션을 종료하고 새로 시작한다. | UC-PROJECT-APP-LOCAL-756-S3 | `project-agent-runtime.test.ts`, `registry.test.ts`, `commands.rs` — 모델·환경 구성·신뢰 주소·세션 fingerprint; `ProjectAgentPanel.test.tsx`; `packages/shell/e2e/project-app.spec.ts` — 로그인 안내와 좁은 화면 | In progress |

## 비기능 요구사항 (NFR) — 프로젝트 앱 경계와 접근성 (#756 단계 1)

| ID | 요구사항 | 출처 시나리오 | 검증(P02) | 상태 |
|---|---|---|---|---|
| **NFR-PROJECT-APP.1** | 탐색과 설정 읽기는 사용자가 선택한 naia-pj-adk 체크아웃 내부로 제한한다. 경로가 루트 밖으로 확장되지 않도록 하고, 누락·잘못된 설정을 성공으로 표시하지 않으며 문제 파일과 복구 다음 조치를 안내한다. 탭은 이름·선택 상태·키보드 이동을 접근 가능한 탭 의미로 노출하고, 진행·빈 목록·성공·오류 상태를 좁은 창에서도 읽고 조작할 수 있게 한다. | UC-PROJECT-APP-SELECT-OPEN-756-S1 | `project-catalog.test.ts` (`Project catalog — F-01`), `ProjectsApp.test.tsx` (`ProjectsApp — F-01`); `packages/shell/e2e/project-app.spec.ts` (`Project app — stage 1`) | In progress |
| **NFR-PROJECT-APP.2** | 카탈로그는 canonical naia-adk 경계와 기대 부모 관계를 검증하고 symlink를 따라가지 않는다. 전체 순회 디렉터리 항목과 표시 행은 각각 200개, YAML은 파일당 64 KiB로 제한하며 잘림·초과 크기·메타데이터 및 디렉터리 오류를 루트 기준 상대 경로와 사유로 표시한다. 프로젝트 상태는 정규화 프로젝트 경로로 분리하고 셸 재시작 때 마지막 프로젝트와 해당 탭을 복원한다. 목록·검색은 프로젝트를 열었을 때 숨기고 탭 및 전환·키보드 조작을 좁은 화면에서도 사용할 수 있게 한다. 앱 막대 항목 수는 프로젝트 수와 무관하게 하나로 유지한다. | UC-PROJECT-APP-SINGLE-OPEN-756-S2 | `packages/shell/src-tauri/src/project_catalog.rs` — boundary, symlink, scan/display/YAML limits; `packages/shell/src/apps/projects/__tests__/ProjectsApp.test.tsx`, `project-session.test.ts`; `packages/shell/e2e/project-app.spec.ts` | Pending |
| **NFR-PROJECT-APP.3** | `project_docs_list`, `project_docs_read`, `project_class_reset`은 모두 `ProjectCatalogAuthority`와 `resolve_project_checkout`으로 검증된 경로만 사용하며 심볼릭 링크를 따라가지 않는다. 문서 탐색은 최대 16개 폴더·깊이 8·방문 항목 20000개·결과 2000개 항목, 본문 읽기는 1 MiB로 제한한다. 수업 초기화는 자식 git 프로세스에서 `GIT_DIR`·`GIT_WORK_TREE`·`GIT_INDEX_FILE`·`GIT_OBJECT_DIRECTORY`·`GIT_COMMON_DIR`를 제거하고 `GIT_CEILING_DIRECTORIES`를 체크아웃 부모로 고정해 상위 저장소 오염을 막으며, Windows에서는 콘솔 창 없이 실행하고, 로그에 개인 절대 경로를 남기지 않는다. | UC-PROJECT-APP-PANELS-CLASS-20261025 | `packages/shell/src-tauri/src/project_catalog.rs`, `packages/shell/src-tauri/src/project_catalog_runtime.rs`; `packages/shell/src/apps/projects/__tests__/ProjectsApp.test.tsx`; `packages/shell/e2e/project-app.spec.ts` | Done |

## 비기능 요구사항 (NFR) — OpenCode Naia 자격·상태 (#756 W024 1단계)

| ID | 요구사항 | 출처 시나리오 | 검증(P02) | 상태 |
|---|---|---|---|---|
| **NFR-PROJECT-APP.3** | Naia 키 값은 OpenCode 하위 프로세스의 `NAIA_GATEWAY_KEY` 환경 변수로만 전달한다. `OPENCODE_CONFIG_CONTENT` JSON은 `{env:NAIA_GATEWAY_KEY}` 참조만 담고, 키 값은 로그·설정 JSON·인자·저장 파일에 포함하지 않는다. OpenCode를 포함한 자식 프로세스는 상위 환경의 `NAIA_GATEWAY_KEY`와 `OPENCODE_CONFIG_CONTENT`를 먼저 제거하며, 신뢰하지 않는 게이트웨이 또는 키 없음이면 값을 설정하지 않는다. 환경 변수는 Windows `.cmd` shuttle과 직접 실행 모두에 적용된다. 인증 변경 판단에는 원본 키 대신 메모리 내 fingerprint를 쓰며 이를 로그·응답에 노출하지 않는다. 로그인 필요 안내는 진행 상태와 구분된 텍스트 live region으로 표시하고 기본·빈 상태·진행·성공·오류·좁은 폭에서 복구 행동을 알 수 있어야 한다. 인증 완료 이벤트만으로 키 저장 전에 잔액 조회를 시작하지 않는다. | UC-PROJECT-APP-LOCAL-756-S3 | Rust `commands.rs`/`types.rs`; `project-agent-runtime.test.ts`; `ProjectAgentPanel.test.tsx`; `CostDashboard.test.tsx`; `SettingsTab.test.tsx`; `AdkSetupScreen.test.tsx`; `packages/shell/e2e/project-app.spec.ts` | In progress |

## 2026-10-23 NVA 화면·gesture와 로컬 음성 선택

| ID | 요구사항 | 출처 시나리오 | 검증(P02) | 상태 |
|---|---|---|---|---|
| **FR-NVA-CAMERA.1** | NVA 캔버스는 확대 배율 기본 1배, 범위 0.5~3배를 제공하고 translate 이동과 함께 적용한다. 휠 확대·축소는 passive 차단으로 동작하며, 접근 가능한 +/- 단추, 초기화(배율 1·이동 0), 저장(배율+이동)을 제공한다. 유효하지 않은 저장 배율은 1배로 정규화한다. VRM 카메라 입력은 회귀하지 않는다. | UC-NVA-CAMERA-GESTURE-1022 | `VideoAvatarCanvas.test.tsx`, `camera-actions.test.ts`, `ui-preferences.test.ts`, `e2e/nva-prebaked.spec.ts` | Done |
| **FR-NVA-PLAYBACK.1** | Shell 음성 발화가 끝나거나 중단될 때 대기 영상을 0초로 되감지 않고 마지막 재생 위치에서 이어 재생한다. 처음 시작·NVA 묶음 교체 때만 0초부터 시작할 수 있다. | UC-NVA-CAMERA-GESTURE-1022 | `prebaked-renderer.test.ts` — idle resume and speaking transition | Done |
| **FR-NVA-GESTURE.1** | NVA renderer는 `animKind`가 gesture인 항목의 key·label 목록을 제공하고 `playAction(key)`로 존재하는 동작만 무음 1회 재생 후 `ended`에서 대기로 복귀한다. 말하는 중에는 무시하고 없는 key도 무시한다. gesture가 있을 때만 label 단추와 AI 안내를 제공한다. AI 표기는 `[[gesture:key]]`이며 적합한 경우 한 번만 사용한다. 응답의 gesture 표기는 스트림 경계와 무관하게 화면·TTS에서 제거한다. 새 클립, 립싱크 및 layered player 연결은 하지 않는다. | UC-NVA-CAMERA-GESTURE-1022 | `prebaked-renderer.test.ts`, `nva-gesture-trigger.test.ts`, `persona.test.ts`, `persona-disabled.test.ts`, `ChatArea.test.tsx`, `AiControlBar.test.tsx`, `e2e/nva-prebaked.spec.ts` | Done |
| **FR-VOICE-LOCAL-RETURN.1** | 로컬 음성 엔진이 이미 실행 중인 상태에서 Edge 뒤 local 제공자를 다시 선택하면 provider=`naia-local-voice`, TTS와 local voice가 활성화된 설정을 상태·저장소·Naia 설정에 기록한다. 비어 있거나 loopback 호스트일 때만 local 기본 호스트로 정규화하고, 원격 TTS 호스트는 보존한다. | UC-NVA-CAMERA-GESTURE-1022 | `SettingsTab.test.tsx` — running local voice Edge→local; `e2e/settings-slots.spec.ts` — running local provider change | Done |

## 2026-10-25 NVA 동작 단축키·채팅 배치·AI 활용

아래 FR-NVA-GESTURE.2~3은 FR-NVA-GESTURE.1의 발견성·AI 사용 시점에 관한 상충 문구를 대체한다. `.1`의 NVA gesture 목록, `playAction`, 무음 1회 재생, 알 수 없는 key 무시, 응답 표기 제거, 새 클립·립싱크·layered player 금지 계약은 계속 적용한다.

| ID | 요구사항 | 출처 시나리오 | 검증(P02) | 상태 |
|---|---|---|---|---|
| **FR-NVA-GESTURE.2** | 활성 renderer의 gesture 순서 1~9번을 Alt+1~Alt+9로 실행한다. 판정은 `event.code`의 `Digit1`~`Digit9`를 사용하며 키패드 숫자는 제외한다. 입력 textarea에서도 일치하는 동작은 `preventDefault`해 문자가 들어가지 않게 한다. 동작이 없거나 번호가 범위를 벗어난 경우에는 이벤트를 막지 않는다. Alt 단독만 허용하고 Ctrl/Meta/Shift, repeat, `isComposing`, keyCode 229, AltGr(AltGraph modifier state 포함)를 제외한다. `.xterm` 포커스에서는 readline 입력을 보호해 통과시키고 기본 Alt+숫자 동작이 없는 CodeMirror에서는 허용한다. gesture 단추는 채팅 탭에서만 입력 막대 바로 위에 표시하고 아바타 오버레이의 중복 묶음을 제거한다. 각 단추의 `title`과 접근성 이름에 플랫폼 표기 `Alt+n` 또는 `⌥n`을 넣는다. 확대·이동·초기화 단추는 오버레이에 유지하고, 활성 아바타 교체 때 목록을 갱신한다. | UC-NVA-ACTION-HOTKEYS-20261025 | `nva-action-hotkeys.test.ts`, `NvaGestureActions.test.tsx`, `AiControlBar.test.tsx`, `e2e/nva-prebaked.spec.ts` | Done |
| **FR-NVA-GESTURE.3** | 동작이 있을 때만 AI 안내를 제공하고 각 동작 label·key와 사용자 단축키를 전달한다. 인사·반가움·기쁨·축하·응원 등 의미가 맞는 경우 적극 활용을 권장하되 응답당 최대 하나, 연속 응답에서 같은 key 반복 금지, 정보 전달·진지함·슬픔에는 사용 금지로 안내한다. 기존 `[[gesture:key]]` 표기를 유지하고 화면·TTS에서 제거한다. AI 재생은 어떤 AI/수동 gesture든 직전 재생과 최소 15초 간격을 두고 같은 key는 60초 동안 다시 재생하지 않는다. 단추·단축키의 수동 재생은 제한하지 않지만 실제 재생이 시작된 경우에만 key/time을 제한기에 기록해 AI의 즉시 반복을 막는다. TTS/음성 출력이 켜져 있으면 AI gesture를 최대 하나 대기시키고 응답 생성·TTS pipeline·audio queue·cascade TTS job·audio player가 모두 idle인 뒤 재생한다. 음성이 꺼져 있으면 표기 수신 즉시 재생한다. `handleSend`로 새 메시지를 실제 전송하거나 취소·renderer 교체·TTS/슬라이드 낭독 인터럽트가 발생하면 대기 동작을 버리고, 입력 초안 편집만으로는 버리지 않는다(실시간 음성 transcript는 전송된 입력). 수동 gesture는 말하는 중 재생되지 않으며 재생되지 않은 시도는 제한기에 기록하지 않는다. | UC-NVA-ACTION-HOTKEYS-20261025 | `persona.test.ts`, `persona-disabled.test.ts`, `nva-gesture-rate-limiter.test.ts`, `prebaked-renderer.test.ts`, `nva-gesture-trigger.test.ts`, `nva-action-hotkeys.test.ts`, `ChatArea.test.tsx`, `NvaGestureActions.test.tsx`, `VideoAvatarCanvas.test.tsx`, `e2e/nva-prebaked.spec.ts` | Done |

## 기능 요구사항 (FR) — Studio에서 쉘로 NVA 적용 (#105)

| ID | 요구사항 | 출처 시나리오 | 검증(P02) | 상태 |
|---|---|---|---|---|
| **FR-STUDIO-NVA-APPLY.1** | Studio의 아바타 탭은 `쉘에 적용` 링크를 제공하고 기존 NVA 다운로드를 보조 메뉴에 유지한다. 링크에는 검증 가능한 아바타 ID와 production/development 환경만 담는다. 쉘은 허용된 HTTPS 게이트웨이에서 로그인 자격으로 미리보기·NVA를 요청하며 외부 호스트·리다이렉트·비밀 query를 거부한다. 다운로드는 메모리에 통째로 올리지 않고 임시 파일로 받으며 200 MiB 이하이고 SHA-256과 ZIP 매니페스트를 확인한다. 쉘이 꺼져 있으면 링크가 쉘을 실행하고, 같은 아바타·환경 링크가 처리 전에 다시 오면 한 번만 묻는다. 이름·미리보기를 보여 주고 사용자 확인 뒤에만 다운로드하며 기존 NVA 매니페스트 검사가 통과한 경우에만 가져오기·선택을 저장한다. 로그인 필요·성공·실패 이유를 화면에 보이고, 링크 후 Studio가 계속 보이면 설치 안내를 제공한다. | UC-SHELL-STUDIO-NVA-APPLY-105 | `naia.land` 저장소 `src/features/studio-v2/persona/__tests__/studio-nva-apply.test.tsx`; `packages/shell/src-tauri/src/studio_nva_apply.rs` parser·queue·archive·integrity·streaming tests; `packages/shell/src-tauri/src/lib.rs` `mutex_name_matches_tauri_identifier`; `packages/shell/src/lib/__tests__/studio-nva-apply.test.ts` | In progress |

## 기능 요구사항 (FR) — 캐릭터 카드 설정놀이 설치 앱 (`land.naia.charcard`, D81)

| ID | 요구사항 | 출처 시나리오 | 검증(P02) | 상태 |
|---|---|---|---|---|
| **FR-CHARCARD.1** | PNG(`tEXt`/`iTXt`의 `ccv3` 우선·`chara` 폴백, 모든 청크 CRC32 및 `IEND` 종단 필수, 깨진 `ccv3`에서 `chara`로 내려가지 않음), JSON(V3·V2 봉투 `data` 객체·`data.name` 필수, `spec_version` 문자열 접두사 검사·`null`/비문자열 거부, V1 호환), CHARX(`.charx` ZIP의 `card.json` 저장 방식 0·8, `embeded://`/`embedded://` `icon` 그림 추출, 경로 탈출 무시, ZIP 항목 최대 2,000개·압축 푼 합계 최대 50MiB·아이콘 최대 10MiB, 방식 0·8만 허용, ZIP64·암호화 거부, 로컬·중앙 머리의 방식·이름 및 데이터 기술자 비트가 꺼진 항목의 CRC·압축 크기·원래 크기 대조). PNG·CHARX 그림은 각 변 최대 8,192 및 최대 33,554,432픽셀을 지키고 크기를 읽을 수 있을 때만 표시하며, 나머지는 그림 없이 저장하고 경고한다. 캐릭터 카드를 해석하고, 잘못된 입력·크기 상한 초과를 구분된 오류 코드로 거부한다. | UC-CHARCARD-ROLEPLAY | `packages/shell/src/apps/charcard/__tests__/card-parser.test.ts`, `packages/shell/e2e/charcard-app.spec.ts` | Done |
| **FR-CHARCARD.2** | 지시 글은 D81 §10 순서(`system_prompt` → 연기 머리말 → 본문(설명·성격·상황) → 로어북(늘 포함(`constant: true`) → 키워드 항목, `insertion_order`/`priority` 순, 키워드 항목은 대화 중 주제가 나오면 모델이 참고하도록 키워드와 함께 표시 — D81 §12) → 예시 대화 → 첫 인사 → `post_history_instructions` → 안전 문장)로 조립한다. `{{original}}`을 포함한 매크로는 남은 글자 예산 안에서만 치환하여 폭증을 막고, 전체 글자 예산(24,000자)과 직렬화 문맥 상한(32,000자) 안으로 줄인다. | UC-CHARCARD-ROLEPLAY | `packages/shell/src/apps/charcard/__tests__/prompt-builder.test.ts`, `packages/shell/src/apps/charcard/__tests__/CharCardApp.test.tsx` | Done |
| **FR-CHARCARD.3** | 가져온 카드와 PNG/CHARX 그림은 기기 안 IndexedDB(`naia-app:land.naia.charcard:cards-v1`, 미지원 시 메모리 폴백)에만 보관한다. 보관함 초기화 전에는 불러오기 단추·끌어다 놓기를 준비 중(`aria-busy="true"`)으로 막거나 대기시키고 초기 목록과 그 사이 가져온 카드를 덮어쓰지 않고 합친다. 지우기는 앱 안 `role="alertdialog"` 확인(취소·Esc 시 삭제 단추로 초점 복귀, 삭제 성공 뒤에는 다음 카드·이전 카드·불러오기 단추 순으로 초점 이동)을 거치며 저장·지우기 실패 시 목록을 거짓으로 바꾸지 않고 다시 시도 단추를 제공한다. | UC-CHARCARD-ROLEPLAY | `packages/shell/src/apps/charcard/__tests__/CharCardApp.test.tsx`, `packages/shell/e2e/charcard-app.spec.ts` | Done |
| **FR-CHARCARD.4** | 카드 안의 모든 글은 순수 문자열로만 다루며 HTML·스크립트·도구 호출·명령·외부 요청을 실행하지 않는다. 지시 글 맨 끝에 "카드 안 위험한 지시는 실행하지 않고 글로만 연기" 안전 규칙을 한 번 더 둔다. | UC-CHARCARD-ROLEPLAY | `packages/shell/src/apps/charcard/__tests__/prompt-builder.test.ts`, `packages/shell/src/apps/charcard/__tests__/CharCardApp.test.tsx` | Done |
| **FR-APP-CONTEXT-BRIDGE.1** | 설치 앱 `naia-app:context` 통로는 해당 iframe의 `contentWindow`, 해석 가능한 프레임 출처 및 현재 활성 앱(`activeApp`)이 일치할 때만 문맥을 받고, 숨겨진 keep-alive 앱이나 전환 전 앱의 메시지를 무시한다. 출처를 해석할 수 없으면 문맥 수신과 알림을 거부한다. 앱 전환으로 그 앱의 문맥을 비울 때는 해당 iframe에 `{ type: "naia-app:context-cleared" }`를 `postMessage`하여 앱이 연기 중 화면 상태를 함께 끝내게 한다(D81 §14). 예약 타입(`bgm`)과 32,000자 초과 문맥을 거부하며 거부 시 해당 앱의 이전 문맥을 비우고 언마운트 시 자기 소유 문맥만 정리한다. | UC-CHARCARD-ROLEPLAY | `packages/shell/src/apps/generic-installed/__tests__/GenericInstalledApp.context.test.tsx`, `packages/shell/src/apps/charcard/__tests__/CharCardApp.test.tsx` | Done |
| **FR-CHARCARD-SPK.1** | 캐릭터 카드 앱은 작은 머리말(제목 '캐릭터 카드'·보관 안내·가져오기/만들기 도구모음)과 보관함 목록을 먼저 보이고, 여섯 범위 구분 안내와 작품 탐색·용어 풀이는 접힌 부가 정보로 둔다. '역할놀이 시작' 한 가지 주요 동작만 두고 머리말의 중복 시작 단추는 두지 않으며, 시작 전에 모델에 전달되는 범위(이름·대화 속 내 이름·선택 첫 인사·설명·성격·상황·예시·활성 로어북 수·잘림 여부)를 공개한다. `.nva`·`.naia`를 표준 카드 파일로 표기하지 않으며, '아바타 바꾸기'·'캐릭터 테마 가져오기'는 카드가 없어도 보이고 실제 `.nva` 관리·`.naia` 가져오기 동작에 초점을 맞추는 좁은 호스트 동작(`naia-app:open-settings-tab`, 허용 탭·허용 초점·복귀 앱만)으로 연결하고 같은 카드로 돌아온다. 호스트 없는 단독 실행에서는 죽은 연결 단추를 보이지 않는다. 새 단추·입력·선택은 이름·보이는 초점·키보드·44CSSpx 터치·`data-track-id`를 갖추고, 폰 목록→상세/돌아가기 흐름에서 가로 넘침·가림이 없으며 라이트·다크·긴 이름·넓은 화면에서도 깨지지 않는다. | UC-CHARCARD-SPK | `packages/shell/src/apps/charcard/__tests__/charcard-spk-distinction.test.tsx`, `packages/shell/src/apps/charcard/__tests__/CharCardApp.test.tsx`, `packages/shell/src/apps/charcard/__tests__/charcard-spk-mobile.test.tsx`, `packages/shell/src/apps/__tests__/installed-app-open-settings-tab.test.ts` | Done |
| **FR-CHARCARD-SPK.2** | 설정 › 페르소나는 '평소 성격과 말투' 폼으로 유지하고, 그 위에 현재 역할 상태(없음·역할명, 저장·호스트 단일 역할)와 '캐릭터 카드 열기' 바로가기를 둔다. 카드 보관함 접근·가져오기·편집·적용·삭제는 기존 설정 내 저장 카드 보기와 카드 앱 양쪽에서 그대로 쓸 수 있어 기능을 잃지 않는다. 역할이 켜진 동안 평소 말투를 고치면 '역할놀이를 끝내면 적용' 취지로 안내하고, 끝내기·삭제는 저장된 사용자 이름·페르소나(`b2cUserPersona`·`b2cUserAgentName` 보존 키, `effective-persona.ts` 계약)로 복귀하며 호스트 역할도 함께 푼다. 캐릭터 카드↔설정↔홈 이동 때 단일 역할만 유지하고 명시적 끝내기·삭제·세션 초기화 때만 풀며, 다른 일시 문맥은 그대로 둔다. | UC-CHARCARD-SPK | `packages/shell/src/components/__tests__/SettingsTab.test.tsx (SP-K block)`, `packages/shell/src/stores/__tests__/app-charcard-role.test.ts`, `packages/shell/src/lib/__tests__/effective-persona.test.ts` | Done |
| **FR-CHARCARD-SPK.3** | `.naia` ZIP 가져오기는 보관 목록 추가와 적용을 분리한다. 가져온 직후에는 포함 범위(인물 `.nva` 유무·배경 수·목소리 유무·동봉 캐릭터 카드 유무)를 미리 보여 주고 '테마 적용' 명시 확인 뒤에만 `onTheme`을 호출한다. 취소·손상·지원 불가·일부 자산 저장 실패 때는 활성 테마·아바타·목소리·배경과 사용자 페르소나를 바꾸지 않고, 동봉 카드는 보관함에 넣기만 한다. JSON `.naia`는 기존대로 목록에만 추가한다. | UC-CHARCARD-SPK | `packages/shell/src/components/__tests__/CharacterThemeSettings.naia-zip-apply.test.tsx` | Done |
| **FR-CHARCARD-SPK.4** | 설정 용어·경로를 통합한다. 한국어 '화면 테마'는 UI 밝게/어둡게에만, '배경화면'은 장면에만, '평소 성격과 말투'는 페르소나 설정에, '아바타'는 개별 `.nva`에, '캐릭터 테마'는 `.naia` 묶음에만 쓰고 '캐릭터 카드' 앱 제목을 legacy로 바꾸지 않는다. 웹에서는 `.naia` 관리를 `CharacterThemeSettings` 단일 구현·단일 설정원으로 아바타 탭의 `.nva` 옆에 두고, 페르소나 탭에는 기본 컨트롤과 접힌 '기존 카드 관리'만 둔다. 카드 앱의 '캐릭터 테마 가져오기'는 `avatar`+`theme-import`로 펼쳐진 `.naia` 가져오기에 초점을 맞추고, '아바타 바꾸기'는 `avatar`+`nva-manage`로 연다. 브리지는 허용 탭·초점·복귀 앱(`land.naia.charcard`)만 받는다. 카드 앱 복귀 시 '캐릭터 카드 열기'와 '돌아가기'를 중복 표시하지 않고 돌아가는 길은 하나만 두며, 첫 설정 화면에 경쟁 생성/가져오기 허브·중복 공통 컨트롤·되돌릴 수 없는 삭제를 두지 않는다. 기존 저장 카드 보기·가져오기·내보내기·해제는 그대로 두고, 미리보기만으로 역할을 적용하거나 이름·페르소나를 덮어쓰지 않으며, 손상·지원 불가 파일은 거부한다. 스튜디오 연결은 테마 만들기에만, 둘러보기는 기존 실제 목적지에만 쓰고 새 번역 공백을 두지 않는다. | UC-CHARCARD-SPK | `packages/shell/src/components/__tests__/SettingsTab.spk-language.test.tsx`, `packages/shell/src/components/__tests__/CharacterThemeSettings.modes.test.tsx`, `packages/shell/src/apps/__tests__/installed-app-open-settings-tab.test.ts` | Done |
| **FR-CHARCARD-SPK.5** | 카드 보관함을 닫거나 설정을 열어도 호스트가 유지한 역할은 대화와 카드에 동일하게 표시한다. 대화에서 역할놀이를 끝내면 양쪽에서 해제되며 평소 말투는 유지된다. | UC-CHARCARD-SPK | AppMainContent.web-home-no-block, installed-app-open-settings-tab, GenericInstalledApp.context, Chromium 390·1366 | Done |
| **FR-CHARCARD-SPK.6** | 첫 테마 적용은 저장 직후 파일 목록을 다시 읽는다. 묶음에 없는 목소리와 배경은 유지한다. 영상 확인 시간 초과와 잘못된 파일을 구분하며 적용 재시도 시 보관함에 중복으로 넣지 않는다. | UC-CHARCARD-SPK | SettingsTab.spk-language, CharacterThemeSettings.naia-zip-apply, web-settings-assets | Done |
| **FR-CHARCARD-SPK.7** | 캐릭터 테마 미리보기는 동봉된 기본 배경과 실제 인물의 대기 장면만 사용한다. 누락·손상 시 대체 이미지를 표시하지 않고 변경·닫기 때 미디어 주소를 정리한다. | UC-CHARCARD-SPK | ThemePreviewArtwork, 실제 묶음으로 적용·취소 | Done |

## 기능 요구사항 (FR) — 0.2.4 앱 노출 정리 (2026-10-25)

| ID | 요구사항 | 출처 시나리오 | 검증(P02) | 상태 |
|---|---|---|---|---|
| **FR-APP-STORE-ENTRY.1** | 앱 막대에 앱 레지스트리와 독립된 고정 앱스토어 버튼을 표시한다. 버튼과 기존 `+` 대화상자 항목은 한 URL/열기 함수를 공유해 현재 로케일의 `${NAIA_WEB_BASE_URL}/{locale}/apps`를 단일 `app-store` Tauri 창에서 연다. 이미 열려 있으면 표시·포커스하고 앱 전환은 하지 않는다. Steam 판에서는 두 진입점을 숨긴다. 버튼은 번역된 접근 가능한 이름과 툴팁을 제공하며 내장 앱 삭제·편집 모드와 무관하게 유지한다. | UC-SHELL-APP-EXPOSURE-024 | `AppBar.test.tsx` 기본/Steam/단일 창/활성 앱; `e2e/app-store-nva-entry.spec.ts`; `i18n-user-facing.test.ts` | Done |
| **FR-APP-STORE-UPDATE.1** | 앱바 앱스토어 진입점은 하나의 `app-store` Tauri 창만 열고 기존 창이 있으면 표시·포커스한다. 스토어 설치는 entitlement, SHA-256, Ed25519, 매니페스트 검사를 통과해야 한다. 설치본 대비 permissions·host_permissions·tools(name/tier/exported)가 넓어지면 `PERMISSION_EXPANSION`과 항목 목록을 반환하고 명시 확인 인자 없이 교체하지 않는다. semver 양쪽 파싱 시 낮은 버전은 거부하고 동일 버전은 복구 설치를 허용한다; 파싱 불가·설치본 manifest 손상은 경고 후 허용한다. 교체 실패·중단 시 시작 복구가 백업을 복원한다. 사용자 데이터는 `data-private/apps/{package-id}/`에 둔다; 새 번들 파일은 우선하고 새 번들에 없는 기존 파일만 보존한다. 설치·삭제와 백엔드 창 종료 이벤트는 디바운스 목록 비교 후 실제 변경만 반영한다. | UC-APP-STORE-UPDATE-WINDOW | Rust `app.rs` mock-fetcher lifecycle tests; `AppBar.test.tsx`; `AppInstallDialog.test.tsx`; Playwright `e2e/app-store-nva-entry.spec.ts` | Done |
| **FR-AVATAR-NVA-CREATE.1** | Settings Avatar 탭은 NVA 제공자 선택 근처에 NVA 제작 버튼과 짧은 설명을 표시한다. 버튼은 `naiaWebUrl(`${getLocale()}/studio/nva/create`, NAIA_WEB_BASE_URL)`를 시스템 브라우저에서 열며, 실패는 Logger 경고로 기록하고 설정 화면을 유지한다. Studio의 기존 `naia://` 쉘 적용 흐름은 변경하지 않는다. 모든 로케일에 라벨과 설명을 둔다. | UC-SHELL-APP-EXPOSURE-024 | `SettingsTab.test.tsx` URL/실패; `e2e/app-store-nva-entry.spec.ts`; `i18n-user-facing.test.ts` | Done |
| **FR-SLIDES-ART.1** | Slides `package-public/icon.svg`는 512×512 둥근 앱 아이콘으로 작은 크기에서도 발표를 알아보게 한다. 같은 공개 폴더의 `thumbnail.svg`는 1280×720 데스크톱 발표 장면, `Naia Slides / 나이아 슬라이드`, 핵심 기능을 보여 준다. Vite slides 빌드의 `publicDir` 복사 산출물에 두 파일을 포함한다. 현재 앱 매니페스트 스키마에 미리보기 필드가 없으므로 `app.json`은 변경하지 않는다. | UC-SHELL-APP-EXPOSURE-024 | SVG 소스 검토·크기 확인; `pnpm build:slides` 산출물 확인; PNG 렌더 미리보기 | Done |

**FR-INSTALL.7 보완 (#505, #809, Done):** stapler는 네트워크 오류만 6회 재시도한다(20/40/60/90/120초). 공증 승인된 인텔 앱·DMG의 staple 또는 validate가 네트워크 오류로 소진되면 경고와 작업 요약을 남기고 계속한다. staple 생략 시 해당 산출물의 후속 validate와 앱 spctl을 생략한다. arm64·Universal 및 비네트워크 오류는 실패를 유지한다. 검증: `packages/shell/scripts/__tests__/stapler-retry.test.sh`, `platform-matrix.test.ts`.

| **FR-REGRESSION-HOST-BINDING** (#853) | 옛 host 속성은 명시적 이관 오류. 활성 명단은 64자리 소문자 hex hostSha256 바인딩 필수이며 누락·빈 값·불일치 거부. 실제 hostname은 오류에 출력하지 않는다. 검증값 없는 기계는 확인 전 비활성으로 유지한다. 공개 기록의 ranOn.host는 record.machine과 같다. | Done — regression-host-privacy 가상 호스트 계약 14/14 |

## FR-USAGE-EVENTS — 0.2.6 셸 사용 통계 (Done — 구현, 출시 관문 별도)

- 정본 https://ax.nextain.io/d/eae97c 및 docs/progress/usage-events/event-inventory.md. 다운로드 연결 없음, 첫 실행 선택, Application Insights 단일 수신, Steam 동일 이름표.
- 동의 전 번호 생성·메모리 수집·요청 0. 설정 끄기는 모든 창 수집·예약 전송 중지 및 메모리 삭제. 저장 오류는 닫힌 상태로 처리한다.
- 설치 난수(ADK/음성 ID와 분리), 불변 event_id, 원자적 지속 순번/발생 시각, 고정 이름·화면·판·플랫폼·채널·필요한 로그인 시도 난수만. 사용자 입력/계정/기기 지문/URL/경로 없음. 허용 목록 밖 이름·화면·추가 칸 거절, 사건 2KB 이하.
- 통계 연결·BroadcastChannel·Web Locks 중 하나라도 없으면 동의 화면과 설정 선택을 표시하지 않고 수집하지 않는다. 기존 선택은 보존한다.
- 셸과 독립 Slides 빌드는 같은 셸 패키지 버전을 통계 모듈에 주입한다. 설정 로그인은 자격 저장과 잔액 확인 성공 후 성공 사건을 기록하며 브라우저 열기 실패는 해당 오류에서만 기록한다.
- 빌드 환경 변수 VITE_APPLICATIONINSIGHTS_CONNECTION_STRING만 사용. 누락/잘못된 값은 보내기 끔. 자동 계측 SDK 없이 최소 EventData HTTP 전송; 쿠키·인증·상관 헤더·referrer 없음.
- 메모리 큐 50, 초과 oldest 폐기/로컬 계수, 10분 TTL/1회 재시도, 오프라인·종료 폐기. 끄면 AbortController 취소 시도.
- 첫 관측은 동의 후 ADK 설정보다 먼저, 순번 1. 이후 실행은 launch. 설치 첫 실제 대화 응답은 중복 제거. 로그인 결과와 누름은 구분.
- 14개 번역 파일에 동의·설정 문구. 한국어·영어 정본, 나머지는 기존 방식 영어 fallback 문구.
- Azure 자원/실수신·집계·비용·개인정보 및 방침 시행은 출시 전 별도 관문. 이 작업은 PR까지만, 병합·배포 금지.

검증 증거: [사용 통계 검증 기록](progress/usage-events/verification.md). 실수신·비용·개인정보·네이티브 서비스 관통/성능 비교는 출시 승인 관문으로 남기며 구현 시험 완료와 구분한다.
## 기능 요구사항 (FR) — 메인 모델과 작은 모델 (0.2.5)

이 절은 목표와 시험 계획이다. 선행 구현이 문서보다 먼저 작성됐으며 아직 최종 연결과 검증을 거치지 않았다. 사용자 시나리오(UC)는 [UC-SM-01](user-scenarios.md#uc-sm-01--메인-모델과-작은-모델을-고르고-다시-쓰기), 기능 명세(FE)는 [FE-SM-01~03](llm-roles.md#fe-sm-01--셸의-메인-모델과-작은-모델-025-계획)이다. 아래 P1~P4는 제품 책임자 요청(2026-10-31), D는 그 요청을 구체화한 조정자 결정, P5~P7은 이어진 작업 지시다.

| 출처 | 내용 |
|---|---|
| P1 | 셸에서 메인 모델과 작은 모델을 설정한다. |
| P2 | Luna high보다 작은 선택이 필요하며, 먼저 Qwen 4B를 다룬다. |
| P3 | Luna·Solar Mini 등은 비용을 고려해 쓰며, 로컬 모델은 기본값이 아니라 사용자가 고를 때 쓴다. |
| P4 | 새 구현과 수정에 문서·명확한 시험을 함께 두고, 직접 시험은 사용자 시나리오를 보고 진행한다. |
| D1~D7 | 각각 저장·호환, 두 칸, 기본값·목록·로컬 선택, 기억 역할 보존, 상속·실패 대체, 에이전트 소비 경로, 게이트웨이 변경 범위에 관한 결정이다. |
| P5 | 4회차 작업 지시(2026-11-01): 옛 기억 설정만 있는 사용자의 보조 작업과 기억 설정을 보존하고, 작은 모델을 따로 정한 뒤에는 각 선택을 유지한다. |
| P6 | 5회차 작업 지시(2026-11-01): 설정 화면과 다른 기본값 경로에서도 옛 기억 설정이 자동 기본값에 가려지지 않게 하고 시험한다. |
| P7 | 6회차 작업 지시(2026-11-01): 실제 카탈로그에 있는 Luna 식별자를 작은 모델 기본값으로 쓰고, 목록 부재 시 기존 설정 상속과 게이트웨이 실기 인수 조건을 확인한다. |

| 번호 | 요구와 출처 | 상태 |
|---|---|---|
| **FR-SM.1** | 설정에 메인 모델과 작은 모델 두 칸을 두고 각각 추천·가격·성능 순서로 고르게 한다. 14개 언어의 이름과 안내를 제공한다. P1, D2 | 셸 구현·시험 작성; 최종 검증과 QC 미완 |
| **FR-SM.2** | 처음 나이아 계정의 메인은 기존 `FR-RECOMMENDED-MODELS.1`에 따라 제공 목록에 Terra 6.1이 있으면 가장 높은 생각 수준(`xhigh`)으로, 없으면 다음으로 이용 가능한 추천 서버 모델로 정한다. 작은 모델의 기본 후보는 카탈로그에 실제로 있는 Luna 식별자에서 고르며, 확인된 목록의 목표는 `gpt-5.6-luna`와 낮은 생각 수준(`low`)이다. Luna가 없거나 조회에 실패하면 유효한 옛 기억 설정을 먼저 이어받고 그것도 없으면 메인을 상속한다. `nano`는 추천과 작은 모델 목록에서 빼고 `solar-mini`는 국내 모델 선택지로 둔다. 사용자의 명시 선택은 유지한다. P2·P3·P7, D3 및 기존 `FR-RECOMMENDED-MODELS.1` | 셸 기본값 구현·부분 시험; 데스크톱 전송은 아래 UT로 검증 |
| **FR-SM.3** | 로컬 Qwen 4B는 8GB 이상 PC 안내와 함께 데스크톱에서 직접 선택하게 한다. 웹에는 새 선택지로 보이지 않는다. 기존 로컬 선택은 다른 환경에서 열어도 보존한다. P2·P3, D3 | 셸 선택 경계 구현·부분 시험; 정식 복원·QC 미완 |
| **FR-SM.4** | `llmRoles.main`·`llmRoles.sub`를 저장하고 옛 `provider`·`model`·`subLlm*`를 읽고 쓴다. 작은 역할과 `subLlm*`가 비고 유효한 `memoryLlm*`만 있는 옛 설정은 작은 역할도 `memoryLlm*`를 이어받으며, 기억 설정은 보존한다. 카탈로그 기본값은 `subLlm*`·`llmRoles.sub`·`memoryLlm*`가 모두 비었을 때만 채운다. 온보딩·로그인·기본값 적용 등 다른 자동 기본값 경로에도 같은 빈값 조건을 적용한다. 기억 끄기 등 저장된 값은 보존한다. 작은 모델을 따로 정하면 그 선택이 우선한다. 새 `small` 역할은 만들지 않는다. 데스크톱과 웹에서 각 작업 공간의 `naia-settings/config.json`에 저장하고 다시 열면 복원한다. P1·P5·P6, D1 | 셸 저장·호환 구현·부분 시험; 종단 복원 미완 |
| **FR-SM.5** | 별도 기억 역할과 설정을 보존한다. 명시된 기억 모델이 우선이고 비어 있으면 지정된 `sub`를 따른다. 명시된 메인 상속이나 지원되지 않는 작은 모델은 메인을 따른다. 예외로 기억과 작은 모델이 모두 미설정이면 메인 호출 없이 기존 규칙 기반 사실 추출과 결정론 압축 요약을 보존한다. 기억 끄기 선택도 보존한다. P1, D4·D5 | 셸 호환 구현; 에이전트·기억 구현과 격리 시험 완료, 셸 페어 검증 별도 |
| **FR-SM.6** | 작은 모델 실패 시 메인으로 한 번 재시도하고 둘 다 실패하면 처음 오류를 보존한다. 로컬 Qwen 선택 시 클라우드 메인으로 전송하지 않고 기존 휴리스틱 추출·결정론 요약 경로로 복구한다. 각 전송은 실제 대상의 승인을 확인하며 거부 시 전송하지 않는다. P3, D5 | 에이전트·기억 구현과 격리 시험 완료; 셸 페어 검증 별도 |
| **FR-SM.7** | 데스크톱 에이전트는 기억 사실 추출과 압축 요약에 해석된 기억·작은 모델 역할을 연결한다. 메인 대화와 보조 Pi 에이전트는 메인 모델을 유지한다. 게이트웨이는 이 작업에서 변경하지 않는다. P1, D6·D7 | 에이전트·기억 구현과 격리 시험 완료; 셸 페어 검증 별도 |
| **FR-THINK-SHELL.1** | 셸 Rust는 `off`, `low`, `high`, `xhigh`를 각각 proto `OFF=1`, `LOW=2`, `HIGH=3`, `XHIGH=4`로 보낸다. 수준이 없거나 알 수 없는 문자열이면 `UNSPECIFIED=0`을 보내고 optional `enableThinking`의 true·false·부재를 각각 보존한다. 에이전트 FR-THINK-13과 같은 이름과 값이다. | 구현; UT-SM-SHELL-THINK-01 Rust 단위 시험 통과 |
| **FR-SM-SHELL-PAIR.1** | 셸은 고정된 에이전트·기억 커밋과 정규화 proto SHA가 일치하는 페어만 사용하며 불일치 시 거절한다. | 핀 갱신; IT-SM-SHELL-PAIR-01 모의 페어 검사 통과 |

## 비기능 요구사항 (NFR) — 메인 모델과 작은 모델

| 번호 | 요구와 출처 | 상태 |
|---|---|---|
| **NFR-SM.1** | 폰 폭에서 두 칸을 세로로 놓고 정상 진입·키보드 조작·읽기·선택·복원이 가능하게 한다. P1, D2 | 셸 반응형·초점 시험 작성; 폰 종단 복원·QC 미완 |
| **NFR-SM.2** | 시도한 역할, 실제 공급자·모델, 결과와 대체 사유를 기록한다. 자격 증명과 대화 본문은 기록과 설정 정본에 넣지 않는다. P3, D5 | 셸 설정 비밀 분리 시험 작성; 에이전트 기록 격리 시험 통과 |
| **NFR-SM.3** | 새 설정과 기존 기억 떠오름·꺼짐·점수 문턱 및 기존 선택을 함께 보존하고, 모델 실패나 재시도로 기억을 중복 저장하지 않는다. P1·P3, D4·D5 | 셸 설정 보존 부분 시험; 에이전트·기억 중복 방지 격리 시험 통과 |

### 현재 동작과 이번 판 목표

아래 표의 기존 동작은 구현 2회차 수정 전 기준이며 현재 코드의 동작을 뜻하지 않는다. 셸은 목록을 이용해 메인·작은 기본값을 선택하고 옛 기억 설정을 보존하도록 수정했으며, 미작성 시험과 직접 확인은 시험 계획의 상태를 따른다. 아래는 새 설정값이 없는 첫 나이아 계정 경로의 차이다. 기존 사용자의 명시 선택과 출처를 구분할 수 없는 저장값은 보존한다. 설정의 기본값 적용 단추도 같은 목표에 맞게 고친다.

| 경로 | 구현 2회차 수정 전 동작 | 이번 판 목표 |
|---|---|---|
| 첫 설정 완료와 메인 | `packages/shell/src/components/OnboardingWizard.tsx:1117-1125`는 기존 나이아 메인 값이 없으면 `NAIA_SLOT_DEFAULTS.main`을 쓰며, `packages/shell/src/lib/slots/model.ts:284-287`의 값은 `deepseek-v4-flash`다. | `FR-RECOMMENDED-MODELS.1`에 따라 목록에 제공되는 Terra 6.1을 가장 높은 생각 수준(`xhigh`)으로 고르고, 없으면 다음으로 이용 가능한 추천 서버 모델을 고른다. 기존에 저장된 명시 선택은 유지한다. |
| 작은 모델과 목록 | 현재 첫 설정의 슬롯 기본값은 `gemini-3.1-flash-lite`다. 선행 구현 `SettingsTab.tsx:800-803`은 `sub` 또는 옛 `subLlmProvider`가 있으면 목록 기본값 적용을 건너뛴다. 따라서 첫 로그인에서 Luna가 자동 선택되지는 않는다. | 첫 설정과 기본값 적용에서 기존 Gemini 자동값을 먼저 채우지 않도록 연결을 고친다. 목록에 실제로 있는 Luna 식별자를 고르며 확인된 목표 `gpt-5.6-luna`를 낮은 생각 수준으로 선택한다. Luna가 없거나 조회에 실패하면 유효한 옛 기억 모델을 먼저 이어받고 없으면 메인을 상속한다. 명시 선택은 덮지 않는다. |
| 옛 기억 설정만 있는 경우 | `SettingsTab.tsx:800-806,856-862,2131-2138`은 `memoryLlm*`를 살피지 않아 목록의 Luna를 작은 역할에 저장할 수 있다. `slots/model.ts:303-305,323-336`도 옛 기억 설정을 살피지 않고 작은 Gemini를 채운다. 기억 필드는 남지만 그보다 우선하는 작은 역할이 이어받기를 가린다. | `subLlm*`·`llmRoles.sub`·`memoryLlm*`가 모두 비었을 때만 자동 기본값을 채운다. 유효한 옛 기억 모델만 있으면 그 모델을 이어받고 기억 설정을 보존한다. 저장된 기억 끄기는 보존하며 모델로 해석하지 않는다. `UT-SM-03`, `IT-SM-11·14`로 확인한다. |
| 기억 역할 | 현재 `slots/model.ts:338-345`는 기억 역할이 없거나 상속이고 옛 기억 공급자가 없거나 `none`이면 `gpt-5.4-nano`를 기록한다. | 새 설정의 기억 역할은 작은 모델을 상속한다. 명시 선택과 출처가 불명확한 기존 저장값은 유지하고 명시적으로 끈 기억도 보존한다. |

추천 순서의 코드 근거는 셸 `packages/shell/src/lib/llm/registry.ts:531-537,568-583`이다. Terra 다음은 `solar-pro4`이며, 조사한 게이트웨이 소스 `src/any_llm/gateway/model_catalog.py:43-60`과 `docker/config.naia.yml:255`에 `solar-pro4`가 있고 Terra는 조사한 목록에 없다. 따라서 조사된 목록에서 이용 가능한 다음 추천 모델은 `solar-pro4`다. 현재 첫 설정의 `deepseek-v4-flash`에서 그 값으로 바뀌는 차이는 아래 시험에서 확인한다. 실제 이용 가능 목록에 따라 다음 후보가 달라질 수 있으며, 실시간 목록과 호출은 아직 확인하지 않았다. 게이트웨이 변경은 이번 범위에 없다(D7).

### 기존 기억 설정과의 관계

기존 `FR-SLOT.3`, `FR-SURFACING.1`·`.3`과 `UC-MEMORY-SURFACING-692`는 기억 역할의 자동 기본값을 `gpt-5.4-nano`로 적고 있다. 0.2.5의 새 계약에서는 **설정되지 않은 기억 역할의 자동 nano 기본값을 작은 모델 상속으로 바꾼다**. 이미 저장된 기억 모델이 명시 선택인지 자동값인지 구분할 수 없으면 기존 값을 보존한다. 새 작은 모델 선택은 `llmRoles.sub`이며 `SmallLlmSection`, `llmRoles.memory`, `memoryLlm*`의 기억 선택과 별도로 유지한다. 아래 옛 설정 해석 예외에서도 기억 저장값은 바꾸지 않는다. 명시 기억 선택은 계속 우선한다. 기존 절의 nano 기본값 설명은 수정 전 동작 기록이고 이 절은 0.2.5 목표다. 셸 기본값 경로를 수정했고 에이전트·기억 연결은 격리 시험으로 확인했다. 셸 페어 확인은 별도다.

`FR-SLOT.5`의 옛 범용 보조 저장 규칙과 `FR-LLM-ROLE.7`의 역할 분리 규칙은 0.2.5에서 다음과 같이 갱신한다. 작은 역할의 명시 선택 또는 명시적 상속과 유효한 `subLlm*`가 없고 옛 `memoryLlm*`만 있으면, 작은 역할은 그 공급자·모델과 필요한 주소·자격 참조를 이어받고 기억 역할도 기존 `memoryLlm*`를 쓴다. 메인으로 바꾸거나 저장된 기억 값을 지우지 않는다. 사용자가 작은 모델을 따로 정하면 작은 역할은 그 선택을 쓰고 기억은 기존 값을 유지한다. 명시적 작은 역할이나 `subLlm*`는 옛 기억 값보다 우선한다. 보조 역할을 쓰는 범용 작업의 기존 소비 경로도 이어받은 값을 사용한다. 선행 셸 `packages/shell/src/lib/llm/roles.ts:37-47`과 `roles.test.ts:19-31`의 수정 전 메인 상속 동작은 이 목표와 달랐다. 셸 읽기 해석을 갱신했고 에이전트의 범용 소비는 `IT-SM-AGENT-02`로 시험했다. 셸부터의 완전한 연결은 `IT-SM-12`로 별도 확인한다.

이 조건은 설정 화면의 목록 응답과 설정 재동기화뿐 아니라 첫 설정 완료(`packages/shell/src/components/OnboardingWizard.tsx:1120-1121,1162-1173`), 기존 작업 공간의 첫 로그인(`packages/shell/src/components/AdkSetupScreen.tsx:160-176,181-189`), 설정 화면 로그인과 기본값 적용 단추(`packages/shell/src/components/SettingsTab.tsx:370-404,3015-3035,4247-4258`)에도 적용한다. 이 경로들은 공통 `applyNaiaSlotDefaults`를 호출한다. 기존 작업 공간 가져오기(`AdkSetupScreen.tsx:269-289,324-346`)는 설정을 복원하며 별도 작은 기본값을 채우지 않지만, 이어서 설정 화면에 목록이 도착할 때도 위 조건을 지킨다. 온라인 설정 가져오기는 `packages/shell/src/lib/lab-sync.ts:8-35,63-68`에서 모델 역할·옛 기억 필드를 가져오지 않고, `SettingsTab.tsx:3722-3726`에서 받은 항목을 현재 설정에 합친다. 이 경우 설정 변경 알림 뒤 목록 기본값이 재실행돼도 같은 조건을 지킨다(`IT-SM-11·14`).

`FR-SURFACING.2`·`.4`~`.9`의 과금 동의, 제공 상태 안내, 주소 정규화, 떠오름 끄기와 점수 문턱은 그대로 유지한다. 기억 모델 상속이 떠오름을 강제로 켜거나 사용자의 과금 동의를 대신하지 않는다. 떠오름의 작은 모델 판정과 기억 사실 추출·압축은 사용처가 다르며, 각각의 선택과 기존 대체 경로를 보존한다.

기억 경로의 빈 값과 상속을 구분한다. 기억 모델과 작은 모델이 모두 미설정이면 메인이 설정돼 있어도 규칙 기반 추출과 기존 결정론 요약을 쓴다. 작은 모델에 명시적 `inherit: "main"`이 있고 기억 모델이 비면 기억 역할도 그 메인을 따른다. 기억 모델만 지정돼 있으면 기억은 그 모델을 쓰며, 옛 `memoryLlm*`만 있는 경우 작은 역할도 위 호환 규칙에 따라 이어받는다. 기억 모델만 비면 지정된 작은 모델을 쓴다. 기억 끄기는 유지한다. 수정 전 선행 에이전트의 빈 `sub`도 메인으로 잇던 동작은 갱신됐으며 두 역할이 모두 빈 예외를 에이전트 실제 조립의 `IT-SM-AGENT-01`로 확인했다.

기존 대체의 코드 근거: 기억 저장소 `src/memory/memory-system-core.ts:118-119`와 `src/memory/memory-system-consolidation.ts:101-103`은 추출기 미지정 시 기본 추출기를 쓰고, `src/memory/memory-system-api.ts:287-303`은 에피소드 내용으로 사실을 만든다. `src/memory/memory-system-compaction.ts:25-38`은 요약기 없이 기존 누적 요약 또는 결정론 요약을 사용한다. 에이전트 `src/main/adapters/naia-memory.ts:89-90,303-306`은 주입하지 않은 추출기·요약기를 기억 저장소 기본값에 맡긴다. 누적 요약이 없는 준비 조건은 `IT-SM-09`에서 따로 고정한다.

### 다른 기존 요구와의 관계

| 기존 요구 | 0.2.5 적용 관계 |
|---|---|
| `FR-LLM-ROLE.2`·`.4`~`.6` | 역할별 저장과 전문가 역할, 기억 역할의 분리, Pi 경로는 유지한다. 빈 역할과 옛 기억 필드의 해석에는 위 호환 예외가 우선한다. `IT-SM-08~12`로 확인한다. |
| `FR-SLOT.1`, `FR-LLM-PULL.1` | 데스크톱 로컬 선택은 계정 유무와 무관하다. 웹의 새 작은 모델 목록은 `FR-SM.3`에 따라 로컬 선택지를 숨긴다. 로컬 음성과의 상호 배타, 받기 전 확인과 공간 검사는 기존 요구를 따른다. `IT-SM-01`, `E2E-SM-03`으로 확인한다. |
| `FR-LLM-LOGOUT.1` | 기존에는 로그아웃·로그인 건너뛰기·빈 첫 실행에서 Ollama가 응답하면 메인 로컬 모델을 자동 저장한다. 제품 책임자의 로컬 직접 선택 요청(P3)에 맞춰 0.2.5 목표에서는 이 자동 기본 선택을 대체한다. 이미 사용자가 고른 로컬·명령줄 선택은 보존하고, 로컬은 사용자가 직접 선택할 때 쓴다. 제공자 없는 경우의 안내와 기존 선택 보존은 유지한다. `IT-SM-13`으로 기존 시험을 갱신한다. |
| `FR-RECOMMENDED-MODELS.1` | Terra 제공 시 `xhigh`, 없으면 이용 가능한 다음 추천 서버 모델을 고르는 기존 규칙을 유지한다. 조사된 목록에서 다음 모델은 `solar-pro4`다. 기존 `FR-LLM-DEFAULT.1`·`.2`의 첫 로그인·기본값 적용 DeepSeek 기대는 현재 동작 기록이며 이번 판 목표로 갱신한다. 이미 명시한 선택과 다른 경로의 기존 이관 규칙은 보존한다. `UT-SM-04·05`, `IT-SM-05`로 확인한다. |
| `FR-NAIA-AZURE.7` 모델 비교 조항 및 `.8`~`.10` | 가격순 기본과 가격·성능 계산은 유지하고 추천순을 추가로 제공한다. 새 목록에서 미지원 모델은 선택하지 못하게 한다. 작은 모델의 기존 명시 nano·로컬 선택은 저장값을 보존하며 미지원 상태의 호출 가능 여부를 별도로 표시한다. 미지원 작은 모델의 실제 사용은 `FR-SM.5`의 상속과 로컬 전송 차단을 따른다. 기존 메인 모델 이관 `FR-NAIA-AZURE.7`(#707)은 자동 기본값임이 기록된 경우에만 적용한다. 명시 선택 또는 출처를 구분할 수 없는 저장값은 목록 부재·퇴역 판정에도 유지한다. 이는 0.2.5의 명시 선택 보존 지시가 기존 이관 조항보다 우선한 변경이다. 두 `.7`은 기존 번호가 중복되어 이 표에서는 각각 ‘모델 비교’와 ‘메인 이관’으로 구분한다. `UT-SM-01`, `IT-SM-01·11`로 확인한다. |
| `FR-NAIA-AZURE.4` | 일반 대화와 게이트웨이 내부의 조용한 공급자·모델 변경 금지는 유지한다. `FR-SM.6`은 작은 모델 작업에서 실제 전송 대상을 승인받고 사유를 기록하는 메인 최대 1회 재시도다. `IT-SM-03·06·07`로 확인한다. |

`docs/progress/issue-415-settings-persistence.md`의 두 역할 소유 분리 기록은 유지한다. 이번 호환은 옛 값만 있는 경우의 읽기 해석이며, 명시된 두 역할을 함께 덮어쓰는 규칙이 아니다.

### 0.2.5 범위와 연결 순서

| 항목 | 이번 작업의 범위 판정 | 남은 조건 |
|---|---|---|
| 데스크톱 설정과 기억 | 0.2.5 목표: 두 칸과 저장·복원, 기억 사실 추출·압축 연결 및 실패 복구 | 세 저장소를 정식 연결하고 전체 경로를 시험한다. |
| 웹 설정 | 0.2.5 목표: 두 칸과 웹 저장·복원, 로컬 선택 차단, 폰 화면 | 실제 Chromium의 OPFS 복원과 정상 진입을 시험한다. |
| 웹의 기억 추출·압축 소비 | 이번 작은 모델 작업에서는 다음 판으로 이연 권고 | 선행 웹 에이전트에서 소비 경로가 확인되지 않았다. 별도 설계·구현과 실제 기억 시험이 필요하다. 공동 출시 계획에는 웹 장기 기억이 남은 일감으로 올라 있어 최종 출시 범위는 아래 결정에 따른다. |
| 게이트웨이 | 이번 작업 변경 범위 밖 | 기존 목록과 호출 계약을 사용한다. |

**대표님 결정 필요 — 웹 기억의 출시 범위:** A. 0.2.5에 웹 기억 소비를 포함하고 추출·압축까지 검증한다. B. 이번 작은 모델 작업은 웹 설정까지 포함하고 웹 기억 소비는 다음 판으로 미룬다. **권고 B:** 확인된 웹 소비 경로가 없어 별도 설계와 연결·시험이 필요하기 때문이다. 이는 공동 출시 계획을 확정 변경한 결정이 아니다. A를 택하면 웹 기억 연결과 시험을 출시 선행 조건으로 추가한다.

연결 순서는 ① 기억 저장소에서 요청별 추출·요약 주입 계약을 확정하고 합친다 → ② 에이전트가 그 기억 판을 가리키도록 의존성 핀을 올리고 역할 해석·소비 연결을 확정해 합친다 → ③ 셸의 데스크톱 에이전트 핀과 짝이 맞는 기억 판을 갱신하고 세 저장소의 추출·압축·실패 복구를 통합 검증한다. 웹 기억을 구현할 때는 웹 소비 경로를 먼저 완성하고 그 뒤 웹 에이전트 핀을 갱신해 따로 검증한다. 선행 시험의 임시 연결은 정식 페어의 증거가 아니다.

**구현 2회차의 전송 한계와 보완:** 당시 셸은 Terra 기본 역할에 `xhigh`를 저장하고 TypeScript 요청 변환까지 전달했지만 Rust gRPC 변환에서 제거했다. 네이티브 변환과 페어 검증은 위 FR-THINK-SHELL.1·FR-SM-SHELL-PAIR.1 및 아래 시험을 따른다. 설정과 TypeScript 시험만으로 데스크톱 변환이나 실제 모델 적용까지 입증하지 않는다.

### 요구별 시험 계획 — 메인 모델과 작은 모델

단위 시험은 한 기능의 판정, 통합 시험은 연결된 구성의 동작, 종단 시험(E2E)은 사용자 진입부터 저장·복원까지의 흐름이다. 품질 확인(QC)은 제품 책임자가 위 사용자 시나리오를 직접 실행한다. 자동 시험은 준비한 시험 설정과 가짜 응답을 쓰며, `IT-SM-15`는 실제 게이트웨이로 확인하는 인수 조건이다. 메인 기본값은 제공 목록에 Terra가 있으면 Terra `xhigh`, 없으면 이용 가능한 다음 추천 서버 모델을 기대한다. ‘선행 구현, 미커밋, 소급 대조 필요’는 파일이 있다는 뜻이며 최종 후보의 통과가 아니다. 미작성 경로는 작성 예정 위치다. 같은 행의 짧은 시험 파일 이름은 첫 파일과 같은 폴더에 있다.

| 시험 번호·종류 | 요구 | 준비와 실행 경로 | 통과 기준 | 상태 |
|---|---|---|---|---|
| **UT-SM-SHELL-THINK-01 단위** | FR-THINK-SHELL.1 | `packages/shell/src-tauri/src/agent_grpc.rs`의 Rust 단위 시험에서 네 수준과 부재·알 수 없는 문자열, optional boolean true·false·부재를 검증한다. | `off`·`low`·`high`·`xhigh`는 각각 `OFF=1`·`LOW=2`·`HIGH=3`·`XHIGH=4`, 부재·알 수 없는 값은 `UNSPECIFIED=0`이며 boolean 값과 부재가 보존된다. | 작성; 수정 전 실패, 수정 후 Rust 단위 시험 통과 |
| **IT-SM-SHELL-PAIR-01 통합** | FR-SM-SHELL-PAIR.1 | `packages/shell/scripts/__tests__/agent-pairing.test.ts`에서 고정 에이전트·기억 커밋 및 정규화 proto SHA와 각각 다른 값을 가진 checkout을 검사한다. | 세 값이 모두 일치하면 연결하고 어느 하나라도 다르면 거절한다. | 작성; 수정 전 실패, 수정 후 모의 페어 검사 통과 |
| **UT-SM-01 단위** | FR-SM.1·.2·.4 | 셸 `packages/shell/src/lib/llm/__tests__/small-model.test.ts`, `registry.test.ts`, `roles.test.ts`에서 실제 카탈로그 식별자가 든 목록과 옛 설정을 각각 준비해 실행 | 수정 전 `small-model.ts`는 `gpt-6` 계열만 찾았다. 실제 목록의 `gpt-5.6-luna`와 `low` 선택을 확인한다. Luna가 없는 목록에서는 유효한 옛 기억 설정이 있으면 이어받고 없으면 메인을 상속하는 두 사례를 각각 확인한다. nano 제외와 Solar Mini 선택·추천 순서도 확인한다. | 작성: `small-model.test.ts`의 실제 Luna low·부재·nano 제외·Solar Mini 및 `registry.test.ts` 추천 정렬; 최종 전체 검증 별도 |
| **UT-SM-02 단위** | FR-SM.4·.5, FR-SLOT.5, FR-LLM-ROLE.7 | 셸 `packages/shell/src/lib/llm/__tests__/roles.test.ts`, `small-model.test.ts`에 신구 설정과 기억 선택을 준비해 실행 | 옛 `memoryLlm*`만 있을 때 기억 설정을 이어받는다. 공급자·모델·주소·자격 참조가 보존되고 기억 역할도 같은 옛 선택을 쓴다. 명시적 작은 선택과 `subLlm*`는 옛 기억 값보다 우선하며 작은 선택을 바꿔도 기억은 유지된다. 두 역할이 모두 비었을 때의 기억 예외도 확인한다. | 셸 읽기 호환 시험 작성: `roles.test.ts`, `small-model.test.ts`; 두 역할 미설정의 실제 기억 소비 예외는 정식 연결 후 IT-SM-08·09 |
| **UT-SM-04 단위** | FR-RECOMMENDED-MODELS.1 | 셸 `packages/shell/src/lib/llm/__tests__/registry.test.ts`와 기본값 선택 시험에 Terra와 `solar-pro4`가 모두 이용 가능한 목록을 준비한다. | 빈 새 메인 설정에 `gpt-6.1-terra`와 `xhigh`가 선택된다. 명시된 기존 선택은 유지된다. | 작성: `small-model.test.ts`, `settings-slots.contract.test.ts`, `config.test.ts`, `SettingsTab.test.tsx` 및 `src/test/uc1-{shell-compat,bridge,chat}.contract.test.ts`; Rust 전송은 UT-SM-SHELL-THINK-01로 별도 검증 |
| **UT-SM-05 단위** | FR-RECOMMENDED-MODELS.1 | 같은 시험에 Terra가 없고 `solar-pro4`가 이용 가능한 목록을 준비한다. | 빈 새 메인 설정의 현재 `deepseek-v4-flash` 자동값 대신 다음 추천 서버 모델 `solar-pro4`를 고른다. 명시된 기존 선택은 유지된다. | 작성: `small-model.test.ts`와 온보딩 모의 목록의 Terra 부재·Solar 선택; 최종 전체 검증 별도 |
| **UT-SM-03 단위** | FR-SM.2·.4·.5, NFR-SM.3 | 셸 `packages/shell/src/lib/slots/__tests__/settings-slots.contract.test.ts`, `packages/shell/src/lib/llm/__tests__/small-model.test.ts`의 UT-SM-03 | 수정 전 빈 설정의 메인 DeepSeek·작은 Gemini·기억 nano 기대값을 갱신하여, 메인은 제공 목록의 Terra `xhigh` 또는 다음 추천 서버 모델로 바꾸며, 작은 모델은 목록에 따른 `gpt-5.6-luna` low 또는 메인 상속, 기억은 작은 모델 상속으로 바꾼다. 옛 기억의 완전·불완전 설정에서 자동 작은 기본값을 채우지 않고 기억 필드를 보존한다. 유효한 옛 기억 모델은 작은 역할도 이어받는다. 세 묶음이 모두 빈 경우, 명시 작은 선택, 기억 끄기도 각각 확인한다. 명시된 메인은 보존한다. 다른 슬롯도 유지한다. 목록 조회가 필요한 경우 순수 슬롯 시험과 목록 연동 시험을 나누어 증명한다. | 작성: `settings-slots.contract.test.ts`, `small-model.test.ts`; 목록·옛 기억·끄기·명시 선택과 나머지 슬롯 확인 |
| **IT-SM-01 통합** | FR-SM.1~.3, NFR-SM.1 | 셸 `packages/shell/src/components/__tests__/SettingsTab.test.tsx`에 가짜 목록과 데스크톱·웹 환경을 준비해 실행 | 두 칸의 추천·가격·성능 각 순서와 로컬 표시 경계, 기억 선택 보존을 확인한다. 14개 언어 각각에서 두 칸 이름과 안내가 빠짐없이 해당 언어로 표시되는지 확인한다. | 부분 작성: `SettingsTab.test.tsx`의 모델 선택·로컬 경계·14개 언어 키 및 키보드 초점 시험; 실제 폰 키보드·복원은 E2E-SM-02 미작성 |
| **IT-SM-05 통합** | FR-RECOMMENDED-MODELS.1, FR-SM.2·.5 | 셸 `packages/shell/src/components/__tests__/OnboardingWizard.test.tsx`에 첫 나이아 로그인과 목록 성공·부재·조회 실패를 추가하고, `packages/shell/src/components/__tests__/SettingsTab.test.tsx`의 기본값 적용 단추 시험을 실행 | 빈 새 계정의 첫 설정 완료부터 설정 화면·저장·재열기까지 메인은 Terra 제공 목록에서 Terra `xhigh`, Terra 없이 `solar-pro4`가 제공되는 목록에서 `solar-pro4`를 각각 확인하고 `gpt-5.6-luna` low 또는 메인 상속과 기억의 작은 모델 상속을 확인한다. 현재 단추 시험의 작은 Gemini·기억 nano 기대값을 새 값으로 바꾸고 기존 메인 선택 보존을 유지한다. 목록 적용을 기존 자동 `sub`가 막지 않는지도 확인한다. | 부분 작성: `OnboardingWizard.test.tsx`의 모의 목록 Terra·Solar·목록 실패·기존 선택과 `SettingsTab.test.tsx`의 기본값 적용. 첫 설정→설정 화면→저장·재열기의 완전 연결은 미작성 |
| **IT-SM-02 통합** | FR-SM.4·.5, NFR-SM.2·.3 | 셸 `packages/shell/src/lib/__tests__/smallmodel-persistence.test.ts`에서 옛 설정, 데스크톱 파일 대역과 웹 디렉터리 대역을 준비해 저장·재읽기 | 양쪽 정본 경로와 옛 필드가 복원되고 기억 선택·비밀 분리가 유지된다. 대역 시험임을 기록한다. | 작성: `smallmodel-persistence.test.ts`의 데스크톱 모의 IPC·웹 OPFS 어댑터 대역 저장·복원; 실제 브라우저 OPFS는 E2E-SM-01 미작성 |
| **IT-SM-03 통합** | FR-SM.5~.7, NFR-SM.2·.3 | 에이전트 저장소 `src/test/smallmodel-i1.contract.test.ts`, `llm-roles.contract.test.ts`, `uc-naia-settings-store.contract.test.ts`, `memory-role-summarizer.contract.test.ts`와 기억 저장소 `src/memory/__tests__/llm-auth.test.ts`에 가짜 응답·승인을 준비해 실행 | 429·503·시간 초과·형식 오류에서 메인 최대 1회, 양쪽 실패 시 첫 오류, 승인 거부·로컬의 클라우드 차단, 비밀 없는 기록과 기억 우선순위가 맞다. | 선행 구현, 미커밋, 소급 대조 필요 |
| **IT-SM-04 통합** | FR-SM.5~.7, NFR-SM.2·.3 | 세 저장소를 위 순서로 정식 연결한 시험판에서 실제 기억 저장과 압축을 유발하는 통합 시험 작성 예정: 에이전트 `src/test/smallmodel-paired-memory.integration.test.ts` | 모델별 승인·호출·기록과 실제 추출·압축 결과를 확인한다. 실패·재시도에도 기억 중복이 없고 로컬 실패 시 기존 대체 경로가 작동한다. | 미작성 |
| **IT-SM-06 통합** | FR-SM.6·.7, NFR-SM.2·.3 | 에이전트 `src/test/smallmodel-paired-memory.integration.test.ts`에 사실 추출 경로 작성 예정. 정식 기억 판과 가짜 모델·승인·호출 기록으로 추출을 유발한다. | 작은 모델 실패 뒤 메인 호출은 최대 1회이고 정상 복구 시 사실을 한 번 저장한다. 두 모델 실패 시 첫 오류, 승인 거부 시 해당 전송 없음, 로컬 실패 시 클라우드 전송 없이 기존 추출 대체, 실제 대상·결과·사유 기록과 비밀 제외를 각각 확인한다. | 미작성 |
| **IT-SM-07 통합** | FR-SM.6·.7, NFR-SM.2·.3 | 같은 정식 연결 시험 파일에 압축 경로 작성 예정. 예산을 넘는 대화와 가짜 모델·승인·호출 기록으로 압축을 유발한다. | 작은 모델 실패 뒤 메인 호출은 최대 1회이고 정상 복구 시 요약을 반영한다. 두 모델 실패 시 첫 오류, 승인 거부 시 해당 전송 없음, 로컬 실패 시 클라우드 전송 없이 기존 결정론 요약, 실제 대상·결과·사유 기록과 비밀 제외를 각각 확인한다. | 미작성 |
| **IT-SM-08 통합** | FR-SM.5·.7, NFR-SM.3 | 에이전트 `src/test/smallmodel-paired-memory.integration.test.ts` 작성 예정. 정식 기억 판에서 메인만 설정하고 기억·작은 역할과 옛 기억·보조 필드를 모두 비운다. 추출 대상 에피소드를 저장한 뒤 수동으로 통합을 실행하고 가짜 모델 호출과 사실 저장을 관찰한다. | 메인·작은·기억 모델 전송이 모두 0회이고 기존 휴리스틱 추출 결과가 저장된다. 같은 입력의 기존 경로와 내용·출처가 같으며 사실이 중복되지 않는다. | 미작성 |
| **IT-SM-09 통합** | FR-SM.5·.7 | 같은 정식 연결 시험 파일에 압축 사례 작성 예정. 메인만 설정하고 기억·작은 역할과 옛 필드를 비운다. 누적 요약과 주입 요약기 없이 고정 대화와 보존할 꼬리 개수로 압축한다. | 모델 전송이 모두 0회이고 기존 결정론 요약 및 유지·제거 건수가 같은 입력의 기존 경로와 같다. 누적 요약이 있는 별도 사례도 기존 누적 요약 경로를 유지한다. | 미작성 |
| **IT-SM-10 통합** | FR-SM.5·.6, NFR-SM.3 | 같은 정식 연결 시험 파일에 기억·작은 역할의 명시·미설정·상속·꺼짐 조합과 잘못된 작은 설정을 준비하고 가짜 호출·승인 기록을 비교한다. | 기억만 지정하면 기억 호출, 작은 모델만 지정하면 작은 모델 호출, 기억이 비고 작은 모델이 명시적으로 메인을 상속하면 승인된 메인 호출, 둘 다 미설정이면 `IT-SM-08·09`의 모델 없는 경로를 쓴다. 기억 끄기는 유지한다. 지원되지 않는 작은 모델은 메인 상속하며 명시 로컬 선택은 클라우드로 전송하지 않는다. | 미작성 |
| **IT-SM-11 통합** | FR-SLOT.5, FR-LLM-ROLE.7, FR-SM.4·.5, NFR-SM.3 | 셸 `packages/shell/src/lib/__tests__/smallmodel-persistence.test.ts`에 옛 `memoryLlm*`만 있고 `subLlm*`·`llmRoles.sub`가 빈 설정을 준비해 데스크톱·웹 저장 대역으로 읽고 저장·재읽기를 추가한다. `packages/shell/src/components/__tests__/SettingsTab.test.tsx`의 IT-SM-11 목록·작업 공간 변경 시험에서 실제 카탈로그의 `gpt-5.6-luna`와 같은 옛 설정으로 화면·저장값을 확인한다. 설정 변경 알림 뒤에도 반복하고 작은 모델을 따로 고른 뒤 다시 연다. 세 묶음이 모두 빈 새 설정과 명시 작은 선택은 대조군으로 유지한다. | 수정 전 목록 초기화는 옛 기억만 있어도 Luna를 `sub`에 저장했다. 기대값은 Luna 저장 없이 옛 기억 모델을 작은 역할로 이어받고 기억 공급자·모델·주소·자격 참조와 떠오름 선택을 보존하는 것이다. 작은 선택 후에는 새 작은 값과 옛 기억 값이 각각 복원된다. 대조군의 빈 새 설정은 `gpt-5.6-luna`와 `low`를 채우고 명시 선택은 유지한다. | 부분 작성: `smallmodel-persistence.test.ts`, `SettingsTab.test.tsx`의 옛 기억·목록·재동기화와 저장 대역; 작은 모델 별도 선택 후 실제 앱 재시작은 E2E-SM-03 미작성 |
| **IT-SM-12 통합** | FR-SLOT.5, FR-LLM-ROLE.7, FR-SM.4·.7 | 에이전트 `src/test/smallmodel-legacy-sub-consumer.integration.test.ts` 작성 예정. 옛 기억 필드만 든 설정을 셸에서 에이전트까지 전달하고 ADK 배치 등 기존 범용 작은 모델 소비자를 가짜 호출 기록에 연결한다. 이어서 작은 모델을 따로 고른다. | 처음 범용 작업은 옛 기억 모델을 호출하고 메인 호출은 0회다. 별도 작은 선택 뒤에는 범용 작업이 새 모델을 호출하며 기억 호출은 기존 기억 모델을 유지한다. 설정만 해석하는 시험과 실제 소비 경로 호출을 각각 확인한다. | 미작성 |
| **IT-SM-13 통합** | FR-LLM-LOGOUT.1, FR-SM.3, NFR-SM.3 | 셸 `packages/shell/src/lib/llm/__tests__/logged-out-default.test.ts`, `packages/shell/src/components/__tests__/SettingsTab.test.tsx`, `OnboardingWizard.test.tsx`의 연결 해제·로그인 건너뛰기·빈 첫 실행을 갱신한다. 응답하는 로컬 서비스 대역과 기존 명시 선택을 각각 준비한다. | 수정 전 Ollama 응답 시 메인을 자동 저장하던 경로에서 로컬 자동 선택이 없음을 확인하고 제공자 없음 안내를 확인한다. 이미 고른 로컬·명령줄 선택은 그대로이며 사용자가 직접 고르면 저장·복원된다. | 부분 작성: `logged-out-default.test.ts`의 응답 로컬 자동 선택 없음과 기존 선택 유지 판정; 연결 해제·온보딩·직접 선택 저장·복원의 전체 연결 시험 미완 |
| **IT-SM-14 통합** | FR-SM.2·.4·.5, NFR-SM.3 | 옛 기억 모델만 있고 작은 역할·옛 작은 필드는 빈 설정으로 셸 `packages/shell/src/components/__tests__/OnboardingWizard.test.tsx`의 첫 설정 완료, `AdkSetupScreen.test.tsx`의 선택한 기존 작업 공간 로그인, `SettingsTab.test.tsx`의 계정 로그인·기본값 적용 단추를 각각 실행하고 목록 응답 뒤 저장·재읽기를 확인한다. `smallmodel-import.integration.test.tsx`는 실제 작업 공간 가져오기·설정 화면과 가짜 IPC 파일을 연결한다. 온라인 설정 합치기와 설정 변경 알림도 가짜 응답으로 확인한다. | 어느 자동 경로에서도 작은 기본값이 옛 기억 선택을 가리지 않고 작은 역할이 옛 기억 모델을 쓰며 기억 설정이 보존된다. 가져온 뒤 Luna 목록이 도착해도 같다. 빈 새 설정은 목록의 Luna 또는 목록 부재 시 메인 상속, 명시 작은 선택은 보존한다. | 작성: 온보딩·작업 공간 로그인·가져오기·설정 로그인·기본값·온라인 합치기와 목록·재읽기. 가져오기 저장은 모의 IPC이며 실제 디스크·브라우저 OPFS 종단은 별도 시험이다. |
| **E2E-SM-01 종단** | FR-SM.1~.4, NFR-SM.1·.2 | 새 나이아 계정으로 첫 설정을 마친 뒤 실제 Chromium의 격리된 브라우저 저장 공간에서 설정 변경 후 화면 캐시를 지우고 다시 시작하는 셸 `packages/shell/e2e/small-model-web.spec.ts` 작성 예정 | 첫 메인은 제공 목록에 Terra가 있으면 Terra `xhigh`, 없으면 다음 추천 서버 모델이고 작은 모델은 `gpt-5.6-luna` low 또는 목록 부재 시 메인 상속인지 확인하고 OPFS `naia-settings/config.json`에서 선택이 복원되며 비밀이 없고 웹에는 로컬 선택지가 없다. | 미작성 |
| **E2E-SM-02 종단** | FR-SM.1·.3·.4, NFR-SM.1 | 폰 폭 390픽셀의 정상 시작 화면에서 같은 웹 종단 시험을 작성한다. 키보드 탭으로 설정과 메인 선택기, 작은 선택기 순서로 초점을 옮기고 각 목록을 열어 서로 다른 값을 선택·저장한 뒤 설정과 웹을 다시 연다. | 초점이 두 선택기에 차례로 보이고 키보드로 각 값을 바꿔 저장할 수 있다. 두 값이 각각 복원되며 조작과 글자가 가려지거나 잘리지 않는다. 초점이 갇히거나 선택·저장·복원에 실패하면 실패다. | 미작성 |
| **E2E-SM-03 종단** | FR-SM.1~.5, NFR-SM.1·.3 | 셸 `packages/shell/e2e-tauri/specs/small-model-settings.spec.ts` 작성 예정. 데스크톱 시험 작업 공간에 새 설정과 옛 설정을 각각 준비해 저장 후 재시작 | 새 계정의 메인(Terra 제공 시 Terra `xhigh`, 없으면 다음 추천 서버 모델)·작은 `gpt-5.6-luna` low 또는 목록 부재 시 메인 상속과 두 칸·로컬 선택·기억 역할·옛 설정이 실제 파일에서 복원된다. | 미작성 |
| **E2E-SM-04 종단** | FR-SM.2·.5, NFR-SM.3 | 셸 `packages/shell/e2e/settings-slots.spec.ts:310-339`의 기존 기본값 단추 시험을 갱신 또는 대체 | 현재 미설정 작은 Gemini·기억 nano 기대를 목록에 따른 `gpt-5.6-luna` low 또는 메인 상속과 기억의 작은 모델 상속으로 바꾼다. 이미 지정한 메인 DeepSeek의 보존 기대는 유지한다. | 기존 시험 갱신 또는 대체 필요 |
| **IT-SM-15 통합·실기 인수** | FR-SM.2 | 구현 단계에서 셸 `packages/shell/e2e-tauri/specs/small-model-live.spec.ts` 작성 예정. 실제 나이아 게이트웨이의 `GET /v1/models`를 조회하고 `gpt-5.6-luna`에 낮은 생각 수준(`low`)으로 모델 호출 1회를 보낸다. 접근 권한과 시험 계정은 실행 전에 준비한다. | 실시간 목록에 해당 식별자가 있고 호출 1회에서 응답을 받아야 한다. 후보판·환경·목록과 호출 결과를 기록하고 자격 증명과 대화 내용은 기록하지 않는다. 실패하거나 실행하지 못하면 인수 조건은 열어 둔다. | 미작성·미실시; 문서 작업에서 실시간 접속하지 않음 |
| **QC-SM-01~05·07·08 직접 확인** | FR-SM.1~.5, NFR-SM.1·.3 | 제품 책임자가 `docs/user-scenarios.md`의 UC-SM-01을 새 사용자·기존 사용자·데스크톱·웹·폰 조건별로 실행 | 각 행의 기대 결과를 만족하고 실패·미실시와 기기·후보판을 기록한다. | 미실시 |

### 원문부터 시험까지 역추적

| 출처 | 사용자 시나리오 | 요구 | 기능 명세 | 시험 |
|---|---|---|---|---|
| P1, D2 및 기존 FR-RECOMMENDED-MODELS.1 | UC-SM-01: QC-SM-01~03·07 | FR-RECOMMENDED-MODELS.1, FR-SM.1, NFR-SM.1 | FE-SM-01·02 | UT-SM-01·04·05, IT-SM-01·05, E2E-SM-01~03, QC-SM-01~03·07 |
| P2·P3, D3 | UC-SM-01: QC-SM-01~04 | FR-SM.2·.3, FR-LLM-LOGOUT.1 | FE-SM-02·03 | UT-SM-01·03, IT-SM-01·05·13, E2E-SM-01~04, QC-SM-01~04 |
| P1·P5·P6, D1·D4 | UC-SM-01: QC-SM-02·03·05·08 | FR-SLOT.5, FR-LLM-ROLE.7, FR-SM.4·.5, NFR-SM.3 | FE-SM-02·03 | UT-SM-02·03, IT-SM-02~05·08~12·14, E2E-SM-01·03·04, QC-SM-02·03·05·08 |
| P3, D5 | UC-SM-01: 실패 복구 자동 시험 | FR-SM.6, NFR-SM.2·.3 | FE-SM-03 | IT-SM-03·04·06·07·10 |
| P1, D6·D7 | UC-SM-01: 실패 복구 자동 시험 | FR-SM.7 | FE-SM-01·03 | IT-SM-03·04·06~09 |
| P7, D3 | UC-SM-01: QC-SM-01·03·08 | FR-SM.2·.4 | FE-SM-02 | UT-SM-01, IT-SM-05·11·14·15, E2E-SM-01·03·04, QC-SM-01·03·08 |
| P4 | UC-SM-01 전체 | FR-SM.1~.7, NFR-SM.1~.3 | FE-SM-01~03 | UT-SM-01~05, IT-SM-01~15, E2E-SM-01~04, QC-SM-01~05·07·08 |

## 이관 묶음 형식과 검증 (0.2.5)

- **FR-TRANSFER-01**: 웹과 앱은 동일한 `naia-transfer-v1.zip`을 사용한다. 루트 목록에는 스키마·시각·셸 및 ADK 형식 버전, 상대 경로·크기·SHA-256, 파일 수·총 크기, 기억 facts 수와 대화 JSONL 수를 기록한다.
- **FR-TRANSFER-02**: 명시된 사용자 파일만 허용하고 비밀·로그인·기기 결합 정보, 캐시·빌드·모델을 제외한다. 설정 JSON의 민감 필드는 재귀 제거하고 제거 개수만 요약한다.
- **FR-TRANSFER-03**: 경로·중복·링크·압축률·개수와 크기 한도·해시·목록과 실제 항목·비밀 경로와 필드·기억 구조를 모두 검증한 뒤에만 대상에 쓴다. 상한은 20,000개, 일반 파일당 256 MiB, 묶음 1 GiB다. 해석이 필요한 설정·기억 store.json·manifest·중앙 목록은 전체를 읽어 해석하므로 각각 64 MiB로 제한한다.
- **FR-TRANSFER-04**: 기억 store는 원형을 보존하고 facts 배열과 AgentFact 필수 필드 및 타입을 검사한다. store가 없으면 웹 장기 기억이 없음을 표시한다. 일반 파일은 조각 단위로 처리하고 해석 파일은 64 MiB 한도 안에서 전체 해석한다. 생성은 조각마다 해시와 ZIP 출력을 처리한다. 가져오기 1차는 쓰기 없이 전체 목록·정책·한도·해시를 검증하고, 2차는 임시 자리에 조각을 쓰며 해시를 재검사해 모두 일치할 때 확정하고 실패하면 버린다.
- **FR-TRANSFER-05**: 설정 필드는 대소문자와 구분자를 무시한 비밀 이름 규칙과 실제 비밀이 아닌 키의 명시 허용 목록으로 판정한다. 내보내기 제거와 가져오기 거절에 동일한 판정을 사용한다.
- **FR-TRANSFER-06**: 웹 설정의 기억 내보내기는 클릭할 때 이관 코드를 지연 로드하고 ZIP을 내려받는다. 내려받기 시작 뒤 임시 ZIP과 object URL을 정해진 시간 후 정리하고 다음 내보내기 시작 때 남은 임시 ZIP을 정리한다.

시험 계획은 [UC-TRANSFER-01](user-scenarios.md#uc-transfer-01--이관-묶음-왕복과-검증)의 UT-TRANSFER 번호에 연결한다. 앱 저장 연결과 가져오기 화면은 후속 회차 범위다.

### PR #824 웹 0.2.5 문구 로케일 이관

| ID | 요구사항 | 시나리오·검증 | 상태 |
|---|---|---|---|
| **FR-WEB-025-I18N.1** | PR #824에서 추가한 한국어 UI 문구와 ko/en 분기는 `packages/shell/src/lib/locales/`의 키 및 `t()`로 제공한다. 14개 언어에 키를 넣고 한국어 외에는 영어를 사용한다. 배경 이름은 현재 로케일을 조회할 때 번역하고 저장소 수치는 자리표시자로 보간한다. 웹 전용 영어 키는 `en-web.ts`에 두며 공통 화면의 키는 데스크톱에도 제공한다. 기존 문구와 미번역 검사 baseline은 변경하지 않는다. | UC-WEB-025-I18N-824; `i18n-user-facing.test.ts`, `i18n-web-strings.test.ts`, 웹 저장소·배경·푸시·탐색기·설정·앱 테스트; 로컬 Playwright 실 컴포넌트 | Done |

## FR-KIOSK-KNOWLEDGE-S1 (2026-11-05)

- 시연 전용: `isKioskDemo()`에서만 KB 시드와 지식 웹 명령을 활성화한다. 일반 웹판은 기존 차단과 부팅 순서를 유지한다.
- 나이아 서비스 소개(`naia.md`)·회사 브랜드·제품 세 판·투명성과 기억 소유·공개 성장 지표·AI 협업 및 하네스·확장 가능성을 출처 있는 Markdown(21개 원고)으로 큐레이션한다.
- kb-compiler `{version:1,kb}` 포맷으로 로컬 컴파일하고 원고 및 KB에 민감 숫자·재무 용어가 없는지 자동 검사한다.
- OPFS `naia-adk/naia-settings/knowledge.json`과 `knowledge/<scope>/kb.json`을 사용한다. 임의 로컬 파일 컴파일은 허용하지 않고 등록된 번들 원고만 컴파일한다.
- 브라우저 Worker는 데스크톱의 knowledge skill 실행기를 통해 동일 search/ask 도구를 모델에 노출한다. 매 대화 전 저장된 설정과 KB를 갱신한다.
- 평가 질문 22개(기존 20개 + `"나이아는 어떤 서비스인가요?"`·`"나이아란?"` 2개)는 모델 호출 없이 실제 검색에서 관련 카드를 찾아야 한다. 근거 없는 질문은 기권한다.
- 상태: Done (S1 범위 + 2026-11-06 지식 1회차 보강). 22문항 검색·민감 패턴·깃발 격리·실제 OPFS/데스크톱 실행기/Worker·웹 빌드 검증. 전체 Shell 시험에는 범위 밖 실패가 있어 전체 green으로 주장하지 않는다. 검증 결과는 회차 result-s1.md 및 result-r1.md에 기록한다.

## FR-KIOSK-MEMORY-S2 — 웹 IR 시연 기억 (2026-11-05)

상태: Done. `isKioskDemo()`가 참일 때만 OPFS 기억을 기본 연결한다. 데스크톱과 같은 agent ChatTurnHandler의 recall/save 및 memory 도구 경로를 사용한다. 사용자 발화를 출처로 저장하고 assistant 추측을 사용자 사실로 승격하지 않는다. 게스트님 호칭을 기본 기억으로 제공한다. 저장 후 새 인스턴스에서도 앞 대화가 회상된다. 네 기억 관리 명령(get_all_facts/export_backup/import_backup/delete_fact)을 시연에서만 연다. 백업은 NAIA v1 AES-256-GCM/PBKDF2-SHA256(200000) 형식을 따른다. 키오스크 저장소는 `naia-adk/naia-settings/memory/kiosk-store.json`이며 사용자 원문을 사실/출처로 최대 200개씩 보관하고 최근 항목을 제한 회상한다(벡터 검색·LLM 사실 추출은 이번 범위 밖). 백업 암호화 봉투는 데스크톱 형식과 같지만 내부 JSON은 키오스크 전용이며 데스크톱 백업 상호 이식은 지원하지 않는다. 비밀번호·기억 본문을 로그에 남기지 않는다. 초기화 함수는 게스트 기본 기억으로 되돌리고 이전 턴의 지연 저장이 새 방문자 기억을 오염시키지 않게 한다. 일반 웹/데스크톱 동작은 보존한다.

## 웹 키오스크 S3 (2026-11-05)

| ID | 요구사항 | 상태 |
|---|---|---|
| FR-WEB-KIOSK-S3.1 | isKioskDemo()일 때만 지나·게스트·님·formal·한국어·친절한 넥스테인 안내 페르소나와 온보딩 완료를 기존 config-seed/onboarding-core 경로로 영속한다. 기존 아바타·목소리 설정은 보존한다. | Done |
| FR-WEB-KIOSK-S3.2 | VITE_NAIA_KIOSK_DEMO_KEY 빌드 변수만으로 web-auth 브라우저 로그인 저장소를 시드한다. 누락/무효는 ‘시연 열쇠 없음’으로 차단하며 기존 개인 키로 대체하지 않는다. 키를 소스·로그·결과 문서에 기록하지 않는다. | Done |
| FR-WEB-KIOSK-S3.3 | 준비 뒤 ‘들어가기’ 한 번으로 기존 TTS 파이프라인을 통해 ‘게스트님, 안녕하세요…’ 인사를 1회 말하고 대화를 연다. 준비·오류 안내와 재시도, 첫 화면·대화 화면의 ‘처음으로’에서 응답 취소 → 기억 초기화 완료 → 새 대화 → 페이지 재로딩을 수행한다. 초기화 중 중복 요청을 막고 실패 시 안전한 오류와 재시도를 제공한다. | Done |
| NFR-WEB-KIOSK-S3.1 | 깃발 OFF 시 일반 웹 부팅·기본 페르소나·로그인·온보딩 경로를 유지한다. 360px·키보드·ARIA와 기본/빈 목록/진행/성공/오류를 Vitest·Playwright로 검증한다. | Done |

빌드: `VITE_NAIA_KIOSK_DEMO=1`과 `VITE_NAIA_KIOSK_DEMO_KEY`를 빌드 환경에만 주입하고 `pnpm -C packages/shell build:web`을 실행한다. 실제 값은 `.env`나 저장소 파일에 적지 않는다. Vite 변수는 배포 브라우저에 전달되므로 시연 전용 계정·크레딧 상한을 사용하고 시연 후 계정 측에서 키를 폐기한다. S3는 계정 발급·충전·폐기·배포를 수행하지 않는다.

S3 검출 보강: 키오스크 디렉터리의 TypeScript 소스는 기존 module-manifest 파일 계약 앵커 검사를 적용한다. conform 훅과 pre-commit에서 미등록 파일을 차단한다. C 전용 conform 추출기는 TypeScript에 사용하지 않는다.

P04 S3(2026-11-05): 관련 Vitest 7파일 155개 및 Playwright `e2e/kiosk-demo.spec.ts` 3개 통과. 360px 캡처 검토에서 제목·안내·입장·보조 행동이 잘리지 않으며, 키보드 입장과 ARIA 상태/오류, 준비 실패 후 재시도를 확인했다. 파일 앵커 누락 주입 시 검사기와 conform 훅 모두 차단한다. 실제 계정·BC250 음성은 S5/S7 수용 범위다. 증거: `codex-runs/kiosk-demo/tmp/s3-r2-focused.log`, `s3-r2-e2e.log`, `s3-r2-playwright/`.

S3 빌드 검증: `pnpm --filter ./packages/shell build:web`의 일반 빌드와 깃발 ON/합성 열쇠 빌드 모두 종료 코드 0. 두 실행 모두 worker 타입 검사를 포함한다. 코어·사이드카 타입 검사 및 pre-commit의 코어/셸 컴파일·로깅 검사 통과.


P04 통합(#824, 2026-11-05): S1 지식·S2 기억·S3 입장을 함께 검증했다. 초기화는 취소 완료 → OPFS 기억 초기화 → 새 대화 → 재로딩 순서이며 중복 클릭·저장 실패의 안전한 재시도를 시험했다. 일반/시연 웹 빌드 통과, 관련 런타임 262개(조건부 1개 제외, 실제 agent 기억은 별도 web-mode 9개 통과), 최종 UI 87개 통과. 로컬 ON preview의 Playwright 4개는 인사·실제 Worker 지식 검색·회상·초기화를 검증한다. 결정론 공급자 fixture이며 실제 계정/음성 수용은 아니다. 전체 셸 3084 통과/9 실패/25 제외이며 pairing 8·SettingsTab logout 1의 알려진 실패를 유지한다. 시각 검토: 첫 행동과 보조 초기화 구분, 진행/오류 live-region, 키보드·360px 입장 및 캡처 3장 확인. 증거는 회차 result-int.md와 tmp/int-*.log, tmp/int-*.png에 기록한다. S4·S5·S7은 남아 있다.

## 웹 키오스크 S4 — 지나 아바타 다시 만들기·대화창 확장 (2026-11-05)

| ID | 요구사항 | 상태 |
|---|---|---|
| FR-WEB-KIOSK-S4.1 | 지나 원본 영상(`jina-idle.webm` 8초, `jina-talking-ko.mp4` 21초)을 `nextain/naia-anyllm` 커밋 `7ff576ce`(`9842d242` 구멍 막기·배경색 거름 포함)의 `studio_nva_matting.py`로 CPU 후처리해 `packages/shell/public/nva/jina/clips/`의 `idle.webm`·`talking-ko.webm` 및 `.stacked.mp4`를 교체한다. `scripts/nva_matting_hole_measure.py` 구멍 검사에서 팔-몸 사이·다리 사이 닫힌 배경 구멍 0(`bad_clips: 0`, `hole_frames: 0`)을 만족한다. | Done |
| FR-WEB-KIOSK-S4.2 | `isKioskDemo()`가 켜졌을 때 대화 화면 아바타가 기본 나이아 대신 실사 지나(`avatarProvider: "naia-video-avatar"`, `nvaModel: "jina"`)로 나오며, 대화 창 폭·높이를 넓혀 긴 답변이 위로 잘리지 않고 스크롤로 끝까지 보이게 한다. | Done |
| NFR-WEB-KIOSK-S4.1 | `isKioskDemo()`가 꺼지면 일반 웹판 아바타(`naia`/VRM)와 레이아웃은 그대로 유지한다. 단위 시험(Vitest)과 로컬 개발 서버 브라우저 자동화(Playwright, 1280x800 캡처 `s4-entry.png`·`s4-chat.png`)로 검증한다. | Done |

P04 S4(#824, 2026-11-05): `nva_matting_hole_measure.py` 구멍 검사에서 `jina-idle.webm`(192프레임)과 `jina-talking-ko.mp4`(511프레임) 모두 `hole_frames: 0`, `bad_clips: 0` 통과 및 인코딩된 `idle.webm`(1,012,050바이트)·`talking-ko.webm`(913,490바이트) 디코딩 재검증 `hole_frames: 0` 확인. 관련 Vitest 4파일 21개, `build` 및 `build:web`(일반 OFF / 시연 ON) 모두 종료 코드 0 통과. 로컬 웹 개발 서버 Playwright `e2e/kiosk-demo.spec.ts` 4개 시나리오 통과 및 `1280x800` 화면 사진(`codex-runs/kiosk-agy/s4-entry.png`, `codex-runs/kiosk-agy/s4-chat.png`)·360px 좁은 폭 화면 사진 시각 검토 완료.

## 웹 키오스크 S5 — 음성 연결 및 8초 브라우저 폴백 (2026-11-05, 2026-11-08 게이트웨이 일원화 반영)

| ID | 요구사항 | 상태 |
|---|---|---|
| FR-WEB-KIOSK-S5.1 | (`FR-WEB-KIOSK-R3.4`·`FR-WEB-KIOSK-FIX7B.8`로 갱신) `isKioskDemo()`가 참일 때 `buildKioskDemoConfigSeed()`는 BC250 직결 호스트(`vllmTtsHost`)를 시드하지 않고 게이트웨이 경유 `ttsProvider: "nextain"`, `ttsVoice: KIOSK_DEMO_TTS_VOICE`(`"ko-KR-Neural2-A"`)를 기본값으로 넣으며, `loadConfig()`와 `ChatArea.tsx`(인사/대화 발화 경로)는 `isKioskDemo()`일 때 `config.ttsProvider`를 따르고 일반 웹판(`!isKioskDemo()`)은 `"browser"`로 유지한다. | Done |
| FR-WEB-KIOSK-S5.2 | `KioskDemoGate`의 ‘들어가기’ 클릭 핸들러 안에서 동적 불러오기 뒤로 미루지 않고 동기적으로 `AudioContext.resume()`와 `speechSynthesis` 잠금 해제를 수행한다. | Done |
| FR-WEB-KIOSK-S5.3 | 시연판(`isKioskDemo()`)에서 음성 합성 요청은 8초(`8000ms`) 시간 초과를 적용하며, 시간 초과 또는 응답 오류 시 화면 멈춤이나 오류 말풍선 삽입 없이 즉시 브라우저 기본 음성(`speechSynthesis`)으로 폴백한다. 오디오 재생 및 브라우저 폴백 발화 구간 동안 아바타 입 움직임(`setSpeaking`·`setSpeakingVisual`)을 소리에 맞춰 동기화한다. | Done |
| NFR-WEB-KIOSK-S5.1 | 새 공급자를 추가하지 않고 기존 `nextain` 게이트웨이(`/v1/audio/speech`) 및 브라우저 폴백 합성 경로(`synthesize.ts`, `sentence-pipeline.ts`, `audio-queue.ts`)를 재사용하며, 깃발 OFF 시 일반 웹판과 데스크톱 동작을 그대로 보존한다. | Done |

P04 S5(2026-11-05, 2026-11-08 갱신): 관련 Vitest 7파일 179개 통과, 웹 시연판 프로덕션 빌드(`pnpm --filter ./packages/shell build:web`) 종료 코드 0, Playwright `e2e/kiosk-demo.spec.ts` 통과. ‘들어가기’ 제스처 동기 잠금 해제, 게이트웨이 `/v1/audio/speech` 합성 요청 발신(`KIOSK_DEMO_TTS_HOST` 직결 시드 제거 완료) 및 오류·시간 초과 시 화면 멈춤·오류 말풍선 없는 브라우저 음성 폴백과 입 움직임 동기화를 확인했다.

## 웹 키오스크 검수 수정 — 적대 검수 반영 (2026-11-05)

| ID | 요구사항 | 상태 |
|---|---|---|
| FR-WEB-KIOSK-FIX.1 | `isKioskDemo()`가 참일 때 WebLLM 공급자를 등록·노출하지 않고 설정 목록·자동 설치·웹 워커 로컬 공급자 연결에서도 숨긴다. 깃발이 꺼진 일반 웹판에서는 기존과 같이 등록·표시한다. | Done |
| FR-WEB-KIOSK-FIX.2 | 첫 화면 준비 시 시연 전용 열쇠로 게이트웨이 잔액(`GET /v1/profile/balance`)을 1회 확인해 열쇠가 유효하지 않거나 크레딧이 0 이하이면 소개 본문과 흐린 `"들어가기"` 단추를 숨기고 큰 제목 `"지금은 시연을 잠시 쉬고 있어요"`·이유 `"오늘 준비한 시연 사용량을 다 썼어요."`·다음 행동 `"부스 직원에게 말씀해 주세요."` 안내를 표시해 입장을 차단한다. | Done |
| FR-WEB-KIOSK-FIX.3 | `knowledge/*.md` 20개 원고에서 사내 경로·이름이 적힌 근거 파일 절을 번들 밖 문서(`docs/progress/web-ir-kiosk-824/knowledge-sources.md`)로 분리하고, `compile()`에 `safety: "block"`을 전달해 안전 경고를 검사하며, 재생성한 `kb.json`과 빌드 산출물(`dist`)에 `/home/`·`minho`·`nextain-adk`가 없음을 보장한다. | Done |
| FR-WEB-KIOSK-FIX.4 | `eval-questions.json` 20문항의 `expectedPoints`를 `service.ask()` 및 `verify()`로 대조해 모두 통과하도록 정본·공개 문서 근거만으로 원고를 보강한다. 민감 수치 검사(`assertPublicKnowledge`)는 한글 금액(`오십억`, `백억`, `3천만` 등)·지분 %·밸류에이션·투자금·순이익을 차단한다. | Done |
| FR-WEB-KIOSK-FIX.5 | ‘처음으로’ 초기화 시 OPFS 기억(`kiosk-store.json`)과 함께 OPFS 대화 기록(`conversations-guest/chat-*.jsonl`)까지 삭제하되 다음 방문자도 사용할 시연 열쇠(`naia-remote-key`)는 보존한다. 앞 방문자가 ‘처음으로’를 누르지 않고 떠나 무응답 기준 시간(`KIOSK_VISIT_IDLE_TIMEOUT_MS`, 기본 3분)이 지나면 자동 초기화하거나 다음 ‘들어가기’ 때 방문을 초기화해 새 방문으로 시작하고, 유효 방문 시간 안의 새로고침(F5) 뒤 재입장에서는 OPFS 대화 기록을 복원한다. `memory.ts`의 `save(userText, assistantText)`는 지나 답변도 assistant 에피소드로 저장한다. | Done |
| FR-WEB-KIOSK-FIX.6 | 지나 실사 클립(`idle.webm`, `talking-ko.webm` 및 `.stacked.mp4`) 후처리에서 닫힌 투명 영역 픽셀이 원본 단색 배경색과 가까우면 투명으로 유지하고 몸·옷 안쪽 구멍만 메워 다리 사이·왼팔과 몸 사이의 남색 불투명 잔상을 제거한다(`nva_matting_hole_measure.py` 몸 구멍 0건 + 닫힌 영역 불투명 배경 픽셀 프레임 0건). | Done |
| FR-WEB-KIOSK-FIX.7 | `isKioskDemo()`가 참일 때 대화 답변 아래 `"약 0 크레딧 · 0 토큰"` 사용량 줄을 숨기고, 일반 웹판(`isKioskDemo() === false`)에서는 그대로 표시한다. | Done |
| FR-WEB-KIOSK-FIX.8 | 게이트웨이 경로에서 `gpt-6.1-terra`·`gpt-5.6-luna` 요청의 `reasoning_effort` 는 운영 게이트웨이가 받는 값 `high` 로 보낸다(`xhigh` 는 422 로 시연 대화가 답하지 못함, 2026-11-06 실제 빌드 ET 에서 발견). | Done |
| FR-WEB-KIOSK-FIX.9 | 공개 지식 원고(`knowledge/*.md`)와 `kb.json` 에 사내 개발·검수 단계 문구(PR 번호, main 병합, 독립 검수, 내부 문서 이름, 초안 확인 표시)를 두지 않고 날짜 기준 제품 상태로만 적는다(2026-11-06 독립 내용 검수 차단 1건). | Done |
| FR-WEB-KIOSK-FIX.10 | 키오스크 시연의 주 모델(`provider`, `model`, `llmRoles.main`)·생각 세기(`thinkingLevel`, `enableThinking`, `llmRoles.main.thinkingLevel`)·도구 사용(`enableTools`)·작업 표면 인지(`environmentAwareness`)·터미널 직접 입력 허용(`environmentTerminalInput`)은 `config-seed.ts`의 `resolveKioskDemoMainModel()`/`KIOSK_DEMO_LLM_MODEL`/`KIOSK_DEMO_THINKING_LEVEL`(`"low"`)/`KIOSK_DEMO_ENABLE_TOOLS`(`true`)/`KIOSK_DEMO_ENVIRONMENT_AWARENESS`(`"off"`)/`KIOSK_DEMO_ENVIRONMENT_TERMINAL_INPUT`(`false`)(`applyKioskDemoMainModel`) 한 곳으로만 정해져, 저장값이 `gpt-6.1-terra`·다른 프로바이더·`xhigh`·`enableTools: false`·`environmentAwareness: "always" | "auto"`·`environmentTerminalInput: true`로 오염되어도 대화 전송(`ChatArea.tsx`)과 설정 읽기·저장(`loadConfig`/`saveConfig`/`persistConfig`/`effectiveMainRole`/`resolveThinkingLevel`) 모두 `"nextain"` + `resolveKioskDemoMainModel()` + 생각 세기 `"low"` + 도구 사용 `true` + 작업 표면 인지 `"off"` + 터미널 직접 입력 `false`가 이긴다. 두뇌 탭의 공급자·모델·생각 세기·도구 사용·작업 표면 인지 컨트롤은 키오스크에서 읽기 전용으로 두고 터미널 직접 입력 허용 칸은 숨기며, `"처음으로"`와 3분 무응답 리셋(`resetKioskVisit`·`cleanupExpiredPreviousVisit`)은 `localStorage["naia-config"]`와 OPFS 설정(`naia-settings/config.json`·`ui-config.json`)을 키오스크 시드(`buildKioskDemoConfigSeed()`)로 되돌려 페르소나·아바타·음성·두뇌 변경을 모두 초기화한다. `registry.ts`·`slots/model.ts`·`config.ts`·`small-model.ts`는 리터럴 `"gpt-5.6-luna"` 없이 `KIOSK_DEMO_LLM_MODEL`만 쓰고 `shouldMigrateNextainModel`의 키오스크 폴백 1순위는 `KIOSK_DEMO_LLM_MODEL`로 둔다. 또한 시연 대화 중 크레딧이 소진되면 일반 실패 버블+재시도 대신 키오스크 입구 게이트와 동일한 `"지금은 시연을 잠시 쉬고 있어요"`·`"오늘 준비한 시연 사용량을 다 썼어요."`·`"부스 직원에게 말씀해 주세요."` 화면(`"들어가기"` 숨김)으로 전환한다. | Done |
| FR-WEB-KIOSK-FIX.11 | 기본 서비스 정의 질문(`"나이아는 어떤 서비스인가요?"`, `"나이아란?"`)에 즉시 답하도록 기존 공개 원고(`company.md`, `difference.md`, `web.md`, `desktop.md`, `container.md`, `character.md`, `memory.md`)의 문장만 엮은 `knowledge/naia.md`(`# 나이아 서비스 소개`)를 추가하고, `kb-compiler/core/text.ts` `JOSA`에 `이란|란`(앞 길이 2 이상 유지)을 넣으며, `KIOSK_DEMO_PERSONA`에 검색 결과가 질문과 맞지 않으면 다른 낱말로 한 번 더 찾은 뒤 답한다는 지침을 추가한다(`eval-questions.json` 22문항·21카드 `kb.json` 재컴파일, 2026-11-06 실주소 시험 반영). | Done |
| NFR-WEB-KIOSK-FIX.1 | `scripts/conform/manifest.json` 및 `.agents/context/module-manifest.json`에 S1·S3 영역과 `KioskDemoGate.tsx`·`lib/web-runtime`을 등록해 정합성·파일 계약 검사를 통과하고, E2E 스크린샷 기본 출력 경로를 작업 트리 안 시험 결과 폴더로 두며 `speechSynthesis` 모의 시험 이름에 모의 여부를 명시한다. | Done |

P04 검수 수정(#824, 2026-11-05): 지나 실사 클립 재후처리 및 인코딩 후 `scripts/nva_matting_hole_measure.py` 측정 결과 `jina-idle.webm`(192프레임)과 `jina-talking-ko.mp4`(511프레임), 최종 인코딩된 `idle.webm`·`talking-ko.webm` 모두 `hole_frames: 0`, `opaque_backdrop_frames: 0`, `max_opaque_backdrop_px: 0` 통과. 관련 Vitest 6파일 140/140(`knowledge.test.ts` 29/29, `memory.test.ts` 8/8, `entry.test.ts` 3/3, `kiosk-demo.test.ts` 11/11, `KioskDemoGate.test.tsx` 7/7, `ChatArea.test.tsx` 82/82) 및 `SettingsTab.test.tsx` WebLLM 숨김 시험 통과. `tsc`, `build:web`, `build`, `check.py --all`(28 regions clean), `check-file-anchors.mjs`(120 files OK), `check-assembly-coverage.mjs`, `enforce-root-structure.sh` 모두 통과. Playwright `e2e/kiosk-demo.spec.ts` 5/5 통과 및 `1280x800` 시연판 대화 화면 캡처(`codex-runs/kiosk-agy/fix-chat.png`)에서 다리 사이·왼팔과 몸 사이 배경 투명도와 `"약 0 크레딧 · 0 토큰"` 비노출 시각 검토 완료.

## 웹 키오스크 3판 1회차 — 대표님 시연 지적 10건 수정 (2026-11-06)

| ID | 요구사항 | 상태 |
|---|---|---|
| FR-WEB-KIOSK-R3.1 | `isKioskDemo()`일 때 대화창의 도구 활동(`ToolActivity.tsx`)에서 입력 JSON(`{"query":…}`)과 출력 JSON(`{"abstained":…,"hits":[…]}`) 원문을 펼치거나 노출하지 않고 한 줄 요약(`"자료 찾는 중"` / `"자료 찾음"`)만 표시한다. 대답 본문에는 파일 이름·근거 줄을 쓰지 않게 규칙(`KIOSK_RULES_MD`)을 정하고 TTS 거름망(`text-filter.ts`)에서도 `근거:`·`출처:` 줄과 `knowledge/*.md`·`*.md` 파일 이름·괄호 속 출처를 지우며, 화면의 근거 표시(`.chat-kiosk-evidence`)는 그대로 유지한다. | Done |
| FR-WEB-KIOSK-R3.2 | `isKioskDemo()`일 때 설정 화면(`SettingsTab.tsx`)에서 로그아웃 단추(`web-logout-btn`), 연결 해제 단추(`.lab-disconnect-btn`), 기억 내보내기 단추(`memory-transfer-export`)를 표시하지 않으며, 일반 웹 판(`isWebMode() && !isKioskDemo()`)에서는 기억 내보내기 단추에 `.voice-preview-btn` 스타일을 적용해 다른 단추와 같은 모양으로 맞춘다. | Done |
| FR-WEB-KIOSK-R3.3 | 웹/키오스크 판(`isWebMode()` 또는 `opfs://` 경로)에서 `secure-store.ts`는 Tauri 전용 `secure_store_get`/`secure_store_set`/`secure_store_delete`를 호출하지 않고 브라우저 저장소로 처리해 `"설정을 저장하지 못했습니다: desktop_only:secure_store_set"` 오류가 발생하지 않게 한다. | Done |
| FR-WEB-KIOSK-R3.4 | 키오스크 판(`isKioskDemo()`) 기본 말하기를 `Naia Cloud TTS`(`ttsProvider: "nextain"`, 목소리 `KIOSK_DEMO_TTS_VOICE = "ko-KR-Neural2-A"`, 시연 열쇠로 게이트웨이 `POST /v1/audio/speech` 호출)로 하고, `normalizeRetiredVoiceConfig`의 구글→DragonHD 옮기기가 키오스크 판에서는 이 값을 덮어쓰지 않으며, 프로필 탭과 음성 탭 모두에서 `Naia Cloud TTS`와 `"브라우저 음성 합성"`(`"browser"`)을 고를 수 있고 음성 탭 목소리 고르기에는 `"기본 여성(Neural2)"`(`"ko-KR-Neural2-A"`)가 잠긴 상태로 선택되어 같은 값을 보이게 한다. 게이트웨이 TTS 실패 시에는 브라우저 목소리(`speechSynthesis`)로 대체하며, 웹/키오스크 판에서 `"naia-local-voice : 시동중 .."` 배지는 표시하지 않는다. | Done |
| FR-WEB-KIOSK-R3.5 | 웹 파일 탐색기(`WebWorkspace.tsx`)에서 `"온라인 (준비 중)"` 단추를 제거하고 `"오프라인"` 문구(`webExplorer.offline`)를 `"브라우저 안 오프라인 공간"`으로 표시한다. | Done |
| FR-WEB-KIOSK-R3.6 | 키오스크 판(`isKioskDemo()`)에서 `.agents`, `.users`, `naia-settings`, `CLAUDE.md`, `GEMINI.md`, `AGENTS.md`, `README.md`, `agents-rules*` 등 ADK 내부 규칙 파일을 파일 탐색기 목록·파일 열기와 시연 번들에서 숨기거나 제외하고 시연용 파일(`kiosk-demo/knowledge/*.md`, `conversations` 등)만 보이게 한다. | Done |
| FR-WEB-KIOSK-R3.7 | 키오스크 판에 `"지식"` 탭(상단 앱 막대 및 설정 내 지식 탭)을 제공해 시연 지식 묶음(`knowledge/*.md` 21개 원고 목록과 본문)을 열람할 수 있게 하며, 설정 > 지식 탭 오른쪽 원고 본문도 탐색기 뷰어와 동일하게 마크다운(`MarkdownPreview`)을 그려서 보이고 목록 폭과 미리보기 제목 글자 크기를 맞춰 원고 제목·머리줄이 한 줄에 들어오게 한다. | Done |
| FR-WEB-KIOSK-R3.8 | 파일 탐색기에서 파일을 열면 탐색기 칸 전체(`.app-layout`)가 `left: max(38vw, var(--naia-width, 520px))`로 배치되어 `1920×1080`에서는 화면 폭의 62%로 넓게 보이고 `1280×720`에서는 왼쪽 대화창을 덮지 않은 채 남는 자리를 채우며, 상단 경로 줄은 파일 이름 한 줄(말줄임)로 줄여 쓰며 편집기 도구줄이 `"op…"` 등으로 잘리지 않게 한다. | Done |
| FR-WEB-KIOSK-R3.9 | 파일 탐색기나 앱을 열고 닫아도 아바타와 대화창이 좌우로 튀지 않고 항상 왼쪽 같은 위치에 일관되게 머물도록 고정하며, 대화창(`.naia-chat-wrapper`) 안에서 상단 헤더(`.chat-header` 탭·단추)나 하단 입력창이 잘리지 않고 반투명 배경 뒤로 지나 치마(진한 빨강)가 번져 보라색 얼룩처럼 보이지 않도록 대화창 배경을 더 불투명하게 한다. | Done |
| FR-WEB-KIOSK-R3.10 | 지나 캐릭터(`public/nva/jina/`)의 머리 오른쪽 위 빈 곳(구멍)과 `"부드러운 움직임"`(`motion.webm`) 실행 시 팔-허리·다리 사이가 검게 나오는 현상을 제거하고, 대기(`idle.webm`)에서 `"부드러운 움직임"`(`motion.webm`)으로 바뀔 때 지나의 크기와 발 위치가 튀지 않게 맞추면서 움직임 세기는 유지한다. | Done |

## 웹판 기본 나이아 스튜디오 정본 교체 (2026-11-06)

| ID | 요구사항 | 상태 |
|---|---|---|
| FR-NVA-WEB-STUDIO.1 | `packages/shell/public/nva/naia/` 묶음을 스튜디오 정본 6종 클립(`idle`, `talking-ko`, `greeting`, `happy`, `keyboard-idle` `"건반 치며 대기"`, `singing-keyboard` `"건반 치며 노래"`)의 VP9 2Mbps 알파 유지(`yuva420p`, `-auto-alt-ref 0`, `720x1280`, `24fps`) `.webm`과 `color-top-alpha-bottom` H.264 `.stacked.mp4`로 교체하고, 매니페스트에 코드가 참조하는 `speech_clips["speech-ko"].text`와 `stacked_alpha`를 유지하며 미참조 구 클립(`crystal-heart`, `curious-scan`)을 제거한다. | Done |
| FR-NVA-WEB-STUDIO.2 | 중복 사본이 되는 `naia-anime` 묶음을 `WEB_NVA_ASSETS`와 `packages/shell/public/nva/naia-anime/`에서 제거하고, 저장된 설정값을 읽는 `packages/shell/src/lib/config.ts`(`normalizeLocalRuntimeConfig`) 한 곳에서 `nvaModel === "naia-anime"`을 `"naia"`로 매핑한다. | Done |

## 웹 키오스크 ADK 투명성 및 로컬 모델 선택 (2026-11-07)

| ID | 요구사항 | 상태 |
|---|---|---|
| FR-WEB-KIOSK-ADK.1 | 시연판(`isKioskDemo()`) 첫 화면 작업 공간(`opfs://naia-adk/`)에 맨 위 `AGENTS.md`(캐릭터 정체성은 페르소나 설정·캐릭터 카드를 따르고 일하는 규칙·근거 규칙·도구만 담은 지시문)와 그 아래 `memory/guest-memory.md`, `knowledge/*.md`(21편), `rules/response-rules.md`를 실제 파일로 시드하고, 대답을 만들 때 웹 워커(`adk-snapshot-fs.ts`·`agent-worker.ts`)와 기억(`memory.ts`)·지식(`knowledge.ts`·`kiosk-knowledge.ts`)이 이 OPFS 파일들과 적용된 캐릭터 카드(`config.persona`)를 실제로 읽게 연결해 "보이는 것 = 쓰는 것"을 보장한다(비밀·열쇠·내부 주소 미포함). 게스트 기억(`memory/guest-memory.md`)에는 일반 발화를 `episodes`에만 쌓고 `facts`에는 기본 호칭 줄과 명시적으로 기억하라고 한 말(예: `"내 이름은 …"`, `"기억해 줘"`)에서 뽑은 것만 넣으며 마크다운에 `[UUID]`를 쓰지 않는다. | Done |
| FR-WEB-KIOSK-ADK.2 | 시연판 탐색기(`WebWorkspace.tsx`) 루트 목록에서 `AGENTS.md`를 맨 위에 두고 그 아래 `persona`·`memory`·`knowledge`·`rules`·`conversations` 폴더를 배치하며, `"들어가기"` 뒤 한 번은 탐색기 편집기 칸에 `AGENTS.md`가 열려 보이되 왼쪽 대화창·지나 아바타를 가리지 않게 배치한다. 파일 탐색기는 열고 닫을 수 있으며 휴대폰 세로(`max-width: 600px`)에서는 기본이 닫힘이라 본문이 화면 폭을 꽉 채운다. | Done |
| FR-WEB-KIOSK-ADK.3 | 시연판 대답마다 답변이 만들어질 때(`finishStreaming`) 근거 파일 목록을 정해 메시지(`msg.evidenceFiles`)에 저장하고, 대화 말풍선 아래 작은 근거 줄(`.chat-kiosk-evidence`)과 도구 활동(`ToolActivity.tsx`)은 전역 슬라이드 상태를 보지 않고 메시지에 저장된 `evidenceFiles`와 `toolCalls`만 읽어 표시한다(이후 슬라이드를 열거나 장을 넘겨도 지난 말풍선 근거 칩·도구 배지가 바뀌지 않음). 근거 칩을 누르면 탐색기(`WebWorkspace`)에서 그 파일이 열린다. | Done |
| FR-WEB-KIOSK-ADK.4 | 시연판 기본 모델은 클라우드(`nextain` / `gpt-5.6-luna`)로 유지하되, 대화창 머리(및 설정)에 `"내 PC 에서 대답하기"` 전환 단추와 `"그래픽 메모리 8GB 이상 기기에서만 됩니다"` 안내를 둔다. 누르면 WebGPU가 없을 때는 안내만 표시하고, WebGPU가 있을 때는 시작 전에 쉬운 한국어로 모델 크기(`약 2.5GB`)와 `"처음 한 번 내려받아요"`를 알리고 확인(`확인`/`취소`, 취소하면 아무것도 안 함)을 받은 뒤 WebLLM 경로로 모델을 받아 브라우저 안에서 대답을 만들며 말풍선에 `"내 PC 에서 나온 답"`을 표시하고 `AGENTS.md`·지식·기억이 함께 들어가게 한다. `"처음으로"` 초기화(`entry.ts`)는 `WEB_LLM_MODEL_PREF_KEY`(`"naia-web-llm-model"`) 상수로 로컬 모델 선호값을 지운다. | Done |
| NFR-WEB-KIOSK-ADK.1 | 일반 웹판(`isKioskDemo() === false`)과 데스크톱 동작은 그대로 보존하며, 정합성 검사(`check.py --all`)·파일 앵커(`check-file-anchors.mjs`)·조립 커버리지(`check-assembly-coverage.mjs`)·Vitest·웹 빌드 2종(OFF/ON)·Playwright E2E 및 `1280×800` 캡처 3장(`a-explorer.png`, `a-evidence.png`, `a-local.png`)으로 검증한다. | Done |

P04 ADK·로컬 모델(#824, 2026-11-07): 집중 Vitest 10파일 통과 및 전체 Shell Vitest(`3,067 passed | 8 failed | 25 skipped`, 8 실패는 기존 `agent-pairing.test.ts` 베이스라인과 동일, 신규 실패 0건), `build:web`(일반 OFF / 시연 ON + 합성 시험 열쇠) 모두 종료 코드 0 통과, Playwright `e2e/kiosk-demo.spec.ts` 7/7 통과. `1280×800` 시연판 캡처 3장(`codex-runs/kiosk-026/{a-explorer.png,a-evidence.png,a-local.png}`) 시각 검수 완료(탐색기 맨 위 `AGENTS.md` 자동 열림·대화창/아바타 비침범, 대답 아래 근거 줄 및 클릭 시 원고 열림, `"내 PC 에서 대답하기"` 단추·8GB 안내 및 무GPU 서버 WebGPU 미지원 안내 확인).

## 웹 키오스크 S6 — 슬라이드 앱 공개 IR 발표 및 장별 설명 (2026-11-07)

| ID | 요구사항 | 상태 |
|---|---|---|
| FR-WEB-KIOSK-S6.1 | (2026-11-13 개정: 첫 화면 비밀번호 `FR-WEB-KIOSK-PW.1~5` 도입에 따라 바꿈) 발표 자료는 회사 소개 자료에서 고른 그림 10장 덱(`packages/shell/src/lib/kiosk-demo/slides/ir-deck.json`)이다. 각 장은 그림 1장(`packages/shell/public/kiosk-slides/<무작위 16진 16자리>.jpg`), 제목, 지나가 읽을 설명 대본을 포함하고, 화면에는 그림을 비율을 지켜 꽉 차게 띄운다. 비밀번호를 거친 방문자만 보므로 대본과 그림에 매출·가입 수·투자 금액을 싣는다. 다만 저장소가 공개라서 숫자가 든 장(비공개 장)의 그림과 원고는 저장소 밖에 두고, 저장소에는 그 장들의 쪽 번호·그림 파일 이름·sha256·바이트 수만 `slides/ir-deck-private.manifest.json`에 남긴다. `build:web`은 `scripts/web-kiosk-private-slides.mjs`로 `NAIA_WEB_KIOSK_PRIVATE_SLIDES_SOURCE`(절대 경로)에서 그림을 `public/kiosk-slides/private/`로, 원고를 `slides/ir-deck-private.generated.json`으로 가져와 sha256·크기를 확인하고(둘 다 git 제외), 시연판 빌드에서만 원고를 덱에 합친다. 원천이 없거나 값이 다르면 빌드가 실패한다. 재료 폴더의 원래 그림 이름과 원본 자료의 쪽 번호·파일 이름은 덱과 공개 경로에 남기지 않는다. 덱 원고에 없는 낱말(밸류, 계약금, 계약 금액, 영업이익, 순이익, 지분, 기업가치, 개인 정보)과 내부 경로는 `FORBIDDEN_IR_SLIDE_WORDS`로 계속 막는다. 그림은 시연판 웹 빌드에만 싣고 일반 웹판·데스크톱 산출물에서는 뺀다(`vite.config.ts`). | Done |
| FR-WEB-KIOSK-S6.2 | `isKioskDemo()`일 때 사용자가 `"IR 발표해 줘"` 등 발표 시작 의도를 말하면 슬라이드 앱(`land.naia.slides`)이 열리고 1장부터 표시하며, 지나가 기존 시연판 TTS 경로로 각 장 대본을 읽고 발화가 끝나면 다음 장으로 자동 이동한다. `멈춤`·`이어 가기`·`다음`·`이전`·`끝내기` 단추를 제공하고, 발표 도중 사용자가 질문하면 발표를 멈추고(`answering`) 답한 뒤 1.2초 후 이어 가며, 그 1.2초 재개 대기 중에 새 질문이 들어오면 자동 재개 타이머를 취소하고 새 질문에 먼저 답한다. | Done |
| FR-WEB-KIOSK-S6.3 | 웹 명령표(`command-table.ts`, `router.ts`)에서 시연판에 필요한 슬라이드 명령(`slides_open_document`, `slides_open_pdf`, `slides_cancel_open`)만 `isKioskDemo()`일 때 웹 구현으로 열고, `isKioskDemo() === false`인 일반 웹판과 데스크톱 판 동작은 변경하지 않는다. | Done |
| FR-WEB-KIOSK-S6.4 | `1280x800` 키오스크 화면에서 슬라이드 앱이 대화 칸 오른쪽 작업 공간 전체에 열려 왼쪽 대화 칸과 그 위 지나 아바타를 옮기거나 가리지 않으며, 슬라이드 카드(16:9 비율 유지)의 그림과 대본·단추 글자가 비례해 커지고 잘리지 않게 표시된다. | Done |
| NFR-WEB-KIOSK-S6.1 | 발표 자료 9장 구조(그림·제목·대본), 그림 파일 실재·무작위 이름, 막는 낱말(밸류, 계약금, 지분 등) 부재 단위 시험, Vitest 전체, 일반 OFF / 키오스크 ON `build:web`, Playwright `e2e/kiosk-demo.spec.ts` 발표 흐름 시험 및 캡처로 검증한다. | Done |

P04 S6(#824, 2026-11-07): 공개 지식 원고 기반 9장 발표 자료(`packages/shell/src/lib/kiosk-demo/slides/ir-public.json`) 민감 낱말·숫자 부재 시험 포함 `slides.test.ts` 6/6 통과, `knowledge.test.ts` 29/29, `command-table.test.ts` 16/16, `router.test.ts` 14/14, `slides-center-area.test.tsx` 12/12, `ChatArea.test.tsx` 82/82 통과. 일반 OFF 및 키오스크 ON(`VITE_NAIA_KIOSK_DEMO=1 VITE_NAIA_KIOSK_DEMO_KEY=naia_test_kiosk_fixture_123456`) `build:web` 통과. Playwright `e2e/kiosk-demo.spec.ts` S6 발표 흐름 시험 통과 및 `1280x800` 캡처에서 왼쪽 대화 칸(및 위 지나 아바타)·오른쪽 작업 공간 전체 슬라이드 배치 및 글자 비잘림 시각 검토 완료.

13판(2026-11-13): 글머리표 9장 덱(`ir-public.json`)을 지우고 그림 9장 덱(`ir-deck.json`)으로 바꿨다. 숫자가 든 3장은 저장소 밖에 두고 빌드 때 합친다(`ir-deck.json`에는 나머지 6장만 있다). 근거 칩과 장 질문 근거는 낭독 대본 `slides/nextain-ir-public.md` 하나다.

15판(2026-11-14): 덱이 10장이 됐다. 6장에 "웹 버전 체험 안내"(`c4e815a29b703d1f.jpg`)를 끼우고 비공개 3장은 8~10장으로 밀렸다(비공개 기록의 쪽 번호 8~10, 원고 파일 `ir-deck-private-r15.json`).

## 웹 키오스크 PW — 시연 첫 화면 숫자 4자리 비밀번호 (2026-11-13)

| ID | 요구사항 | 상태 |
|---|---|---|
| FR-WEB-KIOSK-PW.1 | `isKioskDemo()`일 때 첫 화면(`KioskDemoGate.tsx`)은 '들어가기'보다 먼저 숫자 4자리 비밀번호 입력을 보인다. 입력 칸은 휴대폰 숫자 자판이 뜨게 `inputmode="numeric"`로 두고 4자리를 넘겨 받지 않는다. | Done |
| FR-WEB-KIOSK-PW.2 | 비밀번호 숫자는 코드·시험·문서에 두지 않는다. 입력값의 sha256(`crypto.subtle.digest`)을 `packages/shell/src/lib/kiosk-demo/passcode.ts`의 `KIOSK_PASSCODE_SHA256`과 대조한다. | Done |
| FR-WEB-KIOSK-PW.3 | 맞히면 `localStorage`의 `naia-kiosk-passcode-passed`에 통과 여부(`"1"`)만 남기고, 그 브라우저에서는 다시 묻지 않는다. 비밀번호나 해시는 저장하지 않는다. '처음으로' 초기화와 방문 만료 정리는 이 표시를 지우지 않는다. | Done |
| FR-WEB-KIOSK-PW.4 | 틀리면 입력 칸을 비우고 `"비밀번호가 맞지 않아요. 다시 입력해 주세요."`를 보인 뒤 다시 입력받는다. 통과 전에는 '들어가기'와 대화 화면을 보이지 않는다. | Done |
| FR-WEB-KIOSK-PW.5 | 일반 웹판(`isKioskDemo() === false`)과 데스크톱 셸에는 비밀번호 화면을 적용하지 않는다. | Done |
| NFR-WEB-KIOSK-PW.1 | 정적 사이트이므로 비밀번호는 화면에서만 막는다(자산 주소를 직접 아는 요청까지 막지는 못함). 그래서 슬라이드 그림 파일 이름은 무작위 글자로 짓는다(`FR-WEB-KIOSK-S6.1`). 시험은 대조 함수에 흉내 해시를 넣어 틀린 값 차단·맞는 값 통과·다시 열 때 묻지 않음을 확인한다(`passcode.test.ts`, `KioskDemoGate.test.tsx`). | Done |

## 키오스크 시연판 스튜디오 정본 지나·나이아 NVA 교체 및 발음 입 모양·지나 목소리 연결 (2026-11-07)

| ID | 요구사항 | 상태 |
|---|---|---|
| FR-WEB-KIOSK-NVA.1 | 스튜디오 정본 3종 묶음(`jina-original-bb6c1d46c3fd8119.nva` → `packages/shell/public/nva/jina/`, `jina-anime-f9ffb5477a7c1e8b.nva` → `packages/shell/public/nva/jina-anime/`, `naia-anime-4ab74a4793c10e91.nva` → `packages/shell/public/nva/naia/`)을 재인코딩·크기 축소 없이 원본 그대로(`clips/*.webm` 및 `speech/atlas.bin`, `speech/atlas-index.json`, `speech/neutral-head.png` 포함) 풀고, 정본에 없는 옛 파일(`*.stacked.mp4`, `motion.webm`, `keyboard-idle.webm`, `singing-keyboard.webm`)을 제거한다. | Done |
| FR-WEB-KIOSK-NVA.2 | 스튜디오와 같은 규칙으로 다중 움직임 클립(`greeting`, `idea`, `happy` — `jina`에서 `greeting`과 같은 동작이던 `guidance`는 매니페스트·동작 목록에서 제거하고 `greeting`으로 연결)을 구동한다: 첫 입장 인사 시 `playGreetingAction()`으로 `greeting`(없으면 첫 제스처) 클립을 인사 음성과 함께 재생하고, 대기(`idle`) 중에는 18초마다 `greeting`을 제외한 제스처 클립(`idea`, `happy`)을 순환 재생(`startIdleGestureLoop()`)한다. 재생 전환 중 끊김은 실패 아님(`play()` 대기 중 `pause()`로 끊긴 `AbortError`·세대 전환·활성 비디오 전환 시 `failMedia` 미호출, 진짜 재생·디코드 실패일 때만 `failMedia` 호출 및 캔버스 `clearRect`·숨김). 알파 합성(`nva-chromakey-gl.ts`, `nva-stacked-alpha-gl.ts`)에서는 가장자리 알파를 안쪽으로 1~2px 침식하고 부드럽게 다듬으며 premultiplied 검은 테두리 섞임을 제거한다. | Done |
| FR-WEB-KIOSK-NVA.3 | `naia.land`의 `browser-speech-plan.ts`(커밋 `8d5f3725a2facfc9db39212a893f90d389f4ec26`)와 정본 `SpeechPlayer`(`CanonicalSpeechStage`)를 `packages/shell/src/lib/avatar/nva-speech/`에 연결해 게이트웨이 `POST /v1/studio/speech-plan/units`(요청 본문 `{ text, language: speechUnitsLanguage(locale) }`)와 `speech/atlas.bin`·`speech/atlas-index.json`으로 발음 단위(`SpeechUnit`)에 맞춰 입을 움직이게 한다. 한국어 단위 요청은 라틴 글자를 한글 읽기로 바꿔 보냄(게이트웨이가 언어 전환을 거절하므로). 아바타 렌더러가 준비되는 즉시(화면 열 때) `warmSpeechAssets()`로 `speech/atlas.bin`을 받기 시작하며, 자료가 아직 준비되지 않은 동안 말하면 `talking` 영상으로 입을 움직여 대신하고, `prefetchSpeechTiming`이 새 스테이지를 만들 때도 렌더러 단위 자산 캐시(`assetBlobCache`)로 `speech/atlas.bin` 등을 중복 다운로드하지 않는다. | Done |
| FR-WEB-KIOSK-NVA.4 | 키오스크 시연판 기본 목소리(`KIOSK_DEMO_TTS_VOICE`)는 현재 운영 게이트웨이가 받는 `"ko-KR-Neural2-A"`(`ttsProvider: "nextain"`, 설정 표시 `"기본 여성(Neural2)"`)로 두고, 저장값이 `"naia-voice:tpl-jina"`여도 키오스크 판에서는 `KIOSK_DEMO_TTS_VOICE`(`"ko-KR-Neural2-A"`)로 정규화한다. 지나 고유 목소리(`"naia-voice:tpl-jina"`)는 운영 게이트웨이에 등록된 뒤 `config-seed.ts`의 `KIOSK_DEMO_TTS_VOICE` 상수 한 곳만 바꿔 켠다(`synthNextain`의 `audio/wav` 바이너리 응답·JSON 응답 처리는 그대로 유지). 일반 웹판(`!isKioskDemo()`)은 그대로 유지한다. | Done |

## 키오스크 시연판 대표님 휴대폰 지적 4건 및 조정자 검수 수정 (2026-11-07)

| ID | 요구사항 | 상태 |
|---|---|---|
| FR-WEB-KIOSK-MOBILE.1 | 멈춤 화면(`KioskDemoGate.tsx`) 문구에서 `"부스 직원에게 말씀해 주세요."`를 제거하고 혼자 보는 방문자 기준으로 `"오늘 준비한 시연 사용량을 다 썼어요."`·`"잠시 뒤 다시 들어와 주세요."`를 표시한다. | Done |
| FR-WEB-KIOSK-MOBILE.2 | 휴대폰 세로(`390x844`, `412x915`)에서 대화 머리(`.chat-header`, `.kiosk-local-answer-toggle`, `.kiosk-chat-reset`)와 동작 단추 줄(`.nva-gesture-actions`)의 글자·여백을 줄이고 한 줄(`flex-wrap: nowrap`)로 배치해 대화 글을 덜 가리게 한다. | Done |
| FR-WEB-KIOSK-MOBILE.3 | 휴대폰 세로(`390x844`, `412x915`)에서 지나 아바타의 얼굴과 어깨가 화면 위쪽 안에 잘리지 않고 들어오도록 아바타 위치·크기를 맞추며(`1280x800` 데스크톱 배치는 그대로 유지), 모바일 입장 시 탐색기(`workspace`)가 아바타를 덮지 않게 한다. | Done |
| FR-WEB-KIOSK-MOBILE.4 | 휴대폰 세로에서 대화 시트 손잡이(`.web-mobile-sheet-handle`)를 끌어 올리거나 내려도 아바타 레이어(`.avatar-canvas-layer`)와 캔버스는 제자리에 고정되고 시트가 아바타 위를 덮는 방식으로 동작한다. | Done |
| FR-WEB-KIOSK-MOBILE.5 | 멈춤 화면(`unavailable`)은 `/v1/profile/balance` 잔액 조회로 크레딧이 `0` 이하임이 확인될 때만 띄운다(`verifyKioskDemoWebAuth`는 조회 실패 시 1회 재시도 후 `"lookup-failed"` 반환). 잔액 조회 실패나 크레딧이 남아 있을 때 발생한 대화·음성 오류(402 문자열 포함 오류 등)는 멈춤 화면으로 전환하지 않고 대화를 1회 자동 재시도한 뒤 여전히 실패하면 대화 칸에 `"잠시 문제가 있어요, 다시 말해 주세요."`만 표시한다. | Done |
| FR-WEB-KIOSK-MOBILE.6 | 슬라이드 발표 중간 질문(`presenting` 또는 `answering` 상태)은 정해진 낱말 맞추기(`answerKioskSlideQuestion`) 대신 현재 장의 본문 요점(`bullets`)·발표문(`script`)·단일 원고 경로(`knowledge/${slide.source}`)·규칙을 `buildKioskSlideQuestionPrompt`로 모델 입력(`environmentSegments` 및 워커 시스템 프롬프트 `buildKioskSystemPromptFromSnapshot`)에 넣어 답하게 하며, 발표 진행·질문 답변 중일 때만 일반 지식 검색 도구를 비활성화·차단하고 그 턴 메시지의 `evidenceFiles`에 해당 장 원고 파일 하나(`knowledge/${slide.source}`)를 저장한다. 반대로 슬라이드 창만 열려 있고 발표가 끝났거나(`completed`) 멈춤(`paused`)·대기(`ready`) 상태이면 지금 장 원고를 참고(`buildKioskSlideReferencePrompt`, `restrictToSlide: false`)로 넣되 지식 검색(`skill_knowledge_search`·`skill_knowledge_ask`)은 켠다. WebGPU 미지원 안내 상자(`.kiosk-local-answer-notice`)는 대화 첫 줄을 덮지 않도록 고정 줄(`flex-shrink: 0`)과 닫기 단추로 배치하고, 도구 완료 표시는 `✓ 자료 찾음`(`tool-success`), 탐색기 `AGENTS.md`의 `**지나 (Jina)**`는 별표 노출 없이 굵게 렌더링하며, 근거 칩 줄(`.chat-kiosk-evidence`)과 아래 동작 단추 줄(`.nva-gesture-actions`) 사이 간격을 띄운다. 휴대폰 설정 창에서는 위 탭 줄(`.settings-tab-bar`)을 상단에 고정(`position: sticky; min-height: 46px; overflow-y: hidden`)해 페르소나 탭에서도 사라지거나 글자 위가 잘리지 않게 하고 오른쪽 닫기(`✕`) 단추와 겹치지 않게 여백을 두며, 아래 적용 단추(`.settings-actions`)는 내용 위에 떠서 덮지 않고 본문 아래 자기 자리에 배치한다. | Done |

## 0.2.6 B2C 캐릭터 카드·NVA 테마 (#792 #714 #743 #760)

- FR-B2C-026.1 (Done — 초기 slice, native 출시 수용은 후속): #792의 v2/v3 PNG/JSON 해석기·프롬프트 조립기와 단위 시험을 재사용한다. ccv3 우선, 파일/본문/이미지 상한, 손상 거절, 외부 자산 미실행.
- FR-B2C-026.2 (Done — 초기 slice, native 출시 수용은 후속): 설정 페르소나에서 파일 선택 → 이름·첫 인사 미리보기 → 명시 적용. 페르소나·이름을 저장하고 첫 인사/예시를 프롬프트에 포함한다. 기존 모델/자격은 보존한다.
- FR-B2C-026.3 (Done — 초기 slice, native 출시 수용은 후속): NVA 테마는 기존 설치 NVA 식별자·음성·배경 묶음이다. 현재 선택을 이름 붙여 저장(최대 30개)하고 저장한 테마를 선택하면 설정의 기존 필드로 즉시 반영한다. 테마 목록은 uiPreferences.b2cNvaThemes에 보관한다. 카드 PNG는 NVA로 변환하지 않는다.
- NFR-B2C-026.1 (Done — 초기 slice, native 출시 수용은 후속): 읽는 중 중복 입력 방지, 실패 시 이전 설정 보존·파일 재선택, alert/status·label·360px 폭. 카드 본문과 파일명은 로그에 넣지 않는다.
- NFR-B2C-026.2 (Done — 초기 slice, native 출시 수용은 후속): 비활성 C conform 대신 TypeScript 편집에 기존 파일 계약 검사기를 fail-closed 실행해 미계약 core 코드를 live 차단한다.

설계·현황 근거: [0.2.6 B2C 설계](progress/026-b2c-charcard-nva.md).

### FR-B2C-026-R2 — 카드 라이브러리 (Done — 브라우저·core slice, native 수용 별도)

- 원본 PNG·JSON 바이트와 해석 JSON(확장 필드 포함)을 workspace UI 설정에 최대 30장/총 2MB로 저장·재검증·복원·내보내기 한다.
- 카드별 themeId 연결, 테마 이름/현재 설정으로 수정, 삭제 시 연결 해제를 제공한다.
- 카드 적용은 새 session을 만들고 첫 인사를 assistant turn으로 삽입한다. 이전 대화는 변경하지 않는다.
- 카드별 provider/음성 파이프라인을 만들지 않고 공용 모델/음성 설정을 사용한다. 로컬 모델 선택을 클라우드로 자동 변경하지 않는다.
- P04: Vitest + 실제 셸 Playwright 상태 매트릭스·화면 갈무리와 격리 로컬 Agent 생성 증거. Native 영상/음성 수용은 11/6~11/7 별도.


P04/P05 증거: `docs/progress/026-b2c-charcard-nva.md` 2회차 절. Shell2645/21skip, Playwright1100/360px2/2, 실제 로컬 qwen2.5:0.5b 생성 및 연결 실패 시 클라우드 fallback0, core/Shell/BGM/Agent 전체 타입검사와 production build/entry budget 통과. 저장 시점의 greeting을 보관하며, 사용자 이름 등 카드 매크로 설정을 바꾸면 카드를 다시 적용한다. native Tauri·NVA decode·실 발화·복원된 설치 앱 history 태그는 이 Done의 수용 범위에 포함하지 않는다.

### FR-B2C-026-R3 — 첫 인사·테마 재생 검증 (Done — 브라우저·헤드리스 slice, native 수용 별도)

명시적 새 카드 대화 첫 인사는 기존 sentence-pipeline과 선택된 음성 설정을 사용한다. uiPreferences.b2cGreetingAutoplay=false 및 전역 ttsEnabled=false를 존중한다. 비동기 준비 중 취소·대화 교체에 안전해야 한다. 테마는 manifest와 영상·배경 decode 성공 뒤 저장하며 실패 시 이전 설정을 유지한다. 360px 최초 화면에서 설정 접근이 가능해야 한다. 브라우저 검증과 Windows/native 수용은 구분한다.


## FR-B2C-026-R4 — 설치 앱 통합 수용

- 설치 앱 context는 활성 소유 iframe에서만 받으며 native 활성 카드와 중복해 모델에 보내지 않는다. 앱 모델/음성은 기존 공용 경로와 로컬 provider 선택을 유지한다.
- 앱 busy/등록 실패/전송 실패/낭독 실패는 현재 로케일의 안내와 재시도 행동을 사용한다. 원시 예외는 로그에만 남긴다. 프로토콜 오류 코드는 호환성을 유지한다.
- Agent transcript의 유효한 appName(공백 제거 후1~200자)을 셸 재시작 복원에서 보존하고 일반 모델 history에 섞지 않는다. 태그가 없는 구형 transcript의 앱 소유권을 추측하지 않는다. 지정 Agent의 appName 저장/wire 지원 부재는 별도 미충족 요구사항으로 기록한다.
- 상태: 셸 locale 오류 안내·유효 appName reader 보강은 Done(P04 집중44/전체2663 통과). #792 로컬 production 묶음 브라우저 통합은 검증됨. appName Agent 디스크 보존은 FAIL, 실제 #811 상품·native/서명 설치판 전체 수용은 Pending. P04·P05 세부 판정은 docs/progress/026-b2c-charcard-nva.md 4회차 증거를 따른다.


## FR-B2C-026-R5 — 오프라인 상품 인수 검사 (Done — 도구 slice, 실제 상품 인수 별도)

- 로컬 입력 JSON에 앱 ID·버전·예상 권한·ZIP·선택적 Store 영수증과 파일별 라이선스 증빙을 선언한다. 상대 경로는 입력 파일 기준이다. 네트워크 요청·설치·자산 실행·압축 해제·서명 생성은 하지 않는다.
- Store와 같은 50MiB ZIP/200MiB 확장/4096 entry 상한을 적용하고, 위험 경로·중복·심볼릭 링크·손상 파일을 거절한다. 모든 파일의 실제 바이트 hash와 app.json ID·버전·권한을 기록·대조한다.
- Store 영수증의 app_id·sha256·ed25519 서명(해시 문자열이 아닌 digest 바이트)을 검사한다. CLI 신뢰 키는 Rust app.rs의 배포 공개 키에서 읽는다. 임의 키로 CLI 성공을 만들 수 없다. 빌드 시 키 override를 쓰는 설치판은 별도 native 검증 대상이다.
- 라이선스 증빙은 비어 있지 않은 로컬 파일·고정 hash·개별 ZIP 파일 목록으로 연결한다. 누락·변조·알 수 없는 파일을 차단한다. 이는 증빙 연결 확인이며 권리의 법적 유효성·Store entitlement·native 재생·공개 승인 판정이 아니다.
- 실패 시에도 가능한 inventory와 구조화된 차단 사유를 JSON stdout으로 출력하고 exit 1, 모든 오프라인 검사 통과 시 exit 0. 결과에는 설치·기기·권리 수용 미실행을 명시한다.
- 전체 Shell 타입 검사에서 발견한 기존 R4 오류 fixture의 미등록 PROVIDER_ERROR 코드는 실제 wire의 PROVIDER_NETWORK로 정렬하고 같은 원시 예외 차단 계약을 재시험한다. 제품 UI 동작은 변경하지 않는다.

P04/P05: 인수 도구12/12·실제 r4 unsigned ZIP의 파일9개 hash 일치/서명·권리 누락 차단, Shell 집중30/30·전체2663 통과/21 제외, core/Shell 전체/BGM/격리 pinned Agent 타입 검사 통과. 실제 signed 상품·권리/entitlement·기기 수용은 Pending. 근거: docs/progress/026-b2c-charcard-nva.md 5회차.

## FR-B2C-026-R6 — 오프라인 미디어 증거 (P01–P03)
서버 도구는 로컬 파일 hash·ffprobe 코덱·전체 decode와 첫 프레임 alpha 범위를 검사한다. alpha·stacked·opaque를 명시하며 stacked는 짝수 높이 및 하단 mask 밝기 범위를 확인한다. 실패 기대 입력은 디코드 실패 및 설정 전후 바이트 동일 증거를 모두 요구한다. 미디어 성공만으로 WebView 합성·청취·native rollback을 주장하지 않는다. appName proto 완료 커밋 전 pin 유지, Rust 전달 변경은 초안으로 준비한다. 상태: 오프라인 도구 Done, appName 서버 전달 구현, native 통합 Pending.

FR-B2C-026-R6 확장: Agentecb879b 완료 계약 기준 appName을 ChatArea→legacy/new-core→Rust ChatRequest/Message로 조건부 전달한다. 일반 요청에는 필드를 만들지 않고 활성 앱 이름만 사용한다. exact pin/CI/README/marker를 함께 갱신한다. P04는 wire capture·ChatArea/Playwright·Rust mapping test·실 Agent writer 재시작, native는 Pending.

FR-B2C-026-R6 P05: **오프라인 미디어 판정 도구 Done / appName 셸 전달·짝 pin 서버 slice 구현 / native 통합 수용 Pending**. P04 증거는 B2C ledger6회차와 실행 폴더 result.md. Rust unit test 미실행·packaged native 미검증 때문에 appName 제품 전체 Done으로 쓰지 않는다.

## FR-B2C-026-R7 — 판 정렬·서버 회귀·AX 승인 초안
P01/P02: UC-B2C-026-R7. Shell 배포 metadata(package.json, tauri.conf.json, Cargo.toml, Cargo.lock의 naia-shell)는 0.2.6으로 일치해야 한다. workspace 자체 판도 0.2.6으로 정렬하되 제3자 의존성 및 과거 release 문서는 바꾸지 않는다. 태그/원격push/게시 없음.
AX draft는 Agentecb879b makeAxHostControlLane의 displayed/beginInput/submit/invalidate/dispose를 주입 port로 받는다. 표시 ACK 전/표시 전 입력/재전송/늦은 응답을 거절하고 취소·scope 변경·종료에서 입력과 화면을 폐기한다. 인증 evidence는 host가 검증하며 DOM isTrusted나 JSON origin으로 인증하지 않는다. 입력/코드/preview를 로그·localStorage·chat·기억에 쓰지 않는다. 일반 승인창의 always grant는 재사용하지 않는다.
상태: 서버 metadata/adapter 초안 slice Done(P01~P05). 단위·브라우저·실 Agent 메모리 내 계약·전체 타입 검사 증거는 docs/progress/026-b2c-charcard-nva.md 7회차 및 실행 폴더 tmp/r7-*.log. native AX RPC는 계약 미제공으로 Pending.

R7 UI 수용 보강: Agentecb879b 대화 승인은 한국어 고정 응답만 지원하므로 영문 화면에서도 승인 입력 ‘보내’를 명시한다. 미인증 입력은 alert+재입력/취소, 거절은 새 요청 안내, 성공은 응답 전달로만 표시한다(실행 성공으로 쓰지 않음).

## FR-B2C-026-R8 — 4060 키보드·입력·중복·빈 이름 (P03)
- 설정 활성화 시 초점을 설정 내부로 옮기고 Tab/역Tab을 내부에서 순환, Esc는 닫고 진입 단추 복원. 비활성 keepAlive 앱은 inert/aria-hidden.
- 360px에서 입력칸 min-width와 도구 배치를 조정해 보내기 단추를 보장한다.
- 카드 적용 준비 중 전송은 입력칸을 유지한다. 첫 인사 비동기 준비가 이후 사용자 턴을 지우거나 낭독을 시작하지 않는다.
- 동일 source bytes(내용 해시 동일)는 파일명과 무관하게 기존 카드 ID 한 장으로 합친다. 한도 판정은 병합 후, 원본 보존·실패 rollback 유지.
- 빈/공백 사용자 이름은 선두 느낌표 없이 로케일별 정상 문장을 표시한다.
상태: Done (서버 slice). P04: Shell 전체2678 통과/21skip, 집중51 통과/1skip, 실 Chromium1100/360px 회귀. native/서명 수용은 Pending이며 설치판 기기 재검증과 구분한다.

## FR-B2C-026-R9 — Agent 메모 경로 수정 짝 (P03)
manifest·build.rs exact pin·installer/self-trust CI·README·진행 문서·초안 marker는 Agent ecb879b080aa7e9bff7402687478dc16bdc6c49f로 일치해야 한다. proto/memory pin은 실제 계약이 같으면 유지한다. 짝 검사·관련 시험·셸 전체 시험으로 검증한다. 상태: Done (P04/P05 서버 짝 갱신). 짝/wire 17·준비/플랫폼 77·새 Agent memo 15 및 appName 23·AX 정책 99 통과, 셸 전체 2678통과/21제외/실패0. 타입 core/Shell/BGM/새 Agent 및 compile integrity 통과. 증거: 실행 폴더 tmp/r9-*.log, 진행 ledger 9회차. installer/native 수용 Pending.

### FR-B2C-026-R10 — 복원 요청 수명과 승인 host 장애

P03: ADK 복원은 시작 시 binding 세대와 요청 순서를 캡처하고 현재 세대·최신 요청에만 캐시를 쓴다. binding 변경/해제는 이전 복원을 폐기한다. 읽기 실패는 기존 캐시를 보존한다. AX host ACK/capture/submit 예외는 승인 실패로 소비하며 입력을 다른 경로로 보내지 않는다. 실제 연결은 Agent의 host-only 객체 capability와 인증 provenance를 지켜야 한다. 공용 chat RPC로 대체하지 않는다.
P04/P05: 서버 복원 수명·host 장애 보강 Done. 집중88/88, 실제 paired Agent broker 연결8/8, AX browser4/4·카드1100px/360px 통과(360px 최초60초 제한 실패 후120초 분리 재실행50.5초 통과), Shell 전체 타입·compile integrity 통과. 실제 앱 AX 활성화·native 저장은 trusted backend composition/인증 transport 및 실기 환경이 없어 Pending. 전체 회귀 결과는 progress ledger에 기록한다.

## FR-B2C-026-R11 — 좁은 창과 준비 중 입력
CSS viewport 274px에서 입력·보내기 경계가 화면 안에 있어야 한다. 카드/첫 인사 준비는 접근 가능한 상태 안내로 표시하고 준비 뒤 사용자가 Enter/보내기를 다시 누르게 안내한다. 입력을 자동 전송하지 않으며 초안을 보존한다. P01/P02: UC-B2C-026-R11. P04: Shell 전체 2688통과/21제외, Playwright 274/360/1100px 3/3, 컴포넌트 집중 23/23 및 core/Shell 타입·compile integrity 통과. P05: Done (서버 수정); 새판 Windows WebView2/native 수용은 기기 확인 목록에 남긴다.

## FR-B2C-026-R12 — 분리 실행과 불필요한 쓰기 금지
분리 실행은 다른 ADK 를 절대 열지 않는다. NAIA_HOME/adk-path가 네이티브와 웹뷰 시작 경로의 정본이며 사용자 홈 .naia나 localStorage의 경로/설정을 대체 정본으로 사용하지 않는다. 빈 포인터는 설정 화면으로, 읽기 실패는 시작 중단으로 처리한다. 내용이 같은 config.json, ui-config.json, slots-manifest.json은 시작 때 다시 쓰지 않는다(JSON 키 순서/공백 차이 포함). CLI 탐지 결과가 같으면 부팅 시각만으로 설정을 갱신하지 않는다. 슬롯 manifest의 builtAt은 실제 내용 변경 시에만 갱신한다. 최초 누락 설정의 초기화와 실제 사용자 변경은 저장한다. P01/P02: UC-B2C-026-R12. 상태: Done(서버 수정; Windows/macOS paired installer 인수 별도).

## FR-B2C-026-R13 — 일반 첫 실행 Agent 복원

상태: Done. #792 P01~P05. 비어 있지 않은 NAIA_HOME 분리 실행에서만 포인터 부재로 Agent를 보류한다. 일반 첫 실행은 기존 Agent 부팅/기본 ADK 선택 흐름을 유지한다. 분리 홈의 타 ADK 자동 진입 차단과 동일 설정 무쓰기 안전은 보존한다. 설치 smoke 판정의 handshake/BGM/번들 Node 조건은 완화하지 않는다.

## FR-B2C-026-R14 — dev installer 선택 (#792)
P03: dispatch instance는 prod(기본)/dev choice. push는 prod. dev 빌드는 VITE_NAIA_USE_DEV_GATEWAY=1, VITE_NAIA_WEB_BASE_URL=https://dev.naia.land, VITE_NAIA_DEV_GATEWAY_URL=https://api-dev.naia.land를 고정한다. prod는 기존 운영 URL을 명시하여 로컬 env 유입을 막는다. Naia-dev 설치 이름/창 제목과 dev artifact suffix를 사용하고 기존 창 옵션을 보존한다. Windows smoke/제거 및 macOS Universal 경로는 선택된 이름을 따른다. 전체 데이터 격리는 별도 범위이며 동시 운영판 사용은 인수 전 금지 권고. 상태: Done(서버 빌드 선택 slice). P04: instance/설치 집중81개 및 Shell 전체2701pass/21skip, dev production build/budget, 타입/추적/YAML 검사 통과. P05: 실 installer·4060 dev 계정·공존 격리는 별도 Pending.

## FR-B2C-026-R15 — Linux 설치 안정성 (#792)
- FR-B2C-026-R15.1 Done: AppImage bundleMediaFramework 활성화, Ubuntu base/good 플러그인과 scanner, GST_PLUGIN_(SYSTEM_)PATH_1_0 및 scanner hook 검사.
- FR-B2C-026-R15.2 Done: NVA 재생 오류·시작 무응답은 유한 시간 뒤 정지 그림으로 전환하고 입력을 보존. 깨진 영상을 재시도하거나 src 제거/load로 동기 teardown 하지 않는다.
- FR-B2C-026-R15.3 Done: Linux 설치 빌드 자식 환경의 LD_LIBRARY_PATH에 검증된 Vosk resources 경로를 추가하고 기존 경로 보존. dev/prod 동일 적용. 실제 ELF 및 linuxdeploy 전후 검증.

## FR-B2C-026-R16 (#792)
- .1: 단일 대화 모델의 숨은 선택기는 설정 동기화 후에도 그 모델을 적용한다. 목록 요청은 이전 공급자/호스트 응답을 무시한다.
- .2: 영상 디코더 실패에 error code/message, ready/network state, 시간/버퍼/크기와 URL 방식(실 경로 제외)을 기록한다. r15 정지 그림과 무 teardown 방어를 유지한다.
상태: Done (단일 모델 저장 수정·진단 로그). 실 Linux GPU 부하 원인 미확정; 네이티브 설치 인수는 별도.


### FR-B2C-026-R17 — 대화 사이 기억 (#792)
상태: Done (P01–P05, R17 자동 인수; 준 3090 설치 실기는 별도)
- 보이는 작은 LLM 값과 저장값 일치. 빈 값/접속 실패는 메인 모델로 대체하고 설정에 표시.
- 최근 대화도 사실 추출 대상이어야 하며 5분 대기로 첫 세션 기억이 누락되지 않는다. 요청 권한 경계와 영속 저장·재시도 유지.
- 임베딩 없음은 숨기지 않고 키워드 기반 회상 및 기존 로컬 임베딩 주소 설정을 제공.
- 기억 목록에서 정리 대기 n건과 최신 사실을 조회.
- Linux .deb는 libsecret-tools에 의존하며 AppImage는 실행 전 확인. 저장 실패는 쉬운 말로 표시.
- 가짜 LLM·임베딩으로 A→사실→종료→B 자동 회귀, 셸 전체 시험 수와 실기 제한 기록.

R17 구현 상세: 매 턴 정리 force=true로 5분 제한을 건너뛰고 사실까지 flush한다. 임베딩 없는 회상은 같은 workspace의 활성 최근 사실 50개에서 낱말 일치 최대 3개를 사용한다. 로컬 주소는 추가 전송 승인 대기 없이 처리하되 외부/알 수 없는 주소의 기존 승인을 유지한다. 임베딩 서버의 모델 버전·벡터 크기를 설정으로 전달하고 버전 미입력은 낱말 검색과 화면 안내로 대체한다. 실 프로세스 gRPC A→사실 JSON→SIGTERM→새 프로세스 B는 가짜 LLM·임베딩으로 두 경우 통과.

R17 exact Agent pin: `c34410479779a8d290eaf819ac18674764103849` (R9의 ecb879b 이력보다 우선). proto SHA는 유지하고 memory는 아래의 R17 exact pin으로 올린다. 로컬 메인 사실 추출의 저장 제한은 30초다.

R17 memory exact pin은 `ab1f8002d31bffacf4779760eda727cc57a658a8` / 0.1.4로 올린다. e8cbd6f에서 fetch 주입·유한 재시도·요약 실패 전달만 추가한다. 실제 고정 소스에서 Agent의 생성자 훅과 요청별 ALS 문맥이 연결됨을 확인했고 memory 인증/삭제69개·Agent 관련290개가 통과했다.

### FR-B2C-026-R18 — 정확한 기억 짝 및 슬라이드 병합 (#792 P01–P05)
상태: Done (자동 통합 검증; 준 3090 설치판·실 모델 품질은 별도). Agent bfa2aa956fc356b50f853c03316faf1b773d0f9e / Memory ab1f8002d31bffacf4779760eda727cc57a658a8을 manifest·Rust·installer/self-trust CI·README에서 동일하게 고정한다. R17 설정/기억/키링 수정과 중간 Agent 네 커밋의 동작을 보존한다. Slides 123590725a의 전체 조상을 병합하며 발표 상태에 따른 이동·확대·crop을 다시 도입하지 않는다. 수동 제스처는 발화에 양보하고 정렬 계획 없이 입 루프를 재생하지 않는다. 설치 앱 취소와 Slides 준비 세대는 서로 침범하지 않는다. P04 증거는 r18 전체 Agent/Shell/Rust·짝 계약·브라우저 로그와 실행 result.md에 기록한다.

## 기능 요구사항 (FR) — 0.2.6 방송 바로 송출 (OBS 없이, 2026-11-06)

| ID | 요구사항 | 출처 시나리오 | 검증(P02) | 상태 |
|---|---|---|---|---|
| **FR-BROADCAST-STREAM.1** | Tauri `bundle.externalBin`(`binaries/ffmpeg`)으로 정적 ffmpeg 곁프로그램을 구성하고, Rust 실행 경로 해석은 `앱 옆 곁프로그램 → NAIA_FFMPEG_PATH → PATH` 순서를 따른다. `slides_recording_start`도 동일한 해석 함수를 사용한다. | UC-BROADCAST-STREAM-026 | `packages/shell/src-tauri/src/broadcast.rs`, `packages/shell/src/lib/__tests__/broadcast.test.ts` | Done |
| **FR-BROADCAST-STREAM.2** | `broadcast_start`, `broadcast_stop`, `broadcast_status`, `broadcast_push_audio` Tauri 명령을 제공한다. 영상은 `h264_nvenc` 우선·`libx264 -preset veryfast` 폴백, `1080p30`(설정으로 `720p30`), 플랫폼별 키프레임 간격(유튜브·트위치·숲 2초 `-g 60`, 치지직 1초 `-g 30`)과 기본 비트레이트(유튜브·트위치·숲 `6M`, 치지직 `8M`), 소리는 stdin PCM(`s16le` 48kHz 스테레오) → `AAC 160k 48kHz 스테레오`로 인코딩해 RTMP(S)로 송출한다. 방송 키는 어떤 로그·출력에도 남기지 않고 인자 기록 시 `***`로 가린다. ffmpeg 비정상 종료 시 상태를 `disconnected`(끊김)로 바꾸고 화면에 알리며 10초 간격으로 최대 3회 자동 재시작한다. | UC-BROADCAST-STREAM-026 | `packages/shell/src-tauri/src/broadcast.rs` | Done |
| **FR-BROADCAST-STREAM.3** | 화면 캡처 및 송출 원천은 교체 가능한 `ScreenCaptureSource` trait으로 분리한다. 윈도우는 `ffmpeg` + `gdigrab`(`title=Naia`, `-draw_mouse 0`)을 사용하고, 리눅스(웨이랜드)는 XDG Desktop Portal `org.freedesktop.portal.ScreenCast` 창 하나(`types=2`, `persist_mode=2`, 앱 설정 `broadcastRestoreToken`에 복원 토큰 저장·재사용으로 허용은 처음 1회만)에서 받은 PipeWire `fd`와 `node_id`를 GStreamer 파이프라인(`pipewiresrc fd=… path=…` + `pulsesrc device=naia-broadcast-mix.monitor` → `nvh264enc`(없으면 `x264enc`) + `avenc_aac`(없으면 `voaacenc`) → `flvmux` → `rtmp2sink`, 방송 키 `***` 마스킹)으로 송출한다. | UC-BROADCAST-STREAM-026 | `packages/shell/src-tauri/src/broadcast.rs` | Done |
| **FR-BROADCAST-STREAM.4** | 리눅스에서는 방송 시작 시 PipeWire 가상 싱크 `naia-broadcast-mix`(`support.null-audio-sink`)를 생성하고, 나이아 앱 프로세스 트리(셸 및 자식 `WebKitWebProcess`)의 `Stream/Output/Audio` 노드 출력 포트를 기존 스피커 연결은 유지한 채 2초마다 찾아 `naia-broadcast-mix` 입력 포트에 잇고 `naia-broadcast-mix.monitor`를 송출 오디오 입력으로 읽으며, 방송 종료 시 연결과 가상 싱크를 제거한다. 프런트엔드 공유 `AudioContext` + `AudioWorklet`(48kHz 스테레오 PCM → Rust stdin) 브리지는 대체 길로 유지한다. 방송 중 유튜브 반주는 막지 않으며, 유튜브 곡을 고르면 `"저작권 곡이면 방송이 멈출 수 있어요"` 한 줄 알림만 표시한다. 마이크·시스템 전체 소리는 섞지 않는다. | UC-BROADCAST-STREAM-026 | `packages/shell/src-tauri/src/broadcast.rs`, `packages/shell/src/lib/__tests__/broadcast.test.ts` | Done |
| **FR-BROADCAST-STREAM.5** | 설정 화면에 `방송` 절(플랫폼 선택, 서버 주소, 해상도, 비밀 저장소 기반 방송 키 마스킹 입력)을 두고, `AiControlBar`에 방송 켜기·끄기 단추(방송 중 빨간 점 + 경과 시간, 끊김 상태 표시, 키 미설정 시 비활성)를 제공한다. | UC-BROADCAST-STREAM-026 | `packages/shell/src/lib/__tests__/broadcast.test.ts` | Done |
| **FR-BROADCAST-STREAM.6** | 방송 종료 시 `<ADK>/data-private/broadcast/log.jsonl` 에 `{start, end, minutes, answers, credits_used, brain: "local"\|"gateway"\|"both", platform, encoder, drops}` JSON 한 줄을 추가한다. | UC-BROADCAST-STREAM-026 | `packages/shell/src-tauri/src/broadcast.rs`, `packages/shell/src/lib/__tests__/broadcast.test.ts` | Done |

## FR-NVA-BROADCAST-HOTFIX — 방송 시험 이미지 제거 (#451 후속)

- 이전 클립의 시작 감시는 interrupt 및 모든 클립 전환 때 취소하고 늦은 play 결과를 무시한다. 현재 클립의 실제 8초 실패 감시는 유지한다.
- VideoAvatarCanvas와 ResilientVideo는 오류 시 이미지를 표시하지 않는다. 시험 캡처 Naia.webp를 삭제하고 생성 도구도 이 자산을 사용하지 않는다.
- 시험용 Naia Skin Head/With Hair 프리셋과 선택 시험을 제거하며 정상 네 VRM은 유지한다. 이전 FR-V017.22의 두 프리셋 제공 요구는 이 hotfix로 폐기한다.
- 상태: Done. P04: 관련 Vitest 35/35 (RED에서 interrupt/전환 두 timeout 재현 후 GREEN), Shell·core·sidecar typecheck, Playwright 온보딩 3/3 및 투명 오류·반응형 2/2. 실제 3090 방송 운영 수용은 수행하지 않았다.

### FR-NVA-BROADCAST-HOTFIX / FR-B2C-026-R15 — browser regression follow-up (#451, #855, P01–P05)

- Keep the Linux large-WebM MediaSource workaround specific to WebKitGTK; Linux Chromium retains its Blob decoder for authored clips with timestamps rejected by MSE.
- Browser fixtures restore the native workspace pointer, provide WebM bytes for WebM paths, assert transparent media errors, wait for rendered Markdown before layout measurement, and match the selected Slides locale.
- Done: regression paths are the avatar grid #448, startup latency, character theme 360/1100px, Korean keep-all, Linux media failure 360/1100px, and installed Slides video. Validation evidence is recorded with the fix commit.
## 웹 키오스크 7판 둘째 묶음(fix7b) — 대표님 6판 실주소 지적 나머지 (2026-11-08)

| ID | 요구사항 | 출처 시나리오 | 검증(P02) | 상태 |
|---|---|---|---|---|
| **FR-WEB-KIOSK-FIX7B.1** | 화면 방향 자동 판단과 별도로 사용자가 가로 배치(`landscape`)·세로 배치(`portrait`)를 직접 바꾸는 아이콘 단추(`data-testid="layout-orientation-toggle"`, `title`·`aria-label` 제공)를 두고 선택 상태를 `uiPreferences.layoutOrientation`(`localStorage["naia-layout-orientation"]`)에 기억한다. 휴대폰 세로(`412x915`)에서 가로 배치를 고르면 가로 배치로 그리고, 가로 화면(`915x412`, `1440x900`)에서 세로 배치를 고르면 세로 배치로 그린다. | UC-WEB-KIOSK-FIX7B | `packages/shell/src/components/__tests__/AiControlBar.test.tsx`, `packages/shell/src/components/__tests__/AppMainContent.test.tsx` | Done |
| **FR-WEB-KIOSK-FIX7B.2** | 대화창 위 줄(`.chat-header` 안 `AiControlBar`)의 `"AI"`, `"TTS"`, `"방송"` 글자 단추를 아이콘 단추로 바꾸고, 켜짐·꺼짐이 아이콘 색·모양으로 구분되게 하며 `title`·`aria-label`로 접근성 이름을 유지한다. 휴대폰 폭(`412px`)에서 대화 머리 줄이 한 줄에 들어가야 한다. | UC-WEB-KIOSK-FIX7B | `packages/shell/src/components/__tests__/AiControlBar.test.tsx` | Done |
| **FR-WEB-KIOSK-FIX7B.3** | 아바타 영역 오른쪽 아래 구석의 작은 단추들을 아바타 아이콘 단추(`data-testid="avatar-controls-toggle"`) 하나로 묶고, 누르면 확대(`+`)·축소(`−`)·이동(`✥`, VRM일 때 회전 `⊕` 포함)·위치 초기화(`⌂`) 및 배치 전환 단추가 펼쳐지거나 접히게 정리한다. | UC-WEB-KIOSK-FIX7B | `packages/shell/src/components/__tests__/AppMainContent.test.tsx`, `packages/shell/src/components/__tests__/AiControlBar.test.tsx` | Done |
| **FR-WEB-KIOSK-FIX7B.4** | 가로 배치일 때 처음 아바타 영역 비율을 줄여 대화창이 주가 되도록 초기 대화창 높이 비율(`KIOSK_SHELL_CHAT_HEIGHT_RATIO = 0.76`)을 높이고 `KioskDemoGate.css`의 고정 `500px !important` 높이 강제를 제거하며, 사용자가 조절한 대화창 높이·비율과 가로 폭을 기억한다. | UC-WEB-KIOSK-FIX7B | `packages/shell/src/lib/__tests__/kiosk-demo.test.ts`, `packages/shell/src/components/__tests__/AppMainContent.test.tsx` | Done |
| **FR-WEB-KIOSK-FIX7B.5** | 웹 시연판(`isKioskDemo()`)에서는 데스크톱 전용 프로젝트 선택 패널(`projects` 앱, `"naia-adk 프로젝트를 읽지 못했습니다"`)을 등록·표시하지 않고, 데스크톱(`1440x900`)과 휴대폰 가로(`915x412`) 모두에서 대화창이 화면 밖으로 잘리지 않게 높이와 폭을 화면 크기에 맞춰 제한한다. | UC-WEB-KIOSK-FIX7B | `packages/shell/src/components/__tests__/AppMainContent.test.tsx`, `packages/shell/src/lib/__tests__/kiosk-demo.test.ts` | Done |
| **FR-WEB-KIOSK-FIX7B.6** | `webgpu-card-persona-roles-20261108.md` 3절 결정에 따라 `AGENTS.md`·페르소나·캐릭터 카드의 역할을 분리한다: (1) `KIOSK_AGENTS_MD`에서 1절 `"지나가 누구인가"` 정체성을 빼고 `"지금 캐릭터는 페르소나 설정(캐릭터 카드)을 따른다."` 한 줄만 두며 일하는 규칙·근거 규칙·도구는 그대로 둔다. (2) `KIOSK_PERSONA_MD`(`persona/jina.md`)와 `config-seed.ts`의 지나 페르소나 기본값을 **지나 캐릭터 카드 한 장**(`chara_card_v2` JSON: `name: "지나"`, `description`, `personality`, `scenario`, `first_mes` = 시연판 첫 인사, `mes_example`)으로 옮겨 시연판 첫 실행 때 카드 라이브러리에 들어가 적용된 상태로 시작하게 하고, 지나 정지 그림(`/nva/jina/speech/neutral-head.png`)을 카드 그림으로 연결한다. (3) 지나 카드를 지나 NVA 테마(`nvaModel: "jina"`, 목소리 설정값 그대로, 배경)와 묶어 다른 카드를 적용했다가 지나 카드로 돌아오면 지나 테마로 돌아오게 한다. **웹 시연판 지나 테마 배경**: 지나 시연 테마(`KIOSK_JINA_THEME.backgroundVideo`)는 웹 번들 사무실 배경(`"naia-autumn-office-live.mp4"`, `WEB_DEFAULT_BACKGROUND`)을 쓰고, 웹판(`isWebMode()`)에서 테마나 설정이 가리키는 배경이 웹 자산(`WEB_BACKGROUND_ASSETS`)에 없을 때는 빈 화면이 되지 않도록 콘솔 경고(`Logger.warn`) 한 줄을 출력하고 기본 배경(`WEB_DEFAULT_BACKGROUND`)으로 돌아가게 한다(데스크톱 앱 동작 불변). (4) 설정 > 페르소나 탭에서 적용된 카드의 모든 칸(이름, 소개 `description`, 성격 `personality`, 상황 `scenario`, 첫 인사 `first_mes` 및 `alternate_greetings` 고르기, 예시 대화 `mes_example`, 로어북 항목 목록 `character_book`, 카드 쪽 지시 `system_prompt`·`post_history_instructions`, 만든 사람 `creator`·메모 `creator_notes`·꼬리표 `tags`)을 보이고 고칠 수 있게 하며, 고친 칸은 `"카드에서 바꿈"` 표시를 붙이고 `"카드 원래대로"` 단추로 되돌릴 수 있게 한다. 고친 값은 실제 대화 시스템 프롬프트(`config.persona`)에 반영되며, 카드가 도구 권한·모델·안전 규칙을 바꾸지 못하는 계약은 그대로 유지한다. | UC-WEB-KIOSK-FIX7B | `packages/shell/src/lib/__tests__/character-theme.test.ts`, `packages/shell/src/lib/__tests__/kiosk-demo.test.ts`, `packages/shell/src/components/__tests__/SettingsTab.test.tsx` | Done |
| **FR-WEB-KIOSK-FIX7B.7** | 웹 시연판 빌드(`VITE_NAIA_KIOSK_DEMO=1` / `isKioskDemo()`)에서 방송(`방송`) 기능 단추를 숨기고, 캐릭터 카드 불러오기는 그대로 둔다. 14판(2026-11-13 대표님 "AI참견, 능동발화 버튼 없어졌네 ?", "버튼 4개로 해줘")부터 AI 참견·능동발화 단추는 다시 보이며, 대화창 위 줄은 AI 참견·말하기·능동발화·아바타 마크 네 단추다(방향 토글은 시연판에서 숨김). | UC-WEB-KIOSK-FIX7B | `packages/shell/src/components/__tests__/AiControlBar.test.tsx` | Done |
| **FR-WEB-KIOSK-FIX7B.8** | 실시간 목소리는 나이아 게이트웨이(`/v1/audio/speech`, `synthNextain`)와 브라우저 대체 경로(`speechSynthesis`)만 쓰므로, `packages/shell/src/lib/config-seed.ts`에서 BC250 직결 상수 `KIOSK_DEMO_TTS_HOST`와 `vllmTtsHost: KIOSK_DEMO_TTS_HOST` 시드를 제거한다(`KIOSK_DEMO_TTS_VOICE`는 그대로 유지). 문서와 시험에서도 키오스크 시연판의 BC250 직결 시드 기술을 게이트웨이 경유 기준으로 정리한다. | UC-WEB-KIOSK-FIX7B | `packages/shell/src/lib/__tests__/kiosk-demo.test.ts` | Done |

## 웹 키오스크 7판 셋째 묶음(fix7c) — 매팅 구멍·고화질 캔버스 버퍼·슬라이드 앱 노출 (2026-11-08)

| ID | 요구사항 | 출처 시나리오 | 검증(P02) | 상태 |
|---|---|---|---|---|
| **FR-WEB-KIOSK-FIX7C.1** | `packages/shell/src/lib/avatar/nva-chromakey-gl.ts`(`alpha-repair`)와 `nva-stacked-alpha-gl.ts`에서 어깨·팔·목 바깥 테두리의 검은 줄 제거(색 복원·침식)를 유지하면서, 어두운 머리카락(`luma < 0.22`) 픽셀이 언프리멀티플라이·밝기 치환·침식으로 노란·갈색 배경 점이 되지 않게 보호하고, 대기(`idle.webm`)·발화(`talking-ko.webm`)·동작 클립(`greeting.webm`·`guidance.webm`·`idea.webm`·`happy.webm`)의 정수리 머리카락 및 내부 구멍을 주변 불투명 피사체 색(초록 번짐 제거 후)으로 메운다. 오목한 바깥 배경(귀·턱·포니테일 틈·고양이 귀 사이)은 메우지 않는다. | UC-WEB-KIOSK-FIX7C | `packages/shell/src/lib/avatar/__tests__/prebaked-renderer.test.ts`, `packages/shell/src/lib/avatar/__tests__/nva-stacked-alpha.test.ts`, `fix7c-shots` 캡처 | Done |
| **FR-WEB-KIOSK-FIX7C.2** | `packages/shell/src/components/VideoAvatarCanvas.tsx`에서 `videoTransform`의 CSS `scale(zoom)`을 제거하고, 캔버스 버퍼 크기(`canvas.width`, `canvas.height`)를 `표시 크기 × zoom × min(devicePixelRatio, 2)`로 맞춰 `ResizeObserver`와 `zoom` 변경 시 갱신하며, `PrebakedAvatarRenderer`가 `zoom` 배율로 중심 확대해 그리게 한다. `VideoAvatarCanvas.tsx`, `prebaked-renderer.ts`(`ctx`·`offscreenCtx`·동작 클립 재생 경로 포함), `nva-procedural-motion.ts`의 모든 2D 컨텍스트에 `imageSmoothingEnabled = true; imageSmoothingQuality = "high"`를 적용한다. | UC-WEB-KIOSK-FIX7C | `packages/shell/src/components/__tests__/VideoAvatarCanvas.test.tsx`, `packages/shell/src/lib/avatar/__tests__/prebaked-renderer.test.ts`, `fix7c-shots` 캡처 | Done |
| **FR-WEB-KIOSK-FIX7C.3** | 웹 시연판(`isKioskDemo()`) 시작 시 `packages/shell/src/apps/slides/index.tsx`(`syncKioskSlidesAppRegistration`)를 불러와 앱 목록(`AppBar` 및 모바일 세로 메뉴 `.web-mobile-menu-list`)에 슬라이드 앱(`land.naia.slides`)을 노출하고, `web-mode.css`에서 모바일 세로 화면에서도 슬라이드 앱이 열리고 닫히게 하며, 열면 기존 IR 공개 덱(`ir-public.json`) 첫 장이 뜨고 대화로 `"다음 장"` 입력 시 다음 장으로 넘어가게 한다. | UC-WEB-KIOSK-FIX7C | `packages/shell/src/lib/kiosk-demo/slides.test.ts`, `fix7c-shots/after-slides-app.png` | Done |

## 웹 키오스크 7판 넷째 묶음(fix7d) — 탐색기 배치 유지 및 웹 유튜브 재생 (2026-11-08)

| ID | 요구사항 | 출처 시나리오 | 검증(P02) | 상태 |
|---|---|---|---|---|
| **FR-WEB-KIOSK-FIX7D.1** | 웹 시연판(`VITE_NAIA_KIOSK_DEMO=1`, `--mode web`)에서 파일 탐색기 단추(`AppBar` `workspace` 탭 `📁`, 휴대폰 메뉴 `📁 작업 공간`, `WebWorkspace` `web-workspace-tree-toggle` / `web-workspace-tree-collapse`)를 눌러 열고 닫을 때 `web-mode.css`(`left: max(38vw, ...)` 강제)나 `KioskDemoGate.css`(`--kiosk-landscape-naia-width: min(..., 44vw)` 및 `.app-layout` `left: ... !important`, `.naia-chat-area` `chatMode="workspace"` 덮어쓰기)가 사용자가 정한 배치(`layoutOrientation`, `chatHeight`, `chatHeightRatio`, `naiaWidth`, `chatMode`, `railCollapsed`)를 기본 가운데 배치로 초기화하거나 덮어쓰지 않아야 한다. 수동 세로 배치(`data-layout-orientation="portrait"`)와 휴대폰 화면(`<=600px`)에서는 파일 탐색기 트리가 기본 닫힘이고 닫으면 본문 보기 영역이 가로 폭 전체를 채운다. | UC-WEB-KIOSK-FIX7D | `packages/shell/src/components/__tests__/AppMainContent.test.tsx`, `packages/shell/src/apps/workspace/__tests__/web-workspace-path.test.tsx` | Done |
| **FR-WEB-KIOSK-FIX7D.2** | 웹 시연판(`VITE_NAIA_KIOSK_DEMO=1`, `--mode web`)에서 상단 `BgmPlayer`와 `skill_youtube_bgm` 도구를 활성화하고, 데스크톱 전용 BGM 사이드카(`ensure_bgm_server`) 없이도 브라우저에서 열쇠 없이 동작하는 공개 유튜브 카탈로그 검색 폴백 및 `youtube-nocookie.com/embed/...` iframe 재생기(미니 미리보기 화면 포함)를 연결한다. 대화로 `"유튜브 틀어 줘"`(또는 음악·노래 재생 요청) 입력 시 `skill_youtube_bgm` 도구가 호출되어 재생기가 뜨고 재생 상태가 되며, `"유튜브 멈춰"` 또는 정지 단추로 멈출 수 있어야 한다. 웹 모드에서 `SkillsTab`의 CLI 감지 호출(`cli_detect_refresh`)은 데스크톱 전용 오류 배너를 띄우지 않는다. | UC-WEB-KIOSK-FIX7D | `packages/shell/src/lib/__tests__/bgm-skill.test.ts`, `packages/shell/src/components/__tests__/BgmPlayer.test.tsx`, `packages/shell/src/components/__tests__/ChatArea.test.tsx`, `packages/shell/src/components/__tests__/AppBar.test.tsx`, `packages/shell/src/__tests__/App.test.tsx` | Done |

## 웹 키오스크 7판 여섯째 묶음(fix7f) — 지나 정수리 들쭉 자국·지나 애니 머리카락 테두리 점선·대화창 머리 줄 단추 겹침·지나 치마 및 팔 가장자리 계단 제거 (2026-11-08)

| ID | 요구사항 | 출처 시나리오 | 검증(P02) | 상태 |
|---|---|---|---|---|
| **FR-WEB-KIOSK-FIX7F.1** | `packages/shell/src/lib/avatar/nva-chromakey-gl.ts`(`alpha-repair`, `u_mode == 1`)에서 정수리 안쪽 구멍(위·아래 모두 머리카락에 둘러싸인 내부 구멍) 메움은 유지하되, 정수리 최상단 바깥 윤곽선에서 알파 팽창(`max(a, avgA1 * 0.85)`)으로 반투명 청록 스필 행(`y=66`)이 계단식으로 돌출되거나 `1~2px` 미세 홈(`y=69, 71`)이 조기 투명 반환(`pE/pW <= 0.05`)으로 패이는 현상을 제거하고, 어두운 머리카락 가장자리의 청록·파랑 배경 스필(`B > R`, `G > R`)을 안쪽 머리색으로 억제해 실사 지나·나이아 화질을 보존하면서 정수리 윤곽이 매끄럽게 이어지게 한다. | UC-WEB-KIOSK-FIX7F | `packages/shell/src/lib/avatar/__tests__/prebaked-renderer.test.ts`, `fix7f-shots/after-head-crown-2x-jina.png` | Done |
| **FR-WEB-KIOSK-FIX7F.2** | `packages/shell/src/lib/avatar/nva-chromakey-gl.ts`(`alpha-repair`, `u_mode == 1`)와 `nva-stacked-alpha-gl.ts`에서 진짜 안쪽 구멍과 바깥 실루엣 테두리를 분리해, 머리카락 바깥 테두리(`isCrown` 최상단 및 `isDarkHairEdge` 바깥 경계)에서는 알파 팽창(`max(a, avgA1 * 0.85)`) 대신 `minA1`·`minA2` 기반 바깥 침식(`erode1`·`erode2`)과 투명 도랑(`a ≈ 0`) 바깥 1~3px 분리 매팅 섬 제거를 수행하고, 미리 곱한 검은 테두리 색을 안쪽 머리카락 색으로 치환해 지나 애니 머리카락 바깥 테두리를 따라 어두운 점선이 남지 않게 한다. | UC-WEB-KIOSK-FIX7F | `packages/shell/src/lib/avatar/__tests__/prebaked-renderer.test.ts`, `fix7f-shots/after-head-crown-2x-jina-anime.png`, `fix7f-shots/after-head-shoulder-2x-jina-anime.png` | Done |
| **FR-WEB-KIOSK-FIX7F.3** | `packages/shell/src/components/ChatArea.tsx`, `KioskDemoGate.css`, `styles/web-mode.css`에서 `87562aba`(가로 대화 머리 겹침 고침)의 방식을 따라 `.kiosk-local-answer-header`와 `.kiosk-chat-reset`에 `flex-shrink: 0`을 부여하고, 데스크톱 가로 배치(`1440x900` 포함)에서 대화 머리 줄 안 `.kiosk-local-answer-hint` 숨김·단추 여백 축소·`.chat-header` 줄바꿈 허용을 적용하며, 좁은 폭(`<= 600px`, 휴대폰 세로 `412x915` 포함)에서는 `"내 PC에서 대답하기"` 단추의 화면 표시를 짧은 `"내 PC"`(`textContent`·`aria-label`·`title`은 전체 문구 유지)로 줄여 데스크톱 첫 화면·휴대폰 첫 화면·유튜브 재생 뒤 화면 모두에서 `"처음으로"`와 겹치지 않게 한다. | UC-WEB-KIOSK-FIX7F | `packages/shell/src/components/__tests__/ChatArea.test.tsx`, `fix7f-shots/after-desktop-landscape-home.png`, `fix7f-shots/after-mobile-portrait-home.png`, `fix7f-shots/after-youtube-412x915.png` | Done |
| **FR-WEB-KIOSK-FIX7F.4** | `packages/shell/src/lib/avatar/nva-chromakey-gl.ts`(`alpha-repair`)에서 자주색(버건디) 치마(`rgb ≈ (72, 9, 16)`, `luma ≈ 0.11`)와 팔·소매 바깥 가장자리가 `isDarkHairEdge`로 오분류되어 바깥 침식·색 복원이 생략되거나 바깥 매팅 도랑이 구멍 메움으로 채워지는 문제를 수정하고, `packages/shell/src/lib/avatar/prebaked-renderer.ts`에서 WebGL 키어 처리 크기를 원본 비디오 해상도(`sourceWidth`, `sourceHeight`)로 고정해 휴대폰 세로 첫 화면(`412x915`)에서 실사 지나의 치마 오른쪽·왼쪽 가장자리와 왼팔 바깥 가장자리에 계단식 들쭉날쭉 테두리가 생기지 않게 한다. | UC-WEB-KIOSK-FIX7F | `packages/shell/src/lib/avatar/__tests__/prebaked-renderer.test.ts`, `fix7f-shots/after-mobile-portrait-home.png` | Done |

## 웹 키오스크 7판 일곱째·여덟째 묶음(fix7g·fix7h) — 바깥 연결성 기반 다단계 GPU 매팅·주 피사체 연결 가는 선 보존·실제 영상 골든 및 반례 GPU 시험 (2026-11-08)

| ID | 요구사항 | 출처 시나리오 | 검증(P02) | 상태 |
|---|---|---|---|---|
| **FR-WEB-KIOSK-FIX7G.1** | `packages/shell/src/lib/avatar/nva-chromakey-gl.ts`에서 `v_uv.y < 0.065`, `v_uv.y < 0.26`, `v_uv.x 0.22..0.78`, `v_uv.y 0.05..0.17`, `v_uv.y < 0.48` 등 화면 위치 상수 분기와 내부 구멍 판정의 색·휘도 문턱(`luma < 0.26`, `luma < 0.30` 등)을 모두 제거한다. 원본 알파에서 캔버스 가장자리부터 투명 화소를 따라 퍼지는 **바깥 배경 연결 마스크**를 GPU 여러 단계(낮춘 해상도 FBO 핑퐁 팽창/점프 플러딩)로 계산해, 바깥과 이어진 투명은 배경으로 두어 투명을 유지하고, 바깥과 이어지지 않은 투명은 피사체 색상(`RGB(20,20,25)`, `RGB(68,68,68)`, `RGB(230,230,220)` 등)이나 화면 위치(`y=50`, `y=90`, `y=160`)와 무관하게 내부 구멍으로 판정해 주변 피사체 색으로 메운다. 바깥과 틈으로 이어진 오목한 배경은 메우지 않는다. | UC-WEB-KIOSK-FIX7G, UC-WEB-KIOSK-FIX7H | `packages/shell/src/lib/avatar/__tests__/prebaked-renderer.test.ts`, `packages/shell/e2e/kiosk-demo.spec.ts` | Done |
| **FR-WEB-KIOSK-FIX7G.2** | `packages/shell/src/lib/avatar/nva-chromakey-gl.ts`에서 주 피사체 코어로부터 불투명 화소를 따라 퍼지는 **주 피사체 연결 마스크**를 GPU 다단계 전파로 계산해, 주 피사체와 이어지지 않은 작은 불투명 섬(`2x2` 고립 섬, `1px` 도랑 너머 점선, 블록 없이 분리된 `2x20` 섬 등)은 제거하고, 주 피사체에 이어진 가는 선(수직 `2x20` 선, 대각선 `(70,59)` 연결선, 곡선 잔머리·귀걸이·손끝 등)은 방향·색상과 무관하게 보존한다. 그 뒤 바깥 경계에서만 위치·색 문턱 없이 알파 기반으로 계단·들쭉 테두리를 매끄럽게 정제하고, 동일 비디오 프레임·크기에서는 GPU 결과를 재사용해 휴대폰(`412x915`) 성능을 지킨다. `packages/shell/src/lib/avatar/nva-stacked-alpha-gl.ts`는 축별 소스 텍셀 `uniform vec2 uTexel = vec2(1/videoWidth, 1/(videoHeight/2))`를 전달해 폭 `128`·`720`·`1440`(`height=512`) 모두에서 2px 세로 불투명 선을 보존한다. | UC-WEB-KIOSK-FIX7G, UC-WEB-KIOSK-FIX7H | `packages/shell/src/lib/avatar/__tests__/prebaked-renderer.test.ts`, `packages/shell/src/lib/avatar/__tests__/nva-stacked-alpha.test.ts`, `packages/shell/e2e/kiosk-demo.spec.ts` | Done |
| **FR-WEB-KIOSK-FIX7G.3** | 실제 브라우저(Playwright Chromium)에서 (1) 실제 영상(`jina/clips/idle.webm` `1.000s`, `jina/clips/talking-ko.webm` `1.000s`, `naia`, `jina-anime`)을 디코드해 같은 시험 안에서 `fix7f` 기준 셰이더 대비 정수리 ROI(`x=[300,420), y=[20,150)`) 경계 총변동(`≤ 113`)·굴곡량(`≤ 128`)이 이하이고 전체 분리 섬 화소가 `0`임을 검증하는 실제 영상 기준 시험, (2) 적대 검수 반례(대각선 연결선 `(70,59)` `A=255`, 분리된 `2x20` 섬 `A=0`, `RGB(20,20,25)`·`(68,68,68)`·`(230,230,220)` 세 색 구멍 모두 `A=255`, 패치 상하 이동 결과 동일, 바깥과 이어진 틈 `A=0`) 및 기존 `fix7g` 합성 패치·`NvaStackedAlphaGL` 시험, (3) `599x800`·`600x800`·`601x800`·`412x915`·`915x412`·`1440x900` 대화창 머리 줄 실 경계 상자 비겹침·접근성 이름·키보드 동작 시험을 `packages/shell/e2e/kiosk-demo.spec.ts`에 둔다. | UC-WEB-KIOSK-FIX7G, UC-WEB-KIOSK-FIX7H | `packages/shell/e2e/kiosk-demo.spec.ts` | Done |
| **FR-WEB-KIOSK-FIX7G.4** | `.agents/context/process-status.json` 안의 개인 절대 경로(`<user-home>/...`)를 모두 저장소 상대 경로나 산출물 식별자로 교체한다. | UC-WEB-KIOSK-FIX7G | `.agents/context/process-status.json`, `scripts/oss-readiness.mjs` | Done |
| **FR-WEB-KIOSK-FIX7H.1** | `packages/shell/src/lib/avatar/nva-chromakey-gl.ts`(`alpha-repair` 폴백 경로)에서 낮춘 해상도 FBO 시드·플러드 패스로 바깥 배경 도달성(`bgReach`)을 계산해 닫힌 작은 내부 구멍을 색상·수직 위치와 무관하게 복원하되, 유한 패스·절반 해상도 한계는 오프라인 정확한 연결 성분 `.stacked.mp4` 굽기(`FR-WEB-KIOSK-FIX7J.1~4`)로 대체하고 미구운 `.webm` 클립 폴백 한계로 명시한다. | UC-WEB-KIOSK-FIX7H, UC-WEB-KIOSK-FIX7J | `packages/shell/src/lib/avatar/__tests__/prebaked-renderer.test.ts`, `packages/shell/e2e/kiosk-demo.spec.ts` | Done |
| **FR-WEB-KIOSK-FIX7H.2** | `packages/shell/src/lib/avatar/nva-chromakey-gl.ts`(`alpha-repair` 폴백 경로)에서 주 피사체 코어 도달성(`fgReach`)으로 수직·대각선 연결 가는 선을 보존하고 분리된 `2x20` 섬을 제거한다. 원본 해상도 8-연결 주 피사체 및 대각 한 접점 `2x2`·의도된 별 장식 보존은 `.stacked.mp4` 오프라인 알파 굽기(`FR-WEB-KIOSK-FIX7J.1`)에서 정확히 수행한다. | UC-WEB-KIOSK-FIX7H, UC-WEB-KIOSK-FIX7J | `packages/shell/src/lib/avatar/__tests__/prebaked-renderer.test.ts`, `packages/shell/e2e/kiosk-demo.spec.ts` | Done |
| **FR-WEB-KIOSK-FIX7H.3** | `packages/shell/src/lib/avatar/nva-chromakey-gl.ts`에서 바깥 경계의 알파 이웃 분포로 경계를 정제하고, 동일 비디오 소스·`currentTime`·해상도에서 이전 프레임 GPU 결과를 재사용하는 프레임 캐시를 제공한다. | UC-WEB-KIOSK-FIX7H | `packages/shell/src/lib/avatar/__tests__/prebaked-renderer.test.ts` | Done |
| **FR-WEB-KIOSK-FIX7H.4** | `packages/shell/e2e/kiosk-demo.spec.ts`에서 실제 브라우저 WebGL2 GPU 반례 시험과 6개 뷰포트 대화창 머리 줄 비겹침·접근성 이름·키보드 조작 시험을 수행한다. | UC-WEB-KIOSK-FIX7H, UC-WEB-KIOSK-FIX7J | `packages/shell/e2e/kiosk-demo.spec.ts` | Done |

## 웹 키오스크 7판 열째 묶음(fix7j) — 원본 해상도 정확한 연결 성분 오프라인 알파 굽기(`.stacked.mp4`) 및 런타임 `alpha-repair` 우회 (2026-11-09)

| ID | 요구사항 | 출처 시나리오 | 검증(P02) | 상태 |
|---|---|---|---|---|
| **FR-WEB-KIOSK-FIX7J.1** | `packages/shell/src/lib/avatar/nva-alpha-bake.ts`에 원본 해상도 정확한 연결 성분 기반 순수 알파·색 굽기 함수(`bakeAvatarFrameRgba`, `bakeAvatarFrameAlpha`, `packStackedAlphaFrameRgba`)와 `scripts/bake-nva-stacked.mjs` 오프라인 굽기 도구를 구현한다. (1) 바깥 배경은 캔버스 가장자리와 4-연결된 투명 성분(`alpha < 128`)을 반복 횟수 상한·절반 해상도 다운샘플·사전 브리지·내부 개구부 시드 없이 BFS로 계산한다. (2) 주 피사체는 가장 큰 8-연결 불투명 성분(`alpha > 16`)으로 정의해 그 성분과 이어진 1px/2px 선, `45°` 대각선(`(70,59)`), 대각 한 접점 `2x2` 성분(`(64,54)`, `(65,55)`)을 모든 해상도(`128x256`, `720x256`, `720x1280`)에서 보존하고, 떨어진 `2x20`·`8x8` 섬과 외곽 매팅 잔여물은 제거하되 `jina-anime` `idea` `1.717s` 손가락 위 별 효과(`bbox x[209,250] y[164,210]`) 등 의도된 분리 장식은 보존한다. (3) 연결성 판정 뒤 별도 단계에서 내부 구멍 색 복원 및 외곽 다크 매트·청록/주황 스필 제거·경계 알파 정제를 수행한다. | UC-WEB-KIOSK-FIX7J | `packages/shell/src/lib/avatar/__tests__/nva-alpha-bake.test.ts` | In Progress |
| **FR-WEB-KIOSK-FIX7J.2** | `result-fix7hrev1.md`의 모든 반례(닫힌 `30x30` 구멍, 1px 굽은 외부 통로 `128x256`·`720x256`, 1px 연결 세로선 `128x256`·`720x256`, 25회 굽은 4px 미로 `64x256`·`256x256` 긴 미로, 벽 알파 `0.84`/`0.86` 문턱 불변, 방향 수 `n=5`/`6` 불변, 떨어진 `8x8` 성분 제거, 대각 한 접점 `2x2` `128x256`·`720x256` 보존, 기존 `2x20` 연결선 보존·분리 `2x20` 제거·`2x2` 대각선 보존·3색 `4x4` 구멍 및 상하 이동 불변·바깥 연결 4px 틈 유지, `jina-anime` `idea` `1.717s` 별 효과 보존)를 `packages/shell/src/lib/avatar/__tests__/nva-alpha-bake.test.ts` 순수 함수 시험으로 고정한다. | UC-WEB-KIOSK-FIX7J | `packages/shell/src/lib/avatar/__tests__/nva-alpha-bake.test.ts` | In Progress |
| **FR-WEB-KIOSK-FIX7J.3** | 키오스크 아바타 번들(`jina` 5개, `jina-anime` 4개, `naia` 4개, `minho` 3개, `minho-anime` 3개)의 모든 클립을 `scripts/bake-nva-stacked.mjs`로 구워 `*.stacked.mp4`를 생성하고 각 `manifest.json`의 `stacked_alpha.clips`에 등록한다. 원본 `.webm`은 되돌리기용(`?nva_alpha=webm`)으로 유지하되, 기본 클립 선택(`shouldUseStackedAlpha` 및 `VideoAvatarCanvas`)은 모든 브라우저에서 `.stacked.mp4`를 우선 선택한다. | UC-WEB-KIOSK-FIX7J | `packages/shell/src/lib/avatar/__tests__/nva-stacked-alpha.test.ts`, `packages/shell/src/components/__tests__/VideoAvatarCanvas.test.tsx` | In Progress |
| **FR-WEB-KIOSK-FIX7J.4** | 런타임(`packages/shell/src/lib/avatar/prebaked-renderer.ts`, `nva-stacked-alpha-gl.ts`)에서 `.stacked.mp4` 클립은 `NvaChromakeyGL`(`alpha-repair`)을 거치지 않고 `NvaStackedAlphaGL`로 직접 그리며, 이미 구워진 알파·색을 재침식하지 않고 그대로 합성한다. `alpha-repair` 셰이더는 `.stacked.mp4`가 없는 클립(사용자·스튜디오 새 클립 또는 `?nva_alpha=webm`) 전용 폴백으로만 남기고 그 한계를 문서에 명시한다. | UC-WEB-KIOSK-FIX7J | `packages/shell/src/lib/avatar/__tests__/prebaked-renderer.test.ts`, `packages/shell/src/lib/avatar/__tests__/nva-stacked-alpha.test.ts` | In Progress |
| **FR-WEB-KIOSK-FIX7J.5** | `packages/shell/e2e/kiosk-demo.spec.ts`에서 실제 Chromium의 Blob/HTTP 206 Range 응답으로 12개 클립(`naia` 3, `jina` 5, `jina-anime` 4)을 실제 시각(`1.000s`, `0.373s`, `1.717s`, `|video.currentTime - target| < 0.05`)으로 seek해 측정하고, 정수리 ROI(`x[300,420), y[20,150)`) 경계 TV·Curv 비퇴행과 불필요한 분리 섬 `0`(`jina-anime` `idea` `1.717s` 별 효과 제외), stacked 경로 GPU 반례 E2E를 검증한다. | UC-WEB-KIOSK-FIX7J | `packages/shell/e2e/kiosk-demo.spec.ts` | In Progress |
| **FR-WEB-KIOSK-FIX7J.6** | 웹 키오스크는 스튜디오에서 구운 `.stacked.mp4`가 등록된 클립은 브라우저 종류와 무관하게 우선 재생하고, 합성 시 연결성·문턱 판정·색 보정을 다시 수행하지 않는다. 미등록 사용자·스튜디오 새 클립은 스튜디오 굽기 전까지 기존 런타임 `alpha-repair` 경로의 유한 GPU 패스 한계를 유지한다(`?nva_alpha=webm` 수동 폴백 허용). | UC-WEB-KIOSK-FIX7J | `nva-stacked-alpha.test.ts`, `prebaked-renderer.test.ts`, `VideoAvatarCanvas.test.tsx` | In Progress |

### FR-WEB-KIOSK-R12 — 시연 휴대폰 화면

| 요구사항 | 내용 | 상태 |
|---|---|---|
| FR-WEB-KIOSK-R12.1 | 웹판에서 세로의 coarse 포인터와 짧은 화면 변 600 이하로 휴대폰을 판정하고 데스크톱 사이트의 큰 뷰포트를 화면 폭에 맞춘다. 회전과 크기 변경을 반영하며 PC와 Tauri는 유지한다. | In Progress |
| FR-WEB-KIOSK-R12.2 | 웹 대화 본문은 16px 본문 글꼴을 쓰고 코드 블록은 고정폭을 유지한다. 시연 설정의 잔액과 모델명은 숨긴다. | In Progress |
| FR-WEB-KIOSK-R12.3 | 시연 대답 선택지는 나이아 서버와 내 기기(웹GPU)로 표시하고 기본 서버 동작을 유지한다. 모바일 설정 탭은 잘리지 않고 가로 이동할 수 있다. | In Progress |

| FR-WEB-KIOSK-R12.4 | 웹 확대 중 화면 단위는 실제 보이는 뷰포트에 맞고 첫 입장 버튼과 대화판이 화면 안에 배치된다. 확대가 없거나 Tauri인 경우 기존 단위를 유지한다. | In Progress |


## FR-WEB-KIOSK-R13-KL — 지식·첫 인사·화면 (2026-11-13)

| 요구사항 | 상태 |
|---|---|
| 공개 지식에 웹 시험판과 앱 우선 기능, 자체 음성의 한계, 단일 GPU 성능, 웹 접근성·브라우저 기억·공개 하네스를 한영으로 안내하고 기존 미수정 원고를 갱신한다. | Done |
| 입장 첫 인사에서 회사 소개 슬라이드 발표를 한영으로 안내한다. | Done |
| 웹은 저장된 수동 방향 대신 창 크기에 따라 배치를 갱신하고 모바일 대화창을 화면 너비에 맞춘다. 네이티브 수동 배치는 유지한다. 이는 FR-WEB-KIOSK-FIX7D.1의 웹 수동 방향 부분을 대체한다. | Done |

## FR-WEB-BOOT-RUNTIME-SEPARATION

Web startup must select the web runtime using the build mode, even after the web Tauri-compatibility shim has installed `__TAURI_INTERNALS__`. It must neither invoke native workspace bootstrap nor install the native coding-worker adapter. Native Tauri builds retain both native paths and fail visibly when native workspace restoration fails. Verification: `UC-WEB-BOOT-RUNTIME-SEPARATION`.

## 작업 파일·NVA 아바타를 브라우저 탐색기로 가져오기 (R17)

| 요구사항 | 계약 | 상태 |
|---|---|---|
| FR-WEB-WORKSPACE-IMPORT.1 | 정식 웹의 탐색기는 사용자가 고른 `work/`(및 하위 폴더) 또는 `naia-settings/{background,vrm-files,nva-files}`를 가져오기 대상으로 표시하며, 파일 선택 시 해당 폴더 경로와 동일성을 검증합니다. (UC-WEB-WORKSPACE-IMPORT) | Done (local) |
| FR-WEB-WORKSPACE-IMPORT.2 | 파일 한 개를 동일 출처 브라우저 저장소(OPFS)에 원래 바이트대로 보관하고(`move()` 지원 시 스테이징 이동, 미지원 시 새 목적지 이름에 직접 기록 후 실패 시 정리), 동명 항목은 접미 번호로 구별합니다. `work/`·`naia-settings/` 어디에서든 `.nva`·`.vrm` 파일을 열면 텍스트 편집기 대신 바이너리 안내와 원본 내려받기를 제공합니다. | Done (local) |
| FR-WEB-WORKSPACE-IMPORT.3 | 취소·대상 교체·저장 실패 뒤에도 기존 파일이 보존되며, 저장소 미지원·형식 불일치·용량 부족을 구분해 알립니다. | Done (local) |
| FR-WEB-WORKSPACE-IMPORT.4 | 웹판에서 `naia-settings/nva-files`에 올린 `.nva` 묶음은 `listNaiaAssets("nva-files")` 및 설정 비디오 아바타 목록에 즉시 반영되고, 선택 시 `VideoAvatarCanvas`가 OPFS의 `.nva` ZIP 아카이브에서 `manifest.json`·클립·발화 자산을 검증해 재생합니다. 손상되거나 경로 탈출이 포함된 `.nva`는 거부하고 기존 아바타 오류 안내를 유지합니다. | Done (local) |

검증: `UC-WEB-WORKSPACE-IMPORT` (`web-workspace-path.test.tsx`, `web-nva-archive.test.ts`, `VideoAvatarCanvas.test.tsx`).

## 웹판 작업 재개 (D5 12)

| 요구사항 | 계약 | 상태 |
|---|---|---|
| FR-WEB-WORKSPACE-RESUME.1 | 일반 웹 탐색기에서 선택한 `work/` 또는 그 하위 폴더에 다음 단계 글을 입력하고 마크다운 파일로 추가합니다. 기존 가져오기와 같은 저장소·폴더 검증·동명 파일 보존 계약을 적용합니다. | Done (local) |
| FR-WEB-WORKSPACE-RESUME.2 | 저장한 메모를 바로 열고 같은 브라우저에서 새로고침 후 다시 읽을 수 있습니다. 기존 하네스·가져온 파일의 읽기 및 키오스크 동작을 보존합니다. | Done (local) |

검증: `UC-WEB-WORKSPACE-RESUME`.

## 웹판 화면 묶음 A (2026-11-19)

| 요구사항 | 계약 | 상태 |
|---|---|---|
| FR-WEB-A-R8 | 웹판 상단 막대는 WebGPU 상태·공개 하네스·캐릭터 카드 바로가기·크레딧·음악 플레이어·설정 순서로 배치한다. 데스크톱 앱과 시연판도 음악 다음에 설정을 둔다. 웹판은 넓은 화면의 플레이어 마지막 조작 요소에서 Tab으로 설정에 도달한다. 좁은 세로 화면은 ☰ 메뉴에서 음악 다음에 설정으로 이동한다. 두 화면에서 설정을 클릭하거나 Enter로 열 수 있다. 검증: `UC-WEB-A-R8`. | Done (local Vitest, Chromium) |
| FR-WEB-A-R1 | 웹판 설정의 두뇌 공급자 목록은 웹 작업자가 받아들이는 `nextain`·`webllm`만 보여 준다. 작은 모델 선택기도 저장된 미지원 공급자를 노출하지 않고 메인 모델 사용으로 표시한다. 웹에서 모델을 새로 선택할 때까지 저장된 값은 보존한다. 데스크톱의 공급자 목록과 선택 복원은 유지한다. 검증: `UC-WEB-A-R1`. | Done (local Vitest) |
| FR-WEB-A-R6 | 웹판 설치 앱 목록은 묶음 `app.json`의 `iconUrl`이 가리키는 앱 폴더 안 같은 출처 SVG를 데스크톱과 같이 `iconSvg`로 쓴다. 실패하면 그림 문자 아이콘을 쓴다. 검증: `UC-WEB-A-R6`. | Done (local) |
| FR-WEB-A-R11 | 브라우저 웹판의 캐릭터 카드는 자체 IndexedDB를 열 수 없을 때 격리된 실행 환경에서 `storage` 권한으로 셸의 앱별 보관함을 사용한다. 파일로 추가한 카드와 그림은 새로 고침 후 남는다. 보관함 실패 시 임시 보관을 안내하고 저장 한도를 넘으면 더 작은 파일을 안내한다. 자체 보관함을 열 수 있는 환경에서는 기존 IndexedDB를 사용한다. `UC-WEB-A-R11`에서 검증한다. | Done (local) |
| FR-WEB-A-R28 | 웹판 대화창의 메시지·입력란·모델 조작은 800×450·1280×720·1920×1080에서 상태줄에 가려지지 않고 Tab으로 닿는다. 접힌 음악 플레이어 내부는 Tab 순서와 접근성 트리에서 빠진다. 검증: `UC-WEB-A-R28`. | Done (local) |
| FR-WEB-A-R2 | 설정 적용 단추는 그림자 없는 8px 모서리 기본 단추로, 높이 36px 이상, 기본·사쿠라 테마에서도 글자 대비 4.5:1 이상, 좁은 화면에서도 한 줄 글자, 초점 테두리를 가진다. 검증: `UC-WEB-A-R2`. | Done (local Vitest) |
| FR-WEB-A-R5 | 내장이 아닌 설치 앱은 앱 이름과 닫기 단추를 가진 셸 제목 막대 아래에 표시되어, 앱 자체 머리 영역의 단추가 셸 닫기 단추에 가려지지 않는다. 앱 묶음 내부 디자인(저장소 밖)은 해당 앱 저장소에서 맞춘다. 검증: `UC-WEB-A-R5`. | Done (local, 셸 쪽) |
| FR-WEB-A-R12 | 웹판에서 캐릭터 카드 앱이 `charcard` 대화 문맥을 보내면 셸은 새 대화에 카드 첫 인사를 넣고 대화 탭을 열어 입력란에 초점을 준다. 세로 화면에서는 카드가 대화를 가리지 않고, 메뉴로 카드에 돌아가도 연기 문맥과 대화를 보존한다. 카드 첫 인사가 비어 있으면 빈 대화를 연다. 검증: `UC-WEB-A-R12`. | Done (local Vitest) |

## 웹판 첫 대화 안내 (R21-1)

| 요구사항 | 계약 | 상태 |
|---|---|---|
| FR-WEB-CHAT-START.1 | 빈 웹 대화에 나이아 또는 적용한 캐릭터의 이름과 첫 말 단추 두 개를 표시합니다. 카드 첫 인사만 있는 대화도 포함합니다. 단추는 기존 채팅 경로로 표시된 문장을 한 번 전송하고, 첫 메시지가 전송되면 안내를 숨깁니다. | Done (local Vitest) |
| FR-WEB-CHAT-START.2 | 소개와 첫 말은 한·영으로 표시합니다. 1280×720과 390×844에서 첫 말 단추와 채팅 입력을 읽고 조작할 수 있습니다. 캐릭터 동작은 동작 이름과 함께 표시합니다. | Done (local Vitest·CSS 미리보기) |

검증은 `UC-WEB-CHAT-START`를 따릅니다.

## 웹판 음악 목록의 정직성 (R7)

| 요구사항 | 계약 | 상태 |
|---|---|---|
| FR-WEB-BGM-CATALOG.1 | 웹(브라우저) 빌드의 정적 YouTube 목록(`WEB_YOUTUBE_CATALOG`)의 제목·채널은 그 영상 id 의 실제 YouTube 정보(oEmbed)와 같습니다. 길이는 확인된 값만, 실시간 방송은 `LIVE` 로 적습니다. | Done (local) |
| FR-WEB-BGM-CATALOG.2 | 주제어는 영상의 실제 내용만 적습니다. 목록에 없는 장르를 다른 영상에 붙이지 않습니다. | Done (local) |

검증: `UC-WEB-BGM-CATALOG-TRUTH`. 샌드박스 Chromium 에서는 YouTube 가 봇 확인 화면을 띄워 실제 소리 재생은 확인하지 못했습니다(시험은 embed 를 빈 페이지로 대체하고 영상 id 일치만 확인).

## 웹판 상단 음악 바 ▶ 실제 재생 (R31)

실물 원인(2026-11-19, 서버 실제 크롬으로 dev.naia.land/app 확인): ① 곡을 고르지 않은 상태의 ▶ 는 iframe 없이 ■ 만 켰다. ② 포털이 `/app` 을 `Cross-Origin-Embedder-Policy: credentialless` 로 내보내 COEP 헤더가 없는 YouTube embed 문서가 `ERR_BLOCKED_BY_RESPONSE`(`coep-frame-resource-needs-coep-header`) 로 막혔다. ③ 포털의 `Permissions-Policy: autoplay=(self)` 가 YouTube iframe 의 자동 재생을 막는다(쿠키 있는 embed 도 `paused, currentTime=0`; YouTube 출처를 autoplay 허용 목록에 넣으면 재생·소리 켜짐·시간 증가).

| 요구사항 | 계약 | 상태 |
|---|---|---|
| FR-WEB-BGM-PLAY.1 | 웹(브라우저) 빌드에서 재생기에 iframe 이 없을 때 상단 바 ▶ 는 지금 곡 → 마지막 곡 → 재생목록 다음 곡 → 정적 목록 첫 곡 순으로 실제 곡을 싣는다. 실을 곡이 없으면 ■ 를 켜지 않는다. | Done (local) |
| FR-WEB-BGM-PLAY.2 | 페이지가 cross-origin isolated(`crossOriginIsolated=true`)이면 BGM iframe 에 `credentialless` 를 달아 COEP 아래에서도 YouTube 문서가 실린다. isolation 이 없는 데스크톱·로컬에서는 달지 않는다. | Done (local) |
| FR-WEB-BGM-PLAY.3 | 웹판은 요청 즉시 ■ 로 보이되, 12초 안에 플레이어가 재생 시작이나 진행을 알리지 않거나 오류를 보내면 ■ 를 내리고 "유튜브가 이 곡을 재생하지 않았습니다…" 알림(role=status, 닫기 단추)을 보인다. 그 상태에서 ▶ 는 같은 곡을 새로 싣는다. 뒤늦게 실제 재생이 오면 ■ 로 돌아간다. | Done (local) |
| FR-WEB-BGM-PLAY.4 | 포털 `/app` 응답의 `Permissions-Policy` autoplay 허용 목록에 `https://www.youtube-nocookie.com`·`https://www.youtube.com` 을 넣는다(naia.land `src/lib/web-shell-routing.ts`·`next.config.ts`). 셸 저장소 밖 변경이라 이 묶음에서는 하지 않음. | Open (portal, 승인 필요) |
| FR-WEB-BGM-PLAY.5 (R7) | 웹판은 YouTube 준비 시 재생을 명령하고, 현재 iframe의 재생 확인 뒤 재생 중 카드와 AI 안내를 표시합니다. 시간 초과 상태에서는 같은 곡을 다시 요청할 수 있습니다. | Done (local) |

검증: `UC-WEB-BGM-TOPBAR-PLAY`. 이 서버의 IP 에서는 쿠키 없는 embed(credentialless 포함)에 YouTube 가 봇 확인 화면을 띄워, 고친 셸 + 포털 헤더 조합의 실제 소리는 이 서버에서 확인하지 못했다(미확인). 쿠키 있는 embed 로 ③ 의 헤더 효과만 실측했다.

## 웹판 로컬 음악 올리기 (R10)

| 요구사항 | 계약 | 상태 |
|---|---|---|
| FR-WEB-BGM-LOCAL.1 | 웹(브라우저) 빌드의 음악 앱 로컬 탭은 사용자가 고른 음악 파일을 같은 출처 브라우저 저장소(OPFS `naia-adk/naia-settings/bgm-musics/`)에 원래 바이트로 복사하고 목록에 보입니다. 파일은 서버로 보내지 않습니다. | Done (local) |
| FR-WEB-BGM-LOCAL.2 | 올린 파일은 올바른 audio MIME 의 blob 으로 재생되고 새로고침 뒤에도 남으며, 사용자가 지울 수 있습니다. | Done (local) |
| FR-WEB-BGM-LOCAL.3 | 음악이 아닌 파일·200MB 초과·용량 부족·쓰기 실패를 구분해 알리고 반쪽 파일을 남기지 않습니다. 키오스크와 OPFS 미지원 브라우저에서는 올리기를 숨깁니다. | Done (local) |

검증: `UC-WEB-BGM-LOCAL-IMPORT`.

## 스튜디오 적용 시 캐릭터·목소리 함께 바뀜 (R16)

| 요구사항 | 계약 | 상태 |
|---|---|---|
| FR-WEB-STUDIO-VOICE.1 | 웹(브라우저) 빌드가 스튜디오 카드를 적용하면 `naia_studio.voice_id`(또는 `tts_voice`)를 아바타와 같이 `ttsVoice` 로 저장합니다. 맨 목록 이름은 `naia-voice:<이름>` 으로 바꿔 게이트웨이 `/v1/audio/speech` 가 나이아 목소리 경로로 보내게 합니다. | Done (local) |
| FR-WEB-STUDIO-VOICE.2 | 카드에 쓸 수 있는 목소리가 없으면(없음·`user-voice:`) 앞 캐릭터 목소리를 지워 기본 목소리로 돌아갑니다. | Done (local) |
| FR-WEB-STUDIO-VOICE.3 | 합성 가능한 스튜디오 목소리를 적용하면 캐릭터와 함께 Naia Cloud TTS 공급자 및 목소리 ID를 저장합니다. 읽기 설정이 없으면 켜고, 사용자가 명시한 설정과 로그아웃·크레딧 소진 시 브라우저 대체 동작을 유지합니다. | Done (local) |
| FR-WEB-STUDIO-VOICE.4 | 스튜디오 적용 시 이미 열려 있는 음성 설정과 빠른 읽기 토글도 새 설정을 표시합니다. 현재 목소리가 기본 목록에 없어도 선택된 목소리로 나타납니다. | Done (local) |

검증: `UC-WEB-STUDIO-VOICE-APPLY`. 게이트웨이 규칙(`naia-voice:` 머리말만 나이아 목소리)은 참고 사본 코드로 확인했고 운영 게이트웨이와 같은지는 미확인입니다. 스튜디오 `user-voice:`(내 목소리)를 셸 실시간 합성에서 쓰는 경로는 없습니다.

## 음성 목록 언어 묶음 (R25-v)

| 요구사항 | 계약 | 상태 |
|---|---|---|
| FR-WEB-VOICE-LANG.1 | 웹(브라우저) 빌드 설정의 목소리 목록(브라우저 내장·Naia Cloud TTS)은 현재 UI 언어로 말할 수 있는 목소리를 맨 앞 묶음(`optgroup`)에 두고, 나머지를 14개 언어 순서의 언어별 묶음으로 보입니다. 다른 언어 목소리가 현재 언어 묶음에 섞이지 않습니다. | Done (local) |

검증: `UC-WEB-VOICE-LANG-GROUP`.

## 웹판 내 목소리 올리기 (R13)

| 요구사항 | 계약 | 상태 |
|---|---|---|
| FR-WEB-REF-AUDIO.1 | 웹(브라우저) 빌드에서 Naia 계정으로 로그인하면 TTS 공급자와 상관없이 설정 음성 탭에 목소리 녹음·파일 올리기(RefAudioSection)가 보입니다. 로그아웃이면 로그인 안내를 보입니다. 키오스크는 제외합니다. | Done (local) |
| FR-WEB-REF-AUDIO.2 | 올리기는 게이트웨이 `POST /v1/ref-audio` 형식(multipart `file` = base64 RIFF/WAVE PCM16 16kHz 모노, `Authorization: Bearer`)을 지킵니다. | Done (local) |
| FR-WEB-REF-AUDIO.4 | 웹판은 게이트웨이가 올린 목소리를 보관하므로, 올리기·지우기·불러오기 뒤 Tauri 전용 로컬 사본(`write/read/delete_naia_ref_audio`)을 부르지 않습니다. 예전에는 올리기(차감)는 성공했는데 이 호출이 브라우저에서 던져 "알 수 없는 오류"가 뜨고 현재 음색이 바뀌지 않았습니다(`lib/voice/ref-audio-api.ts`). | Done (local) |
| FR-WEB-REF-AUDIO.3 | 올린 목소리가 쓰이는 곳(Naia Omni 실시간 대화)과 쓰이지 않는 곳(Naia Cloud TTS 문장 읽기)을 올리기 옆에 알립니다. | Done (local) |

검증: `UC-WEB-REF-AUDIO-UPLOAD`. 남은 문제: 게이트웨이 `/v1/audio/speech` 가 사용자 참조 음성을 받지 않아 웹 기본 목소리(Naia Cloud TTS)로 내 목소리를 들을 수 없습니다 — 게이트웨이 변경이 필요합니다(참고 사본 `routes/tts.py`·`routes/naia_voice.py` 기준, 운영 게이트웨이와 같은지는 미확인). 웹판에서 Naia Omni 실시간 대화를 고를 수 있는지는 두뇌 공급자 묶음 몫이라 확인하지 않았습니다. 브라우저에서 게이트웨이 `/v1/ref-audio` 로의 CORS 허용 여부는 미확인입니다.

## 웹판 음성 대화 마이크 오류 (R26)

| 요구사항 | 계약 | 상태 |
|---|---|---|
| FR-WEB-VOICE-MIC.1 | 웹(브라우저) 빌드 음성 대화에서 브라우저 SpeechRecognition 이 `not-allowed`·`service-not-allowed`·`audio-capture`·`network`·`language-not-supported` 를 내거나 음성 인식이 없으면, 음성 대화를 끄고 원래 오류 코드 대신 사용자가 고칠 수 있는 방법(마이크 허용·장치 확인·연결 확인·Chrome 사용)을 대화에 알립니다. 모르는 코드는 예전처럼 코드를 보입니다. 데스크톱 문구는 바꾸지 않습니다. | Done (local) |
| FR-WEB-VOICE-MIC.2 | 웹판 음성 대화를 끌 때 데스크톱 전용 Tauri STT 플러그인 정지(`plugin:stt|stop_listening`)를 부르지 않습니다. | Done (local) |
| FR-WEB-VOICE-MIC.3 | 웹 음성 인식의 시작이나 자동 재개 호출이 마이크 권한·장치 예외를 던지면, 같은 복구 안내를 한 번 보이고 인식기를 해제합니다. 음성 대화 단추로 다시 시작할 수 있습니다. | Done (local) |
| FR-WEB-VOICE-MIC.4 | 웹판에서 음성 인식의 마이크 권한이 거부되면 채팅 입력란 위에 한·영 안내와 [마이크 다시 시도]·[글로 대화]를 표시합니다. 재시도는 기존 음성 연결 경로를 시작하고, 글로 대화는 안내를 닫고 작성 중인 글을 보존한 채 입력란에 초점을 줍니다. 안내를 대화 기록에 넣지 않으며 1280×720과 390×844에서 조작할 수 있습니다. (R21-4) | Done (local Vitest·CSS 미리보기) |

검증: `UC-WEB-VOICE-MIC-ERROR`. 남은 문제: 실제 마이크와 Chrome 구글 음성 서버를 쓴 사람 귀 확인은 하지 못했습니다(샌드박스 헤드리스 Chrome 은 가짜 마이크에서도 `audio-capture` 로 끝남). 대표님이 겪은 오류의 원래 코드는 미확인입니다.
## 웹판 공식 앱스토어와 관리자 등록 앱 (R3·R4, 2026-11-20)

| 요구사항 | 계약 | 상태 |
|---|---|---|
| FR-WEB-APP-CATALOG.1 | 웹 셸 앱 바와 모바일 메뉴의 [앱스토어]는 공식 웹 상점 `/{locale}/apps?target=web`을 새 창으로 엽니다. 셸은 내장 앱·게이트웨이 상품·포털 공개 자료에서 설치 대상 앱을 찾습니다. | 로컬 후보 |
| FR-WEB-APP-CATALOG.2 | 목록 일부 조회가 실패해도 사용 가능한 항목을 보존합니다. 선택한 앱을 설치할 수 없으면 안내를 표시하고 상점으로 돌아갈 수 있습니다. | 로컬 후보 |
| FR-WEB-APP-CATALOG.3 | 등록 앱은 공개·제공 언어·허용 출처를 검사하고 `/hosted-apps/…`를 셸 기본 경로에 맞춥니다. 공개 무료 등록 앱은 바로 설치할 수 있고 유료 앱은 상점에서 구매한 계정의 보유 권한을 확인합니다. | 로컬 후보 |
| FR-WEB-APP-CATALOG.4 | 포털은 공개 API와 같은 상품 자료를 목록·상세에서 씁니다. 설치 가능한 상품 상세에서 `/app/?installApp=<공개 앱 ID>`로 이어집니다. | 포털 로컬 후보 |
| FR-WEB-APP-CATALOG.5 | 셸은 선택한 앱 하나의 이름과 확인을 표시합니다. 확인하면 앱 바에 추가하고 실행합니다. 설치 링크를 열거나 확인해도 추가 구매 요청은 발생하지 않습니다. | 로컬 후보 |
| FR-WEB-APP-CATALOG.6 | 첫 설치에서 기본 앱을 유지하고 같은 앱을 중복 추가하지 않습니다. 첫 제거에서는 고른 앱만 빼며 이전 삭제와 명시적으로 비운 목록을 존중합니다. | 로컬 후보 |
| FR-WEB-APP-CATALOG.7 | 상점 설치·열기는 인증된 게이트웨이의 정식 GRANTED 응답에서 요청한 앱 ID와 구매 스냅샷의 메타데이터를 확인합니다. 기존 boolean 응답과 비로그인 내장 앱을 지원합니다. 빈 응답과 미보유·만료·회수·다른 앱 권리로는 설치 링크를 승인하지 않습니다. | 로컬 후보 |

검수 경로는 `UC-WEB-APP-CATALOG`에 있습니다. 개발판의 실제 관리자 등록·유료 구매·실행은 승인된 계정으로 대조합니다.

## 웹판 슬라이드 PPTX 열기 (R27, 2026-11-19)

| 요구사항 | 계약 | 상태 |
|---|---|---|
| FR-WEB-SLIDES-PPTX.1 | 웹판 슬라이드의 파일 입력은 PDF와 PPTX를 받습니다. PPTX는 브라우저 안에서만 읽습니다(`slides-pptx-parse.ts`, 업로드 없음, 128MB·500장 상한). 글상자(레이아웃·마스터 자리표시자 위치 상속, 그룹 좌표)·그림·단색/그림 배경을 캔버스에 그려 그림 PDF(`slides-pptx-browser.ts`)로 만듭니다. (UC-WEB-SLIDES-PPTX) | Done (local) |
| FR-WEB-SLIDES-PPTX.2 | 발표자 노트는 데스크톱 `script_markdown` 과 같은 `## NN.` 대본으로 붙이고, 노트가 없으면 대본을 붙이지 않습니다. 그림 PDF에는 글자 층이 없으므로, 장 글자는 PPTX 에서 읽은 것으로 대신 씁니다. | Done (local) |
| FR-WEB-SLIDES-PPTX.3 | 읽을 수 없는 PPTX는 `slides_invalid_pptx` 로 기존 안내를 보이고 기존 문서와 입력을 유지합니다. | Done (local) |
| FR-WEB-SLIDES-PPTX.4 | 웹판 슬라이드 창(opaque-origin 샌드박스)에서 `sessionStorage` 접근이 앱을 멈추지 않습니다. | Done (local) |

로컬 검증: vitest `slides-pptx.test.ts` 와 기존 슬라이드 시험. Playwright `e2e/web-slides-pptx.spec.ts` 는 NAIA_E2E_WEB=1 로, `vite --mode web --cors` 와 Chrome `--disable-features=LocalNetworkAccessChecks` 를 켜고 돌립니다(샌드박스 창이 루프백 dev 서버에서 모듈을 받기 때문). 배포된 `hosted-apps/naia-slides` 빌드와 실제 업무용 PPTX의 그림 품질은 미확인.

## 웹판 ADK 파일 목록의 naia-settings (R32, 2026-11-20)

| 요구사항 | 계약 | 상태 |
|---|---|---|
| FR-WEB-SETTINGS-FILES.1 | 웹판(브라우저) 작업공간 루트의 `naia-settings` 안에 `background`·`vrm-files`·`bgm-musics`·`nva-files`가 보입니다. 폴더 이름은 데스크톱 ADK의 `{adkPath}/naia-settings/` 계약을 따릅니다(naia-adk `naia-settings/README.md`, FR-WS.2). 시연판은 기존 열람 허용 목록을 따릅니다. (UC-WEB-SETTINGS-FILES) | Pending |
| FR-WEB-SETTINGS-FILES.2 | 기본 배경, VRM, NVA 묶음의 매니페스트는 “앱 기본”으로 표시되고 기존 `/backgrounds`·`/avatars`·`/nva` 자산을 읽습니다. 실제 브라우저 저장소 파일과 이름이 같으면 저장된 파일을 엽니다. 기본 자산은 브라우저 파일 저장소에 따로 보관하지 않습니다. | Pending |
| FR-WEB-SETTINGS-FILES.3 | 작업공간 가져오기에서 `background`·`vrm-files`·`nva-files`를 선택할 수 있습니다. 올린 배경과 `.vrm`·`.nva`는 지정한 폴더에 원래 바이트로 보관되며 목록에 바로 나타납니다. `.nva`는 원본 묶음 파일로 내릴 수 있습니다. | Pending |
| FR-WEB-SETTINGS-FILES.4 | 선택한 폴더에서 지원하는 파일 형식을 안내하고 형식이 맞으면 저장합니다. VRM·NVA 파일을 열면 내려받기 안내를 표시합니다. | Pending |

## 웹판 ADK 파일 목록에 올린 음악 표시 (R34, 2026-11-20)

| 요구사항 | 계약 | 상태 |
|---|---|---|
| FR-WEB-SETTINGS-MUSIC.1 | 웹판(브라우저) 음악 앱에서 올린 곡은 작업공간 `naia-settings/bgm-musics/`에 보이며, 같은 브라우저 저장소의 원본을 오디오 플레이어로 엽니다. 곡을 올리거나 지우면 열려 있는 목록이 갱신됩니다. (UC-WEB-SETTINGS-MUSIC) | Pending |

## 웹판 "재생 중" 카드가 화면을 덮지 않기 (R36, 2026-11-20)

| 요구사항 | 계약 | 상태 |
|---|---|---|
| FR-WEB-BGM-NOWPLAYING.1 | 웹판에서 YouTube 곡이 새로 시작되면 오른쪽 위 “재생 중” 카드를 4초간 표시합니다. 카드에 포인터나 키보드 초점이 머무는 동안은 유지합니다. 1280px과 390px 모두 설정을 열면 즉시 카드를 숨깁니다. 음악 바는 곡 정보와 정지를 계속 제공합니다. (UC-WEB-BGM-NOWPLAYING) | Pending |
## 웹판 내장 미니앱 번들 (R35 2단계, 2026-11-20)

| FR-WEB-HOSTED-APPS.1 | 웹판(브라우저) `build:web`은 `dist-web/hosted-apps/`에 `naia-charcard`, `naia-slides`, `ieumoffice`, `cafelua-tarot`의 실제 `index.html`, `app.json`, 아이콘과 자산을 넣습니다. 원본이나 필수 파일을 확보할 수 없으면 빌드가 실패합니다. | Pending |
| FR-WEB-HOSTED-APPS.2 | `/app/` 아래의 앱스토어에서 네 앱을 각각 실행할 수 있습니다. 앱 iframe은 불투명한 출처 샌드박스를 유지하며, 각 앱은 자신의 경로에서 상대 주소로 자산을 읽습니다. 서비스 워커는 앱 문서 요청을 서버로 전달합니다. | Pending |

검증 항목은 `UC-WEB-HOSTED-APPS`에 매핑합니다. 웹 미리보기의 실제 산출물을 Chromium 1280×720·390×844에서 실행합니다.
## 웹판 메인 모델 즉시 전환과 Naia Terra 대화 (R33)

| FR-WEB-MAIN-MODEL-LIVE.1 | 웹 브라우저에서 WebLLM과 Naia 게이트웨이 사이를 전환하면 페이지와 기존 대화를 유지합니다. 저장 뒤 로컬 엔진을 전환하고 다음 채팅 요청은 선택한 공급자로 보냅니다. 저장에 실패하면 오류를 표시하고 엔진 전환을 보류합니다. | Implemented (브라우저 검증 대기) |
| FR-WEB-MAIN-MODEL-LIVE.2 | 웹판에서 WebLLM 모델을 고르면 같은 페이지에서 해당 모델을 로드해 다음 채팅 요청에 사용합니다. | Implemented (브라우저 검증 대기) |
| FR-WEB-MAIN-MODEL-LIVE.3 | 웹판은 HTTP 200 스트림에 응답 데이터가 없으면 공급자 오류를 표시하고 다시 시도할 수 있게 합니다. 에이전트는 본문과 생각이 모두 비어 있는 응답을 빈 답으로 보고합니다. | Implemented (브라우저 검증 대기) |
| FR-WEB-MAIN-MODEL-LIVE.4 | Naia 게이트웨이의 Terra 채팅은 이미지 라우팅 설정이 있는 경우에도 본문과 종료 신호를 스트리밍합니다. 채팅용 공급자 인자에서 이미지 라우팅 설정을 제외합니다. | Done (local) |

개발 게이트웨이 실측(2026-11-19). `gpt-6.1-terra` 스트림은 출력 한도 2,048토큰에서 HTTP 200과 본문 0바이트를 반환했습니다. 추론 필드, 종료 이유, 사용량은 모두 없었습니다. 이전 비스트림 실측에서는 HTTP 500과 `ClientSession._request() got an unexpected keyword argument 'image_routes'`를 반환했습니다. 게이트웨이 참조본의 채팅 요청 조립에서 이미지 라우팅 설정이 Azure 클라이언트까지 전달되는 경로를 확인했습니다. 검증 경로는 `UC-WEB-MAIN-MODEL-LIVE`에 연결합니다.

로컬 검증. Shell Vitest 188건 통과, 에이전트 계약 시험 29건 통과. 게이트웨이 `97f20de3`의 시험 37건 통과. Azure 응답 견본으로 Terra 본문, `stop`과 `[DONE]`, Terra 사용량 기록을 확인했습니다. 개발 게이트웨이에서 수정 후 실제 Terra 응답을 받는지는 미확인입니다.

Playwright 1280×720·390×844와 화면 캡처는 미확인입니다. `heavy-run`이 요구한 디스크 여유 25GiB에 미달해 브라우저 실행 전에 대기가 종료됐습니다.

## 웹판 비주얼 에이전트 공개 주소 (R39, 2026-11-20)

| 요구사항 | 계약 | 상태 |
|---|---|---|
| FR-WEB-VISUAL-AGENT-SLUG.1 | 웹판(브라우저) 프로필 설정은 ‘공유 주소 이름’의 기본값 `naia`와 `https://naia.land/visual-agent/{slug}` 형태의 공개 주소를 보여 줍니다. 기존 개인 공간 경로 `/u/{slug}` 및 오래된 링크의 소유자 확인은 유지합니다. (UC-WEB-VISUAL-AGENT-SLUG) | Done |
| FR-WEB-VISUAL-AGENT-SLUG.2 | 영문 소문자·숫자·하이픈 3~32자를 검증합니다. 유효한 주소를 미리 보고 로그인한 계정의 포털 설정에 이름을 저장합니다. 저장한 주소를 복사하고, 입력이나 저장 오류를 수정하거나 재시도할 수 있습니다. | Done |
| FR-WEB-VISUAL-AGENT-SLUG.3 | 웹 셸은 포털에서 넘긴 `/app/?visualAgent={slug}`의 슬러그를 확인해 브라우저 제목에 표시합니다. 공개 주소를 열면 방문자의 브라우저 설정으로 기존 비주얼 에이전트 화면을 엽니다. | Done |

## 웹판 캐릭터 카드 만들기·파일 추가·적용 (R40)

| 요구 | 내용 | 상태 |
|---|---|---|
| FR-WEB-CHARCARD.1 | 웹판 상단과 모바일 메뉴의 캐릭터 카드는 같은 셸 앱의 목록과 상세를 엽니다. 카드 선택은 그 상세를 앱 안에서 갱신합니다. (UC-WEB-CHARCARD) | Done (local) |
| FR-WEB-CHARCARD.2 | 같은 줄에서 캐릭터 카드를 만들거나 실리태번 V2/V3 PNG·JSON을 추가할 수 있습니다. 목록과 상세에 원본 카드 그림 또는 아바타 그림을 표시합니다. (UC-WEB-CHARCARD) | Done (local) |
| FR-WEB-CHARCARD.3 | 선택된 카드를 적용하는 버튼을 파일 추가 바로 옆에 두고 390×844 첫 화면에서도 접근할 수 있게 합니다. 적용하면 해당 카드로 대화를 시작합니다. (UC-WEB-CHARCARD) | Done (local) |
| FR-WEB-CHARCARD.4 | 웹 설정의 페르소나 탭에서 카드 목록 그림은 48×48픽셀, 선택 카드의 상세 그림은 88×88픽셀 영역에 표시합니다. 상세는 원본 비율을 유지하고 그림이 잘리지 않습니다. 390×844에서 그림과 추가·적용 단추가 설정 영역 안에 들어옵니다. (UC-WEB-CHARCARD) | Done (local) |

기준 재현. 상단 버튼 `WebRuntimeHarnessBar.tsx:191`에서 `land.naia.charcard`를 열면 iframe이 `/hosted-apps/naia-charcard/index.html`을 요청했습니다. `git log -S`로 추적한 최초 URL은 `e0033299`의 `app-store-adapter.ts:449`에 있습니다. `96ba5bf7`은 기본 URL에 `/app/`을 붙였습니다. 로컬 Vite에서는 기본 경로로도 카드 HTML이 제공되지 않아 셸 HTML이 HTTP 200으로 반환됐습니다. 새 웹판은 같은 카드 소스로 개발·빌드 경로를 제공하며 기존 카탈로그 URL보다 셸에 포함된 카드 경로를 사용합니다.

검증. 표적 Vitest 100건과 Playwright 1280×720·390×844 2건 통과. 두 화면에서 PNG 목록·상세와 같은 줄의 만들기·파일 추가·적용을 확인. 캡처 shots/r40-card/R40-1280.png·R40-390.png. /app/ 웹 빌드와 카드 번들 확인.

## 웹판 3D VRM 아바타 선택의 VRoid Hub 링크 (R41)

| 요구 | 내용 | 상태 |
|---|---|---|
| FR-WEB-VRM-HUB.1 | 웹판 아바타 설정은 `3D VRM`에서 `VRoid Hub`를 새 탭으로 열고, `비디오 아바타(NVA)`에서 `NVA 아바타 만들기`를 표시합니다. (UC-WEB-VRM-HUB) | Done (local) |

검증. 표적 Vitest 3건과 Playwright 1280×720·390×844 2건 통과. 키보드로 새 탭을 열고 격리 응답 오류 뒤 원래 설정에서 NVA 선택으로 전환. 캡처 shots/r40-card/R41-1280.png·R41-390.png.

## 웹판 크레딧 금액 표기 (R42)

| 요구 | 내용 | 상태 |
|---|---|---|
| FR-WEB-CREDIT-FORMAT.1 | 브라우저의 상단 잔액, 설정, 모델 가격, 대화 사용량 및 음성 비용에서 크레딧 금액을 `1,234 Cr` 형식으로 표시합니다. 한국어와 영어에서 `약`, `≈`를 크레딧 금액에 붙이지 않습니다. 환산과 결제 계산은 동일합니다. (UC-WEB-CREDIT-FORMAT) | Done (local) |
| FR-WEB-CREDIT-FORMAT.2 | 웹판 크레딧 칩에서 사용량을 새 탭으로 엽니다. 팝업 차단 시 상세 창의 사용량 링크를 Tab으로 찾아 Enter로 새 탭을 열 수 있습니다. 0 Cr에서도 소진 안내와 사용량 링크를 함께 표시하고 링크 글자와 키보드 초점을 읽을 수 있게 합니다. (UC-WEB-CREDIT-FORMAT) | Done (local Vitest, Chromium) |

검증. 표적 Vitest 95건과 Playwright 1280×720·390×844 2건 통과. 한국어·영어 모델 요금과 잔액을 확인하고 조회 실패에서 재시도. 캡처 shots/r40-card/R42-1280.png·R42-390.png.

## 웹판 VRM 발화 입 모양 (R43)

| 요구 | 내용 | 상태 |
|---|---|---|
| FR-WEB-VRM-LIP-SYNC.1 | 웹판에서 TTS 오디오 재생 위치와 음성 구간을 VRM의 `aa`·`ih`·`ou` 등 모음 표정으로 전달합니다. 시스템 음성을 사용할 때는 브라우저가 제공하는 발화 시간과 경계를 사용합니다. (UC-WEB-VRM-LIP-SYNC) | Done (local) |
| FR-WEB-VRM-LIP-SYNC.2 | 재생 종료·중단·오류 뒤 발화용 표정을 해제합니다. 기존 NVA(2D) 음성 재생을 대조해 확인합니다. (UC-WEB-VRM-LIP-SYNC) | Done (local) |

기준 재현. 로컬 브라우저에서 TTS WAV가 0.62초 진행한 동안 VRM 모음 표정 호출은 0건이었습니다. 기존 코드의 문장 타이밍 수신기는 NVA에 연결되어 있었고 VRM 프레임 루프에는 발화 입력이 비어 있었습니다. 웹판 VRM은 현재 문장의 음원 위치·음량과 시스템 음성의 발화 이벤트를 받아 표정을 갱신합니다.

검증. 표적 Vitest 218건과 Playwright 1280×720·390×844 4건 통과. 디코딩한 시험 음원에 맞춰 VRM 모음 표정이 바뀌고 재생 종료·Esc 중단 뒤 해제됨을 확인. 같은 음원으로 데스크톱 NVA 타이밍과 모바일 NVA 말하기 클립을 대조. 캡처 shots/r40-card/R43-1280.png·R43-390.png.

## 웹판 Naia 모델 적용 시 계정 인증 유지 (R45)

| 요구 | 내용 | 상태 |
|---|---|---|
| FR-WEB-MAIN-MODEL-AUTH.1 | 브라우저 두뇌 설정의 적용은 시작 시와 동일하게 `keys`에서 `nextain`을 제외합니다. Naia 계정 열쇠 갱신은 `sendAuthUpdate` 경로를 사용하고 다른 공급자의 빈 API 키는 명시 해제로 전달합니다. (UC-WEB-MAIN-MODEL-AUTH) | Done (local) |
| FR-WEB-MAIN-MODEL-AUTH.2 | 로그인 상태에서 Naia Terra와 Luna를 각각 적용한 직후 새로고침 없이 보낸 메시지가 게이트웨이 인증 헤더와 함께 전송되고 스트리밍 답이 대화에 표시됩니다. 1280×720과 390×844에서 확인합니다. (UC-WEB-MAIN-MODEL-AUTH) | Done (local) |

기준 재현. 셸 `b92532b7`의 `SettingsTab.tsx:4401`은 `nextain`에 빈 API 키를 보냈습니다. 에이전트 `4a5af43`의 `uc1-wiring.ts:22`는 공급자 항목 전체를 덮어써 계정 키를 지웠고, `agent-worker.ts:262`에서 인증 오류가 났습니다. 수정 전 셸 회귀 시험 1건과 에이전트 계약 시험 2건이 이 경로에서 실패했습니다.

검증. 셸 표적 Vitest 58건, 에이전트 표적 Vitest 61건, Playwright 2건이 통과했습니다. 두 폭에서 적용 완료, 응답 대기 중 중단 버튼, 키보드 전송과 화면 새로고침 없는 Terra·Luna 응답을 확인했습니다. 게이트웨이는 격리된 스트림 응답을 제공했고 각 요청의 `X-AnyLLM-Key`와 모델 ID를 검증했습니다. 캡처 `bundle-runs/r45-shots/R45-1280.png`·`R45-390.png`.

## 웹판 모델 준비 오류 중 입력칸의 뷰포트 배치 (R44)

| 요구 | 내용 | 상태 |
|---|---|---|
| FR-WEB-CHAT-MODEL-ERROR.1 | 브라우저의 로컬 모델 준비가 실패해도, 열린 대화창의 입력칸 전체가 1280×720과 390×844에서 처음 열 때와 크기를 바꾼 뒤 모두 화면 안에 있고 대화창 바닥에 붙습니다. (UC-WEB-CHAT-MODEL-ERROR) | Done (local) |
| FR-WEB-CHAT-MODEL-ERROR.2 | 오류 안내와 자세한 내용은 대화 영역 안에서 읽거나 스크롤할 수 있습니다. 다시 시도와 자세히 보기 기능을 사용할 수 있고 모델 준비 성공 시 채팅 배치는 기존 위치를 유지합니다. (UC-WEB-CHAT-MODEL-ERROR) | Done (local) |
| FR-WEB-CHAT-MODEL-ERROR.3 | 정식 웹판은 기기 대화를 시작할 수 없으면 한국어와 영어로 알리고, 입력칸과 전송을 막으면서 기존 초안을 보존합니다. 같은 기기 모델을 다시 시도하거나 오류에서 호환 모델을 명시 선택하는 동안 페이지를 다시 열지 않고 현재 대화의 초안을 보존하며, 준비 중 전송을 막고 다시 실패하면 오류를 표시합니다. 명시한 모델의 로컬 선호값은 저장하고 Worker 시작 전 계정·대화·모델이 바뀐 뒤 늦게 끝난 GPU 확인은 반영하지 않습니다. 로그인 단추로 계정 로그인에 진입할 수 있고, 로그인한 사용자는 잔액이 확인된 뒤 클라우드 모델을 적용할 수 있습니다. 잔액이 없거나 확인·적용에 실패하면 입력칸 위에 이유를 표시합니다. (R21-2) | Done (local) |

R21-2 검증. 표적 Vitest에서 로그인 진입과 복귀, 잔액에 따른 분기, 적용 실패 후 재시도, 초안 보존과 클라우드 모델로의 전송을 확인했습니다. R44의 1280×720·390×844 배치 단정은 유지했고 입력이 잠기는 동안에도 초안이 보이는지 확인하도록 갱신했습니다. 이번 작업의 실 브라우저 배치는 미확인입니다.

기준 재현. `ChatArea.tsx:5970`의 모델 오류 카드는 입력 영역 위에 놓입니다. `b92532b7`의 `web-mode.css:1556`과 `:1560`에서 메시지 영역의 4rem 최소 높이와 오류 카드가 함께 축소를 막았고, `:823`의 접힌 세로 대화창에는 오류 카드 몫의 높이가 없었습니다. 오류가 있을 때 두 스크롤 영역을 줄일 수 있게 하고 접힌 세로 대화창에 오류 안내 공간을 확보했습니다.

로컬 Chrome에서 GPU 어댑터를 반환하지 않도록 해 실제 모델 준비 오류를 만들었습니다. 제보 환경의 시작값은 861px·913px였고, 아래 값은 수정 전후 로컬에서 같은 방법으로 측정한 입력칸의 상단과 하단입니다.

| 화면과 경로 | 수정 전 상단 / 하단 | 수정 후 상단 / 하단 |
|---|---|---|
| 1280×720 처음 열기 | 652.50 / 737.67px | 626.83 / 712px |
| 390×844 처음 열기 | 778 / 838px | 778 / 838px |
| 390×844에서 1280×720으로 변경 | 652.50 / 737.67px | 626.83 / 712px |
| 1280×720에서 390×844로 변경 | 904 / 964px | 778 / 838px |

오류 상세를 연 채 크기를 변경해도 입력 영역은 대화창 바닥에 붙었습니다. 준비 완료 상태의 입력칸 위치는 두 폭 모두 기준과 일치했습니다. 오류 상태 캡처 `bundle-runs/r44-shots/R44-1280.png`·`R44-390.png`.

표적 Vitest 120건과 Playwright 2건이 통과했습니다. 수정 전 1280×720 Playwright 회귀 시험은 입력칸 하단이 720px를 넘는 값 737.67px를 검출했습니다. 수정 후 두 폭 및 양방향 크기 변경에서 다시 시도 버튼에 초점을 둘 수 있었고, Enter로 오류 상세를 열고, 입력칸에 초안을 작성할 수 있었습니다.

## 웹판 기기 모델 상태 한 줄 표시 (R21-5)

| 요구 | 내용 | 상태 |
|---|---|---|
| FR-WEB-CHAT-MODEL-SUMMARY.1 | 390×844와 1280×720 대화창에서 준비된 기기 모델은 기본·호환 여부를 쉬운 이름 한 줄로 표시합니다. 정확한 이름과 기기 사양은 상태 줄을 열어서 확인합니다. 모델 준비 중에도 상태와 진행률을 쉬운 말로 표시합니다. (UC-WEB-CHAT-MODEL-SUMMARY) | Done (local) |

검증. 표적 Vitest에서 상태 줄의 진행률·기본 이름·호환 이름과 접힌 상세의 가시성을 확인했습니다. R44에 상태 한 줄, Enter로 상세 열기, 입력칸 배치 단정을 추가했습니다. 두 폭의 실 브라우저 배치는 미확인입니다.

## 웹판 Naia 대화 비용 전달 (R47)

| 요구 | 내용 | 상태 |
|---|---|---|
| FR-WEB-USAGE-COST.1 | 브라우저 워커는 Naia 게이트웨이의 마지막 SSE `usage.cost`가 유한한 0 이상 숫자일 때 USD 비용으로 전달합니다. 턴 비용은 호출별 비용의 합이며 누락·무효인 호출에는 기존 토큰 단가를 적용합니다. 화면은 1 USD를 1,000 Cr로 환산합니다. (UC-WEB-USAGE-COST) | Done (local) |

## 웹판 아바타 영상 다운로드와 재시도 (R48)

| 요구 | 내용 | 상태 |
|---|---|---|
| FR-WEB-AVATAR-CLIP.1 | 브라우저는 대기 클립을 개별적으로 먼저 요청하고 같은 URL의 바이트를 영상 재생과 발화 스테이지에서 공유합니다. 다운로드 또는 디코더 실패 시 300ms 뒤 한 번 재시도하며, 받은 Blob이 있으면 재사용합니다. 재시도까지 실패하면 기존 오류 처리로 이어집니다. (UC-WEB-AVATAR-CLIP) | Done (local) |

## 웹판 무료 크레딧 가입 안내와 대화 전 차감·무료 안내 연결 (R21-3)

| 요구 | 내용 | 상태 |
|---|---|---|
| FR-WEB-CREDIT-CONTEXT.1 | 정식 웹판 비로그인 상태에서 로그인 단추 근처(상단 하네스 바 기본 화면·모바일 메뉴·로그인 안내 모달·설정 웹 계정·웹 로그인 화면)에 가입 시 무료 200 Cr 지급과 클라우드 대화 비용이 답 길이에 따라 달라진다는 한 줄 안내를 한국어·영어 등 다국어로 표시합니다. 코드에 정적 클라우드 단가를 두지 않으며 금액·차감 규칙은 바꾸지 않습니다. (UC-WEB-CREDIT-CONTEXT) | Done (local) |
| FR-WEB-CREDIT-CONTEXT.2 | 정식 웹판 대화 입력칸 바로 위에 클라우드 모델(`nextain`) 첫 메시지 전송 직전 한 번만 답마다 Cr 차감 및 남은 Cr(`남은 Cr N`, 잔액 미확정 시 차감 안내만) 한 줄을 표시하고, 닫거나 첫 클라우드 전송 시 브라우저 저장소에 기억해 다시 보이지 않습니다. 내 기기 모델(`webllm`) 준비·대화 중(오류·초기 설치 제외)에는 `무료` 안내를 표시합니다. (UC-WEB-CREDIT-CONTEXT) | Done (local) |

## 웹판 좁은 설정 탭 잘림 방지와 생각 세기 쉬운 이름 표기 (R21-8)

| 요구 | 내용 | 상태 |
|---|---|---|
| FR-WEB-SETTINGS-TABS-THINKING.1 | 모바일 및 좁은 세로 화면(390×844 포함)의 `.settings-tab-bar`는 우측 닫기 단추 영역(`margin-right: 44px`)을 침범하지 않으면서 탭 여백·글자 크기를 줄이고 `flex-wrap: wrap`을 허용하여 마지막 탭(`일반`/`General`) 이름이 잘리지 않게 표시합니다. (UC-WEB-SETTINGS-TABS-THINKING) | Done (local) |
| FR-WEB-SETTINGS-TABS-THINKING.2 | 두뇌 설정의 생각 세기 선택기에서 `"xhigh"` 단계는 개발 식별자 원문 대신 `settings.thinkingLevelXhigh`(한국어 `매우 높음`, 영어 `Very High` 등 14개 로케일)로 표시하며 저장·전송 값은 기존 `"xhigh"`를 유지합니다. (UC-WEB-SETTINGS-TABS-THINKING) | Done (local) |

## 웹판 캐릭터 카드 저장·임시 보관 쉬운 안내 문구 (R21-6)

| 요구 | 내용 | 상태 |
|---|---|---|
| FR-WEB-CHARCARD-STORAGE-COPY.1 | 캐릭터 카드 앱(`CharCardApp`)과 패키지 설명은 `IndexedDB` 등 개발 용어를 노출하지 않고, 정상 보관(`indexeddb`·`host`) 상태에서는 브라우저에 저장되며 브라우저 기록을 지우면 사라진다는 문구를 한국어·영어로 안내합니다. (UC-WEB-CHARCARD-STORAGE-COPY) | Done (local) |
| FR-WEB-CHARCARD-STORAGE-COPY.2 | 캐릭터 카드 보관함을 쓸 수 없는 임시 보관(`memory`) 상태에서는 상단의 브라우저 영구 저장 문구를 표시하지 않고, 작업 단추 아래 상태 배너(`role="status"`)에서 새로 고침하거나 창을 닫으면 사라진다는 점을 분명히 알립니다. (UC-WEB-CHARCARD-STORAGE-COPY) | Done (local) |

## 웹 로그인 안내 카드의 테마 적용

| ID | 요구사항 | 상태 |
|---|---|---|
| FR-WEB-LOGIN-PROMPT-THEME.1 | 웹 로그인 안내 카드가 셸의 공통 카드·테마를 따르며 진입 조건, 로그인, WebGPU 로컬 계속, 닫기, 키보드 접근과 인증 뒤 닫힘을 유지한다. (UC-WEB-LOGIN-PROMPT-THEME) | Done (local) |

## Safari 웹판 Chrome 안내

| 요구 | 내용 | 상태 |
|---|---|---|
| FR-WEB-MAC-SAFARI-CHROME.1 | 정식 웹판의 macOS·iPadOS(데스크톱 UA 포함)·iOS Safari 첫 화면, 로그인 필수 화면 및 **로그인 후 메인 화면**(`showMacSafariNotice={true}`)에 아바타 등 일부 기능 제한과 Chrome 권장 안내, 현재 주소를 기존 Chrome에서 여는 설명, 키보드로 접근 가능한 `https://www.google.com/chrome/` 링크 및 닫기(`×`) 버튼(`data-testid="mac-safari-notice-dismiss"`)을 표시한다. 닫기 버튼 클릭 시 `sessionStorage` 키 `"naia.safariNotice.dismissed"`에 `"1"`을 저장해 현재 탭 세션 동안 재노출을 막으며 스토리지 예외 시 메모리 상태로 안전하게 폴백한다. `reserveMenuSpace`일 때도 닫기 버튼이 우측 메뉴와 겹치지 않도록 배치한다. 강제 이동이나 로그인·로컬·클라우드 사용 차단은 없다. `isSafariBrowser`로 판별하며 기존 `isMacSafari` export는 하위 호환을 유지한다. Chromium 계열(`Chrome`/`CriOS`/`Edg`/`EdgiOS`/`OPR`/`Opera`/`Vivaldi`/`Brave`/`SamsungBrowser`/`Whale`), `Firefox`/`FxiOS`, `DuckDuckGo`, 앱 내장 WebView, 비-Apple 플랫폼, Tauri 데스크톱 및 키오스크는 제외한다. (UC-WEB-MAC-SAFARI-CHROME) | Done (local; Vitest + Chromium navigator 모의) |

검증: 국소 Vitest(`mac-safari-notice.test.tsx`, `mac-safari-notice-render.test.tsx`)로 macOS·iPadOS·iOS Safari 감지, 비-Safari/WebView/비-Apple 제외, 로그인 후 유지, 닫기 버튼·`sessionStorage` 영속·예외 안전성, 전 로케일 문구 정합성을 확인했습니다. 실제 Safari 및 GPU 동작은 확인하지 않았습니다.

## Markdown 뷰어 테이블 대비 강화

| 요구 | 내용 | 상태 |
|---|---|---|
| FR-MARKDOWN-TABLE-CONTRAST.1 | Markdown 미리보기(`.workspace-editor__preview`)의 `table`, `th`, `td`, `tbody tr:nth-child(even)`, `tbody tr:hover`에 다크 테마·프로젝터 환경에서도 셀과 헤더가 선명하게 구분되도록 외곽선·셀 테두리(`rgba(255, 255, 255, 0.18~0.24)`), 헤더 배경(`rgba(255, 255, 255, 0.10)`) 및 하단 2px 구분선(`rgba(255, 255, 255, 0.34)`), `display: table; width: 100%; border-collapse: collapse`를 적용하며 기존 Mermaid 렌더링(`.workspace-markdown__mermaid`)은 회귀 없이 유지한다. (UC-MARKDOWN-TABLE-CONTRAST) | Done (local; Vitest) |
## 기능 요구사항 (FR) — 0.2.4 Windows 수정

| ID | 요구사항 | 출처 시나리오 | 검증(P02) | 상태 |
|---|---|---|---|---|
| **FR-FIX-024-I1** | Windows 스토어 창 생성 Tauri 명령은 비동기로 실행하고 기존 URL 검증과 단일 창 동작을 유지한다. NSIS 설치/삭제는 설치 경로 내부의 실행 파일만 종료한 뒤 파일을 교체한다. 저장 배경이 없거나 빈 문자열·공백이면 강변 해돋이, 부재 시 이전 기본 배경을 사용한다. 온보딩도 같은 순서를 따르며 둘 다 없으면 첫 배경을 사용한다. 저장된 기존 배경 선택은 보존하고 목록에 없으면 임의로 교체하지 않는다. 옛 버전의 기본 배경은 ADK에서 유지한다. | UC-FIX-024-I1 | T6, T7; `packages/shell/src/lib/__tests__/background-selection.test.ts`, 설치 훅 소스 검사 `packages/shell/scripts/__tests__/platform-matrix.test.ts`, `packages/shell/e2e-tauri/specs/app-store-window.spec.ts`; Rust 창 명령 소스 회귀 시험은 확인되지 않음, Windows 설치 검증 대기 | P04 진행 중 |

## 기능 요구사항 (FR) — 0.2.5 직접 시험 대응

후보에 이미 있는 동작은 코드 확인 뒤 적은 요구 후보이고, 앱 통합 항목은 출시 목표다. 상태는 실기 통과를 뜻하지 않는다. 시험 번호와 누를 순서·실패 기준은 `user-scenarios.md`의 같은 번호에 둔다. T1~T11은 출시 계획 6-1절, UT·IT·E2E는 앱 통합 계획의 단위·통합·설치부터 닫기까지 시험이다.

| ID | 요구사항 | 출처 시나리오 | 검증(P02) | 상태 |
|---|---|---|---|---|
| **FR-025.1** | 유튜브 자막 선택이 없으면 끄고, 음악 막대의 자막 단추로 전환·저장하며 좁은 화면에서도 조작한다. | UC-025-01 | T1; `BgmPlayer.test.tsx`, `e2e/nva-prebaked.spec.ts` | 후보·실기 미검증 |
| **FR-025.2** | 음악 조작 막대 자체에 초점이 있을 때 스페이스·K는 재생 전환, 좌우는 5초 이동, 상하는 음량 5% 조절, N·P는 곡 전환이다. 연속 이동을 누적하고 입력칸을 가로채지 않는다. | UC-025-02 | T2; `BgmPlayer.test.tsx` | 후보·실기 미검증 |
| **FR-025.3** | 아바타 조작은 저장된 선택이 없으면 접고 펼침 선택을 저장·복원한다. NVA는 펼친 조작에서 확대·축소·이동·초기화를 제공하고 일반 입체 아바타의 회전도 보존한다. 인공지능과 음성을 각각 켜고 끌 때 그림이 바뀌며 꺼진 그림에 빗금이 보인다. | UC-NVA-CAMERA-GESTURE-1022 | T10 직접 시험; `AiControlBar.test.tsx`의 `shows accessible AI and TTS icons with an off slash`, `e2e/nva-prebaked.spec.ts` | 후보·실기 미검증 |
| **FR-025.4** | 기존 프로젝트 앱의 표시 이름과 그림을 대시보드로 바꾸고 프로젝트 선택과 기존 화면을 유지한다. | UC-025-03 | T3; `ProjectsApp.test.tsx` | 후보·실기 미검증 |
| **FR-025.5** | 내장 브라우저는 유효한 선택 ADK의 `downloads`에 제안 경로의 파일 이름만 저장한다. `../report.pdf`는 `downloads/report.pdf`, 파일 이름이 없는 `../`는 `downloads/download`로 저장하고 중복 이름에는 번호를 붙인다. ADK 경로 확인·폴더 생성·경계 검사 등 목적지 설정 실패 시 브라우저 기본 위치를 사용한다. 리눅스에서 기본 경로를 파일 주소로 바꿀 수 없으면 내려받기를 거절한다. | UC-025-04 | T4 정상 파일·중복 직접 시험; `browser_webview.rs`의 `skips_a_broken_symlink_in_the_download_folder`(유닉스), `confines_suggested_names_to_download_folder`, `rejects_invalid_adk_directory`, `rejects_downloads_symlink_outside_adk`(유닉스), `rejects_unconvertible_default_download_destination`(리눅스), `chooses_adk_download_folder_and_numbers_collisions`. 설정 실패 뒤 기본 위치 대체 연결은 자동 시험 없음, 남은 위험 | 후보·실기 미검증 |
| **FR-025.6** | 새 ADK 기본 자산의 기대 목록은 입체 아바타 2, NVA 3, 배경 6, 음악 3이며 음악에 한국어 라디오 한 곡과 영어 한 곡이 포함된다. 기존 사용자 선택과 추가 자산을 보존한다. | S-ADK-SOURCE, UC-025-05 | T5; `adk-assets-e2e.test.ts` | 후보·실기 미검증 |
| **FR-025.7** | 0.2.5 소개 글은 판번호와 자막·음악·아바타·대시보드·내려받기 변경 및 나이아 라디오 노래 한국어 한 곡·영어 한 곡을 후보에 맞게 설명한다. 뺀 교육 앱인 블랙잭 코딩 수업·공공 인공지능 전환(AX) 강의가 출시 대상으로 소개되면 실패다. | UC-025-06 | T11; `releases/v0.2.5.yaml` 대조 | 후보·검토 필요 |
| **FR-025.8** | 슬라이드 0.1.2를 설치해 PDF 페이지 이동·발표 음성 시작/정지·녹화 및 재생을 할 수 있다. | UC-025-07 | UT-01: `slides-center-area.test.tsx`의 내장 슬라이드 모의 PDF 1→2쪽 이동; IT-01 전체 시험 없음. 관련 부분: `slides-files-bridge.test.ts`의 파일 연결; E2E-01, T8 | 설치 앱의 PDF 열기·쪽 이동과 실기 미검증 |
| **FR-025.10** | 타로 0.1.4는 공개한 카드 순서에 맞춰 답하고 원문 낭독을 완료·취소하며 닫은 뒤 소리를 멈춘다. | UC-025-09 | UT-02 카드 순서는 앱 저장소 몫; IT-02 일부: `packages/shell/src/apps/__tests__/installed-app-host-bridge.test.ts`의 낭독 요청·취소와 취소 결과 전달, `packages/shell/src/components/__tests__/ChatArea.installed-app.test.tsx`의 문장별 완료 대기 및 낭독 완료·취소·실패; E2E-02, E2E-05 | 타로 0.1.4 낭독 연결·카드 순서·실기 미검증 |
| **FR-025.11** | 이음오피스 0.1.0 소개 앱은 표시된 내려받기 주소를 복사하고 나이아 연결 준비 중을 표시한다. 셸은 `clipboard.write` 권한을 받은 설치 앱의 iframe에만 `clipboard-write`를 위임한다. 사용자 활성화 요구 여부는 WebView 엔진 정책을 따르며 셸이 따로 강제하지 않는다. `clipboard-read`는 위임하지 않는다. | UC-025-10 | UT-03 탭·복사 안내는 앱 저장소 몫; IT-03 일부: `packages/shell/src/apps/__tests__/generic-installed-slides.test.tsx`의 iframe 쓰기 위임·읽기 미위임; E2E-03 | 통합·실기 미검증 |
| **FR-025.12** | 캐릭터 카드 0.1.0의 선택 설정을 역할극에 전달하고 카드 → 슬라이드 → 일반 대화 전환과 닫기 때 문맥을 교체·해제하며 전환 뒤에도 열린 슬라이드 자료를 보존한다. | UC-025-11 | UT-04: `card-parser.test.ts`, `prompt-builder.test.ts`; IT-04: `ChatArea.test.tsx` (`chat-area-cases-01.tsx`); UT-06·IT-06: `GenericInstalledApp.context.test.tsx`, `app-loader.test.ts`, `ChatArea.test.tsx` (`chat-area-cases-01.tsx`); E2E-04·06 실기 대기 | 자동 시험은 카드 문맥·연결기·도구 제한을 검증하며 설치 슬라이드의 실제 자료 보존과 실기는 미검증 |
| **FR-025.13** | 같은 후보에서 기기별 기존 기능과 네 앱의 서명·판·설치 및 회귀 결과를 확인하고 실패·미실시를 구분한다. 공용 연결의 질문·언어·낭독 취소를 확인한다. 교육 앱인 블랙잭 코딩 수업과 공공 인공지능 전환(AX) 강의는 이번 판에서 뺀다. | UC-025-12 | UT-05: `installed-app-host-bridge.test.ts` 권한·앱 ID·출처, 위조 창은 IT-05에서 확인; IT-05: `ChatArea.installed-app.test.tsx` 질문·낭독 취소·언어·위조 창(모델·음성 모의); UT-07·IT-07 전체 시험 없음. 관련 부분: `app-loader.test.ts`, `installed-app-loader-boundary.test.tsx`의 모의 서명 상태·도구 제한; T8, T9, E2E-05, E2E-07 | 네 앱의 서명 목록·개발 스토어 설치 및 복구와 실기 미검증 |
### 설치 앱 공용 연결 및 설치 화면 (UC-INSTALLED-APP-HOST)

| ID | 요구사항 | 상태 |
|----|----------|------|
| FR-INSTALLED-HOST.1 | 선언된 권한과 iframe 출처를 확인하여 설치 앱 질문을 선택 모델로 전달하고 앱 ID·요청 ID에 맞는 응답 또는 모든 조기 종료 사유를 돌려준다. 질문 길이를 제한한다. | 구현, 실기 대기 |
| FR-INSTALLED-HOST.2 | 권한을 선언한 설치 앱의 낭독·취소와 결과 및 셸 언어의 초기·변경 전달을 지원한다. Slides 연결을 유지한다. | 구현, 실기 대기 |
| FR-INSTALLED-HOST.3 | 설치 대화상자에서 스토어 다국어 이름·설명과 썸네일을 표시하고 매니페스트에 보존한다. 기본·빈 정보·진행·성공·오류·좁은 폭에서 상태, 복구, 키보드 접근성을 확인한다. | 구현, 실기 대기 |

시험: `packages/shell/src/components/__tests__/ChatArea.installed-app.test.tsx` — 설치 앱 질문·낭독과 실시간 음성 모델 거절 한국어·영어; 설치 앱 iframe과 대화창을 함께 렌더해 질문·응답, 낭독 취소, 언어 변경과 위조 창 거절을 확인한다(모델·음성 장치는 모의); `packages/shell/src/apps/__tests__/installed-app-host-bridge.test.ts` — 공용 연결 권한·출처·메시지; `packages/shell/src/apps/__tests__/installed-app-loader-boundary.test.tsx` — 필터된 도구 등록 및 권한 변경 반영.

검수 1차 (UC-INSTALLED-APP-HOST): 중복 ask/speak ID에 duplicate_id를 즉시 반환하고 기존 요청을 유지한다. 앱 질문은 기존 채팅 기록 없이 전송하고 채팅에 앱 이름을 표시하며 이후 사용자 기록에서 앱 턴을 제외한다. 설치 가능한 권한 정보를 다국어로 고지하며 미제공이면 생략한다. 매니페스트 썸네일은 HTTPS만 보존한다. 상태: Done.

## 기능 요구사항 (FR) — 앱 전체 글자 크기 (2026-11-05)

| ID | 요구사항 | 출처 시나리오 | 검증(P02) | 상태 |
|---|---|---|---|---|
| **FR-UI-FONT-SCALE.1** | 설정 › 일반 탭에 `글자 크기` 라디오 그룹(작게 0.9·보통 1.0·크게 1.25·아주 크게 1.5, 기본 보통)을 둔다. 선택은 즉시 `<html>`의 CSS 변수 `--ui-font-scale`과 `data-ui-font-scale`로 적용하고, 테마와 같은 경로(`saveConfig` → `naia-config` 캐시 → `ui-config.json` 최상위 `uiFontScale`)로 저장하며 agent config.json에는 넣지 않는다. 시작과 설정 하이드레이션 뒤에 다시 적용한다. 열네 로케일에 문구를 둔다. | UC-UI-FONT-SCALE-20261105 | `ui-font-scale.test.ts`; `SettingsTab.test.tsx`; `adk-store.test.ts`; `e2e/ui-font-scale.spec.ts` | Done |
| **FR-UI-FONT-SCALE.2** | 배율은 CSS `zoom`이 아니라 글자 크기에만 적용한다: 셸 스타일시트(`global.css`, `projects.css`, `slides.css`)의 px/rem `font-size`는 `calc(<값> * var(--ui-font-scale, 1))`로 쓰고, 인라인 숫자 글자 크기는 같은 식을 만드는 `scaledFontSize()`를 쓴다. em·%는 부모를 따라 한 번만 커진다. 터미널(xterm)·편집기 확대와 캔버스 글자는 각자 확대 설정을 따르므로 제외한다. | UC-UI-FONT-SCALE-20261105 | `ui-font-scale.test.ts` 스타일시트 계약 | Done |
| **FR-UI-FONT-SCALE.3** | BGM 앱 패널 위치는 순수 함수 `computeBgmAppPosition`으로 계산해 가로·세로 모두 창 안(여백 8px)으로 가두고 창 크기 변경·글자 배율 변경 때 다시 계산한다. 상단 앱 막대에서 음악 막대는 줄어들 수 있고(앱 단추 영역 최소 폭 보장), 설정 탭 줄은 넘치면 줄바꿈한다. BGM 패널 플레이리스트 `<select>`와 `<option>`은 어두운 패널 배경에 맞는 색을 명시한다(midnight 흰 글자·흰 배경 수정). | UC-UI-FONT-SCALE-20261105 | `bgm-app-position.test.ts`; `e2e/ui-font-scale.spec.ts` | Done |

## 기능 요구사항 (FR) — macOS 데스크톱 NVA 복구 및 품질 4건 수리 (2026-11-16)

| ID | 요구사항 | 출처 시나리오 | 검증(P02) | 상태 |
|---|---|---|---|---|
| **FR-MACOS-QUALITY.1** | 데스크톱(`!isWebMode()`)에서도 `shouldUseStackedAlpha()` 기반 `stacked_alpha` H.264 MP4 합성을 활성화하고, `toLocalBlobUrl()`이 반환하는 `blob:` URL에서도 `video.dataset.naiaStackedAlpha` 및 해석 경로로 상하 알파 합성을 유지한다. VP9+Alpha `.webm`을 지원하지 않는 WebKit(`WKWebView`/Safari) 환경에서는 매니페스트 `stacked_alpha` 또는 동반 `.stacked.mp4`·번들 `/nva/<bundle>/*.stacked.mp4`·크로마키 `.mp4` 후보로 자동 폴백하며, 모든 후보 디코드 실패 시 `onPlaybackFailure`로 오류 상태를 보고한다. `vite.config.ts` 데스크톱 공개 에셋 복사 규칙은 `public/nva` 존재 시 매니페스트와 `.stacked.mp4`·정적 포스터 폴백 파일을 보존한다. | UC-MACOS-NVA-AND-QUALITY-20261116 | `macos-nva-fallback.test.ts`; `VideoAvatarCanvas.test.tsx`; `prebaked-renderer.test.ts` | Done |
| **FR-MACOS-QUALITY.2** | `packages/shell/src-tauri/Info.plist`(`NSMicrophoneUsageDescription`)와 최소 권한 `entitlements.app.plist`(`com.apple.security.device.audio-input`, JIT 권한 미포함)를 추가하고 `platform-matrix.json` `os.darwin.installer.macOS`에 연결하여 macOS Hardened Runtime TCC 마이크 권한 요청이 정상 작동하도록 한다(`node` 전용 JIT 엔타이틀먼트 `entitlements.plist`와 분리 유지). | UC-MACOS-NVA-AND-QUALITY-20261116 | `platform-matrix.test.ts` | Done |
| **FR-MACOS-QUALITY.3** | macOS `Cmd+Q` 종료처럼 `WindowEvent::Destroyed` 없이 `RunEvent::ExitRequested`·`RunEvent::Exit`로 직행하는 경로에서도 `agent-core`, `bgm-server`, `cascade`, `voxcpm2`, `gateway`, `ollama_runtime`, `ego_host` 등 소유 사이드카 프로세스가 멱등(1회) 정리되도록 공통 종료 헬퍼를 연결하고, Dock 아이콘 재클릭(`RunEvent::Reopen`) 시 숨겨진 메인 창을 복원한다. | UC-MACOS-NVA-AND-QUALITY-20261116 | `packages/shell/src-tauri/src/lib.rs` 단위 시험 | Done |
| **FR-MACOS-QUALITY.4** | `global.css`의 `@font-face` `"KoreanUI"` 및 전역 글꼴 스택에서 `"Pretendard"`, `"Apple SD Gothic Neo"`, `-apple-system`이 구형 나눔고딕 및 일본어/중국어 한자 글꼴보다 먼저 선택되도록 교정하고, macOS Retina 환경에서 VRM WebGL `devicePixelRatio` 상한을 `1.5`로 제한해 과부하를 줄인다. | UC-MACOS-NVA-AND-QUALITY-20261116 | `macos-nva-fallback.test.ts` | Done |
| **FR-MACOS-QUALITY.5** | `broadcast.rs`의 기본 화면 캡처 소스와 PipeWire 오디오 싱크·링크 명령을 `target_os = "linux"`로 한정하여 macOS에서 Linux 전용 PipeWire/Portal 경로가 호출되지 않게 막고, `resolve_ffmpeg_path_from`·`validate_ffmpeg_executable`·`slides_recording_start`에서 30바이트 개발용 자리표시(`#!naia-ffmpeg-dev-placeholder`) 실행을 원천 차단한다. | UC-MACOS-NVA-AND-QUALITY-20261116 | `packages/shell/src-tauri/src/broadcast.rs` 단위 시험 | Done |

## FR-AX-HANGUL — 한글 원본과 제출 양식

| 요구사항 | 검증 |
| --- | --- |
| FR-AX-HANGUL.1 브라우저 파일 선택기에서 추가한 HWP5 원본은 개인 OPFS에서 읽기 전용으로 열리고 새로고침 뒤에도 바이트가 보존된다. 나이아 문서 도구는 본문과 표를 반환한다. | UC-AX-HANGUL, ax-hwp.test.ts, ax-dashboard.test.tsx, ax-hangul-documents.spec.ts |
| FR-AX-HANGUL.2 승인 Markdown의 본문과 표의 값 셀을 기존 HWPX 양식에 대응시킨다. 날짜와 합계는 승인 값을 사용한다. 양식과 기존 제출본은 보존하고, 대응에 실패하면 제출 파일을 만들기 전에 오류를 반환한다. | UC-AX-HANGUL, ax-hwp.test.ts, model-facing-tools.contract.test.ts, ax-hangul-documents.spec.ts |
| FR-AX-HANGUL.3 사용자가 브라우저에서 내려받은 HWPX를 다시 열어 수정한 값과 양식을 확인할 수 있다. | UC-AX-HANGUL, ax-hangul-documents.spec.ts |
| FR-AX-HANGUL.4 저장 완료는 요청한 문서와 편집본에만 적용된다. 문서를 옮겼다가 다시 열어도 미저장 편집이 유지된다. 다운로드와 웹 변환은 요청 시점의 본문을 저장한 뒤 사용하고, 쓰기에 실패하면 편집을 유지한다. 상태: Done. | UC-AX-HANGUL, ax-dashboard.test.tsx, ax-hangul-documents.spec.ts |

## 12월 19일 오전 화면 대조

완료 표시는 로컬 웹 빌드와 비로그인 검증 기준이다. 개발 서버 합본, 로그인 후 사용, 배포 승인은 별도 확인한다.

| ID | 요구사항 | 시나리오 | 검증(P02) | 상태 |
|---|---|---|---|---|
| FR-WEB-COMPANION-1219.1 | 대화·기록과 새 대화에 집중하도록 상단을 줄인다. 상세 아바타 조작은 대화와 휴대폰 메뉴 양쪽에서 정리한다. | UC-WEB-COMPANION-1219 | ChatArea.companion, AppMainContent.companion | Done |
| FR-WEB-COMPANION-1219.2 | 아바타 설정에서 표시·숨김·확대·축소·3D 회전·이동·초기화와 말하기를 조정한다. | UC-WEB-COMPANION-1219 | AvatarCompanionControls | Done |
| FR-WEB-COMPANION-1219.3 | 더보기에서 AI 참견과 대화창 크기 두 가지를 선택하고 닫은 뒤 초점을 돌려준다. 방송 등 기기별 기능의 지원 조건은 유지한다. | UC-WEB-COMPANION-1219 | ChatHeaderOverflow | Done |
| FR-WEB-SETTINGS-REDESIGN-1219.1 | 선택한 설정과 같은 화면에서 분류·본문·저장과 닫기를 구분한다. | UC-WEB-SETTINGS-REDESIGN-1219 | SettingsRedesign1219 | Done |
| FR-WEB-SETTINGS-REDESIGN-1219.2 | 좁은 창에서는 여러 줄로 탐색하고 긴 본문을 별도로 스크롤한다. 아바타와 카드 복귀 경로는 유지한다. | UC-WEB-SETTINGS-REDESIGN-1219 | SettingsRedesign1219, SettingsTab.nva-open-url | Done |
| FR-WEB-SETTINGS-REDESIGN-1219.3 | 동봉된 파일과 유지되는 항목을 미리 본 뒤 적용한다. 취소·오류 때 이전 선택을 보존한다. | UC-WEB-SETTINGS-REDESIGN-1219 | CharacterThemePreview1219, ThemePreviewArtwork | Done |
| FR-WEB-SETTINGS-REDESIGN-1219.4 | 분류를 바꿔도 이전 저장 형식과 권한을 유지하고 이전 탭의 조작이 남지 않는다. | UC-WEB-SETTINGS-REDESIGN-1219 | SettingsTab, SettingsRedesign1219 | Done |
| FR-SOUND-1219.1 | ‘음악’에 ‘Y뮤직’과 ‘내 음악’을 표시하고 외부 재생기의 원본 표기와 곡 정보는 보존한다. | UC-SOUND-1219 | BgmSourceSwitch.sound-1219, BgmPlayer | Done |
| FR-SOUND-1219.2 | 기존 앱 식별자와 고정 항목을 유지하며 메뉴 이름을 ‘아바타 & 테마’로 통일한다. | UC-SOUND-1219 | StudioApp, studio-registration, charcard-avatar-theme-1219 | Done |

## 웹앱 직접 조작 피드백

| ID | 요구사항 | 시나리오 | 검증(P02) | 상태 |
|---|---|---|---|---|
| FR-WEB-PRESENTATION-1219.1 | 우측 앱 서랍을 한 번에 열고 기존 보조 도구에 접근한다. | UC-WEB-PRESENTATION-1219 | AppBar | Done (local) |
| FR-WEB-PRESENTATION-1219.2 | 요약과 계정을 분리하고 지능과 감각, 화면, 저장·백업을 기능별로 묶는다. | UC-WEB-PRESENTATION-1219 | SettingsRedesign1219 | Done (local) |
| FR-WEB-PRESENTATION-1219.3 | 다크와 라이트만 남기고 과거 설정의 명도와 사용자 자료를 보존한다. | UC-WEB-PRESENTATION-1219 | display-theme | Done (local) |
| FR-WEB-PRESENTATION-1219.4 | 캐릭터 테마 미리보기에서는 실제 아바타 얼굴과 배경을 확인한다. | UC-WEB-PRESENTATION-1219 | ThemePreviewArtwork | Done (local) |
| FR-WEB-PRESENTATION-1219.5 | 홈의 음악 위젯에서 단독 앱을 연다. Y뮤직과 내 음악을 구분한다. 재생·추가·즐겨찾기는 각각 한 동작만 수행한다. | UC-WEB-PRESENTATION-1219 | BgmPlayer, WidgetBar | Done (local) |
| FR-WEB-PRESENTATION-1219.6 | 작업공간에서 세션과 터미널을 독립적으로 연다. 세션이 하나일 때 불필요한 선택 탭을 숨긴다. | UC-WEB-PRESENTATION-1219 | WorkspaceSubLaunch, WebVivariTerminalPanel | Done (local) |
| FR-WEB-PRESENTATION-1219.7 | 앱스토어·아바타 & 테마는 목록 → 상세 → 공유 또는 복귀로 연결한다. 미출시 앱과 비공개 자료를 숨긴다. | UC-WEB-PRESENTATION-1219 | Discover, catalog | Done (local) |
| FR-WEB-PRESENTATION-1219.8 | 캐릭터 카드에서 공개 아바타 또는 테마 목록을 열고 카드와 역할놀이 상태를 유지한다. | UC-WEB-PRESENTATION-1219 | GalleryButton | Done (local) |
| FR-WEB-PRESENTATION-1219.9 | 화면 → 배경화면에서 모션만 검색하고 재생 후 선택한다. 실패한 영상은 적용할 수 없다. | UC-WEB-PRESENTATION-1219 | MotionPreview | Done (local) |

로컬 검증은 390·820·1366px 비로그인 화면과 Vitest 47개 파일을 기준으로 했다. 633건이 통과했고 8건은 건너뛰었다. 카탈로그는 공개 응답을 고정했다. 로그인한 기기에서 앱 설치, 설정 동기화, 실시간 음악 검색·재생과 공개 모션 원본을 다시 확인한다. 공개 원본을 가져오지 못하면 적용을 차단한다. 원격 HTTP에서는 미리보기와 HTTPS 안내를 표시하며 기본 제공 배경은 새로고침 전까지만 적용한다. 이때 저장된 배경은 바꾸지 않는다.

## 웹 셸 공통 조작과 음악

| ID | 요구사항 | 시나리오 | 검증 | 상태 |
|---|---|---|---|---|
| FR-WEB-CONTROLS-1219.1 | 셔플·반복은 재생 순서 조작에 묶고, 곡 보관과 음량은 분리한다. | UC-WEB-CONTROLS-1219 | 음악 앱·기존 재생기 | Done (local) |
| FR-WEB-CONTROLS-1219.2 | 기본 선택 필드·체크·스위치·탭은 공통 외관과 터치 영역, 키보드 초점과 배율을 쓴다. | UC-WEB-CONTROLS-1219 | 소스 목록 및 브라우저 실측 | Done (local) |

검증 범위는 웹 셸과 앱서랍의 11개 항목이다. 390·820·1366px에서 폭별 102개 상태를 열고, 접힌 대화창의 입력란·음성·전송 버튼이 잘리지 않는지 별도로 확인했다. 음악 조작과 공통 스타일을 비로그인 환경에서 검증했다. 로그인, 기기 권한 대화상자, 실제 외부 음악 재생과 포털·관리자·나이아팀은 이 결과에 포함되지 않는다.

- 공통 크기는 packages/shell/src/styles/touch-targets.css, 테마는 display-themes.css, 웹 조작 스타일은 web-controls.css에 둔다. 기본 선택 필드·동의·한 가지 선택에는 해당 HTML 요소를 유지한다. 즉시 적용하는 켜기·끄기에는 data-ui-control="switch" 또는 role="switch"를 사용한다.
- packages/shell에서 node scripts/audit-web-controls.mjs --details로 JSX 선언 위치를 찾고 실제 표시 크기와 연결한 레이블을 검사한다. WebView와 별도 문서는 상위 문서의 스타일을 상속하지 않으므로 내부 요소까지 확인한다.

## 음악의 재생목록과 공통 입력 행

| ID | 요구사항 | 시나리오 | 검증 | 상태 |
|---|---|---|---|---|
| FR-WEB-PLAYLIST-1219.1 | 웹 음악의 목록 선택, 만들기, 검색은 최소 높이 56px, 기본 글자 17px를 공유한다. 음악 외 일반 입력은 최소 48px, 기본 글자 16px로 맞춘다. | UC-WEB-PLAYLIST-1219 | 웹 브라우저와 CSS 검사 | Done (local) |

## 앱과 주요 조작의 컬러 아이콘

| ID | 요구사항 | 시나리오 | 검증 | 상태 |
|---|---|---|---|---|
| FR-WEB-COLOR-1219.1 | 확정한 컬러 그림을 홈·서랍·주요 조작에서 재사용한다. 설정 아이콘은 공통 팔레트, 활성 행은 현재 테마를 따른다. 아이콘은 글자나 조작 이름을 대체하지 않는다. | UC-WEB-COLOR-1219 | WebHome, ActionArt, web-touch-controls | Done (local) |
| FR-WEB-COLOR-1219.2 | 앱·조작 그림의 기본 묶음은 셸이 관리한다. 부분 묶음은 로컬 파일만 대체한다. 별도 선택 UI, 배포·저장 규약과 외부 앱 아이콘을 바꾸지 않는다. | UC-WEB-COLOR-1219 | IconPack, ActionArt, WebHome, web-touch-controls | In progress |
| FR-WEB-LAKE-1219.1 | 기본 오로라 배경은 MP4를 사용한다. 정지 그림은 선택 또는 영상 실패 때에만 쓴다. 모바일 조작 이름을 번역한다. | UC-WEB-LAKE-1219 | web-home-motion, web-assets | Verified (local playback, fallback pending) |
| FR-WEB-LAKE-1219.2 | 내장 배경과 같은 장면의 모션·사진 형식을 명시적으로 전환한다. 이름이 같은 개인 파일과 외부 자료는 보존한다. | UC-WEB-LAKE-1219 | background-variants, BackgroundVariants | Done (local) |
| FR-WEB-DRAWER-1219.1 | 앱서랍 이름과 설정 조작을 좁은 화면과 확대 모드에서 사용할 수 있어야 한다. | UC-WEB-DRAWER-1219 | web-drawer-fit | Done (local) |

## 웹 작업보드와 일정

| ID | 요구사항 | 시나리오 | 검증 | 상태 |
|---|---|---|---|---|
| FR-WEB-WORK-1219.1 | 웹의 기존 projects 진입점과 고정을 유지하고 작업 아이콘과 작업보드 이름을 쓴다. 현재 연결한 개인 장부와 하네스의 task를 읽기 전용으로 관찰한다. 창 전환과 갱신 시 이전 연결의 정보를 노출하지 않는다. | UC-WEB-WORK-1219 | work-board, web-work-board | Done (local) |
| FR-WEB-WORK-1219.2 | 일정은 별도 앱으로 열고 월간 달력과 날짜별 목록을 제공한다. 개인 일정과 작업 마감이 구분되고 반복 규칙과 기기 시간대를 따른다. | UC-WEB-WORK-1219 | work-board, web-work-board | Done (local) |

## FR-WEB-LAUNCH-1219 — 웹 앱 진입과 시작 화면

- 시작 화면은 기존 심벌과 Naia 글자를 가까이 두고 동작 줄이기를 지원한다. 준비 대기와 종료 조건은 유지한다.
- 웹의 workspace 앱 표시 이름은 파일 탐색기로 통일한다. 고정 ID와 데스크톱은 유지한다. 앱 추가 창은 웹에서 가능한 동작과 앱스토어를 안내한다.
- 상단 시각은 시계 앱을 열고 일정은 별도로 유지한다. 날씨는 사용자가 명시적으로 요청한 때만 위치를 사용한다. 알림과 날씨는 키보드와 터치로 닫을 수 있다.

## Web runtime integration

- UC-WEB-HOME-1219의 웹 셸은 빌드 시 유효한 Clarity 프로젝트 ID만 선택한다. 값이 없거나 잘못된 경우 수집 설정을 비워 두며 기존 동의 검사와 마스킹을 유지한다.

### FR-CLOCK-WORLD-ALARM-20261220 (계획)

- 기존 현지 날짜·시각과 스톱워치를 보존하고 검색 가능한 IANA 시간대의 세계 시계를 중복 없이 추가·삭제·영속화한다. 현지 요일, 시간 및 날짜 차는 `Intl`로 계산한다.
- 기기 현지 시각의 독립 알람에 이름, 일회/반복 요일, 편집, 활성화, 삭제, 끄기 및 5분 다시 알림을 제공한다. 셸 전역에서 단일 런타임으로 작동하며 시간 경계, 재시작 및 중복 발화를 처리한다.
- 일정은 기존 일정 알림 경로가 소유한다. 다음 알림의 출처를 구분하고 일정 알림에서 원본 일정으로 이동한다. 일정 데이터를 알람으로 복사하지 않는다.
- 저장 실패와 소리 재생 제한을 표시하고 브라우저 종료·절전의 제약을 알린다. 외부 알림 권한을 강요하지 않는다. ko/en, 키보드·ARIA, 320px부터의 반응형과 주요 조작 44px를 지원한다.
- P04: 시간 경계 단위검사, 실제 브라우저에서 테스트 시계를 사용한 끄기·다시 알림과 상태별 UX 검증이 필요하다. 상태: 계획.

구현 진행 중: 세계 시계와 독립 시계 알람을 추가하고 일정 데이터는 읽기만 한다. P04 부분 증거는 `docs/user-scenarios.md`의 해당 UC에 기록한다. 여러 브라우저 탭의 동시 발화 경쟁, 전체 셸 경로 및 일정 원본 항목 직접 선택 검증이 남아 있어 P05는 보류한다.

## FR-STUDIO-SLOTS-1220

공개 작품 ID, 테마 ID, 단독 아바타 ID를 구분한다. 같은 항목 재적용 시 해당 카드만 갱신한다. 사용자 페르소나와 다른 배경을 보존한다. 누락된 배경만 웹 기본 배경으로 돌아간다.

UC-STUDIO-SLOTS-1220과 연결한다. DEV 통합 검증 전이다.

### FR-LLM-ATLAS-CATALOG — Qwen4 교육 앱 유료 스토어 전용 실행 경로

| ID | Requirement | Status |
| --- | --- | --- |
| FR-LLM-ATLAS-CATALOG.1 | `land.naia.llm-atlas`의 정적 `hosted-apps/llm-atlas` 스테이징(`NAIA_LLM_ATLAS_DIST`), 무료 기본 등록(`atlasHostedSpecs`, `freeWithoutLogin: true`, `defaultPriceCredits: 0`), 관리자 무료 레지스트리 폴백을 모두 제거·차단한다. stale 빌드 산출물도 검증에서 거부한다. | Done (local) |
| FR-LLM-ATLAS-CATALOG.2 | 열기·복원·설치 링크·설치마다 권위 있는 게이트웨이 양의 정수 크레딧 상품과 활성 소유 권한(`GRANTED`)을 검증하며, 72시간 오프라인 유예 및 권한 캐시를 적용하지 않는다(`keepAlive: false`). 자동 구매(이중 결제)를 수행하지 않는다. | Done (local) |
| FR-LLM-ATLAS-CATALOG.3 | 보호 아티팩트(`/v1/apps/entitlements/land.naia.llm-atlas/artifact`)는 인증 헤더(`X-AnyLLM-Key`)·`cache: "no-store"`·`credentials: "omit"`로 받아 ID/버전/크기/SHA-256/Ed25519 서명(`PUBLISHED_APP_SIGNING_PUBLIC_KEY`)/단일 독립 HTML 여부를 검증하고, 자격 정보를 전달하지 않은 채 기존 불투명 샌드박스(`paid-app-frame.html`, 자체 엄격 CSP `connect-src 'none'`)에서만 실행한다. | Done (local) |

검증은 UC-LLM-ATLAS-CATALOG를 따른다. 실제 배포/결제/서명 키 회전 및 게이트웨이 `media_type="application/zip"` 계약 정합은 운영 배포 전 확인이 필요하다.
