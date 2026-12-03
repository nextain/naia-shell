# NVA 발화 티어 계약 (`D17-rev1` 경량 발화 · Light Speech Tier)

- 상태: 승인 확정 (`D17-rev1`, 2026-12-03)
- 구현 모듈: `packages/shell/src/lib/avatar/nva-speech/speech-tier-schema.ts`
- 회귀 테스트: `packages/shell/src/lib/avatar/nva-speech/__tests__/speech-tier-schema.test.ts`, `packages/shell/src/lib/avatar/nva-speech/__tests__/canonical-speech.test.ts`

---

## 1. 목적 및 불변 조건 (Invariants)

1. **Full 정본 경로 무폴백 불변 조건**:
   - `.nva` 매니페스트에 `speech_tier`가 누락된 기존 정본 번들은 `resolveNvaSpeechTier()`가 `"full"`로 해석하여 100% 하위 호환을 유지한다.
   - `speech_tier === "full"` 번들은 어떤 오류 상황에서도 절대 `"light"` 경로로 묵시적 폴백하지 않는다.
   - 허용되지 않은 값(`"full"` / `"light"` 외의 문자열, `null`, 숫자, 객체 등)은 기본값으로 치환하지 않고 즉시 예외를 발생시켜 거부한다.
2. **명시적 Light 티어 격리**:
   - `speech_tier === "light"`가 명시적으로 선언된 번들만 `NvaLightSpeechManifest`(`speech_light/mouth_map.json` + 6개 프레임 `closed, a, i, u, e, o`)를 사용할 수 있다.
   - Full 경로의 SoT 3 / SoT 8 회귀 검사(`canonical-speech.test.ts`)는 그대로 유지한다.

---

## 2. 스키마 계약

### 2.1 `NvaSpeechTier`

```ts
export type NvaSpeechTier = "full" | "light";
```

- `resolveNvaSpeechTier(manifest)`:
  - `manifest == null || manifest.speech_tier === undefined` → `"full"`
  - `manifest.speech_tier === "full" | "light"` → 해당 값 반환
  - 그 외 값 → `Error("Invalid NVA speech_tier: ...")` 발생

### 2.2 `NvaLightSpeechManifest`

```ts
export interface NvaLightSpeechManifest {
  version: 1;
  frames: Record<"closed" | "a" | "i" | "u" | "e" | "o", string>;
  openness_scores: Record<"a" | "i" | "u" | "e" | "o", number>;
  anchor_box: { x: number; y: number; w: number; h: number };
}
```

- `parseNvaLightSpeechManifest(raw)`:
  - `version === 1` 필수.
  - `frames`는 6개 키(`closed, a, i, u, e, o`) 모두 존재해야 하며, 각 값은 `isSafeLightAssetRelativePath()`를 통과하는 안전한 상대 경로여야 한다.
  - `openness_scores`는 5개 모음(`a, i, u, e, o`) 모두 유한한 0 이상 숫자여야 한다.
  - `anchor_box`는 유한한 숫자 `x >= 0`, `y >= 0`, `w > 0`, `h > 0`이어야 한다.

### 2.3 상대 경로 안전 규칙 (`isSafeLightAssetRelativePath`)

다음 패턴은 모두 거부한다:
- 빈 문자열, 앞뒤 공백, 제어 문자(`0x00`~`0x1F`, `0x7F`)
- 경로 탈출 세그먼트(`..`, `.`) 및 빈 세그먼트(`//`)
- 절대 경로(`/` 시작, `~` 시작, 드라이브 문자 `C:`)
- URL 프로토콜(`http:`, `https:`, `file:`, `data:`, `javascript:` 등)
- 백슬래시(`\`) 및 URL 인코딩 탈출(`%2e`, `%2f`, `%5c`)

---

## 3. 닫힌 입 방지 검증 게이트 (`D23` 회귀 차단)

- `validateLightMouthOpennessGate(manifest, minOpennessDelta = 0.08)`:
  - `minOpennessDelta`는 유한한 양수(`> 0`)여야 한다.
  - `a, i, u, e, o` 5개 모음의 `openness_scores`가 모두 `minOpennessDelta` 이상이어야 한다. 하나라도 미달이면 `ok: false`, `failedVowels`에 해당 모음을 기록하고 `closed_mouth_below_threshold` 위반을 반환한다.
  - 6개 프레임 경로와 `anchor_box`, `version`도 함께 검증한다.
- `assertLightMouthOpennessGate(manifest, minOpennessDelta = 0.08)`:
  - `validateLightMouthOpennessGate` 결과가 `ok: false`이면 위반 요약을 담아 예외를 발생시킨다.

---

## 4. UI 명시 배지 규칙 (`getSpeechTierBadgeLabel`)

| `tier` | `locale` | 반환값 |
| --- | --- | --- |
| `"full"` | 모든 로케일 | `null` (배지 미표시) |
| `"light"` | `"ko"`, `"ko-KR"` 등 `ko*` | `"축약 발화 (Light)"` |
| `"light"` | `"en"`, `"en-US"` 등 기타 로케일 | `"Light Speech"` |
| 잘못된 런타임 값 | 모든 로케일 | `Error` 발생 |

- 스튜디오 상세 카드와 `naia-shell` 아바타 선택기에서 `"light"` 티어 아바타는 항상 위 배지를 노출하며, 원클릭 Full 업그레이드(`POST /api/studio/avatars/{id}/speech-set-jobs`) 경로와 함께 사용한다.

---

## 5. `canonical-speech.test.ts` 예외 범위

- `packages/shell/src/lib/avatar/nva-speech/__tests__/canonical-speech.test.ts`는 기존 SoT 3 / SoT 8 정적 검사를 그대로 유지한다.
- `lib/avatar/nva-speech/speech-tier-schema.ts` 파일에 한해 `openness` / `mouthOpenness` 게이트 식별자만 예외 허용하며, 캔버스 입 그리기 프리미티브(`drawMouth`, `.ellipse(`, `quadraticCurveTo`, `bezierCurveTo` 등) 및 음량 임계치·근사·talking 루프는 이 파일에서도 계속 금지한다.
