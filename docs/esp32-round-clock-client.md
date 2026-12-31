# ESP32-S3 Round Clock Client Architecture (`edge-clock/v1`)

원형 LCD를 탑재한 ESP32-S3 스마트 탁상시계(또는 워치형) 엣지 클라이언트가 로컬 `naia-bridge`에 최소 권한으로 페어링하여 시간 동기화, 짧은 텍스트/표정 응답, 선택적 오디오(TTS) 재생을 수행하기 위한 설계 및 소스 코드 매핑 가이드입니다.

---

## 1. 목표 및 경량화 원칙

- **초경량 디스플레이·오디오 단말 (Ultra-Thin Edge Terminal)**: ESP32-S3 펌웨어(ESP-IDF + LVGL 9)는 UI 렌더링(원형 시계 페이스, 짧은 캡션, 표정 아이콘/스프라이트), Wi-Fi 연결, 버튼/터치 입력, I2S 오디오 입출력에만 집중합니다.
- **무거운 연산은 `naia-bridge`로 오프로드**: LLM 추론, 대화 프롬프트 구성, `<think>` 추론 블록 및 `[[gesture:X]]` / `[emotion]` 태그 제거, 캡션 길이 절단, 로컬 TTS 합성은 모두 `naia-bridge`가 처리하고, MCU에는 파싱 부담이 최소화된 소형 JSON만 내려줍니다.
- **최소 권한 및 경로 격리 (Least-Privilege Isolation)**: 엣지 기기는 `platform: "edge"`로 페어링되어 `edge:clock` 스코프만 발급받습니다. 셸 실행(`/v1/exec`), CLI 실행(`/v1/cli/run`), 브라우저 제어(`/v1/browser/*`), 워크스페이스 동기화(`/v1/sync/*`), 로컬 LLM 직접 프록시(`/v1/llm/*`) 등 모든 일반 엔드포인트는 `403 forbidden_scope`로 차단됩니다.
- **SSRF 및 메모리 안전성**: 엣지 요청 바디는 최대 `16 KiB`, 캡션은 최대 `160`자, 선택적 오디오 응답은 최대 `512 KiB`로 제한하며, 엣지 클라이언트는 LLM 엔드포인트·프로바이더·GPU 인덱스 등을 지정할 수 없습니다.

---

## 2. 1/3 실보드 수령 시 확인 체크리스트

실물 ESP32-S3 원형 시계 보드를 수령하면 펌웨어 HAL 설정 전 아래 항목을 먼저 확정합니다.

| 항목 | 확인 내용 |
|------|-----------|
| **보드 모델 / MCU** | ESP32-S3 모듈 종류(N8R8, N16R8 등), Flash 용량, USB-CDC/UART 시리얼 포트 |
| **원형 LCD 드라이버 & 해상도** | 드라이버 IC (예: GC9A01, ST77916, CO5300, SH8601), 해상도(`240×240` / `360×360` / `466×466`), 버스 인터페이스(`SPI` vs `QSPI`), 백라이트 PWM 핀 |
| **PSRAM 용량 및 모드** | Octal vs Quad PSRAM, 용량(2MB / 8MB) — LVGL 프레임버퍼 및 오디오 버퍼 할당 기준 |
| **I2S 마이크 / 스피커** | 코덱/앰프 칩셋(예: ES8311, MAX98357A, INMP441), BCLK/WS/DOUT/DIN/MCLK 핀맵 및 샘플링 레이트(16kHz/24kHz) |
| **입력 장치** | 정전식 터치 IC(CST816S 등, I2C 핀), 로터리 인코더(A/B/SW 핀), 물리 PTT(Push-to-Talk) 버튼 GPIO |
| **Wi-Fi / BLE & 전원** | 안테나 구성, 배터리 충전/ADC 측정 핀, Deep/Light Sleep 진입 및 Wake-up GPIO 조건 |

---

## 3. 우리 소스 코드 매핑 (어디를 봐야 하는가)

| 영역 | 저장소 내 경로 | 역할 및 참고 포인트 |
|------|----------------|---------------------|
| **페어링 & 스코프** | `packages/naia-bridge/src/pairing.ts` | `PairingDevicePlatform` (`"edge"`), `PairingStore.exchangeCode` / `verifyToken` (`platform`, `scopes` 반환) |
| **스코프 계약** | `packages/naia-bridge/src/shell-tools-contract.ts` | `PairingTokenScope` (`"edge:clock"`), `EDGE_PAIRING_SCOPES`, `ALL_PAIRING_SCOPES` |
| **브리지 라우터 & 격리** | `packages/naia-bridge/src/server.ts` | `/v1/pair/exchange`, `/v1/pair/revoke`, 엣지 토큰 엄격 라우트 격리, `GET /v1/edge/clock/sync`, `POST /v1/edge/clock/turn` |
| **엣지 프로토콜 & 포매터** | `packages/naia-bridge/src/edge-clock-protocol.ts` | `edge-clock/v1` 상수/타입, 요청 검증, 표정 매핑(`0..7`), 태그 제거 및 UTF-16 안전 캡션 절단 |
| **로컬 LLM & 음성 릴레이** | `packages/naia-bridge/src/local-llm.ts` | SSRF-안전 논스트리밍 헬퍼 `requestLocalLlmChatCompletion`, `/v1/voice/speech` 로컬 TTS 연동 |
| **LAN 직접 탐색 / 릴레이** | `packages/naia-bridge/src/relay-protocol.ts` | 브리지 식별자(`bridgeId`) 및 향후 LAN 탐색/릴레이 프레임 규격 |
| **실시간 음성 / 감정 태그 (Phase 2)** | `packages/shell/src/lib/voice/naia-omni.ts`<br>`packages/shell/src/lib/voice/emotion-tags.ts` | 향후 실시간 오디오 스트리밍 및 인라인 운율/감정 태그 규칙 참조 |
| **제스처 / 가시 텍스트 계약** | `packages/shell/src/lib/avatar/nva-gesture-trigger.ts`<br>`packages/shell/src/lib/visible-chat-text.ts` | `[[gesture:X]]`, `[bg:X]`, `[scene:X]` 마크업 계약 참조 |
| **캐릭터 메타데이터 (Phase 3)** | `packages/character-player/src/mapper.ts` | `.naia` 매니페스트에서 표정/음성 메타데이터를 추출해 2D 스프라이트 팩으로 변환하는 기준 |

---

## 4. 프로토콜 명세 (`edge-clock/v1`)

### 4.1 페어링 (`POST /v1/pair/exchange`)
- 요청 바디:
  ```json
  {
    "code": "123456",
    "platform": "edge",
    "deviceName": "esp32-s3-round-clock"
  }
  ```
- `platform: "edge"`로 교환된 토큰은 항상 `scopes: ["edge:clock"]`로만 발급됩니다.
- 모든 후속 요청은 `Authorization: Bearer <token>` 헤더를 사용합니다.

### 4.2 엄격한 라우트 격리
`platform === "edge"`이거나 `edge:clock` 스코프만 보유한 토큰은 아래 3개 엔드포인트만 호출할 수 있습니다.
1. `GET /v1/edge/clock/sync`
2. `POST /v1/edge/clock/turn`
3. `POST /v1/pair/revoke` (자체 토큰 해지)

그 외 모든 인증 라우트는 `403 { "error": "forbidden_scope", ... }`를 반환합니다.

### 4.3 시계 동기화 (`GET /v1/edge/clock/sync`)
- 응답(`200 OK`, `Cache-Control: no-store`, `< 1 KiB`):
  ```json
  {
    "protocolVersion": "edge-clock/v1",
    "bridgeId": "brg_...",
    "serverEpochMs": 1767186000000,
    "tzOffsetMin": 0,
    "isoUtc": "2026-12-31T13:00:00.000Z",
    "state": "idle",
    "capabilities": {
      "chat": true,
      "voiceTts": false
    },
    "nextSyncSec": 60
  }
  ```

### 4.4 대화 턴 (`POST /v1/edge/clock/turn`)
- **제한값**:
  - 요청 바디 최대 크기: `16 KiB` (`16384` bytes, 초과 시 `413 payload_too_large`)
  - `text` 최대 길이: `512` Unicode code points (공백만 있는 입력 거부)
  - `maxCaptionChars`: `24..160` 정수 (기본 `120`)
  - 허용 필드 외 미지정 키(`endpoint`, `provider`, `gpuIndex`, `bin`, `env`, `cwd`, `tools` 등) 즉시 `400` 거부
  - 선택적 TTS 오디오 최대 크기: `512 KiB` (`524288` bytes, 초과 시 텍스트 응답은 `200`으로 반환하고 `audioUnavailableReason: "audio_too_large"` 표시)
- **요청 예시**:
  ```json
  {
    "text": "오늘 날씨 어때?",
    "sessionId": "clock-main",
    "maxCaptionChars": 120,
    "wantAudio": false
  }
  ```
- **응답 예시 (`200 OK`, `Cache-Control: no-store`)**:
  ```json
  {
    "protocolVersion": "edge-clock/v1",
    "turnId": "edg_...",
    "model": "qwen2.5:7b",
    "caption": "오늘 날씨는 맑고 포근해요!",
    "fullText": "오늘 날씨는 맑고 포근해요!",
    "truncated": false,
    "expression": "happy",
    "expressionCode": 1,
    "serverEpochMs": 1767186005000
  }
  ```
- **표정 코드 테이블 (`0..7`)**:

| 코드 | 표정 (`expression`) | 매핑되는 태그 예시 |
|------|---------------------|--------------------|
| `0` | `neutral` | 기본값 / 미매칭 |
| `1` | `happy` | `greeting`, `happy`, `smile`, `laugh`, `laughing`, `chuckle`, `giggle`, `cheer` |
| `2` | `thinking` | `think`, `thinking`, `idea`, `ponder` |
| `3` | `surprised` | `surprise`, `surprised`, `gasp`, `shock` |
| `4` | `sad` | `sad`, `cry`, `sob`, `sigh`, `sorry` |
| `5` | `wink` | `wink`, `playful` |
| `6` | `sleepy` | `sleep`, `sleepy`, `yawn`, `tired` |
| `7` | `alert` | `alert`, `warn`, `warning`, `shout`, `urgent` |

---

## 5. 4단계 개발 로드맵

1. **Stage 0 (1/3 이전 완료 — 현재 단계)**:
   - `naia-bridge`에 `edge:clock` 최소 권한 스코프, 라우트 격리, `edge-clock/v1` 프로토콜 포매터, `/v1/edge/clock/sync` & `/v1/edge/clock/turn` 게이트웨이 및 loopback 모의 ESP32 통합 테스트 구현 완료.
2. **Stage 1 (1/3 실보드 수령 및 기본 구동)**:
   - 보드 핀맵·LCD 드라이버(HAL) 확정 → ESP-IDF + LVGL 9 원형 시계 페이스 렌더링 → Wi-Fi 연결, 6자리 코드 페어링(`NVS` 토큰 저장), `GET /v1/edge/clock/sync` 주기 동기화.
3. **Stage 2 (대화 턴 & 오디오 출력)**:
   - 물리 버튼/터치 기반 PTT 입력 → `POST /v1/edge/clock/turn` 호출 → 원형 화면 캡션/표정 코드(`0..7`) 표시 및 `wantAudio: true` 기반 I2S WAV 재생.
4. **Stage 3 (실시간 스트리밍 & 2D 아바타 고도화)**:
   - WakeWord / WebSocket 실시간 음성 스트리밍(`naia-omni.ts` 연계), `.naia` 매니페스트 기반 2D 스프라이트 팩(`mapper.ts`), 배터리 최적화를 위한 Light/Deep Sleep 적용.
