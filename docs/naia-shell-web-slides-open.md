# `naia-shell` 웹 모드 `.pptx` "슬라이드 앱으로 열기" 자동 등록 계약

- **작성일**: 2026-12-02
- **근거 지시**: `#웹GPU 버전 1577649849355083898` ("슬라이드앱 열기 버튼이 있는데 그거 눌렀는데 안열림")
- **대상 제품**: `naia-shell` / `naia-web` (`https://www.naia.land/app`)

## 1. 배경 및 원인
일반 웹 모드(`isWebMode() === true && !isKioskDemo()`)에서 워크스페이스 `.pptx` 미리보기의 **"슬라이드 앱으로 열기"** 버튼을 클릭할 때 두 가지 문제로 슬라이드 앱이 열리지 않았다.
1. `packages/shell/src/apps/slides/index.tsx`의 `syncKioskSlidesAppRegistration()`은 `isKioskDemo() === true`일 때만 `NAIA_SLIDES_DESCRIPTOR`(내장 `SlidesCenterArea`)를 `appRegistry`에 등록했다. 일반 웹 모드에서는 `land.naia.slides`가 미등록 상태여서 `WebOfficePreview.tsx`가 `slidesMissing = true`로 종료했다.
2. `land.naia.slides`가 Stage-1 호스팅 iframe(`htmlEntry` 존재)으로만 등록된 경우, `SlidesCenterArea`가 마운트되지 않아 `window.__NAIA_PENDING_SLIDES_PPTX__` 및 `naia:slides-open-pptx` 이벤트를 소비하지 못했다.

## 2. 변경 계약
### 2.1 `ensureBuiltinSlidesAppRegistered()` (`packages/shell/src/apps/slides/index.tsx`)
- `syncKioskSlidesAppRegistration()`은 키오스크 전용 계약을 그대로 유지한다.
- 새 export `ensureBuiltinSlidesAppRegistered(): AppDescriptor`:
  - `appRegistry.get("land.naia.slides")`가 존재하고 `typeof existing.center === "function"`이며 `!existing.htmlEntry`이면 기존 디스크립터를 그대로 반환한다.
  - 미등록이거나 `htmlEntry`(iframe)이거나 `center`가 없으면 `NAIA_SLIDES_DESCRIPTOR`(`center: SlidesCenterArea`, `htmlEntry` 없음)를 등록하고 `useAppStore.getState().bumpAppListVersion()`을 호출한다.

### 2.2 `WorkspaceOfficePreview.handleOpenInSlides()` (`packages/shell/src/apps/workspace/WebOfficePreview.tsx`)
- 웹 모드(`isWebMode() === true`)에서 `land.naia.slides`가 미등록이거나 `htmlEntry`이거나 `center`가 함수가 아니면 `ensureBuiltinSlidesAppRegistered()`를 호출해 내장 `SlidesCenterArea`를 보장한 뒤, PPTX 바이트를 로드해 `window.__NAIA_PENDING_SLIDES_PPTX__` 설정·`SLIDES_OPEN_PPTX_EVENT` 발송·`setActiveApp("land.naia.slides")`를 수행한다.
- 비웹/데스크톱 모드(`isWebMode() === false`)에서 슬라이드 앱이 미설치된 경우 기존과 동일하게 `web-office-slides-missing` 안내를 표시한다.

## 3. 회귀 테스트 목록
- `packages/shell/src/apps/workspace/__tests__/WebOfficePreview.slides-open.test.tsx` (4건):
  1. 일반 웹 모드(`isWebMode() === true`, `isKioskDemo() === false`)에서 빈 `appRegistry`일 때 "슬라이드 앱으로 열기" 클릭 시 `land.naia.slides`(`SlidesCenterArea`) 자동 등록, `appListVersion` 증가, `__NAIA_PENDING_SLIDES_PPTX__`·`SLIDES_OPEN_PPTX_EVENT`·`activeApp="land.naia.slides"` 전환 검증.
  2. `land.naia.slides`가 `htmlEntry` + iframe 래퍼 `center`로 등록된 경우 내장 `SlidesCenterArea`로 교체 후 정상 열기 검증.
  3. `land.naia.slides`가 `htmlEntry`만 있고 `center`가 없는 경우 내장 `SlidesCenterArea`로 교체 후 정상 열기 검증.
  4. 비웹 모드(`isWebMode() === false`)에서 미설치 시 자동 등록하지 않고 `web-office-slides-missing` 안내를 안전하게 표시함을 검증.
- `packages/shell/src/lib/web-runtime/__tests__/w420a-codex-trace-office-reminder.test.tsx` (7건):
  - 비웹 미설치 안내(`web-office-slides-missing`), 웹 모드 빈 레지스트리 자동 등록 + 열기, 명시적 설치 앱 열기 3가지 경로 모두 검증하도록 갱신.
