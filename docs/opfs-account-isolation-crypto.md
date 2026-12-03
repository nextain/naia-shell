# `naia-shell` 계정별 OPFS 경로 격리 및 WebCrypto(`AES-256-GCM`) 암호화 계약

- 작성일: 2026-12-03
- 대상 모듈:
  - `packages/shell/src/lib/web-runtime/opfs-account-scope.ts`
  - `packages/shell/src/lib/web-runtime/opfs-crypto.ts`
- 테스트 스위트:
  - `packages/shell/src/lib/web-runtime/__tests__/opfs-account-crypto.test.ts`

## 1. 목적 및 범위

공용 PC 및 다중 계정 브라우저 환경에서 사용자별 OPFS 작업공간을 계정 단위로 물리 격리하고, 저장 파일을 표준 WebCrypto `AES-256-GCM`으로 암복호화하는 순수 Web/ES 코어 계약을 정의한다. 본 문서는 1단계 공통 코어 모듈 계약을 다루며, 워커/UI 연동(`agent-worker.ts` 등)은 후속 단계에서 본 코어 API를 소비한다.

## 2. 계정별 OPFS 디렉터리 격리 레이아웃

```text
<OPFS root>/
└── .naia-accounts/
    ├── guest/                 # 미로그인(null / undefined / 빈 문자열 / 공백)
    ├── acct_<32hex>/          # 로그인 계정 A (SHA-256 앞 16바이트 소문자 hex)
    └── acct_<32hex>/          # 로그인 계정 B
```

### 2.1 스코프 키 규칙 (`deriveAccountScopeKey`)
- 입력 `accountId`(이메일, 사용자 UUID, slug 등)를 `trim().toLowerCase()`로 정규화한다.
- 입력이 `null`, `undefined`, 빈 문자열 또는 공백만 포함하는 경우 고정 문자열 `"guest"`를 반환한다.
- 그 외 모든 입력은 WebCrypto `SHA-256` 해시 결과의 앞 16바이트(소문자 32 hex자)를 추출해 `acct_<32hex>` 형식으로 반환한다.
- 보장 사항:
  - **결정론**: 대소문자·앞뒤 공백만 다른 동일 계정은 항상 동일한 스코프 키로 매핑된다.
  - **원문 비노출**: 이메일 주소·특수문자 등이 OPFS 디렉터리명에 노출되지 않는다.
  - **경로 이탈 차단**: `../admin`, `a/b\c` 같은 경로 조작 입력도 해시로 치환되며 `^(?:guest|acct_[0-9a-f]{32})$` 패턴을 통과한 키만 디렉터리 접근에 사용된다.

### 2.2 루트 해석 및 스코프 초기화 (`resolveAccountOpfsRoot`, `clearAccountOpfsScope`)
- `resolveAccountOpfsRoot(root, accountId, opts)`:
  - `<root>/.naia-accounts/<scopeKey>` 핸들을 반환한다(`opts.create` 기본값 `true`).
  - 서로 다른 `accountId`는 물리적으로 분리된 하위 디렉터리를 사용한다.
- `clearAccountOpfsScope(root, accountId)`:
  - 로그아웃·초기화 시 지정된 계정의 `<scopeKey>` 디렉터리만 `removeEntry(scopeKey, { recursive: true })`로 삭제한다.
  - `.naia-accounts` 또는 해당 계정 디렉터리가 없으면 예외를 전파하지 않고 `false`를 반환한다.
  - `NotFoundError` 외의 I/O 오류는 그대로 전파(fail-closed)한다.

## 3. `NAIAENC1` 바이너리 엔벨로프 포맷 (`opfs-crypto.ts`)

| 오프셋 | 크기 | 필드 | 설명 |
| --- | --- | --- | --- |
| `0..7` | 8 B | Magic | ASCII `"NAIAENC1"` (`4E 41 49 41 45 4E 43 31`) |
| `8` | 1 B | Version | 포맷 버전 `0x01` (향후 알고리즘 교체를 위한 crypto agility 버전 바이트) |
| `9..20` | 12 B | IV | 매 암호화 호출마다 `crypto.getRandomValues(new Uint8Array(12))`로 생성한 96-bit 랜덤 IV |
| `21..N-1` | `>= 16 B` | Ciphertext + Tag | `AES-256-GCM` 암호문 + 128-bit(16 B) GCM 인증 태그 |

- **최소 페이로드 길이**: `8 + 1 + 12 + 16 = 37` 바이트(평문 0바이트 포함).
- **키 유도 (`deriveOpfsAesKey`)**:
  - `PBKDF2-HMAC-SHA-256` (기본 `100_000` iterations, 테스트/정책 오버라이드 가능) → `AES-GCM` 256-bit `CryptoKey`.
  - `extractable: false`, usages `["encrypt", "decrypt"]`.
- **보안 정책 정합성**:
  - 저장 데이터 암호화에 표준 `AES-256-GCM` AEAD를 사용하며 자체 암호(custom crypto)를 구현하지 않는다.
  - 버전 바이트(`0x01`)를 통해 향후 포맷·알고리즘 업그레이드 시 다운그레이드 없이 전환 가능하다.
  - 키 교환/서명은 본 저장 계층 모듈 범위에 포함되지 않는다(대칭 at-rest 암호화 전용).

## 4. Fail-Closed 규칙

`decryptOpfsBytes(payload, key, aad)`는 아래 조건 중 하나라도 위반하면 평문 폴백 없이 즉시 `OpfsCryptoError`를 throw한다.

| 조건 | 에러 코드 (`OpfsCryptoError.code`) |
| --- | --- |
| 입력 타입 오류 (`Uint8Array` 아님 등) | `INVALID_INPUT` |
| 매직 헤더 불일치 (`"NAIAENC1"` 아님) | `INVALID_MAGIC` |
| 지원하지 않는 버전 바이트 (`!== 0x01`) | `UNSUPPORTED_VERSION` |
| 37바이트 미만 잘린 페이로드 | `TRUNCATED_PAYLOAD` |
| 암호문/태그/IV 1바이트 이상 변조, 잘못된 키, 잘못된/누락된 AAD | `DECRYPTION_FAILED` |
| WebCrypto API 미지원 | `CRYPTO_UNAVAILABLE` |

## 5. 기존 미암호화 OPFS 파일 마이그레이션 판별 (`isEncryptedOpfsPayload`)

- `isEncryptedOpfsPayload(bytes)`는 다음 3가지 조건을 모두 만족할 때만 `true`를 반환한다:
  1. `bytes instanceof Uint8Array`
  2. `bytes.byteLength >= 37`
  3. 바이트 `0..7`이 `"NAIAENC1"`이고 바이트 `8`이 `0x01`
- 기존 평문 파일(마이그레이션 전 OPFS 데이터)은 `false`로 판별되며, 상위 호출자는 명시적 마이그레이션 경로에서만 평문 읽기 → 암호화 재저장을 수행할 수 있다. `decryptOpfsBytes` 자체는 절대 평문으로 폴백하지 않는다.

## 6. 회귀 테스트 목록

테스트 파일: `packages/shell/src/lib/web-runtime/__tests__/opfs-account-crypto.test.ts`

1. **계정 스코프 키 결정론·정규화·비노출**: `User@Example.COM`과 `  user@example.com \n`이 동일한 `acct_<32hex>`로 변환되며 이메일 원문이 포함되지 않음 검증.
2. **미로그인 폴백**: `""`, 공백 문자열, `null`, `undefined`가 `"guest"`로 매핑됨 검증.
3. **경로 이탈 입력 격리**: `../admin`, `a/b\c`가 안전한 `acct_<32hex>`로 해시됨 검증.
4. **메모리 OPFS 핸들 계정 격리 및 선택 삭제**: 계정 A·B 독립 쓰기/격리, `.naia-accounts/<scopeKey>` 레이아웃 확인, `clearAccountOpfsScope(A)` 호출 시 B 데이터 보존 및 부재 계정 삭제 시 `false` 반환 검증.
5. **`AES-256-GCM` 암복호화 왕복**: `extractable: false` 256-bit 키 확인, 빈 바이트(37B)·UTF-8 한글(AAD 포함)·128 KiB 바이너리 왕복 검증.
6. **랜덤 IV 고유성**: 동일 평문 2회 암호화 시 서로 다른 12B IV 및 암호문 생성 검증.
7. **Fail-Closed 검증**: 암호문/태그 1바이트 변조, IV 1바이트 변조, 잘못된 키, 잘못된/누락된 AAD, 36바이트 잘린 페이로드, 잘못된 매직, 잘못된 버전 모두 `OpfsCryptoError` throw 검증.
8. **마이그레이션 판별**: `isEncryptedOpfsPayload`가 평문·빈 버퍼·36B 잘린 버퍼·잘못된 버전에 대해 `false`, 정상 `NAIAENC1` v1 페이로드에 대해 `true` 반환 검증.
