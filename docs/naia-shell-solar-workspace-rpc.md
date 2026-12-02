# `naia-shell` `solar-pro4` 워크스페이스 RPC `read`/`write` 계약 보강

- **작성일**: 2026-12-02
- **근거 지시**: `#웹GPU 버전 1577645391304990814` · `1577645218210259147` (`solar-pro4` 워크숍 `.md` 읽기/쓰기 0바이트·재시도 루프 수정)
- **대상 제품**: `naia-shell` / `naia-web` (`https://www.naia.land/app`)
- **관련 커밋**: `3759dc66` (RED 회귀 테스트), `7dd7b99a` (구현)

## 1. 배경 및 원인
양평 워크숍 실전 테스트에서 `solar-pro4` 모델이 `workspace({ operation: "read", path })` 호출 시 `encoding: "utf8"`을 생략하고, `workspace({ operation: "write", path, content })` 호출 시 `text` 대신 `content` 키를 전달하는 패턴이 확인되었다.
1. `vivari-workspace-rpc.ts`의 `case "read"`는 `encoding`이 생략되면 `{ base64 }`만 반환하고 `text`를 포함하지 않아, 모델이 `.md` 파일이 비어 있다고 오판하고 덮어쓰기/재시도 루프에 빠졌다.
2. `case "write"`는 `text` 또는 `base64`만 허용하고 `content` 키를 거부(`vivari_workspace_invalid_request`)했다.

## 2. 변경된 RPC 계약 (`packages/shell/src/lib/web-runtime/vivari-workspace-rpc.ts`)

### 2.1 `operation: "read"`
- **`encoding === "utf8"`**: 기존과 동일하게 `{ text: string | null }`만 반환.
- **`encoding === "base64"`**: 텍스트/바이너리 구분 없이 `{ base64: string | null }`만 반환.
- **기타 유효하지 않은 `encoding`** (예: `"latin1"`): 기존과 동일하게 `vivari_workspace_invalid_request` 예외 발생.
- **`encoding === undefined` (생략 시)**:
  - 항상 `base64: bytes === null ? null : encodeBase64(bytes)`를 유지(완전 역호환).
  - 파일명 기준 대소문자 무관 텍스트 확장자(`.md`, `.txt`, `.csv`, `.json`, `.jsonl`, `.html`, `.htm`, `.css`, `.js`, `.mjs`, `.ts`, `.tsx`, `.jsx`, `.yml`, `.yaml`, `.xml`, `.svg`, `.py`, `.sh`, `.sql`, `.log`)에 해당하면 `text: bytes === null ? null : new TextDecoder().decode(bytes)`를 함께 반환(`{ base64, text }`).
  - 바이너리 파일(`.png`, `.xlsx`, `.hwpx`, `.zip`, `.pdf`, `.bin` 등)은 `{ base64 }`만 반환하여 UTF-8 디코딩 오염을 방지.

### 2.2 `operation: "write"`
- **`content` 별칭 허용**: `text === undefined && base64 === undefined && typeof content === "string"`인 경우에 한해 `content`를 `text`와 동일한 UTF-8 텍스트 페이로드로 처리.
- **모호한 페이로드 차단**: `{ text, content }`, `{ content, base64 }`, `{ text, base64 }` 또는 문자열이 아닌 `content`는 기존과 동일하게 `vivari_workspace_invalid_request`로 거절(기존 파일 무훼손).
- **동일한 보안·용량·승인 게이트**: `MAX_FILE_BYTES`(512 KiB) 검사, UTF-8 인코딩, `runApprovedWrite` 승인 및 `naia-ax-opfs-write` 락을 동일하게 적용.

## 3. 회귀 테스트 목록
- `packages/shell/src/lib/web-runtime/__tests__/vivari-workspace-rpc.test.ts` (13건):
  - 공백·한글 파일명(`/workspace/work/예산안 비교표.md`) 및 미생성 하위폴더·대문자 확장자(`/workspace/work/양평 워크숍/SUMMARY.MD`)의 `encoding` 생략 `read` 시 `{ base64, text }` 동시 반환 + 명시적 `encoding: "base64"` 시 `{ base64 }` 단독 반환 검증.
  - 바이너리 파일(`/workspace/work/sample.png`)의 `encoding` 생략 `read` 시 `text` 없이 `{ base64 }`만 반환 검증.
  - `write`의 `content` 별칭이 승인 게이트(`authorizeWrite`)·UTF-8 인코딩·`MAX_FILE_BYTES` 제한을 통과하며, 모호한 `{ text, content }`·`{ content, base64 }`·비문자열 `content` 요청을 `vivari_workspace_invalid_request`로 거절하고 기존 파일을 보존함을 검증.
  - 기존 `.html` 빈 파일/미존재 파일 구분 테스트가 `{ base64: null, text: null }` / `{ base64: "", text: "" }`를 검증하도록 갱신.
