# Launching Naia on macOS in Chrome `--app` Mode

## English

You can run Naia in a dedicated, chromeless desktop window on macOS using Google Chrome's `--app` mode. This provides full WebM (VP9/Opus) avatar playback and WebGPU acceleration without browser tabs or address bar clutter.

### 1. Launch via `naia-bridge` (Recommended)

Start the local bridge and open the Naia web app directly in a standalone Chrome `--app` window:

```bash
naia-bridge --open --app
```

To open the local bridge dashboard in a standalone window while the daemon is already running:

```bash
naia-bridge open --app
```

To enable `--app` mode by default across commands, set the environment variable:

```bash
export NAIA_BRIDGE_OPEN_APP=1
```

You can override this at any time with `--no-app` to open in your default browser tab instead. If Chrome or Chromium is not installed, `naia-bridge` automatically falls back to macOS `open`.

### 2. One-Line Direct Launch (Without CLI)

You can also open Naia directly in a standalone Chrome app window from Terminal:

```bash
open -na "Google Chrome" --args --app=https://www.naia.land/app
```

---

## 한국어

macOS에서 Google Chrome의 `--app` 모드를 사용하면 브라우저 탭이나 주소창 없이 독립된 데스크톱 앱 창으로 나이아(Naia)를 실행할 수 있습니다. WebM(VP9/Opus) 아바타 재생과 WebGPU 가속을 온전히 활용할 수 있습니다.

### 1. `naia-bridge`로 실행하기 (권장)

로컬 브릿지를 시작하면서 나이아 웹 앱을 독립된 Chrome `--app` 창으로 바로 엽니다:

```bash
naia-bridge --open --app
```

데몬이 이미 실행 중일 때 로컬 대시보드를 독립 창으로 열려면:

```bash
naia-bridge open --app
```

항상 `--app` 모드를 기본값으로 사용하려면 환경 변수를 설정하세요:

```bash
export NAIA_BRIDGE_OPEN_APP=1
```

기본 브라우저 탭으로 열고 싶을 때는 언제든 `--no-app` 옵션을 사용하면 됩니다. Chrome 또는 Chromium이 설치되어 있지 않으면 자동으로 macOS 기본 `open` 명령으로 안전하게 전환됩니다.

### 2. 터미널 한 줄로 바로 실행하기

CLI 없이 터미널에서 바로 독립된 Chrome 앱 창을 열 수도 있습니다:

```bash
open -na "Google Chrome" --args --app=https://www.naia.land/app
```
