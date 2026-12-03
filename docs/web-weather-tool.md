# Web Worker `get_weather` Tool Contract (Open-Meteo)

## 개요

웹 워커(`packages/shell/web-worker/web-app-tools.ts`)에서 모델에 노출되는 기본 앱 도구 목록(`WEB_APP_TOOL_NAMES`)에 `get_weather`를 활성화하고, 브라우저 워커에서 공개 Open-Meteo API를 직접 호출하도록 연결한다.

## 노출 계약

- **노출 대상**: `WEB_APP_TOOL_NAMES`에 `"get_weather"`를 포함하고 `WEB_NOT_YET_TOOL_NAMES`에서 제거한다.
- **`specs()` 노출**: `withWebAppTools()`가 반환하는 `ToolExecutorPort.specs()`에 `naia-agent` `adapters/builtin-skills.ts`의 `get_weather` 스펙(`latitude`, `longitude` 필수)이 그대로 포함된다.
- **로컬 모델(WebLLM) 연동**: `packages/shell/web-worker/agent-worker.ts`가 `WEB_APP_TOOL_NAMES`를 `localToolNames`에 전개하므로, 일반 웹 세션의 클라우드·로컬 모델 모두 `get_weather`를 사용할 수 있다.
- **키오스크 예외**: `makeWebTimeExecutor()`는 `get_time`만 노출하므로 키오스크 데모 모드에는 영향을 주지 않는다.

## Open-Meteo 호출 계약 (`fetchOpenMeteoWeather`)

- **엔드포인트**:
  `https://api.open-meteo.com/v1/forecast?latitude=${lat}&longitude=${lon}&current=temperature_2m,weather_code&timezone=auto`
- **인증·CORS**: API 키 불요, 브라우저/워커에서 직접 호출 가능.
- **취소 및 타임아웃**:
  - 호출자가 전달한 `AbortSignal`을 내부 `AbortController`로 포워딩한다.
  - 기본 타임아웃은 `OPEN_METEO_TIMEOUT_MS = 10_000`(10초)이며, 초과 시 요청을 중단하고 `open-meteo timeout after <ms>ms` 오류를 발생시킨다.
  - 요청 완료·실패 여부와 무관하게 `finally`에서 타이머와 `abort` 리스너를 정리한다.
- **테스트 주입**: `fetchOpenMeteoWeather(lat, lon, signal, fetchImpl?, timeoutMs?)` 및 `withWebAppTools(base, { getRoot, clock?, fetchImpl? })`의 `fetchImpl` 옵션으로 네트워크 호출을 대체할 수 있다(미지정 시 `globalThis.fetch` 사용).

## 응답 및 에러 처리

- **정상 응답**: `{ tempC: number, code: number }` 반환 → `makeBuiltinSkillsExecutor`가 `기온 <tempC>°C, 코드 <code>` 형식으로 포맷(`isError` 없음).
- **비정상 HTTP (`!res.ok`)**: `Error("open-meteo HTTP <status>")` throw → 실행기가 `{ output, isError: true }` 반환.
- **네트워크 오류**: `fetchImpl` reject → 실행기가 `{ output, isError: true }` 반환.
- **JSON 파싱 실패**: `Error("open-meteo invalid JSON: ...")` throw → 실행기가 `{ output, isError: true }` 반환.
- **페이로드 형식 오류**: `current.temperature_2m` 또는 `current.weather_code`가 유한 `number`가 아닌 경우(`null`, 문자열, 누락, `NaN` 등) `Error("open-meteo malformed weather payload")` throw → 실행기가 `{ output, isError: true }` 반환.
- **호출자 Abort**: 호출자 `signal`이 중단된 경우 `makeBuiltinSkillsExecutor`의 abort 가드가 에러를 삼키지 않고 reject 전파.

## 회귀 테스트 목록

테스트 파일: `packages/shell/web-worker/__tests__/web-app-tools.test.ts` (`NAIA_WEB_AGENT_DIR=<naia-agent-web> pnpm --filter naia-shell exec vitest run --mode web web-worker/__tests__/web-app-tools.test.ts`)

1. `lists the app names including get_weather and keeps base tools` — `WEB_APP_TOOL_NAMES` 및 `specs()`에 `get_weather`와 기본 도구가 포함됨을 검증.
2. `get_weather fetches Open-Meteo via fetchImpl and formats temperature/code` — Open-Meteo URL 쿼리, `AbortSignal` 전달 및 `기온 12.3°C, 코드 3` 포맷 검증.
3. `get_weather returns isError on Open-Meteo HTTP error` — HTTP 503 응답 시 `isError: true` 및 상태 코드 포함 메시지 검증.
4. `get_weather returns isError on network failure` — 네트워크 예외 시 `isError: true` 및 메시지 전달 검증.
5. `get_weather returns isError on malformed payload or invalid JSON` — `temperature_2m: null` 누락 페이로드 및 잘못된 JSON 응답 시 `isError: true` 검증.
6. `fetchOpenMeteoWeather aborts request when timeout expires` — 타임아웃 만료 시 요청 중단 및 타임아웃 에러 검증.
7. `fetchOpenMeteoWeather forwards caller AbortSignal` — 호출자 `AbortController.abort()` 시 하위 `fetch`의 `signal` 즉시 중단 및 reject 전파 검증.
8. 병합 공존 회귀 1건(`get_weather`·`skill_ax_*` 중복 없는 공존 및 `WEB_NOT_YET_TOOL_NAMES`에서 `get_weather`/`skill_memory_save` 제외 검증) 및 기존 회귀 7건(`get_time`, `memo_save` 승인 티어, `memo_*` OPFS 영속화/사전 로드, PC-only 미통합 도구 안내, base 도구 위임, 키오스크 `get_time` 단독 실행) 유지(총 15건).
