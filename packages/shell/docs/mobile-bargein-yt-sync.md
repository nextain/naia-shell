# Mobile & Web Voice Barge-in and YouTube BGM Synchronization Contract

## 1. Voice Barge-in Echo Gate Contract (`src/lib/voice/echo-gate.ts`)

### 1.1 STT Pause Policy: `shouldPauseSttForTts(proactiveActivityActive, bargeInEnabled = true)`
- When `bargeInEnabled` is `true` (default), STT remains active (`false` returned) during normal TTS playback — including Web Speech STT — so users can interrupt mid-sentence.
- When `proactiveActivityActive` is `true`, STT always remains active (`false` returned) regardless of `bargeInEnabled`.
- STT is paused (`true` returned) only when `proactiveActivityActive === false` AND `bargeInEnabled === false` is explicitly passed.

### 1.2 Barge-in Decision: `decideSttBargeIn({ isFinal, ttsActive, selfEcho, transcript? })`
- `selfEcho === true` → `"suppress"` (self-echo guard via `isLikelySelfEcho(transcript, recentTtsTexts)` takes absolute precedence for both partial and final transcripts).
- `ttsActive === false` → `"continue"` (normal STT flow).
- `ttsActive === true` and `selfEcho === false`:
  - `isFinal === true` → `"interrupt"` (immediately stop TTS and accept user utterance).
  - `isFinal === false` → `"interrupt"` if normalized `transcript` (punctuation/whitespace stripped) has length `>= 3`; otherwise `"suppress"` to prevent transient filler/noise false triggers.

### 1.3 ChatArea Integration (`src/components/ChatArea.tsx`)
- `onPlaybackStart` and `syncWebSttOnSpeakingChange` delegate pause checks to `shouldPauseSttForTts`.
- `handleSttResult` evaluates `isLikelySelfEcho` for both final results and partial results during active TTS/cooldown, then passes `transcript: cleanResult.transcript` into `decideSttBargeIn`.

## 2. YouTube & Local BGM Voice Synchronization Contract (`src/lib/voice-bgm-coordinator.ts`)

### 2.1 Pure State Coordinator: `computeBgmVoiceAction(input)`
Inputs: `{ isPlaying, manuallyStopped?, userVolume, isAvatarSpeaking, isVoiceListening, isMobile, wasPausedForVoice?, wasDuckedForVoice? }`.

| Condition | Returned Action |
| --- | --- |
| `manuallyStopped === true` | `{ action: "none" }` (never auto-resume, pause, duck, or restore) |
| Voice active (`isAvatarSpeaking \|\| isVoiceListening`) & `!isPlaying` | `{ action: "none" }` |
| Voice active & `isPlaying` & `isMobile === true` | `{ action: "pause_for_voice" }` |
| Voice active & `isPlaying` & `isMobile === false` | `{ action: "duck", targetVolume: Math.max(0.05, Number((userVolume * 0.2).toFixed(2))) }` |
| Voice inactive & `wasPausedForVoice === true` | `{ action: "resume_after_voice" }` |
| Voice inactive & `wasDuckedForVoice === true` | `{ action: "restore_volume", targetVolume: userVolume }` |
| Otherwise | `{ action: "none" }` |

### 2.2 BgmPlayer Integration (`src/components/BgmPlayer.tsx`)
- Observes `useAvatarStore((s) => s.isSpeaking)` and detects mobile runtime via `isMobileWebRuntime()`.
- Maps coordinator actions to YouTube iframe (`pauseVideo`, `playVideo`, `setVolume`) and local `<audio>` (`pause()`, `play()`, `volume`).
- Respects `manuallyStoppedPlaybackRef` latch and clears `pausedForVoiceRef`/`duckedForVoiceRef` on manual stop.
