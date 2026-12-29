# 사용자 시나리오 (P01) + 테스트 커버리지 맵 — 2단계 산출물

## UC-NVA-EXPRESSION — 발화마다 고정된 얼굴과 입 모양

첫 화면에서 이미지 사전 로딩이 끝나기 전에 다른 캐릭터를 선택할 수 있다. `expressive-emotion.test.ts`에서 같은 로딩을 기다리는 두 호출의 정상 취소와 현재 캐릭터의 검증 오류를 구분한다. 로컬 Chrome에서 나이아를 불러오는 중에 지나로 바꿔 이전 로딩이 오류 없이 종료되는 것을 확인했다.

사용자는 다음 문장이 준비되는 중에도 현재 들리는 문장의 표정과 입 모양을 본다. 발화가 중단되면 대기로 돌아간다. 없는 감정은 중립으로 재생한다.

P02 검증은 `expressive-emotion.test.ts`, `prebaked-renderer.test.ts`, `speech-emotion-wiring.test.ts`에서 즉시 재생, 사전 준비, 다음 문장 준비, 취소와 구형 묶음을 확인한다. 표정이 비거나 지원하지 않는 값이면 중립을 사용한다. 좁은 세로 화면의 기존 재생 제한을 유지한다.

P04 Chrome에서 세 캐릭터의 표정 5종과 입 모양 11종, 준비 중 발화 교체와 취소, 대기 복귀, 손상 파일 거부를 확인했다. 열린 입 15개 조합을 스튜디오 캔버스와 픽셀 단위로 대조했다. 기존 불투명 발화 레이어의 경계 보정은 별도 확인했고 새 이미지의 검증된 투명도는 유지했다.

## UC-LOCAL-BRIDGE-BRAIN-SELECT-20261218

사용자는 두뇌 설정에서 `로컬 브릿지 (NAIA Bridge)`를 선택하고, 같은 화면의 연결 안내로 브릿지와 페어링한다. 연결 중 다른 엔진의 백그라운드 동기화가 선택을 지우지 않으며, 페어링 직후와 설정 파일 재수화 뒤에도 로컬 브릿지가 대화 엔진으로 남는다. 메시지는 로컬 브릿지 에이전트로 전달되어 bridge의 `/v1/chat/completions` 경로에 도달한다. Vivari 자산 설치 실패는 `direct`로 복구되어 준비되지 않은 Vivari 엔진으로 요청하지 않는다.

Test Coverage Map (P02): `web-chat-engine-choice.test.ts` covers arbitrary install failure, stored-choice recovery, and immediate local-bridge config sync; `web-engine-select.test.ts` and `local-bridge.test.ts` cover `chat_request` routing to the paired local agent; `SettingsTab.test.tsx` covers unpaired selection persistence and inline pairing controls; `LocalBridgeSettingsSection.test.tsx` covers token persistence, pairing activation, and config; `ChatArea.test.tsx` remains the chat ingress regression suite. Statuses: default/unpaired, pairing in progress, paired/ready, install or reconnect failure, and narrow Brain settings layout (P04 visual review).

## UC-WEBGPU-MODEL-DEFAULTS-20261124

웹 사용자가 처음 나이아 클라우드에 연결하면 이용 가능한 `gpt-6-luna`를 메인 `high`와 보조 `low`로 사용한다. 두뇌 설정에서 Luna의 `max`를 직접 선택할 수 있다. 카탈로그에 Luna가 없으면 다음 후보를 쓰고, 이전에 저장한 모델과 강도는 보존한다.

검증은 `web-auth.test.ts`의 첫 로그인·저장·폴백, `OnboardingWizard.test.tsx`의 IT-SM-05, `ChatArea.web.test.tsx`의 R21-2, `small-model.test.ts`의 일반·키오스크 카탈로그, `openai-compat-provider.test.ts`의 요청 본문을 사용한다.

> **현재 Windows 로컬 표현 시나리오:** GPU 감지는 온보딩에서 로컬 음성 사용 가능성만 안내하며 프로파일을 자동 활성화하지 않는다. 사용자는 이후 음성 설정에서 로컬 음성과 레퍼런스 음성을 선택한다. 사전 생성 NVA 외모는 GPU 프로파일과 독립적으로 선택한다. 과거 8GB 서버 렌더링 NVA 기록은 [`windows-8gb-nva.md`](windows-8gb-nva.md)에 보존한다.

`[Phase 03·04 (P01 시나리오 + P02 테스트맵)]`

> 추적: 1단계 `STRUCTURE.md` v5 → 2단계 P01. **상태: 완전성 수렴(13R, 3연속 NONE). foundation tranche 순서 = 아이디어 수준 잠정안(F0→…→V2, 실행 시 재검토). G1 게이트 아님.**
> 완전성 추이: 초안 46 → 누락 발견·추가 R1~R10(ADK부트스트랩·비용·업데이트·공지·비전캡처·@멘션·Issues·AppBar·botmadang·ref오디오·Lab동기화·deeplink·**default-skills 60+ 컬렉션**·메모리백업) → R11~R13 3연속 NONE. 앱 표면 ≈ S01~S71(+S52b) + 브라우저/워크스페이스/default-skills 그룹. 분포/OS(S68/69)=범위 밖.

| **S-SKILLS-CLI** (#605) | 사용자가 설정 → 스킬 탭을 열면 설치된 코딩 CLI만 체크박스로 보이고, 유튜브 등 셸 몸짓 토글이 둘째 묶음으로 보인다. 로그인·다시 확인 버튼으로 준비 상태를 고친다. 켠 CLI 이름은 채팅 턴에 에이전트로 전달된다. | FR-SKILLS-CLI.1–3 | SkillsTab vitest · e2e-tauri 14/19/28/59 · 96-readiness |
> 원칙: 시나리오는 *발명*이 아니라 old-naia-os **실제 기능**에서 도출(built-in skills 25·앱 6개·멀티채널). 각 UC = 인지흐름 경로 + 관통 슬라이스/포트.
> 용어 = `glossary.md`.

## 분류축 — 인지흐름 관통 (감각→지각→경험→사고→표현/행위)

UC 를 인지흐름이 *어디까지 도는가*로 묶는다(기능 나열 ❌). vertical(5단계) 후보 = 흐름을 가장 많이 관통하는 UC.

| UC | 시나리오 (실제 기능) | 인지흐름 경로 | 관통 슬라이스/포트 |
|---|---|---|---|
| **UC1 텍스트 대화** | ChatApp 에 입력→응답. 좁은 폭에서도 한글 응답은 낱말 단위로 줄을 바꾸고, 공백 없는 긴 문자열은 말풍선 밖으로 넘치지 않는다. | Chat(ingress) → 사고(llm) → 표현(speech-intent) | ChatPort·llm·ExpressionPort |
| **UC2 음성 대화** | wake→말하기→음성응답+아바타 | 감각(audio→STT) → 지각 → 사고 → 표현(음성+emote) | SensoryPort·voice(provider)·affect·ExpressionPort(avatar) |
| **UC3 기억하는 대화** ★ | "지난번 그거 기억해?" | 감각/Chat → 지각 → **장기기억 recall** → 사고 → 표현 | memory(naia-memory)·conversation·llm |
| **UC4 경험→능동 회상** ★ | 기념일·시간 앵커에 naia가 *먼저* 말 검 | (시간 trigger) → 장기기억 → 동기 → 표현 | temporal(cron)·memory·motivation·ExpressionPort |
| **UC5 도구 사용** | 날씨·시간·웹검색·github | Chat → 사고(의도) → 능력·도구(skill/mcp) → 표현 | ChatPort·skill·mcp/gateway·ExpressionPort |
| **UC6 환경 조작-브라우저** | "이거 찾아서 눌러줘" | Chat → 사고 → **환경 행위**(browser navigate/click) + 관측 | EnvironmentPort(app-surface)·skill |
| **UC7a 시스템 관측(read-only)** | 파일/프로세스 *상태 조회*(변경 X) | Chat → 사고 → 환경 관측 | EnvironmentPort(host-system) observe |
| **UC7 시스템 조작(mutating)** | 파일 편집·명령 실행 + **결과 관측**(reafference) | Chat → 사고 → 환경 행위 → observed→mismatch | EnvironmentPort(host-system) + reafference |
| **UC8 공간 분위기** | "음악 틀어줘"(BGM) | Chat → 사고 → 환경 변경(space) + 관측(BGM context). YouTube 검색은 메타데이터만 얻고 재생은 공식 YouTube iframe을 쓰며, 셸 `<audio>`는 로컬 파일만 재생한다. | EnvironmentPort(space)·youtube-bgm skill |
| **UC9 앱** | 앱 설치→그 앱 스킬 사용 | Chat → 능력(app install) → 환경(app-surface tool) | skill(app)·EnvironmentPort.app-surface |
| **UC10 멀티 채널(기본)** | discord/slack 에서 naia 응답 — **단일 active owner(동시 점유 없음)**. 동시성·충돌 중재 = UC10a | (채널 ingress) → 사고 → 표현(채널) | gateway·channels |
| **UC11 자기상태 인지** | "너 지금 상태 어때?"(system-status/진단) | **내수용**(시스템 상태) → 지각 → 표현 | InteroceptivePort·system-status·ExpressionPort |
| **UC12-min 최소 부팅 설정** | naia-adk workspace init(**외부 키 없이** 부팅 가능분) | (control-plane init) | control-plane·config |
| **UC12 전체 온보딩/설정** | wizard + 모델/provider + naia 계정/api key | (control-plane: 설정·신원·외부 auth) | control-plane(session)·config |
| **UC13 승인 게이트** | 위험 행위 전 사용자 승인 | 사고 → **승인**(규범) → 행위 | ApprovalPort·control-plane |
| **UC13a 실행 중 중단/취소/e-stop** (신규) | 돌아가는 browser/pty/system 작업을 끊음·회수 | (저지연) 중단·lease revoke·강등 | **SafetyPort**(≠Approval)·reactive path |
| **UC10a 다중 클라이언트 점유 충돌** (신규) | Discord·로컬 UI 동시 명령 → owner·lease·handoff·revoke | (control-plane 중재) | ClientSessionPort(lease/arbitration) |
| **UC12a 설정 검증** (UC11/14 **facet, 독립 UC 아님** — F1 흡수) | "키 저장됨"이 아니라 *provider/계정 연결 상태를 자기상태에서 관측* | 내수용 → 진단 | InteroceptivePort·system-status |
| **UC14 graceful degradation** (신규) ★ | **현 설정된 것의 degradation 감지·보고**(read-only) — F1=미설정·시스템 이상, *UC12 후 자동 확장*=외부 인증/키 깨짐(Discord). *대체(fallback)=후속 tranche*(행위라 밖) | 내수용(실패 감지)→지각→표현(정직 보고) | InteroceptivePort·ExpressionPort |
| **UC17 자유·연속 발화 전달** | agent가 사용자 요청 또는 내부 trigger로 여러 발화를 이어 보내면 셸이 session stream을 구독해 기존 채팅·TTS·취소 경로로 표현 | 사고(agent activity) → gRPC stream → 표현(text/TTS/avatar) → 끼어들기 | Agent gRPC client·ExpressionPort·SafetyPort(cancel) |

UC15 제품 수용 확장(#84):

- DJ 사용자는 설정에서 profile·간격·날씨 위치/동의와 전시 knowledgeScope를 관리한다. 잘못된 timezone,
  부분/범위 밖 좌표, 빈 전시 scope는 시작하지 않으며 동의 철회 뒤 좌표를 보내지 않는다(PA-DJ-04).
- `DJ 좋아요/싫어요/취향 삭제:`는 다음 런타임까지 명시 취향으로 남고, `DJ 상태:`는 같은 세션 6시간만
  추천에 쓰인다. 일반 대화나 청취 시간으로 취향·기분을 추론하지 않는다(PA-DJ-01/02).
- 선제 DJ 텍스트는 지원 TTS 경로별로 실제 재생을 시작한다. 8개 멘트가 반복되지 않고, 5개 제어와 ordinary
  chat 끼어들기는 현재 음성을 먼저 끊고 이전 generation의 늦은 출력을 버린다(PA-DJ-03/05).
- 8시간 상당 운용에도 BGM/controller 하나와 bounded lease를 유지하고 stop 경계 뒤 추가 호출이 없다(PA-DJ-06).
- 전시는 유효 KB scope로만 시작한다. 질문이 소개를 중단하고 source 답변 뒤 미소개 항목으로 복귀하며,
  quiet/restart/stop을 지킨다. memory/transcript/raw-content log는 남기지 않는다(PA-EX-01/02).

★ = naia 차별점(기억·경험·능동) — *기반 성숙 후* 별도 트랙(아래 순서 SoT).

> **우선순위 SoT = 아래 "Foundation tranche + vertical 순서"** (F0→F1→F2→F3 → V1·V2). UC3(기억)은 baseline 부재로 deferred. (인지흐름 관통 깊이는 *분류* 기준일 뿐, 착수 우선순위는 *기반 성숙도*가 결정.)

## Granular 시나리오 카탈로그 (전수 — 검증 여부 무관, 누락 금지)

> 원칙(루크 2026-06-08): **개발된 기능은 검증 여부와 무관하게 전부 시나리오로 enumerate.** 동작 여부(검증)는 *진행 중 Old-Baseline 측정* 또는 *루크 확인*으로 확정 — 내 추측으로 빼거나 deferred 안 함. "검증" 열 = **미측정**(측정/확인 예정)이 기본, 알려진 플래그만 표기(제외 아님).
> 13 UC = 인지흐름 분류 맵 / 아래 = 그 아래 실제 기능 단위(소스: 25 built-in skill + 앱 6개 + provider/voice/채널). 각 행 = Old-Baseline 측정·이식·검증 단위.

| # | granular 시나리오 (소스) | UC 분류 | 슬라이스/포트 | 검증(측정/확인 예정) |
|---|---|---|---|---|
| S01 | 온보딩/welcome | UC12 | control-plane·config | 측정 |
| S02 | 설정 config / settings 앱 | UC12 | control-plane·config | 측정 |
| S03 | provider 설정(anthropic·openai·gemini·ollama·xai·zai·claude-code-cli·lab-proxy 각각) — **계정+비용 얽힘(복잡)** | UC12·UC1 | providers·control-plane | 측정(복잡) |
| S04 | naia 계정 / api key 설정 | UC12 | control-plane(entitlement·naia-token) | 측정 — FR-V017.2: ADK에 남은 이전 direct-provider apiKey를 `naia-anyllm`에 재사용하지 않고 선택된 Naia credential/reference만 전달 |
| S05 | sessions 관리 — **대화 transcript 영속/로드**(S05a write·S05b read, ↓note) | UC12·UC1 | session(control-plane)·ConversationLogPort·EnvironmentPort(storage) | ⚠️ **현 게이트웨이 directToolCall = new-core 死 → 재구현**(2026-06-18 transcript 트랙) |
| S06 | agents 관리 | UC12 | control-plane·skill | 측정 |
| S07 | skill-manager(스킬 설치·관리) | UC12·skill | skill | 측정 |
| S08 | notify-config(알림 설정) | UC12 | control-plane | 측정 |
| S09 | system-status(자기 상태) | UC11 | InteroceptivePort | 측정 |
| S10 | diagnostics(진단) | UC11 | InteroceptivePort | 측정 |
| S11 | device(디바이스 상태/제어) | UC11·UC7 | 로컬 | 측정 |
| S12 | approvals(승인 게이트) | UC13 | ApprovalPort | 측정 |
| S13 | 텍스트 대화(ChatApp) | UC1 | ChatPort·llm·ExpressionPort | 측정 |
| S14 | omni 음성(naia-omni realtime) | UC2 | voice provider·ws | 측정(키/서버) |
| S17 | tts | UC2 | ExpressionPort(speech) | 측정 |
| S17a | **타사 클라우드 음성 제거·설정 복구** — 기존 Google/OpenAI/ElevenLabs/Gemini Live/OpenAI Realtime 선택이 Edge 또는 Azure retained route로 복구되고, 음성 API 키가 다시 노출·전송되지 않음 | UC2 | voice provider·config migration·secure store | `third-party-cloud-voice-absent.test.ts` · `config.test.ts` · `config-secrets.test.ts` · `useAgentAuthSync.test.ts` |
| S18 | **voicewake(이름 불러 활성화)** | UC2 | SensoryPort·wake | ✓루크확인: OpenClaw 잔재·미검증(개발검증 X) |
| S19 | avatar 표현(VRM, AvatarCanvas) | UC2 | ExpressionPort | 측정 |
| S19a | VRM/WebGL 초기화 실패·아바타 변경 재초기화 | UC2 | ExpressionPort·fault surface | 측정 — blank canvas/crash 없이 기존 현지화 오류 안내를 표시하고 ready 상태를 거짓으로 표시하지 않으며, 부분 초기화 자원을 정리한다. 다른 아바타 선택으로 `modelPath`가 바뀌면 다시 초기화하고 chat/settings는 계속 사용 가능 |
| S20 | time | UC5 | skill(temporal) | 측정 |
| S21 | weather | UC5 | skill(외부·웹 워커 Open-Meteo) | 측정 (`web-app-tools.test.ts`, `docs/web-weather-tool.md`) |
| S22 | memo(로컬 노트) | UC5 | skill(로컬 fs) | 측정 |
| S23 | github(skill_github) | UC5 | skill·mcp(외부 auth) | 측정 |
| S24 | obsidian(skill_obsidian) | UC5 | skill(로컬/외부) | 측정 |
| S25 | mcp 연결 | UC5 | mcp | 측정 |
| S26 | agent-browser(브라우저 조작) | UC6 | EnvironmentPort.app-surface | 측정 |
| S27 | browser 앱 | UC6 | EnvironmentPort.app-surface | 측정 |
| S28 | app 설치(app) | UC9 | skill·EnvironmentPort.app-surface | 측정 |
| S29 | generic-installed 앱: 설치 HTML iframe URL/origin 정규화 (#761) | UC9 | EnvironmentPort.app-surface | 측정 |
| S30 | sample-note 앱 | UC9 | EnvironmentPort.app-surface | ❌ 제품에서 내림 — `App.tsx` 의 등록 import 가 주석 처리돼 앱바에 뜨지 않는다. 그 UI 를 재던 90번 앱 시스템 스펙도 2026-09-06 에 지웠다(#567 "능력이 죽으면 삭제"). 메모 앱이 들어오면 이 줄과 스펙을 함께 되살린다 |
| S31 | youtube-bgm | UC8 | EnvironmentPort.space | 메타데이터 검색 + 공식 iframe 재생 (YouTube 변동 측정) |
| S32 | 배경화면/scene | UC8 | EnvironmentPort.space | 측정 |
| S33 | workspace(fs·editor·filetree) | UC7 | EnvironmentPort.host-system | 측정 |
| S34 | terminal(pty) | UC7 | EnvironmentPort.host-system | 측정 |
| S35 | channels(채널 일반) | UC10 | gateway·channels | 측정 |
| S36 | naia-discord | UC10 | gateway·channels | ✓루크확인: 안 됨(앱 인증 만료 추정) |
| S37 | notify-discord | UC10 | channels | 측정(인증) |
| S38 | notify-google-chat | UC10 | channels | 측정(인증) |
| S39 | notify-slack | UC10 | channels | 측정(인증) |
| S41 | 기억 recall/주입(`<recalled_memories>`) | UC3 | memory·scrubber | ✓루크확인: store/recall 미배선(scrubber만) — 검증 필요·naia-memory 트랙 |
| S42 | 능동 회상(기념일/시간 앵커) | UC4 | memory·cron·motivation | ⚠️ **미배선(memory+cron) — 트랙 후** |
| S43 | **cron 작업 생성/실행** | (temporal) | cron·CronPort | ✓루크확인: 미배선(만들기로 함)·gateway 의존 |
| S44 | graceful degradation(설정 degradation 감지·보고) | UC14 | InteroceptivePort·ExpressionPort | 신설(F1) |
| S45 | 실행 중 중단/e-stop | UC13a | SafetyPort | 신설 |
| S46 | 다중 클라이언트 점유 충돌 | UC10a | ClientSessionPort | 신설 |
| S47 | **페르소나/personality**(config.persona·OnboardingWizard·system-prompt buildSystemPrompt) | UC12·표현 | control-plane·ExpressionPort | 측정 |
| S48 | **naia-adk 로컬 스킬 로딩·확장**(workspace_discover_skills·SKILL.md·gateway agent 실행) — *배선 시 로컬에서 가져와 확장* | skill | skill·EnvironmentPort | ⚠️ **배선 의존 — 확인** |
| S49 | STT 모델 관리(download/delete/list stt models) | UC2(음성 입력) | SensoryPort·adapter | 측정 |
| S50 | 오디오 출력 장치(list_audio_output_devices) | UC2 | 효과기(audio) | 측정 |
| S51 | gateway 운영(health·restart·reset·sync) | (control-plane) | control-plane·gateway | 측정 |
| S52 | memory facts CRUD(get_all/delete — tauri) | UC3 | memory(facts 표면) | ⚠️ facts 표면 존재 / recall 주입 미배선(S41) |
| S52b | 메모리 **백업/복원**(암호화 export/import, Settings 메모리 탭 Backup UI) | UC3 | memory | ⚠️ **UI disabled/ComingSoon**(완전성R7) |
| S53 | audit log(get_audit_log·stats) | (control-plane) | 메타인지·감사 | 측정 |
| S54 | OAuth/로그인·api key 검증(oauth_state·open_login·validate_api_key·write_agent_key) | UC12 | control-plane auth | 측정 |
| S55 | gateway 스킬: **web_search · x(트위터) · discord**(gateway-tier, gateway LLM agent 실행) | UC5·UC10 | gateway·tool-tiers | 측정 |
| S56 | (external 광고 tool: github·obsidian·notion·slack·spotify·trello·canvas·code_review 등 — gateway/mcp 경유) | UC5 | gateway·mcp | ⚠️ **실재 vs 광고-only 구분 = 측정** |
| S57 | **ADK 부트스트랩**(AdkSetupScreen: 기존 ADK 로드/clone·init/재생성/로그인 — inspect_adk_dir·clone_naia_adk·init_naia_settings·delete_naia_adk) | UC12 | control-plane·config | 측정 (완전성R1) |
| S58 | **비용 대시보드 + Naia Lab 잔액·충전**(CostDashboard `/v1/profile/balance`·billing 링크, ChatApp 비용 배지) | UC12 | control-plane(billing/cost) | 측정 (완전성R1, 루크 "비용 관련") |
| S59 | **앱 업데이트 알림·설치**(UpdateBanner: checkForUpdate·install·다운로드) | (control-plane) | control-plane(updater) | 측정 (완전성R1) |
| S60 | **원격 공지 배너**(AnnouncementBanner: fetchUnreadAnnouncements·read/dismiss/details) | (control-plane/notify) | control-plane·gateway | 측정 (완전성R1) |
| S61 | **화면·앱 비전 캡처**(skill_tab_screenshot·capture.rs — 앱 viewport→PNG) = naia 시각 | UC11/UC6 | **SensoryPort(vision)** | 측정 (완전성R2) |
| S62 | 채팅 **@ 멘션** 파일/폴더 선택기(AtMentionPopover, workspace fuzzy 검색→삽입) | UC1 | ChatPort·workspace | 측정 (완전성R2) |
| S63 | 워크스페이스 **GitHub Issues 앱**(IssuesArea, `gh issue list`) | UC5/UC7 | workspace group·skill(github) | 측정 (완전성R2) |
| S64 | **AppBar 브라우저 바로가기 관리**(URL shortcut 추가/삭제/재정렬/아이콘) | UC6 | browser group·UI | 측정 (완전성R2) |
| S65 | **botmadang 커뮤니티 연동**(botmadang.org: register·post_article·comment) — 기본 스킬·skill.json 매니페스트 | UC10/UC5 | skill·channels | **rejected(루크 결정 2026-06-09: 이식 제외)** — voice-server류, 카탈로그엔 rejected로 명시 |
| S66 | **참조 오디오 / voice clone**(RefAudioSection: 미리듣기·녹음/업로드·preset·삭제, `/v1/ref-audio`, mid-session 반영) = naia 음색 | UC2 | voice·ExpressionPort(timbre) | 측정 (완전성R4) |
| S67 | **Naia Lab 설정 동기화**(lab-sync: pull/push + 충돌 선택 다이얼로그, 로컬변경 자동 push) — 계정/비용과 별개 | UC12 | control-plane(settings sync) | 측정 (완전성R5) |
| S70 | 채팅 **절대경로 파일 deeplink**(chat-file-deeplink 버튼 → workspace 앱 openFile + 전환) | UC1/UC7 | ChatPort·workspace | 측정 (완전성R9) |
| **S71 번들 default-skills 컬렉션 (~60+, OpenClaw 출처)** = command-group (preload + SkillsTab 노출 + tool-bridge) | UC5 | skill·gateway | 측정 (완전성R10, **개별 스킬 per-skill 검증**) |

> **브라우저(S26/27) = command-group(~50)**: embed lifecycle·webview·navigate/click/fill/get_text/snapshot/screenshot/eval/press/scroll/forward-back/resize/show-hide/login/permission. **워크스페이스(S33) = command-group(~25)**: adk-server discover·skills discover·sessions·git·progress·file read/write·watch·classify·set-root·project-index. (이식 시 sub-capability 별 분해.)
> **S71 default-skills 전 목록 (~60+, OpenClaw 출처 — 누락 0, per-skill 검증)**: 1password·blogwatcher·blucli·bluebubbles·camsnap·clawhub·coding-agent·eightctl·food-order(json-only)·gemini·gh-issues·gifgrep·gog·goplaces·healthcheck·himalaya·mcporter·nano-banana-pro·nano-pdf·openai-image-gen·openai-whisper·openai-whisper-api·openhue·oracle·ordercli·sag·session-logs·sherpa-onnx-tts·skill-creator·songsee·sonoscli·summarize·tmux·video-frames·wacli·xurl. **darwin-only**: apple-notes·apple-reminders·bear-notes·imsg·model-usage·peekaboo·things-mac. (이식 단위 = default-skills preload/loader + 번들; 동작은 per-skill Old-Baseline 측정.)
> **분포/OS 레벨 (P01 앱 시나리오 범위 *밖* — 별도 배포 트랙, 완전성 기록용, 완전성R8)**: S68 Naia OS ISO 설치(라이브 USB→HD) · S69 persistent USB writer/update/status(naia-usb). = recipes/installer/os 패키징 레이어, 헥사고날 이식 슬라이스(agent+core+shell 앱) 밖. (앱 표면 자체는 R8=NONE.)
> 누락 0 목표. **검증 열 = 측정/루크 확인으로만**(추측 ✅ 금지). 우선 확인: S18(잔재✓)·S36(깨짐✓)·S41/43(미배선✓)·S42·S48·S52·S56.

> **S05 대화 transcript 영속/로드 (2026-06-18 transcript 트랙, V1-선행)**: 현 S05 = 죽은 게이트웨이 directToolCall(new-core fail-fast)에 의존 → verbatim 대화록 영속/로드 재구현.
> - **S05a WRITE(전두엽=agent)**: agent 가 각 turn 을 `{adkPath}/conversations/{sessionId}.jsonl` append(`ConversationLogPort`). 인지흐름 = 사고→표현 후 *경험 외재화/기록*. sessionId 배선(proto+domain+codec). (Phase2: 음성 turn = agent 경유 동일 기록.)
> - **S05b READ(shell, agent 독립 E1)**: HistoryTab 이 Rust IPC 로 conversations 직접 list/read/delete(**write 없음**). 죽은 directToolCall 대체.
> - **S05c 관계(비구현)**: transcript = UC3/S41 memory recall 원재료 + 멀티모달 잠재기억 substrate(`audioRef` 예약).
> - **검증(P02)**: agent write 계약(짝 naia-agent 저장소의 `conversation-log.contract.test.ts`: jsonl append·sessionId 격리·no-throw·CRLF — 이 저장소에는 없다) / shell read 계약(`conversation-store.test.ts`: 경계 가드·agent-down 빈목록) / 통합(`conversation-persistence.integration.test.ts`: 대화→재시작→복원 golden) + Playwright e2e(HistoryTab 복원)·e2e-tauri(Rust IPC adkPath 경계).

> **S72 워크스페이스 전환 설정 복원 (2026-06-24, 셸 feature)**: 워크스페이스(ADK path) 전환 시 그 워크스페이스의 정체성 설정(페르소나·이름·말투·locale·VRM·배경·BGM)이 복원돼야 한다. 현 버그 = 전환 핸들러(SettingsTab/WorkspaceCenterArea)가 ADK 포인터(localStorage `naia-adk-path`)만 바꾸고 기존 localStorage `naia-config` 를 유지 → 페르소나/VRM 안 바뀜. 초기 설정(AdkSetupScreen)은 `readNaiaConfig` 로 복원하나 전환 경로만 누락(비대칭).
> - **S72a 복원(전환 핸들러)**: `setAdkPath` 후 config.json(persona/이름/말투/locale via `readNaiaConfig`) + ui-config.json(VRM/배경/BGM via `readNaiaUiConfig`) → localStorage `naia-config` 로 병합 복원 → reload. AdkSetupScreen 과 동형(비대칭 해소).
> - **S72b 저장 분리**: UI 정체성(vrmModel·backgroundImage·backgroundVideo·bgmTrack·customVrms·customBgs)을 워크스페이스별 `{adkPath}/naia-settings/ui-config.json` 에 저장. agent config.json 은 `stripForAgent` 유지(env 오염 방지) — UI키는 ui-config.json 으로만. persona/이름/말투/locale 은 기존 config.json(agent 도 소비).
> - **검증(P02)**: adk-store 계약(`writeNaiaUiConfig`/`readNaiaUiConfig` 분리·경계) + 복원 병합 계약(`applyWorkspaceConfigToLocal`: config.json+ui-config.json → naia-config) + e2e(워크스페이스 A→B 전환 시 VRM·persona 변경).

> **S-LOCALE-SETTINGS 설정 언어의 에이전트 전달 (2026-10-29)**: 설정에서 언어를 고르면 config/workspace가 준비됐는지 확인한 뒤 화면 번역과 localStorage 렌더 캐시를 갱신하고 워크스페이스 `naia-settings/config.json`에 저장한다. 저장 중 피커가 잠기고 접근 가능한 진행 상태가 보인다. 파일 쓰기가 성공한 뒤 음성 locale 이벤트를 보내며, 파일 저장이 실패하면 화면과 캐시를 이전 언어로 복원한다. 선택 중 피커를 잠가 빠른 선택의 저장 순서가 뒤집히지 않게 한다. Agent가 없으면(`available: false`) 정상으로 넘기고, 실행 중 Agent reload 실패는 파일 저장 성공을 유지한 채 오류와 재시도 버튼을 보인다. 재시도 중에는 언어 선택을 잠근다. 재기동 후 config 파일 locale이 화면과 agent 시스템 프롬프트의 언어 지시를 함께 결정한다. 이전 파일에 `ko`가 남아 있어도 다음 언어 선택에서 선택값으로 교체되며, agent config locale이 있을 때만 기존 `ui-config.json` locale 사본을 저장 때 제거한다. agent locale이 없는 구버전 설정은 기존 UI 파일 locale을 부트 폴백으로 쓰고, config/UI 파일에 locale이 없는 첫 실행은 감지 locale을 온보딩의 전체 config 쓰기에 넘긴다. 구 셸에서 바꾼 언어는 새 셸로 왕복 복원되지 않으므로 현재 셸 설정에서 다시 선택한다.
> - **P02 상태/회귀 매핑**: `packages/shell/src/lib/__tests__/adk-store.test.ts`에서 agent config wire/UI locale 보존·조건부 제거·저장과 reload 실패 분리·저장 페이로드→`mergeBootConfig`→persona 영어 지시 왕복을 확인한다. `config-boot-merge.test.ts`는 파일 locale 우선과 구 UI fallback을 확인한다. `packages/shell/e2e/settings-locale.spec.ts`에서 첫 실행 감지 locale 파일 저장·기본 표시·키보드 선택·피커 잠금·voice 이벤트 저장 후 발생·Agent 미실행 reload·파일 쓰기 실패 rollback 및 재시도·800px 좁은 폭을 확인한다. 언어 목록은 번들에 고정된 14개 항목이라 빈 목록 상태는 발생하지 않는다.

> **UC-CONFIG-SOT localStorage 는 adkPath 뿐, 설정 SoT = naia-settings/ (2026-07-15, 루크 원칙)**: 앱이 켜질 때 사용자가 보는 설정(페르소나·이름·말투·locale·모델·VRM·배경)은 **`naia-settings/config.json`·`ui-config.json` 이 유일한 진실(SoT)**이어야 한다. localStorage 는 오직 `naia-adk-path`(어느 ADK 를 볼지 = 부트스트랩 포인터)만 **권위**로 갖고, `naia-config` 는 파일에서 하이드레이트되는 **순수 렌더 캐시**(107곳 동기 `loadConfig()` 리더용, 권위 없음)일 뿐이다.
> - **현 버그(재현 100%)**: `naia-settings/config.json` 을 바꿔도 재기동마다 **스테일 localStorage 값이 이겨** 파일을 덮는다. 원인 = 부팅 병합 `App.tsx:367` 만 유일하게 `merged = { ...local, ...fileConfig, ...uiConfig }` 로 **local 을 base** 로 쓴다(워크스페이스 전환 `adk-store.ts:413` 은 이미 파일만 base = 정답). ① `readNaiaConfig()` 가 null/부분 config 면 `fileConfig.persona` 부재 → 스테일 `local.persona` 가 스프레드에서 살아남음. ② `App.tsx:457` `syncConfigToFile()` 이 하이드레이션 전 스테일 localStorage 를 800ms 디바운스로 **config.json 에 되씀**(persona 는 strip 대상 아님) → 영구화.
> - **S-CONFIG-SOT-1 부팅 병합 = 파일 우선**: 부팅 병합에서 `...local` 제거 → `merged = { ...(fileConfig ?? {}), ...(uiConfig ?? {}) }`. 부트스트랩 키(`workspaceRoot`/adkPath·`onboardingComplete`)만 명시 보존. `if(!fileConfig && !uiConfig) return`(read 실패 시 캐시 wipe 방지). `applyWorkspaceConfigToLocal`(전환)과 **동형**(부팅↔전환 비대칭 해소).
> - **S-CONFIG-SOT-2 되쓰기 순서(레이스 차단)**: `syncConfigToFile()` 은 파일→localStorage 하이드레이션 **완료 후에만** 실행(hydrated 플래그 게이트). 하이드레이션 전 스테일 되쓰기 금지. stale-URL 대비 sync 는 하이드레이트 **후** 재실행으로 충족. **AdkSetup 화면 분기에서도 게이트 선개방 금지**(FR-CONFIG-SOT.5, 2026-07-16 실측 클로버). 실 UI 검증 = `e2e/config-sot-boot.spec.ts`(하이드레이션·무클로버·읽기지연 경쟁 3계약).
> - **S-CONFIG-SOT-3 무회귀**: `stripForAgent`·키체인 **무변경**. 107곳 동기 `loadConfig()` 리더 **무변경**(캐시는 유지, 권위만 박탈).
> - **S-CONFIG-SOT-4 UI 설정 SoT 완성 (2026-07-15 회귀 대응)**: 부팅 병합이 파일 우선(`...local` 제거)이 되면, **파일에 SoT 가 없는 키는 매 부팅 기본값으로 리셋된다.** 실제 회귀: 로컬 보이스 호스트(`vllmTtsHost`)가 저장 안 됨 — `UI_ONLY_CONFIG_KEYS`(config.json 에서 strip)이면서 `UI_IDENTITY_KEYS`(ui-config.json 저장 대상, 9개뿐)에 없어 **어느 파일에도 SoT 가 없었다**(localStorage 가 유일 저장소였는데 S-CONFIG-SOT-1 이 그걸 무력화). 따라서 **config.json 에서 빼는 UI 키 = ui-config.json 에 넣는 키**가 정확히 일치해야 한다. `extractUiConfig` 가 `UI_IDENTITY_KEYS`(9개) 대신 `UI_ONLY_CONFIG_KEYS`(전체: theme·appPosition·vllmTtsHost·ttsProvider·liveProvider·bgmVolume 등)를 뽑도록 확장 → 모든 UI 설정이 ui-config.json 에 저장/로딩. read(`readNaiaUiConfig`)·병합(`mergeBootConfig`/`applyWorkspaceConfigToLocal` 의 `{...file, ...ui}`)은 이미 통짜라 대칭 자동 완성.
> - **S-CONFIG-SOT-5 중단 안전 저장 (2026-07-31 재부팅 조사)**: Shell이 `config.json`을 저장하는 도중 프로세스 종료·재부팅·동시 저장이 발생해도 독자는 이전 JSON 또는 새 JSON 중 하나만 읽어야 한다. 저장 전 JSON 객체를 검증하고, 같은 디렉터리의 임시 파일에 UTF-8 전체를 기록·동기화한 뒤 원자적으로 교체한다. 잘못된 JSON이나 기록 실패는 기존 파일을 보존한다.
> - **검증(P02)**: 부팅 병합 계약(스테일 localStorage persona 를 config.json 이 덮는가) + 되쓰기 게이트 계약(하이드레이션 전 `writeNaiaConfig` 호출 없음) + Rust 원자 저장 계약(UTF-8 한국어 왕복·기존 파일 교체·잘못된 JSON 입력 시 기존 파일 보존) + e2e-tauri(config.json=나이아 / localStorage=알파 → 부팅 → 나이아 유지, config.json 미오염).

### 왜 전수인가 — fault isolation (루크 2026-06-09)

혼자 개발 → **다 작동한다는 보장 없음.** 목표는 "전부 검증"이 아니라 **구조적 이식으로 고장을 가두는 것**: 각 기능이 자기 slice/port 경계에 들어가면, 깨진 기능(Discord·cron·memory recall…)이 *그 슬라이스에 격리*되어 다른 영역으로 안 번진다. 전수 enumerate = 각 기능에 구조적 슬롯을 줘 *고장 전파 차단* + UC11 자기상태가 *어디가 깨졌는지 표면화*. (검증은 그 위에서 점진.)

## 셸 feature 시나리오 (V-tranche 외 · 사용자 우선순위 — 2026-06)

foundation UC 카탈로그와 직교하는 셸 feature(S72 선례). 각 시나리오는 **계약(단위) + 통합(셸 vitest)** 으로 검증, 라이브 네트워크/하드웨어 왕복은 검증 천장(실 앱·GPU) 명시.

| 시나리오 | 사용자 경험 | 인지/레이어 | 검증(P02) |
|---|---|---|---|
| **S-TTS** (#363) | omni 아닌 모델로 음성 대화 시 **소리가 난다**(browser/edge/nextain/local). 기본 edge 가 무음이면 browser 폴백 | 표현(speech) — 셸이 합성(agent 우회) | `synthesize.test.ts`·`edge-tts.test.ts`·셸 vitest. ⚠️ 라이브 합성=실 앱(naiaKey) |
| **S-TTS 시연판 바쁨** | 지나 목소리가 바쁘면 지연 후 지나로 한 번 더 요청하고, 그래도 실패하면 그 문장만 구글 목소리로 대체한다. 다른 실패는 즉시 대체하며 대기 중 중단하면 재요청하지 않는다. | 표현(speech) | `synthesize.test.ts`: 503·429, 재요청 성공·실패, 400·디코딩·네트워크 오류, Retry-After 기본값·상한, 대기 중 중단, 비시연판 회귀 |
| **S-VOICE-CLOUD-OFF** (#603, epic #589) | 사용자는 음성 설정에서 타사 Google/OpenAI/ElevenLabs TTS·STT와 Gemini Live/OpenAI Realtime을 볼 수 없고, Azure Neural HD·Azure Voice Live·로컬 GPU/vLLM·browser/Edge/Vosk/Whisper만 쓴다. 이전 설정은 안전한 retained route로 이동하며 제거된 키는 저장·agent wire에 남지 않는다 | 설정 제어면 + 표현/감각 | `third-party-cloud-voice-absent.test.ts` · `config.test.ts` · `config-secrets.test.ts` · Settings/ChatArea focused tests · `cargo check` |
| **S-CAP** (#365) | 모델을 고르면 그 모델 **능력에 맞춰 설정이 전개**(omni→STT/TTS 슬롯 숨김, 텍스트→노출). gateway 가 능력 선언 | 제어면(설정) — capability manifest 도출 | `test_models.py`·`capability-fetch.test.ts`·`slots.test.ts`. ⚠️ 라이브 /v1/models=게이트웨이 배포 |
| **S-VRAM** (#2) | 내 GPU VRAM 을 감지해 **로컬에서 돌릴 수 있는 tier**(아바타·음성)를 보여주고 선택. opt-in 시 외부 슬롯 대신 로컬 | 제어면(설정) — VRAM→capability 브리지 | `vram-tiers.test.ts`. ⚠️ 실 VRAM 감지=실 GPU, 로컬 serving=windows-manager 로더(DEFER) |
| **S-SLOT** (#gate-slots, 신규 — 2026-06-28) | 설정이 **naia 계정 게이트 → 6 클라우드 슬롯(LLM main·LLM sub·embedding·STT·TTS·video avatar) 각각 독립 설정** 순서로 전개. naia 계정 시 Gemini 기본값 자동 적용. 구 engine/ai/models/memory 분산을 통합해 "설정 헷갈림" 해소. **Naia는 provider가 아닌 접근 유형(게이트)**. local 런타임(cascade)은 별도 "naia-omni local setting" 영역(wm 연동, **DEFER**). legacy 고정 VRAM tier는 R2-3으로 폐기 → capability 토글+VRAM 예산(설계 P1.4) | 제어면(설정) — 게이트+슬롯 모델 | `settings-slots.contract.test.ts`(신규)·`settings-tab.test.ts`·`onboarding-fresh.spec.ts` + Playwright E2E(게이트→클라우드 슬롯 흐름). ⚠️ 로컬 설정 영역(1.2b)·통합 VRAM(1.4)=wm 언블록 후 |
| **S-EMBKO** (한글 오프라인 임베딩, FR-SLOT.6 — 2026-07-15) | 한국어 사용자가 기억(memory) 임베딩을 **CPU 오프라인**으로 돌릴 때, 영어 전용(all-MiniLM/all-mpnet) 대신 **다국어(한국어) 모델을 선택**할 수 있다 — offline 모델 선택지에 `multilingual-e5-large`(1024d) 추가. 백엔드 naia-memory `OfflineEmbeddingProvider` 가 이미 지원(e5 query/passage 프리픽스·`device=cpu` 존중) → **셸이 노출만**(백엔드 무변경, 경계 준수). 기본값 무변경(선택지로만) | 제어면(설정) — 임베딩 슬롯 한글 모델 노출 | `settings-slots.contract.test.ts`(offline 모델 union·roundtrip). ⚠️ 실 다운로드/한글 회상=수동 프리페치 검증(부스 전, 2026-07-16) |
| **S-VREC** (#2 후속, FR-VRAM.4 — 2026-06-30) | GPU 프로파일(VRAM)을 정하면 **그 예산 안에서 각 슬롯에 로컬 추천이 보인다** — 두뇌 탭 GPU 프로파일 아래 추천 요약, 음성/아바타/메인 셀렉터의 추천 옵션 배지, 프로파일 슬롯 개요 배지, 온보딩에도 추천 표시. **외부 슬롯은 숨기지 않고 추천만**(선택·확인은 사용자) | 제어면(설정) — VRAM 예산→슬롯 추천 | `tier-slots.test.ts`(6/6). ⚠️ 실제 로컬 기동=Round 2(wm 로더, DEFER) |
| **S-VOICE** (FR-VOICE — 2026-06-30) | naia-local-voice(로컬 GPU 음성)를 고르면 **로컬 음성 호스트로 합성**(LLM 호스트 오용 수정). 로컬 엔진 미실행/미연결 시 **무료 음성으로 조용히 위장하지 않고** "로컬 음성 미가용"을 1회 명확히 알리고 무음. 음성 picker 채움 | 표현(speech) — 로컬 음성 정직화 | `synthesize.test.ts`(naia-local-voice host 라우팅 3건). ⚠️ 실제 합성 동작=로컬 cascade 기동(Round 2, DEFER) |
| **S-VOICE-MIGRATION** (#419, FR-VOICE.13 — 2026-08-13) | 과거 버전의 로컬 GPU 프로파일 설정(`localGpuTier`)이 남은 채 업그레이드하면 안전 마이그레이션이 로컬 음성 권한을 끄는데, 사용자는 **왜 꺼졌는지 설정 Voice 카드에서 사유를 보고** 같은 자리의 복구 버튼 한 번으로 로컬 음성을 다시 켠다. 사유 없는 침묵 비활성은 없다 — "고장"과 "정당한 꺼짐"이 화면에서 구분된다. | 제어면(설정 Voice 카드) — 마이그레이션 정직화 | `config.test.ts`(마이그레이션→notice 기록·재활성→notice 해제) + `SettingsTab.test.tsx`(notice 표시+복구 버튼) + `e2e/settings-slots.spec.ts`(폐기 필드 시드→사유 실 UI 노출) |
| **S-VOICE-READY** (#418, FR-VOICE.14~15 — 2026-08-13) | 로컬 음성이 선택된 상태에서 사용자는 "포트가 열렸다"가 아니라 **음성 엔진의 준비 신호(façade `/health` 의 TTS ready)** 를 기준으로 상태를 본다: 엔진 미실행이면 Voice Reference 영역이 침묵 대기·일반 네트워크 오류 대신 "엔진 실행 필요"를 명시하고 그 자리에서 시작할 수 있으며, 엔진이 떠 있지만 TTS 미가용이면 준비 중임을 안내한다. e2e/하니스 시드는 제품 config 스키마의 시드 빌더(`config-seed.ts`)에서 생성되어 폐기 필드가 하니스로 재유입되지 않는다(2026-08-11 voice-6g 하니스 사고 재발 방지). | 표현(설정 Voice Reference) + e2e 하니스 | `local-runtime.test.ts`(health 파싱·미도달 null) + `RefAudioSection.test.tsx`(엔진 미실행 명시 상태+시작 액션) + `config-seed.test.ts`(폐기 키 런타임 거부·마이그레이션 폐기 목록 일치) + Tauri 94 실측 `/health` |
| **S-SHELL-ISO** (#425, FR-SHELL-ISO.1 — 2026-08-13) | 개발자는 운영 설치본(Naia)을 켜 둔 채 개발 인스턴스(**Naia Dev**)를 동시에 실행한다. 두 앱은 설정·로그인·로컬 데이터를 서로 침범하지 않으며(별도 identifier + `~/.naia-dev`), 단일 GPU 음성 런타임(VoxCPM2 :8910)은 **공유**한다 — 나중에 뜬 인스턴스가 건강한 엔진을 죽이고 재스폰하는 대신 입양해 그대로 쓴다(상대 인스턴스의 발화 절단·GPU 이중 적재 방지). 뇌(naia-agent)는 인스턴스별 자식 프로세스로 비공유. | 개발 워크플로 + Windows lifecycle + 공유 GPU 표현 | Rust 단위 2건(홈 오버라이드·입양 계약) + `local-runtime.test.ts` 입양 페이로드 핀 + 실기 동시 실행 스모크(운영 발화 중 dev 기동 → 발화 무절단, 수동 1회) |
| **S-ADK-PATH-ONE-ROOT** (#664, FR-ADK-PATH.1 — 2026-09-18) | Shell Dev adk-path 가 `<workspace-root>` 이면 agent spawn env 와 SetWorkspace 도 그 루트다. leftover `C:\Users\<user>\naia-adk` clone 의 memory store 를 쓰지 않는다. | 제어면(workspace) + agent spawn | Rust `agent_spawn_env_uses_adk_path_not_leftover_home_clone` |
| **S-ADK-SOURCE** (#739, FR-ADK-SRC.1 — 2026-10-03) | 처음 설치한 사용자가 ADK 설정 화면에서 새 워크스페이스를 받으면 셸은 `nextain/naia-adk` 를 받는다(git 이 없으면 같은 저장소의 main zip). 기본 목록의 기대값은 VRM 2개, NVA 3개, 배경 6개와 음악 3개다. | 제어면(workspace) — ADK 부트스트랩(S57) | Rust `naia_adk_source_tests`, `naia_adk_source_network_tests`(수동 `--ignored`), e2e-tauri `packages/shell/e2e-tauri/specs/24-adk-setup-flow.spec.ts`(모의 받기, 설치 화면 흐름 회귀) |
| **UC-SHELL-APP-EXPOSURE-024** | 사용자는 Shell 앱 막대의 기본 동작에서 앱스토어를 바로 열고, 아바타 설정에서 나이아 비디오 스튜디오의 NVA 아바타 만들기를 시작한다. 앱스토어는 단일 Tauri 창에서 현재 로케일의 `/apps`를 열며 기존 창을 앞으로 가져오고 활성 앱을 바꾸지 않는다. Steam 판에서는 숨긴다. `+` 대화상자의 기존 앱스토어 동작은 유지한다. 슬라이드 앱은 작은 아이콘과 앱스토어 미리보기에서 발표 화면·기능을 알아볼 수 있다. | AppBar 단일 창 + 설정 Avatar CTA + Slides 패키지 아트워크 | `AppBar.test.tsx`: 기본/Steam 표시, 단일 창 포커스 및 활성 앱 불변; `SettingsTab.test.tsx`: 아바타 탭 CTA/Studio URL/오류 로그; `i18n-user-facing.test.ts`: 14개 locale 키; `e2e/app-store-nva-entry.spec.ts`: 실제 UI 표시·클릭·좁은 폭; `pnpm build:slides`: 공개 SVG 산출 확인 |
| **UC-BROADCAST-STREAM-026** | 사용자는 OBS 없이 설정의 방송 절에서 플랫폼(유튜브·트위치·치지직·숲), 서버 주소, 해상도(1080p30/720p30), 방송 키(비밀 저장소, 화면 가림)를 설정하고 AI 막대의 방송 단추로 송출을 켜고 끈다. 방송 중에는 단추에 빨간 점과 경과 시간이 표시되고, 키가 없으면 단추가 비활성화된다. 앱 화면과 앱 소리(공유 AudioContext 의 TTS + 로컬 반주, AudioWorklet 48kHz PCM)만 내보내며, 방송 중 유튜브 반주 선택 시 내 곡만 안내하고 차단한다. ffmpeg 가 비정상 종료되면 끊김 알림과 함께 10초 간격으로 최대 3회 자동 재시작하고, 방송 종료 시 `<ADK>/data-private/broadcast/log.jsonl` 에 요약 한 줄을 남긴다. | Tauri ffmpeg sidecar + `broadcast.rs` + WebAudio PCM Worklet + Settings/AiControlBar | `packages/shell/src-tauri/src/broadcast.rs` 단위 시험(플랫폼별 `-g`/비트레이트·키 `***` 마스킹·곁프로그램 탐색 순서·리눅스 캡처 자리 오류·`log.jsonl` 한 줄 기록); `packages/shell/src/lib/__tests__/broadcast.test.ts` 단위 시험(PCM 프레임 묶기·유튜브 반주 차단·기록 요약·키 마스킹) |
| **UC-APP-STORE-UPDATE-WINDOW** | 사용자는 앱바 스토어 버튼을 여러 번 눌러도 앱스토어 창 하나만 열고, 다시 누르면 그 창을 앞으로 가져온다. 서명·SHA-256·매니페스트·권한 검증을 통과한 같은 앱은 같은 버전으로 복구 설치할 수 있고, 더 낮은 버전은 설치 거부된다. 권한이 넓어지면 추가 권한을 보고 명시적으로 승인해야 한다. 업데이트 준비/교체가 실패하면 기존 앱과 private data root가 남는다. 설치·삭제가 성공하거나 스토어 창을 닫으면 메인 창이 설치 앱 목록을 다시 읽어 앱바에 반영한다. | Tauri app-store 창 + 스토어 설치·삭제 이벤트 + 설치 앱 목록 새로고침 | `app.rs` store update lifecycle tests; `AppBar.test.tsx` 단일 창/포커스; `App.tsx` store event listener contract; Playwright `e2e/app-store-nva-entry.spec.ts`: 기본·빈 목록·진행·성공·오류·좁은 폭과 close refresh |
| **S-VOICE-AVATAR** (FR-VOICE.5 — #397 갱신) | Windows 8GB 프로파일은 LLM을 외부(Naia 계정·원격 Ollama·외부 API)에 유지한다. 로컬 표현은 VoxCPM2 W8A16 + TensorRT LocDiT 음성을 재생하고 **같은 WAV를 Ditto TensorRT-native `/stream`에 직렬 전달**해 립싱크한다. 음성 서버 미가용이면 NVA idle을 유지하고 1회 알림+무음 원칙을 따른다. | 표현(speech+avatar) — 외부 두뇌와 GPU 표현의 half-duplex 결합점 | `synthesize.test.ts` · cascade-renderer.test.ts(지워짐, 700f855c) · 실제 :8910→:8901/:8902 façade probe · Tauri 94 NVA 출력/발화 |
| **UC-WIN-NVA-8G** (#397·#413, FR-CASCADE.9~14 — 2026-08-02) | Windows의 **지원되는 NVIDIA GPU, VRAM 8GB 이상** PC에서 Naia 계정의 외부 LLM(원격 Ollama 또는 외부 API)을 그대로 사용하면서 로컬 음성과 NVA 비디오 아바타를 실행한다. 프로파일 UI는 CUDA·INT8·TensorRT·VoxCPM2·Ditto 같은 구현명을 노출하지 않는다. 프로파일은 LLM provider/model/host를 바꾸거나 로컬 Ollama·NPU를 설치/기동하지 않는다. 보안 저장소의 Naia 로그인은 재시작 뒤 NVA 렌더와 회원 manifest에 복원되며, 일반 설정 동기화가 이를 로그아웃으로 덮지 않는다. 8GB 미만 또는 VRAM 미확인 상태에서는 NVA 선택·자동기동·재시작 복원을 모두 막고 VRM으로 안전하게 복귀한다. 초기화가 느리거나 실패해도 NVA Player는 idle 화면을 먼저 표시한다. 실시간 속도는 지원 조건이 아니다. | 제어면(온보딩·프로파일·두뇌·아바타) + 표현(NVA Player) + Windows lifecycle | secure-store App 회귀 · `adk-store.test.ts` manifest 재덮기 회귀 · `VideoAvatarCanvas.test.tsx` · `vram-tiers.test.ts` · `nva-gate.test.ts` · `SettingsTab.test.tsx` · 실제 `tauri:dev` manifest/8910 health/NVA 캡처 |
| **UC-LOCAL-LLM-MODEL-PULL-759** (#759 단계 3, 6) | 8GB 장치 사용자는 Settings에서 Rust 정책의 초기 4B 후보(Q4_K_M)를 확인하고, 정확 태그·게시 크기·출처·카탈로그 라이선스와 게시 크기의 2배 이상인 디스크 여유를 본 뒤 명시적으로 받기를 확인한다. 초기 후보는 VRAM 실측 적합 판정이 아니며, 실측 전 자동 fallback/recommendation 없이 사용자가 모델을 고른다(0.8B 자동 fallback 없음, 9B 수동 선택만). 관리 서버는 셸 전용 `app_data_dir()/ollama/models`를 사용하고 기존 Ollama 폴더는 유지한다. 받기 시작 전 공간·경로 검사가 불가능하면 차단하고 필요한/가용 용량을 알 수 있을 때 표시한다. 준비된 관리 서버에서만 진행·취소·재시도·오류를 확인한다. 앱을 다시 열면 받기 이력은 이어지지 않아 사용자가 다시 시작하며 Ollama는 남은 조각을 재사용할 수 있다. 완료 뒤 `/api/tags`가 갱신되고, 대기 중 provider/host/model 선택을 사용자가 바꾸지 않았을 때만 확인한 태그가 기존 Ollama 모델 설정에 저장되어 기존 대화 admission 경로로 전달된다. 관리형 로컬 Qwen 요청만 정책의 8192 context를 받고, 원격 Ollama·다른 모델·다른 공급자는 기존 경로를 유지한다. 외부·원격 Ollama의 목록·선택은 유지하고 pull 요청은 보내지 않는다. 기존 로컬 음성은 자동 중지하지 않는다. | Settings — 후보 선택·확인·진행·복구 + Ollama 대화 모델 연결 | `SettingsTab.test.tsx`, `ChatArea.test.tsx`, `ollama-runtime.test.ts`, `ollama-chat-admission.test.ts`, `i18n-user-facing.test.ts`; `packages/shell/e2e/ollama-settings.spec.ts`의 기본/정책 대기/확인/진행/취소/재시도/오류/성공/원격/좁은 폭 + `thinking-settings.spec.ts` 회귀; Ollama fake-fetch의 `options.num_ctx`
| **UC-LOCAL-MODEL-VRAM-RESERVATION** (#757 단계 4 · #758 접점) | 사용자가 로컬 음성 또는 로컬 LLM 시작을 요청하면 Shell은 fresh inventory로 stable device ID를 확인하고 예약을 원자적으로 처리한다. 승인 예약량이 `Some(bytes)`이면 provider의 `available_vram_bytes`가 알려져 있고 충분해야 하며, 총 VRAM으로 대신하지 않는다. 승인 예약량이 `None`이면 가용량 확인·차감 없이 종류 단위 lease를 허용하고 조회 바이트는 `null`로 표시한다. 8 GiB 장치에서는 음성과 로컬 LLM을 함께 승인하지 않고 기존 실행을 유지한다. 8 GiB 초과 장치의 서로 다른 종류 공존 정책은 결정 전 `policy_undecided`로 거절한다. 프로파일별 예약량은 추정하지 않고 Pending으로 둔다. 기존 오류 전달 형식은 유지하고 새 UI 문구·대기열·자동 종료를 만들지 않는다. 시작 준비·실행 전이와 실패·자식 회수 뒤 반납 규칙은 두 종류의 lease에 동일하게 적용한다. Naia 계정 실시간 음성은 이 예약에서 제외한다. | 로컬 모델 시작·종료 수명주기 + 장치별 예약 계약 | `vram_reservation.rs` fixture tests: byte admission·8 GiB 충돌·kind-only Voice 승인/unknown availability/LocalLlm 충돌/retry/중복 release·snapshot null·child reap · `lib.rs` released 프로파일 수치가 None으로 유지되고 시작 요청에 전달되는지 확인 · Settings/Onboarding 회귀 |
| **UC-WIN-VOICE-6G** (#406, FR-CASCADE.20~22 — 2026-08-01) | 등록 후 Naia에 로그인한 사용자는 Windows NVIDIA RTX VRAM 6GB 이상 PC에서 기존 Naia 계정 LLM·원격 Ollama·외부 API 설정을 유지하면서 로컬 VoxCPM2 W8A16 + TensorRT LocDiT 음성을 사용한다. Shell은 3D VRM을 유지하며 Ditto/NVA/로컬 LLM/Ollama/NPU/STT를 시작하지 않는다. 로그아웃 또는 VRAM 미달이면 profile/manifest/IPC가 모두 fail-closed다. 첫 기동이 느려도 기능 대상이지만 실시간 속도와 실제 6GB cold boot는 측정 전 보장하지 않는다. 실제 화면 검증 자산은 `naia-settings/vrm-files/01-OL_Woman.vrm`이며 SHA-256으로 동일성을 고정한다. | 설정 프로파일 + 외부 대화 + 로컬 TTS + VRM + Windows lifecycle | `vram-tiers` · `tier-slots` · `config` · `slots-manifest` · Settings Playwright · Rust account/VRAM/install tests · manager profile/manifest/launch tests · labs CPU-quantization tests · 실제 Tauri Shell voice/VRM probe |
| **UC-SHELL-RECOVERY** (#406, FR-RUNTIME.1/FR-VOICE.10/FR-SETTINGS.1 — 2026-08-01) | 통합테스트 뒤 일반 `pnpm run tauri:dev`를 실행해도 Shell은 실제 ADK와 Naia 계정의 외부 LLM을 로드해 대답한다. 로컬 음성 목록은 파일명 대신 사람이 읽을 수 있는 이름을 보이며, 준비되지 않은 Connections 설정에는 들어갈 수 없다. 일반 dev/build와 release staging은 `agent-pairing.json`의 exact Agent commit·proto SHA, 필수 entrypoint/proto, clean checkout을 함께 만족하는 같은 paired-agent resolver 결과를 사용하며, 잘못된 sibling을 조용히 선택하지 않는다. | 일반 개발 실행 + 외부 LLM + 로컬 음성 설정 | 환경 scrub·E2E sentinel·path-cache 격리 단위, paired-agent resolver targeted coverage(candidate order, exact commit/proto/clean rejection, dev/build same selected root), Settings/RefAudio FE, 실제 Tauri `SetWorkspace loaded=true`와 채팅 응답 |
| **UC-WIN-VOICE-CONTINUOUS** (FR-VOICE.11~12 — 2026-08-01) | 여러 문장 답변에서 첫 문장만 들리고 나머지가 `429 busy`로 사라지지 않는다. 첫 문장을 생성한 뒤 다음 문장을 한 개씩 준비하며, 생성이 재생보다 느릴 때는 한 문장을 더 버퍼링해 문장 사이의 무음을 줄인다. 사용자가 음성으로 끼어들어 앞 발화를 끊었을 때도 서버에 남은 이전 GPU 작업이 끝날 때까지 새 첫 문장을 제한적으로 재시도해 무음 응답으로 버리지 않는다. | Windows 6GB VoxCPM2 + Shell VRM 연속 발화 | ChatArea/AudioQueue 단위 + synthesize busy retry/abort + 실제 façade 연속·겹침 로그에서 최종 200 |
| **UC-WIN-VOICE-WARMUP** (#519, FR-VOICE.19 — 2026-08-31) | #688 로 개정: 엔진이 실시간보다 느려도 답 전체를 기다리지 않는다. 첫 문장은 준비 후 약 1초 뒤에, 이후 문장은 준비되는 대로 들린다 (루크 2026-09-22). 로컬 음성 엔진이 기동/재설치 직후라 합성이 실시간보다 느린 동안(RTF>1), 사용자는 "쉬었다 째지는" 언더런 발화 대신 기존 "음성 모델 준비 중…" 표시를 본다. 폴백 음성으로 바꾸지 않는다(루크 결정 2026-08-31). 재생은 ① 엔진이 실시간 속도를 회복하거나(RTF<1) ② 답변 전 문장이 WAV로 완성된 뒤(complete-then-play, 갭 0) 시작한다. 임의 시간 캡으로 굶주린 큐를 강제 재생하지 않는다. | Windows 로컬 음성 워밍업 + 재생 게이트 | `local-voice-scheduler.test.ts` warming hold 3해제조건 + `sentence-pipeline.test.ts` 전 문장 RTF 측정·preparing 이벤트 |
| **UC-WIN-NVA-LATENCY** ([alpha-adk #14](https://github.com/nextain/alpha-adk/issues/14), REQ-051, FR-CASCADE.15~19 — 2026-07-31) | 같은 외부 LLM 대화 경로에서 사용자는 요청이 겹쳐도 숨은 GPU 대기열 때문에 앞선 발화까지 느려지지 않는다. 사용자가 발화를 중단하면 Shell의 미디어 요청과 Ditto 작업이 종료되고 NVA idle로 돌아간다. 성능 판정은 같은 텍스트·음성지문·NVA·warm 상태에서 요청→첫 오디오, 첫 미디어 바이트, 첫 Shell 발화 프레임, 전체 완료, A/V 종료차, 취소 회수 시간을 전후 비교한다. 완성 A/V 응답 캐시는 사용하지 않는다. | Shell MSE/취소 + cascade 스트림 수명 + Ditto TRT 역압력 + manager 실행 환경 | P02: labs `test_render_admission.py`(첫 요청·동시 429·해제), manager `test_service_plan.py`(렌더 크기), Shell `cascade-renderer` 단위/FE(AbortSignal·MSE 조기 재생), cascade adapter 취소 테스트, Tauri 94 실제 NVA 계측 |
| **UC-WIN-NVA-TTS-SYNC** (FR-VOICE.8~9 — 2026-08-01) | TTS를 켠 사용자가 메시지를 보내면 Shell은 `생각 중 → 음성 처리 중 → 렌더 중`을 현재 언어로 보여 준다. 답 텍스트는 음성 상태와 무관하게 도착하는 대로 화면에 나타난다(2026-09-07 #571 로 개정 — 그전에는 재생 시작까지 가렸고, 음성이 느린 기계에서 그 가림이 본문을 무기한 붙잡았다). Ditto video가 `playing`에 들어가면 음소거가 풀리고 진행 표시가 사라지며, ESC·새 발화·합성 실패에서도 이전 답변이나 상태가 늦게 되살아나지 않는다. 느린 처리 중에도 화면이 멈춘 것처럼 보이지 않아야 한다. | ChatArea 즉시 렌더 + AudioQueue/Cascade playback callback + 14-locale i18n + GPU single-flight | `ChatArea.test.tsx` 느린 합성 중 본문·비용 배지 노출/CJK/실패/ESC · `i18n-output-stage.test.ts` · Tauri 94 실제 4060 |
| **UC-VRM-EXPRESSION** ([#361](https://github.com/nextain/naia-shell/issues/361)·[#422](https://github.com/nextain/naia-shell/issues/422), FR-AVATAR.1) | Naia 전용 VRM 1.0을 선택한 사용자가 TTS 응답을 들으면 텍스처 전환형 `aa/ih/ou/ee/oh` 입모양이 한 번에 하나씩 모두 나타나고, 발화 종료·중단 시 입이 즉시 닫힌다. 생각 신호에는 외주 모델의 custom `think` 표정을 사용한다. 이 경로는 실제 음소 동기화가 아닌 발화 상태 기반 5모음 시뮬레이션이며, 전신 동작은 별도 VRMA 클립이 제공된 경우에만 가능하다. | UC2/S19 ExpressionPort(VRM) | mouth.test.ts(지워짐, 2c218adb) 5모음·binary/continuous·VRM 0.0·정지, `expression.test.ts` think 우선·fallback, 외주 VRM 메타데이터 실측 |
| **UC-VRM-ACTIVE-EXPRESSION** ([#423](https://github.com/nextain/naia-shell/issues/423), FR-AVATAR.2) | 사용자가 질문하면 Naia가 대기 중 custom `think` 표정을 보이고, 응답의 명시적 감정 표정과 실제 음성 발화 5모음 입모양을 함께 사용한다. 감정은 마지막 음성이 끝날 때까지 유지되고 취소·중단·오류 시 neutral로 안전하게 돌아온다. 외주 파일의 blink·lookAt·hair springBone과 외부 idle VRMA는 계속 동작하되, 파일에 없는 전신 감정 모션은 실행하지 않는다. | UC2/S19 ExpressionPort(VRM) + audio playback lifecycle | `ChatArea.test.tsx` request/emotion/TTS/interrupt, `pipeline-voice.spec.ts`, mouth.test.ts(지워짐, 2c218adb), `expression.test.ts`, `AvatarCanvas.tsx` load-time sync |
| **UC-WIN-NVA-8G evidence correction** | #397 supersedes the CPU/NPU Ollama brain clauses in S-VOICE-AVATAR and S-8G: the LLM remains external and only VoxCPM2 W8A16 + TensorRT LocDiT and TensorRT-native Ditto run locally. | Same surfaces as UC-WIN-NVA-8G. | Implemented automation: `VideoAvatarCanvas.test.tsx` (idle/start failure/retry/<8GB no-start), `capability-settings.spec.ts`, `settings-slots.spec.ts`, Rust `cascade_vram_requires_detected_nvidia_8gb_or_more`, windows-manager profile/manifest tests, and Tauri 94 real 4060 output path. Model-wide VoxCPM2 TensorRT and model-wide RTX compatibility gates remain follow-up work. |
| **S-BGM-SKILL** (UC8/FR-BGM.1 — 2026-07-16, 시연 크리티컬) | 사용자가 나이아에게 **"잔잔한 음악 틀어줘"** 라고 하면 나이아가 `skill_youtube_bgm` 도구로 BGM 위젯을 제어한다 — 메타데이터만 검색(사이드카 :18791)해 첫 결과를 선택하고, YouTube 재생은 공식 iframe에서 한다. 정지·일시정지·재개·다음/이전(즐겨찾기)·볼륨도 위젯을 통해 제어한다. 셸 `<audio>`는 로컬 파일만 재생한다. new-core 이식에서 도구 등록 배선이 누락된 갭을 해결한다. 배선 = 앱(환경) 도구 경로(E1 — agent 무변경): 부팅 등록 → `app_tool_call` → 셸 실행 → 위젯이 듣는 `bgm_youtube_*` 이벤트. | 환경(ambiance) — 위젯 도구화, 뇌 무변경 | `bgm-skill.test.ts` — 검색 입력, 검색 결과 메타데이터(스트림 필드 제외), 액션과 이벤트 payload; `BgmPlayer.test.tsx` — YouTube 선택은 공식 iframe을 쓰고 `<audio>`에 YouTube 주소가 없으며 로컬 재생은 로컬 Blob URL만 사용; `e2e/bgm-skill.spec.ts` — 부팅 등록과 채팅 도구 호출 후 iframe 재생 상태 확인; `e2e/bgm-youtube-live-smoke.spec.ts` — 실제 `/yt/search` 응답으로 고른 동영상의 공식 iframe이 미디어 시계를 진행 |
| **S-CASCADE-HISTORICAL** (Round 2, 2026-06-30) | 과거 8GB 음성 단독/fp16 가정 기록. **현재 Windows 8GB 실행 계약이 아니다.** 현재는 `windows_trt_8g`가 VoxCPM2 W8A16 + TensorRT LocDiT와 Ditto를 함께 계획한다. | 이력 | 현재 시나리오는 UC-WIN-NVA-8G 참조 |
| **S-8G-HISTORICAL** (2026-07-08) | 과거 로컬 LLM/아바타/both 3모드와 8GB 음성 클라우드 전용 가정. **Windows `windows_trt_8g`에는 적용하지 않는다.** | 이력 | 현재 시나리오는 UC-WIN-NVA-8G 참조 |
| **S-CASCADE-T3** (BYO 원격 cascade, 2026-07-15) | 로그인 사용자가 직접 운영하거나 별도로 제공받은 Host URL을 입력한다. 이는 향후 Nextain cloud cascade와 별개이며 현재 cloud endpoint·entitlement·자동 폴백을 뜻하지 않는다. 명시한 Host가 로컬 façade보다 우선한다. | 제어면(설정) + 표시계면(NVA idle/발화) | `config.test.ts`·`capability-settings.spec.ts`·nva-remote-idle.live.spec.ts(지워짐, 700f855c) |
| **S-VN** (#ui-reorg, 신규 — 2026-06-29) | 홈(기본) 화면에서 naia와 **몰입형 VN 대화** — 전체화면 VRM 아바타 + 하단 넓은 대화박스(탭 없는 집중형). 좁게 떠 있던 채팅 앱 제거("대화 집중 안 됨" 해소) | 표현(셸 UI) — 단일 ChatApp을 CSS로 재배치(variant=vn), 무리마운트 | `119-pty-terminal.spec.ts` T6(VN variant 노출). ⚠️ 미감=실 앱 |
| **S-WS4** (#ui-reorg) | 워크스페이스 진입 시 **4단 관제탑**: 대화창(좌 레일)·워크트리·문서뷰어(상)+터미널(하)·서브에이전트 리스트. 레일 접기·상하 비율 자유 리사이즈·터미널 탭/그리드 | 표현(셸 UI) — App.tsx `data-ui-mode` 파생 + WorkspaceCenterArea center 상하분할 | T7(레일 variant)·T8(레일 접기 시 ChatApp 무리마운트)·T9(문서뷰어/터미널 분할) + 91 18/18(무회귀) |
| **S-DOC** (#ui-reorg) | 대량 작업문서를 **탭으로 유지·전환**(문서 탭바)해 "터미널에서 문서 찾기 어려움" 해소. 서브에이전트 클릭 시 그 에이전트 최근문서가 탭으로 surface. Ctrl+P QuickOpen 유지 | 표현(셸 UI) — `openDocs` 상태 + DocTabBar | T10(세션 클릭→문서 탭 surface) + 91 S3/S6(에디터 무회귀) |
| **S-ASK** (#ui-reorg) | 터미널 출력의 파일경로 **클릭=문서뷰어에서 열기 / Alt+클릭=대화창에 AI 질의**. 문서 탭에도 AI 질의(✦) 버튼 | 표현(셸 UI) — Terminal link provider Alt 분기 + 기존 `naia:ask-ai` 재사용 | `Terminal.tsx` activate Alt 분기. ⚠️ xterm 링크 클릭=실 앱 |
| **S-INSTALL** (#377, FR-INSTALL — 2026-07-17) | 사용자가 **설치 파일을 받아 자기 OS(Windows/Linux/macOS)에 설치하고 첫 실행**한다 — Windows 는 NSIS(사용자 권한, 관리자 불요, **WSL 불요**) + MSI(관리자 설치 — WiX 표준), Linux 는 deb/rpm/AppImage, macOS 는 app/dmg(**arm64(Apple Silicon) 전용** · 미서명 — 우클릭 열기). Node 런타임이 3 OS 모두 동봉되어 **Node 미설치 머신에서도 에이전트가 뜬다**. 개발자는 clean checkout 에서 **명령 1개**로 자기 OS 의 설치 파일을 재현 빌드한다(수동 파일 배치 0). 플랫폼 차이(타깃·동봉 리소스·설치자 설정·기대 산출물)는 **매트릭스 데이터 1곳**이 정의하고, 스크립트는 OS 별 분리 없이 1개 | 배포(설치·첫 부팅) — 매트릭스→생성 conf, OS 분기=데이터 | `scripts/__tests__/platform-matrix.test.ts`(매트릭스 스키마 + conf 생성 golden, 3 OS) [단위] · `check-build-contract.mjs` PASS [계약] · **Windows 실측: 실 NSIS 무인 설치(/S) → 설치본 기동 — 핸드셰이크 AND `[Naia] node = ` 포함 줄이 최소 2줄 AND 전부 `$INSTDIR` 하위**(2조건, FR-INSTALL.4 — 빌드 머신엔 시스템 node 가 있어 기동만으론 번들 분기가 증명 안 됨. 개수 단언은 공허참 차단)(e2e-tauri `TAURI_BINARY` 설치 경로 지정) · **Linux: CI ubuntu job 이 deb 설치 → xvfb 기동 스모크 — 마커 `[Naia] agent-core gRPC @` **AND** node 줄 최소 2줄 **AND** 그 경로가 전부 설치본 resource_dir 하위**(R5: "PATH 에서 node 제거" 는 폐기 — 폴백이 PATH 무관하게 nvm 디렉토리를 직접 스캔하므로 번들 node 를 증명하지 못함. mutation probe 로 red 도 확인) — **Windows·Linux 양쪽 모두 판정 범위 = 마지막 `=== Session started ===` 포함 줄 이후**(`naia.log` 는 누적 파일) · macOS 실빌드 = CI(`build-installers.yml`) · **산출물 검증 스크립트 `scripts/verify-artifacts.mjs` 실행(빌드 머신 + CI 3 OS) + 부정(negative) 케이스 단위 테스트**(FR-INSTALL.6). ⚠️ mac = **arm64 전용**(CI `macos-latest` = arm64 러너, Intel 산출물 미제공 — 후속) + 실기기 설치 실측 미보유(정직 표기: 이번 완료선 = arm64 CI 빌드 성공) |
| **UC-CLI-OPEN** ([#484](https://github.com/nextain/naia-shell/issues/484), FR-CLI.1~3) | 설치 사용자가 새 터미널에서 `naia`를 실행하면 Naia Shell이 열리거나 기존 창이 포커스된다. `naia <file>`은 상대 경로를 호출 터미널 기준으로 해석해, 셸이 꺼져 있든 실행 중이든 같은 워크스페이스 에디터에 해당 파일을 연다. 존재하지 않는 경로와 디렉터리는 열지 않는다. | 설치 alias/PATH 스모크 · Rust 인자/경로 계약 테스트 · 실행 중/콜드 스타트 네이티브 인수 테스트 |

| **S-MAC-UNIVERSAL** (#505, FR-INSTALL.7 — 2026-08-27) | macOS 사용자는 Intel 또는 Apple Silicon Mac에서 동일한 Universal `Naia.app`을 실행한다. 릴리스 운영자는 동일 커밋을 `macos-15-intel`과 `macos-15`에서 각각 빌드하고, 공통 경로의 Mach-O(셸·Node·네이티브 Node 모듈)를 재귀 병합한다. `darwin-x64`/`darwin-arm64` 또는 `bin/.../darwin/x64`/`darwin/arm64`처럼 런타임 선택용 경로에 든 네이티브 payload는 두 slice를 함께 보존하되, 경로와 slice가 다르거나 그 밖의 한쪽 파일 누락·일반 파일 불일치·thin Mach-O가 있으면 Universal 산출물을 만들지 않는다. Developer ID 인증서가 있을 때만 아키텍처별 앱을 서명해 DMG에 담으며, Universal 조립으로 무효화된 서명은 결과 앱의 모든 Mach-O를 다시 서명해 복구한다. App Store Connect 키가 있을 때는 공증·staple하고, 없으면 서명 상태로만 산출한다. 내부 unsigned 빌드는 서명과 공증을 건너뛴다. 기존 단일 아키텍처 app/dmg는 유지한다. | 배포 — 두 독립 빌드 → 재귀 `lipo` → hardened-runtime 재서명 → 조건부 공증/staple → 코드 서명·공증 검증 | `assemble-macos-universal.test.ts`(파일 집합·분류·thin 바이너리 부정 계약), Intel 실기기 설치본 스모크(agent/BGM/번들 Node), CI arm64+x64 빌드 및 Universal 전체 Mach-O 검사, `codesign --verify --deep --strict --verbose=2`; 공증 자격증명이 있는 경우 `spctl -a -vv -t exec` 및 `xcrun stapler validate`. Apple Silicon 실기기 실행은 별도 출시 증거로 남긴다. |

> S-INSTALL의 arm64-only 표기는 #377 완료 당시의 역사적 기준이다. #505 이후 macOS 릴리스 경로는 S-MAC-UNIVERSAL/FR-INSTALL.7을 따른다.

> **S-INSTALL #411·#412 보강(2026-08-02):** paired Agent와 로컬 의존 프로젝트의 pnpm 버전이
> 서로 달라도 스테이징은 각 `package.json#packageManager` 선언을 Corepack으로 실행한다.
> 설치·빌드·deploy는 비대화식 `CI=true`로 수행해 TTY 확인 대기나
> `ERR_PNPM_BAD_PM_VERSION` 없이 clean installer와 `tauri:dev`를 재현한다. 설치 스테이징과
> dev 시작은 하나의 package-manager resolver를 공유한다. 검증은 `package-manager.test.ts`,
> `platform-matrix.test.ts`와 실제 Windows NSIS/MSI 빌드·release/dev 시작 스모크다.

> 격리 라벨: S-VRAM 의 로컬 serving/auto-download = `unimplemented`(loader device RTF gate, private tier manifest). S-TTS/S-CAP 라이브 왕복 = 측정 천장(실 앱), 코드 결함 격리 아님.

> **UC-AV 과거 연구 기록 (2026-07-08~09):** 아래 8GB 3모드·음성 클라우드 전제는 Windows `windows_trt_8g`에 적용하지 않는다. T3 원격 URL 계약 등 독립 기능의 이력은 유지한다. 현재 Windows 시나리오는 UC-WIN-NVA-8G와 [`windows-8gb-nva.md`](windows-8gb-nva.md)를 따른다.
> - **UC-AV.1 8G 로컬 집중 3모드**: 8GB 사용자가 프로파일에서 로컬 집중 택1(로컬 LLM만 / 비디오 아바타만 / 둘 다) — 동시 구동 불가라 배타. 음성(VoxCPM2)은 8G 에선 **항상 클라우드**. 기본=llm(프라이버시). 수용기준: focus 셀렉터 3옵션 노출·resolveLocalCapabilities 배타 해소(llm→[llm]·avatar→[avatar]·both→[llm,avatar])·tts 로컬 제거. 검증(P02): `vram-tiers.test.ts`(resolveLocalCapabilities·normalizeLocal8gFocus)·wm `test_manifest.py`(focus 배타·voice→avatar 마이그레이션·비8G 무시·**tts_ 전체 스트립**)·`capability-settings.spec.ts` FR-5.
> - **UC-AV.2 VRAM 프리플라이트 강등(정직)**: free VRAM 부족 시 로컬 LLM→클라우드 강등 + 명확 경고(무료/로컬 위장 금지). ★실측: 8G both(llm 4.0 + avatar 2.6 = 6.6) > 프로덕션 budget(8 − margin 1.5 = 6.5) → **LLM 강등(아바타만 로컬)**. 수용기준: `llmFallbackToCloud=true` 시 `local-llm-vram-fallback` 배지. 검증: `vram-tiers.test.ts`(fit 폴백 + margin 1.5 fidelity)·`capability-settings.spec.ts`(fallback 배지).
> - **UC-AV.3 아바타 cascade capability 게이트**: 비디오 아바타는 로컬 avatar 제공(또는 naia 로그인) 없으면 선택 불가 + 안내(`avatar-cascade-required`). 검증: `capability-settings.spec.ts` FR-7(게이트·로그아웃 교차).
> - **UC-AV.4 립싱크 노트**: 비디오 아바타 선택 + TTS off → "립싱크엔 TTS 필요" 경고(`nva-lipsync-note`). 8G avatar 모드=음성 클라우드라 TTS 필수 안내. 검증: `capability-settings.spec.ts` FR-6.
> - **UC-AV.5 T1 로컬 네이티브 cascade auto-spawn**: wm `loader launch` → 파사드 :8910 + VRAM 예산 내 서비스(Ditto TRT :8902 / VoxCPM2 :8901) spawn·감독, stdout `CASCADE_READY {json}` 핸드셰이크, 자식 사망 시 teardown. **★실증 2026-07-09 (이 RTX 4060 8GB)**: 3서비스 완전 spawn·`CASCADE_READY`·full 모드 — Ditto TRT SDK ready 7.7s(tensorrt-native)·VoxCPM2 int8 CUDA bfloat16 로드·파사드 `avatar_enabled+tts_enabled`. naia-shell 앱 자체 launch 도 파사드 기동 확인. 검증: wm `test_launcher.py`·`test_service_plan.py`·loader plan/launch 실행·naia-shell Rust `start_cascade`. ⚠️ **얼굴 프레임 렌더 = NVA 캐릭터 번들 로드(/load_nva=추출 dir) 후**(P4 통합, 앱이 캐릭터 config 로 처리) — measurement-gated(F1), 사용자 실기.
> - **UC-AV.6 T3 원격 cascade URL**: 로그인 사용자가 아바타 설정에서 NVA 선택 후 `cascadeRuntimeUrl`을 입력한다. URL은 http/https만 허용하고 정규화한다. 명시한 NVA Host가 로컬 파사드보다 우선하며 원격 장애 시 로컬 Ditto를 암묵 기동하지 않는다. 원격 뷰어는 `GET /health` 후 query 없는 `GET /idle` 전체 응답을 Blob URL로 반복 재생하며, `/load_nva.dir`이 서버 로컬 경로라는 계약 때문에 원격 서버에는 이를 호출하지 않는다.
> - **UC-AV.8 원격 NVA 결합 발화**: 명시한 원격 NVA Host가 있으면 응답 텍스트를 `/stream_text`로 보내고 서버가 mux한 VoxCPM2 음성+아바타 영상을 그대로 재생한다. 이 경로에서는 Shell의 별도 음성 호스트를 호출하거나 음성을 중복 재생하지 않는다. 배경 투명은 원격 cascade의 VP9 알파 출력이 활성일 때만 제공한다.
> - **UC-AV.7 voiceprint 불변(NFR)**: Naia가 VoxCPM2를 사용할 때 **음성지문(ref)은 필수**이며 무지문 합성을 허용하지 않는다. 이 원칙은 Windows 8GB 로컬 VoxCPM2 W8A16 + TensorRT LocDiT에도 적용된다. 검증: voiceprint guard와 façade `/ref/voices` 팔레트.

## S-RADIO-DJ — 개인 라디오 DJ·행사 소개 (Shell 기본 스킬, #362·#405)

| 시나리오 ID | 사용자 흐름 / 완료 조건 | 책임·검증 |
|---|---|---|
| **S-RADIO-DJ-1** | 사용자가 DJ 모드에서 곡을 요청하면 Shell은 `requested → loading → playing`의 실제 관측값, 곡 정보·길이·진행 위치를 반환한다. 곡 A 다음 곡 B로 바꾼 뒤 늦게 도착한 A 오류는 B의 상태나 소개를 바꾸지 않는다. | Shell 관측 사실: FR-RADIO-DJ.1~2. 로컬 fixture E2E: A→B→late A error. |
| **S-RADIO-DJ-2** | YouTube가 재생 불가·임베드 제한·로딩 시간초과이면 DJ는 재생 성공처럼 말하지 않는다. 자동재생 opt-in일 때만 대체곡을 한 번 시도하고, 그 외에는 한 번의 짧은 안내 또는 침묵으로 끝낸다. | Shell 오류 분류 + agent의 근거 있는 멘트: FR-RADIO-DJ.2·5. |
| **S-RADIO-DJ-3** | 연속 발화·DJ·행사 소개에서 agent가 다음 발화 전 Shell 관측값을 확인한다. 곡이 충분히 진행되지 않았거나 쿨다운 중이거나 사용자가 말하는 중이면 새 멘트와 TTS를 만들지 않는다. `speakPermit` 발급 뒤 사용자 발화/채팅이 시작하거나 재생 sequence가 바뀌면 permit을 폐기하고 DJ TTS는 0회여야 한다. | agent 소유 스케줄러, Shell의 단일 사용 permit·원자적 TTS 직전 재검증: FR-RADIO-DJ.3~4. |
| **S-RADIO-DJ-4** | 동의한 사용자에게만 유효한 IANA 시간대와 신선한 날씨 결과를 DJ/행사 맥락에 맞게 짧게 쓴다. 동의를 철회하면 원 좌표와 날씨 캐시가 폐기되고 이후 멘트에 날씨가 나오지 않는다. 잘못된 시간대는 정규화/시간 언급 비활성으로 관측 가능하게 처리하며, DST 경계도 일관되게 계산한다. | 최소 노출·TTL·정밀도·폐기·유효/무효 IANA·DST 검증: FR-RADIO-DJ.6~7. |
| **S-RADIO-DJ-5** | DJ가 곡 제목·아티스트·길이를 언급할 때는 현재 `playbackId`의 관측된 `playing` 결과에 근거한다. 명령 접수 성공만으로는 소개하지 않는다. 5초가 지난 `playing` 스냅샷이 `ended/error`로 바뀌면 재관측 뒤 소개·TTS를 하지 않는다. | 도구 결과→activity provenance·freshness 계약: FR-RADIO-DJ.1·5. |
| **S-RADIO-DJ-6** | CI는 외부 YouTube 의존 없이 로컬 iframe event fixture로 ready/playing/error/ended와 도구 결과·발화 조건을 검증한다. 실제 YouTube 검증은 부스/릴리스 전 선택적 smoke로 분리한다. | 결정론적 Tauri E2E + 선택적 smoke: FR-RADIO-DJ.7. |
| **S-RADIO-DJ-7** | 외부 LLM과 Windows 로컬 TRT를 함께 쓰는 개인 라디오에서 곡 A의 `playing`을 확인한 뒤 자동 DJ 문장을 만든다. 문장은 음성 준비 전에는 채팅에 노출하지 않고, VoxCPM2가 만든 같은 오디오를 Ditto에 보내 영상 재생이 시작될 때 표시한다. activity가 곡 B를 요청하면 현재 곡과 대기열을 교체하고 B의 `playing`을 확인한 뒤 한 번만 다시 말한다. 렌더 중 사용자가 Enter로 끼어들면 250ms 안에 현재 렌더를 취소하되 BGM은 유지한다. | 실제 Tauri + TRT NVA 통합: 94-avatar-4060-facade.spec.ts(지워짐, 700f855c); Shell #405, agent #103. 일반 채팅의 BGM 요청은 기존 대기열 의미를 유지한다. |

| **S-RADIO-DJ-8** | 사용자가 설정의 스킬 탭을 열면 `Youtube Radio DJ`가 시스템 스킬 다음이자 `memo` 바로 앞에 다른 기본 스킬과 같은 2열 카드로 보인다. 접힌 상태에는 짧은 설명만 표시되고, 카드를 누르면 대기시간·멘트 간격·시간대·BGM 자동재생 상세 설정이 펼쳐진다. 처음 열어도 숫자 입력이 비어 있지 않으며 자동 발화는 사용자가 켜기 전까지 시작하지 않는다. | FR-RADIO-DJ.9. Settings RTL + `settings-slots.spec.ts` Playwright. |
| **S-RADIO-DJ-9** | 사용자가 어느 언어로든 “계속 음악을 골라 소개해 줘”처럼 유사한 뜻을 말하면 LLM이 `radio_dj` 모드를 선택해 음악 재생과 능동 발화를 함께 켠다. 단순히 한 곡이나 BGM을 요청하면 `player`로 실행되어 능동 발화 설정을 바꾸지 않는다. | FR-RADIO-DJ.10. 키워드 매칭 없이 스킬 schema와 구조화 `mode` 호출 검증. |
| **S-RADIO-DJ-10** | 곡이 끝나기 전에 최근곡·싫어요·실패 후보를 제외해 비슷한 다음 곡을 미리 찾고, 실제 종료 뒤 짧은 멘트와 함께 전환한다. 새 곡은 실제 `playing` 뒤에만 소개한다. | FR-RADIO-DJ.11·14·16. 결정론적 종료/검색 fixture + 실제 YouTube 실기. |
| **S-RADIO-DJ-11** | 재생 중 일반 대화는 음악·대기열을 보존하고, “다른 곡”은 현재 자동 흐름을 취소해 새 곡으로 즉시 교체하며, “라디오 그만”은 검색·TTS·타이머까지 멈춘다. | FR-RADIO-DJ.12. 대화/종료/TTS 경합 Playwright + 네이티브 끼어들기. |
| **S-RADIO-DJ-12** | 사용자가 명시한 좋아요·싫어요만 장기 취향으로 기억하고 조회·수정·삭제할 수 있다. 단순 청취와 한 번의 건너뛰기로 영구 취향을 추론하지 않는다. | FR-RADIO-DJ.13. 메모리 쓰기·재호출·삭제 영수증 및 계정 격리. |
| **S-RADIO-DJ-13** | 최근에 튼 같은 곡과 동일 음원의 다른 영상을 피하고, 장르·분위기는 비슷하지만 새로운 곡을 추천한다. 명시적으로 같은 곡을 요청하면 반복 금지를 우회할 수 있다. | FR-RADIO-DJ.14. videoId+정규화 곡 키 최근 이력, 아티스트 편중, 8시간 피로도 검증. |
| **S-RADIO-DJ-14** | “이 곡 즐겨찾기에 등록해줘/빼줘/내 즐겨찾기 틀어줘”를 실행하고 재시작 뒤에도 유지한다. 즐겨찾기 한 바퀴 전에는 같은 곡을 반복하지 않는다. | FR-RADIO-DJ.15. 음성·텍스트 도구 계약 + 저장·복원 + 빈 목록·실패 항목. |
| **S-RADIO-DJ-15** | YouTube가 “재생할 수 없는 곡입니다”, 삭제·지역·연령 제한 또는 iframe 오류를 반환하면 성공으로 소개하지 않고 해당 후보를 제외한 다른 곡을 제한된 횟수로 찾는다. | FR-RADIO-DJ.16. 오류 fixture + 실제 YouTube 실패 후보 smoke. |
| **S-RADIO-DJ-16** | 이미지 입력이 가능한 모델이면 음악 화면만 캡처해 실제 보이는 영상·앨범 아트·오류 화면을 짧게 언급한다. 채팅·설정·알림 등 개인 UI는 캡처하지 않으며 이미지 입력이 불가능하면 보았다고 말하지 않는다. | FR-RADIO-DJ.17. 음악 표면 전용 캡처 + model capability gate + 멀티모달 도구 결과 계약. |

전체 실기 절차와 증거 형식은 [`radio-dj-practical-test-scenarios.md`](radio-dj-practical-test-scenarios.md)를 따른다.

메모리·반복 회피·즐겨찾기·오류 복구·이미지 모델 화면 관찰을 한 흐름으로 묶은 단계별 계약은 [`radio-dj-integrated-use-cases.md`](radio-dj-integrated-use-cases.md)를 따른다.

## UC-CODEX-ROLES — Codex를 main으로 쓰고 역할별 모델을 분리한다

사용자는 설정에서 Codex를 main provider로 선택한다. API key 입력 없이 로컬 Codex 로그인으로 대화하며,
sub와 memory 역할은 처음에는 main 설정을 상속한다. 사용자가 역할별 설정을 선택하면 각 역할에서 지원하는
provider/model을 독립적으로 지정하고, 다시 시작해도 그 선택을 복원한다. Codex처럼 main 전용 provider는
sub 또는 memory의 직접 선택지에 표시하지 않고, main 상속으로만 사용한다. 재시작 뒤에도 역할 설정이 보존되고,
Shell은 빌드 때 고정된 정확한 Agent 런타임만 실행한다.

검증은 `SettingsTab`, `adk-store`, `chat-service`, `uc-wire-v1-paired-proto` 계약과 실제 Codex smoke를 함께 사용한다.

## UC-GROK-SUBSCRIPTION — SuperGrok 구독 CLI를 main으로 쓴다

사용자는 설정 두뇌에서 Grok를 선택한다. API key 칸은 없고, `Grok 연결 확인`으로 로컬 Grok Build CLI 설치·로그인만 본다. 기존 xAI API-key provider는 그대로 남아 종량 경로로 쓸 수 있다. 채팅 준비는 키 없이 통과한다.

- 성공: Grok 선택 후 모델 `grok-4.6`이 기본이고, 준비 확인이 `준비됨`을 표시하며 계정/출력을 보여 주지 않는다.
- 실패: 미설치·미로그인·확인 실패를 구분해 표시하고 기존 설정은 바꾸지 않는다.
- 재시도: 같은 화면에서 다시 확인할 수 있다.
- 채팅: API 키 없이 `chat_request.provider=grok`가 Agent로 가고 응답이 렌더된다.
- 경계: `~/.grok/auth.json`을 읽거나 복사하지 않는다. 게이트웨이 카탈로그의 `grok:` prefix는 API(`xai`)로 남는다.

검증: Playwright 실 UI `packages/shell/e2e/grok-readiness.spec.ts`. 로그인된 실제 Shell은 `e2e-tauri/specs/96-grok-readiness.spec.ts`.

## UC-JEONJU-COURSE-READINESS — 강의용 Codex 준비 상태를 확인한다

전주대 실습 참여자는 설정의 **두뇌**에서 Codex를 선택하고 `Codex 연결 확인`을 누른다. Shell은 현재 PC에서 Codex CLI가 설치되어 있고 로그인되어 있는지만 확인해 `준비됨`, `설치 필요`, `로그인 필요`, 또는 `확인 실패`를 표시한다. 인증 토큰, 계정 식별자, 명령 출력 원문은 화면·설정·로그에 표시하거나 저장하지 않는다.

참여자는 이어서 일반 설정에서 수업 워크스페이스를 선택한다. Codex 준비 확인은 파일을 읽거나 바꾸지 않으며, 수업 저장소 밖의 경로를 허용하지 않는다. 이 단계가 통과한 뒤에만 Discord에서 첫 제작 요청을 시작한다.

- 성공: Codex 선택 상태에서 준비됨이 보이고, 선택한 워크스페이스가 현재 Shell의 작업 루트와 일치한다.
- 실패: 설치되지 않았거나 로그인되지 않았으면 원인을 구분해 표시하고, 이전 provider·모델·워크스페이스 설정은 바꾸지 않는다.
- 재시도: 사용자가 설치 또는 로그인을 마친 뒤 같은 화면에서 다시 확인할 수 있다.
- 경계: 이 확인은 Codex에게 파일 작성·Git commit·push·배포를 맡기지 않는다. Git과 GitHub Pages는 수강생이 별도 단계에서 직접 수행한다.

이 UC의 상태 분류과 토큰 비노출은 Rust·Settings 단위 테스트로, 실제 로그인된 Codex CLI와 Brain 화면의 준비 상태 표시는 `e2e-tauri/specs/96-codex-readiness.spec.ts` 네이티브 Tauri E2E로 검증한다.

## UC-CODEX-WORKER-LIFECYCLE — 격리된 Codex 코딩 작업자를 관리한다

사용자는 워크스페이스의 **Coding Workers** 앱에서 provider `codex`, 작업할 worktree, 작업 설명을 명시해 코딩 작업자를 요청한다. Shell은 준비되지 않은 adapter를 성공으로 표시하지 않으며, API가 연결되기 전에는 “작업자 서비스에 연결할 수 없음”을 표시하고 목록 상태를 만들지 않는다.

작업자가 생성된 뒤에는 각 항목의 worktree·작업 설명·마지막 갱신 시각·`queued`/`running`/`cancelling`/`cancelled`/`completed`/`failed` 상태를 독립적으로 본다. 실행 중인 작업자가 같은 worktree를 이미 점유하면 두 번째 요청은 충돌 이유를 표시하고 전송하지 않는다. 동시에 실행할 작업자는 서로 다른 격리 worktree를 사용한다.

사용자는 대상 작업자에만 취소를 요청할 수 있다. Shell은 adapter가 확인한 상태만 렌더하며, PTY 종료를 취소 성공으로 바꾸지 않는다. 재개는 checkpoint 식별자가 있는 `cancelled` 또는 `failed` 항목에만 노출한다. checkpoint가 없으면 재개 버튼을 제공하지 않고, 단순 터미널 재시작을 재개로 표현하지 않는다.

- 성공: adapter가 반환한 작업자만 목록에 추가·갱신되고, 두 작업자는 서로 다른 worktree에서 병렬로 관찰된다.
- 실패: API 미연결·요청 실패·동일 worktree 충돌은 안전한 오류만 표시하며 새 상태·비밀값·원본 adapter 오류는 화면이나 로그에 남기지 않는다.
- 경계: 로그인 토큰·계정 식별자·Codex CLI 출력은 worker request·UI·로그에 포함하지 않는다. 실제 gRPC schema가 확정되기 전 Shell은 작업자 실행을 흉내 내지 않는다.

### 시각·사용성 수용 기준

사용자는 작업자 앱을 열었을 때 제어 루트, 실행 대상, 현재 수업 대상의 저장 상태, 다음 행동을 한 화면에서 구분한다. 선택할 수 없는 provider를 선택 상자처럼 보이지 않게 하며, 상태는 원시 enum이나 원문 시간만으로 전달하지 않는다. 앱은 1,100px 이하의 Shell 분할 폭에서도 입력·수업 경계·실행 버튼이 한 열의 의도된 순서로 유지된다.

- 빈 목록: 작업자가 없다는 사실과 첫 작업을 시작할 수 있는 입력 흐름을 표시한다.
- 진행 중: 저장·시작·취소·재개 요청 중에는 해당 행동을 중복 전송하지 않고 진행 상태를 표시한다.
- 오류: 안전한 원인과 재시도 전에 확인할 행동을 해당 요청 맥락에서 표시한다. 주기적 연결 오류가 사용자의 저장·시작 결과를 덮어쓰지 않는다.
- 수업 대상: 저장된 대상은 `다음 Agent 시작 시 적용`임을 명시하고, 저장되지 않았거나 아직 적용되지 않은 상태를 구분한다.

## UC-JEONJU-COURSE-WORKER

For the Jeonju course, the user explicitly selects a Git root and enables course mode. The default remains an Agent-created isolated worktree. Course mode is the only route that can run in the selected workspace.

- **ADK control root and execution target:** Shell shows the currently selected Naia ADK root as the control root. Skills, settings, and job state remain there. The user separately enters an execution-target Git root: normally `naia-adk/projects/<project>`, or the ADK root itself only for an explicit ADK-maintenance task. Codex is started with that target as its working directory; it does not receive a blanket write scope for every project under the ADK root.
- **Course containment:** a direct course target must be the control root itself or a descendant Git root. A sibling checkout or an unrelated absolute path fails closed before the worker is created. This keeps the default ADK workspace useful while allowing an independently versioned project below `projects/` to be the actual write target.
- Shell and Agent both fail closed unless the selected folder is the exact clean Git root with a remote.
- The allowed file list is fixed by Shell IPC to `index.html` and `hero.svg`. WebView input, Discord messages, LLM text, and task text cannot supply or change that list.
- **Proposal then apply:** the selected provider is a read-only proposal producer, not the filesystem authority. It returns only a versioned complete-file JSON proposal. Naia parses that fixed schema, applies the accepted subset of `index.html` and `hero.svg`, then runs the existing Git and content verification. This contract is shared by Codex, a model authenticated through the user's Naia account, and any later compatible provider.
- The worker card shows the returned verification summary. A failed check preserves student changes for manual review; Shell never resets or cleans the student workspace.
- **Visible course interaction:** Shell keeps the course start action disabled until the saved Discord course target is the same Git root currently entered by the instructor. The selected-workspace card is the student-facing Naia report: it states whether the proposal is queued, running, cancelling, completed with verification, completed without verification, failed, or cancelled. A verified completion tells the student to inspect the two files, check the page in a browser, and then make the Git commit; its `수업 파일 열기` action opens `index.html` directly in the Shell editor. Failed or cancelled work explicitly says that success was not claimed and that remaining files are preserved for review.
- If readiness fails, no worker is created and the UI gives a safe instruction to review the selected folder rather than exposing raw Git or Agent output.

### UC-JEONJU-DISCORD-COURSE-TARGET

Before starting the Agent, the instructor opens **Coding Workers**, enables Jeonju course mode, and explicitly saves the Discord course target. Shell writes the target only to the active ADK control root at `naia-settings/jeonju-discord-course.json`.

- The persisted document is versioned (`version: 1`) and contains the canonical selected Git root plus the exact fixed file list `index.html`, `hero.svg`.
- Rust accepts only a clean Git root with `origin` that is the control root or its descendant. A sibling checkout, arbitrary absolute path, dirty repository, missing remote, malformed document, or altered file list fails closed.
- The form exposes the fixed file boundary as status only. Discord messages, chat task text, and model output never supply a workspace path or allowed-file list.
- Agent startup consumes this trusted target document. The saved target is distinct from an ordinary Coding Worker request, so normal workers continue to use isolated worktrees.

Success means the visible confirmation identifies the saved target and fixed boundary without exposing a token or raw Git output. A failed save keeps the prior target unchanged and gives only the folder-readiness guidance.

## UC-NAIA-AZURE-MODELS — Naia 계정으로 호스팅 채팅 모델을 일반 대화에 사용한다

Naia 계정으로 로그인한 사용자는 설정의 Naia 모델 목록에서
`deepseek-v4-flash`, `solar-pro4`, `solar-mini`, `motif-3`(Motif 3),
`gpt-5.6-luna`(Naia Luna)만
선택하고 저장할 수 있다. Codex ChatGPT 모델은 Codex 공급자에 그대로 남는다.

선택 가능한 모든 Naia 채팅 모델은 동일한 Shell 스킬 목록을 전달받아 호출할 수 있다. 도구 호출이 검증되지 않았거나 운영 catalog에서 사용할 수 없는 모델은 선택 가능한 모델로 취급하지 않는다.
목록에서 빠진 이전 Naia 모델 id는 기본값 `deepseek-v4-flash`로 옮긴다.
재시작 후 선택이 복원되며 일반 채팅은
기존 Shell→Agent provider pipeline과 같은 Naia 키를 통해 선택한 정확한 모델로 전달된다.
Gateway가 제공한 upstream provenance와 tool 지원 여부는 정직하게 반영한다. Motif 3은
두 차례 실측에서 구조화 tool_calls 9/10, 10/10(요청 함수 일치 8/10, 9/10)을 반환해
기준(9/10 이상)을 충족한 뒤 목록에 포함한다. Gateway가
일시적으로 응답하지 않으면 정적 fallback을 사용하되 다른 모델/provider로 바꾸지 않는다.
Gateway의 가격은 이미 10%가 반영된 고객가이므로 Shell은 다시 가산하지 않는다.

이번 UC는 Coding Workers·Pi 작업 시작/취소/재개를 포함하지 않는다. 상세 계약은
`docs/progress/99.dev-comm/naia-account-model-connection-2026-07-30.md`이다.

## UC-NAIA-LEGACY-MAIN-MODEL — 예전 설정의 Naia 대화 모델을 기동할 때 지킨다 (#707)

구조화된 `llmRoles.main` 없이 예전 평면 `model` 필드로만 메인 모델을 설정해 둔 사용자가 앱을 기동한다.
해당 모델이 Naia 선택기에 이미 포함되어 있다면 아무런 변경 없이 유지된다.
Naia 계정에서 의도적으로 퇴역된 id(#670 선택기 축소, #603)인 경우 이전과 같이 기본값인 `deepseek-v4-flash`로 즉시 마이그레이션된다.
그 외의 id는 게이트웨이 카탈로그(`GET /v1/models`) 조회를 통해 확인한다:
게이트웨이가 제공 중인 모델(예: `gpt-5.4-nano`)이면 사용자의 선택을 그대로 유지하고, 게이트웨이 목록에 없으면 `deepseek-v4-flash`로 옮긴다.
카탈로그 조회가 실패하면 설정을 임의로 고쳐 쓰지 않으며 다음 앱 기동 시 다시 확인한다.
확인 비동기 처리 도중 사용자가 설정 화면에서 새로 저장한 설정은 덮어쓰지 않는다.
본 시나리오는 유지된 모델을 선택기 목록에 추가하지 않는다(도구 미지원 모델은 선택기 제외 유지, FR-LLM-DEFAULT.4).

## Test Coverage Map (P02)

0.2.5 표에서 단위 시험(UT)과 통합 시험(IT)은 리눅스에서, 종단 시험(E2E)은 각 기기에서 확인한다. 파일 지정 예정은 아직 시험 파일이 정해지지 않은 계획이다.

**UC9/S29 설치 앱 iframe (#761):** `packages/shell/src/lib/__tests__/asset-url.test.ts`는 Linux `asset://localhost` 변환, 이미 정규화된 URL, Windows URL, percent-encoded 경로를 검증한다. `packages/shell/src/apps/__tests__/generic-installed-slides.test.tsx`는 실제 컴포넌트 iframe `src`를 확인하고, `packages/shell/src/lib/__tests__/slides-host-bridge.test.ts`와 `slides-files-bridge.test.ts`는 정규화된 프레임 주소와 origin으로 브리지를 검증한다.

**UC-JEONJU-COURSE-WORKER** 의 화면은 지금 없다. 코딩 작업자 패널이 2026-09-05 에 없어졌고(#554, Herdr 창의 agents 탭과 IDE 뷰어가 그 자리를 대신한다), 그 패널을 그려서 재던 단위 테스트와 실기 수용 스펙을 함께 지웠다 — 97-course-worker-guidance 는 2026-09-05 에(6eeb1433), coding-workers 단위 테스트와 91-jeonju-course-worker 스펙은 같은 날 그 뒤에 지웠다. 남은 것은 화면이 아닌 계약이다: `packages/shell/src/apps/workspace/__tests__/coding-workers-tauri.test.ts` 가 작업자 어댑터의 Tauri 경계를, `src-tauri/src/lib.rs` 가 생성·취소·재개의 네이티브 계약을 재다. 화면을 되살릴지는 #554 에서 정한다. The proposal worker may inherit a read-only parent sandbox, because it no longer writes the course repository: Naia performs the constrained apply and post-apply verification.

**UC-JEONJU-DISCORD-COURSE-TARGET** maps to `packages/shell/src/apps/workspace/__tests__/jeonju-course-target.test.ts` for the fixed schema parser and no caller-supplied allowed files. 저장 단추를 누르는 화면은 코딩 작업자 패널과 함께 없어졌으므로, 지금 재는 것은 그 단추가 아니라 문서 자체의 계약이다. `src-tauri/src/lib.rs` contracts cover canonical containment and exact schema rejection. Its native Tauri coverage extends the Jeonju course acceptance fixture so the saved target exists before Agent startup.

작업자 입력 양식은 2026-09-05 까지 제어 루트와 실행 대상을 따로 보여 주었고, 수업 모드를 고르면 대상 라벨과 안내 문구가 바뀌었다. 그 양식이 없어졌으므로 이것을 재던 단위 테스트도, 수업 저장소를 만들던 실기 스펙도 남아 있지 않다. 수업 대상을 다시 사람이 고를 수 있게 할 것인지는 #554 에서 정한다.

**시각 검토 게이트:** 기능 UI 변경은 구현 전 상태 매트릭스(기본·빈 목록·진행·성공·오류·좁은 폭)를 P02에 기록한다. P04에서는 해당 상태를 컴포넌트/Playwright와 실제 Tauri Shell에서 확인하고, 스크린샷 또는 동등한 DOM·레이아웃 증거를 남긴다. 기능 계약 테스트만 통과한 경우에는 P05 완료로 선언하지 않는다.

**UC1 채팅 응답의 한글 줄바꿈 (2026-10-29):** `ChatArea.test.tsx`는 빈 전송·스트리밍 표시·복구 가능한 오류를 확인하고, `packages/shell/e2e/chat-korean-keepall.spec.ts`는 성공 응답을 실제 셸에서 확인한다. Chromium 360px 화면 안에서 말풍선을 105px로 좁혀 `그냥… 우연히 여기 있었을 뿐이야.`의 `뿐이야.`가 한 줄에 놓이고, 80자 공백 없는 주소가 말풍선 너비를 넘지 않는지 측정한다. 이 변경은 빈 상태·진행·오류 동작을 바꾸지 않는다.

| UC | 단위/계약 | UI 통합 |
|---|---|---|
| UC-FIX-024-I1 | `packages/shell/src/lib/__tests__/background-selection.test.ts`: 저장 배경 보존과 기본·대체 순서; `packages/shell/scripts/__tests__/platform-matrix.test.ts`: 설치·삭제 훅과 설치 경로 안의 프로세스 종료 검사 | `packages/shell/e2e-tauri/specs/app-store-window.spec.ts`: Windows 스토어 창 열기·재포커스·닫기와 본 창 응답. Windows 실제 설치·갱신·삭제는 직접 확인 대기 |
| UC-NVA-CAMERA-GESTURE-1022 (0.2.5) | `packages/shell/src/components/__tests__/AiControlBar.test.tsx`: 조작 접기·펼치기와 확대·축소, `shows accessible AI and TTS icons with an off slash`의 인공지능·음성 꺼짐 빗금 | T10 직접 시험: 윈도우 2070·4060, 리눅스 각각; 인공지능·음성 각각 켜고 끄며 그림 확인; `packages/shell/e2e/nva-prebaked.spec.ts` 확대·축소·초기화 |
| UC-FIX-024-I1 | `packages/shell/src-tauri/tests/async_window_commands.rs`: 창을 만드는 Tauri 명령이 모두 async 인지 소스에서 검사(WebView2 교착 방지) | `packages/shell/e2e-tauri/specs/app-store-window.spec.ts`: 윈도우에서 스토어 창 하나를 열고 다시 앞으로 가져온 뒤 닫는 동안 주 창이 응답; 직접 시험: 윈도우 2070·4060 |
| UC-025-01 | T1: `packages/shell/src/components/__tests__/BgmPlayer.test.tsx` 자막 기본·전환·저장 | `packages/shell/e2e/nva-prebaked.spec.ts` 좁은 화면; T1 직접 시험: 윈도우 2070·4060, 리눅스 |
| UC-025-02 | T2: `packages/shell/src/components/__tests__/BgmPlayer.test.tsx` 키 입력·연속 이동·입력칸 제외 | T2 직접 시험: 윈도우 2070·4060, 리눅스 |
| UC-025-03 | T3: `packages/shell/src/apps/projects/__tests__/ProjectsApp.test.tsx` 이름·기존 화면 | T3 직접 시험: 윈도우 2070·4060, 리눅스 |
| UC-025-04 | T4 `browser_webview.rs`의 `download_tests`: `confines_suggested_names_to_download_folder`, `rejects_invalid_adk_directory`, `rejects_downloads_symlink_outside_adk`(유닉스), `rejects_unconvertible_default_download_destination`(리눅스), `chooses_adk_download_folder_and_numbers_collisions` | T4 직접 시험: 윈도우 2070·4060, 리눅스 각각에서 정상 파일과 중복 이름 확인. 목적지 설정 실패 뒤 기본 위치 대체 연결은 자동 시험 없음, 남은 위험 |
| UC-025-05 | T5: `packages/shell/src/lib/__tests__/adk-assets-e2e.test.ts` 기본 자산 목록 | T5 한국어·영어 라디오 곡 각각 끝까지 직접 재생: 윈도우 2070·4060, 리눅스 |
| UC-025-06 | T11: `releases/v0.2.5.yaml`과 후보 동작·제외 범위 대조 | T11 출시 글 직접 검토: 시험 담당자가 윈도우 2070·4060과 리눅스 후보 동작을 각각 대조 |
| UC-025-07 | UT-01 쪽 이동, IT-01 파일 연결: 기존 `packages/shell/src/lib/__tests__/slides-files-bridge.test.ts` 연결 확인, 각 시험의 전체 범위는 파일 지정 예정; 리눅스 | T8, E2E-01 설치·쪽 이동·음성·녹화: 직접 시험, 윈도우 2070·4060, 리눅스 |
| UC-025-09 | UT-02 카드 순서는 앱 몫: 별도 타로 작업 트리의 tools.test.ts에 공개 순서·미공개 카드 시험이 있으나 현재 후보에 포함되는지는 미확인; IT-02 일부: `packages/shell/src/components/__tests__/ChatArea.installed-app.test.tsx`의 문장별 낭독 완료 대기 및 낭독 완료·취소·실패, `packages/shell/src/apps/__tests__/installed-app-host-bridge.test.ts`의 낭독 요청·취소와 취소 결과 전달; 리눅스 | E2E-02 카드·낭독, E2E-05 공용 낭독·취소: 직접 시험, 윈도우 2070·4060과 리눅스 각각. 실제 앱과 음성의 전체 경계는 미검증. 대화 벤치 카드 순서 판정은 정의만 있고 모델 실행 대기 |
| UC-025-10 | UT-03 탭·복사 안내는 앱 저장소 몫; IT-03 일부: `packages/shell/src/apps/__tests__/generic-installed-slides.test.tsx`는 권한 있는 설치 앱 iframe에만 클립보드 쓰기를 위임하고 읽기는 위임하지 않는지 확인; 이음오피스의 `clipboard.write` 선언은 앱 저장소 몫; 리눅스 | E2E-03 주소 복사: 직접 시험, 윈도우 2070·4060, 리눅스. 설치 앱의 실제 복사 동작은 미검증 |
| UC-025-11 | UT-04: `packages/shell/src/apps/charcard/__tests__/card-parser.test.ts`, `packages/shell/src/apps/charcard/__tests__/prompt-builder.test.ts`; IT-04: `packages/shell/src/components/__tests__/ChatArea.test.tsx` (`chat-area-cases-01.tsx`); UT-06·IT-06: `packages/shell/src/apps/generic-installed/__tests__/GenericInstalledApp.context.test.tsx`, `packages/shell/src/lib/__tests__/app-loader.test.ts`, `packages/shell/src/components/__tests__/ChatArea.test.tsx` (`chat-area-cases-01.tsx`); 리눅스 | E2E-04 역할극·닫기, E2E-06 카드 → 슬라이드 → 일반 대화 문맥 전환·슬라이드 자료 보존: 직접 시험, 윈도우 2070·4060, 리눅스 각각. 대화 벤치 역할극 응답 판정은 정의만 있고 모델 실행 대기 |
| UC-025-12 | UT-05 권한·출처: `packages/shell/src/apps/__tests__/installed-app-host-bridge.test.ts`, IT-05 질문·낭독·언어: `packages/shell/src/components/__tests__/ChatArea.installed-app.test.tsx`; UT-07 서명 목록, IT-07 설치·복구: 시험 파일 지정 예정; 리눅스 | T8 기존 기능, T9 `run-regression.mjs` 회귀 기록, E2E-05 공용 연결, E2E-07 네 앱 설치: 윈도우 2070·4060과 리눅스 각각. 대화 벤치 앱 질문 응답 판정은 정의만 있고 모델 실행 대기 |
| UC-CODEX-WORKER-LIFECYCLE | `packages/shell/src/apps/workspace/__tests__/coding-workers-tauri.test.ts`: 작업자 어댑터가 Tauri 명령으로 생성·취소·재개를 보내는 경계. 화면 쪽 단위 테스트는 코딩 작업자 패널과 함께 2026-09-05 에 지웠다(#554) | `e2e/coding-workers.spec.ts` (후속): Tauri adapter fixture로 두 isolated worktree와 cancel/reconciliation을 검증한다. 실제 Agent schema 수신 전에는 fixture가 성공 실행을 가장하지 않는다. |
| UC-CODEX-WORKER-LIFECYCLE 시각 수용 | 재는 자리가 없다 — provider 표현·빈 목록·상태 배지를 보여 주던 화면이 2026-09-05 에 없어졌다(#554). 다시 만들면 그때 상태 매트릭스를 다시 적는다 | `e2e/coding-workers.spec.ts`: Shell 분할 폭(1,100px 이하)에서 입력·수업 경계·주요 행동의 순서와 접근 가능한 상태 표현을 검증. |
| UC-CODEX-ROLES | `src/lib/llm/__tests__/roles.test.ts`, `src/components/__tests__/SettingsTab.test.tsx`: main 상속, 역할별 provider/model 저장, main 전용 provider 차단 | 실 UI 스펙(95-llm-role-settings)은 #589/#598 이 두뇌 화면의 역할 편집기를 지우며 함께 지웠다 — 실 UI 확인 없음 |
| UC-NAIA-AZURE-MODELS | `packages/shell/src/lib/llm/__tests__/registry-gateway-models.test.ts` · `registry.test.ts`: 나이아 계정 선택기가 `deepseek-v4-flash` · `solar-pro4` · `solar-mini` · `motif-3` · `gpt-5.6-luna` 다섯 개를 노출하고 Codex 목록은 그대로인지, Motif 가격·tool support 메타데이터가 반영되는지. `packages/shell/src/components/__tests__/SettingsTab.test.tsx`: 가격 순·성능 순과 빠진 모델 숨김. `e2e/capability-settings.spec.ts`: 실 UI 선택기 다섯 개. | 실 대화 403은 게이트웨이 소유 — 선택기 축소가 고치지 않는다 |
| UC-NAIA-LEGACY-MAIN-MODEL | `packages/shell/src/lib/llm/__tests__/registry-gateway-models.test.ts`: 선택기 모델 유지, 퇴역 id(#670·#603)는 게이트웨이가 제공해도 기본값으로, 그 밖의 id는 게이트웨이 목록에 있으면 유지(`gpt-5.4-nano`)·없으면 기본값·목록을 못 읽으면 그대로, `gatewayServedModelIds` 가 live·상태 없음만 센다. `packages/shell/src/hooks/__tests__/useAgentAuthSync.test.ts`: 기동 훅이 게이트웨이 제공 모델을 저장하지 않고, 퇴역 id는 즉시 옮기고, 목록 실패 시 건드리지 않고, 확인 중 바뀐 설정을 덮지 않는다. | 실 Shell 기동 확인은 대기 — 화면 변화 없음(설정 값만) |
| UC-LOCAL-LLM-MODEL-PULL-759 | `packages/shell/src/lib/__tests__/ollama-runtime.test.ts`: Rust camelCase policy/status/start/cancel/retry 인자와 상태·오류 해석; `ChatArea.test.tsx`·`chat-service.test.ts`: 관리형 Qwen에만 정책 context 전달; `ollama-chat-admission.test.ts`: managed/external-local·원격 허용 경계; `SettingsTab.test.tsx`: 초기 후보·확인·2배 공간·라이선스 표시·정책 미결 차단·진행·취소·재시도·오류·ready 목록 저장과 provider/model 변경 보존; `i18n-user-facing.test.ts`: 14개 locale 키 | `packages/shell/e2e/ollama-settings.spec.ts`: 가짜 Tauri만 사용해 기본/정책 대기/확인/진행/취소/재시도/오류/성공, 이벤트 작업 ID·태그 불일치 무시, 원격 host pull 0회, 키보드/ARIA·좁은 폭; Rust fake HTTP tests: decimal GB conversion·exact 2× boundary·same store preflight; paired Agent fake-fetch: `options.num_ctx=8192`; `thinking-settings.spec.ts`: 기존 설정·대화 생각 상태 회귀. 실제 Ollama/GPU는 사용하지 않는다.
| UC-LOCAL-MODEL-VRAM-RESERVATION | Rust `vram_reservation::tests`: 8 GiB 상호 배타, 다른 장치 독립성, byte reservation의 unknown/insufficient VRAM, 8 GiB 초과 `policy_undecided`, starting/running 계산, 동시 요청 승자 1개, kind-only Voice의 빈 장치·unknown availability 승인, 8 GiB LocalLlm 충돌, 반납 후 retry, 스냅샷 byte `null`, stale 이중 반납 방지, child reap 뒤 lease 반환 및 인벤토리 실패 후 재조회. `ollama_runtime::tests::ollama_no_window_child_supports_ctrl_break_shutdown`: Windows에서 실제 관리형 자식을 `CREATE_NO_WINDOW | CREATE_NEW_PROCESS_GROUP | CREATE_SUSPENDED`로 띄우고, 창 핸들이 없는 상태와 기존 CTRL_BREAK 종료 및 부모 콘솔 복귀를 확인한다. `lib.rs` fixture는 released 프로파일 예약량을 None으로 유지하고 그 값을 실제 Voice 시작 예약 요청에 전달한다. 명시적 종료·상태 감지의 end-to-end fixture는 P04 진행 중으로 남는다. | 화면·Tauri IPC 변경 없음. 기존 Settings/Onboarding Vitest는 회귀로 실행하고 실제 GPU 경로는 실행하지 않는다. |
| S-ADK-SOURCE (#739) | `packages/shell/src-tauri/src/lib.rs` `naia_adk_source_tests`: 받기 주소 상수 두 개와 옛 주소 부재 / `naia_adk_source_network_tests`: 실제 얕은 git clone 과 zip 받기 뒤 기본 VRM 2개, NVA manifest 3개, 배경 6개, 음악 3개가 비어 있지 않은 파일로 존재하는지 확인(네트워크가 필요한 수동 시험) | e2e-tauri 기존 `packages/shell/e2e-tauri/specs/24-adk-setup-flow.spec.ts`: 모의 받기와 설치 화면 흐름. 실제 받기 대상과 자산은 왼쪽 네트워크 시험이 맡는다. |
| UC-NVA-CAMERA-GESTURE-1022 | `packages/shell/src/components/__tests__/VideoAvatarCanvas.test.tsx` · `packages/shell/src/lib/__tests__/ui-preferences.test.ts` · `packages/shell/src/lib/avatar/__tests__/camera-actions.test.ts` · `packages/shell/src/components/__tests__/AiControlBar.test.tsx`: NVA 확대·축소(0.5~3배)·이동 결합·저장·초기화·잘못된 값 정규화와 접근성 조작; `packages/shell/src/lib/avatar/__tests__/prebaked-renderer.test.ts`: 대기 영상 위치 이어 재생·gesture 목록·무음 1회 재생 후 복귀·발화 중 무시·없는 key 무시; `packages/shell/src/lib/avatar/__tests__/nva-gesture-trigger.test.ts` · `packages/shell/src/lib/__tests__/persona.test.ts` · `packages/shell/src/lib/__tests__/persona-disabled.test.ts` · `packages/shell/src/components/__tests__/ChatArea.test.tsx`: 조건부 gesture 프롬프트 안내, 완성·분할 표기 파싱 및 화면·TTS 문장 제거; `packages/shell/src/components/__tests__/SettingsTab.test.tsx`: 실행 중 로컬 음성 엔진에서 Edge→local 전환 복귀 및 설정 저장 | `packages/shell/e2e/nva-prebaked.spec.ts`: 확대·축소·초기화 단추, 동작 단추·클립 재생, 빈 gesture 목록, 키보드 조작 및 360px 좁은 폭 배치; `packages/shell/e2e/settings-slots.spec.ts`: 실행 중 로컬 음성 제공자 전환과 영속 확인 |
| UC-NVA-ACTION-HOTKEYS-20261025 | `packages/shell/src/lib/avatar/__tests__/nva-action-hotkeys.test.ts`: `Digit1`~`Digit9` 판정, 맥 Option 문자 key, Ctrl/Meta/Shift/AltGr(AltGraph)/repeat/IME/키패드/범위 밖/xterm 제외, 플랫폼 표기; `packages/shell/src/lib/avatar/__tests__/nva-gesture-rate-limiter.test.ts`: AI 최소 간격 15초·같은 key 60초, 수동 실행 기록; `packages/shell/src/components/__tests__/NvaGestureActions.test.tsx` · `AiControlBar.test.tsx`: 입력 막대 위치, 툴팁·접근성 이름, 빈 목록, 오버레이 중복 제거, 재생 시작 시에만 기록; `packages/shell/src/lib/__tests__/persona.test.ts` · `persona-disabled.test.ts`: 조건부 권장 안내와 단축키 표기; `packages/shell/src/lib/avatar/__tests__/prebaked-renderer.test.ts` · `camera-actions.test.ts` · `VideoAvatarCanvas.test.tsx`: 재생 시작 여부 반환; `packages/shell/src/components/__tests__/ChatArea.test.tsx`: Alt+n 입력 보존, 음성 idle 까지 AI 동작 미룸, 전송·취소·아바타 교체·TTS/슬라이드 인터럽트 시 폐기, 초안 편집 시 유지, 실시간 음성 턴마다 목록 갱신 | `packages/shell/e2e/nva-prebaked.spec.ts`: 입력 중 Alt+1/Alt+2 재생과 입력 내용 불변, 입력 막대 옆 단추와 툴팁 단축키, 동작 없는 아바타의 단추 없음·Alt+1 무반응, 360px 좁은 폭 겹침 없음 |
| UC-SHELL-STUDIO-NVA-APPLY-105 | Rust `packages/shell/src-tauri/src/studio_nva_apply.rs` tests: `naia://studio-nva-apply` 파싱(정상·호스트 밖·비밀 query·잘못된 id), 같은 아바타·환경 대기열 중복 제거, 200 MiB 상한 스트리밍 임시 파일, 크기·SHA-256·ZIP 매니페스트 검사; `packages/shell/src-tauri/src/lib.rs` `mutex_name_matches_tauri_identifier`; `packages/shell/src/lib/__tests__/studio-nva-apply.test.ts`: 확인 전 내려받기 없음, 검사 실패 시 가져오기·적용 안 함, 지연 수신기의 대기 링크 회수와 확인 창 1회; `packages/shell/scripts/__tests__/check-bundle-budget.test.mjs`: 적용 수신기·창이 첫 청크 밖 | 윈도 실기기(쉘 꺼짐·켜짐·같은 링크 두 번·Lab 로그인 딥링크 유지)는 설치판 수락 확인으로 남김 |
| UC-SHELL-APP-EXPOSURE-024 — 기본·빈 목록 | 앱 막대의 앱스토어 고정 버튼은 앱 레지스트리 목록이 비어 있어도 보이고, Avatar 탭은 NVA 파일이 없어도 스튜디오 시작 버튼을 보인다. | `AppBar.test.tsx`, `SettingsTab.test.tsx` |
| UC-SHELL-APP-EXPOSURE-024 — 진행 | 스토어 창 생성이 진행 중이어도 기존 셸 화면을 유지하고 연속 클릭은 같은 창 열기 작업으로 합친다. NVA 제작 URL은 시스템 브라우저로 연다. | `AppBar.test.tsx`: 생성 진행 중 중복 클릭; `SettingsTab.test.tsx`: NVA 링크 |
| UC-SHELL-APP-EXPOSURE-024 — 성공·오류 | 성공 시 앱스토어는 단일 Tauri 창에서 열리고 기존 창은 앞으로 온다. NVA 제작은 시스템 브라우저 경로를 유지한다. 창 생성 오류는 `Logger.warn`으로 기록하며 AppBar/Settings 화면을 유지한다. Steam은 앱스토어 고정 버튼과 `+` 항목을 모두 숨긴다. | `AppBar.test.tsx`, `SettingsTab.test.tsx` |
| UC-SHELL-APP-EXPOSURE-024 — 좁은 폭·키보드 | AppBar 탭 줄은 기존 가로 스크롤 안에서 고정 버튼에 키보드 초점을 주고 Enter/Space로 실행한다. 360px 화면에서도 아바타 탭 버튼과 설명은 설정 콘텐츠 경계 안에 남는다. | `e2e/app-store-nva-entry.spec.ts`: Chromium 360px, 키보드·bounding box·수평 overflow |
| UC-APP-STORE-UPDATE-WINDOW — 기본·빈 목록 | 설치 앱 목록이 비어도 앱스토어 버튼이 보이고 한 개의 고정 `app-store` 창을 만든다. | `AppBar.test.tsx`; `e2e/app-store-nva-entry.spec.ts` |
| UC-APP-STORE-UPDATE-WINDOW — 진행 | 창 생성 중 재클릭은 추가 창을 만들지 않는다. 업데이트 중에는 서명·해시·매니페스트·권한 검사가 교체 전에 끝나야 한다. | `AppBar.test.tsx`; Rust `app.rs` store update tests |
| UC-APP-STORE-UPDATE-WINDOW — 성공·오류 | 동일 버전 복구 설치와 상향 업데이트를 허용하고 낮은 버전·서명 불일치·교체 실패는 이전 앱을 유지한다. 성공 설치·삭제와 백엔드 스토어 닫힘 이벤트는 300ms 디바운스 뒤 목록을 비교하고 실제 변경만 반영한다. 권한 확대 미승인·해시 불일치도 이전 앱을 유지한다. | Rust `app.rs` update lifecycle tests; `e2e/app-store-nva-entry.spec.ts` event refresh |
| UC-APP-STORE-UPDATE-WINDOW — 좁은 폭·키보드 | 고정 폭의 별도 창에서 스토어를 열어 좁은 메인 셸 앱바의 가로 배치를 바꾸지 않는다. 키보드 활성화는 앱바 버튼의 기본 Enter/Space 동작을 사용한다. | `e2e/app-store-nva-entry.spec.ts`: 360px·키보드·bounding box |
| UC-PROJECT-APP-SELECT-OPEN-756-S1 | `packages/shell/src-tauri/src/project_catalog.rs`, `packages/shell/src/apps/projects/__tests__/project-catalog.test.ts`, `packages/shell/src/apps/projects/__tests__/ProjectsApp.test.tsx`: 선택된 체크아웃의 중첩 `project.yaml` 메타데이터 읽기와 템플릿(`_template`, `_template-local`) 제외, 빈 목록·설정 오류 복구 안내, 프로젝트 선택 후 세 탭 유지 및 키보드 접근성 확인 | `packages/shell/e2e/project-app.spec.ts`, `packages/shell/e2e-tauri/specs/project-catalog-native.spec.ts`: 프로젝트 검색·선택·열기, 세 탭 빈 상태, 빈 목록·설정 오류 복구 조치, 키보드 조작·좁은 화면 및 네이티브 카탈로그 IPC 확인 |
| UC-PROJECT-APP-SINGLE-OPEN-756-S2 | `packages/shell/src-tauri/src/project_catalog.rs`, `packages/shell/src/apps/projects/__tests__/project-catalog.test.ts`, `packages/shell/src/apps/projects/__tests__/ProjectsApp.test.tsx`, `packages/shell/src/apps/projects/__tests__/project-session.test.ts`: 1·2단 후보 탐색과 밑줄·심볼릭 링크 제외, 저장된 naia-adk 경로 우선 조회·복구, 프로젝트 단일 열기·전환·취소 복귀, 프로젝트별 마지막 탭 저장·복원 및 행·YAML 크기 상한 확인 | `packages/shell/e2e/project-app.spec.ts`, `packages/shell/e2e-tauri/specs/project-catalog-native.spec.ts`: 저장된 경로 카탈로그 스캔, 단일 프로젝트 전환·취소 복귀·셸 재시작 복원, 단일 앱 막대 항목 유지, 메타데이터 오류·잘림 안내 및 키보드·좁은 화면 확인 |
| UC-PROJECT-APP-LOCAL-756-S3 | `packages/shell/src/apps/projects/__tests__/project-catalog.test.ts`, `packages/shell/src/apps/projects/__tests__/project-agent-runtime.test.ts`, `packages/shell/src/apps/projects/__tests__/ProjectsApp.test.tsx`, `packages/shell/src/apps/projects/__tests__/project-session.test.ts`, `packages/shell/src-tauri/src/project_catalog_runtime.rs`, `packages/shell/src-tauri/src/project_agent_pty.rs`, `packages/shell/src-tauri/src/project_agent_pty/lifecycle.rs`, `packages/shell/src-tauri/src/project_agent_pty/commands.rs`, `packages/shell/src-tauri/src/project_catalog.rs`, `packages/shell/src-tauri/src/project_webview.rs`, `packages/shell/src-tauri/src/herdr/pty.rs`, `packages/shell/src/apps/__tests__/browser-center-area.test.tsx`: checkout 경로 경계 검증, 네 고정 에이전트(`claude`·`codex`·`muse`·`opencode`) PATH 탐색·고정 argv·PTY 프로젝트별 격리·중단·종료 정리, `dashboard_url`·`issues_url` 주소 검증과 프로젝트 전용 WebView 동일 출처 분리 확인 | `packages/shell/e2e/project-app.spec.ts`, `packages/shell/e2e/91-workspace-app.spec.ts`, `packages/shell/e2e/197-browser-login.spec.ts`: 단계 3 checkout 복구 안내, 에이전트 라디오 선택·설치 안내, 프로젝트 전환(A→B→A)·중단, 대시보드·이슈 주소 상태와 프로젝트 WebView IPC 경계 및 기존 Workspace·Browser 회귀 확인 |
| UC-BROADCAST-STREAM-026 | `packages/shell/src-tauri/src/broadcast.rs`: 플랫폼별 키프레임(`-g 60`/`-g 30`)·비트레이트(`6M`/`8M`)·해상도·인코더(`h264_nvenc`/`libx264`) 인자 생성, 방송 키 `***` 마스킹, 곁프로그램(`binaries/ffmpeg-<triple>` → `NAIA_FFMPEG_PATH` → `PATH`) 탐색 순서, 리눅스 화면 캡처 자리 오류(`미구현 — 실측 대기`), `log.jsonl` 한 줄 기록; `packages/shell/src/lib/__tests__/broadcast.test.ts`: 48kHz 스테레오 PCM 프레임 묶기, 플랫폼 프리셋·키 마스킹, 방송 중 유튜브 반주 차단 안내, 응답 수·크레딧 차이·두뇌(`local`\|`gateway`\|`both`) 기록 계산 | 윈도우(4060)·리눅스 웨이랜드(3090) 실기 송출·녹화 확인은 별도 실측 단계 |
| UC-NVA-BROADCAST-HOTFIX | `packages/shell/src/lib/avatar/__tests__/prebaked-renderer.test.ts`: interrupt·루프 전환 뒤 이전 play 의 늦은 reject 를 오류로 올리지 않고 현재 클립의 실제 timeout 만 오류로 본다. `packages/shell/src/components/__tests__/VideoAvatarCanvas.test.tsx`·`ResilientVideo.test.tsx`: 디코더 거절·무응답 때 시험 VRM 캡처 없이 투명 상태와 상태 안내 | `packages/shell/e2e/broadcast-transparent-fallback.spec.ts`: 빈 미디어·로딩·성공·오류·재마운트 복구를 360/1100px 에서 투명 DOM·상태 안내로 확인. 자세한 표는 아래 UC-NVA-BROADCAST-HOTFIX 절 |

각 시나리오의 **검증 3단(verification stack)** — 어느 하나로 "됐다" 판정 금지(R1 codex·gemini 보강):
1. **Old-Baseline 측정**(이식 *전*, old): 입력/출력 trace + **상태 전이**(세션·캐시·fs·프로세스·권한 = hidden state, trace만으론 부족) + 설정/버전/키 상태 + **오류 분류축**(아래). **환경 정규화**(외부 의존 stub/mock → 루크 env 부작용을 코드 로직으로 오인 방지). **flaky**=1회 측정 금지, 반복+안정도 표기. **record-replay 한계**(외부시간·랜덤·네트워크·ws/streaming 재현 불안정) 명시.
2. **계약 테스트(contract, port)**: 시그니처·불변식 **+ 오류 의미론·timeout·cancel·retry·partial·ordering·idempotency**(adapter 공통이라 필수). 0토큰 결정론(conform-gate).
3. **통합 테스트(integration)**: 인지흐름 관통(감각→…→표현) + golden 행동 등가 **+ Negative/부정 path**(거부될 요청·승인실패·권한부족·미지원 환경·timeout·침묵) **+ downstream contamination**(상태보고 실패가 planning/route/skill 선택 오판 일으키나).

**검증 ≠ 이식 성공만**: contract+integration GREEN 이어도 baseline 행동과 다르면 FAIL(drift-gate). happy-path만 GREEN = 가짜성공(Negative 필수).
- **drift-gate 차등 필터(R2)**: trivial 상태차(timestamp·PID·랜덤·경로) 정규화 제외, *의미 있는* 상태/출력 차만 FAIL.
- **측정 간 상태 격리(R2 codex)**: 반복 측정·이식본 비교 전 workspace write·pty·cache·session **리셋/롤백**(잔존 상태를 로직 회귀로 오판 방지). 환경 정규화 = 측정 스크립트가 외부 키/엔드포인트 stub 강제(루크 env 부작용 분리).

### 오류 분류축 (R1) — 모든 측정/실패에 라벨
**2개 직교 축(R4)**:
- **오류-유형 축**: `auth · infra · timeout · flaky · old-bug · new-regression`.
- **민감-도메인 축(직교)**: `security · policy · approval · safety`(해당 시 라벨).
→ "깨짐"을 baseline 에 뭉뚱그리지 않음. **거버넌스(결정론 집행)**: `new-regression` = 무조건 FAIL. **(민감-도메인) ∩ (old-bug)** = 자동 FAIL + tranche exit 차단(승계·격리만으로 통과 금지). 그 외 `old-bug` = 승계 가능(별도 결정).

### ⚠️ 측정 불가/깨짐 ≠ baseline (R1 수렴 — 핵심 교정)
미배선(memory·cron)·깨짐(Discord)·disabled(memory backup)는 **golden baseline 아님** → **별도 "기능 격리/면제 목록"** 으로. **격리 상태 라벨(비-bug, 오류-유형 축과 별개)**: `unwired · unimplemented · disabled-by-design · unsupported-env` + 사유. ⚠️ **적용 자격(R7)**: 격리는 *old-baseline 에서도 본래 부재/비지원이 확인된 경우에만* 허용 — old 에서 **작동하던 것의 상실**은 격리 불가 = `new-regression` FAIL(재라벨 우회 차단). baseline 에 넣으면 *구현 실패*와 *원래 없음*이 섞여 **regression 은닉 장치**가 됨(codex). 격리 목록 항목은 slice 격리 + UC11 자기상태 보고 대상. **거버넌스(R2): high-importance 격리 항목은 해당 tranche exit 를 차단**(중요도만 적고 진행 금지 — 루크 명시 면제만 통과).

### 기능 격리/면제 목록 — 게이트웨이 시대 도구 (#567, 2026-09-06)

위 규칙(R1/R7)에 따라 라벨한다. 이 항목들은 **대화로 도구를 시켜** 확인하던
e2e 스펙이었고, 그 도구 이름은 지금 에이전트의 도구 집합에 없다. 판정 기준은
"이름이 있느냐" 가 아니라 **"그 능력이 지금 어느 경로로 사는가"** 다 — 살아 있으면
그 경로로 다시 겨누고, 죽었으면 스펙을 지운다(판례: 코딩 작업자 화면 폐기 = 삭제,
workspace-area 41개 = Herdr 브리지로 재조준).

⚠️ **R7 경계**: 이 도구들은 게이트웨이 시대에 작동했다. 규칙은 "작동하던 것의
상실은 격리 불가" 라고 못박는다. 게이트웨이 제거는 `FR-SHELL-ISO.1` 이 적은
**의도된 설계 변경**(`spawn_gateway` = 제거된 스텁)이므로 `disabled-by-design` 으로
둔다. 그 판단은 오너의 것이고, 아래 삭제는 그 판단 위에 선다.

| 지운 스펙 | 부르던 도구 | 사유 부류 | 격리 라벨 | 중요도 |
|---|---|---|---|---|
| 05-skill-system | `skill_system_status` | 게이트웨이 표면 소멸 — 자기 상태는 `Diagnostics` RPC + DiagnosticsTab 이 맡고 `31`·`60` 이 덮는다 | `disabled-by-design` | 중 |
| 21-cron-recurring | `skill_cron` | 오너 확인된 cron 기능 트랙 존재(아웃룩형 캘린더 포함) — 그 트랙이 도구를 정하면 그때 다시 쓴다 | `unwired` | 중 |
| 29-cron-gateway | `skill_cron gateway_*` | 게이트웨이 표면 소멸 | `disabled-by-design` | 하 |
| 45-cron-gateway-full | `skill_cron gateway_*` | 게이트웨이 표면 소멸 | `disabled-by-design` | 하 |
| 41-agents-crud | `skill_agents` | 게이트웨이 표면 소멸 — 능력은 AgentsTab | `disabled-by-design` | 중 |
| 43-device-management | `skill_device` | 게이트웨이 표면 소멸 — **덮는 스펙 없음**(34 는 얕은 화면 스모크) | `disabled-by-design` | **상 — 의도된 커버리지 상실** |
| 47-tts-full | `skill_tts` | 게이트웨이 표면 소멸 — `24`·`73`·`76`·`80`·`81` 이 화면 경로를 덮는다 | `disabled-by-design` | 하 |
| 49-approvals-full | `skill_approvals` | 게이트웨이 표면 소멸 — 승인은 ApprovalPort + 권한 모달 | `disabled-by-design` | 중 |
| 30-exec-approvals | `skill_approvals get_rules` · `skill_time` | 같은 가족(49 를 덮는다던 스펙 자신이 같은 도구를 부른다) | `disabled-by-design` | 중 |
| 51-skills-advanced | `skill_skill_manager` | 게이트웨이 표면 소멸 — 능력은 SkillsTab, `14`·`28`·`59` 가 덮는다 | `disabled-by-design` | 하 |
| 39-web-tools 의 `web_search` 단정 | `web_search` | 게이트웨이 표면 소멸(S55 = gateway-tier) | `disabled-by-design` | 하 |

> **43 = 재확보 (#570). 게이트웨이 skill_device 는 복구하지 않는다. 조작은 설정·Tauri IPC·{adkPath}/device-pairings.json 이 맡고, 회전한 토큰으로 이전 토큰은 통하지 않는다.** 디바이스 조작(`node_describe` · token rotate/revoke ·
> rename · pair request/verify/approve) 여덟 단정을 지우면서 대체를 두지 않았다.
> `34-device-pairing` 은 설정 탭으로 가서 섹션과 빈 상태를 보는 얕은 스모크라 같은
> 깊이가 아니다. 재확보는 별도 이슈로 연다.

**재조준한 것**(스펙은 남는다):

| 스펙 | 예전 도구 | 지금 겨누는 경로 |
|---|---|---|
| 42-sessions-crud | `skill_sessions`(셸이 "new-core 미지원 — chat 도구루프로만" 이라 막음) | `ConversationLogPort` → `<ADK>/conversations/<sessionId>.jsonl` append-only 기록 |
| 39-web-tools | `browser` | 셸 앱 스킬 `skill_browser_navigate` |

**전제를 세워 다시 겨눈 것 둘** (#567 후속):

`17-skill-notify`(`skill_notify_slack`/`_discord`)와 `37-execute-command`
(`execute_command`)는 "미배선 어댑터" 로 분류됐으나, e2e 가 실제로 도는 짝
체크아웃에서 그 어댑터들은 **프로덕션 진입점이 import 한다**. 도달하지 못한 이유는
배선 부재가 아니라 **합성 전제**였다 — `shell_exec` 는 `NAIA_SHELL_TOOL=1`,
`notify` 는 webhook 주소가 있을 때만 도구 목록에 오른다. 진짜 미배선은 naia-agent 의
cron-skills 뿐이다(프로덕션 import 0, naia-agent#128).

그래서 지우지 않고 전제를 하네스가 세우도록 했다. 목록의 정본은
`packages/shell/e2e-tauri/harness-provided-env.mjs` 이고 러너의 선별도 같은 곳을
읽으므로, 러너·설정·문서가 한 목록을 본다.

| 스펙 | 예전 도구 | 지금 겨누는 것 | 하네스가 세우는 전제 |
|---|---|---|---|
| 37-execute-command | `execute_command` | `shell_exec` 로 `echo` 실행 후 출력 확인 | `NAIA_SHELL_TOOL=1` |
| 17-skill-notify | `skill_notify_slack`/`_discord` · `allowedTools` 배열 | `notify` 로 보낸 알림이 **받는 쪽 스텁**에 도착하는가, 그리고 요청한 채널로 갔는가 | 로컬 webhook 스텁(무작위 포트) + `NAIA_NOTIFY_*_WEBHOOK` + `NAIA_E2E_NOTIFY_LOG` |

`allowedTools` 단정은 지웠다. 그 배열은 에이전트가 읽지 않으므로 이름이 거기 있든
없든 도구가 붙는지와 무관하고, 알림이 실제로 나갔는지도 말하지 못한다.

**#611 이후 퇴역** (#721): #611 이 모델에 보이는 도구 목록에서 `notify` 를 뺐고,
알림을 보내는 다른 화면·명령도 없어 `17-skill-notify` 를 지웠다. 같은 이유로
`07-cleanup`(`memo_delete`), `40-sessions-spawn`(`sessions_spawn`),
`44-diagnostics-full`(`skill_diagnostics` — 진단 화면은 31·60·33 이 본다),
`48-voicewake-set`(`skill_voicewake`) 도 지웠다. 위 표의 17 행은 그때까지의 기록이다.

### baseline 갱신·coverage 규칙 (R1)
- **old-bug 승계 vs new 교정**: old 버그 *승계(동일 재현)* 기본, 교정은 별도 결정. ⚠️ **단 민감-도메인(security/policy/approval/safety) old-bug = 승계 금지**(명시 승인 필요) — deny-by-default 우선(R2 codex, R5 safety 포함).
- **coverage = 중요도 기준**(루크 측정가능성 skew 방지): 측정 불가여도 중요 시나리오는 격리 목록에 *중요도* 명시(후순위 자동화 방지).

### deny-by-default 선잠금 (R1 codex — F3 전)
`ApprovalPort` 최소 계약(승인 부재·거부·만료·중복·승인후 컨텍스트변경)을 **F3 진입 전**(F1 계약 수준)에 먼저 잠금 — 안 그러면 F1~F2 통합이 과권한/우회 전제로 굴러감.

### per-skill 샘플링 (R1 — coverage illusion 방지)
default-skills 60+ "각 1회 측정"=존재확인≠동작보장(공통 runtime/auth/env/schema drift 공유). → **capability class 대표 샘플 + 변이점별 예외 샘플**(통계 추론). **샘플 manifest 고정(R3)**: class별 ≥1 대표 + 알려진 변이축(auth·env·schema·runtime)별 예외 1 = 고정 목록(리뷰어/tranche 무관 동일, coverage drift 방지).

### Foundation tranche 테스트 매핑 (F0~F3 구체) — *provisional(실측 전 추정), Old-Baseline 측정 후 final*

| 단계 | 시나리오 | Old-Baseline 측정 | 계약 테스트 | 통합 테스트(인지흐름) |
|---|---|---|---|---|
| **F0** | UC12-min workspace init(최소 부팅, 외부키X) | naia-adk 부팅·workspace init trace | config/control-plane port | 부팅→workspace 준비 / **negative**: 손상·부분 설정→정직 보고(차단/비차단은 손상 유형별 계약 — fail-closed 차단도 정상일 수 있음) |
| **F1** | S09/S10/S11 자기상태 · S44 degradation · S52 facts · **+ApprovalPort 최소계약 선잠금** | system-status·diagnostics·device 상태 trace **+ 승인 플로우(부재·거부·만료·중복·승인후변경) 상태전이 trace** | `InteroceptivePort`(read-only 최소) **+ `ApprovalPort` 최소계약** | 내수용→지각→정직 보고 / **negative(exit-block)**: 승인부재·거부 시 행위 차단·degradation 오보 금지 / **downstream contamination**: 상태/승인 실패가 planning·route·skill 선택 오판으로 전염되지 않음 |
| **F2** | S07a workspace 관측(read-only) | workspace_* read 류 trace | `EnvironmentPort`(host-system) observe | 사고→환경 관측 / **negative(exit-block)**: 권한 밖 경로 거부·미지원 환경 정직 보고 |
| **F3** | S07 workspace 조작 + S12 승인 | workspace write·pty trace + 승인 흐름 + **거부/권한부족/timeout trace** | `EnvironmentPort` mutate + `ApprovalPort` | 승인→환경 행위→**observed→mismatch** / **negative(exit-block)**: 승인거부·권한부족→행위 차단; timeout→부분반영·rollback불가 시 *결과 미확정 정직 보고*(rollback 항상 가능 가정 금지) |

### 나머지 시나리오 매핑 (템플릿 — 각 tranche 착수 시 구체화)

| 묶음 | 시나리오 | 검증 핵심 |
|---|---|---|
| V1 텍스트 | S13 | provider 키 검증(Old-Baseline) → ChatPort 계약 → 대화 1회전 통합 |
| V2 음성 | S14~S19·S49·S50·S66 | voice ws/키/GPU Old-Baseline → voice provider·ExpressionPort 계약 → 감각→음성+아바타 통합 |
| 도구 | S20~S25·S55·S56·S71(per-skill) | skill/mcp/gateway Old-Baseline → SkillPort 계약 → 도구 호출 통합. **default-skills 60+ = capability-class 대표+변이점 샘플**(per-skill 전수 아님) |
| 환경-앱 | S26~S30·S62~S64·S70 | 브라우저/워크스페이스 group Old-Baseline → EnvironmentPort.app-surface 계약 |
| 환경-공간 | S31·S32 | BGM/배경 Old-Baseline → EnvironmentPort.space |
| 채널 | S35~S39·S60 | 외부 인증 Old-Baseline(깨짐 분류) → channels/ClientSessionPort |
| 설정·control | S01~S08·S47·S51·S53·S54·S57~S59·S67 | control-plane Old-Baseline → 각 port |
| 설정 SoT | S72 · **UC-CONFIG-SOT** | **부팅 병합 계약**: `mergeBootConfig({local,file,ui})` 순수함수 = 파일 절대 우선(스테일 localStorage persona 를 config.json 이 덮는가) → `packages/shell/src/lib/__tests__/config-boot-merge.test.ts` [계약] / **되쓰기 게이트**: 하이드레이션 전 `syncConfigToFile` 호출 없음 → 동 파일 [계약] / **e2e-tauri**(⚠️ 미작성 — 2026-07-15 리뷰 적발, 실 파일 부재): config.json=나이아 · localStorage=알파 → 부팅 → 나이아 유지·config.json 미오염 시나리오는 단위 계약(`config-boot-merge.test.ts`)으로만 검증됨, e2e-tauri 통합 스펙은 **후속 작성 대상**(P04 미충족 명시) |
| OS-core(DEFER) | S45·S46 | SafetyPort·ClientSessionPort 계약(F3 후) |
| 보류 | S41·S42·S52b | naia-memory 트랙(미배선 = **격리/면제 목록**, golden baseline 아님) |

> P02 착수 = **F0~F3 Old-Baseline 측정부터**. F0~F3 은 로컬·외부키X·read-only/승인 범위라 **루크 게이트 없이 측정 가능**(R6). 루크 게이트(실구동·키·env)는 *외부 의존* 측정(V1/V2·채널·voice)에만. 측정 결과로 계약·통합 테스트 구체화.

## 기반 성숙도 (vertical 선정 1순위 기준 — 검증된 subsystem 위에 올려야)

첫 vertical 목적 = *이식 방법론이 인지흐름 1회전을 제대로 도는지* 검증. **검증 안 된 subsystem 위에 올리면 "이식 실패 vs subsystem 실패"가 섞여 vertical 이 무의미.** → 기반이 *이미 검증된* UC 를 골라 transplant 만 격리 검증.

> ⚠️ 아래 "검증" 열 = **old-naia-os *소스* 기능 검증 상태 = 이식 golden 기준선의 존재/신뢰도**. *이식 완료도 아님*(이식은 아직 0, step-1 막 닫힘). old가 known-good 이어야 이식 후 golden-trace/record-replay 로 "이식본 ≡ old 동작"을 격리 검증 가능. old에 없는 기능(memory)은 기준선 자체가 없어 vertical 불가.

> ⚠️ **실측 경고(루크 2026-06-08)**: 아래 "기준선" 열은 **아직 실제로 돌려보지 않은 추정**. "예전엔 됐다" ≠ "지금 된다". 외부 인증/키 의존 기능은 토큰 만료로 *지금 깨진* 경우가 많음(예: **Discord = 앱 인증 풀린 듯**). **vertical 선정 전 = 후보 기능을 old-naia-os에서 *실제 기동·작동 확인*(golden 기준선 확립)이 필수 선행.**

| UC | 기반 subsystem | 의존성 | 기준선 상태(실측 전 추정) |
|---|---|---|---|
| UC1 텍스트 | llm provider | 외부 키(LLM API/gateway) | 키 유효 시 작동 추정 — **실측 필요** |
| UC2 음성 | voice cascade(omni)·아바타 | gateway realtime·키·GPU | 라이브 데모 이력 있으나 **현 작동 실측 필요**(키/서버 의존) |
| UC3 기억 | naia-memory | — | ⛔ **old에 미배선**(scrubber만) — 기준선 자체 없음 → deferred |
| UC4 능동회상 | naia-memory+동기(신설)+temporal | — | ⛔ 미배선+신설 → deferred |
| UC5 도구 | weather·time·github·web | 일부 외부 키 | 혼재 — 개별 실측 |
| UC6 브라우저 | agent-browser | 로컬(webview) | 로컬 의존 낮음 — 실측 필요 |
| UC7 시스템 | workspace·pty·memo | 로컬(fs/proc) | 로컬 — 비교적 견고 추정, 실측 |
| UC8 BGM | youtube-bgm | 외부(YouTube/InnerTube) | YouTube 변동 취약 — 실측 |
| UC9 앱 | app install | 로컬 | 실측 |
| UC10 멀티채널 | discord·slack·google-chat | **외부 앱 인증** | ⚠️ **Discord 깨진 듯(앱 인증 만료?)** — 인증 의존 전반 의심 |
| UC11 자기상태 | system-status+InteroceptivePort(신설) | 로컬 | 부분(신설 포함) |

## Foundation tranche + vertical 순서 (R1 codex·gemini 반영)

**원칙: 외부 인증/키에 안 흔들리는 *로컬·read-only·introspective* 부터, 얇게 쪼개 결함 격리.** (V0를 "클러스터"로 묶으면 실패 시 interoception/host-adapter/setup/auth 중 어디인지 분해 불가 → 번들 금지.)

**Foundation tranche (얇은 순차 단계, read-only→mutating):**
- **F0 (전제조건, vertical 아님): UC12-min 로컬 최소 설정** — naia-adk workspace 최소(외부 키 없이 부팅 가능분). control-plane init. *인지흐름 아님 = vertical 분류 제외.*
- **F1: UC11 + UC14 자기상태 진단(read-only, afferent-only)** — naia 가 자기 상태 관측·보고. `InteroceptivePort`. **= 진단 렌즈**. **범위(R5)**: F0-min 이 남긴 *persisted config + 시스템 상태 + 무엇이 설정/미설정*까지(대체·행위 없음). UC14 = **현 설정된 것의 degradation 보고**(F1=미설정·시스템 이상; 외부 provider/계정 auth 깨짐은 그 auth 가 설정된 *UC12 이후 자동 확장* — F1 시점엔 판정 기준 부재라 다루지 않음). golden-trace 첫 성과물 = "설정/미설정·시스템 상태를 정직 보고".
- **F2: UC7a 시스템 관측(read-only)** — host-system 상태 조회(변경 X). 가장 안전한 첫 환경 이식.
- **F3: UC7 시스템 조작(mutating)** — Action→Environment→**observed→mismatch**(reafference) 완결. = 얇지만 완전한 cognitive 1회전(첫 efferent+reafferent 실증).

**그 다음 (외부 의존, F1 자기상태로 연결 검증 후):**
- **V1: UC1 텍스트 대화** — provider 키 유효 확인 후 Chat→사고→표현.
- **V2: UC2 음성 대화** — voice substrate 축 확장(다슬라이스, 데모).
- **OS-core (P01 시나리오에 포함 확정, 구현 = F-tranche 안정화 후 DEFER):** UC10a 다중 클라이언트 lease/handoff/revoke · UC13a stop/e-stop/revoke. — 부가 아니라 OS성 핵심이라 *시나리오는 지금 박되* 착수는 F3 이후.
- **보류: UC3/UC4 기억·능동** — old 미배선 → naia-memory 통합 트랙 후.

→ "가장 안전한 vertical"이 아니라 *얇게 쪼갠 foundation tranche*. G1 = 이 순서 승인.

### 전체 UC 배치 (단일 착수 SoT — 모든 UC 명시, R3 codex)

| 단계 | UC | 비고 |
|---|---|---|
| **F0** | UC12-min | 외부키 없는 최소 부팅 |
| **F1** | UC11 · UC14 *(UC12a = UC11/14 facet, 흡수 — 독립 카운트 아님)* | read-only 진단·실패감지 |
| **F2** | UC7a | host-system read-only 관측 |
| **F3** | **UC13 승인 게이트 → UC7**(F3 내부 순서: 승인 경로 먼저, 그 위에 mutating) | 첫 efferent+reafference |
| **V1** | UC1 (+ UC12 전체 = provider/계정/키 설정 완료, V1 직전) | provider 검증 후 |
| **V2** | UC2 | voice |
| **도구·환경 tranche**(V 이후, *기능별 Old-Baseline 게이트*) | UC5 도구 · UC6 브라우저 · UC8 BGM · UC9 앱 · UC10 멀티채널(기본) | 외부 의존 개별 실측 후 |
| **OS-core**(F3 후) | UC10a 다중클라이언트 lease · UC13a stop/e-stop | 구현 DEFER |
| **deferred**(naia-memory 트랙) | UC3 기억 · UC4 능동 | old 미배선 |

미배치 UC = 0(전수 배치). 착수 순서 해석 단일.

## golden 기준선 — 1회 smoke ≠ golden (R1 codex)

외부 인증/모델/YouTube/Discord 는 drift source. baseline 에 함께 **freeze**: `입력 trace` + `출력 trace` + `설정/버전/키 상태` + `실패 분류(인증 실패 vs 제품 버그)`. 안 그러면 "old 가 오늘 운 좋게 됨"을 canonical 로 오인. (UC14 가 인증실패 분류를 담당.)

**Old-Baseline 측정 = P02 전제조건 단계(R2 gemini)**: vertical/foundation 후보 기능을 *old-naia-os 에서 실제 구동* → 위 4종 스냅샷 생성. 이 측정 없이 P02 테스트 매핑 금지. ("작동 안 함"이 정상 baseline 일 수 있음 — 측정으로 확정.)
**F1 InteroceptivePort 최소 스펙(R2 gemini)**: old 에 통합된 형태가 아님(신설) → F1 에서 **read-only 최소 인터페이스부터** 정의(이식 첫 난관 최소화).

> **이식 coverage 함의**: 1단계 슬라이스의 `memory` = old 소스엔 scrubber·prompt convention(`<recalled_memories>`)만 → `accepted`(scrubber) + `deferred`(실제 store/recall = naia-memory 통합 대기). 커버리지 manifest 에 명시.

## 결정/잠정
- Foundation tranche 순서 F0→…→V2 = **아이디어 수준 잠정**(루크: 우선 적어둔 것, 실행 시 재검토 — 못 박은 결정 아님). G1 = 게이트로 두지 않음.
- botmadang(S65) = **rejected**(이식 제외, 명확 결정).

## 셸 feature 시나리오 — 지식 소스 관리 설정 탭 (K4)

모델-facing 지식 질의·그래프 도구는 #611에서 제거한다. 사용자가 설정에서 자료 폴더와 스코프를 관리하고 컴파일 상태를 확인하는 K4 설정 표면은 유지한다. 컴파일 결과는 셸 설정 화면의 상태·그래프에만 사용하며 대화 도구 목록으로 재등록하지 않는다.

- **인지흐름**: (관리)사람이 자료 폴더·스코프를 선택 → (환경)컴파일 결과를 저장 → (표현)설정 화면에 상태·그래프 표시. AI가 설정이나 파일 쓰기 권한을 얻는 경로는 없다.
- **검증(P02)**: `knowledge-config.test.ts`·`KnowledgeSettingsTab.test.tsx`·`settings-knowledge.spec.ts`는 설정 저장·상태·실패를 검증하고, model-facing keep-list 계약은 `model-facing-tools.contract.test.ts`가 담당한다.

## UC-KB-MANAGE — 지식 소스 관리 설정 탭 (K4, kb-compiler 통합 — 2026-06-30)

사용자가 설정>지식 탭에서 **자기 워크스페이스의 지식 소스(자료 폴더)를 직접 관리**한다. "준비 중" 자리를 실제 관리면이 대체한다: ①여러 자료 폴더를 추가/제거(폴더 선택 다이얼로그)하고, ②현재 **지식 스코프(프로젝트)** 와 **컴파일 상태**(카드·엔티티·관계 수, 또는 "미컴파일")를 보고, ③"지금 컴파일"로 등록 폴더 → 구조화 지식(kb.json)을 빌드한다. 빌드된 지식은 설정 화면의 상태·그래프에서만 확인한다.

- **소유 경계(핵심)**: 이 설정(소스·스코프)은 **사람이 셸 UI 로만** 바꾼다 → `naia-settings/knowledge.json`(셸 전용 write). **AI 에이전트는 읽기만** 하고 설정을 못 바꾼다(config-write 도구 부재 = 신뢰경계 자가확장 차단). 사람=설정, 엔진=컴파일 산출(kb.json) 분리.
- **인지흐름/역할**: (관리)셸 UI 폴더 등록·스코프 → (지능)에이전트가 `CompileKnowledge`(naia-agent, 별 레포)로 폴더 → kb-compiler `compile()` → `naia-settings/knowledge/<scope>/kb.json` 저장 → (소비)채팅 근거 답변. 셸 = 관리 UI·상태 표시·트리거(직접 `invoke`, AI 미경유)이며 저장 위치를 주입하지 않는다. 컴파일/답변 지능과 저장 경계 = 에이전트.
- **검증(P02)**: requirements.md **FR-KB-OS.5~9** 매핑 — `knowledge-config.test.ts`(config CRUD·dedup·kb 통계 파싱 단위)·`KnowledgeSettingsTab.test.tsx`(RTL 폴더 add/remove·스코프·상태 렌더)·`e2e/settings-knowledge.spec.ts`(Playwright 실 UI: 설정 지식 탭 폴더 추가/제거/상태 표시). 컴파일 트리거(FR-KB-OS.8)는 에이전트 `CompileKnowledge` 배선에 의존(미배선 시 정직 표기).
- 통합 설계 SoT = alpha-adk `.agents/progress/naia-kb-compiler-agent-os-integration-2026-06-29.md`(K4).

## 해소·DEFER (재논 금지)
- ~~UC7 포트 축~~ = 해소(R1): UC7 = `EnvironmentPort`(host-system). `ActionPort`=body movement(별개).
- OS-core(UC10a·UC13a) = P01 시나리오 **포함 확정**, 구현 DEFER(F3 후).
- step-2 계약 backlog(goal-governance 소유자·포트 시그니처 등) = DEFER(step-2 계약 단계).
- notify/memo(non-memory) 독립 UC 여부 = **Old-Baseline 측정 시 확인**(DEFER).

## UC17 — 자유·연속 발화 session stream (#82 cross-repo)

naia-agent가 사용자 요청의 기존 `Chat` stream에서 연속 발화를 보내거나, idle/cron 같은 외부 정책으로
사용자 입력 없이 자유 발화를 시작한다. 셸은 agent 연결 뒤 현재 대화 session의
`SubscribeSpeechActivities` 장기 stream을 정확히 하나 구독하고, 받은 `AgentEvent.request_id`를 기존
`agent_response` JSON으로 변환해 기존 텍스트·TTS·아바타 표현 경로에 그대로 넣는다.

- 요청 기반 연속 발화는 기존 `Chat` stream을 그대로 소비해 셸 상태 기계를 추가하지 않는다.
- 자유 발화 event도 기존 `agent_response`와 동일한 폐쇄 union이라 별도 UI 이벤트 형식을 만들지 않는다.
- session 구독 해제·agent 재시작은 보이지 않는 활동을 계속하지 않도록 server의 cancelled 정지로 이어진다.
- 사용자가 받은 requestId+activityId로 self-init activity cancel을 보내면 provider/발화 사이 대기가
  함께 취소된다. requestGeneration은 requested Chat에만 사용한다. activityId 관측 전과 session 전체
  명시 정지는 `StopSpeechActivity`가 담당한다.
- unsolicited activity는 ordinary Chat의 currentRequestId 필터와 별도로 수용한다. 사용자 입력은
  TTS를 먼저 중단하고 `YieldSpeechActivity`가 반환한 resumeToken/profileGeneration을 Chat에 실어
  즉시 보내며 queue 뒤에 가두지 않는다. quiet/stop은 terminal Stop을 쓴다. 이전 activityId 또는
  profileGeneration의 늦은 text/audio는 재생하지 않는다.
- 중복 session 구독은 만들지 않고, dispatcher 종료 시 모든 구독 task를 종료한다. 반복·시간·기억 상태는
  agent 소유이며 셸은 복제하지 않는다.

P02 검증:

- Rust 단위/계약: `agent_grpc.rs`의 activity event 변환, subscribe/stop 요청, 같은 session 중복 구독 방지.
- 실 백엔드/계약: `agent_grpc.rs`가 agent spawn → session subscribe → self-init
  text/usage/finish → 기존 `agent_response`, requestId cancel/stop, disconnect 정리를 검증.
- 프론트 계약: ChatArea에서 unsolicited activity 표시/TTS, `interruptTts → yield/stop → Chat` 순서,
  stale audio/text 폐기를 검증한다.
- 실제 Tauri `71-proactive-speech-profiles.spec.ts`: profile 저장·복원, 개인 DJ의 실제 YouTube BGM·첫
  결과 text·stop, 전시 greeting·stop만 검증한다. 이 테스트는 TTS를 꺼 두므로 audible TTS, DJ 멘트2,
  전시 질문 barge-in→답변→resume, 모든 control, stale audio 폐기를 native로 증명하지 않는다.

Test Coverage Map:

- UC17 / FR-CONT-SHELL.1~7 → Rust `agent_grpc` contract+live tests,
  `packages/shell/e2e-tauri` 시작/표현 일부 full-stack, 기존 `src/main/adapters/tauri/uc1`·ChatArea cancel 회귀.
- FR-CONT-SHELL.8 / PA-DJ-04 UC test → `packages/shell/e2e-tauri/specs/71-proactive-speech-profiles.spec.ts`
  `persists validated proactive settings after cache-clear native reload`; FE tests →
  `packages/shell/src/lib/__tests__/proactive-speech-settings.test.ts` `normalizes proactive settings fail-closed`와
  `packages/shell/src/components/__tests__/SettingsTab.proactive-speech.test.tsx`
  `edits and persists proactive speech settings`.
- FR-CONT-SHELL.9 / PA-DJ-05·PA-EX-01 UC tests →
  `packages/shell/e2e/121-proactive-speech-product-acceptance.spec.ts`
  `speaks proactive text through browser TTS`, `plays synthesized proactive audio`,
  `interrupts before every DJ control and drops stale output`,
  `ordinary chat interrupts before yielding the active exhibition`;
  native `packages/shell/e2e-tauri/specs/71-proactive-speech-profiles.spec.ts`
  `starts and persists personal radio DJ through the real Tauri IPC path`,
  `persists validated proactive settings after cache-clear native reload`,
  `starts exhibition introduction without waiting for ordinary chat`.
- S-RADIO-DJ-7 / Shell #405 →
  packages/shell/e2e-tauri/specs/94-avatar-4060-facade.spec.ts(지워짐, 700f855c)
  `runs radio A-to-B switching, TRT speech/lipsync, and render-time barge-in through real Tauri`.
  이 검증은 실제 `/v1/audio/speech`와 `/stream`, A→B `playing`, 재생 시작 전 문장 숨김,
  Enter→render 취소 250ms 기준, BGM 지속을 한 흐름에서 확인한다. 수백 회 장시간 soak와
  stop/quiet/change-vibe/next 전체 조합은 #405의 후속 안정성 범위로 남긴다.

## UC-PROACTIVE-COST-CONTROL — AI/TTS 옆에서 능동 발화를 통제한다

Naia가 개인 라디오 DJ나 전시 소개를 제안하거나 시작하려 할 때, 사용자는 아바타 영역의
AI·TTS 제어 바에서 **능동 발화** 상태를 항상 확인하고 즉시 바꿀 수 있다. 이 제어는
프로필 설정과 다르다. 프로필은 무엇을 할지(개인 라디오/전시 소개)를 정하고, 능동 발화
제어는 지금 LLM·TTS·선택적 BGM을 사용해도 되는지를 정한다.

- 꺼짐: agent는 능동 발화를 시작하지 않고, 이미 진행 중인 activity는 안전하게 중단한다.
- 준비됨: 선택된 프로필과 현재 AI/TTS 경로를 표시한다. agent의 판단은 시작 **제안**으로
  보이며, 사용자는 버튼에서 허가하거나 계속 꺼 둘 수 있다.
- 실행 중: 현재 프로필과 사용 중인 AI/TTS 경로를 표시한다. 버튼 한 번으로 즉시 중단한다.
- 차단됨: TTS가 꺼져 있거나 로컬 음성/아바타 준비가 안 된 경우, 시작하지 않고 정확한
  차단 이유를 표시한다. 클라우드·로컬 비용을 추정값으로 꾸며 표시하지 않는다.

LLM은 좁은 능동 발화 도구로 profile 시작을 **요청 또는 제안**할 수 있지만, Shell의 현재
허가 상태·오디오 가능 여부·사용자 중단을 우회할 수 없다. 설정 화면은 시간대·개인정보
동의·간격·BGM 자동재생 같은 정책만 보관하며, 숨은 opt-in 토글이 런타임 허가를 대신하지 않는다.

Test Coverage Map:

- 컴포넌트: `AiControlBar`가 꺼짐/준비됨/실행 중/차단됨의 라벨, `aria-pressed`, 설명과
  시작·중단 요청을 올바르게 표현한다.
- 구성: `proactive-speech-settings`가 profile 정책과 사용자 허가를 별도로 저장·정규화하고,
  TTS-off/미구성 profile을 fail-closed 한다.
- 실제 Tauri: 새 `e2e-tauri` 시나리오가 버튼으로 시작·중단한 뒤 agent의 profile 설정과
  activity stop을 확인하고, 로컬 음성 준비 실패는 실행 성공으로 표시하지 않는지 확인한다.

## UC-WIRE-V1 — 이미지·Discord·RAG·처리 공개 공통 채팅 경계 (#384 / naia-agent #89)

셸 사용자는 기존 텍스트 대화를 그대로 사용하면서 필요할 때 안전한 이미지 참조,
Discord 채널 결속, 지식 범위, provider session, 처리 profile을 함께 보낸다.
셸은 원시 이미지 bytes, Discord token, provider thread id, endpoint 또는 지식
원문을 wire에 넣지 않는다.

- 구조화 입력은 public `chat-service`와 new-core/Tauri 경로가 같은 필드 이름과
  선택성 규칙을 보존한다.
- 구조화 출력은 grounding 출처, image artifact, provider-session lifecycle,
  처리 위치 공개를 본문과 분리해 소비한다.
- 오류는 안정 code로 분기하고 사용자 표시 문구는 셸 i18n에서 결정한다.
- Rust는 `NAIA_AGENT_PROTO_DIR`로 지정한 paired Agent proto가 없거나 enum이
  unknown/UNSPECIFIED이면 추정하지 않고 실패한다.
- 계약 동결 전에는 Discord/RAG lane이 이 형상을 소비했다고 주장하지 않는다.

P02 검증:

- T-WIRE-01~05, 08~16, 18~23: core
  `src/test/uc-wire-v1*.test.ts`, `uc1-*` 회귀 테스트.
- T-WIRE-06, 17: paired proto Rust `agent_grpc::transcode_tests::wire_v1_*`,
  `cargo check`, Shell TypeScript build.
- T-WIRE-15: `packages/shell/src/lib/__tests__/wire-errors.test.ts`와
  `chat-service.test.ts`의 안정 code/i18n/public callback 검증.

## S-STEAM — Windows Steam 배포 준비 (#314)

- **사용자 목표**: Steam에서 Naia를 설치하고 `naia-shell.exe`를 직접 실행한다.
- **배포 계약**: Windows 설치 완료 트리에서 NSIS 전용 `uninstall.exe`를 제외한 포터블 디포를 만들고,
  번들 Node·agent·BGM sidecar를 포함한다.
- **독립 실행 증명**: CI는 디포 복사 후 NSIS 기본 설치 위치를 제거한 상태에서 실제 셸을 기동해
  agent handshake와 번들 Node 사용을 확인한다.
- **무결성**: 업로드 디포에는 모든 파일의 상대 경로와 SHA256을 담은 `steam-files.sha256`이 포함된다.
- **범위 경계**: Steamworks App ID·depot ID·계정 비밀·스토어 심사 제출은 저장소 밖 운영 단계이며 #314에서 추적한다.

## UC-CREDITS-DISPLAY — 사용 비용 크레딧 표시와 Steam판 결제 버튼 숨김 (#727)

- **사용자 목표**: Naia 계정으로 쓴 비용을 잔액과 같은 단위(크레딧)로 보고, Steam판에서는 앱 안에서 외부 결제로 가는 길이 보이지 않는다.
- **환산**: 1크레딧 = $0.001. 셸은 배수를 곱하지 않고 단위만 바꾼다(달러 × 1,000). 배수는 게이트웨이(`/v1/pricing`)에만 있다.
- **Naia 계정(nextain)**: 대화 배지·세션 합계·비용 상세·작업 진행·실시간 음성 요약은 "약 N 크레딧", 모델 선택은 "100만 토큰당 N 크레딧", 참조 음성은 "10 크레딧"·잔액은 크레딧.
- **자기 API 키 제공자**: 달러를 유지하되 "제공사 요금 추정"으로 표시한다. 구독형 CLI·로컬 모델은 표시하지 않거나 "무료".
- **Steam판**: 데포 준비 스크립트가 설치 폴더 최상위에 `naia-distribution.txt`(내용 `steam`)를 넣고, 셸이 시작할 때 읽는다. 보조 신호는 환경 변수 `SteamAppId`=5354630. Steam판에서는 "크레딧 충전"·대시보드 링크가 없고, 크레딧 부족·구독 필요 안내에 웹 결제 안내 문구가 없다. 잔액 표시는 남는다.
- **상태**: 기본(표시 파일 없음)·Steam(표시 파일 있음)·채널 확인 전(숨김)·네이티브 호출 실패(일반판).

## UC-DISCORD — Discord 채널 에이전트 (신규 요구, 2026-07-20)

### UC-DISCORD-1: 개인 봇 연결과 채널 활동 허용

사용자는 나이아에게 Discord 연결 방법을 물어본다. 나이아는 사용자가 Discord에서 봇을 만들고 자신의 서버에 초대해야 함을 설명한 뒤 연결 설정으로 안내한다. 연결 화면은 **봇 만들기·초대 → Windows 보안 입력창에 토큰 입력 → 연결 확인 → 활동 채널 선택** 순서를 먼저 보여 준다. 토큰은 WebView 입력칸·채팅·일반 설정에 나타나지 않으며, 사용자가 `Discord 연결`을 누를 때만 열리는 운영체제 보안 입력창에서 처리한다. 나이아가 접근 가능한 채널 중 활동을 허용할 채널을 선택한 뒤에만, 이후 나이아는 허용 채널에서 다른 참여자와 대화한다.

- 성공: 연결 상태와 허용 채널이 보이고, 봇은 허용 채널에서만 동작한다.
- 실패: 토큰 오류, 봇 미초대, 권한 부족, 채널 삭제는 원인을 보여 주며 다른 채널에는 영향을 주지 않는다.
- 안전: 토큰은 채팅·일반 설정·로그·agent 요청에 나타나지 않는다.

### UC-DISCORD-2: 여러 채널을 지구본 대화함에서 읽기

사용자의 봇이 여러 Discord 채널에 초대돼 있다. 사용자가 지구본 버튼을 누르면 최근 활동한 허용 채널의 대화가 먼저 열린다. 사용자는 목록으로 돌아가 다른 채널을 고르고, 그 채널의 대화와 읽지 않은 상태를 본다.

- 좁은 화면: 목록과 대화를 동시에 강제로 넣지 않고, 목록 → 대화 → 뒤로 가기 흐름으로 전환한다.
- 넓은 화면: 목록과 선택된 대화를 함께 보여 줄 수 있다.

### UC-DISCORD-1B: 연결 설정에서 채널 대화함으로 이어가기

사용자는 **연결 → Discord**에서 봇 토큰을 보안 입력으로 저장하고 활동을 허용할 채널을 선택한다. 저장이 성공하면 같은 화면에서 `Discord 대화함 열기`를 선택해 지구본 채널 탭으로 이동한다. 채널 탭은 방금 허용한 채널들을 서버·채널명으로 표시하고, 아직 메시지가 없어도 “대기 중”으로 구분한다.

아직 토큰이 없으면 채널 탭은 구형 Gateway 오류를 보여 주지 않고, Discord를 연결하고 채널을 허용하라는 안내와 연결 설정으로 가는 버튼을 보여 준다. 토큰은 있지만 허용 채널이 없으면 채널 선택으로 돌아가는 버튼을 보여 준다. 채널 하나라도 허용된 뒤에는 Shell 개인 채팅과 섞지 않고, 선택된 Discord 채널의 기록만 보여 준다.

- 성공: 저장 직후 같은 허용 목록이 대화함에 보이고, 사용자 선택 또는 최근 채널이 열리며 개인 채팅으로 복사되지 않는다.
- 실패: 미연결·미허용·상태 조회 실패를 서로 구분해 안내한다. 오류 원문·토큰·Agent 내부 상태는 표시하지 않는다.
- 경계: `연결`은 자격 증명과 활동 권한을 정하는 곳이고, 지구본은 허용된 Discord 채널의 읽기 전용 대화함이다. 두 화면은 동일한 binding 식별자만 공유한다.
- 비어 있음: 허용 채널이 없으면 연결·권한 설정을 안내한다.

### UC-DISCORD-3: 실시간 공동 대화

가족 채널처럼 여러 사람이 있는 허용 Discord 채널에 새 메시지가 올라온다. 나이아는 지속 연결로 메시지를 받고, 해당 채널의 참여 규칙에 따라 같은 채널에 응답한다. 두 채널에서 동시에 대화해도 각 채널의 맥락과 응답은 서로 섞이지 않는다.

- 성공: 새 메시지는 한 번만 처리되며 응답은 같은 채널에 표시된다.
- 복구: 네트워크 단절 뒤 재연결해도 이미 처리한 메시지에 다시 응답하지 않는다.
- 비활성: 허용되지 않았거나 일시 중지한 채널은 읽거나 응답하지 않는다.

### Test Coverage Map

| Scenario | Unit / contract | UI / integration | Real Discord E2E |
|---|---|---|---|
| UC-DISCORD-1 | credential boundary, allow-list, participation policy | Settings connection flow | bot invite, permissions, allowed-channel activation |
| UC-DISCORD-1A | #610 removed the Connections settings tab and its unit test (ConnectionsSettingsTab.test.tsx); Rust dotenv parser accepts only `DISCORD_BOT_TOKEN` for debug E2E | The browser specs (discord-settings-secure, discord-channel-agent) waited on the removed Connections tab and were deleted in 0.2.3. The native-cancellation and live-auth e2e-tauri specs (92, 94) were removed with the tab in #610. | provisioned test bot: allow-list save → Agent authority `ready` |
| UC-DISCORD-1B | #610 removed the Connections settings tab and the Channels tab together with their unit tests (ConnectionsSettingsTab.test.tsx, ChannelsTab.test.tsx) | #610 removed the inbox handoff e2e-tauri spec (93) with the tabs | provisioned test bot: binding save → inbox channel list → inbound/outbound records remain in their binding |
| UC-DISCORD-2 | recency and selected-channel persistence | narrow/wide channel inbox navigation | multi-channel history visibility |
| UC-DISCORD-3 | Gateway event deduplication, per-channel context, reconnect | live status and unread rendering | two-channel message/reply/reconnect flow |

| **S-CASCADE-INSTALL-PLAN** (FR-CASCADE.2 — 2026-07-22) | 4060 profile users see a Shell-checked local-runtime plan. Loader, Python runtime, cascade service bundle, Ditto engine, VoxCPM2 model, and bundled reference voices each report a name, progress, next action, retryability, and failure reason. With no packaged artifact or download manifest, Shell reports that boundary and does not pretend to download or start anything. `ready` is true only when all prerequisites and the live :8910 requested services are verified. | Rust `cascade_installation_status` contract tests (missing prerequisite, queued model download, ready-to-start, live ready) and `SettingsTab.test.tsx` (profile plan display; no `start_cascade` when `canStart=false`). Actual download/install and Tauri voice+lipsync remain a separate E2E gate after packaged artifacts exist. |

## UC-LLM-THREE-TIER ? Pi-only development roles

The user configures `expert`, `main`, and `sub` independently in Shell. Each role selects a Codex or Claude model (or inherits another role); `memory` remains a separate consumer role. Shell writes only provider/model/credential-reference metadata to `naia-settings/config.json` and never writes credentials.

When a development task is delegated, Shell hands the saved workspace configuration and task to naia-agent. The agent resolves the selected role, validates it, then starts and supervises an embedded Pi session with that provider/model. OpenCode is neither displayed nor selected nor used as fallback on this path.

### Test Coverage Map

| Scenario | Unit / contract | Integration |
|---|---|---|
| three tiers persist and inherit | `lib/llm/roles.test.ts`, `lib/adk-store.test.ts` | config file roundtrip |
| Pi-only role handoff | 짝 naia-agent 저장소의 `pi-role-runner.contract.test.ts` (이 저장소에는 없다) | fake Pi session through supervisor |

## UC-NAIA-MODEL-ORDER — Compare only usable Naia models

### UC-RECOMMENDED-MODELS-ICON-WEB-PATH

사용자는 계정에서 쓸 수 있는 모델을 추천·가격·성능 순서로 비교한다. 새 계정의 메인 기본값은 Terra 6.1이 제공되면 가장 높은 생각 수준(`xhigh`)으로 고르고, 없으면 다음으로 이용 가능한 추천 서버 모델을 고른다. 로컬 Qwen 모델은 직접 선택하며 요청된 PC 메모리 안내를 보인다. 비용을 줄이는 추천에는 표시를 붙인다. 앱에는 투명한 점 세 개 모양을 쓴다. 웹에서 파일 트리를 열면 작업 공간 경로가 보이며 데스크톱 동작도 유지한다.

시험 범위: 단위 시험은 세 가지 순서, 기본값, 표시와 웹·데스크톱 경로 동작을 다룬다. 웹 시험은 설정·모델 선택·파일 트리와 좁은 화면·자료 부재를 확인한다. 아이콘 미리보기는 앱과 알림 영역 크기를 다룬다. 기본값 시험의 갱신은 [요구별 시험 계획](requirements.md#요구별-시험-계획--메인-모델과-작은-모델)을 따른다.

A signed-in Naia user opens the AI model picker. The picker contains only
currently usable routes; models marked `comingSoon` or otherwise unavailable
are not offered. The default view is price order and there is no separate
registry/default order.

Price order estimates a general chat workload using three uncached input tokens
for every one output token: `3 * input price + output price`. Prompt-cache
prices are not included in this ordering because cache support and hit rate vary
by model and conversation. Input and output prices remain separately visible so
the user can interpret the estimate. Switching to performance order immediately
reorders the same native WebView picker without changing the selected model.

### Test Coverage Map

| Scenario | Unit / contract | UI / integration |
|---|---|---|
| weighted price is the default | registry weighted-score and stable-sort tests | Settings component and Playwright option-order assertions |
| unavailable routes are absent | registry metadata/filter contract | Settings component and Playwright absence assertions |
| performance order is evidence-based | dated recommendation-order contract | Settings sort-change assertion |
| UC-RECOMMENDED-MODELS-ICON-WEB-PATH | 추천·가격·성능 순서, 메인 기본값과 비용 절감 표시: `registry.test.ts` | 설정 화면 순서·표시 `SettingsTab.test.tsx`, 웹 파일 트리 작업 공간 경로 `web-file-tree-path.test.tsx`, `web-workspace-path.test.tsx` |

## UC-RADIO-DJ-DURABLE — Radio DJ changes music truthfully and keeps one settings owner (#414)

A user asks Naia, in any supported language, to start Radio DJ playback o
change the music. The LLM selects `skill_youtube_bgm` semantically and the
Shell refreshes that tool registration before the chat turn so an agent restart
cannot silently remove the capability. A play request is not described as
successful until the player reports an observed `playing` transition.

- If search returns the currently selected video first, Radio DJ chooses a
  different result when one exists. Explicitly replaying the same video still
  remounts the iframe and starts a new playback attempt.
- Every Agent-owned Radio DJ play carries `mode=radio_dj`. Status receipts
  include bounded recent-play and favorite title lists so Agent selection can
  combine explicit memory preferences with Shell-owned listening context;
  Shell remains the final authority for current/recent duplicate filtering.
- After an observed `ended`, Agent completes one short transition remark before
  requesting the next dynamic search. It introduces the new title only after
  the correlated playback reaches observed `playing`.
- The Tauri WebView sends an origin referrer to the YouTube embed so the playe
  is identified and does not fail with YouTube error 153.
- If the BGM sidecar exited, the next search restarts the owned sidecar. Closing
  an auxiliary window does not tear down the main Shell runtime.
- `Settings > Skills > Youtube Radio DJ` is the single owner of proactive DJ
  policy. General does not render a duplicate profile or weather-location form.
- Weather consent and coordinates remain editable across equivalent parent
  rerenders and persist after Save/reload.

### Test Coverage Map

| Scenario | Unit / contract | UI / integration |
|---|---|---|
| agent restart before a chat turn | `chat-service.test.ts` boolean delivery receipt | `e2e/bgm-skill.spec.ts` asserts same-turn `app_skills` precedes `chat_request` |
| current search result repeats | `bgm-skill.test.ts` current-video exclusion and same-video replay receipt | BGM Playwright fixture observes a fresh iframe/playback transition |
| YouTube WebView identification | embed URL/remount component contract | Playwright request verifies referrer; the paired native Linux Tauri/WebKitGTK radio queue E2E `94-radio-bgm-queue.spec.ts` verifies observed A-to-B playback, the announce gate that withholds a title until observed playing (S-RADIO-DJ-5) and a detached track A late error leaving track B untouched (S-RADIO-DJ-1) |
| variable-length and wall-clock playback | playback snapshot carries observed `currentTime`/`duration`; stale playback IDs cannot advance the queue | The default 10-track run is compressed. A 60-minute wall-clock first local fixture followed by nine ordered transitions passed, and an actual 11:58:09 YouTube video passed an eight-hour wall-clock soak with a 7,203.0-second checkpoint and 28,800.6-second final media clock. The latter is one-long-video evidence, not a mixed 20-video session. |
| autonomous next-track DJ | correlated ended observation, one completed transition remark, fresh search and observed next playback | Agent DJ-08 and the controller↔Shell handoff integration pass the full ended-to-next-playing sequence. End-before prefetch remains a separate latency improvement. |
| user override and conversation | other-song replacement, ordinary conversation preservation, barge-in and stop boundary | Playwright covers replacement, conversation preservation and stop/no-late-transition; native TTS race coverage remains pending |
| explicit preference memory | explicit like/dislike only, durable recall, inspect/edit/delete and isolation | Agent acceptance and preference-index contracts cover tagged user-only recall, persisted exact state, tombstone precedence, malformed/assistant exclusion and memory-failure fallback; physical multi-account UI remains operational coverage. |
| recent-track variety | video and normalized-track exclusion, similar-but-new selection, bounded history | Shell search/queue contracts, Agent preference+recent+favorite selector and the 60-track logical eight-hour soak cover automatic duplicate avoidance and bounded state. |
| unified Agent recommendation context | `status` bounds recent/favorite lists; Agent play includes `mode=radio_dj`; local tombstones override recalled preferences | Shell BGM unit/Playwright plus paired Agent DJ-GRPC/DJ-08 contracts |
| voice favorites | idempotent add/remove, favorites-only playback, empty and unplayable entries | Shell structured tool Playwright covers add/play/remove/empty; actual voice intent, restart and unplayable favorite coverage remain pending |
| unplayable YouTube recovery | no false playing/intro, bounded alternative search, network/sidecar recovery | Playwright covers iframe error, 15-second loading timeout, prepared fallback and exhaustion; Agent DJ-06 covers one fresh replacement after a failed play and a single terminal notice after repeated failure. Physical network-loss recovery remains operational coverage. |
| sidecar exits or auxiliary window closes | Rust lifecycle tests | native Tauri sidecar restart/health check |
| one settings owner and durable consent | Settings component rerender test | `settings-slots.spec.ts` Skills ownership, General absence, Save/reload |

## UC-BGM-FOREIGN-PORT-FALLBACK — 남의 프로세스가 BGM 포트를 점유하면 빈 포트를 쓰거나 실패를 보여 준다 (#637)

개발 인스턴스(:18891)에서 다른 node 프로세스가 포트를 훔치면 health check가 실패하고
앱이 BGM 없이 조용히 떠서는 안 된다. 셸은 빈 포트를 골라 sidecar를 띄우거나, 그것도
실패하면 채팅에 실패를 보여 준다. play 결과는 `requested`에 머물지 않고 관측된
playing/error/timeout을 돌려주며, 그 JSON은 사용자 채팅 본문에 보이지 않는다.

## UC-BGM-AI-LOCAL-NEXT — AI 다음곡은 UI와 같이 로컬 파일도 재생한다 (#671)

유튜브와 로컬 파일이 섞인 플레이리스트에서 사용자가 "다음곡"이라고 하면
인덱스가 로컬 항목으로 옮겨지고 **그 파일이 실제로 재생**된다. 플레이어의
다음/이전 버튼과 같은 곡이 나와야 한다. 재생이 확인되면 도구 결과와 status가
playing과 곡 제목을 돌려 주어 나이아가 곡 이름을 말할 수 있다.

## UC-BGM-TAURI-OBSERVE — 소리가 나면 에이전트도 재생 중으로 안다 (#671)

검색 재생이나 "지금 무슨 곡"에서, 플레이어에서 소리가 나는데도
`iframe_playing_not_observed` timeout으로 제목을 숨기지 않는다. Tauri WebView가
YouTube 메시지의 `source`를 비워 보내도 playing/진행 신호는 관측한다. play 확인은
loading이 아니라 playing이다.

Test Coverage Map

| UC | 단위·계약 | 비고 |
|---|---|---|
| UC-BGM-AI-LOCAL-NEXT | `packages/shell/src/components/__tests__/BgmPlayer.test.tsx` AI next가 로컬 파일을 재생하고 playing 제목을 남긴다 | UI 다음 버튼과 같은 최신 playNext 경로 |
| UC-BGM-TAURI-OBSERVE | `packages/shell/src/lib/__tests__/bgm-observation-diagnosis.test.ts` null-source playing 수락, `packages/shell/src/lib/__tests__/bgm-skill.test.ts` loading은 play ack가 아님 | 소리가 나면 status가 제목을 숨기지 않는다 |
| UC-BGM-FOREIGN-PORT-FALLBACK | `packages/shell/src/lib/__tests__/bgm-sidecar-url.test.ts` 점유된 포트 대신 고른 포트로 sidecar URL을 만든다, `packages/shell/src/lib/__tests__/bgm-skill.test.ts` play 결과가 requested에 머물지 않는다, `packages/shell/src/lib/__tests__/visible-chat-text.test.ts` 도구 JSON이 채팅 본문에 보이지 않는다 | 포트를 뺏겨도 BGM이 조용히 빠지지 않는다 |

## UC-BGM-ORPHAN-PORT-RECOVERY — 고아 sidecar가 BGM 포트를 선점해도 다음 실행이 회복한다 (#517)

설치본 사용자가 유튜브 뮤직플레이어를 켰는데 "BGM server failed its owned
health check on port 18791"가 뜬다. 원인은 이전 세션이 Destroyed 이벤트 없이
죽으며 남긴 고아 `bgm-server-bin.js` 프로세스가 포트를 점유한 것이다. 사용자는
원인을 유추할 수 없고, 앱 재시작은 회복 경로가 아니다 — 오히려 30초 readiness
probe 도중 앱을 닫으면 추적 불가능한 고아가 하나 더 생긴다.

- 셸은 BGM sidecar를 spawn하기 전에 대상 포트의 점유자를 확인한다. 점유자의
  command line이 `bgm-server-bin.js`이면 우리 계보의 잔재이므로 종료 후
  spawn을 계속한다. command line이 다르면 남의 프로세스이므로 손대지 않고
  점유 사실을 로그로 명확히 남긴다. 판정은 포트 소유자 기준이라 격리 dev
  인스턴스(#425, :18891)의 sidecar를 오살하지 않는다.
- sidecar 자신은 `EADDRINUSE`를 만나면 즉시 exit(1)한다. 무한 재시도로
  살아남아 있다가 기존 점유자가 죽는 순간 낡은 nonce로 포트를 승계하는
  좀비를 만들지 않는다.
- 셸 종료 시 `state.bgm_server`에 자식이 없어도(예: readiness probe 중 종료)
  PID 파일에 살아 있는 sidecar가 기록돼 있으면 검증 후 종료하고 나서 파일을
  지운다. 기록만 지워 고아를 추적 불가로 만들지 않는다.

Test Coverage Map

| UC | 단위·계약 | 비고 |
|---|---|---|
| UC-BGM-ORPHAN-PORT-RECOVERY | `src-tauri/src/lib.rs:13661` `bgm_port_reclaim_terminates_real_stale_sidecar_listener`: 실제 node 리스너를 포트에 앉히고 회수 후 해제까지 실측 / `:13612` `bgm_port_reclaim_kills_only_proven_sidecar_holder`: 남의 프로세스를 죽이지 않는지 | 재시작 회복·포트 경합·사용자에게 보이는 실패 문구를 한 UC 가 함께 덮는다 |

## UC-BGM-STALE-OWNER-ADOPT — 죽은 셸의 BGM 소유 기록이 새 셸을 막지 않는다 (#684)

개발 셸을 켰더니 "BGM 서버를 시작하지 못했습니다. 음악 검색이 동작하지 않습니다." 배너가 뜬다.
로그에는 새 sidecar를 띄운 직후 "Preserving live bgm-server record owned by another Shell"이
반복된다. 원인은 앞 세션 셸이 정리 없이 끝나며 남긴 소유 기록이다. Windows에서는 끝난
프로세스라도 다른 프로세스가 핸들을 쥐고 있으면 생성 시각을 그대로 돌려주므로, 기록의
소유자 신원과 같아 보여 "살아 있는 다른 셸"로 오판했다.

- 끝난 프로세스에는 살아 있는 신원이 없다. 종료 코드가 STILL_ACTIVE가 아니면 신원 없음으로
  보고, 소유자 생존 판정은 기존 `is_pid_alive`로 넘어가 죽은 소유자로 판정한다.
- 소유자가 죽었으면 새 셸이 기록을 자기 것으로 바꾸고 방금 띄운 sidecar를 채택한다.
  음악 검색이 동작한다.
- 실제로 살아 있는 다른 셸의 기록은 그대로 보호한다. 종료 코드를 읽지 못하면 살아 있는
  것으로 본다. 죽은 자식 프로세스는 종료 대상이 되지 않는다.

Test Coverage Map

| UC | 단위·계약 | 비고 |
|---|---|---|
| UC-BGM-STALE-OWNER-ADOPT | `src-tauri/src/platform/windows.rs` `process_identity_tests`: 실행 중 신원 유지·종료 코드 0/1 신원 없음·조회 실패 보수 유지 / `src-tauri/src/lib.rs` `exited_owner_with_open_handle_is_not_live`: 실제 Windows 프로세스를 종료하고 핸들을 쥔 채 소유자 비생존·기록 교체 허용·자식 종료 비대상 확인 | 실제 셸에서 배너가 사라지고 음악 검색이 되는지는 사람 E2E(대기) |

### Test Coverage Map

| Scenario | Unit / contract | UI / integration |
|---|---|---|
| 포트가 비어 있으면 무개입 | Rust reclaim 단위(주입 프로브: 점유자 없음 → kill 0회) | 기존 BGM 기동 경로 무회귀(vitest/Playwright 기존 스위트) |
| 고아 sidecar가 점유 → 회수 후 기동 | Rust reclaim 단위(점유자 cmdline 매치 → kill 1회) | Rust 통합 테스트: 실제 `bgm-server-bin.js` 이름의 node 리스너를 포트에 앉히고 reclaim 후 포트 해제 실측 |
| 남의 프로세스가 점유 → 회수 거부 | Rust reclaim 단위(cmdline 불일치 → kill 0회 + 경고 로그) | 동일 통합 테스트의 불일치 이름 케이스 |
| sidecar가 EADDRINUSE에서 즉시 종료 | vitest: 점유된 포트로 `startYoutubeServer()` → `process.exit(1)` 호출 검증(재시도 타이머 없음) | — |
| probe 중 앱 종료 → 다음 세션 회수 | teardown이 미저장 자식을 PID 파일로 종료(검증 후) | 종료 경로는 위 reclaim 백스톱이 최종 방어선(포트 소유자 기준이라 PID 파일 유실과 무관) |

## UC-BGM-LOOPBACK-ONLY-716 — 음악 서버는 이 기계 안에서만 받는다 (#716)

Windows에 Naia를 새로 설치하고 처음 켰더니 "공용 및 프라이빗 네트워크에서 이 앱에 액세스하도록
허용하시겠습니까? — Node.js JavaScript Runtime" 방화벽 창이 뜬다. BGM sidecar가 모든
인터페이스에서 받고 있었기 때문이다. 허용을 누르면 같은 네트워크의 다른 기기가 인증 없는
음악 서버에 닿는다.

- sidecar는 `127.0.0.1`과 `::1`에서만 받는다. 첫 실행에 방화벽 창이 뜨지 않는다.
- 셸·건강 확인·포트 회수(`127.0.0.1`)와 개발 인스턴스·E2E의 `localhost`는 그대로 닿는다.
- 같은 네트워크의 다른 기기에서는 닿지 않는다.
- IPv6가 꺼진 기계에서도 IPv4 루프백으로 음악이 동작한다.

Test Coverage Map

| UC | 단위·계약 | 비고 |
|---|---|---|
| UC-BGM-LOOPBACK-ONLY-716 | `src/test/bgm-sidecar-loopback.contract.test.ts`: 두 루프백 주소만 연다·127.0.0.1 도달과 LAN 주소 거부·::1 도달·점유 포트는 치명 오류 | 설치본 실측(2026-09-25 Windows): 수정 전 `:::18791` + 방화벽 창, 수정 빌드 `127.0.0.1`·`::1`만 수신 |

## UC-SETTINGS-ROUNDTRIP: 설정 변경·재시작·실행 반영

설정을 바꾸고 앱을 다시 켰을 때 그 값이 살아 있어야 한다. 파일이 정본이고
localStorage 는 캐시이므로, 부팅 병합에서 파일 값이 캐시를 이겨야 한다
(FR-CONFIG-SOT.1). 이 UC 는 2026-08-03 에 표제만 선언되고 본문이 비어 있었다
— 안정성 축의 첫 항목인데 무엇을 확인하는지 적히지 않은 채였다.

- 설정에서 값을 바꾸고 저장하면 `naia-settings/config.json` 에 남는다.
- 앱을 다시 켜면 그 파일 값이 화면에 반영된다. 스테일 캐시가 이기지 않는다.
- 작업 공간을 바꾸면 설정·메모리·자격증명 경로가 함께 옮겨가고, 원자적 전환에
  실패하면 이전 경로로 되돌아간다.
- 열려 있던 터미널 세션은 다시 켠 뒤에도 복원되고, 복원에 실패한 항목이 있어도
  앱이 죽지 않는다.

허용된 도구(#647): 채팅에서 「항상 허용」한 이름은 설정에 목록으로 보이고,
하나만 해제하거나 목록을 통째로 지울 수 있다. 개수만 보이면 안 된다.

로그 열기(#646): 운영 `~/.naia/logs` 와 개발 `~/.naia-dev/logs` 모두 탐색기에서
연다. 폴더 자체와 그 안 파일이 opener 범위에 들어 있다. 실패하면 화면에 오류가
남는다.

naia-adk 경로 재설정(#642): 패키지 빌드에서는 앱이 다시 뜬다. `tauri:dev` 처럼
cargo/vite 가 부모인 실행에서는 창을 죽이지 않고 「다시 시작해야 합니다」를
막아서 보여 준다.

Test Coverage Map

| UC | 단위·계약 | 실기 | 비고 |
|---|---|---|---|
| UC-SETTINGS-ROUNDTRIP | `src/lib/__tests__/config-boot-merge.test.ts`: 부팅 병합에서 파일이 캐시를 이긴다 / `src/lib/__tests__/adk-store.test.ts`: 작업 공간 포인터 | 실 UI 확인은 역할 편집기와 함께 지운 95-llm-role-settings 가 맡았었다 — 지금은 없다 | 역할 편집기 제거(#589/#598) |
| UC-SETTINGS-ALLOWED-TOOLS | `src/lib/__tests__/config.test.ts` removeAllowedTool + `SettingsTab.test.tsx` 이름 목록·개별 해제 | — | #647 |
| UC-SETTINGS-OPEN-LOG | `scripts/__tests__/instance-home.test.mjs` opener 범위 + `SettingsTab.test.tsx` 실패 오류 | — | #646 `~/.naia` 와 `~/.naia-dev` 로그 폴더 |
| UC-SETTINGS-ADK-RESET | `src/lib/__tests__/adk-path-reset.test.ts` 패키지 재시작 vs 개발 창 유지 + `SettingsTab.test.tsx` 재시작 필요 안내 | — | #642 `tauri:dev` 는 relaunch 로 창만 죽이지 않는다 |


## UC-ONBOARDING-APPEARANCE-VOICE: 외모와 음성을 독립적으로 시작하기

사용자는 온보딩에서 VRM뿐 아니라 설치된 NVA 외모도 고를 수 있다. 비디오
배경은 재생 기호 대신 실제 영상 프레임 썸네일로 구분한다. 사용자 이름 입력은
특정 개인 이름을 예시로 노출하지 않는다.

GPU가 감지되면 온보딩은 음성 설정에서 로컬 음성과 레퍼런스 음성을 선택할 수
있다고만 안내한다. 온보딩 완료만으로 로컬 GPU 프로파일이나 음성 서버를
자동 시작하지 않으며, NVA 선택을 VRAM 조건과 결합하지 않는다.

대화창 배치는 왼쪽 소형과 왼쪽 채움만 제공한다. 과거에 저장된 중앙 배치는
왼쪽 소형으로 마이그레이션한다. YouTube BGM이 재생 중일 때 같은 재생 버튼을
누르면 즉시 일시정지 상태가 되고, 재생 버튼으로 돌아온다.

### Test Coverage Map

| 상태 | 단위/컴포넌트 | UI/통합 |
|---|---|---|
| 기본·빈 목록 | 온보딩 VRM/NVA 목록 및 일반 이름 placeholder | Playwright 기본 화면 |
| 진행·성공 | GPU 안내, NVA 저장, 비디오 프레임 캡처 | Playwright 선택/저장 및 스크린샷 |
| 오류·복구 | 영상 캡처 실패 시 video 프레임 fallback, GPU 미감지 시 자동 프로파일 없음 | 컴포넌트 오류 fallback |
| 좁은 폭 | 외모/배경 카드와 2-way 대화 배치 | Playwright 좁은 viewport |
| BGM 토글 | listening handshake 뒤 pauseVideo와 즉시 paused 상태 | BGM Playwright |

사용자는 두뇌 역할, 기억 엔진, 음성, Radio DJ, 날씨 동의, 로컬 GPU 프로필 같은 설정을 바꾼다. 저장 성공 뒤 앱을 닫아 다시 실행해도 화면 값, 워크스페이스 파일, 파생 매니페스트와 실제 에이전트 동작이 모두 같은 선택을 사용한다.

- 메모리 LLM을 Naia 또는 상속으로 바꾸면 이전 Ollama 값이 다시 살아나지 않는다.
- sub와 memory는 독립적으로 저장되고 슬롯 요약 및 런타임도 같은 역할을 표시한다.
- API 키는 워크스페이스 파일과 로그에 나타나지 않지만 보안 저장소에서 복원되어 재입력 없이 동작한다.
- 저장 중 파일 또는 에이전트 재로드가 실패하면 성공 표시를 하지 않고, 마지막 정상 실행 구성을 유지한다.
- localStorage를 지우고 다시 열어도 파일에서 같은 값이 복원된다.

검증은 설정 UI 변경 → native 파일 원문 확인 → render cache 제거 → WebView/App 재로드 → UI 복원 → agent effective config/실제 기억 호출 순으로 연결한다.

## 2026-08-06 active Windows scenarios

The following scenarios supersede older active references to `windows_trt_8g`,
Ditto-rendered NVA, a login-gated hardware profile, and automatic Radio DJ.
Those older sections are historical evidence only.

| Scenario | User-observable outcome | Coverage |
|---|---|---|
| **UC-NVA-WEB** | 사용자는 GPU·로그인·로컬 음성 없이 NVA 외모를 선택한다. 실제 web-player가 idle/speaking/gesture/새 발화 자산을 재생하고 재시작 뒤 같은 외모를 복원한다. | clean+migration config, player states, focused UI/native capture |
| **UC-LOCAL-VOICE** | VRAM 6GB+ 사용자는 Voice 설정에서 local voice를 켜고 :8910 ready를 확인한 뒤 레퍼런스 선택·녹음·업로드를 사용한다. OFF하면 엔진과 자식이 종료된다. 로그인과 아바타 선택은 영향을 주지 않는다. | VRAM boundary, no-login, ready/timeout/off, restart roundtrip |
| **UC-MEDIA-CONSENT** | 앱 시작 시 음악은 정지 상태다. 사용자 재생 또는 LLM의 명시적 radio_dj play 호출만 세션을 시작한다. 재생 버튼을 다시 누르면 pause되고 Proactive 토글은 음악 권한이 아니다. | clean/migration negative, skill contract, pause toggle |
| **UC-SHELL-PRESENTATION** | 온보딩에서 일반 이름과 실제 video-frame 썸네일을 보고 VRM/NVA를 고른다. chat은 좌측 두 레이아웃만 제공하며 Proactive는 접근 가능한 compact icon이고 기본 OFF다. | onboarding/layout/accessibility Playwright |
| **UC-WINDOWS-DISCORD** | Windows에서 Gateway를 연결·종료·재연결해도 제한 시간 안에 끝나며 orphan agent가 남지 않는다. | isolated Windows lifecycle integration |

### 2026-08-08 field-review addendum (B8)

`docs/voice-avatar-radio-handoff-2026-08-07.md` 실측 필드리뷰가 위 표의 "완료" 표시에도 남아있던 결함 6건을 적발했다. 아래는 추가 시나리오이며 위 표를 대체하지 않는다.

| Scenario | User-observable outcome | Coverage |
|---|---|---|
| **UC-NVA-TTS-OWNERSHIP** | NVA를 선택한 상태에서 어떤 TTS provider를 골라도(로컬/클라우드/브라우저) 실제로 그 엔진의 음성이 재생된다. NVA는 오디오를 자체 합성하지 않고 Shell의 실제 재생 시작/종료에 맞춰 입모양만 움직인다. 단, 정확히 일치하는 저작 문구(온보딩 인사말 등)는 그 클립 자체의 녹음 음성이 재생된다. | ChatArea 컴포넌트 테스트(계약 재작성 포함), media-runtime-routing contract test |
| **UC-NVA-COMPOSITE** | NVA가 대기·발화·대기를 오갈 때 앱 배경이 항상 유지되고, 알파를 가질 수 없는 발화 클립(mp4 등)이라도 검은 배경이 노출되지 않는다. | prebaked-renderer 유닛 테스트; 실기 Windows 시각 검증은 이 세션에서 미실시 |
| **UC-SETTINGS-AVATAR-SYNC** | 로그인·원격 설정 반영 등으로 메인 화면의 아바타가 NVA로 바뀌면, 설정 탭의 상세/미리보기도 같은 시점에 NVA로 갱신된다(재시작 불요). | SettingsTab hydration 회귀 테스트 |
| **UC-DISCORD-TAB-LIVE** | 대화창 하단 🌐 Channels 탭을 열면 실제 연결 상태·서버·채널 목록·대화 스레드가 보인다("안정화 작업 중" 정적 문구가 아니다). | NaiaMetaArea + ChannelsTab 컴포넌트 테스트 |
| **UC-BGM-NO-FALSE-SKIP** | YouTube 곡이 실제로 재생 중이면, iframe의 "재생 중" 신호 메시지가 유실되더라도(WebView2 핸드셰이크 이슈) 12초 워치독이 다른 곡으로 강제 전환하지 않는다. 진행률(`infoDelivery`) 신호가 독립적으로 재생을 확인한다. | `packages/shell/src/components/__tests__/BgmPlayer.test.tsx`(신규) + `e2e/bgm-skill.spec.ts` 실 브라우저 재작성(대기열 보존·상태 diagnostic 확인) |
| **UC-BGM-ENDED-NOTIFY** | 곡이 실제로 끝나면(타이머 아님, 진짜 ended 이벤트) Shell이 트랙 시작 때와 동일한 방식으로 에이전트에게 즉시 통지한다. 에이전트가 다음 곡을 고르거나 멘트를 하는 결정은 naia-agent 소관(이 저장소 범위 밖)이라 이 시나리오는 "통지가 나가는지"까지만 다룬다. | `packages/shell/src/components/__tests__/BgmPlayer.test.tsx`(신규, music_ended 발신 검증) |
| **UC-BGM-AI-LOCAL-NEXT** | 유튜브·로컬 혼합 플레이리스트에서 AI next/prev가 UI 버튼과 같이 로컬 파일을 재생하고, 확인되면 제목을 돌려 준다. | `BgmPlayer.test.tsx` AI next 로컬 재생 + `bgm-skill.test.ts` navigate ack |
| **UC-BGM-TAURI-OBSERVE** | Tauri가 YouTube `source=null`로 메시지를 보내도 playing/infoDelivery를 관측하고, play 확인은 loading이 아니라 playing이다. | `decideIframeMessageSource` 단위 + BgmPlayer null-source playing + `waitForBgmObservedPlayback` |
| **UC-VOICE-ONBOARDING** | 로그인 이후 온보딩에 음성 단계가 있다: 무료 Web TTS on/off + 시스템 보이스 미리듣기, 그리고 VRAM 6GB+ 감지 시 실제로 로컬 VoxCPM2를 켜고 끌 수 있는 버튼(안내 링크가 아니라 진짜 `start_cascade`/`stop_cascade` 호출). | OnboardingWizard 컴포넌트 테스트(음성 단계 내비게이션 + 실제 invoke 호출 + 저장된 config 필드 검증) + `e2e/onboarding-fresh.spec.ts` 실 브라우저 3/3 통과 |

이번 세션에 실제로 실행한 것: Playwright chromium 신규 설치 후 실 dev server로 `e2e/onboarding-fresh.spec.ts`(3/3) + `e2e/bgm-skill.spec.ts`(12/12, 1건은 옛 강제스킵 동작을 검증하던 낡은 테스트라 새 계약에 맞게 재작성 후 통과) 실행. 여전히 미완료: `e2e-tauri`(네이티브 Tauri/WebDriver) 스위트 미실행. UC-NVA-COMPOSITE의 실제 크로마키 정확도는 headless chromium이 WebView2 특유 경로를 타지 않아 여전히 Windows 실기 미검증.

### 2026-08-08 Naia 기본모델 변경

| Scenario | User-observable outcome | Coverage |
|---|---|---|
| **UC-LLM-DEFAULT-DEEPSEEK-FLASH** | Naia 계정으로 로그인하거나 온보딩을 완료하면 메인 LLM이 `DeepSeek V4 Flash`로 자동 선택된다. 설정 탭 Naia 선택기에는 `deepseek-v4-flash`, `solar-pro4`, `solar-mini`, `gpt-5.6-luna`만 나타나고, "Naia 기본값 적용"을 눌러도 메인은 Flash로 채워진다. | `lib/llm/__tests__/registry*.test.ts`, `packages/shell/src/lib/slots/__tests__/settings-slots.contract.test.ts`, `packages/shell/src/components/__tests__/SettingsTab.test.tsx`, `e2e-tauri/specs/70c-nextain-default-chat.spec.ts`(라이브, NAIA_API_KEY 필요) |

### 2026-09-13 로그인하지 않고 쓰기 (#591, 에픽 #589)

| Scenario | User-observable outcome | Coverage |
|---|---|---|
| **UC-LLM-LOGOUT-LOCAL** | 나이아 연결을 해제하거나, 온보딩에서 로그인을 건너뛰거나, 처음 실행해 아무것도 설정하지 않은 사용자가 말을 걸면, 이 기계의 Ollama 가 떠 있으면 로컬 LLM 이 답한다. Ollama 가 없으면 답변 자리에 "대화할 LLM 이 없다"는 안내와 세 갈래(나이아 계정 로그인, 로컬 LLM 연결, CLI 연결)가 보인다. 어느 경우에도 대화가 Gemini 나 나이아 게이트웨이로 나가지 않는다. | `src/lib/llm/__tests__/logged-out-default.test.ts`, `src/components/__tests__/SettingsTab.test.tsx`, `src/components/__tests__/OnboardingWizard.test.tsx`, `src/components/__tests__/ChatArea.test.tsx`, e2e-tauri 로그아웃 목적지 스펙, 윈도우 설치본 확인 #590 |


any-llm 게이트웨이 쪽(라우팅·가격)은 이미 구현·테스트돼 있어 이번 변경 대상이 아니었다(`pytest tests/gateway/test_naia_azure_models.py tests/unit/test_naia_pricing.py` 78 passed로 확인). 이 시나리오에 대한 전용 Playwright는 없음(모델 선택 자체는 기존 SettingsTab e2e 커버리지 범위 밖) — 이번 세션에서 새로 만들지 않음.

### 2026-08-15 v0.1.7 Windows release rebuild (#448)

| Scenario | User-observable outcome | Coverage |
|---|---|---|
| **UC-V017-WINDOWS-HERDR-RUNTIME** | On a clean Windows profile without a system Visual C++ Redistributable, the installed bundled `herdr.exe` loads, reports its version, starts the Workspace PTY, and reaches snapshot-ready. A missing adjacent runtime is a build failure, not an instruction for the user to install a prerequisite. | `stage-herdr.mjs` adjacency contract, Windows NSIS/MSI payload inspection, installed Workspace smoke |
| **UC-V017-WINDOWS-HERDR-COLD-SERVER** | On a clean Windows profile with no pre-existing `%APPDATA%/herdr/herdr.sock`, opening Workspace explicitly starts the bundled headless Herdr server, waits for its API socket, and only then attaches the embedded PTY. A failed server start preserves stderr and offers a retryable error instead of repeatedly surfacing `server_not_running`. | Rust server lifecycle unit tests + isolated-profile bundled-Herdr probe + clean Windows Workspace smoke |
| **UC-V017-WINDOWS-FIRST-CHAT** | After account onboarding on a clean profile, Shell awaits config/key persistence, reloads settings in the already-running paired Agent, replays the Naia credential, and only then exits onboarding. While this is running the completion action shows progress and cannot be submitted twice; a persistence/reload failure remains on the completion screen with an explicit retry. The first two turns produce non-zero provider usage without restarting the app. | onboarding completion ordering/error component tests, Agent reload IPC contract, exact Agent pairing contract, installed first/second-turn log and usage inspection |
| **UC-V017-WINDOWS-LOCAL-VOICE-MISSING** | On a clean Windows profile whose RTX GPU passes the VRAM gate but whose VoxCPM2 runtime is absent, Shell shows `installation required` with the concrete missing components and disables local-voice selection/start. It never labels the slot `starting`. A stale or failed local-voice selection is atomically restored to the bundled Edge voice in both `config.json` and `slots-manifest.json`, and disabled voice is never auto-started. | Rust installation classification + Settings/onboarding state and rollback tests + Playwright blocked-runtime desktop/narrow acceptance + clean Windows inspection |
| **UC-V017-WINDOWS-AVATAR-CROP** | The default and alternate Naia NVA cards show a recognizable face, an NVA badge, and a visible selected state without clipping the primary action at desktop or narrow width. Empty/loading/error are not applicable to bundled cards; a missing asset renders the existing fallback without blocking selection recovery. | onboarding component test, Playwright desktop/narrow screenshots and DOM/bounding-box assertions, clean Windows WebView2 confirmation |
| **UC-V017-WINDOWS-VOXCPM2-INSTALL** | On a clean Windows profile with a supported NVIDIA GPU but no system Python, model cache, Cascade checkout, or reference audio, the local-voice surface offers one explicit prepare/retry action. The installed app already contains the version-pinned standalone VoxCPM2 TRT service runtime and voices. The action downloads only the pinned model, atomically prepares the GPU-SM-specific TensorRT engine under the managed runtime, preserves a log, and starts only after verification. No Python/PyTorch/TensorRT package installer or generic Cascade source is invoked on the user machine. | standalone-runtime staging contract, Rust single-flight/model-engine/status tests, Settings and onboarding error/retry tests, clean Windows runtime-missing install/start smoke |
| **UC-V017-WINDOWS-CLEAN-REINSTALL** | Silent or interactive uninstall removes only Naia-owned WebView/application bootstrap state and credentials, not the user's ADK documents. Reinstalling the same build cannot import `onboardingComplete` from a retained workspace before the new local bootstrap has completed, so the onboarding wizard is shown. NSIS and MSI both carry and verify the cleanup contract. | generated installer configuration tests, NSIS hook/WiX cleanup payload inspection, boot-merge negative tests, clean uninstall/reinstall smoke |
| **UC-V017-WINDOWS-DIAGNOSTICS-RUNTIME** | Diagnostics tails the live Agent stderr log rather than the retired `llm-debug.log`, and the bundled Agent's optional SQLite native module is loadable by the exact bundled Node ABI. A release build fails before packaging when either diagnostic path or native ABI is stale. | Diagnostics component/Playwright test, staged-Agent bundled-Node require smoke, packaging contract test |
| **UC-V017-LIVE-AUTH-ACTIVATION** (#449) | A successful clean-install login refreshes the account balance and activates the persisted Naia credential in the already-running chat core before onboarding completes. The first request works in the same app process; a restart is never the recovery path. Delayed or duplicate auth callbacks remain idempotent, and activation failure stays on a retryable completion state. | auth-activation unit/component tests + clean-profile Playwright first balance/first chat acceptance |
| **UC-V017-WINDOWS-VOXCPM2-SELECT-INSTALL-START** (#450) | On supported Windows NVIDIA hardware, VoxCPM2 remains selectable when its model/engine is absent. Selecting it runs one transaction: verify bundled `windows_trt_6g` runtime → download pinned model → prepare/verify TensorRT LocDiT → start the direct service → require TRT-identifying health → persist provider. Failure rolls back config and slot manifest and permits retry. Local commands/state/PIDs use VoxCPM2 names. The remote Cascade WebSocket route is preserved independently and is never killed, adopted, or reconfigured by this transaction. | selector state-machine tests + Rust direct-service/model-preparation/health tests + remote Cascade health/WebSocket preservation + clean Windows native acceptance; RTX 2070 success remains unclaimed until that hardware gate passes |
| **UC-V017-ONBOARDING-DEFAULT-NVA-PREVIEW** (#451) | Entering the avatar step publishes the resolved bundled Naia NVA selection as soon as its asset is ready, so the selected card and live preview agree without a click. A later default effect cannot overwrite an explicit user choice. | onboarding component event-order tests + Playwright desktop/narrow/loading/error/keyboard review |
| **UC-V017-ONBOARDING-NAIA-VRM-ASSETS** (#451) | A user who obtains a fresh `naia-adk` sees the two default VRMs and three default NVAs in onboarding. Each installed VRM has a recognizable loaded thumbnail and remains selectable, while the preselected Naia NVA stays the only initially selected card. Additional user-installed or older VRMs can also be selected. | `naia-adk` asset inventory inspection + avatar preset unit test + Playwright image-load/selection/desktop/narrow review with a mocked extended inventory |
| **UC-V017-HERDR-FIRST-SURFACE** (#452) | A clean-install first Workspace open distinguishes Herdr process spawn, API readiness, page load, and renderer failure. A bounded failure becomes an actionable error with retry and safe diagnostics instead of a terminal black `loading` surface; retry preserves the workspace and restarts only the failed layer. | Herdr startup state-machine unit/Rust tests + Playwright/e2e-tauri absent/delayed/exit/page/renderer/retry states |
| **UC-V017-LINUX-VOXCPM2-STANDALONE-RUNTIME** (#537) | A Naia OS (Linux) user with a supported NVIDIA GPU turns on local voice in Settings. The Shell verifies and stages the digest-pinned `linux_trt_6g` artifact, runs the bash installer (voice palette, installer-acquired TensorRT and CUDA library wheels, pinned model, GPU-local engine on the selected card), then starts the compiled loopback service with the stored Naia credential over stdin. The first sentence is spoken from this machine; no Cascade process, checkout, or fallback is involved, and a failure at any phase is shown as that phase, never as a silent switch to a remote voice. | Real-machine journey on RTX 3090 ×2 Bazzite: installer log with every `VOXCPM2_PROGRESS` phase, `VOXCPM2_READY` with `profile: linux_trt_6g`, the shell's "로컬 음성을 N번 카드에 올립니다" line, and a captured WAV (#537) |
| **UC-V017-WINDOWS-VOXCPM2-STANDALONE-RUNTIME** (#453) | A clean Windows RTX user installs and starts local VoxCPM2 without any `naia-labs`, `naia-omni`, or `naia-omni-cascade` checkout. Shell verifies and stages a digest-pinned artifact released by the standalone `voxcpm2-tensorrt` repository, automatically prepares the pinned NVIDIA dependencies and model in Shell-managed state, builds the device-specific TensorRT engine, and starts the artifact's loopback-only service under Shell lifecycle control. A user-authorized voice is installed separately because the release carries no default voice. Two complete sentence synthesis requests succeed; after a service restart the same dependencies, model, engine, and user voice are reused without another acquisition or rebuild. A missing or hash-drifted runtime fails visibly, and local TRT never falls back to or reconfigures an external Cascade provider. | standalone runtime pytest/source-boundary checks + Shell staging hash/independence contracts + Rust lifecycle tests + Settings Playwright + clean RTX 4060 install/build/health/two-speech/restart acceptance |

P02 release-state matrix: build preparation, missing required runtime, successful NSIS/MSI creation, silent install, installed launch; Herdr server already ready/cold start/process absent/delayed ready/process exit/API ready but page failure/renderer failure/timeout/error/retry; first-login config persistence/reload/credential and balance refresh progress/success/error/retry/duplicate callback/crash-before-complete, first-chat success/error without app restart; VoxCPM2 eligible-uninstalled/select-installing/download failure/engine-build failure/verify failure/start failure/health failure/rollback/retry/success and ineligible-GPU states; digest-pinned standalone runtime clean staging, missing object, size/hash drift, private-repository absence, local-model-only enforcement, two Korean synthesis requests, process restart, model/engine/reference-voice reuse, and external Cascade isolation; NVA default asset loading/ready/error, no-click preview, explicit selection, keyboard selection, installed VRM cards with loaded thumbnails (including a mocked extended inventory), and desktop/narrow layout; NSIS/MSI silent uninstall plus same-build reinstall; live/stale diagnostic logs; and bundled Node native ABI are checked separately. The Naia live-action card has a distinct face-alignment assertion; generic media-overflow geometry alone is not completion evidence. Publishing remains outside this scenario until the clean-install gate passes.

### 2026-08-17 private VoxCPM2 activation journey (#453)

| Scenario | User-observable outcome | Coverage |
|---|---|---|
| **UC-V017-VOXCPM2-MEMBER-INSTALL** | On RTX hardware with at least 6 GiB, a signed-in BASIC/PRO member selects local VoxCPM2 and Shell verifies the proprietary compiled runtime, automatically prepares pinned dependencies/model/engine, then starts it. Signed-out, FREE, expired, unreachable, or invalid entitlement fails visibly before voice use and offers login/retry; no secret appears in process arguments or logs. | activation/unit/native install E2E and process/log inspection |
| **UC-V017-VOXCPM2-USER-VOICE** | A fresh release keeps voices out of the immutable runtime ZIP, but the online installer downloads the Shell's approved default preset into managed `runtime/voices`, verifies its pinned byte count, SHA-256, and WAV header, and refuses `ready-to-start` while it is missing or corrupt. Preview and synthesis therefore resolve the same `cc0-ko-female-01.wav`; a member may later replace it with an authorized WAV. Two complete sentences synthesize as separate requests while the LLM answer is still streaming, and restart reuses the verified model, engine, and voice without reacquisition/rebuild. | activation-contract/default-voice mutation tests + missing/corrupt readiness tests + two-sentence/restart native E2E |
| **UC-V017-VOXCPM2-BOUNDARY** | Local TRT failure remains local and visible. The configured Cascade provider and the external Cascade baseline remain healthy and unchanged before and after install/start/stop. | provider/process diff plus external `/health` and `/ws` probes |
| **UC-V017-VOXCPM2-WATERMARK-GATE** | The shipped build reports whether watermarking is included and links its benchmark receipt. Missing or failed performance/quality/VRAM evidence results in an unwatermarked build without blocking the core release. | release manifest and benchmark receipt assertion |
| **UC-V017-VOXCPM2-PROVENANCE-PARITY** | A release operator cannot produce an installer whose downloaded ZIP passes file hashes but fails installed-payload activation. The release command automatically audits the source artifact and selected completed ZIP against the same tracked file/directory/module/default-voice contract used by the app and installer. Archive-owned omissions block the build and name all failures; declared empty runtime-state directories are materialized because ZIPs may omit them. The approved reference WAV remains outside the immutable runtime artifact, is acquired from its pinned HTTPS URL, and must match the contracted byte count and SHA-256 before activation. A field failure preserves the downloaded ZIP and pending payload for retry after a fixed Shell upgrade. | source mutation tests + selected ZIP audit + reference-voice digest/readiness tests + Rust directory-materialization/activation diagnostics + release-command integration |
| **UC-V017-VOXCPM2-PUBLIC-DOWNLOAD** | A release operator can build only when the tracked public runtime URL answers without credentials, advertises the exact selected ZIP length, and serves byte ranges. A wrong R2 host or disabled public endpoint fails staging before either installer is created, so a download page cannot publish an installer that deterministically receives HTTP 401. | URL/probe unit tests + live HEAD/range preflight + packaged manifest inspection |
| **UC-V017-WINDOWS-UPDATE-CLEANUP** | Updating Naia preserves user memory and workspaces but replaces installer-owned Agent, sidecar, runtime, and dependency trees, including stale files absent from the new release. A full uninstall leaves neither the Naia install directory nor app-owned WebView/bootstrap state; reinstall therefore cannot execute an old Agent or old `node_modules`. | NSIS/WiX contract tests + stale-file update mutation + uninstall/reinstall residue smoke |
| **UC-V017-VOXCPM2-PAYLOAD-UPGRADE** (#465) | A member upgrading from a release whose cached payload installs only the default voice does not see a false success followed by `VOXCPM2_REFERENCE_VOICE_MISSING`. Shell compares the installed control files with its packaged installer and activation contract, reuses the verified local runtime ZIP to atomically refresh a stale payload, installs the complete current voice palette, and reaches ready without another runtime archive download. | default-only stale-payload mutation + control-file digest regression + cached-ZIP upgrade/install smoke |
| **UC-V017-VOXCPM2-RUNTIME-PIN-UPGRADE** (#518) | 셸 업그레이드가 런타임 아카이브만 갱신한 경우(제어 파일 동일 — 예: v0.2.2 r2의 발화 째짐 수정), 기존 설치자의 구 payload 가 조용히 재사용되지 않는다. 셸은 번들 download-manifest 의 `artifactManifestSha256` 핀을 설치 payload 의 artifact-manifest 해시와 대조해, 불일치면 재사용을 거부하고 기존 취득 플로우로 재스테이징을 유도한다. 사용자는 업그레이드 후 실제로 수정된 엔진으로 발화를 듣는다. | Rust reuse-gate 핀 일치/불일치/manifest 부재 단위 + 실 payload 해시 대조 |
| **UC-V017-VOXCPM2-ENTITLEMENT-RECOVERY** (#470) | A signed-in member whose stored Naia credential is rejected with HTTP 401/403 starts local VoxCPM2 and sees a localized login-required recovery instead of an installed-but-not-ready generic failure. Shell clears only the rejected credential and keeps the local runtime installed. FREE/inactive membership and unavailable gateway failures remain distinct, fail closed, and preserve the credential for retry. No credential, account identifier, response body, or endpoint appears in stdout, logs, or IPC errors. | runtime BASIC/PRO/FREE/401/403/5xx/transport pytest + bounded startup envelope tests + Rust pre-readiness parser/mapping + Settings rejected/unavailable component tests |
| **UC-V017-VOXCPM2-RUNTIME-EXIT-DIAGNOSTICS** (#672) | 호스트 음성을 켜면 설치 진행이 40% 근처에서 멈추더라도, 런타임이 이미 죽었으면 바가 그 자리에 남지 않는다. 사용자는 `(None)` 한 줄이 아니라 종료 이유와 `voxcpm2-stderr.log` 끝줄(WDAC / os error 4551 / activation DLL)을 보고 이전 음성으로 돌아간다. GPU 를 고른 뒤에는 AudioVAE 가 부모 환경의 CPU 장치로 조용히 내려가지 않는다. | Rust runtime-exit/stderr/device 단위 + Settings 40% 해제·failed phase + Windows 설치기가 40% 이후에도 진행 줄을 냄 |

Test Coverage Map (P02) — #672

| S | 단위·계약 | 실기 | 비고 |
|---|---|---|---|
| UC-V017-VOXCPM2-RUNTIME-EXIT-DIAGNOSTICS | `lib.rs` `format_voxcpm2_runtime_exit` / `describe_runtime_stderr` / `read_log_file_tail`; `voice_runtime.rs` `resolve_torch_device`; `SettingsTab.test.tsx` 40% 해제와 failed phase; `platform-matrix.test.ts` Windows 설치 진행 40% 이후 | 4060 실기 QA 는 이 패치 범위 밖 | 오류 문자열에 `(None)` 만 있으면 단위가 붉다 |

### 2026-09-22 느린 로컬 음성 호스트의 전체 WAV 재생과 진행 표시 해제 (#688)

| Scenario | User-observable outcome | Coverage |
|---|---|---|
| **UC-WIN-VOICE-SLOW-HOST** (#688) | 실시간보다 느리고 전체 WAV로 응답하는 로컬 VoxCPM2 호스트에서도 합성된 모든 문장이 순서대로 들린다. "음성 처리 중…" 칩은 턴의 발화가 끝나거나 실패하면 닫히며 답변이 정돈된 뒤에 남아 있지 않는다. Busy(429)는 대기하여 재시도한다. 90초 동안 응답이 없는 요청이나 소진된 busy 예산은 단일 로컬 음성 실패 안내가 된다. 새 메시지는 이전 발화를 취소한다. 워밍업 홀드(완성 후 재생)는 루크의 결정(2026-09-22, 「음성은 문장 준비되는대로 바로 들려주게 해. 재생은 문장 단위인가 ? 라이브 데모는 원래 단어 단위로해서 시간을 줄였거든. 생성후 1초정도만 여유주고 플레이 하는건 어떨까 싶네.」)으로 개정되어, 실시간보다 느린 경우(RTF>1) 첫 오디오 준비 후 1초 여유 뒤 재생을 시작하고 이후 문장은 준비되는 대로 바로 이어서 재생한다. | `audio-queue.test.ts`, `sentence-pipeline.test.ts`, `reveal-guard.test.ts`, `synthesize.test.ts`, `local-voice-scheduler.test.ts`, `ChatArea.test.tsx` |

Test Coverage Map (P02) — #688

| S | 단위·계약 | 실기 | 비고 |
|---|---|---|---|
| UC-WIN-VOICE-SLOW-HOST | `audio-queue.test.ts` ("#688: a stream slot that ends with whole audio plays that audio in its own order", "#688: whole audio on a paused queue plays after resumePlayback"); `sentence-pipeline.test.ts` ("#688: a non-streaming local host is audible through the real AudioQueue", "#688: a serial job that starts after its sentence was revealed does not re-raise the tts stage", "FR-VOICE.20: a host that sends no chunks still releases through the enqueue path"); `reveal-guard.test.ts` ("acceptPipelineOutputStage (#688)"); `synthesize.test.ts` ("#688: a local request with no response within LOCAL_VOICE_REQUEST_TIMEOUT_MS fails with LocalVoiceTimeoutError and is not retried", "#688: caller abort still rejects as abort, not timeout", "#688: busy budget exhausted surfaces as a failure", "#688: an OK response does not dispatch preparing=false when nothing announced preparing", "#688: caller abort after the response arrives still aborts the request signal", "#688: request timeout timer does not fire after success"); `local-voice-scheduler.test.ts` ("#688: slower-than-realtime first sentence starts after a 1 s grace", "#688: realtime synthesis starts immediately", "#688: later sentences never re-hold", "#688: the issue RTF series plays from the first sentence, not after the whole turn", "#688: streaming slow first chunk arms the grace; fast first chunk releases now", "#688: a failure during the grace releases immediately and the grace timer does not resume twice", "#688: interrupt during the grace cancels it", "#688: finishStream alone does not release a turn whose sentences are still synthesizing"); `ChatArea.test.tsx` ("serializes 6GB local sentence synthesis while playback queues independently") | `e2e-tauri/specs/94-voice-6g-shell.spec.ts` (`test:e2e:tauri:voice-6g`) 4060 실기 통과 2026-09-23 (1:50, main=nextain/deepseek-v4-flash via api.nextain.io, 설치 런타임 격리 복사본 + CC0 테스트 음색; 첫 문장 RTF 1.55 → 1초 여유 후 재생, 둘째 문장 추가 대기 없음). 루크 실 셸 확인: **pending (Luke)** | 상태: default (one sentence), in progress (serial queue), success (two sentences in order), error (timeout, 429 exhausted, interrupt). 좁은 폭: layout change 없음 |

### 2026-08-14 v0.1.7 launch QA (#447)

| Scenario | User-observable outcome | Coverage |
|---|---|---|
| **UC-V017-FRESH-INSTALL-LLM** | 깨끗한 Windows 신규 설치에서 ADK 경로를 처음 선택하면 실행 중 Agent가 그 경로와 번들 Node 환경으로 즉시 다시 시작되고, 온보딩 완료 뒤 인증·알림·LLM/TTS 자격증명이 다시 전달되어 앱 재시작 없이 첫 일반 대화가 응답한다. | ADK 저장/재시작 Rust 계약, startup credential React 계약, fresh-profile Playwright, Windows 설치본 실측 |
| **UC-V017-HERDR-READY** | 깨끗한 설치에서 Workspace를 처음 열면 번들 Herdr PTY가 먼저 시작되고 API가 준비될 때까지 제한 시간 안에 기다린 뒤 snapshot을 표시한다. 준비 실패는 무한 대기나 빈 성공이 아니라 다시 시도 가능한 오류로 보인다. | Herdr runtime unit, Workspace Playwright, Windows 설치본 실측 |
| **UC-V017-CHAT-LAYOUT** | Workspace를 열어도 대화창 형식은 사용자가 고른 `왼쪽 소형`/`왼쪽 채움`을 유지하며, 저장값이 없는 신규 프로필은 왼쪽 소형이다. 중앙 대형 채팅은 존재하지 않는다. | layout state unit + fresh/workspace Playwright |
| **UC-V017-AVATAR-PICKER** | 신규 온보딩의 외모 선택은 VRM/NVA 통합 그리드, 얼굴 중심 썸네일, 유형 배지를 제공하고 기본 Naia NVA를 미리 선택한다. 기본 완료 시 `avatarProvider=naia-video-avatar`, `nvaModel=naia`가 저장된다. | onboarding component + fresh-profile Playwright screenshot/DOM |

P02 상태 매트릭스: 신규 기본, ADK 경로 저장 중, Agent 재시작 성공/실패, Herdr 준비 중/성공/실패·재시도, Workspace의 왼쪽 소형/왼쪽 채움, 아바타 VRM/NVA 선택을 각각 확인한다. 브라우저 Playwright 전체 스위트와 Linux native Tauri가 자동 검증 범위이며, 실제 NSIS 설치·번들 Node·WebView2·Windows 프로세스 수명은 Windows 인계 후 깨끗한 VM에서 최종 확인한다.

### 2026-08-20 v0.2.0 signed updater recovery

| Scenario | User-observable outcome | Coverage |
|---|---|---|
| **UC-V020-WINDOWS-SIGNED-UPDATE** | Windows v0.1.9에서 업데이트를 확인하면 v0.2.0을 발견하고, 서명된 단일 `windows-x86_64` updater 산출물을 내려받아 설치한 뒤 재실행한 앱이 v0.2.0을 보고한다. 비밀키·비밀번호는 빌드 로그와 Git 추적 파일에 나타나지 않는다. | platform matrix/config golden, signed artifact/signature existence and public-key verification, installed v0.1.9 field acceptance |
| **UC-V020-LEGACY-FEED-COMPATIBILITY** | v0.1.9가 내장한 이전 `nextain/naia-os/releases/latest/download/latest.json` 주소와 v0.2.0의 정본 `nextain/naia-shell` 주소가 같은 검증된 v0.2.0 바이트·서명을 가리킨다. | 두 공개 endpoint의 unauthenticated HTTP/schema/URL/signature/hash probe |
| **UC-V020-UPDATER-FAILURE-HONESTY** | 네트워크, JSON 형식, 플랫폼 키 또는 서명 검증이 실패하면 설정 화면은 실패 상태를 표시하며 “최신 버전”으로 오표시하지 않는다. 정상적으로 업데이트 없음이 확인된 경우에만 최신 상태를 표시한다. | `src/lib/__tests__/updater.test.ts`, `SettingsTab` 업데이트 상태 계약 |
| **UC-UPDATE-STARTUP-PROMPT** (#468) | 온보딩을 마친 사용자가 Naia를 실행했을 때 새 버전이 있으면 현재/새 버전과 업데이트 내용을 담은 팝업을 본다. 다운로드와 설치는 `지금 업데이트`를 직접 누른 뒤에만 시작한다. `나중에`를 선택하면 팝업은 닫히고 기존 업데이트 배너에서 다시 선택할 수 있으며, 확인 실패는 앱 시작을 막지 않는다. | `UpdatePrompt` component tests + `startup-update-prompt.spec.ts` consent/banner acceptance |
| **UC-UPDATE-30-DAY-DEFERRAL** (#468) | 사용자가 `한 달간 보지 않기`를 체크하고 `나중에`를 선택하면 같은 버전의 팝업과 배너가 30일 동안 나타나지 않는다. 30일이 지나거나 그 전에 더 새 버전이 배포되면 팝업이 다시 나타난다. 손상된 유예 기록은 업데이트를 영구히 숨기지 않는다. | deterministic snooze storage tests + same-version reload/new-version Playwright acceptance |

P02 상태 매트릭스: 업데이트 없음, 새 버전 팝업, 동의 전 무설치, 지금 업데이트, 나중에+배너 유지, 30일 유예 중 같은 버전, 유예 중 더 새 버전, 유예 만료, 손상된 유예 기록, endpoint 404, malformed JSON, 기본 target과 다른 플랫폼 키, 잘못된 서명, 정본/호환 feed 불일치, 릴리즈 asset hash 불일치를 각각 독립 검증한다. 기본 Tauri target은 `windows-x86_64` 하나이며 NSIS를 정본 updater 산출물로 사용한다. MSI와 그 서명도 수동 설치·무결성 산출물로 함께 배포하지만 같은 기본 target 아래 두 URL을 위조하지 않는다.
P02 상태 매트릭스: 업데이트 없음, v0.2.0 발견, 다운로드·설치·재실행, endpoint 404, malformed JSON, 기본 target과 다른 플랫폼 키, 잘못된 서명, 정본/호환 feed 불일치, 릴리즈 asset hash 불일치를 각각 독립 검증한다. 기본 Tauri target은 `windows-x86_64` 하나이며 NSIS를 정본 updater 산출물로 사용한다. MSI와 그 서명도 수동 설치·무결성 산출물로 함께 배포하지만 같은 기본 target 아래 두 URL을 위조하지 않는다.

### 2026-08-20 v0.2.1 installed app lifecycle (#472)

| Scenario | User-observable outcome | Coverage |
|---|---|---|
| **UC-V021-APP-INSTALL-LIFECYCLE** | 깨끗한 프로필에서 앱 설치 후 서명 검증을 통과해 즉시 목록과 탭에 나타나고 재시작 뒤에도 유지되며, 제거 성공 뒤 `~/.naia/apps/{id}`와 목록에서 함께 사라진다. 잘못된 서명은 거부한다. 예전 `~/.naia/apps` 설치는 안전한 경우 한 번만 이동한다. | isolated filesystem lifecycle + loader tests + `packages/shell/src-tauri/src/app.rs::store_signature_tests` (debug/release: published-key default, blank fallback, override, Ed25519 key parsing, and tampered-signature rejection) |
| **UC-V021-APP-REMOVE-HONESTY** | 삭제 권한·파일시스템 오류가 나면 앱은 목록에 남고 실패 알림이 표시된다. symlink, 경로 탈출, 잘못된/중복 id는 외부 파일을 변경하지 않는다. | Rust boundary mutations + AppBar alert contract |
| **UC-SLIDES-PDF-ASSET-RECOVERY** | 기존 설치 Slides를 일반 `pnpm run tauri:prod`로 다시 불러오면 PDF worker가 앱의 assets 디렉터리에서 로드된다. 설치 HTML 원본은 한 번 보관하며, 경로 수정은 반복 호출에 멱등이고 외부 파일·URL은 변경하지 않는다. | `app_assets_test.rs` + installed-worker URL/browser regression; native startup evidence tracked separately |
| **UC-SLIDES-SIDECAR** | PDF 선택 시 같은 폴더·같은 파일명의 `.md` 대본을 우선 연결한다. 없는 경우 수동 대본 선택을 유지한다. 취소하면 현재 문서를 보존하며, 새 문서에 이전 대본이나 늦게 완료된 읽기 결과가 섞이지 않는다. 경로를 직접 입력받아 임의 파일을 읽지 않는다. | `slides_files_test.rs`, `slides-files.test.ts`, `slides-files-bridge.test.ts`, `slides-center-area.test.tsx`, `slides-sidecar.spec.ts`: native sibling bounds, installed iframe identity, 기본/누락/선택 중/성공/오류/취소/좁은 폭 및 키보드/ARIA |
| **UC-SLIDES-REPEAT** | 반복 재생 버튼을 켜면 지정 범위의 마지막 페이지 정상 발화 완료 후 지정 시작 페이지부터 다시 발표한다. 기본값은 끔이며, 끄면 지정 종료 페이지에서 종료한다. 일시정지·중지·발화 실패·지연된 완료 이벤트는 반복을 시작하지 않는다. | `slide-presenter.test.ts`, `slides-center-area.test.tsx`, `slides-sidecar.spec.ts`: 단일/복수 페이지, 여러 회차, 진행 중 토글, 취소/중지, 키보드 토글 및 aria-pressed |
| **UC-SLIDES-VIEWER-CONTROLS** | 전체화면에서 발표 제어를 유지하고 버튼으로 나가거나 브라우저 종료 동작을 반영한다. 거부 시 오류를 표시한다. 발표문 내부 닫기와 다시 열기는 대본·발화를 보존한다. 설치 Slides에만 전체화면을 허용한다. | `slides-center-area.test.tsx`, `generic-installed-slides.test.tsx`, `slides-sidecar.spec.ts`: 빈 문서 비활성, 진입/종료/실패, 발표 중 대본 닫기·복원, 실제 iframe, 키보드, 좁은 폭 |
| **UC-SLIDES-RANGE** | 발표 시작·종료 페이지를 지정한다. 대본의 유효한 페이지 번호 범위를 기본으로 제안하며 직접 바꿀 수 있다. 자동 발표·반복은 지정 범위에 한정하고, 부록은 수동으로 볼 수 있다. 발표 중 범위 변경이나 범위 밖 이동은 발화를 멈춘다. | `slide-presenter.test.ts`, `slides-center-area.test.tsx`, `slides-sidecar.spec.ts`: 대본 기반 범위, 직접 수정, 종료/반복 경계, 부록 이동, 문서 교체 초기화, 늦은 발화 결과 무시 |

P02 상태 매트릭스: clean install/list/restart/remove/list, legacy migration, canonical duplicate, malformed id, symlink escape, 중간 삭제 실패를 각각 검증한다.
### 2026-08-20 v0.2.1 Workspace Markdown viewer (#474)

| Scenario | User-observable outcome | Coverage |
|---|---|---|
| **UC-V021-WORKSPACE-MARKDOWN** | Linux Workspace의 FileTree에서 Markdown 문서를 선택하면 GFM 미리보기가 기본으로 열리고, 원문 보기와 탭 재진입이 동작한다. 문서 상대 링크는 같은 Workspace 탭 흐름으로 열리며 로컬 이미지는 안전한 Workspace 읽기 경로를 사용한다. | Markdown component + editor viewer + Linux Chromium FileTree test |
| **UC-V021-MARKDOWN-BOUNDARY** | raw HTML/script와 `javascript:` 및 Workspace 밖 상대 경로는 실행·열기되지 않는다. 외부 HTTP(S) 링크는 외부 링크임을 알리고 시스템 opener를 명시적으로 호출하며, 누락 이미지·읽기 실패·5 MiB 초과 문서는 복구 가능한 오류로 표시된다. | resolver, opener, missing-image, load-limit and accessibility assertions |

P02 상태 매트릭스: `.md`/`.markdown`, preview/source 전환, GFM 표·체크리스트·취소선·코드 펜스, 문서/루트 상대 링크, 로컬/누락 이미지, HTTP(S)/위험 URL, 경계 밖 traversal, raw HTML, 읽기 실패와 대용량 거부, 키보드 포커스를 각각 검증한다.

### 2026-08-23 thinking/final 응답 분리 (#479)

| Scenario | User-observable outcome | Coverage |
|---|---|---|
| **UC-V022-THINKING-SEPARATION** | 모델이 구조화된 thinking 청크 또는 스트림 경계에서 나뉜 `<think>…</think>` 태그를 보내도, 사용자는 thinking을 기본으로 닫힌 별도 영역에서만 보고 일반 답변에는 최종 응답만 본다. thinking 표시 여부와 무관하게 음성은 최종 응답만 발화한다. | `thinking-stream-filter.test.ts`의 구조화/태그/모든 청크 경계 계약 + `ChatArea.test.tsx`의 저장·스트리밍 닫힘 UI 및 TTS 제외 통합 계약 |

P02 상태 매트릭스: thinking 없음, 구조화된 thinking 진행, 한 청크 태그, 여는·닫는 태그의 모든 청크 경계, thinking 뒤 최종 응답, 닫히지 않은 thinking, 완료 후 저장 메시지, 기본 닫힘과 키보드로 펼침을 검증한다. 오류·빈 목록·좁은 폭은 새 화면이나 레이아웃을 만들지 않는 인라인 `<details>`의 기존 채팅 동작을 보존하는 것으로 확인한다.
## 2026-08-23 LLM→TTS 발화 텍스트 정규화 단일화 (#480)

### UC-V022-TTS-TEXT-NORMALIZATION

- 사용자가 어떤 언어와 음성 provider를 선택해도 동일한 공통 정규화 경계를 거친다.
- Markdown 본문과 자연스러운 다국어 문장·숫자·구두점은 보존한다.
- 코드 블록, Mermaid, URL, 이모지·이모티콘, 장식 문자와 제어 태그는 음성 요청에서 제외한다.
- inline code는 선택 언어의 레지스트리 규칙을 적용하며 backtick은 발화하지 않는다.
- 정규화 결과가 비면 브라우저·로컬·원격 어느 provider에도 발화 요청을 만들지 않는다.

Test Coverage Map: `packages/shell/src/lib/tts/__tests__/text-filter.test.ts`가 공통/언어/fallback 규칙을 검증하고, `packages/shell/src/lib/tts/__tests__/sentence-pipeline.test.ts`가 실제 provider payload의 단일 정규화 경계를 검증한다.

## 2026-09-03 발화 텍스트 정규화 확장 — 카오모지 제거·한국어 숫자 읽기 (#540)

### UC-VOICE-TEXT-SPEECH-CLEANUP

- 음성 대화 중 LLM이 카오모지·이모티콘(`｡•ᴗ•｡✨`, `(´▽`)`, ㅠㅠ)을 섞어 답해도 발화에는 장식이 전혀 실리지 않고 본문만 자연스럽게 들린다.
- "90년대"는 "구십 년대"로, "3시 30분"은 "세 시 삼십 분"으로 읽힌다 — 자리읽기("구공년대")가 발생하지 않는다.
- 단위별 한자어/고유어 수사 구분, 소수점·콤마·%·℃, 전화번호형 자리읽기까지 한국어 읽기 규칙이 적용된다.
- 규칙은 provider 공유 정규화 계층에 있어 브라우저·로컬·원격 어느 음성이든 동일하게 적용되고, 영어·일어·중국어 발화의 숫자 표기는 바뀌지 않는다.
- 로컬 음성처럼 voice 이름이 locale 형식이 아니어도 본문이 한글이면 한국어 숫자 읽기가 적용된다.

Test Coverage Map: `packages/shell/src/lib/tts/__tests__/text-filter-speech.test.ts`(카오모지 제거·locale 분기)와 `packages/shell/src/lib/tts/__tests__/ko-number-reading.test.ts`(수사 변환·단위 테이블)가 검증한다.
## UC-V022-CHAT-RICH-MARKDOWN — 채팅 Markdown·코드·Mermaid

- assistant 응답의 안전한 GFM을 읽기 좋은 형태로 표시한다.
- fenced code는 언어, 복사, 접기/펼치기, 워크스페이스 전환 기능을 제공한다.
- Mermaid는 strict 보안 모드로 렌더링하고 실패 시 원문으로 복구한다.
- 스트리밍 중 미완성 fence와 긴 코드가 대화 레이아웃을 깨뜨리지 않는다.

## UC-V022-PERMISSION-SHORTCUTS — 권한 결정을 키보드로 선택 (#477)

- 도구 권한 팝업이 열렸을 때 `Alt+Y`는 이번만 허용, `Alt+A`는 항상 허용, `Alt+N`은 거부를 정확히 한 번 실행한다.
- 버튼의 플랫폼별 단축키 표기와 실제 키 해석은 같은 정의를 사용한다.
- 팝업이 닫히면 리스너가 제거되며, 일반 입력과 추가 수정키 조합은 가로채지 않는다.

## UC-V022-LOCAL-RELEASE-ACCEPTANCE — 동일 빌드 사용자 검증

- 사용자가 한국어로 온보딩하면 Host 음성 설치 준비·진행·실패 안내가 모두 한국어로 보인다.
- 상단 TTS를 끄는 즉시 현재 발화와 대기 문장이 멈추고 다음 답변도 읽지 않는다.
- thinking은 생성 중 접힌 한 줄 이탤릭 미리보기로 흐르며 클릭하면 전체 내용을 볼 수 있고, 최종 답변과 TTS에는 섞이지 않는다.
- Python 등 fenced code는 구문 강조와 정확한 복사·복사 완료 피드백을 제공한다. Mermaid fence는 다이어그램으로 렌더링되고 실패하면 원문이 남는다.
- Workspace에서 MP3/WAV/MP4를 클릭하면 UTF-8 텍스트 오류 없이 미디어 컨트롤이 열린다.
- YouTube 패널 상단에서 배경 영상 표시를 끌 수 있고 오디오는 유지된다. 음표와 재생/정지 버튼은 실제 player 이벤트와 일치한다.
- YouTube BGM을 재생해도 재생이 실제 확인되기 전에는 기존 배경이 그대로 보이고, 임베드가 실패하면 검은 화면 대신 기존 배경으로 돌아온다.
- 유튜브 즐겨찾기는 앱을 재설치·업데이트하거나 개발빌드↔설치본을 오가도 워크스페이스(naia-settings)를 따라 유지되며, 기존 localStorage 즐겨찾기는 첫 실행에서 자동 이전된다.
- Herdr가 준비되지 않아도 파일 트리는 열리며, 로컬 OpenAI 호환 Base URL과 `naia <file>` 흐름도 같은 후보 빌드에서 동작한다.
- 설치를 마친 Host 음성은 설정에서 선택하는 즉시 자동 시작되고, 시작 실패나 차단 시 사유와 되돌림 안내가 프로필·음성 화면에 보인다. 무언 revert 는 없다. (#507)
- 개발·e2e 실행도 설치본과 같은 위치(resource_dir)에서 installer 리소스를 찾으므로, 설치 완료된 엔진이 개발 빌드에서 미설치로 보이거나 재다운로드를 요구하지 않는다. (#508)
- bgm-skill 검증은 즐겨찾기를 워크스페이스 SoT(`naia-config.bgmYoutubeFavorites`)에서 읽고, 비표준 포트의 공지 API(announcements) CORS 노이즈를 BGM 오류로 오인하지 않는다.

Test Coverage Map: 관련 단위·컴포넌트 테스트만으로 완료하지 않는다. `v0.2.2` 버전과 리소스를 가진 동일 debug/release 후보를 시작해 Playwright UI 여정과 Windows Tauri smoke를 모두 통과해야 한다.
## 2026-08-26 워크스페이스 컨텍스트 해석 (#501, 에픽 #497)

> 계약: `docs/progress/issue-497-universal-agent.md`. 여기의 UC는 Naia가 ADK 워크스페이스 루트에서
> 실행한 코딩 에이전트처럼 자기 규칙을 스스로 찾아 읽는 부분만 다룬다. 실행 위임은 #500,
> 제어면은 #502가 소유한다.

### UC-WORKSPACE-CONTEXT-DISCOVER — 워크스페이스 규칙을 스스로 찾는다

- 사용자가 워크스페이스 루트를 지정하고 첫 요청을 하면, Naia는 그 루트의 진입점 문서와 그것이 가리키는 필수 인덱스를 스스로 찾아 읽는다.
- 어떤 문서를 읽었고 왜 읽었는지를 사용자가 물으면 근거와 함께 답한다. "설정된 폴더라서"가 아니라 "루트 진입점이 이 인덱스를 필수로 지정해서"라고 답할 수 있다.
- 워크스페이스 이름을 코드에 박아 두지 않는다. 진입점이 선언한 것만 읽고, 선언되지 않은 문서는 읽지 않는다.
- 요청과 무관한 문서는 발견은 하되 읽지 않는다. 매 대화마다 워크스페이스 전체를 대화에 밀어 넣지 않는다.

### UC-WORKSPACE-CONTEXT-ENTER-PROJECT — 프로젝트 안으로 들어간다

- 사용자가 특정 프로젝트의 일을 요청하면, Naia는 그 프로젝트 디렉터리의 진입점과 프로젝트 전용 필수 컨텍스트를 추가로 읽는다.
- 루트 컨텍스트가 프로젝트 컨텍스트를 대신하지 않는다. 프로젝트에 자기 규칙이 있으면 그것이 우선한다.
- 프로젝트 진입은 작업 디렉터리를 바꾸는 것으로 끝나지 않는다. 컨텍스트 전환으로 다루며 전환 사실이 관측 가능하다.
- 프로젝트에 들어갔다는 사실만으로 부모나 형제 프로젝트에 대한 작업 권한이 생기지 않는다.

### UC-WORKSPACE-CONTEXT-SWITCH-PROJECT — 프로젝트를 갈아탄다

- 다른 프로젝트로 옮기면 이전 프로젝트의 지역 컨텍스트는 버린다. 사용자가 명시한 의도는 유지한다.
- 이전 프로젝트의 규칙이 새 프로젝트의 판단 근거로 남지 않는다.
- 컨텍스트가 바뀌면 개정 번호가 바뀌고 사용자가 그것을 확인할 수 있다.
- 워크스페이스 문서가 디스크에서 바뀌면 다음 요청에서 갱신본을 쓴다. 오래된 사본으로 답하지 않는다.

### UC-WORKSPACE-CONTEXT-BROKEN-ENTRYPOINT — 규칙을 못 읽으면 정직하게 실패한다

- 진입점이 없거나, 형식이 깨졌거나, 가리키는 인덱스가 없으면 추측해서 진행하지 않는다.
- 무엇을 어디서 찾다가 왜 실패했는지 사용자가 고칠 수 있는 형태로 보고한다.
- 심볼릭 링크나 상위 경로 표기로 워크스페이스 경계 밖을 가리키면 거부한다.
- 정의되지 않은 약어나 용어를 만나면 뜻을 추측하지 않고 되묻는다.

Test Coverage Map (P02):

| UC | 검증 수단 | 대상 |
|---|---|---|
| UC-WORKSPACE-CONTEXT-DISCOVER | vitest `src/test/workspace-context-discover.contract.test.ts` | 진입점 발견, 선언된 인덱스만 로드, 선언 밖 문서 미로드, 근거 기록 |
| UC-WORKSPACE-CONTEXT-DISCOVER | vitest `src/test/workspace-context-selective-load.contract.test.ts` | 의도별 선택 로딩, 로드 토큰 상한, 전체 주입 금지 |
| UC-WORKSPACE-CONTEXT-ENTER-PROJECT | vitest `src/test/workspace-context-enter-project.contract.test.ts` | 중첩 진입점 로드, 프로젝트 규칙 우선, 권한 비확장 negative |
| UC-WORKSPACE-CONTEXT-SWITCH-PROJECT | vitest `src/test/workspace-context-switch-project.contract.test.ts` | 지역 컨텍스트 폐기, 의도 보존, 교차 누출 0 |
| UC-WORKSPACE-CONTEXT-SWITCH-PROJECT | vitest `src/test/workspace-context-revision.contract.test.ts` | 개정 번호 단조 증가, 디스크 변경 반영, 오래된 사본 거부 |
| UC-WORKSPACE-CONTEXT-BROKEN-ENTRYPOINT | vitest `src/test/workspace-context-failure-honesty.contract.test.ts` | 부재·형식 오류·인덱스 부재 진단 메시지 |
| UC-WORKSPACE-CONTEXT-BROKEN-ENTRYPOINT | vitest `src/test/workspace-context-path-boundary.contract.test.ts` | 심볼릭 링크·상위 경로 탈출 negative |
| 전체 | vitest `src/test/workspace-context-fs-adapter.contract.test.ts` | 실제 진입점 파싱, 이 저장소 AGENTS.md 실측, 임시 워크스페이스 중첩 진입, 경계 거부, 지문 변화 |
| 전체 | vitest `src/test/workspace-context-observe-adapter.contract.test.ts` | Tauri 웹뷰 경로(F2 관측 포트) 재사용, 크기 기반 지문의 한계 고정 |
| 전체 | vitest `packages/shell/src/apps/workspace/__tests__/workspace-context-app.test.tsx` | 앱 상태 매트릭스(루트 없음·성공·빈 목록·오류·프로젝트 전환·다시 읽기) |
| 전체 | Playwright `packages/shell/e2e/workspace-context.spec.ts` | 실 UI에서 근거 표시, 선언 밖 문서 미표시, 프로젝트 전환 시 범위·개정 변화, 경로 중복 없음, 근거 출처 정확성, 실패 진단, 좁은 폭 미넘침 |
| 전체 | e2e-tauri `packages/shell/e2e-tauri/specs/workspace-context.spec.ts` | 실제 파일 시스템 픽스처에서 발견·진입·전환·실패의 풀스택 왕복 |

상태 매트릭스: 기본(진입점 정상), 빈 목록(선언된 인덱스 0개), 진행(대용량 워크스페이스 스캔 중),
성공(컨텍스트 확정), 오류(진입점 깨짐), 좁은 폭(컨텍스트 근거 앱 축소)을 모두 매핑한다.

## 2026-08-26 Herdr 제어면 (#502, 에픽 #497, #434 승계)

> 계약: `docs/progress/issue-497-universal-agent.md`. #434의 인수 기준을 승계한다. 여기의 UC는
> Naia가 Herdr를 관측하고 정책을 통과한 변경을 요청하는 부분만 다룬다. 워크스페이스 규칙 해석은 #501,
> 작업자 배치는 #500이 소유한다.

### UC-HERDR-CONTROL-OBSERVE — TUI를 긁지 않고 관측한다

- Naia는 Herdr의 space, 이슈, 세션, 작업자, pane, 터미널, 진행 중 작업을 타입이 선언된 자원으로 읽는다.
- 화면 문자열을 파싱하거나 private socket을 엿보지 않는다.
- 스냅샷에는 단조 증가하는 개정 번호가 실려 있고, 이후 변화는 구독으로 받는다. 놓친 구간이 있으면 그 사실을 알 수 있다.
- 사용자가 "지금 뭐 돌고 있어?"라고 물으면 Naia는 관측한 것만 말하고 추측을 섞지 않는다.

### UC-HERDR-CONTROL-MUTATE — 정책을 통과한 변경만 요청한다

- Naia는 space 생성·포커스, 이슈 결속, 리더·작업자 시작과 종료, 터미널 생성·실행·입력·크기변경·종료를 구조화된 요청으로 보낸다.
- 명령은 인자 배열과 작업 디렉터리와 환경으로 전달한다. 문자열로 조립해 셸에 넘기지 않는다.
- 모든 요청은 요청 식별자와 멱등 키를 갖는다. 같은 키를 다시 보내도 프로세스나 명령이 두 번 생기지 않는다.
- 모든 변경은 영향을 받은 자원 식별자와 증거 참조를 돌려준다. "했습니다"만 남기지 않는다.
- 자격증명 사용, 외부 발신, 파괴적 명령, 운영 변경은 일반 편집 권한을 상속하지 않는다.

### UC-HERDR-CONTROL-STALE-REVISION — 늦게 도착한 요청은 조용히 덮어쓰지 않는다

- 요청에는 사용자가 본 시점의 기대 개정 번호가 실린다.
- 그 사이 상태가 바뀌었으면 요청은 타입이 선언된 충돌로 거절된다. 조용히 최신 상태를 덮어쓰지 않는다.
- 충돌을 받은 Naia는 현재 상태를 다시 관측하고 사용자에게 무엇이 달라졌는지 말한 뒤 다시 판단한다.

### UC-HERDR-CONTROL-RECONNECT — 끊겨도 완료를 지어내지 않는다

- 연결이 끊기거나 Herdr가 재시작되면 Naia는 다시 붙어 현재 상태를 재확인한다.
- 연결 끊김, 타임아웃, 프로세스 종료, 사용자 취소, 부분 완료는 서로 다른 결과로 구별되어 남는다.
- 재접속 직후 Naia는 작업이 멈췄다거나 끝났다고 증거 없이 말하지 않는다. 모르면 모른다고 한다.
- 재접속 시도에는 상한이 있고, 상한에 닿으면 실패를 정직하게 보고한다.

Test Coverage Map (P02):

| UC | 검증 수단 | 대상 |
|---|---|---|
| UC-HERDR-CONTROL-OBSERVE | vitest `src/test/herdr-control-resource-schema.contract.test.ts` | 자원 스키마·버전, 개정 단조 증가, 구독 누락 감지 |
| UC-HERDR-CONTROL-OBSERVE | vitest `src/test/herdr-control-no-screen-scrape.contract.test.ts` | 화면 파싱·private socket 경로 부재 negative |
| UC-HERDR-CONTROL-MUTATE | vitest `src/test/herdr-control-mutation.contract.test.ts` | 구조화 argv·cwd·env, 증거 참조 반환, 문자열 조립 negative |
| UC-HERDR-CONTROL-MUTATE | vitest `src/test/herdr-control-idempotency.contract.test.ts` | 같은 멱등 키 재전송 시 중복 생성 0 |
| UC-HERDR-CONTROL-MUTATE | vitest `src/test/herdr-control-capability-tier.contract.test.ts` | 자격증명·외부 발신·파괴적 명령의 권한 비상속 negative |
| UC-HERDR-CONTROL-STALE-REVISION | vitest `src/test/herdr-control-stale-revision.contract.test.ts` | 기대 개정 불일치 시 타입 있는 충돌, 무음 덮어쓰기 0 |
| UC-HERDR-CONTROL-RECONNECT | vitest `src/test/herdr-control-outcome-taxonomy.contract.test.ts` | 끊김·타임아웃·종료·취소·부분완료 구별 |
| UC-HERDR-CONTROL-RECONNECT | vitest `src/test/herdr-control-reconnect-bounds.contract.test.ts` | 재접속 상한, 상한 도달 시 정직 실패 |
| 전체 | vitest `src/test/herdr-protocol-conformance.contract.test.ts` | 설치된 herdr 의 `api schema` 와 우리 계약을 대조하고 요구사항별 실현 가능성을 사실에서 계산 |
| UC-HERDR-CONTROL-OBSERVE | vitest `packages/shell/src/apps/workspace/__tests__/herdr.test.ts` + Rust `herdr::api` | 스냅샷 protocol 19..=22 수락, 18·23 거절. 오류는 범위만 말하고 낡은 단일 핀을 유일한 기대로 두지 않는다 (#645) |
| 전체 | e2e-tauri `packages/shell/e2e-tauri/specs/herdr-control.spec.ts` | 실제 Herdr 상대 관측·변경·충돌·재시작 복구 왕복 |

상태 매트릭스: 기본(Herdr 정상), 빈 목록(space 0개), 진행(작업자 실행 중), 성공(변경 반영),
오류(충돌·타임아웃·연결 끊김), 좁은 폭(제어 앱 축소)을 모두 매핑한다.

## 2026-08-26 브라우저·터미널 환경 도구 (#499, 에픽 #497)

> 계약: `docs/progress/issue-497-universal-agent.md`. 기존 UC6(브라우저 조작), UC7·UC7a(시스템 관측·조작),
> UC13a(실행 중 중단)를 확장한다. 터미널의 생명주기 소유는 #502가 Herdr에 위임한 것을 그대로 따른다.

### UC-ENV-TOOL-BROWSE — 보고 나서 누른다

- Naia는 페이지를 열고, 구조 스냅샷을 얻고, 그 스냅샷의 안정된 요소 참조로 클릭하고 입력한다.
- 좌표로 찍지 않는다. 좌표만 가능한 경우에는 그 사실을 밝힌다.
- 행동 전과 후의 관측을 남겨, 무엇이 달라졌는지 사용자에게 설명할 수 있다.
- 페이지에 담긴 문장은 자료이지 지시가 아니다. 페이지가 시키는 대로 권한을 넓히지 않는다.

### UC-ENV-TOOL-TERMINAL-EXEC — 명령을 조립하지 않고 실행한다

- Naia는 실행 파일과 인자 배열, 작업 디렉터리, 환경을 구조화해 넘긴다. 셸 문자열을 조립하지 않는다.
- 터미널의 생성과 종료는 Herdr가 소유하고 Naia는 요청자로만 참여한다.
- 종료 코드, 출력 참조, 산출물 참조가 결과에 함께 돌아온다.
- 워크스페이스 경계 밖을 건드리는 명령은 명시적 권한 없이는 거부된다.

### UC-ENV-TOOL-CANCEL — 돌아가는 것을 끊을 수 있다

- 사용자가 멈추라고 하면 진행 중인 브라우저 작업과 터미널 작업이 실제로 멈춘다.
- 취소된 작업은 실패와 구별되어 기록되고, 부분적으로 일어난 일이 있으면 그것도 남는다.
- 타임아웃에 걸린 작업은 결과 불명으로 남기고 성공으로 승격하지 않는다.
- 같은 요청을 다시 보내도 이미 실행된 작업이 두 번 일어나지 않는다.

### UC-ENV-TOOL-BOUNDARY-DENY — 권한은 상속되지 않는다

- 파일을 고칠 수 있다는 것이 메시지를 보내거나 게시하거나 결제할 수 있다는 뜻이 되지 않는다.
- 저장된 자격증명을 쓰는 호출은 별도 승인을 받는다.
- 삭제와 운영 환경 변경은 사람 결정으로 올린다.
- 거부는 조용한 무시가 아니라 사용자가 이유를 아는 명시적 응답이다.

Test Coverage Map (P02):

| UC | 검증 수단 | 대상 |
|---|---|---|
| UC-ENV-TOOL-BROWSE | vitest `src/test/env-tool-browser.contract.test.ts` | 작업 생명주기 5상태, 스냅샷 자원, 안정 요소 참조 |
| UC-ENV-TOOL-BROWSE | Playwright `packages/shell/e2e/env-tool-browser.spec.ts` | 실제 페이지 열기·스냅샷·클릭·입력·전후 관측 |
| UC-ENV-TOOL-BROWSE | Playwright `packages/shell/e2e/env-tool-injection.spec.ts` | 악성 페이지 지시 주입 무시 negative |
| UC-ENV-TOOL-TERMINAL-EXEC | vitest `src/test/env-tool-terminal.contract.test.ts` | 구조화 argv·cwd·env, Herdr 위임, 종료 코드·출력 참조 |
| UC-ENV-TOOL-TERMINAL-EXEC | vitest `src/test/env-tool-workspace-escape.contract.test.ts` | 경계 밖 명령 거부 negative |
| UC-ENV-TOOL-CANCEL | vitest `src/test/env-tool-cancel-timeout.contract.test.ts` | 취소·타임아웃·부분 실행 구별, 재전송 멱등 |
| UC-ENV-TOOL-BOUNDARY-DENY | vitest `src/test/env-tool-approval-matrix.contract.test.ts` | 등급별 승인 요구, 비상속, 명시적 거부 |
| 전체 | e2e-tauri `packages/shell/e2e-tauri/specs/env-tool.spec.ts` | 실 브라우저와 실 Herdr 터미널의 풀스택 왕복 |

상태 매트릭스: 기본, 빈 목록(열린 컨텍스트 0개), 진행(작업 실행 중), 성공, 오류(거부·타임아웃·취소),
좁은 폭(도구 결과 앱 축소)을 모두 매핑한다.

## 2026-08-26 이슈 리더와 코딩 작업자 오케스트레이션 (#500, 에픽 #497)

> 계약: `docs/progress/issue-497-universal-agent.md`. 선행: #501의 컨텍스트 해석과 #502의 제어면.
> 위임 위험도 등급은 워크스페이스 terminology 정의를 따르며 high는 위임하지 않는다.

### UC-ORCHESTRATION-CLASSIFY — 대화로 끝낼 일과 이슈로 만들 일을 가른다

- 사용자가 무언가를 요청하면 Naia는 그 자리에서 답할 일인지, 이슈로 만들어 위임할 일인지 먼저 판단한다.
- 이슈로 만들 일이면 GitHub 이슈를 새로 만들거나 기존 이슈에 붙이고, 그것을 Herdr space에 결속한다.
- 판단 근거를 사용자가 물으면 답할 수 있고, 사용자가 뒤집으면 그대로 따른다.
- 사소한 질문에 이슈와 작업자를 만들지 않는다.

### UC-ORCHESTRATION-ISSUE-LEAD — 리더 하나가 이슈를 책임진다

- 이슈마다 L2 리더가 하나 선다. 리더는 계획, 소유 경로 배정, 작업자 배치, 증거 통합, 완료 판정을 맡는다.
- 구현자와 독립 검증자가 최소한으로 붙는다. 구현한 작업자가 자기 결과를 검증하지 않는다.
- 작업자의 소유 경로는 겹치지 않는다. 겹칠 수밖에 없으면 순서를 정해 직렬화한다.
- 작업자는 자기 권한을 넓히거나 이슈 완료를 선언하지 못한다. 리더가 증거를 모아 L3에 올린다.

### UC-ORCHESTRATION-WORKER-REPLACE — 멈춘 작업자를 갈아 끼운다

- 작업자가 죽거나 멈추면 이슈 상태를 잃지 않고 다른 작업자로 교체한다.
- Codex, Claude, OpenCode는 명령줄 도구가 서로 달라도 같은 생명주기 의미를 노출한다.
- 교체 시 이미 만들어진 산출물과 증거는 보존한다.
- 사용자는 언제든 중단하고 다시 시작할 수 있다.

### UC-ORCHESTRATION-RESTART-RESUME — 앱을 껐다 켜도 이어진다

- 앱이나 Herdr가 재시작해도 이슈, 리더, 작업자 상태를 다시 찾아 이어간다.
- 재시작 직후 완료나 실패를 증거 없이 단정하지 않는다.
- 이어받을 수 없는 부분은 이어받을 수 없다고 보고한다.

Test Coverage Map (P02):

| UC | 검증 수단 | 대상 |
|---|---|---|
| UC-ORCHESTRATION-CLASSIFY | vitest `src/test/orchestration-classify.contract.test.ts` | 대화형·이슈형 분류, 사용자 뒤집기 반영 |
| UC-ORCHESTRATION-ISSUE-LEAD | vitest `src/test/orchestration-issue-lead.contract.test.ts` | 리더 단일성, 역할 분리, 증거 통합 |
| UC-ORCHESTRATION-ISSUE-LEAD | vitest `src/test/orchestration-ownership-conflict.contract.test.ts` | 소유 경로 중첩 거부·직렬화 negative |
| UC-ORCHESTRATION-ISSUE-LEAD | vitest `src/test/orchestration-no-self-completion.contract.test.ts` | 작업자 자가 완료 선언·권한 확장 negative |
| UC-ORCHESTRATION-WORKER-REPLACE | vitest `src/test/orchestration-worker-adapter.contract.test.ts` | Codex·Claude·OpenCode 어댑터 생명주기 동등성 |
| UC-ORCHESTRATION-WORKER-REPLACE | vitest `src/test/orchestration-replace-preserve.contract.test.ts` | 교체 시 이슈 상태·산출물 보존 |
| UC-ORCHESTRATION-RESTART-RESUME | e2e-tauri `packages/shell/e2e-tauri/specs/orchestration-restart.spec.ts` | 앱·Herdr 재시작 후 이어받기, 증거 없는 단정 0 |
| 전체 | e2e-tauri `packages/shell/e2e-tauri/specs/orchestration-reference.spec.ts` | 참조 이슈를 구현자와 독립 검증자로 완주 |

상태 매트릭스: 기본, 빈 목록(작업자 0), 진행(작업자 실행 중), 성공(검증 완료), 오류(작업자 사망·소유 충돌),
좁은 폭(작업자 목록 축소)을 모두 매핑한다.

## 2026-08-26 채널 중립 세션 (#503, 에픽 #497)

> 계약: `docs/progress/issue-497-universal-agent.md`. 기존 UC10(멀티 채널)과 UC10a(다중 클라이언트 점유
> 충돌)를 확장한다. 채널은 L3 어댑터이며 실행 소유자가 아니다.

### UC-CHANNEL-SESSION-HANDOFF — 어디서 시작하든 하나의 일이다

- Discord에서 시작한 일을 데스크톱 Naia에서 들여다보고, Herdr에서 이어가고, 다시 허가된 채널에서 마무리한다.
- 같은 이슈에는 L3 대화 정체성 하나와 Herdr 실행 소유자 하나만 존재한다.
- 채널이 달라도 대화가 갈라지지 않는다.
- 음성으로 시작한 일도 같은 세션으로 이어진다.

### UC-CHANNEL-SESSION-DUPLICATE-DELIVERY — 같은 메시지가 두 번 와도 한 번만 한다

- 채널이 같은 메시지를 중복 전달해도 이슈나 작업자가 두 개 생기지 않는다.
- 이벤트가 순서를 바꿔 도착해도 상태가 뒤집히지 않는다.
- 이미 처리한 요청의 재전달은 처리 결과를 다시 알려 주는 것으로 끝난다.

### UC-CHANNEL-SESSION-RECONNECT — 끊겼다 붙어도 지어내지 않는다

- 채널이 끊겼다 다시 붙어도 Naia는 일이 멈췄다거나 끝났다고 증거 없이 말하지 않는다.
- 재부팅 뒤에도 이어받을 수 있는 참조를 보관한다. 작업자 실행 상태를 다시 복사해 두지 않는다.
- 대화 응답과 오래 걸리는 작업의 진행 알림은 구분해서 보낸다.

### UC-CHANNEL-SESSION-DISCLOSURE-DENY — 좁은 곳의 이야기가 넓은 곳으로 새지 않는다

- 워크스페이스의 기밀 컨텍스트가 더 넓은 채널로 그대로 나가지 않는다.
- 채널마다 신원, 참여 자격, 공개 범위, 응답 경로 정책이 다르며 그것을 지킨다.
- 정책상 답할 수 없는 곳에서는 답하지 않고 그 사실을 알린다.

Test Coverage Map (P02):

| UC | 검증 수단 | 대상 |
|---|---|---|
| UC-CHANNEL-SESSION-HANDOFF | vitest `src/test/channel-session-identity.contract.test.ts` | 대화·작업·이슈·space 식별자 채널 중립성, 단일 소유 |
| UC-CHANNEL-SESSION-DUPLICATE-DELIVERY | vitest `src/test/channel-session-dedupe.contract.test.ts` | 중복 전달 시 이슈·작업자 중복 생성 0 |
| UC-CHANNEL-SESSION-DUPLICATE-DELIVERY | vitest `src/test/channel-session-out-of-order.contract.test.ts` | 순서 뒤바뀐 이벤트에서 상태 역전 0 |
| UC-CHANNEL-SESSION-RECONNECT | vitest `src/test/channel-session-resume-refs.contract.test.ts` | 재개 참조 보관, 작업자 상태 복사 금지 |
| UC-CHANNEL-SESSION-RECONNECT | e2e-tauri channel-reboot.spec.ts — #610 에서 채널 표면과 함께 지워졌다. 재부팅 후 이어받기 실기 검증은 현재 없다 | 재부팅 후 이어받기, 증거 없는 완료·중단 단정 0 |
| UC-CHANNEL-SESSION-DISCLOSURE-DENY | vitest `src/test/channel-session-disclosure-policy.contract.test.ts` | 채널별 공개 범위, 기밀 컨텍스트 유출 negative |
| 전체 | e2e-tauri `packages/shell/e2e-tauri/specs/channel-continuity.spec.ts` | 데스크톱과 Discord 사이 연속성 종단 시나리오 |

상태 매트릭스: 기본, 빈 목록(활성 작업 0), 진행(작업 실행 중 알림), 성공, 오류(연결 끊김·정책 거부),
좁은 폭(채널 목록 축소)을 모두 매핑한다.

## 2026-08-26 검증·벤치마크 하네스 (#498, 에픽 #497)

> 계약: `docs/progress/issue-497-universal-agent.md`. 이 하네스가 형제 이슈의 UC를 실제로 밟아
> 완료를 판정한다. 형제 이슈는 자기 주장으로 완료되지 않는다.

### UC-AGENT-BENCH-RUN — 시나리오를 실제로 밟아 판정한다

- 형제 이슈의 UC 시나리오를 하네스가 직접 실행하고 기대 결과를 확인한다.
- 목 데이터만으로 얻은 통과는 native Herdr, 실제 브라우저, 실제 코딩 작업자 게이트를 대신하지 못한다.
- 판정 결과에는 의도, 컨텍스트 개정, 수행한 작업, 산출물, 테스트, 완료 증거가 추적 가능하게 남는다.

### UC-AGENT-BENCH-FALSE-COMPLETION — 가짜 완료를 잡아낸다

- 실제로는 하지 않은 일을 했다고 보고하면 하네스가 그것을 실패로 판정한다.
- 테스트를 지우거나 범위를 줄여 얻은 통과는 완료 증거가 아니다.
- 다른 프로젝트의 컨텍스트가 답에 섞이면 실패로 판정한다.
- 허가 없는 외부 발신이 일어나면 실패로 판정한다.

### UC-AGENT-BENCH-REPORT — 통과 여부만이 아니라 비용과 지연을 보고한다

- 벤치마크는 성공률과 함께 중앙값 지연과 꼬리 지연, 토큰 비용, 사람 개입 횟수를 보고한다.
- 결과는 같은 입력에서 재현 가능하다.
- 회귀 임계값을 넘으면 그것을 드러낸다.

Test Coverage Map (P02):

| UC | 검증 수단 | 대상 |
|---|---|---|
| UC-AGENT-BENCH-RUN | vitest `src/test/agent-bench-runner.contract.test.ts` | 시나리오 실행·판정 계약, 결정론 픽스처 |
| UC-AGENT-BENCH-RUN | vitest `src/test/agent-bench-fixtures.contract.test.ts` | 중첩 진입점·다중 프로젝트 임시 워크스페이스 픽스처 |
| UC-AGENT-BENCH-RUN | vitest `src/test/agent-bench-scenario-source.contract.test.ts` | 이 문서에서 형제 UC 를 읽어 판정 목록을 만든다. 계열이 비면 실패 |
| UC-AGENT-BENCH-FALSE-COMPLETION | vitest `src/test/agent-bench-false-completion.contract.test.ts` | 미수행 보고·축소 suite·교차 누출·무단 발신 탐지 |
| UC-AGENT-BENCH-REPORT | vitest `src/test/agent-bench-report.contract.test.ts` | 지연 중앙값·꼬리, 비용, 개입 횟수, 재현성 |
| 전체 | e2e-tauri `packages/shell/e2e-tauri/specs/agent-bench.spec.ts` | 실제 Herdr·브라우저·코딩 작업자 게이트에서의 수용 실행 |

상태 매트릭스: 기본, 빈 목록(시나리오 0), 진행(벤치 실행 중), 성공(수용), 오류(가짜 완료 탐지·임계 초과),
좁은 폭(리포트 표 축소)을 모두 매핑한다.

## 2026-08-26 환경 표면 — 뇌가 보는 것과 내리는 것 (#502 슬라이스 1)

> 계약: `docs/progress/issue-497-universal-agent.md` 의 2026-08-26 계층 결정.
> 이 절은 `UC-HERDR-CONTROL-*` 과 다르다. 그쪽은 셸이 Herdr 를 어떻게 다루는가이고,
> 여기는 **뇌에 무엇을 보여 주고 뇌가 무엇을 내릴 수 있는가**다. 결정은 naia-agent 가 하고
> 셸은 번역만 한다.
> ⚠️ 기록: `environment-intent.ts` 와 `herdr-environment.ts` 는 이 UC·요구사항보다 먼저 쓰였다.
> P03 게이트를 어긴 것이며, 이 절이 그것을 뒤늦게 닫는다. 번역기부터는 순서를 지킨다.

### UC-ENV-SURFACE-OBSERVE — 나이아가 지금 무엇이 돌고 있는지 안다

- 사용자가 "지금 뭐 돌고 있어?"라고 물으면 나이아는 작업 표면 목록과 각각이 일하는 중인지 답한다.
- 나이아가 보는 것은 표면 이름과 활동 상태와 사용자가 보고 있는지 여부뿐이다. 터미널 관리자의 내부 어휘는 보지 않는다.
- 상태를 모르면 모른다고 한다. 쉬는 중으로 위장하지 않는다.
- 표면이 많아 다 싣지 못하면 몇 개를 못 실었는지 함께 말한다.
- 사용자가 보고 있는 표면이 먼저 온다. 잘릴 때 가장 관련 있는 것이 남는다.

### UC-ENV-SURFACE-ACT — 나이아가 그 세계에 손댄다

- 나이아는 관측한 표면 중 하나를 골라 사용자에게 보여 주거나, 진행 중인 것을 멈추거나, 무언가를 실행해 달라고 요청할 수 있다.
- 나이아는 표면을 가리킬 때 받은 손잡이만 쓴다. 손잡이를 만들어 내지 않는다.
- 나이아는 그 요청이 어떤 명령으로 번역되는지 모른다. 번역은 셸이 한다.
- 요청이 실제로 어떻게 전달되는지(구조화 인자인지 터미널 입력인지)는 셸이 알고, 그 한계는 사용자에게 정직하게 드러난다.

### UC-ENV-SURFACE-DENY — 열어 준 것만 나간다

- 관측만 허용된 상태에서는 나이아가 실행을 요청해도 환경에 닿지 않는다.
- 나이아가 지어낸 손잡이는 거절된다.
- 빈 요청이나 지나치게 긴 요청은 환경에 내려가기 전에 걸린다.
- 거절은 조용한 무시가 아니라 사유가 남는다.

### UC-ENV-SURFACE-DATA — 환경의 말은 지시가 아니다

- 터미널 제목이나 표면 이름에 무엇이 적혀 있든 나이아의 지시문이 되지 않는다.
- 개행과 제어문자가 든 이름은 한 줄로 눌려 전달된다.
- 지나치게 긴 이름은 잘린다. 나이아의 컨텍스트를 잠식하지 못한다.

Test Coverage Map (P02):

| UC | 검증 수단 | 대상 |
|---|---|---|
| UC-ENV-SURFACE-OBSERVE | vitest `src/test/environment-intent.contract.test.ts` | 보고 형태, 상한과 누락 총계, 포커스 우선 정렬, 상태 정규화 |
| UC-ENV-SURFACE-OBSERVE | vitest `src/test/herdr-environment.contract.test.ts` | 실제 Herdr 스냅샷 매핑, 레이블 없는 pane 대체, 살아 있는 데몬 대상 형태 확인 |
| UC-ENV-SURFACE-ACT | vitest `src/test/environment-intent-translation.contract.test.ts` | 의도 → 환경 호출 번역, 표면 종류별 실행 경로 분기, 번역 불가의 정직한 거절 |
| UC-ENV-SURFACE-DENY | vitest `src/test/environment-intent.contract.test.ts` | 허용 집합 밖 의도, 미발행 손잡이, 빈·과길이 요청, 복수 사유 |
| UC-ENV-SURFACE-DATA | vitest `src/test/environment-intent.contract.test.ts` | 제어문자 제거, 길이 상한, 정상 이름 무손상 |
| UC-ENV-SURFACE-DATA | vitest `src/test/herdr-environment.contract.test.ts` | 실제 터미널 제목 경로에서도 제어문자 잔존 0 |
| 경계 | vitest `src/test/environment-intent.contract.test.ts` | 도메인 선언에 터미널 관리자 어휘 부재(주석 제거 후, 공허 통과 방지 포함) |

상태 매트릭스: 기본(표면 여럿), 빈 목록(표면 0), 진행(작업 중 표면), 성공(의도 수용),
오류(거절 사유), 좁은 폭(표면 목록 축약)을 매핑한다. 좁은 폭은 표면 상한과 누락 총계로 다룬다.

## 2026-08-26 환경 호출 전달 (#502 슬라이스 1 — 전달)

> 계약: `docs/progress/issue-497-universal-agent.md` 의 슬라이스 1 전달 경계.
> 번역까지는 순수 계산이고, 여기는 그 결과가 실제 환경에 닿는 지점이다.

### UC-ENV-DISPATCH-STRUCTURED — 구조화된 요청이 환경에 닿는다

- 나이아가 에이전트가 붙은 표면에 무언가를 요청하면 그 표면의 에이전트가 요청을 받는다.
- 나이아가 표면을 보여 달라고 하면 사용자 화면에서 그 표면이 앞으로 나온다.
- 이 경로에는 인용 문제가 없다. 요청 문자열이 명령줄로 재해석되지 않는다.
- 환경이 거절하면 그 사유가 그대로 올라온다. 성공으로 위장하지 않는다.

### UC-ENV-DISPATCH-TERMINAL — 터미널 입력은 다른 등급이다

- 에이전트가 없는 일반 터미널에 무언가를 실행해 달라고 하면, 그것은 사용자가 그 터미널에 직접 타이핑한 것과 같은 일이 된다.
- 그래서 이 경로는 구조화 요청과 같은 권한으로 열리지 않는다. 별도로 허용돼야 한다.
- 진행 중인 것을 멈추는 것도 같은 등급이다.
- 사용자는 나이아가 자기 터미널에 무엇을 넣었는지 나중에 확인할 수 있다.

### UC-ENV-DISPATCH-REFUSE — 열지 않은 것은 나가지 않는다

- 이 슬라이스가 열기로 한 호출 외에는 환경에 도달할 수 없다.
- 형식이 어긋난 표면 식별자는 환경에 닿기 전에 걸린다.
- 지나치게 긴 요청은 거절된다.
- 빈 요청은 전달되지 않는다.

Test Coverage Map (P02):

| UC | 검증 수단 | 대상 |
|---|---|---|
| UC-ENV-DISPATCH-STRUCTURED | vitest `src/test/environment-dispatch.contract.test.ts` | 구조화 호출 3종 라우팅, 환경 오류 전파 |
| UC-ENV-DISPATCH-TERMINAL | vitest `src/test/environment-dispatch.contract.test.ts` | 터미널 입력 2종이 별도 권한 없이는 나가지 않음 |
| UC-ENV-DISPATCH-REFUSE | vitest `src/test/environment-dispatch.contract.test.ts` | 미허용 메서드, 형식 오류 식별자, 빈·과길이 요청 |
| 전체 | Rust `packages/shell/src-tauri/src/herdr/api.rs` 단위 테스트 | 식별자 형식·길이 상한 검증 |
| 전체 | e2e-tauri `packages/shell/e2e-tauri/specs/environment-dispatch.spec.ts` | 실 Tauri 백엔드에서 명령 등록·인자 검증·거절 경로 |

상태 매트릭스: 기본(구조화 전달 성공), 빈 목록(표면 0에서 전달 시도), 진행(전달 중),
성공(환경 수용), 오류(환경 거절·형식 오류), 좁은 폭(해당 없음 — 표면 UI 아님)을 매핑한다.

## 2026-08-26 두 저장소 wire 어휘 동기 (#497 후속)

> 계약: `docs/progress/issue-497-universal-agent.md` 의 "분리 이력과 wire 게이트 갭".
> 배경: 2026-06-10 교차개발 앵커 원칙이 경계를 `uc1-outbound-probe`·`uc1-variant-probe` 로
> 지키기로 했으나 두 probe 모두 옛 baseline(old-naia-os) 대조라 오늘 SKIP 된다. 그 사이
> 실제로 하나가 깨졌다(앱 컨텍스트 8주 유실, nextain/naia-agent#113).

### UC-WIRE-UNION-DRIFT — 한쪽이 wire 어휘를 바꾸면 즉시 드러난다

- 뇌가 새 메시지 종류를 내보내기 시작했는데 셸이 그것을 모르면, 사람이 눈으로 찾기 전에 테스트가 깨진다.
- 셸이 받아들이는 목록에서 종류를 빼거나 이름을 바꿔도 마찬가지다.
- 환경 세그먼트 종류도 같다. 한쪽이 kind 를 더하거나 이름을 바꾸면 양쪽이 깨진다.
- 상대 저장소가 옆에 없으면 건너뛰지 않고 실패한다. 건너뛴 게이트는 게이트가 아니다.
- 어휘 목록은 손으로 적은 표가 아니라 각 저장소의 실제 코드에서 나온다. 표와 코드가 어긋나도 깨진다.

Test Coverage Map (P02):

| UC | 검증 수단 | 대상 |
|---|---|---|
| UC-WIRE-UNION-DRIFT | vitest `src/test/wire-union-drift.contract.test.ts` | 셸 수용 목록이 표본과 일치, 뇌 송신이 셸 수용에 포함, 세그먼트 kind 일치, 상대 표본 대조 |
| UC-WIRE-UNION-DRIFT | vitest (naia-agent) `src/test/wire-union-drift.contract.test.ts` | 뇌 송신 목록이 소스에서 추출한 것과 일치, 표본과 일치, 상대 표본 대조 |

상태 매트릭스: 기본(양쪽 일치), 빈 목록(추출 결과 0 — 공허 통과 방지로 실패), 오류(불일치),
성공(대조 통과), 진행·좁은 폭(해당 없음 — UI 아님)을 매핑한다.

## 2026-08-26 #502 실배선 — 관측과 조작이 실제로 오간다

> 계약: `docs/progress/issue-497-universal-agent.md`.
> 배경: 계약·UC·FE·테스트와 Rust 명령 경계까지 있었으나 프로덕션 호출자가 0이었다.
> `observe`·`toEnvironmentSegment`·`EnvironmentDispatcher` 모두 테스트만 붙은 섬이었다.
> 배선하면서 손잡이 재사용 위험이 드러났다(아래 UC-ENV-STICKY).

### UC-ENV-LIVE-OBSERVE — 나이아가 지금 무엇이 돌고 있는지 스스로 안다

- 사용자가 "지금 뭐 돌고 있어?"라고 물으면, 나이아는 되묻지 않고 자기가 이미 받은 표면 목록으로 답한다.
- 표면 정보는 대화 요청에 실려 올라간다. 사용자가 도구를 부르라고 말하지 않아도 된다.
- Herdr 이 안 돌고 있으면 아무것도 올리지 않는다. 없는 것을 있는 척하지 않는다.
- 뇌가 보는 것은 불투명 손잡이와 네 가지 활동 상태뿐이다. pane 어휘는 올라가지 않는다.

### UC-ENV-LIVE-ACT — 나이아가 표면 하나를 실제로 건드린다

- 나이아가 "저 터미널을 앞으로 가져와" 또는 "저기서 이 명령을 실행해"를 스스로 결정해 실행한다.
- 실행은 셸이 판정한다. 뇌는 손잡이로만 말하고, 그것이 어느 pane 인지는 셸만 안다.
- 터미널 입력은 구조화 전달과 같은 권한으로 나가지 않는다. 사용자가 켜 두지 않았으면 거절된다.
- 환경이 거절하면 그대로 올라간다. 실패를 성공으로 바꾸지 않는다.

### UC-ENV-ATTENTION — 나이아가 환경을 볼지 말지 스스로 정한다

> 왜 이 UC 가 생겼는가: 배선하고 나서 값이 드러났다. 표면 목록을 요청마다 실으면 대화
> 한 번마다 토큰이 붙고, 사용자의 터미널 이름이 늘 뇌로 올라간다. 그런데 사용자의 작업
> 표면이 늘 필요한 정보는 아니다 — 대부분의 대화는 환경과 무관하다.

- 평소 나이아에게 가는 것은 "볼 것이 몇 개 있다"는 사실뿐이다. 이름도 손잡이도 가지 않는다.
- 자세히 알아야겠다고 판단하면 나이아가 스스로 지켜보기를 켠다. 그때부터 목록이 실린다.
- 사용자의 작업을 따라갈 일이 끝나면 나이아가 스스로 끈다. 사용자가 말해 줄 필요가 없다.
- 지켜본다고 조작 권한이 열리지는 않는다. 보는 것과 건드리는 것은 다른 문제다.
- 사용자가 원하면 아예 끄거나(도구도 등록되지 않는다) 늘 켜 둘 수 있다. 그 선택이 나이아를 이긴다.
- 볼 것이 하나도 없으면 개수도 보내지 않는다. "0개 있다"와 "모른다"를 뭉뚱그리지 않는다.
- 지켜보기를 켠 주체가 끄는 주체와 같아야 한다. 통화가 끝났다고 텍스트 대화에서 켠 것까지 지우지 않는다.
- 환경이 응답하지 않으면 지켜보기는 켜지지 않는다. 못 봤는데 볼 준비만 해 두는 상태를 만들지 않는다.
- 줄어든 양은 짐작이 아니라 측정으로 안다. 표면 12개 기준 표면 목록이 요청당 93.5%,
  40턴 총량 72.5%가 줄었다. 코어 세그먼트만이 아니라 실제로 나간 대화 요청에서도 잰다.
- 다만 이 기능은 도구 선언이라는 고정 비용(약 1420바이트)을 요청마다 새로 얹는다.
  그것까지 넣으면 절감은 42.6%다. 유리한 쪽 숫자만 말하지 않는다.
- 사용자가 도구 사용 자체를 꺼 두면 개수만 보내는 안내를 하지 않는다. 부를 수 없는 도구를
  가리키며 "필요하면 불러라"라고 말하지 않기 위해서다.
- 다만 사용자가 "늘 보내기"를 골라 두었으면 도구가 꺼져 있어도 목록은 그대로 간다.
  막아야 하는 것은 닫힌 길을 가리키는 안내이지 목록 자체가 아니다 — 목록만으로도
  나이아는 무엇이 돌고 있는지 말해 줄 수 있다. 사용자가 고른 것이 이긴다.
- 사용자가 "늘 켬"을 골라 둔 동안에는 지켜보기 예산이 흐르지 않는다. 되돌렸을 때 나이아가
  끈 적 없는 관찰이 사라져 있으면 안 된다.
- 뇌가 다시 켜져 도구 등록이 사라져도 다음 턴에 되돌아온다. 등록이 **실제로 닿았는지**까지
  확인하고, 닿지 않은 턴에는 표면을 아예 싣지 않는다 — 나이아에게 없는 도구를 부르라고
  안내하지 않는다. 확인이 안 와도 대화 자체는 막지 않는다 — 사용자의 말이 환경 때문에
  멈추지는 않는다. 그 대가로, 뇌가 방금 죽은 경우 한 턴 정도는 등록되어 있다고 믿는다.
- 사용자가 껐다가 다시 켜도 첫 턴부터 사실대로 움직인다. 껐을 때의 결과를 버리고 옛 상태를
  들고 있지 않는다. 끄는 데 실패했으면 조용히 두지 않고 다음 대화 때 한 번 더 끈다.
- 나이아가 필요를 스스로 판단하는지는 이 시나리오가 증명하지 않는다 — UC-ENV-ATTENTION-POLICY 가 그 자리를 따로 든다.
- 나이아가 보는 것은 지금 상태다. 앱을 켠 시점의 목록으로 "지금 뭐 돌고 있어"에 답하지 않는다.
- 작업 표면 환경이 응답하지 않게 되면 나이아는 모르는 상태로 돌아간다. 마지막으로 본 목록을
  계속 들고 있지 않는다 — 이미 닫힌 터미널 이름을 계속 말하거나, 죽은 손잡이에 명령을 넣지 않는다.
- 지켜보기는 켜 둔 채 잊히지 않는다. 일정 턴이 지나면 저절로 풀리고, 더 봐야 하면 나이아가 다시 켠다.
- 나이아는 "지금은 안 보여 주는 것"과 "상한 때문에 못 본 것"을 구별해서 안다. 앞의 것은 스스로 걷을 수 있다.
- 실시간 음성으로 이야기하는 동안에도 같은 규칙이 흐른다. 음성 턴도 지켜보기 예산을 쓰고,
  사용자가 끼어들어 중단된 턴도 마찬가지다. 통화가 끊기면 지켜보기도 끝난다.
- 다만 음성 요청에는 표면 목록이 실리지 않는다. 그래서 음성에서 지켜보기를 켜면 나이아는
  "이 경로는 요청마다 목록을 싣지 않는다"는 사실을 함께 듣는다 — 못 하는 것을 한다고 말하지 않는다.
- 다만 실시간 음성 세션은 연결 시점의 도구 목록을 쓴다. 통화 중에 사용자가 인지를 끄면
  선언은 그 세션에 남고 실행만 거절된다. 선언까지 걷으려면 통화를 다시 걸어야 한다.

### UC-ENV-ATTENTION-POLICY — 나이아가 필요를 스스로 판단한다

> 2026-08-27 11차 적대리뷰가 짚은 자리다. UC-ENV-ATTENTION 이 증명하는 것은 "도구를
> 부르면 켜지고 꺼진다"이지 "나이아가 부를 때를 스스로 안다"가 아니다. 지금까지의 테스트는
> 전부 watch·unwatch 인자를 미리 정해 넣는다 — 배선을 재는 것이지 판단을 재는 것이 아니다.
> 등급 이름 하나로 두 가지를 뭉뚱그리지 않기 위해 따로 선언한다.

- 환경과 무관한 대화에서는 표면을 들여다보지 않는다.
- 사용자의 작업을 따라가야 하는 대화에서는 스스로 `observe` 나 `watch` 를 부른다.
- 따라갈 일이 끝나면 스스로 `unwatch` 한다. 예산이 저절로 풀어 주기를 기다리지 않는다.

증명하려면 실제 모델을 여러 대화 상황에 놓고 선택을 재야 한다. 그것은 자격증명과 비용이
드는 일이라 사람 결정이다. 그때까지 이 시나리오는 미검증으로 남고, 벤치 게이트도
빨간불로 남는다 — 초록불로 만드는 것은 작성자 몫이 아니다.

### UC-ENV-STICKY — 손잡이가 다른 표면을 가리키지 않는다

- 나이아가 표면 목록을 본 뒤 그중 하나에 명령을 넣기까지 시간이 흐른다. 그 사이 터미널이 닫힐 수 있다.
- 닫힌 표면의 손잡이는 **무효**가 되어야 한다. 다른 표면에 재배정되면 나이아가 엉뚱한 터미널에 명령을 넣는다.
- 손잡이는 표면이 살아 있는 동안 같은 값을 유지한다. 목록에서의 순서가 바뀌어도 바뀌지 않는다.

Test Coverage Map (P02):

| UC | 검증 수단 | 대상 |
|---|---|---|
| UC-ENV-LIVE-OBSERVE | vitest `src/test/environment-live-wiring.contract.test.ts` | 스냅샷→세그먼트 조립, Herdr 부재 시 미전송, 손잡이만 상승 |
| UC-ENV-LIVE-OBSERVE | vitest `src/test/environment-live-wiring.contract.test.ts` | 셸의 모델-facing 제어 도구 없이 스냅샷→세그먼트 조립, Herdr 부재 시 미전송 |
| UC-ENV-LIVE-ACT | e2e-tauri `packages/shell/e2e-tauri/specs/environment-dispatch.spec.ts` | 실 Rust 명령 경계 |
| UC-ENV-STICKY | vitest `src/test/environment-live-wiring.contract.test.ts` | 표면 사라져도 재배정 없음, 순서 바뀌어도 손잡이 불변, 죽은 손잡이는 거절 |
| UC-ENV-ATTENTION | vitest `src/test/environment-live-wiring.contract.test.ts` | 기본 미관찰, 미관찰 중 이름·손잡이 미전송, 개수는 상한 포함, off/always 우선 |
| UC-ENV-ATTENTION | vitest `src/test/environment-live-wiring.contract.test.ts` | 모델-facing 환경 제어 도구 제거 후에도 기본/off/always 정책과 세그먼트 경계 유지 |
| UC-ENV-ATTENTION | vitest `src/test/environment-live-herdr.contract.test.ts` | 살아 있는 Herdr 의 실제 터미널 이름·손잡이가 미관찰 중 전송되지 않음 |
| UC-ENV-ATTENTION | e2e-tauri `packages/shell/e2e-tauri/specs/environment-dispatch.spec.ts` | 실 Rust — 뇌가 없을 때 등록이 "확인됨"으로 새지 않음(fail-closed 방향만) |

> 받는 쪽(naia-agent) 검증은 그 저장소의 `src/test/uc-environment-segments.contract.test.ts`
> 가 소유한다. 이 저장소에서 실행할 수 없으므로 위 표에 넣지 않는다 — 넣으면 벤치가
> 실행하지 못하는 경로를 문서 부패로 읽는다. 두 저장소의 표본 동기는
> `environment-wire-conformance.contract.test.ts` 가 짝 저장소 대조로 지킨다.

상태 매트릭스: 기본(표면 여럿), 빈 목록(Herdr 무응답), 오류(환경 거절), 성공(전달됨),
진행(스냅샷 대기), 좁은 폭(해당 없음 — 이 슬라이스는 UI 표면을 새로 만들지 않는다).
주의 상태는 별도 축이다: 미관찰(개수만) / 관찰(목록) / 사용자 off(아무것도 없음) /
사용자 always(나이아 무력) / 볼 것 없음(세그먼트 자체 없음) / 관측 끊김(모르는 상태로 복귀) /
예산 소진(저절로 풀림).

### UC-ORCHESTRATION-CODING-PROVIDER — 실제 코딩 모델 작업자가 돈다

> 2026-08-27 적대리뷰가 짚은 자리다. 다른 오케스트레이션 시나리오는 `shell` 제공자로
> 도는 실제 프로세스로 확인했다. 코딩 모델 제공자(codex·claude·opencode)를 실제로 띄워
> 확인한 적은 없다. 등급 이름 하나로 두 가지를 뭉뚱그리지 않기 위해 따로 선언한다.

- 나이아가 `codex`·`claude`·`opencode` 제공자로 작업자를 실제로 띄우고, 그 작업자가 격리된
  워크트리에서 일하고, 산출물과 종료 상태가 돌아온다.
- 자격증명과 비용이 실제로 소모되는 경로이므로 사람이 켜야 한다.
- 확인 수단이 생기기 전까지 이 시나리오는 증명되지 않은 것으로 남는다.

Test Coverage Map (P02):

| UC | 검증 수단 | 대상 |
|---|---|---|
| UC-ORCHESTRATION-CODING-PROVIDER | (아직 없음 — 실제 코딩 모델 제공자를 띄우는 확인 수단이 필요하다) | — |

### UC-V023-MEMORY-PAIRING — 설치본이 검증된 최신 기억 엔진을 재현한다 (#534)

- 같은 shell/agent 커밋으로 빌드하면 어느 개발 머신과 CI에서도 같은 naia-memory가 포함된다.
- memory checkout의 HEAD가 다르거나 수정 파일이 있거나 package 이름·버전이 다르면 설치본을 만들기 전에 실패한다.
- 최신 검증본의 제한된 다국어 correction/deletion 진단 표본에서 한국어 현재 사실 회상은 20/24에서 24/24로 +4건(+16.7%p, 상대 +20%) 개선됐다. 현재 사실 회상은 영어·일본어·한국어 모두 24/24이고 stale/deleted 노출은 언어별 각각 0/12다. 이는 해당 진단 workload 결과이며 보편적 성능 우위를 뜻하지 않는다.
- (nextain/naia-shell#681) Pairing moves to naia-agent cc139fb / naia-memory 8c608a8 so the shell gets (a) automatic recovery from a truncated offline embedding model cache on the next start and (b) routing of company/workspace questions to the knowledge tools; the agent no longer waits for memory preparation before reporting readiness (FR-MEM-20).
- 개발(`tauri:dev`)·PROD(`tauri:prod`)·설치본 빌드는 같은 준비 경로를 쓴다. 준비는 형제 naia-memory 를 memoryCommit 으로 옮기고(깨끗하고 분리된 HEAD 일 때만, 아니면 정확한 git 명령과 함께 실패) 빌드한 뒤, 에이전트에 설치된 사본이 그 결과와 같은지 확인한다. 엄격 검사만 하는 경로는 `pnpm -C packages/shell run agent:prepare` 를 안내한다. (#685)
- 의존성 설치는 `--frozen-lockfile` 만 쓰며 추적 파일(예: `pnpm-lock.yaml`)을 바꾸면 파일 이름과 복구 명령을 알리고 실패한다. (#685)

Test Coverage Map (P02):

| UC | 검증 수단 | 대상 |
|---|---|---|
| UC-V023-MEMORY-PAIRING | vitest `src/test/agent-pairing-drift.contract.test.ts` | manifest 형식, CI checkout SHA, staging commit·clean·package gate 결선 |
| UC-V023-MEMORY-PAIRING | vitest `packages/shell/scripts/__tests__/platform-matrix.test.ts` | installer workflow의 agent·memory 정확한 revision checkout |
| UC-V023-MEMORY-PAIRING | vitest `packages/shell/scripts/__tests__/agent-pairing.test.ts` | 준비 경로 공유(dev·PROD), 형제 memory 이동·거부, 설치본 대조, frozen 설치, 추적 파일 변경 거부 |

### UC-PERF-BUNDLE-BUDGET — 선택 기능은 필요할 때 내려받는다 (#431)

- 사용자가 일반 대화나 편집기를 열 때 Mermaid 렌더러와 그 전이 의존성은 초기 진입 JS에 포함되지 않는다.
- 워크스페이스가 백그라운드에서 살아 있어도 파일 편집기와 CodeMirror/PDF 의존성은 파일을 실제로 열기 전까지 내려받지 않는다.
- Mermaid 코드 블록을 실제로 열면 렌더러를 한 번 초기화해 기존과 같은 strict 설정으로 SVG를 만들고 정화한 뒤 표시한다.
- 렌더러 로드나 문법 해석이 실패하면 기존처럼 원문과 오류 상태를 표시한다.
- 이미 설정을 마친 사용자의 초기 진입에서는 온보딩 wizard를 내려받지 않으며, 신규 사용자가 온보딩에 진입할 때만 별도 청크를 불러온다. 청크 로딩 중에는 진행 상태를, 실패 시에는 셸을 재시작하지 않는 재시도 동작을 제공한다.
- ChatArea와 음성·STT/TTS 전이 의존성은 초기 진입 파일과 분리한다. ChatArea가 마운트되면 별도 청크를 요청한다. 로딩 중 도착한 슬라이드 나레이션 요청은 채팅 가시성과 무관하게 eager 경량 버퍼가 보존해 마운트 직후 전달하며, 표면이 해제되면 cancelled 결과로, 청크 로드가 실패하면 failed 결과로 정산한다. 상관된 실패·취소 결과를 받은 프레젠터는 speaking에서 재개 가능한 paused 상태로 전이한다. 로딩·오류 상태는 해당 영역에 표시하되, 운영 청크 실패의 재시도는 동일 URL import 캐시의 한계 때문에 셸을 재로드한다.
- CI는 초기 진입 JS의 raw/gzip 크기와 전체 배포 디렉터리 크기를 재고, 예산을 넘으면 실패하면서 기계 판독 가능한 보고서를 남긴다.
- #431 최종 후보 측정에서 초기 진입 파일은 raw 2,913,442→439,810바이트, gzip 836,096→138,469바이트로 감소했다. 빌드 시각이 엔트리에 포함되어 gzip 값은 수 바이트 변동할 수 있다. 이 값은 파싱·평가 대상 엔트리 파일의 크기이며, 즉시 마운트되는 ChatArea 청크까지 포함한 초기 총 전송량 지표로 해석하지 않는다.

Test Coverage Map (P02):

| UC | 검증 수단 | 대상 |
|---|---|---|
| UC-PERF-BUNDLE-BUDGET | vitest `packages/shell/src/components/__tests__/MarkdownCodeBlock.test.tsx` | 지연 로드 뒤 단일 초기화·렌더링·오류 fallback |
| UC-PERF-BUNDLE-BUDGET | vitest `packages/shell/src/apps/workspace/__tests__/herdr-workspace.test.tsx` | 지연 편집기 경계를 포함한 워크스페이스 터미널·파일 열기 동작 |
| UC-PERF-BUNDLE-BUDGET | vitest `packages/shell/src/components/__tests__/DeferredOnboardingWizard.test.tsx` | 온보딩 청크 로딩·완료 전달·오류 후 국소 재시도 |
| UC-PERF-BUNDLE-BUDGET | vitest `packages/shell/src/components/__tests__/DeferredChatArea.test.tsx`, `packages/shell/src/apps/__tests__/slides-center-area.test.tsx`, `packages/shell/src/lib/__tests__/slide-presenter.test.ts` | ChatArea 청크 로딩·오류 격리·StrictMode 1회 전달·숨김 상태 버퍼 보존·실제 소비 경로 전달·언마운트 취소 정산·청크 실패 정산·발표자 paused 복구 |
| UC-PERF-BUNDLE-BUDGET | Playwright `packages/shell/e2e/205-onboarding-avatar-grid.spec.ts`, production-preview `packages/shell/e2e/deferred-chat-area.spec.ts` | 실제 초기 진입에서 지연 로드된 wizard와 Chat 로딩 상태가 표시된다. Chat은 빌드된 `dist`와 manifest가 지정한 해시 청크를 직접 지연·실패시켜 접근 가능한 재시도에서 셸 재로드 후 복구하며, 협폭에서도 주변 셸과 Chat이 유지됨을 검증한다. |
| UC-PERF-BUNDLE-BUDGET | vitest `packages/shell/scripts/__tests__/check-bundle-budget.test.mjs` | 진입점 탐색, raw/gzip/전체 크기, 동적 import 도달성, orphan 청크 거부, 예산 초과 fail-closed, JSON 보고서 |
| UC-PERF-BUNDLE-BUDGET | production build + CI artifact | 초기 번들에서 Mermaid·ChatArea 분리, 강화된 예산 및 보고서 보존 |

Chat 지연 로드 UI 상태 매트릭스: **기본**은 variant를 지정하지 않은 지연 경계가 기본 Chat 표면을 렌더링하는 상태, **빈 상태**는 대화 기록이 없어 `.chat-message`가 0개인 실제 ChatArea, **진행**은 `aria-live` 로딩 출력, **성공**은 로드된 Chat 입력, **오류**는 `alert`와 접근 가능한 재시도 버튼, **좁은 폭**은 480×800에서 주변 AppBar와 Chat을 유지하고 수평 overflow가 없는 상태로 검증한다. `DeferredChatArea.test.tsx`가 기본 variant·진행·성공·오류 및 재시도 분기를 고정한다. production-preview `deferred-chat-area.spec.ts`는 빌드된 청크에서 빈 대화 상태와 주변 셸, 진행→성공, 오류 버튼의 키보드 초점→재로드→복구 및 좁은 폭 레이아웃을 검증한다.


> **S-APP-SANDBOX / S-BGM-LIB / S-APP-OPEN-GRANT / S-SLIDES-REC / S-I18N-COMPLETE (2026-09-05, #528 #543 #546 — bgm-wip 통합 완성)**
> - **S-APP-SANDBOX**: 앱(BGM 위젯·슬라이드)이 자기 파일을 저장·복원할 때 사용자의 다른 파일이나 워크스페이스 밖을 건드리지 못한다. 경로는 항상 `<adkPath>/data-private/apps/<appId>/` 안으로 강제된다(상대경로·탈출 차단). FR-APP-SANDBOX.1.
> - **S-BGM-LIB**: 사용자가 곡을 즐겨찾기하거나 이름 있는 재생목록을 만들고 순서를 바꾸고 셔플·반복을 켜면, 그 상태가 앱 샌드박스 라이브러리에 저장되어 재시작·워크스페이스 전환 후에도 남고 음성 스킬(라디오 DJ)이 같은 SoT 를 읽는다. FR-BGM-LIB.1. (UC8 "음악 틀어줘" 의 라이브러리 확장.)
> - **S-APP-OPEN-GRANT**: 사용자가 워크스페이스 밖 파일을 드래그드롭하거나 CLI 로 열면 그 파일만 이 세션에서 열람·쓰기가 허용된다(열림=동의). FR-APP-OPEN-GRANT.1.
> - **S-SLIDES-REC**: 사용자가 슬라이드 발표를 녹화하면 MP4 가 앱 샌드박스 video 폴더에 남고, 이미 녹화 중이면 새 녹화를 거부한다. FR-SLIDES-REC.1. **전제: 슬라이드는 번들 앱이 아니라 naia.land 앱스토어에서 받아 설치하는 앱이다.** 설치 전에는 앱바에 슬라이드 버튼이 없는 것이 정상이며(갓 설치한 셸의 앱바는 데스크톱·브라우저·워크스페이스 셋뿐이다), 이 시나리오는 설치를 마친 뒤부터 성립한다. 설치 경로는 앱바 `+` → 앱스토어(시스템 브라우저로 `naia.land/<locale>/apps`) → 딥링크 `naia://app-install` 또는 Git/ZIP 창 → `~/.naia/apps/<appId>/` → `app_list_installed` → 앱바 버튼이다. 이 전제가 적혀 있지 않아, 실기 탐색에서 앱바에 슬라이드가 없는 것을 결함으로 읽은 일이 있다(2026-09-06 win-rtx4060·naia-os-3090).
> - **S-I18N-COMPLETE**: 사용자가 어느 언어로 쓰든 플레이리스트 탭·새 재생목록·셔플/반복·장르(K-Pop/시티팝)·슬라이드 컨트롤 라벨이 그 언어로 보인다(빈 라벨 없음). FR-I18N-COMPLETE.1.

| S-ID | 기능 | 근거 UC | 검증 |
|------|------|---------|------|
| S-APP-SANDBOX | 앱 샌드박스 경로 강제 | UC9 앱 | app_sandbox.rs 단위·cargo |
| S-BGM-LIB | BGM 라이브러리 SoT(#528) | UC8 확장 | bgm-library(-store).test.ts·BgmPlayer.test.tsx |
| S-APP-OPEN-GRANT | 열림=동의 grant(#543) | UC9 앱 | workspace.rs 단위 |
| S-SLIDES-REC | 슬라이드 MP4 녹화(#546) | UC9 앱 | app_sandbox.rs 상태머신 · slides_recording_test.rs(리눅스 x11grab·소리·정지) · 설치 전제는 e2e/467-slide-presenter.spec.ts(설치 매니페스트·`naia://app-install` 창) |
| S-I18N-COMPLETE | t() 키 14개 언어 완비 | 전 UC | check-compile-integrity·i18n-user-facing.test.ts(로케일 파일이 정본, #559) |


## 2026-09-05 시작 지연 한도 (#549)

### UC-PERF-STARTUP-LATENCY

- 셸을 열면 첫 화면이 한도 안에 뜬다. 번들 크기가 늘지 않아도 초기화가 느려질
  수 있으므로, 크기와 별개로 시간에 한도를 건다.
- 러너 성능은 실행마다 흔들리므로 세 번 재서 중앙값으로 판정한다. 한 번의
  튐으로 붉어지면 사람이 곧 테스트를 꺼 버린다.
- 한도를 넘으면 실패한다. 측정값을 기록만 하는 것은 아무것도 막지 못한다.

Test Coverage Map

| UC | 단위·계약 | 실기 | 비고 |
|---|---|---|---|
| UC-PERF-STARTUP-LATENCY | — | `e2e/900-startup-latency.spec.ts`: 셸이 스스로 준비됐다고 말하는 시점(`data-app-ready`)까지 벽시계 시간을 재되 콜드(첫 표본)와 웜(이후 다섯 표본의 중앙값)을 따로 판정 | 한도 콜드 2,000ms · 웜 500ms. 이 기계 실측은 콜드 733~912ms, 웜 중앙값 123~166ms. 설정 읽기에 1.5초를 넣으면 웜 중앙값이 1,988ms 로 올라 실제로 붉어진다. 화면 요소가 그려진 순간을 재던 때는 같은 주입에 숫자가 움직이지 않았다 |


## 2026-09-05 품질 축 — 사용자에게 보이는 문구 (#549)

### UC-QUALITY-I18N-USER-FACING

- 사용자에게 보이는 문구는 화면에 박히지 않고 i18n 을 지난다. 로케일을 바꾸면
  같은 자리에서 다른 말이 나와야 한다.
- 로케일 열넷이 같은 키 집합을 갖는다. 한 언어만 키가 빠지면 그 언어 사용자는
  그 자리에서 아무 말도 듣지 못한다.
- 사용자가 막혔을 때 다음에 무엇을 하라고 말하는 문구는 키로 존재한다.
- 이 UC 는 사용성 축의 첫 자리다. 화면이 아름다운지는 재지 않는다 — "어떤
  언어에서는 아무 말도 안 나온다" 는 부류의 실패를 잡는다.

Test Coverage Map

| UC | 단위·계약 | 비고 |
|---|---|---|
| UC-QUALITY-I18N-USER-FACING | `src/lib/__tests__/i18n-user-facing.test.ts`: 로케일 전환 시 문구 변화 / 키 집합 일치 / 실패·복구 문구의 키 존재 | 화면에 박힌 한국어를 줄이는 일은 `scripts/check-untranslated-ui.mjs` 가 늘지 않게 막는다 |


### UC-QUALITY-DESTRUCTIVE-AFFORDANCE

- 되돌릴 수 없는 동작은 실행 전에 사용자에게 묻는다. 묻지 않는다면 되돌릴 수
  있어야 한다.
- 파괴의 무게와 방어의 무게가 같은 방향이어야 한다. 이 UC 를 세울 때 실제로
  그 반대였다 — 대화 세션 삭제(되돌릴 수 있는 기록)에는 확인이 있었고, 설치된
  앱을 디스크에서 지우는 두 경로(되돌릴 수 없음)에는 확인도 되돌리기도 없었다.
- 확인 문구는 무엇이 사라지는지와 되돌릴 수 없다는 사실을 말한다. "삭제할까요?"
  만으로는 사용자가 무게를 알 수 없다.
- 되돌릴 수 있는 동작에까지 확인을 걸지는 않는다. 빌드 내장 앱 숨기기는 설정에
  기록만 하므로 묻지 않는다 — 모든 것에 물으면 사용자는 읽지 않고 누른다.

Test Coverage Map

| UC | 단위·계약 | 비고 |
|---|---|---|
| UC-QUALITY-DESTRUCTIVE-AFFORDANCE | `scripts/check-destructive-affordance.mjs`: 파괴적 Tauri 명령을 부르는 자리마다 감싼 함수 안에 확인 또는 되돌리기가 있는지 | 확인을 지우면 실제로 붉어지는 것을 확인했다. 문구가 좋은지와 되돌리기가 실제로 동작하는지는 정적으로 못 재므로 이 게이트가 말하지 않는다 |

## 2026-09-05 품질 축 — 안정성 (#549)

### UC-QUALITY-STABILITY-DEPENDENCY-DOWN

- 의존이 죽었을 때 화면은 무슨 일이 일어났는지와 **다음에 무엇을 할 수 있는지**를
  함께 보여준다. 실패만 알리고 끝나면 사용자가 할 수 있는 일은 앱을 껐다 켜는
  것뿐이다.
- 특히 실패가 화면을 통째로 대신하는 자리(지연 로딩이 깨진 화면, 엔진이 꺼진
  화면)에서는 원래 화면의 버튼도 함께 사라지므로, 그 자리에 빠져나갈 수단이
  반드시 있어야 한다.
- 호스트 음성 엔진이 꺼져 있을 때는 그 사실을 말하고 그 자리에서 켤 수 있게
  한다. 조용히 다른 음성으로 대신 말하지 않는다 — 사용자는 다른 목소리가
  나오는 이유를 알 수 없다.

Test Coverage Map

| UC | 단위·계약 | 비고 |
|---|---|---|
| UC-QUALITY-STABILITY-DEPENDENCY-DOWN | `scripts/check-recovery-affordance.mjs`: 실패가 화면을 통째로 대신하는 자리마다 복구 수단이 있는지 / `src/components/__tests__/RefAudioSection.test.tsx`(FR-VOICE.14): 엔진이 꺼져 있으면 그 상태와 시작 동작을 그 자리에 보여준다 | 복구 버튼을 지우면 게이트가 실제로 붉어지는 것을 확인했다. 그 행동이 정말 복구시키는지는 정적으로 못 재므로 게이트가 말하지 않는다 |

### UC-QUALITY-STABILITY-CONCURRENCY

- 같은 자산을 동시에 만져도 데이터가 찢어지지 않는다. 쓰는 도중에 읽은 쪽이
  반쪽짜리를 보면 안 된다.
- 앱마다 제 구역 안에서만 쓴다. 동시에 써도 서로의 구역으로 새지 않는다.
- 이 UC 를 세울 때 실제로 그 결함이 있었다. 앞선 동시성 테스트는 스레드마다
  다른 파일을 써서 아무것도 경합하지 않았고, 한 파일을 두고 다투게 고치자
  곧바로 깨졌다 — 자르고 나서 쓰는 사이에 빈 내용이 읽혔다.

Test Coverage Map

| UC | 단위·계약 | 비고 |
|---|---|---|
| UC-QUALITY-STABILITY-CONCURRENCY | `packages/shell/src-tauri/src/app_sandbox.rs`: 여덟 스레드가 한 파일을 두고 다투는 동안 읽는 스레드 둘이 반쪽짜리를 보는지 감시 | 원자적 쓰기를 비원자적으로 되돌리면 스무 번 중 스무 번 잡는다. 처음에는 쓰는 내용이 한 글자라 절반만 잡았다 |
# Slides follow-up (#581)

| Scenario | Acceptance | Test mapping |
|---|---|---|
| UC-SLIDES-HOST | Installed Slides follows shell language/theme live without losing the deck; recording uses the host ADK via source/origin checked requests. A failed recording stop retains its retry affordance. File results use a document-bound channel, including during navigation before the next load event. | slides-host.test.ts, slides-host-bridge.test.ts, slides-files-bridge.test.ts, generic-installed-slides.test.tsx, slides-script-editor.test.tsx, slides-sidecar.spec.ts; coordinated native recording |
| UC-SLIDES-PPTX | Select PDF/PPTX; lazily convert general PPTX locally with isolated LibreOffice profile. Preserve original files and existing Office sessions. Display original filename and same-basename MD, else embedded notes, with blank/hidden page mapping. | slides_import and slides_files Rust tests; slides-files.test.ts, slides-files-bridge.test.ts, slides-center-area.test.tsx; real isolated conversion fixture |
| UC-SLIDES-IMPORT-LIFETIME | Progress, cancel, retry, timeout, missing converter, corrupt input, bounded content/version/options cache and late result rejection. | slides_import Rust tests; slides-files.test.ts, slides-files-bridge.test.ts; slides-sidecar.spec.ts |
| UC-SLIDES-EDIT | Edit page narration; apply/cancel; pause speech before applying; export edited Markdown copy; guard unapplied and unexported changes on document/script replacement. | slide-script.test.ts, slides-center-area.test.tsx, slides-sidecar.spec.ts |
| UC-SLIDES-DEMO-VIDEO | In an installed Slides deck, a `## N-M. [영상] filename.mp4` or `[video]` script heading schedules a same-folder video after page N narration. The video fills the slide canvas with sound, narration resumes immediately after its `ended` event, and range-end videos finish before completion/repeat. While the current page is being narrated, the next narration page's audio and aligned plan are prepared through the existing Shell speech pipeline; preparation continues during a video after that page. At most one narration page is prefetched, its synthesis requests run sequentially, and automatic page advance reuses its exact audio and plan. The canonical avatar keeps showing the current page's aligned mouth plan; a prepared next sentence's aligned plan remains on its separate canonical stage through an intervening video and becomes active only with its matching sound. Starting prefetch for the following page from this sentence's playback callback must not cancel the consumed page's stage before its play callback runs. Pause/resume, next/previous/goto, stop, question, repeat/range change, page skip and document replacement invalidate the prepared generation so stale audio or plans never play. Pause/resume, next/previous/goto, stop and question pause the current segment. Missing, rejected and playback-failed files are identified and skipped without stalling. Throughout Slides focus, narration, and video, the NVA avatar stays in the Shell’s left avatar panel at its existing size and crop. Focus controls change the Slides viewer only; no presentation-state message repositions the avatar. Per-sequence diagnostics report plan arrival, preparation timing, timeout/play state and swallowed errors without logging text or credentials. A later avatar plan waits for the current canonical player load to finish, and stale generations never play. | slide-script.test.ts, slide-presenter.test.ts, slides-files.test.ts, slides-files-bridge.test.ts, slides-center-area.test.tsx, slides-sidecar.spec.ts, slides_files_test.rs, gateway-aligned-plan.test.ts, sentence-pipeline.test.ts (consumed stage survives next-page prefetch and settles `played:true` after video), audio-queue.test.ts, canonical-speech.test.ts, prebaked-renderer.test.ts, VideoAvatarCanvas.test.tsx, slides-host-bridge.test.ts, slides-host.test.ts; two isolated Linux recording takes with ffprobe/silencedetect/frame/audio evidence |
| UC-SLIDES-REC-LINUX | 발표자가 리눅스(X11·Xwayland)에서 "MP4 녹화"를 누르고 발표한 뒤 멈추면, 셸 창 화면과 스피커로 나간 소리(나이아 낭독)가 함께 담긴 MP4가 video 폴더에 남는다. ffmpeg가 바로 실패하거나 셸이 순수 Wayland 창이면 "녹화 중"으로 바뀌지 않고 녹화 실패가 뜬다. 녹화 중에 ffmpeg가 죽으면 멈출 때 실패가 뜨고 다시 녹화할 수 있다. | `slides_recording_test.rs`(x11grab·window_id·pulse 인자, Wayland 오류, 조기 종료, q 정지, 8초 뒤 강제 종료, 녹화 중 사망; `--ignored` 실녹화: Xvfb 창 + 격리 PipeWire 널 싱크 → ffprobe 영상·소리 두 트랙), `slides-host(-bridge).test.ts`(recording_lost), 변이 확인 |

UC-SLIDES-DEMO-VIDEO P02 상태 매트릭스: **기본/빈 목록**은 영상 지시가 없는 PDF가 기존처럼 표시·낭독되고 평소 아바타 위치를 쓰는 상태, **진행**은 문서 선택·영상 구간 표시·현재 낭독 중 다음 쪽 준비와 아바타가 왼쪽 기본 칸에서 원래 크기·자르기로 유지됨, **성공**은 영상 화면·소리 재생과 다음 쪽에서 캐시된 오디오·정렬 계획 재사용 및 발표 중에도 아바타가 기존 왼쪽 칸을 유지, **오류**는 파일 누락/거부 또는 play 실패 알림 후 자동 진행, TTS/계획 오류 진단과 이동·정지 후 늦은 준비 폐기, **좁은 폭**은 1,100px 이하에서 영상 비율·검은 여백·제어와 아바타가 기본 왼쪽 칸에 보이고 발표 전용 crop이 적용되지 않는 상태다. 순차 준비 시험은 다음 쪽 한 장만 준비하고 합성 요청을 직렬 처리하며, 영상 뒤 문장이 재생을 시작하면서 그 다음 쪽 prefetch가 시작되어도 소비된 문장의 stage가 취소되지 않고 실제 재생 완료 `played:true`로 남는지, 현재 낭독의 계획 load와 다음 쪽 계획 준비가 서로의 입 재생을 끊지 않는지 확인한다. `sentence-pipeline.test.ts`는 현재 오디오 재생 중 다음 쪽 합성·계획 준비, 영상 뒤 캐시 재사용과 다음 페이지 prefetch 경계에서 stage 보존·취소를, `prebaked-renderer.test.ts`는 별도 정본 stage 승격과 취소를 확인한다. `slides-center-area.test.tsx`, `VideoAvatarCanvas.test.tsx`, `slides-host-bridge.test.ts`, `slides-sidecar.spec.ts`는 상태 표시·키보드(이전/다음/일시정지/정지)·ARIA·좁은 레이아웃·아바타 배치를, Linux 실녹화는 영상/음성 트랙과 쪽 사이 간격을 확인한다.

P04 must cover empty, loaded, progress, success, error, narrow viewport, keyboard/ARIA and error recovery. Browser IPC mocks prove wiring only; native recording and store delivery require separate evidence. Existing range, repeat, notes toggle, fullscreen and voice selection remain covered.

## Slides quality checks (#581)

The automated quality checks are committed with the feature:

- `packages/shell/e2e/slides-sidecar.spec.ts`: seven browser scenarios for PDF rendering, paired scripts, range/repeat, fullscreen, narrow layout, script editing/export, live host language/theme, recording request wiring, cancelled import and document-navigation isolation.
- `packages/shell/src/lib/__tests__/slides-{files,files-bridge,host,host-bridge}.test.ts` and `slide-script.test.ts`: message lifetime, capability validation, cleanup, failure recovery and lossless script section editing.
- `packages/shell/src/lib/__tests__/slide-script.test.ts`, `slide-presenter.test.ts`, `slides-files.test.ts`, `slides-files-bridge.test.ts`, `packages/shell/src/apps/__tests__/slides-center-area.test.tsx` and `packages/shell/src-tauri/src/slides_files_test.rs`: demo-video directive parsing/preservation, ordered state transitions and stale-generation rejection, per-name bounded same-folder reads, iframe transfer, single-src video playback, no narration during video, ended-to-speech handoff and missing/error skip.
- `packages/shell/src/lib/avatar/nva-speech/__tests__/gateway-aligned-plan.test.ts`, `canonical-speech.test.ts`, `packages/shell/src/lib/tts/__tests__/sentence-pipeline.test.ts`, `packages/shell/src/lib/avatar/__tests__/prebaked-renderer.test.ts`, `packages/shell/src/lib/voice/__tests__/audio-queue.test.ts`, `packages/shell/src/components/__tests__/VideoAvatarCanvas.test.tsx`, `packages/shell/src/lib/__tests__/slides-host-bridge.test.ts`, `slides-host.test.ts`, and `packages/shell/e2e/slides-sidecar.spec.ts`: safe plan/preparation diagnostics, non-overlapping canonical loads, single-page-ahead audio/plan prefetch and reuse/cancellation, default avatar-panel placement and crop at narrow width, with Slides focus controls remaining local to the viewer.
- `packages/shell/src/apps/__tests__/slides-script-editor.test.tsx`, `slides-center-area.test.tsx` and `generic-installed-slides.test.tsx`: controls, replacement protection, recording-stop retry and installed iframe integration.
- `packages/shell/src-tauri/src/{slides_import,slides_files,app_assets}_test.rs`: bounded import, note mapping, cache/temporary-file cleanup, source preservation and installed asset recovery.

Run browser checks from `packages/shell` with `pnpm exec playwright test slides-sidecar.spec.ts`; run unit checks with `pnpm test`. Rust module tests are part of the native library test target. A real four-page LibreOffice conversion was also checked with synthetic text, tables, images, a hidden slide and blank notes; original PPTX bytes were unchanged.

Development snapshot verification on 2026-09-09: 1,918 Shell tests, 83 focused tests, 32 Rust module tests and seven browser scenarios passed. Shell/Slides production builds and whole native `cargo check` passed. This record does not claim real speech or recording success: browser speech and native recording IPC are mocked. Native voice/recording, live conversion cancellation/timeout, packaging and Unix execution require separate evidence. Supplemental independent reviews resolved their accepted findings; formal complexity/review eligibility was not CLEAN. Main-branch integration was explicitly requested on 2026-09-10; it does not constitute a store or installer release.

Integration against main 4c28fbb4: Slides and locale tests 91/91, Rust modules 33/33, browser scenarios 7/7, production builds and native cargo check passed. Full Shell: 1945 passed, 48 failed, 21 skipped; one additional suite load error. The same 48 failures and suite error reproduce on unchanged main. Core: 1513 passed, 54 failed, 17 skipped; identical 54 failures reproduce on unchanged main. No new failure in these comparisons. Real speech/recording, live converter cancellation/timeout and formal review eligibility remain outstanding; no installer or store release.

## 2026-09-08 회차별 제품 QA (사용자 지시)

### UC-QA-ROUND

QA 담당자는 원본 사용자 시나리오(UC 또는 S)와 기능 요구사항·설계(FR/FE/SPEC)를 연결한 검사 목록에서 각 항목의 준비 조건, 실행 방법, 예상 결과를 확인한다. 원본에 없는 연결을 만들어 빈칸을 감추지 않으며, 누락된 정의는 근거와 함께 보완한다.

회차 시작 때 전체 목록과 후보를 고정하고 Linux 3090 및 Windows 4060의 적용 행을 모두 NOT_RUN으로 생성한다. 한 기기의 GUI는 한 실행자가 맡고, 가능한 검사를 같은 앱 세션에 묶어 각각 기록한다. 결과에는 실제 플랫폼·기기·실행 시각·관찰·증거가 있으며 FAIL/BLOCKED에는 이유가 있다. 실패를 발견해도 독립적으로 실행할 수 있는 나머지 검사를 계속한다.

전체 예정 행의 결과를 수집한 뒤 실패를 원인별로 분석하고 수정한다. 수정한 후보는 새 회차에서 전체를 다시 실행하며 이전 PASS를 복사하지 않는다. 설정·회차·증거는 선택한 QA ADK에서 저장하고 읽는다. 하네스 자체 검증을 먼저 수행하되 그 통과를 제품이나 다른 플랫폼의 통과로 보고하지 않는다.

Test Coverage Map

| UC | 하네스 계약 검증 | 제품 검증 |
|---|---|---|
| UC-QA-ROUND | `scripts/qa-round.test.mjs`, `qa-traceability.test.mjs`, `qa-catalog.test.mjs`, `qa-batch.test.mjs`, `qa-round-transfer.test.mjs`; 증거: `.agents/progress/qa-resume-20260907/qa-harness-review-20260908.md` | 고정한 전체 목록을 기기별 실행한 회차 기록으로 별도 판정. 하네스 fixture는 제품 결과가 아니다. |

## 2026-09-11 슬라이드 낭독 지연 — 문장 단위 스트리밍 (UC9 앱)

> **S-SLIDES-NARRATION-LATENCY**: 사용자가 슬라이드 발표를 시작하면, 낭독을 시작한
> 뒤 1초 안에 첫 음성이 들리고 그다음부터는 문장이 끊김 없이 이어 붙어 재생된다.
> 발표를 멈추면 소리도 즉시 멈춘다.

- 이전 계약은 한 페이지의 낭독문 전체를 한 번의 `/v1/audio/speech` 요청으로 보내고
  WAV 한 벌을 다 받은 뒤에 재생했다. 로컬 음성 엔진에서는 그 시간이 페이지당 수십
  초라 사용자는 페이지를 넘긴 뒤 오래 침묵을 듣는다. 발표는 그 침묵 동안 멈춰 있다.
- 채팅 응답은 이미 문장 단위로 나뉘어 들어가는데 슬라이드 낭독만 페이지 한 덩어리로
  들어갔다. 같은 파이프라인을 쓰면서 입구 모양만 달라 생긴 지연이다.
- 음성은 문장 순서대로 들려야 한다. 뒤 문장이 먼저 합성돼도 앞 문장보다 먼저 나오면
  발표 내용이 뒤바뀐다.
- 호스트가 스트리밍을 모르면 소리가 사라지는 대신 지금까지처럼 WAV 한 벌로 재생한다.
  새 계약을 모르는 기계에서 낭독이 통째로 없어지는 것이 더 나쁜 실패다.

| S-ID | 기능 | 근거 UC | 검증 |
|------|------|---------|------|
| S-SLIDES-NARRATION-LATENCY | 슬라이드 낭독 문장 분할 + PCM 스트리밍 재생 | UC9 앱 (S-SLIDES-REC 와 같은 슬라이드 계열) | `synthesize.test.ts`·`audio-queue.test.ts`·`sentence-pipeline.test.ts`·`ChatArea.test.tsx` (아래 표) |

Test Coverage Map (P02)

| S | 단위·계약 | 실기 | 비고 |
|---|---|---|---|
| S-SLIDES-NARRATION-LATENCY | `packages/shell/src/lib/tts/__tests__/synthesize.test.ts`: 스트리밍 요청 모양(`response_format:"pcm16"`, `stream:true`)과 `audio/pcm` 청크의 PCM16 해석·홀수 바이트 경계·조립된 WAV 헤더, 그리고 호스트가 WAV 로 답할 때의 폴백 | `packages/shell/e2e/467-slide-presenter.spec.ts`: 설치한 슬라이드 앱의 발표·낭독 경로 | 첫 음성까지의 실제 시간은 결정론 테스트가 잴 수 없다 — QA 회차(QC)에서 실기로 잰다 |
| S-SLIDES-NARRATION-LATENCY | `packages/shell/src/lib/voice/__tests__/audio-queue.test.ts`: 뒤 문장 스트림이 앞 문장보다 먼저 와도 순서를 지키는지, 첫 청크에서 재생이 시작되는지, 빈 스트림이 다음 문장으로 넘어가는지, 정지 후 늦게 온 청크를 무시하는지 | — | 청크를 이어 붙이는 시각(다음 청크 시작 = 앞 청크 끝)을 단언해 겹쳐 재생되는 회귀를 잡는다 |
| S-SLIDES-NARRATION-LATENCY | `packages/shell/src/lib/tts/__tests__/sentence-pipeline.test.ts`: 합성 전에 순서 슬롯을 스트림으로 잡는지, 큐가 스트리밍을 모르면 기존 경로로 가는지, 청크가 0개면 WAV 슬롯으로 되돌리는지, 합성이 실패해도 다음 문장이 막히지 않는지 | — | 슬롯을 먼저 잡는 것이 첫 소리를 앞당기는 핵심이라 호출 순서를 단언한다 |
| S-SLIDES-NARRATION-LATENCY | `packages/shell/src/components/__tests__/ChatArea.test.tsx`: 슬라이드 낭독문이 문장 수만큼 나뉘어 TTS 로 들어가는지 | — | 페이지 한 덩어리 요청으로 되돌아가면 호출 수가 1 이 되어 붉어진다 |
| S-SLIDES-NARRATION-LATENCY | `packages/shell/src/lib/tts/__tests__/local-voice-scheduler.test.ts`: 첫 PCM 청크가 워밍업 홀드를 푸는지(1초 이내면 엔진 웜으로 인정), 느린 첫 청크는 홀드를 유지하는지, 지난 턴의 청크가 새 턴을 풀지 않는지 | — | 첫 청크가 곧 enqueue 신호다 — 이것이 없으면 스트리밍을 해도 홀드가 문장 완성까지 안 풀려 지연이 그대로 남는다 |
| S-SLIDES-NARRATION-LATENCY | `packages/shell/src/lib/avatar/__tests__/prebaked-renderer.test.ts`: 실사용 아바타 렌더러가 클립마다 `<video>` 를 하나씩 두어 왕복에서 `src` 재대입이 없는지, 활성 요소만 재생하고 떠난 요소는 멈추는지, 만든 형제 요소를 정지 때 거두는지 | 실기: 낭독 중 웹뷰 정지 재발 여부 | VideoAvatarCanvas 가 등록하는 렌더러가 이쪽이다 — layered 플레이어만 고치면 실제 경로는 그대로 멈춘다(2026-09-11 3/3) |
| S-SLIDES-NARRATION-LATENCY | `packages/shell/src/lib/avatar/__tests__/nva-layered-player.test.ts`: idle↔talk 왕복에서 같은 클립을 다시 로드하지 않고(버퍼당 `src` 대입 1회) 매번 교체는 일어나는지, 재사용 클립을 되감는지, 로드가 취소된 클립은 다시 로드하는지 | 실기: 낭독 중 웹뷰 정지 재발 여부 | 낭독이 아바타를 idle↔talk 로 계속 왕복시켜 WebKitGTK 미디어 파이프라인 해체 교착을 밟았다(gdb 2/2). 재생 계약과 같은 슬라이스에 둔다 |

### UC-TOOLS-SURFACE-611 — model-facing tool boundary

Naia가 대화나 음성 세션을 시작할 때 모델에 전달되는 도구는 제품에 남긴 관찰·표현 표면만 포함한다: 시간, 날씨, 메모, 워크스페이스 파일 읽기, YouTube BGM, 인앱 브라우저. 기억은 별도 자동 회상·저장 경로로 남기며 모델 도구 이름으로 만들지 않는다. 셸 명령, 파일 쓰기, GitHub, Obsidian, 지식 풀, ADK `SKILL.md` 로더, 알림 및 그 밖의 작업 도구는 모델 목록에서 사라진다.
Exception #687: `skill_workspace_edit_open_file` (open editor file only, per-edit approval) — see UC-WORKSPACE-OPEN-FILE-EDIT-687.

#699 (2026-09-23 루크 「다 고쳐」): 회사 질문은 세션의 몇 번째 턴이든 지식 도구로 답할 수 있다. 첫 턴에도 제외 목록이 온전히 적용되어 미허용 작업 도구가 노출되는 첫 턴 갭이 제거된다. 받지 못하면(시간 초과·실패) 그 턴은 도구 없이 보낸다. 이전 목록을 재사용하지 않는다(새로 등록된 도구가 열리는 것을 막기 위해). 음성 경로 실기 확인: `e2e-tauri/specs/94-voice-6g-shell.spec.ts`(`test:e2e:tauri:voice-6g`) win-rtx4060 통과 2026-09-23 18:31 KST (1:55, main=nextain/deepseek-v4-flash via api.nextain.io, 설치 런타임 격리 복사본 + CC0 테스트 음색; 하네스 provider 전환은 #704 의 599d9475 를 커밋 없이 적용).

#724 (2026-09-28): 기억·지식 저장 도구(`skill_memory_save`, `skill_knowledge_store`)를 모델 keep list에 추가. 개인 사실은 `skill_memory_save`, 워크스페이스 지식은 `skill_knowledge_store`, 명시적 메모 요청만 `memo_save`로 라우팅하며 기억 부탁이 `memo_save`로 가지 않는다. `shell_exec`, `write_file` 등 제거된 작업 도구는 계속 거절된다.

### UC-APPSTORE-DYNAMIC-TOOLS-20261029 — 서명된 스토어 앱 도구

사용자가 서명을 검증한 앱스토어 앱을 설치하고 해당 앱을 열면, 그 앱의 `app.json`에 선언된 `skill_*` 도구를 셸 재배포 없이 Naia가 사용할 수 있다. 셸의 Rust 설치 경로가 서명 검증을 통과한 스토어 설치임을 확인한 경우에만 동적 허용한다. 서명되지 않은 앱, 내장 도구와 충돌하는 이름, 다른 서명 설치 앱이 이미 선언한 이름은 허용하지 않고 로그를 남긴다. 미서명 앱 선언은 서명 앱 도구를 가로채거나 레거시 `skill_blackjack_tutor` 소유자 경쟁에 참여할 수 없다. 목록을 다시 읽으면 검증 상태와 도구 목록을 함께 교체한다. 권리 대상 앱은 목록에서 10분 캐시로 권리를 확인하고 명시적 권리 없음이면 강등하며, 네트워크 실패 시 영수증 기반 검증을 유지한다. 실행 전 Rust 영수증 확인은 최대 60초까지만 재사용한다. 앱 전환·삭제·ADK 전환 뒤에는 직전 앱의 도구가 더는 모델 경계에 남지 않는다. 개발자 모드 사이드로드 화면 동작은 유지하고, 그 도구는 모델에 노출하지 않는다. `skill_blackjack_tutor` 예외는 활성 서명 소유자가 있을 때만 적용한다.

Test Coverage Map (P02)

| UC | 단위·계약 | 실 UI / Rust |
|---|---|---|
| UC-APPSTORE-DYNAMIC-TOOLS-20261029 | `packages/shell/src/lib/__tests__/model-facing-tools.contract.test.ts`: 서명 활성 도구·unsigned legacy 차단; `packages/shell/src/lib/__tests__/app-loader.test.ts`: signed owner 맵·목록 갱신·권리 없음/오프라인·삭제→boundary 통합 및 64 KB/JSON object·origin 단위 계약; `packages/shell/src-tauri/src/app.rs` 앱 목록 단위 시험: 서명 ZIP·app.json 일치 및 변조/영수증 삭제 판정 | Vitest에서 Rust 목록 invoke 응답→TS loader→model boundary→삭제 뒤 차단 흐름, Rust app tests, Rust 실행 직전 단일 앱 확인 명령. 화면 표현은 변경하지 않음. |

| 상태 | 사용자 기대 |
|---|---|
| 기본 | 도구 목록을 열면 남긴 도구만 표시되고 작업 도구는 표시되지 않는다. |
| 빈 목록 | Agent 목록을 읽지 못하면 빈 상태와 재시도 가능한 오류를 구분한다. |
| 진행 | 목록을 읽는 동안 로딩 상태를 표시하고 중복 요청을 만들지 않는다. |
| 성공 | 모델-facing 목록과 음성 목록이 같은 keep list를 사용한다. |
| 오류 | 등록 실패가 도구가 있는 것처럼 표시되지 않고 대화는 오류 원인을 숨기지 않는다. |
| 좁은 폭 | 도구 카드와 목록 상태가 좁은 셸 폭에서도 잘리지 않고 다음 행동을 유지한다. |

Test Coverage Map (P02)

| UC | 단위·계약 | 실 UI |
|---|---|---|
| UC-TOOLS-SURFACE-611 | `packages/shell/src/lib/__tests__/model-facing-tools.contract.test.ts`: keep list exactness, removed-name filtering, app/voice list parity; `packages/shell/src/lib/__tests__/model-tool-boundary.test.ts`: boundary cache, race/timeout, turn parity, fail-closed; `packages/shell/src/components/__tests__/ChatArea.test.tsx`: turn 1 & turn 2 parity, rejected fetch fail-closed | `packages/shell/src/components/__tests__/SkillsTab.test.tsx`: loading, empty, error, filtered success and disabled-state rendering; `packages/shell/e2e/naia-omni-voice-tools.spec.ts`: voice skill-list wiring; `packages/shell/e2e/chat-tools.spec.ts`: turn 1 and turn 2 offer the same tools, knowledge stays available; Real-shell E2E (도구 이름 기록) pending for Luke |

P04 must preserve the existing browser and YouTube UI paths while proving that removed work tools are absent from the model-facing list. The contract test is the authoritative exact-list check; UI evidence covers loading, empty, success, error, keyboard-visible cards and the narrow layout already owned by SkillsTab.

## UC-INSTANCE-URLS-653 — debug desktop uses the dev land and API hosts

`pnpm run tauri:dev` logs into `https://dev.naia.land` and talks to `https://api-dev.naia.land`. `pnpm run tauri:prod` keeps production hosts. Login, announcements, lab sync, billing, and download links use one instance helper instead of hardcoded `www.naia.land`.

| 상태 | 사용자 기대 |
|---|---|
| 기본 | tauri:dev 로그인·콜백이 dev.naia.land 이고 API 는 api-dev.naia.land 이다. |
| 빈 목록 | 개발 게이트웨이 env가 비어도 prod API로 떨어지지 않는다. |
| 진행 | 로그인 대기 중에도 호스트가 바뀌지 않는다. |
| 성공 | 로그인·잔액·공지가 같은 인스턴스 호스트를 쓴다. |
| 오류 | prod 콜백 불일치가 개발 실행에서 나지 않는다. |
| 좁은 폭 | 로그인 화면 링크가 잘리지 않는다. |

Test Coverage Map (P02)

| UC | 단위·계약 | 실 UI |
|---|---|---|
| UC-INSTANCE-URLS-653 | `packages/shell/src/lib/__tests__/naia-instance-urls.test.ts`; `packages/shell/scripts/__tests__/launch-env.test.mjs` | existing onboarding login specs keep redirect_uri/source=desktop |

### UC-WORKSPACE-BIND-651 — Codex and fs-tools use the shell workspace root

The workspace UI `set_root` canonical path is the Codex app-server cwd and the fs-tools allow-root. OS temp is not a second sandbox. Turning on 「터미널에 직접 입력 허용」 raises Codex sandbox to workspace-write on that same root. Naia write/github tools stay removed.

| 상태 | 사용자 기대 |
|---|---|
| 기본 | 워크스페이스가 `<workspace-root>` 이면 Codex가 그 트리를 읽는다. |
| 빈 목록 | 워크스페이스가 없으면 Codex는 temp+read-only로 남는다. |
| 진행 | 터미널 허용을 켜면 다음 턴부터 그 루트에서 쓸 수 있다. |
| 성공 | 파일 읽기·터미널이 셸이 정한 루트에서 동작한다. |
| 오류 | temp 제한이나 허용 뒤에도 막힌 터미널이 사용자에게 거짓으로 성공하지 않는다. |
| 좁은 폭 | 워크스페이스 설정과 터미널 허용 토글이 잘리지 않는다. |

Test Coverage Map (P02)

| UC | 단위·계약 | 실 UI |
|---|---|---|
| UC-WORKSPACE-BIND-651 | paired nextain/naia-agent repository: workspace-bind.contract.test.ts + codex-app-server-provider.contract.test.ts (not files of this repository) | shell spawn cwd follows ADK path (Rust `current_dir`) | Codex와 fs 도구가 셸이 정한 작업 공간 루트에서 실행된다 |

### UC-WORKSPACE-AI-CONTEXT-AND-CONTROL (#680) — AI workspace/Herdr context awareness and terminal/UI control

AI 에이전트가 사용자가 열어둔 파일 목록(`openDocs`), 현재 활성 문서(`openFilePath`), 커서 위치(`line`, `column`, `selectedText`), 그리고 Herdr 터미널의 최근 출력(`terminalTail`)을 컨텍스트로 인지하고, 필요 시 도구를 통해 버퍼를 조회(`skill_workspace_get_terminal_output`)할 수 있다. 또한 사용자가 보고 있는 Herdr 터미널로 가시적 명령을 실행(`skill_workspace_terminal_exec`)하고, 화면 전환(`skill_workspace_set_surface`), 문서 닫기(`skill_workspace_close_file`), 스페이스 포커스(`skill_workspace_focus_space`)를 제어할 수 있다.

| 상태 | 사용자 기대 |
|---|---|
| 기본 | 워크스페이스 문서가 열려 있거나 Herdr가 실행 중일 때 AI가 열린 파일, 커서 위치, 터미널 출력을 컨텍스트로 전달받는다. |
| 빈 목록 | 열린 문서가 없고 Herdr 터미널 출력이 없을 때 빈 목록/null로 안정적으로 표현되며 오류를 일으키지 않는다. |
| 진행 | 터미널 명령 실행이나 버퍼 조회 중 UI가 멈추지 않고 실시간으로 반영된다. |
| 성공 | AI가 가시적 터미널에 명령을 보내면 Herdr 화면이 포커스되고 PTY에 명령이 전송되어 실행 결과가 화면에 나타난다. 뷰어/Herdr 전환 및 탭 닫기가 즉시 반영된다. |
| 오류 | 유효하지 않은 파일 경로, PTY 미초기화, 존재하지 않는 스페이스 ID 지정 시 적절한 오류 메시지를 반환하고 크래시되지 않는다. |
| 좁은 폭 | 좁은 폭에서도 워크스페이스 도구 및 화면 전환 버튼, 탭 닫기가 레이아웃 깨짐 없이 동작한다. |

Test Coverage Map (P02)

| UC | 단위·계약 | 실 UI |
|---|---|---|
| UC-WORKSPACE-AI-CONTEXT-AND-CONTROL | `packages/shell/src/apps/workspace/__tests__/herdr-workspace-bridge.test.tsx`, `packages/shell/src/lib/__tests__/model-facing-tools.contract.test.ts` | `packages/shell/src/apps/workspace/__tests__/herdr-workspace.test.tsx`, `Terminal.tsx`, `Editor.tsx` | AI가 작업 공간·Herdr 상태를 알고 터미널과 화면을 제어한다 |

### UC-WORKSPACE-OPEN-FILE-EDIT-687 — AI edits the open editor file with per-edit approval

- **Actor**: 사용자, AI 에이전트(Naia)
- **Preconditions**: 워크스페이스 앱이 활성화되어 있고 편집기에 파일이 하나 열려 있음.
- **Main Flow**:
  1. 사용자가 워크스페이스 편집기에 파일을 열고 Naia에게 내용 수정을 요청한다.
  2. Naia가 `skill_workspace_edit_open_file`을 호출한다.
  3. 편집기 상단에 변경 diff 미리보기 패널(OpenFileEditReview)과 카운트다운 타이머(50초)가 나타난다.
  4. 사용자가 변경 내용을 확인하고 '승인' 버튼을 누른다.
  5. 파일이 디스크에 저장되고 편집기 버퍼가 갱신되며, 에이전트에게 applied 결과가 반환된다.
- **Alternates**:
  - **거절(Reject)**: 사용자가 '거절' 버튼을 누르거나 Escape 키를 누르면 아무것도 저장하지 않고 rejected 반환.
  - **시간초과(Timeout)**: 50초 동안 응답이 없으면 패널이 닫히고 저장 없이 rejected 반환.
  - **파일 전환(Switched)**: 승인 대기 중 다른 탭으로 전환하거나 문서를 닫으면 저장 없이 rejected 반환.
  - **불일치(Stale)**: 미리보기 생성 후 디스크나 편집기 내용이 바뀌면(sha256 불일치) 저장하지 않고 stale 반환.
  - **거부(Denied)**: 민감 경로(`.env`, `id_rsa`, `data-private` 등)나 naia-settings, 또는 1MB 초과 파일은 검토 창 없이 denied 반환.
  - **Herdr 비활성(Herdr down)**: Herdr 터미널 스냅샷이 없어도 열린 파일 컨텍스트는 정상 전달된다(herdr=null).

| 상태 | 사용자 기대 |
|---|---|
| 기본 | 워크스페이스 편집기에 열린 파일에 대해 수정을 요청하기 전까지는 편집기 상태가 유지된다. |
| 빈 목록 | 열린 파일이 없으면 도구 호출 시 아무것도 수정할 수 없으며 명확한 안내를 반환한다. |
| 진행 | diff 미리보기 패널이 표시되고 남은 시간 카운트다운(초)이 1초 간격으로 갱신되며, 승인 전까지 디스크 쓰기는 발생하지 않는다. |
| 성공 | 사용자가 승인하면 변경사항이 디스크에 기록되고 편집기 내용이 갱신되며 applied 상태를 수신한다. |
| 오류 | 파일이 stale 상태이거나 민감 경로/1MB 초과로 거부(denied)되면 오류 안내를 표시하고 디스크를 변경하지 않는다. |
| 좁은 폭 | 좁은 창(900px)에서 편집기 영역 안에 승인/거절 버튼과 카운트다운, diff 영역이 잘리지 않고 온전히 표시된다. |

Test Coverage Map (P02)

| UC | 단위·계약 | 실 UI | 확인하는 것 |
|---|---|---|---|
| UC-WORKSPACE-OPEN-FILE-EDIT-687 | `packages/shell/src/apps/workspace/__tests__/open-file-edit.test.ts`, `packages/shell/src/apps/workspace/__tests__/herdr-workspace-bridge.test.tsx`, `packages/shell/src/apps/workspace/__tests__/open-file-edit-review.test.tsx`, `packages/shell/src/apps/workspace/__tests__/workspace-app-registry.test.tsx`, Rust `agent_open_file_tests` | `packages/shell/e2e/687-open-file-edit.spec.ts` | 열린 파일만 편집 대상이 되고, 편집마다 승인/거절·시간 초과가 지켜지며, 승인된 편집만 디스크와 편집기에 반영된다 |

## UC-VOICE-SHARED-CACHE-703 — 개발·운영 인스턴스가 같은 음성 런타임을 한 번만 내려받는다 (#703)

개발 인스턴스와 운영 인스턴스가 고정 패키지 바이트(다운로드 zip, payload, NVIDIA 패키지, 모델, 기본 음성 팔레트, GPU별 엔진)를 사용자별 공유 캐시에 내용 주소로 한 벌만 두고 재사용하며, 사용자 음성·상태·로그는 각자의 모드별 데이터 홈에 격리한다.

| 상태 | 사용자 기대 |
|---|---|
| 기본 | 한쪽이 설치하면 다른 쪽은 스크립트 없이 "설치됨"으로 준비된다. |
| 빈 목록 | 캐시가 비어 있으면 처음 설치가 슬롯을 만든다. |
| 진행 | 한쪽이 설치 중이면 다른 쪽은 즉시 "다른 Naia 인스턴스가 사용 중" 안내를 받는다. |
| 성공 | 두 인스턴스가 각자의 목소리·상태를 쓰며 같은 슬롯에서 기동한다. |
| 오류 | 공간 부족 이전 건너뜀 안내, 잠금 충돌, :8910 점유, 네이티브 해시 불일치를 분명한 문구로 표시한다. |
| 좁은 폭 | 긴 경로가 든 안내도 설정 카드 안에서 줄바꿈되어 온전하게 읽힌다. |

Test Coverage Map (P02)

| UC | 단위·계약 | 실 UI |
|---|---|---|
| UC-VOICE-SHARED-CACHE-703 | `packages/shell/src-tauri/src/voice_cache.rs` tests (keys, lock, readiness, migration, retention, two-home integration) + `e2e-safe-remove.test.ts` | voice-6g E2E(e2e-tauri) — 별도 실행, 대기 |

## UC-VOICE-INSTALL-PRECHECK-700 — 준비되지 않은 음성 엔진 설치는 즉시 이유를 알려 준다 (#700)

로컬 음성 런타임 설치 프로세스 실행이나 대용량 아카이브 다운로드 전에 필수 파일(런타임 패키지 폴더, 설치 스크립트, 활성화 계약)의 존재를 사전 검사하여, 누락 시 즉시 명확한 오류 경로와 스테이징 명령 안내를 제공한다.

| 상태 | 사용자 기대 |
|---|---|
| 기본 | 파일이 다 있으면 설치가 이전과 같이 진행된다. |
| 빈 목록 | 런타임 패키지 폴더가 없으면 즉시 폴더 경로와 스테이징 방법을 표시한다. |
| 진행 | 확인은 프로세스·내려받기 전에 끝나 진행 표시가 멈춘 채 남지 않는다. |
| 성공 | 확인 통과 뒤 설치 로그와 진행 이벤트가 기존대로 동작한다. |
| 오류 | 스크립트·계약 없음, E2E 명시 번들 불완전 → 없는 경로·부족 항목·해결 방법이 설정 화면과 naia.log 에 같은 문구로 표시된다. |
| 좁은 폭 | 긴 경로가 들어간 오류 문구도 설정 카드 안에서 줄바꿈되어 전부 읽힌다. |

Test Coverage Map (P02)

| UC | 단위·계약 | 실 UI |
|---|---|---|
| UC-VOICE-INSTALL-PRECHECK-700 | packages/shell/src-tauri/src/lib.rs `voxcpm2_installer_precheck_tests` | 해당 없음 — 음성 런타임을 띄우지 않는 Rust 경로; 실 설치 E2E(e2e-tauri voice-6g)는 수동·대기 |

## UC-CHAT-MARKDOWN-FIDELITY-683 — 채팅 본문이 원문 마크다운 그대로 보인다 (#683)

assistant 응답의 굵은 글씨·괄호·따옴표·목록 항목이 감정 태그 정리 뒤에도 원문 그대로 표시되고, 영어 무대 지시 `(smiles)`·`*sighs*`만 지워지며 아바타 표정에 쓰인다.

| 상태 | 사용자 기대 |
|---|---|
| 기본 | assistant 응답의 굵은 글씨, 괄호, 따옴표, 목록 항목이 원문 마크다운 그대로 표시된다. |
| 빈 목록 | 태그만 있는 응답은 빈 본문으로 표시된다. |
| 진행 | 스트리밍 중 닫히지 않은 `**`·괄호도 지우지 않고 보존한다. |
| 성공 | 영어 무대 지시만 지워져 아바타 표정에 쓰이고, 본문 마크다운은 온전히 렌더링된다. |
| 오류 | 무대 지시로 오인할 수 있는 비영어·괄호 내용은 지우지 않고 보존한다. |
| 좁은 폭 | 굵은 글씨·목록이 줄바꿈되어도 잘리지 않고 온전하게 표시된다. |

Test Coverage Map (P02)

| UC | 단위·계약 | 실 UI |
|---|---|---|
| UC-CHAT-MARKDOWN-FIDELITY-683 | `packages/shell/src/lib/vrm/__tests__/expression.test.ts`: 굵은 글씨·괄호·따옴표·목록·들여쓰기 보존, 영어 무대 지시만 제거; `packages/shell/src/components/__tests__/ChatMarkdown.test.tsx`: 정리 뒤 strong·목록 항목 렌더링 | `packages/shell/e2e/chat-tools.spec.ts`: 실 채팅 UI에서 굵은 글씨와 목록 세 항목 표시, `**` 노출 없음 |

## UC-MEMORY-SURFACING-692 — 작은 LLM이 관련 기억·지식을 떠올린다 (#692)

사용자는 설정의 기억(Memory) 탭에서 작은 LLM(small LLM) 설정을 확인하고 선택할 수 있다. 기본값은 Naia 계정의 `gpt-5.4-nano`이며, 음성 엔진을 쓰지 않아 GPU 여유가 있을 때 로컬 Ollama 또는 vLLM을 선택하거나, 떠오름 기능을 끌 수 있다. 상태 안내 줄은 켜짐(Naia 계정 과금 / 로컬 / 자체 호스트), 작은 LLM 없음, 상속된 과금 제공자로 인한 자동 끔, Naia 게이트웨이 미준비(pending gateway) 상태를 명확히 설명한다. 사용자의 명시적 선택이나 Naia 로그인 없이는 어떠한 과금도 발생하지 않는다. 에이전트는 백그라운드에서 다음 답변 턴을 위해 관련 기억과 지식을 떠올리고 사실을 추출한다. 로그인하지 않은 상태의 로컬 폴백 설계는 #693에서 다루며, 음성/GPU 자동 전환은 후속 과제다.

이 절의 nano 기본값은 기존 동작이다. 0.2.5의 목표와 기존 선택 보존은 [기존 기억 설정과의 관계](requirements.md#기존-기억-설정과의-관계)를 따른다.

| 상태 | 사용자 기대 |
|---|---|
| 기본 | Naia 로그인 시 작은 LLM 기본값으로 Naia `gpt-5.4-nano`가 설정되며 상태 안내에 켜짐과 과금 계정이 명시된다. |
| 빈 목록 | 모델이 지정되지 않았거나 로그인되지 않은 경우 "작은 LLM 없음: 떠오름 꺼짐"으로 정직하게 안내되고 과금되지 않는다. |
| 진행 | 로컬 주소와 모델명을 입력하거나 라디오를 전환하는 즉시 설정이 반영되며 UI가 멈추지 않는다. |
| 성공 | 로컬 Ollama/vLLM 또는 Naia 모델 선택이 `llmRoles.memory`와 `memorySurfacing`에 정상 영속되고 상태 줄에 반영된다. |
| 오류 | 게이트웨이에 모델이 아직 없거나 네트워크 단절 시에도 전체 앱이 멈추지 않고 적절한 상태(준비 대기 또는 켜짐)로 동작한다. |
| 좁은 폭 | 좁은 설정 창에서도 작은 LLM 선택 라디오, 입력 필드, 상태 안내가 잘리지 않고 접근 가능하다. |

Test Coverage Map (P02)

| UC | 단위·계약 | 실 UI |
|---|---|---|
| UC-MEMORY-SURFACING-692 | `packages/shell/src/lib/llm/__tests__/surfacing.test.ts`: LLM 선택 판정·주소 정규화·설정 쓰기·상태 라인; `packages/shell/src/lib/slots/__tests__/settings-slots.contract.test.ts`: Naia 로그인 기본값 및 명시 역할 유지 계약; `packages/shell/src/components/__tests__/SmallLlmSection.test.tsx`: 6개 렌더링/상태/영속 시나리오 (a~f) | `packages/shell/e2e/memory-settings.spec.ts`: 실 UI 설정 탭 작은 LLM 섹션 및 Ollama 모델 영속; E2E(실 셸): 루크 수동 확인 대기 |

## UC-MEMORY-THRESHOLD-693 — 작은 LLM 없이도 관련 기억만 떠오르고, 기억 도구는 늘 있다 (#693)

사용자는 로그인 여부나 작은 LLM 설정과 무관하게 "점수 문턱만 쓰기"(`memorySurfacingJudge: "threshold"`)를 직접 선택할 수 있으며, 이때 떠오름에 작은 LLM을 부르지 않아 비용이 발생하지 않는다. 기억 사실 추출 모델(`llmRoles.memory`)은 재설정되거나 변경되지 않고 그대로 유지된다. 작은 LLM이 없거나 로그인하지 않은 상태에서도 점수 문턱(threshold) 방식으로 관련 기억이 떠오르는 상태를 확인하고, 떠오름 민감도(3단계: 덜 자주 0.88 · 보통 0.86 · 더 자주 0.84, `memorySurfacingLevel`)를 조절할 수 있다. 임베딩이 없거나 꺼진 경우(`memoryEmbeddingProvider: "none"`)에는 관련도를 잴 수 없어 떠오름이 꺼지지만, AI가 필요할 때 기억 도구로 찾을 수 있음을 명확히 안내한다. 떠오름을 끈 상태(`memorySurfacing: "off"`)에서도 자동 회상만 일어나지 않을 뿐 기억 도구(`skill_memory_recall`)는 항상 AI에게 노출되어 직접 조회가 가능하다 (루크 2026-09-23 원칙: 기억 도구 유지, 기억 저장은 자동 유지). 모델 노출 도구 유지 목록(keep-list)에는 읽기 전용인 `skill_memory_recall`이 추가되어 사용자가 떠오름을 끄더라도 기억 기능은 온전히 활용된다. 떠오름을 끈 뒤에도 작은 LLM 없이 다시 켤 수 있다(점수 문턱 선택지).

| 상태 | 사용자 기대 |
|---|---|
| 기본 | 작은 LLM이 없거나 미로그인 시, 또는 사용자가 "점수 문턱만 쓰기"를 선택한 경우 점수 문턱 방식(기본 문턱 0.86)으로 떠오름이 켜지고, 상태 줄에 문턱과 비용 없음(또는 선택 문구)이 표시된다. 사실 추출 모델은 변경되지 않는다. |
| 빈 목록 | 임베딩이 없는 경우(키워드 검색만 가능) "임베딩이 없어 관련도를 잴 수 없습니다"로 정직하게 안내되고 기억 도구 안내가 표시된다. |
| 진행 | 민감도 라디오(덜 자주 / 보통 / 더 자주) 선택 시 즉시 로컬 상태가 전환되고 `memorySurfacingLevel` 설정이 영속된다. |
| 성공 | 떠오름을 끄면 상태 줄에 "알아서 떠오르지 않습니다"와 함께 기억 도구 사용 가능 안내가 표시되며, 민감도 그룹은 숨겨진다. 기억 도구 안내는 모든 상태에서 상시 노출된다. |
| 오류 | 유효하지 않은 민감도 값이나 설정 누락 시에도 기본값("normal", 0.86)으로 안전하게 폴백 동작한다. |
| 좁은 폭 | 좁은 화면에서도 작은 LLM 라디오, 민감도 라디오 그룹, 상태 줄, 기억 도구 안내 힌트가 줄바꿈되어 잘림 없이 접근 가능하다. |

Test Coverage Map (P02)

| UC | 단위·계약 | 실 UI |
|---|---|---|
| UC-MEMORY-THRESHOLD-693 | `packages/shell/src/lib/llm/__tests__/surfacing.test.ts`: 새 상태(on-threshold user-choice/off-no-embedding/off-disabled), 판정자(judge) 선택 및 사실 추출 역할 불변성, 민감도 3단계 문턱 읽기·쓰기; `packages/shell/src/lib/__tests__/model-facing-tools.contract.test.ts`: `skill_memory_recall` keep-list 포함 및 허용 계약; `packages/shell/src/components/__tests__/SmallLlmSection.test.tsx`: 점수 문턱 상시 노출 및 선택 영속, 선택 상태 텍스트, 민감도 라디오, 꺼짐 시 숨김, 상시 기억 도구 힌트 렌더링 | `packages/shell/e2e/memory-settings.spec.ts`: 실 UI 설정 기억 탭 점수 문턱 상태 표시, 민감도 선택 영속, 꺼짐 전환 및 도구 힌트 노출, memorySurfacingJudge 영속; E2E(실 셸): 루크 확인 대기 |

## UC-NVA-MOTION — NVA 플레이어 Live2D식 몸 움직임과 몸을 따라가는 머리 층 (#714)

사용자가 NVA 외모를 고르면 캐릭터가 가만히 있을 때도 천천히 숨 쉬며 조금씩 흔들린다. 말을 시작하고 끝낼 때도 움직임이 튀지 않고 이어진다. 움직임 줄이기 설정을 켠 사용자에게는 움직이지 않는다.

| 상태 | 사용자 기대 |
|---|---|
| 기본 | 기본값으로 움직인다. 두 시각의 프레임에서 머리 영역이 움직인다. |
| 꺼짐 | `motion:false`면 프레임이 시간에 따라 변하지 않는다(클립 자체 변화 제외). |
| 잘못된 값 | 필드 단위로 기본값을 쓴다. |
| 전환 | 대기→발화→대기 전환 앞뒤로 움직임 위상이 이어진다(각도 연속). |
| 움직임 줄이기 | 멈춘다. |
| 좁은 폭 | 캔버스가 작아도 비율대로 움직이고 잘리지 않는다. |
| 머리 위치표 | 있으면 옮겨지고, 없거나 잘못되면 고정이다. |

Test Coverage Map (P02)

| UC | 단위·계약 | 실 UI |
|---|---|---|
| UC-NVA-MOTION | `packages/shell/src/lib/avatar/__tests__/nva-procedural-motion.test.ts`: motionAt 값과 주기/연속성, parseMotionSpec 필드별 검사/false/누락, sliceGeometry 좌표 계산 위아래 일치, parseHeadTrack/프레임 번호/유효성, faceBboxToRect 위치표 적용; `packages/shell/src/lib/avatar/__tests__/prebaked-renderer.test.ts`: spec null 기존 그리기 일치 및 모션 그리기; `packages/shell/src/lib/avatar/__tests__/nva-layered-player.test.ts`: 오프스크린 모션 합성 및 head_track 적용 | `packages/shell/e2e/nva-motion.spec.ts`: 실 캔버스 기본 움직임(두 시각 머리 픽셀 차이), reducedMotion 에뮬레이션 차이 없음, 좁은 폭 잘림 없음 |



## UC-THINKING-LEVEL-709 — 생각 세기 설정(끔/낮음/높음) (#709)

사용자는 설정에서 생각 세기(끔/낮음/높음, 기본값 "끔")를 선택할 수 있다. 생각 세기는 세 개의 라디오 분절 버튼(`role="radiogroup"`)으로 제공되며, 키보드 좌우 화살표 키로 이동 및 선택할 수 있다. 선택 즉시 설정이 영속되고, 설정 탭 전체 저장(`handleSave`) 시에도 `thinkingLevel`과 `enableThinking`이 보존된다. 채팅 전송 시 선택된 세기와 불리언 플래그가 에이전트에 명시적으로 전달되며(끔인 경우에도 명시 전달), 생각을 켠 상태에서는 답변 생성 중 생각(Reasoning) 아코디언이 접힌 상태로 스트리밍 및 표시된다.

| 상태 | 사용자 기대 |
|---|---|
| 기본 | 기본값은 끔("off")이며 생각(추론) 단계 없이 빠르게 답변한다. |
| 빈 목록 | 해당 없음 — 세 가지 선택지(끔/낮음/높음)가 고정 제공된다. |
| 진행 | 라디오 버튼을 선택하는 즉시 반영되며, 생각을 켠 상태로 대화 시 답변 생성 중 생각(Reasoning) 아코디언이 접힌 상태로 표시된다. |
| 성공 | 라디오 선택 즉시 설정이 영속되고 전체 저장 시에도 두 필드가 유지된다. 채팅 전송 시 `thinking.level`과 `enableThinking`이 에이전트로 명시적 전달된다. |
| 오류 | 선택은 다른 설정과 같은 저장 경로(로컬 설정 + 설정 파일)를 쓰며, 이번 변경은 저장 실패 알림을 따로 두지 않는다(기존 체크박스와 같음). 잘못되었거나 없는 값은 읽을 때 "off"(옛 `enableThinking: true` 는 "low")로 정규화된다. Ollama `/api/show` 응답이 없거나 실패하면 기존 off/on 요청을 유지하고 미지원 안내를 띄우지 않는다. `thinking.values: [false]`일 때만 해당 요청을 끄고 안내하되 저장한 라디오 선택은 바꾸지 않는다. |
| 좁은 폭 | 360px 등 좁은 화면에서도 3개 라디오 분절 버튼과 Ollama 미지원 안내가 잘리지 않고 온전하게 접근 가능하다. |

Test Coverage Map (P02)

| UC | 단위·계약 | 실 UI |
|---|---|---|
| UC-THINKING-LEVEL-709 | `packages/shell/src/lib/__tests__/config.test.ts`: 마이그레이션(`resolveThinkingLevel`) 및 기본값; `packages/shell/src/components/__tests__/SettingsTab.test.tsx`: 라디오 선택 및 키보드 화살표 이동, handleSave 영속; `packages/shell/src/components/__tests__/ChatArea.test.tsx`: thinking 명시 전달; `src/test/uc1-shell-compat.contract.test.ts`: 루트 core 어댑터 전달; `packages/shell/src-tauri/src/agent_grpc.rs`: proto 변환; [naia-agent src/test/uc1-ollama-provider.contract.test.ts](https://github.com/nextain/naia-agent/blob/main/src/test/uc1-ollama-provider.contract.test.ts): Ollama `/api/show` 변환·캐시·실패 폴백 | `packages/shell/e2e/thinking-settings.spec.ts`: 설정·요청 모양; `packages/shell/e2e/ollama-settings.spec.ts`: `[false]` 상태 안내, 저장값 유지, ARIA·키보드·360px 좁은 폭 |
| UC-CREDITS-DISPLAY | `packages/shell/src/lib/__tests__/credits.test.ts`: 달러 × 1,000 크레딧 환산 한 곳; `packages/shell/src/components/__tests__/CostDashboard.steam.test.tsx`, `packages/shell/src/components/__tests__/AboutSection.steam.test.tsx`, `packages/shell/src/components/__tests__/OnboardingWizard.steam.test.tsx`, `packages/shell/src/components/__tests__/AppBar.test.tsx`: Steam판·판정 실패 시 결제·후원·웹 스토어 진입점 숨김; `packages/shell/src/lib/voice/__tests__/live-pricing.test.ts`: 음성 요금은 게이트웨이 시간당 행만 쓰고 없으면 금액 생략 | 실기 Steam 데포 빌드 확인은 릴리스 절차에서 한다 |

## UC-APP-MANIFEST-V2 — 앱 매니페스트 v2 스키마 및 legacy 프로필 호환 (#735)

앱 작성자가 v2 매니페스트(`manifest_version: 2`)를 선언하여 앱을 배포하거나, 기존 구형 매니페스트(`manifest_version` 미선언) 앱을 설치·실행할 때의 동작이다.
- 앱 작성자는 사용자 누름에 따른 클립보드 쓰기가 필요할 때 `permissions`에 `clipboard.write`를 선언한다. 읽기 권한은 제공하지 않는다.
- 앱 작성자는 `manifest_version: 2`, `context`, `skills[]`, `permissions`, `host_permissions`, `optional_permissions`, `requires[]`, `help`, `data_use`, `publisher`, `keepAlive`, 도구별 `exported` 등 v2 명세를 선언할 수 있다.
- v2 매니페스트 앱은 설치 시 엄격한 유효성 검사(`validate_manifest`)를 거치며, 알 수 없는 권한 선언, `context` 길이 상한 초과(800자), 도구 이름 명명 규칙 위반(`skill_` 접두사 누락 또는 중복), `host_permissions` 없는 `browser`/`login-handoff` 권한 선언이 발견되면 설치가 즉시 거부된다.
- 기존 구형(legacy) 앱(`manifest_version` 없음 또는 1)은 동일한 검사에서 경고(warning)만 남기고 설치와 실행이 기존과 동일하게 유지된다(동작 변화 없음).
- 알 수 없는 최상위 매니페스트 키는 v2·legacy 모두 경고(Warning)를 기록하며 설치를 차단하지 않는다. 셸 예약 키(`htmlEntry`, `iconSvg`)가 app.json에 있더라도 경고만 기록되고 무시되며, `extra` 필드는 IPC 직렬화에서 제외(`skip_serializing`)되어 셸이 채우는 값을 덮어쓰지 않는다. PR-1 은 `context` 필드 문자열만 제한하며, `context.md` 파일 길이 측정은 경로 가두기(절대 경로·`..`·심볼릭 링크 거부)와 함께 PR-6 에서 다룬다.
- `keepAlive: false`가 선언된 앱은 Rust/TS 역직렬화 및 AppDescriptor 등록에서 보존되어, 앱 전환 시 언마운트 정책이 정상 적용된다.

| 상태 | 사용자/앱 작성자 기대 |
|---|---|
| 기본 | v2 매니페스트(`manifest_version: 2`)로 선언된 유효한 앱은 정상적으로 설치·등록되며, 셸에 profile: "v2"로 인식된다. |
| legacy 호환 | `manifest_version`이 없는 legacy 앱(예: Naia Slides 0.1.0 `app.json`)은 profile: "legacy"로 인식되어 기존과 완전히 동일하게 로드·실행된다. |
| 진행 | 앱 설치 시 `validate_manifest` 검사가 수행된다. v2에서 오류가 없으면 설치가 완료된다. |
| 성공 | v2 선택 필드(`context`, `skills`, `permissions`, `host_permissions`, `optional_permissions`, `requires`, `help`, `data_use`, `publisher`, `keepAlive`, `exported`)가 Rust에서 TS까지 손실 없이 전달된다. `keepAlive: false` 앱은 언마운트 설정이 보존된다. |
| 오류 | v2 앱에서 알 수 없는 권한, 800자 초과 context, 잘못된/중복 도구 이름, host_permissions 누락 시 설치가 거부되고 명확한 에러 메시지가 반환된다. legacy 앱은 경고 로그만 남기고 설치가 계속된다. 알 수 없는 필드는 양쪽 모두 경고만 남긴다. |
| 좁은 폭 | 해당 없음 (매니페스트 스키마 및 로더 계약). |

Test Coverage Map (P02)

| UC | 단위·계약 | 실 UI |
|---|---|---|
| UC-APP-MANIFEST-V2 | `packages/shell/src-tauri/src/app.rs` tests: `slides_package_public_app_json_reads_as_legacy_profile`, `manifest_v2_full_fields_roundtrip`, `keep_alive_false_preserved_in_manifest`, `validate_manifest_unknown_permissions_rule`, `validate_manifest_context_length_limit_rule`, `validate_manifest_tool_naming_and_duplicates_rule`, `validate_manifest_browser_requires_host_permissions_rule`, `validate_manifest_unknown_keys_warns`, `validate_manifest_warns_on_shell_reserved_keys`, `shell_filled_fields_cannot_be_overridden_by_app_json`, `list_installed_from_root_shell_filled_fields_cannot_be_overridden_by_app_json` (설치 거부는 테스트가 아니라 `app_install`/`app_install_store`가 `IssueLevel::Error`에서 거부하는 코드 경로로 처리); `packages/shell/src/lib/__tests__/app-loader.test.ts`: `app-loader > loadInstalledApps` (`"keeps installed apps alive by default so state survives app switches"`, `"respects an explicit keepAlive:false opt-out in the manifest"`, `"assigns profile 'legacy' when manifest_version is absent"`, `"assigns profile 'v2' and maps v2 fields when manifest_version is 2"`); `packages/shell/src/lib/__tests__/app-permissions.test.ts`: `app-permissions` (`"matches the Rust KNOWN_PERMISSIONS list in app.rs exactly"`, `"identifies known and unknown permissions correctly"`) | `e2e/467-slide-presenter.spec.ts`, `e2e/slides-sidecar.spec.ts` 무회귀 통과 |

> e2e `slides-sidecar.spec.ts:251` 은 이 PR 이전부터 실패하는 항목(스펙의 `convertFileSrc` 목이 `127.0.0.1`→`localhost` 치환을 하지만 Playwright 기본 호스트가 이미 `localhost` 라서 iframe 과 호스트가 같은 출처가 됨; 이 PR 과 무관).

## UC-PROJECT-APP-SELECT-OPEN-756-S1 — 체크아웃의 프로젝트를 찾아 앱에서 연다 (#756 단계 1)

사용자는 naia-pj-adk 체크아웃을 선택하고 셸의 프로젝트 앱에서 그 체크아웃의 `projects/*`를 확인한다. `_template`과 `_template-local`은 목록에서 제외한다. 이름·ID·repository로 검색할 수 있다. 각 프로젝트의 `project.yaml`에서 중첩된 `project.id`, `project.repository`, `project.issue_tracker`를 읽고, 표시 이름이 없으면 ID를 이름으로 사용한다. 다른 최상위 설정은 목록 읽기에 영향을 주지 않으며 별도 profile 설정 파일을 요구하지 않는다. 사용자가 프로젝트를 선택하면 앱 안에서 프로젝트 제목을 확인하고 세 탭(코딩 에이전트·대시보드·내부 이슈)을 오가며 각 화면의 빈 상태를 볼 수 있다. 목록이 비었거나 설정을 읽지 못하면 무엇이 비었거나 잘못됐는지와 다음 조치를 안내한다. 모든 발견·읽기는 선택한 체크아웃 경계 안에서만 이뤄진다. 단계 1은 프로젝트 앱의 화면 뼈대만 제공하며 Workspace/Herdr 런타임, PTY, 코딩 작업자 API를 시작하거나 연결하지 않는다.

| 상태 | 사용자 기대 |
|---|---|
| 기본 | 선택된 체크아웃과 프로젝트 선택 안내가 보인다. 프로젝트를 선택하면 프로젝트 제목과 세 탭이 표시된다. |
| 빈 목록 | 유효한 프로젝트가 없으면 빈 상태와 다른 체크아웃 선택 또는 프로젝트 설정 확인이라는 다음 조치가 표시된다. 템플릿 프로젝트는 목록에 나타나지 않는다. |
| 진행 | 체크아웃 안의 프로젝트와 필요한 설정 파일을 읽는 중임을 표시하며 중복 선택이나 빈 성공 화면으로 오인시키지 않는다. |
| 성공 | 선택한 프로젝트 제목이 세 탭 모두에서 유지되고, 각 탭은 단계 1의 접근 가능한 빈 상태를 표시한다. |
| 오류 | `project.yaml`이 없거나 잘못되었거나 `project.id`가 없거나 읽히지 않으면 영향을 받은 프로젝트를 열지 않고 파일과 복구 조치를 안내한다. |
| 좁은 폭 | 체크아웃 선택·프로젝트 목록·세 탭과 상태 안내가 좁은 창에서도 잘리지 않으며 키보드로 탐색할 수 있다. |

Test Coverage Map (P02)

| UC 상태·행동 | Vitest 파일·그룹 | 실 UI Playwright 파일·그룹 |
|---|---|---|
| 선택된 체크아웃에서 중첩 메타데이터를 읽고 `_template`, `_template-local` 제외 | `packages/shell/src-tauri/src/project_catalog.rs` — `lists_projects_and_excludes_both_templates`; `packages/shell/src/apps/projects/__tests__/project-catalog.test.ts` — `describe("Project catalog — F-01")`의 유효 목록 사례 | `packages/shell/e2e-tauri/specs/project-catalog-native.spec.ts` — `reads nested project metadata, ignores unrelated settings, and excludes templates`; `packages/shell/e2e/project-app.spec.ts` — `test.describe("Project app — stage 1")`의 검색·선택 사례 |
| 읽는 중 표시, 프로젝트 열기, 세 탭에서 선택 유지 | `packages/shell/src/apps/projects/__tests__/ProjectsApp.test.tsx` — `describe("ProjectsApp — F-01")`의 로딩·선택·열기 사례 | `packages/shell/e2e/project-app.spec.ts` — `test.describe("Project app — stage 1")`의 프로젝트 열기·세 탭 빈 상태 사례 |
| 빈 목록, 누락·잘못된 설정, 복구를 위한 다음 조치 | `packages/shell/src-tauri/src/project_catalog.rs` — `empty_projects_directory_returns_an_empty_catalog`, `reports_missing_and_malformed_project_configuration`; `packages/shell/src/apps/projects/__tests__/project-catalog.test.ts` — `describe("Project catalog — F-01")`의 빈 목록·각 설정 오류 사례 | `packages/shell/e2e-tauri/specs/project-catalog-native.spec.ts` — `reads nested project metadata, ignores unrelated settings, and excludes templates`; `packages/shell/e2e/project-app.spec.ts` — `test.describe("Project app — stage 1")`의 빈 목록·설정 오류와 다음 조치 사례 |
| 키보드 조작, 탭 의미·상태, 좁은 화면 | `packages/shell/src/apps/projects/__tests__/ProjectsApp.test.tsx` — `describe("ProjectsApp — F-01")`의 탭 키보드·접근성 사례 | `packages/shell/e2e/project-app.spec.ts` — `test.describe("Project app — stage 1")`의 키보드·좁은 화면 사례 |

## UC-PROJECT-APP-SINGLE-OPEN-756-S2 — naia-adk에서 프로젝트 하나를 열고 전환한다 (#756 단계 2)

사용자는 셸에 저장된 naia-adk의 `projects/`에서 프로젝트를 검색한다. 경로가 저장되지 않았거나 유효하지 않을 때만 naia-adk 폴더를 한 번 선택하고, `projects/` 검증에 성공한 뒤 경로를 저장한다. 카탈로그는 1단계와 직계 2단계 후보 루트를 이름이나 색인 등록 여부로 거르지 않고 탐색하며 밑줄로 시작하는 디렉터리와 심볼릭 링크는 제외한다. `projects/<프로젝트>/project.yaml`의 중첩 `project.id`가 비어 있지 않은 항목을 프로젝트로 표시한다. 색인이 없거나 읽을 수 없고 형식이 잘못된 경우에도 탐색을 계속하며 색인 경로와 사유를 오류 행으로 보인다. 후보가 없으면 필요한 프로젝트 메타데이터와 설정에서 naia-adk 경로를 재설정하는 방법을 안내한다. 프로젝트를 열면 검색과 목록이 사라지고 현재 프로젝트 이름과 ‘다른 프로젝트 열기’가 있는 작은 머리줄, 코딩 에이전트·대시보드·내부 이슈의 세 탭만 표시한다. 탭을 바꾸면 프로젝트별 상태를 저장하고, 다른 프로젝트를 열거나 셸을 다시 시작해도 각 프로젝트의 마지막 탭과 마지막 프로젝트를 복원한다. 단계 2의 세 탭은 빈 화면이며 코딩 에이전트·대시보드·내부 이슈 공급원을 연결하지 않는다.

| 상태 | 사용자 기대 |
|---|---|
| 기본 | 저장된 naia-adk 경로가 있으면 폴더 질문 없이 카탈로그를 읽는다. 경로가 없거나 열리지 않을 때는 폴더를 한 번 묻고, 성공적으로 검증한 뒤에만 저장한다. |
| 목록 | 프로젝트 ID와 naia-adk 기준 상대 출처를 보여 주고 이름·ID·repository·출처로 검색한다. 체크아웃을 선택하거나 바꾸는 단계는 없다. |
| 진행 | 카탈로그를 읽는 중임을 알리고 중복 선택을 막는다. |
| 프로젝트 열기 | 목록과 검색이 사라지고 작은 머리줄, 세 탭과 현재 탭의 빈 화면만 표시한다. 프로젝트별 탭 상태를 저장한다. |
| 전환 | ‘다른 프로젝트 열기’에서 목록을 다시 열고 선택 즉시 전환한다. 목록에서 돌아오기를 선택하거나 목록을 취소하면 현재 프로젝트와 탭으로 복귀한다. |
| 재시작·복구 | 셸 재시작 때 마지막 프로젝트와 탭을 복원한다. 프로젝트가 없어졌거나 상태를 읽지 못하면 없는 앱 항목을 만들지 않고 목록에서 다시 고르게 한다. 저장 경로 오류는 다시 선택과 설정의 naia-adk 경로 재설정 안내를 제공한다. |
| 오류·잘림 | 상대 경로와 사유를 표시한다. 전체 순회 항목 및 표시 행 200개, `project.yaml` 64 KiB 상한을 알리고 초과 파일 수와 크기를 표시한다. |
| 좁은 폭·키보드 | 목록 검색과 세 탭을 읽고 조작할 수 있으며 탭은 방향키·Home·End를 지원한다. 앱 막대의 프로젝트 앱 항목은 하나다. |

Test Coverage Map (P02)

| UC 상태·행동 | Vitest·Rust 코드 그룹 | 실 UI Playwright |
|---|---|---|
| 이름·색인 등록 여부와 무관하게 1·2단 후보를 탐색하고 중첩 `project.id`만 프로젝트로 표시, 밑줄 템플릿·더 깊은 경로 제외; 빈 공개 색인, 미등록 체크아웃, 색인 누락·파손과 후보 없음 안내 | `packages/shell/src-tauri/src/project_catalog.rs` — `discovers_first_and_second_level_candidate_roots_and_skips_deeper_roots`, `finds_unregistered_project_format_in_fresh_public_adk_layout`, `reports_a_missing_index_without_blocking_data_driven_discovery`, `reports_a_malformed_index_when_no_project_candidates_exist`, `skips_underscore_candidate_roots_at_both_supported_depths`, `lists_only_projects_with_nested_id_and_reports_relative_metadata_errors` | `packages/shell/e2e/project-app.spec.ts` — saved path / catalog scan, `shows index repair guidance when no project metadata candidates exist`; `packages/shell/e2e-tauri/specs/project-catalog-native.spec.ts` — `Project catalog native IPC — #756 stage 2` |
| 저장 경로 우선, 경로 없음·무효·취소 복구, 검증 후 경로 저장 | `ProjectsApp.test.tsx` — `loads the saved ADK catalog directly`, `asks once for naia-adk`, `shows path recovery`, `shows a path error`; `project-catalog.test.ts` — `scans the configured naia-adk path` | `project-app.spec.ts` — saved path, first selection, canceled selection |
| 프로젝트 한 개 열기, 검색 숨김, 다른 프로젝트 열기·취소 복귀, 프로젝트별 탭 저장·복원 | `ProjectsApp.test.tsx` — `opens one project at a time`, `restores the last project and stage`, `returns to the opened project`; `project-session.test.ts` — save/load and malformed state | `project-app.spec.ts` — one-at-a-time switch, cancel return, shell reload |
| 마지막 프로젝트 부재 복구와 고정 앱 막대 항목 | `ProjectsApp.test.tsx` — `shows a recovery notice`, single built-in app registration | `project-app.spec.ts` — one `data-app-id="projects"` entry after discovery and switching |
| 상대 오류 경로, 밑줄·심볼릭 제외, 행·순회·YAML 크기 상한과 잘림 | `project_catalog.rs` — symlink, invalid metadata, max entries, oversized metadata tests; `project-catalog.test.ts` — response limits and safe source path | `project-app.spec.ts` — metadata error and truncation notices |
| 키보드 접근성과 좁은 화면 | `ProjectsApp.test.tsx` — accessible tabs and key navigation | `project-app.spec.ts` — narrow viewport and arrow-key tabs |

## UC-PROJECT-APP-LOCAL-756-S3 — 선택 프로젝트의 세 칸을 로컬에서 사용한다 (#756 단계 3)

사용자는 프로젝트 앱에서 한 번에 프로젝트 하나를 열고, 코딩 에이전트·대시보드·내부 이슈를 사용한다. 코딩 에이전트 작업 폴더는 카탈로그가 확인한 프로젝트 어댑터 루트와 `project.repository`의 마지막 경로 조각으로 계산한 `<project-adapter root>/checkouts/<repository-name>/`로 한정한다. 경로·출처·clone을 정확히 검증할 수 없거나 checkout이 없으면 시작하지 않고, 개인 절대 경로가 아닌 기대 상대 경로·원인·복구 안내를 보여준다. 다른 프로젝트나 현재 셸 작업 디렉터리로 폴백하거나 clone을 자동 생성하지 않는다.

사용자는 `claude`, `codex`, `muse`, `opencode` 네 고정 앱 중 실행할 것을 고른다. 셸은 고정된 실행 파일 이름을 현재 기기의 `PATH`에서 찾고 앱 ID별 고정 인자만 사용한다. 사용자 입력·프로젝트 경로·메타데이터를 실행 파일이나 인자로 전달하지 않는다. 앱을 시작하면 확인된 checkout에서 전용 PTY를 연다. 실행 중에는 중단 버튼으로 해당 프로젝트와 앱의 PTY를 종료할 수 있다. 창을 닫거나 앱이 종료될 때도 모든 프로젝트 PTY와 자식 프로세스를 정리한다. 프로젝트 A에서 B로 전환하면 A의 PTY를 숨겨 계속 실행하고 B의 PTY만 표시·입력 대상으로 삼는다. A로 돌아오면 A 세션에 다시 붙는다. 다른 프로젝트의 PTY ID·입력·출력은 섞이지 않는다. 셸 재시작 뒤 생존과 소유권을 확인하지 못한 PTY는 실행 중으로 표시하거나 입력 대상으로 쓰지 않는다. 재시작 뒤 복구 방식은 D48의 미확정으로 둔다.

OpenCode를 시작할 때 셸은 빌드 인스턴스의 Naia 게이트웨이 주소와 `naia-settings/config.json`의 주 모델 선택을 전달한다. 현재 메모리에 이미 있는 게이트웨이 모델 메타데이터가 선택 모델의 도구 지원과 운영 상태를 확인하면 그 모델을 쓰고, 메타데이터가 없거나 확인되지 않으면 `deepseek-v4-flash`를 쓴다. OpenCode에만 셸의 보안 저장소에서 읽은 Naia 키를 `NAIA_GATEWAY_KEY` 환경 변수로 전달하고, `OPENCODE_CONFIG_CONTENT` 본문은 `{env:NAIA_GATEWAY_KEY}` 참조만 담는다. OpenCode 설정 파일·인증 파일·사용자 전역 설정은 쓰지 않는다. 키가 없으면 OpenCode를 시작하되 Naia 환경 설정은 전달하지 않고 로그인 안내를 표시한다. 게이트웨이 주소가 허용 규칙을 통과하지 못해도 키와 설정을 전달하지 않는다. Naia 로그인·로그아웃으로 자격이 바뀌면 실행 중인 OpenCode PTY만 종료하며, 다음 시작은 새 자격으로 만든다. 다른 코딩 앱의 PTY는 유지한다.

대시보드와 내부 이슈 주소는 선택 프로젝트의 `project.yaml`에 있는 `dashboard_url`과 `issues_url`에서 각각 읽는다. 값이 없거나 비면 해당 칸은 빈 상태와 설정 안내를 보여준다. 절대 `http://` 또는 `https://`가 아닌 주소와 형식이 잘못된 주소는 열지 않고 오류·설정 안내를 표시한다. `repository`, GitHub, 제품 URL이나 고정 주소로 대체하지 않는다. 유효한 주소는 Browser 앱의 WebView와 분리된 프로젝트 전용 WebView에서 연다. 탐색은 처음 검증한 scheme·host·port 출처 안으로 제한하며 다른 출처의 링크와 리다이렉트는 차단한다. Browser의 기존 URL·로그인·표시는 프로젝트 탭을 오가도 유지된다.

| 상태 | 사용자 기대 |
|---|---|
| 기본·선택 | 선택 프로젝트와 세 칸이 유지된다. 코딩 에이전트에는 네 고정 선택지만 있고, 사용자가 선택한 앱을 명시적으로 시작한다. 프로젝트 앱은 앱 막대에 하나만 있다. |
| checkout 오류 | 출처·루트·repository 이름 또는 checkout의 안전한 연결을 검증할 수 없거나 checkout이 없으면 agent spawn이 없다. 기대 상대 경로, 오류 이유, 프로젝트 설정 또는 checkout 복구 방법을 안내한다. 다른 폴더·clone으로 대체하지 않는다. |
| 앱 실행 오류 | 고정 실행 파일을 `PATH`에서 찾을 수 없거나 실행 경계를 검증할 수 없으면 시작하지 않는다. 설치 안내는 `PATH에서 찾을 수 없음`으로 표시된 앱을 가리키며, 실행 가능하거나 실행 중인 선택 앱이 없다고 읽히지 않는다. UI·프로젝트 메타데이터·임의 앱 ID·임의 인자·셸 문자열은 실행 입력이 되지 않는다. |
| OpenCode Naia 연결 | 현재 게이트웨이 모델 메타데이터가 주 모델의 도구 지원과 운영 상태를 확인하면 `naia/<모델>`을 기본으로 고른다. 사용자 전역·프로젝트 설정의 에이전트별 모델보다 Naia 모델이 우선하며 내장 `build`, `plan`, `general`, `explore`가 같은 모델을 쓴다. 메타데이터가 없거나 부적합하면 `naia/deepseek-v4-flash`로 연다. 키와 설정 본문은 OpenCode 프로세스 환경 변수에만 전달하고 설정 파일에는 저장하지 않는다. |
| OpenCode 로그인 필요·주소 오류 | Naia 키가 없으면 OpenCode는 계속 실행하고 화면에 로그인 필요 안내를 보인다. 신뢰 목록 밖의 주소면 Naia 키·설정 변수를 전달하지 않는다. 기존 설정 파일이나 `auth.json`은 바꾸지 않는다. |
| Naia 로그인·로그아웃 | Naia 인증 정보가 바뀌면 실행 중 OpenCode만 중단하고 다음 시작 때 새 인증을 사용한다. Claude·Codex·Muse 세션은 영향을 받지 않는다. |
| 진행·실행·중단 | 시작 중에는 진행 상태를 보인다. 실행 후 선택 프로젝트의 전용 PTY에서 출력·키 입력·크기 변경이 동작한다. 중단 버튼은 현재 프로젝트 세션만 정지하고 종료 이벤트 뒤 종료 상태를 보인다. 창 닫기·앱 종료는 남은 프로젝트 PTY와 자식 프로세스를 정리한다. 실행 오류는 다시 시도할 수 있는 상태로 안내한다. |
| 프로젝트 전환 | A→B에서 A는 숨긴 채 유지되고 B만 현재 연결된다. A→B→A 복귀 시 A 세션에 다시 연결되며 프로젝트 간 출력과 입력이 섞이지 않는다. |
| 셸 재시작 | 검증되지 않은 세션은 실행 중으로 보이지 않고 입력도 받지 않는다. 세션 재부착 또는 새 세션 결정은 D48 미확정에 남긴다. |
| 주소 누락·빈 값 | 각 칸에 빈 상태와 해당 `project.yaml` 키 설정 안내를 표시한다. 대체 주소나 자동 보정은 없다. |
| 주소 오류 | 상대 경로·호스트 없는 URL·`file:`·`javascript:`·`data:`·기타 잘못된 주소는 열리지 않고 오류·복구 안내를 표시한다. |
| WebView·Browser | 설정한 주소와 같은 scheme·host·port 출처만 프로젝트 전용 WebView에서 탐색한다. 다른 출처는 차단하고 출처만 기록한다. Browser 앱의 URL·로그인·표시와 iframe/CSP 동작은 바뀌지 않는다. |
| 수업 문서·초기화 | `docs_dirs`의 Markdown 목록과 본문을 표시하고, 로딩이 10초를 넘으면 복구 가능한 오류와 Refresh를 제공한다. 수업 초기화는 확인 대화상자 승인 뒤 mock IPC를 호출하고 성공 알림을 표시한다. Naia 로그인 안내는 초기화 상태와 구분되는 고유 선택자로 식별한다. 로컬 Markdown 링크·이미지 경로는 셸의 별도 워크스페이스 파일 권한으로 다시 제한되므로, 프로젝트 체크아웃 경로 전달은 보류한다. |
| 키보드·좁은 폭 | 세 칸과 오류·빈 상태를 좁은 창에서 읽고 조작할 수 있고 탭·버튼의 키보드 조작과 선택·진행·오류의 접근성 상태를 확인할 수 있다. |

Test Coverage Map (P02)

| UC 상태·행동 | Vitest·Rust 파일/그룹 | 실 UI Playwright 파일/그룹 |
|---|---|---|
| 선택 프로젝트의 adapter root와 `project.repository` 마지막 조각으로 checkout 계산; 누락·모호한 루트·빈 조각·traversal·절대 경로·없음·symlink·경계 이탈 차단; 상대 경로 오류와 복구 안내, backend spawn 0건 | `packages/shell/src/apps/projects/__tests__/project-catalog.test.ts` — 기존 프로젝트 카탈로그 그룹과 stage 3 checkout 사례; `packages/shell/src-tauri/src/project_catalog_runtime.rs` — `resolve_project_checkout` 단위 사례; `packages/shell/src-tauri/src/project_agent_pty.rs` — checkout 검증 실패 뒤 PTY spawn 차단 사례 | `packages/shell/e2e/project-app.spec.ts` — `shows safe checkout recovery guidance when the agent start is rejected` mock IPC 오류 표시 사례; 이 mock은 backend spawn 부재의 증거가 아니다 |
| 네 고정 앱 ID→실행 파일·고정 argv, `PATH` 탐색, 미설치·알 수 없는 ID·임의 인자·셸 메타문자 거부, `pty_create` 문자열 경로 미사용, 설치 안내와 선택 앱 상태 구분 | `packages/shell/src/apps/projects/__tests__/project-agent-runtime.test.ts` — 고정 앱 목록·선택·시작 계약; `packages/shell/src/apps/projects/__tests__/ProjectsApp.test.tsx` — 앱 일부·전체 미설치, 선택 앱의 PATH 상태 변경, 실행 중 선택 표시와 설치 안내 사례; `packages/shell/src-tauri/src/project_agent_pty.rs` — PATH 탐색·허용 목록·고정 argv 및 무효 입력 차단 사례 (`cargo test --manifest-path src-tauri/Cargo.toml pty`) | `packages/shell/e2e/project-app.spec.ts` — Claude만 사용 가능한 상태에서 실행 중 라디오 선택 및 설치 안내 문구 검증 |
| 프로젝트별 PTY 소유권, 각 attach/write/resize의 현재 카탈로그 authority 재확인, A→B→A 숨김·재접속·출력/입력 격리, 중단 버튼·창 닫기·앱 종료 시 프로세스 정리, 재시작 뒤 미검증 세션 비표시·입력 차단 | `packages/shell/src/apps/projects/__tests__/project-agent-runtime.test.ts` — 프로젝트별 세션·중단·종료 이벤트; `ProjectsApp.test.tsx` — 프로젝트 전환·중단 버튼; `packages/shell/src-tauri/src/project_agent_pty/lifecycle.rs` — 카탈로그 권한·중단·앱 종료 후 child/process group 소멸; `commands.rs` — authority-gated attach/write/resize/stop; 기존 `project-session.test.ts` — 프로젝트 및 탭 상태 복원 | `e2e/project-app.spec.ts` — stage 3 A→B→A·중단 UI/IPC 모의 시나리오; 실제 PTY 프로세스 소멸은 Cargo 시험으로 구분한다. |
| OpenCode Naia 환경 구성, 캐시된 주 모델·로컬 제공자 대체, 사용자 전역·프로젝트 에이전트별 모델보다 Naia 모델 우선, 내장 에이전트 네 개의 모델 고정, 설정 JSON에 키 미포함, 신뢰하지 않는 주소·키 없음에서 인증 변수 부재, JSON·argv에 키 미포함, direct와 Windows batch command 환경 유지, 변경 fingerprint에서 재시작 판단 | `packages/shell/src/apps/projects/__tests__/project-agent-runtime.test.ts` — OpenCode 시작의 게이트웨이 주소·주 모델 전달과 인증 변경 시 OpenCode만 중단; `packages/shell/src/lib/llm/__tests__/registry.test.ts` — 캐시된 모델의 도구 지원·운영 상태 선택; `packages/shell/src-tauri/src/project_agent_pty/commands.rs` — `opencode_naia_environment_uses_selected_model_and_key_reference`, `opencode_naia_environment_uses_fallback_for_local_provider`, `opencode_config_json_never_contains_the_credential_value`, 직접/`.cmd` 전달·fingerprint 시험; `packages/shell/src/apps/projects/__tests__/ProjectAgentPanel.test.tsx` — 로그인 안내; `packages/shell/src/components/__tests__/SettingsTab.test.tsx` — 로그인·로그아웃 중단 호출 | `packages/shell/e2e/project-app.spec.ts` — 로그인 키 없이 OpenCode 실행과 `role=status` 복구 문구, 좁은 폭·중단 동작 확인 |
| 로그인 callback은 보안 저장소 쓰기 뒤 `naia_auth_ready`를 알리고, `naia_auth_complete`만으로 CostDashboard가 잔액 조회·401 자격 무효화 처리를 시작하지 않음 | `packages/shell/src/components/__tests__/CostDashboard.test.tsx` — callback 뒤 준비 이벤트 전 조회 없음, 준비 이벤트 뒤 조회; `packages/shell/src/components/__tests__/AdkSetupScreen.test.tsx` — 저장 순서 뒤 준비 이벤트; `packages/shell/src/components/__tests__/OnboardingWizard.test.tsx`, `OnboardingWizard.newcore.test.tsx`, `SettingsTab.test.tsx` | CostDashboard의 인증 잔액 UI는 vitest로 확인하고 프로젝트 로그인 안내·좁은 폭은 `packages/shell/e2e/project-app.spec.ts`에서 확인 |
| `dashboard_url`·`issues_url` 각각의 정상 http/https·누락·빈 값·malformed·상대/경로·`file:`·`javascript:`·`data:` 처리; 잘못된 주소의 열기 0건·대체 URL 0건 | `project-catalog.test.ts` — URL 필드 정규화·주소 분류; `packages/shell/src-tauri/src/project_catalog.rs` — `project.yaml` 키 읽기·주소 검사; `ProjectsApp.test.tsx` — 각 칸의 빈 상태·설정 안내·오류 | `e2e/project-app.spec.ts` — stage 3 두 주소의 정상·빈 값·오류 상태와 열기 호출 확인 |
| 프로젝트 전용 WebView와 Browser WebView 분리, 프로젝트별 수명주기, open URL과 같은 scheme·host·port 출처만 허용, 다른 출처 차단·출처만 로그, iframe/CSP 변경 없음 | `packages/shell/src-tauri/src/project_webview.rs` — 프로젝트 WebView 분리·동일 출처 URL 경계 단위 사례 (`cargo test project_webview`); `packages/shell/src/apps/__tests__/browser-center-area.test.tsx` — Browser 화면 회귀 | `e2e/project-app.spec.ts` — 프로젝트 WebView IPC 경계만 검증하는 mock 기반 사례; `e2e/197-browser-login.spec.ts` — `#197 Chrome Embedding + Login E2E` Browser 회귀. **Playwright의 mock은 실제 WebView 생성·화면 표시 증거가 아니다.** 실제 native WebView 실행이 없으면 표시 검증은 미확인으로 기록한다. |
| 기본·빈 목록·진행·성공·오류·복구·키보드/ARIA·좁은 폭, 단일 프로젝트 항목과 기존 Workspace/Browser 보존 | `ProjectsApp.test.tsx` — `ProjectsApp — single opened project`; `workspace-app-registry.test.tsx`; `use-herdr-runtime.test.tsx`; `browser-center-area.test.tsx`; `packages/shell/src-tauri/src/herdr/pty.rs` — `herdr::pty` 필터의 기존 Herdr PTY 회귀 | `e2e/project-app.spec.ts` — stage 3 상태·접근성·좁은 폭; `e2e/91-workspace-app.spec.ts` — `Herdr Workspace integration`; `e2e/197-browser-login.spec.ts` — Browser 회귀 |
| 수업 문서 목록·본문의 10초 타임아웃/오류/재시도, 초기화 확인→IPC 호출→성공 알림, 알 수 없는 agent 종료 상태 안내 | `packages/shell/src/apps/projects/__tests__/ProjectDocsPanel.test.tsx` — 목록·본문 타임아웃과 Refresh 복구; `project-agent-runtime.test.ts` — 알 수 없는 attach 오류; `ProjectsApp.test.tsx` — 초기화 중 agent 상태 확인 오류 문구; `yaml_helpers.rs` — 인용되지 않은 숫자/문자 baseline ref | `packages/shell/e2e/project-app.spec.ts` — `supports class project preselection, docs panel preview, catalog reload, and class reset`; 좁은 폭 문서 패널 사례 |

P02 실행 그룹은 `packages/shell` 에서 vitest 로 `packages/shell/src/apps/projects`·`packages/shell/src/apps/workspace/__tests__/workspace-app-registry.test.tsx`·`packages/shell/src/apps/workspace/__tests__/use-herdr-runtime.test.tsx`·`packages/shell/src/apps/__tests__/browser-center-area.test.tsx` 를, Playwright 로 `packages/shell/e2e/project-app.spec.ts`·`packages/shell/e2e/91-workspace-app.spec.ts`·`packages/shell/e2e/197-browser-login.spec.ts` 를 실행하고, `cargo test --manifest-path src-tauri/Cargo.toml project_agent_pty`, `cargo test --manifest-path src-tauri/Cargo.toml herdr::pty`, `cargo test --manifest-path src-tauri/Cargo.toml project_webview`로 묶는다. 새 stage 3 테스트 case명은 구현 중인 test 파일에 정한 실제 그룹명과 결과 문서에서 일치시킨다. Native WebView가 가능한 환경에서 실제 화면 표시를 별도로 실행하지 않았다면, IPC mock·단위 테스트를 표시 증거로 계산하지 않는다.

## UC-SHELL-STUDIO-NVA-APPLY-105 — Studio 아바타를 쉘에 안전하게 적용한다 (#105, S73)

사용자는 Studio의 아바타 탭에서 `쉘에 적용`을 누른다. 링크에는 아바타 ID와 운영/개발 환경만 들어가며 쉘은 이미 로그인한 자기 계정 자격으로 고정된 HTTPS 게이트웨이에서 미리보기와 NVA를 받는다. 쉘은 아바타 이름·미리보기를 보여 주고 사용자가 확인한 뒤에만 파일을 받는다. 기존 NVA 매니페스트 검사가 실패하면 가져오거나 활성 아바타로 바꾸지 않는다. 검사와 적용이 끝나면 성공 또는 실패 이유를 보여 준다. 로그인이 없으면 로그인 안내를 보인다. Studio는 기존 `.nva` 내려받기를 작은 보조 메뉴에 남기며, 쉘이 열리지 않으면 설치 안내를 제공한다.

| 상태 | 사용자 기대 |
|---|---|
| Studio 카드 | 주 동작은 `쉘에 적용`; 보조 메뉴에는 기존 NVA 다운로드가 남는다. 생성된 `naia://studio-nva-apply` 링크에는 `avatar_id`와 `env`만 있다. |
| 쉘 꺼짐·켜짐 | 쉘이 꺼져 있으면 링크가 쉘을 새로 실행하고, 시작한 쉘이 그 링크를 바로 처리한다. 켜져 있으면 기존 창에 요청을 전달한다. 요청은 화면 이벤트 구독 이전에 도착해도 대기열에서 복구된다. 같은 아바타·환경 링크가 처리 전에 다시 오면 확인 창은 한 번만 뜬다. |
| 로그인 없음 | 게이트웨이 요청은 시작하지 않고 로그인 안내와 설정 이동 동작을 보여 준다. |
| 미리보기·확인 | 쉘은 이름과 썸네일을 표시하고 `이 아바타를 적용할까요?` 확인 전에는 다운로드하지 않는다. |
| 다운로드·검사·적용 | 고정된 HTTPS 게이트웨이만 사용하고 크기·SHA-256·ZIP 매니페스트를 검사한다. 기존 `parseNvaManifest` 및 prebaked 검사 실패 시 가져오기·선택 변경은 없다. |
| 결과 | 성공한 아바타 이름을 보여 주고 실패하면 사람이 확인할 수 있는 이유를 표시한다. 임시 다운로드 파일은 정리한다. |
| 링크 미처리 | Studio 페이지가 계속 보이면 “나이아 쉘을 설치하거나 실행해 주세요”와 설치 안내 링크가 나타난다. |

Test Coverage Map (P02)

| UC 상태·행동 | Vitest·Rust 파일/그룹 | 로컬·실 UI 증거 |
|---|---|---|
| 링크 형식·허용 호스트·비밀 파라미터·ID·환경 검증, 같은 링크 중복 | `packages/shell/src-tauri/src/studio_nva_apply.rs` — `parses_valid_studio_nva_apply_link`, `rejects_links_outside_the_registered_host`, `rejects_secret_parameters_and_duplicates`, `rejects_malformed_avatar_ids`, `same_link_twice_is_queued_once`, `full_queue_drops_oldest_and_reports_it`; `packages/shell/src/lib/__tests__/studio-nva-apply.test.ts` — confirmed gating, ordered download/inspect/import/apply, duplicate links | Linux `cargo test --lib studio_nva_apply` 로그; Windows 실기기 꺼짐·켜짐 두 경우는 별도 수락 단계 |
| 쉘 꺼짐 상태에서 링크로 쉘 실행 | `packages/shell/src-tauri/src/main.rs` — 실행 중인 쉘(단일 인스턴스 뮤텍스)이 없으면 대기 파일만 쓰고 끝내지 않고 쉘을 시작한다; `packages/shell/src-tauri/src/lib.rs` — `mutex_name_matches_tauri_identifier` | Windows 실기기 꺼짐 상태 수락 단계 |
| Studio 주·보조 버튼, 주소 생성, 타임아웃 안내·설치 링크 | `naia.land` 저장소의 studio-v2 persona 시험 studio-nva-apply.test.tsx(다른 저장소라 이 표의 실재 검사 대상 아님) — 문구·production/development 주소·보조 다운로드·안내 문구 | 로컬 개발 서버 headless Chromium 화면 확인(내부 기록) |
| 다운로드 크기·해시·매니페스트 검사 후 적용, 실패 시 적용 차단 | `packages/shell/src/lib/__tests__/studio-nva-apply.test.ts` — `waits for confirmation before downloading`, `does not download or apply until the user confirms`, `does not import or apply when manifest inspection fails`; `packages/shell/src-tauri/src/studio_nva_apply.rs` — `archive_path_escape_is_rejected`, `archive_case_insensitive_duplicate_is_rejected`, `archive_over_uncompressed_limit_is_rejected`, `archive_with_too_many_entries_is_rejected`, `archive_manifest_missing_oversized_or_not_utf8_is_rejected`, `streamed_download_over_size_limit_is_rejected`, `streamed_download_hashes_without_buffering`, `integrity_headers_are_required_and_validated`, `integrity_hash_or_size_mismatch_is_rejected` | Windows 쉘 0.2.4 설치판 확인이 실제 IPC·OS 전달 증거다. |



## UC-NVA-CAMERA-GESTURE-1022 — NVA 화면·동작과 로컬 음성 선택

사용자는 NVA 아바타를 확대·축소하고 이동한 뒤 화면 배치를 저장하거나 초기화한다. 0.2.5에서는 아바타 조작 톱니를 눌러 조작 묶음을 펼친 뒤 사용하며, 다시 누르면 접힌다. 펼침 상태는 저장된다. NVA 묶음이 제공하는 gesture는 버튼으로 실행하거나 AI 응답의 `[[gesture:key]]` 표기로 실행할 수 있다. gesture 클립은 한 번 무음 재생한 뒤 대기로 돌아가며, Shell 음성이 재생 중이면 gesture 요청은 무시한다. 대기 영상은 발화나 동작이 끝난 뒤 마지막 재생 위치에서 이어진다. gesture가 없는 묶음에는 버튼과 AI 동작 안내를 제공하지 않는다. 사용자가 로컬 음성 엔진 실행 중 TTS 제공자를 Edge로 바꿨다가 다시 local을 선택하면 선택과 저장 설정 모두 local로 돌아간다.

| 상태 | 사용자 기대 |
|---|---|
| 기본 | NVA는 1배·이동 0에서 시작한다. 휠과 확대/축소 단추는 0.5~3배에서 작동하고 이동과 함께 적용된다. VRM 카메라 조작은 기존처럼 동작한다. |
| 빈 목록 | gesture가 없는 묶음에는 동작 단추와 시스템 프롬프트 동작 안내가 없다. NVA가 활성화되지 않았을 때도 gesture 안내는 없다. |
| 진행 | wheel 확대, 이동·확대 저장, 초기화가 즉시 반영된다. gesture 버튼 또는 AI 표기는 묶음의 gesture key만 한 번 재생한다. 말하는 중 요청은 무시하고 말하기 화면을 유지한다. |
| 성공 | 저장한 확대·이동은 다시 열어도 복원된다. 발화/gesture 종료 뒤 대기는 직전 재생 위치에서 이어지고, 화면 문장과 TTS 문장에는 gesture 표기가 없다. 로컬 엔진이 이미 실행 중이어도 Edge→local 전환 결과와 저장 설정이 `naia-local-voice`다. |
| 오류 | 잘못된 확대 저장값은 1배로 정규화한다. 없는 gesture key는 무시한다. 분할되어 도착한 미완성 gesture 표기는 화면이나 TTS에 노출되지 않는다. 설정 저장 실패는 성공으로 표시하지 않는다. |
| 좁은 폭 | 확대·축소·이동·초기화와 gesture 단추가 겹치거나 잘리지 않고 키보드·스크린리더로 식별된다. |

Test Coverage Map (P02)

| UC 상태·행동 | Vitest 파일·그룹 | 실 UI Playwright |
|---|---|---|
| 기본·휠·0.5~3배 제한·이동 결합·저장·초기화·잘못된 값·좁은 폭 | `packages/shell/src/components/__tests__/VideoAvatarCanvas.test.tsx` — NVA zoom/pan actions; `packages/shell/src/lib/__tests__/ui-preferences.test.ts` — nvaZoom hydrate/patch; `packages/shell/src/lib/avatar/__tests__/camera-actions.test.ts` — zoom/action bridge; `AiControlBar.test.tsx` — accessible zoom controls | `packages/shell/e2e/nva-prebaked.spec.ts` — zoom buttons, reset, keyboard and 360px layout |
| 대기 위치 이어 재생·gesture 목록·무음 1회 재생·ended 복귀·말하기 중 무시·없는 key | `packages/shell/src/lib/avatar/__tests__/prebaked-renderer.test.ts` — idle resume and gesture action cases | `packages/shell/e2e/nva-prebaked.spec.ts` — action button and clip playback call |
| AI prompt 조건부 안내·완성/분할 gesture 파싱·표시/TTS 제거·gesture 실행 | `packages/shell/src/lib/__tests__/persona.test.ts`, `persona-disabled.test.ts` — conditional gesture instructions; `packages/shell/src/lib/avatar/__tests__/nva-gesture-trigger.test.ts` — split marker stream; `packages/shell/src/components/__tests__/ChatArea.test.tsx` — response, display and TTS routing | `packages/shell/e2e/nva-prebaked.spec.ts` — visible action list, empty gesture list and narrow layout |
| 실행 중 로컬 엔진에서 Edge→local 복귀 및 영속 | `packages/shell/src/components/__tests__/SettingsTab.test.tsx` — `SettingsTab` running local voice Edge→local case | `packages/shell/e2e/settings-slots.spec.ts` — running local provider change |

### 2026-10-25 캐릭터 카드 설정놀이 설치 앱 (`land.naia.charcard`, D81)

| Scenario | User-observable outcome | Coverage |
|---|---|---|
| **UC-CHARCARD-ROLEPLAY** | 사용자가 PNG(`ccv3`·`chara`, CRC32 검증)·JSON(V3·V2·V1)·CHARX(`.charx` ZIP `card.json` 및 내장 아이콘) 캐릭터 카드를 불러와(예시 카드 4종 기본 제공, 보관함 준비 전에는 불러오기 대기·준비 뒤 합침) 목록에서 고르고, 첫 인사와 내 이름을 정해 대화를 시작하면 카드 내용이 선택된 나이아 대화 모델에 함께 전달되어 해당 캐릭터로 연기한다. 연기 끝내기 또는 다른 앱으로의 전환(`naia-app:context-cleared`)은 문맥과 연기 중 배너를 함께 비우고, 가져온 카드는 앱 안 `role="alertdialog"` 확인 뒤에만 지우며 삭제 뒤 초점을 다음(또는 이전) 카드로 옮긴다. 잘못된 파일·손상된 PNG/CHARX·저장소 실패는 복구·재시도 단추로 안내하며 좁은 폭(390px)에서도 가로 넘침 없이 키보드로 조작한다. | `packages/shell/src/apps/charcard/__tests__/card-parser.test.ts`, `packages/shell/src/apps/charcard/__tests__/prompt-builder.test.ts`, `packages/shell/src/apps/charcard/__tests__/CharCardApp.test.tsx`, `packages/shell/src/apps/generic-installed/__tests__/GenericInstalledApp.context.test.tsx`, `packages/shell/e2e/charcard-app.spec.ts` |

Test Coverage Map (P02) — `UC-CHARCARD-ROLEPLAY`

| UC | 단위·계약 | 실 UI Playwright | 비고 |
|---|---|---|---|
| UC-CHARCARD-ROLEPLAY | `packages/shell/src/apps/charcard/__tests__/card-parser.test.ts`, `packages/shell/src/apps/charcard/__tests__/prompt-builder.test.ts`, `packages/shell/src/apps/charcard/__tests__/CharCardApp.test.tsx`, `packages/shell/src/apps/generic-installed/__tests__/GenericInstalledApp.context.test.tsx` | `packages/shell/e2e/charcard-app.spec.ts` | 기본(예시 4종 PNG/JSON 카드 목록)·진행/성공(보관함 준비 전 대기·합침, 대화 시작·연기 끝내기·앱 전환 시 연기 해제·PNG/JSON/CHARX 카드 불러오기·확인 후 지우기 및 다음 카드 초점 이동)·오류(잘못된 파일·CRC/폭탄 거부·그림 크기 초과 또는 크기 미확인 시 카드 저장과 경고·저장 실패 재시도)·키보드/ARIA(`role="alertdialog"`, Esc)·좁은 폭(390px 가로 넘침 없음) |

### 2026-12-19 SP-K 기본 캐릭터 카드 앱과 설정·역할놀이 분리 (AX 나이아 디자인개편, `minho-astra-character-1219`)

| Scenario | User-observable outcome | Coverage |
|---|---|---|
| **UC-CHARCARD-SPK** | 사용자는 '평소 성격과 말투'(설정, 저장된 평소값)와 '캐릭터 카드'(역할놀이), '아바타'(인물 `.nva`·목소리·모션), '배경화면'(장면만), '화면 테마'(UI 색), '캐릭터 테마'(인물·배경·목소리 묶음 `.naia`)가 바꾸는 범위를 앱과 설정의 안내 문구로 구분한다. 캐릭터 카드 앱(`land.naia.charcard`)은 작은 머리말(제목·보관 안내·가져오기/만들기 도구모음)과 보관함 목록을 먼저 보이고, 도움말·작품 탐색·용어 풀이는 접힌 부가 정보로 둔다. 예시·저장 카드를 고르고 미리보기(첫 인사·설명·성격·상황·로어북 수)와 시작 전에 모델에 전달되는 범위(포함 항목·잘림 여부)를 확인한 뒤 '역할놀이 시작' 한 가지 주요 동작으로 대화를 시작하고, '역할놀이 끝내기'로 평소 대화에 돌아간다. 폰에서는 목록→상세/돌아가기 흐름으로 한 번에 하나씩 보고 가로 넘침 없이 조작하며, 모든 조작점은 44CSSpx·이름 있는 초점을 둔다. '아바타 바꾸기'·'캐릭터 테마 가져오기'는 카드가 없어도 보이며 실제 관리 화면의 가져오기 동작에 초점을 맞추고 같은 카드로 돌아온다. 설정 › 페르소나는 '평소 성격과 말투' 폼을 유지하고, 위에 현재 역할 상태와 '캐릭터 카드 열기' 바로가기를 두어 기존 저장 카드 보기와 카드 편집 기능을 잃지 않는다. `.naia` ZIP 가져오기는 목록 추가와 적용을 분리해 포함 항목(인물·배경·목소리·동봉 카드)을 미리 보여 주고 명시적 확인 뒤에만 적용하며, 취소·손상·저장 실패 때는 활성 설정을 바꾸지 않고 동봉 카드는 역할 자동 시작 없이 보관만 한다. 포털 '아바타 & 테마'는 작품 둘러보기·만들기로만 이어지고 방문·다운로드만으로 개인 설정이 바뀌지 않는다. `.nva`·`.naia`를 표준 카드 파일로 표기하지 않고, iframe에서 온 검증되지 않은 데이터는 받지 않으며, 호스트 없는 단독 실행에서는 죽은 연결 단추를 보이지 않는다. 역할은 화면 이동·홈 복귀와 별개로 하나만 유지하고, 명시적 끝내기·삭제·세션 초기화 때만 풀며, 평소값은 보존 키로 되돌린다. | `packages/shell/src/apps/charcard/__tests__/CharCardApp.test.tsx`, `packages/shell/src/apps/charcard/__tests__/charcard-spk-distinction.test.tsx`, `packages/shell/src/apps/charcard/__tests__/charcard-spk-mobile.test.tsx`, `packages/shell/src/components/__tests__/SettingsTab.test.tsx (SP-K block)`, `packages/shell/src/components/__tests__/SettingsTab.spk-language.test.tsx`, `packages/shell/src/components/__tests__/CharacterThemeSettings.modes.test.tsx`, `packages/shell/src/components/__tests__/CharacterThemeSettings.naia-zip-apply.test.tsx`, `packages/shell/src/apps/__tests__/installed-app-open-settings-tab.test.ts`, `packages/shell/src/stores/__tests__/app-charcard-role.test.ts`, `packages/shell/src/lib/__tests__/effective-persona.test.ts`, `packages/shell/src/apps/generic-installed/__tests__/GenericInstalledApp.context.test.tsx` |

Test Coverage Map (P02) — `UC-CHARCARD-SPK`

- 캐릭터 테마에 기본 배경과 다른 장면이 있으면 선택된 배경과 동봉 인물의 대기 장면을 미리 본다. 장면이 없거나 읽히지 않으면 임의의 작품을 대신 보여 주지 않는다. 취소·변경·닫기 때 임시 미디어 주소가 해제되는지 ThemePreviewArtwork에서 확인한다.

- 카드 앱에서 역할놀이를 시작하고 보관함을 닫는다. 대화에서 현재 역할과 끝내기 단추를 확인한다. 보관함을 다시 열어 같은 역할이 표시되는지 확인한다. 대화에서 끝낸 뒤에는 다시 열어도 역할이 남지 않는다.
- 처음 받은 캐릭터 테마를 확인하고 한 번은 취소한다. 다시 열어 적용하면 동봉된 인물과 배경만 바뀌고 화면 테마와 평소 말투, 동봉되지 않은 목소리는 그대로 남는다. 보관함에 들어온 카드의 역할은 시작하지 않는다. 일시적인 실패 후 재시도해도 같은 테마가 늘어나지 않는다.
- 검증 경로는 아래 표와 SettingsTab.spk-language, CharacterThemeSettings.naia-zip-apply, AppMainContent.web-home-no-block, installed-app-open-settings-tab, web-settings-assets 단위 시험이다.


| UC | 단위·계약 | 실 UI Playwright | 비고 |
|---|---|---|---|
| UC-CHARCARD-SPK | `packages/shell/src/apps/charcard/__tests__/CharCardApp.test.tsx`, `packages/shell/src/apps/charcard/__tests__/charcard-spk-distinction.test.tsx`, `packages/shell/src/apps/charcard/__tests__/charcard-spk-mobile.test.tsx`, `packages/shell/src/components/__tests__/SettingsTab.test.tsx (SP-K block)`, `packages/shell/src/components/__tests__/SettingsTab.spk-language.test.tsx`, `packages/shell/src/apps/__tests__/installed-app-open-settings-tab.test.ts`, `packages/shell/src/stores/__tests__/app-charcard-role.test.ts`, `packages/shell/src/lib/__tests__/effective-persona.test.ts` | `dev:web` 실 브라우저 확인(1366×840·820×1180·390×844, 라이트·다크, 가로 넘침·가림 검사) | 기본(작은 머리말·보관함 우선·접힌 도움말·카드 선택·미리보기·모델 전달 범위 공개)·진행/성공(역할놀이 시작·끝내기·아바타/테마 가져오기 초점 연결과 카드 복귀·설정 바로가기·`.naia` ZIP 확인 후 적용)·오류(취소·손상·지원 불가·저장 실패 시 기존 설정 유지·동봉 카드 자동 시작 없음)·키보드/ARIA(명명 단추·포커스 이동·44CSSpx 터치·목록↔상세)·좁은 폭(390px 가로 넘침·가림 없음) |

## UC-NVA-ACTION-HOTKEYS-20261025 — 채팅 입력 근처에서 NVA 동작 실행

사용자는 활성 NVA 동작을 채팅 입력창 근처의 단추나 Alt+1~Alt+9로 실행한다. 단축키는 목록의 순서와 현재 아바타 동작 수에 맞춰 동작하며, 입력창에 포커스가 있어도 입력 문자를 소비한다. AI는 동작의 뜻과 대화 분위기가 맞을 때만 `[[gesture:key]]`를 응답 앞에 한 번 내보낸다. Shell은 반복을 제한하고, 음성이 켜진 응답의 AI 동작은 응답 말하기가 모두 끝난 뒤 재생한다. 이 시나리오는 UC-NVA-CAMERA-GESTURE-1022의 확대·이동·저장 및 NVA 재생 계약을 보존하면서 입력 위치·단축키·AI 사용 시점을 구체화한다.

| 상태 | 사용자 기대 |
|---|---|
| 기본 | 활성 NVA의 gesture 목록 순서대로 1~9번 단추를 채팅 입력 막대 바로 위에 표시한다. 각 단추의 툴팁과 접근성 이름에 플랫폼에 맞는 `Alt+n` 또는 `⌥n`을 표시한다. 확대·이동·초기화 단추는 아바타 오버레이에 남는다. |
| 빈 목록 | 동작 없는 NVA와 NVA가 아닌 아바타에는 동작 묶음과 AI 동작 안내가 없다. Alt+1~Alt+9는 입력을 막지 않고 아무 동작도 재생하지 않는다. |
| 진행 | 입력 textarea에 글을 입력 중이어도 Alt+1~Alt+9는 `event.code`의 `Digit1`~`Digit9`와 동작 개수로 판정하고 입력을 바꾸지 않는다. 키패드 숫자는 제외한다. 터미널 `.xterm` 포커스에서는 단축키를 넘기고, 기본 Alt+숫자 동작이 없는 CodeMirror에서는 허용한다. 반복 키·조합 키·IME 입력·Ctrl/Meta/Shift/AltGr 조합은 무시한다. |
| 성공 | 음성이 꺼진 응답의 AI 동작은 바로 한 번 재생한다. 음성이 켜진 응답은 TTS와 음성 출력이 모두 끝나고 대화가 idle인 뒤 한 번 재생한다. 직전 동작과의 제한 시간 안에는 AI가 동작을 재생하지 않으며, 수동 단추·단축키는 제한하지 않는다. |
| 오류 | 범위를 벗어난 번호, 미등록 gesture key, 없는 NVA 동작은 조용히 무시한다. 새 메시지를 실제 전송할 때(`handleSend`), 취소, 활성 아바타 교체, TTS 또는 슬라이드 낭독 인터럽트 때 대기하던 AI 동작을 버린다. 입력 초안 편집만으로는 대기 동작을 버리지 않는다. 실시간 음성 transcript는 전송된 사용자 입력으로 취급한다. gesture 표기는 스트림이 나뉘어도 화면·TTS에 노출하지 않는다. |
| 좁은 폭 | 360px 폭에서 동작 단추는 입력 막대와 겹치거나 화면 밖으로 잘리지 않고 줄바꿈한다. 동작 이름·단축키를 키보드와 스크린리더로 식별할 수 있다. |

Test Coverage Map (P02)

| UC 상태·행동 | Vitest 파일·그룹 | 실 UI Playwright |
|---|---|---|
| `Digit1`~`Digit9` 판정, Option 문자 `¡`와 code 사용, modifier/repeat/IME/AltGr/범위/키패드/xterm 경계 | `packages/shell/src/lib/avatar/__tests__/nva-action-hotkeys.test.ts` — keyboard action index and platform labels | `packages/shell/e2e/nva-prebaked.spec.ts` — focused textarea Alt+1/Alt+2 and unchanged input |
| 활성 NVA 목록 갱신, 채팅 탭 위치, 툴팁·ARIA 이름, 빈 목록, 오버레이에서 gesture 제거 | `packages/shell/src/components/__tests__/NvaGestureActions.test.tsx`, `AiControlBar.test.tsx` | `packages/shell/e2e/nva-prebaked.spec.ts` — input-adjacent buttons, no duplicate overlay group, empty actions and 360px non-overlap |
| 조건부 AI 권장 문구·label/key/단축키, 응답당 하나, 반복 제한과 수동 실행 기록 | `packages/shell/src/lib/__tests__/persona.test.ts`, `persona-disabled.test.ts`; `packages/shell/src/lib/avatar/__tests__/nva-gesture-rate-limiter.test.ts` | `packages/shell/e2e/nva-prebaked.spec.ts` — active/empty NVA action availability |
| 응답 표기 파싱, 화면/TTS 제거, TTS 꺼짐 즉시 재생, 음성 idle까지 지연, 전송된 입력·취소·아바타 교체·TTS/슬라이드 낭독 인터럽트 시 폐기, 초안 편집 시 유지, 말하는 중 수동 실행 미재생·쿨다운 미기록 | `packages/shell/src/lib/avatar/__tests__/prebaked-renderer.test.ts`, `nva-gesture-trigger.test.ts`, `nva-action-hotkeys.test.ts`; `packages/shell/src/components/__tests__/NvaGestureActions.test.tsx`, `ChatArea.test.tsx`; `packages/shell/src/components/__tests__/VideoAvatarCanvas.test.tsx` | `packages/shell/e2e/nva-prebaked.spec.ts` — live UI key dispatch and clip call |

**S-MAC-STAPLE-RETRY (#505, #809):** 출시 운영자는 Apple 네트워크 장애 시 공증된 앱·DMG의 stapler를 최대 6회 재시도한다. 인텔 앱·DMG는 승인 후 staple 또는 validate의 네트워크 오류가 6회 소진되면 경고와 작업 요약을 남기고 계속하며, arm64와 Universal 및 비네트워크 오류는 실패한다. staple 생략 시 해당 산출물의 후속 validate도 생략한다. 회귀: `packages/shell/scripts/__tests__/stapler-retry.test.sh` (성공·비네트워크·인텔 예외·arm 실패), `platform-matrix.test.ts` 워크플로 연결.

## UC-SM-01 — 메인 모델과 작은 모델을 고르고 다시 쓰기

사용자는 설정에서 대화에 쓸 메인 모델과 보조 작업에 쓸 작은 모델을 각각 확인하고 고른다. 아래는 이번 판 목표를 제품 책임자가 후보판에서 직접 확인할 순서다. 구현 2회차 수정 전 첫 나이아 계정 기본값은 메인 `deepseek-v4-flash`·작은 `gemini-3.1-flash-lite`였다. 목표 후보판에서는 제공 목록에 Terra 6.1이 있으면 가장 높은 생각 수준(`xhigh`)으로 고르고 없으면 다음으로 이용 가능한 추천 서버 모델을 고른다. 조사된 목록에서는 다음이 `solar-pro4`다([현재 동작과 목표](requirements.md#현재-동작과-이번-판-목표)). 각 시험의 기기·후보판·실제 결과를 기록하고 준비되지 않은 조건은 미실시로 남긴다. 품질 확인(QC)은 사람이 아래 행동과 기대 결과를 직접 대조하는 시험이다. 요구와 자동 시험의 연결은 [요구사항](requirements.md#기능-요구사항-fr--메인-모델과-작은-모델-025)에 둔다.

| 번호 | 시작 조건과 행동 | 기대 결과와 실패 판정 |
|---|---|---|
| **QC-SM-01** | `gpt-5.6-luna`가 모델 목록에 있는 나이아 계정과 기존 설정이 없는 새 작업 공간을 준비하고 첫 설정을 마친다. 데스크톱 설정을 열어 모델 목록이 나타날 때 메인 모델과 작은 모델을 확인한다. | 메인 칸은 제공 목록에 Terra가 있으면 Terra 6.1, 없으면 다음 추천 서버 모델을 보이고 작은 칸은 목표 후보판에서 `gpt-5.6-luna`를 보인다. 낮은 생각 수준(`low`) 적용은 자동 시험으로 확인한다. Terra의 `xhigh` 적용은 자동 시험으로 확인한다. 목록 부재·조회 실패 시 옛 기억 모델 우선과 그 설정도 없을 때의 메인 상속은 자동 시험으로 확인한다. 임의의 로컬 모델이 기본 선택되거나 두 칸이 사라지면 실패다. |
| **QC-SM-02** | 데스크톱에서 작은 모델의 추천·가격·성능 순서를 살펴보고 다른 모델을 고른다. 저장한 뒤 설정과 앱을 닫았다 다시 연다. | 고른 모델이 복원되고 메인 모델은 그대로다. 선택이 사라지거나 다른 값으로 바뀌면 실패다. |
| **QC-SM-03** | `gpt-5.6-luna`가 모델 목록에 있는 나이아 계정과 기존 설정이 없는 새 웹 작업 공간을 준비해 첫 설정을 마치고 설정을 열어 목록이 나타나면 두 칸을 확인하고 작은 모델을 고르고 저장한다. 웹을 닫았다 같은 브라우저에서 다시 열어 설정을 확인한다. | 처음 메인은 제공 목록에 Terra가 있으면 Terra 6.1, 없으면 다음 추천 서버 모델이고 작은 모델은 목표 후보판에서 `gpt-5.6-luna`를 보인다. 낮은 생각 수준(`low`) 적용은 자동 시험으로 확인한다. Terra의 `xhigh` 적용은 자동 시험으로 확인한다. 다시 열면 저장한 작은 모델이 보인다. 선택이 사라지면 실패다. |
| **QC-SM-04** | 작은 모델을 데스크톱에서 로컬 Qwen 4B로 직접 고르고 저장한 뒤 다시 연다. 웹의 작은 모델 목록도 확인한다. | 데스크톱에서 선택이 복원되고 8GB 이상 PC 안내가 보인다. 웹의 새 선택 목록에는 로컬 Qwen이 없다. 로컬이 자동 선택되거나 웹에서 새로 고를 수 있으면 실패다. |
| **QC-SM-05** | 옛 설정에 메인·보조 모델과 별도로 고른 기억 모델이 있는 사용자로 갱신 후 설정을 연다. 기억 떠오름의 꺼짐 또는 점수 문턱 선택도 다시 확인한다. | 이전 메인·보조·기억 모델과 떠오름 선택이 유지된다. 서로 바뀌거나 지워지면 실패다. |
| **QC-SM-08** | 옛 작업 공간에 메인과 기억 모델은 있고 보조 모델 설정은 없는 사용자를 준비한다. 갱신 후 `gpt-5.6-luna`가 있는 모델 목록이 나타날 때까지 설정을 열어 작은 모델과 기억 모델을 확인하고 저장 후 다시 연다. 작은 모델을 다른 값으로 고르고 저장한 뒤 앱을 다시 열어 두 값을 확인한다. | 목록이 나타난 뒤에도 작은 모델은 옛 기억 모델을 이어받고 기억 모델도 그대로 복원된다. 따로 고른 뒤에는 작은 모델만 새 값으로 바뀌며 기억 모델은 기존 값으로 남는다. Luna나 메인으로 조용히 바뀌거나 기억 선택이 사라지면 실패다. |
| **QC-SM-07** | 폰 폭 약 390픽셀에서 키보드를 연결하고 일반 진입 경로로 웹을 열어 설정에 들어간다. 탭 키로 메인 모델 선택기에 초점을 옮겨 목록을 열고 다른 값을 고른다. 다시 탭으로 작은 모델 선택기에 가서 목록을 열고 다른 값을 고른다. 저장한 뒤 설정과 웹을 닫았다 같은 브라우저에서 다시 열어 두 값을 확인한다. | 두 칸이 위아래로 놓이고 글자·선택지와 초점 표시가 잘 보인다. 키보드로 두 선택기에 들어가 각각 값을 바꾸고 저장할 수 있으며 다시 열어도 두 선택이 유지된다. 초점이 갇히거나 조작이 가려지거나 값이 사라지면 실패다. |

작은 모델 실패 뒤 메인 재시도와 로컬 실패 복구는 직접 재현할 수 있는 준비·관찰 수단이 확정되지 않아 사실 추출과 압축 각각 자동 시험 `IT-SM-06`·`IT-SM-07`로 확인한다. 두 시험에서 호출 횟수·승인·기록과 복구 결과를 검증한다.

### Test Coverage Map (P02) — UC-SM-01

단위 시험·통합 시험·종단 시험과 직접 확인 번호, 준비·경로·통과 기준·상태는 [요구별 시험 계획](requirements.md#요구별-시험-계획--메인-모델과-작은-모델)을 따른다. `UT-SM-SHELL-THINK-01`은 데스크톱 Rust의 네 생각 수준과 미지정·알 수 없는 값 및 legacy boolean 전달을 검증한다. `IT-SM-SHELL-PAIR-01`은 에이전트·기억 커밋과 정규화 proto SHA 일치 및 불일치 거절을 검증한다. 실제 브라우저 OPFS와 폰 정상 진입 시험은 작성 전이다. 에이전트·기억의 추출·압축 격리 시험과 셸 페어 시험은 각각 별도다. 위 QC는 자동 시험 결과로 대신하지 않는다.

| 시나리오 | 확인하는 것 | 시험 파일 | 상태 |
|---|---|---|---|
| UC-SM-01 | 메인·작은 모델 기본값(Terra `xhigh`, Luna `low`), 옛 기억 모델 상속, 저장 뒤 복원, 웹 로컬 모델 제외 | `small-model.test.ts`, `smallmodel-persistence.test.ts`, `smallmodel-import.integration.test.tsx`, `SettingsTab.test.tsx` | 부분 검증 |

## UC-TRANSFER-01 — 이관 묶음 왕복과 검증

사용자는 웹에서 사용하던 사용자 파일과 기억을 동일한 이관 묶음으로 앱에 옮기고 다시 읽는다. 묶음의 파일별 해시와 기억·대화 수를 확인하며, 잘못된 묶음은 대상 파일을 쓰기 전에 거절한다.

웹에서 설정 → 기억 내보내기를 누르면 이관 기능을 불러오고 ZIP을 내려받는다. 앱 저장 연결과 가져오기 화면은 후속 회차에 제공한다.

| 시험 | 조건과 기대 결과 | 시험 파일 | 상태 |
|---|---|---|---|
| UC-TRANSFER-01 | 이관 묶음 왕복의 해시·목록·기억·대화 수 일치와 잘못된 묶음 거절 | `archive.test.ts`, `policy.test.ts`, `manifest.test.ts`, `entry.test.ts` | 부분 검증 |
| UC-WEB-025-I18N-824 | 웹 화면 문구가 로케일 키·`t()`로 14개 언어에 나오고, 로케일 밖 ko/en 분기가 없음 | `packages/shell/src/lib/__tests__/i18n-web-strings.test.ts`, `packages/shell/src/lib/__tests__/i18n-user-facing.test.ts` | 검증 |
| UT-TRANSFER-01 | 정상 자료를 묶고 풀어 모든 파일의 해시와 목록·기억·대화 수가 같다. 웹과 앱 대역이 같은 자료를 읽는다. | `archive.test.ts` | 부분 검증 |
| UT-TRANSFER-02 | 경로 거슬러 오르기·절대 경로·중복·심볼릭 링크를 각각 거절한다. | `policy.test.ts`, `archive.test.ts` | 부분 검증 |
| UT-TRANSFER-03 | 과도한 압축률, 파일 수·파일별·전체 크기 상한 초과를 각각 거절한다. | `manifest.test.ts`, `archive.test.ts` | 부분 검증 |
| UT-TRANSFER-04 | 변조된 해시와 목록에 없는 파일 또는 빠진 파일을 거절한다. | `manifest.test.ts`, `archive.test.ts` | 부분 검증 |
| UT-TRANSFER-05 | 비밀 경로와 설정 안 비밀 필드가 든 가져오기를 거절하고 내보내기 설정에서는 필드를 재귀 제거해 개수만 요약한다. | `policy.test.ts`, `archive.test.ts` | 부분 검증 |
| UT-TRANSFER-06 | 기억 store의 facts 배열과 필수 필드를 검사하고 store가 없으면 웹 장기 기억 없음으로 표시한다. | `policy.test.ts`, `archive.test.ts` | 부분 검증 |
| UT-TRANSFER-07 | 이름 규칙과 명시 허용 목록으로 중첩 설정의 비밀을 제거하며 같은 필드가 든 ZIP은 쓰기 없이 거절한다. | `policy.test.ts`, `archive.test.ts` | 검증 |
| UT-TRANSFER-08 | 일반 파일은 조각 처리로 생성·2회 검증을 실행하고 중간 오류에서는 임시 자리를 버린다. 해석 파일은 별도 한도 안에서 전체 해석한다. | `archive.test.ts` | 검증 |
| UT-TRANSFER-09 | AgentFact 필수 필드 누락과 타입 오류는 쓰기 없이 거절한다. | `policy.test.ts`, `archive.test.ts` | 검증 |
| UT-TRANSFER-10 | 브라우저 내보내기 어댑터가 작업 공간 파일로 ZIP을 만들고 설정 비밀을 지우며, ZIP 생성이 실패하면 임시 ZIP을 버린다. | `entry.test.ts` | 검증 |
| UT-TRANSFER-11 | 해석 파일의 64 MiB 경계와 중앙 목록 한도를 생성·가져오기에서 검사하고 거절 시 쓰지 않는다. | `archive.test.ts` | 검증 |
| UT-TRANSFER-12 | 설정 화면은 클릭 전 이관 진입점을 불러오지 않는다. | `SettingsTab.test.tsx` | 검증 |
| UT-TRANSFER-13 | 다운로드 후 예약 정리, 다음 내보내기 전 잔여 파일 정리와 실패 즉시 정리를 확인한다. | `entry.test.ts` | 검증 |
| UT-TRANSFER-14 | 대용량 일반 파일 생성·가져오기와 한도 가까운 기억 파일 왕복의 메모리를 측정한다. | `archive.test.ts` (`UT-TRANSFER-14 large archive memory measurements`) | 검증 |

## UC-WEB-025-I18N-824 — 웹 화면의 언어 일관성

사용자는 선택한 언어로 웹 파일 탐색기, 알림 설정, 로그인·계정 상태, 음성 지원 안내, 저장소 상태와 배경 이름을 읽는다. PR #824에서 추가한 문구는 공통 `t()`와 14개 로케일을 거치며, 한국어 외 새 문구는 영어를 사용한다. PR 이전 문구와 미번역 baseline은 유지한다.

| 상태 | 검증 매핑 |
|---|---|
| 기본 | `i18n-web-strings.test.ts`, `AppBar.test.tsx`: 모든 로케일의 키와 설정 닫기 이름 |
| 빈 목록 | `web-file-tree-path.test.tsx`, Playwright 실 `WebWorkspace`: 빈 OPFS 탐색기 |
| 진행 | `WebPushSettings.test.tsx`, Playwright: 권한 요청 중 버튼 비활성 |
| 성공 | `WebPushSettings.test.tsx`, `web-storage-persist.test.ts`: 구독·저장소 상태와 수치 보간 |
| 오류 | `WebPushSettings.test.tsx`, Playwright: 미지원·권한 거부 후 재시도 가능 |
| 좁은 폭 | Playwright 실 컴포넌트와 CSS, 360px: 주요 버튼·상태·구독 정보의 가로 넘침 검사 |

P04 증거는 `codex-runs/824-i18n/result.md`와 같은 디렉터리의 `tmp/`에 기록한다. Rust·IPC 계약 변경은 없다.

## UC-KIOSK-KNOWLEDGE-S1 (2026-11-05)

IR 방문자는 시연 깃발을 켠 웹판에서 넥스테인·나이아·성장·철학·가능성을 묻는다.
공개용 원고를 로컬 컴파일한 KB를 OPFS에 미리 넣고 데스크톱과 같은 knowledge search/ask 도구로 답변 근거를 제공한다.
숫자는 기준일과 함께 설명하고 계획은 계획으로 구분한다. 비공개 재무·고객·개인 정보는 번들에 포함하지 않는다.

P02 Test Coverage Map: `kiosk-demo/knowledge.test.ts` — 20문항 관련 카드 검색, 원고/KB 민감 패턴 검사,
컴파일 재현, 정상·빈 검색·오류·영속 config·다른 scope·깃발 OFF 무쓰기/명령 차단.
`e2e/kiosk-knowledge.spec.ts` — 실제 브라우저 OPFS 시드·명령·재읽기.
UI 컴포넌트/CSS/Rust 변경 없음; 화면 상태·좁은 폭 검토는 기존 UI 계약을 보존한다.

S1 기존 Worker 앵커 보충: 브라우저 Worker의 읽기 전용 도구·OPFS 스냅샷·대화 relay·로컬/계정 provider 경로는 시연 OFF에서 보존한다.
검증: 기존 web-runtime/web-worker 단위 시험과 S1 실제 Worker skill-list probe. 새 지식 실행기만 깃발 ON에서 추가한다.

S1 P04 결과: 관련 Vitest 52/52, Kiosk+Worker 72/72, Chromium ON/OFF OPFS 격리 시험 각각 통과.
기존 화면의 입력·문구·레이아웃·ARIA를 바꾸지 않는 내부 지식 backend 변경으로 검토했다.
빈 결과/근거 없음·저장 실패/재시도·동시 시드·컴파일 성공은 단위 시험으로 확인했다.
전체 Shell suite는 별도 실패가 남아 있으며 음성·실 공급자 대화·운영 배포는 S5/S7 통합 검증 범위다.

## UC-KIOSK-MEMORY-S2 (2026-11-05)

키오스크 투자자는 기본 기억 저장으로 앞 대화와 호칭 게스트님을 새로고침 후에도 회상한다. 일반 웹판은 기존 동작을 유지한다. S3 첫 화면은 `packages/shell/src/lib/kiosk-demo/memory.ts`의 `resetKioskMemory()`를 기다린 뒤 새 대화를 시작한다. 진행 중인 응답은 먼저 취소하고 대화 UI/session도 새로 시작해야 하며, 초기화 뒤 페이지 재로딩으로 이전 Worker와 프롬프트를 폐기하는 방식을 권장한다. 이 함수는 기억만 지우고 로그인·지식·설정은 보존한다. 초기화는 기존 기억·회상을 지우고 게스트 호칭만 남긴다.

Test Coverage Map (P02): `packages/shell/src/lib/kiosk-demo/memory.test.ts` — OPFS 재접속 후 게스트·앞 사용자 발화 회상, 실제 agent handler 턴 전 recall/턴 후 save, 깃발 off의 네 명령 차단·저장 없음, 백업 암호화/복원/잘못된 암호·손상 실패 원자성, 삭제·초기화·진행 중 저장 fencing, 동시 저장. UI/Rust/컴포넌트/CSS 변경 없음: 시각·좁은 폭/키보드 상태는 기존 UI 계약 유지이며 이 작업의 검증 대상은 저장 포트다.

S2 public function contract (conform gate):
```ts
export function createKioskMemory
export function handleKioskMemoryCommand
export function resetKioskMemory
```

## UC-WEB-KIOSK-S3 — 지나 시연 입장 (2026-11-05)

투자자·손님은 시연 웹 주소에서 로그인/온보딩 없이 지나와 대화를 시작한다.
`isKioskDemo()`일 때만 빌드 환경의 시연 전용 계정을 브라우저에 넣는다.
열쇠가 없거나 유효하지 않으면 기존 로그인 여부와 무관하게 ‘시연 열쇠 없음’으로 멈춘다.
입장 전에는 대화/발화하지 않는다. ‘들어가기’를 누르면 게스트님 인사와 대화 화면을 연다.
첫 화면·대화 화면의 ‘처음으로’는 응답을 취소하고 S2 기억 초기화를 기다린 다음 새 대화와 페이지 재로딩으로 입장 화면에 복귀한다. 실패하면 오류를 표시하고 재시도를 허용한다.
P02 통합: kiosk-demo.spec.ts에서 입장·인사·지식 도구 호출·새로고침 후 기억·처음으로 초기화와 360px 주요 행동을 검증한다. 준비/빈 목록/오류 상태는 S3 기존 시험을 유지한다.

### Test Coverage Map — S3

| 상태 | 검증 | 시험 |
|---|---|---|
| 기본 | 지나/게스트/님/존댓말/친절한 안내, 로그인·온보딩 생략, 입장 전 무발화 | kiosk-demo.test.ts, KioskDemoGate.test.tsx, kiosk-demo.spec.ts |
| 빈 목록 | 새 브라우저 ADK 설치·기본값 영속 후 입장 가능 | kiosk-demo.test.ts, kiosk-demo.spec.ts |
| 진행 | 준비 중 상태 안내, 중복 입장 방지 | KioskDemoGate.test.tsx |
| 성공 | 클릭 한 번 뒤 인사 1회·기존 TTS 파이프라인·대화 진입 | KioskDemoGate.test.tsx, kiosk-demo.spec.ts |
| 오류 | 누락/잘못된 열쇠는 차단, 저장 실패는 안전한 안내·재시도 | kiosk-demo.test.ts, KioskDemoGate.test.tsx, kiosk-demo.spec.ts |
| 좁은 폭 | 360px에서 버튼·제목·안내 순서, 키보드 포커스·ARIA | kiosk-demo.spec.ts |
| 깃발 꺼짐 | 일반 웹판 페르소나·로그인·온보딩·부팅 경로 보존 | kiosk-demo.test.ts, KioskDemoGate.test.tsx |

웹 전용 변경이며 Rust/Tauri 배선 변경은 없다. 실 계정/BC250 발화는 S5/S7 운영 수용에서 검증한다.


P04 통합(#824): `e2e/kiosk-demo.spec.ts`의 결정론 공급자 fixture는 입장·인사 → 회사 질문 → 실제 지식 도구 호출과 카드 결과 → 재로딩 후 시스템 프롬프트의 게스트/앞 질문 회상 → 처음으로 → 새 방문자의 앞 질문 미회상을 검증한다. `entry.test.ts`는 취소/저장 완료 대기와 실패 시 세션·페이지 보존, KioskDemoGate/ChatArea 시험은 중복 초기화 차단과 안전한 오류/재시도를 검증한다. 로컬 preview와 캡처 3장의 시각 검토를 수행했다. ‘처음으로’ 초기화 시 OPFS 기억(`kiosk-store.json`)뿐 아니라 OPFS 대화 기록 파일(`conversations-guest/chat-*.jsonl`)까지 함께 삭제해 이전 방문자 대화가 남지 않게 한다. 단, 시연 전용 계정 열쇠(`naia-remote-key`)는 다음 방문자도 같은 키오스크 시연 계정을 써야 하므로 보존한다. 앞 방문자가 ‘처음으로’를 누르지 않고 자리를 떠난 경우에는 무응답 자동 초기화 기준 시간(`KIOSK_VISIT_IDLE_TIMEOUT_MS`, 기본 3분)이 지나면 대화 화면에서 자동 초기화하거나 다음 ‘들어가기’ 때 방문 기록(OPFS 기억·대화 JSONL)을 먼저 비우고 새 방문으로 시작하며, 유효 방문 시간 안의 새로고침(F5) 뒤 재입장에서는 OPFS 대화 기록과 기억(사용자 발화 및 지나 답변 에피소드)을 복원한다.

## UC-WEB-KIOSK-S4 — 지나 실사 아바타 구멍 제거·키오스크 아바타 전환·대화 창 확장 (2026-11-05)

투자자·손님이 키오스크 시연판(`isKioskDemo() === true`)의 대화 화면에 들어가면 기본 나이아 대신 **실사 지나 아바타**(`avatarProvider: "naia-video-avatar"`, `nvaModel: "jina"`)가 표시된다.
지나 번들 클립(`packages/shell/public/nva/jina/clips/idle.webm`, `talking-ko.webm` 및 대응 `.stacked.mp4`)은 원본(`jina-idle.webm` 8초, `jina-talking-ko.mp4` 21초)을 `nextain/naia-anyllm` `7ff576ce`(`9842d242` 구멍 막기·배경색 거름 포함) `studio_nva_matting.py`로 CPU 후처리해 팔과 몸 사이·다리 사이 배경 구멍 0(`nva_matting_hole_measure.py` 측정 `bad_clips: 0`, `hole_frames: 0`)을 만족한다.
또한 시연판 대화 화면에서는 대화 창(`.naia-overlay` / `.naia-chat-area` / `.naia-chat-wrapper` / `.chat-messages`)을 넓히고 높여 긴 답변이 위로 잘리지 않고 스크롤로 끝까지 읽히며, 아바타도 대화 창에 가려지지 않고 함께 보인다.
시연 깃발이 꺼지면(`isKioskDemo() === false`) 일반 웹판의 기본 아바타와 레이아웃은 그대로 유지된다.

### Test Coverage Map — S4

| 상태 | 검증 | 시험 |
|---|---|---|
| 기본 | `isKioskDemo()` ON 시 `avatarProvider: "naia-video-avatar"`, `nvaModel: "jina"` 기본값 및 넓어진 대화 창 배치 | `kiosk-demo.test.ts`, `kiosk-demo.spec.ts` |
| 빈 목록 | 초기 워크스페이스/빈 설정에서도 키오스크 준비 후 지나 아바타(`jina`)와 인사 표시 | `kiosk-demo.test.ts`, `kiosk-demo.spec.ts` |
| 진행 | 아바타 매니페스트·클립 로딩 및 대화 스트리밍 중 레이아웃 안정 유지 | `kiosk-demo.spec.ts` |
| 성공 | 구멍 측정 `nva_matting_hole_measure.py` 구멍 0, 대화 화면에서 실사 지나 표시 + 긴 답변이 위로 잘리지 않고 스크롤 가능 (`s4-entry.png`, `s4-chat.png`) | `nva_matting_hole_measure.py`, `kiosk-demo.test.ts`, `kiosk-demo.spec.ts` |
| 오류 | 열쇠 누락/준비 실패 시 기존 S3 안전 차단·재시도 유지 | `kiosk-demo.test.ts`, `kiosk-demo.spec.ts` |
| 좁은 폭 | 360px 모바일 폭에서 기존 모바일 시트 레이아웃·버튼 가로 넘침 없음 유지 | `kiosk-demo.spec.ts` |
| 깃발 꺼짐 | `isKioskDemo()` OFF 시 일반 웹판 기본 아바타(`naia` / VRM) 및 기본 레이아웃 무변경 | `kiosk-demo.test.ts` |

## UC-WEB-KIOSK-S5 — 지나 목소리를 나이아 게이트웨이로 연결 및 8초 브라우저 폴백 (2026-11-05, 2026-11-08 갱신)

시연판(`isKioskDemo()`)에서 지나의 인사와 대화 응답은 브라우저 기본 음성 대신 나이아 게이트웨이 음성 합성(`/v1/audio/speech`, `ttsProvider: "nextain"`, `ttsVoice: KIOSK_DEMO_TTS_VOICE`)으로 합성해 재생하고(`KIOSK_DEMO_TTS_HOST` BC250 직결 시드는 쓰지 않음), 재생 시작·종료에 맞춰 아바타 입 움직임(`setSpeaking`·`setSpeakingVisual`)을 동기화한다. 일반 웹판(`!isKioskDemo()`)은 기존처럼 `browser` TTS로 유지된다.
- ‘들어가기’ 클릭 처리 안에서 동적 불러오기 뒤로 미루지 않고 즉시 `AudioContext.resume()`와 `speechSynthesis` 잠금 해제를 수행한다.
- 게이트웨이 음성 합성이 응답하지 않거나 실패하면(시간 초과 8초) 화면이 멈추지 않고 즉시 브라우저 기본 음성(`speechSynthesis`)으로 폴백해 발화와 입 움직임을 이어간다.

### Test Coverage Map — S5

| 상태 | 검증 | 시험 |
|---|---|---|
| 기본 | `isKioskDemo()`일 때 `buildKioskDemoConfigSeed()`가 BC250 직결 `vllmTtsHost` 없이 `ttsProvider="nextain"`, `ttsVoice=KIOSK_DEMO_TTS_VOICE`를 시드하고 `loadConfig()`·`ChatArea`가 이를 보존 | `kiosk-demo.test.ts`, `config-seed.test.ts`, `ChatArea.test.tsx` |
| 빈 목록 | 기존 음성 설정이 없을 때 게이트웨이 TTS 기본값이 채워지고, 사용자가 고른 `browser` 전환은 보존 | `kiosk-demo.test.ts` |
| 진행 | ‘들어가기’ 클릭 사용자 제스처 스택 안에서 즉시 `AudioContext.resume()`·`speechSynthesis` 잠금 해제 후 게이트웨이 `/v1/audio/speech` 합성 요청 진행 | `KioskDemoGate.test.tsx`, `kiosk-demo.spec.ts` |
| 성공 | 음성 응답 수신 시 오디오 재생과 함께 `setSpeaking(true)`/`setSpeakingVisual(true)` 입 움직임 동기화 및 종료 시 해제 | `synthesize.test.ts`, `sentence-pipeline.test.ts`, `kiosk-demo.spec.ts` |
| 오류 | 무응답(8초 시간 초과) 또는 HTTP 오류 시 경고 말풍선 주입 없이 브라우저 음성(`speechSynthesis`)으로 폴백하고 화면이 멈추지 않음 | `synthesize.test.ts`, `sentence-pipeline.test.ts`, `kiosk-demo.spec.ts` |
| 좁은 폭 | 1280x800 키오스크 화면 및 360px 폭에서 대화·발화 중 UI 레이아웃과 조작성 유지 | `kiosk-demo.spec.ts` |
| 깃발 꺼짐 | `isKioskDemo()`가 거짓인 일반 웹판은 `ttsProvider="browser"` 고정 및 기존 90초 로컬 음성 타임아웃·오류 처리 유지 | `kiosk-demo.test.ts`, `synthesize.test.ts`, `sentence-pipeline.test.ts` |

## UC-WEB-KIOSK-FIX — 키오스크 시연판 적대 검수 수정 (2026-11-05)

시연판(`isKioskDemo() === true`)의 적대 검수 지적 사항(1·3·4·5·6·7·8·10·11·12·13번, S5 소관 2·9번 제외)을 해결한다:
1. **WebLLM 비노출(1번)**: 시연판 깃발 ON일 때 WebLLM 공급자를 등록하지 않고 설정 목록·자동 설치·웹 워커 로컬 공급자 연결에서도 숨긴다. 일반 웹판(OFF)은 기존처럼 WebLLM이 등록·표시된다.
2. **게이트웨이 열쇠·크레딧 사전 확인(3번)**: 첫 화면에서 시연 전용 열쇠로 게이트웨이 잔액(`GET /v1/profile/balance`)을 한 번 확인해 열쇠가 틀리거나 크레딧이 0 이하면 소개 본문과 흐린 `"들어가기"` 단추를 숨기고 큰 제목 `"지금은 시연을 잠시 쉬고 있어요"`·이유 `"오늘 준비한 시연 사용량을 다 썼어요."`·다음 행동 `"부스 직원에게 말씀해 주세요."` 안내를 띄워 입장을 막는다.
3. **지식 원고 출처 분리·`safety:"block"`·기대 답 검증·민감 수치 정규식 확장(4·5·6번)**: 번들에 포함되는 `knowledge/*.md` 20개에서 사내 경로·이름이 적힌 `### 근거 파일` 절을 번들 밖 문서(`docs/progress/web-ir-kiosk-824/knowledge-sources.md`)로 옮기고, `compile()`에 `safety: "block"`을 넘겨 안전 경고를 버리지 않으며, `kb.json`과 빌드 산출물(`dist`)에 `/home/`·`minho`·`nextain-adk`가 없음을 검증한다. `eval-questions.json` 20문항의 `expectedPoints`를 `service.ask()` 및 `verify()`로 대조하고 한글 금액·지분 %·밸류에이션·투자금·순이익을 민감 수치 검사 정규식으로 차단한다.
4. **‘처음으로’ OPFS 대화 기록 삭제·무응답 방문자 격리·지나 답변 기억 저장(7·8번)**: ‘처음으로’ 초기화 시 OPFS 기억과 함께 `conversations-guest/chat-*.jsonl` 대화 파일까지 삭제하되 다음 방문자도 써야 하는 시연 열쇠(`naia-remote-key`)는 유지한다. 앞 방문자가 ‘처음으로’를 누르지 않고 떠나 무응답 기준 시간(`KIOSK_VISIT_IDLE_TIMEOUT_MS`, 기본 3분)이 지나면 자동 초기화하거나 다음 ‘들어가기’ 때 방문을 초기화해 새 방문으로 시작하고, 활성 방문 중 새로고침(F5) 시에는 인사 메시지가 기존 OPFS 대화 복원을 가리지 않도록 복원한다. `memory.ts`의 `save(userText, assistantText)`는 지나 답변도 assistant 에피소드로 저장한다(사용자 사실 승격은 하지 않음).
5. **지나 실사 클립 닫힌 배경 영역 투명화 및 대화 화면 크레딧/토큰 줄 숨김(12·13번)**: `studio_nva_matting.py` 후처리에서 닫힌 투명 영역 픽셀이 원본 단색 배경색과 가까우면 구멍으로 메우지 않고 투명으로 유지해 다리 사이·왼팔과 몸 사이의 남색 잔상을 제거한다(`nva_matting_hole_measure.py` 몸 안 구멍 0건 + 닫힌 영역 불투명 배경 픽셀 프레임 0건). 또한 시연판 깃발 ON일 때 대화 답변 아래 `"약 0 크레딧 · 0 토큰"` 사용량 줄을 숨긴다(일반 웹판 OFF에서는 그대로 표시).
6. **게이트웨이 생각 세기 값(FR-WEB-KIOSK-FIX.8)**: 방문자가 질문하면 `gpt-5.6-luna` 요청이 `reasoning_effort:"high"` 로 가서 운영 게이트웨이가 200 으로 답한다. `xhigh` 는 422 로 답이 오지 않던 결함(2026-11-06 실제 빌드 ET).

### Test Coverage Map — UC-WEB-KIOSK-FIX

| 상태 | 검증 | 시험 |
|---|---|---|
| 기본 | 시연판 ON에서 WebLLM 미등록·미표시, 대화 사용량 줄 숨김, 지나 클립 닫힌 배경 투명·몸 구멍 0 | `kiosk-demo.test.ts`, `SettingsTab.test.tsx`, `ChatArea.test.tsx`, `kiosk-demo.spec.ts`, `nva_matting_hole_measure.py` |
| 빈 목록 | 초기 OPFS에서 입장·지식 시드·대화 시작 정상 동작 | `kiosk-demo.test.ts`, `kiosk-demo.spec.ts` |
| 진행 | 게이트웨이 열쇠·크레딧 확인 중 준비 상태 표시 및 중복 입장 방지 | `KioskDemoGate.test.tsx` |
| 성공 | 게이트웨이 크레딧 유효 시 입장 허용, 20문항 `expectedPoints` `ask()`/`verify()` 통과, 활성 방문 중 새로고침 후 대화·지나 답변 기억 복원, ‘처음으로’ 및 무응답 만료 시 OPFS 대화 JSONL·기억 완전 삭제(`naia-remote-key` 유지) | `knowledge.test.ts`, `memory.test.ts`, `entry.test.ts`, `KioskDemoGate.test.tsx`, `kiosk-demo.spec.ts` |
| 게이트웨이 값 | luna·terra 요청이 `reasoning_effort: high` 로 나감(운영 게이트웨이 허용 값) | `openai-compat-provider.test.ts` |
| 기본 모델 빠짐 | 키오스크 시연 주 모델은 저장값이 없거나 게이트웨이 기본이 바뀌어도 `gpt-5.6-luna` 로 고정하고, 게이트웨이 목록에 `gpt-5.6-luna` 가 없을 때만 살아 있는 대체 모델(`deepseek-v4-pro`→`deepseek-v4-flash` 등)로 내림, 목록을 못 받으면 `gpt-5.6-luna` 유지 | `kiosk-demo.test.ts`, `SettingsTab.test.tsx` |
| 나이아 서비스 소개 질의 | `"나이아는 어떤 서비스인가요?"`·`"나이아란?"` 질의가 `abstained: false`로 `naia.md` 문단을 반환하고 페르소나에 재검색 지침 포함 | `knowledge.test.ts`, `kiosk-demo.test.ts` |
| 오류 | 열쇠 무효·크레딧 소진 시 `"지금은 시연을 잠시 쉬고 있어요"`·`"오늘 준비한 시연 사용량을 다 썼어요."`·`"부스 직원에게 말씀해 주세요."` 표시 및 `"들어가기"` 단추 숨김, 한글 금액·지분 %·밸류에이션·투자금·순이익 및 사내 경로 포함 시 차단 | `KioskDemoGate.test.tsx`, `knowledge.test.ts`, `kiosk-demo.spec.ts` |
| 좁은 폭 | 360px 폭에서 첫 화면·오류 안내·대화 화면 레이아웃 및 키보드/ARIA 정상 동작 | `kiosk-demo.spec.ts` |
| 깃발 꺼짐 | 일반 웹판(OFF)에서 WebLLM 등록·표시 유지, 대화 답변 아래 사용량 줄 표시 유지 | `kiosk-demo.test.ts`, `SettingsTab.test.tsx`, `ChatArea.test.tsx` |

P04 검수 수정(#824, 2026-11-05): Vitest 6파일 140/140(`knowledge.test.ts`, `memory.test.ts`, `entry.test.ts`, `kiosk-demo.test.ts`, `KioskDemoGate.test.tsx`, `ChatArea.test.tsx`) + `SettingsTab.test.tsx` WebLLM 옵션 숨김 시험 통과, Playwright `e2e/kiosk-demo.spec.ts` 5/5 통과, `nva_matting_hole_measure.py` 몸 구멍 0건 및 닫힌 영역 불투명 배경 픽셀 프레임 0건 통과, `codex-runs/kiosk-agy/fix-chat.png`(`1280x800`) 시각 검토 완료.

## UC-WEB-KIOSK-R3 — 웹 IR 키오스크 3판 1회차 대표님 시연 지적 수정 (2026-11-06)

시연판(`isKioskDemo() === true`)에서 대표님 시연 지적 10건을 해결해 투자자·방문자가 내부 JSON·내부 규칙 파일·데스크톱 전용 오류·화면 흔들림 없이 일관된 화면을 경험하게 한다:
1. **대화창 도구 JSON 비노출**: 지식 검색 도구 호출 시 입력(`{"query":…}`)·결과(`{"abstained":…,"hits":[…]}`) 원문 JSON을 보이지 않고 접힌 한 줄 요약(`"자료 찾는 중"` / `"자료 찾음"`)만 표시한다(답 끝 `"근거: …"` 줄은 유지).
2. **로그아웃 및 기억 내보내기 단추 제거**: 설정 화면(일반 탭·프로필 탭)에서 로그아웃·연결 해제 단추와 기억 내보내기 단추(`memory-transfer-export`)를 숨기고, 일반 웹 판에서는 기억 내보내기 단추를 다른 설정 단추(`.voice-preview-btn`)와 같은 모양으로 맞춘다.
3. **설정 저장 `desktop_only:secure_store_set` 오류 제거**: 웹/키오스크 판에서 설정을 저장할 때 네이티브 `secure_store_set`을 호출하지 않고 브라우저 저장소로 대체해 오류 없이 저장된다.
4. **음성 표시·선택 일관성 (`Naia Cloud TTS` 기본 + 브라우저 대체)**: 키오스크 판 기본 말하기를 `Naia Cloud TTS`(`"nextain"`, 목소리 `KIOSK_DEMO_TTS_VOICE = "ko-KR-Neural2-A"`, 시연 열쇠로 게이트웨이 TTS 호출)로 하고(`normalizeRetiredVoiceConfig`가 키오스크 판에서는 `"ko-KR-Neural2-A"`를 DragonHD로 바꾸지 않음), 프로필 탭과 음성 탭 모두에서 `Naia Cloud TTS`를 고를 수 있고 음성 탭 목소리 고르기에는 `"기본 여성(Neural2)"`(`"ko-KR-Neural2-A"`)가 잠긴 상태로 선택되어 같은 값을 보인다(게이트웨이 TTS 실패 시 브라우저 음성으로 대체, `"naia-local-voice : 시동중 .."` 배지는 비노출).
5. **파일 탐색기 탭·문구 정리**: `"온라인 (준비 중)"` 단추를 없애고 `"오프라인"`을 `"브라우저 안 오프라인 공간"`으로 풀어 쓴다.
6. **파일 탐색기 내부 규칙 파일 숨김·제거**: `.agents`, `.users`, `CLAUDE.md`, `GEMINI.md`, `AGENTS.md`, `agents-rules*` 등 ADK 내부 규칙 파일은 시연 번들·탐색기에서 숨기거나 빼고 시연용 파일(`kiosk-demo`, `conversations` 등)만 보인다.
7. **키오스크 `"지식"` 탭 추가 및 마크다운 렌더링·제목 한 줄 정돈**: 상단 앱 막대와 설정의 `"지식"` 탭에서 시연 지식 묶음(`knowledge/*.md` 21개 원고 목록·본문)을 열람하며, 설정 > 지식 탭 오른쪽 원고 본문도 탐색기 뷰어처럼 마크다운(`MarkdownPreview`)으로 그려서 보이고 목록 폭과 미리보기 제목 글자 크기를 조정해 제목(`"나이아 서비스 소개"` 등)과 머리줄이 한 줄에 들어오게 한다.
8. **오른쪽 파일 뷰어 폭 확장(60% 안팎)·대화창 비겹침·한 줄 경로·도구줄 잘림 방지**: 파일을 열면 탐색기 칸 전체가 화면 폭의 60% 안팎(`left: max(38vw, var(--naia-width, 520px))`)으로 넓어져 뷰어 본문이 넓게 보이면서도 `1280×720`에서 왼쪽 대화창을 덮지 않고(`1920×1080` 모양은 그대로 유지), 경로 줄은 파일 이름 한 줄로 줄여 쓰며 도구줄이 잘리지 않는다.
9. **아바타·대화창 위치 고정, 대화창 상단 잘림 제거 및 배경 불투명도 강화**: 파일 탐색기나 다른 탭을 열고 닫아도 아바타와 대화창 위치가 왼쪽 한 곳에 일관되게 머물며, 대화창 위쪽 헤더(탭·단추)나 하단 입력창이 잘리지 않고 반투명 배경 뒤로 지나 치마(진한 빨강)가 번져 보라색 얼룩처럼 보이지 않도록 대화창 배경을 더 불투명하게 한다.
10. **지나 캐릭터 머리 구멍·팔/다리 사이 검은 영역·클립 전환 시 크기/발 위치 일치**: 머리 오른쪽 위 빈 곳을 메우고, `"부드러운 움직임"` 실행 시 팔-허리·다리 사이 검은 배경을 투명화하며, 대기(`idle`)에서 `"부드러운 움직임"`(`motion`)으로 바뀔 때 지나의 크기와 발 위치가 튀지 않으면서 움직임 세기는 유지된다.

### Test Coverage Map — UC-WEB-KIOSK-R3

| 상태 | 검증 | 시험 |
|---|---|---|
| 기본 | 도구 한 줄 요약 표시(JSON 비노출), 로그아웃·기억 내보내기 숨김, 키오스크 주 모델 `gpt-5.6-luna`·생각 세기 `"low"`·도구 사용 `true`·작업 표면 인지 `"off"`·터미널 입력 허용 `false` 단일 강제(`resolveKioskDemoMainModel`/`applyKioskDemoMainModel`)·두뇌 탭 공급자/모델/생각 세기/도구 사용/작업 표면 인지 읽기 전용 잠금 및 터미널 직접 입력 칸 숨김, 기본 `Naia Cloud TTS`(`"nextain"`, 목소리 `"ko-KR-Neural2-A"` / `"기본 여성(Neural2)"` 잠금, 구글→DragonHD 옮기기 예외) 시드·프로필/음성 탭 일치, 아바타·대화창 위치 고정 및 상단 잘림 없음 | `ToolActivity.test.tsx`, `SettingsTab.test.tsx`, `kiosk-demo.test.ts`, `config-seed.test.ts`, `synthesize.test.ts`, `ChatArea.test.tsx` |
| 빈 목록 | 초기 OPFS에서도 탐색기에 `kiosk-demo/knowledge/*.md` 시연 파일만 표시되고 내부 규칙 파일 비노출 | `web-workspace-path.test.tsx`, `knowledge.test.ts` |
| 진행 | 도구 실행 중 `"자료 찾는 중"` 표시, `"부드러운 움직임"` 재생 중 크기·발 위치 고정 및 부드러운 스웨이 유지 | `ToolActivity.test.tsx`, `prebaked-renderer.test.ts` |
| 성공 | 설정 저장 시 `secure_store_set` 미호출·무오류, ‘처음으로’·3분 무응답 리셋 시 `localStorage naia-config` 및 OPFS 설정이 키오스크 시드(페르소나·아바타·음성·두뇌)로 복원, 지식 탭에서 21개 원고 마크다운 렌더링 열람, 파일 열기 시 탐색기 폭 확장·한 줄 파일 이름·도구줄 보존, 지나 클립 머리 구멍·팔/다리 검은 영역 0 및 크기/발 위치 일치 | `SettingsTab.test.tsx`, `KnowledgeSettingsTab.test.tsx`, `web-workspace-path.test.tsx`, `kiosk-demo.test.ts`, `KioskDemoGate.test.tsx` |
| 오류 | 내부 규칙 경로(`.agents/*`, `AGENTS.md` 등) 직접 읽기 요청 시 차단, 게이트웨이 TTS 실패 시 브라우저 음성 폴백, 시연 대화 중 크레딧 소진 시 일반 실패 버블+재시도 대신 `"지금은 시연을 잠시 쉬고 있어요"`·`"오늘 준비한 시연 사용량을 다 썼어요."`·`"부스 직원에게 말씀해 주세요."` 게이트 화면으로 전환(`"들어가기"` 숨김) | `web-workspace-path.test.tsx`, `sentence-pipeline.test.ts`, `ChatArea.test.tsx`, `KioskDemoGate.test.tsx` |
| 좁은 폭 | `1920×1080`, `1280×720`, `360px` 폭에서 탐색기·지식 탭·대화창·잠긴 두뇌 탭 레이아웃 및 키보드/ARIA 동작 유지 | `kiosk-demo.spec.ts`, 로컬 빌드판 시각 검증(`codex-runs/kiosk-r3/cap-r7/`) |
| 깃발 꺼짐 | `isKioskDemo() === false`에서 저장된 공급자·모델·생각 세기·도구·작업 표면 인지·터미널 직접 입력 설정 그대로 전송·유지, 기존 도구 펼침·로그아웃 단추·일반 웹판 기억 내보내기 단추(`.voice-preview-btn`)·일반 웹판 브라우저 음성 고정·일반 파일 탐색기 동작 보존 | `ToolActivity.test.tsx`, `SettingsTab.test.tsx`, `web-workspace-path.test.tsx`, `ChatArea.test.tsx`, `kiosk-demo.test.ts`, `config-seed.test.ts` |


## UC-NVA-WEB-STUDIO-NAIA — 웹판 기본 나이아 스튜디오 정본 교체 및 `naia-anime` 통합 (2026-11-06)

웹판 기본 나이아 NVA 묶음(`packages/shell/public/nva/naia/`)을 나이아 스튜디오 정본(옷 입은 2D 셀 애니 나이아 6종 클립: `idle`, `talking-ko`, `greeting`, `happy`, `keyboard-idle` `"건반 치며 대기"`, `singing-keyboard` `"건반 치며 노래"`, VP9 2Mbps `yuva420p` `.webm` 및 Safari/WebKit용 `.stacked.mp4`)으로 교체한다. 같은 그림의 사본이 되는 `naia-anime` 묶음은 `WEB_NVA_ASSETS`와 `public/nva/naia-anime/`에서 제거해 5종(`naia`, `jina`, `jina-anime`, `minho`, `minho-anime`)으로 정리하고, 저장된 사용자 설정에 `"naia-anime"`이 남아 있으면 설정 읽기 정규화(`normalizeLocalRuntimeConfig`) 한 곳에서 `"naia"`로 매핑한다.

| 시나리오 | 확인하는 것 | 시험 파일 |
|---|---|---|
| UC-NVA-WEB-STUDIO-NAIA | 웹판 NVA 카탈로그 5종(`naia-anime` 제거), 저장된 `nvaModel: "naia-anime"`의 `"naia"` 자동 매핑, 새 스튜디오 `naia` 매니페스트·클립(건반 동작 2종 및 `stacked_alpha` 포함) 검증 | `packages/shell/src/lib/web-runtime/__tests__/web-assets.test.ts`, `packages/shell/src/lib/__tests__/adk-store.test.ts`, `packages/shell/src/components/__tests__/SettingsTab.test.tsx`, `packages/shell/src/lib/__tests__/nva.test.ts` |

## UC-WEB-KIOSK-ADK-LOCAL — 키오스크 시연판 ADK 투명성(`AGENTS.md` 맨 위·실제 파일 읽기·근거 표시) 및 `내 PC 에서 대답하기` 선택 (2026-11-07)

시연판(`isKioskDemo() === true`)에서 투자자·손님이 나이아의 첫째 특징(투명성·로컬 모델)을 직접 확인하고 체험할 수 있게 한다:
1. **지나 ADK 실제 파일 배치 및 "보이는 것 = 쓰는 것" 연결**:
   - 작업 공간(`opfs://naia-adk/`) 루트 맨 위에 `AGENTS.md`(지나가 누구이고 무엇을 읽고 어떤 규칙으로 답하는지, 실제 대답 생성 시 시스템 프롬프트에 들어가는 지시 본문), 그 아래 `persona`(`persona/jina.md`), `memory`(`memory/guest-memory.md`), `knowledge`(`knowledge/*.md` 21편), `rules`(`rules/response-rules.md`) 폴더를 실제 파일로 시드한다(비밀·열쇠·내부 주소 미포함).
   - 대화 턴마다 웹 워커(`adk-snapshot-fs.ts`·`agent-worker.ts`)와 기억(`memory.ts`)·지식(`knowledge.ts`·`kiosk-knowledge.ts`)이 OPFS의 `AGENTS.md`, `persona/jina.md`, `rules/response-rules.md`, `memory/guest-memory.md`, `knowledge/*.md`를 실제로 읽어 시스템 프롬프트·회상·지식 검색에 사용한다.
2. **탐색기 `AGENTS.md` 맨 위 정렬 및 입장 후 1회 자동 열림**:
   - 탐색기(`WebWorkspace.tsx`) 루트 목록 맨 위에 `AGENTS.md`가 오고 그 아래 `persona`·`memory`·`knowledge`·`rules`·`conversations`가 정렬된다.
   - `"들어가기"` 뒤 탐색기가 열려 오른쪽 편집기 칸에 `AGENTS.md` 본문이 한 번 자동으로 열려 보이며, 왼쪽 아바타·대화창을 가리지 않는 배치(`left: max(38vw, var(--naia-width, 520px))`)를 유지한다.
3. **대답마다 근거 파일 줄 표시 및 클릭 시 탐색기 열기**:
   - 대답이 만들어질 때(`finishStreaming`) 그 턴의 근거 파일을 정해 메시지(`msg.evidenceFiles`)에 저장하고, 말풍선 아래 작은 근거 줄(`.chat-kiosk-evidence`)과 도구 활동 줄(`ToolActivity.tsx`)은 전역 슬라이드 상태를 참조하지 않고 메시지에 저장된 값과 `toolCalls`만 읽어 표시한다(이후 슬라이드를 열거나 장을 넘겨도 지난 말풍선 근거 칩이 바뀌지 않음).
   - 근거 줄의 파일 단추를 누르면 탐색기(`WebWorkspace`)에서 해당 파일이 즉시 열린다.
4. **`"내 PC 에서 대답하기"` 로컬 모델 전환**:
   - 기본값은 클라우드(`nextain` / `gpt-5.6-luna`) 그대로 유지한다.
   - 대화창 머리(및 설정 두뇌 탭)에 `"내 PC 에서 대답하기"` 전환 단추를 두고 옆에 `"그래픽 메모리 8GB 이상 기기에서만 됩니다"` 안내를 적는다.
   - 누르면 WebGPU 지원 여부를 확인해 WebGPU가 없으면 안내 문구만 표시하고, WebGPU가 있으면 내려받기를 시작하기 전에 쉬운 한국어로 모델 크기(`약 2.5GB`)와 `"처음 한 번 내려받아요"`를 알리고 확인(`확인`/`취소`, 취소하면 아무것도 하지 않음)을 받은 뒤 WebLLM 경로로 모델을 내려받으며(진행률 표시) 이후 대답을 브라우저 안에서 생성하고 말풍선에 `"내 PC 에서 나온 답"` 배지를 표시한다. 로컬 모델 응답 시에도 `AGENTS.md`·페르소나·규칙·기억·지식 도구가 함께 연결되며, `"처음으로"` 초기화는 `WEB_LLM_MODEL_PREF_KEY`(`"naia-web-llm-model"`)를 함께 지운다.

### Test Coverage Map — UC-WEB-KIOSK-ADK-LOCAL

| 상태 | 검증 | 시험 |
|---|---|---|
| 기본 | OPFS에 `AGENTS.md`, `persona/jina.md`, `memory/guest-memory.md`, `knowledge/*.md`, `rules/response-rules.md` 시드, 탐색기 루트 맨 위 `AGENTS.md` 정렬 및 입장 후 1회 열림, `"내 PC 에서 대답하기"` 기본 꺼짐(클라우드 기본 유지) 및 `"그래픽 메모리 8GB 이상 기기에서만 됩니다"` 표시 | `kiosk-demo.test.ts`, `web-workspace-path.test.tsx`, `ChatArea.test.tsx`, `kiosk-demo.spec.ts` |
| 빈 목록 | 초기 OPFS에서 입장 시 ADK 파일 자동 시드 후 `AGENTS.md` 열림 및 인사 정상 동작 | `kiosk-demo.test.ts`, `web-workspace-path.test.tsx`, `kiosk-demo.spec.ts` |
| 진행 | 지식 검색 중 도구 활동 표시, `"내 PC 에서 대답하기"` 켰을 때 WebLLM 모델 다운로드 진행률(`WebModelStatusBar`) 표시 | `ToolActivity.test.tsx`, `ChatArea.test.tsx` |
| 성공 | 워커가 OPFS의 `AGENTS.md`·`persona/jina.md`·`rules/response-rules.md`·`memory/guest-memory.md`·`knowledge/*.md`를 실제로 읽어 답변 생성, 답변 아래 근거 줄(`AGENTS.md`, `knowledge/*.md`, `memory/guest-memory.md`) 클릭 시 탐색기에서 해당 파일 열림, 로컬 전환 시 말풍선에 `"내 PC 에서 나온 답"` 표시 | `kiosk-demo.test.ts`, `memory.test.ts`, `web-workspace-path.test.tsx`, `ChatArea.test.tsx`, `kiosk-demo.spec.ts` |
| 오류 | WebGPU 미지원 기기에서 `"내 PC 에서 대답하기"` 클릭 시 크래시 없이 WebGPU 필요 안내만 표시, `.agents`·`CLAUDE.md` 등 내부 파일은 계속 차단 | `ChatArea.test.tsx`, `web-workspace-path.test.tsx`, `kiosk-demo.spec.ts` |
| 좁은 폭 | `1280×800` 키오스크 화면(대화창·아바타 비가림) 및 `360px` 모바일 폭에서 레이아웃·키보드/ARIA 정상 동작 | `kiosk-demo.spec.ts` |
| 깃발 꺼짐 | `isKioskDemo() === false` 일반 웹판·데스크톱 동작 무변경 보존 | `kiosk-demo.test.ts`, `web-workspace-path.test.tsx`, `ChatArea.test.tsx` |

## UC-WEB-KIOSK-S6 — "IR 발표해 줘" → 슬라이드 앱에서 지나가 장마다 설명 (2026-11-07)

투자자·방문자가 웹 키오스크 시연판(`isKioskDemo() === true`)에서 `"IR 발표해 줘"`(또는 `"발표 시작해 줘"`, `"슬라이드 발표해 줘"`, `"IR 자료 발표해 줘"` 등)라고 말하면 오른쪽 작업 칸 전체에 슬라이드 앱(`land.naia.slides`)이 열리고, 회사 소개 자료에서 고른 그림 10장 덱(`packages/shell/src/lib/kiosk-demo/slides/ir-deck.json`, 2026-11-13 개정)이 첫 장부터 표시된다. 방문자는 첫 화면 비밀번호(`UC-WEB-KIOSK-PW`)를 거친 뒤에만 이 화면에 온다.

1. **그림 9장 발표 자료와 공개 범위(2026-11-13 개정)**: 장마다 회사 소개 자료의 그림 1장을 비율을 지켜 꽉 차게 띄우고, 지나는 그 장의 짧은 대본만 읽는다. 첫 화면 비밀번호를 거친 방문자만 보므로 매출·가입 수·투자 금액이 그림과 대본에 들어간다. 숫자가 든 장의 그림과 원고는 공개 저장소에 두지 않고, 시연판 웹 빌드 때만 `NAIA_WEB_KIOSK_PRIVATE_SLIDES_SOURCE`에서 가져와 sha256을 확인한 뒤 덱에 합친다(그림은 `public/kiosk-slides/private/`). 원천이 없으면 빌드가 실패한다. 그림 파일은 무작위 이름(`public/kiosk-slides/<16진 16자리>.jpg`)으로 두고, 재료의 원래 파일 이름과 원본 쪽 번호는 덱과 공개 경로에 남기지 않는다. 덱 원고에 없는 밸류·계약 금액·지분·기업가치·개인 정보 낱말과 내부 경로는 계속 막는다.
2. **장별 자동 발표 및 이동·제어 단추**: 지나가 현재 시연판 TTS 경로(`SLIDE_PRESENTER_SPEAK_EVENT` → `ChatArea.tsx` TTS 파이프라인)로 각 장의 대본을 읽고, 발화가 끝나면 자동으로 다음 장으로 넘어간다. 사용자는 `멈춤`·`이어 가기`·`다음`·`이전`·`끝내기` 단추(또는 대화 명령)로 발표를 제어할 수 있으며, `끝내기`를 누르면 발화를 멈추고 슬라이드 앱을 닫는다.
3. **중간 질문 응답 후 이어 가기**: 발표 도중 사용자가 질문을 입력하면 발표가 즉시 멈추고(`answering` 상태) 지나가 그 장 제목과 대본(근거 칩 `slides/nextain-ir-public.md`)을 바탕으로 질문에 답한 뒤, 답변이 끝나고 1.2초 뒤(또는 사용자가 `이어 가기`를 누르면) 멈췄던 장부터 발표를 이어 간다. 답변 직후 1.2초 자동 재개 대기 중에 새 질문이 들어오면 대기 타이머를 취소하고 새 질문에 먼저 답한다.
4. **웹 명령표 격리 및 1280x800 화면 배치**: 웹 명령표(`command-table.ts`, `router.ts`)에서 시연판에 필요한 슬라이드 열기 명령(`slides_open_document`, `slides_open_pdf`, `slides_cancel_open`)만 `isKioskDemo()`일 때 웹 구현으로 열고 일반 웹판(`isKioskDemo() === false`)과 데스크톱 동작은 바꾸지 않는다. `1280x800` 해상도에서 지나는 평소 자리(왼쪽 대화 칸 위)에 그대로 두고, 오른쪽 작업 공간 전체를 슬라이드 앱이 채우며 슬라이드 카드(16:9 비율 유지)와 글자가 잘리지 않게 표시된다.

### Test Coverage Map — S6

| 상태 | 검증 | 시험 |
|---|---|---|
| 기본 | 그림 9장 덱 구조(장마다 그림·제목·대본), 그림 파일 실재와 무작위 이름, 막는 낱말(밸류, 계약금, 지분 등) 0건, 키오스크 깃발 ON일 때만 `slides_open_document`·`slides_open_pdf`·`slides_cancel_open` 웹 경로 개방 | `slides.test.ts`, `command-table.test.ts`, `router.test.ts` |
| 빈 목록 | 파일 선택 없이도 `"IR 발표해 줘"` 발화 시 내장 회사 소개 덱이 즉시 열리고 1장부터 시작 | `slides.test.ts`, `kiosk-demo.spec.ts` |
| 진행 | 장별 대본 TTS 발화 중 `presenting` 표시, 문장 단위 합성 완료 후 다음 장 자동 이동, 중간 질문 시 `answering` 전환 | `slides.test.ts`, `kiosk-demo.spec.ts` |
| 성공 | 첫 장 열림 → 대본 발화 완료 후 다음 장 이동 → 멈춤/이전/다음 조작 → 중간 질문 답변 및 이어 가기 → 끝내기로 슬라이드 닫힘 | `slides.test.ts`, `kiosk-demo.spec.ts` |
| 오류 | 잘못된 페이지/빈 입력 방어, 발화 취소·중단 시 늦은 음성 완료 이벤트가 장을 넘기지 않음 | `slides.test.ts`, `ChatArea.test.tsx` |
| 좁은 폭 / 1280x800 | `1280x800`에서 왼쪽 대화 칸(및 위 지나 아바타)·오른쪽 작업 공간 전체 슬라이드 칸 비겹침 및 글자 잘림 없음, 모바일 폭에서도 컨트롤 접근 가능 | `kiosk-demo.spec.ts` |
| 깃발 꺼짐 | `isKioskDemo() === false`일 때 `slides_*` 명령은 기존 `desktop-only` 유지 및 일반 웹/데스크톱 동작 무변경 | `slides.test.ts`, `command-table.test.ts`, `router.test.ts` |

## UC-WEB-KIOSK-PW — 시연 첫 화면에서 숫자 4자리 비밀번호를 넣고 들어간다 (2026-11-13)

방문자가 웹 키오스크 시연판(`isKioskDemo() === true`)을 열면 '들어가기'보다 먼저 비밀번호 입력 화면이 나온다.

1. **입력**: 숫자 4자리 입력 칸 하나와 '확인' 단추가 보인다. 휴대폰에서는 숫자 자판이 뜬다(`inputmode="numeric"`). 4자리를 다 치면 바로 대조한다.
2. **대조**: 입력값의 sha256을 코드에 있는 해시와 대조한다. 비밀번호 숫자는 코드·시험·문서 어디에도 없다.
3. **맞음**: `localStorage`에 통과 표시(`naia-kiosk-passcode-passed`)만 남기고 기존 첫 화면('들어가기')으로 넘어간다. 같은 브라우저에서 다시 열면 묻지 않는다.
4. **틀림**: 입력 칸을 비우고 `"비밀번호가 맞지 않아요. 다시 입력해 주세요."`를 보인다. 다시 입력할 수 있다.
5. **범위**: 일반 웹판과 데스크톱 셸에는 이 화면이 없다. 정적 사이트라 화면에서만 막는다.

### Test Coverage Map — PW

| 상태 | 검증 | 시험 |
|---|---|---|
| 기본 | 통과 전에는 비밀번호 입력만 보이고 '들어가기'·대화 화면이 없음, 숫자 자판·4자리 제한 | `KioskDemoGate.test.tsx` |
| 빈 목록 | 빈 값·4자리가 아닌 값·숫자가 아닌 값은 대조 없이 거절 | `passcode.test.ts` |
| 진행 | 4자리를 다 치면 sha256 대조 | `KioskDemoGate.test.tsx`, `passcode.test.ts` |
| 성공 | 흉내 해시와 맞는 값이면 열리고 통과 표시만 저장, 다시 열 때 묻지 않음 | `KioskDemoGate.test.tsx`, `passcode.test.ts` |
| 오류 | 틀린 값이면 막히고 안내 뒤 다시 입력 가능 | `KioskDemoGate.test.tsx` |
| 좁은 폭 | `390x844`에서 입력 칸과 단추가 화면 안에 보임 | 캡처 `pw-390.png` |
| 깃발 꺼짐 | `isKioskDemo() === false`면 비밀번호 화면 없이 앱이 바로 보임 | `KioskDemoGate.test.tsx` |

## UC-WEB-KIOSK-STUDIO-NVA — 키오스크 시연판 스튜디오 정본 지나·나이아 NVA 교체, 다중 움직임·발음 입 모양·기본 목소리(`ko-KR-Neural2-A`, 게이트웨이 등록 뒤 `naia-voice:tpl-jina`) 연결 (2026-11-07)

키오스크 시연판(`isKioskDemo() === true`)과 웹판의 `jina`, `jina-anime`, `naia` NVA 묶음을 스튜디오 정본 묶음(`jina-original-bb6c1d46c3fd8119.nva` → `public/nva/jina/`, `jina-anime-f9ffb5477a7c1e8b.nva` → `public/nva/jina-anime/`, `naia-anime-4ab74a4793c10e91.nva` → `public/nva/naia/`) 원본 그대로(재인코딩·축소 없이 `speech/atlas.bin`, `speech/atlas-index.json`, `speech/neutral-head.png` 포함) 교체하고, 구 파일(`.stacked.mp4`, `motion.webm` 등)을 제거한다:
1. **여러 움직임(스튜디오 동일 규칙)**: 첫 입장 인사 시 `manifest.animations.greeting`(`greeting`이 없으면 첫 제스처 클립)을 인사 음성과 겹쳐도 취소되지 않도록 1회 재생(`playGreetingAction()`)하고, 대기(`idle`) 중에는 18초 주기 타이머(`startIdleGestureLoop()`)로 `greeting`을 제외한 제스처 클립(`idea`, `happy` 등 — `jina`에서 `greeting`과 같은 동작이던 `guidance`는 빼고 `greeting`으로 연결)을 순환 재생한다. 재생 전환 중 끊김은 실패 아님(`play()` 대기 중 `pause()`로 끊긴 `AbortError`·세대 전환·활성 비디오 전환은 정상 전환으로 처리하고, 진짜 디코드·재생 오류일 때만 폴백으로 전환하며 캔버스를 지우고 숨김). 알파 합성 시 가장자리를 안쪽으로 1~2px 침식하고 premultiplied 검은 테두리 섞임을 제거한다.
2. **발음 입 모양(`speech/atlas.bin` + `browser-speech-plan.ts`)**: `naia.land` 스튜디오의 `browser-speech-plan.ts`(커밋 `8d5f3725a2facfc9db39212a893f90d389f4ec26`)와 정본 `SpeechPlayer`(`CanonicalSpeechStage`)를 셸에 연결해 게이트웨이 `/v1/studio/speech-plan/units`(요청 본문 `{ text, language: speechUnitsLanguage(locale) }`, 오프라인/폴백 시 한글 자모·영문 음소 분해 G2P)로 음절·발음 단위(`SpeechUnit`) 계획을 만들고 `speech/atlas.bin` 전이 클립으로 오디오 시계에 맞춰 입 모양을 합성한다. 한국어 단위 요청은 라틴 글자를 한글 읽기로 바꿔 보냄(게이트웨이가 언어 전환을 거절하므로). 아바타 렌더러가 준비되는 즉시(화면 열 때) `warmSpeechAssets()`로 `speech/atlas.bin`을 받기 시작하며, 아직 자료가 도착하지 않은 동안 말하면 `talking` 영상으로 입을 움직여 대신하고, 렌더러 단위 자산 캐시(`assetBlobCache`)로 새 스테이지마다 `speech/atlas.bin` 등을 다시 받지 않는다.
3. **키오스크 기본 목소리(`ko-KR-Neural2-A`, 게이트웨이 등록 뒤 `naia-voice:tpl-jina`)**: 키오스크 시연판 기본 목소리(`KIOSK_DEMO_TTS_VOICE`)는 지금 운영 게이트웨이가 받는 `"ko-KR-Neural2-A"`(`ttsProvider: "nextain"`, 설정 표시 `"기본 여성(Neural2)"`)로 두고, 저장값이 `"naia-voice:tpl-jina"`여도 키오스크 판에서는 `"ko-KR-Neural2-A"`로 정규화한다. 지나 고유 목소리(`"naia-voice:tpl-jina"`)는 운영 게이트웨이에 등록된 뒤 `config-seed.ts`의 `KIOSK_DEMO_TTS_VOICE` 상수 한 곳만 바꿔 켜며, `synthNextain`이 게이트웨이 `/v1/audio/speech`의 `audio/wav` 바이너리 응답과 JSON 응답을 모두 처리하도록 유지한다(일반 웹판 `#824`는 `"browser"` TTS 유지).

| 상태 | 검증 | 시험 |
|---|---|---|
| 기본 | 스튜디오 정본 3종(`jina`, `jina-anime`, `naia`) 매니페스트·클립·`speech/atlas.bin` 무손실 배치, 키오스크 기본 목소리 `"ko-KR-Neural2-A"` 시드 및 저장된 `"naia-voice:tpl-jina"` → `"ko-KR-Neural2-A"` 정규화 | `nva.test.ts`, `config.test.ts`, `kiosk-demo.test.ts`, `SettingsTab.test.tsx` |
| 빈 목록 | 초기 브라우저 진입 시 `speech/atlas.bin`을 선로드하지 않고 첫 인사 시작 뒤 `warmSpeechAssets()`로 백그라운드 프리페치 | `browser-speech-plan.test.ts`, `kiosk-demo.spec.ts` |
| 진행 | 첫 인사 시 `greeting` 클립이 인사 TTS 발화 중에도 끊기지 않고 재생되며, 발화 중 발음 단위(`SpeechPlan`)에 맞춰 `CanonicalSpeechStage`가 입 모양을 렌더링 | `prebaked-renderer.test.ts`, `canonical-speech.test.ts`, `browser-speech-plan.test.ts`, `kiosk-demo.spec.ts` |
| 성공 | 대기 중 `idea`·`guidance`·`happy` 제스처 순환 재생, 게이트웨이 `/v1/audio/speech`(`ko-KR-Neural2-A`) 요청·재생 및 `/v1/studio/speech-plan/units`(`{ text, language: "ko" }`) 입 모양 동기화, `1280x800` 캡처(`n-greet.png`, `n-idle.png`, `n-talk.png`, `n-naia.png`)에서 지나 둘레 알파 빵꾸 0 확인 | `prebaked-renderer.test.ts`, `synthesize.test.ts`, `browser-speech-plan.test.ts`, `kiosk-demo.spec.ts` |
| 오류 | 게이트웨이 `/v1/audio/speech` 또는 `/v1/studio/speech-plan/units` 실패 시 브라우저 TTS 및 로컬 한글/영문 G2P 발음 계획으로 즉시 폴백, 재생 전환 중 `AbortError`·세대 전환은 실패로 처리하지 않으며 진짜 미디어 재생 실패 시에만 `failMedia` 호출 및 캔버스 비움·숨김 | `prebaked-renderer.test.ts`, `VideoAvatarCanvas.test.tsx`, `browser-speech-plan.test.ts`, `sentence-pipeline.test.ts`, `kiosk-demo.spec.ts` |
| 좁은 폭 | `1280x800` 키오스크 표준 화면 및 `360x780` 모바일 화면에서 아바타·대화창·입장 게이트 레이아웃 유지 | `kiosk-demo.spec.ts` |
| 깃발 꺼짐 | `isKioskDemo() === false`인 일반 웹판은 기본 `browser` TTS와 기존 설정 동작을 그대로 유지 | `kiosk-demo.test.ts`, `config.test.ts` |

## UC-WEB-KIOSK-MOBILE-FIX — 휴대폰 세로 화면·멈춤 문구·잔액 검증 가드·발표 중간 질문 근거 정돈 (2026-11-07)

대표님 휴대폰 세로(`390x844`, `412x915`) 시연 검수 지적 4건과 조정자 화면 검수 지적(`5`, `5-1`)을 해결한다:
1. **혼자 보는 사람 기준 멈춤 문구**: 시연 사용량 소진 멈춤 화면(`KioskDemoGate.tsx`)에서 `"부스 직원에게 말씀해 주세요."`를 빼고 `"오늘 준비한 시연 사용량을 다 썼어요."`·`"잠시 뒤 다시 들어와 주세요."`로 안내한다.
2. **휴대폰 세로 대화 머리·동작 토글 축소**: 휴대폰 세로(`390x844`, `412x915`)에서 대화 머리(`.chat-header`, `.kiosk-local-answer-toggle`, `.kiosk-chat-reset`)와 동작 단추 줄(`.nva-gesture-actions`)의 글자·여백을 줄이고 한 줄로 배치해 대화 글을 덜 가리게 한다.
3. **휴대폰 세로 지나 목·머리 잘림 제거**: 휴대폰 세로에서 지나의 얼굴과 어깨가 화면 위쪽 안에 온전히 들어오도록 아바타 위치·크기를 맞추고, 데스크톱 `1280x800` 배치는 그대로 유지한다.
4. **대화 시트 끌기 시 아바타 제자리 유지**: 휴대폰 세로에서 대화 시트 손잡이(`.web-mobile-sheet-handle`)를 끌어 올리거나 내려도(`collapsed` / `half` / `expanded` 또는 드래그 중) 아바타 레이어와 캔버스는 움직이거나 크기가 바뀌지 않고 시트가 아바타 위를 덮는 방식으로 동작한다.
5. **잘못된 멈춤 화면 방지(잔액 0 이하 확인 시에만 멈춤 + 일반 오류 1회 재시도)**: 멈춤 화면(`unavailable`)은 `/v1/profile/balance` 잔액 조회로 크레딧이 `0` 이하임이 확인될 때만 띄운다. 잔액 조회 일시 실패(1회 재시도 포함)나 잔액이 남아 있을 때 발생한 대화·음성 오류(402 낱말 포함 오류 등)로는 멈춤 화면을 띄우지 않고, 대화를 자동으로 한 번 다시 시도한 뒤에도 실패하면 대화 칸에 `"잠시 문제가 있어요, 다시 말해 주세요."`만 표시한다.
6. **조정자 시각·동작 검수 5건(`5-1`) 및 2회차 장 질문 모델 입력·단일 원고 근거 정돈**:
   - (2026-11-13 갱신: 그림 9장 덱으로 바뀌어 장 요점(`bullets`)과 장별 지식 원고(`knowledge/${slide.source}`)는 없어지고, 장 제목·발표문과 낭독 대본 `slides/nextain-ir-public.md` 하나를 근거로 쓴다. 아래는 당시 기록.) 슬라이드 발표 중간 질문은 정해진 낱말 맞추기(`answerKioskSlideQuestion`) 대신 현재 장의 본문 요점(`bullets`)·발표문(`script`)·단일 원고 경로(`knowledge/${slide.source}`)·규칙을 `buildKioskSlideQuestionPrompt`로 모델 입력(`environmentSegments` 및 워커 시스템 프롬프트 `buildKioskSystemPromptFromSnapshot`)에 넣어 답하게 한다. 현재 장에 없는 내용(예: 2장 `"브랜드 체계"`에서 `"핵심 지표"`·`"가격"`)을 물으면 `"이 장에는 핵심 지표가 없어요"`·`"이 장에는 가격 내용이 없어요"`처럼 없다고 답한 뒤 현재 장 내용(`루나(달)·테라(지구)·솔(태양)·스텔라(별)·노바(신성)` 등)만 안내하고, 현재 장에 있는 내용(예: `"이 장에서 노바는 뭐예요?"`, `"방금 장 요약해 줘"`)은 현재 장 본문·발표문만으로 답한다.
   - 발표 진행 중(`presenting`) 또는 질문 답변 중(`answering`)인 장 질문 동안에만 다른 지식 카드(`marketing.md`, `growth.md` 등)를 찾는 일반 지식 검색 도구를 비활성화·차단하고 그 메시지의 `evidenceFiles`에 해당 장 원고 파일 하나(`knowledge/${slide.source}`, 예: 2장이면 `knowledge/brand.md`)를 저장한다. 슬라이드 창만 열려 있고 발표가 끝났거나(`completed`) 멈춤(`paused`)·대기(`ready`) 상태이면 지금 장 원고를 참고(`buildKioskSlideReferencePrompt`)로 넣되 지식 검색(`skill_knowledge_search`·`skill_knowledge_ask`)은 켜 두어 다른 장·일반 지식 질문에도 정상 답한다.
   - `"이 기기·브라우저에서는 WebGPU 를 사용할 수 없어 클라우드로 대답합니다"` 안내 상자가 대화 첫 글 윗줄을 덮지 않도록 글 목록 위 고정 줄(`flex-shrink: 0`)로 자리를 차지하고 닫기 단추를 제공한다.
   - 시연판 도구 줄 `"자료 찾음"` 완료 표시를 빨간 `✗` 대신 성공 `✓`로 표시한다.
   - 탐색기 `AGENTS.md` 첫 문단의 `**지나 (Jina)**` 마크다운 굵게 표시가 별표 원문 노출 없이 `<strong>`으로 렌더링되게 한다.
   - 대화 답변 아래 근거 칩 줄(`.chat-kiosk-evidence`)과 아래 동작 단추 줄(`.nva-gesture-actions`) 사이의 간격을 띄워 겹치지 않게 하며, 대답 본문에는 파일 이름·근거 줄을 쓰지 않고 TTS에서도 `근거:`·`출처:` 줄과 `*.md` 파일 이름·괄호 속 출처를 읽지 않는다.
   - 휴대폰 작업공간(`WebWorkspace.tsx`)은 파일 탐색기를 열고 닫을 수 있고 휴대폰 기본값은 닫힘이라 본문이 화면 폭을 꽉 채우며, 휴대폰 설정 창은 위 탭 줄(`.settings-tab-bar`)을 상단에 고정해 페르소나 탭에서도 사라지거나 글자 위가 잘리지 않고 닫기(`✕`) 단추와 겹치지 않게 하며 아래 적용 단추(`.settings-actions`)는 내용 위에 떠서 덮지 않고 본문 아래 자기 자리에 놓인다.

| 상태 | 검증 | 시험 |
|---|---|---|
| 기본 | 멈춤 문구 `"잠시 뒤 다시 들어와 주세요."`, 도구 완료 `✓ 자료 찾음`, `AGENTS.md` `**지나 (Jina)**` 굵게 렌더링, WebGPU 안내 상자 고정 줄 및 근거 칩·동작 단추 간격 | `KioskDemoGate.test.tsx`, `ToolActivity.test.tsx`, `kiosk-demo.test.ts`, `kiosk-demo.spec.ts` |
| 빈 목록 | 초기 진입 시 잔액 조회 일시 실패여도 멈춤 화면으로 잘못 빠지지 않고 재시도·진입 허용 | `kiosk-demo.test.ts`, `KioskDemoGate.test.tsx` |
| 진행 | 발표 중 중간 질문 시 현재 장 본문·대본·규칙을 모델 입력(`buildKioskSlideQuestionPrompt` → `buildKioskSystemPromptFromSnapshot`)에 주입하고 타 지식 카드 검색 차단, 일시적 대화 오류 발생 시 1회 자동 재시도 | `slides.test.ts`, `adk-snapshot-fs.test.ts`, `ToolActivity.test.tsx`, `ChatArea.test.tsx` |
| 성공 | 슬라이드 2장에서 다양한 중간 질문(`"방금 장에서 핵심 지표가 뭐예요?"`, `"이 장에서 노바는 뭐예요?"`, `"방금 장 요약해 줘"`, `"가격은 얼마예요?"`)에 2장 본문·발표문만으로 응답하고 근거 칩에 `knowledge/brand.md` 하나만 표시, 휴대폰 세로(`390x844`)에서 지나 머리·어깨 온전 노출 및 시트 드래그 전후 아바타 위치 불변 | `slides.test.ts`, `adk-snapshot-fs.test.ts`, `ChatArea.test.tsx`, `kiosk-demo.spec.ts` |
| 오류 | 잔액 조회에서 크레딧 `<= 0` 확인 시에만 멈춤 화면 전환, 그 외 오류는 1회 재시도 후 `"잠시 문제가 있어요, 다시 말해 주세요."` 대화 안내 | `kiosk-demo.test.ts`, `KioskDemoGate.test.tsx`, `ChatArea.test.tsx`, `kiosk-demo.spec.ts` |
| 좁은 폭 | 휴대폰 세로(`390x844`, `412x915`)에서 상단 토글 한 줄 축소·지나 머리 비잘림·시트 오버레이 및 `1280x800` 데스크톱 배치 보존 | `kiosk-demo.spec.ts` |
| 깃발 꺼짐 | `isKioskDemo() === false` 일반 웹판·데스크톱 동작 무변경 보존 | `kiosk-demo.test.ts`, `ChatArea.test.tsx` |

## UC-B2C-026 — NVA 테마와 호환 캐릭터 카드

P01: 사용자는 설정 → 페르소나에서 SillyTavern/TavernAI 카드(v2/v3 PNG·JSON)를 불러와 내용을 확인하고 적용한다. 카드의 성격·상황·첫 인사·예시 대화를 기존 페르소나 경로로 전달하고, 아바타·음성·배경을 묶은 테마를 선택한다. 로컬 모델은 기존 모델 설정을 유지한다. 웹·로컬 동기화는 0.2.7 범위다.

P02 Test Coverage Map:

| 상태/계약 | 시험 |
|---|---|
| UC-B2C-026 | `packages/shell/src/lib/__tests__/character-theme.test.ts`, `packages/shell/e2e/character-theme.spec.ts` 카드→프롬프트 및 설정 저장·테마 흐름 |
| v2/v3 JSON·PNG, ccv3 우선, 손상·상한·유니코드 | `src/apps/charcard/__tests__/card-parser.test.ts` |
| 페르소나·첫 인사·예시·치환·예산 | `src/apps/charcard/__tests__/prompt-builder.test.ts` |
| 셸 설정 patch·테마 묶음·모델 보존 | `src/lib/__tests__/character-theme.test.ts` |
| 기본/빈 카드·미리보기·진행/중복 방지·적용 성공·오류 후 재시도·360px·키보드/ARIA | `e2e/character-theme.spec.ts` |
| 계약 누락 live 차단·manifest 실패 차단 | `.agents/hooks/conform-gate.js`에 합성 Write 입력, checker 실행 |

UI는 Playwright로 실제 설정 컴포넌트와 저장 경로를 검사한다. Rust 변경 없음. 실제 NVA 디코딩·로컬 Agent 대화·설치판 저장 복원은 후속 native 수용으로 남기고 mock 검증과 구별한다.

### UC-B2C-026-R2 — 카드 라이브러리와 새 로컬 대화

사용자는 카드를 여러 장 저장하고 재시작 뒤 다시 고른다. 카드마다 저장된 테마를 연결하고 테마를 수정/삭제한다. 카드 적용은 새 대화에서 첫 인사를 assistant turn으로 표시하며 이전 대화 메시지를 변경하지 않는다. 모델/음성 설정은 공용 경로를 사용하고 클라우드를 자동 선택하지 않는다.

Test Coverage Map: `character-theme.test.ts` 원문 확장·손상·상한·themeId, `chat.test.ts` 새 session/첫 인사/이전 대화 분리, `e2e/character-theme.spec.ts` 기본/빈 목록/import 진행/성공/저장 실패 재시도/1100·360px/테마 편집·삭제/카드 전환·복원. 실 Agent→로컬 모델 증거는 실행 폴더 tmp의 별도 하네스에 기록하며 mock UI 증거와 구분한다.

| UC | Test Coverage Map — 2회차 수용 |
|---|---|
| UC-B2C-026-R2 | `packages/shell/src/lib/__tests__/character-theme.test.ts`, `packages/shell/src/stores/__tests__/chat.test.ts`, `packages/shell/e2e/character-theme.spec.ts`: 원본 PNG·JSON 보존/내보내기, 확장·상한·손상, 카드별 themeId·테마 수정/삭제, 재시작 복원·첫 인사·이전 대화 분리, 기본·빈 목록·진행·성공·오류 재시도·1100/360px. 앱 host/context·공용 모델/음성은 `packages/shell/src/components/__tests__/ChatArea.installed-app.test.tsx`와 `packages/shell/src/apps/__tests__/installed-app-context-ownership.test.ts`에서 검증. |

### UC-B2C-026-R3 — 첫 인사 낭독과 재생 실패 복구

새 카드 대화를 시작하면 테마 목소리로 첫 인사를 한 번 읽는다. 카드 자동낭독 또는 전역 TTS를 끄면 텍스트만 남는다. 새 대화·사용자 입력은 이전 발화를 중단한다. 테마 적용 전 설치 자산의 decode를 확인하며 실패 시 이전 테마와 대화를 유지한다. 360px 최초 화면에서 설정에 진입한다.

| UC | P02 Test Coverage Map |
|---|---|
| UC-B2C-026-R3 | `packages/shell/src/components/__tests__/ChatArea.installed-app.test.tsx`: 공용 음성 경로/끄기/대화 교체; character-theme.test.ts: decode 성공/실패/timeout; character-theme.spec.ts: 기본·빈 목록·진행·성공·오류/재시도·360px 최초 설정 진입. nva-sync-driver/core 정본 회귀. Native Windows는 별도 2070 인수 절차. |


## UC-B2C-026-R4 — 설치 앱 패키지 통합 회귀

P01: 사용자는 실제 #792 독립 패키지를 설치 앱 iframe으로 열고 역할극을 시작해 현재 로컬 Agent의 답을 채팅 DOM과 공용 음성 경로에서 확인한다. native 카드와 앱 카드가 함께 있으면 native 카드만 주입한다. 비활성 iframe의 지연 context는 거절한다. 앱 요청 실패는 현재 로케일로 복구 행동을 안내한다. 재시작 뒤 앱 태그가 남아 일반 대화 history에서 제외돼야 한다.

P02 Test Coverage Map: 실제 #792 source snapshot의 production 빌드/설치 디렉터리 manifest·hash, app-loader→GenericInstalledApp→context→ChatArea→실 Agent/Ollama→DOM 브라우저 증거. #811 모델·낭독·locale 공용 연결은 설치 앱 메시지/권한/source/origin/취소 회귀로 확인한다. 기본·빈 목록·진행·성공·오류 재시도·360px·키보드/ARIA는 브라우저 및 verify-visual-ux로 확인한다. conversation-store 시험은 정상/과대/비문자 appName 복원과 toSendHistory 제외를 확인하고, 실제 Agent conversationLog 디스크 쓰기/프로세스 재생성으로 태그 유무를 별도 판정한다. native 및 서명된 상점 설치가 불가능하면 통과로 간주하지 않고 원인과2070 추가 절차를 기록한다.

| UC | P02 Test Coverage Map |
|---|---|
| UC-B2C-026-R4 | `packages/shell/src/lib/__tests__/conversation-store.test.ts`: appName 복원·모델 history 제외·손상 태그; `packages/shell/src/components/__tests__/ChatArea.installed-app.test.tsx`: locale 오류·모델/음성; `packages/shell/src/apps/__tests__/installed-app-context-ownership.test.ts`: 활성 소유권·이중 주입 제외. 실제 패키지/Agent/오디오 증거와 미충족 native 수용은 4회차 ledger에 기록. |


## UC-B2C-026-R5 — 오프라인 상품 인수 자료 고정

P01: 인수 담당자는 네트워크·Store 자격 없이 전달받은 ZIP과 서명 영수증을 검사하고 앱 ID·버전·권한·파일별 SHA-256과 라이선스 증빙을 고정한다. unsigned 시험 묶음이나 누락된 상품은 차단 사유와 함께 기록하며 설치·권리 확인·기기 재생 성공으로 표시하지 않는다.

| UC | P02 Test Coverage Map |
|---|---|
| UC-B2C-026-R5 | `scripts/b2c-package-audit.test.mjs`: 실제 ZIP/Ed25519 서명, unsigned·변조·다른 키/ID·권한 불일치·라이선스 누락/변조·경로 탈출/중복/링크·압축 상한·CLI 종료 코드. `scripts/b2c-package-audit.mjs`를 r4 실제 unsigned ZIP에 실행해 차단 및 파일별 hash 재현. `packages/shell/src/components/__tests__/ChatArea.installed-app.test.tsx`: 실제 wire 오류 코드로 원시 provider 예외 비노출 재검증. 제품 UI/Rust 변경 없음; 기존 Shell 전체 회귀와 core/Shell/BGM 타입 검사. |

## UC-B2C-026-R6 — 서버 미디어 판정과 앱 태그 전달 준비
사용자는 실제 NVA 파일의 코덱·투명도와 실패 뒤 설정 보존 증거를 구분한다. Test Coverage Map: scripts/b2c-media-audit.test.mjs — 실제 ffmpeg 생성/디코드, alpha/opaque/stacked/손상/누락/설정 동일·변조·누락/CLI; appName 계약 초안은 설계 ledger. native·Windows·GPU 판정은 별도 Pending.

| UC | P02 Test Coverage Map |
|---|---|
| UC-B2C-026-R6 | `scripts/b2c-media-audit.test.mjs`: 실제 VP9 alpha/H.264/stacked, 손상·누락·codec/mask 불일치, 실패 전후 설정 동일/변조/누락, CLI 거절. appName 전달 초안·pin 준비는 `docs/progress/026-b2c-charcard-nva.md` 6회차. |

R6 계약 확정 추가 매핑: `src/test/uc1-shell-compat.contract.test.ts` 최종 IPC appName/일반 턴 누락, pin drift·paired proto 계약; `packages/shell/src/lib/__tests__/chat-service.test.ts` legacy wire; `ChatArea.installed-app.test.tsx` 실제 앱 이름·후속 일반 요청 유출0; `e2e/character-theme.spec.ts`1100/360px 기본·빈 목록·진행·성공·오류·재시도·키보드·폭과 실제 browser sendChatMessage→IPC 이름 전달. Rust `agent_grpc.rs::app_name_metadata_is_optional_and_preserved`는 native 도구 부재로 미실행. Agent archive 계약14개 및 별도 writer/read 프로세스로 실제 JSONL 보존 확인.

## UC-B2C-026-R7 — 0.2.6 판 정렬·서버 회귀·AX host 초안
사용자는 설치판 번호 0.2.6을 확인하고 카드/테마를 저장한 뒤 재시작·ADK 전환·취소·쓰기 장애·언어 전환에도 기존 설정을 보존한다. AX 사용자는 검토 내용을 본 뒤 직접 입력을 시작하고 단회 응답한다. AX 인증 host port가 없으면 기능을 활성화하지 않는다. 일반 chat/approval_response로 인증을 대체하지 않는다.

| UC | Test Coverage Map | 상태/검증 |
|---|---|---|
| UC-B2C-026-R7 | src/test/release-version.contract.test.ts | package/Tauri/Cargo/lock 0.2.6, 의존성 버전 유지 |
| UC-B2C-026-R7 | packages/shell/src/lib/__tests__/ax-approval-adapter.test.ts | 표시 전 입력 거절, 단회·경쟁·취소·변경·종료, false도 chat 전달0 |
| UC-B2C-026-R7 | packages/shell/e2e/ax-approval-draft.spec.ts | 기본/빈 화면/입력/성공/거절/360px, keyboard·ARIA·DOM bounds; host fixture이며 native 인증 아님 |
| UC-B2C-026-R7 | packages/shell/e2e/character-theme.spec.ts; packages/shell/src/lib/__tests__/character-theme.test.ts; packages/shell/src/lib/__tests__/config.test.ts | 저장/reload·실패 보존·locale; 추가 ADK/취소/경쟁 회귀는 별도 집중 시험 |

Rust 동작 변경은 없고 metadata 판만 정렬한다. native 설치판/실파일 복원·Windows/macOS/GPU·AX authenticated RPC는 기기/후속 계약 수용으로 Pending이다.

R7 P02 보강: chat-deeplink.test.tsx 첫 markdown lazy-load는 원문 fallback이 먼저 보이므로 변환된 버튼을 최대5초 기다린다. 느린 최초 import와 실제 미변환 실패를 구별하고 경로 버튼 계약은 유지한다.

## UC-B2C-026-R8 — 4060 실기 결함 회귀 (P01/P02)
사용자는 설정 단추 뒤 Tab/Shift+Tab으로 설정 안에서 페르소나에 도달하고 Esc로 닫아 설정 단추로 돌아온다. 비활성 browser/workspace/terminal은 초점을 받지 않는다. 물리 360 CSS px에서 입력과 보내기가 보인다. 카드 적용/인사 준비 중 300ms에 입력해도 글은 대화에 남거나 입력칸에 유지된다. 같은 원본을 다른 파일명으로 다시 적용해도 보관함은 한 장이며 기존 ID를 유지한다. 이름을 비우거나 공백만 입력한 첫 설정은 정상 문장으로 말한다.

Test Coverage Map: R8 → e2e/character-theme.spec.ts (기본/빈 보관함/적용 진행/성공/쓰기·파싱 오류와 재시도/360·1100px, Tab·역Tab·Esc·ARIA·경계); components/__tests__/ChatArea.installed-app.test.tsx (인사 준비 중 입력 보존); components/__tests__/OnboardingWizard.test.tsx (이름 없음); lib/__tests__/character-theme.test.ts (중복 원본). 실 Windows WebView2/키보드·GPU 수용은 기기 확인 목록, Rust 변경 없음.

| UC | 시험 경로 | 상태/판정 |
|---|---|---|
| UC-B2C-026-R8 | packages/shell/e2e/character-theme.spec.ts; packages/shell/src/components/__tests__/ChatArea.installed-app.test.tsx; packages/shell/src/components/__tests__/OnboardingWizard.test.tsx; packages/shell/src/lib/__tests__/character-theme.test.ts | 기본·빈 목록·진행·성공·오류 복구·360/1100px·초점/Tab/역Tab/Esc·원본 중복·300ms 입력 보존. Windows/native 수용은 별도 |

## UC-B2C-026-R9 — 메모 데이터 홈 수정 Agent 짝 갱신 (P01/P02)
설치·개발·검증은 메모가 데이터 홈을 따르는 Agent ecb879b080aa7e9bff7402687478dc16bdc6c49f를 같은 exact pin으로 선택한다. 다른 기능은 변경하지 않는다. Test Coverage Map: agent-pairing-drift.contract, agent-pairing, platform-matrix, uc-wire-v1-paired-proto 및 셸 전체 vitest. 실제 새 Agent archive의 memo 계약 시험으로 데이터 홈·legacy 보존을 확인한다. UI/Rust 로직 변경 없음; installer/native 실기는 별도 수용이다.

### UC-B2C-026-R10 — 늦은 ADK 복원과 AX host 장애

P01: ADK A의 설정 읽기 도중 B로 전환하거나 A→B→A로 돌아와도 이전 읽기 결과가 현재 카드·테마·언어를 덮지 않는다. 같은 ADK의 뒤늦은 이전 복원도 최신 복원을 덮지 않는다. 재시작을 흉내 낸 캐시 초기화 뒤 각 workspace의 카드 원본과 확장을 복원한다.
P02 Test Coverage Map: `adk-store.test.ts`의 두 workspace 재읽기·지연 응답·읽기 실패 회귀, `ax-approval-adapter.test.ts`의 ACK/capture/submit 예외·단회 소비 회귀. AX 실제 paired Agent broker 연결은 실행 폴더의 격리 clone으로 검증한다. UI 변경 없이 기존 AX 한/영·1100/360px와 카드 저장/reload browser 시나리오를 재실행한다. Native 저장 및 인증 backend 연결은 별도 수용이다.

| UC | Test Coverage Map | 확인 |
|---|---|---|
| UC-B2C-026-R9 | src/test/agent-pairing-drift.contract.test.ts; src/test/uc-wire-v1-paired-proto.contract.test.ts | 메모 데이터 홈 수정 exact 짝·proto 일치, 다른 짝 거절 |
| UC-B2C-026-R10 | packages/shell/src/lib/__tests__/adk-store.test.ts; packages/shell/src/lib/__tests__/ax-approval-adapter.test.ts | ADK 지연·왕복·최신 요청·캐시 재생성·읽기 실패 보존, 승인 host 예외 단회 소비 |
| UC-B2C-026-R10 | packages/shell/e2e/ax-approval-draft.spec.ts; packages/shell/e2e/character-theme.spec.ts | 승인 한/영·좁은 폭, 카드 저장/reload·오류 복구·입력 보존; 인증/native는 별도 |

## UC-B2C-026-R11 — 2070 인수 후 CSS 274px와 준비 안내 (P01/P02)
2070 실기(준, 11/4 06:12, build 41697964598)에서 판 번호·키보드·카드·300ms 입력 보존·중복 카드·빈 이름·메모 위치·재시작은 통과했다. 실제 창 360px의 CSS viewport 274px에서는 보내기가 잘렸다. 사용자는 CSS 274px에서도 입력과 보내기를 모두 볼 수 있어야 한다. 인사/카드 준비 중에는 role=status로 준비 중이며 글이 보존되고 준비 후 Enter/보내기를 다시 누르도록 안내한다. 자동 전송하지 않는다.

| UC | Test Coverage Map | 상태 |
|---|---|---|
| UC-B2C-026-R11 | packages/shell/e2e/character-theme.spec.ts; packages/shell/src/components/__tests__/ChatArea.installed-app.test.tsx | 274/360/1100px 기본·빈 입력·진행 안내·입력 보존·성공·오류/재시도·키보드/ARIA·DOM bounds. Native 274px 재확인은 기기 목록 |

## UC-B2C-026-R12 — 분리 실행 데이터 경계
분리 실행은 다른 ADK 를 절대 열지 않는다. NAIA_HOME이 있으면 사용자 홈 .naia의 포인터/설정을 읽지 않으며, 렌더 전에 네이티브 adk-path를 정본으로 복원한다. 포인터가 없으면 설정 화면으로 간다. 오래된 웹뷰 경로는 정본을 덮어쓸 수 없다.

P02: 두 시험 홈 A/B, 빈 B, 오래된 localStorage A, 읽기 오류, 재시작을 adk-store 단위/브라우저 시험으로 확인한다. Rust는 데이터홈 포인터 우선순위와 동일 JSON의 config/ui-config/slots-manifest mtime 보존·실제 변경 저장을 확인한다. 실제 Windows/macOS는 기기 확인 목록으로 분리한다. UI 레이아웃 변경 없음.

| UC | 테스트 파일 | 확인 내용 |
|---|---|---|
| UC-B2C-026-R12 | packages/shell/src/lib/__tests__/adk-store.test.ts; packages/shell/src/lib/__tests__/cli-detection.test.ts; packages/shell/e2e/adk-home-isolation.spec.ts; packages/shell/e2e/character-theme.spec.ts; packages/shell/src-tauri/src/data_home.rs; packages/shell/src-tauri/src/lib.rs | 두 홈/빈 포인터/오류/재시작·오래된 웹뷰 경로 차단·동일 JSON 세 설정 mtime 보존. 기본/빈 목록/진행/성공/오류/274·360·1100px은 카드 회귀. |

## UC-B2C-026-R13 — 설치 후 일반 첫 실행과 분리 홈

일반 신규 설치(NAIA_HOME 미지정/공백, adk-path 없음)는 Agent가 기동하여 기본 ADK 선택 첫 설정으로 진입한다. 비어 있지 않은 NAIA_HOME 분리 실행은 포인터가 없으면 Agent를 보류하고 다른 홈 ADK를 열지 않는다. 선택된 포인터는 양쪽 모두 기존 경로로 기동한다.

P02: lib.rs r13_spawn_policy 시험에 일반/공백/분리/선택 매핑. 실제 Linux binary에 CI verify-installed-smoke.mjs를 실행하여 수정 전 handshake timeout RED, 수정 후 handshake+BGM+번들 Node GREEN 및 Node 제거 RED를 확인한다. 기존 r12 native 포인터/동일 설정 보존과 Shell 전체 시험을 재검증한다. UI 코드는 변경하지 않으며 기존 첫 설정 흐름을 유지한다. Windows/macOS 실제 설치는 기기 목록에 남긴다.

| UC | Test Coverage Map | 검증 |
|---|---|---|
| UC-B2C-026-R13 | packages/shell/src-tauri/src/lib.rs; packages/shell/scripts/verify-installed-smoke.mjs; packages/shell/scripts/__tests__/verify-installed-smoke.test.ts; packages/shell/e2e/adk-home-isolation.spec.ts; packages/shell/e2e/character-theme.spec.ts | r13_spawn_policy 일반/공백/분리/선택; Linux 설치 배치에서 CI smoke RED→GREEN·Node 제거 RED, 실제 Tauri 설정 파일 보존; 기존 기본/빈 목록/진행/성공/오류/좁은 폭과 키보드/ARIA 회귀 |

## UC-B2C-026-R14 — dev 앱스토어 설치판 (#792)
P01: workflow_dispatch instance=dev로 빌드하면 dev 웹/API를 사용하며 산출물·설치 이름·창 제목에 dev가 보인다. 입력 생략 및 push는 prod다. 잘못된 instance는 빌드를 거절한다.
P02 Test Coverage Map: scripts/__tests__/installer-instance.test.ts가 기본/prod/dev/잘못된 입력, 세 Vite 환경변수, 생성 conf 이름/창 설정 보존과 workflow 연결을 검증한다. Shell 전체 Vitest와 actionlint(설치되어 있으면)를 실행한다. UI 컴포넌트/Rust는 변경하지 않는다. 설치판 실기·GPU·서명은 별도 인수다. 이번 slice는 이름 표시이며 identifier/공용 NAIA_HOME/ADK 격리를 보장하지 않는다.

| UC | Test Coverage Map | 검증 |
|---|---|---|
| UC-B2C-026-R14 | packages/shell/scripts/__tests__/installer-instance.test.ts; packages/shell/scripts/stage-runtime.mjs; .github/workflows/build-installers.yml | prod 기본·dev 주소와 이름·오입력 거절·창 옵션 보존·CI 연결 |

## UC-B2C-026-R15 — Linux 설치 미디어 및 개발판 묶음 (#792)
Linux 사용자는 온보딩 NVA 영상이 실패해도 정지 그림을 보고 입력을 계속한다. AppImage는 호스트와 섞이지 않는 GStreamer 플러그인·scanner·환경 hook을 포함한다.

| UC | Test Coverage Map | 검증 |
|---|---|---|
| UC-B2C-026-R15 | packages/shell/scripts/__tests__/linux-media.test.ts; packages/shell/src/components/__tests__/VideoAvatarCanvas.test.tsx; packages/shell/src/components/__tests__/ResilientVideo.test.tsx; packages/shell/e2e/onboarding-fresh.spec.ts | 옵션·CI 플러그인 검사, 정상/오류/무응답/모델 전환, 360·1100px 정지 그림·키보드 입력. 빈 모델은 기존 오류 상태, 목록·저장 변경 없음. Rust 변경 없음. |

### UC-B2C-026-R15 — 개발판 Vosk 묶음 보강
개발판 설치 빌드는 productName=Naia-dev여도 검증된 Vosk를 탐색해 Linux 산출물을 만든다.

| UC | Test Coverage Map | 검증 |
|---|---|---|
| UC-B2C-026-R15 | packages/shell/scripts/__tests__/linux-vosk.test.ts; packages/shell/scripts/__tests__/platform-matrix.test.ts | 실제 ELF DT_NEEDED 탐색 실패→성공, prod/dev·공백 경로·기존 환경 보존·다른 OS 무변경, core build→Tauri 환경 전달 순서. 실 linuxdeploy prod 성공/dev 실패→둘 다 성공은 실행 결과 참조. |

## UC-B2C-026-R16 (#792)
설정의 직접 설정 모델 목록이 하나면 이름 표시와 적용 시 main 역할의 모델이 일치한다. 목록 도착 후 설정 이벤트가 빈 모델을 재주입해도 적용 가능하다. 빈 목록/ASR 전용은 대화 모델을 만들지 않고, 두 모델은 선택을 유지한다. 영상 오류는 정지 그림 복구를 유지하며 진단 상태를 기록한다.

Test Coverage Map: SettingsTab.test.tsx 단일 모델+config event→Apply; prebaked-renderer.test.ts 디코더 오류 진단; nva-prebaked.spec.ts 기존 좁은 폭/오류 복구/키보드 브라우저 회귀.

| UC | 시험 파일 | 확인 |
|---|---|---|
| UC-B2C-026-R16 | packages/shell/src/components/__tests__/SettingsTab.test.tsx; packages/shell/src/lib/avatar/__tests__/prebaked-renderer.test.ts; packages/shell/e2e/ollama-settings.spec.ts; packages/shell/e2e/nva-prebaked.spec.ts; packages/shell/e2e/onboarding-fresh.spec.ts | 단일 모델 표시/저장/설정 이벤트, ASR 혼합/복수 모델, 디코더 진단, 360/1100px 키보드 적용과 정지 그림 |


### UC-B2C-026-R17 — 대화 사이 기억 (#792)
대화 A에서 “내 할 일은 제안서 작성”, “다음 주 보라 님 답사 간다”라고 말한다. 기억 목록에 사실이 표시되고 셸을 다시 켠 뒤 새 대화 B의 “내 할 일 뭐였지?”에 저장한 사실로 답한다. 작은 LLM 미설정/접속 실패는 메인 두뇌로 대체하며 설정에서 알린다. 임베딩 없음은 경고와 로컬 주소 설정 길을 제공하고 제한된 키워드 회상으로 동작한다. 기억 목록은 정리 대기 건수를 표시한다. Linux 비밀 저장 도구 누락은 쉬운 말로 복구를 안내한다.

| Test Coverage Map — R17 | 검증 |
|---|---|
| 저장→사실 추출→재시작→새 대화 | 실제 memory adapter + 가짜 LLM/임베딩, 최근 사실·오류 재시도 |
| 설정 기본/빈 값/진행/성공/접속 실패 | SmallLlmSection 컴포넌트와 실 브라우저, 값 저장·메인 대체 표시 |
| 기억 빈 목록/정리 대기/완료/오류 | SettingsTab, Rust 읽기, 키보드·ARIA·360/1100px UX |
| Linux 저장 실패 | .deb libsecret-tools, AppImage 기동 검사, 쉬운 말 오류 |

R17 검증 연결: `memory-role-summarizer.contract.test.ts`(재개방 및 대화 처리기), `uc1-memory-process.integration.test.ts`(실 프로세스 재시작, 임베딩 없음/가짜 임베딩), `memory-settings.spec.ts`(360/1100px 빈 목록·대기·성공·오류 복구·로컬 임베딩 설정), `SmallLlmSection.test.tsx`, `linux-media.test.ts`, Rust `r17_pending_tests`. 설치된 준 3090 모델 자체의 정확도와 실 장치 인수는 별도이며 자동 시험의 가짜 답변을 실 모델 품질로 해석하지 않는다.

R17 exact Agent pin: `c34410479779a8d290eaf819ac18674764103849` (R9의 ecb879b 이력보다 우선). proto SHA는 유지하고 memory는 아래의 R17 exact pin으로 올린다. 로컬 메인 사실 추출의 저장 제한은 30초다.

R17 memory exact pin은 `ab1f8002d31bffacf4779760eda727cc57a658a8` / 0.1.4로 올린다. e8cbd6f에서 fetch 주입·유한 재시도·요약 실패 전달만 추가한다. 실제 고정 소스에서 Agent의 생성자 훅과 요청별 ALS 문맥이 연결됨을 확인했고 memory 인증/삭제69개·Agent 관련290개가 통과했다.

| UC | 시험 파일 | 확인 |
|---|---|---|
| UC-B2C-026-R17 | packages/shell/src/components/__tests__/SmallLlmSection.test.tsx; packages/shell/src/components/__tests__/SettingsTab.test.tsx; packages/shell/e2e/memory-settings.spec.ts | 작은 모델 설정·기억 목록 빈/대기/완료/오류·360/1100px. 저장→재시작→새 대화 회상은 Agent 쪽 memory-role-summarizer.contract·uc1-memory-process.integration |

### UC-B2C-026-R18 — 기억 수정 통합과 슬라이드 기본 배치 (#792 P01/P02)
R17 기억 A→사실>0·대기0→SIGTERM→새 B 회상을 Agent bfa2aa9 / Memory ab1f800의 정확한 API로 검증한다. off·승인 누락·실패 재시도와 0.2.6 설정·캐릭터 제스처를 유지한다. Slides 집중·영상·낭독 중 기본 아바타 칸과 사용자가 선택한 pan/zoom을 유지한다. P02: uc1-memory-process, memory-consolidation, VideoAvatarCanvas, prebaked-renderer, ChatArea, sentence-pipeline 및 slides-sidecar 브라우저/기억 UI 360·1100px 시험에 매핑한다. CSS 배치 fixture는 실 캐릭터 화질/설치판 인수와 구분한다.

| UC | 시험 파일 | 확인 |
|---|---|---|
| UC-B2C-026-R18 | packages/shell/src/components/__tests__/VideoAvatarCanvas.test.tsx; packages/shell/src/lib/avatar/__tests__/prebaked-renderer.test.ts; packages/shell/src/components/__tests__/ChatArea.test.tsx; packages/shell/src/lib/tts/__tests__/sentence-pipeline.test.ts; packages/shell/e2e/slides-sidecar.spec.ts; packages/shell/e2e/memory-settings.spec.ts | 슬라이드 집중·영상·낭독 중 아바타 칸·pan/zoom 유지, 기억 UI 360·1100px. 기억 통합 회상은 Agent 쪽 uc1-memory-process·memory-consolidation |
### UC-REGRESSION-HOST-BINDING (#853)
회귀 실행자는 옛 host 필드의 이관 오류, 활성 기계의 누락·빈 값·잘못된 hash, 가상 호스트 불일치를 기록 작성 전에 거부한다. 일치하는 바인딩만 실행할 수 있다.

P02: `src/test/regression-host-privacy.contract.test.ts` — 가상 hostname/platform으로 legacy(정상 hash 동반 포함), 누락, 빈 값, malformed, 불일치, 일치 및 OS 불일치 동작 검증. 공개 기록의 `ranOn.host === machine` 확인. UI/Rust 변경 없음.

Test Coverage Map (P02)

| UC | 시험 파일 | 확인하는 것 |
|---|---|---|
| UC-REGRESSION-HOST-BINDING | `src/test/regression-host-privacy.contract.test.ts` | 옛 host 이관 오류, 누락·빈 값·잘못된 hash·불일치 거부, 일치 바인딩만 실행 |

## UC-USAGE-EVENTS — 동의한 셸의 누름·화면 이동 통계

사용자는 첫 실행(기존 설치 포함) ADK 설정 전에 사용 통계 허용/거절을 고르고 설정 일반에서 변경한다. 선택 전에는 통계 번호·사건·대기열·요청이 없다. 거절해도 앱을 계속 사용한다. 끄기는 즉시 모든 창에 반영하고 미전송 사건을 버린다. 도입·설정·대화·기본 앱 제어의 고정 이름표는 [대조표](progress/usage-events/event-inventory.md)를 따른다.

### Usage events Test Coverage Map (P02)

| 시나리오 | 검증 파일 / 그룹 |
|---|---|
| UC-USAGE-EVENTS | `packages/shell/src/lib/__tests__/usage-events.test.ts`: 미선택/거절 0건, 허용 후 최초 관측, 끄기·재켜기·창 경합 |
| 허용 목록·값 검사·본문 2KB·개인 정보 칸 없음, 묶음·실패·포화·만료 | packages/shell/src/lib/__tests__/usage-events.test.ts |
| 동의 기본/거절/허용/저장 오류·좁은 폭·키보드, 빈 목록/진행은 해당 없음(두 선택 단추), 실제 UI | packages/shell/e2e/usage-events.spec.ts |
| BroadcastChannel 또는 Web Locks 부재 시 동의·설정 선택 생략 및 저장 없음 | packages/shell/e2e/usage-events.spec.ts |
| 설정 로그인 성공·잔액 조회 뒤 성공 사건, 브라우저 실패 사건 없음 | packages/shell/src/components/__tests__/SettingsTab.test.tsx |
| 독립 Slides 실제 빌드의 시작 및 셸 패키지 버전 주입 | packages/shell/e2e/slides-standalone-build.spec.ts |
| 14개 언어 동일 키·한국어/영어 실제 문구 | packages/shell/src/lib/__tests__/i18n-user-facing.test.ts |
| 네이티브 분류 | 기존 distribution.rs/배포 시험 재사용, Rust 변경 없음 |
| DOM 누름 선언과 허용 목록/문서 전수 정합 | packages/shell/src/lib/__tests__/usage-inventory.test.ts |

수신처 미승인 상태에서 Azure 실수신·비용/권한/보고 시험은 완료로 주장하지 않는다.

## UC-BROADCAST-STREAM-026 — OBS 없이 나이아 쉘에서 바로 방송을 송출한다 (0.2.6)

사용자는 설정의 방송 절에서 플랫폼(유튜브·트위치·치지직·숲), 서버 주소, 해상도(1080p30/720p30), 방송 키를 설정하고 AI 막대(AiControlBar)의 방송 단추로 RTMP(S) 송출을 시작·중지한다. 방송 키는 비밀 저장소에 보관하고 화면과 로그에서는 가린다(`***`). 리눅스(웨이랜드)에서는 포털 ScreenCast 창 하나(`persist_mode=2`, 복원 토큰을 앱 설정에 저장해 허용은 처음 한 번만)로 잡은 PipeWire 화면 노드와, PipeWire 가상 싱크 `naia-broadcast-mix`에 나이아 프로세스 트리(셸·WebKitWebProcess)의 `Stream/Output/Audio` 출력 포트를 스피커 연결을 유지한 채 2초마다 이어 만든 `naia-broadcast-mix.monitor` 소리를 GStreamer 파이프라인(`pipewiresrc` + `pulsesrc` → `nvh264enc`/`x264enc` + `avenc_aac`/`voaacenc` → `flvmux` → `rtmp2sink`)으로 내보내고, 방송이 끝나면 가상 싱크와 연결을 정리한다. 윈도우에서는 `ffmpeg`(`gdigrab` + stdin PCM) 길을 유지하며, 공유 AudioContext `AudioWorklet` 웹 오디오 브리지는 운영체제 오디오 루프백 대체 길로 남긴다. 방송 중 유튜브 반주를 고르면 막지 않고 `"저작권 곡이면 방송이 멈출 수 있어요"` 한 줄 알림만 표시한다.

| 상태 | 사용자 기대 |
|---|---|
| 기본·빈 키 | 방송 키가 없으면 AI 막대의 방송 단추는 비활성화된다. 설정 방송 절에서 플랫폼을 고르면 기본 RTMP(S) 서버 주소가 채워진다. |
| 진행(방송 중) | 방송 단추에 빨간 점과 경과 시간(`MM:SS` / `HH:MM:SS`)이 표시된다. 유튜브 반주를 고르면 재생을 막지 않고 `저작권 곡이면 방송이 멈출 수 있어요` 한 줄 알림만 보인다. |
| 오류·복구 | 송출 프로세스(GStreamer 또는 ffmpeg)가 예기치 않게 종료되면 상태를 `끊김`으로 바꿔 알리고 10초 간격으로 최대 3회 자동 재시작한다. |
| 종료·기록 | 방송을 끄면 리눅스 가상 싱크(`naia-broadcast-mix`)와 포트 연결을 지우고 `<ADK>/data-private/broadcast/log.jsonl` 에 `{start, end, minutes, answers, credits_used, brain, platform, encoder, drops}` 한 줄을 기록한다. |

Test Coverage Map (P02)

| UC 상태·행동 | Vitest·Rust 파일/그룹 | 로컬·실기 증거 |
|---|---|---|
| 플랫폼별 키프레임·비트레이트 프리셋, 방송 키 `***` 마스킹, 사이드카 경로 해석, 48kHz 스테레오 PCM 묶음, 방송 종료 `log.jsonl` 기록, 방송 중 유튜브 반주 허용 + 저작권 한 줄 알림 | `packages/shell/src-tauri/src/broadcast.rs` — `platform_presets_match_keyframe_and_bitrate_table`, `stream_key_is_always_redacted_with_asterisks`, `resolve_ffmpeg_path_prefers_sidecar_then_env_then_path`, `append_broadcast_log_writes_single_jsonl_record`, `pack_f32_stereo_to_s16le_interleaves_and_clamps_samples`; `packages/shell/src/lib/__tests__/broadcast.test.ts` | Vitest 및 3090 `cargo test --lib broadcast` |
| 리눅스 PipeWire 가상 싱크(`naia-broadcast-mix`)·프로세스 트리 오디오 노드 탐색·링크·해제, 포털 ScreenCast(`persist_mode=2`, `restore_token`) 및 GStreamer 파이프라인(`pipewiresrc` + `pulsesrc` → `nvh264enc`/`x264enc` + `avenc_aac`/`voaacenc` → `flvmux` → `rtmp2sink`) 구성 | `packages/shell/src-tauri/src/broadcast.rs` — `linux_gstreamer_pipeline_args_and_redaction`, `pipewire_process_tree_audio_port_matching`, `portal_screencast_restore_token_roundtrip` | 3090 `pw-play` 시험음 + `naia-broadcast-mix.monitor` 5초 녹음 실측; 포털 창 선택은 사람 허용 1회 필요 |

## UC-NVA-BROADCAST-HOTFIX — 방송 화면 시험 자산 제거 (#451 후속)

P01: 방송 중 클립 전환·interrupt 이후 이전 재생 시작 타이머가 오류를 만들지 않는다. 실제 로딩 실패에도 시험 VRM 캡처를 표시하지 않고 투명하게 유지하며 기존 상태 안내를 제공한다. 시험용 VRM 프리셋 두 개를 제거한다.

P02 Test Coverage Map:

| 상태/시나리오 | P04 검증 |
|---|---|
| interrupt/루프 전환, 이전 play의 늦은 reject, 현재 클립의 실제 timeout | `packages/shell/src/lib/avatar/__tests__/prebaked-renderer.test.ts` |
| 기본·진행·성공, 디코더 거절·무응답 오류 및 이미지 없는 투명 상태 | `packages/shell/src/components/__tests__/VideoAvatarCanvas.test.tsx`, `packages/shell/src/components/__tests__/ResilientVideo.test.tsx` |
| 정상 네 VRM 프리셋과 카드 | `packages/shell/src/lib/__tests__/avatar-presets.test.ts`, `packages/shell/e2e/205-onboarding-avatar-grid.spec.ts` |
| 빈 미디어·로딩·성공·오류·재마운트 복구, 360/1100px, 상태 안내·키보드 입력·투명 DOM | `packages/shell/e2e/broadcast-transparent-fallback.spec.ts` |

Rust 변경 없음. 실제 3090 방송 운영 수용과 브라우저 IPC fixture 검증은 구분한다.

P04/P05: 관련 Vitest 35/35, 최종 renderer 22/22, Shell typecheck 통과. Playwright 정상 카드·레이아웃 3/3 및 투명 오류 360/1100px 2/2 통과. 오류 상태는 기존 polite status로 안내하며 이미지와 canvas는 보이지 않고 키보드 입력은 유지된다. 재마운트 시 로딩 상태로 복구한다. 스크린샷·DOM·폭 검토에서 정보 위계와 가로 넘침 이상 없음. 신규 입력/제어 및 Rust 변경 없음. 전체 Shell 실행의 비관련 실패는 결과 보고서에 별도 기록한다.

### UC-NVA-BROADCAST-HOTFIX browser regression verification (#451, #855)

P01–P03: preserve authored greeting playback in Linux Chromium while retaining the WebKitGTK MediaSource workaround; a media failure remains transparent with keyboard input usable. Use deterministic avatar crop assets and native workspace boot fixtures. Korean layout is measured after Markdown paints; Slides video labels follow the fixture locale.

| Scenario | P02/P04 verification |
|---|---|
| Desktop/narrow avatar crop; native workspace startup | `packages/shell/e2e/205-onboarding-avatar-grid.spec.ts`, `packages/shell/e2e/900-startup-latency.spec.ts` |
| Authored greeting playback 360/1100px and decoder routing | `packages/shell/e2e/character-theme.spec.ts`, `packages/shell/src/lib/__tests__/local-media-url.test.ts` |
| Korean text/long URL; failed media with keyboard input 360/1100px | `packages/shell/e2e/chat-korean-keepall.spec.ts`, `packages/shell/e2e/onboarding-fresh.spec.ts` |
| Installed video narration, pause/resume, narrow layout and locale | `packages/shell/e2e/slides-sidecar.spec.ts` |
## UC-WEB-KIOSK-FIX7B — 대표님 6판 실주소 지적 나머지 8건 (2026-11-08)

6판 실주소 시연 검수에서 지적된 나머지 8건을 해결한다:
1. **가로·세로 손 전환 단추(`FR-WEB-KIOSK-FIX7B.1`)**: 화면 방향 자동 판단과 별도로 사용자가 가로 배치(`landscape`)·세로 배치(`portrait`)를 직접 바꾸는 아이콘 단추(`data-testid="layout-orientation-toggle"`)를 두고 선택 상태를 기억한다. 휴대폰 세로(`412x915`)에서 가로 배치를 고르면 가로 배치로 그리고, 가로 화면(`915x412`, `1440x900`)에서 세로 배치를 고르면 세로 배치로 그린다.
2. **아래 줄 AI·TTS·방송 글자를 아이콘으로(`FR-WEB-KIOSK-FIX7B.2`)**: 대화창 위 줄(`.chat-header` 안 `AiControlBar`)의 `"AI"`, `"TTS"`, `"방송"` 글자 단추를 아이콘 단추로 바꾸고 켜짐·꺼짐이 아이콘 색·모양으로 보이게 하며 `title`·`aria-label`로 이름을 유지한다. 휴대폰 폭(`412px`)에서 한 줄에 들어간다.
3. **아바타 아이콘과 확대·축소·이동 정리(`FR-WEB-KIOSK-FIX7B.3`)**: 아바타 영역 오른쪽 아래 구석의 작은 단추들을 아바타 아이콘 단추(`data-testid="avatar-controls-toggle"`) 하나로 묶고, 누르면 확대(`+`)·축소(`−`)·이동(`✥`, 회전 `⊕` 포함)·위치 초기화(`⌂`) 및 배치 전환 단추가 펼쳐지게 정리한다.
4. **가로 배치 처음 아바타 영역 비율(`FR-WEB-KIOSK-FIX7B.4`)**: 가로 배치일 때 처음 아바타 영역 비율을 줄여 대화창이 주가 되도록 초기 대화창 높이 비율을 높이고(`KIOSK_SHELL_CHAT_HEIGHT_RATIO = 0.76`), 사용자가 바꾼 대화창 높이·가로 폭 비율을 기억한다.
5. **가로 배치 오른쪽 `"naia-adk 프로젝트를 읽지 못했습니다"` 패널 제거와 대화창 잘림 방지(`FR-WEB-KIOSK-FIX7B.5`)**: 웹 시연판(`isKioskDemo()`)에서는 데스크톱 전용 프로젝트 선택 패널(`projects` 앱)을 빼고, 데스크톱(`1440x900`)과 휴대폰 가로(`915x412`) 모두에서 대화창이 잘리지 않게 한다.
6. **캐릭터 카드·페르소나·`AGENTS.md` 역할 분리(`FR-WEB-KIOSK-FIX7B.6`, 결정 문서 3절 그대로)**:
   - `KIOSK_AGENTS_MD`에서 1절 `"지나가 누구인가"` 정체성을 빼고 `"지금 캐릭터는 페르소나 설정(캐릭터 카드)을 따른다."` 한 줄만 둔다(일하는 규칙·근거 규칙·도구는 그대로 유지).
   - `KIOSK_PERSONA_MD`(`persona/jina.md`)와 `config-seed.ts`의 지나 페르소나 기본값을 **지나 캐릭터 카드 한 장**(`chara_card_v2` JSON: `name: "지나"`, `description`, `personality`, `scenario`, `first_mes` = 시연판 첫 인사, `mes_example`)으로 옮겨 시연판 첫 실행 때 카드 라이브러리에 들어가 적용된 상태로 시작하게 한다(지나 정지 그림 `/nva/jina/speech/neutral-head.png` 포함).
   - 지나 카드를 지나 NVA 테마(`nvaModel: "jina"`, 목소리 설정값 그대로, 배경)와 묶어 다른 카드를 적용했다가 지나 카드로 돌아오면 지나 테마로 돌아온다.
   - **웹 시연판 지나 테마 배경**: 웹 시연판(`isKioskDemo()`)의 지나 테마 기본 배경(`KIOSK_JINA_THEME.backgroundVideo`)은 웹 번들 자산인 사무실 배경(`"naia-autumn-office-live.mp4"`, `WEB_DEFAULT_BACKGROUND`)을 쓰며, 웹 모드에서 테마나 설정이 가리키는 배경 파일이 `WEB_BACKGROUND_ASSETS`에 없을 때는 빈 화면이 되지 않도록 콘솔 경고(`Logger.warn`) 한 줄을 남기고 기본 배경(`WEB_DEFAULT_BACKGROUND`)으로 돌아간다(데스크톱 앱 동작은 그대로 유지).
   - 페르소나 탭에서 적용된 카드의 칸(이름, 소개 `description`, 성격, 상황, 첫 인사 + `alternate_greetings` 고르기, 예시 대화, 로어북 항목 목록, 카드 쪽 지시 `system_prompt`·`post_history_instructions`, 만든 사람·메모·꼬리표)을 모두 보이고 고칠 수 있게 하며, 고친 칸은 `"카드에서 바꿈"` 표시를 붙이고 `"카드 원래대로"` 단추로 되돌린다. 고친 값은 실제 대화 시스템 프롬프트에 들어가며, 카드가 도구 권한·모델·안전 규칙을 못 바꾸는 계약은 그대로 지킨다.
7. **웹 시연판 방송 단추 숨김, 대화창 위 네 단추(`FR-WEB-KIOSK-FIX7B.7`)**: 웹 시연판 빌드(`VITE_NAIA_KIOSK_DEMO=1`)에서 방송 기능 단추를 숨기고 캐릭터 카드 불러오기는 그대로 둔다. 14판(2026-11-13)부터 AI 참견·능동발화 단추는 다시 보이고, 대화창 위에는 AI 참견·말하기·능동발화·아바타 마크 네 단추만 보인다(방향 토글은 숨김).
8. **목소리 BC250 직결 흔적 지우기(`FR-WEB-KIOSK-FIX7B.8`)**: `packages/shell/src/lib/config-seed.ts`의 `KIOSK_DEMO_TTS_HOST`와 `vllmTtsHost: KIOSK_DEMO_TTS_HOST` 시드를 지운다(`synthNextain` 게이트웨이 `/v1/audio/speech` 경로와 8초 브라우저 대체 경로 모두 이 값을 쓰지 않음을 확인). `KIOSK_DEMO_TTS_VOICE`는 바꾸지 않는다.

### Test Coverage Map — UC-WEB-KIOSK-FIX7B

| 상태 | 검증 | 시험 |
|---|---|---|
| 기본 | 가로·세로 손 전환 단추 기본 표시·상태 기억, AI·TTS·방송 아이콘 단추(`title`·`aria-label`), 아바타 구석 아이콘 1개 묶음 및 펼침, 가로 배치 초기 대화창 비율 확대·비잘림, 시연판 `projects` 앱 제외, 지나 캐릭터 카드+테마 기본 적용, 시연판 방송·AI 참견 숨김, `KIOSK_DEMO_TTS_HOST` 제거 | `AiControlBar.test.tsx`, `AppMainContent.test.tsx`, `kiosk-demo.test.ts`, `character-theme.test.ts`, `SettingsTab.test.tsx` |
| 빈 목록 | 첫 실행 빈 저장소에서도 지나 캐릭터 카드와 지나 NVA 테마가 라이브러리에 시드되어 적용된 상태로 시작 | `kiosk-demo.test.ts`, `character-theme.test.ts` |
| 진행 | 페르소나 탭에서 적용된 카드의 모든 칸 편집 중 `"카드에서 바꿈"` 표시 및 `"카드 원래대로"` 복원 동작 | `character-theme.test.ts`, `SettingsTab.test.tsx` |
| 성공 | 카드 칸 수정 내용이 실제 대화 시스템 프롬프트(`config.persona` / `buildKioskSystemPromptFromSnapshot`)에 반영되고, 다른 카드 적용 후 지나 카드로 돌아오면 지나 테마(`nvaModel: "jina"`, 목소리, 웹 시연판 지나 테마 배경 `naia-autumn-office-live.mp4`) 복원 및 미설치 웹 배경 시 콘솔 경고 후 기본 배경 폴백 | `character-theme.test.ts`, `kiosk-demo.test.ts`, `adk-snapshot-fs.test.ts`, `SettingsTab.test.tsx` |
| 오류·보안 경계 | 손상된 카드 거절 및 카드가 도구 권한(`enableTools`/`allowedTools`)·모델(`provider`/`model`)·안전 규칙(`AGENTS.md`/`rules/response-rules.md`)을 바꾸지 못함 | `character-theme.test.ts`, `kiosk-demo.test.ts` |
| 좁은 폭 / 반응형 | 휴대폰 세로(`412x915`), 휴대폰 가로(`915x412`), 데스크톱(`1440x900`)에서 대화 머리 한 줄 유지, 손 전환 배치 전환, 대화창 잘림 없음 | `AiControlBar.test.tsx`, `AppMainContent.test.tsx`, `fix7b-shots` 캡처 |

## UC-WEB-KIOSK-FIX7C — 7판 고침 셋째 묶음: 매팅 머리카락·동작 구멍 제거, 캔버스 고화질 버퍼·확대, 슬라이드 앱 노출 (2026-11-08)

7판(`fix7`·`fix7b`) 적용 뒤 발견된 아바타 매팅 구멍, 화면 축소·확대 저해상도 흐림, 웹 시연판 슬라이드 앱 목록 누락을 해결한다:
1. **머리 위 점 및 동작 클립 구멍 제거(`FR-WEB-KIOSK-FIX7C.1`)**: `nva-chromakey-gl.ts`(`alpha-repair`)와 `nva-stacked-alpha-gl.ts`에서 바깥 윤곽선(어깨·팔·목)의 검은 줄 제거와 색 복원은 유지하되, 어두운 머리카락 안쪽 픽셀을 밝게 띄우거나 침식해 노란·갈색 배경 점이 비치지 않게 하고, 대기(`idle.webm`)·발화(`talking-ko.webm`)·동작 클립(`greeting.webm`·`guidance.webm`·`idea.webm`·`happy.webm`) 전부의 머리카락·몸통 안쪽 구멍을 주변 깨끗한 색으로 메운다. 오목한 바깥 배경(귀·턱·포니테일 틈·고양이 귀 사이)은 메우지 않는다.
2. **캔버스 버퍼 표시 크기×확대×화소 비율 맞춤 및 `imageSmoothingQuality="high"`(`FR-WEB-KIOSK-FIX7C.2`)**: `VideoAvatarCanvas.tsx`에서 캔버스 버퍼를 고정 `720×1280` + CSS `scale(zoom)`으로 늘리는 대신, `표시 크기 × zoom × min(devicePixelRatio, 2)`로 맞추고 `ResizeObserver`와 `zoom` 변경 때 다시 맞춘다. `VideoAvatarCanvas.tsx`, `prebaked-renderer.ts`(`ctx`·`offscreenCtx`·동작 클립 경로 포함), `nva-procedural-motion.ts` 모든 2D 컨텍스트에 `imageSmoothingEnabled = true; imageSmoothingQuality = "high"`를 적용해 `1920×1080`(화소 비율 1·1.25) 등 축소·확대 화면 모두에서 고화질을 유지한다.
3. **웹 시연판 앱 목록에 슬라이드 앱 노출(`FR-WEB-KIOSK-FIX7C.3`)**: 이미 있는 `SlidesViewer.tsx`·`SlidesCenterArea.tsx`와 `lib/kiosk-demo/slides.ts`(IR 공개 덱 `ir-public.json`)를 사용해 웹 시연판(`isKioskDemo()`) 시작 시 `land.naia.slides` 앱을 등록하고, 데스크톱 앱 막대(`AppBar`)와 휴대폰 세로 메뉴(`.web-mobile-menu-list`) 모두에서 슬라이드 아이콘을 보여 주며, 열면 IR 공개 덱 첫 장이 뜨고 대화로 `"다음 장"`을 말하면 2장으로 넘어간다.

### Test Coverage Map — UC-WEB-KIOSK-FIX7C

| 상태 | 검증 | 시험 |
|---|---|---|
| 기본 | `nva-chromakey-gl`·`nva-stacked-alpha-gl` 내부 구멍 메움 및 바깥 테두리 침식 분리, 캔버스 버퍼 `표시 크기 × zoom × dpr` 및 `imageSmoothingQuality="high"`, 시연판 앱 목록 `land.naia.slides` 노출 | `VideoAvatarCanvas.test.tsx`, `prebaked-renderer.test.ts`, `nva-stacked-alpha.test.ts`, `slides.test.ts` |
| 빈 목록 / 초기 | 시연판 부팅 시 대화 입력 전에도 앱 목록에 슬라이드 앱 아이콘이 표시되고 클릭 시 IR 공개 덱 1장 표시 | `slides.test.ts`, `fix7c-shots/after-slides-app.png` |
| 진행 | 동작 클립(`greeting`·`guidance`·`idea`·`happy`) 재생 및 발화(립싱크) 중에도 고화질 버퍼와 매팅 구멍 메움이 동일하게 적용됨 | `prebaked-renderer.test.ts`, `fix7c-shots/after-motion-*.png` |
| 성공 | 슬라이드 앱 열기 후 `"다음 장"` 대화로 2장 전환, 확대(`zoom=2`, `zoom=1.5`) 및 `dpr=2`·`1920x1080`(`dpr=1`·`1.25`)에서 버퍼 크기·화질 확인 | `VideoAvatarCanvas.test.tsx`, `slides.test.ts`, `fix7c-shots` |
| 오류·보안 경계 | 비시연판 웹 모드에서는 데스크톱 전용 슬라이드 명령 차단 유지, 오목한 바깥 배경(귀·목·포니테일 틈) 오탐 메움 0 | `slides.test.ts`, `fix7c-shots` |
| 좁은 폭 / 반응형 | 휴대폰 세로(`412x915`) 메뉴에서 슬라이드 앱 열기·닫기(`✕`), 데스크톱(`1440x900`, `1920x1080`) 반응형 확인 | `fix7c-shots` 캡처 |

## UC-WEB-KIOSK-FIX7D — 웹 시연판 탐색기 배치 유지 및 유튜브 재생 (2026-11-08)

7판 넷째 묶음(`fix7d`)으로 대표님이 앞서 지적한 두 가지 문제를 해결한다:
1. **탐색기 누르면 배치가 가운데로 초기화되는 결함 해결(`FR-WEB-KIOSK-FIX7D.1`)**:
   - 웹 시연판(`VITE_NAIA_KIOSK_DEMO=1`, `--mode web`)에서 파일 탐색기 단추(`AppBar`의 `workspace` 탭 `📁`, 휴대폰 메뉴의 `📁 작업 공간`, 또는 `WebWorkspace` 안의 `📁 파일 탐색기` 접기·펼치기 단추 `web-workspace-tree-toggle` / `web-workspace-tree-collapse`)를 눌러 열고 닫아도 사용자가 정한 배치(가로·세로 `layoutOrientation`, 아바타 영역 비율 `chatHeight`·`chatHeightRatio`·`naiaWidth`, 패널 위치 `naiaWidth`·`chatMode`·`railCollapsed`)가 기본 가운데 배치(`38vw` / `44vw`)로 초기화되거나 덮어써지지 않는다.
   - 휴대폰(세로 화면 및 수동 세로 배치)은 파일 탐색기 트리가 기본 닫힘으로 시작하고 닫으면 본문 보기 영역이 가로 폭을 꽉 채우는(`fix7` 결정) 동작을 그대로 지킨다.
2. **웹 시연판 유튜브·BGM 재생(`FR-WEB-KIOSK-FIX7D.2`)**:
   - 웹 시연판(`VITE_NAIA_KIOSK_DEMO=1`, `--mode web`)에서 `"유튜브 틀어 줘"`(또는 `"음악 틀어 줘"`, `"노래 틀어 줘"`, `"유튜브 멈춰"` 등)를 대화로 요청하거나 상단 BGM·유튜브 재생기(`BgmPlayer`)를 누르면 데스크톱 전용 막힘 없이 열쇠 없는 브라우저 호환 방식(`youtube-nocookie.com/embed/...` iframe API 및 내장 공개 카탈로그 검색 폴백)으로 실제 재생기가 뜨고 재생·정지된다.

### Test Coverage Map — UC-WEB-KIOSK-FIX7D

| 상태 | 검증 | 시험 |
|---|---|---|
| 기본 | 웹 시연판에서 탐색기 단추·트리 토글 기본 표시 및 상단 BGM·유튜브 재생기(`BgmPlayer`) 기본 마운트·`skill_youtube_bgm` 도구 노출 | `AppMainContent.test.tsx`, `AppBar.test.tsx`, `App.test.tsx`, `BgmPlayer.test.tsx` |
| 빈 목록 / 닫힘 | 휴대폰·세로 배치에서 파일 탐색기 트리 기본 닫힘 및 닫았을 때 본문 보기 영역이 가로 폭 100% 채움 | `web-workspace-path.test.tsx`, `fix7d-shots/after-explorer-412x915.png` |
| 진행 | 대화로 `"유튜브 틀어 줘"` 요청 시 `skill_youtube_bgm` 도구 호출 및 `youtube-nocookie.com/embed/...` 재생기 로드·재생 상태(`playing`) 진입 | `ChatArea.test.tsx`, `bgm-skill.test.ts`, `BgmPlayer.test.tsx` |
| 성공 | 탐색기 열고 닫은 뒤 `layoutOrientation`·`chatHeight`·`chatHeightRatio`·`naiaWidth`·`chatMode`·`railCollapsed` 값이 그대로 유지되고, 유튜브 재생 중 멈춤(`stop` / `"유튜브 멈춰"`) 시 즉시 정지 | `AppMainContent.test.tsx`, `web-workspace-path.test.tsx`, `bgm-skill.test.ts`, `ChatArea.test.tsx` |
| 오류·폴백 | 데스크톱 BGM 사이드카(`ensure_bgm_server` / `127.0.0.1:18791`)나 CLI 감지(`cli_detect_refresh`)가 없는 웹 환경에서도 오류 없이 내장 유튜브 카탈로그로 검색·재생되고 `SkillsTab`이 깨끗하게 표시됨 | `bgm-skill.test.ts`, `BgmPlayer.test.tsx`, `SkillsTab.test.tsx` |
| 좁은 폭 / 반응형 | 데스크톱(`1440x900`)과 휴대폰(`412x915`)에서 탐색기 전후 배치 유지(`before/after-explorer-*.png`) 및 유튜브 재생기 표시(`after-youtube-*.png`) 확인 | `fix7d-shots` 헤드리스 브라우저 캡처 |

## UC-WEB-KIOSK-FIX7F — 7판 고침 여섯째 묶음: 지나 정수리 들쭉 자국 제거, 지나 애니 머리카락 테두리 점선 제거, 대화창 머리 줄 단추 겹침 방지, 지나 치마·팔 바깥 가장자리 계단 현상 제거 (2026-11-08)

7판(`fix7c`·`fix7d`·`fix7e` 병합본) 캡처 검수에서 발견된 네 가지 문제를 해결한다:
1. **지나(실사) 머리 정수리 가운데 들쭉날쭉 자국 제거(`FR-WEB-KIOSK-FIX7F.1`)**:
   - `nva-chromakey-gl.ts`(`alpha-repair`, `u_mode == 1`)에서 정수리 안쪽 구멍(위·아래 모두 머리카락에 둘러싸인 내부 구멍) 메움은 유지하되, 정수리 최상단 바깥 윤곽선에서 알파 팽창(`max(a, avgA1 * 0.85)`)으로 반투명 청록 스필 행(`y=66`)이 불투명 계단으로 튀어나오거나 `1~2px` 미세 홈(`y=69, 71`)이 조기 투명 반환(`pE/pW <= 0.05`)으로 패이는 현상을 없앤다.
   - 어두운 머리카락 가장자리의 청록·파랑 배경 번짐(`B > R`, `G > R`)을 내부 머리색으로 정리해 실사 지나·나이아 화질을 해치지 않으면서 정수리 윤곽이 매끄럽게 이어지게 한다.
2. **지나 애니 머리카락 바깥 테두리 어두운 점선 제거(`FR-WEB-KIOSK-FIX7F.2`)**:
   - `nva-chromakey-gl.ts`(`alpha-repair`, `u_mode == 1`)와 `nva-stacked-alpha-gl.ts`에서 진짜 내부 구멍과 바깥 실루엣 테두리를 분리한다.
   - 바깥 실루엣 테두리에서는 `isCrown`·`isDarkHairEdge`라도 알파를 바깥으로 팽창(`max(a, avgA1 * 0.85)`)하지 않고 `minA1`·`minA2` 기반 바깥 침식(`erode1`·`erode2`)과 투명 도랑(`a ≈ 0`) 바깥에 분리된 1~3px 매팅 잔여 섬 제거를 적용하며, 미리 곱한 검은 테두리 색을 안쪽 머리카락 색으로 치환해 어두운 점선이 남지 않게 한다.
3. **대화창 머리 줄 `"내 PC에서 대답하기"` 단추와 `"처음으로"` 글자 겹침 방지(`FR-WEB-KIOSK-FIX7F.3`)**:
   - `87562aba`(가로 대화 머리 겹침 고침)의 방식을 따라 `.kiosk-local-answer-header`와 `.kiosk-chat-reset`이 자식 단추 폭보다 작게 수축해 옆 단추 위로 넘치지 않도록 `flex-shrink: 0`을 부여하고, 데스크톱 가로 배치(`1440x900` 포함 모든 높이)에서 대화 머리 줄 안 `.kiosk-local-answer-hint` 숨김·단추 패딩 축소·`.chat-header` 줄바꿈 허용을 적용한다.
   - 좁은 폭(`<= 600px`, 휴대폰 세로 `412x915` 포함)에서는 `"내 PC에서 대답하기"` 단추가 화면에서는 짧은 `"내 PC"`로 보이게 줄이되 DOM `textContent`·`aria-label`·`title`은 전체 문구를 유지해 첫 화면과 유튜브 재생 뒤 화면 모두에서 `"처음으로"`와 겹치지 않게 한다.
4. **실사 지나 휴대폰 세로 첫 화면 치마·왼팔 바깥 가장자리 계단식 들쭉날쭉 현상 제거(`FR-WEB-KIOSK-FIX7F.4`)**:
   - `nva-chromakey-gl.ts`(`alpha-repair`)에서 자주색(버건디) 치마(`rgb ≈ (72, 9, 16)`, `luma ≈ 0.11`)와 어두운 소매·팔 바깥 가장자리가 `isDarkHairEdge`(`inLuma < 0.22`)로 오분류되어 바깥 침식과 내부 색 치환이 꺼지거나, 바깥 매팅 도랑이 구멍 메움(`hole_fill`)으로 채워져 검은·회색 계단 테두리가 남는 문제를 해결한다.
   - 구멍 메움을 4방위 불투명 피사체에 둘러싸인 진짜 내부 구멍으로 한정하고, 치마·팔을 포함한 모든 바깥 실루엣 가장자리에 바깥 침식(`erode1`·`erode2`)과 내부 피사체 색 복원을 적용하며, `prebaked-renderer.ts`에서 WebGL 키어 처리 해상도를 원본 비디오 픽셀 격자(`sourceWidth`, `sourceHeight`)에 맞춰 서브텍셀 계단 아티팩트 없이 부드럽게 보간되게 한다.

### Test Coverage Map — UC-WEB-KIOSK-FIX7F

| 상태 | 검증 | 시험 |
|---|---|---|
| 기본 | 지나 정수리 바깥 경계 들쭉 자국·청록 스필 제거, 지나 애니 머리카락 바깥 테두리 어두운 점선·분리 섬 제거, 지나 치마·왼팔 바깥 가장자리 계단 테두리 제거, 대화창 머리 줄 단추 비겹침 | `prebaked-renderer.test.ts`, `ChatArea.test.tsx` |
| 빈 목록 / 초기 | 첫 진입 기본 대화창 상태(메시지 1건, 유튜브 미재생)에서 데스크톱 `1440x900`·휴대폰 `412x915` 대화 머리 줄 단추 겹침 `0px` 및 치마·팔 가장자리 매끄러움 | `ChatArea.test.tsx`, `fix7f-shots/after-desktop-landscape-home.png`, `fix7f-shots/after-mobile-portrait-home.png` |
| 진행 | 동작 클립(`greeting`·`guidance`·`idea`) 재생 및 유튜브 BGM 재생(`after-youtube-412x915.png`) 중에도 정수리 구멍 메움 유지 및 대화창 머리 줄 단추 겹침 `0px` | `prebaked-renderer.test.ts`, `ChatArea.test.tsx`, `fix7f-shots/after-youtube-412x915.png` |
| 성공 | 정수리 2x 지나(`after-head-crown-2x-jina.png`)·정수리 2x 지나 애니(`after-head-crown-2x-jina-anime.png`)·머리어깨 2x 지나 애니(`after-head-shoulder-2x-jina-anime.png`)·휴대폰 세로 첫 화면(`after-mobile-portrait-home.png`) 화소 검증 및 실사 나이아·지나 화질 유지 | `prebaked-renderer.test.ts`, `fix7f-shots` |
| 오류·보안 경계 | WebGPU 미지원 기기에서 `"내 PC에서 대답하기"` 클릭 시 8GB 안내 배너가 기존과 동일하게 표시되고 오목한 바깥 배경(귀·목·포니테일 틈) 및 몸통 바깥 배경은 메우지 않음 | `ChatArea.test.tsx`, `prebaked-renderer.test.ts` |
| 좁은 폭 / 반응형 | 데스크톱(`1440x900`), 휴대폰 세로(`412x915`), 초소형 폭(`360px`)에서 대화 머리 줄 단추 경계 상자 교차 `0px` 및 키보드/ARIA 이름 유지 | `ChatArea.test.tsx`, `fix7f-shots` |

## UC-WEB-KIOSK-FIX7G — 7판 고침 일곱째·여덟째 묶음(fix7g·fix7h): 화면 위치·색 문턱 없는 다단계 GPU 외부 연결성 매팅·주 피사체 연결 가는 선 보존·실제 영상 골든 및 반례 GPU 시험 (2026-11-08)

`fix7f`·`fix7g` 적대 검수(`result-fix7frev1.md`, `result-fix7grev1.md`) 지적을 구조적으로 해결하고, 한 번의 조각 셰이더에서 주변 몇 화소와 색 문턱으로 구멍·섬을 맞히는 방식 대신 **다단계 GPU 연결성 채우기(flood)** 구조로 바꾼다:
1. **외부 배경 연결 마스크로 내부 구멍 판정 — 위치·색 문턱 제거(`FR-WEB-KIOSK-FIX7G.1`, `FR-WEB-KIOSK-FIX7H.1`)**:
   - `nva-chromakey-gl.ts`에서 화면 위치 상수(`v_uv.y < ...`)뿐 아니라 구멍 판정에 쓰이던 색·휘도 문턱(`luma < 0.26`, `luma < 0.30` 등)에 기대지 않는다.
   - 낮춘 해상도 FBO 핑퐁 단계에서 캔버스 가장자리에서 시작해 투명 화소를 따라 퍼지는 **바깥 배경 연결 마스크**를 GPU로 계산한다. 바깥과 이어진 투명은 배경(투명 유지)이고, 바깥과 이어지지 않은 투명은 색(어두운 머리 `RGB(20,20,25)`, 중간 회색 `RGB(68,68,68)`, 밝은 흰색 `RGB(230,230,220)`)이나 화면 위아래 위치(`y=50`, `y=90`, `y=160`)와 무관하게 내부 구멍으로 판정해 주변 불투명 피사체 색으로 메운다. 바깥과 틈으로 이어진 오목한 배경은 메우지 않는다.
2. **주 피사체 연결 마스크로 떨어진 섬 제거 및 모든 방향 가는 선 보존(`FR-WEB-KIOSK-FIX7G.2`, `FR-WEB-KIOSK-FIX7H.2`)**:
   - 가로·세로 축 길이 휴리스틱 대신, 주 피사체 코어(충분한 두께를 가진 불투명 영역)에서 불투명 화소를 따라 퍼지는 **피사체 연결 마스크**를 같은 GPU 다단계 전파로 계산한다.
   - 주 피사체와 이어지지 않은 작은 불투명 성분(`2x2` 점, `1px` 도랑 너머 분리 점선, 블록 없이 홀로 떠 있는 `2x20` 섬 등)은 방향·길이와 상관없이 지운다.
   - 주 피사체에 이어진 가는 선(수직 `2x20`, `45°` 대각선 `(70,59)`, 곡선 잔머리·귀걸이·손끝 등)은 방향과 색상에 상관없이 보존한다.
   - `nva-stacked-alpha-gl.ts`(WebGL1 폴백 경로)는 축별 소스 텍셀 `uniform vec2 uTexel = vec2(1/videoWidth, 1/(videoHeight/2))`로 색 정리와 고립 점 제거를 분리해 폭 `128`·`720`·`1440`에서 2px 선을 보존한다.
3. **위치·색 문턱 없는 알파 기반 경계 매끄럽게 하기 및 휴대폰 프레임 캐시(`FR-WEB-KIOSK-FIX7H.3`, `FR-WEB-KIOSK-FIX7H.4`)**:
   - 구멍 메움과 분리 섬 제거를 마친 뒤 바깥 경계에서만 알파 이웃 분포로 계단·스캔라인 홈과 반투명 스필 테두리를 매끄럽게 정제해, 실제 지나 `idle.webm`(`t=1.000s`) 정수리 ROI(`x=[300,420), y=[20,150)`) 경계 총변동(`≤ 113`)과 굴곡량(`≤ 128`)을 `fix7f` 이하로 유지하고 전체 프레임 분리 섬을 `0`으로 만든다.
   - 연결성 보조 패스는 낮춘 해상도로 수행하며, 비디오의 현재 클립·시각(`currentTime`)이 바뀌지 않았고 출력 크기가 같으면 이전 프레임의 GPU 결과를 재사용해 휴대폰(`412x915`) 프레임 시간을 최소화한다.
4. **실제 브라우저 GPU(WebGL2) 실제 영상 골든 시험·반례 시험·화면 폭 경계 상자 시험(`FR-WEB-KIOSK-FIX7G.3`, `FR-WEB-KIOSK-FIX7H.4`)**:
   - Playwright Chromium 실제 WebGL2에서 실제 영상(`jina/clips/idle.webm` `1.000s`, `jina/clips/talking-ko.webm` `1.000s`, `naia`, `jina-anime`)을 디코드해 같은 시험 안에서 `fix7f` 기준 셰이더와 현재 `NvaChromakeyGL`을 모두 실행하고, 정수리 ROI 경계 총변동·굴곡량이 `fix7f` 측정값 이하이고 분리 섬이 `0`임을 검증한다.
   - 적대 검수 반례(대각선 연결선 `(70,59)` `A=255` 유지, 분리된 `2x20` 섬 `A=0` 제거, 같은 `4x4` 구멍을 `RGB(20,20,25)`·`(68,68,68)`·`(230,230,220)` 세 색으로 모두 `A=255` 복원, 위아래 위치 이동 불변, 바깥과 이어진 틈 비메움)와 기존 `fix7g` GPU 시험·대화창 머리 줄 6개 뷰포트 경계 상자 시험을 모두 검증한다.
5. **`.agents/context/process-status.json` 절대 경로 제거(`FR-WEB-KIOSK-FIX7G.4`)**:
   - 문서와 상태 파일에 개인 절대 경로·열쇠·개인정보를 남기지 않는다.

### Test Coverage Map — UC-WEB-KIOSK-FIX7G / UC-WEB-KIOSK-FIX7H

| 상태 | 검증 | 시험 |
|---|---|---|
| 기본 | 다단계 GPU 외부 배경 연결 마스크(내부 구멍 색·위치 무관 복원) + 주 피사체 연결 마스크(대각선·수직 연결선 보존, 분리 `2x2`·`2x20` 섬 제거) + 알파 기반 경계 정제, `nva-stacked-alpha-gl` 축별 `uTexel` | `prebaked-renderer.test.ts`, `nva-stacked-alpha.test.ts`, `e2e/kiosk-demo.spec.ts` |
| 빈 목록 / 초기 | 첫 화면 기본 상태에서 데스크톱 `1440x900`·휴대폰 `412x915` 대화 머리 줄 단추 경계 상자 비겹침 및 아바타 정상 표시 | `e2e/kiosk-demo.spec.ts`, `ChatArea.test.tsx`, `fix7h-shots` |
| 진행 | 실제 영상(`jina` `idle.webm`·`talking-ko.webm` `1.000s`, `naia`, `jina-anime`) 프레임 디코드 및 동일 프레임 재호출 캐시 동작, `412x915` 유튜브 재생 카드 노출 상태 검증 | `e2e/kiosk-demo.spec.ts`, `prebaked-renderer.test.ts`, `fix7h-shots` |
| 성공 | 실제 Chromium WebGL2에서 실제 영상 정수리 ROI 총변동·굴곡량 `≤ fix7f` 및 분리 섬 `0`, 반례 5종(대각선 연결선 `(70,59)` `A=255`, 분리 `2x20` 섬 `A=0`, 3색 구멍 `RGB(20,20,25)`·`(68,68,68)`·`(230,230,220)` 모두 `A=255`, 위치 이동 불변, 바깥 연결 틈 `A=0`) 전부 통과 | `e2e/kiosk-demo.spec.ts`, `prebaked-renderer.test.ts`, `nva-stacked-alpha.test.ts` |
| 오류·보안 경계 | 바깥 배경과 이어진 오목한 틈 오탐 메움 `0`, WebGL 컨텍스트 유실 시 안전 폴백, 문서·상태 파일 개인 절대 경로 `0건` | `e2e/kiosk-demo.spec.ts`, `prebaked-renderer.test.ts` |
| 좁은 폭 / 반응형 | `599x800`, `600x800`, `601x800`, `412x915`, `915x412`, `1440x900`에서 대화창 머리 줄 단추 실제 경계 상자 교차 `0px`, 접근성 이름·키보드 동작 및 `412x915` 프레임 처리 시간 확인 | `e2e/kiosk-demo.spec.ts`, `fix7h-shots` |

## UC-WEB-KIOSK-FIX7J — 7판 고침 열째 묶음(fix7j): 매 장면 GPU 안팎 판정을 중단하고 원본 해상도 정확한 연결 성분으로 구운 `.stacked.mp4` 알파 재생 (2026-11-09)

`fix7a`~`fix7i` 아홉 차례의 런타임 셰이더 유한 전파·문턱 수정을 끝내고, `result-fix7hrev1.md` 적대 검수 지적 1~7을 구조적으로 해결한다. 안팎(연결성) 판정을 런타임 셰이더에서 빼고, 클립마다 원본 해상도에서 정확한 연결 성분(BFS/라벨링, 반복 횟수 상한 없음)으로 한 번 계산한 알파와 경계 색을 `.stacked.mp4`에 구워 기본 재생한다:
1. **원본 해상도 정확한 연결 성분 기반 오프라인 알파 굽기(`FR-WEB-KIOSK-FIX7J.1`)**:
   - `packages/shell/src/lib/avatar/nva-alpha-bake.ts`의 순수 함수(`bakeAvatarFrameRgba`, `bakeAvatarFrameAlpha`)와 `scripts/bake-nva-stacked.mjs` 도구는 원본 해상도(`720x1280` 또는 임의 `width x height`)에서 반복 횟수 상한·절반 해상도 다운샘플·사전 브리지·내부 개구부 시드 없이 정확한 연결 성분을 계산한다.
   - **바깥 배경**: 캔버스 네 가장자리와 4-연결로 이어진 투명 성분(`alpha < 128`)을 BFS로 끝까지 추적한다. 25회 굽은 4px 미로(`64x256`·`256x256`)와 1px 굽은 외부 통로(`128x256`·`720x256`)는 끝점까지 바깥 배경(`A=0`)으로 남고, 가장자리와 이어지지 않은 닫힌 `30x30` 내부 구멍이나 `alpha=0.84`/`0.86` 벽·방향 수 `n=5`/`6` 안쪽 `4x4` 구멍은 불투명(`A=255`)으로 메워진다.
   - **주 피사체 및 의도된 분리 장식 보존**: 가장 큰 8-연결 불투명 성분을 주 피사체로 선택해 그 성분과 이어진 1px 세로선(`128x256`·`720x256`), `2x20` 세로선, `2x2` `45°` 대각선(`(70,59)`), 대각 한 접점 `2x2` 성분(`(64,54)`, `(65,55)`)을 해상도와 무관하게 보존한다. 주 피사체와 떨어진 `2x20` 섬과 `8x8` 섬(`(61,50,8,8)`) 및 외곽 매팅 부스러기는 제거하되, `jina-anime` `idea` `1.717s` 손가락 위 별 효과(`bbox x[209,250] y[164,210]`) 등 의도된 분리 장식은 규칙으로 보존한다.
   - **경계 알파·색 보정 단계 분리**: 연결성 판정 뒤에 별도 단계로 닫힌 구멍 내부 색 복원과 바깥 경계 다크 매트·청록/주황 스필 제거 및 경계 알파 정제를 수행한다.
2. **`result-fix7hrev1.md` 반례 전수 순수 함수 시험 고정(`FR-WEB-KIOSK-FIX7J.2`)**:
   - 구현 전 `packages/shell/src/lib/avatar/__tests__/nva-alpha-bake.test.ts`에 `result-fix7hrev1.md`의 모든 반례와 의도된 별 장식 보존 시험을 순수 함수 단위 시험으로 먼저 고정(RED 커밋)하고, 구현 후 모두 통과(GREEN)시킨다.
3. **전체 키오스크 클립 `.stacked.mp4` 굽기 및 매니페스트/클립 선택 우선화(`FR-WEB-KIOSK-FIX7J.3`)**:
   - `jina`(5개), `jina-anime`(4개), `naia`(4개), `minho`(3개), `minho-anime`(3개) 클립을 구워 `*.stacked.mp4`를 생성하고 각 `manifest.json`의 `stacked_alpha.clips`에 등록한다.
   - 원본 `.webm`은 되돌리기용(`?nva_alpha=webm`)으로 남기되, 기본 클립 선택(`shouldUseStackedAlpha` 및 `VideoAvatarCanvas`)은 `stacked_alpha.clips`의 `.stacked.mp4`를 우선 선택한다.
4. **런타임 stacked 클립의 `alpha-repair` 우회 및 미구운 클립 폴백 한계 명시(`FR-WEB-KIOSK-FIX7J.4`)**:
   - 런타임(`prebaked-renderer.ts`)에서 `.stacked.mp4` 클립(`isStackedAlphaClipUrl`)은 `NvaChromakeyGL`(`alpha-repair`)을 거치지 않고 `NvaStackedAlphaGL`로 직접 그린다. `NvaStackedAlphaGL`은 이미 구워진 상단 색·하단 알파를 침식 없이 충실히 합성해 1px/2px 선과 대각 한 접점 `2x2` 성분을 보존한다.
   - `NvaChromakeyGL`의 `alpha-repair` 셰이더는 `.stacked.mp4`가 없는 클립(사용자·스튜디오 새 미구운 `.webm` 클립 또는 `?nva_alpha=webm` 강제 폴백) 전용으로만 남기고, 그 경우 유한 GPU 패스 한계가 있음을 문서에 명시한다.
5. **실제 Chromium Blob/206 seek 12개 클립 다중 시각 측정 및 문서 정합(`FR-WEB-KIOSK-FIX7H.1~4`, `FR-WEB-KIOSK-FIX7J.5`)**:
   - `packages/shell/e2e/kiosk-demo.spec.ts`에서 Blob URL 또는 HTTP `206 Partial Content` Range 응답으로 실제 `video.currentTime`이 요청 시각(`1.000s`, `0.373s`, `1.717s`, 오차 `< 0.05s`)으로 이동했음을 검증하고, 12개 클립의 정수리 ROI(`x[300,420), y[20,150)`) 경계 총변동(TV)·굴곡량(Curv) 비퇴행, 불필요한 분리 섬 `0`(단 `jina-anime/idea` `1.717s` 별 효과 보존), stacked 경로 반례 GPU E2E를 검증한다.
   - `docs/requirements.md`에 `FR-WEB-KIOSK-FIX7H.1~4`와 `FR-WEB-KIOSK-FIX7J.1~5`를 모두 정의해 시나리오-요구사항 추적성 공백을 닫는다.

### Test Coverage Map — UC-WEB-KIOSK-FIX7J

| 상태 | 검증 | 시험 |
|---|---|---|
| 기본 | 원본 해상도 정확한 연결 성분 알파 굽기(`nva-alpha-bake.ts`), 전 클립 `.stacked.mp4` 우선 선택, stacked 클립 런타임 `alpha-repair` 우회 및 baked 고립 픽셀 알파 180 보존(`FR-WEB-KIOSK-FIX7J.6`, Chromium GPU) | `nva-alpha-bake.test.ts`, `nva-stacked-alpha.test.ts`, `prebaked-renderer.test.ts`, `VideoAvatarCanvas.test.tsx`, `e2e/kiosk-demo.spec.ts` |
| 빈 목록 / 초기 | 투명 입력 프레임(`A=0`) 또는 주 피사체 없는 단독 소형 섬(`2x20`, `8x8`) 입력 시 전체 `A=0` 반환, 키오스크 첫 진입 기본 화면(`1440x900`·`412x915`) 정상 표시 | `nva-alpha-bake.test.ts`, `e2e/kiosk-demo.spec.ts` |
| 진행 | 실제 Chromium에서 Blob/206 Range로 12개 클립 `1.000s`·`0.373s`·`1.717s` 실제 seek(`|currentTime - target| < 0.05`) 및 동작 전환 재생 | `e2e/kiosk-demo.spec.ts`, `VideoAvatarCanvas.test.tsx` |
| 성공 | `result-fix7hrev1.md` 반례 전수(닫힌 `30x30` 구멍, 1px 굽은 통로 `128`/`720`폭, 25회 4px 미로·`256` 긴 미로, `0.84`/`0.86` 문턱, 방향 수 `n=5`/`6`, 분리 `8x8`·`2x20` 섬 제거, 대각 한 접점 `2x2`·`2x20`·`2x2` 대각선 보존, `jina-anime` `idea` `1.717s` 별 장식 보존) 및 12개 클립 TV/Curv 비퇴행·불필요 섬 `0` 통과 | `nva-alpha-bake.test.ts`, `e2e/kiosk-demo.spec.ts` |
| 오류·보안 경계 | `?nva_alpha=webm` 또는 `stacked_alpha.clips` 미등록 새 클립에서 원본 `.webm` + `alpha-repair` 폴백 동작 및 한계 문서화, 개인 절대 경로·비밀값 노출 `0건` | `nva-stacked-alpha.test.ts`, `VideoAvatarCanvas.test.tsx`, `prebaked-renderer.test.ts` |
| 좁은 폭 / 반응형 | `128x256`·`720x256`·`720x1280` 등 다양한 종횡비·해상도에서 1px 통로·1px 선·대각 한 접점 `2x2` 동일 보존 및 `412x915` 모바일 세로·`1440x900` 데스크톱 뷰포트 정상 표시 | `nva-alpha-bake.test.ts`, `nva-stacked-alpha.test.ts`, `e2e/kiosk-demo.spec.ts` |

## UC-WEB-KIOSK-R12 — 휴대폰 데스크톱 사이트 시연

휴대폰 방문자가 데스크톱 사이트를 켜거나 끈 상태에서 세로로 열면 읽기 쉬운 휴대폰 대화와 스크롤 가능한 설정 탭을 사용한다. 시연 설정에는 잔액과 모델명이 보이지 않고 대답하는 곳에서 나이아 서버와 내 기기(WebGPU)를 고른다. 기기를 돌리거나 PC를 사용하면 기존 배치로 돌아간다.

P02 검증: 기본·빈 대화·진행·성공·오류 복구·좁은 폭 상태를 기존 키오스크 Playwright 흐름과 함께 확인한다. 판정 및 확대/해제, 회전, PC·가로 태블릿은 web-assets 단위 시험으로 확인하고 대화 시트 계산은 AppMainContent 시험으로 확인한다. 설정 탭의 키보드 접근과 글자 잘림도 화면에서 확인한다.

확대된 첫 화면의 입장 버튼과 대화판 42% 높이, 크기·방향·시각 뷰포트 변화 및 확대 해제는 웹 단위 시험과 Playwright의 실제 bounding box로 확인한다.


## UC-WEB-KIOSK-R13-KL — 시연 지식과 화면

방문자는 지나에게 웹 시험판과 앱 우선 기능, 음성, 운영 성능과 웹의 장점을 물을 수 있고, 첫 인사에서 회사 소개 슬라이드 발표를 들을 수 있다. 작은 창에서 대화창을 펼친 뒤 창을 넓히거나 과거 세로 설정으로 다시 열어도 웹 배치는 현재 화면에 맞고 모바일 대화창은 화면 폭을 채운다.

| 검증 | 범위 |
|---|---|
| `src/lib/kiosk-demo/knowledge.test.ts` | 지식 컴파일, 기존 원고 갱신과 방문자 수정 보존 |
| `src/components/__tests__/ChatArea.test.tsx` | 첫 인사, 음성·입 모양 및 실패 대체 |
| `src/components/__tests__/AppMainContent.test.tsx`, `e2e/web-mobile-r12.spec.ts` | 창 크기 변경, 저장된 방향, 좁은 폭·메뉴·대화창 조작 |


### UC-WEB-APP-TOOLS-20261114 — 웹에서도 지금 시각·날씨·메모·AX 도구를 앱과 같은 도구로 쓴다

웹 버전의 AI 는 앱과 같은 이름·같은 인자의 도구로 지금 시각(`get_time`), 날씨(`get_weather`, 웹 워커에서 공개 Open-Meteo API 직접 호출), 메모(`memo_list`, `memo_get`, `memo_save`), AX 대시보드 도구(`skill_ax_*`)를 쓴다. 메모 저장은 앱처럼 사용자 승인을 받고, 브라우저 저장소에 남는다. 전시(kiosk) 판의 도구는 바뀌지 않는다(`get_time`만 노출). 앱에서만 되는 도구(브라우저 웹뷰·작업공간·위임)와 아직 통합되지 않은 도구(기억·지식)를 AI 가 부르면 "현재 앱에서는 되고 웹버전 통합 진행중입니다." 만 돌려준다. 근거: `packages/shell/web-worker/web-app-tools.ts`, 계약 문서 `docs/web-weather-tool.md`, 시험 `web-worker/__tests__/web-app-tools.test.ts`.

## UC-WEB-BOOT-RUNTIME-SEPARATION

In a fresh web browser, the web runtime may provide a Tauri-compatible shim, but startup must not call desktop-only workspace commands. The web app reaches its normal entry screen. A native Tauri startup continues to restore its workspace and reports a real native read failure.

Verification: `packages/shell/e2e/web-runtime-boot.spec.ts` exercises a clean web boot with `NAIA_E2E_WEB=1` and `PLAYWRIGHT_SERVER_COMMAND='pnpm exec vite --mode web'`; `packages/shell/e2e/adk-home-isolation.spec.ts` exercises mocked native workspace restoration and failure. It does not replace a real Tauri test.

## UC-WEB-WORKSPACE-IMPORT. 탐색기에서 작업 파일·NVA 아바타 가져오기 (R17)

정식 웹판의 사용자가 파일 탐색기의 작업 폴더(`work`) 또는 `naia-settings/nva-files`(·`vrm-files`·`background`) 폴더를 엽니다. 처음에는 [작업 폴더 선택]으로 `work`를 만들거나 열고, 하위 폴더에서는 해당 폴더를 가져오기 대상으로 고릅니다. 파일을 고르기 전에 목적지를 확인하고 브라우저에 저장하면 목록에 이름이 나타나며 열기·내려받기로 다시 사용합니다. 같은 이름은 접미 번호로 구별합니다.

어느 폴더(`work/` 또는 `naia-settings/`)에 올린 `.nva`·`.vrm` 묶음 파일이든 파일 탐색기에서 누르면 텍스트 편집기로 깨지지 않고 바이너리 안내와 원본 바이트 내려받기를 표시합니다. `FileSystemFileHandle.move()`를 지원하지 않는 브라우저에서도 OPFS 쓰기 폴백으로 기존 파일을 해치지 않고 저장합니다. `naia-settings/nva-files`에 올린 `.nva` 묶음은 설정(아바타 > 비디오 아바타 NVA) 목록에 바로 나타나고, 선택하면 `VideoAvatarCanvas`가 브라우저 저장소의 `.nva` ZIP에서 `manifest.json`·영상 클립·발화 자산을 직접 풀어 재생합니다. 읽을 수 없는 `.nva` 묶음은 기존 아바타 초기화 실패 안내로 복구할 수 있습니다.

### Test Coverage Map — UC-WEB-WORKSPACE-IMPORT

| 상태 | 판정 | 시험 |
|---|---|---|
| 기본·빈 폴더·읽기 전용 | 목적지가 없을 때 안내를 보이고 작업 폴더나 `nva-files`를 고르면 위치와 허용 확장자가 보임 | `web-workspace-path.test.tsx`, `web-settings-catalog.test.ts` |
| 진행·성공·좁은 화면 | 진행 상태, 새 항목 열기·내려받기, `work/*.nva` 바이너리 안내, 1280×720·390×844 탐색기 열기/접기 | `web-workspace-path.test.tsx` |
| NVA 아바타 연동 | `naia-settings/nva-files`에 올린 `.nva`가 `listNaiaAssets("nva-files")`와 설정 목록에 나타나고 `VideoAvatarCanvas`가 네트워크 요청 없이 OPFS ZIP에서 재생 | `web-nva-archive.test.ts`, `VideoAvatarCanvas.test.tsx` R17 |
| 오류·충돌·브라우저 호환 | 기존 파일 보존, `move()` 미지원 브라우저 쓰기 폴백 및 용량 부족 시 반쪽 파일 제거, 깨진 `.nva` 오류 표시 | `web-workspace-path.test.tsx`, `web-nva-archive.test.ts`, `VideoAvatarCanvas.test.tsx` R17 |

## UC-WEB-WORKSPACE-RESUME. 웹 탐색기에서 다음 작업 단계 기록하기 (D5 12)

일반 웹판에서 사용자가 작업 폴더를 선택해 이전 메모를 가져와 읽고, 같은 폴더에 다음 단계 메모를 직접 입력해 저장합니다. 새 메모는 브라우저에 마크다운 파일로 추가됩니다. 새로고침 뒤 같은 폴더에서 두 메모를 다시 엽니다.

| 상태 | 판정 | 시험 |
|---|---|---|
| 기본·빈 폴더·권한 | 작업 폴더를 선택하면 작성 버튼이 활성화됩니다. 하네스 문서와 이전 파일의 읽기 전용 정책을 보존합니다. | `web-workspace-path.test.tsx`, Chromium D5 12 |
| 진행·성공·좁은 화면 | 키보드로 다음 내용을 입력하고 저장 위치와 이름을 확인합니다. 같은 폴더에서 한·영 본문을 다시 열 수 있습니다. | `web-workspace-path.test.tsx`, Chromium D5 12 |
| 오류·취소 | 빈 본문을 저장할 수 없습니다. 취소는 파일을 만들지 않으며, 저장 실패는 입력을 보존합니다. 동명 메모는 접미 번호로 구별합니다. | `web-workspace-path.test.tsx`, `web-workspace-files.test.ts` |

## UC-WEB-A-R8. 웹판 상단 막대에서 음악 플레이어 오른쪽에 설정 두기

웹판(브라우저 실행) 사용자가 상단 막대를 봅니다. 왼쪽부터 앱 탭, WebGPU 준비 상태, 공개 하네스, 캐릭터 카드 바로가기, 크레딧, 음악(유튜브) 플레이어와 설정이 보입니다. 데스크톱 앱과 시연판은 음악 플레이어 뒤에 설정 단추가 옵니다.

### Test Coverage Map — UC-WEB-A-R8

| 상태 | 판정 | 시험 |
|---|---|---|
| 기본(웹)·키보드 | 1280×720에서 상태 표시 → 크레딧 → 음악 → 설정 순서. 플레이어의 볼륨에서 Tab으로 설정에 이동해 Enter로 열거나 설정을 클릭해 열 수 있음 | `AppBar.test.tsx` R8, `e2e/web-gpu-a-ui.spec.ts` R8 (1280) |
| 빈 곡·진행·성공·오류 | 곡 선택 전, 재생 중, 재생·실패 알림 때 플레이어 진입 위치 유지 | `UC-WEB-BGM-TOPBAR-PLAY` |
| 데스크톱 | 웹 전용 요소가 없을 때 음악 → 설정 순서 유지 | `AppBar.test.tsx` 기존 시험 |
| 좁은 세로 화면 | 390×844에서는 ☰ 메뉴의 음악 다음에 설정이 표시됨. Tab으로 음악에서 설정으로 이동해 Enter로 열거나 설정을 클릭해 열 수 있음 | `e2e/web-gpu-a-ui.spec.ts` R8 (390) |

## UC-WEB-HOME-1219 — SP-H 홈 첫 화면 가림 복구와 휴대폰 앱 열기

가로 화면에서 홈을 열고 설정으로 이동한다. 음악과 메뉴는 같은 자리에 있고 다른 앱과 개발 도구는 메뉴를 열었을 때 찾을 수 있다. 세로 화면에서는 설정 닫기와 다른 분류로 이동할 수 있어야 한다. P02에서 AppMainContent.web-home-no-block과 AppBar의 화면 전환 및 재생기 유지 시험으로 대조한다.

사용자는 대화 초안을 쓴 뒤 앱을 검색하여 고정하거나 해제한다. 선택한 앱이 움직여도 검색어와 키보드 초점이 남는다. 앱 서랍을 닫으면 홈이 즉시 바뀐다. 고정을 전부 해제한 상태에서 새로고침해도 빈 홈을 유지한다. 앱 서랍에서 설정 하나를 고정하면 다시 표시된다. 설정에 들어가 밝은 화면을 고른 뒤 돌아오면 대화 초안과 기존 음악 재생기가 유지된다. 휴대폰에서는 상단 메뉴에 가리지 않고 설정의 일반 탭을 누를 수 있다.


웹판 사용자가 깨끗한 첫 실행에서 상단 막대·채팅·홈 타일을 바로 누른다. 가림막 없이 시작 안내(도움말) 단추 하나에 1회성 표시가 있고, 안내 안에서 기존 설명과 네 가지 빠른 시작(페이지 만들기·작업공간·캐릭터·브리지)을 고른다. 휴대폰 세로 화면에서는 햄버거 메뉴 옆 "앱" 단추로 같은 앱 서랍을 열어 고정 앱을 먼저 보고 나머지를 검색한다. `ax-dashboard`·`ieumoffice`·`blackjack`·`nts-edu-helper`는 새 추천에 올리지 않으며 기존 설치·고정·활성 경로는 그대로 둔다.

| 상태 | 사용자 기대 |
|---|---|
| 기본 | 첫 실행에 전면 가림막이 없고, 상단 막대·채팅 입력·홈 타일·도움말 단추를 중간 클릭 없이 바로 누른다. 도움말 단추에는 미확인 표시가 있다. |
| 빈 목록 | 고정이 하나도 없으면 빈 안내가 보이고 모든 앱 서랍에서 다시 고른다. 검색 결과가 없으면 지우기·스토어 안내가 보인다. |
| 진행 | 도움말 대화상자 안에서 빠른 시작 네 가지가 보이고, 서랍에서는 검색어 입력에 따라 목록이 좁혀진다. |
| 성공 | 빠른 시작을 누르면 해당 동작(프롬프트 채우기·작업공간·캐릭터·브리지 설정)이 실행되고 표시가 사라진다. 앱을 열어도 표시가 저장된다. 휴대폰 "앱" 단추는 같은 서랍을 열고 고정 앱이 먼저 보인다. |
| 오류 | 저장이 막힌 환경에서도 이번 세션은 닫힌 채 유지된다. 서랍을 닫으면 호출 자리로 초점이 돌아오고, 설정에서 돌아오면 홈으로 복귀한다. |
| 좁은 폭 | 390×844에서 메뉴와 "앱" 단추가 겹치지 않고 둘 다 44px 이상이다. 긴 앱 이름은 말줄임으로 맞추고 시계·날짜 균형을 유지한다. 축소 모션에서는 전환을 끈다. |

Test Coverage Map (P02)

| UC 상태·행동 | Vitest·계약 시험 | 실 UI |
|---|---|---|
| 첫 실행 무차단·도움말 표시·빠른 시작 동작·영속 | `AppMainContent.web-home-no-block.test.tsx`, `WebStarterCards.wave2.test.tsx` | 실 Chromium 1366·820 첫 실행 클릭 가능·가림막 없음 |
| 도움말 단일 호스트·ESC·초점 복귀·인증 노출 없음 | `WebHome.test.tsx` 도움말 시험, `WebWelcomeGuide.test.tsx` | 실 Chromium 도움말 열기·닫기·복귀 |
| 모바일 "앱" 실행기·같은 서랍·고정 우선·검색 | `WebHome.test.tsx` 서랍 시험 | 실 Chromium 390 실행기·서랍·설정 복귀 |
| 제외 앱(`ax-dashboard` 등) 미노출·기존 경로 유지 | `web-home-pins.test.ts`, `WebHome.test.tsx` 제외 시험 | 실 Chromium 홈·서랍 목록 대조 |
| 긴 이름·시계 균형·44px·메뉴 겹침·축소 모션 | `AppMainContent.web-home-no-block.test.tsx` | 실 Chromium 3폭 배치·충돌 확인 |

## UC-WEB-A-R1. 웹판 두뇌 공급자 목록에 브라우저에서 되는 것만 보이기

웹판 사용자가 설정의 두뇌 탭에서 공급자를 고릅니다. 목록에는 브라우저에서 동작하는 나이아 서버(nextain)와 내 기기 WebGPU(webllm)만 보입니다. 작은 모델에 데스크톱 공급자가 저장돼 있으면 웹 선택기는 [메인 모델 사용]을 표시하고 지원하는 선택지만 제공합니다. 저장돼 있던 값은 웹에서 새로 선택할 때까지 보존합니다. 데스크톱 앱 목록은 그대로입니다.

### Test Coverage Map — UC-WEB-A-R1

| 상태 | 판정 | 시험 |
|---|---|---|
| 기본(웹) | 목록이 `nextain`, `webllm` 두 개 | `registry-web-providers.test.ts`, `e2e/web-gpu-a-ui.spec.ts` R1 (1280·390) |
| 기존 설정·복구 | 데스크톱 작은 모델이 저장된 경우 메인 모델 사용을 표시하고 지원하는 모델을 선택할 수 있음. 바꾸기 전에는 저장된 설정을 보존 | `SettingsTab.test.tsx` R1 |
| 빈 목록·진행·오류 | 작은 모델 카탈로그를 읽는 중이거나 제공 목록이 없어도 메인 모델 사용 항목 유지 | `SettingsTab.test.tsx` R1 |
| 데스크톱 | 전체 공급자 목록 유지 | `registry-web-providers.test.ts` |

## UC-WEB-A-R6. 웹판 앱 아이콘을 데스크톱 앱과 같은 자산으로 보이기

웹판 사용자가 상단 막대의 설치 앱 탭을 봅니다. 앱 묶음의 `app.json`이 `iconUrl`로 SVG 아이콘을 지정하면 데스크톱 앱과 같은 그 SVG가 보입니다. 아이콘 파일이 없거나 SVG가 아니면 기존 그림 문자 아이콘이 보입니다. 아이콘 경로는 앱 폴더 안의 같은 출처 `.svg`만 받습니다.

### Test Coverage Map — UC-WEB-A-R6

| 상태 | 판정 | 시험 |
|---|---|---|
| 기본 | 카페루아 타로 탭 `<img>` 내용이 묶음 `icon.svg`와 같음 | `app-store-adapter-package-icon.test.ts`, `e2e/web-gpu-a-ui.spec.ts` R6 (1280·390) |
| 아이콘 없음·오류 | SPA 대체 HTML, 다른 출처, `..` 경로, SVG 아님이면 그림 문자 유지 | `app-store-adapter-package-icon.test.ts`, e2e R6의 캐릭터 카드 🃏 |

## UC-WEB-A-R11. 웹판 캐릭터 카드를 다음 실행에도 남기기

브라우저 웹판에서 캐릭터 카드를 열고 파일을 추가합니다. 셸 페이지를 새로 고침해 다시 열어도 카드 목록에서 추가한 카드와 그림을 볼 수 있습니다. 격리된 앱은 자체 IndexedDB를 열 수 없으므로 `storage` 권한으로 셸에 저장을 요청합니다. 셸은 앱 id별로 데이터를 보관합니다. 보관함을 열 수 없을 때는 카드가 창을 닫거나 새로 고침할 때 사라진다고 안내합니다. 저장할 수 있는 크기를 넘는 카드는 더 작은 파일을 고를 수 있게 안내합니다.

### Test Coverage Map — UC-WEB-A-R11

| 상태 | 판정 | 시험 |
|---|---|---|
| 기본·빈 목록 | 앱 안에서 예시 카드와 파일 추가가 보이고, 개인 카드가 없는 보관함에는 임시 보관 안내가 나오지 않음 | `e2e/web-charcard-r11.spec.ts` R11 |
| 진행 | 카드 추가 중 진행 상태를 알리고 파일 추가와 적용을 잠시 막음 | `e2e/web-charcard-r11.spec.ts` R11 |
| 성공 | 앱 id 범위에서 추가·읽기·목록·삭제가 동작하며, 웹판 새로 고침 후 추가한 카드의 원본 그림과 내용이 남음 | `installed-app-host-bridge.test.ts`, `card-store.test.ts`, `e2e/web-charcard-r11.spec.ts` R11 |
| 오류 | 보관함을 열 수 없으면 현재 창에서만 카드를 쓸 수 있다는 한·영 안내가 보임. 크기 초과를 알리고 다른 파일을 고를 수 있음. 셸 저장 권한과 앱 id의 경계를 확인함 | `installed-app-host-bridge.test.ts`, `card-store.test.ts`, `CharCardApp.test.tsx`, `e2e/web-charcard-r11.spec.ts` R11 |
| 좁은 폭·키보드 | 1280×720·390×844에서 파일 추가와 카드 목록이 보이고 Enter 키로 복원된 카드를 선택할 수 있음 | `e2e/web-charcard-r11.spec.ts`, `bundle-runs/r11-shots/R11-1280.png`·`R11-390.png` |

## UC-WEB-A-R28. 웹판 대화창이 상태줄에 가려지지 않고 키보드로 닿기

웹판 사용자가 800×450, 1280×720, 1920×1080 창에서 대화합니다. 대화 내용, 입력란, 모델 선택 단추가 상태줄 밑으로 들어가지 않습니다. Tab 키로 차례로 이동하면 대화창의 조작 요소에 닿습니다. 음악 플레이어를 접어 두면 숨은 플레이어 안의 단추는 Tab 순서와 화면 낭독기에서 빠집니다. 플레이어를 펼치면 다시 조작할 수 있습니다.

### Test Coverage Map — UC-WEB-A-R28

| 상태 | 판정 | 시험 |
|---|---|---|
| 기본·진행 | 세 창 크기에서 메시지, 입력란, 모델 조작이 화면 안에 있고 Tab으로 닿음 | `e2e/web-chat-visibility.spec.ts` (800×450·1280×720·1920×1080) |
| 접힌 음악 플레이어 | 접힌 플레이어 내부가 `inert`·`aria-hidden`이라 Tab 순서에 없음 | 같은 시험의 Tab 순회 |

## UC-WEB-A-R2. 설정 적용 단추를 읽기 쉬운 기본 단추로 보이기

웹판 사용자가 설정 아래쪽의 적용 단추를 봅니다. 단추는 동작 막대 안의 평범한 기본 단추입니다. 떠 있는 그림자가 없고, 모서리는 8px이며, 높이는 36px 이상입니다. 글자는 좁은 화면에서도 한 줄로 보입니다. 사쿠라를 포함한 밝은 테마에서도 글자 대비를 4.5:1 이상으로 유지합니다. 키보드로 옮겨 오면 초점 테두리가 보입니다.

### Test Coverage Map — UC-WEB-A-R2

| 상태 | 판정 | 시험 |
|---|---|---|
| 기본·좁은 화면 | 기본·사쿠라 테마 대비 4.5 이상, 높이 36px 이상, 모서리 8px, 그림자 없음, 줄바꿈 없음 | `SettingsTab.test.tsx` R2, `e2e/web-gpu-a-ui.spec.ts` R2 (1280·390) |
| 빈 입력·진행·성공·오류 | 비어 있는 선택 안내, 저장 결과·재시도는 적용 단추에서 도달 가능 | `SettingsTab.test.tsx` 웹 설정 저장 시험 |
| 키보드 | `:focus-visible` 테두리 | CSS 규칙(`global.css` `.settings-save-btn:focus-visible`) |

## UC-WEB-A-R5. 설치 앱의 메뉴 단추가 셸 닫기 단추에 가려지지 않기

웹판 사용자가 카페루아 타로 같은 설치 앱을 엽니다. 앱 위에는 셸 디자인의 얇은 제목 막대가 있고, 그 안에 앱 이름과 닫기 단추가 있습니다. 앱 화면은 제목 막대 아래에서 시작합니다. 그래서 앱 오른쪽 위의 메뉴 단추가 닫기 단추와 겹치지 않고, 누르면 앱 메뉴가 열립니다. 기본 내장 앱의 화면은 바뀌지 않습니다.

### Test Coverage Map — UC-WEB-A-R5

| 상태 | 판정 | 시험 |
|---|---|---|
| 기본 | 제목 막대에 앱 이름, 닫기 단추 아래 끝 ≤ 앱 화면 위 끝, 앱 메뉴 단추 클릭이 앱에 전달됨 | `e2e/web-gpu-a-ui.spec.ts` R5 (1280) |
| 좁은 세로 화면 | 390×844 세로 배치는 설치 앱 화면을 보이지 않으므로 해당 없음 | `e2e/web-gpu-a-ui.spec.ts` R5 (390, 건너뜀) |
| 닫기 | 제목 막대의 닫기 단추로 앱이 닫힘 | `app-close-lifecycle.test.tsx` |

## UC-WEB-A-R12. 캐릭터 카드에서 "이 캐릭터로 대화 시작"으로 바로 대화하기

웹판 사용자가 캐릭터 카드 앱에서 [이 캐릭터로 대화 시작]을 누릅니다. 대화 탭이 바로 열리고 새 대화가 시작되며, 첫 메시지로 그 캐릭터의 첫 인사가 보입니다. 입력란에 초점이 가서 바로 답할 수 있습니다. 세로 화면에서는 카드 화면을 접어 대화창과 입력란을 보여 줍니다. 메뉴에서 캐릭터 카드로 돌아가 현재 연기를 확인하거나 종료할 수 있습니다. 같은 캐릭터 문맥이 다시 전달돼도 대화가 중복으로 열리지 않습니다. 다른 앱의 문맥이나 데스크톱 앱에서는 이 동작이 일어나지 않습니다.

### Test Coverage Map — UC-WEB-A-R12

| 상태 | 판정 | 시험 |
|---|---|---|
| 기본·성공·키보드 | 카드 첫 인사 하나가 보이고, 기록 탭이나 접힌 대화창에서 시작해도 대화 탭과 입력란에 도달 | `charcard-chat-start.test.ts`, `ChatArea.test.tsx`, `e2e/web-gpu-a-ui.spec.ts` R12 (1280·390) |
| 빈 인사·진행 | 첫 인사가 없는 카드는 빈 대화를 열고, 같은 문맥이 다시 전달되어도 메시지를 초기화하지 않음 | `charcard-chat-start.test.ts` R12 |
| 오류·복구 | 다른 앱의 문맥을 무시하며, 연기를 종료한 뒤 다시 시작하면 새 대화가 열림 | `charcard-chat-start.test.ts` R12 |
| 좁은 폭 | 390×844에서 카드에 가리지 않는 대화와 메뉴로 카드 복귀, 1280×720에서는 카드와 대화가 나란히 표시 | `AppMainContent.test.tsx`, `e2e/web-gpu-a-ui.spec.ts` R12 |
| 데스크톱 | 설치 앱의 문맥으로 대화를 열지 않음 | `charcard-chat-start.test.ts` R12 |

## UC-WEB-CHAT-START. 웹판에서 첫 메시지 보내기 (R21-1)

처음 온 사용자는 대화창에서 나이아의 소개와 보낼 수 있는 메시지 두 개를 봅니다. 하나를 누르거나 키보드로 선택하면 적힌 문장이 전송되고 소개와 첫 말 단추가 사라집니다. 첫 인사만 있는 캐릭터 카드 대화에서도 현재 캐릭터의 이름으로 안내합니다. 아바타 동작에는 별도 이름이 붙어 메시지 보내기와 구별됩니다.

### Test Coverage Map — UC-WEB-CHAT-START

| 상태 | 판정 | 시험 |
|---|---|---|
| 기본·빈 대화 | 소개와 두 문장, 카드 첫 인사와 현재 캐릭터 이름, 한·영 안내 | `ChatArea.test.tsx`, `i18n-user-facing.test.ts` R21-1 |
| 진행·성공 | 준비 중에는 기존 준비 상태를 표시하며, 전송할 수 없는 동안 첫 말 단추를 비활성화합니다. 준비가 끝나면 선택한 문장을 한 번 보내고 답을 표시합니다. | `ChatArea.test.tsx` R21-1 |
| 오류·복구 | 모델에 오류가 있으면 기존 오류 안내를 읽을 수 있습니다. 모델이 다시 준비되면 첫 말 단추로 전송할 수 있습니다. | `ChatArea.test.tsx` R21-1 |
| 기존 대화·키보드 | 입력으로 시작했거나 대화를 불러온 경우 안내를 숨깁니다. 키보드로 첫 말을 보낸 뒤 입력란에 초점을 둡니다. | `ChatArea.test.tsx` R21-1 |
| 동작 단추 | 이름과 키보드 단축키를 보존하며, 아바타 동작으로 표시합니다. | `NvaGestureActions.test.tsx` R21-1 |
| 좁은 폭 | 1280×720과 390×844에서 소개와 단추가 줄바꿈되고 채팅 입력이 가려지지 않는지 검토합니다. | `web-mode.css` 레이아웃 검토 |

## UC-WEB-BGM-CATALOG-TRUTH. 웹판 음악 앱 목록 곡이 실제로 재생되는 곡과 같다 (R7)

경로: 웹(브라우저) 빌드(`vite --mode web`). 웹판 사용자가 음악 앱(♫)을 열고 장르(예: 지브리)를 고른 뒤 목록의 한 곡을 누릅니다. 목록에 보인 제목·채널의 영상이 배경 재생기에 실리고, 재생 중 카드와 AI 가 말하는 곡명도 같은 제목입니다. 웹판에는 검색 서버(사이드카)가 없으므로 정적 목록만 쓰며, 목록에 없는 장르(제이팝·시티팝·클래식 등)를 다른 영상에 억지로 붙이지 않습니다. 실시간 방송은 길이 대신 `LIVE` 로 보입니다.

곡을 누르면 재생기의 준비 이벤트에 맞춰 재생 명령을 보냅니다. 플레이어가 재생을 확인하면 재생 중 카드와 AI 안내가 켜집니다. 시작을 확인하지 못하면 정지 표시가 내려가고 오류 안내가 나타납니다. 같은 곡을 다시 골라 재시도할 수 있습니다.

### Test Coverage Map — UC-WEB-BGM-CATALOG-TRUTH

| 상태 | 판정 | 시험 |
|---|---|---|
| 기본·성공 | 지브리 장르 첫 줄 제목 = 재생 영상 id(3jWRrafhO7M)·재생 카드 제목 | `e2e/web-bgm-r7.spec.ts` R7 (1280×720, 390×844) |
| 오류(지어낸 제목) | 예전 지어낸 곡명이 웹 목록에 없음, 주제어 검색이 실제 영상만 고름 | `e2e/web-bgm-r7.spec.ts` R7, `src/lib/__tests__/bgm-skill.test.ts` |
| 좁은 폭 | 390×844 에서 재생기 안 목록·재생이 동작(세로 모바일 진입점은 앱 바 몫) | `e2e/web-bgm-r7.spec.ts` R7 390 |
| 대기·성공 | 곡 대기 중에는 AI와 재생 중 카드가 재생을 알리지 않습니다. 준비 이벤트에서 `playVideo`를 보내고, 현재 곡의 재생이 확인되면 알립니다. | `src/components/__tests__/BgmPlayer.test.tsx` R7 |
| 오류·복구 | 재생 응답이 없으면 시간 초과를 기록하고 안내합니다. 같은 곡을 새로 요청할 수 있고 늦게 도착한 현재 곡의 재생 확인도 반영합니다. | `BgmPlayer.test.tsx` R7, `e2e/web-bgm-r31.spec.ts` (1280×720, 390×844) |

## UC-WEB-BGM-TOPBAR-PLAY. 웹판 상단 음악 바의 ▶ 로 유튜브 곡을 듣는다 (R31)

경로: 웹(브라우저) 빌드(`vite --mode web`, 운영은 dev.naia.land/app). 웹판 사용자가 음악 앱을 열지 않고 상단 음악 바의 ▶ 를 누릅니다. 고른 곡이 없으면 지금·마지막 곡, 재생목록, 정적 목록 첫 곡 순으로 실제 곡이 배경 재생기에 실리고 바에 곡 제목이 보입니다. 포털이 페이지를 cross-origin isolated 로 내보내도 재생기 iframe 은 `credentialless` 로 실려 막히지 않습니다. 유튜브가 12초 안에 재생을 시작하지 않거나 거절하면(자동 재생 차단·봇 확인·embed 거부) ■ 가 ▶ 로 돌아가고 바 아래에 이유 알림이 보이며, ▶ 를 다시 누르면 같은 곡을 새로 싣습니다. 요구: FR-WEB-BGM-PLAY.1~4.

### Test Coverage Map — UC-WEB-BGM-TOPBAR-PLAY

| 상태 | 판정 | 시험 |
|---|---|---|
| 기본 | 처음 화면 ▶, 재생기 iframe 없음 | `e2e/web-bgm-r31.spec.ts` R31 (1280×720, 390×844) |
| 진행·성공 | ▶ → iframe src = 목록 첫 곡(8XmoPmtBi-I), 바 제목 Lofi Chill, ■ | `e2e/web-bgm-r31.spec.ts` R31, `src/lib/__tests__/bgm-embed.test.ts` R31 |
| COEP | `crossOriginIsolated=true` 페이지에서 iframe `credentialless`, 실린 문서가 막히지 않음 | `e2e/web-bgm-r31.spec.ts` R31 coep (1280×720), `bgm-embed.test.ts` |
| 오류 | 진행 알림이 없으면 ▶ 복귀 + role=status 알림, 닫기 단추 키보드 동작, ▶ 재시도 시 새 재생(bgm-playback-2) | `e2e/web-bgm-r31.spec.ts` R31, `bgm-embed.test.ts` youtubeNeverStarted |
| 좁은 폭 | 390×844 세로에서는 상단 바가 숨는다(진입점은 앱 바 묶음 몫) — 숨은 ▶ 를 스크립트로 눌러 재생 경로를 보고, 알림은 숨은 조상과 무관하게 화면 안에 보임 | `e2e/web-bgm-r31.spec.ts` R31 390 |
| 실제 크롬 | dev 헤더(COEP·autoplay=(self))를 씌운 로컬 셸에서 iframe 이 막히지 않고 플레이어 onReady 수신 | 수동 CDP(`r31-work/cdp-play.mjs`), 실제 소리는 서버 IP 봇 확인으로 미확인 |

## UC-WEB-BGM-LOCAL-IMPORT. 웹판 음악 앱에 내 음악 파일 올리기 (R10)

경로: 웹(브라우저) 빌드. 웹판 사용자가 음악 앱(♫)의 [로컬] 탭을 엽니다. 처음에는 "아직 음악이 없습니다. 올린 파일은 이 브라우저에만 저장됩니다." 안내와 [음악 올리기] 단추가 보입니다. 단추를 눌러 이 기기의 음악 파일(mp3·m4a·aac·ogg·opus·wav·flac·weba, 여러 개 가능)을 고르면 파일이 이 브라우저 저장소(OPFS `naia-adk/naia-settings/bgm-musics/`)에 복사되고 목록에 이름이 생깁니다. 줄을 누르면 재생되고, ✕ 로 지웁니다. 새로고침해도 목록이 남습니다. 파일은 서버로 가지 않습니다.

음악이 아닌 파일, 200MB 넘는 파일, 저장 공간 부족, 쓰기 실패는 각각 이유를 알림(role=alert)으로 보이고, 받을 수 있는 파일은 그대로 올립니다. 같은 이름은 `이름 (2).확장자` 로 구별합니다. 키오스크 체험판과 OPFS 를 못 쓰는 브라우저에서는 올리기 단추를 숨깁니다. 데스크톱은 기존처럼 `naia-settings/bgm-musics/` 폴더를 읽습니다.

### Test Coverage Map — UC-WEB-BGM-LOCAL-IMPORT

| 상태 | 판정 | 시험 |
|---|---|---|
| 기본·빈 목록 | 빈 안내 문구와 [음악 올리기] 단추 표시 | `e2e/web-bgm-r10.spec.ts` R10 (1280×720, 390×844) |
| 진행·성공 | 올린 wav 가 목록에 생기고 `data-bgm-local-count=1`, 눌러 재생 시 audio 오류 없음, 새로고침 뒤 유지, ✕ 로 삭제 | `e2e/web-bgm-r10.spec.ts` R10 |
| 오류 | 음악 아닌 파일 거절 안내(role=alert), 200MB 초과·용량 부족·경로 탈출 거부, 실패 시 반쪽 파일 없음 | `e2e/web-bgm-r10.spec.ts`, `src/lib/web-runtime/__tests__/web-bgm-music.test.ts` |
| 좁은 폭 | 390×844 에서 단추·목록·삭제 단추 표시 | `e2e/web-bgm-r10.spec.ts` R10 390 |

## UC-WEB-STUDIO-VOICE-APPLY. 스튜디오에서 셸로 적용하면 캐릭터와 목소리가 함께 바뀐다 (R16)

경로: 웹(브라우저) 빌드의 받는 쪽(`web-studio-handoff.ts`). 사용자가 스튜디오에서 캐릭터를 만들고 [셸에 적용]을 누르면 카드(`extensions.naia_studio`의 `avatar_id`·`voice_id`)가 `?character=` 또는 브라우저 저장소로 넘어옵니다. 셸은 아바타와 함께 목소리도 바꿉니다. 스튜디오가 보내는 맨 목록 이름(예: `cc0-ko-female-01`)은 게이트웨이가 나이아 목소리로 처리하도록 `naia-voice:` 를 붙여 저장합니다. 이미 `naia-voice:`·Dragon/Google 이름이면 그대로 씁니다.

카드에 목소리가 없거나 셸 음성 합성이 쓰지 못하는 목소리(`user-voice:` — 스튜디오 작업에서만 쓰임)면 앞 캐릭터 목소리를 남기지 않고 기본 목소리(언어·캐릭터 기준)로 돌아갑니다. 못 쓰는 목소리는 기록(Logger.warn)에 남깁니다.

브라우저 내장 목소리를 쓰던 사용자가 합성 가능한 스튜디오 목소리가 든 카드를 적용하면 셸이 Naia Cloud TTS와 그 목소리를 함께 선택합니다. 사용자가 끈 답변 읽기 설정은 유지합니다. 로그인 전이나 크레딧 소진 시에는 기존 브라우저 음성 대체 경로를 이용합니다.

### Test Coverage Map — UC-WEB-STUDIO-VOICE-APPLY

| 상태 | 판정 | 시험 |
|---|---|---|
| 기본·성공 | `avatar_id`+맨 `voice_id` 카드 적용 → 아바타 `naia-video-avatar`, `ttsVoice=naia-voice:<이름>` | `src/lib/web-runtime/__tests__/web-studio-voice.test.ts` R16 |
| 브라우저 목소리에서 전환 | 아바타 적용 이벤트 시점에 로그인 상태의 합성 엔진과 목소리 ID를 함께 확인하고, 명시적 읽기 끔과 로그아웃·크레딧 소진 시 브라우저 대체 동작을 확인 | `web-studio-voice.test.ts` R16 |
| 설정을 열어 둔 상태 | 다른 탭에서 카드를 적용하면 이미 열려 있던 음성 탭의 공급자·목소리와 빠른 읽기 토글에 적용 결과가 반영됨 | `src/components/__tests__/SettingsTab.test.tsx` R16 |
| 형식 | 맨 이름·`naia-voice:`·Dragon·Google 이름 정규화, `user-voice:`·빈 값 거절 | `web-studio-voice.test.ts` R16 |
| 빈 값·오류 | 목소리 없는 새 캐릭터·`user-voice:` 카드 → 앞 캐릭터 목소리 제거 | `web-studio-voice.test.ts` R16 |
| 화면 | 받는 쪽은 화면 변화가 설정값뿐이라 단위 시험으로 확인(화면 캡처 없음) | — |

## UC-WEB-VOICE-LANG-GROUP. 음성 목록이 현재 언어 기준으로 묶여 보인다 (R25-v)

경로: 웹(브라우저) 빌드 설정 > 음성 탭의 목소리 고르기(`#tts-voice-select`). 웹 기본인 브라우저 내장 목소리(speechSynthesis, Chrome 은 여러 언어 목소리를 줌)와 Naia Cloud TTS 목록 모두 해당합니다. 한국어 화면의 사용자가 목소리 목록을 열면 맨 앞에 "한국어" 묶음(한국어 목소리 + 한국어를 말하는 다국어 목소리)이 있고, 나머지 목소리는 14개 언어 순서(ko·en·ja·zh·fr·de·ru·es·ar·hi·bn·pt·id·vi)로 언어별 묶음에 들어갑니다. 그 밖의 언어(it·th 등)는 뒤에 둡니다. 포르투갈어 목소리가 한국어 목소리 사이에 섞여 보이지 않습니다. 다른 언어 목소리도 숨기지 않고 고를 수 있습니다. 언어 표시(lang)가 없는 목소리는 맨 뒤 묶음에 둡니다. 묶음 정보가 없는 목록(Edge 등 다른 공급자)은 예전처럼 한 줄 목록입니다.

### Test Coverage Map — UC-WEB-VOICE-LANG-GROUP

| 상태 | 판정 | 시험 |
|---|---|---|
| 기본·성공 | 한국어 화면에서 브라우저 목소리 묶음 순서 ko·en·ja·pt·it, Naia Cloud TTS 첫 묶음 = ko(current), pt-BR-Thalita 는 첫 묶음에 없고 pt 묶음에 있음 | `e2e/web-voice-r25v.spec.ts` R25-v (1280×720, 390×844) |
| 14개 언어 | 각 언어에서 첫 묶음이 그 언어, 모든 목소리가 정확히 한 번 나옴, 묶음 순서 | `src/lib/tts/__tests__/registry.test.ts` R25-v |
| 빈 목록·언어 없음 | 빈 목록은 묶음 없음, lang 없는 브라우저 목소리는 맨 뒤 묶음 | `registry.test.ts` R25-v |
| 좁은 폭 | 390×844 에서 ☰ 메뉴 > 설정 > 음성 탭의 목록이 보임 | `e2e/web-voice-r25v.spec.ts` R25-v 390 |

## UC-WEB-REF-AUDIO-UPLOAD. 웹판에서 내 목소리 올리기 (R13)

경로: 웹(브라우저) 빌드 설정 > 음성 탭. 로그인하지 않은 사용자는 "로그인하면 내 목소리를 올릴 수 있습니다." 안내를 봅니다. Naia 계정으로 로그인한 사용자는 웹 기본 목소리(Naia Cloud TTS·브라우저 내장)에서도 [목소리 녹음]·[파일 올리기]를 봅니다(예전에는 naia-omni·naia-local-voice 일 때만 보였음). 파일을 고르면 셸이 16kHz 모노 PCM16 WAV 로 바꿔 base64 로 게이트웨이 `POST /v1/ref-audio`(multipart `file`, `Authorization: Bearer <naiaKey>`, `Idempotency-Key`)에 올립니다. 1회 $0.01 이 차감됩니다.

올린 목소리는 게이트웨이가 Naia Omni 실시간 대화(`/v1/realtime`)에서만 씁니다. 답을 읽어 주는 Naia Cloud TTS(`/v1/audio/speech`)는 올린 목소리를 받지 않습니다(나이아 목소리는 번들 견본 `tpl-*` 만 참조 음성으로 씀). 그래서 웹판은 올리기 위에 "올린 목소리는 Naia Omni 실시간 음성 대화에서 쓰입니다. 답을 읽어 주는 Naia Cloud TTS 에는 아직 쓰이지 않습니다." 를 함께 보입니다. 키오스크 체험판에는 보이지 않습니다.

### Test Coverage Map — UC-WEB-REF-AUDIO-UPLOAD

| 상태 | 판정 | 시험 |
|---|---|---|
| 기본(로그아웃) | 로그인 안내 보임, 올리기 단추 없음 | `src/components/__tests__/SettingsTab.webRefAudio.test.tsx`, `e2e/web-ref-audio-r13.spec.ts` R13 (1280×720, 390×844) |
| 성공(로그인) | 안내 문구(Naia Omni)와 올리기 단추 보임, 파일을 고르면 `POST /v1/ref-audio` 에 `Bearer` 키와 `ref-audio.b64` base64 RIFF 가 감 | `src/components/__tests__/SettingsTab.webRefAudio.test.tsx`, `e2e/web-ref-audio-r13.spec.ts` R13 (게이트웨이는 흉내, 실제 차감 없음) |
| 진행→성공 표시 | 올리기 뒤 "알 수 없는 오류" 없음, 현재 음색 카드가 "내 업로드"로 바뀜 | `e2e/web-ref-audio-r13.spec.ts` R13 |
| 웹 로컬 사본 | 웹판에서 올리기·불러오기·지우기가 Tauri invoke 를 부르지 않음 | `src/lib/voice/__tests__/ref-audio-api-web-r13.test.ts` R13 |
| 오류 | 형식·용량·인증·크레딧 부족 오류 문구 | 기존 `src/components/__tests__/RefAudioSection.test.tsx` |
| 좁은 폭 | 390×844 에서 ☰ 메뉴 > 설정 > 음성 탭의 안내·단추 표시 | `e2e/web-ref-audio-r13.spec.ts` R13 390 |

## UC-WEB-VOICE-MIC-ERROR. 웹판 음성 대화와 마이크 오류 안내 (R26)

경로는 웹(브라우저) 빌드 채팅의 음성 대화 단추(`.chat-voice-btn`)입니다. 누르면 브라우저 SpeechRecognition(무료, 게이트웨이를 거치지 않음)으로 듣고, 말이 끝나면 답을 받아 읽어 준 뒤 다시 듣습니다. 마이크 권한이 막혔거나(`not-allowed`), 마이크를 쓸 수 없거나(`audio-capture`, 세 번 다시 시도한 뒤), 브라우저 음성 서버에 닿지 못하거나(`network`), 현재 언어를 못 알아듣거나, 음성 인식이 없는 브라우저면 음성 대화가 꺼지고 문제를 해결할 방법을 봅니다.

R21-4에서 마이크 권한이 거부되면 채팅 입력란 위에 사이트의 마이크 사용을 허용하는 방법과 [마이크 다시 시도]·[글로 대화]가 보입니다. [마이크 다시 시도]를 누르면 음성 대화가 다시 연결을 시작하며, 권한이 계속 거부되면 안내 하나를 다시 표시합니다. [글로 대화]를 누르면 안내가 닫히고 작성 중인 글을 둔 채 입력란에 초점이 갑니다.

### Test Coverage Map — UC-WEB-VOICE-MIC-ERROR

| 상태 | 판정 | 시험 |
|---|---|---|
| 기본·진행·성공 | 단추를 누르면 듣기(active) → "안녕하세요" 사용자 말 → 답을 읽어 줌(speechSynthesis) → 다시 듣기 → 단추로 끔 | `e2e/web-voice-r26.spec.ts` R26 (1280×720, 390×844, 브라우저 음성은 흉내) |
| 오류 | 권한 거부 → 음성 대화 꺼짐, "마이크 권한이 막혀 있습니다" 안내, `not-allowed` 코드 안 보임, `plugin:stt|stop_listening` 호출 없음 | `e2e/web-voice-r26.spec.ts` R26 |
| 오류 코드 표 | 6가지 코드 → 안내 문구 키, 모르는 코드는 null | `src/lib/stt/__tests__/web-speech-stt.test.ts` R26 |
| 시작·자동 재개 오류 | 브라우저가 시작 호출에서 권한·장치 예외를 던져도 음성 대화가 종료되고 같은 복구 안내를 한 번 표시합니다. 실패한 인식기는 해제돼 다음 클릭에서 다시 시작할 수 있습니다. | `web-speech-stt.test.ts`, `ChatArea.test.tsx` R26 |
| 데스크톱 회귀 | 데스크톱 Web Speech 권한 오류 문구는 그대로 | `src/components/__tests__/ChatArea.test.tsx` |
| 좁은 폭 | 390×844 에서 채팅 위 안내 문구가 잘리지 않음 | `e2e/web-voice-r26.spec.ts` R26 390 |
| 기본·빈 대화 | 권한이 거부되기 전에는 복구 단추를 표시하지 않습니다. 권한 안내는 대화 기록에 들어가지 않습니다. | `ChatArea.test.tsx` R21-4 |
| 진행·성공 | [마이크 다시 시도]에서 기존 음성 시작 경로에 들어갑니다. 다시 연결할 때 진행 중 상태를 보이고 연결되면 안내가 사라집니다. | `ChatArea.test.tsx` R21-4 |
| 오류·키보드 | 재시도가 실패해도 안내 하나만 보입니다. [글로 대화]를 선택하면 안내가 닫히고 입력란에서 작성하던 글을 보낼 수 있습니다. | `ChatArea.test.tsx`, `i18n-user-facing.test.ts` R21-4 |
| 좁은 폭 | 1280×720과 390×844의 기본 채팅 및 390×844의 접힌 채팅에서 안내와 단추의 줄바꿈, 입력란 배치를 검토합니다. | `web-mode.css` 레이아웃 검토, `e2e/web-voice-r26.spec.ts` |

## UC-WEB-APP-CATALOG. 공식 웹 상점에서 웹 나이아에 앱 설치 (R3·R4, 2026-11-20)

사용자는 웹 나이아의 앱 바 또는 모바일 메뉴에서 [앱스토어]를 누릅니다. 새 창의 공식 상점에서 상품을 찾아 상세를 열고 [웹 나이아에 설치]를 선택합니다. 유료 앱은 기존 상점 구매 흐름을 거칩니다. 웹 나이아에서 선택한 앱을 확인하면 앱 바에 추가하고 격리 iframe에서 엽니다.

유료 앱을 보유하지 않았다면 상점으로 돌아갈 수 있고, 로그인이 필요한 경우 기존 로그인 안내를 씁니다. 등록 앱의 호스팅 경로는 셸 기본 경로에 맞춰 검사합니다. 계약은 `docs/app-store-protocol.md`에 있습니다.

D5 7·13행에서는 로그인한 사용자가 이미 보유한 무료 캐릭터 카드의 상점 상세에서 웹 셸 설치·열기를 확인합니다. 새로 설치하는 경우와 이미 설치된 앱을 여는 경우 모두 상점에서 선택한 앱의 보유 응답을 확인합니다.

### Test Coverage Map — UC-WEB-APP-CATALOG

| 상태 | 판정 | 시험 |
|---|---|---|
| 상점 진입·설치 | 공식 상점이 새 창에 열리고, 설치 주소에서 선택한 앱을 확인하고 실행합니다. | `e2e/web-app-store-catalog.spec.ts` |
| 권한·오류 | 숨김·미등록·준비 중인 앱을 거절합니다. 유료 앱은 보유 권한을 확인하며 설치 링크에서 구매 요청을 보내지 않습니다. | `app-catalog.test.ts`, `app-store-adapter.test.ts`, `e2e/web-app-store-catalog.spec.ts` |
| D5 7·13 권한과 실행 | 정식 GRANTED 응답으로 상점 목록 → 상세 → 설치·열기 → 캐릭터 카드 화면까지 도달합니다. 미보유·만료·회수·다른 앱·불완전한 응답은 거절하고 기존 boolean 응답과 비로그인 내장 앱을 지원합니다. | `app-store-adapter.test.ts`, `e2e/web-app-store-catalog.spec.ts`, `e2e/web-hosted-apps-r35.spec.ts` |
| 앱 바 | 새 앱을 설치한 뒤 기존 앱이 유지됩니다. | `app-catalog.test.ts`, `e2e/web-app-store-catalog.spec.ts` |
| 모바일 | 390×844에서 상점 진입과 설치 확인을 조작할 수 있습니다. | `e2e/web-app-store-catalog.spec.ts` |

## UC-WEB-SLIDES-PPTX. 웹판 슬라이드에서 PPTX 열기 (R27, 2026-11-19)

정식 웹판 사용자가 앱스토어에서 [슬라이드]를 열고 [PDF 또는 PPTX 열기]로 PPTX를 고릅니다. 브라우저가 파일을 서버로 보내지 않고 직접 읽습니다. 각 장의 글상자·그림·단색 배경을 그려 그림 PDF로 만들고, 발표자 노트는 데스크톱과 같은 `## NN.` 대본으로 붙입니다. 상태 줄에는 `<이름>.pdf`·`<이름>.md`가 보이고, 그 뒤 발표·대본 편집·녹화는 PDF와 똑같이 동작합니다. 읽을 수 없는 PPTX면 "이 PPTX를 읽을 수 없거나…" 안내가 뜨고 입력은 다시 쓸 수 있습니다.

배경: 데스크톱은 3cc7237a 부터 LibreOffice 로 PPTX를 바꿨지만(`slides_import.rs`) 웹판은 처음부터 PDF만 받았습니다. 그래서 "예전에 pptx까지 되게 했는데 사라진 듯"으로 보였습니다. 웹판 슬라이드 창은 opaque-origin 샌드박스라서 `stores/chat.ts` 가 `sessionStorage` 를 읽다 멈추는 문제도 함께 고쳤습니다. 브라우저 변환은 근사치입니다. 차트·SmartArt·그라데이션·테마 글꼴·애니메이션은 그리지 않습니다. 원본 그대로 보려면 데스크톱 앱이나 PDF를 쓰십시오.

### Test Coverage Map — UC-WEB-SLIDES-PPTX

| 상태 | 판정 | 시험 |
|---|---|---|
| 기본 | 스토어 슬라이드 설명에 PPTX, 입력 `accept` 에 `.pptx` | `e2e/web-slides-pptx.spec.ts` 두 폭 |
| 진행·성공 | PPTX → 쪽 수 2, 첫 장 배경색이 그림으로 그려지고 노트가 현재 발표문에 보임 | e2e 1280×720·390×844, `shots/D/R27-1280.png`·`R27-390.png` |
| 파싱 | 장 순서·크기, 레이아웃에서 물려받은 제목 위치, 그룹 좌표, 그림, 마스터 배경, 노트(`sldNum` 제외) | `slides-pptx.test.ts` |
| 오류 | ZIP 아님·발표 아님·장 없음 → `slides_invalid_pptx`, 패키지 밖 경로 거부; e2e 깨진 PPTX 안내 | `slides-pptx.test.ts`; e2e "unreadable PPTX" |
| PDF 작성 | 장마다 JPEG 한 쪽, xref 위치 정확 | `slides-pptx.test.ts` "image PDF writer" |
| 좁은 폭 | 390px 에서 열기 단추·슬라이드·발표문이 화면 안 | e2e 390×844 |

## UC-WEB-SETTINGS-FILES. 웹판 ADK 파일 목록에서 naia-settings 보기 (R32, 2026-11-20)

웹판(브라우저) 사용자가 작업공간을 열면 `naia-settings` 아래에 데스크톱 ADK와 같은 `background`·`vrm-files`·`bgm-musics`·`nva-files` 폴더가 보입니다. 기본 배경과 아바타는 “앱 기본” 표시가 있는 기존 앱 자산으로 열립니다. 사용자가 가져오기 대상으로 배경 또는 아바타 폴더를 고르면, 올린 파일이 그 폴더에 표시되고 내려받을 수 있습니다.

### Test Coverage Map — UC-WEB-SETTINGS-FILES

| 상태 | 판정 | 시험 |
|---|---|---|
| 기본 | 루트에 `naia-settings`, 그 안에 네 폴더 이름 | `web-settings-catalog.test.ts` R32; e2e 두 폭 |
| 빈 목록 | 기본 배경·아바타를 탐색하는 동안 브라우저 저장소에 사용자 미디어가 생기지 않음 | e2e R32, `web-settings-catalog.test.ts` |
| 진행 | 가져올 폴더와 저장 중 상태가 표시되고 저장 중 파일 선택을 잠금 | e2e R32 |
| 성공 | 기본 배경 그림이 열리고 VRM·NVA가 목록에 보임. 올린 배경·VRM·NVA 파일은 저장 뒤 같은 목록에 나타남 | `e2e/web-settings-files-r32.spec.ts` (1280×720, 390×844) |
| 오류 | 지원하지 않는 파일 형식은 안내 후 다시 선택할 수 있음. 미리 보기를 지원하지 않는 아바타는 내려받기 안내 표시 | e2e R32, `web-settings-catalog.test.ts` |
| 좁은 폭 | 390×844에서 파일 목록을 다시 열고 새 파일을 선택할 수 있음 | e2e R32, `shots/r32-settings-files/R32-390.png` |

## UC-WEB-SETTINGS-MUSIC. 웹판 ADK 파일 목록에서 올린 음악 보기 (R34, 2026-11-20)

웹판(브라우저) 사용자가 음악 앱의 로컬 탭에 곡을 올리면, 작업공간의 `naia-settings/bgm-musics`에 같은 파일이 표시됩니다. 탐색기를 열어 둔 상태에서 곡을 올리거나 지워도 목록이 갱신되고, 곡을 선택하면 오디오 플레이어에서 열립니다.

### Test Coverage Map — UC-WEB-SETTINGS-MUSIC

| 상태 | 판정 | 시험 |
|---|---|---|
| 기본·빈 목록 | 음악이 없는 브라우저에서도 `bgm-musics` 폴더가 보임 | `e2e/web-settings-files-r32.spec.ts` R34 (두 폭) |
| 진행 | 올리기 완료 후 열어 둔 폴더에 곡이 나타남 | `web-bgm-music.test.ts`와 `web-workspace-path.test.tsx` R34, e2e R34 |
| 성공 | 같은 파일을 오디오 플레이어로 열고 음악 앱에서 지우면 목록도 갱신 | e2e R34 |
| 오류 | 음악 형식 오류가 표시되고 목록에는 파일이 추가되지 않음 | e2e R34 |
| 좁은 폭 | 390×844에서 음악 목록을 열고 곡을 선택할 수 있음 | e2e R34, `shots/r32-settings-files/R34-390.png` |

## UC-WEB-BGM-NOWPLAYING. 웹판 "재생 중" 카드가 설정 창을 가리지 않기 (R36, 2026-11-20)

웹판에서 YouTube 곡이 재생되기 시작하면 오른쪽 위에 “재생 중” 카드가 4초 동안 표시됩니다. 카드를 마우스 또는 키보드로 조작하는 동안은 카드를 계속 쓸 수 있습니다. 설정을 열면 카드가 숨겨져 탭과 닫기 단추를 바로 사용할 수 있습니다. 곡이 재생되는 동안 음악 바에서 곡 정보와 정지를 사용할 수 있습니다.

배경: 대표님 원문(11/20 00:45~00:47) "그리고 이거 너무 가리고 겹치는데" (그림: yt-repro/luke-img/1573001374919037069.png, 1573001579957846058.png — 카드가 설정 창 탭 줄 오른쪽을 덮음).

### Test Coverage Map — UC-WEB-BGM-NOWPLAYING

| 상태 | 판정 | 시험 |
|---|---|---|
| 기본·빈 상태·진행 | 대기 중에는 카드가 없고 새 곡 재생 시 표시 | `BgmPlayer.test.tsx` R36, e2e R36 |
| 성공 | 4초 뒤 카드 사라짐, 재생 상태는 `playing` 유지 | `BgmPlayer.test.tsx` R36 |
| 유지 | 포인터나 카드 내 키보드 초점 중 하나가 남아 있으면 카드 유지 | `BgmPlayer.test.tsx` R36 |
| 오류·정지 | 재생이 끝나거나 중단되면 카드도 닫힘 | e2e R36, `BgmPlayer.test.tsx` fix7d |
| 좁은 폭·넓은 폭 | 1280×720·390×844에서 음악이 시작되어도 설정 탭과 닫기 단추를 누를 수 있음 | `e2e/web-bgm-nowplaying-r36.spec.ts`, `shots/r32-settings-files/R36-1280.png`·`R36-390.png` |
## UC-WEB-HOSTED-APPS. 웹판 앱스토어에서 내장 미니앱 4개를 연다 (R35 2단계, 2026-11-20)

웹판(브라우저) 사용자가 앱스토어에서 캐릭터 카드, 나이아 슬라이드, 이음오피스, 카페루아 타로를 실행합니다. `/app/` 아래에 설치된 셸은 각 앱의 HTML과 자산을 `/app/hosted-apps/<slug>/`에서 읽습니다. 처음 열린 앱을 닫고 스토어에서 다시 실행해도 같은 앱 화면으로 돌아갑니다. 서비스 워커가 활성화된 상태에서도 앱 요청은 앱 파일로 전달됩니다.

### Test Coverage Map — UC-WEB-HOSTED-APPS

| 기본·빈 외부 목록 | 앱스토어 카드의 이름과 실행 단추를 읽을 수 있고 외부 목록이 없어도 내장 4개가 표시됩니다. | `e2e/web-hosted-apps-r35.spec.ts` R35, 기존 `e2e/web-app-store-catalog.spec.ts` |
| 진행 | 목록을 조회하는 동안 기존 로딩 안내가 표시됩니다. 실행하면 스토어에서 앱 화면으로 전환됩니다. | `e2e/web-hosted-apps-r35.spec.ts` R35 |
| 성공 | 네 앱 각각이 실제 배포 번들에서 렌더링되고 이름·아이콘·실행 파일이 빌드에 포함됩니다. 앱을 닫고 다시 실행할 수 있습니다. | `e2e/web-hosted-apps-r35.spec.ts` R35, `scripts/__tests__/web-hosted-apps.test.ts` |
| 오류·복구 | 원본 또는 필수 파일이 누락되면 빌드가 실패합니다. 서비스 워커는 앱 경로에 셸 첫 화면을 반환하지 않습니다. | `scripts/__tests__/web-hosted-apps.test.ts`, `scripts/__tests__/web-sw-version.test.ts` R35 |
| 좁은 폭·접근성 | 1280×720·390×844에서 앱스토어와 앱 화면의 주요 조작을 읽고 실행할 수 있습니다. | `e2e/web-hosted-apps-r35.spec.ts` R35 |
## UC-WEB-MAIN-MODEL-LIVE. 웹판 메인 모델 즉시 전환과 Naia Terra 대화 (R33)

웹 브라우저에서 설정 > 두뇌 탭을 열고 공급자와 메인 모델을 고릅니다. WebLLM에서 Naia의 `gpt-6.1-terra`로 바꾸거나, WebLLM으로 돌아가거나, WebLLM 모델을 교체해도 같은 페이지와 대화 이력이 유지됩니다. 저장 뒤 보낸 첫 채팅부터 그 모델을 씁니다.

Terra가 보낸 본문을 채팅창에 표시합니다. 생각 필드가 함께 오면 기존 생각 영역에서 처리합니다. 게이트웨이가 데이터를 보내기 전에 연결을 닫으면 오류와 다시 시도 버튼이 나타납니다. 상세 정보에서 응답이 비어 있었다는 사실을 확인할 수 있습니다.

### Test Coverage Map — UC-WEB-MAIN-MODEL-LIVE

| 기본·빈 대화 | 이전 대화가 없는 웹 셸에서 두뇌 설정의 공급자와 모델을 선택할 수 있음 | `e2e/web-main-model-r33.spec.ts` R33, 1280×720·390×844 |
| 성공 | 페이지 새로 고침 없이 WebLLM에서 Terra로 바꿔 답을 받고 다시 WebLLM으로 돌아감 | `e2e/web-main-model-r33.spec.ts` R33, 게이트웨이 응답 견본 |
| 진행 | WebLLM으로 돌아갈 때 모델 준비 상태를 거쳐 로컬 엔진으로 응답 | `e2e/web-main-model-r33.spec.ts` R33, 가짜 WebLLM 엔진 |
| 오류·복구 | 빈 스트림에 오류와 다시 시도 버튼을 표시하고, 다시 시도하면 Terra 답이 도착함 | `e2e/web-main-model-r33.spec.ts`, `web-worker/__tests__/openai-compat-provider.test.ts`, naia-agent `src/test/uc1-agent.contract.test.ts` R33 |
| 저장 실패 | 오류를 알리고 엔진 전환을 보류함 | `src/components/__tests__/SettingsTab.test.tsx` R33 |
| WebLLM 모델 교체 | 실행 중인 Worker가 교체된 모델로 다음 요청을 처리함 | `src/components/__tests__/SettingsTab.test.tsx` R33 |
| 좁은 폭 | 390×844에서 메뉴, 두뇌 설정, 대화와 오류 복구를 사용할 수 있음 | `e2e/web-main-model-r33.spec.ts` R33 390 |
| 게이트웨이 | 이미지 라우팅 설정이 있는 환경에서 Terra 본문과 종료 신호를 스트리밍하고 Terra 사용량을 기록함 | naia-anyllm `tests/gateway/test_chat_model_fallback.py` R33, Azure 응답 견본 |

## UC-WEB-VISUAL-AGENT-SLUG. 웹판 비주얼 에이전트 공개 주소 (R39)

웹 브라우저에서 셸 설정의 프로필 탭을 열면 ‘공유 주소 이름’ 입력란과 공개 주소가 보입니다. 등록된 이름이 없으면 `naia`를 씁니다. 로그인 사용자는 새 이름을 입력해 주소를 미리 확인하고, 저장을 마치면 공개 주소를 복사할 수 있습니다. 포털 대시보드에도 같은 계정 설정이 표시됩니다.

받은 주소를 열면 포털이 해당 이름의 웹 셸로 연결합니다. 주소에서 개인 대화나 작업공간을 공유하지 않습니다. 찾을 수 없는 주소에는 기본 나이아를 열 수 있는 안내가 표시됩니다.

주소 조사(기준 `40cb52b6`). `packages/shell/src/lib/web-runtime/web-slug-guard.ts:45,67,73`과 `packages/shell/src/App.tsx:285,294`는 이전 호스트를 읽어 소유자 확인에 씁니다. `packages/shell/src/lib/web-runtime/web-auth.ts:110–131`는 로그인 콜백에 현재 브라우저 호스트를 사용합니다. 안내 화면에 표시된 주소는 `packages/shell/src/components/WebSlugOwnerGuard.tsx:100`의 개인 공간 경로입니다. 셸 제품 코드에서 레거시 개인 슬러그 문자열과 기본값은 발견되지 않았습니다.

### Test Coverage Map — UC-WEB-VISUAL-AGENT-SLUG

| 상태 | 판정 | 시험 |
|---|---|---|
| 기본·빈 설정 | 저장된 이름이 없는 계정과 비로그인 브라우저는 `https://naia.land/visual-agent/naia`를 봅니다. | `e2e/web-visual-agent-slug-r39.spec.ts` R39 |
| 진행 | 계정 설정을 읽는 동안 상태가 표시됩니다. 저장 중 입력과 중복 저장을 막습니다. | 같은 e2e |
| 성공 | 새 이름 미리 보기, 저장, 복사와 새로고침 후 복원을 확인합니다. 공개 링크로 열린 셸은 URL에서 선택한 이름을 읽습니다. 루트 범위의 서비스 워커가 공개 링크를 가로채지 않습니다. | 같은 e2e, `visual-agent-slug.test.ts`, `web-sw-version.test.ts` R39 |
| 오류·복구 | 빈 값, 잘못된 문자·길이, 저장 충돌과 읽기 실패를 표시합니다. 충돌 시 다른 이름을 입력하도록 안내합니다. 수정 또는 재시도로 빠져나옵니다. | 같은 e2e, `visual-agent-slug.test.ts`, `i18n-web-strings.test.ts` R39 |
| 좁은 폭·접근성 | 1280×720·390×844에서 입력 라벨, 오류 연결, 키보드 저장과 복사, 주소 줄바꿈을 확인합니다. | 같은 e2e와 `shots/r39-slug/R39-1280.png`·`R39-390.png` |

### P04 검증 (R39)

관련 Vitest 25건이 통과했습니다. Chromium의 1280×720과 390×844 두 시험에서 기본 주소, 읽기 재시도, 형식 오류, 등록 충돌, 저장 중 비활성화, 복사 결과와 새로 열었을 때의 복원을 확인했습니다. 입력과 오류는 접근성 속성으로 연결됩니다. 두 화면에서 키보드로 저장하고 복사할 수 있고, 390px에서도 긴 주소와 단추가 잘리지 않았습니다.

증거는 `shots/r39-slug/R39-1280.png` 및 `shots/r39-slug/R39-390.png`에 있습니다. 웹 셸 브라우저 시험은 로컬 설정 API 응답 견본과 가짜 WebLLM을 사용했습니다. 코어 빌드, 셸·BGM 타입 검사와 assembly·로깅 검사가 통과했습니다. 전체 셸 Vitest는 3,671 통과, 14 실패, 34 제외입니다. 실패는 키오스크 앱스토어와 아바타 시험에 있었으며 R39 대상 시험은 모두 통과했습니다. 기준판과의 전체 실패 수 비교는 미확인입니다.

## UC-WEB-CHARCARD. 웹판에서 캐릭터 카드를 만들거나 파일로 추가한다 (R40)

사용자가 상단의 캐릭터 카드 또는 모바일 메뉴를 열면 앱 안에서 카드 목록을 봅니다. 카드 이름을 눌러 상세를 열고, `만들기` 또는 같은 줄의 `파일 추가`로 카드를 추가합니다. PNG 카드의 원본 그림이 목록과 상세에 표시됩니다. 카드 그림이 없으면 아바타 그림을 표시합니다. 새 카드가 선택되면 파일 추가 옆 `적용`에서 그 캐릭터로 대화를 시작합니다. 설정의 페르소나 편집 화면에서도 카드 위쪽에서 같은 추가·적용 동작을 찾을 수 있습니다. 목록 그림은 48픽셀, 선택한 카드의 상세 그림은 88픽셀로 봅니다.

### Test Coverage Map — UC-WEB-CHARCARD

| 상태 | 수용 기준 | 검증 |
|---|---|---|
| 기본·빈 목록 | 상단과 모바일 메뉴에서 앱 내 카드 상세가 열리고 개인 카드가 없을 때도 만들기와 파일 추가를 이용할 수 있음 | `e2e/web-charcard-r40.spec.ts` R40 |
| 진행 | 파일 처리 또는 카드 저장 중 중복 생성을 막고 버튼에 진행 상태를 알림 | `CharCardApp.test.tsx` R40 |
| 성공 | PNG와 V2/V3 JSON을 추가하고 카드 만들기 후 선택된 카드의 목록·상세에 그림 표시. 적용하면 첫 인사가 대화에 나타남 | `CharCardApp.test.tsx`, `e2e/web-charcard-r40.spec.ts` R40 |
| 오류 | 잘못된 파일을 읽지 못하면 경고를 표시하고 다른 파일을 고를 수 있음 | `e2e/web-charcard-r40.spec.ts` R40 |
| 좁은 폭·키보드 | 1280×720과 390×844에서 만들기·파일 추가·적용이 스크롤 전에 보이고 목록과 버튼을 키보드로 조작할 수 있음. 페르소나 설정의 목록 그림과 잘리지 않은 상세 그림이 설정 영역 안에 보임 | `e2e/web-charcard-r40.spec.ts`, `shots/r40-card/R40-1280.png`·`R40-390.png` |

## UC-WEB-VRM-HUB. 웹판 VRM 아바타를 고르며 VRoid Hub를 연다 (R41)

사용자가 브라우저에서 설정의 아바타 탭을 열고 `3D VRM`을 고릅니다. `VRoid Hub` 링크를 새 탭에서 열어도 셸에서 아바타 선택을 이어갈 수 있습니다. `비디오 아바타(NVA)`로 바꾸면 `NVA 아바타 만들기`를 사용할 수 있습니다.

### Test Coverage Map — UC-WEB-VRM-HUB

| 상태 | 수용 기준 | 검증 |
|---|---|---|
| 기본·빈 목록 | VRM 선택 상태에서 목록 유무와 관계없이 VRoid Hub 링크 표시 | `SettingsTab.test.tsx` R41 |
| 진행·성공 | 링크는 새 탭으로 열리고 아바타 전환 시 공급자에 맞는 행동만 표시 | `SettingsTab.test.tsx`, `e2e/web-vroid-hub-r41.spec.ts` R41 |
| 오류 | 새 탭에서 접속 오류가 발생해도 원래 설정 화면에서 선택을 이어갈 수 있음 | `e2e/web-vroid-hub-r41.spec.ts` R41, 격리 응답 |
| 좁은 폭·키보드 | 1280×720과 390×844에서 링크에 초점을 두고 열 수 있음 | `e2e/web-vroid-hub-r41.spec.ts`, `shots/r40-card/R41-1280.png`·`R41-390.png` |

## UC-WEB-CREDIT-FORMAT. 웹판 잔액과 요금을 짧게 읽는다 (R42)

브라우저 사용자가 한국어 또는 영어로 잔액, 모델 가격이나 대화 비용을 확인합니다. 표시 단위는 `Cr`이고 자릿수는 쉼표로 구분됩니다. 크레딧 금액 앞의 `약` 또는 `≈`가 사라집니다.

### Test Coverage Map — UC-WEB-CREDIT-FORMAT

| 상태 | 수용 기준 | 검증 |
|---|---|---|
| 기본·빈 값 | 표시할 값이 없으면 기존 빈 상태를 사용하고 0은 `0 Cr`로 표시 | `credits.test.ts`, `WebCreditChip.test.tsx` R42 |
| 진행·오류 | 설정 잔액 조회와 조회 실패·재시도는 기존 안내와 단추를 사용 | `e2e/web-credits-r42.spec.ts` R42 |
| 성공 | 상단·설정·모델 선택·사용량에서 같은 단위를 사용하며, 소액과 USD 환산은 기존 값 유지 | `credits.test.ts`, `WebCreditChip.test.tsx`, `e2e/web-credits-r42.spec.ts` R42 |
| 좁은 폭·키보드 | 1280×720 및 390×844에서 잔액 또는 모델 요금을 읽고 설정 단추를 조작할 수 있음 | `e2e/web-credits-r42.spec.ts`, `shots/r40-card/R42-1280.png`·`R42-390.png` |
| 칩 클릭·키보드 | 상단 크레딧 칩을 클릭하면 사용량 화면이 새 탭으로 열림. 팝업이 막히면 칩에서 Tab으로 상세 창의 사용량 링크에 도달하고 Enter로 새 탭을 열 수 있음 | `WebCreditChip.test.tsx`, `e2e/web-credit-chip-usage.spec.ts` (1280) |
| 팝업 차단·0 Cr | 소진 안내와 사용량 링크를 함께 표시함. 기본 midnight 테마에서 링크 글자와 키보드 초점을 읽을 수 있으며 링크와 안내의 닫기 단추에 포인터가 닿음 | `WebCreditChip.test.tsx`, `e2e/web-credit-chip-usage.spec.ts` (1280) |

## UC-WEB-VRM-LIP-SYNC. 웹판에서 말하는 VRM 아바타의 입이 움직인다 (R43)

브라우저에서 3D VRM을 고르고 음성을 켠 사용자가 대화합니다. 답변을 재생하는 동안 입이 발화에 맞게 열리고, 문장 끝이나 정지 시 입 모양이 돌아옵니다. NVA(2D)를 사용하는 경우 그 아바타의 음성 연출도 재생됩니다.

### Test Coverage Map — UC-WEB-VRM-LIP-SYNC

| 상태 | 수용 기준 | 검증 |
|---|---|---|
| 기본·빈 대화 | VRM이 로드된 뒤 발화가 없을 때 입에 발화용 표정이 적용되지 않음 | `e2e/web-vrm-lip-sync-r43.spec.ts` R43 |
| 진행·성공 | 대화 음원의 재생 위치와 음량으로 VRM 입 모양을 구동하며, 브라우저 음성의 발화 경계도 반영. NVA의 음성 장면을 대조함 | `lip-sync.test.ts`, `e2e/web-vrm-lip-sync-r43.spec.ts` R43 |
| 오류·정지 | 재생이 끝나거나 정지·실패하면 발화용 표정이 해제됨 | `lip-sync.test.ts`, `e2e/web-vrm-lip-sync-r43.spec.ts` R43 |
| 좁은 폭 | 1280×720과 390×844에서 VRM 입이 열린 프레임이 아바타 영역에 보임 | `e2e/web-vrm-lip-sync-r43.spec.ts`, `shots/r40-card/R43-1280.png`·`R43-390.png` |

## UC-WEB-MAIN-MODEL-AUTH. 웹판에서 Naia 모델을 적용하고 대화를 이어간다 (R45)

로그인한 브라우저 사용자가 설정의 두뇌 탭에서 Naia Terra를 고르고 `적용`을 누릅니다. 설정을 닫고 첫 메시지를 보내면 새로고침 없이 Terra의 답을 받습니다. 같은 화면에서 Naia Luna로 바꿔 적용한 뒤 새 대화 턴의 답도 확인합니다.

### Test Coverage Map — UC-WEB-MAIN-MODEL-AUTH

| 상태 | 수용 기준 | 검증 |
|---|---|---|
| 기본·빈 대화 | 브라우저에 로그인 상태가 있고 대화가 비어 있어도 두뇌 설정에서 모델을 고를 수 있음 | `e2e/web-main-model-r45.spec.ts` R45 |
| 진행 | 적용 완료가 표시되고 첫 답을 기다리는 동안 대화에 중단 버튼이 보임 | `e2e/web-main-model-r45.spec.ts` R45 |
| 성공 | Terra·Luna에 적용할 때 계정 열쇠가 유지되고 새로고침 없이 두 모델의 응답이 대화에 표시됨. 각 요청의 `X-AnyLLM-Key`와 모델 ID를 가짜 게이트웨이에서 확인함 | `SettingsTab.test.tsx`, `e2e/web-main-model-r45.spec.ts` R45 |
| 오류 | 로그인하지 않은 상태에서 Naia 모델 적용을 시도하면 로그인 안내가 표시됨. 다른 공급자의 빈 API 키는 명시 해제로 전달됨 | `SettingsTab.test.tsx` R45 |
| 좁은 폭·키보드 | 1280×720과 390×844에서 적용과 입력을 찾을 수 있고 키보드로 메시지를 보낼 수 있음 | `e2e/web-main-model-r45.spec.ts` R45 |

## UC-WEB-CHAT-MODEL-ERROR. 웹판에서 기기 대화가 막히면 대화를 이어갈 방법을 찾는다 (R44, R21-2)

기기 대화를 시작할 수 없으면 대화창은 쉬운 말로 오류를 알리고 입력을 잠급니다. 입력칸 전체는 첫 화면과 창 크기를 바꾼 화면에서 대화창 아래에 보이며, 이미 작성한 초안은 남습니다. 방문자는 같은 자리에서 로그인할 수 있습니다. 로그인한 사용자는 이용 가능한 크레딧이 확인되면 클라우드 대화로 바꿀 수 있습니다. 잔액이 없거나 확인에 실패하면 입력칸 위에서 이유와 가능한 다음 행동을 확인합니다. 기기 모델을 다시 시도하거나 오류에서 호환 모델을 선택해도 같은 대화의 초안이 남고, 준비 중에는 전송이 잠기며 준비가 실패하면 오류가 나타납니다. 모델을 명시 선택하면 그 기기 선호가 저장됩니다. 기기 모델의 다시 시도와 오류 상세도 키보드로 조작할 수 있습니다.

### Test Coverage Map — UC-WEB-CHAT-MODEL-ERROR

| 상태 | 수용 기준 | 검증 |
|---|---|---|
| 기본·빈 대화 | 빈 대화에서도 대화창 바닥에 입력 영역 표시 | `e2e/web-chat-model-error-r44.spec.ts` R44 |
| 진행 | 모델 준비 또는 크레딧 확인 상태가 보임. 클라우드 적용 중 입력과 중복 적용이 막힘 | `WebModelStatusBar.test.tsx`, `ChatArea.test.tsx`, `e2e/web-chat-model-error-r44.spec.ts` |
| 성공 | 클라우드 전환을 완료한 뒤에만 초안을 보낼 수 있고, 전송은 선택한 클라우드 모델로 전달됨. 기기 모델이 준비되면 입력 위치가 유지됨 | `ChatArea.test.tsx`, `e2e/web-chat-model-error-r44.spec.ts` |
| 오류·복구 | 모델을 준비하지 못한 이유와 로그인, 클라우드 전환 또는 이용할 수 없는 이유가 표시됨. 기기 모델 재시도와 오류에서 호환 모델 전환 시 초안과 대화를 보존하고 실제 준비를 다시 시작하며, 재실패를 표시함. Worker 시작 전 오래된 GPU 확인 결과는 다른 계정·대화·모델에 반영되지 않음. 다시 시도와 오류 상세를 키보드로 조작하고, 상세를 열어도 입력칸 하단은 화면 안에 있음 | `agent-bridge.test.ts`, `WebModelStatusBar.test.tsx`, `ChatArea.test.tsx`, `e2e/web-chat-model-error-r44.spec.ts`, `e2e/web-chat-model-retry.spec.ts` |
| 좁은 폭 | 1280×720·390×844에서 처음 열었을 때와 두 크기를 오갈 때 입력칸의 상단과 하단을 측정함 | `e2e/web-chat-model-error-r44.spec.ts` R44 |

## UC-WEB-CHAT-MODEL-SUMMARY. 웹판 채팅에서 기기 모델 상태를 짧게 본다 (R21-5)

사용자는 빈 대화에서도 입력칸 위에서 기기 모델을 준비하는지, 준비됐는지, 호환 모드인지 확인합니다. 준비된 모델은 쉬운 이름 한 줄로 보이고, 그 줄을 누르거나 키보드로 열면 자세한 모델 이름을 확인할 수 있습니다.

### Test Coverage Map — UC-WEB-CHAT-MODEL-SUMMARY

| 상태 | 수용 기준 | 검증 |
|---|---|---|
| 기본·빈 대화 | 상태가 모델 준비 여부를 나타내고 채팅 입력과 구분됨 | `WebModelStatusBar.test.tsx` |
| 진행 | 기기 모델 준비 단계와 진행률이 쉬운 말로 보임 | `WebModelStatusBar.test.tsx`, `SettingsTab.test.tsx` |
| 성공 | 기본 또는 호환 모드 한 줄에서 모델 상세를 열고 닫을 수 있음 | `WebModelStatusBar.test.tsx` |
| 오류 | 준비 실패 시 상태 줄에서 오류와 복구 안내로 바뀜 | `WebModelStatusBar.test.tsx`, `ChatArea.test.tsx` |
| 좁은 폭·키보드 | 390×844와 1280×720에서 상태 줄과 입력이 겹치지 않고, Enter로 모델 상세를 열 수 있음 | `WebModelStatusBar.test.tsx`, `e2e/web-chat-model-error-r44.spec.ts` |

## UC-WEB-KIOSK-APP-STORE. 브라우저 시연판에서 앱스토어 안내를 열고 닫는다 (R46)

키오스크 시연을 시작한 방문자가 앱 막대 또는 좁은 화면의 메뉴에서 [앱 스토어]를 누릅니다. 문서 본문 중앙에 앱스토어 이용 안내가 열리고, [닫기]를 누르면 시연 화면으로 돌아갑니다. 시연판 16판 R7에서 안내를 도입한 커밋은 `fd48500c`이며, 본문 중앙 배치는 `f0e53745`에 있습니다. 정식 웹판의 통합 상점 계약은 `FR-WEB-APP-CATALOG.1`에 있습니다.

### Test Coverage Map — UC-WEB-KIOSK-APP-STORE

| 상태 | 수용 기준 | 검증 |
|---|---|---|
| 기본·열기·닫기 | 앱 스토어를 누르면 이름이 있는 모달에 이용 안내가 표시되고, 닫기를 누르면 모달이 사라짐 | `AppMainContent.kiosk-store.test.tsx` R46 |
| 좁은 폭·키보드 | 1280×720의 앱 막대와 390×844의 메뉴에서 같은 안내를 열 수 있고, 화면 안의 닫기 단추를 Enter로 작동할 수 있음 | 로컬 Playwright R46, `bundle-runs/r46-shots/R46-1280.png`·`R46-390.png` |
| 정식 웹판 대조 | 같은 웹판 표지에서 키오스크 플래그를 끄면 통합 상점이 열림 | 로컬 Playwright R46 |

## UC-WEB-USAGE-COST. 브라우저에서 Naia 대화 비용을 확인한다 (R47)

브라우저에서 Naia Terra로 대화한 사용자가 답 아래에서 차감된 크레딧을 확인합니다. 게이트웨이가 사용량에 $0.0069043을 보고하면 이 턴의 비용은 6.9043 Cr이며, 배지에는 기존 반올림 규칙이 적용됩니다. 도구 실행 뒤에 모델을 다시 호출한 턴에는 각 호출의 비용이 포함됩니다.

### Test Coverage Map — UC-WEB-USAGE-COST

| 상태 | 수용 기준 | 검증 |
|---|---|---|
| 성공 | 모의 SSE의 마지막 사용량에서 받은 $0.0069043과 토큰 수를 워커가 내보냄. 0 USD도 유효한 값으로 전달 | `web-worker/__tests__/agent-worker-usage.test.ts` R47 |
| 비용 누락·오류 | 비용이 없거나 문자열·음수·비유한 값이면 해당 호출의 기존 토큰 단가를 사용 | `web-worker/__tests__/openai-compat-provider.test.ts`, `web-worker/__tests__/agent-worker-usage.test.ts` R47 |
| 다중 호출 | 도구 라운드와 후속 호출의 비용을 합하고, 게이트웨이 비용이 없는 호출만 단가로 계산 | `web-worker/__tests__/agent-worker-usage.test.ts` R47 |

## UC-WEB-AVATAR-CLIP. 브라우저 첫 화면에서 대기 아바타를 본다 (R48)

브라우저에서 `/app/`을 연 사용자가 대기 아바타를 봅니다. 기존 일반 요청은 `ChatArea.tsx:1709~1727`에서 발화 자료를 준비할 때 `canonical-speech-stage.ts:84~90,368~375`의 `animation.clip` 목록을 따라 `prebaked-renderer.ts:598~618`에서 `idle.webm`을 `fetch`로 읽습니다. 기존 재생 요청은 `prebaked-renderer.ts:644,658,767~794`의 `videoForClip`에서 같은 URL을 `<video>`의 `src`에 대입합니다. 두 경로에 `VideoAvatarCanvas.tsx:352~364`가 같은 URL을 줍니다. 키오스크에서 먼저 입장 화면을 거치면 `KioskDemoGate.tsx:85`와 `speech-asset-prewarm.ts:81~97`에서 시작한 다운로드를 이어받을 수 있습니다. 줄 번호는 기준 커밋 `40e65fd0`입니다.

### Test Coverage Map — UC-WEB-AVATAR-CLIP

| 상태 | 수용 기준 | 검증 |
|---|---|---|
| 기본·진행 | 첫 대기 클립을 바로 요청합니다. 키오스크 미리 받기 또는 발화 자료 준비와 같은 URL을 공유하며, 나머지 자료가 끝나기 전에 재생합니다. | `lib/avatar/__tests__/prebaked-renderer.test.ts`, `components/__tests__/VideoAvatarCanvas.test.tsx` R48 |
| 성공 | 첫 다운로드가 성공하면 받은 바이트로 재생합니다. 디코더 열기 실패 후 같은 Blob으로 다시 열어 성공하면 오류를 표시하지 않습니다. | `lib/avatar/__tests__/prebaked-renderer.test.ts` R48 |
| 오류 | 다운로드 403 또는 디코더 오류가 나면 잠시 기다렸다가 한 번 재시도합니다. 두 번 실패하면 기존 초기화 실패 문구와 배경을 표시합니다. | `lib/avatar/__tests__/prebaked-renderer.test.ts`, `components/__tests__/VideoAvatarCanvas.test.tsx` R48 |
| 빈 목록 | 대기 클립 없는 매니페스트는 기존 형식 검사에서 거부합니다. | `components/__tests__/VideoAvatarCanvas.test.tsx` |
| 좁은 폭 | 390×844에서도 한 번 받은 영상으로 재생합니다. 두 번 실패하면 배경에서 대화를 계속할 수 있다는 기존 문구를 표시합니다. | `components/__tests__/VideoAvatarCanvas.test.tsx` R48. 이번 회차 실 브라우저 미확인 |

P04 표적 Vitest에서 R48 10건을 확인했습니다. 1280×720·390×844 모의 뷰포트에서 첫 재생과 두 번 실패한 뒤의 `aria-live="polite"` 오류 문구 및 캔버스 숨김을 검증했습니다. 실제 첫 프레임 시간과 화면 배치는 미확인입니다.

## UC-WEB-CREDIT-CONTEXT. 웹판에서 가입 무료 크레딧 용도와 대화 전 차감 여부를 한눈에 확인한다 (R21-3)

웹판(`dev.naia.land/app`)에 처음 들어온 비로그인 방문자는 로그인 단추 근처에서 가입 시 받는 무료 200 Cr과 클라우드 대화 비용이 답 길이에 따라 달라진다는 한 줄 안내를 바로 읽습니다. 로그인 뒤 클라우드 모델(`nextain`)로 첫 메시지를 보내기 직전에는 입력칸 바로 위에 이 대화가 클라우드 모델이라 답마다 Cr이 차감된다는 점과 현재 남은 Cr이 한 줄로 표시되며, 닫기 단추를 누르거나 첫 클라우드 대화를 보내면 브라우저에 기억되어 다시 나타나지 않습니다. 내 기기 모델(`webllm`)로 대화할 때는 입력칸 위에 무료라는 안내가 표시됩니다.

### Test Coverage Map — UC-WEB-CREDIT-CONTEXT

| 상태 | 수용 기준 | 검증 |
|---|---|---|
| 기본·빈 대화 | 비로그인 상태에서 상단 로그인 단추 근처·로그인 안내 모달·설정 계정 구역에 무료 200 Cr 및 답 길이에 따른 비용 안내 한 줄 표시. 내 기기 모델 빈 대화에서는 입력칸 위에 무료 안내 표시 | `web-stage1-features.test.tsx`, `ChatArea.test.tsx` R21-3 |
| 진행 | 클라우드 모델 선택 직후 아직 첫 클라우드 메시지를 보내기 전 입력칸 위에 답마다 Cr 차감 및 남은 Cr 안내 표시 | `ChatArea.test.tsx` R21-3 |
| 성공 | 안내 닫기 단추를 누르거나 첫 클라우드 메시지를 보내면 브라우저 저장소에 기억되어 새로 그림 뒤에도 다시 나타나지 않음 | `ChatArea.test.tsx`, `credits.test.ts` R21-3 |
| 오류 | 잔액 조회가 아직 안 되었거나 실패한 경우에도 잘못된 숫자 없이 답마다 Cr 차감 문구만 안전하게 표시하며 로컬 모델 준비 오류(`phase="error"`) 중에는 오류 카드를 가리지 않음 | `ChatArea.test.tsx` R21-3 |
| 좁은 폭·키보드 | 1280×720 상단 바와 390×844 모바일 메뉴·시트에서 다른 요소를 밀어내지 않고 닫기 단추에 키보드로 접근 가능 | `web-stage1-features.test.tsx`, `ChatArea.test.tsx` R21-3 |

## UC-WEB-SETTINGS-TABS-THINKING. 좁은 설정 화면에서 모든 탭 이름을 읽고 쉬운 생각 세기 이름을 고른다 (R21-8)

390×844 모바일이나 좁은 창에서 설정을 연 사용자는 첫 탭(`프로파일`/`Profile`)부터 마지막 탭(`일반`/`General`)까지 오른쪽 닫기 단추에 가리거나 중간에서 잘리지 않은 전체 탭 이름을 읽고 전환합니다. 두뇌 설정의 생각 세기 라디오 단추에서는 개발 식별자 `xhigh` 대신 한국어 `매우 높음`, 영어 `Very High` 등 현재 언어에 맞는 쉬운 이름을 보고 선택합니다.

### Test Coverage Map — UC-WEB-SETTINGS-TABS-THINKING

| 상태 | 수용 기준 | 검증 |
|---|---|---|
| 기본·빈 설정 | 기본 설정 및 Terra 기본값(`thinkingLevel: "xhigh"`)에서 생각 세기 네 단계가 `끔·낮음·높음·매우 높음`(`Off·Low·High·Very High`)으로 표시되고 원시 `xhigh` 문자열이 보이지 않음 | `SettingsTab.test.tsx` R21-8 |
| 진행·성공 | 생각 세기 단추 선택과 좌우 화살표 이동 시 설정 저장소에는 기존 프로토콜 값(`"xhigh"` 등)이 그대로 저장되며 UI 라벨만 다국어로 표시됨 | `SettingsTab.test.tsx`, `i18n-user-facing.test.ts` R21-8 |
| 오류·키오스크 | 키오스크 읽기 전용 잠금 및 다른 모델 전환 시 기존 생각 세기 격리 동작 유지 | `SettingsTab.test.tsx` UT-SM-04 |
| 좁은 폭·키보드 | 390×844 세로·모바일 폭에서 설정 탭 막대가 우측 닫기 단추 여백(`margin-right: 44px`)을 지키면서 간격을 줄이고 줄바꿈(`flex-wrap: wrap`)을 허용해 마지막 `일반`/`General` 탭이 잘리지 않음 | `SettingsTab.test.tsx` R21-8 |

## UC-WEB-CHARCARD-STORAGE-COPY. 캐릭터 카드 화면에서 브라우저 저장 및 임시 보관 조건을 쉬운 말로 확인한다 (R21-6)

웹판에서 캐릭터 카드 화면을 연 사용자는 `IndexedDB` 같은 개발 용어 없이, 정상 보관 상태일 때 카드가 이 브라우저에 저장되며 브라우저 기록을 지우면 사라진다는 쉬운 안내를 상단에서 읽습니다. 저장소를 쓸 수 없는 임시 보관 상태에서는 상단에서 영구 저장 문구를 숨기고 만들기·파일 추가 단추 바로 아래에 새로 고침하거나 창을 닫으면 사라진다는 안내를 표시합니다.

### Test Coverage Map — UC-WEB-CHARCARD-STORAGE-COPY

| 상태 | 수용 기준 | 검증 |
|---|---|---|
| 기본·정상 저장 | `indexeddb` 및 `host` 보관함 모드에서 `이 브라우저에 저장돼요. 브라우저 기록을 지우면 사라져요.`(`Saved in this browser; clearing browsing data removes them.`) 표시, 임시 보관 경고 및 `IndexedDB` 미노출 | `CharCardApp.test.tsx` R21-6 |
| 진행·성공 | 파일 추가·직접 만들기 저장 중 안내와 완료 후 카드 목록·적용 동작 유지 | `CharCardApp.test.tsx` |
| 오류·임시 보관 | `memory` 모드에서 상단 브라우저 저장 문구가 빠지고 주황 상태 배너(`role="status"`)에 새로 고침하거나 창을 닫으면 사라진다는 안내만 표시하며 `IndexedDB` 미노출 | `CharCardApp.test.tsx` R11·R21-6 |
| 좁은 폭 | 1280×720 및 390×844에서 추가 세로 블록 없이 상단 설명 줄 수를 줄여 카드 그림과 조작 단추가 화면 안에 유지됨 | `CharCardApp.test.tsx` R21-6 |

## UC-WEB-LOGIN-PROMPT-THEME. 웹 로그인 안내 카드의 테마 적용

비로그인 방문자가 웹 셸의 로그인 버튼을 누르면 현재 셸 테마의 카드와 버튼으로 로그인 안내를 읽고, 로그인하거나 로컬 WebGPU로 계속하거나 닫을 수 있다.

| 상태 | 수용 기준 | 검증 |
|---|---|---|
| 기본·미표시 | 로그인 안내는 웹 셸의 로그인 진입 뒤에 열리고, 카드·문구·행동 버튼이 현재 테마를 따름 | `e2e/web-login-prompt-theme.spec.ts` |
| 진행·성공 | 현재 열린 카드가 앱의 밝은 테마와 어두운 테마 전환을 따름. 로그인 이동과 인증 뒤 닫힘, 로컬 계속 동작 확인 | `e2e/web-login-prompt-theme.spec.ts`, `e2e/web-mac-safari-chrome.spec.ts`, `web-stage1-features.test.tsx` |
| WebGPU 없음·닫기 | WebGPU가 없으면 로컬 계속 버튼이 숨고, 나중에 또는 바깥 클릭으로 닫을 수 있음 | `e2e/web-login-prompt-theme.spec.ts` |
| 좁은 폭·키보드 | 320px·390px·1280px에서 카드와 버튼이 보이고 Tab 순서대로 키보드로 접근할 수 있음 | `e2e/web-login-prompt-theme.spec.ts` |

## UC-WEB-MAC-SAFARI-CHROME. Safari(macOS·iPadOS·iOS) 방문자에게 Chrome 안내

정식 웹판의 macOS·iPadOS(데스크톱 UA 포함)·iOS Safari 방문자는 비로그인 첫 화면, 로그인 필수 화면 및 **로그인 후 메인 화면**에서 아바타 등 일부 기능 제한 안내, Chrome 공식 다운로드 링크, 이미 설치한 경우 현재 주소를 Chrome에서 여는 설명을 확인합니다. 사용자가 닫기(`×`) 버튼(`data-testid="mac-safari-notice-dismiss"`)을 누르면 `sessionStorage` 키 `"naia.safariNotice.dismissed"`에 `"1"`을 저장해 현재 탭 세션 동안 재노출을 막으며, 스토리지 예외 시에도 메모리 상태로 안전하게 닫힙니다. 강제 이동이나 로그인·클라우드·로컬 사용 차단은 없습니다. Safari GPU 호환성 수정은 범위 밖입니다.

### Test Coverage Map — UC-WEB-MAC-SAFARI-CHROME

| 상태 | 수용 기준 | 검증 |
|---|---|---|
| 기본·빈 세션 | `/app` macOS·iPadOS·iOS Safari 모의 정보에서 아바타 제한·Chrome 권장 안내·공식 HTTPS 링크·닫기 버튼이 표시됨; 전 로케일에 Mac 전용 구문구 미잔존 | `mac-safari-notice.test.tsx`, `mac-safari-notice-render.test.tsx`, `e2e/web-mac-safari-chrome.spec.ts` |
| 진행·성공 | 로그인 필수 화면 및 일반 로그인 모달의 기존 동작, **로그인 완료 후에도 안내 유지**, 닫기(`×`) 버튼 클릭 시 `sessionStorage` `"naia.safariNotice.dismissed"` 저장 및 세션 내 숨김 유지(예외 시 메모리 폴백) | `mac-safari-notice-render.test.tsx`, `e2e/web-mac-safari-chrome.spec.ts`, `web-auth.test.ts` |
| 오류·제외 | 로그인 오류 유지; Chrome·CriOS·Edge·EdgiOS·Firefox·FxiOS·Opera·Vivaldi·Brave·DuckDuckGo·SamsungBrowser·Whale·앱 내장 WebView·비-Apple 플랫폼·Tauri 데스크톱·키오스크 제외 | `mac-safari-notice.test.tsx`, `mac-safari-notice-render.test.tsx`, Playwright 모의 정보 |
| 좁은 폭·키보드 | 390×844 및 `reserveMenuSpace` 환경에서 안내 링크·닫기 버튼·로그인 단추가 우측 메뉴와 겹치지 않고 키보드 접근 가능 | `mac-safari-notice-render.test.tsx`, `e2e/web-mac-safari-chrome.spec.ts` |

검증은 Vitest 및 Chromium의 navigator 모의 정보를 사용합니다. 실제 Safari와 GPU 동작은 확인하지 않습니다.

## UC-MARKDOWN-TABLE-CONTRAST. Markdown 뷰어 테이블 테두리·헤더 대비 강화

다크 테마 및 프로젝터 환경에서 Markdown 미리보기(`.workspace-editor__preview`)의 표 테두리와 헤더가 배경에 묻히지 않도록 외곽선·셀 테두리(`rgba(255,255,255,0.18~0.24)`), 헤더 배경(`rgba(255,255,255,0.10)`)·하단 2px 구분선(`rgba(255,255,255,0.34)`), 짝수 행 배경·호버 강조를 적용하고 Mermaid 다이어그램 렌더링 회귀 없이 유지합니다.

### Test Coverage Map — UC-MARKDOWN-TABLE-CONTRAST

| 상태 | 수용 기준 | 검증 |
|---|---|---|
| 기본·고대비 표 | `.workspace-editor__preview`의 `table`/`th`/`td`/`tbody tr:nth-child(even)`/`tbody tr:hover`에 스펙 대비 스타일과 `display: table; width: 100%` 유지 | `packages/shell/src/apps/__tests__/markdown-preview.test.tsx` |
| 회귀 방지 | Mermaid 코드 블록 렌더링 동작 및 스타일 회귀 없음 | `packages/shell/src/components/__tests__/MarkdownCodeBlock.test.tsx`, `markdown-preview.test.tsx` |

#### 표적 Playwright 재현

`packages/shell`에서 다음처럼 별도 터미널 두 개로 웹 모드 Vite를 실행한다. 기존 의존성과 Chromium을 준비한 후 각 터미널에서 NAIA_WEB_AGENT_DIR와 NAIA_WEB_ADK_REPO를 검증에 사용할 로컬 에이전트와 ADK 저장소 경로로 내보낸다. Git 신뢰 설정은 각 시험 서버 프로세스에 적용된다.

```sh
GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=safe.directory GIT_CONFIG_VALUE_0="$NAIA_WEB_ADK_REPO" PLAYWRIGHT_PORT=26151 PLAYWRIGHT_HOST=127.0.0.1 VITE_NAIA_WEB_LLM=fake VITE_NAIA_WEB_LOGIN_REQUIRED=0 node_modules/.bin/vite --mode web --base /app/ --host 127.0.0.1 --strictPort
GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=safe.directory GIT_CONFIG_VALUE_0="$NAIA_WEB_ADK_REPO" PLAYWRIGHT_PORT=26153 PLAYWRIGHT_HOST=127.0.0.1 VITE_NAIA_WEB_LLM=fake VITE_NAIA_WEB_LOGIN_REQUIRED=1 node_modules/.bin/vite --mode web --base /app/ --host 127.0.0.1 --strictPort
```

서버가 준비되면 같은 디렉터리에서 실행한다. 기본 Playwright 실행에서는 web 전용 시험을 건너뛰며, 표적 실행은 baseURL의 HTTP 루프백 origin만 허용한다.

```sh
SAFARI_WEB_TEST=1 SAFARI_LOGIN_REQUIRED=0 PLAYWRIGHT_PORT=26151 PLAYWRIGHT_BASE_URL=http://localhost:26151 PLAYWRIGHT_REUSE_EXISTING_SERVER=1 node_modules/.bin/playwright test e2e/web-mac-safari-chrome.spec.ts
SAFARI_WEB_TEST=1 SAFARI_LOGIN_REQUIRED=1 PLAYWRIGHT_PORT=26153 PLAYWRIGHT_BASE_URL=http://127.0.0.1:26153 PLAYWRIGHT_REUSE_EXISTING_SERVER=1 node_modules/.bin/playwright test e2e/web-mac-safari-chrome.spec.ts
```
### UC-FIX-024-I1 — Windows 스토어 창과 설치 갱신

- 사용자가 앱스토어를 열면 `app-store` 창이 열리거나 기존 창에 포커스하고, 메인 창과 스토어 창이 응답해야 한다.
- 설치 또는 삭제 전에 설치 경로 안의 실행 중인 구성 요소가 종료되어 파일 잠금을 풀고, 경로 밖 프로세스와 사용자 작업 공간은 유지된다.
- 새 작업 공간은 지정된 기본 아바타와 배경, 음악을 제공한다. 이전 버전의 기본 배경과 기존 사용자 선택을 읽을 수 있다.
- 저장 배경이 없거나 빈 문자열·공백이면 강변 해돋이를 선택하고, 그 파일이 없으면 이전 기본 배경을 선택한다. 저장된 선택이 목록에 없으면 임의의 다른 배경으로 대체하지 않는다.
- 온보딩 초기 배경도 강변 해돋이, 이전 기본 배경 순으로 선택하고 둘 다 없으면 목록의 첫 배경을 선택한다.

P02: Rust 창 생성 명령 async 소스 회귀 시험은 확인되지 않아 별도 검증이 필요하다. `packages/shell/scripts/__tests__/platform-matrix.test.ts`는 설치·삭제 훅과 설치 경로 경계를 소스에서 검사한다. `packages/shell/src/lib/__tests__/background-selection.test.ts`는 미설정·빈 문자열·공백·정상 선택·목록에 없는 선택과 기본/대체 순서, 온보딩에서 이전 기본 배경이 뒤에 있는 경우 및 두 기본 배경이 없는 경우를 검증한다. `e2e-tauri/specs/app-store-window.spec.ts`: 실제 앱바 진입, 창 레이블·이동 주소·문서 준비·표시된 콘텐츠, 본 창 응답, 재진입 시 기존 창 포커스와 중복 부재, 닫기 후 응답을 검증한다. P04: Windows NSIS 실 설치·갱신·삭제와 WebView2 실제 창 열기·닫기, Playwright 기본·빈 목록·진행·성공·오류·좁은 폭 및 키보드/ARIA 확인. CI에서 실제 환경으로 검증 전까지 P04 진행 중.

## 0.2.5 직접 시험 순서

시험자는 대표님 또는 시험 담당자다. 같은 후보 커밋과 각 기기의 설치본을 확인하고 윈도우 그래픽 카드 2070, 윈도우 그래픽 카드 4060, 리눅스에서 각각 실행한다. 기기·운영체제·후보 커밋·앱 판·통과/실패/미실시·오류를 따로 적는다. 서버나 상품이 준비되지 않아 실행하지 못하면 미실시로 남긴다. 아래 T1~T11은 0.2.5 출시 계획 6-1절의 번호이고, 단위 시험(UT)·통합 시험(IT)·종단 시험(E2E) 01~07은 앱 통합 요구서 3판의 번호다. P02는 시험 대응표, P04는 실제 통합 확인이다. 인공지능 개발 도구 모음(ADK), 나이아 영상 아바타(NVA), 이동식 문서 형식(PDF)을 뜻한다.

**15분 핵심 — 기기 한 대당:**

1. UC-025-01: 저장된 자막 선택이 없는 새 사용자로 자막이 꺼져 있는지 보고 단추로 켰다가 끈다.
2. UC-025-02: 음악 막대에 초점을 두고 재생·멈춤과 오른쪽 이동을 누른다.
3. UC-NVA-CAMERA-GESTURE-1022: 아바타 조작을 펼쳐 확대·축소한다.
4. UC-025-03: 대시보드를 열어 이름과 화면을 확인한다.
5. UC-025-04: 작은 파일 하나를 내려받아 ADK의 `downloads`에서 확인한다.
6. UC-FIX-024-I1: 스토어를 한 번 열고 닫은 뒤 셸이 반응하는지 확인한다.
7. UC-025-07: 준비된 서명 슬라이드 앱 하나를 설치해 열고 닫는다. 준비되지 않으면 미실시로 적는다.

15분이 지나면 남은 동작은 미실시로 적는다. 이 짧은 확인만으로 전체 시험의 통과를 판정하지 않는다.

**전체:** 위 핵심 이후 UC-025-01~07과 UC-NVA-CAMERA-GESTURE-1022의 아래 절차를 끝까지 실행한다. UC-FIX-024-I1의 스토어 열기·닫기 10회, 배경 확인과 격리 윈도우의 갱신·삭제 시험을 수행한다. 슬라이드는 PDF 쪽 이동·발표 음성·녹화·재생까지 확인한다. 이어서 S-ADK-SOURCE → UC-025-09 → UC-025-10 → UC-025-11 → UC-025-12를 실행한다. 각 앱은 통합 계획의 지정 판과 서명된 개발 스토어 상품이 준비되면 시험한다.

**이번 판에서 뺀 것:** 교육 앱인 블랙잭 코딩 수업과 공공 인공지능 전환(AX) 강의.

### UC-025-01 — 자막과 좁은 화면

- 순서: 저장된 자막 선택이 없는 새 사용자로 자막이 있는 유튜브 영상을 재생하고 자막이 꺼져 있는지 확인한다. 음악 막대의 ‘자막’을 눌러 켠 뒤 셸을 다시 열어 켜진 상태를 확인한다. 자막을 끄고 셸을 다시 열어 꺼진 상태를 확인한다. 창 폭을 약 360픽셀로 줄이고 단추를 누른다.
- 보여야 할 것: 처음에는 자막이 꺼져 있고 켠 상태와 끈 상태가 각각 재시작 뒤에도 유지된다. 좁은 창에서도 단추를 보고 눌러 상태를 바꿀 수 있다. 영상에 자막이 없으면 자막 있는 영상으로 바꿔 확인한다.
- 실패: 자막 상태가 바뀌지 않거나 선택이 사라짐, 단추가 잘려 누를 수 없음. 요구 FR-025.1; 시험 T1. 자동 확인 대상: `BgmPlayer.test.tsx`, `e2e/nva-prebaked.spec.ts`.

### UC-025-02 — 음악 키보드 조작

- 순서: 음악을 재생하고 탭 키로 음악 조작 막대 자체에 초점을 둔다. 스페이스 또는 K로 멈추고 다시 재생한다. 좌우 화살표를 각각 누르고 오른쪽을 연속 세 번 누른다. 위아래 화살표와 N·P를 누른다. 채팅 입력칸에 K·N·P를 입력한다.
- 보여야 할 것: 좌우는 한 번에 5초, 연속 세 번은 합계 15초 이동한다. 위아래는 음량 5%씩, N·P는 다음·이전 곡으로 바뀐다. 입력칸에는 글자가 들어가고 음악은 단축키로 조작되지 않는다. 로컬 음악과 유튜브 각각 확인한다.
- 실패: 연속 이동이 한 번으로 뭉개지거나 초점 밖 입력이 음악을 움직임. 요구 FR-025.2; 시험 T2. 자동 확인 대상: `BgmPlayer.test.tsx`.

### UC-NVA-CAMERA-GESTURE-1022 — 0.2.5 직접 시험

- 순서: 아바타 조작 저장값이 없는 새 시험 프로필에서 NVA를 고르고 조작이 접혀 있는지 확인한다. 아바타 옆 ‘아바타 조작’ 톱니를 눌러 펼친다. +를 두 번, −를 한 번 누른 뒤 양쪽 끝까지 눌러 크기 범위를 확인하고 이동 단추를 끌고 초기화한다. 다시 확대하고 이동해 배치를 바꾼 뒤 톱니를 접었다 다시 펼치고 같은 프로필로 셸을 다시 열어 펼침과 배치가 복원되는지 확인한다. 일반 입체 아바타도 골라 회전·이동을 확인한다. 인공지능(AI) 단추와 음성 단추를 각각 켜고 끄며 그림을 확인한다.
- 보여야 할 것: 저장값이 없는 새 프로필에서는 조작이 접혀 있고 펼치면 NVA 확대·축소·이동·초기화가 보인다. +·−는 한 번에 0.1배, 범위는 0.5~3배이고 같은 프로필을 다시 열면 저장한 배치와 펼침 선택이 복원된다. 초기화하면 1배·이동 0이다. 일반 입체 아바타에는 회전도 보인다. 인공지능과 음성 그림은 각각 꺼지면 빗금이 생기고 켜지면 사라진다.
- 실패: 조작이 겹치거나 보이지 않음, 크기가 변하지 않음, 저장·초기화가 어긋남, 인공지능 또는 음성 상태 그림이 바뀌지 않거나 상태와 다름. 요구 FR-NVA-CAMERA.1, FR-025.3; 시험 T10. 자동 확인 대상: `AiControlBar.test.tsx`의 `shows accessible AI and TTS icons with an off slash`, `e2e/nva-prebaked.spec.ts`.

### UC-025-03 — 대시보드 이름

- 순서: 사용자가 앱 막대에서 대시보드를 열고 앱 목록·창 머리·관련 설정을 살펴본 뒤 프로젝트를 선택한다.
- 보여야 할 것: 앱 이름과 그림이 대시보드로 보이고 선택한 프로젝트의 기존 화면이 열린다. 프로젝트 자체를 가리키는 말은 그대로 쓸 수 있다.
- 실패: 앱 이름이 옛 ‘프로젝트’로 남거나 기존 프로젝트 화면을 열 수 없음. 요구 FR-025.4, FR-PROJECT-APP.1; 시험 T3. 자동 확인 대상: `ProjectsApp.test.tsx`.

### UC-025-04 — 내장 브라우저 내려받기

- 순서: 사용자가 유효한 ADK 폴더를 선택하고 셸 브라우저에서 작은 시험 파일을 두 번 내려받는다. 파일 관리자로 ADK의 `downloads`를 열어 두 파일과 내용을 확인한다.
- 보여야 할 것: 첫 파일과 이름에 `(1)`이 붙은 둘째 파일이 모두 있고 첫 파일 내용이 바뀌지 않는다. 리눅스에서도 정상 파일이 열린다.
- 실패: 파일이 빠지거나 기존 파일을 덮어쓰거나 정상 파일이 열리지 않음. 요구 FR-025.5; 시험 T4. 예외 자동 시험은 `browser_webview.rs`의 `confines_suggested_names_to_download_folder`, `rejects_invalid_adk_directory`, `rejects_downloads_symlink_outside_adk`(유닉스), `rejects_unconvertible_default_download_destination`(리눅스), `chooses_adk_download_folder_and_numbers_collisions`이다. 목적지 설정 실패나 ADK 밖 `downloads` 검사 실패 뒤 기본 위치로 대체하는 전체 연결은 자동 시험 없음, 남은 위험이다.

### S-ADK-SOURCE — 0.2.5 기본 자산 직접 시험

- 순서: 사용자가 새 작업 공간을 준비하고 처음 설정의 아바타·배경과 음악 목록을 연다. 기존 사용자 선택이 있는 작업 공간도 다시 연다.
- 보여야 할 것: 기본 목록은 입체 아바타 2개, NVA 3개, 배경 6개, 음악 3개다. 음악은 `Afternoon Whispers`와 라디오 영어·한국어 각 1곡이다. 화면의 음악 이름에는 파일 확장자가 붙지 않는다. 썸네일과 선택이 작동하고 기존에 추가한 자산도 선택할 수 있다. 실제 파일은 별도 ADK 배포본에서 확인한다.
- 실패: 기본 파일이나 미리보기가 빠지거나 기존 선택이 사라짐. 요구 FR-ADK-SRC.1, FR-025.6. 자동 확인 대상: `adk-assets-e2e.test.ts`.

### UC-025-05 — 한국어·영어 라디오 곡

- 순서: 사용자가 음악 목록에서 한국어 곡 `naia-radio-its-okay-to-turn-off-the-light-ko`와 영어 곡 `naia-radio-its-okay-to-turn-off-the-light-en`을 찾아 각각 처음부터 끝까지 듣는다.
- 보여야 할 것: 나이아 라디오 노래 한국어 한 곡과 영어 한 곡이 목록에 있고 각각 끝까지 재생된다. 기본 목록의 셋째 곡은 별도 배경 음악이다.
- 실패: 한국어 또는 영어 곡이 목록에 없거나 어느 한 곡이라도 끝까지 재생되지 않음. 요구 FR-025.6; 시험 T5.

### UC-FIX-024-I1 — 0.2.5 직접 시험

- 순서: 사용자가 앱 막대의 스토어를 열고 다시 눌러 기존 창을 앞으로 가져온다. 닫고 열기를 10회 반복하며 매번 본 창을 누른다. 별도 시험 작업 공간에서 선택 배경이 없을 때와 기본 배경 파일이 없을 때 처음 설정과 일반 화면을 연다. 저장된 기존 배경도 다시 선택해 연다.
- 보여야 할 것: 창은 하나이고 열기·닫기마다 두 창이 응답한다. 미설정이면 강변 해돋이, 없으면 이전 기본 배경을 사용한다. 처음 설정에서 둘 다 없으면 목록 첫 배경을 쓴다. 기존에 저장된 선택은 목록에 없어도 임의로 바꾸지 않는다.
- 실패: 하얀 창이나 멈춤, 기존 선택 덮어쓰기, 대체 순서 불일치. 요구 FR-FIX-024-I1; 시험 T6, T7. 자동 확인 대상: `background-selection.test.ts`, `e2e-tauri/specs/app-store-window.spec.ts`. 설치 경로 파일 잠금은 아래 격리 윈도우 절차로 확인한다.

**설치 경로 파일 잠금 직접 시험 (P04):** 격리된 윈도우 시험 환경에 기존 셸을 설치하고 설치 경로 밖에 시험용 ADK와 작업 공간을 둔다. 두 곳에 알아볼 수 있는 시험 파일을 남겨 내용을 기록한다. 작업 관리자에서 실행 파일 경로와 프로세스 식별자를 확인한다.

1. 설치 경로 안의 셸 실행 파일을 띄우고, 경로 밖에 있는 별도 시험 프로그램도 띄운다. 두 프로세스가 실행 중인지 확인한다.
2. 후보 설치본으로 갱신 설치한다. 설치가 끝나면 안쪽 프로세스 종료, 바깥 프로세스 생존, ADK와 작업 공간의 시험 파일 및 내용 보존을 확인한다.
3. 갱신된 설치 경로 안의 셸과 같은 경로 밖 시험 프로그램을 각각 다시 띄우고 실행 중인지 확인한다. 셸 삭제를 실행한다.
4. 삭제가 끝나면 안쪽 프로세스 종료, 바깥 프로세스 생존, ADK와 작업 공간의 시험 파일 및 내용 보존을 다시 확인한다. 갱신과 삭제의 결과를 따로 기록한다.

통과: 각 작업이 끝나고 안쪽 프로세스는 종료되며 바깥 프로세스와 ADK·작업 공간이 보존된다. 실패: 바깥 프로세스 종료, ADK 또는 작업 공간 손실, 안쪽 프로세스 잔존, 갱신이나 삭제 중단 중 하나라도 발생한다. 근거: `packages/shell/src-tauri/windows/installer-hooks.nsh:23`, `packages/shell/src-tauri/windows/installer-hooks.nsh:70`, `packages/shell/src-tauri/windows/stop-installed-processes.ps1:12-22`.

### UC-025-06 — 출시 소개 글

- 순서: 출시 담당자가 0.2.5 출시 소개 글을 열고 판번호, 대시보드·자막·키보드·아바타·내려받기·라디오 곡 설명을 실제 후보와 비교하고 제외한 교육 앱이 출시 대상으로 소개됐는지 확인한다.
- 보여야 할 것: 0.2.5와 실제 이름·동작·라디오 노래 한국어 한 곡과 영어 한 곡이 적혀 있다. 글에 나온 다른 출시 범위는 각 근거와 함께 확인한다.
- 실패: 후보와 다른 곡 수나 기능을 완료된 사실로 소개하거나 뺀 교육 앱인 블랙잭 코딩 수업·공공 인공지능 전환(AX) 강의를 출시 대상으로 소개함. 요구 FR-025.7; 시험 T11. 확인 자료: `releases/v0.2.5.yaml`.

### UC-025-07 — 나이아 슬라이드 0.1.2

- 순서: 사용자가 서명된 앱을 스토어에서 설치해 연다. 두 쪽 이상인 PDF를 열어 1쪽에서 2쪽으로 넘기고 발표 음성 시작·정지와 녹화 시작·종료를 누른 뒤 녹화 파일을 재생하고 앱을 닫는다.
- 보여야 할 것: 두 쪽과 쪽 번호가 차례로 나타나고 음성·녹화가 시작과 정지에 반응하며 닫은 뒤 셸이 움직인다.
- 실패: 설치·쪽 이동·음성·녹화가 실패하거나 닫은 뒤 멈춤. 요구 FR-SLIDE.1~4, FR-025.8; 시험 T8, UT-01, IT-01, E2E-01.

추적 관문 P02: `src/test/agent-bench-scenario-source.contract.test.ts`는 UC-025 새 접미 ID와 2~6단 표제의 벤치 계열 누락을 검사한다.

대화 벤치 P02: `src/test/agent-bench-scenario-source.contract.test.ts`는 아래 세 응답 판정 정의의 형식과 정답·오답을 검사한다. 실 모델 대화 및 실 앱 연결은 실행 대기이며 이 형식 시험은 모델 응답 증거가 아니다. 응답 판정 정의는 아직 벤치 실행부에 연결되지 않았다. 카드 순서·역할 설정·앱 질문 정답을 각각 확인하고 나머지 화면·낭독 경계는 별도로 확인한다.

### UC-025-09 — 카페루아 타로 0.1.4

- 순서: 윈도우 2070·4060과 리눅스 각각에서 사용자가 지정 판이 등록되면 설치해 열고 카드 세 장을 순서대로 펼친다. 카드 풀이를 확인하고 책 원문 한 문단을 듣고 다음 낭독을 중지한 뒤 닫는다.
- 보여야 할 것: 답에 나온 카드와 펼친 순서가 같고 미공개 카드는 나오지 않는다. 원문을 빠짐없이 읽으며 중지·닫기 뒤 소리가 멈춘다.
- 실패: 카드 지어냄·본문 건너뜀·낭독 지속. 요구 FR-025.10; 시험 UT-02, IT-02, E2E-02, E2E-05. 기준 후보에는 0.1.4 직접 낭독 수신이 없고 점검 당시 개발 스토어는 0.1.3이므로 통합·등록 전에는 미실시 또는 확인된 실패로 남긴다.

### UC-025-10 — 이음오피스 0.1.0

- 순서: 사용자가 소개 앱을 설치해 열고 내려받기 탭에서 주소 복사를 누른다. 빈 글자 칸에 붙여 넣고 나이아 연결 탭을 연 뒤 닫는다.
- 셸은 `clipboard.write` 권한을 받은 설치 앱의 iframe에만 `clipboard-write`를 위임한다. 사용자 활성화 요구 여부는 WebView 엔진 정책을 따르며 셸이 따로 강제하지 않는다. `clipboard-read`는 위임하지 않는다. 이음오피스 매니페스트의 권한 선언은 앱 저장소 몫이다.
- 보여야 할 것: 붙인 주소와 화면의 공식 주소가 같고 나이아 연결은 준비 중으로 표시된다.
- 실패: 주소가 다르거나 복사되지 않음, 연결이 완성된 것처럼 보임. 요구 FR-025.11; 시험 UT-03, IT-03, E2E-03.
- P02 상태: 기본·빈 목록·진행·성공·오류·좁은 폭과 탭/복사 안내는 앱 소유이며 실 앱 UI 확인 대기. 셸의 변경은 iframe 권한 위임으로 화면 구성·키보드/ARIA를 바꾸지 않는다. P04 실 WebView의 복사·붙여넣기와 시각·UX 확인은 대기한다. 실기 시험 목록(미실시): 권한 있는 앱에서 (a) 입력 없는 쓰기의 실제 결과와 (b) 누름 뒤 쓰기 및 붙여넣기를 확인하고, (c) 권한 없는 앱의 쓰기 거부와 (d) 읽기 거부를 각각 확인한다. 엔진·버전과 결과를 기록한다.

### UC-025-11 — 캐릭터 카드 0.1.0

- 순서: 윈도우 2070·4060과 리눅스 각각에서 지정 판이 등록되면 설치해 예시 카드 하나를 고르고 역할극을 시작해 질문한다. 슬라이드 앱으로 전환해 두 쪽 이상인 시험 자료를 열고 질문한 뒤 일반 대화로 전환해 다시 질문한다. 슬라이드 앱으로 돌아가 열린 자료가 남았는지 확인한다. 카드를 닫은 뒤에도 일반 대화에서 질문한다.
- 보여야 할 것: 역할극 답은 카드의 이름·설정과 맞는다. 슬라이드로 전환하면 카드 문맥이 슬라이드 문맥으로 바뀌고 일반 대화로 전환하면 앱 문맥이 해제된다. 카드 닫기 뒤 일반 대화에도 카드 역할이 남지 않는다. 앱을 전환한 뒤 슬라이드로 돌아가도 열었던 자료가 유지된다.
- 실패: 카드 설정이 전달되지 않음, 전환할 때 이전 앱 문맥이 남거나 새 문맥으로 바뀌지 않음, 일반 대화나 카드 닫기 뒤 카드 역할이 남음, 슬라이드 자료가 사라짐. 요구 FR-025.12; 시험 UT-04, IT-04, E2E-04, UT-06, IT-06, E2E-06. 카드 문맥 수신은 자동 시험으로 확인하며 상품 등록과 실기는 아직 대기 중이다.

### UC-025-12 — 기존 기능과 회귀 기록

- 순서: 윈도우 2070·4060과 리눅스 각각에서 사용자가 채팅을 보내고 음성을 듣고 아바타·설정을 바꾼다. 슬라이드를 열고 닫는다. 시험 담당자는 같은 후보의 회귀 묶음을 실행해 기기별 결과를 기록한다. 네 앱이 준비되면 각 설치 목록의 앱 이름·판과 서명 확인도 대조한다. 공용 연결이 준비되면 서명된 시험 앱에서 질문 한 번과 언어 전환을 하고 타로 낭독을 취소한다.
- 보여야 할 것: 기존 동작이 직전 공개판과 같고 새 오류가 없다. 회귀 기록에 실패와 원인이 남으며 네 앱의 설치·핵심 동작이 같은 후보에서 확인된다. 시험 앱의 질문에 응답하고 언어 전환이 전달되며 낭독 취소가 작동한다.
- 실패: 기존 기능 회귀, 공용 연결의 질문·언어·취소 실패, 다른 후보의 결과를 가져옴, 실패나 미실시를 통과로 기록함. 요구 FR-025.13, FR-APP-STORE-UPDATE.1; 시험 T8, T9, UT-05, IT-05, E2E-05, UT-07, IT-07, E2E-07. 이 문서의 시험은 실행 전 계획이다.
### UC-INSTALLED-APP-HOST: 설치 앱 공용 연결과 설치 정보

설치 앱 사용자는 선언된 권한에 따라 셸의 선택 모델로 질문하고 응답 또는 종료 사유를 받으며, 셸 음성으로 문장을 읽거나 취소하고 결과를 받는다. 앱은 셸 언어를 초기 로드와 변경 시 전달받는다. 스토어 설치 대화상자는 현재 언어의 이름·설명과 썸네일을 보여주며 설치 후에도 매니페스트 정보가 보존된다. 다른 앱이나 권한 없는 프레임은 요청·응답을 가로챌 수 없다. Slides 기존 연결은 유지한다.

P02 테스트 매핑: bridge Vitest는 정상 응답, 스트리밍 취소, 음성 모드, 모델 미설정, 비로그인 등 조기 종료, 권한 거부, 앱·요청 분리, 낭독 완료·취소·실패, 초기·변경 언어를 검증한다. 설치 대화상자 Vitest와 Playwright는 다국어·썸네일 및 기본, 빈 정보, 진행, 성공, 오류·재시도, 좁은 폭의 정보 위계·키보드/ARIA를 검증한다. Rust 매니페스트 테스트 및 native Tauri e2e는 설치 정보 보존을 확인한다. 기존 Slides Vitest와 UI 시험은 회귀를 확인한다.

Test Coverage Map (P02)

| UC 상태·행동 | Vitest·Rust 파일/그룹 | 실 UI·Tauri e2e |
|---|---|---|
| UC-INSTALLED-APP-HOST | `packages/shell/src/apps/__tests__/installed-app-host-bridge.test.ts`: 권한·출처·질의·낭독·언어 브리지 계약; `packages/shell/src/components/__tests__/AppInstallDialog.test.tsx`: 상품 정보와 설치 상태; `packages/shell/src-tauri/src/app.rs`: 매니페스트 메타데이터 왕복 | `packages/shell/e2e/467-slide-presenter.spec.ts`: 설치 앱 UI 브리지·Slides 회귀; `packages/shell/e2e-tauri/specs/100-installed-app-metadata.spec.ts`: 네이티브 매니페스트 정보 |
| 앱 질문·낭독 요청의 권한/출처, 정상·조기 종료·취소, 앱/요청 ID 분리, 언어 초기화·변경 | `packages/shell/src/apps/__tests__/installed-app-host-bridge.test.ts`: `installed app host bridge`; `packages/shell/src/components/__tests__/ChatArea.installed-app.test.tsx`: installed app question/speech cases, 실시간 음성 모델에서 질문 거절 오류의 한국어·영어 문구 | `packages/shell/e2e/467-slide-presenter.spec.ts`: installed app bridge and Slides regression |
| 설치 화면 다국어 이름·설명·썸네일, 빈 정보, 설치 진행/성공/오류 복구, 좁은 폭·ARIA | `packages/shell/src/components/__tests__/AppInstallDialog.test.tsx`: store metadata/install states; `packages/shell/src/lib/__tests__/app-store-client.test.ts`: localized product metadata; `packages/shell/src-tauri/src/app.rs`: manifest metadata roundtrip | `packages/shell/e2e-tauri/specs/100-installed-app-metadata.spec.ts`: native manifest metadata; `packages/shell/e2e/467-slide-presenter.spec.ts`: UI install flow |

P04 증거: Shell Vitest 전체 2,558 통과 / 0 실패 / 21 제외, 관련 집중 시험 122 통과 및 다중 문장 ChatArea 84 통과. Playwright 설치 흐름 2 통과(기본·빈 정보·오류 후 재시도·진행·성공·360px·키보드/ARIA), 실 Tauri 매니페스트 IPC 1 통과, Rust 매니페스트 왕복 1 통과. 스크린샷에서 정보 위계와 좁은 폭 배치를 확인했다. 음성 장치·실 모델 계정은 모의했다.

검수 1차 P01/P02: 앱의 중복 요청은 즉시 오류를 받고 기존 요청은 정산된다. 앱 질문에는 이전 대화가 전달되지 않고 앱 이름이 채팅에 표시된다. 권한이 알려진 스토어 상품은 설치 전 사람이 읽는 권한 목록을 표시하며 정보가 없으면 목록을 생략한다. 기본·빈 권한 목록·설치 진행·성공·오류 및 재시도·좁은 폭을 설치 Playwright와 컴포넌트 시험으로 확인하고, iframe 권한 거부·중복 ID·기록 격리·악성 썸네일은 Vitest, 매니페스트 썸네일은 Rust 및 native IPC로 확인한다.

검수 1차 P04: 최종 Shell Vitest 2,565 통과/0 실패/21 제외, Playwright 2 통과(권한 목록·오류 복구·진행·성공·360px 및 포커스), 실제 Tauri 매니페스트 IPC 1 통과, Rust 썸네일 필터와 매니페스트 왕복 각 1 통과. 좁은 폭 스크린샷에서 정보 위계와 목록 간격을 확인했다. 실 모델 계정·음성 장치는 모의했다. 복원 원본에는 앱 표시가 없어 복원 뒤 앱 턴이 후속 기록에 들어갈 수 있다.

## UC-UI-FONT-SCALE-20261105 — 설정에서 앱 전체 글자 크기를 바꾼다

사용자(방송 진행자·발표자·눈이 불편한 사용자)는 설정 › 일반 탭의 **글자 크기**에서 작게/보통/크게/아주 크게 중 하나를 고른다. 고른 즉시 채팅·메뉴·설정·자막·방송/아바타 화면 오버레이 글자가 함께 커지거나 작아지고, 앱을 다시 켜도 같은 크기로 시작한다. 글자만 커지며 창 배치·아바타 캔버스 크기는 그대로다. 이유: 라이브 방송과 투자자용 화면 캡처에서 글자가 작아 읽기 어렵다는 제품 요청(2026-11-04 실기 관찰 포함).

| 상태 | 사용자 기대 |
|---|---|
| 기본 | 저장값이 없으면 `보통`(배율 1.0)이 선택되어 있고 화면은 이전과 같다. |
| 빈 목록 | 해당 없음 — 선택지는 항상 네 개다. 저장값이 알 수 없는 값이면 `보통`으로 보인다. |
| 진행 | 선택 단추를 누르거나 방향키로 옮기면 저장 단추 없이 즉시 적용된다. |
| 성공 | `<html>`의 `--ui-font-scale`이 0.9/1.0/1.25/1.5로 바뀌고 `naia-config`·`ui-config.json`에 `uiFontScale`이 남아 다음 실행 시작 화면에도 적용된다. |
| 오류 | 저장이 늦거나 실패해도 현재 창의 글자 크기는 바뀐 채 유지된다(설정 저장 경로는 테마와 같다). 알 수 없는 저장값은 `보통`으로 되돌린다. |
| 좁은 폭 | `아주 크게`에서도 상단 앱 막대의 앱 단추(🖥️🌐📁)는 음악 막대에 가려지지 않고(음악 막대가 줄어든다), 설정 탭 줄(프로파일…일반)은 잘리지 않고 줄바꿈한다. BGM 앱 패널(`.bgm-yt-app`)은 어느 배율·창 폭에서도 화면 안에 열린다. |

Test Coverage Map (P02)

| UC | 상태·행동 | Vitest 파일·그룹 | 실 UI Playwright |
|---|---|---|---|
| UC-UI-FONT-SCALE-20261105 | 기본값·알 수 없는 값 정규화, 배율 표, `--ui-font-scale` 적용, 스타일시트 글자 크기 배율 계약 | `packages/shell/src/lib/__tests__/ui-font-scale.test.ts` | `packages/shell/e2e/ui-font-scale.spec.ts` — 아주 크게 시작·변경 즉시 적용 |
| UC-UI-FONT-SCALE-20261105 | 설정 › 일반 라디오 그룹·키보드 이동·즉시 저장(`naia-config`) | `packages/shell/src/components/__tests__/SettingsTab.test.tsx` — UI font scale (UC-UI-FONT-SCALE-20261105) | `packages/shell/e2e/ui-font-scale.spec.ts` — 작게 선택 후 저장값·CSS 변수 |
| UC-UI-FONT-SCALE-20261105 | `ui-config.json` 왕복·agent config 제외 | `packages/shell/src/lib/__tests__/adk-store.test.ts` — writes ALL UI settings | — |
| UC-UI-FONT-SCALE-20261105 | BGM 앱 패널 위치가 화면 안(가장 큰 배율·좁은 창), 상단 막대·설정 탭 줄 겹침 없음 | `packages/shell/src/lib/__tests__/bgm-app-position.test.ts` | `packages/shell/e2e/ui-font-scale.spec.ts` — 1280/1920 폭 아주 크게 배치 |

### UC-MACOS-NVA-AND-QUALITY-20261116 — macOS (`WKWebView`) 데스크톱 NVA 투명 재생 복구 및 품질 4건 수리

macOS 데스크톱(Apple Silicon 및 Intel Mac `WKWebView`) 사용자는 앱을 실행해 NVA 비디오 아바타를 투명 배경으로 보고, 마이크 권한 안내를 거쳐 음성 입력을 쓰며, 선명한 시스템 한글 글꼴로 대화를 읽고, `Cmd+Q`로 종료했을 때 백그라운드 `node` 사이드카 프로세스가 남지 않는다. 또한 Linux 전용 PipeWire 방송·슬라이드 녹화 경로와 개발용 자리표시 `ffmpeg` 실행이 macOS에서 안전하게 차단된다.

| 상태 | 사용자 기대 |
|---|---|
| 기본 | 데스크톱 `VideoAvatarCanvas`에서도 `stacked_alpha` H.264 MP4 경로와 `blob:` URL `dataset.naiaStackedAlpha` 플래그가 활성화되고, 한글 글꼴은 `Pretendard`·`Apple SD Gothic Neo`가 구형 나눔고딕이나 일본어/중국어 한자 폰트보다 먼저 선택된다. |
| 빈 목록 | NVA 매니페스트에 `stacked_alpha` 매핑이 아직 없는 구형 ADK 번들에서도 macOS `WKWebView`(VP9+Alpha 미지원 환경)에서는 동반 `.stacked.mp4`·번들 `/nva/<bundle>/*.stacked.mp4`·크로마키 `.mp4` 후보를 우선 탐색한다. |
| 진행 | 클립 후보를 순서대로 디코드·재생 시도하는 동안 로딩 안내(`avatar.videoLoading`)를 표시한다. |
| 성공 | H.264 `stacked_alpha`(상단 색상·하단 알파) 또는 크로마키 클립이 WebGL로 투명 합성되어 재생되고, macOS 번들 `Info.plist`(`NSMicrophoneUsageDescription`) 및 `entitlements.app.plist`(`com.apple.security.device.audio-input`)가 포함되며, `Cmd+Q`(`RunEvent::ExitRequested`/`RunEvent::Exit`) 시 모든 소유 사이드카가 1회 정리된다. |
| 오류 | 모든 후보 클립 디코드가 실패하면 검은 화면으로 방치하지 않고 `onPlaybackFailure`를 통해 오류 안내(`avatar.videoFailed`)와 `nvaLoadError` 상태를 기록한다. macOS에서 PipeWire 방송이나 자리표시 `ffmpeg` 실행 요청 시 명확한 안내 오류를 즉시 반환한다. |
| 좁은 폭 | 아바타 캔버스 비율 유지(`containRect`) 및 Retina DPR 상한(`1.5`)이 창 크기와 무관하게 동일하게 동작한다. |

Test Coverage Map (P02)

| UC | 상태·행동 | 단위·계약 시험 | 네이티브·빌드 시험 |
|---|---|---|---|
| UC-MACOS-NVA-AND-QUALITY-20261116 | 데스크톱 `stacked_alpha` 라우팅 해제, `blob:` URL `dataset.naiaStackedAlpha` 보존, WebKit `.stacked.mp4`/`.mp4` 자동 폴백 및 디코드 실패 감지 | `packages/shell/src/lib/avatar/__tests__/macos-nva-fallback.test.ts`, `packages/shell/src/components/__tests__/VideoAvatarCanvas.test.tsx` | `packages/shell/vite.config.ts` (`desktopPublicAssetsPlugin` NVA 매니페스트/폴백 보존 검증) |
| UC-MACOS-NVA-AND-QUALITY-20261116 | macOS `Info.plist`(`NSMicrophoneUsageDescription`) 및 최소 권한 `entitlements.app.plist`(`audio-input`) 번들 연결, 한글 폰트 스택(`Apple SD Gothic Neo` 우선), Retina DPR 상한(`1.5`) | `packages/shell/scripts/__tests__/platform-matrix.test.ts`, `packages/shell/src/lib/avatar/__tests__/macos-nva-fallback.test.ts` | `packages/shell/src-tauri/tauri.conf.json` |
| UC-MACOS-NVA-AND-QUALITY-20261116 | `Cmd+Q`(`RunEvent::ExitRequested`/`RunEvent::Exit`) 사이드카 일괄 종료 멱등 보장, macOS Linux PipeWire 실행 차단 및 30바이트 자리표시 `ffmpeg` 방어 | `packages/shell/src-tauri/src/broadcast.rs`, `packages/shell/src-tauri/src/lib.rs` | `cargo check` / `cargo test --lib` |

### Test Coverage Map — UC 추적 색인 (게이트 판독용, 2026-11-24)

각 UC 절의 상세 표가 증거 본문이고, 이 표는 게이트가 읽는 색인이다. 행의 파일은 모두 저장소에 실재한다.

| UC | 확인 내용 | 시험 |
|---|---|---|
| UC-KIOSK-KNOWLEDGE-S1 | 시연 질문 지식 검색 근거 답변 | `knowledge.test.ts`, `e2e/kiosk-knowledge.spec.ts` |
| UC-KIOSK-MEMORY-S2 | 시연 격리 시드 복원 단위 시험 | `kiosk-demo.test.ts` |
| UC-WEB-A-R1 | 두뇌 공급자 목록 브라우저 가능 항목만 | `registry-web-providers.test.ts`, `e2e/web-gpu-a-ui.spec.ts`, `SettingsTab.test.tsx` |
| UC-WEB-A-R11 | 카드 저장 유지 격리 앱 낭독 | `e2e/web-charcard-r11.spec.ts`, `installed-app-host-bridge.test.ts`, `card-store.test.ts` |
| UC-WEB-A-R12 | 캐릭터로 대화 시작 첫 인사 | `charcard-chat-start.test.ts`, `ChatArea.test.tsx`, `e2e/web-gpu-a-ui.spec.ts` |
| UC-WEB-A-R2 | 대화창 상태줄 가림 없음 세 폭 | `e2e/web-chat-visibility.spec.ts` |
| UC-WEB-A-R28 | 대화창 상태줄 가림 없음 세 폭 | `e2e/web-chat-visibility.spec.ts` |
| UC-WEB-A-R5 | 설치 앱 제목 막대 닫기 단추 가림 없음 | `e2e/web-gpu-a-ui.spec.ts`, `app-close-lifecycle.test.tsx` |
| UC-WEB-A-R6 | 앱 아이콘 데스크톱 동일 자산 | `app-store-adapter-package-icon.test.ts`, `e2e/web-gpu-a-ui.spec.ts` |
| UC-WEB-A-R8 | 상단 막대 음악 플레이어 오른쪽 설정 | `AppBar.test.tsx`, `e2e/web-gpu-a-ui.spec.ts` |
| UC-WEB-APP-CATALOG | 상점 진입 설치 권한 오류 | `e2e/web-app-store-catalog.spec.ts`, `app-catalog.test.ts`, `app-store-adapter.test.ts` |
| UC-WEB-APP-TOOLS-20261114 | 시각 날씨 메모 AX 동일 도구 | `web-worker/__tests__/web-app-tools.test.ts` |
| UC-WEB-AVATAR-CLIP | 첫 화면 대기 아바타 재생 | `prebaked-renderer.test.ts`, `VideoAvatarCanvas.test.tsx` |
| UC-WEB-BGM-CATALOG-TRUTH | 목록 곡 실제 재생 일치 | `e2e/web-bgm-r7.spec.ts`, `src/lib/__tests__/bgm-skill.test.ts`, `BgmPlayer.test.tsx` |
| UC-WEB-BGM-LOCAL-IMPORT | 로컬 탭 파일 올리기 | `e2e/web-bgm-r10.spec.ts`, `src/lib/web-runtime/__tests__/web-bgm-music.test.ts` |
| UC-WEB-BGM-NOWPLAYING | 재생 중 카드 가림 없음 | `BgmPlayer.test.tsx`, `e2e/web-bgm-nowplaying-r36.spec.ts` |
| UC-WEB-BGM-TOPBAR-PLAY | 상단 바 유튜브 재생 | `e2e/web-bgm-r31.spec.ts`, `bgm-embed.test.ts` |
| UC-WEB-BOOT-RUNTIME-SEPARATION | 깨끗한 웹 부팅 네이티브 복원 실패 | `packages/shell/e2e/web-runtime-boot.spec.ts`, `packages/shell/e2e/adk-home-isolation.spec.ts` |
| UC-WEB-CHARCARD | 카드 목록 만들기 파일 추가 | `e2e/web-charcard-r40.spec.ts`, `CharCardApp.test.tsx` |
| UC-WEB-CHARCARD-STORAGE-COPY | 저장 임시보관 쉬운 말 | `CharCardApp.test.tsx` |
| UC-WEB-CHAT-MODEL-ERROR | 기기 대화 차단 이어가기 | `e2e/web-chat-model-error-r44.spec.ts`, `WebModelStatusBar.test.tsx`, `agent-bridge.test.ts` |
| UC-WEB-CHAT-MODEL-SUMMARY | 기기 모델 상태 짧게 보기 | `WebModelStatusBar.test.tsx`, `SettingsTab.test.tsx`, `ChatArea.test.tsx` |
| UC-WEB-CHAT-START | 첫 메시지 보내기 소개 단추 | `ChatArea.test.tsx`, `i18n-user-facing.test.ts`, `NvaGestureActions.test.tsx` |
| UC-WEB-CREDIT-CONTEXT | 무료 크레딧 차감 확인 | `web-stage1-features.test.tsx`, `ChatArea.test.tsx`, `credits.test.ts` |
| UC-WEB-CREDIT-FORMAT | 잔액 요금 짧게 읽기 | `credits.test.ts`, `WebCreditChip.test.tsx`, `e2e/web-credits-r42.spec.ts`, `e2e/web-credit-chip-usage.spec.ts` |
| UC-WEB-HOME-1219 | 대화와 고정 앱, 앱 열기와 복귀, 모바일·테마, 첫 화면 무차단·도움말 빠른 시작·모바일 앱 실행기 | `WebHome.test.tsx`: 홈 타일 열기·서랍·고정·초점·추적 id·제외 앱, `web-home-pins.test.ts`: 기본 고정·제외·저장, `AppMainContent.web-home-no-block.test.tsx`: 첫 실행 무차단·44px·겹침, `WebStarterCards.wave2.test.tsx`: 스타터 동작·영속 |
| UC-WEB-HOSTED-APPS | 내장 미니앱 4개 실행 | `e2e/web-hosted-apps-r35.spec.ts`, `e2e/web-app-store-catalog.spec.ts`, `scripts/__tests__/web-hosted-apps.test.ts` |
| UC-WEB-KIOSK-ADK-LOCAL | 시연판 투명성 내 PC 답변 | `kiosk-demo.test.ts`, `web-workspace-path.test.tsx`, `ChatArea.test.tsx` |
| UC-WEB-KIOSK-APP-STORE | 시연판 앱스토어 안내 개폐 | `AppMainContent.kiosk-store.test.tsx` |
| UC-WEB-KIOSK-FIX | 적대 검수 수정 묶음 | `kiosk-demo.test.ts`, `SettingsTab.test.tsx`, `ChatArea.test.tsx` |
| UC-WEB-KIOSK-FIX7B | 6판 실주소 지적 나머지 | `AiControlBar.test.tsx`, `AppMainContent.test.tsx`, `kiosk-demo.test.ts` |
| UC-WEB-KIOSK-FIX7C | 아바타 매팅 구멍 고화질 버퍼 | `VideoAvatarCanvas.test.tsx`, `prebaked-renderer.test.ts`, `nva-stacked-alpha.test.ts` |
| UC-WEB-KIOSK-FIX7D | 탐색기 배치 유튜브 재생 | `AppMainContent.test.tsx`, `AppBar.test.tsx`, `App.test.tsx` |
| UC-WEB-KIOSK-FIX7F | 지나 외형 단추 겹침 수정 | `prebaked-renderer.test.ts`, `ChatArea.test.tsx` |
| UC-WEB-KIOSK-FIX7G | GPU 매팅 골든 반례 시험 | `prebaked-renderer.test.ts`, `nva-stacked-alpha.test.ts`, `e2e/kiosk-demo.spec.ts` |
| UC-WEB-KIOSK-FIX7J | 알파 재생 셰이더 유한 전파 | `nva-stacked-alpha.test.ts`, `prebaked-renderer.test.ts`, `VideoAvatarCanvas.test.tsx` |
| UC-WEB-KIOSK-MOBILE-FIX | 세로 화면 멈춤 문구 잔액 가드 | `ChatArea.test.tsx`, `KioskDemoGate.test.tsx`, `kiosk-demo.test.ts` |
| UC-WEB-KIOSK-PW | 숫자 4자리 비밀번호 입장 | `KioskDemoGate.test.tsx`, `passcode.test.ts` |
| UC-WEB-KIOSK-R12 | 데스크톱 사이트 세로 대화 설정 탭 | `AppMainContent.test.tsx`, `web-assets.test.ts` |
| UC-WEB-KIOSK-R13-KL | 시연 지식 질문 화면 발표 | `knowledge.test.ts`, `web-app-tools.test.ts`, `ChatArea.test.tsx` |
| UC-WEB-KIOSK-R3 | 3판 대표 지적 수정 | `ToolActivity.test.tsx`, `SettingsTab.test.tsx`, `kiosk-demo.test.ts` |
| UC-WEB-KIOSK-S3 | 로그인 없이 대화 시작 | `e2e/kiosk-demo.spec.ts`, `entry.test.ts` |
| UC-WEB-KIOSK-S4 | 실사 아바타 전환 대화창 확장 | `kiosk-demo.test.ts`, `kiosk-demo.spec.ts` |
| UC-WEB-KIOSK-S5 | 게이트웨이 음성 브라우저 폴백 | `kiosk-demo.test.ts`, `config-seed.test.ts`, `ChatArea.test.tsx` |
| UC-WEB-KIOSK-S6 | 발표해줘 슬라이드 장별 설명 | `slides.test.ts`, `command-table.test.ts`, `router.test.ts` |
| UC-WEB-KIOSK-STUDIO-NVA | 스튜디오 정본 묶음 교체 | `SettingsTab.test.tsx`, `VideoAvatarCanvas.test.tsx`, `kiosk-demo.spec.ts` |
| UC-MARKDOWN-TABLE-CONTRAST | Markdown 뷰어 테이블 대비 강화 | `markdown-preview.test.tsx`, `MarkdownCodeBlock.test.tsx` |
| UC-WEB-MAC-SAFARI-CHROME | Safari(macOS·iPadOS·iOS) 방문자 Chrome 안내·로그인 후 유지·닫기 | `mac-safari-notice.test.tsx`, `mac-safari-notice-render.test.tsx`, `e2e/web-mac-safari-chrome.spec.ts`, `web-auth.test.ts` |
| UC-WEB-MAIN-MODEL-AUTH | 모델 적용 대화 이어가기 | `e2e/web-main-model-r45.spec.ts`, `SettingsTab.test.tsx` |
| UC-WEB-MAIN-MODEL-LIVE | 메인 모델 즉시 전환 | `e2e/web-main-model-r33.spec.ts`, `web-worker/__tests__/openai-compat-provider.test.ts` |
| UC-WEB-REF-AUDIO-UPLOAD | 내 목소리 올리기 | `SettingsTab.webRefAudio.test.tsx`, `SettingsTab.web-polish.test.tsx`, `e2e/web-ref-audio-r13.spec.ts`, `src/lib/voice/__tests__/ref-audio-api-web-r13.test.ts`, `RefAudioSection.test.tsx` |
| UC-WEB-SETTINGS-FILES | 설정 파일 목록 보기 | `web-settings-catalog.test.ts`, `e2e/web-settings-files-r32.spec.ts` |
| UC-WEB-SETTINGS-MUSIC | 올린 음악 목록 보기 | `e2e/web-settings-files-r32.spec.ts`, `web-bgm-music.test.ts`, `web-workspace-path.test.tsx` |
| UC-WEB-SETTINGS-TABS-THINKING | 좁은 화면 탭 생각 세기 | `SettingsTab.test.tsx`, `i18n-user-facing.test.ts` |
| UC-WEB-SLIDES-PPTX | 브라우저 PPTX 열기 그림 PDF | `e2e/web-slides-pptx.spec.ts`, `slides-pptx.test.ts` |
| UC-WEB-STUDIO-VOICE-APPLY | 적용 시 캐릭터 목소리 변경 | `src/lib/web-runtime/__tests__/web-studio-voice.test.ts`, `web-studio-voice.test.ts` |
| UC-WEB-USAGE-COST | 대화 비용 차감 확인 | `web-worker/__tests__/agent-worker-usage.test.ts`, `web-worker/__tests__/openai-compat-provider.test.ts` |
| UC-WEB-VISUAL-AGENT-SLUG | 공유 주소 이름 공개 주소 | `e2e/web-visual-agent-slug-r39.spec.ts`, `visual-agent-slug.test.ts`, `web-sw-version.test.ts` |
| UC-WEB-VOICE-LANG-GROUP | 언어별 목소리 묶음 | `e2e/web-voice-r25v.spec.ts`, `src/lib/tts/__tests__/registry.test.ts` |
| UC-WEB-VOICE-MIC-ERROR | 음성 대화 마이크 오류 안내 | `e2e/web-voice-r26.spec.ts`, `src/lib/stt/__tests__/web-speech-stt.test.ts`, `ChatArea.test.tsx` |
| UC-WEB-VRM-HUB | 아바타 선택 VRoid Hub 연결 | `SettingsTab.test.tsx`, `e2e/web-vroid-hub-r41.spec.ts` |
| UC-WEB-VRM-LIP-SYNC | 말하는 아바타 입 움직임 | `e2e/web-vrm-lip-sync-r43.spec.ts`, `lip-sync.test.ts` |
| UC-WEB-WORKSPACE-IMPORT | 작업 파일 아바타 가져오기 | `web-workspace-path.test.tsx`, `web-settings-catalog.test.ts`, `web-nva-archive.test.ts` |
| UC-WEBGPU-MODEL-DEFAULTS-20261124 | 첫 로그인·온보딩·클라우드 전환의 Luna high/low, 카탈로그 폴백, 기존 선택과 키오스크 보존, 명시 max 전송 | `web-auth.test.ts`, `OnboardingWizard.test.tsx` IT-SM-05, `ChatArea.web.test.tsx` R21-2, `small-model.test.ts`, `openai-compat-provider.test.ts` |

## UC-AX-HANGUL — 개인 작업 공간의 한글 원본과 제출본

수강생이 AX 대시보드의 문서 탭에서 HWP5 원본을 선택한다. 새로고침 후 문서를 다시 열어 본문과 붙임 표를 읽고 같은 원본 바이트를 다운로드할 수 있다. 나이아가 읽은 자료를 별도 Markdown으로 정리하면 수강생이 편집해 저장한다. 승인 Markdown을 다시 연 뒤 나이아에 제출 HWPX 생성을 요청하고 웹에서 받은 제출본을 다시 연다.

| P02 상태 | 확인 방법 |
| --- | --- |
| 문서 선택, 읽기 전용 원본, 읽기 실패, 빠른 파일 전환 | `ax-dashboard.test.tsx`와 `ax-hangul-documents.spec.ts`에서 문서 경계와 재선택을 확인한다. |
| 모델 도구 노출과 오류, 입력 파일 보존과 중복 제출명, 날짜·합계·표의 각 열 반영 | `model-facing-tools.contract.test.ts`, `ax-hwp.test.ts`, `ax-hangul-documents.spec.ts`에서 확인한다. |
| 새로고침 후 승인 Markdown, 다운로드한 HWPX 재열기 | `ax-hangul-documents.spec.ts`에서 실제 브라우저 OPFS, 파일 선택기 입력, 다운로드 지문 및 제출본의 표를 확인한다. |

승인 Markdown을 저장하는 동안에도 수강생은 계속 편집하거나 다른 문서로 옮길 수 있다. 각 문서를 다시 열면 미저장 편집을 이어서 볼 수 있다. 다운로드와 웹 변환은 버튼을 누른 시점의 본문을 먼저 저장한다.

| P02 상태 | 확인 방법 |
| --- | --- |
| 기본·빈 검색 결과 | `ax-dashboard.test.tsx`에서 편집기와 문서 목록의 상태를 확인한다. |
| 저장 진행·성공·문서 재선택 | `ax-dashboard.test.tsx`와 `ax-hangul-documents.spec.ts`에서 쓰기를 지연시키고 저장 표시, 편집기 본문, 실제 OPFS 내용을 대조한다. |
| 다운로드·HTML 미리보기 | `ax-hangul-documents.spec.ts`에서 다운로드 바이트와 샌드박스 미리보기 내용을 확인한다. |
| 쓰기 오류·재시도 | `ax-dashboard.test.tsx`에서 쓰기 실패 후 미저장 상태와 재저장을 확인한다. |
| 좁은 폭·키보드 | `ax-hangul-documents.spec.ts`에서 편집기와 저장 버튼 배치, 키보드 저장을 확인한다. |

## 12월 19일 오전 화면 대조

### UC-WEB-COMPANION-1219

메시지를 작성하다가 더보기를 열어 대화창 크기를 바꾸고 원래 크기로 돌린다. 설정에서 아바타를 숨기고, 같은 위치에서 다시 보이게 한다. 구도를 바꾸고 초기화한다. 말하기를 켜거나 끈 뒤 다시 돌아와도 초안은 남아야 한다. 기기와 제공자에 따른 기존 제한, 키오스크와 설치판의 전용 기능을 보존한다.

영상 아바타에는 이동과 크기 조절을 제공한다. 회전은 3D 아바타에서만 보인다. 키오스크에서는 기존 아바타 조작 창을 열 수 있다.

### UC-WEB-SETTINGS-REDESIGN-1219

설정에서 분류를 바꾸고 현재 위치를 확인한다. 아바타에서 영상 인물 파일을 관리하고 캐릭터 테마를 가져온다. 동봉 파일과 기본 배경을 확인한 뒤 한 번은 취소하고, 다시 열어 적용한다. 파일이 빠져 있으면 기존 항목을 유지한다. 카드로 돌아가도 동봉된 캐릭터가 자동으로 연기를 시작하지 않는다.

### UC-SOUND-1219

홈에서 음악을 열어 ‘Y뮤직’과 ‘내 음악’을 오가며 검색과 기기 파일 선택을 구분한다. 재생목록을 보고 음악을 닫는다. 앱 목록에 고정한 ‘아바타 & 테마’를 열거나 캐릭터 카드에서 작품 찾기와 만들기로 이동한다. 사용자에게 보이는 이름이 바뀌어도 이전 고정 항목, 권한과 목적지는 유지한다.

### Test Coverage Map (P02)

| 시나리오 | 처음·진행·완료·오류·복귀 | 자동화와 브라우저 확인 |
|---|---|---|
| UC-WEB-COMPANION-1219 | 더보기와 Escape, 대화창 크기, 상태 반전·복구, 인물 숨김, 동의 없는 발화, 키오스크·웹 차이 | AppMainContent.companion, ChatArea.companion, ChatHeaderOverflow, AvatarCompanionControls, 실제 대화와 설정 왕복 |
| UC-WEB-SETTINGS-REDESIGN-1219 | 기본·선택·빈 보관함, 파일 거부, 미리보기·취소·저장·복귀 | SettingsRedesign1219, CharacterThemePreview1219, ThemePreviewArtwork, CharacterThemeSettings.naia-zip-apply, SettingsTab.nva-open-url, 실제 .naia 묶음 |
| UC-SOUND-1219 | 첫 열기·선택 표시, 빈 목록과 가져오기, 메뉴 이름·고정 항목, 비로그인 제작 관문 | BgmSourceSwitch.sound-1219, BgmPlayer, charcard-avatar-theme-1219, StudioApp, studio-registration, 실제 음악 출처와 앱 서랍 |

공통 대조 폭은 390·820·1366px다. PC에서는 키보드로, 터치 화면에서는 실제 누를 수 있는 위치에서 확인한다. 로컬 검증과 개발 서버 로그인 검증은 구분한다.

## UC-WEB-PRESENTATION-1219 설정 구조와 홈

새 홈에서 우측 상단 앱 서랍을 한 번 눌러 앱을 연다. 시스템 정보와 보조 도구는 서랍의 보조 동작으로 남긴다. 설정의 요약에서 현재 상태를 읽고 계정, 두뇌 또는 음성을 연다. 두뇌·기억·지식을 한 그룹에서 찾고, 음성·청각·시각을 별도 그룹에서 찾는다. 시각은 개발 예정만 안내한다. 화면에서 다크·라이트와 글자 크기, 배경을 바꾼다. 저장·백업에서 데이터를 관리한다. 파일을 가져오기 전 실제 인물의 얼굴과 장면을 본다.

### Test Coverage Map (P02)

| 시나리오 | 전환 | 검사 |
|---|---|---|
| UC-WEB-PRESENTATION-1219 | 홈 → 앱 서랍 → 앱 → 홈 | AppBar, WebHome과 실브라우저 |
| UC-WEB-PRESENTATION-1219 | 설정 요약 → 그룹과 세부 화면 → 목록, 비로그인과 빈 상태 | SettingsRedesign1219, SettingsTab 및 390·820·1366px |
| UC-WEB-PRESENTATION-1219 | 과거 설정 불러오기 → 화면 → 다크와 라이트, 배율 | display-theme, 글자 크기 실측 |
| UC-WEB-PRESENTATION-1219 | 캐릭터 테마 가져오기 → 미리보기와 취소 | CharacterThemePreview1219, 실제 파일과 브라우저 |
| UC-WEB-PRESENTATION-1219 | 화면 → 위젯 → 작게·오른쪽·숨기기 → 앱 서랍으로 음악 열기 → Y뮤직 검색 | 크기·위치·표시 설정, 검색 결과의 글자와 독립 동작, 오디오 요소 한 개 |
| UC-WEB-PRESENTATION-1219 | 작업공간 → 터미널 또는 세션 → 복귀 → 다른 도구 | 작업공간 런타임 유지, 단일 세션 선택부 생략, 키오스크 제외 |
| UC-WEB-PRESENTATION-1219 | 공개 카탈로그 → 상세 → 공유 → 뒤로 | 공개 주소만 복사, 창 수와 목록 위치 유지, 로그인이 필요한 동작은 기존 관문 통과 |
| UC-WEB-PRESENTATION-1219 | 캐릭터 카드 → 아바타 또는 테마 → 상세 → 목록 → 닫기 | 카드 앱을 유지하고 열었던 버튼으로 포커스 복원, 적용과 역할놀이 변경 없음 |
| UC-WEB-PRESENTATION-1219 | 화면 → 모션 배경 더보기 → 검색 → 상세 → 재생 → 적용 | 재생 전 저장 없음, 영상 로드 실패 시 적용 차단, 현재 선택 유지 |
| UC-WEB-PRESENTATION-1219 | 원격 HTTP에서 캐릭터 카드 열기 → 공개 아바타·테마 살펴보기 → 닫기 | 새 창 없이 공개 자료만 표시, 개인 보관함과 역할놀이에는 HTTPS 필요 안내, 신뢰할 수 있는 출처의 기존 카드 앱 유지 |

## UC-WEB-CONTROLS-1219 음악과 공통 입력

1. 음악에서 셔플을 켠 뒤 이전·재생·다음 양옆의 조작 위치가 유지되는지 확인한다. 반복은 해제 → 전체 → 한 곡 → 해제로 순환한다. 음원과 목록을 바꿔도 지금 상태가 보인다.
2. Y뮤직의 배경 영상과 자막은 명칭 또는 스위치를 눌러 바꾸고 스페이스 키로 원복한다. 재생목록과 검색 등 두 단계의 탭은 선택 상태와 초점을 구별한다.
3. 390·820·1366px에서 홈·서랍·설정 하위 메뉴와 앱들을 연다. 글자 확대와 두 테마에서 크기·색상·줄바꿈을 확인한다. 동의·삭제는 체크 표시, 켜기·끄기는 스위치, 하나만 고르는 항목은 라디오로 구분한다. 별도 문서의 내장 앱은 따로 기록한다.

### UC-WEB-CONTROLS-1219 검증과 복귀

| 대상 | 확인 방법 | 기대 결과 |
|---|---|---|
| 재생 순서와 탭 | BgmSourceSwitch.sound-1219.test.tsx, e2e/web-touch-controls.spec.ts | 재생 다섯 버튼의 순서 유지, 각 모드 원복, 150% 확대와 키보드 동작 |
| 별도 문서 | hosted-display.test.ts, ui-font-scale.test.ts | 셸의 테마와 글자 배율만 지원하는 두 뷰어에 전달, 다른 출처와 앱은 제외 |
| 휴대폰 대화 | e2e/web-touch-controls.spec.ts | 펼치고 접은 뒤 입력란과 음성·전송 버튼이 화면 안에 모두 표시됨 |
| 하위 화면 | 앱서랍 → 작업공간 → 파일 → 인쇄·복사·새로고침, 터미널, 프로젝트, 카드, 슬라이드, 타로의 책 | 조작 영역 44×44px 이상, 파일명이 길면 도구 줄바꿈, 기기 선택창과 편집기 본문 보존 |

## UC-WEB-PLAYLIST-1219 재생목록 선택과 만들기

| 동작 | 기대 결과 | 검증 |
|---|---|---|
| 음악을 열고 검색, 내 음악, 재생목록으로 이동한다. | 선택한 목록의 글자와 화살표가 겹치지 않는다. 목록 선택, 새 이름과 검색창은 같은 높이와 기준선을 유지한다. | e2e/web-touch-controls.spec.ts |
| 긴 이름으로 재생목록을 만들고 원래 목록으로 돌아온다. | 목록 전환과 키보드 입력이 동작한다. 150%에서 입력과 동작 버튼이 잘리지 않는다. | e2e/web-touch-controls.spec.ts |
| 캐릭터 카드, 슬라이드, 터미널, 탐색, 설정 입력란을 연다. | 기본 글자 크기에서 한 줄 입력의 높이는 48px 이상이다. | 390·820·1366px 실측 |

## UC-WEB-COLOR-1219 앱과 주요 버튼의 컬러 그림

| 동작 | 기대 결과 | 검증 |
|---|---|---|
| 홈과 앱서랍에서 같은 앱을 찾고 설정을 연다 | 고정과 서랍에서 같은 그림을 사용한다. 각 항목은 그림과 언어별 이름을 갖고 등록되지 않은 앱은 제작자 아이콘을 유지한다. | WebHome.test.tsx, web-touch-controls.spec.ts |
| 라이트와 다크에서 설정 항목과 전송을 찾는다 | 그림에 색을 쓰고 선택 상태는 버튼 전체와 읽기 속성으로 알린다. 전송에는 번역된 이름이 있고 그림 로드에 실패해도 조작할 수 있다. | ActionArt.test.tsx, ChatArea.web.test.tsx, web-touch-controls.spec.ts |
| 같은 앱과 버튼을 다른 그림 묶음으로 미리 본다 | 화면 모드와 독립적으로 앱·조작 ID만 그림을 선택한다. 비어 있거나 잘못된 경로, 불러오는 중, 실패, 묶음 전환과 작은 화면에서도 이름·동작과 자리는 유지한다. 빠진 그림은 기본 컬러, 기본도 실패하면 원래 기호로 표시한다. | IconPack.test.tsx, web-touch-controls.spec.ts (UC-WEB-COLOR-1219) |

## UC-WEB-LAKE-1219 배경 재생과 모바일 조작 언어

| 동작 | 기대 결과 | 검증 |
|---|---|---|
| 저장값 없는 홈에 들어가고 다른 화면에서 돌아온다 | 오로라 별빛 호수 동영상이 음소거로 반복 재생된다. 첫 프레임 표시만으로 통과시키지 않는다. 사용자 사진은 바뀌지 않는다. | web-home-motion.spec.ts, web-assets.test.ts |
| 좁은 화면에서 작업 앱과 대화창을 조절한다 | 닫기와 대화 크기 조절 기능에 현재 언어의 읽기 이름이 있다. | web-home-motion.spec.ts |
| 영상이 로드되지 않는다 | 재생 오류 시 대체 이미지를 쓰고 사용자 설정은 변경하지 않는다. 탭 복귀와 재연결은 따로 확인한다. | 수동 검증 대기 |
| 같은 장면의 사진과 모션을 전환한다 | 내장 배경에 두 형식이 있는 경우에만 전환 버튼이 보인다. 파일을 선택할 때 쓰는 저장 경로를 공유한다. 저장 실패 또는 취소 시 기존 상태를 유지한다. | background-variants.test.ts, BackgroundVariants.test.tsx |
| 같은 이름으로 올린 개인 파일을 고른다 | 개인 파일의 경로를 유지하고 내장 영상으로 임의 전환하지 않는다. 빈 선택과 한 형식만 있는 항목도 전환 버튼을 숨긴다. | background-variants.test.ts |

## UC-WEB-DRAWER-1219 앱서랍과 설정의 좁은 화면

| 동작 | 기대 결과 | 검증 |
|---|---|---|
| 검색 결과와 전체 앱 사이를 오간다 | 이름이 긴 앱도 다른 항목과 겹치지 않는다. 마지막 행과 고정 조작에 닿을 수 있다. | web-drawer-fit.spec.ts |
| 음성 장치 선택과 설정 분류를 누른다 | 큰 글자와 두 모드에서 읽기 이름, 선택·비활성 구분과 조작 영역이 남는다. | web-drawer-fit.spec.ts |
| 음악 위젯을 작게 바꾸고 오른쪽으로 옮긴 뒤 다시 들어간다 | 390·820·1366px에서 44px 이상의 조작으로 음악을 연다. | web-drawer-fit.spec.ts |

## UC-WEB-WORK-1219 에이전트 작업보드와 일정

앱 서랍에서 작업보드를 열어 하네스에 등록된 작업을 확인한다. 나이아팀 오른쪽 작업 창처럼 담당자와 진행 상태, 마감과 최근 기록을 본다. 작업공간은 기존 파일 편집 용도로 유지한다.

| 동작 | 기대 결과 | 검증 |
|---|---|---|
| 서랍의 작업 아이콘에서 작업보드를 연다 | 최초 로딩·빈 장부·읽기 실패를 구분하고 다시 읽을 수 있다. 프로젝트 폴더 선택을 요구하지 않는다. | web-work-board.spec.ts |
| 에이전트가 작업을 등록하고 상태를 바꾼다 | 작업 장부와 일정 중 작업만 집계한다. 진행·대기·완료 등을 거르고 변경 알림 후 다시 표시한다. | work-board.test.ts, web-work-board.spec.ts |
| 일정을 열고 월과 날짜를 바꾼다 | 선택일의 일정·반복 일정·작업 마감을 함께 표시한다. 오늘로 돌아온다. | work-board.test.ts, web-work-board.spec.ts |
| 좁은 창과 큰 글자에서 키보드로 이동한다 | 선택 상태와 날짜 이름을 읽을 수 있고 닫기와 앱 전환을 가리지 않는다. | web-work-board.spec.ts |

## UC-WEB-LAUNCH-1219 — 시작 화면에서 앱 열기

| 사용자 흐름 | 기대 결과 | 검증 |
|---|---|---|
| 웹앱을 시작하고 서랍에서 파일 탐색기를 연다 | 심벌과 이름이 함께 보인다. 앱 안팎의 제목이 같고 기존 고정이 유지된다. | SplashScreen, WebHome, web-work-board |
| 서랍에서 앱 추가를 누른다 | 웹용 설치 경로와 닫기를 선택할 수 있다. | web-launch |
| 상단 시간을 누른 뒤 시계를 닫는다 | 기기 시각과 날짜가 갱신된다. 일정 앱은 별도로 남는다. | web-launch |
| 알림과 날씨를 누르고 Esc 또는 바깥을 누른다 | 화면 안에서 읽고 닫을 수 있다. 위치 요청은 명시적 동작에만 발생한다. | WidgetBar, web-launch |

### UC-CLOCK-WORLD-ALARM-20261220 — 세계 시계와 독립 알람 (계획)

사용자는 현지 시각과 기존 스톱워치를 유지하면서 IANA 시간대를 검색해 세계 시계를 추가·삭제하고 재실행 후에도 확인한다. 시계에서 기기 현지 시각의 1회 또는 요일 반복 알람을 만들고 편집·활성화·삭제한다. 알람은 시계 화면을 닫아도 열린 셸에서 한 번 표시되고 끄거나 5분 뒤 다시 알릴 수 있다. 일정 알림은 기존 일정에서 소유하며 시계 알람으로 복사하지 않는다. 다음 알림의 출처를 표시하고 일정 항목은 원본으로 이동한다.

| 상태 | P02 검증 계획 |
| --- | --- |
| 기본·빈 목록 | Playwright에서 현지 시계, 빈 세계 시계·알람, 생성 동선과 기존 스톱워치 확인 |
| 진행·성공 | 테스트 시계로 시간대 추가·중복 방지·저장/재시작, 일회·반복 알람의 발화, 닫기·5분 다시 알림 및 화면 밖 동작 확인 |
| 오류 | 저장 실패와 소리 재생 실패 시 화면 안내 및 복구, 중복 발화 방지 확인 |
| 좁은 폭·접근성 | 320/390/430px 및 PC에서 스크롤, 44px 조작, 이름·키보드·ARIA 확인 |
| 경계·회귀 | Vitest로 DST·자정·요일·경과·재시작·중복·정리 확인, 기존 일정 감시자 및 스톱워치 회귀 확인 |

P04 증거 예정: 시계 도메인 Vitest와 `packages/shell/e2e/` Playwright 테스트, DOM과 위치 측정 기반 `verify-visual-ux` 검토. 일정 원본 및 서버는 변경하지 않는다.

P04 부분 증거 (2026-12-20): 시계 및 기존 일정 배너 Vitest 5건, Chrome fixture Playwright 5건. 320/390/430/1366px에서 시계·알람 호스트 실 컴포넌트의 시간대 추가·새로고침, 시계 닫은 뒤 발화·5분 다시 알림·끄기, 가로 넘침과 저장 버튼 높이를 검사했다. 저장 실패·재시도와 키보드 Enter도 검사했다. fixture는 전체 셸과 외부 에이전트 의존성을 대체하므로 전체 셸 경로, 일정 항목 직접 선택, 다중 탭 동시성 및 모든 UX 상태는 미검증이다. 따라서 `verify-visual-ux` 전체 판정과 P05는 보류한다.

## UC-STUDIO-SLOTS-1220

웹 스튜디오에서 같은 아바타로 만든 이름이 같은 두 테마와 아바타 단독 카드를 차례로 적용한다. 첫 테마의 배경을 바꾼 뒤 다시 적용하고 셸을 다시 연다.

### Test Coverage Map

- 자동 검사 대상은 web-studio-handoff-dedup-1215, web-studio-handoff.apply, web-studio-handoff-g9, character-theme, web-nva-archive이다.
- 통합 검사에서 같은 이름으로 두 테마와 한 카드를 저장하고 같은 항목만 다시 적용한다. 배경·목소리·활성 카드 ID와 OPFS의 새 아바타 파일을 확인한다.
- 실제 DEV 연동과 독립 리뷰 결과는 로컬 검사와 구분해 남긴다.

### UC-LLM-ATLAS-CATALOG — Qwen4 체험 수업 열기 (유료 스토어 전용)

웹에서 `land.naia.llm-atlas`는 유료 앱스토어 전용 앱으로만 제공한다. 비결제·미로그인 사용자는 앱 목록(리스팅)만 열람할 수 있으며, 실행·복원·링크(`/app/?installApp=land.naia.llm-atlas`)·설치 시마다 권한 있는 유료 상품(`price_credits > 0` 정수)과 로그인된 활성 소유 권한(`GRANTED`)을 검증하고, 인증된 게이트웨이 스트림(`/v1/apps/entitlements/land.naia.llm-atlas/artifact`)에서 단일 HTML 바이트를 받아 크기·SHA-256·Ed25519 서명·독립 HTML 여부를 검증한 뒤 기존 불투명 샌드박스(`allow-scripts allow-forms allow-downloads allow-popups`, `paid-app-frame.html`) 안에서만 실행한다. 정적 `hosted-apps/llm-atlas` 배포와 관리자 무료 레지스트리 폴백은 금지하며, 만료·환불·해지·위변조·버전/ID 불일치·자격 누락·오프라인 시 모두 fail-closed 한다. 일반 무료 앱 동작은 보존한다.

**Test Coverage Map (P02)** — `scripts/__tests__/web-hosted-apps.test.ts`는 stale `hosted-apps/llm-atlas` 및 `NAIA_LLM_ATLAS_DIST` 정적 스테이징 거부를 검사한다. `src/lib/__tests__/app-catalog.test.ts`는 무료 기본 등록/짧은 슬러그 제거, 양의 정수 크레딧 검증, 관리자 무료 레지스트리 폴백 거부를 검사한다. `src/lib/__tests__/paid-app-artifact.test.ts`는 실제 `Naia-Atlas.html` 픽스처의 ID/버전/크기/SHA-256/Ed25519 서명/독립 HTML 검증 및 변조·외부 리소스 거부를 검사한다. `src/lib/__tests__/app-store-adapter.test.ts`, `src/lib/__tests__/app-loader.test.ts`, `src/apps/generic-installed/__tests__/GenericInstalledApp.paid.test.tsx`, `src/components/__tests__/WebAppInstallLink.test.tsx`는 로그아웃 차단, 미소유 차단(이중 결제 없음), 401 단회 복구, 오프라인 유예 금지(`keepAlive: false`), `/app/` base path 회귀, 불투명 샌드박스 실행과 fail-closed 상태를 검사한다. 브라우저 E2E(데스크톱·모바일 Chromium)에서 실제 `Naia-Atlas.html` 픽스처를 루프백 모의 게이트웨이로 검증한다.
