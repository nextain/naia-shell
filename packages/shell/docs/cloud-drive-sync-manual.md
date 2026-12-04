# 클라우드 드라이브 다중 프로필 자동 동기화 사용자 매뉴얼

> PC에서 설정한 알파(Alpha)·나이아(Naia) 작업 환경(설정, 기억, 지식, 캐릭터 `.nct` 패키지)을 **OneDrive** 또는 **Google Drive**를 통해 모바일 브라우저·앱에서 그대로 이어쓰기 위한 단계별 안내서입니다.

---

## 1. 개요 및 동기화 구조

클라우드 드라이브 동기화(`cloud-drive-sync`)는 사용자의 개인 클라우드 저장소(OneDrive / Google Drive)에 프로필별 폴더를 생성해 PC와 모바일 간 데이터를 자동으로 맞춥니다. 별도 중앙 스토리지 서버에 평문 데이터를 보관하지 않으므로 **Zero-Log** 원칙을 유지합니다.

### 원격 저장소 디렉터리 구조

```text
Apps/Naia/profiles/
├── default/                    # 기본 프로필 (프로필 ID 미지정 시)
│   ├── naia-settings/          # 개인 설정 (민감 키·토큰 자동 제외)
│   ├── memory-personal.json    # 개인 기억 파일
│   ├── work/                   # 작업 문서 및 캐릭터 패키지(.nct)
│   ├── knowledge/              # 개인 지식 베이스
│   └── .backups/               # 충돌 시 직전 스냅샷 자동 보관
│       └── 20261204T043015Z-config.json
├── alpha/                      # 예시: 알파 전용 프로필
└── work/                       # 예시: 업무 전용 프로필
```

### 프로필 이름(ID) 규칙
- 허용 문자: **영문 소문자(`a-z`), 숫자(`0-9`), 하이픈(`-`), 밑줄(`_`)** 조합 **1~32자**
- 기본값: 비워 두면 자동으로 `default` 사용
- 차단 규칙(Fail-Closed): `..`, `/`, `\`, 공백, 대문자, 특수문자, 33자 이상 입력은 경로 탈출 방지를 위해 즉시 거부됩니다.

---

## 2. 1단계: PC에서 알파/나이아 설정 구성

1. PC에서 **Naia Shell**을 실행하고 사용할 에이전트(예: 알파)의 기본 설정을 완료합니다.
   - 테마, 모델 선택, 응답 스타일, 토큰 한도 등 일반 설정(`naia-settings/config.json`, `naia-settings/llm.json`)
   - 개인 기억(`memory-personal.json`) 및 지식 파일(`knowledge/`, `work/`)
   - 캐릭터 패키지(`.nct`)가 있다면 `work/` 폴더 안에 배치합니다.
2. API 키·액세스 토큰 등 민감 자격 증명은 PC 로컬에만 보관되며 동기화 시 자동으로 제외됩니다(자세한 내용은 [6. 보안 및 E2EE 안내](#6-보안-및-e2ee-안내) 참고).

---

## 3. 2단계: 원드라이브 / 구글드라이브 연동 및 프로필 지정 (PC)

1. Naia Shell 좌측 앱 바에서 **클라우드 드라이브 동기화(`☁️`)** 앱을 엽니다.
2. 상단 탭에서 사용할 클라우드 저장소를 선택합니다.
   - **OneDrive** (Microsoft 계정)
   - **Google Drive** (Google 계정)
3. **OAuth 연결** 버튼을 눌러 브라우저 인증(PKCE)을 완료합니다.
   - 인증 완료 후 우측 상단 상태 배지가 **`연결됨`** 으로 바뀝니다.
4. **프로필 이름**을 지정합니다.
   - 예: 알파 환경 전용으로 쓰려면 `alpha`, 기본 환경은 `default`
   - 여러 기기·용도로 분리하려면 `alpha`, `work`, `mobile-test`처럼 프로필을 나누어 관리할 수 있습니다.
5. **동기화 폴더** 항목에서 필요한 항목을 선택합니다.
   - 기본 포함: `work/`, `personal/work/`, `memory-personal.json`
   - 선택 포함: `naia-settings/ (개인 설정 · 민감 키 제외)`, `knowledge/`
   - PC 설정을 모바일로 그대로 이어쓰려면 **`naia-settings/`** 를 반드시 체크하세요.
6. **미리보기 (Dry-Run)** 로 업로드 예정 파일을 확인한 뒤 **지금 동기화**를 눌러 초기 업로드를 완료합니다.

---

## 4. 3단계: 모바일 브라우저/앱에서 자동 이어쓰기

1. 모바일 브라우저(Safari / Chrome) 또는 모바일 앱에서 **Naia Shell**에 접속합니다.
2. **클라우드 드라이브 동기화** 앱을 열고, PC에서 연결한 **동일한 클라우드 서비스(OneDrive 또는 Google Drive)와 동일한 계정**으로 OAuth 로그인합니다.
3. PC에서 지정한 **동일한 프로필 이름**(예: `alpha`)을 선택합니다.
4. 연결이 완료되면 자동 동기화 컨트롤러가 다음 주기로 동작합니다.
   - **앱 시작 시 자동 Pull**: 실행 직후 원격 프로필의 최신 설정·기억·지식·`.nct`를 자동으로 내려받습니다.
   - **포그라운드 복귀 시 자동 Pull**: 모바일에서 다른 앱을 쓰다가 Naia Shell로 돌아오면(`visibilitychange` → `visible`) 자동으로 최신 변경 사항을 가져옵니다.
   - **로컬 변경 시 자동 Push (디바운스 3초)**: 모바일에서 설정이나 기억을 수정하면 마지막 수정 후 **3초(3000ms)** 뒤 자동으로 원격에 반영합니다. 연속 편집 시에는 한 번으로 묶어 업로드합니다.
   - **중복 실행 직렬화**: Pull 또는 Push가 진행 중일 때 추가 요청이 들어오면 동시에 충돌 실행되지 않도록 순차 직렬화·병합됩니다.
5. 민감 키(API 키 등)는 동기화되지 않으므로, 모바일에서 처음 한 번만 해당 기기용 API 키/로그인을 입력하면 이후 PC에서 바꾼 모든 일반 설정과 기억을 그대로 이어쓸 수 있습니다.

---

## 5. 충돌 해결 정책 및 백업 스냅샷 복구

PC와 모바일에서 오프라인 상태로 같은 파일을 동시에 수정한 경우, 자동 동기화는 **최신 수정 시각 우선(LWW, Last-Write-Wins)** 정책을 적용합니다.

### 동작 방식
1. 로컬 파일과 원격 파일의 `updatedAt` 타임스탬프를 비교합니다.
2. 더 최근에 수정된 버전이 **승자(Winner)** 로 선택되어 `Apps/Naia/profiles/<profileId>/<상대경로>`에 반영됩니다.
3. 덮어씌워지는 이전 버전(**패자, Loser**)은 삭제되지 않고 다음 경로에 스냅샷으로 자동 보존됩니다.
   ```text
   Apps/Naia/profiles/<profileId>/.backups/<UTC타임스탬프>-<파일명>
   예: Apps/Naia/profiles/alpha/.backups/20261204T043015Z-config.json
   ```

### 백업 스냅샷에서 복구하는 방법
1. OneDrive 또는 Google Drive 웹/앱에서 `Apps/Naia/profiles/<프로필명>/.backups/` 폴더를 엽니다.
2. 파일명 앞의 UTC 타임스탬프(`YYYYMMDDTHHMMSSZ`)를 확인해 복구할 스냅샷 파일을 내려받습니다.
3. 파일명에서 `<타임스탬프>-` 접두어를 제거한 뒤(예: `config.json`) 원래 프로필 폴더(`Apps/Naia/profiles/<프로필명>/naia-settings/config.json`)에 덮어씁니다.
4. Naia Shell로 돌아오면 포그라운드 복귀 자동 Pull 또는 **지금 동기화**를 통해 복구된 파일이 기기에 즉시 반영됩니다.

---

## 6. 보안 및 E2EE 안내

### 종단간 암호화 (E2EE)
- 클라이언트 측 암호화(`AES-256-GCM`)가 적용된 백업·동기화 페이로드는 암호문 상태 그대로 OneDrive/Google Drive에 저장됩니다.
- 복호화 키(패스프레이즈)는 사용자 기기 밖으로 전송되지 않으며, 클라우드 저장소 제공자나 중계 서버도 평문 내용을 열람할 수 없습니다.

### 민감 키·파일 자동 제외 (Fail-Closed)
동기화 엔진은 업로드 전 다음 항목을 **자동 차단·제거**합니다.
- **차단 폴더**: `.keys`, `keys`, `secrets`, `.ssh`, `orgs`, `data-private`, `conversations`
- **차단 파일명·확장자**: `.env`, `.env.*`, `auth.json`, `credentials.json`, `tokens.json`, `oauth*.json`, `id_rsa*`, `id_ed25519*`, `.dpapi`, `.key`, `.pem`, `.p12`, `.pfx`, `.jwk`
- **설정 JSON 민감 키 제거**: `naia-settings/config.json`, `naia-settings/llm.json` 업로드 시 `apiKey`, `secret`, `password`, `privateKey`, 인증 `token` 계열 키는 자동 스트립됩니다(`maxTokens`, `tokenLimit` 등 일반 한도 설정은 유지).
- **손상 JSON Fail-Closed**: `naia-settings/*.json` 구문이 깨져 민감 키 검사가 불가능한 경우 해당 파일은 업로드를 건너뛰고 오류를 기록합니다(평문 유출 방지).

### 대량 삭제 보호 (`MASS_DELETE_GUARD`)
- 삭제 전파 옵션이 켜져 있더라도 전체 추적 파일의 **20% 초과** 또는 **10건 초과** 대량 삭제가 감지되면 동기화가 자동 차단됩니다.

---

## 7. 트러블슈팅

| 증상 | 원인 | 해결 방법 |
| --- | --- | --- |
| `sync_invalid_profile_id` 오류 | 프로필 이름에 대문자, 공백, `/`, `..` 등 허용되지 않은 문자가 포함됨 | 영문 소문자·숫자·`-`·`_` 1~32자 이내로 변경(예: `alpha`, `work-01`) |
| 모바일에서 PC 설정이 안 보임 | PC에서 `naia-settings/` 미선택 또는 서로 다른 프로필 ID 사용 | PC와 모바일 모두 동일 계정·동일 프로필 ID 선택 후 `naia-settings/` 체크 및 동기화 |
| `AuthExpiredError` (401) | OAuth 액세스 토큰 만료 | **연결 해제** 후 **OAuth 연결**로 재인증 |
| 자동 동기화 오류가 반복됨 | 네트워크 단절 또는 클라우드 권한 회수 | 네트워크 연결 확인 후 오류 로그의 원인을 점검하고 재인증 |
| `naia-settings/config.json`이 건너뛰어짐 | JSON 문법 오류로 Fail-Closed 필터가 업로드 차단 | 설정 JSON 문법(쉼표·따옴표 등)을 수정한 뒤 다시 동기화 |
