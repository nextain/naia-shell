# `naia-shell` Cloud Drive Sync 개인 설정(`naia-settings/`) 옵트인 동기화 및 민감 키 차단 정책

- **작성일**: 2026-12-03
- **관련 이슈**: `nextain/naia-shell#898`
- **대상 제품**: `naia-shell` / `naia-web` (`CloudDriveSyncApp`, `sync-engine`)
- **대상 파일**:
  - `packages/shell/src/apps/cloud-drive-sync/sync-engine.ts`
  - `packages/shell/src/apps/cloud-drive-sync/CloudDriveSyncApp.tsx`
  - `packages/shell/src/apps/cloud-drive-sync/cloud-drive-sync.css`
  - `packages/shell/src/apps/cloud-drive-sync/__tests__/sync-engine.test.ts`
  - `packages/shell/src/apps/cloud-drive-sync/__tests__/CloudDriveSyncApp.test.tsx`

## 1. 배경 및 목적
사용자가 여러 기기(Google Drive / OneDrive) 간에 페르소나·두뇌·음성·아바타·배경·UI 설정(`naia-settings/`)과 개인 지식(`knowledge/`)을 안전하게 동기화할 수 있도록 옵트인(opt-in) 동기화 대상을 확장한다. 동시에 자격증명·키 파일 및 설정 JSON 내 BYOK API 키·토큰이 클라우드로 유출되지 않도록 다층 방어(경로 차단 + 업로드 전 정제 + fail-closed)를 적용한다.

## 2. 동기화 허용·옵트인 정책
- **기본 선택 루트 (`DEFAULT_SYNC_ROOTS`)**: `work`, `personal/work`, `memory-personal.json`
  - 하위 호환 및 안전 기본값 유지(초기 체크됨).
- **옵트인 선택 루트 (`OPTIONAL_SYNC_ROOTS`)**: `naia-settings`, `knowledge`
  - 초기 미선택(옵트인) 상태로 UI에 표시된다.
  - `CloudDriveSyncApp`에서 `naia-settings` 항목은 `data-testid="cds-root-naia-settings"`와 안내 문구(`naia-settings/ (개인 설정 · 민감 키 제외)`)를 제공한다.
  - 사용자가 `naia-settings`를 선택하지 않으면 `naia-settings/*`는 스캔·계획·업로드 대상에서 제외된다.
- **허용 목록 (`PERSONAL_SYNC_ALLOWLIST` / `SELECTABLE_SYNC_ROOTS`)**: `[...DEFAULT_SYNC_ROOTS, ...OPTIONAL_SYNC_ROOTS]`
  - `validateAllowedSyncRoots`는 허용 목록 외 루트 또는 금지 세그먼트 포함 루트 지정 시 `sync_disallowed_root:<root>` 오류를 던진다.

## 3. 민감 파일·경로 영구 차단 규칙
선택 여부와 무관하게 다음 경로는 업로드·다운로드 양방향 모두 항상 차단된다(`FORBIDDEN_SYNC_SEGMENTS`, `isSensitiveSyncPath`, `isExcludedSyncPath`, `isAllowedPersonalSyncPath`).

- **금지 디렉터리/네임스페이스 세그먼트**: `.keys`, `keys`, `secrets`, `.ssh`, `orgs`, `org:*`, `data-private`, `conversations`
- **민감 파일명·패턴(대소문자 무시)**:
  - 정확 일치: `.env`, `auth.json`, `credentials.json`, `tokens.json`, `oauth.json`, `oauth-tokens.json`
  - 접두/패턴: `.env.*`, `oauth*.json`, `id_rsa*`, `id_ed25519*`
  - 확장자: `.dpapi`, `.key`, `.pem`, `.p12`, `.pfx`, `.jwk`
  - 부분 문자열: `secret`, `apikey`, `api-key`, `api_key`, `credential`, `private-key`, `private_key`
- **허용 예시**: `naia-settings/config.json`, `naia-settings/ui-config.json`, `naia-settings/background/bg.png`, `naia-settings/voice/ref.wav`, `naia-settings/memory-facts.json`
- **차단 예시**: `naia-settings/.keys/k.dpapi`, `naia-settings/auth.json`, `naia-settings/.env`, `naia-settings/tokens.json`, `naia-settings/client-secret.json`, `orgs/*`, `data-private/*`, `conversations/*`

## 4. 설정 JSON 업로드 정제 및 Fail-Closed 규칙
- **정제 대상**: `naia-settings/config.json`, `naia-settings/llm.json`
- **순수 함수 계약**: `sanitizeSettingsJsonForUpload(relativePath: string, bytes: Uint8Array): Uint8Array | null`
  - 비-대상 경로(`work/*` 등)는 원본 `bytes` 참조를 그대로 반환하여 SHA-256 재계산 생략 최적화를 유지한다.
  - 대상 경로는 UTF-8(`{ fatal: true }`) 디코딩 및 `JSON.parse` 후, 루트가 유효한 JSON 객체인 경우에만 민감 키를 재귀 제거(`stripSensitiveJsonKeys`)하여 직렬화된 바이트를 반환한다.
  - **제거 대상 키(대소문자 및 `-`/`_` 무시)**: `*apikey*`, `*secret*`, `*password*`, `*privatekey*`, 그리고 `*token*`(예: `accessToken`, `refresh_token`, `bearerToken`).
  - **보존 예외 키**: 한도/카운트 메타데이터 접미사(`*tokens`, `*tokenlimit`, `*tokenbudget`, `*tokencount`, `*tokenwindow` — 예: `maxTokens`, `maxOutputTokens`, `tokenLimit`)는 보존한다.
- **Fail-Closed 원칙**:
  - `naia-settings/config.json` 또는 `naia-settings/llm.json`이 잘못된 UTF-8이거나 깨진 JSON(malformed JSON)이거나 루트가 비-객체(`null`, 원시값, 배열)인 경우 `sanitizeSettingsJsonForUpload`는 원본 바이트를 절대 반환하지 않고 `null`을 반환한다.
  - `scanLocalFiles` 및 `executeSync` 업로드 경로는 `null`을 수신하면 경고 로그(`[cloud-drive-sync] Skipping malformed settings JSON ... (fail-closed)`)만 기록(원본 내용·키 미출력)하고 해당 파일을 스킵(`skippedCount++` / `result.skipped++`)하여 클라우드 어댑터에 업로드되지 않도록 차단한다(스캔-업로드 간 TOCTOU 변조 포함).

## 5. 인앱 사용 안내 및 OAuth Client ID 고급 설정 UX
- **인앱 사용 안내 접이식 패널 + 상세 매뉴얼 링크**:
  - `<header className="cds-header">` 영역에 `사용 안내` 토글 버튼(`data-testid="cds-guide-toggle"`)과 `상세 매뉴얼` 링크(`data-testid="cds-manual-link"`, `target="_blank" rel="noopener noreferrer"`)를 배치한다.
  - `상세 매뉴얼` 링크 `href`는 현재 로케일(`document.documentElement.lang` → `navigator.language`, 미확인 시 `ko`, 지원 로케일 `ko|en|ja|zh|es|fr|de|pt|ru|ar|hi|id|vi|bn` 외엔 `en`) 기준 상대 경로 `/${lang}/manual/cloud-drive-sync`를 사용한다(절대 도메인 하드코딩 금지).
  - `사용 안내` 토글 클릭 시 4단계 안내 패널(`data-testid="cds-guide-panel"`)이 열리고 닫힌다: (1) Google Drive / OneDrive 제공자 선택, (2) OAuth 연결 (또는 액세스 토큰 입력), (3) 동기화 대상 프로필·폴더 선택, (4) Dry-Run(미리보기) 확인 후 동기화 실행.
- **OAuth Client ID 고급 설정 접기 + 미설정 안내**:
  - 기본 OAuth Client ID(`defaultClientIds` prop 또는 `VITE_NAIA_GOOGLE_OAUTH_CLIENT_ID`/`VITE_GOOGLE_DRIVE_CLIENT_ID`, `VITE_NAIA_ONEDRIVE_OAUTH_CLIENT_ID`/`VITE_ONEDRIVE_CLIENT_ID`)가 설정된 경우 Client ID 입력칸을 `<details data-testid="cds-oauth-advanced">`("고급 설정 (Client ID 직접 입력)") 안으로 접어 두고 `OAuth 연결` 버튼을 상단에 바로 노출한다.
  - 기본 OAuth Client ID가 미설정(`""`)인 경우 발급/입력 안내 문구(`data-testid="cds-oauth-missing-hint"`)와 함께 Client ID 입력칸을 펼쳐서 표시한다.

## 6. 회귀 테스트 목록 및 실행 명령
- `packages/shell/src/apps/cloud-drive-sync/__tests__/sync-engine.test.ts` (8건):
  - 금지 경로 제외 및 경로 순회 차단
  - 3-way 양방향 동기화·베이스라인 저장·비파괴 충돌 사본 보존
  - 대량 삭제 가드(`MASS_DELETE_GUARD`)
  - `AbortSignal` 취소 처리
  - `PERSONAL_SYNC_ALLOWLIST` 적용 및 조직·비공개·대화·민감 경로 차단
  - `naia-settings` 옵트인 선택 시 안전 파일 동기화 및 민감 자격증명 파일 상시 차단
  - `sanitizeSettingsJsonForUpload`의 `config.json`/`llm.json` 민감 키 제거 및 `maxTokens` 등 설정 보존
  - 깨진 JSON + API 키 포함 `naia-settings/config.json`·`llm.json`에 대한 fail-closed(`null` 반환, 스캔 제외, 업로드·TOCTOU 차단, 비-대상 파일 원본 참조 유지)
- `packages/shell/src/apps/cloud-drive-sync/__tests__/CloudDriveSyncApp.test.tsx` (7건):
  - 초기 렌더 시 `naia-settings/` 옵트인 체크박스 미선택 상태·민감 키 제외 안내 표시 및 선택 시 동기화 대상 반영 검증
  - `cds-guide-toggle` 클릭 시 4단계 안내 패널(`cds-guide-panel`) 열림/닫힘 검증
  - `cds-manual-link` 로케일별 상대 경로(`/${lang}/manual/cloud-drive-sync`) 및 절대 도메인 미하드코딩 검증
  - 기본 Client ID 설정 시 `cds-oauth-advanced` 접힘 및 미설정 시 `cds-oauth-missing-hint` 노출 검증
- 기타 `cloud-drive-sync` 스위트(17건): `google-drive-adapter.test.ts` (4건), `onedrive-adapter.test.ts` (3건), `oauth-pkce.test.ts` (5건), `cloud-drive-entitlement.test.ts` (5건)
- **실행 명령**:
  ```bash
  pnpm --dir packages/shell exec vitest run src/apps/cloud-drive-sync/__tests__/CloudDriveSyncApp.test.tsx src/apps/cloud-drive-sync/__tests__/cloud-drive-entitlement.test.ts
  pnpm --dir packages/shell exec tsc --noEmit
  ```
