# `naia-shell` 계정별 OPFS 경로 격리 및 WebCrypto(`AES-256-GCM`) 암호화 계약

- 작성일: 2026-12-03
- 대상 모듈:
  - `packages/shell/src/lib/web-runtime/opfs-account-scope.ts`
  - `packages/shell/src/lib/web-runtime/opfs-crypto.ts`
  - `packages/shell/src/lib/web-runtime/opfs-encrypted-store.ts`
  - `packages/shell/src/lib/web-runtime/opfs-session-key.ts`
  - `packages/shell/web-worker/opfs-compaction-state.ts`
  - `packages/shell/web-worker/web-memory-knowledge-tools.ts`
  - `packages/shell/web-worker/agent-worker.ts`
  - `packages/shell/web-worker/create-agent-worker.ts`
  - `packages/shell/src/lib/web-runtime/opfs-account-session-bus.ts`
  - `packages/shell/src/lib/web-runtime/agent-bridge.ts`
  - `packages/shell/src/lib/web-runtime/web-auth.ts`
- 테스트 스위트:
  - `packages/shell/src/lib/web-runtime/__tests__/opfs-account-crypto.test.ts`
  - `packages/shell/src/lib/web-runtime/__tests__/opfs-encrypted-store.test.ts`
  - `packages/shell/src/lib/web-runtime/__tests__/opfs-session-key.test.ts`
  - `packages/shell/web-worker/__tests__/opfs-worker-encrypted-wiring.test.ts`
  - `packages/shell/web-worker/__tests__/agent-worker-account-session.test.ts`
  - `packages/shell/src/lib/web-runtime/__tests__/opfs-auth-bridge-lifecycle.test.ts`

## 1. 목적 및 범위

공용 PC 및 다중 계정 브라우저 환경에서 사용자별 OPFS 작업공간을 계정 단위로 물리 격리하고, 저장 파일을 표준 WebCrypto `AES-256-GCM`으로 암복호화하는 순수 Web/ES 코어 계약(1단계), 계정 격리 암호화 파일 스토어 계약(2단계), 계정별 `.salt`·`CryptoKey` 캐시 및 로그아웃/초기화 수명주기를 관리하는 세션 키 수명주기 관리자 계약(3단계), 웹 워커 Compaction 상태·기억·지식 저장소의 선택적 암호화 백엔드 연결 계약(4단계), 웹 워커 계정 세션 키 제어 메시지(`naia-agent-account-session`) 프로토콜 및 워커 핸들 제어 메서드 계약(5단계), 그리고 웹 로그인·로그아웃(`web-auth.ts`)과 에이전트 워커 브리지(`agent-bridge.ts`)의 수명주기 자동 연동 계약(6단계)을 정의한다.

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

## 6. 계정 격리 암호화 OPFS 파일 스토어 (`opfs-encrypted-store.ts`, 2단계)

1단계 코어(`opfs-account-scope.ts`, `opfs-crypto.ts`) 위에 웹 워커·설정·작업공간·Compaction 상태 등 상위 서비스가 직접 호출할 수 있는 파일 스토어 추상화 계층을 제공한다.

### 6.1 경로 정규화 및 이탈 차단 (`normalizeScopedRelPath`)
- `normalizeScopedRelPath(relPath: string): string[]`:
  - 상대 경로를 `/` 기준으로 분해하여 안전한 경로 세그먼트 배열을 반환한다.
  - 빈 문자열, 선행/후행 `/`, 빈 세그먼트(`//`), `.`, `..`, 백슬래시(`\`), 널 바이트(`\0`)를 엄격 차단하고 명시적 `Error`를 throw한다.

### 6.2 스토어 API (`makeEncryptedAccountOpfsStore`)
```ts
makeEncryptedAccountOpfsStore({
  getRoot: () => Promise<FileSystemDirectoryHandle>,
  accountId?: string | null,
  key: CryptoKey,
  aadPrefix?: string,            // 기본값: "naia-opfs-v1"
  autoMigratePlaintext?: boolean // 기본값: false
})
```
- 모든 파일 접근은 `resolveAccountOpfsRoot(await getRoot(), accountId)` 아래(`.naia-accounts/<scopeKey>/`)로 엄격 제한된다.
- 제공 메서드:
  - `writeBytes(relPath, plaintext)` / `writeText(relPath, text)`: 필요한 중간 디렉터리를 생성한 뒤 `encryptOpfsBytes(bytes, key, aad)`로 암호화하여 저장(`createWritable → write → close`, 실패 시 best-effort `abort()`).
  - `readBytes(relPath)` / `readText(relPath)`:
    - 파일 또는 상위 디렉터리 부재(`NotFoundError`) 시 `null` 반환.
    - 디스크 바이트가 `isEncryptedOpfsPayload(raw) === true`이면 `decryptOpfsBytes(raw, key, aad)`로 복호화(변조·오키·암호문 바꿔치기 시 `OpfsCryptoError` throw, 평문 폴백 금지).
    - 미암호화 평문이면 평문 바이트를 반환하며, `autoMigratePlaintext === true`인 경우 best-effort로 동일 경로에 `NAIAENC1` 암호문으로 재저장한다(재저장 실패가 읽기를 깨지 않음).
  - `exists(relPath): Promise<boolean>`: 파일 존재 여부 확인(`NotFoundError` 시 `false`).
  - `deleteFile(relPath): Promise<boolean>`: 파일 삭제(미존재 시 `false`).
  - `clearAccount(): Promise<boolean>`: `clearAccountOpfsScope`로 해당 계정 스코프 디렉터리만 선택 삭제.

### 6.3 파일별 경로 바인딩 AAD 규격
- 각 파일의 암호화·복호화 AAD는 아래 UTF-8 바이트 시퀀스로 고정 바인딩된다:
  ```text
  UTF-8("${aadPrefix ?? "naia-opfs-v1"}:${scopeKey}:${normalizedRelPath}")
  ```
- 동일 키를 사용하더라도 한 파일(`a.txt`)의 암호문을 다른 경로(`b.txt`)나 다른 계정 디렉터리(`.naia-accounts/<otherScope>/a.txt`)로 복사해 바꿔치기(ciphertext swap)하면 GCM 인증 태그 검증이 실패하여 `OpfsCryptoError(DECRYPTION_FAILED)`로 즉시 차단된다.

## 7. 계정별 OPFS 세션 키 수명주기 관리자 (`opfs-session-key.ts`, 3단계)

로그인·로그아웃·초기화(`[Settings > Reset]` / 공용 PC 종료) 흐름이 계정별 16바이트 `.salt`, `AES-256-GCM` `CryptoKey`, `EncryptedAccountOpfsStore` 인스턴스를 안전하게 생성·캐시·폐기할 수 있도록 수명주기 관리 계층을 제공한다.

### 7.1 계정별 `.salt` 16바이트 규격 및 Fail-Closed 정책 (`getOrCreateAccountSalt`)
- 경로: `.naia-accounts/<scopeKey>/.salt` (`OPFS_ACCOUNT_SALT_FILE = ".salt"`, `OPFS_ACCOUNT_SALT_BYTES = 16`).
- 동작:
  - `.salt`가 존재하고 길이가 정확히 **16바이트**이면 기존 솔트를 그대로 재사용한다.
  - `.salt`가 미존재(`NotFoundError`)이면 `crypto.getRandomValues(new Uint8Array(16))`으로 생성한 뒤 `createWritable → write → close`로 영속화한다(쓰기 실패 시 best-effort `writable.abort()` 후 예외 전파).
  - `.salt`가 존재하지만 길이가 **16바이트가 아니면**(`!== 16`) 임의 재생성으로 기존 암호문을 영구 복구 불가 상태로 덮어쓰지 않고 즉시 `OpfsCryptoError("INVALID_INPUT")`로 **fail-closed** 차단한다.

### 7.2 세션 키 수명주기 API (`makeAccountOpfsSessionManager`)
```ts
makeAccountOpfsSessionManager({
  getRoot: () => Promise<FileSystemDirectoryHandle>,
  iterations?: number,           // 기본값: OPFS_CRYPTO_DEFAULT_PBKDF2_ITERATIONS (100_000)
  aadPrefix?: string,            // 기본값: "naia-opfs-v1"
  autoMigratePlaintext?: boolean // 기본값: false
})
```
- `openAccountStore(accountId, secret)`:
  - `deriveAccountScopeKey(accountId)` 단위로 인메모리 캐시를 유지하며, 시크릿 원문 대신 `SHA-256` 지문을 비교해 동일 계정+동일 시크릿이면 `CryptoKey`와 스토어를 재사용하고, 다른 시크릿이면 키를 재유도한다.
  - `getOrCreateAccountSalt` → `deriveOpfsAesKey(secret, salt, iterations)` → `makeEncryptedAccountOpfsStore` 순으로 초기화한다.
  - 동일 계정의 동시 `openAccountStore` 호출은 계정별 in-flight Promise 공유·직렬화를 통해 `.salt` 생성 레이스를 방지한다.
- `lockAccount(accountId)`: 해당 계정의 인메모리 키·스토어 캐시를 즉시 폐기하고 세대 카운터를 증가시켜 진행 중이던 open의 뒤늦은 캐시 적재를 차단한다(일반 로그아웃용).
- `lockAll()`: 모든 계정의 인메모리 키·스토어 캐시를 즉시 폐기한다.
- `wipeAccount(accountId)`: `lockAccount(accountId)`로 메모리 캐시를 폐기하고 진행 중인 open을 정리한 뒤 `clearAccountOpfsScope(root, accountId)`를 호출해 계정 OPFS 파일과 `.salt`를 함께 완전 삭제한다(`[Settings > Reset]` / 공용 PC 로그아웃용).

## 8. 웹 워커 Compaction·기억·지식 선택적 암호화 백엔드 연결 (4단계)

로그인 계정 세션 키가 활성화된 환경에서 웹 워커의 대화 압축 상태 및 개인 기억·지식 저장소를 계정별 격리 + `AES-256-GCM`(`NAIAENC1`) 암호화로 저장·복원하도록 선택적 `getEncryptedStore` 주입 계약을 제공한다(`getEncryptedStore` 미지정 또는 `null` 반환 시 기존 미암호화 OPFS 경로 100% 하위 호환 유지).

### 8.1 Compaction 상태 영속 (`packages/shell/web-worker/opfs-compaction-state.ts`)
- 시그니처: `makeOpfsCompactionStateStore(getRoot, opts?: { getEncryptedStore?: () => Promise<EncryptedAccountOpfsStore | null> })`
- 동작:
  - `getEncryptedStore`가 유효한 `EncryptedAccountOpfsStore`를 반환하면 `.naia/compaction-state.json`을 `store.readText` / `store.writeText`로 암복호화 저장·복원한다(디스크에 `NAIAENC1` 암호문 저장, 기존 평문은 스토어의 `autoMigratePlaintext` 정책 적용).
  - `getEncryptedStore`가 미지정이거나 `null`을 반환하면 기존 미암호화 OPFS 경로로 동작한다.
  - `OpfsCryptoError`(잘못된 키·변조)·손상 JSON·스키마 불일치·OPFS 오류 발생 시 예외를 전파하지 않고 best-effort(`loadState → undefined`, `saveState → no-op`)로 안전 폴백한다.

### 8.2 웹 기억·지식 7종 스킬 (`packages/shell/web-worker/web-memory-knowledge-tools.ts`)
- 시그니처: `withWebMemoryKnowledgeTools(base, opts)`의 `opts`에 선택 필드 `getEncryptedStore?: () => Promise<EncryptedAccountOpfsStore | null>` 추가.
- 동작:
  - 유효한 암호화 스토어가 반환되면 `.naia/web-memory.json` 및 `.naia/web-knowledge-store.json`을 `store.readText` / `store.writeText`로 계정 격리·암호화 저장·조회한다.
  - 단일 실행기 인스턴스에서 `getEncryptedStore`가 반환하는 스토어 참조가 변경되면(계정 전환 등) 인메모리 캐시를 재로딩하여 계정 간 교차 유출을 차단한다.
  - `getEncryptedStore` 미지정 또는 `null` 반환 시 기존 OPFS 경로를 그대로 유지하며, 복호화 오류(`OpfsCryptoError`)·손상 JSON·스토어 조회 오류 시 크래시 없이 빈 목록(`[]`)으로 안전 폴백한다.

## 9. 웹 워커 계정 세션 제어 프로토콜 (`naia-agent-account-session`, 5단계)

일반 웹 모드(`!isKioskDemo()`)의 `packages/shell/web-worker/agent-worker.ts`에 `makeAccountOpfsSessionManager`를 연결하고, 셸 메인 스레드가 `naia-agent-account-session` 메시지로 계정별 암호화 OPFS 세션을 열기(`open`)·잠금(`lock`)·완전 초기화(`wipe`)할 수 있는 워커 제어 프로토콜을 정의한다. 제어 메시지가 호출되지 않은 기본 상태에서는 `getEncryptedStore() → null`을 유지해 기존 미암호화 동작과 100% 하위 호환된다.

### 9.1 워커 내부 연결 (`packages/shell/web-worker/agent-worker.ts`)
- 일반 웹 모드(`!isKioskDemo()`)에서 `makeAccountOpfsSessionManager({ getRoot: () => navigator.storage.getDirectory() as never, autoMigratePlaintext: true })` 인스턴스를 생성한다.
- 활성 스토어 프로미스(`activeEncryptedStorePromise`, 초기값 `Promise.resolve(null)`)를 반환하는 `getEncryptedStore`를 `makeOpfsCompactionStateStore` 및 `withWebMemoryKnowledgeTools` 양쪽에 전달한다.
- 키오스크 데모 모드(`isKioskDemo()`)에서는 세션 관리자를 생성하지 않으며 모든 `naia-agent-account-session` 요청에 `ok: false` no-op으로 응답한다(OPFS 미사용 원칙 유지).

### 9.2 메시지 규격 (`naia-agent-account-session` → `account-session-ready`)

| `action` | 요청 페이로드 (`kind: "naia-agent-account-session"`) | 동작 | 응답 페이로드 (`kind: "account-session-ready"`) |
| --- | --- | --- | --- |
| `"open"` | `{ action: "open", accountId: string, secret: string, requestId?: string }` | `openAccountStore(accountId, secret)` 호출 및 활성 스토어 전환 | `{ kind: "account-session-ready", action: "open", requestId?, ok: boolean }` |
| `"lock"` | `{ action: "lock", accountId?: string, requestId?: string }` | 활성 스토어를 `null`로 초기화하고 `accountId` 지정 시 `lockAccount(accountId)`, 미지정 시 `lockAll()` 호출 | `{ kind: "account-session-ready", action: "lock", requestId?, ok: boolean }` |
| `"wipe"` | `{ action: "wipe", accountId: string, requestId?: string }` | 활성 스토어를 `null`로 초기화하고 `wipeAccount(accountId)` 호출 | `{ kind: "account-session-ready", action: "wipe", requestId?, ok: boolean, wiped: boolean }` |

- **시크릿 비노출 원칙**: 요청 `secret` 원문 및 원본 오류 메시지(`err.message`)는 성공·실패 어느 경로에서도 `account-session-ready` 응답이나 `diag` 진단 로그에 절대 포함하지 않는다(오류 시 `err.name` 수준만 기록).
- **순서 보장(경합 방지)**: 단조 증가 시퀀스 카운터로 이전 `open`이 후속 `lock`/`wipe`/`open` 이후 뒤늦게 활성 스토어를 덮어쓰는 레이스를 차단한다.

### 9.3 워커 핸들 제어 메서드 (`packages/shell/web-worker/create-agent-worker.ts`)
- `createAgentWorker()`가 반환하는 `Worker` 핸들(`AgentWorkerHandle = Worker & { ... }`)에 다음 메서드를 부착한다(기존 `Worker` 반환 타입·동작 100% 하위 호환):
  - `openAccountSession(accountId: string, secret: string): Promise<AccountSessionReadyResponse>`
  - `lockAccountSession(accountId?: string): Promise<AccountSessionReadyResponse>`
  - `wipeAccountSession(accountId: string): Promise<AccountSessionReadyResponse>`

## 10. 웹 로그인·로그아웃 ↔ 워커 브리지 수명주기 연동 (6단계)

웹 인증(`web-auth.ts`)과 에이전트 워커 브리지(`agent-bridge.ts`)를 5단계 워커 제어 메서드(`openAccountSession`/`lockAccountSession`/`wipeAccountSession`)에 연결하여 로그인·지연 기동·로그아웃·초기화 전 구간의 키 수명주기를 완결한다.

### 10.1 워커 브리지 계정 세션 연동 (`packages/shell/src/lib/web-runtime/agent-bridge.ts`)
- 모듈 레벨 인메모리 클로저(`activeAccountSessionWorkers` Set, `pendingAccountSession`)만 사용하여 시크릿 원문을 `localStorage`/`sessionStorage`/로그에 절대 기록하지 않는다.
- 제공 함수:
  - `syncAgentWorkerAccountSession(accountId: string, secret: string): Promise<void>`:
    - pending 계정 세션을 인메모리 클로저에 기록하고, 기존 pending 계정과 다른 계정으로 전환되는 경우 활성 워커의 이전 계정 세션을 먼저 `lockAccountSession(prevAccountId)`로 잠근 뒤 `worker.openAccountSession?.(accountId, secret)`을 즉시 호출한다(best-effort, 예외 미전파).
    - 워커가 로그인 이후 지연 기동(`start()`)되거나 재기동(`restart()`)될 때 pending 세션이 남아 있으면 자동으로 `openAccountSession`을 재실행한다. `restart()` 시 종료되는 이전 워커는 `activeAccountSessionWorkers`에서 즉시 제거한다.
    - 새로고침·새 탭 등 영속 로그인 자격(`getWebAuthenticatedUserId()` + `getWebAuthKey()`)이 남아 있는 상태에서 `pendingAccountSession`이 비어 있고 키오스크 데모 모드가 아니면 `start()`가 인메모리 pending 세션을 자동 복원하여 `openAccountSession`을 호출한다.
  - `lockAgentWorkerAccountSession(accountId?: string): Promise<void>`:
    - pending 계정 세션을 즉시 `null`로 폐기하고, 모든 활성 워커의 `worker.lockAccountSession?.(accountId)`를 호출한다(best-effort).
  - `wipeAgentWorkerAccountSession(accountId: string): Promise<boolean>`:
    - pending 세션이 해당 계정이면 제거하고, 활성 워커의 `worker.wipeAccountSession?.(accountId)`를 호출해 삭제 여부를 반환한다(워커 미기동 또는 오류 시 `false`).

### 10.2 웹 로그인·로그아웃 연결 (`packages/shell/src/lib/web-runtime/web-auth.ts` ↔ `opfs-account-session-bus.ts`)
- **단독 웹 빌드 디커플링 (`opfs-account-session-bus.ts`)**: `web-auth.ts`는 `agent-bridge.ts`(`virtual:naia-agent-worker`)를 정적·동적 import하지 않고 경량 핸들러 레지스트리(`dispatchOpfsAccountSessionSync` / `dispatchOpfsAccountSessionLock`)만 호출한다. `agent-bridge.ts`는 모듈 로드 시 `registerOpfsAccountSessionHandler({ sync: syncAgentWorkerAccountSession, lock: lockAgentWorkerAccountSession })`로 자신을 등록한다. 이를 통해 `virtual:naia-agent-worker`를 제공하지 않는 `naia-slides`(`vite.slides.config.ts`) 등 단독 웹 빌드가 Rollup 해석 오류 없이 빌드된다.
- `completeWebNaiaLogin(naiaKey, naiaUserId, opts)`:
  - 일반 웹 모드(`!isKioskDemo()`)에서 유효한 `naiaUserId`와 웹 게이트웨이 키가 확보되면 `dispatchOpfsAccountSessionSync(nextUserId, naiaKey)`를 best-effort 호출한다(키오스크 데모 모드 제외).
  - 일반 웹 모드에서 `naiaUserId`가 없는 로그인으로 전환된 경우 `dispatchOpfsAccountSessionLock()`으로 이전 pending·워커 세션을 즉시 정리한다.
- `syncWebAuthFromPortalSession()`:
  - 기존 인증이 유지되어 `already_authenticated`로 단락 반환될 때도 일반 웹 모드(`!isKioskDemo()`)에서 영속 자격(`getWebAuthenticatedUserId()` + `getWebAuthKey()`)이 있으면 `dispatchOpfsAccountSessionSync(...)`을 best-effort 호출한다.
- `logoutWebSession()`:
  - 기존 동기 반환 시그니처(`void`)를 유지한 채 `dispatchOpfsAccountSessionLock()`을 즉시 호출하여 활성 워커의 인메모리 `AES-256-GCM` 키와 pending 세션을 동시에 폐기한다.

## 11. 회귀 테스트 목록

### 11.1 1단계 코어 (`packages/shell/src/lib/web-runtime/__tests__/opfs-account-crypto.test.ts`)

1. **계정 스코프 키 결정론·정규화·비노출**: `User@Example.COM`과 `  user@example.com \n`이 동일한 `acct_<32hex>`로 변환되며 이메일 원문이 포함되지 않음 검증.
2. **미로그인 폴백**: `""`, 공백 문자열, `null`, `undefined`가 `"guest"`로 매핑됨 검증.
3. **경로 이탈 입력 격리**: `../admin`, `a/b\c`가 안전한 `acct_<32hex>`로 해시됨 검증.
4. **메모리 OPFS 핸들 계정 격리 및 선택 삭제**: 계정 A·B 독립 쓰기/격리, `.naia-accounts/<scopeKey>` 레이아웃 확인, `clearAccountOpfsScope(A)` 호출 시 B 데이터 보존 및 부재 계정 삭제 시 `false` 반환 검증.
5. **`AES-256-GCM` 암복호화 왕복**: `extractable: false` 256-bit 키 확인, 빈 바이트(37B)·UTF-8 한글(AAD 포함)·128 KiB 바이너리 왕복 검증.
6. **랜덤 IV 고유성**: 동일 평문 2회 암호화 시 서로 다른 12B IV 및 암호문 생성 검증.
7. **Fail-Closed 검증**: 암호문/태그 1바이트 변조, IV 1바이트 변조, 잘못된 키, 잘못된/누락된 AAD, 36바이트 잘린 페이로드, 잘못된 매직, 잘못된 버전 모두 `OpfsCryptoError` throw 검증.
8. **마이그레이션 판별**: `isEncryptedOpfsPayload`가 평문·빈 버퍼·36B 잘린 버퍼·잘못된 버전에 대해 `false`, 정상 `NAIAENC1` v1 페이로드에 대해 `true` 반환 검증.

### 11.2 2단계 파일 스토어 (`packages/shell/src/lib/web-runtime/__tests__/opfs-encrypted-store.test.ts`)

1. **중첩 경로 암복호화 왕복 및 원시 바이트 검증**: `work/sub/note.md` 및 바이너리 쓰기/읽기·`exists`·`deleteFile`, 디스크 원시 바이트가 `NAIAENC1` 암호문이고 평문 문자열이 미포함됨 검증.
2. **경로 이탈 차단**: `""`, `/`, `../a`, `/abs/a`, `a/../b`, `a\b`, `.`, `..`, `a/./b`, `a//b`, `a/b/`, `a\0b`에 대해 `normalizeScopedRelPath` 및 스토어 메서드 예외 throw 검증.
3. **계정 A·B 격리 및 `clearAccount()` 선택 삭제**: 계정 A 삭제 시 계정 B 데이터 보존 및 재삭제 `false` 반환 검증.
4. **교차 파일·교차 계정 암호문 바꿔치기 차단**: 동일 계정 내 `a.txt`→`b.txt` 및 타 계정 동일 경로로 암호문 복사 시 경로 바인딩 AAD 불일치로 `OpfsCryptoError` fail-closed 차단 검증.
5. **기존 평문 읽기 및 마이그레이션**: `autoMigratePlaintext: false` 시 평문 유지, `true` 시 평문 반환 + 디스크 `NAIAENC1` 업그레이드 및 후속 복호화 정상 동작, 재저장 실패 시에도 읽기 성공(best-effort) 검증.
6. **변조·오키·미존재·쓰기 실패 `abort()` 검증**: 변조된 암호문·잘못된 키 시 `OpfsCryptoError` throw, 미존재 파일 시 `null` 반환, 쓰기 실패 시 `writable.abort()` 호출 검증.

### 11.3 3단계 세션 키 수명주기 관리자 (`packages/shell/src/lib/web-runtime/__tests__/opfs-session-key.test.ts`)

1. **최초 `.salt` 생성·캐시 재사용·`lockAccount`/`lockAll` 후 `.salt` 재사용 복호화**: 최초 `openAccountStore(A, secret)` 시 16바이트 `.salt` 생성 및 파일 암호화 저장, 동일 정규화 계정+동일 시크릿 재호출 시 캐시 재사용, `lockAccount`/`lockAll` 후 재오픈 시 기존 `.salt` 재사용으로 정상 복호화 검증.
2. **잘못된 시크릿 재오픈 Fail-Closed**: 캐시 활성 상태 및 `lockAccount` 이후 잘못된 시크릿으로 재오픈 시 키 재유도 및 기존 암호문 복호화 `OpfsCryptoError(DECRYPTION_FAILED)` 차단 검증.
3. **손상된 `.salt` 길이 Fail-Closed 및 쓰기 실패 `abort()`**: 5바이트 손상 `.salt` 존재 시 `getOrCreateAccountSalt` 및 `openAccountStore` 모두 `OpfsCryptoError` throw·기존 파일 미덮어쓰기 확인, `.salt` 쓰기 실패 시 `writable.abort()` 호출 검증.
4. **동시 `openAccountStore` 레이스 방지**: 쓰기 지연이 있는 환경에서 동시 2회 `openAccountStore(A, secret)` 호출 시 `.salt` 단일 쓰기 공유 및 상호 복호화 검증.
5. **`wipeAccount(A)` 완전 삭제 및 타 계정 보존**: `wipeAccount(A)` 호출 시 계정 A 메모리 캐시·OPFS 파일·`.salt` 전부 삭제(재호출 `false`) 및 계정 B 데이터·`.salt` 무손상 보존 검증.

### 11.4 4단계 웹 워커 암호화 연결 (`packages/shell/web-worker/__tests__/opfs-worker-encrypted-wiring.test.ts`)

1. **Compaction 상태 `NAIAENC1` 암호화·복원·계정 A/B 격리**: `makeOpfsCompactionStateStore`에 `makeAccountOpfsSessionManager` 기반 `getEncryptedStore` 주입 시 디스크 원시 바이트가 `NAIAENC1` 암호문(평문 미포함, 비암호화 루트 미기록)이고 재로딩 시 동일 `AnchoredCompactionState` 복원 및 계정 A·B 완전 격리 검증.
2. **Compaction `getEncryptedStore → null` 하위 호환**: `null` 반환 시 기존 미암호화 `.naia/compaction-state.json` 경로 유지 검증.
3. **기억·지식 7종 스킬 `NAIAENC1` 암호화·복원·계정 A/B 격리**: `withWebMemoryKnowledgeTools`에 `getEncryptedStore` 주입 시 `skill_memory_save`/`skill_knowledge_store`가 `.naia/web-memory.json`·`.naia/web-knowledge-store.json`을 `NAIAENC1` 암호문으로 저장하고 `skill_memory_recall`/`skill_knowledge_search`로 정상 복원되며 계정 A·B 간 교차 유출 0건 검증(단일 인스턴스 동적 계정 전환 포함).
4. **잘못된 키(`OpfsCryptoError`) 안전 폴백**: 오키 재오픈 시 크래시 없이 `loadState → undefined`, `skill_memory_recall`·`skill_knowledge_search` 빈 결과(`hits: []`) 폴백 검증.

### 11.5 5단계 웹 워커 계정 세션 제어 (`packages/shell/web-worker/__tests__/agent-worker-account-session.test.ts`)

1. **`open` 제어 메시지 및 양쪽 백엔드 연결**: 일반 웹 모드에서 `naia-agent-account-session(action: "open")` 수신 시 `account-session-ready(ok: true)` 응답 및 `makeOpfsCompactionStateStore`·`withWebMemoryKnowledgeTools`로 전달된 `getEncryptedStore()`가 실제 암호화 스토어를 반환함 검증(오픈 전 `null` 하위 호환 포함).
2. **`lock` 제어 메시지 및 활성 스토어 `null` 초기화**: `action: "lock"`(`accountId` 지정 시 `lockAccount`, 미지정 시 `lockAll`) 호출 후 `getEncryptedStore()`가 `null`로 복귀함 검증.
3. **`wipe` 제어 메시지**: `action: "wipe"` 호출 시 `wipeAccount(accountId)` 실행, 활성 스토어 `null` 초기화 및 `account-session-ready(ok: true, wiped: true)` 응답 검증.
4. **키오스크 데모 모드 차단**: `VITE_NAIA_KIOSK_DEMO=1`에서 `action: "open"` 수신 시 세션 관리자 미생성 및 `ok: false` 차단 검증.
5. **오류 경로 시크릿 비노출**: `openAccountStore` 실패 시(오류 메시지에 시크릿이 포함된 경우 포함) `account-session-ready(ok: false)` 응답 및 모든 `diag` 진단 로그에 `secret` 원문이 절대 노출되지 않음 검증.
6. **`createAgentWorker()` 제어 메서드**: 반환 `Worker` 핸들이 `openAccountSession`, `lockAccountSession`, `wipeAccountSession`을 노출하며 `naia-agent-account-session` 송신 및 `account-session-ready` 응답 매칭을 수행함 검증.

### 11.6 6단계 웹 로그인·로그아웃 ↔ 워커 브리지 수명주기 (`packages/shell/src/lib/web-runtime/__tests__/opfs-auth-bridge-lifecycle.test.ts`)

1. **활성 워커 즉시 동기화**: 활성 워커가 존재할 때 `syncAgentWorkerAccountSession(alice, secret)` 호출 시 `worker.openAccountSession(alice, secret)` 즉시 호출 검증.
2. **워커 지연 기동 시 pending 자동 재실행**: 워커 기동 전 `syncAgentWorkerAccountSession` 호출 후 `bridge.start()` 실행 시 `worker.openAccountSession` 자동 호출 검증.
3. **로그인·로그아웃·키오스크 연동**: `completeWebNaiaLogin`이 일반 웹 모드에서만 `openAccountSession`을 호출하고(키오스크 데모 제외), `logoutWebSession()`이 동기 `void` 시그니처를 유지한 채 `worker.lockAccountSession()`을 즉시 호출하며 pending 상태를 비워 후속 워커 기동 시 이전 계정 키가 재주입되지 않음 검증.
4. **계정 초기화(`wipeAgentWorkerAccountSession`)**: 워커 미기동 시 `false` 반환 및 일치 pending 제거, 활성 워커 존재 시 `worker.wipeAccountSession(alice)` 위임 및 `true` 반환 검증.
5. **시크릿 스토리지 비노출 및 best-effort 오류 격리**: `syncAgentWorkerAccountSession`·`lockAgentWorkerAccountSession` 호출 및 워커 거부 오류 발생 시 `localStorage`/`sessionStorage`에 시크릿 원문이 저장되지 않고 예외가 전파되지 않음 검증.
6. **새로고침·새 탭 영속 로그인 복원(키오스크 제외)**: 영속 자격(`naia-remote-key` + `naia-remote-user-id`) 존재 시 `syncWebAuthFromPortalSession()`의 `already_authenticated` 경로 및 직접 `bridge.start()` 경로 모두에서 `worker.openAccountSession`이 자동 호출되며 키오스크 데모 모드에서는 차단됨 검증.
7. **워커 `restart()` 재실행·종료 워커 분리·복수 브리지 잠금**: `restart()` 시 신규 워커에 pending 세션 자동 재실행 및 종료 워커 분리(`createWorker` 예외 시에도 종료 워커 비호출), 복수 활성 브리지 동시 잠금 검증.
8. **계정 전환 시 이전 계정 잠금 및 무계정 로그인 정리**: `sync(alice)` → `sync(bob)` 시 `lockAccountSession(alice)` 선행 호출 및 `completeWebNaiaLogin(key, undefined)` 시 이전 세션 잠금·pending 폐기 검증.
9. **`web-auth.ts` → `agent-bridge.ts` / `virtual:naia-agent-worker` 비의존 회귀 검증**: `web-auth.ts` 및 로컬 전이 import 그래프가 `agent-bridge` 또는 `virtual:naia-agent-worker`를 정적·동적 import하지 않음을 검증(`naia-slides` 단독 빌드 보호).
10. **세션 버스 오류 격리 및 구독 해제 검증**: `registerOpfsAccountSessionHandler`에 예외를 던지는 핸들러가 등록되어도 `dispatchOpfsAccountSessionSync`·`dispatchOpfsAccountSessionLock`이 예외를 전파하지 않고 정상 핸들러 호출 및 구독 해제(`unsub()`)를 보장함을 검증.
