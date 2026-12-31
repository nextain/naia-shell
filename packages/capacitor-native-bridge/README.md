# @naia-shell/capacitor-native-bridge

Shared zero-dependency Capacitor WebView runtime, document host bridge, and opt-in hardware-AEC voice audio session bridge for:

- `land.naia.app` (`naia-shell` mobile)
- `land.naia.word` (`naia-word`)
- `io.naia.team` (`naia-team-mobile`)

## Modules

- `src/types.ts` — v1.1 contract types (`HostDocumentKey`, `HostBridgeFilePayload`, `DraftSyncCandidate`, `CapacitorDocumentHostBridge`, `CapacitorVoiceAudioBridge`, `CapacitorNativeBridgeConfig`).
- `src/runtime.ts` — Capacitor runtime detection, platform query, transport policy, fail-closed OAuth redirect resolution, back-button and deep-link handlers.
- `src/document-bridge.ts` — Raw UTF-8 `HostDocumentKey` validation (no NFC normalization), `NaiaDocumentHost` native plugin delegate, and deterministic in-memory reference bridge.
- `src/voice-audio-bridge.ts` — Fail-closed `voiceEnabled` gating for `NaiaVoiceAudio` native plugin + standard WebRTC audio constraints helper.
- `native/android/NaiaVoiceAudioPlugin.kt` — Android `AudioManager` hardware-AEC Capacitor plugin reference implementation.
- `native/ios/NaiaVoiceAudioPlugin.swift` — iOS `AVAudioSession` hardware-AEC Capacitor plugin reference implementation.

## Build & Test

```sh
pnpm run build
pnpm test
```

## License

Apache-2.0
