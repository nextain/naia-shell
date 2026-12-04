# 스튜디오 제로샷 음성 클로닝 라우터 및 레퍼런스 등록 계약 (트랙 5)

- 근거 기획: `docs/common/naia/studio-light-speech-app-charai-plan-20261203.md` (§5.1~§5.5)
- 연계 포맷: `.nct` v0.2 (`packages/shell/src/apps/charcard/nct-package.ts` — `inspectVoiceRefWavBytes`, `prepareNctExportEntries`)
- 구현 모듈:
  - `packages/shell/src/lib/voice/zero-shot-clone-router.ts` (`resolveZeroShotTtsRoute`, `synthesizeZeroShotSpeech`, `normalizeVoiceRefAudioToWav24kMono`, `analyzeVoiceRefPcmQuality`, `buildStudioVoiceRefDraft`, `setActiveStudioVoiceRefDraft`, `getActiveStudioVoiceRefPreset`)
  - `packages/shell/src/lib/tts/synthesize.ts` (`synthesizeTts` `zeroShotPreset` 경로 연동)
  - `packages/shell/src/lib/tts/sentence-pipeline.ts` (활성 스튜디오 제로샷 프리셋을 `sendSentence`/`prefetchSentence` → `synthesizeTts` 프로덕션 경로로 전달)
  - `packages/shell/src/components/StudioVoiceRefPanel.tsx`
  - `packages/shell/src/components/StudioApp.tsx` 및 `packages/shell/src/apps/studio/index.tsx` (헤더 토글·`StudioVoiceRefPanel` 마운트·드래프트 영속화 및 `fallbackVoice` 연동)
- 회귀 테스트:
  - `packages/shell/src/lib/voice/__tests__/zero-shot-clone-router.test.ts`
  - `packages/shell/src/components/__tests__/StudioVoiceRefPanel.test.tsx`
  - `packages/shell/src/components/__tests__/StudioApp.test.tsx`
  - `packages/shell/src/apps/studio/__tests__/studio-registration.test.tsx`
  - `packages/shell/src/lib/tts/__tests__/sentence-pipeline.test.ts`
  - `packages/shell/src/lib/tts/__tests__/synthesize.test.ts`

---

## 1. 핵심 불변 조건 (Invariants)

1. **Loopback 전용 로컬 VoxCPM2 경계 (Fail-Closed)**:
   - `isAllowedLoopbackVoxCpm2Url()`는 `http://127.0.0.1:<port>`, `http://localhost:<port>`, `http://[::1]:<port>` 형태의 평문 HTTP loopback 오리진만 허용한다.
   - 비-loopback 호스트, `https:`/`file:` 등 타 스킴, 자격 증명 포함 URL, 쿼리/프래그먼트/임의 경로 포함 URL은 프로브/네트워크 호출 자체를 수행하지 않고 즉시 `"cloud_fallback"`으로 fail-closed 전환한다.
2. **무음 정지 금지 (자동 클라우드 폴백 · 발화 실패 폴백 포함)**:
   - `resolveZeroShotTtsRoute()`는 모든 분기에서 비어 있지 않은 보이스(`fallback_voice` → `voice_id` → 로케일 기본 DragonHD 보이스 `"ko-KR-SunHi:DragonHDLatestNeural"`)를 보장한다.
   - `tts_mode === "zero_shot_clone"`이더라도 `hasEmbeddedVoiceRef === true` 또는 비어 있지 않은 `voice_ref_path`/`ref_sha256`가 없으면 fail-closed로 `"cloud_preset"`(`"missing_embedded_voice_ref"`)을 선택한다.
   - `synthesizeZeroShotSpeech()`는 로컬 VoxCPM2(`http://127.0.0.1:22620`) 헬스 정상 시에도 `referenceAudioBase64`가 누락·비어 있거나(`"missing_reference_audio"`), 디코딩된 바이트의 SHA-256이 `preset.ref_sha256`과 불일치하면(`"reference_audio_sha256_mismatch"`) 로컬 엔진을 호출하지 않고 즉시 `"cloud_fallback"`으로 fail-closed 전환한다.
   - 검증 통과 시 `POST /v1/audio/speech`에 `reference_audio_base64`와 검증된 `reference_sha256`을 전달해 발화하며, `/health` 통과 후 `POST /v1/audio/speech`가 실패(HTTP 비-2xx·빈 응답·타임아웃·네트워크 오류)해도 즉시 `"cloud_fallback"`(`"local_voxcpm2_speech_failed"`)로 자동 전환한다.
   - 셸 표준 TTS 파이프라인(`sentence-pipeline.ts` → `synthesizeTts()`)은 `getActiveStudioVoiceRefPreset()`에 `tts_mode === "zero_shot_clone"` 프리셋이 활성화되어 있으면 `zeroShotPreset`을 전달한다.
   - `synthesizeTts()`는 **클라우드 폴백 가능 provider(`"nextain"`, `"edge"`)일 때만** `zeroShotPreset` 분기(`synthesizeZeroShotSpeech()`)를 타며, 로컬 전용 provider(`"naia-local-voice"`, `"vllm"`)나 미지원 provider는 `zeroShotPreset`을 무시하고 기존 provider switch로 직행해 과금형 클라우드 게이트웨이로 폴백/유출되지 않는다.
   - 클라우드 폴백 경로가 실행된 경우 `synthesizeZeroShotSpeech()`는 `cloudResult`를 그대로 보존하며, `synthesizeTts()`는 `audioBase64`뿐 아니라 `visemes`·`speechPlan`·`costUsd` 등 `SynthesizeResult` 전체 필드를 손실 없이 반환한다.
3. **레퍼런스 음성 전처리·품질 검증·권리 동의·기본 제외 (`.nct` v0.2 호환)**:
   - `normalizeVoiceRefAudioToWav24kMono()`는 `.wav`/`.mp3` 업로드 및 마이크 녹음 블롭을 **24kHz mono 16-bit PCM WAV**로 정규화하고, `inspectVoiceRefWavBytes()`로 **3~15초, ≤ 2 MiB** 규격을 검증하며, `analyzeVoiceRefPcmQuality()`로 과다 무음(`NCT_VOICE_REF_SILENT`) 및 피크 클리핑(`NCT_VOICE_REF_CLIPPING`)을 거부한다.
   - `buildStudioVoiceRefDraft()`는 `consentConfirmed !== true`, 잘못된 `consent_scope`, 유효하지 않은 ISO-8601 `consent_at`을 `NCT_VOICE_REF_MISSING_CONSENT`로 fail-closed 거부하고 외부 공유 기본값 `includeVoiceRef: false`를 적용한다.

---

## 2. 라우팅 계약 (`resolveZeroShotTtsRoute`)

| 입력 조건 | 반환 `target` | 반환 `reason` | 비고 |
| --- | --- | --- | --- |
| `tts_mode !== "zero_shot_clone"` | `"cloud_preset"` | `"preset_cloud_mode"` | 로컬 프로브 생략 |
| `effectiveTtsMode === "cloud_preset_fallback"` 또는 `hasEmbeddedVoiceRef === false` 또는 레퍼런스 메타 미포함 | `"cloud_preset"` | `"missing_embedded_voice_ref"` | fail-closed(외부 공유 수신자 등) |
| `localBaseUrl`이 비-loopback | `"cloud_fallback"` | `"non_loopback_url_rejected"` | 프로브 미호출(fail-closed) |
| loopback 헬스 정상 (`GET /health` 2xx) | `"local_voxcpm2"` | `"local_voxcpm2_healthy"` | `speechEndpoint: ${baseUrl}/v1/audio/speech` |
| loopback 헬스 `false` / 비-2xx | `"cloud_fallback"` | `"local_voxcpm2_unhealthy"` | `fallback_voice` 사용 |
| loopback 헬스 타임아웃(`AbortError`) | `"cloud_fallback"` | `"local_voxcpm2_timeout"` | 기본 1500ms |
| loopback 프로브 네트워크 예외 | `"cloud_fallback"` | `"local_voxcpm2_error"` | `fallback_voice` 사용 |
| loopback `POST /v1/audio/speech` 실패 | `"cloud_fallback"` | `"local_voxcpm2_speech_failed"` | `synthesizeZeroShotSpeech` 자동 폴백 |
| `referenceAudioBase64` 누락/빈 값/디코딩 불가 | `"cloud_fallback"` | `"missing_reference_audio"` | 로컬 호출 없이 fail-closed |
| `referenceAudioBase64` SHA-256 ≠ `preset.ref_sha256` | `"cloud_fallback"` | `"reference_audio_sha256_mismatch"` | 로컬 호출 없이 fail-closed |

---

## 3. 스튜디오 레퍼런스 UI 계약 (`StudioVoiceRefPanel` & `StudioApp`)

- `StudioApp` 헤더의 `🎙️ 레퍼런스 음성` 토글 버튼으로 `StudioVoiceRefPanel`을 마운트/해제하며, 드래프트 준비 시 `<output>` 상태 배너를 갱신한다.
- 명시적 인라인 `style`만 사용하며 Tailwind 유틸리티 클래스에 의존하지 않는다.
- `.wav`/`.mp3` 파일 업로드 및 WebKitGTK 안전 마이크 녹음(`startRefRecording`)을 모두 지원하며, 업로드·녹음 직후 24kHz mono PCM WAV 정규화·무음/클리핑 검증·SHA-256 계산을 수행한다.
- 검증 통과 후 테스트 문장 1회 미리듣기 합성(`synthesizeZeroShotSpeech`)으로 로컬 VoxCPM2 또는 클라우드 폴백 결과를 확인할 수 있다.
- 권리 동의 체크박스 미체크 시 외부 `.nct` 공유 옵트인 토글이 비활성화(`disabled`)되며, `buildStudioVoiceRefDraft` 실패 시 `role="alert"`로 오류 상세를 표시하고 `onDraftChange(null)`을 호출한다.
