# `.nct` (Naia Character Theme) 통합 번들 포맷 계약 v0.1

- 버전: `0.1`
- 구현 모듈:
  - `packages/shell/src/apps/charcard/nct-package.ts`
  - `packages/shell/src/apps/charcard/nct-stage-bridge.ts`
- 회귀 테스트:
  - `packages/shell/src/apps/charcard/__tests__/nct-package.test.ts`
  - `packages/shell/src/apps/charcard/__tests__/charcard-risum-nct-integration.test.ts`
  - `packages/shell/src/apps/charcard/__tests__/nct-stage-bridge.test.ts`
  - `packages/shell/src/apps/charcard/__tests__/nct-voice-clone-v02.test.ts`
  - `packages/shell/src/apps/charcard/__tests__/charcard-nct-stage-ui.test.tsx`

## 1. 개요

`.nct` (Naia Character Theme)는 캐릭터 AI 카드(`card.json`), 나이아 아바타(`avatar.nva` 또는 원격 `avatar_ref`), 무대 배경(`backgrounds/*`), 음성·BGM 프리셋(`audio/*`), 썸네일(`preview.*`)을 단일 ZIP 아카이브로 묶어 배포·공유하는 선언적 패키지 포맷이다.

```text
example-character.nct (ZIP archive)
├── manifest.json          # 필수: 포맷 버전("0.1"), 메타데이터, 아바타 선언/참조, 씬 목록
├── card.json              # 필수(entry_card 기본값): 캐릭터 카드 JSON (NaiaCharacterCard v1 또는 CCv2/v3)
├── avatar.nva             # 선택(단, avatar_ref와 둘 중 최소 하나 필수)
├── backgrounds/           # 선택: 무대 배경 이미지/영상
│   └── default.webp
├── audio/                 # 선택: audio-preset.json 및 BGM 리소스
│   └── audio-preset.json
└── preview.png            # 선택: 썸네일 (.png/.webp/.jpg)
```

## 2. 배포 모드별 용량 상한 및 Light/Full 아바타 정책

| 항목 | 앱스토어 배포 모드 (`mode: "store"`, 기본값) | 로컬 직접 공유 모드 (`mode: "local"`) |
| --- | --- | --- |
| 압축 `.nct` 크기 상한 | `50 MiB` (`52,428,800` bytes) | `300 MiB` (`314,572,800` bytes) |
| 전체 압축 해제 크기 상한 | `200 MiB` (`209,715,200` bytes) | `400 MiB` (`419,430,400` bytes) |
| 내장 아바타 정책 | `speech_tier: "light"` 내장 기본 (`45 MiB` 상한) | `light` / `full` 내장 허용 |
| Full 발화 아바타 처리 | `avatar_ref` (`https://` + 64-hex `sha256`) 외부 참조 필수 | 내장 또는 `avatar_ref` 모두 허용 |

- `"store"` 모드에서 `avatar_ref` 없이 `avatar.speech_tier === "full"`이거나 내장 아바타 크기가 `45 MiB` (`47,185,920` bytes)를 초과하면 `NCT_STORE_FULL_AVATAR_REQUIRES_REF`로 거부한다.

## 3. 보안 경계 (Fail-Closed)

1. **선언적 데이터 전용 (허용 확장자 화이트리스트)**:
   - 허용 확장자: `.json`, `.nva`, `.png`, `.jpg`, `.jpeg`, `.webp`, `.mp4`, `.webm`, `.ogg`, `.mp3`, `.wav`
   - 그 외 확장자(`.js`, `.mjs`, `.cjs`, `.ts`, `.html`, `.htm`, `.svg`, `.wasm`, `.sh`, `.bat`, `.ps1`, `.exe`, `.lua`, 확장자 없음 등)가 하나라도 포함되면 `NCT_DISALLOWED_FILE_TYPE`으로 즉시 거부한다.
2. **경로 탈출·중복 차단**:
   - `../`, `\`, 선두 `/`, Windows 드라이브 문자(`C:`), NUL 바이트(`\0`), 잘못된 UTF-8, 중복 경로(대소문자 충돌 포함)를 포함하면 `NCT_UNSAFE_PATH`로 거부한다.
3. **ZIP 폭탄·변조 차단**:
   - 엔트리 수 상한 `MAX_NCT_ENTRIES = 2000` (`NCT_TOO_MANY_ENTRIES`)
   - JSON 엔트리(`manifest.json`, `entry_card`, `audio_preset`) 개별 상한 `8 MiB` (`MAX_NCT_JSON_ENTRY_BYTES`)
   - 암호화 ZIP(bit 0 / bit 6 / method 99) → `NCT_ENCRYPTED_ZIP`
   - ZIP64(EOCD locator / sentinel / extra field `0x0001`) → `NCT_ZIP64_NOT_SUPPORTED`
   - 압축 방식은 Store(`0`)와 Deflate(`8`)만 허용하며, 추출 시 스트리밍 크기 제한 + CRC32 검증을 강제한다(`NCT_DECOMPRESSION_BOMB` / `NCT_CORRUPT_ZIP`).
4. **원격 참조(`avatar_ref`) 검증**:
   - `url`은 `https://` 스킴만 허용하고, `sha256`는 64자리 hex 문자열이어야 한다(`NCT_INVALID_AVATAR_REF`).
5. **참조 무결성 및 오디오 프리셋 검증**:
   - `manifest.avatar?.path`, `manifest.preview`, `manifest.default_background`, `manifest.audio_preset`, `manifest.scenes[].background`, `manifest.scenes[].bgm`, `audio_preset.bgm_path`가 모두 ZIP 엔트리에 실제 존재해야 한다(`NCT_MISSING_REFERENCED_ENTRY`).
   - `audio_preset.speech_rate`는 `[0.25, 4.0]`, `bgm_volume`은 `[0, 1]` 범위여야 한다(`NCT_INVALID_AUDIO_PRESET`).

## 4. 공개 API 요약

- `validateNctManifest(raw: unknown)`: `manifest.json` 스키마·필수 필드·`avatar_ref`·아바타 존재 여부 검증.
- `inspectNctPackageBytes(bytes: Uint8Array, options?: { mode?: "store" | "local" })`: 외부 의존성 없는 순수 JS ZIP Central Directory 파싱, 보안·용량·참조 무결성 검증, `manifest.json` / `entry_card` / `audio_preset` 선택적 추출 및 검증.

## 5. `land.naia.charcard` 종단 UI 임포트 연결 (`card-parser.ts` · `CharCardApp.tsx`)

1. **`parseCharacterCardBytes(bytes, fileName)`**:
   - `.nct` 확장자 입력을 `inspectNctPackageBytes(bytes, { mode: "local" })`로 검증한다(로컬 드래그앤드롭/파일 열기 경로, 압축 상한 `300 MiB`).
   - 검증 실패 시 `{ ok: false, code: "NCT_PARSE_FAILED", detail: res.code }`로 fail-closed 거부한다.
   - 검증 성공 시 `cardRawJson`을 `NaiaCharacterCard` v1(`meta.schema_version === "1.0"`) 또는 CCv2/CCv3 구조(`parseCharacterCardJsonText(..., "nct")`)로 정규화하여 `card`(`sourceFormat: "nct"`), `naiaCard`, `nctPackage`를 함께 반환한다.
2. **`CharCardApp.tsx` 및 `locales/messages.ts`**:
   - `handleFileImport`는 `.nct` 파일 크기 상한으로 `MAX_NCT_LOCAL_COMPRESSED_BYTES` (`300 MiB`)를 적용한다.
   - 파일 입력 `accept`에 `.nct`를 포함하고, 임포트 성공 시 테마 이름·씬 개수·발화 티어(`light`/`full`) 요약을 비침습 안내 배너(`data-testid="charcard-import-notice"`)로 표시한다.
   - `NCT_PARSE_FAILED`에 대한 한·영 사용자 오류 문구를 제공한다.

## 6. 통합 스테이지·씬 전환 브리지 (`nct-stage-bridge.ts`)

1. **스테이지 에셋 경로 검증 (`isSafeStageAssetPath`)**:
   - 배경·BGM·내장 아바타 상대 경로에 경로 탈출(`..`), 선두 `/` 또는 `~`, `\`, 드라이브 문자/스킴(`:`), ASCII 제어/NUL 문자, 허용 외 확장자(`.js`, `.html`, `.svg`, `.json`, 확장자 없음 등)가 포함되면 스테이지 바인딩 단계에서도 fail-closed로 차단한다.
   - 허용 스테이지 에셋 확장자: `.nva`, `.png`, `.jpg`, `.jpeg`, `.webp`, `.mp4`, `.webm`, `.ogg`, `.mp3`, `.wav`.
2. **초기 스테이지 상태 구성 (`createNctStageState`)**:
   - `InspectedNctPackage`와 `NaiaCharacterCard`로부터 불변 `NctStageState`를 생성한다.
   - Light 내장 아바타(`mode: "embedded"`)와 Full 원격 `avatar_ref`(`mode: "remote"`)를 `speechTier`와 함께 바인딩하고, `manifest.scenes` 우선 + `card.world.scenes` 보강(`id` 기준 중복 제거, 설명·미지정 필드 보완)으로 씬 목록을 구성한다.
3. **수동 씬 전환 (`selectNctScene`)**:
   - `sceneId` 지정 시 해당 씬의 `backgroundPath`/`bgmPath`로 불변 전환하며, 개별 씬에서 생략된 항목은 패키지 기본값(`defaultBackgroundPath`/`defaultBgmPath`)으로 폴백한다.
   - `sceneId === null`이면 활성 씬을 해제하고 기본 스테이지로 복귀한다.
   - 존재하지 않는 `sceneId` 요청 시 상태를 변경하지 않고 `{ ok: false, code: "NCT_SCENE_NOT_FOUND" }`를 반환한다.
4. **선언적 키워드 씬 매칭 (`matchSceneByKeywords`)**:
   - `new RegExp`·`eval`·`new Function`·`fetch`를 전혀 사용하지 않고 순수 대소문자 무시 부분 문자열(`toLowerCase().includes(...)`)로 결정적 매칭한다(ReDoS 원천 차단).
5. **`naia-app:context` 페이로드 빌더 (`buildNctAppContextPayload`)**:
   - `source: "nct-stage"`, 테마 메타데이터, 활성 씬(`id`/`name`/`description`), `personaSummary`, `lorebookEntryCount`, `avatarSpeechTier`, `audioPreset.voice_id`(`voiceId`)를 선언적 객체로 직렬화한다.

## 7. v0.2 제로샷 음성 클로닝 확장 (`audio-preset.json`)

기존 v0.1 `audio-preset.json`과 100% 하위 호환되며, `tts_mode`가 생략되거나 `"cloud_preset"`이면 `voiceClone: { ttsMode: "cloud_preset", hasEmbeddedVoiceRef: false, effectiveTtsMode: "cloud_preset" }`로 해석된다.

### 7.1 확장 필드 (`NctAudioPreset`)

| 필드 | 타입 | 필수 조건 | 설명 |
| --- | --- | --- | --- |
| `tts_mode` | `"cloud_preset" \| "zero_shot_clone"` | 선택 (기본 `"cloud_preset"`) | TTS 합성 모드 |
| `voice_ref_path` | `string` | 선택 (기본 `"audio/voice-ref.wav"`) | 레퍼런스 WAV 엔트리 경로(경로 안전 검사 적용) |
| `ref_sha256` | `string` (64-hex) | 레퍼런스 WAV 내장 시 필수 | 내장 WAV 바이트의 SHA-256 해시 |
| `fallback_voice` | `string` | `tts_mode === "zero_shot_clone"` 시 필수 | 레퍼런스 미포함/로컬 미연결 시 자동 폴백 음성 ID |
| `consent_at` | `string` (ISO-8601) | 레퍼런스 WAV 내장/옵트인 내보내기 시 필수 | 음성 권리 동의 시각 |
| `consent_scope` | `"self_voice" \| "authorized_third_party"` | 레퍼런스 WAV 내장/옵트인 내보내기 시 필수 | 음성 권리 동의 범위 |

### 7.2 레퍼런스 WAV 검증 및 자동 폴백 (Fail-Closed)

- **내장 레퍼런스 WAV 존재 시 (`inspectVoiceRefWavBytes` + SHA-256 + 동의 검증)**:
  - 크기 상한: `MAX_NCT_VOICE_REF_BYTES = 2 MiB` 초과 시 `NCT_VOICE_REF_TOO_LARGE`.
  - 권리 동의: 유효한 ISO-8601 `consent_at` 및 허용된 `consent_scope` 누락/무효 시 `NCT_VOICE_REF_MISSING_CONSENT`.
  - 무결성: `ref_sha256` 누락/형식 오류 또는 실제 바이트 SHA-256 불일치 시 `NCT_VOICE_REF_HASH_MISMATCH`.
  - 오디오 규격: RIFF/WAVE PCM(`audioFormat === 1`), mono(`1 ch`), `24000 Hz`, 길이 `3.0 ~ 15.0`초 범위 위반 시 `NCT_INVALID_VOICE_REF_AUDIO`.
  - 통과 시 `voiceClone.effectiveTtsMode = "zero_shot_clone"`, `hasEmbeddedVoiceRef = true`, `durationSec` 반환.
- **레퍼런스 WAV 미포함 시 (외부 공유 기본 제외본 수신자)**:
  - 오류 없이 통과(`ok: true`)하며 `voiceClone = { ttsMode: "zero_shot_clone", hasEmbeddedVoiceRef: false, effectiveTtsMode: "cloud_preset_fallback", fallbackVoice }`로 자동 폴백한다.

### 7.3 외부 공유 기본 제외(옵트인) 내보내기 (`prepareNctExportEntries`)

- **기본값 (`includeVoiceRef` 미지정 또는 `false`)**:
  - `entries`에서 `voice_ref_path`(기본 `"audio/voice-ref.wav"`) 엔트리를 제거하고, 출력 `audioPreset`에서 `ref_sha256`·`voice_ref_path`를 제거한다(`tts_mode`·`fallback_voice` 유지, `excludedVoiceRef: true`, 원본 배열/객체 불변).
- **명시적 옵트인 (`includeVoiceRef: true`)**:
  - `consent_at`과 `consent_scope`가 모두 유효한 경우에만 레퍼런스 음성을 포함하며(`excludedVoiceRef: false`), 누락/무효 시 `{ ok: false, code: "NCT_VOICE_REF_MISSING_CONSENT" }`로 fail-closed 거부한다.

## 8. CharCardApp 씬 전환 및 안전한 내보내기 UI

`packages/shell/src/apps/charcard/CharCardApp.tsx`는 `nct-stage-bridge.ts`와 `prepareNctExportEntries`를 다음과 같이 연결한다.

1. **`.nct` 임포트 시 스테이지 상태 자동 초기화**:
   - `handleFileImport`에서 `.nct` 임포트가 성공하고 `result.nctPackage`와 `result.naiaCard`가 존재하면 `createNctStageState(result.nctPackage, result.naiaCard)`로 카드별 인메모리 스테이지 상태를 초기화한다(기존 `persistImportedRecord`·`importNotice` 동작 유지, 카드 삭제 시 인메모리 상태 정리).
2. **비침습 수동 씬 전환 패널 (`data-testid="charcard-nct-stage-panel"`)**:
   - 선택된 카드의 인메모리 스테이지 상태에 씬이 1개 이상 존재할 때 렌더링한다.
   - 기본 스테이지 복귀 버튼(`data-testid="nct-scene-btn-default"`)과 각 씬 버튼(`data-testid="nct-scene-btn-<sceneId>"`)을 제공하며, 클릭 시 `selectNctScene`으로 불변 전환 후 활성 씬·활성 배경(`activeBackgroundPath`)·활성 BGM(`activeBgmPath`)·발화 티어(`light`/`full`) 요약을 갱신한다.
   - 씬 전환 시 `buildNctAppContextPayload(nextState, naiaCard)`로 최신 컨텍스트 요약을 생성하며, 외부 `postMessage` 브리지가 연결된 경우 기존 `naia-app:context` 채널을 오염시키지 않는 별도 선택 채널(`naia-app:nct-stage-context`)로 전달한다.
3. **외부 공유 기본 제외(옵트인) 검증 UI**:
   - 체크박스(`data-testid="nct-export-include-voice-ref"`, 기본값 `false` 미체크)와 검증 버튼(`data-testid="nct-export-prepare-btn"`)·상태 출력(`data-testid="nct-export-status"`)을 제공한다.
   - 기본값(`false`)으로 검증하면 `prepareNctExportEntries`가 `voice-ref.wav`를 제외(`excludedVoiceRef: true`)하고 안전 공유 준비 안내를 표시한다.
   - 옵트인(`true`) 시 유효한 `consent_at`·`consent_scope`가 있으면 포함 허용 안내를, 동의 메타데이터가 없거나 무효하면 `NCT_VOICE_REF_MISSING_CONSENT` fail-closed 차단 안내를 표시한다.
