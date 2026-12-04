# Studio Track 1: Light Speech Tier Player & Badge Contract (`D17-rev1`)

## Scope
- `packages/shell/src/lib/avatar/nva-speech/speech-tier-schema.ts` — `NvaSpeechTier`, `NvaLightSpeechManifest`, `resolveNvaSpeechTier`, `parseNvaLightSpeechManifest`, `validateLightMouthOpennessGate` / `validateLightTierManifest`, `getSpeechTierBadgeLabel`.
- `packages/shell/src/lib/nva.ts` — `parseNvaManifest` validates `speech_tier` (fail-closed on invalid values) and enforces `speech_light` schema + closed-mouth gate when `speech_tier === "light"`; `collectNvaManifestClipPaths` includes all 6 `speech_light.frames` paths for traversal checks.
- `packages/shell/src/lib/avatar/nva-speech/light-speech-stage.ts` — `LightSpeechStage` (`SpeechStageLike`), `hasLightSpeechTier`, `speechUnitToLightFrameKey`, `pickLightFrameKeyAtTime`.
- `packages/shell/src/lib/avatar/prebaked-renderer.ts` — selects `LightSpeechStage` only when `speech_tier === "light"`, and strictly preserves `CanonicalSpeechStage` (never falling back to Light) for `speech_tier === "full"` or omitted legacy manifests.
- `packages/shell/src/components/VideoAvatarCanvas.tsx` — exposes `data-video-avatar-speech-tier` (`"full" | "light"`) and renders an explicit `[data-video-avatar-speech-tier-badge="light"]` overlay (`축약 발화 (Light)` / `Light Speech`) only for Light bundles.

## Non-Fallback & Timing Guarantees
1. **No Full → Light implicit fallback**: Omitted `speech_tier` resolves to `"full"`. Full bundles without `speech_motion` keep idle playback and never fall back to `LightSpeechStage`, even if `speech_light` metadata is attached.
2. **Audio/utterance clock driven**: `LightSpeechStage` accepts only validated `"aligned"` or `"browser-timed"` `SpeechPlan` inputs and selects one of the 6 pre-rendered sprite frames (`closed`, `a`, `i`, `u`, `e`, `o`) from the active `clock()` without amplitude/RMS heuristics or canvas mouth drawing.
3. **Closed-mouth gate**: Light manifests with any vowel score below `DEFAULT_MIN_OPENNESS_DELTA` (`0.08`) or unsafe relative paths are rejected at `parseNvaManifest` and `hasLightSpeechTier`.

## Regression Tests
- `packages/shell/src/lib/avatar/nva-speech/__tests__/speech-tier-schema.test.ts`
- `packages/shell/src/lib/avatar/nva-speech/__tests__/light-speech-stage.test.ts`
- `packages/shell/src/components/__tests__/VideoAvatarCanvas.test.tsx`
