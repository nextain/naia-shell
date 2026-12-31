[English](../README.md) | **한국어**

> 참고: 이 파일이 한국어 정본 미러입니다. 영어 원문은 [README.md](../README.md)입니다.

<p align="center">
  <a href="https://youtube.com/shorts/1Hjhs5X4sh4">
    <img src="../docs/assets/naia-trailer-thumb.jpg" alt="나이아 29초 론치 트레일러" width="720" />
  </a>
  <br />
  <a href="https://youtube.com/shorts/1Hjhs5X4sh4">▶ 29초 론치 트레일러 보기</a>
</p>

<p align="center">
  <a href="https://github.com/nextain/naia-shell/blob/main/LICENSE"><img alt="License: Apache-2.0" src="https://img.shields.io/badge/code-Apache--2.0-blue" /></a>
  <a href="https://github.com/nextain/naia-shell/blob/main/CONTEXT-LICENSE"><img alt=".agents: CC-BY-SA-4.0" src="https://img.shields.io/badge/.agents-CC--BY--SA--4.0-green" /></a>
  <a href="https://www.naia.land/ko"><img alt="라이브 웹 앱" src="https://img.shields.io/badge/live%20web%20app-www.naia.land%2Fko-2563EB" /></a>
  <a href="https://github.com/nextain/naia-video-avatar/blob/main/docs/NAIA-FORMAT-SPEC-v1.md"><img alt=".naia 스펙" src="https://img.shields.io/badge/format-.naia%20spec-38BDF8" /></a>
  <a href="https://x.com/Naia_Nextain"><img alt="X @Naia_Nextain" src="https://img.shields.io/badge/X-%40Naia__Nextain-black" /></a>
  <a href="https://youtube.com/shorts/1Hjhs5X4sh4"><img alt="YouTube" src="https://img.shields.io/badge/YouTube-NAIA-red" /></a>
  <a href="https://discord.gg/FGYJN7auty"><img alt="Discord" src="https://img.shields.io/badge/Discord-NAIA-5865F2" /></a>
  <a href="https://www.npmjs.com/package/@nextain/naia-bridge"><img alt="npm @nextain/naia-bridge" src="https://img.shields.io/npm/v/@nextain/naia-bridge" /></a>
  <a href="https://www.npmjs.com/package/@nextain/naia-mcp"><img alt="npm @nextain/naia-mcp" src="https://img.shields.io/npm/v/@nextain/naia-mcp" /></a>
</p>

# naia-shell — 오픈소스 비주얼 에이전트 셸

*말하는 아바타 그 이상 — 오픈소스 비주얼 에이전트 셸이자 로컬 우선 작업 공간입니다.
캐릭터 카드를 3D 리깅 없이 살아 움직이는 `.nva` 아바타로 만들고, 브라우저에서
로컬 WebLLM을 돌리고, 실제 파일·슬라이드·웹페이지로 일하거나, 내 AI 에이전트
(Claude Code, Codex, OpenCode, Antigravity, OpenClaw, Hermes, 로컬
OpenAI 호환 LLM 무엇이든)에 `naia-bridge`와 `naia-mcp`로 얼굴과 목소리를
달아 주세요.*

**웹 앱(`www.naia.land/app`)과 네이티브 데스크톱 앱(Windows / macOS / Linux)이
단일 `naia-shell` 프론트엔드(1:1 단일 소스)를 공유합니다.** **Windows
(`.exe`/`.msi`), Direct macOS(`.dmg`), Linux** 네이티브 데스크톱 앱 빌드는
내장 `naia-bridge`를 함께 패키징하고 로컬에서 자동 실행해 별도 Node.js 설치나
클라우드 로그인 없이 바로 시작하고 오프라인 상태에서도 계속 작업할 수
있습니다. 기본 설정에서는 선택적 원격 접속을 위해 내장 브릿지의 암호화
아웃바운드 릴레이가 활성화되며, `NAIA_BRIDGE_NO_RELAY=1`을 설정하면 이전에
저장된 릴레이 URL이 있더라도 내장 브릿지의 아웃바운드 릴레이 연결을
비활성화합니다(참고: `NAIA_BRIDGE_NO_RELAY=1`은 브릿지 릴레이만 제어하며 공지·
업데이트 확인 등 데스크톱 셸의 온라인 점검과는 별개입니다. 단독 CLI에서는
`--no-relay --no-open` 또는 `NAIA_BRIDGE_NO_RELAY=1`과 `--no-open`을 함께
지정해 아웃바운드 릴레이와 호스팅 웹 앱 `https://www.naia.land/app` 자동
브라우저 실행을 모두 끌 수 있습니다). 반면 **Mac App
Store(MAS)** 샌드박스 빌드(`packages/shell/src-tauri/tauri.conf.mas.json`,
`naia_bridge_sidecar.rs`)는 macOS 앱 샌드박스 제약으로 인해 내장 `naia-bridge`
사이드카 리소스를 제외하며, 사용자가 별도로 실행한 로컬 루프백 전용 `naia-bridge`
(또는 암호화 아웃바운드 릴레이)에 연결합니다. Tauri/Rust 데스크톱 런타임은 대화 UI·음성·
아바타를 그리고 [naia-agent](https://github.com/nextain/naia-agent) gRPC 연동도
지원합니다. 앱 코어는 헥사고날 아키텍처로 구축되었고, 이 레포는 Naia Visual Agent
스택의 대표 공개 표면입니다.

## 나이아 vs 3D VRM 컴패니언 vs 텍스트 전용 에이전트

| | **나이아 (이 레포)** | 3D VRM 컴패니언 (AIRI / Animama 방식) | 텍스트 전용 에이전트 |
|---|---|---|---|
| 아바타 제작 | 캐릭터 카드(`.png` / `.json` / `.charx`) → `.nva` 비디오 아바타 + `.naia` 테마. VRM/Live2D/블렌더 리깅 불필요 | VRM/Live2D 모델 + 리깅 작업 | 없음 — 텍스트 전용 |
| 립싱크 | 사전 생성 발화 아틀라스 기반 브라우저 실시간 립싱크 재생(`.nva`) | 실시간 VRM 입 모양 모프 | 없음 |
| 실행 환경 | 단일 소스 `naia-shell`: 무설치 브라우저 PWA ([www.naia.land/app](https://www.naia.land/app), WebGPU/WebLLM + OPFS 로컬 파일) 또는 네이티브 데스크톱 앱 (Windows `.exe`/`.msi`, Direct macOS `.dmg`, Linux는 내장 `naia-bridge`로 별도 Node.js·클라우드 로그인 없이 시작하고 오프라인에서도 계속 작업 가능 — `NAIA_BRIDGE_NO_RELAY=1`로 저장된 릴레이 URL이 있어도 브릿지 릴레이 비활성화(데스크톱 셸 온라인 점검과는 별개), 단독 CLI는 `--no-relay --no-open`으로 릴레이와 웹 앱 자동 실행 모두 비활성화; Mac App Store 샌드박스 빌드는 사용자가 별도 실행한 로컬 루프백 전용 `naia-bridge` 또는 암호화 아웃바운드 릴레이에 연결) | 앱 설치 + GPU 모델 | 터미널 / 웹 채팅 |
| 에이전트·작업 공간 | 내장 파일 탐색기, 문서/슬라이드 도구, 정적 웹 게시(`p.naia.land`)에 더해 `naia-bridge`(구독 CLI / 로컬 OpenAI / SSH)와 `naia-mcp`(메모리·지식 MCP 서버) | 채팅 + TTS 오버레이 | 도구로 파일 처리, 얼굴·목소리 없음 |

## 이 모노레포에 오늘 들어 있는 것 (`v0.2.6`)

| 패키지 | 설명 |
|---|---|
| `packages/shell` (`naia-shell`) | 단일 소스 웹 + 네이티브 데스크톱 비주얼 셸 — 채팅 UI, 아바타, 음성 I/O, OPFS 로컬 작업 공간, 내장 `나이아 브릿지` 앱 및 최상위 `설정 > 로컬 연결` |
| `packages/naia-bridge` (`@nextain/naia-bridge` `2.0.0`) | 로컬 브릿지 (네이티브 데스크톱 앱 내장 및 npm 단독 실행 지원): 구독 CLI, 로컬 OpenAI 호환 엔드포인트, SSH 릴레이, 계정 기반 1-마스터 PC 자동 발견(`standby` + 새 마스터 승격 시 이전 마스터의 권한을 무효화하는 `masterEpoch` 펜싱) 및 암호화 아웃바운드 릴레이 |
| `packages/naia-mcp` (`@nextain/naia-mcp` `0.2.0`) | 메모리·지식 베이스 MCP 서버 (개인 네임스페이스, 브라우저 게이트 도구) |
| `packages/character-player` (`@naia/character-player`) | 캐릭터 카드 + `.nva` 아바타용 무의존 브라우저 플레이어 |
| `packages/bgm-sidecar` (`@naia/bgm-sidecar`) | 환경 사이드카 (BGM) — 뇌가 죽어도 살아남음 |
| `packages/ego-host` (`@nextain/naia-ego-host`) | 에이전트 웹 작업을 위한 백그라운드 브라우저 호스트 (독립 Playwright/CDP 자동화) |
| `src/main` | 헥사고날 TypeScript 코어 (domain / app / ports / adapters / composition) |

## 10초 만에 체험 (무설치)

**https://www.naia.land/ko**(영어: **https://www.naia.land/en**)를 열거나 앱으로
바로 **https://www.naia.land/app**에 접속하세요. 신규 가입 시 **200 Cr 무료**,
웹 앱에서는 브라우저 안에서 로컬 WebLLM을 실행하고 파일은 로컬 OPFS에 둡니다.

## 1분 만에 로컬 실행 (기여자 퀵스타트)

**형제 레포 불필요** (단독 워크스페이스 작업):

```bash
git clone https://github.com/nextain/naia-shell.git
cd naia-shell
pnpm install --frozen-lockfile

# 루트 TypeScript 코어를 먼저 빌드 (클린 체크아웃에서 @nextain/naia-os-core/shell-compat 해석에 필요)
pnpm run build

# 단독 워크스페이스 패키지 빌드·테스트 (@nextain/naia-mcp를 @nextain/naia-bridge보다 먼저 빌드)
pnpm -C packages/naia-mcp run build && pnpm -C packages/naia-mcp test
pnpm -C packages/naia-bridge run build && pnpm -C packages/naia-bridge test
node --test scripts/__tests__/oss-readiness.test.mjs

# 범위 지정 shell 단위 테스트 (Rust 빌드 및 형제 레포 불필요)
pnpm -C packages/shell exec vitest run src/components/__tests__/LocalBridgeSettingsSection.test.tsx

# PR 전 구조·커버리지·OSS 공개 준비 점검
./scripts/enforce-root-structure.sh
node scripts/check-assembly-coverage.mjs
node scripts/oss-readiness.mjs .

# 클래식 데스크톱 UI 개발 서버
pnpm -C packages/shell run dev
```

> 참고: 루트 `pnpm test`는 형제 `naia-agent` 와이어 드리프트 계약 테스트를
> 포함하며 `benchmark/.attest/` 라이브 증명 파일을 갱신합니다. 단독 기여 시에는
> 위의 범위 지정 워크스페이스 테스트 명령을 사용하세요.

**통합 웹 앱(`dev:web` / `build:web`) 및 데스크톱 코어(`VITE_NAIA_DESKTOP_WEB_CORE=1`)**:

통합 웹 앱과 데스크톱 코어 빌드는 형제 레포 [`naia-agent`](https://github.com/nextain/naia-agent)의
인프로세스 브라우저 에이전트 워커를 번들링하며, `--mode web`(`dev:web` /
`build:web`)은 형제 레포 [`naia-adk`](https://github.com/nextain/naia-adk)의
기본 워크스페이스·캐릭터 에셋도 함께 스테이징합니다:

```bash
# naia-shell 옆에 형제 레포 클론
git clone https://github.com/nextain/naia-agent.git ../naia-agent
git clone https://github.com/nextain/naia-adk.git ../naia-adk

# packages/shell/agent-pairing.json의 고정 webAgentCommit 체크아웃 및
# @naia-adk/dashboard 의존성 설치
git -C ../naia-agent checkout "$(node -p "require('./packages/shell/agent-pairing.json').webAgentCommit")"
pnpm --dir ../naia-adk install --filter @naia-adk/dashboard... --no-frozen-lockfile

# 통합 웹 셸 로컬 실행 (dev:web은 NAIA_WEB_AGENT_DIR과 NAIA_WEB_ADK_REPO만 필요하며
# NAIA_WEB_NVA_ATLAS_SOURCE 없이 실행됩니다)
NAIA_WEB_AGENT_DIR="$(pwd)/../naia-agent" \
NAIA_WEB_ADK_REPO="$(pwd)/../naia-adk" \
pnpm -C packages/shell run dev:web

# 프로덕션 웹 빌드: scripts/web-nva-atlas.mjs가 각 <avatar>/speech/atlas.bin을
# packages/shell/public/nva/<avatar>/speech/generation-result.json에 고정된 SHA-256 및
# 바이트 크기와 대조 검증합니다. 일치하는 고정 발화 아틀라스 번들을 담은 로컬 디렉터리
# (또는 HTTP 미러)를 NAIA_WEB_NVA_ATLAS_SOURCE로 지정하세요.
NAIA_WEB_AGENT_DIR="$(pwd)/../naia-agent" \
NAIA_WEB_ADK_REPO="$(pwd)/../naia-adk" \
NAIA_WEB_NVA_ATLAS_SOURCE="/abs/path/to/nva-atlas-source" \
pnpm -C packages/shell run build:web

# 단독 데스크톱 코어 번들 빌드 (NAIA_WEB_ADK_REPO 미지정 시 형제 ../naia-adk 체크아웃을
# 먼저 확인하고 해당 대시보드 에셋이 없으면 자동 폴백, 인프로세스 브라우저 에이전트 워커에는
# NAIA_WEB_AGENT_DIR 필요)
VITE_NAIA_DESKTOP_WEB_CORE=1 \
NAIA_WEB_AGENT_DIR="$(pwd)/../naia-agent" \
pnpm -C packages/shell build
```

출력된 로컬 URL을 브라우저에서 여세요. 기여자 온보딩과 전체 Tauri 데스크톱
패키징 경로는 [`READMES/CONTRIBUTING.ko.md`](CONTRIBUTING.ko.md)
([English](../.github/CONTRIBUTING.md)),
[`docs/DEVELOPMENT.md`](../docs/DEVELOPMENT.md),
[`docs/ARCHITECTURE.md`](../docs/ARCHITECTURE.md)에 정리되어 있습니다.

## 내 에이전트에 얼굴 달기 (`naia-bridge`와 `naia-mcp`)

**Windows(`.exe`/`.msi`), Direct macOS(`.dmg`), Linux** 네이티브 데스크톱 앱
빌드는 내장 `naia-bridge`를 함께 패키징·자동 실행해 별도 Node.js나 클라우드
로그인 없이 시작하고 오프라인 상태에서도 계속 작업할 수 있습니다. 기본
설정에서는 선택적 원격 접속용 암호화 아웃바운드 릴레이가 활성화되며,
`NAIA_BRIDGE_NO_RELAY=1`을 설정하면 저장된 릴레이 URL이 있더라도 브릿지의
아웃바운드 릴레이를 비활성화합니다(데스크톱 셸의 공지·업데이트 확인 등 온라인
점검과는 별개이며, 단독 CLI에서는 `--no-relay --no-open` 또는
`NAIA_BRIDGE_NO_RELAY=1` + `--no-open`으로 릴레이와 `https://www.naia.land/app`
자동 브라우저 실행을 모두 비활성화할 수 있습니다). 반면
**Mac App Store(MAS)**
샌드박스 빌드(`packages/shell/src-tauri/tauri.conf.mas.json`,
`naia_bridge_sidecar.rs`)는 macOS 앱 샌드박스 제약으로 내장 `naia-bridge`
사이드카 리소스를 제외하며, 사용자가 별도 실행한 로컬 루프백 전용 `naia-bridge`
(또는 암호화 아웃바운드 릴레이)에 연결합니다. 별도 PC나 서버에서 단독 실행해 Claude Code,
Codex, OpenCode, Antigravity, OpenClaw, Hermes, 로컬 OpenAI 호환 LLM 등 어떤
외부 에이전트든 셸의 얼굴과 목소리를 쓰고, 메모리·지식 도구를 MCP로 받을 수도
있습니다.

```bash
# npm 라이브 (@nextain/naia-bridge 2.0.0 / @nextain/naia-mcp 0.2.0) — 클론 없이 바로 실행
npx -y @nextain/naia-bridge --allow-exec
# pnpm 경로: pnpm dlx @nextain/naia-bridge --allow-exec

npx -y @nextain/naia-mcp
```

**통합 브릿지 UI, 원클릭 `Connect URL` 및 계정 기반 1-마스터 PC 자동 발견:**

- 내장 **`나이아 브릿지`** 앱 아이콘 또는 최상위 **설정 > `로컬 연결`**에서 웹과 데스크톱이 동일한 단일 브릿지 관리 UI를 제공합니다.
- 터미널에 출력된 **`Connect URL`** 원클릭으로 바로 연결하거나, 로그인한 **`내 계정의 AI PC 브릿지`** 목록에서 원하는 PC를 선택할 수 있습니다.
- 같은 나이아 계정으로 여러 PC를 로그인하면 **1-마스터 PC 자동 발견**이 동작합니다. 추가 PC는 안전하게 `standby` 모드로 합류하며, 필요 시 **"이 PC를 마스터로 지정"**으로 명시적 승격(`masterEpoch` 펜싱으로 새 마스터 승격 시 이전 마스터의 권한 무효화)하고 수동 IP·포트 포워딩 없이 암호화 아웃바운드 릴레이로 연결됩니다.

**어댑터 권한과 샌드박스 기본값 (최소 권한 원칙):**

- Claude Code: 브릿지 승인 카드(PreToolUse) 확인을 거쳐 실행하며 OS 샌드박스를 별도로 두지 않는다. 호스트 Bash 동작은 `--allow-exec` 설정 뒤 사용자 승인 뒤에 실행된다.
- Codex: 기본값으로 `-s workspace-write` OS 샌드박스 안에서 실행된다. 작업공간 바깥 OS 프로세스 제어는 기본값에서 차단된다.
- Antigravity(AGY): 비대화형 `stream-json` 실행을 사용하며, 외부 권한은 `--allow-auto-approve` 직접 전달 시에만 적용된다.
- 실행 모드: 기본 `npx @nextain/naia-bridge` 실행은 로컬 명령 실행(`--allow-exec`)과 브라우저 CDP 제어(`--allow-browser`)를 기본 비활성 상태로 유지하며, 페어링된 작업공간 파일 작업(쓰기 포함)은 활성 작업공간 범위(기본 `Documents/Naia`, 사용자 지정 폴더는 `--workspace-allow <폴더>`)와 승인 정책에 따라 제어된다.

`naia-bridge`는 구독 CLI, 로컬 OpenAI 호환 엔드포인트, SSH 릴레이를 연결하고,
`naia-mcp`는 메모리·지식 베이스 도구를 MCP 호환 에이전트에 제공합니다. 연결 뒤에는
웹 셸과 로컬 CLI가 내 PC의 단일 로컬 `naia-adk` 루트를 함께 쓴다 (웹 아바타, 배경,
BGM, 설정, 기록이 같은 폴더를 읽고 쓴다). 공개 `.naia` / `.nva` 파일은 브라우저에서
바로 열어볼 수 있다:
[공개 .naia 웹뷰어](https://nextain.github.io/naia-video-avatar/src/main/viewer.html).
연결 UX 자세히: [`docs/naia-shell-bridge-ux.md`](../docs/naia-shell-bridge-ux.md).
소스 빌드도 계속 된다 (`pnpm -C packages/naia-mcp run build && pnpm -C packages/naia-bridge run build` 뒤
`node packages/naia-bridge/bin/naia-bridge.mjs --help`).

## 데스크톱 Tauri 빌드와 아키텍처 (뇌 · 몸 · 환경)

나이아는 세 층을 나눕니다 (아키텍처 기준 문서: [`docs/brain-body-environment.md`](../docs/brain-body-environment.md)):

```text
뇌 (naia-agent) ──gRPC──▶ 몸 (셸: 아바타 · 음성 I/O) + 환경 (사이드카: BGM · 파일 · 브라우저)
```

- **뇌** (인지): 무슨 말을 하고 어떤 도구를 쓸지 — `naia-agent`, 별도 프로세스.
- **몸** (감각): 아바타·음성 I/O — 셸 네이티브.
- **환경** (에이전트가 일하는 세계): 브라우저, 터미널, 작업 공간, BGM — 셸 소유 독립 사이드카.

도구·BGM은 "환경" 층에 둡니다. 그래서 뇌가 죽어도 살아남고, 뇌는 의도만 보냅니다.
뇌를 다른 런타임으로 갈아껴도 몸·환경·도메인은 그대로입니다. 전체 아키텍처
온보딩: [`docs/ARCHITECTURE.md`](../docs/ARCHITECTURE.md). 기여 워크플로 및
자동화된 개발 검증(에이전트 페어링, 서명/공증, 저장소 검증):
[`docs/DEVELOPMENT.md`](../docs/DEVELOPMENT.md).

## 오픈소스 vs 호스티드 SaaS (명확한 경계)

| | 라이선스 | 내용 |
|---|---|---|
| **오픈소스 (이 조직)** | `Apache-2.0` | `naia-shell` 코드 (웹·데스크톱 셸, `naia-bridge`, `naia-mcp`, `character-player`, `bgm-sidecar`), [naia-video-avatar](https://github.com/nextain/naia-video-avatar)(`.naia` v1.0 · `.nva` v0.3 공개 스펙 + 무의존 브라우저 플레이어), [naia-agent](https://github.com/nextain/naia-agent), [naia-memory](https://github.com/nextain/naia-memory), [naia-adk](https://github.com/nextain/naia-adk) |
| AI 컨텍스트 파일 (`.agents/`, `.users/`, `AGENTS.md`) | `CC-BY-SA-4.0` ([`CONTEXT-LICENSE`](../CONTEXT-LICENSE)) | 포크의 컨텍스트 변경분도 동일 라이선스로 공유, Nextain 명시 |
| **호스티드 SaaS (독점)** | Nextain 운영 | [www.naia.land](https://www.naia.land)의 **AI 아바타 & 테마** 생성 파이프라인, 게이트웨이, 크레딧/마켓플레이스 플랫폼 |

공개 도구로 직접 `.nva` / `.naia`를 조립·재생하거나, Nextain 호스티드 **AI
아바타 & 테마** 서비스에서 캐릭터 카드로 생성 — 파일 주인은 당신입니다.

## 라이선스

- **소스 코드**: Apache License 2.0 — [`LICENSE`](../LICENSE).
- **AI 컨텍스트** (`.agents/` · `.users/` · `AGENTS.md`): CC-BY-SA 4.0 — [`CONTEXT-LICENSE`](../CONTEXT-LICENSE). 포크의 컨텍스트 변경분도 동일 라이선스로 공유하고 원작자(Nextain)를 명시해야 합니다. 오픈소스 기여 구조와 AI 협업 원칙이 모든 포크에 전파되도록 보호하기 위함입니다.

기여·행동강령·보안: [`READMES/CONTRIBUTING.ko.md`](CONTRIBUTING.ko.md) ([English](../.github/CONTRIBUTING.md)) 및 [`.github/`](../.github/).

## 링크

- **naia-agent** (뇌) — [github.com/nextain/naia-agent](https://github.com/nextain/naia-agent)
- **naia-video-avatar** (공개 `.nva` / `.naia` 포맷 + 플레이어) — [github.com/nextain/naia-video-avatar](https://github.com/nextain/naia-video-avatar)
- **naia-memory** (장기 기억) — [github.com/nextain/naia-memory](https://github.com/nextain/naia-memory)
- **naia-kb-compiler** (지식 컴파일러) — [github.com/nextain/naia-kb-compiler](https://github.com/nextain/naia-kb-compiler)
- **naia-adk** (작업 공간 스캐폴드) — [github.com/nextain/naia-adk](https://github.com/nextain/naia-adk)
- **나이아 라이브 웹 앱** — [www.naia.land](https://www.naia.land)
- **Nextain** — [nextain.io](https://nextain.io)
